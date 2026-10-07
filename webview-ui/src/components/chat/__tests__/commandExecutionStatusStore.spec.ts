// npx vitest run src/components/chat/__tests__/commandExecutionStatusStore.spec.ts

import {
	getCommandExecutionState,
	MAX_TRACKED_EXECUTIONS,
	receiveCommandExecutionMessage,
	resetCommandExecutionStates,
} from "../commandExecutionStatusStore"

const status = (data: Record<string, unknown>) =>
	({ type: "commandExecutionStatus", text: JSON.stringify(data) }) as never

beforeEach(() => {
	resetCommandExecutionStates()
})

describe("commandExecutionStatusStore", () => {
	it("部品が無くても、window に届いた通知を覚える", () => {
		window.dispatchEvent(
			new MessageEvent("message", {
				data: {
					type: "commandExecutionStatus",
					text: JSON.stringify({ executionId: "w", status: "started", pid: 1, command: "x" }),
				},
			}),
		)

		expect(getCommandExecutionState("w").status).toMatchObject({ status: "started", pid: 1 })
	})

	it("出力・別の経路への切り替え・終了を、互いに上書きせずに覚える", () => {
		receiveCommandExecutionMessage(status({ executionId: "e", status: "started", pid: 2, command: "x" }))
		receiveCommandExecutionMessage(status({ executionId: "e", status: "output", output: "hello" }))
		receiveCommandExecutionMessage(status({ executionId: "e", status: "fallback" }))

		expect(getCommandExecutionState("e")).toEqual({
			status: { executionId: "e", status: "started", pid: 2, command: "x" },
			output: "hello",
			fellBack: true,
		})

		receiveCommandExecutionMessage(status({ executionId: "e", status: "exited", exitCode: 0 }))

		expect(getCommandExecutionState("e")).toMatchObject({ status: { status: "exited" }, output: "hello" })
	})

	it("ほかのメッセージ・読めない通知・空のメッセージは無視する", () => {
		receiveCommandExecutionMessage({ type: "state" } as never)
		receiveCommandExecutionMessage({ type: "commandExecutionStatus", text: "not json" } as never)
		receiveCommandExecutionMessage(undefined)

		expect(getCommandExecutionState("e")).toEqual({ status: null, output: "", fellBack: false })
	})

	it("上限を超えたら、いちばん長く更新されていない実行から捨てる", () => {
		for (let i = 0; i < MAX_TRACKED_EXECUTIONS; i++) {
			receiveCommandExecutionMessage(status({ executionId: `x${i}`, status: "output", output: String(i) }))
		}
		// x0 を更新して最近のものにする。次に溢れたときは x1 が捨てられる。
		receiveCommandExecutionMessage(status({ executionId: "x0", status: "output", output: "again" }))
		receiveCommandExecutionMessage(status({ executionId: "new", status: "output", output: "n" }))

		expect(getCommandExecutionState("x0").output).toBe("again")
		expect(getCommandExecutionState("x1").output).toBe("")
		expect(getCommandExecutionState("x2").output).toBe("2")
		expect(getCommandExecutionState("new").output).toBe("n")
	})
})
