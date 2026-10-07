// npx vitest run src/i18n/__tests__/locales.encoding.spec.ts
//
// 翻訳ファイルに置換文字（U+FFFD）が入っていないことを確かめる。設定画面の「ターミナルシェル統合
// タイムアウト」の説明文が「前�����VS Code」と文字化けしたまま、リポジトリを移したときの最初の
// コミットから残っていた。壊れた文字は、どの試験も見ていなかった。

import { readdirSync, readFileSync, statSync } from "fs"
import path from "path"

const repo = path.resolve(__dirname, "../../../..")
const localeDirs = [path.join(repo, "webview-ui/src/i18n/locales"), path.join(repo, "src/i18n/locales")]

function jsonFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const full = path.join(dir, name)
		if (statSync(full).isDirectory()) {
			return jsonFiles(full)
		}
		return name.endsWith(".json") ? [full] : []
	})
}

const files = localeDirs.flatMap(jsonFiles)

describe("翻訳ファイルの文字", () => {
	it("拡張と画面の両方の翻訳ファイルを読んでいる", () => {
		for (const dir of localeDirs) {
			expect(files.some((file) => file.startsWith(dir))).toBe(true)
		}
	})

	it.each(files.map((file) => [path.relative(repo, file), file]))("%s に置換文字が無い", (_name, file) => {
		const lines = readFileSync(file, "utf8")
			.split("\n")
			.map((line, index) => ({ line, number: index + 1 }))
			.filter(({ line }) => line.includes("�"))

		expect(lines.map(({ number, line }) => `${number}: ${line.trim()}`)).toEqual([])
	})
})
