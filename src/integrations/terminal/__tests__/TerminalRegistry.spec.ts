// npx vitest run src/integrations/terminal/__tests__/TerminalRegistry.spec.ts

import * as vscode from "vscode"
import { Terminal } from "../Terminal"
import { TerminalRegistry } from "../TerminalRegistry"

const PAGER = process.platform === "win32" ? "" : "cat"

vi.mock("execa", () => ({
	execa: vi.fn(),
}))

describe("TerminalRegistry", () => {
	let mockCreateTerminal: any

	beforeEach(() => {
		mockCreateTerminal = vi.spyOn(vscode.window, "createTerminal").mockImplementation(
			(..._args: any[]) =>
				({
					exitStatus: undefined,
					name: "Agent",
					processId: Promise.resolve(123),
					creationOptions: {},
					state: {
						isInteractedWith: true,
						shell: { id: "test-shell", executable: "/bin/bash", args: [] },
					},
					dispose: vi.fn(),
					hide: vi.fn(),
					show: vi.fn(),
					sendText: vi.fn(),
					shellIntegration: {
						executeCommand: vi.fn(),
					},
				}) as any,
		)
	})

	describe("getIdleTaskTerminal", () => {
		it("タスクの空いているターミナルを、cwd によらず返す。複数あれば最後に作ったもの", () => {
			const first = TerminalRegistry.createTerminal("/w/a", "vscode")
			const second = TerminalRegistry.createTerminal("/w/b", "vscode")
			first.taskId = "idle-1"
			second.taskId = "idle-1"

			expect(TerminalRegistry.getIdleTaskTerminal("idle-1", "vscode")).toBe(second)
		})

		it("動いているターミナル・ほかのタスク・ほかの実行の方式のターミナルは返さない", () => {
			const busy = TerminalRegistry.createTerminal("/w/a", "vscode")
			busy.taskId = "idle-2"
			busy.busy = true
			const other = TerminalRegistry.createTerminal("/w/a", "vscode")
			other.taskId = "idle-other"
			const execa = TerminalRegistry.createTerminal("/w/a", "execa")
			execa.taskId = "idle-2"

			expect(TerminalRegistry.getIdleTaskTerminal("idle-2", "vscode")).toBeUndefined()
			expect(TerminalRegistry.getIdleTaskTerminal("idle-2", "execa")).toBe(execa)
		})
	})

	describe("createTerminal", () => {
		it("creates terminal with PAGER set appropriately for platform", () => {
			TerminalRegistry.createTerminal("/test/path", "vscode")

			expect(mockCreateTerminal).toHaveBeenCalledWith({
				cwd: "/test/path",
				name: "Agent",
				iconPath: expect.any(Object),
				env: {
					PAGER,
					// git のページャ（less）の制御列が出力に残らないようにする
					GIT_PAGER: "cat",
					ROO_ACTIVE: "true",
					VTE_VERSION: "0",
				},
			})
		})

		it("adds PROMPT_COMMAND when Terminal.getCommandDelay() > 0", () => {
			// Set command delay to 50ms for this test
			const originalDelay = Terminal.getCommandDelay()
			Terminal.setCommandDelay(50)

			try {
				TerminalRegistry.createTerminal("/test/path", "vscode")

				expect(mockCreateTerminal).toHaveBeenCalledWith({
					cwd: "/test/path",
					name: "Agent",
					iconPath: expect.any(Object),
					env: {
						PAGER,
						GIT_PAGER: "cat",
						ROO_ACTIVE: "true",
						PROMPT_COMMAND: "sleep 0.05",
						VTE_VERSION: "0",
					},
				})
			} finally {
				// Restore original delay
				Terminal.setCommandDelay(originalDelay)
			}
		})
	})
})
