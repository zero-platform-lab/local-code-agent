import { describe, it, expect, vi } from "vitest"

import { drainQueuedMessageForAsk } from "../drainQueuedMessageForAsk"

function makeHost(message?: { text?: string; images?: string[] }) {
	return {
		messageQueueService: { dequeueMessage: vi.fn(() => message) },
		handleUserAskResponse: vi.fn((..._a: unknown[]) => {}),
	}
}

describe("drainQueuedMessageForAsk", () => {
	it("queue が空なら何もしない", () => {
		const host = makeHost(undefined)

		drainQueuedMessageForAsk(host as never)

		expect(host.handleUserAskResponse).not.toHaveBeenCalled()
	})

	// 承認の確認では呼ばれない（runAskFlow が除く）。入力は承認を兼ねず、利用者の言葉として答える。
	it("取り出した入力を messageResponse として渡す（承認として扱わない）", () => {
		const host = makeHost({ text: "hi", images: ["img"] })

		drainQueuedMessageForAsk(host as never)

		expect(host.handleUserAskResponse).toHaveBeenCalledWith("messageResponse", "hi", ["img"])
	})
})
