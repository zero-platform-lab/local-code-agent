import type { ContentBlockParam } from "@openai-agent/types"

import { formatResponse } from "../prompts/responses"
import { attachRecoveryNotice } from "./describeMistake"
import type { MistakeRecord } from "./MistakeTracker"

/**
 * 連続ミスの上限に達していたら、モデルへ立て直しの知らせを送る（FR-LOOP-09）。
 *
 * 以前は利用者に確認（`mistake_limit_reached`）を出して答えを待っていた。確認の文は
 * どのエラーが起きたかを示さず、利用者は原因も判断材料も無いまま続行を押すしかなかった。
 * 今は確認を出さず、直近の失敗を具体的に並べた知らせを、次にモデルへ送る内容に足して
 * 原因を調べさせる。画面には止めずに同じ中身を表示する（`say: "mistake_recovery"`）。
 * 知らせを送ったら回数を 0 に戻す（覚えていた失敗も捨てる）。何回送っても止めない。
 * 止めるのは、利用者の停止の操作と、進んでいない繰り返しの判定（FR-LOOP-10）である。
 */
export interface CheckMistakeLimitStateHost {
	mistakeTracker: { count: number; limit: number; recent: readonly MistakeRecord[] }
}

/** 画面に出す立て直しの知らせ（`say: "mistake_recovery"` の本文）。 */
export interface MistakeRecoveryNotice {
	count: number
	failures: MistakeRecord[]
}

export interface CheckMistakeLimitDeps {
	host: CheckMistakeLimitStateHost
	say: (type: "mistake_recovery", text: string) => Promise<unknown>
}

/** `none`: 上限前。`notice`: 知らせを足し、回数を 0 に戻した。 */
export type CheckMistakeLimitAction = "none" | "notice"

export async function checkMistakeLimit(
	deps: CheckMistakeLimitDeps,
	currentUserContent: ContentBlockParam[],
): Promise<{ action: CheckMistakeLimitAction }> {
	const { mistakeTracker } = deps.host
	if (!(mistakeTracker.limit > 0 && mistakeTracker.count >= mistakeTracker.limit)) {
		return { action: "none" }
	}

	const notice: MistakeRecoveryNotice = { count: mistakeTracker.count, failures: [...mistakeTracker.recent] }
	await deps.say("mistake_recovery", JSON.stringify(notice))
	attachRecoveryNotice(currentUserContent, formatResponse.mistakeRecovery(notice.count, notice.failures))
	mistakeTracker.count = 0

	return { action: "notice" }
}
