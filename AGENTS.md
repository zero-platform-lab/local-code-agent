# AGENTS.md

このリポジトリで作業するエージェント向けの指針である。プロジェクト固有の事実はここに置き、
個人・マシン固有のメモは `AGENTS.local.md`（gitignore 対象）に置く。

## このプロジェクトは何か

**OpenAI Compatible Agent** — Roo Code（Apache-2.0）の機能限定フォークで、**独立リポジトリ**
として維持している（live fork ではない。履歴は squash 済み）。VS Code 拡張であり、エージェントの
接続先は **OpenAI 互換エンドポイント（vLLM / Ollama / TGI）と Azure OpenAI のみ**。他の LLM
プロバイダのバックエンドはスタブ化ではなく削除した。

チャットのメインビューは GitHub Copilot / Codex と同様に**セカンダリサイドバー**（右側）に
配置している。

## リポジトリ構成（pnpm workspaces + turbo）

- `src/` — 拡張ホスト。workspace パッケージ名は `openai-agent`。
- `webview-ui/` — React 製 Webview（`@openai-agent/vscode-webview`）。
- `packages/types/` — 共有型と zod スキーマ（`@openai-agent/types`）。
- `packages/core`、`packages/build`、`packages/ipc`、`packages/config-*`。
- `apps/vscode-internal/` — `.vsix` を生成する**内部ブランドの配布ビルド**。
- `apps/vscode-e2e/` — `@vscode/test-electron` によるエンドツーエンドテスト。

## ビルド・テスト・パッケージング

- **型検査:** `pnpm run check-types`（turbo・全パッケージ）。pre-push が実行するのはこれ。
- **lint:** `pnpm turbo lint`（eslint `--max-warnings=0`。警告も失敗になる）。
- **ユニットテストは vitest を持つパッケージから実行する。リポジトリルートからは実行しない:**
    - 拡張ホスト: `cd src && npx vitest run <src からの相対パス>`（先頭に `src/` を付けない）。
    - Webview: `cd webview-ui && npx vitest run src/<パス>`。
    - types: `cd packages/types && npx vitest run src/<パス>`。
- **カバレッジ基準: 触ったファイルは C0（命令網羅）100% ではなく C1（分岐網羅）100% に到達させる。**
    - リポジトリ全体の下限はゲートが強制する: 各パッケージの `vitest.config.ts` に
      `coverage.thresholds` があり、`pnpm ci:local` が `pnpm test:coverage` を実行する。この数値は
      ラチェット（後退を防ぐための現在値）であって基準ではない — 基準は上記の C1 100% である。
      下限の引き上げは歓迎、引き下げには理由が要る。
    - 測定は変更したファイルに対して行う（リポジトリ全体ではない）。上記の vitest コマンドに
      `--coverage.enabled --coverage.provider=v8 --coverage.reporter=text --coverage.include='<file>'`
      を付ける。
    - 呼び出し契約上どの入力でも到達できない作者記述の分岐（ソース上に実在する `if`/`?:`/`??`）は
      `v8 ignore` の注記（下記）で除外してよい。注記には `-- 到達不能: <理由>` を書く。`!` アサーションに
      変えるのではなく安全な既定値（`?? ""` / `?? []`）を残す — 不変条件が崩れたときに安全側へ倒れる。
      到達不能性は、呼び出し元をたどって証明する。到達可能な分岐は必ずテストする。
    - 除外は 3 種類のみで、いずれもコメント必須: 到達不能なデッドコード / 等価な変異（どの入力でも
      差が観測できない）/ **人工分岐**（コンパイラ・エンジンが生成したもので、ソースに `if` や三項が
      なく、どのテストも到達できない）。vitest 4 は分岐をソースの構文木（AST）から数えるため、
      ソースに無い分岐は原則として母数に入らない。入った場合に限り `-- 人工分岐: <理由>` を付ける。
      作者記述の実在する分岐を隠すために使ってはならない — それらはテストする。
    - **注記の書き方（vitest 4）:** `/* v8 ignore next */` は直後の 1 つの文または式に、
      `/* v8 ignore if */` / `/* v8 ignore else */` は直後の `if` の片方の分岐に、
      `/* v8 ignore start */` 〜 `/* v8 ignore stop */` はその間の範囲に適用される。
      **`v8 ignore next N`（行数の指定）は使えない。**N は無視され、範囲を除外したいときは
      `start` / `stop` を使う。JSX の子として書いた `{/* v8 ignore next */}` も、後ろの式に適用されない。
      式の中に書くか、`start` / `stop` で囲む。
    - **注記の確認（vitest 4）:** vitest 4 の `v8 ignore` は、除外した分岐を**分岐総数から取り除く**
      （vitest 3 のように covered を増やすのではない）。注記を付ける前と後で対象ファイルの分岐数を
      測り、次の 2 点を確かめる: (1) 分岐総数が、除外したつもりの分岐の数だけ減っている
      （`ignore else` なら 1）。(2) covered は変わらず、未到達として残っていた分岐がちょうどその数だけ
      消えている。減り方が多ければ、意図より広い範囲を除外している。減らなければ注記が適用されていない。
      いずれの場合も、到達不能性の証明は省かない。
    - **数値の達成は成果物ではない。**カバレッジは行が実行されたことを示すだけで、壊れたときに
      検出できることは示さない。提出前にプロダクションコードへ手で 2〜3 個の変異を入れ、テストが
      実際に落ちることを確認する（確認後に戻す）。どのテストも捕まえない変異は、埋めるべき穴か
      等価な変異かのどちらかである — どちらかを判断して書き残す。
    - **模したものが本物より寛容になっていないか。** `vi.fn()` はクラスのメソッドと違い
      `this` を辿らない。実例: host の戻し方を束縛せずに渡していた不具合が、`vi.fn()` を
      挿した試験では緑のままだった（ツールを呼ぶたびに例外になる不具合である）。本物と同じ形
      （クラス）で確かめるか、モックの約束を本物に対して固定する試験を置く
      （`webview-ui/src/components/settings/__tests__/settingsMocks.contract.spec.tsx`）。
    - **反例は、規則をぎりぎり満たさないものを選ぶ。** 「番地を要求する」規則の反例に数字を
      含まない文を置いても、規則が無くても通る。確かめたつもりになるだけである。
    - **上限や区切りは、届く大きさの入力で確かめる。** 分岐の被覆は「その行を通ったか」しか
      見ない。`if (held > 上限)` は毎回 false で通っても 100% になり、true 側は一度も
      動いていない。実例: 判定の記憶を捨てる処理が、捨てたばかりの結果まで消していた
      （上限 400 万字に対し、試験の文は数十字）。まとめて処理する数も同じで、1 件しか
      渡さない試験では 2 つ目以降の扱いを見ていない。上限は試験から差し替えられるように
      するか、届く入力を意図して作る。
    - **模したものに、本物の制限を写す。** 寛容さだけでなく、本物が持つ上限も写す。実例:
      判定のモデルは 512 断片までしか見ず超えた分を落とすが、偽物は無制限だったため、
      長い本文の後ろが黙って落ちることに気づけなかった。渡された量を確かめ、超えたら
      投げる偽物にする。
    - **状態そのものではなく、移り変わりを確かめる。** 「モデルが無い」と「ある」を別々に
      試験しても、「無い → ある」で起きることは分からない。実例: 第 2 層が働かないときに
      伏せた結果が記憶へ残り、あとでモデルを置いても第 1 層だけの結果を返し続けていた。
      切替・失敗からの回復・設定の変更は、1 つの試験の中で前後をまたいで確かめる。
    - **規則が 2 つ当たる入力を作る。** 規則ごとに試験しても、重なったときの挙動は分からない。
      実例: 肩書き（`営業部長`）と敬称（`森さん`）は別々に確かめていたが、両方が付いた
      `部長さん` を人名として伏せていた。
    - **継ぎ目は、両側を 1 つの試験で繋いで見る。** 送る側と受ける側を別々に確かめると、
      間の解釈のずれが誰にも見えない。実例: 画面が空の文字列を送ることと、拡張が空の
      文字列をどう読むかを別の試験で確かめており、「空欄＝既定の場所」という意図が
      途中で落ちていた。
- **同じ処理を挟む呼び出し箇所が複数あるなら、その数を固定する。**
    - カバレッジも単体の試験も「ほかにも呼び出し箇所がある」ことは教えない。直した箇所の
      試験は通り、残った箇所の試験も（新しい関心事を知らないので）通る。実例: 伏せ字の機能で、
      LLM へ送る
      箇所 3 つとツールの引数を解釈する箇所 4 つに対し、取りこぼしを 3 回繰り返した。
    - 直す前に `grep` で数え上げる。1 つ直して終わりにしない。
    - ソースを読んで呼び出し箇所の一覧を固定する試験を置く。箇所を足した人が赤で気づく。例:
      `src/services/pii/__tests__/maskingSeams.invariants.spec.ts`、
      `src/activate/__tests__/registerCommands.invariants.spec.ts`。
    - 一覧の照合は部分一致にしない。語の境界で当て、同じファイルに複数あるなら数を突き合わせる。
      部分一致だと、名前を変えただけの変異を捕まえられない。
    - 根拠の全文と不変条件ファーストの考え方: `.agent/rules/rules.md`。
- **配布物のビルド:** `pnpm bundle:internal`（esbuild）→ `pnpm vsix:internal`
  （vsce → `bin/openai-compatible-agent-<version>.vsix`）。
  **リリースは platform を指して作る**（`pnpm vsix:linux-x64` / `pnpm vsix:win32-x64`）。
  第 2 層が native を含むため、指さずには作れない。指さないと、作った機械のぶんだけが
  入った配布物ができ、ほかの platform では第 2 層が黙って動かない。
  `package-vsix.mjs` は、包む前に types・build・webview の 3 パッケージを作る。束ね方は
  `@openai-agent/build` の `dist` を読み、画面（`webview-ui/build`）は束ね方も `vsce` も
  作らない。作らずに包むと、clone した直後は失敗し、そうでなければ古い束ね方や画面の無い
  VSIX ができる。
- **フック:** pre-commit = ステージ済みファイルへの lint + prettier（`--max-warnings=0`）。
  pre-push = `check-types` と main への直接 push の禁止（ブランチ + PR で行う）。

## ブランディング / 識別子（重要・壊しやすい）

- `Package.name = process.env.PKG_NAME || name`（`src/shared/package.ts`）。コマンドとビューは
  実行時に `${Package.name}.<id>` として登録される。
- 内部ビルド（`apps/vscode-internal/esbuild.mjs`）は `PKG_NAME=openai-compatible-agent` を設定し、
  生成する `package.json` 全体で **`openai-agent` → `openai-compatible-agent` に置換する**。
  ソース上の contributes は `openai-agent.` プレフィックスを使う。
- **`package.json` の contribution ID は実行時の `${Package.name}.<id>` と一致していなければ
  ならない。**不一致は「command not found」・押しても反応しない設定ボタン・初回起動ループとして
  現れる。`packages/build` のガードテストがこの一致を検証している。

## 苦労して学んだ落とし穴

- **`packages/types/dist` の陳腐化:** 型検査とユニットテストは TS ソースを解決する
  （`exports.import`）が、e2e と CJS は ビルド済みの `dist` を `require` する。types を変更したら
  `pnpm --filter @openai-agent/types build` を実行しないと e2e が `Cannot find module` で落ちる。
- **テストはネットワークを遮断している:** `src/vitest.setup.ts` が `nock.disableNetConnect()` を
  呼ぶ。実エンドポイントを叩く統合テストは、エクスポートされている `allowNetConnect(host)` で
  対象ホストを再許可し、環境変数の背後に置く（`openaiConnection.live.spec.ts` を参照）。
- **配布ビルドは minify 必須:** `bundle:internal` は `--production` を渡す。これがないと
  `extension.js` が未圧縮で約 23 MB になり、起動（"Activating Extension"）が遅くなる。
- **`bundle:internal` / `vsix:internal` は `turbo.json` で `cache:false`。**別パッケージから
  `src/` を読むため、turbo の既定キャッシュでは古い（未圧縮の）出力が返っていた。
- **セカンダリサイドバーのキーは `secondarySidebar`**（`b` は小文字）で、
  `engines.vscode >= 1.106` が必要。誤った大文字小文字は黙って無視され、ビューはエクスプローラーに
  落ちる。
- **UI の実機確認:** `apps/vscode-e2e` + Xvfb で
  `--extensionDevelopmentPath=apps/vscode-internal/build` を指定して実際の VS Code を起動できる。
  スクリーンショットは `import -window root`。
- **設定ビュー:** 入力はライブの `useExtensionState()` ではなくローカルの `cachedState` に
  バインドされる。編集は「保存」が `ContextProxy`（信頼できる唯一の情報源）へ書き込むまで
  バッファされたままになる。

## 方針と既定の決定事項

- **モードは 2 軸ある。名前が似ているだけの別機構なので混同しないこと。**
    - **自律モード**（Manual / Auto-Edit / Auto / Autopilot / Plan）＝**権限**。Claude Code 型の権限モードで、
      `packages/types/src/autonomy.ts` の `AUTONOMY_PRESETS` が承認の要否（`alwaysAllow*`）を
      決める。Plan だけは承認を求めるのではなく、`src/core/tools/validateToolUse.ts` が
      edit / command グループのツールをすべて拒否する。適用は `ClineProvider.setAutonomyMode`。
      自律レベルは**ユーザーのみが制御する**。モデルが自分でレベルを上げてはならない。
    - **役割モード**（`DEFAULT_MODES`）＝**プロンプト**。`roleDefinition` /
      `customInstructions` に加えて `rules-{mode}` / `skills-{mode}` / `modeApiConfigs`
      （モード別の接続先）をまとめて持つ。
- **現在の自律モードはシステムプロンプトに載せる。** `src/core/prompts/sections/autonomy.ts`。
  承認の要否も Plan の拒否もモデルからは見えないため、このセクションが唯一の伝達経路である。
  文面は `AUTONOMY_PRESETS` の実際の値と一致していなければならない。**Plan は計画モードである。**
  計画の立て方（旧 architect の指示）もこのセクションが持つ。
- **組み込みの役割モードは `code` と `research` の 2 件である。** Architect / Ask / Debug /
  Orchestrator と `switch_mode` ツールは削除済み（PR #19・#21）。`research`（調査・運用）は
  PR #39 で足した。groups は `code` と同一で、差は役割文だけである。モードを変更できるのは
  ユーザーだけであり、モデルは変更できない。GitHub Copilot（Ask / Edit / Agent が権限の軸のみ）
  と同じ構成である。
- **`customModes` は撤去済みである（PR #41）。** ユーザー定義モードと `.agentmodes` の機構は、
  未使用のまま構成を複雑にしていた。`fileRegex` によるファイル種別の制限も同時に廃止したので、
  編集の制限はツールグループ単位だけである。文面の調整は `customModePrompts`（モード設定画面）と
  この AGENTS.md / `.agent/rules/` で行う。**再導入を提案しない。**
- **削除済みの mode slug が保存されている場合に注意する。** `isToolAllowedForMode` は解決
  できない mode に対して `return false` を返し、常時利用ツール以外をすべて拒否する。保存済みの
  mode は `buildState` の `resolveMode` で実在するモードへ解決してから使うこと。**型検査もテスト
  も通ったまま拡張が動作しなくなる**不具合であるため、`?? defaultModeSlug` のように検証せずに
  通す実装へ戻してはならない。
- **削除の基準:** 「削除」とは構造体を**その呼び出し元もすべて含めて**取り除くこと。スタブを
  残してはならない。完全性は独立した監査で検証する。
- **完了は外部で証明する:** 自分の「終わった感」で完了を報告しない。検証の出力（テスト・型検査・
  実際の実行）で裏付ける。それがなければ完了ではない。

## 文書規約（レビューから得た教訓）

`docs/architecture.md` のエキスパートレビューと校正のサイクルから抽出した規則である。
このリポジトリで書く・改訂するすべての文書に適用する。

**正確さ — 数えられる主張はすべてコードで裏を取る:**

- **正準のソース**で数える。ディレクトリの一覧では数えない。「ツール 28」は `core/tools/` の
  `.ts` ファイル数（`BaseTool` やヘルパーを含む）で、実際の数は `packages/types/src/tool.ts` の
  `toolNames` だった。同じ罠: `.tsx` ファイル数 ≠ コンポーネント数。
- 「すべての X は Y を通る」という主張は**経路ごとに**検証する。「全 outbound は
  `getProxyDispatcher()` を通る」は誤りだった: リモート MCP（SSE/StreamableHTTP）は素の `fetch`
  を使う。
- 隔離を主張するときはオプトインの例外を列挙する（「外部通信は LLM のみ」には「…加えて明示的に
  有効化した場合の web_fetch / リモート MCP」が要る）。
- 廃止済みの機能を現行として書かない（例: 削除済みの `browser` ツールグループ）。

**枠組み — 古い文書から引き継がない:**

- コードが**何であるか**を平易な言葉で書く。上流の文書がどう呼んでいたかではない
  （「monorepo」は、pnpm workspaces で分割されているだけの単一製品リポジトリを過大に表現していた）。
- 現状の記述と評価を分ける。意見（「この分割は過剰」）は明確にラベル付けした備考の節に置き、
  深刻度を正直に書く — 保守コスト程度の話であって不具合ではないなら、そう明記する。
- 各数値の記載箇所は 1 つに限る。重複した数値は独立に古びて腐る。

**日本語の文体（技術文書）:**

- 常体（〜である）で統一。読者への呼びかけ（「あなた」）や比喩（頭脳・司令塔・門番・水際）は使わない。
- 主述のねじれを許さない（例:「API エラーは再試行し」→「API エラーが発生した場合は再試行し」）。
- 直訳調・造語を避ける: 押し戻す→送り返す、束ねる→バンドルする、実起動→実際に起動、
  文脈→コンテキストウィンドウ、裏の git→シャドウ git。
- 表記を統一する: 用語は 1 対象 1 語（ループ/サイクルを混在させない）、「〜等」でなく「〜など」、
  中黒「・」は名詞の並列のみ、和文に生の英語（opt-in）を混ぜない、「（＝X）」でなく「（X と呼ぶ）」。
- 節参照・数字は裸にしない（「6 で判定」→「ステップ 6 で判定」、「§1」→「§01」）。

**構成と図:**

- アーキテクチャ文書は二部構成にする: 概要（前提知識を要求しない）→ 内部実装（開発者向け）。
  アンカー付きの目次を付ける。
- 図の文法を宣言する: 矢印の向き（依存の矢印は依存される側を指す）、色の凡例、そして各図の
  キャプションで辺が何を意味するかを述べる。
- シーケンス図で、同一プロセス内の関数群を独立プロセスであるかのように描くなら、必ずその旨を
  明記する。

## セキュリティスキャン（ローカル・開発時のみ）

いずれもローカルの開発ツールであり、`.vsix` には**含まれない**。

- **eslint-plugin-security**: `pnpm lint:security`（独立した `eslint.security.config.mjs`。
  strict ビルドの lint からは外している）。再現率は高いが精度は低い —
  `detect-object-injection` / `detect-non-literal-fs-filename` はほぼノイズ。
  `detect-unsafe-regex` / `detect-non-literal-regexp` に注目する。
- **Semgrep**（シグナルが強い）: venv に一度インストールし、
  `semgrep --config p/security-audit --config p/javascript --config p/typescript --metrics off --oss-only src webview-ui/src`
  を実行する（`--config auto` はメトリクス送信が必要。オフライン・プライベートな実行では明示的な
  ルールセットを使う）。
- **依存の脆弱性**: `pnpm audit --prod`。ツリーの大半は推移的・ビルド専用で配布物には入らない。
  実行時に関係するのは `shell-quote`（コマンド解析）と `simple-git`（checkpoints）。`pnpm ci:local` が毎回（`--fast` でも）実行し、1 件でも
  あれば失敗にする。新しい脆弱性はコードを変えなくても公開されるため、`--strict` に限らない。
  直すときは、直接の依存は版を上げ、推移的な依存は親を上げるか `pnpm.overrides` で修正版に固定する。
  無視の設定（`auditConfig` の ignore など）で 0 件にしない。

## CI はローカル — GitHub Actions を復活させない

これは**プライベート**リポジトリであり、Actions の実行時間は課金対象になる。2026-07-26 以降、
GitHub 上に CI は一切なく、品質ゲートは開発者のマシンで実行する。

- **`pnpm ci:local`** は、削除した `code-qa.yml` が実行していた 8 項目（install・i18n・knip・
  format・lint・check-types・lint:cycles・unit test）を約 2 分で実行する。`--fast` はテストを
  スキップし、**`--strict`** は `pnpm install --frozen-lockfile` を追加して `TURBO_FORCE=true` を
  設定する。これに加えて、依存の脆弱性（`pnpm audit --prod`）を毎回検査する。
- **push 前は `--strict` を使う。**これがないと `lint` と `check-types` が 0 秒の `cache hit` で
  返り、実際には再検査されない — サマリ行にもそう表示される。
- **削除したもの:** `.github/workflows/code-qa.yml` と `codeql.yml` は `3008d0d37` で、
  `.github/dependabot.yml` は `ab093967f` で完全に削除した。CodeQL は週次の `schedule` cron を持ち、
  code-qa は `windows-latest` のマトリクスジョブ（プライベートリポジトリでは 2 倍の課金係数）を
  実行していた。`renovate.json` は残しているが `"enabled": false`。
- **再作成しないこと。**課金を止めるために意図して削除したのであって、事故ではない。リリースで
  本当にクリーンルーム実行が必要になったら、`on: workflow_dispatch` のみで一時的に復元する —
  `push` / `pull_request` / `schedule` は決して使わない。
- `.github/actions/setup-node-pnpm` と `slack-notify` は現在未参照だが、ワークフローを復元する
  場合に備えて残している。
- 留意すべき影響: Windows を検証するものが無くなった。依存・脆弱性の更新も自動 PR では届かない —
  脆弱性は `pnpm ci:local` の `audit (--prod)` が見つけて失敗にするが、直す作業は手で行う。
  `pnpm --filter openai-agent outdated openai undici socks`
  （SDK・HTTP/proxy 層の追従。上流を見る必要はなく npm レジストリに直接聞く）は手動の作業になる。GitHub は Dependabot の**アラート**自体は引き続き
  報告する（2026-07-26 時点でデフォルトブランチに 5 件）。無くなったのは自動更新 PR だけである。

## 下位のルールとコマンド

具体的で現在も有効なルールは `.agent/` 配下にある。参照すること:

- `.agent/rules/`、`.agent/rules-code/`、`.agent/rules-debug/` — コーディング・テスト・デバッグの規則。
- `.agent/commands/` — `commit.md`、`release.md`（プロジェクトのワークフロー）。
