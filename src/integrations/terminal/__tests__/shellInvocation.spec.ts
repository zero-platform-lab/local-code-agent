// npx vitest run integrations/terminal/__tests__/shellInvocation.spec.ts

import { execa } from "execa"
import { existsSync } from "fs"

import { buildShellInvocation, CMD_COMMAND_ENV, isCmd, isPowerShell, POWERSHELL_UTF8_PREFIX } from "../shellInvocation"

describe("buildShellInvocation", () => {
	it.each([
		"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
		"C:\\Program Files\\PowerShell\\7\\pwsh.exe",
		"/usr/bin/pwsh",
	])("PowerShell（%s）は -Command で渡し、出力を UTF-8 にする", (shell) => {
		expect(buildShellInvocation(shell, "Get-ChildItem; Write-Output ok")).toEqual({
			kind: "file",
			file: shell,
			args: [
				"-NoLogo",
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				`${POWERSHELL_UTF8_PREFIX}Get-ChildItem; Write-Output ok`,
			],
		})
	})

	// 出力がパイプのとき、cmd.exe の内部コマンド（echo・dir）は起動時のコードページで書き、途中の
	// chcp に従わない（Windows の実機で確認）。chcp の後に起動した内側の cmd.exe で実行する。
	it("cmd.exe は、65001 にした外側の cmd.exe から内側の cmd.exe を起動し、コマンドは環境変数で渡す", () => {
		const shell = "C:\\Windows\\System32\\cmd.exe"
		const command = 'echo "a & b" && echo !x! && dir'

		expect(buildShellInvocation(shell, command)).toEqual({
			kind: "file",
			file: shell,
			args: ["/d", "/v:on", "/s", "/c", `"chcp 65001>nul & "${shell}" /d /v:off /s /c "!${CMD_COMMAND_ENV}!""`],
			// コマンドは文字列に埋め込まない。埋め込むと、引用符の中の & を外側の cmd.exe が区切りと読む。
			env: { [CMD_COMMAND_ENV]: command },
			verbatim: true,
		})
	})

	it.each(["/bin/bash", "/usr/bin/zsh", "/bin/sh", "C:\\Program Files\\Git\\bin\\bash.exe"])(
		"それ以外（%s）は、そのシェルにコマンドをそのまま渡す",
		(shell) => {
			expect(buildShellInvocation(shell, "ls && echo ok")).toEqual({
				kind: "shell",
				shell,
				command: "ls && echo ok",
			})
		},
	)

	it("名前は大文字・小文字と拡張子の有無を区別しない", () => {
		expect(isPowerShell("C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\PowerShell.EXE")).toBe(true)
		expect(isPowerShell("pwsh")).toBe(true)
		expect(isCmd("CMD.EXE")).toBe(true)
		expect(isCmd("cmd")).toBe(true)
		expect(isPowerShell("/bin/bash")).toBe(false)
		expect(isCmd("/bin/bash")).toBe(false)
	})
})

// 以前は shell: true（Linux なら /bin/sh）で実行していた。Ubuntu の /bin/sh は dash で、プロンプトで
// 伝えた bash の書き方（[[ … ]] など）が失敗した。本物のシェルで違いを確かめる。
describe.skipIf(process.platform === "win32" || !existsSync("/bin/bash"))("本物のシェルで実行する", () => {
	const run = async (shell: string, command: string) => {
		const invocation = buildShellInvocation(shell, command)
		if (invocation.kind !== "shell") throw new Error("unexpected")
		return execa({ shell: invocation.shell, reject: false })`${invocation.command}`
	}

	it("bash で実行すれば、bash の書き方が通る", async () => {
		const result = await run("/bin/bash", "[[ 1 == 1 ]] && echo ok")
		expect(result.stdout).toBe("ok")
	})

	it.skipIf(!existsSync("/bin/dash"))("dash で実行すると、同じコマンドが失敗する（食い違いの再現）", async () => {
		const result = await run("/bin/dash", "[[ 1 == 1 ]] && echo ok")
		expect(result.stdout).not.toBe("ok")
	})
})
