# 設計書: growi-vault-resilience

## 概要

`growi-vault-resilience` は GROWI Vault の bootstrap（Vault の作り直し）を **system-triggered correctness 保証** の側から支える resilience レイヤである。bootstrap の状態機械、`VAULT_BOOTSTRAP_ON_START` の 3 値の扱い、自動再試行と escalation、heartbeat による実行が途絶えた bootstrap の検知を持ち、`VAULT_BOOTSTRAP_ON_START` をつけっぱなしの運用でも vault データを破壊しない安全性を提供する。

bootstrap の 1 回の実行は、vault-manager に `rebuild` の指示を 1 つ書き、vault-manager がその作り直しを記録する `vault_reconcile_runs` の記録が終わるのを待つ。apps/app はページを読まない。作り直しの中身（Vault を空にして全ページの配置を反映すること）と、bootstrap の後に Vault を GROWI のページに合わせ続ける定期の全件の突合は、growi-vault-page-placement が持つ。本 spec は「いつ作り直しを始め、終わりをどう確かめ、失敗したらどうするか」を持つ。

実装は `apps/app/src/features/growi-vault/server/services/resilience/` 配下のモジュール群、`vault_sync_state` の `bootstrap*` 欄、admin UI と audit log の拡張で構成される。

### Goals

- `bootstrapState: 'done'` を「vault-manager が作り直しを終えたことを、作り直しの記録で確かめた」状態にする
- `VAULT_BOOTSTRAP_ON_START` を 3 値（`true` / `false` / `force`）化し、暗黙 / 明示トリガーを分離する
- 中断や failed からの自動再試行（有界 exponential backoff + escalation）を提供する
- heartbeat で実行が途絶えた bootstrap を見分け、GROWI 自身の手段（再起動、admin UI）だけで必ず復旧できるようにする
- 既存 admin UI に bootstrap の状態 / 自動再試行状況 / トリガー源 / `force` 警告を表示する

### Non-Goals

- 作り直しの中身、`rebuild` の指示の形、作り直しの記録 → growi-vault-page-placement の要件 7
- 定期の全件の突合（知らせの取りこぼしや、Vault にだけ残ったファイルの修復）→ growi-vault-page-placement の要件 6
- User-triggered な手動の再同期 → growi-vault-reconcile
- vault-manager の冗長化（HA）、マルチレプリカ対応（writer 単一化、leader election）→ `growi-vault-ha`
- Squash / GC 戦略の変更 → `growi-vault-manager` Req 6 のまま
- 新規 admin UI 画面の独立構築（既存 `/admin/vault` を拡張する形のみ）
- PAT 認証 / 利用者が読める namespace の判定の変更

---

## 境界コミットメント

### This Spec Owns

- `apps/app/src/features/growi-vault/server/services/resilience/` のうち、状態機械（`bootstrap-state-machine.ts`）、トリガーの解決（`bootstrap-trigger-resolver.ts`）、heartbeat（`bootstrap-heartbeat.ts`）、再試行の方針（`retry-policy.ts`）、実行が途絶えたかの判定（`runner-liveness.ts`）、BootstrapRunner の状態の管理（状態の遷移、二重起動の防止、再試行と escalation、heartbeat、audit log）、`index.ts` の barrel。`full-reconcile-scheduler.ts` は含まない（下記 Out of Boundary）
- `vault_sync_state` singleton の `bootstrap*` 欄（`bootstrapRunId` を除く。§Data Models）
- `app:vaultBootstrapOnStart`（`'true' | 'false' | 'force'`）と、再試行・heartbeat の設定（§Config）
- `vault-bootstrapper.ts`（facade。公開 interface `VaultBootstrapper` と factory `createVaultBootstrapper`）
- 起動時の正規化（`features/growi-vault/server/index.ts` の `runVaultSyncStateMigration`）
- `routes/vault-admin.ts` の `POST /vault/retry/abort` と、`GET /vault/resilience-status` の bootstrap・再試行・トリガー源・`force` 警告の部分
- `client/admin/VaultAdminSettings.tsx` の Completion Reliability / Auto-Retry Status の節、`force` 警告 banner、実行が途絶えたときの注記
- `apps/app/src/interfaces/activity.ts` の `ACTION_VAULT_RESILIENCE_*` と、`vault.resilience.*` audit log イベントの emission

### Out of Boundary

- **作り直しの中身と、bootstrap が待つもの**: `rebuild` の指示の形、vault-manager が Vault を空にして全ページの配置を反映すること、作り直しの記録（`vault_reconcile_runs`）、待つ run の ID（`bootstrapRunId`）。BootstrapRunner が `rebuild` を書いて記録を待つ部分の約束も含む → growi-vault-page-placement の要件 7、design.md の BootstrapRunner（変更）
- **定期の全件の突合**: FullReconcileScheduler。ファイルは `services/resilience/full-reconcile-scheduler.ts` にあり、`createVaultResilienceLayer` が組み立てて起動・停止するが、部品の約束、設定 `app:vaultFullReconcileIntervalMs`、`GET /vault/resilience-status` の `fullReconcile`、管理画面の全件の突合の節は growi-vault-page-placement が持つ（要件 6、design.md の FullReconcileScheduler と VaultAdminRoutes / VaultAdminSettings（変更））。ファイルの場所は持ち主を表さない
- **配置先の規則と配置の反映**: ゴミ箱のページを Vault に置かないこと（`isExcludedFromVault`）を含む → growi-vault-page-placement の要件 1・2
- **ページの変更の知らせ** → growi-vault-page-placement の要件 3
- **clone を受け付けるかの判定**（`decideReadiness`。作り直しが要る状態・バージョンの不一致を含む）→ growi-vault-page-placement の design.md の VaultReadiness
- User-triggered な手動の再同期 → growi-vault-reconcile
- `VaultMaintenanceScheduler` の squash / gc トラック
- vault-manager の HA / 冗長化、マルチレプリカ writer 単一化の物理保証 → `growi-vault-ha`
- 既存の `pages` / `revisions` / `accesstokens` モデルのスキーマ

### Allowed Dependencies

- 既存 `VaultSyncState` Mongoose model（`bootstrap*` 欄の書き込みオーナーは本 spec。`bootstrapRunId` は growi-vault-page-placement の BootstrapRunner（変更）が書く。vault-manager の欄は読むだけ）
- InstructionWriter（`writeInstruction`）で `rebuild` の指示を書く（指示の形は growi-vault-page-placement が持つ）
- vault-manager が書く `vault_reconcile_runs` の読み取り専用モデル（`findByRunId`）と、`vault_instructions` の処理待ちの確かめ（`findPendingRunIds`）
- 既存 `configManager.getConfig(...)`
- 既存 `createActivity` audit log API
- React + reactstrap（admin UI セクション拡張）

### Revalidation Triggers

- `BootstrapState` の値を足す・変える → `vault-sync-state.ts` の schema の enum 制約に反映し、既存 doc の値が有効なままかを確かめる。あわせて下の growi-vault-page-placement の読み手（`decideReadiness`、FullReconcileScheduler）を確かめる
- `VAULT_BOOTSTRAP_ON_START` の型を変える → 読むのは `resilience/index.ts`（起動時の動き、`force` 警告）と `features/growi-vault/server/index.ts`（起動ログ）
- growi-vault-page-placement が作り直しの記録（`vault_reconcile_runs`）の状態（`running` / `done` / `failed`）、配置したページの数（`placedPageCount`）、失敗の理由の形、または `rebuild` の指示の形を変える → bootstrap は `verifying` のあいだ `bootstrapRunId` の記録を待ち、その状態で `done` / `failed` に移す（BootstrapRunner の `pollRun`）。vault-manager が記録を残す前に `rebuild` の指示を処理済み・諦めにするように変わる場合も同じ（いまは、記録が無いまま指示が終わると、古い vault-manager とみなして `failed` にする）
- bootstrap の状態の名前や遷移を変える → growi-vault-page-placement の `decideReadiness` は、bootstrap の状態が `running` / `verifying` なら「作り直し中」として clone を断る（gateway は Retry-After を付けて 503 を返す）。この読み方を growi-vault-page-placement と合わせて確かめる
- `done` の意味や名前を変える → growi-vault-page-placement の FullReconcileScheduler は、bootstrap が `done` のときだけ全体の突合を書く
- 再試行の方針（回数、間隔、どの状態からやり直すか）を変える → やり直すたびに新しい `rebuild` を書き、vault-manager は `rebuild` より前の未処理の指示を処理済みにする（growi-vault-page-placement）。やり直すたびに Vault が空になって作り直されるので、回数や間隔を増やすときは作り直しの負荷を growi-vault-page-placement と合わせて見積もる

---

## アーキテクチャ

### Existing Architecture Analysis

| 既存資産 | 役割 | 本 spec での扱い |
|----------|------|------------------|
| `VaultBootstrapper` (`vault-bootstrapper.ts`) | bootstrap の公開 interface | **公開 interface を維持し、内部を resilience/ 配下に分解** |
| `vault_sync_state` singleton | bootstrap の状態 + vault-manager 側 watcher 状態 | **`bootstrap*` 欄を拡張**（§Data Models） |
| `vault_instructions` outbox | apps/app → vault-manager の命令キュー | bootstrap の `rebuild` の書き込み先（InstructionWriter 経由） |
| `vault_reconcile_runs` | vault-manager の突合・作り直しの記録（growi-vault-page-placement） | bootstrap が `verifying` のあいだ読む |
| `VaultAdminSettings.tsx` | `/admin/vault` の admin UI | **bootstrap の状態・自動再試行の節と `force` 警告を追加** |

### Architecture Pattern & Boundary Map

採用パターン: **state-machine + 外部の記録の待ち合わせ**。Bootstrap 系は明示的な state machine（7 状態 + 純関数遷移）で表現し、作り直しの終わりは vault-manager が書く記録を読んで確かめる。

```mermaid
graph TB
    subgraph EnvAndAdmin [トリガー源]
        Env[VAULT_BOOTSTRAP_ON_START env]
        AdminUI[admin UI ボタン]
    end

    subgraph Resilience [apps/app: features/growi-vault/server/services/resilience/]
        Resolver[BootstrapTriggerResolver]
        SM[BootstrapStateMachine]
        Runner[BootstrapRunner]
        Heartbeat[BootstrapHeartbeat]
        Retry[RetryPolicy]
        Liveness[RunnerLiveness]
        FullRec["FullReconcileScheduler<br/>(growi-vault-page-placement)"]
    end

    subgraph Existing [apps/app の既存資産]
        Facade[VaultBootstrapper facade]
        Writer[InstructionWriter]
        Audit[createActivity audit log]
    end

    subgraph Mongo [MongoDB]
        SyncState[(vault_sync_state)]
        Instructions[(vault_instructions)]
        Runs[(vault_reconcile_runs)]
    end

    subgraph Manager [apps/growi-vault-manager]
        ReconcileRunner["ReconcileRunner<br/>(growi-vault-page-placement)"]
    end

    Env --> Resolver
    AdminUI --> Facade
    Facade --> Runner
    Resolver --> Runner
    Runner --> SM
    Runner --> Heartbeat
    Runner --> Liveness
    Retry --> Runner
    Runner --> Writer
    Runner --> SyncState
    Runner --> Runs
    Runner --> Audit
    FullRec --> SyncState
    FullRec --> Runs
    FullRec --> Writer
    Writer --> Instructions
    Instructions -.change stream.-> ReconcileRunner
    ReconcileRunner --> Runs
```

**Architecture Integration**:
- Selected pattern: **状態機械 (Bootstrap) + 作り直しの記録の待ち合わせ**。明示的遷移と純関数による副作用分離で testability を確保。
- Domain/feature boundaries: 既存 `VaultBootstrapper` の public interface（`start()` / `getStatus()`）は維持し、内部を `resilience/` サブモジュールに分解。作り直しの中身は vault-manager に任せ、apps/app はページを読まない。
- Existing patterns preserved: factory + DI（`createXxx`）、`createActivity?.({...})` audit pattern、`configManager.getConfig(...)` 設定読み出し、`vault_sync_state` singleton 書き込みパターン。
- New components rationale: 1 ファイルの肥大化を避け、coding-style.md の「単一責任」に整合させる。
- Steering compliance: feature-based 構成（`features/growi-vault/`）に閉じる、Biome 配下の新規ファイルのみ、changeset 不要（apps/app 内部）。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend / Services | Node.js 22.x（既存）/ TypeScript | resilience サブモジュール | 新規依存なし |
| Data / Storage | MongoDB（既存 mongoose 6.13.x） | `vault_sync_state` の `bootstrap*` 欄、`vault_reconcile_runs` の読み取り | 新規 collection なし |
| Frontend | React 18 + reactstrap（既存） | `VaultAdminSettings.tsx` セクション拡張 | 新規依存なし |
| Config | `configManager`（既存） | `app:vaultBootstrapOnStart` 3 値 + retry/heartbeat 系 env | `defineConfig` パターン踏襲 |
| Messaging | `vault_instructions` outbox（既存） | bootstrap の `rebuild` の書き込み先 | 指示の形は growi-vault-page-placement |

新規外部依存ゼロ。全て既存パターンの拡張で実装可能。

---

## File Structure Plan

### Directory Structure

```
apps/app/src/features/growi-vault/server/services/resilience/
├── index.ts                          # 公開 API: createVaultResilienceLayer + 型（FullReconcileScheduler もここで組み立てる）
├── bootstrap-state-machine.ts        # 純関数の状態遷移（BootstrapState union + transition）
├── bootstrap-trigger-resolver.ts     # env 値 → BootstrapAction の decode
├── bootstrap-heartbeat.ts            # 起動 instance ID + heartbeat 書き込み / 異常検知
├── retry-policy.ts                   # exponential backoff 計算（純関数）
├── runner-liveness.ts                # 実行が途絶えたかの判定（純関数、追補 A）
├── bootstrap-runner.ts               # Orchestrator: state machine + heartbeat + retry を駆動し、rebuild を書いて記録を待つ
├── full-reconcile-scheduler.ts       # growi-vault-page-placement の部品（ここに置くだけ）
└── __tests__/                        # *.spec.ts 群 + resilience-flow.integ.ts / bootstrap-runner.exclusive.integ.ts（MongoDB 込み）
```

> 各サブモジュールは 1 つの責務のみを持つ。`bootstrap-runner.ts` は唯一の I/O orchestrator として state-machine / trigger-resolver / heartbeat / retry-policy を組み立てる。

### Modified Files

- [apps/app/src/features/growi-vault/server/services/vault-bootstrapper.ts](../../../apps/app/src/features/growi-vault/server/services/vault-bootstrapper.ts) — 公開 interface `VaultBootstrapper` と factory `createVaultBootstrapper` を維持し、内部実装を `resilience/createVaultResilienceLayer` への delegation に置き換える。
- [apps/app/src/features/growi-vault/server/models/vault-sync-state.ts](../../../apps/app/src/features/growi-vault/server/models/vault-sync-state.ts) — `BootstrapState` enum に 3 値追加、resilience の欄を追加（§Data Models）
- [apps/app/src/server/service/config-manager/config-definition.ts](../../../apps/app/src/server/service/config-manager/config-definition.ts) — `app:vaultBootstrapOnStart` を `'true' | 'false' | 'force'` の string enum にし、retry/heartbeat 系 config を追加
- [apps/app/src/features/growi-vault/server/index.ts](../../../apps/app/src/features/growi-vault/server/index.ts) — 起動時の正規化（`runVaultSyncStateMigration`）と、resilience layer の初期化（`initOnStartup`）
- [apps/app/src/features/growi-vault/server/routes/vault-admin.ts](../../../apps/app/src/features/growi-vault/server/routes/vault-admin.ts) — endpoint: `POST /vault/retry/abort`、`GET /vault/resilience-status`
- [apps/app/src/features/growi-vault/client/admin/VaultAdminSettings.tsx](../../../apps/app/src/features/growi-vault/client/admin/VaultAdminSettings.tsx) — 2 セクション追加（Completion Reliability / Auto-Retry Status）、force 警告 banner
- [apps/app/src/interfaces/activity.ts](../../../apps/app/src/interfaces/activity.ts) — `ACTION_VAULT_RESILIENCE_*` 定数追加（具体名は §Event Contract）

---

## System Flows

### Bootstrap 状態遷移

**Key Decisions**:
- `running` は状態を移してから `rebuild` の指示を書くまで、`verifying` は vault-manager の作り直しの記録（`vault_reconcile_runs` のうち `bootstrapRunId` の記録）を待つあいだを表す。`verifying` を独立状態とすることで「指示を書いた ≠ done」を構造的に担保する（要件 1.1、1.11）。
- **完了の判定**: `verifying` のあいだ、記録を 1 秒ごとに読む。記録が `done` なら `done` に移し（`bootstrapProcessed` に配置したページの数を入れ、再試行の欄を戻す）、`failed` なら `failed` に移して理由を `bootstrapLastError` に入れる。記録がまだ無く、`rebuild` の指示も処理待ちでなくなったときは、もう一度読み、それでも無ければ `failed` にする（`rebuild` を知らない古い vault-manager は、記録を残さずに指示を諦める）。待つ時間に上限は無い。作り直しは vault-manager が進めるので、読み書きの失敗は次の読み取りまで待つだけで、bootstrap を失敗にしない。待っているあいだは、記録の配置したページの数を `bootstrapProcessed` に写す。
- **終わりの書き込みは待っている run だけが行う**: `done` / `failed` への書き込みは、状態が `verifying` で `bootstrapRunId` が待っている run のときだけ効く。別の場所で始まった新しい作り直しを、古い run の結果で終わらせないため。
- **同時に走る run は 1 つ**: 同じプロセスで run が走っているあいだに `bootstrap()` が呼ばれたら、始めずに `BootstrapAlreadyRunningError` を投げる（管理画面の wipe は 409 を返す）。2 つの run は heartbeat を共有し、先に終わった run が最終状態を書いて後の run の状態を上書きするため。
- **再起動したときの `verifying`**: `bootstrapRunId` のある `verifying` が残っていれば、`VAULT_BOOTSTRAP_ON_START` の値によらず、新しい `rebuild` を書かずに記録を待つのを再開する（`force` だけは新しい作り直しを始める）。作り直しは vault-manager が続けているため（growi-vault-page-placement の要件 7.4）。
- `retrying` を `running` と区別することで、admin UI が「自動再試行中」と「正常実行中」を見分けられる（要件 3.5）。
- `escalated` を `failed` の進化として独立させ、自動再試行ループを抜けた事実を不可逆に記録する（要件 3.2）。
- `done` → `running` 遷移は **force 起動** または **admin UI 明示トリガー** の場合のみ（要件 1.3 / 1.6）。

### Force 起動と暗黙トリガーの分岐

**Key Decisions**:
- どの実行（新規、自動再試行、異常終了 `running` からのやり直し、`force`、admin UI の明示トリガー）も、`rebuild` の指示を 1 つ書く。`force` と admin UI の明示トリガーが違うのは、状態によらず実行を始める（`forceOverride`）点だけである。`done` のときに `VAULT_BOOTSTRAP_ON_START=true` で再起動しても実行しないので、`rebuild` は書かれない（要件 1.3）。
- 不明値（型外）は `false` 同等にフォールバック（要件 1.13）。
- `force` 完了時の警告は admin UI で持続表示。env を `force` 以外に戻すまで banner が残る（要件 1.8 / 5.6）。
- **起動時の正規化は env 解決の前に必ず実行**（§Data Models §Migration Strategy、追補 A）。実行が途絶えた `running`、または `bootstrapRunId` の無い `verifying` を `failed` にしてから env トリガーフローに入り、`failed` からの自動再試行の経路に合流する（要件 3.3、7.1）。

---

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 作り直しの記録で `done` / `failed` を決める | BootstrapRunner, BootstrapStateMachine | `vault_reconcile_runs` の `bootstrapRunId` の記録を読む | Bootstrap 状態遷移 |
| 1.2 | （growi-vault-page-placement の要件 7.1・7.4） | growi-vault-page-placement | — | — |
| 1.3 | `true` + done → no-op | BootstrapTriggerResolver | `resolveAction(env, state)` | Force/暗黙 分岐 |
| 1.4 | `true` + pending/failed/stale → 自動開始 | BootstrapTriggerResolver, BootstrapRunner, RetryPolicy | 同上 | 同上 |
| 1.5 | `false` → 自動開始しない | BootstrapTriggerResolver | 同上 | 同上 |
| 1.6 | `force` → 全 wipe 新規 bootstrap | BootstrapTriggerResolver, BootstrapRunner | 同上 | 同上 |
| 1.7 | force 起動時の log 記録 | BootstrapRunner | `createActivity` 呼び出し | 同上 |
| 1.8 | force 完了時の強警告 | BootstrapRunner, VaultAdminSettings | `lastTriggerSource` 永続化 | 同上 |
| 1.9 | 二重起動防止（running 中）| BootstrapStateMachine, BootstrapHeartbeat, BootstrapRunner | `start()` 時の state 判定、`BootstrapAlreadyRunningError` | 同上 |
| 1.10 | admin UI からの再 bootstrap 確認手順 | VaultAdminSettings | reactstrap Modal による confirm | (UI flow) |
| 1.11 | state model 過渡状態を表現 | BootstrapStateMachine | `BootstrapState` 7 値 union | Bootstrap 状態遷移 |
| 1.12 | `getStatus()` 観測可能 | BootstrapRunner | `BootstrapStatus` 拡張 | (read API) |
| 1.13 | 不明値フォールバック | BootstrapTriggerResolver | `resolveAction` の default 分岐 | Force/暗黙 分岐 |
| 2.1–2.5 | （growi-vault-page-placement の要件 7.1・7.4、design.md の Vault instruction contract） | growi-vault-page-placement | — | — |
| 2.6 | 責務境界（apps/app が始めるかを決め、vault-manager は `rebuild` どおりに作り直す）| BootstrapRunner | `writeInstruction({ op: 'rebuild' })` | — |
| 3.1 | failed → 自動再試行 | BootstrapRunner, RetryPolicy | `decideRetry(config, attempts)` | Force/暗黙 分岐 |
| 3.2 | max 到達 → escalated | BootstrapStateMachine, BootstrapRunner | state 遷移 `retrying → escalated` | Bootstrap 状態遷移 |
| 3.3 | running stale → やり直し | BootstrapHeartbeat, BootstrapRunner | heartbeat 期限切れ検知 | Force/暗黙 分岐 |
| 3.4 | done → 再試行しない | BootstrapTriggerResolver | resolve 結果 = skip | Force/暗黙 分岐 |
| 3.5 | retrying 状態 + getStatus に retry 情報 | BootstrapStateMachine, BootstrapRunner | `ResilienceStatus.retry` フィールド | — |
| 3.6 | 再試行抑止（env + admin abort）| BootstrapRunner, vault-admin route | `POST /vault/retry/abort` | — |
| 3.7 | 失敗の audit log | BootstrapRunner | `vault.resilience.bootstrap-failed` | — |
| 4.1–4.12 | （growi-vault-page-placement の要件 6、要件 2.1・2.3・2.5） | growi-vault-page-placement（FullReconcileScheduler） | — | — |
| 5.1 | bootstrap の状態・完了時刻・配置したページの数・直近のエラーの表示 | VaultAdminSettings | resilience-status endpoint | — |
| 5.2 | 自動再試行状態表示 | VaultAdminSettings | 同上 | — |
| 5.3 | （growi-vault-page-placement の要件 6.5） | growi-vault-page-placement | — | — |
| 5.4 | トリガー源表示 | BootstrapRunner, VaultAdminSettings | `lastTriggerSource` 永続化 | — |
| 5.5 | escalation 視覚的強調 | VaultAdminSettings | reactstrap Alert | — |
| 5.6 | force 完了 + env=force の強警告 | VaultAdminSettings | banner condition | Force/暗黙 分岐 |
| 5.7 | `vault.resilience.*` audit log | BootstrapRunner | `createActivity` + `ACTION_VAULT_RESILIENCE_*` (in interfaces/activity.ts) | — |
| 5.8 | 新規 admin UI 画面を作らない | VaultAdminSettings | 既存ファイル拡張のみ | — |
| 6.1–6.3, 6.5, 6.6 | 既存契約維持 | (アーキテクチャ全体決定) | 指示の形と知らせを変えない | — |
| 6.4 | （growi-vault-page-placement の Vault instruction contract） | growi-vault-page-placement | — | — |
| 7.1–7.10 | 実行が途絶えた bootstrap からの復旧 | 追補 A の表を参照 | — | — |
| 8.1 | （growi-vault-page-placement の要件 2.1・7.3） | growi-vault-page-placement | — | — |

---

## Components and Interfaces

### サマリ

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| BootstrapStateMachine | Pure logic | 7 状態 + 純関数遷移を提供 | 1.6, 1.9, 1.11, 3.2 | (なし) | Service, State |
| BootstrapTriggerResolver | Pure logic | env + 現状から起動アクションを決定 | 1.3-1.6, 1.13, 3.4 | configManager (P0) | Service |
| BootstrapHeartbeat | Persistence I/O | instance ID + heartbeat の書き込み / 異常検知 | 1.9, 3.3 | VaultSyncState (P0) | Service, State |
| RetryPolicy | Pure logic | exponential backoff 計算 | 3.1, 3.2, 3.5 | (なし) | Service |
| BootstrapRunner | Orchestrator | state-machine + heartbeat + retry の I/O 駆動、`rebuild` を書いて記録を待つ | 1.1, 1.3-1.13, 2.6, 3.1, 3.5-3.7 | VaultSyncState (P0), InstructionWriter (P0), `vault_reconcile_runs` の読み取り (P0), createActivity (P1) | Service, Event |
| FullReconcileScheduler | Scheduler | growi-vault-page-placement の部品（§FullReconcileScheduler） | （growi-vault-page-placement の要件 6） | — | — |
| VaultBootstrapper (facade) | Adapter | 既存公開 interface 維持 | (全体) | resilience layer (P0) | Service |
| VaultAdminSettings (拡張) | UI | resilience 状態の表示 + 操作 UI | 5.1, 5.2, 5.4-5.8 | resilience-status endpoint (P0) | State |
| vault-admin route (拡張) | API | resilience-status / retry-abort の HTTP 表面 | 3.6, 5.1, 5.2, 5.4-5.7 | VaultBootstrapper facade (P0) | API |

### Logic Layer

#### BootstrapStateMachine

| Field | Detail |
|-------|--------|
| Intent | 7 状態の純関数的遷移と不変条件を提供 |
| Requirements | 1.6, 1.9, 1.11, 3.2 |

**Responsibilities & Constraints**
- 状態は discriminated union（純データ）。永続化 I/O は持たない。
- 遷移を `transition(current, event)` にまとめ、不正遷移を `Result.error` で返す。runner は状態を移す前にこれで遷移を確かめる。`verifying` への移行と、作り直しの記録による `done` / `failed` への移行は、runner が記録を待つ処理の中で直接書く（§BootstrapRunner）。

**Dependencies**
- なし（pure）

**Contracts**: Service [x] / State [x]

##### Service Interface
```typescript
export type BootstrapState =
  | 'pending'    // 初回起動前
  | 'running'    // 状態を移してから rebuild を書くまで
  | 'verifying'  // vault-manager の作り直しの記録を待つ
  | 'done'       // 作り直しの記録で完了を確かめた
  | 'failed'     // 直近の試行が失敗
  | 'retrying'   // 自動再試行待機 / 実行中
  | 'escalated'; // max retry 到達

export type BootstrapEvent =
  | { type: 'start'; triggerSource: TriggerSource }  // env=true / env=force / admin-force-wipe
  | { type: 'streamCompleted' }
  | { type: 'verifyPassed' }
  | { type: 'verifyFailed'; reason: string }
  | { type: 'throw'; reason: string }
  | { type: 'staleRunningDetected' }                 // heartbeat 期限切れ
  | { type: 'retryScheduled'; attemptNo: number }
  | { type: 'retryExhausted' }
  | { type: 'forceOverride' };                       // done からの force / admin-ui 明示

export type TransitionResult =
  | { ok: true; next: BootstrapState; sideEffects: readonly SideEffect[] }
  | { ok: false; reason: string };

export const transition: (
  current: BootstrapState,
  event: BootstrapEvent,
) => TransitionResult;
```
- Preconditions: `current` は永続化されている state。`event` は外部入力（runner が組み立てる）。
- Postconditions: `ok: true` → 次状態。`ok: false` → 不正遷移として呼び出し側が WARN ログを残し、その実行を始めない。
- Invariants:
  - `running → done` は必ず `verifying` を経由する。
  - `forceOverride` イベントは **任意の state から `running` への遷移を許可する**（`pending` / `running` / `verifying` / `done` / `failed` / `retrying` / `escalated` のいずれが current でも `running` に遷移し、runner は新しい `rebuild` を書く）。これは「データ乖離 → 全 wipe で再構築したい」運用要求（要件 1.6）への逃げ道を全 state で保証するため。
  - `done` から `running` への遷移は `forceOverride` でのみ可（通常 `start` イベントでは不可）。

**Implementation Notes**
- Integration: `BootstrapRunner` から呼ばれる状態遷移の確かめの入口。
- Validation: 全イベント × 全状態の組み合わせを `bootstrap-state-machine.spec.ts` で網羅。
- Risks: 状態追加時に全テーブルの見直しが必要 → 不正遷移は `ok: false` で fail-safe。

#### BootstrapTriggerResolver

| Field | Detail |
|-------|--------|
| Intent | 起動時の env + 現状 state から実行すべきアクションを決定 |
| Requirements | 1.3, 1.4, 1.5, 1.6, 1.13, 3.4 |

**Responsibilities & Constraints**
- 純関数：env value（string）と現在の `BootstrapState` を受け取り、`BootstrapAction` を返す。
- 副作用なし。runner が `BootstrapAction` を解釈して実行する。

**Contracts**: Service [x]

##### Service Interface
```typescript
export type BootstrapEnvValue = 'true' | 'false' | 'force' | 'unknown';

export type BootstrapAction =
  | { kind: 'skip' }                                          // env=false / unknown / done in env=true
  | { kind: 'startNew'; triggerSource: 'env-true' }           // pending in env=true
  | { kind: 'resumeFromCursor'; triggerSource: 'env-true' }   // failed/escalated/stale in env=true
  | { kind: 'forceWipe'; triggerSource: 'env-force' };        // env=force always

export const resolveAction: (
  envValue: BootstrapEnvValue,
  currentState: BootstrapState,
  retryAllowed: boolean,
  isStaleRunning: boolean,
) => BootstrapAction;
```
- Preconditions: env 値は `configManager` で normalize 済み（`true` / `false` / `force` / `unknown` のいずれか）。
- Postconditions: `kind: 'skip'` の場合 runner は何もしない。それ以外の場合 runner は新しい `rebuild` を書く。`resumeFromCursor` は名前だけが残った識別子で、読み進める再開位置は無く、`startNew` と同じく新しい作り直しを始める（違いは状態の移し方だけ）。
- Invariants: `env=force` は state に関わらず `forceWipe`。`env=false` または `unknown` は常に `skip`。

#### RetryPolicy

| Field | Detail |
|-------|--------|
| Intent | exponential backoff 計算（純関数） |
| Requirements | 3.1, 3.2, 3.5 |

**Contracts**: Service [x]

##### Service Interface
```typescript
export interface RetryConfig {
  readonly maxAttempts: number;          // env: VAULT_BOOTSTRAP_RETRY_MAX (default 5)
  readonly baseBackoffMs: number;        // env: VAULT_BOOTSTRAP_RETRY_BASE_MS (default 30_000)
  readonly maxBackoffMs: number;         // env: VAULT_BOOTSTRAP_RETRY_MAX_MS (default 30 * 60_000)
}

export interface RetryDecision {
  readonly shouldRetry: boolean;
  readonly attemptNo: number;
  readonly backoffMs: number;
}

export const decideRetry: (
  config: RetryConfig,
  previousAttempts: number,
) => RetryDecision;
```
- Postconditions: `shouldRetry: false` → escalated 遷移を runner が起こす。`backoffMs` は `min(maxBackoffMs, baseBackoffMs * 2 ** previousAttempts) + jitter` で算出。
- Invariants: `previousAttempts >= maxAttempts` の場合 `shouldRetry: false`。

### Persistence & Runtime Layer

#### BootstrapHeartbeat

| Field | Detail |
|-------|--------|
| Intent | 起動 instance ID + heartbeat 書き込みによる stale running 検知 |
| Requirements | 1.9, 3.3 |

**Responsibilities & Constraints**
- 実行の開始時に `bootstrapInstanceId`（UUID）を生成し `vault_sync_state` に書き込む。
- `running` / `verifying` 中は `VAULT_BOOTSTRAP_HEARTBEAT_INTERVAL_MS`（default 10_000）ごとに `bootstrapHeartbeatAt` を更新。
- 起動時に既存 `bootstrapState === 'running'` を検出した場合、`bootstrapHeartbeatAt` が `VAULT_BOOTSTRAP_HEARTBEAT_STALE_MS`（default 60_000）以上古ければ stale running と判定。

**Dependencies**
- VaultSyncState (P0, Outbound)

**Contracts**: Service [x] / State [x]

##### Service Interface
```typescript
export interface BootstrapHeartbeat {
  acquireInstance(): Promise<{ instanceId: string }>;
  refresh(): Promise<void>;             // 周期呼び出し
  stop(): void;                          // interval clear
  detectStaleRunning(): Promise<boolean>;
}
```
- Invariants: 同一プロセス内では `instanceId` は永続。crash → 再起動で別 ID に更新される。実行が途絶えたかどうかの判断には instanceId を使わず、heartbeat の新しさだけを使う（追補 A、要件 7.2）。

#### BootstrapRunner

| Field | Detail |
|-------|--------|
| Intent | state machine / heartbeat / retry / I/O を統合する唯一の orchestrator |
| Requirements | 1.1, 1.3-1.13, 2.6, 3.1, 3.5, 3.6, 3.7 |

**Responsibilities & Constraints**
- 単一責任: BootstrapStateMachine と BootstrapTriggerResolver と RetryPolicy の決定を実 I/O に変換する。
- 永続化: 状態遷移を `vault_sync_state` に反映する。実行のたびに `rebuild` の指示（runId 付き）を InstructionWriter で書き、runId を `bootstrapRunId` に保存して `verifying` に移し、`vault_reconcile_runs` の記録を待つ（§Bootstrap 状態遷移）。ページは読まない。`rebuild` を書いて記録を待つ部分の約束は growi-vault-page-placement の design.md の BootstrapRunner（変更）が持つ。
- 指示の書き込みの失敗: InstructionWriter が 1 回書き直しても書けなかったとき、または例外のときは、その実行を `failed` にする。
- 観測: 状態遷移を audit log（`vault.resilience.*`）に emit。

**Dependencies**
- BootstrapStateMachine (P0, Outbound), BootstrapTriggerResolver (P0, Outbound), BootstrapHeartbeat (P0, Outbound), RetryPolicy (P0, Outbound), RunnerLiveness (P0, Outbound)
- VaultSyncState (P0, Outbound), InstructionWriter (P0, Outbound), `vault_reconcile_runs` の読み取り（`findByRunId`）と `rebuild` の指示の処理待ちの確かめ (P0, Outbound)
- createActivity (P1, External)

**Contracts**: Service [x] / Event [x]

##### Service Interface
```typescript
export interface VaultResilienceLayer {
  // 既存 VaultBootstrapper interface を内部で実装するための入口。
  // onRunning は状態が running になったことを DB に書いた直後に呼ばれる（管理画面の wipe が 202 を返す合図）。
  bootstrap(opts: { triggerSource: TriggerSource; onRunning?: () => void }): Promise<void>;

  // 起動時の自動ディスパッチ（trigger resolver → action 解釈 → 実行）。
  // env=true では、作り直しの記録を待ち始めた時点（または bootstrap が終わるか、走らないと決まった時点）で返る。
  // 記録を待つ部分（ページの多い wiki では何時間もかかる）は裏で続く。
  // env=force では裏で新しい作り直しを始め、それ以外では前のプロセスが verifying で残した待ちを裏で再開する。
  initOnStartup(): Promise<void>;

  // 観測 API
  getStatus(): Promise<ResilienceStatus>;

  // 自動再試行の手動 abort（admin UI からの呼び出し用）
  //
  // Postconditions (vault_sync_state への副作用):
  //   - bootstrapRetryAttempts = 0
  //   - bootstrapRetryAborted = true
  //   - bootstrapRetryNextAt = null
  //   - bootstrapState === 'escalated' の場合のみ 'failed' に降格、それ以外は不変
  //
  // In-flight runner との関係（採用方針: 永続化スケジュール打ち切りのみ）:
  //   - 本メソッドは永続化された retry スケジュールの打ち切りのみを行い、既に実行中の
  //     bootstrap には影響しない。実行中の bootstrap は通常通り `verifying → done`
  //     または `failed` のいずれかに到達する。
  //   - in-flight が `done` に到達した場合: retry 関連フィールドは 0 / null / false に
  //     戻る → 次回起動の resolver は env=true + done で skip 経路に入る。
  //   - in-flight が `failed` に到達した場合: `bootstrapRetryAborted=true` のため
  //     resolver は retry を起こさず skip。admin が UI から再 trigger するまで停止する。
  //
  // 設計意図: in-flight に対しては cancel signal を流さない。作り直しは vault-manager が
  // 進めているので、apps/app 側で待つのをやめても作り直しは止まらず、状態と実際がずれるだけである。
  abortAutoRetry(): Promise<void>;

  // 寿命管理
  stop(): Promise<void>;
}

export interface ResilienceStatus {
  readonly bootstrap: BootstrapStatus;       // 既存 BootstrapStatus を拡張（heartbeatAt / isStaleRunner は追補 A）
  readonly retry: RetryStatus | null;
  readonly lastTriggerSource: TriggerSource | null;
  readonly forceWarningActive: boolean;       // env=force + lastTriggerSource=env-force
}

export interface RetryStatus {
  readonly attemptNo: number;
  readonly nextAttemptAt: Date | null;
  readonly lastError: string | null;
  readonly aborted: boolean;
}
```
- Preconditions: `initOnStartup()` は MongoDB 接続後・起動時の正規化の後に呼ぶ。
- Postconditions: `bootstrap()` は `rebuild` を書いた後、作り直しの記録が終わるまで `verifying` で待ち、`done` / `failed` のいずれかに遷移する（`stop()` で待つのをやめた場合は `verifying` のまま残り、次の起動が待つのを再開する）。`rebuild` を書く前に失敗すれば `failed` に遷移する。
- Invariants: どの実行も `rebuild` を 1 つ書く。`verifying → done` 遷移は、`bootstrapRunId` の作り直しの記録が `done` のときのみ（要件 1.1）。`bootstrapProcessed` は vault-manager がその作り直しで配置したページの数。`bootstrapTotalEstimated` は実行のたびに null に戻る。

##### Event Contract (Audit log)
発行イベント:
- `vault.resilience.bootstrap-started` — trigger source と forceWipe の有無を含む
- `vault.resilience.bootstrap-completed`
- `vault.resilience.bootstrap-failed` — reason 込み（作り直しの記録の失敗、指示の書き込みの失敗を含む）
- `vault.resilience.retry-escalated` — retryAttempts
- `vault.resilience.retry-aborted`
- `vault.resilience.force-warning-active` — 状態によらず作り直しを始める実行（`force` / admin UI の明示トリガー）で 1 回
- `vault.resilience.stale-running-detected`

**Implementation Notes**
- Integration: `VaultBootstrapper` facade の内部実装として組み込む。`createVaultBootstrapper()` の戻り値は変わらず `VaultBootstrapper`。
- Validation: `bootstrap-runner.spec.ts` で全 trigger × state の組み合わせをモック DB で検証。`resilience-flow.integ.ts` / `bootstrap-runner.exclusive.integ.ts` で MongoDB 込みの end-to-end。
- Risks: heartbeat 周期が短すぎると DB 書き込み負荷増、長すぎると stale 検知遅延 → デフォルト 10s / 60s で運用テスト。

#### FullReconcileScheduler

定期の全件の突合を書く部品。ファイルは `resilience/full-reconcile-scheduler.ts` にあり、`createVaultResilienceLayer` が組み立てて起動・停止するが、部品の約束は growi-vault-page-placement の design.md（FullReconcileScheduler）と要件 6 が持つ。本 spec との接点は、bootstrap が `done` のときだけ全体の突合を書くこと（§Revalidation Triggers）。

### Adapter / UI Layer

#### VaultBootstrapper (facade)
- 公開ファイル `vault-bootstrapper.ts` は import 元（admin route / index.ts）を変えないために残す。
- 内部実装は `createVaultResilienceLayer(...)` への delegation のみ。
- 既存 `BootstrapStatus` type は `ResilienceStatus.bootstrap` として再エクスポート（後方互換）。

#### vault-admin route (拡張)
endpoint:

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/vault/resilience-status` | (none) | `ResilienceStatus`（growi-vault-page-placement の `fullReconcile` を加えたもの） | 500 |
| POST | `/vault/retry/abort` | (none) | `{ aborted: boolean }` | 409 (状態が `failed` / `retrying` / `escalated` でない), 500 |

既存 `GET /vault/status` は後方互換のため維持（bootstrap の状態を返す）。

#### VaultAdminSettings (UI 拡張)

本 spec の 2 セクション + 1 banner:

1. **Completion Reliability** — bootstrap の状態、最後に完了した時刻、`processed` / `totalEstimated`（`processed` は作り直しで vault-manager が配置したページの数。`totalEstimated` は null なので「—」と出る）、トリガー源、直近のエラー
2. **Auto-Retry Status** — 現在の attemptNo / nextAttemptAt / lastError、abort ボタン、escalated 状態の警告強調
3. **Force Warning Banner** — `forceWarningActive === true` の場合に reactstrap Alert（color="danger"）で永続表示「`VAULT_BOOTSTRAP_ON_START=force` のままです。次回起動で再度全 wipe が走るため、`true` に戻してください。」

既存 "Prepare GROWI Vault" ボタンには、`bootstrapState === 'done'` のときに reactstrap Modal による confirm ダイアログを挟む（要件 1.10）。全件の突合の節は growi-vault-page-placement が持つ（要件 6.5）。

---

## Data Models

### Logical Data Model (vault_sync_state 拡張)

既存 `vault_sync_state` singleton（`_id: 'singleton'`）の apps/app が書く欄。vault-manager は `bootstrap*` 欄を書かない。

| フィールド | 型 | 説明 |
|------------|-----|------|
| `bootstrapState` | `'pending' \| 'running' \| 'verifying' \| 'done' \| 'failed' \| 'retrying' \| 'escalated'` | bootstrap の状態（7 値） |
| `bootstrapStartedAt` | `Date \| null` | 現在（または直近）の実行の開始時刻 |
| `bootstrapCompletedAt` | `Date \| null` | 直近の成功の時刻 |
| `bootstrapTotalEstimated` | `number \| null` | 実行のたびに null に戻す（作り直しの総数は見積もらない） |
| `bootstrapProcessed` | `number` | 待っている作り直しで vault-manager が配置したページの数 |
| `bootstrapLastError` | `string \| null` | 直近の失敗の理由。新しい実行で null に戻す |
| `bootstrapInstanceId` | `string \| null` | 実行の instance UUID |
| `bootstrapHeartbeatAt` | `Date \| null` | 直近 heartbeat 時刻 |
| `bootstrapLastTriggerSource` | `'env-true' \| 'env-force' \| 'admin-force-wipe' \| null` | 直近 bootstrap のトリガー源 |
| `bootstrapRetryAttempts` | `number` | `failed` 連続回数。`done` 遷移時に 0 にリセット |
| `bootstrapRetryNextAt` | `Date \| null` | 次回 retry 予定時刻 |
| `bootstrapRetryAborted` | `boolean` | admin による abort 状態 |
| `bootstrapRunId` | `string \| null` | 待っている作り直しの runId（growi-vault-page-placement の BootstrapRunner（変更）） |

`contentFormatVersion` と `applyRetry` は vault-manager が書き、apps/app は読むだけである（growi-vault-page-placement）。

**Consistency & Integrity**:
- 全フィールドは singleton doc 上に集約。`updateOne({ _id: 'singleton' }, ...)` で更新する。
- `bootstrapState` の遷移は、`BootstrapStateMachine.transition` で確かめてから書く。`verifying` / `done` / `failed` への移行は、作り直しを待つ処理が書く（§BootstrapRunner）。

### Migration Strategy

既存 `vault_sync_state` singleton doc は resilience の欄が入る前から存在しうるため、`$setOnInsert` だけでは既存 doc に新規フィールドが反映されない。また `findOneAndUpdate({ _id, <追加フィルタ> }, ..., { upsert: true })` を使うと、追加フィルタ不一致時に MongoDB が新規 insert を試みて **E11000 duplicate key error**（`_id` の重複）を起こす。これを避けるため起動時の処理（`runVaultSyncStateMigration`）は段階を分ける:

- **ステップ 1（fresh install 用、idempotent）**: `findOneAndUpdate({ _id: 'singleton' }, { $setOnInsert: { 全 default 値 } }, { upsert: true })` で doc が無いときだけ新規作成。`$setOnInsert` は doc 存在時に no-op。
- **ステップ 2（既存 doc 用、no upsert）**: `updateOne({ _id: 'singleton', bootstrapRetryAttempts: { $exists: false } }, { $set: { resilience の 6 欄 } })` で未 migrate doc のみに `bootstrapInstanceId` / `bootstrapHeartbeatAt` / `bootstrapLastTriggerSource` / `bootstrapRetryAttempts` / `bootstrapRetryNextAt` / `bootstrapRetryAborted` を補完。`$exists: false` フィルタが idempotent guard として機能。
- **ステップ 3（起動時の正規化）**: `running`、または `bootstrapRunId` の無い `verifying` で、heartbeat が古い（または無い）doc を `failed` に書き換えて `bootstrapLastError` を記録する。`bootstrapRunId` のある `verifying` は書き換えない（起動後に待つのを再開する）。判断の詳細は追補 A。

**設計上の不変条件**:
- 全ステップが冪等で、複数回起動で繰り返し実行されても無害。
- `BootstrapState` enum 拡張（4 → 7 値）は schema 側 enum 制約の更新のみで足り、既存 doc の値（`pending` / `running` / `done` / `failed`）はそのまま valid。

### Config (config-definition.ts) 拡張

| Config key | 型 | env var | default | 用途 |
|-----------|-----|---------|---------|------|
| `app:vaultBootstrapOnStart` | `'true' \| 'false' \| 'force'` | `VAULT_BOOTSTRAP_ON_START` | `'false'` | 起動時自動 bootstrap トリガー |
| `app:vaultBootstrapRetryMax` | `number` | `VAULT_BOOTSTRAP_RETRY_MAX` | `5` | 自動再試行上限 |
| `app:vaultBootstrapRetryBaseMs` | `number` | `VAULT_BOOTSTRAP_RETRY_BASE_MS` | `30_000` | exponential backoff の base |
| `app:vaultBootstrapRetryMaxMs` | `number` | `VAULT_BOOTSTRAP_RETRY_MAX_MS` | `1_800_000` | backoff の上限 |
| `app:vaultBootstrapHeartbeatIntervalMs` | `number` | `VAULT_BOOTSTRAP_HEARTBEAT_INTERVAL_MS` | `10_000` | heartbeat 書き込み周期 |
| `app:vaultBootstrapHeartbeatStaleMs` | `number` | `VAULT_BOOTSTRAP_HEARTBEAT_STALE_MS` | `60_000` | stale running 判定閾値 |
| `app:vaultBootstrapRetryDisabled` | `boolean` | `VAULT_BOOTSTRAP_RETRY_DISABLED` | `false` | 自動再試行を完全無効化（env による緊急 abort） |

定期の全件の突合の間隔 `app:vaultFullReconcileIntervalMs` は growi-vault-page-placement が持つ。

---

## Error Handling

### Error Strategy

| カテゴリ | 例 | 対応 |
|----------|----|------|
| **Transient I/O** | MongoDB 一時断、`rebuild` の指示の書き込みの失敗 | 指示を書く前・書くときの失敗は `failed` 遷移 → 次回起動で retry。作り直しの記録を待つあいだの読み書きの失敗は、WARN ログを残して次の読み取りで続ける |
| **Logical violation** | 不正な state 遷移、env 不明値 | state machine が `Result.error` を返す → WARN ログ、その実行は始めない |
| **作り直しの失敗** | 作り直しの記録が `failed`、記録が残らないまま `rebuild` の指示が終わった | `verifying → failed` 遷移、`bootstrapLastError` に理由を記録、自動再試行へ |
| **Stale running** | crash で `running` のまま残った state | heartbeat 検知 → `running → retrying → running` 遷移、新しい `rebuild` を書く |
| **Retry exhausted** | max attempts 到達 | `retrying → escalated` 遷移、admin UI で永続表示、audit log emit |
| **Force misuse** | env=force のまま再起動 | bootstrap は走るが強警告 banner + audit log emit |

### Monitoring

- audit log 経由で bootstrap の状態遷移を観測可能。
- admin UI の resilience-status セクションが運用者向けの primary surface。
- `bootstrapLastError` は admin UI に最後のエラー文字列を表示。詳細スタックは server logger で確認。

---

## Test Approach

テストで固定すべき不変条件（手段ではなく契約）:

- `forceOverride` は全 state から `running` への遷移を許可し、`done → running` は `forceOverride` 経由のみ。abort 後の in-flight は完走させる（採用方針 A）。
- `verifying → done` は作り直しの記録が `done` のときだけ。待っている run が別の run に替わったあとは、古い run の結果で状態を書き換えない。

**Performance budget**: heartbeat overhead は 10s 間隔の書き込み 1 回のみ（vault-manager の `watcherInstanceId` パターンと同等）。作り直しの記録を待つあいだは、1 秒に 1 回、記録の 1 件を読む。

---

## Performance & Scalability

- **Heartbeat overhead**: 10s 間隔の書き込み 1 回のみ。vault-manager の `watcherInstanceId` パターンと同等の overhead プロファイル。
- **作り直しの待ち**: 1 秒に 1 回、`vault_reconcile_runs` の 1 件を読む（記録がまだ無いときは `rebuild` の指示が処理待ちかも確かめる）。作り直しそのものの負荷は growi-vault-page-placement が持つ。
- **Retry backoff**: `30s → 60s → 120s → 240s → 480s` のデフォルト推移で max 5 回（合計 ~15 分以内）。`maxBackoffMs = 30 min` で 1 回の試行が hang しない限り max 30 分以内に escalation。

---

## Security Considerations

- 新規 endpoint `POST /vault/retry/abort` は既存 admin auth middleware（`accessTokenParser + loginRequiredStrictly + adminRequired`）配下に置く（既存 vault-admin route と同じ構造）。
- `VAULT_BOOTSTRAP_*` env var に機密値なし（数値 + boolean + enum のみ）→ `isSecret: false`。
- audit log の event payload には `triggerSource` / `retryAttempts` / 失敗の理由等の運用情報のみを含め、ページ内容や user 情報は含めない（既存 vault.* event と同等のスコープ）。

---

## Design Decisions

本 spec 設計で確定した主要な意思決定。将来の refactor で「なぜこう作ったか」を辿る索引として残す（実装詳細ではなく方針を記録）。

### Build vs Adopt

| 対象 | 決定 | 根拠 |
|------|------|------|
| State machine library（XState 等）| **Build (純関数)** | 7 状態 + ~10 イベントで XState はオーバースペック。discriminated union + pure `transition()` で testability 十分 |
| Exponential backoff library | **Build (純関数)** | `min(maxMs, baseMs * 2 ** attempt) + jitter` を inline 実装。依存追加コストの方が大きい |
| Heartbeat / lease pattern | **Adopt (既存 watcherInstanceId パターン)** | vault-manager `vault-sync-state.ts` の pattern を bootstrapper にも対称適用 |
| Periodic scheduler | **Adopt (setInterval パターン)** | vault-manager の `VaultMaintenanceScheduler` 5 分 tick と同じパターンを apps/app 側で独立実装。共通基盤を作るのは早計（YAGNI）。現在: apps/app 側の周期処理は growi-vault-page-placement の FullReconcileScheduler である |
| Audit log | **Adopt (既存 ACTION_VAULT_* パターン)** | `interfaces/activity.ts` に `ACTION_VAULT_RESILIENCE_*` を並べる |
| Drift detection algorithm | **Build (watermark-based)** | 4 候補（completion-only / watermark / hash-based / heuristic）から選定。現在: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P11 が置き換えた |

### Key Decisions

1. **Drift 検出手法 = `pages.updatedAt` watermark-based incremental sweep**
   - **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P11 が置き換えた。
   - 却下: completion-only（経時 drift に無力）、hash-based（namespace 数依存で重い）、heuristic（決定論性不足）
   - 採用理由: 既存フィールドを直接 watermark にできる、O(変更頻度) で overhead が予測可能、冪等性により重複は無害（要件 4.6）

2. **`reset-all` op は既存 op を再利用、emit タイミングのみ変更**
   - **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P12（`rebuild` の指示 1 つにまとめた Decision Updates を含む）が置き換えた。
   - 却下: 新 op `reset-all-explicit` 追加（@growi/core breaking change）、payload に `{ mode: 'wipe' | 'noop' }` 追加（noop モードを manager が受信する意味が薄い）
   - 採用理由: `applyResetAll` の動作（全 namespace ref + state doc 削除）は意味的に「明示的全 wipe」そのもの。apps/app 側で発行タイミングを「初回 + force のみ」に限定すれば要件 2 を満たし、`VaultInstructionOp` 型不変で vault-manager の冪等性契約を完全維持できる

3. **異常終了 `running` 検知 = heartbeat + instanceId**
   - 却下: lease+TTL（renewal タイミング不要だが複雑）、時刻判定単独（誤検知が多い）
   - 採用理由: vault-manager の `watcherInstanceId` パターン（既存）を bootstrapper にも対称適用 → 学習コスト最小。`bootstrapInstanceId` + `bootstrapHeartbeatAt` の 2 フィールド追加で実現

4. **状態モデル粒度 = `BootstrapState` を 4 → 7 値に拡張**
   - **現在**: `verifying` は vault-manager の作り直しの記録を待つ状態を表す（growi-vault-page-placement の research.md の Decision P12）。
   - 却下: 独立フィールドで sub-status を持たせる案（型整合が崩れる）
   - 採用理由: discriminated union として TypeScript の型推論が効く。`verifying` 独立で「processed === estimated 未確認の中間状態」を構造的に表現、`retrying` / `escalated` 独立で admin UI 表示が単純化

5. **Drift 補修 instruction 発行経路 = 直接 `VaultInstruction.create`（dispatcher bypass）**
   - **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P11 が置き換えた。
   - 却下: dispatcher 経由（PageService event の coalesce 統計を汚染）
   - 採用理由: dispatcher の挙動は要件 6.3 で不変保証。bypass が責務境界として正しい。既存 op (`bulk-upsert`) を直接発行すれば vault-manager 側は既存処理経路で冪等に適用

6. **completeness 判定 = 件数比較ではなく structural check の 2 条件 AND**
   - **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P12（`rebuild` の指示 1 つにまとめた Decision Updates を含む）が置き換えた。`done` は作り直しの記録で決める。
   - 却下: `processed === bootstrapTotalEstimated` の件数比較（`estimatedDocumentCount()` は概算 + 並行更新で原理的に一致しない）
   - 採用理由: (i) `namespaceBuffers` 空 + (ii) 最終 bulk-upsert instruction が処理済み、の AND。並行 page 増減は incremental sync の責務として bootstrap 完了判定と分離
   - 2026-12 の改訂: 当初は「cursor が `streamSnapshotMaxId` に到達した」も条件にしていた。しかし stream に上限も並び順も無く、最後に読んだ `_id` との完全一致で比べていたため、ページが作られ続ける wiki や `_id` 順に並んでいない collection では必ず失敗した（長く使われている大きな wiki で試して発覚）。stream を `_id ≤ streamSnapshotMaxId` の範囲に絞り `_id` の昇順で読む形に変え、読む範囲を問い合わせの条件で保証するようにして、この条件は取り除いた。
   - 同じ改訂で、最終 instruction の処理を待つ時間を「全体で 5 分」から「vault-manager が進まないまま 5 分」に変えた。全体で 5 分では、ページの多い wiki では vault-manager が bootstrap の instruction を処理しきれず、必ず時間切れになっていた。

7. **`abortAutoRetry` = 永続化スケジュール打ち切りのみ、in-flight には影響しない（採用方針 A）**
   - 却下: AbortController で in-flight を中断（half-written 状態のリスク、伝搬コスト）
   - 採用理由: in-flight は通常通り `done` / `failed` に到達させ、`bootstrapRetryAborted=true` は永続化して resolver が retry を起こさないようにする。admin は abort を「次の自動 retry を抑止する」操作として理解、強制 kill が必要ならプロセス再起動を選ぶ

8. **本 spec は apps/app 内のみで完結**
   - **現在**: vault-manager の op の入口での除外は無い。ゴミ箱のページを Vault に置かない規則は growi-vault-page-placement の配置先の規則（要件 1.3、design.md の PlacementRule）が持ち、本 spec は vault-manager に変更を持たない。
   - 例外: 既存 `vault-namespace-builder.ts` (`applyBulkUpsert` / `applyRemove` 入口の `isExcludedFromVault()` filter) と `vault-path-mapper.ts` (`isExcludedFromVault` helper 新設 + `_orphaned/` 撤廃) のみ vault-manager 側を変更
   - @growi/core への変更なし、vault-manager の op handler 本体は不変

### Simplification（検討段階から削減した構造）

| 削減対象 | 理由 |
|----------|------|
| `bootstrap-completeness-verifier.ts` 独立モジュール | check は数 condition のみ。`BootstrapRunner` 内 inline する方が cohesive |
| `resilience/activity-actions.ts` 独立ファイル | 既存 `interfaces/activity.ts` の `ACTION_VAULT_*` パターンに揃える方が一貫性高い |
| 共通 `PeriodicScheduler` 抽象 | vault-manager の `MaintenanceScheduler` と apps/app の `DriftDetector` は独立で十分。共通基盤化は早計（YAGNI）|
| State machine の sub-status field（status + retryCount を 2 フィールド分割案）| union 拡張で 1 フィールドに収めた方が型整合 |
| 新規 `VaultInstructionOp` 追加 | 既存 `reset-all` の emit タイミング変更だけで要件 2 を満たす |

- **現在**: 表のうち completeness の確かめ、`DriftDetector`、`reset-all` の行が前提にした仕組みは無い。bootstrap は growi-vault-page-placement の `rebuild` の指示を書き（Decision P12）、apps/app 側の周期処理は FullReconcileScheduler（Decision P11）である。

---

## Open Questions / Risks

| 項目 | リスク | 緩和策 |
|------|--------|--------|
| heartbeat 周期と stale 判定の調整 | デフォルト 10s / 60s が短すぎる / 長すぎる可能性 | 運用フェーズで Prometheus メトリクス導入時に再調整、env で運用側 override 可能 |
| state machine の 7 値化による既存 audit log 互換 | 既存ダッシュボードが 4 値前提なら破壊的 | audit log の `bootstrapState` 文字列を素朴に渡し、新規値は新規イベント種別で区別 |
| resilience の欄が入る前の `running` 中 doc | 欄の補完の直後は `bootstrapHeartbeatAt` が null | 起動時の正規化は heartbeat が無い `running` を実行が途絶えたものとして `failed` にする（追補 A） |

---

## Supporting References

- Brief: [brief.md](./brief.md) — discovery 段階の問題定義 / desired outcome / boundary candidates
- Roadmap: [../../steering/roadmap.md](../../steering/roadmap.md) — 関連 future spec（`growi-vault-ha`）の design direction
- 関連 spec:
  - [growi-vault-page-placement/requirements.md](../growi-vault-page-placement/requirements.md) 要件 6・7 と [design.md](../growi-vault-page-placement/design.md) の BootstrapRunner（変更）/ FullReconcileScheduler — 作り直しの中身と定期の全件の突合
  - [growi-vault-gateway/requirements.md](../growi-vault-gateway/requirements.md) — clone の受け付け
  - [growi-vault-manager/requirements.md](../growi-vault-manager/requirements.md) — 指示の処理

---

## 追補 A: 実行が途絶えた bootstrap の復旧（要件 7 — PR #11599）

実装完了後の運用で、bootstrap の途中でプロセスが落ちた状態から、GROWI 自身の手段（サーバの再起動 / admin UI）では復帰できないことが判明した。原因は 1 つの実装ミスではなく、本 design が別々の箇所で決めた 3 つの判断が重なった結果である。

**用語**: 以下では、bootstrap を実行していたプロセスが落ちたあと、状態だけが `running` / `verifying` のまま残っている状況を「実行が途絶えた bootstrap」と呼ぶ。プロセスがまだ動いているかどうかは `bootstrapHeartbeatAt`（実行中のプロセスが定期的に書き込む時刻）の新しさで見分ける。

### 何が重なっていたか

| 経路 | 本 design での決定 | 実行が途絶えた bootstrap に対して起きたこと |
|---|---|---|
| 起動時の正規化（tasks 1.4） | `running` かつ `bootstrapInstanceId` が null の doc を `failed` に書き換える | instanceId は bootstrap の開始時（`heartbeat.acquireInstance()`）に書かれるため、プロセスが落ちても残る。復旧させたい doc がちょうど条件から外れる |
| `bootstrapHeartbeatAt` を見たやり直し（tasks 4.1 / BootstrapTriggerResolver） | `running` かつ heartbeat が古ければ `resumeFromCursor` | この行に到達するのは `VAULT_BOOTSTRAP_ON_START` が `true` / `force` のときだけ。既定の `false` では判定自体が呼ばれない |
| admin UI（tasks 5.4） | 状態が `running` / `verifying` なら再構築ボタンを押せなくする（二重起動の抑止） | プロセスが動いているかを区別しないため、誰も処理していない状態でも押せない |

`verifying` は `running` より深い行き止まりだった。BootstrapTriggerResolver は `verifying` を無条件で skip とし、起動時の正規化も対象にしていなかった。待つ処理は同じプロセスの中で回っているので、その最中にプロセスが落ちれば誰も先に進められない。

なお `POST /_api/v3/vault/wipe` は状態を検査しておらず、state machine の `forceOverride` はどの状態からでも有効なので、API を直接呼ぶ経路だけは生きていた。UI からは到達できない。

### プロセスが動いているかの判断を 1 か所に置く

判断を `runner-liveness.ts`（純関数のみ、I/O なし）にまとめ、起動時の正規化と `getStatus()` の双方がこれを使う。2 か所が「実行が途絶えた」の定義で食い違わないことが目的（要件 7.4）。

```
resilience/runner-liveness.ts
  isBootstrapInFlight(state)            -- running / verifying かどうか
  isStaleBootstrapRunner({ state, heartbeatAt, staleThresholdMs, now? })
```

判断の材料は `bootstrapHeartbeatAt` の新しさだけとする（要件 7.2）。`running` / `verifying` 以外の状態では、heartbeat がどれだけ古くても false を返す。`running` / `verifying` なのに heartbeat が一度も書かれていない場合は「途絶えた」と扱う（bootstrap は処理を始める前に必ず 1 つ書き込むので、無いということは誰も実行していない）。

barrel（`resilience/index.ts`。この配下のモジュールを外部へ公開する唯一の入口）からこの関数を export する。起動時の正規化は `features/growi-vault/server/index.ts` にあって resilience layer の外側なので、barrel 以外から内部モジュールを直接 import しない原則（tasks 4.4）に従う。

「古い」と判断する時間は `app:vaultBootstrapHeartbeatStaleMs`（既定 60 秒）を呼び出し側から渡す。`runVaultSyncStateMigration` が configManager を直接読まないので、テストから明示的な値を与えられる。

### 起動時の正規化

対象は「`running`、または `bootstrapRunId` の無い `verifying` で、かつプロセスが動いていない」doc で、`failed` に書き換える。`failed` は運用者と自動再試行のどちらからでも扱える状態である（要件 3.1）。

`bootstrapRunId` のある `verifying` は書き換えない。作り直しは vault-manager が続けており、起動後に記録を待つのを再開するため（要件 7.1、growi-vault-page-placement の要件 7.4）。

書き換えるときは WARN ログに状態・heartbeat の時刻・instanceId を残す。運用者が「なぜ状態が変わったのか」を後から追えるようにするため。

### 状態の公開と admin UI

`BootstrapStatus` に 2 つのフィールドを追加する。

| フィールド | 意味 |
|---|---|
| `heartbeatAt` | 実行中のプロセスが最後に書いた時刻。運用者が古さを目で確認できる |
| `isStaleRunner` | `running` / `verifying` なのにプロセスが動いていないとき true |

判断はサーバ側で行い、結論だけを `GET /_api/v3/vault/status` に載せる（要件 7.5）。「古い」と判断する時間はサーバの設定値なので、client 側が `heartbeatAt` から同じ判断を組み立てる作りにすると、設定を変えても UI に伝わらず、判断基準が 2 か所に分かれてしまう。

admin UI は再構築ボタンを押せるかどうかを `isStaleRunner` に従わせ、実行が途絶えているときは押せるようにする。あわせて警告文を表示する（要件 7.6）。状態が `running` と表示されたまま破壊的な操作のボタンが押せると、運用者には UI の不具合に見えて押せないため、「進捗が報告されていないので押せるようにしている」ことを文章で示す。文言は `growi-vault.admin-settings.kill-switch.abandoned-run-notice`。

楽観更新（optimistic update: ボタンを押した直後に画面側の状態を先に書き換える処理）では、`isStaleRunner: false` と現在時刻の `heartbeatAt` を入れる。押した直後は「たった今始まった bootstrap」なので、次のポーリングでサーバの判断が返るまでボタンを再び押せなくするのが正しい。

### Requirements Traceability（追補分）

| 要件 | 実装 | テスト |
|---|---|---|
| 7.1, 7.2, 7.3 | `features/growi-vault/server/index.ts` の `runVaultSyncStateMigration`（step 3） | `server/index.spec.ts`「in-flight state with no live runner」 |
| 7.2, 7.4 | `resilience/runner-liveness.ts` | `resilience/__tests__/runner-liveness.spec.ts`（「古い」と判断する時間の境界 / heartbeat が未記録 / `done` や `failed` など処理が終わっている状態） |
| 7.5 | `bootstrap-runner.ts` の `getStatus()`、`routes/vault-admin.ts` の `GET /status` | `bootstrap-runner.spec.ts`「getStatus() — runner liveness」、`vault-admin.spec.ts` |
| 7.6, 7.7 | `client/admin/VaultAdminSettings.tsx` | `VaultAdminSettings.spec.tsx`（ボタンを押せるかどうか / 警告文の有無） |
| 7.8, 7.9, 7.10 | growi-vault-page-placement（要件 7.1・7.4） | — |

### 残る論点

- **`VAULT_BOOTSTRAP_ON_START` の既定値**: 既定 `false` のままとした。実行が途絶えた bootstrap は再起動で `failed` に落ち、そこから先は要件 1.5 のとおり admin の明示操作で進む。既定を `true` に変えると「env をつけっぱなしにしても安全」という判断（要件 1.3）と別の議論になるため、本追補では触らない。
- **`verifying` の扱い**: `bootstrapRunId` のある `verifying` は、起動時に env の値によらず待つのを再開する。`bootstrapRunId` の無い `verifying` は起動時の正規化が `failed` に落とすため、`VAULT_BOOTSTRAP_ON_START=true` の環境では次の起動でやり直す。BootstrapTriggerResolver の「`verifying` は skip」という行自体は変更していない。
- **プロセスは動いているのに heartbeat の書き込みだけ止まる場合**: 起動時の正規化は再起動しないと走らないため、この状態では admin UI 側でボタンが押せることだけが救いになる。heartbeat の書き込み失敗を検知して自分で状態を `failed` に落とす仕組みは入れていない（`updateOne` の失敗を握り潰さない形にする話であり、別途検討する）。
