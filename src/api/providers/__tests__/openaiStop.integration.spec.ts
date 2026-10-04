// npx vitest run api/providers/__tests__/openaiStop.integration.spec.ts
//
// **統合テスト**（モックではなく実サーバ）。利用者が停止したとき、HTTP の接続まで
// 切れることを、サーバー側で接続が閉じたかどうかで確かめる。
//
// 拡張は停止で応答を待つのをやめるが、それだけでは接続が残り、サーバー（Ollama など）は
// 生成を続ける。SDK のモックでは「signal を渡したか」しか分からず、実際に接続が切れるかは
// 本物の fetch を通さないと分からない。

import http from "node:http"
import type { AddressInfo } from "node:net"
import { describe, it, expect, beforeEach, vi } from "vitest"

vi.mock("vscode", () => ({
	workspace: {
		getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
	},
}))

import { OpenAiHandler } from "../openai"
import { allowNetConnect } from "../../../vitest.setup"

type Reply = "chat-stream" | "chat-hang" | "responses-stream"

/**
 * リクエストを受けたら、接続が閉じるまで応答を続けるサーバー。`closed` は、
 * クライアントが接続を切ったときに解決する。
 */
async function startEndlessServer(reply: Reply) {
	let received!: () => void
	const requested = new Promise<void>((resolve) => (received = resolve))
	let closedResolve!: () => void
	const closed = new Promise<void>((resolve) => (closedResolve = resolve))
	const timers = new Set<ReturnType<typeof setInterval>>()
	const server = http.createServer((req, res) => {
		req.resume()
		res.on("close", () => closedResolve())
		received()
		if (reply === "chat-hang") return
		res.writeHead(200, { "content-type": "text/event-stream" })
		const chunk =
			reply === "chat-stream"
				? `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "a" } }] })}\n\n`
				: `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "a" })}\n\n`
		const timer = setInterval(() => res.write(chunk), 20)
		timers.add(timer)
		res.on("close", () => clearInterval(timer))
	})
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	return {
		port: (server.address() as AddressInfo).port,
		requested,
		closed,
		close: async () => {
			for (const t of timers) clearInterval(t)
			server.closeAllConnections()
			await new Promise<void>((resolve) => server.close(() => resolve()))
		},
	}
}

/** `ms` 以内に解決すれば true。 */
async function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)))
	try {
		return await Promise.race([p.then(() => true as const), timeout])
	} finally {
		clearTimeout(timer)
	}
}

const CASES: Array<{ name: string; reply: Reply; options: Record<string, unknown> }> = [
	{ name: "Chat Completions・ストリーミング", reply: "chat-stream", options: { openAiStreamingEnabled: true } },
	{ name: "Chat Completions・一括", reply: "chat-hang", options: { openAiStreamingEnabled: false } },
	{
		name: "o3 系・ストリーミング",
		reply: "chat-stream",
		options: { openAiModelId: "o3-mini", openAiStreamingEnabled: true },
	},
	{ name: "o3 系・一括", reply: "chat-hang", options: { openAiModelId: "o3-mini", openAiStreamingEnabled: false } },
	{
		name: "Responses API・ストリーミング",
		reply: "responses-stream",
		options: { openAiUseResponsesApi: true, openAiStreamingEnabled: true },
	},
	{
		name: "Responses API・一括",
		reply: "chat-hang",
		options: { openAiUseResponsesApi: true, openAiStreamingEnabled: false },
	},
]

describe("OpenAiHandler: 停止で HTTP の接続を切る", () => {
	beforeEach(() => {
		allowNetConnect("127.0.0.1")
	})

	it.each(CASES)(
		"$name",
		async ({ reply, options }) => {
			const server = await startEndlessServer(reply)
			try {
				const handler = new OpenAiHandler({
					openAiBaseUrl: `http://127.0.0.1:${server.port}/v1`,
					openAiApiKey: "k",
					openAiModelId: "m",
					...options,
				} as never)
				// 時間切れで接続が切れたのを、停止で切れたと取り違えないよう、時間切れを外す。
				;(handler as unknown as { requestTimeoutMs?: number }).requestTimeoutMs = undefined

				const stop = new AbortController()
				const stream = handler.createMessage(
					"sys",
					[{ type: "message", role: "user", content: "hi" }] as never,
					{
						taskId: "t",
						signal: stop.signal,
					},
				)
				// 拡張と同じく、最初のチャンクを待ちながら停止する。
				const iterator = stream[Symbol.asyncIterator]()
				const pending = iterator.next().catch(() => undefined)
				await server.requested

				// 停止の前は、接続が開いたままである（停止が無ければ切れないことの確認）。
				expect(await settlesWithin(server.closed, 300)).toBe(false)

				stop.abort()

				expect(await settlesWithin(server.closed, 3_000)).toBe(true)
				await pending
			} finally {
				await server.close()
			}
		},
		15_000,
	)

	it("送る前に停止していたら、リクエストを送らない", async () => {
		const server = await startEndlessServer("chat-stream")
		try {
			const handler = new OpenAiHandler({
				openAiBaseUrl: `http://127.0.0.1:${server.port}/v1`,
				openAiApiKey: "k",
				openAiModelId: "m",
			} as never)
			;(handler as unknown as { requestTimeoutMs?: number }).requestTimeoutMs = undefined
			const stop = new AbortController()
			stop.abort()

			const stream = handler.createMessage("sys", [{ type: "message", role: "user", content: "hi" }] as never, {
				taskId: "t",
				signal: stop.signal,
			})

			await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow()
			expect(await settlesWithin(server.requested, 300)).toBe(false)
		} finally {
			await server.close()
		}
	}, 15_000)
})
