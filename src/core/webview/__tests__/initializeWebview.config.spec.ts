// npx vitest run core/webview/__tests__/initializeWebview.config.spec.ts
//
// VS Code の設定が変わったときに、画面へ知らせること。チャットの文字は、GitHub Copilot と
// 同じ chat.fontSize / chat.fontFamily に従う。変わったら状態を送り直し、画面が反映する。

vi.mock("vscode", () => ({}))
vi.mock("../../../integrations/theme/getTheme", () => ({ getTheme: vi.fn(async () => ({ name: "dark" })) }))
vi.mock("../../../integrations/terminal/Terminal", () => ({ Terminal: {} }))
vi.mock("../../../activate/webviewPanelRegistry", () => ({ setPanel: vi.fn() }))

import { onConfigurationChanged } from "../initializeWebview"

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
