# Design Document

## Overview

**Purpose**: GROWI Vault のページのファイルを、GROWI の DB にあるページのいまの記録と整合する配置先にだけ置く。権限の変更・削除・改名のあとに、読めてはいけない namespace にファイルが残ったり、読めるはずのファイルが消えたり古くなったりしないようにする。

**Users**: Vault を clone する利用者は、自分が読めるページだけを最新の内容で受け取る。GROWI の管理者は、取りこぼしが管理者の操作なしに直り、作り直しの要否と再試行の状態を管理画面で確かめられる。

**Impact**: 配置先の判定を apps/app から vault-manager に移す。apps/app の指示は「これらのページが変わった」と「この範囲を突き合わせる」だけになり、vault-manager は指示を適用する時点で `pages` を読み、自分が持つ配置先の一覧と比べて配置を反映する。apps/app の推し量りの仕組み（rename gate、改名をまたいだパスの読み替え、namespace の和からの取り除き、まとめ書きのタイマー、フォルダの移動）と、Vault のためだけに GROWI 本体に足した欄とイベントを取り除く。

この文書の用語（配置先、DB の記録、DB の記録と整合する配置先、配置の反映、全件の突合）は requirements.md の Introduction に従う。vault-manager が持つ「どのページのファイルがどの配置先にあるか」の記録を、配置先の一覧と呼ぶ。

### Goals
- 配置の反映の結果を、最後に反映した時点の DB の記録だけで決める（要件 2）。
- 知らせが届かなかったページと Vault にだけ残ったファイルを、定期の全件の突合で直す（要件 6）。
- 作り直し、手動の再同期、配下ごとの復元・複製、インポートを、1 つの突合（範囲は全体か配下）で扱う。
- apps/app の Vault のコードを大きく減らす（推し量りの仕組みを残さない）。
- この spec を入れたバージョンに上げたあと、作り直すまで Vault を止めることを作りで守る（要件 9）。

### Non-Goals
- vault-manager を複数動かすこと（growi-vault-ha）。ただし配置先の一覧は、後でページ単位の排他の単位として使える形にする。
- 利用者ごとのビューの合成、clone の配信、PAT 認証のやり方の変更。
- ページのパスからファイルのパスを決める規則（`VaultPathMapper`）の変更。
- 作り直さずに既存の Vault を移すこと。
- bootstrap の状態の管理の不具合（`running` のまま残る、`stop()` が止めない、ローリング更新で待ちのまま止まる。GitHub issue #12494）。この spec の前に別に直す。

## Boundary Commitments

### This Spec Owns
- 配置先の規則: ページの DB の記録から、DB の記録と整合する配置先の集まりを求める規則（ページの権限から namespace を決める規則を含む）。vault-manager の中に置く。
- 読む人が読める namespace を決める規則（`{ userId, groupIds }` から namespace の集まりを求める）。vault-manager の中に置く。
- 配置先の一覧（`vault_page_placements`）と、その更新の順序。
- 配置の反映（ページ ID の一覧を受けて、配置先の一覧と DB の記録の差を git に書く）。
- 突合（範囲は全体か配下）と、その進み具合の記録（`vault_reconcile_runs`）。
- 指示の形（`@growi/core` の `vault-instruction.ts`）、ビューの合成の受け渡しの形（`vault-compose-view.ts`）、配置先の一覧の形式のバージョン、突合の記録の形。
- apps/app がページの変更を知らせる仕組みと、そのためのイベントの追加（グループ削除の書き換え、インポート）。
- bootstrap、定期の全件の突合、手動の再同期を、突合の上に載せ替えること。
- 作り直しが要る状態・バージョンの不一致・再試行の状態を、clone の受け付けと管理画面に反映すること。
- Vault のためだけに足した GROWI 本体の欄とイベント（`PageOperation.changedPageIds`、`renameFinished`、`PageUpdateManyEventExtras`）の削除。

### Out of Boundary
- ビューの合成のアルゴリズム（パスと namespace の優先順でまとめる、木の正規化）。この spec は合成への入力（namespace の集まり）の求め方だけを変える。
- git smart HTTP の配信、PAT 認証、利用者の所属グループを引くこと。
- squash と gc の作り。
- bootstrap の状態機械の状態と遷移（`pending` から `escalated` まで）、再試行の間隔と回数、heartbeat。この spec は「状態機械が待つもの」を突合の記録に変えるだけ。
- 手動の再同期の受け付けの制限（範囲のページ数の上限、同時に動かせる数、履歴の保存期間）の決め方。
- 保存の条件として使われる `PageUpdateEventExtras` の変更前の権限（GROWI 本体の権限の衝突の防止）。
- vault-manager の多重化と、そのための指示の取り合い・排他。

### Allowed Dependencies
- vault-manager は、GROWI の `pages` と `revisions` を、使う欄だけを宣言した読み取り専用のモデルで読んでよい。primary から読む。書き込みはしない。
- vault-manager は、`vault_instructions` に処理済み・諦めた・再試行の欄だけを書く（新しい指示を書かない）。
- apps/app は、vault-manager が書く `vault_reconcile_runs` と `vault_sync_state` の vault-manager の欄を読んでよい。書かない。
- 両者の共有の型と定数は `@growi/core/dist/interfaces/vault` だけに置く。規則（関数）は置かない。
- apps/app の growi-vault は、page service と import service のイベントを購読する。page service と import service は growi-vault を import しない。
- vault-manager の木の読み書きは `vault-repo-storage.ts`（#12510 の `git cat-file` 読み取りと isomorphic-git の書き込み）を通す。

### Revalidation Triggers
- `vault-instruction.ts` の指示の種類や payload の形を変えたとき（vault-manager と apps/app を同じリリースで上げる必要がある）。
- 配置先の一覧の形を変えたとき（形式のバージョンを上げ、作り直しを求める）。
- 配置先の規則（権限から namespace、パスからファイルのパス、ゴミ箱・空・リビジョン無しの扱い）を変えたとき。
- 読む人が読める namespace の規則を変えたとき（growi-vault-gateway の clone の受け付けと合わせて確かめる）。
- GROWI 本体の `pages` の欄（`path`、`grant`、`grantedUsers`、`grantedGroups`、`revision`、`isEmpty`）の名前や意味を変えたとき（Prisma への移行を含む）。
- page service がページを書き換えるのにイベントを出さない経路を足したとき（知らせの漏れになる）。
- growi-vault-ha が指示の取り合いを入れるとき（配置の反映をページ単位で排他する必要がある）。

## Architecture

### Existing Architecture Analysis
- apps/app の `VaultDispatcher` は、page service のイベントを受けて、DB と改名の記録から namespace とパスを推し量り、`upsert` / `bulk-upsert` / `remove` / `rename-prefix` を書く。rename gate が改名中のページを保留し、ずれ検出・再同期・bootstrap も rename gate を通して `bulk-upsert` を書く。
- vault-manager は指示を全体で 1 列に 1 件ずつ処理し、パスだけで木を書き換える。ページとファイルの対応を持たない。ref を進めるときに比べて入れ替える仕組みが無いので、正しさは 1 列の処理と namespace ごとの排他に頼る。
- ビューの合成は、apps/app が渡す namespace の名前の一覧で、namespace の木を優先順にまとめる。
- 保つもの: 1 列の処理、namespace ごとの排他、`NamespaceStateNotRecordedError` の扱い、`reset-all` の手順、squash と gc、ビューの合成のアルゴリズム、`VaultPathMapper`、bootstrap の状態機械。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph GROWI_App
        PageService
        ImportService
        Notifier[Page change notifier]
        BootstrapRunner
        FullReconcileScheduler
        ReconcileService
        Gateway
        AdminStatus
    end
    subgraph Shared_DB
        Pages[pages and revisions]
        Instructions[vault instructions]
        Placements[vault page placements]
        Runs[vault reconcile runs]
        SyncState[vault sync state]
    end
    subgraph Vault_Manager
        Watcher[Instruction watcher]
        Processor[Instruction processor]
        Placer[Page placer]
        Reconciler[Reconcile runner]
        Rule[Placement rule]
        TreeWriter[Namespace tree writer]
        Composer[View composer]
    end
    PageService --> Notifier
    ImportService --> Notifier
    Notifier --> Instructions
    BootstrapRunner --> Instructions
    FullReconcileScheduler --> Instructions
    ReconcileService --> Instructions
    BootstrapRunner --> Runs
    ReconcileService --> Runs
    AdminStatus --> Runs
    AdminStatus --> SyncState
    Gateway --> SyncState
    Gateway --> Composer
    Instructions --> Watcher
    Watcher --> Processor
    Processor --> Placer
    Processor --> Reconciler
    Reconciler --> Placer
    Placer --> Rule
    Placer --> Pages
    Placer --> Placements
    Placer --> TreeWriter
    Reconciler --> Runs
    Processor --> SyncState
```

**Architecture Integration**:
- Selected pattern: 状態をそろえる型（desired-state reconciliation）。apps/app は変わったことだけを知らせ、vault-manager が「いまの DB の記録」と「配置先の一覧」の差を git に書く。
- 境界: 配置先の判定と git への書き込みは vault-manager だけが持つ。apps/app は知らせを出すこと、突合を求めること、結果を読むことだけを持つ。
- 保つパターン: 指示の outbox（`vault_instructions`）、1 列の処理、使う欄だけの読み取り専用のモデル（`revisions` の前例）、管理画面のポーリング。
- 新しい部品の理由: 配置先の一覧（取り除く先の唯一のよりどころ）、Page placer（配置の反映）、Reconcile runner（取り除きを含む修復）、Placement rule（vault-manager の中だけの規則）。
- Steering compliance: `@growi/core` には共有の型と定数だけを置く（project-structure.md）。モジュールの公開面は barrel だけ（module-design.md）。

**Dependency direction**: `@growi/core` の型 → 各側のモデル → 規則（純粋な関数） → サービス（Placer、Reconciler、Notifier など） → 入口（watcher、controller、route、イベントの購読）。左へだけ import する。apps/app と vault-manager は互いを import せず、DB の集まりと HTTP（ビューの合成）だけでつながる。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend / Services | vault-manager（Ts.ED 8.5、Node 24） | 配置の反映、突合、ビューの合成 | 新しい依存は無い |
| Backend / Services | apps/app（Express） | 知らせ、突合の要求、clone の受け付け、管理画面の API | 新しい依存は無い |
| Data / Storage | MongoDB（mongoose 6、レプリカセット） | 配置先の一覧、突合の記録、同期の状態 | 新しい集まり 2 つ |
| Data / Storage | git bare repository（isomorphic-git 1.38.8 で書く、`git cat-file --batch` で読む） | namespace ごとの木 | #12510 の部品を使う |
| Messaging / Events | `vault_instructions` の change stream | apps/app → vault-manager の指示 | 指示の種類を入れ替える |

## File Structure Plan

### Directory Structure

```
packages/core/src/interfaces/vault/
├── vault-instruction.ts       # 指示の判別できる union（place-pages / reconcile / reset-all）と指示の種類の一覧
├── vault-compose-view.ts      # ビューの合成の受け渡し（読む人の情報）
├── vault-reconcile-run.ts     # 新規: 突合の範囲・状態・記録の形（apps/app が読む）
├── vault-format.ts            # 新規: 配置先の一覧の形式のバージョンの定数
└── index.ts                   # barrel（上の 4 つを公開）

apps/growi-vault-manager/src/
├── models/
│   ├── page.ts                     # 新規: pages を読む読み取り専用のモデル（使う欄だけ）
│   ├── vault-page-placement.ts     # 新規: 配置先の一覧
│   ├── vault-reconcile-run.ts      # 新規: 突合の記録（進み具合、件数、状態）
│   ├── vault-instruction.ts        # 変更: 指示の種類と payload のスキーマ
│   └── vault-sync-state.ts         # 変更: vault-manager の欄（形式のバージョン、再試行の状態）
├── services/
│   ├── placement/
│   │   ├── index.ts                # barrel（placePages、resolvePlacement、readableNamespaces）
│   │   ├── placement-rule.ts       # 新規: ページの DB の記録 → DB の記録と整合する配置先（純粋な関数）
│   │   ├── reader-namespaces.ts    # 新規: 読む人の情報 → 読める namespace（純粋な関数）
│   │   ├── placement-plan.ts       # 新規: 配置先の一覧と整合する配置先の差 → namespace ごとの書き換え（純粋な関数）
│   │   └── page-placer.ts          # 新規: ページ ID の一覧の配置を反映する
│   ├── reconcile/
│   │   ├── index.ts                # barrel（startReconcile、resumeReconcileRuns）
│   │   └── reconcile-runner.ts     # 新規: 突合を区切りごとに進め、列に続きを積む
│   ├── vault-namespace-builder.ts  # 変更: 木と commit の部品と reset-all だけを残す。旧 op を消す
│   ├── vault-path-mapper.ts        # 変更なし（mapPrefix は配下の範囲の突合で使う）
│   ├── vault-format-gate.ts        # 新規: 形式のバージョンの判定（作り直しが要るか）
│   ├── instruction-failure-policy.ts  # 変更: 新しい指示の種類の方針
│   ├── vault-instruction-processor.ts # 変更: 指示を Placer / Reconciler に振り分け、形式の判定と再試行の状態を書く
│   ├── vault-instruction-watcher.ts   # 変更: 列に vault-manager の中だけの作業（突合の続き）を積めるようにする
│   └── vault-view-composer.ts      # 変更: 読む人の情報から namespace を求める
└── controllers/
    ├── compose-view-controller.ts  # 変更: 読む人の情報を受け取り検証する。作り直しが要るあいだは断る
    └── health-controller.ts        # 変更: 再試行の状態と形式の判定を返す

apps/app/src/features/growi-vault/server/
├── services/
│   ├── vault-page-notifier.ts      # 新規: page service と import service のイベント → 知らせ（place-pages / reconcile）
│   ├── vault-instruction-writer.ts # 新規: 指示を 1 回だけやり直して書く（notifier、bootstrap、突合の要求が共有）
│   ├── vault-readiness.ts          # 新規: bootstrap・形式・バージョンから clone の可否と理由を決める（純粋な関数＋読み取り）
│   ├── reader-identity.ts          # 新規: 利用者の ID から所属グループの ID を引く（vault-namespace-mapper から移す）
│   ├── resilience/
│   │   ├── bootstrap-runner.ts     # 変更: ページを読まず、reset-all と全体の reconcile を出して突合の記録を待つ
│   │   └── full-reconcile-scheduler.ts # 新規（drift-detector.ts を置き換える）: 間隔ごとに全体の reconcile を出す
│   └── reconcile/
│       ├── reconcile-service.ts    # 変更: 受け付けたら範囲の reconcile を出す。一般の利用者には件数を返さない
│       └── reconcile-history-store.ts # 変更: 状態と件数を突合の記録から読む
├── models/
│   ├── vault-instruction.ts        # 変更: 指示の種類と payload のスキーマ
│   └── vault-sync-state.ts         # 変更: bootstrap の突合の ID、全件の突合の欄。drift の欄を消す
├── routes/
│   ├── vault-gateway.ts            # 変更: vault-readiness で判定し、読む人の情報で合成を求める
│   ├── vault-admin.ts              # 変更: 作り直しの要否、バージョンの不一致、再試行の状態、全件の突合の状態を返す
│   └── vault-page.ts               # 変更: 一般の利用者への応答から件数を外す
└── index.ts                        # 変更: notifier と scheduler の配線に置き換える

apps/app/src/features/growi-vault/client/
├── admin/VaultAdminSettings.tsx    # 変更: 作り直しの要否・バージョンの不一致・再試行・全件の突合の表示。drift の節を置き換える
└── components/ReconcileTriggerModal.tsx # 変更: 受け付けの応答の件数を使わない
```

### Modified Files（GROWI 本体）
- `apps/app/src/server/service/page/index.ts` — `handlePrivatePagesForGroupsToDelete` の「公開にする」「別グループへ移す」のあとに、書き換えたページの ID を載せたイベント（`grantRewrittenByGroupDeletion`）を出す。`renameFinished` の発行、`PageUpdateManyEventExtras` の受け渡し、`changedPageIds` の読み取りを消す。
- `apps/app/src/server/events/page.ts` — `grantRewrittenByGroupDeletion` を足し、`PageUpdateManyEventExtras` と `PageRenameFinishedEvent` を消す。`PageUpdateEventExtras` と `capturePreviousGrantState` は残す。
- `apps/app/src/server/models/page-operation.ts` — `changedPageIds` を消す。
- `apps/app/src/server/service/page-operation.ts` — Vault のためだけの起動時の期限の書き換えを消す（Vault の design を根拠にした部分だけ。page operation の再開に要る部分は残す）。
- `apps/app/src/server/service/import/import.ts` — `doImport` で `pages` を取り込んだあとに、取り込みのイベント（`pagesImported`）を出す。
- `apps/app/src/server/service/page/duplicate/run-duplicate-sub-operation.ts`、`run-descendant-duplication-v4.ts` と `service/page/index.ts` の `revertDeletedDescendants` の呼び出し元 — 配下を一括で書いたあとに `descendantsWrittenInBulk` を出す。
- `apps/app/src/server/service/config-manager/config-definition.ts` — `app:vaultFullReconcileIntervalMs` を足し、drift の 3 つの設定を消す。
- `apps/app/src/features/growi-vault/server/services/reconcile/reconcile-concurrency-controller.ts` — 枠を、突合の記録が `running` のあいだ持つ形にする。
- `apps/app/src/features/growi-vault/server/services/reconcile/reconcile-acl-evaluator.ts` — 起点の確認（#12512）だけに使う。配下のページの絞り込みには使わない。
- `apps/growi-vault-manager/src/server-runtime.ts` — 起動時に `managerFormatVersion` を書き、終わっていない突合を積み直す。`VAULT_RECONCILE_CHUNK_SIZE` を読む。
- `apps/app/public/static/locales/*/translation.json`（5 言語） — 作り直しの要否、バージョンの不一致、再試行、全件の突合の表示の文言。

### Removed Files
- apps/app: `services/rename-gate.ts`、`services/vault-dispatcher.ts`、`services/vault-descendants-rename-handler.ts`、`services/vault-rename-finished-handler.ts`、`services/vault-page-update-handler.ts`、`services/vault-delete-completely-and-revert-handler.ts`、`services/admitted-namespace-buffers.ts`、`services/vault-namespace-mapper.ts`、`services/reconcile/reconcile-orchestrator.ts`、`services/resilience/drift-detector.ts`、および各々のテスト。
- vault-manager: `vault-namespace-builder.ts` の `applyUpsert`・`applyRemove`・`applyBulkUpsert`・`applyRenamePrefix` とフォルダの移動の部品（`mergeTrees` など）、`vault-blob-hasher.ts`（単発の upsert だけが使う）、および各々のテスト。

## System Flows

### ページの変更から配置の反映まで

```mermaid
sequenceDiagram
    participant PS as PageService
    participant N as Notifier
    participant I as vault instructions
    participant W as Watcher
    participant P as Placer
    participant DB as pages and placements
    participant G as git
    PS->>N: page event with page ids
    N->>I: place-pages pageIds
    I-->>W: change stream insert
    W->>P: placePages pageIds
    P->>DB: read pages from primary and placement records
    P->>P: resolve placement and plan per namespace
    P->>DB: add new targets to pending
    P->>G: one commit per touched namespace
    P->>DB: confirm placements and clear pending
    W->>I: mark processed
```

- 知らせはページ ID だけを運ぶ。Placer は知らせを適用する時点で `pages` を読むので、知らせの順番や重複は結果を変えない。
- Placer は、反映で触れる namespace（配置先の一覧と DB の記録と整合する配置先の和）の排他を取ってから書く。

### 突合（範囲は全体か配下）

```mermaid
sequenceDiagram
    participant A as App requester
    participant I as vault instructions
    participant W as Watcher
    participant R as Reconciler
    participant Runs as reconcile runs
    participant P as Placer
    A->>I: reconcile runId scope
    I-->>W: change stream insert
    W->>R: start run
    R->>Runs: create run with cursor
    R->>W: enqueue first chunk
    loop each chunk
        W->>R: run chunk
        R->>R: collect page ids in range from pages and placements
        R->>P: placePages ids
        R->>Runs: advance cursor and counts
        R->>W: enqueue next chunk unless done
    end
    R->>Runs: mark done
    A->>Runs: poll status
```

- 区切りはページ ID の昇順で進む（`pages` も配置先の一覧も鍵がページ ID なので、同じ区間を両方から読める）。配下の範囲では、パスが配下にある `pages` と、ファイルのパスが配下の範囲にある配置先の一覧を対象にする。
- 突合の続きは、vault-manager の中だけの作業として列の最後に積む。ほかの指示と交互に進み、再起動したら記録から積み直す。

### 作り直しが要る状態（形式のバージョン）

```mermaid
stateDiagram-v2
    [*] --> RebuildRequired: stored format differs
    RebuildRequired --> Rebuilding: reset-all applied
    Rebuilding --> Ready: full reconcile run done
    Rebuilding --> RebuildRequired: run failed
    Ready --> RebuildRequired: format version raised
```

- `RebuildRequired` のあいだ、vault-manager は `place-pages` と `reconcile` を何もせずに処理済みにし、ビューの合成を断る。apps/app は clone を断り、管理画面に作り直しの操作を出す。
- `reset-all` を反映すると、vault-manager は Vault の中身の形式のバージョンを書く。作り直しの全件の突合が終わると bootstrap が `done` になり、clone を受け付ける。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | DB の記録だけから配置先を決める | PlacementRule | `resolvePlacement` | 配置の反映 |
| 1.2 | namespace とファイルのパスの規則を変えない | PlacementRule, VaultPathMapper | `resolvePlacement` | — |
| 1.3 | DB に無い・ゴミ箱・空・リビジョン無しは配置先なし | PlacementRule, PagePlacer | `resolvePlacement` | 配置の反映 |
| 1.4 | 知らない権限は配置先なし | PlacementRule | `resolvePlacement` | — |
| 1.5 | 中身はいまのリビジョンの本文 | PagePlacer | `placePages` | 配置の反映 |
| 2.1 | 反映の時点の確定した最新の記録で配置を反映 | PagePlacer, PageReadModel | `placePages` | 配置の反映 |
| 2.2 | 整合する配置先にだけ置き、ほかから取り除く | PlacementPlan, NamespaceTreeWriter | `planPlacement`, `applyNamespacePatches` | 配置の反映 |
| 2.3 | 結果を最後に反映した時点の記録だけで決める | PagePlacer, InstructionWatcher | `placePages` | 配置の反映 |
| 2.4 | 知らせのパスや権限を判定に使わない | 指示の形, PagePlacer | `PlacePagesInstruction` | 配置の反映 |
| 2.5 | 完全削除は削除前のすべての配置先から取り除く | PagePlacer, PlacementStore | `placePages` | 配置の反映 |
| 2.6 | 配置先を把握し、すべてを取り除きの対象にする | PlacementStore, PlacementPlan | `PagePlacementRecord` | 配置の反映 |
| 2.7 | 何度反映しても同じ結果 | PlacementPlan, PagePlacer | `planPlacement` | — |
| 2.8 | 途中で止まっても配置先を把握している | PlacementStore, PagePlacer | `markPending`, `confirm` | 配置の反映 |
| 3.1 | 1 ページの操作を知らせる | PageChangeNotifier | イベントの購読 | 配置の反映 |
| 3.2 | 配下の複製・改名・削除・復元を知らせる | PageChangeNotifier, PageService の追加イベント | `updateMany`, `syncDescendantsDelete`, `descendantsWrittenInBulk` | 配置の反映, 突合 |
| 3.3 | 配下の権限の一括変更を知らせる | PageChangeNotifier | `descendantsGrantChanged` | 配置の反映 |
| 3.4 | グループ削除の書き換えを知らせる | PageService の追加イベント, PageChangeNotifier | `grantRewrittenByGroupDeletion` | 配置の反映 |
| 3.5 | 中断した改名の再開を知らせる | PageChangeNotifier | `updateMany` | 配置の反映 |
| 3.6 | DB で動かなかったページは動かさない | PagePlacer | `placePages` | 配置の反映 |
| 3.7 | GROWI の操作を遅らせない | PageChangeNotifier, InstructionWriter | `notify` | — |
| 4.1 | 同じ配置先に 1 ファイル、決まった規則の中身 | PlacementPlan, PlacementStore | `planPlacement` | — |
| 4.2 | 1 ページが外れても残りがあれば残す | PlacementPlan | `planPlacement` | — |
| 4.3 | 主張するページが無くなったら取り除く | PlacementPlan | `planPlacement` | — |
| 4.4 | 順番によらず同じ中身 | PlacementPlan | `pickOwner` | — |
| 5.1 | 一時的な障害は成功するまで再試行 | InstructionFailurePolicy, InstructionProcessor | 失敗の方針 | — |
| 5.2 | ページの側の理由は配置先なし | PagePlacer | `placePages` | 配置の反映 |
| 5.3 | 再試行の状態を管理画面と状態の確認の口で見せる | InstructionProcessor, HealthController, VaultAdminRoutes | `ApplyRetryState` | — |
| 5.4 | 知らせの書き込みの失敗はログに残し突合で直す | InstructionWriter, FullReconcileScheduler | `writeInstruction` | 突合 |
| 6.1 | 定期の全件の突合、間隔は設定 | FullReconcileScheduler | 設定 `app:vaultFullReconcileIntervalMs` | 突合 |
| 6.2 | ページと配置先の一覧の両方を対象にする | ReconcileRunner | `runChunk` | 突合 |
| 6.3 | DB に無いページのファイルを取り除く | ReconcileRunner, PagePlacer | `runChunk` | 突合 |
| 6.4 | 突合のあいだも clone と反映を止めない | ReconcileRunner, InstructionWatcher | 列への続きの積み込み | 突合 |
| 6.5 | 最後の突合の時刻・件数・失敗を見せる | ReconcileRunStore, VaultAdminRoutes, VaultAdminSettings | `VaultReconcileRunView` | — |
| 6.6 | 食い違いの無いページの namespace を変えない | PlacementPlan, PagePlacer | `planPlacement` | 突合 |
| 7.1 | 作り直しは中身と把握を捨てて全件の突合 | BootstrapRunner, NamespaceTreeWriter（reset-all）, ReconcileRunner | `reset-all`, `reconcile` | 作り直し |
| 7.2 | 作り直しのあいだ clone を断る | VaultReadiness, VaultGateway | `decideReadiness` | 作り直し |
| 7.3 | 作り直しの開始後の変更も反映されている | PagePlacer, ReconcileRunner | `placePages` | 作り直し |
| 7.4 | 再起動しても置かれていないページを残さない | ReconcileRunStore, ReconcileRunner, BootstrapRunner | `resumeReconcileRuns` | 作り直し |
| 8.1 | 範囲のページと範囲に配置先があるページの両方 | ReconcileService, ReconcileRunner | `reconcile`（配下） | 突合 |
| 8.2 | 一般の利用者でも読めるかによらず反映 | ReconcileRunner | `runChunk` | 突合 |
| 8.3 | 読める namespace を広げない | PlacementRule, ReaderNamespaces | `resolvePlacement` | — |
| 8.4 | 起動の経路・上限・同時数・履歴は変えない | ReconcileService, ReconcileHistoryStore | `submit` | — |
| 8.5 | 範囲の中の DB に無いページのファイルを取り除く | ReconcileRunner | `runChunk` | 突合 |
| 8.6 | 一般の利用者に読めないページの存在や数を返さない | ReconcileService, VaultPageRoutes | `submit` の応答 | — |
| 9.1 | 作り直すまで反映せず clone を断る | VaultFormatGate, InstructionProcessor, VaultReadiness | `isRebuildRequired` | 形式の状態 |
| 9.2 | 作り直しの要否と操作を管理画面に出す | VaultAdminRoutes, VaultAdminSettings | `/vault/status` | 形式の状態 |
| 9.3 | wiki の利用を妨げない | PageChangeNotifier, VaultFormatGate | — | — |
| 9.4 | バージョンの不一致で止め、管理画面に出す | VaultFormatGate, VaultReadiness, VaultAdminRoutes | `managerFormatVersion` | 形式の状態 |
| 9.5 | 作り直しが終わったら反映と clone を始める | BootstrapRunner, VaultReadiness | `decideReadiness` | 形式の状態 |
| 10.1 | 認証・読める namespace・合成・パスの規則を変えない | ReaderNamespaces, VaultViewComposer | `readableNamespaces` | — |
| 10.2 | 作り直したあとの配置は前の作りが正しく反映した場合と同じ | PlacementRule | `resolvePlacement` | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| Vault instruction contract | @growi/core 型 | 指示・突合の記録・合成の受け渡し・形式のバージョン | 2.4, 9.4 | — | Event, State |
| PlacementRule | vault-manager 規則 | ページの DB の記録 → 整合する配置先 | 1.1–1.4, 8.3, 10.2 | VaultPathMapper (P0) | Service |
| ReaderNamespaces | vault-manager 規則 | 読む人の情報 → 読める namespace | 10.1, 8.3 | — | Service |
| PlacementPlan | vault-manager 規則 | 配置先の一覧と整合する配置先の差 → namespace ごとの書き換え | 2.2, 2.6, 2.7, 4.1–4.4, 6.6 | — | Service |
| PageReadModel | vault-manager モデル | `pages` の読み取り（primary、使う欄だけ） | 2.1, 1.3 | MongoDB (P0) | State |
| PlacementStore | vault-manager モデル | 配置先の一覧の読み書き | 2.5, 2.6, 2.8, 4.1 | MongoDB (P0) | State |
| PagePlacer | vault-manager サービス | ページ ID の一覧の配置を反映する | 1.3, 1.5, 2.1–2.8, 3.6, 5.2, 7.3 | PlacementRule, PlacementPlan, PlacementStore, NamespaceTreeWriter (P0) | Service |
| NamespaceTreeWriter | vault-manager サービス | namespace ごとに足す・置き換える・取り除くを 1 commit で書く。reset-all | 2.2, 7.1 | vault-repo-storage (P0) | Service |
| ReconcileRunStore | vault-manager モデル | 突合の記録 | 6.5, 7.4 | MongoDB (P0) | State |
| ReconcileRunner | vault-manager サービス | 突合を区切りごとに進める | 6.2–6.4, 7.1, 7.4, 8.1, 8.2, 8.5 | PagePlacer, ReconcileRunStore, InstructionWatcher (P0) | Batch |
| VaultFormatGate | vault-manager サービス | 作り直しが要るかの判定 | 9.1, 9.4 | vault_sync_state (P0) | Service |
| InstructionProcessor / Watcher | vault-manager 入口 | 指示を振り分け、列に作業を積む、再試行の状態を書く | 2.3, 5.1, 5.3, 6.4, 9.1 | PagePlacer, ReconcileRunner, VaultFormatGate (P0) | Batch, State |
| VaultViewComposer / ComposeViewController | vault-manager 入口 | 読む人の情報で合成し、作り直しが要るあいだは断る | 9.1, 10.1 | ReaderNamespaces (P0) | API |
| HealthController | vault-manager 入口 | 再試行と形式の状態を返す | 5.3 | vault_sync_state (P1) | API |
| PageChangeNotifier | apps/app サービス | イベント → 知らせ | 3.1–3.5, 3.7, 9.3 | InstructionWriter (P0) | Event |
| InstructionWriter | apps/app サービス | 指示を書く（1 回だけやり直す） | 5.4, 3.7 | vault_instructions (P0) | Service |
| PageService / ImportService のイベント | GROWI 本体 | グループ削除の書き換えとインポートを知らせの元にする | 3.4, 3.1 | — | Event |
| BootstrapRunner | apps/app サービス | reset-all と全体の突合を出し、突合の記録を待つ | 7.1–7.4, 9.5 | InstructionWriter, vault_reconcile_runs (P0) | Batch, State |
| FullReconcileScheduler | apps/app サービス | 間隔ごとに全体の突合を出す | 6.1, 5.4 | InstructionWriter (P0) | Batch |
| ReconcileService / HistoryStore | apps/app サービス | 手動の再同期の受け付けと履歴 | 8.1, 8.4, 8.6 | InstructionWriter, vault_reconcile_runs (P0) | Service, API |
| VaultReadiness | apps/app サービス | clone の可否と理由 | 7.2, 9.1, 9.4, 9.5 | vault_sync_state (P0) | Service |
| VaultGateway / ReaderIdentity | apps/app 入口 | 判定してから読む人の情報で合成を求める | 7.2, 10.1 | VaultReadiness, VaultManagerClient (P0) | API |
| VaultAdminRoutes / VaultAdminSettings | apps/app 入口・画面 | 作り直し・不一致・再試行・全件の突合の表示 | 5.3, 6.5, 9.2, 9.4 | vault_sync_state, vault_reconcile_runs (P1) | API |

### @growi/core の型

#### Vault instruction contract

| Field | Detail |
|-------|--------|
| Intent | apps/app と vault-manager の受け渡しの形を 1 か所で決める |
| Requirements | 2.4, 9.4 |

**Responsibilities & Constraints**
- 指示は判別できる union にし、指示の種類ごとに必要な項目だけを持たせる。省略可能な項目の寄せ集めにしない。
- 指示はパス・権限・リビジョンを運ばない（要件 2.4）。
- 規則（関数）は置かない。

**Contracts**: Event [x] / State [x]

```typescript
export const VAULT_INSTRUCTION_OPS = ['place-pages', 'reconcile', 'reset-all'] as const;
export type VaultInstructionOp = (typeof VAULT_INSTRUCTION_OPS)[number];

export type VaultReconcileScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'subtree'; readonly pagePath: string };

export type VaultReconcileTrigger =
  | { readonly kind: 'bootstrap' }
  | { readonly kind: 'schedule' }
  | { readonly kind: 'system' } // restore / duplicate / import
  | { readonly kind: 'user'; readonly userId: string; readonly isAdmin: boolean };

export type VaultInstruction =
  | { readonly op: 'place-pages'; readonly payload: { readonly pageIds: readonly string[] } }
  | {
      readonly op: 'reconcile';
      readonly payload: {
        readonly runId: string;
        readonly scope: VaultReconcileScope;
        readonly trigger: VaultReconcileTrigger;
        /** Stop as failed when more pages than this are found (manual reconcile only). */
        readonly maxPages: number | null;
      };
    }
  | { readonly op: 'reset-all'; readonly payload: Record<string, never> };

export interface VaultInstructionDoc {
  readonly _id: string;
  readonly instruction: VaultInstruction; // stored as op + payload
  readonly issuedAt: Date;
  readonly processedAt: Date | null;
  readonly abandonedAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
}

/** vault-reconcile-run.ts */
export type VaultReconcileRunStatus = 'running' | 'done' | 'failed';
export interface VaultReconcileRunView {
  readonly runId: string;
  readonly scope: VaultReconcileScope;
  readonly trigger: VaultReconcileTrigger;
  readonly status: VaultReconcileRunStatus;
  readonly placedPageCount: number;
  readonly startedAt: Date;
  readonly completedAt: Date | null;
  readonly lastError: string | null; // 'limit-exceeded' or the failure message
}

/** vault-format.ts */
export const VAULT_PLACEMENT_FORMAT_VERSION = 1;

/** vault-compose-view.ts */
export interface VaultReader {
  readonly userId: string;
  readonly groupIds: readonly string[];
}
export interface ComposeViewRequest { readonly reader: VaultReader }
export interface ComposeViewResponse { readonly viewRef: string; readonly commitOid: string }
```

- Ordering / delivery: 少なくとも 1 回届く。同じ指示が 2 回適用されても結果は同じ（要件 2.7）。
- `maxPages` は手動の再同期の範囲の上限で、vault-manager 側でも上限を超えたら突合を `failed`（`limit-exceeded`）にする。

**Implementation Notes**
- Integration: 両側の mongoose スキーマの指示の種類の enum は `VAULT_INSTRUCTION_OPS` から作る。`@growi/core` は changeset で minor を上げる（使うのはこの monorepo の apps/app と vault-manager だけで、外の利用者はいない）。
- Risks: 古い vault-manager は新しい指示の種類を知らないので諦める。要件 9.4 の判定で clone を断るので、中身が配られることはない。

### vault-manager の規則

#### PlacementRule

| Field | Detail |
|-------|--------|
| Intent | ページの DB の記録から、DB の記録と整合する配置先の集まりを求める |
| Requirements | 1.1, 1.2, 1.3, 1.4, 8.3, 10.2 |

**Responsibilities & Constraints**
- 入力はページの DB の記録だけ（DB に無いページは `null`）。出力は配置先の集まりとリビジョンの ID、または配置先なし。
- 権限から namespace を決める規則は今の apps/app の `derivePageNamespaces` と同じ（公開 → `public`、リンクを知っている人だけ → `restricted-link`、グループ → 各 `group-<id>`、本人だけ → 各 `user-<id>-only-me`、それ以外 → 無し）。
- ファイルのパスは `VaultPathMapper.map` で決める。ゴミ箱は `isExcludedFromVault`。

**Contracts**: Service [x]

```typescript
export interface PageRecord {
  readonly _id: string;
  readonly path: string;
  readonly grant: number;
  readonly grantedUserIds: readonly string[];
  readonly grantedGroupIds: readonly string[];
  readonly revisionId: string | null;
  readonly isEmpty: boolean;
}

export interface PlacementTarget {
  readonly namespace: string;
  readonly filePath: string;
}

export type ResolvedPlacement =
  | { readonly kind: 'placed'; readonly revisionId: string; readonly targets: readonly PlacementTarget[] }
  | { readonly kind: 'none' };

export function resolvePlacement(page: PageRecord | null): ResolvedPlacement;
```
- Postconditions: `targets` は namespace とファイルのパスの組に重複が無い。`kind: 'none'` のときは何も置かない。
- Invariants: 同じ入力には同じ出力を返す（純粋な関数）。

#### ReaderNamespaces

| Field | Detail |
|-------|--------|
| Intent | 読む人の情報から、読める namespace の集まりを求める |
| Requirements | 8.3, 10.1 |

```typescript
export function readableNamespaces(reader: VaultReader): readonly string[];
```
- 結果は今の apps/app の `computeAccessibleNamespaces` と同じ（`public`、`restricted-link`、各 `group-<id>`、`user-<id>-only-me`）。
- Preconditions: `userId` と `groupIds` の各要素は 24 桁の 16 進数（ObjectId の文字列）。外れた値は ComposeViewController が断る。

#### PlacementPlan

| Field | Detail |
|-------|--------|
| Intent | 配置先の一覧と DB の記録と整合する配置先の差から、namespace ごとの書き換えを決める |
| Requirements | 2.2, 2.6, 2.7, 4.1, 4.2, 4.3, 4.4, 6.6 |

**Responsibilities & Constraints**
- 対象のページごとに、取り除く配置先（一覧の確定の側と書きかけの側にあり、整合する配置先に無いもの）と、置く配置先（整合する配置先）を求める。
- 同じ配置先を主張するページの集まりから、置く中身を選ぶ（ページ ID が最小のページ。Decision P3）。主張するページが残るあいだは取り除かない。
- 変わらない配置先（同じリビジョン、同じ持ち主）は書き換えに含めない（要件 6.6）。

```typescript
export interface PlacementRecord {
  readonly pageId: string;
  readonly confirmed: readonly PlacedFile[];
  readonly pending: readonly PlacementTarget[];
}
export interface PlacedFile extends PlacementTarget {
  readonly revisionId: string;
  readonly blobOid: string;
}

export interface PlanInput {
  readonly pages: ReadonlyMap<string, ResolvedPlacement>; // pageId -> resolved
  readonly records: ReadonlyMap<string, PlacementRecord>; // pageId -> current record
  /** Other pages claiming any target touched by this plan, keyed by "namespace\u0000filePath". */
  readonly otherClaimants: ReadonlyMap<string, readonly PlacedFile[]>;
}

export type FileChange =
  | { readonly kind: 'write'; readonly filePath: string; readonly source: ContentSource }
  | { readonly kind: 'delete'; readonly filePath: string };
export type ContentSource =
  | { readonly kind: 'blob'; readonly blobOid: string }
  | { readonly kind: 'revision'; readonly revisionId: string };

export interface PlacementPlanResult {
  readonly changesByNamespace: ReadonlyMap<string, readonly FileChange[]>;
  readonly nextRecords: ReadonlyMap<string, readonly PlacementTarget[]>; // pageId -> confirmed targets after apply
  readonly pendingTargets: ReadonlyMap<string, readonly PlacementTarget[]>; // pageId -> targets to add as pending before apply
}

export function planPlacement(input: PlanInput): PlacementPlanResult;
export function pickOwner(claimants: readonly { readonly pageId: string }[]): string;
```
- Invariants: 同じ `PlanInput` には同じ結果を返す。`changesByNamespace` が空なら git を書かない。

### vault-manager のモデル

#### PageReadModel（`models/page.ts`）
- `pages` を、`_id`・`path`・`grant`・`grantedUsers`・`grantedGroups.item`・`revision`・`isEmpty` だけを宣言した読み取り専用のスキーマ（`strict: true`）で読む。`revisions` の読み取り専用のモデルと同じ形にする。
- 読み取りは primary から行う（`readPreference: 'primary'` を問い合わせごとに指定する）。
- 静的メソッド: `findPlacementRecordsByIds(ids)`、`idsInRange(afterId, limit)`、`idsInSubtree(pagePath, afterId, limit)`（パスの正規表現は `escapeStringForMongoRegex` で作る）。

#### PlacementStore（`models/vault-page-placement.ts`）

**Contracts**: State [x]

- 集まり `vault_page_placements`。1 ページ 1 文書（`_id` はページ ID の文字列）。`confirmed`（`PlacedFile[]`）、`pending`（`PlacementTarget[]`）、`updatedAt` を持つ。
- 索引: `confirmed.namespace` と `confirmed.filePath` の複合（配置先から主張しているページを引く）、`confirmed.filePath`（配下の範囲の突合で前方一致に使う）。
- 静的メソッド: `findByPageIds(ids)`、`findClaimants(targets)`、`addPending(pageId, targets)`、`confirm(pageId, files)`（`pending` を空にする。`files` が空なら文書を消す）、`idsInRange(afterId, limit)`、`idsUnderFilePrefix(prefix, afterId, limit)`、`deleteAll()`（reset-all）。
- Persistence & consistency: 「書きかけを足す → git に書く → 確定する」の順にする（Decision P2）。書きかけが残った文書は、次の反映で取り除きの対象に含める。
- Concurrency strategy: すべての配置の反映は 1 列の処理の中で行う。

#### ReconcileRunStore（`models/vault-reconcile-run.ts`）
- 集まり `vault_reconcile_runs`。`_id` は runId。`scope`、`trigger`、`maxPages`、`status`、`cursor`（`{ phase: 'pages' | 'placements', afterId: string | null }`）、`placedPageCount`、`startedAt`、`completedAt`、`lastError` を持つ。書くのは vault-manager だけ。
- 索引: `status`、`startedAt`（管理画面の「最後の全件の突合」の読み取り）。終わった記録は 30 日で消す（TTL）。
- 静的メソッド: `start(runId, scope, trigger, maxPages)`（同じ runId がすでにあれば何もしない）、`advance(runId, cursor, placedDelta)`、`finish(runId, status, lastError)`、`findUnfinished()`、`deleteAll()`（reset-all。走っている作り直しの突合の記録は消さない）。

#### vault_sync_state（vault-manager の欄）
- `managerFormatVersion`: vault-manager が起動時に書く、自分が扱う形式のバージョン。
- `contentFormatVersion`: `reset-all` を反映し終えたときに書く、Vault の中身の形式のバージョン。
- `applyRetry`: 再試行が続いているあいだの `{ op, attempts, since, lastError }`。成功したら `null`。

### vault-manager のサービス

#### PagePlacer

| Field | Detail |
|-------|--------|
| Intent | ページ ID の一覧の配置を反映する |
| Requirements | 1.3, 1.5, 2.1, 2.2, 2.3, 2.5, 2.6, 2.7, 2.8, 3.6, 5.2, 7.3 |

**Responsibilities & Constraints**
- 1 回の呼び出しで、ページを primary から読み、配置先の一覧を読み、`resolvePlacement` と `planPlacement` で書き換えを決め、書きかけを足し、触れる namespace の排他を取って namespace ごとに 1 commit で書き、確定する。
- 本文はリビジョンが変わったページだけ読む（一覧の blob の ID を使い回す）。リビジョンの本文が見つからないページは、配置先なしとして計画し直す（要件 5.2）。
- 1 回に扱うページ ID は 1,000 件まで。呼び出し側が分ける。

**Dependencies**
- Outbound: PageReadModel、PlacementStore、PlacementRule、PlacementPlan、NamespaceTreeWriter、RevisionModel（P0）

**Contracts**: Service [x]

```typescript
export interface PlacePagesResult {
  readonly placedPageCount: number;
  readonly touchedNamespaces: readonly string[];
}
export function placePages(pageIds: readonly string[]): Promise<PlacePagesResult>;
```
- Preconditions: 1 列の処理の中から呼ぶ（同じページを並べて反映しない）。
- Postconditions: 返ったとき、各ページのファイルは DB の記録と整合する配置先にだけあり、配置先の一覧の確定の側がそれと一致し、書きかけの側が空。
- Errors: git やディスク、DB の一時的な障害は例外として投げる（呼び出し側が再試行する）。ページの側の理由では投げない。

**Implementation Notes**
- Integration: 排他は `withNamespaceLock`（再入できない）。`NamespaceStateNotRecordedError` は、ref が進んだあとの状態の記録だけを再試行する今の扱いをそのまま使う。
- Validation: 結合テストで、改名・権限の変更・完全削除・同じパスの重なりのあとに、木と一覧が一致することを確かめる。
- Risks: 1 万ページの改名の時間。実装の最初に測る（research.md の Decision P4）。

#### NamespaceTreeWriter（`vault-namespace-builder.ts` を絞ったもの）
- 1 つの namespace に、足す・置き換える・取り除くの書き換えをまとめて当て、変わるディレクトリを 1 度だけ書いて 1 commit で ref を進める。取り除いて空になったディレクトリは消す。
- `reset-all` は今の手順に、配置先の一覧と終わった突合の記録の削除、`contentFormatVersion` の書き込みを足す。

```typescript
export function applyNamespaceChanges(
  namespace: string,
  changes: readonly ResolvedFileChange[],
  message: string,
): Promise<void>;
export type ResolvedFileChange =
  | { readonly kind: 'write'; readonly filePath: string; readonly blobOid: string }
  | { readonly kind: 'delete'; readonly filePath: string };
```

#### ReconcileRunner

| Field | Detail |
|-------|--------|
| Intent | 突合を区切りごとに進め、ほかの指示と交互に進める |
| Requirements | 6.2, 6.3, 6.4, 7.1, 7.4, 8.1, 8.2, 8.5 |

**Contracts**: Batch [x]

##### Batch / Job Contract
- Trigger: `reconcile` の指示（突合の開始）。起動時の `resumeReconcileRuns`（終わっていない記録の積み直し）。
- Input / validation: 範囲は全体か配下。配下のパスは GROWI のページのパスの形（`/` で始まる）。
- Output / destination: 区切りごとに `placePages` を呼び、記録の `cursor` と `placedPageCount` を進める。終わったら `done`、`maxPages` を超えたら `failed`（`limit-exceeded`）。
- Idempotency & recovery: 区切りの反映は何度やっても同じ結果になる（要件 2.7）ので、区切りの途中で止まっても記録の `cursor` からやり直せばよい。

```typescript
export interface ReconcileRunner {
  start(input: { runId: string; scope: VaultReconcileScope; trigger: VaultReconcileTrigger; maxPages: number | null }): Promise<void>;
  resumeUnfinished(): Promise<void>;
}
```
- 区切り: まず `pages` を ID の昇順に（配下なら配下のパスのページを）`chunkSize` 件ずつ読み、反映する。次に配置先の一覧を ID の昇順に（配下ならファイルのパスが配下の範囲にあるものを）読み、`pages` に無いページだけを反映する（取り除くため）。
- 続きは、InstructionWatcher に vault-manager の中だけの作業として積む。

#### VaultFormatGate
```typescript
export type FormatState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'rebuild-required'; readonly contentFormatVersion: number | null };
export function readFormatState(): Promise<FormatState>;
export function recordManagerFormatVersion(): Promise<void>;
```
- `contentFormatVersion` が `VAULT_PLACEMENT_FORMAT_VERSION` と違えば `rebuild-required`。

### vault-manager の入口

#### InstructionProcessor / InstructionWatcher（変更）
- 失敗の方針: `place-pages` と `reconcile` と突合の区切りは `retry-until-success`。`reset-all` も同じ（今のまま）。古い指示の種類（`upsert` など）は知らない種類として諦める（今の扱い）。
- 形式の判定: `rebuild-required` のあいだ、`place-pages` と `reconcile` を何もせずに処理済みにする。`reconcile` のときは、突合の記録を `failed`（`lastError` は `rebuild-required`）として残し、待っている側（手動の再同期の履歴）が止まったままにならないようにする。`reset-all` は反映する。
- 再試行の状態: 再試行のたびに `vault_sync_state.applyRetry` を書き、成功したら `null` に戻す（要件 5.3）。
- 列: watcher の 1 本の列に、指示と vault-manager の中だけの作業（`{ kind: 'reconcile-chunk', runId }`）の 2 種類を積めるようにする。作業も同じ再試行の方針で処理する。

```typescript
type PipelineWork =
  | { readonly kind: 'instruction'; readonly instructionId: string }
  | { readonly kind: 'reconcile-chunk'; readonly runId: string };
export function enqueueWork(work: PipelineWork): void;
```

#### ComposeViewController / VaultViewComposer（変更）

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| POST | /internal/compose-view | `ComposeViewRequest`（`reader`） | `ComposeViewResponse` | 400（読む人の情報の形が違う）、503（作り直しが要る）、500 |

- `compose(reader)` は `readableNamespaces(reader)` で namespace を求めてから、今のアルゴリズムで合成する。

#### HealthController（変更）
- `GET /health` の応答に `formatState`（`ready` / `rebuild-required`）と `applyRetry`（再試行中なら `{ op, attempts, since, lastError }`）を足す。再試行中でも `status` は `ok`（プロセスは動いている）。

### apps/app

#### PageChangeNotifier

| Field | Detail |
|-------|--------|
| Intent | page service と import service のイベントを、知らせ（指示）に変える |
| Requirements | 3.1, 3.2, 3.3, 3.4, 3.5, 3.7, 9.3 |

**Contracts**: Event [x]

##### Event Contract
- Subscribed events と出す知らせ:

| Event | 出す知らせ |
|-------|-----------|
| `create`、`update`、`delete`、`deleteCompletely`、`revert`、`rename` | `place-pages`（そのページ） |
| `updateMany`（配下の改名、再開を含む） | `place-pages`（バッチのページ） |
| `syncDescendantsDelete` | `place-pages`（バッチのページ） |
| `descendantsGrantChanged` | `place-pages`（権限が変わったページ） |
| `grantRewrittenByGroupDeletion`（新規） | `place-pages`（書き換えたページ） |
| `descendantsWrittenInBulk`（新規。配下ごとの復元・複製） | `reconcile`（範囲は起点のページのパスの配下、起動元は system） |
| `pagesImported`（新規） | `reconcile`（範囲は全体、起動元は system） |

- Ordering / delivery guarantees: 順番を保証しない（必要ない）。ページ ID は 1,000 件ずつに分ける。イベントの処理は GROWI の操作を待たせない（書き込みを待たずに戻る。要件 3.7）。
- `syncDescendantsUpdate` は購読しない。配下の改名・削除・権限の変更のあとにも出るので、購読すると大きな改名を 2 回反映することになる。

#### InstructionWriter
```typescript
export function writeInstruction(instruction: VaultInstruction): Promise<boolean>; // false: gave up after one retry, logged
```
- 1 回だけやり直し、失敗したら警告をログに残して `false` を返す（要件 5.4。全件の突合で直る）。

#### PageService / ImportService のイベント（GROWI 本体）
- `grantRewrittenByGroupDeletion(pages: { _id }[])`: `handlePrivatePagesForGroupsToDelete` の「公開にする」「別グループへ移す」で、書き換えに使ったページの配列から出す。
- `pagesImported()`: `doImport` で `pages` を取り込んだあと（`normalizeAllPublicPages` のあと）に出す。admin のインポートと g2g の受け取りの両方がここを通る。
- `descendantsWrittenInBulk(rootPath: string)`: 配下のページごとのイベントを出さずに配下を書く 2 か所で出す。配下ごとの復元（`revertDeletedDescendants` のあと）と、配下ごとの複製（v5 と v4 の配下のコピーのあと）。v4 の複製は起点のページの ID を持たないので、パスを運ぶ。

#### BootstrapRunner（変更）

| Field | Detail |
|-------|--------|
| Intent | 作り直しを、reset-all と全体の突合で行い、突合の記録を待つ |
| Requirements | 7.1, 7.2, 7.3, 7.4, 9.5 |

**Contracts**: Batch [x] / State [x]
- `bootstrap()` は状態機械で `running` に移したら、`reset-all` と `reconcile`（範囲は全体、起動元は bootstrap）を書き、runId を `vault_sync_state.bootstrapRunId` に保存して `verifying` に移す。ページは読まない。
- `verifying` のあいだ、`vault_reconcile_runs` の runId の記録を待つ。`done` なら `done`、`failed` なら `failed`（再試行の方針は今のまま）。
- 再起動したとき `verifying` で runId があれば、読み直さずに待つだけを再開する（要件 7.4）。vault-manager の側も、終わっていない突合を記録から積み直す。
- 消えるもの: ページを読む再開位置（`bootstrapCursor`）、namespace ごとのため置き、最後の指示の処理を待つ確かめ。

#### FullReconcileScheduler（`drift-detector.ts` を置き換える）
- 設定 `app:vaultFullReconcileIntervalMs`（既定 86,400,000）ごとに、bootstrap が `done` で、走っている全体の突合が無ければ、`reconcile`（範囲は全体、起動元は schedule）を書く。
- `app:vaultDriftDetectionIntervalMs`、`app:vaultDriftMaxPagesPerTick`、`app:vaultDriftDetectionDisabled` と、`vault_sync_state` の drift の欄を消す。

#### ReconcileService / ReconcileHistoryStore（変更）
- 受け付け（起点の確認、bootstrap の状態、上限、同時数）は今のまま。起点は #12512 と同じく再同期できるページの判定で探す。
- 受け付けたら `reconcile`（範囲は配下か 1 ページ、起動元は user、`maxPages` は上限）を書き、`vault_reconcile_log` に `pending` を書く。orchestrator（apps/app でページを読んで書く処理）は消す。
- 同時数の制限は、突合の記録が `running` のあいだ枠を持つ形にする（今の in-memory の枠を、記録の状態の読み取りで解放する）。
- 履歴の状態と件数は、`vault_reconcile_runs` の記録から読む（`processedCount` は `placedPageCount`）。
- 一般の利用者への受け付け・断りの応答から `descendantCount` を外す（要件 8.6）。管理者の応答と履歴には残す。

#### VaultReadiness

| Field | Detail |
|-------|--------|
| Intent | clone を受け付けるかと、その理由を 1 か所で決める |
| Requirements | 7.2, 9.1, 9.4, 9.5 |

```typescript
export type VaultReadiness =
  | { readonly kind: 'ready' }
  | { readonly kind: 'bootstrap-not-done'; readonly state: string }
  | { readonly kind: 'rebuild-required' }
  | { readonly kind: 'version-mismatch'; readonly managerFormatVersion: number | null };

export function decideReadiness(input: {
  readonly bootstrapState: string | null;
  readonly contentFormatVersion: number | null;
  readonly managerFormatVersion: number | null;
}): VaultReadiness;
```
- `managerFormatVersion` が `VAULT_PLACEMENT_FORMAT_VERSION` と違えば `version-mismatch`、`contentFormatVersion` が違えば `rebuild-required`、bootstrap が `done` でなければ `bootstrap-not-done`、それ以外は `ready`。

#### VaultGateway / ReaderIdentity（変更）
- `assertGatewayReady` は `decideReadiness` で判定し、`ready` 以外は 503 と理由ごとの文言を返す。
- `computeAccessibleNamespaces` の代わりに、`reader-identity.ts` で所属グループの ID を引き、`composeView({ reader })` を呼ぶ。

#### VaultAdminRoutes / VaultAdminSettings（変更）

| Method | Endpoint | Response の追加・変更 |
|--------|----------|----------------------|
| GET | /_api/v3/vault/status | `readiness`（`VaultReadiness`）、`applyRetry` を足す |
| GET | /_api/v3/vault/resilience-status | `drift` を `fullReconcile`（最後の全体の突合の `VaultReconcileRunView` と次の予定時刻）に置き換える |

- 画面は、作り直しが要るとき・バージョンが合わないときに、理由と作り直しの操作を目立つ位置に出す（要件 9.2）。再試行中は再試行の状態を出す（要件 5.3）。drift の節を全件の突合の節に置き換える（要件 6.5）。文言は 5 言語で用意する。

## Data Models

### Domain Model
- 集約: ページの配置（1 ページの配置先の一覧の文書）。不変条件は「確定の側と書きかけの側の和が、そのページのファイルがありうる配置先をすべて含む」。
- 値: 配置先（namespace、ファイルのパス）、置いたファイル（配置先、リビジョンの ID、blob の ID）。
- 突合（1 回の突合の記録）。不変条件は「`cursor` より前の区間は、少なくとも 1 回反映した」。

### Logical Data Model

```mermaid
erDiagram
    PAGES ||--o| VAULT_PAGE_PLACEMENTS : placed_as
    VAULT_PAGE_PLACEMENTS ||--o{ PLACED_FILE : confirmed
    VAULT_RECONCILE_RUNS ||--o{ VAULT_INSTRUCTIONS : started_by
```

- `vault_page_placements._id` は `pages._id`（文字列）。ページが DB から消えても文書は残り、取り除きの対象として読まれる。配置先が無くなったら文書を消す。
- 同じ配置先を複数の文書が持てる（要件 4）。ファイルの中身はページ ID が最小の文書のもの。

### Physical Data Model

| Collection | Owner | Key / Index | Notes |
|------------|-------|-------------|-------|
| `vault_page_placements` | vault-manager | `_id`、`{ 'confirmed.namespace': 1, 'confirmed.filePath': 1 }`、`{ 'confirmed.filePath': 1 }` | reset-all で全削除 |
| `vault_reconcile_runs` | vault-manager | `_id`（runId）、`{ status: 1 }`、`{ startedAt: -1 }`、TTL（`completedAt`、30 日） | apps/app は読むだけ |
| `vault_instructions` | apps/app（状態の欄は vault-manager） | 今のまま | op と payload の形を変える |
| `vault_sync_state` | 共有（欄ごと） | singleton | vault-manager: `managerFormatVersion`、`contentFormatVersion`、`applyRetry`。apps/app: `bootstrapRunId` を足し、`bootstrapCursor`・`bootstrapStreamSnapshotMaxId`・`bootstrapCompleteness*`・drift の欄を消す |
| `page_operations` | GROWI 本体 | — | `changedPageIds` を消す（残った値は読まれないだけなので、消す migration は作らない） |

## Error Handling

### Error Strategy
- 一時的な障害（git、ディスク、DB）: vault-manager は成功するまで再試行し、再試行の状態を見せる（要件 5.1、5.3）。
- ページの側の理由（リビジョンが無い、権限が知らない種類）: 配置先なしとして反映する（要件 1.4、5.2）。
- 知らせの書き込みの失敗: 1 回だけやり直してログに残す。定期の全件の突合で直る（要件 5.4）。
- 形式の不一致: vault-manager は反映せず合成を断り、apps/app は clone を断って管理画面に理由を出す（要件 9）。
- 手動の再同期の範囲がページ数の上限を超えた: 受け付けで断る（今のまま）。vault-manager 側で超えたら突合を `failed`（`limit-exceeded`）にする。

### Monitoring
- vault-manager: 再試行は 1 回目と 20 回ごとにエラーのログ（今のまま）。`/health` に再試行と形式の状態。
- apps/app: 管理画面に作り直しの要否、バージョンの不一致、再試行、最後の全体の突合。

## Testing Strategy

### Unit Tests
- `resolvePlacement`: 権限の種類ごとの namespace、ゴミ箱・空・リビジョン無し・DB に無い・知らない権限で配置先なし、今の `derivePageNamespaces` と同じ結果（1.1–1.4、10.2）。
- `planPlacement`: 権限の変更・改名・削除・完全削除で取り除く配置先と置く配置先、書きかけの配置先を取り除きの対象に含める、同じ配置先の主張（持ち主の選び方、1 つ外れたとき、0 になったとき）、順番を入れ替えても同じ結果、変わらないページは書き換えに含めない（2.2、2.6–2.8、4.1–4.4、6.6）。
- `readableNamespaces`: 今の `computeAccessibleNamespaces` と同じ結果、形の違う ID を断る（10.1）。
- `decideReadiness`: 4 つの理由の優先順（7.2、9.1、9.4、9.5）。
- PageChangeNotifier: イベントごとに出す知らせの種類と範囲、1,000 件ずつの分割（3.1–3.5）。

### Integration Tests（vault-manager、本物の git と MongoDB）
- 権限を狭めたページ、完全削除したページ、改名したページ（配下を含む）について、反映のあとに読めてはいけない namespace にファイルが無く、配置先の一覧が木と一致する（2.1、2.2、2.5、3.6）。
- 知らせの順番を入れ替える・同じ知らせを 2 回出す・古い状態の知らせのあとに DB を変える、のどれでも、最後の DB の記録どおりになる（2.3、2.7）。
- 配置の反映の途中（git に書いたあと、確定の前）で止めてから再開しても、ファイルが残らない（2.8）。
- 全件の突合が、DB に無いページのファイルを取り除き、ほかの指示と交互に進み、再起動のあとに記録から続ける（6.2–6.4、7.4）。
- 形式のバージョンが古い Vault では反映せず合成を断り、reset-all と全体の突合で使えるようになる（9.1、9.5）。
- 大きな改名（1 万ページ）の反映の時間を測る（Decision P4 の計測。結果を research.md に残す）。

### Integration Tests（apps/app）
- page service の各操作（グループ削除の書き換え、インポート、配下ごとの復元・複製を含む）で、対応する知らせが書かれる（3.1–3.5）。
- bootstrap が reset-all と全体の突合を出し、突合の記録の `done` で `done` になる。`verifying` で再起動しても読み直さない（7.1、7.4）。
- 一般の利用者の再同期の応答に件数が無く、読めない起点は存在しない起点と同じ応答になる（8.6）。
- clone の受け付けが `decideReadiness` の理由ごとに 503 と文言を返す（7.2、9.1、9.4）。

### E2E（apps/app と本物の vault-manager）
- 権限を狭めたあと、狭める前に読めた利用者の clone にそのページが無い。
- 改名・完全削除・同じパスの重なりのあとに clone の中身が DB と一致する。
- 古い形式の Vault から、管理画面の作り直しで clone できるようになる。

## Security Considerations
- 読めてはいけない namespace にファイルが残らないことが、この spec の目的。判定を適用する時点の DB に集め、取り除く先を配置先の一覧で把握する。
- vault-manager は `pages` を読み取り専用で、使う欄だけ読む。
- ビューの合成は、外から namespace の文字列を受け取らなくなる。読む人の情報は ObjectId の形だけを受け付ける。
- 一般の利用者の再同期は、反映は権限によらないが、応答に読めないページの存在や数を含めない（要件 8.6）。

## Performance & Scalability
- 配置の反映は、リビジョンが変わらないページの本文を読まず、変わるディレクトリを 1 度だけ書く。
- 大きな改名と全件の突合の時間は、実装の最初に 1 万ページ・10 万ページで測る。目標の数値は要件で約束しない。
- 全件の突合の区切りの大きさ（既定 500 ページ）は設定にする（`VAULT_RECONCILE_CHUNK_SIZE`、vault-manager の環境変数）。

## Migration Strategy
- vault-manager と apps/app を、この spec を入れた同じリリースにそろえて上げる。上げたあと、Vault は作り直すまで止まる（要件 9）。
- 上げた直後: vault-manager は `managerFormatVersion` を書き、`contentFormatVersion` が無いので `rebuild-required`。apps/app は clone を断り、管理画面に作り直しを出す。残っていた古い指示（`upsert` など）は諦められる。
- 管理者が作り直す: reset-all（配置先の一覧も消え、`contentFormatVersion` が書かれる）→ 全体の突合 → bootstrap が `done`。
- spec の引き継ぎ: この spec は、growi-vault-manager（冒頭の境界、要件 2・3・14・15）、growi-vault-gateway（要件 4 のうち、イベントから指示を作る部分）、growi-vault-resilience（ずれ検出と bootstrap が出す指示）、growi-vault-reconcile（再同期が出す指示）の約束を引き継いで残る sub-spec になる（`.claude/rules/spec-lifecycle.md` の standing spec）。最後のタスクで、引き継いだ節を各 spec から外して参照と Out of Boundary を残し、両側に Revalidation Triggers を足し、umbrella の `sub_specs` と roadmap を更新する。要件の番号は付け足すだけで、振り直さない。
- 前提: bootstrap の状態の管理の不具合（GitHub issue #12494）のうち、この spec の後も残るもの（`running` のまま残る、`stop()` が止めない、ローリング更新で `verifying` のまま止まる、409 の ERROR ログ、事後条件の記述）を、この spec を出す前に直す。ページを読み進める再開位置、途中の指示の諦め、`verifying` での読み直し、`verifying` 中の編集をずれ検出が見ない件は、この spec の作りで無くなる。
