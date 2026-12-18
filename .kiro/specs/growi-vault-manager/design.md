# 設計書

## 概要

`apps/growi-vault-manager` は GROWI Vault の内部実行エンジンである。`apps/app`（gateway 側）が `vault_instructions` MongoDB コレクションに書き込む指示を change stream 経由で受信し、共有ファイルシステム上の git bare repository を namespace 単位で維持する。per-user の view ref 合成・`git upload-pack` によるクローン配信・周期的な squash と gc を担い、GROWI のドメイン知識（ACL 評価・PAT 認証・グループ解決）を一切持たない実行エンジンに純化される。

Ts.ED v7.x ベースのマイクロサービスとして、`apps/pdf-converter` のデプロイスケルトン（独立コンテナ・共有 volume・Dockerfile）を継承する。bare repo への object の書き込みは isomorphic-git v1.38.x で実装し、tree の読み取り・pack 生成・delta 圧縮・wire protocol は OS の git binary v2.30+ に委譲する。

### Goals

- `vault_instructions` の change stream を at-least-once 配送で冪等に処理し、namespace ref を常に最新状態に保つ
- 全 5 instruction op（upsert / bulk-upsert / remove / rename-prefix / reset-all）を正確に実行する
- 一時的な失敗があっても、instruction を発行された順のまま反映する。成功しない instruction は、後続を止め続けたり再起動のたびに流し直されたりしない（諦めたと記録する）。`reset-all` は失敗したまま先へ進まない
- instruction を受け取る接続（change stream）が壊れても、再起動なしに処理を再開する
- per-user view ref を namespace tree merge として lazy 合成し、`sourceVersions` キャッシュで重複合成を回避する
- `git upload-pack` spawn による pack streaming で 30,000 ページ規模のクローンをメモリ O(1) で処理する
- namespace ref の squash と `git gc` を外部スケジューラ不要で自走させる

### Non-Goals

- PAT 認証・ACL 評価・グループ解決（apps/app の責務）
- bootstrap 主導・管理 UI（apps/app の責務）
- git push（書き込み）受付（将来 spec）
- bare repo の delta 圧縮・pack format 実装（git binary に委譲）
- shared secret の発行・rotation 機構
- 諦めた `remove` / `rename-prefix` の instruction が古いパスに残す余分なファイルの後始末
- 失敗の原因を分類して、原因ごとに扱いを変えること
- 諦めた instruction を管理者が手動でやり直す操作、apps/app の管理画面への表示
- 反映して ref が進んだあと、`processedAt` が書かれる前に vault-manager が止まった instruction を、次の起動で反映し直さないようにすること（research.md の Decision N の Trade-offs）

---

## 境界コミットメント

### This Spec Owns

- `apps/growi-vault-manager/` 配下の全ファイル（server.ts / controllers / services / models / middlewares / Dockerfile）
- `vault_namespace_state` / `vault_user_views` コレクションの所有（読み書き）
- `vault_sync_state` の resume token / lastProcessedAt / watcherInstanceId フィールドの書き込み
- `vault_instructions` の `processedAt` / `abandonedAt` / `attempts` / `lastError` フィールドへの書き込み（ops の実行後更新）
- 1 件の instruction を処理する手順（読み直し、失敗時の方針の決定、反映の再試行、結果の記録）と、instruction の種類ごとの「失敗時の方針」の表・再試行の間隔
- 「諦めた」という状態（`abandonedAt`）と、その書き込み・集計・保持期間
- instruction を受け取る change stream のつなぎ直し
- 共有 fs 上の bare repo（object pool + namespace refs）の維持

### Out of Boundary

- `vault_instructions` への insert（apps/app の `VaultDispatcher` / `VaultBootstrapper` が所有）
- `vault_sync_state` の `bootstrap*` フィールド（apps/app の `VaultBootstrapper` が所有）
- PAT 認証・ACL 評価・ユーザーグループ解決
- 監査ログの書き込み（apps/app の `VaultGatewayRouter` が所有）
- `@growi/core` の DTO 型定義（gateway spec が主導し、本 spec は import するのみ）

### Allowed Dependencies

- `vault_instructions` コレクション（change stream 購読 + processedAt 書き込み）
- `revisions` コレクション（read-only。body フィールドのみ ID 指定 lookup。pages コレクションは直接 read しない）
- `vault_namespace_state` / `vault_user_views` / `vault_sync_state` コレクション（所有）
- isomorphic-git v1.38.x（blob / tree / commit 書き込み・hash 計算のみ）
- git binary v2.30+（`git upload-pack` 実行のため container image に同梱）
- 共有 filesystem（local / NFS / Filestore — POSIX semantics + atomic rename + 真の file locking 前提）
- `@growi/core` の DTO 型・interface 型（`packages/core/src/interfaces/vault/`）

### Revalidation Triggers

- `@growi/core` の Vault DTO 型の breaking change（ComposeViewRequest / ComposeViewResponse / VaultInstructionPayload 等）
- `vault_instructions` スキーマの変更（op 種別追加・payload 構造変更）
- `compose-view` RPC contract の変更（エンドポイント・リクエスト/レスポンス形式）
- isomorphic-git のメジャーバージョンアップ
- git binary が container image から外れる事態（木の読み取りも `git cat-file --batch` に依存する）
- isomorphic-git を上げて、木を読むときの項目名の検査や並び順が変わる場合（`git-tree-object.ts` は 1.38.8 の検査と並び順を写している）
- container のメモリ上限の既定値や、vault-manager が起動する git の子プロセスを変える場合（heap の上限を上限の 25% にした前提が変わる。research.md の Decision AA）
- GROWI Revision モデルの `body` フィールド形式変更
- ページパスエンコーディング規則の変更（既存 clone 履歴との互換破壊）
- view ref の命名規則（`user-<uid>-view`）を変更する場合（起動時の片付けが消す `anonymous-view` という名前が、利用者の view と衝突しないことを確かめ直す）
- 利用者に対応しない view（複数の相手が共有する view）を作る場合（view の合成は前回の view の commit を親にするため、共有される view の履歴の扱いを先に決める。`../growi-vault-gateway/research.md` の「漏れの経路」参照）
- 公開する sparse-checkout パターン集合（`PUBLISHED_SPARSE_FILTERS`）を変更する場合（object の ID が内容から決まるため、README に載せた clone コマンドと既存クライアントに残る `remote.origin.partialclonefilter` が無効になる。README との突き合わせは単体テストで固定済み）
- `uploadpack.allowReachableSHA1InWant` を有効にする場合（クライアントが object を ID で名指しできるようになるため、要件 5.6 の検査を blob / tree の到達性まで拡張することが前提になる。research.md の Decision D 参照）
- gateway がクライアントの `Git-Protocol` ヘッダを転送し、upload-pack が protocol v2 を使うようになる場合（同検査が v0 の形式のみ解釈するため）
- 「失敗時の方針」の表を変える（種類を足す、方針を変える）場合 → `growi-vault-gateway`（その種類を発行する側）と `growi-vault-resilience`（`reset-all` を発行する側）を確かめ直す
- 諦めた instruction を流し直す、または自動でやり直す仕組みを足す場合（「諦めた instruction は二度と反映されない」という前提が崩れるので、順番の保証を設計し直す）
- `abandonedAt` の意味や保持期間を変える場合 → `/internal/storage-stats` を読む側を確かめ直す
- instruction の処理を並列にする、または vault-manager を複数台で動かす場合（「再試行の間は後続を止める」が成り立たなくなる。`growi-vault-ha`）
- MongoDB のドライバの版を上げる場合（change stream が `error` を出さずに `close` だけで止まる動きと、開始の時刻が「その時刻を含む」動きを、結合テストで確かめ直す）
- 1 つの instruction が複数の namespace に commit を書くようにする場合（「ref が進んだあとの失敗の続きは 1 つ」という前提が崩れる。`NamespaceStateNotRecordedError`）

---

## アーキテクチャ

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph AppsApp [apps/app - gateway]
        VClient[VaultManagerClient]
        VDisp[VaultDispatcher]
        VBoot[VaultBootstrapper]
    end

    subgraph VaultMgr [apps/growi-vault-manager]
        Auth[SharedSecretAuth]
        Compose[ComposeViewController]
        GitProxy[GitProxyController]
        Health[HealthController]
        Watcher[VaultInstructionWatcher]
        Proc[InstructionProcessor]
        Policy[InstructionFailurePolicy]
        Retry[retryWithBackoff]
        NsBuilder[VaultNamespaceBuilder]
        ViewComp[VaultViewComposer]
        RepoSt[VaultRepoStorage]
        PathMap[VaultPathMapper]
        BlobHash[VaultBlobHasher]
        Spawner[VaultUploadPackSpawner]
        Maint[VaultMaintenanceScheduler]
    end

    subgraph Mongo [MongoDB]
        Inst[vault_instructions]
        NsState[vault_namespace_state]
        UserView[vault_user_views]
        SyncState[vault_sync_state]
        Revs[revisions - body lookup only]
    end

    subgraph Shared [shared infrastructure]
        FS[共有 fs bare repo]
        GitBin[(git binary v2.30+)]
    end

    VClient -->|POST /internal/compose-view| Auth
    VClient -->|GET /internal/git/info/refs| Auth
    VClient -->|POST /internal/git/git-upload-pack| Auth
    Auth --> Compose
    Auth --> GitProxy
    Auth --> Health

    Compose --> ViewComp
    ViewComp --> NsState
    ViewComp --> UserView
    ViewComp --> RepoSt

    GitProxy --> Spawner
    Spawner -->|spawn GIT_NAMESPACE=viewRef| GitBin
    GitBin --> FS

    VDisp --> Inst
    VBoot --> Inst
    Inst -.->|change stream| Watcher
    Watcher -->|instruction ID を 1 件ずつ| Proc
    Watcher --> Retry
    Watcher --> SyncState
    Proc --> Inst
    Proc --> Policy
    Proc --> Retry
    Proc --> NsBuilder
    NsBuilder --> Revs
    NsBuilder --> PathMap
    NsBuilder --> BlobHash
    NsBuilder --> RepoSt
    NsBuilder --> NsState

    RepoSt --> FS
    Maint --> RepoSt
    Maint --> NsState
    Maint --> GitBin
```

### Technology Stack

| レイヤー | 選択 / バージョン | 役割 | 備考 |
|---------|----------------|------|------|
| HTTP Server | Ts.ED v7.x | DI + lifecycle + HTTP server | pdf-converter と同スタック |
| Git object I/O | isomorphic-git v1.38.x | blob/tree/commit 書き込み・hash 計算 | pure JS、ネイティブ依存なし |
| Git object 読み取り | git binary（`cat-file --batch`） | tree の読み取り | pack 全体を JS のメモリに載せない（research.md の Decision X） |
| Git protocol | git binary v2.30+ | upload-pack 実行・pack 生成 | container image に `apk add git` |
| Storage（dev） | local filesystem | bind mount | docker-compose で共有 volume |
| Storage（Cloud） | Filestore（GCP managed NFS）必須 | bare repo 物理配置 | POSIX semantics + atomic rename 必須 |
| Data（MongoDB） | Mongoose + MongoDB change stream | vault_* コレクション RW + revisions ID lookup | replica set 必須（既存要件） |
| Logger | @growi/logger（pino） | pod ローカルログ | 監査ログは apps/app に委譲 |

---

## ファイル構成

### vault-manager（新規アプリ）

```
apps/growi-vault-manager/
├── package.json                              # Ts.ED + isomorphic-git + mongoose
├── tsconfig.json                             # strict TypeScript
├── docker/
│   ├── Dockerfile                            # build: node:24-bookworm / release: dhi.io dev (git binary)
│   ├── Dockerfile.dockerignore               # build-context trimming
│   └── docker-entrypoint.ts                  # root prepares /data repo, sets the heap limit, then drops to node (uid 1000)
├── src/
│   ├── server.ts                             # Ts.ED bootstrap + DI container
│   ├── controllers/
│   │   ├── compose-view-controller.ts        # POST /internal/compose-view
│   │   ├── git-proxy-controller.ts           # GET /internal/git/info/refs, POST /internal/git/git-upload-pack
│   │   ├── health-controller.ts             # GET /health
│   │   └── storage-stats-controller.ts      # GET /internal/storage-stats
│   ├── services/
│   │   ├── vault-instruction-watcher.ts     # change stream 購読・drain・順番・つなぎ直し
│   │   ├── vault-instruction-processor.ts   # 1 件の instruction の処理（読み直し・方針・反映の再試行・結果の記録）
│   │   ├── instruction-failure-policy.ts    # instruction の種類ごとの「失敗時の方針」と再試行の間隔
│   │   ├── retry-with-backoff.ts            # 間隔を空けて繰り返す。停止の合図で打ち切る
│   │   ├── vault-namespace-builder.ts       # instruction → blob/tree/commit + ref 更新
│   │   ├── vault-view-composer.ts           # 複数 namespace tree merge → user view ref
│   │   ├── vault-repo-storage.ts            # bare repo 物理操作の抽象（git object I/O）
│   │   ├── git-cat-file-reader.ts           # 長く動かす `git cat-file --batch` 1 本で object を読む
│   │   ├── git-tree-object.ts               # tree object の解析（項目名の検査と並び順は isomorphic-git と同じ）
│   │   ├── vault-path-mapper.ts             # ページパス → base filePath（エンコード・orphan、suffix なし）
│   │   ├── vault-tree-normalizer.ts         # merged tree の compose-time 正規化（大小衝突 suffix）
│   │   ├── vault-blob-hasher.ts             # isomorphic-git hashObject
│   │   ├── vault-pkt-line.ts                # want 区間の pkt-line 解析（純関数）
│   │   ├── vault-want-guard.ts              # 本文先頭の peek + ビュー ref からの到達性確認
│   │   ├── vault-sparse-filter.ts           # 公開する sparse filter 集合と絞り込み指定の判定
│   │   ├── vault-legacy-anonymous-view.ts   # 起動時に anonymous-view の ref・HEAD・記録を消す
│   │   ├── vault-upload-pack-spawner.ts     # git upload-pack 子プロセス起動
│   │   └── vault-maintenance-scheduler.ts  # squash + 周期 gc 自走スケジューラ
│   ├── models/
│   │   ├── revision.ts                      # read-only (_id, body のみ・ID lookup 用)
│   │   ├── vault-instruction.ts             # change stream watch + processedAt / abandonedAt 更新
│   │   ├── vault-namespace-state.ts         # owned（namespace → commitOid + version）
│   │   ├── vault-user-view.ts               # owned（per-user view cache）
│   │   └── vault-sync-state.ts              # resumeToken / lastProcessedAt / watcherInstanceId
│   └── middlewares/
│       └── shared-secret-auth.ts            # Authorization: Bearer <secret> constant-time 検証
└── README.md
```

### instruction の処理のテストの配置

1 件の instruction の処理は DB の文書の状態を確かめる必要があるため、単体テスト（`.spec.ts`）ではなく、実際の MongoDB を使う結合テストに置く。

```
apps/growi-vault-manager/src/
├── services/
│   ├── retry-with-backoff.spec.ts
│   ├── instruction-failure-policy.spec.ts
│   ├── vault-instruction-watcher.spec.ts
│   ├── vault-instruction-watcher.reconnect.spec.ts            # つなぎ直しのループ（待ち時間を差し替える）
│   ├── vault-namespace-builder.bulk-missing-revision.spec.ts  # 実際の bare repo で bulk-upsert の飛ばし方を確かめる
│   └── vault-namespace-builder.state-not-recorded.spec.ts     # NamespaceStateNotRecordedError と completeRecording
└── __tests__/
    ├── vault-instruction-processor.integ.ts                   # 1 件の処理（実際の MongoDB、applyInstruction だけ mock）
    ├── vault-instruction-processor.real-builder.integ.ts      # 実際の bare repo で記録だけの再試行を確かめる
    ├── vault-instruction-model.integ.ts
    ├── vault-instruction-watcher.integ.ts                     # 順番・諦める・停止・以前の版の失敗
    ├── vault-instruction-watch-start.integ.ts                 # 再開位置なしで開いても取りこぼさない
    ├── vault-instruction-watcher.reconnect.integ.ts           # 接続を壊して、つなぎ直しを確かめる
    └── setup/
        ├── with-server-stopped.ts                             # テスト用サーバーを止めてから文書を置く
        └── instruction-integ-helpers.ts                       # 結合テストの共通の補助関数
```

### 既存ファイルへの修正

- `pnpm-workspace.yaml` — `apps/growi-vault-manager` を workspace に追加（自動検出されない場合のみ）
- `turbo.json`（root）— vault-manager の build / dev / test task 設定を追加
- `docker-compose.yml` — vault-manager サービスと共有 volume の定義を追加

---

## Dockerfile 構成戦略

vault-manager は `VaultUploadPackSpawner` が `git upload-pack` を spawn するため、release stage に **git binary v2.30+ が必須**（apps/app の DHI distroless にはない制約）。distroless に git を持ち込むと共有ライブラリの tracking コストが高いため、release stage には git/bash/coreutils を含む DHI dev variant（`dhi.io/node:24-debian13-dev`）を採用する。

---

## 要件トレーサビリティ

| 要件 | サマリ | コンポーネント |
|------|--------|--------------|
| 1.1–1.6 | change stream 購読・冪等処理 | VaultInstructionWatcher, InstructionProcessor, VaultInstructionModel |
| 2.1–2.8 | 全 op の namespace tree 更新 | VaultNamespaceBuilder, VaultPathMapper, VaultBlobHasher, VaultRepoStorage |
| 3.1–3.8 | ページパス純関数マッピング | VaultPathMapper |
| 4.1–4.12 | per-user view 合成・キャッシュ・tree 正規化 | ComposeViewController, VaultViewComposer, VaultTreeNormalizer |
| 5.1–5.5 | git smart HTTP lower-half | GitProxyController, VaultUploadPackSpawner |
| 5.6–5.8 | ビュー外 object の要求の拒否・解析範囲と作業量の制限 | GitProxyController, VaultWantGuard, VaultPktLine |
| 5.9–5.11 | 配信する partial clone の絞り込み指定の限定と公開 | GitProxyController, VaultSparseFilter, VaultUploadPackSpawner |
| 6.1–6.7 | メンテナンス自走スケジューリング | VaultMaintenanceScheduler |
| 7.1–7.5 | shared secret 認証 | SharedSecretAuth |
| 8.1–8.4 | health endpoint | HealthController |
| 9.1–9.5 | bare repo ストレージ抽象化 | VaultRepoStorage |
| 10.1–10.4 | アプリスケルトン・デプロイ | server.ts, Dockerfile, docker-compose |
| 11.1–11.5 | storage stats RPC | StorageStatsController, VaultMaintenanceScheduler |
| 12.1–12.7 | 利用者に対応しない view の起動時の片付け | VaultLegacyAnonymousView, VaultRepoStorage, server-runtime.ts |
| 13.1–13.3 | 失敗したらその場で再試行し、その間は後続を進めない | InstructionProcessor, retryWithBackoff, VaultInstructionWatcher（1 本の列） |
| 13.4 | 合計およそ 1 分で打ち切る | InstructionFailurePolicy（`BOUNDED_RETRY_SCHEDULE`） |
| 13.5 | 記録だけ失敗したら記録だけ再試行 | InstructionProcessor, VaultNamespaceBuilder（`NamespaceStateNotRecordedError`） |
| 13.6 | 再試行中の停止で未処理のまま残す | VaultInstructionWatcher, InstructionProcessor, retryWithBackoff（`AbortSignal`） |
| 13.7 | drain にも再試行を適用 | VaultInstructionWatcher → InstructionProcessor |
| 14.1–14.4 | 使い切ったら諦める・区別して記録する・流し直さない | InstructionProcessor, VaultInstructionModel（`markAbandoned`, `abandonedAt`, `drainCursor`） |
| 14.5 | `reset-all` は諦めた instruction に手を加えない | VaultInstructionModel（`supersedeUnprocessedBefore`） |
| 14.6 | 失敗の原因で扱いを変えない | InstructionProcessor, InstructionFailurePolicy |
| 15.1–15.3 | 種類ごとの方針 | InstructionFailurePolicy（`FAILURE_POLICY_BY_OP`） |
| 15.4, 15.5 | 「成功するまで」の再試行と、長引く再試行の通知 | InstructionProcessor, InstructionFailurePolicy（`UNBOUNDED_RETRY_SCHEDULE`, `shouldReportRetry`） |
| 15.6 | 方針の無い種類はすぐ諦める | InstructionProcessor, InstructionFailurePolicy（`failurePolicyFor`） |
| 16.1 | 諦めたときにエラーを 1 回 | InstructionProcessor |
| 16.2 | 統計に諦めた件数を含める | StorageStatsController, VaultInstructionModel（`countAbandoned`） |
| 16.3 | 諦めた記録を保つ | VaultInstructionModel（`abandonedAt` の TTL 索引、30 日） |
| 17.1–17.3 | 以前の版が残した失敗した instruction | VaultInstructionWatcher, VaultInstructionModel（`abandonLegacyFailures`）, InstructionProcessor（試行回数は諦めるときにだけ書く） |
| 18.1–18.7 | 接続が壊れたらつなぎ直す | VaultInstructionWatcher, retryWithBackoff, InstructionProcessor（処理の直前の読み直し） |

---

## コンポーネントとインタフェース

### コンポーネントサマリー

| コンポーネント | レイヤー | Intent | 要件カバレッジ |
|--------------|---------|--------|--------------|
| ComposeViewController | HTTP Controller | POST /internal/compose-view の RPC handler | 4.1, 4.7 |
| GitProxyController | HTTP Controller | git smart HTTP lower-half（spawn pipe） | 5.1–5.5 |
| HealthController | HTTP Controller | GET /health の監視用エンドポイント | 8.1–8.4 |
| StorageStatsController | HTTP Controller | GET /internal/storage-stats（admin UI 観測用） | 11.1–11.5, 16.2 |
| VaultInstructionWatcher | Service | change stream 購読・drain・順番・つなぎ直し | 1.1, 1.2, 1.6, 13.2, 13.6, 13.7, 17.1, 18.1–18.3, 18.5–18.7 |
| InstructionProcessor | Service | 1 件の instruction を、読み直しから結果の記録まで処理する | 1.3–1.5, 13.1, 13.3, 13.5, 14.1, 14.6, 15.4–15.6, 16.1, 17.3, 18.4 |
| InstructionFailurePolicy | Service | instruction の種類ごとの「失敗時の方針」と再試行の間隔 | 13.4, 15.1–15.3, 15.5, 15.6 |
| retryWithBackoff | Service | 間隔を空けて繰り返す。停止の合図で打ち切る | 13.1, 13.6, 15.4, 18.2, 18.7 |
| VaultNamespaceBuilder | Service | instruction → blob/tree/commit + ref 更新 | 2.1–2.8, 13.5 |
| VaultInstructionModel | Model | `vault_instructions` の読み書き | 1.2, 14.2–14.5, 16.2, 16.3, 17.1, 17.2 |
| VaultViewComposer | Service | namespace merge → user view ref（delta merge + cache） | 4.2–4.8 |
| VaultTreeNormalizer | Service | merged tree のエントリ名正規化（大小衝突 suffix + 名前の長さの上限） | 4.9–4.12 |
| VaultRepoStorage | Service | bare repo object I/O 抽象 | 9.1–9.5, 12.2, 12.6 |
| VaultPathMapper | Service | pagePath → filePath 純関数 | 3.1–3.8 |
| VaultBlobHasher | Service | git blob OID 計算（isomorphic-git） | 2.1, 2.2 |
| VaultUploadPackSpawner | Service | git upload-pack 子プロセス起動（検査済み本文の先頭を書き戻す） | 5.1–5.5 |
| VaultPktLine | Service | want 区間の pkt-line 解析（純関数） | 5.6, 5.7 |
| VaultWantGuard | Service | 本文先頭の peek + ビュー ref からの到達性確認 | 5.6–5.8 |
| VaultSparseFilter | Service | 公開する sparse-checkout パターン集合・その object ID の算出・絞り込み指定の判定・repo への設置 | 5.9–5.11 |
| VaultMaintenanceScheduler | Service | squash + gc 自走スケジューラ | 6.1–6.7 |
| VaultLegacyAnonymousView | Service | 起動時に `anonymous-view` の ref・HEAD・記録を消す | 12.1–12.7 |
| SharedSecretAuth | Middleware | Bearer token constant-time 検証 | 7.1–7.5 |

---

### HTTP Controllers

#### ComposeViewController

| フィールド | 詳細 |
|-----------|------|
| Intent | apps/app からの compose-view 指示を受け、namespace 集合を tree merge して user view ref を更新する |
| 要件 | 4.1, 4.7 |

**API Contract**

| Method | Endpoint | Auth | Body | Response | Errors |
|--------|----------|------|------|----------|--------|
| POST | `/internal/compose-view` | Bearer | ComposeViewRequest | ComposeViewResponse | 400, 401, 500 |

```typescript
// @growi/core から import
interface ComposeViewRequest {
  readonly userId: string;      // GROWI のユーザー ID
  readonly namespaces: ReadonlyArray<string>;
}

interface ComposeViewResponse {
  readonly viewRef: string;     // 'user-<uid>-view'
  readonly commitOid: string;   // 40-char SHA-1
}
```

委譲先: `VaultViewComposer.compose(userId, namespaces)`

`userId` が空でない文字列でなければ（`null` を含む）、合成を呼ばずに 400（`BadRequest`）を返す。view ref も `vault_user_views` の記録も作らない（要件 4.7）。型の上では `string` だが、別プロセスから届く値なので受け口で確かめる。

---

#### GitProxyController

| フィールド | 詳細 |
|-----------|------|
| Intent | apps/app から forward された git smart HTTP request を受け、`git upload-pack` を spawn してレスポンスを返す |
| 要件 | 5.1–5.5 |

**API Contract**

| Method | Endpoint | Headers | 動作 |
|--------|----------|---------|------|
| GET | `/internal/git/info/refs?service=git-upload-pack` | `X-Vault-View-Ref` | `--advertise-refs` モードで spawn、stdout を stream |
| POST | `/internal/git/git-upload-pack` | `X-Vault-View-Ref` | `--stateless-rpc` モードで spawn、body を stdin に pipe |

**Implementation Notes**
- `X-Vault-View-Ref` ヘッダから viewRef を取得し、`GIT_NAMESPACE=<viewRef>` を spawn 環境変数に設定
- stdout を HTTP body に直接 pipe（Node.js プロセスはメモリ O(1)）
- プロセスエラー時は 502、タイムアウト・クライアント切断時はプロセスを kill

---

#### HealthController

| フィールド | 詳細 |
|-----------|------|
| Intent | MongoDB 接続・change stream・bare repo 到達性を報告する監視用 endpoint |
| 要件 | 8.1–8.4 |

**API Contract**

| Method | Endpoint | Auth | Response（正常） | Response（異常） |
|--------|----------|------|----------------|----------------|
| GET | `/health` | なし | 200 `{"status":"ok"}` | 503 `{"status":"error","details":{...}}` |

---

#### StorageStatsController

| フィールド | 詳細 |
|-----------|------|
| Intent | apps/app の admin UI に bare repo のストレージ使用状況を提供する。`vault_namespace_state` の owner 越境を回避するための専用 RPC |
| 要件 | 11.1–11.5, 16.2 |

**API Contract**

| Method | Endpoint | Auth | Response | Errors |
|--------|----------|------|----------|--------|
| GET | `/internal/storage-stats` | Bearer | StorageStatsResponse に `abandonedInstructionCount: number` を足したもの | 401, 500 |

```typescript
// @growi/core から import
interface StorageStatsResponse {
  readonly namespaceCount: number;        // vault_namespace_state の distinct namespace 数
  readonly totalCommitCount: number;       // 全 namespace の commit chain depth の合計
  readonly looseObjectCount: number;       // bare repo 内の loose object 数
  readonly repoSizeBytes: number;          // bare repo ディレクトリの総バイト数
  readonly lastSquashAt: string | null;    // ISO 8601、未実行時は null
  readonly lastGcAt: string | null;        // ISO 8601、未実行時は null
}
```

owner 越境を避け `vault_namespace_state` の集約と git 統計（`git count-objects` 等）で取得する。`lastSquashAt` / `lastGcAt` は `VaultMaintenanceScheduler.getStatus()` から取得し、未実行時は null。O(repo size) の重い走査は行わない。

`abandonedInstructionCount` は、いま残っている諦めた instruction の件数（`VaultInstructionModel.countAbandoned()`）である。諦めた記録は 30 日で消えるので、累計ではない。この項目は `@growi/core` の `StorageStatsResponse` 型には含めず、controller が応答に足している。

---

### Services

#### VaultInstructionWatcher

| フィールド | 詳細 |
|-----------|------|
| Intent | instruction を受け取り、発行された順に 1 件ずつ `processInstruction` に渡す。接続・drain・順番・つなぎ直しを持つ |
| 要件 | 1.1, 1.2, 1.6, 13.2, 13.6, 13.7, 17.1, 18.1–18.3, 18.5–18.7 |

```typescript
interface VaultInstructionWatcher {
  start(): Promise<void>;  // 接続を開き、未処理の instruction の ID を読んだ時点で戻る
  stop(): Promise<void>;   // 停止の合図を出し、列が終わるのを待ち、接続を閉じる
}

interface VaultInstructionWatcherOptions {
  // 再試行とつなぎ直しの待ち時間の実装。省略すると実際に待つ（sleepUnlessAborted）
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function createVaultInstructionWatcher(options?: VaultInstructionWatcherOptions): VaultInstructionWatcher;
```

**1 本の列**: instruction の処理と、つなぎ直しを、1 本の Promise の列につないで 1 件ずつ実行する。この直列の処理は順番のためだけでなく正しさのために必要である。`commitAndUpdateRef` は排他なしで親の commit を読んで ref を進めるので、同じ namespace への 2 つの書き込みが同時に走ると一方が失われる。

**`connect()`（起動とつなぎ直しで共通）**:

1. 保存した再開位置（`vault_sync_state.resumeToken`）を読む
2. change stream を開く。再開位置があればそこから、無ければサーバーの時刻から開く。サーバーの時刻は、過半数に書き込みが確定した時点（`readConcern: majority` の読み取りが返す `operationTime`、`VaultInstructionModel.currentOperationTime()`）を使う。この時点より前の書き込みはすべて確定していて、あとの drain の問い合わせから見える（research.md の「T の取り方」）。開始の時刻は「その時刻を含む」ので、時刻を取る直前に書かれた instruction は、drain と接続の両方から届くことがある。2 回目は処理の直前の読み直しで飛ばす
3. 受け取りの処理を付ける。drain が終わるまでに届いた instruction は、ID だけをためておく
4. `abandonLegacyFailures()` を呼ぶ（要件 17.1。本書「Migration Strategy」）。1 件以上を諦めたら、件数だけを error として 1 回出す
5. 未処理の instruction の ID を、`drainCursor()` の条件と順番（`{ processedAt: null, abandonedAt: null }`、`issuedAt`・`_id` の順）で最初に全部読む。cursor を開いたまま 1 件ずつ処理することはしない。drain の中で再試行する（1 件につき最大 60 秒、`reset-all` は無期限）ので、MongoDB の cursor の時間切れ（10 分）を超えうるためである。読む ID の件数に比例してメモリを使う（research.md の Decision S）
6. 読んだ ID を順に `processInstruction` に渡す（要件 13.7）。続けて、3 でためておいた ID を届いた順に渡す。ためておく仕組みは、順番のためではない（drain は列の上で動くので、列に直接つないでも drain のあとに処理される）。drain で処理した instruction について再開位置を保存しないことと、drain の件数に含めることのために残している
7. drain が終わったら、info で `vault-instruction-watcher: drain complete` を 1 行出す（本書「Monitoring」）

`connect()` はつなぎ直しのたびにも実行するので、4 の「以前の版の失敗を諦める」と 7 のログは、起動のときだけでなく、つなぎ直しのたびにも出る。

**`start()`**: 手順 1〜5（接続を開き、以前の版の失敗を諦め、未処理の instruction の ID を読む）が終わった時点で戻る。これらの失敗は起動の失敗である（`start()` が reject する）。読んだ instruction の処理（再試行を含む）と手順 6・7 は、列の上で、起動の完了を待たせずに行う。`server-runtime.ts` は `start()` が戻ったあとでメンテナンスの scheduler と HTTP サーバー（クローンの配信と `/health`）を始めるので、drain の終わりを `start()` で待つと、成功しない instruction があるだけで起動が 1 分以上遅れ、`reset-all` が成功しない間は起動が終わらない。そのあいだ `/health` が応答せず、生存確認で落とされて再起動を繰り返す（research.md の Decision T）。

**drain のあとに届いた instruction**: ID を 1 本の列につなぐ。処理が終わったら、その instruction の再開位置を保存する。結果が `'aborted'` のときは保存しない。

**停止**: `processInstruction` が `'aborted'` を返したら、watcher は停止の合図を出し、drain も列も残りの instruction を処理しない（打ち切った instruction より後の instruction を先に処理しない）。`stop()` は停止の合図を出し、列が終わるのを待ってから接続を閉じる。

**想定外の失敗**: drain の処理の途中で想定外の失敗が起きた場合（`processInstruction` は reject しないので、通常は起きない）は、接続が壊れたときと同じ扱いにして、つなぎ直しから drain し直す。何も処理されないまま止まった状態を残さない。

**接続が壊れたとき**: 本書「接続のつなぎ直し」。

---

#### 接続のつなぎ直し

要件 18 に対応する。

```mermaid
sequenceDiagram
  participant CS as change stream
  participant W as Watcher
  participant P as 1 本の列
  CS->>W: error、または停止を求めていない close
  W->>W: 壊れたことをログに出す。この接続から届く instruction は受け付けない
  W->>P: つなぎ直しを列につなぐ
  Note over P: 処理中の instruction（再試行を含む）が終わるのを待つ
  P->>W: 古い接続を閉じる。開いた直後に壊れる接続が続いていれば待つ
  loop 成功するか、停止を求められるまで（間隔を空けて）
    P->>W: connect()
    W->>CS: 再開位置、またはサーバーの時刻から開く
    W->>W: 未処理の instruction を drain する
  end
```

- **壊れたと判断する条件**: change stream の `error`、および停止を求めていないのに届いた `close`。接続は `error` を出さずに `close` だけを出して止まることがある（サーバー側で cursor が打ち切られた場合や、コレクションが消えた場合。このとき接続は閉じた状態にもならず、以後の instruction は届かない。MongoDB のドライバ 4.17.2 で実測。research.md の「指示を受け取る接続のエラー」）。そのため `close` も `error` と同じに扱う。`error` と `close` が続けて届いても、つなぎ直しは 1 回だけ列につなぐ。この動きはドライバの版に依存するので、ドライバを上げるときは結合テストで確かめ直す（Revalidation Triggers）。
- 停止の最中なら何もしない。すでに別の接続に置き換わった古い接続のイベントも無視する。
- **つなぎ直しの手順**: 列の順番が来たら、壊れた接続がすでに別の接続に置き換わっていれば何もしない。そうでなければ古い接続を閉じ、`retryWithBackoff(connect, UNBOUNDED_RETRY_SCHEDULE)` を、成功するか停止を求められるまで実行する（要件 18.2、18.7）。つなぎ直しの失敗は、`shouldReportRetry` が true の試行（1 回目と、以後 20 回ごと）で error、それ以外は debug で出す。つなぎ直しが終わったら、結果を info で出す。
- **使えない再開位置を捨てる**: 保存した再開位置で開いた接続が、instruction を 1 件も届けないうちに壊れたら、その再開位置は使えないとみなす。つなぎ直しの各試行の前に `vault_sync_state` の再開位置を消し（`VaultSyncStateModel.clearResumeToken()`）、次の `connect()` はサーバーの時刻から開く。再開位置の壊れ方によっては、接続を開いた時点ではエラーにならず、最初の instruction が届いた時点でエラーになる（その instruction は接続からは届かず、つなぎ直しのあとの drain が拾う。実測）。起動のときに使えない再開位置が保存されていた場合も、起動は成功し、そのあとの `error` からつなぎ直しに入る。
- **開いた直後に壊れる接続が続くとき**: 間隔を空けずにつなぎ直し続けない。「instruction を 1 件も届けず、かつ 5 分未満で壊れた」接続が n 回続いたら、つなぎ直しの前に、再試行と同じ間隔の並び（1・2・4・8・15・30 秒）の n 番目（最長 30 秒）だけ待つ。instruction を届けた接続、または 5 分以上つながっていた接続（健全な接続）が壊れたときは、回数を 0 に戻してすぐにつなぎ直す。5 分は、つなぎ直しの最長の間隔より長く、定期的に打ち切られる接続が出す error のログの量も抑える長さである（research.md の Decision R）。
- **壊れたことのログ**: 1 回の切断につき 1 回出す。回数が 0（健全な接続が壊れた）のときと、続けて壊れた回数が 1 回目・以後 20 回ごとのときに error、それ以外（続けて壊れた 2〜20 回目など）は debug にする（要件 18.6）。でたらめな再開位置で開いた接続は `close` が先に届くので、そのときのログにはエラーの内容が入らない（ドライバが、閉じたあとの `error` を落とすため。受け入れた制約）。
- **つなぎ直しの前後で同じ instruction が 2 回届いた場合**: 処理の直前の読み直しで、処理済みと諦めた instruction を飛ばす（要件 18.4）。

**状態**: `接続中（drain 中）` → `接続中（受け取り中）` → `つなぎ直し中` → `接続中（drain 中）` …。どの状態からも `停止` に移る。メモリの中の状態（ためた ID、列）は停止すると失われるが、未処理の instruction は次の起動の drain で拾う。

---

#### 1 件の instruction の処理

```mermaid
flowchart TD
  start([instruction の ID を受け取る]) --> load[DB から読み直す<br/>成功するまで再試行]
  load --> done{無い・処理済み・諦めた?}
  done -- はい --> skipped([skipped])
  done -- いいえ --> lookup{種類が方針の表にある?}
  lookup -- いいえ --> abandon
  lookup -- はい --> apply[反映する]
  apply -- 成功 --> mark[処理済みと記録する<br/>成功するまで再試行]
  apply -- 失敗 --> more{方針に従って<br/>まだ再試行する?}
  more -- はい --> wait[間隔を空ける] --> apply
  more -- いいえ --> abandon[諦めたと記録する<br/>成功するまで再試行]
  mark --> processed([processed])
  abandon --> abandoned([abandoned])
  load -. 停止の合図 .-> aborted([aborted: 未処理のまま残す])
  wait -. 停止の合図 .-> aborted
  mark -. 停止の合図（1 回は試したあと） .-> aborted
  abandon -. 停止の合図 .-> aborted
```

- 「反映する」が `NamespaceStateNotRecordedError` で失敗した場合、次の試行では反映をやり直さず、エラーが持っている続き（`completeRecording`、`vault_namespace_state` の更新）だけを実行する。
- 方針が「成功するまで再試行を続ける」の場合、「まだ再試行する?」は常に「はい」になる。
- 列は、この処理が `processed` / `skipped` / `abandoned` のどれかを返すまで、次の instruction に進まない。`aborted` を返したら、列は残りの instruction を処理せずに終わる。

---

#### InstructionProcessor

| フィールド | 詳細 |
|-----------|------|
| Intent | 1 件の instruction を、読み直しから結果の記録まで処理する（`vault-instruction-processor.ts`） |
| 要件 | 1.3–1.5, 13.1, 13.3, 13.5, 14.1, 14.6, 15.4–15.6, 16.1, 17.3, 18.4 |

```typescript
type InstructionOutcome = 'processed' | 'skipped' | 'abandoned' | 'aborted';

interface ProcessInstructionOptions {
  readonly signal: AbortSignal;
  // 待ち時間の実装。渡さなければ実際に待つ。結合テストでは待たない実装を渡す
  readonly sleep?: RetryOptions['sleep'];
}

function processInstruction(instructionId: string, options: ProcessInstructionOptions): Promise<InstructionOutcome>;
```

- **前提**: 呼び出し側が同時に 2 件以上を呼ばない（直列の処理は VaultInstructionWatcher の責務）。この関数は reject しない。
- **読み直し**: 処理の直前に instruction を DB から読み直す。無い・処理済み・諦めたのどれかなら `'skipped'` を返す（要件 1.3、18.4）。読み直し自体の失敗は、`UNBOUNDED_RETRY_SCHEDULE` で成功するまで再試行する。停止の合図が先に出ていれば試さずに `'aborted'` を返す。
- **方針を引く**: DB から読んだままの `op` の文字列を `failurePolicyFor` で引く。表に無ければ、反映を試みずに諦める（`attempts` は 0、`lastError` は `op "<op>" has no failure policy`。要件 15.6）。表にあった場合だけ、型の付いた instruction に変換して反映に渡す。
- **反映の再試行**: `VaultNamespaceBuilder.applyInstruction` を、方針の間隔（`scheduleFor(policy)`）で再試行する。`NamespaceStateNotRecordedError` で失敗したら、以後の試行では反映の代わりにエラーが持つ `completeRecording` を実行する（要件 13.5）。失敗の内容によって、再試行の回数や諦めるかどうかを変えない（要件 14.6）。エラーの種類で変わるのは「次の試行で何を実行するか」だけである。
- **結果の記録**:
  - 反映に成功したら、`markProcessed()` を `UNBOUNDED_RETRY_SCHEDULE` で成功するまで再試行する。反映をやり直さない。停止の合図がすでに出ていても、処理済みの記録は必ず 1 回は試す（その 1 回が終わると打ち切る）。試さないと、通常の停止のたびに、反映を終えた instruction が次の起動でもう一度反映される（research.md の Decision N）。
  - 再試行を使い切ったら、`markAbandoned(attempts, lastError)` を同じく成功するまで再試行する。こちらは、停止の合図が先なら試さずに打ち切る。
  - 記録の再試行を停止の合図で打ち切ったら `'aborted'` を返す。
- **試行回数**: 試行の回数と失敗の内容は、メモリの中で数え、諦めるときにだけ DB に書く。再試行のたびには書かない（要件 17.3 の前提。research.md の Decision L）。
- **最後に処理した時刻**: 処理済みにしたあと、`vault_sync_state.lastProcessedAt` を更新する。この更新の失敗は warn にとどめ、結果に影響させない。
- **結果ごとの状態**: `'processed'` は `processedAt` が入っている。`'abandoned'` は `abandonedAt`・`attempts`・`lastError` が入り、`processedAt` は null のまま。`'aborted'` は instruction の文書を変えていない（反映に成功していれば Vault には反映済みで、次の起動でもう一度反映される）。
- **ログ**（logger 名は `growi:vault-manager:vault-instruction-processor`）:
  - 反映の失敗ごと: debug
  - 諦めたとき: error を 1 回（識別子・種類・試行した回数・最後の失敗の内容。要件 16.1）
  - 方針が「成功するまで」の反映の再試行と、読み直し・記録の再試行: `shouldReportRetry` が true の試行（1 回目と、以後 20 回ごと）で error、それ以外は debug（要件 15.5）

---

#### InstructionFailurePolicy

| フィールド | 詳細 |
|-----------|------|
| Intent | instruction の種類ごとの「失敗時の方針」と、再試行の間隔を 1 か所で定める（`instruction-failure-policy.ts`） |
| 要件 | 13.4, 15.1–15.3, 15.5, 15.6 |

```typescript
type FailurePolicy =
  | { readonly kind: 'give-up-after-retries' }
  | { readonly kind: 'retry-until-success' };

// upsert / bulk-upsert / remove / rename-prefix → 'give-up-after-retries'
// reset-all → 'retry-until-success'
const FAILURE_POLICY_BY_OP: Readonly<Record<VaultInstructionOp, FailurePolicy>>;

// 表に無い種類（古い種類・未知の種類）には undefined を返す
function failurePolicyFor(op: string): { readonly op: VaultInstructionOp; readonly policy: FailurePolicy } | undefined;

// 失敗のあと 1, 2, 4, 8, 15, 30 秒待つ（合計 60 秒、最大 7 回試行）。使い切ったら終わり
const BOUNDED_RETRY_SCHEDULE: RetrySchedule;
// 同じ間隔で始め、30 秒の間隔で繰り返し続ける
const UNBOUNDED_RETRY_SCHEDULE: RetrySchedule;

function scheduleFor(policy: FailurePolicy): RetrySchedule;

// 1 回目と、以後 20 回ごと（21, 41, …。30 秒間隔で約 10 分ごと）に true
function shouldReportRetry(attempt: number): boolean;
```

- 方針は instruction の種類だけで決まり、失敗の内容は見ない（要件 14.6）。
- 表は `Record<VaultInstructionOp, FailurePolicy>` で持つ。`@growi/core` に種類が足されたとき、方針を決めないとコンパイルが通らない。
- `failurePolicyFor` は DB から読んだままの文字列を受け取る。文書の `op` は型の上では `VaultInstructionOp` だが、実際には古い種類や未知の種類が入りうる。ここがその検査をする入口である（prototype のキーに一致しないよう `Object.hasOwn` で引く）。

---

#### retryWithBackoff

| フィールド | 詳細 |
|-----------|------|
| Intent | 処理を、間隔を空けて繰り返す。停止の合図が来たら打ち切る（`retry-with-backoff.ts`） |
| 要件 | 13.1, 13.6, 15.4, 18.2, 18.7 |

```typescript
interface RetrySchedule {
  readonly delaysMs: readonly number[];  // n 回目の失敗のあとは delaysMs[n - 1] だけ待つ
  readonly repeatLast: boolean;          // true: 使い切ったら最後の間隔で続ける。false: 'exhausted'
}

type RetryResult<T> =
  | { readonly status: 'succeeded'; readonly value: T; readonly attempts: number }
  | { readonly status: 'exhausted'; readonly attempts: number; readonly lastError: unknown }
  | { readonly status: 'aborted'; readonly attempts: number };

interface RetryOptions {
  readonly schedule: RetrySchedule;
  readonly signal: AbortSignal;
  readonly onFailure?: (failure: { readonly attempt: number; readonly error: unknown }) => void;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;  // 既定は sleepUnlessAborted
}

function retryWithBackoff<T>(step: (attempt: number) => Promise<T>, options: RetryOptions): Promise<RetryResult<T>>;
```

- 何を繰り返すか、どの間隔で繰り返すかは呼び出し側が渡す。この関数は instruction のことも接続のことも知らない。反映の再試行、読み直しと記録の再試行、つなぎ直しの 3 つの場面で使う。
- 例外を投げない（`step` の例外は結果として返す。`onFailure` の例外も結果を変えない）。`repeatLast` が true のとき `'exhausted'` は返らない。
- 試行の前と失敗のあとに停止の合図を見て、出ていれば `'aborted'` を返す。`step` の実行中に出た合図は、その `step` が終わってから見る（途中では打ち切らない）。
- 待ち時間の既定の実装は `sleepUnlessAborted` の 1 つだけで、watcher も使う。停止の合図が来ると reject せずにすぐ resolve する。

---

#### VaultNamespaceBuilder

| フィールド | 詳細 |
|-----------|------|
| Intent | 1 件の instruction を実行し、blob/tree/commit を構築して namespace ref を更新する |
| 要件 | 2.1–2.8, 13.5 |

```typescript
interface VaultNamespaceBuilder {
  applyInstruction(instruction: VaultInstructionDoc): Promise<{ namespace: string; commitOid: string }>;
}

// ref は進んだが、vault_namespace_state の更新が終わっていない
class NamespaceStateNotRecordedError extends Error {
  // vault_namespace_state の更新だけをやり直す。反映はやり直さない
  readonly completeRecording: () => Promise<void>;
}
```

失敗は例外で伝える。どの instruction も「1 つの namespace に commit を 1 回だけ書く」か「commit を書かない（`reset-all`）」のどちらかである。

**各 op の動作（要点）**

`instruction` は `VaultInstructionDoc` 型。`op` はトップレベル（`instruction.op`）でアクセスし、ページ固有フィールドは `instruction.payload.*` でアクセスする。

- **upsert / remove**: `VaultPathMapper.map` で filePath を求め、blob write（content-addressed・既存 OID は no-op）→ tree を root まで再計算 → commit → `updateRef` → `vault_namespace_state.upsert({ version++ })`
- **upsert の revision が見つからない場合**: 例外を投げる。instruction は失敗として扱われ、方針に従って再試行され、使い切れば諦められる
- **bulk-upsert**: revisions を `$in` 1 クエリの lean な cursor で 50 件ずつ読み、読みながら本文を blob に書く（同時に書くのは 16 件まで）。手元に残すのは revision ID と blob の ID の対応だけで、本文はまとめて持たない（research.md の Decision Z）。blob の書き込みが失敗したら、cursor の読み取りをやめ、書き込み中のものを待ってから instruction を失敗させる（commit は作らない）。全 entry を 1 度の tree rebuild・1 commit・1 ref update に集約する（N entries でも state は 1 step）。tree は、変わるディレクトリごとに 1 回だけ読み、1 回だけ書く。結果の tree は entry を 1 件ずつ順に反映した場合と同じで、同じファイルを 2 回書く entry があれば後の方が残る（research.md の Decision Y）。entry は instruction の順に反映し、revision が届いた順には従わない。revision を取得したあと、entry を「revision が見つかった」「見つからなかった」に分ける。判定は本文の中身ではなく revision の有無で行うので、本文が空の文字列である revision は「見つかった」に入り、空のファイルとして書かれる。見つからなかった entry は tree の変更に含めない（ファイルを書かず、既存のファイルにも手を加えない）。見つからなかった entry が 1 件以上あれば、warn を 1 回出す（`{ instructionId, missingCount, missingRevisionIds }`、メッセージは `bulk-upsert: skipped entries whose revision was not found`）。見つかった entry が 0 件なら、commit を作らずに戻る（`/trash/` だけの instruction と同じ扱い。ref も `vault_namespace_state` も変えない）。commit message の件数（`N entries`、`entryCount`）は、実際に書いた entry の件数である。理由は research.md の Decision V
- **rename-prefix**: `oldFilePrefix` の subtree を抽出し、`newFilePrefix` へ移す。移動先ディレクトリが既にあれば再帰的に合成し、同名の項目は移動先の側を残す（research.md Decision I）。自分の配下への rename では、`newPrefix` に対応するページ自身のファイルを移動せずその位置に残す。blob は再書き込み不要（content-addressing で OID 不変）
- **reset-all**: `payload.namespace` は **undefined**（特定 namespace を対象としない全体操作）。`refs/namespaces/` の下を丸ごと消し、`vault_namespace_state` / `vault_user_views` を wipe するが、**object pool は保持**し後続 upsert で content-addressing により再利用する。消す対象を `vault_namespace_state` の記録から決めないのは、`updateRef` と state の記録の間で失敗した namespace の ref が残り、再構築後の書き込みがその古い tree の上に積まれて、削除済みのページが残るため。view の ref と HEAD も同じく消える（`vault_user_views` も消すので、次の合成で作り直される）。`refs/vault/sparse-filters/` は `refs/namespaces/` の外にあるので残る。ロックは `vault_namespace_state` にある namespace を押さえる（`reset-all` と重なりうる書き込みは squash だけで、squash は state の記録をもとにロックするため）

**Commit message フォーマット**（要件 2.8）

```
vault: <namespace> [op] <pagePath or "N entries" or oldPrefix→newPrefix>

operation: <op>
pageId: <oid>           (upsert / remove)
revisionId: <oid>       (upsert)
entryCount: <number>    (bulk-upsert)
firstPageId: <oid>      (bulk-upsert)
lastPageId: <oid>       (bulk-upsert)
oldPrefix: <path>       (rename-prefix)
newPrefix: <path>       (rename-prefix)
issuedAt: <iso8601>
```

**ref が進んだあとの失敗**（要件 13.5）

- `commitAndUpdateRef` の順番は、ref の読み取り → commit の作成 → `updateRef` → `vault_namespace_state` の `upsertNamespace`（`commitOid` を書き、`version` を 1 増やす）である。
- `updateRef` が成功したあとの `upsertNamespace` の失敗は、`NamespaceStateNotRecordedError` に包んで投げる。`updateRef` より前の失敗は、通常の例外である（反映をやり直してよい）。反映をやり直すと、すでに進んだ ref の上にもう一度同じ変更を重ねる。ほとんどの instruction は同じ結果に収束するが、自分の配下への `rename-prefix` はフォルダがもう一段深くなる（要件 2.7）。また `version` が進まないままだと、VaultViewComposer が変更に気づかない。
- `completeRecording` は、その namespace の ref をその時点で読み直し、読んだ commit で `upsertNamespace` を呼ぶ。反映のときの commit を覚えておいて書くことはしない。反映から `completeRecording` までの間に、squash が同じ namespace の ref を書き換えることがあるためである（squash は ref と `vault_namespace_state` の両方を自分で更新する）。
- `completeRecording` は、その namespace の排他（`withNamespaceLock`）の中で、ref の読み直しと状態の更新を行う。間に squash が割り込まないようにするためである。`withNamespaceLock` は再入できない（同じ namespace の lock を持ったまま取り直すと永久に待つ）ので、`completeRecording` は lock の外（`applyInstruction` が失敗して戻ったあと）からだけ呼ぶ。
- `completeRecording` は、ref が無くなっていた場合（`readRef` が null を返した場合）、`NamespaceStateNotRecordedError` ではなく通常の `Error` で失敗する。反映と続きの間に ref を消す書き込みは無いので、設計上は起きない。起きた場合は、InstructionProcessor が反映の失敗と同じく方針に従って再試行するか諦める。

---

#### VaultViewComposer

| フィールド | 詳細 |
|-----------|------|
| Intent | 複数 namespace を path-level で tree merge し、user view ref を生成する。sourceVersions キャッシュで同一 versions の再合成を回避する |
| 要件 | 4.2–4.8 |

```typescript
interface VaultViewComposer {
  compose(userId: string, namespaces: ReadonlyArray<string>): Promise<{ viewRef: string; commitOid: string }>;
}
```

**Behavior（要点）**

`viewRef` は常に `user-<uid>-view` で、1 本の view は 1 人の利用者にだけ対応する（要件 4.7）。各 namespace の現 `commitOid` から `currentVersions` を構築し、既存 view の `sourceVersions` と deep-equal ならキャッシュヒットで既存 `viewCommitOid` を返す。初回は full merge（`fullMergeTreesByPath`）、それ以降は変動 namespace のみ再計算する delta merge（`applyNamespaceDeltas`、base から未変動 subtree OID を継承）。結果を commit → `updateRef` し `vault_user_views` を upsert する。

**衝突解消（同一 path に複数 namespace のエントリ）**:
優先順位: `user-<uid>-only-me` > `group-*` > `restricted-link` > `public`

**Tree 正規化（compose-time, per-view / 要件 4.9–4.12）**:
merged tree 確定後、view ごとに大小衝突解消と名前の長さの調整を行う。merged tree の構造のみから決定論的に導出し、状態を永続化しない（reactive）。

- **大小衝突解消**: 各ディレクトリ直下で小文字化キーが一致する 2 件以上のエントリ（blob・subtree 双方）に対し、各メンバー名へ `__<sha1(suffix付与前filePath)[0..7]>` を付与する。衝突が解消（メンバー 1 件）したら suffix を外す。
- **名前の長さの上限（issue #11596）**: 名前が UTF-8 で 255 バイト（ext4 / APFS が許すファイル名 1 つ分の上限）を超えるとき、拡張子より前の部分を文字の境界で切り詰め、同じ `__<hash8>` を付与する。判定は `__<hash8>` を付けたあとの最終的な名前に対して行う（`__<hash8>` は 10 バイトあるため、それを付けなければ収まる名前が、付けたことで上限を超えることがある）。切り詰めた結果として先頭が同じになる 2 つの名前も、hash が異なるので別名のまま残る。

長さの上限を「mapper 側（`VaultPathMapper.encodeSegment`）ではなく view 側に置く」のは意図的な選択である。mapper 側で切り詰めると次の 2 つが起き、既存 vault を作り直す（再 bootstrap する）必要が出てしまう。

1. namespace repo にはすでに長い名前のエントリが入っている。upsert はファイルごとの差し替えなので古いエントリが消えず、view に古い名前と新しい名前が並ぶ。
2. `rename-prefix` は `mapPrefix()` の結果で保存済みツリーから subtree を探す。切り詰めた prefix は保存済みの長い prefix と一致しないので subtree が見つからず、「すでに目的の状態」と判断してエラーも出さずに何もしないまま終わる（ページの移動が失敗しても気づけない）。

view は compose のたびに namespace 群から全エントリを作り直すため、view 側に置けば次の compose で新しい規則が行き渡り、移行作業が要らない。

実装は `vault-tree-normalizer.ts`（純関数: merged tree → normalized tree）に集約し、composer から呼ぶ。delta merge では membership が変化したディレクトリのみ再正規化すればよく、`sourceVersions` 一致時は正規化ごとスキップされる（キャッシュ維持）。

**delta merge のフォールバック**: base tree が gc で消失している場合は full merge にフォールバック（要件 4.8）

---

#### VaultRepoStorage

| フィールド | 詳細 |
|-----------|------|
| Intent | bare repo の物理操作を抽象化する。dev local fs / self-host NFS / GROWI Cloud Filestore のいずれでも動作 |
| 要件 | 9.1–9.5, 12.2, 12.6 |

```typescript
interface VaultRepoStorage {
  init(): Promise<void>;   // 起動時に bare repo が存在しなければ git init --bare（冪等）

  // git object I/O（書き込みは isomorphic-git、tree の読み取りは git cat-file --batch）
  writeBlob(content: Buffer): Promise<string>;   // returns OID
  writeTree(entries: ReadonlyArray<TreeEntry>): Promise<string>;
  writeCommit(opts: CommitOptions): Promise<string>;
  readTree(oid: string): Promise<ReadonlyArray<TreeEntry>>;   // commit・注釈付き tag は tree までたどる
  releaseObjectReader(): void;   // 読み取り用の git を入れ替える（gc の後と停止時）

  // ref 操作（POSIX atomic rename ベース）
  updateRef(refPath: string, newOid: string): Promise<void>;
  readRef(refPath: string): Promise<string | null>;

  // namespace 全体の操作（reset-all 専用）
  deleteAllNamespaceRefs(): Promise<void>;   // refs/namespaces/ の下を丸ごと消す

  // namespace 1 つの ref と HEAD を消す。無ければ何もしない
  deleteNamespace(namespace: string): Promise<void>;

  // upload-pack 用 path
  getRepoPath(): string;
}

interface TreeEntry {
  readonly mode: string;    // '100644' for blob, '040000' for tree
  readonly path: string;
  readonly oid: string;
  readonly type: 'blob' | 'tree';
}

interface CommitOptions {
  readonly tree: string;
  readonly parents: ReadonlyArray<string>;
  readonly message: string;
  readonly author: { readonly name: string; readonly email: string; readonly timestamp: number };
  readonly committer: { readonly name: string; readonly email: string; readonly timestamp: number };
}
```

**`readTree`**: isomorphic-git ではなく、repo ごとに 1 本、長く動かす `git -c core.deltaBaseCacheLimit=8m -c core.packedGitLimit=32m -c core.packedGitWindowSize=4m cat-file --batch` で読む（research.md の Decision X）。子プロセスは最初の読み取りで起動する。要求は送った順に答えが返るので、待ち行列も送った順に処理する。出力の見出し行（`<oid> <type> <size>` または `<oid> missing`）と tree の形式（mode、名前、20 バイトの object ID）は自前で解析する。返す項目は isomorphic-git の `readTree` と同じにする：mode の `40000` は `040000` と読み、名前の文字列順に並べ、isomorphic-git が拒否する名前（`.`、`..`、`.git` とその NTFS・HFS+ での別名、`/` や `\` を含む名前）を含む tree は例外にする。`missing` は「無い」という答えなので、やり直さない。子プロセスが終了したら、答えを待っていた要求を新しい子プロセスで 1 回だけやり直し、それでも失敗したらその要求を失敗させる。見出し行の object ID が待ち行列の先頭の要求と違う、または size が数字でないときは、答えと要求の対応がずれていて後の答えも信用できないので、その子プロセスを止め、同じく 1 回だけやり直す（ずれたまま読むと、別の object の中身や空の tree を返し、namespace の中身を黙って消しうる）。

**`releaseObjectReader`**: 今の子プロセスの標準入力を閉じる。子プロセスは送られた要求に答えてから終了し、次の読み取りは新しい子プロセスが受ける。VaultMaintenanceScheduler は gc の後（gc が失敗した場合も）に呼ぶ。動き続ける子プロセスは、gc が置き換えた古い pack を mmap したまま持ち続けるため。vault-manager の停止時にも呼ぶ。

**`deleteNamespace`**: `git --git-dir <repo> update-ref -d refs/namespaces/<ns>/refs/heads/main` で ref を消し、その後で `refs/namespaces/<ns>/` のディレクトリ（HEAD ファイルを含む）を消す。ref が loose ファイルにある場合も `packed-refs` の中にある場合も消え、`packed-refs` の中のほかの ref は変えない。ほかの namespace と `refs/vault/sparse-filters/` には触れない。対象が無ければ何もしない。`readRef` を使わないので、`packed-refs` がある repo でも動く。ref を git で消す理由は research.md の Decision H を参照。

---

#### VaultPathMapper

| フィールド | 詳細 |
|-----------|------|
| Intent | GROWI ページパスを git tree 内のファイルパスに変換する純関数 |
| 要件 | 3.1–3.8 |

```typescript
interface VaultPathMapper {
  // pagePath → base filePath（純関数・tree state 非依存・suffix なし）
  map(pagePath: string): string;
  // page path prefix → file path prefix（rename-prefix 用）
  mapPrefix(pagePath: string): string;
}
```

**エンコーディング規則**:
- Windows 予約文字（`<>:"/\|?*`）→ `%XX` パーセントエンコーディング
- 先頭・末尾空白 → `%20`
- 制御文字（U+0000–U+001F, U+007F）→ `%XX`
- Windows 予約ファイル名（CON / PRN / AUX / NUL / COM0–9 / LPT0–9）→ `_` プレフィックス付加
- tree の読み取りが拒む名前（`.git` とその別名、`.`、`..`。判定は `git-entry-name.ts` の `isUnsafeName`）になったディレクトリ名 → `_` プレフィックス付加（要件 3.8）。ページのファイル名は `.md` で終わるので対象にならない

**suffix 方針**:
- `map()` は大小衝突回避の suffix を付与しない。素の `<encoded-name>.md`（base path）を返し、pageId を取らない
- 大文字小文字非区別 fs での衝突解消は per-view の tree 正規化（VaultViewComposer / 要件 4）が担う。理由: 大小衝突の有無は ACL merge 後の view 単位でしか確定せず（例: `/Foo` が public、`/foo` が group namespace にあると merge 後の view で初めて衝突する）、純関数 `map()` の管轄外であるため
- index 化（子を持つページの本文を `README.md` に集約）は行わない。子を持つページも `<name>.md` のままフォルダ `<name>/` の隣に置く（`.md` の有無で別名となり衝突しない）。これによりレイアウトが生きた子孫数に依存せず、子の増減で親ファイルが rename される churn を回避する

**Orphan 規則**: 親ページが不可視または存在しない → `_orphaned/<encoded-path>.md`

**Implementation Notes**:
- エンコーディング規則および tree 正規化規則（大小衝突 suffix）は v1 確定後 immutable（Revalidation Trigger）
  - v1.0.1 で tree 正規化に名前の長さの上限を追加した（issue #11596）。既存 vault を作り直す必要はない — 追加したのは view 側だけで、mapper と namespace repo の名前は変えていない。また 255 バイト以内に収まる名前は 1 バイトも変えないため、今 checkout できている名前は既存 clone でも変わらない。変わるのは、上限を超えていて元から checkout できなかった名前だけである。上限そのものを後から下げると、今使えている名前までファイル名が変わってしまうので、下げる場合は破壊的な変更として扱う
- `map()` は pageId を取らない（suffix を扱わないため）
- `mapPrefix('/A/B')` はセグメント単位でエンコードして `/` 結合、末尾 `.md` なし
- 長さの上限で切り詰めた名前は、元のページ名に戻せない。`map()` と namespace repo の名前は元に戻せるままだが、将来 push（書き戻し）を実装するときは、切り詰められた view 上の名前からページパスを求められないため、名前からページを引き当てる仕組みが別途必要になる

---

#### VaultBlobHasher

| フィールド | 詳細 |
|-----------|------|
| Intent | git blob OID を計算する。同一内容で同一 OID（content-addressing）を保証 |
| 要件 | 2.1, 2.2 |

```typescript
interface VaultBlobHasher {
  hashBlob(content: Buffer | string): string;  // 40-char SHA-1
}
```

**Implementation Notes**: isomorphic-git の `hashObject({ type: 'blob', object })` を利用

---

#### VaultUploadPackSpawner

| フィールド | 詳細 |
|-----------|------|
| Intent | `git upload-pack` 子プロセスを起動し、stdin/stdout を HTTP body にパイプする |
| 要件 | 5.1–5.5 |

```typescript
interface UploadPackOptions {
  readonly viewRef: string;           // GIT_NAMESPACE に渡す
  readonly mode: 'advertise' | 'rpc';
  readonly stdin?: NodeJS.ReadableStream;
}

interface VaultUploadPackSpawner {
  spawn(opts: UploadPackOptions): { process: ChildProcess; stdout: NodeJS.ReadableStream };
}
```

**Implementation Notes**:
- `mode: 'advertise'` → `git upload-pack --stateless-rpc --advertise-refs <repoPath>`
- `mode: 'rpc'` → `git upload-pack --stateless-rpc <repoPath>`（stdin: request body）
- env: `GIT_NAMESPACE=<viewRef>`
- `uploadpack.allowAnySHA1InWant=false`（git デフォルト）を維持する。ただしこれで防げるのは commit の直接取得だけなので、要求された object がビューからたどれるかの検査を upload-pack 起動前に GitProxyController が行う（要件 5.6・5.7、本書「ビュー外 object の要求の拒否」参照）
- クライアント切断時・タイムアウト時はプロセスを kill

---

#### VaultMaintenanceScheduler

| フィールド | 詳細 |
|-----------|------|
| Intent | namespace ref の commit chain と bare repo の object pool を bounded に保つ自走スケジューラ |
| 要件 | 6.1–6.7 |

```typescript
interface VaultMaintenanceScheduler {
  start(): Promise<void>;
  stop(): Promise<void>;
  triggerSquash(namespace?: string): Promise<{ squashed: ReadonlyArray<string> }>;
  triggerGc(): Promise<{ before: number; after: number; durationMs: number }>;
  getStatus(): Promise<MaintenanceStatus>;
}

interface MaintenanceStatus {
  readonly lastSquashAt: Date | null;
  readonly lastGcAt: Date | null;
  readonly nextSquashAt: Date;
  readonly nextGcAt: Date;
  readonly inFlight: 'idle' | 'squashing' | 'gc' | 'squash-then-gc';
}
```

**Schedule Policy**

| ジョブ | トリガ | 動作 |
|--------|--------|------|
| **Squash** | commit 数 > N（デフォルト 1000）**または** 経過時間 > T（デフォルト 1h）。5 分間隔チェック。ただし前回の squash（または最初の commit）の後に書き込みがなければ何もしない | 現 tree OID を取得 → `parents: []` の新 commit → `updateRef` → `vault_namespace_state.version` を 1 に戻す |
| **GC** | 24h ごと **または** loose object 数 > L（デフォルト 50,000） | `git -c gc.packRefs=false gc --prune=2.weeks.ago` を spawn し、終わったら（失敗しても）`VaultRepoStorage.releaseObjectReader()` を呼ぶ |

**ref は常に loose ファイルで保つ**: `VaultRepoStorage` の `readRef` / `updateRef` は ref ファイルを直接読み書きし、`packed-refs` を見ない。gc が ref を `packed-refs` にまとめると namespace の HEAD が「無い」と読まれ、次の instruction がその 1 ページだけの root commit で namespace を置き換えてしまう。そのため gc は `gc.packRefs=false` で実行する。それでも `packed-refs` がある場合（過去の gc や手作業の gc）は、ref を戻さずに再構築を求める。`init()` は再構築を促す error ログを出し、`readRef` は例外を投げる（instruction・view の合成・squash が失敗する）。`packed-refs` があるかどうかを確かめられないとき（ファイルが無いことを示す ENOENT 以外のエラー。NFS の一時的な I/O エラーなど）も、同じく読ませずにそのエラーを投げる。squash は名前空間ごとに失敗させず、tick の最初に `packed-refs` の有無を確かめて、squash の確認全体を 1 回だけ失敗させる（error ログは tick ごとに 1 件。名前空間の数だけログが出るのを避ける）。gc の確認はそのまま続ける。view の合成は、合成済みの view をそのまま返せる場合（ref を読まない場合）でも同じ例外を投げる。合成済みの view が、すでに 1 ページに置き換わった名前空間から作られている可能性があるため。loose ファイルがある ref も読ませないのは、過去の gc の後の書き込みで、その名前空間がそのページ 1 件に置き換わっている可能性があるため。`packed-refs` の ref を起動時に loose へ戻さないのは、再構築（`reset-all`）で消したはずの namespace ref も `packed-refs` に残ることがあり、ref だけでは生きている ref と区別できないため。再構築の `reset-all` は `packed-refs` の namespace ref を消し（sparse filter の ref などそれ以外は loose ファイルとして残す）、DB から作り直す。`packed-refs` を消すのは `reset-all` の最後にする。loose ファイルの ref・state・view の記録の削除や、未処理 instruction の処理済み化が途中で失敗したときに、`packed-refs` が残って ref が読めないままになるようにするため（先に消すと、1 ページに置き換わった loose ファイルの ref が読める状態で残る）。再構築より前に出されて未処理のまま残った instruction は、`reset-all` が処理済みにする（`supersedeUnprocessedBefore`。諦めた instruction は条件から外れるので、`abandonedAt` のまま変えず、`processedAt` も入れない）。残すと、再構築の後の起動時に古い instruction が再実行され、ページが古い版に戻ったり、削除・権限変更が取り消されたりする

**書き込みのない namespace は squash し直さない**: squash は、ロックの中で HEAD を読み、`vault_namespace_state` の `version` が 1 で、かつ `commitOid` が HEAD と同じなら何もしない。経過時間の条件は `updatedAt` で判定するので、書き込みのない namespace は毎回この条件に当たる。そのたびに squash すると、tree は同じなのに commit OID だけが変わり、その namespace を含む view がすべて作り直される。`version` が 1 になるのは最初の commit と squash の直後だけで、どちらも親なし commit なので、この 2 つが成り立てば履歴は commit 1 つである。HEAD の commit を git から読んで親の有無を確かめる方法は採らない。何もしないと判定した namespace は `updatedAt` が変わらず 5 分ごとに判定し直すことになり、そのたびに git から commit を読むことになるため。`commitOid` も比べるのは、state の記録が ref とずれている場合（`updateRef` の後で state の更新に失敗した場合）に squash して、ずれを直すため

**再利用する object は更新時刻を新しくする**: `writeBlob` / `writeTree` / `writeCommit` は、書き込みの後でその loose object の更新時刻を現在時刻にする。isomorphic-git は同じ object の loose ファイルがすでにあると書き込みを省き、更新時刻も変えない。そのままだと、2 週間より古く、どの ref からもたどれない object を書き込みが再利用した後、ref がそれを指す前に `gc --prune=2.weeks.ago` が走ると、その object が消される（bulk-upsert は blob をすべて書き終えてから tree と commit を作るので、この間隔は長くなりうる）。git 自身も既存の object を再利用するときに更新時刻を新しくしている。更新時刻を変えようとした時点で loose ファイルが無ければ（prune が直前に消した場合）、もう一度書き込む。pack の中にしかない object は、isomorphic-git が loose ファイルを新しく書くので、追加の処理は要らない（実測は research.md の「gc と object の再利用」）

**env var override**: `VAULT_SQUASH_COMMIT_THRESHOLD` / `VAULT_SQUASH_AGE_HOURS` / `VAULT_GC_INTERVAL_HOURS` / `VAULT_GC_LOOSE_OBJECT_THRESHOLD`

**squash 後の影響**: 各 user の `sourceVersions` が対象 namespace で mismatch → 次回 compose 時に delta merge による recompose が走る

---

#### SharedSecretAuth

| フィールド | 詳細 |
|-----------|------|
| Intent | 内部 RPC の Bearer token 認証（constant-time 比較） |
| 要件 | 7.1–7.5 |

```typescript
// Authorization: Bearer ${VAULT_MANAGER_INTERNAL_SECRET}
// token 不一致 → 401 Unauthorized
// secret は env var only（DB 保存禁止）
// constant-time 比較: crypto.timingSafeEqual を使用
```

---

## データモデル

### ドメインモデル

- **VaultInstruction**: apps/app から vault-manager への durable な指示。MongoDB outbox として機能。vault-manager は `processedAt` / `abandonedAt` / `attempts` / `lastError` フィールドのみ書き込む。apps/app は instruction を作るだけで、これらのフィールドに値を書かない（`abandonedAt` は既定値の null で作られる）
- **VaultNamespaceState**: 各 namespace の現在の HEAD commit OID と version（view 合成キャッシュ判定用）
- **VaultUserView**: per-user の合成 view ref キャッシュ。source namespace versions のスナップショットで再合成の要否を判定
- **VaultSyncState**: change stream resume token と vault-manager の稼働状態（`bootstrap*` フィールドは apps/app owned）

### 論理データモデル

**vault_instructions コレクション**（apps/app が write、vault-manager が processedAt / abandonedAt 書き込み）

```
{
  _id: ObjectId,
  op: 'upsert' | 'bulk-upsert' | 'remove' | 'rename-prefix' | 'reset-all',
  payload: {
    namespace: string,          // 操作対象 namespace

    // upsert / remove
    pageId: ObjectId | null,
    pagePath: string | null,    // 操作対象 path（remove 時は削除直前の path）
    revisionId: ObjectId | null,  // upsert のみ

    // bulk-upsert
    entries: Array<{
      pageId: ObjectId,
      pagePath: string,
      revisionId: ObjectId
    }> | null,

    // rename-prefix
    oldPrefix: string | null,
    newPrefix: string | null
  },
  issuedAt: Date,
  processedAt: Date | null,       // vault-manager が書き込む
  abandonedAt: Date | null,       // vault-manager が書き込む（諦めた時刻）
  attempts: number,               // vault-manager が書き込む（諦めるときだけ）
  lastError: string | null        // vault-manager が書き込む（諦めるときだけ）
}
インデックス:
  { processedAt: 1, issuedAt: 1 }                         // drain の問い合わせ
  TTL: { processedAt: 1, expireAfterSeconds: 86400 }      // 処理済みは 24 時間で消える
  TTL: { abandonedAt: 1, expireAfterSeconds: 2592000 }    // 諦めたものは 30 日で消える（vault-manager の schema）
```

文書の状態は次の 3 つのどれかである。

| 状態 | `processedAt` | `abandonedAt` | `attempts` | drain での扱い |
|---|---|---|---|---|
| 未処理 | null | null（または項目なし） | 0 | 処理する |
| 処理済み | 日時 | null | 0（以前の版が残した値のこともある） | 何もしない。24 時間後に消える |
| 諦めた | null | 日時 | 試行した回数 | 何もしない。30 日後に消える |

- 文書を書き換えるのは `markProcessed`（`processedAt` だけ）と `markAbandoned`（`abandonedAt`・`attempts`・`lastError` を 1 回の更新で書く）、`abandonLegacyFailures`、`supersedeUnprocessedBefore` に限る。`processedAt` と `abandonedAt` の両方が入った文書は型では防げないので、書き込む箇所を限ることで防ぐ。
- `{ processedAt: null, abandonedAt: null, attempts >= 1 }` は、試行回数を再試行のたびに書いていた以前の版が残した文書だけがとる形である。drain の前に `abandonLegacyFailures` が「諦めた」に変える（`abandonedAt` だけを書き、以前の版が書いた `attempts` と `lastError` はそのまま残る。本書「Migration Strategy」）。
- 方針の無い種類をすぐに諦めた場合、`attempts` は 0、`lastError` は `op "<op>" has no failure policy` になる。
- 項目の無い文書は `abandonedAt: null` の条件に一致するので、既存の文書を書き換える移行の処理は要らない。
- drain の問い合わせ `{ processedAt: null, abandonedAt: null }` は、既存の索引 `{ processedAt: 1, issuedAt: 1 }` を使う。未処理と諦めた instruction は、通常どちらも少数なので、`abandonedAt` の絞り込みのための複合索引は足さない。

`VaultInstructionModel`（vault-manager）の操作:

```typescript
interface IVaultInstructionDocument {
  markProcessed(): Promise<void>;
  markAbandoned(attempts: number, lastError: string): Promise<void>;
}

interface IVaultInstructionModel {
  drainCursor(): Query;                                  // { processedAt: null, abandonedAt: null } を issuedAt, _id の順に
  abandonLegacyFailures(): Promise<number>;              // { processedAt: null, abandonedAt: null, attempts >= 1 } を諦めた状態にし、件数を返す
  countAbandoned(): Promise<number>;                     // abandonedAt が null でない文書の件数
  watchInserts(start?: WatchInsertsStart): ChangeStream; // 再開位置か、開始の時刻（その時刻を含む）から開く
  currentOperationTime(): Promise<OperationTime>;        // 過半数に確定した時点（readConcern: majority の operationTime）
  supersedeUnprocessedBefore(issuedAt: Date): Promise<void>; // reset-all 用。諦めた instruction には手を加えない
}
```

**vault_namespace_state コレクション**（vault-manager owned）

```
{
  _id: ObjectId,
  namespace: string,   // unique（例: 'public', 'group-<gid>', 'user-<uid>-only-me'）
  commitOid: string,   // 40-char SHA-1
  version: number,     // monotonic counter（view 合成キャッシュ判定に利用）
  updatedAt: Date
}
インデックス: { namespace: 1 } unique
```

> **Note**: pageId → filePath の reverse index はこのコレクションに持たない。`VaultPathMapper.map(pagePath, pageId)` が純関数として決定論的に同一 filePath を返すため reverse-index が不要。30K ページ規模でも 1 doc は固定サイズに収まる。

**vault_user_views コレクション**（vault-manager owned）

```
{
  _id: ObjectId,
  userId: string,             // 必須。GROWI のユーザー ID（ObjectId の文字列）
  viewRef: string,            // 'user-<uid>-view'
  viewCommitOid: string,      // 40-char SHA-1
  mergedTreeOid: string,      // delta merge の base として利用される merged tree OID
  sourceVersions: { [namespace: string]: string },  // namespace → commitOid スナップショット
  composedAt: Date
}
インデックス: { userId: 1 } unique sparse
```

**vault_sync_state コレクション**（フィールド単位の owner 分離）

```
{
  _id: 'singleton',

  // vault-manager owned
  resumeToken: object | null,       // MongoDB change stream resume token（使えないと判断したら null に戻す）
  lastProcessedAt: Date,
  watcherInstanceId: string,        // 多重起動検出用

  // apps/app owned（read のみ）
  bootstrapState: 'pending' | 'running' | 'done' | 'failed',
  bootstrapCursor: ObjectId | null,
  bootstrapStartedAt: Date | null,
  bootstrapCompletedAt: Date | null,
  bootstrapTotalEstimated: number | null,
  bootstrapProcessed: number
}
```

### namespace ref 命名規則

```
refs/namespaces/public/refs/heads/main                   # 公開ページ tree
refs/namespaces/group-<gid>/refs/heads/main             # グループ ACL ページ tree
refs/namespaces/user-<uid>-only-me/refs/heads/main      # only-me ページ tree
refs/namespaces/user-<uid>-view/refs/heads/main         # per-user 合成 view ref
```

---

## エラーハンドリング

### エラーカテゴリとレスポンス

| エラー種別 | HTTP 応答 | 挙動 |
|-----------|---------|------|
| shared secret 不一致 | 401 Unauthorized | SharedSecretAuth が全 endpoint に適用 |
| compose-view の `userId` が空でない文字列でない | 400 Bad Request | ComposeViewController が合成の前に拒否する。view も記録も作らない（要件 4.7） |
| compose-view 処理失敗 | 500 Internal Server Error | VaultViewComposer の例外をキャッチしてログ記録 |
| upload-pack spawn 失敗 | 502 Bad Gateway | GitProxyController がプロセスエラーをキャッチ |
| instruction の処理の失敗 | — | 下の「instruction の処理の失敗」 |
| MongoDB 接続失失 | 503（health endpoint） | watcher は読み直し・記録・つなぎ直しを成功するまで再試行して接続の回復を待つ。health は 503 |
| bare repo 到達不能 | 503（health endpoint） | health check で fs アクセスを確認 |
| 起動時の片付けの失敗 | — | error ログに残して起動を続け、次の起動で再試行（要件 12.4、本書「起動時の片付け」） |

### instruction の処理の失敗

失敗の原因は分類しない。instruction の種類だけで方針を決める（要件 14.6）。

| 場面 | 対応 | ログ |
|---|---|---|
| 反映の失敗（方針: 使い切ったら諦める） | 1, 2, 4, 8, 15, 30 秒の間隔で再試行（最大 7 回）。使い切ったら諦める | 失敗ごとに debug。諦めたときに error を 1 回 |
| 反映の失敗（方針: 成功するまで。`reset-all`） | 30 秒の間隔まで広げて、成功するまで再試行。その間、後続を止める | 失敗ごとに debug。1 回目と、以後 20 回ごとに error |
| ref が進んだあとの状態の更新の失敗（`NamespaceStateNotRecordedError`） | 次の試行から、状態の更新（`completeRecording`）だけを、方針の間隔で再試行 | 反映の失敗と同じ |
| 処理前の読み直し・処理済みの記録・諦めたの記録の失敗 | 成功するまで再試行（反映はやり直さない） | 1 回目と、以後 20 回ごとに error、それ以外は debug |
| 方針の無い種類の instruction | 反映を試みずに諦める | error を 1 回 |
| 以前の版が残した、失敗した instruction | drain の前にまとめて諦める | 件数だけを error で 1 回 |
| change stream の `error`、停止を求めていない `close` | つなぎ直しを、成功するまで再試行（本書「接続のつなぎ直し」） | 切断ごとに 1 回（健全な接続の切断と、続けて壊れた 1 回目・以後 20 回ごとは error、それ以外は debug）。つなぎ直しの失敗は 1 回目と以後 20 回ごとに error |
| `bulk-upsert` で revision が見つからない | そのページを飛ばす | warn を 1 回（`missingCount`、`missingRevisionIds`） |
| 再試行・つなぎ直しの最中の停止 | 打ち切る。instruction は未処理のまま残す（処理済みの記録だけは 1 回試す） | info |
| 処理済みにしたあとの `lastProcessedAt` の更新の失敗 | 結果に影響させない | warn |

### Monitoring

- `@growi/logger`（pino）で全エラーをログ記録
- `/health` endpoint で MongoDB・change stream・bare repo 到達性をチェック
- `GET /internal/storage-stats` の `abandonedInstructionCount` で、いま残っている諦めた instruction の件数を確かめられる。諦めた instruction の内容（識別子・種類・試行した回数・最後の失敗の内容）は、諦めたときの error ログと、`vault_instructions` の文書（30 日間残る）で確かめる
- `VaultMaintenanceScheduler` の job 実行結果（所要時間・対象 namespace 数・before/after object 数）をログに記録
- `VaultInstructionWatcher` と `InstructionProcessor` は次のログを出す:

| イベント | レベル | 内容 |
|---------|--------|------|
| drain 完了 | INFO | `{ processed, abandoned, legacyFailuresAbandoned, aborted, durationMs }` の 1 行 summary（0 件でも出力）。起動のときとつなぎ直しのたびに出る。`start()` の完了を待たせずに列の上で出るので、HTTP と `/health` が動き始める前後のどちらに出るかは決まっておらず、起動が終わった印には使えない。停止で打ち切られたときも `aborted: true` で出る |
| 以前の版が残した失敗を諦めた | ERROR | `{ count }`。1 件以上のときだけ |
| 反映の失敗 | DEBUG | `{ instructionId, op, attempt, error }`。1 回の失敗ごと |
| 「成功するまで」の再試行が続いている | ERROR | `shouldReportRetry` が true の試行（1 回目、21 回目、41 回目…）のみ |
| instruction を諦めた | ERROR | `{ instructionId, op, attempts, lastError }`。1 件につき 1 回 |
| 読み直し・記録の再試行 | ERROR / DEBUG | `shouldReportRetry` が true の試行は ERROR、それ以外は DEBUG |
| `bulk-upsert` で revision が見つからない | WARN | `{ instructionId, missingCount, missingRevisionIds }` |
| change stream が壊れた | ERROR / DEBUG | `{ fruitlessConnections, changeStreamError? }`。本書「接続のつなぎ直し」の規則 |
| つなぎ直しの失敗 | ERROR / DEBUG | `{ attempt, error }`。`shouldReportRetry` が true の試行は ERROR |
| つなぎ直しの終了 | INFO | `{ attempts, status }` |

### Migration Strategy

- **以前の版が残した、失敗した instruction**: 試行回数を再試行のたびに書いていた以前の版は、失敗した instruction を `{ processedAt: null, attempts >= 1 }` のまま残し、次の起動で流し直していた。いまの版は試行回数を諦めるときにだけ書くので、`{ processedAt: null, abandonedAt: null, attempts >= 1 }` の文書は以前の版だけが作る。drain の前に `abandonLegacyFailures` がこれらを「諦めた」に変える（要件 17.1）。データの移行の処理は無い。何度実行しても結果は同じで、印も要らない（research.md の Decision L）。
- **以前の版で試行されなかった instruction**: `attempts` が 0 のまま残るので、これまでどおり drain で処理する（要件 17.2）。
- **apps/app と vault-manager の更新の順番**: どちらを先に更新しても動く。apps/app は要件 2.5 で削除した種類を発行せず、`abandonedAt` を読まない。
- **storage-stats の応答**: 諦めた instruction の件数は `abandonedInstructionCount` で返す。以前の版が返していた `stuckInstructionCount`（未処理で、試行回数が 5 以上の instruction の件数）は応答に無い。この項目を読むコードはリポジトリの中に無い。
- **以前の版に戻した場合**: 以前の版は `abandonedAt` を知らないので、諦めた instruction（`processedAt: null`）を次の起動で流し直す。古い instruction が新しい内容を上書きしうる、以前の版の動きに戻る。リリースノートに書く。

---


## セキュリティ考慮事項

- **single security perimeter**: vault-manager は外部から到達不可（k8s NetworkPolicy で apps/app からのみ許可）。Ingress には登録しない
- **shared secret**: env var only（`VAULT_MANAGER_INTERNAL_SECRET`）、DB に保存しない。k8s Secret で両 pod に注入
- **constant-time 比較**: `crypto.timingSafeEqual` で timing attack を防止（要件 7.5）
- **ビュー外 object の取得禁止**: `uploadpack.allowAnySHA1InWant=false`（git デフォルト）だけでは commit の直接取得しか防げない（ファイルの中身とディレクトリ一覧はビューを越えて取得できた。git 2.49.0 で実測）。そのため GitProxyController が upload-pack 起動前にクライアントの要求を検査し、ビュー ref からたどれない object の要求を拒否する（要件 5.6・5.7、本書「ビュー外 object の要求の拒否」）
- **pages コレクション非アクセス**: vault-manager は `revisions` のみ ID 指定 body lookup（namespace 判定は apps/app に集約済み）
- **情報漏洩防止**: namespace 集合は apps/app が ACL 評価済みで渡す。vault-manager は受け取った namespace をそのまま処理するのみ
- **view は利用者ごと**: compose-view は `userId` が空でない文字列の依頼だけを受け付け、view ref は常に `user-<uid>-view` とする（要件 4.7）。view を複数の相手で共有しないので、view の履歴を通じて、ある相手に返した内容が別の相手に渡ることはない（`../growi-vault-gateway/research.md` の「漏れの経路」参照）

---

## パフォーマンスとスケーラビリティ

### リクエスト時メモリ

git binary が pack 生成・delta 圧縮・転送を担当するため、vault-manager の Node.js プロセスは O(1) メモリ（HTTP body の chunk 単位 forward のみ）。

| 観点 | 値 |
|------|-----|
| vault-manager Node.js プロセス（per request） | < 50MB |
| git upload-pack 子プロセス（per request） | 10–50MB |
| pack ファイルサイズ（10K ページ、delta 圧縮後） | 推定 30–50MB |

### instruction 処理時のメモリ

初期構築では 1,000 ページの `bulk-upsert` が続けて届く。vault-manager の Node.js プロセスのメモリを決めるのは次の 3 つで、それぞれ上で述べた形にしてある（実測は research.md の「pack からの読み取りとメモリ」）。

| 観点 | 形 |
|------|-----|
| tree の読み取り | `git cat-file --batch` に任せ、pack を JS のメモリに載せない。子プロセス自身も cache の上限を小さくして起動する |
| revision の本文 | cursor から読みながら blob に書き、まとめて持たない |
| V8 の heap | entrypoint が `--max-heap-size` を渡す。`V8_MAX_HEAP_SIZE`（MB）があればその値、無ければ container のメモリ上限の 25%、どちらも無ければ Node.js の既定値（research.md の Decision AA） |

gc 中は `git gc` の子プロセス（pack-objects など）も同じ上限の中でメモリを使う。

運用の前提と、確かめていない点:

- container のメモリ上限は 512Mi 以上を前提にする。上限が 384Mi 未満だと、25% が 96MB を下回り、大きな初期構築の途中で V8 が heap 不足で異常終了する（その場合は `V8_MAX_HEAP_SIZE` で指定する）。
- 512Mi の上限の中で、gc の最中も含めて収まるかは未決。20,000 ページの実測では Node.js 284MB に gc の子プロセスが最大 220MB 加わり、合計は約 504MB で、余裕はほとんどない。実際に上限を掛けた container で gc を走らせた初期構築を流せば決着する。

### ストレージ要件

| 環境 | 採用 fs | 不採用 |
|------|---------|--------|
| dev / docker-compose | local bind mount | — |
| self-host 単一 pod | local fs（SSD 推奨） | — |
| self-host multi pod | NFSv4 / Filestore / EFS | — |
| **GROWI Cloud** | **Filestore（GCP managed NFS）必須** | **GCSFuse 等の object storage backed FUSE は非対応** |

### スケーラビリティ

- **MVP**: StatefulSet replicas=1 で物理的に単一 pod 運用（leader election 機構なし）
- **failover**: k8s の Pod 再生成（1–2 分の clone 不可は MVP SLO で許容）
- **post-MVP**: read sidecar pattern（`vault-manager-reader` replicas=N の Deployment を追加し、write pod と分離）
- **read sidecar 発動条件**: 同時 compose-view 100 user/秒以上、p95 latency 1500ms 超 5 分継続、user の group 数 100+、pod CPU 80% 継続超過

---

## ビュー外 object の要求の拒否（要件 5.6–5.8）

`GIT_NAMESPACE` はビューに広告する ref の範囲を絞るだけで、object の保管領域はビュー間で共有されている。git が「広告していない object を要求されたとき、それがこのビューからたどれるか」を確かめる処理は commit を前提としており、ファイルの中身（blob）とディレクトリの一覧（tree）に対しては実質的に何も確認しない。したがって `uploadpack.allowAnySHA1InWant=false`（git の既定値）だけでは、**ビューに含まれないページの中身が取得できる**。`gitnamespaces(7)` が「namespace は読み取りのアクセス制御には有効ではない」と明記している通り、git の設定では解決できない。

> 実測結果・原因・検討した 3 案の比較・性能と規模依存性の実測は [`research.md`](./research.md) を参照（Research Log と Decision A–C）。

### 検査の位置と内容

`GitProxyController.uploadPack()` が upload-pack を起動する **前に** 実施する。

1. **要求の先頭だけを解析する** — リクエスト本文の先頭は要求する object を並べた区間（want 区間）で、終わりは flush（`0000`）。この区間のみを読み取り、要求された object の ID と絞り込み指定（`filter` 行）を取り出す（`vault-pkt-line.ts` の `parseWantSection`、純関数）。flush が来ないまま 64 KiB を超えた場合と、protocol v0 の形式として解釈できない場合は拒否する。要件 5.3（pack をメモリに溜めず一定量のメモリで転送する）は、解析対象を先頭に限ることで保たれる
2. **読み取った先頭を upload-pack に書き戻す** — 本文は upload-pack にそのまま全部渡す必要がある。`peekWantSection` はストリームを閉じずに `pause()` で止め、読み取った先頭は `spawnUploadPack({ stdinPrefix })` で書き戻してから残りを pipe する（`vault-want-guard.ts`）
3. **絞り込み指定を判定する** — 公開したパターン集合を指す `sparse:oid` 以外が含まれていれば、到達性の確認に進まず拒否する（`vault-sparse-filter.ts` の `findUnsupportedFilters`、要件 5.9。「転送量を絞る手段」参照）
4. **ビュー ref からの到達性を確認する** — 要求 1 件ごとに `git merge-base --is-ancestor <要求された ID> refs/namespaces/<viewRef>/refs/heads/main` を実行し、非ゼロ終了なら拒否する（`findWantsOutsideView`）。commit でないもの・他ビューの commit・存在しない ID・ビュー ref 自体が無い場合のすべてが拒否側に落ちる（閉じる方向に倒れる）
5. **作業量を縛る** — 同一 ID の重複を排除し、異なる ID が 64 件を超えるリクエストは 1 件も確認せず拒否し、残りは直列に確認する。要求 1 件ごとに git プロセスが必要なため、件数をクライアントが決められる状態を残さない
6. **拒否の返し方** — HTTP 200 と pkt-line 1 本の `ERR vault: requested object is not available in this view`。upload-pack 自身が拒否時に返す形と同じなので、git クライアントは `fatal: remote error: ...` と表示する。「ビューに無い」と「そもそも存在しない」で文言を変えず、リポジトリの保持内容を応答から推測させない（要件 2.3）。拒否はログに記録する

### この検査が拒否する正当な用途（既知の制約）

- **公開していない絞り込み指定** — `blob:none` などはファイルの中身を後から ID で名指しして取り直す方式なので拒否される（要件 5.9）。転送量を絞る用途は公開済みの `sparse:oid` で満たす（次節）
- **protocol v2 の本文** — 現在 gateway はクライアントの `Git-Protocol` ヘッダを転送しないため upload-pack は v0 でしか動かず、本検査も v0 の形式のみ解釈する。v2 を通すなら本検査の拡張が前提

いずれも Revalidation Triggers に登録済み。

---

## 転送量を絞る手段（要件 5.9–5.11）

clone はビューに含まれる object を全量転送する。`git sparse-checkout` は作業ツリーに書き出すファイルを選ぶだけで、転送量は変わらない。shallow clone はビューの過去の commit を省ける。squash（要件 6）が短くするのは namespace の履歴だけで、ビューの履歴は squash しない（既存の clone が `git pull` で早送りできるように、合成のたびに前回のビューの commit を親にする）。省ける量は、その利用者が前に取得してからの変更の量で決まる。ほかに使える手段は partial clone の絞り込み指定である。

git の絞り込み指定のうち、**除外をサーバ側で適用して 1 リクエストで完結するのは `sparse:oid=<blob>` だけ**である。sparse-checkout 形式のパターンを書いた blob を指定する形式で、upload-pack がそのパターンで除外されるファイルの中身を pack に入れない。クライアントは最初の応答で checkout に必要なものを受け取り、以後 object を個別に要求しない。したがって要求は commit 1 件のままで、要件 5.6–5.8 の検査を変更なしで通る（実測: 本文 252 バイト・要求 1 件）。

他の指定（`blob:none` / `blob:limit` / `tree:<n>` / `object:type` / `combine:`）はいずれもファイルの中身を後から ID で名指しして取り直す方式なので、要件 5.6 の検査に必ず拒否される。`uploadpack.allowFilter` は指定の種類ごとに分けられないため、受理してしまう分をこの検査で拒否する（要件 5.9）。拒否しない場合、`git clone --filter=blob:none` は clone だけ成功して checkout が object ごとのエラーの列とともに失敗し、作業ツリーが空のまま残る（実測）。

### 公開するパターン集合

| name | パターン | object ID |
|---|---|---|
| `exclude-user-pages` | `/*` と `!/user` | `ab678fd8055db49e954e61acfdb76add2a6291b9` |

- object ID は内容から決まるため、パターンを変えると ID も変わる（Revalidation Trigger）。ID は計算して求め、repo の状態に依存させない（判定に使う集合が解決できない状態を作らない）
- `refs/vault/sparse-filters/<name>` から参照させ、gc で消えないようにする（要件 5.10）。この ref は `refs/namespaces/` の外なので、どのビューにも広告されない
- 公開した集合以外の `sparse:oid` は拒否する（要件 5.9）。任意の object を指定できると、返ってくるパスの集合からその object の内容を推し量る余地が生じる（実測で応答サイズに差が出た）
- クライアントは同じパターンをローカルの sparse-checkout にも設定する必要がある。設定しないと checkout がサーバの除外したファイルを要求し、要件 5.6 の検査に拒否される

削減幅の実測（20,000 ページ・うち 5,000 が `user/` 配下）: 6,269,214 → 4,815,099 バイト（23.2%）。詳細と他案との比較は [`research.md`](./research.md) の「転送量を絞る手段 — git の絞り込み指定の比較」と Decision D。

---

## 起動時の片付け

要件 12 に対応する。以前の版が作った、利用者に対応しない共有の view（`anonymous-view`）を、起動のたびに bare repo と `vault_user_views` から取り除く。共有の view を残さない理由は [`../growi-vault-gateway/research.md`](../growi-vault-gateway/research.md) の「漏れの経路」、起動時に行う理由と失敗しても起動を続ける理由は [`research.md`](./research.md) の Decision F・G を参照。

### 対象

- bare repo の `refs/namespaces/anonymous-view/`（`refs/heads/main` の ref と HEAD ファイル）
- `vault_user_views` の、`userId` が null の記録。`{ userId: { $type: 'null' } }` で選ぶので、`userId` フィールドを持たない文書は対象にしない

### 実装

`vault-legacy-anonymous-view.ts` の `removeLegacyAnonymousView()` が行う。`anonymous-view` という名前と記録の選び方はこのファイルだけが持ち、`VaultUserViewModel` に片付け専用の static は置かない。

`server-runtime.ts` が、`initRepo()`（要件 9.1）の直後、`installSparseFilters()`（要件 5.10）と instruction watcher の開始（要件 1.1）より前に呼ぶ。

1. `VaultRepoStorage.deleteNamespace('anonymous-view')` で ref と HEAD を消す（本書「VaultRepoStorage」）
2. 1 が成功したときだけ、`VaultUserViewModel.deleteMany({ userId: { $type: 'null' } })` で記録を消す

- **毎回の起動で実行する**: どちらの手順も、対象が無ければ何もしない（要件 12.3）
- **失敗しても起動を止めない**: 例外は投げず、error ログを 1 件残して起動を続ける。次の起動でもう一度試みる（要件 12.4）。1 で失敗した場合、記録は消さずに残る
- **再構築は要らない**: `reset-all` を経ずに、その場で消す（要件 12.5）
- **ほかには触れない**: 消すのは `refs/namespaces/anonymous-view/` のディレクトリ 1 つと、`userId` が null の記録だけである。利用者の view、コンテンツの namespace、`refs/vault/sparse-filters/` は変えない（要件 12.6）

### `packed-refs` との関係

`deleteNamespace` は `readRef` を使わないので、`packed-refs` がある repo（本書「VaultMaintenanceScheduler」の「ref は常に loose ファイルで保つ」で、再構築を求める状態）でも片付けは動く。`packed-refs` からは対象の ref の行だけを消し、ほかの ref は変えない。そのため、ほかの namespace について再構築が必要な状態は、片付けの後も残る（片付けはその状態を隠さない）。その状態は再構築で解消する。

### 消した後の object

`anonymous-view` の履歴からしかたどれない object は、周期 gc（`--prune=2.weeks.ago`、要件 6.4）が消すまで object pool に残る。その間も、clone / fetch が受け取れるのは自分の view の ref からたどれる object だけなので（本書「ビュー外 object の要求の拒否」）、どの利用者にも返らない（要件 12.7）。

### 削除してよい時期

すべての環境で片付けが済んだ後は、何もしない処理になる。次のメジャー版で、このファイルと呼び出しを削除してよい。

## 参考情報

- [git namespaces](https://git-scm.com/docs/gitnamespaces) — `GIT_NAMESPACE` 環境変数の仕様。読み取りのアクセス制御には使えないことも明記されている（[research.md](./research.md) の「`GIT_NAMESPACE` は読み取りの隔離にならない」参照）
- [git smart HTTP protocol](https://git-scm.com/docs/http-protocol) — upload-pack wire format
- [isomorphic-git GitHub](https://github.com/isomorphic-git/isomorphic-git) — v1.38.x API リファレンス
- [MongoDB change streams](https://www.mongodb.com/docs/manual/changeStreams/) — resume token の挙動
- `.kiro/specs/growi-vault/research.md` — アーキテクチャ選定の詳細な根拠（isomorphic-git vs git binary の評価、namespace モデルの選定等）
