# Research & Design Decisions

## Summary
- **Feature**: `activity-log-attempt-collision`
- **Discovery Scope**: Extension（既存の監査ログの記録の仕組みの不具合修正。軽い調査）
- **Key Findings**:
  - 記録が消える原因は、activities コレクションの一意索引 `user_1_target_1_action_1_createdAt_1` と、`recordFailsafeAttempt` がすべての重複エラー（P2002）を良性として捨てる扱いの組み合わせ。
  - 主キーの重複とこの索引の重複は、Prisma のエラーの `meta.target`（`"_id_"` か索引名か）で区別できる（手元で実測）。
  - 起動時に `ActivityService.createTtlIndex` が `Activity.createIndexes()` を呼び、Mongoose のスキーマに書かれた索引を作る。索引を一意でなくするには、migration だけでなく Mongoose スキーマの宣言も外す必要がある（残すと、同じ名前で一意の索引を作ろうとしてぶつかる）。

## Research Log

### 記録が消える条件の再現
- **Context**: change-proposal の `write-routes.integ.ts`「identical 404」テストが CI で間欠的に 5 秒の時間切れになった（2026-12-02、run 46946979863）。
- **Sources Consulted**: CI ログ、手元での 31 回・40 回の繰り返し実行、`recordFailsafeAttempt` に一時的に足したログ。
- **Findings**:
  - 失敗した回は毎回、待っている `ACTION_UNSETTLED` 行だけが存在しなかった。ほかの 3 件のリクエストの行は残っていた。
  - そのとき `recordFailsafeAttempt` は P2002 を受け取っており、`meta.target` は `user_1_target_1_action_1_createdAt_1` だった。4 件の失敗リクエストは同じ利用者・target なし・同じ action で、到着時刻（`createdAt`）が同じミリ秒に重なっていた。
  - 主キーが重複したときの `meta.target` は `"_id_"` だった（同じ id で 2 回 `createByParameters` を呼んで確認）。
- **Implications**: テストは正しく、直すべきは製品側。主キーの重複（同じリクエストの二重記録）だけが「捨ててよい重複」である。

### 索引の由来と依存
- **Context**: 索引を一意でなくしても困る箇所がないかを確かめた。
- **Sources Consulted**: `git log -S "unique: true" -- packages/app/src/server/models/activity.ts`（5cdbba6aca、2021-08-25「create activity model and activityDefine util」、PR #4188 / #4792）、`src` 全体の検索。
- **Findings**:
  - 索引は activity モデルを最初に作ったときからあり、一意にした理由はコミットにも PR にも書かれていない。
  - Prisma の複合一意キー（`userId_target_action_createdAt`）を使うコードは生成物以外に無い。
  - 重複を弾くことを前提にした呼び出し元は見つからない。同じリクエストの二重記録は、id を先に採番して主キーで防いでいる（activity-log の design）。
- **Implications**: 索引を一意でなくしても、壊れる呼び出し元は無い。

### 索引を管理している場所
- **Context**: 索引をどこで作るかで、変更の仕方が変わる。
- **Sources Consulted**: `apps/app/src/server/models/activity.ts`、`apps/app/src/server/service/activity.ts`（`createTtlIndex`）、`.claude/rules/model.md`、`apps/app/src/migrations/20260730120000-rename-ttl-timestamp-to-wip-expired-at.js`、`apps/app/docker/docker-entrypoint.ts`。
- **Findings**:
  - Mongoose スキーマが `{ user, target, action, createdAt }` を `unique: true` で宣言している。`schema.prisma` は同じ索引を `@@unique(..., map: "user_1_target_1_action_1_createdAt_1")` として宣言している。
  - アプリの起動時に `createTtlIndex` が `Activity.createIndexes()` を呼ぶ。スキーマに一意の宣言が残っていると、同じ名前の一意でない索引とぶつかって（IndexOptionsConflict）、起動時のこの処理が例外を投げる。
  - `.claude/rules/model.md` は、新しい索引は migration で作り、Mongoose スキーマには書かないとしている。Mongoose スキーマを消す前に索引を migration へ移す、ともしている。
  - Docker の起動処理は、サーバーを立ち上げる前に migrate-mongo を実行する。統合テストのひな型 DB も、全 migration を実行してから使われる。
- **Implications**: この索引は migration の持ち物に移す。Mongoose スキーマからは宣言を外し、`schema.prisma` は `@@index` に変える。

### テスト用 DB でこの索引を作っているもの
- **Context**: どのテストが、どの変更で通るようになるかを決めるため。
- **Sources Consulted**: `apps/app/test/setup/mongo/global-setup.ts`、`apps/app/test/setup/migrate-mongo.ts`、`apps/app/src/migrations/` 全体の検索（`activit` に一致するものは 0 件）。
- **Findings**:
  - `MONGO_URI` なし（手元）では migration を一切走らせない。`MONGO_URI` あり（CI）では、migration を実行したひな型 DB を各テストファイルが複製する。
  - activities の索引を作る migration は今まで無い。テスト用 DB にこの一意索引を作っていたのは、どちらの場合も Mongoose の宣言だけだった。
- **Implications**: 時刻が重なった記録が残ることを確かめるテストは、Mongoose の宣言を外した時点で通る。既存環境の更新で直ることは migration の統合テストでしか確かめられないので、そのテストでは「一意の索引がある状態」を自分で作ってから `up` を実行する。

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| A. 索引を一意でなくする | 同じキー・同じ名前で、一意でない索引に作り直す | 原因そのものを取り除く。記録の時刻を変えない。確定した記録の側も同時に直る | 既存環境では migration で索引を作り直す時間がかかる | 採用 |
| B. 重なったら時刻を 1ms ずらして書き直す | P2002 を受けたら `createdAt` を進めて再試行する | 索引に触れない | 監査ログの時刻が実際の到着時刻とずれる。確定した記録の側にも同じ処理が要る。再試行の回数を決める必要がある | 不採用 |
| C. 捨てずにログへ出すだけ | `recordFailsafeAttempt` で索引の重複を logger.error にする | 変更が小さい | 記録は失われたまま（Requirement 1.1・1.2 を満たさない） | 不採用（A の補助としてのみ使う） |
| D. 索引を消す | 一意でない索引も作らない | 最も単純 | この索引のキーを使う問い合わせが遅くなるかを確かめていない | 不採用（Requirement 3.3 の確認が要る） |

## Design Decisions

### Decision: 索引を、同じキー・同じ名前の一意でない索引に作り直す
- **Context**: Requirement 1.1・1.2。別々のリクエストの記録が、時刻が重なっても弾かれないようにする。
- **Alternatives Considered**: 上の表の B・C・D。
- **Selected Approach**: migration で、一意の `user_1_target_1_action_1_createdAt_1` があれば消し、同じキー・同じ名前の一意でない索引を作る。すでに一意でない索引なら何もしない。
- **Rationale**: 一意である理由が残っていない（同じリクエストの二重記録は主キーで防いでいる）。キーと名前を変えないので、問い合わせの使う索引は変わらない（Requirement 3.3）。
- **Trade-offs**: 既存環境では、更新時に索引の作り直しが走る。activities は TTL で古い行が消えるので、大きさは保持期間ぶんに限られる。
- **Follow-up**: 作り直しの間（索引を消してから作り終えるまで）は migration の実行中でアプリは動いていない前提。Docker の起動処理の順序（migrate → server）で確かめた。

### Decision: 索引の持ち主を Mongoose スキーマから migration に移す
- **Context**: 起動時の `Activity.createIndexes()` が、スキーマに書かれた一意の索引を作ろうとする。
- **Alternatives Considered**:
  1. Mongoose スキーマの宣言から `unique: true` だけを外す。
  2. Mongoose スキーマから宣言ごと外し、migration だけが作る。
- **Selected Approach**: 2。
- **Rationale**: `.claude/rules/model.md` の方針（新しい索引は migration が作り、Mongoose スキーマには書かない）に合う。1 でもぶつからないが、同じ索引を 2 か所で定義することになり、片方だけ変えたときに再びずれる。
- **Trade-offs**: 新規インストールでも migration が索引を作る必要がある。migration は起動前に必ず実行されるので問題ない。

### Decision: `recordFailsafeAttempt` が捨てる重複を主キーの重複に限る
- **Context**: Requirement 1.3・2.1。今は、どの一意索引の重複でも「同じ id が書き込み済み」とみなして黙って捨てている。
- **Alternatives Considered**:
  1. 索引を一意でなくするだけで、`recordFailsafeAttempt` は変えない。
  2. `meta.target` が `"_id_"` のときだけ捨て、それ以外の P2002 は他のエラーと同じく logger.error に出す。
- **Selected Approach**: 2。
- **Rationale**: 捨ててよい理由（同じリクエストの記録がすでにある）が成り立つのは主キーの重複だけ。コードの判定を、その理由どおりにそろえる。将来別の一意索引が増えても、記録が黙って消えることはなくなる。
- **Trade-offs**: Prisma が `meta.target` に入れる値に依存する。統合テストで実際の値（`"_id_"`）を確かめる。

### Decision: 確定した記録の側（settle）は変えない
- **Context**: Requirement 1.2。確定した記録も同じ索引で弾かれうる。
- **Findings**: settle の呼び出し元（`service/activity.ts`）は、書き込みの例外を logger.error に出している。黙っては捨てていない。
- **Selected Approach**: 索引を一意でなくすれば弾かれなくなるので、settle の流れは変えない。ただし今のログは `logger.error('Settle activity failed', err)` で、どのリクエストの記録が失われたかが分からず Requirement 1.3 を満たさないため、このログに `activityId` を含める。

## Risks & Mitigations
- 既存環境の activities に、ほかの理由で同じ 4 つの値を持つ行がすでにある場合 — 一意の索引があったので、今は存在しない。新しい索引は一意でないので、作り直しは失敗しない。
- `down` で一意の索引に戻すとき、修正後に入った「同じ時刻の行」があると作れない — `down` は失敗をそのまま投げる（黙って行を消さない）。巻き戻しは稀で、その場合は利用者の判断で重複を整理する。
- Prisma の `meta.target` の値が将来の版で変わる — 統合テストで、主キーの重複が捨てられること（行が 1 件のまま）と、別々の記録が残ることの両方を確かめる。

## References
- `.kiro/specs/activity-log/design.md` — 「unique index は id 事前採番で意味が変わらない」とした箇所（558 行目付近）と、`recordFailsafeAttempt` の重複の扱い（441・453・581・599 行目付近）
- `.claude/rules/model.md` — 索引は migration で作るという方針
- `apps/app/src/migrations/20261117120000-add-indexes-to-extractionfailurelogs.js` と `.integ.ts` — 索引 migration と、その統合テストの手本
