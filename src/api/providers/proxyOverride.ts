import type { ApiHandlerOptions } from "../../shared/api"
import type { ProxyOverride } from "../../utils/proxyDispatcher"

/**
 * API 設定プロファイルの proxy 指定を dispatcher 用の形へ落とす。
 *
 * 全体設定ではなくプロファイル側を見るのは、SOCKS 経由のモデルと直結のモデルが
 * 同一環境に混在するため。全体で 1 つしか持てないと、片方が必ず通らない。
 */
export function proxyOverrideOf(
	options: Pick<
		ApiHandlerOptions,
		| "openAiProxyMode"
		| "openAiProxyUrl"
		| "openAiTlsCaPath"
		| "openAiTlsCertPath"
		| "openAiTlsKeyPath"
		| "openAiTlsPassphrase"
	>,
): ProxyOverride {
	return {
		mode: options.openAiProxyMode,
		url: options.openAiProxyUrl,
		// 証明書も同じ指定に載せる。チャット・モデルの一覧・接続テストが同じ証明書で接続する。
		tls: {
			caPath: options.openAiTlsCaPath,
			certPath: options.openAiTlsCertPath,
			keyPath: options.openAiTlsKeyPath,
			passphrase: options.openAiTlsPassphrase,
		},
	}
}
