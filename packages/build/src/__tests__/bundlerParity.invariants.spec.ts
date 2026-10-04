// npx vitest run src/__tests__/bundlerParity.invariants.spec.ts
//
// 2 つの束ね方の設定が、第 2 層について同じものを使っていることを固定する。
//
// **この試験を書いた理由。** `src/esbuild.mjs` にだけ第 2 層の設定を入れ、配布に使う
// `apps/vscode-internal/esbuild.mjs` を直し忘れた。片方では動くのに、配ったものでは
// 第 2 層が黙って動かない。例外は握られるので、画面には何も出ない。
//
// **最初は grep で揃っているかを見ていた。それは後追いでしかない。** 覚えていた型しか
// 見ないので、次のずれは通る。いまは設定そのものを `piiRuntimeBundle` へ切り出し、
// 両方がそれを呼ぶ形にしてある。ここで固定するのは「呼んでいること」だけでよい。

import * as os from "os"
import * as path from "path"
import { promises as fs } from "fs"

import { copyRipgrep, piiRuntimeBundle, ripgrepBundle } from "../esbuild.js"

const ROOT = path.resolve(__dirname, "../../../..")

const CONFIGS = ["src/esbuild.mjs", "apps/vscode-internal/esbuild.mjs"]

describe("束ね方の設定が同じものを使う", () => {
	it("設定は 2 つだけである", async () => {
		// 足りたら、この試験の一覧へ足す。足さないと同じ取りこぼしが起きる。
		const found: string[] = []
		const walk = async (at: string): Promise<void> => {
			for (const entry of await fs.readdir(at, { withFileTypes: true })) {
				if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "out") continue
				const full = path.join(at, entry.name)
				if (entry.isDirectory()) await walk(full)
				// **区切り文字を揃える。** 揃えないと Windows でだけ落ちる。
				else if (entry.name === "esbuild.mjs") found.push(path.relative(ROOT, full).split(path.sep).join("/"))
			}
		}
		for (const dir of ["src", "apps"]) await walk(path.join(ROOT, dir))

		expect(found.sort()).toEqual([...CONFIGS].sort())
	})

	it.each(CONFIGS)("%s は piiRuntimeBundle を使う", async (config) => {
		const source = await fs.readFile(path.join(ROOT, config), "utf8")

		// **語として当てる。** 部分一致だと、名前を変えたのに通ってしまう。
		expect(source).toMatch(/\bpiiRuntimeBundle\(/)
		expect(source).toMatch(/\bpii\.plugin\b/)
		expect(source).toMatch(/\.\.\.pii\.external\b/)
		expect(source).toMatch(/\bpii\.alias\b/)
	})

	it.each(CONFIGS)("%s は ripgrepBundle を使う", async (config) => {
		// 片方にだけ入れると、配ったものではリモートの検索が黙って失敗する。
		const source = await fs.readFile(path.join(ROOT, config), "utf8")

		expect(source).toMatch(/\bripgrepBundle\(/)
		expect(source).toMatch(/\bripgrep\.plugin\b/)
	})
})

describe("piiRuntimeBundle が返すもの", () => {
	const parts = (target?: string) =>
		piiRuntimeBundle({ srcDir: path.join(os.tmpdir(), "src"), distDir: path.join(os.tmpdir(), "dist"), target })

	it("native は束ねずに外へ出す", () => {
		// 束ねると相対の位置がずれて、実行ファイルが見つからない。
		expect(parts().external).toContain("onnxruntime-node")
	})

	it("画像用は代用に差し替える", () => {
		// 本物を同梱すると 16.5 MB 増える。中身は使わない。
		expect(parts().alias.sharp).toMatch(/build-stubs[/\\]sharp\.js$/)
	})

	it("写す処理を持つ", () => {
		expect(parts().plugin.name).toBe("copyOnnxRuntime")
	})
})

describe("copyRipgrep", () => {
	const srcDir = path.join(ROOT, "src")
	let distDir: string
	let log: ReturnType<typeof vi.spyOn>

	beforeEach(async () => {
		distDir = await fs.mkdtemp(path.join(os.tmpdir(), "copy-ripgrep-"))
		log = vi.spyOn(console, "log").mockImplementation(() => {})
	})

	afterEach(async () => {
		log.mockRestore()
		await fs.rm(distDir, { recursive: true, force: true })
	})

	it.each([
		["linux-x64", "rg"],
		["win32-x64", "rg.exe"],
	])("%s の rg だけを dist/bin へ写し、許諾も置く", async (target, binName) => {
		copyRipgrep(srcDir, distDir, target)

		expect((await fs.readdir(path.join(distDir, "bin"))).sort()).toEqual(["LICENSE-ripgrep", binName].sort())
		// 本物の実行ファイルである（数 MB ある）。
		expect((await fs.stat(path.join(distDir, "bin", binName))).size).toBeGreaterThan(1_000_000)
	})

	it("universal には入れない", async () => {
		copyRipgrep(srcDir, distDir, "universal")

		expect(await fs.readdir(distDir)).toEqual([])
	})

	it("platform の名前が合わなければ失敗にする", () => {
		// 写せないまま配ると、リモートで検索が黙って動かない。
		expect(() => copyRipgrep(srcDir, distDir, "alpine-x64")).toThrow(/alpine-x64 の ripgrep が/)
	})

	it("省略すると、いま動いている環境のものを写す", async () => {
		copyRipgrep(srcDir, distDir)

		const expected = process.platform === "win32" ? "rg.exe" : "rg"
		expect(await fs.readdir(path.join(distDir, "bin"))).toContain(expected)
	})

	it("監視中は、写してあれば飛ばす", async () => {
		const onEnd: (() => void)[] = []
		const bundle = ripgrepBundle({ srcDir, distDir, target: "linux-x64", watch: true })
		bundle.plugin.setup({ onEnd: (fn) => onEnd.push(fn) })

		expect(bundle.plugin.name).toBe("copyRipgrep")
		onEnd[0]!()
		await fs.rm(path.join(distDir, "bin", "rg"))
		onEnd[0]!()

		// 2 回目は bin/ があるので写し直さない。
		expect(await fs.readdir(path.join(distDir, "bin"))).toEqual(["LICENSE-ripgrep"])
	})

	it("監視でなければ毎回写す", async () => {
		const onEnd: (() => void)[] = []
		ripgrepBundle({ srcDir, distDir, target: "linux-x64" }).plugin.setup({ onEnd: (fn) => onEnd.push(fn) })

		onEnd[0]!()
		await fs.rm(path.join(distDir, "bin", "rg"))
		onEnd[0]!()

		expect(await fs.readdir(path.join(distDir, "bin"))).toContain("rg")
	})
})
