import { t } from "../../i18n"

/**
 * 自動の判定で拒否した理由。利用者が「拒否」を押したのではない。
 *
 * 以前は理由を持たず、利用者が拒否したのと同じ扱いだった。画面には何も出ず、モデルには
 * 「The user denied this operation.」と返っていた。利用者もモデルも、なぜ拒否されたのかを
 * 知る手段が無かった。
 */
export type AutoDenyReason =
	/** コマンドの一部（`command`）が、拒否の一覧の項目（`prefix`）に当たった。 */
	| { kind: "deniedCommand"; command: string; prefix: string }
	/** Autopilot で、ワークスペースの外を読む・書く設定が無効。 */
	| { kind: "outsideWorkspace"; operation: "read" | "write" }
	/** Autopilot で、保護対象のファイルへの書き込みを許す設定が無効。 */
	| { kind: "protected" }
	/** Autopilot で、ツールの指示を解釈できなかった。 */
	| { kind: "unknownTool" }

/**
 * モデルへ返す説明（英語）。利用者の判断ではなく設定による自動の拒否であることと、その理由を
 * 伝える。拒否の一覧に当たったコマンドでは、同じ効果を持つ別のコマンドで回り道をしないよう
 * 伝える。拒否の一覧は前方一致なので、別の書き方ですり抜けられるためである。
 */
export function describeAutoDenyForModel(reason: AutoDenyReason): string {
	const lead = "This was denied automatically by the user's auto-approval settings, not by the user."
	switch (reason.kind) {
		case "deniedCommand":
			return `${lead} The command part "${reason.command}" matches "${reason.prefix}" on the denied-command list. Do not retry it, and do not work around the list with another command that has the same effect. If the operation is required, tell the user why and let them run it.`
		case "outsideWorkspace":
			return `${lead} ${reason.operation === "read" ? "Reading" : "Writing"} files outside the workspace is not allowed by the current settings. Work inside the workspace instead.`
		case "protected":
			return `${lead} Writing to protected files (configuration such as .agent rules and .vscode settings) is not allowed by the current settings.`
		case "unknownTool":
			return `${lead} The tool request could not be interpreted, so it was not run. Check the tool name and parameters.`
	}
}

/** 画面に出す説明（画面の言語）。 */
export function describeAutoDenyForUser(reason: AutoDenyReason): string {
	switch (reason.kind) {
		case "deniedCommand":
			return t("common:autoDeny.deniedCommand", { command: reason.command, prefix: reason.prefix })
		case "outsideWorkspace":
			return t(`common:autoDeny.outsideWorkspace.${reason.operation}`)
		case "protected":
			return t("common:autoDeny.protected")
		case "unknownTool":
			return t("common:autoDeny.unknownTool")
	}
}
