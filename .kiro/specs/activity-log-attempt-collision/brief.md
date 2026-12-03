# Brief: activity-log-attempt-collision

## Amend target

- **spec**: `activity-log`
- **変わる契約**:
  - design.md の「unique index `@@unique([userId, target, action, createdAt])` は id 事前採番で意味が変わらない。duplicate-key は finalizer 側で良性として握りつぶす」という前提（558 行目付近）と、`recordFailsafeAttempt` の「duplicate-key をすべて良性として握りつぶす」という扱い（441・453・581・599 行目付近）。別々のリクエストの記録が同じ時刻に重なると、この索引で弾かれて失われるため、前提を改める。
  - requirements.md の Requirement 4.1 は変えない（今の実装が満たせていない要件を、満たせるようにする）。この spec の Requirement 1〜3 は、書き戻すときに `activity-log` の Requirement 4 の末尾へ番号を足して追加する（既存の番号は振り直さない）。
- **Revalidation Triggers**: `activity-log` の design.md に Revalidation Triggers があれば、記録の保存先の制約（索引）の変更が下流の spec に影響しないかを書き戻し時に確かめる。

- **spec**: `activity-log-snapshot`
- **変わる契約**:
  - design.md の「unique index 衝突の回避」（添付ごとの記録の `target` を添付の `_id` にするので、複合一意索引に衝突しない）という説明と、それに続く「E11000 が発生しない」「unique index 衝突なし」「DOWNLOAD の unique index 衝突」などの記述（70・221・382・403・443・468・712・757 行目付近）。索引が一意でなくなるので、これらは衝突を前提にしない説明に改める。`target` を添付の `_id` にする設計そのものは変えない。

## 背景

change-proposal の `write-routes.integ.ts`「identical 404」テストが CI で間欠的に時間切れになった（2026-12-02、run 46946979863）。手元で 31 回中 3 回再現し、失敗した回は毎回 `user_1_target_1_action_1_createdAt_1` の重複エラー（P2002）で `ACTION_UNSETTLED` 行が失われていた。主キー（`_id_`）の重複と、この索引の重複は、エラーの `meta.target` で区別できる。
