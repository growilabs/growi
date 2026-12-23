# 要件定義書: growi-vault-reconcile

## はじめに

GROWI Vault の管理者と一般ユーザーは、Vault のある範囲（1 ページか、あるページとその配下）が GROWI のページと食い違っていると気づいたとき、Vault を作り直さずに、その範囲だけを再同期（reconcile）したい。

この spec は、その手動の再同期の入口を定める。管理画面（`/admin/vault`）、ページツリー、GrowiContextualSubNavigation から再同期を起動する経路と、受け付けるかどうかの判定（受付ゲート）を持つ。受付ゲートは、bootstrap が終わっているか、起点のページを再同期できるか、範囲のページ数が上限を超えないか、同時に動いている再同期の数が上限を超えないかを、この順に確かめる。断るときは、理由と、利用者が次に取れる行動を返す。受け付けた再同期と上限で断った再同期は履歴に残し、管理者が管理画面で確かめられるようにする。

受け付けた再同期の反映（範囲の中のページと、範囲の中に配置先があるページの配置を、DB の記録に合わせて反映すること。不要なファイルの取り除きを含む）は、vault-manager の突合が行う。その約束は growi-vault-page-placement が持つ。この spec は、受け付けた再同期について `reconcile` の指示を書き、その突合の記録を履歴に合わせて見せる。

背景と隣接する spec との関係は [brief.md](./brief.md) にある。

---

## 境界コンテキスト

**スコープ内（本 spec が責務を持つ）**:
- 管理者用の API（`POST /_api/v3/vault/reconcile`、`GET /_api/v3/vault/reconcile-history`）と一般ユーザー用の API（`POST /_api/v3/vault/page/reconcile`）。どちらも GROWI の web セッション認証の下に置く
- 管理画面の再同期の節（起動の操作と履歴の表）、ページツリーと GrowiContextualSubNavigation の起動の入口
- 受付ゲート: 判定の順序、起点のページの確認、範囲のページ数の上限とその値、同時に動かせる再同期の数の上限とその値、bootstrap が終わっていないときの断り
- 断りの理由、HTTP status、利用者に見せる文言（i18n）
- 受け付けの記録（`vault_reconcile_log`）と、管理画面での履歴の表示
- 断りの監査ログ（`vault.reconcile.rejected`）

**スコープ外（本 spec は扱わない）**:
- 受け付けた再同期の反映の中身（範囲の中のページと範囲の中に配置先があるページを、利用者の権限によらず反映すること、削除されたページのファイルの取り除き）→ growi-vault-page-placement の要件 8.1〜8.3、8.5
- `reconcile` の指示の形、突合の記録（`vault_reconcile_runs`）の形、範囲のページ数が `maxPages` を超えたときの vault-manager の扱い → growi-vault-page-placement
- 同時に動いている再同期を何で数えるか（DB から数える）→ growi-vault-page-placement の research.md の Decision P15
- 一般ユーザーの起点の確認の決め方と、一般ユーザーにページ数を返さないこと → growi-vault-page-placement の要件 8.6 と research.md の Decision P14
- 定期の全件の突合と Vault の作り直し → growi-vault-page-placement の要件 6・7
- bootstrap の状態機械 → growi-vault-resilience
- PAT 認証、clone の配信、利用者の所属グループを引く仕組み → growi-vault-gateway
- 双方向同期 / git → MongoDB の push（vault は読み取り専用の公開面のまま）
- 複数台で動かすときの書き込みの排他（`growi-vault-ha` の責務）
- 再同期のための管理画面を独立に作ること（既存の `/admin/vault` を拡張する）

**隣接する期待**:
- growi-vault-page-placement の vault-manager は、`reconcile` の指示を受けて範囲の突合を行い、`vault_reconcile_runs` に runId ごとの記録（状態、反映したページ数、開始・完了の時刻、失敗の理由）を残す
- growi-vault-resilience の bootstrap の状態（`bootstrapState`）を、受付ゲートが読む
- 利用者の所属グループ（内部と外部のグループ）を引く仕組みを、起点の確認に使う
- vault-manager は 1 台で動かす（複数台は `growi-vault-ha` で扱う）

---

## 要件

### 要件 1: User-triggered reconcile の起動経路と target scope

**目的**: GROWI 管理者および一般ユーザーとして、UI から特定の範囲（単一ページまたは sub-tree）の vault 再同期をトリガーし、その範囲だけを局所的に修復したい。これにより、全 wipe 再 bootstrap を伴わずに Vault と GROWI のページの食い違いを直せる。

#### 受け入れ基準

1. When 管理者が `/admin/vault` の reconcile UI から target（page path prefix）を指定して reconcile を起動した場合, the GROWI Vault Reconcile Service shall その target 配下の全ページを対象とする reconcile request を生成し受け付ける
2. When 一般ユーザーが PageTree または GrowiContextualSubNavigation の reconcile 起動 entry point から自身が閲覧中のページに対して reconcile を起動した場合, the GROWI Vault Reconcile Service shall そのページおよびその descendants を対象とする reconcile request を生成し受け付ける
3. When reconcile request が受け付けられた場合, the GROWI Vault Reconcile Service shall request 単位の一意な reconcile ID を発行し、ユーザーへ即時に応答する（同期完了を待たない）
4. The GROWI Vault Reconcile Service shall reconcile の target scope を「単一ページ」または「sub-tree（path prefix）」の 2 種類に限定し、namespace 単位 / grant 単位の起動は受け付けない
5. If reconcile target として無効な path（空文字 / 不正な path 形式）が指定された場合, the GROWI Vault Reconcile Service shall HTTP 400 相当のエラーを返し、reconcile request を作成しない

---

### 要件 2: ACL ベース認可（admin / 一般ユーザー）

**目的**: GROWI 管理者として、一般ユーザーが reconcile の起動を通して、自分が閲覧できないページの存在や中身を知ったり、読める範囲を広げたりできないことを保証したい。

#### 受け入れ基準

1. The GROWI Vault Reconcile Service shall reconcile API への認証として GROWI 既存の web セッション認証を要求し、未認証リクエストを受け付けない
2. When 管理者ロールを持つユーザーが reconcile を起動した場合, the GROWI Vault Reconcile Service shall ページの権限によらず、target のパスにあるどのページも起点として受け付ける
3. When 一般ユーザーが reconcile を起動した場合, the GROWI Vault Reconcile Service shall 起点のページ（target のパスにあるページ）を、その利用者が閲覧できるページ（「リンクを知っている人だけ」のページは除き、空のページは含む）の中からだけ探す。範囲の中のほかのページの権限は確かめない（範囲の中のページは、利用者が読めるかどうかによらず反映する。growi-vault-page-placement の要件 8.2）
4. この番号の約束は growi-vault-page-placement の要件 8.2 が持つ（範囲の中のページを権限で除外しない）。
5. The GROWI Vault Reconcile Service shall 起点の確認（要件 2.3）をリクエストを受けた時点で行う。範囲の中のページの配置は、vault-manager が反映する時点の DB の記録で決まる（growi-vault-page-placement の要件 2.1）
6. この番号の約束は growi-vault-page-placement の要件 8.2 が持つ（範囲の中のページを権限で除外しないので、権限で対象が無くなることはない）。
7. If 一般ユーザーが、要件 2.3 で起点にできないページを target に指定した場合, the GROWI Vault Reconcile Service shall 存在しないページを指定した場合と同じく `invalid-target` で拒否し、そのページの存在や `descendantCount` が分かる情報を返さず、履歴も残さない

---

### 要件 3: 再同期の反映

この要件（受け入れ基準 3.1〜3.9）の約束は、growi-vault-page-placement の要件 1・2 と要件 8.1〜8.3、8.5 が持つ（範囲の突合は design.md の ReconcileRunner）。

---

### 要件 4: bootstrap と他の反映との関係

**目的**: 開発者として、手動の再同期と、bootstrap や定期の全件の突合が重なっても、Vault の最終状態が一意に決まることを保証したい。

#### 受け入れ基準

1. この番号の約束は growi-vault-page-placement の要件 2.3・2.7 が持つ（配置の反映の結果は、指示の順番や数によらず、反映した時点の DB の記録だけで決まる）。
2. この番号の約束は growi-vault-page-placement の要件 7.1 と design.md の InstructionProcessor（作り直しの優先）が持つ（作り直しの指示を処理するとき、それより前に書かれた再同期の突合は、作り直しに置き換えられて失敗として終わる。定期の全件の突合は手動の再同期を止めない）。
3. The GROWI Vault Reconcile Service shall `growi-vault-resilience` の `bootstrapState` 遷移ロジックに介入せず、`bootstrapState !== 'done'` の間に reconcile が受け付けられた場合の挙動を明示する
4. While `bootstrapState !== 'done'`, the GROWI Vault Reconcile Service shall reconcile request を受け付けるか拒否するかの方針を一意に定め（拒否を default とする）、拒否時はその旨をユーザーへ通知する
5. この番号の約束は growi-vault-page-placement の要件 2.3・2.7 が持つ（同じページを対象にした指示が重なっても、配置の反映は同じ結果になる）。

---

### 要件 5: 進捗 / 結果の observability 表示

**目的**: GROWI 管理者および一般ユーザーとして、reconcile を起動した後に「いつ・誰が・どの範囲を・何件処理して・成否は」を UI 上で確認したい。これにより、reconcile を発火しっぱなしにせず、実際の効果を観測できる。

#### 受け入れ基準

1. The GROWI Vault Reconcile Service shall 受け付けた request と、範囲のページ数の上限・同時実行数の上限で断った request について、受け付けの記録（reconcile ID / 起動時刻 / 起動ユーザーと管理者かどうか / target scope / 起点のページの `descendantCount` / 断りの理由）を永続化し、履歴には、同じ ID の突合の記録（状態 / 反映したページ数 / 開始時刻 / 完了時刻 / 失敗の理由）を合わせて表示する。突合の記録の形は growi-vault-page-placement が持つ
2. The GROWI Vault Reconcile Service shall 既存 `/admin/vault` 画面に reconcile history セクションを追加し、管理者が直近 N 件の reconcile 履歴を閲覧できるようにする（既存 UI 構造を拡張する形を採り、新規画面を独立に作らない）
3. The GROWI Vault Reconcile Service shall 既存 `/admin/vault` 画面に reconcile trigger UI（target 指定 + 起動ボタン）を追加する
4. The GROWI Vault Reconcile Service shall 監査ログに、要件 6.9 の断りと、指示の書き込みの失敗（`instruction-write-failed`、イベント `vault.reconcile.rejected`）を記録する。受け付けた reconcile の開始・完了・失敗は、いまは監査ログに記録せず、履歴（要件 5.1）で管理者に見せる。これらを監査ログにも記録するかどうかは未決で、growi-vault-page-placement の research.md の Open Questions にある
5. If 受け付けた reconcile の突合が失敗した場合, the GROWI Vault Reconcile Service shall 履歴にその reconcile を失敗として、突合の記録にある失敗の理由とともに表示する。突合の記録も処理待ちの指示も無い受け付けは、始まらなかった失敗（`not-started`）として表示する。突合が失敗する条件と失敗の理由の記録は、growi-vault-page-placement の要件 8 と design.md の ReconcileRunner が持つ
6. The GROWI Vault Reconcile Service shall reconcile history を一般ユーザーには表示せず、admin のみが `/admin/vault` から閲覧できるようにする

---

### 要件 6: Overhead 制御（target 上限・同時実行数・誘導メッセージ）

**目的**: 運用担当者として、一般ユーザーが大量・大規模な reconcile を投げることで vault-manager / MongoDB のリソースが食い潰されないよう、reconcile の target 上限と同時実行数を強制したい。さらに、上限を超えたリクエストには明示的な誘導（範囲を絞る / 管理者に依頼する）を返して、ユーザーが次の行動を取れるようにしたい。

#### 受け入れ基準

1. The GROWI Vault Reconcile Service shall 1 回の reconcile request が処理する最大ページ数を role 別の上限として強制する: 一般ユーザー向け上限と管理者向け上限を env var で個別に設定可能とし、一般ユーザー向け上限を管理者向け上限以下に保つ（default は 一般ユーザー / 管理者 ともに 1000 ページ。手動 reconcile は局所補修用途に閉じ、大規模 sweep は `VAULT_BOOTSTRAP_ON_START=force` を含む resilience 経路に委ねる）
2. The GROWI Vault Reconcile Service shall 受付ゲートでの target ページ数判定を `pages.descendantCount` フィールドの読み出しによって行い、利用者が読めない配下も含めた `1 + descendantCount`（`targetType: 'page'` は 1、`targetType: 'sub-tree'` は `1 + descendantCount`）を上限と比較する。受付ゲートで `countDocuments` 等の全 scan 系 query を発行しない
3. When 一般ユーザーが起動した reconcile の target 配下の page 数（`1 + descendantCount`）が一般ユーザー向け上限を超過した場合, the GROWI Vault Reconcile Service shall request を実行せずに拒否し、ユーザーに「target の範囲を絞って再試行する」または「管理者に reconcile 実行を依頼する」の 2 つの選択肢を明示したエラーメッセージを返す
4. When 管理者が起動した reconcile の target 配下の page 数が管理者向け上限を超過した場合, the GROWI Vault Reconcile Service shall request を実行せずに拒否し、管理者に「target の範囲を絞って再試行する」または「`VAULT_BOOTSTRAP_ON_START=force` を伴う全 wipe 再 bootstrap を検討する」旨のメッセージを返す
5. The GROWI Vault Reconcile Service shall reconcile target の page 数が上限を超過した場合に request を自動分割して複数 reconcile を発行する挙動を取らない（自動分割は導入しない）
6. The GROWI Vault Reconcile Service shall 一般ユーザー単位の同時 reconcile 実行数を env var で設定可能な上限値（default は 1）に制限し、上限超過時の新規 request を拒否する（何を実行中と数えるかは growi-vault-page-placement の research.md の Decision P15 が決める）
7. The GROWI Vault Reconcile Service shall システム全体での同時 reconcile 実行数の上限を env var で設定可能とし、default 上限は 3 とする（一般ユーザーと管理者の合計を制限する）
8. If 一般ユーザーの同時 reconcile 上限またはシステム全体の同時実行上限を超過した場合, the GROWI Vault Reconcile Service shall ユーザーに「現在進行中の reconcile 完了後に再試行する」旨のメッセージを返す
9. The GROWI Vault Reconcile Service shall target 上限 / 同時実行上限の超過による拒否を `vault.reconcile.rejected` 相当の audit event として記録する（event 名は実装段階で確定するが、`vault.reconcile.*` の prefix を使用する）
10. The GROWI Vault Reconcile Service shall 受付ゲートの p99 latency を 200ms 以内に保つ。受け付けた reconcile の突合にかかる時間は growi-vault-page-placement が持つ
11. この番号の約束は growi-vault-page-placement が持つ（範囲のページ数が `maxPages` を超えると、vault-manager が突合を `limit-exceeded` の失敗にする。design.md の ReconcileRunner と Error Strategy）。

---

### 要件 7: 既存契約と冪等性原則の維持

**目的**: 開発者として、本 spec の変更が `growi-vault-gateway` / `growi-vault-manager` / `growi-vault-resilience` / `growi-vault-page-placement` の契約を破壊しないことを保証したい。

#### 受け入れ基準

1. The GROWI Vault Reconcile Service shall `growi-vault-manager` の冪等性原則（content-addressing + 純関数 path mapper）を破壊しない
2. The GROWI Vault Reconcile Service shall `growi-vault-manager` の at-least-once 配送保証を破壊しない
3. The GROWI Vault Reconcile Service shall `growi-vault-resilience` の bootstrap の状態機械を変更しない。定期の全件の突合は growi-vault-page-placement の要件 6 が持つ
4. The GROWI Vault Reconcile Service shall `growi-vault-gateway` の PAT 認証と、利用者の所属グループを引く仕組みを変更せず、依存として使うだけにする
5. The GROWI Vault Reconcile Service shall `vault_instructions` の指示の形を定めず、growi-vault-page-placement が定める `reconcile` の指示を書くだけにする
6. The GROWI Vault Reconcile Service shall single-replica 運用を前提とする（マルチレプリカ対応は `growi-vault-ha` の責務）
7. The GROWI Vault Reconcile Service shall 他の spec（`growi-vault-gateway` / `growi-vault-manager` / `growi-vault-resilience` / `growi-vault-page-placement`）が持つ契約を、この spec の中で定め直さず、参照するだけにする
8. The GROWI Vault Reconcile Service shall vault は read-only 公開面であるという既存の前提を維持し、git 側 → MongoDB 側への push（双方向同期）を導入しない
