// npx vitest run services/ripgrep/__tests__/index.stop.spec.ts
//
// タスクを止めたら、検索の ripgrep も止まること。本物のプロセスで確かめる（spawn を模すと、
// signal を渡したかどうかしか分からず、プロセスが実際に止まるかは分からない）。
// ripgrep の代わりに、終わらないスクリプトを置く。

import { execFileSync } from "child_process"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"

const appRoot = vi.hoisted(() => ({ value: "" }))
vi.mock("vscode", () => ({
	env: {
		get appRoot() {
			return appRoot.value
		},
	},
}))

import { regexSearchFiles } from "../index"

const isRunning = (pattern: string) => {
	try {
		execFileSync("pgrep", ["-f", pattern])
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

describe.skipIf(process.platform === "win32")("regexSearchFiles: タスクの停止で ripgrep を止める", () => {
	// pgrep で、この試験が起こしたプロセスだけを探すための一意の秒数。
	const seconds = `3${Math.floor(Math.random() * 90_000) + 10_000}.5`

	beforeAll(async () => {
		appRoot.value = await fs.mkdtemp(path.join(os.tmpdir(), "rg-stop-"))
		const dir = path.join(
			appRoot.value,
			`node_modules/@vscode/ripgrep-universal/bin/${process.platform}-${process.arch}`,
		)
		await fs.mkdir(dir, { recursive: true })
		await fs.writeFile(path.join(dir, "rg"), `#!/bin/sh\nexec sleep ${seconds}\n`, { mode: 0o755 })
	})

	afterAll(async () => {
		await fs.rm(appRoot.value, { recursive: true, force: true })
	})

	it("止めると、ripgrep のプロセスが消え、検索は結果なしで返る", async () => {
		const stop = new AbortController()
		const search = regexSearchFiles("/repo", "/repo", "TODO", undefined, undefined, stop.signal)
		const error = vi.spyOn(console, "error").mockImplementation(() => {})
		await waitUntil(() => isRunning(`sleep ${seconds}`))

		stop.abort()

		await expect(search).resolves.toBe("No results found")
		await waitUntil(() => !isRunning(`sleep ${seconds}`))
		error.mockRestore()
	}, 15_000)
})
