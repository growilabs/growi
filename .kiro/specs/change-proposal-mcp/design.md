# Design Document: change-proposal-mcp

## Overview

**Purpose**: 外部の AI クライアントが、GROWI の MCP サーバーの道具から Change Proposal を作り、Proposal 作成者として承認・スキップ・破棄できるようにする。

**Users**: Claude Desktop などの外部の AI クライアントを、アクセストークンで GROWI の MCP サーバーにつなぐ利用者。

**Impact**: MCP サーバーに書き込みの道具を 4 つ足す。合わせて、AI チャット（`change-proposal-ai`）の中にある「入口に関係しない案の組み立て」を core に移し、AI チャットと MCP の両方が使う。MCP サーバーは、許された scope を道具に渡し、本文の取得の道具でリビジョンの ID を返すようにする。

### Goals
- MCP の道具から、アクセストークンの持ち主を Proposal 作成者、Proposal 作成元を MCP として Change Proposal を作る。
- 編集を、置き換えの指示の列と、元のリビジョンを添えた全文のどちらでも受け付ける。
- `open` (進行中) の Change Proposal を、Proposal 作成者が MCP の道具から承認・スキップ・破棄する。
- AI チャットと MCP が、同じ案の組み立ての処理を使う。AI チャットの道具の結果は変えない。

### Non-Goals
- AI チャットの保留の判定と、本文が大きく減る編集を断る守りを MCP でかけること。
- Proposal 承認者の指定、`follow-up` (後続) Proposal・`rework` (見直し) Proposal のつながり、ページごとの通知設定を MCP から変えること（research.md の Decision 8）。
- 取り消し、Change Proposal を読む道具。
- 詳細ページの承認のボタン（`change-proposal-viewer-approval`）。
- OAuth の認証そのもの（`remote-mcp-server-oauth`）。

## Boundary Commitments

### This Spec Owns
- MCP の 4 つの道具（`create_change_proposal`・`approve_change_proposal`・`skip_change_proposal_operations`・`discard_change_proposal`）の宣言、入力と出力の形、core の誤りから道具の結果への対応表。
- 道具の側の確かめ: 書き込みの scope、承認・スキップ・破棄の対象が呼んだ人の `open` の案で、指定のキーが `pending` であること。
- core に移す、入口に関係しない案の組み立て（`resolveOperationInputs`）の約束と、全文の編集の確かめ（元のリビジョンが最新であること、同じページの全文の編集と他の編集を混ぜないこと）。
- MCP サーバーへの足し込み: `McpCallerContext.scopes`、道具の依存に core のサービス、道具の一覧と `INSTRUCTIONS`、4 つの `ACTION_MCP_TOOL_*`、`get_page_content` の出力の `revisionId`。

### Out of Boundary
- Change Proposal の保存・状態・適用・取り消し・自動適用の設定・上限・通知（`change-proposal-core`）。
- 閲覧できるかと、ユーザーページの書き込みの規則の判定そのもの（core と、ページのモデルが持つ。この spec は新しい判定を足さない）。
- AI チャットの保留の判定、AI チャットだけの本文の確かめ（`change-proposal-ai-agent`。移した処理に関数として渡す）。
- MCP サーバーの認証の方式、回数制限、エンドポイント（`remote-mcp-server-route`、`remote-mcp-server-oauth`）。
- 詳細ページの承認（`change-proposal-viewer-approval`）と、詳細ページ・一覧・通知の表示（`change-proposal-viewer`）。

### Allowed Dependencies
- `change-proposal-mcp` → `change-proposal`（server の barrel と `interfaces`）、`mcp-server` の道具の型（`McpToolDeclaration`・`McpCallerContext`・`McpToolDeps`）、`@growi/core`（scope の定数）、`growiInfoService`（サイトの URL）。
- `mcp-server` → `change-proposal-mcp`（barrel の道具の一覧だけ）。
- `change-proposal-ai` → `change-proposal`（server の barrel の `resolveOperationInputs`）。
- 禁止: `change-proposal-mcp` と `change-proposal-ai` の間の読み込み。core から入口の feature への読み込み。MCP の SDK（`@modelcontextprotocol/*`）の値の読み込み（型は `import type` だけ）。

### Revalidation Triggers
- `resolveOperationInputs` の入力・結果・断る理由とその順番の変更 → `change-proposal-ai-agent` の道具の結果を確かめ直す。
- `McpToolDeclaration`・`McpToolDeps`・実行役（`register-mcp-tools.ts`）・`McpCallerContext` の変更 → この spec の 4 つの道具を確かめ直す。`feat/remote-mcp-server` が dev/8.1.x に合流するときも確かめ直す。
- `McpCallerContext.scopes` の意味の変更、OAuth の認証への置き換え → 書き込みの scope の確かめ（要件 1.2）。
- 共有の `readPageContent` の結果と `pageContentSchema` の変更 → `get_page_content` の `revisionId` と、AI チャットの `getPageContentTool`（`ai-agentic-search`）。
- core の `createProposal`・`approve`・`skip`・`discard`・`getForViewer` の入力・結果・誤りの変更 → 対応表。
- ユーザーページの判定を閲覧の中心の関数へ移す変更（別のセッションで進行中の spec）→ 要件 4.1・4.2 の結果が変わらないこと。
- MCP の認証が、読み取り専用のユーザーや有効でないユーザーを通すようになる変更（読み取りの道具だけを許すなど）→ 要件 1.4 の場面が実際に起きるようになるので、4 つの道具が `user-not-allowed` を返し、何も作らず変えないことを確かめ直す。

## Architecture

### Existing Architecture Analysis
- MCP サーバー（`feat/remote-mcp-server`、まだ dev/8.1.x に無い）は、道具を宣言の一覧で持ち、1 つの実行役が登録・ログ・活動の記録・誤りの扱いをする。認証は読み取りの scope だけを確かめ、道具には呼んだ人と IP しか渡さない。
- core は Proposal 作成元を知らない。作成はプロセスの中から呼ぶサービスで、REST の作成の API は無い。対象の確かめ（閲覧、ユーザーページ）と上限は core が持つ。
- AI チャットは、AI の入力（ページの参照と置き換えの指示）を core の入力（ページの ID と全文）に組み立ててから core を呼ぶ。この組み立ては入口に関係しないが、AI チャットの中にある。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    Client[External AI client]
    subgraph McpServer[mcp-server]
        Auth[Authenticator]
        Runner[Tool runner]
        ReadTool[get_page_content]
    end
    subgraph CpMcp[change-proposal-mcp]
        CreateTool[create tool]
        ReviewTools[approve skip discard tools]
    end
    subgraph Core[change-proposal core]
        Resolver[resolveOperationInputs]
        Service[ChangeProposalService]
    end
    subgraph CpAi[change-proposal-ai]
        Propose[proposeChanges]
    end
    Client --> Auth
    Auth --> Runner
    Runner --> ReadTool
    Runner --> CreateTool
    Runner --> ReviewTools
    CreateTool --> Resolver
    CreateTool --> Service
    ReviewTools --> Service
    Propose --> Resolver
    Propose --> Service
```

**Architecture Integration**:
- 選んだ形: MCP サーバーの「宣言の一覧と 1 つの実行役」に、Change Proposal の道具の宣言を足す。案の組み立ては core の関数にして、入口ごとの違いは引数で渡す。
- 依存の向き: `interfaces`（型・定数）→ core の server（組み立て・サービス）→ 入口（`change-proposal-ai`・`change-proposal-mcp`）→ `mcp-server`（道具の一覧）。左のものは右のものを読み込まない。
- 守る既存の形: 道具の一覧は固定（`listChanged: false`）、使えないときは結果で知らせる。core は作成元を知らない。存在と閲覧できないことを区別しない結果。
- 新しい部品の理由: 道具の宣言は MCP の入口そのもの。core の組み立ては 2 つの入口で同じ処理を持たないため。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend / Services | Express + `@modelcontextprotocol/server` 2.4.x（`feat/remote-mcp-server` の既存の依存） | 道具の登録と呼び出し | 新しい依存は無い。SDK は遅れて読み込む既存の仕組みのまま |
| Backend / Services | zod（既存） | 道具の入力と出力の schema | MCP の既存の道具と同じ |
| Data / Storage | MongoDB（Prisma・Mongoose、既存） | core が Change Proposal を保存する | この spec は新しいコレクションを作らない |

## File Structure Plan

`[feat]` は、`feat/remote-mcp-server` にだけあり、dev/8.1.x への合流を待つファイル。

### Directory Structure
```
apps/app/src/features/
├── change-proposal/
│   ├── interfaces/
│   │   ├── operation-inputs.ts            # 新規: PageRef, RawOperationInput（置き換え・全文・新規作成・移動）, ResolvedOperationInput
│   │   └── proposal-path.ts               # 新規: buildProposalHref（client/shared から移す）
│   └── server/services/operation-inputs/
│       ├── index.ts                       # 新規: resolveOperationInputs と型だけを出す barrel
│       ├── resolve-operation-inputs.ts    # 新規: ページの引き方・まとめ・全文の確かめ・本文の合計（change-proposal-ai から移す）
│       ├── group-operations.ts            # 移動: 組み合わせの規則（change-proposal-ai/server/domain から）
│       ├── split-at-matches.ts            # 移動: 置き換える箇所で本文を分ける純関数（@growi/core の applyStringEdits から）
│       ├── assemble-edit-body.ts          # 移動: 改行をそろえて置き換えを当てる（大きく減る確かめは除く）
│       └── to-creatable-operation-inputs.ts # 移動: 組み立てた案を core の作成の入力に直す（propose-changes の toCoreInput）
└── change-proposal-mcp/server/
    ├── index.ts                           # 新規: CHANGE_PROPOSAL_MCP_TOOLS だけを出す barrel
    ├── tool-schemas.ts                    # 新規: 4 つの道具の入力と出力の zod schema と型
    ├── tools/
    │   ├── create-change-proposal-tool.ts # 新規: 作成の道具の宣言
    │   ├── approve-change-proposal-tool.ts # 新規: 承認の道具の宣言
    │   ├── skip-change-proposal-operations-tool.ts # 新規: スキップの道具の宣言
    │   └── discard-change-proposal-tool.ts # 新規: 破棄の道具の宣言
    └── services/
        ├── create-proposal-via-mcp.ts     # 新規: scope の確かめ → 組み立て → core の作成 → 読み直し → 結果
        ├── requester-actions-via-mcp.ts   # 新規: scope の確かめ → 作成者・open・pending の確かめ → core の承認・スキップ・破棄
        └── proposal-result.ts             # 新規: 詳細ページの URL、Change オペレーションの並び、core の誤りから結果への対応表
```

### Modified Files
- `apps/app/src/features/change-proposal/server/index.ts` — `resolveOperationInputs`、`toCreatableOperationInputs` と型を足す。
- `apps/app/src/features/change-proposal/client/shared/proposal-links.ts` — `buildProposalHref` を `interfaces/proposal-path.ts` から読み込んで出し直す（client の呼び出し側は変えない）。
- `apps/app/src/features/change-proposal-ai/server/services/resolve-operations.ts` — core の `resolveOperationInputs` を呼び、AI だけの確かめ（空の結果、大きく減る編集）を `checkAssembledBody` として渡す薄い包みにする。断る理由の型（`ResolveRejection`）は変えない。
- `apps/app/src/features/change-proposal-ai/server/domain/{assemble-edit-body.ts,group-operations.ts,index.ts}` — 移した部分を消し、AI だけの確かめ（`checkAiEditBody`）を残す。
- `apps/app/src/features/change-proposal-ai/server/models/types.ts`、`services/propose-changes.ts`、`services/held-draft-service.ts` — `ResolvedOperation` と `toCoreInput` を core の型と関数に置き換える。
- `[feat] apps/app/src/features/mcp-server/server/services/caller-context.ts` — `McpCallerContext` に `scopes: readonly Scope[]` を足す。
- `[feat] apps/app/src/features/mcp-server/server/routes/mcp/auth/{types.ts,access-token-authenticator.ts}` — 認証の結果に、引いたトークンの `scopes` を載せる。`routes/mcp/index.ts` が `McpCallerContext` に移す。
- `[feat] apps/app/src/features/mcp-server/server/services/mcp-tools/types.ts` — `McpToolDeps` に `getChangeProposalService: () => ChangeProposalService` を足す。
- `[feat] apps/app/src/features/mcp-server/server/services/mcp-server-factory.ts` — 依存に core のサービスの取得の関数を足し、`INSTRUCTIONS` に Change Proposal の道具の使い方を足す。
- `[feat] apps/app/src/features/mcp-server/server/services/mcp-tools/index.ts`・`index.spec.ts` — 一覧に `CHANGE_PROPOSAL_MCP_TOOLS` を足す。試験は、名前の一覧と、道具ごとの `readOnlyHint` を確かめる形にする。
- `[feat] apps/app/src/features/mcp-server/server/services/mcp-tools/get-page-content-tool.ts` — 出力に `revisionId` を足す。
- `[feat] apps/app/src/features/shared-ai-tools/server/read-page-content/read-page-content.ts` — 結果にリビジョンの ID を足す（`pageContentSchema` は変えない）。
- `[feat] apps/app/src/features/mastra/server/services/mastra-modules/tools/get-page-content-tool.ts` — リビジョンの ID を出力に載せないことを確かめる（変えないか、明示して落とす）。
- `apps/app/src/interfaces/activity.ts` — `ACTION_MCP_TOOL_CREATE_CHANGE_PROPOSAL`・`ACTION_MCP_TOOL_APPROVE_CHANGE_PROPOSAL`・`ACTION_MCP_TOOL_SKIP_CHANGE_PROPOSAL_OPERATIONS`・`ACTION_MCP_TOOL_DISCARD_CHANGE_PROPOSAL` を、既存の MCP の道具と同じ群に足す。
- `apps/app/src/features/mcp-server/server/no-eager-mcp-imports.spec.ts` と `apps/app/src/features/mastra/server/no-eager-ai-imports.spec.ts` — 新しい feature が起動の経路に入るので、確かめの対象に含まれていることを確かめる。

## System Flows

### 作成

```mermaid
sequenceDiagram
    participant C as AI client
    participant R as Tool runner
    participant T as create tool
    participant Res as resolveOperationInputs
    participant S as ChangeProposalService
    C->>R: create_change_proposal
    R->>R: record MCP tool activity
    R->>T: run caller input
    T->>T: check write scope
    T->>Res: operations requester enabled types
    Res-->>T: resolved operations or rejection
    T->>S: createProposal entry mcp
    S-->>T: proposalId and apply result or error
    T->>S: getForViewer
    S-->>T: view
    T-->>C: proposed with url and operations or rejected
```

- 書き込みの scope が無ければ、組み立ての前に `insufficient_scope` を返す（要件 1.2）。
- 組み立てで断られたら core を呼ばない。core の誤りの `index` は、組み立ての `sourceIndexes` で道具の入力の番号に戻す（要件 2.10）。
- 読み直しに失敗しても、案はできているので `proposed` を返し、Change オペレーションの並びは空にする（AI チャットと同じ）。

### 承認・スキップ・破棄

```mermaid
sequenceDiagram
    participant C as AI client
    participant T as review tool
    participant S as ChangeProposalService
    C->>T: approve or skip or discard
    T->>T: check write scope
    T->>S: getForViewer
    S-->>T: view
    T->>T: requester and open and pending keys
    T->>S: approve or skip or discard
    S-->>T: result
    T->>S: getForViewer
    T-->>C: statuses or rejected
```

- `requesterState` が無い（Proposal 作成者でない）か、案が無いときは `not_found`（要件 5.5）。`open` でなければ `not_open`（要件 5.6）。指定のキーに `pending` でないものがあれば `not_pending`（要件 5.7）。どれも core を呼ばずに返す。
- 確かめと実行の間に状態が変わったときは、core の結果（`not-open`・`not-found`）を同じ対応表で返す。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 4 つの道具をいつも同じ形で一覧に出す | ChangeProposalMcpTools, McpToolList | `CHANGE_PROPOSAL_MCP_TOOLS` | — |
| 1.2 | 書き込みの scope が無ければ断る | McpCallerScopes, CreateProposalViaMcp, RequesterActionsViaMcp | `McpCallerContext.scopes` | 作成・承認 |
| 1.3 | 書き込み機能が無効なら断る | ProposalResult | 対応表 `feature-disabled` | 作成 |
| 1.4 | Proposal 作成者として認められなければ断る | ProposalResult（今は MCP の認証が先に 401 で断るので、ふだんは道具まで来ない。道具まで来たときは core の `user-not-allowed` を結果にする） | 対応表 `user-not-allowed` | 作成・承認 |
| 1.5 | 道具の説明に自動適用と承認を書く | ChangeProposalMcpTools, McpServerFactory | `description`, `INSTRUCTIONS` | — |
| 2.1 | 作成者と作成元を決めて 1 つ作る | CreateProposalViaMcp | `createProposal({ entry: 'mcp' })` | 作成 |
| 2.2 | 作成元を入力から受け取らない | ToolSchemas | 入力の schema に無い | — |
| 2.3 | 複数の Change オペレーションを受け付ける | ToolSchemas, OperationInputResolver | `RawOperationInput[]` | 作成 |
| 2.4 | ID とパスの両方で対象を受け付ける | OperationInputResolver | `PageRef` | 作成 |
| 2.5 | 自動適用の設定に従う | CreateProposalViaMcp | core の `createProposal` | 作成 |
| 2.6 | 承認者とつながりを受け付けない | ToolSchemas | 入力の schema に無い | — |
| 2.7 | ID・URL・Change オペレーションを返す | ProposalResult | `buildProposalUrl`, `toOperationSummaries` | 作成 |
| 2.8 | 承認が要ることを示す | ProposalResult | `approvalRequired` | 作成 |
| 2.9 | 本文を返さない | ToolSchemas | 出力の schema に本文が無い | — |
| 2.10 | 何も保存せず理由と番号を返す | OperationInputResolver, ProposalResult | `sourceIndexes`, 対応表 | 作成 |
| 3.1 | 置き換えか全文のどちらか | ToolSchemas, OperationInputResolver | `RawOperationInput` の編集の 2 つの形 | — |
| 3.2 | 最新の本文に順に当てる | OperationInputResolver | `assembleEditBody` | 作成 |
| 3.3 | 置き換えの失敗の番号を返す | OperationInputResolver, ProposalResult | `edit-failed` | 作成 |
| 3.4 | 複数見つかったときの数と位置 | OperationInputResolver, ProposalResult | `StringEditFailure` の `ambiguous` | 作成 |
| 3.5 | 改行の違いで見つけ損ねない | OperationInputResolver | `normalizeLineEndings` | 作成 |
| 3.6 | 同じページの置き換えをまとめる | OperationInputResolver | 編集のまとめ | 作成 |
| 3.7 | 全文には元のリビジョンを必須 | ToolSchemas, GetPageContentRevision | `baseRevisionId`, `revisionId` | — |
| 3.8 | 元のリビジョンが最新でなければ断る | OperationInputResolver | `base-revision-changed` | 作成 |
| 3.9 | 全文と他の編集を混ぜない | OperationInputResolver | `conflicting-edits` | 作成 |
| 3.10 | 大きく減ることだけで断らない | CreateProposalViaMcp | `checkAssembledBody` を渡さない | 作成 |
| 4.1 | 無いページと見えないページを同じに | OperationInputResolver, ProposalResult | `target-unavailable` | 作成 |
| 4.2 | 無効なユーザーページを同じ結果で断る | OperationInputResolver（ページの引き方）, core の対象の確かめ | `target-unavailable` | 作成 |
| 4.3 | 空の新規作成・同じパス・作るページの編集 | OperationInputResolver | `GroupRejection` | 作成 |
| 4.4 | 作れないパス | core の入力の確かめ, ProposalResult | `invalid-path` | 作成 |
| 4.5 | 移動は 1 つまで | OperationInputResolver | `multiple-move-operations` | 作成 |
| 4.6 | 無効な種類 | OperationInputResolver | `operation-type-disabled` | 作成 |
| 4.7 | 上限 | OperationInputResolver（本文の合計）, core（数・1 日）, ProposalResult | `body-too-large`, `too-many-operations`, `daily-limit-reached` | 作成 |
| 5.1 | 承認して結果を返す | RequesterActionsViaMcp | core の `approve` | 承認 |
| 5.2 | スキップ | RequesterActionsViaMcp | core の `skip` | 承認 |
| 5.3 | 破棄 | RequesterActionsViaMcp | core の `discard` | 承認 |
| 5.4 | 作成元に関係なく作成者の open の案 | RequesterActionsViaMcp | `getForViewer` の `requesterState` | 承認 |
| 5.5 | 無い案と他人の案を同じに | RequesterActionsViaMcp | `not_found` | 承認 |
| 5.6 | open でなければ断る | RequesterActionsViaMcp | `not_open` | 承認 |
| 5.7 | pending でないキーを断る | RequesterActionsViaMcp | `not_pending` | 承認 |
| 6.1 | MCP の道具の記録 | McpToolList（実行役）, ActivityActions | `ACTION_MCP_TOOL_*` | 作成・承認 |
| 6.2 | AI チャットと同じ種類の記録 | CreateProposalViaMcp, RequesterActionsViaMcp | core の `CHANGE_PROPOSAL_CREATE`・`APPROVE` | 作成・承認 |
| 6.3 | トークンと本文を残さない | McpToolList（実行役）, CreateProposalViaMcp | ログは ID と結果の種類だけ | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| OperationInputResolver | core server | 入口に関係しない案の組み立て | 2.3, 2.4, 2.10, 3.1–3.9, 4.1–4.3, 4.5–4.7 | Page model (P0), prisma revisions (P0), splitAtMatches (P0) | Service |
| ProposalPath | core interfaces | 詳細ページのパス | 2.7 | — | Service |
| ChangeProposalMcpTools | change-proposal-mcp | 4 つの道具の宣言 | 1.1, 1.5, 2.2, 2.6, 2.9, 3.7 | McpToolDeclaration (P0) | API |
| ToolSchemas | change-proposal-mcp | 入力と出力の形 | 2.2, 2.6, 2.9, 3.1, 3.7 | zod (P0) | API |
| CreateProposalViaMcp | change-proposal-mcp | 作成の流れ | 1.2, 2.1, 2.5, 3.10, 6.2 | OperationInputResolver (P0), ChangeProposalService (P0) | Service |
| RequesterActionsViaMcp | change-proposal-mcp | 承認・スキップ・破棄の流れ | 1.2, 5.1–5.7, 6.2 | ChangeProposalService (P0) | Service |
| ProposalResult | change-proposal-mcp | URL・並び・対応表 | 1.3, 1.4, 2.7, 2.8, 2.10, 3.3, 3.4, 4.1, 4.4, 4.7 | ProposalPath (P0), growiInfoService (P1) | Service |
| McpCallerScopes | mcp-server [feat] | 許された scope を道具に渡す | 1.2 | AccessToken model (P0) | State |
| McpToolList / McpServerFactory | mcp-server [feat] | 一覧・依存・説明 | 1.1, 1.5, 6.1, 6.3 | change-proposal-mcp barrel (P0) | Service |
| GetPageContentRevision | mcp-server・shared-ai-tools [feat] | 本文の取得でリビジョンを返す | 3.7 | readPageContent (P0) | API |
| ActivityActions | interfaces | 4 つの記録の種類 | 6.1 | — | — |
| AiResolveOperationsAdapter | change-proposal-ai | AI だけの確かめを渡して core を呼ぶ | （AI チャットの結果を変えない） | OperationInputResolver (P0) | Service |

### core

#### OperationInputResolver

| Field | Detail |
|-------|--------|
| Intent | 入口の入力（ページの参照、置き換えまたは全文、新規作成、移動）を、core の作成の入力に組み立てる |
| Requirements | 2.3, 2.4, 2.10, 3.1–3.9, 4.1–4.3, 4.5–4.7 |

**Responsibilities & Constraints**
- 確かめの順番は、今の AI チャットの `resolveOperations` と同じにする: 組み合わせの規則 → 無効な種類 → ページの引き方 → 編集のまとめ（ここで全文と他の編集の混在を断る）→ 本文の組み立て（置き換えは `edit-failed`、全文は `base-revision-changed`）→ `checkAssembledBody` → 本文の合計。
- `replaceAll` の置き換えは、当てる前に結果の大きさを計算し、それまでに組み立てた本文と合わせて上限を超えるなら、本文を作らずに `body-too-large` で断る。途中の結果が上限を超えれば、後の指示で小さくなる場合も断る。この断りだけは、同じ Change オペレーションの後の指示や `checkAssembledBody`、後ろの Change オペレーションの断りより先に返ることがある（research.md の Decision 9）。
- ページは閲覧者として ID かパスで引く。見つからない、閲覧できない、ユーザーページの書き込みの規則で断られるのは、どれも `target-unavailable`（ページのモデルと `findUserPageWriteRefusal` を使い、新しい判定は足さない）。
- 置き換えは、ページの今のリビジョンの本文に、改行を LF にそろえてから書かれた順に当てる。元のリビジョンは今のリビジョンにする。
- 全文の編集は、指定のリビジョンがページの今のリビジョンと同じときだけ受け付け、本文はそのまま使う。
- `checkAssembledBody` は、組み立てた本文ごとに、組み立ての直後に呼ぶ。返した断りを、その編集の Change オペレーションの番号で返す。
- Proposal 作成元を受け取らず、知らない。

**Dependencies**
- Outbound: Page model（`findByIdAndViewer`・`findByPathAndViewer`）— ページの引き方 (P0)
- Outbound: `findUserPageWriteRefusal` — ユーザーページ (P0)
- Outbound: prisma `revisions` — 本文の読み込み (P0)
- Internal: 同じ場所の `splitAtMatches` — 置き換える箇所で本文を分ける (P0)

**Contracts**: Service [x]

##### Service Interface
```typescript
// interfaces/operation-inputs.ts
type PageRef = { readonly pageId: string } | { readonly path: string };

type RawEditInput =
  | { readonly type: 'edit'; readonly target: PageRef; readonly edits: readonly StringEdit[] }
  | { readonly type: 'edit'; readonly target: PageRef; readonly body: string; readonly baseRevisionId: string };

type RawOperationInput =
  | RawEditInput
  | { readonly type: 'create'; readonly path: string; readonly body: string }
  | { readonly type: 'move'; readonly target: PageRef; readonly toPath: string };

type ResolvedOperationInput =
  | { readonly type: 'edit'; readonly page: { readonly id: string; readonly path: string }; readonly baseRevisionId: string; readonly body: string }
  | { readonly type: 'create'; readonly path: string; readonly body: string }
  | { readonly type: 'move'; readonly page: { readonly id: string; readonly path: string }; readonly toPath: string };

// server/services/operation-inputs
type ResolveRejectionBase =
  | GroupRejection // empty-operations | multiple-move-operations | edit-of-created-page | empty-create-body | duplicate-create-path
  | { readonly code: 'target-unavailable'; readonly operationIndex: number }
  | { readonly code: 'operation-type-disabled'; readonly operationIndex: number }
  | { readonly code: 'conflicting-edits'; readonly operationIndex: number }
  | { readonly code: 'base-revision-changed'; readonly operationIndex: number }
  | { readonly code: 'edit-failed'; readonly operationIndex: number; readonly failure: StringEditFailure & { readonly editIndex: number } }
  | { readonly code: 'body-too-large' };

type ResolveOperationInputsResult<TBodyRejection extends { readonly code: string }> =
  | { readonly ok: true; readonly operations: readonly ResolvedOperationInput[]; readonly sourceIndexes: readonly number[] }
  | { readonly ok: false; readonly rejection: ResolveRejectionBase | (TBodyRejection & { readonly operationIndex: number }) };

function resolveOperationInputs<TBodyRejection extends { readonly code: string } = never>(input: {
  readonly operations: readonly RawOperationInput[];
  readonly requester: IUserHasId;
  readonly enabledOperationTypes: ReadonlySet<CreatableOperationType>;
  readonly checkAssembledBody?: (body: { readonly base: string; readonly result: string }) => TBodyRejection | null;
}): Promise<ResolveOperationInputsResult<TBodyRejection>>;

function toCreatableOperationInputs(ops: readonly ResolvedOperationInput[]): CreatableOperationInput[];
```
- Preconditions: `operations` は入口の schema で形を確かめた値。
- Postconditions: `ok` のとき、`operations[i]` のもとになった入力の番号は `sourceIndexes[i]`（同じページの置き換えをまとめたときは最初のもの）。断りの `operationIndex` は入力の番号。
- Invariants: 全文の編集は、同じページへの他の編集と混ざらない。置き換えの編集の `baseRevisionId` は組み立てた時点の今のリビジョン。

**Implementation Notes**
- Integration: AI チャットは `checkAssembledBody` に空の結果と大きく減る編集の確かめ（`checkAiEditBody`）を渡し、`ResolveRejection` の型はそのまま保つ。AI チャットの入力は置き換えの形しか作らないので、`conflicting-edits`・`base-revision-changed` は AI チャットでは起きない。
- Validation: `resolve-operations.integ.ts`・`propose-changes.integ.ts`・`group-operations.spec.ts` を、試験の中身を変えずに通す（移した試験はファイルの場所だけ変える）。`assemble-edit-body.spec.ts` は、大きく減る編集と空の結果の試験を AI チャットの `check-ai-edit-body.spec.ts` に分け、上限の引数を足した。
- Risks: 断りの順番が変わると AI の結果が変わる。順番は上の Responsibilities のとおりに固定する。

#### ProposalPath
- `buildProposalHref(proposalId: string): string`（`/me/change-proposals/{id}`）を `interfaces/proposal-path.ts` に移し、`client/shared/proposal-links.ts` は出し直す。サーバーの URL は `growiInfoService.getSiteUrl()` と組み合わせて作る。

### change-proposal-mcp

#### ChangeProposalMcpTools / ToolSchemas

| Field | Detail |
|-------|--------|
| Intent | MCP の 4 つの道具の宣言と、入力・出力の形 |
| Requirements | 1.1, 1.5, 2.2, 2.6, 2.9, 3.1, 3.7 |

**Contracts**: API [x]

##### API Contract（MCP の道具）

| Tool | annotations | Input | Output（`result`） | errorResults |
|------|-------------|-------|--------------------|--------------|
| `create_change_proposal` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: false` | `{ operations: RawOperationInputSchema[] }` | `proposed` / `rejected` / `failed` | `rejected`, `failed` |
| `approve_change_proposal` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: false` | `{ proposalId: string, operationKeys?: string[] }` | `done` / `rejected` / `failed` | `rejected`, `failed` |
| `skip_change_proposal_operations` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false` | `{ proposalId: string, operationKeys: string[] }` | `done` / `rejected` / `failed` | `rejected`, `failed` |
| `discard_change_proposal` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false` | `{ proposalId: string }` | `done` / `rejected` / `failed` | `rejected`, `failed` |

- 作成の入力の Change オペレーション:
  - 編集（置き換え）: `{ type: 'edit', pageId?, pagePath?, edits: { oldString, newString, replaceAll? }[] }`（`pageId` と `pagePath` のどちらか 1 つ）
  - 編集（全文）: `{ type: 'edit', pageId?, pagePath?, body, baseRevisionId }`（`edits` と `body` のどちらか 1 つ）
  - 新規作成: `{ type: 'create', path, body }`
  - 移動: `{ type: 'move', pageId?, pagePath?, toPath }`
- 入力に、Proposal 作成元、Proposal 承認者、`basedOn`、ページごとの通知設定、要約の欄は無い（要件 2.2・2.6）。件数と長さの上限は schema でも持つ（Change オペレーションは 1000 件まで、キーは 1000 件まで、各 100 文字まで。core の上限はそれより先に core が確かめる）。
- `proposed`: `{ result: 'proposed', proposalId, url, approvalRequired: boolean, operations: { key, type, path, status, reason? }[] }`。`approvalRequired` は `pending` が 1 つでもあれば真。本文は含めない（要件 2.9）。
- `done`: `{ result: 'done', proposalId, url, inProgress: boolean, operations: { key, type, path, status, reason? }[] }`。承認の適用が続いているとき（core の `in-progress`）は `inProgress: true`。
- `rejected`: `{ result: 'rejected', code, operationIndex?, editIndex?, detail?, message }`。`code` は下の対応表の値。
- `failed`: `{ result: 'failed', message }`（例外のとき。`fallbackOutput`）。
- 道具の `description` は、作った案は管理者の設定ですぐ適用されるか承認を待つこと、承認を待つ案は `approve_change_proposal` か結果の `url` の画面で承認できること、全文の編集には `get_page_content` の `revisionId` を渡すことを書く（要件 1.5・3.7）。ページの本文を結果に返さないので `UNTRUSTED_CONTENT_NOTICE` は付けない。

#### CreateProposalViaMcp

| Field | Detail |
|-------|--------|
| Intent | 作成の道具の `run` の中身 |
| Requirements | 1.2, 2.1, 2.5, 3.10, 6.2 |

**Contracts**: Service [x]

```typescript
function createProposalViaMcp(
  caller: McpCallerContext,
  input: CreateChangeProposalInput,
  deps: { readonly getChangeProposalService: () => ChangeProposalService; readonly getSiteUrl: () => string },
): Promise<CreateChangeProposalOutput>;
```
- `caller.scopes` に `write:features:page` が無ければ `rejected / insufficient_scope`。
- `readChangeProposalSettings` で、無効な種類を除いた `enabledOperationTypes` を作り、`resolveOperationInputs` を `checkAssembledBody` なしで呼ぶ（要件 3.10）。
- `createProposal({ requester: caller.user, entry: 'mcp', operations, request: { ip: caller.ip, endpoint: caller.endpoint } })`。`trigger`・`reviewers`・`basedOn`・`purpose`・`modelLabel`・`perPageNotifications` は渡さない。
- 作れたら `getForViewer` で読み直し、`ProposalResult` で結果を作る。ログには案の ID と結果の種類だけを残す。

#### RequesterActionsViaMcp

| Field | Detail |
|-------|--------|
| Intent | 承認・スキップ・破棄の道具の `run` の中身 |
| Requirements | 1.2, 5.1–5.7, 6.2 |

**Contracts**: Service [x]

```typescript
type RequesterAction =
  | { readonly kind: 'approve'; readonly operationKeys?: readonly string[] }
  | { readonly kind: 'skip'; readonly operationKeys: readonly string[] }
  | { readonly kind: 'discard' };

function runRequesterActionViaMcp(
  caller: McpCallerContext,
  proposalId: string,
  action: RequesterAction,
  deps: { readonly getChangeProposalService: () => ChangeProposalService; readonly getSiteUrl: () => string },
): Promise<RequesterActionOutput>;
```
- 確かめの順: scope → `getForViewer`（`ok: false` か `requesterState` が無ければ `not_found`）→ `lifecycle` が `open` でなければ `not_open` → 指定のキーがどれも `status: 'pending'` の Change オペレーションでなければ `not_pending`。
- 承認は `approve(proposalId, { user: caller.user, channel: 'api', trigger: { kind: 'background' } }, operationKeys)`。スキップは `skip(proposalId, caller.user, keys)`、破棄は `discard(proposalId, caller.user)`。
- 実行の後に `getForViewer` で読み直し、`done` を作る。

#### ProposalResult

| Field | Detail |
|-------|--------|
| Intent | 結果の組み立てと、core の誤りから道具の結果への対応表 |
| Requirements | 1.3, 1.4, 2.7, 2.8, 2.10, 3.3, 3.4, 4.1, 4.4, 4.7 |

**Contracts**: Service [x]

```typescript
function buildProposalUrl(siteUrl: string, proposalId: string): string;
function toOperationSummaries(view: ChangeProposalView): readonly OperationSummary[];
function fromResolveRejection(rejection: ResolveRejectionBase): CreateRejected;
function fromServiceError(error: ServiceError, sourceIndexes: readonly number[]): CreateRejected;
function fromReviewerActionError(code: ReviewerActionError | ServiceError['code']): RequesterActionRejected;
```

| 出どころ | 誤り | 道具の `code` | 付ける値 |
|----------|------|---------------|----------|
| 道具 | scope が無い | `insufficient_scope` | — |
| 組み立て | `empty-operations`・`multiple-move-operations` | 同じ名前（`_` 区切り） | — |
| 組み立て | `edit-of-created-page`・`empty-create-body`・`duplicate-create-path`・`target-unavailable`・`operation-type-disabled`・`conflicting-edits`・`base-revision-changed` | 同じ名前 | `operationIndex` |
| 組み立て | `edit-failed` | `edit_failed` | `operationIndex`, `editIndex`, `detail`（`not-found`・`empty-old-string`・`ambiguous` と、`ambiguous` の件数と位置） |
| 組み立て | `body-too-large` | `body_too_large` | `detail`（上限のバイト数） |
| core | `input-rejected` | 中の理由の名前（`invalid_path`・`too_many_operations` など） | `operationIndex`（入力の番号に戻す）, `detail`（上限） |
| core | `feature-disabled`・`user-not-allowed` | 同じ名前 | — |
| core | `daily-limit-reached` | `daily_limit_reached` | `detail`（上限） |
| core | `target-unavailable` | `target_unavailable` | `operationIndex`（入力の番号に戻す） |
| core | `base-revision-mismatch` | `base_revision_changed` | `operationIndex` |
| core（承認など） | `not-found` | `not_found` | — |
| core（承認など） | `not-open` | `not_open` | — |
| 道具（承認など） | `pending` でないキー | `not_pending` | `detail`（キー） |
| core | 上に無いもの（`reviewers-*`・`based-on-*`・`comment-too-long` など） | `unexpected_error`（ログに残す） | — |

- `message` は英語の短い固定の文で、ページの本文やパスの存在を漏らさない。

### mcp-server [feat]

#### McpCallerScopes

| Field | Detail |
|-------|--------|
| Intent | 認証が、許された scope を `McpCallerContext.scopes` に載せる |
| Requirements | 1.2 |

**Contracts**: State [x]
- `McpCallerContext` に `readonly scopes: readonly Scope[]` を足す。暫定の認証は、`findUserIdByToken` が返す文書の `scopes`（広げた後の一覧）を載せる。OAuth の認証は、発行したトークンの scope で同じ項目を満たす。
- `extra` の約束（道具に中身が分からない）は変えない。

#### McpToolList / McpServerFactory / GetPageContentRevision
- `MCP_TOOL_DECLARATIONS` に `...CHANGE_PROPOSAL_MCP_TOOLS` を足す。一覧は固定のまま（要件 1.1）。
- `McpToolDeps` に `getChangeProposalService` を足す。factory は `createChangeProposalService(crowi)` を 1 回だけ作る遅れた取得の関数を渡す。
- `INSTRUCTIONS` に、書き込みの道具の使い方（読んでから作る、全文には `revisionId`、承認が要るときの扱い）を足す。
- `readPageContent` の結果に `revisionId` を足し、MCP の `get_page_content` の出力（`page` の隣）に載せる。AI チャットの `getPageContentTool` の出力は変えない。
- 実行役は変えない。`run` の前の記録（要件 6.1）と、本文とトークンを残さないログ（要件 6.3）は既存のとおり。

## Data Models

新しいコレクションや項目は無い。Change Proposal は core の既存のモデルに、Proposal 作成元 `mcp` として保存される。

## Error Handling

### Error Strategy
- 入力の形の誤りは、SDK が `inputSchema` で `run` の前に断る。
- 業務の断り（権限・状態・上限・対象）は `rejected` で返し、`isError` にする。何も保存しない（要件 2.10）。
- 想定外の例外は実行役が受けて `failed` を返し、例外の文は返さない。
- 確かめと実行の間に状態が変わったときは、core の結果を同じ対応表で返す。

### Monitoring
- 実行役のログ（呼んだ人の ID・道具の名前・IP）と MCP の道具の記録（要件 6.1）。
- core の `unexpected_error` に当たる誤りは、案の ID と core の code だけをログに残す。

## Testing Strategy

### Unit Tests
- `groupOperations`（移した既存の試験を、中身を変えずに通す）、`assembleEditBody`（順番、改行、失敗した指示の番号、上限）。
- `fromResolveRejection`・`fromServiceError`・`fromReviewerActionError`: 対応表のすべての行。core の `index` を入力の番号に戻すこと（2.10）。
- `toOperationSummaries` と `approvalRequired`・`inProgress`: `pending` の有無、`in-progress`（2.8・5.1）。
- 道具の宣言: 名前、`readOnlyHint` などの annotations、`errorResults`、入力の schema が作成元・承認者・`basedOn` を受け付けないこと（2.2・2.6）、出力の schema に本文が無いこと（2.9）。
- `mcp-tools/index.spec.ts`: 一覧の名前と、道具ごとの `readOnlyHint`（1.1）。

### Integration Tests
- `resolveOperationInputs`: ID とパス、置き換えのまとめと順番、改行の違い、`ambiguous` の件数と位置、全文の受け付け・`base-revision-changed`・`conflicting-edits`、無いページと見えないページと無効なユーザーページが同じ結果、組み合わせの規則、無効な種類、本文の合計（2.4・3.2–3.9・4.1–4.3・4.5–4.7）。
- AI チャット: `resolve-operations.integ.ts`・`propose-changes.integ.ts` を書き換えずに通す（移したことで結果が変わらない）。
- `createProposalViaMcp`: scope が無いと何も作らない（1.2）、作成元が `mcp` で作成者がトークンの持ち主（2.1）、自動適用の設定の 3 つの値での状態（2.5）、上限と `invalid_path`（4.4・4.7）、本文が大きく減る編集を断らない（3.10）、読み取り専用のユーザーと有効でないユーザーで `user-not-allowed` を返し何も作らない（1.4。認証を通さずに道具を直接呼ぶので、MCP の認証の今の動きに関係なく確かめられる）、作成の記録が残る（6.2）。
- `runRequesterActionViaMcp`: 作成者の承認・スキップ・破棄（5.1–5.3）、AI チャットで作った案も扱える（5.4）、他人の案と無い案が同じ `not_found`（5.5）、`open` でない（5.6）、`pending` でないキーで何も変わらない（5.7）、案を作ったあとに読み取り専用または有効でなくなった作成者で `user-not-allowed` を返し何も変えない（1.4）、承認の記録が作成者の操作として残る（6.2）。
- `[feat]` MCP の経路の結合試験（`index.exclusive.integ.ts` と同じ形）: 読み取りの scope だけのトークンで `insufficient_scope`（1.2）、書き込みの scope で作成から承認まで、`get_page_content` の `revisionId` で全文の編集（3.7）。

## Security Considerations
- 認可は core の判定（閲覧、ユーザーページ、Proposal 作成者）に任せ、道具は scope と作成者・状態の確かめだけを足す。
- 書き込みの道具は `write:features:page` を要る。認証は読み取りの scope で通るので、道具が必ず確かめる。
- 存在を漏らさない: 無いページと見えないページ、無い案と他人の案を同じ結果にする。
- 外部の AI が作成者の名で承認まで行える。これは REST の API と同じ立場である。道具の説明で承認の意味を伝え、詳細ページからの承認（`change-proposal-viewer-approval`）と自動適用の設定（初期値は「しない」）で人が確かめる手段を残す。
- 実装の後に `/security-review` を行う（認可と、要求の値をデータベースの問い合わせに渡す変更を含む）。

## Migration Strategy
- データの移行は無い。
- 実装は 2 段に分ける。
  1. dev/8.1.x でできるもの: core への組み立ての移動と AI チャットの切り替え、`proposal-path` の移動、`resolveOperationInputs` の全文の編集。MCP サーバーが無くても進められ、AI チャットの結果が変わらないことで確かめる。
  2. `feat/remote-mcp-server` が dev/8.1.x に合流してから: `[feat]` のファイルと、`change-proposal-mcp` の道具。
