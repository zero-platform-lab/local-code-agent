// npx vitest run core/tools/__tests__/ToolRepetitionDetector.spec.ts

import type { ToolName } from "@openai-agent/types"

import type { ToolUse } from "../../../shared/tools"

import { REPETITION_THRESHOLDS, ToolRepetitionDetector } from "../ToolRepetitionDetector"

function call(name: string, params: Record<string, string> = {}, nativeArgs?: Record<string, unknown>): ToolUse {
	return { type: "tool_use", name: name as ToolName, params, partial: false, nativeArgs } as ToolUse
}

/** 同じ呼び出しと結果を n 回記録し、段階の並びを返す。 */
function levels(detector: ToolRepetitionDetector, n: number, tool = call("read_file", { path: "a.js" }), result = "r") {
	return Array.from({ length: n }, () => detector.record(tool, result).level)
}

describe("ToolRepetitionDetector", () => {
	it("同じ呼び出しが同じ結果を返すたびに数え、3 回目で注意、5 回目で立て直し、7 回目で止める", () => {
		expect(REPETITION_THRESHOLDS).toEqual({ nudge: 3, replan: 5, stop: 7 })
		expect(levels(new ToolRepetitionDetector(), 8)).toEqual([
			"none",
			"none",
			"nudge",
			"nudge",
			"replan",
			"replan",
			"stop",
			"stop",
		])
	})

	it("回数を返す", () => {
		const detector = new ToolRepetitionDetector()
		levels(detector, 2)
		expect(detector.record(call("read_file", { path: "a.js" }), "r")).toEqual({ level: "nudge", count: 3 })
	})

	// 以前は結果を見ずに止めていた。ファイルが外で変わって結果が違えば、読み直しは正当である。
	it("結果が違えば、同じ呼び出しでも数えない", () => {
		const detector = new ToolRepetitionDetector()
		const tool = call("execute_command", { command: "npm test" })
		expect([1, 2, 3, 4].map((i) => detector.record(tool, `run ${i}`).level)).toEqual([
			"none",
			"none",
			"none",
			"none",
		])
	})

	it("引数が違えば数えない。引数のキーの順は問わない", () => {
		const detector = new ToolRepetitionDetector()
		detector.record(call("read_file", { path: "a.js" }), "r")
		detector.record(call("read_file", { path: "b.js" }), "r")
		expect(detector.record(call("read_file", { path: "a.js" }), "r").count).toBe(2)

		const ordered = new ToolRepetitionDetector()
		ordered.record(call("search_files", { path: "src", regex: "x" }), "r")
		expect(ordered.record(call("search_files", { regex: "x", path: "src" }), "r").count).toBe(2)
	})

	it("nativeArgs も引数として比べる（空なら比べない）", () => {
		const detector = new ToolRepetitionDetector()
		detector.record(call("read_file", {}, { path: "a.js" }), "r")
		expect(detector.record(call("read_file", {}, { path: "b.js" }), "r").count).toBe(1)
		expect(detector.record(call("read_file", {}, {}), "r").count).toBe(1)
		expect(detector.record(call("read_file", {}), "r").count).toBe(2)
	})

	// 連続でなくてもよい。A・B・A・B と交互に回るループも捕まえる。
	it("交互に回る繰り返しも数える", () => {
		const detector = new ToolRepetitionDetector()
		const a = call("read_file", { path: "a.js" })
		const b = call("execute_command", { command: "npm test" })
		const seen = [a, b, a, b, a, b].map((tool) => detector.record(tool, "same").level)
		expect(seen).toEqual(["none", "none", "none", "none", "nudge", "nudge"])
	})

	it("ファイルを書き換えたら、それまでの回数は今の状態に当てはまらない", () => {
		const detector = new ToolRepetitionDetector()
		const test = call("execute_command", { command: "npm test" })
		levels(detector, 2, test, "fail")
		detector.noteFileState("src/a.js", "v2")
		expect(detector.record(test, "fail").count).toBe(1)
	})

	// 書き換えて元に戻すのは、状態も元に戻る。前進ではない。
	it("ファイルを元の中身に戻したら、前の回数に続けて数える", () => {
		const detector = new ToolRepetitionDetector()
		const test = call("execute_command", { command: "npm test" })
		detector.noteFileState("src/a.js", "v1")
		levels(detector, 2, test, "fail")
		detector.noteFileState("src/a.js", "v2")
		detector.record(test, "fail")
		detector.noteFileState("src/a.js", "v1")
		expect(detector.record(test, "fail").count).toBe(3)
	})

	it("ファイルの状態は、記録した順に依らない", () => {
		const one = new ToolRepetitionDetector()
		one.noteFileState("a", "1")
		one.noteFileState("b", "2")
		const two = new ToolRepetitionDetector()
		two.noteFileState("b", "2")
		two.noteFileState("a", "1")
		const tool = call("execute_command", { command: "npm test" })
		levels(one, 2, tool)
		levels(two, 2, tool)
		expect(one.record(tool, "r").count).toBe(two.record(tool, "r").count)
	})

	it("消したファイルは、空の中身とは別の状態として扱う", () => {
		const detector = new ToolRepetitionDetector()
		const tool = call("execute_command", { command: "ls" })
		detector.noteFileState("a", "")
		detector.record(tool, "r")
		detector.noteFileState("a", undefined)
		expect(detector.record(tool, "r").count).toBe(1)
	})

	it("書き換えたファイルを、パスの順で返す", () => {
		const detector = new ToolRepetitionDetector()
		expect(detector.changedFiles()).toEqual([])
		detector.noteFileState("src/b.js", "x")
		detector.noteFileState("src/a.js", undefined)
		expect(detector.changedFiles()).toEqual(["src/a.js", "src/b.js"])
	})

	// 4k の実機で、必須の引数を欠いた質問が、利用者に届く前に同じエラーを返し続けた。
	// 利用者が答えたら reset で数え直すので、道具の種類で外す必要は無い。
	it("質問の道具も、同じ結果が続けば数える", () => {
		expect(
			levels(new ToolRepetitionDetector(), 3, call("ask_followup_question", { question: "x" }), "error"),
		).toEqual(["none", "none", "nudge"])
	})

	it("連続ミスの上限が 0 以下（上限なし）なら止めず、立て直しまでにする", () => {
		expect(levels(new ToolRepetitionDetector(0), 8).slice(4)).toEqual(["replan", "replan", "replan", "replan"])
		expect(levels(new ToolRepetitionDetector(-1), 8).at(-1)).toBe("replan")
	})

	it("reset で回数を 0 に戻す。ファイルの状態は残す", () => {
		const detector = new ToolRepetitionDetector()
		detector.noteFileState("a", "1")
		levels(detector, 6)
		detector.reset()
		expect(detector.record(call("read_file", { path: "a.js" }), "r").count).toBe(1)
		expect(detector.changedFiles()).toEqual(["a"])
	})
})
