# Brief: auditlog-index-alias-rebuild（auditlog-endpoint-search の amend spec）

## Amend target

- **対象 spec**: `auditlog-endpoint-search`
  - **変わる判断**: research.md の「監査ログのインデックスの再構築中、削除から作り直しまでの間は全プロセスの書き込みを止め、作り直しの衝突は削除して作り直す」。エイリアスの切り替えに置き換える。
  - **加わる約束**: 再構築中と再構築に失敗したときの振る舞い（Requirement 8〜10）。
  - **Revalidation Triggers**: 既存の項目には触れない。追加する項目は design.md を参照。

この spec は一時的なもので、tasks.md の最後のタスクで `auditlog-endpoint-search` に書き戻し、このディレクトリを削除する（`.claude/rules/spec-lifecycle.md`）。

## Problem

- 監査ログのインデックスの再構築は、インデックスを削除してから同じ名前で作り直す。その間に書き込みが届くと、誤った型でインデックスが自動作成される。これを防ぐために、MongoDB のコレクション、60 秒の期限、2 秒の待ち、3 回までの作り直しが必要になっている。それでも 3 回衝突すると失敗する。
- 再構築がインデックスを削除した後に失敗すると、インデックスは空か一部だけになる。失敗の通知はその場限りなので、画面を開き直すと記録が欠けていることが分からない。

## Desired Outcome

- 書き込みを止めずに再構築できる。書き込みを止める仕組みはなくなる。
- 再構築が途中で失敗したことが、画面を開き直しても分かる。

## Scope

- **In**: 監査ログのインデックスの再構築・正規化・状態の表示、既存の環境の移行、書き込みを止める仕組みの削除。
  - レビューの依頼 1「書き込みを止める仕組みをなくす」 → Requirement 8、10（移行）
  - レビューの依頼 2「再構築の失敗で記録が欠けたことが分かるようにする」 → Requirement 9
- **Out**: ページのインデックスの再構築（`rebuildIndex`）、管理画面の文言と見た目。

## 出典

- https://redmine.weseek.co.jp/issues/198525
- https://github.com/growilabs/growi/pull/12571#issuecomment-7951096809
