# Design Document: change-proposal-viewer-approval

## Amend target

この spec は、実装が終わった 2 つの spec の約束を変える。終わったら内容を戻し、この spec を消す。

| 対象 | 変える約束 |
|---|---|
| `change-proposal-viewer` | 要件 2.12・3.6・4.1・11.7、「見える Change オペレーション」の言い方、Boundary Context の Out of scope の 2 項目。design の Boundary Commitments（`ApplyResult` を使わない・承認の操作を持たない）、U5 の説明、OQ-V3 |
| `change-proposal-core` | 1 件の取得で、`baseIsLatest` を Proposal 承認者だけでなく Proposal 作成者にも返す。`client/shared/diff/` に、変更後の本文から差分を作る処理を足す |

触れる Revalidation Triggers: viewer の「core の `OperationView` の形」「core の Proposal 承認者の機能」。

## Overview

**Purpose**: 詳細ページで、Proposal 作成者と Proposal 承認者が、`pending` (適用待ち) の Change オペレーションの差分を見て承認できるようにする。Proposal 作成者は、スキップ・破棄と、ページごとの通知設定の切り替えもできる。

**Users**: Change Proposal の Proposal 作成者。とくに、MCP のように自分の画面を持たない Proposal 作成元を使った人。core の Proposal 承認者の機能が有効になったあとは、Proposal 承認者も使う。

**Impact**: 詳細ページに操作の部品を足す。操作は core の既存の REST API を使う。core のサーバーの変更は、取得の応答に任意の項目が 1 つ増えることだけである。

言い方は [requirements.md](./requirements.md) と同じ。調べた事実と判断の理由は [research.md](./research.md) にある。

### Goals
- 承認できる Change オペレーションの差分と、承認の操作を、役割と Proposal 作成元で分岐せずに出す（要件 1・2・5）
- 操作の結果を、core から取り直した状態として表示する（要件 3）
- ページごとの通知設定を、承認と同じ場所で切り替えられるようにする（要件 4）

### Non-Goals
- Proposal 承認者だけの操作と表示（却下・放棄・コメント・記録・一覧と追加・削除・Proposal の目的）、レビュー待ちの一覧、レビューの通知
- 一覧の画面からの承認
- ほかの画面やほかの人の操作を、開いている詳細ページへすぐに映すこと
- AI チャットのカードの見た目と操作の変更

## Boundary Commitments

### This Spec Owns
- 詳細ページの承認の操作（ページごとの「承認」、「すべて適用」）と、Proposal 作成者だけの操作（「スキップ」、「残りを適用せずに閉じる」）の表示・確認・送信・失敗の表示
- 詳細ページの、ページごとの通知設定の切り替え
- 承認できる Change オペレーションの差分と、元のリビジョンが最新でないことの注意の表示
- 見る人に操作を出すかどうかを、core の応答とログインの状態から決める規則（`deriveOperationDecision`・`deriveDecisionRole`）
- 変更後の本文から差分を作る共通の処理（`client/shared/diff/proposed-diff.ts`）
- core の 1 件の取得で、Proposal 作成者にも `baseIsLatest` を返す変更
- 上の文言の 5 言語の翻訳（`change_proposal_viewer.decision.*`）

### Out of Boundary
- 承認・スキップ・破棄・通知設定の変更の判定と実行、同じページの Change オペレーションへ承認を広げる規則、誰に何を返すかの判定（`change-proposal-core`）
- AI チャットのカードの操作と表示（`change-proposal-ai-agent`）。差分を作る処理の呼び出し先だけを変える
- Proposal 作成元ごとの Proposal 作成者向けの操作（`REQUESTER_ACTION_SLOTS`）
- Proposal 承認者だけの操作のための拡張点。あとの spec が、`DecisionPanel` と `OperationDecision` に足す

### Allowed Dependencies
- core の REST API: `GET /change-proposals/:id`、`POST /:id/approve`、`POST /:id/skip`、`POST /:id/discard`、`PUT /:id/per-page-notifications`
- 元の本文の取得: 既存の `GET /revisions/:id`
- core の型 `ChangeProposalView`・`OperationView`・`ViewerRole` と、`client/shared/` の部品
- 既存の `useIsGuestUser`・`useIsReadOnlyUser`、`mutateRecentlyUpdated`、`mutateAllRevisionMarks`、`reactstrap` の `Modal`、`diff`。新しい外部ライブラリは足さない
- 依存の向き: `interfaces` → `client/shared` → `client/viewer/domain` → `client/viewer/stores` → `client/viewer/components`。viewer は `change-proposal-ai` を import しない（`REQUESTER_*` の表の動的な import を除く）

### Revalidation Triggers
- core の `viewerRole` の値と、`proposedBody`・`baseIsLatest`・`approval` を返す条件
- 「`pending` の Change オペレーションがあるのは `open` のときだけ」という core の決まり
- 承認の API の `operationKeys` の意味（省いたときの対象、同じページへの広がり）と、4 つの API の失敗の code
- `proposed-diff.ts` の関数の形（AI チャットの `OperationDiff` も使う）

## Architecture

### Existing Architecture Analysis
- `ChangeProposalDetail` が 1 件の取得（`useSWRxChangeProposal`）を持ち、`OperationItem` などに渡す。取り消しは `proposal-actions.ts` の関数で送り、関係する表示を `refreshAfterRevert` で更新する。この形に合わせる。
- `OperationDiff` は、適用済みの Change オペレーションの差分を `POST /revisions/diff` で取る。適用待ちの分だけ、別の作り方を足す。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph Viewer
        Detail[ChangeProposalDetail]
        Panel[DecisionPanel]
        Switch[PerPageNotificationsSwitch]
        Modal[ConfirmOperationsModal]
        Item[OperationItem]
        OpDecision[OperationDecision]
        Diff[OperationDiff]
        Hook[useProposalDecision]
        Actions[proposal actions]
        Domain[decision domain]
    end
    subgraph CoreShared
        ProposedDiff[proposed diff]
    end
    subgraph AiAgent
        ChatDiff[chat OperationDiff]
    end
    CoreApi[Core REST API]

    Detail --> Hook
    Detail --> Domain
    Detail --> Panel
    Detail --> Item
    Panel --> Switch
    Panel --> Modal
    Item --> OpDecision
    Item --> Diff
    Hook --> Actions
    Actions --> CoreApi
    Diff --> ProposedDiff
    ChatDiff --> ProposedDiff
```

- **採用した形**: 既存の詳細ページの拡張。操作の状態を `ChangeProposalDetail` の 1 つの hook に集め、全体の操作と Change オペレーションごとの操作に渡す。同時に押せなくする制御（要件 2.8・4.3）が 1 か所で済む。
- **置き場所**: 全体の操作は `ProposalSummaryHeader` のすぐ下の `DecisionPanel`。Change オペレーションごとの操作は `OperationItem` の中の、差分の上の `OperationDecision`。部品は自分の置き場所を決めず、呼ぶ側だけが決める。配置は、部品を先に作り、`dev/8.1.x` に取り込む前にデザイナーと合わせる。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React・SWR・reactstrap・`diff`・diff2html（既存） | 操作、確認、差分の表示 | 新しい依存は無い |
| Backend | Express・Prisma（既存の core） | `baseIsLatest` を Proposal 作成者にも返す | 新しい API と、データの形の変更は無い |

## File Structure Plan

`CP` は `apps/app/src/features/change-proposal/` を指す。

### Directory Structure
```
CP/client/
├── shared/diff/
│   └── proposed-diff.ts                    # Fetch the base body, normalize line endings, build the unified diff
└── viewer/
    ├── domain/
    │   └── derive-decision.ts              # Pure rules: the viewer's decision role and each operation's decision state, and whether the switch is offered
    ├── stores/
    │   └── use-proposal-decision.ts        # Runs one action at a time, keeps the last failure, refreshes
    └── components/
        ├── OperationDecision.tsx           # Per-operation approve / skip, notices
        ├── BusyButton.tsx                  # A button that keeps the focus while an action runs
        ├── use-focus-fallback.ts           # Moves the focus to a heading when the control that held it goes away
        └── detail/
            ├── DecisionPanel.tsx           # Approve all / discard with their confirmations; places the switch
            ├── DecisionFailureMessage.tsx  # The last failure and its reason
            ├── PerPageNotificationsSwitch.tsx
            └── ConfirmOperationsModal.tsx  # Confirmation listing paths, extracted from RevertAllButton
```
それぞれに `*.spec.ts(x)` を隣に置く。見た目が要る部品には `*.module.scss` を置く。

### Modified Files
- `CP/client/viewer/components/detail/ChangeProposalDetail.tsx` — hook を持ち、`DecisionPanel` と `OperationItem` に渡す。前の内容があるときは、取り直しの失敗で表示を消さない
- `CP/client/viewer/components/OperationItem.tsx` — `decision` を受け取り、`OperationDecision` と適用待ちの差分を出す
- `CP/client/viewer/components/OperationDiff.tsx`、`CP/client/viewer/stores/use-swrx-operation-diff.ts` — 適用待ちの差分の作り方を足す
- `CP/client/viewer/components/detail/ProposalSummaryHeader.tsx` — 切り替えを出すときは `PerPageNotificationsLabel` を出さない
- `CP/client/viewer/components/detail/RevertAllButton.tsx` — ダイアログを `ConfirmOperationsModal` に置き換え、失敗の表示を `ChangeProposalDetail` に移す
- `CP/client/viewer/components/detail/RevertRequestModal.tsx` — ボタンを出す条件（要件 5.6）
- `CP/client/viewer/stores/proposal-actions.ts` — 4 つの操作を送る関数。`refreshAfterRevert` を、適用と取り消しの両方で使う `refreshAfterPageChange` に改名する
- `CP/client/viewer/stores/use-revert-progress.ts` — 上の改名に合わせる
- `CP/client/viewer/stores/proposal-action-state.ts`・`use-revert-all.ts`（新規）— Change Proposal ごとの操作中・届いた結果と、取り消しの送信
- `CP/client/viewer/domain/index.ts`、`CP/client/shared/diff/index.ts` — barrel の export
- `apps/app/src/features/change-proposal-ai/client/chat/OperationDiff.tsx` — 元の本文の取得と差分を作る処理を `proposed-diff.ts` に置き換える（表示は同じ）
- `CP/server/services/proposal-query.ts`、`CP/server/services/to-operation-view.ts` — `baseIsLatest` を Proposal 作成者にも返す
- `CP/server/routes/get-proposal.ts` — OpenAPI の説明を、今の応答に合わせる
- `apps/app/public/static/locales/{en_US,ja_JP,zh_CN,fr_FR,ko_KR}/translation.json`、`apps/app/i18next.config.ts` — 文言と、動的に引くキーの宣言

## System Flows

### 操作の流れ

```mermaid
sequenceDiagram
    participant User
    participant UI as DecisionPanel or OperationDecision
    participant Hook as useProposalDecision
    participant Core as Core REST API

    User->>UI: press
    opt approve all or discard
        UI->>User: confirm with paths
        User->>UI: confirm
    end
    UI->>Hook: run the action
    Hook->>Hook: busy on, clear the last failure
    Hook->>Core: request
    alt accepted
        Hook->>Core: refetch the detail
        opt approve
            Hook->>Hook: refresh Recent Changes and marks
        end
    else refused by core
        Hook->>Hook: keep the reason
        Hook->>Core: refetch the detail
    else no answer
        Hook->>Hook: keep that the outcome is unknown
        Hook->>Core: refetch the detail
    end
    Hook->>UI: busy off
```

- どの結果でも取り直す。応答が無いときは、core で操作が済んでいるかどうかが画面からは分からないためである（要件 3.6・4.4）。取り直しが失敗しても、前の表示を残す。
- 操作中かどうかと、まだ画面に渡していない結果（失敗、取り消しの結果）だけを、Change Proposal ごとに Jotai の atom に持つ。操作の途中でページを離れて戻っても、操作中のままになり、離れている間に届いた結果も表示される。画面に渡した結果は部品の状態にし、ページを離れたら消える。
- 詳細の取り直しは、詳細ページが表示されていないときも行う。離れている間に操作が終わったとき、戻った画面に古い状態のボタンが出ないようにするためである。この取り直しが失敗したときは、SWR のふつうの取り直しに任せる（失敗の記録と 1 回の再試行が付く）。
- 操作中の印は、取り直しが終わるまで続ける。古い状態のボタンをもう一度押せないようにするためである。

### Change オペレーションごとの表示の決め方

| core の応答 | 承認できる人 | 読み取り専用・ログインなし |
|---|---|---|
| `pending` で `approval` が無い | 差分、「承認」、Proposal 作成者には「スキップ」 | 状態と理由だけ |
| `pending` で `approval` がある | 差分、「承認済みで適用を待っている」 | 状態と理由だけ |
| `pending` 以外 | 今までの表示 | 今までの表示 |

## Requirements Traceability

| Requirement | Summary | Components | Interfaces / Flows |
|-------------|---------|------------|--------------------|
| 1.1 | 編集の差分 | OperationDiff, proposed-diff | `toDiffSource`, `buildProposedDiff` |
| 1.2 | 新規作成の差分 | OperationDiff, proposed-diff | 空の本文との差分 |
| 1.3 | 元のリビジョンが最新でない注意 | OperationDecision, core の取得 | `baseIsLatest === false` |
| 1.4 | 差分だけの失敗 | OperationDiff | `unavailable` |
| 1.5 | 読み取り専用では差分と操作を出さない | OperationItem, derive-decision | `deriveDecisionRole` が `null` |
| 1.6 | 返らないものを示さない | derive-decision, OperationItem | core の応答だけを使う |
| 2.1 | ページごとの承認 | OperationDecision | `approvable` |
| 2.2 | すべて適用 | DecisionPanel | `approvable` が 1 つ以上 |
| 2.3 | スキップと破棄 | OperationDecision, DecisionPanel | role が `requester` |
| 2.4 | 確認なしの承認 | OperationDecision, useProposalDecision | `approve([key])` |
| 2.5 | 確認なしのスキップ | OperationDecision, useProposalDecision | `skip([key])` |
| 2.6 | すべて適用の確認 | DecisionPanel, ConfirmOperationsModal | `approve('all')` |
| 2.7 | 破棄の確認 | DecisionPanel, ConfirmOperationsModal | `discard()` |
| 2.8 | 待つ間は押せない | useProposalDecision | `isBusy` |
| 2.9 | 承認済みで適用待ち | derive-decision, OperationDecision | `awaiting-apply` |
| 2.10 | `open` でなければ出さない | derive-decision | `pending` が無い |
| 2.11 | 承認できる人でなければ出さない | derive-decision | `deriveDecisionRole` |
| 2.12 | Proposal 承認者には Proposal 作成者だけの操作を出さない | OperationDecision, DecisionPanel | role が `reviewer` |
| 3.1 | 結果で表示を更新 | useProposalDecision, ChangeProposalDetail | 詳細の取り直し |
| 3.2 | Recent Changes と印の更新 | useProposalDecision | `refreshAfterPageChange` |
| 3.3 | 共同編集中で残った場合 | OperationItem, OperationDecision | `reason` の表示と `approvable` |
| 3.4 | Proposal 承認者の承認で適用されなかった場合 | OperationItem | 取り直した状態と理由 |
| 3.5 | core が断った場合 | useProposalDecision, ChangeProposalDetail | 理由の文言と取り直し |
| 3.6 | 応答を受け取れない場合 | useProposalDecision, ChangeProposalDetail | 取り直し。取れなければ表示を残す |
| 3.7 | 取り消しの応答を受け取れない場合 | useRevertAll, ChangeProposalDetail | `RevertActionResult` の `no-response` |
| 4.1 | 切り替えの表示 | PerPageNotificationsSwitch, DecisionPanel | `requesterState` |
| 4.2 | 切り替えと説明 | PerPageNotificationsSwitch, useProposalDecision | `setPerPageNotifications` |
| 4.3 | 待つ間は押せない | useProposalDecision | `isBusy` |
| 4.4 | 失敗の表示 | useProposalDecision, ChangeProposalDetail | 理由の文言と取り直し |
| 4.5 | 切り替えを出さない場合 | DecisionPanel, ProposalSummaryHeader | `PerPageNotificationsLabel` を続ける |
| 5.1 | Proposal 作成元で変えない | derive-decision, DecisionPanel, OperationDecision | `entry` を読まない |
| 5.2 | 宣言の表とは別に出す | ChangeProposalDetail, OperationItem | `REQUESTER_ACTION_SLOTS` を使わない |
| 5.3 | 役割は core の応答で決める | derive-decision | `viewerRole` |
| 5.4 | 5 言語 | locale の JSON | `change_proposal_viewer.decision.*` |
| 5.5 | 取った時点の状態を表示 | ChangeProposalDetail | 繰り返しの取り直しをしない |
| 5.6 | 取り消しの依頼を出す条件 | RevertRequestModal | 適用済みの Change オペレーションが 1 つ以上 |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Key Dependencies |
|-----------|-------|--------|--------------|------------------|
| derive-decision | domain | 操作を出すかどうかの規則 | 1.5, 1.6, 2.1–2.3, 2.9–2.12, 5.1, 5.3 | interfaces (P0) |
| proposed-diff | core shared | 変更後の本文から差分を作る | 1.1, 1.2, 1.4 | `diff`, `GET /revisions/:id` (P0) |
| useProposalDecision | stores | 送信、同時に押せない制御、失敗、取り直し | 2.4–2.8, 3.1, 3.2, 3.5, 3.6, 4.2–4.4 | proposal-actions (P0) |
| DecisionPanel | components | 全体の操作、切り替え | 2.2, 2.3, 2.6, 2.7, 4.1, 4.5 | useProposalDecision (P0) |
| OperationDecision | components | Change オペレーションごとの操作と注意 | 1.3, 2.1, 2.3–2.5, 2.9, 2.12 | derive-decision (P0) |
| core の取得の変更 | server | Proposal 作成者に `baseIsLatest` を返す | 1.3 | 既存の `reviewTargetValuesOf` (P0) |

### Domain

#### derive-decision

```typescript
type DecisionRole = Exclude<ViewerRole, 'other'>; // 'requester' | 'reviewer'

type OperationDecisionState = 'approvable' | 'awaiting-apply';

// null: this viewer may not act (guest, read-only user, or neither requester nor reviewer)
declare const deriveDecisionRole: (
  viewerRole: ViewerRole,
  viewer: { readonly isGuest: boolean; readonly isReadOnly: boolean },
) => DecisionRole | null;

// null: not pending, so there is nothing to decide
declare const deriveOperationDecision: (
  operation: OperationView,
) => OperationDecisionState | null;

// What a discard ends: also those approved but not applied yet
declare const selectPendingOperations: (
  operations: readonly OperationView[],
) => readonly OperationView[];

declare const selectApprovableOperations: (
  operations: readonly OperationView[],
) => readonly OperationView[];

// Other approvable operations that core approves together with this one (same page)
declare const hasSamePageApprovable: (
  operation: OperationView,
  operations: readonly OperationView[],
) => boolean;

// null: this viewer cannot switch the setting now
declare const selectSwitchablePerPageNotifications: (
  proposal: Pick<ChangeProposalView, 'requesterState'>,
  role: DecisionRole | null,
) => PerPageNotificationsView | null;
```

- ライフサイクルは見ない。`pending` があることが `open` であることを含む（research.md の「`pending` とライフサイクルの関係」）。
- `hasSamePageApprovable` は、画面の説明を出すかどうかにだけ使い、送る対象には使わない。同じページかどうかは `page.id`、新規作成は `path` で決める。

### Core shared

#### proposed-diff

```typescript
type RevisionBodyResult =
  | { readonly type: 'body'; readonly body: string }
  | { readonly type: 'unavailable' };

declare const fetchRevisionBody: (
  revisionId: string,
  pageId: string,
) => Promise<RevisionBodyResult>;

// Normalizes CRLF to LF on both sides before building the unified diff
declare const buildProposedDiff: (input: {
  readonly label: string;
  readonly baseBody: string;
  readonly proposedBody: string;
}) => string;
```

- viewer では `use-swrx-operation-diff.ts` が使う。今の `toDiffPair` を、作り方を表す `toDiffSource` に広げる。

```typescript
type DiffSource =
  | { readonly type: 'revisions'; readonly pair: RevisionDiffRequestPair }
  | {
      readonly type: 'proposed';
      readonly label: string;
      // null for a create: the diff is against an empty body
      readonly base: { readonly pageId: string; readonly revisionId: string } | null;
      readonly proposedBody: string;
    }
  | { readonly type: 'no-diff' }
  | { readonly type: 'unavailable' };
```

- `pending` の編集と新規作成は `proposed`、要る値が欠けていれば `unavailable`。`pending` の移動と完全な削除は `no-diff`（パスの表示で中身が分かる）。
- 差分は、開いたときにだけ取って作る（今の動きと同じ）。

### Stores

#### proposal-actions への追加と useProposalDecision

```typescript
type DecisionFailureReason = 'not-found' | 'not-open' | 'not-allowed' | 'unknown';

type DecisionActionResult =
  | { readonly type: 'done' }
  | { readonly type: 'refused'; readonly reason: DecisionFailureReason }
  | { readonly type: 'no-response' };

// 'no-response' carries no action: whether the action was done is unknown
type DecisionFailure =
  | {
      readonly type: 'refused';
      readonly action: 'decision' | 'per-page-notifications';
      readonly reason: DecisionFailureReason;
    }
  | { readonly type: 'no-response' };

type ProposalDecision = {
  readonly isBusy: boolean;
  readonly failure: DecisionFailure | null;
  readonly approve: (target: readonly string[] | 'all') => Promise<void>;
  readonly skip: (operationKeys: readonly string[]) => Promise<void>;
  readonly discard: () => Promise<void>;
  readonly setPerPageNotifications: (enabled: boolean) => Promise<void>;
};

declare const useProposalDecision: (proposalId: string) => ProposalDecision;
```

- **失敗の分け方**: `apiv3-client` は、サーバーが答えた失敗を `ErrorV3` の入った配列で、通信の失敗を空の配列で返す。`ErrorV3` が 1 つでもあれば `refused`、無ければ `no-response` にする（配列かどうかだけでは見分けられない）。code は `notfound`・`not_open`・`user_not_allowed` を上の 3 つに対応させ、ほかは `unknown` にする。
- **事前条件**: `isBusy` の間の呼び出しは何もしない。描画の前に 2 回目が押されても送らないように、描画時の値ではなく atom の今の値で確かめる。
- **事後条件**: どの結果でも詳細を取り直す。`approve` では `refreshAfterPageChange` を使い、Recent Changes と印も更新する。適用されたかどうかでは分けない。
- 操作中かどうかと、まだ画面に渡していない失敗は、`stores/proposal-action-state.ts` が Change Proposal ごとに持つ（取り消しの `use-revert-all.ts` も使う）。失敗は、次の操作を始めたときと、画面を離れたときに消える。離れたあとに届いた失敗は、戻ったときに出す。
- 応答の `ApplyResult` は読まない（research.md の「承認の応答を解釈せず、取り直した内容だけを表示する」）。

### Components

#### DecisionPanel

```typescript
type DecisionPanelProps = {
  readonly proposal: ChangeProposalView;
  readonly role: DecisionRole;
  readonly decision: Omit<ProposalDecision, 'failure'>;
};
```

- `ChangeProposalDetail` は、`role` が `null` でないときだけ描画する。承認できる Change オペレーションも切り替えも無ければ、何も出さない。
- 「すべて適用」の確認は、承認できる Change オペレーションのパスを並べる。「残りを適用せずに閉じる」の確認は、残りを以後適用しないことを書き、`pending` のものすべてのパスを並べる。破棄は、承認済みで適用を待っているものも取りやめるためである。
- 確認の一覧は、開いたときのものを固定せず、今の表示の内容から毎回作る。どれが対象になるかは、送ったあとに core が決めるためである。
- 失敗の表示は、全体の操作のときも Change オペレーションごとの操作のときも、`ChangeProposalDetail` がこの部品のすぐ上に `role="alert"` で出す。この部品は `role` が `null` になると消えるが、断られた理由が、Proposal 承認者から外されたことである場合があるためである。
- 確認のダイアログは、確定したらすぐに閉じてから送る。失敗の表示はページの側に出るので、開いたままだと隠れるためである。
- 操作中は、押したボタンを区別せず、この部品の右上に処理中の印を出す。
- 操作中のボタンと切り替えは、`disabled` ではなく `aria-disabled` にし、押しても何もしない（`BusyButton`）。確認のダイアログの 2 つのボタンと「戻せるものを全部戻す」も同じである。`disabled` にすると、押した本人のキーボードのフォーカスが失われるためである。
- `PerPageNotificationsSwitch` は、Proposal 作成者で、`requesterState` のライフサイクルが `open` で、`isEnabledBySettings` が真のときだけ出す（`selectSwitchablePerPageNotifications`）。値は core の値だけを使い、先回りして変えない。

#### OperationDecision

```typescript
type OperationDecisionProps = {
  readonly operation: OperationView;
  readonly state: OperationDecisionState;
  readonly role: DecisionRole;
  readonly approvesSamePage: boolean;
  readonly titleId: string;
  readonly decision: Pick<ProposalDecision, 'isBusy' | 'approve' | 'skip'>;
};
```

- `OperationItem` は、任意の `decision` として、上から `operation` と `titleId` を除いた値を受け取る。値があるときだけ、`OperationDecision` と適用待ちの差分を出す。無ければ今までの表示（状態と理由だけ）になる。
- `titleId` は `OperationItem` の見出しの id で、「承認」と「スキップ」の `aria-describedby` に使う。同じ名前のボタンが並ぶので、どのページのものかを読み上げで示す。
- `approvable` のとき、`baseIsLatest === false` なら見送りになることがある注意を、`approvesSamePage` なら同じページのほかの Change オペレーションも一緒に適用される説明を出す。
- `awaiting-apply` のときは、操作の代わりに、承認済みで適用を待っていることと、読み直すと結果が分かることを出す。

#### そのほかの部品（summary）
- `ConfirmOperationsModal`: 題・説明・パスの一覧・確定のボタンの文言と種類・送信中かどうかを受け取る。最初のフォーカスは「キャンセル」に置く。送信中は閉じない。
- `ProposalSummaryHeader`: 切り替えを出すときは、同じ値の `PerPageNotificationsLabel` を出さない。出すかどうかは `ChangeProposalDetail` が `showsPerPageNotifications` で渡す。
- `useFocusFallback`: 囲んだ範囲の中でフォーカスを持っていた部品が消えたら、消えない見出しに移す。フォーカスを持つ部品を `disabled` にすると、ブラウザーがフォーカスを外し、見る人が離れたのと区別できなくなるので、`BusyButton` を使う。`OperationItem` はパスの見出しに、`ChangeProposalDetail` は一覧の見出しに移す。
- `RevertAllButton`: core が断ったときの表示も、応答が無いときの表示も、`ChangeProposalDetail` が出す。取り直したあとに戻せるものが無くなると、この部品は消えるためである。取り消しの結果が出たあとと、応答が無かったあとは、取り直しの結果が「見つからない」でも前の表示を残す。ページを消してから元の Change オペレーションに印を付けるまでの間に、「見つからない」が返ることがあるためである。断られたあとは、core で何も変わっていないので残さない。
- `RevertRequestModal`: 今の条件に、状態が `APPLIED_AT_LEAST_ONCE_STATUSES` に入る Change オペレーションが 1 つ以上あることを足す（要件 5.6）。
- `ChangeProposalDetail`: 取得の失敗の表示は、前の内容が無いときだけにする。中身の部品に `key={proposalId}` を付け、別の Change Proposal に移ったら、開いていた確認と入力と結果を捨てる。1 つの Change Proposal のパスを見せて、別の Change Proposal に送らないためである。

### Server

#### core の取得の変更
- `proposal-query.ts` の `reviewTargetsOf` が、`role` が `requester` のときも `reviewTargetValuesOf` の結果を返す。見えるページは読み込み済みなので、問い合わせは増えない。
- `to-operation-view.ts` は、Proposal 作成者には `baseIsLatest` だけを足す。`index` と `order` は元の番号のままにする。`other` には何も足さない。
- `baseIsLatest` は、今と同じく `pending` の編集にだけ付く。ページが完全に削除されていて最新のリビジョンが無いときは付けない。承認の結果は見送りではなく適用失敗になり、「ページが変わった」という注意（要件 1.3）は当てはまらないためである。

## Data Models

保存する形は変えない。応答の `OperationView.baseIsLatest`（任意の項目）が、Proposal 作成者にも返るようになる。型は変わらない。

## Error Handling

| 失敗 | 表示 | 取り直し |
|---|---|---|
| `notfound`・`not_open`・`user_not_allowed` | 理由の文言 | する |
| サーバーのそのほかの失敗 | 操作できなかったこと | する |
| 応答を受け取れない（どの操作でも） | 結果を確認できなかったこと | する |
| 取り消しの応答を受け取れない | 結果を確認できなかったことと、待ってから今の状態を確かめること | する |
| core が取り消しを断った | 取り消せなかったこと（今までどおり） | しない |
| 差分の取得の失敗 | その差分の部分だけ「差分を表示できません」 | しない |

Proposal 承認者から外されたあとの操作のように、取り直しの結果が「見つからない」になったときは、詳細ページ全体を「見つからない」表示にする。理由を残して表示すると、Change Proposal があることを示してしまうためである。

## Testing Strategy

### Unit Tests
- `derive-decision`: 3 つの役割とログイン・読み取り専用の組み合わせ（2.11・5.3）。`pending`・`approval` あり・`pending` 以外の分け方（2.9・2.10）。同じページの判定で、新規作成はパスを使うこと
- `proposed-diff`: 元の本文の CRLF が差分に出ないこと、新規作成が全行の追加になること（1.1・1.2）
- `toDiffSource`: `pending` の編集・新規作成・移動と、値が欠けた場合（1.4）
- `useProposalDecision`: 操作中の 2 回目を送らないこと（2.8・4.3）、断られたときも応答が無いときも取り直すこと（3.5・3.6）、ページを離れて戻っても操作中と失敗が保たれること（2.8・3.5）、承認のあとに Recent Changes と印を更新すること（3.2）

### Component Tests
- `ChangeProposalDetail`: Proposal 作成者には 4 つの操作、Proposal 承認者には承認の操作だけ、ほかの人と読み取り専用ユーザーには操作も差分も出ないこと（1.5・2.1〜2.3・2.11・2.12）
- 同じ表示が、4 つの Proposal 作成元で変わらないこと（5.1・5.2）
- 「すべて適用」と破棄は、確認を確定するまで送らないこと（2.6・2.7）。「承認」と「スキップ」はすぐに送ること（2.4・2.5）
- 共同編集中で戻った Change オペレーションに、理由と「承認」が出ること（3.3）。失敗しても前の内容が残ること（3.6）
- 切り替えの表示の条件と、`PerPageNotificationsLabel` と二重に出ないこと（4.1・4.5）
- `pending` だけが見える Proposal 承認者に、取り消しの依頼が出ないこと（5.6）
- `ChangeProposalDetail.non-disclosure.spec.tsx` に、Proposal 作成者でも Proposal 承認者でもない人の場合を足す（1.6）
- `RevertAllButton` と AI チャットの `OperationDiff` の既存のテストが、確かめる内容を変えずに通ること（`OperationDiff` のテストの、共通の部品のモックだけは直す）

### Integration Tests
- core の取得: Proposal 作成者に、元のリビジョンが最新のときは `baseIsLatest: true`、ページが変わったあとは `false` が返り、`index` と `order` が変わらないこと（1.3）。Proposal 作成者でも Proposal 承認者でもない人には返らないこと

### 実際の画面での確認
- 開発用のサーバーで、Proposal 作成者として、承認・スキップ・すべて適用・破棄・切り替えを一通り行う
- `app:changeProposalReviewersEnabled` を手元だけで有効にして、Proposal 承認者として承認し、Proposal 作成者だけの操作が出ないことを確かめる

## Security Considerations
- 操作を出さないことは、使いやすさのためであり、守りではない。受け付けるかどうかは core が毎回確かめる。
- 差分の HTML は、既存の `UnifiedDiffView`（diff2html が本文をエスケープする）だけで作る。
- `baseIsLatest` を返す相手は、その Change オペレーションのページを閲覧できる Proposal 作成者だけが増える。ほかの人への応答は変わらない。
- 応答の中身を変えるので、実装のあとに `/security-review` を行う。

## Open Questions / Risks
- 承認の部分の配置は、`dev/8.1.x` に取り込む前にデザイナーと合わせる。部品は先に作る（2026-12-26 に決めた）。あとから Proposal 承認者の操作が `DecisionPanel` と `OperationDecision` に加わる前提で見てもらう。
- 新規作成を承認した Proposal 承認者が、作られたページを閲覧できない場合、詳細ページが「見つからない」に変わることがある（research.md の Risks）。
