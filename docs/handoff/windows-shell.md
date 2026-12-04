# 引き継ぎ：コマンドを実行するシェルを、プロンプトとそろえる（Windows での確認）

2026-10-06 に書いた引き継ぎ書である。Windows で、エージェントのコマンドが毎回失敗する、区切り文字がおかしくなる、出力が文字化けしてやり直す、という指摘を受けて直した。直した内容のうち、PowerShell・`cmd.exe`・文字コードに関わる部分は Linux では確かめられない。Windows の実機で確かめてほしい。

## 何が起きていたか

- LLM に伝えるシェル（システムプロンプトの「Default Shell」）と、コマンドを実際に実行するシェルが食い違っていた。
    - プロンプト：VS Code の既定のプロファイル（`terminal.integrated.defaultProfile.windows`）。PowerShell を選んでいれば PowerShell と伝え、連結は `;`、`rm` ではなく `Remove-Item` を使うよう指示していた
    - 実行（既定の経路。シェル統合を使わない execa）：`shell: true`、つまり Node の既定の `cmd.exe`
    - その結果、PowerShell の書き方のコマンドを `cmd.exe` が実行して失敗し、LLM は `;` と `&&` を行き来してやり直していた
- 既定のプロファイルの設定が空のとき、拡張は `COMSPEC`（`cmd.exe`）までたどり着いていた。VS Code は空でも内部で PowerShell を選ぶので、VS Code のターミナルともずれていた
- 日本語の Windows では、出力が Shift_JIS（コードページ 932）になる。拡張は UTF-8 として読むので、日本語のエラーやファイル名が文字化けし、LLM が結果を読めずにやり直していた

## 直したこと（ブランチ `fix/one-shell-for-prompt-and-execution`）

- シェルは、VS Code が既定にしているもの（`vscode.env.shell`）を第一に使う（`src/utils/shell.ts` の `getShell`）
- 既定の経路（execa）も、`getShell` のシェルで実行する（`src/integrations/terminal/ExecaTerminalProcess.ts`）
- 出力を UTF-8 にそろえる（`src/integrations/terminal/shellInvocation.ts`）
    - PowerShell：`powershell.exe -NoLogo -NoProfile -NonInteractive -Command "<UTF-8 に切り替える前置き>; <コマンド>"` で起動する
    - `cmd.exe`：`chcp 65001` を実行した外側の `cmd.exe` から、内側の `cmd.exe` を起動して実行する。コマンドは環境変数 `AGENT_COMMAND` で渡す（ブランチ `fix/cmd-utf8-output`。#141 の「`chcp 65001>nul & ` を前に付ける」形は、内部コマンドの出力に適用されなかった）
- 別のディレクトリで実行するときは、`cd` を前に付けず、ツールの `cwd` を使うよう LLM に伝える

## 準備

[chat-ui-design.md](chat-ui-design.md) の「準備（clone から）」と同じ。clone 済みなら次だけでよい。

```bash
git fetch
git switch fix/cmd-utf8-output
pnpm install
```

開発ホスト（F5）で動かすのが早い。接続先は LAN の Ollama を使う。GPU の無いホスト（`qwen3-coder:30b`）では、長いリクエストの最初の応答に数分かかることがある。急ぐなら GPU のあるホスト（`qwen3-coder-next`）を使う。

設定の「シェル統合を使わない」は既定のまま（オン）にする。直した経路はこちらである。

## 確かめること

確かめるたびに、画面を撮って PR に貼る。

### 1. プロンプトに伝えるシェル

1. VS Code の設定で、`terminal.integrated.defaultProfile.windows` を**空**にする（既定のまま）
2. 拡張のモードの設定画面で「システムプロンプトのプレビュー」を開く
3. 「Default Shell:」が PowerShell（`…\WindowsPowerShell\v1.0\powershell.exe` など）になっていること。直す前は `cmd.exe` だった
    - Microsoft Store 版の PowerShell 7 なら、`…\AppData\Local\Microsoft\WindowsApps\…\pwsh.exe` などの場所が出る。#141 の時点では Store 版の場所を許可しておらず `cmd.exe` になった。#142 で許可した
    - `cmd.exe` になったら、拡張ホストのログに `[getShell] VS Code の既定のシェルが許可の一覧に無いため使わない:` の行があるかを見て、その場所を報告する

### 2. PowerShell の書き方のコマンドが通る

Agent（自律モードは Auto-Edit など、コマンドを承認できるもの）に、次をそのまま実行させる。

```
Get-ChildItem | Select-Object -First 3; Write-Output 終わり
```

- 失敗せずに終わり、出力の最後が「終わり」であること
- 「'Get-ChildItem' は、内部コマンドまたは外部コマンド…」のような `cmd.exe` のエラーが出ないこと

### 3. 日本語の出力が文字化けしない

次の 2 つを実行させる。

```
Get-Item 存在しないファイル.txt
```

```
git log -1 --format=%s
```

- 1 つ目：PowerShell の日本語のエラー（「パス … が存在しないため検出できません」など）が文字化けしないこと
- 2 つ目：このリポジトリの最新のコミットの件名（日本語）が文字化けしないこと

### 4. cmd.exe を選んだ場合

1. `terminal.integrated.defaultProfile.windows` を `Command Prompt` にする
2. 「システムプロンプトのプレビュー」で「Default Shell:」が `cmd.exe` になること
3. Agent に次の 3 つを 1 つずつ実行させる
    - `echo 日本語 && dir`：失敗しないこと。「日本語」と、`dir` の一覧のファイル名が文字化けしないこと。`dir` の見出しは英語（`Volume in drive E is …`）になる。コードページ 65001 では、Windows が見出しを英語で出すためで、不具合ではない
    - `echo "a & b" && echo 次`：`"a & b"` と `次` の 2 行が出ること（引用符の中の `&` で区切られないこと）
    - `echo x!y!z`：`x!y!z` がそのまま出ること（`!` が遅延展開で消えないこと）
4. 確かめたら、設定を元に戻す

### 5. 拡張ホストのログ

出力パネルの「拡張機能ホスト」（`exthost.log`）に、コマンドの実行に関わる `[error]` が出ていないこと。

## 結果の返し方

- 項目ごとに、通ったか、通らなかったかと、画面を PR に書く
- 通らなかった項目は、Agent の画面に出たコマンドと出力をそのまま貼る。文字化けしていれば、文字化けしたまま貼る（どの文字コードで読んだかの手がかりになる）

## 変えてはいけないところ

- **停止**（#121・#126・#127）：`ExecaTerminalProcess.abort` は、シェルの子孫を `killDescendants` で止めてからシェルを止める。起動の形（`execa(file, args)` か `shell` の指定か）を変えても、シェルの PID を `pid` に持つことは変えない
- **承認の判定**（#135・#138）：コマンドの連結の区切り方は `src/shared/parse-command.ts` が持つ。シェルを変えても判定は変わらない
