# Design Document

## Overview

**Purpose**: 配下のあるページの改名が走っているあいだ、その範囲にあるページの作成・更新・権限変更を Vault にすぐには書かず、改名が終わったときに DB の状態で書く。これにより、改名の最中の編集が Vault の旧パスにファイルを残す食い違い（roadmap の問題 2）を起こさない。

**Users**: Vault を clone する利用者は、改名の後も GROWI と同じページ構成を受け取る。管理者は、手動の再同期が改名の範囲のページを後回しにしたことを履歴で知る。

**Impact**: GROWI 本体の改名の記録（`pageoperations`）に「この操作の最中に変更されたページ」の欄を足し、改名の終了時にページのイベントを 1 つ発行する。Vault の dispatcher・ずれ検出・手動の再同期は、同じ「走っている改名の範囲」の判定を使う。

### Goals
- 走っている改名の範囲にあるページの変更を、改名が終わってから DB の状態で Vault に書く（要件 1、2）
- 判断を推し量った状態に頼らず、改名の記録だけで行う
- 自分の配下への改名も、他の改名と同じ規則で扱う
- ずれ検出と手動の再同期も同じ判定に揃える（要件 3）

### Non-Goals
- GROWI での保存・編集を止めること
- 改名の処理そのものが出す Vault への指示（`rename-prefix`、改名されたページ自身の移動、再開での 1 件ずつの移動）を変えること
- 過去の版の改名で Vault に残ったファイル（問題 1）や、書き込みの失敗・処理の隙間での停止による食い違いを直すこと

## Boundary Commitments

### This Spec Owns
- 「走っている改名」と「改名の範囲」の判定（改名の記録の期限と、旧パス・新パスの配下かどうか）
- 範囲内の変更を改名の記録に残し、Vault への書き込みを見送ること（dispatcher の作成・更新・権限変更）
- 改名の終了の知らせ（ページのイベント `renameFinished`）と、それを受けて変更されたページを書くこと
- 権限変更で外れた区分からの取り除きを、改名の前後どちらのパスにも出すこと
- ずれ検出と手動の再同期が範囲内のページを書かないこと、watermark と再同期の履歴の扱い

### Out of Boundary
- 改名の進め方（バッチの大きさ、`canOperate` の判定、再開の手順）
- 改名の Vault への反映の仕方（`vault-descendants-rename-handler.ts` と `onPageRenamed` / `onBulkOperation`）
- vault-manager の指示の処理
- ページの削除・完全削除・削除の取り消し（改名中は `canOperate` で止まる）

### Allowed Dependencies
- GROWI 本体の `PageOperation` モデル（読み取りと、本 spec が足す欄への追記）と、ページのイベント（`crowi.events.page`）
- Vault の既存部品: `createVaultDispatcher`、`vaultNamespaceMapper`、`resolveRevisionId`、ずれ検出（`drift-detector.ts`）、再同期（`reconcile-orchestrator.ts`、`vault_reconcile_log`）

### Revalidation Triggers
- 改名の記録の期限の延長の仕方（`autoUpdateExpiryDate` の間隔や `TIME_TO_ADD_SEC`）が変わる
- 改名の記録を消す場所が `renameSubOperation` 以外にも増える、または改名の記録を作らない改名経路が増える
- 改名中に止められる操作（`canOperate` の対象）が変わる。とくに削除が改名中に行えるようになる場合
- dispatcher が instruction を書く時点が変わったことで、growi-vault-gateway の要件 4 に依存する他の spec（resilience、reconcile）の前提が変わる

## Architecture

### Existing Architecture Analysis
- ページのイベント（`create` / `update`、権限変更は前の権限を伴う `update`、配下の一括の権限変更は `descendantsGrantChanged`）を `growi-vault/server/index.ts` が購読し、dispatcher の `onPageChanged` に渡す。dispatcher は区分ごとに `upsert` を 1 秒まとめ、`remove` はすぐ書く。
- 配下の改名は `vault-descendants-rename-handler.ts` が `updateMany` を購読し、区分ごとに `rename-prefix` を出す（v5）。再開と v4 は 1 件ずつ `onPageRenamed`。
- 改名の記録は `PageService.renamePage` が作り、`renameSubOperation` の最後で消す。再開も `renameSubOperation` を通る。

### Architecture Pattern & Boundary Map

```mermaid
sequenceDiagram
    participant U as 利用者の保存
    participant PS as PageService
    participant PO as pageoperations
    participant D as Vault dispatcher
    participant F as rename-finished handler
    participant VI as vault_instructions

    PS->>PO: 改名の記録を作る（Main）
    U->>D: update / acl-change（範囲内）
    D->>PO: 範囲内の走っている改名に pageId を追記
    PO-->>D: 追記できた（1 件以上）
    Note over D: upsert は書かない<br/>外れた区分の remove は旧・新両方のパスに書く
    PS->>PO: 記録を消す（中身を受け取る）
    PS->>F: renameFinished（changedPageIds, fromPath, toPath）
    F->>D: 各ページを DB から読み直し update として渡す
    D->>PO: 範囲内の走っている改名に追記を試みる
    PO-->>D: 0 件（もう走っていない）
    D->>VI: upsert（いまのパスと版）
```

- 判定は「範囲内の走っている改名への追記が 1 件以上できたか」の 1 回で行う。確認と記録が同じ更新なので、そのあいだに改名が終わる隙間が無い（終わっていれば 0 件で、ふつうに書く）。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Data | MongoDB（Mongoose の `PageOperation` モデル） | 改名の記録への追記と、走っている改名の読み取り | 欄を 1 つ足すだけ。migration は不要（既定値 `[]`） |
| Backend | apps/app の Vault feature | 判定・見送り・終了時の書き込み | 既存の dispatcher に組み込む |

## File Structure Plan

### Directory Structure
```
apps/app/src/features/growi-vault/server/services/
├── renames-in-progress.ts          # 新規: 走っている改名の判定（記録への追記、一覧の読み取り、範囲の判定、前後のパスの読み替え）
├── renames-in-progress.integ.ts    # 新規: 実 DB での追記の成否と期限の扱い
├── renames-in-progress.spec.ts     # 新規: 範囲の判定と読み替えの純関数
├── vault-rename-finished-handler.ts       # 新規: renameFinished を受け、変更されたページを読み直して dispatcher に渡す
└── vault-rename-finished-handler.integ.ts # 新規: 改名の最中の編集が終了後に新パスで書かれる（再開を含む）
```

### Modified Files
- `apps/app/src/server/models/page-operation.ts` — 欄 `changedPageIds`（ObjectId の配列、既定 `[]`）を足す
- `apps/app/src/server/service/page/index.ts` — `renameSubOperation` の最後で、記録を消した戻り値から `renameFinished` を発行する
- `apps/app/src/server/events/page.ts` — `renameFinished` の引数の型 `PageRenameFinishedEvent` を足す
- `apps/app/src/features/growi-vault/server/services/vault-dispatcher.ts` — `onPageChanged` の作成・更新・権限変更で、範囲内なら upsert を見送り、外れた区分の remove を前後のパスに出す。判定の関数を引数で受け取る
- `apps/app/src/features/growi-vault/server/services/vault-dispatcher.spec.ts` — 上の振る舞いのテスト
- `apps/app/src/features/growi-vault/server/index.ts` — `renameFinished` の購読を足す
- `apps/app/src/features/growi-vault/server/services/resilience/drift-detector.ts` — 範囲内のページを書かず、watermark をその手前で止める
- `apps/app/src/features/growi-vault/server/services/resilience/index.ts` — ずれ検出に判定の関数を渡す（既定は `renames-in-progress.ts`）
- `apps/app/src/features/growi-vault/server/services/resilience/__tests__/drift-detector.spec.ts` — 上のテスト
- `apps/app/src/features/growi-vault/server/services/reconcile/reconcile-orchestrator.ts` — 範囲内のページを書かず、件数を履歴に残す
- `apps/app/src/features/growi-vault/server/models/vault-reconcile-log.ts` — 欄 `skippedByRenameCount` を足す
- `apps/app/src/features/growi-vault/server/services/reconcile/reconcile-history-store.ts` — 上の欄を履歴の項目に含める
- `apps/app/src/features/growi-vault/client/components/ReconcileHistoryTable.tsx` — 上の欄を表示する
- `apps/app/src/features/growi-vault/server/services/reconcile/__tests__/reconcile-orchestrator.spec.ts` — 上のテスト
- `.kiro/specs/growi-vault-gateway/{requirements,design,research}.md`、`.kiro/specs/growi-vault-resilience/{requirements,design}.md`、`.kiro/specs/growi-vault-reconcile/{requirements,design}.md`、`.kiro/specs/growi-vault/roadmap.md` — 書き戻し（最後のタスク）

## System Flows

改名の最中の編集と、改名の終了時の書き込みは上の図のとおり。再開の場合は、起動時に `resumeRenameSubOperation` が同じ改名の記録で `renameSubOperation` を走らせ、その最後で同じく `renameFinished` を発行する。記録には再起動の前に追記されたページ ID も残っている。

期限が切れて終わらなかった改名（要件 2.6）は `renameFinished` が出ない。期限が切れた時点で範囲内ではなくなるので、ずれ検出が、止めていた watermark の位置からそのページを拾う。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 範囲内の作成・更新・権限変更の反映を見送る | VaultDispatcher, RenamesInProgress | `recordChangeDuringRename` | 編集 |
| 1.2 | 旧パス・新パスの配下を範囲とし、移ったかで分けない | RenamesInProgress | `ancestorPathsOf` | 編集 |
| 1.3 | 期限が切れていない記録だけを走っている改名とする | RenamesInProgress | 期限の条件 | 編集 |
| 1.4 | 期限切れの改名の範囲はすぐ書く | RenamesInProgress, VaultDispatcher | 追記 0 件 → ふつうに書く | 編集 |
| 1.5 | 範囲外はすぐ書く | VaultDispatcher | 同上 | 編集 |
| 1.6 | 改名そのものの指示は見送らない | VaultDispatcher（`onPageRenamed` / `onBulkOperation` は不変） | — | — |
| 1.7 | 保存を遅らせない・失敗させない | VaultDispatcher（ページのイベント購読側は待たない） | 例外は WARN | 編集 |
| 2.1 | 終了時に変更されたページを書く | PageService, RenameFinishedHandler | `renameFinished` | 終了 |
| 2.2 | 最新の状態を 1 回書く | PageOperation（`$addToSet`）, RenameFinishedHandler | — | 終了 |
| 2.3 | 外れた区分から旧・新どちらのパスでも取り除く | VaultDispatcher, RenamesInProgress | `pathsAcrossRenames` | 編集 |
| 2.4 | 無い・版の無いページは書かない | RenameFinishedHandler | — | 終了 |
| 2.5 | 再起動を挟んでも書く | PageOperation, PageService（再開） | `renameFinished` | 再開 |
| 2.6 | 期限切れで終わらなかった改名はずれ検出で拾う | DriftDetector | watermark | ずれ検出 |
| 2.7 | 変更されていないページは移し直さない | RenameFinishedHandler（変更されたページだけ） | — | 終了 |
| 3.1 | ずれ検出は範囲内を書かない | DriftDetector, RenamesInProgress | `findRunningRenames` | ずれ検出 |
| 3.2 | 範囲内だったページを後で拾う | DriftDetector | watermark | ずれ検出 |
| 3.3 | 再同期は範囲内を書かない | ReconcileOrchestrator, RenamesInProgress | `findRunningRenames` | 再同期 |
| 3.4 | 書かなかった件数を履歴に残す | ReconcileOrchestrator, VaultReconcileLog, ReconcileHistoryTable | `skippedByRenameCount` | 再同期 |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| PageOperation（変更） | GROWI 本体 / model | 改名の最中に変更されたページを持つ | 2.2, 2.5 | — | State |
| PageService（変更） | GROWI 本体 / service | 改名の終了を知らせる | 2.1, 2.5 | PageOperation (P0) | Event |
| RenamesInProgress | Vault / service | 走っている改名の判定と記録 | 1.1–1.4, 2.3, 3.1, 3.3 | PageOperation (P0) | Service |
| VaultDispatcher（変更） | Vault / service | 範囲内の書き込みを見送る | 1.1, 1.5–1.7, 2.3 | RenamesInProgress (P0) | Service |
| RenameFinishedHandler | Vault / service | 終了時に変更されたページを書く | 2.1, 2.2, 2.4, 2.5, 2.7 | VaultDispatcher (P0), Page model (P0) | Event |
| DriftDetector（変更） | Vault / resilience | 範囲内を書かず watermark を止める | 2.6, 3.1, 3.2 | RenamesInProgress (P0) | Batch |
| ReconcileOrchestrator（変更） | Vault / reconcile | 範囲内を書かず件数を残す | 3.3, 3.4 | RenamesInProgress (P0), VaultReconcileLog (P0) | Batch |

### Vault / service

#### RenamesInProgress

| Field | Detail |
|-------|--------|
| Intent | 改名の記録だけを情報源に、走っている改名とその範囲を判定し、範囲内の変更を記録に残す |
| Requirements | 1.1, 1.2, 1.3, 1.4, 2.3, 3.1, 3.3 |

**Responsibilities & Constraints**
- 「走っている改名」は `actionType: Rename` かつ `unprocessableExpiryDate` が今より後の記録
- 「範囲」は、ページのパスが記録の `fromPath` か `toPath` の配下（`<path>/` で始まる）こと。DB に問い合わせるときは、ページのパスの祖先の一覧を作り、`fromPath` / `toPath` がその中にあるかで調べる（正規表現を使わない）
- 状態を持たない

##### Service Interface
```typescript
interface RunningRename {
  readonly fromPath: string;
  readonly toPath: string;
}

/** Ancestors of the path, nearest last: '/a/b/c' -> ['/a', '/a/b']. */
declare function ancestorPathsOf(pagePath: string): string[];

/** Whether the path is under the old or new path of any of the renames. */
declare function isInRenameRange(
  pagePath: string,
  renames: ReadonlyArray<RunningRename>,
): boolean;

/**
 * The path itself plus what it reads as on the other side of each rename it
 * is under: '/a/x' under '/a' -> '/b' gives ['/a/x', '/b/x'].
 */
declare function pathsAcrossRenames(
  pagePath: string,
  renames: ReadonlyArray<RunningRename>,
): string[];

/** The renames still running (expiry in the future). */
declare function findRunningRenames(): Promise<RunningRename[]>;

/**
 * Adds the page to every running rename whose range covers it.
 * @returns the renames it was added to; empty when none is running there.
 */
declare function recordChangeDuringRename(
  pagePath: string,
  pageId: string,
): Promise<RunningRename[]>;
```
- `recordChangeDuringRename` は、範囲内の走っている改名を読み、その `_id` を条件に `$addToSet` で追記する。返すのは追記できた（`_id` と期限の条件がまだ合った）記録だけ。あいだで改名が終わっていれば空を返す。

#### VaultDispatcher（変更）

| Field | Detail |
|-------|--------|
| Intent | 範囲内の作成・更新・権限変更の書き込みを見送り、外れた区分の取り除きは前後のパスに出す |
| Requirements | 1.1, 1.5, 1.6, 1.7, 2.3 |

**Responsibilities & Constraints**
- `createVaultDispatcher(namespaceMapper, renames)` の第 2 引数で `recordChangeDuringRename` を受け取る（既定は RenamesInProgress の実装）
- `onPageChanged` の `create` / `update`: `recordChangeDuringRename` が空でなければ upsert を見送る
- `onPageChanged` の `acl-change`: 外れた区分への `remove` は、`recordChangeDuringRename` が返した改名について `pathsAcrossRenames` の各パスに出す（空なら今と同じくページのパスだけ）。いまも属する区分への upsert は、空でなければ見送る
- `delete`、`onPageRenamed`、`onBulkOperation` は変えない
- `recordChangeDuringRename` が失敗した場合は WARN を残し、ふつうに書く（ずれ検出が後で直す）

#### RenameFinishedHandler

| Field | Detail |
|-------|--------|
| Intent | `renameFinished` を受け、変更されたページを DB から読み直して通常の更新として dispatcher に渡す |
| Requirements | 2.1, 2.2, 2.4, 2.5, 2.7 |

##### Event Contract
- Subscribed events: `renameFinished`（`PageRenameFinishedEvent`）
- 処理: `changedPageIds` のページを読み（削除・空・版の無いものは飛ばす）、`resolveRevisionId` で版を決め、`dispatcher.onPageChanged({ type: 'update', page, revisionId })` を呼ぶ。このとき改名の記録はもう消えているので、dispatcher はふつうに書く
- 変更されていないページは扱わない（2.7）

### GROWI 本体

#### PageService（変更）と PageOperation（変更）

##### Event Contract
```typescript
interface PageRenameFinishedEvent {
  readonly fromPath: string;
  readonly toPath: string;
  /** Pages changed under fromPath/ or toPath/ while the rename was running. */
  readonly changedPageIds: ReadonlyArray<string>;
}
```
- `renameSubOperation` の最後の `PageOperation.findByIdAndDelete(pageOpId)` の戻り値が null でなければ、その `fromPath` / `toPath` / `changedPageIds` で `pageEvent.emit('renameFinished', event)` を発行する。発行は記録を消した**後**（消す前だと、受け手の書き込みがまだ走っていると判定される）
- `PageOperation` の欄 `changedPageIds: ObjectId[]`（既定 `[]`）。改名以外の操作では使わない

### Vault / resilience, reconcile

#### DriftDetector（変更）
- 1 回の検出の最初に `findRunningRenames()` を読む
- 範囲内のページは書かない。新しい watermark は「書いたページの最大の更新日時」と「書かなかったページの最小の更新日時の 1 ミリ秒前」の小さい方
- 依存は `findRunningRenames` を引数で受け取る（resilience 層の既定は RenamesInProgress の実装）

#### ReconcileOrchestrator（変更）
- 実行の最初に `findRunningRenames()` を読み、範囲内のページは書かずに数える
- 完了の記録に `skippedByRenameCount` を残す。履歴の表に列を足す

## Data Models

### Physical Data Model
- `pageoperations.changedPageIds: ObjectId[]`（既定 `[]`）— 新しい欄。既存の文書には無いが、読み取り側は無いものを空として扱う。索引は足さない（問い合わせは `actionType` / `fromPath` / `toPath` / `unprocessableExpiryDate` で行い、件数は少ない）
- `vault_reconcile_logs.skippedByRenameCount: number`（既定 0）— 新しい欄

## Error Handling

### Error Strategy
- 範囲内の記録への追記の失敗: WARN を残してふつうに書く（旧パスに残る可能性はあるが、保存は成功させる。ずれ検出の対象にも残る）
- `renameFinished` の処理の失敗: ページごとに WARN を残し、他のページは続ける
- `findRunningRenames` の失敗（ずれ検出・再同期）: その回を失敗として扱う（既存のエラー処理に乗せる。watermark は進めない）

### Monitoring
- 見送った件数と終了時に書いた件数を debug ログに残す

## Testing Strategy

### Unit Tests
- `ancestorPathsOf` / `isInRenameRange` / `pathsAcrossRenames`: `/a` → `/b`、`/a/b` → `/a`、`/a` → `/a/b` のそれぞれで、範囲と読み替えのパスが正しい（1.2, 2.3）
- dispatcher: `recordChangeDuringRename` が改名を返すと upsert が書かれない／空なら書かれる（1.1, 1.5）。`acl-change` の remove が前後のパスに出る（2.3）。`onBulkOperation` / `onPageRenamed` は見送らない（1.6）
- drift-detector: 範囲内を書かず、watermark が書かなかったページの手前で止まる（3.1, 3.2, 2.6）
- reconcile-orchestrator: 範囲内を書かず、`skippedByRenameCount` を残す（3.3, 3.4）

### Integration Tests
- renames-in-progress: 期限が未来の記録には追記でき、期限が過ぎた記録には追記できない。範囲外のページは追記されない（1.3, 1.4）
- rename-finished-handler（実 DB と PageService）:
  - 改名の最中に、まだ移っていない配下と、もう移った配下を編集すると、終了後にどちらも新しいパスで `upsert` が書かれ、旧パスの `upsert` は書かれない（1.1, 2.1, 2.7）
  - 同じページを 2 回編集しても `upsert` は最新の版で 1 回（2.2）
  - 改名の記録を残したまま中断し、`resumeRenameSubOperation` で再開して終えると、中断前の編集も書かれる（2.5）
  - 自分の配下への改名でも同じ規則で書かれる（1.2）
- vault-manager を使う結合テスト（clone-e2e の仕組み）: 改名の最中に配下を編集し、改名の終了後の Vault の木に旧パスのファイルが無く、新パスに最新の内容がある
