// npx vitest run api/providers/__tests__/gptOssReasoning.spec.ts
//
// gpt-oss を OpenAI 互換サーバ（vLLM / Ollama）で動かすときの送り方を固定する。
//
//   1. 平文の思考は、assistant メッセージの `reasoning`（受け取った名前）で返す。範囲は
//      最後の user メッセージより後だけ（Codex CLI v0.50 の chat_completions.rs と同じ）。
//   2. ツールの結果の直後の user の文字だけのメッセージ（environment_details）は、
//      tool メッセージへ合流させる（Roo Code の mergeToolResultText と同じ）。
//      そうしないと「最後の user」が毎回ずれて、1 の思考が全部捨てられる。
//   3. gpt-oss には reasoning_effort の low / medium / high 以外を送らない。
//   4. Responses API には平文の思考を送らない（暗号化 reasoning だけを受ける）。
//
// 1・3・4 は、送信 body を実 HTTP で受けて確かめる（allowNetConnect は 127.0.0.1 のみ）。

import http from "node:http"
import type { AddressInfo } from "node:net"
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import nock from "nock"

vi.mock("vscode", () => ({
	workspace: { getConfiguration: () => ({ get: () => undefined }) },
}))

import type { AgentMessage } from "@openai-agent/types"

import { OpenAiHandler } from "../openai"
import { allowNetConnect } from "../../../vitest.setup"

type ChatMessage = Record<string, unknown> & { role: string; content?: unknown; tool_calls?: Array<{ id: string }> }

const convert = (messages: AgentMessage[], modelId = "gpt-oss-120b"): ChatMessage[] => {
	const handler = new OpenAiHandler({
		openAiBaseUrl: "http://127.0.0.1:1/v1",
		openAiApiKey: "k",
		openAiModelId: modelId,
	}) as unknown as { agentMessagesToChatCompletion: (m: AgentMessage[]) => ChatMessage[] }
	return handler.agentMessagesToChatCompletion(messages)
}

const thought = (text: string): AgentMessage => ({
	type: "reasoning",
	summary: [],
	content: [{ type: "reasoning_text", text }],
})

const call = (id: string, name = "read_file"): AgentMessage => ({
	type: "function_call",
	call_id: id,
	name,
	arguments: "{}",
})

const output = (id: string, text = "body"): AgentMessage => ({
	type: "function_call_output",
	call_id: id,
	output: text,
})

const user = (content: AgentMessage extends never ? never : string): AgentMessage => ({
	type: "message",
	role: "user",
	content,
})

describe("Chat Completions: 思考の返し方（gpt-oss）", () => {
	it("ツール呼び出しが続く間の思考を、それぞれの assistant メッセージの reasoning で返す", () => {
		const msgs = convert([
			user("task"),
			thought("look at a"),
			call("c1"),
			output("c1"),
			user("<environment_details>1</environment_details>"),
			thought("now b"),
			call("c2", "list_files"),
			output("c2"),
			user("<environment_details>2</environment_details>"),
		])

		expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant", "tool"])
		expect(msgs[1].reasoning).toBe("look at a")
		expect(msgs[3].reasoning).toBe("now b")
		// 思考を本文に混ぜない。
		expect(msgs[1].content).toBe("")
		// environment_details は tool メッセージの後ろにつながる（区切りは空行）。
		expect(msgs[2].content).toBe("body\n\n<environment_details>1</environment_details>")
		expect(msgs[4].content).toBe("body\n\n<environment_details>2</environment_details>")
	})

	it("新しい user の発言より前の思考は返さない（final の後の思考は捨てる）", () => {
		const msgs = convert([
			user("first task"),
			thought("old thinking"),
			{ type: "message", role: "assistant", content: "done" },
			user("second task"),
			thought("new thinking"),
			call("c1"),
			output("c1"),
		])

		const assistants = msgs.filter((m) => m.role === "assistant")
		expect(assistants).toHaveLength(2)
		expect("reasoning" in assistants[0]).toBe(false)
		expect(assistants[1].reasoning).toBe("new thinking")
	})

	it("ツールの結果の後に利用者の新しい発言が来たら、それは独立させ、思考は 1 件も返さない", () => {
		const msgs = convert([user("task"), thought("t"), call("c1"), output("c1"), user("<env/>"), user("next")])
		// 合流させるのはツールの結果のすぐ後ろの 1 件（environment_details）だけ。
		expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"])
		expect(msgs[2].content).toBe("body\n\n<env/>")
		expect(msgs[3].content).toBe("next")
		expect(msgs.some((m) => "reasoning" in m)).toBe(false)
	})

	it("本文とツール呼び出しが同じターンなら、思考はその 1 件の assistant メッセージに付く", () => {
		const msgs = convert([
			user("task"),
			thought("plan"),
			{ type: "message", role: "assistant", content: "Reading the file." },
			call("c1"),
			output("c1"),
		])

		const assistants = msgs.filter((m) => m.role === "assistant")
		expect(assistants).toHaveLength(1)
		expect(assistants[0]).toMatchObject({ content: "Reading the file.", reasoning: "plan" })
		expect(assistants[0].tool_calls?.map((t) => t.id)).toEqual(["c1"])
	})

	it("1 つのターンの思考が複数片なら、区切りを入れずにつなぐ（Codex と同じ）", () => {
		const msgs = convert([
			user("task"),
			{
				type: "reasoning",
				content: [
					{ type: "reasoning_text", text: "a" },
					{ type: "reasoning_text", text: "b" },
				],
			},
			thought("c"),
			call("c1"),
			output("c1"),
		])
		expect(msgs[1].reasoning).toBe("abc")
	})

	it("直後に assistant が来ない思考（次が user）は、後ろの応答に持ち越さない", () => {
		const msgs = convert([user("task"), thought("orphan"), user("again"), call("c1"), output("c1")])
		expect(msgs.some((m) => "reasoning" in m)).toBe(false)
	})

	it("暗号化 reasoning（GPT-5 系）は Chat Completions には載せない", () => {
		const msgs = convert([
			user("task"),
			{ type: "reasoning", encrypted_content: "BLOB" },
			{ type: "message", role: "assistant", content: "answer" },
		])
		expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"])
		expect("reasoning" in msgs[1]).toBe(false)
	})

	it("ツールの結果の直後でも、画像を含む user メッセージは合流させない", () => {
		const msgs = convert([
			user("task"),
			call("c1"),
			output("c1"),
			{
				type: "message",
				role: "user",
				content: [
					{ type: "input_text", text: "see" },
					{ type: "input_image", image_url: "data:image/png;base64,AAA" },
				],
			},
		])
		expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"])
		expect(msgs[2].content).toBe("body")
	})

	it("文字のパートが複数なら改行でつなぎ、空のパートは飛ばす", () => {
		const msgs = convert([
			user("task"),
			call("c1"),
			output("c1"),
			{
				type: "message",
				role: "user",
				content: [
					{ type: "input_text", text: "feedback" },
					{ type: "input_text", text: "" },
					{ type: "output_text", text: "<environment_details>" },
				],
			},
		])
		expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool"])
		expect(msgs[2].content).toBe("body\n\nfeedback\n<environment_details>")
	})

	it("文字が空だけなら、tool メッセージは変えずに user メッセージも作らない", () => {
		const msgs = convert([user("task"), call("c1"), output("c1"), user("")])
		expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool"])
		expect(msgs[2].content).toBe("body")
	})

	it("直前が tool でなければ、user メッセージはそのまま独立させる", () => {
		const msgs = convert([user("one"), { type: "message", role: "assistant", content: "ok" }, user("two")])
		expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"])
	})
})

// ---- 実 HTTP で送信 body を見る ----

interface Captured {
	body: Record<string, any>
}

async function startServer(
	reply: (body: Record<string, any>) => { sse?: string[]; json?: unknown },
): Promise<{ url: string; requests: Captured[]; close: () => Promise<void> }> {
	const requests: Captured[] = []
	const server = http.createServer((req, res) => {
		let raw = ""
		req.on("data", (chunk) => (raw += chunk.toString("utf8")))
		req.on("end", () => {
			const body = raw ? JSON.parse(raw) : {}
			requests.push({ body })
			const r = reply(body)
			if (r.json !== undefined) {
				res.writeHead(200, { "content-type": "application/json" })
				res.end(JSON.stringify(r.json))
				return
			}
			res.writeHead(200, { "content-type": "text/event-stream" })
			for (const chunk of r.sse ?? []) res.write(`data: ${chunk}\n\n`)
			res.write("data: [DONE]\n\n")
			res.end()
		})
	})
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
		requests,
		close: () => new Promise((r, j) => server.close((e) => (e ? j(e) : r()))),
	}
}

async function drain(stream: AsyncIterable<any>): Promise<any[]> {
	const out: any[] = []
	for await (const c of stream) out.push(c)
	return out
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
	JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })

const tools: any = { tools: [{ type: "function", function: { name: "read_file", parameters: {} } }] }

const history: AgentMessage[] = [user("task"), thought("prior"), call("c1"), output("c1"), user("<env/>")]

describe("送信 body（実 HTTP）", () => {
	beforeEach(() => allowNetConnect("127.0.0.1"))
	afterEach(() => nock.disableNetConnect())

	it.each([
		["reasoning_content", "reasoning_content"],
		["reasoning", "reasoning"],
	])("サーバが思考を %s で送ってきたら、返すときも同じ名前を使う", async (received, expected) => {
		const server = await startServer(() => ({
			sse: [chunk({ [received]: "thinking" }), chunk({ content: "ok" }, "stop")],
		}))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "gpt-oss",
			})
			const first = await drain(handler.createMessage("sys", [user("hi")]))
			expect(first.filter((c) => c.type === "reasoning").map((c) => c.text)).toEqual(["thinking"])

			await drain(handler.createMessage("sys", history))
			const assistant = server.requests[1].body.messages.find((m: any) => m.role === "assistant")
			expect(assistant[expected]).toBe("prior")
			const other = expected === "reasoning" ? "reasoning_content" : "reasoning"
			expect(other in assistant).toBe(false)
		} finally {
			await server.close()
		}
	})

	it("まだ思考を受け取っていなければ、reasoning の名前で返す（OpenAI の文書の名前）", async () => {
		const server = await startServer(() => ({ sse: [chunk({ content: "ok" }, "stop")] }))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "gpt-oss",
			})
			await drain(handler.createMessage("sys", history))
			const assistant = server.requests[0].body.messages.find((m: any) => m.role === "assistant")
			expect(assistant.reasoning).toBe("prior")
		} finally {
			await server.close()
		}
	})

	it("非ストリーミングの応答から思考を受け取っても、送り返しは reasoning の名前のまま", async () => {
		const server = await startServer(() => ({
			json: {
				choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 1, completion_tokens: 1 },
			},
		}))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "gpt-oss",
				openAiStreamingEnabled: false,
			})
			await drain(handler.createMessage("sys", history))
			const assistant = server.requests[0].body.messages.find((m: any) => m.role === "assistant")
			expect(assistant.reasoning).toBe("prior")
		} finally {
			await server.close()
		}
	})

	it.each([
		["none", "low"],
		["minimal", "low"],
		["low", "low"],
		["medium", "medium"],
		["high", "high"],
		["xhigh", "high"],
	] as const)("gpt-oss には、ツールがあっても none に切り替えず、%s を %s として送る", async (setting, expected) => {
		const server = await startServer(() => ({ sse: [chunk({ content: "ok" }, "stop")] }))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "openai/gpt-oss-120b",
				enableReasoningEffort: true,
				openAiCustomModelInfo: {
					contextWindow: 128_000,
					maxTokens: 16_000,
					supportsPromptCache: false,
					reasoningEffort: setting,
				},
			})
			await drain(handler.createMessage("sys", [user("hi")], tools))
			expect(server.requests[0].body.reasoning_effort).toBe(expected)
		} finally {
			await server.close()
		}
	})

	it("gpt-oss 以外は従来どおり、ツールがあれば none を送る（GPT-5.x の回避策）", async () => {
		const server = await startServer(() => ({ sse: [chunk({ content: "ok" }, "stop")] }))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "gpt-5.6",
				enableReasoningEffort: true,
				openAiCustomModelInfo: {
					contextWindow: 128_000,
					maxTokens: 16_000,
					supportsPromptCache: false,
					reasoningEffort: "high",
				},
			})
			await drain(handler.createMessage("sys", [user("hi")], tools))
			expect(server.requests[0].body.reasoning_effort).toBe("none")
		} finally {
			await server.close()
		}
	})

	// 推奨値（OpenAI のモデルカード）: temperature 1.0・top_p 1.0・reasoning effort medium。
	// サーバの既定は配信元ごとに違うので、設定が無くても推奨値を送る。
	it.each([
		["ストリーミング", true],
		["非ストリーミング", false],
	])("設定が無ければ、gpt-oss には推奨値を送る（%s）", async (_label, streaming) => {
		const server = await startServer(() =>
			streaming
				? { sse: [chunk({ content: "ok" }, "stop")] }
				: {
						json: {
							choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
							usage: { prompt_tokens: 1, completion_tokens: 1 },
						},
					},
		)
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "gpt-oss:20b",
				openAiStreamingEnabled: streaming,
			})
			await drain(handler.createMessage("sys", [user("hi")], tools))
			const body = server.requests[0].body
			expect([body.temperature, body.top_p, body.reasoning_effort]).toEqual([1, 1, "medium"])
		} finally {
			await server.close()
		}
	})

	it("利用者の設定（温度・推論の深さ）があれば、そちらを送る。top_p は推奨値のまま", async () => {
		const server = await startServer(() => ({ sse: [chunk({ content: "ok" }, "stop")] }))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "GPT-OSS-120B",
				modelTemperature: 0.3,
				openAiCustomModelInfo: {
					contextWindow: 65_536,
					supportsPromptCache: false,
					reasoningEffort: "high",
				},
			})
			await drain(handler.createMessage("sys", [user("hi")], tools))
			const body = server.requests[0].body
			expect([body.temperature, body.top_p, body.reasoning_effort]).toEqual([0.3, 1, "high"])
		} finally {
			await server.close()
		}
	})

	it("推論の深さを切ってあれば、gpt-oss にも reasoning_effort を送らない。温度と top_p は送る", async () => {
		const server = await startServer(() => ({ sse: [chunk({ content: "ok" }, "stop")] }))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "gpt-oss:20b",
				enableReasoningEffort: false,
			})
			await drain(handler.createMessage("sys", [user("hi")], tools))
			const body = server.requests[0].body
			expect("reasoning_effort" in body).toBe(false)
			expect([body.temperature, body.top_p]).toEqual([1, 1])
		} finally {
			await server.close()
		}
	})

	it("gpt-oss 以外には、設定が無ければ温度も top_p も推論の深さも送らない（サーバ既定）", async () => {
		const server = await startServer(() => ({ sse: [chunk({ content: "ok" }, "stop")] }))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "qwen3-coder",
			})
			await drain(handler.createMessage("sys", [user("hi")], tools))
			const body = server.requests[0].body
			expect(["temperature", "top_p", "reasoning_effort"].filter((k) => k in body)).toEqual([])
		} finally {
			await server.close()
		}
	})

	it("Responses API でも、gpt-oss には推奨値を送る", async () => {
		const server = await startServer(() => ({
			json: { output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] },
		}))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "openai/gpt-oss-120b",
				openAiUseResponsesApi: true,
				openAiStreamingEnabled: false,
			})
			await drain(handler.createMessage("sys", [user("hi")]))
			const body = server.requests[0].body
			expect([body.temperature, body.top_p, body.reasoning]).toEqual([1, 1, { effort: "medium" }])
		} finally {
			await server.close()
		}
	})

	it("Responses API には平文の思考を送らず、暗号化 reasoning からも平文を外す", async () => {
		const server = await startServer(() => ({
			json: { output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] },
		}))
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: server.url,
				openAiApiKey: "k",
				openAiModelId: "gpt-5.6",
				openAiUseResponsesApi: true,
				openAiStreamingEnabled: false,
			})
			await drain(
				handler.createMessage("sys", [
					user("task"),
					thought("plain only"),
					{ type: "reasoning", encrypted_content: "ENC", content: [{ type: "reasoning_text", text: "x" }] },
					{ type: "message", role: "assistant", content: "answer" },
				]),
			)
			const input = server.requests[0].body.input as Array<Record<string, unknown>>
			const reasoning = input.filter((i) => i.type === "reasoning")
			expect(reasoning).toEqual([{ type: "reasoning", encrypted_content: "ENC" }])
			expect(input.map((i) => i.type)).toEqual(["message", "reasoning", "message"])
			// gpt-oss 以外には温度も top_p も足さない。
			expect(["temperature", "top_p"].filter((k) => k in server.requests[0].body)).toEqual([])
		} finally {
			await server.close()
		}
	})
})

describe("モデル情報の既定（gpt-oss）", () => {
	it("保存したモデル情報が無ければ、gpt-oss は文脈長 131,072・画像なし・推論の深さ medium", () => {
		const { info, reasoningEffort } = new OpenAiHandler({ openAiModelId: "gpt-oss-120b" }).getModel()
		expect([info.contextWindow, info.supportsImages, reasoningEffort]).toEqual([131_072, false, "medium"])
	})

	it("保存したモデル情報があれば、gpt-oss でもそちらを使う", () => {
		const { info } = new OpenAiHandler({
			openAiModelId: "gpt-oss-120b",
			openAiCustomModelInfo: { contextWindow: 65_536, supportsImages: true, supportsPromptCache: false },
		}).getModel()
		expect([info.contextWindow, info.supportsImages]).toEqual([65_536, true])
	})

	it("gpt-oss 以外は従来の既定（文脈長 128,000・画像あり・推論の深さなし）", () => {
		const { info, reasoningEffort } = new OpenAiHandler({ openAiModelId: "gpt-4o" }).getModel()
		expect([info.contextWindow, info.supportsImages, reasoningEffort]).toEqual([128_000, true, undefined])
	})
})
