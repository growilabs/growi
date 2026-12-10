# growi-vault Sub-spec Roadmap

> 本ファイルは umbrella spec `growi-vault` 内の sub-spec 進行管理。リポジトリ全体の roadmap は `.kiro/steering/roadmap.md` を参照すること。

## Overview

GROWI Vault の bootstrap / 同期機構を「真にレジリエント」にする改修ロードマップ。現状の `VaultBootstrapper` は完了状態の信頼性が低く（cursor リセット欠如、reset-all 毎回発行、fire-and-forget な失敗処理、二重起動ガードの不備）、また drift（MongoDB の `pages` と vault tree の乖離）を検出する仕組みが存在しない。これらを解消するため、システム側の自動 correctness 保証（`growi-vault-resilience`）と、admin および一般ユーザーが任意のサブツリーを再同期できる手動 reconcile（`growi-vault-reconcile`）を組み合わせ、さらに本番運用の HA / scaling 要件を満たすため vault-manager の多重化（`growi-vault-ha`）を後続で扱う。

cleanup 済みの両 sub-spec（gateway / manager）は historical record として保ち、新 spec が置き換え設計を提示する形を採る。`growi-vault-resilience`（完了 2026-05-21）と `growi-vault-reconcile`（完了 2026-05-22）で同 pattern の有効性が連続して確認されたため、残る `growi-vault-ha` も同 pattern（新 spec 切り出し + 既存は historical record + 関連 Implementation Notes への 1 行追記）で進める。

## Approach Decision

- **Chosen**: 「誰がトリガーするか」を境界として、system-triggered correctness（resilient bootstrap state machine + auto drift 検出と補修）と user-triggered reconcile（admin UI + PageTree + GrowiContextualSubNavigation からの reconcile）をそれぞれ独立 spec とする。両者は `vault_instructions` outbox 経路と vault-manager の冪等性契約を共有し、cleanup 済みの `growi-vault-gateway` の PAT 認証 + ACL 評価 interface を依存として再利用する。
- **Why**: 機能の重さで切るより、トリガー源で切る方が責務の所在が明確。cleanup 済み reference spec を再編集して HOW を混在させるより、新 spec で置き換え設計を提示する pattern のほうが reference 性を保てる（resilience で実証済み）。flat な命名（`growi-vault-{gateway,manager,resilience,reconcile}`）で responsibility map が並列に見え、各 spec が 8-15 tasks 程度の粒度に揃う。
- **Rejected alternatives**:
  - 既存 gateway spec に reconcile Req を追記する案: cleanup したばかりの reference 性を損なう（HOW trim 済み本文と新規 HOW が混在）。
  - resilient bootstrap と reconciliation を 2 spec に分解する案: 同じ MongoDB collection（`vault_sync_state`、`vault_instructions`）を扱う設計を分けると owner 境界が複雑になる → ただし resilience 完了で `vault_instructions` への write owner が確立したため、reconcile は「outbox 経路を相乗りする consumer」として境界を引き直せる。
  - 自動 drift 検出を out of scope にする案: 完了状態の信頼性は resilience の本質なので新 spec の責務として含めるべき（具体設計は design 段階で軽量化）。
  - 機能の重さで境界を切る案: 境界が「実装規模」で曖昧になる。

## Scope

- **In**:
  - Resilient bootstrap state machine（restart-safe、completion idempotent、自動再開）— `growi-vault-resilience` 完了
  - 自動 drift 検出と補修（watermark-based incremental sweep を採用）— `growi-vault-resilience` 完了
  - User-triggered targeted reconcile（admin + 一般ユーザー、ACL-scoped、PageTree / GrowiContextualSubNavigation / admin UI 統合）— `growi-vault-reconcile`
  - vault-manager の冗長化（HA）と change stream 取りこぼし防止 — `growi-vault-ha`（future）

- **Out**:
  - 双方向同期 / git → MongoDB push（vault は read-only 公開面のまま）
  - Squash / GC 戦略の変更
  - 既存の change stream watcher / dispatcher の挙動変更（前提として依存）
  - PAT 認証 / ACL 評価ロジック自体の変更（既存 GROWI Page ACL / `growi-vault-gateway` を使用）
  - 新規 instruction op の追加（既存 `bulk-upsert` / `remove` / `reset-all` 等を再利用）

## Constraints

- **既存 sub-spec の reference 性維持**: `growi-vault-gateway` と `growi-vault-manager` は cleanup 済みのため historical record として残し、新 spec が置き換え設計を提示する。実装完了時に既存 spec へリダイレクト記述を 1 行追記する程度に留める。
- **冪等性原則の維持**: vault-manager の冪等性（git object の content-addressing + `VaultPathMapper` の純関数性）は崩さない。新規 op を導入する場合も同じ性質を満たす必要がある。
- **Incremental sync 互換**: 既存の PageService event-driven sync（`VaultDispatcher`）は前提として維持。新 spec はその上に correctness 保証を重ねる。
- **VAULT_BOOTSTRAP_ON_START の安全化**: env をつけっぱなしで再起動しても vault データが破壊されないこと。
- **自動 drift 検出の overhead 最小化**: O(N) 全件 scan は避ける。design 段階で軽量な候補を評価する。

## Boundary Strategy

- **Why this split**:
  - System-triggered（自動）と user-triggered（手動）は trigger 源と auth 要件が異なるため、独立 spec として切り出す（responsibility map が clean）。
  - cleanup 済み reference spec（`growi-vault-gateway` / `growi-vault-manager`）は historical record として保全し、新 spec が置き換え設計を提示する pattern を採用（resilience で実証済み）。
  - flat 命名（`growi-vault-{gateway,manager,resilience,reconcile,ha}`）で各 spec の責務が並列に見え、navigation コストが低い。
  - 各 spec は `vault_instructions` outbox + 既存 instruction op を共有経路として、新規 op を増やさず冪等性契約を維持する。

- **Shared seams to watch**:
  - `growi-vault-reconcile` の user-triggered 経路 ↔ `growi-vault-resilience` の自動補修経路: 同じ `vault_instructions` outbox を共有するため、冪等性に委ねた競合許容方針を両 spec で明示する必要あり
  - `growi-vault-reconcile` の ACL 評価 ↔ `growi-vault-gateway` の既存 ACL 評価: gateway の interface を再利用する形を design 段階で明示
  - `growi-vault-ha` 適用後の reconcile 動作 ↔ multi-replica 環境での lease / claim: reconcile 操作の serialize 要件を ha spec の scope に含める

## Specs (dependency order)

- [x] growi-vault-resilience -- resilient bootstrap state machine + 軽量 drift 検出（system-triggered correctness）。Dependencies: none（cleanup 済みの両 sub-spec を前提として依存）。Status: 2026-05-21 `/kiro-validate-impl` GO（全 14 タスク完了、resilience-flow integ 含む 338 tests pass、要件 50/50 COVERED）
- [x] growi-vault-reconcile -- user-triggered targeted reconcile（admin + 一般ユーザー、ACL-scoped、PageTree / GrowiContextualSubNavigation / admin UI 統合）。既存 `growi-vault-gateway` の PAT/ACL interface を依存として再利用し、`vault_instructions` 経路に相乗りする独立 spec。Dependencies: growi-vault-resilience（instruction 経路 / 冪等性契約 / state machine の前提を共有）。Status: 2026-05-22 `/kiro-validate-impl` GO + `/kiro-spec-cleanup` 完了（全 22 leaf タスク完了、vitest 247 pass + Playwright E2E 4 pass on chromium、要件 7/7 COVERED、phase=implementation-complete）
- [ ] growi-vault-page-placement -- vault-manager がページごとの配置先（namespace とパスの組）の一覧を持ち、指示を適用する時点の DB からページを読んで配置を反映する（ページ単位の取り除き）。Dependencies: growi-vault-manager / growi-vault-gateway / growi-vault-resilience / growi-vault-reconcile（それぞれの約束の一部を引き継いで残る sub-spec になる）。bootstrap が途中のページを落とさないこと（GitHub issue #12494 の bootstrap の項目）を、この spec を出す前に直す。Status: 2026-12-09 brief drafted（`.kiro/specs/growi-vault-page-placement/brief.md`）
- [ ] growi-vault-ha -- vault-manager の冗長化（Competing Consumers + per-namespace lease）と change stream 取りこぼしの構造的排除。Dependencies: growi-vault-resilience（heartbeat / instanceId primitive を共有）、growi-vault-reconcile（multi-replica 環境での reconcile lease / claim を ha scope に含めるか要検討）、growi-vault-page-placement（配置先の一覧をページ単位の排他の単位として使う。namespace ごとの排他だけでは、複数の namespace にまたがる配置の反映の古い書き込みを防げない）。Status: 2026-05-22 brief drafted（`.kiro/specs/growi-vault-ha/brief.md`）、requirements 以降は未着手

---

## Future Spec Details

詳細は各 spec の `brief.md` を一次情報源とする。本ロードマップでは方向性と境界の概観のみ保持し、設計の詳細は brief / requirements / design 側で進化させる。

### growi-vault-ha

- **目的**: vault-manager の単一インスタンス前提を解消し、長時間停止 / change stream resume token 失効による instruction 取りこぼしを構造的に排除する。これにより `growi-vault-resilience` の drift detection は「observability 主、最小補修副」に縮小可能となる。
- **Design direction**: Competing Consumers + per-namespace lease（同一 image / config の N replica + `vault_instructions` への atomic claim + `namespace_leases` collection で `.git/index.lock` race を回避、failover は per-instruction TTL の秒オーダー）。
- **Brief**: [.kiro/specs/growi-vault-ha/brief.md](../growi-vault-ha/brief.md) — Problem / Current State / Desired Outcome / Approach / Scope / Boundary Candidates / Out of Boundary / Upstream / Existing Spec Touchpoints / Constraints を保持。
- **Sibling spec への波及方針**: resilience の heartbeat / instanceId primitive は本 spec 内で共通基盤に抽出 (resilience spec 本体は無変更)。reconcile の sub-tree 並行発火は冪等性に委ねるか namespace lease で serialize するかを design 段階で確定 (reconcile spec 本体は無変更、Implementation Notes に 1 行追記の方針)。

### growi-vault-page-placement（ページ単位の取り除き）

- **目的**: Vault から古いファイルを取り除くとき、パスではなくページを単位にする。いまの vault-manager はファイルをパスだけで扱い、どのファイルがどのページのものかを知らない。そのため apps/app は、権限の変更・削除・改名のたびに「そのページのファイルが、いまどの namespace のどのパスにありうるか」を推し量って `remove` を出しており、推し量りが外れると取り除き損ねや取り除きすぎが Vault の作り直しまで残る（一覧は GitHub issue #12494）。
- **Design direction**: vault-manager がページごとの配置先の一覧を持ち、指示を適用する時点の DB からページを読んで配置を反映する。apps/app の指示は「これらのページが変わった」という知らせだけにし、フォルダの移動（`rename-prefix`）は残さない。配置先の一覧と `pages` の全件の突合を vault-manager に持たせ、bootstrap・ずれ検出・手動の再同期をその上に載せる。
- **決まったこと**: 新しいバージョンに上げたあと、管理者が作り直すまで Vault を動かさない（記録を埋める移行の処理は持たない）。`growi-vault-ha` はこの spec の後。
- **Brief**: [.kiro/specs/growi-vault-page-placement/brief.md](../growi-vault-page-placement/brief.md) — 退けた案、未決の点、既存の spec のどの約束を引き継ぐかを保持。

---

## 改名まわりの残りの食い違い

配下のあるページの改名を Vault に反映する処理で、Vault と GROWI が食い違ったまま残る場合。どれも自動では直らず、管理画面（`/admin/vault`）から Vault を作り直すと直る。作り直しは利用者ごとのビューの履歴も新しく始めるので、すでに clone していた利用者は、手元の clone を作り直すか `git fetch` の後に `git reset --hard origin/main` を実行する必要がある。

改名の処理中に、まだ動いていない配下が編集された場合は、走っている改名の範囲にあるページの反映を改名の終了まで保留するので、食い違わない（growi-vault-gateway の要件 4.9〜4.24、design.md の §RenameGate）。

食い違いを見つけて直す仕組み（Vault にだけあるファイルを消す処理）は作らない。いまの自動のずれ検出（`drift-detector.ts`）と手動の再同期は `bulk-upsert` しか出さないので、GROWI にページが無いパスのファイルは消せない。下の場合はどれも、過去の版の不具合か、書き込みの失敗か、処理と処理のあいだの短い間に止まった場合か、処理と処理のあいだに別の処理が割り込んだ場合に限られ、全ページと Vault の中身を突き合わせる仕組みに見合わない。

- v8.0.12 以前に、配下のあるページを改名したサイト。Vault の旧パスにファイルが残る
- 配下の改名で、あるバッチの DB への書き込みだけが失敗した場合（GROWI では旧パスのまま、Vault ではフォルダごと動いている。コードを読んだだけで、確かめていない）
- `rename-prefix` の書き込みが 1 回のやり直しでも失敗し、捨てられた場合（後のバッチで出し直す修正は、coalesce 待ちの `upsert` の書き換えと組み合わさると `/a` → `/a/b` でパスが二重に書き換わるので採らなかった）
- 配下のパスの大文字小文字が親と食い違う場合（GROWI は区別せずに書き換え、vault-manager は区別してフォルダを探す。そういうサイトが実在するかは確かめていない）
- vault-manager が諦めた `remove` / `rename-prefix` が残すファイル（growi-vault-manager の要件 14）
- 改名の途中で、あるバッチの DB への書き込みのあと、Vault への通知を送る前に止まった場合
- 中断した改名の再開で、まだ動いていないページの `remove` が、すでに動いた別のページのファイルを消した場合（自分の配下への改名で、改名先の下にもとからページがあった場合に限られる）。消えたファイルは、そのページが次に更新されるまで戻らない
- 改名の処理中か、止まった改名の範囲で権限を変えたページを外れた namespace から取り除くとき、またはその範囲でシステムがページを完全に削除する（期限切れの WIP ページ、削除したユーザーのホームページと、それと一緒に削除される配下のページ）とき、改名の前後に読み替えたパスに別のページのファイルがあると、それも消える場合（新しいパスが古いパスの祖先になる改名 `/a/b` → `/a` と、自分の配下への改名 `/a` → `/a/b` に限られる。growi-vault-gateway の research.md の Decision 16）。止まった改名では、その記録が残っているあいだ（次の起動か利用者の操作で再開が成功するまで。改名されたページが無い記録は再開されないので、いつまでも）起きうる。消えたファイルは、そのページが次に更新されるまで戻らない
- 改名の範囲にあるページの権限を変えたとき、その範囲の改名の記録を DB から読めなかった場合。外れた namespace からは DB のパスでしか取り除かないので、改名の反対側のパスにあるファイルが残り、読めてはいけない人に読める（growi-vault-gateway の research.md の Decision 16）
- 改名の処理がページを書くとき、書き込みの時点の権限を DB から 2 回続けて読めなかった場合。そのページは書かれないので、Vault から消えるか、新パスに古い内容が残る。そのページが次に更新されるか、ずれ検出が拾うか、手動の再同期を行えば戻る（「メタデータを保持」を選んだ改名では、ずれ検出は拾わない）（growi-vault-gateway の research.md の Decision 22）
- 入れ子の改名（`/a` → `/a/b`、`/a/b` → `/a`）で、GROWI の起動から中断した改名の再開までが 10 分（止まったとみなす猶予）を超え、そのあいだに範囲内のページが旧パスに書かれた場合。再開時の 1 件ずつの移動（旧パスの `remove` と新パスの `upsert`）で回収される見込みだが、確かめていない。入れ子でない改名では、再開のフォルダの移動と最新の内容の書き直しで回収される（page service の知らせを再現して本物の vault-manager に反映させる結合テスト `rename-resume.integ.ts` で確かめた。growi-vault-gateway の research.md の Decision 13）
- ずれ検出か手動の再同期が、あるページを「書いてよい」と判定してから実際に書くまでのあいだに、そのページを範囲に含む改名が始まった場合。旧パスにファイルが残る。判定は書き込みの直前に行うので、このあいだは短い（手動の再同期では 1 回書くあいだ、ずれ検出では最大で 100 ページ分を書くあいだ。growi-vault-gateway の research.md の Decision 18）

## 中断した改名の再開時の、Vault への反映の遅さ

中断した v5 の改名の再開は、旧パスと新パスが入れ子でなければ、namespace ごとのフォルダの移動と、再開で動いたページの最新の内容のまとめ書きで Vault に反映する（growi-vault-gateway の要件 4.8・4.25、research.md の Decision 20）。1,000 ページの再開で、指示は 2,000 件から 11 件（`rename-prefix` 1 件と `bulk-upsert` 10 件）に、時間は 32 秒前後から 4.0 秒前後になった（2026-12-07、開発用コンテナ。測った条件は Decision 20 にある）。

入れ子の改名（`/a` → `/a/b`、`/a/b` → `/a`）の再開と、v4 互換の改名は、残りのページを 1 件ずつ動かすので遅いまま残る。GROWI は起動のたびに、中断している改名をすべて自動で再開する（`PageOperationService.afterExpressServerReady`）。そのため、大きな配下をこの形で改名している最中に再起動すると、起動の直後に Vault への指示が「残りのページ数 × 2 件」出る。vault-manager は指示を 1 件ずつ順に処理し、1 件ごとに commit を作るので、反映が終わるまで時間がかかり、その間はほかのページの更新も順番待ちになる。

- 1 件ずつの移動の計測結果（2026-12-02、開発用コンテナ。本物の vault-manager を使う結合テストの仕組みで、公開ページを 1 つのフォルダに並べて測った）: 1,000 ページでは、フォルダごとなら指示 1 件・0.06 秒、1 件ずつなら指示 2,000 件・30 秒。3,000 ページでは、それぞれ 0.06 秒と 106 秒。1 件あたり 14〜18 ミリ秒で、ページ数が増えると 1 件あたりも少し遅くなる。この割合なら、1 万ページで 6 分前後かかる見込み（測っていない）。
- 入れ子の改名の再開と v4 互換も速くするには、複数のページをまとめて 1 commit で動かす指示を vault-manager に足す必要がある。`@growi/core` と vault-manager の変更とリリースが要り、vault-manager を先に更新しないと移動が失われる（growi-vault-gateway の research.md の Decision 20 で退けた案）。`vault_instructions` に残った `rename-prefix` で、中断の前に動いた namespace を見分ける案も、同じ Decision で退けた。

## ビューの履歴が残り続けること

ビュー（利用者ごとに合成する ref）は squash されない。squash（`VAULT_SQUASH_COMMIT_THRESHOLD` / `VAULT_SQUASH_AGE_HOURS`）が短くするのは namespace の履歴だけで、ビューは、その利用者の clone / fetch で変化が見つかるたびに、前回のビューの commit を親にして 1 commit 増える（既存の clone が `git pull` で早送りできるようにするため）。ビューの ref は Vault の作り直し（`reset-all`）でしか消えない。

そのため、ビューの過去の commit からたどれる tree とファイルの中身は gc で消えず、namespace の squash と gc では保存量に上限がかからない（growi-vault-manager の要件 6 の「object pool を有界に保つ」は、ビューについては成り立っていない）。増えるのは「利用者数 × 変化のあった取得の回数」分の commit と tree と、取得の時点で先頭だったページの版である。増える速さは測っていない。ほかに次のことが起きる。

- 削除したページや、権限を失ったページの内容が、その利用者のビューの履歴に残る。今の clone / fetch で取れるのは、自分のビューからたどれる object だけなので、ほかの利用者には渡らない
- 退会した利用者のビューも残る

今は直さない。ビューを squash すると既存の clone の `git pull` が「無関係な履歴」で失敗する（growi-vault-gateway の research.md の Decision 1 が、同じ理由で退けた形）。長く取得していない利用者のビューだけを消すなどの案は、どの利用者に clone の作り直しを求めるかの設計と、増える速さの計測が要る。当面は、管理画面の容量の表示と、Vault の作り直しで対処する。
