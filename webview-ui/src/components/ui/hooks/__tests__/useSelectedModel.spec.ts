// npx vitest run src/components/ui/hooks/__tests__/useSelectedModel.spec.ts

import { gptOssModelInfoDefaults, openAiModelInfoSaneDefaults } from "@openai-agent/types"

import { useSelectedModel } from "../useSelectedModel"

// 画面に出す文脈長などは、送信側の OpenAiHandler.getModel と同じ規則で決める。
describe("useSelectedModel のモデル情報", () => {
	it("保存した値が無ければ、モデル名に合う既定を使う（gpt-oss は推奨値）", () => {
		expect(useSelectedModel({ openAiModelId: "gpt-oss-120b" }).info).toBe(gptOssModelInfoDefaults)
		expect(useSelectedModel({ openAiModelId: "gpt-4o" }).info).toBe(openAiModelInfoSaneDefaults)
		expect(useSelectedModel().info).toBe(openAiModelInfoSaneDefaults)
	})

	it("保存した値があれば、そちらを使う", () => {
		const saved = { ...gptOssModelInfoDefaults, contextWindow: 65_536 }
		expect(useSelectedModel({ openAiModelId: "gpt-oss-120b", openAiCustomModelInfo: saved }).info).toBe(saved)
	})
})
