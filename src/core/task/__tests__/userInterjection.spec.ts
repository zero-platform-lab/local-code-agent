// npx vitest run core/task/__tests__/userInterjection.spec.ts
import { describe, it, expect } from "vitest"

import {
	USER_INTERJECTION_PREFIX,
	formatUserInterjection,
	isUserInterjectionText,
} from "../../../shared/userInterjection"
import { splitUserInterjection, userInterjectionBlocks } from "../userInterjection"

describe("formatUserInterjection / isUserInterjectionText", () => {
	it("作業中であることを先頭に書き、本文は @ の展開の対象になるよう <user_message> で囲む", () => {
		expect(formatUserInterjection("do X")).toBe(
			`${USER_INTERJECTION_PREFIX}\n<user_message>\ndo X\n</user_message>`,
		)
	})

	it("印は先頭だけで判定する（本文の途中に同じ文があっても入力とみなさない）", () => {
		expect(isUserInterjectionText(formatUserInterjection("x"))).toBe(true)
		expect(isUserInterjectionText(`note: ${USER_INTERJECTION_PREFIX}`)).toBe(false)
		expect(isUserInterjectionText("<user_message>\nx\n</user_message>")).toBe(false)
	})
})

describe("userInterjectionBlocks", () => {
	it("入力ごとに文章を置き、画像はその直後に置く", () => {
		expect(
			userInterjectionBlocks([
				{ id: "1", timestamp: 1, text: "a", images: ["data:image/jpeg;base64,BB"] },
				{ id: "2", timestamp: 2, text: "b" },
			]),
		).toEqual([
			{ type: "text", text: formatUserInterjection("a") },
			{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BB" } },
			{ type: "text", text: formatUserInterjection("b") },
		])
	})
})

describe("splitUserInterjection", () => {
	it("印の無い中身はそのまま前側に置く", () => {
		const content = [{ type: "text" as const, text: "a" }]
		expect(splitUserInterjection(content)).toEqual({ before: content, interjection: [] })
	})

	it("最初の印から末尾までを入力とする（@ の展開で増えたブロックも入力に付く）", () => {
		const tool = { type: "tool_result" as const, tool_use_id: "c1", content: "ok" }
		const input = { type: "text" as const, text: formatUserInterjection("see @/a.ts") }
		const expanded = { type: "text" as const, text: "file a.ts ..." }
		expect(splitUserInterjection([tool, input, expanded])).toEqual({
			before: [tool],
			interjection: [input, expanded],
		})
	})
})
