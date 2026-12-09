# Brief: change-proposal-enabled-by-default

## Problem
Change Proposal を v8.1.0 の標準機能にしたいが、今は「管理者が有効にする。初期値は無効」という約束で、DB に残った管理画面の値が環境変数より優先される。また、提案を作る入口が AI チャットだけなので、AI 機能が無効の環境では使えない画面の入口が見えてしまう。

## Approach
- `app:changeProposalEnabled` を、初期値は有効、環境変数でだけ無効にできる設定にする（DB を見ない）。管理画面の有効・無効のスイッチをなくす。
- AI 機能が無効の環境では、一覧へのリンクと履歴の印を隠し、関連モジュールを起動時に読み込まない。

## Amend target
- **change-proposal-core**
  - 要件 8.1（書き込み機能の有効・無効を管理者が設定でき、初期値は無効）→ 初期値は有効。管理者は管理画面で切り替えられず、環境変数でだけ無効にできる。
  - 要件 8.5・8.7 と関連する取り下げの動き（管理者が無効にしたときに進行中の Proposal を取り下げる）→ 無効にする手段が環境変数だけになるので、取り下げのきっかけは「環境変数で無効にして起動したとき」に変わる。
  - 設定の読み方（DB → 環境変数 → 初期値）のうち、このキーだけ DB を見ない。管理者の設定画面と設定 API（GET/PUT）から有効・無効の項目がなくなる。OpenAPI が変わるので、SDK と mcp-server に影響する。
- **change-proposal-viewer**
  - アカウントメニューの一覧へのリンクと、Recent Changes・ページ履歴の印 → AI 機能が無効のときは出さない。

Revalidation Triggers: change-proposal-core の設定 API の形が変わるので、それを読む下流（viewer、ai-agent、SDK と mcp-server）は確かめ直しが要る。

## Scope
- In: 上の設定の読み方と初期値、管理画面と設定 API、AI が無効のときの表示と起動時の読み込み、関連するテスト・文言・OpenAPI。
- Out: AI agent そのものの実装（change-proposal-ai-agent）、承認者の機能、DB に残った値を消す migration（あとで片付けとして行う）。

## Constraints
- マージ先は `dev/8.1.x`。change-proposal-ai-agent の PR が入ったあとにマージする。
- 最後のタスクで core・viewer の spec に書き戻し、この spec を削除する。
