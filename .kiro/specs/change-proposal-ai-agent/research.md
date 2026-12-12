# Research & Design Decisions: change-proposal-ai-agent

## Summary
- **Feature**: `change-proposal-ai-agent`
- **Discovery Scope**: Extension（既存の GROWI AI Agent に書き込みの道具を足し、兄弟の spec `change-proposal-core` のサービスと API を使う）
- **Key Findings**:
  - core の作成のサービスは、作成の直後に管理者の自動適用の方針で Change オペレーションを適用する。作成のときに「この Change オペレーションは自動で適用しない」と指定する手段は無い。core が作成の直後に自動適用しない Proposal（`rework` (見直し) Proposal と、Proposal 作成者以外の Proposal 承認者を指定した Proposal。core の要件 13.4・15.11）もあるが、core は `pending` (適用待ち) の Change オペレーションの変更後の本文を Proposal 承認者にも返し（core の要件 19.2）、`follow-up` (後続) Proposal と `rework` (見直し) Proposal はオリジナルの Proposal の Proposal 承認者を引き継ぐ（core の要件 22.4）。そのため、Proposal 作成者の確認が要る案（AI の提案・閲覧範囲が狭いページを読んだ案）は、core に渡す前に本 spec の中で止める必要がある。
  - チャットの入力欄は、@メンションを「パスの文字列」として本文に入れるだけで、サーバーにはメンションかどうかの区別が届かない。ただし、メンションを確定すると前は空白か行頭、後ろには空白が 1 つ入る。前後を空白か句読点で区切られたパスだけを「ユーザーが指定したページ」とすれば、メンションは必ず当てはまり、文中にたまたま含まれる部分の文字列は当てはまらない。
  - 読み取りの道具の `getPageContentTool` は、返す本文の CR と LF の組を LF に直している。AI はその本文から置き換える元の文字列を写すので、元の本文をそのまま使うと CR と LF の組を含むページでは一致しない。

umbrella の判断（決定 1〜6）とコード上の事実は [../change-proposal/research.md](../change-proposal/research.md)、core の判断は [../change-proposal-core/research.md](../change-proposal-core/research.md) にある。本書はそれを前提とし、本 spec のために追加で確かめた事実と判断だけを書く。コード上の事実は 2026-10-21 時点の master を読んで確かめた。動かして確かめていないものは「未確認」と書く。

## Research Log

### GROWI AI Agent の今の作り（`apps/app/src/features/mastra/`）
- **Findings**:
  - `growiAgent`（`server/services/mastra-modules/agents/growi-agent.ts`）の `instructions` は固定の文字列、`tools` は `fullTextSearchTool` と `getPageContentTool` の 2 つ。`model` だけが request context（実行ごとの値の入れ物）から決まる。
  - `@mastra/core` 1.41.0 の `Agent` は、`instructions` と `tools` も、request context を受け取る関数で渡せる（`dist/agent/types.d.ts` の `DynamicArgument`）。実行ごとに、書き込みの道具を渡すかどうかを変えられる。
  - チャットの API（`server/routes/post-message.ts`）の middleware は `accessTokenParser([SCOPE.WRITE.FEATURES.AI])` → `loginRequiredStrictly` → 入力の検査。`growiAgent.stream(messages, { requestContext, maxSteps: 10, memory })` を呼ぶ。request context には `user`・`searchService`・`modelKey` を入れている（`types/request-context.ts`）。
  - memory は `lastMessages: 30`。前の実行で読んだページの本文は、次の実行でも AI の文脈に残る。
  - 画面（`client/components/ChatSidebar/ChatSidebar.tsx`）は `useChat` を使い、メッセージの部品のうち `text` と `reasoning` を表示し、道具の結果は `page-sources.ts` が読んで「参照したページ」として出す。道具の結果は `tool-<登録名>` の部品として型が付く（`interfaces/chat-tools.ts` の `GrowiChatTools`）。過去の会話を開き直したときも、道具の結果の部品は同じ形で戻る。
  - 画面は、会話の全部のメッセージ（ユーザー・AI・道具の結果）を毎回サーバーへ送る（`DefaultChatTransport` の既定）。
- **Implications**: 書き込みの道具と指示文は、request context の値で切り替える。ユーザーが指定したページは、送られてきたメッセージのうちユーザーが書いたものの文字だけから決める。AI が読んだページは、実行ごとではなく会話ごとに記録する。

### 読み取りの道具の出力
- **Findings**:
  - `fullTextSearchTool` は、閲覧できるページの `pageId`・`pagePath`・`snippet`（本文の抜粋）を返す。
  - `getPageContentTool` は `findByIdAndViewer` / `findByPathAndViewer` でページを取り、`pageId`・`path`・本文の一部または見出しの一覧を返す。本文は `scanBody` が CR と LF の組を LF に直してから返す。ID で読むときは、リンクを知る人だけが見られるページも読める。
  - どちらも、失敗を例外ではなく `result` の値で返す。
- **Implications**: 道具の中身と出力の形は変えずに、登録するときに「結果からページ ID を取り出して記録する」処理を足す。検索の結果の抜粋も本文の一部なので、AI が読んだページとして記録する。リンクを知る人だけが見られるページを読んだ場合は、閲覧範囲が狭いページとして扱う。

### チャットの入力欄の @メンション（`ai-chat-page-mention`）
- **Findings**:
  - `getMentionFlattenedText` は `state.doc.toString()` で、メンションはパスの文字列のまま本文に入る。サーバーには区別が届かない。
  - `@` は行頭か空白の直後でだけ始まり、確定すると `@` と検索の文字列がパスに置き換わり、後ろに空白が 1 つ入る（`ai-chat-page-mention` の要件 1.1・3.1）。
- **Implications**: 「ユーザーが指定したページ」は、ユーザーのメッセージの中に、前が行頭・空白・開きの句読点、後ろが末尾・空白・閉じの句読点で区切られて現れるパスとする。メンションは必ず当てはまる。日本語で「/議事録/2026を直して」のように助詞を続けて打ったパスは当てはまらないが、その Change オペレーションは「AI の提案」として保留され、Proposal 作成者が 1 回選べば進められる。入力欄の部品は変えない。

### 外部の `@growi/mcp-server` の `editPage`
- **Findings**（`@growi/mcp-server` 1.8.0 の配布物を読んだ）:
  - `applyStringEdits(body, edits)` は、`{ oldString, newString, replaceAll? }` の並びを前から順に適用する。`oldString` が空・見つからない・複数見つかって `replaceAll` が無い、のどれかで例外を投げる。複数見つかったときは、最初の数か所の行・列・前後の文字を返す。
  - 改行の書き方は直さず、文字列をそのまま比べる。
  - 置き換えの元になる本文は、保存の直前に最新のものを取り直している。
  - `@growi/mcp-server` は `@growi/core` を開発用の依存として持ち、配布物に取り込んでいる。
- **Implications**: 置き換えを適用する純関数は、同じ規則（前から順に、空は不可、複数で `replaceAll` が無ければ不可）で `@growi/core` に置き、例外ではなく結果の型で返す。改行の書き方をそろえる処理は、本 spec の側で純関数の前に行う（`@growi/core` の関数は mcp-server と同じく文字列をそのまま比べる）。将来の `change-proposal-mcp` と外部の mcp-server も同じ関数を使える。

### suggest-path
- **Findings**:
  - `POST /_api/v3/ai-tools/suggest-path`（`features/ai-tools/suggest-path/server/routes/apiv3/index.ts`）は、本文を受け取り、置き場所の候補（`type`・`path`・`label`・`description`・`grant`）を返す。`path` は親のディレクトリの形（末尾が `/`）。`aiReadyGuard` を通る。
  - 中で `suggestPathAgent` という別の AI を動かすので、時間とトークンがかかる。
- **Implications**: 書き込みの道具の中から suggest-path を呼ばない（段数とトークンを使い、AI が選んだ場所は結局「AI の提案」になるため）。保留中の案に、ユーザーが指定していない場所に作る新規作成があるときだけ、チャット画面が suggest-path の API を呼んで候補を示し、Proposal 作成者が選ぶ。

### 閲覧範囲の比べ方
- **Findings**:
  - `server/service/page-grant.ts` の `validateGrant` は、子のページの閲覧範囲が親の閲覧範囲に収まるかを確かめる。グループの階層は、親のグループの ID に、その子孫のグループの ID を足した一覧（`findGroupsWithDescendantsById`）と比べている。
  - ただし `validateGrant` は private で、子のページがリンクを知る人だけのページなら常に許す（ページの木の階層とは別の扱いのため）。本 spec の「書き込み先の読者が、読んだページの読者に収まるか」とは意味が違う。
- **Implications**: 比べる判断は本 spec の純関数として作る。子孫のグループの足し方だけは、`page-grant.ts` と同じく `UserGroup` / `ExternalUserGroup` の `findGroupsWithDescendantsById` を使う。収まることを確かめられないときは「狭い」とする。

### アクセストークンの scope の確かめ方
- **Findings**: `AccessToken.findUserIdByToken(token, scopes)` は `scopes: { $all: … }` で、渡したすべての scope を要求する。`AccessToken.validateTokenScopes(token, requiredScopes)` もあるが、async の `findUserIdByToken` を await せずに `!= null` と比べるので、常に真を返す。`accessTokenParser` は読み取り専用ユーザーのトークンを受け付けず、どちらのトークンで通したかを req に残さない。
- **Implications**: チャットの API の middleware の scope は変えない（読み取りだけのチャットを壊さないため）。アクセストークンで呼ばれたときは、handler の中で `await AccessToken.findUserIdByToken(token, [SCOPE.WRITE.FEATURES.PAGE]) != null` によりページの書き込みの scope を確かめ、無ければ書き込みの道具を渡さない。`validateTokenScopes` は使わない。昔の API トークン（`User.findUserByApiToken` で見つかるもの）は他の route と同じく制限せず、どちらとも見分けられないトークンは scope のあるトークンとして扱い、許さない側に倒す。

### Mastra の `requireApproval`
- **Findings**: `@mastra/core` 1.41.0 の道具は `requireApproval`（真偽値か、入力から決める関数）を持てる（`dist/tools/types.d.ts:488`）。承認を待つ間、実行は止まり、画面から承認か拒否を送って実行を再開する仕組みが要る。今のチャット画面と `post-message.ts` には、止まった実行を再開する経路が無い。
- **Implications**: 使わない（Design Decisions を参照）。

### core の契約で本 spec が使うもの
- `createProposal` と `getForViewer` は、core の server の barrel が export する `createChangeProposalService(crowi)` が返すサービスの関数である（barrel に関数そのものは無い）。core の router は、最初の要求のときに `service ??= createChangeProposalService(crowi)` で実体を作り、すべての route で使う。管理者向けの router と保守用の cron も、それぞれ自分の実体を作る。サービスは実体ごとの状態を持たず、適用の lease は DB にあるので、実体が複数あってもよい。本 spec も同じ形で実体を作り、道具の処理と保留中の案の処理に引数で渡す。
- `createProposal(input: CreateProposalRequest)` の入力は `requester`・`entry`・`operations` と、省略できる `modelLabel`（`MODEL_LABEL_MAX_CODE_POINTS`、100 code point まで）・`purpose`・`reviewers`・`request`（`ip` と `endpoint`）・`trigger`（`ApplyTrigger`）・`basedOn`・`perPageNotifications`。作成の直後に自動適用の方針で適用し、`{ proposalId, apply }` を返す（`apply` は自動適用するものが無ければ `null`）。`trigger` に `{ kind: 'request', activityId }` を渡すと、作成をその activity に `CHANGE_PROPOSAL_CREATE` として記録する。渡さなければ `background` として記録する。作成の直後の自動適用は、どちらの場合も core が `background` の別の activity として記録する。失敗は `ServiceError`（`not-found`・`not-open`・`input-rejected`・`feature-disabled`・`daily-limit-reached`・`target-unavailable`・`base-revision-mismatch`・`user-not-allowed`・`reviewers-disabled`・`reviewer-not-found`・`based-on-unavailable`・`based-on-operation-not-eligible`）で返す。`not-found` と `not-open` は承認などの誤りで、作成では返らない。`reviewers-disabled` と `reviewer-not-found` は `reviewers` を渡したときだけ返り、本 spec は渡さないので返らない。`target-unavailable` と `base-revision-mismatch` の `index` は、core に渡した並びの番号である。
- 承認・スキップ・破棄・取り消し・取得は REST（`/_api/v3/change-proposals/...`）。Change オペレーションの指定は、どの API でも `key`（作成のときに振る乱数の ID）。承認の結果 `ApplyResult` と取り消しの結果 `RevertResult`（`revertProposalId?` と、`key` ごとの `outcome`: `reverted`・`revert-refused` と理由・`skipped` と理由 `page-being-edited`）も、Change オペレーションを `key` で指す。Proposal 作成者への `OperationView` には `index`・`baseRevisionId`・`proposedBody`・`revertability` が入る。
- 機能の server の barrel が export するのは、サービスを作る `createChangeProposalService` と型（`ChangeProposalService`・`CreateProposalRequest`・`CreateProposalResult`・`ServiceError` など）、設定を読む関数 `readChangeProposalSettings`、`MODEL_LABEL_MAX_CODE_POINTS`、router を作る関数。`interfaces` は `MAX_TOTAL_BODY_BYTES` を export する。
- Change オペレーションの種類・状態・理由・戻せない理由の言葉の表（翻訳のキーは `translation` の `change_proposal.*`）と、`RevisionDiff` から切り出した diff2html の設定と見た目は、core の `features/change-proposal/client/shared/` にある。viewer と本 spec の画面は、どちらもこれを使う。
- 適用で作ったリビジョンには、core が `proposalId` と `proposalOperationKey` を付ける（`Page` には項目を足さない）。本 spec はこの印を読まない。
- viewer は、詳細ページに Proposal 作成者向けの場所を用意する。Proposal 作成元ごとに部品を読み込む関数を並べた表（`requester-only-sections.ts`、部品の props は `{ proposalId: string }`）で、表に行があり、見る人が Proposal 作成者のときだけ出す。表は、`'ai-chat'` の行が無い状態で作られる（viewer の tasks.md 5.6）。

## Architecture Pattern Evaluation

| 案 | 内容 | 良い点 | 問題 |
|---|---|---|---|
| A. 道具が常に core に作らせる | 確認が要る案も core に作らせ、自動適用を止める指定を core に足してもらう | 保存先が 1 つ | core の作成の契約を変える必要がある。core は完了済み |
| **B. 確認が要る案は本 spec が保留にする（採用）** | AI の提案や閲覧範囲の問題がある案は、本 spec の collection に保留中の案として置き、Proposal 作成者がチャット画面で確かめてから core に作らせる | core を変えない。確認は、モデルには押せない画面のボタンで行う | 保留中の案の保存と期限を本 spec が持つ |
| C. 確認が要る案は断るだけ | AI の提案や閲覧範囲の問題があれば作らず、ユーザーに頼み直してもらう | 保存するものが無い | 閲覧範囲の確認は、文字で「大丈夫」と書いても AI が書いたものと区別できず、進める手段が無い |

## Design Decisions

### Decision: 確認が要る案は、core に渡す前に保留にする
- **Context**: 要件 4.6・5.7・7.4–7.8。core の作成は、作成の直後に自動適用の方針で適用する。core が作成の直後に自動適用しない Proposal（`rework` (見直し) Proposal と、Proposal 作成者以外の Proposal 承認者を指定した Proposal。core の要件 13.4・15.11）もあるが、core は `pending` (適用待ち) の Change オペレーションの変更後の本文を Proposal 承認者にも返す（core の要件 19.2）。`follow-up` (後続) Proposal と `rework` (見直し) Proposal はオリジナルの Proposal の Proposal 承認者を引き継ぐ（core の要件 22.4）ので、この場合も core に渡す前に止める必要がある。
- **Alternatives Considered**: 上の表の A・B・C。
- **Selected Approach**: B。書き込みの道具は、確認が要らない案だけを core に作らせる。確認が要る案は、変更後の本文まで組み立てた形で保留中の案として保存し、チャット画面から Proposal 作成者が「進める」を押したときに、本 spec の REST の API が core に作らせる。
- **Rationale**: 確認は、AI が書く文字ではなく、Proposal 作成者だけが押せる画面のボタンから来る必要がある。保留中の案はサーバーが持つので、ボタンから届く値は「どの Change オペレーションを含めるか」と「置き場所」だけで、本文や対象を画面から書き換えられない。
- **Trade-offs**: 保留中の案の保存と期限を本 spec が持つ。期限は TTL 索引で消す（Change Proposal にならなかった一時的なデータで、記録として残す必要が無い）。

### Decision: ユーザーが指定したページは、ユーザーのメッセージの文字から厳しく決める
- **Context**: 要件 4.1–4.5。サーバーにはメンションの区別が届かない。
- **Selected Approach**: 候補のページのパス（とページの ID のリンク）が、ユーザーが書いたメッセージの中に、前後を空白か句読点で区切られて現れるかを確かめる。新規作成と移動先は、そのパスか、指定されたページの下にあるかを確かめる。`/` は親として数えない。
- **Rationale**: メンションは前後の区切りを必ず満たす。打ったパスに助詞が続くような、区切りの無い書き方は当てはまらないが、そのときは「AI の提案」として保留され、Proposal 作成者が選べば進められる。間違ってゆるく当てはめる（`/a` を `/ab` の一部として数える）よりも、Proposal 作成者に 1 回選んでもらうほうが安全である。
- **Trade-offs**: 入力欄からメンションの一覧を別に送る案は、`ai-chat-page-mention` の部品の出力を変える必要があり、打ったパスには使えないので採らない。

### Decision: 最上位のページは、はっきりした言葉かページの ID のリンクでだけ指定とする
- **Context**: 要件 4.9・6.6。`/` は短く、文の中で区切り記号や別の意味で現れやすいので、前後を区切られた `/` だけで最上位のページの編集が「指定」になり、確認なしで Change Proposal が作られうる。
- **Selected Approach**: `/` という文字だけでは指定にしない。言語ごとの「トップページ」「ルートページ」にあたる言葉の表（`TOP_PAGE_PHRASES`）の言葉が前後を区切られて現れるとき、または最上位のページの ID のリンクがあるときだけ指定とする。書き込みの指示でも、最上位のページの判断をその言葉に限り、対象やパスに確信が持てないときは書き込みの道具を呼ぶ前にユーザーに尋ねさせる。
- **Rationale**: 対象があいまいなまま案が作られることは受け入れられない。あいまいなときは保留にして Proposal 作成者に確かめてもらう。言葉が当てはまらずに保留になるのは 1 回の確認で済むが、ゆるく当てはめて作られた案は確認を経ない。そのため、言葉の表と区切りは、当てはまり損ねる側に倒す（ホームページにも使う言葉や `root` だけの言葉を入れず、漢字とハングルの言葉はパスと同じ区切りだけを認める）。
- **Trade-offs**: 「루트 페이지를 수정해」のように助詞が直接続く韓国語・中国語の文や、表に無い言い方では、最上位のページの編集が保留になる。最上位のページへのメンション（`/`）も保留になる。逆に、ある階層の入り口のページの意味でその言葉を使った文（「the top page of /team」「/team トップページ」）は当てはまってしまう。この限界は、対象に確信が持てないときは書き込みの道具を呼ぶ前に尋ねるという指示（要件 6.6）で補う。

### Decision: AI が読んだページは会話ごとに記録し、記録が欠けていれば確認を求める
- **Context**: 要件 5.1・5.6。brief は「その実行で読んだページ」としている。
- **Selected Approach**: 会話（スレッド）ごとに、AI が読んだページの ID と読んだ時点のパスを記録する。記録を始める前からある会話、記録の書き込みに失敗した実行、記録の件数が上限を超えた会話は「確かめられない」として、確認を求める。
- **Rationale**: memory が前の 30 件のメッセージを AI に渡すので、前の実行で読んだ本文も AI の文脈に残っている。実行ごとの記録では、前の実行で読んだ非公開のページを見落とす。brief の「その実行で」は、この理由で会話全体に広げて解釈する。
- **Trade-offs**: 長い会話で一度でも非公開のページを読むと、以後の書き込みで毎回確認が出る。新しい会話を始めれば記録は空から始まる。
- **記録する期間**: 書き込み機能が有効なときだけ記録する。機能の初期値は有効なので、管理者が無効にしない限り、AI チャットを使う wiki では、AI がページを読むたびに会話の記録へ書き込みが入る。Change Proposal を使わない wiki は、機能を無効にすればこの書き込みを避けられる（空のコレクションと索引は、機能の有効・無効にかかわらず、migration が作る）。機能を有効にする前からある会話は「記録を始める前のやり取りがある」として、無効の間に読み取りがあった会話は「欠けている」として、どちらも確認を求める。

### Decision: 閲覧範囲が狭いページを読んだ案は、Proposal 作成者が確かめれば進められる
- **Context**: brief は「Proposal 作成者が確かめれば進められるかは設計で決める」とした。
- **Selected Approach**: 進められる。保留中の案に、内容が含まれうるページの名前を並べ、Proposal 作成者が「確かめた」ことを明示して進めたときだけ作る。進めるときにもう一度確かめ、新しく見つかったページがあれば作らずに一覧を出し直す。
- **Rationale**: 止めるだけにすると、Proposal 作成者は同じ内容を手で書き写すことになり、確認の機会が無くなる。読んだページを閲覧できるのは Proposal 作成者なので、Proposal 作成者に一覧を見せても新しく漏れるものは無い。
- **確かめた一覧の持ち方**: 進める求めは、Proposal 作成者が画面で確かめた閲覧範囲が狭いページの ID の一覧を持つ。確かめ直しで見つかったページがすべてその一覧に入っているときだけ作る。「確かめた」を真偽値だけで持つと、2 度押しなどで、新しく見つかった一覧を Proposal 作成者が見ないまま作られうるためである。
- **Trade-offs**: Proposal 作成者が一覧を読まずに進めることは防げない。

### Decision: 同じページへの編集は 1 つの Change オペレーションにまとめる
- **Context**: 要件 2.6。core は編集の Change オペレーションごとに「最新のリビジョンが元のリビジョンのままなら書く」で適用する。
- **Rationale**: 同じページへの編集の Change オペレーションを 2 つにすると、両方が同じ元のリビジョンを持つため、1 つ目を適用した時点で 2 つ目が `stale` (見送り) になる。そこで、同じページへの置き換えの指示は書かれた順につなげて 1 つの Change オペレーションにする。新規作成するページへの編集は、まだページが無く ID が無いので断り、新規作成の本文にまとめさせる。

### Decision: 改行の書き方は LF にそろえてから適用する
- **Context**: 要件 2.7。`getPageContentTool` は LF に直した本文を AI に見せる。
- **Selected Approach**: 元の本文と置き換えの指示の両方の CR と LF の組を LF に直してから適用する。組み立てた本文は LF のまま core に渡す。
- **Trade-offs**: CR と LF の組で保存されていたページは、編集の適用で LF に変わる。GROWI のエディタは LF で保存するので、表示には影響しない。差分の表示も、LF に直した元の本文と比べる。

### Decision: 内容が大きく消える編集は、割合と最低の長さで断る
- **Context**: 要件 2.8・2.9。
- **Selected Approach**: 元の本文が `SHRINK_CHECK_MIN_BASE_CHARS`（400 文字）以上で、組み立てた本文が元の `SHRINK_REJECT_RATIO`（0.5、半分）未満になるときは断る。空になるときは、元の長さにかかわらず断る。値は定数で持つ（管理者の設定にはしない）。
- **Rationale**: 置き換えの指示では、出力の途中で切れることは起きないが、「この節を消す」が続くと大きく消える。小さいページは数行の変更で割合が大きく動くので、最低の長さを置く。断られたときは、AI がエディタで Proposal 作成者が行うよう伝える。
- **Follow-up**: 値が実際の使い方に合うかは、使われ方を見て見直す（Open Questions）。

### Decision: 1 回の実行の段数は、書き込みの道具を渡すときだけ 20 にする
- **Context**: 要件 11.2・11.3。今の上限は 10。
- **Rationale**: 書き込みの道具は Change オペレーションの並びを 1 回で受け付けるので、案を作るのは 1 段で済む。ただし、3 ページを読むと、見出しの一覧と節の読み取りで最大 6 段、検索で 1 段、置き換えの指示の作り直しで 1 段、最後の応答で 1 段となり、10 段ちょうどになる。並べて呼ぶかどうかはモデルによるので、余裕を持って 20 にする。書き込みの道具を渡さない実行は 10 のままにし、読み取りだけのチャットの費用を変えない。
- **Follow-up**: 決まった順に道具を呼ぶ試験用のモデルで、3 ページの編集と作り直し 1 回が上限の中で終わることを試験で確かめる。実際のモデルでの段数は、開発用のサーバーで確かめて記録する。

### Decision: `requireApproval` は使わない
- **Context**: brief は「Mastra の `requireApproval` を今のチャット画面で使えるか」を最初に確かめるとした。
- **Selected Approach**: 使わない。
- **Rationale**: 承認の単位は Change Proposal と保留中の案で、どちらも会話を開き直した後や、別の日にも承認できる必要がある。`requireApproval` は 1 回の実行を止めて待つ仕組みで、止まった実行を再開する経路を `post-message.ts` と画面に作る必要がある。管理者の自動適用の方針とも別に動くので、承認の仕組みが 2 つになる。`requireApproval` が今の画面で動くかどうかは、この判断を変えないので、確かめる作業は行わない。

### Decision: 道具の出力の Change オペレーションは、作成のあとに core の取得のサービスから作る
- **Context**: 要件 7.2。core の `ApplyResult` は Change オペレーションを `key` で指す。`key` は core が作成のときに振るので、書き込みの道具は、どの `key` が自分の送ったどの Change オペレーションに当たるかを知らない。
- **Selected Approach**: 作れたら、Proposal 作成者として `getForViewer` で Change Proposal を読み、`index`（Proposal 作成者にだけ返る、core に渡した並びの番号）で渡した Change オペレーションと結び付けて、`key`・種類・パス・状態を道具の出力に入れる。`apply` が `null` や `in-progress` でも、取得の結果の状態をそのまま使う。
- **Rationale**: core の作成の結果の形を変えずに済み、出力の状態は core が保存した状態と同じになる。
- **Trade-offs**: 作成のたびに 1 回の読み込みが増える。

### Decision: core の誤りは、1 つの対応表で道具の結果と HTTP の応答に置き換える
- **Context**: 要件 7.3・9.8。core の `ServiceError` の値は、書き込みの道具と、保留中の案を進める API の両方で返りうる。
- **Selected Approach**: design の「core の誤りの対応表」に、すべての値の置き換え先を書く。作成では返らない `not-found` と `not-open` も、予期しない誤りとして表に入れる。誤りの `index` は、道具では AI が送った並びの番号に、進める API では Change オペレーションの `key` に直す。
- **Rationale**: 値を 1 つでも扱い忘れると、AI に理由が伝わらないか、画面が知らない応答を受け取る。core に渡す並びは、同じページの編集をまとめたあとの並びや、Proposal 作成者が選んだ Change オペレーションだけの並びなので、core の番号をそのまま返すと別の Change オペレーションを指してしまう。

### Decision: 保留中の案を進める route は、自分の activity を core に渡す
- **Context**: `activity-recording.md`。書く route は `addActivity` で activity を作る。
- **Selected Approach**: 進める route は、`addActivity` が作った activity を `trigger: { kind: 'request', activityId }` として `createProposal` に渡し、自分では activity を記録しない。書き込みの道具からの作成は、チャットの API が `addActivity` を通らないので `trigger` を渡さず、core が `background` として記録する。
- **Rationale**: route の activity を使わずに core が別の activity を作ると、作成の記録がこの要求の activity に結び付かない。応答が途中で切れたときなどには、route の activity が `ACTION_UNSETTLED` として別に残る。route の activity を core に渡せば、作成の記録はその 1 つになり、操作者と要求の情報（IP・endpoint）も route のものになる。

### Decision: 置き換えを適用する純関数は `@growi/core` に置く
- **Context**: brief の制約「`applyStringEdits` との共通化を検討する（置き場所は `@growi/core` など）」。
- **Selected Approach**: `packages/core/src/utils/string-edits.ts` に、mcp-server と同じ規則の純関数を、結果の型で返す形で置く。
- **Rationale**: 依存の無い純関数で、`@growi/core` の役割（複数の package にまたがる純関数）に合う。将来の `change-proposal-mcp` と、`@growi/core` を取り込んでいる外部の mcp-server が同じ関数を使える。
- **Trade-offs**: `@growi/core` は公開している package なので changeset が要る。外部の mcp-server を書き換えるのは本 spec の範囲外。

### Decision: 機能の置き場所
- **Selected Approach**:
  - AI の SDK を使う部分（書き込みの道具、読んだページを記録する処理、指示文、`post-message.ts` の変更）は `features/mastra/` に置く。
  - AI の SDK を使わない部分（本文の組み立て・書き込み先の判断・閲覧範囲の判断の純関数、保留中の案と AI の記録と読んだページの記録の model、REST の API、チャット画面の部品）は新しい `features/change-proposal-ai/` に置く。
- **Rationale**: REST の API は起動時に登録されるので、AI の SDK を読み込んではいけない（`server-boot-imports.md`）。AI の記録の API は、AI の機能を無効にした後も Proposal 作成者が取得できる必要がある（要件 10.6）ので、`aiReadyGuard` の下に置かない。依存の向きは `features/mastra` → `features/change-proposal-ai` → `features/change-proposal`（core）である。逆向きは、viewer の Proposal 作成者向けの部品の表が、`'ai-chat'` の行から本 spec の `client/record` を `import()` で遅れて読み込む 1 か所だけにする。viewer の詳細ページは Proposal 作成元で分岐せず表を引くだけなので、AI チャットに固有の画面は本 spec が持ち、viewer は場所だけを持つ。

### Decision: 2 つの新しいコレクションは Prisma で読み書きし、索引は migration で作る
- **Context**: `changeproposalairecords` と `aichatreadledgers` は新しいコレクションで、GROWI は Mongoose のモデルを Prisma の拡張へ順に移している（`.claude/rules/model.md`）。どちらも、Prisma の schema では表せない索引（TTL 索引、`proposalId` を持つ文書だけを対象にする一意の索引）を持つ。保留中の案の状態の変化（`held` → `proposing` など）は、今の状態を条件にした更新に頼る。
- **確かめた事実**: Prisma 6.19.2 のクエリエンジンが条件付きの `updateMany` をどう実行するかは、core の research.md の「新しいコレクションは Prisma で読み書きし、索引は migration で作る」に書いた（条件に合う `_id` を読んでから `_id` で書く処理を MongoDB の transaction の中で行い、間に別の書き込みが入ると最初からやり直すので、同じ条件で同時に書いても件数 1 になるのは 1 つだけ。埋め込みの配列の要素ごとの条件付きの書き換えも 1 つの更新になる。任意の項目は `unset: true` で消し、`isSet` で有無を確かめる）。本 spec も同じ事実に頼る。加えて次を確かめた。
  1. Prisma の schema では、配列の長さを条件にできない（composite type の list の条件は `some` / `every` / `none` / `isEmpty` / `equals` だけ）。
  2. Prisma の `upsert` は、MongoDB の 1 つの upsert のコマンドにならない（読んでから作るか書き換える）。同じ `threadId` の記録を 2 つの処理が同時に作ると、一意の索引で片方が `P2002`（一意の制約の違反）になる。
  3. Prisma の schema に `@unique` を書くと、将来 `prisma db push` が索引を作るときに、項目の無い文書も対象にする普通の一意の索引になる。`proposalId` を持たない記録（`held` と `cancelled`）が多数あるので、その索引は作れない。
- **Selected Approach**:
  - `schema.prisma` に `changeproposalairecords` と `aichatreadledgers` の model を足し、読み書きはすべて各 model のファイルの Prisma の拡張の関数を通す。拡張は `utils/prisma.ts` の `createPrisma()` に登録する。
  - 索引は、migrate-mongo の migration が `createIndex` で作る（core と同じ形）。この 2 つのコレクションを名前で `populate` する処理は無いので、Mongoose の schema とモデルは作らない。Mongoose の schema だけが索引を宣言すると、その schema を取り除いたときに索引が作られなくなるので、`.claude/rules/model.md` に従って migration で作る。`proposalId` の一意の索引は、疎な索引（項目がある文書だけを対象にする索引）ではなく、`partialFilterExpression: { proposalId: { $type: 'objectId' } }` の索引にする。疎な索引は値が null の文書を対象に含めるので、null が書かれた記録が 2 つあると重複とみなされるためである。`schema.prisma` には `@unique` ではなく `@@index` を、注記つきで書く（事実 3）。
  - 状態の変化はすべて、今の状態を where に入れた `updateMany` と件数の確認で行う。前の設計が `findOneAndUpdate` に頼っていた `held` → `proposing` も同じ形になる。
  - 読んだページの記録の追加は、読んだ文書の `v`（`__v`）を条件にした `updateMany` で行う（読んだときから誰も書いていなければ書く）。重ねない判断と上限の判断は、読んだ文書をもとにアプリの中で行う。条件に合わなければ読み直して決まった回数までやり直し、それでも書けなければ失敗を返す。失敗したときは、その会話の記録そのものを「欠けている」にする（条件の無い更新なので競合に負けない）。こうしないと、同じ会話の次の実行が記録をそろったものとして扱い、閲覧範囲の確認をすり抜ける。
  - 記録の開始は `create` で行い、`P2002` が返ったら、すでに始まっているとみなす（事実 2）。
- **Rationale**: 生の MongoDB のコマンド（`$runCommandRaw`）を使わずに、前の設計の「同じページを二度入れない」「上限を超えない」「同時に 2 回進めても 1 つだけ作る」を保てる。読んだページの記録の追加は、配列の長さを条件にできない（事実 1）ので、配列の中身ではなく文書の `v` を条件にする。`utils/prisma.ts` はすべての Prisma の更新で `v` を 1 増やすので、`v` は「最後に読んでから誰かが書いたか」の印として使える。
- **Trade-offs**:
  - 1 回の実行の中で読み取りの道具が同時に動くと、記録の追加が同時に起きる。同じ会話への追加はプロセスの中で 1 つずつ順に行うので、ふつうの並列の読み取りではやり直しは起きない（1 つの会話は 1 つのプロセスで動く前提。プロセスをまたぐ場合は `v` を条件にしたやり直しが残る）。
  - 条件付きの更新が 1 回の処理として扱えることは、Prisma のクエリエンジンの作りに頼る。保留中の案を同時に 2 回進める結合テストと、読んだページの記録を同時に足す結合テストで確かめる。成り立たないと分かった関数だけを `$runCommandRaw` に置き換える。
  - TTL 索引と一意の索引は、migration が作る。migration はアプリが要求を受け付ける前に実行されるので、書き込みが始まる前にそろっている。結合テストは、migration を実行したあとで索引を確かめる。

### Decision: 後続・見直しのオリジナルは、チャットの API の入力で受け取る
- **Context**: 要件 13・14。umbrella の決定 7。`follow-up` (後続) Proposal・`rework` (見直し) Proposal は、オリジナルの Proposal とオリジナルの Change オペレーション（`basedOn`）を core に渡して作る。AI の実行の中で作るので、オリジナルをどこから受け取るかを決める必要がある。
- **Alternatives Considered**:
  1. 書き込みの道具の入力に、オリジナルの Proposal の ID とオリジナルの Change オペレーションを足し、AI に書かせる。ページの本文に書かれた指示で、AI が Proposal 作成者の別の Change Proposal をオリジナルとして指すおそれがある。
  2. 依頼のメッセージの文に、オリジナルを表す印を埋め込み、サーバーが読み取る。Proposal 作成者が会話で見る文に、意味の分からない印が出る。
  3. ボタンが、メッセージとは別に、チャットの API の入力に `proposalBase` を付けて送り、サーバーがその実行の値（`changeProposal.basedOn`）として書き込みの道具の処理に渡す（採用）。
- **Selected Approach**: 3。`post-message-validator.ts` で形だけを確かめ、オリジナルの Proposal が Proposal 作成者のものか、オリジナルの Change オペレーションの状態が関係に合うかは core が作成のときに確かめる。その実行で作るすべての案（最大 3 つ）に同じオリジナルを付ける。
- **Rationale**: オリジナルを決めるのは Proposal 作成者のボタンだけになり、AI の入力と出力は関わらない。チャットの transport は、呼び出しごとの `body` を残して送る（`chat-sidebar-helpers.ts` の `prepareSendMessagesRequest` が `...body` を含める。コードを読んで確かめた）。
- **Trade-offs**: チャットの「もう一度」（`regenerate()`）は呼び出しごとの `body` を送らないので、作り直した案にはオリジナルが付かない。1 回の依頼の実行で AI が案を 2 つ以上に分けると、どれにも同じオリジナルが付く。

### Decision: 「AI で作り直す」は、`stale` (見送り) の Change オペレーション 1 つをオリジナルにした後続の依頼にする
- **Context**: 要件 9.7 と 13。どちらも「適用されなかった Change オペレーションを、今のページに合わせて AI に作り直してもらう」ボタンで、違いは対象が 1 つか全部かだけである。
- **Selected Approach**: 「AI で作り直す」も後続の依頼の文とオリジナルを作る同じ処理（`buildBasedOnRequest`）を使い、押した `stale` (見送り) の Change オペレーション 1 つだけをオリジナルの Change オペレーションにする。
- **Rationale**: ほとんど同じ 2 つのボタンが、片方だけつながりを残すと、どちらで作ったかによって後からたどれるかが変わってしまう。

### Decision: viewer の詳細ページからは、元の会話を開いて依頼を送る
- **Context**: 要件 15。詳細ページはチャット画面の外にあり、今の `openChat(threadId)` は会話を開くだけで、メッセージを送れない。
- **Selected Approach**: `features/mastra/client/status/chat-sidebar.tsx` に、チャット画面を開いて依頼を 1 回送る `openChatAndSend` と、送るのを待っている依頼の atom を足す。`ChatSidebar.tsx` が、開いた会話の保存されたメッセージを読み終えてから 1 回だけ送る。会話は AI の記録の会話を使い、削除されているときと AI の記録が無いときは新しい会話にする。
- **Rationale**: 元の会話には、AI が前に出した置き換えの指示と、Proposal 作成者とのやり取りが残っているので、作り直しの手がかりになる。新しい会話でも、依頼の文に対象のページのパスとオリジナルの Proposal の短い ID を入れ、AI は今の本文を読み直すので、作り直せる。
- **Trade-offs**: viewer は Proposal 作成元ごとの操作の部品の表（`requester-action-slots.ts`）を持ち、本 spec が `'ai-chat'` の行に部品を登録する。viewer は Proposal 作成元で分岐しない。

## Post-Implementation Discoveries

実装して初めて分かった事実のうち、コードを読んでもすぐには分からず、この spec の判断に効いたものだけを書く。

- **Mastra は、1 段の中の道具の呼び出しを並べて動かす。** AI が 1 段で書き込みの道具を 2 回呼ぶと、2 つの呼び出しが同時に走る。そのため「1 回の実行の案の数を数えてから保存する」間に別の呼び出しが入り、上限（`MAX_PROPOSALS_PER_RUN`）を守れない。読み取りの道具も同じく並べて動くので、同じ会話の記録の追加が競い、やり直しの回数を使い切りうる。`proposeChanges` は同じ `runId` の呼び出しを、読んだページの記録の追加は同じ会話の追加を、プロセスの中で 1 つずつ順に動かす。
- **swr（2.x。`apps/app/package.json` は ^2.3.2）は、キャッシュに `isValidating: false` を残す。** viewer の詳細ページから開いた会話で、「保存されたメッセージを読み終えた」を `isValidating` で判断すると、読み込む前に依頼を送ってしまう。チャット画面は、残された依頼が開いた会話に当たるときに `mutate()` で 1 回取り直し、それが終わってから 1 回だけ送る。
- **express-validator v6 の `isMongoId` と `isIn` は、配列の値では最初の要素しか確かめない。** そのため、チャットの API の `proposalBase.proposalId` と `relation` は `.isString().bail()` で配列を先に断り、保留中の案を進める API の入力も、どの葉もまず文字列であることを確かめる。この spec に限らない落とし穴なので、apps/app のルール（`apps/app/.claude/rules/`）に移す候補である。

## Synthesis

- **一般化**: 「Proposal 作成者の確認が要る理由」（AI の提案・閲覧範囲が狭いページ・記録が欠けている）を 1 つの判断（`decideProposalRoute`）にまとめ、理由の種類を値で持つ。新しい理由を足しても、保留中の案の流れと画面は変わらない。
- **既存を使う**: 置き換えの規則は mcp-server の規則をそのまま使う。差分の表示は既存の `diff` と `diff2html` を使い、diff2html の設定と見た目、Change オペレーションの種類・状態・理由の言葉は core の `client/shared/` のものを使う。置き場所の候補は suggest-path の API を使う。子孫のグループを足すには `findGroupsWithDescendantsById` を使う。
- **減らしたもの**: suggest-path を呼ぶ道具は作らない（画面から呼ぶ）。`requireApproval` は使わない。1 回の実行の中の状態は持たず、作った案の数は AI の記録の数を実行の ID で数える。

## Risks & Mitigations
- 長い会話では確認が多く出る — 新しい会話を始めると記録は空から始まることを、確認の表示に書く。
- 検索の結果だけで閲覧範囲の確認が出る — 検索の抜粋も本文の一部なので、brief のとおり記録する。確認が多すぎるかは、使われ方を見て見直す。
- 条件付きの更新が 1 回の処理として扱えることは、Prisma のクエリエンジンの作りに頼っている — 同時に走らせる結合試験で確かめ、Prisma の版を上げたときに確かめ直す。成り立たなければ、その関数だけを `$runCommandRaw` に置き換える。
- 試験用のモデルで段数を確かめても、実際のモデルの呼び方とは違う — 開発用のサーバーで実際のモデルを使って確かめ、結果を本書に足す。

## References
- `apps/app/.claude/rules/server-boot-imports.md` — 起動時に AI の SDK を読み込まない
- `apps/app/.claude/rules/activity-recording.md` — REST の API の middleware の順
- `apps/app/.claude/rules/page-write-action-403-404.md` — 見えないものへの応答をそろえる
- `.claude/rules/model.md` と `.claude/skills/mongoose-to-prisma/SKILL.md` — 読み書きは Prisma の拡張、索引の作成は migration
- `.kiro/specs/change-proposal-core/research.md` の「新しいコレクションは Prisma で読み書きし、索引は migration で作る」— Prisma の条件付きの更新の実行のしかた（prisma-engines 6.19.2 のコードを読んだ結果）
- `.kiro/specs/ai-agentic-search/design.md` — 読み取りの道具と指示文の決まり
- `.kiro/specs/ai-chat-page-mention/requirements.md` — メンションの入り方
- `.kiro/specs/suggest-path/` — 置き場所の候補
