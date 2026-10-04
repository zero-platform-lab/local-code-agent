# 引き継ぎ：チャット画面の見た目を整える（Windows 側）

2026-10-04 時点の引き継ぎ書である。チャット画面がやぼったく見える、Windows ではフォントがおかしい、という指摘を受け、Linux 側で現状を撮って問題点を洗い出した。直す作業は Windows 側で行う。

## 目的

- チャット画面（セカンダリサイドバーの Webview）を、狭い幅でも読みやすく、すっきり見せる
- Windows でフォントが混ざって見える問題を直す
- 振る舞いは変えない。見た目と文言だけを直す

## 準備（clone から）

Windows の端末で、次の順に用意する。コマンドは Git Bash で実行する。

### 1. 道具を入れる

| 道具            | 版                                                | 入れ方                                                                                            |
| --------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Git for Windows | 最新                                              | 公式の配布物。Git Bash も一緒に入る                                                               |
| Node.js         | **20.19.2**（`package.json` の `engines` で固定） | 公式の配布物か nvm-windows                                                                        |
| pnpm            | **10.8.1**                                        | `corepack enable pnpm && corepack prepare pnpm@10.8.1 --activate`（管理者の権限が要ることがある） |
| VS Code         | 1.106 以上                                        | セカンダリサイドバーを使うため                                                                    |

### 2. clone する

リポジトリは private である。GitHub に SSH の鍵を登録しておく。

```bash
git clone -c core.autocrlf=false git@github.com:zero-platform-lab/local-code-agent.git
cd local-code-agent
git switch handoff/chat-ui-design
```

**`-c core.autocrlf=false` を付ける。** リポジトリは改行を LF で持ち、prettier も LF として検査する。Windows の Git の既定（`core.autocrlf=true`）のまま clone すると、全ファイルが CRLF に変わり、format の検査がすべてのファイルで失敗する。

### 3. 依存を入れて、型を作る

```bash
pnpm install
pnpm --filter @openai-agent/types build
```

`pnpm install` の前に `scripts/bootstrap.mjs` が自動で走る。

### 4. 拡張を動かす

- **開発ホストで動かす**：リポジトリを VS Code で開き、実行とデバッグから「Run Extension」を起動する（F5）。画面の変更を確かめるのに向く
- **配布物を作って入れる**：`pnpm vsix:win32-x64` で `bin/` に `.vsix` ができる。`code --install-extension bin/<ファイル名>.vsix` で入れる

接続先には、LAN の Ollama（`http://zero4:11434/v1`、モデルは `qwen3-coder:30b`）を使える。届かない場合は IP アドレス（`192.168.0.114`）で指定する。

### 5. 検査を通す

```bash
pnpm ci:local --fast
```

`--fast` は単体の試験を飛ばす。単体の試験まで含めるなら `--fast` を外す。e2e は Xvfb が要るので Windows では実行できない。e2e を含む `pnpm ci:local --strict` は、PR を出した後に Linux 側で実行する。

## 作業の決まり

`AGENTS.md` に従う。特に次の 4 つ。

- 触ったファイルは分岐網羅（C1）100%
- 文言は `webview-ui/src/i18n/locales/` の `en` と `ja` の両方を直す（`pnpm ci:local` の i18n の検査がある）
- PR 単位で進める。`main` へ直接 push しない。ブランチはこの引き継ぎ書のブランチから切ってよい
- GitHub Actions は作らない（課金を止めるために削除した）

## 現状（日本語の表示、Linux で撮影）

| 場面                     | 画像                                                              |
| ------------------------ | ----------------------------------------------------------------- |
| タスクを始める前         | [ja-home.png](chat-ui-design/ja-home.png)                         |
| 応答とコマンドの承認待ち | [ja-command-approval.png](chat-ui-design/ja-command-approval.png) |
| 停止した後               | [ja-after-cancel.png](chat-ui-design/ja-after-cancel.png)         |

撮り方：`apps/vscode-e2e` で使い捨ての試験を書き、Xvfb の上で拡張を起動して `PIL.ImageGrab` で画面を撮った。言語は `api.setConfiguration({ language: "ja" })` で切り替えた。試験はコミットしていない。

## 直す点

優先度の高い順に並べた。1 つか 2 つ直すたびにスクリーンショットを撮り、方向が合っているかを利用者に確かめてから次へ進む。

| #   | 場所                 | 現状                                                                                                                                                                                                                                                                                                                 | 案                                                                                                                 | 主なファイル                                                                                       |
| --- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| 1   | フォント（Windows）  | 本文が VS Code のフォント（`--vscode-font-family`）ではなく、Tailwind の既定の並び（`ui-sans-serif, system-ui, …`）で描かれる。入力欄だけが VS Code のフォントで、食い違う。インラインのコードもエディタのフォントではない。Windows では日本語の部分が別のフォントへ置き換わり、混ざって見えると考えられる（未確認） | 本文を `var(--vscode-font-family)`、コードを `var(--vscode-editor-font-family)` に揃える。Windows で撮って確かめる | `webview-ui/src/preflight.css`、`webview-ui/src/index.css`                                         |
| 2   | 承認のボタンの文言   | コマンドの承認の主ボタンが「コマンド」になっている。押すと何が起きるのか分からない                                                                                                                                                                                                                                   | 「実行」にする                                                                                                     | `ja/chat.json` の `runCommand.title`                                                               |
| 3   | 応答の見出し         | 応答ごとに、アイコン付きで「Agentの発言」「Agentはこのファイルを読みたい」が出る。直訳調で、毎回出るので目障り                                                                                                                                                                                                       | 本文の見出しはなくすか目立たなくする。ツールの見出しは「ファイルを読む：package.json」のように短くする             | `ja/chat.json` の `rooSaid`・`fileOperations.wantsToRead` など、`components/chat/ChatRow.tsx`      |
| 4   | 本文の字下げ         | 本文が左に約 30px 字下げされ、狭いサイドバーで横幅を失っている                                                                                                                                                                                                                                                       | 字下げを詰める                                                                                                     | `components/chat/ChatRow.tsx`                                                                      |
| 5   | 入力欄の案内         | 案内文が 3 行（「コンテキスト追加は@、コマンドは/、ファイル/画像をドラッグするには Shift キーを押したまま」）あり、常に場所を取る                                                                                                                                                                                    | 1 行の短い案内にし、詳しい説明はツールチップへ移す                                                                 | `components/chat/ChatTextArea.tsx` の `placeholderBottomText`、`ja/chat.json` の `addContext` など |
| 6   | 下のツールバー       | 接続先の名前が「d··」と切れる。盾・鍵・円柱のアイコンが何を表すのか分からない                                                                                                                                                                                                                                        | 名前を省略しない並べ方にする。アイコンにツールチップを付け、使う頻度の低いものはメニューにまとめる                 | `components/chat/ChatTextArea.tsx` の下部                                                          |
| 7   | 承認のボタンの大きさ | 「実行／拒否」が幅いっぱいの大きなボタンで、目立ちすぎる                                                                                                                                                                                                                                                             | 小さめのボタンにする                                                                                               | `components/chat/ChatView.tsx`                                                                     |
| 8   | 細かい表示           | 「APIリクエスト」の行が毎回出る。ファイルを読む行に英語の「(up to 2000 lin…」が混ざる                                                                                                                                                                                                                                | 「APIリクエスト」は普段は隠す。英語の断片は日本語にする                                                            | `components/chat/ChatRow.tsx`、`src/core/tools/readFileContent.ts`（`describeLineSnippet`）        |
| 9   | 最初の画面           | 中央に小さなアイコンが 1 つあるだけで、空白が大きい。Linux の撮影では「Recent Tasks」「View all」が英語のまま出た（`ja/history.json` には訳がある。言語を切り替えた直後だったためかもしれない。要確認）                                                                                                              | 余白を詰め、最近のタスクを上に寄せる。英語のまま出る原因を確かめる                                                 | `components/history/HistoryPreview.tsx`、`components/chat/ChatView.tsx`                            |

## 変えてはいけないところ

最近の修正で、画面の振る舞いに意味を持たせた箇所がある。見た目を直すときに壊さない。

- **停止ボタンの表示**（#110）：`ChatView.tsx` の `canStop` で出す。`isStreaming` と混ぜない。`isStreaming` は「拒否」を「停止」に変えるのにも使っており、混ぜると承認待ちの直後に拒否を押してタスクごと止まる
- **承認済みのボタンを引っ込める**（#116）：`chatAskUiState.ts` の `askPatch` が、回答済み（`isAnswered`）の承認待ちにボタンを出さない
- **Webview の診断ログ**（#106）：`forwardErrorsToExtension.ts` と、出力パネルの `[Webview]` の行。白い画面の調査に使う

## 白い画面について（別件）

Windows のクラウドの仮想マシンでは、GPU の代わりに CPU で描画するため、Webview が白くなることがある。Linux で 250 往復の長時間の試験をしても再現しなかった。Windows 側では、`argv.json` に `"disable-hardware-acceleration": true` を足しておく（`Preferences: Configure Runtime Arguments`）。見た目の確認の邪魔になるので、作業の前に入れておくとよい。

## 確かめ方

- 直した箇所ごとに、Windows で日本語と英語の両方の画面を撮り、PR に貼る
- 文言を変えたら、`en` と `ja` の両方を直し、`pnpm ci:local --fast` を通す
- コンポーネントの振る舞いを変えたら（ボタンの出し分けなど）、`webview-ui` の試験を足し、分岐網羅 100% にする
- PR を出したら、Linux 側で `pnpm ci:local --strict`（e2e を含む）を実行する
