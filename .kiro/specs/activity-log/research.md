# Gap Analysis: activity-log（記録ゲート）

> `/kiro-validate-gap` の成果。要件（対象外 action を今後永続化しない／既存挙動維持／記録ゲートの責務分離）と既存コードのギャップを分析し、design フェーズの判断材料を残す。方式（defer-create / delete-at-settle）の最終決定は design で行う。

## 1. 現状（Current State）

### 記録フロー（更新系＝非 GET）
- `apps/app/src/server/middlewares/add-activity.ts:22-39` — 非 GET で**無条件に** `ACTION_UNSETTLED` の仮行を `prisma.activities.createByParameters` で作成し、`res.locals.activity` に格納。action 判定なし。
- 各ルートが `activityEvent.emit('update', activityId, parameters, …)` を発火（**37 箇所 / 19 ファイル**、`.spec`/`.integ` 除く）。第1引数は実質すべて `res.locals.activity._id`（唯一 `apiv3/logout.js:39` が変数経由だが元は `:37` の `res.locals.activity._id`）。
- update リスナー `apps/app/src/server/service/activity.ts:101-179` が `shoudUpdateActivity(action)` で判定。対象内なら `updateByParameters` で実 action へ更新し `updated` を emit、**対象外なら何もせず UNSETTLED のまま残す**。
- GET 経路は `createActivity`（`activity.ts:256-270`）が保存前に判定し、対象外なら作らない（＝既に要望どおり）。

### 記録可否の単一情報源
- `getAvailableActions()`（`activity.ts:182-242`）が監査ログ設定（`app:auditLogEnabled` / `app:auditLogActionGroupSize` / `app:auditLogAdditionalActions` / `app:auditLogExcludeActions`）から記録対象集合を算出。`shoudUpdateActivity(action) = getAvailableActions().includes(action)`（`:244-246`）。**判定は既にこの単一関数に集約**されており、要件 R1-4（二重定義しない）は「この関数を使い続ける」ことで満たせる。

### TTL・残骸
- 未確定行の明示的な掃除処理はなし。TTL インデックス `createTtlIndex`（`activity.ts:272-309`、`app:activityExpirationSeconds` 既定 2592000＝30日）で消えるのみ。

### update リスナーの責務同居（凝集度・R3 関連）
- `activity.ts:101-179` は **contribution 処理（:124-145）／settle（:147-177 の updateByParameters＋notify）** を1つのリスナーに同居。contribution は `shoudUpdate` と独立に**先行実行**される。

## 2. 要件 ↔ 資産マップ（ギャップ）

| 要件 | 既存資産 | ギャップ |
|---|---|---|
| R1-1 対象外を永続化しない（非 GET） | update リスナーの `shoudUpdate` 分岐 | **Missing**: 対象外時に「作らない」or「消す」処理が無い（今は放置） |
| R1-2 対象内は従来どおり記録 | `updateByParameters`（settle） | 維持（方式により create/update いずれか） |
| R1-3 GET 経路の維持 | `createActivity` gated-create | **既充足**（変更しない） |
| R1-4 判定の単一情報源・二重定義しない | `getAvailableActions` / `shoudUpdateActivity` | **既充足**（再利用するだけ。Constraint: この関数を分岐で複製しない） |
| R2-1 essential 常時記録 | `AllEssentialActions` を常に union（`:234-239`, exclude 後） | 維持（ゲートは essential を必ず含む） |
| R2-2 `auditLogEnabled=false`→essential のみ | `getAvailableActions` 冒頭 `:197-199` | 維持 |
| R2-3 通知の維持 | `updated` emit（`:171-176`） | 維持（対象内 settle 時のみ） |
| R2-4 貢献度集計を変えない | `resolveContributor`/`addContribution`、集計は `$match action∈Contribution`（`activity-aggregation-service.ts:28-30`, UNSETTLED 除外済み） | **安全**（下記3・4） |
| R2-5 グループ構成不変 | `interfaces/activity.ts` の各グループ定義 | 変更しない |
| R3 記録ゲートの責務分離 | 現状リスナーが contribution/settle/notify 同居 | **Constraint/改善余地**: 記録可否の責務を分離（settle 抽出） |

## 3. contribution は activityId 非依存（(A) の主障害が消える）

- `resolveContributor(activityId, contributor)`（`contribution-migration-service.ts:82-104`）は **`contributor?._id != null` なら即 return し DB を引かない**（`:86-88`）。null のときだけ `findUnique({ where:{ id: activityId }})`（`:95-98`）。
- contribution を生む emit 5 種はすべて `contributor: req.user` を同梱（`comment.js:304`, `create-page.ts:225`, `update-page.ts:151`, `pages/index.js:854`, `page/index.ts:2813/2997`）。
- → **DB フォールバックは contribution 経路では発火しない。行が存在しなくても貢献度は壊れない**。`ensureUserHasMigrated`/`addContribution` も user と `_id` のみ使用。**(A) で行を遅延作成しても R2-4 は満たせる。**

## 4. contribution action は実効ゲート上「常に対象内」（矛盾なし）

- `ContributionGraphActions`（`supported-actions.ts:9-15`）= PAGE_CREATE / PAGE_UPDATE / PAGE_DUPLICATE / PAGE_REVERT / COMMENT_CREATE。
- 素の `SmallActionGroup`（`interfaces/activity.ts:495-508`）に入るのは PAGE_CREATE のみ。だが `getAvailableActions` は最後に必ず `AllEssentialActions` を union（`:234-239`、exclude より後で消せない）。
- `EssentialActionGroup`（`:462-485`）に **5 個の contribution action がすべて含まれる**。
- → 設定に依らず contribution action は常に settle される。**「対象外だが貢献度は数えたい」ケースは現行設定意味論では発生しない** → (A)(B) とも gate と contribution の競合を心配しなくてよい。

## 5. 未 settle 経路（settle 保証はない）

- middleware は非 GET で無条件に仮行を作るが、emit は各ルート任せで**フレームワーク上の保証なし**。
- 実在パス: `update-page.ts:127-140` は `shouldGenerateUpdate` が false のとき emit しない → 仮行が UNSETTLED のまま残る。ほか emit 前 throw、middleware は付くが emit 無しのルートも一般に存在。
- **第2の作成源**: ページ復元 `page/index.ts:2819` が middleware を通らず**自前で** `ACTION_UNSETTLED` を create（`:2830`）し、その id で emit（`:2847/2912/2990`）。→ **両案ともこの経路を別途扱う必要あり。**
- 含意: **(B) は emit が来たときしか消せない** → 未 settle 残骸を除去できない（TTL 頼み）。**(A) は作らないので未 settle 残骸が構造的に消える。**

## 6. 既定一覧に UNSETTLED が混入（付随課題）

- 一覧 API `apiv3/activity.ts:290-308` の `where` は `buildActivityListWhere` 由来。action 句は `actions != null` のときだけ付く（`build-activity-list-where.ts:75-77`）。**無フィルタだと UNSETTLED 行がそのまま一覧に出る**。action フィルタ指定時は `getAvailableActions(false)` と intersect され除外。
- 集計（contribution）は `$match` で UNSETTLED 除外済みで安全（3）。
- **Research Needed（cross-spec）**: 一覧 where に `action: { not: UNSETTLED }` を足す防御は、記録ゲート spec と `activity-log-snapshot-viewer`（表示）のどちらが持つか design で決める。小さく防御的なので、行の存在を減らす本 spec と合わせて入れる選択肢もある。

## 7. 実装アプローチ

### 前提: UNSETTLED 行の3分類と fail-safe（重要）
middleware がルート本体の**前**（apiv3 認証チェーン内）で無条件に UNSETTLED を作るのは、**「危険な処理を実行する前に、API call が起きた事実（誰・いつ・どのエンドポイント・IP）を最低限焼き付ける fail-safe」** と読める。ルート／サービスが例外を投げても、あるいはミューテーション成功後 settle 直前にプロセスが落ちても、「操作が試みられた」痕跡が残る。監査・コンプライアンス機能としては、この「失敗・中断した試行の記録」自体に価値がある。

UNSETTLED 行は起源が3種類あり、混同してはいけない:

| 起源 | emit | 現状 | 位置づけ |
|---|---|---|---|
| ① 対象内 action | あり | 実 action に settle | 正常・保持 |
| ② **対象外 action** | あり | UNSETTLED のまま残る | **要件が消したい「ノイズ」** |
| ③ 例外／no-op で emit せず | なし | UNSETTLED のまま残る | **fail-safe の試行記録（残す価値あり）** |

要件「対象外を save しない」が指すのは **② のみ**（emit は来たが記録可否で弾かれたもの）。② は必ず emit が来るので settle 時に判定して落とせる。③（fail-safe）は emit が来ないので settle 起点の処理では触れない。**② と ③ を分けて考えることが、方式選定の肝**。

前提: いずれも既存構造の **Extend**。差は「対象外行を作らない(A)」「作って消す(B)」「失敗時だけ後から作る(C)」。

### Option A — defer-create（middleware は id 採番のみ、settle 時に対象内だけ create）
- **要改修**:
  1. `add-activity.ts`: DB 書込みをやめ、ObjectId を採番して `res.locals.activity = { _id }` を残す（**109 箇所の `res.locals.activity._id` と `update-page.ts:125` の `getIdStringForRef` を無改修で温存**）。
  2. update リスナー: 対象内なら `updateByParameters` の代わりに **create（id 指定）**。既存 `createActivity`（gated-create, `:256-270`）と同型で流用可。`createByParameters` は `_id` 指定 create を受け付ける（activity-log-snapshot 設計の記載）。
  3. 第2作成源 `page/index.ts:2819` の自前 create も遅延化。
- **未 settle**: 構造的に「作らない」。ただし②だけでなく**③の fail-safe も丸ごと失う**（クラッシュ耐性ゼロ＝例外・中断時の試行記録が残らない）。監査観点では劣化。
- **書き込み**: ②＋③のリクエスト分は減る。ただし①（大多数の正常操作）は結局1回 create するので、write 削減効果は「②＋③の比率」次第で限定的なこともある。
- **凝集度(R3)**: settle が create に変わるのを機に `settleActivity()` 抽出が自然。contribution は activityId 非依存（3）で分離容易。
- **リスク**: 広く使われ 109 箇所が `res.locals.activity` の形に依存 → 採番変種で回避可だが要検証。`add-activity.spec.ts:44-62`（無条件作成の契約）と `activity.spec.ts:247-267`（block 時非更新）の**テスト契約を改訂**。`updateByParameters` を復元/連動系で使い続けるか整理要。
- **Effort: M（3–7日）／ Risk: Medium**（依存箇所は多いが回避策明確・単一情報源は既存）。

### Option B — delete-at-settle（事前作成は残し、対象外は settle 時に削除）
- **要改修**:
  1. **activity extension に delete メソッドを新設**（現状 `deleteBy*`/`deleteMany` 無し）。
  2. リスナーの `if (!shoudUpdate)` 分岐で該当行を delete（contribution は `:124-145` で先行確定済み・4 より常に settle される行なので実害小）。
- **未 settle（③）**: 意図的に**残す**（emit が来ない仮行は消えない）。②（emit 済み対象外）だけを削除するので、「対象外は消す／試行記録は残す」という fail-safe 意図に最も素直。クラッシュ耐性あり。
- **書き込み**: write→delete で**回数は減らない**（保管量＝②の行数だけ減る）。負荷が write-IOPS なら効果薄、stored-size なら効く。
- **凝集度(R3)**: 同リスナーに削除責務が増え肥大化 → 責務分離（後述）と併せると良い。
- **リスク**: 既存 read/emit を温存でき**低リスク**。fail-safe を保つ点は (A) より監査上優れる。
- **Effort: S–M（2–5日）／ Risk: Low–Medium**。

### Option C — lazy fail-safe（先には作らず、①は settle 時 create・③は例外時のみ create）
- **要改修**: middleware は事前作成せず（(A) 同様 id 採番のみ）。①は settle 時に create（対象内のみ）。② は何もしない。**③はエラーハンドラ（Express error middleware / finish フック）で UNSETTLED を後から create**。
- **未 settle（③）**: 「正常に失敗した試行」は残る。ただし **pre-execution ではないためクラッシュ（プロセス即死・エラーハンドラ未到達）は取りこぼす**（(B) との差）。
- **書き込み**: ②を書かず、①は1回、③はエラー時のみ → **write 削減と失敗監査を両立**。
- **凝集度(R3)**: 記録ライフサイクルを1ユニットに集約しやすい。ただしエラーハンドラという新たな結合点が増える。
- **リスク**: エラー経路の網羅・二重作成防止（settle と error の両立ち回避）の設計が要る。**Risk: Medium**（新経路）。
- **Effort: M（3–7日）／ Risk: Medium**。

### 併せて検討（全案共通・R3）
- update リスナーの責務分離（contribution / 記録ライフサイクル / 通知）。記録可否の責務を薄いユニットに抽出すると R3（凝集度・不要な責務依存の排除）を満たしやすい。**Effort: S–M**。
- 一覧 where の UNSETTLED 明示除外（6）。**Effort: S**。

## 8. design フェーズへの申し送り

**方式選定は「pre-execution の fail-safe（③＝失敗・中断した操作の試行記録、クラッシュ含む）をどれだけ重視するか」で決まる**（当初 (A) 寄りとしていたが、③の監査価値を踏まえ中立に修正）:
- クラッシュ含めて試行記録を残したい → **(B)**（保管量だけ減る／write は減らない）。要件「対象外を消す」に最も素直で低リスク。
- 「正常な失敗」までで十分・write も減らしたい → **(C)**（クラッシュは取りこぼす）。
- 試行記録は不要・とにかく write 最小 → **(A)**（fail-safe を全放棄）。
- contribution は activityId 非依存（3・4）なので、(A)(C) で行を遅延させても貢献度は壊れない。

**決定済み（2026-07-07・ユーザー判断）**: ③（失敗・中断した操作の試行記録）を fail-safe として**残す方針を要件化**した（requirements.md **Requirement 4**）。これにより **(A) defer-create は不可**（③を全放棄するため）。方式は **(B) 中心**（クラッシュ含め試行記録を残せる・保管量減・低リスク）、書き込み回数も削りたい場合のみ **(C)**（クラッシュ時の試行記録は取りこぼしうる、というトレードオフを許容する場合）。要件（Requirement 1＝②を永続化しない／Requirement 4＝③を残す）はどちらの方式でも満たせるが、クラッシュ時の網羅度で (B) が優れる。

**Research Needed（design で決める）**:
1. ~~③（fail-safe 試行記録）を残すか~~ → **決定済み: 残す（Requirement 4）。(A) は除外。**
2. 「負荷」の主眼が write-IOPS か stored-size か。→ **(B)（size減・クラッシュ耐性）** と **(C)（write減・クラッシュ取りこぼし）** の選択に効く。
3. (B) vs (C) の最終決定（クラッシュ時の試行記録網羅度 vs 書き込み削減）。
4. 一覧 where の UNSETTLED 除外を本 spec と viewer spec のどちらが持つか。
5. 第2作成源（`page/index.ts:2819` 復元フロー）の統一的な扱い。
6. (A)/(C) 採用時: `res.locals.activity` 消費者が特定2種以外に無いことの最終確認、`updateByParameters` を復元/連動系で継続使用するかの整理。
7. update リスナーの責務分離をどこまで design に含めるか（R3 の担保方法）。

## 9. Effort / Risk サマリ
- Option A（defer-create）: **M / Medium** — write 削減は②③分のみ・単一情報源は既存流用。ただし fail-safe(③)を全放棄。テスト契約改訂が必要。
- Option B（delete-at-settle）: **S–M / Low–Medium** — 既存温存・低リスク・fail-safe 維持。delete メソッド新設要・write は減らない（size のみ減）。
- Option C（lazy fail-safe）: **M / Medium** — write 削減と失敗監査を両立だがクラッシュ取りこぼし・エラー経路の新結合点。
- 共通改善（責務分離・一覧除外）: **S–M / Low**。

---

## 10. Design 決定（design フェーズ）

`/kiro-spec-design` と `/kiro-validate-design` で Research Needed を解決した結果。実コードを再確認したうえでの確定事項。

> **方式の変遷（重要）**: 2026-07-07 の初回 design ではいったん **Option B（delete-at-settle）** に確定していた。しかし 2026-07-08 の validate-design で、ユーザーから「保管量の削減は TTL があるので重要でない。むしろ B は create に delete が加わって GROWI app・MongoDB 双方の負荷が上がるのがネック。一方でクラッシュ時の試行記録は大事」という指摘を受け、方式を **Option C（lazy fail-safe）** に切り替えた。以下は C 版の確定事項。B 版の記述は履歴として末尾（§10-旧）に残す。

### Decision 1: 方式は Option C（lazy fail-safe）に確定（2026-07-08 反転）

- **選定**: **Option C**。事前作成（middleware の無条件書き込み）を**廃止**する。middleware は DB に書かず、ObjectId を採番して `res.locals.activity = { _id }` に格納するだけにする。行は必要になったときだけ作る:
  - **記録対象内**と確定した操作 → `update` リスナーが settle 時に**作成**（採番済み id で create）。
  - **記録対象外**の操作 → 何も作らない（＝その分の書き込みが発生しない。②の除去が「削除」ではなく「そもそも書かない」で実現される）。
  - **失敗・中断**した操作 → リクエスト終了時の finalizer が `ACTION_UNSETTLED` の試行記録を作成する。
- **根拠（B からの反転理由）**:
  - 保管量削減は主眼でない（残骸は TTL で回収される）。B が減らすのは保管量だけで、**write-IOPS はむしろ増える**（create に delete が加わる）。これがユーザーの主要な不満だった。
  - C は「対象外を書かない・対象内も settle 時 1 回だけ create（現行は create+update の 2 回）」なので、**更新系の書き込み回数を実際に減らす**。既定 Small では②が多数を占めるため削減効果は大きい。事前作成をホットパスから外すことで**リクエスト遅延も減る**。
  - クラッシュ時の試行記録: C はハンドラ／finalizer 到達時のみ試行記録を作るため、**プロセス即時終了（SIGKILL / OOM）は取りこぼす**。この一点は要件 4.4 で明示的に対象外とすることでユーザーと合意した（2026-07-08）。エラー応答（4xx/5xx）とクライアント中断は finalizer で確実に残せる。
- **副次的な利点（B より良い点）**: C では残存 `ACTION_UNSETTLED` 行は finalizer が作るものだけ＝**「失敗・中断した試行」に限定**される。B の「残存＝失敗の試行 or 成功したが抑制された更新（no-op）の混在」より意味がクリーンで、viewer 側は残存 UNSETTLED を素直に「失敗・中断した試行」として扱える。

### Decision 1-補: 事前作成は fail-safe だけでなく「文脈の突き合わせ」も兼ねていた（C の設計の要）

- validate-design（2026-07-08）の実コード確認で判明: 記録される activity 1 行は、**middleware 側で分かる文脈（ip / endpoint / user / snapshot.username）** と、**後から emit で確定する情報（action / target）** の合流でできている。現行は事前作成した行を settle 時に `updateByParameters` で上書きし、この行を合流点にしている（`updateByParameters` は既存行の ip/endpoint を保持したまま action だけ更新する。`models/activity.ts:307-347`）。
- ところが settle する `update` リスナーは **`req`/`res` を持たず `activityId` しか受け取らない**（`service/activity.ts:103-110`）。emit のパラメータにも ip/endpoint/user は載っていない。
- したがって事前作成を廃止すると、ip/endpoint を記録行に載せる手段が失われる（要件 2.6 の非回帰）。**C はこの突き合わせを自前で用意する必要がある**:
  1. **プロセス内の `activityId → リクエスト文脈` マップ**（新規モジュール）。middleware が `set`、リスナーが settle 時に**同期的に**（await より前に）`take`（get + delete）して create に混ぜ、finalizer が残りを後始末する。同期読みにすることで「finalizer の後始末」と「非同期リスナーの読み取り」の競合を避ける。
  2. **失敗・中断時の fail-safe finalizer**（middleware 内で `res` に登録）。`res.on('finish')` で `res.statusCode >= 400` のとき、`res.on('close')` で `res.writableFinished === false`（真の中断）のときだけ、採番済み id で `ACTION_UNSETTLED` を create する。二重作成防止（settle が既に作っていれば作らない・主キー `_id_` の duplicate-key だけを良性として握りつぶす。§11 Decision 3）。

### Decision 2: 第2作成源（復元フロー）は改修が必要（Research Needed #5 を C 向けに再解決）

- `service/page/index.ts` の `revertDeletedPage`（現行 L2830 付近）は middleware を通らず自前で `createByParameters(ACTION_UNSETTLED)` を作り、その id で `emit('update', ...)` する（L2847 / 2912 / 2990）。
- **C では B と違い、この自前 pre-create を畳む必要がある**（さもないと settle 時の create-with-id と二重になり duplicate-key）。修正: pre-create をやめ、`new Types.ObjectId().toString()` で id を採番、文脈をマップに `set`、その id で emit する。`revertRecursivelyMainOperation` へは `activity` オブジェクトの代わりに id 文字列を通す（signature L2967 付近）。
- 復元 action（`ACTION_PAGE_REVERT` / `ACTION_PAGE_RECURSIVELY_REVERT`）は essential かつ contribution action なので実効ゲート上は常に対象内（§4）。よって復元行は常に settle で作成される（②にならない）。復元には専用 finalizer は不要（emit が常に飛ぶ前提。emit 前 throw でマップにゴミが残りうるが、マップは有界化／掃引で対処可能・実装フェーズで確認）。

### Decision 3: 一覧 where の `ACTION_UNSETTLED` 除外は本 spec の対象外（変更なし）

- C 適用後、残存する `ACTION_UNSETTLED` 行は要件 4 が保持を求める「失敗・中断した試行記録」に限られる。一覧のデフォルト表示から機械的に隠すのは監査意図に反しうる。
- 「一覧・画面でどう見せるか（隠す／整形する）」は**表示の責務＝`activity-log-snapshot-viewer` の担当**。本 spec は `build-activity-list-where.ts` を**変更しない**。viewer spec へ申し送る（残存 UNSETTLED＝失敗・中断した試行、という C 版のクリーンな意味も伝える。design.md の Revalidation Triggers 参照）。

### Decision 4: R3 の担保 — 記録ライフサイクルの薄い抽出（C 向けに更新）

- C で `update` リスナーは「対象内 → 作成 / 対象外 → 何もしない」に変わる。記録ライフサイクルを薄い純関数 `settleActivityRecord` に抽出する: 記録可否の結果 `shouldPersist` と、文脈マップから取り出した文脈＋emit パラメータを**引数で受け取り**、真なら create（採番 id 指定）、偽なら null（何もしない）を返す。
- この関数は記録可否の判断（`getAvailableActions`/`shoudUpdateActivity`）を複製せず、contribution・notification・文脈マップの取得ロジックにも依存しない（マップからの `take` はリスナー側で行い、結果だけ渡す）。要件 3.1/3.2 のシームを明示する。過剰な抽象化は避け、1関数・1ファイルに留める。

### 実コード再確認で確定した事実（C 版）
- **ObjectId の採番**: `new Types.ObjectId().toString()`（mongoose。`models/activity.ts` で既に使用。snapshot の sub-id 採番と同じ手）。middleware は現状 `prisma` のみ import なので `Types` の import を足す。
- **`createByParameters` は採番 id を受け付けられる**（`models/activity.ts:368-416`）: 本体は `...rest` を `Prisma.activitiesUncheckedCreateInput` に展開しており、unchecked create は明示 `id` を通す。`IActivityParameters`（`:195-206`）に `id?: string` を足す（`_id` を渡す場合は `id` にマップ）だけでよい。`id` はスキーマ上 `String @db.ObjectId`（24桁 hex）で、採番値は妥当。同じリクエストの行を 1 件に保つのは、採番 id を入れる主キー `_id_` である。複合索引 `user_1_target_1_action_1_createdAt_1` は一意でない（§11）。
- **37 箇所の emit は `res.locals.activity._id` しか読まない**（唯一 `update-page.ts:125` が `getIdStringForRef(res.locals.activity)` だが、`{ _id }` の plain object に対しても `._id` を返すので動く）。→ **採番した `{ _id }` を stash すれば 37 箇所は無改修**。
- **失敗時フックの土台がある**: global error handler は `crowi/index.ts:733` → `http-error-handler.ts` でエラー応答を送る。加えて apiv3 の多くは内部で `res.apiv3Err(...)` を返す。いずれも `res.on('finish')` を `status >= 400` で発火させるので、**status ベースの finalizer が throw / catch の両経路を一様に捕捉できる**。`res.on('close')` は現代 Node では正常完了時にも発火するため、真の中断は `res.writableFinished === false` で判定する。
- **contribution は行の存在に非依存**（Research Needed #6）: `resolveContributor` は `contributor?._id != null` で即 return（`contribution-migration-service.ts:86-88`）。別コレクション `Contribution` に記録されるため、行を遅延作成しても集計は不変（要件 2.4 安全）。contribution 処理は settle より前に走る（`activity.ts:124-145`）ので、create-at-settle でも順序は保たれる。
- **`deleteById` は不要になった**: C は「削除」しない（そもそも書かない）ので、B で新設予定だった削除の保存口は作らない。snapshot spec の設計が予約していた「直接削除の保存口」は本 spec では実体化しない（将来課題として残る）。

### 改訂が必要な既存テスト契約（C 版）
- `service/activity.spec.ts` の「skips prisma and does not emit "updated" when gate blocks」（L247-267）: 現状は「`updateByParameters` を呼ばない」を主張。C では**「対象外 → `createByParameters` を呼ばない・行を作らない・`updated` を emit しない」**へ契約を更新する（対象内は update ではなく create を呼ぶことも別ケースで固定）。
- `add-activity.spec.ts`: **改訂が必要**（B では不要だった差分）。middleware が「無条件に create する」契約から「DB に書かず id 採番＋文脈 stash＋finalizer 登録する」契約へ変わる。

### 残課題（実装フェーズで確認）
- `settleActivityRecord` の抽出時、`update` リスナーの「contribution 先行 → settle → 対象内かつ作成成功時のみ notify」という**順序と notify 条件を厳密に保存**する（要件 2.3/2.4 の回帰防止）。
- 文脈マップは**リスナーが await より前に同期 `take`** する規律を守る（finalizer の後始末との競合回避）。emit が飛ばない経路（成功・no-emit / emit 前 throw）で残るエントリは finalizer が掃除する。多重プロセス構成でも、あるリクエストの middleware とリスナーは同一プロセスで動くためマップはプロセスローカルで十分。leak 対策として有界化／掃引も検討。
- finalizer の fail-safe create 失敗（DB エラー）は logger.error して握りつぶし、リクエスト本体を止めない（記録は best-effort な副系）。settle 失敗も現行の update 失敗時と同様に logger.error して notify せず return。
- 二重作成の競合: 稀に「emit 済み・在庫内で settle が in-flight・かつ status≥400」だと finalizer と settle が競合しうる。finalizer は事前に読まずに create し、主キー `_id_` の duplicate-key だけを良性として握りつぶす（§11 Decision 3）。この稀な競合で real action の代わりに UNSETTLED が残ることは受容する（失敗応答時のため実害小）。

## 11. activities の複合索引を一意でない索引にする判断（要件 4.5〜4.12）

### 調べて分かったこと
- **一意の索引で記録が消える条件**: 複合索引 `user_1_target_1_action_1_createdAt_1` が一意だと、同じ利用者・target なし・同じ action の失敗リクエストが同じミリ秒に重なったとき、2 件目以降の試行記録が重複エラー（P2002）で弾かれる。finalizer がその重複も「同じリクエストの記録がすでにある」とみなして黙って捨てると、記録が失われる（change-proposal の統合テストで、手元 31 回中 3 回再現。どの回も `meta.target` が索引名だった）。
- **主キーの重複との見分け方**: Prisma の P2002 の `meta.target` は、主キーの重複なら `"_id_"`、複合索引の重複なら索引名になる（同じ id で `createByParameters` を 2 回呼んで実測）。
- **索引の由来**: 索引は activity モデルを最初に作ったとき（2021-08、PR #4188 / #4792）から一意だった。一意にした理由はコミットにも PR にも書かれていない。Prisma の複合一意キー（`userId_target_action_createdAt`）を使うコードは生成物以外に無く、重複を弾くことを前提にした呼び出し元も無い。
- **索引を作っている場所**: アプリの起動時に `ActivityService.createTtlIndex` が `Activity.createIndexes()` を呼び、Mongoose スキーマに書かれた索引を作る。Docker の起動処理は、サーバーを立ち上げる前に migrate-mongo を実行する。
- **テスト用 DB でこの索引を作っているもの**: `MONGO_URI` なし（手元）では migration を一切走らせない。`MONGO_URI` あり（CI）では、migration を実行したひな型 DB を各テストファイルが複製する。どちらの場合も、この索引を一意で作っていたのは Mongoose の宣言だけだった。そのため、既存環境の一意の索引を作り直せることを確かめられるのは、migration 自身の統合テストだけである。そのテストは同じ worker の DB ではなく専用の DB で動かす（同じ worker の DB にはほかのテストが入れた「同じ 4 つの値を持つ行」が残りうるので、そこで一意の索引を作ると実行順しだいで失敗する）。
- **ログの書き方（pino）**: `~/utils/logger`（`@growi/logger`、pino）は、`logger.error('メッセージ', err)` のようにメッセージを先に渡すと、後ろの `err` をログに出さない（pino 9.14.0 で実測。`@growi/logger` に引数を並べ替える仕組みは無い）。記録を書けなかったときのログは `logger.error({ 識別子, err }, 'メッセージ')` の形で書く。

### Decision 1: 複合索引を、同じキー・同じ名前の一意でない索引にする
- **理由**: 一意にしておく理由が残っていない。1 つのリクエストの記録を 1 件に保つのは、採番 id を入れる主キー `_id_` である（要件 4.9）。一意でなくせば、時刻が重なった別々のリクエストの記録は、試行記録も確定した記録もどちらも書き込める（要件 4.5・4.6）。キーと名前を変えないので、一覧の問い合わせが使う索引の形も変わらない（要件 4.12）。
- **作り直しの間**: migration は一意の索引を消してから一意でない索引を作るので、その間は索引が無い。この間アプリは動いていない前提である（Docker の起動処理が migrate → server の順であることと、`apps/app/package.json` の `preserver` が `server` の前に `migrate` を実行することで確かめた。古い版のサーバーが動いたまま更新する構成は確かめていない）。activities は TTL で保持期間より古い行が消えるので、作り直しにかかる時間は保持期間ぶんの大きさに限られる。

採らなかった案:

| 案 | 内容 | 採らなかった理由 |
|----|------|------------------|
| 重なったら時刻を 1ms ずらして書き直す | P2002 を受けたら `createdAt` を進めて再試行する | 監査ログの時刻が実際の到着時刻とずれる。確定した記録の側にも同じ処理が要り、再試行の回数も決めなければならない |
| 捨てずにログへ出すだけ | 索引の重複を logger.error に出す | 記録は失われたままで、要件 4.5・4.6 を満たさない（Decision 3・4 のログは、この案を補助として取り入れたもの） |
| 索引を消す | 一意でない索引も作らない | この索引のキーを使う問い合わせが遅くならないかを確かめていない（要件 4.12） |

### Decision 2: 索引の持ち主を migration にし、Mongoose スキーマから宣言を外す
- **理由**: `.claude/rules/model.md` の方針（索引は migration で作り、Mongoose スキーマには書かない）に合わせる。スキーマに一意の宣言を残すと、起動時の `Activity.createIndexes()` が同じ名前の一意の索引を作ろうとして、一意でない索引とぶつかり（IndexOptionsConflict）、例外になる。
- **検討した別案**: スキーマの宣言から `unique: true` だけを外す案でもぶつからないが、同じ索引を 2 か所で定義することになり、片方だけ変えたときに再びずれる。
- `schema.prisma` は同じ名前の `@@index` として宣言する。配備では `prisma db push` を実行しないので、この宣言は生成されるクライアントの型にだけ効く。新規インストールでも既存環境でも、サーバーの起動前に migration が走るので、同じ索引の状態になる（要件 4.11）。

### Decision 3: finalizer が黙って捨てる重複を、主キー `_id_` の重複だけにする
- **理由**: 捨ててよい理由（同じリクエストの記録がすでにある）が成り立つのは、主キーの重複だけである。`recordFailsafeAttempt` は P2002 のうち `meta.target` が `"_id_"` のものだけを何もせずに返し、それ以外（ほかの索引の重複を含む）は `activityId`・`endpoint` と元の例外を付けて logger.error に出す（要件 4.7・4.8）。将来 activities に別の一意索引が足されても、記録が黙って消えることはない。
- **頼っている値**: Prisma が `meta.target` に入れる値に頼る。統合テストで、同じ id の 2 回目の書き込みの `meta.target` が `"_id_"` であることを実際の DB で確かめている。

### Decision 4: 確定した記録の流れは変えず、書き込めなかったときのログに識別子と元の例外を含める
- 索引を一意でなくせば、確定した記録も時刻の重なりで弾かれなくなるので、settle の流れ（失敗したら通知せずに返る）は変えない。
- ただし、どの記録が失われたかがログから分からないと要件 4.7 を満たさない。settle の失敗ログには `activityId` を、GET 経路の `createActivity` の失敗ログには `action`・`endpoint` を、どちらも元の例外と一緒に含める（上の「ログの書き方」の形）。

### リスク
- **`down` で一意の索引に戻すとき**: 一意でなくした後に「同じ 4 つの値を持つ行」が入っていると、一意の索引を作れない。`down` はその例外をそのまま投げ、行を消して通すことはしない。重複を整理するまで、複合索引は無いままになる。巻き戻しは稀で、その場合は運用者が重複を整理する。
- **`up` の作り直し**: 既存環境には一意の索引があったので、同じ 4 つの値を持つ行は無い。新しい索引は一意でないので、作り直しが重複で失敗することはない。
- **Prisma の `meta.target` の値が将来の版で変わる**: 統合テストで、主キーの重複が捨てられること（行が 1 件のまま）と、時刻が重なった別々の記録が残ることの両方を確かめている。

---

## §10-旧: Option B（delete-at-settle）版の決定（2026-07-07・履歴）

> 2026-07-08 に Option C へ反転したため無効。当時の判断を履歴として残す。

- **Decision 1（旧）**: Option B（delete-at-settle）。事前作成を温存し、`update` リスナーで「確定して対象外（②）」の行だけを `deleteById` で削除する。要件 4 の「クラッシュ含む試行記録」を満たすため事前書き込みを残す、という論拠だった。トレードオフとして write-IOPS は減らず保管量のみ減る、と受容していた。→ **反転理由**: 保管量削減は TTL があり主眼でなく、delete 追加で負荷がむしろ増える点が問題視された（§10 Decision 1 冒頭の変遷を参照）。
- **Decision 2（旧）**: 復元フローは B では**改修不要**だった（同じリスナーで削除されるため）。→ C では改修が必要（Decision 2 参照）。
- **Decision 4（旧）**: `settleActivityRecord` は「対象内→更新 / 対象外→削除」の抽出だった。→ C では「対象内→作成 / 対象外→何もしない」に変わる。
- **旧テスト契約**: `activity.spec.ts` L247-267 は「対象外→`deleteById` を呼ぶ」に更新予定だった（C では「作らない」に変更）。`add-activity.spec.ts` は B では変更不要だった（C では要改訂）。
