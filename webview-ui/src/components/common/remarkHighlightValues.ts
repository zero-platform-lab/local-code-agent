import { visit, SKIP } from "unist-util-visit"

type TextNode = { type: "text"; value: string }
type MarkNode = {
	type: "highlightedValue"
	data: { hName: "mark"; hProperties: { className: string[]; title?: string } }
	children: TextNode[]
}
type Parent = { children: Array<TextNode | MarkNode | { type: string }> }

/** 正規表現の特殊な文字を逃がす。 */
function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * 文の中の、指定した値に色を付ける remark のプラグイン（`FR-PII-19b`）。
 *
 * 伏せ字から元の値へ戻して出した箇所を、利用者に示すために使う。コード（` ``` ` と `` ` ``）の
 * 中は remark では text ではないので、対象にならない。値が重なるときは長いほうを優先する
 * （「鈴木」と「鈴木一郎」なら「鈴木一郎」）。
 */
export function remarkHighlightValues(values: readonly string[], title?: string) {
	const targets = [...new Set(values.filter((value) => value.length > 0))].sort((a, b) => b.length - a.length)

	return () => (tree: unknown) => {
		if (targets.length === 0) return

		const pattern = new RegExp(targets.map(escapeRegExp).join("|"), "g")

		visit(tree as Parameters<typeof visit>[0], "text", (node: unknown, index, parent: unknown) => {
			const text = node as TextNode
			const pieces: Array<TextNode | MarkNode> = []
			let last = 0
			for (const match of text.value.matchAll(pattern)) {
				/* v8 ignore next -- 到達不能: matchAll の一致には必ず index がある。型のための既定値は残す */
				const start = match.index ?? 0
				if (start > last) pieces.push({ type: "text", value: text.value.slice(last, start) })
				pieces.push({
					type: "highlightedValue",
					data: {
						hName: "mark",
						hProperties: { className: ["pii-restored"], ...(title ? { title } : {}) },
					},
					children: [{ type: "text", value: match[0] }],
				})
				last = start + match[0].length
			}
			if (pieces.length === 0 || index === undefined || !parent) return
			if (last < text.value.length) pieces.push({ type: "text", value: text.value.slice(last) })
			;(parent as Parent).children.splice(index, 1, ...pieces)
			// 差し込んだ mark の中の text を、もう一度たどらない
			return [SKIP, index + pieces.length]
		})
	}
}
