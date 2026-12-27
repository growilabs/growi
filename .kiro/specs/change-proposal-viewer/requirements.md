# Requirements Document

## Project Description (Input)

AI や外部の仕組みが Change Proposal で多くのページを書き換えたとき、Proposal 作成者以外には、それが 1 つのまとまった変更だと分からない（詳細は [brief.md](./brief.md)、umbrella の判断は [../change-proposal/roadmap.md](../change-proposal/roadmap.md) と [../change-proposal/research.md](../change-proposal/research.md)）。

### (a) 誰が困っているか
- 同じ wiki を使う他のユーザー。AI などがまとめて書き換えた変更に気付いても、それが 1 つのまとまりだと分からず、「全部戻してほしい」と判断することも、実際に戻すこともできない。
- Proposal 作成者。自分が頼んだ変更が、どのページにどう適用されたかを後から 1 か所で確かめられない。

### (b) 現状
- Recent Changes とページ履歴では、Change Proposal で作られた更新も、同じ人の別々の更新として並ぶだけで、見分けられない。
- ページ履歴に、古い版に戻す操作は無い。
- `change-proposal-core` は、Change Proposal の取得・一覧・取り消しの API と、どのリビジョンがどの Change Proposal で作られたかの記録、受け取る人ごとに中身を絞ったアプリ内通知のデータを用意する。しかし、それを表示する画面は無い。

### (c) どう変えたいか
- 適用済みの Change Proposal を、他のユーザーも 1 つの単位として認識できるようにする。
- 1 ページを読んでいる人が、同じ Change Proposal で変わった他のページに気付けるようにする。
- 他のユーザーが、自分が見られるページの分の Change オペレーションを戻せるようにし、全部は戻せないときは Proposal 作成者に取り消しを依頼できるようにする。
- これらの画面から、見る人が閲覧できないページの存在が分からないようにする。

## Introduction

この文書は、適用された Change Proposal を画面に表示する部分の要件を定める。対象は、詳細ページ、Change Proposal の一覧、ページ履歴・Recent Changes・ページの作者表示に付ける印、画面からの取り消し、Proposal 作成者に取り消しを依頼する通知、まとめたアプリ内通知の表示である。データ・判定・取り消しの実行は `change-proposal-core` が持ち、本 spec はその結果を表示する。

### 本要件で使う言い方

`change-proposal-core` の要件の「本要件で使う言い方」と同じ語を使う（Change Proposal（短く Proposal とも書く）、Change オペレーション、編集・新規作成・移動、元のリビジョン、Proposal 作成者、Proposal 作成元、適用、取り消し、取り消し対象 Proposal、取り消した人、閲覧できるページ、Change オペレーションの 7 つの状態）。「見る人」は、画面を表示しているユーザー（core の要件の「Proposal を取得するユーザー」）を指す。本 spec で足す言い方は次のとおり。

- **詳細ページ**: 1 件の Change Proposal の中身を表示する画面。
- **見える Change オペレーション**: `change-proposal-core` が、見る人に返した Change オペレーション（core の要件の「そのユーザーに返す Change オペレーション」）。決まりは次のとおり。
  - Proposal 作成者には、閲覧できるページに対する Change オペレーション、まだページが無い新規作成の Change オペレーション、対象のページが完全に削除されてもう無い Change オペレーションが返る。
  - Proposal 作成者以外には、閲覧できるページ（リンクを知る人だけが見られるページを除く）に対する Change オペレーションのうち、状態が `applied` (適用済み)・`reverted` (取り消し済み)・`revert-refused` (取り消し不可) のどれかである Change オペレーションだけが返る。`pending` (適用待ち)・`failed` (適用失敗)・`stale` (見送り)・`skipped` (スキップ) の Change オペレーションは返らない。そのため Proposal 作成者以外には、全体の状態が `pending` (適用待ち) や `partially-applied` (一部を適用) と表示されることは無い。
  - 対象のページがもう無い Change オペレーションは、Proposal 作成者のほかに、取り消しの相手にも返る（状態が `applied` (適用済み)・`reverted` (取り消し済み)・`revert-refused` (取り消し不可) のものだけ）。取り消しの相手は、取り消し対象 Proposal の Change オペレーションではその Change オペレーションを取り消した人、取り消しの Change Proposal の Change オペレーションでは取り消し対象 Proposal の作成者である（core の要件 9.15）。ほかの人には返らない。取り消しの相手に返るのは表示のためで、取り消しの相手が「戻せるものを全部戻す」を押しても、その Change オペレーションは取り消しの対象にならない（core はその Change オペレーションに戻せるかどうかの判定を付けない）。
  - ページがもう無い Change オペレーションにも、core は Change オペレーションの記録から決めたパスを付けて返す（新規作成は作るときのパス、移動は移動先、完全な削除は取り消し対象の新規作成の Change オペレーションのパス、編集は適用した時点のページのパス。core の要件 6.7・9.16・9.17）。一覧の要約のページの一覧にも、同じパスが入る。移動の Change オペレーションには、これとは別に、移動元と移動先のパスがページの有無にかかわらず付く。core がパスを記録する前に適用した編集の Change オペレーションだけは、ページがもう無いとパスが返らない。そのような Change オペレーションは、詳細ページでも一覧でも、パスの代わりに「ページはもうありません」と表示する（core の要件の「今の制限」。一覧の要約では、パスの無いページの ID だけの項目として返る）。
- **戻せるかどうかの判定**: 適用済みの Change オペレーションについて、その時点で取り消せるかどうかと、取り消せない理由。`change-proposal-core` が見る人ごとに決めて返す。本 spec は判定しない。
- **印**: 既存の画面の行や作者の表示の横に付ける小さな表示。「Change Proposal で作られた」ことを表す印と、「取り消しで作られた」ことを表す印の 2 種類がある。印は詳細ページへのリンクを兼ねる。
- **今の版**: ページの最新のリビジョン。古い版を表示している間も、ページの最新のリビジョンを指す。
- **頼む通知**: Proposal 作成者以外のユーザーが、Proposal 作成者に「この Change Proposal を戻してほしい」と知らせるアプリ内通知。一言を添えられる。
- **まとめた通知**: `change-proposal-core` が、適用または取り消しが終わったときに、Change Proposal ごとに 1 件だけ作るアプリ内通知。中身は受け取る人が閲覧できるページの分だけで作られている。
- **Proposal のライフサイクル・完了・適用率・`follow-up` (後続) Proposal・`rework` (見直し) Proposal・オリジナルの Proposal**: `change-proposal-core` の要件の「本要件で使う言い方」と同じ。Proposal のライフサイクルと適用率は、core が Proposal 作成者にだけ返す。
- **つながり**: ある Change Proposal と、それをオリジナルの Proposal とする `follow-up` (後続)・`rework` (見直し) の Change Proposal との関係。core が見る人ごとに絞って返す。
- **ページごとの通知・ページごとの通知設定**: `change-proposal-core` の要件の「本要件で使う言い方」と同じ。core は、指定と、管理者がページごとの通知を有効にしているかを、Proposal 作成者にだけ返す。
- **適用されなかった Change オペレーション**: 状態が `stale` (見送り)・`failed` (適用失敗)・`skipped` (スキップ) の Change オペレーションのうち、Proposal 作成者がスキップすることを選んだ Change オペレーションを除いたもの（core の画面の共通の部品が決める）。
- **Proposal 作成者向けの操作**: Proposal 作成元の spec が、Proposal 作成者のために詳細ページに置く操作（AI チャットでは「後続 Change Proposal を作る」「AI に見直してもらう」）。Change Proposal 全体に置くものと、Change オペレーションごとに置くものがある。

## Boundary Context

- **In scope**:
  - 詳細ページと、Change Proposal の一覧（自分が Proposal 作成者であるもの、自分が見られるページを含む適用済みのもの）
  - ページ履歴・Recent Changes・ページの作者表示への印
  - 詳細ページの「戻せるものを全部戻す」ボタンと、その結果の表示
  - 頼む通知の送信と、その通知の表示
  - まとめた通知の表示
  - Proposal 作成者への完了と適用率の表示、ページごとの通知設定の表示、つながりの表示、適用されなかった Change オペレーションの一覧、Proposal 作成元の spec が宣言した Proposal 作成者向けの操作の置き場所
  - 新しく足す文言の 5 言語（英語・日本語・中国語・フランス語・韓国語）の翻訳
- **Out of scope**:
  - 戻せるかどうかの判定、取り消しの実行、見る人ごとの絞り込みの判定、まとめた通知の中身を作ること（`change-proposal-core`）
  - Change オペレーションの種類・Change オペレーションの状態・全体の状態・理由・戻せない理由を表す言葉とその 5 言語の翻訳、差分の表示の設定と見た目（`change-proposal-core` が画面の共通の部品として用意し、本 spec はそれを使う）
  - チャット画面での Change Proposal の表示・承認・作り直し、AI が書いた要約と会話の保存（`change-proposal-ai-agent`）
  - `follow-up` (後続)・`rework` (見直し) を頼む操作の中身（Proposal 作成元の spec。AI チャットでは `change-proposal-ai-agent`）。Proposal 作成元が Vault・MCP のときの Proposal 作成者向けの操作（将来）
  - Proposal のライフサイクル・適用率・つながりを決めること（`change-proposal-core`）
  - `open` (進行中) の Change Proposal の承認・スキップ・破棄の操作と、ページごとの通知設定を変える操作（詳細ページには置かない。承認を行う、Proposal 作成元の画面が持つ。AI チャットでは `change-proposal-ai-agent` のチャット画面）
  - Recent Changes を Change Proposal 単位でまとめ直すこと
  - `pending` (適用待ち) の Change オペレーションと、全体の状態の `pending` (適用待ち) を Proposal 作成者以外に見せること
  - Change Proposal へのコメントや話し合い
  - ページ履歴の一般的な「この版に戻す」ボタン
- **Adjacent expectations**:
  - `change-proposal-core` は、見る人ごとに絞った Change Proposal の中身、戻せるかどうかの判定、リビジョンの印、受け取る人ごとのまとめた通知を、本 spec が使う前に用意している。本 spec はその結果をそのまま表示し、絞り込みや判定をやり直さない。
  - `change-proposal-core` のまとめた通知は、本 spec の通知の表示と同じ版で出す。片方だけが出ると、未読の印だけが出て、開いても何も表示されない通知が生まれる。
  - AI が書いた要約と会話は `change-proposal-ai-agent` が保存し、Proposal 作成者にだけ返す。本 spec は、Proposal 作成者が見るときにだけ、その内容を表示する場所を詳細ページに用意する。
  - 閲覧できるかどうかの判定には、GROWI の既存の閲覧の判定を使う。本 spec は新しい判定の規則を作らない。

## Requirements

### Requirement 1: 詳細ページ

**Objective:** 適用された変更に気付いたユーザーとして、Change Proposal を 1 つのまとまりとして確かめたい。誰が、どこから、いつ、何を変えたかを 1 か所で知るため。

#### Acceptance Criteria
1. When 見る人が詳細ページを開いた場合, the Change Proposal Viewer shall Proposal 作成者、Proposal 作成元、モデル名（記録されている場合）、作成日時、適用日時、全体の状態を表示する。
2. The Change Proposal Viewer shall Proposal 作成元を「AI チャット」「Vault」「MCP」「取り消し」のいずれかの言葉で表示する。
3. If 指定された Change Proposal が存在しない場合、または見る人が Proposal 作成者でなく、見える Change オペレーションが 1 つも無い場合（`change-proposal-core` が「見つからない」を返す場合）, then the Change Proposal Viewer shall どの場合も同じ「見つからない」表示にする。
4. The Change Proposal Viewer shall 詳細ページに、Change オペレーションの件数（見える Change オペレーションの件数も、全体の件数も）と、見えない Change オペレーションがほかにあることを示す表示を出さない。
5. When Proposal 作成者以外が詳細ページを開いた場合, the Change Proposal Viewer shall 適用日時として、見える Change オペレーションのうちいちばん新しい適用日時（`change-proposal-core` が見る人ごとに決めて返す値）を表示する。
6. Where Change Proposal の Proposal 作成元が「取り消し」である場合, the Change Proposal Viewer shall 取り消し対象 Proposal の詳細ページへのリンクを表示する。
7. Where 見る人が Proposal 作成者で、Proposal 作成元の spec が Proposal 作成者向けの内容（AI が書いた要約や会話など）を用意している場合, the Change Proposal Viewer shall その内容を詳細ページに表示する。
8. If 見る人が Proposal 作成者でない場合, then the Change Proposal Viewer shall Proposal 作成者向けの内容を表示せず、Proposal 作成者向けの内容があるかどうかも表示しない。
9. If ログインしていない人が詳細ページを開いた場合, then the Change Proposal Viewer shall 詳細ページを表示せず、ログインを求める。

### Requirement 2: Change オペレーションごとの表示

**Objective:** 詳細ページを見るユーザーとして、Change オペレーションごとに、どのページがどう変わり、いまどうなっているかを知りたい。戻すかどうかを判断するため。

#### Acceptance Criteria
1. The Change Proposal Viewer shall 見える Change オペレーションごとに、Change オペレーションの種類（編集・新規作成・移動・完全な削除）、対象のページのパス、Change オペレーションの状態を表示する。
2. When 見る人が適用でリビジョンが作られた編集の Change オペレーションの差分を開いた場合, the Change Proposal Viewer shall 元のリビジョンと適用で作られたリビジョンの差分を、ページ履歴の差分と同じ見た目で表示する。
3. When 見る人が適用でページが作られた新規作成の Change オペレーションの差分を開いた場合, the Change Proposal Viewer shall 空の本文と作られたリビジョンの差分を、ページ履歴の差分と同じ見た目で表示する。
4. The Change Proposal Viewer shall 移動の Change オペレーションについて、移動元のパスと移動先のパスを表示する。
5. The Change Proposal Viewer shall パスを常に wiki のページのパスで表示し、Vault がファイル名に付ける接尾辞（`__hash8` や `_orphaned/` など）を表示しない。
6. When Change オペレーションの状態が `pending` (適用待ち)・`failed` (適用失敗)・`stale` (見送り)・`skipped` (スキップ)・`revert-refused` (取り消し不可) のいずれかである場合, the Change Proposal Viewer shall その理由を言葉で表示する。
7. When `change-proposal-core` が Change オペレーションに戻せるかどうかの判定を返した場合, the Change Proposal Viewer shall その判定を、「戻せる」または戻せない理由（他の人が編集したため戻せない、など）の言葉で表示する。core が判定を返さない Change オペレーション（`applied` (適用済み) でも `revert-refused` (取り消し不可) でもない Change オペレーションと、見る人が書き込みを求められない場合（有効なユーザーでない、または読み取り専用ユーザー）のすべての Change オペレーション）には、戻せるかどうかについて何も表示しない。
8. The Change Proposal Viewer shall 戻せるかどうかを自分では判定せず、`change-proposal-core` が返した判定だけを表示する。
9. When Change オペレーションが `reverted` (取り消し済み) である場合, the Change Proposal Viewer shall その Change オペレーションを取り消した Change Proposal の詳細ページへのリンクを表示する。
10. If 見る人が Proposal 作成者でない場合, then the Change Proposal Viewer shall Change オペレーションの並び順の番号を表示しない。
11. If ある Change オペレーションの差分を取得できなかった場合（対象のページが削除されたか閲覧できず、core がページを返さない場合を含む）, then the Change Proposal Viewer shall その Change オペレーションの差分の部分にだけ「表示できない」と表示し、他の Change オペレーションと詳細ページの表示を続ける。
12. While Change オペレーションがまだ適用されていない場合（Proposal 作成者にだけ返る Change オペレーション）, the Change Proposal Viewer shall 状態と理由だけを表示し、差分と承認の操作を表示しない。

### Requirement 3: 画面からの取り消し

**Objective:** Proposal 作成者と、適用された変更に気付いた他のユーザーとして、自分が見られるページの分の Change オペレーションを、1 回の操作で戻したい。1 ページずつ手で直さずに済ませるため。

#### Acceptance Criteria
1. Where 「戻せる」と判定された見える Change オペレーションが 1 つ以上あり、見る人がログインしていて読み取り専用ユーザーでない場合, the Change Proposal Viewer shall 「戻せるものを全部戻す」ボタンを表示する。
2. When 見る人が「戻せるものを全部戻す」ボタンを押した場合, the Change Proposal Viewer shall 戻す対象のページのパスを並べて確認を求め、見る人が確定したときだけ取り消しを求める。
3. The Change Proposal Viewer shall 取り消しの対象を、ボタンを押した時点で「戻せる」と表示されていた Change オペレーションだけにする。
4. When 取り消しの結果が返った場合, the Change Proposal Viewer shall 対象にした Change オペレーションごとに、取り消したこと、断られた理由、または共同編集中のページだったために見送ったことを表示し、詳細ページの表示を新しい状態に更新する。
5. When 取り消しの結果が返った場合, the Change Proposal Viewer shall Recent Changes とページの作者表示の印を、新しい状態で表示し直す。
6. If 取り消しを求めたときに通信に失敗した場合、または「見つからない」が返った場合, then the Change Proposal Viewer shall 詳細ページの表示を変えずに、取り消せなかったことを表示する。
7. If 見る人が読み取り専用ユーザーである場合、またはログインしていない場合, then the Change Proposal Viewer shall 「戻せるものを全部戻す」ボタンを表示しない。
8. The Change Proposal Viewer shall 見えない Change オペレーションがほかにあることを理由に、ボタンを隠したり取り消しを止めたりしない。
9. While 取り消しを求めた Change オペレーションの結果がまだ決まっていない場合（`change-proposal-core` が取り消しの Change Proposal を作ったが、取り消しの結果にその Change オペレーションが入っていない場合）, the Change Proposal Viewer shall 取り消しを求めたすべての Change オペレーションを、確認のときに並べたパスとともに表示し、結果の決まっていない Change オペレーションを「処理中」と表示する。
10. While 「処理中」の Change オペレーションが残っている場合, the Change Proposal Viewer shall 決まった間隔で取り消しの状態を自動で取り直し、すべての Change オペレーションの結果が決まったら 3.4 と同じ結果の表示と表示の更新を行う。取り直した状態から、その Change オペレーションが取り消しの対象に入っていないと分かったとき、または core が取り消しの Change Proposal を作らなかったのに結果にその Change オペレーションが無いときは、「処理中」にせず、取り消しの対象にならなかったと表示する。決まった時間を過ぎても決まらない Change オペレーションが残るときは、取り直すのをやめ、「処理はサーバーで続いているので、しばらくしてから再読み込みしてほしい」ことを表示する。
11. When 取り消しのあとに詳細ページを取り直した場合, the Change Proposal Viewer shall 取り消した Change オペレーションを、対象のページが完全に削除された場合も、`reverted` (取り消し済み) として core が返したパスとともに表示し続ける。

### Requirement 4: Proposal 作成者に取り消しを依頼する

**Objective:** Proposal 作成者以外のユーザーとして、自分では戻しきれない変更を、Proposal 作成者に戻すよう頼みたい。自分が見られないページの分も含めて、Proposal 作成者に全体を戻してもらうため。

#### Acceptance Criteria
1. Where 見る人が Proposal 作成者ではなく、ログインしていて読み取り専用ユーザーでない場合, the Change Proposal Viewer shall 詳細ページに「Proposal 作成者に取り消しを依頼」の操作を、Change オペレーションの状態や戻せるかどうかにかかわらず表示する。
2. When 見る人が「Proposal 作成者に取り消しを依頼」から依頼を送った場合, the Change Proposal Viewer shall 一言（入れなくてもよい）を添えた頼む通知を、Proposal 作成者に 1 件送る。
3. If 一言が決まった文字数を超える場合, then the Change Proposal Viewer shall 頼む通知を送らず、文字数を超えていることを表示する。
4. If 同じ人が同じ Change Proposal について、決まった時間の中ですでに頼む通知を送っている場合, then the Change Proposal Viewer shall 新しい頼む通知を送らず、すでに送ったことを表示する。
5. If 送ろうとした人が Proposal 作成者自身である場合, then the Change Proposal Viewer shall 頼む通知を送らない。
6. If 送ろうとした人が、その Change Proposal の詳細ページを見られない場合（要件 1.3 で「見つからない」になる場合）, then the Change Proposal Viewer shall 頼む通知を送らず、Change Proposal が存在しない場合と同じ応答を返す。
7. If Proposal 作成者がすでに有効なユーザーでない場合, then the Change Proposal Viewer shall 頼む通知を送らず、送れないことを表示する。
8. The Change Proposal Viewer shall 頼む通知を送るかどうかと応答の内容を、送る人が見られない Change オペレーションの状態によって変えない。
9. The Change Proposal Viewer shall 頼む通知の中身を、送った人、添えた一言、Change Proposal の詳細ページへのリンクだけにする。
10. When 頼む通知を送った場合, the Change Proposal Viewer shall 監査ログの設定にかかわらず、送った人を操作者とする新しい種類の activity を記録する。
11. If 読み取り専用ユーザーまたはログインしていない人が頼む通知を送ろうとした場合, then the Change Proposal Viewer shall それを受け付けない。

### Requirement 5: ページ履歴の印

**Objective:** ページ履歴を見るユーザーとして、どの版が Change Proposal で作られたかを見分けたい。同じ Change Proposal で変わった他のページに気付き、詳細を確かめるため。

#### Acceptance Criteria
1. When ページ履歴を表示した場合, the Change Proposal Viewer shall Change Proposal で作られたリビジョンの行に、「Change Proposal で作られた」印と、その詳細ページへのリンクを表示する。
2. When ページ履歴を表示した場合, the Change Proposal Viewer shall 取り消しで作られたリビジョンの行に、「取り消し」の印と、その取り消しの Change Proposal の詳細ページへのリンクを表示する。
3. The Change Proposal Viewer shall 印を、`change-proposal-core` が見る人に返したリビジョンの印の分だけ表示し、それ以外のリビジョンには付けない。
4. When ページ履歴の続きを読み込んだ場合, the Change Proposal Viewer shall 読み込んだリビジョンにも同じように印を付ける。
5. If 印の取得に失敗した場合、または時間がかかっている場合, then the Change Proposal Viewer shall ページ履歴の表示と操作を止めずに、印だけを表示しない。

### Requirement 6: Recent Changes の印と一覧への入口（アカウントメニュー）

**Objective:** Recent Changes を見るユーザーとして、どのページが Change Proposal で更新されたかを一覧の中で見分けたい。まとめて書き換えられたことに気付くため。

#### Acceptance Criteria
1. When Recent Changes を表示した場合, the Change Proposal Viewer shall 今の版が Change Proposal で作られたページの行に「Change Proposal で作られた」印を、今の版が取り消しで作られたページの行に「取り消し」の印を、それぞれ詳細ページへのリンクとして表示する。
2. The Change Proposal Viewer shall 印を、見る人が実際に閲覧できるページの行にだけ付け、一覧の表示の方針によってタイトルだけが表示されている行には付けない。
3. When 人がページを保存して今の版が人の保存で作られたものになった場合, the Change Proposal Viewer shall そのページの行の印を表示しない。
4. The Change Proposal Viewer shall Recent Changes の一覧の並び順、表示する行、続きの読み込みの振る舞いを変えない。
5. The Change Proposal Viewer shall 印を調べ終わるのを待たずに一覧の行を表示し、印は調べ終わった行から後で付ける。
6. If 印の取得に失敗した場合, then the Change Proposal Viewer shall 一覧の行をそのまま表示し、印だけを表示しない。
7. Where 書き込み機能が管理者によって有効にされている場合, the Change Proposal Viewer shall ログイン中のユーザーのアカウントメニュー（サイドバーのユーザーアイコンを押して開くメニュー）に、Change Proposal の一覧へ移るリンクを表示する。Recent Changes の見出しにはこのリンクを置かない。

### Requirement 7: ページの作者表示の印

**Objective:** ページを読んでいるユーザーとして、いま読んでいる内容が Change Proposal で書かれたものかを知りたい。同じ Change Proposal で変わった他のページに気付くため。

#### Acceptance Criteria
1. When ページを表示し、今の版が Change Proposal で作られたものである場合, the Change Proposal Viewer shall ページの最後に更新した人の表示の横に「Change Proposal で作られた」印を、詳細ページへのリンクとして表示する。
2. When ページを表示し、今の版が取り消しで作られたものである場合, the Change Proposal Viewer shall 最後に更新した人の表示の横に「取り消し」の印を、その取り消しの Change Proposal の詳細ページへのリンクとして表示する。
3. While 見る人がページの古い版を表示している場合, the Change Proposal Viewer shall 表示している版ではなく今の版にもとづいて印を決める。
4. The Change Proposal Viewer shall 印を調べ終わるのを待たずにページの本文を表示し、印の取得に失敗したときは印だけを表示しない。

### Requirement 8: Change Proposal の一覧

**Objective:** ユーザーとして、自分が Proposal 作成者である Change Proposal と、自分が見られるページを含む適用済みの Change Proposal を一覧で見たい。過去のまとまった変更を後から探して確かめるため。

#### Acceptance Criteria
1. When 見る人が自分の Change Proposal の一覧を開いた場合, the Change Proposal Viewer shall 自分が Proposal 作成者である Change Proposal を新しい順に表示し、続きを読み込めるようにする。
2. When 見る人が適用済みの Change Proposal の一覧を開いた場合, the Change Proposal Viewer shall 見る人が閲覧できるページを含む適用済みの Change Proposal を新しい順に表示し、続きを読み込めるようにする。
3. The Change Proposal Viewer shall 一覧の各項目に、Proposal 作成者、Proposal 作成元、モデル名（記録されている場合）、日時、全体の状態、見る人が見られるページのパスを表示し、詳細ページへのリンクにする。
4. The Change Proposal Viewer shall 一覧に、全体の件数、ページ数、各項目の Change オペレーションの件数を表示しない。
5. When 続きを読み込んで表示できる項目が 1 件も無かったが、さらに続きがある場合, the Change Proposal Viewer shall 「これ以上無い」とは表示せず、続きを読み込めるようにする。
6. If 一覧の取得に失敗した場合, then the Change Proposal Viewer shall それまでに表示した項目を残したまま、取得できなかったことを表示する。
7. If ログインしていない人が一覧を開いた場合, then the Change Proposal Viewer shall 一覧を表示せず、ログインを求める。

### Requirement 9: アプリ内通知の表示

**Objective:** 通知を受け取るユーザーとして、まとめて書き換えられたことや、取り消しを頼まれたことを、1 件の分かりやすい通知で知りたい。詳細ページへすぐ移って確かめるため。

#### Acceptance Criteria
1. When まとめた通知が適用についてのものである場合, the Change Proposal Viewer shall Proposal 作成者と、通知の中身にあるページのパスを表示し、その Change Proposal の詳細ページへのリンクにする。
2. When まとめた通知が取り消しについてのものである場合, the Change Proposal Viewer shall 取り消した人と、通知の中身にあるページのパスを表示し、通知の中身が指す Change Proposal の詳細ページへのリンクにする。通知の中身が指すのは、ふつうは取り消しの Change Proposal だが、取り消し対象 Proposal の作成者が受け取った通知では、取り消し対象 Proposal である（core の要件 7.8）。
3. When 頼む通知を表示する場合, the Change Proposal Viewer shall 送った人と添えられた一言を表示し、その Change Proposal の詳細ページへのリンクにする。
4. The Change Proposal Viewer shall 添えられた一言を、書式や HTML として解釈せず、文字のまま表示する。
5. The Change Proposal Viewer shall 通知に、通知の中身にあるページ以外のページのパスと、Change オペレーションやページの件数を表示しない。
6. If 通知の中身を読み取れない場合, then the Change Proposal Viewer shall その通知だけを表示せず、ほかの通知の一覧の表示を続ける。
7. When 受け取った人が通知を開いた場合, the Change Proposal Viewer shall 既存の通知と同じように既読にする。
8. The Change Proposal Viewer shall サイドバーの通知、通知の一覧ページ、管理画面のどこでも、通知の文言を受け取った人の言語で表示する。

### Requirement 10: 全体にかかわる約束

**Objective:** wiki を使うすべてのユーザーとして、Change Proposal の画面から、自分が閲覧できないページの存在を知らされたくない（ただし、ページがもう無い Change オペレーションを、Proposal 作成者と取り消しの相手に表示する場合は除く）。また、自分の言語で画面を使いたい。

#### Acceptance Criteria
1. The Change Proposal Viewer shall 本 spec で足す画面・印・通知・エラーのどこにも、見る人が閲覧できないページのパス、タイトル、件数、「ほかにある」こと、存在しない場合との違いを表示しない。ただし、ページがもう無い Change オペレーションを、Proposal 作成者と取り消しの相手に表示する場合（3.11、core の要件 9.15・9.17）は除く。完全に削除されたページは誰も閲覧できないが、この 2 人にはその Change オペレーションとパスを表示する。
2. If ログインしていない人、または共有リンクでページを見ている人がページ履歴・Recent Changes・ページを表示した場合, then the Change Proposal Viewer shall 印を表示せず、印のための問い合わせもしない。
3. Where 見る人が読み取り専用ユーザーである場合, the Change Proposal Viewer shall 詳細ページ・一覧・印は表示し、取り消しと頼む通知の操作は表示しない。
4. The Change Proposal Viewer shall 新しく足す文言を、GROWI が対応する 5 言語（英語・日本語・中国語・フランス語・韓国語）すべてで表示する。
5. The Change Proposal Viewer shall Proposal 作成元の種類（AI チャット・Vault・MCP・取り消し）によって、詳細ページ・一覧・印・通知の振る舞いを変えない。ただし、Proposal 作成者向けの内容（1.7）と Proposal 作成者向けの操作（13.1）の有無は、Proposal 作成元の spec の宣言によって変わる。
6. Where 書き込み機能が管理者によって無効にされている場合, the Change Proposal Viewer shall ページ履歴・Recent Changes・ページの作者表示で、印を表示せず、印のための問い合わせもしない。詳細ページ・一覧・通知は、書き込み機能の設定にかかわらず表示する。書き込み機能を使っていない wiki で、ページを表示するたびの問い合わせを増やさないためである。

### Requirement 11: 完了と適用率の表示

**Objective:** Proposal 作成者として、自分の Change Proposal が終わったかどうかと、頼んだ変更のうちどれだけが適用されたかを、詳細ページと一覧で知りたい。残りをどうするか決めるため。

#### Acceptance Criteria
1. Where 見る人が Proposal 作成者で、その Proposal のライフサイクルが `settled` (完了) である場合, the Change Proposal Viewer shall 詳細ページと一覧の項目に「完了（適用率 N%）」を表示する。N は core が返した適用率の割合を切り捨てた整数にする。
2. If 適用率の分母が 0 の場合（すべての Change オペレーションを Proposal 作成者がスキップした場合）、または core が適用率を返さない場合（取り消しの Change Proposal）, then the Change Proposal Viewer shall 割合を出さずに「完了」だけを表示する。
3. Where 見る人が Proposal 作成者で、Proposal のライフサイクルが `discarded` (破棄)・`expired` (期限切れ)・`withdrawn` (取り下げ) のいずれかである場合, the Change Proposal Viewer shall その Proposal のライフサイクルを言葉で表示する。`discarded` (破棄) は「残りを適用せずに閉じた」と表示する。
4. If 見る人が Proposal 作成者でない場合, then the Change Proposal Viewer shall Proposal のライフサイクルと適用率を表示しない。
5. The Change Proposal Viewer shall 状態が `stale` (見送り) の Change オペレーションを、core の画面の共通の部品の言葉（「見送り（ページが先に変わっていた）」）で表示し、対応が要る誤りの見た目では表示しない。
6. Where 見る人が Proposal 作成者で、core が返した管理者の設定でページごとの通知が有効である場合, the Change Proposal Viewer shall 詳細ページに、その Change Proposal のページごとの通知設定（出す・出さない）を表示する。管理者の設定が無効のときと、見る人が Proposal 作成者でないときは表示しない。
7. The Change Proposal Viewer shall 詳細ページに、ページごとの通知設定を変える操作を置かない。

### Requirement 12: つながりの表示

**Objective:** 詳細ページを見るユーザーとして、ある変更が、どの Change Proposal から続いたものか、その後どの Change Proposal で作り直されたり見直されたりしたかをたどりたい。

#### Acceptance Criteria
1. When core が Change オペレーションに `follow-up` (後続)・`rework` (見直し) の Change Proposal を返した場合, the Change Proposal Viewer shall その Change オペレーションの表示に「後続: #ID」「見直し: #ID」を、それぞれの詳細ページへのリンクとして表示する。
2. When core が詳細ページの Change Proposal にオリジナルの Proposal を返した場合, the Change Proposal Viewer shall 詳細ページの見出しに「オリジナル: #ID」を、オリジナルの Proposal の詳細ページへのリンクとして表示する。
3. The Change Proposal Viewer shall core が返したつながりだけを表示し、自分ではつながりを探さない。
4. The Change Proposal Viewer shall #ID に、core の画面の共通の部品が決める Change Proposal の短い ID（先頭の `#` を含む）をそのまま使う。

### Requirement 13: Proposal 作成者向けの操作と、適用されなかった Change オペレーションの一覧

**Objective:** Proposal 作成者として、詳細ページで、適用されなかった Change オペレーションを確かめ、Proposal 作成元が用意している方法（AI チャットでは `follow-up` (後続) や `rework` (見直し) の依頼）で続きを頼みたい。viewer は Proposal 作成元ごとの振る舞いを持たずに、それを表示したい。

#### Acceptance Criteria
1. Where 見る人が Proposal 作成者で、Proposal 作成元の spec がその Proposal 作成元の Proposal 作成者向けの操作（Change Proposal 全体に置くもの、Change オペレーションごとに置くもの）を宣言している場合, the Change Proposal Viewer shall 詳細ページの決まった場所に、宣言された部品を表示する。
2. The Change Proposal Viewer shall 詳細ページで Proposal 作成元の種類によって分岐せず、Proposal 作成元から部品を引く宣言の表だけを使う。
3. Where 見る人が Proposal 作成者で、適用されなかった Change オペレーションがある場合, the Change Proposal Viewer shall Proposal 作成元の種類にかかわらず、その Change オペレーションのパスと状態の一覧を詳細ページに表示する。
4. If 見る人が Proposal 作成者でない場合, then the Change Proposal Viewer shall Proposal 作成者向けの操作の部品を読み込まず、適用されなかった Change オペレーションの一覧も表示しない。
