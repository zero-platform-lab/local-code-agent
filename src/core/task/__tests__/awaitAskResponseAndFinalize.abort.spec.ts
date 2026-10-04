// npx vitest run core/task/__tests__/awaitAskResponseAndFinalize.abort.spec.ts
//
// 承認待ちの途中でタスクを止めたら、待つのをやめること。本物の p-wait-for で、
// 「待っている → 止める」の移り変わりを 1 つの試験の中で確かめる。以前は、止めた
// タスクの承認待ちが 100ms ごとの確認とともに残り続けた。

import { describe, it, expect, vi } from "vitest"

import { awaitAskResponseAndFinalize } from "../awaitAskResponseAndFinalize"
import { AskState } from "../AskState"

describe("awaitAskResponseAndFinalize: 待っている間に止める", () => {
	it("止めると、応答が無くても待つのをやめて投げる", async () => {
		const askState = new AskState()
		askState.lastMessageTs = 100
		const host = {
			askState,
			taskId: "t1",
			instanceId: "i1",
			abort: false,
			emit: vi.fn(),
			messageQueueService: { isEmpty: () => true, dequeueMessage: vi.fn() },
			handleUserAskResponse: vi.fn(),
		}
		const waiting = awaitAskResponseAndFinalize(host, {
			askTs: 100,
			timeouts: [],
			type: "command",
			shouldDrainQueuedMessageForAsk: false,
		})
		const outcome = waiting.then(
			() => "resolved",
			(error: Error) => error.message,
		)

		// 止める前は待ち続けている。
		const pending = await Promise.race([
			outcome,
			new Promise((resolve) => setTimeout(() => resolve("pending"), 300)),
		])
		expect(pending).toBe("pending")

		host.abort = true

		const settled = await Promise.race([
			outcome,
			new Promise((resolve) => setTimeout(() => resolve("pending"), 1_000)),
		])
		expect(settled).toBe("[Agent#ask] task t1.i1 aborted")
	})
})
