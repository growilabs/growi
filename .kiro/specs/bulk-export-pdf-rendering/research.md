# Research Log: bulk-export-pdf-rendering

## Discovery Scope

Extension（既存 bulk-export への統合）。対象は bulk-export の **サーバ側 Markdown→HTML 変換**。
発端 PR #11288。診断セッションで判明済みの事実を確定情報として再利用し、設計に必要な追加調査
（特に「ディレクティブ/アラートの描画経路」）を行った。

許可したホストの外部画像の取り込み（I8〜I13）は、添付画像の取り込みに外部画像を足す Extension だが、GROWI 本体に
外向きの取得を新しく作るため、セキュリティの部分は full discovery 相当で調べた。

## Key Investigations

### I1. 現行 bulk-export 変換パイプライン
- **Finding**: [export-pages-to-fs-async.ts](../../../apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/steps/export-pages-to-fs-async.ts) が `remark-parse → remark-gfm → remark-html` をアドホックに構築。ESM は `@cspell/dynamic-import` の `dynamicImport` で読み込む。PR #11288 は `remark-gfm` 追加＋Bootstrap 全量＋手書き表 CSS 注入。
- **Implication**: dynamicImport 方式は実証済みで再利用可能。`remark-html` ステップと CSS 注入を置換する。

### I2. ESM の読み込み方式（静的 import 不可 / dynamicImport は可）
- **Finding**: `node -r ts-node/register/transpile-only` 環境で `services/renderer/renderer.tsx` を**静的 import**すると `ERR_REQUIRE_ESM`（多数の ESM/React/SCSS を静的 import しており、ts-node が `import`→`require` 変換するため）。一方、**個別プラグインファイルを `dynamicImport` する経路は成立する**（`add-class.ts` 等のローカル .ts を相対パス `dynamicImport` で本番 cron に正常ロード済み）。
- **Implication**: Web レンダラ本体（`renderer.tsx`）は静的 import で再利用できない。サーバ側は npm ESM もローカル .ts プラグインも `dynamicImport` で個別に読む。**ローカル .ts が読めないわけではない** — 再利用可否を分けるのは「React/DOM に依存するか」。React/DOM 非依存の純粋な AST 変換（emoji, xsv-to-table, echo-directive, add-class）は再利用でき、React/DOM 必須（callout, mermaid 等）は再利用できない。

### I3. リッチなアラート/コールアウトは React コンポーネント駆動
- **Finding**:
  - GitHub アラート `> [!NOTE]` は `remark-github-admonitions-to-directives`（npm）で `:::note` ディレクティブへ変換。
  - `~/features/callout` の [callout.ts](../../../apps/app/src/features/callout/services/callout.ts) が既知コールアウト名の directive に `data.hName='callout'`、`hProperties`（type 等）を設定 → `<callout>` 要素ノード化。sanitize 許可タグに `callout` を追加。
  - 実際の見た目（色・アイコン・タイトル/本文レイアウト）は React [CalloutViewer.tsx](../../../apps/app/src/features/callout/components/CalloutViewer.tsx) が `div.callout.callout-{type}` / `.callout-indicator` / `.callout-title` / `.callout-content` ＋ `CalloutViewer.module.scss` で描画。
  - ローカル `echo-directive` は **スタイル描画ではなくディレクティブ構文をテキストでエコーするだけのフォールバック**。
- **Implication**: サーバ HTML 生成（React なし）ではコールアウトの見た目を再利用できない。忠実再現には
  React SSR が必要（ESM 化では解決しない）。**本 spec ではコールアウト描画を行わない**（非ゴール）。
  アラートは blockquote、ディレクティブは可読テキストへ劣化（Req3）。色付きコールアウトは Phase 2
  renderer-convergence（React SSR ベース）へ。

### I4. テーブルのクラス付与もローカルプラグイン
- **Finding**: Web レンダラは [add-class.ts](../../../apps/app/src/services/renderer/rehype-plugins/add-class.ts)（ローカル、`hast-util-select` 依存）で `<table>` に `table table-bordered` を付与。
- **Implication**: bulk-export は Web の `add-class` プラグインを `dynamicImport` で**再利用**して `<table>` に `table table-bordered` を付与する（I-table 参照。`.wiki table` だけでは枠線が出ない）。

### I5. CSS の出所
- **Finding**: `@growi/core-styles` は Bootstrap ベースのデザインシステム（SCSS）。Markdown 本文固有の体裁は app 側 SCSS（`styles/organisms/_wiki.scss` 等）と `CalloutViewer.module.scss` に分散。core-styles 単体にはコールアウト/`.wiki` 体裁は無い。
- **Implication**: 注入 CSS は「core-styles（Bootstrap 基盤: 表/タイポ）＋ in-scope 要素（表/コールアウト/コード/見出し/引用）の最小 `.wiki` 系ルール」をビルド時にプリコンパイルした静的 CSS とする。本文を `.wiki` でラップして適用。リポジトリの vendor-styles プリコンパイル方式（`vendor-styles-components` skill）に倣う。

### I6. Web レンダラのプラグイン構成（ドリフト基準）
- **Finding**: 共有基盤は `generateCommonOptions`（[renderer.tsx](../../../apps/app/src/services/renderer/renderer.tsx)）= remark: gfm, emoji, pukiwikiLikeLinker, growiDirective, remarkDirective, echoDirective, remarkFrontmatter, codeBlock / rehype: relativeLinks×2, raw, addClass, addInlineProperty。各 view（`client/.../renderer.tsx`）が math, xsvToTable, admonitions, callout, lsx, drawio 等を追加。
- **Implication**: bulk-export は npm かつ HTML 文字列化に意味のある部分集合＋インライン等価物を採用。drift テストは「Web 共通集合の各プラグインが、bulk-export 側で included / intentionally-excluded のいずれかに分類済み」を検査し、未分類の新規プラグイン出現で失敗させる。

### I7. directive 劣化の実測（callout 不在時の挙動）
- **目的**: callout（React）抜きで `remark-directive` + `echo-directive`（+ `remark-github-admonitions-to-directives`）を通したとき、`> [!NOTE]` / `:::note` / text/leaf ディレクティブが実際にどう描画されるかを確定する。
- **方法**: npm パッケージ（unified, remark-gfm, remark-directive, admonitions, remark-rehype, rehype-raw, rehype-stringify）＋ echo-directive 同等ロジックで実 HTML を出力（apps/app 内で実行）。
- **Finding**（sanitize 前の素の出力）:
  | 入力 | admonitions あり | admonitions なし（採用案） |
  |---|---|---|
  | `> [!NOTE]\n> 本文` | `<div><p>本文</p></div>`（**NOTE ラベル喪失・匿名 div**） | `<blockquote><p>[!NOTE] 本文</p></blockquote>`（**ラベルがテキストで残る**） |
  | `:::note\n本文\n:::`（container） | `<div><p>本文</p></div>`（ラベル喪失） | 同左 |
  | `::youtube[Video]{#id}`（leaf） | `<div id="id"><span>::youtube</span><span>[Video]</span></div>` ✅ 可読 | 同左 ✅ |
  | `:abbr[HTML]{title="…"}`（text） | `<span title="…"><span>:abbr</span><span>[HTML]</span></span>` ✅ 可読 | 同左 ✅ |
  - emoji: `:smile:`→😄, `:+1:`→👍, 未知の `:xxx:` は不変（安全）。
  - xsv: `csv-h`/`tsv-h`→ヘッダ付き `<table>`、`csv`（ヘッダ無し）は空 `<th>`（Web と同一挙動）。
  - XSS: `:foo{onclick="evil()"}` は echo が onclick 属性を付与するが、後段 sanitize が除去（実パイプラインでは onclick は残らない）。
- **Implication**:
  - **echo-directive は text/leaf にのみ効く**（callout.ts が container を担当）。`remark-directive` + `echo-directive` は text/leaf を可読テキスト化でき、属性 `{...}` の生露出も防げる → **採用**。
  - **admonitions は callout 不在では逆効果**（`> [!NOTE]` がラベルを失い匿名 div に劣化、blockquote のままより悪化）→ **不採用**。GitHub アラートは blockquote のまま残す方が劣化として良い。
  - container ディレクティブ（`:::note`）は専用処理せず、内部テキストを保持した素ブロックへ自然劣化（callout 化は Phase 2）。
  - **決定**: emoji + xsv-to-table + remark-directive + echo-directive を採用、admonitions は不採用、callout/mermaid/drawio/lsx/plantuml は Phase 2 据え置き。

### I8. ワイルドカードの照合の標準とライブラリ
- **Context**: Requirement 8.4。ユーザーは「よりメジャーで軽量なライブラリで判定できる標準」に合わせることを許した。
- **Finding**（Node 24 で実測。`subjectaltname` に `DNS:<項目>` を渡した合成の証明書オブジェクトで照合）:
  - `*.example.com` は `a.example.com` に当たり、`a.b.example.com` と `example.com` には当たらない。
  - 大文字と小文字は区別しない。末尾のドット（`example.com.`）は当たる。
  - `*.com` は当たらない（ラベルが 2 つしかないワイルドカードを Node が受け付けない）。
  - `f*.example.com`（ラベルの一部だけのワイルドカード）は当たる。
  - ワイルドカードは `xn--` で始まるラベル（国際化ドメイン名の ASCII 表記）にも当たる（`*.example.com` は
    `xn--o1qu10g.example.com` に当たる）。Node が字句どおりに比べるのは、項目の左端のラベルが `xn--` を含むとき
    （`xn--*.example.com` など）だけで、その形は部分ワイルドカードとして保存時に拒否する。
  - IP は `IP Address:<項目>` で照合でき、`0:0:0:0:0:0:0:1` と `::1` のような表記の違いを吸収する。
  - `subjectaltname` は `, ` で区切った文字列なので、複数の項目を 1 つにつなぐと、項目の中身で別の項目を差し込める。
    項目ごとに `checkServerIdentity` を呼ぶ。
  - `domainToASCII` はパス・クエリ・フラグメントの区切り文字から後ろを黙って捨て、パーセント符号を戻し、全角の文字を
    ASCII に寄せる。区切り文字の検査は NFKC で正規化した元の文字列に対して、`domainToASCII` の前に行う。正準形でない
    IP の表記（`127.1`、`0x7f.0.0.1`）は IP として返ってくるが、Node はそれをホスト名として照合しないので拒否する。
  - CSP の host-source（何段のサブドメインにも当たる）を実装した、広く使われる軽いパッケージは見つからなかった。
    glob のライブラリ（micromatch など）はドメインの標準ではない。
- **Implication**: RFC 6125（TLS 証明書と同じ）を採る（下の RFC 6125 の Decision）。部分ワイルドカードは保存時に拒否する
  （7.5）。照合の規則を管理画面の説明に書く（8.4）。証明書の API を別の目的で使うので、上の挙動をテストで固定する。

### I9. 公開アドレスの判定と接続
- **Context**: Requirement 9.1〜9.3、9.7。
- **Finding**:
  - `net.BlockList` は IPv4 の範囲で、IPv4 を埋め込んだ IPv6（`::ffff:7f00:1`）も判定する。一方、`::ffff:0:0/96` や
    `::/3` のような IPv6 の範囲を入れた BlockList は IPv4 の入力にも当たる。IPv4 と IPv6 の範囲は別の BlockList に分ける。
  - `::127.0.0.1`（IPv4 互換）や `64:ff9b::7f00:1`（NAT64）は IPv4 の範囲に当たらないので、別に拒否する範囲に入れる。
  - URL の解析で、`http://2130706433/` や `http://0x7f.1/` のホストは `127.0.0.1` に直る。10 進・16 進の表記は URL の
    解析のあとで判定すれば同じ規則で拒否できる。`URL#hostname` の IPv6 は角かっこ付き（`[::1]`）で、そのまま渡すと
    IP でない文字列として常に拒否されるので、外してから判定する。
  - `http.request` の `lookup` オプションに自前の関数を渡すと、接続のたびにその関数が呼ばれる。Node 24 では
    `autoSelectFamily` が既定で有効なので、`options.all` が真で呼ばれることがあり、その形で返す必要がある。
    IP で書かれたホストでは `lookup` が呼ばれないので、接続前に別に判定する。
  - 応答によっては要求が `close` だけで終わり、`error` も `response` も出ない（`upgrade` の受け手がないときの 101
    Switching Protocols など）。`close` も失敗として扱わないと、取得が終わらない。
  - 既存の `isCloudMetadataAddress` の一覧のうち、`fd00:ec2::254` は ULA（fc00::/7）、`100.100.100.200` は CGNAT
    （100.64.0.0/10）の範囲の中にある。プライベートを許す設定のときもこれらを拒否するには、メタデータの判定を
    プライベートの判定より先に行う必要がある。
- **Implication**: アドレスの判定は「常に拒否（メタデータ・ループバック・リンクローカルなど）→ プライベート
  （設定があるときだけ許す）→ 公開」の順で行う（下のアドレスの判定の Decision）。

### I10. プロキシの環境変数
- **Finding**: Node 24 は `--use-env-proxy` / `NODE_USE_ENV_PROXY` で、グローバルの Agent が `HTTP(S)_PROXY` を使う。
  プロキシ経由では宛先の名前をプロキシが引くので、こちらの `lookup` と IP の判定が効かない。
- **Implication**: 取得には、プロキシの設定を持たない専用の `http.Agent` / `https.Agent` を使う。外向きの通信に
  プロキシが必須の環境では外部画像を取得できない（失敗として落ちるだけ）。

### I11. 設定の読み込み
- **Finding**:
  - `ConfigLoader.parseEnvValue` は、数値を `parseInt`（誤記で `NaN`）、配列を `JSON.parse`（失敗で `null`）で読む。
    `NaN` を上限に使うと `size > NaN` が常に偽になり、上限が効かなくなる。管理画面の DB の値も、手で書き換えれば
    文字列の配列とは限らない。
  - `AbortSignal.timeout()` は 2^31−1 ms（2147483647）を超える待ち時間を 1 ms に丸める。
  - 環境変数だけで決める設定は `ENV_ONLY_GROUPS` に入れると `getConfig` が環境変数の値を返す。既存の
    `env:useOnlyEnvVars:app:isBulkExportPagesEnabled` はこの一覧に入っておらず、PUT も保存を拒否しない。
    添付ファイル検索（`attachment-search-admin.ts`）は、固定中の保存を 409 `config_locked_by_env_vars` で拒否する。
  - `configManager.updateConfigs(…, { skipPubsub: true })` は、ほかのアプリのインスタンスへ設定の更新を知らせない。
  - apps/app の i18next は `escapeValue: false`（next-i18next の既定）で動くので、`t()` の埋め込み値は HTML として
    エスケープされない。`dangerouslySetInnerHTML` で出す文言に環境変数の値を埋めるときは、その呼び出しで
    `escapeValue: true` を渡す。
- **Implication**: 下の設定の Decisions を参照。

### I12. sanitize 済み HTML での `<img>` の表記
- **Finding**: rehype-stringify は属性値を `"` で囲み、`&` を `&#x26;`、`"` を `&#x22;` にする。`<` と `>` は
  属性値の中でもそのまま残る。本文の `<` は `&#x3C;` になる。`srcset` は `src="` とは別の属性名として書き出される。
  sanitize で `<img>` の `srcset` は消え、コメント・`<style>`・`<script>` は残らない。
- **Implication**: タグを `"…"` を 1 単位として読むと、属性値の中の `>` で切れない。属性値の中に `<img` や
  ` src="` が文字どおり残りうる（`title="<img "`、`alt=" src="`）ので、`<img` だけを探さずにすべてのタグを先頭から
  順に読み、タグの中も属性値を 1 単位として読み飛ばす。値は文字参照を戻してから URL として解析する。HTML の
  パーサーを足さずに、文字列の正規表現で足りる。

### I13. 実際の一括エクスポートでの描画と負荷の実測
- **方法**: 開発モードの GROWI と pdf-converter で、ループバックではないプライベートアドレスに置いた画像サーバーを
  許可し（`BULK_EXPORT_EXTERNAL_IMAGE_ALLOW_PRIVATE_ADDRESSES` を有効）、PDF 形式の一括エクスポートを実行した。
- **Finding**:
  - 許可した 7 種類の画像が PDF に描画された。許可しない画像は、許可の一覧が空のときと画素単位で同じ見え方だった。
  - 5,000 ページ・外部画像 2,000 枚（5KB〜2MB、計 637MB）で、全体 614 秒、app の最大 RSS 671MB（許可の一覧が空の
    とき 649MB）、強制 GC 後の heapUsed は規模によらず 119〜121MB。画像を 5 倍にしても app のメモリは増えない。
  - PDF の大きさは画像を参照する回数に比例する（資産 637MB → PDF 2.0GB、tar.gz 2.08GB）。pdf-converter のメモリは
    画像の画素数に応じて増える。
- **Implication**: 1 枚 10MB と 2,000 枚の既定値は据え置く根拠がある。1 ジョブ合計 1GB と 1 枚 30 秒も据え置く
  （下の合計の上限の Decision）。

## Architecture Pattern Evaluation

- **採用**: 既存の dynamicImport ベース単一 unified パイプラインを bulk-export feature 内に閉じて構築（サーバ専用 converter モジュール）。Web レンダラのコードは import しない（CJS/ESM 制約 I2）。
- **却下**: (a) `renderer.tsx` 直接再利用 → I2 で不可。(b) react-markdown を `renderToStaticMarkup` で SSR → React コンポーネント群が client 専用依存（next/link, module.scss, 重い highlighter）で CJS 不可・高コスト。(c) pdf-converter 側でレンダリング → 契約変更大、将来フェーズ。

### 外部画像をどこで取得するか

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| GROWI 本体で取得して保存する（採用） | PDF 用の HTML を作る段階で取得し、`_bulk-export-assets/` に置いて `src` を書き換える | pdf-converter の取得の制限（4.5）を変えない。wiki ごとの設定を、その設定を持つ本体が確かめる。添付画像の取り込みの仕組み（1 枚ずつ、ディスクへ流す、中断、失敗した画像だけ落とす）に沿わせられる | 本体に外向きの取得処理が増える | 採用 |
| pdf-converter が代わりに取得する | Puppeteer の `request.respond()` でブラウザに渡す | 本体の変更が少ない | GROWI.cloud では変換サーバーを複数の wiki で共有しており、受付口の `/pdf/sync-job` に認証がない（appId も自己申告）。wiki ごとの許可の一覧を渡しても、それがその wiki の設定だと確かめられない。画像を丸ごとメモリに載せることになる | 不採用 |
| Chrome の通信を中継（プロキシ）に通す | 変換時の通信を許可の一覧で絞る中継に通す | ブラウザ側で一律に絞れる | puppeteer-cluster ではジョブごとに中継を分けられず、wiki ごとの許可の一覧を当てられない | 不採用 |
| ネットワークの設定（外向き通信の制限）だけで守る | 変換サーバーの外向き通信をネットワークで制限する | アプリの変更がない | wiki ごとに決められない。ネットワークを細かく設定できないセルフホスト環境を守れない | 不採用 |
| ページの frontmatter で許可する | ページごとに取得してよいホストを書く | 管理者の手間がない | ページを書く人が攻撃する側になりうるので、許可を決める権限を渡せない | 不採用 |
| 既存の取得部品（axios）を使う | axios の `lookup`・`beforeRedirect` で守りを組む | 依存が既にある | 転送の 1 段ずつの判定と、受け取りながらの上限をライブラリの外で組むことになる | 不採用。標準の `http.request` で足りる |

## Design Decisions (build vs adopt / synthesis)

> **Decision**: 色付きコールアウト（アラート）の装飾描画は本 spec で行わない。理由: 視覚は React
> `CalloutViewer`（JSX）駆動で HTML 文字列としての再利用元が存在せず、忠実再現には React SSR が要る
> （ESM 化では解決しない、I3）。ローカルプラグインはコピー再実装せず、再利用できるもの（add-class /
> emoji / xsv-to-table / echo-directive）は `dynamicImport` で Web と同一実装を共有する。表の枠線は
> `add-class` の `table table-bordered` 付与で解決（I-table）。

- **Adopt（dynamicImport）**: remark-gfm, emoji, remark-directive, echo-directive, remark-frontmatter, remark-math, xsv-to-table, remark-rehype, rehype-raw, rehype-slug, rehype-sanitize, rehype-katex, add-class, rehype-stringify。emoji/xsv-to-table/echo-directive/add-class はローカル .ts を相対パス `dynamicImport` で再利用、それ以外は npm。
- **No local reimplementation（再実装はしない／再利用はする）**: テーブル/見出し/引用/コード等は素の HTML を
  出力し `.wiki` 由来 CSS で装飾（I-table, I5）。emoji/xsv/echo-directive/add-class は**コピー再実装ではなく Web と
  同一実装を `dynamicImport` で再利用**する。admonitions/callout プラグインは採用しない（I7 / Phase 2）。
- **Degrade**: GitHub アラート `> [!NOTE]` → blockquote のまま（admonitions 不採用、I7）。text/leaf ディレクティブ
  → echo で可読テキスト化（属性 `{...}` 非露出）。container `:::note` → 内部テキスト保持の素ブロック。仕様上の
  グレースフル劣化（Req3, 3.1a）。
- **Defer（Phase 2 / renderer-convergence）**: 色付きコールアウト, github-admonitions（callout 前提）,
  シンタックスハイライト配色, drawio/lsx/mermaid/plantuml/attachment-refs。忠実なコールアウト等は
  React SSR ベースの収れんで扱う。

> **Decision**: ページ由来の参照の遮断は pdf-converter 側（リクエスト interception）で行い、sanitize
> 側の `iframe` / `video` 除去は補助とする。理由: `file://` で開いたページの参照は `img` の `src` や
> `style` の `url()` からも発生し、タグの除去では塞ぎきれない。取得の可否を決められるのは、実際に
> 取得する変換サーバーだけである。

> **Decision**: pdf-converter が取得を許すのは当該ジョブの HTML ディレクトリ配下と `data:` URI のみとし、
> 外部 URL は画像も含めて pdf-converter からは取得しない。管理者が許可したホストの外部画像は、GROWI 本体が
> 変換前にジョブ配下へ取り込む（下の「外部画像の取り込みの Decisions」）。理由: 共有 CSS の `url()` はすべて
> `data:`、添付画像と許可した外部画像はジョブ配下に取り込み済みで、正常系はこの 2 種で完結する。pdf-converter で
> 「画像だけ通す」は判定が増え、変換サーバーから内部アドレスへ到達する経路を残す。

> **Decision**: `iframe` / `video` を除くのは html 出力だけで、text 出力は Web の許可リストのままとする。
> 理由: text 出力はインラインコメントのアンカー文字列を Web 表示と同じ解釈で得るためのもので、HTML
> として描画されず、何も取得しない。除外タグは `sanitize-schema.ts` に出力種別ごとのデータとして宣言し、
> 許可リスト本体（`recommended-whitelist.ts`）は Web と共有したままにする。

### I-table. テーブルの枠線は add-class（Bootstrap クラス）由来
- **Finding**: [_wiki.scss](../../../apps/app/src/styles/organisms/_wiki.scss#L120) の `.wiki table` は
  **`font-size: 0.95em` のみ**で枠線を持たない。GROWI の表の枠線・ヘッダ背景・セル余白は Web レンダラの
  `add-class` が付与する **`table table-bordered`（Bootstrap クラス）由来**で、素の `<table>` には当たらない。
- **Implication**: 表は **`<table>` への `table table-bordered` クラス付与が必要**。**Web の `add-class`
  プラグインを再利用**して付与する（`add-class.ts` の実行時依存は `hast-util-select` ESM のみ＝
  `recommended-whitelist.ts` と同じ再利用パターン。ローカル再実装はしない）。add-class は `plugin-set.ts` の
  `ADOPTED_PLUGINS` に正規エントリとして宣言し（`specifier`=相対パス, `exportName`='rehypePlugin'、sanitize 後・
  stringify 前に配置）、loader が汎用的にロード・renderer が順序どおり適用する。これで生成済み Bootstrap 表 CSS
  （`.table`/`.table-bordered`）が当たる。手書き表 CSS は導入しない。表以外（引用/見出し/コード）は素要素＋
  `.wiki` CSS で装飾される。

### 外部画像の取り込みの Decisions

#### Decision: 許可したホストの外部画像は GROWI 本体が取得してジョブ配下に保存する
- **Context**: pdf-converter はジョブ配下と `data:` しか取得しない（4.5）ので、外部 URL の画像は PDF に出ない。
  社外の画像サーバーや CDN の画像を貼っている wiki では、監査・保存用の PDF から図が抜け落ちる。
- **Selected Approach**: PDF 用の HTML を作る段階で、許可したホストの `<img src>` を取得して `_bulk-export-assets/` に
  保存し、`src` をそのファイルへの相対パスに書き換える。pdf-converter は変えない。
- **Rationale**: 上の「外部画像をどこで取得するか」の比較。wiki ごとの許可の一覧を確かめられるのは、その設定を持つ
  GROWI 本体だけである。
- **Generalization**: 添付画像と外部画像は「HTML の画像の参照を、ジョブ配下の資産への相対パスに書き換える」同じ
  問題だが、参照の見つけ方（`/attachment/<id>` と外部 URL）、権限の確かめ方、取得元が違う。共有するのは資産の名前と
  種類の規則だけにし、取り込みの流れは別の関数にする（添付画像の挙動を変えないため。12.2）。
- **Simplification**: 取得部品を汎用の HTTP クライアントにしない。画像 1 枚を取得する関数だけにする。
  失敗した URL の記録はジョブの実行中だけ持ち、DB には残さない。

#### Decision: ワイルドカードは RFC 6125（Node 標準の照合）に従う
- **Context**: Requirement 8.2〜8.4。
- **Alternatives Considered**:
  1. CSP の host-source — 何段でも当たるが、広く使われる軽いライブラリがない（I8）。
  2. RFC 6125 — Node 標準の `tls.checkServerIdentity` で判定できる。
- **Selected Approach**: RFC 6125。`*.example.com` は 1 段のサブドメインにだけ当たり、`example.com` 自身には当たらない。
- **Rationale**: ユーザーの決定（「よりメジャーで軽量なライブラリで判定できる方」）。依存が増えない。
- **Trade-offs**: `a.b.example.com` を許すには `*.b.example.com` を別に書く必要がある。
- **Follow-up**: 実測した挙動（I8）を `allowed-hosts.spec.ts` で固定し、Node の更新で変わったら気づけるようにする。

#### Decision: 取得と判定は Node 標準の部品で作る
- **Selected Approach**: 照合は `tls.checkServerIdentity`、アドレスの判定は `net.BlockList`、取得は `http.request` /
  `https.request`（自前の `lookup` オプションと専用の Agent）で作り、直接の依存を増やさない。
- **Rationale**: apps/app に IP 判定のライブラリ（ipaddr.js など）は直接の依存として入っていない。軽い既製品の
  `request-filtering-agent` などは、確かめた IP にだけつなぐ方法と転送の扱いを自前の検査と二重に持つことになる。
  axios は転送の 1 段ずつの判定と、受け取りながらの上限をライブラリの外で組むことになる。

#### Decision: アドレスの判定の順序と範囲
- **Selected Approach**: 次の順で判定する（範囲の一覧は design.md AddressPolicy）。
  1. 常に拒否: クラウドのメタデータ（`isCloudMetadataAddress`）、未指定、ループバック、リンクローカル、マルチキャスト、
     ブロードキャスト、予約済み、文書用、ベンチマーク用、IPv4 を埋め込む IPv6 の形式（IPv4 互換、NAT64、6to4、
     Teredo など。IPv4 射影 `::ffff:a.b.c.d` は除き、中の IPv4 の規則で分類する）。
  2. プライベート: 10.0.0.0/8、172.16.0.0/12、192.168.0.0/16、100.64.0.0/10、fc00::/7。設定があるときだけ許す。
  3. IPv6 の 2000::/3 の外は拒否する（fc00::/7 も 2000::/3 の外なので、2. より先に判定すると 2. が効かない）。
  4. それ以外は公開として許す。
- **Rationale**: メタデータのアドレスの一部がプライベートの範囲の中にあるため（I9）、常に拒否する判定を先にする。
  IPv6 は公開の範囲（2000::/3）の外を拒否し、IPv4 を埋め込む形式（IPv4 射影を除く）は中の IPv4 を確かめずに拒否する（画像の取得で
  これらの形式を使う理由がない）。

#### Decision: 取得の部品は名前解決とアドレスの判定を引数で受け取る
- **Context**: ループバックは常に拒否するので、手元の HTTP サーバーを使うテストは、本番の判定のままでは書けない。
- **Selected Approach**: `fetchImage` は `lookup`（名前解決）と `isAllowedAddress`（アドレスの判定）を引数で受け取る。
  本番では `lookupAll`（`dns.promises.lookup`）と `createAddressPolicy()` を渡し、テストでは手元のサーバーへ向ける
  関数を渡す。
- **Rationale**: 本番の判定を緩めずに、転送・上限・中断を実際の HTTP で試せる（module-design.md の
  「Executors Take Their Work-Set as Input」）。

#### Decision: 設定の値が壊れていたら安全側に倒す
- **Selected Approach**: 設定を読む関数が、上限が安全な整数で 0 より大きくなければ（待ち時間は 2147483647 ms を
  超えても）既定値に戻し、許可の一覧が配列でなければ空として扱い、どちらも警告をログに出す。許可の一覧の各項目も
  読むときに検査し、不正な項目は捨てて警告する。内部アドレスの許可は値が `true` のときだけ有効にする。
- **Rationale**: 設定の読み込みは誤記を `NaN` や `null` にし、`NaN` の上限は効かない（I11）。

#### Decision: 環境変数での固定は添付ファイル検索と同じ形にする
- **Selected Approach**: 許可の一覧のキーを `ENV_ONLY_GROUPS` に入れる。固定中に PUT で許可の一覧を送ると
  409 `config_locked_by_env_vars` を返す。プライベートを許す設定と上限は管理画面に出さず、`ConfigSource.env` で読む
  （DB に値があっても使わない）。
- **Rationale**: 一括エクスポートの既存の有効・無効の切り替えは固定中の保存を拒否しておらず（I11）、手本にしない。
  内部アドレスを許す設定は、管理画面から外せると守りの意味がなくなる（9.8）。

#### Decision: 一括エクスポートの設定の保存は、ほかのインスタンスにも知らせる
- **Context**: `skipPubsub: true` を付けて保存すると、ほかのインスタンスは設定を読み直さない（I11）。許可の一覧から
  ホストを外しても、エクスポートのジョブを動かすインスタンスに届かないおそれがある。
- **Selected Approach**: `/app-settings/page-bulk-export-settings` の PUT では `skipPubsub: true` を付けない。
- **Trade-offs**: ほかの 2 項目（有効・無効、保存期間）の保存もほかのインスタンスへ知らせる。単一インスタンスでは
  挙動は変わらない。

#### Decision: 資産の名前と種類の規則を共有する
- **Selected Approach**: `ASSETS_DIRNAME` と `IMAGE_EXTENSIONS` を `bulk-export-assets.ts` に置き、添付画像と外部画像の
  両方がそこから読む。外部画像のファイル名は `ext-<URL の SHA-256 の先頭 32 文字>` に確かめた種類の拡張子を付けたもの。
  添付画像（24 桁の ID）とは衝突しない。
- **Rationale**: pdf-converter が `*.html` だけをページとして変換する前提に、両方の資産が同じ規則で従う。名前に URL や
  応答の見出しを使わないので、`.html` の資産やディレクトリの外を指す名前を作れない。

#### Decision: 1 ジョブの合計の上限は、取り込む画像の合計を抑える
- **Context**: Requirement 11.1・11.5。実測（I13）で、PDF と tar.gz は取り込んだ画像の合計の約 3 倍に
  なった。PDF にはページごとに、そのページが参照する画像が入るため。
- **Alternatives Considered**:
  1. 合計の上限（既定 1GB）を、取り込む画像の合計（通信量と一時ファイル）の上限とする。
  2. 既定値を下げる — PDF も間接的に小さくなるが、画像の多い wiki で取り込まれない画像が増え、参照の回数による
     膨らみは残る。
  3. PDF や tar.gz の大きさを抑える上限を別に足す — 要件と設計を広げる。
- **Selected Approach**: 1。PDF と tar.gz の大きさは抑えない。
- **Rationale**: ユーザーの決定。PDF が参照の回数に比例して大きくなるのは添付画像と共通の性質で、外部画像だけの問題ではない。
- **Trade-offs**: tar.gz は取り込んだ画像の合計の数倍になりうり、ダウンロードの期限まで保存先に残る。

#### Decision: 1 枚が残りの合計に収まらなければ、合計の上限に達したとみなす
- **Context**: Requirement 11.5「合計の大きさが上限に達した」の読み方。
- **Selected Approach**: 1 枚を受け取る途中で残りの合計を超えたら（`limit_total`）、その画像を落とし、そのジョブでは
  以降の外部画像を取得しない。上限に達した警告はジョブごとに 1 回だけ出す。
- **Rationale**: 残りに収まる小さな画像を探し続けると、上限の判定と警告がジョブの最後まで続き、11.5 の「以降は
  取得しない」と合わない。
- **Trade-offs**: 合計の上限より最大で 1 枚の上限ぶん（既定 10MB）手前で取得が止まることがある。

#### Decision: ジョブの再開では外部画像の状態を引き継がない
- **Context**: ジョブは途中で止まると、`lastExportedPagePath` の続きから再開する（5.3）。重複の除去と上限
  （Requirement 10.2・11.1・11.5）を、再開をはさんだジョブ全体で数えるか、ジョブの 1 回の実行ごとに数えるか。
- **Selected Approach**: 取り込み部品は実行ごとに空の状態から始める。`_bulk-export-assets/` に残っているファイルは
  読まず、取得済みの URL・取得を試みた枚数・保存した合計の大きさは、どれも 1 回の実行の中だけで数える。
- **Rationale**: ユーザーの決定。変更を小さく保つため。ジョブの再開はまれにしか起きない。
- **Trade-offs**: 再開したジョブは、前の実行で保存済みの画像も取得し直す（同じ名前のファイルを上書きする）。枚数と
  合計の上限は 0 から数え直すので、再開をはさんだ 1 つのジョブ全体では、取得の合計が 1 回の実行の上限を超えうる。

## Risks

- **R-css**: 注入 CSS のプリコンパイル機構（`_wiki.scss` ＋ `@growi/core-styles` ＋ KaTeX CSS の
  SCSS/CSS→単一 CSS、CJS サーバからの読み込み、Turbopack/deploy への影響）。`dependencies` 分類・
  `.next/node_modules` 検証が必要（tech.md）。
- **R-katex**: 数式を出すなら KaTeX CSS の同梱が必須（無いと崩れる）。不要なら remark-math/rehype-katex
  ごと外す選択も可（タスクで確定）。
- **R-sanitize**: sanitize の許可リストが in-scope 要素（数式コンテナ, table, 見出し id 等）を通す必要。
  エスケープ無効化は禁止（pdf-converter `--no-sandbox`）。
- **R-tls-match**: Node の `tls.checkServerIdentity` の挙動が変わる — 照合の挙動をテストで固定する（I8）。
- **R-proxy**: 外向きの通信にプロキシが必須の環境では外部画像を取れない — 取得の失敗として落ち、ログに残る。管理画面の
  説明に書く（I10）。
- **R-octet-stream**: `Content-Type` を `application/octet-stream` で返す画像サーバーの画像は取り込めない — 10.3 どおり。
  ログで理由が分かる。
- **R-duration**: 既定値での最悪の所要時間（2,000 枚 × 30 秒 ≒ 16.7 時間）は、ジョブの期限（既定 24 時間）に収まる。
  ジョブが途中で止まって再開すると、取り込み部品は画像を取得し直し、上限を 0 から数える。1 回の実行の所要時間の
  上限は変わらない（「ジョブの再開では外部画像の状態を引き継がない」Decision）。

## Boundary Decisions

- **Owns**: bulk-export サーバ側変換パイプライン・注入 CSS（`.wiki` ラップ、job ごとの共有スタイルシート）・
  drift テスト・pdf-converter の HTML 読み込み機構（相対 `<link>` 解決のための `goto(file://)` と `*.html` 走査、
  `file://` で開いたページが取得できるリソースの制限）・許可したホストの外部画像の取り込み（許可の一覧の設定と照合、
  取得時の守り、上限、`<img src>` の書き換え）・`_bulk-export-assets/` の資産の名前と種類の規則。
- **Out**: Web/クライアントレンダラの挙動変更（drift テスト用の参照を除く）、ローカルプラグインの再実装（コピー）や
  独自インライン変換、色付きコールアウト描画、ESM 化、dedup キャッシュ無効化、pdf-converter のその他内部
  （Puppeteer 起動・フォント・PDF オプション等）、添付画像の取り込みと抽出サーバー URI の検査の挙動、Web 表示での
  外部画像の扱い。
- **Revalidation triggers**: pdf-converter が読む HTML ファイル契約の変更／Web `generateCommonOptions`・
  `generateSSRViewOptions` のプラグイン集合変更（drift テストが検知）／ESM 化完了（Phase 2 着手の合図）／
  `_bulk-export-assets/` の資産の名前と種類の規則の変更／pdf-converter の `isAllowedRequest` の許可の範囲の変更／
  Markdown→HTML の出力の形（属性値の囲み方・文字参照の形）の変更／`isCloudMetadataAddress` の一覧の変更。

## References

- Node.js `tls.checkServerIdentity`: https://nodejs.org/docs/latest-v24.x/api/tls.html#tlscheckserveridentityhostname-cert
- Node.js `net.BlockList`: https://nodejs.org/docs/latest-v24.x/api/net.html#class-netblocklist
- Node.js `http.request` の `lookup` オプション: https://nodejs.org/docs/latest-v24.x/api/http.html#httprequesturl-options-callback
- RFC 6125 6.4.3（ワイルドカードの照合）: https://www.rfc-editor.org/rfc/rfc6125#section-6.4.3
- IANA IPv4 / IPv6 Special-Purpose Address Registry: https://www.iana.org/assignments/iana-ipv4-special-registry/ ・ https://www.iana.org/assignments/iana-ipv6-special-registry/
