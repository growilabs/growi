# Brief: change-proposal-viewer-approval

## Amend target

この spec は、実装が終わった `change-proposal-viewer` の約束を変える amend spec である。終わったら、変えた内容を `change-proposal-viewer` に戻し、この spec を消す（`.claude/rules/spec-lifecycle.md`）。

変える `change-proposal-viewer` の約束:

- Boundary Context の Out of scope「`open` (進行中) の Change Proposal の承認・スキップ・破棄の操作と、ページごとの通知設定を変える操作（詳細ページには置かない。承認を行う、Proposal 作成元の画面が持つ）」
- 要件 2.12「まだ適用されていない Change オペレーションは、状態と理由だけを表示し、差分と承認の操作を表示しない」
- 要件 11.7「詳細ページに、ページごとの通知設定を変える操作を置かない」（承認と同じ画面に置くという考え方を変えるかどうかを、この spec で決める）
- design.md の未決事項 OQ-V3「Proposal 作成者が、詳細ページから `pending` (適用待ち) の Change オペレーションを承認できるようにするか」（Proposal 作成元に Vault や MCP が加わったときに決める、としていた）

`change-proposal-viewer` の Revalidation Triggers のうち、詳細ページの部品の並びと、core の取得の API が Proposal 作成者に返す内容に触れる。

## Problem

- **困っている人**: Change Proposal の Proposal 作成者。とくに、MCP（`change-proposal-mcp`）のように、自分の画面を持たない作成元から Change Proposal を作った人。
- **今の状況**: `open` (進行中) の Change Proposal の承認・スキップ・破棄は、Proposal を作った入口の画面だけで行える。AI チャットでは、チャット画面の案のカード（`change-proposal-ai-agent` の `ProposalCard`）にボタンがある。詳細ページには、どの作成元でもボタンが無い。自動適用の設定の初期値は「しない」なので、画面を持たない作成元（MCP、将来の Vault）から作った Change Proposal は、GROWI の画面からは承認できない。
- **変えたいこと**: 詳細ページで、Proposal 作成者が、Proposal 作成元に関係なく、`pending` (適用待ち) の Change オペレーションの差分を見て、承認・スキップ・破棄できるようにする。

## Approach

- 詳細ページに、Proposal 作成者だけが使える承認・スキップ・破棄の操作を置く。Proposal 作成元によって分岐しない（`change-proposal-viewer` の要件 10.5 の考え方を保つ）。
- 承認するには差分を見る必要があるので、Proposal 作成者には `pending` (適用待ち) の Change オペレーションの差分も表示する。core は `pending` の変更後の本文を Proposal 作成者に返している（core の要件 19.2）。
- 操作は core の既存の REST の API（承認・スキップ・破棄）を使う。core は変えない見込み。
- AI チャットの案のカードの承認は、そのまま残す。どちらから操作しても同じ結果になる。

## Scope

- **In**: 詳細ページの承認・スキップ・破棄の操作と、`pending` の差分の表示（Proposal 作成者だけ）。5 言語の文言。
- **Out**:
  - Proposal 承認者（Proposal 作成者以外）向けの承認の画面とレビュー待ちの一覧（デザイナーとの連携待ち。umbrella の roadmap の「残っている作業」）
  - MCP の道具（`change-proposal-mcp`）
  - 一覧の画面からの承認
- **決めること（要件の段で）**:
  - ページごとの通知設定を切り替える操作も、詳細ページに置くか（今は承認と同じ画面に置く決まりで、AI チャットのカードにある）
  - 承認の単位（Change オペレーションごとか、まとめてか）と、確かめのダイアログを出すか

## Dependencies

- `change-proposal-core`: 取得・承認・スキップ・破棄の API と、Proposal 作成者に返す `pending` の本文。
- `change-proposal-viewer`: 詳細ページの部品と、Proposal 作成者向けの操作の置き場所。
- `change-proposal-mcp`: 結果で詳細ページの URL を返し、承認をこの画面に案内する。この spec とは並行して進められる。
