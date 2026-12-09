# Requirements Document

## Project Description (Input)

### 誰が困っているか
v8.1.0 で GROWI を使う利用者と管理者。

### 今の状態
- Change Proposal（変更の提案）は v8.0.12 から出荷されているが、書き込み機能は「管理者が有効・無効を設定でき、初期値は無効」という約束になっている（change-proposal-core の要件 8.1）。そのため、管理者が有効にしない限り、利用者は Change Proposal を使えない。

### 何を変えるか（ユーザーの決定、2026-12-09）
1. Change Proposal を v8.1.0 の標準機能にする。書き込み機能の初期値を有効にする。
2. Change Proposal を要らない管理者もいるので、今と同じく管理画面と環境変数 `CHANGE_PROPOSAL_ENABLED` で無効にできるようにしておく。
3. Change Proposal の表示は AI 機能の有効・無効と結びつけない。将来、AI チャット以外（MCP、Vault など）からも Proposal を作れるようにする予定があるため。
4. REST や MCP から Proposal を作る入口は、この spec でも v8.1.0 でも扱わない（将来の別の spec）。

### 前提と制約
- これは change-proposal-core の約束を変える amend spec である。実装が終わったら、内容を core の spec に書き戻し、この spec を削除する（`.claude/rules/spec-lifecycle.md`）。
- マージ先は `dev/8.1.x`。change-proposal-ai-agent の PR が入ったあとにマージする。先に入れると、Proposal を作る手段がないまま、初期値で有効になる。

## Introduction

Change Proposal を、管理者が有効にしなくても使える標準機能にする。書き込み機能の初期値を「無効」から「有効」に変え、Change Proposal を使わない管理者は、これまでと同じ方法で無効にできるままにする。

## Boundary Context

- **In scope**: 書き込み機能の初期値、初期値の変更が既存の環境と管理画面にどう見えるか、AI 機能の有効・無効と表示を結びつけないこと。
- **Out of scope**: Proposal を作る入口そのもの（AI チャットは change-proposal-ai-agent、REST・MCP は将来の別の spec）、Change オペレーションの種類ごとの有効・無効と承認者の機能の初期値（どちらも変えない）、無効にしたときの取り下げの振る舞い（core の要件 8.5・8.7 のまま変えない）。
- **Adjacent expectations**: Proposal を作る入口は change-proposal-ai-agent が v8.1.0 で用意する。この spec の変更は、その入口が `dev/8.1.x` に入ったあとに入る。

## Requirements

### Requirement 1: 書き込み機能の初期値を有効にする

**Objective:** As a GROWI の利用者, I want 管理者が何も設定しなくても Change Proposal を使えること, so that 標準機能として Change Proposal を利用できる

#### Acceptance Criteria

1. While 管理者が管理画面で書き込み機能の有効・無効を一度も保存しておらず、かつ環境変数 `CHANGE_PROPOSAL_ENABLED` が設定されていない, the Change Proposal System shall 書き込み機能を有効として扱う。
2. While 管理者が管理画面で書き込み機能の有効・無効を保存している, the Change Proposal System shall 保存された値に従う。
3. While 管理者が管理画面で書き込み機能の有効・無効を保存しておらず、かつ環境変数 `CHANGE_PROPOSAL_ENABLED` が設定されている, the Change Proposal System shall 環境変数の値に従う。
4. While 書き込み機能が有効である, the Change Proposal System shall 利用者のアカウントメニューの一覧へのリンクと、Recent Changes・ページ履歴の印を、v8.0.x で管理者が有効にしたときと同じように表示する。

### Requirement 2: 使わない管理者は無効にできる

**Objective:** As a GROWI の管理者, I want Change Proposal を使わない場合に無効にできること, so that 不要な機能を利用者に見せずに済む

#### Acceptance Criteria

1. The Change Proposal System shall 管理画面の Change Proposal の設定で、書き込み機能を無効にする操作を、これまでと同じように受け付ける。
2. When 管理者が管理画面の Change Proposal の設定を開いたとき, the Change Proposal System shall 書き込み機能の有効・無効の表示に、実際に効いている値（何も保存していない環境では有効）を示す。
3. When 管理者が書き込み機能を無効にした場合, the Change Proposal System shall アカウントメニューの一覧へのリンクと、Recent Changes・ページ履歴の印を表示しない。

### Requirement 3: 既存の環境での更新後の振る舞い

**Objective:** As a v8.0.x から更新する GROWI の管理者, I want 自分が選んだ設定が更新で上書きされないこと, so that 無効にしていた環境が勝手に有効にならない

#### Acceptance Criteria

1. When v8.0.x で管理者が書き込み機能を無効として保存していた環境を更新した場合, the Change Proposal System shall 更新後も書き込み機能を無効のままにする。
2. When v8.0.x で管理者が書き込み機能の有効・無効を一度も保存していなかった環境を更新した場合, the Change Proposal System shall 更新後は書き込み機能を有効として扱う。
3. When 書き込み機能が更新によって有効になった環境で、管理者が書き込み機能を無効にした場合, the Change Proposal System shall core の要件 8.5・8.7 と同じように、進行中の Proposal を取り下げる。

### Requirement 4: AI 機能と表示を結びつけない

**Objective:** As a GROWI の管理者, I want Change Proposal の表示が AI 機能の設定で変わらないこと, so that AI チャット以外から作られた Proposal も、AI 機能の設定にかかわらず扱える

#### Acceptance Criteria

1. While 書き込み機能が有効で、AI 機能が無効である, the Change Proposal System shall アカウントメニューの一覧へのリンクと、Recent Changes・ページ履歴の印を表示する。
2. While 書き込み機能が有効で、AI 機能が無効である, the Change Proposal System shall すでにある Proposal の一覧・詳細の表示と、承認・スキップ・破棄・取り消しの操作を、AI 機能が有効なときと同じように受け付ける。
