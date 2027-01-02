# 設計書: growi-vault-gateway

## 概要

`growi-vault-gateway` は、`apps/app` 内の feature として実装される GROWI Vault の **唯一の security perimeter** である。外部 git クライアントからの clone / fetch リクエストを受信し、GROWI 既存資産（PAT 認証 / ユーザーグループ / audit log）を使用して認証、読む人の情報の組み立て、clone を受け付けるかの判定を行い、git の通信を vault-manager へ中継する。

本 spec は `apps/app/src/features/growi-vault/` 配下の gateway・認証・bootstrap の入口・管理 UI と、`packages/core/src/interfaces/vault/` の共通 DTO 型の置き場所を対象とする。git bare repo 操作・namespace tree 更新・per-user view ref 合成は `growi-vault-manager` spec の責務である。ページの配置先と読める namespace の規則、ページの変更の知らせ、指示と compose-view の受け渡しの形は `growi-vault-page-placement` spec の責務である。

### Goals

- git smart HTTP エンドポイント `GET/POST /vault.git/...` を提供する
- GROWI 既存 PAT 認証基盤を再利用し、HTTP Basic Auth → ユーザー解決を実現する
- 特定した利用者と、その利用者が属するグループから、読む人の情報を作って vault-manager に渡す
- 初回有効化・災害復旧時の bootstrap の入口を apps/app に置く
- vault-manager への compose-view RPC と git body proxy を提供する
- 管理者が機能の状態・bootstrap 進捗・audit log を確認できる UI を提供する

### Non-Goals

- bare repo 操作・git object I/O・git upload-pack の spawn（→ growi-vault-manager）
- namespace tree の更新・per-user view ref 合成（→ growi-vault-manager）
- vault_instructions の change stream 消化（→ growi-vault-manager）
- 配置先と読める namespace の規則、ページの変更の知らせ（→ growi-vault-page-placement）
- PAT 発行・管理 UI（→ 既存 AccessToken 機能）

---

## 境界コミットメント

### apps/app の追加責務（`src/features/growi-vault/`）

- `GET/POST /vault.git/...` を唯一の対外エンドポイントとして提供する
- 認証・認可は apps/app 標準 middleware 構成を共有する（要件 11）。git 固有の差異のみを 2 つの seam に局所化する: (a) `Authorization: Basic base64(x:PAT)` から PAT を抽出し標準トークン解決へ橋渡しする credential adapter、(b) 認証失敗時に `/login` リダイレクトではなく git 互換の `401 + WWW-Authenticate: Basic` を返す `loginRequired` の `fallback`
- ユーザー必須化は `loginRequiredFactory(crowi, false)` に委譲する。利用者を特定できない clone / fetch は、ゲスト閲覧の設定（`restrictGuestMode` / `wikiMode`）によらず 401 で拒否する（要件 2.4）
- 特定した利用者の所属グループ（内部 + 外部）を引き、読む人の情報（`VaultReader` = `{ userId, groupIds }`）を組み立てる（要件 3）
- clone / fetch を受け付けるかを、`decideReadiness` の答えで決める（要件 1.5）
- 初回有効化 / 災害復旧時の bootstrap の入口（起動時の環境変数と、admin UI の Wipe Vault）と、bootstrap の状態の取得
- vault-manager への compose-view RPC 呼び出し
- git request body の vault-manager への透過 proxy
- 既存 audit log への vault イベント記録
- Wipe Vault (kill switch) / 状態観測の admin 設定 UI
- GROWI 本体の、権限を書き換える保存の条件（要件 4.30）

### Out of Boundary

次は `growi-vault-page-placement` が持つ。本 spec はその design.md の該当する節を参照する。

- 配置先の規則（ページの権限から namespace を決める規則を含む）と、読む人の情報から読める namespace を決める規則（PlacementRule、ReaderNamespaces）
- ページの変更の知らせ（PageChangeNotifier）、指示の書き込み（InstructionWriter）、page service の `pagesWrittenInBulk`、配置の反映
- 指示の種類と payload の形（`vault-instruction.ts`）、compose-view の受け渡しの形（`vault-compose-view.ts`）、配置先の一覧の形式のバージョン（`vault-format.ts`）
- clone を受け付けるかの判定の規則（VaultReadiness）。作り直しが要る状態と vault-manager とのバージョンの不一致で clone を断ることと、その表示（VaultAdminRoutes / VaultAdminSettings（変更））
- bootstrap が作り直しを `rebuild` の指示で行い、突合の記録を待つこと（BootstrapRunner（変更））。定期の全件の突合（FullReconcileScheduler）

次はほかの spec が持つ。

- bootstrap の状態機械の状態と遷移、再試行、heartbeat → growi-vault-resilience
- 手動の再同期の入口・上限・履歴 → growi-vault-reconcile
- ビューの合成、git の配信、squash と gc → growi-vault-manager

### 許可された依存関係

- `access-token-parser` ミドルウェア（標準トークン解決）、`AccessToken.findUserIdByToken`
- `extractAccessToken` / `X_GROWI_ACCESS_TOKEN_HEADER_NAME`（PR #11244。token-source 単一情報源、`X-GROWI-ACCESS-TOKEN` 対応。master → dev/8.0.x → feat/growi-vault 経由で到達）
- `loginRequiredFactory(crowi, isGuestAllowed=false, fallback)` ミドルウェア（ユーザー必須化、第3引数で git 用 fallback を差し替え）
- `UserGroupRelation` / `ExternalUserGroupRelation` の `findAllUserGroupIdsRelatedToUser`
- 既存 audit log インフラ
- `@growi/core` の DTO 型
- `vault_sync_state` の vault-manager の欄（`contentFormatVersion`）の読み取り（clone の受け付けの判定に使う）

### 再検証トリガー

- access-token-parser / `loginRequiredFactory` のインターフェース変更
- 利用者を特定できない clone / fetch を許可する変更（vault のビューは 1 人の利用者に 1 本だけ対応する前提に立っており、複数の相手が共有するビューの履歴の持ち方を先に決める必要がある。research.md の「漏れの経路」参照）
- `@growi/core` の Vault DTO 型の breaking change
- apps/app が読む人を特定する方法（PAT から利用者を引く）や、所属グループの ID を引く方法（`resolveGroupIds` が内部と外部のグループから引く）を変えるとき。読む人の情報（`VaultReader`）は growi-vault-page-placement の読む人の namespace の規則の入力なので、両方の spec で確かめる
- PAT のスコープで読める範囲を絞ることを足すとき（要件 2.5）。絞る情報は読む人の情報（`VaultReader`）で運び、growi-vault-page-placement の読む人の namespace の規則が当てはめる。両方の spec と `vault-compose-view.ts` を合わせて変える
- `ComposeViewRequest` の形、期待する形式のバージョンの確かめ方、vault-manager の 409・400 を「バージョンが合わない」503 に、503 を「作り直しが要る」503 にする対応を変えるとき（growi-vault-page-placement の ComposeViewController と合わせて確かめる）
- `decideReadiness` の判定や、clone の受け付けに使う bootstrap の状態の名前（`running`・`verifying`・`done` など）を変えるとき（growi-vault-page-placement の VaultReadiness と growi-vault-resilience の状態機械と合わせて確かめる）
- 権限を書き換える保存の条件（要件 4.30）を外す、権限を書き換えるのにこの条件を通らない経路を足す、または Page モデルの `grant`・`grantedGroups`・`grantedUsers` の名前や意味を変えるとき（`savePageIfUnchanged` はこの 3 つを比べる）

---

## アーキテクチャ

### コンポーネント構成図

```mermaid
graph TB
    subgraph External [外部]
        Cli[git クライアント]
    end

    subgraph AppsApp [apps/app - features/growi-vault/]
        VGate[VaultGatewayRouter]
        VAuth[VaultPatAuth middleware]
        VReader[ReaderIdentity]
        VReady[VaultReadiness - page-placement]
        VBoot[VaultBootstrapper]
        VClient[VaultManagerClient]
        VSettings[VaultSettingsService]
        VAdmin[VaultAdminSettings UI]
        AuditLog[(既存 audit log)]
    end

    subgraph VaultMgr [apps/growi-vault-manager - internal only]
        Compose[POST /internal/compose-view]
        GitProxy[GET|POST /internal/git/...]
    end

    subgraph Mongo [MongoDB]
        AT[accesstokens]
        UGR[user-group-relations / external-user-group-relations]
        Inst[vault_instructions]
        SyncState[vault_sync_state]
        Settings[configs app:vault*]
    end

    Cli -->|HTTPS git smart HTTP| VGate
    VGate --> VAuth
    VAuth -->|PAT 検証| AT
    VGate --> VReady
    VReady -->|bootstrapState / contentFormatVersion| SyncState
    VGate --> VReader
    VReader --> UGR
    VGate -->|shared secret| VClient
    VClient -->|POST /internal/compose-view reader| Compose
    VClient -->|GET|POST /internal/git/...| GitProxy
    VBoot -->|bootstrap* fields| SyncState
    VBoot -.->|rebuild の指示 - page-placement| Inst
    VAdmin --> Settings
    VGate -->|feature flag| Settings
    VGate --> AuditLog
```

---

## ファイル構成計画

### apps/app

括弧の spec 名は、その spec が持つファイルである。名前の無いものは本 spec が持つ。

```
apps/app/src/features/growi-vault/
├── server/
│   ├── routes/
│   │   ├── vault-gateway.ts           # GET/POST /vault.git/* — 認証 + 受け付けの判定 + 読む人の情報 + proxy
│   │   ├── vault-admin.ts             # admin API（状態 / wipe (kill switch) / storage stats）
│   │   ├── vault-page.ts              # 手動の再同期の入口（growi-vault-reconcile）
│   │   └── reconcile-rejection.ts     # 同上
│   ├── services/
│   │   ├── reader-identity.ts         # 利用者の所属グループの ID（内部 + 外部）を引く
│   │   ├── vault-bootstrapper.ts      # bootstrap の facade（resilience 層を組み立てる）
│   │   ├── vault-manager-client.ts    # vault-manager との HTTP RPC + body proxy
│   │   ├── vault-manager-http-error.ts # vault-manager の 2xx 以外の答え（状態コードと本文）
│   │   ├── vault-settings-service.ts  # vaultEnabled, endpoint, secret の取得（全て ConfigSource.env で env のみから読む）
│   │   ├── vault-readiness.ts         # clone を受け付けるか（growi-vault-page-placement）
│   │   ├── vault-page-notifier.ts     # ページの変更の知らせ（growi-vault-page-placement）
│   │   ├── vault-instruction-writer.ts # 指示の書き込み（growi-vault-page-placement）
│   │   ├── resilience/                # bootstrap の状態機械（growi-vault-resilience）、定期の全件の突合（growi-vault-page-placement）
│   │   └── reconcile/                 # 手動の再同期（growi-vault-reconcile）
│   ├── middlewares/
│   │   ├── vault-pat-auth.ts          # credential adapter（PAT から利用者を特定する）
│   │   └── vault-auth-challenge.ts    # 利用者を特定できない要求への 401 応答 + VAULT_AUTH_FAILURE 記録
│   ├── interfaces/
│   │   └── vault-activity-recorder.ts # audit log 記録コールバックの型（VaultActivityRecorder）
│   ├── models/
│   │   ├── vault-instruction.ts       # 書き込み用 Mongoose model（owned: apps/app）
│   │   ├── vault-sync-state.ts        # bootstrap 進捗 owned by apps/app（bootstrap* fields）
│   │   ├── vault-reconcile-run.ts     # vault-manager の突合の記録の読み取り（growi-vault-page-placement）
│   │   └── vault-reconcile-log.ts     # 手動の再同期の受け付けの記録（growi-vault-reconcile）
│   └── index.ts                       # feature 登録
└── client/
    ├── admin/
    │   ├── VaultAdminSettings.tsx     # 機能の状態 + bootstrap 進捗表示 + Wipe Vault + audit log filter リンク
    │   └── index.ts
    └── components/                    # 手動の再同期の UI（growi-vault-reconcile）
```

### packages/core

```
packages/core/src/interfaces/vault/
├── vault-instruction.ts   # 指示の型と定数、Namespace（形は growi-vault-page-placement）
├── vault-compose-view.ts  # VaultReader, ComposeViewRequest, ComposeViewResponse（形は growi-vault-page-placement）
├── vault-format.ts        # VAULT_PLACEMENT_FORMAT_VERSION（growi-vault-page-placement）
├── vault-reconcile-run.ts # 突合の記録の形（growi-vault-page-placement）
├── vault-apply-retry.ts   # 再試行の状態の形（growi-vault-page-placement）
├── vault-health.ts        # vault-manager の /health の形（growi-vault-page-placement）
├── vault-storage-stats.ts # StorageStatsResponse
└── index.ts               # barrel
```

### 既存ファイルへの修正

- `apps/app/src/server/models/config-definition.ts` — `app:vaultEnabled`・`app:vaultManagerEndpoint`・`app:vaultManagerInternalSecret` を追加
- `apps/app/src/server/routes/index.ts`（または app 起動箇所）— `VaultGatewayRouter` を登録
- `packages/core/package.json` — `./dist/interfaces/vault` の export を追加
- `apps/app/src/server/models/page.ts`・`apps/app/src/server/models/errors.ts`・`apps/app/src/server/service/page/index.ts`・`apps/app/src/server/service/page-save/update-page-body.ts` — 権限を書き換える保存の条件（`savePageIfUnchanged`、`PageGrantConflictError`。要件 4.30）

---

## コンポーネントとインターフェース

### VaultGatewayRouter

| フィールド | 詳細 |
|-----------|------|
| Intent | git smart HTTP の唯一の対外エンドポイント。feature flag・auth・受け付けの判定・読む人の情報・proxy・audit を統括する |
| 要件カバレッジ | 1, 2.4, 3.2, 6, 7.1, 8.1, 10 |

**API コントラクト**

| Method | Endpoint | Auth | Response Content-Type | Errors |
|--------|----------|------|----------------------|--------|
| GET | `/vault.git/info/refs?service=git-upload-pack` | HTTP Basic | `application/x-git-upload-pack-advertisement` | 401, 404, 500, 502, 503 |
| POST | `/vault.git/git-upload-pack` | HTTP Basic | `application/x-git-upload-pack-result` | 401, 404, 500, 502, 503 |
| ANY | `/vault.git/git-receive-pack` | — | — | 403 |
| OTHER | `/vault.git/*` | — | — | 404 |

**責務と制約**
- `VAULT_ENABLED` 環境変数が false の場合、`info/refs` および `git-upload-pack` に対して 404 を返す（環境変数による永続的な設定状態であり「一時的に処理できない」を意味する 503 ではない。Retry-After も付与しない）
- `decideReadiness`（growi-vault-page-placement の VaultReadiness）が `ready` 以外を返したら、利用者を特定できた clone / fetch に 503 と理由ごとの文言を返す。`Retry-After: 60` は bootstrap が `running`・`verifying` のときだけ付ける（要件 1.5）
- `git-receive-pack` への全リクエストに 403 `read-only repository`
- 受け付けたら、`resolveGroupIds` で所属グループを引き、`composeView({ reader: { userId, groupIds } })` を呼ぶ。形式のバージョンは、`VaultManagerClient` が全要求に付けるヘッダー `VAULT_CLIENT_FORMAT_HEADER` で伝わり、vault-manager の ClientFormatGuard が確かめる（要件 3、6.1）
- 成功・失敗とも既存 audit log にイベントを記録する。利用者を特定できているときは、ID とユーザー名を組にして `user` に渡す（ユーザー名でも絞り込めるようにするため）
- 認証・認可は標準 middleware チェーンに委譲する（下記「認証・認可ミドルウェア構成」参照）。利用者を特定できない要求は、ゲスト閲覧の設定によらず 401 で拒否する（要件 2.4）
- apps/app は git wire format を解釈せず、HTTP body を vault-manager にパイプし stdout をクライアントにパイプするだけ

---

### 認証・認可ミドルウェア構成（標準チェーンとの整合）

| フィールド | 詳細 |
|-----------|------|
| Intent | `/vault.git/*` を apps/app 標準の middleware チェーンに乗せ、認可ロジックの並行実装を排除する |
| 要件カバレッジ | 11, 2.4, 10.3, 10.4 |

**標準チェーンとの対応**

canonical な apiv3 ルート（例: `apiv3/pages`）は次の合成を使う:

```
rateLimiter → [maintenanceMode] → accessTokenParser([SCOPE...]) → loginRequired(crowi, true) → [excludeReadOnlyUser] → handler
```

`/vault.git/*` も同じ並びを共有し（`loginRequired` の第 2 引数は `false`）、git 固有の差異だけを 2 つの seam に局所化する:

```
[maintenanceMode] → credentialAdapter (seam #1) → loginRequiredFactory(crowi, false, rejectWithChallenge) → handler
```

| チェーン要素 | vault gateway での扱い |
|---|---|
| rateLimiter | 既存をそのまま適用（mount は rate limiter の後段。要件 10.3） |
| maintenanceMode | 標準 middleware を適用（停止時は gateway も一貫して unavailable を返す） |
| トークン解決 | `extractAccessToken`（PR #11244）と同一 precedence を共有（`Bearer` > `X-GROWI-ACCESS-TOKEN` > query > body）。git 用に Basic password の fallback を 1 段足すだけ（seam #1 = VaultPatAuth）。下記「reverse proxy の Basic 認証共存」参照 |
| ユーザー必須化 | `loginRequiredFactory(crowi, isGuestAllowed=false, rejectWithChallenge)` を再利用。ゲストは通さず、ゲスト閲覧の設定（`isGuestAllowedToRead()`）は参照しない（意図的逸脱・下記） |
| 認証失敗時の応答 | seam #2: `createVaultAuthChallenge(createActivity)` が作る応答（`rejectWithChallenge`）を `loginRequired` の `fallback` に渡し、`/login` リダイレクトの代わりに `401 + WWW-Authenticate: Basic`（git 互換）を返す（下記「VaultAuthChallenge」参照） |
| readOnly ユーザー | clone は read 操作のため `excludeReadOnlyUser` は適用しない（意図的逸脱・下記） |
| CSRF / `certifyOrigin` | git クライアントは origin/CSRF を持たないため適用しない（意図的逸脱・下記） |

**意図的逸脱（要件 11.4 — 暗黙差分にしない）**

- **CSRF / `certifyOrigin` 非適用**: git smart HTTP はブラウザ same-origin の枠外。`info/refs`(GET) と `git-upload-pack`(POST) はいずれも GROWI のデータを変更しない read 系であり、認可は PAT で担保される。
- **`excludeReadOnlyUser` 非適用**: vault clone は読み取り専用のため read-only ユーザーにも許可する。標準 `accessTokenParser` は readOnly ユーザーを一律弾く（`access-token.ts`）が、それは write 系 API 向けの制約であり read-only clone には過剰。この判断は design 上の明示決定として記録する。
- **ゲスト非許可（`isGuestAllowed=false`）**: 読み取り系の apiv3 ルートはゲスト閲覧の設定に従ってゲストを通すが、vault gateway はゲスト閲覧の設定によらず利用者の特定を必須にする。vault のビューは 1 人の利用者に 1 本だけ対応させ、利用者を特定しないビューを作らないためである（理由は research.md の「漏れの経路」と Decision 1 参照）。
- **ハンドラ内の利用者確認**: 本番のチェーンでは `loginRequired` が先に拒否するので到達しない。`crowi` なしで組み立てる経路と型を狭めるためだけにあり、独自の認可判定は持たない。

> これにより `vault-admin` / `vault-page` ルータ（既に `loginRequiredFactory(crowi)` を使用）と gateway の middleware 方針が feature 内で一貫する。

---

### VaultPatAuth

| フィールド | 詳細 |
|-----------|------|
| Intent | git 固有の認証トランスポートを標準 middleware 構成へ橋渡しする credential adapter（seam #1）。Basic password を PAT として解釈し、標準トークン解決でユーザーを解決する。認可判定（ユーザー必須化）は `loginRequired` に委譲し、自前で再実装しない（要件 11） |
| 要件カバレッジ | 2, 11 |

```typescript
// middlewares/vault-pat-auth.ts
type VaultAuthenticatedReq = Request & {
  user?: IUserSerializedSecurely<IUserHasId>; // adapter を通った後は、有効な PAT の利用者だけが入る（passport がセッションから設定した値は消す）
  vaultScopes?: ReadonlyArray<string>;         // PAT の scopes。読める namespace を絞るのには使わない（要件 2.5）
};

// Express middleware を返す。audit は 401 時の VAULT_AUTH_FAILURE 記録に使う
function createVaultCredentialAdapter(
  audit?: VaultActivityRecorder,
): (req: VaultAuthenticatedReq, res: Response, next: NextFunction) => Promise<void>;
```

**実装ノート**
- git クライアントは `Authorization: Basic base64(anyuser:TOKEN)` を送る。adapter は password 部のみを PAT として取り出す（username は無視）
- トークンソース解決は PR #11244 の `extractAccessToken(req)`（`Bearer` > `X-GROWI-ACCESS-TOKEN` > query > body）を再利用し、それが null のとき `Authorization: Basic` の password 部を git ネイティブ fallback として使う。検証は `AccessToken.findUserIdByToken(rawToken, [SCOPE.READ.FEATURES.PAGE])` を共有する
- 有効な PAT の場合は `req.user = serializeUserSecurely(user)` と `req.vaultScopes` を設定して `next()` を呼ぶ。`req.vaultScopes` を読む処理は無い
- どの経路からも PAT が得られない場合は、`req.user` を空にして `next()` を呼ぶ。拒否は後段が行う — adapter は可否を判断しない。passport がセッション cookie から `req.user` を設定していても、それを消す。Vault の利用者は PAT だけで特定する（要件 2.7、research.md の Decision 19）
- 401 には 3 つの拒否点があり、どれも `createVaultAuthChallenge` が作る同じ応答を返す（下記「VaultAuthChallenge」）:
  - **資格情報が提示されたが無効/期限切れ/revoke の場合**: credential adapter が即座に fail-closed で 401 を返し `next()` を呼ばない（要件 2.2）。無効と分かった時点で終わらせるので、後段の構成に頼らずに断れる（research.md の Decision 5）
  - **PAT が無い場合**（ログイン中のセッションがあっても）: `loginRequiredFactory(crowi, false, rejectWithChallenge)` の `fallback` が 401 を返す（要件 2.4、2.7）
  - **ハンドラに入った時点で利用者がいない場合**: ハンドラの `readIdentity(req)` が `null` を返し、ハンドラが 401 を返して終わる。`crowi` を渡さずにルータを組み立てる経路（`loginRequiredFactory` が入らない）でも、利用者を特定できない要求を所属グループの解決と compose-view RPC へ進めないための確認である（要件 2.4 / 3.2）
- エラーメッセージにページ情報を含めない（要件 2.3）

---

### VaultAuthChallenge

| フィールド | 詳細 |
|-----------|------|
| Intent | 利用者を特定できなかった `/vault.git` 要求への応答と、その audit log 記録を 1 か所で作る |
| 要件カバレッジ | 2.2, 2.3, 2.4, 10.1, 10.4 |

```typescript
// middlewares/vault-auth-challenge.ts
function createVaultAuthChallenge(
  recordActivity: VaultActivityRecorder | undefined,
): (req: Request, res: Response) => void;

// interfaces/vault-activity-recorder.ts（activityService.createActivity の部分集合）
type VaultActivityRecorder = (params: {
  ip: string | undefined;
  endpoint: string;
  action: string;
  user?: ActivityUser | null; // { _id, username }; omitted when the reader is unknown
}) => Promise<unknown>;
```

- 応答は `401` + `WWW-Authenticate: Basic realm="GROWI Vault"`、本文なし（要件 2.3）
- `VAULT_AUTH_FAILURE` を audit log に記録する（要件 10.4）。記録の失敗は warn ログに残し、応答には影響させない
- 利用箇所は 3 つ: credential adapter（無効な資格情報）、`loginRequired` の `fallback`（PAT が無い）、ハンドラの `readIdentity` が `null` のとき

---

### ReaderIdentity

| フィールド | 詳細 |
|-----------|------|
| Intent | 特定した利用者の所属グループの ID を引き、vault-manager に渡す読む人の情報を作る |
| 要件カバレッジ | 3.2, 3.8, 3.9, 10.2 |

```typescript
// services/reader-identity.ts
function resolveGroupIds(userId: string): Promise<string[]>;

// @growi/core vault-compose-view.ts（形は growi-vault-page-placement が持つ）
interface VaultReader {
  readonly userId: string;
  readonly groupIds: readonly string[];
}
```

- `UserGroupRelation.findAllUserGroupIdsRelatedToUser` と `ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser` を並べて呼び、両方の ID を文字列にして重複を除く（要件 3.9）
- gateway は、特定した利用者の `userId` と、この `groupIds` だけで `VaultReader` を作る（要件 3.8）。どの namespace が読めるかは vault-manager が決める（growi-vault-page-placement の ReaderNamespaces）
- 引くのは要件 2 で特定された利用者に対してだけで、引数の型も `userId: string` である（要件 3.2）
- 引けなかったときは、gateway が 500 を返し、エラーをログに残す（要件 10.2）

---

### ページの変更の Vault への反映（growi-vault-page-placement）

ページの変更の知らせ、指示の書き込み、配置の反映、ページの権限から namespace を決める規則、読む人が読める namespace を決める規則は、growi-vault-page-placement の design.md（PageChangeNotifier、InstructionWriter、PageService の `pagesWrittenInBulk`、PlacementRule、ReaderNamespaces、PagePlacer）が持つ。要件 3.1、3.3〜3.7、4.1〜4.29 はそちらを指す。

---

### 権限を書き換える保存の条件（GROWI 本体）

| フィールド | 詳細 |
|-----------|------|
| Intent | 同じページの権限の変更が重なっても、保存が置き換えた権限を `update` イベントで正しく知らせる |
| 要件カバレッジ | 4.30 |

- `PageService.updatePage` / `updatePageV4`（権限だけを変える `updateGrant` もここを通る）は、`grant`・`grantedGroups`・`grantedUsers` のどれかを書き換える保存を `savePageIfUnchanged(page, { expectedGrant })` で行う。DB の権限が、保存の要求が読んだ権限と同じときだけ書き、違えば何も書かずに `PageGrantConflictError` を投げる。配列は件数と ID の集合で比べる
- そのため、`pageEvent.emit('update', page, user, { previousGrant, previousGrantedGroups, previousGrantedUsers })` の第 3 引数（`PageUpdateEventExtras`）は、その保存が実際に置き換えた権限である
- 人の保存（`update-page-body.ts`）は、版の衝突と同じくページを読み直して書き直す
- 理由は research.md の Decision 24

---

### VaultBootstrapper

| フィールド | 詳細 |
|-----------|------|
| Intent | 起動時の env-driven bootstrap、および admin UI からの kill switch（Wipe Vault）の入口と、bootstrap の状態の取得をまとめる facade |
| 要件カバレッジ | 5 |

```typescript
type TriggerSource = 'env-true' | 'env-force' | 'admin-force-wipe';

interface VaultBootstrapper {
  /** The only admin-triggered bootstrap entry point. Settles when the run has ended. */
  wipeAndRebootstrap(opts: {
    triggerSource: 'admin-force-wipe';
    onRunning?: () => void;
  }): Promise<void>;
  getStatus(): Promise<BootstrapStatus>;
  getResilienceStatus(): Promise<ResilienceStatus>;
  abortAutoRetry(): Promise<void>;
  initOnStartup(): Promise<void>;
  stop(): Promise<void>;
}

interface BootstrapStatus {
  readonly state: 'pending' | 'running' | 'verifying' | 'done' | 'failed' | 'retrying' | 'escalated';
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly totalEstimated: number | null;
  readonly processed: number;
  readonly lastError: string | null;
  readonly heartbeatAt: Date | null;
  readonly isStaleRunner: boolean;
}
```

- `createVaultBootstrapper()` は growi-vault-resilience の resilience 層を組み立て、各メソッドをそこへ渡す。状態機械の状態と遷移、再試行、heartbeat は growi-vault-resilience が持つ
- bootstrap の 1 回の実行は、`rebuild` の指示を書き、vault-manager の突合の記録を待つ（growi-vault-page-placement の BootstrapRunner（変更））。apps/app はページを読まない
- `processed` は、待っている作り直しで vault-manager がこれまでに配置したページの数である。`totalEstimated` を書く処理は無く、`null` のままである
- `wipeAndRebootstrap()` は `VAULT_BOOTSTRAP_ON_START=force` で始まるのと同じ経路を、triggerSource `admin-force-wipe` で通る
- 初回有効化は `VAULT_BOOTSTRAP_ON_START=true` env で行う

> kill switch 中は bootstrapState が `done` でないため、利用者を特定できた clone / fetch リクエストはすべて 503 で応答される（`running`・`verifying` のあいだは `Retry-After` を付ける）。これにより repository が空 / 不完全な状態でユーザに不整合なデータが見えることはない。

---

### VaultManagerClient

| フィールド | 詳細 |
|-----------|------|
| Intent | vault-manager との HTTP 通信。compose-view RPC と git protocol body の透過 proxy を提供する |
| 要件カバレッジ | 6 |

```typescript
// ComposeViewRequest / ComposeViewResponse / VaultReader は @growi/core の vault-compose-view.ts
// （形は growi-vault-page-placement が持つ）
interface ComposeViewRequest {
  readonly reader: VaultReader;            // { userId, groupIds }
}

interface ComposeViewResponse {
  readonly viewRef: string;  // 'user-<uid>-view'
  readonly commitOid: string;
}

interface VaultManagerClient {
  composeView(req: ComposeViewRequest): Promise<ComposeViewResponse>;

  proxyGitRequest(opts: {
    method: 'GET' | 'POST';
    path: '/internal/git/info/refs' | '/internal/git/git-upload-pack';
    viewRef: string;
    queryString?: string;
    requestBody?: NodeJS.ReadableStream;
  }): Promise<{ status: number; headers: Record<string, string>; body: NodeJS.ReadableStream }>;

  // admin UI のストレージ観測用。vault_namespace_state を直接 read する代わりに RPC 経由で取得する
  getStorageStats(): Promise<StorageStatsResponse>;

  // admin UI の状態表示用（vault-manager の形式のバージョン、再試行の状態）
  getHealth(): Promise<VaultManagerHealth>;
}
```

**実装ノート**
- 全 request に `Authorization: Bearer ${VAULT_MANAGER_INTERNAL_SECRET}` を付与
- `proxyGitRequest` のリクエストには `Authorization: Bearer <secret>` および `X-Vault-View-Ref: {viewRef}` ヘッダーを付与して vault-manager の GitProxyController に伝達する
- proxy は streaming（apps/app 上でフルバッファ化しない）
- vault-manager が 2xx 以外を返すと、状態コードと本文を持つ `VaultManagerHttpError` を投げる。gateway は compose-view の 409・400 を「バージョンが合わない」503、503 を「作り直しが要る」503、ほかの状態コードを 502 にする（要件 6.4）。接続できないときは 503（要件 6.5）
- timeout は 10 分（`/health` は 5 秒）

---

### VaultSettingsService

| フィールド | 詳細 |
|-----------|------|
| Intent | apps/app の config から Vault 関連設定を解決する |
| 要件カバレッジ | 7 |

```typescript
interface VaultSettings {
  readonly enabled: boolean;
  readonly managerEndpoint: string;
  readonly managerInternalSecret: string;
}

interface VaultSettingsService {
  getSettings(): Promise<VaultSettings>;
}
```

---

### VaultAdminSettings（UI）

| フィールド | 詳細 |
|-----------|------|
| Intent | 管理者向けの Vault 状態観測 + bootstrap 操作 + kill switch (Wipe) + audit log リンク UI |
| 要件カバレッジ | 8 |

**画面構成**

| セクション | 内容 |
|---|---|
| Feature status (read-only) | `VAULT_ENABLED` の現在値を表示（環境変数で設定されているため UI からは変更不可。変更は再起動を要する旨を併記） |
| Kill switch | "Wipe Vault" ボタン（`POST /_api/v3/vault/wipe` を発火）。確認モーダル (Yes / Cancel) を表示。発火すると bootstrapState は未完了状態に戻り、Vault の中身が捨てられて全ページが配置し直される（growi-vault-page-placement の要件 7.1）。これが admin UI からの唯一の bootstrap 発火経路 |
| Bootstrap status | `state` (pending/running/verifying/done/failed/retrying/escalated) + 進捗 (`processed / totalEstimated`。`totalEstimated` は `null` なので「—」と出る) + `startedAt` / `completedAt` / `lastError` |
| 作り直しが要る状態・バージョンの不一致・再試行・全件の突合 | 表示の中身は growi-vault-page-placement の VaultAdminRoutes / VaultAdminSettings（変更）が持つ |
| Storage observability | `GET /internal/storage-stats` 経由で取得した namespace 数 / 合計 commit 数 / loose object 数 / repo size / 最終 squash・gc 時刻（vault_namespace_state を直接 read しない） |
| Audit log filter link | 既存 audit log UI に "vault.*" フィルターを適用するリンク |

**UX のポイント**
- `vaultEnabled` トグルは提供しない（環境変数 `VAULT_ENABLED` でデプロイ時に固定）
- 「Prepare GROWI Vault」「Bootstrap」等の独立した非破壊的 bootstrap ボタンは提供しない。初回有効化は `VAULT_BOOTSTRAP_ON_START=true` env で行い、運用中の手動再 bootstrap は Wipe Vault で発火する
- Wipe Vault は破壊的操作であるため確認モーダルを介する（テキスト入力は不要、Yes/Cancel のみ）。発火は audit log に `vault.wipe` として必ず記録する
- bootstrap 中の `vault_instructions.processedAt` の遅れは内部観測のみ（admin に過剰情報を出さない）

---

## データモデル

### vault_instructions コレクション（apps/app が write、vault-manager が read + processedAt 更新）

`op` と `payload` の形（`place-pages`・`reconcile`・`rebuild`）は growi-vault-page-placement の design.md の「Vault instruction contract」が持つ。

```
{
  _id: ObjectId,
  op: VaultInstructionOp,         // @growi/core の VAULT_INSTRUCTION_OPS
  payload: {                      // op ごとに使う欄が決まる
    pageIds?: string[],
    runId?: string,
    scope?: VaultReconcileScope,
    maxPages?: number
  },
  issuedAt: Date,
  processedAt: Date | null,
  abandonedAt: Date | null,     // vault-manager が諦めた時刻。apps/app は書かない（既定値 null）
  attempts: number,
  lastError: string | null
}
インデックス:
  { processedAt: 1, issuedAt: 1 }
  { processedAt: 1 } TTL: expireAfterSeconds 86400
```

### vault_sync_state コレクション（フィールド単位で owner 分離）

```
{
  _id: 'singleton',

  // vault-manager owned（本 spec はこれらを read のみ）
  resumeToken: object | null,
  lastProcessedAt: Date | null,
  watcherInstanceId: string | null,
  contentFormatVersion: number | null,   // clone の受け付けの判定に使う（growi-vault-page-placement）
  applyRetry: VaultApplyRetry | null,    // 再試行の状態（growi-vault-page-placement）

  // apps/app owned（本 spec が write）
  bootstrapState: 'pending' | 'running' | 'verifying' | 'done' | 'failed' | 'retrying' | 'escalated',
  bootstrapStartedAt: Date | null,
  bootstrapCompletedAt: Date | null,
  bootstrapTotalEstimated: number | null,
  bootstrapProcessed: number,
  bootstrapLastError: string | null,      // 失敗時のメッセージ。BootstrapStatus.lastError として API に surface
  bootstrapRunId: string | null,          // bootstrap が待つ突合の記録の runId（growi-vault-page-placement）
  // bootstrapInstanceId / bootstrapHeartbeatAt / bootstrapLastTriggerSource /
  // bootstrapRetryAttempts / bootstrapRetryNextAt / bootstrapRetryAborted は growi-vault-resilience
}
```

> VaultGatewayRouter は `bootstrapState` と `contentFormatVersion` を read して受け付けの判定に使う。`bootstrap*` フィールドは apps/app が write し、`resumeToken` 等は vault-manager が write する。両者の write は disjoint なフィールド集合であるため write 競合は発生しない。

### Configuration（configs コレクションへの追加）

| key | type | 設定方法 | 用途 |
|-----|------|---------|------|
| `app:vaultEnabled` | boolean | **env var only** | 機能 ON/OFF（デプロイ時固定、ランタイム変更不可） |
| `app:vaultManagerEndpoint` | string | **env var only** | vault-manager の URL |
| `app:vaultManagerInternalSecret` | string | **env var only** | shared secret |

### @growi/core 共通 DTO 型

型定義は `packages/core/src/interfaces/vault/` を参照（`VaultInstruction` / `VaultReader`・`ComposeViewRequest`・`ComposeViewResponse` / `StorageStatsResponse` など）。

---

## エラーハンドリング

| エラー種別 | HTTP 応答 | 挙動 |
|-----------|---------|------|
| 認証失敗 | 401 + `WWW-Authenticate` | ページ情報を含まないメッセージ |
| 利用者を特定できない要求（PAT が無い。ログイン中のセッションがあっても同じ） | 401 + `WWW-Authenticate`、本文なし | ゲスト閲覧の設定によらず拒否し PAT を要求（要件 2.4、2.7）。所属グループの解決も compose-view RPC も行わない。audit log に `VAULT_AUTH_FAILURE` を記録 |
| 機能無効（`VAULT_ENABLED=false`） | 404 + git エラー文字列 | `info/refs` / `git-upload-pack` に適用。環境変数による永続的な設定状態のため 503 ではなく 404。Retry-After なし |
| bootstrap 未完了 | 503（`running`・`verifying` のときだけ `Retry-After: 60`） | `decideReadiness` が `bootstrap-not-done`。`pending`・`failed` では管理者の操作が要ること、`retrying`・`escalated` では後でやり直すことを本文で伝える（要件 1.5） |
| 作り直しが要る（Vault の形式のバージョンが合わない） | 503 | `decideReadiness` が `rebuild-required`。作り直しを管理者に頼むよう本文で伝える（growi-vault-page-placement の要件 9.1） |
| push 試行 | 403 `read-only repository` | git クライアントに表示 |
| 所属グループの解決の失敗 | 500 | ログ記録（要件 10.2） |
| compose-view RPC が 409・400 | 503 | vault-manager のバージョンが合わないことを本文で伝える（要件 6.4、growi-vault-page-placement の要件 9.4） |
| compose-view RPC が 503 | 503 | 作り直しが要ることを本文で伝える（要件 6.4） |
| compose-view RPC のそのほかの失敗 | 502 | apps/app から client へ |
| upload-pack proxy 失敗 | 502 | 同上 |
| vault-manager 全体不到達 | 503 | apps/app は warning ログ |

本番のチェーン（`crowi` を渡して組み立てた場合）では、利用者を特定できない要求には、機能無効の 404・bootstrap 未完了の 503 より先に 401 を返す（`loginRequired` がハンドラより前に動くため）。

---

## セキュリティ考慮事項

- **single security perimeter**: vault-manager は外部からアクセス不可（k8s NetworkPolicy）。認証は apps/app で完結する。vault-manager は、apps/app から受け取った読む人の情報だけから読める namespace を決める
- **shared secret**: env var only、DB に保存しない。GROWI Cloud は k8s Secret で両 pod に注入
- **情報漏洩防止**: apps/app が vault-manager に渡すのは、特定した利用者の ID とその利用者の所属グループの ID だけである（要件 3.8）。読める namespace は growi-vault-page-placement の読む人の namespace の規則が決める
- **認証失敗レスポンス**: エラーメッセージにページリスト・存在情報を含めない（要件 2.3）
- **既存 audit log への統合**: 認証失敗（auth-failure）も記録しブルートフォース検出を可能にする
- **レート制限**: 既存 GROWI の rate limiting を `/vault.git/*` にも適用する
- **利用者を特定できない clone の拒否**: ゲスト閲覧の設定によらず、利用者を特定できない clone / fetch は 401 で拒否する。拒否は `loginRequired` の `fallback` とハンドラの `readIdentity` の確認の 2 か所で行い、型の上でも所属グループの解決（`resolveGroupIds`）と compose-view RPC の読む人の情報（`VaultReader`）は `userId: string` しか受け取らない（要件 2.4 / 3.2 / 11）

### reverse proxy の Basic 認証共存（確定 — 要件 2.6）

GROWI が Basic 認証を行う reverse proxy 配下にある場合、proxy の Basic 資格情報と vault の PAT が単一の `Authorization` ヘッダーで衝突する。**PR #11244** が GROWI 全体の解として `X-GROWI-ACCESS-TOKEN` リクエストヘッダーを追加し、`extractAccessToken(req)` を token-source の単一情報源にした（precedence: `Bearer` > `X-GROWI-ACCESS-TOKEN` > `?access_token=` > body）。vault gateway はこれを再利用する:

- **proxy 配下**: git は `git config http.<url>.extraHeader "X-GROWI-ACCESS-TOKEN: <PAT>"` で PAT を送る。`Authorization` は proxy の Basic 用に空く。URL/ログにトークンを漏らさない（`?access_token=` の OWASP 漏洩問題を回避）
- **proxy 無し（通常）**: git ネイティブの `Authorization: Basic base64(x:PAT)` をそのまま受理する

**vault credential adapter（seam #1）の解決順序**:

```
PAT = extractAccessToken(req)                       // Bearer > X-GROWI-ACCESS-TOKEN > query > body
   ?? <Authorization: Basic の password 部>          // git ネイティブ fallback
```

`extractAccessToken` は `Authorization: Basic` を Bearer ではないとして無視する（`extractBearerToken` が `'Bearer '` 始まりのみ受理）。したがって proxy 配下で `Authorization` に proxy の Basic 資格情報が載っていても、それが PAT と誤認されることはなく、`X-GROWI-ACCESS-TOKEN` が優先される。`X-GROWI-ACCESS-TOKEN` 未設定かつ proxy 有りの誤設定時は Basic fallback が proxy パスワードを PAT として検証して fail-closed（401）となる。

> **依存と順序**: `extractAccessToken` / `X_GROWI_ACCESS_TOKEN_HEADER_NAME`（`apps/app/src/server/middlewares/access-token-parser/extract-access-token.ts`）は PR #11244 で **master** に入った。現ブランチ `feat/growi-vault` には **master → dev/8.0.x → feat/growi-vault** のマージ経由で到達する。vault gateway の本改修（seam #1 での `extractAccessToken` 再利用）は、その helper が現ブランチに入った後に実装する（tasks 側で依存順を明示する）。

---

## 要件トレーサビリティ

| 要件 | コンポーネント |
|------|--------------|
| 1（git HTTP エンドポイント） | VaultGatewayRouter（1.5 の判定は growi-vault-page-placement の VaultReadiness） |
| 2（PAT 認証 / 利用者を特定できない要求の拒否 / reverse proxy 共存） | VaultPatAuth（credential adapter）、VaultAuthChallenge、認証・認可ミドルウェア構成、VaultGatewayRouter |
| 3.2、3.8、3.9（読む人の情報） | ReaderIdentity、VaultGatewayRouter |
| 3.1、3.3〜3.7 | growi-vault-page-placement（要件 1、2.2、2.6、10.1。ReaderNamespaces、PlacementRule） |
| 4.1〜4.29 | growi-vault-page-placement（要件 2、3、5.4） |
| 4.30（権限を書き換える保存の条件） | 権限を書き換える保存の条件（GROWI 本体） |
| 5（bootstrap） | VaultBootstrapper、VaultSyncStateModel（5.4、5.5、5.8 の作り直しの中身は growi-vault-page-placement の要件 7.1・7.4） |
| 6（vault-manager 通信） | VaultManagerClient、VaultGatewayRouter |
| 7（設定管理） | VaultSettingsService |
| 8（admin UI） | VaultAdminSettings、vault-admin.ts |
| 9（共通 DTO） | @growi/core interfaces/vault/（9.1、9.2 の型の形は growi-vault-page-placement） |
| 10（エラーハンドリング / セキュリティ） | VaultGatewayRouter、VaultPatAuth、VaultAuthChallenge、ReaderIdentity |
| 11（標準 middleware 構成との整合） | 認証・認可ミドルウェア構成、VaultPatAuth |
