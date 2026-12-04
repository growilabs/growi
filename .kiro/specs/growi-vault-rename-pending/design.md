# Design Document

## Amend target

この spec は、完了済みの次の spec の約束を変える（`.claude/rules/spec-lifecycle.md`）。最後のタスクで書き戻し、この spec のディレクトリは消す。

- **growi-vault-gateway**: 要件 4（dispatcher が instruction を書く規則）。走っている改名の範囲にあるページの反映を保留し、改名の終了時に反映する受入条件を末尾に足す。research.md の Decision 9 の Trade-offs にある「改名の処理中に、まだ改名されていない descendant を旧パスで編集すると、旧パスにファイルが残る」を外す。Revalidation Triggers に「dispatcher が instruction を書く時点が、改名の範囲内では改名の終了まで遅れる」を足す。
- **growi-vault-resilience**: 要件 4（ずれ検出）。補修で書こうとしたページが範囲内なら同じく保留すること、止まった改名で保留されたページを引き取ることを末尾に足す。
- **growi-vault-reconcile**: 要件 3（instruction 経路）。範囲内のページを同じく保留し、処理件数に数えることを末尾に足す。
- **growi-vault**（umbrella）: roadmap.md の「改名まわりの未解決の不具合」で、問題 2 を解決済みとし、問題 1 と、書き込みの失敗や処理の隙間での停止による食い違いを「Vault の作り直しで直す」ものとして整理する。

## Overview

**Purpose**: 配下のあるページの改名が走っているあいだ、その範囲にあるページの更新・権限変更を Vault にすぐには書かず、改名が終わったときに DB の状態で書く。これにより、改名の最中の編集が Vault の旧パスにファイルを残す食い違い（roadmap の問題 2）を起こさない。

**Users**: Vault を clone する利用者は、改名の後も GROWI と同じページ構成を受け取る。

**Impact**: GROWI 本体の改名の記録（`pageoperations`）に「この操作の最中に変更されたページ」の欄を足す。改名の終了時にページのイベントを 1 つ発行し、起動時に再開を待つ改名の期限を「今」に揃える。Vault の dispatcher・ずれ検出・手動の再同期は、同じ 1 つの判定を通して書く。

### Goals
- 走っている改名の範囲にあるページの変更を、改名が終わってから DB の状態で Vault に書く（要件 1、2）
- 判断を推し量った状態に頼らず、改名の記録と DB のページだけで行う
- 自分の配下への改名も、他の改名と同じ規則で扱う
- ずれ検出と手動の再同期も同じ判定を通す（要件 3）

### Non-Goals
- GROWI での保存・編集を止めること
- 改名の処理そのものが出す Vault への指示（`rename-prefix`、改名されたページ自身の移動、再開での 1 件ずつの移動）を変えること
- 過去の版の改名で Vault に残ったファイル（問題 1）や、書き込みの失敗・処理の隙間での停止による食い違いを直すこと

## Boundary Commitments

### This Spec Owns
- 「走っている改名」「止まった改名」「改名の範囲」の判定
- 範囲内の変更を改名の記録に残し、Vault への書き込みを見送ること（dispatcher・ずれ検出・手動の再同期の共通の入口）
- 権限変更で外れた区分からの取り除きを、改名の前後どちらのパスにも出すこと
- 改名の終了の知らせ（ページのイベント `renameFinished`）と、それを受けて保留したページを書くこと
- 止まった改名に残った保留をずれ検出が引き取ること
- 起動時に、再開を待つ改名の期限を「今」に揃えること

### Out of Boundary
- 改名の進め方（バッチの大きさ、`canOperate` の判定、再開の手順そのもの）
- 改名の Vault への反映の仕方（`vault-descendants-rename-handler.ts`、`onPageRenamed` / `onBulkOperation`）
- vault-manager の指示の処理
- ページの作成・削除・完全削除・削除の取り消し（改名の範囲では `canOperate` で止まる）

### Allowed Dependencies
- GROWI 本体の `PageOperation` モデル（読み取り、本 spec が足す欄への追記と取り出し、期限の更新）、`PageOperationService.init`、ページのイベント（`crowi.events.page`）、`Page` モデル（パスと版の読み取り）
- Vault の既存部品: `createVaultDispatcher`、`vaultNamespaceMapper`、`resolveRevisionId`、`drift-detector.ts`、`reconcile-orchestrator.ts`

### Revalidation Triggers
- 改名の記録の期限の延長の仕方（`autoUpdateExpiryDate` の間隔、`TIME_TO_ADD_SEC`）、または `isProcessable()` の意味が変わる
- 改名の記録を消す場所が `renameSubOperation` 以外にも増える、または改名の記録を作らない v5 の改名経路が増える
- 改名中に止められる操作（`canOperate` の対象）が変わる。とくに作成・削除が改名中に行えるようになる場合
- 起動から `afterExpressServerReady` までにかかる時間が、止まったとみなす猶予（`RENAME_STUCK_GRACE_MS`）に近づく

## Architecture

### Existing Architecture Analysis
- ページのイベント（`create` / `update`、権限変更は前の権限を伴う `update`、配下の一括の権限変更は `descendantsGrantChanged`）を `growi-vault/server/index.ts` が購読し、dispatcher の `onPageChanged` に渡す。dispatcher は区分ごとに `upsert` を 1 秒まとめ、`remove` はすぐ書く。保存のイベントが持つ `page.path` は、要求の最初に読み込んだ文書の値で、そのあいだに改名が進んでいても古いままである。
- 配下の改名は `vault-descendants-rename-handler.ts` が `updateMany` を購読し、区分ごとに `rename-prefix` を出す。再開と v4 は 1 件ずつ `onPageRenamed`。
- 改名の記録は `renamePage` が Main 段で作り、`renameSubOperation` の最後で消す。Sub 段の処理中は 5 秒ごとに期限を「今から 10 秒後」に延長する。起動時、`init()` は Main 段の記録を消し、`afterExpressServerReady()` が Sub 段の記録を同じ記録のまま再開する（`resumeRenameSubOperation`）。再開は `isProcessable()`（期限が過ぎている）でなければ拒否される。
- ページの `updatedAt` は作成時の既定値だけで、保存しても自動では新しくならない（`timestamps.updatedAt: false`）。権限だけの変更（`updateGrant`）は版も作らない。

### Architecture Pattern & Boundary Map

```mermaid
sequenceDiagram
    participant PS as PageService
    participant PO as pageoperations
    participant G as RenameGate
    participant D as dispatcher / drift / reconcile
    participant F as rename-finished handler
    participant VI as vault_instructions

    PS->>PO: Sub 段に入る（期限を延長し続ける）
    D->>G: 書く前に pageId を渡す
    G->>PO: DB のパスを読み、範囲内の走っている改名に pageId を追記
    PO-->>G: 追記できた
    G-->>D: 保留（upsert は書かない）
    Note over D: 外れた区分の remove は前後のパスに書く
    PS->>PO: 記録を消す（中身を受け取る）
    PS->>F: renameFinished（changedPageIds）
    F->>G: 各 pageId
    G->>PO: 追記を試みる → 0 件
    G-->>F: DB のパスで書いてよい
    F->>VI: upsert（いまのパスと版）
```

- すべての書き手（dispatcher の更新・権限変更、ずれ検出、手動の再同期、改名の終了時の書き込み）は、書く前に同じ入口（RenameGate）を通る。入口は DB にあるページのパスを読み、そのパスを範囲に含む走っている改名への追記を試みる。追記できれば保留、できなければそのパスで書く。確認と記録が同じ更新なので、そのあいだに改名が終わる隙間が無い（終わっていれば 0 件で、ふつうに書く）。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Data | MongoDB（Mongoose の `PageOperation` / `Page` モデル） | 改名の記録への追記・取り出し、ページのパスの読み取り | 欄を 1 つ足すだけ。migration は不要（無い欄は空として扱う） |
| Backend | apps/app の Vault feature と page service | 判定・見送り・終了時の書き込み | 既存の部品に組み込む |

## File Structure Plan

### Directory Structure
```
apps/app/src/features/growi-vault/server/services/
├── rename-gate.ts                          # 新規: 書く前の共通の入口（範囲・走っている改名の判定、追記、止まった改名の引き取り）
├── rename-gate.spec.ts                     # 新規: 範囲と前後のパスの読み替え（純関数）
├── rename-gate.integ.ts                    # 新規: 実 DB での追記の成否、止まった改名・起動直後の扱い
├── vault-rename-finished-handler.ts        # 新規: renameFinished を受け、保留したページを書く
└── vault-rename-finished-handler.integ.ts  # 新規: 改名の最中の変更が終了後に新パスで書かれる（再開・古いパスのイベントを含む）
```

### Modified Files
- `apps/app/src/server/models/page-operation.ts` — 欄 `changedPageIds`（ObjectId の配列）を足す
- `apps/app/src/server/service/page-operation.ts` — `init()` で、Sub 段の rename の記録の期限を「今」に揃える
- `apps/app/src/server/service/page/index.ts` — `renameSubOperation` の最後で、記録を消した戻り値から `renameFinished` を発行する
- `apps/app/src/server/events/page.ts` — `renameFinished` の引数の型を足す
- `apps/app/src/features/growi-vault/server/services/vault-dispatcher.ts` — `onPageChanged` の更新・権限変更で RenameGate を通す。引数で RenameGate を受け取る
- `apps/app/src/features/growi-vault/server/services/vault-dispatcher.spec.ts` — 上のテスト
- `apps/app/src/features/growi-vault/server/index.ts` — `renameFinished` の購読を足す
- `apps/app/src/features/growi-vault/server/services/resilience/drift-detector.ts` — 書く前に RenameGate を通し、各回の最初に止まった改名の保留を引き取る
- `apps/app/src/features/growi-vault/server/services/resilience/index.ts` — ずれ検出に RenameGate を渡す（既定は `rename-gate.ts`）
- `apps/app/src/features/growi-vault/server/services/resilience/__tests__/drift-detector.spec.ts` — 上のテスト
- `apps/app/src/features/growi-vault/server/services/reconcile/reconcile-orchestrator.ts` — 書く前に RenameGate を通す
- `apps/app/src/features/growi-vault/server/index.ts`（再同期の組み立て） — 再同期に RenameGate を渡す
- `apps/app/src/features/growi-vault/server/services/reconcile/__tests__/reconcile-orchestrator.spec.ts` — 上のテスト
- 書き戻し（最後のタスク）: `.kiro/specs/growi-vault-gateway/{requirements,design,research}.md`、`.kiro/specs/growi-vault-resilience/{requirements,design}.md`、`.kiro/specs/growi-vault-reconcile/{requirements,design}.md`、`.kiro/specs/growi-vault/roadmap.md`

## System Flows

- **通常の改名**: 上の図のとおり。保留されたページは、改名の終了の知らせを受けて書かれる。
- **再起動を挟む改名**: `init()` が、利用者の要求を受け付ける前に、期限が過ぎた Sub 段の rename の記録の期限を「今」に揃える。これで、その記録は猶予のあいだ「走っている」とみなされ（要件 1.5）、同時に `isProcessable()` は真なので `afterExpressServerReady()` の再開は拒否されない。再開が始まれば期限はまた延長され続ける。記録には再起動の前に追記された pageId も残っており、再開が終わったときにまとめて書かれる（要件 2.5）。
- **止まった改名**: 期限が猶予（`RENAME_STUCK_GRACE_MS`）を超えて過ぎた記録は「止まった」とみなし、範囲内のページはふつうに書く（要件 1.4）。ずれ検出は各回の最初に、止まった記録の `changedPageIds` を読み出し、RenameGate を通して書き、書けたページだけを止まった記録から外す（要件 2.6）。外すのは止まった記録からだけで、そのあいだに再開されて走っている記録からは外さない（再開された改名は、終わったときに自分の保留したページを書く必要がある）。読み出した後、外す前に再開された改名が終わると、同じページを二度書くことがあるが、結果は同じなので害は無い。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 範囲内の更新・権限変更の反映を保留する | VaultDispatcher, RenameGate | `admit` | 通常の改名 |
| 1.2 | 旧パス・新パスの配下を範囲とし、移ったかで分けない | RenameGate | `ancestorPathsOf` | 通常の改名 |
| 1.3 | Sub 段で止まっていない改名を走っているとする | RenameGate | 走っている改名の条件 | 通常の改名 |
| 1.4 | 猶予を超えて期限切れの改名は止まったとする | RenameGate | `RENAME_STUCK_GRACE_MS` | 止まった改名 |
| 1.5 | 起動から再開までも走っているとする | PageOperationService.init | 期限を「今」に揃える | 再起動 |
| 1.6 | 範囲外はすぐ書く | RenameGate, VaultDispatcher | `admit` が write を返す | 通常の改名 |
| 1.7 | DB のパスで判定し書く | RenameGate | `admit` が DB のパスを返す | 全体 |
| 1.8 | 改名そのものの指示は保留しない | VaultDispatcher（`onPageRenamed` / `onBulkOperation` は不変） | — | — |
| 1.9 | 保存を遅らせない・失敗させない | VaultDispatcher（購読側は待たない） | 例外は WARN | 全体 |
| 2.1 | 終了時に保留したページを書く | PageService, RenameFinishedHandler | `renameFinished` | 通常の改名 |
| 2.2 | 最新の状態を 1 回書く | PageOperation（`$addToSet`）, RenameFinishedHandler | — | 通常の改名 |
| 2.3 | 外れた区分から前後どちらのパスでも取り除く | VaultDispatcher, RenameGate | `pathsAcrossRenames` | 通常の改名 |
| 2.4 | 無い・版の無いページは書かない | RenameGate, RenameFinishedHandler | `admit` が null のパスを返す | 通常の改名 |
| 2.5 | 再起動を挟んでも書く | PageOperation, PageOperationService.init, PageService | `renameFinished` | 再起動 |
| 2.6 | 止まった改名の保留はずれ検出が書く | DriftDetector, RenameGate | `takeOverStuckChanges` | 止まった改名 |
| 2.7 | 変更されていないページは移し直さない | RenameFinishedHandler（保留したページだけ） | — | 通常の改名 |
| 3.1 | ずれ検出も同じ入口を通す | DriftDetector, RenameGate | `admit` | 全体 |
| 3.2 | 再同期も同じ入口を通す | ReconcileOrchestrator, RenameGate | `admit` | 全体 |
| 3.3 | 保留したページも処理件数に数える | ReconcileOrchestrator | — | 全体 |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| PageOperation（変更） | GROWI 本体 / model | 改名の最中に保留したページを持つ | 2.2, 2.5 | — | State |
| PageOperationService.init（変更） | GROWI 本体 / service | 起動時に再開を待つ改名の期限を揃える | 1.5, 2.5 | PageOperation (P0) | Batch |
| PageService（変更） | GROWI 本体 / service | 改名の終了を知らせる | 2.1, 2.5 | PageOperation (P0) | Event |
| RenameGate | Vault / service | 書く前の共通の入口 | 1.1–1.4, 1.6, 1.7, 2.3, 2.4, 2.6 | PageOperation (P0), Page (P0) | Service |
| VaultDispatcher（変更） | Vault / service | 更新・権限変更を入口に通す | 1.1, 1.6, 1.8, 1.9, 2.3 | RenameGate (P0) | Service |
| RenameFinishedHandler | Vault / service | 終了時に保留したページを書く | 2.1, 2.2, 2.4, 2.5, 2.7 | RenameGate (P0), VaultDispatcher (P0) | Event |
| DriftDetector（変更） | Vault / resilience | 補修を入口に通し、止まった改名の保留を引き取る | 2.6, 3.1 | RenameGate (P0) | Batch |
| ReconcileOrchestrator（変更） | Vault / reconcile | 再同期を入口に通す | 3.2, 3.3 | RenameGate (P0) | Batch |

### Vault / service

#### RenameGate

| Field | Detail |
|-------|--------|
| Intent | 改名の記録と DB のページだけを情報源に、ページを今書いてよいかを決め、保留なら記録に残す |
| Requirements | 1.1, 1.2, 1.3, 1.4, 1.6, 1.7, 2.3, 2.4, 2.6 |

**Responsibilities & Constraints**
- 「走っている改名」: `actionType: Rename`、`actionStage: Sub`、`unprocessableExpiryDate > now - RENAME_STUCK_GRACE_MS` の記録。Main 段の改名は含めない（Main 段ではまだ `rename-prefix` が出ないので、旧パスに書いたものは後のフォルダ移動で運ばれる）
- 「止まった改名」: 上の条件のうち期限だけが外れた Sub 段の記録
- 「範囲」: ページのパスが記録の `fromPath` か `toPath` の配下（`<path>/` で始まる）。DB には、ページのパスの祖先の一覧を作り、`fromPath` / `toPath` がその中にあるかで問い合わせる（正規表現を使わない）
- `RENAME_STUCK_GRACE_MS` は 10 分。起動から再開までより十分に長く、Sub 段の処理が延長を止めてから止まったとみなすまでの時間でもある
- 状態を持たない

##### Service Interface
```typescript
interface RenameRange {
  readonly fromPath: string;
  readonly toPath: string;
}

type Admission =
  /** Not in any running rename's range: write at this path read from the DB. */
  | { readonly kind: 'write'; readonly pagePath: string }
  /** The page is gone from the DB: write nothing. */
  | { readonly kind: 'gone' }
  /** Held by these running renames; recorded on them. */
  | {
      readonly kind: 'held';
      readonly pagePath: string;
      readonly renames: ReadonlyArray<RenameRange>;
    };

interface RenameGate {
  /** Reads the page's current path and either admits it or holds it. */
  admit(pageId: string): Promise<Admission>;
  /** Admits pages read from the DB in one batch (drift sweep, reconcile). */
  admitMany(
    pages: ReadonlyArray<{ readonly id: string; readonly path: string }>,
  ): Promise<ReadonlyMap<string, Admission>>;
  /** Returns the held page ids of the renames that stopped, with those renames. */
  takeOverStuckChanges(): Promise<TakenOverChanges>;
  /** Removes the given page ids from the given renames while they are still stopped. */
  releaseTakenOver(released: TakenOverChanges): Promise<void>;
}

interface TakenOverChanges {
  readonly pageIds: ReadonlyArray<string>;
  readonly renameIds: ReadonlyArray<string>;
}

/** Ancestors of the path, nearest last: '/a/b/c' -> ['/a', '/a/b']. */
declare function ancestorPathsOf(pagePath: string): string[];

/**
 * The path plus what it reads as on the other side of each rename it is under:
 * '/a/x' under '/a' -> '/b' gives ['/a/x', '/b/x'].
 */
declare function pathsAcrossRenames(
  pagePath: string,
  renames: ReadonlyArray<RenameRange>,
): string[];
```
- `admit` はページの `path` を DB から読み、範囲内の走っている改名を探して、その `_id` と走っている条件で `$addToSet: { changedPageIds }` を行う。追記できた記録があれば `held`、無ければ `write`。読んでから追記するまでのあいだに改名が終わっていれば 0 件になるが、最初に読んだパスは改名の前の古いパスかもしれない。そのため、追記できなかったときは返す前にパスを DB から読み直し、変わっていれば新しいパスで判定をやり直す（回数に上限を設ける）。追記できなかったと分かった後に読んだパスは、改名の前か後の正しいパスである（改名の記録はすべての配下を DB で移し終えてから消える）
- `takeOverStuckChanges` は止まった記録の `changedPageIds` を読んで返す。記録から外すのは、書き手が書き終えた後に `releaseTakenOver` で、書けた ID（と、書くものが無い ID）だけを `$pullAll` する。外す先は、その回に読み出した記録のうち、まだ止まっているものだけである（読み出した後に止まった記録や、再開された記録の保留は残す）。先に外すと、書き込みに失敗したときに保留が失われる（権限だけの変更は更新日時を変えないので、ずれ検出の watermark からも見つからない）。同じページを二度書いても結果は同じなので、重なっても害はない
- `admitMany(pages)` はバッチ用の入口である。走っている改名の一覧を 1 回だけ読み、範囲の判定はメモリ上で行い、追記は改名ごとに `$addToSet: { $each }` を 1 回にまとめる。ページのパスは呼び出し側が DB から読んだ値（cursor の値）を使い、そのあとで改名の一覧を読む。ずれ検出と手動の再同期はこちらを使う

#### VaultDispatcher（変更）

| Field | Detail |
|-------|--------|
| Intent | 更新・権限変更を RenameGate に通し、保留なら upsert を見送る |
| Requirements | 1.1, 1.6, 1.8, 1.9, 2.3 |

**Responsibilities & Constraints**
- `createVaultDispatcher(namespaceMapper, gate)`。`gate` の既定は `rename-gate.ts` の実装
- `update`: `admit` が `held` なら書かない。`write` ならそのパスで upsert（イベントのパスは使わない）。`gone` なら書かない
- `acl-change`: 外れた区分への `remove` は、`held` なら `pathsAcrossRenames(pagePath, renames)` のすべてに出し、`write` なら DB のパスに出す。いまも属する区分への upsert は `held` なら書かない
- `create`: 改名の範囲では作成が `canOperate` で止まるので、`admit` は通すが範囲に入ることは無い（通すのは DB のパスを使うため）
- `delete`、`onPageRenamed`、`onBulkOperation` は変えない
- `admit` が失敗したら WARN を残し、イベントのパスで今までどおり書く

#### RenameFinishedHandler

##### Event Contract
- Subscribed events: `renameFinished`
- 処理: `changedPageIds` の各ページを読み、版のあるものを `dispatcher.onPageChanged({ type: 'update', page, revisionId })` に渡す。dispatcher は RenameGate を通すので、改名の記録が消えた後のこの時点では `write` になり、DB のパスで書く
- 変更されていないページは扱わない（2.7）

### GROWI 本体

#### PageService（変更）と PageOperation（変更）

##### Event Contract
```typescript
interface PageRenameFinishedEvent {
  readonly fromPath: string;
  readonly toPath: string;
  /** Pages held while the rename was running. */
  readonly changedPageIds: ReadonlyArray<string>;
}
```
- `renameSubOperation` の最後の `PageOperation.findByIdAndDelete(pageOpId)` の戻り値が null でなく、`changedPageIds` が空でなければ、`pageEvent.emit('renameFinished', event)` を発行する。発行は記録を消した**後**（消す前だと、受け手の書き込みが「走っている」と判定されて保留に戻る）
- `PageOperation.changedPageIds: ObjectId[]`。改名以外の操作では使わない。無い文書は空として扱う

#### PageOperationService.init（変更）
- Main 段の記録を消した後、Sub 段の rename の記録のうち、期限がすでに過ぎているもの（`unprocessableExpiryDate < now`）だけの期限を「今」にする。未来にはしない（未来にすると `resumeRenameSubOperation` の `isProcessable()` が偽になり、再開が拒否される）
- 期限が未来にある記録は触らない。期限は「同じ改名を 2 か所で同時に処理しない」ための鍵でもあり、ローリング更新などで別のプロセスがまだ処理している改名の期限を戻すと、新しいプロセスがそれを再開して二重に処理しうる。期限が過ぎた記録は誰も処理していないので、「今」にしても鍵の意味は変わらない

### Vault / resilience, reconcile

#### DriftDetector（変更）
- 各回の最初に `takeOverStuckChanges()` を呼び、返ったページを補修の対象に加える。書き終えたら、書けたページと書くものが無いページ（DB に無い、版が無い、新しく走っている改名に保留された）の ID を、読み出した記録の ID とともに `releaseTakenOver()` に渡す
- 補修で書くページを `admitMany` に通し、`held` / `gone` なら書かない。`write` なら返ったパスで書く
- watermark の扱いは変えない（保留したページは改名の記録に残り、改名の終了時か、止まった後のずれ検出で書かれるので、ずれ検出が後で拾い直す必要は無い）

#### ReconcileOrchestrator（変更）
- cursor で読んだページを、まとめて書く単位ごとに `admitMany` に通し、`held` / `gone` なら書かない（保留したページは改名の記録に残り、改名の終了時に書かれる）。処理件数には数える

## Data Models

### Physical Data Model
- `pageoperations.changedPageIds: ObjectId[]` — 新しい欄。既存の文書には無いが、読み取り側は空として扱う。索引は足さない（問い合わせは `actionType` / `actionStage` / `fromPath` / `toPath` / `unprocessableExpiryDate` で行い、文書は通常 0〜数件）

## Error Handling

### Error Strategy
- `admit` の失敗（dispatcher）: WARN を残し、イベントのパスで今までどおり書く。保存は成功させる
- `admit` / `takeOverStuckChanges` の失敗（ずれ検出・再同期）: その回を失敗として扱う（既存のエラー処理に乗せ、watermark は進めない）
- `renameFinished` の処理の失敗: ページごとに WARN を残し、他のページは続ける

### Monitoring
- 保留した件数、改名の終了時に書いた件数、ずれ検出が引き取った件数を debug ログに残す

## Testing Strategy

最初に確かめる場面（レビューで見つかった隙間）:
- **起動直後**: Sub 段の記録を期限切れのまま残して `init()` を走らせ、再開の前に範囲内のページの権限を変えると、upsert は保留され、外れた区分の `remove` は前後両方のパスに出る。その後 `resumeRenameSubOperation` は拒否されずに走り、終わると保留したページが新しいパスで書かれる（1.5, 2.3, 2.5）
- **古いパスのイベント**: 改名の前に読み込んだ文書（旧パス）でイベントを出したとき、改名が終わっていれば DB の新しいパスで書かれる（1.7）
- **終了時の書き込みの順序**: vault-manager を使う結合テストで、改名の最中に配下を編集し、改名の終了後の Vault の木に旧パスのファイルが無く、新パスに最新の内容がある（2.1）

### Unit Tests
- `ancestorPathsOf` / `pathsAcrossRenames`: `/a` → `/b`、`/a/b` → `/a`、`/a` → `/a/b` で、祖先と前後のパスが正しい（1.2, 2.3）
- dispatcher: `admit` の 3 つの結果で、upsert と remove の書き先が上のとおり（1.1, 1.6, 2.3）。`onBulkOperation` / `onPageRenamed` は `admit` を通らない（1.8）
- drift-detector: `held` のページを書かない。止まった改名から引き取ったページを書く（2.6, 3.1）
- reconcile-orchestrator: `held` のページを書かず、処理件数には数える（3.2, 3.3）

### Integration Tests
- rename-gate（実 DB）: Sub 段で期限が猶予内の記録には追記され、猶予を超えた記録には追記されない。Main 段の記録には追記されない。範囲外のページは追記されない。`takeOverStuckChanges` は止まった記録からだけ読み出し、`releaseTakenOver` で外すまでは記録に残る。外した値は二度と読み出されない。走っている記録からは外さない（1.3, 1.4, 2.6）
- rename-finished-handler（実 DB と PageService）: 改名の最中に、まだ移っていない配下と、もう移った配下を編集すると、終了後にどちらも新しいパスで upsert が書かれ、旧パスの upsert は書かれない。同じページを 2 回編集しても upsert は最新の版で 1 回。自分の配下への改名でも同じ（1.1, 1.2, 2.1, 2.2, 2.7）
