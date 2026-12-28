---
description: "拡張機能の新しいリリースを作る"
argument-hint: patch | minor | major
mode: code
---

# リリース手順

**自動化されたリリースパイプラインは存在しない。** GitHub Actions は 2026-07-26 に
全廃済みで、`gh pr checks` は常に空を返す。以下は全て手動で実行する。
`pnpm ci:local --strict` が唯一のゲート。

changesets（`.changeset/`, `@changesets/cli`）は upstream Roo Code 由来の足場で、
この fork では一度も使わなかったため、vitest 4 への移行と同じ PR で削除した。
バージョンは `src/package.json` を直接編集する。

## 1. 前回リリースと変更内容を確認

```bash
gh release list --limit 5
git tag --sort=-v:refname | head -5

# 前回タグ以降にマージされた PR
git log --oneline $(git describe --tags --abbrev=0)..main
```

## 2. バージョンを決める

**ベータ期間中は `0.x.y` を使う。** 0.x 自体が「未安定」を意味する。

### 0.x での minor と patch の使い分け

semver は 0.x について規定を持たない（破壊的変更を minor で公開してよいとされる）。
本プロジェクトでは次の基準を採る。

| 変更内容                           | 上げる桁         | 例                     |
| ---------------------------------- | ---------------- | ---------------------- |
| 破壊的変更、機能追加               | minor（`0.X.0`） | モードの集約（v0.3.0） |
| 不具合修正、ビルドと CI のみの変更 | patch（`0.3.X`） | proxy の修正（v0.2.1） |

利用者にとっての意味は、minor が上がった場合は使い方が変わる可能性があり、
patch が上がった場合は同じ使い方のまま修正されている、というものである。

### 1.0.0 に上げる条件

**private リポジトリの外へ配布を始める時点で `1.0.0` にする。** Marketplace への
公開、または組織外への `.vsix` の配布がこれに当たる。内部利用が続く間は 0.x を
維持する。中身が安定していることは条件に含めない。

1.0.0 以降は通常の semver に従う（破壊的変更は major、機能追加は minor、
不具合修正は patch）。

### その他

- vsce の検証は `semver.valid()` なので `1.0.0-beta.1` のようなプレリリース表記でも
  `.vsix` は作れる（実測確認済み）。ただし本プロジェクトは 0.x 運用を採る。
- VS Code はバージョンが下がる更新を提示しない。番号を下げる場合は、
  利用者に手動アンインストール→再インストールが要ることをリリースノートに書く。

## 3. ブランチを切る

```bash
git checkout main && git pull
git checkout -b release/vX.Y.Z
```

## 4. バージョンと変更履歴を更新

- `src/package.json` の `version` を `X.Y.Z` に変更する。
  他の `package.json`（`apps/`, `packages/`）は拡張機能のバージョンとは無関係なので
  触らない。
- 変更内容は **GitHub Release のノート**に直接書く（`CHANGELOG.md` は廃止した）。
  `.vsix` には同梱しない。

ベータ版なら、節の先頭に「**ベータ版です。**」と明記する。

## 5. 検証（ここでは .vsix を作らない）

```bash
pnpm ci:local --strict     # 唯一のゲート。全ステップ PASS が必須
pnpm audit --prod          # 0 件を維持する。非ゼロなら止める（ci:local でも実行される）
```

### 実エンドポイントとの相性を 1 回だけ確かめる

ゲートの e2e はフェイクの OpenAI 互換サーバ相手に回している。フェイクは
「こちらが理解した仕様」であって実物ではないので、SSE の刻み方や tool_calls の
分割が違うサーバでは繋がらない可能性がある。**リリース前に 1 回だけ実物で叩く。**

```bash
# 例: ローカルの Ollama（別ターミナルで起動しておく）
cd apps/vscode-e2e
OPENAI_BASE_URL=http://127.0.0.1:11434/v1 \
OPENAI_MODEL_ID=gpt-oss:20b \
OPENAI_API_KEY=ollama \
  xvfb-run -a pnpm test:live
```

`[live] say=completion_result tool_call=true ...` が出れば、ツール呼び出しまで
含めて経路が通っている。モデルの応答待ちで 1〜3 分かかる。
`api_req_retry_delayed` が出た場合は相性の問題なので、そこで止めて原因を見る。

**この段階で `pnpm vsix` を実行してはいけない。** Release に添付する `.vsix` は
「タグが指すコミット」から作られるべきで、未 commit のワーキングツリーや
release ブランチから作ると tag と対応関係が取れない。生成物とタグの照合が壊れる。

もし「PR を出す前にビルド可能なことを確認したい」だけなら、生成物を捨てる:

```bash
pnpm vsix && rm -f bin/openai-agent-*.vsix
```

## 6. PR を出してマージ

```bash
git push -u origin release/vX.Y.Z
gh pr create --base main --title "chore(release): vX.Y.Z" --body "..."
gh pr merge <番号> --squash --delete-branch
```

## 7. タグを打つ

```bash
git checkout main && git pull
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
```

`.husky/pre-push` は push される ref を見て判定するので、main にいてもタグ push は
通る（PR #326）。ブロックされるのは `refs/heads/main` を更新する push だけ。

## 8. .vsix をビルド（ここが唯一のビルドポイント）

```bash
rm -f bin/*.vsix bin/*.sbom.cdx.json   # 古い成果物を必ず消してから
pnpm vsix                 # bin/openai-agent-X.Y.Z.vsix が出ること
pnpm sbom                 # bin/openai-agent-X.Y.Z.sbom.cdx.json が出ること
```

### モデルを同梱した配布物（`-with-model`）

外へ出られない端末のために、第 2 層のモデルを同梱した Linux 用と Windows 用も作る
（要件 `FR-PII-23j`）。モデルは拡張と別のタグ（`model-ner-ja-v1`）から取って展開する。

```bash
mkdir -p /tmp/ner && cd /tmp/ner
gh release download model-ner-ja-v1 -R zero-platform-lab/local-code-agent -p ner-ja.tar.gz -p SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS   # 書庫（ner-ja.tar.gz）を照合する
tar xzf ner-ja.tar.gz && cp SHA256SUMS ner-ja/   # 展開すると ner-ja/ の下に並ぶ。照合の値も一緒に置く
cd -  # リポジトリへ戻る
(cd src && pnpm exec node package-vsix.mjs linux-x64 win32-x64 --with-model=/tmp/ner/ner-ja)  # pnpm exec で vsce などを PATH に入れる
# bin/openai-agent-linux-x64-with-model-X.Y.Z.vsix と bin/openai-agent-win32-x64-with-model-X.Y.Z.vsix が出ること
```

束ね方（`copyNerModel`）が `SHA256SUMS` と照合してから写す。合わなければ失敗する。
**`pnpm vsix` と `pnpm sbom` の後に作る。** 同梱版を作ると `dist/` にモデルが残るので、
その後に同梱しない版を作り直す場合は `pnpm vsix` からやり直す（束ね方が `dist/` を消してから作る）。
SBOM は同梱しない版から作ったもので足りる（モデルはコードではない）。

**SBOM は `.vsix` に実際に入ったモジュールから作る。** この拡張は
`vsce package --no-dependencies` で梱包し、`.vscodeignore` が node_modules を全除外する
ため、配布物に入るのは esbuild が束ねた `dist/` と vite が束ねた
`webview-ui/build/assets/` だけである。宣言上の依存一覧（package.json / lockfile）は
配布物の中身と一致しないので使わない。

`pnpm sbom` は esbuild の metafile（`src/esbuild-metafile.json`）と rollup のモジュール
一覧（`webview-ui/vite-modules.json`）を読む。どちらもビルド時に生成されるので、
**`pnpm vsix` の後に実行すること**。

タグを打った直後の main HEAD からビルドする。手順 5 で作ったものを流用しないこと
（同じコミットから作れば bit-for-bit で一致することが多いが、依存や環境が変わると
ズレる可能性がある。「Release 添付の vsix はタグから作った」を不変条件に保つ）。

## 9. GitHub Release を作る

```bash
gh release create vX.Y.Z \
  --title "vX.Y.Z" \
  --prerelease \                       # ベータ版なら必須
  --notes "..." \
  bin/openai-agent-X.Y.Z.vsix \
  bin/openai-agent-linux-x64-X.Y.Z.vsix bin/openai-agent-win32-x64-X.Y.Z.vsix \
  bin/openai-agent-linux-x64-with-model-X.Y.Z.vsix bin/openai-agent-win32-x64-with-model-X.Y.Z.vsix \
  bin/openai-agent-X.Y.Z.sbom.cdx.json
```

- リリースノートは**日本語**で書く。変更内容に加えて、インストール手順と
  検証結果（`pnpm audit` / `pnpm ci:local` / `.vsix` のサイズ）を添える。
- `.vsix` を必ず添付する。リポジトリは private なので、閲覧できるのは org
  メンバーのみ。
- ベータ版で `--prerelease` を付け忘れると安定版として表示される。

## 10. 確認

```bash
gh release view vX.Y.Z --json tagName,isDraft,isPrerelease,assets
git rev-parse vX.Y.Z^{commit}   # main の HEAD と一致すること

# 同じコミットから再度ビルドしても bit-for-bit で同じになるべき（決定性チェック）
sha256sum bin/openai-agent-X.Y.Z.vsix
```

## 打ち直しが必要になったら

タグと Release を消してから作り直す。ダウンロード数を先に確認すること。

```bash
gh release view vX.Y.Z --json assets --jq '.assets[]|{name,downloadCount}'
gh release delete vX.Y.Z --yes --cleanup-tag   # remote タグも消える
git tag -d vX.Y.Z                              # ローカルタグ
```
