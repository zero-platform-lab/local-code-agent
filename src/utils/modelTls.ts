import * as crypto from "crypto"
import * as fs from "fs"
import * as tls from "tls"

/**
 * Model（API 設定プロファイル）単位の TLS の指定。どれもファイルの場所で持つ。
 *
 * - `caPath`：接続先のサーバー証明書を検証するための CA（`ca.pem` など）。OS と Node が信頼する
 *   CA に**足す**（置き換えない）
 * - `certPath`：クライアント証明書。`.pfx` / `.p12` なら秘密鍵を含む PKCS#12 として読む。それ以外は
 *   PEM として読み、秘密鍵は `keyPath`（無ければ同じファイル）から読む
 * - `passphrase`：秘密鍵（または PFX）のパスワード
 */
export type ModelTlsFiles = {
	caPath?: string
	certPath?: string
	keyPath?: string
	passphrase?: string
}

function trimmed(value: string | undefined): string | undefined {
	const result = value?.trim()
	return result ? result : undefined
}

/** CA かクライアント証明書のどちらかが指定されているか。パスワードだけでは指定とみなさない。 */
export function hasModelTls(files: ModelTlsFiles | undefined): boolean {
	return Boolean(trimmed(files?.caPath) || trimmed(files?.certPath))
}

type CaReader = (type: "default" | "system") => string[]

/**
 * OS と Node が信頼する CA。
 *
 * `ca` を指定すると、Node は既定の CA を**使わなくなる**。指定した CA だけを信頼すると、OS の
 * 証明書ストアに入れた社内の CA（VS Code が拡張の fetch に足していたもの）も、公開 CA も
 * 信頼しなくなる。そこで既定の CA（Node が持つもの＋`NODE_EXTRA_CA_CERTS`）と、OS の証明書ストアの
 * CA を先に並べる。`tls.getCACertificates` は Node 22.15 から（VS Code 1.106 の Node は 22.20）。
 */
export function trustedCertificates(read: CaReader | null = defaultCaReader()): string[] {
	if (!read) {
		return [...tls.rootCertificates]
	}

	const system = (() => {
		try {
			return read("system")
		} catch {
			// OS の証明書ストアを読めない環境（権限・未対応）では、既定の CA だけにする
			return []
		}
	})()

	return [...new Set([...read("default"), ...system])]
}

/** Node の CA を読む関数。無い Node（22.15 より前）では null。 */
function defaultCaReader(): CaReader | null {
	const read = (tls as unknown as { getCACertificates?: CaReader }).getCACertificates
	/* v8 ignore next -- 到達不能: engines.vscode は ^1.106 で、その Node（22.20）は getCACertificates を持つ。古い Node のための防御は残す */
	return typeof read === "function" ? read.bind(tls) : null
}

function readFile(label: string, filePath: string): Buffer {
	try {
		return fs.readFileSync(filePath)
	} catch (error) {
		/* v8 ignore next -- 到達不能: fs.readFileSync の例外は必ず Error。防御は残す */
		const reason = error instanceof Error ? error.message : String(error)
		throw new Error(`${label}を読めませんでした（${filePath}）：${reason}`)
	}
}

/**
 * 指定から TLS の接続の設定を作る。ファイルを読み、組み合わせが正しいか（鍵と証明書が対応するか、
 * パスワードが合うか）をここで確かめる。確かめずに渡すと、失敗が接続のたびに、理由の分かりにくい
 * TLS のエラーとして出る。
 */
export function loadTlsConnectOptions(
	files: ModelTlsFiles,
	read: CaReader | null = defaultCaReader(),
): tls.ConnectionOptions {
	const caPath = trimmed(files.caPath)
	const certPath = trimmed(files.certPath)
	const keyPath = trimmed(files.keyPath)
	const passphrase = files.passphrase || undefined

	const options: tls.ConnectionOptions = {
		ca: [...trustedCertificates(read), ...(caPath ? [readFile("CA 証明書", caPath).toString("utf8")] : [])],
	}

	if (certPath) {
		if (/\.(pfx|p12)$/i.test(certPath)) {
			options.pfx = readFile("クライアント証明書", certPath)
		} else {
			options.cert = readFile("クライアント証明書", certPath)
			options.key = keyPath ? readFile("秘密鍵", keyPath) : options.cert
		}
		if (passphrase) {
			options.passphrase = passphrase
		}
	}

	try {
		tls.createSecureContext(options)
	} catch (error) {
		/* v8 ignore next -- 到達不能: tls.createSecureContext の例外は必ず Error。防御は残す */
		const reason = error instanceof Error ? error.message : String(error)
		throw new Error(`証明書の設定を使えませんでした：${reason}`)
	}

	return options
}

/**
 * 接続の使い回しに使う鍵。ファイルの場所と更新日時と、パスワードのハッシュで決める。証明書を
 * 差し替えたら作り直すため、更新日時を含める。パスワードはそのまま持たない。
 */
export function modelTlsCacheKey(files: ModelTlsFiles): string {
	const stamp = (filePath: string | undefined) => {
		const p = trimmed(filePath)
		if (!p) return ""
		try {
			return `${p}@${fs.statSync(p).mtimeMs}`
		} catch {
			return `${p}@missing`
		}
	}
	const secret = files.passphrase ? crypto.createHash("sha256").update(files.passphrase).digest("hex") : ""
	return [stamp(files.caPath), stamp(files.certPath), stamp(files.keyPath), secret].join("|")
}
