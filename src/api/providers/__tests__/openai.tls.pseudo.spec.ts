// npx vitest run api/providers/__tests__/openai.tls.pseudo.spec.ts
//
// 社内の LLM の窓口を模した擬似環境で、Model 単位の証明書（CA・クライアント証明書）を確かめる。
//
// 試験のたびに openssl でテスト用の CA・サーバー証明書・クライアント証明書を作り、
// 「クライアント証明書が無ければ 403 で断る」HTTPS のサーバーと、HTTP の CONNECT proxy を立てる。
// 実際の環境（専用の CA で署名した窓口が、共有のクライアント証明書を求める）には、ここから接続
// できないため。OS の証明書ストアから CA を読む部分は、root の権限が要るので Windows の実機で確かめる。

import { execFileSync } from "child_process"
import * as fs from "fs"
import * as http from "http"
import * as https from "https"
import * as net from "net"
import * as os from "os"
import * as path from "path"

import { fetchThrough, getProxyDispatcher, _resetProxyDispatcherCache } from "../../../utils/proxyDispatcher"
import { allowNetConnect } from "../../../vitest.setup"
import { getOpenAiModels, OpenAiHandler, testOpenAiConnection } from "../openai"
import { proxyOverrideOf } from "../proxyOverride"

const hasOpenssl = (() => {
	try {
		execFileSync("openssl", ["version"], { stdio: "ignore" })
		return true
	} catch {
		return false
	}
})()

type Pki = {
	dir: string
	caCert: string
	serverKey: string
	serverCert: string
	clientCert: string
	clientKey: string
	clientKeyEncrypted: string
	clientPfx: string
	otherCaCert: string
}

const PASSPHRASE = "test-pass"

function openssl(dir: string, args: string[]) {
	execFileSync("openssl", args, { cwd: dir, stdio: "ignore" })
}

/** テスト用の CA と、その CA で署名したサーバー証明書・クライアント証明書を作る。 */
function makePki(): Pki {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-tls-"))
	const ext = path.join(dir, "server.ext")
	fs.writeFileSync(ext, "subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n")
	const clientExt = path.join(dir, "client.ext")
	fs.writeFileSync(clientExt, "extendedKeyUsage=clientAuth\n")

	const days = ["-days", "2"]
	openssl(dir, [
		"req",
		"-x509",
		"-newkey",
		"rsa:2048",
		"-nodes",
		"-keyout",
		"ca.key",
		"-out",
		"ca.pem",
		"-subj",
		"/CN=Agent Test CA",
		...days,
	])
	openssl(dir, [
		"req",
		"-newkey",
		"rsa:2048",
		"-nodes",
		"-keyout",
		"server.key",
		"-out",
		"server.csr",
		"-subj",
		"/CN=localhost",
	])
	openssl(dir, [
		"x509",
		"-req",
		"-in",
		"server.csr",
		"-CA",
		"ca.pem",
		"-CAkey",
		"ca.key",
		"-CAcreateserial",
		"-out",
		"server.pem",
		"-extfile",
		ext,
		...days,
	])
	openssl(dir, [
		"req",
		"-newkey",
		"rsa:2048",
		"-nodes",
		"-keyout",
		"client.key",
		"-out",
		"client.csr",
		"-subj",
		"/CN=shared-client",
	])
	openssl(dir, [
		"x509",
		"-req",
		"-in",
		"client.csr",
		"-CA",
		"ca.pem",
		"-CAkey",
		"ca.key",
		"-CAcreateserial",
		"-out",
		"client.pem",
		"-extfile",
		clientExt,
		...days,
	])
	openssl(dir, ["pkey", "-in", "client.key", "-out", "client-enc.key", "-aes256", "-passout", `pass:${PASSPHRASE}`])
	openssl(dir, [
		"pkcs12",
		"-export",
		"-in",
		"client.pem",
		"-inkey",
		"client.key",
		"-out",
		"client.pfx",
		"-passout",
		`pass:${PASSPHRASE}`,
	])
	// 別の CA。「CA を指定しなければ検証に失敗する」と「違う CA では失敗する」を確かめるため。
	openssl(dir, [
		"req",
		"-x509",
		"-newkey",
		"rsa:2048",
		"-nodes",
		"-keyout",
		"other.key",
		"-out",
		"other.pem",
		"-subj",
		"/CN=Other CA",
		...days,
	])

	const p = (name: string) => path.join(dir, name)
	return {
		dir,
		caCert: p("ca.pem"),
		serverKey: p("server.key"),
		serverCert: p("server.pem"),
		clientCert: p("client.pem"),
		clientKey: p("client.key"),
		clientKeyEncrypted: p("client-enc.key"),
		clientPfx: p("client.pfx"),
		otherCaCert: p("other.pem"),
	}
}

describe.skipIf(!hasOpenssl)("Model 単位の証明書（擬似環境）", () => {
	let pki: Pki
	let server: https.Server
	let baseUrl: string
	let proxy: http.Server
	let proxyUrl: string
	const tunnels: string[] = []

	beforeAll(async () => {
		pki = makePki()

		// クライアント証明書の無い接続は 403 で断る。社内の窓口の振る舞いを写す。
		server = https.createServer(
			{
				key: fs.readFileSync(pki.serverKey),
				cert: fs.readFileSync(pki.serverCert),
				ca: [fs.readFileSync(pki.caCert)],
				requestCert: true,
				rejectUnauthorized: false,
			},
			(req, res) => {
				const socket = req.socket as import("tls").TLSSocket
				if (!socket.authorized) {
					res.writeHead(403, { "content-type": "application/json" })
					res.end(JSON.stringify({ error: { message: "client certificate required" } }))
					return
				}
				let body = ""
				req.on("data", (chunk) => (body += chunk))
				req.on("end", () => {
					res.writeHead(200, { "content-type": "application/json" })
					if (req.url?.endsWith("/models")) {
						res.end(JSON.stringify({ object: "list", data: [{ id: "tls-model", object: "model" }] }))
						return
					}
					res.end(
						JSON.stringify({
							id: "c1",
							object: "chat.completion",
							model: "tls-model",
							choices: [
								{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" },
							],
						}),
					)
				})
			},
		)
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
		baseUrl = `https://localhost:${(server.address() as net.AddressInfo).port}/v1`

		// HTTP の CONNECT proxy。proxy を custom で指定した Model の経路を確かめる。
		proxy = http.createServer()
		proxy.on("connect", (req, clientSocket, head) => {
			tunnels.push(String(req.url))
			const [host, port] = String(req.url).split(":")
			const upstream = net.connect(Number(port), host === "localhost" ? "127.0.0.1" : host, () => {
				clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
				upstream.write(head)
				upstream.pipe(clientSocket)
				clientSocket.pipe(upstream)
			})
			upstream.on("error", () => clientSocket.destroy())
			clientSocket.on("error", () => upstream.destroy())
		})
		await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
		proxyUrl = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`

		allowNetConnect(/localhost|127\.0\.0\.1/)
	}, 60_000)

	afterAll(async () => {
		await new Promise<void>((resolve) => server?.close(() => resolve()))
		await new Promise<void>((resolve) => proxy?.close(() => resolve()))
		fs.rmSync(pki.dir, { recursive: true, force: true })
	})

	beforeEach(() => {
		_resetProxyDispatcherCache()
		tunnels.length = 0
	})

	const modelsUrl = () => `${baseUrl}/models`
	const fetchModels = (profile: Parameters<typeof proxyOverrideOf>[0]) =>
		fetchThrough(getProxyDispatcher(proxyOverrideOf(profile)), modelsUrl(), { method: "GET" })

	it("証明書を指定しなければ、サーバー証明書の検証で失敗する（擬似環境が正しく作れている）", async () => {
		const error = await fetchModels({}).catch((e: Error & { cause?: { code?: string } }) => e)

		// 証明書の検証の失敗であること（接続できない・ネットワークの遮断などで失敗したのではない）
		expect((error as Error & { cause?: { code?: string } }).cause?.code).toBe("SELF_SIGNED_CERT_IN_CHAIN")
	})

	it("CA だけを指定すると、検証は通るが、クライアント証明書が無いので 403 で断られる", async () => {
		const response = await fetchModels({ openAiTlsCaPath: pki.caCert })

		expect(response.status).toBe(403)
	})

	it("違う CA を指定すると、検証で失敗する", async () => {
		const error = await fetchModels({
			openAiTlsCaPath: pki.otherCaCert,
			openAiTlsCertPath: pki.clientCert,
			openAiTlsKeyPath: pki.clientKey,
		}).catch((e: Error & { cause?: { code?: string } }) => e)

		expect((error as Error & { cause?: { code?: string } }).cause?.code).toBe("SELF_SIGNED_CERT_IN_CHAIN")
	})

	it("CA と PEM のクライアント証明書・秘密鍵を指定すれば通る", async () => {
		const response = await fetchModels({
			openAiTlsCaPath: pki.caCert,
			openAiTlsCertPath: pki.clientCert,
			openAiTlsKeyPath: pki.clientKey,
		})

		expect(response.status).toBe(200)
	})

	it("パスワード付きの秘密鍵も、パスワードを指定すれば通る", async () => {
		const response = await fetchModels({
			openAiTlsCaPath: pki.caCert,
			openAiTlsCertPath: pki.clientCert,
			openAiTlsKeyPath: pki.clientKeyEncrypted,
			openAiTlsPassphrase: PASSPHRASE,
		})

		expect(response.status).toBe(200)
	})

	it("PFX とパスワードを指定すれば通る", async () => {
		const response = await fetchModels({
			openAiTlsCaPath: pki.caCert,
			openAiTlsCertPath: pki.clientPfx,
			openAiTlsPassphrase: PASSPHRASE,
		})

		expect(response.status).toBe(200)
	})

	it("パスワードが違えば、証明書なしで接続せず、理由を出して失敗する", async () => {
		// 証明書なしで黙って接続すると 403 になり、原因が分からなくなる
		await expect(
			fetchModels({
				openAiTlsCaPath: pki.caCert,
				openAiTlsCertPath: pki.clientPfx,
				openAiTlsPassphrase: "wrong",
			}),
		).rejects.toThrow()
		const error = await fetchModels({
			openAiTlsCaPath: pki.caCert,
			openAiTlsCertPath: pki.clientPfx,
			openAiTlsPassphrase: "wrong",
		}).catch((e: Error & { cause?: Error }) => e)
		expect(String((error as Error & { cause?: Error }).cause?.message ?? error)).toContain(
			"証明書の設定を使えませんでした",
		)
	})

	it("CA のファイルが無ければ、どのファイルを読めなかったかを出して失敗する", async () => {
		const missing = path.join(pki.dir, "no-such-ca.pem")
		const error = await fetchModels({ openAiTlsCaPath: missing }).catch((e: Error & { cause?: Error }) => e)

		expect(String((error as Error & { cause?: Error }).cause?.message ?? error)).toContain(
			`CA 証明書を読めませんでした（${missing}）`,
		)
	})

	it("proxy を custom で指定した Model も、proxy の先で同じ証明書を使って通る", async () => {
		const response = await fetchModels({
			openAiProxyMode: "custom",
			openAiProxyUrl: proxyUrl,
			openAiTlsCaPath: pki.caCert,
			openAiTlsCertPath: pki.clientPfx,
			openAiTlsPassphrase: PASSPHRASE,
		})

		expect(response.status).toBe(200)
		expect(tunnels).toEqual([expect.stringMatching(/^localhost:\d+$/)])
	})

	// ここからは、プロファイルから実際の通信までを繋いで確かめる（継ぎ目の試験）。
	const profile = () => ({
		openAiBaseUrl: baseUrl,
		openAiApiKey: "sk-test",
		openAiModelId: "tls-model",
		openAiTlsCaPath: pki.caCert,
		openAiTlsCertPath: pki.clientPfx,
		openAiTlsPassphrase: PASSPHRASE,
	})

	it("チャット（OpenAiHandler）が、プロファイルの証明書で接続する", async () => {
		const handler = new OpenAiHandler(profile())

		await expect(handler.completePrompt("ping")).resolves.toBe("pong")
	})

	it("モデルの一覧の取得が、プロファイルの証明書で接続する", async () => {
		await expect(getOpenAiModels(baseUrl, "sk-test", {}, proxyOverrideOf(profile()))).resolves.toEqual([
			"tls-model",
		])
	})

	it("接続テストが、プロファイルの証明書で接続し、診断に証明書の場所を出す（パスワードは出さない）", async () => {
		const result = await testOpenAiConnection(
			baseUrl,
			"sk-test",
			{},
			"tls-model",
			false,
			undefined,
			proxyOverrideOf(profile()),
		)

		expect(result.success).toBe(true)
		expect(result.diagnostics?.humanReadable).toContain(
			`TLS: CA=${pki.caCert} / クライアント証明書=${pki.clientPfx}`,
		)
		expect(result.diagnostics?.humanReadable).not.toContain(PASSPHRASE)
	})

	it("接続テストは、証明書を読めなかった理由を診断に出す", async () => {
		const result = await testOpenAiConnection(
			baseUrl,
			"sk-test",
			{},
			"tls-model",
			false,
			undefined,
			proxyOverrideOf({ ...profile(), openAiTlsPassphrase: "wrong" }),
		)

		expect(result.success).toBe(false)
		expect(result.diagnostics?.humanReadable).toContain("★証明書を使えません")
		expect(result.diagnostics?.humanReadable).toContain("証明書の設定を使えませんでした")
	})
})
