// npx vitest run core/prompts/__tests__/systemPromptCallSites.invariants.spec.ts
//
// システムプロンプトを組み立てる箇所は、タスク（buildSystemPrompt）と、設定画面での確認
// （generateSystemPrompt）の 2 つ。どちらも許可の一覧を渡さないと、Auto の節に一覧が載らず、
// 画面で確かめたプロンプトと実際に送るプロンプトが食い違う。箇所を足した人が赤で気づくよう、
// ソースを読んで数と渡し方を固定する。

import { readFileSync, readdirSync, statSync } from "fs"
import path from "path"

const root = path.resolve(__dirname, "../../..")

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const full = path.join(dir, name)
		if (statSync(full).isDirectory()) {
			return name === "__tests__" || name === "node_modules" ? [] : sourceFiles(full)
		}
		return /\.ts$/.test(name) ? [full] : []
	})
}

describe("SYSTEM_PROMPT の呼び出し箇所", () => {
	const callers = sourceFiles(path.join(root, "core"))
		.map((file) => ({ file, source: readFileSync(file, "utf8") }))
		.filter(({ source }) => /\bSYSTEM_PROMPT\(/.test(source))

	it("呼び出し箇所は 2 つ（buildSystemPrompt・generateSystemPrompt）", () => {
		expect(callers.map(({ file }) => path.relative(root, file)).sort()).toEqual([
			path.join("core", "task", "buildSystemPrompt.ts"),
			path.join("core", "webview", "generateSystemPrompt.ts"),
		])
	})

	// terminalShellIntegrationDisabled は、シェルの状態が引き継がれるかをモデルに伝えるのに使う。
	it.each(["autonomyMode", "allowedCommands", "terminalShellIntegrationDisabled"])(
		"どちらも %s を設定として渡す",
		(name) => {
			for (const { source } of callers) {
				expect(source.match(new RegExp(`^\\s*${name},$`, "gm")) ?? []).toHaveLength(2)
			}
		},
	)
})
