# 要件定義書: growi-vault-gateway

## プロジェクト概要

### 誰が問題を抱えているか
`apps/app` に git smart HTTP gateway・PAT 認証ミドルウェア・vault_instructions 書き込み機構・vault-manager RPC クライアント・管理 UI のいずれも未実装であるため、GROWI Vault 機能を外部に提供できない状態にある GROWI 管理者・エンドユーザー。

### 現状
- `apps/app` には `/vault.git/...` エンドポイントが存在しない
- PAT 認証の vault スコープ対応が存在しない
- ページ変更を vault-manager に伝える outbox 機構が存在しない
- 初回有効化時の bootstrap 主導ロジックが存在しない
- 管理者が vault 機能を ON/OFF する UI が存在しない

### 何が変わるべきか
`apps/app/src/features/growi-vault/` 配下に feature-based 構成で以下の責務を実装する:
- git smart HTTP の唯一の対外エンドポイント（認証・clone の受け付けの判定・proxy・audit を担当）
- PAT 認証ミドルウェア（PAT から利用者を特定する）
- 読む人の情報の組み立て（特定した利用者と、その利用者が属するグループの ID）
- 初回有効化 / 災害復旧 bootstrap の入口（VaultBootstrapper）
- vault-manager RPC クライアント（compose-view RPC + git body proxy）
- 設定サービス（VaultSettingsService）
- 管理者 UI（VaultAdminSettings）

---

## 境界コンテキスト

**スコープ内（本 spec が実装する）**:
- `VaultGatewayRouter` — `GET/POST /vault.git/...` エンドポイント
- `VaultPatAuth` ミドルウェア — HTTP Basic → PAT → ユーザー解決
- `ReaderIdentity` — 利用者の所属グループの ID を引き、読む人の情報（`VaultReader` = `{ userId, groupIds }`）を組み立てる
- `VaultBootstrapper` — bootstrap の入口（起動時の環境変数、admin UI の Wipe Vault）と状態の取得をまとめる facade
- `VaultManagerClient` — vault-manager への HTTP RPC + git body proxy
- `VaultSettingsService` — vaultEnabled / endpoint / secret の設定解決
- `VaultAdminSettings` UI — 機能の状態 + bootstrap 進捗 + Wipe Vault + audit log フィルターリンク
- `vault_instructions` Mongoose model（書き込みオーナー: apps/app。指示の種類と payload の形はスコープ外）
- `vault_sync_state` の bootstrap* フィールド（書き込みオーナー: apps/app）
- 既存 audit log への vault イベント記録
- `app:vaultEnabled` / `app:vaultManagerEndpoint` / `app:vaultManagerInternalSecret` の config 定義
- `packages/core/src/interfaces/vault/` の置き場所と export（各型の形の持ち主はスコープ外を参照）
- 権限を書き換える保存の条件（GROWI 本体。要件 4.30）

**スコープ外（本 spec が扱わない）**:
- bare repo 操作・git object I/O・git upload-pack の spawn → `growi-vault-manager`
- namespace tree の更新・per-user view ref 合成 → `growi-vault-manager`
- vault_instructions の change stream 消化 → `growi-vault-manager`
- 配置先の規則（ページの権限から namespace を決める規則を含む）と、読む人が読める namespace を決める規則 → `growi-vault-page-placement`（要件 1、10.1）
- ページの変更の知らせ、指示の書き込み、配置の反映 → `growi-vault-page-placement`（要件 2、3、5）
- 指示の種類と payload の形、compose-view の受け渡しの形（`ComposeViewRequest`）、配置先の一覧の形式のバージョン → `growi-vault-page-placement`
- 作り直しが要る状態・vault-manager とのバージョンの不一致で clone を断ること、それを管理画面に出すこと → `growi-vault-page-placement`（要件 7.2、9）
- bootstrap が作り直しを `rebuild` の指示で行い、突合の記録を待つこと → `growi-vault-page-placement`（要件 7）。bootstrap の状態機械の状態と遷移、再試行、heartbeat → `growi-vault-resilience`
- shared secret の発行・rotation 機構（env var 注入のみ）
- PAT 発行・管理 UI（既存 AccessToken 機能に委譲）

**隣接する期待**:
- 既存 `accesstokens` / `usergrouprelations` / `externalusergrouprelations` モデルはスキーマ変更なしに read-only で利用
- vault-manager は、読む人の情報から読める namespace を決め、ビューを合成する（growi-vault-page-placement の要件 10.1、growi-vault-manager）
- vault-manager との通信は本 spec の実装後も vault-manager が未起動の場合は 502/503 で graceful に失敗する

---

## 要件

### 要件 1: git smart HTTP エンドポイント

**目的:** GROWI ユーザーとして、既存の PAT を使って `git clone /vault.git` を実行できるようにしたい。

#### 受入条件

1. When `GET /vault.git/info/refs?service=git-upload-pack` リクエストを受信した場合, the GROWI Vault Gateway shall HTTP Basic Auth を要求し、PAT 認証を行い、vault-manager へ compose-view RPC を発行してから git body proxy で応答を返す
2. When `POST /vault.git/git-upload-pack` リクエストを受信した場合, the GROWI Vault Gateway shall 認証済みリクエストの HTTP body を vault-manager へ透過的にプロキシし、レスポンス body をクライアントへストリーム転送する
3. When `/vault.git/git-receive-pack` に対するリクエスト（push 試行）を受信した場合, the GROWI Vault Gateway shall HTTP 403 `read-only repository` を返し書き込みを拒否する
4. When 環境変数 `VAULT_ENABLED` が `false`（またはデフォルト）の場合, the GROWI Vault Gateway shall `/vault.git/info/refs` および `/vault.git/git-upload-pack` に対して HTTP 404 を返す（環境変数による永続的な設定状態であり Retry-After は付与しない。git-receive-pack は機能フラグに関わらず常に 403 read-only を返す）
5. When bootstrapState が `done` でない場合, the GROWI Vault Gateway shall 利用者を特定できたすべての clone / fetch リクエストに `503 Service Unavailable` を返す。bootstrapState が `running` または `verifying`（作り直しの途中）のときは `Retry-After` ヘッダーを付ける。`pending` と `failed` のときは管理者の操作が要ることを、`retrying` と `escalated` のときは後でやり直すよう本文で伝え、どちらも `Retry-After` を付けない。作り直しの途中と、作り直しが要る状態（Vault の形式のバージョンが合わない）で clone を断る約束は growi-vault-page-placement の要件 7.2・9.1 が持ち、vault-manager とのバージョンの不一致で断る約束は同じく要件 9.4 が持つ
6. The GROWI Vault Gateway shall 各 clone / fetch 操作の成功・失敗を既存 audit log（タイムスタンプ・ユーザー・操作種別）に記録する
7. The GROWI Vault Gateway shall `git-upload-pack` に関係しない URL パス（例: `/vault.git/HEAD` 等）に対して HTTP 404 を返す

### 要件 2: PAT 認証ミドルウェア

**目的:** GROWI ユーザーとして、git クライアントから `username:PAT` 形式で認証できるようにしたい。

#### 受入条件

1. When git クライアントが `Authorization: Basic base64(anyuser:PAT)` ヘッダーを送信した場合, the GROWI Vault Gateway shall 既存の access-token-parser を使用して PAT を検証し、対応するユーザーの userId と scopes を解決する
2. When 提示された PAT が存在しない、無効、または revoke されている場合, the GROWI Vault Gateway shall `WWW-Authenticate: Basic realm="GROWI Vault"` ヘッダーを含む HTTP 401 を返す
3. When 認証失敗応答を返す場合, the GROWI Vault Gateway shall エラーメッセージにページリストや存在情報を含めない
4. When 利用者を特定できない clone / fetch リクエストを受信した場合, the GROWI Vault Gateway shall ゲスト閲覧の設定（`security:wikiMode` / `security:restrictGuestMode`）によらず、`WWW-Authenticate: Basic realm="GROWI Vault"` を含む本文なしの HTTP 401 を返して PAT を要求し、所属グループの解決も compose-view RPC も行わない
4a. When ゲスト閲覧が許可されていない設定のもとで利用者を特定できない clone / fetch リクエストを受信した場合, the GROWI Vault Gateway shall 要件 2.4 のとおり応答する
5. The GROWI Vault Gateway shall 現在、PAT のスコープで読める namespace を絞らない。PAT から利用者を解決するときは、スコープ `read:features:page` を持つ PAT だけを受け付ける。スコープで読める範囲を絞るかどうかは未決で、growi-vault-page-placement の research.md の Open Questions にある。絞ることにした場合は、apps/app がその情報を読む人の情報（`VaultReader`）に入れ、growi-vault-page-placement の読む人の namespace の規則がそれを当てはめる
6. While GROWI が Basic 認証を行う reverse proxy の背後に配置される場合, the GROWI Vault Gateway shall git クライアントが「proxy の Basic 認証資格情報」と「vault の PAT」を同時に提示でき、両者が単一の `Authorization` ヘッダー上で衝突しない認証手段を提供する。具体的には PAT を `X-GROWI-ACCESS-TOKEN` リクエストヘッダーで受理する。proxy が無い通常ケースでは git ネイティブの `Authorization: Basic base64(x:PAT)` も従来どおり受理する
7. When PAT を含まない clone / fetch リクエストが GROWI のログイン中のセッション（セッション cookie）を伴う場合, the GROWI Vault Gateway shall そのセッションの利用者を使わず、利用者を特定できないリクエストとして要件 2.4 のとおり応答する

### 要件 3: 読む人の情報（ReaderIdentity）

**目的:** GROWI 管理者・ユーザーとして、既存の GROWI ACL が git 経由アクセスでも一貫して適用されることを保証したい。

#### 受入条件

1. この番号の約束（読む人が読める namespace の集まりを決める規則）は、growi-vault-page-placement の要件 10.1 と、その design.md の ReaderNamespaces が持つ。
2. The GROWI Vault Gateway shall 読む人の情報を、要件 2 の認証で特定された利用者に対してだけ作る。利用者を特定できないリクエストは、要件 2.4 により、所属グループの解決と compose-view RPC の前に 401 で拒否する
3. この番号の約束は、growi-vault-page-placement の要件 1.2 と、その design.md の PlacementRule が持つ。
4. この番号の約束は、growi-vault-page-placement の要件 1.2 と、その design.md の PlacementRule が持つ。
5. この番号の約束は、growi-vault-page-placement の要件 1.2 と、その design.md の PlacementRule が持つ。
6. この番号の約束は、growi-vault-page-placement の要件 1.3 が持つ。
7. この番号の約束は、growi-vault-page-placement の要件 2.2・2.6 が持つ。
8. The GROWI Vault Gateway shall 読む人の情報に、特定された利用者の ID と、その利用者が属するグループの ID だけを入れる。また、どの応答の経路にも、利用者が閲覧権限を持たないページの存在が分かる情報を含めない（どのページが読めるかは、growi-vault-page-placement の読む人の namespace の規則が、この情報から決める）
9. When 読む人の情報を作る場合, the GROWI Vault Gateway shall 利用者が属するグループの ID を、GROWI の内部グループ（`UserGroupRelation`）と外部グループ（`ExternalUserGroupRelation`）の両方から引き、重複を除いて `{ userId, groupIds }` にする

### 要件 4: ページの変更の Vault への反映と、権限を書き換える保存の条件

**目的:** GROWI ページ変更が vault-manager に確実に伝達されるようにしたい。また、ページの権限の変更が重なっても、保存が置き換えた権限を正しく知らせたい。

#### 受入条件

受入条件 4.1〜4.29 の約束は、growi-vault-page-placement の要件 2・3（知らせの書き込みの失敗は要件 5.4）が持つ。

30. The GROWI Vault Gateway shall ページの権限（`grant`・`grantedGroups`・`grantedUsers`）を書き換える保存を、保存の要求が読んだ権限が DB に残っているときだけ書き、残っていなければ何も書かずに `PageGrantConflictError` で断る。そのため、`update` イベントの第 3 引数で知らせる変更前の権限は、その保存が実際に置き換えた権限である

### 要件 5: bootstrap 主導（VaultBootstrapper）

**目的:** GROWI 管理者として、初回有効化や災害復旧時に全ページを vault-manager に投入する bootstrap を環境変数で開始でき、運用中の手動 re-bootstrap は admin UI の Wipe Vault (kill switch) を通じて実行できるようにしたい。

#### 受入条件

1. When 環境変数 `VAULT_BOOTSTRAP_ON_START=true` が設定されている場合, the GROWI Vault Gateway shall apps/app 起動時に自動的に bootstrap を開始する
2. When bootstrap が完了した場合, the GROWI Vault Gateway shall bootstrapState を `done` に遷移させる
3. When bootstrap 中に failure が発生した場合, the GROWI Vault Gateway shall bootstrapState を `failed` に遷移させ、lastError を記録する
4. この番号の約束（失敗の後の再実行で、途中から続ける）は、growi-vault-page-placement の要件 7.4 が持つ。
5. この番号の約束（全ページを Vault に入れる）は、growi-vault-page-placement の要件 7.1 が持つ。
6. The GROWI Vault Gateway shall VaultBootstrapper.getStatus() が `state / processed / totalEstimated / startedAt / completedAt / lastError` を返す。`processed` は、bootstrap が待っている作り直しで vault-manager がこれまでに配置したページの数である
7. The GROWI Vault Gateway shall bootstrap の二重起動を防止するため、bootstrapState が `running` の間は新たな bootstrap を開始しない
8. When admin UI の "Wipe Vault" ボタンが押された場合, the GROWI Vault Gateway shall triggerSource `admin-force-wipe` で bootstrap を開始し、bootstrapState を `running` に遷移させる。Vault の中身を捨てて全ページを配置し直す約束は、growi-vault-page-placement の要件 7.1 が持つ
9. When admin UI から Wipe Vault が発火された場合, the GROWI Vault Gateway shall 操作を audit log に `vault.wipe` として記録する（タイムスタンプ・実行ユーザを含む）
10. The GROWI Vault Gateway shall 「Prepare GROWI Vault」「Bootstrap」等の独立した非破壊的 bootstrap 発火 API・ボタンを提供しない

### 要件 6: vault-manager との通信（VaultManagerClient）

**目的:** GROWI Vault Gateway として、vault-manager の compose-view RPC と git body proxy を経由して git smart HTTP を提供したい。

#### 受入条件

1. When compose-view を呼び出す場合, the GROWI Vault Gateway shall `POST /internal/compose-view` を vault-manager の endpoint に送信し、読む人の情報（`{ reader: { userId, groupIds } }`）をリクエスト body に含め、期待する形式のバージョンをヘッダー `VAULT_CLIENT_FORMAT_HEADER` で送り、`{ viewRef, commitOid }` を受け取る。この受け渡しの形は growi-vault-page-placement が持つ
2. When git body proxy を実行する場合, the GROWI Vault Gateway shall リクエスト body を vault-manager にストリーム転送し、vault-manager のレスポンス body をクライアントにストリーム転送する（apps/app 上でフルバッファ化しない）
3. When vault-manager へのすべてのリクエストを送信する場合, the GROWI Vault Gateway shall `Authorization: Bearer ${VAULT_MANAGER_INTERNAL_SECRET}` ヘッダーを付与する
4. When vault-manager が HTTP エラーを返した場合, the GROWI Vault Gateway shall git クライアントに HTTP 502 を返す。ただし compose-view RPC が 409 または 400 を返した場合は vault-manager のバージョンが合わないことを伝える 503 を、503 を返した場合は Vault の作り直しが要ることを伝える 503 を返す
5. When vault-manager に接続できない場合, the GROWI Vault Gateway shall git クライアントに HTTP 503 を返し warning ログを記録する
6. When admin UI のストレージ観測セクションがデータを必要とする場合, the GROWI Vault Gateway shall `GET /internal/storage-stats` を vault-manager に呼び出し、`StorageStatsResponse`（`namespaceCount` / `totalCommitCount` / `looseObjectCount` / `repoSizeBytes` / `lastSquashAt` / `lastGcAt`）を取得する。`vault_namespace_state` を直接 read することはしない（owner 越境禁止）

### 要件 7: 設定管理（VaultSettingsService）

**目的:** GROWI 運用者として、vault 機能の有効化と vault-manager 接続先を環境変数で設定できるようにしたい。これらの値はデプロイ時に固定され、ランタイムで変更されない。

#### 受入条件

1. When VaultSettingsService.getSettings() を呼び出す場合, the GROWI Vault Gateway shall `app:vaultEnabled`、`app:vaultManagerEndpoint`、`app:vaultManagerInternalSecret` を全て環境変数のみから解決する（DB フォールバック無し）
2. Where `app:vaultEnabled`・`app:vaultManagerEndpoint`・`app:vaultManagerInternalSecret` は, the GROWI Vault Gateway shall 環境変数からのみ読み込み、DB には保存しない
3. The GROWI Vault Gateway shall `app:vaultEnabled` のデフォルト値を `false` とする
4. The GROWI Vault Gateway shall `app:vaultEnabled` の値変更を反映するには apps/app の再起動が必要であることを前提とし、ランタイム書き換えの API・UI を提供しない

### 要件 8: 管理者 UI（VaultAdminSettings）

**目的:** GROWI 管理者として、Vault 機能の状態を確認し、緊急停止 (Wipe)・audit log を確認できる UI を使いたい。機能の ON/OFF はデプロイ時の環境変数で決定するため UI からは操作せず、admin から bootstrap を発火する経路は Wipe Vault のみとする。

#### 受入条件

1. The GROWI Vault Gateway shall admin UI に現在の `VAULT_ENABLED` 設定値（read-only 表示）と bootstrap state を表示する
2. The GROWI Vault Gateway shall admin UI に bootstrap の `state` / `processed` / `totalEstimated` / `startedAt` / `completedAt` / `lastError` を表示する進捗セクションを提供する
3. When "Wipe Vault" ボタンが押された場合, the GROWI Vault Gateway shall 確認モーダル（テキスト入力不要、Yes/Cancel のみ）を表示し、確認後に `POST /_api/v3/vault/wipe` を呼び出して forceWipe フローを発火する
4. The GROWI Vault Gateway shall admin UI に既存 audit log UI への "vault.*" フィルター付きリンクを提供する
5. The GROWI Vault Gateway shall admin UI に `GET /internal/storage-stats` 経由で取得した namespace 数・合計 commit 数・loose object 数・repo size・最終 squash/gc 時刻を表示するストレージ観測セクションを提供する（vault_namespace_state を直接 read しない）
6. The GROWI Vault Gateway shall admin UI から `vaultEnabled` を変更する操作（トグル等）を提供しない
7. The GROWI Vault Gateway shall admin UI に「Prepare GROWI Vault」「Bootstrap」等の独立した bootstrap 発火ボタンを提供しない

### 要件 9: 共通 DTO 型（@growi/core）

**目的:** vault-manager との契約共有のため、vault_instructions スキーマと compose-view RPC の DTO 型を @growi/core に配置したい。

#### 受入条件

1. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/vault-instruction.ts` に指示の型と定数（`VAULT_INSTRUCTION_OPS`・`VaultInstructionOp`・`VaultReconcileScope`・`VaultInstruction`・`VAULT_PLACEMENT_BATCH_SIZE`・`Namespace`）を置く。指示の種類と payload の形は growi-vault-page-placement が持つ
2. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/vault-compose-view.ts` に `VaultReader`・`ComposeViewRequest`・`ComposeViewResponse` 型を置く。compose-view の受け渡しの形は growi-vault-page-placement が持つ
3. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/vault-storage-stats.ts` に `StorageStatsResponse` 型を定義する
4. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/index.ts` をバレルとして作成し、上記の全型をエクスポートする
5. The GROWI Vault Gateway shall `packages/core/package.json` の exports フィールドに `./dist/interfaces/vault` を追加する

### 要件 10: エラーハンドリングとセキュリティ

**目的:** GROWI Vault Gateway として、認証失敗・機能無効・proxy 失敗などのエラーを適切に処理し、情報漏洩を防止したい。

#### 受入条件

1. When 認証失敗が発生した場合, the GROWI Vault Gateway shall ページリスト・存在情報を含まないエラーメッセージで 401 を返す
2. When 読む人の所属グループの解決中にエラーが発生した場合, the GROWI Vault Gateway shall 500 を返し、エラーをログに記録する
3. The GROWI Vault Gateway shall `/vault.git/*` エンドポイントに既存 GROWI のレート制限を適用する
4. The GROWI Vault Gateway shall 認証失敗（auth-failure）イベントを audit log に記録し、ブルートフォース検出を可能にする
5. When compose-view RPC または upload-pack proxy が失敗した場合, the GROWI Vault Gateway shall vault-manager から受け取ったエラーの内容も GROWI 内部の情報も応答に含めず、要件 6.4・6.5 の状態コードと決まった文言だけをクライアントに返す

### 要件 11: apps/app 標準 middleware 構成との整合（単一情報源・並行実装の排除）

**目的:** GROWI 管理者として、ユーザーの解決・ユーザー必須化・将来の認可仕様変更が、別経路である vault gateway でも追加のコード変更なしに一貫適用されることを保証したい。gateway が認証・認可を独自に再実装して GROWI 本体と乖離することを防ぐ。

#### 受入条件

1. The GROWI Vault Gateway shall 認可（ユーザー解決・ユーザー必須化）を gateway 独自ロジックで再実装せず、apps/app 標準の middleware 構成（`accessTokenParser` 相当のトークン解決 + `loginRequiredFactory(crowi, isGuestAllowed=false)`）と同一セマンティクスを共有する。ゲストは通さず、ゲスト閲覧の設定は参照しない
2. The GROWI Vault Gateway shall git smart HTTP 固有の差異のみを明示的な adapter として局所化する。具体的には (a) `Authorization: Basic base64(x:PAT)` から PAT を取り出し標準トークン解決へ橋渡しする credential adapter、(b) 認証失敗時に `/login` へのリダイレクトではなく git 互換の `401 + WWW-Authenticate: Basic` を返す `loginRequired` の `fallback`、の 2 点に限定する
3. The GROWI Vault Gateway shall `loginRequired` によるユーザーの判定（アクティブなユーザーだけを通す等）が、gateway 側のコード変更なしに clone / fetch の認可結果へ反映されることを保証する。ゲスト閲覧の設定（`security:restrictGuestMode` / `security:wikiMode`）は clone / fetch の可否に影響しない
4. Where 標準チェーンの一部を git のために意図的に外す場合（例: ブラウザ専用の CSRF / `certifyOrigin`、read-only ユーザーの clone 可否）, the GROWI Vault Gateway shall その逸脱を設計上の明示的決定として文書化し、暗黙の差分として残さない
5. The GROWI Vault Gateway shall 再検証トリガーとして `loginRequired` / `accessTokenParser` のインターフェース変更を扱う
