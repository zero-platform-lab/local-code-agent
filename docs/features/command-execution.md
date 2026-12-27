# コマンドの実行

LLM がターミナルでコマンドを実行し、その出力を受け取る経路である。ファイルの編集と
並んで、外部へ影響を及ぼす 2 つの操作の 1 つである。

## 目的

| 満たす要件                            | 内容                                                             |
| ------------------------------------- | ---------------------------------------------------------------- |
| `FR-CMD-01` `FR-CMD-02`               | コマンドを実行し、出力を受け取る。実行中の出力を後から追加で読む |
| `FR-CMD-03` `FR-CMD-03a` `FR-CMD-03b` | シェル統合による出力と終了コードの取得。使わない経路への切り替え |
| `FR-CMD-04` `FR-CMD-04a`              | 実行の上限の時間と、それを適用しないコマンドの指定               |
| `FR-CMD-05` `FR-CMD-06`               | 出力の表示量の上限と、使うシェルの指定                           |
| `FR-CMD-07`                           | 利用者がターミナルのコマンドを選んで説明または修正を依頼する     |

ユースケースは UC-06（コマンドを実行させ、出力を読ませる）。

### 扱わないもの

| 対象                       | どこにあるか                     |
| -------------------------- | -------------------------------- |
| 実行してよいコマンドの判定 | [approval.md](approval.md)       |
| コマンドの引数のパスの検査 | [file-access.md](file-access.md) |

## 方式

実装は `src/core/tools/ExecuteCommandTool.ts` と `src/integrations/terminal/`。

### 出力と終了コードはシェル統合から取る

VS Code のシェル統合を使うと、コマンドの開始と終了、および終了コードを取得できる。
統合が使えない環境のために、統合を使わない実行へ切り替える設定を持つ。

シェル統合の待機と、コマンドを発行するまでの遅延は、いずれも設定で変えられる。
どちらも環境ごとの差を吸収するためにある。

**開始と終了の事象は、コマンドが始めた実行のものだけを受け取る。** VS Code のターミナルでは、
コマンドの前後に別の実行が始まることがある。VS Code はプロンプトに入力が残っていると
判断すると、コマンドの前に自分で Ctrl+C を送り、それが 1 つの実行として届く。利用者がターミナルに打ったコマンドも
届く。以前はターミナルで次に始まった実行をコマンドのものと見なしていた。別の実行の終わりで
コマンドが終わったことになり、本物のコマンドは紐付かないまま動き続け、停止の操作も届かなかった。
いまは `executeCommand` が返した実行（`TerminalProcess.shellExecution`）と同じ実行だけを
受け取り、ほかは記録して捨てる（`TerminalRegistry` の `isOtherExecution`）。

### シェルの状態が引き継がれるかは、実行の経路で決まる

設定の「インラインターミナルを使用」（既定はオン）で、コマンドを実行する経路を選ぶ。

- **オン（既定）：** コマンドごとに新しいシェルを起動する。変数・環境変数・ディレクトリの
  移動・仮想環境の有効化は、次のコマンドに引き継がれない。標準入力は閉じるので、入力を待つ
  コマンドには答えられない
- **オフ：** VS Code のターミナルで実行し、タスクの間は空いているターミナルを使い続ける。
  状態は次のコマンドに引き継がれる。`cwd` を指定されたときだけ、先頭でそのディレクトリへ
  移る（`src/integrations/terminal/shellInvocation.ts` の `changeDirectoryPrefix`）。前の
  コマンドがまだ動いていれば、別のターミナルで実行するので、状態は引き継がれない

システムプロンプトは、この設定に合わせて書き分ける（`src/core/prompts/sections/capabilities.ts`）。
以前は設定によらず「VS Code のターミナルで実行するので対話的なコマンドも使える」「コマンドは
毎回新しいターミナルで実行される」と伝えていた。モデルは、引き継がれない変数を次のコマンドで
使って失敗し、引き継がれた結果を異常と解釈していた。

VS Code のターミナルでは、`git` がページャ（`less`）を起動し、出力に制御列が残っていた。
ターミナルに `GIT_PAGER=cat` を渡して止める。

### プロンプトで伝えたシェルで実行する

LLM に伝えるシェル（システムプロンプトの「Default Shell」と、連結の書き方の指示）と、
コマンドを実行するシェルを、同じ関数（`src/integrations/terminal/BaseTerminal.ts` の
`getCommandShell`）で決める。利用者の指定（`execaShellPath`）があればそれを、無ければ
VS Code の既定のシェル（`src/utils/shell.ts` の `getShell`）を使う。食い違うと、LLM が
書いたコマンドを別のシェルが実行して失敗する。`getShell` を直接呼ぶ箇所は試験で固定している
（`src/integrations/terminal/__tests__/commandShell.invariants.spec.ts`）。

- **シェルは VS Code が既定にしているもの（`vscode.env.shell`）を第一に使う。** 既定の
  プロファイル（`terminal.integrated.defaultProfile.*`）が空でも、VS Code は内部の決まりで
  シェルを選ぶ（Windows なら PowerShell）。設定の値だけを読むと、空のときに `COMSPEC`
  （`cmd.exe`）へ行き、VS Code のターミナルとずれていた。
  シェルは許可の一覧（`SHELL_ALLOWLIST`）に当たるものだけを使う。Microsoft Store 版の
  PowerShell 7 は場所にユーザー名と版の番号が入るので、形で判定する。一覧に当たらない
  シェルは、記録（`[getShell]`）を残して捨て、従来の決め方に進む。
- **シェル統合を使わない経路（execa）も、このシェルで実行する。** 以前は `shell: true`
  （Node の既定。Windows なら `cmd.exe`、Linux なら `/bin/sh`）で実行していた。LLM は
  PowerShell や bash の書き方で書くので、区切り文字（`;`）や `Remove-Item`、`[[ … ]]` が
  失敗し、LLM は書き方を変えてやり直していた。
- **使うシェルは、設定画面の「ターミナル」で指定できる**（`FR-CMD-06`、`execaShellPath`）。
  空にすると既定のシェルに戻る。保存した指定は、起動したときにも適用する。適用されるのはシェル統合を
  使わない経路（execa、既定）だけで、VS Code のターミナルは VS Code の既定のシェルで動く。
- **出力は UTF-8 にそろえる**（`src/integrations/terminal/shellInvocation.ts`）。日本語の
  Windows では、出力が Shift_JIS（コードページ 932）になり、拡張が UTF-8 として読むと
  文字化けしていた。PowerShell は `-Command` の前で出力の文字コードを UTF-8 に切り替え、
  `-NoProfile` で起動する。`cmd.exe` は、`chcp 65001` を実行した外側の `cmd.exe` から
  内側の `cmd.exe` を起動して実行する。出力がパイプのとき、`cmd.exe` の内部コマンド（`echo`・
  `dir`）は起動したときのコードページで書き、途中の `chcp` に従わないためである（Windows の
  実機で確認）。コマンドは環境変数（`AGENT_COMMAND`）で渡し、外側では遅延展開で取り出す。
  文字列に埋め込むと、引用符の中の `&` を外側の `cmd.exe` が区切りとして読む。
- 別のディレクトリで実行するときは、`cd` を前に付けず、`cwd` を指定するよう LLM に伝える。

### 終わらないコマンドはバックグラウンドで動かす

開発用のサーバーやファイルの監視のように、自分では終わらないコマンドがある。ツールは
既定ではコマンドが終わるまで待つので、そのまま実行するとタスクが先へ進まない。待つのを
やめる手段は、利用者が画面の「実行中も続行」を押すことだけであり、自動承認はこれを
押さない。

`execute_command` は `background` 引数を持つ。`true` のとき、ツールはコマンドを起動した
直後に結果を返し、コマンドは動かし続ける。LLM はそのまま次の作業へ進む。以後の出力は、
毎回の `environment_details` の「Actively Running Terminals」の欄で LLM へ届く。終わった
コマンドの残りの出力は「Inactive Terminals with Completed Process Output」の欄に出る。

`timeout` 引数は、ふつうは終わるが止まるかもしれないコマンドのためにある。指定した秒数を
過ぎると、`background` と同じくコマンドを動かしたまま結果を返す。どちらの場合も、
それまでの出力を結果に含める。

結果を返した後も動いているコマンドは、実行の ID（画面のコマンドの行が持つ ID）で
`src/integrations/terminal/backgroundCommands.ts` に記録する。画面のコマンドの行の停止
ボタンは、この ID を送ってそのコマンドを止める。タスクの停止と終了では、バックグラウンドの
コマンドを止めない。動いているサーバーを、次のタスクでも使えるようにするためである。

### 上限の時間には例外の一覧を持つ

ビルドや長いテストは上限を超える。コマンドの前方一致で上限を適用しない一覧を持ち、
利用者が指定する。

### 出力は先頭と末尾を残す

出力の全量を LLM へ返すと、1 回のコマンドでコンテキストウィンドウが埋まる。表示量の
上限は利用者が選ぶ。追加の出力が要るときは、専用のツールで読み直す。

## 制約

- 終了コードは、シェル統合が使える環境でのみ確実に取れる。
- 上限の時間の既定は 0 であり、上限を設けないことを表す。
- コマンドの実行は、ワークスペースのディレクトリを起点とする。

## 危険なところ

- **実行するコマンドは、LLM が組み立てた文字列である。** 読み込んだファイルの中身が
  そのまま指示として働くことがある。承認の判定は [approval.md](approval.md) が持つ。
- 上限を適用しない一覧は前方一致である。短い接頭辞を書くと、意図しないコマンドまで
  上限の外へ出る。
- **バックグラウンドのコマンドには、利用者が設定した上限の時間を適用しない。** 上限は
  ツールが結果を返すまでの間だけ数える。止める手段は、画面のコマンドの行の停止ボタンと、
  VS Code を閉じることである。

## 確かめ方

| 何を                                | どこで                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------- |
| 実行と出力の取得                    | `src/integrations/terminal/__tests__/TerminalProcess.spec.ts`             |
| 別の実行を受け取らないこと          | `src/integrations/terminal/__tests__/TerminalRegistry.invariants.spec.ts` |
| シェル統合を使わない経路            | `src/integrations/terminal/__tests__/ExecaTerminalProcess.spec.ts`        |
| シェルの種類ごとの起動の形          | `src/integrations/terminal/__tests__/shellInvocation.spec.ts`             |
| バックグラウンドで動かすこと        | `src/core/tools/__tests__/ExecuteCommandTool.invariants.spec.ts`          |
| 画面の停止ボタンで止めること        | `src/core/webview/__tests__/settingsMessageHandlers.spec.ts`              |
| VS Code の既定のシェルを使うこと    | `src/utils/__tests__/shell.spec.ts`                                       |
| ターミナルを使い続けること          | `src/core/tools/__tests__/ExecuteCommandTool.invariants.spec.ts`          |
| プロンプトの書き分け                | `src/core/prompts/__tests__/sections.spec.ts`                             |
| 使うシェルの指定                    | `src/core/webview/__tests__/initializeWebview.config.spec.ts`             |
| 出力が会話へ戻ること                | `apps/vscode-e2e/src/suite/tool-effects.test.ts`                          |
| 非ゼロの終了コードが LLM へ戻ること | `apps/vscode-e2e/src/suite/failure-paths.test.ts`                         |

## できていないこと

- 対話を求めるコマンド（入力を待つもの）へ応答する手段が無い（`FR-CMD-01`）。
- LLM がバックグラウンドのコマンドを止める手段が無い。止められるのは利用者だけである。
- Windows での動作を確かめる手段が無い（`requirements.md` の 5.2）。PowerShell と `cmd.exe` の
  起動の形と、出力の UTF-8 化は、Windows の実機で確かめる必要がある。
