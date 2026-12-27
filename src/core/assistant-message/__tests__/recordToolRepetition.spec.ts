// npx vitest run core/assistant-message/__tests__/recordToolRepetition.spec.ts
import * as os from "os"
import * as path from "path"
import { promises as fs } from "fs"

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

import type { ToolName } from "@openai-agent/types"

vi.mock("../../../i18n", () => ({
	t: (key: string, args?: Record<string, unknown>) => (args ? `${key}(${JSON.stringify(args)})` : key),
}))

import type { ToolUse } from "../../../shared/tools"
import { formatResponse } from "../../prompts/responses"
import { REPETITION_WINDOW, ToolRepetitionDetector } from "../../tools/ToolRepetitionDetector"
import { RESULT_EXCERPT_LENGTH } from "../../../shared/toolRepetitionNotice"
import { editedPaths, recordToolRepetition } from "../recordToolRepetition"

function call(name: string, params: Record<string, string>): ToolUse {
	return { type: "tool_use", name: name as ToolName, params, partial: false } as ToolUse
}

let cwd: string

beforeEach(async () => {
	cwd = await fs.mkdtemp(path.join(os.tmpdir(), "repetition-"))
})

afterEach(async () => {
	await fs.rm(cwd, { recursive: true, force: true })
})

function makeHost(
	askResponse: { response: string; text?: string; images?: string[] } = { response: "yesButtonClicked" },
) {
	return {
		cwd,
		abort: false,
		toolRepetitionDetector: new ToolRepetitionDetector(),
		stream: { userMessageContent: [] as any[] },
		ask: vi.fn(async (..._a: unknown[]) => askResponse as never),
		say: vi.fn(async (..._a: unknown[]) => undefined),
		abortTask: vi.fn(async () => {}),
	}
}

/** 道具の結果を置いてから、繰り返しを記録する（presentToolUse と同じ順）。 */
async function run(
	host: ReturnType<typeof makeHost>,
	block: ToolUse,
	result: string,
	options = { writesFiles: false, autopilot: false },
	id = "call_1",
) {
	host.stream.userMessageContent.push({ type: "tool_result", tool_use_id: id, content: result })
	await recordToolRepetition(host, block, id, result, options)
	return host.stream.userMessageContent.at(-1)
}

const read = call("read_file", { path: "a.js" })

describe("recordToolRepetition", () => {
	/** 同じ read を n 回記録し、最後の道具の結果を返す。 */
	async function repeat(
		host: ReturnType<typeof makeHost>,
		n: number,
		options?: { writesFiles: boolean; autopilot: boolean },
	) {
		let last
		for (let i = 1; i <= n; i++) last = await run(host, read, "body", options, `c${i}`)
		return last
	}

	/** 止めるときに利用者へ見せる原因（呼び出し・結果の先頭・回数・範囲）。 */
	const cause = (count: number) => ({
		call: "read_file(path: a.js)",
		result: "body",
		count,
		window: REPETITION_WINDOW,
	})

	it("4 回目までは何もしない", async () => {
		const host = makeHost()
		const fourth = await repeat(host, 4)

		expect(fourth.content).toBe("body")
		expect(host.say).not.toHaveBeenCalled()
	})

	it("5 回目は、その呼び出しの道具の結果に注意を足し、呼び出しと結果を添えて画面に知らせる", async () => {
		const host = makeHost()
		const fifth = await repeat(host, 5)

		expect(fifth.content).toBe(`body\n\n${formatResponse.toolRepetition("nudge", 5, [])}`)
		expect(host.stream.userMessageContent[0].content).toBe("body")
		expect(host.say).toHaveBeenCalledTimes(1)
		expect(host.say.mock.calls[0][0]).toBe("tool_repetition")
		expect(JSON.parse(host.say.mock.calls[0][1] as string)).toEqual({
			tool: "read_file",
			level: "nudge",
			...cause(5),
		})
		expect(host.ask).not.toHaveBeenCalled()
	})

	it("画面の知らせの結果は先頭だけにする", async () => {
		const host = makeHost()
		const long = "x".repeat(RESULT_EXCERPT_LENGTH + 1)
		for (let i = 1; i <= 5; i++) await run(host, read, long, undefined, `c${i}`)

		const notice = JSON.parse(host.say.mock.calls[0][1] as string)
		expect(notice.result).toBe(`${"x".repeat(RESULT_EXCERPT_LENGTH)}…`)
	})

	it("8 回目は、書き換えたファイルを挙げて立て直させる", async () => {
		const host = makeHost()
		host.toolRepetitionDetector.noteFileState("src/x.js", "1")
		const seventh = await repeat(host, 7)
		const eighth = await run(host, read, "body", undefined, "c8")

		expect(seventh.content).toBe(`body\n\n${formatResponse.toolRepetition("nudge", 7, ["src/x.js"])}`)
		expect(eighth.content).toBe(`body\n\n${formatResponse.toolRepetition("replan", 8, ["src/x.js"])}`)
		expect(host.ask).not.toHaveBeenCalled()
	})

	it("20 回目は、原因を示して利用者に聞き、言葉が返れば次の要求に足す", async () => {
		const host = makeHost({ response: "messageResponse", text: "try X", images: ["data:image/png;base64,AA"] })
		await repeat(host, 19)
		expect(host.ask).not.toHaveBeenCalled()
		await run(host, read, "body", undefined, "c20")

		expect(host.ask).toHaveBeenCalledWith(
			"mistake_limit_reached",
			`tools:toolRepetitionLimitReached(${JSON.stringify(cause(20))})`,
		)
		expect(host.say).toHaveBeenCalledWith("user_feedback", "try X", ["data:image/png;base64,AA"])
		expect(host.stream.userMessageContent.slice(-2)).toEqual([
			{ type: "text", text: formatResponse.tooManyMistakes("try X") },
			{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } },
		])
		expect(host.abortTask).not.toHaveBeenCalled()
	})

	it("20 回目で利用者が続行を選んだら、言葉は足さない", async () => {
		const host = makeHost()
		const twentieth = await repeat(host, 20)

		expect(host.ask).toHaveBeenCalledTimes(1)
		expect(host.stream.userMessageContent.at(-1)).toBe(twentieth)
		expect(twentieth.content).toContain(formatResponse.toolRepetition("stop", 20, []))
	})

	it("自動操縦の 20 回目は、聞かずに原因を出して作業を終える", async () => {
		const host = makeHost()
		const options = { writesFiles: false, autopilot: true }
		await repeat(host, 19, options)
		expect(host.abortTask).not.toHaveBeenCalled()
		await run(host, read, "body", options, "c20")

		expect(host.ask).not.toHaveBeenCalled()
		expect(host.say).toHaveBeenCalledWith("error", `tools:toolRepetitionStopped(${JSON.stringify(cause(20))})`)
		expect(host.abortTask).toHaveBeenCalledTimes(1)
	})

	// 自動操縦では人が答えないので、数え直しが起きない。直近の呼び出しの中だけで数えないと、
	// 長い調べもので時間をおいて同じファイルを読み直すだけで、作業を終えてしまう。
	it("自動操縦の長い調べもので、離れて同じ結果を 12 回読んでも、作業を終えない", async () => {
		const host = makeHost()
		const options = { writesFiles: false, autopilot: true }
		let id = 0
		for (let round = 0; round < 12; round++) {
			for (let j = 0; j < REPETITION_WINDOW - 1; j++) {
				await run(host, call("read_file", { path: `other${round}-${j}.js` }), "x", options, `c${id++}`)
			}
			const again = await run(host, read, "body", options, `c${id++}`)
			expect(again.content).toBe("body")
		}

		expect(host.say).not.toHaveBeenCalled()
		expect(host.abortTask).not.toHaveBeenCalled()
	})

	// 書き換えて試験を走らせ直すのは前進。書き換えた後の中身を読んで状態にする。
	it("ファイルを書き換える道具の後は、書き換えたファイルの中身を状態に入れる", async () => {
		const host = makeHost()
		const test = call("execute_command", { command: "npm test" })
		const write = call("write_to_file", { path: "a.js", content: "x" })
		const writes = { writesFiles: true, autopilot: false }

		await fs.writeFile(path.join(cwd, "a.js"), "v1")
		await run(host, write, "ok", writes, "w1")
		// 書き換えなければ、次の 1 回が注意の段階（5 回目）に当たる所まで走らせる。
		for (let i = 1; i < 5; i++) await run(host, test, "fail", undefined, `t${i}`)
		await fs.writeFile(path.join(cwd, "a.js"), "v2")
		await run(host, write, "ok", writes, "w2")
		const after = await run(host, test, "fail", undefined, "t5")

		expect(after.content).toBe("fail")
		expect(host.toolRepetitionDetector.changedFiles()).toEqual(["a.js"])
	})

	it("書き換えたはずのファイルが無ければ、消えた状態として記録する", async () => {
		const host = makeHost()
		const note = vi.spyOn(host.toolRepetitionDetector, "noteFileState")

		await run(host, call("write_to_file", { path: "missing.js" }), "ok", { writesFiles: true, autopilot: false })

		expect(note).toHaveBeenCalledWith("missing.js", undefined)
	})

	it("ファイルを書き換えない道具では、ファイルを読まない", async () => {
		const host = makeHost()
		const note = vi.spyOn(host.toolRepetitionDetector, "noteFileState")

		await run(host, call("read_file", { path: "a.js" }), "body")

		expect(note).not.toHaveBeenCalled()
	})
})

describe("editedPaths", () => {
	it("path か file_path を返す", () => {
		expect(editedPaths(call("write_to_file", { path: "a.js" }))).toEqual(["a.js"])
		expect(editedPaths(call("edit_file", { file_path: "b.js" }))).toEqual(["b.js"])
		expect(editedPaths(call("write_to_file", {}))).toEqual([])
	})

	it("apply_patch は本文から、追加・更新・削除・移動先のファイルを返す", () => {
		const patch = [
			"*** Begin Patch",
			"*** Add File: new.js",
			"+x",
			"*** Delete File: old.js",
			"*** Update File: a.js",
			"*** Move to: b.js",
			"@@",
			"-1",
			"+2",
			"*** Update File: c.js",
			"@@",
			"-1",
			"+2",
			"*** End Patch",
		].join("\n")
		expect(editedPaths(call("apply_patch", { patch }))).toEqual(["new.js", "old.js", "a.js", "b.js", "c.js"])
	})

	it("apply_patch の本文が無いか読めなければ、空を返す", () => {
		expect(editedPaths(call("apply_patch", {}))).toEqual([])
		expect(editedPaths(call("apply_patch", { patch: "not a patch" }))).toEqual([])
	})
})
