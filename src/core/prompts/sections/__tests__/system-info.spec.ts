import os from "os"

// Mock the modules - must be hoisted before imports
vi.mock("os-name", () => ({
	default: vi.fn(),
}))

vi.mock("../../../../utils/shell", () => ({
	getShell: vi.fn(() => "/bin/bash"),
}))

import osName from "os-name"

const mockOsName = osName as unknown as ReturnType<typeof vi.fn>

/** OS の名前はモジュールが覚えておくので、試験ごとに読み込み直す。 */
async function loadSection() {
	vi.resetModules()
	return (await import("../system-info")).getSystemInfoSection
}

describe("getSystemInfoSection", () => {
	const mockCwd = "/test/workspace"
	const mockHomeDir = "/home/user"

	beforeEach(() => {
		mockOsName.mockReset()
		vi.spyOn(os, "homedir").mockReturnValue(mockHomeDir)
		vi.spyOn(os, "platform").mockReturnValue("linux" as any)
		vi.spyOn(os, "release").mockReturnValue("5.15.0")
	})

	afterEach(() => {
		vi.clearAllMocks()
	})

	it("should return system info with os-name when available", async () => {
		mockOsName.mockReturnValue("Ubuntu 22.04")
		const getSystemInfoSection = await loadSection()

		const result = getSystemInfoSection(mockCwd)

		expect(result).toContain("Operating System: Ubuntu 22.04")
		expect(result).toContain("Default Shell: /bin/bash")
		expect(result).toContain(`Home Directory: ${mockHomeDir}`)
		expect(result).toContain(`Current Workspace Directory: ${mockCwd}`)
	})

	it("should fallback to platform and release when os-name throws error", async () => {
		mockOsName.mockImplementation(() => {
			throw new Error("Command failed with ENOENT: powershell")
		})
		const getSystemInfoSection = await loadSection()

		const result = getSystemInfoSection(mockCwd)

		expect(result).toContain("Operating System: linux 5.15.0")
		expect(result).toContain("Default Shell: /bin/bash")
		expect(result).toContain(`Home Directory: ${mockHomeDir}`)
		expect(result).toContain(`Current Workspace Directory: ${mockCwd}`)
	})

	it("should handle Windows platform in fallback", async () => {
		mockOsName.mockImplementation(() => {
			throw new Error("Command failed with ENOENT: powershell")
		})
		vi.spyOn(os, "platform").mockReturnValue("win32" as any)
		vi.spyOn(os, "release").mockReturnValue("10.0.19043")
		const getSystemInfoSection = await loadSection()

		const result = getSystemInfoSection(mockCwd)

		expect(result).toContain("Operating System: win32 10.0.19043")
	})

	// Windows では os-name が wmic と PowerShell を同期に起動し、1 回に約 0.4 秒かかる。
	// システムプロンプトを作るたびに調べると、要求のたびに拡張ホストが止まる。
	it("OS の名前は最初の 1 回だけ調べる", async () => {
		mockOsName.mockReturnValue("Windows 11")
		const getSystemInfoSection = await loadSection()

		getSystemInfoSection(mockCwd)
		const second = getSystemInfoSection("/other")

		expect(mockOsName).toHaveBeenCalledTimes(1)
		expect(second).toContain("Operating System: Windows 11")
		expect(second).toContain("Current Workspace Directory: /other")
	})

	it("調べられなかったときも、失敗を繰り返さない", async () => {
		mockOsName.mockImplementation(() => {
			throw new Error("Command failed with ENOENT: powershell")
		})
		const getSystemInfoSection = await loadSection()

		getSystemInfoSection(mockCwd)
		const second = getSystemInfoSection(mockCwd)

		expect(mockOsName).toHaveBeenCalledTimes(1)
		expect(second).toContain("Operating System: linux 5.15.0")
	})

	it("シェルの指定があれば、既定のシェルではなく指定したシェルを伝える", async () => {
		mockOsName.mockReturnValue("Ubuntu 22.04")
		const getSystemInfoSection = await loadSection()
		// 読み込み直したので、同じ読み込みの BaseTerminal に指定する
		const { BaseTerminal } = await import("../../../../integrations/terminal/BaseTerminal")
		BaseTerminal.setExecaShellPath("/bin/zsh")

		expect(getSystemInfoSection(mockCwd)).toContain("Default Shell: /bin/zsh")
	})
})
