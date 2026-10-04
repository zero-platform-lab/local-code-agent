import { execa, ExecaError } from "execa"
import psTree from "ps-tree"
import process from "process"

import type { AgentTerminal } from "./types"
import { BaseTerminal } from "./BaseTerminal"
import { BaseTerminalProcess } from "./BaseTerminalProcess"
import { killDescendants } from "./killDescendants"

export class ExecaTerminalProcess extends BaseTerminalProcess {
	private terminalRef: WeakRef<AgentTerminal>
	private aborted = false
	private pid?: number
	/** execa が起動したシェルの PID。`pid` はコマンドの PID へ置き換わることがあるので別に持つ。 */
	private shellPid?: number
	private subprocess?: ReturnType<typeof execa>
	private pidUpdatePromise?: Promise<void>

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

			this.subprocess = execa({
				shell: BaseTerminal.getExecaShellPath() || true,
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
			})`${command}`

			this.pid = this.subprocess.pid
			this.shellPid = this.subprocess.pid

			// When using shell: true, the PID is for the shell, not the actual command
			// Find the actual command PID after a small delay
			if (this.pid) {
				this.pidUpdatePromise = new Promise<void>((resolve) => {
					setTimeout(() => {
						psTree(this.pid!, (err, children) => {
							if (!err && children.length > 0) {
								// Update PID to the first child (the actual command)
								const actualPid = parseInt(children[0].PID)
								if (!isNaN(actualPid)) {
									this.pid = actualPid
								}
							}
							resolve()
						})
					}, 100)
				})
			}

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

			this.emit("shell_execution_complete", { exitCode: 0 })
		} catch (error) {
			if (error instanceof ExecaError) {
				console.error(`[ExecaTerminalProcess#run] shell execution error: ${error.message}`)
				this.emit("shell_execution_complete", { exitCode: error.exitCode ?? 0, signalName: error.signal })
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
			// コマンドの PID を探している途中なら、終わるのを待つ（`pid` が決まってから止める）。
			if (this.pidUpdatePromise) {
				await this.pidUpdatePromise
			}

			if (this.shellPid) {
				try {
					await killDescendants(this.shellPid)
				} catch (error) {
					console.warn(
						`[ExecaTerminalProcess#abort] Failed to kill the processes under the shell ${this.shellPid}: ${error instanceof Error ? error.message : String(error)}`,
					)
				}
			}

			this.killShellAndCommand()
		})()
	}

	/** シェル（execa の subprocess）と、覚えている PID を止める。既に終わっていれば警告だけ出す。 */
	private killShellAndCommand() {
		if (this.subprocess) {
			try {
				this.subprocess.kill("SIGKILL")
			} catch (e) {
				console.warn(
					`[ExecaTerminalProcess#abort] Failed to kill subprocess: ${e instanceof Error ? e.message : String(e)}`,
				)
			}
		}

		// Kill the stored PID (which should be the actual command after our update)
		if (this.pid) {
			try {
				process.kill(this.pid, "SIGKILL")
			} catch (e) {
				console.warn(
					`[ExecaTerminalProcess#abort] Failed to kill process ${this.pid}: ${e instanceof Error ? e.message : String(e)}`,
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
