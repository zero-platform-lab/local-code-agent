# 引き継ぎ：チャット画面の見た目を整える（Windows 側）

2026-10-04 に書いた引き継ぎ書である。チャット画面がやぼったく見える、Windows ではフォントがおかしい、という指摘を受け、Linux 側で問題点を洗い出し、Windows 側で直した。洗い出した 9 項目のうち、完了したものは消した（#118・#119・#120・#123・#130 で直した）。残っているものは「残っていること」の節にある。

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
- PR 単位で進める。`main` へ直接 push しない。ブランチは `main` から切る
- GitHub Actions は作らない（課金を止めるために削除した）

## 残っていること

| 場所           | 現状                                                                                                                                                                                   | 主なファイル                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 最初の画面     | 日本語の画面でも「Recent Tasks」「View all」が英語のまま出る。`ja/history.json` に訳はあり、言語を切り替えるだけでは再現しない。原因は分かっていない。英語でも意味は通じるので急がない | `components/history/HistoryPreview.tsx` |
| 再試行のエラー | 再試行のたびに「APIストリーミング失敗」と英語の詳細が積み重なり、画面を埋める（#118 の作業中に見つけた）。最後の 1 件だけを詳しく見せる、などの案がある                                | `components/chat/ChatRow.tsx`           |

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
