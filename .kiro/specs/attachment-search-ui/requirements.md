# Requirements Document

## Project Description (Input)

### 背景と問題

上流 spec `attachment-search-indexing` によって、添付ファイルのテキストが Elasticsearch にインデックスされ、ページ検索の結果のページについて添付ヒットを返す API (`GET /_api/v3/search/attachments`) と、添付だけを対象にした検索 (`GET /_api/search?facet=attachments`) が提供される。添付ヒットの形は `IPageWithSearchMeta.meta.attachmentHits[]` (optional) である。しかしサーバ側の API だけでは、エンドユーザと管理者に添付ヒットの存在が可視化されず、機能としては未完結である。本 spec は apps/app クライアント側の UI 統合を担い、(1) 検索結果画面 (左ペイン集約 / 右ペインプレビューでの添付ヒット表示 / 検索対象の切り替え)、(2) 添付ファイル一覧モーダルの個別再抽出ボタン、(3) 管理画面 (設定 / 一括再インデックスチェックボックス / 抽出失敗可視化) の 3 領域を新規コンポーネントと既存コンポーネントの最小差分拡張で提供する。

### スコープ

- **In**: 既存 SearchPage / PageAttachmentList / ElasticsearchManagement への拡張。新規コンポーネント群 (一覧の行の添付の一致ボタン / 右ペインとモーダルの添付ヒット表示 / 添付ファイルごとの一覧 / 検索対象の切り替え / `ReextractButton` / `AttachmentSearchSettings` / `AttachmentExtractionFailures` / `AttachmentRebuildOption`) と SWR hooks を feature module 配下に集約。機能無効時の UI 完全隠蔽。
- **Out**: apiv3 エンドポイント実装、ES 連携、Config 永続化 (上流 `attachment-search-indexing` 責務)。抽出サービス本体 (`attachment-search-text-extractor` 責務)。添付ビューア本体の変更、PDF インラインプレビュー、形式別詳細ファセット、抽出テキストの全文プレビュー表示、選択的再インデックス UI。

詳細は [brief.md](./brief.md) を参照。

## Introduction

本 spec は GROWI の添付ファイル全文検索機能のクライアント側 UI 層を担う。上流 `attachment-search-indexing` spec が提供する検索 API (ページ検索の結果のページに添付ヒットを返す `GET /_api/v3/search/attachments` と、添付だけを対象にした検索 `GET /_api/search?facet=attachments`。添付ヒットの形は `IPageWithSearchMeta.meta.attachmentHits[]`) と admin 系 apiv3 エンドポイントを消費し、エンドユーザ検索体験と管理者運用体験を完結させる。

UI 拡張は 3 領域に分かれる。第 1 に検索結果画面で、一覧の各ページの行に付ける添付の一致ボタンと、右ペインのプレビュー (lg 未満ではモーダル) での添付ヒットの表示、添付ファイルごとの一覧、および検索の対象を「すべて」「ページのみ」「添付ファイルのみ」で切り替える選択肢を提供する。既定は「すべて」で、ページの一覧を先に表示し、表示中のページの添付ヒットを後から取得して付け足す。ページと添付の点数を混ぜた順位は扱わない。第 2 に添付ファイル一覧モーダルで、各添付行に「再抽出」ボタンを追加し、成功/失敗を toast でフィードバックする。第 3 に管理画面 (`ElasticsearchManagement`) で、抽出サービスの接続先 URI と limits を編集するフォーム、rebuildIndex の「添付も対象にする」チェックボックス、抽出失敗可視化パネルを追加する。なお、機能の有効/無効を表す独立したトグルは**提供しない**。機能の有効化判定は上流 spec で「ES 有効 AND `extractorUri` 設定済み AND `extractorToken` 設定済み」の算出値として導出され、UI には SSR prop (`searchConfig.isAttachmentFullTextSearchEnabled: boolean`) として供給される。soft-disable (緊急停止) は管理者が URI を空文字にクリアして保存するか、トークンを削除することで実現する。

本 spec は上流 (`attachment-search-indexing`) が定めた型と API 契約に UI を**追従させる**責務に限定する。したがって上流の API 応答形状・Config キー名・進捗通知イベント名の変更は本 spec の Revalidation Trigger となる。

## Boundary Context

- **In scope (feature responsibility)**:
  - 検索結果画面 (`SearchPage` / `SearchResultList` / `SearchResultContent`) への添付ヒット表示統合
  - 検索対象の切り替え UI と state 管理
  - 検索条件の欄の「フィルター」を、画面案に合わせて 1 つのドロップダウンにまとめること (3.8)
  - ページ検索の結果のページに付ける添付ヒットの取得 (ページ検索の結果を受け取るたび、そのページの id を 20 件ずつに分けて要求する) と、取得中・取得失敗の表示
  - 添付ファイル一覧モーダル (`PageAttachmentList`) への個別「再抽出」ボタン追加と結果フィードバック UI
  - 管理画面 (`ElasticsearchManagement`) への設定セクション・ガイダンス表示・rebuildIndex チェックボックス・失敗ログパネル追加
  - 機能有効/無効に応じた UI 全体の表示制御 (機能ゲート hook)
  - UI 側 SWR hooks (名前と一覧は design.md の File Structure Plan)
  - UI 側で消費する DTO 型と props shape の確定
  - 機能無効時に既存検索・添付モーダル・admin 画面の表示を維持すること。ただし「フィルター」のまとめ方 (3.8) と検索結果画面の見た目の調整 (3.9) は添付ファイル全文検索とは独立した画面の変更なので、機能の有効/無効によらず適用する
- **Out of scope (explicitly not owned)**:
  - apiv3 エンドポイントの実装 (`POST /attachments/:id/reextract` / `GET|PUT /admin/attachment-search/config` / `GET /admin/attachment-search/failures` / `PUT /search/indices` の `includeAttachments` 受理) は上流 `attachment-search-indexing` spec
  - Config キーの定義と MongoDB 永続化は上流 `attachment-search-indexing` spec
  - `IPageWithSearchMeta.attachmentHits[]` の型定義とサーバ側での構築は上流 `attachment-search-indexing` spec
  - ES 連携 / ES インデックス mapping / AttachmentService ハンドラ登録 / pageEvent 権限追従は上流 `attachment-search-indexing` spec
  - 抽出サービス本体 (`attachment-search-text-extractor` spec)
  - 添付ビューア本体の改修 (既存ビューアへ遷移するだけ)
  - PDF インラインプレビュー、形式別詳細ファセット、抽出テキスト全文プレビュー、選択的再インデックス UI
- **Adjacent expectations (this feature relies on these)**:
  - 上流 `attachment-search-indexing` spec が `IPageWithSearchMeta.meta` に optional `attachmentHits[]` を追加し、後方互換を保って検索 API 応答を返す
  - 上流 spec の `GET /_api/search` は、`facet=attachments` を付けない限り、機能が有効でも従来のページ検索と同じ処理・同じ応答 (並べ替え・件数・ページ送りを含む) を返し、添付ヒットを付けない
  - 上流 spec の `GET /_api/v3/search/attachments` は、受け取ったページ ID (重複を除いて 20 件まで) のうち閲覧者が本文の抜粋を見てよいページの添付ヒットを返し、失敗や時間切れはエラーで返す (空の結果で隠さない)
  - 上流 spec の `GET /_api/search?facet=attachments` は、添付ヒットを点数順に、親ページごとにまとめて返す。件数 (`total`) は返さない
  - 上流 spec が `POST /_api/v3/attachments/:id/reextract`、admin 系 apiv3 (`config` / `failures`)、`PUT /_api/v3/search/indices` の `includeAttachments` フラグを提供する
  - 上流 spec が Config キー `app:attachmentFullTextSearch:*` (`extractorUri` / `extractorToken` / `timeoutMs` / `maxFileSizeBytes` の 4 キー。`extractorToken` は書き込みだけができ、値は返らない。旧 `enabled` / `maxConcurrency` は削除済み) の読み書き API を提供する
  - 上流 spec が SSR prop `searchConfig.isAttachmentFullTextSearchEnabled: boolean` を「ES 有効 AND `extractorUri` 設定済み AND `extractorToken` 設定済み」の算出値として供給する (shape は `boolean` で不変)
  - 上流 spec が Socket.io `AddAttachmentProgress` / `FinishAddAttachment` / `AttachmentRebuildingFailed` イベントを発行する
  - 上流 spec の `PUT /_api/v3/search/indices` (`includeAttachments=true`) は作り直しの完了を待たずに応答し、実行中の再要求には 409 `rebuild_in_progress` を返す
  - 既存 SearchPage / SearchResultList / SearchResultContent / PageAttachmentList / ElasticsearchManagement が拡張可能な構造を維持している
  - 既存 Jotai + SWR パターン、既存 i18n パイプライン、Turbopack + Next.js Pages Router 構成、`@growi/ui` の `Attachment` 行アクション props 拡張点

## Requirements

### Requirement 1: 検索結果リスト (左ペイン) の添付の一致
<!-- derived from umbrella R5.1〜R5.5 -->

**Objective:** As a GROWI 利用者, I want 検索結果の各ページに、添付ファイルにも一致したことと一致した数が分かる印が付くこと, so that ページ中心のナビゲーションを維持したまま添付の一致に気付き、たどれる

#### Acceptance Criteria

1. When 検索の対象が「すべて」または「ページのみ」で検索クエリが実行される, the 検索結果リスト shall 結果を親ページ単位に 1 行ずつ表示する <!-- derived from umbrella R5.1 -->
2. When 当該ページに 1 件以上の添付ヒットが存在する, the 検索結果リスト shall 行の本文の抜粋の横に、添付のアイコンと一致した添付ファイルの数を強調の印付きで示すボタン (以下「添付の一致ボタン」) を表示し、一致した添付ファイルの名前を補助の情報として示す。ボタンの有無で行の高さを変えない <!-- derived from umbrella R5.2 -->
3. When 画面幅が lg 以上で添付の一致ボタンが押される, the 検索結果リスト shall 当該ページを選択状態にし、右ペインのプレビューで添付ファイルの一致を開いた状態にする <!-- derived from umbrella R5.3 -->
4. The 検索結果リスト shall 添付の一致ボタンの数を、一致した添付ファイルの数として数え、同じ添付ファイルの中の複数の一致箇所を 1 件と数える。受け取った添付ヒットが上流の 1 ページあたりの上限に達しているときは、ほかにも一致がありうるので、数を「N 以上」の形 (日本語では「N件以上」、各言語の自然な表し方) で示す <!-- derived from umbrella R5.4 -->
5. While 検索の対象に「添付ファイルのみ」が選ばれている, the 検索結果リスト shall 一致した添付ファイルを 1 件ずつ 1 行で表示し、各行にファイル形式のアイコン、ファイル名 (省略するときも拡張子を残す)、位置 (`label`) とファイルサイズ、一致した部分の抜粋 (2 行。ファイル名だけが一致したときはその旨)、添付先のページのパスと名前を含める。同じ添付ファイルの複数の一致箇所は 1 行にまとめ、最上位の箇所の位置と抜粋を示す。ほかの箇所の数は示さない <!-- derived from umbrella R5.5 -->
6. When 検索の対象が「すべて」でページ検索の結果を受け取る, the 検索結果リスト shall 添付ヒットの取得を待たずにページの一覧を表示し、表示中のページの添付ヒットを後から取得して、届いたページの行に添付の一致ボタンとして付け足す
7. When 検索結果の続き (2 ページ目以降) を読み込む, the 検索結果リスト shall 新しく表示したページについても、1 ページ目と同じ方法で添付ヒットを取得して付け足す
8. If 添付ヒットの取得に失敗する, the 検索結果リスト shall ページの一覧を表示したまま、添付の一致ボタンの位置に再試行の操作を出し、添付ヒットを取得できなかったことを、添付ヒットが無い場合と区別できる形で示す
9. While 当該ページの添付ヒットを取得中である, the 検索結果リスト shall 添付の一致ボタンの位置に、押せない状態で取得中であることを示す。取得が終わっても行の高さを変えない
10. While 検索の対象に「添付ファイルのみ」が選ばれている, the 検索結果リスト shall 行の選択のチェックボックスと、選択したページへの一括操作を表示しない
11. While 検索の対象に「添付ファイルのみ」が選ばれている, the 検索結果リスト shall 行のファイル名を添付本体を開くリンク (2.3 と同じ開き方)、添付先のページのパスと名前をそのページへのリンクとし、行のそれ以外の部分を押したときに 2.9 の動きをする。行はキーボードでも選べ、一覧の中の位置を支援技術に伝える (「すべて」の行と同じ)

### Requirement 2: 検索結果プレビュー (右ペイン) とモーダルの添付ヒット表示
<!-- derived from umbrella R6.1〜R6.5 -->

**Objective:** As a GROWI 利用者, I want ページ選択時にどの添付でマッチしたかをプレビューで確認したい, so that マッチ箇所に素早く到達できる

#### Acceptance Criteria

1. When 左ペインで添付ヒットを持つページが選択される, the 検索結果プレビュー shall 本文とは別の「添付ファイルの一致」の表示 (タブ) に、一致した添付ファイルの数 (1.4 と同じ数え方と示し方) とともに当該ページの添付ヒットを表示する <!-- derived from umbrella R6.1 -->
2. The 検索結果プレビュー shall 各添付ヒットについて、添付ファイル名、ファイル形式、ファイルサイズ、`label`、マッチスニペット、および添付本体を開く手段を示す <!-- derived from umbrella R6.2 -->
3. When 添付本体を開く操作が行われる, the 検索結果プレビュー shall 既存の添付ビューアで当該添付本体を開く <!-- derived from umbrella R6.3 -->
4. Where 選択ページに添付ヒットが 2 件以上存在する, the 検索結果プレビュー shall 関連度最上位の添付ヒットを最初に示し、残りの添付ヒットにも到達できるようにする <!-- derived from umbrella R6.4 -->
5. Where 選択ページに添付ヒットが存在しない, the 検索結果プレビュー shall 「添付ファイルの一致」の表示を、一致した添付ファイルの数を 0 として、選べないことが見た目でわかる状態で出す <!-- derived from umbrella R6.5 -->
6. While 選択ページの添付ヒットを取得中である, the 検索結果プレビュー shall 「添付ファイルの一致」の表示を選べない状態で出し、取得中であることを示す
7. If 選択ページの添付ヒットの取得に失敗する, the 検索結果プレビュー shall 「添付ファイルの一致」の表示に失敗したことを示し、開いたときに理由と再試行の操作を示す
8. When 画面幅が lg 未満で添付の一致ボタンが押される, the 検索結果画面 shall 当該ページのパスと名前、および当該ページの添付ヒットだけを、ページの操作 (いいね・ブックマークなど) を持たない GROWI のモーダルで表示する。各添付ヒットの内容は 2.2 と同じにする
9. When 検索の対象が「添付ファイルのみ」で添付ファイルの行が選択される, the 検索結果画面 shall 画面幅が lg 以上なら添付先のページのプレビューを「添付ファイルの一致」を開いた状態で表示し、lg 未満なら 2.8 のモーダルを表示する。いずれも選んだ添付ファイルの一致を最初に示す
10. When 「添付ファイルの一致」から本文の表示に切り替えられる, the 検索結果プレビュー shall 最初から本文を表示していたときと同じく、本文の中の検索語の一致箇所が見える位置で本文を表示する。すでに本文を表示してスクロールしていたときは、その位置を保つ

### Requirement 3: 検索対象の切り替え
<!-- derived from umbrella R7.1〜R7.5 -->

**Objective:** As a GROWI 利用者, I want 検索の対象を「すべて」「ページのみ」「添付ファイルのみ」で切り替えられること, so that 本文が一致しないページの添付も探せ、ふだんはページ検索をそのまま使える

#### Acceptance Criteria

1. The 検索結果画面 shall 検索条件の欄に、検索の対象を「すべて」「ページのみ」「添付ファイルのみ」から 1 つ選ぶドロップダウンを、選んでいる対象の名前とともに表示する。画面幅が lg 未満では、このドロップダウンを 1 行の幅いっぱいに置き、名前が長くてもほかの操作を押し出さない <!-- derived from umbrella R7.1 -->
2. The 検索結果画面 shall 「すべて」を既定の検索対象にする <!-- derived from umbrella R7.2 -->
3. While 「すべて」が選ばれている, the 検索結果画面 shall 従来のページ検索の結果を、従来の並べ替え・件数の表示・続きの読み込みとともに表示し、各ページの添付ヒットを補足として付け足す (Requirement 1) <!-- derived from umbrella R7.3 -->
4. While 「添付ファイルのみ」が選ばれている, the 検索結果画面 shall 添付ヒットのみを添付ファイルごとに、親ページ情報と `label` 付きで表示する (Requirement 1.5)。並べ替えの操作は「関連度順」を示したまま選べない状態にし、件数は示さない <!-- derived from umbrella R7.4 -->
5. Where 機能が無効化されている (URI 未設定または空である場合を含む、SSR prop `isAttachmentFullTextSearchEnabled` が false の状態), the 検索結果画面 shall 検索対象の切り替えを表示せず、添付ヒットの取得も行わない <!-- derived from umbrella R7.5 -->
6. While 「ページのみ」が選ばれている, the 検索結果画面 shall 従来のページ検索の結果を従来どおりに表示し、添付ヒットを取得しない
7. When 同じ検索語・同じ条件で検索がもう一度実行される, the 検索結果画面 shall ページ検索の結果を取り直す従来の挙動と同じく、添付ヒットと「添付ファイルのみ」の検索結果も取り直して表示する
8. While 画面幅が xl 以上である, the 検索結果画面 shall 絞り込みの項目 (作成者・更新者・タグ・グループ) と検索範囲の選択 (「/user 下も含む」「/trash 下も含む」) を、1 つの「フィルター」のドロップダウンの中にまとめて表示する。ドロップダウンを閉じていても、効いている条件の数をボタンに、条件の内容をその下の行に示し、そこから 1 つずつ外せるようにする。各項目を変えたときの検索の動きと、xl 未満のモーダルは変えない
9. The 検索結果画面 shall 機能の有効/無効と検索の対象によらず、次の見た目にする。一覧の抜粋で一致した語に、プレビューと同じ強調の印を付ける。検索条件の欄の操作 (検索の対象・並べ替え・フィルター) は同じ高さと角の形にそろえ、並べ替えの操作は名前の分の幅だけをとる。操作が折り返したときも行の間をあける。サイドバーがドロワーになり画面の左上に開閉のボタンが出るとき、検索語の入力欄をそのボタンに重ねない。一覧は左右の余白と右の枠線を持たず、各行は左右に同じ余白をとる。行の余白は、同じ行の部品を使う配下のページの一覧と同じパスのページの一覧にも同じく適用する

### Requirement 4: 添付ファイル一覧モーダルの個別再抽出 UI
<!-- derived from umbrella R11.1, R11.3, R11.4, R11.5 -->

**Objective:** As a GROWI 管理者 (または権限を持つユーザ), I want 添付ファイル一覧から特定の添付だけを再抽出操作できること, so that 全体再インデックスを回さずに個別修正が行える

#### Acceptance Criteria

1. Where 機能が有効化されている (URI が設定済みで SSR prop `isAttachmentFullTextSearchEnabled` が true の状態), the 添付ファイル一覧モーダル shall 各添付行に「再抽出」ボタンを表示する <!-- derived from umbrella R11.1 -->
2. When 再抽出処理が完了する, the 添付ファイル一覧モーダル shall 成功または失敗の結果を toast 等のフィードバックでユーザに表示する <!-- derived from umbrella R11.3 -->
3. If 再抽出処理が失敗する, the 添付ファイル一覧モーダル shall エラー概要を表示し、管理者が原因を推測できる最低限の情報 (失敗種別または理由) を含める <!-- derived from umbrella R11.4 -->
4. Where 機能が無効化されている (URI 未設定または空である場合を含む、SSR prop `isAttachmentFullTextSearchEnabled` が false の状態), the 添付ファイル一覧モーダル shall 「再抽出」ボタンを表示しない <!-- derived from umbrella R11.5 -->

### Requirement 5: 管理画面の設定 UI と 有効化時のガイダンス
<!-- derived from umbrella R9.3 + 設定 UI 表示部分 -->

**Objective:** As a GROWI 管理者, I want 添付ファイル全文検索機能の接続先 URI・トークンと limits を 1 つの画面で操作でき、機能を有効にした際に必要な後続操作が分かる形で提示されること, so that 設定ミスや運用ミスを防げる

#### Acceptance Criteria

1. The 管理画面 shall `ElasticsearchManagement` 画面内に「添付ファイル全文検索」セクションを表示し、抽出サービス URI (`extractorUri`)、抽出サービスのトークン (`extractorToken`)、抽出タイムアウト (`timeoutMs`)、最大ファイルサイズ (`maxFileSizeBytes`) の 4 つの設定項目を管理者が閲覧・編集・保存できる入力フォームとして提供する。独立した有効/無効トグルは**提供しない** (機能の有効化は URI とトークンの両方が保存されていることで成立し、soft-disable は URI を空文字にクリアするか、トークンを削除することで実現する)
2. When 管理者の保存によって機能が無効から有効に変わる (URI とトークンの両方がそろう。どちらを先に保存してもよい), the 管理画面 shall 既存添付を検索対象に取り込むには別途一括再インデックスを実行する必要がある旨を明示するガイダンスを保存成功後に表示する <!-- derived from umbrella R9.3 -->
3. If 設定値 (`extractorUri` の URI 形式、または数値項目) が形式要件を満たさない, the 管理画面 shall 該当フィールドにバリデーションエラーを表示し、保存操作を抑止する
4. Where 管理者でないユーザが当該画面にアクセスしようとした場合, the 管理画面 shall 既存 admin 画面と同じ権限制御に従いアクセスを遮断する
5. The 管理画面 shall トークンの値を表示せず、設定済みかどうかだけを示す。トークンの入力欄を空のまま保存したときは保存済みのトークンを変えず、トークンを削除する操作を入力欄とは別に提供する
6. Where 4 つの設定項目が環境変数で固定されている (上流 spec の `env:useOnlyEnvVars:app:attachmentFullTextSearch` が有効な状態), the 管理画面 shall 設定項目を読み取り専用で表示し、環境変数で管理されていることを示して、保存の操作を提供しない

### Requirement 6: 管理画面の一括再インデックス UI
<!-- derived from umbrella R10.1, R10.3, R10.5 -->

**Objective:** As a GROWI 管理者, I want 既存 rebuildIndex 機能から添付も同時にインデックス化できること、かつ進捗が見えること, so that 機能有効化後の取り込みをセルフサービスで完了できる

#### Acceptance Criteria

1. The 管理画面の既存 rebuildIndex UI shall 「添付も対象にする」チェックボックスを追加し、機能が有効な場合はデフォルト ON の状態で表示する <!-- derived from umbrella R10.1 -->
2. While 一括再インデックスが実行中, the 管理画面 shall Socket.io イベントに基づき処理済み件数と総件数を管理者が視認可能な形で表示する <!-- derived from umbrella R10.3 -->
3. Where 機能が無効化されている (URI 未設定または空である場合を含む、SSR prop `isAttachmentFullTextSearchEnabled` が false の状態), the 管理画面 shall 「添付も対象にする」チェックボックスを非表示または無効化する <!-- derived from umbrella R10.5 -->
4. When 添付を含む一括再インデックスの失敗通知 (`AttachmentRebuildingFailed`) を受け取る, the 管理画面 shall 失敗したことを管理者に表示し、再度作り直しを実行できる状態に戻す
5. If 添付を含む一括再インデックスの実行中に作り直しを要求して 409 `rebuild_in_progress` が返る, the 管理画面 shall 作り直しが進行中であることを表示し、新たな作り直しを始めない

### Requirement 7: 管理画面の抽出失敗可視化 UI
<!-- derived from umbrella R12.2, R12.3 -->

**Objective:** As a GROWI 管理者, I want 抽出失敗の発生状況を管理画面から参照できること, so that 問題発生時に原因追跡の手がかりを得られる

#### Acceptance Criteria

1. The 管理画面 shall 直近の抽出失敗件数と、直近の失敗サンプル (数件) の概要 (添付識別子、ファイル形式、ファイルサイズ、失敗理由コード、発生時刻を含む) を一覧形式で表示する <!-- derived from umbrella R12.2 -->
2. Where 機能が無効化されている (URI 未設定または空である場合を含む、SSR prop `isAttachmentFullTextSearchEnabled` が false の状態), the 管理画面 shall 抽出失敗情報セクションを非表示にする <!-- derived from umbrella R12.3 -->
3. If 失敗一覧 API の取得が失敗する, the 管理画面 shall エラー状態をユーザに通知し、既存 admin 画面の他機能の表示を阻害しない
