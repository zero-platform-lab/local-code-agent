// npx vitest run core/task/__tests__/describeMistake.spec.ts
//
// 立て直しの知らせ（FR-LOOP-09）に載せる、失敗の中身の取り出し方と、知らせの置き方。

import { describe, it, expect } from "vitest"

import type { ContentBlockParam } from "@openai-agent/types"

import {
	attachRecoveryNotice,
	findReturnedText,
	MAX_ARGS_CHARS,
	MAX_ERROR_CHARS,
	summarizeArgs,
	summarizeToolError,
} from "../describeMistake"
import { MAX_RECENT_MISTAKES, MistakeTracker } from "../MistakeTracker"
import { formatResponse } from "../../prompts/responses"

describe("summarizeToolError", () => {
	it("toolError の JSON からは error を取り、ツールの使い方の繰り返し（空行の後ろ）は落とす", () => {
		const text = formatResponse.toolError(formatResponse.missingToolParameterError("path"))

		expect(summarizeToolError(text)).toBe(
			"Missing value for required parameter 'path'. Please retry with complete response.",
		)
	})

	it("error が無ければ message を使う", () => {
		expect(summarizeToolError(JSON.stringify({ status: "error", message: "Access blocked" }))).toBe(
			"Access blocked",
		)
	})

	it("error も message も文字列でなければ、JSON の文をそのまま使う", () => {
		const text = JSON.stringify({ status: "error", error: 3, message: "" })

		expect(summarizeToolError(text)).toBe(text)
	})

	it.each(["null", "42"])("JSON でも物でない値（%s）は、そのまま使う", (text) => {
		expect(summarizeToolError(text)).toBe(text)
	})

	it("JSON でない文はそのまま使う", () => {
		expect(summarizeToolError('Unknown tool "x". This tool does not exist.')).toBe(
			'Unknown tool "x". This tool does not exist.',
		)
	})

	it("空の文には、文が無いことを書く", () => {
		expect(summarizeToolError("")).toBe("(no error text)")
		expect(summarizeToolError("\n\nrest")).toBe("(no error text)")
	})

	it("上限を 1 字でも超える文は切り、切ったことを示す。上限ちょうどは切らない", () => {
		expect(summarizeToolError("a".repeat(MAX_ERROR_CHARS))).toBe("a".repeat(MAX_ERROR_CHARS))
		expect(summarizeToolError("a".repeat(MAX_ERROR_CHARS + 1))).toBe(`${"a".repeat(MAX_ERROR_CHARS)}…`)
	})
})

describe("summarizeArgs", () => {
	it.each([undefined, null])("引数が無い（%s）なら undefined", (args) => {
		expect(summarizeArgs(args)).toBeUndefined()
	})

	it("引数を 1 行の JSON にし、上限を超えたら切る", () => {
		expect(summarizeArgs({ path: "a.ts" })).toBe('{"path":"a.ts"}')
		const long = summarizeArgs({ content: "x".repeat(MAX_ARGS_CHARS) })!
		expect(long).toHaveLength(MAX_ARGS_CHARS + 1)
		expect(long.endsWith("…")).toBe(true)
	})

	it("JSON にできない引数（循環）でも落ちずに文にする", () => {
		const cyclic: Record<string, unknown> = {}
		cyclic.self = cyclic

		expect(summarizeArgs(cyclic)).toBe("[object Object]")
	})
})

describe("findReturnedText", () => {
	const content = [
		{ type: "text", text: "earlier" },
		{ type: "tool_result", tool_use_id: "a", content: "result a" },
		{
			type: "tool_result",
			tool_use_id: "b",
			content: [{ type: "text", text: "b1" }, { type: "image" }, { type: "text", text: "b2" }],
		},
		{ type: "tool_result", tool_use_id: "c" },
		{ type: "image" },
	] as never

	it("tool_use_id で引いた結果の文を返す（文字列）", () => {
		expect(findReturnedText(content, "a")).toBe("result a")
	})

	it("結果が配列なら、文のブロックをつなぐ", () => {
		expect(findReturnedText(content, "b")).toBe("b1\nb2")
	})

	it("結果に本文が無い、または id で引けない・id が無いときは、最後の文のブロックを返す", () => {
		expect(findReturnedText(content, "c")).toBe("earlier")
		expect(findReturnedText(content, "zz")).toBe("earlier")
		expect(findReturnedText(content, undefined)).toBe("earlier")
	})

	it("文が 1 つも無ければ空", () => {
		expect(findReturnedText([{ type: "image" }] as never, undefined)).toBe("")
	})
})

describe("attachRecoveryNotice", () => {
	it("最後のツールの結果（文字列）の末尾に足す。前の結果と、後ろの文には足さない", () => {
		const content: ContentBlockParam[] = [
			{ type: "tool_result", tool_use_id: "a", content: "first" },
			{ type: "tool_result", tool_use_id: "b", content: "second" },
			{ type: "text", text: "<environment_details>" },
		]

		attachRecoveryNotice(content, "NOTICE")

		expect(content).toEqual([
			{ type: "tool_result", tool_use_id: "a", content: "first" },
			{ type: "tool_result", tool_use_id: "b", content: "second\n\nNOTICE" },
			{ type: "text", text: "<environment_details>" },
		])
	})

	it("結果が配列なら、文のブロックとして足す", () => {
		const content: ContentBlockParam[] = [
			{ type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "x" }] },
		]

		attachRecoveryNotice(content, "NOTICE")

		expect(content[0]).toEqual({
			type: "tool_result",
			tool_use_id: "a",
			content: [
				{ type: "text", text: "x" },
				{ type: "text", text: "NOTICE" },
			],
		})
	})

	it("結果に本文が無ければ、知らせを本文にする", () => {
		const content: ContentBlockParam[] = [{ type: "tool_result", tool_use_id: "a" }]

		attachRecoveryNotice(content, "NOTICE")

		expect(content[0]).toEqual({ type: "tool_result", tool_use_id: "a", content: "NOTICE" })
	})

	it("ツールの結果が無ければ、文のブロックとして末尾に足す", () => {
		const content: ContentBlockParam[] = [{ type: "text", text: "[ERROR] You did not use a tool" }]

		attachRecoveryNotice(content, "NOTICE")

		expect(content).toEqual([
			{ type: "text", text: "[ERROR] You did not use a tool" },
			{ type: "text", text: "NOTICE" },
		])
	})
})

describe("formatResponse.mistakeRecovery", () => {
	it("失敗を古い順に番号を付けて並べ、原因を調べる手順と、利用者の発言でないことを書く", () => {
		const text = formatResponse.mistakeRecovery(2, [
			{ tool: "read_file", error: "Missing value for required parameter 'path'." },
			{ error: "The response did not call any tool." },
		])

		expect(text.split("\n")).toEqual([
			"[Recovery notice] Your last 2 actions failed in a row. Do not retry the same way.",
			"Recent failures (oldest first):",
			"1. read_file -> Missing value for required parameter 'path'.",
			"2. (no tool call) -> The response did not call any tool.",
			"Before your next action, find the cause:",
			"- Re-read the definition of the tool you are calling, and pass every required parameter with the exact name and type it defines.",
			"- Re-read the task and your recent results, and check that this step still makes sense.",
			"- If the same approach keeps failing, choose a different tool or approach. If the task cannot be done as specified, explain why with attempt_completion.",
			"(This is an automated message from the system, not from the user.)",
		])
	})

	it("覚えた失敗が無ければ、一覧の行を出さない", () => {
		const text = formatResponse.mistakeRecovery(3, [])

		expect(text).not.toContain("Recent failures")
		expect(text.startsWith("[Recovery notice] Your last 3 actions failed in a row.")).toBe(true)
	})
})

describe("MistakeTracker", () => {
	it("0 に戻すと覚えた失敗も捨てる。0 以外への変更では捨てない", () => {
		const tracker = new MistakeTracker(5)
		tracker.count++
		tracker.noteFailure({ error: "a" })
		tracker.count = 3

		expect(tracker.recent).toEqual([{ error: "a" }])

		tracker.count = 0

		expect(tracker.count).toBe(0)
		expect(tracker.recent).toEqual([])
	})

	it(`覚えるのは新しい ${MAX_RECENT_MISTAKES} 件まで（古いものから捨てる）`, () => {
		const tracker = new MistakeTracker(0)
		for (let i = 0; i <= MAX_RECENT_MISTAKES; i++) tracker.noteFailure({ error: String(i) })

		expect(tracker.recent).toHaveLength(MAX_RECENT_MISTAKES)
		expect(tracker.recent[0]).toEqual({ error: "1" })
		expect(tracker.recent[MAX_RECENT_MISTAKES - 1]).toEqual({ error: String(MAX_RECENT_MISTAKES) })
	})
})
