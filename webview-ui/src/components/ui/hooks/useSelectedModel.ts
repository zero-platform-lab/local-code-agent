import { type ProviderSettings, defaultOpenAiModelInfo } from "@openai-agent/types"

/**
 * Returns the currently selected model for the API configuration.
 *
 * [INTERNAL] Only the OpenAI Compatible provider is supported in this build; the
 * model id is entered manually rather than fetched from a provider model list,
 * so there is never a loading or error state.
 */
export const useSelectedModel = (apiConfiguration?: ProviderSettings) => {
	const provider = apiConfiguration?.apiProvider || "openai"
	const id = apiConfiguration?.openAiModelId ?? apiConfiguration?.apiModelId ?? ""
	// 送信側の OpenAiHandler.getModel と同じ規則（保存した値を優先し、無ければモデル名に合う既定）。
	const info = apiConfiguration?.openAiCustomModelInfo ?? defaultOpenAiModelInfo(id)

	return {
		provider,
		id,
		info,
		isLoading: false,
		isError: false,
	}
}
