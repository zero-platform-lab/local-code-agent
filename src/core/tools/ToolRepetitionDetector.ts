import { createHash } from "crypto"
import stringify from "safe-stable-stringify"

import { ToolUse } from "../../shared/tools"

/**
 * 進んでいない繰り返しの段階。
 *
 * - `none`: 何もしない
 * - `nudge`: 道具の結果に「前と同じ結果。別の手を」と添える
 * - `replan`: 済んだことを示し、方針を立て直させる
 * - `stop`: 止める（自動操縦以外は利用者に聞き、自動操縦は作業を終える）
 */
export type RepetitionLevel = "none" | "nudge" | "replan" | "stop"

export interface RepetitionVerdict {
	level: RepetitionLevel
	/** 同じ状態で、同じ呼び出しが同じ結果を返した回数（今回を含む）。 */
	count: number
}

/** 何回目から各段階に入るか。手元の記録では、正しい作業で同じ組が出たのは最大 2 回だった。 */
export const REPETITION_THRESHOLDS = { nudge: 3, replan: 5, stop: 7 } as const

const hash = (text: string) => createHash("sha256").update(text).digest("hex")

/**
 * 進んでいない繰り返しを見つける。
 *
 * **繰り返しの定義。** 状態が同じまま、同じ呼び出し（名前と引数）が同じ結果を返したこと。
 * 状態は、この作業で書き換えたファイルの中身で表す（`noteFileState`）。書き換えて試験を
 * 走らせ直すのは前進なので数えない。書き換えて元に戻した場合は、状態も元に戻るので数える。
 *
 * 道具の種類では外さない。利用者が答えた時点で回数を数え直す（`reset`）ので、利用者の答えで
 * 結果が決まる道具（質問など）も、答えが返る前のエラーや、自動操縦の同じ自動の答えだけを数える。
 *
 * 以前は、名前と引数が同じ呼び出しが 3 回続いたら、結果を見ずに止めていた。正しい作業でも
 * 止まり、A・B・A・B と交互に回るループは捕まえられなかった。
 */
export class ToolRepetitionDetector {
	private readonly counts = new Map<string, number>()
	private readonly fileStates = new Map<string, string>()

	/**
	 * @param limit 連続ミスの上限の設定（`consecutiveMistakeLimit`）。0 以下は「上限なし」で、
	 *   このとき `stop` は返さない（注意と立て直しまでは行う）。
	 */
	constructor(private readonly limit: number = 3) {}

	/**
	 * 道具の結果が出た後に呼ぶ。数えた回数と、取るべき段階を返す。
	 */
	public record(toolUse: ToolUse, result: string): RepetitionVerdict {
		const key = hash(stringify([this.serializeCall(toolUse), this.stateFingerprint(), result]))
		const count = (this.counts.get(key) ?? 0) + 1
		this.counts.set(key, count)

		return { level: this.levelFor(count), count }
	}

	/**
	 * 作業が書き換えたファイルの、今の中身を記録する。消したファイルは `undefined`。
	 */
	public noteFileState(relPath: string, content: string | undefined): void {
		this.fileStates.set(relPath, content === undefined ? "" : hash(content))
	}

	/** この作業で書き換えたファイル（パスの順）。立て直しの知らせで、済んだことを示すのに使う。 */
	public changedFiles(): string[] {
		return [...this.fileStates.keys()].sort()
	}

	/**
	 * 回数を 0 に戻す。人が応答したら呼ぶ（Task.handleUserAskResponse）。
	 * 人が割り込んだ時点で、モデルの繰り返しはループではなくなる。
	 * ファイルの状態は消さない（状態そのものは人の応答で変わらない）。
	 */
	public reset(): void {
		this.counts.clear()
	}

	private levelFor(count: number): RepetitionLevel {
		if (count >= REPETITION_THRESHOLDS.stop && this.limit > 0) return "stop"
		if (count >= REPETITION_THRESHOLDS.replan) return "replan"
		if (count >= REPETITION_THRESHOLDS.nudge) return "nudge"
		return "none"
	}

	private stateFingerprint(): string {
		return stringify([...this.fileStates.entries()].sort(([a], [b]) => (a < b ? -1 : 1)))
	}

	/** 名前と引数を、キーの順に依らない文字列にする。 */
	private serializeCall(toolUse: ToolUse): string {
		const call: Record<string, unknown> = { name: toolUse.name, params: toolUse.params }
		if (toolUse.nativeArgs && Object.keys(toolUse.nativeArgs).length > 0) {
			call.nativeArgs = toolUse.nativeArgs
		}
		return stringify(call)
	}
}
