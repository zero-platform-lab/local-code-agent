/**
 * HTTP(S) / SOCKS5 proxy dispatcher for outbound requests.
 *
 * Model（API 設定プロファイル）単位の指定を最優先で見る。指定が無ければ VS Code の
 * `http.proxy` / `HTTPS_PROXY` 等に追従する。これ 1 箇所を SDK・接続テスト・web_fetch の
 * 全経路が通るため、ここで解決した dispatcher が outbound すべてに効く。
 *
 * - `http(s)://…`  → undici の ProxyAgent（HTTP CONNECT）
 * - `socks5://…` / `socks5h://…` / `socks4://…` → socks で張った socket を undici に
 *   渡す SOCKS dispatcher（undici ProxyAgent は SOCKS 非対応のため自作）
 *
 * 参考: Node 20+ の built-in fetch は環境変数 `HTTPS_PROXY` を自動では見ないため、
 * `fetchOptions.dispatcher` で明示指定が要る。
 */

import * as vscode from "vscode"
import { ProxyAgent, Agent, buildConnector, fetch as undiciFetch, type Dispatcher } from "undici"
import { SocksClient } from "socks"
import type { ConnectionOptions } from "tls"

import { hasModelTls, loadTlsConnectOptions, modelTlsCacheKey, type ModelTlsFiles } from "./modelTls"

// URL 単位でキャッシュする。単一エントリだと、SOCKS 経由のモデルと直結のモデルを
// 交互に使うたびに dispatcher を作り直すことになる（接続プールも毎回捨てる）。
const cached = new Map<string, Dispatcher>()
// 証明書を読めずに作った dispatcher の、読めなかった理由（キャッシュの鍵ごと）
const tlsBuildErrors = new Map<string, string>()

/**
 * VS Code の `http.proxy` 設定と `HTTPS_PROXY` / `HTTP_PROXY` 環境変数から proxy URL を解決する。
 *
 * 優先順: VS Code `http.proxy` → `HTTPS_PROXY`/`https_proxy` → `HTTP_PROXY`/`http_proxy`
 */
export function resolveProxyUrl(): string | undefined {
	try {
		const vscodeProxy = vscode.workspace.getConfiguration("http").get<string>("proxy")
		if (vscodeProxy && vscodeProxy.trim()) return vscodeProxy.trim()
	} catch {
		// vscode API が使えない環境（テスト等）は環境変数のみ見る。
	}

	const env = process.env
	const fromEnv = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy
	return fromEnv && fromEnv.trim() ? fromEnv.trim() : undefined
}

/**
 * 本物の VS Code が proxy を管理しているか。
 *
 * VS Code は `http.proxySupport`（既定 "override"）で proxy を自前解決し、拡張の
 * ネットワークにも注入する。認証（NTLM/Kerberos）や PAC もそこが扱う。その環境で
 * 自前 ProxyAgent を重ねると VS Code の解決を上書きし、認証付き proxy でしか通らない
 * エンドポイントが全リクエスト落ちる（実際に起きた）。**ただし拡張独自 proxy を明示設定
 * した場合はユーザーの意図が優先なので、この判定より前に上書きする**（getProxyDispatcher）。
 */
function isVsCodeManagedProxy(): boolean {
	try {
		const support = vscode.workspace.getConfiguration("http").get<string>("proxySupport")
		return typeof support === "string" && support !== "off"
	} catch {
		return false
	}
}

/** URL のスキームが SOCKS 系か。 */
function isSocksUrl(protocol: string): boolean {
	return /^socks(4|4a|5|5h)?:$/i.test(protocol)
}

/** SOCKS のスキームから版を決める。socks4 / socks4a は 4、それ以外（socks / socks5 / socks5h）は 5。 */
export function socksVersionOf(protocol: string): 4 | 5 {
	return /^socks4/i.test(protocol) ? 4 : 5
}

/** SOCKS の proxy の URL から、接続先と認証を取り出す。ポートが無ければ SOCKS の既定の 1080。 */
export function socksProxyOf(parsed: URL) {
	return {
		type: socksVersionOf(parsed.protocol),
		host: parsed.hostname,
		port: Number(parsed.port) || 1080,
		userId: parsed.username ? decodeURIComponent(parsed.username) : undefined,
		password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
	}
}

/**
 * SOCKS proxy 経由の undici Dispatcher を作る。undici の ProxyAgent は SOCKS 非対応
 * なので、`socks` で張った socket を undici の connector に渡して（必要なら TLS 化）返す。
 */
export function buildSocksDispatcher(parsed: URL, tlsOptions: ConnectionOptions = {}): Dispatcher {
	const { type, host, port, userId, password } = socksProxyOf(parsed)
	const undiciConnect = buildConnector(tlsOptions as buildConnector.BuildOptions)

	return new Agent({
		/* v8 ignore start -- 実 SOCKS proxy と実ソケットが要るネットワーク境界。リクエスト時のみ
		   呼ばれ、単体では到達しない（socks/undici の内部を厚くモックしない限り踏めない）。 */
		connect: (opts, callback) => {
			SocksClient.createConnection({
				proxy: { host, port, type, userId, password },
				command: "connect",
				destination: {
					host: String(opts.hostname),
					port: Number(opts.port) || (String(opts.protocol) === "https:" ? 443 : 80),
				},
			})
				.then(({ socket }) => {
					// undici の connector は `httpSocket` を **TLS 更新のときしか受け付けない**
					// （`assert(!httpSocket, 'httpSocket can only be sent on TLS update')`）。
					// https は既存 socket を渡せば undici が TLS 化して返す。
					if (String(opts.protocol) === "https:") {
						undiciConnect({ ...opts, httpSocket: socket } as Parameters<typeof undiciConnect>[0], callback)
						return
					}
					// 平文 HTTP は TLS 更新が無いので connector に渡せない。渡すと ERR_ASSERTION で
					// 落ちる（ローカルの vLLM / Ollama を SOCKS 越しに使う構成が該当した）。
					// SOCKS で張った socket をそのまま返す。
					socket.setNoDelay(true)
					;(callback as (err: Error | null, sock: unknown) => void)(null, socket)
				})
				.catch((err: Error) => callback(err, null))
		},
		/* v8 ignore stop */
	})
}

/** proxy URL に対応する undici Dispatcher を作る。スキームで http / socks を分岐。 */
/**
 * 直近の dispatcher 構築失敗の理由。
 *
 * 失敗すると proxy 無しの直接接続に落ちるが、それを黙って行うと「proxy を指定したのに
 * 素通しされている」ことに気付けない。診断へ載せるために残す。
 */
let lastBuildError: string | undefined

/** 直近の dispatcher 構築失敗の理由（成功していれば undefined）。 */
export function getLastProxyDispatcherError(): string | undefined {
	return lastBuildError
}

function buildDispatcher(url: string): Dispatcher | undefined {
	const hit = cached.get(url)
	if (hit) {
		lastBuildError = undefined
		return hit
	}
	try {
		const parsed = new URL(url)
		const dispatcher = isSocksUrl(parsed.protocol) ? buildSocksDispatcher(parsed) : new ProxyAgent({ uri: url })
		cached.set(url, dispatcher)
		lastBuildError = undefined
		return dispatcher
	} catch (error) {
		// URL 不正 / undici が使えない環境は proxy 無し扱い。ただし理由は捨てない。
		/* v8 ignore next -- 到達不能: new URL・ProxyAgent・buildSocksDispatcher の例外は必ず Error。防御は残す */
		lastBuildError = error instanceof Error ? error.message : String(error)
		return undefined
	}
}

/** proxy の解決結果と、その由来。 */
export type ProxyResolution = {
	/**
	 * 実際に使う proxy URL。未設定のときと、VS Code 管理へ委ねるときは undefined。
	 * 後者で URL を返せないのは、解決を持っているのが VS Code 側で拡張からは
	 * 見えないため（"何も通していない" とは意味が違う）。
	 */
	url: string | undefined
	source: "none" | "profile" | "profile-direct" | "vscode-managed" | "vscode-http-proxy" | "env"
}

/**
 * Model（API 設定プロファイル）単位の proxy 指定。
 *
 * `direct` が要るのは、**全体設定を上書きして直結に落とす**ため。全体に SOCKS を
 * 入れた環境に直結のモデルが混在する場合、「未設定＝継承」しか無いと直結を表現できない。
 */
export type ProxyOverride = {
	mode?: "inherit" | "direct" | "custom"
	url?: string
	/**
	 * Model 単位の証明書（CA・クライアント証明書）。指定があれば、拡張が自分で接続を作る。
	 * VS Code が差し替えた fetch には、クライアント証明書を渡す方法が無いため。
	 */
	tls?: ModelTlsFiles
}

/**
 * outbound proxy をどこから取るかを 1 箇所で決める。
 *
 * 優先順:
 * 1. Model 単位の指定（`direct` なら proxy 無し、`custom` ならその URL。http(s)/socks5 対応）
 * 2. 本物の VS Code 管理下なら委ねる（拡張は dispatcher を張らない）
 * 3. VS Code `http.proxy` / env（CLI や proxySupport="off" のとき）
 *
 * 実際の通信（getProxyDispatcher）と接続テストの診断表示が、どちらもここを通る。
 * 別々に解決していると「実際は拡張設定の SOCKS 経由で飛んでいるのに、診断は
 * `Proxy: (none)` と表示する」というズレが出る（実際に起きていた）。診断は切り分けの
 * ための機能なので、そこが実態とズレると用を成さない。
 */
export function resolveEffectiveProxy(override?: ProxyOverride): ProxyResolution {
	if (override?.mode === "direct") return { url: undefined, source: "profile-direct" }

	if (override?.mode === "custom") {
		const perModel = override.url?.trim()
		if (perModel) return { url: perModel, source: "profile" }
		// "custom" を選んだが URL 未入力。設定途中で通信を壊さないよう継承に落とす。
	}

	// 証明書を指定した Model は拡張が自分で接続を作るので、VS Code の proxy の解決（PAC やシステムの
	// 設定）には委ねられない。http.proxy と環境変数だけを見る。
	if (isVsCodeManagedProxy() && !hasModelTls(override?.tls)) return { url: undefined, source: "vscode-managed" }

	const url = resolveProxyUrl()
	if (!url) return { url: undefined, source: "none" }

	const env = process.env
	const fromEnv =
		env.HTTPS_PROXY === url || env.https_proxy === url || env.HTTP_PROXY === url || env.http_proxy === url
	return { url, source: fromEnv ? "env" : "vscode-http-proxy" }
}

/**
 * outbound に使う undici Dispatcher を返す。設定が無ければ undefined。
 * 解決そのものは resolveEffectiveProxy に委ねる。
 *
 * 同期版。コンストラクタから呼ぶことがあるため await できるとは限らない。
 */
export function getProxyDispatcher(override?: ProxyOverride): Dispatcher | undefined {
	const { url } = resolveEffectiveProxy(override)
	if (override?.tls && hasModelTls(override.tls)) return buildTlsDispatcher(url, override.tls)
	if (!url) return undefined
	return buildDispatcher(url)
}

/**
 * 証明書を指定した Model の dispatcher。proxy が無ければ直接、あれば proxy の先で TLS を張る。
 *
 * 証明書を読めなかったときは、**すべての接続を失敗させる dispatcher** を返す。undefined を返すと
 * 呼び出し側は VS Code の fetch で証明書なしに接続し、サーバーに 403 で断られて、原因が分からなくなる。
 */
function buildTlsDispatcher(proxyUrl: string | undefined, files: ModelTlsFiles): Dispatcher {
	const key = `tls|${proxyUrl ?? ""}|${modelTlsCacheKey(files)}`
	const hit = cached.get(key)
	if (hit) {
		// 読めなかった証明書の dispatcher を使い回すときも、理由を診断に出す
		lastBuildError = tlsBuildErrors.get(key)
		return hit
	}

	let dispatcher: Dispatcher
	try {
		const tlsOptions = loadTlsConnectOptions(files)
		if (!proxyUrl) {
			dispatcher = new Agent({ connect: tlsOptions as buildConnector.BuildOptions })
		} else {
			const parsed = new URL(proxyUrl)
			dispatcher = isSocksUrl(parsed.protocol)
				? buildSocksDispatcher(parsed, tlsOptions)
				: new ProxyAgent({ uri: proxyUrl, requestTls: tlsOptions as buildConnector.BuildOptions })
		}
		lastBuildError = undefined
	} catch (error) {
		/* v8 ignore next -- 到達不能: loadTlsConnectOptions・new URL・undici の例外は必ず Error。防御は残す */
		const message = error instanceof Error ? error.message : String(error)
		lastBuildError = message
		tlsBuildErrors.set(key, message)
		dispatcher = new Agent({
			connect: (_opts, callback) => callback(new Error(message), null),
		})
	}

	cached.set(key, dispatcher)
	return dispatcher
}

/** テスト用にキャッシュを破棄する。 */
export function _resetProxyDispatcherCache(): void {
	cached.clear()
	tlsBuildErrors.clear()
	lastBuildError = undefined
}

/**
 * dispatcher を効かせる必要があるときだけ undici の `fetch` を使う。
 *
 * **なぜグローバル `fetch` ではいけないか**
 *
 * VS Code は拡張ホストの起動時に通信層を一通り差し替える
 * （`vs/workbench/api/node/extensionHostProcess.js`）。`globalThis.fetch` に加えて
 * `node:http` / `node:net` / `node:tls` も包む（`createFetchPatch` / `createHttpPatch` /
 * `createNetPatch` / `createTlsPatch`）。拡張が何を使っても企業 proxy と企業 CA が効くように
 * するためで、設定 `http.proxySupport` の既定 `override` は説明文どおり
 * "override request options" として振る舞う。
 *
 * `fetch` の差し替えは `@vscode/proxy-agent` の `createFetchPatch` で、渡した init を
 * 展開したうえで **`dispatcher` を自前の agent に差し替えて**元の fetch へ渡す:
 *
 *     const modifiedInit = { ...init, dispatcher: await getProxyAgent(...) }
 *     return originalFetch(input, modifiedInit)
 *
 * つまり `fetch(url, { dispatcher })` は無視されるのではなく**上書きされる**。例外も警告も
 * 出ない（仕様どおりの正常系のため）。結果、proxy を指定したのに直接接続され、内部ホスト名
 * なら `ENOTFOUND` で失敗する。**この経路で失敗しても診断は proxy 名を出し続けるので、
 * 実際にそれで原因特定が遅れた**（`proxyApplied` を診断に足したのはそのため）。
 *
 * **代替案と、それを採らなかった理由**
 *
 * `http.proxySupport` を `"on"` にすると、proxy-agent は `init.dispatcher` が指定済みの
 * ときだけ手を出さなくなる（`doResolveProxy` の条件を参照）。設定 1 つで済むが、
 * 利用者に変更を強いるうえ VS Code 全体の proxy 挙動が変わる。拡張側で完結させるため、
 * ここでは undici を直接呼ぶ。`globalThis.__vscodeOriginalFetch` に退避された素の fetch を
 * 使う手もあるが、VS Code の内部実装への依存になるので採らない。
 *
 * **dispatcher が無いときはグローバル `fetch` のまま**にする。そこは VS Code の proxy 解決
 * （認証・PAC・企業 CA の注入込み）に委ねる場所で、undici に持ち替えるとその処理を失う。
 * 経路をモデル単位で分けたいのは稀な構成なので、既定は VS Code に任せる側へ倒してある。
 */
export function fetchThrough(dispatcher: Dispatcher | undefined, url: string, init: RequestInit): Promise<Response> {
	if (!dispatcher) {
		return fetch(url, init)
	}
	return undiciFetch(url, { ...init, dispatcher } as Parameters<
		typeof undiciFetch
	>[1]) as unknown as Promise<Response>
}
