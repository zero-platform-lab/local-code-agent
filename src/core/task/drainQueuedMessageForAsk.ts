import type { ClineAskResponse, QueuedMessage } from "@openai-agent/types"

/**
 * `Task.ask()` の中で、queue に貯まった user message を1件取り出して現在の ask に
 * 応答として流し込む共通処理。以下 2 箇所から呼ばれる:
 *
 * - status mutable でない時（メッセージが既に queue に入っている状態で新規 ask が
 *   来た場合、queue 消化を優先する）
 * - pWaitFor ループ中（ask 応答を待っている間に queue にメッセージが arrive
 *   したら task が hang しないよう即 consume する）
 *
 * 呼ばれるのは利用者の言葉を待つ確認（質問・完了・再開など）だけで、入力をそのまま
 * messageResponse として渡す。承認の確認は入力で承認しない（runAskFlow.ts）。
 */
export interface DrainQueuedMessageForAskHost {
	messageQueueService: { dequeueMessage(): QueuedMessage | undefined }
	handleUserAskResponse: (askResponse: ClineAskResponse, text?: string, images?: string[]) => void
}

export function drainQueuedMessageForAsk(host: DrainQueuedMessageForAskHost): void {
	const message = host.messageQueueService.dequeueMessage()
	if (!message) {
		return
	}

	host.handleUserAskResponse("messageResponse", message.text, message.images)
}
