/**
 * 作業中に利用者が送った入力を、次の要求で利用者の発言として渡すための文面と印。
 *
 * 以前は、待ち行列の入力を次の承認の確認で取り出し、道具の結果の先頭に
 * `{"status":"approved","feedback":"…"}` として混ぜていた（Roo Code と同じ）。
 * gpt-oss はこれを道具の出力（ファイルの中身など）と読み、指示として扱わないことがあった。
 * Codex CLI・Cline・opencode と同じく、要求の境目ごとに利用者の発言として渡す。
 *
 * 先頭の 1 行は、新しい課題ではなく作業中の追加の指示だとモデルに伝えるためのもの。
 * 同じ行を、記録の上で単独の発言に分ける印にも使う（migrateLegacyApiMessages.ts の emitBlocks）。
 * `<user_message>` で囲むのは、最初の課題と同じく @ の指定やスラッシュコマンドを展開させるため。
 */
export const USER_INTERJECTION_PREFIX =
	"[The user sent this message while you were working. Address it, then continue with the task.]"

export function formatUserInterjection(text: string): string {
	return `${USER_INTERJECTION_PREFIX}\n<user_message>\n${text}\n</user_message>`
}

export function isUserInterjectionText(text: string): boolean {
	return text.startsWith(USER_INTERJECTION_PREFIX)
}
