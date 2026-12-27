// npx vitest run core/task/__tests__/mistakeSites.invariants.spec.ts
//
// 連続ミスを数える箇所と、その中身を覚える箇所を固定する（FR-LOOP-09）。
//
// **この試験を書いた理由。** 連続ミスの上限に達すると、覚えた失敗の中身（どのツールが、
// 何を返したか）を並べてモデルに立て直しを促す。回数を足す箇所は 80 近くあり各ツールに
// 散らばっている。中身は、ツールを呼ぶ 2 つの入口（presentAssistantMessage の tool_use と
// mcp_tool_use）を包む runAndNoteMistake が 1 箇所で覚える。この入口を通らない場所で回数を
// 足すと、知らせの回数と並べた中身が食い違い、利用者もモデルも原因を読めなくなる。
// 回数を足す箇所を増やしたら、ここが赤になる。入口を通るか、noteFailure を自分で呼ぶかを
// 決めてから数を直すこと。

import * as path from "path"
import { promises as fs } from "fs"

/** `src` の根。この試験は `src/core/task/__tests__` にある。 */
const SRC = path.resolve(__dirname, "../../..")

async function sourceFiles(dir: string): Promise<string[]> {
	const found: string[] = []
	for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) {
			if (["node_modules", "dist", "coverage", "__tests__"].includes(entry.name)) continue
			found.push(...(await sourceFiles(full)))
			continue
		}
		if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) found.push(full)
	}
	return found
}

/** `pattern` に当たる箇所の数を、`src` からの相対パスごとに数える。 */
async function countSites(pattern: RegExp): Promise<Record<string, number>> {
	const counts: Record<string, number> = {}
	for (const file of await sourceFiles(SRC)) {
		const hits = (await fs.readFile(file, "utf8")).match(pattern)
		if (hits) counts[path.relative(SRC, file).split(path.sep).join("/")] = hits.length
	}
	return counts
}

/** ツールの呼び出しの入口（runAndNoteMistake が包む）から実行されるツールの実装。 */
const TOOL_SITES: Record<string, number> = {
	"core/tools/ApplyDiffTool.ts": 4,
	"core/tools/ApplyPatchTool.ts": 8,
	"core/tools/AskFollowupQuestionTool.ts": 1,
	"core/tools/AttemptCompletionTool.ts": 2,
	"core/tools/CodebaseSearchTool.ts": 1,
	"core/tools/EditFileTool.ts": 8,
	"core/tools/EditTool.ts": 8,
	"core/tools/ExecuteCommandTool.ts": 1,
	"core/tools/ListFilesTool.ts": 1,
	"core/tools/NewTaskTool.ts": 4,
	"core/tools/ReadCommandOutputTool.ts": 2,
	"core/tools/ReadFileTool.ts": 2,
	"core/tools/RunSlashCommandTool.ts": 1,
	"core/tools/SearchFilesTool.ts": 2,
	"core/tools/SearchReplaceTool.ts": 8,
	"core/tools/SkillTool.ts": 1,
	"core/tools/UpdateTodoListTool.ts": 2,
	"core/tools/UseMcpToolTool.ts": 7,
	"core/tools/WebFetchTool.ts": 3,
	"core/tools/WriteToFileTool.ts": 2,
	"core/tools/accessMcpResourceTool.ts": 2,
}

describe("連続ミスを数える箇所", () => {
	it("回数を足す箇所は、入口の中のツール・presentToolUse・ツールなしの返答だけ", async () => {
		expect(await countSites(/\bmistakeTracker\.count\+\+/g)).toEqual({
			...TOOL_SITES,
			"core/assistant-message/presentToolUse.ts": 4,
			"core/task/handleNoToolUseFollowup.ts": 1,
		})
	})

	it("回数を足すツールは、どれも入口（toolDispatch か presentMcpToolUse）から呼ばれる", async () => {
		const dispatch = await fs.readFile(path.join(SRC, "core/assistant-message/toolDispatch.ts"), "utf8")
		const mcp = await fs.readFile(path.join(SRC, "core/assistant-message/presentMcpToolUse.ts"), "utf8")
		for (const file of Object.keys(TOOL_SITES)) {
			const importPath = `"../tools/${path.basename(file, ".ts")}"`
			expect(dispatch.includes(importPath) || mcp.includes(importPath), file).toBe(true)
		}
	})

	it("ツールの入口を包むのは presentAssistantMessage の 2 箇所（tool_use と mcp_tool_use）", async () => {
		expect(await countSites(/\bawait runAndNoteMistake\(/g)).toEqual({
			"core/assistant-message/presentAssistantMessage.ts": 2,
		})
		const source = await fs.readFile(path.join(SRC, "core/assistant-message/presentAssistantMessage.ts"), "utf8")
		expect(source.match(/\bawait presentToolUse\(/g)).toBeNull()
		expect(source.match(/\bawait presentMcpToolUse\(/g)).toBeNull()
	})

	it("失敗の中身を覚えるのは、入口を包む所と、ツールなしの返答の 2 箇所だけ", async () => {
		expect(await countSites(/\.noteFailure\(/g)).toEqual({
			"core/assistant-message/noteToolMistake.ts": 1,
			"core/task/handleNoToolUseFollowup.ts": 1,
		})
	})

	it("上限の判定は反復の 1 箇所で行い、利用者に確認を出さず、作業も止めない", async () => {
		expect(await countSites(/\bawait checkMistakeLimit\(/g)).toEqual({
			"core/task/runRecursiveClineLoop.ts": 1,
		})
		const source = await fs.readFile(path.join(SRC, "core/task/checkMistakeLimit.ts"), "utf8")
		expect(source).not.toMatch(/\bask\(/)
		expect(source).not.toContain('"mistake_limit_reached"')
		expect(source).not.toMatch(/\babortTask\b/)
	})
})
