/**
 * チャットの文字を、VS Code の設定 `chat.fontSize` / `chat.fontFamily` に合わせる。
 *
 * GitHub Copilot のチャット（VS Code 本体が描く）はこの 2 つに従う。同じ設定に従えば、
 * 利用者は 1 か所で両方の文字を揃えられる。
 *
 * 画面の文字は、どこも `--vscode-font-size` / `--vscode-font-family` で大きさと書体を
 * 決めている。VS Code はこれを `<html>` に入れるので、`<body>` に同じ名前で入れれば
 * 画面全体が従う。値が無いとき（古い VS Code など）は外し、VS Code の値に任せる。
 * `chat.fontFamily` の `"default"` は、VS Code の書体のまま、という意味である。
 */
export function applyChatFont(settings: { fontSize?: number; fontFamily?: string }, doc: Document = document): void {
	const { fontSize, fontFamily } = settings
	const style = doc.body.style

	if (typeof fontSize === "number" && Number.isFinite(fontSize) && fontSize > 0) {
		style.setProperty("--vscode-font-size", `${fontSize}px`)
	} else {
		style.removeProperty("--vscode-font-size")
	}

	if (fontFamily && fontFamily.trim() !== "" && fontFamily !== "default") {
		style.setProperty("--vscode-font-family", fontFamily)
	} else {
		style.removeProperty("--vscode-font-family")
	}
}
