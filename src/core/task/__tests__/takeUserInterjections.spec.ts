// npx vitest run core/task/__tests__/takeUserInterjections.spec.ts
import { describe, it, expect, vi } from "vitest"

import type { AgentMessage, QueuedMessage } from "@openai-agent/types"

import { MessageQueueService } from "../../message-queue/MessageQueueService"
import { formatUserInterjection } from "../../../shared/userInterjection"
import { takeUserInterjections } from "../takeUserInterjections"

function makeHost(queued: Array<Pick<QueuedMessage, "text" | "images">>, history: AgentMessage[] = []) {
	const messageQueueService = new MessageQueueService()
	for (const m of queued) messageQueueService.addMessage(m.text, m.images)
	return {
		messageQueueService,
		messageStore: { apiConversationHistory: history },
		say: vi.fn(async () => {}),
	}
}

const turn: AgentMessage[] = [
	{ type: "message", role: "user", content: "task" },
	{ type: "message", role: "assistant", content: "ok" },
	{ type: "function_call", call_id: "c1", name: "read_file", arguments: "{}" },
	{ type: "function_call_output", call_id: "c1", output: "body" },
	{ type: "message", role: "user", content: "env" },
]

describe("takeUserInterjections", () => {
	it("待ち行列が空なら何も変えない", async () => {
		const host = makeHost([])
		const request = { userContent: [{ type: "text" as const, text: "a" }] }

		await takeUserInterjections(host, request)

		expect(request.userContent).toEqual([{ type: "text", text: "a" }])
		expect(host.say).not.toHaveBeenCalled()
	})

	it("全部取り出し、送った順に画面へ出し、印付きの文章（と画像）として末尾に足す", async () => {
		const host = makeHost([{ text: "one" }, { text: "two", images: ["data:image/png;base64,AA"] }])
		const request = { userContent: [{ type: "text" as const, text: "a" }] as never[] }

		await takeUserInterjections(host, request)

		expect(host.messageQueueService.isEmpty()).toBe(true)
		expect(host.say.mock.calls).toEqual([
			["user_feedback", "one", undefined],
			["user_feedback", "two", ["data:image/png;base64,AA"]],
		])
		expect(request.userContent).toEqual([
			{ type: "text", text: "a" },
			{ type: "text", text: formatUserInterjection("one") },
			{ type: "text", text: formatUserInterjection("two") },
			{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } },
		])
	})

	it("最初の要求（番がまだ記録に無い）では記録に触れない", async () => {
		const history = [...turn]
		const host = makeHost([{ text: "x" }], history)
		const request = { userContent: [], retryAttempt: 0 }

		await takeUserInterjections(host, request)

		expect(history).toEqual(turn)
		expect(request).not.toHaveProperty("userMessageWasRemoved", true)
	})

	// 途中で切れた応答の送り直しでは、この番は記録に残っている。入力を含めて入れ直させる。
	it("番が記録に残る送り直しでは、番を外して入れ直させる", async () => {
		const history = [...turn]
		const host = makeHost([{ text: "x" }], history)
		const request = { userContent: [], retryAttempt: 1, userMessageWasRemoved: false }

		await takeUserInterjections(host, request)

		expect(history).toEqual(turn.slice(0, 3))
		expect(request.userMessageWasRemoved).toBe(true)
	})

	it("番を既に外した送り直し（空の応答）では、記録をそれ以上外さない", async () => {
		const history = turn.slice(0, 3)
		const host = makeHost([{ text: "x" }], history)
		const request = { userContent: [], retryAttempt: 1, userMessageWasRemoved: true }

		await takeUserInterjections(host, request)

		expect(history).toEqual(turn.slice(0, 3))
	})

	it("入力が無ければ、送り直しでも記録に触れない", async () => {
		const history = [...turn]
		const host = makeHost([], history)
		const request = { userContent: [], retryAttempt: 1, userMessageWasRemoved: false }

		await takeUserInterjections(host, request)

		expect(history).toEqual(turn)
		expect(request.userMessageWasRemoved).toBe(false)
	})
})
