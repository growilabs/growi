# Research & Design Decisions

## Summary
- **Feature**: `bulk-export-external-images`
- **Discovery Scope**: Extension（既存の一括エクスポートの添付画像取り込みに、外部画像の取り込みを足す）。
  ただし外向きに取得する処理を新しく作るため、セキュリティの部分は full discovery 相当で調べた。
- **Key Findings**:
  - ワイルドカードの照合は、Node 標準の `tls.checkServerIdentity` で RFC 6125 の規則に従わせられる（依存の追加なし）。
    CSP の host-source の照合を実装した、広く使われる軽い npm パッケージは見当たらない。
  - 公開アドレスの判定・確かめた IP への接続・転送の追跡は、Node 24 の標準機能（`net.BlockList`、
    `dns.promises.lookup`、`http.request` の `lookup` オプション、専用の `http.Agent`）で足りる。
    apps/app に IP 判定のライブラリ（ipaddr.js など）は直接の依存として入っていない。
  - sanitize 済みの HTML では、`<img src>` の値の `&` と `"` が `&#x26;` と `&#x22;` に置き換わる
    （rehype-stringify で実測）。属性値は必ず `"` で囲まれ、値の中の `"` は置き換わるので、
    `"…"` を 1 単位として読めばタグを取り出せる。

## Research Log

### ワイルドカードの照合の標準とライブラリ
- **Context**: 要件 2.4。ユーザーは「よりメジャーで軽量なライブラリで判定できる標準」に合わせることを許した。
- **Sources Consulted**: Node.js `tls.checkServerIdentity` のドキュメント、Node 24.22.2 での実測。
- **Findings**（実測。`subjectaltname` に `DNS:<項目>` を渡した合成の証明書オブジェクトで照合）:
  - `*.example.com` は `a.example.com` に当たり、`a.b.example.com` と `example.com` には当たらない。
  - 大文字と小文字は区別しない。末尾のドット（`example.com.`）は当たる。
  - `*.com` は当たらない（ラベルが 2 つしかないワイルドカードを Node が受け付けない）。
  - `f*.example.com`（ラベルの一部だけのワイルドカード）は当たる。
  - ワイルドカードは `xn--` で始まるラベル（国際化ドメイン名の ASCII 表記）にも当たる（`*.example.com` は
    `xn--o1qu10g.example.com` に当たる）。Node が字句どおりに比べるのは、項目の左端のラベルが `xn--` を含むとき
    （`xn--*.example.com` など）だけで、その形は部分ワイルドカードとして保存時に拒否する。
  - IP は `IP Address:<項目>` で照合でき、`0:0:0:0:0:0:0:1` と `::1` のような表記の違いを吸収する。
  - CSP の host-source（何段のサブドメインにも当たる）を実装した、広く使われる軽いパッケージは見つからなかった。
    glob のライブラリ（micromatch など）はドメインの標準ではない。
- **Implications**: RFC 6125（TLS 証明書と同じ）を採る。部分ワイルドカードは保存時に拒否する（要件 1.5）。
  照合の規則（1 段のサブドメインだけ、自身には当たらない）を管理画面の説明に書く（要件 2.4）。
  証明書の API を別の目的で使うので、上の挙動を spec のテストで固定する。

### 公開アドレスの判定と接続
- **Context**: 要件 3.1〜3.3、3.7。
- **Findings**:
  - `net.BlockList` は IPv4 の範囲で、IPv4 を埋め込んだ IPv6（`::ffff:7f00:1`）も判定する（実測）。
    `::127.0.0.1`（IPv4 互換）や `64:ff9b::7f00:1`（NAT64）は IPv4 の範囲に当たらないので、別に拒否する範囲に入れる。
  - URL の解析で、`http://2130706433/` や `http://0x7f.1/` のホストは `127.0.0.1` に直る。
    10 進・16 進の表記は URL の解析のあとで判定すれば同じ規則で拒否できる。
  - `http.request` の `lookup` オプションに自前の関数を渡すと、接続のたびにその関数が呼ばれる。Node 24 では
    `autoSelectFamily` が既定で有効なので、`options.all` が真で呼ばれることがあり、その形で返す必要がある。
    IP で書かれたホストでは `lookup` が呼ばれないので、接続前に別に判定する。
  - 既存の `validate-extractor-uri.ts` のメタデータのアドレスのうち、`fd00:ec2::254` は ULA（fc00::/7）、
    `100.100.100.200` は CGNAT（100.64.0.0/10）の範囲の中にある。プライベートを許す設定のときもこれらを拒否するには、
    メタデータの判定をプライベートの判定より先に行う必要がある。
- **Implications**: アドレスの判定は「常に拒否（ループバック・メタデータ・リンクローカルなど）→ プライベート
  （設定があるときだけ許す）→ 公開」の順で行う。

### プロキシの環境変数
- **Findings**: Node 24 は `--use-env-proxy` / `NODE_USE_ENV_PROXY` で、グローバルの Agent が `HTTP(S)_PROXY` を使う。
  プロキシ経由では宛先の名前をプロキシが引くので、こちらの `lookup` と IP の判定が効かない。
- **Implications**: 取得には、プロキシの設定を持たない専用の `http.Agent` / `https.Agent` を使う。外向きの通信に
  プロキシが必須の環境では外部画像を取得できない（失敗として落ちるだけ）。

### 設定の読み込み
- **Findings**:
  - `ConfigLoader.parseEnvValue` は、数値を `parseInt`（誤記で `NaN`）、配列を `JSON.parse`（失敗で `null`）で読む。
    `NaN` を上限に使うと `size > NaN` が常に偽になり、上限が効かなくなる。
  - 環境変数だけで決める設定は `ENV_ONLY_GROUPS` に入れると `getConfig` が環境変数の値を返す。既存の
    `env:useOnlyEnvVars:app:isBulkExportPagesEnabled` はこの一覧に入っておらず、PUT も保存を拒否しない。
    添付ファイル検索（`attachment-search-admin.ts`）は、固定中の保存を 409 `config_locked_by_env_vars` で拒否する。
  - `configManager.updateConfigs(…, { skipPubsub: true })` は、ほかのアプリのインスタンスへ設定の更新を知らせない。
    既存の `/app-settings/page-bulk-export-settings` の PUT はこれを付けている。
- **Implications**: 下の Decision を参照。

### sanitize 済み HTML での `<img>` の表記
- **Findings**: rehype-stringify は属性値を `"` で囲み、`&` を `&#x26;`、`"` を `&#x22;` にする。`<` と `>` は
  属性値の中でもそのまま残る。`srcset` は `src="` とは別の属性名として書き出される。
- **Implications**: タグを `"…"` を 1 単位として読むと、属性値の中の `>` で切れない。属性値の中に `<img` や
  ` src="` が文字どおり残りうる（`title="<img "`、`alt=" src="`）ので、`<img` だけを探さずにすべてのタグを先頭から
  順に読み、タグの中も属性値を 1 単位として読み飛ばす。値は文字参照を戻してから URL として解析する。
  sanitize で `<img>` の `srcset` は消え、コメント・`<style>`・`<script>` は残らない（本文の `<` は `&#x3C;` になる）。

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| GROWI 本体で取得して保存する（採用） | HTML を作る段階で取得し、`_bulk-export-assets/` に置いて `src` を書き換える | pdf-converter の防御を変えない。wiki ごとの設定を本体が持つ | 本体に外向きの取得処理が増える | brief の Approach |
| pdf-converter が代わりに取得する | Puppeteer の `request.respond()` で渡す | 本体の変更が少ない | 共有の変換サーバーに認証がなく、wiki ごとの設定を確かめられない | 不採用（brief） |
| 既存の取得部品（axios）を使う | axios の `lookup`・`beforeRedirect` | 依存が既にある | 転送の 1 段ずつの判定と、受け取りながらの上限をライブラリの外で組むことになる | 不採用。標準の `http.request` で足りる |

## Design Decisions

### Decision: ワイルドカードは RFC 6125（Node 標準の照合）に従う
- **Context**: 要件 2.2〜2.4。
- **Alternatives Considered**:
  1. CSP の host-source — 何段でも当たるが、広く使われる軽いライブラリがない。
  2. RFC 6125 — Node 標準の `tls.checkServerIdentity` で判定できる。
- **Selected Approach**: RFC 6125。`*.example.com` は 1 段のサブドメインにだけ当たる。
- **Rationale**: ユーザーの決定（「よりメジャーで軽量なライブラリで判定できる方」）。依存が増えない。
- **Trade-offs**: `a.b.example.com` を許すには `*.b.example.com` を別に書く必要がある。
- **Follow-up**: 実測した挙動を `allowed-hosts.spec.ts` で固定する（Node の更新で変わったら気づけるように）。

### Decision: アドレスの判定の順序と範囲
- **Selected Approach**: 次の順で判定する。
  1. 常に拒否: 未指定（0.0.0.0/8、::）、ループバック（127.0.0.0/8、::1）、リンクローカル（169.254.0.0/16、fe80::/10）、
     クラウドのメタデータ（既存の `isCloudMetadataAddress` の一覧）、マルチキャスト、ブロードキャスト、予約済み、
     文書用、ベンチマーク用、IPv4 を埋め込む IPv6 の形式（::/96、64:ff9b::/96、64:ff9b:1::/48、2002::/16、2001::/32）。
  2. プライベート: 10.0.0.0/8、172.16.0.0/12、192.168.0.0/16、100.64.0.0/10、fc00::/7。設定があるときだけ許す。
  3. IPv6 の 2000::/3 の外は拒否する（fc00::/7 も 2000::/3 の外なので、2. より先に判定すると 2. が効かない）。
  4. それ以外は公開として許す。
- **Rationale**: メタデータのアドレスの一部がプライベートの範囲の中にあるため、常に拒否する判定を先にする。
  IPv6 は公開の範囲（2000::/3）の外を拒否し、IPv4 を埋め込む形式は中の IPv4 を確かめずに拒否する（画像の取得で
  これらの形式を使う理由がない）。

### Decision: 取得の部品は名前解決とアドレスの判定を引数で受け取る
- **Context**: ループバックは常に拒否するので、手元の HTTP サーバーを使うテストは、本番の判定のままでは書けない。
- **Selected Approach**: `fetchImage` は `lookup`（名前解決）と `isAllowedAddress`（アドレスの判定）を引数で受け取る。
  本番では `dns.promises.lookup` と `createAddressPolicy()` を渡し、テストでは手元のサーバーへ向ける関数を渡す。
- **Rationale**: 本番の判定を緩めずに、転送・上限・中断を実際の HTTP で試せる（module-design.md の
  「Executors Take Their Work-Set as Input」）。

### Decision: 環境変数から読む値は、壊れていたら安全側に倒す
- **Selected Approach**: 設定を読む関数が、上限が有限の正の数でなければ既定値に戻し、許可の一覧が文字列の配列で
  なければ空として扱い、どちらも警告をログに出す。許可の一覧の各項目も読むときに検査し、不正な項目は捨てて警告する。

### Decision: 環境変数での固定は添付ファイル検索と同じ形にする
- **Selected Approach**: 許可の一覧のキーを `ENV_ONLY_GROUPS` に入れる。固定中に PUT で許可の一覧を送ると
  409 `config_locked_by_env_vars` を返す。プライベートを許す設定と上限は管理画面に出さず、`ConfigSource.env` で読む
  （DB に値があっても使わない）。
- **Rationale**: 一括エクスポートの既存の有効・無効の切り替えは固定中の保存を拒否しておらず、手本にしない。

### Decision: 一括エクスポートの設定の保存は、ほかのインスタンスにも知らせる
- **Context**: 既存の PUT は `skipPubsub: true` を付けており、ほかのインスタンスは設定を読み直さない。
  許可の一覧からホストを外しても、エクスポートのジョブを動かすインスタンスに届かないおそれがある。
- **Selected Approach**: `/app-settings/page-bulk-export-settings` の PUT から `skipPubsub: true` を外す。
- **Trade-offs**: 既存の 2 項目（有効・無効、保存期間）の保存もほかのインスタンスへ知らせるようになる。
  これは正しい方向への変化で、単一インスタンスでは挙動は変わらない。

### Decision: 資産の名前と種類の規則を共有する
- **Selected Approach**: `ASSETS_DIRNAME` と `IMAGE_EXTENSIONS` を `embed-images.ts` から `bulk-export-assets.ts` へ
  移し、添付画像と外部画像の両方がそこから読む。外部画像のファイル名は `ext-<URL の SHA-256 の先頭 32 文字>` に
  確かめた種類の拡張子を付けたもの。添付画像（24 桁の ID）とは衝突しない。
- **Rationale**: pdf-converter が `*.html` だけをページとして変換する前提に、両方の資産が同じ規則で従う。

### Decision: 1 ジョブの合計の上限は、取り込む画像の合計を抑える
- **Context**: 要件 5.1・5.5。実測（5,000 ページ・外部画像 2,000 枚）で、取り込んだ画像 637MB に対し PDF は 2.0GB、
  tar.gz は 2.08GB になった。PDF にはページごとに、そのページが参照する画像が入るため。
- **Alternatives Considered**:
  1. 合計の上限（既定 1GB）を、取り込む画像の合計（通信量と一時ファイル）の上限として据え置く。
  2. 既定値を下げる — PDF も間接的に小さくなるが、画像の多い wiki で取り込まれない画像が増え、参照の回数による膨らみは残る。
  3. PDF や tar.gz の大きさを抑える上限を別に足す — 要件と設計を広げる。
- **Selected Approach**: 1。PDF と tar.gz の大きさは抑えない。
- **Rationale**: ユーザーの決定。PDF が参照の回数に比例して大きくなるのは添付画像と共通の性質で、外部画像だけの問題ではない。
- **Trade-offs**: tar.gz は取り込んだ画像の合計の数倍になりうり、ダウンロードの期限まで保存先に残る。

### Decision: 1 枚が残りの合計に収まらなければ、合計の上限に達したとみなす
- **Context**: 要件 5.5「合計の大きさが上限に達した」の読み方。
- **Selected Approach**: 1 枚を受け取る途中で残りの合計を超えたら、その画像を落とし、そのジョブでは以降の外部画像を取得しない。
  上限に達した警告はジョブごとに 1 回だけ出す。
- **Rationale**: 残りに収まる小さな画像を探し続けると、上限の判定と警告がジョブの最後まで続き、要件 5.5 の「以降は取得しない」と
  合わない。
- **Trade-offs**: 合計の上限より最大で 1 枚の上限ぶん（既定 10MB）手前で取得が止まることがある。

## Synthesis

- **Generalization**: 添付画像と外部画像は「HTML の画像の参照を、ジョブ配下の資産への相対パスに書き換える」同じ
  問題だが、参照の見つけ方（`/attachment/<id>` と外部 URL）、権限の確かめ方、取得元が違う。共有するのは資産の
  名前と種類の規則だけにし、取り込みの流れは別の関数にする（添付画像の挙動を変えないため。要件 6.2）。
- **Build vs Adopt**: 照合は Node 標準（RFC 6125）を採る。取得と判定は Node 標準の部品を組み合わせて作る
  （直接の依存を増やさない。軽い既製品の `request-filtering-agent` などは、確かめた IP にだけつなぐ方法と転送の
  扱いを自前の検査と二重に持つことになるので採らない）。
- **Simplification**: 取得部品を汎用の HTTP クライアントにしない。画像 1 枚を取得する関数だけにする。
  失敗した URL の記録はジョブの実行中だけ持ち、DB には残さない。

## Risks & Mitigations
- Node の `tls.checkServerIdentity` の挙動が変わる — 照合の挙動を spec のテストで固定する。
- 外向きの通信にプロキシが必須の環境では外部画像を取れない — 取得の失敗として落ち、ログに残る。管理画面の説明に書く。
- `Content-Type` を `application/octet-stream` で返す画像サーバーの画像は取り込めない — 要件 4.3 どおり。ログで理由が分かる。
- ジョブが途中で止まって再開すると、1 ジョブの合計と枚数の数え直しが始まる — 再開時に `_bulk-export-assets/` の
  外部画像のファイルの大きさと数を数えてから始める。
- 最悪の所要時間（2,000 枚 × 30 秒 ≒ 17 時間）はジョブの期限（既定 24 時間）に収まる。大量のページでの実測は
  タスクで行う。

## References
- Node.js `tls.checkServerIdentity`: https://nodejs.org/docs/latest-v24.x/api/tls.html#tlscheckserveridentityhostname-cert
- Node.js `net.BlockList`: https://nodejs.org/docs/latest-v24.x/api/net.html#class-netblocklist
- Node.js `http.request` の `lookup` オプション: https://nodejs.org/docs/latest-v24.x/api/http.html#httprequesturl-options-callback
- RFC 6125 6.4.3（ワイルドカードの照合）: https://www.rfc-editor.org/rfc/rfc6125#section-6.4.3
- IANA IPv4 / IPv6 Special-Purpose Address Registry: https://www.iana.org/assignments/iana-ipv4-special-registry/ ・ https://www.iana.org/assignments/iana-ipv6-special-registry/
