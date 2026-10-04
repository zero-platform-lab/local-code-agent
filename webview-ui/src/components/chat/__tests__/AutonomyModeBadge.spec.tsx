import { render, screen, fireEvent } from "@/utils/test-utils"
import { vscode } from "@/utils/vscode"

import { AutonomyModeBadge } from "../AutonomyModeBadge"

vi.mock("@/utils/vscode", () => ({
	vscode: { postMessage: vi.fn() },
}))

vi.mock("@/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({
		t: (key: string, options?: Record<string, string>) => (options?.mode ? `${key}:${options.mode}` : key),
	}),
}))

// Controlled by each test.
let mockAutonomyMode: string | undefined = "manual"
vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({ autonomyMode: mockAutonomyMode }),
}))

const open = () => fireEvent.click(screen.getByTestId("autonomy-mode-badge"))

describe("AutonomyModeBadge", () => {
	beforeEach(() => {
		vi.mocked(vscode.postMessage).mockClear()
	})

	it("renders the current mode label", () => {
		mockAutonomyMode = "auto"
		render(<AutonomyModeBadge />)
		expect(screen.getByTestId("autonomy-mode-badge")).toHaveTextContent("chat:autonomy.auto")
	})

	it("falls back to manual when mode is undefined", () => {
		mockAutonomyMode = undefined
		render(<AutonomyModeBadge />)
		expect(screen.getByTestId("autonomy-mode-badge")).toHaveTextContent("chat:autonomy.manual")
	})

	// 以前は押すたびに次のモードへ切り替わり、目的のモードまで途中のモードを通っていた。
	it("押してもモードは変わらず、5 つのモードの一覧を説明付きで開く", () => {
		mockAutonomyMode = "manual"
		render(<AutonomyModeBadge />)

		open()

		expect(vscode.postMessage).not.toHaveBeenCalled()
		const options = screen.getAllByRole("option")
		expect(options.map((option) => option.dataset.testid)).toEqual([
			"autonomy-mode-option-manual",
			"autonomy-mode-option-autoEdit",
			"autonomy-mode-option-auto",
			"autonomy-mode-option-autopilot",
			"autonomy-mode-option-plan",
		])
		expect(screen.getByTestId("autonomy-mode-option-autopilot")).toHaveTextContent(
			"chat:autonomy.description.autopilot",
		)
	})

	it("いまのモードに印を付ける", () => {
		mockAutonomyMode = "plan"
		render(<AutonomyModeBadge />)

		open()

		expect(screen.getByTestId("autonomy-mode-option-plan")).toHaveAttribute("aria-selected", "true")
		expect(screen.getByTestId("autonomy-mode-option-manual")).toHaveAttribute("aria-selected", "false")
	})

	it("途中のモードを通らずに、選んだモードへ直接切り替えて一覧を閉じる", () => {
		mockAutonomyMode = "manual"
		render(<AutonomyModeBadge />)

		open()
		fireEvent.click(screen.getByTestId("autonomy-mode-option-plan"))

		expect(vscode.postMessage).toHaveBeenCalledTimes(1)
		expect(vscode.postMessage).toHaveBeenCalledWith({ type: "setAutonomyMode", autonomyMode: "plan" })
		expect(screen.queryByRole("option")).not.toBeInTheDocument()
	})

	it("いまのモードを選び直しても、何も送らずに閉じる", () => {
		mockAutonomyMode = "autoEdit"
		render(<AutonomyModeBadge />)

		open()
		fireEvent.click(screen.getByTestId("autonomy-mode-option-autoEdit"))

		expect(vscode.postMessage).not.toHaveBeenCalled()
		expect(screen.queryByRole("option")).not.toBeInTheDocument()
	})
})
