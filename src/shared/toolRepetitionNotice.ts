/**
 * 進んでいない繰り返しの知らせ（`say: "tool_repetition"` の本文）を、拡張と画面で共有する。
 *
 * 止めて利用者に聞くとき、何を繰り返して何が返っていたかが分からないと、利用者は続けるか
 * 決められない。そのため、呼び出し（ツール名と主な引数）と、返っていた結果の先頭を載せる。
 */

/** 段階（`RepetitionLevel` から `none` を除いたもの）。 */
export type ToolRepetitionNoticeLevel = "nudge" | "replan" | "stop"

export interface ToolRepetitionNotice {
	tool: string
	count: number
	level: ToolRepetitionNoticeLevel
	/** 回数を数えた範囲（直近の呼び出しの数）。この項目より前の記録には無い。 */
	window?: number
	/** 呼び出しの要約（`read_file(path: a.js)`）。この項目より前の記録には無い。 */
	call?: string
	/** 返っていた結果の先頭。この項目より前の記録には無い。 */
	result?: string
}

/** 結果の先頭として載せる文字数。 */
export const RESULT_EXCERPT_LENGTH = 300
/** 引数 1 つの値として載せる文字数。 */
export const ARG_EXCERPT_LENGTH = 80

/** 長い文を先頭だけにする。切ったときは末尾に `…` を付ける。前後の空白は落とす。 */
export function excerpt(text: string, length: number): string {
	const trimmed = text.trim()
	return trimmed.length > length ? `${trimmed.slice(0, length)}…` : trimmed
}

/**
 * 呼び出しを `名前(キー: 値, …)` の 1 行にする。引数は `params` を使い、無ければ `nativeArgs` を使う。
 * 値は 1 行にまとめ、長ければ先頭だけにする（書き込む本文などをそのまま載せない）。
 */
export function describeCall(
	name: string,
	params: Record<string, unknown>,
	nativeArgs?: Record<string, unknown>,
): string {
	const args = Object.keys(params).length > 0 ? params : (nativeArgs ?? {})
	const parts = Object.entries(args).map(([key, value]) => {
		// JSON にできない値（undefined など）は String で文字にする。
		const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value))
		return `${key}: ${excerpt(text.replace(/\s+/g, " "), ARG_EXCERPT_LENGTH)}`
	})
	return `${name}(${parts.join(", ")})`
}

/**
 * 知らせを組み立てる。拡張（`recordToolRepetition`）が送り、画面（`ChatRow`）が読む形を 1 か所で決める。
 */
export function buildToolRepetitionNotice(
	call: { name: string; params: Record<string, unknown>; nativeArgs?: Record<string, unknown> },
	verdict: { level: ToolRepetitionNoticeLevel; count: number },
	result: string,
	window: number,
): Required<ToolRepetitionNotice> {
	return {
		tool: call.name,
		level: verdict.level,
		count: verdict.count,
		window,
		call: describeCall(call.name, call.params, call.nativeArgs),
		result: excerpt(result, RESULT_EXCERPT_LENGTH),
	}
}
