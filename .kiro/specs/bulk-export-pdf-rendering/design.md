# Design Document: bulk-export-pdf-rendering

## Overview

**Purpose**: 一括エクスポート（bulk export）の PDF 出力（中間 HTML を介する）における **サーバ側
Markdown レンダリング** を、GROWI Web 表示に寄せてリッチ化する。
**Users**: コンプライアンス/共有目的でページ群を PDF エクスポートする利用者・管理者。
**Impact**: 現状の独自最小パイプライン（`remark-parse → remark-gfm → remark-html` ＋ Bootstrap 全量
注入）を、GROWI 実レンダラと同種の **npm 製 ESM プラグイン集合（`dynamicImport`）＋ デザインシステム
由来 CSS（`.wiki` ラップ）** に置換する。

**設計の中核方針**: 出力 HTML を `<div class="wiki">` でラップし、GROWI 本文スタイル（`.wiki` 由来 +
`@growi/core-styles`）をプリコンパイルした CSS を注入する。GROWI の本文スタイルは [_wiki.scss](../../../apps/app/src/styles/organisms/_wiki.scss#L4) で
`.wiki { blockquote {…} h1..h6 {…} }` のように **素の要素**に当たるよう書かれているため、引用・見出し等は
クラス付与なしで装飾される。例外として **表は `.wiki table` だけでは枠線が出ない**（`font-size` のみ）ため、
Web の `add-class` プラグインを再利用して `<table>` に `table table-bordered`（Bootstrap クラス）を付与し、
生成済み Bootstrap 表 CSS を当てる。インラインコードの枠線も Web の `atoms/_code.scss` を再利用して当てる。
ローカル再実装・手書き表 CSS・位置の特殊分岐は持たない。

本設計は現行 CJS サーバランタイム前提で閉じる。Web レンダラ本体（`renderer.tsx`）は ESM/React/SCSS を静的
import するため CJS サーバから import できない（research.md I2）。一方、React/DOM 非依存のローカル .ts
プラグイン（add-class, emoji, xsv-to-table, echo-directive）は相対パス `dynamicImport` で個別に再利用する。

**外部画像の取り込み**: pdf-converter はジョブの HTML ディレクトリ配下のファイルと `data:` URI しか取得しない
（4.5）。そのため、管理者が許可したホストの外部画像は GROWI 本体（apps/app）が PDF 用の HTML を作る段階で取得し、
添付画像と同じくジョブの `_bulk-export-assets/` に保存して、`<img src>` をそのファイルへの相対パスに書き換える。
pdf-converter から見れば、取り込んだ外部画像は添付画像と同じ「ジョブ配下のファイル」になる。許可の一覧を決めるのは
wiki の管理者、上限と内部アドレスの扱いを決めるのは運用者（環境変数）である。許可の一覧が空（既定）なら外部画像は
取得せず、PDF では読み込めなかった画像として表示される。

### Goals
- in-scope の Markdown 機能（GFM 表 / 数式 / 見出し ID / frontmatter / 引用・コード等の標準要素）を
  構造化 HTML として出力する。
- 素の HTML 要素に `.wiki` 由来のデザインシステム CSS を当てて装飾する（個別クラス付与なし）。
- 機能ごとの追従ではなく npm プラグイン集合を一括採用し、ローカル再実装を持たない。
- Web レンダラのプラグイン集合との乖離をテストで検知する。
- 許可したホストの外部画像を PDF に描画する（7.x、8.x、10.x）。その際、ページを書く人に GROWI 本体から
  内部ネットワークへ取得させない（9.x）。取得の時間・ディスク・通信量に上限を付け、メモリを画像の大きさや
  ページ数に比例して使わない（11.x）。許可の一覧が空の wiki と既存の機能の挙動は変えない（12.x）。

### Non-Goals
- リポジトリ全体の ESM 化（`support/esm`）。
- **装飾（色付き）コールアウト描画**。色付きコールアウトは React コンポーネント（`CalloutViewer`）駆動で
  HTML 文字列としての再利用元が存在せず、忠実再現には React SSR が要る。本 spec では行わず、将来フェーズ
  renderer-convergence に委ねる。GitHub アラートは blockquote のまま、コンテナディレクティブ（`:::note` 等）は
  内部テキストを保持したブロックへ劣化させる。
- **`remark-github-admonitions-to-directives` の採用**。callout 不在では `> [!NOTE]` を匿名
  `<div>` に変換してアラート種別ラベルを失い、blockquote のままより劣化が悪化するため不採用（research.md I7）。
- React コンポーネント / ブラウザ DOM 依存機能（シンタックスハイライト配色、drawio/lsx/mermaid/plantuml/
  attachment-refs のライブ描画、color callout）。
- ローカル .ts プラグインの再実装（コピー）や独自インライン変換。**再利用は可**（emoji /
  xsv-to-table / echo-directive / add-class は相対パス `dynamicImport` で Web と同一実装を再利用する。
  再実装ではなく単一の実装を共有する）。
- GROWI テーマ・レイアウト・画面 chrome の再現。
- 再生成 dedup キャッシュの無効化（`revisionListHash` のレンダラ版反映）。
- pdf-converter 側でのレンダリング。
- pdf-converter の取得の制限（4.5）を緩めること。
- `<img>` の `src` 以外の外部参照（`srcset`、`<picture>`、CSS の `url()`、フォント）の取り込み。
- 汎用の HTTP クライアントや、ほかの機能から使う外向きの取得の部品を作ること。
- 外部画像をジョブをまたいでキャッシュすること。

## Boundary Commitments

### This Spec Owns
- bulk-export feature 内の **サーバ側 Markdown→HTML 変換パイプライン**（組み立て・実行）。
- 出力 HTML への **CSS 供給と `.wiki` ラップ**：job ごとの共有スタイルシート書き出し（`_bulk-export.css`）と
  各ページからの相対 `<link>` 参照。
- **pdf-converter の HTML 読み込み機構**：上記の相対 `<link>` を解決するため、`setContent` ではなく
  `page.goto(file://…)` でページを読む。**これは元設計で Out of Boundary としていた
  「pdf-converter 内部」への意図的な越境**であり、ユーザー承認のうえ owns に含める。`*.html` のみを
  変換対象として走査する readdir フィルタも本 spec が owns（共有 CSS が完了判定に混入しないため）。
  `file://` で開いたページが取得できるリソースの制限（`request-policy.ts`）も、この読み込み方式に
  伴うものとして本 spec が owns。
- Web レンダラとのプラグイン集合 **ドリフト検知テスト**（AST ベース）。
- **外部画像の取り込み**（apps/app 側）: 許可の一覧（設定のキー、環境変数、管理画面の入力、保存 API の検査）と
  その照合の規則、取得時のアドレスの判定・接続先の固定・転送の扱い・待ち時間と大きさの上限、PDF 用 HTML の
  `<img src="http(s)://…">` の書き換えと `_bulk-export-assets/` への保存、1 ジョブの合計と枚数の上限。
  pdf-converter の `isAllowedRequest` の許可の範囲は広げずに実現する（12.4）。
- `_bulk-export-assets/` の資産の名前と種類の規則（`bulk-export-assets.ts`。添付画像と外部画像で共有）。

### Out of Boundary
- Web/クライアントレンダラ（`services/renderer`, `client/services/renderer`）の挙動変更。ただし
  ドリフトテストが `generateCommonOptions` **および `generateSSRViewOptions`（view レベルの選定。
  math/katex/slug/sanitize はここで追加される）** を **読み取り参照**（AST 解析）することは許可。
- インライン変換やローカルプラグインの再実装、コールアウト描画、ローカル .ts プラグイン本体、
  ESM 化、dedup キャッシュ、md 形式の出力内容。
- pdf-converter 内部のうち **HTML 読み込み機構（`goto`／readdir フィルタ／リクエスト制限）以外**（Puppeteer 起動・
  フォント・PDF オプション・PDF 出力レイアウト等）は引き続き対象外。
- 添付画像の取り込み（`embedAttachmentImages`）の挙動（資産の名前と種類の定数を共有するだけ。12.2）。
- 抽出サーバー URI の検査（`validateExtractorUri`）の挙動。`isCloudMetadataAddress` を共有するだけ。
- 一括エクスポートの既存の有効・無効の切り替えの、環境変数での固定の扱い（固定中の保存を拒否しない既存の挙動は
  変えない）。
- Web 表示での外部画像の扱い（ブラウザが直接取得する）。

### Allowed Dependencies
- `@cspell/dynamic-import` の `dynamicImport`（既存方式）。
- npm 製 ESM プラグイン群（下記 Technology Stack）。
- `@growi/core-styles` ＋ `_wiki.scss`（CSS のプリコンパイル元）。
- ドリフトテストの AST 解析に `typescript`（既存 devDependency）。
- 既存 bulk-export cron パイプラインの **インターフェースは不変**のまま、`export-pages-to-fs-async`
  の変換部を差し替え（共有 CSS 書き出しを追加）、pdf 形式では外部画像の取り込み部品を作って呼ぶ。
- 外部画像の取り込みは Node 24 の標準モジュール（`node:tls` の `checkServerIdentity`、`node:net` の `BlockList`・
  `isIP`、`node:dns`、`node:http`、`node:https`、`node:url` の `domainToASCII`、`node:crypto`、`node:stream`）、
  設定の仕組み（`configManager`、`ConfigSource`、`ENV_ONLY_GROUPS`）、管理画面のアプリ設定（`useSWRxAppSettings`、
  `apiv3Put`）、`~/server/util/cloud-metadata-address` だけを使う。新しい npm の依存は足さない。

### Revalidation Triggers
- pdf-converter が読み取る **HTML ファイル契約**（パス規約・形式・`goto(file://)` の前提）の変更。
- Web `generateCommonOptions` / `generateSSRViewOptions` の **プラグイン集合・順序**の変更
  （ドリフトテストが検知）。
- `.wiki` ラップ規約・共有 CSS 構成（woff2-only 等）・`_bulk-export.css` ファイル名規約の変更。
- リポジトリ全体の **ESM 化完了**（Phase 2「renderer-convergence」着手の合図）。
- `_bulk-export-assets/` の資産の名前・拡張子の規則（`bulk-export-assets.ts`）を変えるとき。pdf-converter が `*.html`
  だけをページとして変換する前提と、添付画像・外部画像の両方の取り込みに影響する。
- pdf-converter の `isAllowedRequest` の許可の範囲を変えるとき。取り込まなかった外部画像が描画されない前提が崩れる。
- Markdown→HTML の出力の形（属性値の囲み方・文字参照の形）を変えるとき。外部画像の `<img>` の取り出しに影響する。
- `isCloudMetadataAddress` の一覧を変えるとき。抽出サーバー URI の検査と外部画像の取り込みの両方に効く。

## Architecture

### Existing Architecture Analysis
- 変換は [export-pages-to-fs-async.ts](../../../apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/steps/export-pages-to-fs-async.ts) の
  `getPageWritable` 内で page ごとに実行され、HTML を `html/{jobId}/...` に書き出す。pdf-converter は
  その HTML を読み Puppeteer で PDF 化（契約は不変）。
- ESM は `dynamicImport` で読む（CJS 制約の既存回避策）。本設計はこの方式を踏襲・拡張。
- 維持すべき統合点: ページ走査・ストリーミング・resume（`lastExportedPagePath`）、md 形式分岐、
  エラー時のジョブ状態更新。
- `getPageWritable` はジョブごとに描画部品・待ち時間を一度だけ用意し、ページごとに `renderToHtml` →
  `embedAttachmentImages` → ファイル書き出しを行う。外部画像の取り込みは `embedAttachmentImages` と書き出しの
  間に入る。ジョブの中断は同じ関数の `AbortController` から渡る。`embedAttachmentImages` は資産を 1 枚ずつ取得して
  `pipeline` でディスクへ流し込み、失敗した画像だけを落とす。外部画像の取り込みはこの流れに沿わせる。
- 一括エクスポートの設定は `config-definition.ts` で定義し、管理画面は `PageBulkExportSettings.tsx` から
  `PUT /_api/v3/app-settings/page-bulk-export-settings` で保存する。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
  subgraph bulkExport[bulk-export server feature]
    Writable[getPageWritable export step]
    Renderer[BulkExportMarkdownRenderer]
    Loader[Esm plugin loader dynamicImport]
    Styles[BulkExportStyleProvider]
    PluginSet[plugin-set declaration]
  end
  subgraph webRenderer[services renderer read only]
    Common[generateCommonOptions + generateSSRViewOptions plugin selection]
  end
  ParityTest[Renderer parity test]

  Writable --> Renderer
  Renderer --> Loader
  Renderer --> Styles
  Loader --> PluginSet
  Renderer --> HtmlFile[HTML file]
  HtmlFile --> PdfConverter[pdf-converter Puppeteer]
  ParityTest -. reads .-> Common
  ParityTest -. reads .-> PluginSet
```

外部画像の取り込み（apps/app 側）:

```mermaid
graph TB
  subgraph AdminSide
    AdminUI[PageBulkExportSettings]
    SettingsRoute[app settings route]
  end
  subgraph JobSide
    ExportStep[export pages to fs]
    AttachEmbed[embed attachment images]
    ExtEmbed[embed external images]
    Settings[external image settings]
    Fetch[safe image fetch]
    Hosts[allowed hosts]
    Policy[address policy]
    Assets[bulk export assets rules]
  end
  Config[config manager]
  Metadata[cloud metadata address]
  External[external image server]
  AdminUI --> SettingsRoute
  SettingsRoute --> Hosts
  SettingsRoute --> Config
  ExportStep --> AttachEmbed
  ExportStep --> Settings
  ExportStep --> ExtEmbed
  Settings --> Config
  Settings --> Hosts
  ExtEmbed --> Fetch
  ExtEmbed --> Assets
  AttachEmbed --> Assets
  Fetch --> Hosts
  Fetch --> Policy
  Policy --> Metadata
  Fetch --> External
```

**Architecture Integration**
- Selected pattern: 単一の unified パイプラインを bulk-export feature 内のサーバ専用モジュールに
  カプセル化（バレル `index.ts` で `BulkExportMarkdownRenderer` のみ公開）。**ツリー変換コンポーネントは
  持たない**（素要素 + `.wiki` CSS で完結）。
- Preserved patterns: dynamicImport 方式、bulk-export cron の段階契約、本文を `.wiki` で包む Web 慣習。
- Dependency direction: `plugin-set → loader → renderer → styles → export step`。左向きのみ import 可。
- 外部画像の取り込みの key decisions（理由は research.md の外部画像の Decisions）:
  - GROWI 本体が取得してジョブ配下に保存し、pdf-converter は変えない。
  - 照合（`allowed-hosts`）とアドレスの判定（`address-policy`）は純粋な関数にし、管理画面の保存 API とジョブの
    両方が同じ関数を使う。
  - `safe-image-fetch` は名前解決とアドレスの判定を引数で受け取る（本番の判定を緩めずにテストできる）。
  - 外部画像の取り込みは添付画像の取り込みとは別の関数にし、資産の名前と種類の規則だけを共有する。
- 外部画像の取り込みの dependency direction: `allowed-hosts` / `address-policy`（純粋な関数）→ `safe-image-fetch`、
  `allowed-hosts` → `external-image-settings`、`safe-image-fetch` と `external-image-settings` の型 →
  `embed-external-images` → `export-pages-to-fs-async`。逆向きの import をしない。`external-image/` の外からは
  バレル `index.ts` だけを読む。

### Technology Stack

| Layer | Choice (既存 dep) | Role | Notes |
|-------|-------------------|------|-------|
| Backend / Services | unified | パイプライン基盤 | `dynamicImport` 経由 |
| Backend / Services | remark-parse, remark-gfm, remark-frontmatter, remark-math | remark 層（表・打消・タスク・frontmatter・数式入力） | すべて npm ESM |
| Backend / Services | emoji（ローカル）, xsv-to-table（ローカル） | 絵文字グリフ化 / CSV・TSV→表 | 相対パス `dynamicImport`・React/DOM 非依存。Web `generateCommonOptions`/SSR と同一実装を再利用 |
| Backend / Services | remark-directive（npm）, echo-directive（ローカル） | ディレクティブ解析＋text/leaf を可読テキストへ劣化 | echo は container を扱わない（callout の領分）。container は内部テキスト保持の素ブロックに劣化 |
| Backend / Services | remark-rehype（allowDangerousHtml）, rehype-raw | mdast→hast、生 HTML 取り込み | raw は必ず後段で sanitize |
| Backend / Services | rehype-slug, rehype-sanitize, rehype-katex, rehype-stringify | 見出し ID・安全性・数式描画・HTML 文字列化 | sanitize 必須 |
| Data / Storage | 静的 HTML ファイル（`/tmp/page-bulk-export/html/...`） | pdf-converter への受け渡し | 契約不変 |
| Infrastructure / Runtime | ts-node/CJS Express（bulk-export cron） | 実行環境 | ESM 静的 import 不可 |
| Styling | `@growi/core-styles` + `_wiki.scss`（ビルド時プリコンパイル CSS）+ KaTeX CSS | 出力スタイル | **サーバ実行時に `fs` で読める CSS を生成する新規ビルドステップ**。既存 vendor-styles はブラウザ `document.head` 注入用（出力は `*.prebuilt.ts`）で出力形態が異なるため、思想のみ参考 |
| Backend / External images | Node.js 24 の標準モジュールのみ | 照合、アドレス判定、HTTP(S) 取得、資産名のハッシュ | 新しい依存なし |
| Backend / Config | 既存の `configManager` | 許可の一覧・上限・内部アドレスの設定 | 上限と内部アドレスの設定は `ConfigSource.env` で読む |
| Frontend | 既存の管理画面（React、`next-i18next`） | 許可の一覧の入力欄 | 5 言語の文言 |

> **採用（ADOPTED_PLUGINS, パイプライン順）**: remark-gfm, emoji, remark-directive, echo-directive,
> remark-frontmatter, remark-math, xsv-to-table, remark-rehype, rehype-raw, rehype-slug,
> rehype-sanitize, rehype-katex, add-class, rehype-stringify。
>
> **意図的除外（理由は 2 区分。research.md I2/I7 参照）**:
> - *callout 不在では劣化が悪化*: `github-admonitions`（`> [!NOTE]` → 匿名 div、ラベル喪失）。
> - *React/DOM 駆動で AST 変換では再現不可（Phase 2）*: `callout`（色付き表示）, drawio/lsx/mermaid/
>   plantuml/attachment-refs, シンタックスハイライト配色。
> - *本 spec で必要としない / 別途検討*: `pukiwiki-like-linker`, `growi-directive`（parser 単独では無意味）,
>   `codeblock` / `add-inline-code`（視覚効果小）, `relative-links`（per-page の pagePath 注入が必要）,
>   `remark-breaks`（per-instance 設定 `isEnabledLinebreaks` 依存）。
>
> ※ いずれも「読み込めないから除外」ではない。純粋な AST 変換プラグインは add-class と同じ
> 相対パス `dynamicImport` でロード可能。除外理由は上記のとおり「劣化が悪化」「React/DOM 必須」「本 spec で不要」。

## File Structure Plan

### Directory Structure
```
apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/markdown/
├── index.ts                          # バレル: createBulkExportMarkdownRenderer のみ公開
├── bulk-export-markdown-renderer.ts  # pipeline 組み立て(dynamicImport)＋renderToHtml＋モジュールキャッシュ
├── styles/
│   ├── index.ts                      # BulkExportStyleProvider: getCss() / wrap()
│   └── bulk-export-styles.ts         # プリコンパイル CSS の読み込み＋本文 .wiki ラップ
└── bulk-export-markdown-renderer.spec.ts   # 変換の振る舞いテスト(契約)
apps/app/src/server/service/markdown-pipeline/
├── plugin-set.ts                     # 採用プラグインの宣言(名前/順序/オプション) ＝ drift テスト基準
├── sanitize-schema.ts                # 出力種別ごとの sanitize スキーマ(Web 許可リスト − 除外タグ)
└── renderer-parity.spec.ts           # generateCommonOptions との集合ドリフト検知
apps/app/src/features/page-bulk-export/server/service/
├── external-image/
│   ├── index.ts                      # バレル: 外から使う関数と型だけを出す
│   ├── allowed-hosts.ts              # 項目の解析・正規化した表記・照合（RFC 6125、tls.checkServerIdentity）
│   ├── address-policy.ts             # アドレスの分類と、設定に応じた許可の判定
│   ├── safe-image-fetch.ts           # 画像 1 枚の取得（接続先の固定、転送、専用 Agent）
│   └── external-image-settings.ts    # 設定の読み込み（壊れた値は安全側へ）
└── page-bulk-export-job-cron/steps/
    ├── bulk-export-assets.ts         # 資産のディレクトリ名・画像の種類と拡張子・外部画像の名前の規則
    └── embed-external-images.ts      # <img src> の取り出し、ジョブ内の状態と上限、保存、書き換え
apps/app/src/server/util/
└── cloud-metadata-address.ts         # isCloudMetadataAddress（抽出サーバー URI の検査と共有）
```
`external-image/` と `steps/` の新しいファイルにはテスト（`*.spec.ts`）を隣に置く。

プリコンパイル CSS 生成物（例 `styles/bulk-export.generated.css`）はビルド成果物。生成機構
（`@growi/core-styles` ＋ `_wiki.scss` ＋ KaTeX CSS の SCSS/CSS→単一 CSS）はタスクで定義。

### Modified Files
- `…/steps/export-pages-to-fs-async.ts` — `convertMdToHtml` / `wrapHtmlWithBulkExportStyles` /
  `getBootstrapCssForBulkExport` / `bulkExportAdditionalCss` と `getPageWritable` 内の独自 unified
  構築を削除し、`markdown/` の `BulkExportMarkdownRenderer` を呼ぶ薄いアダプタに置換。md 形式分岐・
  resume・エラー処理は維持。`getPageWritable` を async 化し、pdf 形式では job 開始時に共有
  `_bulk-export.css` を 1 回書き出す。各ページは相対 `cssHref`（`toCssHref`）を算出して `renderToHtml` に渡す。
  pdf 形式では外部画像の取り込み部品を作って呼ぶ（Components の export-pages-to-fs-async（外部画像の部分））。
- `…/steps/embed-images.ts` — `ASSETS_DIRNAME` と `IMAGE_EXTENSIONS` を `bulk-export-assets.ts` から読む。挙動は
  変えない（12.2）。
- `apps/app/src/features/search-attachments/server/services/validate-extractor-uri.ts` — `isCloudMetadataAddress` を
  `~/server/util/cloud-metadata-address` から import し、同じ名前で再び export する。検査の挙動は変えない。
- `apps/app/src/server/service/config-manager/config-definition.ts` — 外部画像の設定キー 7 つ（Data Models 参照）と、
  `ENV_ONLY_GROUPS` に許可の一覧のグループ。
- `apps/app/src/server/routes/apiv3/app-settings/index.ts` — GET に許可の一覧と固定の有無、PUT
  `/page-bulk-export-settings` に `externalImageAllowedHosts` の検査・固定中の拒否・保存（AppSettingsRoute 参照）。
- `apps/app/src/interfaces/res/admin/app-settings.ts` — GET の応答の型に 2 項目。
- `apps/app/src/client/components/Admin/App/PageBulkExportSettings.tsx` — 許可の一覧の入力欄と説明。
- `apps/app/public/static/locales/{en_US,ja_JP,fr_FR,ko_KR,zh_CN}/admin.json` — 入力欄の見出しと説明の文言（7.7）。
- `apps/pdf-converter/src/service/pdf-convert.ts`（越境）— cluster task を `setContent` から
  `page.goto(pathToFileURL(htmlFilePath), { waitUntil: 'load' })` に変更（相対 `<link>` を解決）。
  job dir の readdir を `*.html` のみに絞る（共有 CSS を変換対象・完了判定から除外）。`PageInfo` から
  未使用の `htmlString` 読み取りを削除。ページが出すリクエストをすべて `isAllowedRequest` で判定し、
  許可外は中断する（4.5）。
- `apps/pdf-converter/src/service/request-policy.ts` — `isAllowedRequest(url, allowedRoot)`。取得を
  許可するのは `allowedRoot`（ジョブの HTML ディレクトリ）配下の `file:` URL と `data:` URI のみ。

## System Flows

```mermaid
graph LR
  MD[Markdown body] --> P[remark parse]
  P --> R[remark plugins gfm frontmatter math]
  R --> RH[remark rehype allowDangerousHtml]
  RH --> RAW[rehype raw]
  RAW --> SLUG[rehype slug]
  SLUG --> SAN[rehype sanitize with in scope allowlist]
  SAN --> KATEX[rehype katex]
  KATEX --> STR[rehype stringify]
  STR --> WRAP[wrap with wiki div and link to shared css]
  WRAP --> FILE[HTML file for pdf converter]
  CSSJOB[shared _bulk-export.css written once per job] -. linked by .-> FILE
```

> 共有 CSS（`_bulk-export.css`）は job ごとに 1 回だけ書き出し、各ページ HTML は相対 `<link>` で
> 参照する。pdf-converter は `page.goto(file://…)`（旧 `setContent`）でページを読むため相対参照が解決し、
> CSS がページ間で重複しない。`*.html` のみ変換対象として走査する。

主要決定:
- ツリー変換は最小限。原則 **素の HTML 要素**を出力し `.wiki` CSS で装飾するが、**例外として `<table>` には
  `table table-bordered` を付与**する（素の表には Bootstrap の枠線が当たらないため。Web の `add-class`
  プラグインを `plugin-set.ts` の ADOPTED エントリとして宣言・再利用し、sanitize 後・stringify 前に配置。
  ローカル再実装はしない）。
- raw HTML（ページ内 `<...>`）は rehype-raw でツリー化し **必ず sanitize を通す**（4.2）。
- sanitize は allowlist（Web `getCommonSanitizeOption` 相当 ＋ 数式コンテナ等 in-scope）で実行。
  katex は web 同様 sanitize 後（信頼済み出力）。
- text/leaf ディレクティブは remark-directive で解析し echo-directive で記法を可読テキスト化（属性
  `{...}` を生のまま露出させない、3.1a）。container ディレクティブ（`:::note` 等）は callout を持たないため
  内部テキストを保持した素ブロックへ劣化（3.1）。GitHub アラートは blockquote のまま（admonitions 不採用）。
- 絵文字ショートコードは emoji で remark-rehype 前にグリフ化（remark-directive より前に置き `:smile:` を
  ディレクティブと誤認させない、1.7）。CSV/TSV コードブロックは xsv-to-table で表化し、add-class が
  `table table-bordered` を付与する（1.8）。

### 外部画像の取得

`renderToHtml` と `embedAttachmentImages` のあと、書き出しの前に、ページの HTML の外部画像を 1 枚ずつ取り込む。

```mermaid
sequenceDiagram
  participant Step as export pages to fs
  participant Emb as external image embedder
  participant F as safe image fetch
  participant DNS as lookup
  participant Srv as image server
  Step->>Emb: 1 ページの HTML を渡す
  Emb->>Emb: img src を取り出し、許可の一覧・スキーム・ジョブの上限を確かめる
  Emb->>F: fetchImage で 1 枚を取得
  F->>DNS: 全アドレスを引く
  DNS-->>F: アドレスの一覧
  F->>F: すべてのアドレスが判定を通ることを確かめる
  F->>Srv: 確かめたアドレスにだけ接続
  Srv-->>F: 転送または画像
  F->>F: 転送なら許可の一覧とアドレスを確かめ直す（回数の上限まで）
  F-->>Emb: 種類と本文のストリーム
  Emb->>Emb: 種類を確かめ、上限まで数えながら part ファイルへ書き、名前を変える
  Emb-->>Step: src を書き換えた HTML
```

- 取得の途中で失敗・上限超過・種類の不一致があれば、その画像は取り込まずに `src` を書き換えない。pdf-converter が
  取得を拒否するので、PDF では読み込めなかった画像として表示される（10.4、10.5）。
- ジョブの中断（`signal` の中断）だけは、取り込みを止めて例外を投げ直す（10.7）。

## Requirements Traceability

| Requirement | Summary | Components | Flows |
|-------------|---------|------------|-------|
| 1.1 | GFM 表を構造化描画 | Renderer(gfm) + StyleProvider(.wiki table) | pipeline |
| 1.2 | GitHub アラートを blockquote 描画 | Renderer(標準 blockquote) + StyleProvider(.wiki blockquote) | pipeline |
| 1.3 | 数式描画 | Renderer(remark-math + rehype-katex) + StyleProvider(KaTeX CSS) | pipeline |
| 1.4 | 見出しに id 付与 | Renderer(rehype-slug) | pipeline |
| 1.5 | frontmatter を本文に出さない | Renderer(remark-frontmatter) | pipeline |
| 1.6 | Web と構造整合 | plugin-set + RendererParityGuard | — |
| 1.7 | 絵文字ショートコード→グリフ | Renderer(emoji) | pipeline |
| 1.8 | CSV/TSV→表 | Renderer(xsv-to-table) + add-class(table-bordered) | pipeline |
| 2.1 | 要素に視認可能なスタイル | BulkExportStyleProvider(.wiki ラップ) | wrap |
| 2.2 | デザインシステム由来スタイル | BulkExportStyleProvider(core-styles + .wiki) | wrap |
| 2.3 | テーマ/chrome 非再現 | BulkExportStyleProvider(本文 CSS のみ) | wrap |
| 3.1 | 未対応記法のグレースフル劣化（container/フェンスは内部テキスト保持） | Renderer(専用処理なし) + sanitize | pipeline |
| 3.1a | text/leaf ディレクティブを可読テキスト化（`{...}` 非露出） | Renderer(remark-directive + echo-directive) + sanitize | pipeline |
| 3.2 | 変換エラー時のジョブ状態更新 | export-pages-to-fs-async(統合) | — |
| 4.1 | サニタイズ | Renderer(rehype-sanitize) | pipeline |
| 4.2 | エスケープ無効化禁止 | Renderer(sanitize 必須・raw 後段) | pipeline |
| 4.3 | 危険な埋め込み除去 | Renderer(sanitize allowlist) | pipeline |
| 4.4 | `iframe` / `video` を PDF 用 HTML から除去 | sanitize-schema(html 出力の除外タグ) | pipeline |
| 4.5 | ジョブ配下と `data:` 以外を取得しない | pdf-converter(request-policy + リクエスト interception) | — |
| 5.1 | 静的 HTML ファイル出力 | export-pages-to-fs-async(統合) | — |
| 5.2 | md 形式は不変 | export-pages-to-fs-async(分岐) | — |
| 5.3 | 走査/stream/resume 維持 | export-pages-to-fs-async(統合) | — |
| 5.4 | ESM 化非前提で動作 | EsmPluginLoader(dynamicImport) | — |
| 6.1 | プラグイン集合を Web と整合 | plugin-set | — |
| 6.2 | 乖離をテストで検知 | RendererParityGuard | — |
| 7.1 | 管理画面で表示・編集・保存 | PageBulkExportSettings + AppSettingsRoute(PUT `/page-bulk-export-settings`) | — |
| 7.2 | 環境変数でも設定 | config-definition(`BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS`) | — |
| 7.3 | 固定中は編集不可・値を表示 | config-definition(`ENV_ONLY_GROUPS`) + AppSettingsRoute(409) + PageBulkExportSettings | — |
| 7.4 | ホスト名・ワイルドカード・IP を受け付ける | AllowedHosts(`parseAllowedHostEntry`) | — |
| 7.5 | 不正な項目は保存せず示す | AllowedHosts + AppSettingsRoute(400 と項目の一覧) + PageBulkExportSettings(トースト) | — |
| 7.6 | 既定値は空 | config-definition | — |
| 7.7 | 5 言語の文言 | PageBulkExportSettings + locales | — |
| 8.1 | 完全一致・大文字小文字を区別しない | AllowedHosts(`isHostAllowed`) | — |
| 8.2 | `*.example.com` は `a.example.com` に当たる | AllowedHosts(`isHostAllowed`) | — |
| 8.3 | `example.com` 自身には当たらない | AllowedHosts(`isHostAllowed`) | — |
| 8.4 | 一つの標準（RFC 6125）に従い、説明に示す | AllowedHosts + PageBulkExportSettings(説明) | — |
| 8.5 | 国際化ドメイン名をそろえて照合 | AllowedHosts(`domainToASCII`) | — |
| 8.6 | http と https、ポートで絞らない | SafeImageFetch(`isAllowedUrl`) | 外部画像の取得 |
| 8.7 | ほかのスキームは取得しない | ExternalImageEmbedder(`findExternalImageUrls`) + SafeImageFetch | 外部画像の取得 |
| 9.1 | すべてのアドレスが公開のときだけ | AddressPolicy + SafeImageFetch | 外部画像の取得 |
| 9.2 | IP で書かれたホストにも同じ判定 | AddressPolicy + SafeImageFetch(接続前に判定) | 外部画像の取得 |
| 9.3 | 確かめたアドレスにだけ接続 | SafeImageFetch(`lookup` オプションの差し替え) | 外部画像の取得 |
| 9.4 | 転送先ごとに照合と判定をやり直す | SafeImageFetch | 外部画像の取得 |
| 9.5 | 転送の回数の上限 | SafeImageFetch(`MAX_REDIRECTS`) | 外部画像の取得 |
| 9.6 | 認証情報や秘密の値を送らない | SafeImageFetch(送る見出しの固定) | 外部画像の取得 |
| 9.7 | 環境変数でプライベートを許す | ExternalImageSettings + AddressPolicy(`allowPrivateAddresses`) | 外部画像の取得 |
| 9.8 | 管理画面から変えられない | ExternalImageSettings(`ConfigSource.env`) + AppSettingsRoute(項目を持たない) | — |
| 10.1 | 許可された画像を PDF に描画 | ExternalImageEmbedder + export-pages-to-fs-async | 外部画像の取得 |
| 10.2 | 同じ URL は 1 回だけ取得 | ExternalImageEmbedder(ジョブ内の状態) | — |
| 10.3 | 添付画像と同じ種類だけ | ExternalImageEmbedder + BulkExportAssets(`IMAGE_EXTENSIONS`) | 外部画像の取得 |
| 10.4 | 失敗した画像だけ落とす | ExternalImageEmbedder | 外部画像の取得 |
| 10.5 | 読み込めなかった画像として表示 | ExternalImageEmbedder(`src` を書き換えない) + pdf-converter(request-policy) | 外部画像の取得 |
| 10.6 | 理由とホストをログ | ExternalImageEmbedder(`SkipReason`) | — |
| 10.7 | 中断で取得を止める | ExternalImageEmbedder + SafeImageFetch(`signal`) | 外部画像の取得 |
| 10.8 | ページとして扱われない形で保存 | BulkExportAssets(`toExternalAssetFileName`) + ExternalImageEmbedder | — |
| 11.1 | 4 つの上限と既定値 | ExternalImageSettings + config-definition | — |
| 11.2 | 環境変数で変更 | config-definition + ExternalImageSettings | — |
| 11.3 | 実際に受け取った量で判定し、途中のデータを残さない | ExternalImageEmbedder(受け取りながら数える) | 外部画像の取得 |
| 11.4 | 待ち時間の上限で打ち切る | ExternalImageEmbedder(`AbortSignal.timeout`) + SafeImageFetch | 外部画像の取得 |
| 11.5 | 合計・枚数の上限で以降を取得しない | ExternalImageEmbedder(ジョブ内の状態) | — |
| 11.6 | メモリをページ数・大きさに比例して使わない | ExternalImageEmbedder(1 枚ずつ、ストリームで保存) | 外部画像の取得 |
| 12.1 | 一覧が空なら取得しない | export-pages-to-fs-async(embedder を作らない) | — |
| 12.2 | 添付画像の取り込みを変えない | embed-images + BulkExportAssets(定数の共有だけ) | — |
| 12.3 | md 形式では取得しない | export-pages-to-fs-async(pdf 形式でだけ作る) | — |
| 12.4 | pdf-converter の制限は変えない | pdf-converter(request-policy、変更なし) | — |

## Components and Interfaces

| Component | Layer | Intent | Req | Key Deps | Contracts |
|-----------|-------|--------|-----|----------|-----------|
| BulkExportMarkdownRenderer | service | Markdown→安全なスタイル付き HTML へ変換 | 1.1–1.6, 3.1, 4.x | Loader(P0), Styles(P0) | Service |
| EsmPluginLoader | service | npm ESM を dynamicImport しキャッシュ | 5.4 | @cspell/dynamic-import(P0) | Service |
| BulkExportStyleProvider | service | 注入 CSS と .wiki ラップ | 2.1–2.3 | core-styles/_wiki(P1) | Service |
| RendererParityGuard | test | Web プラグイン集合との乖離検知 | 1.6,6.1,6.2 | generateCommonOptions+generateSSRViewOptions(read,P1) | — |
| export-pages-to-fs-async (mod) | step | 変換呼び出しと既存契約維持、外部画像の取り込み部品の生成と呼び出し | 3.2,5.1–5.3,10.1,12.1,12.3 | Renderer(P0), ExternalImageSettings(P0), ExternalImageEmbedder(P0) | Batch |
| AllowedHosts | pure | 許可の一覧の項目の解析と照合 | 7.4,7.5,8.1–8.5 | node:tls(P0), node:url(P1) | Service |
| AddressPolicy | pure | アドレスの分類と許可 | 9.1,9.2,9.7 | node:net(P0), CloudMetadataAddress(P0) | Service |
| SafeImageFetch | service | 画像 1 枚の安全な取得 | 8.6,8.7,9.1–9.6,10.7,11.4 | AllowedHosts(P0), AddressPolicy(P0) | Service |
| ExternalImageSettings | service | 設定を読み、壊れた値を安全側へ | 9.7,9.8,11.1,11.2 | configManager(P0), AllowedHosts(P0) | Service |
| BulkExportAssets | step | 資産の名前と種類の規則 | 10.3,10.8,12.2 | node:crypto | Service |
| ExternalImageEmbedder | step | HTML の書き換えと資産の保存、ジョブの上限 | 8.7,10.1–10.8,11.3–11.6 | SafeImageFetch(P0), BulkExportAssets(P0) | Batch, State |
| CloudMetadataAddress | util | クラウドのメタデータのアドレスの一覧 | 9.1 | node:net | Service |
| AppSettingsRoute (mod) | route | 許可の一覧の取得・検査・保存 | 7.1,7.3,7.5,7.6,9.8 | AllowedHosts(P0), configManager(P0) | API |
| PageBulkExportSettings (mod) | admin UI | 許可の一覧の入力欄と説明 | 7.1,7.3,7.5,7.7,8.4 | useSWRxAppSettings(P0) | — |

### service / BulkExportMarkdownRenderer

| Field | Detail |
|-------|--------|
| Intent | 1 ページ分の Markdown 本文を、サニタイズ済み・`.wiki` ラップ済み HTML 文書へ変換 |
| Requirements | 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 3.1, 4.1, 4.2, 4.3 |

**Responsibilities & Constraints**
- unified パイプラインを**一度だけ**組み立て（モジュールは初回 `dynamicImport` でキャッシュ。既存
  openai 変換の module-cache 方式に倣う）、以降ページごとに再利用。
- 出力は `BulkExportStyleProvider.wrap()` で CSS 注入＋`.wiki` ラップした完全な HTML 文字列。
- ツリー変換・React/SCSS/ローカルプラグインを import しない。
- rehype-sanitize に渡す許可リストは `services/renderer/recommended-whitelist.ts`（`dynamicImport`）
  由来を**単一出所**とし、そこから html 出力の除外タグ（`iframe` / `video`）を引く（独自に書き起こさない。
  Security Considerations 参照）。

**Dependencies**
- Outbound: EsmPluginLoader — プラグイン取得 (P0)
- Outbound: BulkExportStyleProvider — CSS/ラップ (P0)

**Contracts**: Service [x]

##### Service Interface
```typescript
export interface BulkExportMarkdownRenderer {
  /** Shared CSS to write once per job; pages link to it. */
  getCss(): string;
  /**
   * Convert one page's markdown body into a sanitized HTML document that links
   * the shared stylesheet at `cssHref` and wraps the content in a `.wiki` container.
   */
  renderToHtml(markdownBody: string, cssHref: string): Promise<string>;
}

/** Factory. Modules are dynamically imported and cached on first use. */
export function createBulkExportMarkdownRenderer(
  baseDir: string,
): BulkExportMarkdownRenderer;
```
- Preconditions: `baseDir` は `dynamicImport` の解決基点（呼び出し元の `__dirname`）。`cssHref` は
  当該ページの HTML ファイルから共有スタイルシートへの相対パス（呼び出し元が算出）。
- Postconditions: 返却 HTML は sanitize 済み・共有 CSS への `<link>` 付き・`.wiki` でラップ済み。
  CSS 本体はページに**インラインされない**（job ごとに 1 ファイルのみ）。
- Invariants: sanitize は常に実行され、raw HTML が未サニタイズで出力されない（4.2）。
- パイプライン組み立ては `plugin-set.ts`（`ADOPTED_PLUGINS`）を読み込み順に `.use()` する。
  ハードコードされた `.use()` 連鎖は持たない。

### service / EsmPluginLoader

**Contracts**: Service [x]

##### Service Interface
```typescript
export interface LoadedPlugin {
  readonly name: string;                       // canonical name from the declaration
  readonly plugin: import('unified').Plugin;   // resolved export, ready for processor.use()
  readonly options?: Record<string, unknown>;  // static options declared in plugin-set.ts
}

export interface LoadedPipeline {
  readonly unified: typeof import('unified').unified;
  readonly plugins: readonly LoadedPlugin[];   // ordered exactly as the given declarations
}

// declarations are injected by the caller (renderer passes ADOPTED_PLUGINS) —
// the loader's only responsibility is loading, not knowing the app's plugin set.
export function loadPlugins(
  baseDir: string,
  declarations: readonly PluginDeclaration[],
): Promise<LoadedPipeline>;
```
- ハードコードの名前付きフィールドを廃止し、**呼び出し元が渡した宣言**を走査して `dynamicImport` した
  **順序付きリスト**を返す（loader は plugin-set を import しない＝「何をロードするか」を持たない）。各宣言は
  `specifier ?? name`（相対パスは baseDir 基準で解決、それ以外は bare npm 指定子）と `exportName ?? 'default'`
  で解決する。プラグイン追加は plugin-set.ts のみで完結。旧来の逆方向アサーションは不要になり削除。**モジュール
  キャッシュも撤廃**（build-once は renderer 側の `cachedProcessor` が担保＝loader は副作用なしの純関数）。
- Invariants: すべて `dynamicImport`（CJS から ESM を読む唯一の方法 / 5.4）。`any` 不使用。宣言された
  export が無い場合は明示エラーを投げる。

### service / BulkExportStyleProvider

**Contracts**: Service [x]

##### Service Interface
```typescript
export interface BulkExportStyleProvider {
  /** Returns the CSS to write to the shared stylesheet (.wiki body + design-system base + KaTeX). */
  getCss(): string;
  /** Wrap a fragment in a .wiki container that links the shared stylesheet at cssHref. */
  wrap(htmlFragment: string, cssHref: string): string;
}
```
- Constraints: CSS は `_wiki.scss`（`.wiki` スコープ）＋ `@growi/core-styles` ＋ KaTeX CSS を
  ビルド時にプリコンパイルした静的文字列。テーマ/レイアウト/chrome は含めない（2.3）。`wrap()` は
  `<link rel="stylesheet" href="{cssHref}">\n<div class="wiki">{fragment}</div>` を返す（CSS は**インライン
  しない**）。共有スタイルシート `_bulk-export.css` は `export-pages-to-fs-async` が job ごとに 1 回書き出し、
  各ページは自身の深さに応じた相対 `cssHref` で参照する。pdf-converter は `page.goto(file://…)` で読むため
  相対参照が解決する。
- 自己完結エントリ SCSS は、見た目を成立させるために以下を必ず出力に含める: (a) `_wiki.scss` が参照する
  `--bs-*` カスタムプロパティ群（通常 bootstrap が `:root` に吐くもの。欠落すると枠線色等が出ない）、
  (b) `@extend .link-offset-2` 等で継承される bootstrap ユーティリティ class 定義、(c) KaTeX の
  `@font-face`。KaTeX フォントは **`src` を base64 data URI で生成 CSS に同梱**する（外部 `url(fonts/...)`
  参照を残さない）。Chromium は woff2 を解せるため **woff2 のみ**インライン化し、woff/ttf の代替は
  ビルド時に破棄する（フォント payload の約 2/3 削減、生成 CSS ~1.8MB→~757KB）。共有ファイル化と併せ、
  1 ページあたりの CSS 重複が解消される。(d) インラインコードの枠線・余白・角丸: Web の
  `src/styles/atoms/_code.scss`（`code:not([class^='language-'])` ルール。主アプリも `style-app.scss` から
  取り込む単一出所）をエントリ SCSS から `@use 'styles/atoms/code'` で**再利用**する。これが無いと Bootstrap の
  code 色（赤）だけ当たり、Web のような枠線付きピル表示にならない。`@use 'styles/...'` 解決のためビルドの
  loadPaths に `src/` を追加する。
- Risk: SCSS→CSS プリコンパイル機構・フォント解決・`dependencies` 分類（tech.md、Turbopack 外部化）は
  タスクで確定。観測は「ルールの文字列存在」ではなく「実際に描画して見た目が出る」ことで担保する（タスク 7.2）。

### test / RendererParityGuard
- `plugin-set.ts` の採用集合と、Web 側 `renderer.tsx`（`generateCommonOptions` と `generateSSRViewOptions`
  を両方含む）の **import 宣言**を突き合わせ、Web 側がインポートする各プラグインが bulk-export 側で
  **included / intentionally-excluded** のいずれかに分類済みであることを検査。さらに bulk-export が採用する
  全プラグイン（unified パイプライン基盤を除く）が Web 側 import に対応づくことも検査する。未分類の新規
  プラグイン出現で失敗（6.1, 6.2）。
- 抽出は **TypeScript コンパイラ API による AST 解析**で行う（`renderer.tsx` を `createSourceFile`
  して import 宣言を列挙）。旧来の正規表現スクレイピングと手書きブロックリスト（`NON_PLUGIN_IDENTIFIERS`
  等）を撤廃。書式・コメント・複数行 import に強く、ファイル不在や空集合では loud に失敗する。プラグインが
  使われるには import が必要なので、import 集合が監視対象の権威的な母集合になる。

### pure / AllowedHosts

| Field | Detail |
|-------|--------|
| Intent | 許可の一覧の項目を解析・正規化し、URL のホストが一覧に当たるかを判定する |
| Requirements | 7.4, 7.5, 8.1, 8.2, 8.3, 8.4, 8.5 |

**Responsibilities & Constraints**
- 項目は 3 種類: ホスト名、先頭が `*.` のワイルドカード、IP アドレス。
- 解析では前後の空白を除き、ホスト名を `domainToASCII` で ASCII 表記にそろえて小文字にする（末尾のドットは除く）。
  IPv6 は WHATWG の URL の正準形にする。次を拒否する: 空、スキーム・ポート・パス・`@`・空白などの区切り文字を含むもの、
  `*` が先頭の `*.` 以外にあるもの（部分ワイルドカード）、`*.` のあとのラベルが 2 つ未満のもの（`*.com`。Node の
  照合は `*.<ラベル 1 つ>` に何も当てないので、保存できても当たらない項目を作らない）、LDH でないラベル（`_` を含む
  もの）、正準形でない IP の表記（`127.1` など）、角かっこ付きの IPv6、ゾーン ID、CIDR。
- `parseAllowedHostEntry` が返す項目は正規化済みで、`formatAllowedHostEntry` の表記をもう一度解析すると同じ項目に
  戻る。保存 API はこの表記を保存する。
- 照合は項目ごとに `tls.checkServerIdentity(hostname, { subject: {}, subjectaltname })` を呼び、戻り値が `undefined`
  なら当たり。ホスト名とワイルドカードは `DNS:<値>`、IP は `IP Address:<値>` を渡す。項目を 1 つの
  `subjectaltname` にまとめない（research.md I8）。`URL#hostname` の IPv6 の角かっこは外してから照合する。
- 照合の挙動（1 段だけ当たる、自身に当たらない、大文字小文字を区別しない、`xn--` のラベルにもワイルドカードが
  当たる、IP の表記の違いを吸収する、IPv4 を埋め込んだ IPv6 のホストは IPv4 の項目に当たらない）をテストで固定する。

**Contracts**: Service [x]

##### Service Interface
```typescript
export type AllowedHostEntry =
  | { readonly kind: 'host'; readonly host: string }
  | { readonly kind: 'wildcard'; readonly pattern: string }
  | { readonly kind: 'ip'; readonly address: string };

export type ParseAllowedHostEntryResult =
  | { readonly ok: true; readonly entry: AllowedHostEntry }
  | { readonly ok: false };

export function parseAllowedHostEntry(raw: string): ParseAllowedHostEntryResult;

/** The normalized text of an entry, as stored in the app setting. */
export function formatAllowedHostEntry(entry: AllowedHostEntry): string;

/** `hostname` is `URL#hostname` (IPv6 brackets allowed). */
export function isHostAllowed(
  hostname: string,
  entries: readonly AllowedHostEntry[],
): boolean;
```
- Preconditions: `entries` は `parseAllowedHostEntry` を通った値だけ。
- Postconditions: 空の一覧には何も当たらない。

### pure / AddressPolicy

| Field | Detail |
|-------|--------|
| Intent | IP アドレスを分類し、設定に応じて接続してよいかを返す |
| Requirements | 9.1, 9.2, 9.7 |

**Responsibilities & Constraints**
- 分類の順序（範囲は IANA の Special-Purpose Address Registry に従う）:
  1. IP でない文字列は常に拒否。
  2. クラウドのメタデータ（`isCloudMetadataAddress`）は常に拒否。`fd00:ec2::254` は fc00::/7、`100.100.100.200` は
     100.64/10 の中にあるので、プライベートの判定より先に行う。
  3. IPv4 と、IPv4 を埋め込んだ IPv6（`::ffff:a.b.c.d`）は IPv4 の規則で分類する。常に拒否: 0/8、127/8、169.254/16、
     192.0.0/24、文書用、192.88.99/24、198.18/15、マルチキャスト、240/4（ブロードキャストを含む）。プライベート:
     10/8、100.64/10、172.16/12、192.168/16。それ以外は公開。
  4. IPv6 の常に拒否: `::`、`::1`、IPv4 互換 ::/96、::ffff:0:0:0/96、NAT64 64:ff9b::/96 と 64:ff9b:1::/48、100::/64、
     2001::/23（Teredo 2001::/32 を含む）、文書用（2001:db8::/32、3fff::/20）、6to4 2002::/16、fe80::/10、ff00::/8。
     プライベート: fc00::/7。そのあと 2000::/3 の外を拒否し、残りを公開とする。2000::/3 の外の判定をプライベートの
     あとに置くのは、fc00::/7 も 2000::/3 の外にあり、先に判定すると 9.7 が効かないため。
- IPv4 と IPv6 の範囲は別の `BlockList` に入れる（research.md I9）。
- 入力は DNS が返したアドレス、または角かっこを外した `URL#hostname`。

**Contracts**: Service [x]

##### Service Interface
```typescript
export type AddressClass = 'public' | 'private' | 'forbidden';
export function classifyAddress(address: string): AddressClass;

export type AddressPolicy = (address: string) => boolean;
/** 'public' is allowed; 'private' only with allowPrivateAddresses; 'forbidden' never. */
export function createAddressPolicy(options: {
  readonly allowPrivateAddresses: boolean;
}): AddressPolicy;
```

### util / CloudMetadataAddress
- `~/server/util/cloud-metadata-address.ts` の `isCloudMetadataAddress(address)`。一覧は 169.254.0.0/16、
  `100.100.100.200`（Alibaba Cloud）、`192.0.0.192`（Oracle Cloud）、`fd00:ec2::254`（AWS IPv6）。IP でなければ `false`。
- 抽出サーバー URI の検査（`validate-extractor-uri.ts`）と AddressPolicy が共有する。

### service / SafeImageFetch

| Field | Detail |
|-------|--------|
| Intent | 許可された URL から画像 1 枚の応答を、内部へ届かない形で取得する |
| Requirements | 8.6, 8.7, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 10.7, 11.4 |

**Responsibilities & Constraints**
- URL ごとに、スキームが `http:` / `https:` で、ホストが許可の一覧に当たることを確かめる（`isAllowedUrl`）。
- ホストが IP なら、そのアドレスを `isAllowedAddress` で判定する（Node は IP のホストでは `lookup` を呼ばない）。
  ホスト名なら `lookup` で全アドレスを引き、一つでも許されなければ取得しない。
- 接続は `http.request` / `https.request` に自前の `lookup` オプションを渡し、判定済みのアドレスだけを返す
  （`options.all` が真の呼び出しにも対応する）。TLS の検証と SNI は元のホスト名のまま行う。
- プロキシの環境変数を使わないよう、プロキシの設定を持たない専用の `http.Agent` / `https.Agent`（`keepAlive: false`。
  Agent は接続をホストとポートでまとめ、要求ごとに確かめたアドレスでは分けないため）を使う。
- 転送（301・302・303・307・308）は自動で追わず、`Location` を現在の URL に対して解決し、スキーム・許可の一覧・
  アドレスを確かめ直す。転送は最大 5 回（`MAX_REDIRECTS`）。
- 送る見出しは `User-Agent: GROWI-BulkExport` と `Accept: image/*` だけ。Cookie・認証・GROWI の設定値は送らない。
  圧縮を求めない。
- 応答が 2xx 以外なら取得しない。2xx なら本文をストリームのまま返す。`contentType` は見出しの値そのまま（無ければ
  `''`）、本文を読み切るか破棄する責任は呼び出し側が持つ。`host` は最後に試した転送先のホスト名（ログ用。IPv6 は
  角かっこ付き）。
- `signal` が中断されたら接続と本文のストリームを壊し、`signal.reason` で reject する。それ以外の失敗（応答が
  `close` だけで終わる場合を含む。research.md I9）は結果の値で返す。

**Contracts**: Service [x]

##### Service Interface
```typescript
import type { Readable } from 'node:stream';

export type ResolvedAddress = { readonly address: string; readonly family: 4 | 6 };
export type LookupAll = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export type FetchImageOptions = {
  readonly allowedHosts: readonly AllowedHostEntry[];
  readonly isAllowedAddress: AddressPolicy;
  readonly lookup: LookupAll;
  /** timeout and job cancellation, combined by the caller */
  readonly signal: AbortSignal;
};

export type FetchRejectReason =
  | 'not_allowed_url'
  | 'non_public_address'
  | 'dns_failed'
  | 'too_many_redirects'
  | 'http_status'
  | 'network_error';

export type FetchImageResult =
  | { readonly ok: true; readonly contentType: string; readonly body: Readable; readonly host: string }
  | { readonly ok: false; readonly reason: FetchRejectReason; readonly host: string };

export const MAX_REDIRECTS = 5;

/** Rejects only with `signal.reason` when `signal` aborts. */
export function fetchImage(url: URL, options: FetchImageOptions): Promise<FetchImageResult>;

/** Production lookup: `dns.promises.lookup(hostname, { all: true, verbatim: true })`. */
export const lookupAll: LookupAll;
```
- バレルが出すのは `fetchImage`・`lookupAll` と型 `FetchImageResult`・`FetchRejectReason`・`LookupAll` だけ。

### service / ExternalImageSettings

| Field | Detail |
|-------|--------|
| Intent | 設定を読み、壊れた値を安全側に倒した値として返す |
| Requirements | 9.7, 9.8, 11.1, 11.2 |

**Responsibilities & Constraints**
- 許可の一覧: `configManager.getConfig('app:bulkExportExternalImageAllowedHosts')`。配列でなければ空とし、各項目を
  `parseAllowedHostEntry` に通して不正な項目（文字列でないものを含む）を捨てる。どちらも警告をログに出す。
- 内部アドレスの許可: `ConfigSource.env` で読み、値が `true` のときだけ有効（DB に値があっても使わない）。
- 4 つの上限: `ConfigSource.env` で読み、安全な整数で 0 より大きいときだけ使う。そうでなければ既定値に戻して警告を
  出す。待ち時間は 2147483647 ms 以下に限る（research.md I11）。
- 読むのはジョブの初めに 1 回。ロガーは `growi:features:page-bulk-export:external-image:settings`。

**Contracts**: Service [x]

##### Service Interface
```typescript
export type ExternalImageSettings = {
  readonly allowedHosts: readonly AllowedHostEntry[];
  readonly allowPrivateAddresses: boolean;
  readonly maxBytesPerImage: number;
  readonly maxTotalBytesPerJob: number;
  readonly maxImagesPerJob: number;
  readonly timeoutMsPerImage: number;
};

export function readExternalImageSettings(): ExternalImageSettings;
```

### step / BulkExportAssets

| Field | Detail |
|-------|--------|
| Intent | `_bulk-export-assets/` に置く資産の名前と種類の規則を一か所に置く |
| Requirements | 10.3, 10.8, 12.2 |

**Responsibilities & Constraints**
- 添付画像の取り込み（`embed-images.ts`）と外部画像の取り込みの両方が読む。
- 外部画像のファイル名は `ext-<URL の SHA-256 の先頭 32 文字>` に `IMAGE_EXTENSIONS` の拡張子を付けたもの。URL や応答の
  見出しから名前を作らないので、`.html` にならず、24 桁の ID で名付ける添付画像とも衝突しない。
- `toExternalAssetFileName` は応答の `Content-Type` をそのまま受け取り、`;` より前を取り出して前後の空白を除き小文字に
  してから判定する。`IMAGE_EXTENSIONS` にない種類では名前を返さない（添付画像とは違い、拡張子のない保存はしない。
  種類は 10.3 の 7 種類に限る）。

##### Service Interface
```typescript
export const ASSETS_DIRNAME = '_bulk-export-assets';
/** png, jpeg, gif, webp, avif, bmp, svg+xml */
export const IMAGE_EXTENSIONS: Readonly<Record<string, string>>;
/** Attachment assets are named by their 24-char id and never start with this. */
export const EXTERNAL_ASSET_PREFIX = 'ext-';
/** `ext-<hash>`: the part of an external asset's name that depends on the URL only. */
export function toExternalAssetStem(url: string): string;
/** `undefined` when `contentType` is not one of the accepted image types. */
export function toExternalAssetFileName(url: string, contentType: string): string | undefined;
```

### step / ExternalImageEmbedder

| Field | Detail |
|-------|--------|
| Intent | 1 ページの HTML の外部画像を取り込み、`src` を書き換える。ジョブ内の重複と上限を管理する |
| Requirements | 8.7, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 11.3, 11.4, 11.5, 11.6 |

**Responsibilities & Constraints**
- **取り出し**（`findExternalImageUrls`）: すべてのタグを、`"…"` を 1 単位として読んで先頭から順に取り出し
  （`/<(img\b)?(?:"[^"]*"|[^">])*>/g`）、`<img>` のものだけを扱う。タグの中も `"…"` を 1 単位として読み、属性名が
  `src` の値だけを取る。その値の文字参照（数値参照と `&amp;` `&quot;` `&lt;` `&gt;` `&apos;`）を戻してから URL として
  解析する。`http:` / `https:` 以外と解析できない値は対象外（8.7）。同じ URL は `URL#href` で 1 つにまとめる。
  この読み方の根拠は research.md I12。
- **書き換え**（`rewriteExternalImageSrcs`）: `URL#href` から資産の絶対パスへの対応にある `<img>` の `src` だけを、
  出力先からの相対パス（`toRelativeHref`）に置き換える。ほかの文字は 1 バイトも変えない。
- **1 枚の保存**（`saveExternalImage`。取得関数を引数で受け取る）: 取得の `signal` は
  `AbortSignal.any([jobSignal, AbortSignal.timeout(timeoutMsPerImage)])`（11.4、10.7）。応答の種類から
  `toExternalAssetFileName` で名前を決め、決まらなければ本文を捨てて `unsupported_type` とする（10.3）。本文は
  `<name>.part` へ受け取りながら数えて書き、1 枚の上限と残りの合計の小さいほうを超えたら打ち切って `.part` を消す
  （11.3）。書き終えたら名前を変える。超えたのが残りの合計のほうなら `limit_total`、1 枚の上限なら `too_large`。
  待ち時間切れは `timeout`。ディスクの失敗を含む、捕まえた例外は `network_error` とし、元の例外を `cause` に載せる。
- **ジョブ内の状態**（`createExternalImageEmbedder` の中に閉じ、1 回のジョブの実行の間だけ持つ。DB には残さない）:
  取得を試みた URL ごとの結果（資産のパス、または取り込めなかった）、取得を試みた枚数、保存した合計の大きさ。
  - 許可の一覧に当たらない URL は取得せず、`not_allowed` をログに出す。記録しない（記録すると表がページ数に比例して
    増える。11.6）。枚数にも数えない。
  - 同じ URL は 2 回目以降、記録した結果を使う（10.2）。失敗も記録し、取得し直さない。
  - 生成時に `_bulk-export-assets/` の `ext-*` のファイルを数え、数と大きさを状態の初期値にし、`ext-<hash>` で
    取得済みの資産として使う（ジョブの再開で上限を数え直さず、取得もし直さない）。残っていた `.part` は消す。
  - 枚数の上限は取得を試みた回数で数える（失敗も 1 回）。枚数の上限に達したか、残りの合計が 0 以下になったか、
    `limit_total` を受けたら、そのジョブでは以降を取得しない（11.5。research.md の「1 枚が残りの合計に収まらなければ」Decision）。この
    警告はジョブごとに 1 回だけ出す。保存済みの URL は上限のあとも埋め込む。
- 画像は 1 枚ずつ順に取得し、本文はメモリに溜めずにディスクへ流す（11.6）。
- 取り込めなかった画像の `src` は書き換えない（10.4、10.5）。理由と対象のホストを警告のログに残す。URL の全体と
  例外のメッセージはクエリの秘密を含みうるので残さず、`cause` は `name` と `code` だけを出す（10.6）。
- ジョブの中断のときだけ例外を投げ直し、それ以外の失敗はその画像だけを落とす（10.4、10.7）。

**Contracts**: Batch [x] / State [x]

##### Batch / Job Contract
```typescript
export type SkipReason =
  | 'not_allowed'
  | 'limit_count'
  | 'limit_total'
  | 'too_large'
  | 'timeout'
  | 'unsupported_type'
  | FetchRejectReason;

export type ExternalImageEmbedder = {
  /** Returns `htmlString` with fetched images' `src` rewritten to relative asset paths. */
  embed(htmlString: string, fileOutputPath: string): Promise<string>;
};

export function createExternalImageEmbedder(params: {
  readonly outputDir: string;
  readonly settings: ExternalImageSettings;
  readonly fetchDeps: { readonly lookup: LookupAll; readonly isAllowedAddress: AddressPolicy };
  readonly signal: AbortSignal;
}): Promise<ExternalImageEmbedder>;
```
- Trigger: PDF 形式のジョブで、ページの HTML を書き出す直前に呼ぶ。
- Idempotency: 同じ URL は同じファイル名の本体（`ext-<hash>`）になる。既にあるファイルは取得し直さない。

### step / export-pages-to-fs-async（外部画像の部分）
- pdf 形式のときだけ、ジョブの初めに `readExternalImageSettings()` を読み、`allowedHosts` が空でなければ
  `createExternalImageEmbedder` を作る（12.1、12.3）。`fetchDeps` には `lookupAll` と
  `createAddressPolicy({ allowPrivateAddresses })` を渡す。
- ページごとの順序: `renderToHtml` → `embedAttachmentImages` → `externalImageEmbedder?.embed` → 書き出し。

### route / AppSettingsRoute（変更）

**Contracts**: API [x]

##### API Contract
| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/_api/v3/app-settings` | — | 既存の項目に `bulkExportExternalImageAllowedHosts: string[]` と `useOnlyEnvVarsForBulkExportExternalImageAllowedHosts: boolean` を足す | 既存どおり |
| PUT | `/_api/v3/app-settings/page-bulk-export-settings` | 既存の項目に `externalImageAllowedHosts?: string[]`（最大 500 項目、1 項目 255 文字まで） | `responseParams` に `externalImageAllowedHosts` を足す | 400 `invalid_external_image_allowed_hosts`（解析できない項目。メッセージに項目を並べる）、400 `validation_failed`（項目数・長さ・型）、409 `config_locked_by_env_vars`（固定中に `externalImageAllowedHosts` を送った） |

**Implementation Notes**
- ミドルウェアの順序: `accessTokenParser` → `loginRequiredStrictly` → `adminRequired` → `addActivity` → 固定中の拒否 →
  検査 → `apiV3FormValidator` → 処理。固定中の拒否を `addActivity` のあと・検査の前に置くのは、拒否した試みを監査に
  残し、本文のどこも検査・保存しないため。
- 保存する値は `formatAllowedHostEntry` の正規化済みの表記（ASCII・小文字）。`externalImageAllowedHosts` を省くと、
  保存済みの一覧は変えない。
- GET と PUT の応答の一覧は、設定の値が文字列の配列でなければ `[]` を返す（ジョブと同じ扱い）。
- `updateConfigs` に `skipPubsub: true` を渡さない。ほかのインスタンスにも設定の更新を知らせ、ジョブを動かす
  インスタンスに最新の一覧を届ける（research.md の「ほかのインスタンスにも知らせる」Decision）。
- `lint:route-guard` の対象。

### admin UI / PageBulkExportSettings（変更）
- 許可の一覧を 1 行 1 項目の `textarea` で表示・編集する。保存時に行ごとに前後の空白を除き、空行を捨てて送る。
- 固定中は `textarea` を無効にし、既存の `admin:app_setting.fixed_by_env_var` の文言で環境変数名と値を示し、
  `externalImageAllowedHosts` を送らない（7.3）。環境変数の値はこの呼び出しだけ `interpolation: { escapeValue: true }`
  で HTML として無害にする（research.md I11）。
- 説明に、照合の規則（`*.example.com` は 1 段のサブドメインだけに当たり、`example.com` 自身には当たらない。
  国際化ドメイン名のサブドメインにも当たる）、一覧が空なら取り込まないこと、公開アドレスだけに取得すること、
  外向きの通信にプロキシが必須の環境では取得できないことを書く（8.4）。
- 保存に失敗したら、応答の `errors[].message` をすべて `toastError` で示す（7.5）。

## Data Models

### Logical Data Model（外部画像の設定のキー）

| Key | Env var | Type | Default | Admin UI | 読み方 |
|-----|---------|------|---------|----------|--------|
| `app:bulkExportExternalImageAllowedHosts` | `BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS`（JSON の文字列配列） | `string[]` | `[]` | 編集可 | 通常（固定中は環境変数の値） |
| `env:useOnlyEnvVars:app:bulkExportExternalImageAllowedHosts` | `BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS_USES_ONLY_ENV_VARS` | `boolean` | `false` | 表示のみ | `ENV_ONLY_GROUPS` の制御キー |
| `app:bulkExportExternalImageAllowPrivateAddresses` | `BULK_EXPORT_EXTERNAL_IMAGE_ALLOW_PRIVATE_ADDRESSES` | `boolean` | `false` | 出さない | `ConfigSource.env` |
| `app:bulkExportExternalImageMaxBytes` | `BULK_EXPORT_EXTERNAL_IMAGE_MAX_BYTES` | `number` | `10485760`（10MB） | 出さない | `ConfigSource.env` |
| `app:bulkExportExternalImageMaxTotalBytes` | `BULK_EXPORT_EXTERNAL_IMAGE_MAX_TOTAL_BYTES` | `number` | `1073741824`（1GB） | 出さない | `ConfigSource.env` |
| `app:bulkExportExternalImageMaxCount` | `BULK_EXPORT_EXTERNAL_IMAGE_MAX_COUNT` | `number` | `2000` | 出さない | `ConfigSource.env` |
| `app:bulkExportExternalImageTimeoutMs` | `BULK_EXPORT_EXTERNAL_IMAGE_TIMEOUT_MS` | `number` | `30000` | 出さない | `ConfigSource.env` |

- 許可の一覧の環境変数は、既存の設定の読み込み（配列は `JSON.parse`）に合わせて JSON の配列で書く。
  例: `["images.example.com","*.cdn.example.net"]`。

## Error Handling

### Error Strategy
- **グレースフル劣化（3.1）**: ディレクティブ等の未対応記法は専用処理せず、可読テキスト/blockquote
  として残す。`renderToHtml` は in-scope 機能の失敗で throw しない。
- **変換失敗（3.2）**: `renderToHtml` が reject した場合、`getPageWritable` の既存 `callback(err)`
  経路でジョブをエラー状態にし、無効出力を completed にしない。
- **安全性（4.x）**: sanitize 必須。raw HTML は rehype-raw→sanitize を通す。allowlist は in-scope
  要素・属性・数式コンテナを許可、スクリプト等は除去。
- **外部画像（10.4、10.7）**: ジョブの中では、外部画像の失敗はその画像だけを落とす（ページもジョブも続ける）。
  ジョブの中断だけを投げ直す。
- **許可の一覧の保存（7.3、7.5）**: 不正な項目を 400、固定中を 409 で返し、保存しない。
- **壊れた設定の値**: 安全側（一覧は空、上限は既定値、内部アドレスの許可は無効）に倒して警告をログに出す。

### Monitoring
- bulk-export 既存ロガー（`growi:features:page-bulk-export:*`）でレンダリング失敗・CSS 未取得時の
  warning を記録（PR #11288 の warn ログ方針を踏襲）。
- 取り込まなかった外部画像ごとに、`growi:features:page-bulk-export:embed-external-images` のロガーで `SkipReason` と
  ホストを警告として出す。合計・枚数の上限に達したときは、ジョブごとに 1 回だけ出す（10.6）。

## Testing Strategy

### Unit Tests
- `renderToHtml`: GFM 表 → `<table>` / `> [!NOTE]` → `<blockquote>` / `$x$` → KaTeX マークアップ /
  見出し → `id` 付与 / frontmatter → 本文非露出（1.1–1.5）。
- sanitize: `<script>` 等の危険入力が除去される（4.1, 4.3）。raw HTML が必ず sanitize を通る（4.2）。
- グレースフル劣化: `:::note` 等のディレクティブや drawio フェンスが throw せず可読出力になる（3.1）。
- 埋め込み要素: `<iframe>` / `<video>` が出力から除去される（4.4）。
- `isAllowedRequest`（pdf-converter）: ジョブ配下のファイルと `data:` は許可、ジョブ外のファイル・
  トラバーサル・ホスト付き `file:` URL・`http(s)` 等は拒否（4.5）。
- `allowed-hosts.spec.ts`: 3 種類の項目の解析と、`*.com`・`f*.example.com`・スキームやポート付き・空の拒否（7.4、7.5）。
  照合の挙動の固定: 完全一致と大文字小文字（8.1）、`a.example.com` に当たる（8.2）、`example.com` と `a.b.example.com`
  に当たらない（8.3、8.4）、国際化ドメイン名の完全一致と、`xn--` のラベルにもワイルドカードが当たること（8.5）、
  IP の表記の違いの吸収。
- `address-policy.spec.ts`: 公開・プライベート・常に拒否の分類。`fd00:ec2::254` と `100.100.100.200` がプライベートを
  許しても拒否されること（9.7）。`::ffff:127.0.0.1`、`::127.0.0.1`、`64:ff9b::7f00:1`、`2002::/16` の拒否（9.2）。
  プライベートを許す設定の有無で結果が変わるのはプライベートだけであること（9.7）。
- `external-image-settings.spec.ts`: `NaN`・0・負の上限が既定値に戻る、配列でない一覧が空になる、不正な項目が
  捨てられる、内部アドレスの許可と上限が DB の値を使わないこと（9.8、11.1、11.2）。
- `bulk-export-assets.spec.ts`: 外部画像のファイル名が、どの入力でも `.html` で終わらず、24 桁の添付 ID の名前と
  衝突しないこと（10.8）。
- `embed-external-images.spec.ts`（取得関数を差し替え）: `<img src>` だけを書き換え、`srcset` やほかの要素を
  変えないこと。文字参照を戻した URL で取得すること。同じ URL を 1 回だけ取得すること（10.2）。7 種類（SVG を含む）を
  受け付け、`text/html` や `application/octet-stream` を受け付けないこと（10.3）。失敗した画像の `src` が変わらず、
  ほかの画像は取り込まれること（10.4、10.5）。1 枚の上限を `Content-Length` によらず実際の量で判定し、`.part` が
  残らないこと（11.3）。枚数と合計の上限で以降を取得せず、警告が 1 回だけであること（11.5）。中断で例外が投げ直される
  こと（10.7）。ログに例外の `name` と `code` だけが出ること（10.6）。既存の `ext-*` のファイルが再開時の数え始めに
  入ること。
- `PageBulkExportSettings.spec.tsx`: 固定中に入力欄が無効になり、保存で一覧を送らないこと（7.3）。

### Integration Tests
- `export-pages-to-fs-async`: pdf 形式で `.wiki` ラップ＋`<style>` 入りの静的 HTML を所定パスへ出力
  （5.1, 2.1）。md 形式では HTML レンダリングを適用しない（5.2）。変換 reject 時にジョブがエラー化
  （3.2）。
- resume: `lastExportedPagePath` 以降のみ再エクスポートする既存挙動を維持（5.3）。
- `safe-image-fetch.spec.ts`（テスト内で `http.createServer` を起動し、`lookup` と `isAllowedAddress` を差し替える）:
  ホスト名の全アドレスのうち一つでも許されなければ接続しないこと（9.1）。接続先が `lookup` で確かめたアドレスで
  あること（9.3）。転送先が許可の一覧から外れる・許されないアドレスになると取得しないこと（9.4）。6 回目の転送で
  止まること（9.5）。送られた見出しに Cookie や認証が含まれないこと（9.6）。応答が遅いと `signal` の待ち時間で
  打ち切られること（11.4）。`http:` / `https:` 以外のスキームへの転送を追わないこと（8.7）。
- `export-pages-to-fs-async.integ.ts`（取得部品の名前解決とアドレスの判定を差し替え、テスト内の画像サーバーへ
  届くようにする）: 許可の一覧が空のとき・md 形式のとき、取得しないこと（12.1、12.3）。pdf 形式で許可の一覧が
  あるとき、外部画像が `_bulk-export-assets/` に置かれ、HTML の `src` が相対パスになること（10.1）。既存の添付画像の
  テストが変わらず通ること（12.2）。
- `page-bulk-export-settings.integ.ts`（app-settings のルート）: 一覧の保存と取得の往復（7.1）、正規化した表記での
  保存、不正な項目で 400 と項目の一覧（7.5）、固定中に 409 で何も保存しないこと（7.3）、既定値が空（7.6）、
  保存をほかのインスタンスへ知らせること。

### E2E / 検証
- 実 bulk export（PDF）→ 生成 PDF を描画し、表・見出し・引用・コード・数式が `.wiki` スタイルで
  描画されることを確認（dedup キャッシュは対象外のため、検証時はページ編集等でハッシュを変える）。
- 実 bulk export（PDF）で、許可したホストの外部画像が描画され、許可していないホストの画像が許可の一覧が空のときと
  同じ見え方になることを確かめる（10.1、10.5）。画像サーバーは、ループバックではないプライベートアドレスで公開し、
  `BULK_EXPORT_EXTERNAL_IMAGE_ALLOW_PRIVATE_ADDRESSES` を有効にする（ループバックは常に拒否されるため）。
- 負荷: 大量のページと外部画像のジョブで、メモリ使用量・所要時間・ディスク使用量を測る（11.6。結果は
  Performance & Scalability）。

### Parity / Drift
- `apps/app/src/server/service/markdown-pipeline/renderer-parity.spec.ts`: `generateCommonOptions` のプラグイン集合変更が未分類のまま入ると失敗
  （6.1, 6.2）。

## Security Considerations
- **XSS / 危険コンテンツ**: rehype-sanitize を必須実行。
- **ページ由来の参照は信頼しない（4.5）**: pdf-converter はページを `file://` 文書として開くため、
  ページ内の URL（`iframe` / `img` の `src`、`style` の `url()` 等）は変換サーバーのファイルシステムと
  ネットワーク上で解決される。sanitize はこれを防がない（相対パスは正当な属性値）。そのため
  pdf-converter がページのリクエストをすべて interception し、ジョブの HTML ディレクトリ配下の
  `file:` URL と `data:` URI だけを通す。共有 CSS はフォント・アイコンを `data:` で内包し、添付画像と、
  管理者が許可したホストの外部画像は、GROWI 本体が変換前にジョブ配下 `_bulk-export-assets/` に取り込むため、
  正常系の描画はこの 2 種で足りる。取り込まなかった外部画像は `src` が外部 URL のまま残り、ここで拒否されて
  描画されない。許可ルートはシンボリックリンクを解決せずに比較する（ブラウザが要求するパスも解決前の表記であり、
  ページのパスと同じ `jobHtmlDir` から作るため常に一致する）。
- **外部画像の取得の守り（9.x、10.8）**: 外部画像を取りに行くのは pdf-converter ではなく GROWI 本体であり、
  次の守りをそこに置く。
  - 許可の一覧は管理者だけが決める。ページの中（frontmatter など）からは許可を与えられない。
  - 内部へ届かない: 名前を引いたすべてのアドレスを判定し、確かめたアドレスにだけ接続する（判定のあとで名前の
    向き先を変える DNS rebinding を防ぐ）。転送は 1 段ずつ、許可の一覧とアドレスを確かめ直す。プロキシの環境変数を
    使わない専用の Agent を使う（プロキシ経由では宛先の名前をプロキシが引き、こちらの判定が効かない）。
  - 内部アドレスを許す設定は環境変数だけ: `ConfigSource.env` で読むので、管理画面や DB の値では有効にならない。
    有効にしてもループバックとクラウドのメタデータへは接続しない。
  - ページとして変換されない: 保存する名前は URL のハッシュと確かめた種類の拡張子だけで作る。`.html` にならない。
  - SVG: `<img>` として描画されるのでスクリプトは動かない。SVG の中の外部参照は pdf-converter が拒否する。
  - 秘密を送らない・残さない: 取得の要求に利用者の認証情報や設定値を含めない。ログには URL の全体と例外の
    メッセージを残さず、ホストだけを残す。
  - 管理画面に環境変数の値を表示するときは HTML として無害にする（apps/app の i18next は既定でエスケープしない）。
- **埋め込み要素の除去（4.4）**: 上記により `iframe` / `video` は参照先を取得できず空枠になるだけ
  なので、html 出力のスキーマから除く。text 出力（インラインコメントのアンカー算出用）は HTML として
  描画されないため、Web の許可リストのまま。
- **サニタイズ許可リストの単一出所（4.x, 6.1）**: 許可リストは
  **`services/renderer/recommended-whitelist.ts` の `tagNames` / `attributes` を `dynamicImport` で再利用**
  し、出力種別ごとの除外タグ（`sanitize-schema.ts`）だけを引く。`renderer.tsx` 本体（`getCommonSanitizeOption`）は
  `@growi/remark-growi-directive` 等の ESM を静的 import しており CJS から require できない（research I2）
  ため再利用元にしない。`recommended-whitelist.ts` も `hast-util-sanitize`（ESM）に依存するため、これ自体も
  `dynamicImport` 経由で読む。**許可リストを bulk-export 側で独自に書き起こさない**（Web と二重管理になり、
  安全側の変更が片方に追従しない事故を防ぐ）。
- **エスケープ無効化禁止（4.2）**: pdf-converter が `--no-sandbox` で動作するため、raw HTML を
  未サニタイズで通さない。`allowDangerousHtml` は remark-rehype/raw の中間段でのみ用い、出力前に
  必ず sanitize する。
- **ディレクティブ属性の無害化（4.3）**: echo-directive は text/leaf ディレクティブの属性
  （`:foo{...}`）を `hProperties` として `<span>`/`<div>` に転写する。ユーザーが `:foo{onclick="..."}` の
  ような危険属性を書いても、後段の rehype-sanitize（単一出所 allowlist）が許可外属性を除去する。echo-directive
  は Web レンダラと同一実装の再利用であり、サニタイズ境界も Web と同一に保たれる。

## Performance & Scalability
- 外部画像は 1 枚ずつ取得し、ストリームでディスクへ書くので、GROWI 本体のメモリは画像の大きさやページ数に比例しない。
  5,000 ページ・外部画像 2,000 枚（計 637MB）のジョブで、強制 GC 後の heapUsed は規模によらずほぼ一定だった
  （数値は research.md I13）。
- 最悪の所要時間は、枚数の上限 × 待ち時間の上限（既定で約 16.7 時間）。ジョブの期限（既定 24 時間）に収まる。
- 取り込む資産は 1 ジョブ最大 1GB（既定）。ただし PDF にはページごとにそのページが参照する画像が入るので、PDF と
  tar.gz の大きさは画像を参照する回数に比例する（実測値は research.md I13）。資産と HTML は
  ジョブの片付けで消え、tar.gz はダウンロードの期限まで残る。添付画像と共通の性質。
- pdf-converter のメモリは画像の画素数に応じて増える（添付画像と共通。1 枚の上限はファイルの大きさだけを抑える）。

## Open Questions / Risks
- **R-css**: 注入 CSS の SCSS→CSS プリコンパイル機構・`dependencies` 分類・deploy 検証（tech.md）。
  `_wiki.scss` は `@growi/core-styles` の bootstrap utilities/variables に依存し、`--bs-*`
  カスタムプロパティと `@extend` 先のユーティリティ class が無いと見た目が崩れるため、それらを出力に
  含める自己完結エントリ SCSS を用意してコンパイルする必要がある。**既存 vendor-styles はブラウザ
  `document.head` 注入用（出力は `*.prebuilt.ts`）で、サーバ `fs` 読み込み用 CSS はそのままでは得られない**
  ため、出力形態の異なる新規ビルドステップになる。観測は「ルール存在」ではなく実描画で担保する（タスク 7.2）。
- **R-katex（確定）**: 数式は Phase 1 に含める（ユーザー決定）。KaTeX CSS をプリコンパイル CSS に同梱し、
  **フォントは `@font-face` の `src` を base64 data URI でインライン化**する（外部 `url()` 参照を残さず
  自己完結。タスク 1.1, 1.2）。Chromium が解せる **woff2 のみ**を同梱し、woff/ttf 代替は破棄する
  （payload の約 2/3 削減）。共有スタイルシート化により、フォント payload は job あたり 1 回のみ存在する。
- **R-dedup-css（確定）**: CSS をページにインラインすると N ページぶん重複する。これを避けるため
  job ごとに `_bulk-export.css` を 1 ファイル書き出し、各ページは相対 `<link>` で参照する。前提として
  pdf-converter は `setContent`（document URL を持たず相対参照不可）ではなく `page.goto(file://…)` で
  ページを読む。共有 CSS が変換ループ・完了判定（`readdir` 件数）に混入しないよう、`*.html` のみを走査する。
  sanitize は維持するため、ローカル file:// 読み込みでも未サニタイズ HTML を通さない（4.2）。
  `file://` で開くことによる参照先の解決は、pdf-converter のリクエスト制限で塞ぐ（4.5）。
- **将来 (Phase 2)**: 色付きコールアウト等の忠実再現は React SSR ベースの renderer-convergence へ。
- **R-tls-match**: Node の `tls.checkServerIdentity` の挙動が将来変わる — 照合の挙動をテストで固定して気づけるようにする。
- **R-proxy**: 外向きの通信にプロキシが必須の環境では外部画像を取得できない — 取得の失敗として落ち、ログに残る。
  管理画面の説明に書く。プロキシ対応は範囲外。
- **R-octet-stream**: `application/octet-stream` で画像を返すサーバーの画像は取り込めない — 10.3 どおり。ログで理由が分かる。
