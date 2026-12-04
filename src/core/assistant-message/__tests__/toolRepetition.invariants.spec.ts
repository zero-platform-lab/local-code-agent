// npx vitest run core/assistant-message/__tests__/toolRepetition.invariants.spec.ts
//
// 繰り返しを数える箇所を固定する（FR-LOOP-10）。
//
// **この試験を書いた理由。** 以前は、ツールを実行する前に名前と引数だけで数えていた。結果を
// 見ないので、書き換えて試験を走らせ直す正しい作業でも止まった。今は、ツールが結果を置いた
// 後に 1 箇所（presentToolUse → recordToolRepetition）で、結果とファイルの状態を含めて数える。
// 実行の前に数える箇所や、結果を見ずに数える箇所が増えると、同じ誤りに戻る。

import * as path from "path"
import { promises as fs } from "fs"

/** `src` の根。この試験は `src/core/assistant-message/__tests__` にある。 */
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

describe("繰り返しを数える箇所", () => {
	it("recordToolRepetition を呼ぶのは presentToolUse の 1 箇所だけ", async () => {
		expect(await countSites(/\bawait recordToolRepetition\(/g)).toEqual({
			"core/assistant-message/presentToolUse.ts": 1,
		})
	})

	it("判定器の record を呼ぶのは recordToolRepetition の 1 箇所だけ", async () => {
		expect(await countSites(/\btoolRepetitionDetector\.record\(/g)).toEqual({
			"core/assistant-message/recordToolRepetition.ts": 1,
		})
	})

	it("ファイルの状態を記録するのも recordToolRepetition の 1 箇所だけ", async () => {
		expect(await countSites(/\btoolRepetitionDetector\.noteFileState\(/g)).toEqual({
			"core/assistant-message/recordToolRepetition.ts": 1,
		})
	})
})
