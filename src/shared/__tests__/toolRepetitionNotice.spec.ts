// npx vitest run shared/__tests__/toolRepetitionNotice.spec.ts

import * as fs from "fs"
import * as path from "path"

import {
	ARG_EXCERPT_LENGTH,
	RESULT_EXCERPT_LENGTH,
	buildToolRepetitionNotice,
	describeCall,
	excerpt,
} from "../toolRepetitionNotice"

describe("excerpt", () => {
	it("上限ちょうどは切らず、1 字超えたら切って … を付ける", () => {
		expect(excerpt("abc", 3)).toBe("abc")
		expect(excerpt("abcd", 3)).toBe("abc…")
	})

	it("前後の空白を落としてから長さを見る", () => {
		expect(excerpt("  abc \n", 3)).toBe("abc")
	})
})

describe("describeCall", () => {
	it("名前と引数を 1 行にする", () => {
		expect(describeCall("search_files", { path: "src", regex: "foo" })).toBe("search_files(path: src, regex: foo)")
	})

	it("引数の改行や連続する空白は 1 つの空白にし、長い値は先頭だけにする", () => {
		const long = "y".repeat(ARG_EXCERPT_LENGTH + 5)
		expect(describeCall("write_to_file", { path: "a.js", content: `line1\n\n  line2` })).toBe(
			"write_to_file(path: a.js, content: line1 line2)",
		)
		expect(describeCall("write_to_file", { content: long })).toBe(
			`write_to_file(content: ${"y".repeat(ARG_EXCERPT_LENGTH)}…)`,
		)
	})

	it("params が空なら nativeArgs を使い、文字でない値は JSON にする", () => {
		expect(describeCall("read_file", {}, { files: [{ path: "a.js" }], limit: 3 })).toBe(
			'read_file(files: [{"path":"a.js"}], limit: 3)',
		)
	})

	it("params があれば nativeArgs は使わない", () => {
		expect(describeCall("read_file", { path: "a.js" }, { path: "b.js" })).toBe("read_file(path: a.js)")
	})

	it("引数が無ければ空の括弧にする。JSON にできない値は文字にする", () => {
		expect(describeCall("list_files", {})).toBe("list_files()")
		expect(describeCall("list_files", { path: undefined })).toBe("list_files(path: undefined)")
	})
})

describe("buildToolRepetitionNotice", () => {
	it("呼び出しの要約、結果の先頭、回数、範囲を載せる", () => {
		const result = "z".repeat(RESULT_EXCERPT_LENGTH + 1)
		expect(
			buildToolRepetitionNotice(
				{ name: "read_file", params: { path: "a.js" } },
				{ level: "stop", count: 20 },
				result,
				30,
			),
		).toEqual({
			tool: "read_file",
			level: "stop",
			count: 20,
			window: 30,
			call: "read_file(path: a.js)",
			result: `${"z".repeat(RESULT_EXCERPT_LENGTH)}…`,
		})
	})
})

// 拡張が渡す値の名前（call・result・count・window）と、文言の差し込み口を突き合わせる。
// 名前がずれると、利用者には原因の代わりに空の欄が出る。
describe("止めるときの文言の差し込み口", () => {
	const root = path.resolve(__dirname, "../../..")
	const read = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"))
	const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()
	const cause = ["call", "count", "result", "window"]

	for (const lang of ["ja", "en"]) {
		it(`${lang}: 拡張の確認と停止の文、画面の原因の文が、原因の 4 つをすべて差し込む`, () => {
			const tools = read(`src/i18n/locales/${lang}/tools.json`)
			const chat = read(`webview-ui/src/i18n/locales/${lang}/chat.json`)
			expect(placeholders(tools.toolRepetitionLimitReached)).toEqual(cause)
			expect(placeholders(tools.toolRepetitionStopped)).toEqual(cause)
			expect(placeholders(chat.toolRepetition.detail)).toEqual(cause)
		})
	}
})
