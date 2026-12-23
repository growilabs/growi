# 設計書: growi-vault-gateway

## 概要

`growi-vault-gateway` は、`apps/app` 内の feature として実装される GROWI Vault の **唯一の security perimeter** である。外部 git クライアントからの clone / fetch リクエストを受信し、GROWI 既存資産（PAT 認証 / ACL / Page・Revision モデル / audit log）を使用して認証・認可・namespace 判定・instruction dispatch を行う。

本 spec は `apps/app/src/features/growi-vault/` 配下の全コンポーネントと、`packages/core/src/interfaces/vault/` の共通 DTO 型を対象とする。git bare repo 操作・namespace tree 更新・per-user view ref 合成は `growi-vault-manager` spec の責務であり、本 spec のスコープ外である。

### Goals

- git smart HTTP エンドポイント `GET/POST /vault.git/...` を提供する
- GROWI 既存 PAT 認証基盤を再利用し、HTTP Basic Auth → ユーザー解決を実現する
- GROWI ACL に基づいて per-user の accessible namespace 集合を決定論的に計算する
- ページ変更イベントを durable な `vault_instructions` outbox に書き込む
- 初回有効化・災害復旧時の bootstrap を apps/app 主導で実行する
- vault-manager への compose-view RPC と git body proxy を提供する
- 管理者が機能 ON/OFF・bootstrap 進捗・audit log を管理できる UI を提供する

### Non-Goals

- bare repo 操作・git object I/O・git upload-pack の spawn（→ growi-vault-manager）
- namespace tree の更新・per-user view ref 合成（→ growi-vault-manager）
- vault_instructions の change stream 消化（→ growi-vault-manager）
- PAT 発行・管理 UI（→ 既存 AccessToken 機能）
- GROWI ACL 評価ロジック本体（→ page-grant.ts）

---

## 境界コミットメント

### apps/app の追加責務（`src/features/growi-vault/`）

- `GET/POST /vault.git/...` を唯一の対外エンドポイントとして提供する
- 認証・認可は apps/app 標準 middleware 構成を共有する（要件 11）。git 固有の差異のみを 2 つの seam に局所化する: (a) `Authorization: Basic base64(x:PAT)` から PAT を抽出し標準トークン解決へ橋渡しする credential adapter、(b) 認証失敗時に `/login` リダイレクトではなく git 互換の `401 + WWW-Authenticate: Basic` を返す `loginRequired` の `fallback`
- ユーザー必須化は `loginRequiredFactory(crowi, false)` に委譲する。利用者を特定できない clone / fetch は、ゲスト閲覧の設定（`restrictGuestMode` / `wikiMode`）によらず 401 で拒否する（要件 2.4）
- ユーザーがアクセス可能な namespace 集合の決定（GROWI ACL 評価）
- ページの所属 namespace の決定（grant / grantedGroups / grantedUsers から）
- ページ変更イベントの購読 → vault_instructions コレクション書き込み
- 書く前の共通の入口（RenameGate）: 「走っている改名」「止まった改名」「改名の範囲」の判定と、範囲内の変更を改名の記録に残して書き込みを見送ること。dispatcher・ずれ検出（growi-vault-resilience）・手動の再同期（growi-vault-reconcile）が同じ入口を通る
- 権限の変更で外れた namespace からの取り除きを、改名の前後どちらのパスにも出すこと
- 改名の終了の知らせ（ページのイベント `renameFinished`）を受けて、保留したページを書くこと
- GROWI 本体の改名の記録（`pageoperations`）に「改名の最中に変更されたページ」（`changedPageIds`）を持たせ、改名の終了時に `renameFinished` を発行し、起動時に再開を待つ改名の期限を「今」にそろえること。中断した v5 の改名の再開を、descendants の改名の知らせ（`updateMany`）で再開として伝え、再開の始めに改名の記録の期限を 1 回延ばすこと
- 初回有効化 / 災害復旧時の bootstrap 主導（pages cursor stream + seed instructions 発行）
- vault-manager への compose-view RPC 呼び出し
- git request body の vault-manager への透過 proxy
- 既存 audit log への vault イベント記録
- bootstrap 操作 / Wipe Vault (kill switch) / 状態観測の admin 設定 UI

### 許可された依存関係

- 既存 `Page` / `Revision` Mongoose モデル（read-only）
- `access-token-parser` ミドルウェア（標準トークン解決）
- `extractAccessToken` / `X_GROWI_ACCESS_TOKEN_HEADER_NAME`（PR #11244。token-source 単一情報源、`X-GROWI-ACCESS-TOKEN` 対応。master → dev/8.0.x → feat/growi-vault 経由で到達）
- `loginRequiredFactory(crowi, isGuestAllowed=false, fallback)` ミドルウェア（ユーザー必須化、第3引数で git 用 fallback を差し替え）
- `page-grant.ts` の `isUserGrantedPageAccess`、`generateGrantCondition`
- `UserGroupRelation` / `ExternalUserGroupRelation` の group resolution
- 既存 audit log インフラ
- `@growi/core` の DTO 型
- GROWI 本体の `PageOperation` モデル（rename の記録の読み取り、`changedPageIds` への追記と取り出し、期限の更新）、`PageOperationService.init`、ページのイベント（`crowi.events.page`）

### 再検証トリガー

- GROWI Page モデルの grant / grantedGroups スキーマ変更
- access-token-parser / `loginRequiredFactory` のインターフェース変更
- 利用者を特定できない clone / fetch を許可する変更（vault のビューは 1 人の利用者に 1 本だけ対応する前提に立っており、複数の相手が共有するビューの履歴の持ち方を先に決める必要がある。research.md の「漏れの経路」参照）
- `@growi/core` の Vault DTO 型の breaking change
- ページパスエンコーディング規則の変更
- dispatcher が instruction を書く時点: 走っている改名の範囲にあるページは、改名が終わるまで書かれない（RenameGate）。dispatcher の書き込みの時点を前提にする仕組みを足すときは、この遅れを考える
- 改名の記録の期限の延長の仕方（`autoUpdateExpiryDate` の間隔、`TIME_TO_ADD_SEC`）、または `isProcessable()`（記録の期限が過ぎていて、再開してよいかを返す関数）の意味が変わる
- 改名の記録を消す場所が `renameSubOperation` 以外にも増える、または改名の記録を作らない v5 の改名経路が増える（`renameFinished` が出ず、保留したページが改名の終了時に書かれない）
- 改名中に止められる操作（`canOperate` の対象）が変わる。とくに作成が改名中に行えるようになる場合（RenameGate は作成を保留の対象にしていない。削除は保留しないが、改名の前後のパスから取り除く）。また、残っている改名の記録（期限切れを含む）の旧パス・新パスの配下での作成・改名・削除・複製を断らなくなる場合（入れ子でない改名の再開は、中断から再開までのあいだに、改名と関係のないページが旧パスの配下に現れないことを前提にしている。現れると、再開の `rename-prefix` がそのファイルまで新パスへ運ぶ）
- 起動から `afterExpressServerReady`（サーバーが要求を受け付け始めた後に、中断した改名を再開する処理）までにかかる時間が、止まったとみなす猶予（`RENAME_STUCK_GRACE_MS`、10 分）に近づく
- vault-manager の `rename-prefix` が、移動元が無いときに何かをする、または移動先と合わせるときに移動元のファイルを残すように変わる（入れ子でない改名でも、2 回当てた結果が変わり、改名の再開のフォルダの移動が使えなくなる）
- PageService の改名の再開が、すでに新パスにある descendants も `updateMany` に載せる、またはバッチの DB 更新の後のページを載せるように変わる（再開の 1 件ずつの移動と最新の内容の書き直しは、載ったページの旧パスを使う）
- RenameGate が、改名の処理そのものが出す指示（`rename-prefix`、最新の内容の書き直し、1 件ずつの移動）も保留するように変わる（要件 4.16）
- `updateMany` の第 4 引数（`PageUpdateManyEventExtras`）を読む購読者が増える（新しい購読者は `subtree`・`resumed-subtree`・`listed-pages` の 3 通りを扱う必要がある）
- 改名の処理の書き込み（`onPageRenamed`・`onPagesRelocated`）は、書き込みの時点で DB から読んだページの権限と版を前提にしている。ページの権限が Page の `grant`・`grantedGroups`・`grantedUsers` 以外でも決まるように変わる、または権限を変える処理が DB を書き換える前に `update` のイベントを出すように変わる（読み直しの後に変わった権限は、後に届く権限の変更のイベントが、外れた namespace から取り除く。イベントが DB の書き換えより先に出ると、改名の処理がイベントの処理の後に古い権限を読み、取り除かれた namespace にまた書きうる）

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
        VMap[VaultNamespaceMapper]
        VDisp[VaultDispatcher]
        VRGate[RenameGate]
        VRFin[RenameFinishedHandler]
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
        Pages[pages]
        AT[accesstokens]
        UGR[user-group-relations]
        Inst[vault_instructions]
        PageOps[pageoperations]
        SyncState[vault_sync_state bootstrap* fields]
        Settings[configs app:vault*]
    end

    Cli -->|HTTPS git smart HTTP| VGate
    VGate --> VAuth
    VAuth -->|PAT 検証| AT
    VGate --> VMap
    VMap --> Pages
    VMap --> UGR
    VGate -->|shared secret| VClient
    VClient -->|POST /internal/compose-view| Compose
    VClient -->|GET|POST /internal/git/...| GitProxy
    VDisp -->|on PageService event| Inst
    VDisp -->|書く前に判定| VRGate
    VRGate -->|範囲内なら changedPageIds に追記| PageOps
    VRGate --> Pages
    VRFin -->|on renameFinished| VDisp
    VBoot -->|reset-all + bulk-upsert| Inst
    VBoot --> Pages
    VBoot --> SyncState
    VGate -->|bootstrapState read| SyncState
    VAdmin --> Settings
    VGate -->|feature flag| Settings
    VGate --> AuditLog
```

---

## ファイル構成計画

### apps/app に追加

```
apps/app/src/features/growi-vault/
├── interfaces/
│   ├── vault-instruction.ts           # @growi/core からの re-export（ローカル利用のため）
│   └── index.ts
├── server/
│   ├── routes/
│   │   ├── vault-gateway.ts           # GET/POST /vault.git/* — auth + proxy
│   │   └── vault-admin.ts             # admin API（bootstrap 開始 / 進捗 / wipe (kill switch) / storage stats）
│   ├── services/
│   │   ├── vault-namespace-mapper.ts  # ACL → namespace 集合 / page → namespace 計算
│   │   ├── vault-dispatcher.ts        # PageService event 購読 + vault_instructions 書き込み
│   │   ├── vault-descendants-rename-handler.ts # descendants の改名の知らせ（updateMany）を受け、移動の指示を選ぶ
│   │   ├── rename-gate.ts             # 書く前の共通の入口（改名の範囲の判定、保留の記録、止まった改名の引き取り、権限の変更で取り除くパスの候補）
│   │   ├── vault-rename-finished-handler.ts # renameFinished を受け、保留したページを書く
│   │   ├── vault-delete-completely-and-revert-handler.ts # deleteCompletely と revert を受け、remove / upsert を渡す
│   │   ├── vault-bootstrapper.ts      # bootstrap 主導（reset-all + pages cursor → seed instructions）
│   │   ├── vault-manager-client.ts    # vault-manager との HTTP RPC + body proxy
│   │   └── vault-settings-service.ts  # vaultEnabled, endpoint, secret の取得（全て ConfigSource.env で env のみから読む）
│   ├── middlewares/
│   │   ├── vault-pat-auth.ts          # access-token-parser を vault scope で composition
│   │   └── vault-auth-challenge.ts    # 利用者を特定できない要求への 401 応答 + VAULT_AUTH_FAILURE 記録
│   ├── interfaces/
│   │   └── vault-activity-recorder.ts # audit log 記録コールバックの型（VaultActivityRecorder）
│   ├── models/
│   │   ├── vault-instruction.ts       # 書き込み用 Mongoose model（owned: apps/app）
│   │   └── vault-sync-state.ts        # bootstrap 進捗 owned by apps/app（bootstrap* fields）
│   └── index.ts                       # feature 登録
└── client/
    └── admin/
        ├── VaultAdminSettings.tsx     # 機能 ON/OFF + bootstrap 進捗表示 + audit log filter リンク
        └── index.ts
```

### packages/core に追加

```
packages/core/src/interfaces/vault/
├── vault-instruction.ts   # VaultInstructionDoc, VaultInstructionOp, VaultBulkUpsertEntry, VaultInstructionPayload
├── vault-compose-view.ts  # ComposeViewRequest, ComposeViewResponse, Namespace
└── index.ts               # barrel
```

### 既存ファイルへの修正

- `apps/app/src/server/models/config-definition.ts` — `app:vaultEnabled`・`app:vaultManagerEndpoint`・`app:vaultManagerInternalSecret` を追加
- `apps/app/src/server/routes/index.ts`（または app 起動箇所）— `VaultGatewayRouter` を登録
- `packages/core/package.json` — `./dist/interfaces/vault` の export を追加
- `apps/app/src/server/models/page-operation.ts` — 欄 `changedPageIds`（ObjectId の配列）を追加
- `apps/app/src/server/service/page-operation.ts` — `init()` で、`actionStage: Sub` の rename の記録のうち期限が過ぎたものの期限を「今」にそろえる
- `apps/app/src/server/service/page/index.ts` — `renameSubOperation` の最後で、消した記録から `renameFinished` を発行する。`resumeRenameSubOperation` で、再開の始めに記録の期限を 1 回延ばし、descendants の知らせを `resumed-subtree` にする
- `apps/app/src/server/events/page.ts` — `renameFinished` の引数の型（`PageRenameFinishedEvent`）と、`updateMany` の第 4 引数の型（`PageUpdateManyEventExtras`）の `resumed-subtree` を追加

---

## コンポーネントとインターフェース

### VaultGatewayRouter

| フィールド | 詳細 |
|-----------|------|
| Intent | git smart HTTP の唯一の対外エンドポイント。feature flag・auth・ACL・proxy・audit を統括する |
| 要件カバレッジ | 1, 2.4, 6, 7.1, 8.1, 10 |

**API コントラクト**

| Method | Endpoint | Auth | Response Content-Type | Errors |
|--------|----------|------|----------------------|--------|
| GET | `/vault.git/info/refs?service=git-upload-pack` | HTTP Basic | `application/x-git-upload-pack-advertisement` | 401, 404, 503 |
| POST | `/vault.git/git-upload-pack` | HTTP Basic | `application/x-git-upload-pack-result` | 401, 404, 503 |
| ANY | `/vault.git/git-receive-pack` | — | — | 403 |
| OTHER | `/vault.git/*` | — | — | 404 |

**責務と制約**
- `VAULT_ENABLED` 環境変数が false の場合、`info/refs` および `git-upload-pack` に対して 404 を返す（環境変数による永続的な設定状態であり「一時的に処理できない」を意味する 503 ではない。Retry-After も付与しない）
- `bootstrapState !== 'done'` の場合、利用者を特定できた clone / fetch に `503 + Retry-After`（bootstrap は一時的な状態であり 503 が適切）
- `git-receive-pack` への全リクエストに 403 `read-only repository`
- 成功・失敗とも既存 audit log にイベントを記録する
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
  vaultScopes?: ReadonlyArray<string>;         // PAT の scopes（要件 2.5）
};

// Express middleware を返す。audit は 401 時の VAULT_AUTH_FAILURE 記録に使う
function createVaultCredentialAdapter(
  audit?: VaultActivityRecorder,
): (req: VaultAuthenticatedReq, res: Response, next: NextFunction) => Promise<void>;
```

**実装ノート**
- git クライアントは `Authorization: Basic base64(anyuser:TOKEN)` を送る。adapter は password 部のみを PAT として取り出す（username は無視）
- トークンソース解決は PR #11244 の `extractAccessToken(req)`（`Bearer` > `X-GROWI-ACCESS-TOKEN` > query > body）を再利用し、それが null のとき `Authorization: Basic` の password 部を git ネイティブ fallback として使う。検証は `AccessToken.findUserIdByToken(rawToken, [SCOPE.READ.FEATURES.PAGE])` を共有する
- 有効な PAT の場合は `req.user = serializeUserSecurely(user)` と `req.vaultScopes` を設定して `next()` を呼ぶ
- どの経路からも PAT が得られない場合は、`req.user` を空にして `next()` を呼ぶ。拒否は後段が行う — adapter は可否を判断しない。passport がセッション cookie から `req.user` を設定していても、それを消す。Vault の利用者は PAT だけで特定する（要件 2.7、research.md の Decision 19）
- 401 には 3 つの拒否点があり、どれも `createVaultAuthChallenge` が作る同じ応答を返す（下記「VaultAuthChallenge」）:
  - **資格情報が提示されたが無効/期限切れ/revoke の場合**: credential adapter が即座に fail-closed で 401 を返し `next()` を呼ばない（要件 2.2）。無効と分かった時点で終わらせるので、後段の構成に頼らずに断れる（research.md の Decision 5）
  - **PAT が無い場合**（ログイン中のセッションがあっても）: `loginRequiredFactory(crowi, false, rejectWithChallenge)` の `fallback` が 401 を返す（要件 2.4、2.7）
  - **ハンドラに入った時点で利用者がいない場合**: ハンドラの `readIdentity(req)` が `null` を返し、ハンドラが 401 を返して終わる。`crowi` を渡さずにルータを組み立てる経路（`loginRequiredFactory` が入らない）でも、利用者を特定できない要求を namespace 計算へ進めないための確認である（要件 2.4 / 3.2）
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
  user: string | undefined;
  snapshot: { username?: string };
}) => Promise<void>;
```

- 応答は `401` + `WWW-Authenticate: Basic realm="GROWI Vault"`、本文なし（要件 2.3）
- `VAULT_AUTH_FAILURE` を audit log に記録する（要件 10.4）。記録の失敗は warn ログに残し、応答には影響させない
- 利用箇所は 3 つ: credential adapter（無効な資格情報）、`loginRequired` の `fallback`（PAT が無い）、ハンドラの `readIdentity` が `null` のとき

---

### VaultNamespaceMapper

| フィールド | 詳細 |
|-----------|------|
| Intent | (1) ユーザーがアクセス可能な namespace 集合を計算、(2) page が所属する namespace を計算する |
| 要件カバレッジ | 3 |

```typescript
type Namespace = string; // 'public' | `group-${string}` | `user-${string}-only-me` | 'restricted-link'

interface VaultNamespaceMapper {
  // clone/pull 時: ユーザーがアクセスできる namespace 全集合
  // scopes は PAT の scopes（要件 2.5）
  computeAccessibleNamespaces(
    userId: string,
    scopes?: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<Namespace>>;

  // page edit 時: ページが属する namespace（ACL 変更時は前後 namespace を返す）
  // 1 ページが複数の grantedGroups を持つ場合、current に複数の namespace が返る
  computePageNamespaces(page: IPage): { current: ReadonlyArray<Namespace>; previous?: ReadonlyArray<Namespace> };
}
```

**マッピングルール**

| GRANT 種別 | namespace |
|------------|-----------|
| GRANT_PUBLIC | `'public'` |
| GRANT_RESTRICTED（anyone-with-link） | `'restricted-link'` |
| GRANT_USER_GROUP（grantedGroups[i]） | グループごとに `'group-<gid>'`（複数 group ACL は複数 namespace） |
| GRANT_OWNER（grantedUsers[i]） | 閲覧を許可されたユーザーごとに `'user-<granted-user-id>-only-me'`。ページの作成者（creator）は判定に使わない。grantedUsers が空なら namespace 不発行 |
| `/trash` 配下 | namespace 不発行（除外） |
| status !== 'published' | namespace 不発行（除外） |

**accessible namespaces 計算**
- 認証済みユーザー: `['public', 'restricted-link', 'group-<g1>', ..., 'user-<uid>-only-me']`
- 計算は特定された利用者に対してだけ行う（要件 3.2）。利用者を特定できない要求は、gateway が計算の前に 401 で拒否する（要件 2.4）

**実装ノート**
- 既存 `generateGrantCondition` / `isUserGrantedPageAccess` を再利用
- group descendants 解決は既存 `findAllUserGroupIdsRelatedToUser` を利用

---

### VaultDispatcher

| フィールド | 詳細 |
|-----------|------|
| Intent | PageService の in-process event を購読し、vault_instructions コレクションに durable instruction を書き込む |
| 要件カバレッジ | 4 |

```typescript
type VaultInstructionOp =
  | 'upsert'
  | 'bulk-upsert'
  | 'remove'
  | 'rename-prefix'
  | 'reset-all';

interface VaultBulkUpsertEntry {
  readonly pageId: string;
  readonly pagePath: string;
  readonly revisionId: string;
}

interface VaultInstructionPayload {
  readonly op: VaultInstructionOp;
  readonly namespace: Namespace;
  readonly pageId?: string;
  readonly pagePath?: string;
  readonly revisionId?: string;
  readonly entries?: ReadonlyArray<VaultBulkUpsertEntry>;
  readonly oldPrefix?: string;
  readonly newPrefix?: string;
}

/** Pages already renamed in the DB, each with its path after the rename. */
interface PagesRelocatedEvent {
  readonly pages: ReadonlyArray<{
    readonly page: DispatchedPage;
    readonly pagePath: string;
  }>;
}

interface VaultDispatcher {
  onPageChanged(event: PageChangedEvent): Promise<void>;
  /** Returns the namespaces whose instruction could not be written. */
  onBulkOperation(
    event: BulkPageOperationEvent,
  ): Promise<ReadonlyArray<Namespace>>;
  /**
   * Writes the current content of renamed pages at their new paths, in the
   * namespaces they belong to when it is written, as part of the rename
   * itself (not held by the rename gate).
   */
  onPagesRelocated(event: PagesRelocatedEvent): Promise<void>;
}
```

**単一ページ操作の挙動**

- `create` / `update`: `current` 配列の各 namespace に `upsert` 1 件ずつ（pagePath・revisionId・pageId を含む）。書く前に RenameGate を通し、pagePath には RenameGate が DB から読んだパスを使う。`current` も、イベントのページの権限ではなく、RenameGate がパスと一緒に読んだ権限（`grantState`）で求める（要件 4.29。下の「走っている改名の範囲にあるページ」参照）
  - ゴミ箱から元に戻す操作の対象のページは、`'revert'` イベント（`pageEvent.emit('revert', page, updatedPage, user)`。第 2 引数が戻した後のページ）を購読し、`update` として渡す（`vault-delete-completely-and-revert-handler.ts`）。戻す操作はページの `updatedAt` を変えないので、growi-vault-resilience のずれ検出では拾えない。このイベントが反映のきっかけになる
- `delete`: イベントのページの権限で求めた namespace と、処理の時点で DB から読んだ権限（`ReadCurrentPageStates`）で求めた namespace の和の各 namespace から `remove` 1 件ずつ（pagePath は削除直前の値。要件 4.2）。ゴミ箱への移動ではページが DB に残るので、削除の要求がページを読んだ後に保存された権限の変更も、取り除く先に入る。完全削除ではページが DB に無いので、イベントの権限だけになる。DB の読み取りが 2 回失敗したときも、イベントの権限だけで取り除く。改名の範囲にあるページは、そのパスを改名の前後に読み替えたパスにも出す（下の「走っている改名の範囲にあるページ」参照）
  - 購読するイベントは 3 つある。ゴミ箱への移動は `'delete'`（第 1 引数が移動前のページ）、完全削除は `'deleteCompletely'`（`vault-delete-completely-and-revert-handler.ts`）、一緒に削除される配下のページは `'syncDescendantsDelete'`（ページごとに `delete` として渡す）
  - `'deleteCompletely'` は、ゴミ箱を経由しない完全削除とゴミ箱からの完全削除（`deleteCompletely` / `deleteCompletelyV4`）、システムが行う完全削除（`deletePageCompletelyBySystem`。ユーザーの削除に伴うホームページの削除と、期限切れの WIP ページの削除）が、削除前のページを第 1 引数にして発行する。システムによる削除は user を渡さない。空ページでは発行されない（空ページは Vault にファイルが無い）
- ACL 変更: `previous` 配列の各 namespace に `remove` + `current` 配列の各 namespace に `upsert`（各 namespace ごとに 1 件ずつ）
  - 単一ページ更新での ACL 変更の検出: `PageService.updatePage` / `updatePageV4`（権限だけを変える `updateGrant` もここを通る）は `pageEvent.emit('update', page, user, { previousGrant, previousGrantedGroups, previousGrantedUsers })` の第 3 引数で、更新前の権限状態を渡す。権限のフィールドを書き換える保存は、保存の要求が読んだ権限が DB に残っているときだけ書き、残っていなければ `PageGrantConflictError` で断って何も書かない（要件 4.30、research.md の Decision 24）。そのため第 3 引数は、その保存が実際に置き換えた権限である。購読側（`vault-page-update-handler.ts`）は更新前の namespace を計算し、`previous` として dispatcher に渡す
  - dispatcher は `previous` のうち `current` に含まれない namespace（ページが抜けた namespace）にだけ `remove` を発行する。`current` は、イベントのページの権限ではなく、RenameGate の `admit` がパスと一緒に読んだ権限で求める（要件 4.29。ページが DB に無い `gone` では空とし、`previous` のすべてから取り除く）。ページが引き続き属する namespace には `remove` を発行しない（同じ namespace への `remove` と `upsert` は書き込み順が保証されないため）。抜けた namespace が無ければ通常の `update`（coalesce 対象の `upsert`）として扱う。抜けたかどうかは `admit` の答えを見ないと決まらないので、抜けた namespace が無い場合も、`admit` の前に下の `renamesInProgress` を読む。この規則は親ページ grant 一括変更の経路にも同じく適用される
  - `remove` を伴う操作（`delete` / ACL 変更 / 単一ページ rename）は、発行の前に、同じページの coalesce 待ちの `upsert` を対象 namespace のバッファから取り除く（待機中の `upsert` が後から書き込まれて `remove` を打ち消すのを防ぐ）
  - `rename-prefix` を発行する前に、対象 namespace のバッファで coalesce 待ちになっている `upsert` のうち、パスが `<旧 prefix>/` で始まるものを新 prefix のパスに書き換える（待機中の `upsert` が、ディレクトリの移動後に旧パスへファイルを作り直すのを防ぐ）。書き換えの前に、RenameGate の判定を待っている処理（判定から instruction を積み終えるまで）がすべて終わるのを待つ。理由は 2 つある。1 つ目に、旧パスで判定された `upsert` がまだバッファに積まれていないと、書き換えから漏れる。2 つ目に、判定を待っている旧パスへの `remove` が、`rename-prefix` の後に書かれてしまう。待った後に始まる判定は、すでに走っている改名に出会って保留になる
- 単一ページ rename（`onPageRenamed`）: namespace ごとに `remove`（oldPath）+ `upsert`（newPath）を 1 件ずつ。ページ自身は namespace tree 上で blob（`<name>.md`）として保持されるため、ディレクトリ subtree 移動である `rename-prefix` では再配置できない（`rename-prefix` は `type === 'tree'` のエントリのみ移動する）。remove + upsert で blob を確実に旧パスから削除し新パスに再作成する。`upsert` は、書き込みの時点の版を、書き込みの時点の権限で求めた namespace にだけ書き、`remove` は、その namespace とイベントのページの権限で求めた namespace の両方に出す（下の「改名の処理が書く namespace と版」）
- 動いたページの最新の内容の書き直し（`onPagesRelocated`）: 改名の再開で、DB ではもう新パスにあるページの最新の版を、新パスにまとめて書く（要件 4.8、4.25）。バッチのページの権限と版を DB から 1 回の問い合わせでまとめて読み直し、ページごとにその権限で namespace を求め、namespace ごとに entries（pageId・新パス・読み直した版の revisionId）を集めて `bulk-upsert` を書く（下の「改名の処理が書く namespace と版」）。DB に無いページと、版の無いページは書かない。chunk size 上限を超えれば分ける（coalesce の書き出しと同じ処理を使う）。書く前に、そのページの coalesce 待ちの `upsert` を、イベントのページの権限で求めた namespace と読み直した権限で求めた namespace の両方のバッファから取り除く（旧パスの `upsert` が後から書かれないようにする）

**改名の処理が書く namespace と版（要件 4.8、4.28）**

`onPageRenamed`（単一ページの改名、入れ子の改名の再開と v4 互換処理の 1 件ずつの移動）と `onPagesRelocated`（入れ子でない改名の再開での最新の内容の書き直し）が受け取るページのうち、改名されたページ自身はパスを書き換えたときに DB から返ったもの、descendants は PageService がバッチの DB 更新の前に読んだものである。そのあとに権限や版が変わっていることがあるので、書く namespace と版はイベントのページからではなく、書き込みの時点で DB から読み直した権限（`grant`・`grantedGroups`・`grantedUsers`）と版（`revision`）で決める。イベントは版を持たない。理由は research.md の Decision 22。

- 読み直しは `createVaultDispatcher` の第 3 引数の関数（`ReadCurrentPageStates`。既定は Page モデルから読む `readCurrentPageStates`。単体テストでは差し替える）で行う。`onPageRenamed` は 1 ページにつき 1 回、`onPagesRelocated` はバッチにつき 1 回問い合わせる
- `upsert`・`bulk-upsert` は、読み直した版を、読み直した権限で求めた namespace にだけ書く。DB に無いページと、版の無いページは書かない
- `onPageRenamed` の旧パスの `remove` と、待機中の `upsert` の取り除きは、イベントのページの権限で求めた namespace と、読み直した権限で求めた namespace の両方に行う
- 読み直しに失敗したときは 1 回だけやり直し、それでも失敗したら、ページが DB に無いものとして扱い、WARN ログを残す。`onPageRenamed` は旧パスの `remove` を出し、新パスには書かない。`onPagesRelocated` はそのページを書かない
- `rename-prefix`（フォルダの移動）は権限を読み直さず、イベントのページの権限で求めた namespace に出す
- `onBulkOperation` は、`rename-prefix` の書き込みがやり直しても失敗した namespace を返す。例外にはしない

**走っている改名の範囲にあるページ（要件 4.9〜4.24）**

`createVaultDispatcher(namespaceMapper, gate, readPageStates)` は第 2 引数で RenameGate を受け取る（既定は `rename-gate.ts` の本物の実装。単体テストでは差し替える）。第 3 引数は上の「改名の処理が書く namespace と版」の読み直しに使う。

配下のあるページの改名が走っているあいだ、DB では「もう移ったページ」と「まだ移っていないページ」が混ざっている。Vault のフォルダは `rename-prefix` で先に移っているので、まだ移っていないページをそのときの DB のパスで書くと、旧パスにファイルが残る。そこで、範囲内のページの反映は改名が終わるまで書かず、終わった後に DB の状態で書く。判断は改名の記録と DB のページだけで行い、「どのページが移ったか」を推し量る状態は持たない（理由は research.md の Decision 10〜18）。

- `create` / `update` / ACL 変更は、書く前に RenameGate の `admit(pageId)` を通す。結果は 3 通り:
  - `write`: 範囲外。RenameGate が返した DB のパスで、RenameGate がそのパスと一緒に読んだ権限で求めた namespace に書く（イベントの `page.path` と権限は使わない。保存のイベントは要求の最初に読んだ文書を持つので、そのあいだに改名が進んでいたり、同じページの権限の変更が先に処理されていたりすると古い。要件 4.15、4.29）
  - `held`: 走っている改名の範囲内。改名の記録に pageId が残ったので、`upsert` は書かない。改名の終了時に RenameFinishedHandler が書く。権限も返るので、ACL 変更はそれで外れた namespace を決める
  - `gone`: ページが DB に無い。`upsert` は書かない
- `create` は、改名の範囲では `canOperate` で止まるので保留にはならない。RenameGate を通すのは DB のパスを使うためである
- ACL 変更で外れた namespace への `remove` は保留しない。`admit` の前に、RenameGate の `renamesInProgress()` で、配下を移している改名を、走っているものも止まったものもすべて読む。取り除くパスは、イベントのパス（権限が変わったときにページがあったパス）と、`held` と `write` なら RenameGate が返した DB のパスの 2 つを、それぞれ `pathsAcrossRenames` で、ページを保留した改名と `renamesInProgress` が返した改名の前後に読み替えたものすべてである（`pathsAcrossRenames` は、パスを範囲に含まない改名を読み替えに使わない）。`gone` ならイベントのパスとその読み替えだけになる。イベントのパスにも出すのは、権限の変更の後、その処理までのあいだにページが改名されたかゴミ箱へ移されていると、改名やゴミ箱への移動の処理は新しい権限の namespace からしか元のパスを取り除かないからである（要件 4.20、research.md の Decision 16）。止まった改名は保留しない（要件 4.12）が、フォルダをすでに移していることがあるので、取り除きは走っている改名と同じく前後のパスに出す（要件 4.20）。いまも属する namespace への `upsert` は、`write` で版があるときだけ書く
  - `renamesInProgress` を `admit` より先に読むのは、2 つの読み取りのあいだにページを動かして終わった改名も、取り除きの候補に残すためである（後に読むと、その改名の記録はもう消えている）。`renamesInProgress` の後に始まった改名は、`admit` のときに走っていればページを保留するので、`held` の改名に入る。`admit` の後に始まる改名では、フォルダの移動が判定中の処理を待つ（上の「`rename-prefix` を発行する前に」の項）ので、取り除きはフォルダの移動より先に書かれる
  - 改名の範囲で絞らずにすべて読むのは、DB のパスだけが改名の範囲にある場合（権限の変更の後に、ページが改名の範囲へ移された場合）も、その改名の前後に読み替えるためである。DB のパスは `admit` の後でないと分からないので、パスで絞って先に読むことはできない。範囲の判定は `pathsAcrossRenames` が行う
  - `renamesInProgress` が失敗した（DB の一時的な失敗など）ときは、WARN ログを残し、改名が無いものとして、イベントのパスと DB のパスにだけ出す（research.md の Decision 16）
- RenameGate の判定と権限の読み直しは非同期なので、`onPageChanged`・`onPageRenamed`・`onPagesRelocated` は、ページごとの列で、同じページのイベントを届いた順に処理する（先のイベントの `upsert` が、後のイベントの `remove` より後に積まれないように）。複数のページを扱う `onPagesRelocated` のバッチは、そのページのどれかについて先に届いた処理がすべて終わるのを待ってから始まり、それらのページについて後に届いた処理はバッチが終わるのを待つ。失敗した処理は後の処理を止めない（理由は research.md の Decision 17）
- `admit` が失敗した（DB の一時的な失敗など）ときは、WARN ログを残し、イベントのパスと権限で `write` として書く。保存は遅らせず、失敗させない（要件 4.17、4.29）
- `onPageRenamed`、`onBulkOperation`、`onPagesRelocated`（改名の処理そのものが出す指示）は RenameGate を通さない（要件 4.16）
- `delete` は保留しない（ページは DB に無いか、ゴミ箱にある。ゴミ箱のページは Vault に置かないので、どちらでも改名の終了時に書くものが無い）。`admit` も通さない。ただし、システムが行う完全削除（`deletePageCompletelyBySystem`）と、それと一緒に削除される配下のページは `canOperate` を通らないので、走っている改名・止まった改名の範囲でも削除される。改名はフォルダを先に動かすので、DB でまだ動いていないページのファイルが新パスの側にあることがある。そこで、ACL 変更と同じく RenameGate の `renamesInProgress()` で改名を読み、`pathsAcrossRenames(pagePath, renames)` が返すパス（削除直前のパスと、それを範囲に含む改名の前後に読み替えたパス）のすべてに `remove` を出す（入れ子の改名での取り除きすぎの扱いは research.md の Decision 16）。範囲外なら削除直前のパス 1 件だけになる。`renamesInProgress` が失敗したときは、ACL 変更と同じく WARN ログを残し、改名が無いものとして削除直前のパスにだけ出す。読み取りから `remove` を積み終えるまでは、RenameGate の判定を待っている処理と同じく扱い、フォルダの移動（`rename-prefix`）はそれを待つ

**coalesce 挙動**

- 同一 namespace 向けの `upsert` が coalesce window（既定 1 秒）内に 100 件以上発生した場合、dispatcher は 1 件の `bulk-upsert` にまとめる
- coalesce 対象は `create` / `update` のみ（`remove` / `rename-prefix` は混在させない）
- chunk size 上限はデフォルト 1000 entries / instruction

**prefix primitive（親ページのバルク操作）**

- 親ページ rename: 2 経路に分離する。(1) rename されたページ**自身**の blob は `'rename'` イベント購読 → `onPageRenamed`（remove + upsert、上記「単一ページ操作」参照）で再配置する。(2) **descendants** は `pageEvent.emit('updateMany', pages, user, extras)`（`extras` は `PageUpdateManyEventExtras`）を購読して移動する。`scope: 'subtree'`（v5）では、namespace が初めて現れたバッチで、その namespace に `rename-prefix` を 1 件出す（同じ rename の後続バッチでは出さない。rename の区別は `operation` の同一性で行う）。`onBulkOperation` が書き込めなかったと返した namespace（`onBulkOperation` そのものが失敗したときは、そのバッチで出そうとした namespace すべて）は、入れ子でない改名なら「まだ動かしていない」に戻し、失敗が分かった後に届く、その namespace のページを持つバッチでもう一度 `rename-prefix` を出す（page service は購読の処理を待たずに次のバッチへ進むので、失敗が分かる前に届いたバッチでは出さない）。入れ子の改名では戻さない（書き込みが失敗と返っても指示が入っていることがあり、2 回当てると壊れる。dispatcher の 1 回のやり直しで 2 回当たることはありうるが、ハンドラはそれより多くは出し直さない。research.md の Decision 9）。`scope: 'listed-pages'`（v4 互換処理）では、event のページごとに `onPageRenamed` で remove + upsert する（空ページは Vault にファイルが無いので移さない）。中断した v5 の rename の再開（`scope: 'resumed-subtree'`）は下の「中断した改名の再開」のとおりに移す。`rename-prefix` は旧パスのディレクトリ（subtree）を移すだけで、ページ自身の blob（`<name>.md`）はディレクトリの外にあるので動かさない。自分の配下への rename（`/a` → `/a/b`）では、(1) で書かれたページ自身の新しい blob（`a/b.md`）が旧ディレクトリの中に入るが、vault-manager はそれを移動せずその位置に残す。そのため両経路を併用しても、旧パスの blob・subtree は残らず、ページ自身の blob が descendants 側へ運ばれることもない
- 中断した改名の再開（要件 4.8、4.25、4.26）: 購読の処理（`vault-descendants-rename-handler.ts`）は、`scope: 'resumed-subtree'` の知らせを、旧パスと新パスが入れ子かどうかで 2 通りに移す。知らせに載るのは、再開で rename された（中断の前にはまだ動いていなかった）descendants だけで、`operation` は 1 回の再開の全バッチで同じもので、再開ごとに新しく作られる
  - 入れ子でない改名: `subtree` と同じく、`operation` ごとに namespace が初めて現れたバッチで `rename-prefix` を 1 件出す。書き込めなかった namespace は、`subtree` と同じく、失敗が分かった後に届くバッチで出し直す。加えて、どのバッチでも（新しく動かす namespace が無いバッチでも、`rename-prefix` の書き込みに失敗したバッチでも）、空ページを除いたページを、`convertToNewAffiliationPath` で求めた新パスで `onPagesRelocated` に渡す。`rename-prefix` は移動元のディレクトリが無ければ何もせず、移動先があれば中身を合わせるので、中断の前にその namespace のフォルダがすでに移っていても、もう一度当てて結果は変わらない。合わせるときは移動先のファイルを残すので、改名が止まったとみなされてから再開されるまでのあいだに旧パスへ書かれた新しい内容は、`rename-prefix` だけでは消える。それを新パスに戻すのが `onPagesRelocated` の書き直しである。書き直しと `rename-prefix` はどちらが先に処理されても結果は同じになる（書き直しが先なら、合わせるときに移動先の最新のファイルが残る。後なら上書きする）
  - 入れ子の改名（新パスが旧パスの配下にある、または旧パスが新パスの配下にある）: `listed-pages` と同じく、ページごとに `onPageRenamed` で remove + upsert する。`rename-prefix` をもう一度当てると、`/a` → `/a/b` ではディレクトリがもう一段入れ子になり、`/a/b` → `/a` では移し終えたファイルがもう一度動いて配置が崩れる（research.md の Decision 9）
  - 入れ子かどうかは、ページのパスの文字列だけで決める。区切りの `/` を含めて比べるので、`/a` と `/ab` は入れ子ではない。`/` の改名は GROWI が許さないので考えない

```typescript
/** True when one prefix lies under the other, e.g. /a -> /a/b or /a/b -> /a. */
const isNestedRename = (oldPrefix: string, newPrefix: string): boolean =>
  newPrefix.startsWith(`${oldPrefix}/`) || oldPrefix.startsWith(`${newPrefix}/`);
```

- 親ページ grant 一括変更: 影響を受けた各 page に対して per-page `acl-change` instruction を発行（remove from previous namespaces + upsert to current namespaces）。`pageEvent.emit('descendantsGrantChanged', { affectedPages, user })` を購読する

**実装ノート**
- 既存 GROWI `PageEvent`（`apps/app/src/server/events/page.ts`）に subscribe
- descendants の移動は最初のバッチで発行する。rename 処理中に descendant が編集されても、上の「走っている改名の範囲にあるページ」により、改名が終わってから新しいパスで書かれる。ページツリーに載っていない（未変換の）ページが同じ namespace の旧 prefix の下にあると、DB では rename されないまま、ファイルだけが移動する。新パスの古い内容や欠けたファイルは targeted reconcile で直せる（reconcile は `bulk-upsert` しか発行しない）。旧パスに残ったファイルは再構築で消す
- 書き込み失敗時は WARN ログ + リトライ（ページ編集 response とは切り離す）

---

### RenameGate

| フィールド | 詳細 |
|-----------|------|
| Intent | 改名の記録と DB のページだけを情報源に、ページを今書いてよいかを決め、保留なら改名の記録に残す。dispatcher・ずれ検出・手動の再同期・改名の終了時の書き込みが、書く前に通る共通の入口 |
| 要件カバレッジ | 4.9〜4.15, 4.20, 4.21, 4.23, 4.29 |

```mermaid
sequenceDiagram
    participant PS as PageService
    participant PO as pageoperations
    participant G as RenameGate
    participant D as dispatcher / drift / reconcile
    participant F as RenameFinishedHandler
    participant VI as vault_instructions

    PS->>PO: actionStage: Sub に進む（期限を延長し続ける）
    D->>G: 書く前に pageId を渡す
    G->>PO: DB のパスを読み、範囲内の走っている改名に pageId を追記
    PO-->>G: 追記できた
    G-->>D: held（upsert は書かない）
    Note over D: 外れた namespace の remove は前後のパスに書く
    PS->>PO: 記録を消す（中身を受け取る）
    PS->>F: renameFinished（changedPageIds）
    F->>G: 各 pageId（dispatcher 経由）
    G->>PO: 追記を試みる → 0 件
    G-->>F: write（DB のパス）
    F->>VI: upsert（いまのパスと版）
```

**用語**
- **走っている改名**: `pageoperations` の記録のうち、`actionType: Rename`、`actionStage: Sub`（`renameSubOperation` が配下のページを移しているあいだの記録）、`unprocessableExpiryDate > now - RENAME_STUCK_GRACE_MS` のもの。`renameSubOperation` の処理中は、期限が 5 秒ごとに「今から 10 秒後」へ延長される。改名の再開では、descendants を移し始める前にも 1 回延ばす（下の「PageService の改名の再開」）。`actionStage: Main` の記録は含めない（`actionStage: Main` のあいだはまだ `rename-prefix` が出ないので、旧パスに書いたものは後のフォルダの移動で運ばれる）
- **止まった改名**: 上の条件のうち、期限だけが外れた `actionStage: Sub` の記録（期限切れが猶予を超えたもの）。範囲内のページの反映は保留しない（要件 4.12）が、権限の変更で外れた namespace からの取り除きと、削除されたページの取り除きでは、走っている改名と同じく前後のパスに出す。そのために dispatcher は `renamesInProgress` で、走っている改名と止まった改名をあわせて読む（要件 4.20）
- **改名の範囲**: ページのパスが記録の `fromPath` か `toPath` の配下（`<path>/` で始まる）にあること。ページがすでに移ったかどうかは区別しない。走っている改名の一覧を読み、範囲の判定はメモリ上で行う（正規表現の問い合わせを使わない）
- `RENAME_STUCK_GRACE_MS` は 10 分。起動から再開までより十分に長く、`renameSubOperation` が延長を止めてから「止まった」とみなすまでの時間でもある

**Service Interface**

```typescript
interface RenameRange {
  readonly fromPath: string;
  readonly toPath: string;
}

/** Exported by vault-namespace-mapper.ts. */
type PageGrantState = Pick<IPage, 'grant' | 'grantedGroups' | 'grantedUsers'>;

type Admission =
  /** Not in any running rename's range: write at this path, by this grant, both read from the DB at once. */
  | {
      readonly kind: 'write';
      readonly pagePath: string;
      readonly grantState: PageGrantState;
    }
  /** The page is gone from the DB: write nothing. */
  | { readonly kind: 'gone' }
  /** Held by these running renames; recorded on them. */
  | {
      readonly kind: 'held';
      readonly pagePath: string;
      readonly grantState: PageGrantState;
      readonly renames: ReadonlyArray<RenameRange>;
    };

interface RenameGate {
  /** Reads the page's current path and grant, and either admits it or holds it. */
  admit(pageId: string): Promise<Admission>;
  /** Admits pages read from the DB in one batch (drift sweep, reconcile). */
  admitMany(
    pages: ReadonlyArray<{ readonly id: string; readonly path: string }>,
  ): Promise<ReadonlyMap<string, Admission>>;
  /** Returns the held page ids of the renames that stopped, leaving them recorded. */
  takeOverStuckChanges(): Promise<TakenOverChanges>;
  /** Removes the given pages from the given renames, while still stopped, once they were written. */
  releaseTakenOver(released: TakenOverChanges): Promise<void>;
  /** Every rename moving descendants, running or stopped; records nothing. */
  renamesInProgress(): Promise<ReadonlyArray<RenameRange>>;
}

interface TakenOverChanges {
  readonly pageIds: ReadonlyArray<string>;
  readonly renameIds: ReadonlyArray<string>;
}

/**
 * The path plus what it reads as on the other side of each rename it is under:
 * '/a/x' under '/a' -> '/b' gives ['/a/x', '/b/x'].
 */
declare function pathsAcrossRenames(
  pagePath: string,
  renames: ReadonlyArray<RenameRange>,
): string[];
```

**admit**
- ページの `path` を、権限（`grant`・`grantedGroups`・`grantedUsers`）と一緒に 1 回の問い合わせで DB から読む。無ければ `gone`。`write` と `held` は、返すパスと同じ読み取りで得た権限を `grantState` として返す（要件 4.29。理由は research.md の Decision 23）
- そのパスを範囲に含む走っている改名を探し、記録ごとに、その `_id` と走っている条件をあわせた `updateOne` で `$addToSet: { changedPageIds }` を行う。条件に合った記録が 1 つでもあれば `held`（同じ ID がすでにあっても条件に合えば保留とみなす）。確認と記録が 1 回の更新なので、そのあいだに改名が終わる隙間が無い（終わっていれば 0 件で、ふつうに書く）
- 保留にならなかったときは、返す前にパスを DB から読み直す。最初に読んだパスは、改名がまだ移していなかった古いパスかもしれないからである。変わっていれば新しいパスで判定をやり直す（判定は最大 3 回）。保留にならなかったと分かった後に読んだパスは、改名の前か後の正しいパスである（改名の記録は、すべての配下を DB で移し終えてから消える）

**admitMany**（ずれ検出、手動の再同期、bootstrap が使う）
- 呼び出し側が DB から読んだページ（ID とパス）の一覧を受け取る。走っている改名の一覧を 1 回だけ読み、範囲の判定はメモリ上で行い、追記は改名ごとに `$addToSet: { $each }` を 1 回にまとめる
- 保留になったページも含めて、パスと権限を DB から 1 回の問い合わせで読み直す。DB に無ければ（保留になったページでも）`gone`、保留にならずにパスが変わっていたページだけ `admit` で 1 件ずつ判定し直す（`admit` と同じ理由）。`write` と `held` は、この読み直しで得た権限を返す
- `held` の `pagePath` は判定に使ったパス（呼び出し側が読んだ値）で、古いことがある。保留したページは改名の終了時に DB から読み直して書くので、この値で書くことは無い
- 呼び出し側は、ページを読んだときではなく、書き込む直前に呼ぶ（判定から書き込みまでのあいだに改名が始まると、旧パスで書かれ、改名後のパスと両方が Vault に残るため）

**takeOverStuckChanges / releaseTakenOver**（ずれ検出が使う。要件 4.23）
- `takeOverStuckChanges` は止まった記録の `changedPageIds` と、その記録の ID を返す。記録からはまだ外さない
- 書き手が書き終えた後に、書けたページと書くものが無いページの ID を `releaseTakenOver` に渡す。外す先は、そのとき読み出した記録のうち、まだ止まっているものだけである（`$pullAll`）。読み出した後に再開された記録や、読み出した後に止まった記録の保留は外さない（読み出した後の変更を保留しているかもしれず、再開された改名は終わったときに自分の保留を書く）
- 先に外さないのは、書き込みに失敗したときに保留が失われないようにするため（権限だけの変更は更新日時を変えないので、ずれ検出の watermark からも見つからない）。同じページを二度書いても結果は同じなので、重なっても害は無い

**renamesInProgress**（dispatcher の権限の変更と削除が使う。要件 4.2、4.20）
- `actionStage: Sub` の rename の記録を、期限を見ずに読む（走っている改名と止まった改名の両方）。範囲では絞らずに、すべての記録の `fromPath`・`toPath` を返す（範囲の判定は呼び出し側の `pathsAcrossRenames` が行う）
- 改名の記録には何も残さない（保留は `admit` の役目）
- `actionStage: Main` の記録は含めない（そのあいだはまだ `rename-prefix` が出ないので、ファイルは DB のパスにある）

**その他**
- 状態を持たない
- 保留した件数、改名の終了時に書いた件数、ずれ検出が引き取った件数を debug ログに残す

---

### RenameFinishedHandler

| フィールド | 詳細 |
|-----------|------|
| Intent | 改名の終了の知らせ（`renameFinished`）を受け、改名中に保留したページを DB から読み直して書く |
| 要件カバレッジ | 4.18, 4.19, 4.21, 4.22, 4.24 |

- 購読するイベント: `renameFinished`（`vault-rename-finished-handler.ts` の `subscribeToRenameFinished`。Vault の機能の初期化で購読する）
- `changedPageIds` のページを DB から読み、版のあるものを `dispatcher.onPageChanged({ type: 'update', page, revisionId })` に渡す。dispatcher は RenameGate を通すが、改名の記録が消えた後のこの時点では `write` になり、DB のパスで書く。DB に無いページと版の無いページは書かない
- 同じページを改名中に何度変更しても、記録には 1 件だけ残るので、最新の版を 1 回書く（`$addToSet`）
- 保留していないページは扱わない（フォルダの移動で正しい位置にある）
- 1 ページの処理に失敗しても WARN を残して残りを続ける。書いた件数を debug ログに残す

---

### GROWI 本体の変更（改名の記録と、改名の始まり・終わり）

#### PageOperation
- `changedPageIds: ObjectId[]` — 改名の最中に RenameGate が保留したページ。改名以外の操作では使わない。欄の無い既存の文書は空として扱う（migration は不要）
- 記録の寿命が改名の寿命と同じなので、片付けが要らない。再開される改名は同じ文書を使い続けるので、再起動の前に保留したページも残る（要件 4.22）

#### PageOperationService.init
- `actionStage: Main` の記録を消した後、`actionStage: Sub` の rename の記録のうち、期限がすでに過ぎているもの（`unprocessableExpiryDate < now`）だけ、期限を「今」にする。これで、起動から再開までのあいだも、その改名は猶予のうちは「走っている」とみなされる（要件 4.13）。再開が始まれば、期限はまた延長され続ける
- 「今」より先にはしない。先にすると `resumeRenameSubOperation` の `isProcessable()`（期限が過ぎているか）が偽になり、`afterExpressServerReady()` の再開が拒否される
- 期限が未来にある記録は変えない。期限は、同じ改名を 2 か所で同時に処理しないための印でもあり、ローリング更新などで別のプロセスがまだ処理している改名の期限を戻すと、新しいプロセスがそれを再開して二重に処理しうる。期限が過ぎた記録は誰も処理していないので、「今」にしても印の意味は変わらない

#### PageService の改名の再開
- `resumeRenameSubOperation` は、`isProcessable()` の確認の後、`renameSubOperation` を呼ぶ前に、`PageOperation.extendExpiryDate` で記録の期限を 1 回延ばす（要件 4.27）。`renameSubOperation` の期限の自動延長（`autoUpdateExpiryDate`）は 5 秒ごとで、最初の延長は 5 秒後である。期限を延ばさずに、止まった改名を再開すると、その 5 秒のあいだ RenameGate は改名を止まったとみなし、範囲内の変更を旧パスへすぐ書く。その `upsert` がすでに出た `rename-prefix` の後に処理されると旧フォルダが作り直され、入れ子でない改名の再開ではそれを消す指示がどこからも出ない
- 延長に失敗しても再開は止めない（WARN ログを残して続ける）。起動時の再開は改名の記録を 1 件ずつ順に再開するので、1 件の失敗で残りの改名の再開まで止まるからである。失敗したときに影響があるのは、期限切れが猶予を超えた記録を再開する場合（画面からの再開など）だけで、最初の自動延長までの 5 秒ほど、RenameGate はこの改名を止まったとみなす。起動時の再開では `init()` が期限を「今」にそろえているので、延長に失敗しても扱いは変わらない
- 延ばすのは確認の後である。確認の前に延ばすと `isProcessable()` が偽になり、再開が拒否される（`PageOperationService.init` が期限を「今」より先にしないのと同じ理由）。起動時の再開では `init()` が期限を「今」にそろえているので、この延長で扱いは変わらない
- `resumeRenameSubOperation` は `renameSubOperation` に `'resumed-subtree'` を渡す。`renameDescendantsWithStream` は、`subtree` と `resumed-subtree` のとき、呼び出し 1 回ごとに新しい `operation` を作り、全バッチの `updateMany` に付ける。v4 互換処理の `listed-pages` には付けない
- 再開で descendants をたどる処理は、すでに新パスにあるページを `updateMany` に載せない。載せるのは、バッチの DB 更新の前に読んだページ（旧パスと、そのときの `revision` を持つ）である

```typescript
type PageUpdateManyEventExtras =
  | {
      /** Every page on the page tree under oldPagePathPrefix was renamed (v5). */
      readonly scope: 'subtree';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
      /** The same object for every batch of one rename, a new one per rename. */
      readonly operation: object;
    }
  | {
      /** An interrupted v5 rename, resumed: only the descendants not moved yet. */
      readonly scope: 'resumed-subtree';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
      /** The same object for every batch of one resume, a new one per resume. */
      readonly operation: object;
    }
  | {
      /** Only the listed pages were renamed (v4 skips pages the user may not edit). */
      readonly scope: 'listed-pages';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
    };
```

#### PageService Event Contract

```typescript
interface PageRenameFinishedEvent {
  readonly fromPath: string;
  readonly toPath: string;
  /** Pages held while the rename was running. */
  readonly changedPageIds: ReadonlyArray<string>;
}
```

- `renameSubOperation` の最後で `PageOperation.findByIdAndDelete(pageOpId)` の戻り値を受け取り、null でなく `changedPageIds` が空でなければ、`pageEvent.emit('renameFinished', event)` を発行する。再開された改名も同じ `renameSubOperation` を通るので、同じく発行される（要件 4.22）
- 発行は記録を消した**後**に行う。消す前だと、受け手の書き込みが RenameGate で「走っている」と判定され、保留に戻る
- 改名はすでに終わっているので、受け手の例外で改名を失敗させない（エラーログだけ残す）

---

### VaultBootstrapper

| フィールド | 詳細 |
|-----------|------|
| Intent | 起動時の env-driven bootstrap、および admin UI からの kill switch (forceWipe) を主導する。pages cursor stream を回し seed instructions を vault_instructions に発行することで vault-manager が steady state と同一パスで処理できるようにする |
| 要件カバレッジ | 5 |

```typescript
type TriggerSource = 'env-true' | 'env-force' | 'admin-force-wipe';

interface VaultBootstrapper {
  /**
   * Kill switch from admin UI. Returns once state='running' is committed
   * (and reset-all is queued); the full pipeline continues asynchronously.
   * This is the only admin-triggered bootstrap entry point.
   */
  wipeAndRebootstrap(opts: {
    triggerSource: 'admin-force-wipe';
    onRunning?: () => void;
  }): Promise<void>;
  getStatus(): Promise<{
    state: 'pending' | 'running' | 'verifying' | 'done' | 'failed' | 'retrying' | 'escalated';
    processed: number;
    totalEstimated: number | null;
    cursor: string | null;
    startedAt: Date | null;
    completedAt: Date | null;
    lastError: string | null;
  }>;
}
```

> NOTE: 過去の MVP では `start({ triggerSource: 'admin-ui' })` および対応する管理 UI ボタン (Prepare GROWI Vault) を提供していたが、内部マッピング (`admin-ui` → `'force'` → FORCE_WIPE) により Wipe Vault と機能的に等価であった。admin が 2 つのボタンに別々の振る舞いを期待することによる UX 混乱を避けるため削除し、admin-triggered bootstrap は `wipeAndRebootstrap` のみに統一した。初回有効化は `VAULT_BOOTSTRAP_ON_START=true` env で行う。

**wipeAndRebootstrap() の挙動**

既存の `forceWipe` 経路（`VAULT_BOOTSTRAP_ON_START=force` で発火するのと同じパス）を共有する。

> kill switch 中はもちろん `bootstrapState !== 'done'` のため、利用者を特定できた clone / fetch リクエストはすべて 503 + Retry-After で応答される。これにより repository が空 / 不完全な状態でユーザに不整合なデータが見えることはない。

**Bootstrap SLA**

| ページ数 | 期待完走時間 |
|---|---|
| 10,000 pages | < 10 分 |
| 30,000 pages | < 30 分 |

---

### VaultManagerClient

| フィールド | 詳細 |
|-----------|------|
| Intent | vault-manager との HTTP 通信。compose-view RPC と git protocol body の透過 proxy を提供する |
| 要件カバレッジ | 6 |

```typescript
interface ComposeViewRequest {
  readonly userId: string;
  readonly namespaces: ReadonlyArray<Namespace>;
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
}
```

**実装ノート**
- 全 request に `Authorization: Bearer ${VAULT_MANAGER_INTERNAL_SECRET}` を付与
- `proxyGitRequest` のリクエストには `Authorization: Bearer <secret>` および `X-Vault-View-Ref: {viewRef}` ヘッダーを付与して vault-manager の GitProxyController に伝達する
- proxy は streaming（apps/app 上でフルバッファ化しない）
- vault-manager エラー時は 502 としてクライアントに返す
- timeout は長め（10 分）に設定可能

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
| Kill switch | "Wipe Vault" ボタン（`POST /_api/v3/vault/wipe` を発火）。確認モーダル (Yes / Cancel) を表示。発火すると全 namespace の repository が破棄され bootstrapState は未完了状態に戻る。これが admin UI からの唯一の bootstrap 発火経路 |
| Bootstrap status | `state` (pending/running/verifying/done/failed/retrying/escalated) + 進捗バー (`processed / totalEstimated`) + `startedAt` / `completedAt` / `lastError` |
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

```
{
  _id: ObjectId,
  op: 'upsert' | 'bulk-upsert' | 'remove' | 'rename-prefix' | 'reset-all',
  payload: {
    namespace: string,
    pageId: ObjectId | null,
    pagePath: string | null,
    revisionId: ObjectId | null,
    entries: Array<{
      pageId: ObjectId,
      pagePath: string,
      revisionId: ObjectId
    }> | null,                    // bulk-upsert: 1 chunk に同 namespace の N entries（上限 1000）
    oldPrefix: string | null,
    newPrefix: string | null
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
  lastProcessedAt: Date,
  watcherInstanceId: string,

  // apps/app owned（本 spec が write）
  bootstrapState: 'pending' | 'running' | 'done' | 'failed',
  bootstrapCursor: ObjectId | null,       // 最後に処理した page._id（resume 用）
  bootstrapStartedAt: Date | null,
  bootstrapCompletedAt: Date | null,
  bootstrapTotalEstimated: number | null,
  bootstrapProcessed: number,
  bootstrapLastError: string | null       // 失敗時のメッセージ。BootstrapStatus.lastError として API に surface
}
```

> VaultGatewayRouter は `bootstrapState` を read して gating 判定に使う。`bootstrap*` フィールドは apps/app の VaultBootstrapper が write し、`resumeToken` 等は vault-manager が write する。両者の write は disjoint なフィールド集合であるため write 競合は発生しない。

### pageoperations.changedPageIds（GROWI 本体のコレクションへの欄の追加）

- `changedPageIds: ObjectId[]` — 改名の最中に RenameGate が保留したページ（§PageOperation 参照）。既存の文書には無いが、読み取り側は空として扱う
- 索引は足さない。RenameGate の問い合わせは `actionType` / `actionStage` / `fromPath` / `toPath` / `unprocessableExpiryDate` で行い、文書は通常 0〜数件である

### Configuration（configs コレクションへの追加）

| key | type | 設定方法 | 用途 |
|-----|------|---------|------|
| `app:vaultEnabled` | boolean | **env var only** | 機能 ON/OFF（デプロイ時固定、ランタイム変更不可） |
| `app:vaultManagerEndpoint` | string | **env var only** | vault-manager の URL |
| `app:vaultManagerInternalSecret` | string | **env var only** | shared secret |

### @growi/core 共通 DTO 型

型定義は `packages/core/src/interfaces/vault/` を参照（`VaultInstructionDoc` / `ComposeViewRequest`・`ComposeViewResponse` / `StorageStatsResponse`）。

---

## エラーハンドリング

| エラー種別 | HTTP 応答 | 挙動 |
|-----------|---------|------|
| 認証失敗 | 401 + `WWW-Authenticate` | ページ情報を含まないメッセージ |
| 利用者を特定できない要求（PAT が無い。ログイン中のセッションがあっても同じ） | 401 + `WWW-Authenticate`、本文なし | ゲスト閲覧の設定によらず拒否し PAT を要求（要件 2.4、2.7）。namespace の計算も compose-view RPC も行わない。audit log に `VAULT_AUTH_FAILURE` を記録 |
| 機能無効（`VAULT_ENABLED=false`） | 404 + git エラー文字列 | `info/refs` / `git-upload-pack` に適用。環境変数による永続的な設定状態のため 503 ではなく 404。Retry-After なし |
| bootstrap 未完了 | 503 + `Retry-After` | bootstrapState が done 以外（一時的な状態） |
| push 試行 | 403 `read-only repository` | git クライアントに表示 |
| ACL 評価エラー | 500 | ログ記録後、接続を閉じる |
| compose-view RPC 失敗 | 502 | apps/app から client へ |
| upload-pack proxy 失敗 | 502 | 同上 |
| vault-manager 全体不到達 | 503 | apps/app は warning ログ |
| vault_instructions 書き込み失敗 | — | WARN ログ + リトライ（ページ編集 response とは切り離す） |
| RenameGate の判定の失敗（dispatcher） | — | WARN ログを残し、イベントのパスと権限で書く。保存は成功させる（要件 4.17） |
| `renamesInProgress` の失敗（dispatcher の権限の変更と削除） | — | WARN ログを残し、改名が無いものとして、権限の変更では外れた namespace からイベントのパスと DB のパスでだけ取り除く（research.md の Decision 16）。削除では削除直前のパスでだけ取り除く |
| 書き込みの時点の権限と版の読み直しの失敗（`onPageRenamed`・`onPagesRelocated`） | — | 1 回だけやり直す。それでも失敗したら WARN ログを残し、ページが DB に無いものとして扱う（新パスには書かない。`onPageRenamed` は旧パスの `remove` を出す。要件 4.28、research.md の Decision 22） |
| 改名の `rename-prefix` の書き込みの失敗（やり直しても失敗） | — | WARN ログを残す。入れ子でない改名では、失敗が分かった後に届く、その namespace のページを持つバッチで出し直す。入れ子の改名では出し直さない（research.md の Decision 9） |
| 改名の再開での記録の期限の延長の失敗 | — | WARN ログを残し、再開を続ける（research.md の Decision 13） |
| RenameGate の判定・引き取りの失敗（ずれ検出・手動の再同期） | — | その回を失敗として扱う（growi-vault-resilience / growi-vault-reconcile の既存のエラー処理に乗せる） |
| `renameFinished` の処理の失敗 | — | ページごとに WARN ログを残し、残りのページを続ける |

本番のチェーン（`crowi` を渡して組み立てた場合）では、利用者を特定できない要求には、機能無効の 404・bootstrap 未完了の 503 より先に 401 を返す（`loginRequired` がハンドラより前に動くため）。

---

## セキュリティ考慮事項

- **single security perimeter**: vault-manager は外部からアクセス不可（k8s NetworkPolicy）。認証・ACL 評価は全て apps/app で完結する
- **shared secret**: env var only、DB に保存しない。GROWI Cloud は k8s Secret で両 pod に注入
- **情報漏洩防止**: ACL フィルターは apps/app の VaultNamespaceMapper で確定し、vault-manager に渡る namespace 集合は既にフィルター済み（要件 3.8 / Req 3.5）
- **認証失敗レスポンス**: エラーメッセージにページリスト・存在情報を含めない（要件 2.3）
- **既存 audit log への統合**: 認証失敗（auth-failure）も記録しブルートフォース検出を可能にする
- **レート制限**: 既存 GROWI の rate limiting を `/vault.git/*` にも適用する
- **利用者を特定できない clone の拒否**: ゲスト閲覧の設定によらず、利用者を特定できない clone / fetch は 401 で拒否する。拒否は `loginRequired` の `fallback` とハンドラの `readIdentity` の確認の 2 か所で行い、型の上でも namespace 計算と compose-view RPC は `userId: string` しか受け取らない（要件 2.4 / 3.2 / 11）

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
| 1（git HTTP エンドポイント） | VaultGatewayRouter |
| 2（PAT 認証 / 利用者を特定できない要求の拒否 / reverse proxy 共存） | VaultPatAuth（credential adapter）、VaultAuthChallenge、認証・認可ミドルウェア構成、VaultGatewayRouter |
| 3（namespace 計算） | VaultNamespaceMapper |
| 4.1〜4.8、4.25、4.26、4.28（vault_instructions 書き込み、中断した改名の再開の移動、改名の処理が書く namespace） | VaultDispatcher（descendants の改名の購読の処理を含む）、VaultInstructionModel、RenameGate（4.2 の `renamesInProgress`）、PageService の改名の再開（4.8 の知らせ） |
| 4.9〜4.17、4.27（走っている改名の範囲にあるページの反映を保留する） | RenameGate、VaultDispatcher、PageOperationService.init（4.13）、PageService の改名の再開（4.27） |
| 4.29（書く namespace を、書き込みの時点の権限で決める） | RenameGate（`admit` が返す `grantState`）、VaultDispatcher |
| 4.18〜4.24（改名の終了時に、保留したページを反映する） | RenameFinishedHandler、PageService Event Contract、PageOperation（`changedPageIds`）、VaultDispatcher（4.20）、RenameGate（4.20 の `renamesInProgress`、4.21、4.23 の `takeOverStuckChanges`。ずれ検出側は growi-vault-resilience の DriftDetector） |
| 5（bootstrap） | VaultBootstrapper、VaultSyncStateModel |
| 6（vault-manager 通信） | VaultManagerClient |
| 7（設定管理） | VaultSettingsService |
| 8（admin UI） | VaultAdminSettings、vault-admin.ts |
| 9（共通 DTO） | @growi/core interfaces/vault/ |
| 10（エラーハンドリング / セキュリティ） | VaultGatewayRouter、VaultPatAuth、VaultAuthChallenge |
| 11（標準 middleware 構成との整合） | 認証・認可ミドルウェア構成、VaultPatAuth、VaultNamespaceMapper |
