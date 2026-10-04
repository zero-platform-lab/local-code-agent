// npx vitest run services/ripgrep/__tests__/index.regexError.spec.ts
//
// 正規表現の誤りが、本物の ripgrep から「見つからない」ではなくエラーとして返ること。
// rg がどんな形で失敗を知らせるか（stderr に出し、終了コード 2）は、本物でないと分からない。

import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"

// VS Code 同梱の rg の代わりに、devDependency の @vscode/ripgrep-universal を使わせる。
vi.mock("vscode", () => ({
	env: { appRoot: path.resolve(__dirname, "../../..") },
}))

import { regexSearchFiles } from "../index"

describe("regexSearchFiles: 本物の ripgrep の失敗", () => {
	let dir: string

	beforeAll(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "rg-error-"))
		await fs.writeFile(path.join(dir, "a.txt"), "foo(bar)\n")
	})

	afterAll(async () => {
		await fs.rm(dir, { recursive: true, force: true })
	})

	it("閉じていない括弧は、正規表現の誤りとして投げる", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {})

		await expect(regexSearchFiles(dir, dir, "foo(")).rejects.toThrow(/regex parse error/)

		error.mockRestore()
	})

	it("正しい正規表現なら、見つかったものを返す（失敗の判定が広すぎないこと）", async () => {
		const result = await regexSearchFiles(dir, dir, "foo\\(")

		expect(result).toContain("Found 1 result")
		expect(result).toContain("foo(bar)")
	})
})
