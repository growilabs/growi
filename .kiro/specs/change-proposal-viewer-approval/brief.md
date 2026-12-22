# Brief: change-proposal-viewer-approval

## Amend target

この spec は、実装が終わった `change-proposal-viewer` の約束を変える amend spec である。`change-proposal-core` の取得の応答も 1 か所だけ変える（design.md の Amend target）。終わったら、変えた内容をそれぞれの spec に戻し、この spec を消す（`.claude/rules/spec-lifecycle.md`）。

変える `change-proposal-viewer` の約束:

- Boundary Context の Out of scope「`open` (進行中) の Change Proposal の承認・スキップ・破棄の操作と、ページごとの通知設定を変える操作（詳細ページには置かない。承認を行う、Proposal 作成元の画面が持つ）」
- Boundary Context の Out of scope「`pending` (適用待ち) の Change オペレーションと、全体の状態の `pending` (適用待ち) を Proposal 作成者以外に見せること」（Proposal 承認者には見せるように変える）
- 「本要件で使う言い方」の「見える Change オペレーション」（Proposal 承認者に返る `pending` の Change オペレーションを足す）
- 要件 4.1「Proposal 作成者以外のログインしているユーザーに、Change オペレーションの状態にかかわらず「Proposal 作成者に取り消しを依頼」を表示する」（Proposal 承認者が、まだ何も適用されていない Change Proposal を見たときには出さないように変える）
- 要件 2.12「まだ適用されていない Change オペレーションは、状態と理由だけを表示し、差分と承認の操作を表示しない」
- 要件 11.7「詳細ページに、ページごとの通知設定を変える操作を置かない」
- design.md の未決事項 OQ-V3「Proposal 作成者が、詳細ページから `pending` (適用待ち) の Change オペレーションを承認できるようにするか」（Proposal 作成元に Vault や MCP が加わったときに決める、としていた）

`pending` を Proposal 作成者以外に見せない前提で書かれた viewer の要件 1.3・1.8・2.10・11.4・13.4 は、要件の段で確かめた範囲では、変えずに成り立つ（理由は requirements.md の「`change-proposal-viewer` に戻すときの対応」）。ほかの要件のうち、Proposal 作成者以外に見える Change オペレーションが適用済みのものだけだという前提に立つものは、4.1 だけが見つかった。design の U5・U6 と、design の中の同じ前提は、設計の段で確かめる。

umbrella の `change-proposal` の `roadmap.md` の Boundary Strategy（ページごとの通知設定と Proposal 承認者の項目）は、この spec の方針に合わせて書き直した。

`change-proposal-viewer` の Revalidation Triggers のうち、詳細ページの部品の並びと、core の取得の API が Proposal 作成者と Proposal 承認者に返す内容に触れる。

## Problem

- **困っている人**: Change Proposal の Proposal 作成者。とくに、MCP（`change-proposal-mcp`）のように、自分の画面を持たない作成元から Change Proposal を作った人。あとから、Proposal 作成者以外の Proposal 承認者も同じ立場になる。
- **今の状況**: `open` (進行中) の Change Proposal の承認・スキップ・破棄は、Proposal を作った入口の画面だけで行える。AI チャットでは、チャット画面の案のカード（`change-proposal-ai-agent` の `ProposalCard`）にボタンがある。詳細ページには、どの作成元でもボタンが無い。自動適用の設定の初期値は「しない」なので、画面を持たない作成元（MCP、将来の Vault）から作った Change Proposal は、GROWI の画面からは承認できない。Proposal 承認者が承認できる画面も、まだ無い。
- **変えたいこと**: 詳細ページで、Proposal 作成者と Proposal 承認者が、Proposal 作成元に関係なく、`pending` (適用待ち) の Change オペレーションの差分を見て承認できるようにする。Proposal 作成者は、スキップ・破棄と通知設定の切り替えもできるようにする。

## Approach

- 詳細ページの承認の部分を、core が返す見る人の役割（`viewerRole`）と、core がその人に返した `pending` の Change オペレーションに合わせて操作を出し分ける、1 つの場所として作る。Proposal 作成者と Proposal 承認者で同じ操作（差分の表示、ページごとの承認、まとめての承認、結果の表示）は、役割で分けずに同じものを使う。
- Proposal 作成者だけの操作（スキップ・破棄・通知設定の切り替え）は、役割が Proposal 作成者のときだけ出す。Proposal 承認者だけの操作（却下・放棄とコメント、レビューの記録、Proposal 承認者の一覧と追加・削除）は、あとの spec が同じ場所に足す。
- Proposal 作成元によって分岐しない（`change-proposal-viewer` の要件 10.5 の考え方を保つ）。
- 操作は core の既存の REST の API（承認・スキップ・破棄・通知設定の変更）を使う。core は、Proposal 作成者と Proposal 承認者の承認を同じ API で受け付け（core の要件 16.1・16.2）、承認できる `pending` の変更後の本文をどちらにも返している（core の要件 19.2）。core の変更は、元のリビジョンが今も最新かどうか（`baseIsLatest`）を Proposal 作成者にも返すことだけにする（今の実装は Proposal 承認者にだけ返している。design.md の Amend target）。
- core の設定 `app:changeProposalReviewersEnabled` が無効のあいだは Proposal 承認者が生まれないので、利用者から見える変化は Proposal 作成者の分だけになる。
- AI チャットの案のカードの承認は、そのまま残す。どちらから操作しても同じ結果になる。

## Scope

- **In**: 詳細ページの承認の操作と、承認できる `pending` の差分の表示（Proposal 作成者と Proposal 承認者）。Proposal 作成者だけのスキップ・破棄・ページごとの通知設定の切り替え。5 言語の文言。
- **Out**:
  - Proposal 承認者だけの操作と表示（却下・放棄とコメント、レビューの記録、Proposal 承認者の一覧と追加・削除、Proposal の目的の表示）と、レビュー待ちの一覧、Proposal 承認者への通知とレビューの結果の通知の表示、Proposal を作るときに Proposal 承認者と目的を指定する画面（受け持つ spec は未定。umbrella の roadmap の「残っている作業」）
  - MCP の道具（`change-proposal-mcp`）
  - 一覧の画面からの承認
- **要件の段で決めたこと**:
  - ページごとの通知設定を切り替える操作も、詳細ページに置く（Proposal 作成者だけ）。
  - 承認はページごとと全体の 2 つ。ページごとの承認とスキップは確認を挟まず、「すべて適用」と「残りを適用せずに閉じる」は確認のダイアログを出す。

## Dependencies

- `change-proposal-core`: 取得・承認・スキップ・破棄・通知設定の変更の API と、見る人の役割、Proposal 作成者と Proposal 承認者に返す `pending` の本文。
- `change-proposal-viewer`: 詳細ページの部品と、Proposal 作成者向けの操作の置き場所。
- `change-proposal-mcp`: 結果で詳細ページの URL を返し、承認をこの画面に案内する。この spec とは並行して進められる。
