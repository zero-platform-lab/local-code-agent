// npx vitest run services/glob/__tests__/list-files.parent-path.spec.ts
//
// ワークスペースの親のパスに、除外の対象と同じ名前（`tmp`・`out` など）があっても、
// ファイル一覧が空にならないこと。本物の ripgrep で確かめる（glob をどのパスに当てるかは
// ripgrep の解釈なので、spawn を模すと確かめられない）。
//
// 以前は rg に絶対パスを渡していたため、`!**/tmp/**` が `/tmp/proj/a.txt` にも当たり、
// `/tmp` の下のワークスペースではすべてのファイルが除外されていた。

import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"

// VS Code 同梱の rg の代わりに、devDependency の @vscode/ripgrep-universal を使わせる。
vi.mock("vscode", () => ({
	env: { appRoot: path.resolve(__dirname, "../../..") },
}))

import { listFiles } from "../list-files"

describe("listFiles: 親のパスに除外の対象と同じ名前があるワークスペース", () => {
	let root: string
	let workspace: string

	beforeAll(async () => {
		// 親に `out` と `tmp` を置く（os.tmpdir() 自体も多くの環境で /tmp）。
		root = await fs.mkdtemp(path.join(os.tmpdir(), "list-files-"))
		workspace = path.join(root, "out", "tmp", "proj")
		const files = ["a.txt", "src/b.ts", "tmp/c.txt", "src/out/d.js", ".hidden/e.txt", ".env"]
		for (const file of files) {
			await fs.mkdir(path.dirname(path.join(workspace, file)), { recursive: true })
			await fs.writeFile(path.join(workspace, file), "x")
		}
	})

	afterAll(async () => {
		await fs.rm(root, { recursive: true, force: true })
	})

	const relative = (files: string[]) =>
		files
			.filter((file) => !file.endsWith("/"))
			.map((file) => path.relative(workspace, file).split(path.sep).join("/"))
			.sort()

	it("再帰: ワークスペースの中の tmp・out・隠しディレクトリだけを除く", async () => {
		const [files] = await listFiles(workspace, true, 100)

		expect(relative(files)).toEqual([".env", "a.txt", "src/b.ts"])
	})

	it("非再帰: 直下のファイルを返す", async () => {
		const [files] = await listFiles(workspace, false, 100)

		expect(relative(files)).toEqual([".env", "a.txt"])
	})
})
