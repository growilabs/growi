# Design Document

## Overview

**Purpose**: GROWI Vault のページのファイルを、GROWI の DB にあるページのいまの記録と整合する配置先にだけ置く。権限の変更・削除・改名のあとに、読めてはいけない namespace にファイルが残ったり、読めるはずのファイルが消えたり古くなったりしないようにする。

**Users**: Vault を clone する利用者は、自分が読めるページだけを最新の内容で受け取る。GROWI の管理者は、取りこぼしが管理者の操作なしに直り、作り直しの要否と再試行の状態を管理画面で確かめられる。

**Impact**: 配置先の判定を apps/app から vault-manager に移す。apps/app の指示は「これらのページが変わった」「この範囲を突き合わせる」「作り直す」だけになり、vault-manager は指示を適用する時点で `pages` を読み、自分が持つ配置先の一覧と比べて配置を反映する。apps/app の推し量りの仕組み（rename gate、改名をまたいだパスの読み替え、namespace の和からの取り除き、まとめ書きのタイマー、フォルダの移動）と、Vault のためだけに GROWI 本体に足した欄とイベントを取り除く。

この文書の用語（配置先、DB の記録、DB の記録と整合する配置先、配置の反映、全件の突合）は requirements.md の Introduction に従う。vault-manager が持つ「どのページのファイルがどの配置先にあるか」の記録を、配置先の一覧と呼ぶ。

### Goals
- 配置の反映の結果を、最後に反映した時点の DB の記録だけで決める（要件 2）。
- 知らせが届かなかったページと Vault にだけ残ったファイルを、定期の全件の突合で直す（要件 6）。
- 作り直し、定期の全件の突合、手動の再同期、配下ごとの復元・複製を、1 つの突合（範囲は全体、配下、1 ページ）で扱う。
- apps/app の Vault のコードを大きく減らす（推し量りの仕組みを残さない）。
- この spec を入れたバージョンに上げたあと、作り直すまで Vault を止めることを作りで守る（要件 9）。

### Non-Goals
- vault-manager を複数動かすこと（growi-vault-ha）。配置先の一覧は、後でページ単位の排他の単位として使える形にする。
- 利用者ごとのビューの合成、clone の配信、PAT 認証のやり方の変更。
- ページのパスからファイルのパスを決める規則（`VaultPathMapper.map`）の変更。
- 作り直さずに既存の Vault を移すこと。
- bootstrap の状態の管理の不具合（`running` のまま残る、`stop()` が止めない、ローリング更新で待ちのまま止まる。GitHub issue #12494）。この spec の前に別に直す。

## Boundary Commitments

### This Spec Owns
- 配置先の規則: ページの DB の記録から、DB の記録と整合する配置先の集まりを求める規則（ページの権限から namespace を決める規則を含む）。vault-manager の中に置く。
- 読む人が読める namespace を決める規則（`{ userId, groupIds }` から namespace の集まりを求める）。vault-manager の中に置く。
- 配置先の一覧（`vault_page_placements`）と、その更新の順序。
- 配置の反映（ページの DB の記録と配置先の一覧の差を git に書く）。
- 突合（範囲は全体、配下、1 ページ）と、その進み具合の記録（`vault_reconcile_runs`）。作り直しは、中身を捨てたあとの全体の突合として扱う。
- 指示の形（`@growi/core` の `vault-instruction.ts`）、ビューの合成の受け渡しの形（`vault-compose-view.ts`）、配置先の一覧の形式のバージョン、突合の記録の形、配置の反映の 1 回の件数の上限。
- apps/app がページの変更を知らせる仕組みと、そのための page service のイベント（`pagesWrittenInBulk`）。
- bootstrap、定期の全件の突合、手動の再同期を、突合の上に載せ替えること。
- 作り直しが要る状態・バージョンの不一致・再試行の状態を、clone の受け付けと管理画面に反映すること。
- Vault のためだけに足した GROWI 本体の欄とイベント（`PageOperation.changedPageIds`、`renameFinished`、`descendantsGrantChanged`、`PageUpdateManyEventExtras`）の削除。

### Out of Boundary
- ビューの合成のアルゴリズム（パスと namespace の優先順でまとめる、木の正規化）。この spec は合成への入力（namespace の集まり）の求め方だけを変える。
- git smart HTTP の配信、PAT 認証、利用者の所属グループを引くこと（growi-vault-gateway）。PAT のスコープで読める namespace を絞ることは、いまは提供していない（growi-vault-gateway の要件 2.5、research.md の P23）。
- squash と gc の作り。
- bootstrap の状態機械の状態と遷移、再試行の間隔と回数、heartbeat。この spec は「状態機械が待つもの」を突合の記録に変えるだけ。
- 手動の再同期の上限の値（範囲のページ数、同時に動かせる数、履歴の保存期間）。
- 保存の条件として使われる `PageUpdateEventExtras` の変更前の権限（GROWI 本体の権限の衝突の防止）。
- インポートと g2g の転送の直後の反映。要件 3 の操作に含まれないので、定期の全件の突合で反映する。
- vault-manager の多重化と、そのための指示の取り合い・排他。

### Allowed Dependencies
- vault-manager は、GROWI の `pages` と `revisions` を、使う欄だけを宣言した読み取り専用のモデルで読んでよい。primary から読む。書き込みはしない。
- vault-manager は、`vault_instructions` に処理済み・諦めた・再試行の欄だけを書く（新しい指示を書かない）。
- apps/app は、vault-manager が書く `vault_reconcile_runs` と `vault_sync_state` の vault-manager の欄を読んでよい。書かない。
- 両者の共有の型と定数は `@growi/core/dist/interfaces/vault` だけに置く。規則（関数）は置かない。
- apps/app の growi-vault は、page service のイベントを購読する。page service は growi-vault を import しない。
- vault-manager の木の読み書きは `vault-repo-storage.ts`（#12510 の `git cat-file` 読み取りと isomorphic-git の書き込み）を通す。

### Revalidation Triggers
- `vault-instruction.ts` の指示の種類や payload の形を変えたとき（vault-manager と apps/app を同じリリースで上げる必要がある）。
- 配置先の一覧の形を変えたとき（形式のバージョンを上げ、作り直しを求める）。
- 配置先の規則（権限から namespace、パスからファイルのパス、ゴミ箱・空・リビジョン無しの扱い）を変えたとき。
- 読む人が読める namespace の規則を変えたとき（growi-vault-gateway の clone の受け付けと合わせて確かめる）。
- GROWI 本体の `pages` の欄（`path`、`grant`、`grantedUsers`、`grantedGroups`、`revision`、`isEmpty`）の名前や意味を変えたとき（Prisma への移行を含む）。
- page service がページを書き換えるのに、ページのイベントも `pagesWrittenInBulk` も出さない経路を足したとき（知らせの漏れになる）。
- growi-vault-ha が指示の取り合いを入れるとき（配置の反映をページ単位で排他する必要がある）。

ほかの spec と共有するもの（相手の spec の Revalidation Triggers も、この spec を指している）:
- growi-vault-manager: 指示を 1 列で処理する順番（起動時とつなぎ直しのあとの drain、列の最後への積み直し）、`NamespaceStateNotRecordedError` と namespace ごとの排他、作り直しで Vault を消す手順（`wipeVault`）、`vault-repo-storage.ts` の木の読み書き、ビューの合成のアルゴリズム、squash と gc（配置先の一覧の `blobOid` が指す blob も `--prune=2.weeks.ago` で消えうる）、`VaultPathMapper.map`（配置先の規則が使う。変えるときは形式のバージョンを上げて作り直しを求める）を変えたとき。
- growi-vault-gateway: 読む人の情報（`VaultReader`）の作り方（PAT から利用者を決める、内部と外部のグループの ID を引く）を変えたとき。PAT のスコープで読める namespace を絞るとき（growi-vault-gateway の要件 2.5。スコープを `VaultReader` に載せ、ReaderNamespaces で絞る形になる）。clone の受け付けの判定（`decideReadiness`）や、vault-manager の 409 を 503 で返す扱いを変えたとき。
- growi-vault-resilience: bootstrap の状態機械の状態の名前と遷移を変えたとき（BootstrapRunner は `verifying` のあいだ突合の記録を待ち、`decideReadiness` と FullReconcileScheduler は状態の名前を読む）。bootstrap の再試行の方針を変えたとき（再試行のたびに `rebuild` を出し直し、`rebuild` はそれより前の未処理の指示を処理済みにする）。
- growi-vault-reconcile: 手動の再同期の受け付けの順番、ページ数の上限（`maxPages` として指示に載る）、同時数の上限を変えたとき。同時数は、受け付けの記録の runId について、突合の記録の状態と処理待ちの `reconcile` の指示を読んで数える（research.md の P15）。起点のページの確かめ方（P14）や、一般の利用者に返す情報（要件 8.6）を変えたとき。

## Architecture

### Existing Architecture Analysis
- apps/app の `VaultDispatcher` は、page service のイベントを受けて、DB と改名の記録から namespace とパスを推し量り、`upsert` / `bulk-upsert` / `remove` / `rename-prefix` を書く。rename gate が改名中のページを保留し、ずれ検出・再同期・bootstrap も rename gate を通して `bulk-upsert` を書く。
- vault-manager は指示を全体で 1 列に 1 件ずつ処理し、パスだけで木を書き換える。ページとファイルの対応を持たない。ref を進めるときに比べて入れ替える仕組みが無いので、正しさは 1 列の処理と namespace ごとの排他に頼る。
- ビューの合成は、apps/app が渡す namespace の名前の一覧で、namespace の木を優先順にまとめる。
- 保つもの: 1 列の処理と起動時の drain、namespace ごとの排他、`NamespaceStateNotRecordedError` の扱い、作り直しの消す手順、squash と gc、ビューの合成のアルゴリズム、`VaultPathMapper.map`、bootstrap の状態機械。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph GROWI_App
        PageService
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
- 境界: 配置先の判定と git への書き込みは vault-manager だけが持つ。apps/app は知らせを出すこと、突合と作り直しを求めること、結果を読むことだけを持つ。
- 保つパターン: 指示の outbox（`vault_instructions`）、1 列の処理、使う欄だけの読み取り専用のモデル（`revisions` の前例）、管理画面のポーリング。
- 新しい部品の理由: 配置先の一覧（取り除く先の唯一のよりどころ）、Page placer（配置の反映）、Reconcile runner（取り除きを含む修復）、Placement rule（vault-manager の中だけの規則）。
- Steering compliance: `@growi/core` には共有の型と定数だけを置く（project-structure.md）。モジュールの公開面は barrel だけ（module-design.md）。

**Dependency direction**: `@growi/core` の型 → 各側のモデル → 規則（純粋な関数） → サービス（Placer、Reconciler、Notifier など） → 入口（watcher、controller、route、イベントの購読）。左へだけ import する。apps/app と vault-manager は互いを import せず、DB の集まりと HTTP（ビューの合成、`/health`）だけでつながる。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend / Services | vault-manager（Ts.ED 8.5、Node 24） | 配置の反映、突合、ビューの合成 | 新しい依存は無い |
| Backend / Services | apps/app（Express） | 知らせ、突合と作り直しの要求、clone の受け付け、管理画面の API | 新しい依存は無い |
| Data / Storage | MongoDB（mongoose 6、レプリカセット） | 配置先の一覧、突合の記録、同期の状態 | 新しい集まり 2 つ |
| Data / Storage | git bare repository（isomorphic-git 1.38.8 で書く、`git cat-file --batch` で読む） | namespace ごとの木 | #12510 の部品を使う |
| Messaging / Events | `vault_instructions` の change stream と起動時の drain | apps/app → vault-manager の指示 | 指示の種類を入れ替える |

## File Structure Plan

### Directory Structure

```
packages/core/src/interfaces/vault/
├── vault-instruction.ts       # 指示の判別できる union（place-pages / reconcile / rebuild）、指示の種類の一覧、1 回の件数の上限
├── vault-compose-view.ts      # ビューの合成の受け渡し（読む人の情報と、期待する形式のバージョン）
├── vault-reconcile-run.ts     # 新規: 突合の範囲・状態・失敗の理由・記録の形（apps/app が読む）
├── vault-format.ts            # 新規: 配置先の一覧の形式のバージョンの定数
└── index.ts                   # barrel（上の 4 つを公開）

apps/growi-vault-manager/src/
├── models/
│   ├── page.ts                     # 新規: pages を読む読み取り専用のモデル（使う欄だけ、primary）
│   ├── vault-page-placement.ts     # 新規: 配置先の一覧
│   ├── vault-reconcile-run.ts      # 新規: 突合の記録（進み具合、件数、状態）
│   ├── vault-instruction.ts        # 変更: 指示の種類と payload のスキーマ
│   └── vault-sync-state.ts         # 変更: vault-manager の欄（中身の形式のバージョン、再試行の状態）
├── services/
│   ├── placement/
│   │   ├── index.ts                # barrel（placePages、placeLoadedPages、resolvePlacement、readableNamespaces）
│   │   ├── types.ts                # 配置先、配置先の一覧の文書、ファイルの書き換えの型（規則・計画・木の書き込みで共有）
│   │   ├── placement-rule.ts       # 新規（apps/app の vault-namespace-mapper から移す）: ページの DB の記録 → 整合する配置先
│   │   ├── reader-namespaces.ts    # 新規（同上から移す）: 読む人の情報 → 読める namespace
│   │   ├── placement-plan.ts       # 新規: 配置先の一覧と整合する配置先の差 → namespace ごとの書き換え（純粋な関数）
│   │   └── page-placer.ts          # 新規: ページの配置を反映する
│   ├── reconcile/
│   │   ├── index.ts                # barrel（runReconcileStep、runRebuildStep）
│   │   └── reconcile-runner.ts     # 新規: 突合と作り直しを 1 区切りずつ進める
│   ├── vault-namespace-builder.ts  # 変更: 木と commit の部品と作り直しの消す手順だけを残す。旧 op を消す。取り除きの書き換えに広げる
│   ├── vault-path-mapper.ts        # 変更: mapPrefix を消す（フォルダの移動が無くなる）。#12514 のフォルダ名の書き換えは残す
│   ├── vault-format-gate.ts        # 新規: 中身の形式のバージョンの判定（プロセスの中に持ち、作り直しで更新する）
│   ├── instruction-failure-policy.ts  # 変更: 新しい指示の種類の方針
│   ├── vault-instruction-processor.ts # 変更: 指示を Placer / Reconciler に振り分け、形式の判定と再試行の状態を書く
│   ├── vault-instruction-watcher.ts   # 変更: 突合と作り直しの指示を、終わるまで列の最後に積み直す
│   └── vault-view-composer.ts      # 変更: 読む人の情報から namespace を求める
└── controllers/
    ├── compose-view-controller.ts  # 変更: 読む人の情報と期待する形式のバージョンを受け取り検証する
    └── health-controller.ts        # 変更: 形式のバージョン、中身の形式の状態、再試行の状態を返す

apps/app/src/features/growi-vault/server/
├── services/
│   ├── vault-page-notifier.ts      # 新規: page service のイベント → 知らせ（place-pages / reconcile）
│   ├── vault-instruction-writer.ts # 新規（vault-dispatcher の writeWithRetry / writeInstruction とテストを移す）
│   ├── vault-readiness.ts          # 新規: bootstrap と中身の形式から clone の可否と理由を決める（純粋な関数）
│   ├── reader-identity.ts          # 新規（vault-namespace-mapper の resolveGroupIds を移す）: 利用者の所属グループの ID
│   ├── vault-bootstrapper.ts       # 変更: namespace の対応づけを受け取らない facade にする
│   ├── resilience/
│   │   ├── bootstrap-runner.ts     # 変更: ページを読まず、rebuild を出して突合の記録を待つ
│   │   └── full-reconcile-scheduler.ts # 新規（drift-detector.ts を置き換える）: 間隔ごとに全体の reconcile を出す
│   └── reconcile/
│       ├── reconcile-service.ts    # 変更: 受け付けたら reconcile を出す。同時数は DB の記録で数える。一般の利用者には件数を返さない
│       ├── reconcile-target.ts     # 新規（reconcile-acl-evaluator.ts を置き換える）: 再同期できる起点のページを 1 件探す
│       └── reconcile-history-store.ts # 変更: 状態と件数を突合の記録から読む
├── models/
│   ├── vault-instruction.ts        # 変更: 指示の種類と payload のスキーマ
│   ├── vault-reconcile-run.ts      # 新規: vault-manager が書く突合の記録を読むだけのモデル
│   ├── vault-reconcile-log.ts      # 変更: 受け付けの記録（誰が、どこを、断った理由、runId）だけを持つ
│   └── vault-sync-state.ts         # 変更: bootstrap の突合の ID を足し、再開位置・completeness・drift の欄を消す
├── routes/
│   ├── vault-gateway.ts            # 変更: vault-readiness で判定し、読む人の情報で合成を求める
│   ├── vault-admin.ts              # 変更: 作り直しの要否、バージョンの不一致、再試行の状態、全件の突合の状態を返す
│   └── vault-page.ts               # 変更: 一般の利用者への応答から件数を外す
└── index.ts                        # 変更: notifier と scheduler の配線に置き換える

apps/app/src/features/growi-vault/client/
├── admin/VaultAdminSettings.tsx    # 変更: 作り直しの要否・バージョンの不一致・再試行・全件の突合の表示。drift の節を置き換える
└── components/ReconcileTriggerModal.tsx # 変更: 受け付けの応答の件数を使わない
```

### Modified Files（テストの準備）
- `apps/app/test/setup/vault-e2e/index.ts` — E2E の準備処理を、知らせと vault-manager の新しい作りで組み立て直す。
- `apps/growi-vault-manager/src/__tests__/setup/instruction-integ-helpers.ts` — 結合テストの補助を新しい指示に合わせる。

### Modified Files（GROWI 本体）
- `apps/app/src/server/events/page.ts` — `pagesWrittenInBulk` を足す。`PageUpdateManyEventExtras`、`PageRenameFinishedEvent`、`descendantsGrantChanged` の型を消す。`PageUpdateEventExtras` と `capturePreviousGrantState` は残す。
- `apps/app/src/server/service/page/index.ts` — `updateChildPagesGrant` は `descendantsGrantChanged` の代わりに `pagesWrittenInBulk({ pageIds })` を出す。`handlePrivatePagesForGroupsToDelete` の「公開にする」「別グループへ移す」のあとに `pagesWrittenInBulk({ pageIds })` を出す。`revertDeletedDescendants` のあとに `pagesWrittenInBulk({ subtreePath })` を出す。`renameFinished` の発行、`PageUpdateManyEventExtras` の受け渡し、`changedPageIds` の読み取りを消す。
- `apps/app/src/server/service/page/duplicate/run-duplicate-sub-operation.ts`、`run-descendant-duplication-v4.ts` — 配下をコピーしたあとに `pagesWrittenInBulk({ subtreePath })` を出す。
- `apps/app/src/server/models/page-operation.ts` — `changedPageIds` を消す。
- `apps/app/src/server/service/page-operation.ts` — Vault のためだけの起動時の期限の書き換えを消す（Vault の design を根拠にした部分だけ）。
- `apps/app/src/server/service/config-manager/config-definition.ts` — `app:vaultFullReconcileIntervalMs` を足し、drift の 3 つの設定を消す。
- `apps/app/public/static/locales/*/translation.json`（5 言語） — 作り直しの要否、バージョンの不一致、再試行、全件の突合の表示の文言。

### 移行のあいだの進め方
- 新しい指示の種類、ビューの合成の新しい受け渡し、page service の新しいイベントは、古いものと並べて足す。両側が新しいものだけを使うようになったら、古いもの（古い指示の種類と payload の型、namespace の一覧の受け渡し、`descendantsGrantChanged` など）をまとめて消す。各段階で両方のアプリのビルドとテストが通るようにするため。

### Removed Files
- apps/app: `services/rename-gate.ts`、`services/vault-dispatcher.ts`、`services/vault-descendants-rename-handler.ts`、`services/vault-rename-finished-handler.ts`、`services/vault-page-update-handler.ts`、`services/vault-delete-completely-and-revert-handler.ts`、`services/admitted-namespace-buffers.ts`、`services/vault-namespace-mapper.ts`、`services/reconcile/reconcile-orchestrator.ts`、`services/reconcile/reconcile-acl-evaluator.ts`、`services/reconcile/reconcile-concurrency-controller.ts`、`services/resilience/drift-detector.ts`、`services/resolve-revision-id.ts`（古い作りだけが使う場合）、および各々のテスト（移すものを除く）。古い作りを確かめていた結合テスト（`growi-vault/__tests__/` の改名と権限の変更の競合、止まった改名、改名の再開、古い clone の E2E）は、新しい作りで同じ利用者の観点を確かめるテストに置き換える。
- vault-manager: `vault-namespace-builder.ts` の `applyUpsert`・`applyRemove`・`applyBulkUpsert`・`applyRenamePrefix` とフォルダの移動の部品（`mergeTrees` など）、`vault-blob-hasher.ts`、および各々のテスト。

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
    P->>DB: read pages from primary, placement records and changed revision bodies
    P->>G: write blobs for changed bodies
    P->>P: resolve placement and plan per namespace
    P->>DB: widen records to old and new targets
    P->>G: one commit per touched namespace
    P->>DB: narrow records to new targets
    W->>I: mark processed
```

- 知らせはページ ID だけを運ぶ。Placer は知らせを適用する時点で `pages` を読むので、知らせの順番や重複は結果を変えない。
- 本文の読み取りと blob の書き込みは計画の前に済ませる（blob の ID は中身で決まるので、先に書いても害は無い）。本文が見つからないページは、計画の入力で配置先なしにする。
- Placer は、反映で触れる namespace（一覧の配置先と整合する配置先の和）の排他を取ってから書く。

### 突合と作り直し

```mermaid
sequenceDiagram
    participant A as App requester
    participant I as vault instructions
    participant W as Watcher
    participant R as Reconciler
    participant Runs as reconcile runs
    participant P as Placer
    A->>I: reconcile or rebuild with runId
    I-->>W: change stream insert
    loop until the run is done
        W->>R: run one step of the instruction
        R->>Runs: create run on first step, wipe first when rebuild
        R->>R: read next chunk of ids from pages and placements in scope
        R->>P: place loaded pages
        R->>Runs: advance cursor and counts
        R->>W: requeue the same instruction at the tail unless done
    end
    R->>Runs: mark done or failed
    W->>I: mark processed
    A->>Runs: poll status
```

- 突合と作り直しの指示は、終わるまで処理済みにしない。1 回の処理で 1 区切りだけ進め、同じ指示を列の最後に積み直す。ほかの指示と交互に進み、再起動したら起動時の drain が未処理の指示として拾い、記録の位置から続ける。vault-manager が新しい指示を書くことはない。
- 区切りは ID 1 つの位置で進む。`pages` と配置先の一覧の両方から「位置より大きい ID」を区切りの件数ずつ読み、合わせて小さいほうから区切りの件数を反映して位置を進める（両方とも鍵がページ ID）。DB に無いページは配置先の一覧の側だけに現れ、配置先なしとして反映される（取り除かれる）。
- 範囲が配下なら、`pages` はパスが起点か起点の配下のもの、配置先の一覧は最後に置いたときのページのパスが起点か起点の配下のものを読む。範囲が 1 ページなら、そのパスのページと、そのパスで置いた一覧の文書を読む。
- 作り直しは、最初の 1 区切りの前に、namespace と配置先の一覧とビューを消し（今の `reset-all` の手順）、中身の形式のバージョンを書いてから、全体の突合として進む。作り直しの開始より後に変わったページも、突合がそのページを読む時点の記録で反映される（要件 7.3）。

### 作り直しが要る状態（形式のバージョン）

```mermaid
stateDiagram-v2
    [*] --> RebuildRequired: stored content format differs
    RebuildRequired --> Rebuilding: rebuild wipe step done
    Rebuilding --> Ready: rebuild run done
    Ready --> RebuildRequired: format version raised
```

- `RebuildRequired` のあいだ、vault-manager は `place-pages` を何もせずに処理済みにし、`reconcile` を突合の記録 `failed`（理由 `rebuild-required`）として処理済みにし、ビューの合成を断る。apps/app は clone を断り、管理画面に作り直しの操作を出す。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | DB の記録だけから配置先を決める | PlacementRule | `resolvePlacement` | 配置の反映 |
| 1.2 | namespace とファイルのパスの規則を変えない | PlacementRule, VaultPathMapper | `resolvePlacement` | — |
| 1.3 | DB に無い・ゴミ箱・空・リビジョン無しは配置先なし | PlacementRule, PagePlacer | `resolvePlacement` | 配置の反映 |
| 1.4 | 知らない権限は配置先なし | PlacementRule | `resolvePlacement` | — |
| 1.5 | 中身はいまのリビジョンの本文 | PagePlacer | `placeLoadedPages` | 配置の反映 |
| 2.1 | 反映の時点の確定した最新の記録で配置を反映 | PagePlacer, PageReadModel | `placePages` | 配置の反映 |
| 2.2 | 整合する配置先にだけ置き、ほかから取り除く | PlacementPlan, NamespaceTreeWriter | `planPlacement`, `applyNamespaceChanges` | 配置の反映 |
| 2.3 | 結果を最後に反映した時点の記録だけで決める | PagePlacer, InstructionWatcher | `placePages` | 配置の反映 |
| 2.4 | 知らせのパスや権限を判定に使わない | 指示の形, PagePlacer | `VaultInstruction` | 配置の反映 |
| 2.5 | 完全削除は削除前のすべての配置先から取り除く | PagePlacer, PlacementStore | `placePages` | 配置の反映 |
| 2.6 | 配置先を把握し、すべてを取り除きの対象にする | PlacementStore, PlacementPlan | `PlacementRecord` | 配置の反映 |
| 2.7 | 何度反映しても同じ結果 | PlacementPlan, PagePlacer | `planPlacement` | — |
| 2.8 | 途中で止まっても配置先を把握している | PlacementStore, PagePlacer | `widen`, `narrow` | 配置の反映 |
| 3.1 | 1 ページの操作を知らせる | PageChangeNotifier | イベントの購読 | 配置の反映 |
| 3.2 | 配下の複製・改名・削除・復元を知らせる | PageChangeNotifier, PageService の `pagesWrittenInBulk` | `updateMany`, `syncDescendantsDelete`, `pagesWrittenInBulk` | 配置の反映, 突合 |
| 3.3 | 配下の権限の一括変更を知らせる | PageChangeNotifier, PageService の `pagesWrittenInBulk` | `pagesWrittenInBulk` | 配置の反映 |
| 3.4 | グループ削除の書き換えを知らせる | PageChangeNotifier, PageService の `pagesWrittenInBulk` | `pagesWrittenInBulk` | 配置の反映 |
| 3.5 | 中断した改名の再開を知らせる | PageChangeNotifier | `updateMany` | 配置の反映 |
| 3.6 | DB で動かなかったページは動かさない | PagePlacer | `placePages` | 配置の反映 |
| 3.7 | GROWI の操作を遅らせない | PageChangeNotifier, InstructionWriter | `writeInstruction` | — |
| 4.1 | 同じ配置先に 1 ファイル、決まった規則の中身 | PlacementPlan, PlacementStore | `planPlacement` | — |
| 4.2 | 1 ページが外れても残りがあれば残す | PlacementPlan | `planPlacement` | — |
| 4.3 | 主張するページが無くなったら取り除く | PlacementPlan | `planPlacement` | — |
| 4.4 | 順番によらず同じ中身 | PlacementPlan | `pickOwner` | — |
| 5.1 | 一時的な障害は成功するまで再試行 | InstructionFailurePolicy, InstructionProcessor | 失敗の方針 | — |
| 5.2 | ページの側の理由は配置先なし | PagePlacer | `placeLoadedPages` | 配置の反映 |
| 5.3 | 再試行の状態を管理画面と状態の確認の口で見せる（失敗の内容は管理画面だけ） | InstructionProcessor, HealthController, VaultAdminRoutes | `ApplyRetryState` | — |
| 5.4 | 知らせの書き込みの失敗はログに残し突合で直す | InstructionWriter, FullReconcileScheduler | `writeInstruction` | 突合 |
| 6.1 | 定期の全件の突合、間隔は設定 | FullReconcileScheduler | 設定 `app:vaultFullReconcileIntervalMs` | 突合 |
| 6.2 | ページと配置先の一覧の両方を対象にする | ReconcileRunner | `runReconcileStep` | 突合 |
| 6.3 | DB に無いページのファイルを取り除く | ReconcileRunner, PagePlacer | `runReconcileStep` | 突合 |
| 6.4 | 突合のあいだも clone と反映を止めない | ReconcileRunner, InstructionWatcher | 列への積み直し | 突合 |
| 6.5 | 最後の突合の時刻・件数・失敗を見せる | ReconcileRunStore, VaultAdminRoutes, VaultAdminSettings | `VaultReconcileRunView` | — |
| 6.6 | 食い違いの無いページの namespace を変えない | PlacementPlan, PagePlacer | `planPlacement` | 突合 |
| 7.1 | 作り直しは中身と把握を捨てて全件の突合 | BootstrapRunner, ReconcileRunner, NamespaceTreeWriter | `rebuild`, `runRebuildStep` | 突合と作り直し |
| 7.2 | 作り直しのあいだ clone を断る | VaultReadiness, VaultGateway | `decideReadiness` | 突合と作り直し |
| 7.3 | 作り直しの開始後の変更も反映されている | PagePlacer, ReconcileRunner | `placePages` | 突合と作り直し |
| 7.4 | 再起動しても置かれていないページを残さない | ReconcileRunStore, InstructionWatcher（drain）, BootstrapRunner | `runRebuildStep` | 突合と作り直し |
| 8.1 | 範囲のページと範囲に配置先があるページの両方 | ReconcileService, ReconcileRunner | `reconcile`（配下、1 ページ） | 突合 |
| 8.2 | 一般の利用者でも読めるかによらず反映 | ReconcileRunner | `runReconcileStep` | 突合 |
| 8.3 | 読める namespace を広げない | PlacementRule, ReaderNamespaces | `resolvePlacement` | — |
| 8.4 | 起動の経路・上限・同時数・履歴は変えない | ReconcileService, ReconcileHistoryStore | `submit` | — |
| 8.5 | 範囲の中の DB に無いページのファイルを取り除く | ReconcileRunner | `runReconcileStep` | 突合 |
| 8.6 | 一般の利用者に読めないページの存在や数を返さない | ReconcileService, ReconcileTarget, VaultPageRoutes | `submit` の応答 | — |
| 9.1 | 作り直すまで反映せず clone を断る | VaultFormatGate, InstructionProcessor, VaultReadiness | `readFormatState` | 形式の状態 |
| 9.2 | 作り直しの要否と操作を管理画面に出す | VaultAdminRoutes, VaultAdminSettings | `/vault/status` | 形式の状態 |
| 9.3 | wiki の利用を妨げない | PageChangeNotifier, VaultFormatGate | — | — |
| 9.4 | バージョンの不一致で止め、管理画面に出す | ComposeViewController, HealthController, VaultAdminRoutes | `VAULT_CLIENT_FORMAT_HEADER`, `/health` | 形式の状態 |
| 9.5 | 作り直しが終わったら反映と clone を始める | BootstrapRunner, VaultReadiness | `decideReadiness` | 形式の状態 |
| 9.6 | 前の GROWI との組み合わせを断り、理由を返す | ClientFormatGuard, VaultManagerClient, InstructionProcessor | `VAULT_CLIENT_FORMAT_HEADER` | — |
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
| PagePlacer | vault-manager サービス | ページの配置を反映する | 1.3, 1.5, 2.1–2.8, 3.6, 5.2, 7.3 | PlacementRule, PlacementPlan, PlacementStore, NamespaceTreeWriter (P0) | Service |
| NamespaceTreeWriter | vault-manager サービス | namespace ごとに書く・取り除くを 1 commit で書く。作り直しの消す手順 | 2.2, 7.1 | vault-repo-storage (P0) | Service |
| ReconcileRunStore | vault-manager モデル | 突合の記録 | 6.5, 7.4 | MongoDB (P0) | State |
| ReconcileRunner | vault-manager サービス | 突合と作り直しを 1 区切りずつ進める | 6.2–6.4, 7.1, 7.3, 7.4, 8.1, 8.2, 8.5 | PagePlacer, ReconcileRunStore (P0) | Batch |
| VaultFormatGate | vault-manager サービス | 作り直しが要るかの判定 | 9.1 | vault_sync_state (P0) | Service |
| InstructionProcessor / Watcher | vault-manager 入口 | 指示を振り分け、突合を積み直し、再試行の状態を書く | 2.3, 5.1, 5.3, 6.4, 7.4, 9.1 | PagePlacer, ReconcileRunner, VaultFormatGate (P0) | Batch, State |
| VaultViewComposer / ComposeViewController | vault-manager 入口 | 読む人の情報で合成し、形式が合わないあいだは断る | 9.1, 9.4, 10.1 | ReaderNamespaces (P0) | API |
| HealthController | vault-manager 入口 | 形式のバージョンと再試行の状態を返す | 5.3, 9.4 | VaultFormatGate, 再試行の状態（プロセスの中）(P1) | API |
| ClientFormatGuard | vault-manager 入口 | 前の GROWI からの内部の要求を、理由を付けて断る | 9.6 | — | API |
| PageChangeNotifier | apps/app サービス | イベント → 知らせ | 3.1–3.5, 3.7, 9.3 | InstructionWriter (P0) | Event |
| InstructionWriter | apps/app サービス | 指示を書く（1 回だけやり直す） | 5.4, 3.7 | vault_instructions (P0) | Service |
| PageService の `pagesWrittenInBulk` | GROWI 本体 | ページごとのイベントを出さずに書いた経路を知らせの元にする | 3.2–3.4 | — | Event |
| BootstrapRunner | apps/app サービス | rebuild を出し、突合の記録を待つ | 7.1–7.4, 9.5 | InstructionWriter, vault_reconcile_runs (P0) | Batch, State |
| FullReconcileScheduler | apps/app サービス | 間隔ごとに全体の突合を出す | 6.1, 5.4 | InstructionWriter (P0) | Batch |
| ReconcileService / ReconcileTarget / HistoryStore | apps/app サービス | 手動の再同期の受け付けと履歴 | 8.1, 8.4, 8.6 | InstructionWriter, vault_reconcile_runs (P0) | Service, API |
| VaultReadiness | apps/app サービス | clone の可否と理由 | 7.2, 9.1, 9.5 | vault_sync_state (P0) | Service |
| VaultGateway / ReaderIdentity | apps/app 入口 | 判定してから読む人の情報で合成を求める | 7.2, 9.4, 10.1 | VaultReadiness, VaultManagerClient (P0) | API |
| VaultAdminRoutes / VaultAdminSettings | apps/app 入口・画面 | 作り直し・不一致・再試行・全件の突合の表示 | 5.3, 6.5, 9.2, 9.4 | vault_sync_state, vault_reconcile_runs, `/health` (P1) | API |

### @growi/core の型

#### Vault instruction contract

| Field | Detail |
|-------|--------|
| Intent | apps/app と vault-manager の受け渡しの形を 1 か所で決める |
| Requirements | 2.4, 9.4 |

**Responsibilities & Constraints**
- 指示は判別できる union にし、指示の種類ごとに必要な項目だけを持たせる。
- 指示はパス・権限・リビジョンを運ばない（要件 2.4）。起動した人も運ばない（要件 8.2。反映は起動した人によらない）。
- 規則（関数）は置かない。

**Contracts**: Event [x] / State [x]

```typescript
export const VAULT_INSTRUCTION_OPS = ['place-pages', 'reconcile', 'rebuild'] as const;
export type VaultInstructionOp = (typeof VAULT_INSTRUCTION_OPS)[number];

/** Upper bound of page ids per place-pages instruction, per placement, and per reconcile step. */
export const VAULT_PLACEMENT_BATCH_SIZE = 500;

export type VaultReconcileScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'subtree'; readonly pagePath: string }
  | { readonly kind: 'page'; readonly pagePath: string };

export type VaultInstruction =
  | { readonly op: 'place-pages'; readonly payload: { readonly pageIds: readonly string[] } }
  | {
      readonly op: 'reconcile';
      readonly payload: {
        readonly runId: string;
        readonly scope: VaultReconcileScope;
        /** Fail the run when more pages than this are found; null for system runs. */
        readonly maxPages: number | null;
      };
    }
  | { readonly op: 'rebuild'; readonly payload: { readonly runId: string } };

/** vault-reconcile-run.ts */
export type VaultReconcileRunFailure =
  | { readonly kind: 'limit-exceeded' }
  | { readonly kind: 'rebuild-required' }
  | { readonly kind: 'error'; readonly message: string };

export type VaultReconcileRunState =
  | { readonly status: 'running' }
  | { readonly status: 'done'; readonly completedAt: Date }
  | { readonly status: 'failed'; readonly completedAt: Date; readonly failure: VaultReconcileRunFailure };

export type VaultReconcileRunView = VaultReconcileRunState & {
  readonly runId: string;
  readonly scope: VaultReconcileScope;
  readonly isRebuild: boolean;
  readonly placedPageCount: number;
  readonly startedAt: Date;
};

/** vault-format.ts */
export const VAULT_PLACEMENT_FORMAT_VERSION = 1;

/** vault-compose-view.ts */
export interface VaultReader {
  readonly userId: string;
  readonly groupIds: readonly string[];
}
export interface ComposeViewRequest {
  readonly reader: VaultReader;
}
export interface ComposeViewResponse { readonly viewRef: string; readonly commitOid: string }
```

- Ordering / delivery: 少なくとも 1 回届く。同じ指示が 2 回適用されても結果は同じ（要件 2.7）。
- `maxPages` は手動の再同期の範囲の上限で、vault-manager 側でも上限を超えたら突合を `failed`（`limit-exceeded`）にする（受け付けで読んだ `descendantCount` が古いときの守り）。

**Implementation Notes**
- Integration: 両側の mongoose スキーマの指示の種類の enum は `VAULT_INSTRUCTION_OPS` から作る。`@growi/core` は changeset で minor を上げる（使うのはこの monorepo の apps/app と vault-manager だけ）。
- Risks: 古い vault-manager は新しい指示の種類を知らないので諦める。clone は形式のバージョンの判定で断るので、中身が配られることはない。

### vault-manager の規則

#### PlacementRule

| Field | Detail |
|-------|--------|
| Intent | ページの DB の記録から、DB の記録と整合する配置先の集まりを求める |
| Requirements | 1.1, 1.2, 1.3, 1.4, 8.3, 10.2 |

**Responsibilities & Constraints**
- 入力はページの DB の記録だけ（DB に無いページは `null`）。出力は配置先の集まりとリビジョンの ID、または配置先なし。
- 権限から namespace を決める規則は、apps/app の `vault-namespace-mapper.ts` の `derivePageNamespaces` の本体を、テスト（`vault-namespace-mapper.spec.ts` の該当部分）ごと移す。書き直さない（同じ結果であることを、移したテストで確かめる）。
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
- Postconditions: `targets` は namespace とファイルのパスの組に重複が無い。
- Invariants: 同じ入力には同じ出力を返す（純粋な関数）。

#### ReaderNamespaces

| Field | Detail |
|-------|--------|
| Intent | 読む人の情報から、読める namespace の集まりを求める |
| Requirements | 8.3, 10.1 |

```typescript
export function readableNamespaces(reader: VaultReader): readonly string[];
```
- `computeAccessibleNamespaces` の namespace を並べる部分を、テストごと移す（所属グループを引く部分は apps/app の `reader-identity.ts` に残す）。
- Preconditions: `userId` と `groupIds` の各要素は 24 桁の 16 進数（ObjectId の文字列）。外れた値は ComposeViewController が断る。

#### PlacementPlan

| Field | Detail |
|-------|--------|
| Intent | 配置先の一覧と DB の記録と整合する配置先の差から、namespace ごとの書き換えを決める |
| Requirements | 2.2, 2.6, 2.7, 4.1, 4.2, 4.3, 4.4, 6.6 |

**Responsibilities & Constraints**
- 対象のページごとに、取り除く配置先（一覧にあり、整合する配置先に無いもの）と、置く配置先（整合する配置先）を求める。
- 同じ配置先を主張するページの集まりから、置く中身を選ぶ（ページ ID が最小のページ）。主張するページが残るあいだは取り除かない。
- 変わらない配置先（同じ持ち主、同じリビジョン、null でない同じ blob）は書き換えに含めない（要件 6.6）。
- 内容の分からない主張（一覧の `blobOid` が null のほかのページ）は、持ち主にならず、ファイルを残す側にも数えない（research.md の P20）。
- ファイルとフォルダの名前が重なるときは、フォルダが勝つ。ファイル `T` は、同じ namespace で `T/` の下に主張が 1 つも無いときだけ置く。`T/` の下の主張には、`blobOid` が null のものも数え、同じ計画で外れるページは数えない（research.md の P21）。

```typescript
export interface PlacementRecord {
  readonly pageId: string;
  readonly pagePath: string; // the page path when last placed
  readonly revisionId: string | null; // revision whose body was placed
  readonly blobOid: string | null; // blob of that body
  readonly targets: readonly PlacementTarget[];
}

/** Desired state of one page, with its content already written as a blob. */
export type DesiredPlacement =
  | { readonly kind: 'placed'; readonly pagePath: string; readonly revisionId: string; readonly blobOid: string; readonly targets: readonly PlacementTarget[] }
  | { readonly kind: 'none' };

export interface PlanInput {
  readonly desired: ReadonlyMap<string, DesiredPlacement>; // pageId -> desired
  readonly records: ReadonlyMap<string, PlacementRecord>; // pageId -> current record
  /** Other pages claiming any target this plan touches, with blobs freshly written from their revisions. */
  readonly otherClaimants: readonly PlacementRecord[];
  /** Other pages' records with a target under `T/` for some file target T this plan may write (folder-wins rule). */
  readonly folderClaimants: readonly PlacementRecord[];
}

export type FileChange =
  | { readonly kind: 'write'; readonly filePath: string; readonly blobOid: string }
  | { readonly kind: 'delete'; readonly filePath: string };

export interface PlacementPlanResult {
  readonly changes: ReadonlyMap<string, readonly FileChange[]>; // namespace -> changes
  /** Per page in `desired` (empty for `none`): its desired targets minus file targets lost to a folder; what narrow records. */
  readonly placedTargets: ReadonlyMap<string, readonly PlacementTarget[]>;
}

export function planPlacement(input: PlanInput): PlacementPlanResult;
export function pickOwner(claimantPageIds: readonly string[]): string;
```
- Invariants: 同じ `PlanInput` には同じ結果を返す。空の結果なら git を書かない。

### vault-manager のモデル

#### PageReadModel（`models/page.ts`）
- `pages` を、`_id`・`path`・`grant`・`grantedUsers`・`grantedGroups.item`・`revision`・`isEmpty` だけを宣言した読み取り専用のスキーマ（`strict: true`）で読む。`revisions` の読み取り専用のモデルと同じ形にする。
- 読み取りは primary から行う（問い合わせごとに `readPreference: 'primary'`）。
- 静的メソッド: `findRecordsByIds(ids)`、`findRecordsAfter(scope, afterId, limit)`（範囲が配下なら、パスが起点と等しいか起点の配下のもの。正規表現は `escapeStringForMongoRegex` で作る）。

#### PlacementStore（`models/vault-page-placement.ts`）

**Contracts**: State [x]

- 集まり `vault_page_placements`。1 ページ 1 文書（`_id` はページ ID の文字列）。`pagePath`（最後に置いたときのページのパス）、`revisionId` と `blobOid`（置いた本文のリビジョンとその blob）、`targets`（`PlacementTarget[]`）、`updatedAt` を持つ。
- 索引: `{ 'targets.namespace': 1, 'targets.filePath': 1 }`（配置先から主張しているページを引く）、`{ pagePath: 1 }`（配下の範囲の突合で前方一致に使う）。
- 静的メソッド（どれも 1 回の呼び出しで複数のページをまとめて読み書きする）: `findByPageIds(ids)`、`findClaimants(targets)`、`findAfter(scope, afterId, limit)`、`widen(entries: Map<pageId, { pagePath, targets }>)`（今の配置先に新しい配置先を足す。`bulkWrite`）、`narrow(entries: Map<pageId, { pagePath, revisionId, blobOid, targets }>)`（新しい配置先だけにする。配置先が無いページの文書は消す。`bulkWrite`）、`deleteAll()`（作り直し）。
- Persistence & consistency: 「広げる → git に書く → 狭める」の順にする。広げたまま止まった文書は、次の反映で古い配置先も取り除きの対象になる。`widen` は既にある文書の `blobOid` を null にする（足す配置先が空でも）。`blobOid` が null でないことは、「最後の反映が narrow まで終わり、配置先の git にその blob がある」ことを約束する（research.md の P19）。

#### ReconcileRunStore（`models/vault-reconcile-run.ts`）
- 集まり `vault_reconcile_runs`。`_id` は runId。`scope`、`isRebuild`、`maxPages`、`status`、`afterId`、`wiped`（作り直しで消す手順を終えたか）、`placedPageCount`、`startedAt`、`completedAt`、`failure` を持つ。書くのは vault-manager だけ。
- 索引: `{ isRebuild: 1, 'scope.kind': 1, startedAt: -1 }`（管理画面の「最後の全件の突合」の読み取り）。終わった記録は 30 日で消す（TTL、`completedAt`）。
- 静的メソッド: `startOrLoad(runId, scope, isRebuild, maxPages)`（同じ runId がすでにあれば読む）、`advance(runId, afterId, placedDelta)`、`markWiped(runId)`、`finish(runId, state)`。終わった記録は TTL で消え、作り直しでは消さない（過去の再同期の結果は作り直しのあとも事実として正しい）。

#### vault_sync_state（vault-manager の欄）
- `contentFormatVersion`: 作り直しの消す手順を終えたときに書く、Vault の中身の形式のバージョン。
- `applyRetry`: 再試行が続いているあいだの `{ op, attempts, since, lastError }`。1 回目と 20 回ごと（今の `shouldReportRetry` と同じ間引き）に書き、成功したら `null` に戻す。

### vault-manager のサービス

#### PagePlacer

| Field | Detail |
|-------|--------|
| Intent | ページの配置を反映する |
| Requirements | 1.3, 1.5, 2.1, 2.2, 2.3, 2.5, 2.6, 2.7, 2.8, 3.6, 5.2, 7.3 |

**Responsibilities & Constraints**
- 1 回の呼び出しで次を行う。
  1. ページの DB の記録と配置先の一覧を読む（`placePages` の場合。突合は読み込み済みのものを渡す）。
  2. `resolvePlacement` でページごとの整合する配置先を求める。
  3. いまのリビジョンが一覧の `revisionId` と違うか、一覧の `blobOid` が null のページだけ、本文を `$in` で 1 回に読み、blob を書く。本文が見つからないページは配置先なしにする（要件 5.2）。
  4. 望む配置先の祖先のパスに配置先を持つページ（ファイルとフォルダの名前の重なり）を、同じ呼び出しで置き直すページに加える。主張しているほかのページと、望むファイルの配置先ごとに `T/` の下に配置先を持つほかのページを引く。ほかの主張ページは、DB の今の記録も読み、一覧の `blobOid` とリビジョンがあり、DB の記録を `resolvePlacement` で解いた結果が一覧と同じリビジョンで、一覧の配置先がすべてその配置先に含まれるとき（一覧にはフォルダに負けた配置先が入らないので、完全な一致は求めない）だけ、中身の分かる主張として扱う。その中身は一覧の blob を信用せず、`revisionId` から本文を読んで blob を書き直してから計画に渡す（どの木からも参照されていない blob は gc の `--prune` で消えうるため。重なりはまれなので負担は小さい）。それ以外の主張ページ（反映の途中で止まったもの、DB で変わったのにまだ反映していないもの）は、中身の分からない主張として渡す（research.md の P20）。そのうえで `planPlacement` で namespace ごとの書き換えを決める。
  5. 書き込みに現れる blob のうち一覧から使い回したもの（持ち主でなかったページの blob は、どの木からも参照されず gc で消えうる）を、そのリビジョンの本文から書き直す。一覧を広げ、書き換えのある namespace の排他を取って namespace ごとに 1 commit で書き、一覧を計画の `placedTargets`（フォルダに負けた配置先を除いたもの）に狭める。
- 1 回に扱うページは `VAULT_PLACEMENT_BATCH_SIZE` 件まで。

**Dependencies**
- Outbound: PageReadModel、PlacementStore、PlacementRule、PlacementPlan、NamespaceTreeWriter、RevisionModel（P0）

**Contracts**: Service [x]

```typescript
export interface PlacePagesResult {
  readonly placedPageCount: number;
  readonly touchedNamespaces: readonly string[];
}
export function placePages(pageIds: readonly string[]): Promise<PlacePagesResult>;
export function placeLoadedPages(
  pages: ReadonlyMap<string, PageRecord | null>,
  records: ReadonlyMap<string, PlacementRecord>,
): Promise<PlacePagesResult>;
```
- Preconditions: 1 列の処理の中から呼ぶ（同じページを並べて反映しない）。
- Postconditions: 返ったとき、各ページのファイルは DB の記録と整合する配置先にだけあり、配置先の一覧がそれと一致する。
- Errors: git やディスク、DB の一時的な障害は例外として投げる（呼び出し側が再試行する）。ページの側の理由では投げない。

**Implementation Notes**
- Integration: 排他は `withNamespaceLock`（再入できない）。`NamespaceStateNotRecordedError` は、記録されていない namespace をすべて持つ。呼び出し側（InstructionProcessor）は、その記録を終えてから反映をその場でやり直す（残りの namespace の書き込みと narrow がまだのことがあるため。やり直しは何度やっても同じ結果）。namespace ごとの commit の message は `vault: <namespace> place <N> pages`、本文に `operation: place-pages` と `changeCount: <書き換えの数>`。
- Validation: 結合テストで、改名・権限の変更・完全削除・同じパスの重なりのあとに、木と一覧が一致することを確かめる。
- Risks: 1 万ページの改名の時間。実装の最初に測る（research.md の Decision P4）。

#### NamespaceTreeWriter（`vault-namespace-builder.ts` を絞ったもの）
- 1 つの namespace に、書く・取り除くの書き換えをまとめて当て、変わるディレクトリを 1 度だけ書いて 1 commit で ref を進める（#12510 の `applyPatchesToTree` を取り除きにも広げる）。取り除いて空になったディレクトリは消す。
- 作り直しの消す手順は今の `reset-all` の手順に、配置先の一覧の削除と `contentFormatVersion` の書き込みを足したもの。突合の記録は消さない。

```typescript
export function applyNamespaceChanges(
  namespace: string,
  changes: readonly FileChange[],
  message: string,
): Promise<void>;
export function wipeVault(): Promise<void>;
```

#### ReconcileRunner

| Field | Detail |
|-------|--------|
| Intent | 突合と作り直しを 1 区切りずつ進める |
| Requirements | 6.2, 6.3, 6.4, 7.1, 7.3, 7.4, 8.1, 8.2, 8.5 |

**Contracts**: Batch [x]

##### Batch / Job Contract
- Trigger: `reconcile` と `rebuild` の指示。指示は、突合が終わるまで処理済みにならず、1 回の処理で 1 区切り進む。
- Input / validation: 範囲は全体、配下、1 ページ。配下と 1 ページのパスは GROWI のページのパスの形（`/` で始まる）。
- Output / destination: 区切りごとに `placeLoadedPages` を呼び、記録の `afterId` と `placedPageCount` を進める。終わったら `done`、`maxPages` を超えたら `failed`（`limit-exceeded`）。
- Idempotency & recovery: 区切りの反映は何度やっても同じ結果になる（要件 2.7）ので、区切りの途中で止まっても記録の `afterId` からやり直せばよい。作り直しの消す手順は `wiped` で 1 度だけにする。

```typescript
export type StepResult = { readonly kind: 'continue' } | { readonly kind: 'finished' };
export function runReconcileStep(payload: Extract<VaultInstruction, { op: 'reconcile' }>['payload']): Promise<StepResult>;
export function runRebuildStep(payload: Extract<VaultInstruction, { op: 'rebuild' }>['payload']): Promise<StepResult>;
```

#### VaultFormatGate
```typescript
export type FormatState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'rebuild-required'; readonly contentFormatVersion: number | null };
export function readFormatState(): FormatState; // cached in process
export function loadFormatState(): Promise<void>; // on startup and after the rebuild wipe step
```
- `contentFormatVersion` が `VAULT_PLACEMENT_FORMAT_VERSION` と違えば `rebuild-required`。プロセスの中に持ち、指示ごとに DB を読まない。

### vault-manager の入口

#### InstructionProcessor / InstructionWatcher（変更）
- 失敗の方針: `place-pages`、`reconcile`、`rebuild` は諦めない。ただし、失敗した指示を列の先頭で再試行し続けず、待ってから同じ指示を列の最後へ積み直す（突合の続きと同じ仕組み）。配置の反映は順番によらず何度やっても同じ結果なので、先頭で待つ理由が無い。これで、毎回失敗する指示が 1 件あっても、ほかの指示と作り直しは進む。ref が進んだあとに状態の記録だけが失敗したとき（`NamespaceStateNotRecordedError`）は、その場で記録を終えてから、同じ指示の反映をやり直す（PagePlacer の Implementation Notes）。古い指示の種類（`upsert` など）は知らない種類として諦める（今の扱い）。
- 作り直しの優先: `rebuild` を処理するとき、それより前に出た未処理の指示を、今の `supersedeUnprocessedBefore` で処理済みにする（作り直しが全ページを反映し直すので要らない）。毎回失敗する指示があっても、作り直しで必ず抜け出せる。
- 形式の判定: `rebuild-required` のあいだ、`place-pages` は何もせずに処理済みにする。`reconcile` は突合の記録を `failed`（`rebuild-required`）にして処理済みにする（待っている側が止まったままにならない）。`rebuild` は反映する。
- 突合と作り直し: 1 回の処理で `runReconcileStep` / `runRebuildStep` を 1 回呼ぶ。`continue` なら処理済みにせず、同じ指示 ID を列の最後に積み直す。`finished` なら処理済みにする。再起動したら、起動時の drain が未処理の指示として拾う（`abandonLegacyFailures` は attempts を書かない新しい指示には当たらない）。
- 再試行の状態: `applyRetry` を 1 回目と 20 回ごとに書き、成功したら `null` に戻す（要件 5.3）。

#### ComposeViewController / VaultViewComposer（変更）

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| POST | /internal/compose-view | `ComposeViewRequest`（`reader`） | `ComposeViewResponse` | 400（読む人の情報の形が違う）、409（ヘッダー `VAULT_CLIENT_FORMAT_HEADER` が無い、または vault-manager の形式と違う。ClientFormatGuard が返す）、503（作り直しが要る）、500 |

- `compose(reader)` は `readableNamespaces(reader)` で namespace を求めてから、今のアルゴリズムで合成する。

#### HealthController（変更）
- `GET /health` の応答に `formatVersion`（vault-manager が扱う形式のバージョン）、`formatState`（`ready` / `rebuild-required`）、`applyRetry` を足す。どれもプロセスの中に持つ値から返し、DB を読まない（liveness の確認を DB の遅れで落とさないため）。`applyRetry` は、同期の状態の欄と同じ場所・同じ間引きで更新する写しから、最後の失敗の内容（`lastError`）を除いたもの。`/health` は認証なしで答えるので、namespace の名前やページのパスを含みうる失敗の内容は、管理画面（同期の状態の欄を読む）だけで見せる。再試行中でも `status` は `ok`。

#### ClientFormatGuard（新規）
- apps/app は vault-manager への認証つきの要求すべてに、ヘッダー `VAULT_CLIENT_FORMAT_HEADER`（`@growi/core`）で自分の扱う形式のバージョン（`VAULT_PLACEMENT_FORMAT_VERSION`）を付ける。付けるのは共通のヘッダーを作る 1 か所（`VaultManagerClient` の `buildCommonHeaders`）で、`/health`（認証なし）には付けない。
- vault-manager は、apps/app が呼ぶ窓口（`/internal/compose-view`、`/internal/git/*`、`/internal/storage-stats`）で、共有の秘密の確認のあとにこのヘッダーを確かめる。無ければ、この spec より前の GROWI からの要求として 409 で断り、本文に「GROWI v8.0 以前の要求であること、vault-manager 2.x には GROWI v8.1 以降が要ること、GROWI v8.0 には vault-manager 1.x を使うこと」を書く。値が vault-manager の形式と違えば、形式の不一致として 409 で断る。形式のバージョンを確かめるのはこのヘッダーだけで、合成の要求の本文には持たない。運用者が手で呼ぶ `/internal/maintenance/*` には当てない。
- 前の GROWI は 409 の本文をエラーの内容に含めてログに残し、管理画面はストレージの統計を取れないときの警告を出す（前の GROWI のコードは変えない）。
- 指示の処理は、前の種類の指示（`upsert`、`bulk-upsert`、`remove`、`rename-prefix`、`reset-all`）を諦めるときの理由（`lastError` とログ）に、同じ組み合わせの説明を書く。上げる前に溜まっていた指示も同じ理由で諦めるが、反映しないことは前と同じなので区別しない。

### apps/app

#### PageChangeNotifier

| Field | Detail |
|-------|--------|
| Intent | page service のイベントを、知らせ（指示）に変える |
| Requirements | 3.1, 3.2, 3.3, 3.4, 3.5, 3.7, 9.3 |

**Contracts**: Event [x]

##### Event Contract
- Subscribed events と出す知らせ:

| Event | 出す知らせ |
|-------|-----------|
| `create`、`update`、`delete`、`deleteCompletely`、`revert`、`rename` | `place-pages`（そのページ） |
| `updateMany`（配下の改名、再開を含む） | `place-pages`（バッチのページ） |
| `syncDescendantsDelete` | `place-pages`（バッチのページ） |
| `pagesWrittenInBulk({ pageIds })`（配下の権限の一括変更、グループ削除の書き換え） | `place-pages`（そのページ） |
| `pagesWrittenInBulk({ subtreePath })`（配下ごとの復元・複製） | `reconcile`（範囲は配下、`maxPages` は無し） |

- Ordering / delivery guarantees: 順番を保証しない（必要ない）。ページ ID は `VAULT_PLACEMENT_BATCH_SIZE` 件ずつに分ける。書き込みを待たずに戻る（要件 3.7）。
- `syncDescendantsUpdate` は購読しない。配下の改名・削除・権限の変更のあとにも出るので、購読すると大きな改名を 2 回反映することになる。

#### InstructionWriter
- vault-dispatcher の `writeWithRetry` と `writeInstruction` を、テストごと `vault-instruction-writer.ts` に移す。notifier、bootstrap、scheduler、再同期の受け付けの全部がこれを通る。

```typescript
export function writeInstruction(instruction: VaultInstruction): Promise<boolean>; // false: gave up after one retry, logged
```

#### PageService の `pagesWrittenInBulk`（GROWI 本体）
- ページごとのイベントを出さずにページを書く経路で 1 種類のイベントを出す。`{ pageIds: string[] }` か `{ subtreePath: string }`。
  - `updateChildPagesGrant`（配下の権限の一括変更。`descendantsGrantChanged` を置き換える。購読者は Vault だけ）: `{ pageIds }`
  - `handlePrivatePagesForGroupsToDelete` の「公開にする」「別グループへ移す」: 書き換えに使ったページの配列から `{ pageIds }`
  - 配下ごとの復元（`revertDeletedDescendants` のあと）: `{ subtreePath }`
  - 配下ごとの複製（v5 と v4 の配下のコピーのあと）: `{ subtreePath }`（v4 は起点の ID を持たないのでパス）

#### BootstrapRunner（変更）

| Field | Detail |
|-------|--------|
| Intent | 作り直しを rebuild の指示で行い、突合の記録を待つ |
| Requirements | 7.1, 7.2, 7.3, 7.4, 9.5 |

**Contracts**: Batch [x] / State [x]
- `bootstrap()` は状態機械で `running` に移したら、`rebuild`（runId 付き）を書き、runId を `vault_sync_state.bootstrapRunId` に保存して `verifying` に移す。ページは読まない。
- `verifying` のあいだ、`vault_reconcile_runs` の runId の記録を待つ。`done` なら `done`、`failed` なら `failed`（再試行の方針は今のまま）。
- 再起動したとき `verifying` で runId があれば、待つだけを再開する（要件 7.4）。vault-manager の側も、未処理の `rebuild` の指示を drain で拾い、記録の位置から続ける。
- 消えるもの: ページを読む再開位置、namespace ごとのため置き、最後の指示の処理を待つ確かめ。

#### FullReconcileScheduler（`drift-detector.ts` を置き換える）
- 設定 `app:vaultFullReconcileIntervalMs`（既定 86,400,000）ごとに、bootstrap が `done` で、走っている全体の突合が無ければ、`reconcile`（範囲は全体）を書く。
- `app:vaultDriftDetectionIntervalMs`、`app:vaultDriftMaxPagesPerTick`、`app:vaultDriftDetectionDisabled` と、`vault_sync_state` の drift の欄を消す。

#### ReconcileService / ReconcileTarget / ReconcileHistoryStore（変更）
- 起点の確認: `reconcile-target.ts` の `findReconcilableTarget(targetPath, user, isAdmin)` が、#12512 と同じ判定（一般の利用者は再同期できるページだけ）で起点のページを 1 件探す。`reconcile-acl-evaluator.ts` の汎用の入口は要らなくなるので置き換える。
- 受け付けたら `reconcile`（範囲は配下か 1 ページ、`maxPages` は上限）を書き、`vault_reconcile_log` に受け付けの記録（誰が、どこを、runId）を書く。orchestrator は消す。
- 同時数の制限: 受け付けの時点で、その利用者の分と全体の分について、受け付けた記録のうち終わっていないものの数を DB から数えて上限と比べる。終わっていないとは、runId の突合の記録が `running` であるか、runId の `reconcile` の指示が `vault_instructions` でまだ処理待ち（処理済みでも諦めでもない）であること。どちらでもない受け付けの記録は終わったものとして数える。
- 指示の書き込みが失敗した（`writeInstruction` が `false` を返した）ときは、受け付けの記録を書かずに断る。in-memory の枠（`reconcile-concurrency-controller.ts`）は消す。apps/app を再起動しても、複数台で動かしても、数え方が変わらない。
- 履歴: 受け付けの記録に、runId の突合の記録（状態、件数、時刻、失敗の理由）を合わせて返す。
- 一般の利用者への受け付け・断りの応答から `descendantCount` を外す（要件 8.6）。管理者の応答と履歴には残す。

#### VaultReadiness

| Field | Detail |
|-------|--------|
| Intent | clone を受け付けるかと、その理由を 1 か所で決める |
| Requirements | 7.2, 9.1, 9.5 |

```typescript
export type VaultReadiness =
  | { readonly kind: 'ready' }
  | { readonly kind: 'bootstrap-not-done'; readonly state: string }
  | { readonly kind: 'rebuild-required' };

export function decideReadiness(input: {
  readonly bootstrapState: string | null;
  readonly contentFormatVersion: number | null;
}): VaultReadiness;
```
- bootstrap が `running` か `verifying`（作り直しの途中）なら `bootstrap-not-done`。そうでなく `contentFormatVersion` が `VAULT_PLACEMENT_FORMAT_VERSION` と違えば `rebuild-required`、bootstrap が `done` でなければ `bootstrap-not-done`、それ以外は `ready`。作り直しの途中を先に判定するのは、形式のバージョンを書くのが vault-manager の消す手順なので、それまでのあいだも「作り直し中」と伝えるため（要件 7.2）。

#### VaultGateway / ReaderIdentity（変更）
- `assertGatewayReady` は `decideReadiness` で判定し、`ready` 以外は 503 と理由ごとの文言を返す。
- `reader-identity.ts` で所属グループの ID を引き、`composeView({ reader })` を呼ぶ（形式のバージョンは `VaultManagerClient` が付けるヘッダーで伝わる）。409（ヘッダーの確認で返る）は「vault-manager のバージョンが合わない」の 503 として返す。古い vault-manager は新しい受け渡しを受け付けないので、同じく 503 になる。

#### VaultAdminRoutes / VaultAdminSettings（変更）

| Method | Endpoint | Response の追加・変更 |
|--------|----------|----------------------|
| GET | /_api/v3/vault/status | `readiness`（`VaultReadiness`）、`managerFormatVersion`（`/health` から。届かなければ `null`）、`versionMismatch`（`managerFormatVersion` が違うとき、または `/health` が答えたのに `formatVersion` の欄が無いとき（この spec より前の vault-manager）に true）、`applyRetry` を足す |
| GET | /_api/v3/vault/resilience-status | `drift` を `fullReconcile`（最後の全体の突合の `VaultReconcileRunView` と次の予定時刻）に置き換える |

- 画面は、作り直しが要るとき・バージョンが合わないときに、理由と作り直しの操作を目立つ位置に出す（要件 9.2、9.4）。再試行中は再試行の状態を出す（要件 5.3）。drift の節を全件の突合の節に置き換える（要件 6.5）。文言は 5 言語で用意する。

## Data Models

### Domain Model
- 集約: ページの配置（1 ページの配置先の一覧の文書）。不変条件は「`targets` が、そのページのファイルがありうる配置先をすべて含む」。
- 値: 配置先（namespace、ファイルのパス）。中身（`blobOid`）はページに 1 つ。
- 突合（1 回の突合の記録）。不変条件は「`afterId` 以下の区間は、少なくとも 1 回反映した」。

### Logical Data Model

```mermaid
erDiagram
    PAGES ||--o| VAULT_PAGE_PLACEMENTS : placed_as
    VAULT_RECONCILE_RUNS ||--o| VAULT_INSTRUCTIONS : driven_by
    VAULT_RECONCILE_LOG ||--o| VAULT_RECONCILE_RUNS : accepted_as
```

- `vault_page_placements._id` は `pages._id`（文字列）。ページが DB から消えても文書は残り、取り除きの対象として読まれる。配置先が無くなったら文書を消す。
- 同じ配置先を複数の文書が持てる（要件 4）。ファイルの中身はページ ID が最小の文書のもの。

### Physical Data Model

| Collection | Owner | Key / Index | Notes |
|------------|-------|-------------|-------|
| `vault_page_placements` | vault-manager | `_id`、`{ 'targets.namespace': 1, 'targets.filePath': 1 }`、`{ pagePath: 1 }` | 作り直しで全削除 |
| `vault_reconcile_runs` | vault-manager | `_id`（runId）、`{ isRebuild: 1, 'scope.kind': 1, startedAt: -1 }`、TTL（`completedAt`、30 日） | apps/app は読むだけ |
| `vault_reconcile_log` | apps/app | 今のまま | 受け付けの記録（誰が、どこを、断った理由、runId）。状態と件数は持たない |
| `vault_instructions` | apps/app（状態の欄は vault-manager） | 今のまま | op と payload の形を変える |
| `vault_sync_state` | 共有（欄ごと） | singleton | vault-manager: `contentFormatVersion`、`applyRetry`。apps/app: `bootstrapRunId` を足し、`bootstrapCursor`・`bootstrapStreamSnapshotMaxId`・`bootstrapCompleteness*`・drift の欄を消す |
| `page_operations` | GROWI 本体 | — | `changedPageIds` を消す（残った値は読まれないだけなので、消す migration は作らない） |

## Error Handling

### Error Strategy
- 一時的な障害（git、ディスク、DB）と、ページのせいではないが毎回失敗する場合: vault-manager は諦めず、待ってから同じ指示を列の最後へ積み直し、再試行の状態を見せる（要件 5.1、5.3）。ほかの指示は止めない。毎回失敗し続けるときは、管理者が作り直すと、それより前の指示は処理済みになって抜け出せる。
- ページの側の理由（リビジョンが無い、権限が知らない種類）: 配置先なしとして反映する（要件 1.4、5.2）。
- 知らせの書き込みの失敗: 1 回だけやり直してログに残す。定期の全件の突合で直る（要件 5.4）。
- 形式の不一致: vault-manager は反映せず合成を断り、apps/app は clone を断って管理画面に理由を出す（要件 9）。
- 手動の再同期の範囲がページ数の上限を超えた: 受け付けで断る（今のまま）。vault-manager 側で超えたら突合を `failed`（`limit-exceeded`）にする。

### Monitoring
- vault-manager: 再試行は 1 回目と 20 回ごとにエラーのログ（今のまま）。`/health` に形式のバージョンと再試行の状態。
- apps/app: 管理画面に作り直しの要否、バージョンの不一致、再試行、最後の全体の突合。

## Testing Strategy

### Unit Tests
- `resolvePlacement`: apps/app から移したテストがそのまま通る（namespace の規則が変わらない）。加えて、ゴミ箱・空・リビジョン無し・DB に無い・知らない権限で配置先なし（1.1–1.4、10.2）。
- `planPlacement`: 権限の変更・改名・削除・完全削除で取り除く配置先と置く配置先、広げたままの一覧を取り除きの対象に含める、同じ配置先の主張（持ち主の選び方、1 つ外れたとき、0 になったとき）、順番を入れ替えても同じ結果、変わらないページは書き換えに含めない（2.2、2.6–2.8、4.1–4.4、6.6）。
- `readableNamespaces`: apps/app から移したテストがそのまま通る。形の違う ID を断る（10.1）。
- `decideReadiness`: 3 つの理由の優先順（7.2、9.1、9.5）。
- PageChangeNotifier: イベントごとに出す知らせの種類と範囲、件数の上限での分割（3.1–3.5）。
- InstructionWriter: 移したテスト（1 回だけやり直す、失敗をログに残す）。

### Integration Tests（vault-manager、本物の git と MongoDB）
- 権限を狭めたページ、完全削除したページ、改名したページ（配下を含む）について、反映のあとに読めてはいけない namespace にファイルが無く、配置先の一覧が木と一致する（2.1、2.2、2.5、3.6）。
- 知らせの順番を入れ替える・同じ知らせを 2 回出す・古い状態の知らせのあとに DB を変える、のどれでも、最後の DB の記録どおりになる（2.3、2.7）。
- 配置の反映の途中（一覧を広げて git に書いたあと、狭める前）で止めてから再開しても、ファイルが残らない（2.8）。
- 全件の突合が、DB に無いページのファイルを取り除き、ほかの指示と交互に進み、再起動のあとに drain で拾われて記録から続ける（6.2–6.4、7.4）。
- 形式のバージョンが古い Vault では反映せず合成を断り、rebuild で使えるようになる（9.1、9.5）。
- 同じ配置先の重なりに加えて、ファイルとフォルダの名前の重なり（`/A` の `A.md` と、`/A.md/B` のフォルダ `A.md/`）で、どちらの順に反映してもフォルダが勝ち、木と一覧が一致し続け、フォルダが空になったあとの反映か全件の突合で `/A` が置かれる（4.1–4.3、research.md の P21）。
- 広げたあと狭める前に止まってから再試行する（同じリビジョンの改名、権限で配置先が増える、ゴミ箱に入れて取り除いたあと DB で復元する）と、新しい配置先にファイルがある（2.2、2.8、research.md の P19）。
- 毎回失敗する指示があっても、ほかの指示と作り直しが進む（5.1、7.1）。作り直しのあとも手動の再同期を受け付ける（8.4）。
- 大きな改名（1 万ページ）の反映の時間と、作り直しの commit の数を測る（Decision P4 の計測。結果を research.md に残す）。

### Integration Tests（apps/app）
- page service の各操作（配下の権限の一括変更、グループ削除の書き換え、配下ごとの復元・複製を含む）で、対応する知らせが書かれる（3.1–3.5）。
- bootstrap が rebuild を出し、突合の記録の `done` で `done` になる。`verifying` で再起動しても読み直さない（7.1、7.4）。
- 一般の利用者の再同期の応答に件数が無く、読めない起点は存在しない起点と同じ応答になる。同時数の制限が、apps/app の再起動をまたいで数えられる（8.4、8.6）。
- clone の受け付けが `decideReadiness` の理由ごと、および合成の 409 で、503 と文言を返す（7.2、9.1、9.4）。

### E2E（apps/app と本物の vault-manager）
- 権限を狭めたあと、狭める前に読めた利用者の clone にそのページが無い。
- 改名・完全削除・同じパスの重なりのあとに clone の中身が DB と一致する。
- 古い形式の Vault から、管理画面の作り直しで clone できるようになる。

## Security Considerations
- 読めてはいけない namespace にファイルが残らないことが、この spec の目的。判定を適用する時点の DB に集め、取り除く先を配置先の一覧で把握する。
- vault-manager は `pages` を読み取り専用で、使う欄だけ読む。
- ビューの合成は、外から namespace の文字列を受け取らなくなる。読む人の情報は ObjectId の形だけを受け付ける。
- 一般の利用者の再同期は、反映は権限によらないが、応答に読めないページの存在や数を含めない（要件 8.6）。範囲のページ数の上限の判定は読めないページも数えるので、受け付けたか断ったかの違いは要件 8.6 の例外として受け入れる。

## Performance & Scalability
- 配置の反映は、本文が変わらないページの本文を読まず、変わるディレクトリを 1 度だけ書く。一覧の読み書きは 1 回の反映でまとめて行う（`bulkWrite`）。
- 形式の判定はプロセスの中に持ち、指示ごとに DB を読まない。
- 突合は、区切りで読んだページの記録をそのまま配置の反映に渡し、同じページを 2 回読まない。
- 1 回の件数の上限（`VAULT_PLACEMENT_BATCH_SIZE`、500）は、notifier の分割、配置の反映、突合の区切りで共有する 1 つの定数にする。測って調整が要ると分かるまで設定にしない。
- 大きな改名と全件の突合の時間は、実装の最初に 1 万ページ・10 万ページで測る。目標の数値は要件で約束しない。

## Migration Strategy
- vault-manager と apps/app を、この spec を入れた同じリリースにそろえて上げる。上げたあと、Vault は作り直すまで止まる（要件 9）。
- 上げた直後: vault-manager は `contentFormatVersion` が無いので `rebuild-required`。apps/app は clone を断り、管理画面に作り直しを出す。残っていた古い指示（`upsert` など）は諦められる。
- 管理者が作り直す: rebuild（消す手順で配置先の一覧も消え、`contentFormatVersion` が書かれる）→ 全体の突合 → bootstrap が `done`。
- spec の持ち分: この spec は umbrella `growi-vault` の sub-spec として残る（`.claude/rules/spec-lifecycle.md` の standing spec）。growi-vault-manager（冒頭の境界、指示の種類、逆引きを持たない前提、指示の失敗の方針）、growi-vault-gateway（イベントから指示を作る部分、namespace の規則、ビューの合成の受け渡しの形）、growi-vault-resilience（ずれ検出と、bootstrap が出す指示）、growi-vault-reconcile（再同期が出す指示、同時数の数え方）の約束はこの spec が持つ。各 spec の本文には、この spec への参照と Out of Boundary だけがある。各 spec の要件の番号は振り直していないので、外した受け入れ基準の番号には、この spec のどの要件が持つかが書いてある。
- 前提: bootstrap の状態の管理の不具合（GitHub issue #12494）のうち、この spec の後も残るもの（`running` のまま残る、`stop()` が止めない、ローリング更新で `verifying` のまま止まる、409 の ERROR ログ、事後条件の記述）を、この spec を出す前に直す。ページを読み進める再開位置、途中の指示の諦め、`verifying` での読み直し、`verifying` 中の編集をずれ検出が見ない件は、この spec の作りで無くなる。
