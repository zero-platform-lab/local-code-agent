import * as vscode from "vscode"

import { AgentEventName, type ClineMessage } from "@openai-agent/types"

import { waitFor } from "./utils"

/**
 * ループの観察用（手で回す）。`LOOP_PROBE=1` と `OPENAI_BASE_URL` を指定したときだけ走る。
 *
 * 自動操縦（autopilot）で、数手かかる修正をさせる。autopilot は繰り返しの判定で
 * 止まらないので、同じ操作の繰り返しがそのまま記録に出る。合否は付けず、
 * 要求の回数と道具の並びを書き出すだけ。要求の中身は中継側で保存する。
 *
 *   LOOP_PROBE=1 LOOP_PROBE_RUNS=3 LOOP_PROBE_EFFORT=medium \
 *   OPENAI_BASE_URL=http://127.0.0.1:11500/v1 OPENAI_MODEL_ID=gpt-oss:20b \
 *     pnpm --filter @openai-agent/vscode-e2e test:live --file loop-probe.test.js
 */
suite("Loop probe", function () {
	this.timeout(4 * 60 * 60 * 1_000)

	const easyFiles: Record<string, string> = {
		"src/stats.js": [
			"function mean(xs) {",
			"  let sum = 0",
			"  for (let i = 0; i <= xs.length; i++) sum += xs[i]",
			"  return sum / xs.length",
			"}",
			"",
			"function median(xs) {",
			"  const mid = Math.floor(xs.length / 2)",
			"  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2",
			"}",
			"",
			"module.exports = { mean, median }",
			"",
		].join("\n"),
		"test/stats.test.js": [
			'const assert = require("node:assert")',
			'const { mean, median } = require("../src/stats")',
			"",
			"assert.strictEqual(mean([1, 2, 3, 4]), 2.5)",
			"assert.strictEqual(median([3, 1, 2]), 2)",
			"assert.strictEqual(median([4, 1, 3, 2]), 2.5)",
			'console.log("ok")',
			"",
		].join("\n"),
	}

	const easyPrompt =
		"`node test/stats.test.js` fails. Find the cause, fix src/stats.js, run `node test/stats.test.js` to confirm it prints ok, then report with attempt_completion."

	// 数ファイルにまたがる改名と試験の追加。手数が増えるぶん、繰り返しが出やすい。
	const hardFiles: Record<string, string> = {
		"src/format.js": [
			"function formatDate(d) {",
			"  const pad = (n) => String(n).padStart(2, '0')",
			"  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`",
			"}",
			"",
			"module.exports = { formatDate }",
			"",
		].join("\n"),
		"src/report.js": [
			'const { formatDate } = require("./format")',
			"",
			"function header(title, when) {",
			"  return `${title} (${formatDate(when)})`",
			"}",
			"",
			"module.exports = { header }",
			"",
		].join("\n"),
		"src/invoice.js": [
			'const { formatDate } = require("./format")',
			"",
			"function invoiceLine(item) {",
			"  return `${formatDate(item.date)}\\t${item.name}\\t${item.price}`",
			"}",
			"",
			"module.exports = { invoiceLine }",
			"",
		].join("\n"),
		"src/calendar.js": [
			'const format = require("./format")',
			"",
			"function days(start, n) {",
			"  const out = []",
			"  for (let i = 0; i < n; i++) {",
			"    const d = new Date(start)",
			"    d.setDate(d.getDate() + i)",
			"    out.push(format.formatDate(d))",
			"  }",
			"  return out",
			"}",
			"",
			"module.exports = { days }",
			"",
		].join("\n"),
		"test/report.test.js": [
			'const assert = require("node:assert")',
			'const { header } = require("../src/report")',
			'assert.strictEqual(header("Sales", new Date(2024, 0, 5)), "Sales (2024-01-05)")',
			"",
		].join("\n"),
		"test/run.js": [
			'const fs = require("node:fs")',
			'const path = require("node:path")',
			'for (const f of fs.readdirSync(__dirname).filter((f) => f.endsWith(".test.js"))) require(path.join(__dirname, f))',
			'console.log("all tests passed")',
			"",
		].join("\n"),
	}

	const hardPrompt =
		"Rename formatDate to formatIsoDate everywhere in src/, and make it return YYYY-MM-DD (dashes). " +
		"Add test/format.test.js with at least two cases for formatIsoDate. " +
		"Then run `node test/run.js` and make sure it prints all tests passed, then report with attempt_completion."

	const hard = process.env.LOOP_PROBE_SCENARIO === "hard"
	const files = hard ? hardFiles : easyFiles
	const prompt = hard ? hardPrompt : easyPrompt

	test("records tool sequences under autopilot", async function () {
		if (!process.env.LOOP_PROBE || !process.env.OPENAI_BASE_URL) {
			this.skip()
			return
		}

		const workspace = vscode.workspace.workspaceFolders?.[0]
		if (!workspace) throw new Error("ワークスペースが無い")

		const runs = Number(process.env.LOOP_PROBE_RUNS ?? "3")
		const maxRequests = Number(process.env.LOOP_PROBE_MAX_REQUESTS ?? "25")
		const effort = process.env.LOOP_PROBE_EFFORT

		for (let run = 1; run <= runs; run++) {
			for (const [name, text] of Object.entries(files)) {
				await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(workspace.uri, name), Buffer.from(text))
			}

			const byTs = new Map<number, ClineMessage>()
			const listener = ({ message }: { message: ClineMessage }) => byTs.set(message.ts, message)
			globalThis.api.on(AgentEventName.Message, listener)

			const started = Date.now()
			await globalThis.api.startNewTask({
				configuration: {
					mode: "code",
					autonomyMode: "autopilot",
					autoApprovalEnabled: true,
					alwaysAllowReadOnly: true,
					alwaysAllowWrite: true,
					alwaysAllowExecute: true,
					allowedCommands: ["*"],
					// 設定画面で reasoning effort を有効にしたときと同じ値（OpenAICompatible.tsx）。
					...(effort
						? {
								enableReasoningEffort: true,
								reasoningEffort: effort as "medium",
								openAiCustomModelInfo: {
									maxTokens: -1,
									contextWindow: 128_000,
									supportsImages: true,
									supportsPromptCache: false,
									supportsReasoningEffort: ["none", "minimal", "low", "medium", "high", "xhigh"],
								},
							}
						: {}),
				},
				text: prompt,
			})

			const messages = () => [...byTs.values()].sort((a, b) => a.ts - b.ts)
			const requests = () => messages().filter((m) => m.say === "api_req_started").length
			const completed = () => messages().some((m) => m.say === "completion_result" && !m.partial)
			// 進んでいない繰り返しの知らせ（FR-LOOP-10）。段階ごとに数え、止める段階が出たら作業は終わっている。
			const repetition = (level: string) =>
				messages().filter((m) => m.say === "tool_repetition" && (m.text ?? "").includes(`"level":"${level}"`))
					.length
			const stopped = () => repetition("stop") > 0

			// 作業中の入力（LOOP_PROBE_INPUT_AT 回目の要求が始まったら、入力欄から送るのと同じ経路で送る）。
			// 目印がモデルに届くまでに何回要求が進んだかは、中継の記録で数える。
			// LOOP_PROBE_INPUT_ON=retry なら、応答が空で送り直す表示（api_req_retry_delayed）が出た時に送る。
			const inputAt = Number(process.env.LOOP_PROBE_INPUT_AT ?? "0")
			const onRetry = process.env.LOOP_PROBE_INPUT_ON === "retry"
			const retrying = () => messages().some((m) => m.say === "api_req_retry_delayed")
			if (inputAt > 0 || onRetry) {
				await waitFor(() => (onRetry ? retrying() : requests() >= inputAt) || completed(), {
					timeout: 20 * 60_000,
					interval: 200,
				}).catch(() => undefined)
				await globalThis.api.sendMessage(
					`PROBE-INPUT-${run}: also add the comment // PROBE-INPUT at the top of src/format.js`,
				)
				console.log(`[loop-probe] run=${run} input sent at request=${requests()}`)
			}

			const outcome = await waitFor(() => completed() || stopped() || requests() >= maxRequests, {
				timeout: 40 * 60_000,
				interval: 2_000,
			}).then(
				() => (completed() ? "completed" : stopped() ? "repetition-stop" : "request-cap"),
				() => "timeout",
			)

			await globalThis.api.cancelCurrentTask().catch(() => undefined)
			globalThis.api.off(AgentEventName.Message, listener)

			const tools = messages()
				.filter((m) => (m.say === "tool" || m.ask === "tool" || m.ask === "command") && !m.partial)
				.map((m) => {
					if (m.ask === "command") return `cmd:${(m.text ?? "").slice(0, 40)}`
					try {
						const t = JSON.parse(m.text ?? "{}") as { tool?: string; path?: string }
						return `${t.tool}:${t.path ?? ""}`
					} catch {
						return "tool:?"
					}
				})
			const errors = messages().filter((m) => m.say === "error" || m.say === "api_req_retry_delayed").length
			const read = (name: string) =>
				vscode.workspace.fs.readFile(vscode.Uri.joinPath(workspace.uri, name)).then(
					(b) => Buffer.from(b).toString("utf8"),
					() => "",
				)
			let fixed: boolean
			// 作業中の入力（PROBE-INPUT）に従ったか。入力を送らない回は "-"。
			const obeyed = inputAt > 0 || onRetry ? String((await read("src/format.js")).includes("PROBE-INPUT")) : "-"
			if (hard) {
				const sources = await Promise.all(
					["src/format.js", "src/report.js", "src/invoice.js", "src/calendar.js"].map(read),
				)
				fixed =
					sources.every((s) => !/formatDate\b/.test(s)) &&
					sources.every((s) => s.includes("formatIsoDate")) &&
					(await read("test/format.test.js")).length > 0
				// 前の回の成果物を残さない。
				await vscode.workspace.fs
					.delete(vscode.Uri.joinPath(workspace.uri, "test/format.test.js"))
					.then(undefined, () => undefined)
			} else {
				const content = await read("src/stats.js")
				fixed = !content.includes("i <= xs.length") && content.includes("sort")
			}

			console.log(
				`[loop-probe] run=${run} effort=${effort ?? "off"} outcome=${outcome} requests=${requests()} ` +
					`seconds=${Math.round((Date.now() - started) / 1000)} errors=${errors} fixed=${fixed} obeyed=${obeyed} ` +
					`nudge=${repetition("nudge")} replan=${repetition("replan")} stop=${repetition("stop")}`,
			)
			console.log(`[loop-probe] run=${run} tools=${JSON.stringify(tools)}`)

			// 画面に出たメッセージを残す（同じ応答が 2 回出ていないかを後で数える）。
			if (process.env.LOOP_PROBE_DUMP) {
				const dir = vscode.Uri.file(process.env.LOOP_PROBE_DUMP)
				await vscode.workspace.fs.createDirectory(dir)
				await vscode.workspace.fs.writeFile(
					vscode.Uri.joinPath(dir, `run-${run}.json`),
					Buffer.from(JSON.stringify(messages(), null, 1)),
				)
			}
		}
	})
})
