// npx vitest run src/components/settings/__tests__/ModelTlsSettingsControl.spec.tsx

import { render, screen, fireEvent } from "@/utils/test-utils"

import type { ProviderSettings } from "@openai-agent/types"

import { ModelTlsSettingsControl, modelConnectionValues } from "../ModelTlsSettingsControl"

vi.mock("@src/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeTextField: ({ children, value, onInput, type, ...rest }: any) => (
		<label>
			{children}
			<input
				data-testid={rest["data-testid"]}
				type={type === "password" ? "password" : "text"}
				value={value}
				onChange={(event) => onInput?.(event)}
			/>
		</label>
	),
}))

const renderControl = (apiConfiguration: Partial<ProviderSettings> = {}) => {
	const setApiConfigurationField = vi.fn()
	render(
		<ModelTlsSettingsControl
			apiConfiguration={apiConfiguration as ProviderSettings}
			setApiConfigurationField={setApiConfigurationField}
		/>,
	)
	return { setApiConfigurationField }
}

describe("ModelTlsSettingsControl", () => {
	it("保存済みの値を出す。パスワードは伏せる", () => {
		renderControl({
			openAiTlsCaPath: "C:/certs/ca.pem",
			openAiTlsCertPath: "C:/certs/client.pfx",
			openAiTlsPassphrase: "pw",
		})

		expect(screen.getByTestId("model-tls-openAiTlsCaPath")).toHaveValue("C:/certs/ca.pem")
		expect(screen.getByTestId("model-tls-openAiTlsCertPath")).toHaveValue("C:/certs/client.pfx")
		expect(screen.getByTestId("model-tls-openAiTlsKeyPath")).toHaveValue("")
		expect(screen.getByTestId("model-tls-openAiTlsPassphrase")).toHaveAttribute("type", "password")
		expect(screen.getByTestId("model-tls-openAiTlsCaPath")).toHaveAttribute("type", "text")
		expect(screen.getByText("settings:tls.model.description")).toBeInTheDocument()
	})

	it.each([
		["openAiTlsCaPath", "/certs/ca.pem"],
		["openAiTlsCertPath", "/certs/client.pem"],
		["openAiTlsKeyPath", "/certs/client.key"],
		["openAiTlsPassphrase", "secret"],
	] as const)("%s に入力すると、その項目に入れる", (name, value) => {
		const { setApiConfigurationField } = renderControl()

		fireEvent.change(screen.getByTestId(`model-tls-${name}`), { target: { value } })

		expect(setApiConfigurationField).toHaveBeenCalledWith(name, value)
	})
})

describe("modelConnectionValues", () => {
	it("拡張が読む名前（proxyOverrideOf）で、proxy と証明書の値を返す", () => {
		expect(
			modelConnectionValues({
				openAiProxyMode: "custom",
				openAiProxyUrl: "socks5://p:1080",
				openAiTlsCaPath: "a",
				openAiTlsCertPath: "b",
				openAiTlsKeyPath: "c",
				openAiTlsPassphrase: "d",
			} as ProviderSettings),
		).toStrictEqual({
			openAiProxyMode: "custom",
			openAiProxyUrl: "socks5://p:1080",
			openAiTlsCaPath: "a",
			openAiTlsCertPath: "b",
			openAiTlsKeyPath: "c",
			openAiTlsPassphrase: "d",
		})
	})

	it("設定が無くても落ちない", () => {
		expect(modelConnectionValues(undefined)).toStrictEqual({
			openAiProxyMode: undefined,
			openAiProxyUrl: undefined,
			openAiTlsCaPath: undefined,
			openAiTlsCertPath: undefined,
			openAiTlsKeyPath: undefined,
			openAiTlsPassphrase: undefined,
		})
	})
})
