// npx vitest run core/tools/__tests__/ToolRepetitionDetector.spec.ts

import type { ToolName } from "@openai-agent/types"

import type { ToolUse } from "../../../shared/tools"

import { REPETITION_THRESHOLDS, REPETITION_WINDOW, ToolRepetitionDetector } from "../ToolRepetitionDetector"

function call(name: string, params: Record<string, string> = {}, nativeArgs?: Record<string, unknown>): ToolUse {
	return { type: "tool_use", name: name as ToolName, params, partial: false, nativeArgs } as ToolUse
}

/** 同じ呼び出しと結果を n 回記録し、段階の並びを返す。 */
function levels(detector: ToolRepetitionDetector, n: number, tool = call("read_file", { path: "a.js" }), result = "r") {
	return Array.from({ length: n }, () => detector.record(tool, result).level)
}

describe("ToolRepetitionDetector", () => {
	// 各段階の 1 つ前と当日を並べて確かめる（4→5、7→8、19→20）。
	it("同じ呼び出しが同じ結果を返すたびに数え、5 回目で注意、8 回目で立て直し、20 回目で止める", () => {
		expect(REPETITION_THRESHOLDS).toEqual({ nudge: 5, replan: 8, stop: 20 })
		expect(levels(new ToolRepetitionDetector(), 21)).toEqual([
			...Array(4).fill("none"),
			...Array(3).fill("nudge"),
			...Array(12).fill("replan"),
			"stop",
			"stop",
		])
	})

	it("回数を返す", () => {
		const detector = new ToolRepetitionDetector()
		levels(detector, 4)
		expect(detector.record(call("read_file", { path: "a.js" }), "r")).toEqual({ level: "nudge", count: 5 })
	})

	// 以前は結果を見ずに止めていた。ファイルが外で変わって結果が違えば、読み直しは正当である。
	it("結果が違えば、同じ呼び出しでも数えない", () => {
		const detector = new ToolRepetitionDetector()
		const tool = call("execute_command", { command: "npm test" })
		// 止める回数（20）を超えて呼んでも、毎回 1 回目として数える。
		const seen = Array.from({ length: 21 }, (_, i) => detector.record(tool, `run ${i}`))
		expect(seen.map((v) => v.count)).toEqual(Array(21).fill(1))
		expect(seen.map((v) => v.level)).toEqual(Array(21).fill("none"))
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
		const seen = [a, b, a, b, a, b, a, b, a, b].map((tool) => detector.record(tool, "same").level)
		expect(seen).toEqual(["none", "none", "none", "none", "none", "none", "none", "none", "nudge", "nudge"])
	})

	// 停止を 20 回目にしたので、交互に回るループは窓（30 回）の中で 15 回にしか届かない。
	// 止めず、知らせと立て直しまでにする（停止を減らすため、利用者が選んだ）。
	it("交互のループは、いくら続いても止めず、立て直しまでにする", () => {
		expect(REPETITION_WINDOW).toBe(30)
		const detector = new ToolRepetitionDetector()
		const a = call("read_file", { path: "a.js" })
		const b = call("execute_command", { command: "npm test" })
		const seen = Array.from({ length: 100 }, (_, i) => detector.record(i % 2 === 0 ? a : b, "same"))
		expect(seen.map((v) => v.level)).not.toContain("stop")
		expect(Math.max(...seen.map((v) => v.count))).toBe(15)
		expect(seen.at(-1)?.level).toBe("replan")
	})

	it("3 つで回るループも止めず、窓の中で 10 回に届いて立て直しを促す", () => {
		const detector = new ToolRepetitionDetector()
		const tools = [
			call("read_file", { path: "a.js" }),
			call("list_files", { path: "." }),
			call("search_files", { regex: "x" }),
		]
		const seen = Array.from({ length: 100 }, (_, i) => detector.record(tools[i % 3], "same"))
		expect(seen.map((v) => v.level)).not.toContain("stop")
		expect(Math.max(...seen.map((v) => v.count))).toBe(10)
		expect(seen.at(-1)?.level).toBe("replan")
	})

	// 停止に届くぎりぎりの形: A・A・B と回ると、窓の 30 回の中で A がちょうど 20 回になる。
	it("別の呼び出しを挟んでも、窓の中で同じ組が 20 回出れば止める", () => {
		const detector = new ToolRepetitionDetector()
		const a = call("read_file", { path: "a.js" })
		const b = call("execute_command", { command: "npm test" })
		// A A B を 10 回分（A の 20 回目は 29 回目の呼び出し）。
		const seen = Array.from({ length: 29 }, (_, i) => detector.record(i % 3 === 2 ? b : a, "same"))
		expect(seen.at(-1)).toEqual({ level: "stop", count: 20 })
		expect(seen.slice(0, -1).map((v) => v.level)).not.toContain("stop")
	})

	/** 同じ組 a の間に、毎回違う呼び出しを gap 個挟んで、a を times 回記録する。a の判定の並びを返す。 */
	function spaced(detector: ToolRepetitionDetector, gap: number, times: number) {
		const a = call("read_file", { path: "a.js" })
		let other = 0
		const seen = []
		for (let i = 0; i < times; i++) {
			if (i > 0)
				for (let j = 0; j < gap; j++) detector.record(call("read_file", { path: `other${other++}.js` }), "x")
			seen.push(detector.record(a, "same"))
		}
		return seen
	}

	// 自動操縦では人が答えず reset が呼ばれない。長い調べもので、時間をおいて同じファイルを
	// 読み直すだけで作業を終えていた。
	it("既定の窓（30 回）より離れて出た同じ組は数えず、何回出ても止めない", () => {
		const seen = spaced(new ToolRepetitionDetector(), REPETITION_WINDOW - 1, 12)
		expect(seen.map((v) => v.count)).toEqual(Array(12).fill(1))
		expect(seen.map((v) => v.level)).toEqual(Array(12).fill("none"))
	})

	it("窓の境目: 前の同じ組が N 回目にあれば数え、N+1 回目なら数えない", () => {
		// 前の a から数えて、今回の a が N 回目（間に N-2 個）なら、前の a は窓の中。
		expect(spaced(new ToolRepetitionDetector(), REPETITION_WINDOW - 2, 2).at(-1)?.count).toBe(2)
		// 今回の a が N+1 回目（間に N-1 個）なら、前の a は窓の外。
		expect(spaced(new ToolRepetitionDetector(), REPETITION_WINDOW - 1, 2).at(-1)?.count).toBe(1)
	})

	it("窓の大きさは差し替えられる。窓から出た分だけ回数が減る", () => {
		const detector = new ToolRepetitionDetector(3, 4)
		const a = call("read_file", { path: "a.js" })
		const b = call("read_file", { path: "b.js" })
		// a a a b b: 5 回目の時点で窓は a a b b、a は 2 回。
		const seen = [a, a, a, b, b, a].map((tool) => detector.record(tool, "r").count)
		expect(seen).toEqual([1, 2, 3, 1, 2, 2])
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
			levels(new ToolRepetitionDetector(), 5, call("ask_followup_question", { question: "x" }), "error"),
		).toEqual(["none", "none", "none", "none", "nudge"])
	})

	it("連続ミスの上限が 0 以下（上限なし）なら止めず、立て直しまでにする", () => {
		// 止める回数（20）を超えて呼ぶ。
		expect(levels(new ToolRepetitionDetector(0), 21).slice(7)).toEqual(Array(14).fill("replan"))
		expect(levels(new ToolRepetitionDetector(-1), 21).at(-1)).toBe("replan")
	})

	it("reset で回数を 0 に戻す。ファイルの状態は残す", () => {
		const detector = new ToolRepetitionDetector()
		detector.noteFileState("a", "1")
		levels(detector, 9)
		detector.reset()
		expect(detector.record(call("read_file", { path: "a.js" }), "r").count).toBe(1)
		expect(detector.changedFiles()).toEqual(["a"])
	})
})
