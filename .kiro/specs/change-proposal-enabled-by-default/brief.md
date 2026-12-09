# Brief: change-proposal-enabled-by-default

## Problem
Change Proposal を v8.1.0 の標準機能にしたいが、今は「管理者が有効・無効を設定でき、初期値は無効」という約束で、管理者が有効にしない限り使えない。

## Approach
- 書き込み機能（`app:changeProposalEnabled`）の初期値を有効にする。
- Change Proposal を使わない管理者のために、管理画面と環境変数で無効にする手段は今のまま残す。保存済みの値は尊重する。
- 表示は AI 機能の有効・無効と結びつけない（将来 AI チャット以外の入口から Proposal を作る予定があるため）。

## Amend target
- **change-proposal-core**
  - 要件 8.1（書き込み機能の有効・無効を管理者が設定でき、初期値は無効）→ 初期値を有効にする。管理者が設定できることは変えない。
  - 設定の読み方（管理画面で保存した値 → 環境変数 → 初期値）と、無効にしたときの取り下げ（要件 8.5・8.7）は変えない。設定 API の形も変えない。

Revalidation Triggers: なし。設定 API の形も、無効のときの振る舞いも変えないので、下流の spec（viewer、ai-agent）と SDK・mcp-server を確かめ直す必要はない。

## Scope
- In: 書き込み機能の初期値と、それが既存の環境・管理画面にどう見えるか。表示を AI 機能と結びつけないこと。
- Out: Proposal を作る入口（AI チャットは change-proposal-ai-agent、REST・MCP は将来の別の spec）、Change オペレーションの種類ごとの有効・無効と承認者の機能の初期値、取り下げの振る舞い。

## Constraints
- マージ先は `dev/8.1.x`。change-proposal-ai-agent の PR が入ったあとにマージする。
- 最後のタスクで core の spec に書き戻し、この spec を削除する。
