import { VSCodeTextField } from "@vscode/webview-ui-toolkit/react"

import type { ProviderSettings } from "@openai-agent/types"

import { useAppTranslation } from "@/i18n/TranslationContext"

type ModelTlsSettingsControlProps = {
	apiConfiguration: ProviderSettings
	setApiConfigurationField: <K extends keyof ProviderSettings>(
		field: K,
		value: ProviderSettings[K],
		isUserAction?: boolean,
	) => void
}

type TlsField = "openAiTlsCaPath" | "openAiTlsCertPath" | "openAiTlsKeyPath" | "openAiTlsPassphrase"

/**
 * API 設定プロファイル単位の証明書を編集するコントロール。
 *
 * 社内の LLM の窓口は、専用の CA で署名した証明書を使っていたり、共有のクライアント証明書を
 * 求めたりする。どちらもファイルの場所で指定する。パスワードは API キーと同じく SecretStorage に置く。
 */
export const ModelTlsSettingsControl = ({
	apiConfiguration,
	setApiConfigurationField,
}: ModelTlsSettingsControlProps) => {
	const { t } = useAppTranslation()

	const field = (name: TlsField, label: string, placeholder: string, type: "text" | "password" = "text") => (
		<VSCodeTextField
			value={apiConfiguration?.[name] || ""}
			type={type}
			onInput={(event) => setApiConfigurationField(name, (event.target as HTMLInputElement).value)}
			placeholder={placeholder}
			data-testid={`model-tls-${name}`}
			className="w-full">
			<label className="block mb-1">{label}</label>
		</VSCodeTextField>
	)

	return (
		<div className="flex flex-col gap-2">
			<div>
				<div className="font-medium">{t("settings:tls.model.title")}</div>
				<div className="text-sm text-vscode-descriptionForeground">{t("settings:tls.model.description")}</div>
			</div>
			{field("openAiTlsCaPath", t("settings:tls.model.caPath"), "C:\\certs\\ca.pem")}
			{field("openAiTlsCertPath", t("settings:tls.model.certPath"), "C:\\certs\\client.pfx")}
			{field("openAiTlsKeyPath", t("settings:tls.model.keyPath"), "C:\\certs\\client.key")}
			{field("openAiTlsPassphrase", t("settings:tls.model.passphrase"), "", "password")}
		</div>
	)
}

/**
 * 接続テストとモデルの一覧の取得で、画面が拡張へ送る経路の値。拡張は同じ名前で読み
 * （`proxyOverrideOf`）、チャットと同じ proxy と証明書で接続する。送る項目を 1 か所にまとめ、
 * どちらかで証明書を送り忘れて、その操作だけ証明書なしで接続することを防ぐ。
 */
export function modelConnectionValues(apiConfiguration: ProviderSettings | undefined) {
	return {
		openAiProxyMode: apiConfiguration?.openAiProxyMode,
		openAiProxyUrl: apiConfiguration?.openAiProxyUrl,
		openAiTlsCaPath: apiConfiguration?.openAiTlsCaPath,
		openAiTlsCertPath: apiConfiguration?.openAiTlsCertPath,
		openAiTlsKeyPath: apiConfiguration?.openAiTlsKeyPath,
		openAiTlsPassphrase: apiConfiguration?.openAiTlsPassphrase,
	}
}
