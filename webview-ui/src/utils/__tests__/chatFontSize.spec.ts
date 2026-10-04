import { applyChatFontSize } from "../chatFontSize"

// VS Code が <html> の style に入れる値を模す。本物の webview と同じく inline style に置く。
const setVsCodeFontSize = (value: string | null) => {
	if (value === null) {
		document.documentElement.style.removeProperty("--vscode-font-size")
	} else {
		document.documentElement.style.setProperty("--vscode-font-size", value)
	}
}

const bodyFontSize = () => document.body.style.getPropertyValue("--vscode-font-size")

/** MutationObserver の通知は microtask で届く。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("applyChatFontSize", () => {
	let stop: (() => void) | undefined

	afterEach(() => {
		stop?.()
		stop = undefined
		setVsCodeFontSize(null)
		document.body.style.removeProperty("--vscode-font-size")
	})

	it("VS Code の文字より 1px 小さい値を body に入れる", () => {
		setVsCodeFontSize("13px")

		stop = applyChatFontSize()

		expect(bodyFontSize()).toBe("12px")
	})

	it("VS Code が文字の大きさを変えたら入れ直す", async () => {
		setVsCodeFontSize("13px")
		stop = applyChatFontSize()

		setVsCodeFontSize("16px")
		await flush()

		expect(bodyFontSize()).toBe("15px")
	})

	it("値が読めなくなったら、入れた値を外して VS Code の値に任せる", async () => {
		setVsCodeFontSize("13px")
		stop = applyChatFontSize()

		setVsCodeFontSize(null)
		await flush()

		expect(bodyFontSize()).toBe("")
	})

	it("1px 以下の値なら小さくしない（0 や負の大きさにしない）", () => {
		setVsCodeFontSize("1px")

		stop = applyChatFontSize()

		expect(bodyFontSize()).toBe("")
	})

	it("見張りをやめた後は、変わっても入れ直さない", async () => {
		setVsCodeFontSize("13px")
		applyChatFontSize()()

		setVsCodeFontSize("16px")
		await flush()

		expect(bodyFontSize()).toBe("12px")
	})
})
