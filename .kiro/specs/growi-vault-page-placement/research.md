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
- `@growi/core` に配置先の規則と新しい指示の型を置き、vault-manager に配置先の一覧と配置の反映を新しく作る。古い op、推し量りの仕組み、フォルダの移動はまとめて消す。全件の突合を作り、bootstrap・ずれ検出・再同期をその上に載せ直す。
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
