// npx vitest run integrations/terminal/__tests__/commandShell.invariants.spec.ts
//
// コマンドを実行するシェルは `BaseTerminal.getCommandShell()` で決める。利用者の指定
// （`execaShellPath`）を見るのはこの関数だけである。
//
// 以前は実行だけが指定を見て、プロンプトの 3 か所は `getShell()` を直接見ていた。シェルを
// 変えると、モデルは元のシェルの書き方でコマンドを書き、指定したシェルで失敗した。直した
// 箇所の試験は通り、残った箇所の試験も（指定を知らないので）通る。そのため、`getShell()` を
// 直接呼ぶ箇所の一覧をここで固定する。足した人は、指定を見なくてよい理由を確かめてから足す。

import * as fs from "fs"
import * as path from "path"

const SRC = path.resolve(__dirname, "../../..")

/** `getShell()` を直接呼ぶ箇所。ファイル → 回数。 */
const ALLOWED: Record<string, number> = {
	// 指定を見たうえで、無ければ既定のシェルに戻す本体
	"integrations/terminal/BaseTerminal.ts": 1,
	// VS Code のターミナルで実行するときの `cd` の前置き。そのターミナルは VS Code の既定の
	// シェルで動き、指定は効かない
	"core/tools/ExecuteCommandTool.ts": 1,
}

function sourceFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) {
			return ["__tests__", "__mocks__", "node_modules", "dist"].includes(entry.name) ? [] : sourceFiles(full)
		}
		return entry.name.endsWith(".ts") && !/\.(spec|test)\.ts$/.test(entry.name) ? [full] : []
	})
}

/** コメントの行を除いた、`getShell()` の呼び出しの数（定義の `getShell(): string` は数えない）。 */
function countCalls(source: string): number {
	return source
		.split("\n")
		.filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
		.reduce((sum, line) => sum + (line.match(/\bgetShell\(\)(?!\s*:)/g)?.length ?? 0), 0)
}

describe("getShell() を直接呼ぶ箇所", () => {
	it("一覧のとおりで、ほかの箇所は BaseTerminal.getCommandShell() を使う", () => {
		const found: Record<string, number> = {}
		for (const file of sourceFiles(SRC)) {
			const count = countCalls(fs.readFileSync(file, "utf8"))
			if (count > 0) found[path.relative(SRC, file).split(path.sep).join("/")] = count
		}

		expect(found).toEqual(ALLOWED)
	})

	it("数え方: 定義とコメントは数えず、呼び出しは語の境界で数える", () => {
		expect(countCalls("export function getShell(): string {")).toBe(0)
		expect(countCalls("\t * `getShell()` を見ていた")).toBe(0)
		expect(countCalls("const a = getShell() + getShell()")).toBe(2)
		expect(countCalls("const a = myGetShell()")).toBe(0)
	})
})
