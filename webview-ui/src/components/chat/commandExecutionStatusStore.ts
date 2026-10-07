import { useSyncExternalStore } from "react"

import { type ExtensionMessage, type CommandExecutionStatus, commandExecutionStatusSchema } from "@openai-agent/types"

import { safeJsonParse } from "@agent/core"

/**
 * コマンドの実行の通知（`commandExecutionStatus`）を、実行の ID ごとに覚えておく。
 *
 * 以前はコマンドの行（`CommandExecution`）が通知を部品の中の状態にだけ持っていた。拡張は
 * `started` を 1 回しか送らないので、行が描かれる前に届いた通知や、行が描き直される前の通知は
 * 失われ、PID と停止ボタンが出なかった（Windows の cmd.exe でバックグラウンドのコマンドを
 * 起動したとき、2 回とも出なかった）。通知は行より先に、画面の読み込み時から受け取る。
 */
export interface CommandExecutionState {
	/** 最後に届いた、`output` と `fallback` 以外の通知。 */
	status: CommandExecutionStatus | null
	/** 最後に届いた出力。 */
	output: string
	/** シェル統合が使えず、別の経路で実行し直したか。 */
	fellBack: boolean
}

const EMPTY: CommandExecutionState = { status: null, output: "", fellBack: false }

/** 覚えておく実行の数の上限。古いものから捨てる。 */
export const MAX_TRACKED_EXECUTIONS = 500

const states = new Map<string, CommandExecutionState>()
const listeners = new Set<() => void>()

function update(executionId: string, change: Partial<CommandExecutionState>) {
	const previous = states.get(executionId) ?? EMPTY
	// 入れ直して、最近の実行を Map の末尾に置く
	states.delete(executionId)
	states.set(executionId, { ...previous, ...change })

	if (states.size > MAX_TRACKED_EXECUTIONS) {
		states.delete(states.keys().next().value as string)
	}

	listeners.forEach((listener) => listener())
}

/** 拡張から届いたメッセージを受け取る。`commandExecutionStatus` 以外は何もしない。 */
export function receiveCommandExecutionMessage(message: ExtensionMessage | undefined): void {
	if (message?.type !== "commandExecutionStatus") {
		return
	}

	const result = commandExecutionStatusSchema.safeParse(safeJsonParse(message.text, {}))

	if (!result.success) {
		return
	}

	const data = result.data

	switch (data.status) {
		case "output":
			update(data.executionId, { output: data.output })
			break
		case "fallback":
			update(data.executionId, { fellBack: true })
			break
		default:
			update(data.executionId, { status: data })
			break
	}
}

export function getCommandExecutionState(executionId: string): CommandExecutionState {
	return states.get(executionId) ?? EMPTY
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener)
	return () => listeners.delete(listener)
}

export function useCommandExecutionState(executionId: string): CommandExecutionState {
	return useSyncExternalStore(subscribe, () => getCommandExecutionState(executionId))
}

/** 試験のために、覚えた通知を捨てる。 */
export function resetCommandExecutionStates(): void {
	states.clear()
}

window.addEventListener("message", (event: MessageEvent) => receiveCommandExecutionMessage(event.data))
