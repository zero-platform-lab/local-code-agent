/**
 * バックグラウンドで動いているコマンド。キーは実行の ID（画面のコマンドの行が持つ `executionId`）。
 *
 * `execute_command` が結果を返した後も動き続けるコマンドは、タスクの `terminalProcess` から外れる。
 * 画面の停止ボタンは、ここから実行の ID でコマンドを引いて止める。以前は `terminalProcess` だけを
 * 止めていたので、バックグラウンドに回ったコマンドは、停止ボタンを押しても止まらなかった。
 */
const running = new Map<string, { abort(): void }>()

export function trackBackgroundCommand(executionId: string, process: { abort(): void }): void {
	running.set(executionId, process)
}

/** コマンドが終わったときに呼ぶ。 */
export function untrackBackgroundCommand(executionId: string): void {
	running.delete(executionId)
}

/** 実行の ID のコマンドがバックグラウンドで動いていれば止めて true を返す。 */
export function abortBackgroundCommand(executionId: string): boolean {
	const process = running.get(executionId)

	if (!process) {
		return false
	}

	running.delete(executionId)
	process.abort()
	return true
}
