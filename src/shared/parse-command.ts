import { parse } from "shell-quote"

export type ShellToken = string | { op: string } | { command: string }

/**
 * Split a command string into individual sub-commands by
 * chaining operators (&&, ||, ;, |, or &) and newlines.
 *
 * Uses shell-quote to properly handle:
 * - Quoted strings (preserves quotes)
 * - Subshell commands ($(cmd), `cmd`, <(cmd), >(cmd))
 * - PowerShell redirections (2>&1)
 * - Chain operators (&&, ||, ;, |, &)
 * - Newlines as command separators
 */
export function parseCommand(command: string): string[] {
	if (!command?.trim()) {
		return []
	}

	// 改行で区切るが、引用符の中の改行とヒアドキュメントの本文では区切らない（splitLogicalLines）。
	return parseLines(splitLogicalLines(command))
}

/**
 * すべての改行で区切る（引用符の中も、ヒアドキュメントの本文も 1 行ずつコマンドとして扱う）。
 *
 * 拒否の判定に使う。区切りすぎる側に倒れるので、本文の中の `rm -rf` のような行も拒否の一覧と
 * 照らせる。`bash <<'EOF'` の本文はシェルが実行するので、拒否の判定から外すと弱くなる。
 */
export function parseCommandAllLines(command: string): string[] {
	if (!command?.trim()) {
		return []
	}

	return parseLines(command.split(/\r\n|\r|\n/))
}

function parseLines(lines: string[]): string[] {
	const allCommands: string[] = []

	for (const line of lines) {
		// Skip empty lines
		if (!line.trim()) {
			continue
		}

		// Process each line through the existing parsing logic
		const lineCommands = parseCommandLine(line)
		allCommands.push(...lineCommands)
	}

	return allCommands
}

/** ヒアドキュメントの開始（`<<EOF`・`<<-EOF`・`<<'EOF'`・`<<"EOF"`）。`<<<`（ヒアストリング）は除く。 */
const HEREDOC_START = /(?<!<)<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g

/**
 * コマンドを、シェルが改行で区切る単位（論理行）に分ける。
 *
 * - **引用符の中の改行では区切らない。** 引用符の中は 1 つの文字列である。以前は単純に改行で
 *   区切っていたため、複数行のコミットのメッセージ（`git commit -m "1 行目⏎⏎Co-Authored-By: …"`）
 *   の 2 行目以降が「コマンド」として判定され、git を許可していても承認を求めていた。
 * - **ヒアドキュメントの本文はコマンドではない。** 本文の行は捨てる。ただし区切りの語を引用符で
 *   囲まない形（`<<EOF`）では、本文の `$(…)` と `` `…` `` が実行される。その場合は本文を
 *   コマンドとして残し、判定に回す（許可の一覧に当たらなければ承認を求める）。
 */
function splitLogicalLines(command: string): string[] {
	const physical = command.split(/\r\n|\r|\n/)
	const lines: string[] = []
	let current: string | undefined
	let quote: "'" | '"' | undefined

	for (let i = 0; i < physical.length; i++) {
		const line = physical[i]
		current = current === undefined ? line : `${current}\n${line}`
		quote = scanQuoteState(line, quote)
		if (quote) {
			continue
		}

		const logicalLine = current
		lines.push(logicalLine)
		current = undefined

		// 引用符の中の `<<EOF` は文字列なので、`<<` が引用符の外にあるものだけを拾う。拾うと、
		// `echo "<<EOF"` の後の行を本文として捨て、判定から漏らしてしまう。
		const heredoc = findHeredocStart(logicalLine)
		if (!heredoc) {
			continue
		}
		const [, dash, delimiterQuote, delimiter] = heredoc
		const body: string[] = []
		while (i + 1 < physical.length) {
			const next = physical[++i]
			if ((dash ? next.replace(/^\t+/, "") : next) === delimiter) {
				break
			}
			body.push(next)
		}
		if (!delimiterQuote && body.some((bodyLine) => /\$\(|`/.test(bodyLine))) {
			lines.push(...body)
		}
	}

	// 閉じていない引用符は、そのまま 1 行として残す（判定は承認を求める側へ倒れる）。
	if (current !== undefined) {
		lines.push(current)
	}
	return lines
}

/** 引用符の外にある、最初のヒアドキュメントの開始。 */
function findHeredocStart(line: string): RegExpExecArray | undefined {
	const quoted = quotedPositions(line)
	for (const match of line.matchAll(HEREDOC_START)) {
		if (!quoted[match.index]) {
			return match as RegExpExecArray
		}
	}
	return undefined
}

/** 各文字が引用符の中（引用符そのものを含む）にあるか。閉じていない引用符は、行の終わりまでを中とする。 */
function quotedPositions(line: string): boolean[] {
	const quoted: boolean[] = []
	let quote: "'" | '"' | undefined
	for (let i = 0; i < line.length; i++) {
		const char = line[i]
		if (quote) {
			quoted[i] = true
			if (quote === '"' && char === "\\") {
				quoted[++i] = true
			} else if (char === quote) {
				quote = undefined
			}
		} else if (char === "\\") {
			quoted[i] = quoted[++i] = false
		} else if (char === "'" || char === '"') {
			quote = char
			quoted[i] = true
		} else {
			quoted[i] = false
		}
	}
	return quoted
}

/** 1 行を読み終えた時点の引用符の状態。`\` によるエスケープは二重引用符の外と中でだけ効く。 */
function scanQuoteState(line: string, start: "'" | '"' | undefined): "'" | '"' | undefined {
	let quote = start
	for (let i = 0; i < line.length; i++) {
		const char = line[i]
		if (quote === "'") {
			if (char === "'") quote = undefined
		} else if (char === "\\") {
			i++
		} else if (char === quote) {
			quote = undefined
		} else if (!quote && (char === "'" || char === '"')) {
			quote = char
		}
	}
	return quote
}

/**
 * Parse a single line of commands.
 */
function parseCommandLine(command: string): string[] {
	/* v8 ignore next -- 到達不能: parseCommand が空行を除外してから呼ぶため command は常に非空。防御ガードとして残す */
	if (!command?.trim()) return []

	// Storage for replaced content
	const redirections: string[] = []
	const subshells: string[] = []
	const quotes: string[] = []
	const arrayIndexing: string[] = []
	const arithmeticExpressions: string[] = []
	const variables: string[] = []
	const parameterExpansions: string[] = []

	// First handle PowerShell redirections by temporarily replacing them
	let processedCommand = command.replace(/\d*>&\d*/g, (match) => {
		redirections.push(match)
		return `__REDIR_${redirections.length - 1}__`
	})

	// Handle arithmetic expressions: $((...)) pattern
	// Match the entire arithmetic expression including nested parentheses
	processedCommand = processedCommand.replace(/\$\(\([^)]*(?:\)[^)]*)*\)\)/g, (match) => {
		arithmeticExpressions.push(match)
		return `__ARITH_${arithmeticExpressions.length - 1}__`
	})

	// Handle $[...] arithmetic expressions (alternative syntax)
	processedCommand = processedCommand.replace(/\$\[[^\]]*\]/g, (match) => {
		arithmeticExpressions.push(match)
		return `__ARITH_${arithmeticExpressions.length - 1}__`
	})

	// Handle parameter expansions: ${...} patterns (including array indexing)
	// This covers ${var}, ${var:-default}, ${var:+alt}, ${#var}, ${var%pattern}, etc.
	processedCommand = processedCommand.replace(/\$\{[^}]+\}/g, (match) => {
		parameterExpansions.push(match)
		return `__PARAM_${parameterExpansions.length - 1}__`
	})

	// Handle process substitutions: <(...) and >(...)
	processedCommand = processedCommand.replace(/[<>]\(([^)]+)\)/g, (_, inner) => {
		subshells.push(inner.trim())
		return `__SUBSH_${subshells.length - 1}__`
	})

	// Handle simple variable references: $varname pattern
	// This prevents shell-quote from splitting $count into separate tokens
	processedCommand = processedCommand.replace(/\$[a-zA-Z_][a-zA-Z0-9_]*/g, (match) => {
		variables.push(match)
		return `__VAR_${variables.length - 1}__`
	})

	// Handle special bash variables: $?, $!, $#, $$, $@, $*, $-, $0-$9
	processedCommand = processedCommand.replace(/\$[?!#$@*\-0-9]/g, (match) => {
		variables.push(match)
		return `__VAR_${variables.length - 1}__`
	})

	// Then handle subshell commands $() and back-ticks
	processedCommand = processedCommand
		.replace(/\$\((.*?)\)/g, (_, inner) => {
			subshells.push(inner.trim())
			return `__SUBSH_${subshells.length - 1}__`
		})
		.replace(/`(.*?)`/g, (_, inner) => {
			subshells.push(inner.trim())
			return `__SUBSH_${subshells.length - 1}__`
		})

	// Then handle quoted strings
	processedCommand = processedCommand.replace(/"[^"]*"/g, (match) => {
		quotes.push(match)
		return `__QUOTE_${quotes.length - 1}__`
	})

	let tokens: ShellToken[]
	try {
		tokens = parse(processedCommand) as ShellToken[]
	} catch (error: any) {
		// If shell-quote fails to parse, fall back to simple splitting
		console.warn("shell-quote parse error:", error.message, "for command:", processedCommand)

		// Simple fallback: split by common operators
		const fallbackCommands = processedCommand
			.split(/(?:&&|\|\||;|\||&)/)
			.map((cmd) => cmd.trim())
			.filter((cmd) => cmd.length > 0)

		// Restore all placeholders for each command
		return fallbackCommands.map((cmd) =>
			restorePlaceholders(
				cmd,
				quotes,
				redirections,
				arrayIndexing,
				arithmeticExpressions,
				parameterExpansions,
				variables,
				subshells,
			),
		)
	}

	const commands: string[] = []
	let currentCommand: string[] = []

	for (const token of tokens) {
		if (typeof token === "object" && "op" in token) {
			// Chain operator - split command
			if (["&&", "||", ";", "|", "&"].includes(token.op)) {
				if (currentCommand.length > 0) {
					commands.push(currentCommand.join(" "))
					currentCommand = []
				}
			} else {
				// Other operators (>) are part of the command
				currentCommand.push(token.op)
			}
		} else if (typeof token === "string") {
			// Check if it's a subshell placeholder
			const subshellMatch = token.match(/__SUBSH_(\d+)__/)
			if (subshellMatch) {
				if (currentCommand.length > 0) {
					commands.push(currentCommand.join(" "))
					currentCommand = []
				}
				commands.push(subshells[parseInt(subshellMatch[1])])
			} else {
				currentCommand.push(token)
			}
		}
	}

	// Add any remaining command
	if (currentCommand.length > 0) {
		commands.push(currentCommand.join(" "))
	}

	// Restore quotes and redirections
	return commands.map((cmd) =>
		restorePlaceholders(
			cmd,
			quotes,
			redirections,
			arrayIndexing,
			arithmeticExpressions,
			parameterExpansions,
			variables,
			subshells,
		),
	)
}

/**
 * Helper function to restore placeholders in a command string.
 */
function restorePlaceholders(
	command: string,
	quotes: string[],
	redirections: string[],
	arrayIndexing: string[],
	arithmeticExpressions: string[],
	parameterExpansions: string[],
	variables: string[],
	subshells: string[],
): string {
	let result = command
	// Restore quotes
	result = result.replace(/__QUOTE_(\d+)__/g, (_, i) => quotes[parseInt(i)])
	// Restore redirections
	result = result.replace(/__REDIR_(\d+)__/g, (_, i) => redirections[parseInt(i)])
	// Restore array indexing expressions
	result = result.replace(/__ARRAY_(\d+)__/g, (_, i) => arrayIndexing[parseInt(i)])
	// Restore arithmetic expressions
	result = result.replace(/__ARITH_(\d+)__/g, (_, i) => arithmeticExpressions[parseInt(i)])
	// Restore parameter expansions
	result = result.replace(/__PARAM_(\d+)__/g, (_, i) => parameterExpansions[parseInt(i)])
	// Restore variable references
	result = result.replace(/__VAR_(\d+)__/g, (_, i) => variables[parseInt(i)])
	result = result.replace(/__SUBSH_(\d+)__/g, (_, i) => subshells[parseInt(i)])
	return result
}
