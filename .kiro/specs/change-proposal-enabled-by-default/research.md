# Research & Design Decisions

## Summary
- **Feature**: `change-proposal-enabled-by-default`
- **Discovery Scope**: Simple Addition（既存の設定の初期値を変える。調査はコードの確認だけ）
- **Key Findings**:
  - 書き込み機能の値は、設定の共通の決め方（管理画面で保存した値 → 環境変数 → 初期値）で決まる。初期値を変えれば、保存も環境変数もない環境だけが有効になる。保存済みの値と環境変数の扱いは変わらない。
  - 管理画面は、有効・無効を変えたときにだけその値を送る（`change-proposal-settings-form-values.ts` の差分の組み立て）。ほかの設定を保存しただけでは無効が DB に残らないので、「無効が保存されている環境」は管理者が無効を選んだ環境に限られる。
  - Change Proposal の表示（アカウントメニューのリンク、Recent Changes・ページ履歴の印）は、書き込み機能の値だけを見ている。AI 機能の設定を見る箇所はない。
  - 保守用の定期処理は、書き込み機能の値にかかわらず起動している（`startChangeProposalMaintenanceCronIfEnabled` は実行の予定が空のときだけ止まる）。初期値を変えても、全環境で新しく動き出す処理は増えない。

## Research Log

### 書き込み機能の値を読む箇所
- **Context**: 初期値を変えたときに、どこの振る舞いが変わるかを確かめた。
- **Sources Consulted**: `apps/app/src` 全体の `app:changeProposalEnabled` と `readChangeProposalSettings()` の参照。
- **Findings**:
  - サーバーで読むのは Change Proposal の機能の中だけ（`settings.ts`、適用・作成・管理画面の route）と、画面に渡す共通の値（`pages/common-props/commons.ts`）。
  - 人の保存・作成・移動の流れは、この値を読まない（core の要件 8 の「無効のとき人の操作に影響しない」はもともと値に依存しない）。
- **Implications**: 変える実装は初期値の 1 か所だけで足りる。

### 初期値の無効を前提にしたテスト
- **Context**: 初期値を変えると落ちるテストを探した。
- **Findings**:
  - `config-definition.spec.ts` の「change-proposal keys」の表が、初期値 `false` を確かめている。ここは直す。
  - 無効の状態が必要な結合テスト（`maintenance-cron.integ.ts`、`proposal-applier-checks.integ.ts` など）は、どれも `false` を明示して保存している。`proposal-applier.test-kit.ts` が後片付けで `undefined` を保存するのは初期値に戻すためで、無効を表すものではない。
  - `settings.spec.ts` の `false` は、テストの中で与えている値で、実際の初期値ではない。
- **Implications**: 直すテストは 1 か所。ほかは結合テストを回して確かめる。

## Design Decisions

### Decision: 初期値だけを変え、読み方は変えない
- **Context**: Change Proposal を標準機能にしつつ、使わない管理者が無効にできるままにする（要件 1・2・3）。
- **Alternatives Considered**:
  1. このキーだけ DB を見ずに環境変数と初期値で決める — 管理画面で無効にできなくなる。要件 2 と合わない。
  2. 更新時に migration で値を書き換える — 管理者が保存した値を上書きしてしまい、要件 3.1 と合わない。
  3. 初期値だけを変える（採用）
- **Selected Approach**: `config-definition.ts` の `app:changeProposalEnabled` の初期値を `true` にする。
- **Rationale**: 共通の決め方のまま、保存も環境変数もない環境だけが有効になる。要件 1〜3 をそのまま満たす。
- **Trade-offs**: v8.0.x で無効を保存した環境は、更新後も無効のまま残る（要件 3.1 のとおり、意図した振る舞い）。

### Decision: AI 機能と結びつけない
- **Context**: Proposal を作る入口は v8.1.0 では AI チャットだけだが、将来 MCP や Vault からも作れるようにする予定がある（roadmap の `change-proposal-mcp`）。
- **Selected Approach**: 表示と操作は書き込み機能の値だけで決める。今のコードがすでにそうなっているので、変更はない。
- **Trade-offs**: AI 機能が無効で、ほかの入口もまだない環境では、一覧は空のまま表示される。使わない管理者は無効にできる。

## Risks & Mitigations
- 初期値で有効になると、全員の Recent Changes・ページ履歴の表示で印の問い合わせが増える — 問い合わせはリビジョンを id で引くだけで軽い。使わない環境は無効にできる。
- マージの順番を誤ると、Proposal を作る手段がないまま有効になる — マージは change-proposal-ai-agent の PR のあとと決め、tasks と PR 本文に書く。
- 初期値が無効であることを前提にした判断の理由が、ai-agent の research.md（記録する期間）と viewer の research.md（印の問い合わせ）に残る — 振る舞いは変えず、理由の文を書き直す。ai-agent の記録は、AI チャットを使う wiki ではすべて、AI がページを読むたびに書き込みが起きるようになる。

## References
- `.kiro/specs/change-proposal-core/requirements.md` 要件 8.1・8.5・8.7
- `.kiro/specs/change-proposal/roadmap.md`（入口の計画と `change-proposal-mcp`）
