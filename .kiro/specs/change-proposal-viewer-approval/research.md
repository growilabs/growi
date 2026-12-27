# Research & Design Decisions: change-proposal-viewer-approval

## Summary
- **Feature**: `change-proposal-viewer-approval`
- **Discovery Scope**: Extension（`change-proposal-viewer` の詳細ページの拡張。軽い調査）
- **Key Findings**:
  - core は、元のリビジョンが今も最新か（`baseIsLatest`）を Proposal 承認者にしか返していない。Proposal 作成者にも要件 1.3 の注意を出すには、core に小さな変更が要る。
  - `pending` (適用待ち) の Change オペレーションがあるのは、Change Proposal が `open` (進行中) のときだけである。Proposal 承認者に返らないライフサイクルを知らなくても、操作を出すかどうかを決められる。
  - 承認のあとに取り直した内容に、結果の状態と理由がすべて入っている。承認の応答（`ApplyResult`）を画面で解釈する必要は無い。

## Research Log

### core が Proposal 作成者と Proposal 承認者に返す値
- **Context**: 要件 1・2・5.3。同じ部品で両方の役割を扱えるかを確かめた。
- **Sources Consulted**: `server/services/to-operation-view.ts`、`review-views.ts`、`proposal-query.ts`、`proposal-view-parts.ts`、`review-scope-visibility.ts`
- **Findings**:
  - `viewerRole` は `requester`・`reviewer`・`other`。Proposal 作成者が Proposal 承認者にも指定されているときは `requester` になる。
  - `proposedBody` は、Proposal 作成者と、レビューできる `pending` の Change オペレーションについての Proposal 承認者に返る。
  - `baseIsLatest` と `order` は `role === 'reviewer'` のときだけ `reviewTarget` から入る。Proposal 作成者には `baseIsLatest` が返らない（`proposal-query.ts` の `reviewTargetsOf` と `to-operation-view.ts` の `participantFields`）。
  - `requesterState`（ライフサイクル・適用率・ページごとの通知設定）は Proposal 作成者にだけ返る。
  - Proposal 承認者には、適用済みでない Change オペレーションが状態によらず返る（`isJudgedByReviewScope`）。承認した結果が `failed` (適用失敗) や `stale` (見送り) になっても、取り直した内容に残る。
- **Implications**: 差分・承認・結果の表示は役割で分けずに作れる。`baseIsLatest` だけは core を直す。

### `pending` (適用待ち) とライフサイクルの関係
- **Context**: 要件 2.10。Proposal 承認者にはライフサイクルが返らないので、`open` でないことをどう知るかを確かめた。
- **Sources Consulted**: `server/models/change-proposal.ts` の `skipPendingOperations`・`closeIfStillOpen`・`settleIfNoPending`
- **Findings**: 破棄・期限切れ・取り下げは、ライフサイクルを変える同じ書き込みで、残りの `pending` をすべて `skipped` にする。`settled` は `pending` が無いことを条件に書く。
- **Implications**: 「`pending` の Change オペレーションが返っている」ことが、`open` であることを含む。

### 承認の対象が同じページに広がること
- **Context**: 要件 2.4。
- **Sources Consulted**: `server/services/decision-targets.ts`、`server/domain/expand-approval-targets.ts`
- **Findings**: `POST /:id/approve` に Change オペレーションの `key` を渡すと、core は、見る人に見える、同じページの `pending` もまとめて承認する。同じページかどうかは、新規作成はパス、ほかはページの ID で決める。スキップは、渡した `key` だけが対象になる。
- **Implications**: viewer は押された Change オペレーションの `key` だけを渡し、対象を自分では広げない。ただし、ほかの Change オペレーションも一緒に適用されることは画面で伝える。

### 承認の求めが途中で終わる場合
- **Context**: 要件 2.9・3.3。
- **Sources Consulted**: `server/services/reviewer-actions.ts`、`review-views.ts`
- **Findings**: ほかの適用が動いているときと、適用が例外で止まったときは、応答が `in-progress` になる。承認は保存されているので、取り直した Change オペレーションは `pending` のままで `approval` を持つ。共同編集中で戻ったときは `approval` が消え、`reason` が `page-being-edited` になる。作成の直後の自動適用で待っている間は、承認した人が記録されないので `approval` は返らない。
- **Implications**: `status` と `approval` の 2 つで、「承認できる」と「承認済みで適用を待っている」を見分けられる。自動適用の途中では承認の操作が出るが、押しても core は書き込みを重ねない。

### 差分の作り方
- **Context**: 要件 1.1・1.2。
- **Sources Consulted**: `client/viewer/stores/use-swrx-operation-diff.ts`、`features/change-proposal-ai/client/chat/OperationDiff.tsx`、`features/revision-diff/interfaces`
- **Findings**: `POST /revisions/diff` は 2 つのリビジョンの ID を受け取る。変更後の本文はまだリビジョンではないので使えない。AI チャットは、`GET /revisions/:id` で元の本文を取り、`createPatch`（`diff`）で差分を作っている。改行の CRLF を LF にそろえる処理もここにある。
- **Implications**: 同じ処理が viewer にも要る。

### viewer の契約の確かめ直し
- **Context**: viewer の design の U5・U6 と Revalidation Triggers。
- **Findings**:
  - U5（印や通知から開いて「見つからない」にならないこと）は、適用済みの Change オペレーションについての約束なので、そのまま成り立つ。「Proposal 作成者以外には `pending`・`failed`・`stale`・`skipped` と、全体の状態の `pending`・`partially-applied` は届かない」という説明は、Proposal 作成者でも Proposal 承認者でもない人についてだけ正しい。
  - U6（ライフサイクル・適用率・つながりを Proposal 作成者以外に返さないこと）は変わらない。
  - `OperationItem` と `ProposalSummaryHeader` の状態の表は、すべての状態の値を持つので、Proposal 承認者に `pending` などが返っても表示できる。
- **Implications**: viewer へ戻すときに U5 の説明を書き直す。

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| 既存の詳細ページの部品を広げる | `ChangeProposalDetail` が 1 つの hook を持ち、全体の操作の部品と Change オペレーションの部品に渡す | 差分・状態・取り消しと同じ場所で承認できる。同時に押せなくする制御が 1 か所で済む | `OperationItem` が大きくなる | 採用。操作の部分は別の部品に分ける |
| AI チャットの `ProposalCard` を詳細ページに置く | 既存のカードを使い回す | 新しい部品が少ない | 差分・取り消し・つながりが二重に出る。viewer が ai-agent に依存し、依存の向きが逆になる。Proposal 承認者を扱えない | 不採用 |
| Proposal 作成元ごとの操作の表（`REQUESTER_ACTION_SLOTS`）に登録する | 既存の置き場所を使う | 置き場所がもうある | Proposal 作成元で分岐し、Proposal 作成者にしか出ない。要件 5.1・5.2 に反する | 不採用 |

## Design Decisions

### Decision: `baseIsLatest` を Proposal 作成者にも返すように core を直す
- **Context**: 要件 1.3。core の要件 15.4 は、Proposal 承認者の指定が無いとき Proposal 作成者を Proposal 承認者とみなすので、core の要件 19.2 は Proposal 作成者にも `baseIsLatest` を返すと読める。実装は返していない。
- **Alternatives Considered**:
  1. core の取得が、Proposal 作成者にも `baseIsLatest` を返す
  2. viewer がページの今のリビジョンを取り、元のリビジョンと比べる
  3. 注意を Proposal 承認者にだけ出す
- **Selected Approach**: 1。`reviewTargetsOf` の対象を Proposal 作成者にも広げる。`order` は今のまま（Proposal 作成者は元の番号）にする。
- **Rationale**: 判定に使うページは core がもう読んでいるので、問い合わせは増えない。2 は、Change オペレーションごとに問い合わせが増え、core が持つ判定を viewer がやり直すことになる。3 は、Proposal 作成者に注意が出ない。Proposal 作成者は、Proposal 承認者を指定した Change Proposal でもいつでも承認でき（core の要件 16.3）、そのときも役割は `requester` になるので、Proposal 承認者の機能が有効になっても値は返らない。同じ承認をする 2 人のうち片方だけが、見送りになりうることを知らずに承認することになる。
- **Trade-offs**: 「core は変えない見込み」という brief の前提が変わる。変更は、応答に任意の項目が 1 つ増えるだけで、AI チャットのカードはこの項目を読まない。
- **Follow-up**: core の既存の結合テスト（`change-proposal-service-get-reviewer-values.integ.ts`）に Proposal 作成者の場合を足す。

### Decision: 承認の応答を解釈せず、取り直した内容だけを表示する
- **Context**: 要件 3.1〜3.4・5.4。
- **Alternatives Considered**:
  1. 応答の `results` を Change オペレーションごとに表示する（AI チャットのカードと同じ）
  2. 成功したかどうかだけを見て、詳細を取り直す
- **Selected Approach**: 2。
- **Rationale**: 状態・理由・承認済みかどうかは、取り直した `OperationView` にすべて入っている。1 では、同じ Change オペレーションの状態が応答と取得の 2 か所から来て、食い違うことがある。
- **Trade-offs**: 承認の直後に取り直しが失敗すると、結果がすぐには見えない。その場合も、前の表示を残す。

### Decision: 応答を受け取れないときは、失敗ではなく「結果が分からない」として扱う
- **Context**: 要件 3.6・4.4。適用は 1 ページあたり最大 30 秒待つことがあり、途中のプロキシが先に時間切れになると、core では適用が進んでいるのに画面には応答が届かない。
- **Alternatives Considered**:
  1. 操作できなかったと表示し、取り直さない（はじめの要件）
  2. 結果を確認できなかったと表示し、取り直す
- **Selected Approach**: 2。応答の無い失敗の型には、どの操作かを持たせず、「操作できなかった」という題と組み合わせられないようにする。
- **Rationale**: 1 は、適用されたのに失敗と表示し、適用待ちのままの表示を残す。core は適用の前に承認を記録するので、適用の途中で取り直しても、承認済みで適用を待っていると表示できる。
- **取り消しへの適用**: 「戻せるものを全部戻す」も同じ扱いにする（要件 3.7）。取り消しは別の Change Proposal を作って進むので、途中で取り直しても、まだ戻っていないように見える。このため文言で、処理が続いていることがあると伝え、もう一度行う前に確かめてもらう。

### Decision: 操作の状態は、部品ではなく Change Proposal ごとの atom に持つ
- **Context**: 要件 2.8・3.5。応答を待つ間に、一覧やほかの Change Proposal へ移って戻ることがある。
- **Alternatives Considered**:
  1. 詳細ページの部品の state に持つ
  2. 詳細ページに `key` を付けて、Change Proposal ごとに作り直す
  3. Change Proposal の id で引く atom に持つ
- **Selected Approach**: 2 と 3 を合わせる。atom に持つのは、操作中かどうかと、まだ画面に渡していない結果だけにする。画面に渡した結果と、確認のダイアログなどは部品に持ち、`ChangeProposalDetail` が中身に `key` を付けて Change Proposal ごとに作り直す。取り消しの送信も同じ形にする。
- **Rationale**: 1 と 2 だけでは、離れると操作中だったことを忘れ、もう一度送れてしまい、断られた理由も出ない。3 だけでは、見終わった結果がいつまでも残り、あとの状態と食い違う。

### Decision: 操作の送信は viewer に持ち、AI チャットの hook とは共有しない
- **Context**: `change-proposal-ai` の `use-change-proposal.ts` に、同じ API を呼ぶ関数がある。
- **Selected Approach**: viewer の `stores/proposal-actions.ts` に 4 つの関数を足す。
- **Rationale**: 依存の向きは ai-agent → core であり、viewer は ai-agent を import できない。共通の場所へ移すと、キャッシュの鍵と取り直す範囲が違う 2 つの画面を 1 つの hook で扱うことになる。重なるのは API を呼ぶ数行だけである。
- **Trade-offs**: API の URL を変えるときは 2 か所を直す。

### Decision: 差分を作る処理は core の共通の部品へ移し、両方の画面で使う
- **Context**: 元の本文の取得、改行の統一、`createPatch` は、AI チャットと詳細ページで同じでなければならない。
- **Selected Approach**: `client/shared/diff/proposed-diff.ts` を作り、AI チャットの `OperationDiff` もこれを使うように書き換える。
- **Rationale**: 改行の統一が片方だけ直ると、同じ変更の差分が画面によって違って見える。上の決定と違い、ここは挙動が同じでなければならない処理である。
- **Trade-offs**: ai-agent のファイルを 1 つ変える。表示は変えない。

### Decision: 確認のダイアログを 1 つの部品にまとめる
- **Context**: 要件 2.6・2.7。`RevertAllButton` に、パスを並べて確かめるダイアログがすでにある。
- **Selected Approach**: ダイアログの部分を `ConfirmOperationsModal` として切り出し、取り消し・すべて適用・破棄の 3 か所で使う。
- **Rationale**: 同じ形のダイアログが 3 つになる。閉じ方・送信中の扱い・最初のフォーカスをそろえられる。

### Decision: 「すべて適用」は `operationKeys` を省いて求める
- **Context**: 要件 2.6。
- **Alternatives Considered**: 確認で並べた Change オペレーションの `key` を渡す方法もある。
- **Selected Approach**: 省く。
- **Rationale**: core は、省いた求めを「全体の承認」として扱い、同じ人が残した全体の却下の記録を消す（core の要件 17.4）。`key` を渡すと、この記録が残る。Change Proposal の中身は作成のあとに増えないので、並べたものと対象は通常一致する。
- **Trade-offs**: 確認を開いている間に、見る人が閲覧できるページが増えると、並べていない Change オペレーションも適用される。AI チャットのカードと同じ扱いである。

### Synthesis
- **Generalization**: 要件 1・2・3 の Proposal 作成者向けと Proposal 承認者向けは、「core が承認を任せた Change オペレーション」への 1 つの操作として扱う。Proposal 作成者だけの操作は、その上に役割で足す。
- **Build vs. Adopt**: `reactstrap` の `Modal`、`diff`、`diff2html`、SWR をそのまま使う。新しい依存は足さない。
- **Simplification**: 応答の解釈、適用の途中の取り直しの繰り返し、Proposal 承認者だけの操作のための拡張点は作らない。

## Risks & Mitigations
- 承認の部分の配置を、あとから Proposal 承認者の操作（却下・放棄・記録）が加わる形でデザイナーと合わせていない — `dev/8.1.x` に取り込む前に、全体の操作の場所（`DecisionPanel`）と Change オペレーションごとの場所（`OperationDecision`）の 2 つを示して合意する。部品をこの 2 つに分けてあるので、位置が変わっても中身は変わらない。
- 新規作成の承認のあと、作られたページを Proposal 承認者が閲覧できず、ほかに見える Change オペレーションも無いと、詳細ページが「見つからない」に変わる — core の返す内容に従う。見えないページがあることを示さない約束（viewer の要件 10.1）を優先する。
- 適用が長くかかると、「承認済みで適用を待っている」のまま変わらない — 読み直すと分かることを文言で伝える（要件 5.5 により、自動では映さない）。

## References
- [requirements.md](./requirements.md)、[brief.md](./brief.md)
- [change-proposal-viewer の design.md](../change-proposal-viewer/design.md)（Boundary Commitments、U5・U6、OQ-V3）
- [change-proposal-core の requirements.md](../change-proposal-core/requirements.md)（要件 2・4・7・15–21）
