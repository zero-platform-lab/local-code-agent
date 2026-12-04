// npx vitest run src/__tests__/openai-defaults.spec.ts

import {
	defaultOpenAiModelInfo,
	gptOssModelInfoDefaults,
	gptOssRecommendedSampling,
	isGptOssModelId,
	openAiModelInfoSaneDefaults,
} from "../providers/openai.js"

describe("gpt-oss の既定", () => {
	it("モデル名に gpt-oss を含めば gpt-oss とみなす（大文字・配信元の前置きを問わない）", () => {
		expect(["gpt-oss-120b", "gpt-oss:20b", "GPT-OSS-120B", "openai/gpt-oss-120b"].map(isGptOssModelId)).toEqual([
			true,
			true,
			true,
			true,
		])
		expect(["gpt-4o", "qwen3-coder", "", undefined].map(isGptOssModelId)).toEqual([false, false, false, false])
	})

	it("推奨値は temperature 1.0・top_p 1.0・推論の深さ medium・文脈長 131,072・画像なし", () => {
		expect(gptOssRecommendedSampling).toEqual({ temperature: 1, topP: 1 })
		expect(gptOssModelInfoDefaults).toEqual({
			...openAiModelInfoSaneDefaults,
			contextWindow: 131_072,
			supportsImages: false,
			reasoningEffort: "medium",
		})
	})

	it("既定のモデル情報は、gpt-oss なら推奨値、それ以外は従来の既定", () => {
		expect(defaultOpenAiModelInfo("gpt-oss-120b")).toBe(gptOssModelInfoDefaults)
		expect(defaultOpenAiModelInfo("gpt-4o")).toBe(openAiModelInfoSaneDefaults)
		expect(defaultOpenAiModelInfo(undefined)).toBe(openAiModelInfoSaneDefaults)
	})
})
