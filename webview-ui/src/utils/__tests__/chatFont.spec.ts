import { applyChatFont } from "../chatFont"

const bodyVar = (name: string) => document.body.style.getPropertyValue(name)

describe("applyChatFont", () => {
	afterEach(() => {
		document.body.style.removeProperty("--vscode-font-size")
		document.body.style.removeProperty("--vscode-font-family")
	})

	it("chat.fontSize と chat.fontFamily を、画面全体が使う変数として body に入れる", () => {
		applyChatFont({ fontSize: 13, fontFamily: "Noto Sans JP" })

		expect(bodyVar("--vscode-font-size")).toBe("13px")
		expect(bodyVar("--vscode-font-family")).toBe("Noto Sans JP")
	})

	it('書体の "default" は、VS Code の書体のまま（入れない）', () => {
		applyChatFont({ fontSize: 13, fontFamily: "default" })

		expect(bodyVar("--vscode-font-family")).toBe("")
	})

	// 設定を変えた後に、消した・既定に戻した場合。前の値を残さない。
	it("設定が無くなったら、入れた値を外して VS Code の値に任せる", () => {
		applyChatFont({ fontSize: 16, fontFamily: "Noto Sans JP" })

		applyChatFont({ fontSize: undefined, fontFamily: "" })

		expect(bodyVar("--vscode-font-size")).toBe("")
		expect(bodyVar("--vscode-font-family")).toBe("")
	})

	it.each([0, -1, Number.NaN])("大きさが %s なら入れない", (fontSize) => {
		applyChatFont({ fontSize })

		expect(bodyVar("--vscode-font-size")).toBe("")
	})

	it("空白だけの書体は入れない", () => {
		applyChatFont({ fontFamily: "  " })

		expect(bodyVar("--vscode-font-family")).toBe("")
	})
})
