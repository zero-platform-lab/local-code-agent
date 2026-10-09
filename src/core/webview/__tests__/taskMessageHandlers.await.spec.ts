// npx vitest run core/webview/__tests__/taskMessageHandlers.await.spec.ts
//
// 履歴のタスクの操作（表示・削除・書き出し・要約）は、操作を待つ。以前は待たずに呼んでいて、
// 失敗（タスクが見つからない、要約の LLM の失敗など）が受け止められない例外として拡張ホストに
// 残り、画面には何も起きなかった。待てば、失敗は振り分けの処理（ClineProvider の
// setWebviewMessageListener）に届き、ログに出る。

import { describe, it, expect, vi } from "vitest"

import { taskMessageHandlers } from "../taskMessageHandlers"

type Handler = (provider: never, message: never) => Promise<void>

const cases = [
	["showTaskWithId", "showTaskWithId", { text: "t1" }, "t1"],
	["deleteTaskWithId", "deleteTaskWithId", { text: "t1" }, "t1"],
	["exportTaskWithId", "exportTaskWithId", { text: "t1" }, "t1"],
	["exportCurrentTask", "exportTaskWithId", {}, "current"],
	["condenseTaskContextRequest", "condenseTaskContext", { text: "t1" }, "t1"],
] as const

describe("履歴のタスクの操作は、操作を待つ", () => {
	it.each(cases)("%s: 失敗をハンドラの呼び出し元へ届ける", async (type, method, message, expectedArg) => {
		const error = new Error(`${method} failed`)
		const provider = {
			[method]: vi.fn().mockRejectedValue(error),
			getCurrentTask: () => ({ taskId: "current" }),
		}
		const handler = taskMessageHandlers[type] as unknown as Handler

		await expect(handler(provider as never, { type, ...message } as never)).rejects.toBe(error)
		expect(provider[method]).toHaveBeenCalledWith(expectedArg)
	})

	it.each(cases)("%s: 操作が終わってからハンドラが終わる", async (type, method, message) => {
		let finished = false
		const provider = {
			[method]: vi.fn(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0))
				finished = true
			}),
			getCurrentTask: () => ({ taskId: "current" }),
		}
		const handler = taskMessageHandlers[type] as unknown as Handler

		await handler(provider as never, { type, ...message } as never)

		expect(finished).toBe(true)
	})
})
