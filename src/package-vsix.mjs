// platform を指定して VSIX を作る。
//
// **なぜ包みが要るのか。** `vsce package` は `vscode:prepublish`（`pnpm bundle --production`）
// を実行し直す。そのため `pnpm bundle --target=...` と書いても、束ね直しで指定が失われ、
// **いま動いている機械の platform のものが入る**。Windows 向けに作ったつもりで Linux の
// native が入る、という取り違えが実際に起きた。
//
// 環境変数なら prepublish にも届く。シェルの書き方が platform で変わらないよう、
// `node` から渡す。
//
// 作ったあと、**中身が指定した platform のものかを確かめる**。ここを見ないと、同じ
// 取り違えが黙って通る。

import { spawnSync } from "child_process"
import { existsSync, readFileSync, readdirSync } from "fs"
import path from "path"
import { fileURLToPath } from "url"

const here = path.dirname(fileURLToPath(import.meta.url))

const publish = process.argv.includes("--publish")

// **第 2 層のモデルを同梱する（`--with-model=<展開したモデルの置き場所>`）。** 外へ出られない
// 端末のための配布物。モデルは約 300 MB（VSIX で約 215 MB 増える）ので、同梱しない版と
// 分けて作り、名前の末尾に `-with-model` を付ける。照合は束ね方（`copyNerModel`）が行う。
const withModelArg = process.argv.find((one) => one.startsWith("--with-model="))
const modelDir = withModelArg ? path.resolve(withModelArg.slice("--with-model=".length)) : undefined
const targets = process.argv.filter((one) => one === "universal" || /^[a-z0-9]+-[a-z0-9]+$/.test(one))

// **platform を指さない作り方を許さない。**
//
// 指さないと、いま動いている機械の native だけが入る。ほかの platform で入れた人は、
// 第 2 層が黙って動かない（例外は `TaskPiiMasker` が握るので、画面には何も出ない）。
if (modelDir && (publish || targets.includes("universal"))) {
	// universal には native が入らず、第 2 層が動かない。店にも出さない（社内の配布物）。
	console.error("--with-model は platform を指した配布物にだけ使える（universal と --publish には使えない）。")
	process.exit(1)
}

if (targets.length === 0) {
	console.error(
		"使い方: node package-vsix.mjs <platform>-<arch> [<platform>-<arch> …] [--publish] [--with-model=<モデルの置き場所>]",
	)
	console.error("第 2 層の native を含むため、platform を指さずには作れない。")
	process.exit(1)
}

// **束ねる前に、VSIX に入る workspace のパッケージを作る。**
//
// - `esbuild.mjs` は `@openai-agent/build` の `dist` を読む。clone した直後は `dist` が無く、
//   作った後にソースが変わっても古いまま残る。
// - 画面（`webview-ui/build`）は、束ね方も `vsce` も作らない。作っていない機械で作ると、
//   画面の無い VSIX ができ、入れるとチャットが真っ白になる。
run(
	"pnpm",
	[
		"--filter",
		"@openai-agent/types",
		"--filter",
		"@openai-agent/build",
		"--filter",
		"@openai-agent/vscode-webview",
		"build",
	],
	process.env,
)

for (const target of targets) {
	buildOne(target)
}

/** 1 つ実行する。失敗したらそこで止める。 */
function run(command, args, env) {
	const result = spawnSync(command, args, { cwd: here, env, stdio: "inherit", shell: true })
	if (result.status !== 0) process.exit(result.status ?? 1)
}

function buildOne(target) {
	// 束ね直しにも届くよう、環境変数でも渡す（`vsce` が `vscode:prepublish` を実行し直す）。
	const env = { ...process.env, VSIX_TARGET: target, ...(modelDir ? { VSIX_WITH_MODEL: modelDir } : {}) }

	run("pnpm", ["bundle", "--production", `--target=${target}`], env)

	// **画面が入るかを、包む前に確かめる。** platform に関係なく要る。包んだ後に確かめると、
	// 画面の無い VSIX が `bin/` に残る。
	const webviewEntry = path.join(here, "webview-ui", "build", "assets", "index.js")
	if (!existsSync(webviewEntry)) {
		console.error(`\n${webviewEntry} が無い。画面の無い VSIX になる。`)
		process.exit(1)
	}

	run("mkdirp", ["../bin"], env)

	// `universal` は platform を指さずに作る。受け取り手を絞らない配布物になる。
	const forTarget = target === "universal" ? [] : ["--target", target]

	if (publish) {
		// **2 つの店へ出す。** 片方だけにすると、もう片方の利用者が古い版のままになる。
		run("vsce", ["publish", "--no-dependencies", ...forTarget], env)
		run("ovsx", ["publish", "--no-dependencies", ...forTarget], env)
	} else {
		const version = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8")).version
		const out = modelDir ? `../bin/openai-agent-${target}-with-model-${version}.vsix` : "../bin"
		run("vsce", ["package", "--no-dependencies", ...forTarget, "--out", out], env)
	}

	// `universal` には native が入らない。確かめる対象が無い。
	if (target === "universal") {
		console.log("\n確認: universal には native を入れていない（第 2 層は動かない）。")
		return
	}

	// **確かめる。** 束ね直しで platform が戻っていないか、写した実物から見る。
	//
	// **`unzip` に頼らない。** Windows には無いことが多く、無いと検査が黙って素通りする。
	// この取り違えが起きたのはまさに Windows 向けを作ったときなので、そこで効かない検査には
	// 意味が無い。VSIX の中身は `dist/` の写しなので、そちらを直接見る。
	const binDir = path.join(here, "dist", "node_modules", "onnxruntime-node", "bin", "napi-v6")
	if (!existsSync(binDir)) {
		console.error(`\n${binDir} が無い。第 2 層の実行の仕組みが同梱されていない。`)
		process.exit(1)
	}

	const platforms = readdirSync(binDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.flatMap((entry) =>
			readdirSync(path.join(binDir, entry.name), { withFileTypes: true })
				.filter((arch) => arch.isDirectory())
				.map((arch) => `${entry.name}-${arch.name}`),
		)

	if (platforms.length !== 1 || platforms[0] !== target) {
		console.error(`\n${target} を作ったつもりが、入っているのは ${platforms.join(", ") || "（無し）"} である。`)
		process.exit(1)
	}

	console.log(`\n確認: ${target} の実行の仕組みだけが入っている。`)

	// **検索に使う ripgrep も、指定した platform のものかを確かめる。** 入っていないと、
	// リモートの VS Code Server（ripgrep を持たない）で検索が毎回失敗する。
	const rgName = target.startsWith("win32-") ? "rg.exe" : "rg"
	const otherName = rgName === "rg" ? "rg.exe" : "rg"
	const rgDir = path.join(here, "dist", "bin")
	if (!existsSync(path.join(rgDir, rgName)) || existsSync(path.join(rgDir, otherName))) {
		console.error(`\n${rgDir} に ${target} の ${rgName} だけが入っていない。`)
		process.exit(1)
	}

	console.log(`確認: ${target} の ripgrep（${rgName}）が入っている。`)

	// **モデルを入れたつもりで入っていない、を防ぐ。** 束ね直しで消えていないかを写した実物から見る。
	if (modelDir) {
		const bundled = path.join(here, "dist", "ner-model")
		if (
			!existsSync(path.join(bundled, "SHA256SUMS")) ||
			!existsSync(path.join(bundled, "onnx", "model_quantized.onnx"))
		) {
			console.error(`\n${bundled} に第 2 層のモデルが入っていない。`)
			process.exit(1)
		}
		console.log(`確認: 第 2 層のモデルを同梱した（${bundled}）。`)
	}
}
