# ツール実行ループ

利用者の指示を LLM へ送り、LLM が指定したツールを実行し、その結果を会話履歴へ
足して送り直す反復である。本製品の中核であり、ほかの機能はこの反復の内側か、
反復に渡す材料を作る側に置かれる。

## 目的

| 満たす要件                                                                                    | 内容                                                                                                |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `FR-LOOP-01` `FR-LOOP-02` `FR-LOOP-03`                                                        | 反復を回し、完了の応答で終える。実装は明示的なスタックによる                                        |
| `FR-LOOP-04` `FR-LOOP-04a` `FR-LOOP-04b` `FR-LOOP-05` `FR-LOOP-06`                            | 中断を受け付け、応答の断片を種類別に振り分け、ツールの実行を直列に保つ                              |
| `FR-LOOP-07` `FR-LOOP-07a` `FR-LOOP-07b` `FR-LOOP-08` `FR-LOOP-09` `FR-LOOP-10` `FR-LOOP-10a` | 失敗したときの再試行と、止めるべきときの打ち切り（非リトライの 4xx は終端し、再試行に上限を設ける） |
| `FR-LOOP-11` `FR-LOOP-11a` `FR-LOOP-11b` `FR-LOOP-11c`                                        | 応答が来ないまま留まらない                                                                          |
| `FR-LOOP-12` `FR-LOOP-12a`                                                                    | サブタスクへの委譲と、その承認                                                                      |
| `FR-LOOP-13` `FR-LOOP-14` `FR-LOOP-15`                                                        | 送信の間隔、リクエストの数、費用の上限                                                              |
| `FR-LOOP-16` `FR-LOOP-16a` `FR-LOOP-16b`                                                      | 作業項目の一覧と、完了の条件                                                                        |
| `FR-LOOP-17` `FR-LOOP-17a`                                                                    | 利用者への質問と、`autopilot` での自動の返事                                                        |
| `FR-LOOP-18` `FR-LOOP-18a` `FR-LOOP-18b` `FR-LOOP-18c`                                        | 作業中の利用者の入力を、次のリクエストで利用者の発言として渡す                                      |
| `NFR-USA-04` `NFR-USA-04a`                                                                    | 実行中であることと、再試行の待機の残りを画面へ出す                                                  |
| `NFR-PERF-02` `NFR-REL-04`                                                                    | 応答の待機に上限を設け、無応答のまま留まらない                                                      |

ユースケースは UC-01（指示を出す）と UC-12（中断する）。
反復をステップに分けた説明は [architecture.md](../development/architecture.md) の 4 節にある。

### 扱わないもの

| 対象                           | どこにあるか               |
| ------------------------------ | -------------------------- |
| ツールを提示するかどうかの判定 | [tools.md](tools.md)       |
| ツールを実行してよいかの承認   | [approval.md](approval.md) |
| 送信内容の組み立てと要約       | [context.md](context.md)   |
| LLM への接続そのもの           | [provider.md](provider.md) |

## 方式

実装は `src/core/task/`。`Task` は公開の窓口だけを持ち、状態は collaborator が、
手続きは `run*` の関数モジュールが持つ。

### 反復はスタックで進める

`runRecursiveClineLoop` はスタックが空になるまで繰り返す。関数の再帰にすると、長い反復で
呼び出しの段数が積み上がる。中断の確認と、連続した失敗の上限の判定は、この層で行う。

### 待機の打ち切りは、中断の要求に依存させない

OpenAI の SDK を経由したリクエストでは、中断の要求が下層の通信へ伝わらない接続先が
ある。そこで `Promise.race` でタイマーと競わせ、**拡張の側が待つのをやめる**方式にした。
中断の要求も併せて出すが、その成否に結果を依存させない。

タイマーは呼ぶたびに張り直すので、断片と断片の間隔にも適用される。設定が 0 のときは
ウォッチドッグを張らない。`setTimeout` に `undefined` を渡すと遅延 0 として即座に
発火するため、そのまま渡すと上限を外した利用者の通信が必ず失敗する。

### 失敗の扱いを 3 つに分ける

| 種類         | 扱い                                               |
| ------------ | -------------------------------------------------- |
| API のエラー | 指数バックオフで再試行する。待機の残りを画面へ出す |
| 空の応答     | 猶予の回数まで再試行する                           |
| ツールの失敗 | 連続した回数を数え、上限で反復を止めて利用者へ渡す |

同じツールを同じ引数で繰り返した場合も止める。再試行では抜けられないためである。
回数は、人が応答した時点で数え直す（`Task.handleUserAskResponse`）。人が「もう一度」と
頼んだ後の同じ呼び出しまで数えると、正当な繰り返しを止めてしまうためである。自動の承認と
拒否では数え直さない。数え直すと、自動で拒否され続けるループを止められなくなる。
`autopilot` では、この判定を行わない（[approval.md](approval.md)）。

### 作業中の入力は、次のリクエストの境目で渡す

作業中に利用者が入力欄から送った文は、送信待ち（`MessageQueueService`）に入る。
`runRecursiveClineLoop` はリクエストを送る直前に毎回これを全部取り出し
（`takeUserInterjections`）、利用者の発言として足す。再試行のリクエストも 1 回の
リクエストなので同じく足す。取り出した時点で会話に表示する。

- **ツールの結果に混ぜない。** 以前は次の承認の確認で取り出し、ツールの結果の先頭に
  `{"status":"approved","feedback":…}` として混ぜていた（Roo Code と同じ）。gpt-oss は
  これをツールの出力と読み、指示として扱わないことがあった。Codex CLI・Cline・opencode は、
  いずれも利用者の発言として別に渡す。
- **単独の発言のまま送る。** ツールの結果の直後の文（`environment_details`）は、ツールの
  結果へ連結して送る（[provider.md](provider.md)）。入力がそこに来ないよう、
  `environment_details` より後ろに置き、印（`isUserInterjection`）を付けて前後の発言と
  まとめない（`mergeConsecutiveApiMessages`）。
- **承認を兼ねない。** 承認の確認（`tool` / `command` / `use_mcp_server`）は入力で答えない
  （`runAskFlow`）。利用者の言葉を待つ確認（質問・完了・再開など）には、入力で答える。
- **待たせない。** LLM の応答がツールの呼び出しに入る前（推論や本文だけの間）に入力が
  届いたら、その応答を止めて HTTP の接続を切り、入力を含めて同じリクエストを送り直す
  （`runStreamingLoop` の `shouldYieldToUserInput`）。止めた応答は会話履歴に残さない。
  ツールの呼び出しが始まっていたら止めず、次の境目で渡す。呼び出しと結果の対応を崩さない
  ためである。

### ツールの実行中にも止める

停止は、LLM の応答の受信中だけでなく、ツールの実行中にも適用する。

- **実行中のコマンドを止める。** `runAbortTask` が `terminalProcess.abort()` を呼ぶ。
  後片付け（`dispose`）はターミナルとタスクの紐付けを外すだけで、プロセスは止めない。
  止めないと、ツールはコマンドが終わるまで待ち続ける。
- **VS Code のターミナルでは、段階を踏んで止める。** Ctrl+C を送り、3 秒たっても
  終わらなければシェルの子孫のプロセスを強制終了する（`killDescendants`）。さらに
  3 秒たっても終わらなければ、待つのをやめる。Ctrl+C を無視するコマンド（`less`、
  SIGINT を捕まえるプログラム）があるためである。シェル自身は止めない。
- **シェル統合を使わない経路（既定）では、シェルの子孫を止めてからシェルを止める。**
  コマンドは execa がシェル（`getShell` が決めるもの。[command-execution.md](command-execution.md)）の子として起動する。子孫の探し方は
  `killDescendants` を使い、`ps-tree` は使わない。`ps-tree` は Windows で `wmic` に頼り、
  `wmic` の無い Windows 11 では子を見つけられず、シェルだけが止まってコマンドが残っていた。
  `ps-tree` は依存からも外した。コマンド本体の PID を探すのにも使っていたが、`wmic` を
  起動できずに、コマンドのたびに捕まえられない例外を拡張ホストに出していた。
  子孫を先に止めるのは、シェルを先に止めると POSIX では子孫の親が付け替わり、見つけられなく
  なるためである（`ExecaTerminalProcess.abort`）。
- **LLM への HTTP の接続を切る。** 停止の信号を `createMessage` のメタデータで
  プロバイダへ渡し、SDK の要求に付ける。待つのをやめるだけでは、接続が残り、
  サーバーは生成を続ける。
- **子プロセスと MCP へ停止の信号を渡す。** タスクは停止で中断される信号
  （`Task.stopController`）を持つ。`search_files` の ripgrep は、この信号で止める。
  MCP のツールの呼び出しは、この信号でサーバーへ取り消し（`notifications/cancelled`）を送る。
  要約の LLM 呼び出しにも、この信号を渡す（`buildCondenseMetadata`）。
- **承認待ちを終える。** 止めたタスクの承認待ちは、応答を待たずに例外で終える。
  待ち続けると、止めたタスクが 100ms ごとの確認とともに残る。
- **止めた後にコマンドを起動しない。** 承認から起動までの間に止められた場合に備え、
  起動の直前に `abort` を確かめる。この時点ではまだ止める対象のプロセスが無い。
- **停止ボタンは、拡張が持つタスクの状態で出す。** 状態が変わるたびに `taskStatus` を
  画面へ送り（`taskEventForwarding.ts`）、画面は実行中なら停止ボタンを出す（`canStop`）。
  画面がメッセージから推測する方式では、LLM の応答が終わってツールだけが動く間に
  停止ボタンが消えていた。

## 制約

- 反復の 1 周は、必ず LLM への 1 リクエストを伴う。ツールの結果だけを内部で処理して
  次のツールへ進む経路は持たない。
- ツールの提示と実行は再入を禁じる。並行して実行すると、差分ビューと承認の対応が崩れる。
- 費用の上限は、接続先が使用量を返す場合にだけ数えられる。返さない接続先では
  リクエストの数の上限だけが適用される。

## 危険なところ

- **待機の上限を 0 にした利用者の通信を壊しやすい。** 0 は「上限を設けない」であり、
  「直ちに打ち切る」ではない。上限の値をそのままタイマーへ渡す実装へ戻さない。
- **中断の要求が通らない接続先がある。** 中断の要求だけに頼る実装へ戻すと、応答の
  来ない接続先でタスクが終わらなくなる。
- 連続した失敗の上限を 0 にすると、上限の判定が働かない。設定の下限を確かめる。
- **停止ボタンを、画面の推測へ戻さない。** ツールの実行中に止める手段が無くなる。
- **`canStop` と `isStreaming` を混ぜない。** `isStreaming` は「拒否」を「停止」に変えるのにも
  使う。本物の承認待ちでは、状態が入力待ちへ変わるまで少し間があり、その間に拒否を押すと
  タスクごと止まってしまう。

## 確かめ方

| 何を                                       | どこで                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------- |
| 反復が完了で終わること                     | `apps/vscode-e2e/src/suite/round-trip.test.ts`                                |
| ツールの副作用が会話へ戻ること             | `apps/vscode-e2e/src/suite/tool-effects.test.ts`                              |
| 失敗したときの振る舞い                     | `apps/vscode-e2e/src/suite/failure-paths.test.ts`                             |
| 応答の来ない接続先で終わること             | `src/api/providers/__tests__/openaiHang.integration.spec.ts`                  |
| 上限 0 で即座に失敗しないこと              | `src/api/providers/__tests__/openai-timeout.spec.ts`                          |
| 再試行の間隔が伸びること                   | `src/core/task/__tests__/ApiRequestTimingController.spec.ts`                  |
| 連続した失敗の上限                         | `src/core/task/__tests__/checkMistakeLimit.spec.ts`                           |
| 人の応答で繰り返しを数え直すこと           | `src/core/task/__tests__/ask-queued-message-drain.spec.ts`                    |
| 人の応答の経路の数                         | `src/core/task/__tests__/userAskResponse.invariants.spec.ts`                  |
| 作業中の入力が単独の発言として送られること | `src/core/task/__tests__/userInterjection.seam.spec.ts`                       |
| 作業中の入力を取り出す箇所の数             | `src/core/task/__tests__/messageQueueDrain.invariants.spec.ts`                |
| 実行中のコマンドを止めること               | `apps/vscode-e2e/src/suite/cancellation.test.ts`                              |
| 停止で HTTP の接続が切れること             | `src/api/providers/__tests__/openaiStop.integration.spec.ts`                  |
| シェルの子孫だけを止めること               | `src/integrations/terminal/__tests__/killDescendants.spec.ts`                 |
| 既定の経路で子孫からシェルの順に止めること | `src/integrations/terminal/__tests__/ExecaTerminalProcess.invariants.spec.ts` |
| 停止で ripgrep が止まること                | `src/services/ripgrep/__tests__/index.stop.spec.ts`                           |
| 停止で MCP へ取り消しが届くこと            | `src/services/mcp/__tests__/mcpClientQueries.stop.spec.ts`                    |
| 停止で承認待ちが終わること                 | `src/core/task/__tests__/awaitAskResponseAndFinalize.abort.spec.ts`           |
| ツールの実行中に停止ボタンを出すこと       | `webview-ui/src/components/chat/__tests__/ChatView.wiring.spec.tsx`           |

## できていないこと

- 費用の上限は、使用量を返さない接続先では適用されない（`FR-LOOP-15`）。
- 中断の要求は断片の境界でしか確認しない。1 つの断片の処理が長い場合、中断までの
  待ち時間が伸びる（`FR-LOOP-04`）。
- 止めても、チェックポイントの保存（git）は最後まで実行される（`FR-LOOP-04a`）。
  停止の信号を git へ渡すと、復元（削除の操作）が動かなくなる。復元は、タスクを止めた
  後に同じタスクの git で行うためである。
