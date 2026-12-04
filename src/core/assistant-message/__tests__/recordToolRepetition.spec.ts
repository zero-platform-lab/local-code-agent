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
import { ToolRepetitionDetector } from "../../tools/ToolRepetitionDetector"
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
	it("2 回目までは何もしない", async () => {
		const host = makeHost()
		await run(host, read, "body")
		const second = await run(host, read, "body", undefined, "call_2")

		expect(second.content).toBe("body")
		expect(host.say).not.toHaveBeenCalled()
	})

	it("3 回目は、その呼び出しの道具の結果に注意を足し、画面に知らせる", async () => {
		const host = makeHost()
		await run(host, read, "body", undefined, "c1")
		await run(host, read, "body", undefined, "c2")
		const third = await run(host, read, "body", undefined, "c3")

		expect(third.content).toBe(`body\n\n${formatResponse.toolRepetition("nudge", 3, [])}`)
		expect(host.stream.userMessageContent[0].content).toBe("body")
		expect(host.say).toHaveBeenCalledWith(
			"tool_repetition",
			JSON.stringify({ tool: "read_file", count: 3, level: "nudge" }),
		)
		expect(host.ask).not.toHaveBeenCalled()
	})

	it("5 回目は、書き換えたファイルを挙げて立て直させる", async () => {
		const host = makeHost()
		host.toolRepetitionDetector.noteFileState("src/x.js", "1")
		for (let i = 1; i < 5; i++) await run(host, read, "body", undefined, `c${i}`)
		const fifth = await run(host, read, "body", undefined, "c5")

		expect(fifth.content).toBe(`body\n\n${formatResponse.toolRepetition("replan", 5, ["src/x.js"])}`)
		expect(host.ask).not.toHaveBeenCalled()
	})

	it("7 回目は利用者に聞き、言葉が返れば次の要求に足す", async () => {
		const host = makeHost({ response: "messageResponse", text: "try X", images: ["data:image/png;base64,AA"] })
		for (let i = 1; i < 7; i++) await run(host, read, "body", undefined, `c${i}`)
		await run(host, read, "body", undefined, "c7")

		expect(host.ask).toHaveBeenCalledWith(
			"mistake_limit_reached",
			'tools:toolRepetitionLimitReached({"toolName":"read_file"})',
		)
		expect(host.say).toHaveBeenCalledWith("user_feedback", "try X", ["data:image/png;base64,AA"])
		expect(host.stream.userMessageContent.slice(-2)).toEqual([
			{ type: "text", text: formatResponse.tooManyMistakes("try X") },
			{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } },
		])
		expect(host.abortTask).not.toHaveBeenCalled()
	})

	it("7 回目で利用者が続行を選んだら、言葉は足さない", async () => {
		const host = makeHost()
		for (let i = 1; i < 7; i++) await run(host, read, "body", undefined, `c${i}`)
		const seventh = await run(host, read, "body", undefined, "c7")

		expect(host.ask).toHaveBeenCalledTimes(1)
		expect(host.stream.userMessageContent.at(-1)).toBe(seventh)
		expect(seventh.content).toContain(formatResponse.toolRepetition("stop", 7, []))
	})

	it("自動操縦の 7 回目は、聞かずに理由を出して作業を終える", async () => {
		const host = makeHost()
		const options = { writesFiles: false, autopilot: true }
		for (let i = 1; i < 7; i++) await run(host, read, "body", options, `c${i}`)
		await run(host, read, "body", options, "c7")

		expect(host.ask).not.toHaveBeenCalled()
		expect(host.say).toHaveBeenCalledWith(
			"error",
			'tools:toolRepetitionStopped({"toolName":"read_file","count":7})',
		)
		expect(host.abortTask).toHaveBeenCalledTimes(1)
	})

	// 書き換えて試験を走らせ直すのは前進。書き換えた後の中身を読んで状態にする。
	it("ファイルを書き換える道具の後は、書き換えたファイルの中身を状態に入れる", async () => {
		const host = makeHost()
		const test = call("execute_command", { command: "npm test" })
		const write = call("write_to_file", { path: "a.js", content: "x" })
		const writes = { writesFiles: true, autopilot: false }

		await fs.writeFile(path.join(cwd, "a.js"), "v1")
		await run(host, write, "ok", writes, "w1")
		await run(host, test, "fail", undefined, "t1")
		await run(host, test, "fail", undefined, "t2")
		await fs.writeFile(path.join(cwd, "a.js"), "v2")
		await run(host, write, "ok", writes, "w2")
		const after = await run(host, test, "fail", undefined, "t3")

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
