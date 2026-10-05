// npx vitest run core/auto-approval/__tests__/denyReason.spec.ts

vi.mock("../../../i18n", () => ({
	t: (key: string, options?: Record<string, string>) => (options ? `${key} ${JSON.stringify(options)}` : key),
}))

import { readFileSync } from "fs"
import path from "path"

import { describeAutoDenyForModel, describeAutoDenyForUser, type AutoDenyReason } from "../denyReason"

const reasons: AutoDenyReason[] = [
	{ kind: "deniedCommand", command: "rm -rf build", prefix: "rm -rf" },
	{ kind: "outsideWorkspace", operation: "read" },
	{ kind: "outsideWorkspace", operation: "write" },
	{ kind: "protected" },
	{ kind: "unknownTool" },
]

describe("describeAutoDenyForModel", () => {
	it.each(reasons)("$kind：利用者ではなく設定による自動の拒否だと伝える", (reason) => {
		expect(describeAutoDenyForModel(reason)).toContain(
			"denied automatically by the user's auto-approval settings, not by the user",
		)
	})

	it("拒否の一覧に当たったコマンドは、当たった部分と項目を示し、回り道をしないよう伝える", () => {
		const text = describeAutoDenyForModel(reasons[0])

		expect(text).toContain('"rm -rf build" matches "rm -rf"')
		expect(text).toContain("do not work around the list with another command that has the same effect")
	})

	it("ワークスペースの外は、読みと書きを言い分ける", () => {
		expect(describeAutoDenyForModel(reasons[1])).toContain("Reading files outside the workspace")
		expect(describeAutoDenyForModel(reasons[2])).toContain("Writing files outside the workspace")
	})

	it("保護対象と、解釈できないツールにも理由を付ける", () => {
		expect(describeAutoDenyForModel(reasons[3])).toContain("protected files")
		expect(describeAutoDenyForModel(reasons[4])).toContain("could not be interpreted")
	})
})

describe("describeAutoDenyForUser", () => {
	it.each([
		[reasons[0], 'common:autoDeny.deniedCommand {"command":"rm -rf build","prefix":"rm -rf"}'],
		[reasons[1], "common:autoDeny.outsideWorkspace.read"],
		[reasons[2], "common:autoDeny.outsideWorkspace.write"],
		[reasons[3], "common:autoDeny.protected"],
		[reasons[4], "common:autoDeny.unknownTool"],
	])("%o は、画面の言語の文言で出す", (reason, expected) => {
		expect(describeAutoDenyForUser(reason)).toBe(expected)
	})
})

// 試験では翻訳を読み込まない（キーがそのまま返る）。コードが使うキーが翻訳の JSON にあり、
// 差し込み口がそろっていることを、JSON を読んで確かめる（無いと画面にキーの名前が出る）。
describe("autoDeny の翻訳", () => {
	it.each(["ja", "en"])("%s に、コードが使うキーと差し込み口がある", (language) => {
		const common = JSON.parse(
			readFileSync(path.resolve(__dirname, `../../../i18n/locales/${language}/common.json`), "utf8"),
		) as { autoDeny: Record<string, unknown> & { outsideWorkspace: Record<string, string> } }
		const used = reasons.map((reason) =>
			describeAutoDenyForUser(reason).split(" ")[0].replace("common:autoDeny.", ""),
		)
		const lookup = (key: string) =>
			key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], common.autoDeny)

		for (const key of used) {
			expect(typeof lookup(key), `${language}: autoDeny.${key}`).toBe("string")
		}
		expect(common.autoDeny.deniedCommand).toContain("{{command}}")
		expect(common.autoDeny.deniedCommand).toContain("{{prefix}}")
	})
})
