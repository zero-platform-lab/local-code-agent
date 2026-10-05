// npx vitest run core/assistant-message/__tests__/defensiveBranches.spec.ts
//
// ここは「通常入力では到達しないが、依存が Error/文字列以外を返すと通る防御分岐」を、
// 依存を意図的に誤動作させて実測で埋めるためのファイル。ignore コメントに逃げず本物の分岐を通す。
// それぞれ依存モジュールを丸ごと贋物にするので、他の spec と混ざらないよう独立ファイルにしている。
//   - NativeToolCallParser.parseToolCall: buildNativeArgs が Error 以外を throw した場合の String() 化
//
// presentToolUse の「toolError が文字列以外を返した場合の固定文言」は、toolError が常に
// JSON.stringify の結果（文字列）を返すため届かない分岐だった。分岐ごと消した。

import { describe, it, expect, vi } from "vitest"

// buildNativeArgs が Error でない値を投げる（NativeToolCallParser 用）
vi.mock("../nativeToolArgs", () => ({
	buildNativeArgs: vi.fn(() => {
		// Error インスタンスではない値を投げる → catch 内 `String(error)` 側を通す
		throw { synthetic: true }
	}),
}))

import { NativeToolCallParser } from "../NativeToolCallParser"

describe("NativeToolCallParser.parseToolCall — 非 Error の throw", () => {
	it("Error でない値が投げられても String() 化して握りつぶし null を返す", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {})

		const result = NativeToolCallParser.parseToolCall({
			id: "x",
			name: "read_file",
			arguments: JSON.stringify({ path: "a.ts" }),
		})

		expect(result).toBeNull()
		spy.mockRestore()
	})
})
