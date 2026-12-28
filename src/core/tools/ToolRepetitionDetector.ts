import { createHash } from "crypto"
import stringify from "safe-stable-stringify"

import { DEFAULT_CONSECUTIVE_MISTAKE_LIMIT } from "@openai-agent/types"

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

/**
 * 何回目から各段階に入るか。手元の記録では、正しい作業で同じ組が出たのは最大 2 回だった。
 * 当初は 3・5・7 回目だったが、長い作業で正しい作業まで止まらないよう、利用者の判断で
 * 5・8・10 回目に広げた。
 */
export const REPETITION_THRESHOLDS = { nudge: 5, replan: 8, stop: 10 } as const

/**
 * 回数を数える範囲（直近に記録した呼び出しの数）。
 *
 * 以前は作業の最初から累計していた。0 に戻るのは人が答えたときだけなので、自動操縦の長い
 * 調べものでは、同じファイルを時間をおいて何度か読んで同じ中身が返るだけで作業を終えていた。
 *
 * 30 にした理由: 交互に回るループ（A・B）は 19 回目、3 つで回るループ（A・B・C）は 28 回目に、
 * 同じ組の 10 回目（停止）が来る。どちらも 30 回の中に収まるので止められる。20 では
 * 3 つで回るループが 7 回までしか届かず、止められない。
 * 30 回より離れて出た同じ組は、ループではなく偶然の重なりとみなして数えない。
 * 4 つで回るループは 30 回の中で 8 回に届き、立て直しを促すまでになる。
 */
export const REPETITION_WINDOW = 30

const hash = (text: string) => createHash("sha256").update(text).digest("hex")

/**
 * 進んでいない繰り返しを見つける。
 *
 * **繰り返しの定義。** 状態が同じまま、同じ呼び出し（名前と引数）が同じ結果を返したこと。
 * 状態は、この作業で書き換えたファイルの中身で表す（`noteFileState`）。書き換えて試験を
 * 走らせ直すのは前進なので数えない。書き換えて元に戻した場合は、状態も元に戻るので数える。
 *
 * 回数は、直近 `REPETITION_WINDOW` 回の呼び出しの中で、同じ組が出た数である。それより前の
 * 呼び出しは数えない。
 *
 * 道具の種類では外さない。利用者が答えた時点で回数を数え直す（`reset`）ので、利用者の答えで
 * 結果が決まる道具（質問など）も、答えが返る前のエラーや、自動操縦の同じ自動の答えだけを数える。
 *
 * 以前は、名前と引数が同じ呼び出しが 3 回続いたら、結果を見ずに止めていた。正しい作業でも
 * 止まり、A・B・A・B と交互に回るループは捕まえられなかった。
 */
export class ToolRepetitionDetector {
	/** 直近に記録した呼び出しの鍵（古い順）。長さは `window` を超えない。 */
	private readonly recent: string[] = []
	private readonly fileStates = new Map<string, string>()

	/**
	 * @param limit 連続ミスの上限の設定（`consecutiveMistakeLimit`）。0 以下は「上限なし」で、
	 *   このとき `stop` は返さない（注意と立て直しまでは行う）。
	 * @param window 回数を数える範囲（直近の呼び出しの数）。試験から差し替えるためにある。
	 */
	constructor(
		public readonly limit: number = DEFAULT_CONSECUTIVE_MISTAKE_LIMIT,
		public readonly window: number = REPETITION_WINDOW,
	) {}

	/**
	 * 道具の結果が出た後に呼ぶ。数えた回数と、取るべき段階を返す。
	 */
	public record(toolUse: ToolUse, result: string): RepetitionVerdict {
		const key = hash(stringify([this.serializeCall(toolUse), this.stateFingerprint(), result]))
		this.recent.push(key)
		if (this.recent.length > this.window) this.recent.shift()
		const count = this.recent.filter((seen) => seen === key).length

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
	 * 回数を 0 に戻す（直近の記録を消す）。人が応答したら呼ぶ（Task.handleUserAskResponse）。
	 * 人が割り込んだ時点で、モデルの繰り返しはループではなくなる。
	 * ファイルの状態は消さない（状態そのものは人の応答で変わらない）。
	 */
	public reset(): void {
		this.recent.length = 0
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
