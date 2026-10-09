// npx vitest run core/webview/__tests__/ClineProvider.createTask.start.spec.ts
//
// createTask はタスクを待たずに始める（待つと、タスクが終わるまで戻らない）。始めたタスクの失敗を
// ここで受け止めること。受け止めないと、タスクを止めたときの「task aborted」が、受け止められない
// 例外として拡張ホストに残る。Task のコンストラクタで始める場合（Task.ts）と同じ扱いにする。

import { describe, it, expect, vi, afterEach } from "vitest"

import { ClineProvider } from "../ClineProvider"
import * as ProfileValidatorMod from "../../../shared/ProfileValidator"

function makeProvider(task: { taskId: string; abort: boolean; start: () => Promise<void> }) {
	return {
		taskStack: { getRoot: () => undefined, size: 0 },
		getState: vi.fn().mockResolvedValue({ apiConfiguration: { apiProvider: "openai" } }),
		removeClineFromStack: vi.fn().mockResolvedValue(undefined),
		addClineToStack: vi.fn().mockResolvedValue(undefined),
		log: vi.fn(),
		setValues: vi.fn(),
		providerSettingsManager: { getModeConfigId: vi.fn(), listConfig: vi.fn() },
		taskFactory: () => task,
		contextProxy: { setValue: vi.fn(), getValue: vi.fn() },
	} as unknown as ClineProvider
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("createTask - 待たずに始めたタスクの失敗", () => {
	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("止めていないのに始められなかったら、ログに出す", async () => {
		vi.spyOn(ProfileValidatorMod.ProfileValidator, "isProfileAllowed").mockReturnValue(true)
		const log = vi.spyOn(console, "error").mockImplementation(() => {})
		const error = new Error("boom")
		const task = { taskId: "t1", abort: false, start: vi.fn().mockRejectedValue(error) }

		await (ClineProvider.prototype as any).createTask.call(makeProvider(task), "hi")
		await flush()

		expect(log).toHaveBeenCalledWith("[Task#t1] failed to start:", error)
	})

	it("止めたことによる失敗は、ログに出さない（ふつうの流れ）", async () => {
		vi.spyOn(ProfileValidatorMod.ProfileValidator, "isProfileAllowed").mockReturnValue(true)
		const log = vi.spyOn(console, "error").mockImplementation(() => {})
		const task = { taskId: "t2", abort: true, start: vi.fn().mockRejectedValue(new Error("task aborted")) }

		await (ClineProvider.prototype as any).createTask.call(makeProvider(task), "hi")
		await flush()

		expect(log).not.toHaveBeenCalled()
	})
})
