// npx vitest run integrations/terminal/__tests__/ExecaTerminalProcess.invariants.spec.ts
//
// ExecaTerminalProcess は execa 経由で **本物のサブプロセスを起動して制御する** 層。
// ここで固定する不変条件（事故が起きる側の経路）:
//   - abort / aborted で subprocess と PID・子プロセスが確実に kill され、放置されない
//   - kill が失敗しても（既に死んでいる等）握りつぶして先へ進む
//   - PID はシェルの PID のまま。子を探すために外部のコマンド（ps-tree → wmic）を起動しない
//   - ストリームが Uint8Array を返しても文字列化して壊れない
//   - 実行エラー（ExecaError / それ以外）が shell_execution_complete に必ず載る
//   - 破棄参照（WeakRef 切れ）は例外で気付ける
//
// **本物のプロセスは絶対に起動しない**: execa / killDescendants はモックし、process.kill は spy で
// 潰して実シグナルを一切飛ばさない。

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from "vitest"

// execa: タグ付きテンプレート呼び出しの結果（subprocess）をテストごとに差し替える。
// ExecaError クラスはモックとテスト側で同一参照を共有する必要があるため hoisted に置く
// （ExecaTerminalProcess.ts の `error instanceof ExecaError` を正しく踏ませるため）。
const execaState = vi.hoisted(() => {
	class ExecaError extends Error {
		exitCode?: number
		signal?: string
	}
	return {
		ExecaError,
		build: null as null | ((options: Record<string, unknown>, args: unknown[]) => unknown),
		options: [] as Array<Record<string, unknown>>,
		commands: [] as string[],
	}
})

vi.mock("execa", () => {
	const execa = vi.fn((options: Record<string, unknown>) => {
		execaState.options.push(options)
		return (_template: TemplateStringsArray, ...args: unknown[]) => {
			execaState.commands.push(String(args[0]))
			return execaState.build!(options, args)
		}
	})
	return { execa, ExecaError: execaState.ExecaError }
})

// killDescendants: 本物は PowerShell / ps を起動するので差し替える。呼ばれた順も記録する。
const killDescendants = vi.hoisted(() => vi.fn(async (_pid: number) => {}))
vi.mock("../killDescendants", () => ({ killDescendants }))

import { ExecaTerminalProcess } from "../ExecaTerminalProcess"
import type { AgentTerminal } from "../types"

// モックが返すのと同一の ExecaError クラス（instanceof を成立させる）。
const ExecaError = execaState.ExecaError

// --- subprocess の贋物ビルダー ----------------------------------------------

type SubprocessMode = "normal" | "hang" | "reject"

interface SubprocessConfig {
	pid?: number
	chunks?: Array<string | Uint8Array>
	/** iterable がスローする値（execa 実行エラーの模擬）。Error 以外も投げられる。 */
	throwError?: unknown
	/** aborted 経路での Promise.race の挙動。 */
	mode?: SubprocessMode
	/** mode="reject" のとき reject する値（Error 以外の分岐用）。 */
	rejectValue?: unknown
	kill?: (...args: unknown[]) => void
}

function makeSubprocess(config: SubprocessConfig = {}) {
	const { pid = 1000, chunks = ["out\n"], mode = "normal", kill = vi.fn() } = config
	const hasThrow = "throwError" in config
	const sub: Record<string, unknown> = {
		pid,
		kill,
		iterable: (_opts: unknown) =>
			(async function* () {
				if (hasThrow) {
					throw config.throwError
				}
				for (const chunk of chunks) {
					yield chunk
				}
			})(),
	}
	// aborted 経路の `await Promise.race([subprocess, kill])` を制御するため、
	// hang は解決しない thenable、reject は即 reject する thenable にする。
	if (mode === "hang") {
		sub.then = () => {}
	} else if (mode === "reject") {
		const value = "rejectValue" in config ? config.rejectValue : new Error("subprocess failed")
		sub.then = (_res: unknown, rej: (e: unknown) => void) => rej(value)
	}
	return sub
}

function makeTerminal(): AgentTerminal & { setActiveStream: ReturnType<typeof vi.fn> } {
	return {
		provider: "execa",
		id: 1,
		busy: false,
		running: false,
		getCurrentWorkingDirectory: vi.fn(() => "/test/cwd"),
		isClosed: vi.fn(() => false),
		runCommand: vi.fn(),
		setActiveStream: vi.fn(),
		shellExecutionComplete: vi.fn(),
		getProcessesWithOutput: vi.fn(() => []),
		getUnretrievedOutput: vi.fn(() => ""),
		getLastCommand: vi.fn(() => ""),
		cleanCompletedProcessQueue: vi.fn(),
	} as unknown as AgentTerminal & { setActiveStream: ReturnType<typeof vi.fn> }
}

let killSpy: MockInstance<typeof process.kill>

beforeEach(() => {
	execaState.build = (_o, _a) => makeSubprocess()
	execaState.options = []
	execaState.commands = []
	// 実シグナルを一切飛ばさない最後の砦。
	killSpy = vi.spyOn(process, "kill").mockImplementation(() => true)
})

afterEach(() => {
	killSpy.mockRestore()
	vi.useRealTimers()
	vi.clearAllMocks()
})

// --- terminal 参照 -----------------------------------------------------------

describe("ExecaTerminalProcess - terminal 参照", () => {
	it("WeakRef が切れていたら terminal 参照で例外を投げる", () => {
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { terminalRef: { deref: () => unknown } }).terminalRef = { deref: () => undefined }

		expect(() => proc.terminal).toThrow("Unable to dereference terminal")
	})
})

// --- ストリーム処理 ----------------------------------------------------------

describe("ExecaTerminalProcess - ストリーム処理", () => {
	it("Uint8Array のチャンクも文字列化して蓄積する", async () => {
		const encoded = new TextEncoder().encode("バイナリ chunk\n")
		execaState.build = () => makeSubprocess({ chunks: [encoded] })
		const proc = new ExecaTerminalProcess(makeTerminal())
		const completed = vi.fn()
		proc.on("completed", completed)

		await proc.run("echo bin")

		expect(completed).toHaveBeenCalledWith("バイナリ chunk\n")
	})

	it("PID はシェルの PID のまま。コマンド本体の PID は探さない", async () => {
		// 以前は ps-tree で探していた。Windows では wmic を起動し、wmic の無い版では
		// コマンドのたびに捕まえられない例外（spawn wmic.exe ENOENT）を出していた。
		execaState.build = () => makeSubprocess({ pid: 5000 })
		const proc = new ExecaTerminalProcess(makeTerminal())

		await proc.run("sleep 1")
		await new Promise((r) => setTimeout(r, 150))

		expect((proc as unknown as { pid: number }).pid).toBe(5000)
	})

	it("前回 emit から 500ms たっていなければ、次の行はまとめて後で送る", async () => {
		// 節流条件が偽になる側。時刻を止めたまま 2 行流す。
		vi.useFakeTimers()
		vi.setSystemTime(5000)
		execaState.build = () => makeSubprocess({ chunks: ["a\n", "b\n"] })
		const proc = new ExecaTerminalProcess(makeTerminal())
		const line = vi.fn()
		proc.on("line", line)

		await proc.run("echo ab")

		// 1 行目で即時に送り、2 行目は最後の送り残しとしてまとめて送る。
		expect(line).toHaveBeenCalledTimes(2)
		expect(line).toHaveBeenNthCalledWith(1, "a\n")
		expect(line).toHaveBeenNthCalledWith(2, "b\n")
	})

	it("前回 emit から 500ms 以上あくと再送スロットルを通す", async () => {
		// 節流条件 `now - lastEmitTime_ms > 500 || lastEmitTime_ms === 0` の左オペランドを踏む。
		// 1 チャンク目で lastEmitTime_ms を確定させ、2 チャンク目までに擬似時刻を進める。
		vi.useFakeTimers()
		vi.setSystemTime(0)
		execaState.build = () => {
			const sub = makeSubprocess()
			sub.iterable = () =>
				(async function* () {
					yield "a\n"
					vi.setSystemTime(1000)
					yield "b\n"
				})()
			return sub
		}
		const proc = new ExecaTerminalProcess(makeTerminal())
		const line = vi.fn()
		proc.on("line", line)

		await proc.run("echo ab")

		expect(line).toHaveBeenCalled()
		vi.useRealTimers()
	})
})

// --- 実行エラーの報告 --------------------------------------------------------

describe("ExecaTerminalProcess - 実行エラーの報告", () => {
	it("ExecaError は exitCode と signal を shell_execution_complete に載せる", async () => {
		const error = new ExecaError("boom")
		error.exitCode = 42
		error.signal = "SIGINT"
		execaState.build = () => makeSubprocess({ throwError: error })
		const proc = new ExecaTerminalProcess(makeTerminal())
		const complete = vi.fn()
		const completed = vi.fn()
		proc.on("shell_execution_complete", complete)
		proc.on("completed", completed)
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

		await proc.run("bad-cmd")

		// シグナルで終わったときは終了コードを載せない。0 や 42 にすると成功・失敗に見える。
		expect(complete).toHaveBeenCalledWith({ exitCode: undefined, signalName: "SIGINT" })
		// エラーでも completed / continue は必ず出す（呼び出し側を止めない）
		expect(completed).toHaveBeenCalled()
		consoleError.mockRestore()
	})

	it("シグナルの無い ExecaError は、終了コードをそのまま載せる", async () => {
		const error = new ExecaError("boom")
		error.exitCode = 42
		execaState.build = () => makeSubprocess({ throwError: error })
		const proc = new ExecaTerminalProcess(makeTerminal())
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

		await proc.run("bad-cmd")

		expect(complete).toHaveBeenCalledWith({ exitCode: 42, signalName: undefined })
		consoleError.mockRestore()
	})

	it("止めた後に ExecaError で終わっても、止めたものとして知らせる", async () => {
		const error = new ExecaError("killed")
		error.signal = "SIGKILL"
		execaState.build = () => makeSubprocess({ throwError: error })
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { aborted: boolean }).aborted = true
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

		await proc.run("sleep 100")

		expect(complete).toHaveBeenCalledWith({ exitCode: undefined, signalName: "SIGKILL" })
		expect(consoleError).not.toHaveBeenCalled()
		consoleError.mockRestore()
	})

	it("ExecaError で exitCode が無ければ 0 として扱う", async () => {
		const error = new ExecaError("boom-no-code")
		execaState.build = () => makeSubprocess({ throwError: error })
		const proc = new ExecaTerminalProcess(makeTerminal())
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

		await proc.run("bad-cmd")

		expect(complete).toHaveBeenCalledWith({ exitCode: 0, signalName: undefined })
		consoleError.mockRestore()
	})

	it("ExecaError 以外のエラーは exitCode 1 として扱う", async () => {
		execaState.build = () => makeSubprocess({ throwError: new Error("generic failure") })
		const proc = new ExecaTerminalProcess(makeTerminal())
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

		await proc.run("bad-cmd")

		expect(complete).toHaveBeenCalledWith({ exitCode: 1 })
		consoleError.mockRestore()
	})

	it("Error でない値が投げられても String 化して exitCode 1 を返す", async () => {
		// `error instanceof Error ? error.message : String(error)` の String 側を踏む
		execaState.build = () => makeSubprocess({ throwError: "just a string" })
		const proc = new ExecaTerminalProcess(makeTerminal())
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

		await proc.run("bad-cmd")

		expect(complete).toHaveBeenCalledWith({ exitCode: 1 })
		expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("just a string"))
		consoleError.mockRestore()
	})
})

// --- aborted 経路（ストリーム中断→kill） -------------------------------------

describe("ExecaTerminalProcess - aborted 経路", () => {
	it("aborted 済みならストリームを打ち切り、race で片付けて完了する", async () => {
		execaState.build = () => makeSubprocess({ chunks: ["a\n", "b\n"] })
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { aborted: boolean }).aborted = true
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {})

		await proc.run("sleep 100")

		// 打ち切ったので出力は溜まらない
		expect((proc as unknown as { fullOutput: string }).fullOutput).toBe("")
		expect(complete).toHaveBeenCalledWith({ exitCode: undefined, signalName: "SIGKILL" })
		consoleLog.mockRestore()
	})

	it("**subprocess が終わらなければ 5 秒後に SIGKILL を送る**", async () => {
		vi.useFakeTimers()
		const kill = vi.fn()
		execaState.build = () => makeSubprocess({ chunks: ["a\n"], mode: "hang", kill })
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { aborted: boolean }).aborted = true
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {})

		const runPromise = proc.run("sleep 100")
		await vi.advanceTimersByTimeAsync(5_000)
		await runPromise

		expect(kill).toHaveBeenCalledWith("SIGKILL")
		consoleLog.mockRestore()
	})

	it("5 秒後の SIGKILL が失敗しても握りつぶす", async () => {
		vi.useFakeTimers()
		const kill = vi.fn(() => {
			throw new Error("already dead")
		})
		execaState.build = () => makeSubprocess({ chunks: ["a\n"], mode: "hang", kill })
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { aborted: boolean }).aborted = true
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {})
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)

		const runPromise = proc.run("sleep 100")
		await vi.advanceTimersByTimeAsync(5_000)
		await runPromise

		expect(kill).toHaveBeenCalled()
		expect(complete).toHaveBeenCalledWith({ exitCode: undefined, signalName: "SIGKILL" })
		consoleLog.mockRestore()
	})

	it("race が reject しても完了処理は続ける", async () => {
		execaState.build = () => makeSubprocess({ chunks: ["a\n"], mode: "reject" })
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { aborted: boolean }).aborted = true
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {})
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)

		await proc.run("sleep 100")

		expect(complete).toHaveBeenCalledWith({ exitCode: undefined, signalName: "SIGKILL" })
		consoleLog.mockRestore()
	})

	it("race の reject 値が Error でなくても String 化して続ける", async () => {
		// 終了ログの `error instanceof Error ? ... : String(error)` の String 側を踏む
		execaState.build = () => makeSubprocess({ chunks: ["a\n"], mode: "reject", rejectValue: "boom-string" })
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { aborted: boolean }).aborted = true
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {})
		const complete = vi.fn()
		proc.on("shell_execution_complete", complete)

		await proc.run("sleep 100")

		expect(complete).toHaveBeenCalledWith({ exitCode: undefined, signalName: "SIGKILL" })
		expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining("boom-string"))
		consoleLog.mockRestore()
	})
})

// --- abort() -----------------------------------------------------------------

describe("ExecaTerminalProcess - abort()", () => {
	function primed(config?: SubprocessConfig) {
		const proc = new ExecaTerminalProcess(makeTerminal())
		const sub = makeSubprocess(config)
		;(proc as unknown as { subprocess: unknown }).subprocess = sub
		;(proc as unknown as { pid: number }).pid = 800
		return { proc, sub }
	}

	/** abort は非同期に止める。待つべきものが済むまで回す。 */
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

	it("**シェルの子孫を先に止め、そのあとシェルを止める**", async () => {
		const order: string[] = []
		killDescendants.mockImplementationOnce(async (pid: number) => {
			order.push(`descendants:${pid}`)
		})
		const kill = vi.fn(() => order.push("subprocess"))
		killSpy.mockImplementation((pid) => (order.push(`pid:${pid}`), true))
		const { proc } = primed({ kill })

		proc.abort()
		await settle()

		// 先にシェルを止めると、POSIX では子孫の親が付け替わって見つけられなくなる。
		// シェルの PID へ直接 kill は送らない。終わった後に同じ番号が別のプロセスに
		// 使い回されていると、無関係なプロセスを止めてしまう。
		expect(order).toEqual(["descendants:800", "subprocess"])
		expect(kill).toHaveBeenCalledWith("SIGKILL")
	})

	it.each([
		[new Error("powershell missing"), "powershell missing"],
		["string failure", "string failure"],
	])("子孫を止められなくても（%s）、警告してシェルは止める", async (error, text) => {
		killDescendants.mockRejectedValueOnce(error)
		const kill = vi.fn()
		const { proc } = primed({ kill })
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

		proc.abort()
		await settle()

		expect(warn).toHaveBeenCalledWith(expect.stringContaining(`processes under the shell 800: ${text}`))
		expect(kill).toHaveBeenCalledWith("SIGKILL")
		warn.mockRestore()
	})

	it("シェルの PID が無ければ子孫は探さず、シェルだけ止める", async () => {
		const kill = vi.fn()
		const { proc } = primed({ kill })
		;(proc as unknown as { pid?: number }).pid = undefined

		proc.abort()
		await settle()

		expect(killDescendants).not.toHaveBeenCalled()
		expect(kill).toHaveBeenCalledWith("SIGKILL")
	})

	it("subprocess も PID も無ければ何もしない", async () => {
		const proc = new ExecaTerminalProcess(makeTerminal())

		proc.abort()
		await settle()

		expect(killDescendants).not.toHaveBeenCalled()
		expect(killSpy).not.toHaveBeenCalled()
	})

	it("subprocess.kill が投げても警告して続行する", async () => {
		const kill = vi.fn(() => {
			throw new Error("subprocess already dead")
		})
		const { proc } = primed({ kill })
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

		proc.abort()
		await settle()

		expect(warn).toHaveBeenCalledWith(expect.stringContaining("Failed to kill subprocess: subprocess already dead"))
		warn.mockRestore()
	})

	it("kill が Error でない値を投げても String 化して握り潰す", async () => {
		const kill = vi.fn(() => {
			throw "subprocess-string-error"
		})
		const { proc } = primed({ kill })
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

		proc.abort()
		await settle()

		expect(warn).toHaveBeenCalledWith(expect.stringContaining("subprocess-string-error"))
		warn.mockRestore()
	})
})

// --- continue / hasUnretrievedOutput / emit ---------------------------------

describe("ExecaTerminalProcess - その他の制御", () => {
	it("continue はリスニングを止め line リスナを外して continue を出す", () => {
		const proc = new ExecaTerminalProcess(makeTerminal())
		const lineListener = vi.fn()
		const continueListener = vi.fn()
		proc.on("line", lineListener)
		proc.on("continue", continueListener)

		proc.continue()

		expect(continueListener).toHaveBeenCalled()
		expect((proc as unknown as { isListening: boolean }).isListening).toBe(false)
		// line リスナは除去されている
		proc.emit("line", "should-be-ignored")
		expect(lineListener).not.toHaveBeenCalled()
	})

	it("hasUnretrievedOutput は未取得インデックスと出力長を比較する", () => {
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { fullOutput: string }).fullOutput = "abc"
		;(proc as unknown as { lastRetrievedIndex: number }).lastRetrievedIndex = 0
		expect(proc.hasUnretrievedOutput()).toBe(true)
		;(proc as unknown as { lastRetrievedIndex: number }).lastRetrievedIndex = 3
		expect(proc.hasUnretrievedOutput()).toBe(false)
	})

	it("リスニングしていなければ残バッファは何も流さない", () => {
		const proc = new ExecaTerminalProcess(makeTerminal())
		;(proc as unknown as { isListening: boolean }).isListening = false
		const line = vi.fn()
		proc.on("line", line)
		;(proc as unknown as { emitRemainingBufferIfListening(): void }).emitRemainingBufferIfListening()

		expect(line).not.toHaveBeenCalled()
	})
})

// --- ps-tree を使わない ------------------------------------------------------

describe("ExecaTerminalProcess - 外部のコマンドで子を探さない", () => {
	it("ps-tree を読み込まず、依存にも持たない", async () => {
		// ps-tree は Windows で wmic を起動する。wmic の無い Windows 11 では、起動の失敗を
		// 誰も捕まえず、拡張ホストに例外（spawn wmic.exe ENOENT）を出していた。
		const fs = await import("fs/promises")
		const path = await import("path")
		const root = path.resolve(__dirname, "../../..")
		const source = await fs.readFile(path.join(root, "integrations/terminal/ExecaTerminalProcess.ts"), "utf8")
		const manifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"))

		expect(source).not.toMatch(/from\s+["']ps-tree["']/)
		expect(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })).not.toContain("ps-tree")
	})
})
