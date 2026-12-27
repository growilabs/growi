# change-proposal Sub-spec Roadmap

> 本ファイルは umbrella spec `change-proposal` 内の sub-spec 進行管理。リポジトリ全体の roadmap は `.kiro/steering/roadmap.md` を参照すること。判断の理由と、検討時に確かめたコード上の事実は同じディレクトリの `research.md` にある。

## Overview

GROWI の AI 機能は、今は検索と、読んだページをもとにした回答だけで、ページを書き換えることはできない。一方で、ページの編集・新規作成・移動による整理を AI に任せたいという需要がある。将来は GROWI Vault（git で wiki を取得する機能）からの書き込みや、MCP 経由の外部の AI からの書き込みも受け付けたい。

この umbrella は、それらの書き込みをすべて **Change Proposal** という単位で扱う仕組みを作る。Change Proposal は、複数のページに対する Change オペレーション（編集・新規作成・移動）をまとめた変更のかたまりである。管理者の設定に応じて自動で適用するか、Proposal 作成者または Proposal 作成者が指定した Proposal 承認者（ユーザー・グループ）がページ単位で承認してから適用する。適用した後は、Proposal 作成者も他のユーザーも、Change Proposal 単位で変更を確かめ、取り消せる。

## Approach Decision

- **Chosen**: Change Proposal（自動適用・取り消し機能付き）。
  - Change Proposal は Page / Revision とは別のコレクションに保存する。中には複数ページの Change オペレーションと、Proposal 作成元（AI チャット／Vault／MCP）を持つ。
  - 適用はサーバー側で行い、LLM は使わない。自動適用は最初から入れ、管理者の設定（しない／自分が作ったページだけ／すべて）で制御する。初期値は「しない」。自動で適用しないときは、Proposal 作成者（Proposal 承認者を指定したときは Proposal 承認者も）がページ単位で承認する。
  - 取り消しは、取り消し用の Change Proposal を作って同じ適用の仕組みで適用する。取り消し対象 Proposal には、Change オペレーションごとに「どの取り消しで戻されたか」を記録する。
  - 適用済みの Change Proposal は、他のユーザーにも、そのユーザーが閲覧できるページの分だけ見せる。
- **Why**: 詳細は `research.md` の「決定」節。要点は次のとおり。
  - 「要望を聞いて案を作り、承認して適用する」流れでは、編集と新規作成を同じ仕組みで扱える。
  - Vault の push や MCP も、同じ Change Proposal に変換すれば、承認・適用・取り消しの仕組みが1つで済む。
  - 2026 年の AI エージェントの使い方（すぐ実行し、後で戻せる）に合わせるには、自動適用とまとめての取り消しが最初から要る。
- **Rejected alternatives**:
  - 承認前の変更を「未承認のリビジョン」として持つ案: 新規作成ではページを先に作る必要があり、パスを使ってしまう。リビジョンを読むすべての処理に除外の条件が要る。複数ページをまとめられない。
  - 開いているエディタに AI の書き換えを流し込む案（v7 の Editor Assistant の方式）: 1ページずつしか扱えず、案が残らないので後で承認できない。
  - 下書きを WIP ページとして作る案: 下書きがパスを使い、ページツリー・検索・通知に混ざる。複数ページをまとめて扱えない。
  - 承認なしですぐ適用し、ページ履歴で戻すだけの案: 複数ページをまとめて戻せない。
  - 差分の塊ごとの部分承認: 安全の守りにはならず、作る費用が大きい。最初の段階では作らない。直したい部分は AI に頼み直す。

## Scope

- **In**:
  - Change Proposal のデータ、状態の移り変わり、サーバー側での適用と取り消し、管理者の設定、Proposal 承認者（指定・承認・却下と放棄の記録・通知） — `change-proposal-core`
  - GROWI AI Agent のチャットから Change Proposal を作る道具と、チャット画面での承認 — `change-proposal-ai-agent`
  - 適用済みの Change Proposal を他のユーザーにも見せる画面と、画面からの取り消し — `change-proposal-viewer`
- **Out**:
  - ページの自動要約（別の施策で進行中）
  - ページの削除、閲覧範囲の変更、公開・非公開の切り替えを AI に任せること
  - 差分の塊ごとの部分承認
  - `pending` (適用待ち) の Change オペレーションを、Proposal 作成者と Proposal 承認者以外に見せること
  - 同じ Change Proposal の Change オペレーションを差し替えて再レビューを頼むこと（将来。Vault からの push と一緒に考える）
  - Recent Changes の一覧を Change Proposal 単位でまとめ直すこと（将来）
  - AI が自分から始める作業（古い内容の検出、定期実行など）

## Constraints

- **適用するとき LLM を使わない**: 自動適用でも件数が増えても処理が重くならないようにする。AI チャットの編集は、AI に「この文字列をこう置き換える」という指示を出させ、案を作る時点でサーバーが本文全体を組み立てて保存する。
- **見えないページの存在を漏らさない**: Change Proposal の画面・通知・エラーは、見る人が閲覧できるページの分だけで作る。件数や「ほかに N ページある」も出さない。GROWI Vault の約束（見えないページは存在も分からない）と同じ厳しさにそろえる。今の Recent Changes の一覧の方針（他の人の非公開ページのタイトルも出す初期設定）には合わせない。
- **共同編集中の人の入力を消さない**: 共同編集中のページには適用しない。
- **人の保存と黙ってぶつからない**: 適用は「元の版のままなら書く」を1回の操作で行う。
- **作者は Proposal 作成者（人間）にする**: AI 専用のユーザーは作らない。AI によるものかどうかは `Revision.origin` ではなく別の項目で記録する（`origin` は上書き防止の確認に使われているため）。
- **i18n**: 新しく足す画面・通知の文言は、各 sub-spec の中で 5 言語すべてを訳す。
- **モデルの規則**: 新しいコレクションの索引は migration で作り、`schema.prisma` に同じ名前の `@@index` を書く。Mongoose の schema には書かない（`.claude/rules/model.md`）。

## Boundary Strategy

- **Why this split**:
  - `change-proposal-core` は「何を、どう適用し、どう取り消すか」を持ち、Proposal を作る入口（AI チャット・Vault・MCP）を知らない。入口を増やしても core を変えずに済む。
  - `change-proposal-ai-agent` は Proposal を作る入口の1つで、AI に何を任せてよいか（書き込み先の制限、閲覧範囲の確認、変更の出させ方）を持つ。
  - `change-proposal-viewer` は適用した後の見せ方と、画面からの取り消しを持つ。Proposal 作成元に関係なく同じ画面を使う。
  - `change-proposal-ai-agent` と `change-proposal-viewer` は、どちらも core に依存し、並行して進められる。例外は、ai-agent が詳細ページに部品を登録する 2 つのタスク（AI の記録と、後続・見直しのボタン）で、viewer の置き場所ができてから行う。
- **Shared seams to watch**:
  - core の適用の API ↔ ai-agent の自動適用・承認: 承認の単位（ページ単位）と、自動適用しなかった Change オペレーションが `pending` (適用待ち) として残る扱いを、両方の spec で同じにする。
  - core の取り消しの条件 ↔ viewer の取り消しボタン: 戻せるかどうかの判定は core が持ち、viewer はその結果を表示するだけにする。
  - 見る人ごとの絞り込み: 通知の中身は core、画面は viewer が作る。どちらも同じ判定（見る人が閲覧できるページか）を使う。
  - `proposalId` の記録: core がリビジョンにだけ書き（ページには書かない）、viewer がページ履歴と Recent Changes の印に使う。
  - 表示用の共通部品: Change オペレーションの種類・状態・理由の文言の表と、差分表示の設定は core が `features/change-proposal/client/shared/` に持ち、ai-agent と viewer はそれを使う。値を決めているのが core だから。
  - Proposal 作成者にだけ見せる部分: viewer が詳細ページに Proposal 作成元ごとの置き場所（Proposal 作成者向けの内容と、Proposal 作成者向けの操作の 2 つ）を用意し、ai-agent が AI の要約と会話を出す部品と、後続・見直しを頼むボタンの部品をそこに登録する。ai-agent のこの 2 つのタスクだけが viewer に依存する。
  - ページごとの通知設定: 出すかの判断（管理者の設定と Change Proposal ごとのページごとの通知設定の両方が有効なときだけ）と、ページごとの通知設定を変える API は core が持つ。ページごとの通知設定を切り替える操作は、承認と同じく、Proposal を作る入口の画面（AI チャットでは ai-agent のチャット画面）と詳細ページ（`change-proposal-viewer-approval`）の両方に置く。詳細ページでは Proposal 作成者だけが切り替えられる。
  - Proposal 承認者: Proposal 承認者の保存・判定・承認と却下・放棄の記録・通知・API は core が持つ（core の要件 15–22）。Proposal 作成者と Proposal 承認者に共通する承認の操作は、詳細ページに `change-proposal-viewer-approval` が置く。Proposal 承認者だけの操作、レビュー待ちの一覧、Proposal を作るときに Proposal 承認者を指定する画面は、受け持つ spec がまだ決まっていない（下の「残っている作業」）。**公開の順序**: これらの画面がそろい、デザイナーが見た目を整え終わるまで、core の設定キー `app:changeProposalReviewersEnabled`（初期値は無効）を有効にしない。無効の間、core は Proposal 承認者の指定と追加を受け付けないので、通知を受け取っても操作できない状態が生まれない。
  - 完了・適用率・`follow-up` (後続) Proposal と `rework` (見直し) Proposal のつながり（`basedOn`）: Proposal のライフサイクルの移り変わり、適用率の数え方、つながりの保存と検査、見る人ごとの絞り込みは core が持つ。後続・見直しの中身と、それを頼むボタンは Proposal を作る入口（ai-agent）が持つ。viewer は core が返したものを表示するだけにする（research.md の決定 7）。
- **Cross-spec touchpoints**（複数の spec が触るもの）:
  - `@growi/core` の変更: core がリビジョンの型に項目を足す。changeset が要る。
  - 既存の `ai-agentic-search` の確かめ直し: ai-agent が `growi-agent.ts` と `post-message.ts` を書き換えるので、`ai-agentic-search` の Revalidation Triggers（`RequestContext` の新しいキー、指示文の構成の変更）に当たる。
  - 共有するファイル: `apiv3/index.js`、`generate-spec-apiv3.sh`、各言語の locale の JSON、`interfaces/activity.ts`、core の router の `index.ts`。

## Specs (dependency order)

- [x] change-proposal-core -- Change Proposal のデータ・状態・サーバー側の適用と取り消し・管理者の設定・通知のまとめ。Dependencies: none
- [x] change-proposal-ai-agent -- GROWI AI Agent から Change Proposal を作る道具、書き込みの守り、チャット画面での承認。Dependencies: change-proposal-core（詳細ページへの部品の登録の 2 タスクだけ change-proposal-viewer にも依存）
- [x] change-proposal-viewer -- 適用済みの Change Proposal の詳細ページ、ページ履歴と Recent Changes の印、画面からの取り消し。Dependencies: change-proposal-core
- [ ] change-proposal-viewer-approval -- `change-proposal-viewer` の amend spec。詳細ページで、Proposal 作成者と Proposal 承認者が `pending` (適用待ち) の Change オペレーションの差分を見て承認し、Proposal 作成者がスキップ・破棄・ページごとの通知設定の切り替えをできるようにする。終わったら viewer に戻して消す。Dependencies: change-proposal-core, change-proposal-viewer
- [ ] change-proposal-mcp -- 外部の AI クライアントが、MCP の道具から Change Proposal を作り、承認・スキップ・破棄する入口。Dependencies: change-proposal-core, remote-mcp-server-route, remote-mcp-server-oauth

## 残っている作業

いまの状態: core と viewer は実装が終わって master に入っている。ai-agent も実装が終わり、v8.1.0 の開発ブランチ `dev/8.1.x` に入っている（master にはまだ無い）。`change-proposal-viewer-approval` は、土台・操作の部品・詳細ページへの組み込みを実装し、検証も終えた（タスク 1〜5）。デザイナーとの配置の相談と、元の spec に戻す作業（タスク 6）が残っている。v8.1.0 には、Proposal 作成者の承認の画面、Proposal 承認者向けの画面、`change-proposal-mcp` の 3 つを入れる（2026-12-26 に決めた）。

画面の作り方: 足りない画面は開発が順番に実装し、デザイナーは実装済みの画面から順に見た目を整える。詳細ページの承認の部分も、デザイナーの答えを待たずに部品を先に作り、置き場所はあとから変えられるようにする。Proposal 作成者の操作に加えて、あとから Proposal 承認者の操作も入る前提で、配置を合わせる。

- **Proposal 承認者向けの画面**: 詳細ページの、Proposal 承認者だけの操作と表示（却下・放棄とコメント、承認・却下・放棄の記録、Proposal 承認者の一覧と追加・削除、Proposal の目的）、レビュー待ちの一覧、Proposal 承認者への通知とレビューの結果の通知の表示（snapshot の `kind` が `review-request` と `review-result` の通知）。viewer の spec には入っていない（viewer の要件 9 が扱う通知は、適用・取り消し・取り消しの依頼の 3 種類だけ）。新しい spec にするか viewer の amend spec にするかは未定。`change-proposal-viewer-approval` のあとに着手する。この画面と、下の Proposal 承認者を指定する画面がそろい、デザイナーが見た目を整え終わるまで、`app:changeProposalReviewersEnabled` を有効にしない（Boundary Strategy の「承認者」）。
  - Proposal 作成者と Proposal 承認者に共通する部分（`pending` (適用待ち) の差分の表示と、ページごと・全体の承認）は、`change-proposal-viewer-approval` が詳細ページに先に入れる。この画面は、Proposal 承認者だけの操作を同じ場所に足す。viewer の OQ-V3（Proposal 作成者が詳細ページから承認できるようにするか）と、Proposal 承認者に `open` (進行中) の Proposal を見せる要件のずれも、`change-proposal-viewer-approval` で扱う。AI チャットのカードのボタンは、その場ですぐ承認できる近道として残す。
  - 先に直すこと: Proposal 承認者を足す・外す API（`PATCH /change-proposals/:id/reviewers`）は、動いているサーバーでは必ず 403（`invalid csrf token`）になる。`express-init.js` の CSRF の検査が `PATCH` を免除していないためで、core の結合テストはこの検査を通らないので気づけない。免除に `PATCH` を足すと 204 が返ることは、開発用サーバーで確かめた（2026-12-27）。別のサイトからの要求は、すぐ後ろの `CertifyOrigin` が `PUT` や `DELETE` と同じように断る。認証の前段に触れるので、直すときは `/security-review` を行う。
- **AI チャットの、Proposal 承認者に関わる画面**: Proposal を作るときに Proposal 承認者と目的を指定する画面と、カードに承認・却下・放棄の記録を出すこと。`change-proposal-ai-agent` は Out of scope としていて、受け持つ spec は未定。上の「Proposal 承認者向けの画面」と一緒に足す。

## Future (brief はまだ作らない)

- **GROWI Vault からの push**: 決まった場所のブランチ（例: `refs/heads/proposals/*`）への push を Change Proposal に変換する。`growi-vault` ファミリー側の sub-spec として作る。前提として、配った commit を push のときまで残す仕組みと、ファイルから元のページとリビジョンをたどる仕組みが要る（`research.md` 参照）。
- **同じ Change Proposal の再レビュー**: Proposal 承認者の意見を受けて、同じ Change Proposal の Change オペレーションを差し替え、もう一度承認を頼む流れ。Vault からの push と一緒に考える。
- **Recent Changes を Change Proposal 単位でまとめ直す**: ページの一覧ではなく、出来事の一覧として作り直す必要がある。
- **見出し単位の承認、元の版が変わった案の自動の合わせ込み、AI が自分から始める作業**。

## 未決の論点

- 破棄・期限切れの Change Proposal の本文をいつ消すか（`open` (進行中) の Change Proposal の期限は 30 日に決まった）
- 自動適用の「自分が作ったページだけ」の「作った」の定義（作成者か、最後の更新者か）
- AI が新しく作るページを WIP にするかどうか
- 複数台のサーバーで動かしている場合に、ページが共同編集中かどうかを確かめる方法（今の数え方はサーバーのプロセスごと）
