import type { McpToolUse, ToolUse } from "../../shared/tools"
import { sanitizeToolUseId } from "../../utils/tool-id"

import { findReturnedText, summarizeArgs, summarizeToolError } from "../task/describeMistake"
import type { PresentAssistantMessageCline } from "./presentAssistantMessageHost"

/**
 * 1 回のツールの呼び出しを実行し、連続ミスの回数が増えたら、その失敗の中身を覚える（FR-LOOP-09）。
 *
 * 失敗を数える箇所（回数に 1 を足す所）は各ツールに散らばっている（数は
 * `mistakeSites.invariants.spec.ts` が固定する）。中身（どのツールが、どの引数で、
 * どのエラーを返したか）は、ここで 1 箇所にまとめて、モデルへ返した結果から取り出す。
 * 上限に達したとき、`checkMistakeLimit` がこの中身を立て直しの知らせに並べる。
 */
export async function runAndNoteMistake(
	cline: PresentAssistantMessageCline,
	block: ToolUse | McpToolUse,
	run: () => Promise<void>,
): Promise<void> {
	const before = cline.mistakeTracker.count
	await run()
	if (cline.mistakeTracker.count <= before) return

	const args = block.type === "mcp_tool_use" ? block.arguments : (block.nativeArgs ?? block.params)
	const toolUseId = block.id ? sanitizeToolUseId(block.id) : undefined
	cline.mistakeTracker.noteFailure({
		tool: block.name,
		args: summarizeArgs(args),
		error: summarizeToolError(findReturnedText(cline.stream.userMessageContent, toolUseId)),
	})
}
