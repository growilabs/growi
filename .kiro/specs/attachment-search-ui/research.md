# Research: attachment-search-ui

_Generated: 2026-04-17 (3-way split から派生)。2026-11-24 に、今の API と master の画面に合わせて設計を作り直したときの調査と判断で書き直した。2026-12-18 に、画面案 (Claude Design の page「improvement」) に合わせた要件の書き直しを受けて、検索結果画面の設計を作り直した (7)_

本 spec (画面) の設計判断に関わる調査と判断を記録する。サーバ側や抽出サービス側の調査は、それぞれの spec の research.md にある。

## Summary

- **Discovery の種類**: 既存の画面の拡張 (light discovery)。新しいライブラリは入れない
- **重要な発見**:
  1. 検索結果の一覧は `@tanstack/react-virtual` で見えている行だけを描画する。行ごとに添付ヒットを SWR で引けば、要求は見えている行の組だけに出る
  2. 行の部品 (`PageListItemL`) もプレビュー (`SearchResultContent`) も、ページ文書の `path`・`revision`・`lastUpdateUser` などを使う。添付だけの検索の項目がページ ID しか持たないと描けない
  3. 既存の作り直しの hook (`useIndexManagement`) は `FinishAddPage` で完了とするので、添付の段階が続く間に作り直しを押せてしまう

## 1. 検索結果画面の今の作り (master、2026-11-24 に確認)

- `SearchPage.tsx` は `useSWRINFxSearch` (`stores/search.tsx`、`useSWRInfinite`) で、1 回に `customize:showPageLimitationL` 件 (既定 50) ずつ読む。読んだまとまりは `mergeInfiniteSearchResult` (`features/search/client/util/infinite-search-result.ts`) で 1 つの一覧にする
- 次を読むのをやめるのは、前のまとまりの `meta.hitsCount` が 1 回に読む件数に満たないとき (`getSearchInfiniteKey`)。`mergeInfiniteSearchResult` は `fetchedCount >= total` でも終わりと判定する
- 失敗したまとまりは `setSize(size)` で読み直す (保存されていないまとまりだけが取り直される)。改名・削除は `mutateSearchInfiniteChunks` で、`'/search/infinite'` で始まるキーのまとまりを書き換える
- サーバに送る検索語は、`?q=` (演算子を含む) に `createSearchQuery` が `-prefix:/trash` / `-prefix:/user` を足したもの。`SearchPage` は名前付きの検索 (`nq`) を使わない (常に null)
- `SearchResultList` は `@tanstack/react-virtual` で、見えている行と前後 5 行だけを描画する。行の高さは描画後に測り直す
- 行は `PageListItemL` (`client/components/PageList/`)。行全体が `role="button"` でクリックでき、押すとそのページが選ばれる。外から中身を渡す口は無い
- 選ばれたページは `SearchPageBase` が `IPageWithSearchMeta` のまま持ち、`SearchResultContent` に渡す。プレビューは `data.revision` で本文を読み、`PagePathNav` でパスを出す
- 本文の抜粋 (`elasticSearchResult.snippet`) が無い行は、`useSWRxPageInfoForList` (`GET /_api/v3/page-listing/info`) で本文の冒頭を取る

## 2. 上流の API の今の契約 (2026-11-25 にコードで確認)

- `GET /_api/v3/search/attachments?q=&pageIds=`: `pageIds` は重複を除いて 1〜20 件。`q` は decode しない。応答 `{ enrichments }`。失敗と 500ms 超過は 500、機能が無効なら 503 `feature_disabled`
- `GET /_api/search?facet=attachments`: `q` を 1 回 decode する (ページ検索と同じ)。`limit` は 1〜200 (既定 50)。応答の `meta` は `{ facet: 'attachments', total: null, hitsCount, primaryResultIncomplete }`。各項目の `data` はページ検索と同じページ文書 (`tags` は無い)。`meta` は `attachmentHits` と、ページ自身も検索語に一致したときだけページ検索と同じ `elasticSearchResult`。`meta.bookmarkCount` は抜粋の入った項目にだけ入る (上流 Req 9.8)。MongoDB に無いページの項目は落とし、`hitsCount` は落とす前の数 (上流 Req 9.7、PR #12330)
- 添付だけの検索の窓 (`collect-visible-attachment-hits.ts`): `from + size` 件のページに届くまで、添付ヒットを点数順に倍々で取り、権限で選り分ける。窓は最大 200 件で、どの `offset` でも同じ範囲で頭打ちになる
- `POST /_api/v3/attachments/:id/reextract`: ゲストと読み取り専用の利用者は断る。ファイルの抽出が失敗しても 200 で、`outcome.kind` で種類を返す (文は返さない)。429 は本文にコードが無い
- `GET|PUT /_api/v3/admin/attachment-search/config`: トークンは返さず `hasExtractorToken` だけ。PUT はトークンの項目を省くと保存済みのトークンを変えない。URI は http/https だけを通し、クラウドのメタデータの宛先を断る (400 `invalid_extractor_uri`)。GET の `config.useOnlyEnvVars` が、4 つの設定が環境変数 (`env:useOnlyEnvVars:app:attachmentFullTextSearch`) で固定されているかを返す (上流 Req 5.7)。固定されているときの PUT は何も保存せず、409 `config_locked_by_env_vars` を返す (上流 Req 5.8)
- `GET /_api/v3/admin/attachment-search/failures`: `{ items, total }`。理由コードは 8 種類。同じ添付・同じ理由は 1 時間に 1 行にまとまり、90 日で消える
- `PUT /_api/v3/search/indices` の `includeAttachments: true`: 完了を待たずに応答し、実行中なら 409 `rebuild_in_progress`。ページの作り直しの後に添付を作り直す。ページの段階が失敗すると `RebuildingFailed` と、同じ文の `AttachmentRebuildingFailed` の両方が届く。進行中かどうかを問い合わせる API は無い
- SSR prop `searchConfig.isAttachmentFullTextSearchEnabled` は、基本レイアウトのページと管理画面の検索ページに届く。クライアントの atom はまだ無い

## 3. 既存の部品の拡張点

- **添付ファイル一覧**: `@growi/ui` の `Attachment` (`packages/ui/src/components/Attachment.tsx`) の行の操作はダウンロードと削除で固定されている。操作を足すには `packages/ui` の変更が要る。`@growi/ui` は公開パッケージではない
- **添付の「In Use」**: データベースの状態ではなく、モーダルが本文に添付の ID が含まれるかをその場で調べた目印である。検索では区別しない (上流 research.md 13)
- **管理画面**: `IndexManagementSection` は作り直しの操作の下に `extraContent` を出せる。`ElasticsearchManagementPage` は、ページの索引の管理と監査ログの索引の管理を並べている
- **添付を開く先**: 添付の `filePathProxied` は `/attachment/<id>`。これを新しいタブで開くのが、既存の添付の表示である

## 4. 設計の判断 (2026-11-24)

### 4.1 添付ヒットは 20 ページの組ごとに、行から SWR で引く

- 判断: 読み込んだまとまりごとに先頭から 20 件ずつ組にし、`['/search/attachments', 送る検索語, 組のページ ID]` をキーに SWR で取る。各行とプレビューは、自分のページの組のキーで同じ値を引く
- 理由:
  - 一覧は見えている行だけを描画するので、要求は見えている行の組だけに出る。「表示中のページの添付ヒットを取る」(要件 1.6) がそのまま成り立つ
  - 同じ組を見る行が何行あっても、SWR が同じキーの要求を 1 回にまとめる
  - ページ検索のまとまりに書き込まないので、改名・削除の書き換えや読み直しと干渉しない
  - まとまりごとに区切るので、続きを読み込んでも前の組のキーが変わらない
- 採らなかった案:
  - まとまりを受け取るたびに、そのまとまりの全部の組を `SearchPage` でまとめて取る: 見えていない行の分まで取る。まとまりの一部が失敗したときの持ち方も別に作る必要がある
  - 添付ヒットを `useSWRInfinite` のまとまりに書き込む: `mutateSearchInfiniteChunks` の書き換えと、保存の有無で取り直しを決める読み直しの仕組みに混ざる
  - 一覧全体の先頭から 20 件ずつ区切る: 1 回に読む件数 (50) が 20 で割り切れないと、続きを読み込んだときに最後の組のキーが変わり、取り直しになる
- 受け入れた費用: 行を削除すると、そのまとまりの中で後ろの組の区切りがずれて取り直しになる

### 4.2 失敗は組ごとに、行とプレビューで示す

- 判断: 組の要求が失敗したら、その組の行とプレビューに「確認できませんでした」と再試行の操作を出す。SWR の自動の再試行は止める。503 `feature_disabled` は失敗として見せず、添付の表示を出さない
- 理由: 失敗の単位は要求の単位 (組) と同じにするのがいちばん単純で、再試行もその組のキーの取り直しだけで済む。失敗はまれ (ES の障害か時間切れ) なので、行ごとの表示が並ぶ場面は少ない
- 取得中の表示は 7.6 で決め直した (行のボタンの位置に押せない印を出す)

### 4.3 「添付ファイル」を対象にした検索は、続きの読み込みを `hitsCount < limit` で終える (上流 research.md 14.1)

- 判断: 前のまとまりの `hitsCount` が `limit` に満たなければ終わり。`primaryResultIncomplete` は fetcher で例外にする
- 理由: 窓はどの `offset` でも上位 200 件で頭打ちになり、各要求が同じ範囲を見るので、短い応答の後に続きは出ない (2 を参照)。失敗をデータとして返すと SWR がまとまりを保存し、読み直しで取り直されない
- `mergeInfiniteSearchResult` は使わない: `total` が null だと `fetchedCount >= total` が成り立ち、最初のまとまりで終わりと判定される

### 4.4 添付だけの検索の項目には、サーバがページ文書と抜粋を入れる (上流 Req 9.7)

- 判断: 上流の `GET /_api/search?facet=attachments` が、ページ検索と同じ `findPageListByIds` でページ文書を `data` に入れる。MongoDB に無いページは落とし、`hitsCount` は落とす前の数にする
- 理由:
  - 行の中心は親ページ (どのページの添付か) なので、ページの情報を後から取ると、届くまで行に何も書けない。ページ検索で添付ヒットを後から付け足すのは、添付ヒットが補足の情報だからである
  - 複数のページ ID からページ文書 (`path`・`revision`・`lastUpdateUser`・`updatedAt`) をまとめて返す API は無い。`/page-listing/info` は付随情報だけ、`/page-listing/item` と `/page` は 1 回に 1 ページ
  - サーバはページ検索で同じ関数を使っており、1 回呼ぶだけで済む。新しい API も、画面からの追加の要求も要らない
  - 項目の形がページ検索と同じになるので、一覧とプレビューの部品をそのまま使える
- ページ自身も検索語に一致した項目には、ページ検索と同じ抜粋も入れる。添付で見つけたページでも、本文の一致した箇所を見て中身を判断できる (上流 research.md 14.3)
- 採らなかった案: 画面がページ ID の一覧から別の要求でページ文書を取る。新しい API が要り、要求も増える (2026-11-24 に利用者と検討)

### 4.5 検索対象の切り替えは `SearchPage` の state にする

- 判断: `useState<SearchTarget>('all')` (2026-12-18 に 3 つの選択肢と既定「すべて」に変えた。7.1)。URL には載せない
- 理由: 切り替えを読むのは `SearchPage` と、そこから渡す中身だけなので、atom にする必要が無い。URL に載せると、戻る・進むの動きと、ほかの検索の入口からの扱いを決める必要が出る。要件はそれを求めていない
- 前の設計の Jotai atom (`activeFacetAtom`) はやめる。3 つのタブを複数の部品から読んでいた前提が無くなった

### 4.6 添付を含む作り直しは別の hook で持ち、既存の hook は変えない

- 判断: `useAttachmentRebuild` が PUT と socket のイベントから添付の段階の状態を持つ。作り直しの操作は `isRebuildEnabled && !isRunning` のときだけ押せる
- 理由: 既存の `useIndexManagement` は監査ログの索引の管理でも使われている。添付の段階を入れると、両方の画面の動きに影響する。ページの段階の進み具合と完了はこれまでどおり既存の hook が出せばよい
- ページの段階の失敗では、既存の hook が `RebuildingFailed` を通知するので、続いて届く `AttachmentRebuildingFailed` は通知しない (同じ文の通知が 2 回出るのを防ぐ)
- 失敗の理由は、`AttachmentRebuildingFailed.error` (英語の文) をそのまま出す 。管理者向けで、文のままでも原因を追える

### 4.7 設定の区画は、環境変数で固定されているときは読み取り専用にする (上流 Req 5.7)

- 判断: 上流の GET `/config` の `useOnlyEnvVars` が true なら 4 つの設定を読み取り専用で出し、保存の操作を出さない。トークンの入力欄を足す (要件 5.1 / 5.5)
- 理由: GROWI.cloud では運用側が 4 つの設定を環境変数で固定し、利用組織の管理者に上書きさせない。固定されているかが分からないと、画面は編集できるように見えるのに、保存すると 409 で断られる。トークンは機能が有効になる条件の 1 つなので、入力欄が無いと自前の運用では画面から機能を有効にできない (2026-11-20 に利用者と決定)

### 4.8 管理画面の外の機能の判定は SSR の値、管理画面の中は設定の API の値を使う

- 判断: 検索結果画面と添付ファイル一覧は `isAttachmentFullTextSearchEnabledAtom` (SSR の値) を使う。管理画面の設定・作り直しの選択・失敗の区画は、どれも設定の取得 API の `isAttachmentFullTextSearchEnabled` を使い、atom を読まない
- 理由: 管理者以外は設定の API を呼べない。管理画面では、保存の直後に画面を読み込み直さずに切り替える必要がある。設定の API の値なら、保存の後の `mutate` で 3 つの区画がそろって切り替わる。作り直しの選択だけを atom で判定すると、初めて設定を保存した直後に「作り直しが必要」と案内しながら、添付を含める選択が読み込み直すまで出ず、ページだけの作り直しが走ってしまう

## 5. Design Synthesis

- **一般化**: 行のボタン、プレビューのタブ、モーダルの添付ヒットは、どれも「1 ページの添付ヒットの状態」を表示する同じ問題である。`useAttachmentHits(context, pageId)` 1 つにまとめた。数え方と「以上」の判定とピン留めも、純粋関数 `summarizeAttachmentHits` 1 つにまとめた (7.5)。既存部品への拡張は「要素か、要素を返す関数の差し込み口」の形にそろえた (`renderSnippetAside` / `renderBody` / `renderResultList` / `leadingControl` / `additionalActions`。7.2)
- **作るか、使うか**: 新しいライブラリは使わない。無限読み込み・要求のまとめ・キャッシュは SWR、状態は Jotai、表示は Bootstrap と既存の部品で足りる
- **単純化**:
  - 前の設計の `activeFacetAtom`、`score` による並べ替え、再抽出の後の一覧の取り直し、`requiresReindex` の常時の通知、`AttachmentHitViewProps` への詰め替えをやめた。サーバの順と `IAttachmentHit` をそのまま使う
  - 実行中に機能が無効になった場合 (503) のために共有の状態を持たず、組ごとに `unavailable` として扱う。どの組も同じ 503 を受けるので、結果は同じになる
  - 2026-12-18: 一覧の項目を書き換える仕組み (`keyHead`) と、項目の添付ヒットをそのまま使う経路 (`inline`) をやめた (7.8)
  - 既存の `useIndexManagement` を変えず、添付の段階だけを別の hook にした

## 6. 前の設計から変えたこと (2026-11-24)

- 「全体 / ページ / 添付」の 3 つのタブ (`SearchResultFacetTabs`) は、「ページ / 添付ファイル」の切り替えにした (上流 research.md 12)
- 呼び先を「apiv3 /search」としていたのは誤りで、ページ検索と添付だけの検索は apiv1 の `/_api/search` である
- 右ペインのカードを「プレビューの最上部」に置くことは要件から外し、形と置き場所は見た目の案で決める (2026-11-20 に利用者と決定)

## 7. 画面案に合わせた作り直し (2026-12-18)

要件 1〜3 を画面案に合わせて書き直したことを受けた判断。画面案のボードは design.md の「見た目の決定」にまとめた。

### 7.1 検索対象は「すべて」「ページのみ」「添付ファイルのみ」の 3 つ

- 判断: `SearchTarget = 'all' | 'pages' | 'attachments'`、既定は `'all'`。「すべて」と「ページのみ」はどちらも従来のページ検索で、違いは添付ヒットを取るかどうかだけである
- `resetKey` には `target === 'attachments'` だけを含める。「すべて」と「ページのみ」は一覧が同じなので、切り替えで選択とプレビューを消さない。SWR のキーも同じなので、ページ検索を取り直さない

### 7.2 差し込み口は位置に合わせて 4 つにする

- 行: 前の設計の `extraContent` (抜粋の下) をやめ、`renderSnippetAside` (抜粋の右) にした。抜粋は `<Clamp lines={2}>` で 2 行に切り詰められているので、その横に置き、差し込み口があるときは抜粋の欄を 2 行分の高さに固定すれば、ボタンの有無や取得の前後で行の高さが変わらない (要件 1.2 / 1.9)。固定しないと、取得の後にボタンが消えた行で抜粋の幅が広がり、2 行だった抜粋が 1 行に収まって行が縮む。差し込み口は要素ではなく関数にする。`PageListItemL` は `memo` され、行に渡す値の参照を保つことで描き直しを抑えている (`SearchPageBase.rerender.spec.tsx`) ので、行ごとに新しい要素を渡すとそれが崩れる
- プレビュー: 前の設計の `headerContent` (パスと本文の間に要素を足すだけ) ではタブを表せない。`renderBody` (本文の入れ物を受け取って包む関数) にし、feature がタブの列と「添付ファイルの一致」の内容を足す。`SearchResultContent` は添付の検索を知らないままでいられる。タブの一覧を受け取る形も考えたが、タブの中身が hook を使う部品なので、要素を返す関数のほうが単純である
- 一覧: `SearchPageBase` に `renderResultList` を足し、「添付ファイルのみ」の一覧に差し替える。選んだページの持ち方、検索が変わったときに先頭のページを選ぶ動き、`InfiniteScroll` は `SearchPageBase` のまま使える
- 検索条件の欄: `extraControls` は操作の列の最後にあり、ドロップダウンを先頭に置けない。lg 未満でドロップダウンだけを 1 行の幅いっぱいにする必要もあるので、`leadingControl` を足した。並べ替えは表示したまま選べなくする (要件 3.4) ので、`SortControl` に `disabled` を足した (`isEnableSort` は出すか出さないかしか選べない)

### 7.3 「添付ファイルのみ」のプレビューとモーダルは、添付ヒットを取り直す (2026-12-18 に利用者と決定)

- 判断: 一覧の行は `facet=attachments` の項目の添付ヒットから作る。プレビューとモーダルの添付ヒットは、「すべて」と同じ `GET /_api/v3/search/attachments` で、選んだページの組の分を取り直す。選んだ添付ファイルが取り直した結果 (1 ページあたり上位 5 件) に入らないときは、一覧の行の分を先頭に足す
- 理由: `facet=attachments` の各ページの添付ヒットは、権限確認の窓 (`collect-visible-attachment-hits.ts`) の終わりで打ち切られ、打ち切ったかどうかは応答に出ない。窓は `from + size` ページに届いたところで終わるので、まとまりの後ろのほうのページほど、最上位の添付ヒットしか入っていないことが多い。そのまま数えると数が実際より少なく出て、「N件以上」も付けられない
- 採らなかった案: 一覧の項目の添付ヒットをそのまま使う。追加の要求は無いが、数が少なく出ても分からない
- 費用: 選んだページの組 1 つにつき 1 回の要求 (20 ページ分)。行を選び替えても、同じ組なら増えない
- タブの有無と数は、取り直した添付ヒットに選んだ添付ファイルを足した後で決める。取り直した結果が空でも、選んだ添付ファイルのタブが消えないようにするためである

### 7.4 「添付ファイルのみ」の行の並びは、サーバの並びのまま

- 上流は添付ヒットを点数順に取り、親ページごとにまとめて返す (`groupByPage`)。行はこの順に、添付ファイルごとにまとめて並べる。そのため、ある親ページの下位の添付ファイルが、次の親ページの最上位の添付ファイルより前に並ぶことがある
- `IAttachmentHit` に点数が無いので、画面で並べ直すことはできない。画面案のボードも、親ページごとにまとまった並びを前提にしている

### 7.5 数は添付ファイルの数で、上限に達したら「N件以上」

- 判断: 純粋関数 `summarizeAttachmentHits` が、添付ヒットを `attachmentId` ごとにまとめ、数・「以上」かどうか・ピン留めした添付ファイルを先頭にした並びを返す。行のボタン、タブの数、モーダル、パネルがこれを使う。「添付ファイルのみ」の行は `foldAttachmentHits` で同じまとめ方をする
- 「以上」の判定は、受け取った添付ヒットの数が 1 ページあたりの上限 (`ATTACHMENT_HITS_PER_PAGE`、5) に達しているかどうかである。上限は一致箇所の数なので、1 つの添付ファイルの 5 か所で上限に届くと「1件以上」になる (2026-12-18 に利用者に説明済み)
- 上限の値: サーバの定数 `ATTACHMENT_HITS_PER_PAGE` を `features/search-attachments/interfaces/attachment-search.ts` へ移し、サーバと画面が同じ定数を読む。画面に同じ値をもう 1 つ書くと、上限を変えたときに判定がずれるためである。上流のコードへの変更はこの移動だけで、値と動きは変えない
- 文言: i18next の `{{count}}` で言語ごとに持つ (ja「{{count}}件以上」、en / fr「{{count}}+」、ko「{{count}}개 이상」、zh「{{count}}个以上」)

### 7.6 取得中と失敗の表示

- 行: 取得中は押せないボタン (添付のアイコンと読み込み中の印)、失敗は「再試行」のボタン。前の設計では、取得中の行に何も出さなかった (ちらつきを避けるため) が、要件 1.9 で印を出すことにした。ボタンは抜粋の横で高さが変わらないので、出たり消えたりしても行は動かない
- プレビュー: タブの列は常に出し、「添付ファイルの一致」のタブだけを状態で変える。0 件でタブが消えても、タブの列の高さは変わらないので本文の位置がずれない
- 失敗の単位は前の設計 (4.2) と同じく組である

### 7.7 プレビューのタブとピン留めは atom で持つ

- `SearchResultContent` は `key={page._id}` でページごとに作り直されるので、「このページは添付ファイルの一致を開く」という指示は外に置く必要がある。`attachmentPreviewFocusAtom` に `{ pageId, tab, pinned }` で持ち、`pageId` が違えば無視する
- 添付の一致ボタンは atom を書くだけにし、クリックは行に伝えてページを選ばせる (既存の行のクリックの動きを使う)。lg 未満では行のクリックが何もしないので、ボタンがモーダルを開く
- 本文は「添付ファイルの一致」を開いている間も外さず隠すだけにする。外すと、本文の読み込み (`RevisionLoader`) と検索語の位置へのスクロール (`useKeywordRescroll`) をタブを切り替えるたびにやり直すためである

### 7.8 前の設計から外したもの

- `mutateSearchInfiniteChunks` に `keyHead` を渡せるようにする変更と、`applySearchItemMutation` を型によらず使えるようにする変更: 「添付ファイルのみ」の行にはページの操作が無く、一覧のまとまりを書き換える場面が無くなった
- `AttachmentHitsSource` の `inline` (一覧の項目の添付ヒットをそのまま使う): 7.3 で取り直すことにした
- 「添付ファイルのみ」でページの本文の冒頭を取ること (`useSWRxPageInfoForList`): 行にページの抜粋を出さないので要らない
- 「添付ファイルのみ」の見出しの所要時間: `IFacetedSearchResultMeta` に `took` が無い

### 7.9 同じ添付ファイルのほかの一致箇所の数は出さない (2026-12-18 に利用者と決定)

- 判断: 同じ添付ファイルの複数の一致箇所は 1 行 (プレビューとモーダルでは 1 件) にまとめ、最上位の箇所の位置と抜粋だけを出す。画面案にあった「p.3 ほか 1 か所」の「ほか N か所」はやめた
- 理由: どちらの取り方でも、ページごとの添付ヒットは打ち切られる (「添付ファイルのみ」の一覧は権限確認の窓で、プレビューとモーダルの取り直しは 1 ページあたり 5 件で)。打ち切ったかどうかが分からないので数が少なく出ることがあり、一覧とプレビューで同じ添付ファイルの数が食い違う。数が合わないなら出さないほうがよい、と利用者が判断した。画面案のボードからも消した

### 7.10 並びを説明する見出しは出さない (2026-12-18 に利用者と決定)

- 判断: 「添付ファイルのみ」の一覧の見出し (画面案の「添付ファイルを関連度の高い順に表示」) は出さない。並べ替えの操作を「関連度順」のまま選べない状態にするだけで、関連度で並んでいることは伝わる
- 理由: 並びは親ページごとにまとまっていて (7.4)、「添付ファイルの関連度順」と書くと実際の並びとずれる。正確に書くと長くなる。中身の細かな並び方まで見出しで説明する必要は無い、と利用者が判断した。画面案のボードからも消した

## 参照

- 上流の設計: [../attachment-search-indexing/design.md](../attachment-search-indexing/design.md)
- 上流の判断の記録: [../attachment-search-indexing/research.md](../attachment-search-indexing/research.md) (8.7 速さ、10.1 見えない添付、12 `facet=all` をやめた理由、13 本文で使われていない添付)
- 元の調査: [../attachment-search/research.md](../attachment-search/research.md)
