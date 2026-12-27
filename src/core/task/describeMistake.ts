import type { ContentBlockParam } from "@openai-agent/types"

/** 知らせに載せるエラーの文の長さの上限。ツールの説明の繰り返しまでは載せない。 */
export const MAX_ERROR_CHARS = 300
/** 知らせに載せる引数の長さの上限。書き込む本文のような長い引数は切る。 */
export const MAX_ARGS_CHARS = 200

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * モデルへ返したエラーの文から、原因を表す部分を取り出す。
 * `formatResponse.toolError` の JSON なら `error`（無ければ `message`）を使い、
 * 最初の空行より後ろ（ツールの使い方の繰り返し）は落とす。
 */
export function summarizeToolError(text: string): string {
	let body = text
	try {
		const parsed: unknown = JSON.parse(text)
		if (parsed && typeof parsed === "object") {
			const { error, message } = parsed as { error?: unknown; message?: unknown }
			if (typeof error === "string" && error) body = error
			else if (typeof message === "string" && message) body = message
		}
	} catch {
		// JSON でない文はそのまま使う。
	}
	const head = body.split(/\n\s*\n/)[0].trim()
	return clip(head || "(no error text)", MAX_ERROR_CHARS)
}

/** モデルが渡した引数を 1 行の要約にする。引数が無ければ undefined。 */
export function summarizeArgs(args: unknown): string | undefined {
	if (args === undefined || args === null) return undefined
	let text: string
	try {
		text = JSON.stringify(args)
	} catch {
		text = String(args)
	}
	return clip(text, MAX_ARGS_CHARS)
}

/** 1 回のツールの呼び出しでモデルへ返した結果の文を探す（tool_use_id で引き、無ければ最後の文）。 */
export function findReturnedText(
	content: readonly { type: string; tool_use_id?: string; content?: unknown; text?: string }[],
	toolUseId: string | undefined,
): string {
	if (toolUseId) {
		const result = content.find((b) => b.type === "tool_result" && b.tool_use_id === toolUseId)
		if (result) {
			if (typeof result.content === "string") return result.content
			if (Array.isArray(result.content)) {
				return result.content
					.filter((b: { type: string }) => b.type === "text")
					.map((b: { text: string }) => b.text)
					.join("\n")
			}
		}
	}
	for (let i = content.length - 1; i >= 0; i--) {
		const block = content[i]
		if (block.type === "text" && typeof block.text === "string") return block.text
	}
	return ""
}

/**
 * 立て直しの知らせを、次にモデルへ送る内容へ足す。
 * 最後のツールの結果があればその末尾に足す（利用者の発言のふりをしない。FR-LOOP-10b と同じ置き方）。
 * ツールの結果が無い（ツールを使わない返答が続いた）ときは、「ツールを使っていない」の
 * 知らせ（`formatResponse.noToolsUsed`）と同じく、文のブロックとして足す。
 */
export function attachRecoveryNotice(content: ContentBlockParam[], notice: string): void {
	for (let i = content.length - 1; i >= 0; i--) {
		const block = content[i]
		if (block.type !== "tool_result") continue
		if (Array.isArray(block.content)) {
			block.content.push({ type: "text", text: notice })
		} else {
			block.content = block.content ? `${block.content}\n\n${notice}` : notice
		}
		return
	}
	content.push({ type: "text", text: notice })
}
