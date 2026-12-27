/**
 * 1 つの失敗の中身。連続ミスの上限に達したとき、モデルへの立て直しの知らせと画面の知らせに並べる。
 */
export interface MistakeRecord {
	/** 失敗したツールの名前。ツールを使わなかった返答では undefined。 */
	tool?: string
	/** モデルが渡した引数（要約。長いものは切る）。 */
	args?: string
	/** モデルへ返したエラーの文（要約。長いものは切る）。 */
	error: string
}

/** 覚えておく失敗の数の上限。上限の設定が大きくても、知らせが長くなりすぎないようにする。 */
export const MAX_RECENT_MISTAKES = 10

/**
 * Task の「tool 実行ミス」系 counter を凝集した collaborator。
 *
 * - `count`（旧 `consecutiveMistakeCount`）: 連続ミス回数の主 counter。各ツールが失敗で
 *   `count++`、成功で `count = 0` とする。0 に戻すと、覚えていた失敗の中身も捨てる。
 * - `limit`（旧 `consecutiveMistakeLimit`）: 立て直しを促すまでの回数。0 以下は上限なし。
 * - `recent`: 連続している失敗の中身（`noteFailure` で足す）。`checkMistakeLimit` が
 *   立て直しの知らせに並べる。
 * - `applyDiffMisses` / `editFileMisses`: apply_diff / edit_file の失敗回数をファイル別に追跡。
 *
 * checkMistakeLimit module が `count >= limit` の判定を行い、越えたらモデルへ立て直しの知らせを
 * 送り、`count = 0` に戻す。利用者には確認を出さず、何回送っても止めない。
 */
export class MistakeTracker {
	private _count = 0
	private readonly _recent: MistakeRecord[] = []
	readonly applyDiffMisses = new Map<string, number>()
	readonly editFileMisses = new Map<string, number>()

	constructor(public limit: number) {}

	get count(): number {
		return this._count
	}

	set count(value: number) {
		// 0 に戻したら（成功したか、立て直しの知らせを送ったら）、それまでの失敗の中身は捨てる。
		if (value === 0) this._recent.length = 0
		this._count = value
	}

	/** 連続している失敗の中身（古い順）。 */
	get recent(): readonly MistakeRecord[] {
		return this._recent
	}

	/** 失敗の中身を覚える。古いものから捨て、`MAX_RECENT_MISTAKES` 件までにする。 */
	noteFailure(record: MistakeRecord): void {
		this._recent.push(record)
		if (this._recent.length > MAX_RECENT_MISTAKES) this._recent.shift()
	}
}
