# Research & Design Decisions

## Gap Analysis（2026-12-10、要件の承認前）

要件（requirements.md）と、master（a666c19098）のコードとの差を調べた結果。決定ではなく、design の材料として残す。用語は requirements.md の Introduction に合わせる（配置先、DB の記録、DB の記録と整合する配置先、配置の反映、全件の突合）。vault-manager が持つ「どのページのファイルがどの配置先にあるか」の一覧を、ここでは「配置先の一覧」と呼ぶ。

パスの略記: GV = `apps/app/src/features/growi-vault/server`、PS = `apps/app/src/server/service/page/index.ts`、VM = `apps/growi-vault-manager/src`。

### 1. 今の作りの要点

- **指示の型**: `packages/core/src/interfaces/vault/vault-instruction.ts`（44 行）。op は `upsert` / `bulk-upsert` / `remove` / `rename-prefix` / `reset-all`。payload は全 op 共通の平たい形で、全項目が省略可能。apps/app（`GV/models/vault-instruction.ts`）と vault-manager（`VM/models/vault-instruction.ts`）に、同じスキーマが手で重複している。
- **vault-manager の処理**: change stream と起動時の drain で指示を受け、全体で 1 列に 1 件ずつ処理する（`VM/services/vault-instruction-watcher.ts`）。失敗時の方針は op ごとで、`reset-all` だけが成功するまで再試行し、ほかは 7 回ほどで諦める（`VM/services/instruction-failure-policy.ts`）。知らない op は再試行せずに諦める。
- **配置先の一覧は無い**: ページ ID は指示の検証と commit メッセージにしか使わない。ファイルの中身はリビジョンの本文そのままで、ID は入らない。squash で commit メッセージも消える。growi-vault-manager の要件 3 が「逆引きのコレクションは要らない」と決めている。
- **GROWI のコレクションの読み方の前例**: `VM/models/revision.ts` が `revisions` を、使う欄（`_id`、`body`）だけを宣言した読み取り専用のスキーマ（`strict: true`）で読んでいる。`pages` を読むモデルは無い。
- **権限から namespace を決める規則**: `GV/services/vault-namespace-mapper.ts` の `derivePageNamespaces`（63〜97 行、非公開）。`grant` 1 → `public`、2 → `restricted-link`、5 → `grantedGroups` の各 `item` ごとに `group-<id>`、4 → `grantedUsers` の各要素ごとに `user-<id>-only-me`、それ以外 → 無し。使うのは `PageGrant` と `getIdStringForRef` だけで、どちらも `@growi/core` にある。vault-manager には写しが無い。
- **パスからファイルのパスへの規則**: `VM/services/vault-path-mapper.ts` の `map()` と `mapPrefix()`（純粋な関数）。ゴミ箱の除外は `isExcludedFromVault`（パスが `/trash` か `/trash/` で始まる）。除外の検査は `applyRemove` と `applyBulkUpsert` にはあるが、`applyUpsert` には無い。
- **ビューの合成**: `VM/services/vault-view-composer.ts`。パスと namespace の優先順だけで合成し、ページ ID を使わない。この spec の範囲外（要件 10）。
- **clone の拒否**: `GV/routes/vault-gateway.ts` の `assertGatewayReady`（60〜109 行）が、`vault_sync_state.bootstrapState` が `done` 以外なら 503 を返す。

### 2. 要件ごとの差

| 要件 | 今あるもの | 差 |
|---|---|---|
| 1 配置先の規則 | namespace の規則（apps/app）、パスの規則とゴミ箱の除外（vault-manager） | **Missing**: 規則を 1 か所（`@growi/core`）にまとめた純粋な関数。空・リビジョン無しの扱いは、今は「リビジョンが null なら飛ばす」だけ（bootstrap と再同期、`isEmpty` は見ていない）。**Constraint**: WIP のページは今も Vault に入っている（`wip` の参照は無い）。要件 1.2 で規則を変えないので、WIP は引き続き入る |
| 2 配置の反映 | 無し（`upsert`・`remove` はパスで書く・消すだけ） | **Missing**: 配置先の一覧、適用時点の `pages` の読み取り、一覧との差からの取り除きと書き込み、一覧の更新の順序（先に足す → git → 確定）。今の `NamespaceStateNotRecordedError`（ref は進んだが状態の記録が失敗した場合の扱い）が、順序の考え方の前例 |
| 3 知らせ | `GV/index.ts` が page service のイベントを購読（`create`、`update`、`delete`、`deleteCompletely`、`revert`、`rename`、`updateMany`、`renameFinished`、`syncDescendantsDelete`、`descendantsGrantChanged`） | **Missing（今も漏れている操作）**: 配下ごとの復元（`revertDeletedDescendants` は bulkWrite だけでイベント無し）、グループ削除の「公開にする」（`Page.removeGroupsToDeleteFromPages`）と「別グループへ移す」（`Page.transferPagesToGroup`）、配下ごとの複製（配下は一括挿入で、Vault が聞かない `syncDescendantsUpdate` しか出ない）。**Unknown**: インポートと g2g の転送（調べていない）。**Constraint**: 改名の中断と、配下の権限変更の bulkWrite の途中失敗では、イベントが出ないページが残りうる（全件の突合で拾う前提になる） |
| 4 同じ配置先 | `rename-prefix` の `mergeTrees` が「先にあるほうを残す」（research の Decision I） | **Missing**: 配置先から主張しているページを引ける一覧と、中身を選ぶ規則。`pages.path` に一意の制約は無い（`apps/app/src/server/models/page.ts` 229〜233 行は `index: true` だけ） |
| 5 失敗と再試行 | op ごとの方針、諦めた指示の件数（`countAbandoned`） | **Missing**: 配置の反映を諦めない方針、ページの側の理由を「配置先なし」に倒す扱い、再試行中であることの表示。諦めた件数は `storage-stats` に載っているが、`@growi/core` の型にも管理画面にも出ていない |
| 6 全件の突合 | ずれ検出（`GV/services/resilience/drift-detector.ts`、455 行、更新日時で拾い `bulk-upsert` だけを出す） | **Missing**: 配置先の一覧と `pages` の両方を範囲ごとに読む突合、定期の起動と間隔の設定、結果の表示 |
| 7 作り直し | `reset-all` と bootstrap（`GV/services/resilience/bootstrap-runner.ts`、1,001 行） | **Missing**: 作り直しを全件の突合に載せること、配置先の一覧も捨てること。**Constraint**: bootstrap の 9 件（GitHub issue #12494 の C）を先に直す |
| 8 手動の再同期 | `GV/services/reconcile/`（1,336 行）、`GV/routes/vault-page.ts` | **Missing**: 取り除きを含む修復、範囲の中の DB に無いページの扱い。権限で絞る `reconcile-acl-evaluator.ts` は要件 8.2 で要らなくなる。**Constraint（今もある漏れ）**: 一般の利用者への応答に、権限で絞っていない `descendantCount` が入る（受け付け・断りの両方。`reconcile-service.ts` 237・348 行付近）。対象のページの検索にも権限の絞り込みが無く（226〜235 行）、`invalid-target` と受け付けの違いで、読めないパスの存在が分かる。要件 8.6 でこれを閉じる |
| 9 移行 | 無し | **Missing**: 配置先の一覧の形式のバージョン、GROWI と vault-manager の組み合わせの判定、作り直しが要る状態と管理画面の表示。`vault_sync_state` にも vault-manager にも、バージョンの欄は無い。clone の拒否は `assertGatewayReady` に足せる |
| 10 変えないこと | ビューの合成、PAT 認証、パスの規則 | 差なし（触らない） |

### 3. 消える見込みのもの

- apps/app: `rename-gate.ts`（324 行）、`vault-descendants-rename-handler.ts`（182 行）、`vault-rename-finished-handler.ts`（98 行）、`admitted-namespace-buffers.ts`（148 行）、`reconcile-acl-evaluator.ts`（131 行）。`vault-dispatcher.ts`（873 行）は、ページ ID を知らせるだけの小さなものになる。`vault-page-update-handler.ts`（92 行）の「変更前の権限」の読み取りも要らなくなる。
- GROWI 本体: Vault のためだけに足した `PageOperation.changedPageIds` と `renameFinished` のイベント、`PageUpdateEventExtras` の変更前の権限、`capturePreviousGrantState`（`apps/app/src/server/events/page.ts`）。page service がほかの用途で使っていないかは design で確かめる。
- vault-manager: `applyRenamePrefix`、`mergeTrees` などのフォルダの移動の処理（`vault-namespace-builder.ts` 808 行のうち 350 行ほど）、`mapPrefix()`。
- テスト: 上のコードを確かめているテストは、作り直すか消す。主なものは `rename-gate.integ.ts`（824 行）、`vault-dispatcher.spec.ts`（2,264 行）、`drift-detector.spec.ts`（1,083 行）、`server/index.spec.ts`（1,724 行）、`vault-namespace-builder.spec.ts`（1,154 行）、`growi-vault/__tests__/` の改名と権限変更の競合のテスト（`acl-change-during-rename.integ.ts` など）、page service 側の `rename-finished-event.integ.ts` と `page-operation-changed-page-ids.integ.ts`。

### 4. 進め方の選択肢

#### 案 A: 今の部品を広げる
- 今の `vault-namespace-builder.ts` に配置の反映の op を足し、ずれ検出と再同期と bootstrap を、それぞれ新しい op を出す形に直す。古い op は残す。
- ✅ 1 回の変更が小さい。
- ❌ 古い op と推し量りの仕組みが残り、要件 2.3・2.4（知らせの内容によらない）を作りとして守れない。消すつもりの部品に手を入れることになる。

#### 案 B: 新しい部品で置き換える
- `@growi/core` に新しい指示の型を置き、vault-manager に配置先の規則、配置先の一覧、配置の反映を新しく作る。古い op、推し量りの仕組み、フォルダの移動はまとめて消す。全件の突合を作り、bootstrap・ずれ検出・再同期をその上に載せ直す。
- ✅ 要件 2 を作りとして守れる。コードが全体で減る。「管理者が作り直すまで動かさない」と決めたので、古い作りとの共存が要らない。
- ❌ 一度に変わる範囲が広い（apps/app、vault-manager、`@growi/core`、GROWI 本体のイベント）。テストの作り直しが大きい。

#### 案 C: 段階を分ける
- 第 1 段で、配置先の規則と配置先の一覧と配置の反映を作り、知らせを新しい形にする。第 2 段で、全件の突合を作り、bootstrap・ずれ検出・再同期を載せ替える。最後に古い仕組みを消す。
- ✅ 途中で確かめながら進められる。
- ❌ 途中の段階では、古い仕組みと新しい仕組みが並ぶ。リリースは 1 回にまとめる必要がある（バージョンの判定と作り直しを 2 回求めないため）。

### 5. 規模と危険

- **規模: XL（2 週間以上）**。vault-manager の中心の処理、`@growi/core` の公開の型、apps/app の Vault の大半、GROWI 本体のイベントに及ぶ。テストの作り直しも大きい。
- **危険: 中〜高**。作りの考え方は Fable の評価で詰めてあり、成り立たなくする障害は見つかっていない（brief.md）。ただし、大きな改名の速さ、配置先の一覧と git の順序、同じ配置先の扱いは、design で決めて確かめるまで分からない。

### 6. design に持ち越す調べもの

- **Research Needed**: 大きな配下の改名（1 万ページ、10 万ページ）の配置の反映の時間。木の書き換え（`applyPatchesToTree`）を 1 回の走査にまとめる必要があるか。
- **Research Needed**: 知らせをまとめる場所（apps/app か、vault-manager が待っている知らせを合わせて読むか）と、`vault-instruction-watcher.ts` の 1 件ずつの前提との関係。
- **Research Needed**: 全件の突合 1 回の時間（10 万ページ）と、既定の間隔。今の更新日時によるずれ検出を残すか。
- **Research Needed**: 同じ配置先に当たるページのうち、どれの中身を置くか（ページ ID の小さいほうか、更新の新しいほうか）。
- **Research Needed**: 配下ごとの復元、グループ削除（公開にする・別グループへ移す）、配下ごとの複製、インポート、g2g の転送で、知らせを出す場所。page service にイベントを足すか、Vault が別の口から知るか。
- **Research Needed**: `@growi/core` のバージョンの上げ方。mcp-server と SDK がこの型を見ているか。
- **Research Needed**: vault-manager が `pages` を primary から読むこと（`MONGO_URI` に `readPreference` が付いた環境）。
- **Research Needed**: Prisma への移行で `pages` のコレクションや欄の名前が変わるか。今の `apps/app/prisma/schema.prisma` の `model pages` は同じコレクションを `@map` で元の名前のまま読んでいる。

---

## Design Discovery（2026-12-10）

### Summary
- **Feature**: growi-vault-page-placement
- **Discovery Scope**: Extension（既存の Vault の作りを大きく変える。外部の新しい依存は無い）
- **Key Findings**:
  - vault-manager は指示を全体で 1 列に 1 件ずつ処理し、ref を進めるときに比べて入れ替える仕組み（compare-and-swap）を持たない（`vault-instruction-watcher.ts` 152〜155 行のコメント）。配置の反映も、この 1 列の中で行えば、同じページを 2 つの処理が同時に書くことは起きない。
  - vault-manager が `vault_instructions` に書き込む前例は無く、モデルのコメントが「書くのは apps/app」と決めている（`models/vault-instruction.ts` 32 行）。全件の突合を少しずつ進めるために vault-manager が指示を書き足す形は、この取り決めを崩す。
  - #12510 後の `applyPatchesToTree` は、変わるディレクトリごとに 1 回だけ木を書くが、足すことと置き換えることしかできない。取り除きは `removeEntryFromTree` で 1 パスずつ根から書き直す。
  - 配下ごとの復元（`revertDeletedDescendants`）と配下ごとの複製（`copy-descendant-batch.ts` の `insertMany`）は、配下のページごとのイベントを出さない。出るのは `syncDescendantsUpdate` 1 件で、載るのは配下の起点のページ（v4 の複製では `{ path }` だけ）。
  - グループ削除の「公開にする」「別グループへ移す」は、書き換えの前に `Page.find` で対象のページを読み込んでいる（`service/page/index.ts` 2926〜2929 行）。ページ ID はその場で手に入る。イベントは出ていない。
  - インポートと g2g の転送は、`import.ts` の `doImport` で `pages` に直接書き込み、ページのイベントを出さない。どちらも `doImport` を通る。
  - `PageUpdateEventExtras` の変更前の権限は、#12480 以降、保存の条件（`expectedGrantForSave` → `savePageIfUnchanged`）にも使われており、Vault だけのものではない。`PageOperation.changedPageIds`、`renameFinished` イベント、`PageUpdateManyEventExtras` を読むのは Vault だけ。
  - vault-manager の squash は木の ID をそのまま使うので、ファイルの blob の ID は squash で変わらない。配置先の一覧に blob の ID を持っても、squash で古くならない。
  - `@growi/core/dist/interfaces/vault` を使うのは apps/app の growi-vault と vault-manager だけで、SDK や mcp-server は使っていない。
  - Elasticsearch の検索も page service のイベントを購読しているので、イベントを出す場所そのものは消せない。

### Research Log

#### vault-manager の処理の列と排他
- **Context**: 配置の反映と全件の突合を、どこで、どの順で走らせるか。
- **Sources Consulted**: `apps/growi-vault-manager/src/services/vault-instruction-watcher.ts`、`vault-instruction-processor.ts`、`vault-namespace-lock.ts`、`vault-maintenance-scheduler.ts`
- **Findings**: 指示は 1 本の promise の列で 1 件ずつ処理される。namespace ごとの排他（`withNamespaceLock`）は、主に squash と gc との競合を避けるためにあり、再入できない。squash は木の ID を変えずに root commit を作り直す。`retry-until-success` の指示は、成功するまで列全体を止める。
- **Implications**: 配置の反映は、同じページについて「読んでから書くまで」が他の配置の反映と重ならないことが前提になる。全件の突合も同じ列で、ほかの指示と交互に少しずつ進める。

#### ページの変更のイベント
- **Context**: 要件 3 の操作を、どのイベントで知るか。
- **Sources Consulted**: `apps/app/src/server/service/page/index.ts`、`server/events/page.ts`、`service/page/duplicate/`、`service/user-group.ts`、`service/import/import.ts`、`features/growi-vault/server/index.ts`
- **Findings**: 1 ページの操作（作成、更新、削除、完全削除、復元、改名、権限の変更）と、配下の改名（`updateMany`、バッチごと）、配下の削除（`syncDescendantsDelete`）、配下の権限の変更（`descendantsGrantChanged`）は、ページ ID を載せたイベントがある。配下ごとの復元と複製は `syncDescendantsUpdate`（起点のページだけ）。グループ削除の書き換えとインポートはイベントが無い。
- **Implications**: 知らせは「ページ ID の一覧」と「配下の範囲（パス）」の 2 形が要る。グループ削除とインポートには、page service と import service に知らせの元になるイベントを足す。

### Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| 案 1: 適用する時点の DB を vault-manager が読む | 知らせはページ ID だけ。vault-manager が `pages` を読み、配置先の一覧と比べて反映する | 順番・隙間・古い知らせが作りとして効かなくなる。apps/app の推し量りが消える | vault-manager が `pages` の形を知る。大きな改名がページ数に比例する | 採用（brief.md） |
| 案 2: apps/app が配置先を計算し時刻の印を付ける | 指示に DB を読んだ時刻を付け、古い指示を捨てる | vault-manager が GROWI の知識を持たない | 計算と印が apps/app に残る。完全削除が別扱い | 不採用 |
| 案 3: ページ ID での取り除きだけ足す | `remove` と `upsert` をページ ID で広げる | 変更が小さい | 古い `upsert` が正しいファイルを消す筋が生まれる | 不採用 |

## Design Decisions（page-placement）

### Decision P1: 全件の突合は、vault-manager の処理の列に「突合の続き」を差し込んで進める（下の Decision Updates で改めた）
- **Context**: 全件の突合（要件 6）は、10 万ページ規模では長くかかる。そのあいだもほかのページの変更を反映する（要件 6.4）。
- **Alternatives Considered**:
  1. vault-manager が続きの指示を `vault_instructions` に書き足す
  2. 突合を別のループで走らせ、namespace ごとの排他だけで守る
  3. 突合の進み具合を vault-manager の持つ集まりに保存し、同じ 1 本の処理の列に、vault-manager の中だけの「続き」を差し込む
- **Selected Approach**: 3。`reconcile` の指示は「突合を始める」だけを意味し、vault-manager は突合の記録（`vault_reconcile_runs`）を作って最初の区切りを列に積む。1 区切り（既定 500 ページ）を反映したら、次の区切りを列の最後に積む。起動時には、終わっていない突合を記録から列に積み直す。
- **Rationale**: 1 は「指示を書くのは apps/app」という取り決めを崩す。2 は、同じページを 2 つの処理が別の時点の DB で読んで書けるので、古い判定で書く問題が戻る（namespace ごとの排他は、複数の namespace にまたがる配置の反映を守れない）。3 は、すべての配置の反映が 1 列に並ぶ今の前提を保ったまま、ほかの指示と交互に進められ、進み具合は記録に残るので再起動に強い。
- **Trade-offs**: 突合の区切りのあいだに、ほかの指示が割り込む。突合の 1 区切りが、ほかの指示を区切りの時間だけ待たせる。
- **Follow-up**: 1 区切りの時間を 10 万ページで測り、区切りの大きさを決める。

### Decision P2: 配置先の一覧はページ ID を鍵にし、「先に足す → git を書く → 確定する」で更新する（下の Decision Updates で改めた）
- **Context**: 要件 2.6・2.8。ページがどの配置先にあるかを、途中で止まっても取りこぼさずに把握する。
- **Selected Approach**: `vault_page_placements` に 1 ページ 1 文書（`_id` はページ ID）を置き、確定した配置先の集まり（namespace、ファイルのパス、リビジョンの ID、blob の ID）と、書きかけの配置先の集まりを持つ。反映の前に書きかけの側へ新しい配置先を足し、namespace ごとに commit し、最後に確定の側を新しい集まりに置き換えて書きかけを空にする。書きかけが残った文書は、次の反映で確定の側と合わせて取り除きの対象にする。
- **Rationale**: 書きかけを先に残せば、git に書いたのに一覧に無いファイルが生まれない。`NamespaceStateNotRecordedError` と同じ考え方。
- **Trade-offs**: 1 回の反映で、一覧への書き込みが 2 回になる。

### Decision P3: 同じ配置先を複数のページが主張するときは、いちばん古いページ（ID が最小）の中身を置く
- **Context**: 要件 4。`pages.path` に一意の制約は無く、パスの変換で `_` を付ける規則（Windows の予約名、`.git`）でも重なる。
- **Selected Approach**: 配置先から主張しているページを一覧で引き、ページ ID（ObjectId）が最小のページの中身を置く。主張するページが 0 になったときだけファイルを取り除く。
- **Rationale**: 主張するページの集まりだけで決まり、反映の順番によらない（要件 4.4）。ページ ID は変わらないので、選ばれるページが揺れない。
- **Trade-offs**: 「新しく作ったほう」を選びたい場面とは合わない。重なること自体がまれなので、決まった規則であることを優先した。

### Decision P4: フォルダの移動（`rename-prefix`）を消し、大きな改名もページごとの配置の反映にする
- **Context**: brief の決定。フォルダの移動は「DB で動いたページ」ではなく「git でそのフォルダの下にあるもの全部」を動かす。
- **Selected Approach**: 改名はバッチごとの知らせ（ページ ID の一覧）で、ページごとに反映する。配置先の一覧に blob の ID を持ち、リビジョンが変わっていないページは本文を読み直さずに木の付け替えだけを行う。木の書き込み（`applyPatchesToTree`）を取り除きにも広げ、1 回の反映で変わるディレクトリを 1 度だけ書く。
- **Trade-offs**: 反映の時間がページ数に比例する。要件では数値を約束しない（要件の判断）。1 万ページの改名の時間は、実装の最初に測る。

### Decision P5: 失敗の扱いは「成功するまで再試行」と「ページの側の理由は配置先なし」に分ける（下の Decision Updates で改めた）
- **Context**: 要件 5。
- **Selected Approach**: `place-pages` と `reconcile` の指示、突合の区切りは、成功するまで再試行する（取り除きを諦めない）。リビジョンが見つからないなど、ページの側の理由で置けないページは、配置先なしとして反映する。再試行が続いているあいだ、vault-manager は今の再試行の状態（指示の種類、回数、最後の失敗、始まった時刻）を `vault_sync_state` の vault-manager の欄に書き、管理画面と `/health` で見えるようにする。
- **Trade-offs**: git やディスクの障害が続くと、列全体が止まる。止まっていることは見える。

### Decision P6: 配置先の一覧の形式のバージョンで、作り直すまで Vault を止める（下の Decision Updates で改めた）
- **Context**: 要件 9。
- **Selected Approach**: `@growi/core` に形式のバージョンの定数を置く。vault-manager は起動時に、自分が扱う形式のバージョンを `vault_sync_state` に書く。`reset-all` を反映し終えたら、Vault の中身の形式のバージョンを書く。Vault の中身の形式が自分の形式と違うあいだ、vault-manager は `place-pages` と `reconcile` を何もせず処理済みにし（作り直しの全件の突合で反映されるため）、ビューの合成を断る。apps/app は、2 つのバージョンが自分の形式と一致し、bootstrap が終わっているときだけ clone を受け付け、そうでなければ管理画面に「作り直しが必要」または「バージョンの不一致」を出す。
- **Rationale**: 運用の約束ではなく作りで止める。古い vault-manager はバージョンを書かないので、不一致として扱える。

### Decision P7: namespace は vault-manager の中だけの概念にし、ビューの合成は読む人の情報を受け取る
- **Context**: brief の決定。
- **Selected Approach**: ビューの合成の受け渡しを `{ userId, groupIds }` に変え、vault-manager が読める namespace を求める。グループの所属を引くのは apps/app のまま。
- **Rationale**: apps/app から namespace の名前の付け方が消える。vault-manager は namespace の文字列を外から受け取らなくなる（今は検証していない）。

### Decision P8: apps/app の知らせは薄くし、まとめ書きのタイマーを持たない
- **Selected Approach**: イベント 1 件につき知らせを 1 件書く。ページ ID の多いイベント（配下の改名のバッチなど）は 1,000 件ずつに分ける。書き込みは 1 回だけやり直し、失敗はログに残して全件の突合に任せる。
- **Rationale**: 知らせの順番に意味が無いので、まとめ書きのタイマーで順番を守る理由が消えた。vault-manager 側で 1 件ずつの commit が多すぎると分かったら、待っている知らせを合わせて読む形を後で足す。

### Decision P9: 配下ごとの復元と複製は「配下の範囲」の知らせにする
- **Selected Approach**: 配下ごとの復元と複製のあとに、page service が新しいイベント `descendantsWrittenInBulk(rootPath)` を出し、Vault は起点のページのパスの配下を対象にした `reconcile`（範囲は配下、上限なし、起動元は system）を出す。
- **Rationale**: 配下のページごとのイベントを足すより、範囲の突合の方が変更が小さい。既存の `syncDescendantsUpdate` は配下の改名・削除・権限の変更のあとにも出るので、これを使うと大きな改名を 2 回反映することになる。v4 の複製は起点の ID を持たないので、パスを運ぶ。

### Decision P10: グループ削除の書き換えとインポートには、page service と import service に知らせの元を足す
- **Selected Approach**: `handlePrivatePagesForGroupsToDelete` の「公開にする」「別グループへ移す」のあとに、書き換えたページ（読み込み済みの配列）の ID を載せたイベントを出す。インポートは `doImport` で `pages` を取り込んだあとにイベントを出し、Vault は全件の突合を求める。
- **Rationale**: どちらも ID が手元にあるか、全体が変わるかなので、知らせの元を 1 か所ずつ足せば足りる。

### Decision P11: 更新日時によるずれ検出をやめ、定期の全件の突合に置き換える
- **Selected Approach**: `drift-detector.ts` を、設定の間隔（既定 1 日）で `reconcile`（範囲は全体）を出すだけのものに置き換える。
- **Rationale**: 全件の突合は、更新日時で拾えないずれ（権限だけの変更、完全削除、改名）も直す。2 つの仕組みを並べる理由が無い。知らせの失敗から直るまでの時間は間隔に依存するが、要件で時間を約束しないと決めた。

### Decision P12: bootstrap は `reset-all` と全体の `reconcile` にし、待つのは突合の記録
- **Selected Approach**: bootstrap の runner は、`reset-all` と `reconcile`（範囲は全体）を出し、突合の ID を `vault_sync_state` に保存して、突合の記録が終わるのを待つ。apps/app はページを読まない。
- **Rationale**: ページを読み進める再開位置、途中の指示の諦め、再起動での読み直し（GitHub issue #12494 の bootstrap の項目のうち 4 件）が、作りとして無くなる。状態の管理（`running` のまま残る、`stop()` が止めない、ローリング更新で待ちのまま止まる）は、この spec の後も残る。

### Decision P13: Vault のためだけに GROWI 本体に足したものを消し、権限の衝突の防止は残す
- **Selected Approach**: `PageOperation.changedPageIds`、`renameFinished` イベント、`PageUpdateManyEventExtras` を消す。`PageUpdateEventExtras` の変更前の権限は、保存の条件として使われているので残し、Vault の購読だけを外す。
- **Rationale**: 推し量りの仕組みのためだけにあったものを残すと、読み手を誤らせる。

### Decision P14: 一般の利用者の再同期は、起点の確認だけ権限で行い、反映は権限によらない
- **Selected Approach**: 起点のページは、#12512 と同じく再同期できるページの判定で探す（読めない起点は存在しない起点と同じ応答）。反映（vault-manager の突合）は、範囲の中のページと、範囲の中に配置先があるページの両方を、権限によらず対象にする。一般の利用者への応答から `descendantCount` を外す。
- **Rationale**: 要件 8.2・8.6。反映は DB の記録に合わせるだけなので、起動した人が読める範囲は広がらない。

## Synthesis Outcomes
- **Generalization**: 作り直し、定期の全件の突合、手動の再同期、配下ごとの復元・複製、インポートは、どれも「範囲を決めて、その範囲のページと、その範囲に配置先があるページの配置を反映する」ことの変形なので、1 つの突合（範囲は全体か配下）で扱う。ページの変更の知らせは、ページ ID の一覧の配置の反映で扱う。
- **Build vs. Adopt**: 新しいライブラリは使わない。木の読み書きは #12510 の部品（`git cat-file` での読み取り、isomorphic-git での書き込み）をそのまま使う。
- **Simplification**: apps/app のまとめ書きのタイマー、rename gate、パスの読み替え、ページの保留と引き継ぎ、namespace の和からの取り除き、フォルダの移動、更新日時によるずれ検出を作らない（消す）。再同期の orchestrator（apps/app でページを読んで書く）も消し、突合の指示を出すだけにする。

## Risks & Mitigations
- 大きな改名の反映が遅い — 実装の最初に 1 万ページで測り、遅ければ木の書き込みをまとめる。
- 全件の突合が長く、区切りのあいだにも列を待たせる — 区切りの大きさを設定にし、10 万ページで測る。
- `retry-until-success` が列全体を止める — 再試行の状態を管理画面と `/health` に出す。
- 形式のバージョンの判定を誤ると、作り直したのに clone できない — 結合テストで、古いバージョンの Vault からの作り直しの流れを通す。

## Decision Updates after /simplify（2026-12-10）

design を、再利用・簡素化・無駄な処理・直す深さの 4 つの観点で見直し、次のとおり改めた。改める前の Decision は上に残す（経緯の記録）。design.md は改めた後の形だけを書く。

- **P1 を改める**: 突合の続きは、vault-manager の中だけの作業の種類を足さず、`reconcile` / `rebuild` の指示そのものを、突合が終わるまで処理済みにせずに列の最後に積み直す。再起動のあとは、今の起動時の drain が未処理の指示として拾う。作業の種類の union、起動時の積み直しの処理、終わっていない記録の検索が要らなくなる。進み具合の記録（`vault_reconcile_runs`）は、apps/app が 30 日の履歴と最後の全件の突合を読むために残す（指示の文書は処理済みから 24 時間で消えるため、そこに持たせない）。
- **P2 を改める**: 配置先の一覧の欄を、確定と書きかけの 2 つから `targets` 1 つにする。git の前に「古い配置先と新しい配置先の和」に広げ、commit のあとで新しい配置先に狭める。索引が 1 つの欄にだけ張れば、書きかけの配置先も主張の検索と範囲の突合に見える。リビジョンと blob の ID は配置先ごとでなくページに 1 つ持つ。ページのパス（最後に置いたとき）を持ち、配下の範囲の突合を `pages` と同じ前方一致で引く（`mapPrefix` が要らなくなる）。読み書きは 1 回の反映でまとめる（`bulkWrite`）。
- **P6 を改める**: vault-manager が扱う形式のバージョンは DB に残さず、`/health` で返し、ビューの合成の要求に apps/app が期待する形式のバージョンを載せて vault-manager が比べる（違えば 409）。DB に残すと、古い vault-manager に戻したときに前の値が残り、不一致を見逃す。中身の形式のバージョンは今までどおり作り直しで書く。形式の判定はプロセスの中に持ち、指示ごとに DB を読まない。
- **P9・P10 を改める**: page service に足すイベントを `pagesWrittenInBulk`（`{ pageIds }` か `{ subtreePath }`）1 つにし、配下の権限の一括変更（`descendantsGrantChanged` を置き換える。購読者は Vault だけ）、グループ削除の書き換え、配下ごとの復元・複製の 4 か所から出す。インポートのイベント（`pagesImported`）は足さない。インポートと g2g の転送は要件 3 の操作に含まれないので、定期の全件の突合で反映する。
- **P12 を改める**: `reset-all` と全体の `reconcile` を、`rebuild` の指示 1 つにまとめる。消す手順は突合の最初の区切りの前に 1 度だけ行い（記録の `wiped`）、2 つの指示の順序に頼らない。
- **新規 P15**: 手動の再同期の同時数の制限は、in-memory の枠をやめ、受け付けの時点で、終わっていない突合（受け付けの記録の runId の突合が無いか `running`）を DB から数える。orchestrator が消えると apps/app で走る作業が無くなるので、枠が守る対象が無くなる。DB で数えれば、apps/app の再起動や複数台で数え方が変わらない。
- **新規 P16**: 指示は起動した人（利用者、管理者か）を運ばない。反映は起動した人によらない（要件 8.2）ので、vault-manager に分岐を書く余地を残さない。誰が起動したかは apps/app の `vault_reconcile_log` にある。手動の再同期の 1 ページの範囲（`{ kind: 'page' }`）を範囲の種類に足す。失敗の理由は判別できる union（`limit-exceeded` / `rebuild-required` / `error`）にし、エラーの文と同じ欄で運ばない。
- **新規 P17**: 移す部品は書き直さずに移す。`writeWithRetry` / `writeInstruction`（vault-dispatcher から vault-instruction-writer へ）、`derivePageNamespaces` と namespace の並べ方（vault-namespace-mapper から placement-rule / reader-namespaces へ）は、テストごと移し、移したテストで同じ結果を確かめる。namespace の規則が黙って変わることは、この spec が防ぐ漏れそのものになる。
- **新規 P18**: 再試行の状態（`applyRetry`）は、今のログと同じ間引き（1 回目と 20 回ごと）で書く。再試行のたびに DB に書かない。
- **/kiro-validate-design の指摘で改める（2026-12-10）**:
  - P5: 失敗した指示を列の先頭で再試行し続けず、待ってから列の最後へ積み直す。`rebuild` は前の未処理の指示を `supersedeUnprocessedBefore` で処理済みにする。毎回失敗する指示が 1 件あると、列全体と作り直しまで止まるため。
  - P15: 作り直しで終わった突合の記録を消さない。「終わっていない」は「突合の記録が running か、runId の指示が処理待ち」とする。記録を消すと、受け付けの記録（30 日残る）が未完了に数えられ、作り直しのあと再同期を受け付けなくなるため。
  - P2: 配置先の一覧に `revisionId` を持たせ、本文を読み直すかを決める。ほかのページの中身を置くときは、一覧の `blobOid` を信用せず本文を読み直す（参照されていない blob は gc の `--prune=2.weeks.ago` で消えうる）。
- **見送った指摘**: 待っている `place-pages` の指示をまとめて 1 回で反映すること（同じページを短い間に何度も編集すると、その数だけ commit になる。今の `upsert` も同じなので、悪くなってはいない。測って必要なら足す）、作り直しの commit をまとめること（squash で履歴は短くなる。計測で commit の数も測る）、ID を読む読み取りを secondary にすること（判定の正しさと引き換えになる）、bootstrap の待ちを change stream にすること（ポーリングの負担は小さい）。
- **要件の判断（2026-12-10、ユーザーが決定）**: 手動の再同期の上限の判定は読めない配下も数えるので、受け付けられたか断られたかで、読めないページが上限を超えるほどあることが一般の利用者に分かる（要件 8.4 と 8.6 の食い違い）。GROWI のページツリーのバッジが同じ情報をすでに見せているので、要件 8.6 にこの違いを例外として書き足して受け入れた。

## Decision Updates during implementation（2026-12-10）

実装とタスクごとのレビューで見つかったことから、次のとおり決めた。design.md は決めた後の形だけを書く。

- **新規 P19（2.2 のレビュー）**: 配置先の一覧の `blobOid` を「最後の反映が narrow まで終わり、配置先の git にその blob がある」ことの印にする。`widen` は既にある文書の `blobOid` を null にし（`revisionId` は残す）、足す配置先が空のページでも null にする。Placer は、いまのリビジョンが一覧と違うか `blobOid` が null のページの本文を読み直す。
  - **Context**: 広げたあと狭める前に止まると（プロセスが落ちなくても、git の一時的な失敗や narrow の失敗で起きる）、同じリビジョンの改名・権限で配置先が増える場合・ゴミ箱に入れて取り除いたあと復元した場合に、一覧が望む状態と同じに見え、計画が「変わらない」と判断して、新しい配置先にファイルが書かれないまま確定する。一覧の文書には、確定した配置先と書きかけの配置先を区別する情報が無いので、計画だけでは直せない。
  - **Trade-offs**: 再試行のときは、ページの全配置先を書き直す（同じ blob なら木は変わらない）。
- **新規 P20（2.2・2.5 のレビュー）**: 内容の分からない主張ページは、同じ配置先の持ち主にならず、ファイルを残す側にも数えない。ほかのページの記録の主張を中身の分かる主張として数えるのは、記録に `blobOid` とリビジョンがあり、DB の今の記録をそのページについて解くと、記録と同じリビジョンになり、記録の配置先がすべて解いた配置先に含まれるあいだだけ（記録にはフォルダに負けた配置先が入らないので、完全な一致を求めると、そのページがいつまでも内容の分からない主張になる）。それ以外（反映の途中で止まったもの、DB で権限やパスが変わったのにまだ反映していないもの）は内容の分からない主張として扱う。記録だけを見ると、DB で権限を外したページの本文が、知らせの順番しだいで読めてはいけない namespace に書かれる（要件 2.2、2.3）。そのページ自身の再試行で書き直されるまで、ファイルが一時的に取り除かれうる（要件 4.2 の一時的な破れ）ことを受け入れる。例外を投げると、ほかのページの取り除きを含むバッチ全体が止まる（要件 5.2）。
- **新規 P21（2.3 のレビュー）**: ファイルとフォルダの名前の重なり（ページ `/A` の `A.md` と、ページ `/A.md/B` のフォルダ `A.md/`）は、配置の計画で「フォルダが勝つ」と決める。ファイル `T` は、同じ namespace で `T/` の下に主張が 1 つも無いときだけ置く。
  - **Context**: パスの変換の規則は変えられない（要件 1.2、10.1）ので、重なりは起こりうる。git の木には同じ名前のファイルとフォルダを置けない。木の書き込みは、重なる入力を受けたら何も書かずに例外を投げる（一覧と木がずれないための守り）。計画が重なる入力を出すと、その指示は永遠に再試行され、作り直しも終わらない（要件 7.2）。
  - **Selected Approach**: 計画は、`T/` の下の主張（ほかのページの一覧の配置先。`blobOid` が null のものも、git にファイルがありうるので数える。同じバッチで外れるページは数えない）があれば、ファイル `T` の主張を無いものとして扱う。Placer は、望む配置先の祖先のパスに配置先を持つページ（`{targets.namespace, targets.filePath}` の完全一致）を同じバッチに入れて置き直し、望むファイルの配置先ごとに `T/` の下の主張を前方一致で引いて計画に渡す。一覧には置いた配置先だけを記録する（「置いていない」という印は持たない）。
  - **Rationale**: 「フォルダが勝つ」なら外れるのはファイル 1 つで済む（ページ ID で決めると、フォルダの下の何千ページを外しうる）。いちばん深い主張は必ず置かれるので、「`T/` の下に主張がある」は「フォルダがある」と一致し、反映の順番によらない。一覧には置いた配置先だけがあるので、木と一覧が一致し続ける。
  - **Trade-offs**: フォルダがあるあいだ、`/A` はその namespace に無い。フォルダが空になったあと、`/A` の次の反映か、次の定期の全件の突合（一覧に `T` が無く望む配置先にあるので、計画が書く）で置かれる。ページの側の理由（要件 5.2）として扱う。前の作りは「後から来たほうが勝つ」で、要件 10.2 が比べる正しい結果は無い。
  - 木の書き込みの例外は、この規則のもとでは「一覧が知らないファイルが git にある」不具合のときにしか出ないので、3.2 では error のログに出す。
- **新規 P22（2.3 のレビュー）**: 古い `reset-all` は中身の形式のバージョンを書かない。書くのは `rebuild` の消す手順（`wipeVault`）だけ。古い bootstrap は `reset-all` のあとに一覧に記録しない `bulk-upsert` を出すので、`reset-all` が書くと、一覧の知らない中身を「作り直しは要らない」と判定してしまう（要件 9.1）。

## Measurements（2026-12-11）

タスク 3.4 の測定。大きな改名、作り直し、全件の突合に、どれだけ時間がかかるかを測った。

### 測った条件

- 環境: devcontainer の 1 台。CPU 16 コア、メモリ 31 GB、Node v24.22.2、MongoDB 8.2.7（同じ devcontainer の `mongo`、レプリカセット `rs0`、データベース名は使い捨て）、git の bare リポジトリは `/tmp` 配下。測定の前後に他の重い処理は走らせていない。
- 測り方: 実際の vault-manager を同じプロセスで起動した（`startServer`。change stream の watcher、1 本の処理の列、requeue を含む）。指示は `vault_instructions` に直接書いた。apps/app は動かしていない。時間は、指示を書いてから `processedAt` が付くまでの実時間。commit の数は、リポジトリの `git rev-list --count --all`。
- ページの形: 本文は 1 ページ約 2 KB（ページごとに違う内容）。パスの深さは 3〜5 段（例: `/bench-old/area-3/sec-13/sub-33/page-N`）。権限は公開 50%、1 グループ 25%、2 グループ 10%、自分だけ 10%（利用者 10 人）、リンクを知っている人だけ 5%。グループは 20 個。namespace は 13 個になった（`public`、`restricted-link`、グループ 20 個のうち使われたもの、`user-*-only-me`）。ページは 1 万件か 10 万件で、そのうち 1 万件が改名する配下 `/bench-old`、残りは `/bench-other`。ほかに、改名の待ち時間を測るための 1 ページ（`/bench-marker/m`、グループ権限）を足した（ページ数は 10001、100001 になる）。
- 改名の測り方: 先に作り直しで全ページを置く。次に DB で 1 万ページの `path` を `/bench-old` から `/bench-new` へ書き換える。そのあと、500 ページずつのページ ID の知らせ（`place-pages`）20 件を一度に書き、その直後に、別の 1 ページだけの `place-pages`（待ち時間を測る「ほかの指示」）を 1 件書く。「待ち時間」は、この 1 件を書いてから処理済みになるまでの時間。
- 区切りの時間: 作り直しと突合の 1 区切り（500 ページ）を 1 回処理するのにかかる時間（実行の記録の `afterId` が進む間隔）。1 区切りのあいだ、処理の列はほかの指示を待たせる。

### 結果 1: 今の実装のまま測った値

| 測ったもの | ページ数 | 全体の時間 | commit の数 | 区切り 1 回の時間（平均 / 最大） |
|---|---|---|---|---|
| 作り直し（rebuild） | 1 万 | 24 秒 | 261 | 1.1 秒 / 2.1 秒 |
| 全件の突合（すべて置き済み、変更なし） | 1 万 | 37 秒 | 0 | 1.7 秒 / 1.9 秒 |
| 全件の突合（1000 ページの権限を変えたあと） | 1 万 | 42 秒 | 26 | 2.0 秒 / 3.6 秒 |
| 1 万ページの配下の改名（500 ページ × 20 件） | 1 万 | 52 秒 | 238 | 1 件 2.5 秒 / 3.7 秒 |
| ↑ 改名の直後に書いた別の指示の待ち時間 | 1 万 | 52 秒 | 1 | - |
| 作り直し（rebuild） | 10 万 | 2649 秒（44 分） | 2601 | 13.2 秒 / 31.3 秒 |
| 全件の突合（すべて置き済み、変更なし） | 10 万 | 途中で止めた（下を参照） | 0 | 約 24〜29 秒 |
| 1 万ページの配下の改名（10 万ページの Vault の中で） | 10 万 | 542 秒（9 分） | 262 | 1 件 26.8 秒 / 33.3 秒 |
| ↑ 改名の直後に書いた別の指示の待ち時間 | 10 万 | 542 秒（9 分） | 1 | - |

10 万ページの全件の突合（置き済み）は、最後まで走らせると 1 時間半ほどかかる見込みなので、1 区切りの時間（上記）を測って止めた。

### 原因: 前方一致の正規表現が、インデックスの範囲に使われていない

10 万ページで遅い区間の内訳を、区切りの中の処理ごとに測ると、ほぼすべて（1 区切り 24〜29 秒のうち 23〜29 秒）が `VaultPagePlacementModel.findUnderFolders` の 1 回の呼び出しだった（ほかの読み書きは合わせて 50 ミリ秒ほど）。

- このクエリは、配置先ごとに `filePath` が `^<そのファイルのパス>/` で始まる記録を探す。正規表現のエスケープに `escapeStringForMongoRegex` を使っており、これは `-` を `\x2d` に変える。MongoDB は、正規表現の先頭から、`\` のあとに英数字が続くエスケープ（`\x2d` など）の手前までしか、固定の前方一致の文字列として索引に使わない（2026-12-11 に手元の MongoDB 8.2 で確かめた。`.` や `(` のエスケープ、空白、`_`、日本語は最後まで使える）。この計測のパスは `bench-old/…` と `bench-other/…` で、`-` の手前の `bench` が全ページに当たるため、`targets.namespace` と `targets.filePath` のインデックスを namespace の中で端から端まで読んだ（いちばん悪い形）。
- 同じ 60 個の配置先で、`explain` した結果は次のとおり。`-` を変えないエスケープでは、読んだインデックスのキーは 118 個、5 ミリ秒。`escapeStringForMongoRegex` では、キーは 1,650,060 個、4,213 ミリ秒。
- 読むキーの数は、同じ namespace に置かれたファイルの数（ページ数）に比例し、1 区切りの中の配置先の数（500 ページ × 約 1.1）にも比例する。1 万ページでは 1 区切りが約 1.7 秒、10 万ページでは約 24〜29 秒と、ページ数の増え方より速く遅くなった。全体の時間は、ページ数のほぼ 2 乗で伸びる。
- パスにハイフンが無ければ起きない。GROWI のページ名にハイフンは普通に使われるので、実際の Wiki でも起きる。

### 結果 2: 上の呼び出しだけ、`-` を変えないエスケープに置き換えて測った値

測定用スクリプトの中だけで `findUnderFolders` を、`-` を `\x2d` にしないエスケープ（`escape-string-regexp` v5 以前と同じ）に差し替えた。本番のコードは変えていない。ほかの処理、データ、手順は結果 1 と同じ。

| 測ったもの | ページ数 | 全体の時間 | commit の数 | 区切り 1 回の時間（平均 / 最大） |
|---|---|---|---|---|
| 作り直し（rebuild） | 1 万 | 8.5 秒 | 261 | 0.40 秒 / 0.57 秒 |
| 全件の突合（すべて置き済み、変更なし） | 1 万 | 1.3 秒 | 0 | 0.06 秒 / 0.07 秒 |
| 全件の突合（1000 ページの権限を変えたあと） | 1 万 | 2.0 秒 | 26 | 0.10 秒 / 0.45 秒 |
| 1 万ページの配下の改名（500 ページ × 20 件） | 1 万 | 10.2 秒 | 238 | 1 件 0.50 秒 / 0.69 秒 |
| ↑ 改名の直後に書いた別の指示の待ち時間 | 1 万 | 10.0 秒 | 1 | - |
| 改名のあとの全件の突合（変更なし） | 1 万 | 0.9 秒 | 0 | 0.04 秒 / 0.05 秒 |
| 作り直し（rebuild） | 10 万 | 87 秒 | 2601 | 0.43 秒 / 0.57 秒 |
| 全件の突合（すべて置き済み、変更なし） | 10 万 | 9.3 秒 | 0 | 0.05 秒 / 0.07 秒 |
| 全件の突合（1000 ページの権限を変えたあと） | 10 万 | 9.8 秒 | 26 | 0.05 秒 / 0.28 秒 |
| 1 万ページの配下の改名（10 万ページの Vault の中で） | 10 万 | 8.8 秒 | 238 | 1 件 0.44 秒 / 0.49 秒 |
| ↑ 改名の直後に書いた別の指示の待ち時間 | 10 万 | 8.6 秒 | 1 | - |
| 改名のあとの全件の突合（変更なし） | 10 万 | 9.8 秒 | 0 | 0.05 秒 / 0.08 秒 |

- 区切り 1 回の時間は、ページ数が 1 万から 10 万に増えても変わらない（作り直し 0.40 → 0.43 秒、突合 0.06 → 0.05 秒）。全体の時間はページ数に比例する。
- 改名の commit の数は、1 万ページ（238）も 10 万ページの Vault の中（238）も同じで、1 件の `place-pages` が namespace ごとに 1 commit になっている（1 件あたり 12 前後）。木の書き込みのまとめ方は、この規模では時間を左右していない。
- 改名後の全件の突合が commit 0 で終わったので、改名で反映した結果は DB の記録と一致している。

### 結果 3: `@growi/core` の直し（#12531）を取り込んだあとの値

#12531 で `escapeStringForMongoRegex` が `-` を変えなくなったので、測定用スクリプトの差し替えをやめ、本番のコードのまま測り直した（2026-12-11）。データと手順は結果 1・2 と同じ。

| 測ったもの | ページ数 | 全体の時間 | commit の数 | 区切り 1 回の時間（平均 / 最大） |
|---|---|---|---|---|
| 作り直し（rebuild） | 1 万 | 7.9 秒 | 261 | 0.36 秒 / 0.54 秒 |
| 全件の突合（すべて置き済み、変更なし） | 1 万 | 0.9 秒 | 0 | 0.04 秒 / 0.05 秒 |
| 全件の突合（1000 ページの権限を変えたあと） | 1 万 | 1.4 秒 | 26 | 0.07 秒 / 0.29 秒 |
| 1 万ページの配下の改名（500 ページ × 20 件） | 1 万 | 8.6 秒 | 238 | 1 件 0.42 秒 / 0.50 秒 |
| ↑ 改名の直後に書いた別の指示の待ち時間 | 1 万 | 8.4 秒 | 1 | - |
| 改名のあとの全件の突合（変更なし） | 1 万 | 0.9 秒 | 0 | 0.04 秒 / 0.06 秒 |
| 作り直し（rebuild） | 10 万 | 88 秒 | 2601 | 0.44 秒 / 0.54 秒 |
| 全件の突合（すべて置き済み、変更なし） | 10 万 | 9.3 秒 | 0 | 0.05 秒 / 0.07 秒 |
| 全件の突合（1000 ページの権限を変えたあと） | 10 万 | 9.8 秒 | 26 | 0.05 秒 / 0.29 秒 |
| 1 万ページの配下の改名（10 万ページの Vault の中で） | 10 万 | 8.7 秒 | 238 | 1 件 0.43 秒 / 0.51 秒 |
| ↑ 改名の直後に書いた別の指示の待ち時間 | 10 万 | 8.5 秒 | 1 | - |
| 改名のあとの全件の突合（変更なし） | 10 万 | 9.3 秒 | 0 | 0.05 秒 / 0.07 秒 |

- 結果 2 とほぼ同じ値になった。区切り 1 回の時間はページ数によらず 0.5 秒前後で、全体の時間はページ数に比例する。
- 改名のあとの全件の突合は、どちらの規模でも commit 0 で終わった。

### 判断の材料

- 1 万ページの改名が、ほかの指示を 5 分より長く待たせるか。
  - 今の実装のまま: 1 万ページの Vault では待たせない（52 秒）。10 万ページの Vault では待たせる（542 秒、約 9 分）。原因は木の書き込みではなく、上の `findUnderFolders` の正規表現。
  - 正規表現を直したあと（結果 3、本番のコード）: 1 万ページの Vault でも 10 万ページの Vault でも、10 秒以内。
- 木の書き込みをまとめる見直しは、この測定では必要と言えない。正規表現を直したあとは、改名の 1 万ページが 10 秒以内に終わり、ほかの指示の待ち時間もその範囲に収まるため。ただし、直す前の遅さは木の書き込みが原因ではないことを、区切りの中の処理ごとの時間（上の「原因」）で確かめただけで、木の書き込みだけを取り出した測定はしていない。`findUnderFolders` の前方一致を、インデックスが使えるようにする直しが要るかどうかは、この測定の外で決める。
- 区切りの大きさ（500）: 直したあとの区切り 1 回は 0.5 秒以下（10 万ページでも同じ）。区切りを大きくしなくても、ほかの指示を待たせる時間は 1 秒未満。今の実装のままだと、10 万ページでは 1 回 30 秒ほどになる。
- 同じ前方一致の書き方（`escapeStringForMongoRegex` の結果を `^` の後ろに付ける）を使っている、ほかの検索（範囲の指定の `scopePathFilter`、`pages` の `path` の検索など）も、`-` を含む範囲では、最初の `-` の手前までしかインデックスの範囲を絞れない。`escapeStringForMongoRegex` は、GROWI が `escape-string-regexp` を v5 に上げた 2021-07（v4.3.3）から `-` を `\x2d` に変えており、apps/app の前方一致にも同じ形がある。この spec では直さず、`@growi/core` の関数を別の PR（#12531）で直した（2026-12-11、ユーザーが決定）。取り込んだあとの値は結果 3。この測定では、全件（`all`）の範囲しか使っていないので、範囲を指定した突合の速さは測っていない。
- **P15 の補足（5.4 のレビュー）**: 同時数は、受け付けの時点で数えてから指示と記録を書くので、同じ利用者の要求が並行して届くと、両方が上限の確認を通りうる（ゆるい上限）。前のプロセスの中の枠も複数台では守れておらず、vault-manager は指示を 1 件ずつ処理し、各突合は `maxPages` で抑えられるので、排他の仕組みは足さない。

## Decision Updates at spec handover（2026-12-11、タスク 8）

growi-vault-manager・growi-vault-gateway・growi-vault-resilience・growi-vault-reconcile から約束を移したときに決めたこと。

- **新規 P23（growi-vault-gateway の要件 2.5）**: 「PAT のスコープを namespace の計算に反映する」は、提供していないものとして growi-vault-gateway に事実を書いた（この spec には移さない）。
  - **根拠**: この spec の前も、apps/app の namespace の計算はスコープを受け取るだけで使っていなかった（master の `vault-namespace-mapper.ts` の `_scopes`。コメントは「MVP: scopes filtering not applied」）。いまも `vault-pat-auth.ts` は `req.vaultScopes` を置くが、読むところは無い。`VaultReader` にはスコープの欄が無い。要件 10.1 は、読める namespace の判定をこの spec の前と同じにすると決めている。
  - **提供するとき**: apps/app がスコープから読める範囲を決めて `VaultReader` に載せ、vault-manager の ReaderNamespaces（`readableNamespaces`）で絞る形になる。`VaultReader` と規則の両方が変わるので、この spec と growi-vault-gateway の両方の Revalidation Triggers に当たる。
- **新規 P24（growi-vault-reconcile の要件 2.3・2.4・2.7 と、この spec の P14・要件 8.6）**: 一般の利用者の権限で絞るのは、再同期の起点のページの確かめだけにした（P14）。
  - growi-vault-reconcile の要件 2.3 は「編集権のあるページだけを対象にする」と書いていたが、master（#12512 の前から）のコードは、閲覧できるページ（「リンクを知っている人だけ」を除き、空のページを含む）で絞っていた。要件 2.3 は、コードのとおり「起点のページを閲覧できるか」で確かめる事実に書き直した。
  - 要件 2.4（読めないページを除いて残りを処理する）は、要件 8.2（範囲の中のページを権限によらず反映する）が置き換えたので、この spec を指す。
  - 要件 2.7（再同期できない起点は、存在しない起点と同じ `invalid-target` で断り、存在や `descendantCount` を返さない）は要件 8.6 と食い違わないので、growi-vault-reconcile に残した。

## Decision Updates after the final review（2026-12-11）

- **新規 P25（要件 5.2・10.2）**: `pages` の権限の id（`grantedUsers`、`grantedGroups[].item`）と `revision` は、ObjectId として保存された値だけを読む。それ以外の値（null、文字列、`item` の欠けた要素）は要素ごとに捨て、ページ全体は捨てない。
  - **根拠**: apps/app の閲覧の判定（`generateGrantCondition`）は ObjectId で照合するので、文字列で保存された id では、その利用者やグループにも閲覧を許さない。文字列を 24 桁の 16 進として受け付けると、Vault だけがそのページを見せてしまう。捨てた id は配置先を減らすだけで、増やさない。
  - **捨てなかった案**: 壊れた値を 1 つでも持つページを配置先なしにする。有効な id の配置先まで消すことになり、apps/app の閲覧の判定（有効な要素は一致する）とも合わない。
- **新規 P26（要件 5.3 と Decision P5 を改めた）**: vault-manager の `/health` の `applyRetry` には、最後の失敗の内容（`lastError`）を載せない。失敗の内容は管理画面だけで見せる（ユーザーが決定）。
  - **根拠**: `/health` は Kubernetes の確認のために認証なしで答える。失敗の内容には、`NamespaceChangeConflictError` のメッセージのように、`user-<userId>-only-me` や `group-<groupId>` の namespace 名と、ページのパスから作ったファイルのパスが入りうる。管理画面は同期の状態の欄（`vault_sync_state.applyRetry`）から読むので、`/health` から外しても見られる内容は変わらない。

## Decision Updates at release planning（2026-12-14）

- **新規 P27（要件 9.6）**: vault-manager 2.x は、この spec より前の GROWI（v8.0）からの内部の要求を、apps/app が付けるヘッダー（`VAULT_CLIENT_FORMAT_HEADER`）が無いことで見分け、組み合わせの説明を付けて 409 で断る。前の種類の指示を諦める理由にも同じ説明を書く（ユーザーが決定）。
  - **根拠**: v8.0 と 2.x を組み合わせると、2.x は v8.0 の指示をすべて捨て、作り直しが要る状態で clone を断り、v8.0 の作り直しの `reset-all` も捨てるので、v8.0 からは直せない。v8.0 には vault-manager の版を確かめる処理がないので、管理画面にも食い違いが出ない。2.0.0 のイメージは v8.1.0 と同時に公開されるが、`latest` やタグなしでイメージを取る v8.0 の利用者はこの組み合わせになる。v8.0 はもう公開済みで変えられないので、まだ公開していない vault-manager の側で見分ける。v8.0 の管理画面はストレージの統計を取れないと警告を出すので、統計の要求を断れば、v8.0 を変えずに管理画面で異常に気付ける。
  - **捨てなかった案**: (a) 「最近、前の種類の指示を見た」というプロセスの状態で統計の要求を断る。上げている途中（v8.0 がまだ書いている）や、上げる前に溜まった指示を片付けている間に、v8.1 の管理画面まで警告を出してしまう。要求ごとのヘッダーなら、v8.1 の要求を断ることがない。(b) 起動のときに止める。上げる途中で GROWI v8.1 の移行処理より先に vault-manager が起動すると、正しい組み合わせでも止まる。(c) 合成の要求の形（`reader` が無く `namespaces` がある）だけで見分ける。clone のときにしか見分けられず、管理画面の統計には効かない。
- **P27 の続き**: 合成の要求の本文の `expectedFormatVersion` を消し、形式のバージョンはヘッダー（`VAULT_CLIENT_FORMAT_HEADER`）だけで確かめる。同じ値を 2 か所で持たないため（ユーザーが決定）。

## Open Questions（2026-12-11）

利用者の判断が要るので、決めずに残す。

- **PAT のスコープで読める範囲を絞るか**（P23）。絞るなら、どのスコープでどの namespace を読めるようにするかを決め、上の形で入れる。今は `read:features:page` を持つ PAT なら、その利用者が読めるページをすべて clone できる。
- **手動の再同期の開始・完了・失敗を、audit log に記録し直すか**。apps/app の orchestrator を消したので、いま audit log に記録するのは受け付けで断ったとき（`vault.reconcile.rejected`）だけである。開始・完了・失敗は、突合の記録（`vault_reconcile_runs`）に残り、管理画面の履歴で見える。audit log に残すなら、vault-manager が書く突合の記録の終わりを apps/app がどう知るか（ポーリングか、change stream か）を決める必要がある。
