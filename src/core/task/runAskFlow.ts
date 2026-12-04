import type { ClineAsk, ClineAskResponse, ClineMessage, ToolProgressStatus } from "@openai-agent/types"
import type { AutoDenyReason } from "../auto-approval/denyReason"

import { checkAutoApproval } from "../auto-approval"

import { applyAutoApprovalDecision, type ApplyAutoApprovalDecisionHost } from "./applyAutoApprovalDecision"
import { awaitAskResponseAndFinalize, type AwaitAskResponseAndFinalizeHost } from "./awaitAskResponseAndFinalize"
import { drainQueuedMessageForAsk, type DrainQueuedMessageForAskHost } from "./drainQueuedMessageForAsk"
import { scheduleAskStatusMutation, type ScheduleAskStatusMutationHost } from "./scheduleAskStatusMutation"
import { upsertAskMessage } from "./upsertAskMessage"
import type { AskState } from "./AskState"

/** 承認の確認。待ち行列の入力で承認しない（理由は runAskFlow の中の注記）。 */
const APPROVAL_ASKS: readonly ClineAsk[] = ["tool", "command", "use_mcp_server"]

/**
 * `Task.ask()` の 4 パート合成フロー本体:
 *
 * 1. abort ガード（呼び出し側の Task から throw を渡してもらう）
 * 2. `upsertAskMessage` で clineMessages に追加/更新
 * 3. `checkAutoApproval` + `applyAutoApprovalDecision`（Autopilot の自動の返事も含む）
 * 4. status mutable なら `scheduleAskStatusMutation`、そうでなく queue drain 対象なら
 *    `drainQueuedMessageForAsk`
 * 5. `awaitAskResponseAndFinalize` で pWaitFor + cleanup + return
 */
export type RunAskFlowHost = ApplyAutoApprovalDecisionHost &
	ScheduleAskStatusMutationHost &
	AwaitAskResponseAndFinalizeHost &
	DrainQueuedMessageForAskHost & {
		abort: boolean
		taskId: string
		instanceId: string | number
		messageStore: { clineMessages: ClineMessage[] }
		askState: AskState
		providerRef: WeakRef<{
			getState(): Promise<never>
			postMessageToWebview: (message: { type: "interactionRequired" }) => void
		}>
		addToClineMessages: (message: ClineMessage) => Promise<unknown>
		saveClineMessages: () => Promise<unknown>
		updateClineMessage: (message: ClineMessage) => unknown
		findMessageByTimestamp: (ts: number) => ClineMessage | undefined
	}

export interface RunAskFlowDeps {
	host: RunAskFlowHost
}

export async function runAskFlow(
	deps: RunAskFlowDeps,
	type: ClineAsk,
	text: string | undefined,
	partial: boolean | undefined,
	progressStatus: ToolProgressStatus | undefined,
	isProtected: boolean | undefined,
): Promise<{ response: ClineAskResponse; text?: string; images?: string[]; autoDenyReason?: AutoDenyReason }> {
	const { host } = deps

	// If this Cline instance was aborted by the provider, then the only
	// thing keeping us alive is a promise still running in the background,
	// in which case we don't want to send its result to the webview as it
	// is attached to a new instance of Cline now.
	if (host.abort) {
		throw new Error(`[Agent#ask] task ${host.taskId}.${host.instanceId} aborted`)
	}

	const { askTs } = await upsertAskMessage(
		{
			clineMessages: host.messageStore.clineMessages,
			setLastMessageTs: (ts) => {
				host.askState.lastMessageTs = ts
			},
			resetAskResponse: () => host.askState.resetResponse(),
			addToClineMessages: host.addToClineMessages.bind(host),
			saveClineMessages: host.saveClineMessages.bind(host),
			updateClineMessage: host.updateClineMessage.bind(host),
		},
		{ type, text, partial, progressStatus, isProtected },
	)

	const timeouts: NodeJS.Timeout[] = []

	// Automatically approve if the ask according to the user's settings.
	const provider = host.providerRef.deref()
	const state = provider ? await provider.getState() : undefined
	const approval = await checkAutoApproval({ state, ask: type, text, isProtected })

	// 待ち行列の入力で答えるのは、利用者の言葉を待っている確認（質問・完了・再開など）だけ。
	// 承認の確認（tool / command / use_mcp_server）は入力で承認しない。入力と承認は別のもので、
	// 入力が承認を兼ねると利用者が意図しない操作まで通る。入力は次の要求の境目で
	// 利用者の発言として渡す（takeUserInterjections.ts）。command_output は端末の流れの制御で、
	// 会話の番ではないので、これも入力を使わない。
	const isApprovalAsk = APPROVAL_ASKS.includes(type)
	const shouldDrainQueuedMessageForAsk = !isApprovalAsk && type !== "command_output"

	// 判定を待つ間に、次の ask が始まっていることがある（コマンドの出力の ask は待たれずに走るので、
	// 完了の確認に追い越される）。応答の欄はタスクに 1 つしかなく、ここで古い判定や待ち行列の
	// メッセージを書くと、後から来た ask がそれを自分への答えとして受け取る。何も書かずに、
	// 上書きされた ask として終える。
	if (host.askState.lastMessageTs !== askTs) {
		return awaitAskResponseAndFinalize(host, { askTs, timeouts: [], type, shouldDrainQueuedMessageForAsk })
	}

	applyAutoApprovalDecision(host, approval)

	// The state is mutable if the message is complete and the task will
	// block (via the `pWaitFor`). 上書きされていないことは上で確かめた。
	const isBlocking = host.askState.askResponse === undefined
	// 承認の確認は入力があっても答えないので、利用者の操作を待つ（画面を操作できる状態にする）。
	const isMessageQueued = !isApprovalAsk && !host.messageQueueService.isEmpty()
	const isStatusMutable = !partial && isBlocking && !isMessageQueued && approval.decision === "ask"

	if (isStatusMutable) {
		const timeout = scheduleAskStatusMutation(
			{
				findMessageByTimestamp: host.findMessageByTimestamp.bind(host),
				setInteractiveAsk: (m) => {
					host.askState.interactiveAsk = m
				},
				setResumableAsk: (m) => {
					host.askState.resumableAsk = m
				},
				setIdleAsk: (m) => {
					host.askState.idleAsk = m
				},
				emit: (event, taskId) => host.emit(event, taskId),
				taskId: host.taskId,
				postMessageToWebview: (message) => {
					provider?.postMessageToWebview(message)
				},
			},
			type,
			askTs,
		)
		if (timeout) {
			timeouts.push(timeout)
		}
	} else if (isMessageQueued && shouldDrainQueuedMessageForAsk) {
		drainQueuedMessageForAsk(host)
	}

	return awaitAskResponseAndFinalize(host, { askTs, timeouts, type, shouldDrainQueuedMessageForAsk })
}
