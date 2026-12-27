// npx vitest run core/task/__tests__/mistakeRecovery.seam.spec.ts
//
// 連続ミスの上限に達したときの立て直し（FR-LOOP-09）を、送る側と受ける側を 1 つの試験でつないで確かめる。
//
// **この試験を書いた理由。** 以前は上限に達すると利用者に確認（mistake_limit_reached）を出し、
// どのエラーが起きたかを示さないまま答えを待っていた。利用者は原因も判断材料も無いまま続行を
// 押すしかなかった。今は確認を出さず、直近の失敗を並べた知らせをモデルへ送る。
// 失敗を覚える側（ツール → runAndNoteMistake → MistakeTracker）と、知らせを作って次の要求に
// 足す側（runRecursiveClineLoop → checkMistakeLimit）を別々に確かめると、間で中身が落ちても
// 気づけない。ここでは本物の書き込みのツールと本物の MistakeTracker を使い、モデルへ送る直前
// （prepareRequestCycle に渡る内容）まで通す。

import { describe, it, expect, vi, beforeEach } from "vitest"

import type { ContentBlockParam } from "@openai-agent/types"

vi.mock("../prepareRequestCycle", () => ({ prepareRequestCycle: vi.fn() }))
vi.mock("../runOneRequest", () => ({ runOneRequest: vi.fn() }))

import { prepareRequestCycle } from "../prepareRequestCycle"
import { runOneRequest } from "../runOneRequest"
import { runRecursiveClineLoop } from "../runRecursiveClineLoop"
import { MistakeTracker } from "../MistakeTracker"
import { handleAssistantToolUseFollowup } from "../handleNoToolUseFollowup"
import { runAndNoteMistake } from "../../assistant-message/noteToolMistake"
import { writeToFileTool } from "../../tools/WriteToFileTool"
import { formatResponse } from "../../prompts/responses"

const mockedPrepare = vi.mocked(prepareRequestCycle)
const mockedRunOne = vi.mocked(runOneRequest)

/** モデルへ送る直前の内容（prepareRequestCycle に渡った時点の写し）。 */
let sent: ContentBlockParam[][] = []

beforeEach(() => {
	vi.clearAllMocks()
	sent = []
	mockedPrepare.mockImplementation((async (_deps: unknown, args: { currentUserContent: ContentBlockParam[] }) => {
		sent.push(structuredClone(args.currentUserContent))
		return { lastApiReqIndex: 0 }
	}) as never)
	mockedRunOne.mockResolvedValue({ action: "break" } as never)
})

function makeTask(limit: number) {
	const task = {
		abort: false,
		taskId: "t1",
		instanceId: "i1",
		mistakeTracker: new MistakeTracker(limit),
		graceRetry: { noToolUse: 0 },
		stream: {
			userMessageContent: [] as ContentBlockParam[],
			assistantMessageContent: [] as unknown[],
		},
		tokenUsageTracker: { recordToolError: vi.fn() },
		diffViewProvider: { reset: vi.fn(async () => undefined) },
		// Task.sayAndCreateMissingParamError と同じ文を返す。
		sayAndCreateMissingParamError: async (_tool: string, param: string) =>
			formatResponse.toolError(formatResponse.missingToolParameterError(param)),
		ask: vi.fn(async (..._a: unknown[]) => ({ response: "yesButtonClicked" })),
		say: vi.fn(async (..._a: unknown[]) => undefined),
		messageQueueService: { dequeueMessage: vi.fn(() => undefined) },
		messageStore: { apiConversationHistory: [] },
	}
	return task
}

type FakeTask = ReturnType<typeof makeTask>

/** 1 回の応答の境目。次の応答の内容は空から始まる（runOneRequest と同じ）。 */
function nextTurn(task: FakeTask) {
	task.stream.userMessageContent = []
	task.stream.assistantMessageContent = []
}

/** 本物の write_to_file に、本文（content）を欠いた呼び出しを渡す。 */
async function writeWithoutContent(task: FakeTask, id: string) {
	const block = {
		type: "tool_use",
		id,
		name: "write_to_file",
		params: { path: "src/a.ts" },
		nativeArgs: { path: "src/a.ts" },
		partial: false,
	} as never
	await runAndNoteMistake(task as never, block, () =>
		writeToFileTool.handle(task as never, block, {
			askApproval: vi.fn(),
			handleError: vi.fn(),
			pushToolResult: (content) => {
				task.stream.userMessageContent.push({
					type: "tool_result",
					tool_use_id: id,
					content: content as string,
				})
			},
		}),
	)
}

/** ツールを呼ばない返答（2 回目から失敗として数える。本物の handleAssistantToolUseFollowup）。 */
async function answerWithoutTool(task: FakeTask) {
	task.stream.assistantMessageContent = [{ type: "text", content: "I will do it.", partial: false }]
	await handleAssistantToolUseFollowup(task as never)
}

function loopDeps(task: FakeTask) {
	return {
		host: task,
		provider: {},
		stampLastGlobalApiRequestTime: vi.fn(),
		presentAssistantMessage: vi.fn(),
	} as never
}

async function sendNext(task: FakeTask) {
	await runRecursiveClineLoop(loopDeps(task), task.stream.userMessageContent, false)
	return sent[sent.length - 1]
}

function lastToolResultText(content: ContentBlockParam[]): string {
	const results = content.filter((b) => b.type === "tool_result")
	return (results[results.length - 1] as { content: string }).content
}

describe("連続ミスの上限で、確認を出さずにモデルへ立て直しを促す", () => {
	it("2 種類の失敗が混ざっても、両方の中身が知らせに載ってモデルへ渡り、回数は 0 に戻る", async () => {
		const task = makeTask(3)

		await writeWithoutContent(task, "call_1")
		nextTurn(task)
		await answerWithoutTool(task) // 1 回目の「ツールなし」は猶予
		nextTurn(task)
		await answerWithoutTool(task) // 2 回目から数える
		nextTurn(task)
		await writeWithoutContent(task, "call_3")
		expect(task.mistakeTracker.count).toBe(3)

		const content = await sendNext(task)

		// 利用者には聞かない。
		expect(task.ask).not.toHaveBeenCalled()
		// 知らせは、その要求の最後のツールの結果の末尾に足す（利用者の発言のふりをしない）。
		const text = lastToolResultText(content)
		expect(text.startsWith(formatResponse.toolError(formatResponse.missingToolParameterError("content")))).toBe(
			true,
		)
		expect(text).toContain("[Recovery notice] Your last 3 actions failed in a row.")
		expect(text).toContain(
			`1. write_to_file {"path":"src/a.ts"} -> Missing value for required parameter 'content'. Please retry with complete response.`,
		)
		expect(text).toContain("2. (no tool call) -> The response did not call any tool.")
		expect(text).toContain(
			`3. write_to_file {"path":"src/a.ts"} -> Missing value for required parameter 'content'.`,
		)
		expect(text).toContain("Re-read the definition of the tool you are calling")
		// 知らせは 1 つの要求に 1 回だけ。
		expect(text.match(/\[Recovery notice\]/g)).toHaveLength(1)
		// 画面にも、止めずに同じ中身を出す。
		const shown = task.say.mock.calls.filter(([type]) => type === "mistake_recovery")
		expect(shown).toHaveLength(1)
		expect(JSON.parse(shown[0][1] as string)).toEqual({
			count: 3,
			failures: [
				{
					tool: "write_to_file",
					args: '{"path":"src/a.ts"}',
					error: "Missing value for required parameter 'content'. Please retry with complete response.",
				},
				{ error: "The response did not call any tool." },
				{
					tool: "write_to_file",
					args: '{"path":"src/a.ts"}',
					error: "Missing value for required parameter 'content'. Please retry with complete response.",
				},
			],
		})
		// 回数と覚えた中身は 0 に戻る。次の上限まで、また数え直す。
		expect(task.mistakeTracker.count).toBe(0)
		expect(task.mistakeTracker.recent).toEqual([])
	})

	it("ツールの結果が無い要求（ツールを呼ばない返答が続いた）では、文のブロックとして足す", async () => {
		const task = makeTask(1)
		task.graceRetry.noToolUse = 1

		await answerWithoutTool(task)
		const content = await sendNext(task)

		expect(content.map((b) => b.type)).toEqual(["text", "text"])
		expect((content[0] as { text: string }).text).toContain("You did not use a tool")
		expect((content[1] as { text: string }).text).toContain(
			"1. (no tool call) -> The response did not call any tool.",
		)
		expect(task.ask).not.toHaveBeenCalled()
	})

	it.each([
		{ limit: 1, before: 0 },
		{ limit: 5, before: 4 },
	])("上限 $limit: $before 回目までは何も足さず、$limit 回目で足す", async ({ limit, before }) => {
		const task = makeTask(limit)

		for (let i = 0; i < before; i++) {
			nextTurn(task)
			await writeWithoutContent(task, `call_${i}`)
			const content = await sendNext(task)
			expect(lastToolResultText(content)).not.toContain("[Recovery notice]")
		}
		expect(task.say).not.toHaveBeenCalledWith("mistake_recovery", expect.anything())
		expect(task.mistakeTracker.count).toBe(before)

		nextTurn(task)
		await writeWithoutContent(task, "call_last")
		const content = await sendNext(task)

		expect(lastToolResultText(content)).toContain(`[Recovery notice] Your last ${limit} actions failed in a row.`)
		expect(task.ask).not.toHaveBeenCalled()
		expect(task.mistakeTracker.count).toBe(0)
	})

	it.each([0, -1])("上限 %i（上限なし）では、何回失敗しても知らせを足さず、回数も戻さない", async (limit) => {
		const task = makeTask(limit)

		for (let i = 0; i < 12; i++) {
			nextTurn(task)
			await writeWithoutContent(task, `call_${i}`)
			const content = await sendNext(task)
			expect(lastToolResultText(content)).not.toContain("[Recovery notice]")
		}

		expect(task.mistakeTracker.count).toBe(12)
		expect(task.say).not.toHaveBeenCalledWith("mistake_recovery", expect.anything())
		expect(task.ask).not.toHaveBeenCalled()
	})

	it("知らせを何回送っても止めず、上限に達するたびに直近の失敗を送る", async () => {
		const task = makeTask(1)

		for (let i = 0; i < 6; i++) {
			nextTurn(task)
			await writeWithoutContent(task, `call_${i}`)
			const ended = await runRecursiveClineLoop(loopDeps(task), task.stream.userMessageContent, false)
			expect(ended).toBe(false)
			expect(lastToolResultText(sent[sent.length - 1])).toContain(
				"[Recovery notice] Your last 1 actions failed in a row.",
			)
		}

		expect(task.ask).not.toHaveBeenCalled()
		expect(task.say.mock.calls.filter(([type]) => type === "mistake_recovery")).toHaveLength(6)
		expect(task.say.mock.calls.filter(([type]) => type === "error")).toHaveLength(0)
	})

	it("途中で成功（回数が 0 に戻る）したら、それより前の失敗は知らせに載せない", async () => {
		const task = makeTask(2)

		await answerWithoutTool(task)
		await answerWithoutTool(task) // 失敗 1（ツールなし）
		task.mistakeTracker.count = 0 // ツールが成功した
		nextTurn(task)
		await writeWithoutContent(task, "call_a")
		nextTurn(task)
		await writeWithoutContent(task, "call_b")
		const content = await sendNext(task)

		const text = lastToolResultText(content)
		expect(text).toContain("[Recovery notice] Your last 2 actions failed in a row.")
		expect(text).not.toContain("(no tool call)")
	})
})
