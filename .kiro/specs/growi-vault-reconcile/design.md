# 設計書: growi-vault-reconcile

## 概要

`growi-vault-reconcile` は、GROWI Vault の手動の再同期（reconcile）の入口を持つ spec である。管理者は `/admin/vault` から、一般ユーザーはページツリーと GrowiContextualSubNavigation から、1 ページか、あるページとその配下を範囲として再同期を起動する。

apps/app は要求を受付ゲートに通し、受け付けたら `reconcile` の指示を `vault_instructions` に書き、受け付けの記録を `vault_reconcile_log` に書いて、すぐに応答する。範囲の中のページと、範囲の中に配置先があるページの配置の反映は、vault-manager の突合が行う。突合の中身、`reconcile` の指示の形、突合の記録（`vault_reconcile_runs`）は growi-vault-page-placement が持つ。履歴は、受け付けの記録に同じ ID の突合の記録を合わせて管理者に見せる。

実装は `apps/app/src/features/growi-vault/server/services/reconcile/`（受付ゲート、起点の確認、履歴）、`models/vault-reconcile-log.ts`、`routes/vault-admin.ts` と `routes/vault-page.ts` の API、`client/` の UI からなる。

### Goals

- 管理者と一般ユーザーが、UI から 1 ページまたは配下を範囲として再同期を起動できる
- 一般ユーザーは、自分が閲覧できるページだけを起点にでき、閲覧できないページの存在やページ数を知ることができない
- 範囲のページ数の上限と、利用者ごと・システム全体の同時実行数の上限を受付ゲートで守り、断るときは理由と次に取れる行動を返す
- 受け付けと突合の結果を、管理画面の履歴で確かめられる

### Non-Goals

- 範囲の配置の反映そのもの（growi-vault-page-placement の要件 8.1〜8.3、8.5）
- 定期の全件の突合と Vault の作り直し（growi-vault-page-placement の要件 6・7）
- bootstrap の状態機械の変更（growi-vault-resilience）
- PAT 認証、clone の配信、所属グループを引く仕組みの変更（growi-vault-gateway）
- 双方向同期 / git → MongoDB の push
- 複数台で動かすときの排他（`growi-vault-ha` の責務）
- 再同期のための管理画面を独立に作ること

---

## 境界コミットメント

### This Spec Owns

- `services/reconcile/reconcile-service.ts`: 受付ゲート（判定の順序、範囲のページ数の上限、同時実行数の上限との比較、bootstrap が終わっていないときの断り、断りの理由）
- `services/reconcile/reconcile-target.ts`: 起点のページを 1 件探すこと
- `services/reconcile/reconcile-history-store.ts`: 受け付けの記録の書き込み、終わっていない再同期の数の読み出し、履歴の組み立て
- `services/reconcile/index.ts`（barrel）
- `models/vault-reconcile-log.ts`（`vault_reconcile_log` collection）
- `routes/vault-admin.ts` の `POST /vault/reconcile` と `GET /vault/reconcile-history`、`routes/vault-page.ts` の `POST /vault/page/reconcile`、`routes/reconcile-rejection.ts`（断りの理由から HTTP status への対応）
- `client/admin/VaultAdminSettings.tsx` の再同期の節、`client/components/ReconcileTriggerModal.tsx`、`ReconcileHistoryTable.tsx`、`PageReconcileMenuItem.tsx`、ページツリー（`use-page-item-control.tsx`）と `GrowiContextualSubNavigation.tsx` の入口
- i18n の `growi-vault.reconcile.*`（commons.json）と `growi-vault.admin-settings.reconcile-admin.*`（admin.json）。どちらも 5 言語
- `config-definition.ts` の `app:vaultReconcileMaxPagesPerUserRequest`、`app:vaultReconcileMaxPagesPerAdminRequest`、`app:vaultReconcileMaxConcurrentPerUser`、`app:vaultReconcileMaxConcurrentSystem`、`app:vaultReconcileHistoryRetentionDays`、`app:vaultReconcileRejectWhenBootstrapNotDone`、`app:vaultReconcileAdminBypassCapacityLimit`
- 監査ログの `vault.reconcile.rejected`

### Out of Boundary

- 範囲の突合（範囲の中のページと、範囲の中に配置先があるページを、利用者の権限によらず反映すること。取り除きを含む）と、範囲のページ数が `maxPages` を超えたときの `limit-exceeded` → growi-vault-page-placement（要件 8.1〜8.3、8.5、design.md の ReconcileRunner）
- `reconcile` の指示の形（`runId`、範囲の種類、`maxPages`）と突合の記録（`vault_reconcile_runs`）の形 → growi-vault-page-placement
- 同時に動いている再同期を何で数えるか → growi-vault-page-placement の research.md の Decision P15
- 一般ユーザーの起点の確認の決め方と、一般ユーザーにページ数を返さないこと → growi-vault-page-placement の要件 8.6 と research.md の Decision P14
- 指示の書き込みと、その 1 回のやり直し（`writeInstruction`）→ growi-vault-page-placement の design.md の InstructionWriter
- 作り直しが前の再同期を置き換えること → growi-vault-page-placement の要件 7.1 と design.md の InstructionProcessor
- bootstrap の状態機械 → growi-vault-resilience
- PAT 認証、clone の配信、所属グループを引く仕組み（`reader-identity.ts` の `resolveGroupIds`）→ growi-vault-gateway
- 既存の `pages` / `vault_sync_state` / `vault_instructions` の形の変更

### Allowed Dependencies

- `Page` モデル（読み取りのみ。起点のページの `findOne` と `generateGrantCondition`）
- `resolveGroupIds(userId)`（`reader-identity.ts`。一般ユーザーの起点の確認で所属グループを引く）
- `writeInstruction`（`vault-instruction-writer.ts`。`reconcile` の指示を書く）
- `VaultInstruction` モデルの `findPendingRunIds`（読み取りのみ。処理待ちの `reconcile` の指示の runId）
- `VaultReconcileRun` モデル（読み取りのみ。vault-manager が書く `vault_reconcile_runs`）
- bootstrapper の `getResilienceStatus()`（読み取りのみ。`bootstrap.state`）
- `loginRequiredFactory(crowi)` / `adminRequiredFactory(crowi)`
- `createActivity`（監査ログ）
- `configManager.getConfig(...)`
- `apiv3Get` / `apiv3Post` と SWR、React + reactstrap

### Revalidation Triggers

- growi-vault-page-placement が `reconcile` の指示の形（`runId`、範囲の種類 `page` / `subtree`、`maxPages` に役割ごとの上限を渡すこと）を変えたとき → 受付ゲートが書く指示と、範囲の種類の対応（`page` → `page`、`sub-tree` → `subtree`）を確かめる
- growi-vault-page-placement が突合の記録の状態（`running` / `done` / `failed`）、失敗の理由（`limit-exceeded` / `rebuild-required` / `error`）、`runId` を記録の ID に使うことを変えたとき → `countUnfinished` の数え方と履歴の表示を確かめる
- growi-vault-page-placement が、範囲のページ数が `maxPages` を超えたときの vault-manager の扱い（`limit-exceeded` の失敗）を変えたとき → 受付ゲートの上限判定と、断りの文言の案内を確かめる
- growi-vault-page-placement の要件 8.6（一般ユーザーに読めないページの存在や数を返さない。ページ数の上限で受け付けたか断ったかの違いは除く）が変わったとき → 範囲のページ数の上限の判定（読めない配下も数える）と、一般ユーザーへの応答に `descendantCount` を含めないことを確かめる
- growi-vault-page-placement の research.md の Decision P14 の起点の確認の規則（閲覧権で探す、「リンクを知っている人だけ」を除く、空のページを含む）が変わったとき → `reconcile-target.ts` の条件を合わせる
- growi-vault-page-placement の作り直しの優先（作り直しの指示がそれより前の再同期を失敗にする）が変わったとき → 要件 4.2 の指し先と、履歴の失敗の表示を確かめる
- GROWI 本体の `generateGrantCondition` の引数の意味や `pages.descendantCount` の意味が変わったとき → 起点の確認と範囲のページ数の上限を確かめる

---

## アーキテクチャ

### Existing Architecture Analysis

| 既存資産 | 役割 | 本 spec での扱い |
|----------|------|------------------|
| `vault_instructions` と `writeInstruction`（growi-vault-page-placement） | apps/app から vault-manager への指示の列 | 受け付けた再同期の `reconcile` の指示を書く |
| `vault_reconcile_runs`（growi-vault-page-placement の vault-manager が書く） | 突合の記録 | 読むだけ。同時実行数の数え方と履歴に使う |
| bootstrapper（growi-vault-resilience） | bootstrap の状態 | `getResilienceStatus().bootstrap.state` を読むだけ |
| `Page.generateGrantCondition` | ページの閲覧の条件 | 一般ユーザーの起点の確認に使う |
| `resolveGroupIds`（`reader-identity.ts`） | 内部・外部の所属グループを引く | 一般ユーザーの起点の確認に使う |
| `loginRequiredFactory` / `adminRequiredFactory` | web セッション認証 | API の保護に使う |
| `VaultAdminSettings.tsx` | Vault の管理画面 | 再同期の節を持つ |
| ページツリーの `usePageItemControl`、`GrowiContextualSubNavigation` | ページの操作のメニュー | 再同期の入口を持つ |

### Architecture Pattern & Boundary Map

採用パターン: **受付ゲートで判定し、指示を書いて応答する**。apps/app は再同期の作業を持たず、判定と指示の書き込みと記録だけを行う。範囲の突合は vault-manager が指示を処理するときに行う。

```mermaid
graph TB
    subgraph Trigger [起動の入口]
        AdminUI[admin UI reconcile section]
        PageTreeBtn[PageTree item action]
        SubNavBtn[GrowiContextualSubNavigation menu]
    end

    subgraph Routes [apps app routes]
        AdminRoute[admin POST reconcile]
        UserRoute[user POST page reconcile]
        HistoryRoute[admin GET reconcile history]
    end

    subgraph Reconcile [services reconcile]
        Service[VaultReconcileService]
        Target[ReconcileTargetFinder]
        HistoryStore[HistoryStore]
    end

    subgraph Shared [他の spec の部品]
        Writer[writeInstruction]
        Groups[resolveGroupIds]
        ResStatus[bootstrapper getResilienceStatus]
        Audit[createActivity]
    end

    subgraph Mongo [MongoDB]
        Pages[(pages)]
        Instr[(vault_instructions)]
        ReconcileLog[(vault_reconcile_log)]
        Runs[(vault_reconcile_runs)]
    end

    Manager[vault-manager ReconcileRunner]

    AdminUI --> AdminRoute
    AdminUI --> HistoryRoute
    PageTreeBtn --> UserRoute
    SubNavBtn --> UserRoute
    AdminRoute --> Service
    UserRoute --> Service
    HistoryRoute --> Service
    Service --> ResStatus
    Service --> Target
    Target --> Groups
    Target --> Pages
    Service --> HistoryStore
    Service --> Writer
    Service --> Audit
    Writer --> Instr
    HistoryStore --> ReconcileLog
    HistoryStore --> Runs
    HistoryStore --> Instr
    Instr --> Manager
    Manager --> Runs
```

**Architecture Integration**:
- 受付ゲートは同期で判定し、受け付けたら reconcileId を返す（要件 1.3）。範囲のページ数は起点のページの `descendantCount` で判定し、`countDocuments` のような全件を数える query を使わない（要件 6.2）。
- reconcileId は受け付けの記録の ID であり、`reconcile` の指示の `runId` でもある。履歴と同時実行数の数え方は、この ID で受け付けの記録と突合の記録と処理待ちの指示を結ぶ。
- 同時実行数は DB から数えるので、apps/app を再起動しても、複数台で動かしても数え方が変わらない（growi-vault-page-placement の Decision P15）。
- 既存のパターン（factory と依存の注入、`configManager.getConfig`、apiv3 のエラー形式、SWR）に従う。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend / Services | Node.js / TypeScript（既存） | 受付ゲート、起点の確認、履歴 | 新規依存なし |
| Data / Storage | MongoDB（既存 mongoose） | `vault_reconcile_log` の読み書き、`vault_reconcile_runs` と `vault_instructions` の読み取り、`pages` の読み取り | |
| Frontend | React + reactstrap（既存） | 管理画面の節、起動のモーダル、履歴の表、メニューの項目 | |
| Config | `configManager`（既存） | `app:vaultReconcile*` | `defineConfig` のパターン |
| Messaging | `vault_instructions`（既存） | `reconcile` の指示の書き込み | 指示の形は growi-vault-page-placement |
| i18n | next-i18next（既存） | 断りの理由ごとの文言 | `growi-vault.reconcile.*` |

---

## File Structure Plan

### Directory Structure

```
apps/app/src/features/growi-vault/
├── server/
│   ├── services/reconcile/
│   │   ├── index.ts                      # barrel: createVaultReconcileService, createHistoryStore, createReconcileTargetFinder と型
│   │   ├── reconcile-service.ts          # 受付ゲート
│   │   ├── reconcile-target.ts           # 起点のページを 1 件探す
│   │   ├── reconcile-history-store.ts    # 受け付けの記録、終わっていない数、履歴
│   │   └── __tests__/
│   │       └── reconcile-flow.exclusive.integ.ts
│   ├── models/
│   │   └── vault-reconcile-log.ts        # 受け付けの記録
│   └── routes/
│       ├── vault-admin.ts                # POST /vault/reconcile、GET /vault/reconcile-history
│       ├── vault-page.ts                 # POST /vault/page/reconcile
│       ├── reconcile-rejection.ts        # 断りの理由 → HTTP status
│       └── __tests__/
│           ├── vault-admin-reconcile.spec.ts
│           └── vault-page-reconcile.spec.ts
└── client/
    ├── admin/VaultAdminSettings.tsx      # 再同期の節
    └── components/
        ├── ReconcileTriggerModal.tsx     # 範囲の種類とパスを選んで送る
        ├── ReconcileHistoryTable.tsx     # 管理者用の履歴の表
        └── PageReconcileMenuItem.tsx     # メニューの項目
```

### Modified Files

- `apps/app/src/features/growi-vault/server/index.ts` — bootstrapper の初期化のあとに `createVaultReconcileService` を組み立て、終了時に `stop()` を呼ぶ。
- `apps/app/src/client/components/Sidebar/PageTreeItem/use-page-item-control.tsx` — メニューに `PageReconcileMenuItem` を足し、`ReconcileTriggerModal`（`/vault/page/reconcile`）をメニューの外に置く。
- `apps/app/src/client/components/Navbar/GrowiContextualSubNavigation.tsx` — 同じく入口とモーダルを置く。
- `apps/app/src/interfaces/activity.ts` — `ACTION_VAULT_RECONCILE_REJECTED`。
- `apps/app/src/server/service/config-manager/config-definition.ts` — `app:vaultReconcile*` の 7 つの設定。
- `apps/app/public/static/locales/*/commons.json` — `growi-vault.reconcile.*`（起動のモーダルと断りの文言）。
- `apps/app/public/static/locales/*/admin.json` — `growi-vault.admin-settings.reconcile-admin.*`（管理画面の節の見出しと説明）。

---

## System Flows

### 受付ゲート

```mermaid
flowchart TB
    Req[POST reconcile] --> Shape{targetType と targetPath の形}
    Shape -- 不正 --> R400[invalid-target 400]
    Shape -- 正しい --> Boot{RejectWhenBootstrapNotDone かつ bootstrap が done でない}
    Boot -- はい --> R409[bootstrap-not-done 409]
    Boot -- いいえ --> Target{起点のページが見つかる}
    Target -- いいえ --> R400
    Target -- はい --> Count{1 + descendantCount が役割の上限を超える}
    Count -- はい --> R422[page-count-exceeds 422 と受け付けの記録と監査]
    Count -- いいえ --> Conc{終わっていない数が上限以上}
    Conc -- はい --> R429[concurrency-limit 429 と受け付けの記録と監査]
    Conc -- いいえ --> Write{reconcile の指示を書けた}
    Write -- いいえ --> R503[instruction-write-failed 503 と監査]
    Write -- はい --> Rec[受け付けの記録を書く]
    Rec --> A202[202 と reconcileId]
```

**Key Decisions**:
- 判定は上の順で行い、最初に当たった断りを返す。
- `invalid-target` と `bootstrap-not-done` は、受け付けの記録も監査ログも残さない（要件 2.7）。範囲のページ数と同時実行数の断りは、断りの理由を持つ受け付けの記録と監査ログを残す。指示の書き込みの失敗は、監査ログだけを残す。
- 指示を書いてから受け付けの記録を書く。指示を書けなかった要求が、履歴に受け付けとして残らないようにするため。
- 同時実行数は、受け付けの時点で数えてから指示と記録を書くので、同じ利用者の要求が並行して届くと、両方が上限の確認を通りうる（ゆるい上限。growi-vault-page-placement の research.md の「P15 の補足」）。

### 受け付けたあと

受け付けた再同期の突合は vault-manager が行う（growi-vault-page-placement の design.md の「突合と作り直し」と ReconcileRunner）。apps/app の側で動く処理は無く、履歴は表示のたびに突合の記録を読む。

---

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 管理者: `/admin/vault` から起動 | VaultAdminSettings, ReconcileTriggerModal, ReconcileService, POST `/vault/reconcile` | API + Service | 受付ゲート |
| 1.2 | 一般ユーザー: ページツリー / サブナビゲーションから起動 | PageReconcileMenuItem, ReconcileTriggerModal, ReconcileService, POST `/vault/page/reconcile` | API + Service | 同上 |
| 1.3 | reconcileId を返し、突合を待たない | ReconcileService | Service contract | 同上 |
| 1.4 | 範囲は page / sub-tree の 2 種類 | ReconcileService（`isTargetType`） | Service contract | 同上 |
| 1.5 | 無効な target → 400 | ReconcileService, ReconcileTargetFinder, reconcile-rejection | error envelope | 同上 |
| 2.1 | web セッション認証 | route middleware | middleware chain | — |
| 2.2 | 管理者はどのページも起点にできる | ReconcileTargetFinder | Service contract | 同上 |
| 2.3 | 一般ユーザーは閲覧できるページだけを起点にできる | ReconcileTargetFinder | Service contract | 同上 |
| 2.4 | — | growi-vault-page-placement（要件 8.2） | — | — |
| 2.5 | 起点の確認は受付の時点 | ReconcileService | timing contract | 同上 |
| 2.6 | — | growi-vault-page-placement（要件 8.2） | — | — |
| 2.7 | 起点にできないページは存在しないページと同じ応答 | ReconcileTargetFinder, ReconcileService | error envelope | 同上 |
| 3.1–3.9 | — | growi-vault-page-placement（要件 1・2、8.1〜8.3、8.5） | — | — |
| 4.1 | — | growi-vault-page-placement（要件 2.3・2.7） | — | — |
| 4.2 | — | growi-vault-page-placement（要件 7.1、InstructionProcessor の作り直しの優先） | — | — |
| 4.3 | bootstrap の状態遷移に介入しない | （Out of Boundary） | — | — |
| 4.4 | bootstrap が done でなければ既定で断る | ReconcileService + `app:vaultReconcileRejectWhenBootstrapNotDone` | Service contract | 受付ゲート |
| 4.5 | — | growi-vault-page-placement（要件 2.3・2.7） | — | — |
| 5.1 | 受け付けの記録と突合の記録を合わせた履歴 | HistoryStore, `vault_reconcile_log` | data model | — |
| 5.2 | 管理画面の履歴 | VaultAdminSettings, ReconcileHistoryTable, GET `/vault/reconcile-history` | API + UI | — |
| 5.3 | 管理画面の起動の操作 | VaultAdminSettings, ReconcileTriggerModal | UI | — |
| 5.4 | 開始・完了・失敗は履歴で見せる | HistoryStore | — | — |
| 5.5 | 失敗とその理由を履歴に出す | HistoryStore | data model | — |
| 5.6 | 履歴は管理者だけ | route auth（adminRequiredFactory） | middleware | — |
| 6.1 | 役割ごとのページ数の上限 | ReconcileService + config | Service contract | 受付ゲート |
| 6.2 | `descendantCount` で判定し、全件を数えない | ReconcileService, ReconcileTargetFinder | Service contract | 同上 |
| 6.3 | 一般ユーザーの上限超え → 範囲を絞るか管理者に頼む | ReconcileService + i18n | error envelope | 同上 |
| 6.4 | 管理者の上限超え → 範囲を絞るか作り直す | 同上 | 同上 | 同上 |
| 6.5 | 自動分割しない | ReconcileService | Service contract | — |
| 6.6 | 利用者ごとの同時実行数（既定 1） | ReconcileService, HistoryStore.countUnfinished | Service contract | 同上 |
| 6.7 | システム全体の同時実行数（既定 3） | 同上 | 同上 | 同上 |
| 6.8 | 同時実行数の断り → 終わってから再試行 | ReconcileService + i18n | error envelope | 同上 |
| 6.9 | 断りの監査ログ | ReconcileService + activity.ts | audit log contract | 同上 |
| 6.10 | 受付ゲートの p99 ≤ 200ms | ReconcileService | non-functional target | — |
| 6.11 | — | growi-vault-page-placement（ReconcileRunner） | — | — |
| 7.1 | vault-manager の冪等性を壊さない | （依存） | — | — |
| 7.2 | at-least-once を壊さない | （依存） | — | — |
| 7.3 | bootstrap の状態機械を変えない | （Out of Boundary） | — | — |
| 7.4 | PAT 認証と所属グループの引き方を変えない | （Out of Boundary、依存として使う） | — | — |
| 7.5 | 指示の形を定めない | ReconcileService（`reconcile` を書くだけ） | — | — |
| 7.6 | vault-manager は 1 台 | （前提） | — | — |
| 7.7 | 他の spec の契約を参照するだけ | （この文書の書き方） | — | — |
| 7.8 | 読み取り専用の公開面 | （Out of Boundary） | — | — |

---

## Design Decisions

将来 refactor 時に押さえるべき設計判断と、却下した代替案。

### Decision: Reconcile orchestrator は resilience drift-detector pattern を独立に流用

- **現在**: この判断の仕組みは無い。範囲の突合は vault-manager の ReconcileRunner が行い、growi-vault-page-placement の research.md の Decision P1 と P14（と Synthesis Outcomes の Simplification）が置き換えた。
- **Context**: reconcile は `pageModel.find(query).cursor()` で stream → namespace 計算 → `bulk-upsert` 発行という I/O pattern を持ち、これは resilience の drift-detector とほぼ同じ。
- **Rejected**:
  1. drift-detector 内部を library 化して共有 — 過剰な抽象化。watermark 更新 / `bootstrapState !== 'done'` 早期 return 等は drift-detector 固有の責務
  2. drift-detector の private 関数を export して再利用 — barrel 設計原則違反、internal 詳細の漏洩
- **Selected**: 両 component は同 pattern を **independent** に実装。pure な page→namespace 計算のみ共有、instruction 発行は両者が独立に `VaultInstruction.create` を呼ぶ。
- **Rationale**: drift-detector は「watermark sweep + observability」、reconcile orchestrator は「target-bounded sweep + user-triggered」と異なる責務に閉じる。同 pattern 2 箇所の duplication は spec boundary 維持コストより低い。

### Decision: Concurrency 制御は in-memory counter + MongoDB log で実装

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P15 が置き換えた（同時実行数は受け付けの時点で DB から数える）。
- **Context**: per-user + system-wide 同時実行上限の強制（要件 6.6 / 6.7）。
- **Rejected**:
  1. Redis lease — 分散環境前提、GROWI に Redis 依存を追加するコスト大
  2. MongoDB atomic counter doc — race 制御は可能だが、in-memory より overhead 大
- **Selected**: in-memory `Map<userId, count>` + system-wide active counter（Node.js single-thread の atomic 性に依存）。`vault_reconcile_log` は user-visible history の persist 専用で、concurrency 判定の source of truth ではない。

### Decision: Reject reason は enum 値で API 返却、UI 側で i18n key 解決

- **Context**: 断るときの案内（「範囲を絞る or 管理者に頼む」「範囲を絞る or 作り直す」）の表示（要件 6.3 / 6.4）。
- **Rejected**: サーバー側で i18n した文言を返す — locale の解決をサーバーに持たせることになり、既存の REST API のパターンと合わない。
- **Selected**: apiv3 のエラー形式で、断りの理由をエラーの code として返し、`ReconcileSubmitResult`（理由、`roleLimit`、管理者には `descendantCount`）を args に載せる。UI は `growi-vault.reconcile.rejected.<reason>` の i18n key で文言を出す。
- **Rationale**: API は値だけを返し、表示は UI が持つという既存の GROWI のパターンに合う。

### Decision: `bootstrapState !== 'done'` の reject は default 有効、env override 可能

- **Context**: 要件 4.4 で「拒否を default とする」と明示。一方で bootstrap の再試行が長引いている間も再同期を試したい運用ニーズもありうる。
- **Selected**: `app:vaultReconcileRejectWhenBootstrapNotDone`（`VAULT_RECONCILE_REJECT_WHEN_BOOTSTRAP_NOT_DONE`）、default `true`。`false` のときは bootstrap の状態によらず受け付ける。
- **Trade-off**: 作り直しの途中で受け付けた再同期は、作り直しの指示より前に書かれていれば作り直しに置き換えられて失敗として終わり、後に書かれていれば作り直しのあとに処理される（growi-vault-page-placement の要件 7.1 と design.md の InstructionProcessor の「作り直しの優先」）。管理画面には、この設定が `false` であることを出していない。

### Decision: Reconcile history は `vault_reconcile_log` 専用 collection に永続化

- **現在**: `vault_reconcile_log` は受け付けの記録（誰が、どこを、runId）だけを持ち、突合の状態と件数は vault-manager の `vault_reconcile_runs` にある（growi-vault-page-placement の research.md の Decision Updates の「P1 を改める」と Decision P16）。保存期間は model の定数（30 日）で決まり、`app:vaultReconcileHistoryRetentionDays` は読まれていない。
- **Context**: 要件 5.1 で再同期の履歴の永続化が必要。
- **Rejected**:
  1. `vault_sync_state` singleton 拡張 — singleton doc 肥大化、N 件管理困難
  2. `activities` collection（既存 audit log）に統合 — audit log は append-only event 記録に特化しており、履歴の表示に向かない
- **Selected**: 新規 `vault_reconcile_log` collection、TTL index を `triggeredAt` に張る。
- **Caveat**: TTL の `expireAfterSeconds` は index の作成時に固定される。値を変えるときは `collMod` か index の作り直しが要る。

## Risks & Mitigations

- **R1: 大量の再同期による負荷** — 利用者ごと同時 1、システム全体同時 3（既定）、1 回あたりのページ数の上限 1000（既定）。vault-manager は指示を 1 件ずつ処理し、各突合は `maxPages` で抑えられる。緊急時のために、管理者はシステム全体の上限を外せる（`app:vaultReconcileAdminBypassCapacityLimit`、既定 `false`。利用者ごとの上限は外れない）。
- **R2: 同時実行数のゆるい上限** — 同じ利用者の要求が並行して届くと、両方が上限の確認を通りうる。排他の仕組みは足さない（growi-vault-page-placement の research.md の「P15 の補足」）。
- **R3: 一般ユーザーが上限超えの断りで状況をつかめない** — 断りの応答に `roleLimit` を含める。読めない配下の数が分かってしまうので、一般ユーザーには `descendantCount` を返さない（growi-vault-page-placement の要件 8.6）。
- **R4: `descendantCount` が実際の配下の数とずれる** — 受付ゲートの見積もりが少なすぎても、vault-manager が範囲のページ数を `maxPages` と比べて超えたら突合を失敗にする（growi-vault-page-placement）。

---

## Components and Interfaces

### Summary

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| VaultReconcileService | services/reconcile | 受付ゲート、指示の書き込み、受け付けの記録、断りの監査ログ | 1.1–1.5, 2.5, 4.4, 6.1–6.10, 7.5 | ReconcileTargetFinder (P0), HistoryStore (P0), writeInstruction (P0), bootstrapper (P0), createActivity (P1) | Service |
| ReconcileTargetFinder | services/reconcile | 起点のページを 1 件探す | 2.2, 2.3, 2.7, 6.2 | Page model (P0), resolveGroupIds (P0) | Service |
| HistoryStore | services/reconcile | 受け付けの記録、終わっていない数、履歴 | 5.1, 5.4, 5.5, 6.6, 6.7 | vault_reconcile_log (P0), vault_reconcile_runs (P0), vault_instructions (P0) | Service, State |
| VaultReconcileLog | models | 受け付けの記録の schema | 5.1 | mongoose (P0) | State |
| Admin Route Handler | routes/vault-admin | 管理者の起動と履歴 | 1.1, 5.2, 5.6 | VaultReconcileService (P0) | API |
| User Route Handler | routes/vault-page | 一般ユーザーの起動 | 1.2, 2.1 | VaultReconcileService (P0) | API |
| VaultAdminSettings Reconcile Section | client/admin | 起動の操作と履歴の表 | 5.2, 5.3 | apiv3Get/Post, ReconcileHistoryTable (P1), ReconcileTriggerModal (P1) | UI |
| PageReconcileMenuItem | client/components | ページツリーとサブナビゲーションの入口 | 1.2 | ReconcileTriggerModal (P1) | UI |

### services/reconcile

#### VaultReconcileService

| Field | Detail |
|-------|--------|
| Intent | 要求を受付ゲートに通し、受け付けたら `reconcile` の指示と受け付けの記録を書いて reconcileId を返す。断るときは理由を返す |
| Requirements | 1.1, 1.2, 1.3, 1.4, 1.5, 2.5, 4.4, 6.1–6.10, 7.5 |

```typescript
export interface ReconcileRequest {
  readonly targetType: ReconcileTargetType; // 'page' | 'sub-tree'
  readonly targetPath: string;
  readonly triggeredBy: { readonly userId: string; readonly isAdmin: boolean };
}

export type ReconcileRejectReason =
  | 'invalid-target'
  | 'bootstrap-not-done'
  | 'page-count-exceeds-user-limit'
  | 'page-count-exceeds-admin-limit'
  | 'user-concurrency-limit'
  | 'system-concurrency-limit'
  | 'instruction-write-failed';

/** `descendantCount` is present for admins only. */
export type ReconcileSubmitResult =
  | { readonly status: 'accepted'; readonly reconcileId: string; readonly descendantCount?: number }
  | {
      readonly status: 'rejected';
      readonly reason: ReconcileRejectReason;
      readonly descendantCount?: number;
      readonly roleLimit?: number;
    };

export interface VaultReconcileService {
  submit(request: ReconcileRequest): Promise<ReconcileSubmitResult>;
  listHistory(opts: { limit?: number; offset?: number }): Promise<readonly ReconcileLogEntry[]>;
  stop(): Promise<void>;
}

export interface VaultReconcileServiceDeps {
  targetFinder: ReconcileTargetFinder;
  historyStore: HistoryStore;
  writeInstruction: (instruction: VaultInstruction) => Promise<boolean>;
  resilienceLayer: { getStatus(): Promise<{ bootstrap: { state: string } }> };
  configManager: ReconcileConfigManager;
  createActivity?: CreateActivity;
}
```

**受付ゲートの順序**（System Flows の図と同じ）:
1. `targetType` が `page` / `sub-tree` でない、または `targetPath` が文字列でない → `invalid-target`
2. `app:vaultReconcileRejectWhenBootstrapNotDone` が `true` で、`bootstrap.state` が `done` でない → `bootstrap-not-done`
3. `findReconcilableTarget` が `null`（パスにページが無い、または一般ユーザーが起点にできない）→ `invalid-target`
4. `plannedPageCount = targetType === 'page' ? 1 : 1 + descendantCount` が役割の上限（`app:vaultReconcileMaxPagesPerUserRequest` / `...PerAdminRequest`）を超える → `page-count-exceeds-user-limit` / `page-count-exceeds-admin-limit`
5. `countUnfinished(userId)` の `byUser` が `app:vaultReconcileMaxConcurrentPerUser` 以上 → `user-concurrency-limit`。`total` が `app:vaultReconcileMaxConcurrentSystem` 以上 → `system-concurrency-limit`（管理者で `app:vaultReconcileAdminBypassCapacityLimit` が `true` のときは、システム全体の比較をしない）
6. `writeInstruction({ op: 'reconcile', payload: { runId: reconcileId, scope, maxPages: 役割の上限 } })`。`scope` は `page` なら `{ kind: 'page', pagePath }`、`sub-tree` なら `{ kind: 'subtree', pagePath }`。`false` が返ったら `instruction-write-failed`（指示の書き込みとそのやり直しは growi-vault-page-placement の InstructionWriter）
7. 受け付けの記録（`rejectReason: null`）を書き、`accepted` を返す

- reconcileId は `crypto.randomUUID()`。
- 手順 4・5 の断りは、断りの理由を持つ受け付けの記録を書き、監査ログ（`vault.reconcile.rejected`）を呼ぶ。手順 6 の断りは監査ログだけを呼ぶ。手順 1〜3 の断りは何も残さない。
- 一般ユーザーへの応答には `descendantCount` を含めない（growi-vault-page-placement の要件 8.6）。

#### ReconcileTargetFinder（`reconcile-target.ts`）

| Field | Detail |
|-------|--------|
| Intent | 再同期の起点のページを 1 件探す。見つからないときと、一般ユーザーが起点にできないときは同じく `null` を返す |
| Requirements | 2.2, 2.3, 2.7, 6.2 |

```typescript
export interface ReconcileTarget {
  readonly descendantCount: number;
}

export interface ReconcileTargetFinder {
  findReconcilableTarget(targetPath: string, userId: string, isAdmin: boolean): Promise<ReconcileTarget | null>;
}

export function createReconcileTargetFinder(deps: { pageModel: ReconcileTargetPageModel }): ReconcileTargetFinder;
```

- 管理者: `{ path: targetPath }` で `findOne`。
- 一般ユーザー: `resolveGroupIds(userId)` で所属グループを引き、`{ path: targetPath }` と `generateGrantCondition({ _id: userId }, groupIds, false, false, false)` の AND で `findOne`。公開、本人だけ・特定のユーザーに含まれるページ、所属グループのページが見つかる。「リンクを知っている人だけ」のページは見つからない。空のページは除かない。
- projection は `descendantCount` だけ。`descendantCount` が無いページは 0 として返す。
- パスは完全一致で探す。空文字や GROWI のパスの形でない値は、ページが見つからないので `invalid-target` になる（要件 1.5）。

#### HistoryStore（`reconcile-history-store.ts`）

| Field | Detail |
|-------|--------|
| Intent | 受け付けの記録を書き、終わっていない再同期を数え、受け付けの記録に突合の記録を合わせた履歴を返す |
| Requirements | 5.1, 5.4, 5.5, 6.6, 6.7 |

```typescript
export interface ReconcileAcceptanceRecord {
  readonly reconcileId: string;
  readonly triggeredBy: { readonly userId: string; readonly isAdmin: boolean };
  readonly targetType: ReconcileTargetType;
  readonly targetPath: string;
  readonly descendantCount: number;
  readonly rejectReason: ReconcileRejectReason | null;
  readonly triggeredAt: Date;
}

export interface ReconcileLogEntry {
  readonly reconcileId: string;
  readonly triggeredBy: { userId: string; isAdmin: boolean };
  readonly targetType: ReconcileTargetType;
  readonly targetPath: string;
  readonly descendantCount: number | null;
  readonly processedCount: number;
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'rejected';
  readonly rejectReason?: ReconcileRejectReason;
  readonly triggeredAt: Date;
  readonly startedAt?: Date;
  readonly completedAt?: Date;
  readonly lastError?: string;
}

export interface HistoryStore {
  create(record: ReconcileAcceptanceRecord): Promise<void>;
  countUnfinished(userId: string): Promise<{ readonly byUser: number; readonly total: number }>;
  listRecent(opts: { limit: number; offset?: number }): Promise<readonly ReconcileLogEntry[]>; // newest first
}
```

**`countUnfinished`**: `vault_reconcile_runs` の `running` の記録の ID と、`vault_instructions` で処理待ちの `reconcile` の指示の runId を集め、そのうち `vault_reconcile_log` に断りの理由を持たない受け付けの記録があるものを数える（全体と、その利用者の分）。受け付けの記録を持たない突合（定期の全件の突合など）は数えない。何を終わっていないと数えるかは growi-vault-page-placement の research.md の Decision P15 が決める。

**`listRecent`**: `triggeredAt` と `_id` の新しい順に受け付けの記録を読み、受け付けた行の ID で突合の記録と処理待ちの指示を引いて、行ごとに次のとおり表示する。

| 受け付けの記録 / 突合の記録 | status | processedCount | 時刻 / lastError |
|------------------------------|--------|----------------|------------------|
| 断りの理由あり | `rejected` | 0 | — |
| 突合の記録なし、指示が処理待ち | `pending` | 0 | — |
| 突合の記録なし、指示も処理待ちでない | `failed` | 0 | `lastError: 'not-started'` |
| 突合の記録 `running` | `running` | `placedPageCount` | `startedAt` |
| 突合の記録 `done` | `completed` | `placedPageCount` | `startedAt`、`completedAt` |
| 突合の記録 `failed` | `failed` | `placedPageCount` | `startedAt`、`completedAt`、`lastError` は失敗の理由（`error` ならその文、それ以外は `limit-exceeded` などの種類） |

突合の記録が無く、受け付けの記録が実行の欄（`status`、`processedCount`、`startedAt`、`completedAt`、`lastError`）を持つ古い形の行は、記録された値のとおりに表示する。終わっていない値の行は `failed`（`process-restarted`）として表示する。

### routes

#### Admin Route Handler — `vault-admin.ts`

| Field | Detail |
|-------|--------|
| Intent | 管理者の起動と履歴。`loginRequiredFactory` と `adminRequiredFactory` で保護する |
| Requirements | 1.1, 5.2, 5.6 |

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| POST | `/_api/v3/vault/reconcile` | `{ targetType: 'page' \| 'sub-tree', targetPath: string }` | 202 `{ ok: true, data: ReconcileSubmitResult }` | 400, 409, 422, 429, 503（断りの理由）, 500 |
| GET | `/_api/v3/vault/reconcile-history` | query: `limit`（既定 20）, `offset` | `{ ok: true, data: { entries: ReconcileLogEntry[], total: number } }`（`total` は返した行の数） | 500 |

#### User Route Handler — `vault-page.ts`

| Field | Detail |
|-------|--------|
| Intent | 一般ユーザーの起動。`loginRequiredFactory` だけで保護し、`isAdmin: false` で `submit` を呼ぶ |
| Requirements | 1.2, 2.1 |

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| POST | `/_api/v3/vault/page/reconcile` | `{ targetType: 'page' \| 'sub-tree', targetPath: string }` | 202 `{ ok: true, data: ReconcileSubmitResult }` | 400, 409, 422, 429, 503（断りの理由）, 500 |

- 断りは `reconcile-rejection.ts` の `respondReconcileRejected` が apiv3 のエラー形式で返す。エラーの code は断りの理由で、args に `ReconcileSubmitResult` を載せる。HTTP status は Error Handling の表のとおり。

### client

#### VaultAdminSettings Reconcile Section

管理画面の 1 節。起動ボタンで `ReconcileTriggerModal`（`/vault/reconcile`）を開き、`ReconcileHistoryTable` に `/vault/reconcile-history` を SWR で 5 秒ごとに読み直して表示する。受け付けたら履歴を `mutate` する。

#### ReconcileTriggerModal

範囲の種類（ページだけ / ページと配下）とパスを選んで送る。断られたら `growi-vault.reconcile.rejected.<reason>`（理由が読めないときは `request-failed`）の文言を、受け付けたら `growi-vault.reconcile.accepted.message` を出す。管理者用と一般ユーザー用で送り先だけが違う。

#### ReconcileHistoryTable

列は受付時刻 / 起動ユーザー / 範囲の種類 / パス / 反映したページ数 / 状態 / 完了時刻 / 最後のエラー。

#### PageReconcileMenuItem

ページツリーとサブナビゲーションのメニューの項目。押すと親が持つ `ReconcileTriggerModal`（`/vault/page/reconcile`）を開く。メニューが閉じてもモーダルが消えないよう、モーダルはメニューの外に置く。

---

## Data Models

### Domain Model

| Aggregate | Root entity | Owned entities | Invariants |
|-----------|-------------|----------------|------------|
| Reconcile Acceptance | `vault_reconcile_log` の 1 行（reconcileId） | — | 受け付けた行の reconcileId は `reconcile` の指示の runId と、突合の記録の `_id` に等しい。断った行は指示を持たない |

### Logical Data Model

`vault_reconcile_log` collection:

| Field | Type | Index | Notes |
|-------|------|-------|-------|
| `_id` | ObjectId | — | mongoose default |
| `reconcileId` | string (UUID) | unique | submit 時に発行。受け付けた行では `reconcile` の指示の runId |
| `triggeredAt` | Date | TTL（30 日、model の定数 `RECONCILE_LOG_TTL_SECONDS`） | 受付時刻 |
| `triggeredBy.userId` | ObjectId | `{ 'triggeredBy.userId': 1, triggeredAt: -1 }` | 起動した利用者 |
| `triggeredBy.isAdmin` | boolean | — | 起動時点で管理者だったか |
| `targetType` | 'page' \| 'sub-tree' | — | |
| `targetPath` | string | — | 起点のパス |
| `descendantCount` | number \| null | — | 受付時点の起点のページの `descendantCount`。`null` は古い形の行だけ |
| `rejectReason` | string \| null | — | 受け付けた行は `null` |

突合の状態、反映したページ数、時刻、失敗の理由は `vault_reconcile_runs`（growi-vault-page-placement）にあり、この collection には書かない。

### Data Contracts & Integration

- `vault_instructions` への書き込み: `reconcile` の指示だけ（形は growi-vault-page-placement の `vault-instruction.ts`）。
- `vault_reconcile_runs` と `vault_instructions` の処理待ちの指示は読むだけ。
- `vault_reconcile_log` は apps/app のこの spec だけが読み書きする。

---

## Audit Events

`apps/app/src/interfaces/activity.ts` の `ACTION_VAULT_RECONCILE_REJECTED = 'vault.reconcile.rejected'`。

Emission point:
- `ReconcileService.submit` は、依存に `createActivity` を受け取ったとき、範囲のページ数の上限・同時実行数の上限・指示の書き込みの失敗で断るたびに `vault.reconcile.rejected` を呼ぶ。data は `{ reconcileId, reason }` で、ページ数の断りには `descendantCount` と `roleLimit` を足す。
- 受け付けた再同期の開始・完了・失敗は監査ログに出さない。突合の記録に残り、管理画面の履歴に出る（要件 5.4）。

---

## Error Handling

### Error Strategy

| 断りの理由 | HTTP | 記録 | 利用者への案内（i18n） |
|------------|------|------|------------------------|
| `invalid-target` | 400 | なし | target のパスが無効 |
| `bootstrap-not-done` | 409 | なし | bootstrap が終わってから再試行 |
| `page-count-exceeds-user-limit` | 422 | 受け付けの記録 + 監査ログ | 範囲を絞るか、管理者に頼む |
| `page-count-exceeds-admin-limit` | 422 | 受け付けの記録 + 監査ログ | 範囲を絞るか、`VAULT_BOOTSTRAP_ON_START=force` で作り直す |
| `user-concurrency-limit` | 429 | 受け付けの記録 + 監査ログ | 進行中の再同期が終わってから再試行 |
| `system-concurrency-limit` | 429 | 受け付けの記録 + 監査ログ | いずれかの再同期が終わってから再試行 |
| `instruction-write-failed` | 503 | 監査ログ | しばらくしてから再試行 |

- 予期しない例外は 500 を返し、サーバーのログに残す。
- 受け付けた再同期の突合の失敗（`limit-exceeded`、作り直しによる置き換え、そのほかのエラー）は vault-manager が突合の記録に書き、履歴に出る（growi-vault-page-placement の Error Strategy と ReconcileRunner）。

### Monitoring

- 断りは監査ログ（`createActivity` を受け取ったとき）と、上限による断りは履歴の `rejected` の行で確かめる。
- 受け付けた再同期の失敗は、履歴の `failed` の行と `lastError` で確かめる。

---

## Security Considerations

- 認証は GROWI の web セッション（`loginRequiredFactory` / `adminRequiredFactory`）。PAT は使わない。
- 一般ユーザーは、閲覧できるページ（「リンクを知っている人だけ」を除く）だけを起点にできる。起点にできないページは存在しないページと同じ `invalid-target` で断り、履歴にも残さない（要件 2.3・2.7）。
- 反映は範囲の中のページを利用者の権限によらず DB の記録に合わせるだけなので、利用者が読める namespace は広がらない（growi-vault-page-placement の要件 8.3）。
- 一般ユーザーへの応答には `descendantCount` を含めない。範囲のページ数の上限で受け付けたか断ったかの違いからは、読めない配下が上限を超えるほどあることが分かりうる（growi-vault-page-placement の要件 8.6 の例外）。
- 起点は `findOne` のパスの完全一致で探すので、パスを正規表現として使わない。

---

## Performance & Scalability

**受付ゲート**（目標: p99 ≤ 200ms、要件 6.10）。DB の読み書きは次のとおり。

- bootstrap の状態の読み出し（`app:vaultReconcileRejectWhenBootstrapNotDone` が `true` のとき）
- 一般ユーザーだけ: `resolveGroupIds`（所属グループ）
- 起点のページの `findOne`（`path` の index）
- `countUnfinished`: `running` の突合の記録、処理待ちの `reconcile` の指示、その ID の `vault_reconcile_log`
- `writeInstruction`（失敗したら 1 回やり直す）と、受け付けの記録の insert

範囲のページ数の判定に `countDocuments` は使わない（要件 6.2）。

**受け付けたあと**: apps/app で動く処理は無い。突合の時間と負荷は growi-vault-page-placement が持つ（vault-manager は指示を 1 件ずつ処理し、範囲を区切りごとに進める）。

**履歴**: 1 画面の行数（既定 20）ぶんの受け付けの記録と、その ID の突合の記録と処理待ちの指示を読む。

**保存期間**: `vault_reconcile_log` は `triggeredAt` の TTL index（30 日）で消える。

---

## Supporting References

- `.kiro/specs/growi-vault-page-placement/requirements.md` — 要件 8（手動の再同期）、要件 2・6・7
- `.kiro/specs/growi-vault-page-placement/design.md` — ReconcileRunner、ReconcileService / ReconcileTarget / ReconcileHistoryStore（変更）、InstructionWriter、Error Strategy
- `.kiro/specs/growi-vault-page-placement/research.md` — Decision P14、P15 と「P15 の補足」
- `.kiro/specs/growi-vault-resilience/design.md` — bootstrap の状態機械
- `apps/app/src/features/growi-vault/server/services/reconcile/` — 受付ゲート、起点の確認、履歴の実装
