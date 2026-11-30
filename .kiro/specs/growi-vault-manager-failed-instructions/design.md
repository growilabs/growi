# 設計書 — growi-vault-manager-failed-instructions

## Overview

**Purpose**: vault-manager が失敗した指示を扱う方法を変え、古い失敗した指示が、あとから成功した新しい指示の結果を上書きしないようにする。

**Users**: GROWI Vault を運用する管理者と、Vault をクローンして読む利用者。

**Impact**: いまの vault-manager は、失敗した指示を未処理のまま残して次へ進み、次の起動で流し直す。変更後は、失敗したらその場で再試行し、使い切ったら「諦めた」と記録して二度と流し直さない。あわせて、指示を受け取る接続が切れたらつなぎ直し、`bulk-upsert` が空のファイルを書く不具合を直し、使われていない指示の種類 `grant-change-prefix` を削除する。

設計の理由と、採らなかった案は `research.md` にある。

### Goals

- 一時的な失敗があっても、指示が発行された順のまま Vault に反映される
- 成功しない指示が、後続を止め続けたり、再起動のたびに流し直されたりしない
- `reset-all` が失敗したまま先へ進まない
- 指示を受け取る接続のエラーのあとで、再起動なしに処理が再開する
- 指示の種類の一覧が、実際に発行される指示と一致する

### Non-Goals

- 諦めた `remove` / `rename-prefix` が古いパスに残す余分なファイルの後始末
- 失敗の原因を分類して、原因ごとに扱いを変えること
- 諦めた指示を管理者が手動でやり直す操作、apps/app の管理画面への表示
- 反映に成功したあと、処理済みの記録が終わる前に停止した指示を、次の起動で反映し直さないようにすること（`research.md` の「処理済みの記録と『諦めた』の記録は、成功するまで再試行する」の Trade-offs）

## Amend target

この spec は amend spec である。実装が終わったら、次の契約を対象の spec に書き戻し、この spec のディレクトリを削除する。

| 対象の spec | 変える箇所 | 変更の内容 |
|---|---|---|
| `growi-vault-manager` | 要件 1.2 / 1.6 | 起動時の流し直しの対象から「諦めた」指示を除く |
| `growi-vault-manager` | 要件 1.3 | 処理済みに加えて、諦めた指示も再び処理しない |
| `growi-vault-manager` | 要件 1.5 | 「未処理のまま残して次回にやり直す」を、「その場で再試行し、使い切ったら諦める」に置き換える |
| `growi-vault-manager` | 要件 2 の目的文、要件 2.5 | 指示の種類を 5 つにする。2.5 は番号を残して「削除した」と書く（番号を詰めない） |
| `growi-vault-manager` | 要件 2.2 | `bulk-upsert` は、版の見つからないページを飛ばす |
| `growi-vault-manager` | 要件 2.7 | 「適用後に処理済みの記録だけが失敗した指示の再実行」が起きる条件を、狭くなった条件に書き直す |
| `growi-vault-manager` | 末尾に追加 | この spec の要件 1〜5 と 7 を、新しい要件として末尾に足す |
| `growi-vault-manager` | design.md | `VaultInstructionWatcher` と `VaultNamespaceBuilder` の節、データモデルの `vault_instructions`、エラーハンドリング、Monitoring（dead-letter の行、「未処理件数は admin 画面に surface される」の行）、`storage-stats` の応答 |
| `growi-vault-gateway` | design.md | 指示の種類の型（2 箇所）、coalesce の説明、「`grant-change-prefix` は現状は使用していない」の段落 |
| `growi-vault` | design.md | 「6 op」の列挙（2 箇所） |
| `growi-vault-resilience` / `growi-vault-reconcile` | requirements.md / design.md | 「既存 op の挙動を変えない」の列挙から `grant-change-prefix` の名前を除く（契約は変わらない） |
| `@growi/core` | `interfaces/vault/vault-instruction.ts` | 指示の種類から `grant-change-prefix` を除く。`fromNamespace` を除く。`abandonedAt` を足す |

**対象の spec の Revalidation Triggers への影響**: `growi-vault-manager` の design.md にある「`vault_instructions` の項目や指示の種類を変えたら gateway を再確認する」に当たる。gateway 側で確かめることは、`grant-change-prefix` を発行する経路が無いことと、新しい項目 `abandonedAt` を書かないことの 2 つで、どちらもこの spec のタスクに含める。

## Boundary Commitments

### This Spec Owns

- vault-manager が 1 件の指示を処理する手順（読み直し、方針の決定、反映の再試行、結果の記録）
- 指示の種類ごとの「失敗時の方針」の表と、再試行の間隔
- 「諦めた」という状態（`abandonedAt`）と、その書き込み・集計・保持期間
- 指示を受け取る接続のつなぎ直し
- `bulk-upsert` が版の見つからないページを飛ばす動き
- `grant-change-prefix` の削除（`@growi/core` の型、apps/app と vault-manager のコード、関連する spec の記述）

### Out of Boundary

- 諦めた指示が残す余分なファイルを Vault から消す仕組み（別の作業が担当する）
- apps/app が指示を発行する条件と内容（`grant-change-prefix` の発行経路の削除を除く）
- ずれ検出、再同期、初期構築（`growi-vault-resilience` / `growi-vault-reconcile`）
- ビューの合成、クローンの配信、squash、gc
- vault-manager を複数台で動かす場合の排他（`growi-vault-ha`）

### Allowed Dependencies

- vault-manager の既存のモジュール: `VaultNamespaceBuilder`、`VaultRepoStorage`、`VaultInstructionModel`、`VaultSyncStateModel`、`VaultNamespaceStateModel`、`@growi/logger`
- MongoDB の change stream（既存と同じ使い方）
- `@growi/core` の `interfaces/vault`
- 新しい外部ライブラリは足さない

### Revalidation Triggers

次の変更をするときは、ここに書いた spec を確かめ直す。

- **「失敗時の方針」の表を変える**（種類を足す、方針を変える）→ `growi-vault-gateway`（その種類を発行する側）と `growi-vault-resilience`（`reset-all` を発行する側）
- **諦めた指示を流し直す、または自動でやり直す仕組みを足す** → この設計の前提（諦めた指示は二度と反映されない）が崩れる。順番の保証を設計し直す
- **`abandonedAt` の意味や保持期間を変える** → `storage-stats` を読む側
- **指示の処理を並列にする、または vault-manager を複数台で動かす** → 「再試行の間は後続を止める」が成り立たなくなる（`growi-vault-ha`）
- **MongoDB のドライバの版を上げる** → 接続が `close` だけで止まる動きと、開始の時刻が「その時刻を含む」動きを、結合テストで確かめ直す
- **1 つの指示が複数の namespace に commit を書くようにする** → 「ref が進んだあとの失敗の続きは 1 つ」という前提が崩れる（`NamespaceStateNotRecordedError`）

## Architecture

### Existing Architecture Analysis

- `VaultInstructionWatcher`（`vault-instruction-watcher.ts`、329 行）が、change stream の受け取り、起動時の流し直し、1 件の指示の処理、失敗の記録をすべて持っている。
- 指示は 1 本の Promise の列（`pipelinePromise`）につないで、1 件ずつ処理する。この直列の処理は正しさのために必要である（`commitAndUpdateRef` が排他なしで ref を読んで書くため）。この spec は、この直列の処理を保つ。
- `VaultNamespaceBuilder.applyInstruction` は、指示の種類で分岐して反映する。失敗は例外で伝える。

### Architecture Pattern & Boundary Map

1 件の指示を処理する手順を、接続の管理から切り離す。再試行の実行と、失敗時の方針の表は、それぞれ独立したモジュールにする。

```mermaid
flowchart TB
  subgraph watcher["vault-instruction-watcher.ts（接続と順番）"]
    connect["connect: 再開位置を読む → 開く → 流し直す"]
    pipeline["1 本の列（指示の識別子を届いた順につなぐ）"]
    reconnect["エラー → つなぎ直し"]
  end
  subgraph processor["vault-instruction-processor.ts（1 件の指示）"]
    load["読み直す"]
    policy["方針を引く"]
    apply["反映（再試行）"]
    record["結果を記録（成功するまで）"]
  end
  retry["retry-with-backoff.ts"]
  table["instruction-failure-policy.ts"]
  builder["vault-namespace-builder.ts"]
  model["models/vault-instruction.ts"]

  connect --> pipeline
  reconnect --> connect
  pipeline --> load --> policy --> apply --> record
  policy --> table
  apply --> retry
  record --> retry
  reconnect --> retry
  apply --> builder
  load --> model
  record --> model
```

- **依存の向き**: `watcher` → `processor` → (`retry` / `policy 表` / `builder` / `model`)。`retry` と `policy 表` は、ほかのどれにも依存しない。
- **保つ既存の形**: 1 本の列での直列の処理、起動時の流し直し、`VaultNamespaceBuilder` の公開する関数（`applyInstruction`）。
- **新しいモジュールを作る理由**: `watcher` はすでに 329 行あり、再試行・方針・つなぎ直しを足すと、1 つのファイルが複数の責務を持つ。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|---|---|---|---|
| Backend | Node.js / TypeScript（既存） | 指示の処理 | 追加の依存なし |
| Data | MongoDB / Mongoose（既存） | `vault_instructions` に `abandonedAt` を足す | 移行の処理は不要 |
| Messaging | MongoDB change stream（既存） | 指示の受け取り、つなぎ直し | |

## File Structure Plan

### Directory Structure

```
apps/growi-vault-manager/src/services/
├── retry-with-backoff.ts               # 新規。間隔を空けて繰り返す。停止の合図で打ち切る
├── retry-with-backoff.spec.ts          # 新規
├── instruction-failure-policy.ts       # 新規。指示の種類ごとの方針の表と、再試行の間隔
├── instruction-failure-policy.spec.ts  # 新規
├── vault-instruction-processor.ts      # 新規。1 件の指示を処理する
├── vault-instruction-processor.spec.ts # 新規
├── vault-instruction-watcher.ts        # 変更。接続・流し直し・順番・つなぎ直しだけを持つ
└── vault-namespace-builder.ts          # 変更
```

### Modified Files

**vault-manager**

- `apps/growi-vault-manager/src/services/vault-instruction-watcher.ts` — 1 件の指示の処理を `vault-instruction-processor.ts` に移す。列には指示の識別子だけをつなぐ。接続のエラーでつなぎ直す。停止の合図（`AbortController`）を持つ
- `apps/growi-vault-manager/src/services/vault-namespace-builder.ts` — `applyGrantChangePrefix` と分岐を削除する。`bulk-upsert` が版の見つからないページを飛ばす。`commitAndUpdateRef` が `NamespaceStateNotRecordedError` を投げる
- `apps/growi-vault-manager/src/models/vault-instruction.ts` — `abandonedAt` と TTL 索引を足す。`markAbandoned` / `abandonLegacyFailures` / `countAbandoned` を足す。`drainCursor` と `supersedeUnprocessedBefore` の条件を変える。`recordFailure` / `appendFailure` を削除する。種類の列挙と `fromNamespace` から `grant-change-prefix` の分を除く
- `apps/growi-vault-manager/src/controllers/storage-stats-controller.ts` — `stuckInstructionCount` を `abandonedInstructionCount` に置き換える
- `apps/growi-vault-manager/README.md` — `grant-change-prefix` に触れている 1 文を直す
- 上の各ファイルの `*.spec.ts`、`src/__tests__/` の結合テスト

**apps/app**

- `apps/app/src/features/growi-vault/server/models/vault-instruction.ts` — 種類の列挙と `fromNamespace` から `grant-change-prefix` の分を除く。`abandonedAt`（既定値 null）を足す
- `apps/app/src/features/growi-vault/server/services/vault-dispatcher.ts`（と spec）— `grant-change-prefix` の分岐と型を削除する
- `apps/app/src/features/growi-vault/server/index.ts` — コメントの `grant-change-prefix` を除く

**packages/core**

- `packages/core/src/interfaces/vault/vault-instruction.ts` — `VaultInstructionOp` から `grant-change-prefix` を除く。`VaultInstructionPayload` から `fromNamespace` を除く。`VaultInstructionDoc` に `abandonedAt: Date | null` を足す
- `.changeset/*.md` — `@growi/core` の変更を記録する（手で書く）

**spec**

- 「Amend target」の表にある spec のファイル（最終タスクで書き戻す）

## System Flows

### 1 件の指示の処理

```mermaid
flowchart TD
  start([指示の識別子を受け取る]) --> load[DB から読み直す]
  load --> done{処理済み または 諦めた?}
  done -- はい --> skipped([何もしない])
  done -- いいえ --> lookup{種類が方針の表にある?}
  lookup -- いいえ --> abandon
  lookup -- はい --> apply[反映する]
  apply -- 成功 --> mark[処理済みと記録する<br/>成功するまで再試行]
  apply -- 失敗 --> more{方針に従って<br/>まだ再試行する?}
  more -- はい --> wait[間隔を空ける] --> apply
  more -- いいえ --> abandon[諦めたと記録する<br/>成功するまで再試行]
  mark --> processed([processed])
  abandon --> abandoned([abandoned])
  wait -. 停止の合図 .-> aborted([aborted: 未処理のまま残す])
  mark -. 停止の合図 .-> aborted
  abandon -. 停止の合図 .-> aborted
```

- 「反映する」が `NamespaceStateNotRecordedError` で失敗した場合、次の試行では反映をやり直さず、エラーが持っている続き（`vault_namespace_state` の更新）だけを実行する。
- 方針が「成功するまで再試行を続ける」の場合、「まだ再試行する?」は常に「はい」になる。
- 列は、この処理が `processed` / `skipped` / `abandoned` のどれかを返すまで、次の指示に進まない。`aborted` を返したら、列は残りの指示を処理せずに終わる。

### 接続のつなぎ直し

```mermaid
sequenceDiagram
  participant CS as change stream
  participant W as Watcher
  participant P as 1 本の列
  CS->>W: error
  W->>W: エラーをログに出す。新しく届く指示は受け付けない
  W->>P: つなぎ直しを列につなぐ
  Note over P: 処理中の指示（再試行を含む）が終わるのを待つ
  loop 成功するか、停止を求められるまで（間隔を空けて）
    P->>W: connect()
    W->>CS: 古い接続を閉じ、再開位置から開く
    W->>W: 未処理の指示を流し直す
  end
  Note over W: 流し直しのあとは、届いた指示を順に処理する
```

- `connect()` は起動のときと同じ手順である。起動のときの失敗は、これまでどおり起動の失敗として扱う。つなぎ直しのときの失敗だけを再試行する。
- 保存した再開位置で開いた接続が、指示を 1 件も受け取らないうちに再びエラーになった場合は、保存した再開位置を捨てる。次の `connect()` は、流し直しの前に取得したサーバーの時刻から開く。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|---|---|---|---|---|
| 1.1 | 失敗したら間隔を空けて再試行 | InstructionProcessor, retryWithBackoff | `processInstruction`, `retryWithBackoff` | 1 件の指示の処理 |
| 1.2 | 再試行の間は後続を進めない | VaultInstructionWatcher | 1 本の列 | 1 件の指示の処理 |
| 1.3 | 成功したら処理済みにして再開 | InstructionProcessor | `markProcessed` | 1 件の指示の処理 |
| 1.4 | 合計およそ 1 分で打ち切る | InstructionFailurePolicy | `BOUNDED_RETRY_SCHEDULE` | — |
| 1.5 | 記録だけ失敗したら記録だけ再試行 | InstructionProcessor, VaultNamespaceBuilder | `NamespaceStateNotRecordedError`, 記録の再試行 | 1 件の指示の処理 |
| 1.6 | 再試行中の停止で未処理のまま残す | VaultInstructionWatcher, retryWithBackoff | `AbortSignal`, `'aborted'` | 1 件の指示の処理 |
| 1.7 | 起動時の流し直しにも再試行を適用 | VaultInstructionWatcher | `runDrain` → `processInstruction` | — |
| 2.1 | 使い切ったら諦めて後続を再開 | InstructionProcessor | `markAbandoned` | 1 件の指示の処理 |
| 2.2 | 種類・回数・失敗の内容・時刻を残す | VaultInstructionModel | `markAbandoned(attempts, lastError)` | — |
| 2.3 | 処理済みと区別できる | VaultInstructionModel | `abandonedAt` | — |
| 2.4 | 起動時に流し直さない | VaultInstructionModel | `drainCursor` | — |
| 2.5 | `reset-all` は諦めた指示に手を加えない | VaultInstructionModel | `supersedeUnprocessedBefore` | — |
| 2.6 | 失敗の原因で扱いを変えない | InstructionProcessor | 方針は種類だけで決まる | — |
| 3.1 | 種類ごとに方針を 1 つ持つ | InstructionFailurePolicy | `FAILURE_POLICY_BY_OP` | — |
| 3.2 | 4 種類は「使い切ったら諦める」 | InstructionFailurePolicy | 同上 | — |
| 3.3 | `reset-all` は「成功するまで」 | InstructionFailurePolicy | 同上 | — |
| 3.4 | 成功するまで後続を止める | InstructionProcessor, retryWithBackoff | `UNBOUNDED_RETRY_SCHEDULE` | 1 件の指示の処理 |
| 3.5 | 長引く再試行を繰り返し知らせる | InstructionProcessor | `shouldReportRetry` | — |
| 3.6 | 方針の無い種類はすぐ諦める | InstructionProcessor, InstructionFailurePolicy | `failurePolicyFor` | 1 件の指示の処理 |
| 4.1 | 諦めたときにエラーを 1 回 | InstructionProcessor | ログ | — |
| 4.2 | 統計に諦めた件数を含める | StorageStatsController, VaultInstructionModel | `countAbandoned`, `abandonedInstructionCount` | — |
| 4.3 | 諦めた記録を保つ | VaultInstructionModel | `abandonedAt` の TTL 索引（30 日） | — |
| 5.1 | 更新前の失敗した指示は諦める | VaultInstructionWatcher, VaultInstructionModel | `abandonLegacyFailures` | — |
| 5.2 | 更新前の未試行の指示は処理する | VaultInstructionModel | `drainCursor` | — |
| 5.3 | 新しい版で中断した指示は流し直す | InstructionProcessor | 試行回数を諦めるときにだけ書く | — |
| 6.1 | vault-manager が受け付けない | VaultNamespaceBuilder, InstructionFailurePolicy | `dispatchOp`, 方針の表 | — |
| 6.2 | apps/app が発行しない | VaultDispatcher（apps/app） | 分岐と型の削除 | — |
| 6.3 | 共有の契約は 5 種類 | `@growi/core` | `VaultInstructionOp` | — |
| 6.4 | 残っている指示は諦める | InstructionProcessor | `failurePolicyFor` が `undefined` | 1 件の指示の処理 |
| 6.5 | 権限の一括変更はこれまでどおり | VaultDispatcher（apps/app） | 変更なし（既存のテストで確かめる） | — |
| 7.1 | エラーでつなぎ直す | VaultInstructionWatcher | `error` の処理 | 接続のつなぎ直し |
| 7.2 | 成功するまで続ける | VaultInstructionWatcher, retryWithBackoff | `UNBOUNDED_RETRY_SCHEDULE` | 接続のつなぎ直し |
| 7.3 | 切れていた間の指示を取りこぼさない | VaultInstructionWatcher | `connect` の流し直し | 接続のつなぎ直し |
| 7.4 | 2 回届いても再び処理しない | InstructionProcessor | 処理の直前の読み直し | 1 件の指示の処理 |
| 7.5 | つなぎ直しのあとも 1 件ずつ | VaultInstructionWatcher | つなぎ直しを列につなぐ | 接続のつなぎ直し |
| 7.6 | エラーと長引くつなぎ直しを知らせる | VaultInstructionWatcher | `shouldReportRetry` | — |
| 7.7 | 待っている間の停止で打ち切る | VaultInstructionWatcher, retryWithBackoff | `AbortSignal` | — |
| 8.1 | 版の無いページを書かない | VaultNamespaceBuilder | `applyBulkUpsert` | — |
| 8.2 | 残りのページは反映して処理済み | VaultNamespaceBuilder | 同上 | — |
| 8.3 | 警告として知らせる | VaultNamespaceBuilder | ログ | — |
| 8.4 | 全ページの版が無ければ何も変えない | VaultNamespaceBuilder | commit を作らずに戻る | — |
| 8.5 | 本文が空のページは空のファイル | VaultNamespaceBuilder | 版の有無で判定する | — |
| 8.6 | `upsert` はこれまでどおり失敗 | VaultNamespaceBuilder | `applyUpsert`（変更なし） | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|---|---|---|---|---|---|
| retryWithBackoff | vault-manager / services | 間隔を空けて繰り返す | 1.1, 1.6, 3.4, 7.2, 7.7 | なし | Service |
| InstructionFailurePolicy | vault-manager / services | 種類ごとの方針と間隔 | 1.4, 3.1–3.3, 3.5, 3.6, 6.1 | `@growi/core` (P0) | Service |
| InstructionProcessor | vault-manager / services | 1 件の指示を処理する | 1.1, 1.3, 1.5, 2.1, 2.6, 3.4–3.6, 4.1, 5.3, 6.4, 7.4 | retryWithBackoff (P0), InstructionFailurePolicy (P0), VaultNamespaceBuilder (P0), VaultInstructionModel (P0) | Service |
| VaultInstructionWatcher | vault-manager / services | 接続・流し直し・順番・つなぎ直し | 1.2, 1.6, 1.7, 5.1, 7.1–7.3, 7.5–7.7 | InstructionProcessor (P0), VaultInstructionModel (P0), VaultSyncStateModel (P0) | Service, State |
| VaultNamespaceBuilder | vault-manager / services | 指示を Vault に反映する | 1.5, 6.1, 8.1–8.6 | VaultRepoStorage (P0) | Service |
| VaultInstructionModel | vault-manager / models | `vault_instructions` の読み書き | 2.2–2.5, 4.2, 4.3, 5.1, 5.2 | Mongoose (P0) | State |
| StorageStatsController | vault-manager / controllers | 統計を返す | 4.2 | VaultInstructionModel (P0) | API |
| VaultDispatcher | apps/app / growi-vault | 指示を発行する | 6.2, 6.5 | — | — |

### vault-manager / services

#### retryWithBackoff

| Field | Detail |
|---|---|
| Intent | 処理を、間隔を空けて繰り返す。停止の合図が来たら打ち切る |
| Requirements | 1.1, 1.6, 3.4, 7.2, 7.7 |

**Responsibilities & Constraints**

- 何を繰り返すか、どの間隔で繰り返すかは、呼び出し側が渡す。この関数は、指示のことも接続のことも知らない。
- 待っている最中に停止の合図が来たら、すぐに `'aborted'` を返す。処理を実行している最中の合図は、その処理が終わってから見る（処理の途中では打ち切らない）。

##### Service Interface

```typescript
export interface RetrySchedule {
  /** 失敗のあとに待つ時間（ミリ秒）。n 回目の失敗のあとは delaysMs[n - 1] だけ待つ */
  readonly delaysMs: readonly number[];
  /** true: delaysMs を使い切ったら、最後の間隔で繰り返し続ける。false: 使い切ったら 'exhausted' */
  readonly repeatLast: boolean;
}

export type RetryResult<T> =
  | { readonly status: 'succeeded'; readonly value: T; readonly attempts: number }
  | { readonly status: 'exhausted'; readonly attempts: number; readonly lastError: unknown }
  | { readonly status: 'aborted'; readonly attempts: number };

export interface RetryOptions {
  readonly schedule: RetrySchedule;
  readonly signal: AbortSignal;
  /** 1 回の失敗ごとに呼ばれる。ログを出すために使う */
  readonly onFailure?: (failure: {
    readonly attempt: number;
    readonly error: unknown;
  }) => void;
  /** 待ち時間の実装。テストで差し替える。既定は setTimeout を使う実装 */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export function retryWithBackoff<T>(
  step: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<RetryResult<T>>;
```

- Preconditions: `delaysMs` は、`repeatLast` が true のとき 1 件以上ある。
- Postconditions: `repeatLast` が true のとき、`'exhausted'` は返らない。試行の回数は、`repeatLast` が false のとき最大で `delaysMs.length + 1` 回である。
- Invariants: この関数は例外を投げない（`step` の例外は結果として返す）。

#### InstructionFailurePolicy

| Field | Detail |
|---|---|
| Intent | 指示の種類ごとの「失敗時の方針」と、再試行の間隔を 1 か所で定める |
| Requirements | 1.4, 3.1, 3.2, 3.3, 3.5, 3.6, 6.1 |

**Responsibilities & Constraints**

- 方針は、指示の種類だけで決まる。失敗の内容は見ない（要件 2.6）。
- 表は `Record<VaultInstructionOp, FailurePolicy>` で持つ。`@growi/core` に種類が足されたとき、方針を決めないとコンパイルが通らない。
- `failurePolicyFor` は、DB から読んだままの文字列を受け取る。DB の文書の `op` は、型の上では `VaultInstructionOp` だが、実際には古い種類や未知の種類が入りうる。ここが、その検査をする入口である。

##### Service Interface

```typescript
export type FailurePolicy =
  | { readonly kind: 'give-up-after-retries' }
  | { readonly kind: 'retry-until-success' };

export const FAILURE_POLICY_BY_OP: Readonly<Record<VaultInstructionOp, FailurePolicy>>;
// upsert / bulk-upsert / remove / rename-prefix → 'give-up-after-retries'
// reset-all → 'retry-until-success'

/** 表に無い種類には undefined を返す */
export function failurePolicyFor(
  op: string,
): { readonly op: VaultInstructionOp; readonly policy: FailurePolicy } | undefined;

/** 失敗のあと 1, 2, 4, 8, 15, 30 秒待つ（合計 60 秒、最大 7 回試行）。使い切ったら終わり */
export const BOUNDED_RETRY_SCHEDULE: RetrySchedule;

/** 同じ間隔で始め、30 秒の間隔で繰り返し続ける */
export const UNBOUNDED_RETRY_SCHEDULE: RetrySchedule;

export function scheduleFor(policy: FailurePolicy): RetrySchedule;

/** 長引く再試行をエラーとして知らせる試行かどうか。1 回目と、以後 20 回ごと（約 10 分ごと）に true */
export function shouldReportRetry(attempt: number): boolean;
```

#### InstructionProcessor

| Field | Detail |
|---|---|
| Intent | 1 件の指示を、読み直しから結果の記録まで処理する |
| Requirements | 1.1, 1.3, 1.5, 2.1, 2.6, 3.4, 3.5, 3.6, 4.1, 5.3, 6.4, 7.4 |

**Responsibilities & Constraints**

- 処理の直前に、指示を DB から読み直す。処理済みか、諦めた指示であれば何もしない（要件 7.4）。
- 反映の再試行と、結果の記録の再試行を、別々に行う。
  - 反映: 方針の間隔で再試行する。
  - 結果の記録（処理済み、または諦めた）: `UNBOUNDED_RETRY_SCHEDULE` で、成功するか停止の合図が来るまで再試行する。
- 反映が `NamespaceStateNotRecordedError` で失敗したら、以後の試行では、エラーが持つ続き（`completeRecording`）だけを実行する。
- 試行の回数と失敗の内容は、メモリの中で数え、諦めるときにだけ DB に書く（要件 5.3 の前提）。
- 処理済みにしたあと、`vault_sync_state` の `lastProcessedAt` を更新する。この更新の失敗は警告のログにとどめ、指示の結果には影響させない。
- ログ:
  - 1 回の失敗ごと: debug
  - 諦めたとき: error を 1 回（識別子・種類・試行した回数・最後の失敗の内容）
  - 方針が「成功するまで」の再試行、および結果の記録の再試行: `shouldReportRetry` が true の試行で error

**Dependencies**

- Outbound: `VaultNamespaceBuilder.applyInstruction` — 反映 (P0)
- Outbound: `VaultInstructionModel` — 読み直し、`markProcessed`、`markAbandoned` (P0)
- Outbound: `retryWithBackoff`、`InstructionFailurePolicy` (P0)

##### Service Interface

```typescript
export type InstructionOutcome = 'processed' | 'skipped' | 'abandoned' | 'aborted';

export interface ProcessInstructionOptions {
  readonly signal: AbortSignal;
  /** 待ち時間の実装。渡さなければ実際に待つ。結合テストでは待たない実装を渡す */
  readonly sleep?: RetryOptions["sleep"];
}

export function processInstruction(
  instructionId: string,
  options: ProcessInstructionOptions,
): Promise<InstructionOutcome>;
```

- Preconditions: 呼び出し側が、同時に 2 件以上を呼ばない（直列の処理は `VaultInstructionWatcher` の責務）。
- Postconditions:
  - `'processed'`: `processedAt` が入っている。
  - `'abandoned'`: `abandonedAt`・`attempts`・`lastError` が入っている。`processedAt` は null のまま。
  - `'aborted'`: 指示の文書は変わっていない。
  - `'skipped'`: 指示が無い、処理済み、または諦めた指示だった。
- Invariants: DB を読めないなどの理由で読み直し自体が失敗した場合は、例外を投げずに、読み直しも `UNBOUNDED_RETRY_SCHEDULE` で再試行する（DB に書けないときと同じ扱い）。

#### VaultInstructionWatcher

| Field | Detail |
|---|---|
| Intent | 指示を受け取り、発行された順に 1 件ずつ `processInstruction` に渡す |
| Requirements | 1.2, 1.6, 1.7, 5.1, 7.1, 7.2, 7.3, 7.5, 7.6, 7.7 |

**Responsibilities & Constraints**

- 公開する形（`start()` / `stop()`）は変えない。`createVaultInstructionWatcher` は、待ち時間の実装を省略できる引数として受け取り、`processInstruction` と、つなぎ直しの再試行に渡す。
- `connect()`（起動とつなぎ直しで共通）:
  1. 保存した再開位置を読む
  2. change stream を開く（再開位置があればそこから、無ければ手順 4 の前に取得したサーバーの時刻から）。サーバーの時刻は、過半数に書き込みが確定した時点（`readConcern: majority` の読み取りが返す `operationTime`）を使う。この時点より前の書き込みは、すべて確定していて、あとの流し直しの問い合わせから見える。開始の時刻は「その時刻を含む」ので、時刻を取る直前に書かれた指示は、流し直しと接続の両方から届くことがある（処理の直前の読み直しで 2 回目を飛ばす）
  3. 受け取りの処理を付ける。流し直しが終わるまでに届いた指示は、識別子だけをためておく
  4. `abandonLegacyFailures()` を呼び、続けて未処理の指示を `issuedAt`・`_id` の順に流し直す（要件 5.1、1.7）
  5. ためておいた識別子を、届いた順に処理する
- `start()` は、手順 1〜3 と、手順 4 のうち「まとめて諦める」と「未処理の指示の識別子を読む」までが終わったら完了する。これらの失敗は、これまでどおり起動の失敗である。読んだ指示の処理（再試行を含む）と手順 5 は、列の上で、起動の完了を待たせずに行う。起動時の流し直しが終わるまで HTTP の受け付け（クローンの配信と `/health`）と停止の合図の受け付けが始まらない、という状態を避けるためである（成功しない指示があると起動が 1 分以上遅れ、`reset-all` が成功しない間は起動が終わらなくなる）。つなぎ直しのときは、すでに列の上で動いているので、処理まで続けて行う。
- 指示の処理の途中で想定外の失敗が起きた場合は、接続が壊れたときと同じ扱いにして、つなぎ直しから流し直す（何も処理されないまま止まった状態を残さない）。
- 流し直しのあとに届いた指示は、識別子を 1 本の列につなぐ。処理が終わったら、その指示の再開位置を保存する（結果が `'aborted'` のときは保存しない）。
- `processInstruction` が `'aborted'` を返したら、流し直しも列も、残りの指示を処理しない。
- change stream の `error`、および停止を求めていないのに届いた `close`:
  - 接続は、`error` を出さずに `close` だけを出して止まることがある（サーバー側で cursor が打ち切られた場合や、コレクションが消えた場合。このとき接続は閉じた状態にもならず、以後の指示は届かない。MongoDB のドライバ 4.17.2 で実測）。そのため、`close` も `error` と同じに扱う。`error` と `close` が続けて届いても、つなぎ直しは 1 回だけ列につなぐ。この動きはドライバの版に依存するので、ドライバを上げるときは結合テストで確かめ直す。
  - 停止の最中なら何もしない。
  - それ以外は、エラーをログに出し（error）、つなぎ直しを 1 本の列につなぐ。すでにつなぎ直しが列にあるときは、重ねてつながない。
  - つなぎ直しは、古い接続を閉じ、`retryWithBackoff(connect, UNBOUNDED_RETRY_SCHEDULE)` を実行する。`shouldReportRetry` が true の試行で error を出す。
  - 保存した再開位置で開いた接続が、指示を 1 件も受け取らないうちに再びエラーになったら、`vault_sync_state` の再開位置を null にしてから、次の `connect()` を行う。
  - 開いた直後に壊れる接続が続いても、間隔を空けずにつなぎ直し続けない。「指示を 1 件も届けず、かつ 5 分未満で壊れた」接続が n 回続いたら、つなぎ直しの前に、再試行と同じ間隔の並びの n 番目（最長 30 秒）だけ待つ。指示を届けた接続、または 5 分以上つながっていた接続が壊れたときは、回数を 0 に戻してすぐにつなぎ直す。壊れたことのログは 1 回の切断につき 1 回で、回数が 0 のときと、1 回目・以後 20 回ごとのときに error、それ以外は debug にする。
  - つなぎ直しが列の順番で実行されるときに、壊れた接続がすでに別の接続に置き換わっていたら、何もしない。
- `stop()`: 停止の合図を出し、列が終わるのを待ち、接続を閉じる。

**Dependencies**

- Outbound: `processInstruction` (P0)、`VaultInstructionModel`（`drainCursor`、`abandonLegacyFailures`、`watchInserts`）(P0)、`VaultSyncStateModel`（再開位置の読み書き）(P0)

**Contracts**: Service [x] / State [x]

##### State Management

- State model: `接続中（流し直し中）` → `接続中（受け取り中）` → `つなぎ直し中` → `接続中（流し直し中）` …。どの状態からも `停止` に移る。
- Persistence & consistency: 再開位置は `vault_sync_state.resumeToken` に保存する。指示の状態は `vault_instructions` にある。メモリの中の状態（ためた識別子、列）は、停止すると失われるが、未処理の指示は次の起動の流し直しで拾う。
- Concurrency strategy: 1 本の Promise の列。指示の処理と、つなぎ直しを、同じ列につなぐ。

**Implementation Notes**

- Integration: `watchInserts` に、再開位置が無いときの開始時刻（`startAtOperationTime`）を渡せるようにする。
- Validation: 再開位置なしで開く場合に指示を取りこぼさないことを、実際の MongoDB を使った結合テストで確かめる（`research.md` の「確かめていないこと」）。取りこぼす場合は、タスクを止めて設計に戻る。
- Risks: 起動のときに使えない再開位置が保存されていた場合、起動は成功し、そのあとの `error` からつなぎ直しに入る。再開位置の壊れ方によっては、接続を開いた時点ではエラーにならず、最初の指示が届いた時点でエラーになる（その指示は接続からは届かず、つなぎ直しのあとの流し直しが拾う。実測）。

#### VaultNamespaceBuilder

| Field | Detail |
|---|---|
| Intent | 指示を Vault のリポジトリに反映する（既存）。この spec での変更は 3 点 |
| Requirements | 1.5, 6.1, 8.1–8.6 |

**変更 1: `grant-change-prefix` の削除**

- `applyGrantChangePrefix` と、`dispatchOp` の該当する分岐を削除する。`namespacesWrittenBy` は `payload.namespace` だけを見る。
- `mountSubtreeInTree` は `rename-prefix` も使っているので残す。

**変更 2: `bulk-upsert` が版の見つからないページを飛ばす**

- 版を取得したあと、指示に含まれるページを「版が見つかった」「見つからなかった」に分ける。見つからなかったページは、tree の変更に含めない。
- 見つからなかったページが 1 件以上あれば、警告を 1 回出す（指示の識別子、件数、版の識別子）。
- 版が見つかったページが 0 件なら、commit を作らずに戻る（`/trash/` だけの指示と同じ扱い）。
- 本文が空の文字列である版は「見つかった」に含める。
- commit のメッセージの件数（`N entries`、`entryCount`）は、実際に書いたページの件数にする。

**変更 3: ref が進んだあとの失敗を区別する**

```typescript
/** ref は進んだが、vault_namespace_state の更新が終わっていない */
export class NamespaceStateNotRecordedError extends Error {
  /** vault_namespace_state の更新だけをやり直す。反映はやり直さない */
  readonly completeRecording: () => Promise<void>;
}
```

- `commitAndUpdateRef` は、`updateRef` が成功したあとの `upsertNamespace` の失敗を、このエラーに包んで投げる。
- `updateRef` より前の失敗は、これまでどおりの例外である（反映をやり直してよい）。
- `completeRecording` は、その namespace の ref をその時点で読み直し、読んだ commit で `upsertNamespace` を呼ぶ。反映のときの commit を覚えておいて書くことはしない。反映から `completeRecording` までの間に、squash が同じ namespace の ref を書き換えることがあるためである（squash は ref と `vault_namespace_state` の両方を自分で更新する。確認済み）。
- `completeRecording` は、反映と同じ namespace の排他（`withNamespaceLock`）の中で実行する。ref の読み直しと状態の更新の間に、squash が割り込まないようにするためである。

### vault-manager / models

#### VaultInstructionModel

| Field | Detail |
|---|---|
| Intent | `vault_instructions` の読み書き（既存）。「諦めた」状態を足す |
| Requirements | 2.2, 2.3, 2.4, 2.5, 4.2, 4.3, 5.1, 5.2 |

```typescript
interface IVaultInstructionDocument {
  markProcessed(): Promise<void>; // 既存
  /** abandonedAt・attempts・lastError を 1 回の更新で書く */
  markAbandoned(attempts: number, lastError: string): Promise<void>;
}

interface IVaultInstructionModel {
  /** { processedAt: null, abandonedAt: null } を issuedAt, _id の順に返す */
  drainCursor(): Query;
  /** { processedAt: null, abandonedAt: null, attempts >= 1 } を「諦めた」にし、件数を返す */
  abandonLegacyFailures(): Promise<number>;
  /** 諦めた指示の件数 */
  countAbandoned(): Promise<number>;
  /** 条件に abandonedAt: null を足す（諦めた指示には手を加えない） */
  supersedeUnprocessedBefore(issuedAt: Date): Promise<void>;
}
```

- `recordFailure` / `appendFailure` は、呼び出す箇所が無くなるので削除する。`setProcessedAt` は、呼び出す箇所が無ければあわせて削除する（実装のタスクで確かめる）。
- `abandonLegacyFailures` が 1 件以上を諦めた場合、`VaultInstructionWatcher` が件数を error として 1 回出す。

### vault-manager / controllers

#### StorageStatsController

##### API Contract

| Method | Endpoint | Request | Response | Errors |
|---|---|---|---|---|
| GET | `/internal/storage-stats` | — | `StorageStatsResponse` に `abandonedInstructionCount: number` を足したもの | 500 |

- `stuckInstructionCount` は削除する。この項目を読むコードは、リポジトリの中に vault-manager の controller とそのテストしか無い（検索で確認済み）。
- `abandonedInstructionCount` は、いま残っている諦めた指示の件数である（30 日で消えるので、累計ではない）。

## Data Models

### Logical Data Model

`vault_instructions` の文書の状態は、次の 3 つのどれかである。

| 状態 | `processedAt` | `abandonedAt` | `attempts` | 起動時の扱い |
|---|---|---|---|---|
| 未処理 | null | null（または項目なし） | 0 | 流し直す |
| 処理済み | 日時 | null | 0（古い版が残した値のこともある） | 何もしない。24 時間後に消える |
| 諦めた | null | 日時 | 試行した回数 | 何もしない。30 日後に消える |

- `{ processedAt: null, abandonedAt: null, attempts >= 1 }` は、古い版が残した文書だけがとる形である。起動時に「諦めた」に変える。
- 方針の無い種類をすぐに諦めた場合、`attempts` は 0、`lastError` は「方針の無い種類である」ことを示す文になる。

### Physical Data Model

```typescript
// vault_instructions に足す項目（vault-manager と apps/app の両方の schema）
abandonedAt: { type: Date, default: null }

// 足す索引（vault-manager の schema）
// abandonedAt が日時の文書だけが対象になる（null と項目なしは TTL の対象にならない）
vaultInstructionSchema.index({ abandonedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });
```

- 流し直しの問い合わせ `{ processedAt: null, abandonedAt: null }` は、既存の索引 `{ processedAt: 1, issuedAt: 1 }` を使う。未処理と諦めた指示は、通常どちらも少数なので、`abandonedAt` の絞り込みのための複合索引は足さない。
- 既存の文書を書き換える移行の処理は要らない（項目の無い文書は `abandonedAt: null` の条件に一致する）。

### Data Contracts & Integration

`@growi/core` の `interfaces/vault/vault-instruction.ts`:

```typescript
export type VaultInstructionOp =
  | 'upsert'
  | 'bulk-upsert'
  | 'remove'
  | 'rename-prefix'
  | 'reset-all';

export interface VaultInstructionPayload {
  // fromNamespace を削除する。ほかは変えない
}

export interface VaultInstructionDoc {
  // 既存の項目に加えて
  readonly abandonedAt: Date | null;
}
```

- 書き込む側の分担は変えない。apps/app は指示を作るだけで、`processedAt`・`abandonedAt`・`attempts`・`lastError` は vault-manager だけが書く。

## Error Handling

### Error Strategy

失敗の原因は分類しない。指示の種類だけで方針を決める。

### Error Categories and Responses

| 場面 | 対応 | ログ |
|---|---|---|
| 反映の失敗（方針: 使い切ったら諦める） | 1, 2, 4, 8, 15, 30 秒の間隔で再試行。使い切ったら諦める | 失敗ごとに debug。諦めたときに error を 1 回 |
| 反映の失敗（方針: 成功するまで） | 30 秒の間隔まで広げて、成功するまで再試行 | 1 回目と、以後 20 回ごとに error |
| ref が進んだあとの状態の更新の失敗 | 次の試行から、状態の更新だけを再試行 | 反映の失敗と同じ |
| 処理済み・諦めたの記録の失敗 | 成功するまで再試行 | 1 回目と、以後 20 回ごとに error |
| 方針の無い種類の指示 | 反映を試みずに諦める | error を 1 回 |
| 更新前から残る失敗した指示 | 起動時にまとめて諦める | 件数を error で 1 回 |
| change stream のエラー | つなぎ直しを、成功するまで再試行 | エラーの発生時に error。つなぎ直しの 1 回目と、以後 20 回ごとに error |
| `bulk-upsert` で版が見つからない | そのページを飛ばす | warn を 1 回 |
| 再試行・つなぎ直しの最中の停止 | 打ち切る。指示は未処理のまま | info |

### Monitoring

- `GET /internal/storage-stats` の `abandonedInstructionCount`
- 起動時の流し直しのまとめ（既存の info ログ）に、諦めた件数を足す

## Testing Strategy

テストは、外から見える結果（Vault の中身、`vault_instructions` の文書の状態、処理の順番）を確かめる。内部の関数が呼ばれた回数だけを確かめるテストは書かない。待ち時間は差し替えて、実際には待たない。

### Unit Tests

- `retryWithBackoff`: 間隔の並びどおりに待つこと。使い切ると `'exhausted'` と最後の失敗を返すこと。`repeatLast` が true なら最後の間隔で続けること。待っている最中の停止の合図で `'aborted'` を返し、それ以上 `step` を呼ばないこと（1.1、1.6、3.4）
- `InstructionFailurePolicy`: 5 つの種類の方針（3.2、3.3）。`failurePolicyFor('grant-change-prefix')` と未知の文字列が `undefined` を返すこと（3.6、6.1）。`BOUNDED_RETRY_SCHEDULE` の合計が 60 秒であること（1.4）
- `VaultNamespaceBuilder`: `updateRef` のあとで状態の更新が失敗すると `NamespaceStateNotRecordedError` を投げ、`completeRecording` を呼ぶと `vault_namespace_state` が ref と一致すること（1.5）

### Integration Tests（実際の MongoDB と bare リポジトリ。`src/__tests__/`）

- **順番が保たれる**: 「版 1 に更新」を 2 回失敗させてから成功させ、その間に「版 2 に更新」を発行する。Vault の中身が版 2 になり、再起動しても版 2 のままであること（1.1〜1.3、1.7）
- **諦めた指示は流し直されない**: 成功しない `upsert` のあとに、同じページの成功する `upsert` を発行する。前者が「諦めた」になり、後者が反映され、再起動のあとも Vault の中身が変わらないこと（2.1〜2.4）
- **記録だけの再試行**: 自分の配下への `rename-prefix`（`/a` → `/a/b`）で、反映のあとの `markProcessed` を 1 回失敗させる。フォルダが 1 段だけ深くなり（`a/b/b/` にならない）、指示が処理済みになること（1.5）
- **`reset-all` は後続を止める**: `reset-all` を数回失敗させ、その間に `upsert` を発行する。`reset-all` が成功するまで `upsert` が反映されず、成功したあとに反映されること。`reset-all` は、諦めた指示の `abandonedAt` を変えないこと（3.4、2.5）
- **停止で打ち切る**: 再試行の最中に `stop()` を呼ぶ。`stop()` が戻り、指示が未処理・`attempts` 0 のまま残り、次の `start()` で処理されること（1.6、5.3）
- **更新前の失敗した指示**: `{ processedAt: null, attempts: 3 }` の指示と、`{ processedAt: null, attempts: 0 }` の指示を置いて起動する。前者が「諦めた」になって反映されず、後者が反映されること（5.1、5.2）
- **方針の無い種類**: `op: 'grant-change-prefix'` の文書を直接置いて起動する。待ち時間なしで「諦めた」になり、後続の指示が反映されること（3.6、6.4）
- **つなぎ直し**: 動いている change stream をエラーで終わらせ、切れている間に指示を発行する。再起動なしで、その指示と、つなぎ直しのあとに発行した指示が、発行した順に反映されること。使えない再開位置を保存した状態でも、同じ結果になること（7.1〜7.5）
- **`bulk-upsert`**: 版のあるページ、版の無いページ、本文が空のページを 1 つの指示で送る。版の無いページのファイルが作られず（既存のファイルがあれば変わらず）、ほかの 2 つが反映され、指示が処理済みになること。全ページの版が無い指示では、namespace の ref が変わらないこと（8.1〜8.5）
- **統計**: 諦めた指示が 1 件あるとき、`GET /internal/storage-stats` が `abandonedInstructionCount: 1` を返すこと（4.2）

### apps/app

- `vault-dispatcher.spec.ts`: `grant-change-prefix` を発行する経路が無いこと。配下のページの権限をまとめて変えたとき、これまでどおりページごとの「消す」と「入れる」が発行されること（6.2、6.5。後者は既存のテストを保つ）
- `clone-e2e.integ.ts`（既存）が通ること

### 型とビルド

- `@growi/core` の型を変えたあと、apps/app と vault-manager の型検査とビルドが通ること（6.3）

## Migration Strategy

- データの移行の処理は無い。新しい版の vault-manager が起動したとき、`abandonLegacyFailures` が、更新前から残っている失敗した指示を「諦めた」に変える。
- apps/app と vault-manager のどちらを先に更新しても動く。
  - vault-manager が先: apps/app は `grant-change-prefix` を発行していないので、影響は無い。
  - apps/app が先: 古い vault-manager は `abandonedAt` を読まない。影響は無い。
- 古い版の vault-manager に戻した場合、古い版は `abandonedAt` を知らないので、諦めた指示（`processedAt: null`）を次の起動で流し直す。これは、更新の前の動きに戻るということである。リリースノートに書く。

## Port-back plan（最終タスク）

`.claude/rules/spec-lifecycle.md` に従い、この spec の最後のタスクで次を行う。

1. `growi-vault-manager` の requirements.md / design.md を、「Amend target」の表のとおりに書き直す。新しい要件は末尾に足し、既存の番号は詰めない
2. この `research.md` の Design Decisions を、`growi-vault-manager` の `research.md` に移す（Decision J 以降として）
3. `growi-vault-gateway` / `growi-vault` / `growi-vault-resilience` / `growi-vault-reconcile` の該当する記述を直す
4. 対象の spec の `spec.json` の `updated_at` を更新する（`phase` / `approvals` は変えない）
5. `.kiro/specs/growi-vault-manager-failed-instructions/` を削除する（この spec は umbrella の `roadmap.md` に登録していないので、そこから消す行は無い）
