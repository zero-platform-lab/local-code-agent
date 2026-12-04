import type { ContentBlockParam, QueuedMessage } from "@openai-agent/types"

import type { ApiMessage } from "../task-persistence"
import { removeTrailingUserTurn } from "../task-persistence/agentMessageUtils"

import { userInterjectionBlocks } from "./userInterjection"

/**
 * 要求を送る直前に、作業中に利用者が送った入力（待ち行列）を全部取り出し、この要求に足す。
 *
 * 入力をモデルが読めるのは要求を送るときだけなので、毎回の境目で渡す。自動の送り直しも
 * 1 回の要求なので同じく渡す（Codex CLI・Cline と同じ）。以前は次の承認の確認まで待ち、
 * 送り直しは入力を持たずに走った（利用者には「入力したのに 2 回目が動いた」と見えた）。
 *
 * 画面には、モデルに渡すこの時点で出す。入力欄で送った時点では待ち行列に見えている。
 */
export interface TakeUserInterjectionsHost {
	messageQueueService: { dequeueMessage(): QueuedMessage | undefined }
	messageStore: { apiConversationHistory: ApiMessage[] }
	say: (type: "user_feedback", text: string, images?: string[]) => Promise<unknown>
}

/** 要求ごとの状態（runRecursiveClineLoop の StackItem）。入力を足すと書き換える。 */
export interface InterjectableRequest {
	userContent: ContentBlockParam[]
	retryAttempt?: number
	userMessageWasRemoved?: boolean
}

export async function takeUserInterjections(
	host: TakeUserInterjectionsHost,
	request: InterjectableRequest,
): Promise<void> {
	const queued: QueuedMessage[] = []
	for (let m = host.messageQueueService.dequeueMessage(); m; m = host.messageQueueService.dequeueMessage()) {
		queued.push(m)
	}
	if (queued.length === 0) return

	for (const m of queued) {
		await host.say("user_feedback", m.text, m.images)
	}
	// 入力は番の中身の末尾に足す。送り直しは同じ中身を使い回すので、どの経路でも入力が残る。
	request.userContent.push(...userInterjectionBlocks(queued))

	// 途中で切れた応答の送り直しでは、この番は既に記録にある（persistUserMessageAndPlaceholder は
	// 入れ直さない）。外して、入力を含めた中身で入れ直させる。
	if ((request.retryAttempt ?? 0) > 0 && !request.userMessageWasRemoved) {
		removeTrailingUserTurn(host.messageStore.apiConversationHistory)
		request.userMessageWasRemoved = true
	}
}
