import type { ModelInfo } from "../model.js"

// Sane fallback model info used when the OpenAI Compatible endpoint does not
// advertise capabilities for the configured model.
export const openAiModelInfoSaneDefaults: ModelInfo = {
	maxTokens: -1,
	contextWindow: 128_000,
	supportsImages: true,
	supportsPromptCache: false,
	inputPrice: 0,
	outputPrice: 0,
}

/** gpt-oss 系のモデルか（gpt-oss-120b、gpt-oss:20b、openai/gpt-oss-120b など）。 */
export function isGptOssModelId(modelId: string | undefined): boolean {
	return !!modelId && /gpt-oss/i.test(modelId)
}

/**
 * gpt-oss の推奨のサンプリング値。OpenAI のモデルカードと、主な配信元（Together・Mittwald）の
 * 推奨はどれも temperature 1.0・top_p 1.0 で、これより下げると推論の質が落ちるとされる。
 * Cloudflare や LM Studio の既定（0.6〜0.8）は配信側の都合で、モデルの推奨ではない。
 */
export const gptOssRecommendedSampling = { temperature: 1.0, topP: 1.0 } as const

/**
 * gpt-oss の既定のモデル情報。文脈長は学習時の 131,072、画像は受け付けない、
 * 推論の深さは推奨の medium（low / medium / high のうち、速さと質の釣り合いが取れる値）。
 */
export const gptOssModelInfoDefaults: ModelInfo = {
	...openAiModelInfoSaneDefaults,
	contextWindow: 131_072,
	supportsImages: false,
	reasoningEffort: "medium",
}

/**
 * モデル情報を利用者が保存していないときの既定。gpt-oss はモデル名で見分けて推奨値を使う。
 * 利用者が保存した値（`openAiCustomModelInfo`）があれば、呼び出し側はそちらを使う。
 */
export function defaultOpenAiModelInfo(modelId: string | undefined): ModelInfo {
	return isGptOssModelId(modelId) ? gptOssModelInfoDefaults : openAiModelInfoSaneDefaults
}

// https://learn.microsoft.com/en-us/azure/ai-services/openai/api-version-deprecation
// https://learn.microsoft.com/en-us/azure/ai-services/openai/reference#api-specs
export const azureOpenAiDefaultApiVersion = "2024-08-01-preview"

export const OPENAI_AZURE_AI_INFERENCE_PATH = "/models/chat/completions"
