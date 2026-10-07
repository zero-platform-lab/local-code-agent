// npx vitest run src/i18n/__tests__/commandExecution.keys.spec.ts
//
// コマンドの行の丸の説明に使う文言が、両方の言語にあり、差し込む値の名前が合っていることを確かめる。
// 以前は "chat.commandExecution.exitStatus" と { exitStatus } で引いていて、翻訳されずにキーが出ていた。

import en from "../locales/en/chat.json"
import ja from "../locales/ja/chat.json"

describe.each([
	["en", en],
	["ja", ja],
])("%s の commandExecution", (_name, chat) => {
	it("exitStatus は {{exitCode}} を差し込む", () => {
		expect(chat.commandExecution.exitStatus).toContain("{{exitCode}}")
	})

	it("stopped がある", () => {
		expect(chat.commandExecution.stopped).toBeTruthy()
	})
})
