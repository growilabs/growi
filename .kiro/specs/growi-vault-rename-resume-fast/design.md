# Design Document

## Amend target

この spec は growi-vault-gateway の契約を変える amend spec である。最後のタスクで変更を書き戻し、このディレクトリを消す（`.claude/rules/spec-lifecycle.md`）。書き戻す先は brief.md の「Amend target」の一覧のとおり。

- growi-vault-gateway の requirements.md: 要件 4.8 をその場で書き換える（番号は変えない）。この spec の要件 1.1〜1.4 と 2.1〜2.2 の中身を 4.8 にまとめ、書ききれない条件は 4.25 以降に足す。要件 4.16 の「要件 4.8 の再開での 1 件ずつの移動」を、変更後の 4.8 の指示（`rename-prefix`、最新の内容の書き直し、1 件ずつの移動）に書き換える
- growi-vault-gateway の research.md: Decision 9 の Selected Approach・Rationale・Trade-offs を、入れ子でない再開はフォルダごとの移動と書き直しにする形に書き換え、この spec の research.md の Design Decisions を移す。Decision 13 の Context (a) と Trade-offs を直す（再開の始めに期限を 1 回延ばすので、止まった改名の再開でも、最初の batch から範囲内の変更が保留される。起動から再開までが 10 分を超えたときに旧パスへ書かれたものは、再開のフォルダの移動と書き直しで回収される）
- growi-vault-gateway の design.md: descendants の改名のハンドラと dispatcher の節
- growi-vault の roadmap.md: 「中断した改名の再開時の、Vault への反映の遅さ」を、入れ子の改名と v4 互換が遅いまま残ることに書き換える。「改名まわりの残りの食い違い」の、起動から再開までが 10 分を超えた場合の箇条を、書き直しで回収されることに直す

## Overview

中断した v5 の改名を GROWI が起動時に再開するとき、Vault への反映を、旧パスと新パスが入れ子でない改名に限って、namespace ごとのフォルダの移動（`rename-prefix`）と、動いたページの最新の内容のまとめ書き（`bulk-upsert`）に変える。指示の数は「残りの descendants の数 × 2」から「namespace の数 + namespace ごとの batch の数」になる。

**Users**: GROWI Vault を使うサイトの管理者と、clone する利用者。大きな配下の改名中に再起動したとき、Vault の反映とほかのページの更新が長く滞らなくなる。

**Impact**: page service が再開を新しい種類の知らせで伝え、Vault のハンドラがその知らせから反映の仕方を選ぶ。dispatcher に、動いたページの最新の内容をまとめて書く入口を 1 つ足す。vault-manager と `@growi/core` の指示の契約は変えない。

### Goals
- 入れ子でない v5 の改名の再開で、Vault への指示を namespace の数とその batch の数に抑える（要件 1.1、1.3）
- 再開の後の Vault の配置と内容を、今の 1 件ずつの移動と同じにする（要件 1.2、1.4）
- 入れ子の改名の再開、中断していない改名、v4 互換の改名、改名中の保留を変えない（要件 2、3）

### Non-Goals
- 入れ子の改名の再開と、v4 互換の改名を速くすること
- vault-manager に新しい種類の指示を足すこと
- 中断の前に DB だけ動いて Vault への知らせが出なかった batch の回収

## Boundary Commitments

### This Spec Owns
- 「v5 の改名の再開」を表す `updateMany` の知らせの種類（`resumed-subtree`）と、それを page service の再開の処理が付けること
- 改名の再開が descendants を動かし始める前に、改名の記録の期限を 1 回延ばすこと
- Vault のハンドラが、知らせの種類と入れ子かどうかから、フォルダごとの移動か 1 件ずつの移動かを選ぶこと
- dispatcher が、動いたページの最新の内容を、改名の処理そのものの指示として、namespace ごとにまとめて書くこと

### Out of Boundary
- vault-manager の指示の処理（`rename-prefix` の合成、`bulk-upsert` の書き込み）と `@growi/core` の指示の型
- rename gate の判定（走っている改名・止まった改名・範囲）と、改名の終了後の反映（growi-vault-gateway の要件 4.9〜4.24）
- 中断していない v5 の改名と、v4 互換の改名の反映（growi-vault-gateway の要件 4.4）
- PageService が改名を再開する条件と、再開で descendants をたどる処理

### Allowed Dependencies
- page service → `server/events/page.ts` の `PageUpdateManyEventExtras`（型だけ）
- Vault のハンドラ → dispatcher（`onPageRenamed`、`onBulkOperation`、新しい `onPagesRelocated`）、namespace mapper、`resolveRevisionId`、`convertToNewAffiliationPath`
- dispatcher → 既存の `writeInstruction` と、まとめ書きの分割（`CHUNK_SIZE`）。rename gate は通さない

### Revalidation Triggers
- vault-manager の `rename-prefix` が、移動元が無いときに何かをする、または移動先と合わせるときに移動元のファイルを残すように変わる（入れ子でない改名でも 2 回当てた結果が変わる）
- PageService の再開が、すでに新パスにある descendants も知らせに載せるように変わる、または batch の DB 更新の後のページを載せるように変わる
- rename gate が、改名の処理そのものの指示も保留するように変わる（growi-vault-gateway の要件 4.16）
- `updateMany` の知らせの第 4 引数を読む購読者が増える
- `PageOperationService.canOperate` が、残っている改名の記録（期限切れを含む）の旧パス・新パスの配下での作成・改名・削除・複製を断らなくなる（中断から再開までのあいだに、改名と関係のないページが旧パスの配下に現れないことを前提にしている。現れると、再開の `rename-prefix` がそのファイルまで新パスへ運ぶ）

## Architecture

### Existing Architecture Analysis
- PageService は v5 の改名の descendants を 100 件ずつの batch で更新し、batch ごとに `updateMany` を、更新の前に読んだページ（旧パスと `revision` を持つ）と、改名の種類（`PageUpdateManyEventExtras`）を付けて出す。今は、中断していない v5 の改名が `subtree`（`operation` 付き）、v4 互換と v5 の再開が `listed-pages`（`operation` 無し）である
- `vault-descendants-rename-handler.ts` は、`subtree` なら、`operation` ごとにまだ動かしていない namespace だけ `dispatcher.onBulkOperation` で `rename-prefix` を出す。`listed-pages` なら、ページごとに `dispatcher.onPageRenamed`（旧パスの `remove` と新パスの `upsert`）を呼ぶ
- dispatcher の `onBulkOperation` は、判定中の書き込みを待ち、待機中の `upsert` を新パスへ付け替えてから `rename-prefix` を書く。rename gate は通さない

### Architecture Pattern & Boundary Map

```mermaid
flowchart LR
  PS[PageService resumeRenameSubOperation] -->|updateMany scope resumed-subtree| H[VaultDescendantsRenameHandler]
  H -->|入れ子| R1[dispatcher onPageRenamed ページごと]
  H -->|入れ子でない 最初に現れた namespace| R2[dispatcher onBulkOperation rename-prefix]
  H -->|入れ子でない batch ごと| R3[dispatcher onPagesRelocated bulk-upsert]
  R1 --> VI[(vault_instructions)]
  R2 --> VI
  R3 --> VI
```

- 選んだ形: 既存のハンドラの分かれ道を 1 つ増やし、`subtree` の処理と `listed-pages` の処理を使い回す。dispatcher には、まとめ書きの入口だけを足す
- 新しいモジュールは作らない。入れ子の判定はハンドラのファイルの中の純粋な関数にする

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend | apps/app（Express、Node 24、TypeScript） | 知らせの種類、ハンドラ、dispatcher | 既存のファイルを変えるだけ |
| Data | MongoDB `vault_instructions` | 既存の `rename-prefix` と `bulk-upsert` の指示 | 指示の種類と中身は変えない |

## File Structure Plan

### Modified Files
- `apps/app/src/server/events/page.ts` — `PageUpdateManyEventExtras` に `{ scope: 'resumed-subtree'; oldPagePathPrefix; newPagePathPrefix; operation }` を足す
- `apps/app/src/server/service/page/index.ts` — `resumeRenameSubOperation` が、`isProcessable()` の確認の後、`renameSubOperation` を呼ぶ前に `PageOperation.extendExpiryDate` で記録の期限を 1 回延ばし、`'resumed-subtree'` を渡す。`renameSubOperation` から `renameDescendantsWithStream` に渡る知らせを組み立てる所で、`subtree` と `resumed-subtree` に新しい `operation` を付ける
- `apps/app/src/features/growi-vault/server/services/vault-descendants-rename-handler.ts` — 入れ子の判定（`isNestedRename`）と、`resumed-subtree` の分かれ道を足す
- `apps/app/src/features/growi-vault/server/services/vault-dispatcher.ts` — `PagesRelocatedEvent` 型と `onPagesRelocated` を足す
- `apps/app/src/features/growi-vault/server/services/vault-dispatcher.spec.ts` — `onPagesRelocated` の単体テスト
- `apps/app/src/features/growi-vault/server/services/vault-descendants-rename-handler.spec.ts`（新規） — ハンドラの分かれ道の単体テスト
- `apps/app/src/features/growi-vault/server/services/rename-gate.integ.ts` — 止まった改名を再開した直後から、rename gate が改名を走っているとみなして範囲内の変更を保留することを確かめる結合テストを足す
- `apps/app/src/features/growi-vault/server/services/vault-descendants-rename-handler.integ.ts` — 入れ子でない再開を本物の PageService で通す結合テストを足す（既存の入れ子の再開のテストは残す）
- `apps/app/src/features/growi-vault/__tests__/rename-resume.integ.ts`（新規） — 本物の vault-manager で、止まった改名のあいだに旧パスへ書かれた内容が再開の後に新パスへ残ることと、1,000 ページの再開の指示の数を確かめる結合テスト
- `apps/app/src/server/service/page/page.integ.ts`、`apps/app/src/features/growi-vault/server/index.spec.ts` — 知らせの種類が増えたことに合わせて、必要なら期待値を直す

## System Flows

```mermaid
sequenceDiagram
  participant PS as PageService
  participant H as RenameHandler
  participant D as Dispatcher
  participant VI as vault_instructions
  PS->>H: updateMany(batch1, resumed-subtree, operation)
  alt 入れ子の改名
    H->>D: onPageRenamed(ページごと)
    D->>VI: remove 旧パス と upsert 新パス
  else 入れ子でない改名
    H->>D: onBulkOperation(初めて現れた namespace)
    D->>VI: rename-prefix
    H->>D: onPagesRelocated(batch のページ, 新パス)
    D->>VI: bulk-upsert(namespace ごと)
  end
  PS->>H: updateMany(batch2, 同じ operation)
  H->>D: onPagesRelocated(batch2 のページ)
  D->>VI: bulk-upsert(namespace ごと)
```

- 同じ `operation` のあいだ、namespace ごとの `rename-prefix` は最初に現れた batch で 1 回だけ出す（`subtree` と同じ記録を使う）
- `bulk-upsert` と `rename-prefix` の順番は結果に影響しない。書き直しが先なら、合成で移動先の最新のファイルが残る。後なら上書きする

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 入れ子でない再開で namespace ごとに `rename-prefix` を 1 回 | PageService、RenameHandler、Dispatcher | `resumed-subtree`、`onBulkOperation` | 再開のフロー |
| 1.2 | 動いたページの新パスを最新の版で書き直す | RenameHandler、Dispatcher | `onPagesRelocated` | 再開のフロー |
| 1.3 | まとめた指示で書き、ページごとの `remove`・`upsert` を出さない | RenameHandler、Dispatcher | `onPagesRelocated`（`bulk-upsert`） | 再開のフロー |
| 1.4 | 再開の後の配置を中断が無かった場合と同じにする | PageService、RenameHandler | 再開の始めの期限の延長、`isNestedRename`、`rename-prefix` の合成 | 再開のフロー |
| 2.1 | 入れ子の再開は 1 件ずつ | RenameHandler | `isNestedRename`、`onPageRenamed` | 再開のフロー（入れ子） |
| 2.2 | 中断の前に動いた descendants に指示を出さない | PageService、RenameHandler | 再開の知らせに載るページ | 再開のフロー（入れ子） |
| 3.1 | 中断していない改名と v4 互換を変えない | PageService、RenameHandler | `subtree`、`listed-pages` | — |
| 3.2 | 再開の指示を保留しない | Dispatcher | `onBulkOperation`、`onPagesRelocated`、`onPageRenamed` は gate を通さない | — |
| 3.3 | 保留と終了後の反映を変えない | （変更なし） | rename gate、`renameFinished` | — |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Key Dependencies |
|-----------|-------|--------|--------------|------------------|
| PageUpdateManyEventExtras | events | 改名の種類を知らせに載せる | 1.1, 3.1 | — |
| PageService（再開） | service | 再開の始めに記録の期限を延ばし、再開を `resumed-subtree` で知らせる | 1.1, 1.4, 2.2, 3.1 | PageUpdateManyEventExtras、PageOperation |
| VaultDescendantsRenameHandler | growi-vault | 知らせの種類と入れ子かどうかで反映の仕方を選ぶ | 1.1〜1.4, 2.1, 2.2, 3.1 | Dispatcher、namespace mapper |
| VaultDispatcher（`onPagesRelocated`） | growi-vault | 動いたページの最新の内容を namespace ごとにまとめて書く | 1.2, 1.3, 3.2 | `writeInstruction` |

### events

#### PageUpdateManyEventExtras

```typescript
export type PageUpdateManyEventExtras =
  | {
      readonly scope: 'subtree';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
      readonly operation: object;
    }
  | {
      /**
       * A resumed v5 rename: the pages listed here were renamed now, while
       * the interrupted run may already have renamed other descendants.
       */
      readonly scope: 'resumed-subtree';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
      readonly operation: object;
    }
  | {
      readonly scope: 'listed-pages';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
    };
```

- `listed-pages` の説明から「a resumed v5 rename」を外す。v4 互換の改名だけが使う

### service

#### PageService（再開）
- `resumeRenameSubOperation` は、`isProcessable()` の確認の後、`renameSubOperation` を呼ぶ前に、`PageOperation.extendExpiryDate(pageOp._id)` で記録の期限を 1 回延ばす。`renameSubOperation` の `autoUpdateExpiryDate` は 5 秒ごとの `setInterval` で、最初の延長は 5 秒後なので、期限切れから 10 分を超えた記録（止まった改名）を再開すると、その 5 秒のあいだ rename gate は改名を止まったとみなし、範囲内の変更を保留しない。旧パスに書かれた `upsert` は、すでに出た `rename-prefix` の後に処理されて旧フォルダを作り直し、入れ子でない再開ではそれを消す指示がどこからも出ない。延ばしておけば、最初の batch から範囲内の変更は保留され、改名の終了後に最新の状態で書かれる。確認の後に延ばすので、再開は拒否されない（gateway の Decision 13 が起動時の延長を退けた理由は、確認の前に延ばすと再開が拒否されることだった）
- `resumeRenameSubOperation` は `renameSubOperation` に `'resumed-subtree'` を渡す
- `renameDescendantsWithStream` は、`subtree` と `resumed-subtree` のとき、呼び出し 1 回ごとに新しい `operation` を付けた知らせを、全 batch の `updateMany` に付ける。`listed-pages` には付けない（今は `listed-pages` 以外をすべて `subtree` にしているので、3 通りに分ける）
- 再開で descendants をたどる処理（すでに新パスにあるページを載せない）は変えない

### growi-vault

#### VaultDescendantsRenameHandler

**Responsibilities & Constraints**
- `listed-pages` → 今のまま、ページごとに `onPageRenamed`
- `subtree` → 今のまま、`operation` ごとに初めて現れた namespace へ `onBulkOperation`
- `resumed-subtree` で `isNestedRename(old, new)` が真 → `listed-pages` と同じくページごとに `onPageRenamed`
- `resumed-subtree` で入れ子でない → `subtree` と同じ処理で `rename-prefix` を出したあと、batch のページのうち空ページでなく版を持つものを `onPagesRelocated` に渡す。新パスは `convertToNewAffiliationPath` で求める。新しく動かす namespace が無い batch（2 つ目以降の batch の多く）でも `onPagesRelocated` は呼ぶ（今の `subtree` の処理は、動かす namespace が無いと早く `return` するので、そのまま使い回さない）
- 失敗は今のハンドラと同じく WARN ログに残し、ほかのページや batch の処理は止めない

```typescript
/** True when one prefix lies under the other, e.g. /a -> /a/b or /a/b -> /a. */
const isNestedRename = (oldPrefix: string, newPrefix: string): boolean =>
  newPrefix.startsWith(`${oldPrefix}/`) || oldPrefix.startsWith(`${newPrefix}/`);
```

- ルートの扱い: `/` の改名は GROWI が許さないので考えない。`/a` と `/ab` は入れ子ではない（区切りの `/` を含めて比べる）

#### VaultDispatcher（`onPagesRelocated`）

```typescript
export interface PagesRelocatedEvent {
  /** Pages already renamed in the DB, each with its path after the rename. */
  readonly pages: ReadonlyArray<{
    readonly page: DispatchedPage;
    readonly pagePath: string;
    readonly revisionId: string;
  }>;
}

export interface VaultDispatcher {
  // existing members ...
  /**
   * Writes the current content of renamed pages at their new paths, as part
   * of the rename itself (not held by the rename gate).
   */
  onPagesRelocated(event: PagesRelocatedEvent): Promise<void>;
}
```

- 各ページの namespace を `computePageNamespaces(page).current` で求め、namespace ごとに entries を集めて `bulk-upsert` を書く（`CHUNK_SIZE` で分ける。既存の `flushCoalesceBuffer` を使う）
- 書く前に、そのページの待機中の `upsert` を `dropPendingUpserts` で捨てる（`handlePageRenamed` と同じ。旧パスの `upsert` が後から書かれないようにする）
- rename gate は通さない（要件 3.2）。`revisionId` が空のページは呼び出し側で除く

## Error Handling

### Error Strategy
- 指示の書き込みの失敗は、既存の `writeInstruction` の再試行と WARN ログに任せる（growi-vault-gateway の要件 4.7）
- ハンドラは失敗を WARN ログに残して続ける（今と同じ）。`rename-prefix` の書き込みに失敗した batch でも `onPagesRelocated` は呼ぶ。新パスに最新の内容があれば、clone で読めない状態にはならない

### Monitoring
- 既存の dispatcher のログ（`rename-prefix namespace=…`、`bulk-upsert namespace=… entries=…`）で、再開でどの指示が出たかを追える

## Testing Strategy

- **単体（ハンドラ）**:
  - `resumed-subtree` で入れ子でない改名: 2 つの batch にまたがっても、namespace ごとの `onBulkOperation` は同じ `operation` で 1 回だけで、batch ごとに `onPagesRelocated` が新パスで呼ばれ、`onPageRenamed` は呼ばれない（要件 1.1、1.3）
  - 空ページと版の無いページは `onPagesRelocated` に渡らない（要件 1.2）
  - `resumed-subtree` で `/a` → `/a/b` と `/a/b` → `/a`: ページごとに `onPageRenamed` が呼ばれ、`onBulkOperation` は呼ばれない（要件 2.1）
  - `/a` → `/ab` は入れ子でないとして扱う
  - `listed-pages` と `subtree` は今のまま（要件 3.1）
- **単体（dispatcher）**: `onPagesRelocated` は、namespace ごとに 1 件の `bulk-upsert` を新パスの entries で書き、rename gate を呼ばない。`CHUNK_SIZE` を超えると分ける（要件 1.3、3.2）
- **結合（本物の PageService）**: 入れ子でない改名を、記録を作って `resumeRenameSubOperation` で再開すると、`vault_instructions` に namespace ごとの `rename-prefix` が 1 件と、残りのページの新パスの `bulk-upsert` が書かれ、ページごとの `remove`・`upsert` は書かれない。既存の入れ子の再開のテストはそのまま通る（要件 1.1、1.3、2.1、2.2）
- **結合（本物の PageService と rename gate）**: 期限が 10 分より古い記録（止まった改名）を `resumeRenameSubOperation` で再開すると、再開が始まった直後から rename gate がその改名を走っているとみなし、範囲内のページを保留する（期限を延ばす変更の確認）
- **結合（本物の vault-manager）**:
  - 中断の前に public のフォルダが動き、止まった改名のあいだに旧パスのページが編集された状態から再開すると、clone の新パスに編集後の内容があり、旧パスのフォルダは無い（要件 1.2、1.4）
  - 入れ子でない改名の再開で、指示の数が namespace の数と batch の数に収まる。CI のテストは 2 batch 分のページ数で指示の数だけを確かめ、テストの時間の上限は延ばさない（`.claude/rules/testing.md` の Timeouts）。1,000 ページでの所要時間は手元で測って PR に書く（要件 1.1）

## Performance & Scalability
- 指示の数: 今は「残りの descendants の数 × 2」。変更後は「namespace の数 + namespace ごとの batch の数」（batch は 100 ページ）。1,000 ページの public のフォルダなら 1 + 10 件ほど
- `bulk-upsert` は vault-manager で 1 commit にまとまる。1 件あたりの所要時間は、ページの本文の読み出しと blob の書き込みの分だけ `rename-prefix` より長いが、1 件ずつの移動（1 件あたり 14〜18 ミリ秒の commit × 2,000）より大幅に短い見込み
