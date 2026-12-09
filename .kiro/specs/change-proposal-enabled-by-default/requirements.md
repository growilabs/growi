# Requirements Document

## Project Description (Input)

### 誰が困っているか
v8.1.0 で GROWI を使う利用者と管理者。

### 今の状態
- Change Proposal（変更の提案）は v8.0.12 から出荷されているが、書き込み機能は「管理者が管理画面で有効にする。初期値は無効」という約束になっている（change-proposal-core の要件 8.1）。管理画面で無効にすると、進行中の Proposal を取り下げる（同 8.5）。
- 設定の値は「DB の値 → 環境変数 → 初期値」の順で決まる。管理画面で保存された値が DB に残っている環境では、初期値や環境変数を変えても効かない。
- 提案を作る入口は AI チャット（change-proposal-ai-agent、v8.1.0 で最小限まで実装中）だけで、AI 機能（`app:aiEnabled`）の初期値は無効。今のまま初期値を有効にすると、AI が無効の環境でも、アカウントメニューの一覧へのリンクと、Recent Changes・ページ履歴の印（`POST /revision-marks` の問い合わせ）が全員に出る。一覧は常に空になる。

### 何を変えるか（ユーザーの決定、2026-12-09）
1. Change Proposal を v8.1.0 の標準機能にする。`app:changeProposalEnabled` の初期値を有効にする。
2. 管理画面からは無効にできないようにする。環境変数 `CHANGE_PROPOSAL_ENABLED=false` でだけ無効にできる。DB に残った値に左右されないよう、このキーは DB を見ずに環境変数と初期値だけで決める。環境変数で無効にしたときに進行中の Proposal を取り下げる動きは残す。
3. AI 機能が無効の環境では、一覧へのリンクと履歴の印を出さない。
4. AI 機能が無効のサーバーでは、Change Proposal の関連モジュールを起動時に読み込まず、常駐するメモリを使わない（`apps/app/.claude/rules/server-boot-imports.md`）。

### 前提と制約
- これは change-proposal-core と change-proposal-viewer の約束を変える amend spec である。実装が終わったら、内容を両方の spec に書き戻し、この spec を削除する（`.claude/rules/spec-lifecycle.md`）。
- マージ先は `dev/8.1.x`。change-proposal-ai-agent の PR が入ったあとにマージする。先に入れると、作る手段のない機能が初期値で有効になる。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
