import type { ClineAskResponse } from "../../shared/WebviewMessage"
import type { ClineMessage } from "@openai-agent/types"

import type { AutoDenyReason } from "../auto-approval/denyReason"

/**
 * Task の ask 系状態（webview に投げる ask とその応答）を凝集した collaborator。
 *
 * 元は Task class に 8 field ばら撒きだったのを 1 object にまとめた:
 * - askResponse / askResponseText / askResponseImages: webview からの応答（一時保持）
 * - lastMessageTs: 直近 ask/say の timestamp（応答が対応する ask に紐付くか判定に使う）
 * - idleAsk / resumableAsk / interactiveAsk: 直近 ask の status 遷移追跡（TaskStatus 算出に使用）
 *
 * ask/response の reset パターンが元コードで 3 箇所に重複していたので `resetResponse()` に集約。
 * idle/resumable/interactive の clear も 2 箇所重複していたので `clearAsks()` に集約。
 */
export class AskState {
	askResponse?: ClineAskResponse
	askResponseText?: string
	askResponseImages?: string[]
	/** 自動の判定で拒否したときの理由。利用者が拒否を押したときは無い。 */
	autoDenyReason?: AutoDenyReason
	lastMessageTs?: number

	idleAsk?: ClineMessage
	resumableAsk?: ClineMessage
	interactiveAsk?: ClineMessage

	/** webview からの応答 3 field をクリア。runAskFlow の resetAskResponse・awaitAskResponseAndFinalize で使用。 */
	resetResponse(): void {
		this.askResponse = undefined
		this.askResponseText = undefined
		this.askResponseImages = undefined
		this.autoDenyReason = undefined
	}

	/** ask status 3 field をクリア。resumeAfterDelegation・awaitAskResponseAndFinalize で使用。 */
	clearAsks(): void {
		this.idleAsk = undefined
		this.resumableAsk = undefined
		this.interactiveAsk = undefined
	}

	/** taskAsk getter が返す「直近 ask」の優先順位: idle > resumable > interactive。 */
	get currentAsk(): ClineMessage | undefined {
		return this.idleAsk || this.resumableAsk || this.interactiveAsk
	}
}
