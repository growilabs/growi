# Design Document

## Overview

監査ログ（activities）の複合索引 `user_1_target_1_action_1_createdAt_1` を、同じキー・同じ名前の**一意でない索引**に作り直す。あわせて、失敗時の試行記録を書く `recordFailsafeAttempt` が黙って捨てる重複を、**主キー（同じリクエストの記録）の重複だけ**に限る。

これにより、同じ操作者・同じ対象・同じ操作・同じミリ秒で重なった別々のリクエストの記録が、1 件ずつ残るようになる。1 つのリクエストの記録が二重に作られない仕組み（id を先に採番し、主キーの重複を良性として扱う）は今のまま保つ。

### Goals
- 時刻が重なった別々のリクエストの試行記録・確定した記録を失わない（Requirement 1.1・1.2）。
- 書き込めなかった記録を黙って捨てない（Requirement 1.3）。
- 同じリクエストの記録は 1 件のまま（Requirement 2）。
- 既存環境は更新だけで直り、既存の行は残る（Requirement 3）。

### Non-Goals
- すでに失われた記録の復元。
- 記録ゲート（どの操作を記録するか）、記録の中身、表示、保持期間（TTL）の変更。
- 索引のキーの見直しや削除（問い合わせへの影響を確かめていないため、キーと名前は変えない）。

## Amend target

- **spec**: `activity-log`
- **変わる契約**:
  - design.md の Data / 保存口の「unique index `@@unique([userId, target, action, createdAt])` は id 事前採番で意味が変わらない。duplicate-key は finalizer 側で良性として握りつぶす」（558 行目付近）。この索引は一意でなくなり、その持ち主は Mongoose スキーマから migration に移る。
  - design.md の `recordFailsafeAttempt` の「duplicate-key を良性として握りつぶす」（441・453・581・599 行目付近）。握りつぶすのは主キーの重複だけになり、それ以外の重複は他のエラーと同じく logger.error に出る。
  - requirements.md は変えない。この spec の Requirement 1〜3 は、書き戻すときに `activity-log` の Requirement 4 の末尾へ番号を足して追加する（既存の番号は振り直さない）。
- **Revalidation Triggers への影響**: `activity-log` の Revalidation Triggers の既存項目（`ACTION_UNSETTLED` の意味、事前作成の廃止、生成タイミング、新しい記録経路の規約）は変わらない。書き戻すときに「activities の複合索引は一意でない」という項目を足す。

- **spec**: `activity-log-snapshot`
- **変わる契約**:
  - design.md の「unique index 衝突の回避」と、それに続く「E11000 が発生しない」「unique index 衝突なし」「DOWNLOAD の unique index 衝突」などの記述（70・221・382・403・443・468・712・757 行目付近）。索引が一意でなくなるので、衝突を前提にしない説明に改める。添付ごとの記録の `target` を添付の `_id` にする設計は変えない（監査ログで添付を特定するための設計として残る）。
  - requirements.md は変えない。

## Boundary Commitments

### This Spec Owns
- activities の複合索引 `user_1_target_1_action_1_createdAt_1` の定義（一意でない索引として、migration が作る）。
- `schema.prisma` の activities モデルにある、この索引の宣言。
- Mongoose の activity スキーマから、この索引の宣言を外すこと。
- `recordFailsafeAttempt` が、どの重複エラーを「同じリクエストの記録がすでにある」とみなすかの判定。
- 確定した記録を書けなかったときのエラーログ（`service/activity.ts` の `update` リスナー）に、どのリクエストの記録かを示す `activityId` を含めること。
- `service/activity.ts` の `createActivity` が記録を書けなかったときのエラーログに、どの操作の記録かを示す `action`・`endpoint` と元の例外を含めること。

### Out of Boundary
- 記録ゲート（`shouldPersist` の判断）、`addActivity` の置き場所の規約、settle の流れ（`settleActivityRecord` と `service/activity.ts` の呼び出し。失敗時のエラーログの中身だけは This Spec Owns）。
- activities のほかの索引（`user_1`・`target_1_action_1`・`snapshot.username_1`・TTL の `createdAt_1`）と、TTL を作る `createTtlIndex` の処理。
- 記録の中身（snapshot）と監査ログ画面。
- change-proposal の `write-routes.integ.ts`（変更しない。修正後に間欠的な時間切れが止まることの確認にだけ使う）。

### Allowed Dependencies
- migrate-mongo の migration の書き方（`up(db)` / `down(db)` の名前付き export、`db.collection(...)` で索引を操作する）。
- Prisma のエラー型 `Prisma.PrismaClientKnownRequestError` と、その `code`・`meta.target`。
- 既存の `prisma.activities.createByParameters`（変えない）。

### Revalidation Triggers
- activities の複合索引が一意でなくなる。今後「同じ利用者・対象・操作・時刻の行は 1 件まで」を前提にした処理を足す場合は、その前提が成り立たないことに注意する（今はそのような呼び出し元は無い）。
- `recordFailsafeAttempt` は主キー以外の重複を logger.error に出すようになる。activities に新しい一意索引を足すと、その重複はエラーとしてログに出る（黙っては捨てられない）。

## Architecture

### Existing Architecture Analysis
- 失敗・中断したリクエストの試行記録は、`registerFailsafeFinalizer` が応答の終了時に `recordFailsafeAttempt` を呼んで作る。確定した記録は、`service/activity.ts` の `update` リスナーが `settleActivityRecord` を通して作る。どちらも `prisma.activities.createByParameters` で、先に採番した id を主キーとして書く。
- 1 つのリクエストについて、確定した記録と試行記録がぶつかったときは、同じ id（主キー）の重複になる。`recordFailsafeAttempt` はこれを良性として捨てる。今はこの判定が「どの一意索引の重複でも」になっている。
- 複合索引は Mongoose スキーマ（`models/activity.ts`）が `unique: true` で宣言し、起動時の `createTtlIndex` → `Activity.createIndexes()` で作られる。`schema.prisma` には同じ名前の `@@unique` がある（Prisma は索引を作らない。宣言だけ）。

### Architecture Pattern & Boundary Map

```mermaid
flowchart LR
  subgraph Request
    F[registerFailsafeFinalizer] --> R[recordFailsafeAttempt]
    L[activity update listener] --> S[settleActivityRecord]
  end
  R --> C[createByParameters]
  S --> C
  C --> DB[(activities)]
  M[migration 20261203120000] -->|作り直す: 一意でない索引| DB
  B[createTtlIndex / Activity.createIndexes] -->|この索引には触れない| DB
```

- 変えるのは、migration（新規）、Mongoose スキーマの索引宣言、`schema.prisma` の宣言、`recordFailsafeAttempt` の重複判定、settle 失敗時のエラーログの中身の 5 か所だけ。
- settle の流れと `createByParameters` は変えない。

### テスト用 DB での索引の出どころ
- 統合テストを `MONGO_URI` なしで回すと（手元）、migration は一切走らない（`test/setup/mongo/global-setup.ts`・`test/setup/migrate-mongo.ts`）。`MONGO_URI` ありで回すと（CI）、migration を実行したひな型 DB を各テストファイルが複製する。
- この複合索引を作る migration は今まで無く、テスト用 DB にこの一意索引を作っていたのは、どちらの場合も Mongoose の宣言（autoIndex と `createTtlIndex` の `Activity.createIndexes()`）だけである。
- したがって、時刻が重なった記録が残ることを確かめるテストは、Mongoose の宣言を外した時点で通る。既存環境の一意索引を作り直すこと（Requirement 3.2）は、migration 自身の統合テストでしか確かめられない。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Data / Storage | MongoDB（既存）+ migrate-mongo（既存） | 索引を一意でない索引に作り直す | 新しい依存は無い |
| ORM | Prisma 6（既存） | `@@unique` を `@@index` に変える。重複エラーの `meta.target` を読む | |
| ORM | Mongoose 6（既存） | スキーマから索引の宣言を外す | |

## File Structure Plan

### New Files
- `apps/app/src/migrations/20261203120000-make-activity-user-target-action-created-at-index-non-unique.js` — activities の複合索引を、同じキー・同じ名前の一意でない索引にする（`up`）。`down` は一意の索引に戻す。
- `apps/app/src/migrations/20261203120000-make-activity-user-target-action-created-at-index-non-unique.integ.ts` — 上の migration の統合テスト。

### Modified Files
- `apps/app/src/server/models/activity.ts` — `activitySchema.index({ user, target, action, createdAt }, { unique: true })` を消す。索引の持ち主が migration であることを短いコメントで示す。
- `apps/app/prisma/schema.prisma` — activities の `@@unique([userId, target, action, createdAt], map: "user_1_target_1_action_1_createdAt_1")` を `@@index` に変える（同じ `map:`）。
- `apps/app/src/server/service/activity/record-failsafe-attempt.ts` — 捨てる重複を、`meta.target` が主キー（`"_id_"`）のものに限る。それ以外は他のエラーと同じく logger.error に出す。
- `apps/app/src/server/service/activity/record-failsafe-attempt.integ.ts` — 同じ操作者・同じ時刻の失敗 2 件が 2 行とも残るケース（作成済み）。主キーの重複は 1 行のまま（既存の req 4.2 のケース）。主キーの重複で Prisma が返す `meta.target` が `"_id_"` であることを確かめるケースを足す。
- `apps/app/src/server/service/activity/record-failsafe-attempt.spec.ts` — 主キー以外の重複エラーが logger.error に出るケースを足す。
- `apps/app/src/server/service/activity.ts` — `update` リスナーの「Settle activity failed」のエラーログに `activityId` を含める。`createActivity` の「Create activity failed」のエラーログに `action`・`endpoint` と元の例外を含める。
- `apps/app/src/server/service/activity.spec.ts` — settle が失敗したときのエラーログに `activityId` が含まれるケースと、`createActivity` が失敗したときのエラーログに `action`・`endpoint`・元の例外が含まれるケースを足す。

## System Flows

```mermaid
flowchart TD
  A[recordFailsafeAttempt: createByParameters] -->|成功| OK[行が 1 件増える]
  A -->|P2002 かつ meta.target が _id_| D[同じリクエストの記録がある: 何もしない]
  A -->|それ以外の例外 / ほかの索引の P2002| E[logger.error: activityId・endpoint を出す]
```

- 索引が一意でなくなるので、同じ時刻の別々のリクエストは「成功」に進む。
- 主キーの重複だけが「何もしない」に進む（Requirement 2.1）。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 時刻が重なった別々の失敗リクエストの試行記録を 1 件ずつ残す | ActivityIndexMigration, ActivityMongooseSchema, PrismaSchema | `up(db)` | System Flows「成功」 |
| 1.2 | 時刻が重なった別々の確定した記録を 1 件ずつ残す | ActivityIndexMigration, ActivityMongooseSchema, PrismaSchema | `up(db)` | — |
| 1.3 | 書き込めなかった記録を黙って捨てずログに出す | RecordFailsafeAttempt, ActivityServiceUpdateListener, ActivityServiceCreateActivity | `recordFailsafeAttempt`, `update` リスナー, `createActivity` | System Flows「logger.error」 |
| 2.1 | 確定した記録と試行記録がぶつかったら確定した記録 1 件だけ | RecordFailsafeAttempt | `recordFailsafeAttempt` | System Flows「何もしない」 |
| 2.2 | 1 リクエストの記録を 2 件以上作らない | 主キー（既存）, RecordFailsafeAttempt | — | — |
| 3.1 | 更新前の記録を変えず消さない | ActivityIndexMigration | `up(db)` | Migration Strategy |
| 3.2 | 更新後は新規インストールと同じ挙動 | ActivityIndexMigration, ActivityMongooseSchema | `up(db)` | Migration Strategy |
| 3.3 | 一覧・絞り込みの結果を変えない | ActivityIndexMigration（キーと名前を変えない） | — | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| ActivityIndexMigration | migrations | 複合索引を一意でない索引に作り直す | 1.1, 1.2, 3.1, 3.2, 3.3 | MongoDB driver (P0) | Batch |
| ActivityMongooseSchema | server/models | 起動時に一意の索引を作らないようにする | 1.1, 1.2, 3.2 | Mongoose (P0) | State |
| PrismaSchema | prisma | 索引の宣言を実態に合わせる | 1.1, 1.2 | Prisma (P1) | State |
| RecordFailsafeAttempt | server/service/activity | 捨てる重複を主キーの重複に限る | 1.3, 2.1, 2.2 | Prisma error (P0) | Service |
| ActivityServiceUpdateListener | server/service | settle 失敗時のログに、どのリクエストの記録かを含める | 1.3 | logger (P1) | Service |
| ActivityServiceCreateActivity | server/service | `createActivity` 失敗時のログに、どの操作の記録かと元の例外を含める | 1.3 | logger (P1) | Service |

### migrations

#### ActivityIndexMigration

| Field | Detail |
|-------|--------|
| Intent | `user_1_target_1_action_1_createdAt_1` を、キー `{ user: 1, target: 1, action: 1, createdAt: 1 }` の一意でない索引にする |
| Requirements | 1.1, 1.2, 3.1, 3.2, 3.3 |

**Responsibilities & Constraints**
- 一意の索引があれば消してから、同じキー・同じ名前で一意でない索引を作る。
- すでに一意でない索引があれば何もしない（2 回実行しても同じ結果）。
- 索引が無い（新規インストール、またはコレクションが無い）ときは作る。`createIndex` はコレクションが無ければ作る。
- 行（ドキュメント）は読まない・書かない・消さない（Requirement 3.1）。
- キーの並びと名前は今と同じにする（Requirement 3.3）。

**Contracts**: Batch [x]

##### Batch / Job Contract
- Trigger: migrate-mongo の `up` / `down`（サーバー起動前の migrate、統合テストのひな型 DB 作成）。
- Input: `db`（migrate-mongo が渡す MongoDB の Db）。
- Output: `up` 後、activities に `name: "user_1_target_1_action_1_createdAt_1"`、`key: { user: 1, target: 1, action: 1, createdAt: 1 }`、`unique` 無しの索引が 1 つある。
- `down`: 一意でない索引があれば消し、同じキー・同じ名前で `unique: true` の索引を作る。修正後に同じ 4 つの値を持つ行が入っていると作成に失敗し、その例外をそのまま投げる（行を消して通すことはしない）。コレクションが無ければ何もしない。
- Idempotency: `up` は何度実行しても同じ索引の状態になる。

```js
// Shape only; the implementation decides the helper names.
export async function up(db) { /* drop the unique variant if present, then createIndex(KEY, { name: INDEX_NAME }) */ }
export async function down(db) { /* drop the non-unique variant if present, then createIndex(KEY, { name: INDEX_NAME, unique: true }) */ }
```

**Implementation Notes**
- 判定には `collection.indexes()` で同じ名前の索引を探し、`unique === true` かを見る。コレクションが無いときは `indexes()` が例外を投げるので、`listCollections` で先に確かめる（手本: `20261117120000-add-indexes-to-extractionfailurelogs.js` の `down`）。
- Risks: 既存環境の activities が大きいと、索引の作り直しに時間がかかる。activities は TTL で保持期間より古い行が消えるので、大きさは保持期間ぶんに限られる。

### server/models

#### ActivityMongooseSchema

| Field | Detail |
|-------|--------|
| Intent | 起動時の `Activity.createIndexes()` が一意の索引を作り直さないようにする |
| Requirements | 1.1, 1.2, 3.2 |

**Responsibilities & Constraints**
- `activitySchema.index({ user: 1, target: 1, action: 1, createdAt: 1 }, { unique: true })` を消す。宣言を残すと、起動時に同じ名前の一意でない索引とぶつかり（IndexOptionsConflict）、`createTtlIndex` が例外を投げる。
- `target_1_action_1` など、ほかの索引の宣言は変えない。

**Contracts**: State [x]

### prisma

#### PrismaSchema

| Field | Detail |
|-------|--------|
| Intent | `schema.prisma` の宣言を実際の索引に合わせる |
| Requirements | 1.1, 1.2 |

**Responsibilities & Constraints**
- `@@unique([userId, target, action, createdAt], map: "user_1_target_1_action_1_createdAt_1")` を `@@index([userId, target, action, createdAt], map: "user_1_target_1_action_1_createdAt_1")` に変える。
- Prisma は配備時に索引を作らない（`prisma db push` を実行しない）ので、この変更は生成されるクライアントの型（複合一意キーでの `findUnique` が無くなる）にだけ影響する。複合一意キーを使うコードは無い（research.md）。
- 変更後に `prisma generate` を実行する。

**Contracts**: State [x]

### server/service/activity

#### RecordFailsafeAttempt

| Field | Detail |
|-------|--------|
| Intent | 失敗・中断したリクエストの試行記録を 1 件作る。同じリクエストの記録がすでにあるときだけ何もしない |
| Requirements | 1.3, 2.1, 2.2 |

**Responsibilities & Constraints**
- `createByParameters` が `Prisma.PrismaClientKnownRequestError` で `code === 'P2002'` かつ `meta.target === '_id_'` を投げたときだけ、何もせずに返る。
- それ以外の例外（ほかの索引の P2002 を含む）は、今の「重複以外の失敗」と同じく logger.error に出して返る。ログには、どのリクエストの記録かが分かるよう `activityId` と `endpoint` を含める（Requirement 1.3）。
- 例外を呼び出し元へ投げない（今のまま。応答の終了処理を妨げない）。

**Dependencies**
- Outbound: `prisma.activities.createByParameters` — 行を作る (P0)
- External: `Prisma.PrismaClientKnownRequestError` — 重複の種類を見分ける (P0)

**Contracts**: Service [x]

##### Service Interface
```typescript
// Unchanged signature.
export async function recordFailsafeAttempt(
  activityId: string,
  context: PendingActivityContext,
): Promise<void>;
```
- Preconditions: `activityId` は `beginActivity` が採番した id。
- Postconditions: 試行記録が 1 件作られる。または、同じ id の記録がすでにあって何も作られない。または、作れずに logger.error が 1 回出る。
- Invariants: 例外を投げない。

**Implementation Notes**
- 主キーの重複かどうかの判定は、小さな純粋関数（例: `isDuplicateOfThisRequest(err): boolean`）に切り出してよい。`meta.target` は Prisma の型では `unknown` なので、文字列として比べる。

### server/service

#### ActivityServiceUpdateListener

| Field | Detail |
|-------|--------|
| Intent | 確定した記録を書けなかったとき、どのリクエストの記録が失われたかをログで分かるようにする |
| Requirements | 1.3 |

**Responsibilities & Constraints**
- `service/activity.ts` の `update` リスナーで、`settleActivityRecord` の例外を受けて出す「Settle activity failed」のエラーログに `activityId` を含める。
- 例外を受けたあとの流れ（通知せずに返る）と、settle の呼び出し方は変えない。

**Contracts**: Service [x]

#### ActivityServiceCreateActivity

| Field | Detail |
|-------|--------|
| Intent | GET 経路などで確定した記録を直接作る `createActivity` が書き込めなかったとき、どの操作の記録が失われたかと元の例外をログで分かるようにする |
| Requirements | 1.3 |

**Responsibilities & Constraints**
- `service/activity.ts` の `createActivity` で、`createByParameters` の例外を受けて出す「Create activity failed」のエラーログに、操作（`action`）とエンドポイント（`endpoint`）と元の例外を含める。この経路の記録は事前に id を採番しないので、`activityId` の代わりにこの 2 つで特定する。
- 例外を受けたあとの流れ（`null` を返す）と、記録ゲートの判定は変えない。

**Contracts**: Service [x]

### ログの書き方
- `~/utils/logger`（`@growi/logger`、pino）は、`logger.error('メッセージ', err)` のようにメッセージを先に渡すと、後ろの `err` をログに出さない（pino 9.14.0 で実測。`@growi/logger` に引数を並べ替える仕掛けは無い）。この spec で変えるログはすべて `logger.error({ 識別子, err }, 'メッセージ')` の形にする。

## Data Models

### Physical Data Model
activities コレクションの索引だけが変わる。ドキュメントの形は変わらない。

| 索引名 | キー | 変更前 | 変更後 |
|--------|------|--------|--------|
| `user_1_target_1_action_1_createdAt_1` | `{ user: 1, target: 1, action: 1, createdAt: 1 }` | 一意 | 一意でない |

ほかの索引（`_id_`、`user_1`、`target_1_action_1`、`snapshot.username_1`、TTL の `createdAt_1`）は変わらない。同じリクエストの二重記録は、今までどおり主キー `_id_` で防ぐ。

## Error Handling

### Error Strategy
- `recordFailsafeAttempt`: 主キーの重複は良性（何もしない）。それ以外はすべて logger.error に出して続ける。
- migration の `up`: 索引の削除・作成の失敗はそのまま投げる（migrate が止まり、サーバーは起動しない。索引が中途半端なまま動かないようにする）。
- migration の `down`: 一意の索引を作れない（同じ値の行がある）ときは、そのまま投げる。

### Monitoring
- 主キー以外の重複で試行記録を書けなかった場合、logger.error に `activityId`・`endpoint` と元の例外が出る。索引を直した後は、この経路に入るのは想定外の一意索引が足されたときだけになる。
- 確定した記録を書けなかった場合、「Settle activity failed」の logger.error に `activityId` と元の例外が出る。`createActivity` の経路では、「Create activity failed」の logger.error に `action`・`endpoint` と元の例外が出る。

## Testing Strategy

テストを書く前に `essential-test-design` と `essential-test-patterns` のスキルを確かめる。統合テストは `env -u MONGO_URI pnpm vitest run <名前>` で回す。

### 統合テスト（`record-failsafe-attempt.integ.ts`）
1. 同じ操作者・target なし・同じ `createdAt` で、別々の id の試行記録を 2 回書くと、2 行とも残る（1.1）。作成済み。Mongoose の宣言を外した時点で通る（「テスト用 DB での索引の出どころ」）。
2. 同じ id で確定した記録を先に作り、`recordFailsafeAttempt` を呼んでも行は 1 件のまま、確定した記録のまま（2.1・2.2）。既存の req 4.2 のケースを、修正後も通ることで確かめる。
3. 同じ操作者・同じ対象・同じ確定した操作・同じ `createdAt` の記録を、別々の id で `createByParameters` から 2 件書くと、2 行とも残る（1.2）。
4. 同じ id で `createByParameters` を 2 回呼ぶと、2 回目は P2002 で失敗し、その `meta.target` が `"_id_"` である（2.1）。`recordFailsafeAttempt` の判定が頼っている Prisma の値を、実際の DB で確かめる。

### migration の統合テスト（`...-non-unique.integ.ts`）
1. 一意の索引がある状態で `up` を実行すると、同じ名前・同じキーの一意でない索引になる（1.1・3.2・3.3）。
2. `up` の前に入れておいた行が、`up` の後もすべて同じ内容で残る（3.1）。
3. 一意の索引がある状態から `up` を実行した後、同じ 4 つの値を持つ別々の行を書ける（1.1・1.2・3.2）。既存環境の更新で直ることを確かめられるのはこのテストだけである。
4. `up` を 2 回実行しても索引の状態が変わらない。
5. `down` で一意の索引に戻る。コレクションが無いときの `down` は失敗しない。
6. 索引が無い状態から `up` を実行すると、一意でない索引ができる（新規インストール）。
- テストは、同じ worker の DB ではなく、このテスト専用の DB（同じ接続から別の名前で開く）で動かし、各ケースの前と最後にその DB を消す。同じ worker の DB はほかのテストも使い、索引が一意でなくなってからは同じ 4 つの値を持つ行が残りうるので、そこで一意の索引を作ると実行順しだいで失敗するためである。各ケースは、必要な状態（一意の索引がある／索引が無い／コレクションが無い）を自分で作ってから `up` / `down` を実行する。`.exclusive` にはしない。

### 単体テスト（`record-failsafe-attempt.spec.ts`）
1. `createByParameters` が `meta.target` を主キー以外にした P2002 を投げると、例外は投げず、logger.error が 1 回呼ばれ、ログに `activityId` が含まれる（1.3）。
2. `meta.target` が `"_id_"` の P2002 では logger.error を呼ばない（2.1）。

### 単体テスト（`activity.spec.ts`）
1. `update` リスナーで `settleActivityRecord` が例外を投げると、logger.error が呼ばれ、ログに `activityId` が含まれる（1.3）。
2. `createActivity` で `createByParameters` が例外を投げると、`null` が返り、logger.error が 1 回呼ばれ、ログに `action`・`endpoint` と元の例外が含まれる（1.3）。

### 修正の確認（コードは変えない）
- change-proposal の `write-routes.integ.ts`「identical 404」を 40 回繰り返して、時間切れが出ないことを確かめる（修正前は手元で 31 回中 3 回失敗）。

### テストが本当に落ちることの確認
- 統合テスト 1・3 は、Mongoose スキーマの宣言を一時的に戻すと、複合索引の重複で失敗することを確かめてから戻す（migration を戻しても手元のテストには影響しない）。
- migration テスト 3 は、`up` の中身を一時的に空にすると失敗することを確かめてから戻す。
- 単体テスト（`record-failsafe-attempt.spec.ts`）1 は、判定を「すべての P2002 を捨てる」に一時的に戻すと失敗することを確かめてから戻す。
- 単体テスト（`activity.spec.ts`）1 は、ログから `activityId` を一時的に外すと失敗することを確かめてから戻す。
- 単体テスト（`activity.spec.ts`）2 は、今の `logger.error('Create activity failed', err)` のままで失敗することを確かめてから直す。

## Migration Strategy

```mermaid
flowchart TD
  S[更新: migrate-mongo up] --> Q{activities に同じ名前の索引がある?}
  Q -->|一意| D[消す] --> C[一意でない索引を作る]
  Q -->|一意でない| N[何もしない]
  Q -->|無い| C
  C --> A[サーバー起動: createTtlIndex / Activity.createIndexes はこの索引に触れない]
  N --> A
```

- 新規インストールでも既存環境でも、起動前に migration が走るので同じ状態になる（3.2）。
- 行には触れないので、既存の記録はそのまま残る（3.1）。
- 巻き戻し（`down`）は、修正後に同じ値の行が入っていると失敗する。そのときは利用者が重複を整理してから実行する。
