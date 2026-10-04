/** VS Code の文字の大きさから、チャットで引く量（px）。 */
export const CHAT_FONT_SIZE_OFFSET_PX = 1

/**
 * チャットの文字を、VS Code の文字より 1px 小さくする。
 *
 * VS Code は `<html>` の style に `--vscode-font-size`（既定 13px）を入れる。画面の文字は
 * どこもこの変数で大きさを決めているので、`<body>` に同じ名前で小さい値を入れれば全体が
 * 従う。CSS だけでは作れない。同じ名前の変数を、自分自身から計算して上書きできないためである。
 *
 * VS Code が文字の大きさを変えると `<html>` の style が書き換わるので、見張って入れ直す。
 * 戻り値は見張りをやめる関数。
 */
export function applyChatFontSize(doc: Document = document): () => void {
	const apply = () => {
		const base = parseFloat(doc.documentElement.style.getPropertyValue("--vscode-font-size"))
		if (Number.isFinite(base) && base > CHAT_FONT_SIZE_OFFSET_PX) {
			doc.body.style.setProperty("--vscode-font-size", `${base - CHAT_FONT_SIZE_OFFSET_PX}px`)
		} else {
			// 読めなければ何もしない。VS Code の値（または CSS の既定）がそのまま効く。
			doc.body.style.removeProperty("--vscode-font-size")
		}
	}

	apply()
	const observer = new MutationObserver(apply)
	observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["style"] })
	return () => observer.disconnect()
}
