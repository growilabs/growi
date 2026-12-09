# Design Document

## Overview

Change Proposal の書き込み機能を、初期値で有効にする。設定の値は、これまでどおり「管理画面で保存した値 → 環境変数 `CHANGE_PROPOSAL_ENABLED` → 初期値」の順で決まる。初期値だけを無効から有効に変えるので、保存も環境変数もない環境だけが有効になり、管理者が選んだ値と環境変数はそのまま効く。

**Purpose**: v8.1.0 で、管理者が設定しなくても Change Proposal を使えるようにする。
**Users**: GROWI の利用者（何もしなくても使える）と管理者（使わないなら無効にできる）。
**Impact**: `app:changeProposalEnabled` の初期値が `false` から `true` に変わる。設定 API の形、管理画面、文言、無効にしたときの取り下げは変わらない。

### Goals
- 何も設定していない環境で、書き込み機能が有効になる（要件 1.1、3.2）
- 保存済みの値と環境変数の扱いを変えない（要件 1.2、1.3、3.1）
- 管理画面の表示と無効にする操作が、変わらず働く（要件 2）
- 表示と操作が AI 機能の設定に左右されない（要件 4）

### Non-Goals
- Proposal を作る入口（AI チャットは change-proposal-ai-agent、REST・MCP は将来の別の spec）
- Change オペレーションの種類ごとの有効・無効と、承認者の機能の初期値
- DB に保存された値を書き換える migration

## Amend target

- **change-proposal-core**
  - 要件 8.1「書き込み機能の有効・無効を管理者が設定できるようにし、初期値を無効にする」→ 初期値を有効にする。管理者が設定できることは変えない。
  - 設定の決め方、設定 API（GET/PUT）の形、無効にしたときの取り下げ（要件 8.5・8.7）は変えない。
- change-proposal-viewer の約束は変えない（表示はもともと書き込み機能の値だけを見ている）。

## Boundary Commitments

### This Spec Owns
- `app:changeProposalEnabled` の初期値
- その初期値を確かめるテスト（設定の定義の表、管理画面の設定 API の初期表示）

### Out of Boundary
- 設定の決め方そのもの（config-manager。全設定で共通）
- 管理画面の画面・文言・設定 API の形（change-proposal-core のまま）
- 無効にしたときの取り下げと、保守用の定期処理（change-proposal-core のまま）
- 表示の出し分け（change-proposal-viewer のまま）
- Proposal を作る入口（change-proposal-ai-agent、将来の別の spec）

### Allowed Dependencies
- config-manager の設定の定義（`config-definition.ts`）を変える。ほかのモジュールのコードは変えない。

### Revalidation Triggers
- 設定 API の形も、無効のときの振る舞いも変わらないので、コードの約束として確かめ直しが要る下流（SDK・mcp-server を含む）はない。
- ただし、初期値が無効であることを前提に書かれた判断の理由が 2 つある。振る舞いは変えず、理由の文を初期値が有効である前提に書き直す（タスク 3）。
  - change-proposal-ai-agent の research.md「記録する期間」: 書き込み機能が有効なときだけ記録する。初期値が有効になると、AI チャットを使う wiki ではすべて、AI がページを読むたびに記録の書き込みが起きる。
  - change-proposal-viewer の research.md（要件 6.7・10.6 の印の問い合わせ）: 初期値が有効になると、ログイン済みのユーザーがページを表示するたびの問い合わせが、すべての wiki で起きる。
- マージの順番を守る: change-proposal-ai-agent の PR が `dev/8.1.x` に入ったあとにマージする。

## Architecture

### Existing Architecture Analysis
- 設定の値は config-manager が決める。管理画面で保存した値（DB）があればそれを、なければ環境変数を、どちらもなければ定義の初期値を使う。
- Change Proposal の機能は `readChangeProposalSettings()`（`features/change-proposal/server/services/settings.ts`）でこの値を読み、画面には `pages/common-props/commons.ts` が `changeProposalEnabled` として渡す。
- 管理画面は、有効・無効を変えたときにだけその値を保存する。

### Architecture Pattern & Boundary Map
新しい部品はない。定義の初期値を変えるだけなので、図は省く。

### Technology Stack
変更なし。

## File Structure Plan

### Modified Files
- `apps/app/src/server/service/config-manager/config-definition.ts` — `app:changeProposalEnabled` の `defaultValue` を `true` にする。コメントは足さない（初期値を変えた理由は core の research.md に書き戻す）。
- `apps/app/src/server/service/config-manager/config-definition.spec.ts` — 「config-definition change-proposal keys」の表で、`app:changeProposalEnabled` の初期値を `true` にする。
- `apps/app/src/features/change-proposal/server/routes/admin/admin-settings-routes.integ.ts` — 何も保存していないときに GET が `isEnabled: true` を返すこと、無効を保存したあとは `false` を返し続けることを確かめるテストを足す。

## Requirements Traceability

| 要件 | 内容 | 満たす箇所 |
|------|------|------------|
| 1.1 | 何も設定していなければ有効 | `config-definition.ts` の初期値。`config-definition.spec.ts`、`admin-settings-routes.integ.ts` の初期表示のテスト |
| 1.2 | 保存した値に従う | config-manager の共通の決め方（変更なし）。`admin-settings-routes.integ.ts` の無効を保存したあとのテスト |
| 1.3 | 保存がなく環境変数があれば環境変数に従う | config-manager の共通の決め方（変更なし、既存のテストが確かめている） |
| 1.4 | 有効ならリンクと印を出す | viewer の既存の出し分け（変更なし。`PageRevisionTable.spec.tsx`、`RecentChangesSubstance.spec.tsx`、`use-swrx-revision-marks.spec.ts`） |
| 2.1 | 管理画面で無効にできる | 管理画面と設定 API（変更なし。`admin-settings-routes.integ.ts` の PUT のテスト） |
| 2.2 | 管理画面に実際の値を示す | 設定 API の GET が `readChangeProposalSettings()` の値を返す（変更なし）。`admin-settings-routes.integ.ts` の初期表示のテスト |
| 2.3 | 無効ならリンクと印を出さない | viewer の既存の出し分け（変更なし） |
| 3.1 | 無効を保存した環境は無効のまま | 共通の決め方で保存値が初期値より優先される。`admin-settings-routes.integ.ts` の無効を保存したあとのテスト |
| 3.2 | 保存していない環境は有効になる | `config-definition.ts` の初期値（1.1 と同じ） |
| 3.3 | 無効にすると進行中の Proposal を取り下げる | 設定 API の PUT（変更なし。`admin-settings-routes.integ.ts` の既存の取り下げのテスト） |
| 4.1 | AI が無効でもリンクと印を出す | 出し分けは書き込み機能の値だけを見る（変更なし。AI 機能の設定を読む箇所がないことを research.md に記録） |
| 4.2 | AI が無効でも一覧・詳細・操作を受け付ける | core と viewer の route と画面は AI 機能の設定を読まない（変更なし） |

## Components and Interfaces

### Config

#### `app:changeProposalEnabled` の定義

| Field | Detail |
|-------|--------|
| Intent | Change Proposal の書き込み機能が有効かどうかの設定 |
| Requirements | 1.1、1.2、1.3、3.1、3.2 |

**Contracts**: 型は `boolean`、環境変数は `CHANGE_PROPOSAL_ENABLED`、初期値は `true`。読み方と保存の仕方は変えない。

## Error Handling
新しい失敗の経路はない。

## Testing Strategy

- **設定の定義（単体）**: `config-definition.spec.ts` の表で、`app:changeProposalEnabled` の初期値が `true` であること（1.1、3.2）。
- **管理画面の設定 API（結合）**: `admin-settings-routes.integ.ts`
  - 何も保存していないときに、GET が `isEnabled: true` を返す（1.1、2.2、3.2）。
  - PUT で `isEnabled: false` を保存したあと、GET が `isEnabled: false` を返す（1.2、3.1）。
  - 無効にしたときの取り下げは、既存のテストのまま（3.3）。
- **回帰**: 初期値に依存していた振る舞いがないことを、Change Proposal の結合テスト一式（`features/change-proposal/**/*.integ.ts`）と `human-save-notifications.integ.ts` を回して確かめる。

## Migration Strategy
migration は行わない。DB に保存された値は、そのまま初期値より優先される（要件 3.1）。リリースノートに「Change Proposal は初期値で有効になった。使わない場合は管理画面か環境変数 `CHANGE_PROPOSAL_ENABLED=false` で無効にできる」と書く。

## Supporting References
- `research.md`（読む箇所の調査、テストの洗い出し、採らなかった案）
