import { describe, it, expect, vi, afterEach } from "vitest"

import type { ClineMessage } from "@openai-agent/types"

import type { ClineAskResponse } from "../../../shared/WebviewMessage"
import { AskIgnoredError } from "../AskIgnoredError"
import { AskState } from "../AskState"
import { runAskFlow } from "../runAskFlow"

/**
 * 2 つの ask が追い越すときの継ぎ目を、本物の部品（AskState・自動承認の判定・待ちの処理）で確かめる。
 *
 * コマンドの出力の ask（`command_output`）は待たれずに走り、自動承認の判定で設定を読む間に、
 * 完了の確認（`completion_result`）に追い越されることがある。応答の欄はタスクに 1 つしかないので、
 * 古い ask が判定を書くと、完了の確認がそれを自分への「はい」として受け取り、ツールの結果を返さずに
 * 終わっていた（e2e の tool-effects で、要求が 1 回多くなっていた件）。
 */

/** Task と同じく、応答はクラスのメソッドで 3 つの欄へ書く。 */
class FakeTask {
	abort = false
	readonly taskId = "task-1"
	readonly instanceId = "inst-1"
	readonly askState = new AskState()
	readonly messageStore = { clineMessages: [] as ClineMessage[] }
	readonly messageQueueService = { isEmpty: () => true, dequeueMessage: () => undefined }
	readonly providerRef: { deref: () => { getState: () => Promise<unknown>; postMessageToWebview: () => void } }

	constructor(getState: () => Promise<unknown>) {
		const provider = { getState, postMessageToWebview: () => {} }
		this.providerRef = { deref: () => provider }
	}

	async addToClineMessages(message: ClineMessage) {
		this.messageStore.clineMessages.push(message)
	}
	async saveClineMessages() {}
	updateClineMessage() {}
	findMessageByTimestamp(ts: number) {
		return this.messageStore.clineMessages.find((message) => message.ts === ts)
	}
	emit() {
		return true
	}
	handleWebviewAskResponse(askResponse: ClineAskResponse, text?: string, images?: string[]) {
		this.askState.askResponse = askResponse
		this.askState.askResponseText = text
		this.askState.askResponseImages = images
	}
	handleUserAskResponse(askResponse: ClineAskResponse, text?: string, images?: string[]) {
		this.handleWebviewAskResponse(askResponse, text, images)
	}
	approveAsk() {
		this.handleWebviewAskResponse("yesButtonClicked")
	}
	autoDenyAsk() {
		this.handleWebviewAskResponse("noButtonClicked")
	}
}

const STATE = { autoApprovalEnabled: true, alwaysAllowExecute: true, allowedCommands: ["echo"] }

/** 待ちの処理（100ms ごとの確認）が 1 回は回るだけ待って、まだ決着していないかを返す。 */
async function isStillPending(promise: Promise<unknown>): Promise<boolean> {
	const pending = Symbol("pending")
	const winner = await Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(pending), 250))])
	return winner === pending
}

afterEach(() => {
	vi.restoreAllMocks()
})

describe("runAskFlow: 判定を待つ間に追い越された ask", () => {
	it("コマンドの出力の ask の自動承認が、後から始まった完了の確認の答えにならない", async () => {
		// 2 つの ask が同じ ms に入ると区別できないので、時刻を 1 ずつ進める。
		let now = 1_000
		vi.spyOn(Date, "now").mockImplementation(() => ++now)

		// 1 回目（コマンドの出力の ask）の設定の読み込みだけを止めておく。
		let releaseFirstState!: () => void
		const firstState = new Promise<unknown>((resolve) => (releaseFirstState = () => resolve(STATE)))
		let calls = 0
		const task = new FakeTask(() => (++calls === 1 ? firstState : Promise.resolve(STATE)))

		const outputAsk = runAskFlow({ host: task as never }, "command_output", "", undefined, undefined, undefined)
		const outputResult = outputAsk.then(
			(value) => ({ value }),
			(error: unknown) => ({ error }),
		)
		await vi.waitFor(() => expect(calls).toBe(1))

		const completionAsk = runAskFlow({ host: task as never }, "completion_result", "", false, undefined, undefined)
		await vi.waitFor(() => expect(calls).toBe(2))

		// 追い越された ask の判定（command_output は常に approve）が、ここで戻る。
		releaseFirstState()

		const output = await outputResult
		expect(output).toEqual({ error: expect.any(AskIgnoredError) })
		expect(task.askState.askResponse).toBeUndefined()
		expect(await isStillPending(completionAsk)).toBe(true)

		// 完了の確認は、利用者の答えを待ったままで、答えればそれを受け取る。
		task.handleUserAskResponse("messageResponse", "続けて")
		await expect(completionAsk).resolves.toEqual(
			expect.objectContaining({ response: "messageResponse", text: "続けて" }),
		)
	})

	it("追い越されていなければ、コマンドの出力の ask はこれまでどおり自動で承認される", async () => {
		const task = new FakeTask(() => Promise.resolve(STATE))

		await expect(
			runAskFlow({ host: task as never }, "command_output", "", undefined, undefined, undefined),
		).resolves.toEqual(expect.objectContaining({ response: "yesButtonClicked" }))
	})
})
