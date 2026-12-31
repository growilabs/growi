# Design Document

## Overview

**Purpose**: 管理者設定「ユーザーページを無効にする」（`security:disableUserPages`）を、閲覧者に見せるページを決める共通の判定の中で効かせる。どの入口から読んでも、ユーザーページ（`/user` とその下）が管理画面の説明どおりに隠れ、書き込みも断られる。

**Users**: 設定を有効にする管理者と、GROWI の機能を足す開発者。利用者から見た変化は、設定が有効な間、今まで漏れていた入口（書き出し、`.md`、差分、共有リンク経由のコメントと添付など）でもユーザーページが閲覧権限の無いページと同じに見えることである。

**Impact**: 今は入口ごとに書かれている設定の判定を、`PageQueryBuilder.addViewerCondition` の 1 か所へ移す。上の層の関数のうち、下の層を直接呼んでいる 4 つをこの関数を通る形に付け替える。中心を通らない入口（共有リンク、ユーザーの活動、新しいパスへの書き込み、移行処理、管理画面の共有リンク一覧）は個別に直す。重複した入口ごとの判定は消す。下の層を使ってよいファイルを lint で縛る。

### Goals

- 設定が有効な間、上の層の関数（`findByIdAndViewer`、`findByPathAndViewer`、`findByIdsAndViewer`、`countByIdAndViewer`、`countByPathAndViewer`、`addViewerCondition`、`addConditionToFilteringByViewerForList`、`isAccessiblePageByViewer`、`findPageAndMetaDataByViewer`）が、呼び出し元に関わらずユーザーページを返さない。
- 中心を通らない入口を個別に閉じ、要件 2〜5 の入口をすべて覆う。
- ページと購読・ブックマーク・通知のデータを消さない。
- 下の層の利用を許可したファイルに限る lint で、今後のずれを防ぐ。

### Non-Goals

- ごみ箱の中の元ユーザーページ（`/trash/user/…`）を隠すこと。
- ごみ箱から `/user` の下へ戻す操作を断ること。
- GROWI Vault からユーザーページを除くこと。
- 全文検索の除外の形（前方一致で `/users` も除く既存の動き）を直すこと。
- ページツリーのルート（`/`）の配下の件数から、ユーザーページの数を引くこと。
- 作成・改名・複製の移動先が使用中かを答える 409 の経路（`page-write-action-403-404.md` が扱いを決めている）。

## Boundary Commitments

### This Spec Owns

- 「設定によって隠すユーザーページ」の定義と、その判定の置き場所（`server/service/page/is-disabled-user-page-path.ts`）。パスの判定と、MongoDB の除外条件の両方を、ここの定義から作る。
- 上の層の閲覧判定に設定を効かせること（`addViewerCondition` と、そこへ付け替える 4 関数）。
- 共有リンクの印（`req.isSharedPage`）を、ユーザーページに対して付けないこと。
- 新しいパスへの書き込みの断り方を `findUserPageWriteRefusal` にまとめること。
- 2026-12-07 の購読を消す移行処理を、設定に左右されない判定に直すこと。
- 下の層の利用を縛る lint（`tools/lint/viewer-condition-guard.cjs`）と、その許可リスト。
- 設定の扱いについての記述（この spec が持ち続ける。後述の「Amend target」）。

### Out of Boundary

- 下の層（`generateGrantCondition`、`addConditionToFilteringByViewer`、`addConditionToFilteringByViewerToEdit`）の動き。配下をたどる削除・改名・複製・公開範囲の上書き、空の祖先ページの作成、古い形式のページの変換が使う。
  - 配下をたどる処理は、元がユーザーページなら上の層の判定で先に断られる。例外は `/` で、それ自体はユーザーページではないのに配下にユーザーページを持つ唯一のページである。`/` を起点に下の層で配下をたどる処理のうち、設定が隠すユーザーページを除く場所は次の 2 つである。
    - 配下ごとの複製。写すページを選ぶ `server/service/page/duplicate/copy-descendant-batch.ts` の `selectTargetPages` で除く（新しい形式と古い形式の複製の両方がここを通る）。`/` の削除と改名はもともとできない。
    - 配下の公開範囲の上書き（`/` を「配下の公開範囲も上書き」を選んで保存したとき）。配下を集める `server/service/page/index.ts` の `applyScopesToDescendantsWithStream` の問い合わせで除く（新しい形式と古い形式の更新の両方がここを通る）。
  - 管理者だけが使える `/convert-pages-by-path` を `/` に対して実行したとき（古い形式のページの変換、`normalizeParentByPath`）は、下の層をそのまま使う。この処理が書き換えるのはページの木の形だけで（親の付け替え、足りない祖先の空のページの作成、不要になった空のページの削除、配下の件数の数え直し）、既存のページの内容と公開範囲は書き換えない。
- 全文検索の除外の形、ごみ箱、GROWI Vault、ページツリーのルートの配下の件数（Non-Goals を参照）。
- 管理画面のグループ詳細のページ一覧（`GET /user-groups/:id/pages`）と、グループの削除（`handlePrivatePagesForGroupsToDelete`）。片方だけを変えると害があるので、変える前に research.md の Decision「グループのページ一覧とグループの削除は変えない」を読む。
- クライアントの表示の部品。閲覧権限の無いページの画面（`ForbiddenPage`）と、エラーの表示（`ApiErrorMessage.jsx`）は今のまま使う。
- 設定の管理画面と、画面の表示用に設定値を渡す処理（SSR の props、`PersonalDropdown`、検索画面）。
- システムによるホームページの作成（`ensure-user-homepage.ts`）と削除（`delete-completely-user-home-by-system.ts`）。上の層を通らないので変えない。

### Allowed Dependencies

- `@growi/core` の `isUserPage`、`isUsersTopPage`（パスの判定）。
- `configManager`（設定の読み取り）。model から読む前例は `obsolete-page.js` の `getConfigManager()`。
- `EXCLUDE_USER_PAGES`（定義のモジュールが持つ MongoDB の除外条件。`escapeStringForMongoRegex` を通す）。
- 依存の向き: 定義のモジュール → model（`page.ts`、`obsolete-page.js`）→ service（`find-page-and-meta-data-by-viewer.ts`、`user-page-write-guard.ts`）→ middleware と route。定義のモジュールは model を import しない。

### Revalidation Triggers

- 「ユーザーページ」の定義（対象のパス）を変えたとき: 検索、vault、ごみ箱の扱いを決め直す。
- 上の層の関数を新しく足す、または下の層を直接呼ぶ形に書き換えたとき: lint の許可リストと契約のテストを見直す。
- 共有リンクの印を付ける middleware を足したとき: ユーザーページの判定を入れる。
- 上の層を使う移行処理やシステムの処理を足したとき: ユーザーページを見る必要があるなら下の層を使い、許可リストに載せる。
- `change-proposal-core`、`ai-agentic-search`、`change-proposal-ai-agent` の、ユーザーページに触れる記述を変えたとき。

## Architecture

### Existing Architecture Analysis

- 閲覧者に見せるページの判定は 2 層に分かれる。下の層は公開範囲（grant）の条件だけを作る。上の層は閲覧者の所属グループを解決して下の層を呼び、閲覧者に見せるページを返す。
- `addViewerCondition` は上の層の入口で、`findByIdsAndViewer`、`findByPathAndViewer`、`countByPathAndViewer`、`descendantCountByPaths`、`findRecentUpdatedPages`、`findTargetAndAncestorsByPathOrId`、ページツリー（`page-listing.ts`）、一括書き出し、`findAllTrashPages` が使う。
- `findByIdAndViewer`、`countByIdAndViewer`、`addConditionToFilteringByViewerForList`、`isAccessiblePageByViewer` は、グループを自前で解決して下の層を直接呼ぶ。中心に判定を入れても、この 4 つには効かない。
- 設定の判定は今、約 15 ファイルの入口ごとにあり、`/user` そのものを通す入口（`isAccessiblePageByViewer`）や、判定の無い入口が混ざる。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    Def[DisabledUserPages definition]
    subgraph Upper[Upper layer]
        AVC[addViewerCondition]
        FBI[findByIdAndViewer and countByIdAndViewer]
        FL[addConditionToFilteringByViewerForList]
        IAV[isAccessiblePageByViewer]
        Others[findByIds findByPath countByPath and others]
        FPM[findPageAndMetaDataByViewer]
    end
    subgraph Lower[Lower layer unchanged]
        ACF[addConditionToFilteringByViewer]
        GGC[generateGrantCondition]
        TE[ToEdit]
    end
    Share[Share link middlewares]
    Guard[findUserPageWriteRefusal]
    Activity[Activity list filter]
    Migration[Subscription migration]
    Lint[viewer condition guard lint]
    Def --> AVC
    Def --> Share
    Def --> Guard
    Def --> Activity
    Def --> FPM
    FBI --> AVC
    FL --> AVC
    IAV --> AVC
    Others --> AVC
    FPM --> FBI
    AVC --> ACF
    ACF --> GGC
    Migration --> ACF
    Activity --> GGC
    Lint -.-> Lower
```

**Architecture Integration**:
- Selected pattern: 中心の関数に条件を足す（Option A）。中心が `null` を返せば、各入口は今ある「見つからないか閲覧不可」の答えをそのまま返す。
- Domain/feature boundaries: 定義は 1 つのモジュールが持ち、model・service・middleware はそれを読むだけ。
- Existing patterns preserved: model から設定を読む `getConfigManager()`、`findUserPageWriteRefusal`、`tools/lint/` の CJS の検査と隣の spec。
- New components rationale: lint の検査 1 本だけ。ほかは既存のファイルの変更。
- Steering compliance: `routes.md` の「認可は 1 つの出どころを読む」、`page-write-action-403-404.md` の「閲覧できないページと同じ答え」、`mongodb-regex.md`（除外条件は既存の関数を通す）。`module-design.md` の「実行する側は対象を引数で受け取る」とは食い違う。model が設定を自分で読むからである。ただし、引数で渡す形（`findRecentUpdatedPages` の `disableUserPages`）が渡し忘れの原因だったので、この食い違いは受け入れる（research.md の Decision）。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend / Services | Express + Mongoose（既存） | 上の層の閲覧判定、middleware、route | 新しい依存は無い |
| Data / Storage | MongoDB（既存） | 除外条件 `path: { $not: /^\/user(\/|$)/ }` | 新しい index は無い |
| Infrastructure / Runtime | migrate-mongo（既存） | 購読を消す移行処理 | 設定を読まない形にする |
| Tooling | Node の CJS スクリプト（既存の `tools/lint/` の形） | 下の層の利用を縛る検査 | `pnpm run lint` に入る |

## File Structure Plan

### Directory Structure

```
apps/app/
├── src/server/service/page/
│   └── is-disabled-user-page-path.ts      # 定義: 設定の読み取り、パスの判定、除外する根のパス
└── tools/lint/
    ├── viewer-condition-guard.cjs          # 新規: 下の層の利用を許可リストの外で見つけたら失敗する
    └── viewer-condition-guard.spec.ts      # 新規: 検査そのもののテスト
```

### Modified Files

**中心と、中心を通らない読み取り**
- `apps/app/src/server/service/page/is-disabled-user-page-path.ts` — `areUserPagesDisabled()` と `USER_PAGES_ROOT` を足す。`isDisabledUserPagePath` はこの 2 つから作る。
- `apps/app/src/server/models/page.ts` — `addViewerCondition` の最後で、`addConditionToExcludeDisabledUserPages()` を呼ぶ。`findByIdAndViewer`、`countByIdAndViewer` を `addViewerCondition` 経由に付け替える。
- `apps/app/src/server/models/obsolete-page.js` — `addConditionToFilteringByViewerForList` と `isAccessiblePageByViewer` を `addViewerCondition` 経由に付け替え、`isAccessiblePageByViewer` の取得後の判定を消す。`findManageableListWithDescendants` の GRANT_RESTRICTED のページを足す処理を、無効なユーザーページでは行わない。
- `apps/app/src/server/service/page/find-page-and-meta-data-by-viewer.ts` — 共有リンクの分岐で、取得したページが無効なユーザーページなら `null` として扱う。
- `apps/app/src/server/service/page/index.ts` と `page-service.ts` — `isDisabledUserPagePath` に判定を任せるメソッド `isDisabledUserPage(path)` を、`PageService` と `IPageService` に足す。
- `apps/app/src/server/middlewares/certify-shared-page.js` — 対象が無効なユーザーページなら印を付けない。
- `apps/app/src/server/middlewares/certify-shared-page-attachment/certify-shared-page-attachment.ts` — 同上。
- `apps/app/src/pages/share/[[...path]]/page-data-props.ts` — 共有リンクの分岐が `null` を返したとき、`meta.isForbidden` に応じて閲覧不可の props を返す（今の無効なユーザーページの分岐と同じ形）。
- `apps/app/src/server/routes/apiv3/security-settings/index.js` — 管理画面の共有リンク一覧（`/all-share-links`）から、設定が有効な間は無効なユーザーページへのリンクを除く。
- `apps/app/src/server/service/slack-event-handler/link-shared.ts` — Slack に貼られた URL の展開で、本文を出すページを、ゲストが閲覧できるか（`findByIdsAndViewer(ids, null)`）で決める。
- `apps/app/src/server/service/activity/build-listable-page-filter.ts` — 設定が有効なら、`/user` とその下を除く条件を足す。
- `apps/app/src/migrations/20261207120000-delete-subscriptions-to-unviewable-pages.js` — `findByIdsAndViewer` をやめ、所属グループの解決と下の層の `addConditionToFilteringByViewer` で判定する。
- `packages/remark-attachment-refs/src/server/routes/refs.ts` — `/refs` の対象のページを、一覧の表示の設定ではなく閲覧できるかで選ぶ。
- `apps/app/src/server/models/page.integ.ts`（または同じ場所の新しい `*.integ.ts`）— 契約のテスト。

**新しいパスへの書き込みと、重複した判定の削除**
- `apps/app/src/server/service/page/user-page-write-guard.ts` — 新しいパスだけを受け取る形にする。
- `apps/app/src/server/routes/apiv3/page/create-page.ts` — 設定と持ち主の判定を `findUserPageWriteRefusal(newPath)` に置き換える。
- `apps/app/src/server/routes/apiv3/pages/index.js` — 改名の移動先と、複製の移動先・持ち主を `findUserPageWriteRefusal(newPath)` に置き換える。複製元の判定と、`/recent`・`/list` の `disableUserPages` オプションを消す。
- `apps/app/src/server/service/slack-command-handler/create-page-service.js` — 作る前に `findUserPageWriteRefusal(newPath)` で確かめる。
- 消すだけのファイル: `apps/app/src/server/routes/apiv3/revisions.js`、`apiv3/page/index.ts`、`apiv3/page/respond-with-single-page.ts`（とその spec）、`apiv3/page/get-page-by-share-link.ts`、`apiv3/page/update-page.ts`、`apiv3/page-listing.ts`、`apiv3/bookmarks.ts`、`apiv3/bookmark-folder.ts`、`pages/[[...path]]/page-data-props.ts`、`features/mastra/.../get-page-content-tool.ts`、Change Proposal の existingPath だけの判定（`operation-handlers/edit.ts`、`move.ts` の移動元、`change-proposal-ai/.../resolve-operations.ts`）、`models/page.ts` と `obsolete-page.js` の `option.disableUserPages` の分岐。`service/page/index.ts` の `getExcludedPathsBySystem` は消さない（`packages/remark-lsx` が呼んでいる。lsx の検索は上の層の関数を通るので、この除外は同じ範囲を二重に除くだけで、残しても結果は変わらない。消すには lsx の引数と spec の mock を直す必要があり、この spec の範囲を出る）。

**lint**
- `apps/app/package.json` — `lint:viewer-condition` を足す。

**最後: spec の記述**
- `.kiro/specs/change-proposal-core/research.md`、`.kiro/specs/ai-agentic-search/design.md`・`requirements.md`、`.kiro/specs/change-proposal-ai-agent/design.md` — 設定の個別の扱いの記述を、この spec への参照に置き換える。

## System Flows

### 共有リンク経由の読み取り

```mermaid
sequenceDiagram
    participant Client
    participant Certify as certifySharedPage
    participant Route as comment attachment revisions
    participant Upper as Upper layer
    Client->>Certify: request with shareLinkId and pageId
    Certify->>Certify: share link valid and target is not a disabled user page
    alt target is a disabled user page
        Certify-->>Route: no isSharedPage flag
        Route->>Upper: normal viewer check
        Upper-->>Route: null
        Route-->>Client: same answer as an unviewable page
    else other page
        Certify-->>Route: isSharedPage flag
        Route-->>Client: content
    end
```

印を付けないだけで、各ルートの後ろの処理は変えない。印の無い要求は普通の閲覧判定へ落ち、中心の変更で `null` になる。ゲストは `login-required` でログインを求められ、共有リンクの API は `share-link-invalid` を返す。どちらも、期限切れのリンクと同じ見え方になる。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | `/user` とその下を対象にする | DisabledUserPagesDefinition | `isDisabledUserPagePath`、`USER_PAGES_ROOT` | — |
| 1.2 | `/users` などは今と同じ | DisabledUserPagesDefinition、ContractTest | 除外条件 `^/user(/|$)` | — |
| 1.3 | 誰にも隠す | ViewerScope、SharedLinkGate、AdminShareLinkList | `addViewerCondition` | 共有リンク |
| 1.4 | 無効なら公開範囲だけ | ViewerScope | `areUserPagesDisabled` | — |
| 1.5 | 戻せば元どおり | ViewerScope、DataRetention | 設定を毎回読む | — |
| 2.1 | 本文を返さない | ViewerScope、SharedLinkGate | 上の層の関数 | 共有リンク |
| 2.2 | コメント・添付・タグを返さない | ViewerScope、SharedLinkGate | `isAccessiblePageByViewer` ほか | 共有リンク |
| 2.3 | 付随情報を返さない | ViewerScope | `countBy*`、`findPageAndMetaDataByViewer` | — |
| 2.4 | 共同編集を受け付けない | ViewerScope | `isAccessiblePageByViewer` | — |
| 2.5 | 通知・Change Proposal の表示 | ViewerScope | `findByIdsAndViewer` | — |
| 3.1 | 一覧から除く | ViewerScope、ActivityListFilter、RefsAwaitFix | `addConditionToFilteringByViewerForList`、`buildListablePageFilter` | — |
| 3.2 | AI の子ページ一覧から除く | ViewerScope | `addViewerCondition` | — |
| 3.3 | 検索は今と同じ | （変えない） | `excludeUserPagesFromQuery` | — |
| 4.1 | 共有リンクの画面 | SharedLinkGate、SharedPageProps | 共有リンクの分岐 | 共有リンク |
| 4.2 | 共有リンク経由のコメント・添付 | SharedLinkGate | 2 つの middleware | 共有リンク |
| 4.3 | 共有リンクの発行と一覧 | ViewerScope | `findByIdAndViewer` | — |
| 5.1 | 更新・削除・改名元・複製元を断る | ViewerScope | 上の層の関数 | — |
| 5.2 | 小さな書き込みを断る | ViewerScope | 上の層の関数 | — |
| 5.3 | ユーザーページのパスへの作成・移動・複製を断る | NewPathWriteGuard | `findUserPageWriteRefusal` | — |
| 5.4 | Change Proposal の適用を断る | ViewerScope、NewPathWriteGuard | 既存の呼び出し | — |
| 5.5 | 購読の解除は受け付ける | （変えない） | 購読の解除は閲覧判定を通らない | — |
| 6.1 | 閲覧権限の無いページと同じ答え | ViewerScope | 各ルートの既存の null の扱い | — |
| 6.2 | 同じ画面 | ViewerScope、SharedPageProps | `isForbidden: true` | — |
| 6.3 | 新しいパスは理由が分かる答え | NewPathWriteGuard | `'User pages are disabled'` | — |
| 6.4 | 本文と付随情報を含めない | ViewerScope | `null` を返す | — |
| 7.1 | データを消さない | DataRetention | 削除処理を足さない | — |
| 7.2 | 移行処理が購読を消さない | SubscriptionMigrationFix | 下の層の判定 | — |
| 7.3 | ホームページの作成 | （変えない） | 上の層を通らない | — |
| 7.4 | ホームページの削除 | （変えない） | 上の層を通らない | — |
| 7.5 | ユーザーページ以外は今と同じ | ViewerScope、ContractTest | 下の層を変えない | — |
| 8.1 | 新しい機能も自動で従う | ViewerScope | `addViewerCondition` | — |
| 8.2 | 下の層の利用を検査する | ViewerConditionGuard | lint | — |
| 8.3 | 定義は 1 つ | DisabledUserPagesDefinition | 定義のモジュール | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| DisabledUserPagesDefinition | service（定義） | 設定と対象のパスの定義を 1 か所に置く | 1.1, 1.2, 8.3 | configManager (P0)、`@growi/core` (P0) | Service |
| ViewerScope | model | 上の層の閲覧判定に設定を効かせる | 1.3–1.5, 2.x, 3.1, 3.2, 4.3, 5.1, 5.2, 5.4, 6.1, 6.2, 6.4, 7.5, 8.1 | DisabledUserPagesDefinition (P0)、下の層 (P0) | Service |
| SharedLinkGate | middleware、service | 共有リンクがユーザーページに抜け道を作らないようにする | 1.3, 2.1, 2.2, 4.1, 4.2 | DisabledUserPagesDefinition (P0) | Service |
| SharedPageProps | SSR | 共有ページの画面を閲覧不可の表示にする | 4.1, 6.2 | findPageAndMetaDataByViewer (P0) | State |
| AdminShareLinkList | route | 管理画面の共有リンク一覧から隠す | 1.3 | DisabledUserPagesDefinition (P1) | API |
| ActivityListFilter | service | ユーザーの活動の一覧から除く | 3.1 | DisabledUserPagesDefinition (P0) | Service |
| RefsAwaitFix | package route | `/refs` で公開範囲の条件を確実に付ける | 3.1 | ViewerScope (P0) | API |
| NewPathWriteGuard | service、route | まだ無いパスへの書き込みを断る | 5.3, 5.4, 6.3 | DisabledUserPagesDefinition (P0) | Service |
| SubscriptionMigrationFix | migration | 購読を消す移行処理を設定に左右されなくする | 7.2 | 下の層 (P0) | Batch |
| RedundantCheckRemoval | route、service | 重複した入口ごとの判定を消す | 8.1, 8.3 | ViewerScope (P0) | — |
| ViewerConditionGuard | tooling | 下の層の利用を許可リストに限る | 8.2 | なし | Batch |
| ContractTest | test | 上の層の関数 × パス × 設定の契約を守る | 1.1, 1.2, 1.4, 7.5, 8.1 | ViewerScope (P0) | — |
| DataRetention | （方針） | 設定でデータを消さない | 7.1 | — | — |

### service（定義）

#### DisabledUserPagesDefinition

| Field | Detail |
|-------|--------|
| Intent | 「設定によって隠すユーザーページ」を 1 か所で定義する |
| Requirements | 1.1, 1.2, 8.3 |

**Responsibilities & Constraints**
- 設定の読み取り（`areUserPagesDisabled`）、パスの判定（`isDisabledUserPagePath`）、除外する根のパス（`USER_PAGES_ROOT = '/user'`）を持つ。
- パスの判定は `isUsersTopPage(path) || isUserPage(path)`、除外条件は `EXCLUDE_USER_PAGES` の `^/user(/|$)`。生の検索条件を書く所（ユーザーの活動）もこれを使い、Prisma の関連で絞る所は隣の `USER_PAGES_WHERE` を使う。各所で条件を書き直さない。2 つは同じ集合を表す。契約のテストで、`/user`、`/user/a`、`/user/a/b` が当たり、`/users`、`/user2`、`/trash/user/a`、`/` が当たらないことを両方について確かめる。
- model を import しない。

**Contracts**: Service [x]

```typescript
export const USER_PAGES_ROOT = '/user';
export const areUserPagesDisabled = (): boolean;
export const isDisabledUserPagePath = (path: string): boolean;
```
- Preconditions: 設定が読み込まれていること（`getConfig` は読み込み前に例外を投げる）。移行処理からは呼ばない。

### model

#### ViewerScope

| Field | Detail |
|-------|--------|
| Intent | 上の層の閲覧判定がユーザーページを返さないようにする |
| Requirements | 1.3, 1.4, 1.5, 2.1–2.5, 3.1, 3.2, 4.3, 5.1, 5.2, 5.4, 6.1, 6.2, 6.4, 7.5, 8.1 |

**Responsibilities & Constraints**
- `addViewerCondition` は、下の層の条件を足したあと、`addConditionToExcludeDisabledUserPages()` を呼ぶ（設定が有効なときだけ `EXCLUDE_USER_PAGES` を足す）。引数は増やさない。
- `findByIdAndViewer`、`countByIdAndViewer`、`addConditionToFilteringByViewerForList`、`isAccessiblePageByViewer` は、グループの解決と下の層の呼び出しをやめ、`addViewerCondition` に同じ引数（`includeAnyoneWithTheLink` などの真偽値を含む）を渡す。公開範囲の判定の結果は今と変えない。
- `isAccessiblePageByViewer` の取得後の `isUserPage` の判定は消す（`/user` そのものも閉じる）。
- `findManageableListWithDescendants` は、対象が GRANT_RESTRICTED のとき結果に足す処理を、対象が無効なユーザーページなら行わない。
- `findTemplate` と `findAncestorByPathAndViewer` は付け替えない。前者はユーザーページの下での作成が断られるため影響が無く、後者は model の外から呼ばれない。どちらも lint の許可リストの範囲（model のファイル）に入る。
- 設定は呼び出しのたびに読むので、管理者が設定を戻せばすぐに元どおりになる（1.5）。

**Dependencies**
- Inbound: 約 60 ファイルの route・service・feature（P0）
- Outbound: DisabledUserPagesDefinition（P0）、`addConditionToFilteringByViewer`（P0）

**Contracts**: Service [x]
- 既存の関数の引数と戻り値の型は変えない。
- Postcondition: 設定が有効なら、戻り値にパスが `^/user(/|$)` のページを含まない。count はそれを数えない。`isAccessiblePageByViewer` は `false` を返す。
- `findPageAndMetaDataByViewer` の通常の分岐は、上の層が `null` を返したとき既存の `Page.count` で `isNotFound: true, isForbidden: true` を返す。この分岐は変えない。

**Implementation Notes**
- Integration: `page.ts` は定義のモジュールを import する（定義のモジュールは model を import しないので循環しない）。
- Validation: ContractTest。既存の `page.integ.ts` と、上の層を通る約 30 本のルートの integ テストが通ること。
- Risks: 上の層を使うのにユーザーページを見る必要がある呼び出し元を取りこぼすと、データが消えたり処理が止まったりする。調べた範囲では、該当するのは移行処理だけだった（SubscriptionMigrationFix）。古い形式のページの変換（`normalizeParentByPath`）は、パスにページが無いか空のページのとき、そこにページを作ってから上の層で読み直す。途中で止まると作ったページと件数のずれが残るので、何も書く前に、閲覧できないページと同じ `FORBIDDEN` で断る。

### middleware、service

#### SharedLinkGate

| Field | Detail |
|-------|--------|
| Intent | 共有リンクの印が、ユーザーページの閲覧判定を飛ばさないようにする |
| Requirements | 1.3, 2.1, 2.2, 4.1, 4.2 |

**Responsibilities & Constraints**
- `certifySharedPage`: 共有リンクが有効だと確かめたあと、対象ページのパスを取り、`isDisabledUserPagePath` なら印を付けずに `next()` する。パスを取る検索が 1 回増える。
- `certify-shared-page-attachment`: `shareLink.relatedPageId` のページのパスで同じ判定をする。
- `findPageAndMetaDataByViewer` の共有リンクの分岐: `Page.findOne` の結果が無効なユーザーページなら `null` として扱い、通常の分岐と同じ `isNotFound: true, isForbidden: true` を返す。判定は引数の `pageService.isDisabledUserPage` に頼む。この関数は Next.js の画面側にも別に組み込まれ、そこで import した `configManager` は設定が読み込まれておらず、`getConfig` が例外を投げるため。
- 印を付けないだけで、各ルート（v1 コメント、`canViewCommentsOfPage`、添付、リビジョン、`/page/info`）は変えない。

**Contracts**: Service [x]
- Postcondition: 設定が有効で対象が無効なユーザーページなら、`req.isSharedPage` は `true` にならない。

#### SharedPageProps

- `pages/share/[[...path]]/page-data-props.ts` は、共有リンクの分岐が `null` を返したとき、`meta.isForbidden` が真なら今の無効なユーザーページの分岐と同じ props（`isNotFound: true` と `isForbidden: true` の meta）を返す。今の個別の判定はこれで不要になる（4.1、6.2）。

#### AdminShareLinkList

- `security-settings/index.js` の `/all-share-links` は、設定が有効な間、`relatedPage.path` が無効なユーザーページのリンクを除いて返す。件数（ページ送りの総数）も除いた後の数にする（1.3）。

### service

#### ActivityListFilter

- `buildListablePageFilter` は、`areUserPagesDisabled()` なら `EXCLUDE_USER_PAGES` を `$and` に足す（3.1）。

#### NewPathWriteGuard

| Field | Detail |
|-------|--------|
| Intent | まだ無いユーザーページのパスへの作成・移動・複製を断る |
| Requirements | 5.3, 5.4, 6.3 |

**Responsibilities & Constraints**
- 既存の `findUserPageWriteRefusal` を使う。新しい関数は作らない。
- 呼び出し元: create-page、複製の移動先、改名の移動先、Slack からの作成、Change Proposal（既存）。
- 改名と複製では、移動先が使用中かを確かめる 409 の判定より前に呼ぶ（設定の答えを先に返す）。
- 断るときの答えは今の文字列（`'User pages are disabled'`、持ち主がいないときは今の各ルートの文字列）のまま。`code` は足さない（新しい code はクライアントの訳が要るため。`page-write-action-403-404.md`）。
- 既存のページの判定は、上の層が `null` を返すので不要である。関数は新しいパスだけを受け取る。

**Contracts**: Service [x]

```typescript
export type UserPageWriteRefusal =
  | 'user-pages-disabled'
  | 'user-home-owner-missing';
export const findUserPageWriteRefusal: (
  newPath: string,
) => Promise<UserPageWriteRefusal | null>;
```

### migration

#### SubscriptionMigrationFix

| Field | Detail |
|-------|--------|
| Intent | 購読を消す移行処理が、設定に関わらず公開範囲だけで判定する |
| Requirements | 7.2 |

**Batch / Job Contract**
- Trigger: migrate-mongo（未適用のインスタンスだけ）。公開済みのリリースには未収録なので、ファイルを直接直す。
- Input: 利用者ごとの購読しているページの id。
- 判定: `new Page.PageQueryBuilder(Page.find({ _id: { $in: pageIds } }), true)` に、利用者の所属グループ（`UserGroupRelation` と `ExternalUserGroupRelation`）を解決して下の層の `addConditionToFilteringByViewer(user, groups, true)` を足す。今の `findByIdsAndViewer(..., null, true, true)` と同じ公開範囲の判定で、設定は読まない。
- Idempotency: 今と同じ（同じ判定を繰り返しても結果は変わらない）。
- 設定を読まないので、migrate-mongo の CLI で設定が読み込まれていなくても動く。

### package route

#### RefsAwaitFix

- `/refs` は添付という内容の情報を返すので、`addViewerCondition(user)`（閲覧できるか）で絞る。一覧用の `addConditionToFilteringByViewerForList` は使わない。一覧の設定が初期値のときは閲覧できないページも含み、「リンクを知る人だけ」のページは必ず除くためである。
- 名指しされたページ（`pagePath`、または `prefix` そのもの）は、`/ref` と同じく「リンクを知る人だけ」でも対象にする。ただし同じパスに閲覧できるほかのページがあるときは、そちらだけを使う。
- 変更前は一覧用の条件を await せずに検索していて、ログイン中の利用者に公開範囲の条件が付いていなかった（設定と関係のない既存の不具合）。

### tooling

#### ViewerConditionGuard

| Field | Detail |
|-------|--------|
| Intent | 下の層の関数を、許可したファイルの外から使ったら lint で失敗させる |
| Requirements | 8.2 |

**Batch / Job Contract**
- Trigger: `pnpm run lint`（`lint:viewer-condition`）。CI の `ci-app-lint` で動く。
- 対象: `apps/app/src` の `*.ts`、`*.tsx`、`*.js`（テストを除く）。
- 検出: 識別子 `generateGrantCondition`、`addConditionToFilteringByViewer`、`addConditionToFilteringByViewerToEdit` を、識別子として完全一致で探す（`addConditionToFilteringByViewerForList` を誤って拾わない）。コメントと文字列は除く。
- 許可リスト（ファイル単位、検査の中の定数）: `server/models/page.ts`、`server/models/obsolete-page.js`、`server/service/page-grant.ts`、`server/service/page/index.ts`、`server/service/page/duplicate/run-descendant-duplication-v4.ts`、`server/service/activity/build-listable-page-filter.ts`、`features/growi-vault/server/services/reconcile/reconcile-target.ts`、`migrations/20261207120000-delete-subscriptions-to-unviewable-pages.js`。
- 出力: `file:line [viewer-condition] <識別子> is the grant-only filter; use addViewerCondition or a *AndViewer finder, or add the file to the allow list with a reason`、exit 1。
- 形: `route-top-level-guard.cjs` と同じく、`collectViolations(source, filename)` を export し、隣の spec で違反する例と許可する例を試す。

## Data Models

データの形は変えない。除外条件はクエリの条件だけで、新しい index は足さない（`path` の既存の index で足りる見込み。性能は Testing Strategy で確かめる）。

## Error Handling

### Error Strategy

設定で断るとき、存在するページには新しい答えを作らず、各入口が閲覧できないページに返している既存の答えをそのまま使う。

| 入口 | 設定で断ったときの答え（変更後） |
|---|---|
| GET `/page`、SSR のページ画面 | 403 `page-is-forbidden` と `isForbidden: true` の meta（閲覧できないページと同じ。`page-write-action-403-404.md` の例外のまま） |
| 改名・複製・`/page/info` | 404 `notfound_or_forbidden` |
| 更新 | 400 `notfound_or_forbidden` |
| 共有リンクの API | 404 `share-link-invalid`（期限切れのリンクと同じ） |
| 共有リンク経由のコメント・添付（ゲスト） | ログインを求める（印の無い要求と同じ） |
| まだ無いパスへの作成・移動・複製 | 400 `'User pages are disabled'`（今と同じ文字列。6.3） |

### Monitoring

新しいログは足さない。断った操作は、既存の activity の記録（失敗は `ACTION_UNSETTLED`）に残る。

## Testing Strategy

### 契約のテスト（integ。ContractTest）

- 上の層の関数（`findByIdAndViewer`、`findByPathAndViewer`、`findByIdsAndViewer`、`countByIdAndViewer`、`countByPathAndViewer`、`addViewerCondition` を使う一覧、`addConditionToFilteringByViewerForList`、`isAccessiblePageByViewer`、`findPageAndMetaDataByViewer` の通常の分岐と共有リンクの分岐）× パス（`/user`、`/user/a`、`/user/a/b`、`/users`、`/user2`、`/trash/user/a`）× 設定（有効・無効）× 閲覧者（管理者、ページの持ち主、ほかの利用者、ゲスト）の表を 1 つのテストにする。有効なら `/user` 系だけが消え、無効なら公開範囲の判定だけになることを確かめる（1.1–1.4、8.1）。
- 下の層（`addConditionToFilteringByViewer`、`addConditionToFilteringByViewerToEdit`）は、設定が有効でもユーザーページを返す（7.5）。
- 定義のモジュールの `isDisabledUserPagePath` と除外条件が、同じパスの表で同じ結果になる（8.3）。

### ルートの integ テスト（今まで漏れていた入口）

- 設定が有効なとき、次がユーザーページについて閲覧できないページと同じ答えを返す: `/page/export/:pageId`、`.md` の入口、`/revisions/diff`、`/page-listing/info` と `/item`、一括書き出し（`/` を基点にしてユーザーページが入らない）、行内コメント、コメントのリアクション、`/user` そのものへのタグ更新と Yjs の接続（2.1–2.4、6.1）。
- 共有リンク経由: ユーザーページの共有リンクで、コメント・添付・リビジョン・`/page/info` を求めても返らない。共有ページの SSR は閲覧不可の props を返す（4.1、4.2、6.2）。
- 書き込み: 削除（ごみ箱へ、完全な削除、一括）、改名の移動元と移動先、複製の移動先、いいね、ブックマーク、公開範囲の変更、共有リンクの発行が断られる。購読の解除は受け付ける（5.1–5.3、5.5）。
- 一覧: ユーザーの活動、ユーザーが作ったページ、lsx、`/refs` にユーザーページが出ない。`/refs` はログイン中の利用者でも公開範囲の条件が付く（3.1）。
- 管理画面の共有リンク一覧に、ユーザーページのリンクが出ない（1.3）。
- 移行処理: 設定が有効なインスタンスで実行しても、閲覧できるユーザーページへの購読が残る。閲覧できないページへの購読は今と同じく消える（7.2）。
- システムの処理: 設定が有効でも、ユーザー登録でホームページが作られ、ユーザー削除でホームページが消える（7.3、7.4）。
- 設定を有効から無効に戻すと、同じ要求がユーザーページを返す（1.5）。
- 設定の切り替えは `configManager.updateConfigs({ 'security:disableUserPages': v })` を使い、`afterEach` で戻す。

### 単体テスト

- `viewer-condition-guard.spec.ts`: 許可リストの外で 3 つの識別子を使うと違反になる。`addConditionToFilteringByViewerForList` やコメントの中の名前は違反にならない。許可リストのファイルは違反にならない（8.2）。
- `certify-shared-page` の spec（あれば拡張）: 無効なユーザーページで印が付かない。

### 性能

- `^/user(/|$)` の `$not` 条件は、既存の `findRecentUpdatedPages` と `findListWithDescendants` が設定の有効時に使っている条件と同じで、新しい形ではない。ページツリーと最近の変更の応答時間が、設定の有効・無効で変わらないことを、既存の integ テストの実行時間で見る。

## Security Considerations

- 認可の変更なので、実装後に `/security-review` を行う。
- 答えは閲覧できないページと同じにし、設定の状態やページの存在を新しく漏らさない。ページの画面が「閲覧不可」と「見つからない」を区別する点は、`page-write-action-403-404.md` が決めた例外のまま残る。
- `RefsAwaitFix` は設定と関係のない既存の公開範囲の漏れである。

## Migration Strategy

1 つの PR で出す（ユーザーの決定）。PR の中では、コミットを次の順に積む。途中のコミットでも害は無い（同じ判定が二重になるだけ）。

1. 定義、ViewerScope、SubscriptionMigrationFix、RefsAwaitFix と契約のテスト。
2. SharedLinkGate、SharedPageProps、AdminShareLinkList、ActivityListFilter、NewPathWriteGuard。
3. RedundantCheckRemoval。ローカルのブランチ `refactor/disable-user-pages-checks` の作業（create-page を `findUserPageWriteRefusal` に寄せた変更など）を、ここで使えるか確かめる。
4. ViewerConditionGuard。
5. ルートの integ テストと、Amend target の記述。

## Amend target

この spec は、次の完成済みの spec の記述を変える。設定の扱いはほかに持ち主の spec が無いので、この spec が standing spec として持ち続け、各 spec の個別の記述はこの spec への参照に置き換える（`.claude/rules/spec-lifecycle.md` の「Alternative: stay as a standing spec」）。

| spec | 変わる記述 | 変更後 |
|---|---|---|
| `change-proposal-core` research.md:324-326 | 「完全な削除は `disableUserPages` を確かめない」 | 削除も上の層の判定で断られる。設定の扱いはこの spec を参照 |
| `ai-agentic-search` design.md:144, 197, 311、requirements.md:87 | `GetPageContentTool` が設定を自分で判定する例外 | 例外を消し、`findByIdAndViewer` が設定に従うことをこの spec で参照 |
| `change-proposal-ai-agent` design.md:325 | AI の編集の経路の個別の判定 | この spec を参照 |

requirements.md の番号は変えない。Revalidation Triggers は上の「Revalidation Triggers」に両方向で書く。
