import { describe, it, expect, vi, beforeEach } from "vitest"

import { runStreamingLoop } from "../runStreamingLoop"

vi.mock("../makeNextChunkWithAbort", () => ({ makeNextChunkWithAbort: vi.fn() }))
vi.mock("../processStreamChunk", () => ({ processStreamChunk: vi.fn() }))
vi.mock("../checkAbortOrInterruption", () => ({ checkAbortOrInterruption: vi.fn() }))
vi.mock("../makeDrainStreamInBackground", () => ({ makeDrainStreamInBackground: vi.fn() }))

import { makeNextChunkWithAbort } from "../makeNextChunkWithAbort"
import { processStreamChunk } from "../processStreamChunk"
import { checkAbortOrInterruption } from "../checkAbortOrInterruption"
import { makeDrainStreamInBackground } from "../makeDrainStreamInBackground"

const mockedNext = vi.mocked(makeNextChunkWithAbort)
const mockedProcess = vi.mocked(processStreamChunk)
const mockedCheck = vi.mocked(checkAbortOrInterruption)
const mockedDrain = vi.mocked(makeDrainStreamInBackground)

/** `{done,value}` の並びを順に返す nextChunkWithAbort を仕込む。 */
function feedChunks(seq: Array<{ done: boolean; value?: unknown }>) {
	let i = 0
	mockedNext.mockReturnValue((async () => seq[i++]) as never)
}

function makeDeps(
	opts: {
		queued?: boolean
		content?: { type: string }[]
		toolCalls?: number
		controller?: AbortController
	} = {},
) {
	const host = {
		taskId: "t1",
		messageStore: { clineMessages: [] },
		saveClineMessages: vi.fn(async () => {}),
		stream: {
			currentRequestAbortController: opts.controller,
			assistantMessageContent: opts.content ?? [],
			streamingToolCallIndices: new Map(Array.from({ length: opts.toolCalls ?? 0 }, (_, i) => [`c${i}`, i])),
		},
		messageQueueService: { isEmpty: () => !opts.queued },
	}
	return {
		host,
		presentAssistantMessage: vi.fn(),
		say: vi.fn(async () => {}),
		abortStream: vi.fn(async () => {}),
		updateApiReqMsg: vi.fn(),
		updateClineMessage: vi.fn(async () => {}),
	}
}

const stream = { [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true }) }) } as never
const tokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: undefined } as never

beforeEach(() => {
	vi.clearAllMocks()
	// 既定：chunk を assistantMessage に連結して返す（メッセージ引き回しの検証用）
	mockedProcess.mockImplementation((async (_d: unknown, chunk: unknown, prev: any) => ({
		reasoningMessage: prev.reasoningMessage,
		assistantMessage: prev.assistantMessage + String(chunk),
	})) as never)
	mockedCheck.mockResolvedValue({ stop: false } as never)
	mockedDrain.mockReturnValue(vi.fn(async () => {}) as never)
})

describe("runStreamingLoop", () => {
	it("全 chunk を順に processStreamChunk へ流し、assistantMessage を引き回す", async () => {
		feedChunks([{ done: false, value: "A" }, { done: false, value: "B" }, { done: true }])

		const result = await runStreamingLoop(makeDeps() as never, stream, tokens, 0)

		expect(mockedProcess).toHaveBeenCalledTimes(2)
		expect(result.assistantMessage).toBe("AB")
	})

	it("undefined chunk はスキップして次へ進む", async () => {
		feedChunks([{ done: false, value: undefined }, { done: false, value: "B" }, { done: true }])

		const result = await runStreamingLoop(makeDeps() as never, stream, tokens, 0)

		expect(mockedProcess).toHaveBeenCalledTimes(1)
		expect(result.assistantMessage).toBe("B")
	})

	it("checkAbortOrInterruption が stop なら suffix を足して break（残 chunk は処理しない）", async () => {
		feedChunks([{ done: false, value: "A" }, { done: false, value: "B" }, { done: true }])
		mockedCheck.mockResolvedValue({ stop: true, assistantMessageSuffix: "|X" } as never)

		const result = await runStreamingLoop(makeDeps() as never, stream, tokens, 0)

		expect(mockedProcess).toHaveBeenCalledTimes(1)
		expect(result.assistantMessage).toBe("A|X")
	})

	it("ループ後に drainStream を fire-and-forget で起動する", async () => {
		const drainFn = vi.fn((..._args: unknown[]) => Promise.resolve())
		mockedDrain.mockReturnValue(drainFn as never)
		feedChunks([{ done: false, value: "A" }, { done: true }])

		await runStreamingLoop(makeDeps() as never, stream, tokens, 3)

		expect(mockedDrain).toHaveBeenCalledTimes(1)
		expect(drainFn).toHaveBeenCalledTimes(1)
		// drainStream(lastApiReqIndex, iterator, item, lastApiReqIndex)
		expect(drainFn.mock.calls[0][0]).toBe(3)
		expect(drainFn.mock.calls[0][3]).toBe(3)
	})

	it("chunk が無くても（即 done）drain を起動して空メッセージを返す", async () => {
		feedChunks([{ done: true }])

		const result = await runStreamingLoop(makeDeps() as never, stream, tokens, 0)

		expect(mockedProcess).not.toHaveBeenCalled()
		expect(mockedDrain).toHaveBeenCalledTimes(1)
		expect(result).toEqual({ assistantMessage: "", reasoningMessage: "", yieldedToUserInput: false })
	})

	it("drainStream（fire-and-forget）が失敗しても throw せず console.error で握りつぶす", async () => {
		mockedDrain.mockReturnValue(
			vi.fn(async () => {
				throw new Error("drain boom")
			}) as never,
		)
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {})
		feedChunks([{ done: true }])

		await expect(runStreamingLoop(makeDeps() as never, stream, tokens, 0)).resolves.toBeDefined()
		// fire-and-forget の rejection が microtask で処理されるのを待つ
		await new Promise((r) => setTimeout(r, 0))

		expect(errSpy).toHaveBeenCalledWith("Background usage collection failed:", expect.any(Error))
		errSpy.mockRestore()
	})

	describe("作業中の入力が届いたとき", () => {
		it("考えや文章だけの間なら、接続を切って止め、残りは読まない", async () => {
			feedChunks([{ done: false, value: "A" }, { done: false, value: "B" }, { done: true }])
			const controller = new AbortController()

			const result = await runStreamingLoop(
				makeDeps({ queued: true, content: [{ type: "text" }], controller }) as never,
				stream,
				tokens,
				0,
			)

			expect(result).toEqual({ assistantMessage: "A", reasoningMessage: "", yieldedToUserInput: true })
			expect(mockedProcess).toHaveBeenCalledTimes(1)
			expect(controller.signal.aborted).toBe(true)
			// 切った応答の使用量は集めない。
			expect(mockedDrain).not.toHaveBeenCalled()
		})

		it("接続の取っ手が無くても止める", async () => {
			feedChunks([{ done: false, value: "A" }, { done: true }])

			const result = await runStreamingLoop(makeDeps({ queued: true }) as never, stream, tokens, 0)

			expect(result.yieldedToUserInput).toBe(true)
		})

		it("道具の呼び出しを受け取り始めていたら止めない", async () => {
			feedChunks([{ done: false, value: "A" }, { done: false, value: "B" }, { done: true }])

			const result = await runStreamingLoop(makeDeps({ queued: true, toolCalls: 1 }) as never, stream, tokens, 0)

			expect(result.yieldedToUserInput).toBe(false)
			expect(result.assistantMessage).toBe("AB")
		})

		it("道具の呼び出しが内容に入っていたら止めない", async () => {
			feedChunks([{ done: false, value: "A" }, { done: true }])

			const result = await runStreamingLoop(
				makeDeps({ queued: true, content: [{ type: "text" }, { type: "tool_use" }] }) as never,
				stream,
				tokens,
				0,
			)

			expect(result.yieldedToUserInput).toBe(false)
		})

		it("入力が無ければ止めない", async () => {
			feedChunks([{ done: false, value: "A" }, { done: true }])

			const result = await runStreamingLoop(makeDeps({ queued: false }) as never, stream, tokens, 0)

			expect(result.yieldedToUserInput).toBe(false)
			expect(mockedDrain).toHaveBeenCalledTimes(1)
		})

		it("止めるかの判定より、中断の判定を先にする", async () => {
			feedChunks([{ done: false, value: "A" }, { done: true }])
			mockedCheck.mockResolvedValue({ stop: true } as never)

			const result = await runStreamingLoop(makeDeps({ queued: true }) as never, stream, tokens, 0)

			expect(result.yieldedToUserInput).toBe(false)
		})
	})
})
