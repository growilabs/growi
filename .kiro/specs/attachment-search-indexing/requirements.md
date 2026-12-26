# Requirements Document

## Project Description (Input)

### 背景と問題

GROWI の Elasticsearch 連携では Page の `path` / `body` / `comments` のみがインデックス対象で、ページに添付された PDF/Office/テキスト系ファイルの本文は検索できない。umbrella [`attachment-search`](../attachment-search/) の 3-way split により、本 spec (`attachment-search-indexing`) は **apps/app サーバ側の統合責務** を担当する。抽出処理本体は上流 spec [`attachment-search-text-extractor`](../attachment-search-text-extractor/) が、検索結果 UI / 管理画面 UI は下流 spec [`attachment-search-ui`](../attachment-search-ui/) が担当する。

### 現状

- Elasticsearch 連携は [apps/app/src/server/service/search-delegator/elasticsearch.ts](apps/app/src/server/service/search-delegator/elasticsearch.ts) に存在
- `AttachmentService` は `addAttachHandler` / `addDetachHandler` の拡張ポイントを持つが fire-and-forget で例外を握りつぶす
- ページ権限変更は `pageEvent.emit('updateMany'|'syncDescendantsUpdate', ...)` で発火、`SearchService` が `registerUpdateEvent()` で購読して page_index を同期
- 既存 `rebuildIndex()` は tmp index → alias swap パターン、Socket.io で進捗通知
- Attachment モデルはメタデータのみで、テキスト本文は保持しない

### あるべき姿 (本 spec のスコープ)

- 添付専用 Elasticsearch インデックス (ES 8/9 対応 mapping。名前は page index 名から導く) が存在。**権限情報 (grant / granted_users / granted_groups / creator) は保持しない**
- 添付アップロード時に自動で抽出サービスを呼び出し、結果を ES にインデックスする (1 添付 = N 文書)
- 添付削除は即時 ES に反映される。親ページ削除・権限変更は **query-time permission lookup** により検索時に整合が取れる (添付 ES 文書の更新は不要)
- 既存添付を一括でインデックス化する admin 操作を提供 (`rebuildIndex` 拡張)。作り直しは HTTP 応答を待たせずに裏で進め、完了・失敗は Socket.io で通知する。親 Page が不在の添付 doc は orphan sweeper が cleanup する
- 個別添付を再抽出する apiv3 エンドポイントを提供
- 抽出失敗が MongoDB に永続化され admin が参照可能
- ページと添付の点数を混ぜた順位は作らない。ページ検索は機能導入前のまま動き、その結果のページに付ける添付ヒットは別の要求で返す。添付だけを対象にした検索も別に用意する。どちらでも、**添付ヒットは、親ページの権限を検索時に page_index と MongoDB で確かめて通ったものだけ**を、親ページ単位に集約した応答型で返す
- 検索演算子 (`prefix:` / `tag:` / `author:` / `editor:` / `group:` と各否定形) は親ページの絞り込み条件として添付ヒットにも適用され、演算子のトークンは添付本文の検索語として使われない
- 抽出サービス到達不可時も apps/app の添付保存と既存検索は継続動作
- 機能無効時は既存検索 API の挙動が機能導入前と完全一致 (非互換ゼロ)
- **核心メリット**: 権限情報を添付側に snapshot しない query-time permission lookup 方式 (Option D) の採用により、sync drift 起因の snippet 漏洩は**構造的に発生しない**

### 採用アプローチ

既存の `ElasticsearchDelegator` / `SearchService` / `AttachmentService` / `ConfigManager` を拡張し、apps/app 内に新規 feature module `features/search-attachments/server/` を配置する。抽出サービスへの HTTP 呼び出しは新規 `packages/attachment-text-extractor-client` (orval 生成) を経由。独立 delegator は作らず、既存 ES delegator に composition で添付向けメソッドを追加する。**権限は添付 ES 文書に snapshot せず、検索時に page_index を viewer filter 付きで lookup する query-time permission lookup 方式 (Option D) を採用**。この設計により、添付側で権限同期リスナ (pageEvent 購読) を用意する必要がなく、sync drift 起因の snippet 漏洩が構造的に発生しない。

### スコープ

- **In**: 添付 ES インデックス mapping / ハンドラ登録 / 検索時の権限判定 / 一括再インデックス / 個別再抽出 API / 失敗ログ (Prisma モデル) / admin API (設定・失敗ログ) / ページと添付の検索の集約 / 応答型拡張 / Config キー追加 (`extractorUri` / `extractorToken` / `timeoutMs` / `maxFileSizeBytes` の 4 キー) / 監査ログの action 2 つ (設定の更新、個別再抽出) / `packages/attachment-text-extractor-client` orval パイプライン / 添付検索の API の公開 OpenAPI 文書への記述
- **Out**:
  - 抽出サービス本体の実装・Dockerfile・運用者向け手順書 `docker/README.md` (上流 `attachment-search-text-extractor` spec の責務)
  - 検索結果 UI / 添付一覧モーダル UI / 管理画面 UI (下流 `attachment-search-ui` spec の責務)
  - 添付ファイル保管方式の変更 (`FileUploader` 抽象は据え置き)
  - 既存 Page 検索のクエリ・ランキング・権限モデル本体の改変
  - 永続ジョブキュー化 (fire-and-forget 継続)
  - チェックポイント再開型の bulk 再インデックス

### 制約

- ライセンス: MIT / Apache-2.0 / BSD 系のみ (orval は MIT)
- 対応 OS: apps/app は Windows/macOS/Linux 全対応を維持 (`packages/attachment-text-extractor-client` は純 TS で cross-platform)
- ES バージョン: 既存のサポート範囲 (8/9) に従う (mapping 変種を `attachments-mappings-esN.ts` に分離)
- 非互換ゼロ: 機能無効時は既存検索 API のレイテンシ・結果順序・応答形式を機能導入前と同一にする
- API 後方互換: `IPageWithSearchMeta.meta.attachmentHits` は optional に限定
- OpenAPI drift 検知: CI で上流 `apps/attachment-text-extractor` が生成する OpenAPI spec と `packages/attachment-text-extractor-client/openapi.json` の差分を検知
- ハンドラ fire-and-forget 特性: 例外は pino ログと FailureLog 永続化で確実に捕捉

詳細は [brief.md](./brief.md) を参照。

## Introduction

本 spec は GROWI の添付ファイル全文検索機能のうち、**apps/app サーバ側の統合層**を定義する。具体的には、上流の抽出マイクロサービス (`attachment-search-text-extractor`) が提供する OpenAPI を orval で TypeScript クライアント化し、添付アップロード・削除・親ページ権限変更といった既存イベントにフックして Elasticsearch への書き込みを行う。さらに、一括再インデックス・個別再抽出・抽出失敗の永続化といった運用系 API を提供し、検索実行時には、ページ検索の結果のページに付ける添付ヒットと、添付だけを対象にした検索を、ページ検索とは別の要求として返す。どちらも親ページの権限を確かめたうえで、親ページ単位に集約した応答を返す。

本 spec は上流 `attachment-search-text-extractor` spec の API 契約 (`POST /extract` のリクエスト/レスポンス schema、エラーコード体系) に依存し、下流 `attachment-search-ui` spec に対して apiv3 エンドポイント契約と `IPageWithSearchMeta.meta.attachmentHits[]` 応答型を提供する。UI コンポーネント・admin 画面の描画・ユーザ向けガイダンス文言は本 spec の責務外であり、下流 spec に委譲する。

機能無効時には抽出サービスへの呼び出しを行わず、既存検索 API の挙動を機能導入前と完全一致させることが絶対要件となる。抽出サービス到達不可時にも apps/app の添付保存・既存 Page 検索は継続動作する。

## Boundary Context

- **In scope (本 spec の責務)**:
  - 抽出サービスクライアントラッパ (タイムアウト/エラー正規化/到達不可時フォールバック)
  - 添付専用 Elasticsearch インデックス (alias `<page index 名>-attachments-alias`) の mapping 定義と CRUD 操作 (**権限フィールドは保持しない**)
  - `AttachmentService.addAttachHandler` / `addDetachHandler` への indexer 登録
  - **Query-time permission lookup**: 検索時に page_index を viewer filter 付きで参照し、添付ヒットを app 側で filter する方式の実装 (添付 ES 文書への partial update は行わない)
  - 親 Page が不在の添付 doc を eventual に cleanup する orphan sweeper (rebuildIndex 統合、real-time cascade 削除は行わない)
  - 一括再インデックスのサーバ側バッチ処理と Socket.io 進捗イベント発行 (UI 描画は対象外)
  - 個別再抽出 apiv3 エンドポイント (`POST /_api/v3/attachments/:id/reextract`)
  - admin 用 apiv3 エンドポイント (`GET/PUT /_api/v3/admin/attachment-search/config`, `GET /failures`)
  - `PUT /_api/v3/search/indices` の `includeAttachments` フラグ受理と、添付を含む作り直しの非同期実行
  - 抽出失敗の MongoDB 永続化 (`ExtractionFailureLog`) と集計
  - Config キー群 (`app:attachmentFullTextSearch:extractorUri` / `:extractorToken` / `:timeoutMs` / `:maxFileSizeBytes` の 4 キー) の定義と ConfigManager 経由の永続化。`extractorUri` と `extractorToken` は環境変数 (`GROWI_ATTACHMENT_EXTRACTOR_URI` / `GROWI_ATTACHMENT_EXTRACTOR_SERVICE_TOKEN`) を初期値として採り得る (既存 `app:elasticsearchUri` と同等のパターン)。機能の「有効/無効」は独立した Config キーを持たず、「検索サービスが設定済み AND `extractorUri` が設定済み AND `extractorToken` が設定済み」の**算出値**として扱う (空白だけの値は未設定と同じ)。`maxConcurrency` は抽出サービス側の env var 専用で Config キーとしては提供しない
  - 添付 index の検索クエリの組み立て、親ページの権限判定、pageId 集約
  - 既存の検索演算子を、添付本文に当てる検索語と親ページに当てる絞り込み条件に振り分ける処理
  - 応答型 `IPageWithSearchMeta.meta.attachmentHits[]` の optional 追加 (後方互換)
  - 機能無効化ゲートの全サーバ側入口への適用
  - 抽出成功/失敗/スキップの pino 構造化ログと監視メトリクス公開 (メトリクスは GROWI 共通の OpenTelemetry の計測で公開する。Requirement 8 の注記を参照)
  - 監査ログへの記録 (設定の更新、個別再抽出)
  - `packages/attachment-text-extractor-client` の orval 生成パイプラインと OpenAPI drift 検知

- **Out of scope (他 spec の責務)**:
  - **上流 (`attachment-search-text-extractor` spec)**: 抽出サービス本体、Dockerfile、docker-compose、運用者向け手順書 `docker/README.md` (運用条件)、セキュリティハードニング、OpenAPI エクスポートスクリプト
  - **下流 (`attachment-search-ui` spec)**: 検索結果 UI (左ペイン集約・右ペイン添付ヒットカード・ファセットタブ)、添付ファイル一覧モーダルの「再抽出」ボタン、管理画面の設定フォーム・失敗ログパネル・rebuild チェックボックス・UI ガイダンス文言
  - 添付ファイル本体の保管方式変更 (`FileUploader` は据え置き)
  - 既存 Page 検索 (Page/Comment) のクエリ・ランキング・権限モデル本体の改変
  - Elasticsearch サポートバージョン範囲の変更
  - 永続ジョブキュー基盤の導入

- **Adjacent expectations (本 spec が前提とする隣接要素)**:
  - 上流 `attachment-search-text-extractor` が `POST /extract` (multipart) を提供し、`pages[]` / エラーコード体系を返すこと
  - 上流 spec が `/openapi.json` を正しく出力し、`packages/attachment-text-extractor-client/openapi.json` にコミットされ drift 検知 CI が機能すること
  - 既存 `AttachmentService` のハンドラ登録点、`pageEvent` の発火点、`FileUploader` の バイト取得 API が現行の契約を維持すること
  - 既存 `ElasticsearchDelegator` の `rebuildIndex()` tmp index → alias swap パターン、`filterPagesByViewer` 権限モデルを流用可能な形で維持すること
  - 既存 Socket.io progress チャネル (`AddPageProgress`, `FinishAddPage`, `RebuildingFailed`) と同経路で添付向け進捗イベントを発行できること
  - 下流 `attachment-search-ui` spec が本 spec の apiv3 エンドポイント契約と `IPageWithSearchMeta.meta.attachmentHits[]` 応答型を消費し、UI を描画すること

## Requirements

### Requirement 1: 抽出サービス呼び出しの障害隔離とフェールオーバ <!-- derived from umbrella R2.4, R2.5, R13.4 -->

**Objective:** SRE として、抽出サービスの障害が apps/app 本体の添付アップロードや既存検索を停止させないよう、到達不可・タイムアウト・エラー応答を apps/app 側で吸収したい

#### Acceptance Criteria

1. If 抽出サービスへの呼び出しが失敗するかタイムアウトする, the apps/app shall 添付本体の保存処理を成功させ、当該添付を検索対象外として扱う <!-- derived from umbrella R2.4 -->
2. The apps/app shall 抽出成功・失敗・スキップ・再試行の各イベントを構造化ログに記録する <!-- derived from umbrella R2.5 -->
3. Where 抽出サービスが到達不可能または `extractorUri` が未設定 / 空である (算出値 `isAttachmentFullTextSearchEnabled` が false), the apps/app shall 添付アップロードと既存検索を従来どおり動作させる <!-- derived from umbrella R13.4 -->
4. If 抽出サービス到達不可の結果が返る, the apps/app shall ExtractionOutcome を `serviceUnreachable` に正規化し例外を throw しない
5. When apps/app が `POST /extract` を送り、設定 `app:growiAppIdForCloud` に値がある, the apps/app shall その値を文字列にして (前後の空白を取り除かずに) `X-Growi-App-Id` ヘッダーに入れて送る。ただし 1.6 と 1.7 に当たるときは送らない
6. Where 設定 `app:growiAppIdForCloud` に値が無いか空の文字列である, the apps/app shall `X-Growi-App-Id` ヘッダーを付けずに送る
7. If 設定の値を文字列にしたものが、表示できる ASCII 文字 (0x21〜0x7E) だけでできていない (空白、改行、非 ASCII の文字を含む), the apps/app shall ヘッダーを付けずに抽出を続け、抽出の要求そのものを失敗させない
8. The apps/app shall 設定の値を、送るたびに読み直す (抽出サービスの URI とトークンと同じ読み方)

### Requirement 2: 添付アップロード時の自動インデックス化 <!-- derived from umbrella R3.1〜R3.5 -->

**Objective:** GROWI 利用者として、添付ファイルをアップロードしたら自動で検索対象になってほしい、検索のための追加操作を不要にするため

#### Acceptance Criteria

1. When `extractorUri` が設定済み (算出値 `isAttachmentFullTextSearchEnabled` が true) かつ対応形式の添付ファイルがページにアップロードされる, the apps/app shall 抽出サービスを呼び出してテキストを取得し、抽出結果を Elasticsearch にインデックスする <!-- derived from umbrella R3.1 -->
2. When 添付ファイルの抽出結果が複数の pages 要素を含む, the apps/app shall 各要素を個別の ES 文書としてインデックスする <!-- derived from umbrella R3.2 -->
3. Where `extractorUri` が未設定または空である (算出値 `isAttachmentFullTextSearchEnabled` が false), the apps/app shall 抽出サービスを呼び出さず、添付アップロードフロー全体の挙動を機能導入前と完全に一致させる <!-- derived from umbrella R3.3 -->
4. If アップロード時または一括再インデックス時に、抽出呼び出しが失敗するか、対象がサポート対象外形式か、ファイルサイズ上限を超える, the apps/app shall 添付メタデータのみの ES 文書を作成しコンテンツを空として登録する。個別再抽出での失敗はこの対象にせず、すでに登録されている文書を残す (Requirement 7.1) <!-- derived from umbrella R3.4 -->
5. The ES 添付文書 shall 添付ファイル識別子、親ページ識別子 (`pageId`)、`pageNumber`、`label`、抽出コンテンツ、ファイル名、ファイル形式、ファイルサイズ、添付種別、作成/更新時刻を含む。**権限情報 (grant 種別・granted_users・granted_groups・creator) は添付文書に持たない** (query-time に `pageId` をキーとして page_index を参照して解決する) <!-- derived from umbrella R3.5 -->
6. The apps/app shall ページに属さない添付 (プロフィール画像、ブランドロゴなど) を、アップロード・一括再インデックス・個別再抽出のいずれでも、抽出もインデックスもしない (添付ヒットを見せるかどうかは親ページの権限で決めるため)

### Requirement 3: 添付削除と orphan cleanup (親ページ変更は query-time で自動解決) <!-- derived from umbrella R4.1〜R4.4 -->

**Objective:** GROWI 管理者として、削除された添付や閲覧不可になった添付の検索ヒットが残らないようにしたい、情報漏洩と混乱を防ぐため。親ページ権限変更への追従は query-time permission filter により構造的に保証される (同期不要)

#### Acceptance Criteria

1. When 添付ファイルが削除される, the apps/app shall 該当添付に紐づく全 ES 文書を削除する <!-- derived from umbrella R4.1 -->
2. When 親ページが削除される, the apps/app shall orphan cleanup (rebuildIndex 実行時に親 Page 不在の添付 doc を eventual に削除) により整合性を保つ。real-time cascade は行わないが、**query-time permission filter により親 Page 削除後の snippet 漏洩は発生しない** (検索時に page_index に存在しない pageId はアクセス不可と判定され結果から除外される) <!-- derived from umbrella R4.2 -->
3. When 親ページの権限 (grant 種別 / granted users / granted groups) が変更される, the 検索 UI shall **query-time に親 Page の最新権限を page_index から参照して添付ヒットを filter する** (添付 ES 文書の更新は不要)。これは非機能的な保証であり、apps/app 側に添付用の権限同期リスナは存在しない <!-- derived from umbrella R4.3 -->
4. If 削除または orphan sweep 処理が失敗する, the apps/app shall 失敗を構造化ログに記録し、管理者が追跡可能にする。orphan sweep 失敗は `rebuildIndex` の成功を阻害せず、query-time permission filter が snippet 漏洩を防ぐ <!-- derived from umbrella R4.4 -->

### Requirement 4: 検索結果の権限制御 <!-- derived from umbrella R8.1〜R8.4 -->

**Objective:** GROWI 利用者として、自分が閲覧権限を持たないページの添付内容が検索結果に漏れないことを保証したい、既存の権限モデルとの整合のため

#### Acceptance Criteria

1. When 検索クエリが実行される, the apps/app shall **query-time に page_index を viewer filter 付きで参照** して実行ユーザが閲覧可能な親ページを特定し、その親ページに紐づく添付ヒットのみを返却する。添付文書に権限スナップショットを保持しないため、判定の源は常に page_index 側の最新権限となる。さらに、page_index の権限が古い場合に備え、判定を通ったページの権限を MongoDB でも確認し、両方を満たすものだけを返す <!-- derived from umbrella R8.1 -->
2. When 親ページの権限が変更された後に検索クエリが実行される, the apps/app shall 次回検索時の permission lookup が更新後の page_index を参照するため、追加の sync 処理なしに更新後の権限に基づいて添付ヒットの可視性を制御する <!-- derived from umbrella R8.2 -->
3. The 添付検索の権限判定 shall 既存 `filterPagesByViewer` と**同一の権限モデル (grant 種別・granted users・granted groups) を page_index 側で (ES 上で) 適用**し、さらにページ検索が本文の抜粋を見せる条件 (`canShowSnippetForGrant`) も満たすページに限る。添付側に独自の権限実装を持たない。検索演算子 (`prefix:` など) と `security:disableUserPages` も親ページへの条件として同じ判定に含める <!-- derived from umbrella R8.3 -->
4. If 親ページが既に削除されている添付が ES に残存する, the apps/app shall query-time permission lookup において当該 pageId が page_index に存在しない → アクセス不可と判定し、当該添付ヒットを検索結果から除外する (orphan sweeper による eventual cleanup が実行されるまでの間も漏洩は発生しない) <!-- derived from umbrella R8.4 -->
5. When 検索クエリに検索演算子 (`prefix:` / `-prefix:` / `tag:` / `-tag:` / `author:` / `-author:` / `editor:` / `-editor:` / `group:` / `-group:`) が含まれる, the apps/app shall 検索結果のページに付ける添付ヒットでも、添付だけを対象にした検索でも、添付ヒットを「同じ演算子で通常のページ検索をしたときに返りうるページ」に属するものに限定する
6. The apps/app shall 検索演算子のトークンを添付本文 (`content`) の検索語として使わず、添付本文には演算子を除いた検索語 (通常語・否定語・フレーズ) だけを当てる
7. The apps/app shall ページ検索の本文の抜粋と添付ヒットに、同じ表示規則を使う: 公開ページ (公開範囲の値を持たない古いページを含む) は誰にでも、グループ限定ページはそのグループに属する利用者に、自分のみ・指定ユーザー限定のページは権限を与えられた利用者にだけ見せ、リンク共有限定のページと、未知の公開範囲の値を持つページは誰にも見せない。この規則は、添付全文検索の有効・無効にかかわらず、ページ検索の抜粋に適用する

### Requirement 5: URI 設定による機能有効化と設定 API <!-- derived from umbrella R9.1〜R9.5 -->

**Objective:** GROWI 管理者として、抽出サービスの接続先 URI を admin API 経由で設定することで添付全文検索機能を有効化し、URI を空にすることで緊急停止 (soft-disable) できるようにしたい、独立した有効/無効トグルを設けず「URI が設定されているか」を単一の判定軸として運用したいため

#### Acceptance Criteria

1. The apps/app shall 抽出サービスの接続先 URI (`extractorUri`) とトークン (`extractorToken`) を admin Config として保持し、「検索サービス (Elasticsearch) が設定済み AND `extractorUri` が設定済み AND `extractorToken` が設定済み」を機能有効の判定式 (算出値 `isAttachmentFullTextSearchEnabled`) として提供する。空白だけの値は未設定として扱う。本書のほかの要件が「`extractorUri` が未設定または空」と書いている箇所は、この算出値が false であること (トークンが未設定の場合を含む) を指す <!-- derived from umbrella R9.1 -->
2. The apps/app shall 抽出サービスの接続先 URI (`extractorUri`)、トークン (`extractorToken`)、抽出タイムアウト (`timeoutMs`)、最大ファイルサイズ (`maxFileSizeBytes`) の 4 つの Config キーを ConfigManager 経由で永続化し、admin API で取得・更新可能にする。トークンは更新だけができ、API の応答には値を含めない (設定済みかどうかだけを返す)。同時実行上限 (`maxConcurrency`) は抽出サービス側の env var で管理し Config キーとしては提供しない <!-- derived from umbrella R9.2 -->
3. The apps/app shall 設定 API 応答 (`GET /_api/v3/admin/attachment-search/config`) に算出値 `requiresReindex: boolean` を含める。当該フラグは**Config collection に persist せず**、「MongoDB 上の、ページに属する添付の数 > 添付 index にある `attachmentId` の種類の数」が成立するとき true とする (算出は 30 秒 TTL の in-memory キャッシュ、`PUT config` 成功時に即 invalidate)。これにより URI 未設定→設定済みに変わった直後や、rebuild 前の初期 migration 状態で admin に取り込み推奨シグナルを提示できる <!-- derived from umbrella R9.3 (サーバ部分) -->
4. Where `extractorUri` が未設定または空である (すなわち算出値 `isAttachmentFullTextSearchEnabled` が false), the apps/app shall 添付ヒットを検索結果に含めず、抽出サービスへの新規呼び出しを行わない <!-- derived from umbrella R9.4 -->
5. When `extractorUri` が未設定または空である期間中に新規添付がアップロードされる, the apps/app shall 添付の保存を継続し、`extractorUri` 再設定後の一括再インデックスで取り込めるようにする <!-- derived from umbrella R9.5 -->
6. When 設定 API (`PUT /_api/v3/admin/attachment-search/config`) で設定が更新される, the apps/app shall 監査ログに `ADMIN_ATTACHMENT_SEARCH_SETTINGS_UPDATE` を記録する。記録にトークンの値を含めない。更新が拒否されたか失敗した場合、記録は `UNSETTLED` のままにする
7. The apps/app shall 設定 API 応答 (`GET /_api/v3/admin/attachment-search/config`) に、4 つの Config キーが環境変数で固定されているか (`env:useOnlyEnvVars:app:attachmentFullTextSearch`) を `useOnlyEnvVars: boolean` として含める
8. When 4 つの Config キーが環境変数で固定されているときに設定 API (`PUT /_api/v3/admin/attachment-search/config`) が呼ばれる, the apps/app shall 設定を何も保存せず、409 `config_locked_by_env_vars` を返す

### Requirement 6: 一括再インデックスのサーバ処理 <!-- derived from umbrella R10.2, R10.4 -->

**Objective:** GROWI 管理者として、機能有効化後に既存添付を検索対象として取り込みたい、過去添付にも機能を適用するため

#### Acceptance Criteria

1. When `PUT /_api/v3/search/indices` が `includeAttachments=true` で呼ばれ `extractorUri` が設定済み (算出値 `isAttachmentFullTextSearchEnabled` が true) である, the apps/app shall Page/Comment の再インデックスに加えて全添付の再抽出とインデックス化を実施する <!-- derived from umbrella R10.2 -->
2. If 一括再インデックス中に特定の添付で抽出が失敗する, the apps/app shall 失敗を構造化ログおよび ExtractionFailureLog に記録し、当該添付をスキップして処理を継続する。ただし、ファイルそのものの問題ではなく障害を疑う結果 (抽出サービスに届かない、抽出サービスが混雑している、保存してあるファイルを読めない (読み込みのタイムアウトを含む)、その添付の処理が想定外の例外で終わった) は作り直し全体を通して数え、その数が `20 + ceil(対象の添付数 × 5%)` に達した時点で作り直しを止める。最後まで走った場合も、1 件以上を処理してそのすべてが障害を疑う結果だったときは、失敗として終える。どちらの場合も alias は旧 index を指したままにし、作りかけの index を削除し、`AttachmentRebuildingFailed` を通知する <!-- derived from umbrella R10.4 -->
3. The apps/app shall 一括再インデックスの進捗を既存 Socket.io チャネルと同経路で公開する (`AddAttachmentProgress` / `FinishAddAttachment` 相当)
4. If 一括再インデックス実行中に apps/app が中断される, the apps/app shall tmp インデックスを alias swap せずに旧 index を維持する
5. When `PUT /_api/v3/search/indices` が `includeAttachments=true` で呼ばれる, the apps/app shall Page/Comment と添付の作り直しの完了を待たずに応答を返し、作り直しの完了を `FinishAddAttachment` で、失敗を `AttachmentRebuildingFailed` (`{ error: string }`。管理者が読める英語の文) で Socket.io 通知する
6. If 添付を含む作り直しの実行中に再度 `includeAttachments=true` の作り直しが要求される, the apps/app shall 409 を返して二重起動しない

### Requirement 7: 個別再抽出 API <!-- derived from umbrella R11.2 -->

**Objective:** GROWI 管理者またはページ編集権限者として、特定添付の抽出失敗や形式更新に対処したい、全体再インデックスを回さずに個別修正するため

#### Acceptance Criteria

1. When `POST /_api/v3/attachments/:id/reextract` が呼ばれる, the apps/app shall 当該添付を抽出サービスに再送する。成功した場合は、新しい ES 文書を書き込んでから、その添付の他の文書 (以前の抽出結果、メタデータのみの文書) を削除する。抽出が失敗した場合は、登録済みの ES 文書を変えずに残し、ExtractionFailureLog への記録だけを行う <!-- derived from umbrella R11.2 -->
2. If 呼び出し元が admin でもページ編集権限者 (そのページを現在の権限で閲覧できる利用者) でもない、または添付もしくは親ページが存在しない (ページに属さない添付を含む), the apps/app shall これらを区別できない同一の 404 (`notfound_or_forbidden`、ID を含まない固定文言) を返却する (リポジトリの規約 `page-write-action-403-404.md` に従う)
3. Where `extractorUri` が未設定または空である (算出値 `isAttachmentFullTextSearchEnabled` が false), the apps/app shall 503 feature_disabled を返却する
4. The apps/app shall 再抽出結果の種別 (`kind`) だけをレスポンスに含め、抽出テキスト・ファイル情報・エラーメッセージは含めない
5. If 再抽出を最後まで進められなかった (実行の時点で添付が消えていた・ページに属さなくなっていた・機能が無効になっていた、または ES への書き込みなどで想定外の例外が起きた), the apps/app shall 500 `reextract_failed` を返却する
6. If 再抽出が制限時間 (`timeoutMs × 2 + 30 秒`。抽出の順番待ちの時間を含む) 内に終わらない, the apps/app shall 503 `reextract_timeout` を返却し、待つ人のいなくなった処理 (順番待ち、ファイルの読み込み、抽出サービスへの要求と再試行) を止める。同じ添付への同時の要求は 1 回の抽出にまとめ、同時実行の上限を理由に要求を拒否しない (抽出の順番を待つ)
7. When 再抽出が最後まで進んで 200 を返す (抽出サービスがそのファイルについて失敗を返した場合を含む), the apps/app shall 監査ログに `ATTACHMENT_REEXTRACT` を記録する。拒否または失敗で終わった要求の記録は `UNSETTLED` のままにする

### Requirement 8: 抽出失敗の永続化と監視 <!-- derived from umbrella R12.1, R12.4 -->

**Objective:** GROWI 管理者として、抽出失敗が発生している添付を特定したい、問題の原因追跡と対策を行うため

#### Acceptance Criteria

1. When 抽出処理が失敗する, the apps/app shall 対象添付の識別子、ファイル形式、ファイルサイズ、失敗理由コードを構造化ログに記録する <!-- derived from umbrella R12.1 -->
2. The apps/app shall 抽出処理の成功/失敗件数およびレイテンシを監視システムが収集できる形で公開する <!-- derived from umbrella R12.4 -->
3. The apps/app shall 抽出失敗を `ExtractionFailureLog` コレクションに永続化し、90 日の TTL で自動失効させる
4. The apps/app shall 失敗ログを `GET /_api/v3/admin/attachment-search/failures` で取得可能にする

> AC 2 は、GROWI 共通の OpenTelemetry の HTTP 計測で満たす。抽出サービスの呼び出しの件数と時間が、応答の状態コードごとに集計される。抽出サービスを呼ぶ前の失敗は含まれず、構造化ログ (AC 1) と ExtractionFailureLog (AC 3 / 4) で分かる。専用の計測を足さない理由は research.md 15 にある。

### Requirement 9: 既存機能との互換性 <!-- derived from umbrella R14.1, R14.4, R14.5 -->

**Objective:** GROWI.cloud 運用者として、新機能が既存テナントの検索品質や応答性を悪化させないことを保証したい、共有 ES クラスタへの波及を防ぐため

#### Acceptance Criteria

1. Where `extractorUri` が未設定または空である (算出値 `isAttachmentFullTextSearchEnabled` が false), the apps/app shall 既存検索 (ページ本文・コメント) のレイテンシ、結果順序、API 応答形式を機能導入前と同一にする <!-- derived from umbrella R14.1 -->
2. The 添付 ES インデックス構成 shall 既存 Page インデックスの検索クエリ応答時間を `extractorUri` 設定前と比べて意味ある程度に劣化させない <!-- derived from umbrella R14.4 -->
3. When `extractorUri` 設定前後で検索 API が呼ばれる, the apps/app shall 既存クライアントが破壊的変更なしに応答を解釈できるよう API の後方互換を保つ <!-- derived from umbrella R14.5 -->
4. The apps/app shall `IPageWithSearchMeta.meta.attachmentHits` を optional フィールドとして追加し、既存の必須フィールド形状を変更しない
5. Where 機能が有効である, the apps/app shall 既存のキーワード検索 API (`GET /_api/search`) を、`facet` を付けないとき、または `facet=pages` のとき、機能が無効のときと同じ処理・同じ応答 (並べ替え・件数・ページ送りを含む) にする。`facet=attachments` は添付だけを対象にした検索とし、それ以外の `facet` の値は `{ ok: false, code: 400 }` で断る。ページ検索の結果のページに付ける添付ヒットは、ページ ID を受け取る別の要求 (`GET /_api/v3/search/attachments`) で返し、ページと添付の点数を混ぜた順位は作らない
6. If ページ検索の結果のページに付ける添付ヒットの取得 (`GET /_api/v3/search/attachments`) で、権限確認か添付の検索が失敗するか時間の上限を超える, the apps/app shall 空の結果で隠さず、エラーを返す
7. When 添付だけを対象にした検索 (`GET /_api/search?facet=attachments`) が結果を返す, the apps/app shall 各項目の `data` に、ページ検索と同じ形のページ文書を入れる。MongoDB に無いページの項目は返さず、`meta.hitsCount` は除く前の項目数にする。ページのパス・本文・コメントも検索語に一致する項目には、ページ検索と同じ強調表示付きの抜粋 (`meta.elasticSearchResult`) を、ページ検索と同じ条件で入れる。抜粋の取得が失敗するか時間の上限を超えたときは、抜粋を付けずに項目を返す
8. When 添付だけを対象にした検索の項目に抜粋を入れる, the apps/app shall その項目に、ページ検索と同じブックマーク数 (`meta.bookmarkCount`) も入れる

### Requirement 10: API 利用者 (AI など) からの添付検索

**Objective:** AI エージェントや外部のツールの開発者として、添付ファイルを対象にした検索を、公開されている API の仕様書 (OpenAPI) と、それから生成される SDK を通して使いたい。MCP サーバなどの AI 向けのツールから、添付ファイルの本文も検索できるようにするため

#### Acceptance Criteria

1. The apps/app shall 検索結果のページの添付ヒットの取得 (`GET /_api/v3/search/attachments`) を、公開する apiv3 の OpenAPI 文書に載せる。要求の引数、応答の形 (添付ヒットと本文の抜粋を含む)、エラーの状態とエラーコードを書く
2. The apps/app shall 添付だけを対象にした検索 (`GET /_api/search?facet=attachments`) の応答の形を、apiv1 の OpenAPI 文書の応答の定義に書く。各項目の添付ヒット (`meta.attachmentHits`) と、応答全体の `meta` の `facet`・`hitsCount`・`primaryResultIncomplete` を含める
