// npx vitest run utils/__tests__/modelTls.spec.ts

import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import * as tls from "tls"

import { hasModelTls, loadTlsConnectOptions, modelTlsCacheKey, trustedCertificates } from "../modelTls"

describe("hasModelTls", () => {
	it.each([
		[undefined, false],
		[{}, false],
		[{ caPath: "  " }, false],
		// パスワードや秘密鍵だけでは、指定とみなさない
		[{ passphrase: "pw", keyPath: "/k.pem" }, false],
		[{ caPath: "/ca.pem" }, true],
		[{ certPath: "/c.pfx" }, true],
	])("%j → %s", (files, expected) => {
		expect(hasModelTls(files)).toBe(expected)
	})
})

describe("trustedCertificates", () => {
	it("既定の CA と OS の証明書ストアの CA を、重複を除いて並べる", () => {
		const read = (type: "default" | "system") => (type === "default" ? ["A", "B"] : ["B", "C"])

		expect(trustedCertificates(read)).toEqual(["A", "B", "C"])
	})

	it("OS の証明書ストアを読めなければ、既定の CA だけにする", () => {
		const read = (type: "default" | "system") => {
			if (type === "system") throw new Error("not supported")
			return ["A"]
		}

		expect(trustedCertificates(read)).toEqual(["A"])
	})

	it("CA を読む関数が無い Node では、Node が持つ公開 CA を使う", () => {
		expect(trustedCertificates(null)).toEqual([...tls.rootCertificates])
	})

	it("既定では Node の CA を読む関数を使う（OS の CA も含む）", () => {
		expect(trustedCertificates().length).toBeGreaterThanOrEqual(tls.rootCertificates.length)
	})
})

describe("loadTlsConnectOptions", () => {
	const read = () => ["BUILTIN"]

	it("CA の指定が無ければ、信頼する CA は既定のものだけ。クライアント証明書も付けない", () => {
		const options = loadTlsConnectOptions({}, read)

		expect(options.ca).toEqual(["BUILTIN"])
		expect(options.cert).toBeUndefined()
		expect(options.pfx).toBeUndefined()
	})

	it("CA のファイルは、既定の CA に足す（置き換えない）", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-tls-unit-"))
		const ca = path.join(dir, "ca.pem")
		fs.writeFileSync(ca, tls.rootCertificates[0])
		try {
			expect(loadTlsConnectOptions({ caPath: ` ${ca} ` }, read).ca).toEqual(["BUILTIN", tls.rootCertificates[0]])
		} finally {
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})

	it.each([
		[{ certPath: "/nowhere/client.pem" }, "クライアント証明書を読めませんでした（/nowhere/client.pem）"],
		[{ certPath: "/nowhere/client.pfx" }, "クライアント証明書を読めませんでした（/nowhere/client.pfx）"],
	])("ファイルを読めなければ、どれを読めなかったかを出す（%j）", (files, message) => {
		expect(() => loadTlsConnectOptions(files, read)).toThrow(message)
	})

	it("秘密鍵のファイルを読めなければ、そう出す", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-tls-unit-"))
		const cert = path.join(dir, "client.pem")
		fs.writeFileSync(cert, "not a certificate")
		try {
			expect(() => loadTlsConnectOptions({ certPath: cert, keyPath: "/nowhere/client.key" }, read)).toThrow(
				"秘密鍵を読めませんでした（/nowhere/client.key）",
			)
		} finally {
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})

	it("証明書として使えない中身なら、使えなかったと出す", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-tls-unit-"))
		const cert = path.join(dir, "client.pem")
		fs.writeFileSync(cert, "not a certificate")
		try {
			expect(() => loadTlsConnectOptions({ certPath: cert, passphrase: "pw" }, read)).toThrow(
				"証明書の設定を使えませんでした",
			)
		} finally {
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})
})

describe("modelTlsCacheKey", () => {
	it("ファイルの更新日時が変われば、鍵も変わる（差し替えた証明書を読み直す）", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-tls-unit-"))
		const ca = path.join(dir, "ca.pem")
		fs.writeFileSync(ca, "a")
		try {
			const before = modelTlsCacheKey({ caPath: ca })
			fs.utimesSync(ca, new Date(), new Date(Date.now() + 60_000))
			expect(modelTlsCacheKey({ caPath: ca })).not.toBe(before)
		} finally {
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})

	it("パスワードはそのまま持たない。違うパスワードなら鍵も違う", () => {
		const key = modelTlsCacheKey({ certPath: "/c.pfx", passphrase: "secret-pass" })

		expect(key).not.toContain("secret-pass")
		expect(key).not.toBe(modelTlsCacheKey({ certPath: "/c.pfx", passphrase: "other" }))
		expect(key).toContain("/c.pfx@missing")
	})
})

describe("SOCKS と証明書の組み合わせ", () => {
	it.each([
		["socks4:", 4],
		["socks4a:", 4],
		["SOCKS4:", 4],
		["socks5:", 5],
		["socks5h:", 5],
		["socks:", 5],
	])("%s は SOCKS%i として張る", async (protocol, version) => {
		const { socksVersionOf } = await import("../proxyDispatcher")
		expect(socksVersionOf(protocol)).toBe(version)
	})

	it("SOCKS の proxy を custom で指定し、証明書もある Model は、SOCKS の dispatcher に証明書を渡す", async () => {
		const { getProxyDispatcher, getLastProxyDispatcherError, _resetProxyDispatcherCache } = await import(
			"../proxyDispatcher"
		)
		const { Agent, ProxyAgent } = await import("undici")
		_resetProxyDispatcherCache()

		const dispatcher = getProxyDispatcher({
			mode: "custom",
			url: "socks5://127.0.0.1:1080",
			tls: { caPath: path.join(__dirname, "..", "..", "..", "package.json") },
		})

		// PEM でないファイルでも CA としては読める（中身の検証は接続の時）。ProxyAgent ではない
		expect(dispatcher).toBeInstanceOf(Agent)
		expect(dispatcher).not.toBeInstanceOf(ProxyAgent)
		expect(getLastProxyDispatcherError()).toBeUndefined()
	})
})

describe("socksProxyOf", () => {
	it("ポートが無ければ 1080、利用者名とパスワードは URL の符号化を戻す", async () => {
		const { socksProxyOf } = await import("../proxyDispatcher")

		expect(socksProxyOf(new URL("socks5://us%40er:p%3Ass@proxy.example"))).toEqual({
			type: 5,
			host: "proxy.example",
			port: 1080,
			userId: "us@er",
			password: "p:ss",
		})
		expect(socksProxyOf(new URL("socks4://proxy.example:9050"))).toEqual({
			type: 4,
			host: "proxy.example",
			port: 9050,
			userId: undefined,
			password: undefined,
		})
	})
})
