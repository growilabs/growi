# Requirements Document

## Project Description (Input)

### 誰が困っているか

管理者設定「ユーザーページを無効にする」（`security:disableUserPages`）を有効にした GROWI の管理者。管理画面の説明は「すべてのユーザーページに対する作成・閲覧・編集・複製ができなくなり、ページツリーや最近の変更、検索結果などにも表示されなくなる」と約束している。

### 今の状況

この設定は、閲覧を判定する中心の関数には入っておらず、ページの API や画面などのルートごとに判定を足す形で作られてきた（2026-01 以降）。そのため、新しい入口ができるたびに判定が漏れ、#12521（AI の編集）と #12523（AI がページを読む道具、リビジョンの API）で後から塞ぐことが続いている。調査では、設定が有効でもユーザーページについて答えてしまう入口が、本文や内容を返すもので 9（書き出し、`.md`、`/revisions/diff`、一括書き出し、`/page-listing/info`、共有リンク経由のコメントと添付、`/user` そのものへの添付・コメント・タグ・Yjs など）、パスや付随情報を返すもので約 12、止まっていない書き込みで約 9 見つかった。断り方も入口ごとにばらばら（403、「User pages are disabled」、「見つからないか閲覧不可」）で、`/user` そのものを通す入口もある。

### 何を変えるか

設定の判定を、「閲覧者に見せてよいページを返す」上の層の関数（`Page.findByIdAndViewer` / `findByPathAndViewer` / `findByIdsAndViewer` / `countByIdAndViewer` / `countByPathAndViewer`、`PageQueryBuilder.addViewerCondition`、`addConditionToFilteringByViewerForList`、`isAccessiblePageByViewer`、`findPageAndMetaDataByViewer`）で効かせ、入口ごとの判定に頼らないようにする。公開範囲だけを見る下の層（`generateGrantCondition`、`addConditionToFilteringByViewer`、`addConditionToFilteringByViewerToEdit`）は変えない。配下をたどる削除・名前の変更・複製や、空の祖先ページの作成がこれを使っており、隠すだけの設定でページ木の整合を壊さないため。

ユーザーが決めたこと:

1. 管理者と本人（ページの持ち主）にも隠す。例外は作らない。
2. 設定が有効な間は、ユーザーページの削除と、`/user` の下からの名前の変更も断る。`change-proposal-core/research.md` に記録された「完全な削除は設定を確かめない」という決定を変える。
3. 共有リンク経由のコメントと添付も見せない（`certifySharedPage`、`certify-shared-page-attachment`、`findPageAndMetaDataByViewer` の共有リンクの分岐）。
4. 断るときの答えを、存在しないページと同じ「見つからないか閲覧不可」にそろえる。
5. 購読・ブックマーク・通知のデータは、設定が有効な間も消さずに残す。設定を戻せば元どおりになる性質を保つ。そのため、2026-12-07 の移行処理（閲覧できないページへの購読を消す）は、設定に左右されない下の層で判定するよう直す。

あわせて行うこと:

- まだ存在しないパスへの書き込み（名前の変更の移動先など）は、今ある `findUserPageWriteRefusal` に寄せる。
- 上の層を通らない一覧（ユーザーの活動の `buildListablePageFilter`）は個別に直す。
- 重複になった入口ごとの判定を消す。
- 下の層を使ってよいファイルを許可リストで縛る lint を足し、今後のずれを防ぐ。

未決（spec の中で調べてユーザーに確かめる）:

- ごみ箱の中の元ユーザーページ（`/trash/user/…`）も隠すか。
- vault にユーザーページを入れないようにするか。

対象のブランチは dev/8.1.x。出発点の調査報告は、引き継ぎ元のセッション（Change Proposal 8）から受け取ったもの（コードを読んだだけで、動かしての確認はしていない）。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
