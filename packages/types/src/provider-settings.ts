import { z } from "zod"

import { modelInfoSchema, reasoningEffortSettingSchema, verbosityLevelsSchema } from "./model.js"
import { codebaseIndexProviderSchema } from "./codebase-index.js"

/**
 * constants
 */

export const DEFAULT_CONSECUTIVE_MISTAKE_LIMIT = 5

/**
 * DynamicProvider
 *
 * Dynamic provider requires external API calls in order to get the model list.
 */

export const dynamicProviders = [] as const

export type DynamicProvider = (typeof dynamicProviders)[number]

/**
 * LocalProvider
 *
 * Local providers require localhost API calls in order to get the model list.
 */

export const localProviders = [] as const

export type LocalProvider = (typeof localProviders)[number]

/**
 * InternalProvider
 *
 * Internal providers require internal VSCode API calls in order to get the
 * model list.
 */

export const internalProviders = [] as const

/**
 * CustomProvider
 *
 * Custom providers are completely configurable within Agent settings.
 */

export const customProviders = ["openai"] as const

/**
 * FauxProvider
 *
 * Faux providers do not make external inference calls and therefore do not have
 * model lists.
 */

export const fauxProviders = ["fake-ai"] as const

/**
 * ProviderName
 */

export const providerNames = [
	...dynamicProviders,
	...localProviders,
	...internalProviders,
	...customProviders,
	...fauxProviders,
] as const

export const providerNamesSchema = z.enum(providerNames)

export type ProviderName = z.infer<typeof providerNamesSchema>

export const isProviderName = (key: unknown): key is ProviderName =>
	typeof key === "string" && providerNames.includes(key as ProviderName)

/**
 * ProviderSettingsEntry
 */

export const providerSettingsEntrySchema = z.object({
	id: z.string(),
	name: z.string(),
	apiProvider: providerNamesSchema.optional(),
	modelId: z.string().optional(),
})

export type ProviderSettingsEntry = z.infer<typeof providerSettingsEntrySchema>

/**
 * ProviderSettings
 */

const baseProviderSettingsSchema = z.object({
	includeMaxTokens: z.boolean().optional(),
	todoListEnabled: z.boolean().optional(),
	// web_fetch ツールは既定オフ（opt-in）。ネットワーク取得は proxy 制限網で失敗して
	// タスクを脱線させ得るため、明示的に有効化した環境だけモデルへ提示する。
	webFetchEnabled: z.boolean().optional(),
	modelTemperature: z.number().nullish(),
	rateLimitSeconds: z.number().optional(),
	consecutiveMistakeLimit: z.number().min(0).optional(),

	// Model reasoning.
	enableReasoningEffort: z.boolean().optional(),
	reasoningEffort: reasoningEffortSettingSchema.optional(),

	// Model verbosity.
	verbosity: verbosityLevelsSchema.optional(),
})

// Several of the providers share common model config properties.
const apiModelIdProviderModelSchema = baseProviderSettingsSchema.extend({
	apiModelId: z.string().optional(),
})

/**
 * Model 単位の proxy をどう決めるか。
 *
 * - `inherit` … 拡張全体の設定に委ねる（`openai-agent.proxyUrl` → VS Code → env）。未設定時の既定
 * - `direct`  … このモデルは proxy を通さない。**全体設定を上書きして直結に落とす**ための指定で、
 *               全体に SOCKS を入れた環境に直結のモデルが混在する場合はこれが要る
 * - `custom`  … このモデル専用の proxy URL を使う（`openAiProxyUrl`）
 */
export const openAiProxyModeSchema = z.enum(["inherit", "direct", "custom"])

export type OpenAiProxyMode = z.infer<typeof openAiProxyModeSchema>

const openAiSchema = baseProviderSettingsSchema.extend({
	openAiBaseUrl: z.string().optional(),
	openAiApiKey: z.string().optional(),
	openAiModelId: z.string().optional(),
	openAiCustomModelInfo: modelInfoSchema.nullish(),
	openAiUseAzure: z.boolean().optional(),
	azureApiVersion: z.string().optional(),
	openAiStreamingEnabled: z.boolean().optional(),
	openAiHeaders: z.record(z.string(), z.string()).optional(),
	// GPT-5 系 (Azure 含む) は /v1/chat/completions で reasoning と tool calling を
	// 併用できず 400 を返す。Responses API (/openai/v1/responses) は両立可能。
	// true にすると chat.completions ではなく responses.create() を使う。
	// 対応する endpoint (Azure OpenAI / OpenAI 本家) 以外では拒否される。
	openAiUseResponsesApi: z.boolean().optional(),
	// chat.completions でツール併用時も reasoning_effort を送る（既定はツール時 "none"）。
	// 実験的: 旧 400 の真因は read_file の strict:true だったため、reasoning+tools が今なら
	// 通る endpoint がある。非対応なら 400/ハングをウォッチドッグ・4xx 終端で表面化する。
	openAiReasoningWithTools: z.boolean().optional(),
	// Model 単位の proxy。未設定は "inherit" 扱いで、既存プロファイルの挙動は変わらない。
	openAiProxyMode: openAiProxyModeSchema.optional(),
	// "custom" のときだけ意味を持つ。http(s):// と socks5:// に対応。
	// "custom" なのに空なら "inherit" として扱う（設定途中で通信を壊さない）。
	openAiProxyUrl: z.string().optional(),
	// Model 単位の証明書。どれもファイルの場所。社内の LLM の窓口が、専用の CA やクライアント証明書を
	// 求める場合に使う。指定すると、拡張が自分で接続を作る（VS Code の proxy の自動解決は使わない）。
	// CA：OS と Node が信頼する CA に足す。
	openAiTlsCaPath: z.string().optional(),
	// クライアント証明書。.pfx / .p12 なら秘密鍵ごと読む。それ以外は PEM。
	openAiTlsCertPath: z.string().optional(),
	// PEM の秘密鍵。空ならクライアント証明書のファイルから読む。
	openAiTlsKeyPath: z.string().optional(),
	// 秘密鍵（または PFX）のパスワード。SecretStorage に置き、書き出しでは消す（SECRET_STATE_KEYS）。
	openAiTlsPassphrase: z.string().optional(),
})

const fakeAiSchema = baseProviderSettingsSchema.extend({
	fakeAi: z.unknown().optional(),
})

const defaultSchema = z.object({
	// zod 4 の z.undefined() はキーが無い入力を通さない。プロバイダ未設定（キー無し）を受けるため optional を付ける。
	apiProvider: z.undefined().optional(),
})

export const providerSettingsSchemaDiscriminated = z.discriminatedUnion("apiProvider", [
	openAiSchema.merge(apiModelIdProviderModelSchema).merge(z.object({ apiProvider: z.literal("openai") })),
	fakeAiSchema.merge(z.object({ apiProvider: z.literal("fake-ai") })),
	defaultSchema,
])

export const providerSettingsSchema = z.object({
	apiProvider: providerNamesSchema.optional(),
	...apiModelIdProviderModelSchema.shape,
	...openAiSchema.shape,
	...fakeAiSchema.shape,
	...codebaseIndexProviderSchema.shape,
})

export type ProviderSettings = z.infer<typeof providerSettingsSchema>

export const providerSettingsWithIdSchema = providerSettingsSchema.extend({ id: z.string().optional() })

export const discriminatedProviderSettingsWithIdSchema = providerSettingsSchemaDiscriminated.and(
	z.object({ id: z.string().optional() }),
)

export type ProviderSettingsWithId = z.infer<typeof providerSettingsWithIdSchema>

export const PROVIDER_SETTINGS_KEYS = providerSettingsSchema.keyof().options

/**
 * ModelIdKey
 */

export const modelIdKeys = ["apiModelId", "openAiModelId"] as const satisfies readonly (keyof ProviderSettings)[]

export const getModelId = (settings: ProviderSettings): string | undefined => {
	const modelIdKey = modelIdKeys.find((key) => settings[key])
	return modelIdKey ? settings[modelIdKey] : undefined
}
