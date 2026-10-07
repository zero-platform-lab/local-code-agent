// npx vitest run core/webview/__tests__/generateSystemPrompt.spec.ts
//
// 設定画面で確かめるシステムプロンプト。タスクが送るもの（buildSystemPrompt）と同じ設定を
// 渡さないと、画面で確かめたプロンプトと実際に送るプロンプトが食い違う。

import * as vscode from "vscode"

import { generateSystemPrompt } from "../generateSystemPrompt"
import { SYSTEM_PROMPT } from "../../prompts/system"
import { buildApiHandler } from "../../../api"

vi.mock("vscode", () => ({
	workspace: { getConfiguration: vi.fn() },
}))

vi.mock("../../prompts/system", () => ({ SYSTEM_PROMPT: vi.fn(async () => "prompt") }))

vi.mock("../../../api", () => ({
	buildApiHandler: vi.fn(() => ({ getModel: () => ({ info: { isStealthModel: false } }) })),
}))

const mockedSystemPrompt = vi.mocked(SYSTEM_PROMPT)

function makeProvider(state: Record<string, unknown> = {}) {
	return {
		context: {} as never,
		cwd: "/w",
		getState: vi.fn(async () => ({ apiConfiguration: {}, ...state })),
		getMcpHub: vi.fn(() => undefined),
		getSkillsManager: vi.fn(() => undefined),
		getCurrentTask: vi.fn(() => undefined),
	}
}

function stubConfig(values: Record<string, unknown>) {
	vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({
		get: (key: string, defaultValue?: unknown) => (key in values ? values[key] : defaultValue),
	} as never)
}

const settingsArg = () => mockedSystemPrompt.mock.calls[0][11]

beforeEach(() => {
	mockedSystemPrompt.mockClear()
})

describe("generateSystemPrompt", () => {
	it("「インラインターミナルを使用」の設定を SYSTEM_PROMPT に渡す", async () => {
		stubConfig({ useAgentRules: false })

		const provider = makeProvider({ terminalShellIntegrationDisabled: false, mcpEnabled: true })

		await generateSystemPrompt(provider as never, { type: "getSystemPrompt", mode: "research" })

		expect(settingsArg()).toMatchObject({ terminalShellIntegrationDisabled: false, useAgentRules: false })
		expect(provider.getMcpHub).toHaveBeenCalledOnce()
		expect(mockedSystemPrompt.mock.calls[0][5]).toBe("research")
	})

	it("mode と useAgentRules が無ければ既定（code・true）を使う", async () => {
		stubConfig({})

		await generateSystemPrompt(makeProvider() as never, { type: "getSystemPrompt" })

		expect(mockedSystemPrompt.mock.calls[0][5]).toBe("code")
		expect(settingsArg()).toMatchObject({ useAgentRules: true })
	})

	it("接続の設定からモデルを作れなくても、プロンプトは作る", async () => {
		stubConfig({})
		vi.mocked(buildApiHandler).mockImplementationOnce(() => {
			throw new Error("no model")
		})
		const error = vi.spyOn(console, "error").mockImplementation(() => {})

		await expect(generateSystemPrompt(makeProvider() as never, { type: "getSystemPrompt" })).resolves.toBe("prompt")

		expect(settingsArg()).toMatchObject({ isStealthModel: undefined })
		error.mockRestore()
	})
})
