import * as path from "path"

/**
 * PowerShell の出力を UTF-8 にする前置き。
 *
 * 日本語の Windows では、PowerShell と外部のコマンドの出力が Shift_JIS（コードページ 932）に
 * なる。拡張は UTF-8 として読むので、エラーメッセージやファイル名が文字化けし、モデルが結果を
 * 読めずにやり直していた。
 */
export const POWERSHELL_UTF8_PREFIX =
	"[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8;"

/** cmd.exe の出力を UTF-8 にする前置き（コードページ 65001）。 */
export const CMD_UTF8_PREFIX = "chcp 65001>nul & "

/** コマンドを起動する形。`shell` があればそのシェルにコマンドの文字列を渡し、無ければ `file` を `args` で起動する。 */
export type ShellInvocation =
	| { kind: "file"; file: string; args: string[] }
	| { kind: "shell"; shell: string; command: string }

function shellName(shell: string): string {
	return path.win32.basename(shell).toLowerCase()
}

export function isPowerShell(shell: string): boolean {
	return ["powershell.exe", "powershell", "pwsh.exe", "pwsh"].includes(shellName(shell))
}

export function isCmd(shell: string): boolean {
	return ["cmd.exe", "cmd"].includes(shellName(shell))
}

/**
 * `shell` でコマンドを実行する形を決める。
 *
 * - PowerShell：`-Command` で渡す。`shell` の指定で渡すと、Node は PowerShell に `-c` を渡すが、
 *   プロファイルを読み込み、出力の文字コードも変えられない。`-NoProfile` で余計な出力と待ち時間を
 *   避け、前置きで出力を UTF-8 にする
 * - cmd.exe：`shell` の指定で渡し、前置きで出力を UTF-8 にする
 * - それ以外（bash・zsh・sh など）：`shell` の指定で渡す
 */
export function buildShellInvocation(shell: string, command: string): ShellInvocation {
	if (isPowerShell(shell)) {
		return {
			kind: "file",
			file: shell,
			args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${POWERSHELL_UTF8_PREFIX}${command}`],
		}
	}
	if (isCmd(shell)) {
		return { kind: "shell", shell, command: `${CMD_UTF8_PREFIX}${command}` }
	}
	return { kind: "shell", shell, command }
}
