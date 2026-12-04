// npx vitest run core/task/__tests__/userInterjection.seam.spec.ts
//
// 継ぎ目の試験: 作業中の入力が、記録に入ってから Chat Completions のメッセージになるまでを繋いで見る。
// 番の記録（persistUserMessageAndPlaceholder）→ item 列（messageToAgentItems）→ 送る前の整形
// （mergeConsecutiveApiMessages・buildCleanConversationHistory）→ 変換（OpenAiHandler）。
// どれか 1 つでも入力を前の文章とまとめると、入力は道具の結果（role: tool）に連結され、
// gpt-oss は利用者の指示と読まない（実機で、入力に従わない回があった）。

import { describe, it, expect, vi } from "vitest"

vi.mock("vscode", () => ({
	workspace: { getConfiguration: () => ({ get: () => undefined }) },
}))

import type { AgentMessage, ContentBlockParam, MessageParam } from "@openai-agent/types"

import { OpenAiHandler } from "../../../api/providers/openai"
import { formatUserInterjection } from "../../../shared/userInterjection"
import { messageToAgentItems } from "../../task-persistence/migrateLegacyApiMessages"
import { buildCleanConversationHistory } from "../buildCleanConversationHistory"
import { mergeConsecutiveApiMessages } from "../mergeConsecutiveApiMessages"
import { persistUserMessageAndPlaceholder } from "../persistUserMessageAndPlaceholder"

type ChatMessage = { role: string; content?: unknown; tool_call_id?: string }

async function sendTurn(content: ContentBlockParam[]): Promise<ChatMessage[]> {
	let recorded: MessageParam | undefined
	await persistUserMessageAndPlaceholder(
		{
			host: { messageStore: { clineMessages: [] } },
			addToApiConversationHistory: async (m) => {
				recorded = m
			},
			saveClineMessages: async () => {},
			postStateToWebviewWithoutTaskHistory: async () => {},
		},
		{
			contentWithoutEnvDetails: content,
			environmentDetails: "<environment_details>env</environment_details>",
			retryAttempt: 0,
			userMessageWasRemoved: false,
			isEmptyOriginalUserContent: false,
			apiProtocol: "openai",
		},
	)

	const history: AgentMessage[] = [
		{ type: "message", role: "user", content: "<user_message>\nrename it\n</user_message>" },
		{ type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a.js"}' },
		...messageToAgentItems("user", recorded!.content as ContentBlockParam[]),
	]
	const handler = new OpenAiHandler({
		openAiBaseUrl: "http://127.0.0.1:1/v1",
		openAiApiKey: "k",
		openAiModelId: "gpt-oss-120b",
	}) as unknown as { agentMessagesToChatCompletion: (m: AgentMessage[]) => ChatMessage[] }
	return handler.agentMessagesToChatCompletion(
		buildCleanConversationHistory(mergeConsecutiveApiMessages(history, { roles: ["user"] })),
	)
}

describe("作業中の入力が送られる形", () => {
	it("道具の結果の後ろでも、入力は利用者の発言として単独で、最後に送る", async () => {
		const messages = await sendTurn([
			{ type: "tool_result", tool_use_id: "c1", content: "File: a.js" },
			{ type: "text", text: formatUserInterjection("also add a comment") },
		])

		expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"])
		const tool = messages[2]
		const last = messages[3]
		// env_details は従来どおり道具の結果へ連結する（#168。思考の範囲を保つため）。
		expect(tool.content).toContain("File: a.js")
		expect(tool.content).toContain("<environment_details>")
		expect(tool.content).not.toContain("also add a comment")
		expect(last.content).toBe(formatUserInterjection("also add a comment"))
	})

	it("入力が無ければ、従来どおり道具の結果と env_details だけになる", async () => {
		const messages = await sendTurn([{ type: "tool_result", tool_use_id: "c1", content: "File: a.js" }])

		expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"])
	})
})
