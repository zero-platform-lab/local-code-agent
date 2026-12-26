import * as path from "path"
import { promises as fs } from "fs"

import type { ClineAsk, ClineAskResponse, ClineSay } from "@openai-agent/types"
import type { ImageBlockParam, TextBlockParam, ToolResultBlockParam } from "@openai-agent/types"

import { t } from "../../i18n"
import type { ToolUse } from "../../shared/tools"
import { buildToolRepetitionNotice } from "../../shared/toolRepetitionNotice"
import { sanitizeToolUseId } from "../../utils/tool-id"
import { formatResponse } from "../prompts/responses"
import { parsePatch } from "../tools/apply-patch"
import type { ToolRepetitionDetector } from "../tools/ToolRepetitionDetector"

export interface RecordToolRepetitionHost {
	readonly cwd: string
	abort: boolean
	toolRepetitionDetector: Pick<ToolRepetitionDetector, "record" | "noteFileState" | "changedFiles" | "window">
	stream: { userMessageContent: (TextBlockParam | ImageBlockParam | ToolResultBlockParam)[] }
	ask(type: ClineAsk, text?: string): Promise<{ response: ClineAskResponse; text?: string; images?: string[] }>
	say(type: ClineSay, text?: string, images?: string[]): Promise<undefined>
	abortTask(): Promise<void>
}

export interface RecordToolRepetitionOptions {
	/** ファイルを書き換える道具か（toolDispatch の `savesCheckpoint`）。 */
	writesFiles: boolean
	/** 自動操縦か。止める段階で、利用者に聞かずに作業を終える。 */
	autopilot: boolean
}

/**
 * ファイルを書き換える道具の呼び出しから、書き換えたファイルのパスを取り出す。
 * 引数の名前は道具ごとに違う（`path` / `file_path` / apply_patch の本文）。
 */
export function editedPaths(block: ToolUse): string[] {
	const params = block.params as Record<string, string | undefined>
	if (block.name === "apply_patch") {
		if (!params.patch) return []
		try {
			return parsePatch(params.patch).hunks.flatMap((hunk) =>
				hunk.type === "UpdateFile" && hunk.movePath ? [hunk.path, hunk.movePath] : [hunk.path],
			)
		} catch {
			// 読めない本文は道具の側で失敗している。書き換えは無い。
			return []
		}
	}
	const target = params.path ?? params.file_path
	return target ? [target] : []
}

/**
 * 道具の結果が出た後に、進んでいない繰り返しを数え、段階に応じて立て直させる（FR-LOOP-10）。
 *
 * 知らせは、その呼び出しの道具の結果の末尾に足す。利用者の発言のふりはしない
 * （tool_call → tool_result の順を保つ）。
 */
export async function recordToolRepetition(
	host: RecordToolRepetitionHost,
	block: ToolUse,
	toolCallId: string,
	result: string,
	options: RecordToolRepetitionOptions,
): Promise<void> {
	if (options.writesFiles) {
		for (const relPath of editedPaths(block)) {
			const content = await fs.readFile(path.resolve(host.cwd, relPath), "utf8").catch(() => undefined)
			host.toolRepetitionDetector.noteFileState(relPath, content)
		}
	}

	const verdict = host.toolRepetitionDetector.record(block, result)
	if (verdict.level === "none") return

	// 何を繰り返して何が返っていたかを載せる。止めて聞くときに、利用者が原因を読めるようにする。
	const notice = buildToolRepetitionNotice(
		{
			name: block.name,
			params: block.params,
			// 道具ごとに型の違う引数の集まり。要約では、キーと値を並べるだけなので形を問わない。
			nativeArgs: block.nativeArgs as Record<string, unknown> | undefined,
		},
		{ level: verdict.level, count: verdict.count },
		result,
		host.toolRepetitionDetector.window,
	)
	await host.say("tool_repetition", JSON.stringify(notice))

	const toolResult = host.stream.userMessageContent.find(
		(b): b is ToolResultBlockParam => b.type === "tool_result" && b.tool_use_id === sanitizeToolUseId(toolCallId),
	)
	const note = formatResponse.toolRepetition(verdict.level, verdict.count, host.toolRepetitionDetector.changedFiles())
	/* v8 ignore next -- 到達不能: 呼び出し側は pushToolResult で文字列の結果を置いた後にだけ呼ぶ */
	if (toolResult && typeof toolResult.content === "string") toolResult.content = `${toolResult.content}\n\n${note}`

	if (verdict.level !== "stop") return

	if (options.autopilot) {
		// 自動操縦は利用者がいない前提なので、聞かずに作業を終える（止めないと同じ所を回り続ける）。
		await host.say(
			"error",
			t("tools:toolRepetitionStopped", {
				call: notice.call,
				result: notice.result,
				count: notice.count,
				window: notice.window,
			}),
		)
		await host.abortTask()
		return
	}

	const { response, text, images } = await host.ask(
		"mistake_limit_reached",
		t("tools:toolRepetitionLimitReached", {
			call: notice.call,
			result: notice.result,
			count: notice.count,
			window: notice.window,
		}),
	)
	if (response === "messageResponse") {
		await host.say("user_feedback", text, images)
		host.stream.userMessageContent.push(
			{ type: "text", text: formatResponse.tooManyMistakes(text) },
			...formatResponse.imageBlocks(images),
		)
	}
}
