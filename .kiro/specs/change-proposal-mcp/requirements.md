# Requirements Document

## Project Description (Input)
`change-proposal` umbrella の sub-spec。外部の AI クライアントが、GROWI に組み込まれた MCP サーバー（Remote MCP server）の道具（tool）を呼んで、Change Proposal を作れるようにする入口。

- **困っている人**: Claude Desktop などの外部の AI クライアントを GROWI の MCP サーバーにつないで使う利用者。
- **今の状況**: GROWI の MCP サーバーの道具は、ページの検索と本文の取得という読み取りだけである。外部の AI に GROWI のページを書き換えさせるには、ページを直接書き換える外部の `@growi/mcp-server` の `editPage` を使うしかなく、Change Proposal の承認・適用・取り消しの仕組みを通らない。Change Proposal を作れる入口は、GROWI の AI チャット（`change-proposal-ai-agent`）だけである。
- **変えたいこと**: 外部の AI が、MCP の道具から Change Proposal を作れるようにする。
  - REST API を呼ぶのと同じく、アクセストークンの持ち主を Proposal 作成者として、core の作成を直接呼ぶ。Proposal 作成元は `mcp` とする（`change-proposal-core` の research.md の決定: Proposal 作成元は、入口の spec が自分で決める）。
  - `change-proposal-ai-agent` の保留の判定（利用者の文と、会話ごとに AI が読んだページの記録による確認）は使わない。何を書くかの責任は、REST API と同じく、利用者とその AI の側にある。
  - 作れる Change オペレーションは編集・新規作成・移動。編集は、`change-proposal-ai-agent` と同じ「置き換えの指示から本文を組み立てる」処理（`features/change-proposal`）を使う。

前提と制約:
- 道具の登録は `remote-mcp-server-route` の仕組みに乗る。この仕組みは `feat/remote-mcp-server` ブランチにあり、`dev/8.1.x` にはまだ合流していない。
- spec は `dev/8.1.x` で書く。実装は、`feat/remote-mcp-server` が `dev/8.1.x` に合流してから行う。

## Introduction

外部の AI クライアントが、GROWI の MCP サーバーの道具を通して Change Proposal を作り、Proposal 作成者として承認・スキップ・破棄できるようにする。

道具は、アクセストークンで REST API を呼ぶのと同じ立場で動く。アクセストークンの持ち主が Proposal 作成者になり、Proposal 作成元は常に MCP になる。GROWI の AI チャットのような、書き込み先や読んだページによる保留は行わない。作った Change Proposal は、管理者の自動適用の設定に従って、すぐ適用されるか、承認を待つ。承認を待つ Change Proposal は、この spec の道具から承認できる。GROWI の画面（詳細ページ）から承認できるようにするのは、別の spec（viewer の amend spec）が受け持つ。

## Boundary Context

- **In scope**:
  - MCP の道具から Change Proposal を作ること（編集・新規作成・移動）
  - 編集を、置き換えの指示の列か、新しい本文の全文のどちらかで受け付けること
  - Proposal 作成者が、MCP の道具から `open` (進行中) の Change Proposal を承認・スキップ・破棄すること
  - 道具の結果として、Change Proposal の ID、詳細ページの URL、Change オペレーションごとの状態を返すこと
- **Out of scope**:
  - `change-proposal-ai-agent` の保留の判定（利用者の文に出てこない書き込み先、閲覧範囲が狭いページを読んだこと、読んだページの記録が欠けていること）と、保留中の案
  - 本文が大きく減る編集を断る守り（AI チャットにはあるが、MCP ではかけない）
  - Proposal 承認者の指定、`follow-up` (後続) Proposal と `rework` (見直し) Proposal のつながりの指定
  - ページごとの通知設定を変えること（core の初期値のまま作る）
  - 取り消し（詳細ページから既存の手段で行う）
  - Change Proposal の一覧や中身を読む道具
  - 詳細ページに承認・スキップ・破棄のボタンを置くこと（viewer の amend spec が受け持つ）
  - ページの削除、閲覧範囲の変更、公開・非公開の切り替え
- **Adjacent expectations**:
  - `change-proposal-core`: Change Proposal の作成・承認・スキップ・破棄・適用・取り消し、自動適用の設定、対象のページの確かめ（閲覧できるか、ユーザーページを無効にする設定）、上限（Change オペレーションの数、本文の合計、1 日の件数）は core が持ち、この spec はそれを使う。Proposal 作成元 `mcp` は core がすでに受け付ける。
  - `remote-mcp-server-route`: 道具の登録、認証、呼び出しの回数制限、道具の呼び出しの記録は、MCP サーバーの仕組みに乗る。今の MCP サーバーは「すべての道具が読み取りだけ」を前提にしているので、その前提を変える。全文の編集のために、本文を取得する道具（`get_page_content`）がページの今のリビジョンを返す必要がある。
  - `remote-mcp-server-oauth`: 書き込みの道具が要る権限（scope）を、利用者の同意の画面と、要る scope を知らせる仕組みに加える。
  - `change-proposal-viewer`: MCP から作った Change Proposal も、作成元を「MCP」として同じ詳細ページ・一覧・通知に出す。詳細ページからの承認は、viewer の amend spec が、作成元に関係なく使える形で足す。

## Requirements

### Requirement 1: 道具の提供と、使える条件
**Objective:** As a 外部の AI クライアントの利用者, I want MCP の道具の一覧に Change Proposal の道具がいつも同じ形で出ていてほしい, so that 使えないときも、その理由を AI が受け取って利用者に伝えられる

#### Acceptance Criteria
1. The MCP Proposal Tools shall Change Proposal を作る道具と、Change Proposal を承認・スキップ・破棄する道具を、MCP サーバーの道具の一覧に、どのアクセストークンで接続しても同じ形で出す。
2. If 道具を呼んだアクセストークンにページの書き込みの権限が無い場合, then the MCP Proposal Tools shall 何も作らず変えずに、書き込みの権限が無いことを示す結果を返す。
3. If 管理者が Change Proposal の書き込み機能を無効にしている場合, then the MCP Proposal Tools shall 何も作らず変えずに、書き込み機能が無効であることを示す結果を返す。
4. If アクセストークンの持ち主が Proposal 作成者として認められない（有効なユーザーでない、または読み取り専用のユーザーである）場合, then the MCP Proposal Tools shall 何も作らず変えずに、そのことを示す結果を返す。
5. The MCP Proposal Tools shall 道具の説明に、作った Change Proposal は管理者の設定によってすぐ適用されるか承認を待つこと、承認を待つ Change Proposal は承認の道具か GROWI の画面で承認できることを書く。

### Requirement 2: Change Proposal の作成
**Objective:** As a 外部の AI クライアントの利用者, I want AI に複数ページの編集・新規作成・移動を 1 つの Change Proposal としてまとめて作らせたい, so that GROWI の承認・適用・取り消しの仕組みで変更を扱える

#### Acceptance Criteria
1. When Change Proposal を作る道具が呼ばれた場合, the MCP Proposal Tools shall アクセストークンの持ち主を Proposal 作成者とし、Proposal 作成元を MCP として、Change Proposal を 1 つ作る。
2. The MCP Proposal Tools shall Proposal 作成元を道具の入力から受け取らず、常に MCP とする。
3. The MCP Proposal Tools shall 1 回の呼び出しで、編集・新規作成・移動の Change オペレーションを複数受け付ける。
4. The MCP Proposal Tools shall 編集と移動の対象のページを、ページの ID とパスのどちらでも受け付ける。
5. The MCP Proposal Tools shall 作った Change Proposal を、ほかの作成元と同じく管理者の自動適用の設定に従って扱い、MCP から作ったことを理由に適用のしかたを変えない。
6. The MCP Proposal Tools shall Proposal 承認者の指定と、`follow-up` (後続) Proposal・`rework` (見直し) Proposal のつながりの指定を、道具の入力から受け付けない。
7. When Change Proposal を作れた場合, the MCP Proposal Tools shall Change Proposal の ID、詳細ページの URL、Change オペレーションごとのキー・種類・パス・状態を返す。
8. When 作った Change Proposal に `pending` (適用待ち) の Change オペレーションが残っている場合, the MCP Proposal Tools shall 結果の中で、承認が要ることと、承認の道具か詳細ページで承認できることを示す。
9. The MCP Proposal Tools shall 道具の結果に、ページの本文を含めない。
10. If Change Proposal を作れなかった場合, then the MCP Proposal Tools shall 何も保存せず、断った理由と、関係する Change オペレーションが道具の入力の何番目かを返す。

### Requirement 3: 編集の受け付け方
**Objective:** As a 外部の AI クライアントの利用者, I want 小さな直しは置き換えの指示で、大きな書き直しは全文で AI に渡させたい, so that 直しの大きさに合った形で編集を頼める

#### Acceptance Criteria
1. The MCP Proposal Tools shall 1 つの編集を、置き換えの指示（置き換え元の文字列、置き換え後の文字列、置き換え元をすべて置き換えるかどうか）の列か、新しい本文の全文のどちらか一方で受け付ける。
2. When 置き換えの指示で編集を受け付けた場合, the MCP Proposal Tools shall Change Proposal を作る時点のページの最新の本文に、指示を書かれた順に当てて、新しい本文を組み立てる。
3. If 置き換え元の文字列が空である、本文に見つからない、または複数見つかり、すべて置き換える指定が無い場合, then the MCP Proposal Tools shall Change Proposal を作らず、何番目の編集の何番目の指示かを返す。
4. If 置き換え元の文字列が本文に複数見つかった場合, then the MCP Proposal Tools shall 見つかった数と、それぞれの位置の手がかり（行と前後の文字）を、要件 3.3 の結果に含める。
5. The MCP Proposal Tools shall 改行の書き方の違い（CRLF と LF）だけを理由に、置き換え元の文字列を見つけ損ねない。
6. When 1 回の呼び出しの中に、同じページへの置き換えの指示による編集が複数ある場合, the MCP Proposal Tools shall それらを書かれた順につなげて、そのページへの 1 つの編集にまとめる。
7. When 全文で編集を受け付けた場合, the MCP Proposal Tools shall 利用者の AI がもとにしたページのリビジョンの指定を必ず受け取る。
8. If 全文の編集で指定されたリビジョンが、Change Proposal を作る時点のページの最新のリビジョンでない場合, then the MCP Proposal Tools shall Change Proposal を作らず、ページが先に変わっていたことを返す。
9. If 1 回の呼び出しの中に、同じページへの全文の編集と、そのページへのほかの編集がある場合, then the MCP Proposal Tools shall Change Proposal を作らず、そのことを返す。
10. The MCP Proposal Tools shall 編集の結果の本文が元の本文より大きく減ることだけを理由に、編集を断らない。

### Requirement 4: 対象と入力の確かめ
**Objective:** As a GROWI の管理者, I want MCP から作る Change Proposal にも、ほかの入口と同じ制限がかかってほしい, so that MCP が抜け道にならない

#### Acceptance Criteria
1. If 編集または移動の対象のページが存在しない場合、または Proposal 作成者が閲覧できない場合, then the MCP Proposal Tools shall どちらの場合も同じ「対象のページが見つからない」結果を返す。
2. While 管理者がユーザーページを無効にしている場合, the MCP Proposal Tools shall ユーザーページ（`/user` とその下のページ）を対象・作成先・移動先とする Change オペレーションを、要件 4.1 と同じ結果で断る。
3. If 新規作成の本文が空である、1 回の呼び出しの中で同じパスに複数のページを作る、または同じ呼び出しで作るページを編集する場合, then the MCP Proposal Tools shall Change Proposal を作らず、そのことを返す。
4. If 新規作成のパスまたは移動先のパスが、ページを作れないパスである場合, then the MCP Proposal Tools shall Change Proposal を作らず、そのことを返す。
5. If 1 回の呼び出しの中に移動が 2 つ以上ある場合, then the MCP Proposal Tools shall Change Proposal を作らず、そのことを返す。
6. If 管理者が無効にした種類（編集・新規作成・移動）の Change オペレーションがある場合, then the MCP Proposal Tools shall Change Proposal を作らず、無効な種類であることを返す。
7. If 1 つの Change Proposal の Change オペレーションの数、本文の合計の大きさ、または Proposal 作成者が 1 日に作れる Change Proposal の数が、上限を超える場合, then the MCP Proposal Tools shall Change Proposal を作らず、超えた上限を返す。

### Requirement 5: 承認・スキップ・破棄
**Objective:** As a 外部の AI クライアントの利用者, I want 承認を待つ Change Proposal を AI クライアントからも承認・スキップ・破棄したい, so that GROWI の画面を開かなくても作った変更を進められる

#### Acceptance Criteria
1. When Proposal 作成者が承認の道具を呼んだ場合, the MCP Proposal Tools shall 指定された `pending` (適用待ち) の Change オペレーション（指定が無ければすべての `pending` の Change オペレーション）を承認し、Change オペレーションごとの適用の結果の状態を返す。
2. When Proposal 作成者がスキップの道具を呼んだ場合, the MCP Proposal Tools shall 指定された `pending` (適用待ち) の Change オペレーションを `skipped` (スキップ) にし、Change オペレーションごとの状態を返す。
3. When Proposal 作成者が破棄の道具を呼んだ場合, the MCP Proposal Tools shall その Change Proposal を破棄し、残っていた `pending` (適用待ち) の Change オペレーションが `skipped` (スキップ) になったことを返す。
4. The MCP Proposal Tools shall 承認・スキップ・破棄の道具で、Proposal 作成元が MCP かどうかに関係なく、呼んだ人が Proposal 作成者である `open` (進行中) の Change Proposal を扱う。
5. If 指定された Change Proposal が存在しない場合、または呼んだ人がその Change Proposal の Proposal 作成者でない場合, then the MCP Proposal Tools shall どちらの場合も同じ「Change Proposal が見つからない」結果を返す。
6. If 指定された Change Proposal が `open` (進行中) でない場合, then the MCP Proposal Tools shall 何も変えず、操作できない状態であることを返す。
7. If 指定された Change オペレーションが、その Change Proposal の `pending` (適用待ち) の Change オペレーションでない場合, then the MCP Proposal Tools shall 何も変えず、そのことを返す。

### Requirement 6: 記録
**Objective:** As a GROWI の管理者, I want MCP からの書き込みが、ほかの書き込みと同じように記録に残ってほしい, so that 誰がいつ何をしたかを後から確かめられる

#### Acceptance Criteria
1. The MCP Proposal Tools shall 道具の呼び出しを、ほかの MCP の道具と同じく、管理者の監査ログの設定に従って記録する。
2. The MCP Proposal Tools shall Change Proposal の作成・承認・スキップ・破棄を、AI チャットから行ったときと同じ種類の記録として、Proposal 作成者の操作として残す。
3. The MCP Proposal Tools shall アクセストークンの値と、ページの本文を、記録とログに残さない。
