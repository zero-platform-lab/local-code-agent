# LLM への接続

接続先を OpenAI 互換の 1 種類に絞ったうえで、実装ごとの差を設定で吸収する。
**「OpenAI 互換」を名乗る実装は、対応する要求の形が揃っていない。**

## 目的

| 満たす要件                                                           | 内容                                                      |
| -------------------------------------------------------------------- | --------------------------------------------------------- |
| `FR-PROV-01` `FR-PROV-01a`                                           | 接続先を OpenAI 互換に限る。試験用の接続先を別に持つ      |
| `FR-PROV-02` `FR-PROV-02a`                                           | 接続先の登録と、プロファイルの切り替え                    |
| `FR-PROV-03` `FR-PROV-03a`                                           | Azure OpenAI と Azure AI Inference                        |
| `FR-PROV-04` `FR-PROV-05`                                            | 追加のヘッダーと、ストリーミングの切り替え                |
| `FR-PROV-06` `FR-PROV-06a` `FR-PROV-07` `FR-PROV-07a`                | 推論の深さと Responses API                                |
| `FR-PROV-08` `FR-PROV-08a`                                           | 温度と、出力の上限を送るかどうか。gpt-oss の推奨値        |
| `FR-PROV-09` `FR-PROV-09a` `FR-PROV-09b` `FR-PROV-09c` `FR-PROV-09d` | 疎通の確認                                                |
| `FR-PROV-10`                                                         | トークンの消費量と費用の集計                              |
| `NFR-SEC-06` `NFR-SEC-07`                                            | API キーを SecretStorage へ置き、追加ヘッダーの値を伏せる |
| `NFR-USA-03` `NFR-USA-03a`                                           | 失敗したときに、送信した内容と次の操作を示す              |
| `NFR-CMP-01` `NFR-CMP-01a`                                           | 実装ごとの差を設定で吸収する                              |

ユースケースは UC-17（接続先を登録し、疎通を確かめる）。

### 扱わないもの

| 対象                         | どこにあるか                   |
| ---------------------------- | ------------------------------ |
| proxy の解決                 | [network.md](network.md)       |
| 応答の待機の上限             | [agent-loop.md](agent-loop.md) |
| モードごとの接続先の割り当て | [modes.md](modes.md)           |

## 方式

実装は `src/api/providers/openai.ts`。OpenAI 互換と試験用の 2 つ以外は、接続の構築の
時点で例外にして拒否する。スタブを残さない。

### 実装ごとの差を吸収する設定

| 設定                           | 吸収する差                                     |
| ------------------------------ | ---------------------------------------------- |
| Azure を使う                   | 認証のヘッダーの名前と、URL の組み立てが変わる |
| Responses API を使う           | 推論とツールを併用できない接続先がある         |
| ツール併用時に推論の深さを送る | 併用に対応した接続先で、深さを送れるようにする |
| ストリーミング                 | ストリーミングに対応しない接続先がある         |
| 出力の上限を送る               | 上限の指定を受け付けない接続先がある           |

Azure AI Inference は、URL のドメインから自動で判別する。

### gpt-oss は推奨値を既定にする

モデル名に `gpt-oss` を含む（大文字・`openai/` などの前置きは問わない）モデルには、利用者が
設定していない項目に、OpenAI のモデルカードの推奨値を使う。

| 項目           | 値      | 理由                                                                                      |
| -------------- | ------- | ----------------------------------------------------------------------------------------- |
| 温度           | 1.0     | 配信元の既定は 0.6〜0.8 のことがあり（Cloudflare・LM Studio）、推奨より低いと推論が落ちる |
| top_p          | 1.0     | 温度と同じ。本製品には top_p の設定が無いので、常にこの値を送る                           |
| 推論の深さ     | medium  | 速さと質の釣り合いが取れる値。配信元（Together）の推奨も medium                           |
| 文脈長         | 131,072 | 学習時の長さ。従来の既定 128,000 では、要約を始める位置が実際とずれる                     |
| 画像を受け取る | しない  | gpt-oss は文字だけのモデル。画像を送ると接続先が拒否するか、黙って捨てる                  |

**サーバの既定に任せない。** 同じモデルでも、配信元によって既定の温度が違う。温度と top_p は
Chat Completions と Responses API の両方で送る。gpt-oss は推論の深さと温度を一緒に受け付ける
（GPT-5.x のように 400 にならない）。

利用者の設定が先に立つ。温度（`modelTemperature`）を設定すればその値を送り、推論の深さを
切れば（`enableReasoningEffort: false`）送らない。文脈長・画像・推論の深さは、モデル情報
（`openAiCustomModelInfo`）を保存していればそちらを丸ごと使う。設定画面で一度でも編集すると
保存されるので、推奨値に戻すには「既定に戻す」を押す（gpt-oss なら推奨値に戻る）。

既定のモデル情報は `defaultOpenAiModelInfo(modelId)`（`packages/types`）の 1 箇所で決め、
送信側（`OpenAiHandler.getModel`）と設定画面（`OpenAICompatible`・`useSelectedModel`）が
同じものを使う。

### 疎通の確認は 2 回投げる

1 回目はツールを付けずに、2 回目は付けて投げる。差はツールだけなので、2 回目だけが
詰まれば原因を 1 つに絞れる。上限の時間は実際のリクエストと同じにする。疎通の確認
だけ短くすると、応答の遅い接続先を「繋がらない」と誤って判定する。

診断には、実際に送る URL・ヘッダーの名前と長さ・本文をそのまま載せる。ヘッダーの
値は、名前に関わらず伏せる。**送信内容が分からないまま切り分けを進めさせない。**

proxy の解決は、実際のリクエストと同じ経路を使う。別々に引くと、診断が実態とずれる。

## 制約

- 接続先の設定は VS Code の設定ファイルへ置かない。拡張の保存先に持ち、API キーは
  SecretStorage へ置く。
- 費用の集計は、接続先が使用量を返す場合にだけできる。
- Responses API に対応しない接続先では、その設定を拒否する。

## 危険なところ

- **疎通の確認と実際のリクエストで、別々の設定を引かない。** 引くと、確認では成功するのに
  実際には失敗する状態になる。
- 診断へ載せる値を増やすときは、伏せる対象を併せて確かめる。診断はそのまま外部へ
  渡される。
- **既定のモデル情報を、送信側と設定画面で別々に決めない。** 別々にすると、画面に出る
  文脈長や推論の深さと、実際に送る値がずれる。`defaultOpenAiModelInfo` を通す。

## 確かめ方

| 何を                                       | どこで                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 対応しない接続先を拒否すること             | `src/api/providers/__tests__/openai.spec.ts`                                              |
| 認証のヘッダーが伏せられること             | `src/api/providers/__tests__/testOpenAiConnection.diagnostics.spec.ts`                    |
| 2 回目だけの失敗を区別すること             | 同上                                                                                      |
| gpt-oss に推奨値を送り、設定を優先すること | `src/api/providers/__tests__/gptOssReasoning.spec.ts`                                     |
| 推奨値の中身と、モデル名での見分け         | `packages/types/src/__tests__/openai-defaults.spec.ts`                                    |
| 設定画面が同じ既定を出すこと               | `webview-ui/src/components/settings/providers/__tests__/OpenAICompatible.wiring.spec.tsx` |
| 疎通の確認と実際で同じ proxy を使うこと    | `src/api/providers/__tests__/testOpenAiConnection.proxy-source.spec.ts`                   |
| Responses API の経路                       | `src/api/providers/__tests__/responses-api.integration.spec.ts`                           |
| 推論とツールの併用                         | `src/api/providers/__tests__/reasoning-none.integration.spec.ts`                          |
| Azure の経路                               | `src/api/providers/__tests__/openaiAzure.integration.spec.ts`                             |

## できていないこと

- 費用の集計は、使用量を返さない接続先では動かない（`FR-PROV-10`）。
- 実際のエンドポイントへ要求を送る試験は、環境変数の背後に置いてあり、品質ゲートでは
  実行しない（`FR-PROV-09`）。
