# Requirements Document

## Project Description (Input)
`change-proposal-viewer` の amend spec。Change Proposal の詳細ページで、Proposal 作成者が、Proposal 作成元に関係なく、`pending` (適用待ち) の Change オペレーションの差分を見て、承認・スキップ・破棄できるようにする。

- **困っている人**: Change Proposal の Proposal 作成者。とくに、MCP（`change-proposal-mcp`）のように自分の画面を持たない作成元から Change Proposal を作った人。
- **今の状況**: 承認・スキップ・破棄は、Proposal を作った入口の画面（AI チャットではチャット画面の案のカード）でだけ行える。詳細ページには、どの作成元でもボタンが無く、`pending` の Change オペレーションの差分も出さない。自動適用の設定の初期値は「しない」なので、画面を持たない作成元から作った Change Proposal は、GROWI の画面からは承認できない。
- **変えたいこと**: 詳細ページに、Proposal 作成者だけが使える承認・スキップ・破棄の操作と、`pending` の差分の表示を足す。Proposal 作成元によって分岐しない。AI チャットのカードの承認はそのまま残す。

変える約束（Amend target）と、要件の段で決めることは `brief.md` にある。

## Introduction

この文書は、`change-proposal-viewer` の詳細ページに、Proposal 作成者が `open` (進行中) の Change Proposal を承認・スキップ・破棄し、ページごとの通知設定を切り替える操作を足す部分の要件を定める。承認・スキップ・破棄・通知設定の変更そのものは `change-proposal-core` が行い、本 spec は詳細ページからそれを求め、結果を表示する。

言い方は `change-proposal-viewer` の要件の「本要件で使う言い方」と同じものを使う（詳細ページ、見える Change オペレーション、Proposal 作成者、Proposal 作成元、Proposal のライフサイクル、ページごとの通知設定、Proposal 作成者向けの操作など）。本 spec で足す言い方は次のとおり。

- **承認の操作**: 詳細ページに置く、ページごとの「承認」、Change オペレーションごとの「スキップ」、Change Proposal 全体の「すべて適用」と「残りを適用せずに閉じる」（破棄）の 4 つの操作。
- **操作できる Proposal 作成者**: 詳細ページを見ている人のうち、その Change Proposal の Proposal 作成者で、ログインしていて、読み取り専用ユーザーでない人。

### `change-proposal-viewer` に戻すときの対応

この spec の要件は、終わったら `change-proposal-viewer` の要件に次のように戻す（既存の番号は付け直さない）。

- 要件 1 は、viewer の要件 2.12 を置き換える。
- 要件 4 は、viewer の要件 11.7 を置き換える。
- 要件 2・3・5 は、viewer の新しい Requirement 14 として末尾に足す。
- Boundary Context の Out of scope から「`open` (進行中) の Change Proposal の承認・スキップ・破棄の操作と、ページごとの通知設定を変える操作」を外し、In scope に移す。

## Boundary Context

- **In scope**:
  - 操作できる Proposal 作成者への、`pending` (適用待ち) の Change オペレーションの差分の表示
  - 詳細ページの承認の操作と、その結果の表示
  - 詳細ページでのページごとの通知設定の切り替え
  - 新しく足す文言の 5 言語（英語・日本語・中国語・フランス語・韓国語）の翻訳
- **Out of scope**:
  - Proposal 作成者以外の Proposal 承認者が承認・却下・放棄する画面と、レビュー待ちの一覧（umbrella の roadmap.md の「残っている作業」）
  - Change Proposal の一覧の画面からの承認
  - 承認・スキップ・破棄・通知設定の変更の判定と実行（`change-proposal-core`）
  - MCP から承認する道具と、MCP の結果で詳細ページへ案内すること（`change-proposal-mcp`）
  - AI チャットのカードの承認の操作と通知設定の切り替え（`change-proposal-ai-agent`。変えずに残す）
  - ほかの画面（AI チャットのカードなど）での操作を、開いている詳細ページへすぐに映すこと
- **Adjacent expectations**:
  - `change-proposal-core` は、Proposal 作成者に `pending` (適用待ち) の Change オペレーションの変更後の本文と元のリビジョン、その元のリビジョンが今も最新かどうかを返す（core の要件 19.2。Proposal 承認者を指定しないときは Proposal 作成者だけが Proposal 承認者になる。core の要件 15.4）。本 spec はそれを表示するだけで、差分のもとになる内容を自分では作らない。
  - 承認・スキップ・破棄・通知設定の変更を受け付けるかどうか（Proposal のライフサイクル、Proposal 作成者かどうか、読み取り専用ユーザーかどうか）は `change-proposal-core` が決める（core の要件 2.10・4.4〜4.7・7.14〜7.16）。本 spec はボタンを出すかどうかを決めるが、core が断った場合はその応答に従う。
  - AI チャットのカードと詳細ページのどちらから操作しても、core の同じ操作を求めるので、結果は同じになる。

## Requirements

### Requirement 1: `pending` (適用待ち) の Change オペレーションの表示

**Objective:** Proposal 作成者として、まだ適用されていない Change オペレーションが、ページをどう変えるのかを詳細ページで確かめたい。承認してよいかを判断するため。

#### Acceptance Criteria
1. When Proposal 作成者が、`pending` (適用待ち) の編集の Change オペレーションの差分を開いた場合, the Change Proposal Viewer shall 元のリビジョンと変更後の本文の差分を、ページ履歴の差分と同じ見た目で表示する。
2. When Proposal 作成者が、`pending` (適用待ち) の新規作成の Change オペレーションの差分を開いた場合, the Change Proposal Viewer shall 空の本文と変更後の本文の差分を、ページ履歴の差分と同じ見た目で表示する。
3. When `change-proposal-core` が、`pending` (適用待ち) の Change オペレーションの元のリビジョンがもう最新でないと返した場合, the Change Proposal Viewer shall その Change オペレーションに、ページが作成のあとに変わっているので、承認しても見送り（`stale`）になることがあると表示する。
4. If `pending` (適用待ち) の Change オペレーションの差分を取得できなかった場合, then the Change Proposal Viewer shall viewer の要件 2.11 と同じく、その Change オペレーションの差分の部分にだけ「表示できない」と表示し、他の表示を続ける。
5. If 見る人が Proposal 作成者でない場合, then the Change Proposal Viewer shall `pending` (適用待ち) の Change オペレーションとその差分を表示しない（core が返さないので、viewer の要件 10.1 の約束はそのまま保たれる）。

### Requirement 2: 詳細ページの承認・スキップ・破棄

**Objective:** Proposal 作成者として、Change Proposal をどの作成元から作ったかにかかわらず、詳細ページから承認・スキップ・破棄したい。自分の画面を持たない作成元（MCP など）から作った Change Proposal も、GROWI の画面で適用できるようにするため。

#### Acceptance Criteria
1. While Proposal のライフサイクルが `open` (進行中) である場合, the Change Proposal Viewer shall 操作できる Proposal 作成者に、`pending` (適用待ち) の Change オペレーションごとに、そのページの「承認」と、その Change オペレーションの「スキップ」の操作を表示する。
2. While Proposal のライフサイクルが `open` (進行中) で、`pending` (適用待ち) の Change オペレーションが 1 つ以上ある場合, the Change Proposal Viewer shall 操作できる Proposal 作成者に、Change Proposal 全体の「すべて適用」と「残りを適用せずに閉じる」の操作を表示する。
3. When Proposal 作成者がページの「承認」を押した場合, the Change Proposal Viewer shall 確認を挟まずに、そのページの `pending` (適用待ち) の Change オペレーションの承認を求める。
4. When Proposal 作成者が Change オペレーションの「スキップ」を押した場合, the Change Proposal Viewer shall 確認を挟まずに、その Change オペレーションのスキップを求める。
5. When Proposal 作成者が「すべて適用」を押した場合, the Change Proposal Viewer shall 適用する `pending` (適用待ち) の Change オペレーションのパスを並べて確認を求め、Proposal 作成者が確定したときだけ全体の承認を求める。
6. When Proposal 作成者が「残りを適用せずに閉じる」を押した場合, the Change Proposal Viewer shall 残りの `pending` (適用待ち) の Change オペレーションを以後適用しないことを示して確認を求め、Proposal 作成者が確定したときだけ破棄を求める。
7. While 承認・スキップ・破棄の求めの結果を待っている間, the Change Proposal Viewer shall 同じ Change Proposal のほかの承認の操作と、ページごとの通知設定の切り替えを押せないようにする。
8. If Proposal のライフサイクルが `open` (進行中) でない場合（`settled` (完了)・`discarded` (破棄)・`expired` (期限切れ)・`withdrawn` (取り下げ)）, then the Change Proposal Viewer shall 承認の操作を表示しない。
9. If 見る人が Proposal 作成者でない場合、読み取り専用ユーザーである場合、またはログインしていない場合, then the Change Proposal Viewer shall 承認の操作を表示しない。

### Requirement 3: 承認の操作の結果の表示

**Objective:** Proposal 作成者として、詳細ページで行った承認・スキップ・破棄がどうなったかを、その場で知りたい。適用されなかったものをどうするか続けて判断するため。

#### Acceptance Criteria
1. When 承認・スキップ・破棄の結果が返った場合, the Change Proposal Viewer shall 詳細ページの表示（Change オペレーションごとの状態と理由、全体の状態、Proposal のライフサイクルと適用率、適用されなかった Change オペレーションの一覧）を新しい状態に更新する。
2. When 承認の結果、Change オペレーションが適用された場合, the Change Proposal Viewer shall Recent Changes とページの作者表示の印を、新しい状態で表示し直す。
3. When 承認の結果、共同編集中のページだったために Change オペレーションが `pending` (適用待ち) のまま残った場合, the Change Proposal Viewer shall その理由を表示し、Proposal 作成者がもう一度承認できるようにする。
4. If `change-proposal-core` が承認・スキップ・破棄を断った場合（ほかの画面での操作や期限切れで、すでに `open` (進行中) でなくなっていた場合を含む）, then the Change Proposal Viewer shall 断られた理由を表示し、詳細ページの表示を core の今の状態に合わせる。
5. If 承認・スキップ・破棄を求めたときに通信に失敗した場合, then the Change Proposal Viewer shall 詳細ページの表示を変えずに、操作できなかったことを表示する。

### Requirement 4: ページごとの通知設定の切り替え

**Objective:** Proposal 作成者として、詳細ページで承認する前に、適用でページごとの通知を出すかを決めたい。適用の前に決めることを、承認と同じ画面で決められるようにするため。

#### Acceptance Criteria
1. While Proposal のライフサイクルが `open` (進行中) で、core が返した管理者の設定でページごとの通知が有効である場合, the Change Proposal Viewer shall 操作できる Proposal 作成者に、ページごとの通知設定の切り替えを、今の値とともに詳細ページに表示する。
2. When Proposal 作成者がページごとの通知設定の切り替えを変えた場合, the Change Proposal Viewer shall core に通知設定の変更を求め、その値がこれから適用する Change オペレーションにだけ使われることを表示し、表示を core の今の状態に合わせる。
3. While ページごとの通知設定の変更の結果を待っている間, the Change Proposal Viewer shall 同じ Change Proposal の承認の操作と切り替えを押せないようにする。
4. If core が通知設定の変更を断った場合、または通信に失敗した場合, then the Change Proposal Viewer shall 変えられなかったことと理由を表示し、表示を core の今の状態に合わせる。
5. If Proposal のライフサイクルが `open` (進行中) でない場合、管理者の設定でページごとの通知が無効である場合、または見る人が操作できる Proposal 作成者でない場合, then the Change Proposal Viewer shall 切り替えを表示しない。viewer の要件 11.6 の値の表示は、これまでどおり続ける。

### Requirement 5: 全体にかかわる約束

**Objective:** Proposal 作成者として、どの作成元から作った Change Proposal でも、詳細ページで同じように操作したい。また、自分の言語で操作したい。

#### Acceptance Criteria
1. The Change Proposal Viewer shall 承認の操作、ページごとの通知設定の切り替え、`pending` (適用待ち) の差分の表示の振る舞いを、Proposal 作成元の種類（AI チャット・Vault・MCP・取り消し）によって変えない。
2. The Change Proposal Viewer shall 承認の操作と切り替えを、Proposal 作成元の spec が宣言する Proposal 作成者向けの操作（viewer の要件 13.1）とは別に、Proposal 作成元の宣言にかかわらず表示する。
3. The Change Proposal Viewer shall 本 spec で新しく足す文言を、GROWI が対応する 5 言語（英語・日本語・中国語・フランス語・韓国語）すべてで表示する。
4. The Change Proposal Viewer shall 詳細ページを開いた時点、または操作の結果を受け取った時点で core が返した状態を表示し、ほかの画面での操作を開いている詳細ページへすぐには映さない。
