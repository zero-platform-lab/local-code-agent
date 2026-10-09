#!/usr/bin/env node
// コードが引く翻訳のキーと、差し込む値の名前を、翻訳ファイルと突き合わせる。
//
// **なぜ要るか。** キーが無いと、画面やログにキーの文字列（`errors.attempt_completion_tool_failed`
// など）がそのまま出る。差し込む値の名前が違うと、`{{exitCode}}` が空のまま出る。どちらも型検査も
// 試験も通る。実際に、拡張と画面で翻訳ファイルが分かれているのに片方にしかキーが無いもの、どちらにも
// 無いもの、名前空間の区切りを `.` と書いたもの、値の名前を取り違えたものが見つかった。
//
// 見るのは `t("名前空間:キー")` と `t("名前空間:キー", { 値 })` の形だけ。キーを変数で組み立てる
// 呼び出しは見ない（見えないので）。複数形（`_one` / `_other`）と、`defaultValue` を渡したものは
// キーが無くても表示されるので、後者は警告に留める。
//
// 使い方: node scripts/check-i18n-usage.mjs

import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

const TARGETS = [
	{ code: "src", locales: "src/i18n/locales" },
	{ code: "webview-ui/src", locales: "webview-ui/src/i18n/locales" },
]

/** 言語 → 名前空間 → 中身。 */
function loadLocales(dir) {
	const out = {}
	for (const lang of fs.readdirSync(dir)) {
		const langDir = path.join(dir, lang)
		if (!fs.statSync(langDir).isDirectory()) continue
		out[lang] = {}
		for (const file of fs.readdirSync(langDir)) {
			if (file.endsWith(".json")) {
				out[lang][file.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(langDir, file), "utf8"))
			}
		}
	}
	return out
}

function lookup(tree, key) {
	let current = tree
	for (const part of key.split(".")) {
		if (current === null || typeof current !== "object" || !(part in current)) return undefined
		current = current[part]
	}
	return current
}

function sourceFiles(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) {
			return ["__tests__", "node_modules", "locales", "__mocks__"].includes(entry.name) ? [] : sourceFiles(full)
		}
		return /\.(ts|tsx)$/.test(entry.name) && !/\.(spec|test)\.tsx?$/.test(entry.name) ? [full] : []
	})
}

/** `{` から対応する `}` までを返す（テンプレート文字列の `${…}` も数える）。 */
function balancedObject(source, start) {
	let depth = 0
	for (let i = start; i < source.length; i++) {
		if (source[i] === "{") depth++
		else if (source[i] === "}") {
			depth--
			if (depth === 0) return source.slice(start + 1, i)
		}
	}
	return ""
}

/** オブジェクトの最上位の名前（`a: …` と省略記法の `a`）。 */
function topLevelNames(body) {
	const names = new Set()
	let depth = 0
	let segment = ""
	const flush = () => {
		const match = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(segment)
		if (match && !segment.trim().startsWith("...")) names.add(match[1])
		segment = ""
	}
	for (const ch of body) {
		if ("{[(`".includes(ch)) depth++
		else if ("}])".includes(ch)) depth--
		if (ch === "," && depth === 0) flush()
		else segment += ch
	}
	flush()
	return names
}

const errors = []
const warnings = []
const CALL = /\bt\(\s*"([A-Za-z]+):([\w.]+)"\s*(,\s*\{)?/g

for (const target of TARGETS) {
	const locales = loadLocales(path.join(root, target.locales))
	const namespaces = new Set(Object.values(locales).flatMap((tree) => Object.keys(tree)))
	// 名前空間の区切りを `.` と書いた呼び出し（`t("chat.commandExecution.exitStatus")`）。i18next は
	// 既定の名前空間から引くので見つからず、キーの文字列がそのまま出る。
	const DOTTED = new RegExp(`\\bt\\(\\s*"(${[...namespaces].join("|")})\\.([\\w.]+)"`, "g")
	for (const file of sourceFiles(path.join(root, target.code))) {
		const source = fs.readFileSync(file, "utf8")
		for (const match of source.matchAll(DOTTED)) {
			const where = `${path.relative(root, file)}:${source.slice(0, match.index).split("\n").length}`
			errors.push(
				`${where} "${match[1]}.${match[2]}" は名前空間の区切りが「.」になっている（「${match[1]}:${match[2]}」と書く）`,
			)
		}
		for (const match of source.matchAll(CALL)) {
			const lineStart = source.lastIndexOf("\n", match.index) + 1
			if (/^\s*(\*|\/\/)/.test(source.slice(lineStart, match.index))) continue // コメントの中の例

			const [, ns, key, hasOptions] = match
			const options = hasOptions ? balancedObject(source, match.index + match[0].length - 1) : undefined
			const passed = options === undefined ? new Set() : topLevelNames(options)
			const where = `${path.relative(root, file)}:${source.slice(0, match.index).split("\n").length}`

			for (const [lang, namespaces] of Object.entries(locales)) {
				const tree = namespaces[ns] ?? {}
				const value = lookup(tree, key) ?? lookup(tree, `${key}_one`) ?? lookup(tree, `${key}_other`)
				if (value === undefined) {
					;(passed.has("defaultValue") ? warnings : errors).push(`${where} ${ns}:${key} が ${lang} に無い`)
					continue
				}
				if (typeof value !== "string") continue
				const wanted = [...value.matchAll(/\{\{\s*([\w$]+)/g)]
					.map((m) => m[1])
					.filter((name) => name !== "count")
				const missing = wanted.filter((name) => !passed.has(name))
				if (missing.length > 0) {
					errors.push(
						`${where} ${ns}:${key}（${lang}）は {{${missing.join("}}, {{")}}} を差し込むが、渡していない`,
					)
				}
			}
		}
	}
}

for (const line of warnings) console.warn(`警告: ${line}（既定の文言で出る）`)
if (errors.length > 0) {
	console.error(`翻訳のキーと値が食い違っている（${errors.length} 件）\n`)
	for (const line of errors) console.error(`  ${line}`)
	process.exit(1)
}
console.log("翻訳のキーと差し込む値 — 食い違いは無い")
