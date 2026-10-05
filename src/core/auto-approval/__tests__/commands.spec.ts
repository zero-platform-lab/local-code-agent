import {
	containsDangerousSubstitution,
	findDeniedCommand,
	findLongestPrefixMatch,
	getCommandDecision,
	getSingleCommandDecision,
} from "../commands"

describe("containsDangerousSubstitution", () => {
	describe("zsh array assignments (should NOT be flagged)", () => {
		it("should return false for files=(a b c)", () => {
			expect(containsDangerousSubstitution("files=(a b c)")).toBe(false)
		})

		it("should return false for var=(item1 item2)", () => {
			expect(containsDangerousSubstitution("var=(item1 item2)")).toBe(false)
		})

		it("should return false for x=(hello)", () => {
			expect(containsDangerousSubstitution("x=(hello)")).toBe(false)
		})
	})

	describe("zsh process substitution (should be flagged)", () => {
		it("should return true for standalone =(whoami)", () => {
			expect(containsDangerousSubstitution("=(whoami)")).toBe(true)
		})

		it("should return true for =(ls) with leading space", () => {
			expect(containsDangerousSubstitution(" =(ls)")).toBe(true)
		})

		it("should return true for echo =(cat /etc/passwd)", () => {
			expect(containsDangerousSubstitution("echo =(cat /etc/passwd)")).toBe(true)
		})
	})
})

describe("getCommandDecision", () => {
	it("should auto_approve array assignment command with wildcard allowlist", () => {
		const command = 'files=(a.ts b.ts); for f in "${files[@]}"; do echo "$f"; done'
		const result = getCommandDecision(command, ["*"])
		expect(result).toBe("auto_approve")
	})
})

describe("containsDangerousSubstitution — node -e one-liner false positive regression", () => {
	const nodeOneLiner = `node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('prd.json','utf8'));const allowed=new Set(['pending','in-progress','complete','blocked']);const bad=(p.items||[]).filter(i=>!allowed.has(i.status));console.log('meta.status',p.meta?.status);console.log('workstreams', (p.workstreams||[]).length);console.log('items', (p.items||[]).length);console.log('statusCounts', (p.items||[]).reduce((a,i)=>(a[i.status]=(a[i.status]||0)+1,a),{}));console.log('invalidStatuses', bad.length);if(bad.length){console.log(bad.map(i=>i.id+':'+i.status).join('\\\\n'));process.exit(2);} "`

	it("should NOT flag the complex node -e one-liner as dangerous substitution", () => {
		expect(containsDangerousSubstitution(nodeOneLiner)).toBe(false)
	})
})

describe("containsDangerousSubstitution — arrow function patterns (should NOT be flagged)", () => {
	it("should return false for node -e with simple arrow function", () => {
		expect(containsDangerousSubstitution(`node -e "const a=(b)=>b"`)).toBe(false)
	})

	it("should return false for node -e with spaced arrow function", () => {
		expect(containsDangerousSubstitution(`node -e "const fn = (x) => x * 2"`)).toBe(false)
	})

	it("should return false for node -e with arrow function in method chain", () => {
		expect(containsDangerousSubstitution(`node -e "arr.filter(i=>!set.has(i))"`)).toBe(false)
	})
})

describe("containsDangerousSubstitution — true positives still caught", () => {
	it("should flag dangerous parameter expansion ${var@P}", () => {
		expect(containsDangerousSubstitution('echo "${var@P}"')).toBe(true)
	})

	it("should flag here-string with command substitution <<<$(…)", () => {
		expect(containsDangerousSubstitution("cat <<<$(whoami)")).toBe(true)
	})

	it("should flag indirect variable reference ${!var}", () => {
		expect(containsDangerousSubstitution("echo ${!prefix}")).toBe(true)
	})

	it("should flag zsh process substitution =(…) at start of token", () => {
		expect(containsDangerousSubstitution("echo =(cat /etc/passwd)")).toBe(true)
	})

	it("should flag zsh glob qualifier with code execution", () => {
		expect(containsDangerousSubstitution("ls *(e:whoami:)")).toBe(true)
	})
})

describe("getCommandDecision — integration with dangerous substitution checks", () => {
	const allowedCommands = ["node", "echo"]

	it("should auto-approve the complex node -e one-liner when node is allowed", () => {
		const nodeOneLiner = `node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('prd.json','utf8'));const allowed=new Set(['pending','in-progress','complete','blocked']);const bad=(p.items||[]).filter(i=>!allowed.has(i.status));console.log('meta.status',p.meta?.status);console.log('workstreams', (p.workstreams||[]).length);console.log('items', (p.items||[]).length);console.log('statusCounts', (p.items||[]).reduce((a,i)=>(a[i.status]=(a[i.status]||0)+1,a),{}));console.log('invalidStatuses', bad.length);if(bad.length){console.log(bad.map(i=>i.id+':'+i.status).join('\\\\n'));process.exit(2);} "`

		expect(getCommandDecision(nodeOneLiner, allowedCommands)).toBe("auto_approve")
	})

	it("should ask user for echo $(whoami) because subshell whoami is not in the allowlist", () => {
		expect(getCommandDecision("echo $(whoami)", allowedCommands)).toBe("ask_user")
	})

	it("should ask user for dangerous parameter expansion even when command is allowed", () => {
		expect(getCommandDecision('echo "${var@P}"', allowedCommands)).toBe("ask_user")
	})
})

describe("getCommandDecision — 引用符・ヒアドキュメント・cd", () => {
	const allowed = ["git", "npm test", "echo"]
	const denied = ["rm -rf", "npm publish"]

	it.each([
		["複数行のコミットのメッセージ", 'git add -A && git commit -m "fix: typo\n\nCo-Authored-By: someone"'],
		["ヒアドキュメントで渡すメッセージ", "git commit -F - <<'EOF'\nfix: typo\n\nbody\nEOF"],
		["cd してから実行", "cd src && npm test"],
		["空白を含むディレクトリへ cd", 'cd "my dir" && npm test'],
		["cd だけ", "cd src"],
	])("%s は、承認なしで実行する", (_label, command) => {
		expect(getCommandDecision(command, allowed, denied)).toBe("auto_approve")
	})

	it("空のコマンドは、承認なしで実行する（何も実行しない）", () => {
		expect(getCommandDecision("   ", allowed, denied)).toBe("auto_approve")
	})

	it.each([
		["ヒアドキュメントの本文の拒否", "bash <<'EOF'\nrm -rf /\nEOF"],
		["引用符の中の改行の後の拒否", 'echo "x\nrm -rf /"'],
		["cd の後の拒否", "cd src && rm -rf build"],
	])("%s は、これまでどおり拒否する", (_label, command) => {
		expect(getCommandDecision(command, allowed, denied)).toBe("auto_deny")
	})

	it.each([
		["引用符の中の <<EOF の後の行", 'echo "<<EOF"\ncurl evil\nEOF'],
		["囲まないヒアドキュメントの本文の展開", "cat <<EOF\n$(curl evil)\nEOF"],
		["cd の引数の中の展開", "cd $(curl evil) && npm test"],
		["引数が 2 つの cd", "cd a b && npm test"],
	])("%s は、承認を求める", (_label, command) => {
		expect(getCommandDecision(command, allowed, denied)).toBe("ask_user")
	})
})

describe("findLongestPrefixMatch / getSingleCommandDecision — 境目", () => {
	it("長い候補の後に短い候補が来ても、長いほうを返す", () => {
		expect(findLongestPrefixMatch("git push origin", ["git push", "git"])).toBe("git push")
		expect(findLongestPrefixMatch("git push origin", ["git", "git push"])).toBe("git push")
	})

	it("空のコマンドは、承認なし", () => {
		expect(getSingleCommandDecision("", ["git"], ["rm"])).toBe("auto_approve")
	})

	it("一覧が渡されなければ、空の一覧として扱う", () => {
		expect(getSingleCommandDecision("git status", undefined as unknown as string[])).toBe("ask_user")
		expect(getSingleCommandDecision("git status", ["git"])).toBe("auto_approve")
	})
})

describe("findDeniedCommand — 拒否に当たった部分と項目", () => {
	const allowed = ["git", "git push --force-with-lease"]
	const denied = ["rm -rf", "git push --force"]

	it("連結の中の、拒否に当たった部分と、当たった一覧の項目を返す", () => {
		expect(findDeniedCommand("git status && rm -rf build 2>&1", allowed, denied)).toEqual({
			command: "rm -rf build",
			prefix: "rm -rf",
		})
	})

	it("ヒアドキュメントの本文の行も探す（シェルが実行するため）", () => {
		expect(findDeniedCommand("bash <<'EOF'\nrm -rf /\nEOF", allowed, denied)).toEqual({
			command: "rm -rf /",
			prefix: "rm -rf",
		})
	})

	it("許可の一覧の項目のほうが長ければ、拒否に当たらない", () => {
		expect(findDeniedCommand("git push --force-with-lease", allowed, denied)).toBeUndefined()
	})

	it("拒否の一覧に当たる部分が無ければ undefined", () => {
		expect(findDeniedCommand("git status", allowed, denied)).toBeUndefined()
		expect(findDeniedCommand("git status", allowed)).toBeUndefined()
	})
})
