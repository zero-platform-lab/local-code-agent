// npx vitest run utils/__tests__/gitEnv.spec.ts

import { simpleGit } from "simple-git"

import { isGuardedGitEnvKey, withoutGuardedGitEnv } from "../gitEnv"

describe("isGuardedGitEnvKey", () => {
	it.each(["GIT_DIR", "GIT_TERMINAL_PROMPT", "git_editor", "EDITOR", "Visual", "PAGER", "PREFIX", "SSH_ASKPASS"])(
		"%s は守られる",
		(key) => {
			expect(isGuardedGitEnvKey(key)).toBe(true)
		},
	)

	// GITHUB_TOKEN は git で始まるが GIT_ では始まらない。EDITOR_X は EDITOR を含むが同じ名前ではない。
	it.each(["PATH", "HOME", "GITHUB_TOKEN", "EDITOR_X", "LESS"])("%s は守られない", (key) => {
		expect(isGuardedGitEnvKey(key)).toBe(false)
	})
})

describe("withoutGuardedGitEnv", () => {
	it("守られる変数と、値の無い変数を除く", () => {
		expect(withoutGuardedGitEnv({ PATH: "/bin", EDITOR: "vim", GIT_DIR: "/x", EMPTY: undefined })).toStrictEqual({
			PATH: "/bin",
		})
	})
})

// simple-git 4 の約束を固定する。版が上がって守る変数が増えたら、ここが赤になる。
describe("simple-git 4 との約束", () => {
	const env = { ...process.env, EDITOR: "vim", VISUAL: "vim", PAGER: "less", GIT_DIR: "/nowhere" }

	it("守られる変数をそのまま .env() で渡すと、操作を拒否する", async () => {
		await expect(simpleGit().env(env).raw(["--version"])).rejects.toThrow(/environment guard|not permitted/)
	})

	it("withoutGuardedGitEnv を通せば、操作できる", async () => {
		await expect(simpleGit().env(withoutGuardedGitEnv(env)).raw(["--version"])).resolves.toMatch(/^git version/)
	})

	it("自分で足す GIT_ の変数は、allowEnvironment に名前を書けば渡せる", async () => {
		const git = simpleGit({ allowEnvironment: ["GIT_TERMINAL_PROMPT"] })
		await expect(
			git.env({ ...withoutGuardedGitEnv(env), GIT_TERMINAL_PROMPT: "0" }).raw(["--version"]),
		).resolves.toMatch(/^git version/)
	})
})
