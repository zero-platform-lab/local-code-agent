import type { ContentBlockParam, QueuedMessage } from "@openai-agent/types"

import { formatUserInterjection, isUserInterjectionText } from "../../shared/userInterjection"
import { formatResponse } from "../prompts/responses"

/** 待ち行列の入力を、要求に足すブロックにする。画像は本文の後ろに置く（startTask と同じ順）。 */
export function userInterjectionBlocks(messages: QueuedMessage[]): ContentBlockParam[] {
	return messages.flatMap((m) => [
		{ type: "text" as const, text: formatUserInterjection(m.text) },
		...formatResponse.imageBlocks(m.images),
	])
}

/**
 * 作者の番の中身を、作業中の入力より前と、入力から後ろに分ける。印の付いた最初の文章から
 * 末尾までが入力（@ の展開で増えたブロックと画像も、入力の後ろに続く）。
 */
export function splitUserInterjection(content: ContentBlockParam[]): {
	before: ContentBlockParam[]
	interjection: ContentBlockParam[]
} {
	const index = content.findIndex((b) => b.type === "text" && isUserInterjectionText(b.text))
	if (index === -1) return { before: content, interjection: [] }
	return { before: content.slice(0, index), interjection: content.slice(index) }
}
