import * as childProcess from "child_process"
import { chmod } from "fs/promises"
import * as path from "path"
import * as readline from "readline"

import * as vscode from "vscode"

import { AgentIgnoreController } from "../../core/ignore/AgentIgnoreController"
import { fileExistsAtPath } from "../../utils/fs"
/*
This file provides functionality to perform regex searches on files using ripgrep.
Inspired by: https://github.com/DiscreteTom/vscode-ripgrep-utils

Key components:
1. getBinPath: Locates the ripgrep binary within the VSCode installation.
2. execRipgrep: Executes the ripgrep command and returns the output.
3. regexSearchFiles: The main function that performs regex searches on files.
   - Parameters:
     * cwd: The current working directory (for relative path calculation)
     * directoryPath: The directory to search in
     * regex: The regular expression to search for (Rust regex syntax)
     * filePattern: Optional glob pattern to filter files (default: '*')
   - Returns: A formatted string containing search results with context

The search results include:
- Relative file paths
- 2 lines of context before and after each match
- Matches formatted with pipe characters for easy reading

Usage example:
const results = await regexSearchFiles('/path/to/cwd', '/path/to/search', 'TODO:', '*.ts');

rel/path/to/app.ts
│----
│function processData(data: any) {
│  // Some processing logic here
│  // TODO: Implement error handling
│  return processedData;
│}
│----

rel/path/to/helper.ts
│----
│  let result = 0;
│  for (let i = 0; i < input; i++) {
│    // TODO: Optimize this function for performance
│    result += Math.pow(i, 2);
│  }
│----
*/

const isWindows = process.platform.startsWith("win")
const binName = isWindows ? "rg.exe" : "rg"

interface SearchFileResult {
	file: string
	searchResults: SearchResult[]
}

interface SearchResult {
	lines: SearchLineResult[]
}

interface SearchLineResult {
	line: number
	text: string
	isMatch: boolean
	column?: number
}
// Constants
const MAX_RESULTS = 300
const MAX_LINE_LENGTH = 500

/**
 * Truncates a line if it exceeds the maximum length
 * @param line The line to truncate
 * @param maxLength The maximum allowed length (defaults to MAX_LINE_LENGTH)
 * @returns The truncated line, or the original line if it's shorter than maxLength
 */
export function truncateLine(line: string, maxLength: number = MAX_LINE_LENGTH): string {
	return line.length > maxLength ? line.substring(0, maxLength) + " [truncated...]" : line
}
/**
 * VS Code 同梱 ripgrep の探索先（`vscode.env.appRoot` からの相対パス）。
 *
 * 現行の VS Code は `@vscode/ripgrep-universal` を同梱し、バイナリを
 * `bin/<platform>-<arch>/` 配下に置く。旧 `@vscode/ripgrep` / `vscode-ripgrep` は
 * `bin/` 直下だった。新しい配置を先に見る（旧配置しか見ていなかったため、現行の
 * VS Code では同梱バイナリが常に見つからず search_files が毎回失敗していた）。
 */
function bundledBinFolders(): string[] {
	const platformDir = `${process.platform}-${process.arch}`

	return [
		`node_modules/@vscode/ripgrep-universal/bin/${platformDir}/`,
		`node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/${platformDir}/`,
		"node_modules/@vscode/ripgrep/bin/",
		"node_modules/vscode-ripgrep/bin",
		"node_modules.asar.unpacked/vscode-ripgrep/bin/",
		"node_modules.asar.unpacked/@vscode/ripgrep/bin/",
	]
}

/**
 * PATH 上の ripgrep を探す。同梱版が見つからない配布向けの最後の手段。
 *
 * 対象は PATH 上の実ファイルのみ。`execRipgrep` は `childProcess.spawn` を shell
 * 無しで呼ぶため、shell の alias / function として定義された `rg` はここからも
 * 実行時からも見えない。
 */
async function getBinPathFromEnv(): Promise<string | undefined> {
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!dir) {
			continue
		}

		const candidate = path.join(dir, binName)

		if (await fileExistsAtPath(candidate)) {
			return candidate
		}
	}

	return undefined
}

/**
 * 拡張に同梱した ripgrep を使えるようにして、そのパスを返す。無ければ undefined。
 *
 * 束ねたあとの `extension.js` は `dist/` にあり、ripgrep は `dist/bin/` に写してある
 * （`@openai-agent/build` の `copyRipgrep`）。VSIX を展開したときに実行権限が落ちることが
 * あるので、Windows 以外では付け直す。付けられなければ使わない。
 */
async function extensionBinPath(platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
	const file = path.join(__dirname, "bin", binName)
	if (!(await fileExistsAtPath(file))) {
		return undefined
	}
	if (platform !== "win32") {
		try {
			await chmod(file, 0o755)
		} catch (error) {
			console.warn(`[ripgrep] cannot make the bundled ripgrep executable: ${String(error)}`)
			return undefined
		}
	}
	return file
}

/**
 * ripgrep の実行ファイルを探す。拡張に同梱 → VS Code 同梱 → PATH の順。
 *
 * 拡張に同梱したものを VS Code 同梱より先に見る。Remote SSH の VS Code Server には
 * ripgrep が入っておらず、VS Code 同梱を頼るとリモートで検索が毎回失敗した。
 * 同梱の無い universal 版の VSIX は、VS Code 同梱と PATH を探す。
 */
export async function getBinPath(vscodeAppRoot: string): Promise<string | undefined> {
	const bundledWithExtension = await extensionBinPath()
	if (bundledWithExtension) {
		return bundledWithExtension
	}

	for (const pkgFolder of bundledBinFolders()) {
		const fullPath = path.join(vscodeAppRoot, pkgFolder, binName)

		if (await fileExistsAtPath(fullPath)) {
			return fullPath
		}
	}

	return getBinPathFromEnv()
}

async function execRipgrep(bin: string, args: string[], signal?: AbortSignal): Promise<string> {
	return new Promise((resolve, reject) => {
		// signal で、タスクの停止とともに ripgrep を止める。大きなフォルダでは長く動く。
		const rgProcess = childProcess.spawn(bin, args, { signal })
		// cross-platform alternative to head, which is ripgrep author's recommendation for limiting output.
		const rl = readline.createInterface({
			input: rgProcess.stdout,
			crlfDelay: Infinity, // treat \r\n as a single line break even if it's split across chunks. This ensures consistent behavior across different operating systems.
		})

		let output = ""
		let lineCount = 0
		const maxLines = MAX_RESULTS * 5 // limiting ripgrep output with max lines since there's no other way to limit results. it's okay that we're outputting as json, since we're parsing it line by line and ignore anything that's not part of a match. This assumes each result is at most 5 lines.

		rl.on("line", (line) => {
			if (lineCount < maxLines) {
				output += line + "\n"
				lineCount++
			} else {
				rl.close()
				rgProcess.kill()
			}
		})

		let errorOutput = ""
		rgProcess.stderr.on("data", (data) => {
			errorOutput += data.toString()
		})
		// **プロセスが閉じてから結果を決める。** 標準出力が閉じた時点（readline の close）では、
		// stderr がまだ届いていないことがある。そこで決めると、正規表現の誤りが
		// 「Found 0 results.」に化けていた。
		rgProcess.on("close", () => {
			if (errorOutput) {
				reject(new Error(`ripgrep process error: ${errorOutput}`))
			} else {
				resolve(output)
			}
		})
		rgProcess.on("error", (error) => {
			reject(new Error(`ripgrep process error: ${error.message}`))
		})
	})
}

export async function regexSearchFiles(
	cwd: string,
	directoryPath: string,
	regex: string,
	filePattern?: string,
	rooIgnoreController?: AgentIgnoreController,
	signal?: AbortSignal,
): Promise<string> {
	const vscodeAppRoot = vscode.env.appRoot
	const rgPath = await getBinPath(vscodeAppRoot)

	if (!rgPath) {
		throw new Error("Could not find ripgrep binary. Install ripgrep (rg) on PATH.")
	}

	const args = ["--json", "-e", regex]

	// Only add --glob if a specific file pattern is provided
	// Using --glob "*" overrides .gitignore behavior, so we omit it when no pattern is specified
	if (filePattern) {
		args.push("--glob", filePattern)
	}

	args.push("--context", "1", "--no-messages", directoryPath)

	let output: string
	try {
		output = await execRipgrep(rgPath, args, signal)
	} catch (error) {
		// 止めたときは、タスクごと止まっている。結果は誰も読まない。
		if (signal?.aborted) {
			return "No results found"
		}
		// **「見つからない」に化けさせない。** 正規表現の誤り（`foo(` など）を「No results found」と
		// 返すと、モデルは書き方の誤りに気づけず、無いものと判断して先へ進む。エラーをそのまま
		// 投げ、ツールの結果としてモデルへ返す（`handleError`）。
		console.error("Error executing ripgrep:", error)
		throw error
	}

	const results: SearchFileResult[] = []
	let currentFile: SearchFileResult | null = null

	output.split("\n").forEach((line) => {
		if (line) {
			try {
				const parsed = JSON.parse(line)
				if (parsed.type === "begin") {
					currentFile = {
						file: parsed.data.path.text.toString(),
						searchResults: [],
					}
				} else if (parsed.type === "end") {
					// Reset the current result when a new file is encountered
					results.push(currentFile as SearchFileResult)
					currentFile = null
				} else if ((parsed.type === "match" || parsed.type === "context") && currentFile) {
					const line = {
						line: parsed.data.line_number,
						text: truncateLine(parsed.data.lines.text),
						isMatch: parsed.type === "match",
						...(parsed.type === "match" && { column: parsed.data.absolute_offset }),
					}

					const lastResult = currentFile.searchResults[currentFile.searchResults.length - 1]
					if (lastResult?.lines.length > 0) {
						const lastLine = lastResult.lines[lastResult.lines.length - 1]

						// If this line is contiguous with the last result, add to it
						if (parsed.data.line_number <= lastLine.line + 1) {
							lastResult.lines.push(line)
						} else {
							// Otherwise create a new result
							currentFile.searchResults.push({
								lines: [line],
							})
						}
					} else {
						// First line in file
						currentFile.searchResults.push({
							lines: [line],
						})
					}
				}
			} catch (error) {
				console.error("Error parsing ripgrep output:", error)
			}
		}
	})

	// console.log(results)

	// Filter results using AgentIgnoreController if provided
	const filteredResults = rooIgnoreController
		? results.filter((result) => rooIgnoreController.validateAccess(result.file))
		: results

	return formatResults(filteredResults, cwd)
}

function formatResults(fileResults: SearchFileResult[], cwd: string): string {
	const groupedResults: { [key: string]: SearchResult[] } = {}

	const totalResults = fileResults.reduce((sum, file) => sum + file.searchResults.length, 0)
	let output = ""
	if (totalResults >= MAX_RESULTS) {
		output += `Showing first ${MAX_RESULTS} of ${MAX_RESULTS}+ results. Use a more specific search if necessary.\n\n`
	} else {
		output += `Found ${totalResults === 1 ? "1 result" : `${totalResults.toLocaleString()} results`}.\n\n`
	}

	// Group results by file name
	fileResults.slice(0, MAX_RESULTS).forEach((file) => {
		const relativeFilePath = path.relative(cwd, file.file)
		if (!groupedResults[relativeFilePath]) {
			groupedResults[relativeFilePath] = []

			groupedResults[relativeFilePath].push(...file.searchResults)
		}
	})

	for (const [filePath, fileResults] of Object.entries(groupedResults)) {
		output += `# ${filePath.toPosix()}\n`

		fileResults.forEach((result) => {
			// Only show results with at least one line
			if (result.lines.length > 0) {
				// Show all lines in the result
				result.lines.forEach((line) => {
					const lineNumber = String(line.line).padStart(3, " ")
					output += `${lineNumber} | ${line.text.trimEnd()}\n`
				})
				output += "----\n"
			}
		})

		output += "\n"
	}

	return output.trim()
}
