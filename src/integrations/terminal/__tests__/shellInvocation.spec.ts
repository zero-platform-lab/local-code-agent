// npx vitest run integrations/terminal/__tests__/shellInvocation.spec.ts

import { execa } from "execa"
import { existsSync, mkdtempSync, rmSync } from "fs"
import os from "os"
import path from "path"

import {
	buildShellInvocation,
	changeDirectoryPrefix,
	CMD_COMMAND_ENV,
	isCmd,
	isPowerShell,
	POWERSHELL_UTF8_PREFIX,
} from "../shellInvocation"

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

describe("changeDirectoryPrefix", () => {
	it("PowerShell は Set-Location で移り、移れなければ止める。' は '' にする", () => {
		expect(changeDirectoryPrefix("C:\\Program Files\\PowerShell\\7\\pwsh.exe", "C:\\w\\it's")).toBe(
			"Set-Location -LiteralPath 'C:\\w\\it''s' -ErrorAction Stop; ",
		)
	})

	it("cmd.exe は cd /d で、ドライブもまたいで移る", () => {
		expect(changeDirectoryPrefix("C:\\Windows\\System32\\cmd.exe", "D:\\w\\a b")).toBe('cd /d "D:\\w\\a b" && ')
	})

	it("それ以外は cd で移る。' は '\\'' にする", () => {
		expect(changeDirectoryPrefix("/bin/bash", "/w/it's")).toBe("cd '/w/it'\\''s' && ")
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

	it("移る前置きは、' を含むディレクトリへ移り、移れなければ後ろのコマンドを実行しない", async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "it's "))
		try {
			const moved = await run("/bin/bash", `${changeDirectoryPrefix("/bin/bash", dir)}pwd`)
			expect(moved.stdout).toBe(dir)

			const failed = await run(
				"/bin/bash",
				`${changeDirectoryPrefix("/bin/bash", path.join(dir, "無い"))}echo ran`,
			)
			expect(failed.stdout).not.toContain("ran")
			expect(failed.exitCode).not.toBe(0)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it("bash で実行すれば、bash の書き方が通る", async () => {
		const result = await run("/bin/bash", "[[ 1 == 1 ]] && echo ok")
		expect(result.stdout).toBe("ok")
	})

	it.skipIf(!existsSync("/bin/dash"))("dash で実行すると、同じコマンドが失敗する（食い違いの再現）", async () => {
		const result = await run("/bin/dash", "[[ 1 == 1 ]] && echo ok")
		expect(result.stdout).not.toBe("ok")
	})
})
