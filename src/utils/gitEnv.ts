/**
 * simple-git 4 が `.env()` で受け付けない環境変数か。
 *
 * simple-git 4 は、`GIT_` で始まるすべての環境変数と、エディタ・ページャ・askpass を起動させ得る
 * 変数（`EDITOR`・`VISUAL`・`PAGER`・`PREFIX`・`SSH_ASKPASS`）を守る。親から引き継いだものは
 * 自分で取り除くが、`.env()` で明示的に渡したものは、`allowEnvironment` に名前が無いと操作ごと
 * 拒否する。親の環境変数をまるごと `.env()` に渡していたので、`EDITOR` があるだけで
 * チェックポイントもスキルの取得も失敗していた。大文字・小文字は区別しない（Windows の環境変数）。
 */
export function isGuardedGitEnvKey(key: string): boolean {
	const lower = key.toLowerCase()
	return lower.startsWith("git_") || GUARDED_NON_GIT_KEYS.has(lower)
}

const GUARDED_NON_GIT_KEYS = new Set(["editor", "visual", "pager", "prefix", "ssh_askpass"])

/** 守られる環境変数と、値の無い環境変数を除いた写しを返す。 */
export function withoutGuardedGitEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	const result: Record<string, string> = {}

	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined && !isGuardedGitEnvKey(key)) {
			result[key] = value
		}
	}

	return result
}
