# 外部通信と proxy

**既定の外部通信は、利用者が設定した LLM への 1 本だけである。** 通信先が増えるのは、
利用者が明示的に有効にした場合に限る。

## 目的

| 満たす要件                                                                   | 内容                                                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `FR-NET-01` `FR-NET-02` `FR-NET-03`                                          | 通信の方式                                                             |
| `FR-NET-10` `FR-NET-10a` `FR-NET-11`                                         | 通信先を数えられる状態に保つ                                           |
| `FR-NET-12` `FR-NET-12a` `FR-NET-12b` `FR-NET-12c` `FR-NET-12d` `FR-NET-12e` | proxy の解決                                                           |
| `FR-NET-12a1` `FR-NET-13a`                                                   | SOCKS の名前の解決は proxy 側で行う。スキルの取得は解決だけを共有する  |
| `FR-NET-13` `FR-NET-14`                                                      | proxy を通らない経路と、開発時の中継                                   |
| `FR-NET-15` `FR-NET-15a` `FR-NET-15b` `FR-NET-15c` `FR-NET-15d`              | プロファイルごとの証明書（CA・クライアント証明書）と、接続の失敗の原因 |
| `NFR-PRV-01` `NFR-PRV-02` `NFR-PRV-03` `NFR-PRV-04`                          | テレメトリを持たず、通信先を限る                                       |
| `NFR-PERF-06`                                                                | proxy の接続を宛先ごとに再利用する                                     |

### 扱わないもの

| 対象                   | どこにあるか                     |
| ---------------------- | -------------------------------- |
| LLM への要求の形       | [provider.md](provider.md)       |
| MCP サーバの接続の管理 | [mcp-servers.md](mcp-servers.md) |

## 方式

proxy の解決は `src/utils/proxyDispatcher.ts` の 1 か所に置く。LLM の呼び出し・疎通の
確認・`web_fetch` の 3 つがここを通る。

### 通信先の数え方

| 経路                  | 既定                           |
| --------------------- | ------------------------------ |
| LLM のエンドポイント  | 通信する                       |
| `web_fetch`           | 通信しない。有効にしたときだけ |
| リモートの MCP サーバ | 通信しない。設定したときだけ   |
| コードインデックス    | 通信しない。有効にしたときだけ |
| 起動時のモデルの一覧  | 取得しない                     |
| 利用状況の送信        | 持たない                       |

**「外部通信は LLM だけ」と書くときは、明示的に有効にした場合の例外を併せて書く。**
例外を書かないと、事実と食い違う。

### proxy の優先順位

1. プロバイダプロファイルごとの指定（継承・直結・個別の指定の 3 種類）
2. VS Code が proxy を自前で解決している場合は、独自の proxy を重ねない
3. VS Code の設定
4. 環境変数

**2 を飛ばすと、認証付きの proxy を経由しないと届かない接続先が全部失敗する。** VS Code は
認証と自動設定を自前で扱う。そこへ独自の proxy を重ねると、その解決を上書きしてしまう。
ただしプロファイルで明示した場合は、利用者の意図を優先して 2 より前に上書きする。

### SOCKS は自前で組む

HTTP の proxy は undici の機能で足りるが、SOCKS には対応していない。SOCKS で張った
ソケットを undici へ渡す形にする。

接続の解決は宛先ごとに保持する。1 つだけ保持する形にすると、SOCKS 経由のモデルと
直結のモデルを交互に使うたびに作り直すことになる。

### 証明書はプロファイルごとに指定する

社内の LLM の窓口は、専用の CA で署名した証明書を使っていたり、共有のクライアント証明書を
求めたりする。プロバイダプロファイルごとに、CA のファイル・クライアント証明書のファイル
（`.pfx` / `.p12`、または PEM と秘密鍵）・パスワードを指定できる（`src/utils/modelTls.ts`）。
パスワードは API キーと同じく SecretStorage に置き、設定を書き出すときは消す。

**接続先の CA だけが要るなら、指定しなくてよい。** OS の証明書ストアに CA を入れれば、
VS Code が拡張の通信に足す（設定 `http.systemCertificates`）。Windows の実機で、v0.10.1 の
まま通ることを確かめた。

**クライアント証明書を求められたら、指定が要る。** VS Code が差し替えた `fetch` には、
クライアント証明書を渡す方法が無い。証明書を指定したプロファイルは、拡張が undici で接続を作る。
その代わり、次の 2 つを自分で持つ。

- **信頼する CA。** `ca` を指定すると、Node は既定の CA を使わなくなる。Node が持つ CA と
  `NODE_EXTRA_CA_CERTS`、OS の証明書ストアの CA（`tls.getCACertificates`）を先に並べ、
  指定した CA を足す。並べないと、OS に入れた社内の CA も公開 CA も信頼しなくなる
- **proxy。** VS Code の proxy の自動解決（PAC やシステムの設定）は使えない。プロファイルの
  proxy の指定、VS Code の `http.proxy`、環境変数の順で決める（`FR-NET-15b`）

**`.pfx` に CA が入っていれば、CA の欄は要らない。** Node は `pfx` の中の CA 証明書も信頼する。
Windows の `Export-PfxCertificate` は、既定（`-ChainOption BuildChain`）で CA まで含めて書き出す。
#143 で、CA を OS のストアにも CA の欄にも置かずに、CA を含む `.pfx` だけで通ることを確かめた。
CA を含まない `.pfx`（`-ChainOption EndEntityCertOnly`）なら、OS のストアか CA の欄が要る。

チャット・モデルの一覧・疎通の確認は、同じ指定（`proxyOverrideOf`）で接続する。画面が拡張へ
送る値も 1 つの関数（`modelConnectionValues`）にまとめ、どれか 1 つだけ証明書なしで接続する
ことを防ぐ。

**証明書を読めないときは、証明書なしで接続しない。** 黙って VS Code の `fetch` に戻すと、
窓口に 403 で断られ、原因が証明書の設定だと分からない。読めなかった理由を持った失敗の
dispatcher を返し、疎通の確認の診断にも理由を出す。

接続の失敗は、SDK が `Connection error.` にまとめて本当の原因を `cause` の奥にしまう。
`cause` をたどって、いちばん奥のコードと文（`SELF_SIGNED_CERT_IN_CHAIN` など）を文に足す。

## 制約

- リモートの MCP サーバは、この解決を通らない。別の経路で接続する。
- Node の標準の通信は、環境変数の proxy を自動では読まない。明示的に渡す。
- `NO_PROXY` に対応しない。宛先ごとの除外は、プロファイルごとの直結の指定で代える。
- 証明書を指定したプロファイルは、VS Code の proxy の自動解決（PAC やシステムの設定）を使えない。
- OS の証明書ストアの CA を読むのは Node 22.15 から。それより古い Node では、Node が持つ CA だけになる。

## 危険なところ

- **「すべての外部通信はこの 1 か所を通る」と書く前に、経路ごとに確かめる。**
  以前この主張を書いたが、リモートの MCP だけが通っていなかった。
- VS Code が proxy を管理しているかどうかの判定を外すと、認証付きの proxy の環境で
  すべての通信が失敗する。
- **指定した CA だけを `ca` に渡さない。** 既定の CA を使わなくなり、公開 CA で署名した
  窓口にも、OS に入れた社内の CA にもつながらなくなる。
- **共有のクライアント証明書は、秘密鍵を持つ人全員が使える。** 漏れたら全員分を作り直す。
  パスワードは SecretStorage に置くが、ファイル自体の置き場所は利用者が守る。

## 確かめ方

| 何を                           | どこで                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------- |
| 優先順位の解決                 | `src/utils/__tests__/proxyDispatcher.spec.ts`                                   |
| プロファイルごとの指定         | `src/utils/__tests__/proxyDispatcher.perModel.spec.ts`                          |
| SOCKS の経路                   | `src/utils/__tests__/socksDispatcher.spec.ts`                                   |
| 通信が解決を通ること           | `src/utils/__tests__/fetchThrough.spec.ts`                                      |
| 疎通の確認が同じ解決を使うこと | `src/api/providers/__tests__/testOpenAiConnection.proxy-source.spec.ts`         |
| 証明書（擬似の窓口で）         | `src/api/providers/__tests__/openai.tls.pseudo.spec.ts`                         |
| 証明書の読み込み               | `src/utils/__tests__/modelTls.spec.ts`                                          |
| 接続の失敗の原因               | `src/api/providers/utils/__tests__/error-handler.spec.ts`                       |
| 画面が送る値                   | `webview-ui/src/components/settings/__tests__/ModelTlsSettingsControl.spec.tsx` |

## できていないこと

- リモートの MCP が proxy の解決を通らない（`FR-NET-13`）。
- `NO_PROXY` に対応しない（`FR-NET-12b`）。プロファイルごとの直結の指定で代えており、
  対応の予定は無い。
- OS の証明書ストアから CA を読む部分は、自動の試験で確かめていない（`FR-NET-15`）。
  ストアに入れるには管理者の権限が要るため、Windows の実機で確かめる。
- Windows の証明書ストアの「個人」にあるクライアント証明書は、直接は使えない（`FR-NET-15a`）。
  `.pfx` に書き出して指定する。
