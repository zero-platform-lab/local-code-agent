import { describe, it, expect, vi } from "vitest"

import type { ContentBlockParam } from "@openai-agent/types"

import { checkMistakeLimit } from "../checkMistakeLimit"
import { MistakeTracker } from "../MistakeTracker"

const READ_FAILURE = { tool: "read_file", args: '{"path":""}', error: "Missing value for required parameter 'path'." }
const NO_TOOL = { error: "The response did not call any tool." }
/** 引数を持たない失敗（引数を解析できなかった呼び出しなど）。 */
const NO_ARGS = { tool: "no_such_tool", error: "Unknown tool." }

function makeDeps(opts: { count?: number; limit?: number } = {}) {
	const tracker = new MistakeTracker(opts.limit ?? 5)
	tracker.count = opts.count ?? 0
	tracker.noteFailure(READ_FAILURE)
	tracker.noteFailure(NO_TOOL)
	tracker.noteFailure(NO_ARGS)
	const say = vi.fn((..._a: unknown[]) => Promise.resolve())
	// 上限に達しても利用者には聞かない。渡されても呼ばないことを確かめる。
	const ask = vi.fn()
	const deps = { host: { mistakeTracker: tracker }, say, ask }
	return { deps, tracker, say, ask }
}

function toolResult(content: string): ContentBlockParam[] {
	return [{ type: "tool_result", tool_use_id: "call_1", content }]
}

const resultText = (content: ContentBlockParam[]) => (content[0] as { content: string }).content

describe("checkMistakeLimit", () => {
	it("limit が 0（無効）なら count に関わらず発火しない", async () => {
		const { deps, say, ask } = makeDeps({ limit: 0, count: 99 })
		const content = toolResult("x")

		const result = await checkMistakeLimit(deps as never, content)

		expect(result).toEqual({ action: "none" })
		expect(content).toEqual(toolResult("x"))
		expect(say).not.toHaveBeenCalled()
		expect(ask).not.toHaveBeenCalled()
	})

	it("count が limit 未満なら発火しない", async () => {
		const { deps, say } = makeDeps({ limit: 5, count: 4 })
		const content = toolResult("x")

		const result = await checkMistakeLimit(deps as never, content)

		expect(result).toEqual({ action: "none" })
		expect(content).toEqual(toolResult("x"))
		expect(say).not.toHaveBeenCalled()
	})

	it.each([5, 6])("count が %i（上限 5 以上）なら、利用者に聞かずに知らせを足し、画面にも出す", async (count) => {
		const { deps, tracker, say, ask } = makeDeps({ limit: 5, count })
		const content = toolResult("previous result")

		const result = await checkMistakeLimit(deps as never, content)

		expect(result).toEqual({ action: "notice" })
		expect(ask).not.toHaveBeenCalled()
		expect(say).toHaveBeenCalledExactlyOnceWith(
			"mistake_recovery",
			JSON.stringify({ count, failures: [READ_FAILURE, NO_TOOL, NO_ARGS] }),
		)
		const text = resultText(content)
		expect(text.startsWith("previous result\n\n[Recovery notice]")).toBe(true)
		expect(text).toContain(`Your last ${count} actions failed in a row.`)
		expect(text).toContain(`1. read_file {"path":""} -> Missing value for required parameter 'path'.`)
		expect(text).toContain("2. (no tool call) -> The response did not call any tool.")
		expect(text).toContain("3. no_such_tool -> Unknown tool.")
		// 回数と中身は数え直す。何回送っても止めない。
		expect(tracker.count).toBe(0)
		expect(tracker.recent).toEqual([])
	})
})
