import { execFile } from "child_process"

/** コマンドを実行して標準出力を返す。試験から差し替える。 */
export type RunFile = (file: string, args: string[]) => Promise<string>

const runFile: RunFile = (file, args) =>
	new Promise((resolve, reject) => {
		execFile(file, args, { windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
	})

/**
 * `ps` の一覧から、`rootPid` の子孫を親から順に返す。`ps-tree` は使わない。`ps` を
 * 起動できないときに、捕まえられない例外を出すためである。
 */
async function listDescendantsPosix(rootPid: number, run: RunFile): Promise<number[]> {
	const stdout = await run("ps", ["-A", "-o", "ppid=,pid="])
	const childrenOf = new Map<number, number[]>()
	for (const line of stdout.split("\n")) {
		const [ppid, pid] = line.trim().split(/\s+/).map(Number)
		if (!Number.isInteger(ppid) || !Number.isInteger(pid)) continue
		childrenOf.set(ppid, [...(childrenOf.get(ppid) ?? []), pid])
	}
	const descendants: number[] = []
	const queue = [rootPid]
	while (queue.length > 0) {
		for (const child of childrenOf.get(queue.shift()!) ?? []) {
			descendants.push(child)
			queue.push(child)
		}
	}
	return descendants
}

/**
 * シェル `rootPid` の子孫のプロセスを強制終了する。シェル自身は残す。
 *
 * VS Code のターミナルで動くコマンドは、Ctrl+C を無視することがある（`less`、Python の
 * 対話プロンプト、SIGINT を捕まえるプログラム）。ターミナルを閉じずにコマンドだけを
 * 止めるため、シェルではなくその子孫を止める。
 *
 * Windows では `ps-tree` が使う `wmic` が無い版があるため、PowerShell で直下の子を
 * 一覧し、`taskkill /T` でそれぞれの木を止める。`conhost.exe` は端末そのものなので除く。
 */
export async function killDescendants(
	rootPid: number,
	platform: NodeJS.Platform = process.platform,
	run: RunFile = runFile,
): Promise<void> {
	if (platform === "win32") {
		const stdout = await run("powershell.exe", [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`Get-CimInstance Win32_Process -Filter "ParentProcessId=${rootPid}" | Where-Object { $_.Name -ne 'conhost.exe' } | ForEach-Object { $_.ProcessId }`,
		])
		const children = stdout
			.split(/\s+/)
			.filter((pid) => /^\d+$/.test(pid))
			.map((pid) => parseInt(pid, 10))
		for (const pid of children) {
			await run("taskkill", ["/PID", String(pid), "/T", "/F"]).catch((error: unknown) =>
				console.warn(`[killDescendants] taskkill ${pid} failed: ${String(error)}`),
			)
		}
		return
	}

	for (const pid of await listDescendantsPosix(rootPid, run)) {
		try {
			process.kill(pid, "SIGKILL")
		} catch (error) {
			// 一覧を取った後に自分で終わったプロセスは、ここで ESRCH になる。
			console.warn(`[killDescendants] kill ${pid} failed: ${String(error)}`)
		}
	}
}
