import { execa, ExecaError } from "execa"
import process from "process"

import type { AgentTerminal } from "./types"
import { BaseTerminal } from "./BaseTerminal"
import { BaseTerminalProcess } from "./BaseTerminalProcess"
import { killDescendants } from "./killDescendants"
import { buildShellInvocation } from "./shellInvocation"
import { getShell } from "../../utils/shell"

/** 利用者が止めたコマンドの終わり方。終了コードは無い。 */
const STOPPED = { exitCode: undefined, signalName: "SIGKILL" }

export class ExecaTerminalProcess extends BaseTerminalProcess {
	private terminalRef: WeakRef<AgentTerminal>
	private aborted = false
	/** execa が起動したシェルの PID。停止ではこの子孫を止める。 */
	private pid?: number
	private subprocess?: ReturnType<typeof execa>

	constructor(terminal: AgentTerminal) {
		super()

		this.terminalRef = new WeakRef(terminal)

		this.once("completed", () => {
			this.terminal.busy = false
		})
	}

	public get terminal(): AgentTerminal {
		const terminal = this.terminalRef.deref()

		if (!terminal) {
			throw new Error("Unable to dereference terminal")
		}

		return terminal
	}

	public override async run(command: string) {
		this.command = command

		try {
			this.isHot = true

			const options = {
				cwd: this.terminal.getCurrentWorkingDirectory(),
				all: true,
				// Ignore stdin to ensure non-interactive mode and prevent hanging
				stdin: "ignore",
				env: {
					...process.env,
					// Ensure UTF-8 encoding for Ruby, CocoaPods, etc.
					LANG: "en_US.UTF-8",
					LC_ALL: "en_US.UTF-8",
				},
			} as const

			// **プロンプトでモデルに伝えたシェルで実行する**（getShell）。以前は `shell: true`（Node の
			// 既定。Windows なら cmd.exe、Linux なら /bin/sh）で実行し、PowerShell や bash の書き方で
			// 書かれたコマンドが失敗していた。execaShellPath は、それを上書きする設定である。
			const invocation = buildShellInvocation(BaseTerminal.getExecaShellPath() || getShell(), command)
			this.subprocess =
				invocation.kind === "file"
					? execa(invocation.file, invocation.args, {
							...options,
							env: { ...options.env, ...invocation.env },
							windowsVerbatimArguments: invocation.verbatim,
						})
					: execa({ ...options, shell: invocation.shell })`${invocation.command}`

			// シェルの PID を持つ。コマンド本体の PID は探さない。以前は `ps-tree` で探していたが、
			// Windows では `wmic` を起動し、`wmic` の無い版ではコマンドを実行するたびに、
			// 誰も捕まえられない例外（spawn wmic.exe ENOENT）を拡張ホストに出していた。
			// 停止はシェルの子孫ごと止めるので、コマンド本体の PID は要らない。
			this.pid = this.subprocess.pid

			const rawStream = this.subprocess.iterable({ from: "all", preserveNewlines: true })

			// Wrap the stream to ensure all chunks are strings (execa can return Uint8Array)
			const stream = (async function* () {
				for await (const chunk of rawStream) {
					yield typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
				}
			})()

			this.terminal.setActiveStream(stream, this.pid)

			for await (const line of stream) {
				if (this.aborted) {
					break
				}

				this.fullOutput += line

				const now = Date.now()

				if (this.isListening && (now - this.lastEmitTime_ms > 500 || this.lastEmitTime_ms === 0)) {
					this.emitRemainingBufferIfListening()
					this.lastEmitTime_ms = now
				}

				this.startHotTimer(line)
			}

			if (this.aborted) {
				let timeoutId: NodeJS.Timeout | undefined

				const kill = new Promise<void>((resolve) => {
					console.log(`[ExecaTerminalProcess#run] SIGKILL -> ${this.pid}`)

					timeoutId = setTimeout(() => {
						try {
							this.subprocess?.kill("SIGKILL")
						} catch (_e) {
							// SIGKILL 送信の失敗は無視する（既に死んでいる可能性が高い）。
						}

						resolve()
					}, 5_000)
				})

				try {
					await Promise.race([this.subprocess, kill])
				} catch (error) {
					console.log(
						`[ExecaTerminalProcess#run] subprocess termination error: ${error instanceof Error ? error.message : String(error)}`,
					)
				}

				/* v8 ignore else -- 到達不能: timeoutId は直上の Promise の executor（同期に走る）で必ず入る。防御は残す */
				if (timeoutId) {
					clearTimeout(timeoutId)
				}
			}

			// 止めたコマンドを、終了コード 0（成功）として知らせない。画面の丸が緑になり、止めたのに
			// 成功したように見えていた。
			this.emit("shell_execution_complete", this.aborted ? STOPPED : { exitCode: 0 })
		} catch (error) {
			if (this.aborted) {
				this.emit("shell_execution_complete", STOPPED)
			} else if (error instanceof ExecaError) {
				console.error(`[ExecaTerminalProcess#run] shell execution error: ${error.message}`)
				// シグナルで終わったときは終了コードが無い。0 にすると成功に見える。
				this.emit("shell_execution_complete", {
					exitCode: error.signal ? undefined : (error.exitCode ?? 0),
					signalName: error.signal,
				})
			} else {
				console.error(
					`[ExecaTerminalProcess#run] shell execution error: ${error instanceof Error ? error.message : String(error)}`,
				)

				this.emit("shell_execution_complete", { exitCode: 1 })
			}
			this.subprocess = undefined
		}

		this.terminal.setActiveStream(undefined)
		this.emitRemainingBufferIfListening()
		this.stopHotTimer()
		this.emit("completed", this.fullOutput)
		this.emit("continue")
		this.subprocess = undefined
	}

	public override continue() {
		this.isListening = false
		this.removeAllListeners("line")
		this.emit("continue")
	}

	/**
	 * 実行中のコマンドを止める。シェルの子孫を先に止め、そのあとシェルを止める。
	 *
	 * **子孫を先に止める。** シェルを先に止めると、POSIX では子孫の親が付け替わり、
	 * シェルの子孫として見つけられなくなる。
	 *
	 * **`ps-tree` で子を探さない。** Windows では `wmic` に頼っており、`wmic` の無い
	 * Windows 11 では子を見つけられない。シェル（`cmd.exe /c`）だけが止まり、コマンドは
	 * 親の無いまま動き続けていた。`killDescendants` は PowerShell と `taskkill /T` を使う。
	 */
	public override abort() {
		this.aborted = true

		void (async () => {
			if (this.pid) {
				try {
					await killDescendants(this.pid)
				} catch (error) {
					console.warn(
						`[ExecaTerminalProcess#abort] Failed to kill the processes under the shell ${this.pid}: ${error instanceof Error ? error.message : String(error)}`,
					)
				}
			}

			this.killShell()
		})()
	}

	/** シェル（execa の subprocess）を止める。既に終わっていれば警告だけ出す。 */
	private killShell() {
		if (this.subprocess) {
			try {
				this.subprocess.kill("SIGKILL")
			} catch (e) {
				console.warn(
					`[ExecaTerminalProcess#abort] Failed to kill subprocess: ${e instanceof Error ? e.message : String(e)}`,
				)
			}
		}
	}

	public override hasUnretrievedOutput() {
		return this.lastRetrievedIndex < this.fullOutput.length
	}

	public override getUnretrievedOutput() {
		const output = this.fullOutput.slice(this.lastRetrievedIndex)
		let index = output.lastIndexOf("\n")

		if (index === -1) {
			return ""
		}

		index++
		this.lastRetrievedIndex += index

		// console.log(
		// 	`[ExecaTerminalProcess#getUnretrievedOutput] fullOutput.length=${this.fullOutput.length} lastRetrievedIndex=${this.lastRetrievedIndex}`,
		// 	output.slice(0, index),
		// )

		return output.slice(0, index)
	}

	private emitRemainingBufferIfListening() {
		if (!this.isListening) {
			return
		}

		const output = this.getUnretrievedOutput()

		if (output !== "") {
			this.emit("line", output)
		}
	}
}
