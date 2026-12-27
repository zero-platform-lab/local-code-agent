import type { ToolUse } from "../../../shared/tools"
import { REPETITION_THRESHOLDS, ToolRepetitionDetector } from "../../tools/ToolRepetitionDetector"
import { Task } from "../Task"
import { AskState } from "../AskState"

// Keep this test focused: if a queued message arrives while Task.ask() is blocked,
// it should be consumed and used to fulfill the ask.

describe("Task.ask queued message drain", () => {
	it("consumes queued message while blocked on followup ask", async () => {
		const task = Object.create(Task.prototype) as Task
		;(task as any).abort = false
		;(task as any).toolRepetitionDetector = new ToolRepetitionDetector(3)
		;(task as any).messageStore = { clineMessages: [], apiConversationHistory: [] }
		;(task as any).askState = new AskState()

		// Message queue service exists in constructor; for unit test we can attach a real one.
		const { MessageQueueService } = await import("../../message-queue/MessageQueueService")
		;(task as any).messageQueueService = new MessageQueueService()

		// Minimal stubs used by ask()
		;(task as any).addToClineMessages = vi.fn(async () => {})
		;(task as any).saveClineMessages = vi.fn(async () => {})
		;(task as any).updateClineMessage = vi.fn(async () => {})
		;(task as any).checkpointSave = vi.fn(async () => {})
		;(task as any).emit = vi.fn()
		;(task as any).providerRef = { deref: () => undefined }

		const askPromise = task.ask("followup", "Q?", false)

		// Simulate webview queuing the user's selection text while the ask is pending.
		;(task as any).messageQueueService.addMessage("picked answer")

		const result = await askPromise
		expect(result.response).toBe("messageResponse")
		expect(result.text).toBe("picked answer")
	})

	it("does not consume queued messages for command_output asks", async () => {
		const task = Object.create(Task.prototype) as Task
		;(task as any).abort = false
		;(task as any).messageStore = { clineMessages: [], apiConversationHistory: [] }
		;(task as any).askState = new AskState()

		const { MessageQueueService } = await import("../../message-queue/MessageQueueService")
		;(task as any).messageQueueService = new MessageQueueService()
		;(task as any).addToClineMessages = vi.fn(async () => {})
		;(task as any).saveClineMessages = vi.fn(async () => {})
		;(task as any).updateClineMessage = vi.fn(async () => {})
		;(task as any).checkpointSave = vi.fn(async () => {})
		;(task as any).emit = vi.fn()
		;(task as any).providerRef = { deref: () => undefined }

		const askPromise = task.ask("command_output", "command is still running...", false)
		;(task as any).messageQueueService.addMessage("1+1=?")

		setTimeout(() => {
			task.approveAsk()
		}, 0)

		const result = await askPromise

		expect(result.response).toBe("yesButtonClicked")
		expect(result.text).toBeUndefined()
		expect((task as any).messageQueueService.isEmpty()).toBe(false)
		expect((task as any).messageQueueService.messages[0]?.text).toBe("1+1=?")
	})
})

// 入力と承認は別。承認の確認の最中に待ち行列へ入った入力は、承認を兼ねずに残り、
// 次の要求の境目で利用者の発言として渡る（takeUserInterjections.ts）。以前は承認を兼ね、
// 入力は道具の結果の先頭に混ざっていた。
describe("Task.ask: 承認の確認は待ち行列の入力を使わない", () => {
	it.each(["tool", "command", "use_mcp_server"] as const)("%s の確認では入力を残し、承認を待つ", async (type) => {
		const task = Object.create(Task.prototype) as Task
		;(task as any).abort = false
		;(task as any).toolRepetitionDetector = new ToolRepetitionDetector(3)
		;(task as any).messageStore = { clineMessages: [], apiConversationHistory: [] }
		;(task as any).askState = new AskState()
		const { MessageQueueService } = await import("../../message-queue/MessageQueueService")
		;(task as any).messageQueueService = new MessageQueueService()
		;(task as any).addToClineMessages = vi.fn(async () => {})
		;(task as any).saveClineMessages = vi.fn(async () => {})
		;(task as any).updateClineMessage = vi.fn(async () => {})
		;(task as any).checkpointSave = vi.fn(async () => {})
		;(task as any).emit = vi.fn()
		;(task as any).providerRef = { deref: () => undefined }
		;(task as any).messageQueueService.addMessage("also add a comment")
		const askPromise = task.ask(type, "approve?", false)
		// 確認の待ちが何度か回っても（100ms ごと）、入力を使わない。
		await new Promise((r) => setTimeout(r, 250))
		expect((task as any).messageQueueService.messages.map((m: { text: string }) => m.text)).toEqual([
			"also add a comment",
		])

		task.approveAsk()
		const result = await askPromise
		expect(result).toMatchObject({ response: "yesButtonClicked", text: undefined })
		expect((task as any).messageQueueService.isEmpty()).toBe(false)
	})
})

// 繰り返しの判定の回数は、人が応答したら 0 に戻り、自動で応答したら残る。
// 同じ ask を、人の応答と自動拒否のそれぞれで終わらせて、前後をまたいで確かめる。
describe("Task.ask の応答と繰り返しの判定", () => {
	const tool: ToolUse = {
		type: "tool_use",
		name: "execute_command",
		params: { command: "npm test" },
		partial: false,
	}

	async function makeTask() {
		const task = Object.create(Task.prototype) as Task
		;(task as any).abort = false
		;(task as any).toolRepetitionDetector = new ToolRepetitionDetector(3)
		;(task as any).messageStore = { clineMessages: [], apiConversationHistory: [] }
		;(task as any).askState = new AskState()
		const { MessageQueueService } = await import("../../message-queue/MessageQueueService")
		;(task as any).messageQueueService = new MessageQueueService()
		;(task as any).addToClineMessages = vi.fn(async () => {})
		;(task as any).saveClineMessages = vi.fn(async () => {})
		;(task as any).updateClineMessage = vi.fn(async () => {})
		;(task as any).checkpointSave = vi.fn(async () => {})
		;(task as any).emit = vi.fn()
		;(task as any).providerRef = { deref: () => undefined }

		// 同じ呼び出しが同じ結果を、止める回数の 1 つ前まで返したことにする。次の 1 回が止める段階に当たる
		for (let i = 0; i < REPETITION_THRESHOLDS.stop - 1; i++) {
			expect(task.toolRepetitionDetector.record(tool, "same").level).not.toBe("stop")
		}
		return task
	}

	it("人の応答（承認）を受けたら、次の同じ呼び出しを通す", async () => {
		const task = await makeTask()

		const askPromise = task.ask("tool", "run npm test?", false)
		setTimeout(() => task.handleUserAskResponse("yesButtonClicked"), 0)
		const result = await askPromise

		expect(result.response).toBe("yesButtonClicked")
		expect(task.toolRepetitionDetector.record(tool, "same").level).toBe("none")
	})

	it("自動拒否（denyAsk）で終わったら回数を残し、次の同じ呼び出しを止める", async () => {
		const task = await makeTask()

		const askPromise = task.ask("tool", "run npm test?", false)
		setTimeout(() => task.denyAsk(), 0)
		const result = await askPromise

		expect(result.response).toBe("noButtonClicked")
		expect(task.toolRepetitionDetector.record(tool, "same").level).toBe("stop")
	})

	// 自動の拒否は、理由を ask の戻り値で返す。presentToolUse がそれを画面とモデルへ伝える。
	// 以前は理由を持たず、利用者の拒否と区別できなかった。
	it("自動の拒否（autoDenyAsk）は、理由を ask の戻り値に載せ、次の ask には残さない", async () => {
		const task = await makeTask()
		const reason = { kind: "deniedCommand", command: "rm -rf build", prefix: "rm -rf" } as const

		const denied = task.ask("tool", "run npm test?", false)
		setTimeout(() => task.autoDenyAsk(reason), 0)
		const result = await denied

		expect(result).toMatchObject({ response: "noButtonClicked", autoDenyReason: reason })
		// 自動の拒否も人の応答ではないので、回数を残す（denyAsk と同じ）。
		expect(task.toolRepetitionDetector.record(tool, "same").level).toBe("stop")

		const next = task.ask("tool", "run npm test?", false)
		setTimeout(() => task.handleUserAskResponse("noButtonClicked"), 0)
		expect((await next).autoDenyReason).toBeUndefined()
	})

	it("画面からの応答（handleUserAskResponse）でも、次の同じ呼び出しを通す", async () => {
		const task = await makeTask()

		const askPromise = task.ask("tool", "run npm test?", false)
		setTimeout(() => task.handleUserAskResponse("noButtonClicked"), 0)
		await askPromise

		expect(task.toolRepetitionDetector.record(tool, "same").level).toBe("none")
	})
})
