// npx vitest run src/components/common/__tests__/remarkHighlightValues.spec.tsx

import { render } from "@/utils/test-utils"

import MarkdownBlock from "../MarkdownBlock"

vi.mock("@src/utils/vscode", () => ({ vscode: { postMessage: vi.fn() } }))
vi.mock("@src/context/ExtensionStateContext", () => ({ useExtensionState: () => ({ theme: "dark" }) }))

const marks = (container: HTMLElement) =>
	[...container.querySelectorAll("mark.pii-restored")].map((mark) => mark.textContent)

describe("伏せ字から戻した値に色を付ける（FR-PII-19b）", () => {
	it("挙げた値に色を付ける。同じ値が何度出ても全部に付ける", () => {
		const { container } = render(
			<MarkdownBlock
				markdown={"鈴木一郎 と 高橋美咲 が来た。**鈴木一郎** は喜んだ。"}
				highlights={["鈴木一郎", "高橋美咲"]}
				highlightTitle="戻した値"
			/>,
		)

		expect(marks(container)).toEqual(["鈴木一郎", "高橋美咲", "鈴木一郎"])
		expect(container.querySelector("mark.pii-restored")).toHaveAttribute("title", "戻した値")
		// 太字の中でも色を付け、太字は保つ
		expect(container.querySelector("strong mark.pii-restored")).toHaveTextContent("鈴木一郎")
		expect(container.textContent).toContain("鈴木一郎 と 高橋美咲 が来た。")
	})

	it("値が重なるときは長いほうに付ける", () => {
		const { container } = render(<MarkdownBlock markdown="鈴木一郎さん" highlights={["鈴木", "鈴木一郎"]} />)

		expect(marks(container)).toEqual(["鈴木一郎"])
	})

	it("コードの中には付けない", () => {
		const { container } = render(
			<MarkdownBlock
				markdown={"`鈴木一郎` と\n\n```\n鈴木一郎\n```\n\nの外の 鈴木一郎"}
				highlights={["鈴木一郎"]}
			/>,
		)

		expect(marks(container)).toEqual(["鈴木一郎"])
	})

	it("正規表現の特殊な文字を含む値もそのまま探す。説明が無ければ title を付けない", () => {
		const { container } = render(
			<MarkdownBlock markdown="mail: a.b+c@example.com, abxbxc@exampleXcom" highlights={["a.b+c@example.com"]} />,
		)

		expect(marks(container)).toEqual(["a.b+c@example.com"])
		expect(container.querySelector("mark.pii-restored")).not.toHaveAttribute("title")
	})

	it("値が無い・空の値だけなら何もしない", () => {
		const none = render(<MarkdownBlock markdown="鈴木一郎" />)
		expect(marks(none.container)).toEqual([])

		const empty = render(<MarkdownBlock markdown="鈴木一郎" highlights={[""]} />)
		expect(marks(empty.container)).toEqual([])
	})
})
