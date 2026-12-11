# Design Document: bulk-export-external-images

## Overview

一括エクスポート（PDF）で、管理者が許可したホストの外部画像を PDF に描画できるようにする。GROWI 本体（apps/app）が
PDF 用の HTML を作る段階で外部画像を取得し、添付画像と同じくジョブの `_bulk-export-assets/` に保存して `<img src>` を
そのファイルへの相対パスに書き換える。pdf-converter は変えず、ジョブ配下のファイルと `data:` URI だけを取得する
制限（`bulk-export-pdf-rendering` 要件 4.5）はそのまま残す。

**Users**: wiki の管理者（許可の一覧を決める）、一括エクスポートを使う利用者（PDF を受け取る）、運用者（上限と
内部アドレスの扱いを環境変数で決める）。

**Impact**: 許可の一覧が空（既定）なら、挙動は v8.0.14 と同じ。許可の一覧があると、PDF 形式のジョブがその
ホストへ HTTP(S) で取得しに行く。

### Goals
- 許可したホストの外部画像を PDF に描画する（1.1〜1.7、2.x、4.x）
- ページを書く人に、GROWI 本体から内部ネットワークへ取得させない（3.x）
- 取得にかかる時間・ディスク・通信量に上限を付け、メモリを画像の大きさに比例して使わない（5.x）
- 設定しない wiki と既存の機能の挙動を変えない（6.x）

### Non-Goals
- pdf-converter の取得の制限を緩めること
- `<img>` の `src` 以外の外部参照（`srcset`、`<picture>`、CSS の `url()`、フォント）の取り込み
- 汎用の HTTP クライアントや、ほかの機能から使う外向きの取得の部品を作ること
- 外部画像をジョブをまたいでキャッシュすること

## Amend target

**対象 spec**: `bulk-export-pdf-rendering`

| 対象の約束 | 変わるか | 書き戻すときの扱い |
|---|---|---|
| requirements.md 要件 4.5（pdf-converter はジョブ配下と `data:` だけを取得する） | 変わらない | 文言を変えない。本機能はこの制限に頼る |
| requirements.md Boundary Context の Adjacent expectations「外部 URL の画像は PDF に描画されない（Requirement 4.5）」 | 変わる | 「管理者が許可したホストの外部画像は、変換前にジョブ配下へ取り込まれて描画される。それ以外は描画されない」に書き換える |
| requirements.md の受け入れ基準 | 追加 | 本 spec の要件 1〜6 を、既存の番号を振り直さずに Requirement 7 以降として末尾に足す |
| design.md Security Considerations「正常系の描画はこの 2 種で足りる」の段落 | 変わる | 許可した外部画像も `_bulk-export-assets/` に取り込むこと、取得時の守り（本 spec の Security Considerations）を加える |
| design.md Modified Files / Components and Interfaces / Requirements Traceability | 変わる | 本 spec の部品と対応表を加える |
| design.md Revalidation Triggers | 4 件追加 | 本 spec の Revalidation Triggers の 4 件（資産の名前と種類の規則、`isAllowedRequest` の許可の範囲、Markdown→HTML の出力の形、`isCloudMetadataAddress` の一覧） |
| research.md の「外部 URL の画像も遮断する。外部画像が必要になった時点で、許可先を設定として足す」の Decision | 変わる | 許可したホストの外部画像は GROWI 本体が取り込む、に書き換える |
| research.md | 追加 | 本 spec の research.md の Design Decisions と Architecture Pattern Evaluation、brief.md の採らなかった案と理由を移す |

**関連する spec**: `attachment-search-indexing`

| 対象の記述 | 変わるか | 書き戻すときの扱い |
|---|---|---|
| design.md のファイル構成「`validate-extractor-uri.ts` … メタデータ宛先の判定」 | 変わる | 判定が `~/server/util/cloud-metadata-address.ts` にあり、`validate-extractor-uri.ts` はそれを使う、に直す |
| design.md Revalidation Triggers | 1 件追加 | 「`isCloudMetadataAddress` の一覧を変えるとき（一括エクスポートの外部画像の取り込みと共有）」 |

## Boundary Commitments

### This Spec Owns
- 外部画像の許可の一覧（設定のキー、環境変数、管理画面の入力、保存 API の検査）と、その照合の規則
- 外部画像を取得するときのアドレスの判定、接続先の固定、転送の扱い、待ち時間と大きさの上限
- PDF 用 HTML の `<img src="http(s)://…">` の書き換えと、`_bulk-export-assets/` への外部画像の保存
- 1 ジョブの外部画像の合計と枚数の上限
- `_bulk-export-assets/` の資産の名前と種類の規則を、添付画像と共有する小さなモジュール（移設のみ）

### Out of Boundary
- pdf-converter（apps/pdf-converter）の内部。`isAllowedRequest` は変えない
- Markdown→HTML の変換（`BulkExportMarkdownRenderer`、sanitize の許可リスト）
- 添付画像の取り込み（`embedAttachmentImages`）の挙動。定数の置き場所が変わるだけ
- 抽出サーバー URI の検査（`validateExtractorUri`）の挙動。`isCloudMetadataAddress` の置き場所が変わるだけ
- 一括エクスポートの既存の有効・無効の切り替えの、環境変数での固定の扱い（既存の不備は直さない）
- Web 表示での外部画像の扱い

### Allowed Dependencies
- Node 24 の標準モジュール: `node:tls`（`checkServerIdentity`）、`node:net`（`BlockList`、`isIP`）、`node:dns`、
  `node:http`、`node:https`、`node:url`（`domainToASCII`）、`node:crypto`、`node:stream`
- 既存の一括エクスポートのジョブ処理（`export-pages-to-fs-async.ts`、`toRelativeHref`）
- 設定の仕組み（`configManager`、`ConfigSource`、`ENV_ONLY_GROUPS`）、管理画面のアプリ設定（`useSWRxAppSettings`、`apiv3Put`）
- 新しい npm の依存は足さない
- 依存の向き: `allowed-hosts` / `address-policy`（純粋な関数）→ `safe-image-fetch`、`allowed-hosts` →
  `external-image-settings`、`safe-image-fetch` と `external-image-settings` の型 → `embed-external-images` →
  `export-pages-to-fs-async`。逆向きの import をしない

### Revalidation Triggers
- `_bulk-export-assets/` の資産の名前・拡張子の規則（`bulk-export-assets.ts`）を変えるとき。pdf-converter が `*.html`
  だけをページとして変換する前提と、添付画像の取り込みに影響する
- pdf-converter の `isAllowedRequest` の許可の範囲を変えるとき。取り込まなかった画像が描画されない前提が崩れる
- Markdown→HTML の出力の形（属性値の囲み方・文字参照の形）を変えるとき。`<img>` の取り出しに影響する
- `isCloudMetadataAddress` の一覧を変えるとき。抽出サーバー URI の検査と本機能の両方に効く

## Architecture

### Existing Architecture Analysis
- `getPageWritable`（`export-pages-to-fs-async.ts`）が、ジョブごとに描画部品・利用者・待ち時間を一度だけ用意し、
  ページごとに `renderToHtml` → `embedAttachmentImages` → ファイル書き出しを行う。ジョブの中断は同じ関数の
  `AbortController` から渡る。
- `embedAttachmentImages` は、資産を 1 枚ずつ取得し、`pipeline` でディスクへ流し込み、失敗した画像だけを落とす。
  同じ資産は `fs.existsSync` でジョブ内 1 回だけ保存する。
- 設定は `config-definition.ts` で定義し、管理画面は `PageBulkExportSettings.tsx` から
  `PUT /_api/v3/app-settings/page-bulk-export-settings` で保存する。

### Architecture Pattern & Boundary Map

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

**Key Decisions**
- 照合（`allowed-hosts`）とアドレスの判定（`address-policy`）は純粋な関数にし、管理画面の検査とジョブの両方が
  同じ関数を使う。
- `safe-image-fetch` は名前解決とアドレスの判定を引数で受け取る（本番の判定を緩めずにテストできる）。
- 外部画像の取り込みは添付画像の取り込みとは別の関数にし、資産の名前と種類の規則だけを共有する。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend / Runtime | Node.js 24（標準モジュールのみ） | 照合、アドレス判定、HTTP(S) 取得、ハッシュ | 新しい依存なし |
| Backend / Config | 既存の `configManager` | 許可の一覧・上限・内部アドレスの設定 | 上限と内部アドレスの設定は `ConfigSource.env` で読む |
| Frontend | 既存の管理画面（React、`next-i18next`） | 許可の一覧の入力欄 | 5 言語の文言 |

## File Structure Plan

### Directory Structure
```
apps/app/src/features/page-bulk-export/server/service/
├── external-image/
│   ├── index.ts                       # barrel: 外から使う関数と型だけを出す
│   ├── allowed-hosts.ts               # 項目の解析と照合（RFC 6125、tls.checkServerIdentity）
│   ├── allowed-hosts.spec.ts
│   ├── address-policy.ts              # アドレスの分類と、設定に応じた許可の判定
│   ├── address-policy.spec.ts
│   ├── safe-image-fetch.ts            # 画像 1 枚の取得（接続先の固定、転送、専用 Agent）
│   ├── safe-image-fetch.spec.ts       # 手元の HTTP サーバーをテスト内で起動して試す
│   ├── external-image-settings.ts     # 設定の読み込み（壊れた値は安全側へ）
│   └── external-image-settings.spec.ts
└── page-bulk-export-job-cron/steps/
    ├── bulk-export-assets.ts          # ASSETS_DIRNAME と IMAGE_EXTENSIONS（embed-images.ts から移設）
    ├── embed-external-images.ts       # <img src> の取り出し、ジョブ内の状態と上限、保存、書き換え
    └── embed-external-images.spec.ts

apps/app/src/server/util/
└── cloud-metadata-address.ts          # isCloudMetadataAddress（validate-extractor-uri.ts から移設）
```

### Modified Files
- `apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/steps/embed-images.ts` —
  `ASSETS_DIRNAME` と `IMAGE_EXTENSIONS` を `bulk-export-assets.ts` から import する。挙動は変えない（6.2）。
- `apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/steps/export-pages-to-fs-async.ts` —
  pdf 形式のジョブで、ジョブの初めに設定を読み、許可の一覧が空でなければ `createExternalImageEmbedder` で
  取り込み部品を作る。ページごとに `embedAttachmentImages` のあとで `embed` を呼ぶ。md 形式では作らない（6.3）。
- `apps/app/src/features/search-attachments/server/services/validate-extractor-uri.ts` — `isCloudMetadataAddress` を
  `~/server/util/cloud-metadata-address` から import し、同じ名前で再び export する。検査の挙動は変えない。
- `apps/app/src/server/service/config-manager/config-definition.ts` — 設定キー 7 つ（Data Models 参照）と、
  `ENV_ONLY_GROUPS` に許可の一覧のグループを足す。
- `apps/app/src/server/routes/apiv3/app-settings/index.ts` — GET に許可の一覧と固定の有無を足す。PUT
  `/page-bulk-export-settings` に `externalImageAllowedHosts`（省略可）の検査・固定中の拒否・保存を足し、
  `skipPubsub: true` を外す。
- `apps/app/src/interfaces/res/admin/app-settings.ts` — GET の応答の型に 2 項目を足す。
- `apps/app/src/client/components/Admin/App/PageBulkExportSettings.tsx` — 許可の一覧の入力欄と説明を足す。
- `apps/app/public/static/locales/{en_US,ja_JP,fr_FR,ko_KR,zh_CN}/admin.json` — 入力欄の見出しと説明の文言。

## System Flows

```mermaid
sequenceDiagram
  participant Step as export pages to fs
  participant Emb as external image embedder
  participant F as safe image fetch
  participant DNS as lookup
  participant Srv as image server
  Step->>Emb: embed html for one page
  Emb->>Emb: find img src and check allowlist scheme and job limits
  Emb->>F: fetchImage url
  F->>DNS: resolve all addresses
  DNS-->>F: addresses
  F->>F: every address allowed by policy
  F->>Srv: connect to vetted address only
  Srv-->>F: redirect or image
  F->>F: on redirect recheck allowlist and addresses up to limit
  F-->>Emb: content type and body stream
  Emb->>Emb: check type then stream to part file with byte limit then rename
  Emb-->>Step: html with rewritten src
```

- 取得の途中で失敗・上限超過・種類の不一致があれば、その画像は取り込まずに `src` を書き換えない（4.4、4.5）。
- ジョブの中断（`signal` の中断）だけは、取り込みを止めて例外を投げ直す（4.7）。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 管理画面で表示・編集・保存 | PageBulkExportSettings、AppSettingsRoute | PUT `/page-bulk-export-settings` | — |
| 1.2 | 環境変数でも設定 | ConfigDefinition | `BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS` | — |
| 1.3 | 固定中は編集不可・値を表示 | ConfigDefinition（ENV_ONLY_GROUPS）、AppSettingsRoute、PageBulkExportSettings | 409 `config_locked_by_env_vars` | — |
| 1.4 | ホスト名・ワイルドカード・IP を受け付ける | AllowedHosts | `parseAllowedHostEntry` | — |
| 1.5 | 不正な項目は保存せず示す | AllowedHosts、AppSettingsRoute | 400 と不正な項目の一覧 | — |
| 1.6 | 既定値は空 | ConfigDefinition | — | — |
| 1.7 | 5 言語の文言 | PageBulkExportSettings、locales | — | — |
| 2.1 | 完全一致・大文字小文字を区別しない | AllowedHosts | `isHostAllowed` | — |
| 2.2 | `*.example.com` は `a.example.com` に当たる | AllowedHosts | `isHostAllowed` | — |
| 2.3 | `example.com` 自身には当たらない | AllowedHosts | `isHostAllowed` | — |
| 2.4 | 一つの標準（RFC 6125）に従い、説明に示す | AllowedHosts、PageBulkExportSettings | `isHostAllowed` | — |
| 2.5 | 国際化ドメイン名をそろえて照合 | AllowedHosts | `parseAllowedHostEntry`、`isHostAllowed` | — |
| 2.6 | http と https、ポートで絞らない | SafeImageFetch | `isAllowedUrl` | 取得 |
| 2.7 | ほかのスキームは取得しない | ExternalImageEmbedder、SafeImageFetch | `isAllowedUrl` | 取得 |
| 3.1 | すべてのアドレスが公開のときだけ | AddressPolicy、SafeImageFetch | `createAddressPolicy`、`fetchImage` | 取得 |
| 3.2 | IP で書かれたホストにも同じ判定 | AddressPolicy、SafeImageFetch | `fetchImage` | 取得 |
| 3.3 | 確かめたアドレスにだけ接続 | SafeImageFetch | `fetchImage`（`lookup` の差し替え） | 取得 |
| 3.4 | 転送先ごとに照合と判定をやり直す | SafeImageFetch | `fetchImage` | 取得 |
| 3.5 | 転送の回数の上限 | SafeImageFetch | `MAX_REDIRECTS` | 取得 |
| 3.6 | 認証情報や秘密の値を送らない | SafeImageFetch | 送る見出しの固定 | 取得 |
| 3.7 | 環境変数でプライベートを許す | ExternalImageSettings、AddressPolicy | `allowPrivateAddresses` | 取得 |
| 3.8 | 管理画面から変えられない | ExternalImageSettings、AppSettingsRoute | `ConfigSource.env` で読む | — |
| 4.1 | 許可された画像を PDF に描画 | ExternalImageEmbedder、ExportPagesToFs | `embed` | 全体 |
| 4.2 | 同じ URL は 1 回だけ取得 | ExternalImageEmbedder | ジョブ内の状態 | — |
| 4.3 | 添付画像と同じ種類だけ | ExternalImageEmbedder、BulkExportAssets | `IMAGE_EXTENSIONS` | 保存 |
| 4.4 | 失敗した画像だけ落とす | ExternalImageEmbedder | `embed` | — |
| 4.5 | 見え方は v8.0.14 と同じ | ExternalImageEmbedder | `src` を書き換えない | — |
| 4.6 | 理由とホストをログ | ExternalImageEmbedder | `SkipReason` | — |
| 4.7 | 中断で取得を止める | ExternalImageEmbedder、SafeImageFetch | `signal` | — |
| 4.8 | ページとして扱われない形で保存 | BulkExportAssets、ExternalImageEmbedder | `toExternalAssetFileName` | 保存 |
| 5.1 | 4 つの上限と既定値 | ExternalImageSettings、ConfigDefinition | `ExternalImageSettings` | — |
| 5.2 | 環境変数で変更 | ConfigDefinition、ExternalImageSettings | — | — |
| 5.3 | 実際に受け取った量で判定し、途中のデータを残さない | ExternalImageEmbedder | 受け取りながら数える | 保存 |
| 5.4 | 待ち時間の上限で打ち切る | ExternalImageEmbedder、SafeImageFetch | `AbortSignal.timeout` | 取得 |
| 5.5 | 合計・枚数の上限で以降を取得しない | ExternalImageEmbedder | ジョブ内の状態 | — |
| 5.6 | メモリをページ数・大きさに比例して使わない | ExternalImageEmbedder | 1 枚ずつ、ストリームで保存 | 保存 |
| 6.1 | 一覧が空なら v8.0.14 と同じ | ExportPagesToFs | embedder を作らない | — |
| 6.2 | 添付画像の取り込みを変えない | EmbedImages、BulkExportAssets | 定数の移設だけ | — |
| 6.3 | md 形式では取得しない | ExportPagesToFs | pdf 形式でだけ作る | — |
| 6.4 | pdf-converter の制限は変えない | （変更なし） | — | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| AllowedHosts | server / pure | 項目の解析と照合 | 1.4, 1.5, 2.1–2.5 | node:tls (P0), node:url (P1) | Service |
| AddressPolicy | server / pure | アドレスの分類と許可 | 3.1, 3.2, 3.7 | node:net (P0), CloudMetadataAddress (P0) | Service |
| SafeImageFetch | server / service | 画像 1 枚の安全な取得 | 2.6, 2.7, 3.1–3.6, 4.7, 5.4 | AllowedHosts, AddressPolicy (P0) | Service |
| ExternalImageSettings | server / service | 設定を読み、壊れた値を安全側へ | 3.7, 3.8, 5.1, 5.2 | configManager (P0), AllowedHosts (P0) | Service |
| ExternalImageEmbedder | server / job step | HTML の書き換えと資産の保存、ジョブの上限 | 2.7, 4.1–4.8, 5.3–5.6 | SafeImageFetch (P0), BulkExportAssets (P0) | Batch, State |
| BulkExportAssets | server / job step | 資産の名前と種類の規則 | 4.3, 4.8, 6.2 | — | Service |
| CloudMetadataAddress | server / util | メタデータのアドレスの一覧（移設） | 3.1 | node:net | Service |
| ExportPagesToFs（変更） | server / job step | 取り込み部品の生成と呼び出し | 4.1, 6.1, 6.3 | ExternalImageSettings, ExternalImageEmbedder (P0) | Batch |
| AppSettingsRoute（変更） | server / route | 一覧の取得・検査・保存 | 1.1, 1.3, 1.5, 3.8 | AllowedHosts (P0), configManager (P0) | API |
| PageBulkExportSettings（変更） | client / admin UI | 入力欄と説明 | 1.1, 1.3, 1.7, 2.4 | useSWRxAppSettings (P0) | — |

### server / pure

#### AllowedHosts

| Field | Detail |
|-------|--------|
| Intent | 許可の一覧の項目を解析し、URL のホストが一覧に当たるかを判定する |
| Requirements | 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5 |

**Responsibilities & Constraints**
- 項目は 3 種類: ホスト名、先頭が `*.` のワイルドカード、IP アドレス。
- 解析では、前後の空白を除き、ホスト名を `domainToASCII` で ASCII 表記にそろえて小文字にする。次を拒否する:
  空、スキーム・ポート・パス・`@` を含むもの、`*` が先頭の `*.` 以外にあるもの、`*.` のあとのラベルが 2 つ未満の
  もの（`*.com`。Node の照合が当てないので、保存できても当たらない項目を作らない）、ホスト名として成り立たないもの。
- 照合は `tls.checkServerIdentity(hostname, { subject: {}, subjectaltname })` で行い、戻り値が `undefined` なら当たり。
  ワイルドカードとホスト名は `DNS:<値>`、IP は `IP Address:<値>` を渡す。
- 照合の挙動（1 段だけ当たる、自身に当たらない、大文字小文字を区別しない、`xn--` のラベルにもワイルドカードが
  当たる）を spec のテストで固定する。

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

/** `hostname` is `URL#hostname` (IPv6 brackets allowed). */
export function isHostAllowed(
  hostname: string,
  entries: readonly AllowedHostEntry[],
): boolean;
```
- Preconditions: `entries` は `parseAllowedHostEntry` を通った値だけ。
- Postconditions: 空の一覧には何も当たらない。

#### AddressPolicy

| Field | Detail |
|-------|--------|
| Intent | IP アドレスを分類し、設定に応じて接続してよいかを返す |
| Requirements | 3.1, 3.2, 3.7 |

**Responsibilities & Constraints**
- 分類の順序: 常に拒否（未指定、ループバック、リンクローカル、クラウドのメタデータ、マルチキャスト、ブロードキャスト、
  予約・文書用・ベンチマーク用、IPv4 互換 ::/96、NAT64 64:ff9b::/96 と 64:ff9b:1::/48、6to4 2002::/16、Teredo 2001::/32）
  → プライベート（10/8、172.16/12、192.168/16、100.64/10、fc00::/7）→ IPv6 の 2000::/3 の外は拒否 → 公開。
  2000::/3 の外を判定するのはプライベートのあと（fc00::/7 も 2000::/3 の外なので、先に判定すると 3.7 が効かない）。
- メタデータの判定を最初に行う（`fd00:ec2::254` は fc00::/7、`100.100.100.200` は 100.64/10 の中にあるため）。
- IPv4 を埋め込んだ IPv6（`::ffff:a.b.c.d`）は IPv4 の規則で分類する（`BlockList` が扱う）。IP でない文字列は常に拒否。

**Contracts**: Service [x]

##### Service Interface
```typescript
export type AddressClass = 'public' | 'private' | 'forbidden';
export function classifyAddress(address: string): AddressClass;

export type AddressPolicy = (address: string) => boolean;
export function createAddressPolicy(options: {
  readonly allowPrivateAddresses: boolean;
}): AddressPolicy;
```

### server / service

#### SafeImageFetch

| Field | Detail |
|-------|--------|
| Intent | 許可された URL から画像 1 枚の応答を、内部へ届かない形で取得する |
| Requirements | 2.6, 2.7, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.7, 5.4 |

**Responsibilities & Constraints**
- URL ごとに、スキームが `http:` / `https:` で、ホストが許可の一覧に当たることを確かめる（`isAllowedUrl`）。
- ホストが IP なら、そのアドレスを `isAllowedAddress` で判定する。ホスト名なら `lookup` で全アドレスを引き、
  一つでも許されなければ取得しない。
- 接続は `http.request` / `https.request` に自前の `lookup` オプションを渡し、判定済みのアドレスだけを返す
  （`options.all` が真の呼び出しにも対応する）。TLS の検証と SNI は元のホスト名のまま行う。
- プロキシの環境変数を使わないよう、プロキシの設定を持たない専用の `http.Agent` / `https.Agent` を使う。
- 転送（301・302・303・307・308）は自動で追わず、`Location` を現在の URL に対して解決し、スキーム・許可の一覧・
  アドレスを確かめ直す。転送は最大 5 回（`MAX_REDIRECTS`）。
- 送る見出しは `User-Agent` と `Accept: image/*` だけ。Cookie・認証・GROWI の設定値は送らない。圧縮を求めない。
- 応答が 2xx 以外なら取得しない。2xx なら本文をストリームのまま返し、読み切る・捨てる責任は呼び出し側が持つ。
- `signal` が中断されたら接続を壊し、`signal.reason` で reject する。それ以外の失敗は結果の値で返す。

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

#### ExternalImageSettings

| Field | Detail |
|-------|--------|
| Intent | 設定を読み、壊れた値を安全側に倒した値として返す |
| Requirements | 3.7, 3.8, 5.1, 5.2 |

**Responsibilities & Constraints**
- 許可の一覧: `configManager.getConfig('app:bulkExportExternalImageAllowedHosts')`。文字列の配列でなければ空とし、
  各項目を `parseAllowedHostEntry` に通して不正な項目を捨てる。捨てたときは警告をログに出す。
- 内部アドレスの許可と 4 つの上限: `ConfigSource.env` で読む（DB に値があっても使わない）。上限が有限の正の
  整数でなければ既定値に戻し、警告をログに出す。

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

### server / job step

#### BulkExportAssets

| Field | Detail |
|-------|--------|
| Intent | `_bulk-export-assets/` に置く資産の名前と種類の規則を一か所に置く |
| Requirements | 4.3, 4.8, 6.2 |

**Responsibilities & Constraints**
- `ASSETS_DIRNAME` と `IMAGE_EXTENSIONS` を `embed-images.ts` から移す（値は変えない）。
- 外部画像のファイル名は `ext-<URL の SHA-256 の先頭 32 文字>` に `IMAGE_EXTENSIONS` の拡張子を付ける。URL や
  応答の見出しから名前を作らない。`image/*` で `IMAGE_EXTENSIONS` にない種類は受け付けない（添付画像とは違い、
  拡張子のない保存はしない。種類は要件 4.3 の 7 種類に限る）。

##### Service Interface
```typescript
export const ASSETS_DIRNAME = '_bulk-export-assets';
export const IMAGE_EXTENSIONS: Readonly<Record<string, string>>;
/** `undefined` when `contentType` is not one of the accepted image types. */
export function toExternalAssetFileName(url: string, contentType: string): string | undefined;
```

#### ExternalImageEmbedder

| Field | Detail |
|-------|--------|
| Intent | 1 ページの HTML の外部画像を取り込み、`src` を書き換える。ジョブ内の重複と上限を管理する |
| Requirements | 2.7, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 5.3, 5.4, 5.5, 5.6 |

**Responsibilities & Constraints**
- すべてのタグを、`"…"` を 1 単位として読んで先頭から順に取り出し（`/<(img\b)?(?:"[^"]*"|[^">])*>/g`）、`<img>` の
  ものだけを扱う（`<img` だけを探すと、ほかの要素の属性値の中の `<img` から読み始めてしまう）。タグの中も
  `"…"` を 1 単位として読み、属性名が `src` の値だけを取る（`alt` の値の中の ` src="` を取らない）。その値を、
  文字参照（数値参照と `&amp;` `&quot;` `&lt;` `&gt;` `&apos;`）を戻してから URL として解析する。
  `http:` / `https:` 以外と解析できない値は対象外（2.7）。
- 許可の一覧に当たらない URL は取得せず、理由 `not_allowed` をログに残す。
- ジョブ内の状態: 取得を試みた URL ごとの結果（保存先のパス、または取得を試みて取り込めなかった）、取得を試みた
  枚数、保存した合計の大きさ。同じ URL は 2 回目以降、記録した結果を使う（4.2）。許可の一覧に当たらない URL は
  取得しないので記録しない（記録すると表がページ数に比例して増える。5.6）。生成時に `_bulk-export-assets/` の
  `ext-*` のファイル（`.part` を除く）の数と大きさを数えて状態の初期値にする（ジョブの再開で上限を数え直さないため）。
- 枚数が上限に達していれば、以降は取得しない（5.5）。1 枚の取得の `signal` は
  `AbortSignal.any([jobSignal, AbortSignal.timeout(timeoutMsPerImage)])`（5.4、4.7）。
- 応答の種類から `toExternalAssetFileName` で名前を決め、決まらなければ本文を捨てて `unsupported_type` とする（4.3）。
- 保存は `<name>.part` に受け取りながら数えて書き、1 枚の上限と残りの合計のどちらかを超えたら打ち切って
  `.part` を消す（5.3）。書き終えたら名前を変える。合計の上限に達したら以降は取得しない（5.5）。
- 取り込めなかった画像の `src` は書き換えない（4.5）。理由と対象のホストを警告のログに残す（URL の全体は
  クエリに秘密を含みうるので残さない）（4.6）。
- 画像は 1 枚ずつ取得し、本文はメモリに溜めずにディスクへ流す（5.6）。
- ジョブの中断のときだけ例外を投げ直し、それ以外の失敗はその画像だけを落とす（4.4、4.7）。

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
- Idempotency: 同じ URL は同じファイル名になる。既にあるファイルは取得し直さない。

##### State Management
- 状態は `createExternalImageEmbedder` の中に閉じ、1 回のジョブの実行の間だけ持つ。DB には残さない。

#### ExportPagesToFs（変更）

**Implementation Notes**
- pdf 形式のときだけ、ジョブの初めに `readExternalImageSettings()` を読み、`allowedHosts` が空でなければ
  `createExternalImageEmbedder` を作る（6.1、6.3）。`fetchDeps` には `lookupAll` と
  `createAddressPolicy({ allowPrivateAddresses })` を渡す。
- ページごとの順序: `renderToHtml` → `embedAttachmentImages` → `externalEmbedder?.embed` → 書き出し。

### server / route

#### AppSettingsRoute（変更）

**Contracts**: API [x]

##### API Contract
| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/_api/v3/app-settings` | — | 既存の項目に `bulkExportExternalImageAllowedHosts: string[]` と `useOnlyEnvVarsForBulkExportExternalImageAllowedHosts: boolean` を足す | 既存どおり |
| PUT | `/_api/v3/app-settings/page-bulk-export-settings` | 既存の項目に `externalImageAllowedHosts?: string[]`（最大 500 項目、1 項目 255 文字まで） | `responseParams` に `externalImageAllowedHosts` を足す | 400（不正な項目。メッセージに項目を並べる）、409 `config_locked_by_env_vars`（固定中に `externalImageAllowedHosts` を送った） |

**Implementation Notes**
- ミドルウェアの順序は既存どおり（`accessTokenParser` → `loginRequiredStrictly` → `adminRequired` → `addActivity` →
  検査 → `apiV3FormValidator` → 処理）。固定中の拒否は `addActivity` のあと、検査の前に置く（試みとして監査に残る）。
- 保存する値は `parseAllowedHostEntry` を通った正規化済みの表記（ASCII・小文字）にする。
- `updateConfigs` に `skipPubsub: true` を渡さない。ほかのインスタンスにも設定の更新を知らせ、ジョブを動かす
  インスタンスに最新の一覧が届くようにする。
- `lint:route-guard` の対象（`src/server/routes/` の変更）。

### client / admin UI

#### PageBulkExportSettings（変更）
- 許可の一覧を 1 行 1 項目の `textarea` で表示・編集する。保存時に行ごとに前後の空白を除き、空行を捨てて送る。
- 固定中は `textarea` を無効にし、既存の `admin:app_setting.fixed_by_env_var` の文言で環境変数名を示し、
  `externalImageAllowedHosts` を送らない（1.3）。
- 説明に、照合の規則（`*.example.com` は 1 段のサブドメインだけに当たり、`example.com` 自身には当たらない。
  国際化ドメイン名のサブドメインにも当たる）、公開アドレスだけに取得すること、外向きの通信に
  プロキシが必須の環境では取得できないことを書く（2.4）。
- 400 の応答のメッセージ（不正な項目）を `toastError` で示す（1.5）。

## Data Models

### Logical Data Model（設定のキー）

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
- ジョブの中では、外部画像の失敗はその画像だけを落とす（ページもジョブも続ける）。ジョブの中断だけを投げ直す。
- 管理画面の保存では、不正な項目を 400、固定中を 409 で返し、保存しない。
- 設定の値が壊れていたら、安全側（一覧は空、上限は既定値、内部アドレスの許可は無効）に倒して警告をログに出す。

### Monitoring
- 取り込まなかった画像ごとに、`growi:features:page-bulk-export:embed-external-images` のロガーで `SkipReason` と
  ホストを警告として出す。合計・枚数の上限に達したときは、ジョブごとに 1 回だけ出す。

## Testing Strategy

### Unit Tests
- `allowed-hosts.spec.ts`: 3 種類の項目の解析と、`*.com`・`f*.example.com`・スキームやポート付き・空の拒否（1.4、1.5）。
  照合の挙動の固定: 完全一致と大文字小文字（2.1）、`a.example.com` に当たる（2.2）、`example.com` と `a.b.example.com`
  に当たらない（2.3、2.4）、国際化ドメイン名の完全一致と、`xn--` のラベルにもワイルドカードが当たること（2.5）、
  IP の表記の違いの吸収。
- `address-policy.spec.ts`: 公開・プライベート・常に拒否の分類。`fd00:ec2::254` と `100.100.100.200` が
  プライベートを許しても拒否されること（3.7）。`::ffff:127.0.0.1`、`::127.0.0.1`、`64:ff9b::7f00:1`、`2002::/16`
  の拒否（3.2）。プライベートを許す設定の有無で結果が変わるのはプライベートだけであること（3.7）。
- `external-image-settings.spec.ts`: `NaN`・0・負の上限が既定値に戻る、配列でない一覧が空になる、不正な項目が
  捨てられる、内部アドレスの許可と上限が DB の値を使わないこと（3.8、5.1、5.2）。
- `embed-external-images.spec.ts`（`fetchImage` と `lookup` を差し替え）: `<img src>` だけを書き換え、`srcset` や
  ほかの要素を変えないこと。文字参照を戻した URL で取得すること。同じ URL を 1 回だけ取得すること（4.2）。
  7 種類（SVG を含む）を受け付け、`text/html` や `application/octet-stream` を受け付けないこと（4.3）。
  失敗した画像の `src` が変わらず、ほかの画像は取り込まれること（4.4、4.5）。保存されるファイル名が `.html` で
  終わらないこと（4.8）。1 枚の上限を `Content-Length` によらず実際の量で判定し、`.part` が残らないこと（5.3）。
  枚数と合計の上限で以降を取得しないこと（5.5）。中断で例外が投げ直されること（4.7）。既存の `ext-*` のファイルが
  再開時の数え始めに入ること。

### Integration Tests
- `safe-image-fetch.spec.ts`（テスト内で `http.createServer` を起動し、`lookup` と `isAllowedAddress` を差し替える）:
  ホスト名の全アドレスのうち一つでも許されなければ接続しないこと（3.1）。接続先が `lookup` で確かめたアドレスで
  あること（3.3）。転送先が許可の一覧から外れる・許されないアドレスになると取得しないこと（3.4）。6 回目の転送で
  止まること（3.5）。送られた見出しに Cookie や認証が含まれないこと（3.6）。応答が遅いと `signal` の待ち時間で
  打ち切られること（5.4）。`http:` / `https:` 以外のスキームへの転送を追わないこと（2.7）。
- `export-pages-to-fs-async.integ.ts`（既存に追加）: 許可の一覧が空のとき・md 形式のとき、取得の部品が呼ばれない
  こと（6.1、6.3）。pdf 形式で許可の一覧があるとき、外部画像が `_bulk-export-assets/` に置かれ、HTML の `src` が
  相対パスになること（4.1）。既存の添付画像のテストが変わらず通ること（6.2）。
- `app-settings` のルートの結合テスト: 一覧の保存と取得の往復（1.1）、不正な項目で 400 と項目の一覧（1.5）、
  固定中に 409（1.3）、既定値が空（1.6）。

### E2E / 手動の確認
- 実際の一括エクスポート（PDF）で、許可したホストの画像が描画され、許可していないホストの画像が v8.0.14 と同じ
  見え方になることを確かめる（4.1、4.5）。
- 負荷の確認: 大量のページ（例: 5,000 ページ・外部画像 2,000 枚）のジョブで、メモリ使用量がページ数や画像の大きさに
  比例して増えないこと、所要時間とディスクの使用量を測る（5.6）。結果で上限の既定値を見直す。

## Security Considerations
- **許可の一覧は管理者だけが決める**: ページの中（frontmatter など）からは許可を与えられない。
- **内部へ届かない**: すべての解決アドレスを判定し、確かめたアドレスにだけ接続する。転送は 1 段ずつ確かめ直す。
  プロキシの環境変数を使わない専用の Agent を使う。
- **内部アドレスを許す設定は環境変数だけ**: `ConfigSource.env` で読むので、管理画面や DB の値では有効にならない。
  有効にしてもループバックとメタデータへは接続しない。
- **ページとして変換されない**: 保存する名前は URL のハッシュと確かめた種類の拡張子だけで作る。`.html` にならない。
- **SVG**: `<img>` として描画されるのでスクリプトは動かない。SVG の中の外部参照は pdf-converter が拒否する。
- **秘密を送らない・残さない**: 取得の要求に利用者の認証情報や設定値を含めない。ログには URL の全体ではなく
  ホストだけを残す。
- この変更は外向きの取得と管理画面の設定を足すので、実装後に `/security-review` を通す。

## Performance & Scalability
- 画像は 1 枚ずつ取得し、ストリームでディスクへ書くので、メモリは画像の大きさやページ数に比例しない。
- 最悪の所要時間は、枚数の上限 × 待ち時間の上限（既定で約 17 時間）。ジョブの期限（既定 24 時間）に収まる。
- 取り込む資産は 1 ジョブ最大 1GB（既定）。ただし PDF はページごとに参照する画像を自分の中に持つので、PDF と
  tar.gz の大きさは画像を参照する回数に比例する（実測: 資産 637MB に対し、PDF 2.0GB、tar.gz 2.08GB）。資産と HTML は
  ジョブの片付けで消え、tar.gz はダウンロードの期限まで残る。
- pdf-converter のメモリは画像の画素数に応じて増える（添付画像と共通の性質。1 枚の上限はファイルの大きさだけを抑える）。

## Open Questions / Risks
- Node の `tls.checkServerIdentity` の挙動が将来変わる — 照合のテストで固定して気づけるようにする。
- 外向きの通信にプロキシが必須の環境では取得できない — 管理画面の説明に書く。プロキシ対応は本 spec の外。
- `application/octet-stream` で画像を返すサーバーの画像は取り込めない — 要件 4.3 どおり。ログで理由が分かる。
