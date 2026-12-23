# Research & Design Decisions: change-proposal-mcp

## Summary
- **Feature**: `change-proposal-mcp`
- **Discovery Scope**: Extension（既存の MCP サーバーと Change Proposal core に入口を足す）
- **Key Findings**:
  - core の作成は、編集を「全文と元のリビジョン」で受け取る。置き換えの指示から全文を組み立てる処理、ページを ID とパスで引く処理、同じページの編集をまとめる処理は、AI チャット（`change-proposal-ai`）の中にあり、外に公開されていない。MCP も同じ処理が要る。
  - MCP の道具は、アクセストークンの値も、トークンに許された scope も受け取らない。認証は読み取りの scope だけを確かめる。書き込みの権限を道具で確かめるには、MCP サーバーの側で、許された scope を道具に渡す必要がある。
  - MCP の `get_page_content` はリビジョンの ID を返さない。全文の編集（要件 3.7）には、もとにしたリビジョンを利用者の AI が知る手段が要る。

## Research Log

### MCP サーバーの道具の作り（`feat/remote-mcp-server`）
- **Context**: 道具をどう足すか。
- **Sources Consulted**: `apps/app/src/features/mcp-server/server/services/mcp-tools/{types.ts,index.ts,index.spec.ts}`、`register-mcp-tools.ts`、`mcp-server-factory.ts`、`caller-context.ts`、`routes/mcp/auth/access-token-authenticator.ts`、`.kiro/specs/remote-mcp-server-route/`。
- **Findings**:
  - 道具は宣言の値（`McpToolDeclaration`: `name`・`title`・`description`・`action`・`annotations`・`inputSchema`・`outputSchema`・`run(caller, input, deps)`・`errorResults`・`fallbackOutput`）で、`MCP_TOOL_DECLARATIONS` に並べる。1 つの実行役（`register-mcp-tools.ts`）が、呼び出しのログと活動の記録（`deps.recordActivity(caller, action)`）を `run` の前に行い、`errorResults` に当たる結果を `isError` にし、例外は `fallbackOutput` にする。
  - `McpToolDeps` は `{ searchService, recordActivity }` だけである。
  - `index.spec.ts` は、道具の名前の一覧がちょうど 2 つであることと、すべての道具が `readOnlyHint: true` であることを確かめている。
  - 認証（暫定。OAuth に置き換える予定）は `AccessToken.findUserIdByToken(token, [SCOPE.READ.FEATURES.PAGE])` で持ち主を引き、読み取り専用ユーザーと有効でないユーザーを 401 で断る。返す `McpCallerContext` は `{ user, ip, endpoint, extra? }` で、`extra` は「router と道具には中身が分からない」と書かれた入れ物である。SDK に渡す `AuthInfo` のトークンは固定の文字列に置き換えられ、道具には本物のトークンが届かない。
  - 道具の一覧は固定（`listChanged: false`）で、検索が使えないときも検索の道具は一覧に出し、結果で知らせる（route の要件 3.9）。
- **Implications**: 書き込みの権限は、認証の時点で分かることを、型の決まった項目として `McpCallerContext` に載せて道具に渡す。道具の一覧は固定のまま、権限が無いときは結果で知らせる（要件 1.1・1.2）。

### アクセストークンの scope
- **Sources Consulted**: `packages/core/src/interfaces/scope.ts`、`apps/app/src/server/util/scope-utils.ts`、`apps/app/src/server/models/access-token.ts`。
- **Findings**:
  - ページの書き込みの scope は `write:features:page`（`SCOPE.WRITE.FEATURES.PAGE`）。トークンを作るときに、書き込みの scope には読み取りの scope が足され、`*` は個々の scope に広げて保存される。
  - `findUserIdByToken` は `scopes` を選んで返すので、認証の 1 回の問い合わせで、許された scope の一覧が手に入る。
  - `validateTokenScopes` は常に真を返す不具合があり、master では #12519 で消された。dev/8.1.x にはまだ残っている。使わない。
- **Implications**: 認証は、引いたトークンの `scopes` を `McpCallerContext` に載せる。2 回目の問い合わせは要らない。

### core の作成・承認・スキップ・破棄（dev/8.1.x）
- **Sources Consulted**: `apps/app/src/features/change-proposal/server/services/{change-proposal-service.ts,change-proposal-service-types.ts,reviewer-actions.ts,reviewer-action-auth.ts,requester-actions.ts,proposal-query.ts,proposal-activity.ts,check-create-targets.ts}`、`server/models/change-proposal.ts`、`interfaces/{change-proposal.ts,api.ts}`、`server/routes/write-access.ts`。
- **Findings**:
  - `createProposal` は `entry: 'mcp'` をすでに受け付ける。編集は `{ type: 'edit', pageId, baseRevisionId, body }`。`base-revision-mismatch` は、元のリビジョンがそのページのものでないときだけ返し、最新かどうかは適用のときに確かめる（`stale`）。作成の記録（`ACTION_CHANGE_PROPOSAL_CREATE`）は `request` の IP とエンドポイントで残す。
  - 対象の確かめ（`check-create-targets.ts`）は、閲覧できるか（`findByIdAndViewer`）と、ユーザーページの書き込みの規則（`findUserPageWriteRefusal`。新規作成のパスと移動先も含む）を見て、どちらも `target-unavailable` にする。
  - `approve(proposalId, { user, channel, trigger }, operationKeys?)` は Proposal 作成者のほかに Proposal 承認者も承認できる。`channel` は `'ui' | 'api' | 'ai-tool'`。`trigger` が `{ kind: 'background' }` なら、承認の記録（`ACTION_CHANGE_PROPOSAL_APPROVE`）は IP とエンドポイントを持たない。結果は `ApplyResult`（`{ type: 'done', results }` または `{ type: 'in-progress', results? }`）。
  - `skip(proposalId, user, keys)` と `discard(proposalId, user)` は Proposal 作成者だけを通し、ほかの人と存在しない ID には同じ `not-found` を返す。活動は記録しない（REST の route でも記録されずに捨てられる）。
  - スキップは `updateMany` で `key in [...]` に当たる `pending` だけを変えるので、`pending` でないキーや存在しないキーは黙って無視される。
  - `getForViewer(proposalId, viewer)` は、見る人が Proposal 作成者のときだけ `requesterState` を返す。
- **Implications**: 承認を Proposal 作成者に限る（要件 5.4・5.5）ことと、`pending` でないキーを断る（要件 5.7）ことは、MCP の側で `getForViewer` の結果を見て先に確かめる。

### AI チャットの、案を組み立てる処理（`change-proposal-ai`）
- **Sources Consulted**: `apps/app/src/features/change-proposal-ai/server/services/resolve-operations.ts`（255 行）、`server/domain/{group-operations.ts,assemble-edit-body.ts}`、`server/index.ts`、`server/services/core-service.ts`。
- **Findings**:
  - 入口に関係しない処理: ページを ID かパスで閲覧者として引く（無効にされたユーザーページは見つからない扱い）、組み合わせの規則（空、移動が 2 つ以上、空の新規作成、同じパスの新規作成、同じ呼び出しで作るページの編集）、無効にされた種類、同じページの編集を 1 つにまとめる、改行を LF にそろえて `@growi/core` の `applyStringEdits` を当てる、本文の合計の上限、失敗を呼び出し側の番号に戻す対応。
  - AI チャットだけの処理: 編集の結果が空なら断る、本文が大きく減る編集を断る。
  - これらは `change-proposal-ai` の barrel から公開されていない。
- **Implications**: 入口に関係しない部分を core に移し、AI チャットと MCP の両方が使う（Decision 1）。

### 本文の取得の道具とリビジョン
- **Sources Consulted**: `features/shared-ai-tools/server/read-page-content/read-page-content.ts`（`feat/remote-mcp-server`）、`.kiro/specs/remote-mcp-server-route/requirements.md` の要件 8.1・8.2。
- **Findings**: `pageContentSchema` にリビジョンの ID は無い。同じ関数と schema を AI チャットの `getPageContentTool` も使っていて、route の要件 8.1・8.2 は AI チャットの道具の結果を変えないことを求めている。
- **Implications**: 共有の関数の結果にリビジョンの ID を足し、MCP の `get_page_content` の出力にだけ載せる（Decision 3）。

### 詳細ページの URL
- **Findings**: `buildProposalHref` は `client/shared/proposal-links.ts` にあり、`/me/change-proposals/{id}` を返す。サーバーのコードは client のファイルを読み込まない。サイトの URL は `growiInfoService.getSiteUrl()` で取れ、MCP は `app:siteUrl` が無いと動かない（`isMcpAvailable`）。
- **Implications**: パスを作る関数を `features/change-proposal/interfaces/` に移し、client とサーバーの両方が使う。

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| 入口に関係しない組み立てを core に移す | ページの引き方・組み合わせの規則・置き換え・全文の確かめを core の公開の関数にし、AI チャットと MCP が使う | 1 か所で直せる。core にはすでに同じ確かめ（閲覧、ユーザーページ）がある | AI チャットの結果を変えない移し方が要る | 採用 |
| MCP が `change-proposal-ai` を読み込む | AI チャットの `resolveOperations` を公開して MCP が呼ぶ | 移す量が少ない | 入口どうしが依存する。AI だけの確かめが混ざる | 不採用 |
| MCP に同じ処理を書く | 約 250 行を MCP の側に写す | 既存のコードに触れない | 二重に持ち、ずれる | 不採用 |

## Design Decisions

### Decision 1: 入口に関係しない案の組み立ては、core が公開する
- **Context**: 要件 2.4・3.2–3.6・4.1・4.3。AI チャットと同じ処理が MCP でも要る。
- **Alternatives Considered**: 上の表。
- **Selected Approach**: core（`features/change-proposal/server`）に `resolveOperationInputs` を置き、ページの引き方、組み合わせの規則、無効にされた種類、編集のまとめ、置き換え、全文の編集の確かめ、本文の合計の上限を持たせる。入口ごとの確かめは、組み立てた本文ごとに呼ぶ関数（`checkAssembledBody`）として受け取る。AI チャットは、空の結果と大きく減る編集を断る関数を渡し、MCP は何も渡さない。
- **Rationale**: core は Proposal 作成元を知らない（core の brief）。移すのは作成元に関係しない処理だけで、作成元ごとの違いは引数で入口が持つ。確かめの関数を、組み立ての後ではなく同じ順番の中で呼ぶので、AI チャットの断り方（どの Change オペレーションのどの理由を先に返すか）が変わらない。
- **Trade-offs**: 完了済みの `change-proposal-core` と `change-proposal-ai-agent` のコードと design.md に触れる。core の公開の関数が 1 つ増える。
- **Follow-up**: `resolve-operations.integ.ts` と `propose-changes.integ.ts` を書き換えずに通すことを、移したことの確かめとする。

### Decision 2: 書き込みの権限は、許された scope として道具に渡す
- **Context**: 要件 1.2。道具は本物のトークンを受け取らない。`extra` は道具に中身が分からない入れ物と決められている。
- **Alternatives Considered**:
  1. `extra` に載せる — 決めた約束（道具に中身が分からない）に反する。
  2. 道具ごとにトークンをもう一度引く — 道具にトークンが届かないので、できない。
  3. `McpCallerContext` に型の決まった `scopes` を足す — 採用。
- **Selected Approach**: 認証が、引いたトークンの `scopes`（広げた後の一覧）を `McpCallerContext.scopes` に載せる。書き込みの道具は `write:features:page` が無ければ実行せずに `insufficient_scope` を返す。OAuth の認証に置き換えるときも、同じ項目を満たす。
- **Rationale**: 道具の一覧を接続ごとに変えずに済む（要件 1.1）。scope は認証の 1 回の問い合わせで手に入る。
- **Trade-offs**: `remote-mcp-server-route` の型と認証に触れる。`remote-mcp-server-oauth` に、この項目を満たす約束が増える。

### Decision 3: リビジョンの ID は MCP の `get_page_content` にだけ足す
- **Context**: 要件 3.7・3.8。route の要件 8.1・8.2（AI チャットの道具の結果を変えない）。
- **Selected Approach**: 共有の `readPageContent` の結果にリビジョンの ID を足す。MCP の `get_page_content` の出力に `revisionId` を足し、AI チャットの `getPageContentTool` は出力に載せない。
- **Rationale**: AI チャットの道具の結果を変えずに、MCP の利用者の AI が全文の編集のもとにしたリビジョンを指定できる。

### Decision 4: 全文の編集は、もとにしたリビジョンが最新のときだけ受け付ける
- **Context**: 要件 3.7・3.8。core は元のリビジョンがそのページのものであることしか確かめず、最新かどうかは適用のときに確かめる。
- **Selected Approach**: 組み立ての時点で、指定されたリビジョンがページの今のリビジョンと違えば `base-revision-changed` で断る。作ったあとに人が先に保存したときは、core が適用のときに `stale` (見送り) にする。
- **Rationale**: 作る時点で古いと分かっている全文の案は、作っても適用されないので、早く知らせる。

### Decision 5: 承認・スキップ・破棄は、先に Proposal 作成者の案かと `pending` のキーかを確かめる
- **Context**: 要件 5.4・5.5・5.7。core の承認は Proposal 承認者も通す。core のスキップは `pending` でないキーを黙って無視する。
- **Selected Approach**: 道具は `getForViewer` で案を読み、`requesterState` が無ければ（Proposal 作成者でなければ）「見つからない」、`open` でなければ「操作できない」、指定のキーが `pending` の Change オペレーションでなければ「`pending` でない」を返し、何も変えない。そのあと core の `approve`・`skip`・`discard` を呼ぶ。承認の `channel` は `'api'`（トークンでの操作。REST と同じ）にする。
- **Rationale**: core の型と振る舞いを変えずに要件を満たす。確かめと実行の間に状態が変わったときは、core の結果（`not-open` など）をそのまま返す。

### Decision 6: 記録は、MCP の道具の記録と core の記録を両方残す
- **Context**: 要件 6.1・6.2。
- **Selected Approach**:
  - 道具ごとに `ACTION_MCP_TOOL_*` を足し、MCP の実行役が既存の道具と同じく記録する（監査ログの設定で選んだときだけ残る。既存の MCP の道具と同じ群）。
  - 作成は `request` に呼び出しの IP とエンドポイントを渡し、core が `ACTION_CHANGE_PROPOSAL_CREATE` を残す。
  - 承認は `trigger: { kind: 'background' }` で呼び、core が `ACTION_CHANGE_PROPOSAL_APPROVE` を Proposal 作成者の操作として残す。この記録は IP とエンドポイントを持たない（MCP の道具の記録が持つ）。
  - スキップと破棄は、core が記録しないので、MCP の道具の記録だけが残る。REST とチャットからの操作と同じである。
- **Rationale**: core を変えずに、AI チャットと同じ種類の記録を残す（要件 6.2）。

### Decision 7: 道具は `change-proposal-mcp` の feature に置き、MCP サーバーの一覧がそれを読み込む
- **Selected Approach**: `features/change-proposal-mcp/server/` に 4 つの道具の宣言を置き、barrel から一覧で公開する。`mcp-server` の `MCP_TOOL_DECLARATIONS` がそれを足す。core のサービスは、MCP サーバーの部品の依存に、遅れて作る取得の関数として足す。SDK の型は `import type` だけで使う。
- **Rationale**: route の Decision「道具は宣言の一覧と 1 つの実行役」に沿い、宣言を足すだけで済む。

### Decision 8: Proposal 承認者、`follow-up` (後続) Proposal・`rework` (見直し) Proposal のつながり、ページごとの通知設定を、道具の入力で受け付けない
- **Context**: 要件 2.6 と、要件の Out of scope。core の `createProposal` は、省略できる `reviewers`・`basedOn`・`perPageNotifications` を受け付ける。
- **Selected Approach**: 3 つとも道具の入力に置かない。core には渡さず、core の初期値で作る（承認者なし、つながりなし、ページごとの通知は「出す」）。理由は項目ごとに違う:
  - **Proposal 承認者**: core は、設定キー `app:changeProposalReviewersEnabled`（初期値は無効）が有効になるまで、承認者の指定を受け付けない。umbrella の roadmap.md の公開の順序では、承認者向けの画面と、AI チャットの承認者を指定する入口が入るまで、この設定を有効にしない。今受け付けても core が断るだけで、AI チャットにもまだ指定の入口が無い。
  - **後続・見直しのつながり**: MCP には Change Proposal を読む道具が無い（Out of scope）ので、外部の AI は、元にする Change Proposal の Change オペレーションのキーと状態を知る手段が無い。AI チャットは、元にする Proposal を人がボタンで選び、AI の入力から受け取らない（`change-proposal-ai-agent` の research.md「後続・見直しのオリジナルは、チャットの API の入力で受け取る」）。MCP には人だけが選ぶ経路が無い。ただし、AI チャットがそう決めた理由（ページの本文に書かれた指示で、AI が作成者の別の Proposal を指すおそれ）は、MCP ではそのまま当てはまらない。MCP は、何を書くかの責任を利用者とその AI に置いているためである。読む道具を足すときに、つながりを受け付けるかを決め直す。
  - **ページごとの通知設定**: AI チャットも、作るときには渡さない（`change-proposal-ai-agent` の要件 7.12）。作ったあとの切り替えは、Proposal を作る入口の画面が持つ（umbrella の roadmap.md）。
- **Trade-offs**: MCP には自前の画面が無く、viewer の詳細ページはページごとの通知設定を表示するだけなので、MCP から作った Change Proposal は、ページごとの通知設定を「出す」から変える手段が無い。適用でページごとの通知を出したくない利用者は、管理者の設定で止めるしかない。詳細ページに切り替えを置くか（`change-proposal-viewer-approval` か viewer の amend spec）を決めるまで、この状態を受け入れる。

### Decision 9: 極端にふくらむ置き換えは、案の組み立てが当てる前に断る
- **Context**: `replaceAll` は短い指示で本文を極端に大きくできる（`a` を `a` 10 個にする指示を 8 つ重ねると約 100 MB。約 50 KB のページなら、10 KB の文字列への指示 1 つで約 95 MB）。本文の合計の上限を最後に確かめるだけでは、巨大な本文を作ってから断ることになる。
- **Alternatives Considered**:
  1. 道具の入力で、指示の数や文字数を制限する。用語をまとめて直すような普通の指示と形で区別できない。
  2. 置き換えを当てる関数に上限を持たせる。置き換えの関数に、Change Proposal の決まりが入る。
  3. 置き換えの関数とは別に、案の組み立てが置き換える箇所を数えて大きさを計算する。本文を調べる回数が増え、サーバーが止まる時間が延びる。
  4. すべての指示を元の本文に対して当てる。結果の大きさが先に正確に分かり、連鎖でふくらまない。前の指示の結果に次の指示を当てられなくなり、要件 3.2 を変えることになる。
  5. 置き換えの関数（`splitAtMatches`）は置き換える箇所で分けた本文を返し、案の組み立て（`assembleEditBody`）が、つなぐ前に大きさを計算して断る（採用）。
- **Rationale**: 上限は Change Proposal の決まりなので、それを知っている組み立てが確かめる。分けた結果を大きさの計算と組み立ての両方に使うので、本文を調べるのは指示ごとに 1 回で済む。AI チャットと MCP の両方に効く。
- **Trade-offs**: 大きさは抑えられるが、処理の時間は抑えられない。上限いっぱいの本文に、長さの変わらない `replaceAll` を何十も重ねると、サーバーが長く止まる（100 個で約 15 秒）。MCP の道具では、1 回の呼び出しの置き換えの指示の合計に上限を置いて防ぐ（tasks.md の 3.1）。途中の結果が上限を超える指示の並びは、最後の本文が上限に収まる場合も断る。避けるには 4 が要るので、受け入れる。

## Risks & Mitigations
- 移した組み立てで AI チャットの断り方が変わる — 既存の結合試験を書き換えずに通す。確かめの関数を同じ順番の中で呼ぶ。
- 外部の AI が Proposal 作成者の名で承認まで行い、人が見ないまま適用される — 道具の説明で承認の意味を伝える。詳細ページからの承認は `change-proposal-viewer-approval` が足す。自動適用の設定（初期値は「しない」）は管理者が決める。
- `feat/remote-mcp-server` が合流する前に、MCP の側の型や実行役が変わる — 合流してから MCP の側のタスクを始め、そのときに宣言の型を確かめ直す。
- ユーザーページの判定を中心の関数へ移す作業（「Refactor disabling user pages」のセッション）と重なる — この spec では新しい判定を足さない。その spec の変更を Revalidation Triggers に入れる。

## References
- `.kiro/specs/change-proposal-core/research.md` — 「Change Proposal の作成は、プロセスの中から呼ぶサービスとして提供する」（作成元は入口の spec が決める）
- `.kiro/specs/change-proposal-ai-agent/research.md` — 外部の `@growi/mcp-server` の `editPage` と、置き換えの規則
- `.kiro/specs/remote-mcp-server-route/`（`feat/remote-mcp-server`）— 道具の宣言と実行役、認証、記録の決定
- `.kiro/specs/change-proposal-viewer-approval/brief.md` — 詳細ページからの承認
