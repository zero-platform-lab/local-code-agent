import React, { memo } from "react"
import ReactMarkdown from "react-markdown"
import styled from "styled-components"
import { visit } from "unist-util-visit"
import rehypeKatex from "rehype-katex"
import remarkMath from "remark-math"
import remarkGfm from "remark-gfm"

import { vscode } from "@src/utils/vscode"

import CodeBlock from "./CodeBlock"
import { remarkHighlightValues } from "./remarkHighlightValues"

interface MarkdownBlockProps {
	markdown?: string
	/** 色を付ける値（伏せ字から元の値へ戻して出した箇所。`FR-PII-19b`）。 */
	highlights?: readonly string[]
	/** 色を付けた箇所の説明。 */
	highlightTitle?: string
}

const StyledMarkdown = styled.div`
	* {
		font-weight: 400;
	}

	/* 伏せ字から元の値へ戻して出した箇所（FR-PII-19b）。モデルには伏せ字で送った値である */
	mark.pii-restored {
		background-color: var(--vscode-editor-findMatchHighlightBackground);
		color: inherit;
		border-radius: 2px;
		padding: 0 1px;
	}

	strong {
		font-weight: 600;
	}

	code:not(pre > code) {
		font-family: var(--vscode-editor-font-family, monospace);
		font-size: 0.85em;
		filter: saturation(110%) brightness(95%);
		color: var(--vscode-textPreformat-foreground) !important;
		background-color: var(--vscode-textPreformat-background) !important;
		padding: 1px 2px;
		white-space: pre-line;
		word-break: break-word;
		overflow-wrap: anywhere;
	}

	/* Target only Dark High Contrast theme using the data attribute VS Code adds to the body */
	body[data-vscode-theme-kind="vscode-high-contrast"] & code:not(pre > code) {
		color: var(
			--vscode-editorInlayHint-foreground,
			var(--vscode-symbolIcon-stringForeground, var(--vscode-charts-orange, #e9a700))
		);
	}

	/* KaTeX styling */
	.katex {
		font-size: 1.1em;
		color: var(--vscode-editor-foreground);
		font-family: KaTeX_Main, "Times New Roman", serif;
		line-height: 1.2;
		white-space: normal;
		text-indent: 0;
	}

	.katex-display {
		display: block;
		margin: 1em 0;
		text-align: center;
		padding: 0.5em;
		overflow-x: auto;
		overflow-y: hidden;
		background-color: var(--vscode-textCodeBlock-background);
		border-radius: 3px;
	}

	.katex-error {
		color: var(--vscode-errorForeground);
	}

	font-family:
		var(--vscode-font-family),
		system-ui,
		-apple-system,
		BlinkMacSystemFont,
		"Segoe UI",
		Roboto,
		Oxygen,
		Ubuntu,
		Cantarell,
		"Open Sans",
		"Helvetica Neue",
		sans-serif;

	font-size: var(--vscode-font-size, 13px);

	/* 行の高さは Copilot のチャット（VS Code 本体）と同じ 1.5 倍にする。 */
	p,
	li,
	ol,
	ul {
		line-height: 1.5em;
	}

	li {
		margin: 0.25em 0;
	}

	ol,
	ul {
		padding-left: 2em;
		margin-left: 0;
	}

	ol {
		list-style-type: decimal;
	}

	ul {
		list-style-type: disc;
	}

	ol ol {
		list-style-type: lower-alpha;
	}

	ol ol ol {
		list-style-type: lower-roman;
	}

	p {
		white-space: pre-wrap;
		margin: 0.6em 0 0.25em;
	}

	/* 応答の先頭と末尾には余白を付けない。行の間隔は ChatRow の外枠が持つ。 */
	& > :first-child {
		margin-top: 0;
	}

	& > :last-child {
		margin-bottom: 0;
	}

	/* Prevent layout shifts during streaming */
	pre {
		min-height: 3em;
		transition: height 0.2s ease-out;
	}

	/* Code block container styling */
	div:has(> pre) {
		position: relative;
		contain: layout style;
		padding: 0.5em 1em;
	}

	a {
		color: var(--vscode-textLink-foreground);
		text-decoration: none;
		text-decoration-color: var(--vscode-textLink-foreground);
		&:hover {
			color: var(--vscode-textLink-activeForeground);
			text-decoration: underline;
		}
	}

	/* 見出しは本文と同じ大きさにし、太さだけで区別する。サイドバーは狭く、大きな見出しは場所を取る。 */
	h1 {
		font-size: 1em;
		font-weight: 600;
		margin: 1.35em 0 0.5em;
	}

	h2 {
		font-size: 1em;
		font-weight: 600;
		margin: 1.35em 0 0.5em;
	}

	h3 {
		font-size: 1em;
		font-weight: 600;
	}

	/* Table styles for remark-gfm */
	/* 表は Copilot のチャット（VS Code 本体）に合わせる: 幅いっぱい、四方に枠線、余白 4px 6px。
	   列の幅は中身に合わせる（auto）。以前は均等な幅（fixed）で、コマンドの列が狭く、
	   \`pnpm ci:local --\` / \`strict\` のように細かく折り返されていた。 */
	table {
		border-collapse: collapse;
		margin: 0.5em 0;
		width: 100%;
		table-layout: auto;
	}

	/* Table wrapper for horizontal scrolling */
	.table-wrapper {
		overflow-x: auto;
		margin: 0.5em 0;
	}

	th,
	td {
		border: 1px solid var(--vscode-chat-requestBorder, var(--vscode-panel-border));
		padding: 4px 6px;
		text-align: left;
		vertical-align: top;
	}

	td code .code-word {
		white-space: nowrap;
	}

	/* 見出しは折り返さない。「時間」のような短い見出しが 1 文字ずつに割れていた。 */
	th {
		font-weight: 600;
		color: var(--vscode-foreground);
		white-space: nowrap;
	}
`

/**
 * インラインコードを空白で区切り、語ごとに `code-word` の span で包む。表の中では語の
 * 途中で折り返さないようにする（CSS の `td code .code-word`）。CSS だけでは「空白でだけ
 * 折り返す」と指定できず、`pnpm ci:local --strict` が `--` と `strict` に割れていた。
 */
export function splitCodeWords(text: string): React.ReactNode[] {
	return text.split(/(\s+)/).map((part, index) =>
		/\s/.test(part) || part === "" ? (
			part
		) : (
			<span key={index} className="code-word">
				{part}
			</span>
		),
	)
}

/**
 * Renderers for the markdown elements the chat needs to treat specially. They never depend on
 * props or state, so they live at module scope and are shared by every block.
 */
export const markdownComponents = {
	table: ({ children, ...props }: any) => {
		return (
			<div className="table-wrapper">
				<table {...props}>{children}</table>
			</div>
		)
	},
	a: ({ href, children, ...props }: any) => {
		const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
			// Only process file:// protocol or local file paths
			const isLocalPath = href?.startsWith("file://") || href?.startsWith("/") || !href?.includes("://")

			if (!isLocalPath) {
				return
			}

			e.preventDefault()

			// Handle absolute vs project-relative paths
			let filePath = href.replace("file://", "")

			// Extract line number if present
			const match = filePath.match(/(.*):(\d+)(-\d+)?$/)
			let values = undefined
			if (match) {
				filePath = match[1]
				values = { line: parseInt(match[2]) }
			}

			// Add ./ prefix if needed
			if (!filePath.startsWith("/") && !filePath.startsWith("./")) {
				filePath = "./" + filePath
			}

			vscode.postMessage({
				type: "openFile",
				text: filePath,
				values,
			})
		}

		return (
			<a {...props} href={href} onClick={handleClick}>
				{children}
			</a>
		)
	},
	pre: ({ children, ..._props }: any) => {
		// The structure from react-markdown v9 is: pre > code > text
		const codeEl = children as React.ReactElement

		if (!codeEl || !codeEl.props) {
			return <pre>{children}</pre>
		}

		const { className = "", children: codeChildren } = codeEl.props

		// Get the actual code text
		let codeString = ""
		if (typeof codeChildren === "string") {
			codeString = codeChildren
		} else if (Array.isArray(codeChildren)) {
			codeString = codeChildren.filter((child) => typeof child === "string").join("")
		}

		// Extract language from className
		const match = /language-(\w+)/.exec(className)
		const language = match ? match[1] : "text"

		// Wrap CodeBlock in a div to ensure proper separation
		return (
			<div style={{ margin: "0.5em 0" }}>
				<CodeBlock source={codeString} language={language} />
			</div>
		)
	},
	code: ({ children, className, ...props }: any) => {
		// This handles inline code
		return (
			<code className={className} {...props}>
				{typeof children === "string" ? splitCodeWords(children) : children}
			</code>
		)
	},
}

const MarkdownBlock = memo(({ markdown, highlights, highlightTitle }: MarkdownBlockProps) => {
	return (
		<StyledMarkdown>
			<ReactMarkdown
				remarkPlugins={[
					remarkGfm,
					remarkMath,
					() => {
						return (tree: any) => {
							visit(tree, "code", (node: any) => {
								if (!node.lang) {
									node.lang = "text"
								} else if (node.lang.includes(".")) {
									node.lang = node.lang.split(".").slice(-1)[0]
								}
							})
						}
					},
					remarkHighlightValues(highlights ?? [], highlightTitle),
				]}
				rehypePlugins={[rehypeKatex as any]}
				components={markdownComponents}>
				{markdown || ""}
			</ReactMarkdown>
		</StyledMarkdown>
	)
})

export default MarkdownBlock
