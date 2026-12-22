# Requirements Document

## Project Description (Input)
`change-proposal-viewer` の amend spec。Change Proposal の詳細ページで、Proposal 作成者と Proposal 承認者が、Proposal 作成元に関係なく、`pending` (適用待ち) の Change オペレーションの差分を見て承認できるようにする。Proposal 作成者は、あわせてスキップ・破棄と、ページごとの通知設定の切り替えもできるようにする。

- **困っている人**: Change Proposal の Proposal 作成者。とくに、MCP（`change-proposal-mcp`）のように自分の画面を持たない作成元から Change Proposal を作った人。あとから、Proposal 作成者以外の Proposal 承認者も同じ立場になる。
- **今の状況**: 承認・スキップ・破棄は、Proposal を作った入口の画面（AI チャットではチャット画面の案のカード）でだけ行える。詳細ページには、どの作成元でもボタンが無く、`pending` の Change オペレーションの差分も出さない。自動適用の設定の初期値は「しない」なので、画面を持たない作成元から作った Change Proposal は、GROWI の画面からは承認できない。Proposal 承認者が承認できる画面も無い。
- **変えたいこと**: 詳細ページの承認の部分を、見る人の役割に合わせて操作を出し分ける 1 つの場所として作る。この spec では、Proposal 作成者と Proposal 承認者に共通する承認と、Proposal 作成者だけのスキップ・破棄・通知設定の切り替えを入れる。Proposal 承認者だけの操作（却下・放棄など）は、あとの spec が同じ場所に足す。Proposal 作成元によって分岐しない。AI チャットのカードの承認はそのまま残す。

変える約束（Amend target）は `brief.md` にある。

## Introduction

この文書は、`change-proposal-viewer` の詳細ページに、`open` (進行中) の Change Proposal を承認する操作と、Proposal 作成者がスキップ・破棄し、ページごとの通知設定を切り替える操作を足す部分の要件を定める。承認・スキップ・破棄・通知設定の変更そのものと、誰に何を許すかの判定は `change-proposal-core` が行い、本 spec は詳細ページからそれを求め、結果を表示する。

言い方は `change-proposal-viewer` の要件の「本要件で使う言い方」と、`change-proposal-core` の要件の言い方（Proposal 承認者、承認権限チェックなど）と同じものを使う。本 spec で足す言い方は次のとおり。

- **承認できる人**: 詳細ページを見ている人のうち、その Change Proposal の Proposal 作成者または Proposal 承認者で、ログインしていて、読み取り専用ユーザーでない人。
- **承認できる Change オペレーション**: `change-proposal-core` が、承認できる人に返した `pending` (適用待ち) の Change オペレーション。Proposal 作成者には、Proposal 作成者に返す `pending` の Change オペレーションのすべて、Proposal 承認者には、閲覧できるページに対する、承認権限チェックを通った `pending` の Change オペレーションが返る（core の要件 16.1・19.2・19.6）。
- **承認の操作**: 詳細ページに置く、ページごとの「承認」と、Change Proposal 全体の「すべて適用」の 2 つの操作。承認できる人に表示する。
- **Proposal 作成者だけの操作**: 詳細ページに置く、Change オペレーションごとの「スキップ」と、Change Proposal 全体の「残りを適用せずに閉じる」（破棄）の 2 つの操作。Proposal 作成者が承認できる人であるときだけ表示する（core の要件 17.10。Proposal 承認者は却下・放棄を使う）。

### `change-proposal-viewer` に戻すときの対応

この spec の要件は、終わったら `change-proposal-viewer` の要件に次のように戻す（既存の番号は付け直さない）。

- 要件 1 は、viewer の要件 2.12 を置き換える。
- 要件 4 は、viewer の要件 11.7 を置き換える。
- 要件 5.6 は、viewer の要件 4.1 を置き換える。
- 要件 3.7 は、viewer の要件 3.6 を置き換える。
- 要件 2、要件 3 の 3.7 以外、要件 5 の 5.6 以外は、viewer の新しい Requirement 14 として末尾に足す。
- viewer の「本要件で使う言い方」の「見える Change オペレーション」を書き直す。「Proposal 作成者以外には `applied`・`reverted`・`revert-refused` だけが返り、全体の状態が `pending` や `partially-applied` と表示されることは無い」という項目は、Proposal 作成者でも Proposal 承認者でもない人についての項目に改める。Proposal 承認者には、それに加えて `open` (進行中) の Change Proposal の承認できる Change オペレーションが返り、それがあるときは全体の状態が `pending` (適用待ち) になる（core の design の全体の状態の決め方）、また、適用されなかった `failed` (適用失敗)・`stale` (見送り)・`skipped` (スキップ) の Change オペレーションも返る、という項目を足す。「承認できる人」「承認できる Change オペレーション」の言い方も移す。
- umbrella の `roadmap.md` で `change-proposal-viewer-approval` を挙げている箇所（Boundary Strategy のページごとの通知設定と Proposal 承認者、「残っている作業」、Specs の行）を、`change-proposal-viewer` を指す形に直すか、行を消す。
- Boundary Context の Out of scope から「`open` (進行中) の Change Proposal の承認・スキップ・破棄の操作と、ページごとの通知設定を変える操作」と「`pending` (適用待ち) の Change オペレーションと、全体の状態の `pending` (適用待ち) を Proposal 作成者以外に見せること」を外し、In scope に移す。代わりに、本 spec の Out of scope にある Proposal 承認者だけの操作を Out of scope に足す。

viewer の要件のうち、`pending` (適用待ち) の Change オペレーションを Proposal 作成者以外に見せない前提で書かれたもの（1.3・1.8・2.10・11.4・13.4）は、Proposal 承認者が詳細ページを見る場合も、そのままで成り立つので変えない。要件 4（取り消しの依頼）は、4.1 だけが成り立たなくなるので、要件 5.6 で置き換える（4.8 は見られない Change オペレーションについての約束なので、そのまま成り立つ）。1.3 は core が「見つからない」を返す場合で書かれている。1.8・11.4・13.4 が扱う値と部品は、core が Proposal 承認者に返さない（core の要件 19.8）。2.10 は、Proposal 承認者にも並び順の番号を表示しないことになる。

## Boundary Context

- **In scope**:
  - 承認できる人への、承認できる Change オペレーションの差分の表示
  - 詳細ページの承認の操作と、Proposal 作成者だけの操作、その結果の表示
  - 詳細ページでの、Proposal 作成者によるページごとの通知設定の切り替え
  - 新しく足す文言の 5 言語（英語・日本語・中国語・フランス語・韓国語）の翻訳
- **Out of scope**:
  - Proposal 承認者だけの操作と表示: 却下・放棄とそれに添えるコメント、承認・却下・放棄の記録の表示、Proposal 承認者の一覧と追加・削除、Proposal の目的の表示（core の要件 17・18・19.7）
  - レビュー待ちの一覧と、Proposal 承認者への通知とレビューの結果の通知の表示（umbrella の roadmap.md の「残っている作業」）
  - Proposal を作るときに Proposal 承認者と Proposal の目的を指定する画面と、AI チャットのカードに承認・却下・放棄の記録を出すこと（受け持つ spec は未定。`change-proposal-ai-agent` も Out of scope としている。umbrella の roadmap.md の「残っている作業」）
  - Change Proposal の一覧の画面からの承認
  - 承認・スキップ・破棄・通知設定の変更の判定と実行、誰に何を返すかの判定（`change-proposal-core`）
  - MCP から承認する道具と、MCP の結果で詳細ページへ案内すること（`change-proposal-mcp`）
  - AI チャットのカードの承認の操作と通知設定の切り替え（`change-proposal-ai-agent`。変えずに残す）
  - ほかの画面（AI チャットのカードなど）や、ほかの人の操作を、開いている詳細ページへすぐに映すこと
- **Adjacent expectations**:
  - `change-proposal-core` は、承認できる人に、承認できる Change オペレーションの変更後の本文と元のリビジョン、その元のリビジョンが今も最新かどうかを返す（core の要件 19.2）。見る人の役割（Proposal 作成者・Proposal 承認者・どちらでもない）も返す。このうち、元のリビジョンが今も最新かどうかは、今の実装では Proposal 承認者にだけ返るので、Proposal 作成者にも返すように本 spec で core を直す。本 spec はそれを表示するだけで、差分のもとになる内容や、誰が承認できるかを自分では決めない。
  - 承認・スキップ・破棄・通知設定の変更を受け付けるかどうか（Proposal のライフサイクル、Proposal 作成者か Proposal 承認者か、承認権限チェック、読み取り専用ユーザーかどうか）は `change-proposal-core` が決める（core の要件 2.10・4.4〜4.7・7.14〜7.16・16・21.5）。本 spec はボタンを出すかどうかを決めるが、core が断った場合はその応答に従う。
  - Proposal 承認者の承認で適用するときも、書き込む権限は Proposal 作成者について確かめられ、作者は Proposal 作成者になる（core の要件 21）。本 spec はその結果の状態と理由を表示する。
  - core の設定 `app:changeProposalReviewersEnabled` が無効のあいだは、Proposal 作成者以外の Proposal 承認者は生まれない（core の要件の「公開の順序」）。この間、本 spec の操作を使えるのは Proposal 作成者だけになる。本 spec は、この設定を見て表示を変えない。
  - AI チャットのカードと詳細ページのどちらから操作しても、core の同じ操作を求めるので、結果は同じになる。

## Requirements

### Requirement 1: 承認できる Change オペレーションの差分の表示

**Objective:** Proposal 作成者または Proposal 承認者として、まだ適用されていない Change オペレーションが、ページをどう変えるのかを詳細ページで確かめたい。承認してよいかを判断するため。

#### Acceptance Criteria
1. When 承認できる人が、編集の承認できる Change オペレーションの差分を開いた場合, the Change Proposal Viewer shall 元のリビジョンと変更後の本文の差分を、ページ履歴の差分と同じ見た目で表示する。
2. When 承認できる人が、新規作成の承認できる Change オペレーションの差分を開いた場合, the Change Proposal Viewer shall 空の本文と変更後の本文の差分を、ページ履歴の差分と同じ見た目で表示する。
3. When `change-proposal-core` が、承認できる Change オペレーションの元のリビジョンがもう最新でないと返した場合, the Change Proposal Viewer shall その Change オペレーションに、ページが作成のあとに変わっているので、承認しても見送り（`stale`）になることがあると表示する。
4. If 承認できる Change オペレーションの差分を取得できなかった場合, then the Change Proposal Viewer shall viewer の要件 2.11 と同じく、その Change オペレーションの差分の部分にだけ「表示できない」と表示し、他の表示を続ける。
5. While core が返した `pending` (適用待ち) の Change オペレーションを、読み取り専用ユーザーである Proposal 作成者または Proposal 承認者が見ている場合, the Change Proposal Viewer shall viewer の要件 2.12 のこれまでの振る舞いと同じく、状態と理由だけを表示し、差分と操作を表示しない。
6. If `change-proposal-core` が見る人に `pending` (適用待ち) の Change オペレーションを返さない場合, then the Change Proposal Viewer shall `pending` の Change オペレーションとその差分を表示せず、あるかどうかも表示しない（viewer の要件 10.1 の約束はそのまま保たれる）。

### Requirement 2: 詳細ページの承認・スキップ・破棄

**Objective:** Proposal 作成者または Proposal 承認者として、Change Proposal をどの作成元から作ったかにかかわらず、詳細ページから承認したい。Proposal 作成者は、スキップと破棄もしたい。自分の画面を持たない作成元（MCP など）から作った Change Proposal も、GROWI の画面で適用できるようにするため。

#### Acceptance Criteria
1. While Change Proposal が `open` (進行中) である場合, the Change Proposal Viewer shall 承認できる人に、承認できる Change オペレーションごとに、そのページの「承認」の操作を表示する。
2. While Change Proposal が `open` (進行中) で、承認できる Change オペレーションが 1 つ以上ある場合, the Change Proposal Viewer shall 承認できる人に、Change Proposal 全体の「すべて適用」の操作を表示する。
3. While Change Proposal が `open` (進行中) で、見る人が承認できる人であり、その Change Proposal の Proposal 作成者である場合, the Change Proposal Viewer shall 承認できる Change オペレーションごとの「スキップ」と、承認できる Change オペレーションが 1 つ以上あるときの「残りを適用せずに閉じる」の操作を表示する。
4. When 承認できる人がページの「承認」を押した場合, the Change Proposal Viewer shall 確認を挟まずに、そのページの承認できる Change オペレーションの承認を求める。
5. When Proposal 作成者が Change オペレーションの「スキップ」を押した場合, the Change Proposal Viewer shall 確認を挟まずに、その Change オペレーションのスキップを求める。
6. When 承認できる人が「すべて適用」を押した場合, the Change Proposal Viewer shall 適用する承認できる Change オペレーションのパスを並べて確認を求め、確定したときだけ全体の承認を求める。
7. When Proposal 作成者が「残りを適用せずに閉じる」を押した場合, the Change Proposal Viewer shall 残りの `pending` (適用待ち) の Change オペレーションを以後適用しないことを示して確認を求め、Proposal 作成者が確定したときだけ破棄を求める。
8. While 承認・スキップ・破棄の求めの結果を待っている間, the Change Proposal Viewer shall 同じ Change Proposal のほかの承認の操作と Proposal 作成者だけの操作、ページごとの通知設定の切り替えを押せないようにする。
9. While `change-proposal-core` が、承認できる Change オペレーションがすでに承認されていて適用を待っていると返している場合, the Change Proposal Viewer shall その Change オペレーションに「承認」と「スキップ」の操作を表示せず、承認済みで適用を待っていることを表示する。
10. If Change Proposal が `open` (進行中) でない場合（`settled` (完了)・`discarded` (破棄)・`expired` (期限切れ)・`withdrawn` (取り下げ)）, then the Change Proposal Viewer shall 承認の操作と Proposal 作成者だけの操作を表示しない。
11. If 見る人が承認できる人でない場合（Proposal 作成者でも Proposal 承認者でもない場合、読み取り専用ユーザーである場合、またはログインしていない場合）, then the Change Proposal Viewer shall 承認の操作と Proposal 作成者だけの操作を表示しない。
12. If 見る人が Proposal 作成者でない Proposal 承認者である場合, then the Change Proposal Viewer shall Proposal 作成者だけの操作を表示しない。

### Requirement 3: 操作の結果の表示

**Objective:** Proposal 作成者または Proposal 承認者として、詳細ページで行った承認・スキップ・破棄がどうなったかを、その場で知りたい。適用されなかったものをどうするか続けて判断するため。

#### Acceptance Criteria
1. When 承認・スキップ・破棄の結果が返った場合, the Change Proposal Viewer shall 詳細ページの表示（Change オペレーションごとの状態と理由、全体の状態、Proposal 作成者にはさらに Proposal のライフサイクルと適用率、適用されなかった Change オペレーションの一覧）を、core が返した新しい状態に更新する。
2. When 承認の結果、Change オペレーションが適用された場合, the Change Proposal Viewer shall Recent Changes とページの作者表示の印を、新しい状態で表示し直す。
3. When 承認の結果、共同編集中のページだったために Change オペレーションが `pending` (適用待ち) のまま残った場合, the Change Proposal Viewer shall その理由を表示し、承認できる人がもう一度承認できるようにする。
4. When Proposal 承認者の承認の結果、Proposal 作成者の権限が足りないなどの理由で Change オペレーションが適用されなかった場合, the Change Proposal Viewer shall core が返した状態と理由を表示する。
5. If `change-proposal-core` が承認・スキップ・破棄を断った場合（ほかの画面やほかの人の操作、期限切れで、すでに `open` (進行中) でなくなっていた場合を含む）, then the Change Proposal Viewer shall 断られた理由を表示し、詳細ページの表示を core の今の状態に合わせる。
6. If 承認・スキップ・破棄を求めたときに、core の応答を受け取れなかった場合（通信の失敗、途中のプロキシの時間切れなど。core では操作が済んでいることがある）, then the Change Proposal Viewer shall 結果を確認できなかったことを表示し、詳細ページの表示を core の今の状態に合わせる。今の状態も取れない場合は、前の表示を残す。
7. If 「戻せるものを全部戻す」（viewer の要件 3）で取り消しを求めたときに、core の応答を受け取れなかった場合（core では取り消しが続いているか、済んでいることがある）, then the Change Proposal Viewer shall 結果を確認できなかったことと、もう一度行う前に今の状態を確かめることを表示し、詳細ページの表示、Recent Changes、ページの作者表示の印を core の今の状態に合わせる。今の状態も取れない場合は、前の表示を残す。core が断った場合（「見つからない」を含む）は、viewer の要件 3.6 のこれまでの振る舞いと同じく、表示を変えずに、取り消せなかったことを表示する。

### Requirement 4: ページごとの通知設定の切り替え

**Objective:** Proposal 作成者として、詳細ページで承認する前に、適用でページごとの通知を出すかを決めたい。適用の前に決めることを、承認と同じ画面で決められるようにするため。

#### Acceptance Criteria
1. While Proposal のライフサイクルが `open` (進行中) で、core が返した管理者の設定でページごとの通知が有効である場合, the Change Proposal Viewer shall 承認できる人である Proposal 作成者に、ページごとの通知設定の切り替えを、今の値とともに詳細ページに表示する。
2. When Proposal 作成者がページごとの通知設定の切り替えを変えた場合, the Change Proposal Viewer shall core に通知設定の変更を求め、その値がこれから適用する Change オペレーションにだけ使われることを表示し、表示を core の今の状態に合わせる。
3. While ページごとの通知設定の変更の結果を待っている間, the Change Proposal Viewer shall 同じ Change Proposal の承認の操作、Proposal 作成者だけの操作、切り替えを押せないようにする。
4. If core が通知設定の変更を断った場合, then the Change Proposal Viewer shall 変えられなかったことと理由を表示し、表示を core の今の状態に合わせる。core の応答を受け取れなかった場合は、要件 3.6 と同じく扱う。
5. If Proposal のライフサイクルが `open` (進行中) でない場合、管理者の設定でページごとの通知が無効である場合、または見る人が承認できる人である Proposal 作成者でない場合, then the Change Proposal Viewer shall 切り替えを表示しない。viewer の要件 11.6 の値の表示は、これまでどおり続ける。

### Requirement 5: 全体にかかわる約束

**Objective:** Proposal 作成者または Proposal 承認者として、どの作成元から作った Change Proposal でも、詳細ページで同じように操作したい。また、自分の言語で操作したい。

#### Acceptance Criteria
1. The Change Proposal Viewer shall 承認の操作、Proposal 作成者だけの操作、ページごとの通知設定の切り替え、承認できる Change オペレーションの差分の表示の振る舞いを、Proposal 作成元の種類（AI チャット・Vault・MCP・取り消し）によって変えない。
2. The Change Proposal Viewer shall 承認の操作、Proposal 作成者だけの操作、切り替えを、Proposal 作成元の spec が宣言する Proposal 作成者向けの操作（viewer の要件 13.1）とは別に、Proposal 作成元の宣言にかかわらず表示する。
3. The Change Proposal Viewer shall 見る人が承認できる人かどうか、Proposal 作成者か Proposal 承認者かを、`change-proposal-core` が返した見る人の役割とログインの状態、読み取り専用ユーザーかどうかだけで決め、Proposal 承認者の指定を自分では調べない。
4. The Change Proposal Viewer shall 本 spec で新しく足す文言を、GROWI が対応する 5 言語（英語・日本語・中国語・フランス語・韓国語）すべてで表示する。
5. The Change Proposal Viewer shall 詳細ページを開いた時点、または操作の結果を受け取った時点で core が返した状態を表示し、ほかの画面やほかの人の操作を開いている詳細ページへすぐには映さない。
6. Where 見る人が Proposal 作成者ではなく、ログインしていて読み取り専用ユーザーでなく、見る人に返った Change オペレーションに状態が `applied` (適用済み)・`reverted` (取り消し済み)・`revert-refused` (取り消し不可) のものが 1 つ以上ある場合, the Change Proposal Viewer shall 詳細ページに「Proposal 作成者に取り消しを依頼」の操作を、それらの Change オペレーションの状態や戻せるかどうかにかかわらず表示する。見る人に返った Change オペレーションが `pending` (適用待ち) のものだけの場合（まだ何も適用されていない Change Proposal を Proposal 承認者が見る場合）は表示しない。
