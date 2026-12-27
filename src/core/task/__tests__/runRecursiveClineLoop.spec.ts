import { describe, it, expect, vi, beforeEach } from "vitest"

import { runRecursiveClineLoop } from "../runRecursiveClineLoop"

vi.mock("../checkMistakeLimit", () => ({ checkMistakeLimit: vi.fn() }))
vi.mock("../prepareRequestCycle", () => ({ prepareRequestCycle: vi.fn() }))
vi.mock("../runOneRequest", () => ({ runOneRequest: vi.fn() }))

import { checkMistakeLimit } from "../checkMistakeLimit"
import { prepareRequestCycle } from "../prepareRequestCycle"
import { runOneRequest } from "../runOneRequest"

const mockedCheckMistake = vi.mocked(checkMistakeLimit)
const mockedPrepare = vi.mocked(prepareRequestCycle)
const mockedRunOne = vi.mocked(runOneRequest)

function makeDeps(hostOverrides: Record<string, unknown> = {}) {
	const host = {
		abort: false,
		taskId: "t1",
		instanceId: "i1",
		mistakeTracker: { count: 0, limit: 3 },
		ask: vi.fn(),
		say: vi.fn(),
		messageQueueService: { dequeueMessage: vi.fn(() => undefined) },
		messageStore: { apiConversationHistory: [] },
		...hostOverrides,
	}
	return {
		host,
		provider: {},
		stampLastGlobalApiRequestTime: vi.fn(),
		presentAssistantMessage: vi.fn(),
	} as never
}

beforeEach(() => {
	vi.clearAllMocks()
	mockedCheckMistake.mockResolvedValue({ action: "none" } as never)
	mockedPrepare.mockResolvedValue({ lastApiReqIndex: 0 } as never)
	mockedRunOne.mockResolvedValue({ action: "break" } as never)
})

describe("runRecursiveClineLoop", () => {
	it("abort されていたら pop 直後に throw し、リクエストは走らせない", async () => {
		const deps = makeDeps({ abort: true })

		await expect(runRecursiveClineLoop(deps, [], false)).rejects.toThrow(
			"[Agent#recursivelyMakeAgentRequests] task t1.i1 aborted",
		)
		expect(mockedRunOne).not.toHaveBeenCalled()
	})

	it("action=break で正常終了し false を返す", async () => {
		mockedRunOne.mockResolvedValue({ action: "break" } as never)

		const result = await runRecursiveClineLoop(makeDeps(), [], false)

		expect(result).toBe(false)
		expect(mockedRunOne).toHaveBeenCalledTimes(1)
	})

	it("action=abandoned は continue し、スタックが尽きたら false", async () => {
		mockedRunOne.mockResolvedValue({ action: "abandoned" } as never)

		const result = await runRecursiveClineLoop(makeDeps(), [], false)

		expect(result).toBe(false)
		expect(mockedRunOne).toHaveBeenCalledTimes(1)
	})

	it("nextStackItem を push すると次の反復で処理される", async () => {
		mockedRunOne
			.mockResolvedValueOnce({
				nextStackItem: { userContent: [], includeFileDetails: false, retryAttempt: 1 },
			} as never)
			.mockResolvedValueOnce({ action: "break" } as never)

		const result = await runRecursiveClineLoop(makeDeps(), [], false)

		expect(result).toBe(false)
		expect(mockedRunOne).toHaveBeenCalledTimes(2)
	})

	it("retryAttempt を持たない nextStackItem を push しても ?? 0 で 0 扱いになる", async () => {
		// 82/93 行目の `currentItem.retryAttempt ?? 0` の既定側（retryAttempt 欠落）を踏む。
		mockedRunOne
			.mockResolvedValueOnce({
				nextStackItem: { userContent: [], includeFileDetails: false },
			} as never)
			.mockResolvedValueOnce({ action: "break" } as never)

		const result = await runRecursiveClineLoop(makeDeps(), [], false)

		expect(result).toBe(false)
		expect(mockedRunOne).toHaveBeenCalledTimes(2)
		// 2 回目の prepare / runOne に retryAttempt=0 が渡る
		expect((mockedPrepare.mock.calls[1][1] as { retryAttempt: number }).retryAttempt).toBe(0)
		expect((mockedRunOne.mock.calls[1][1] as { currentRetryAttempt: number }).currentRetryAttempt).toBe(0)
	})

	it("次の要求を持たない continue は、スタックが尽きて false を返す", async () => {
		mockedRunOne.mockResolvedValue({ action: "continue" } as never)

		const result = await runRecursiveClineLoop(makeDeps(), [], false)

		expect(result).toBe(false)
		expect(mockedRunOne).toHaveBeenCalledTimes(1)
	})

	it("runOneRequest が throw したら true を返す（親がタスク終了する）", async () => {
		mockedRunOne.mockRejectedValue(new Error("boom"))

		const result = await runRecursiveClineLoop(makeDeps(), [], false)

		expect(result).toBe(true)
	})

	it("連続ミスの判定には当該リクエストの userContent を渡し、足した知らせがそのまま送られる", async () => {
		const notice = { type: "text", text: "[Recovery notice] ..." }
		mockedCheckMistake.mockImplementation((async (_deps: unknown, content: unknown[]) => {
			content.push(notice)
			return { action: "notice" }
		}) as never)

		await runRecursiveClineLoop(makeDeps(), [{ type: "text", text: "orig" }] as never, false)

		// prepareRequestCycle に渡る currentUserContent に、判定が足した知らせが含まれる
		const secondArg = mockedPrepare.mock.calls[0][1] as { currentUserContent: unknown[] }
		expect(secondArg.currentUserContent).toEqual([{ type: "text", text: "orig" }, notice])
	})

	it("連続ミスの判定に、host の say を渡す", async () => {
		const say = vi.fn()
		mockedCheckMistake.mockImplementation((async (deps: any) => {
			await deps.say("mistake_recovery", "{}")
			return { action: "notice" }
		}) as never)

		await runRecursiveClineLoop(makeDeps({ say }), [], false)

		expect(say).toHaveBeenCalledWith("mistake_recovery", "{}")
	})

	it("要求ごとに待ち行列の入力を取り出し、この要求の userContent に足してから準備する", async () => {
		const queue = [{ id: "q1", timestamp: 1, text: "also do X" }]
		const say = vi.fn()
		mockedRunOne
			.mockResolvedValueOnce({
				action: "continue",
				nextStackItem: { userContent: [], includeFileDetails: false },
			} as never)
			.mockResolvedValueOnce({ action: "break" } as never)

		await runRecursiveClineLoop(
			makeDeps({ say, messageQueueService: { dequeueMessage: vi.fn(() => queue.shift()) } }),
			[{ type: "text", text: "orig" }] as never,
			false,
		)

		const first = mockedPrepare.mock.calls[0][1] as { currentUserContent: { text?: string }[] }
		expect(first.currentUserContent.map((b) => b.text)).toEqual([
			"orig",
			expect.stringContaining("<user_message>\nalso do X\n</user_message>"),
		])
		expect(say).toHaveBeenCalledWith("user_feedback", "also do X", undefined)
		// 取り出した入力は次の要求に持ち越さない。
		const second = mockedPrepare.mock.calls[1][1] as { currentUserContent: unknown[] }
		expect(second.currentUserContent).toEqual([])
	})
})
