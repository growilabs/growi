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
- git smart HTTP の唯一の対外エンドポイント（認証・ACL・proxy・audit を担当）
- PAT 認証ミドルウェア（access-token-parser を vault スコープで利用）
- ACL ベースの namespace 集合計算（VaultNamespaceMapper）
- ページ変更イベントの dispatcher（vault_instructions への durable 書き込み）
- 初回有効化 / 災害復旧 bootstrap 主導（VaultBootstrapper）
- vault-manager RPC クライアント（compose-view RPC + git body proxy）
- 設定サービス（VaultSettingsService）
- 管理者 UI（VaultAdminSettings）

---

## 境界コンテキスト

**スコープ内（本 spec が実装する）**:
- `VaultGatewayRouter` — `GET/POST /vault.git/...` エンドポイント
- `VaultPatAuth` ミドルウェア — HTTP Basic → PAT → ユーザー解決
- `VaultNamespaceMapper` — GROWI ACL → namespace 集合 / ページ → namespace 判定
- `VaultDispatcher` — PageService event 購読 + vault_instructions 書き込み（coalesce 含む）
- `RenameGate` — 書く前の共通の入口。走っている改名の範囲にあるページの反映を保留し、改名の記録（`pageoperations`）に残す。dispatcher・ずれ検出・手動の再同期が通る
- 改名の終了時に保留したページを書く処理（`renameFinished` の購読）と、そのための GROWI 本体の変更（`pageoperations.changedPageIds`、起動時の期限の揃え、`renameFinished` の発行）
- `VaultBootstrapper` — reset-all 発行 + pages cursor stream + seed instructions 発行
- `VaultManagerClient` — vault-manager への HTTP RPC + git body proxy
- `VaultSettingsService` — vaultEnabled / endpoint / secret の設定解決
- `VaultAdminSettings` UI — 機能 ON/OFF + bootstrap 進捗 + audit log フィルターリンク
- `vault_instructions` Mongoose model（書き込みオーナー: apps/app）
- `vault_sync_state` の bootstrap* フィールド（書き込みオーナー: apps/app）
- 既存 audit log への vault イベント記録
- `app:vaultEnabled` / `app:vaultManagerEndpoint` / `app:vaultManagerInternalSecret` の config 定義
- `packages/core/src/interfaces/vault/` の共通 DTO 型定義

**スコープ外（本 spec が扱わない）**:
- bare repo 操作・git object I/O・git upload-pack の spawn → `growi-vault-manager`
- namespace tree の更新・per-user view ref 合成 → `growi-vault-manager`
- vault_instructions の change stream 消化 → `growi-vault-manager`
- shared secret の発行・rotation 機構（env var 注入のみ）
- PAT 発行・管理 UI（既存 AccessToken 機能に委譲）
- GROWI ACL 評価ロジック本体（page-grant.ts に委譲）

**隣接する期待**:
- 既存 `pages` / `revisions` / `accesstokens` / `usergrouprelations` モデルはスキーマ変更なしに read-only で利用
- GROWI 本体は、改名が走っているあいだ `pageoperations` に rename の記録を持ち、`renameSubOperation` が配下のページを移しているあいだ（記録の `actionStage` が `Sub` のあいだ）はその記録の期限を延長し続け、改名が終わると記録を消す。起動時には、配下のページを移している途中で止まっていた改名（`actionStage: Sub` の記録）を同じ記録のまま再開する。本 spec は、この記録に「改名の最中に変更されたページ」の欄を足し、起動時に期限をそろえ、改名の再開の始めに期限を延ばし、改名の終了をページのイベントで知らせる（要件 4.9〜4.24、4.27）
- vault-manager は、instruction を `vault_instructions` に挿入された順に処理する
- vault-manager の `rename-prefix` は、移動元のディレクトリが無ければ何もせず、移動先のディレクトリがあれば中身を合わせる。旧パスと新パスが入れ子でない改名では、同じ指示を 2 回当てても結果は変わらない（growi-vault-manager の要件 2.4、2.7）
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
5. When bootstrapState が `done` 以外（`pending` または `running`）の場合, the GROWI Vault Gateway shall すべての clone / fetch リクエストに対して `503 Service Unavailable` と `Retry-After` ヘッダーを返す
6. The GROWI Vault Gateway shall 各 clone / fetch 操作の成功・失敗を既存 audit log（タイムスタンプ・ユーザー・操作種別）に記録する
7. The GROWI Vault Gateway shall `git-upload-pack` に関係しない URL パス（例: `/vault.git/HEAD` 等）に対して HTTP 404 を返す

### 要件 2: PAT 認証ミドルウェア

**目的:** GROWI ユーザーとして、git クライアントから `username:PAT` 形式で認証できるようにしたい。

#### 受入条件

1. When git クライアントが `Authorization: Basic base64(anyuser:PAT)` ヘッダーを送信した場合, the GROWI Vault Gateway shall 既存の access-token-parser を使用して PAT を検証し、対応するユーザーの userId と scopes を解決する
2. When 提示された PAT が存在しない、無効、または revoke されている場合, the GROWI Vault Gateway shall `WWW-Authenticate: Basic realm="GROWI Vault"` ヘッダーを含む HTTP 401 を返す
3. When 認証失敗応答を返す場合, the GROWI Vault Gateway shall エラーメッセージにページリストや存在情報を含めない
4. When 利用者を特定できない clone / fetch リクエストを受信した場合, the GROWI Vault Gateway shall ゲスト閲覧の設定（`security:wikiMode` / `security:restrictGuestMode`）によらず、`WWW-Authenticate: Basic realm="GROWI Vault"` を含む本文なしの HTTP 401 を返して PAT を要求し、namespace の計算も compose-view RPC も行わない
4a. When ゲスト閲覧が許可されていない設定のもとで利用者を特定できない clone / fetch リクエストを受信した場合, the GROWI Vault Gateway shall 要件 2.4 のとおり応答する
5. Where PAT がスコープ制限を持つ場合, the GROWI Vault Gateway shall そのスコープを namespace 計算に反映させる
6. While GROWI が Basic 認証を行う reverse proxy の背後に配置される場合, the GROWI Vault Gateway shall git クライアントが「proxy の Basic 認証資格情報」と「vault の PAT」を同時に提示でき、両者が単一の `Authorization` ヘッダー上で衝突しない認証手段を提供する。具体的には PAT を `X-GROWI-ACCESS-TOKEN` リクエストヘッダーで受理する。proxy が無い通常ケースでは git ネイティブの `Authorization: Basic base64(x:PAT)` も従来どおり受理する
7. When PAT を含まない clone / fetch リクエストが GROWI のログイン中のセッション（セッション cookie）を伴う場合, the GROWI Vault Gateway shall そのセッションの利用者を使わず、利用者を特定できないリクエストとして要件 2.4 のとおり応答する

### 要件 3: ACL ベース namespace 計算（VaultNamespaceMapper）

**目的:** GROWI 管理者・ユーザーとして、既存の GROWI ACL が git 経由アクセスでも一貫して適用されることを保証したい。

#### 受入条件

1. When 認証済みユーザーの accessible namespace 集合を計算する場合, the GROWI Vault Gateway shall `['public', 'restricted-link', 'group-<gid>', ..., 'user-<uid>-only-me']` 形式で namespace 一覧を返す
2. The GROWI Vault Gateway shall accessible namespace 集合の計算を、要件 2 の認証で特定された利用者に対してだけ行う。利用者を特定できないリクエストは、要件 2.4 により namespace 計算の前に 401 で拒否する
3. When GRANT_PUBLIC のページの namespace を計算する場合, the GROWI Vault Gateway shall `'public'` namespace を返す
4. When GRANT_USER_GROUP のページの namespace を計算する場合, the GROWI Vault Gateway shall `'group-<gid>'` 形式で grantedGroups に対応する namespace を返す（複数グループが設定されている場合は複数の namespace を返す）
5. When GRANT_OWNER のページの namespace を計算する場合, the GROWI Vault Gateway shall ページの `grantedUsers` に含まれるユーザーごとに `'user-<granted-user-id>-only-me'` namespace を返し、ページの作成者（creator）を判定に使わない。`grantedUsers` が空の場合は namespace を返さない
6. When status が `published` でないページ、または `/trash` 配下のページの namespace を計算する場合, the GROWI Vault Gateway shall namespace を発行しない（除外する）
7. When ページの ACL が変更された場合, the GROWI Vault Gateway shall `previous` namespace と `current` namespace の両方を返し、dispatcher が remove + upsert の 2 件の instruction を発行できるようにする
8. The GROWI Vault Gateway shall ユーザーが閲覧権限を持たないページの存在がいかなる応答経路からも推測不可能であることを保証する（namespace 計算時点で未認可ページを namespace に含めない）

### 要件 4: vault_instructions への durable 書き込み（VaultDispatcher）

**目的:** GROWI ページ変更が vault-manager に確実に伝達されるように、durable な outbox として vault_instructions コレクションへ指示を書き込みたい。

#### 受入条件

1. When ページが作成または更新された場合、またはゴミ箱から元に戻す操作の対象のページが戻された場合, the GROWI Vault Gateway shall 対応する namespace に `op: 'upsert'` instruction を vault_instructions に挿入する（pageId・pagePath・revisionId・issuedAt を含む。戻されたページは戻した後のパスで書く）
2. When ページが削除された場合, the GROWI Vault Gateway shall 対応する namespace に `op: 'remove'` instruction を vault_instructions に挿入する（pagePath は削除直前の値）。取り除く namespace は、削除が読んだページの権限で求めたものと、処理の時点で DB にあるページの権限で求めたもの（ゴミ箱への移動ではページが DB に残っている）の両方とする（削除の要求がページを読んだ後に権限が変わっても、変わった先の namespace にファイルを残さない）。ゴミ箱への移動だけでなく、ゴミ箱を経由しない完全削除、ゴミ箱からの完全削除、システムが行う完全削除（ユーザーの削除に伴うホームページの削除、期限切れの WIP ページの削除）も同じく扱う。削除したページのパスが改名の範囲（要件 4.10）に入っている場合は、改名が走っていても止まったとみなされていても（要件 4.12）、改名の前後に読み替えた両方のパスから取り除く（Vault のフォルダはすでに新パスへ移っていることがあるため）
3. When 単一ページの ACL が変更された場合, the GROWI Vault Gateway shall 旧 namespace に `op: 'remove'` + 新 namespace に `op: 'upsert'` の 2 件を vault_instructions に挿入する
4. When 親ページが rename された場合, the GROWI Vault Gateway shall descendants を次のとおり移動する: v5 ページツリーでは、影響を受ける各 namespace に `op: 'rename-prefix'` instruction を 1 回の rename 操作につき 1 件だけ挿入する（descendants 数・バッチ数に依らず namespace 数 M 件で収束する）。v4 互換処理（操作ユーザーが編集できる descendants だけを rename する）では、rename された各ページについて旧パスの `op: 'remove'` と新パスの `op: 'upsert'` を挿入する
5. When 親ページの grant が一括変更された場合, the GROWI Vault Gateway shall 影響を受けた各 page に対して per-page `acl-change` instruction を発行する（remove from previous namespaces + upsert to current namespaces）
6. When 同一 namespace 向けの `upsert` イベントが coalesce window（既定 1 秒）内に 100 件以上発生した場合, the GROWI Vault Gateway shall それらを 1 件の `op: 'bulk-upsert'` instruction にまとめる（chunk size 上限 1000 entries）
7. When vault_instructions への書き込みが一時的に失敗した場合, the GROWI Vault Gateway shall WARN ログを記録してリトライする（ページ編集レスポンスとは切り離して処理する）
8. When 中断した v5 の親ページの改名が再開された場合, the GROWI Vault Gateway shall 再開で改名された descendants を次のとおり移動する: 新パスが旧パスの配下になく、旧パスも新パスの配下にない改名では、再開で改名された descendants が属する各 namespace に `op: 'rename-prefix'` instruction を 1 回の再開につき 1 件だけ挿入し（再開で改名される descendants の数とバッチの数によらず、namespace の数の件数で収束する）、再開で改名された各 descendant（空ページと、版を持たないページを除く）の新パスのファイルを、そのときの最新の版で書き直す（改名が止まったとみなされてから再開されるまでのあいだに旧パスへ新しい内容が書かれていても、新パスに古い内容を残さない）。新パスが旧パスの配下にある、または旧パスが新パスの配下にある改名（入れ子の改名）では、`op: 'rename-prefix'` instruction を挿入せず、再開で改名された各 descendant（空ページを除く）について旧パスの `op: 'remove'` と新パスの `op: 'upsert'` を挿入し、中断の前に改名済みだった descendants には instruction を挿入しない
9. While Vault が有効で、ページのパスが走っている改名の範囲に入っている間, when そのページが更新された、または権限が変わった場合, the GROWI Vault Gateway shall そのページの Vault への反映を保留する（GROWI での保存は止めない）
10. The GROWI Vault Gateway shall 改名の旧パスまたは新パスの配下にあるパスを「改名の範囲」とみなし、ページがすでに新パスへ移ったかどうかで扱いを変えない。自分の配下への改名（新パスが旧パスの配下にある改名）にも同じ規則を当てはめる
11. The GROWI Vault Gateway shall 配下のページを移している改名（`actionStage: Sub` の記録を持つ改名）のうち、止まったとみなされていないものを「走っている改名」とみなす
12. If 改名の処理中に延長される期限が、決められた猶予を超えて過ぎている場合, the GROWI Vault Gateway shall その改名を止まったものとみなし、範囲内のページの反映を保留せずにすぐ行う
13. When GROWI が起動した場合, the GROWI Vault Gateway shall 再開を待つ改名を、利用者の要求を受け付ける前から走っているものとみなす（起動から再開までのあいだも、範囲内のページの反映を保留する）
14. When ページのパスがどの走っている改名の範囲にも入っていない場合, the GROWI Vault Gateway shall そのページの反映をすぐ行う
15. The GROWI Vault Gateway shall 範囲に入るかの判定と Vault への書き込みに、保存のイベントが持つパスではなく、そのときの DB にあるページのパスを使う
16. The GROWI Vault Gateway shall 改名の処理そのものが出す Vault への指示（要件 4.4 の `rename-prefix`、改名されたページ自身の移動、要件 4.8 の再開での `rename-prefix`・最新の内容の書き直し・1 件ずつの移動）を保留しない
17. The GROWI Vault Gateway shall 反映を保留するかどうかにかかわらず、GROWI でのページの保存を遅らせたり失敗させたりしない
18. When 改名が終わった場合, the GROWI Vault Gateway shall 改名中に反映を保留したページを、そのときの DB にあるパスと最新の状態で、ページが属している namespace に反映する
19. When 改名中に同じページが複数回変更された場合, the GROWI Vault Gateway shall 改名の終了後に、そのときの最新の状態を 1 回反映する（途中の版をそれぞれ反映し直さなくてよい）
20. When ページのパスが改名の範囲（要件 4.10）に入っているあいだに、権限の変更でそのページがある namespace に属さなくなった場合, the GROWI Vault Gateway shall その namespace からそのページのファイルを、旧パスにあっても新パスにあっても、保留せずに取り除く。改名が走っている場合だけでなく、止まったとみなされた場合（要件 4.12）も同じく両方のパスから取り除く（止まった改名の範囲では反映を保留しないが、Vault のフォルダはすでに移っていることがあるので、ファイルは旧パスと新パスのどちらにもありうる）。改名の範囲に入っているかどうかにかかわらず、権限の変更でページが属さなくなった namespace からは、処理の時点で DB にあるパスだけでなく、権限が変わったときにページがあったパスからも取り除く（権限の変更の後、Vault に反映するまでのあいだにページが改名された、ゴミ箱へ移された、または DB から消えた場合も、権限が変わったときのパスのファイルを残さない）
21. If 改名の終了後の反映のとき、ページが DB に無い、または版を持たない場合, the GROWI Vault Gateway shall そのページについて Vault への書き込みを行わない
22. When 途中で GROWI が再起動し、再開された改名が終わった場合, the GROWI Vault Gateway shall 再起動の前と後のどちらで保留したページも、要件 4.18 と同じく反映する
23. When 改名が止まったとみなされた場合（要件 4.12）, the GROWI Vault Gateway shall その改名のあいだに反映を保留したページを、growi-vault-resilience の 5 分ごとのずれ検出で反映させる（改名が終わらなかったことを理由に、反映されないまま残さない）
24. The GROWI Vault Gateway shall 改名の終了後の反映で、改名中に変更されていないページを 1 件ずつ移し直さない（改名の Vault への反映は要件 4.4 と 4.8 の移動で行われており、変更されていないページは正しい位置にある）
25. When 要件 4.8 の入れ子でない改名の再開で最新の内容を書き直す場合, the GROWI Vault Gateway shall namespace ごとに複数のページをまとめた指示（`op: 'bulk-upsert'`）で書き直し、ページごとの `op: 'remove'` と `op: 'upsert'` を挿入しない
26. When 要件 4.8 の入れ子でない改名の再開が終わった場合, the GROWI Vault Gateway shall 各 namespace の descendants のファイルを、中断が無かった場合と同じく新パスの下に置く（中断の前にその namespace のフォルダがすでに移っていた場合も、ファイルを二重に動かさない）
27. When 止まったとみなされた改名（要件 4.12）が再開された場合, the GROWI Vault Gateway shall 再開が descendants を移し始める前から、その改名を走っているものとみなす（再開の最初のバッチから、範囲内のページの反映を保留する）
28. The GROWI Vault Gateway shall 改名の処理そのものが書くページ（改名されたページ自身の移動、要件 4.4 の v4 互換処理での 1 件ずつの移動、要件 4.8 の再開での最新の内容の書き直しと 1 件ずつの移動）を、書き込みの時点でそのページの権限が許す namespace にだけ書く。ページを旧パスから新パスへ移すときは、旧パスのファイルを、改名の知らせが持つページの権限で求めた namespace と、書き込みの時点で読み直した権限で求めた namespace の両方から取り除く。書き込みの時点の権限を DB から読めない場合と、ページが DB に無い場合は、そのページをどの namespace にも書かない
29. The GROWI Vault Gateway shall 作成・更新・権限の変更・改名の終了後の反映でページを書く namespace と、権限の変更でページが属さなくなった namespace を、保存のイベントが持つページの権限ではなく、書き込みの時点で DB から読んだページの権限で決める。この権限は、要件 4.15 で範囲の判定と書き込みに使うパスと同じ 1 回の読み取りで読む（パスと権限が同じ時点の値になる）。その読み取りが失敗した場合は、要件 4.17 のとおり保存を止めず、保存のイベントが持つパスと権限で書く
30. The GROWI Vault Gateway shall 権限の変更でページが属さなくなった namespace を、その変更が保存の時点で実際に置き換えた権限（保存の直前に DB にあった権限）から求める。同じページの権限の変更が重なっても、どの変更についても、その変更の前に置かれていた権限の namespace にファイルを残さない

### 要件 5: bootstrap 主導（VaultBootstrapper）

**目的:** GROWI 管理者として、初回有効化や災害復旧時に全ページを vault-manager に投入する bootstrap を環境変数で開始でき、運用中の手動 re-bootstrap は admin UI の Wipe Vault (kill switch) を通じて実行できるようにしたい。

#### 受入条件

1. When 環境変数 `VAULT_BOOTSTRAP_ON_START=true` が設定されている場合, the GROWI Vault Gateway shall apps/app 起動時に自動的に bootstrap を開始する
2. When bootstrap が完了した場合, the GROWI Vault Gateway shall bootstrapState を `done` に遷移させる
3. When bootstrap 中に failure が発生した場合, the GROWI Vault Gateway shall bootstrapState を `failed` に遷移させ、lastError を記録する
4. When bootstrap が失敗後に再実行される場合, the GROWI Vault Gateway shall bootstrapCursor に保存された最後の page._id から処理を再開する（resume 可能）
5. When pages cursor stream を走査する場合, the GROWI Vault Gateway shall `status: 'published'` かつ `/trash` 配下でないページのみを対象とし、namespace 単位のバッファに蓄積し CHUNK_SIZE（既定 1000）に達するたびに `bulk-upsert` instruction を発行する
6. When bootstrapState が `running` または `pending` の場合, the GROWI Vault Gateway shall VaultBootstrapper.getStatus() が `state / processed / totalEstimated / cursor / startedAt / completedAt / lastError` を返す
7. The GROWI Vault Gateway shall bootstrap の二重起動を防止するため、bootstrapState が `running` の間は新たな bootstrap を開始しない
8. When admin UI の "Wipe Vault" ボタンが押された場合, the GROWI Vault Gateway shall triggerSource `admin-force-wipe` で forceWipe フローを発火し、`op: 'reset-all'` instruction を発行して全 namespace の repository を破棄し、bootstrapState を `running` に強制遷移させた後 pages cursor stream の再投入を開始する
9. When admin UI から Wipe Vault が発火された場合, the GROWI Vault Gateway shall 操作を audit log に `vault.wipe` として記録する（タイムスタンプ・実行ユーザを含む）
10. The GROWI Vault Gateway shall 「Prepare GROWI Vault」「Bootstrap」等の独立した非破壊的 bootstrap 発火 API・ボタンを提供しない

### 要件 6: vault-manager との通信（VaultManagerClient）

**目的:** GROWI Vault Gateway として、vault-manager の compose-view RPC と git body proxy を経由して git smart HTTP を提供したい。

#### 受入条件

1. When compose-view を呼び出す場合, the GROWI Vault Gateway shall `POST /internal/compose-view` を vault-manager の endpoint に送信し、`{ userId, namespaces }` をリクエスト body に含め、`{ viewRef, commitOid }` を受け取る
2. When git body proxy を実行する場合, the GROWI Vault Gateway shall リクエスト body を vault-manager にストリーム転送し、vault-manager のレスポンス body をクライアントにストリーム転送する（apps/app 上でフルバッファ化しない）
3. When vault-manager へのすべてのリクエストを送信する場合, the GROWI Vault Gateway shall `Authorization: Bearer ${VAULT_MANAGER_INTERNAL_SECRET}` ヘッダーを付与する
4. When vault-manager が HTTP エラーを返した場合, the GROWI Vault Gateway shall git クライアントに HTTP 502 を返す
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

1. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/vault-instruction.ts` に `VaultInstructionDoc`・`VaultInstructionOp`・`VaultBulkUpsertEntry`・`VaultInstructionPayload` 型を定義する
2. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/vault-compose-view.ts` に `ComposeViewRequest`・`ComposeViewResponse`・`Namespace` 型を定義する
3. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/vault-storage-stats.ts` に `StorageStatsResponse` 型を定義する
4. The GROWI Vault Gateway shall `packages/core/src/interfaces/vault/index.ts` をバレルとして作成し、上記の全型をエクスポートする
5. The GROWI Vault Gateway shall `packages/core/package.json` の exports フィールドに `./dist/interfaces/vault` を追加する

### 要件 10: エラーハンドリングとセキュリティ

**目的:** GROWI Vault Gateway として、認証失敗・機能無効・proxy 失敗などのエラーを適切に処理し、情報漏洩を防止したい。

#### 受入条件

1. When 認証失敗が発生した場合, the GROWI Vault Gateway shall ページリスト・存在情報を含まないエラーメッセージで 401 を返す
2. When ACL 評価中にエラーが発生した場合, the GROWI Vault Gateway shall 500 を返しエラーをログに記録した後、接続を閉じる
3. The GROWI Vault Gateway shall `/vault.git/*` エンドポイントに既存 GROWI のレート制限を適用する
4. The GROWI Vault Gateway shall 認証失敗（auth-failure）イベントを audit log に記録し、ブルートフォース検出を可能にする
5. When compose-view RPC または upload-pack proxy が失敗した場合, the GROWI Vault Gateway shall vault-manager から受け取ったエラーに GROWI 内部情報を上乗せせずに 502 をクライアントに返す

### 要件 11: apps/app 標準 middleware 構成との整合（単一情報源・並行実装の排除）

**目的:** GROWI 管理者として、ユーザーの解決・ユーザー必須化・将来の認可仕様変更が、別経路である vault gateway でも追加のコード変更なしに一貫適用されることを保証したい。gateway が認証・認可を独自に再実装して GROWI 本体と乖離することを防ぐ。

#### 受入条件

1. The GROWI Vault Gateway shall 認可（ユーザー解決・ユーザー必須化）を gateway 独自ロジックで再実装せず、apps/app 標準の middleware 構成（`accessTokenParser` 相当のトークン解決 + `loginRequiredFactory(crowi, isGuestAllowed=false)`）と同一セマンティクスを共有する。ゲストは通さず、ゲスト閲覧の設定は参照しない
2. The GROWI Vault Gateway shall git smart HTTP 固有の差異のみを明示的な adapter として局所化する。具体的には (a) `Authorization: Basic base64(x:PAT)` から PAT を取り出し標準トークン解決へ橋渡しする credential adapter、(b) 認証失敗時に `/login` へのリダイレクトではなく git 互換の `401 + WWW-Authenticate: Basic` を返す `loginRequired` の `fallback`、の 2 点に限定する
3. The GROWI Vault Gateway shall `loginRequired` によるユーザーの判定（アクティブなユーザーだけを通す等）が、gateway 側のコード変更なしに clone / fetch の認可結果へ反映されることを保証する。ゲスト閲覧の設定（`security:restrictGuestMode` / `security:wikiMode`）は clone / fetch の可否に影響しない
4. Where 標準チェーンの一部を git のために意図的に外す場合（例: ブラウザ専用の CSRF / `certifyOrigin`、read-only ユーザーの clone 可否）, the GROWI Vault Gateway shall その逸脱を設計上の明示的決定として文書化し、暗黙の差分として残さない
5. The GROWI Vault Gateway shall 再検証トリガーとして `loginRequired` / `accessTokenParser` のインターフェース変更を扱う
