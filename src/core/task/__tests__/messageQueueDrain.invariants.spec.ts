// npx vitest run core/task/__tests__/messageQueueDrain.invariants.spec.ts
//
// 作業中の入力（待ち行列）を取り出す箇所を固定する。
//
// **この試験を書いた理由。** 以前は 3 つの経路が入力を取り出していた: 確認の最中
// （drainQueuedMessageForAsk）、ファイルの編集の後と要約の後（processQueuedMessages）。
// 編集の後の経路は、確認が出ていないのに入力を応答の欄へ置き、次の確認がそれを空にするので、
// 入力はモデルに届かないまま消えていた。承認の確認の経路は、入力を承認として使い、道具の
// 結果の先頭に混ぜていた（gpt-oss はこれを指示と読まないことがあった）。
//
// 今は 2 箇所だけである。
//   - takeUserInterjections.ts: 要求の境目ごとに全部取り出し、利用者の発言として渡す
//   - drainQueuedMessageForAsk.ts: 利用者の言葉を待つ確認（質問・完了など）に答える
//     （承認の確認では呼ばない。runAskFlow.ts の APPROVAL_ASKS）
//
// 箇所を足すなら、上の 2 つの理由（応答の欄に置いた入力が消える、入力が承認を兼ねる）に
// 当たらないことを確かめてから、下の一覧へ足す。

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

describe("待ち行列を取り出す箇所", () => {
	it("dequeueMessage を呼ぶのは 2 箇所だけ", async () => {
		// 呼び出し（`.dequeueMessage(`）だけを数える。型の宣言（`dequeueMessage(): …`）は数えない。
		expect(await countSites(/\.dequeueMessage\(/g)).toEqual({
			"core/task/drainQueuedMessageForAsk.ts": 1,
			// for 文の初期化と更新で 2 回書いている。
			"core/task/takeUserInterjections.ts": 2,
		})
	})

	it("drainQueuedMessageForAsk を呼ぶのは確認の流れの 2 箇所だけ", async () => {
		expect(await countSites(/\bdrainQueuedMessageForAsk\(host\)/g)).toEqual({
			"core/task/awaitAskResponseAndFinalize.ts": 1,
			"core/task/runAskFlow.ts": 1,
		})
	})

	it("takeUserInterjections を呼ぶのは要求の境目（runRecursiveClineLoop）だけ", async () => {
		expect(await countSites(/\bawait takeUserInterjections\(/g)).toEqual({
			"core/task/runRecursiveClineLoop.ts": 1,
		})
	})
})
