// npx vitest run services/mcp/__tests__/mcpClientQueries.stop.spec.ts
//
// タスクを止めたら、MCP サーバーへ取り消しが届くこと。本物の SDK のクライアントと
// サーバーを、メモリ上の通信路で繋いで確かめる（client.request を模すと、signal を
// 渡したかどうかしか分からず、サーバーに取り消しが届くかは分からない）。

import { describe, it, expect } from "vitest"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { McpServer as SdkMcpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

import type { McpServer } from "@openai-agent/types"

import type { ConnectedMcpConnection } from "../mcpConnection"
import { requestToolCall } from "../mcpClientQueries"

/** 呼ばれたら、取り消されるまで終わらないツールを 1 つ持つサーバーと繋ぐ。 */
async function connectToEndlessTool() {
	let started!: () => void
	const toolStarted = new Promise<void>((resolve) => (started = resolve))
	let cancelled!: () => void
	const toolCancelled = new Promise<void>((resolve) => (cancelled = resolve))

	const server = new SdkMcpServer({ name: "endless", version: "1.0.0" })
	server.registerTool("wait_forever", { description: "never returns" }, async (extra) => {
		started()
		await new Promise<void>((resolve) =>
			extra.signal.addEventListener("abort", () => {
				cancelled()
				resolve()
			}),
		)
		return { content: [{ type: "text", text: "cancelled" }] }
	})

	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
	await server.connect(serverTransport)
	const client = new Client({ name: "agent", version: "1.0.0" })
	await client.connect(clientTransport)

	const connection = {
		type: "connected",
		client,
		server: { name: "endless", config: JSON.stringify({ type: "stdio", command: "x", timeout: 600 }) },
	} as unknown as ConnectedMcpConnection & { server: McpServer }

	return {
		connection,
		toolStarted,
		toolCancelled,
		close: async () => {
			await client.close()
			await server.close()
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

describe("requestToolCall: タスクの停止", () => {
	it("止めると、サーバーへ取り消しが届き、待つのをやめる", async () => {
		const mcp = await connectToEndlessTool()
		try {
			const stop = new AbortController()
			const call = requestToolCall(mcp.connection, "wait_forever", {}, stop.signal)
			const outcome = call.then(
				() => "resolved",
				() => "rejected",
			)
			await mcp.toolStarted

			// 止める前は、ツールは動き続けている（止めなければ取り消されないことの確認）。
			expect(await settlesWithin(mcp.toolCancelled, 200)).toBe(false)

			stop.abort()

			expect(await settlesWithin(mcp.toolCancelled, 2_000)).toBe(true)
			expect(await settlesWithin(outcome, 2_000)).toBe(true)
			expect(await outcome).toBe("rejected")
		} finally {
			await mcp.close()
		}
	})
})
