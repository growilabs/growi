# Requirements Document

## Project Description (Input)
`change-proposal-viewer` の amend spec。Change Proposal の詳細ページで、Proposal 作成者が、Proposal 作成元に関係なく、`pending` (適用待ち) の Change オペレーションの差分を見て、承認・スキップ・破棄できるようにする。

- **困っている人**: Change Proposal の Proposal 作成者。とくに、MCP（`change-proposal-mcp`）のように自分の画面を持たない作成元から Change Proposal を作った人。
- **今の状況**: 承認・スキップ・破棄は、Proposal を作った入口の画面（AI チャットではチャット画面の案のカード）でだけ行える。詳細ページには、どの作成元でもボタンが無く、`pending` の Change オペレーションの差分も出さない。自動適用の設定の初期値は「しない」なので、画面を持たない作成元から作った Change Proposal は、GROWI の画面からは承認できない。
- **変えたいこと**: 詳細ページに、Proposal 作成者だけが使える承認・スキップ・破棄の操作と、`pending` の差分の表示を足す。Proposal 作成元によって分岐しない。AI チャットのカードの承認はそのまま残す。

変える約束（Amend target）と、要件の段で決めることは `brief.md` にある。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
