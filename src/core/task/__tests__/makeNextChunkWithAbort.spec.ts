import { describe, it, expect, vi } from "vitest"

import { makeNextChunkWithAbort } from "../makeNextChunkWithAbort"

describe("makeNextChunkWithAbort", () => {
	it("controller が無ければ素の iterator.next() をそのまま返す", async () => {
		const iterator = { next: vi.fn(async () => ({ done: true, value: undefined })) }
		const next = makeNextChunkWithAbort(iterator as never, () => undefined)

		await expect(next()).resolves.toEqual({ done: true, value: undefined })
		expect(iterator.next).toHaveBeenCalledTimes(1)
	})

	it("controller があり未 abort なら chunk を返す", async () => {
		const controller = new AbortController()
		const iterator = { next: async () => ({ done: false, value: "X" }) }
		const next = makeNextChunkWithAbort(iterator as never, () => controller)

		await expect(next()).resolves.toEqual({ done: false, value: "X" })
	})

	it("呼び出し時点で既に abort 済みなら即 reject する", async () => {
		const controller = new AbortController()
		controller.abort()
		// next() は解決しない（race が abort 側で reject するのを確認）
		const iterator = { next: () => new Promise<never>(() => {}) }
		const next = makeNextChunkWithAbort(iterator as never, () => controller)

		await expect(next()).rejects.toThrow("Request cancelled by user")
	})

	it("待機中に abort されたら race が reject する", async () => {
		const controller = new AbortController()
		const iterator = { next: () => new Promise<never>(() => {}) }
		const next = makeNextChunkWithAbort(iterator as never, () => controller)

		const pending = next()
		controller.abort()

		await expect(pending).rejects.toThrow("Request cancelled by user")
	})

	it("chunk が正常に解決したら abort リスナを外す（長ストリームでの蓄積を防ぐ）", async () => {
		const controller = new AbortController()
		const removeSpy = vi.spyOn(controller.signal, "removeEventListener")
		const iterator = { next: async () => ({ done: false, value: "X" }) }
		const next = makeNextChunkWithAbort(iterator as never, () => controller)

		await next()
		// nextPromise.finally は microtask なので settle を待つ
		await new Promise((r) => setTimeout(r, 0))

		expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function))
	})

	it("controller は呼び出しごとに取り直す（途中差し替えに追従）", async () => {
		const iterator = { next: vi.fn(async () => ({ done: false, value: "Y" })) }
		// 1 回目は controller 無し、2 回目は未 abort の controller を返す
		const controllers: Array<AbortController | undefined> = [undefined, new AbortController()]
		let call = 0
		const next = makeNextChunkWithAbort(iterator as never, () => controllers[call++])

		await expect(next()).resolves.toEqual({ done: false, value: "Y" })
		await expect(next()).resolves.toEqual({ done: false, value: "Y" })
		expect(iterator.next).toHaveBeenCalledTimes(2)
	})
})

describe("makeNextChunkWithAbort — 受信の失敗", () => {
	it("受信が失敗しても、受け止められない例外を残さない（後片付けの Promise も受け止める）", async () => {
		const unhandled = vi.fn()
		process.on("unhandledRejection", unhandled)
		try {
			const controller = new AbortController()
			const iterator = { next: () => Promise.reject(new Error("stream broke")) }
			const next = makeNextChunkWithAbort(iterator as never, () => controller)

			await expect(next()).rejects.toThrow("stream broke")
			// 受け止められない例外は、マイクロタスクが流れた後に報告される
			await new Promise((resolve) => setTimeout(resolve, 20))

			expect(unhandled).not.toHaveBeenCalled()
		} finally {
			process.off("unhandledRejection", unhandled)
		}
	})

	it("受信が終わったら、中止の見張りを外す（成功でも失敗でも）", async () => {
		for (const outcome of ["resolve", "reject"] as const) {
			const controller = new AbortController()
			const remove = vi.spyOn(controller.signal, "removeEventListener")
			const iterator = {
				next: () =>
					outcome === "resolve"
						? Promise.resolve({ done: false, value: "X" })
						: Promise.reject(new Error("x")),
			}
			const next = makeNextChunkWithAbort(iterator as never, () => controller)

			await next().catch(() => undefined)
			await Promise.resolve()

			expect(remove).toHaveBeenCalledWith("abort", expect.any(Function))
		}
	})
})
