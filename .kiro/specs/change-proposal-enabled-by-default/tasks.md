# Implementation Plan

> このブランチは、change-proposal-ai-agent の PR が `dev/8.1.x` に入ったあとにマージする。先に入れると、Proposal を作る手段がないまま、書き込み機能が初期値で有効になる。

- [x] 1. 書き込み機能を初期値で有効にする
- [x] 1.1 書き込み機能の初期値を有効に変え、設定の定義のテストを合わせる
  - 設定の定義のテストで、書き込み機能の初期値が有効であることを先に期待させ、変更前に落ちることを確かめる
  - 設定の定義で、書き込み機能の初期値を有効にする。環境変数の名前と型、ほかの Change Proposal の設定の初期値は変えない
  - 完了の状態: 設定の定義のテストが、書き込み機能の初期値を有効として通る
  - _Requirements: 1.1, 3.2_
- [x] 1.2 管理画面の設定 API が、保存の有無に応じて実際の値を返すことを結合テストで確かめる
  - 管理画面の設定 API の結合テストは、毎回の準備で書き込み機能を有効として保存している。1 つ目のテストでは、テストの中でその保存済みの値を消してから設定を取得し、書き込み機能が有効と返ることを確かめる
  - 管理者が書き込み機能を無効として保存したあとに設定を取得すると、無効と返り続けることを確かめるテストを足す
  - 完了の状態: 2 つのテストが通る。1.1 の初期値の変更を戻すと、1 つ目のテストが落ちる
  - _Requirements: 1.1, 1.2, 2.2, 3.1_

- [x] 2. 初期値の変更で、既存の振る舞いが変わらないことを確かめる
  - Change Proposal の結合テスト一式、人の保存の通知の結合テスト、Recent Changes・ページ履歴・印の取得の画面側のテストを回す
  - 無効にしたときの取り下げ、管理画面から無効にする操作、環境変数で決まる値が、既存のテストのまま通ることを確かめる
  - 表示（アカウントメニューのリンク、Recent Changes、ページ履歴、印の取得、画面に渡す共通の値）と、core・viewer の route が AI 機能の設定を読んでいないことを、コードの検索で確かめる（AI 機能を無効にした状態で表示と操作を回す既存のテストはないため）
  - 完了の状態: 上のテストがすべて通り、AI 機能の設定を読む箇所がないという検索の結果を報告する。落ちたテストがあれば、初期値の無効を暗に前提にしていた箇所として直す（テストが無効を必要とするなら、無効を明示して保存する）
  - _Requirements: 1.3, 1.4, 2.1, 2.3, 3.3, 4.1, 4.2_

- [ ] 3. core の spec に書き戻し、この spec を削除する
- [x] 3.1 change-proposal-core の要件と設計を、書き込み機能の初期値が有効である形に書き直す
  - 対象は `app:changeProposalEnabled` だけ。承認者の機能など、ほかの設定の初期値の記述は変えない
  - 要件 8.1 を「初期値を有効にする」に書き換える。番号は変えない
  - 設計の設定の表で、書き込み機能の初期値を有効にする
  - 設計の「Change オペレーションの種類ごとの有効化の初期値は有効にする」の理由の文（全体の書き込み機能が初期値で無効であることを前提にした文）を、初期値が有効である前提に書き直す
  - 変更の経緯は本文に書かない
  - 完了の状態: core の requirements.md と design.md で、書き込み機能の初期値に触れる箇所がすべて有効になっている
  - _Requirements: 1.1, 3.2_
- [ ] 3.2 初期値が無効であることを前提にした、ほかの spec の判断の理由を書き直す
  - change-proposal-ai-agent の research.md の「記録する期間」と、change-proposal-viewer の research.md の印の問い合わせの判断を、初期値が有効である前提の文に直す。振る舞いは変えない
  - ai-agent の spec は、ai-agent の PR が `dev/8.1.x` に入ったあとに、このブランチを `dev/8.1.x` に合わせてから直す
  - ai-agent の PR がその spec を整理・削除していたら、その時点の置き場所を直す。spec ごと消えていれば、ai-agent の分は不要
  - 完了の状態: 2 つの research.md に、書き込み機能の初期値が無効であることを前提にした文が残っていない
  - _Requirements: 1.1, 1.4_
- [x] 3.3 判断の理由を core の research.md に移し、spec の情報を更新する
  - この spec の research.md の判断（初期値だけを変え読み方は変えない、AI 機能と結びつけない）を core の research.md に移す
  - core の spec.json の updated_at を更新する（phase と approvals は変えない）。roadmap.md にこの spec の行があれば消す
  - 完了の状態: core の research.md に 2 つの判断がある
  - _Requirements: 1.1, 4.1_
- [ ] 3.4 この spec のディレクトリを削除する
  - .kiro/specs/change-proposal-enabled-by-default/ を削除する
  - 完了の状態: ディレクトリが無く、ほかの spec や steering からこの spec への参照が残っていない
  - _Requirements: 1.1_

## Implementation Notes
- 新しい worktree では、テストの前に `turbo run build --filter='@growi/app^...'` と apps/app の `pnpm run pre:styles-components`・`pnpm run pre:styles-bulk-export` が要る（生成物が git 管理外のため、無いと結合テストや `UnifiedDiffView.spec.tsx` が読み込めない）。
- タスク 2: Change Proposal の結合テスト一式（152 ファイル）と、人の保存の通知・Recent Changes・ページ履歴・印の取得のテストは、初期値の変更後もそのまま通った。初期値の無効を暗に前提にしたテストはなかった。AI 機能の設定（`app:aiEnabled`・`isAiReady()`）を読む箇所は、Change Proposal の機能・表示の部品・route の登録のどこにもなかった。
- タスク 3.2: viewer の research.md は直した。ai-agent の research.md は、PR #12505 が `dev/8.1.x` に入ってから直す（それまで 3.2 は未完了のまま）。
