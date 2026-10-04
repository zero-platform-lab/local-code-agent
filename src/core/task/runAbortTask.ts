import { AgentEventName } from "@openai-agent/types"

/**
 * `Task.abortTask()` の実装本体。
 *
 * abort/abandoned フラグの立て、実行中のコマンドの停止、error counter のリセット、
 * final token usage の emit、TaskAborted event の emit、dispose、
 * clineMessages の永続化まで一括で行う。
 *
 * dispose や save で例外が出ても abort 自体は必ず成功させる（呼び出し側は
 * この関数から rethrow を受けない）。
 */
export interface AbortTaskHost {
	abandoned: boolean
	abort: boolean
	graceRetry: { resetAll(): void }
	taskId: string
	instanceId: string
	tokenUsageTracker: { emitFinal(): void }
	emit: (event: AgentEventName.TaskAborted) => unknown
	dispose: () => void
	saveClineMessages: () => Promise<boolean>
	/** 実行中のコマンド。ExecuteCommandTool が実行の間だけ入れる。 */
	terminalProcess?: { abort(): void }
	/** ツールが起動した子プロセス（ripgrep・チェックポイントの git）へ渡している信号。 */
	stopController: AbortController
}

export async function runAbortTask(host: AbortTaskHost, isAbandoned: boolean): Promise<void> {
	// Will stop any autonomously running promises.
	if (isAbandoned) {
		host.abandoned = true
	}

	host.abort = true
	host.stopController.abort()

	// 実行中のコマンドを止める。dispose はターミナルとタスクの紐付けを外すだけで、
	// プロセスは止めない。止めないと、ツールはコマンドが終わるまで待ち続け、停止を
	// 押してもタスクが止まらない（長く動くコマンドや、終わらないサーバーで顕著）。
	try {
		host.terminalProcess?.abort()
	} catch (error) {
		console.error(`Error aborting running command for task ${host.taskId}.${host.instanceId}:`, error)
	}

	// Reset consecutive error counters on abort (manual intervention)
	host.graceRetry.resetAll()

	// Force final token usage update before abort event
	host.tokenUsageTracker.emitFinal()

	host.emit(AgentEventName.TaskAborted)

	try {
		host.dispose() // Call the centralized dispose method
	} catch (error) {
		console.error(`Error during task ${host.taskId}.${host.instanceId} disposal:`, error)
		// Don't rethrow - we want abort to always succeed
	}

	// Save the countdown message in the automatic retry or other content.
	try {
		await host.saveClineMessages()
	} catch (error) {
		console.error(`Error saving messages during abort for task ${host.taskId}.${host.instanceId}:`, error)
	}
}
