import type { AutonomyMode } from "@openai-agent/types"

/**
 * Settings passed to system prompt generation functions
 */
export interface SystemPromptSettings {
	todoListEnabled: boolean
	useAgentRules: boolean
	/** When true, recursively discover and load .agent/rules from subdirectories */
	enableSubfolderRules?: boolean
	newTaskRequireTodos: boolean
	/** When true, model should hide vendor/company identity in responses */
	isStealthModel?: boolean
	/** 現在の自律モード。モデルに承認ゲート / 遮断の状況を伝えるために使う */
	autonomyMode?: AutonomyMode
	/**
	 * 承認なしで実行できるコマンドの前方一致の一覧（`allowedCommands`）。Auto では、モデルが
	 * 一覧に当たる形でコマンドを組めるよう、プロンプトに載せる。
	 */
	allowedCommands?: string[]
	/**
	 * 「インラインターミナルを使用」（既定は true）。true ならコマンドごとに新しいシェルで実行し、
	 * false なら VS Code のターミナルを使い続ける。シェルの状態が引き継がれるかをモデルに伝えるのに使う。
	 */
	terminalShellIntegrationDisabled?: boolean
}
