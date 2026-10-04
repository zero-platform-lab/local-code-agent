// npx vitest run integrations/terminal/__tests__/killDescendants.spec.ts
//
// POSIX は本物のプロセスの木で確かめる（ps-tree と kill の解釈を模すと、本物との違いが
// 見えない）。Windows はこの機械で実行できないので、呼ぶコマンドと引数を固定する。

import { spawn, type ChildProcess } from "child_process"
import { describe, it, expect, vi, afterEach } from "vitest"

import { killDescendants } from "../killDescendants"

const isAlive = (pid: number) => {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

const waitUntil = async (condition: () => boolean, timeoutMs = 5_000) => {
	const startedAt = Date.now()
	while (!condition()) {
		if (Date.now() - startedAt > timeoutMs) throw new Error("timed out")
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
}

describe.skipIf(process.platform === "win32")("killDescendants（POSIX・本物のプロセス）", () => {
	let shell: ChildProcess | undefined

	afterEach(() => {
		shell?.kill("SIGKILL")
	})

	it("Ctrl+C を無視する孫まで止め、シェル自身は残す", async () => {
		// シェル → bash（SIGINT を無視）→ sleep。sleep も SIGINT の無視を引き継ぐ。
		shell = spawn("bash", ["-c", "bash -c 'trap \"\" INT; sleep 300' & echo $!; wait; sleep 300"], {
			stdio: ["ignore", "pipe", "ignore"],
		})
		const childPid = await new Promise<number>((resolve) =>
			shell!.stdout!.once("data", (data) => resolve(parseInt(String(data), 10))),
		)
		// 孫の sleep が起きるまで待つ。
		await waitUntil(() => isAlive(childPid))
		await new Promise((resolve) => setTimeout(resolve, 200))
		// SIGINT では止まらないことを確かめておく（ここが止まると、試験の前提が崩れる）。
		process.kill(childPid, "SIGINT")
		await new Promise((resolve) => setTimeout(resolve, 200))
		expect(isAlive(childPid)).toBe(true)

		await killDescendants(shell.pid!, "linux")

		await waitUntil(() => !isAlive(childPid))
		expect(isAlive(shell.pid!)).toBe(true)
	}, 15_000)

	it("一覧を取った後に終わった子があっても、残りを止めて例外にしない", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const kill = vi.spyOn(process, "kill")
		shell = spawn("bash", ["-c", "sleep 300 & sleep 300 & wait"], { stdio: "ignore" })
		await new Promise((resolve) => setTimeout(resolve, 300))
		// 1 つ目の kill は「もう居ない」で失敗させる。
		kill.mockImplementationOnce(() => {
			throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" })
		})

		await killDescendants(shell.pid!, "linux")

		expect(kill.mock.calls.filter(([, signal]) => signal === "SIGKILL")).toHaveLength(2)
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("ESRCH"))
		kill.mockRestore()
		warn.mockRestore()
	}, 15_000)

	it("ps を起動できなければ、捕まえられる例外にする（拡張ごと落とさない）", async () => {
		// ps-tree はここで、誰も捕まえられない例外を出していた。
		const path = process.env.PATH
		process.env.PATH = "/nonexistent"
		try {
			await expect(killDescendants(1, "linux")).rejects.toThrow(/ENOENT/)
		} finally {
			process.env.PATH = path
		}
	})
})

describe("killDescendants（POSIX・ps の解釈）", () => {
	it("孫まで、親から順にたどる。ほかの木と、読めない行は無視する", async () => {
		const kill = vi.spyOn(process, "kill").mockImplementation(() => true)
		const run = vi.fn(async () =>
			["    1    10", "   10    11", "   11    12", "    1    20", "   10    13", "garbage", ""].join("\n"),
		)

		await killDescendants(10, "linux", run)

		expect(run).toHaveBeenCalledWith("ps", ["-A", "-o", "ppid=,pid="])
		expect(kill.mock.calls).toEqual([
			[11, "SIGKILL"],
			[13, "SIGKILL"],
			[12, "SIGKILL"],
		])
		kill.mockRestore()
	})
})

describe("killDescendants（Windows）", () => {
	it("PowerShell で直下の子を一覧し、conhost を除いて、それぞれの木を taskkill で止める", async () => {
		const run = vi.fn(async (file: string) => (file === "powershell.exe" ? "101\r\n202\r\n\r\n" : ""))

		await killDescendants(42, "win32", run)

		expect(run).toHaveBeenNthCalledWith(1, "powershell.exe", [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`Get-CimInstance Win32_Process -Filter "ParentProcessId=42" | Where-Object { $_.Name -ne 'conhost.exe' } | ForEach-Object { $_.ProcessId }`,
		])
		expect(run).toHaveBeenNthCalledWith(2, "taskkill", ["/PID", "101", "/T", "/F"])
		expect(run).toHaveBeenNthCalledWith(3, "taskkill", ["/PID", "202", "/T", "/F"])
		expect(run).toHaveBeenCalledTimes(3)
	})

	it("1 つの taskkill が失敗しても、残りを止める", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const run = vi.fn(async (file: string, args: string[]) => {
			if (file === "powershell.exe") return "101\n202"
			if (args[1] === "101") throw new Error("access denied")
			return ""
		})

		await killDescendants(42, "win32", run)

		expect(run).toHaveBeenCalledWith("taskkill", ["/PID", "202", "/T", "/F"])
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("access denied"))
		warn.mockRestore()
	})
})
