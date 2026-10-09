// npx vitest run core/webview/__tests__/initializeWebview.config.spec.ts
//
// 起動したときに、保存した端末の設定を適用すること。
// VS Code の設定が変わったときに、画面へ知らせること。チャットの文字は、GitHub Copilot と
// 同じ chat.fontSize / chat.fontFamily に従う。変わったら状態を送り直し、画面が反映する。

vi.mock("vscode", () => ({}))
vi.mock("../../../integrations/theme/getTheme", () => ({ getTheme: vi.fn(async () => ({ name: "dark" })) }))
vi.mock("../../../integrations/terminal/Terminal", () => ({ Terminal: {} }))
vi.mock("../../../activate/webviewPanelRegistry", () => ({ setPanel: vi.fn() }))

import { Terminal } from "../../../integrations/terminal/Terminal"
import { applyTerminalSettings, onConfigurationChanged } from "../initializeWebview"

const event = (...changed: string[]) => ({ affectsConfiguration: (section: string) => changed.includes(section) })

function makeHost() {
	return { postMessageToWebview: vi.fn(async () => {}), postStateToWebview: vi.fn(async () => {}) }
}

describe("onConfigurationChanged", () => {
	it.each(["chat.fontSize", "chat.fontFamily"])("%s が変わったら、状態を送り直す", async (section) => {
		const host = makeHost()

		await onConfigurationChanged(host, event(section) as never)

		expect(host.postStateToWebview).toHaveBeenCalledTimes(1)
		expect(host.postMessageToWebview).not.toHaveBeenCalled()
	})

	it("配色が変わったら、配色の名前を送る（状態は送り直さない）", async () => {
		const host = makeHost()

		await onConfigurationChanged(host, event("workbench.colorTheme") as never)

		expect(host.postMessageToWebview).toHaveBeenCalledWith({
			type: "theme",
			text: JSON.stringify({ name: "dark" }),
		})
		expect(host.postStateToWebview).not.toHaveBeenCalled()
	})

	it("関係のない設定や、イベントが無いときは何もしない", async () => {
		const host = makeHost()

		await onConfigurationChanged(host, event("editor.fontSize") as never)
		await onConfigurationChanged(host, undefined)

		expect(host.postMessageToWebview).not.toHaveBeenCalled()
		expect(host.postStateToWebview).not.toHaveBeenCalled()
	})
})

describe("applyTerminalSettings", () => {
	const setters = {
		setShellIntegrationTimeout: vi.fn(),
		setShellIntegrationDisabled: vi.fn(),
		setCommandDelay: vi.fn(),
		setTerminalZdotdir: vi.fn(),
		setExecaShellPath: vi.fn(),
	}

	beforeEach(() => {
		Object.assign(Terminal, setters, { defaultShellIntegrationTimeout: 5000 })
		for (const setter of Object.values(setters)) setter.mockClear()
	})

	it("保存したシェルの指定を、起動したときに適用する", async () => {
		await applyTerminalSettings({
			getState: async () => ({ execaShellPath: "/bin/zsh", terminalCommandDelay: 50 }),
		})

		expect(setters.setExecaShellPath).toHaveBeenCalledWith("/bin/zsh")
		expect(setters.setCommandDelay).toHaveBeenCalledWith(50)
	})

	it("保存していなければ、既定の値を適用する（シェルの指定は外す）", async () => {
		await applyTerminalSettings({ getState: async () => ({}) })

		expect(setters.setExecaShellPath).toHaveBeenCalledWith(undefined)
		expect(setters.setShellIntegrationTimeout).toHaveBeenCalledWith(5000)
		expect(setters.setShellIntegrationDisabled).toHaveBeenCalledWith(false)
		expect(setters.setCommandDelay).toHaveBeenCalledWith(0)
		expect(setters.setTerminalZdotdir).toHaveBeenCalledWith(false)
	})

	it("状態を読めなければ、ログに出して受け止める（拡張ホストに例外を残さない）", async () => {
		const error = new Error("boom")
		const log = vi.spyOn(console, "error").mockImplementation(() => {})

		await expect(applyTerminalSettings({ getState: () => Promise.reject(error) })).resolves.toBeUndefined()

		expect(log).toHaveBeenCalledWith("[initializeWebview] failed to apply terminal settings:", error)
		expect(setters.setExecaShellPath).not.toHaveBeenCalled()
		log.mockRestore()
	})
})
