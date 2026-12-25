# Technical Design

## Overview

本 spec は、添付ファイル全文検索のクライアント側の画面を担う。上流 `attachment-search-indexing` が提供する検索 API・管理用 API・Socket.io のイベント・SSR prop を使い、検索結果画面、添付ファイル一覧モーダル、管理画面の 3 か所を拡張する。

**Purpose**: 添付ファイルの本文に一致したことを、利用者が検索結果画面で分かるようにし、管理者が設定・作り直し・失敗の確認を画面から行えるようにする。

**Users**: GROWI の利用者 (検索結果画面で添付の一致を見つけ、添付を開く)、GROWI の管理者 (抽出サービスの設定、添付を含む作り直し、抽出の失敗の確認)。

**Impact**: 既存の検索結果画面に、検索の対象を「すべて」「ページのみ」「添付ファイルのみ」から選ぶドロップダウンを加える。「すべて」では、ページ検索の結果の各行に添付の一致ボタンを付け、プレビューに「添付ファイルの一致」のタブを足す。「添付ファイルのみ」では、一致した添付ファイルを 1 件ずつ並べる一覧に切り替える。既存部品には外から中身を渡す差し込み口 (slot) の prop だけを足し、添付の処理は feature module `features/search-attachments/client/` に置く。機能が無効のときは、添付ファイル全文検索のための表示は出ない (絞り込みのまとめ方 (3.8) と検索結果画面の見た目の調整 (3.9) だけは、機能の有効/無効によらず変わる)。

### Goals

- ページ検索の結果を待たせずに表示し、表示中のページの添付ヒットを 20 ページずつ後から取得して、行の添付の一致ボタンとプレビューのタブに出す。取得中・取得失敗・ヒットなしを区別して扱う
- 一致した添付ファイルの数を、同じファイルの複数の一致箇所を 1 件として数え、上流の 1 ページあたりの上限に達したときは「N件以上」の形で示す
- 「添付ファイルのみ」で、本文が一致しないページの添付も、添付ファイルごとの一覧で探せるようにする
- lg 未満では、右側のプレビューの代わりに GROWI のモーダルで添付の一致を見せる
- 添付ファイル一覧モーダルから 1 件ずつ再抽出でき、結果と失敗の理由が分かる
- 管理画面で、抽出サービスの設定 (自前の運用では編集、環境変数で固定された環境では読み取り専用)、添付を含む作り直しと進み具合、抽出の失敗の一覧を扱える
- 検索条件の欄の絞り込みを、画面案のとおり 1 つの「フィルター」のドロップダウンにまとめる (機能の有効/無効によらない)
- 機能が無効のとき、添付ファイル全文検索のために追加した表示と要求が 1 つも出ない

### Non-Goals

- サーバ側の API・ES 連携・Config の永続化 (上流 `attachment-search-indexing`)。上流のコードで本 spec が触るのは、1 ページあたりの上限の定数を共有の型の置き場所へ移すことだけである (Allowed Dependencies)
- 抽出サービス本体 (`attachment-search-text-extractor`)
- 添付ビューア本体の変更、PDF のインラインプレビュー、抽出した全文のプレビュー
- 形式別の詳細な絞り込み、選択した添付だけの再インデックス
- ページと添付の点数を混ぜた順位
- 本文で使われていない添付 (添付一覧の「In Use」が付かない添付) の区別 (上流 research.md 13)
- 検索対象の選択を URL に載せること
- 管理画面で `requiresReindex` を常に表示する通知 (要件に無い)

## Boundary Commitments

### This Spec Owns

- `apps/app/src/features/search-attachments/client/` 配下の画面部品・SWR の hook・Jotai の atom・純粋関数
- 既存の検索結果画面 (`SearchPage` / `SearchPageBase` / `SearchControl` / `SortControl` / `SearchResultList` / `SearchResultContent`) と行の部品 (`PageListItemL`) への差し込み口の追加と、検索対象の切り替えの配線
- `SearchControl` の xl 以上の絞り込みの見せ方 (`SearchFilterDropdown` と、検索範囲の `SearchFilterChips` への追加)。絞り込みの項目の中身 (`SearchFilterPanel`) と検索の条件の作り方は変えない
- `@growi/ui` の `Attachment` への追加の操作ボタンの差し込み口の追加と、添付ファイル一覧 (`PageAttachmentList`) での再抽出ボタンの配置
- 管理画面 (`ElasticsearchManagementPage` / `ElasticsearchManagement`) への設定の区画・作り直しの選択と進み具合・抽出の失敗の区画の追加
- 機能が有効かどうかを表す atom `isAttachmentFullTextSearchEnabledAtom` と、その値の注入 (基本レイアウト)
- 追加する画面の文言の i18n キー (5 言語すべて。翻訳もこの spec の中で行う)

### Out of Boundary

- サーバ側の API の実装と応答の形 (上流)。上流に必要な変更は上流の作業として依頼する
- Config のキーの定義、環境変数による固定の仕組み (上流)
- Socket.io のイベントの送信 (上流)。本 spec は受信だけを行う
- ページだけの作り直し (`includeAttachments` なし) の動き。既存の `useIndexManagement` の動きを変えない
- 添付ビューア本体。添付を開く操作は既存の `/attachment/<attachmentId>` を新しいタブで開くだけ
- 「すべて」「ページのみ」でのページ検索そのもの (要求・並べ替え・件数・続きの読み込み・一括操作)。既存の動きを変えない

### Allowed Dependencies

- 上流 `attachment-search-indexing` が提供する次の契約:
  - `GET /_api/search` (apiv1): `facet` なしは従来のページ検索。`facet=attachments` は添付だけを対象にした検索 (`IFacetedSearchResult`、`meta.total` は null、`meta.hitsCount`、`meta.primaryResultIncomplete`。`took` は無い)。`limit` は 1〜200。各項目の `data` はページ検索と同じページ文書。`meta.attachmentHits` は添付ヒットを点数順に、親ページごとにまとめたもの (ページの並びは、そのページの最上位の添付ヒットの順)。各ページの添付ヒットは権限確認の窓の中にあるものだけで、そのページのすべてとは限らない (上流 `collect-visible-attachment-hits.ts`)。MongoDB に無いページの項目は落とし、`meta.hitsCount` は落とす前の項目数 (上流 Req 9.7)
  - `GET /_api/v3/search/attachments?q=&pageIds=`: 重複を除いて 1〜20 件のページ ID。応答 `{ enrichments: Record<pageId, { attachmentHits?: IAttachmentHit[] }> }`。1 ページあたり点数の高い順に最大 `ATTACHMENT_HITS_PER_PAGE` (5) 件。失敗と 500ms 超過は 500、機能が無効なら 503 `feature_disabled`
  - `POST /_api/v3/attachments/:id/reextract`: 応答 `{ outcome: { kind } }`。エラーは 404 `notfound_or_forbidden`、429 `too-many-requests` (レート制限が apiv3 の経路に付けるコード)、500 `reextract_failed` / `internal_server_error`、503 `feature_disabled` / `reextract_timeout`
  - `GET|PUT /_api/v3/admin/attachment-search/config` (GET の `config.useOnlyEnvVars` は 4 つの設定が環境変数で固定されているか。上流 Req 5.7。固定されているときの PUT は何も保存せず 409 `config_locked_by_env_vars`。上流 Req 5.8)、`GET /_api/v3/admin/attachment-search/failures`、`PUT /_api/v3/search/indices` の `includeAttachments` (409 `rebuild_in_progress`)
  - Socket.io の `AddAttachmentProgress` / `FinishAddAttachment` (`{ totalCount, count }`)、`AttachmentRebuildingFailed` (`{ error: string }`)。既存の `AddPageProgress` / `FinishAddPage` / `RebuildingFailed`
  - SSR prop `searchConfig.isAttachmentFullTextSearchEnabled?: boolean`
  - 型と定数: `IAttachmentHit` / `ISnippetSegment` / `ReextractResponse` / `AttachmentSearchConfig` / `AttachmentSearchConfigUpdate` / `ExtractionFailureEntry` / `ATTACHMENT_HITS_PER_PAGE` (`features/search-attachments/interfaces/attachment-search.ts`)、`IFacetedSearchResult` (`interfaces/search.ts`)
- 上流のコードへの変更は 1 つだけ認める: `ATTACHMENT_HITS_PER_PAGE` を `server/queries/build-attachments-by-page-ids-query.ts` から `interfaces/attachment-search.ts` へ移し、query のファイルはそこから import して re-export する。値と意味は変えない。上流 spec の design.md の定数の場所の記述も合わせて直す。サーバと画面が同じ値を読み、「N件以上」の判定が上限の変更に追従するためである
- 既存の apps/app の部品と仕組み: `useSWRINFxSearch` と `stores/search.tsx` の関数、`InfiniteScroll`、`@tanstack/react-virtual`、`apiGet` (apiv1) / `apiv3Get` / `apiv3Put` / `apiv3Post`、`toastSuccess` / `toastError` / `toastWarning`、`useAdminSocket`、`useIndexManagement`、`IndexManagementSection` の `extraContent`、`useDeviceLargerThanLg`、reactstrap の `Modal` / `Dropdown`
- Jotai、SWR、next-i18next、Bootstrap 5、Material Symbols
- 依存の向き: `features/search-attachments/client` を import してよいのは、差し込み口の中身を組み立てる画面 `SearchPage`・`PageAttachment`・`ElasticsearchManagement`・`ElasticsearchManagementPage` だけである。差し込み口を持つ部品 `SearchPageBase`・`SearchControl`・`SortControl`・`SearchResultList`・`SearchResultContent`・`PageListItemL`・`PageAttachmentList`・`@growi/ui` の `Attachment` は import しない (添付の検索を知らない)。`features/search-attachments/client` はサーバ専用のモジュール (`features/search-attachments/server`、`packages/attachment-text-extractor-client`) を import しない

### Revalidation Triggers

上流で次の変更が起きたら、本 spec の該当部品と hook を確かめ直す。

- `IAttachmentHit` / `ISnippetSegment` の項目の変更。`meta.attachmentHits[]` の並び (いまはページの中で点数の高い順) の意味の変更。本 spec は並べ替えずにサーバの順を使い、各添付ファイルの最初の添付ヒットを最上位の一致箇所とみなす
- `GET /_api/v3/search/attachments` の上限 (20 件)、1 ページあたりの上限 (`ATTACHMENT_HITS_PER_PAGE`) の値と意味 (「点数の高い順に最大 N 件で、超えた分は返さない」)、応答の形、エラーの返し方 (失敗を空の結果で隠す形に戻るなど)
- `GET /_api/search?facet=attachments` の項目の形 (ページ文書・抜粋・入らない項目)、添付ヒットのまとめ方と並び、`hitsCount` の数え方、`limit` の上限、権限確認の窓 (上位 200 件) の考え方
- 検索語の受け取り方。いまは apiv1 の `/_api/search` が `q` を 1 回 decode し、apiv3 の `/search/attachments` は decode しない
- 管理用 API の項目 (`useOnlyEnvVars` を含む)、`ReextractResponse` の `kind` の種類、抽出失敗の理由コードの種類
- Socket.io のイベント名・中身、ページと添付の作り直しの順 (いまはページの後に添付)
- SSR prop `searchConfig.isAttachmentFullTextSearchEnabled` の有無と算出式

## Architecture

### Existing Architecture Analysis

- **検索結果画面**: `SearchPage` が `useSWRINFxSearch` (`useSWRInfinite`) で `customize:showPageLimitationL` 件 (既定 50) ずつ読み、`mergeInfiniteSearchResult` で 1 つの一覧にして `SearchPageBase` に渡す。続きを読むのは、前のまとまりの `meta.hitsCount` が 1 回に読む件数以上のとき。失敗したまとまりは `setSize(size)` で読み直す。行の改名・削除は `mutateSearchInfiniteChunks` で取得済みのまとまりを書き換える
- **検索条件の欄**: `SearchControl` が検索語の入力欄の下に 1 行の操作の列を持つ。並べ替え (`SortControl`)、絞り込み (lg 以上は 2 つのチェックボックスと「フィルター」、lg 未満はアイコンだけのボタンでモーダル)、`extraControls` (一括削除の開閉) の順に並ぶ。並べ替えは `isEnableSort` で出すか出さないかだけを選べる
- **一覧の描画**: `SearchPageBase` が `SearchResultList` を `InfiniteScroll` で包む。`SearchResultList` は `@tanstack/react-virtual` で、見えている行と前後 5 行だけを描画し、行の高さは描画後に測り直す。行は `PageListItemL` で、行全体がクリックできる。クリックは lg 以上でだけページを選び、lg 未満では何もしない。本文の抜粋は `<Clamp lines={2}>` で 2 行に切り詰められる
- **右側のプレビュー**: `SearchPageBase` が選択中の `IPageWithSearchMeta` を持ち、検索が変わったとき (`resetKey`) に先頭のページを選ぶ。`SearchResultContent` は `key={page._id}` でページごとに作り直され、ページの操作 (`PageControls`)、パス (`PagePathNav`)、本文の入れ物 (`RevisionLoader` とコメント) の順に描く。プレビューの区画は `d-none d-lg-flex` で、lg 未満には無い
- **検索語**: 画面に入力した `?q=` (演算子を含む) に、`includeTrashPages` / `includeUserPages` に応じた `-prefix:/trash` / `-prefix:/user` を足したもの (`createSearchQuery` の結果。以下「送る検索語」) をサーバに送る
- **添付ファイル一覧**: `PageAttachment` が `PageAttachmentList` に一覧を渡し、各行は `@growi/ui` の `Attachment`。行の操作はダウンロードと削除で固定されていて、操作を足す口が無い
- **管理画面**: `ElasticsearchManagementPage` が `ElasticsearchManagement` (ページの索引の管理) と監査ログの索引の管理を並べる。作り直しは `useIndexManagement` が担い、`FinishAddPage` を受けた時点で完了とする。`IndexManagementSection` は作り直しの操作の下に `extraContent` を出せる
- **機能が有効かどうか**: SSR prop `searchConfig.isAttachmentFullTextSearchEnabled` は基本レイアウトのページ (検索ページと通常のページを含む) と管理画面の検索ページに届くが、クライアントには atom も読む箇所もまだ無い

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph Upstream
        SearchApi[GET search apiv1]
        HitsApi[GET search attachments apiv3]
        ReextractApi[POST reextract]
        ConfigApi[admin config]
        FailuresApi[admin failures]
        RebuildApi[PUT search indices]
        Socket[admin socket events]
    end

    subgraph ExistingScreens
        SearchPage
        SearchControl
        SearchPageBase
        SearchResultList
        PageListItemL
        SearchResultContent
        PageAttachmentList
        UiAttachment[ui Attachment]
        EsManagementPage[ElasticsearchManagementPage]
        EsManagement[ElasticsearchManagement]
    end

    subgraph FeatureClient[search-attachments client]
        TargetDropdown[SearchTargetDropdown]
        MatchButton[AttachmentMatchButton]
        PreviewTabs[AttachmentPreviewTabs]
        HitsModal[AttachmentHitsModal]
        ResultList[AttachmentResultList]
        HitsHook[useAttachmentHits]
        AttSearchHook[useSWRINFxAttachmentSearch]
        Reextract[ReextractButton]
        Settings[AttachmentSearchSettings]
        Failures[AttachmentExtractionFailures]
        RebuildOption[AttachmentRebuildOption]
        RebuildHook[useAttachmentRebuild]
    end

    SearchPage --> SearchControl
    SearchPage -. leading control .-> TargetDropdown
    SearchPage --> AttSearchHook
    SearchPage --> SearchPageBase
    SearchPage --> HitsModal
    SearchPageBase --> SearchResultList
    SearchResultList --> PageListItemL
    SearchPageBase --> SearchResultContent
    SearchPage -. row aside slot .-> MatchButton
    SearchPage -. preview body slot .-> PreviewTabs
    SearchPage -. result list slot .-> ResultList
    MatchButton --> HitsHook
    PreviewTabs --> HitsHook
    HitsModal --> HitsHook
    HitsHook --> HitsApi
    AttSearchHook --> SearchApi
    SearchPage --> SearchApi

    PageAttachmentList --> UiAttachment
    PageAttachmentList -. action slot .-> Reextract
    Reextract --> ReextractApi

    EsManagementPage --> Settings
    EsManagementPage --> Failures
    EsManagement -. extraContent .-> RebuildOption
    EsManagement --> RebuildHook
    Settings --> ConfigApi
    Failures --> FailuresApi
    RebuildHook --> RebuildApi
    RebuildHook --> Socket
```

**Architecture Integration**:
- **選んだ形**: 既存部品には差し込み口だけを足し、中身は feature module が持つ。差し込み口に何を渡すかは、ページ単位の画面 (`SearchPage` など) が検索の対象に応じて決める。既存部品は添付の検索を知らずに済み、機能が無効のときや「ページのみ」のときは差し込み口に何も渡さないだけで導入前と同じになる (3.8 と 3.9 の見た目の変更を除く)
- **差し込み口の形**: 差し込み口はどれも、React の要素を返す関数か要素である。中身は feature の部品 (hook を使える) で、差し込み口を持つ部品はそれを置くだけにする
  - `PageListItemL` の `renderSnippetAside`: 本文の抜粋の横 (行の高さを変えない位置) に置く要素を、行のページから作る関数
  - `SearchResultContent` の `renderBody`: 本文の入れ物を受け取り、包んだ要素を返す関数。feature はこれでタブの列と「添付ファイルの一致」の内容を足す
  - `SearchPageBase` の `renderResultList`: `SearchResultList` の代わりに描く一覧。「添付ファイルのみ」の一覧に使う
  - `SearchControl` の `leadingControl`: 操作の列の先頭に置く要素。検索対象のドロップダウンに使う
- **ページ検索の添付ヒット**: 添付ヒットはページ検索のまとまり (`useSWRInfinite` のデータ) に書き込まず、20 ページの組ごとの SWR の値として別に持ち、描画のときにページ ID で引く。改名・削除の書き換え (`mutateSearchInfiniteChunks`) や読み直しと干渉させないためである
- **「添付ファイルのみ」**: 一覧は `facet=attachments` の結果の各項目の `meta.attachmentHits` を添付ファイルごとにまとめて行にする。プレビューとモーダルの添付ヒットは、「すべて」と同じ方法 (20 ページの組) で選んだページの分を取り直す。一覧の結果は権限確認の窓で打ち切られ、数が少なく出ても分からないためである (research.md 7.3)。選んだ添付ファイルが取り直した結果に入らないときは、一覧の行の分を先頭に足す
- **管理画面の作り直し**: 添付を含む作り直しの状態は `useAttachmentRebuild` が持つ。既存の `useIndexManagement` は変えない (ページの段階の進み具合と完了はこれまでどおり表示する)
- **steering との整合**: feature module に置く、名前付き export、Jotai は画面の状態・SWR はサーバの状態、純粋関数を部品から切り出す、テストは隣に置く

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React 18 / Next.js 16 Pages Router | 画面 | 既存のまま |
| サーバの状態 | SWR 2 (`useSWR` / `useSWRInfinite`) | 添付ヒット、添付だけの検索、管理用 API | 新しい依存なし |
| 画面の状態 | Jotai | 機能が有効かどうか、プレビューのタブとピン留めした添付、モーダルの中身 | 新しい依存なし |
| 一覧 | `@tanstack/react-virtual` | 「添付ファイルのみ」の一覧の行の描画 | 既存の検索結果の一覧と同じ |
| Styling | Bootstrap 5 / reactstrap / SCSS modules / Material Symbols | 見た目、ドロップダウン、モーダル | 新しい依存なし |
| i18n | next-i18next | 文言 | `translation` と `admin` の 2 つの namespace、5 言語 |
| Realtime | Socket.io client (`useAdminSocket`) | 作り直しの進み具合 | 既存の接続を使う |

## File Structure Plan

### Directory Structure

```
apps/app/src/features/search-attachments/client/
├── index.ts                                   # Public surface: only what screens outside the feature import
├── interfaces.ts                              # SearchTarget, AttachmentHitsContext, AttachmentHitsState, AttachmentMatch
├── states/
│   ├── attachment-preview-focus.ts            # Jotai atom: which tab the preview shows for a page, and the pinned attachment
│   ├── attachment-preview-focus.spec.ts
│   └── attachment-hits-modal.ts               # Jotai atom: the page (and pinned attachment) shown in the modal below lg
├── hooks/
│   ├── use-attachment-hits.ts                 # Attachment hits of one page, fetched by group of <= 20 page ids
│   ├── use-attachment-hits.spec.tsx
│   ├── use-swrinf-attachment-search.ts        # Infinite loading of facet=attachments (+ AttachmentSearchIncompleteError)
│   ├── use-swrinf-attachment-search.spec.tsx
│   ├── use-attachment-reextract.ts            # POST reextract, normalized into ReextractResult
│   ├── use-attachment-reextract.spec.tsx
│   ├── use-swrx-attachment-search-config.ts   # GET / PUT admin config
│   ├── use-swrx-attachment-search-config.spec.tsx
│   ├── use-swrx-attachment-extraction-failures.ts  # GET admin failures
│   ├── use-attachment-rebuild.ts              # PUT with includeAttachments + socket events -> rebuild state
│   └── use-attachment-rebuild.spec.tsx
├── utils/
│   ├── group-page-ids-for-attachment-hits.ts  # Pure: chunks -> pageId -> its group of <= 20 ids
│   ├── summarize-attachment-hits.ts           # Pure: fold hits per attachment, count, lower bound, pinned first
│   ├── to-attachment-rows.ts                  # Pure: facet=attachments pages -> one row per attachment
│   ├── merge-infinite-attachment-search-result.ts  # Pure: facet=attachments chunks -> pages / isEmpty / isReachingEnd
│   ├── attachment-search-infinite-key.ts      # Pure: SWR infinite key for facet=attachments
│   ├── format-attachment-hit-location.ts      # Pure: MIME + label -> location (p.N, slide N, sheet name)
│   ├── file-format-icon.ts                    # Pure: MIME -> Material Symbols icon name
│   ├── split-file-name.ts                     # Pure: original name -> stem and extension
│   ├── attachment-rebuild-state.ts            # Pure reducer of the attachment rebuild state
│   ├── attachment-search-config-form.ts       # Pure: validation, update body, guidance decision
│   └── *.spec.ts                              # One spec per util
└── components/
    ├── SearchPage/
    │   ├── SearchTargetDropdown.tsx           # "Search target: All / Pages only / Attachments only"
    │   ├── AttachmentMatchButton.tsx          # Row aside: count button / loading placeholder / retry
    │   ├── AttachmentPreviewTabs.tsx          # Preview body wrapper: "Body" and "Attachment matches" tabs
    │   ├── AttachmentHitsPanel.tsx            # Matches of one page (loading / failed / list), shared by tab and modal
    │   ├── AttachmentHitsModal.tsx            # GROWI modal below lg: page path/name + AttachmentHitsPanel
    │   ├── AttachmentResultList.tsx           # "Attachments only" list (virtualized), one row per attachment
    │   ├── AttachmentResultRow.tsx            # One attachment row: icon, name, location, size, snippet, parent page
    │   ├── AttachmentHitItem.tsx              # One match in the panel: icon, name, location, size, open, snippet
    │   ├── FileNameWithExtension.tsx          # Truncates the stem, always keeps the extension
    │   ├── SnippetSegments.tsx                # ISnippetSegment[] -> text nodes and <mark>
    │   └── *.spec.tsx
    ├── PageAttachment/
    │   ├── ReextractButton.tsx
    │   └── ReextractButton.spec.tsx
    └── Admin/
        ├── AttachmentSearchSettings.tsx       # Settings form (editable / env-locked read-only)
        ├── AttachmentExtractionFailures.tsx   # Failures table
        ├── AttachmentRebuildOption.tsx        # "Include attachments" checkbox + attachment phase progress
        └── *.spec.tsx
```

`index.ts` が外に出すのは、ページ単位の画面が使う部品・hook・純粋関数・型だけである (`SearchTargetDropdown`、`AttachmentMatchButton`、`AttachmentPreviewTabs`、`AttachmentHitsModal`、`AttachmentResultList`、`useSWRINFxAttachmentSearch`、`refreshAttachmentHits`、`groupPageIdsForAttachmentHits`、`mergeInfiniteAttachmentSearchResult`、`attachmentPreviewFocusAtom`、`attachmentHitsModalAtom` (検索が変わったときに `SearchPage` が null に戻すため)、`getAttachmentSearchInfiniteKey` (選んでいない側のキャッシュを `SearchPage` が消すため)、`useSWRxAttachmentSearchConfig` (管理画面が機能の有効を同じキーで読むため)、`ReextractButton`、`AttachmentSearchSettings`、`AttachmentExtractionFailures`、`AttachmentRebuildOption`、`useAttachmentRebuild`、型 `SearchTarget` / `AttachmentHitsContext`)。

### Modified Files

- `apps/app/src/features/search-attachments/interfaces/attachment-search.ts` — `ATTACHMENT_HITS_PER_PAGE` (5) をここに置く
- `apps/app/src/features/search-attachments/server/queries/build-attachments-by-page-ids-query.ts` — `ATTACHMENT_HITS_PER_PAGE` を interfaces から import して re-export する (値と動きは変えない。サーバ側のほかの import 元は変わらない)
- `.kiro/specs/attachment-search-indexing/design.md` — `ATTACHMENT_HITS_PER_PAGE` の定義の場所の記述を、interfaces に置いて query のファイルが re-export する形に直す
- `apps/app/src/states/server-configurations/server-configurations.ts` — `isAttachmentFullTextSearchEnabledAtom` (既定 false) を足す
- `apps/app/src/pages/basic-layout-page/hydrate.ts` — `searchConfig?.isAttachmentFullTextSearchEnabled ?? false` を atom に入れる (検索ページと通常のページはこの hydrate を通る)
- `apps/app/src/stores/search.tsx` — `createSearchQuery` を export する (ページ検索・添付ヒット・添付だけの検索が同じ「送る検索語」を使うため)
- `apps/app/src/features/search/client/components/SearchPage/SearchPage.tsx` — 検索対象の state、2 つの無限読み込みの hook の切り替え、20 ページの組の計算、差し込み口に渡す中身の組み立て、`resetKey` に「添付ファイルのみ」かどうかを含める、「添付ファイルのみ」では一括操作を出さず並べ替えを選べなくする、`AttachmentHitsModal` の配置
- `apps/app/src/features/search/client/components/SearchPage/SearchControl.tsx` — optional な `leadingControl?: ReactNode` を操作の列の先頭に出す (lg 未満では 1 行の幅いっぱいの行にする)。optional な `isSortDisabled?: boolean` を `SortControl` に渡す。lg 以上の 2 つのチェックボックスと下に開く絞り込みの欄を、xl 以上で出す `SearchFilterDropdown` に置き換え、xl 未満はアイコンだけのボタンで `SearchOptionModal` を開く (3.8)。検索語の入力欄の行に、md 以上 xl 未満で既存の `ps-sidebar` の余白を付けてドロワーの開閉ボタンに重ねない。操作の列の上の余白をなくし (操作のボタン自体が上下の余白を持つため)、折り返したときの行の間をあける (3.9)
- `apps/app/src/features/search/client/components/SearchPage/SearchFilterDropdown.tsx` (新規) — 「フィルター」のボタンとドロップダウン。中に `SearchFilterPanel` と検索範囲の 2 つのチェックボックスを置く (3.8)
- `apps/app/src/features/search/client/components/SearchPage/SearchFilterChips.tsx` — 検索範囲 (`/user`・`/trash`) が効いているときも、外せる項目として出す (3.8)
- `apps/app/playwright/30-search/search-filter-ui.spec.ts` — 絞り込みの欄の開き方の変更に合わせる
- `apps/app/src/features/search/client/components/SearchPage/SortControl.tsx` — optional な `disabled?: boolean` で操作を選べない状態にする。最小幅 (180px)・ピル型・小さいボタンをやめ、ほかの操作と同じ大きさと角丸にする。最小幅が名前の右に空きを作り、検索対象のドロップダウンと同じ行に一括削除のボタンが収まらなかったため (3.9)
- `apps/app/src/features/search/client/components/SearchPage/SearchPageBase.tsx` — `infiniteScroll.swrInfiniteResponse` の型を `IFormattedSearchResult` 固定から外す (`IFacetedSearchResult` も渡すため。`InfiniteScroll` はすでに型引数を取る)。optional な `renderRowAside`、`renderPreviewBody`、`renderResultList` を受け取る (下の SearchPageBase の変更)。一覧の左右の余白と、一覧の列の右の枠線をなくす (3.9)
- `apps/app/src/features/search/client/components/SearchPage/SearchPageBase.module.scss` — 一覧の抜粋の一致した語 (`.highlighted-keyword`) に、プレビューと同じテーマのマーカーを付ける (3.9)
- `apps/app/src/features/search/client/components/SearchPage/SearchResultList.tsx` — `renderRowAside` を受け取り、各行の `PageListItemL` の `renderSnippetAside` にそのまま渡す
- `apps/app/src/client/components/PageList/PageListItemL.tsx` — optional な `renderSnippetAside?: (page) => ReactNode` を受け取り、その要素を本文の抜粋 (2 行の `Clamp`) の右に横並びで出す。渡されたときは抜粋の欄の高さを 2 行分に固定する。行の左右の余白を画面幅によらずそろえ、本文の部分はチェックボックスとの間の余白だけを持つ (3.9)。この部品を使う配下のページの一覧 (`PageList`) と同じパスのページの一覧 (`IdenticalPathPage`) の行も同じ余白になる
- `apps/app/src/features/search/client/components/SearchPage/SearchResultContent.tsx` — optional な `renderBody?: (body: ReactNode) => ReactNode` で、本文の入れ物 (`search-result-content-body-container`) を包めるようにする
- `packages/ui/src/components/Attachment.tsx` — optional な `additionalActions?: ReactNode` を、ダウンロードと削除の前に出す (`@growi/ui` は公開パッケージではないので changeset は要らない)
- `apps/app/src/client/components/PageAttachment/PageAttachmentList.tsx`、`apps/app/src/client/components/PageAccessoriesModal/PageAttachment.tsx` — 機能が有効で、ログイン済みかつ読み取り専用でない利用者のとき、各行に `ReextractButton` を渡す
- `apps/app/src/client/components/Admin/ElasticsearchManagement/ElasticsearchManagement.tsx` — 設定の取得 API で機能が有効なら `extraContent` に `AttachmentRebuildOption` を出し、作り直しの操作を「添付も対象にする」の選択で切り替える
- `apps/app/src/client/components/Admin/ElasticsearchManagementPage.tsx` — ページの索引の管理と監査ログの索引の管理の後に (取得の後に高さが変わる区画を、`#audit-log-index-management` への移動先より上に置かないため)「添付ファイル全文検索」の見出しと `AttachmentSearchSettings` / `AttachmentExtractionFailures` を出す
- `apps/app/public/static/locales/{en_US,ja_JP,fr_FR,ko_KR,zh_CN}/translation.json` — 検索結果画面と再抽出の文言 (`search_result.attachment_search.*`、`attachment_reextract.*`)
- `apps/app/public/static/locales/{en_US,ja_JP,fr_FR,ko_KR,zh_CN}/admin.json` — 管理画面の文言 (`attachment_full_text_search.*`)

## System Flows

### 1. 「すべて」: ページ検索の結果に添付ヒットを付け足す

```mermaid
sequenceDiagram
    participant User
    participant SearchPage
    participant PageSearch as useSWRINFxSearch
    participant List as SearchResultList
    participant Button as AttachmentMatchButton
    participant Hits as useAttachmentHits
    participant Api as GET search attachments

    User->>SearchPage: search
    SearchPage->>PageSearch: chunk 1
    PageSearch-->>SearchPage: pages
    SearchPage->>SearchPage: groupPageIdsForAttachmentHits
    SearchPage->>List: pages and renderRowAside
    List->>Button: visible rows only
    Button->>Hits: page id and its group
    Note over Button: loading placeholder, not pressable
    Hits->>Api: q and 20 page ids, once per group
    Api-->>Hits: enrichments
    Hits-->>Button: loaded hits
    Note over Button: count button, or nothing when 0
    User->>List: scroll to the end
    SearchPage->>PageSearch: chunk 2
    Note over SearchPage,Hits: groups of chunk 1 keep their keys and are not fetched again
```

**Key decisions**:
- **20 ページの組の作り方**: 読み込んだまとまりごとに、先頭から 20 件ずつ区切る (50 件なら 20・20・10)。前のまとまりと重複するページは、`mergeInfiniteSearchResult` と同じく最初に出たほうだけに属させる。続きを読み込んでも前のまとまりの組は変わらないので、取得済みの組を取り直さない
- **要求を出す組**: 一覧は見えている行と前後 5 行だけを描画するので、要求が出るのは、描画された行が属する組と、右側のプレビューやモーダルで選ばれているページの組だけである。同じ組を見る行が何行あっても、SWR が同じキーの要求を 1 回にまとめる
- **SWR のキー**: `['/search/attachments', 送る検索語, 組のページ ID の列]`。検索語・並べ替え・絞り込みを変えるとページの一覧が変わり、キーも変わる。前の検索の応答が遅れて届いても前のキーに入るだけで、新しい表示には使われない
- **検索をもう一度実行したとき (3.7)**: `SearchPage` の `searchInvokedHandler` は、同じ検索語でも `mutate()` でページ検索を取り直す。ここで `refreshAttachmentHits()` も呼び、`/search/attachments` のすべての組の値を消して、表示中の組を取り直させる。値を消さずに取り直しだけを求めると、描画されていない行の組は古い値が残り、`revalidateIfStale: false` のために後で表示しても取り直されない。検索の対象が「ページのみ」のときも消す (後で「すべて」に切り替えたときに古い値を出さないため)
- **SWR の設定**: `revalidateOnFocus: false`、`revalidateOnReconnect: false`、`revalidateIfStale: false` (行がスクロールで描画し直されても取り直さない)、`shouldRetryOnError: false` (失敗の自動の再試行はせず、利用者の再試行の操作で取り直す)
- **改名・削除**: 改名ではページ ID が変わらないので組も変わらず、添付ヒットは残る。削除した行は一覧から消え、そのまとまりの中で削除した行より後ろの組は区切りがずれてキーが変わり、取り直しになる。削除はまれな操作で、取り直しは組あたり 1 回の要求なので、この費用を受け入れる
- **検索語の渡し方**: `GET /_api/v3/search/attachments` は `q` を decode しないので、「送る検索語」をそのまま渡す (HTTP クライアントが 1 回だけ encode する)。ページ検索の `encodeURIComponent` を写さない

### 2. 添付の一致ボタンを押す・添付ファイルの行を選ぶ

```mermaid
sequenceDiagram
    participant User
    participant Source as Button or AttachmentResultRow
    participant Focus as attachmentPreviewFocusAtom
    participant Modal as attachmentHitsModalAtom
    participant Base as SearchPageBase
    participant Tabs as AttachmentPreviewTabs

    User->>Source: press
    alt lg or wider
        Source->>Focus: pageId, tab attachments, pinned
        Source->>Base: select the page (row click or onPageSelected)
        Base->>Tabs: SearchResultContent of the page
        Tabs->>Focus: read: attachments tab for this page
        Tabs-->>User: attachment matches, pinned first
    else narrower than lg
        Source->>Modal: page, pinned
        Modal-->>User: GROWI modal with path, name and matches
    end
```

**Key decisions**:
- **「すべて」の添付の一致ボタン (lg 以上)**: ボタンは `attachmentPreviewFocusAtom` に `{ pageId, tab: 'attachments', pinned: null }` を入れるだけにし、クリックを止めない。クリックは行に伝わり、既存の行のクリックでページが選ばれる (1.3)。再試行のボタンはクリックを行に伝えない (1.8)。取得中のボタンは `disabled` で押せない (1.9)
- **lg 未満**: 行のクリックは何もしないので、ボタンが自分で `attachmentHitsModalAtom` に `{ page, pinned: null }` を入れてモーダルを開く (2.8)。画面幅は `useDeviceLargerThanLg` で判定する
- **「添付ファイルのみ」の行**: lg 以上では `onPageSelected(親ページ)` と、`attachmentPreviewFocusAtom` への `{ pageId, tab: 'attachments', pinned: 行の AttachmentMatch }` を行う。lg 未満では `attachmentHitsModalAtom` に `{ page, pinned }` を入れる (2.9)
- **プレビューのタブ**: `AttachmentPreviewTabs` は、atom の `pageId` が自分のページと同じならその `tab` を、違えば既定のタブを使う。既定のタブは「すべて」では本文、「添付ファイルのみ」では「添付ファイルの一致」である (検索直後に `SearchPageBase` が先頭のページを選んだとき、行を選んだときと同じ見え方にするため)。タブを押すと、同じページの `pinned` を残したまま `tab` を書き換える。atom は検索が変わったとき (`resetKey`) に `SearchPage` が null に戻す
- **「添付ファイルのみ」の行の中のリンク (1.11)**: ファイル名は `/attachment/<attachmentId>` を新しいタブで開き、「添付先」は親ページを開く。どちらもクリックを行に伝えないので、行の選択やモーダルは起きない
- **選ばれた添付ファイルの行の強調 (「添付ファイルのみ」)**: atom の `pageId` が選択中のページと同じで `pinned` があればその添付ファイルの行、それ以外は選択中のページの最初の行を強調する
- **プレビューとモーダルの添付ヒット**: どちらも `useAttachmentHits` で取り、`summarizeAttachmentHits` で `pinned` を先頭にする (2.9)。`pinned` の添付ファイルが取得した添付ヒットに無ければ、`pinned` を先頭に足す

### 3. 「添付ファイルのみ」を対象にした検索

```mermaid
sequenceDiagram
    participant User
    participant SearchPage
    participant AttSearch as useSWRINFxAttachmentSearch
    participant Api as GET search facet attachments
    participant List as AttachmentResultList

    User->>SearchPage: choose Attachments only
    SearchPage->>SearchPage: resetKey changes, selection and preview clear
    SearchPage->>AttSearch: chunk 1
    AttSearch->>Api: q facet attachments limit offset
    alt primaryResultIncomplete
        Api-->>AttSearch: empty items and incomplete
        AttSearch-->>SearchPage: error, chunk not cached
        SearchPage->>User: failed to load more and Retry
    else ok
        Api-->>AttSearch: items with page data and attachmentHits
        AttSearch-->>SearchPage: pages
        SearchPage->>List: toAttachmentRows of pages
    end
    Note over SearchPage,AttSearch: next chunk only when the previous hitsCount equals limit
```

**Key decisions**:
- **行の作り方**: `toAttachmentRows(pages)` が、項目の順に、各項目の `meta.attachmentHits` を `attachmentId` ごとにまとめて行にする。行の位置と抜粋は、その添付ファイルで最初に出た (点数が最も高い) 添付ヒットのものにする。ほかの一致箇所の数は出さない (1.5)。上流はページごとの添付ヒットを打ち切って返すので、その数は正しく数えられないためである (research.md 7.9)。上流は添付ヒットを親ページごとにまとめて返すので、行は親ページごとに続けて並ぶ (ページの最上位の添付ヒットの順、その中は点数の順)。並びを説明する見出しは出さず、選べない並べ替えの操作の「関連度順」で示す (research.md 7.10)
- **続きの読み込みの判定 (上流 research.md 14.1)**: 前のまとまりの `meta.hitsCount` が `limit` に満たなければ終わりとする。上流の権限確認の窓は、どの `offset` でも添付ヒットの上位 200 件までで頭打ちになり、各要求が同じ範囲を見る (`collect-visible-attachment-hits.ts`)。そのため、短い応答の後に続きが出ることは無い。200 件より下位の添付ヒットには届かないが、これは上流の契約どおりである
- **失敗の扱い**: `meta.primaryResultIncomplete` が true の応答は、fetcher が例外にする。データとして返すと SWR がそのまとまりを保存してしまい、`setSize(size)` による読み直しで取り直されないためである。apiv1 の `{ ok: false }` (HTTP 200) は `apiGet` が例外にするので、同じ経路になる
- **1 回に読む件数**: `min(customize:showPageLimitationL, 200)`。上流が `limit` 201 以上を 400 で断るためである
- **検索語の渡し方**: apiv1 の `/_api/search` は `q` を 1 回 decode するので、ページ検索と同じく `encodeURIComponent(送る検索語)` を渡す
- **件数と並べ替え**: 応答に件数 (`total`) も所要時間 (`took`) も無いので、一覧の見出しは出さない。結果が空のときだけ既存の「0 件」の表示にする。上流は `sort` / `order` を適用しないので、並べ替えの操作は「関連度順」を示したまま選べない状態にする。「すべて」で選んだ並べ替えは保ったまま、表示だけを「関連度順」にする (3.4)
- **検索をもう一度実行したとき (3.7)**: `searchInvokedHandler` は、ページ検索の代わりに、この検索の `setSize(1)` と `mutate()` を呼ぶ。プレビューとモーダルの添付ヒットは Flow 1 と同じく `refreshAttachmentHits()` で取り直す
- **SWR のキー**: `['/search/attachments/infinite', 送る検索語, offset, { limit }]`。ページ検索のキー (`'/search/infinite'`) と分ける
- **プレビューとモーダルの添付ヒット**: 一覧の項目に入っている添付ヒットは使わず、Flow 1 と同じ方法で取り直す。20 ページの組は「添付ファイルのみ」のまとまりの項目から `groupPageIdsForAttachmentHits` で作る。要求が出るのは選んだページの組だけである (research.md 7.3)
- **改名・削除**: 「添付ファイルのみ」の行にはページの操作が無いので、一覧のまとまりを書き換える処理は持たない。プレビューのページの操作による改名・削除は、ページ検索のときと同じく `mutateSearching()` に任せる

### 4. 添付を含む作り直し

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> requested: start
    requested --> pagePhase: PUT accepted
    requested --> busyElsewhere: 409 rebuild_in_progress
    requested --> idle: PUT failed
    pagePhase --> attachmentPhase: FinishAddPage
    pagePhase --> failed: RebuildingFailed
    attachmentPhase --> attachmentPhase: AddAttachmentProgress
    attachmentPhase --> completed: FinishAddAttachment
    attachmentPhase --> failed: AttachmentRebuildingFailed
    busyElsewhere --> idle: FinishAddAttachment or AttachmentRebuildingFailed
    idle --> attachmentPhase: AddAttachmentProgress
    completed --> attachmentPhase: AddAttachmentProgress
    failed --> attachmentPhase: AddAttachmentProgress
    busyElsewhere --> attachmentPhase: AddAttachmentProgress
    completed --> requested: start
    failed --> requested: start
```

**Key decisions**:
- 「添付も対象にする」に印があるときは、`useAttachmentRebuild` が `PUT /_api/v3/search/indices` に `{ operation: 'rebuild', includeAttachments: true }` を送る。印が無いときは、既存の `useIndexManagement` の `rebuildIndices` をそのまま使う
- ページの段階の進み具合と完了は、既存の `useIndexManagement` がこれまでどおり表示する。添付の段階の進み具合は `AttachmentRebuildOption` が表示する
- 作り直しの操作は、既存の条件 (`isRebuildEnabled`) を満たし、かつ添付の作り直しが進行中 (`requested` / `pagePhase` / `attachmentPhase` / `busyElsewhere`) でないときだけ押せる。既存の hook は `FinishAddPage` で完了とするので、添付の段階が続く間に押せてしまうのを、この条件で防ぐ
- ページの段階が失敗すると、上流は `RebuildingFailed` に続けて、同じ文の `AttachmentRebuildingFailed` を送る。`RebuildingFailed` は既存の hook が通知するので、`useAttachmentRebuild` は `pagePhase` から `failed` に移るときに通知せず、その後に届く `AttachmentRebuildingFailed` も通知しない
- 409 `rebuild_in_progress` は、エラーではなく「作り直しが進行中です」を `toastWarning` で出し、`busyElsewhere` にする。進行中の作り直しの終わりのイベントは管理者用の socket で届くので、それを受けたら押せる状態に戻す
- 作り直しの失敗の理由: `AttachmentRebuildingFailed.error` は英語の文のまま、翻訳した前置き (「添付ファイルの作り直しに失敗しました」) の後に出す。理由コードへの変更は上流に求めない。管理者向けの表示で、文のままでも原因を追える
- この画面で始めていない作り直し (ほかのタブや、画面を読み込み直す前に始めたもの) も、添付の段階のイベントは管理者用の socket で届く。`idle` / `completed` / `failed` / `busyElsewhere` で `AddAttachmentProgress` を受けたら `attachmentPhase` に移り、進み具合を出して作り直しの操作を押せなくする (6.2)。その後は自分で始めたときと同じく、`FinishAddAttachment` で `completed`、`AttachmentRebuildingFailed` で `failed` に移る
- 進行中かどうかを問い合わせる API は無いので、ページの段階の途中で画面を読み込み直すと、添付の段階の最初のイベントが届くまでは進行中だと分からない。その間に押すと 409 で分かるので、追加の API は求めない

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 「すべて」「ページのみ」はページ単位で 1 行ずつ | SearchResultList (既存), SearchPage | `IPageWithSearchMeta[]` | 1 |
| 1.2 | 抜粋の横に添付の一致ボタン。名前を補助に示し、行の高さを変えない | AttachmentMatchButton, PageListItemL の `renderSnippetAside`, summarizeAttachmentHits | `AttachmentHitsState`, `AttachmentMatchSummary` | 1 |
| 1.3 | lg 以上で押すとページを選び、添付ファイルの一致を開く | AttachmentMatchButton, attachmentPreviewFocusAtom, AttachmentPreviewTabs | `AttachmentPreviewFocus` | 2 |
| 1.4 | 数は添付ファイルの数。上限に達したら「N件以上」 | summarizeAttachmentHits, AttachmentMatchButton | `AttachmentMatchSummary` | 1 |
| 1.5 | 「添付ファイルのみ」は添付ファイルごとに 1 行。複数の一致箇所を 1 行にまとめる | AttachmentResultList, AttachmentResultRow, toAttachmentRows, FileNameWithExtension, formatAttachmentHitLocation, fileFormatIcon, SnippetSegments | `AttachmentRow` | 3 |
| 1.6 | ページの一覧を先に出し、添付ヒットを後から付け足す | SearchPage, groupPageIdsForAttachmentHits, useAttachmentHits | `AttachmentHitsContext` | 1 |
| 1.7 | 続きのページも同じ方法で付け足す | groupPageIdsForAttachmentHits, useAttachmentHits | — | 1 |
| 1.8 | 取得の失敗はボタンの位置に再試行 | useAttachmentHits, AttachmentMatchButton | `AttachmentHitsState` (failed) | 1 |
| 1.9 | 取得中は押せない印。行の高さを変えない | AttachmentMatchButton | `AttachmentHitsState` (loading) | 1 |
| 1.10 | 「添付ファイルのみ」は選択のチェックボックスと一括操作を出さない | SearchPage, AttachmentResultList | — | 3 |
| 1.11 | 「添付ファイルのみ」の行のリンクと、キーボードでの選択 | AttachmentResultRow | — | 2 |
| 2.1 | 「添付ファイルの一致」のタブに数とともに添付ヒット | AttachmentPreviewTabs, AttachmentHitsPanel, SearchResultContent の `renderBody` | `AttachmentMatchSummary` | 2 |
| 2.2 | 名前・形式・大きさ・位置・抜粋・開く手段 | AttachmentHitItem, formatAttachmentHitLocation, fileFormatIcon, SnippetSegments | `AttachmentHitItemProps` | — |
| 2.3 | 既存の添付ビューアで開く | AttachmentHitItem | `/attachment/<attachmentId>` | — |
| 2.4 | 最上位を最初に示し、残りにも到達できる | AttachmentHitsPanel, summarizeAttachmentHits | — | 2 |
| 2.5 | ヒットが無ければ 0 件のタブを選べない状態で出す | AttachmentPreviewTabs | `AttachmentHitsState` | — |
| 2.6 | 取得中はタブを選べない状態で出す | AttachmentPreviewTabs | `AttachmentHitsState` (loading) | — |
| 2.7 | 失敗はタブに示し、開くと理由と再試行 | AttachmentPreviewTabs, AttachmentHitsPanel | `AttachmentHitsState` (failed) | — |
| 2.8 | lg 未満はページの操作を持たない GROWI のモーダル | AttachmentHitsModal, attachmentHitsModalAtom, AttachmentMatchButton | `AttachmentHitsModalState` | 2 |
| 2.9 | 「添付ファイルのみ」で行を選ぶと親ページのプレビューかモーダル。選んだものを最初に | AttachmentResultRow, attachmentPreviewFocusAtom, attachmentHitsModalAtom, summarizeAttachmentHits | `AttachmentMatch` (pinned) | 2, 3 |
| 2.10 | 本文に切り替えると、検索語の一致箇所が見える | AttachmentPreviewTabs, `useKeywordRescroll` (既存) | — | — |
| 3.1 | 検索対象のドロップダウン。lg 未満は 1 行の幅いっぱい | SearchTargetDropdown, SearchControl の `leadingControl` | `SearchTarget` | — |
| 3.2 | 既定は「すべて」 | SearchPage (state の初期値) | `SearchTarget` | — |
| 3.3 | 「すべて」は従来の検索に添付ヒットを補足 | SearchPage, useSWRINFxSearch (既存), useAttachmentHits | — | 1 |
| 3.4 | 「添付ファイルのみ」は添付ファイルごと。並べ替えは「関連度順」のまま選べず、件数を示さない | SearchPage, useSWRINFxAttachmentSearch, AttachmentResultList, SortControl の `disabled` | `IFacetedSearchResult` | 3 |
| 3.5 | 機能が無効なら切り替えも取得もしない | SearchPage, isAttachmentFullTextSearchEnabledAtom | — | — |
| 3.6 | 「ページのみ」は添付ヒットを取得しない | SearchPage | — | — |
| 3.7 | 同じ検索の再実行で、添付ヒットと「添付ファイルのみ」の結果も取り直す | SearchPage, refreshAttachmentHits, useSWRINFxAttachmentSearch | — | 1, 3 |
| 3.8 | xl 以上の絞り込みと検索範囲を 1 つのドロップダウンにまとめる | SearchControl, SearchFilterDropdown, SearchFilterChips | — | — |
| 3.9 | 機能の有効/無効によらない見た目の調整 (一覧の語の一致の印、操作の高さと角、並べ替えの幅、折り返しの間、ドロワーの開閉ボタンとの間、一覧と行の余白と枠線) | SearchPageBase, SearchControl, SortControl, PageListItemL | — | — |
| 4.1 | 機能が有効なら再抽出ボタンを出す | ReextractButton, PageAttachmentList, ui Attachment の `additionalActions` | — | — |
| 4.2 | 結果を toast で知らせる | ReextractButton, useAttachmentReextract | `ReextractResult` | — |
| 4.3 | 失敗の種類か理由を示す | ReextractButton | `ReextractResult` | — |
| 4.4 | 機能が無効ならボタンを出さない | PageAttachmentList, isAttachmentFullTextSearchEnabledAtom | — | — |
| 5.1 | 4 つの設定を閲覧・編集・保存 | AttachmentSearchSettings, useSWRxAttachmentSearchConfig | `AttachmentSearchConfig` | — |
| 5.2 | 保存で機能が無効から有効に変わったら作り直しの案内 | AttachmentSearchSettings, shouldShowReindexGuidance | — | — |
| 5.3 | 形式の誤りを欄に示し保存を止める | AttachmentSearchSettings, validateConfigForm | `ConfigFormErrors` | — |
| 5.4 | 管理者以外を遮断 | 既存の管理画面の権限制御、上流の `adminRequired` | — | — |
| 5.5 | トークンの値を出さない、空なら変えない、削除は別操作 | AttachmentSearchSettings, buildConfigUpdate | `AttachmentSearchConfigUpdate` | — |
| 5.6 | 環境変数で固定なら読み取り専用 | AttachmentSearchSettings | `useOnlyEnvVars` | — |
| 6.1 | 「添付も対象にする」を既定 ON で出す | AttachmentRebuildOption, ElasticsearchManagement | — | 4 |
| 6.2 | 処理済み件数と総件数を出す | 既存の進み具合 (ページ), AttachmentRebuildOption (添付) | `AttachmentRebuildState` | 4 |
| 6.3 | 機能が無効なら選択を出さない | ElasticsearchManagement, useSWRxAttachmentSearchConfig | `isAttachmentFullTextSearchEnabled` | — |
| 6.4 | 失敗を表示し、押せる状態に戻す | useAttachmentRebuild, attachmentRebuildReducer | `AttachmentRebuildState` | 4 |
| 6.5 | 409 なら進行中と表示し、始めない | useAttachmentRebuild | — | 4 |
| 7.1 | 失敗の件数と最近の数件を一覧で出す | AttachmentExtractionFailures, useSWRxAttachmentExtractionFailures | `ExtractionFailureEntry` | — |
| 7.2 | 機能が無効なら出さない | ElasticsearchManagementPage, AttachmentExtractionFailures, useSWRxAttachmentSearchConfig | `isAttachmentFullTextSearchEnabled` | — |
| 7.3 | 取得の失敗を示し、他を妨げない | AttachmentExtractionFailures | — | — |

## Components and Interfaces

### Summary

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| isAttachmentFullTextSearchEnabledAtom | State | 機能が有効かどうか (管理画面の外) | 3.5, 4.1, 4.4 | SSR prop (P0) | State |
| attachmentPreviewFocusAtom / attachmentHitsModalAtom | State | プレビューのタブとピン留め、モーダルの中身 | 1.3, 2.8, 2.9 | — | State |
| useAttachmentHits | Hook | 1 ページ分の添付ヒットの状態 | 1.2, 1.6, 1.7, 1.8, 1.9, 2.1, 2.6, 2.7, 3.7 | GET search attachments (P0) | Service, State |
| groupPageIdsForAttachmentHits | Util | 20 ページの組 | 1.6, 1.7, 2.9 | — | Service |
| summarizeAttachmentHits / toAttachmentRows | Util | 添付ファイルごとのまとめ、数、「以上」、ピン留め | 1.2, 1.4, 1.5, 2.1, 2.4, 2.9 | — | Service |
| useSWRINFxAttachmentSearch | Hook | 添付だけの検索の無限読み込み | 1.5, 3.4, 3.7 | GET search facet=attachments (P0) | Service |
| mergeInfiniteAttachmentSearchResult | Util | 添付だけの検索のまとまりを 1 つに | 1.5, 3.4 | — | Service |
| SearchTargetDropdown | UI | 検索対象の選択 | 3.1, 3.2 | — | — |
| SearchFilterDropdown | UI (features/search) | 絞り込みと検索範囲のドロップダウン | 3.8 | SearchFilterPanel (P0) | — |
| AttachmentMatchButton | UI | 行の添付の一致ボタン | 1.2, 1.3, 1.4, 1.8, 1.9, 2.8 | useAttachmentHits (P0) | — |
| AttachmentPreviewTabs / AttachmentHitsPanel | UI | プレビューのタブと添付の一致 | 2.1, 2.4, 2.5, 2.6, 2.7, 2.9, 2.10 | useAttachmentHits (P0) | — |
| AttachmentHitsModal | UI | lg 未満の添付の一致 | 2.8, 2.9 | useAttachmentHits (P0) | — |
| AttachmentResultList / AttachmentResultRow | UI | 「添付ファイルのみ」の一覧 | 1.5, 1.10, 1.11, 2.9, 3.4 | — | — |
| AttachmentHitItem / SnippetSegments / FileNameWithExtension | UI | 添付の一致 1 件 | 1.5, 2.2, 2.3 | — | — |
| ReextractButton / useAttachmentReextract | UI / Hook | 再抽出と結果の通知 | 4.1, 4.2, 4.3 | POST reextract (P0) | Service |
| AttachmentSearchSettings / useSWRxAttachmentSearchConfig | UI / Hook | 設定の欄 | 5.1, 5.2, 5.3, 5.5, 5.6 | admin config (P0) | Service |
| AttachmentExtractionFailures | UI | 抽出の失敗の表 | 7.1, 7.2, 7.3 | admin failures (P0) | — |
| AttachmentRebuildOption / useAttachmentRebuild | UI / Hook | 添付を含む作り直し | 6.1, 6.2, 6.4, 6.5 | PUT search indices (P0), admin socket (P0) | Service, Event, State |

### State

#### isAttachmentFullTextSearchEnabledAtom

| Field | Detail |
|-------|--------|
| Intent | 機能が有効かどうかを、検索結果画面と添付ファイル一覧の判定に使う |
| Requirements | 3.5, 4.1, 4.4 |

**Responsibilities & Constraints**
- `atom<boolean>(false)`。既存の `isSearchServiceConfiguredAtom` と同じファイルに置く
- `basic-layout-page/hydrate.ts` で、`searchConfig?.isAttachmentFullTextSearchEnabled ?? false` を入れる (SSR prop は optional なので、無い経路では false にする)
- 値はページを読み込んだ時点のもの。管理画面で設定を保存しても、ほかのタブの利用者には次にページを読み込むまで反映しない (要件はその場の反映を求めていない)

**Contracts**: State [x]

##### State Management
- 管理画面 (設定・作り直しの選択・失敗の区画) はこの atom を読まない。保存した直後の状態をその場で反映するため、設定の取得 API の `config.isAttachmentFullTextSearchEnabled` を使う (下の AttachmentSearchSettings)

#### attachmentPreviewFocusAtom / attachmentHitsModalAtom

```typescript
// features/search-attachments/client/states

export type AttachmentPreviewFocus = {
  readonly pageId: string;
  readonly tab: 'body' | 'attachments';
  // "Attachments only": the attachment picked in the list, shown first
  readonly pinned: AttachmentMatch | null;
};
export const attachmentPreviewFocusAtom = atom<AttachmentPreviewFocus | null>(null);

export type AttachmentHitsModalState = {
  readonly page: IPageWithSearchMeta;
  readonly pinned: AttachmentMatch | null;
};
export const attachmentHitsModalAtom = atom<AttachmentHitsModalState | null>(null);
```

- `attachmentPreviewFocusAtom` は、プレビューがどのページで、どのタブを、どの添付ファイルを先頭にして出すかを表す。`SearchResultContent` はページごとに作り直されるので、この情報はその外 (atom) に、ページ ID 付きで置く。`pageId` が選択中のページと違えば無視するので、ページの選択が変わっても消し忘れが表示に出ない
- 書き手は、添付の一致ボタン、「添付ファイルのみ」の行、プレビューのタブ、`SearchPage` (`resetKey` が変わったときに null に戻す) だけである
- `attachmentHitsModalAtom` が null でないとき、`AttachmentHitsModal` が開く。閉じると null に戻す

**Contracts**: State [x]

### 検索結果画面

#### 共通の型

```typescript
// features/search-attachments/client/interfaces.ts (exported via index.ts where noted)

export type SearchTarget = 'all' | 'pages' | 'attachments'; // exported

// What useAttachmentHits needs to fetch the hits of a page (exported)
export type AttachmentHitsContext = {
  readonly query: string; // the query string sent to the page search (createSearchQuery)
  readonly groupOf: ReadonlyMap<string, readonly string[]>; // pageId -> its group of <= 20 ids
};

export type AttachmentHitsState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly hits: readonly IAttachmentHit[] }
  | { readonly status: 'failed'; readonly retry: () => void }
  // 503 feature_disabled, or the page belongs to no group
  | { readonly status: 'unavailable' };

// The hits of one attachment, folded into one entry
export type AttachmentMatch = {
  readonly attachmentId: string;
  readonly pageId: string;
  readonly best: IAttachmentHit;     // the first (highest-scored) hit of this attachment
};
```

#### groupPageIdsForAttachmentHits

```typescript
export const ATTACHMENT_HITS_GROUP_SIZE = 20;

export function groupPageIdsForAttachmentHits(
  chunks: readonly (readonly IPageWithSearchMeta[])[],
  groupSize?: number, // default ATTACHMENT_HITS_GROUP_SIZE
): ReadonlyMap<string, readonly string[]>;
```
- Preconditions: `chunks` は `useSWRInfinite` のまとまりの順。ページ検索のまとまりにも、「添付ファイルのみ」のまとまりにも使う
- Postconditions: 各ページ ID は 1 つの組だけに属する。組はまとまりの中で先頭から `groupSize` 件ずつ。前のまとまりに出たページ ID は後のまとまりで数えない
- Invariants: あるまとまりの組は、後ろにまとまりが増えても変わらない

#### summarizeAttachmentHits / toAttachmentRows

```typescript
// Pure, in utils/summarize-attachment-hits.ts
export type AttachmentMatchSummary = {
  readonly matches: readonly AttachmentMatch[]; // pinned first, then by each attachment's first hit
  readonly count: number;                       // matches.length
  readonly isLowerBound: boolean;               // more attachments may match than shown
};

export function foldAttachmentHits(
  hits: readonly IAttachmentHit[],
): AttachmentMatch[];

export function summarizeAttachmentHits(
  hits: readonly IAttachmentHit[],
  options: {
    readonly perPageLimit: number;            // ATTACHMENT_HITS_PER_PAGE
    readonly pinned?: AttachmentMatch | null; // shown first; added when missing from hits
  },
): AttachmentMatchSummary;

// Pure, in utils/to-attachment-rows.ts
export type AttachmentRow = AttachmentMatch & {
  readonly page: IPageWithSearchMeta; // the parent page item of facet=attachments
};
export function toAttachmentRows(
  pages: readonly IPageWithSearchMeta[],
): AttachmentRow[];
```
- `foldAttachmentHits`: `attachmentId` ごとにまとめ、添付ファイルの並びは、各添付ファイルの最初の添付ヒットが出た順 (サーバの順) にする
- `summarizeAttachmentHits`:
  - `isLowerBound` は `hits.length >= perPageLimit`。上流は 1 ページあたり点数の高い順に `perPageLimit` 件までしか返さないので、上限まで届いていれば、ほかの添付ファイルも一致している可能性がある (1.4)。同じ添付ファイルの一致箇所だけで上限に届くこともあり、そのときは「1件以上」になる
  - `pinned` があれば、`hits` の中の同じ添付ファイルを先頭に移す。`hits` に無ければ `pinned` を先頭に足し、`count` に含める
- `toAttachmentRows`: 項目の順に `foldAttachmentHits(page.meta?.attachmentHits ?? [])` を並べ、各行に親ページの項目を付ける。添付ヒットの無い項目は行を作らない

#### useAttachmentHits

| Field | Detail |
|-------|--------|
| Intent | 1 ページ分の添付ヒットの状態を返す |
| Requirements | 1.2, 1.6, 1.7, 1.8, 1.9, 2.1, 2.6, 2.7, 3.7 |

```typescript
export function useAttachmentHits(
  context: AttachmentHitsContext,
  pageId: string,
): AttachmentHitsState;
```
- `groupOf` からページの組を引き、無ければ `unavailable`。あれば `useSWR(['/search/attachments', query, group], fetcher, options)` で取り、`enrichments[pageId]?.attachmentHits ?? []` を `loaded` で返す。取得中は `loading`。エラーのコードが `feature_disabled` なら `unavailable`、それ以外のエラーは `failed` (`retry` はその組のキーの `mutate()`)
- fetcher は `apiv3Get('/search/attachments', { q: query, pageIds: group.join(',') })`
- SWR の設定は Flow 1 のとおり

```typescript
// Drops every cached group and starts refetching the mounted ones; does not wait for them (Flow 1)
export function refreshAttachmentHits(): Promise<void>;
```
- SWR の `mutate(key の先頭が '/search/attachments' のもの, undefined)`。値を消してから、描画中の行とプレビューの組だけを取り直す。取り直す間は `loading` の表示になる

**Dependencies**
- Outbound: `GET /_api/v3/search/attachments` — 添付ヒット (P0)

**Contracts**: Service [x] / State [x]

#### useSWRINFxAttachmentSearch

| Field | Detail |
|-------|--------|
| Intent | 「添付ファイルのみ」の検索を無限読み込みする |
| Requirements | 1.5, 3.4, 3.7 |

```typescript
export function useSWRINFxAttachmentSearch(
  query: string | null, // the query string sent to the page search; null = do not search
  limit: number,         // already capped to 200 by the caller
): SWRInfiniteResponse<IFacetedSearchResult, Error>;

// Pure, in utils/attachment-search-infinite-key.ts
export function getAttachmentSearchInfiniteKey(
  pageIndex: number,
  previous: IFacetedSearchResult | null,
  query: string | null,
  limit: number,
): readonly ['/search/attachments/infinite', string, number, { readonly limit: number }] | null;

// Pure, in utils/merge-infinite-attachment-search-result.ts
export type MergedAttachmentSearchResult = {
  readonly pages: IPageWithSearchMeta[];
  readonly isEmpty: boolean;       // the first chunk has arrived and every chunk is empty
  readonly isReachingEnd: boolean; // the last chunk's hitsCount < limit
};
export function mergeInfiniteAttachmentSearchResult(
  chunks: readonly IFacetedSearchResult[] | undefined,
  limit: number,
): MergedAttachmentSearchResult;
```
- キーは `query` が空なら null。前のまとまりの `meta.hitsCount < limit` なら null
- fetcher は `apiGet('/search', { q: encodeURIComponent(query), facet: 'attachments', limit, offset })`。`meta.primaryResultIncomplete` が true なら例外 (`AttachmentSearchIncompleteError`)
- SWR の設定は `useSWRINFxSearch` と同じ (`revalidateFirstPage: false`、`revalidateOnFocus: false`)
- 統合は `mergeInfiniteSearchResult` を使わない。`total` が null で、そのまま使うと終わりと判定されてしまうためである。重複するページは最初に出たほうだけを残す

**Dependencies**
- Outbound: `GET /_api/search?facet=attachments` (P0)

**Contracts**: Service [x]

#### SearchPage の変更

**Responsibilities & Constraints**
- `const [target, setTarget] = useState<SearchTarget>('all')` (3.2)。機能が無効なら常に `'pages'` として扱い、ドロップダウンを出さない (3.5)
- ページ検索の `useSWRINFxSearch` と `useSWRINFxAttachmentSearch` の両方を呼び、使わないほうにはキーが null になる引数 (検索語 null) を渡す。「すべて」と「ページのみ」はどちらもページ検索を使い、同じキーなので、2 つの間の切り替えではページ検索を取り直さない
- `resetKey` に `target === 'attachments'` を含める (target そのものではない)。「すべて」と「ページのみ」の切り替えでは一覧が同じなので、選択とプレビューを消さない。「添付ファイルのみ」との切り替えでは消す
- `resetKey` が変わったら `attachmentPreviewFocusAtom` と `attachmentHitsModalAtom` を null に戻す
- 「送る検索語」は `createSearchQuery(keyword, filters, includeTrashPages, includeUserPages)` で作り、ページ検索の hook の中と同じ値にする。`AttachmentHitsContext` の `groupOf` は、「すべて」ではページ検索のまとまりから、「添付ファイルのみ」ではそのまとまりの項目から `groupPageIdsForAttachmentHits` で作り、まとまりが変わったときだけ作り直す
- 検索対象ごとの組み立て:

  | | すべて | ページのみ | 添付ファイルのみ |
  |---|---|---|---|
  | 一覧 | `SearchResultList` (既存) | `SearchResultList` (既存) | `renderResultList` に `AttachmentResultList` |
  | `renderRowAside` | `AttachmentMatchButton` を描く関数 (`context` が変わったときだけ作り直す) | 渡さない | — |
  | `renderPreviewBody` | `AttachmentPreviewTabs` (既定のタブは本文) | 渡さない | `AttachmentPreviewTabs` (既定のタブは「添付ファイルの一致」) |
  | `AttachmentHitsModal` | 置く | 置かない | 置く |
  | 見出し | 従来の件数と所要時間 | 従来の件数と所要時間 | 出さない。空なら従来の「0 件」 |
  | 並べ替え | 従来どおり | 従来どおり | 「関連度順」を表示し、選べない (`isSortDisabled`) |
  | 一括操作 (`extraControls` / `collapseContents`) | 従来どおり | 従来どおり | 渡さない (1.10) |
  | 添付ヒットの要求 | 描画された行の組と、選んだページの組 | 出さない (3.6) | 選んだページの組だけ |

- `searchInvokedHandler` は、選んでいる対象の検索 (ページ検索か添付だけの検索) の `setSize(1)` と `mutate()` に続けて、次の 3 つを行う (3.7)
  - `refreshAttachmentHits()` を呼ぶ
  - 選んでいない側の検索の、読み込み済みのまとまりを `mutate((key) => Array.isArray(key) && key[0] === <その検索のキーの先頭>, undefined, { revalidate: false })` で消す (キーの先頭は `'/search/infinite'` か `'/search/attachments/infinite'`)。選んでいない側の hook はキーが null で `mutate()` が効かず、`revalidateFirstPage: false` なので、値を残すと、後で対象を切り替えたときに再実行の前の一覧が出たままになる。この filtered `mutate` は `$inf$` で始まるキー (まとまりを束ねた値と重複抑止の印) を対象にしないため、続けて `mutate(unstable_serialize(<その検索の getKey>), undefined)` (`swr/infinite`) でその検索の束ねた値も消す。ページ検索側の getKey は `stores/search.tsx` の `getSearchInfiniteKey` と `toSearchInfiniteConfigurations` で hook と同じものを組み立てる。この getKey は描画時の検索語ではなく、ハンドラーがこれから設定する `q` と設定から組み立てる (描画時の値を使うと、検索語を変えたときに前の検索語の値を消してしまう)。検索語が空でキーが null のときは消さない
  - `attachmentPreviewFocusAtom` の `pinned` を null にする。同じ検索語では `resetKey` が変わらないので、残すと、すでに無い添付ファイルが先頭に出続けることがある
- `SearchControl` の `leadingControl` に `SearchTargetDropdown` を渡す (3.1)

#### SearchPageBase / SearchResultList / PageListItemL / SearchResultContent / SearchControl / SortControl の変更

```typescript
// SearchPageBase (new optional props)
type SearchPageBaseSlots = {
  // Rendered beside each PageListItemL snippet
  readonly renderRowAside?: (page: IPageWithSearchMeta) => ReactNode; // passed through to PageListItemL.renderSnippetAside
  // Wraps the preview body of the selected page
  readonly renderPreviewBody?: (page: IPageWithSearchMeta, body: ReactNode) => ReactNode;
  // Replaces SearchResultList; checkbox selection is not wired when present
  readonly renderResultList?: (props: {
    readonly pages: IPageWithSearchMeta[];
    readonly scrollElement: HTMLElement | null;
    readonly selectedPageId: string | undefined;
    readonly onPageSelected: (page: IPageWithSearchMeta) => void;
  }) => ReactNode;
};

// PageListItemL (page: the row's existing `page` prop type)
type PageListItemLSlot = { readonly renderSnippetAside?: (page: Props['page']) => ReactNode };

// SearchResultContent
type SearchResultContentSlot = { readonly renderBody?: (body: ReactNode) => ReactNode };

// SearchControl
type SearchControlSlots = {
  readonly leadingControl?: ReactNode;
  readonly isSortDisabled?: boolean;
};

// SortControl
type SortControlProps = { /* existing */ readonly disabled?: boolean };
```

**Responsibilities & Constraints**
- 差し込み口を渡さないときは、どの部品も今と同じ DOM を描く (`SearchControl` の 3.8 の変更を除く)
- `SearchPageBase`: `renderResultList` があれば `SearchResultList` の代わりにそれを `InfiniteScroll` の中に描く。選んだページの持ち方、検索が変わったときに先頭のページを選ぶ動き、プレビューの描き方は変えない。`renderRowAside` は `SearchResultList` へ、`renderPreviewBody` は `SearchResultContent` の `renderBody` へ (選んだページを閉じ込めて) 渡す
- `PageListItemL`: 抜粋の `Clamp` とその右の `renderSnippetAside(page)` の要素を横並び (`d-flex`、抜粋が伸び、横の要素は縮まない) にする。`renderSnippetAside` が渡されたときは、抜粋の欄の高さを 2 行分に固定する (`min-height` を 2 行の高さにする)。ほとんどの行は添付ヒットが無く、取得の後にボタンが消えて抜粋の幅が広がるので、高さを固定しないと 2 行で折り返していた抜粋が 1 行に収まって行が縮む。横の要素の高さは 2 行を超えないので、ボタンの有無と取得の前後で行の高さは変わらない (1.2 / 1.9)
- `renderRowAside` / `renderSnippetAside` は要素ではなく関数で渡す。`PageListItemL` は `memo` され、`SearchResultList` は行に渡す関数を同じ参照に保っている (`SearchPageBase.rerender.spec.tsx`)。行ごとに新しい要素を渡すと、描画のたびにすべての行が描き直されるためである。`SearchPage` は `renderRowAside` を `AttachmentHitsContext` が変わったときだけ作り直す。`groupOf` は続きを読み込むたびに作り直すので、そのたびに描画中の行 (見えている行と前後 5 行) が 1 回描き直される。50 件の読み込みにつき 1 回で、ボタンは SWR の値を使い回して要求を出さないので、この費用を受け入れる。`groupOf` を atom などで行の外から渡して描き直しを避けることもできるが、共有の状態と、検索が変わったときにそれを戻す処理が増える。プレビューの切り替えとチェックボックスの操作では、これまでどおりほかの行を描き直さない
- `SearchResultContent`: 本文の入れ物 (`search-result-content-body-container`) を `renderBody` に渡し、返した要素をその位置 (パスの表示の下) に描く。本文の入れ物の ref は変えない。`renderBody` の有無が変わると (「すべて」と「ページのみ」の切り替え) 本文の DOM が作り直されるので、`useKeywordRescroll` の `key` にページ ID と `renderBody` の有無の両方を入れ、新しい要素を監視し直させる (2.10)
- `SearchControl`: `leadingControl` を操作の列の先頭に置く。lg 未満ではその行を 1 行の幅いっぱい (`col-12 col-lg-auto`、`flex-wrap`。`w-100` は `!important` で lg 以上にも効くため使わない) にし、ほかの操作を次の行に送る (3.1)。`isSortDisabled` のときは、選ばれている並べ替えを変えずに、`SortControl` に関連度順 (`SORT_AXIS.RELATION_SCORE` / `SORT_ORDER.DESC`) と `disabled` を渡す
- `SortControl`: `disabled` のとき、並べ替えの操作を押せない状態で表示する (3.4)

#### SearchFilterDropdown (3.8)

```typescript
type SearchFilterDropdownProps = {
  readonly filters: SearchFilterState;
  readonly onFiltersChange: (filters: SearchFilterState) => void;
  readonly disableUserPages?: boolean;
  readonly includeUserPages: boolean;
  readonly includeTrashPages: boolean;
  readonly onIncludeUserPagesChange: (include: boolean) => void;
  readonly onIncludeTrashPagesChange: (include: boolean) => void;
};
```
- xl 以上で、今の 2 つのチェックボックスと、下に開く絞り込みの欄の代わりに出す。xl 未満はアイコンだけのボタンで今の `SearchOptionModal` を開き、モーダルの中身は変えない。lg 以上 xl 未満もアイコンだけのボタンにする。機能の有効/無効によらず同じ形にする (有効なときだけ形を変えると、検索条件の欄を 2 通り保つことになるため)
- ボタンには「フィルター」と、効いている条件の数を出す。数は、作成者・更新者・タグ・グループの値の数に、含める検索範囲の数を足したもの。0 なら数を出さない
- ドロップダウンの中は、既存の `SearchFilterPanel`、区切り、検索範囲の 2 つのチェックボックス (`disableUserPages` なら `/user` は出さない)。条件の行から外したときに食い違わないよう、2 つとも `checked` で state につなぐ (今の `/user` は `defaultChecked`)。中身は今と同じく、最初に開くまで描かない。値を変えるとすぐに検索し直す今の動きと文言も変えない
- reactstrap の `Dropdown` を使う。中の入力欄や候補の一覧を操作しても閉じない。外を押すと閉じ、フォーカスは動かさない (押した先から奪わないため)。Esc でも閉じ、このときだけフォーカスをボタンに戻す。`Dropdown` は入力欄にフォーカスがあると Esc を無視するので、中身を包む要素の `onKeyDown` で処理する。候補やグループの一覧が開いているとき (フォーカスのある要素の `aria-expanded` が `true`) の Esc は、その一覧だけを閉じる
- 幅は左の区画に収める。グループの一覧が切れないように、メニュー自体には `overflow` を付けない
- 閉じていると検索範囲の選択が見えなくなるので、`SearchFilterChips` の行に「/user 下も含む」「/trash 下も含む」も出し、そこから外せるようにする。条件の行は今と同じく画面幅によらず出す。`SearchFilterChips` に `includeUserPages` / `includeTrashPages` / `onIncludeUserPagesChange` / `onIncludeTrashPagesChange` / `onClearAll` を足し、行を出すかどうかとフォーカスの移し先は、絞り込みと検索範囲の両方が空かどうかで決める
- 「すべてクリア」は `onClearAll` を 1 回だけ呼ぶ。`SearchControl` は絞り込みと検索範囲の state を空にし、`invokeSearch` を、3 つとも空にした値で 1 回だけ呼ぶ。項目ごとの処理を続けて呼ぶと、後の呼び出しが描画の時点の古い値で検索し、消した条件が戻るためである
- 画面案の細部のうち、作成者とタグの選択欄の形は採らない。画面案は代わりの絵で、既存の `SearchFilterPanel` の入力欄 (複数の値を選べる) をそのまま使う

#### SearchTargetDropdown

| Field | Detail |
|-------|--------|
| Intent | 検索対象を「すべて」「ページのみ」「添付ファイルのみ」から選ぶ |
| Requirements | 3.1, 3.2 |

```typescript
type SearchTargetDropdownProps = {
  readonly value: SearchTarget;
  readonly onChange: (next: SearchTarget) => void;
};
```
- reactstrap の `Dropdown`。ボタンには「検索対象: {選んでいる対象}」を出し、長い名前は省略する。キーボードで選べる

#### AttachmentMatchButton

| Field | Detail |
|-------|--------|
| Intent | 行の抜粋の横に、添付の一致の数のボタン・取得中の印・再試行を出す |
| Requirements | 1.2, 1.3, 1.4, 1.8, 1.9, 2.8 |

```typescript
type AttachmentMatchButtonProps = {
  readonly page: IPageWithSearchMeta;
  readonly context: AttachmentHitsContext;
};
```

**Responsibilities & Constraints**
- `useAttachmentHits(context, page.data._id)` の状態で表示を分ける

  | 状態 | 表示 |
  |---|---|
  | `loading` | 添付のアイコンと読み込み中の印の、押せないボタン (`disabled`)。aria-label は「添付ファイルの一致を確認しています」(1.9) |
  | `loaded` で 0 件 / `unavailable` | 何も出さない |
  | `loaded` で 1 件以上 | 添付のアイコンと数を強調の印付きで出すボタン。数は `summarizeAttachmentHits` の `count` で、`isLowerBound` なら「N件以上」の形 (各言語の文言)。`title` と aria-label に「添付ファイルの一致 N 件」と添付ファイルの名前の一覧を入れる (1.2 / 1.4) |
  | `failed` | 警告のアイコンと「再試行」のボタン。押すと `retry()`。クリックを行に伝えない (1.8) |

- 数のボタンを押すと、lg 以上では `attachmentPreviewFocusAtom` に `{ pageId, tab: 'attachments', pinned: null }` を入れ、クリックを行に伝えてページを選ばせる (1.3)。lg 未満では `attachmentHitsModalAtom` に `{ page, pinned: null }` を入れる (2.8)
- 名前の一覧は reactstrap の `Tooltip` を使わず、`title` 属性にする (`useId()` を `target` に渡す落とし穴を避け、行の高さにも影響しない)

#### AttachmentPreviewTabs / AttachmentHitsPanel

| Field | Detail |
|-------|--------|
| Intent | プレビューに「本文」と「添付ファイルの一致」のタブを出し、添付の一致を表示する |
| Requirements | 2.1, 2.4, 2.5, 2.6, 2.7, 2.9, 2.10 |

```typescript
type AttachmentPreviewTabsProps = {
  readonly page: IPageWithSearchMeta;
  readonly body: ReactNode; // the preview body from SearchResultContent
  readonly context: AttachmentHitsContext;
  readonly defaultTab: 'body' | 'attachments';
};

type AttachmentHitsPanelProps = {
  readonly state: AttachmentHitsState;
  readonly pinned: AttachmentMatch | null;
};
```

**Responsibilities & Constraints**
- タブの列は常に出し、「本文」のタブは常にある。「添付ファイルの一致」のタブは状態で変える

  タブの有無と数は、取得した添付ヒットに `pinned` を足した後の `summarizeAttachmentHits` の結果で決める (以下「まとめた数」)。「添付ファイルのみ」で選んだ添付ファイルは、取り直した結果が空でも `pinned` として数に入るので、タブが消えない (2.9)

  | 状態 | 「添付ファイルの一致」のタブ | タブを開いたときの内容 (`AttachmentHitsPanel`) |
  |---|---|---|
  | `loading` | 読み込み中の印を付け、押して選ぶことはできない (`aria-disabled`) (2.6) | 取得中の表示。`pinned` があれば、その 1 件を先に出す |
  | `loaded` で、まとめた数が 0 | 数を 0 として灰色のバッジで付け、押して選ぶことはできない (`aria-disabled`) (2.5) | — |
  | `unavailable` で、まとめた数が 0 | 出さない (機能が無効のときなど、添付ヒットを取りに行かない状態) | — |
  | `loaded` / `unavailable` で、まとめた数が 1 以上 | まとめた数を付ける (1.4 と同じ示し方) (2.1) | 添付ファイルごとに `AttachmentHitItem`。`pinned` を先頭に、残りはサーバの順 (2.4 / 2.9) |
  | `failed` | 警告のアイコンを付け、タブの名前を「添付ファイルの一致を確認できませんでした」にする (2.7) | 取得できなかった理由 (`failed_reason`) と再試行の操作 (2.7)。`pinned` があれば、その 1 件を先に出す |

- 開いているタブは、`attachmentPreviewFocusAtom` の `pageId` が自分のページならその `tab`、違えば `defaultTab`。開くはずのタブが取得中なら、そのタブを開いた状態で取得中の表示を出す (タブを押して選べないのは、ほかのタブから移るときだけである)。開くはずのタブが選べない状態 (`loaded` でまとめた数が 0) か出さない状態なら、本文を出す
- 本文は、「添付ファイルの一致」を開いている間も外さず、大きさを保ったまま見えなくする (2.10)。部品の一番外側を `flex-expand-vert`、タブの列の下の領域を `flex-expand-vert position-relative` にして、残りの高さを占めさせる。この 3 段の要素には `min-height: 0` も付ける (`flex-expand-vert` は付けないので、無いと本文の高さまで伸び、本文の入れ物がスクロールしなくなる)。受け取った本文は `flex-expand-vert` の要素で包み、隠すときはこの要素に `visibility: hidden` を付ける (子に引き継がれる)。本文の入れ物は今と同じく自分でスクロールする。`AttachmentHitsPanel` は同じ領域に `position-absolute top-0 start-0 w-100 h-100 overflow-y-auto` で重ねる。`display: none` (Bootstrap のタブの標準の隠し方) は使わない
  - `useKeywordRescroll` は、本文が描かれた後に位置を測って一致箇所までスクロールする。`display: none` では位置がすべて 0 になってスクロールせず、後で本文を開いても DOM が変わらないので、やり直しも起きない。大きさが保たれていれば、隠れている間にスクロールが済み、開いたときに一致箇所が見える。自分でスクロールした位置も保たれる
  - `visibility: hidden` の要素は、フォーカスも支援技術の読み上げも受けない
- 添付ヒットを取りに行く間は、取得中から結果まで「添付ファイルの一致」のタブを出し続けるので、取得の前後でタブが出たり消えたりしない
- 選べないタブ (取得中と 0 件) は、Bootstrap の `disabled` の灰色の文字に加えて半透明にし、カーソルを `not-allowed` にする。灰色の文字だけでは、選んでいないだけのタブと見分けにくいため
- タブの見た目は `/me` のタブ (`CustomNavTab`) にそろえる。枠のある `nav-tabs` ではなく、開いているタブの下に 3px の下線を出して切り替えでスライドさせ、タブの列の下に全幅の細い線を引く。タブの余白と下線の書き方も `CustomNavTab` と同じにする。`CustomNavTab` 自体は使わない (`role="tab"` などの属性を持たず、タブの名前に数のバッジや読み込み中の印を入れられないため)。タブは同じ幅で並べ、最小幅により「添付ファイルの一致」のタブの有無で「本文」のタブの幅が変わらない。数はタブの名前の横にバッジで出す (`AttachmentHitsModal` の見出しも同じ)
- タブの列とページのタイトルの間を 16px、タブの列と本文 (または添付の一致) の間を 24px あける

#### AttachmentHitsModal

| Field | Detail |
|-------|--------|
| Intent | lg 未満で、1 ページの添付の一致を GROWI のモーダルで見せる |
| Requirements | 2.8, 2.9 |

```typescript
type AttachmentHitsModalProps = { readonly context: AttachmentHitsContext };
```
- `attachmentHitsModalAtom` が null でないときに開く reactstrap の `Modal`。見出しは「添付ファイルの一致」と数、本文はページのパスと名前 (ページへのリンク)、続けて `AttachmentHitsPanel`。いいね・ブックマークなどのページの操作は置かない
- 添付ヒットは `useAttachmentHits(context, page.data._id)` で取る。`pinned` は atom のものを使い、数と並びは `AttachmentPreviewTabs` と同じく `pinned` を足した後のまとめた数で決める

#### AttachmentResultList / AttachmentResultRow

| Field | Detail |
|-------|--------|
| Intent | 「添付ファイルのみ」で、一致した添付ファイルを 1 件ずつ 1 行で出す |
| Requirements | 1.5, 1.10, 1.11, 2.9, 3.4 |

```typescript
type AttachmentResultListProps = {
  readonly pages: IPageWithSearchMeta[];
  readonly scrollElement: HTMLElement | null;
  readonly selectedPageId: string | undefined;
  readonly onPageSelected: (page: IPageWithSearchMeta) => void;
  readonly hasLoadedAll: boolean; // from SearchPage
};
```

**Responsibilities & Constraints**
- `toAttachmentRows(pages)` の行を、既存の一覧と同じく `@tanstack/react-virtual` で見えている行と前後 5 行だけ描く。行の選択のチェックボックスとページの操作は無い (1.10)
- 行 (`AttachmentResultRow`) は、ファイル形式のアイコン、`FileNameWithExtension` (長い名前は拡張子の前を省略する)、位置 (`formatAttachmentHitLocation`)、ファイルサイズ、抜粋 2 行 (`SnippetSegments`。`snippets` が空なら「ファイル名だけが一致しました」)、「添付先:」と親ページのパスと名前を出す (1.5)
- 行の中身は上にそろえる (行の最小の高さはページの一覧の行と同じで、中央にそろえると上下に余白が出るため)。ファイルサイズは右端に寄せる。名前の行の上、抜粋の上、「添付先:」の上に余白をとり、「添付先:」の上を抜粋の上より広くする
- 行を押したときの動きは Flow 2 のとおり。強調する行も Flow 2 のとおり
- ファイル名は添付を新しいタブで開くリンク、「添付先:」のパスと名前は親ページへのリンク (`PageListItemL` のページ名と同じ `returnPathForURL`) にし、どちらもクリックを行に伝えない (1.11)
- 行の選び方と支援技術への伝え方は `PageListItemL` と同じにする: `role="button"` と `tabIndex={0}`、行そのものにフォーカスがあるときの Enter / Space で選択、`li` に `aria-posinset` (行の番号) と `aria-setsize` (添付ファイルの行の数。続きを読み込める間は `-1`)。`hasLoadedAll` は、`SearchPage` が `renderResultList` の関数の中で渡す (1.11)
- ページの本文の冒頭の取得 (`useSWRxPageInfoForList`) はしない (行にページの抜粋を出さないため)

#### AttachmentHitItem / SnippetSegments / FileNameWithExtension

```typescript
type AttachmentHitItemProps = { readonly match: AttachmentMatch };
```
- `AttachmentHitItem` は、ファイル形式のアイコン (`fileFormatIcon(fileFormat)`)、`FileNameWithExtension`、位置 (`formatAttachmentHitLocation(fileFormat, label)`)、大きさ、添付を開く操作、抜粋 (`SnippetSegments`。空なら「ファイル名だけが一致しました」) を出す (2.2)
- 添付を開く操作は `/attachment/<attachmentId>` を新しいタブで開く (2.3)
- `SnippetSegments` は `ISnippetSegment[]` を React のテキストとして描き、`highlighted` の区間を `<mark>` で囲む。`dangerouslySetInnerHTML` は使わない
- `<mark>` は Bootstrap の黄色ではなく、一覧の語の一致やプレビューと同じテーマのマーカーで塗り、文字の色は周りと同じにする。Bootstrap の `<mark>` の左右の余白は付けない (細かく区切られた一致が続くと、文字の間が広がるため)
- `FileNameWithExtension` は `splitFileName(originalName)` で拡張子を分け、拡張子の前だけを省略する
- `formatAttachmentHitLocation`: PDF は「p.{n}」、PPTX は「スライド {n}」(i18n)、XLSX は「シート「{label}」」(i18n)、それ以外と `label` が null のときは何も出さない
- `fileFormatIcon`: PDF・表計算・スライド・文書・テキスト・その他の 6 種類のアイコン名を返す。分からない MIME は「その他」

### 添付ファイル一覧

#### ReextractButton / useAttachmentReextract

| Field | Detail |
|-------|--------|
| Intent | 添付 1 件を再抽出し、結果を toast で知らせる |
| Requirements | 4.1, 4.2, 4.3 |

```typescript
export type ReextractResult =
  | { readonly ok: true; readonly kind: ExtractionOutcomeKind } // 200: the extraction ran (may have failed for this file)
  | { readonly ok: false; readonly code: ReextractErrorCode };

export type ReextractErrorCode =
  | 'notfound_or_forbidden'
  | 'reextract_timeout'
  | 'reextract_failed'
  | 'feature_disabled'
  | 'too_many_requests' // 429 carries the rate limiter's `too-many-requests`
  | 'unknown';

export function useAttachmentReextract(): {
  readonly trigger: (attachmentId: string) => Promise<ReextractResult>;
  readonly isMutating: boolean;
};

type ReextractButtonProps = { readonly attachmentId: string };
```

**Responsibilities & Constraints**
- 押すと処理中の表示にして押せなくし、終わったら戻す
- `ok: true` で `kind === 'success'` なら `toastSuccess`。ほかの `kind` (`unsupported` / `tooLarge` / `timeout` / `serviceBusy` / `serviceUnreachable` / `encrypted` / `resourceLimit` / `failed`) は、種類ごとの文を `toastError` で出す (4.3)
- `ok: false` は、コードごとの文を `toastError` で出す
- 再抽出は添付の一覧を変えないので、一覧の取り直しはしない
- 表示の条件 (4.1 / 4.4): `PageAttachment` が、機能が有効 (`isAttachmentFullTextSearchEnabledAtom`) かつログイン済みで読み取り専用でない利用者のときだけ、`PageAttachmentList` を通して `Attachment` の `additionalActions` に渡す。上流の API がゲストと読み取り専用の利用者を断るためである

**Contracts**: Service [x]

### 管理画面

#### AttachmentSearchSettings / useSWRxAttachmentSearchConfig

| Field | Detail |
|-------|--------|
| Intent | 抽出サービスの設定の閲覧・編集・保存 |
| Requirements | 5.1, 5.2, 5.3, 5.5, 5.6 |

```typescript
export function useSWRxAttachmentSearchConfig(): {
  readonly data: AttachmentSearchConfig | undefined; // includes useOnlyEnvVars
  readonly error: unknown;
  readonly update: (body: AttachmentSearchConfigUpdate) => Promise<void>; // PUT, then mutate
};

// Pure, in utils/attachment-search-config-form.ts
export type ConfigFormValues = {
  readonly extractorUri: string;
  readonly extractorTokenInput: string; // '' = keep the stored token
  readonly timeoutMs: string;           // raw input
  readonly maxFileSizeBytes: string;    // raw input
};
export type ConfigFormErrors = Partial<Record<keyof ConfigFormValues, ConfigFormErrorCode>>;
export type ConfigFormErrorCode = 'invalid_uri' | 'out_of_range' | 'not_integer';

export function validateConfigForm(values: ConfigFormValues): ConfigFormErrors;
export function buildConfigUpdate(values: ConfigFormValues): AttachmentSearchConfigUpdate;
export function shouldShowReindexGuidance(
  before: AttachmentSearchConfig,
  current: AttachmentSearchConfig,
): boolean;
```

**Responsibilities & Constraints**
- `useOnlyEnvVars` が true のとき (5.6): 4 つの設定を読み取り専用で表示し、「環境変数で管理されています」と示す。保存とトークンの削除の操作は出さない
- 編集できるとき (5.1):
  - URI、トークン、時間切れまでの時間 (ミリ秒)、大きさの上限 (バイト。MiB に直した値を添えて表示) を編集する
  - トークンは値を表示しない入力欄にする。`hasExtractorToken` が true なら「設定済み (値は表示されません)」と示す (5.5)
  - `buildConfigUpdate` は、トークンの入力欄が空なら `extractorToken` を本文に入れない (保存済みのトークンを変えない)。URI は空なら `null` を送る (機能を止める)
  - トークンの削除は入力欄とは別の操作にし、確認の後に `{ extractorToken: null }` を送る (5.5)
  - `validateConfigForm` (5.3): URI は空か、`http:` / `https:` の URL として読めること。時間切れは 1000〜600000 の整数、大きさの上限は 1〜524288000 の整数。誤りがあれば欄に出し、保存を押せなくする。サーバの 400 `invalid_extractor_uri` は URI の欄の誤りとして出す
  - 保存に成功したら `mutate` で設定を取り直す。保存の時点で機能が無効だったら、そのときの設定を state に覚える。`shouldShowReindexGuidance(覚えた設定, 今の data)` が true (`isAttachmentFullTextSearchEnabled` が、覚えた設定では false、今の `data` では true) の間、「既存の添付を検索対象にするには、一括の作り直しが必要です」と、作り直しの操作への移動を出す (5.2)。`mutate` は取り直しに失敗しても古い値を返すだけなので、戻り値では判定しない。こうすると、後で取り直せたときに案内が出て、機能を無効に戻すと消える
- 機能が有効かどうかの表示と、同じ画面の作り直しの選択・失敗の区画の表示の判定は、`data.isAttachmentFullTextSearchEnabled` を使う。3 つとも同じ SWR のキーを読むので、保存の後の `mutate` で、画面を読み込み直さずにそろって切り替わる (初めて URI とトークンを保存した直後に、案内に従って添付を含む作り直しができる)
- 取得に失敗したら区画の中にエラーを出し、ほかの区画の表示を妨げない
- 管理者以外の遮断 (5.4) は既存の管理画面の仕組みと上流の `adminRequired` が行い、この部品は何もしない

**Contracts**: Service [x]

#### AttachmentExtractionFailures

| Field | Detail |
|-------|--------|
| Intent | 抽出の失敗の件数と最近の数件を表で出す |
| Requirements | 7.1, 7.2, 7.3 |

```typescript
export function useSWRxAttachmentExtractionFailures(limit: number): SWRResponse<{
  readonly items: readonly ExtractionFailureEntry[];
  readonly total: number;
}, Error>;
```

**Responsibilities & Constraints**
- 件数 (`total`) と、新しい順の 20 件を表で出す。列は発生時刻、ファイル名 (添付 ID を添える)、形式、大きさ、理由 (理由コードを翻訳した文。`message` があれば添える)。`pageId` があれば、ページへのリンクを付ける
- 表示の条件 (7.2): 設定の区画と同じく、設定の取得 API の `isAttachmentFullTextSearchEnabled` が true のときだけ出す
- 取得に失敗したら区画の中にエラーを出す (7.3)
- SWR の設定は `revalidateOnFocus: false`。取り直しの操作を区画に置く

#### AttachmentRebuildOption / useAttachmentRebuild

| Field | Detail |
|-------|--------|
| Intent | 作り直しに添付を含めるかの選択と、添付の段階の進み具合 |
| Requirements | 6.1, 6.2, 6.4, 6.5 |

```typescript
// Pure, in utils/attachment-rebuild-state.ts
export type AttachmentRebuildState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'requested' }
  | { readonly phase: 'pagePhase' }
  | { readonly phase: 'attachmentPhase'; readonly count: number; readonly totalCount: number }
  | { readonly phase: 'completed'; readonly count: number; readonly totalCount: number }
  | { readonly phase: 'failed'; readonly notify: boolean } // notify=false when the page phase failed
  | { readonly phase: 'busyElsewhere' };

export type AttachmentRebuildEvent =
  | { readonly type: 'start' }
  | { readonly type: 'accepted' }
  | { readonly type: 'conflict' }
  | { readonly type: 'requestFailed' }
  | { readonly type: 'pageFailed' }
  | { readonly type: 'pageFinished' }
  | { readonly type: 'attachmentProgress'; readonly count: number; readonly totalCount: number }
  | { readonly type: 'attachmentFinished'; readonly count: number; readonly totalCount: number }
  | { readonly type: 'attachmentFailed' };

export function attachmentRebuildReducer(
  state: AttachmentRebuildState,
  event: AttachmentRebuildEvent,
): AttachmentRebuildState;

export function useAttachmentRebuild(): {
  readonly state: AttachmentRebuildState;
  readonly isRunning: boolean; // requested | pagePhase | attachmentPhase | busyElsewhere
  readonly start: (requestedMessage: string) => Promise<void>;
};

type AttachmentRebuildOptionProps = {
  readonly includeAttachments: boolean;
  readonly onChange: (next: boolean) => void;
  readonly disabled: boolean;
  readonly state: AttachmentRebuildState;
};
```

**Responsibilities & Constraints**
- 状態の移り方は Flow 4 のとおり。`requested` / `pagePhase` 以外で `attachmentProgress` を受けたら `attachmentPhase` に移る (この画面で始めていない作り直しの進み具合)。`pageFailed` と、`pagePhase` の後の `attachmentFailed` では通知しない。`attachmentPhase` での `attachmentFailed` で `toastError` を出す
- `ElasticsearchManagement` は、設定の取得 API (`useSWRxAttachmentSearchConfig`) の `isAttachmentFullTextSearchEnabled` が true のときだけ `extraContent` に `AttachmentRebuildOption` を出し、`includeAttachments` の初期値を true にする (6.1 / 6.3)。作り直しの操作は、`includeAttachments` なら `useAttachmentRebuild().start`、そうでなければ既存の `rebuildIndices` を呼ぶ。押せる条件は `isRebuildEnabled && !isRunning`
- `AttachmentRebuildOption` は、`attachmentPhase` と `completed` で添付の段階の処理済み件数と総件数を出す (6.2)。`failed` では失敗の表示、`busyElsewhere` では「作り直しが進行中です」を出す (6.4 / 6.5)

**Dependencies**
- Outbound: `PUT /_api/v3/search/indices` (P0)
- Inbound: 管理者用の socket の `RebuildingFailed` / `FinishAddPage` / `AddAttachmentProgress` / `FinishAddAttachment` / `AttachmentRebuildingFailed` (P0)

**Contracts**: Service [x] / Event [x] / State [x]

##### Event Contract
- Subscribed events: 上の 5 つ。`useAdminSocket` の socket で受け、hook が外れるときに外す
- Ordering / delivery guarantees: 上流はページの段階の後に添付の段階を行う。ページの段階が失敗すると、`RebuildingFailed` の後に `AttachmentRebuildingFailed` が届く


## 見た目の決定

検索結果画面の見た目は、Claude Design の画面案 (https://claude.ai/artifact/9GVGL3GkecTyL4CRnuwPrW) の page「improvement」のボードを正とする。細かな寸法と色はボードを見て合わせ、この節には部品の形と置き場所の決定だけを書く。ボードと要件が食い違うときは要件に従う (検索対象の名前は「添付ファイルのみ」。「条件の見せ方 A」のボードは「添付ファイルのみ」でも件数を出しているが、3.4 のとおり出さない)。

| ボード | 決めたこと |
|---|---|
| 「すべて」の Desktop | 検索条件の欄の操作の列の先頭に「検索対象: すべて」のドロップダウン、続けて並べ替え・フィルター。「/user」「/trash」を含める選択はフィルターの中にある (3.8)。行の抜粋の右に、添付のアイコンと数のボタン (強調の印付き)。プレビューはページの操作とパスの下に「本文」「添付ファイルの一致 N」のタブ。添付ファイルの一致は、添付ファイルごとに名前・位置・大きさ・「開く」・抜粋 |
| Desktop：検索対象を添付ファイルにしたとき | 一覧は添付ファイルごとの行 (形式のアイコン、拡張子を残した名前、位置と大きさ、抜粋 2 行、「添付先:」と親ページ)。並べ替えは「関連度順」のまま選べない状態で、一覧の見出しは無い。一括削除の開閉は無い。ファイル名と「添付先:」はリンク (1.11)。プレビューは親ページで、「添付ファイルの一致」を開いた状態 |
| 条件の見せ方 A | 絞り込みと検索範囲を「フィルター」のドロップダウンにまとめ、ボタンに効いている条件の数、その下の行に外せる条件を出す (3.8) |
| Mobile (390px) | 検索対象のドロップダウンは 1 行の幅いっぱいの行。行には利用者の画像とページのメタ情報が無く、添付の一致ボタンは同じ位置 |
| Mobile：検索結果をタップしたときのプレビュー | 添付の一致ボタンで開く GROWI のモーダル。見出し「添付ファイルの一致 N」と閉じる操作、ページのパスと名前、添付ファイルの一致の一覧。ページの操作は無い |
| Mobile：検索対象を添付ファイルにしたとき | 添付ファイルごとの行。メタ情報はファイル名の下 |
| 取得中と失敗の表示 | 行: 取得中は押せないボタン (添付のアイコンと読み込み中の印)、失敗は警告の色の「再試行」。プレビュー: 取得中は「添付ファイルの一致」のタブに読み込み中の印を付けて選べない、失敗はタブに警告のアイコンを付け、開くと理由と「再試行」 |

数が上限に達したときの「N件以上」の文言は、言語ごとに次の形にする (`{{count}}` に数を入れる)。ボタンもタブの数も同じ文言を使う。

| 言語 | 文言 |
|---|---|
| ja_JP | `{{count}}件以上` |
| en_US | `{{count}}+` |
| fr_FR | `{{count}}+` |
| ko_KR | `{{count}}개 이상` |
| zh_CN | `{{count}}个以上` |

添付ファイル一覧の再抽出ボタンと管理画面の区画は、既存の画面の部品と書き方に合わせる (画面案は作っていない)。

## Error Handling

### Error Strategy

| 失敗 | 画面の動き |
|---|---|
| 添付ヒットの取得の失敗 (500、通信の失敗) | その組の行のボタンの位置に「再試行」、プレビューのタブに警告と、開くと理由と再試行。ページの一覧はそのまま (1.8 / 2.7) |
| 添付ヒットの取得で 503 `feature_disabled` | 添付の表示を出さない。失敗として見せない |
| 添付だけの検索の失敗 (`primaryResultIncomplete`、apiv1 の `{ ok: false }`、通信の失敗) | 既存の「続きを読み込めませんでした」と再試行の操作 |
| 再抽出の 200 でファイルの抽出が失敗 | `kind` ごとの文を toast |
| 再抽出の 404 / 429 / 500 / 503 | コードごとの文を toast |
| 設定の形式の誤り、400 `invalid_extractor_uri` | 欄に誤りを出し、保存させない |
| 設定の保存の 409 `config_locked_by_env_vars` (取得した設定が古く、環境変数での固定に気付いていなかった) | 何も保存されていないことを toast で示し、設定を取り直して読み取り専用の表示に切り替える (5.6) |
| 管理用 API の取得の失敗 | 区画の中にエラー。ほかの区画は表示する |
| 作り直しの 409 | 「作り直しが進行中です」(警告の toast)。押せない状態にする |
| 作り直しの失敗の通知 | 失敗を表示し、押せる状態に戻す。ページの段階の失敗は既存の通知だけにする |

### Monitoring

- 画面側で新しい記録は持たない。サーバの失敗は上流がログに残す

## Testing Strategy

テストを書くときは、`essential-test-design` と `essential-test-patterns` に従い、外から見える振る舞いを確かめる。

### Unit Tests

- `groupPageIdsForAttachmentHits`: 50 件のまとまりが 20・20・10 になる。2 つ目のまとまりを足しても 1 つ目の組が同じ。前のまとまりと重複するページは前の組だけに属する
- `summarizeAttachmentHits` / `foldAttachmentHits`: 同じ添付ファイルの 3 か所が 1 件になり、位置と抜粋は最初の添付ヒットのもの。上限 5 件ちょうどで `isLowerBound` が true、4 件で false。1 つの添付ファイルの 5 か所で上限に届いたとき、数は 1 で `isLowerBound` が true。`pinned` が先頭に来る。`pinned` が添付ヒットに無いとき先頭に足され、数に含まれる
- `toAttachmentRows`: 項目の順、各項目の中は添付ファイルの最初の添付ヒットの順。添付ヒットの無い項目は行を作らない
- `getAttachmentSearchInfiniteKey` / `mergeInfiniteAttachmentSearchResult`: `hitsCount < limit` で次のキーが null、`isReachingEnd` が true。`total` が null でも、最初のまとまりで終わりと判定しない。重複するページを 1 つにする
- `attachmentRebuildReducer`: Flow 4 の各移り方。ページの段階の失敗の後の `attachmentFailed` で通知しない。409 の後、終わりのイベントで `idle` に戻る。`idle` / `completed` / `failed` / `busyElsewhere` で `attachmentProgress` を受けると `attachmentPhase` になり、`isRunning` が true になる
- `validateConfigForm` / `buildConfigUpdate` / `shouldShowReindexGuidance`: 範囲の境目、トークンの入力欄が空なら `extractorToken` を含めない、URI の空は null。案内は、URI とトークンのどちらを後に保存しても、機能が無効から有効に変わったときだけ
- `formatAttachmentHitLocation` / `fileFormatIcon` / `splitFileName`: 形式ごとの出力、`label` が null のとき、拡張子の無い名前・ドットで始まる名前

### Hook / Component Tests

- `useAttachmentHits`: 同じ組の 2 行で要求が 1 回。500 で `failed`、`retry` で取り直す。503 で `unavailable`。検索語を変えると前の応答を使わない。`refreshAttachmentHits` の後、描画中の組は取り直され、描画されていなかった組も次に描画したときに取り直される
- `useSWRINFxAttachmentSearch`: `primaryResultIncomplete` のまとまりがエラーになり、読み直しで取り直される。`q` が 1 回だけ encode されて届く
- `AttachmentMatchButton`: 状態ごとの表示 (上の表)。上限に達したとき「N件以上」の文言。lg 以上で押すとプレビューが「添付ファイルの一致」を開く。lg 未満で押すとモーダルが開く。再試行を押しても行が選ばれない。ボタンが抜粋の横に置かれ、差し込み口が渡されたときに抜粋の欄の高さが 2 行分に固定されている
- `AttachmentPreviewTabs`: 状態ごとのタブ (上の表)。取得中のタブは選べない。0 件でタブが無い。失敗のタブを開くと再試行がある。本文を開いても「添付ファイルの一致」を開いても本文の要素が外れず、「添付ファイルの一致」を開いている間の本文は `visibility: hidden` で `display: none` ではない。`pinned` の添付ファイルが先頭。抜粋の `<script>` が要素にならない
- `AttachmentHitsModal`: ページのパスと名前と添付の一致を出し、ページの操作が無い
- `AttachmentResultList`: 添付ファイルごとの行 (同じ添付ファイルの複数の箇所は 1 行で、ほかの箇所の数を出さない)、「ファイル名だけが一致しました」、拡張子を残した名前。チェックボックスが無い。lg 以上で行を押すと親ページが選ばれ、その添付ファイルが先頭。lg 未満で行を押すとモーダル。行にフォーカスして Enter を押すと選ばれる。ファイル名と「添付先」のリンク先が正しく、押しても行が選ばれない
- `SearchPage`: 既定が「すべて」。機能が無効ならドロップダウンが出ず、`/search/attachments` を呼ばない。「ページのみ」で `/search/attachments` を呼ばない。「すべて」と「ページのみ」の切り替えでプレビューの選択が残る。「添付ファイルのみ」に切り替えると `facet=attachments` で検索し、件数を出さず、並べ替えが選べず、一括操作が無い。「すべて」で一覧が添付ヒットの取得を待たずに出る。「すべて」でも「添付ファイルのみ」でも、同じ検索語でもう一度検索すると、添付の要求がもう一度出て新しい結果が表示される
- `SearchFilterDropdown` / `SearchFilterChips`: 条件の数がボタンに出る。中を操作しても閉じず、Esc で閉じてフォーカスがボタンに戻る。検索範囲を変えると検索し直し、条件の行に出て、そこから外せる。`disableUserPages` なら `/user` が出ない
- `SearchControl` / `SortControl` / `PageListItemL` / `SearchResultContent` / `SearchPageBase`: 差し込み口を渡さないとき、今と同じ表示になる (既存のテストが通る)。`renderRowAside` を渡しても、`SearchPageBase.rerender.spec.tsx` が確かめている行の描き直しの抑止 (プレビューの切り替えとチェックボックスの操作) が保たれる
- `ReextractButton`: 機能が無効・ゲスト・読み取り専用で出ない。`kind` とコードごとの toast。処理中は押せない
- `AttachmentSearchSettings`: 環境変数で固定なら読み取り専用で保存が無い。誤りで保存が押せない。トークンが空なら送らない。案内の表示
- `ElasticsearchManagement`: 添付を含む作り直しで、`FinishAddPage` の後も押せず、`FinishAddAttachment` で押せる。409 で進行中の表示。ページの段階の失敗で toast が 1 回。この画面で始めていない作り直しの `AddAttachmentProgress` で、進み具合が出て押せなくなる

### E2E

- 「すべて」で添付の一致ボタンが行に出て、押すとプレビューの「添付ファイルの一致」が開き、添付を開ける
- 「添付ファイルのみ」に切り替えると、本文が一致しないページの添付が添付ファイルごとの行で出て、行を選ぶと親ページのプレビューでその添付ファイルが先頭に出る
- 「添付ファイルのみ」で、本文にも一致するページの添付ファイルを選び (最初から「添付ファイルの一致」が開く)、「本文」へ切り替えると、本文の検索語の一致箇所が見えている (本文は、一致箇所が最初の画面に入らない長さにする)
- lg 未満で添付の一致ボタンを押すと、モーダルで添付の一致が出る
- 管理画面で添付を含む作り直しが最後まで進み、完了が表示される

## Security Considerations

- 抜粋は `ISnippetSegment[]` をテキストとして描く。添付の本文に HTML が含まれていても要素にならない
- 添付ファイルの名前は `title` 属性とテキストとして出し、HTML として描かない
- トークンの値は画面に出さず、SSR prop にも atom にも入れない
- 添付ヒットの権限は上流がページ ID ごとに毎回確かめる。画面が送るページ ID は信用されない前提で、画面側では権限の判定をしない

## Performance & Scalability

- ページ検索の表示は添付ヒットの取得を待たない。添付ヒットは 20 ページ分で p95 36.5〜42.3ms (上流 research.md 8.7)
- 要求の数 (「すべて」): 描画された行の組の数だけ。読み込みのまとまり 1 つ (50 件) を最後までスクロールしても 3 回。回数の上限 (ログイン利用者は 1 分 500 回) に、スクロールで届くことは無い
- 要求の数 (「添付ファイルのみ」): 選んだページの組だけ。行を選び替えても、同じ組の中なら要求は増えない
- 行が描画し直されても、SWR の値を使い回して取り直さない (`revalidateIfStale: false`)。検索を実行したときだけ、値を消して取り直す (3.7)
- 「添付ファイルのみ」の一覧は、ページの本文の冒頭 (`useSWRxPageInfoForList`) を取らない

## Open Questions / Risks

1. **添付の一致ボタンの幅**: 「N件以上」の言語ではボタンが横に伸び、抜粋の幅が狭くなる。行の高さは抜粋の 2 行で決まるので変わらないが、抜粋の見える文字が減る。実装の後に画面で確かめる
2. **「添付ファイルのみ」の並び**: 上流は添付ヒットを親ページごとにまとめて返すので、ある親ページの下位の添付ファイルが、次の親ページの最上位の添付ファイルより前に並ぶ。選べない並べ替えの操作は「関連度順」と示すが、厳密な添付ファイルごとの点数の順ではない (research.md 7.4 / 7.10)
