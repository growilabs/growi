# 要件定義書: growi-vault-resilience

## はじめに

GROWI Vault の bootstrap（Vault の作り直し）は、運用者が「Vault は本当に最新か」を信頼できるものでなければならない。`VAULT_BOOTSTRAP_ON_START` をつけたまま再起動しても既存の Vault を壊さないこと、失敗を握り潰さず自動で再試行し、限界に達したら管理者に知らせること、プロセスが落ちても GROWI 自身の手段で必ず復旧できることが求められる。

本 spec は、bootstrap の状態機械（状態と遷移）、`VAULT_BOOTSTRAP_ON_START` の 3 値の扱い、自動再試行と escalation（自動再試行をあきらめて管理者に引き渡すこと）、heartbeat（実行中のプロセスが定期的に書く時刻）による実行が途絶えた bootstrap の検知、`force` の警告、およびそれらを `/admin/vault` に表示する部分を持つ。bootstrap の 1 回の実行は、vault-manager に `rebuild` の指示を 1 つ書き、vault-manager の作り直しの記録（`vault_reconcile_runs`）が終わるのを待つ。作り直しの中身（Vault を空にして全ページの配置を反映すること）と、bootstrap の後に Vault を GROWI のページに合わせ続ける定期の全件の突合は、growi-vault-page-placement が持つ。実装は [apps/app/src/features/growi-vault/server/services/resilience/](../../../apps/app/src/features/growi-vault/server/services/resilience/) にある。

背景・desired outcome・upstream/downstream は [brief.md](./brief.md) を参照。

---

## 境界コンテキスト

**スコープ内（本 spec が責務を持つ）**:
- bootstrap の状態機械（過渡状態 `verifying` / `retrying` / `escalated` を含む 7 状態と遷移、二重起動の防止）
- `VAULT_BOOTSTRAP_ON_START` の 3 値（`true` / `false` / `force`）による起動時の動き
- 起動時の自動再試行（有界 exponential backoff、escalation、admin による abort）
- heartbeat による実行が途絶えた bootstrap の検知と、起動時の正規化（`failed` への書き換え）
- `vault_sync_state` の `bootstrap*` 欄（`bootstrapRunId` を除く。下記）
- 既存 admin UI（`/admin/vault` の `VaultAdminSettings`）への bootstrap の状態・自動再試行・トリガー源・`force` 警告の表示
- 既存 audit log への `vault.resilience.*` イベントの記録

**スコープ外（本 spec は扱わない）**:
- 作り直しの中身（Vault を空にし、全ページの配置を反映すること）、`rebuild` の指示の形、作り直しの記録（`vault_reconcile_runs`）、bootstrap が待つ run の ID（`bootstrapRunId`）の扱い → growi-vault-page-placement の要件 7
- 定期の全件の突合（知らせが届かなかったページや、Vault にだけ残ったファイルを直すこと）とその管理画面の表示 → growi-vault-page-placement の要件 6
- ページの配置先の規則（ゴミ箱のページを置かないことを含む）と配置の反映 → growi-vault-page-placement の要件 1・2
- ページの変更の知らせ → growi-vault-page-placement の要件 3
- 管理者・一般の利用者が起動する手動の再同期 → growi-vault-reconcile（反映の中身は growi-vault-page-placement の要件 8）
- マルチレプリカ対応（leader election、writer 単一化の物理保証）→ `growi-vault-ha`
- Squash / GC 戦略（`growi-vault-manager` Req 6）
- PAT 認証 / 利用者が読める namespace の判定
- 新規 admin UI 画面の独立構築（既存 `/admin/vault` を拡張する形を採る）

**隣接する期待**:
- vault-manager は `rebuild` を受けると Vault を空にして全ページの配置を反映し、その経過と結果を `vault_reconcile_runs` に記録する（growi-vault-page-placement の要件 7）
- vault-manager の at-least-once 配送保証は維持される
- 既存 admin UI 基盤（`VaultAdminSettings`、`/admin/vault`）に表示要素を追加する形で表示する
- single-replica 運用が前提（マルチレプリカ対応は別 spec で扱う）
- Vault と GROWI のページの食い違いへの対応は、程度で経路を分ける:
  - 知らせの取りこぼしなどの食い違い: growi-vault-page-placement の定期の全件の突合が直す
  - 一部の範囲をすぐ直したい: growi-vault-reconcile の手動の再同期で配下ごとに直す
  - 全体を作り直したい: 本 spec の `VAULT_BOOTSTRAP_ON_START=force` または admin UI の明示トリガーで実行する（要件 1）

---

## 要件

### 要件 1: Bootstrap 完了状態の信頼性と起動トリガー semantics

**目的**: GROWI 管理者として、`bootstrapState: 'done'` が「vault-manager が作り直しを終えたことを確かめた」ことを意味し、`VAULT_BOOTSTRAP_ON_START` の値によって「暗黙トリガー（つけっぱなし安全）」と「明示トリガー（強制再 bootstrap）」を明確に区別したい。これにより、運用者が「Vault は本当に最新か」を信頼でき、env をつけっぱなしで再起動しても既存データが破壊されず、全体の作り直しが必要な場合にも明示的経路で対応できる。

#### 受け入れ基準

1. When bootstrap が `rebuild` の指示を書いて `verifying` で待っている場合, the GROWI Vault Resilience Layer shall vault-manager の作り直しの記録（`vault_reconcile_runs` のうち `bootstrapRunId` の記録）が `done` になったときだけ `done` に遷移し、記録が `failed` になったとき、または vault-manager が記録を残さずに指示を終えたときは `failed` に遷移して `bootstrapLastError` に理由を記録する（作り直しの記録の中身は growi-vault-page-placement の要件 7 が持つ）
2. この番号の約束は growi-vault-page-placement の要件 7.1・7.4 が持つ（bootstrap はページを読む再開位置を持たず、どの実行も `rebuild` で全体を作り直す）。
3. When apps/app が `VAULT_BOOTSTRAP_ON_START=true` で起動し bootstrapState が `done` の場合, the GROWI Vault Resilience Layer shall 新規 bootstrap を実行せず `rebuild` の指示も書かず、既存 vault データを破壊しない（暗黙トリガー: つけっぱなし安全）
4. When apps/app が `VAULT_BOOTSTRAP_ON_START=true` で起動し bootstrapState が `pending` / `failed` / 異常終了 `running` の場合, the GROWI Vault Resilience Layer shall 自動的に bootstrap を開始し、新しい `rebuild` の指示を書く（要件 3 の自動再試行と整合）
5. When apps/app が `VAULT_BOOTSTRAP_ON_START=false` で起動した場合, the GROWI Vault Resilience Layer shall 起動時に新しい bootstrap を始めず、admin UI からの明示トリガーのみで開始する（前のプロセスが `verifying` で待っていた作り直しの記録を待つのを再開することは、新しい bootstrap に含めない。要件 7.1）
6. When apps/app が `VAULT_BOOTSTRAP_ON_START=force` で起動した場合, the GROWI Vault Resilience Layer shall 現在の bootstrapState に関わらず明示的全 wipe を伴う新規 bootstrap を実行する（明示トリガー: データ乖離による再構築用）
7. When `VAULT_BOOTSTRAP_ON_START=force` を検出した起動時, the GROWI Vault Resilience Layer shall startup log および audit log に「force による全 wipe bootstrap を実行する」旨を記録する
8. When `VAULT_BOOTSTRAP_ON_START=force` による bootstrap が完了した場合, the GROWI Vault Resilience Layer shall admin UI / startup log / audit log に「次回 `force` のまま再起動すると再度全 wipe が走るため、env を `true` または `false` に戻すこと」を強警告として明示し、運用者が env を戻す責任を負うことを明確にする
9. When `start()` が呼び出され bootstrapState が `running` の場合, the GROWI Vault Resilience Layer shall 新たな bootstrap を開始せず（二重起動防止）警告ログを記録する（異常終了 `running` 検知は要件 3.3 で扱う）
10. When `start()` が admin UI から明示トリガーされ bootstrapState が既に `done` の場合, the GROWI Vault Resilience Layer shall 「完了済みの再 bootstrap は明示的全 wipe を伴う」ことを admin が UI 上で確認する手順を経た上でのみ新規 bootstrap として実行する
11. The GROWI Vault Resilience Layer shall `pending` / `running` / `done` / `failed` を含む各状態から `start()` が呼ばれた場合の遷移を一意に定義し、vault-manager の作り直しの終わりを待つ過渡状態（`verifying`）を `done` および `running` と区別できる状態モデルを提供する
12. The GROWI Vault Resilience Layer shall bootstrap 状態の遷移を `getStatus()` 経由で外部（admin UI / 自動再試行ロジック）から観測可能にする
13. The GROWI Vault Resilience Layer shall `VAULT_BOOTSTRAP_ON_START` の値が 3 値（`true` / `false` / `force`）以外の場合、起動を中断するか `false` 同等の挙動にフォールバックし、不明値で誤動作しない

---

### 要件 2: bootstrap の開始の判断と作り直しの分担

**目的**: 運用担当者として、bootstrap をいつ始めるかを apps/app が決め、作り直しの中身は vault-manager に任せる分担を保ちたい。作り直しの中身（受け入れ基準 2.1〜2.5）は growi-vault-page-placement の要件 7 が持つ。

#### 受け入れ基準

1. この番号の約束は growi-vault-page-placement の要件 7.1・7.4 が持つ。
2. この番号の約束は growi-vault-page-placement の要件 7.1 が持つ。
3. この番号の約束は growi-vault-page-placement の要件 7.1 が持つ。
4. この番号の約束は growi-vault-page-placement の要件 7.1・7.4 が持つ。
5. この番号の約束は growi-vault-page-placement が持つ（指示の種類と payload の形は、その design.md の Vault instruction contract が決める）。
6. The GROWI Vault Resilience Layer shall bootstrap を始めるかどうかと状態の遷移を apps/app 側で決め、vault-manager には受け取った `rebuild` の指示どおりに作り直すことだけを任せるという責務境界を維持する

---

### 要件 3: 起動時自動再試行と escalation

**目的**: 運用担当者として、bootstrap が `failed` 状態で停留している場合、apps/app の次回起動時に有界な exponential backoff で自動再試行が走り、限界に達したら admin に escalation してほしい。これにより、失敗が fire-and-forget で握り潰される問題が解消される。

#### 受け入れ基準

1. When apps/app が起動し bootstrapState が `failed` の場合, the GROWI Vault Resilience Layer shall 有界な exponential backoff（最大再試行回数 / backoff 上限が env var で設定可能）で bootstrap を自動的にもう一度実行する（新しい `rebuild` の指示を書く）
2. When 自動再試行が最大回数に到達しても完了に至らない場合, the GROWI Vault Resilience Layer shall それ以上の自動再試行を停止し、admin UI に escalation 状態として明示的に表示する
3. When apps/app が起動し bootstrapState が `running` の場合, the GROWI Vault Resilience Layer shall 前回プロセスの異常終了として扱い bootstrap をもう一度実行する（`running` のまま停滞させない）
4. When apps/app が起動し bootstrapState が `done` の場合, the GROWI Vault Resilience Layer shall 自動再試行を行わない
5. While 自動再試行が進行中, the GROWI Vault Resilience Layer shall bootstrap 状態を「再試行中」と区別できる過渡状態として表現し、`getStatus()` の結果に再試行回数 / 次回再試行予定時刻 / 直近エラーを含める
6. The GROWI Vault Resilience Layer shall 自動再試行を抑止する操作（env var による無効化、admin UI 経由の手動 abort）を提供する
7. If 自動再試行で実行した bootstrap が失敗した場合, the GROWI Vault Resilience Layer shall failure をログおよび audit log に記録し、次回 backoff まで待機する（fire-and-forget で握り潰さない）

---

### 要件 4: 定期の全件の突合（growi-vault-page-placement が持つ）

この要件（受け入れ基準 4.1〜4.12）の約束は、growi-vault-page-placement の要件 6（定期の全件の突合）が持つ。完全削除されたページのファイルの取り除きは同じく要件 2.5・6.3、配置先をそのときの DB の記録で決めることは要件 2.1・2.3 が持つ。

---

### 要件 5: Admin UI への信頼性指標 surface

**目的**: GROWI 管理者として、`/admin/vault` 画面で bootstrap の状態と自動再試行の状況を確認できるようにしたい。これにより、運用者が「Vault は本当に最新か」を UI から判断できる。

#### 受け入れ基準

1. The GROWI Vault Resilience Layer shall 既存 admin UI（`/admin/vault` の `VaultAdminSettings`）に、bootstrap の状態、最後に完了した時刻、作り直しの run で vault-manager が配置したページの数、直近のエラーを表示するセクションを追加する
2. The GROWI Vault Resilience Layer shall 既存 admin UI に自動再試行の状態（再試行中 / escalation 状態 / 再試行回数 / 次回予定時刻 / 直近エラー）を表示する
3. この番号の約束は growi-vault-page-placement の要件 6.5 が持つ（管理画面の全件の突合の節）。
4. The GROWI Vault Resilience Layer shall 既存 admin UI に直近 bootstrap のトリガー源（`admin-ui` / `env-true` / `env-force`）を表示し、運用者が「いつ・何が起点で bootstrap が走ったか」を判別できるようにする
5. When 自動再試行が escalation 状態に到達した場合, the GROWI Vault Resilience Layer shall admin UI で警告レベル（視覚的強調）で表示し、運用者が見落とさないようにする
6. When 直近 bootstrap のトリガー源が `env-force` で完了済みかつ env が現在も `force` のままである場合, the GROWI Vault Resilience Layer shall admin UI に「次回 `force` のまま再起動すると再度全 wipe が走ります。env を `true` または `false` に戻してください」という強警告を視覚的強調で表示する
7. The GROWI Vault Resilience Layer shall bootstrap の開始（トリガー源を含む）・完了・失敗（理由を含む）、escalation 到達、自動再試行の abort、実行が途絶えた `running` の検知、`force` による bootstrap の開始を `vault.resilience.*` イベントとして既存 audit log に記録する
8. The GROWI Vault Resilience Layer shall 新規 admin UI 画面を独立に作らず、既存の `/admin/vault` 画面の構造を拡張する形で表示する

---

### 要件 6: 既存契約と冪等性原則の維持

**目的**: 開発者として、本 spec の変更が `growi-vault-manager` と growi-vault-page-placement の既存契約（冪等性 / 配送保証 / ページの変更の知らせ / 指示の種類）を破壊しないことを保証したい。

#### 受け入れ基準

1. The GROWI Vault Resilience Layer shall `growi-vault-manager` の冪等性原則（content-addressing + 純関数 path mapper）を破壊しない
2. The GROWI Vault Resilience Layer shall `growi-vault-manager` の at-least-once 配送保証を破壊しない
3. The GROWI Vault Resilience Layer shall ページの変更の知らせ（growi-vault-page-placement の要件 3）の挙動を変更しない（前提として依存する）
4. この番号の約束は growi-vault-page-placement が持つ（指示の種類と payload の形は、その design.md の Vault instruction contract が決める）。bootstrap は `rebuild` の指示を書くだけで、その形を変えない。
5. The GROWI Vault Resilience Layer shall single-replica 運用を前提とする（マルチレプリカ対応は別 spec の責務）
6. The GROWI Vault Resilience Layer shall clone の受け付け（growi-vault-gateway）、指示の処理（growi-vault-manager）、配置の反映と作り直しの中身（growi-vault-page-placement）を本 spec の中で定め直さず、それぞれの spec の約束を前提にする

---

### 要件 7: 実行が途絶えた bootstrap からの復旧

> **本要件で使う言い方**: bootstrap を実行していたプロセスが落ちたあと、状態だけが `running` / `verifying` のまま残っている状況を「**実行が途絶えた bootstrap**」と呼ぶ。`running` / `verifying` は「いま誰かが処理を進めている」ことを表す状態なので、進めるプロセスがいなくなると、他の何かがその状態を書き換えることはない。プロセスがまだ動いているかどうかは、`bootstrapHeartbeatAt`（実行中のプロセスが定期的に書き込む時刻）が最近更新されているかで見分ける。「正規化」は本 spec の言い方で、状態を `failed` に書き換えて、運用者と自動再試行のどちらからでも扱える状態に戻すことを指す。

**目的**: 運用担当者として、bootstrap の途中でプロセスが落ちた場合に、その状態を GROWI 自身の手段（サーバの再起動、または admin UI の操作）だけで必ず解消できるようにしたい。

**この要件が防ぐこと**: dev 環境で、`bootstrapState` が `running`、`bootstrapHeartbeatAt` が 6 週間前、`bootstrapProcessed` が 0 という doc が観測された。gateway は `done` 以外をすべて 503 で拒否するため、clone はいつまでも失敗し続ける。しかも次の 3 つが同時に成立していたため、GROWI の側からは直せなかった。

- (a) 起動時の正規化は `bootstrapInstanceId` が null の doc しか対象にしない
- (b) `bootstrapHeartbeatAt` を見て bootstrap をやり直す判定は、`VAULT_BOOTSTRAP_ON_START` が `true` / `force` のときしか実行されない（既定は `false`）
- (c) admin UI の再構築ボタンは、状態が `running` / `verifying` なら押せない

#### 受け入れ基準

1. When apps/app が起動し `bootstrapState` が `running`、または `bootstrapRunId` の無い `verifying` で、かつ `bootstrapHeartbeatAt` が「古い」と判断する時間（`VAULT_BOOTSTRAP_HEARTBEAT_STALE_MS`）より前のまま、あるいは一度も書かれていない場合, the GROWI Vault Resilience Layer shall `VAULT_BOOTSTRAP_ON_START` の値に関わらずその状態を `failed` に書き換え、`bootstrapLastError` に「実行していたプロセスがもう動いていない」旨を記録する（要件 3.3 の「`running` のまま停滞させない」を、env の値によらず必ず成り立つ条件にする。bootstrap を実際にもう一度走らせるかどうかは要件 1.4 / 1.5 に従う）。`bootstrapRunId` のある `verifying` は書き換えず、作り直しの記録を待つのを再開する（growi-vault-page-placement の要件 7.4）
2. The GROWI Vault Resilience Layer shall bootstrap を実行しているプロセスがまだ動いているかどうかの判断を、`bootstrapHeartbeatAt` が最近更新されているかだけで行い、`bootstrapInstanceId` があるかないかを判断に使わない（instanceId は bootstrap の開始時に書かれるので、プロセスが落ちても残る。それを条件にすると、まさに復旧させたい doc が対象から外れる）
3. When 別のインスタンスが bootstrap を実行中で、`bootstrapHeartbeatAt` が上記の時間内に更新されている場合, the GROWI Vault Resilience Layer shall その状態を書き換えず、進行中の処理を妨げない
4. The GROWI Vault Resilience Layer shall 上記の判断を 1 つの純関数にまとめ、起動時の正規化と `getStatus()` の両方が同じ関数を使う（「実行が途絶えた」の定義が 2 か所に分かれて食い違わないようにする）
5. The GROWI Vault Resilience Layer shall その判断の結果と `bootstrapHeartbeatAt` を `getStatus()` および `GET /_api/v3/vault/status` の応答に含める（`VAULT_BOOTSTRAP_HEARTBEAT_STALE_MS` はサーバ側の設定値なので、時刻から同じ判断を組み立てる処理を client 側に持たせない）
6. When `bootstrapState` が `running` / `verifying` で、かつその bootstrap の実行が途絶えている場合, the GROWI Vault Resilience Layer shall admin UI の再構築ボタンを押せる状態にし、あわせて「進捗が報告されていないので押せるようにしている」旨を画面に表示する（要件 5 の表示項目に追加する。状態が `running` と表示されたまま破壊的な操作のボタンが押せる理由を、運用者が読んで分かるようにする）
7. While `running` / `verifying` の bootstrap が実際に動いている（`bootstrapHeartbeatAt` が上記の時間内に更新されている）場合, the GROWI Vault Resilience Layer shall admin UI の再構築ボタンを押せないままにする
8. この番号の約束は growi-vault-page-placement の要件 7.4 が持つ（作り直しはページを読む再開位置を持たない）。
9. この番号の約束は growi-vault-page-placement の要件 7.1・7.4 が持つ。
10. この番号の約束は growi-vault-page-placement の要件 7.4 が持つ。

---

### 要件 8: bootstrap が書くパスと権限

この要件（受け入れ基準 8.1）の約束は、growi-vault-page-placement の要件 2.1・7.3 が持つ。
