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

/** cmd.exe に、実行するコマンドを渡す環境変数の名前。 */
export const CMD_COMMAND_ENV = "AGENT_COMMAND"

/**
 * コマンドを起動する形。`shell` があればそのシェルにコマンドの文字列を渡し、無ければ `file` を
 * `args` で起動する。`env` は足す環境変数、`verbatim` は引数をそのまま並べる（Windows で Node が
 * 引用符を足さない）ことを表す。
 */
export type ShellInvocation =
	| { kind: "file"; file: string; args: string[]; env?: Record<string, string>; verbatim?: boolean }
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
 * `dir` へ移ってからコマンドを実行するための前置き。移れなければ、後ろのコマンドは実行しない。
 */
export function changeDirectoryPrefix(shell: string, dir: string): string {
	if (isPowerShell(shell)) {
		return `Set-Location -LiteralPath '${dir.replace(/'/g, "''")}' -ErrorAction Stop; `
	}
	if (isCmd(shell)) {
		return `cd /d "${dir}" && `
	}
	return `cd '${dir.replace(/'/g, "'\\''")}' && `
}

/**
 * `shell` でコマンドを実行する形を決める。
 *
 * - PowerShell：`-Command` で渡す。`shell` の指定で渡すと、Node は PowerShell に `-c` を渡すが、
 *   プロファイルを読み込み、出力の文字コードも変えられない。`-NoProfile` で余計な出力と待ち時間を
 *   避け、前置きで出力を UTF-8 にする
 * - cmd.exe：外側の cmd.exe で `chcp 65001` を実行してから、内側の cmd.exe でコマンドを実行する。
 *   出力がパイプのとき、cmd.exe の内部コマンド（`echo`・`dir`）は起動したときのコードページで
 *   書き、途中の `chcp` に従わない（Windows の実機で確認）。内側は 65001 で起動するので UTF-8 になる。
 *   コマンドは環境変数で渡し、外側では遅延展開（`!AGENT_COMMAND!`）で取り出す。遅延展開は
 *   `&` や `|` を読む処理の後に行われるので、コマンドの中の `&` を外側が区切りとして読まない。
 *   内側は遅延展開を切り（`/v:off`）、コマンドの中の `!` をふつうの文字として扱う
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
		const inner = `chcp 65001>nul & "${shell}" /d /v:off /s /c "!${CMD_COMMAND_ENV}!"`
		return {
			kind: "file",
			file: shell,
			args: ["/d", "/v:on", "/s", "/c", `"${inner}"`],
			env: { [CMD_COMMAND_ENV]: command },
			verbatim: true,
		}
	}
	return { kind: "shell", shell, command }
}
