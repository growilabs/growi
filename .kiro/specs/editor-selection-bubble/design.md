# Technical Design Document

## Overview

**Purpose**: エディタで非空のテキストを選択したときに、選択範囲のカーソル側の端の上へバブルメニューを表示し、基本インライン書式（太字・斜体・取り消し線・インラインコード）を選択範囲に適用/解除できるようにする。バブルメニューの見た目と表示位置は閲覧ページの「Comment」バブル（`inline-comment`）と揃え、アイコンは編集画面下部ツールバーと揃える。

**Users**: エディタで執筆する全ユーザーが、選択 → その場のバブルメニューで書式を当てる、という導線で素早くテキストを装飾する。閲覧画面と同じ「選択 → バブル」の体験を編集画面でも得る。

**Impact**:
- CodeMirror の `showTooltip` 機構で選択駆動のバブルメニューを追加する。
- 書式適用は既存の基底ユーティリティ `toggleMarkdownSymbol` を再利用する。
- 「Comment」バブルのボタン配色の上書きを `@growi/core-styles` の mixin に切り出し、両者で共有する（「Comment」バブルの見た目は変わらない）。
- 既存のツールバー・キーバインド・スラッシュコマンド・絵文字補完の挙動は変更しない。

### Goals
- 非空選択時に、「Comment」バブルと同じ位置合わせ（カーソル側の端の上・中央寄せ・上下反転・左右はみ出し回避・8px 間隔）でバブルメニューを表示する。
- 「Comment」バブルと同じ配色・枠・影・ホバー/押下表現を、単一の情報源（core-styles の mixin）から適用する。
- 4 つの基本書式をトグル適用し、新規の実行時依存ライブラリなしで実装する（テスト用に `@testing-library/react` を devDependencies に宣言するのみ）。

### Non-Goals
- リンク化・見出し化（H1–H3）・引用化（将来拡張）。
- 選択範囲への AI 操作、ブロックレベル変換（将来拡張）。
- 編集画面からのインラインコメント投稿。
- 「Comment」バブル・ツールバーの見た目/挙動の変更。
- `/` トリガーのスラッシュコマンド、および基盤 `editor-slash-command` のレジストリへの依存。

## Boundary Commitments

### This Spec Owns
- 選択駆動のバブルメニュー拡張（非空選択の検知 → tooltip 表示 → Escape / フォーカス喪失による開閉ライフサイクル）。
- バブルメニューの配置基準（head 位置を中心とした基準矩形の算出、上側優先、8px 間隔）。
- バブルメニューの操作集合（bold / italic / strikethrough / code）のデータ宣言と、選択範囲へのトグル適用アダプタ。
- バブルメニューの DOM 構築（アイコン・ツールチップ・読み上げ名）とレイアウト用スタイル。
- 選択バブルの共通ボタン配色 mixin（`@growi/core-styles/scss/helpers/_selection-bubble.scss`）の新設。
- バブルを出すエディタの決定と登録: `CodeMirrorEditorMain` では常に、`CodeMirrorEditorComment` では新しい prop `enableSelectionBubble`（既定 `false`）が `true` のときだけ、`appendExtensions` で登録する。prop を渡すのは `CommentEditor.tsx`（ページ下部のコメント入力欄）だけとする。

### Out of Boundary
- `use-default-extensions.ts`（全エディタ共通の既定拡張）の変更。ここに入れると全エディタにバブルが出るため触れない。
- インラインコメントの入力欄（`inline-comment` の `MentionAwareCommentInput`）。prop を渡さないため変更しない。
- 競合解消の差分画面（`CodeMirrorEditorDiff`）・読み取り専用エディタ（`CodeMirrorEditorReadOnly`）。登録しないため変更しない。
- 「Comment」バブルの機能・表示ロジック（`inline-comment` の `SelectionCapture` / `SelectionPopover`）。本スペックは同コンポーネントの SCSS を mixin 参照に置き換えるのみで、出力される見た目と挙動を変えない。
- 基底 `toggleMarkdownSymbol` の仕様変更（再利用のみ）。
- 編集画面下部ツールバー（`TextFormatTools`）の変更。
- 基盤 `editor-slash-command` の機構・レジストリ。
- 絵文字補完・既存キーバインド・グローバルホットキー。

### Allowed Dependencies
- `@codemirror/view`（`showTooltip`, `Tooltip`, `TooltipView.getCoords`, `keymap`, `ViewPlugin`, `EditorView.hasFocus`）。
- `@codemirror/state`（`StateField`, `StateEffect`, `EditorSelection`）。
- 基底 `toggleMarkdownSymbol`（`services-internal/markdown-utils`、既存）。
- `i18next` の `TFunction` 型と既存 locale キー（`toolbar.bold` / `toolbar.italic` / `toolbar.strikethrough` / `toolbar.code`）。`t` は登録フック（`use-selection-bubble`）で注入する。
- `@growi/core-styles/scss/helpers/selection-bubble`（本スペックで新設する mixin）と、エディタで既に有効な Bootstrap の `btn` / `btn-group` / `shadow-sm`。
- 依存方向（左から右へのみ import 可）:
  `selection-bubble-operations / selection-bubble-anchor（純粋）` → `selection-bubble-dom` → `selection-bubble-tooltip` → `selection-bubble（factory）` → `use-selection-bubble（hook）` → `CodeMirrorEditorMain` / `CodeMirrorEditorComment`

### Revalidation Triggers
- 「Comment」バブルの見た目の定義方法が変わる（mixin を使わなくなる、`btn btn-sm shadow-sm` 以外の構成になる）。
- 「Comment」バブルの位置合わせが変わる（`use-popper-position.ts` の placement / modifiers / offset 8px の変更）。本スペックは 8px を定数として複製している。
- ツールバーの書式アイコン（`format_bold` / `format_italic` / `format_strikethrough` / `code`）または `toolbar.*` locale キーの変更/削除。
- `toggleMarkdownSymbol` のシグネチャ・選択の扱いの変更。
- CodeMirror tooltip API（`showTooltip` / `Tooltip` / `getCoords` / 配置アルゴリズム）の変更。特に、tooltip の DOM を `create` 関数の同一性で使い回す挙動の変更。
- y-codemirror.next が他ユーザーの編集を `selection` を持たないトランザクションとして届ける挙動の変更。
- vim キーマップの登録優先度（現在 `Prec.high`）の変更。バブルの Escape keymap より後に処理されるようになると 5.5 が崩れる。
- `CodeMirrorEditorComment` の呼び出し元の追加（新しい呼び出し元はバブルを出すかを `enableSelectionBubble` で明示的に決める）。

## Architecture

### Existing Architecture Analysis
- `useDefaultExtensions`（`packages/editor/src/client/stores/use-default-extensions.ts`）は `CodeMirrorEditor.tsx` から条件なしに呼ばれ（`CodeMirrorEditorDiff` も直接呼ぶ）、5 種類のエディタ（メインのエディタ・ページ下部のコメント入力欄・インラインコメントの入力欄・差分画面・読み取り専用エディタ）すべてに同じ拡張を入れる。エディタ固有の拡張は、各ラッパー（`CodeMirrorEditorMain` / `CodeMirrorEditorComment` / `CodeMirrorEditorReadOnly`）が `useEffect` 内で `appendExtensions` により登録し、cleanup で外す。
- `CodeMirrorEditorComment` は、ページ下部のコメント入力欄（`CommentEditor.tsx`）とインラインコメントの入力欄（`MentionAwareCommentInput.tsx`）の両方から使われる。
- 他ユーザーの編集は y-codemirror.next により、`changes` だけを持ち `selection` を指定しないトランザクションとして届く。自分の選択は位置だけがマップされてずれる。
- vim キーマップは `vim()` を `Prec.high` で登録する。`vim()` は ViewPlugin の `keydown` ハンドラでキーを処理し、`keymap` facet の全 keymap は `Prec.default` の 1 つの `keydown` ハンドラでまとめて処理されるため、vim のハンドラが先に走る。
- 書式適用は `toggleMarkdownSymbol(view, prefix, suffix)` が「置換 → 変更後テキスト全体を選択 → `view.focus()`」を行う。
- `defaultKeymap`（`Escape → simplifySelection` を含む）は `Prec.lowest` で登録されている。
- 「Comment」バブルは Popper（`top` + `flip` / `preventOverflow` / `offset 8`）でカーソル側の端に配置し、ボタンの `mousedown` で `preventDefault()` して選択を守る。
- エディタは `@growi/core-styles/scss/bootstrap/apply` を読み込み、`.ts` から `*.module.scss` を import する前例がある。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph selection_bubble_module
        Operations[bubble operations data]
        Anchor[anchor rect pure function]
        Dom[bubble dom builder]
        Field[bubble state field]
        Factory[selection bubble factory]
    end
    subgraph core_styles
        Mixin[selection bubble mixin]
    end
    Toggle[toggleMarkdownSymbol base util]
    CMTooltip[codemirror showTooltip]
    Hook[use selection bubble hook]
    MainEditor[codemirror editor main]
    CommentEditorWrapper[codemirror editor comment]
    PageCommentEditor[page comment editor]
    CommentBubble[inline comment action button]

    Dom --> Operations
    Dom --> Toggle
    Dom --> Mixin
    Field --> Dom
    Field --> Anchor
    Factory --> Field
    Factory --> CMTooltip
    Hook --> Factory
    MainEditor --> Hook
    CommentEditorWrapper --> Hook
    PageCommentEditor --> CommentEditorWrapper
    CommentBubble --> Mixin
```

**Architecture Integration**:
- **Selected pattern**: CM 標準の選択駆動 tooltip（`StateField` → `showTooltip`）。配置の基準矩形だけを `getCoords` で差し替え、反転・clamp・スクロール追従は CM に任せる。
- **Domain boundaries**: 操作宣言（データ）/ 基準矩形の算出（純粋関数）/ DOM 構築 / 表示状態（field）/ キー・フォーカスの合成（factory）/ どのエディタに登録するか（hook と呼び出し側）を分離する。見た目の配色は core-styles の mixin が唯一の情報源。
- **Registration**: 全エディタ共通の `useDefaultExtensions` には入れず、バブルを出すエディタのラッパーだけが `appendExtensions` で登録する。`CodeMirrorEditorComment` は既定で off とし、ページ下部のコメント入力欄（`CommentEditor.tsx`）だけが on にする。これにより inline-comment 側のコードに触れずに、インラインコメント入力欄・差分画面・読み取り専用エディタを対象外にできる。
- **Steering compliance**: データ駆動、純粋関数の抽出、barrel の最小公開、`packages/editor` → `apps/app` の逆依存なし。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend (editor) | `@codemirror/view ^6.43.13` | `showTooltip` / `getCoords` / `keymap` / `ViewPlugin` | 浮動 UI・配置・開閉 |
| Frontend (editor) | `@codemirror/state` | `StateField` / `StateEffect` | 表示状態 |
| Frontend (editor) | `toggleMarkdownSymbol`（既存） | 選択範囲への書式トグル | 再利用 |
| Frontend (i18n) | `react-i18next` + 既存 `toolbar.*` | ツールチップ・読み上げ名 | 新規キー不要 |
| Styles | `@growi/core-styles`（既存パッケージ）+ Bootstrap 5 | 配色 mixin・`btn` / `btn-group` | mixin を新設 |

新規の実行時依存ライブラリは**なし**（テスト用に `@testing-library/react` を devDependencies に宣言するのみ）。

## File Structure Plan

### Directory Structure
```
packages/core-styles/scss/helpers/
└── _selection-bubble.scss                 # mixin selection-bubble-button: 「Comment」バブルと共有する --bs-btn-* 配色上書き

packages/editor/src/client/services-internal/selection-bubble/
├── index.ts                              # barrel: selectionBubble(t) のみ公開
├── selection-bubble-operations.ts        # BUBBLE_OPERATIONS: id・labelKey・icon・prefix・suffix のデータ宣言
├── selection-bubble-anchor.ts            # 純粋関数: head 座標とバブル幅から中央寄せの基準矩形を算出
├── selection-bubble-dom.ts               # バブル DOM 構築（btn-group + 4 ボタン）、mousedown 抑止、click → toggleMarkdownSymbol
├── selection-bubble.module.scss          # バブル用スタイル: mixin の適用、.cm-tooltip 既定の枠/背景の打ち消し
├── selection-bubble-tooltip.ts           # StateField（dismissed / focused）+ StateEffect + Tooltip 供給（create は 1 回だけ作る）
├── selection-bubble.ts                   # ファクトリ: field + showTooltip + Escape keymap + フォーカス同期 plugin を合成
├── selection-bubble-operations.spec.ts
├── selection-bubble-anchor.spec.ts
├── selection-bubble-dom.spec.ts
├── selection-bubble-tooltip.spec.ts
└── selection-bubble.spec.ts              # 実 EditorView の結合テスト（協調編集相当のトランザクション、vim() 読み込み時の Escape を含む）

packages/editor/src/client/stores/
└── use-selection-bubble.ts               # フック: enabled のときだけ selectionBubble(t) を appendExtensions で登録し、cleanup で外す
```

### Modified Files
- `apps/app/src/features/inline-comment/client/components/SelectionCapture/SelectionActionButton.module.scss` — `--bs-btn-*` 上書きの記述を `@include selection-bubble-button` に置き換える（出力 CSS は同一）。
- `packages/editor/src/client/services-internal/index.ts` — `selection-bubble` barrel を追加。
- `packages/editor/src/client/components/CodeMirrorEditorMain.tsx` — `useSelectionBubble(codeMirrorEditor, true)` を呼び、常にバブルを登録する。
- `packages/editor/src/client/components/CodeMirrorEditorComment.tsx` — prop `enableSelectionBubble?: boolean`（既定 `false`）を追加し、`useSelectionBubble(codeMirrorEditor, enableSelectionBubble)` を呼ぶ。prop は `CodeMirrorEditor` へは渡さない。
- `packages/editor/src/client/components/CodeMirrorEditorComment.spec.tsx`（新規）— prop の有無でバブルが出る／出ないことを確かめる。`packages/editor` で初めての React コンポーネントのテストになる（テスト方法は Testing Strategy を参照）。
- `packages/editor/package.json` — `@testing-library/react` を devDependencies に追加する（現在はルートの devDependencies から解決されているだけで、`packages/editor` の依存として宣言されていない）。
- `apps/app/src/client/components/PageComment/CommentEditor.tsx` — `<CodeMirrorEditorComment enableSelectionBubble …>` を渡す。

`use-default-extensions.ts`、`MentionAwareCommentInput.tsx`（inline-comment）、`CodeMirrorEditorDiff`、`CodeMirrorEditorReadOnly` は変更しない。

## System Flows

```mermaid
stateDiagram-v2
    [*] --> Hidden
    Hidden --> Shown: 非空選択 かつ フォーカスあり
    Shown --> Hidden: 選択が空になる
    Shown --> Dismissed: Escape
    Shown --> Unfocused: フォーカス喪失
    Dismissed --> Shown: selection を指定したトランザクション かつ 非空
    Dismissed --> Dismissed: selection を指定しないトランザクション（他ユーザーの編集）
    Dismissed --> Hidden: 選択が空になる
    Unfocused --> Shown: フォーカス回復 かつ 非空選択
    Unfocused --> Hidden: 選択が空になる
    Shown --> Shown: 書式適用 後も非空選択 / 他ユーザーの編集（DOM は使い回す）
```

- **表示条件**: 「エディタが読み取り専用でない かつ 非空選択 かつ `dismissed = false` かつ `focused = true`」のときだけ Tooltip を返す（1.1, 1.2, 1.4, 5.1, 5.4）。
- **dismiss の解除**: `tr.selection` があるトランザクション（自分の操作で選択を指定したもの）でだけ `dismissed` を `false` に戻す（5.3）。他ユーザーの編集で選択の位置がずれただけでは解除しない。
- **Escape**: 表示中のみ dismiss 効果を発行して `true`（消費）を返す。`defaultKeymap` の `simplifySelection` より先に処理されるため選択は維持される（5.2）。非表示時は `false` で既存挙動へ通過する（7.3）。
- **vim の Escape**: vim キーマップでは vim の Escape を優先する（5.5）。`vim()` は `Prec.high` の `keydown` ハンドラで先に Escape を処理して visual モードを抜け、選択を解除する。バブルの Escape keymap には届かず、選択が空になるので 5.1 によりバブルも閉じる。
- **書式適用**: ボタンの `click` で `toggleMarkdownSymbol` を呼ぶ。変更後テキスト全体が選択され非空のままなので、バブルは表示を続ける（4.3, 4.4）。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 非空選択で表示 | selection-bubble-tooltip, selection-bubble（フォーカス同期） | `selectionBubbleField`, dispatch 時の `view.hasFocus` | 表示条件 |
| 1.2 | 空選択で非表示 | selection-bubble-tooltip | `selectionBubbleField` | 表示条件 |
| 1.3 | 4 操作をこの順に表示 | selection-bubble-operations, selection-bubble-dom | `BUBBLE_OPERATIONS` | — |
| 1.4 | 読み取り専用では非表示 | selection-bubble-tooltip; 読み取り専用エディタは登録しない | 表示条件の `!state.readOnly` | 表示条件 |
| 2.1 | カーソル側の端の上・中央 | selection-bubble-tooltip, selection-bubble-anchor | `pos = head`, `above: true`, `computeAnchorRect` | — |
| 2.2 | 後方向選択は先頭側 | selection-bubble-tooltip | `head`（= 先頭）, `coordsAtPos(head, 1)` | — |
| 2.3 | 前方向選択は末尾側 | selection-bubble-tooltip | `head`（= 末尾）, `coordsAtPos(head, -1)` | — |
| 2.4 | 上に余白がなければ下 | CM tooltip（標準の反転） | `above: true`, `strictSide` 未指定 | — |
| 2.5 | 左右にはみ出さない | CM tooltip（標準の clamp） | — | — |
| 2.6 | 「Comment」バブルと同じ間隔 | selection-bubble-tooltip | `offset.y = BUBBLE_GAP_PX (8)` | — |
| 2.7 | スクロール等で追従 | CM tooltip（標準の再測定） | — | — |
| 3.1 | 「Comment」バブルと同じ見た目 | selection-bubble mixin, selection-bubble-dom | `selection-bubble-button`, `btn btn-sm`, `btn-group shadow-sm` | — |
| 3.2 | ホバー/押下の見た目 | selection-bubble mixin | `--bs-btn-hover-*` / `--bs-btn-active-*` | — |
| 3.3 | テーマ/カラーモード追随 | selection-bubble mixin | 全テーマ共通の `--bs-*` 参照 | — |
| 3.4 | ツールバーと同じアイコン | selection-bubble-operations | `icon`（material-symbols） | — |
| 4.1 | ショートカットと同じ記号で囲む（取り消し線 `~~`） | selection-bubble-operations, selection-bubble-dom | `BUBBLE_OPERATIONS` の prefix/suffix, `toggleMarkdownSymbol` | 書式適用 |
| 4.2 | 先頭と末尾が記号なら外す（判定はショートカットと同じ） | selection-bubble-dom | `toggleMarkdownSymbol`（トグル） | 書式適用 |
| 4.3 | 変更後全体を選択・フォーカス維持 | toggleMarkdownSymbol（再利用） | 選択設定 + `view.focus()` | 書式適用 |
| 4.4 | 適用後も表示を継続 | selection-bubble-tooltip | 表示条件 | Shown → Shown |
| 4.5 | 1 回の undo で戻る | toggleMarkdownSymbol（再利用） | 変更は 1 トランザクション | — |
| 4.6 | 押下で選択を解除しない | selection-bubble-dom | `mousedown` の `preventDefault()` | — |
| 5.1 | 選択解除で閉じる | selection-bubble-tooltip | 表示条件 | → Hidden |
| 5.2 | Escape で閉じ選択維持（5.5 を除く） | selection-bubble（keymap） | `dismissBubbleEffect` | → Dismissed |
| 5.3 | Escape 後の選択変更で再表示 | selection-bubble-tooltip | `tr.selection` があるときだけ dismiss 解除 | Dismissed → Shown |
| 5.4 | フォーカス喪失で閉じる | selection-bubble（フォーカス同期） | `bubbleFocusEffect` | → Unfocused |
| 5.5 | vim の visual モードでは vim の Escape を優先 | selection-bubble（keymap は通常優先度）, vim キーマップ（`Prec.high`） | vim が先に Escape を処理 → 選択が空 → 5.1 | → Hidden |
| 6.1 | ツールチップの多言語表示 | selection-bubble-dom | `title = t(labelKey)` | — |
| 6.2 | 読み上げ名 | selection-bubble-dom | `aria-label = t(labelKey)` | — |
| 6.3 | 既定言語フォールバック | react-i18next（標準） | `fallbackLng` | — |
| 7.1 | slash / 絵文字と共存 | selection-bubble（独立拡張） | autocomplete とは別 facet | — |
| 7.2 | キーバインド不変 | selection-bubble（keymap） | Escape 以外を追加しない | — |
| 7.3 | 非表示時の Escape 不変 | selection-bubble（keymap） | 非表示時は `false` | — |
| 7.4 | 協調編集整合 | toggleMarkdownSymbol（通常トランザクション）, selection-bubble-tooltip | `view.dispatch`; 他ユーザーの編集では dismiss を解除せず DOM を使い回す | Dismissed → Dismissed / Shown → Shown |
| 7.5 | 「Comment」バブル・ツールバー不変 | selection-bubble mixin | 出力 CSS 同一の置き換え | — |
| Boundary | 出すエディタ（メイン・ページ下部のコメント入力欄）と出さないエディタ（インラインコメント入力欄・差分画面・読み取り専用） | use-selection-bubble, CodeMirrorEditorMain, CodeMirrorEditorComment, CommentEditor | `useSelectionBubble(editor, enabled)`, `enableSelectionBubble`（既定 `false`） | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| selection-bubble mixin | styles（core-styles） | 選択バブルのボタン配色の唯一の定義 | 3.1, 3.2, 3.3, 7.5 | Bootstrap `--bs-*` (P0) | State |
| selection-bubble-operations | data | 操作集合の宣言 | 1.3, 3.4, 4.1, 4.2 | — | State |
| selection-bubble-anchor | logic（純粋） | 中央寄せの基準矩形を算出 | 2.1 | — | Service |
| selection-bubble-dom | UI | バブル DOM 構築と書式トグルの結線 | 1.3, 3.1, 3.4, 4.1, 4.2, 4.6, 6.1, 6.2 | operations (P0), toggleMarkdownSymbol (P0), mixin (P0) | Service |
| selection-bubble-tooltip | logic | 表示状態と Tooltip の供給 | 1.1, 1.2, 1.4, 2.1–2.3, 2.6, 4.4, 5.1, 5.3, 7.4 | dom (P0), anchor (P0), @codemirror/state (P0) | State |
| selection-bubble（factory） | integration | field・showTooltip・Escape・フォーカスの合成 | 1.1, 2.4, 2.5, 2.7, 5.2, 5.4, 5.5, 7.1–7.3 | tooltip (P0), @codemirror/view (P0) | Service |
| use-selection-bubble（新規） | integration | `enabled` のときだけ `selectionBubble(t)` を登録 | 6.1, Boundary | factory (P0), react-i18next (P1) | Service |
| CodeMirrorEditorMain（変更） | integration | 常に登録する | Boundary | use-selection-bubble (P0) | — |
| CodeMirrorEditorComment（変更） | integration | `enableSelectionBubble` が `true` のときだけ登録する | Boundary | use-selection-bubble (P0) | Service |
| CommentEditor（変更・apps/app） | integration | `enableSelectionBubble` を渡す | Boundary | CodeMirrorEditorComment (P0) | — |
| SelectionActionButton.module.scss（変更） | styles（apps/app） | mixin 参照への置き換え | 3.1, 7.5 | mixin (P0) | — |

### styles

#### selection-bubble mixin
| Field | Detail |
|-------|--------|
| Intent | 「Comment」バブルとバブルメニューのボタン配色を 1 か所で定義する |
| Requirements | 3.1, 3.2, 3.3, 7.5 |

**Contracts**: State [x]

```scss
// @growi/core-styles/scss/helpers/_selection-bubble.scss
@mixin selection-bubble-button {
  // --bs-btn-bg / color / border-color / hover-* / active-* を
  // 全テーマ共通の --bs-body-bg / --bs-body-color / --bs-border-color /
  // --bs-secondary-bg / --bs-tertiary-bg で上書きする
}
```
- **Invariants**: 現 `SelectionActionButton.module.scss` の 9 個の宣言と同一の値を出力する（「Comment」バブルの見た目を変えない）。
- **Consumers**: `SelectionActionButton.module.scss`、`selection-bubble.module.scss`。

### data / logic

#### selection-bubble-operations
| Field | Detail |
|-------|--------|
| Intent | バブルメニューの操作を表示順に宣言したデータ集合 |
| Requirements | 1.3, 3.4, 4.1, 4.2 |

**Contracts**: State [x]

```typescript
export type BubbleOperationId = 'bold' | 'italic' | 'strikethrough' | 'code';

export interface BubbleOperation {
  readonly id: BubbleOperationId;
  readonly labelKey: `toolbar.${string}`; // 既存 i18n キー（ツールバーと同一）
  readonly icon: string;                  // material-symbols-outlined のグリフ名（ツールバーと同一）
  readonly prefix: string;                // toggleMarkdownSymbol の prefix
  readonly suffix: string;                // toggleMarkdownSymbol の suffix
}

export const BUBBLE_OPERATIONS: readonly BubbleOperation[] = [
  { id: 'bold',          labelKey: 'toolbar.bold',          icon: 'format_bold',          prefix: '**', suffix: '**' },
  { id: 'italic',        labelKey: 'toolbar.italic',        icon: 'format_italic',        prefix: '*',  suffix: '*'  },
  { id: 'strikethrough', labelKey: 'toolbar.strikethrough', icon: 'format_strikethrough', prefix: '~~', suffix: '~~' },
  { id: 'code',          labelKey: 'toolbar.code',          icon: 'code',                 prefix: '`',  suffix: '`'  },
];
```
- 取り消し線は GFM 標準かつ Mod+Shift+X ショートカット（`make-text-strikethrough.ts`）と同じ `~~` を用いる（ツールバーは `~`）。アイコンはツールバーと同じ `format_strikethrough`。

#### selection-bubble-anchor
| Field | Detail |
|-------|--------|
| Intent | head の座標矩形とバブル幅から、CM tooltip に渡す中央寄せの基準矩形を返す |
| Requirements | 2.1 |

**Contracts**: Service [x]

```typescript
export interface AnchorRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

// head 座標の水平中心がバブルの水平中心と一致するよう、left を bubbleWidth / 2 だけ左へずらした矩形を返す
export const computeAnchorRect: (headRect: AnchorRect, bubbleWidth: number) => AnchorRect;
```
- **Preconditions**: `bubbleWidth >= 0`。0 の場合は `headRect` の水平中心を left とする。
- **Postconditions**: `top` / `bottom` は `headRect` と同一（上下判定と間隔は CM に任せる）。

#### selection-bubble-dom
| Field | Detail |
|-------|--------|
| Intent | バブルの DOM を構築し、各ボタンを書式トグルに結線する |
| Requirements | 1.3, 3.1, 3.4, 4.1, 4.2, 4.6, 6.1, 6.2 |

**Contracts**: Service [x]

```typescript
import type { EditorView } from '@codemirror/view';
import type { TFunction } from 'i18next';

import type { BubbleOperation } from './selection-bubble-operations';

export const createBubbleDom: (
  view: EditorView,
  t: TFunction,
  operations: readonly BubbleOperation[],
) => HTMLElement;
```
- **Structure**: ルートは `btn-group shadow-sm`（「Comment」バブルの外形・影）。各操作は `button.btn.btn-sm` + mixin 適用クラス、子に `span.material-symbols-outlined.fs-6`（「Comment」バブルと同じアイコンサイズ）とグリフ名。
- **Responsibilities**:
  - `title` と `aria-label` に `t(op.labelKey)` を設定する。
  - ルートで `mousedown` の `preventDefault()` を行い、押下でエディタのフォーカスと選択を失わない。
  - `click` で `toggleMarkdownSymbol(view, op.prefix, op.suffix)` を呼ぶ。
  - ルートに `selection-bubble.module.scss` のクラスを付け、mixin の適用と `.cm-tooltip` 既定の枠線・背景・パディングの打ち消しを行う。
- **Constraints**: 副作用は `toggleMarkdownSymbol` 経由の dispatch のみ。操作集合は引数で受け取る（executor は work-set を所有しない）。

#### selection-bubble-tooltip
| Field | Detail |
|-------|--------|
| Intent | 選択・dismiss・フォーカスから `Tooltip | null` を算出する StateField |
| Requirements | 1.1, 1.2, 1.4, 2.1–2.3, 2.6, 4.4, 5.1, 5.3, 7.4 |

**Contracts**: State [x]

```typescript
import type { StateEffectType, StateField } from '@codemirror/state';
import type { Tooltip } from '@codemirror/view';

export const BUBBLE_GAP_PX = 8; // 「Comment」バブルの Popper offset と同値

export const dismissBubbleEffect: StateEffectType<null>;
export const bubbleFocusEffect: StateEffectType<boolean>;

export interface BubbleState {
  readonly dismissed: boolean;
  readonly focused: boolean;
  readonly tooltip: Tooltip | null;
}

export const createSelectionBubbleField: (
  createDom: (view: EditorView) => HTMLElement,
) => StateField<BubbleState>;
```
- **State model**:
  - `dismissBubbleEffect` → `dismissed = true`。
  - `tr.selection` があるトランザクション（選択を指定したもの）→ `dismissed = false`。`tr.selection` がないトランザクションでは `dismissed` を変えない。他ユーザーの編集は y-codemirror.next から `selection` を指定しないトランザクションとして届き、自分の選択は位置がマップされるだけなので、Escape で閉じたバブルが他ユーザーの編集で再表示されることはない。
  - `bubbleFocusEffect(v)` → `focused = v`。
  - **`focused` の初期値と同期**: field の初期値は `focused = false` とする。`EditorState` はフォーカスを知らないため、`focused` は factory のフォーカス同期（下記 selection-bubble（factory））が、登録時と view の更新のたびに実際のフォーカス（`view.hasFocus`）へ合わせる。すでにフォーカスがあるエディタに後から登録する場合（ページ下部のコメント入力欄は `CommentEditor.tsx` の `useLayoutEffect` で、登録（子の `useEffect`）より先にフォーカスされる。言語切替による登録し直しも同じ）も、この同期で `true` になる。
  - `tooltip` は「`!state.readOnly` かつ `selection.main` が非空 かつ `!dismissed` かつ `focused`」のとき生成し、それ以外は `null`。
  - **`create` の同一性**: CodeMirror は、新しい tooltip の `create` 関数が前回と同じ（`===`）ときだけ既存の TooltipView と DOM を使い回す。そのため `create` は `createSelectionBubbleField` の中で 1 回だけ作り、トランザクションごとに作る各 `Tooltip` オブジェクトはこの同じ関数を参照する。これにより、表示中に他ユーザーの編集が届いて `pos` だけが変わってもボタンの DOM は作り直されず、押している途中のクリックを取りこぼさない。
- **Tooltip spec**:
  - `pos = selection.main.head`、`above: true`、`create` は上記の共有関数。
  - `create(view)` が返す TooltipView は `dom = createDom(view)`、`offset = { x: 0, y: BUBBLE_GAP_PX }`。
  - TooltipView は使い回されるため、`getCoords(pos)` はクロージャに捕まえた値ではなく、その時点の `view.state.selection.main` から向きを判定し、`view.coordsAtPos(pos, head === from ? 1 : -1)` と `dom` の幅から `computeAnchorRect` を返す。
- **Invariants**: 空選択時・読み取り専用時は常に `tooltip = null`。表示が続く間、`tooltip.create` は常に同じ関数である。

### integration

#### selection-bubble（factory）
| Field | Detail |
|-------|--------|
| Intent | StateField・showTooltip・Escape keymap・フォーカス検知を 1 つの Extension に合成する |
| Requirements | 1.1, 2.4, 2.5, 2.7, 5.2, 5.4, 5.5, 7.1–7.3 |

**Contracts**: Service [x]

```typescript
import type { Extension } from '@codemirror/state';
import type { TFunction } from 'i18next';

export const selectionBubble: (t: TFunction) => Extension;
```
- **Implementation Notes**:
  - `showTooltip.compute([field], state => state.field(field).tooltip)` で facet に供給する。反転（2.4）・左右 clamp（2.5）・再測定による追従（2.7）は CM 標準の挙動による。
  - Escape keymap は通常優先度で登録する。表示中のみ `dismissBubbleEffect` を dispatch して `true` を返し、非表示時は `false` を返す（`Prec.lowest` の `simplifySelection` に通過）。Escape 以外のキーは追加しない。
  - **フォーカス同期**: `focused` は、ViewPlugin を 1 つ合成して実際のフォーカスへ合わせ続ける（`EditorView.focusChangeEffect` は使わない。フォーカスが変わった直後に同じタスク内で別の dispatch が続くと、その通知が失われるため。research.md「フォーカス喪失の検知」と Decision「フォーカスは変化通知ではなく…」）。
    - plugin の生成時、`update` のたび、contentDOM の `focus` / `blur` イベントのたびに、`view.hasFocus` と field の `focused` を比べ、異なれば同期を予約する。
    - plugin の生成と `update` は view の更新処理の中で起こり、そこでは dispatch できないため、同期はマイクロタスクで行う。予約済みなら重ねて予約しない。
    - マイクロタスクでは `view.hasFocus` と field の `focused` をその時点で読み直し、まだ異なるときだけ `bubbleFocusEffect.of(view.hasFocus)` を dispatch する（古い値で上書きせず、同期の dispatch が次の同期を呼び続けることもない）。dispatch する前に plugin が破棄されていたら（登録がすぐ外れた場合）何もしない。
  - スタイルには関与しない（`selection-bubble.module.scss` とそのクラス付与は selection-bubble-dom が所有する）。
  - autocomplete（slash / emoji）とは別 facet のため共存する（7.1）。
  - **vim の Escape（決定）**: vim キーマップでは vim の Escape を優先する（5.5）。バブルの Escape keymap は通常優先度（`keymap` facet、`Prec.default` の keydown ハンドラ内）で登録し、`Prec.high` で登録される `vim()` の keydown ハンドラより後に処理されるようにする。vim は visual モードの Escape を自分で消費して選択を解除するため、バブルは 5.1 で閉じる。

#### use-selection-bubble（新規・`packages/editor/src/client/stores/`）

```typescript
import type { UseCodeMirrorEditor } from '../services/index.js';

export const useSelectionBubble: (
  codeMirrorEditor: UseCodeMirrorEditor | undefined,
  enabled: boolean,
) => void;
```
- `useTranslation('translation')` の `t` で `selectionBubble(t)` を `useMemo` する。
- `enabled` が `true` のときだけ `useEffect` で `codeMirrorEditor.appendExtensions(extension)` を呼び、返る cleanup を返す。`enabled` が `false` に変わるか言語が切り替わると、前の登録は cleanup で外れる。

#### CodeMirrorEditorMain（変更）
- `useSelectionBubble(codeMirrorEditor, true)` を呼ぶ。メインのエディタには常にバブルを出す。

#### CodeMirrorEditorComment（変更）
- `Props` に `enableSelectionBubble?: boolean`（既定 `false`）を追加し、`useSelectionBubble(codeMirrorEditor, enableSelectionBubble)` を呼ぶ。
- `enableSelectionBubble` は `CodeMirrorEditor` へ渡す残りの props から取り除く。
- 既定が `false` なので、prop を渡さないインラインコメントの入力欄（`MentionAwareCommentInput.tsx`）にはバブルが出ない。inline-comment 側のコードは変更しない。

#### CommentEditor（変更・apps/app）
- `<CodeMirrorEditorComment enableSelectionBubble …>` として prop を渡す。prop を渡すのはここだけとする。

#### SelectionActionButton.module.scss（変更・apps/app）
- `.selection-action-button` の `--bs-btn-*` 宣言を `@use '@growi/core-styles/scss/helpers/selection-bubble' as *;` + `@include selection-bubble-button;` に置き換える。全テーマで必ず出力される変数のみを参照する理由のコメントは mixin 側へ移す。

## Error Handling
- 選択が空・dismiss 済み・フォーカスなし・読み取り専用のときは tooltip を出さない（副作用なし）。
- `coordsAtPos` が `null`（head が描画範囲外）のとき `getCoords` は CM 既定と同じく非表示扱いになる値を返し、バブルを出さない。
- 書式適用は `toggleMarkdownSymbol` に委譲し、失敗経路は持たない。

## Testing Strategy

### Unit Tests
1. `BUBBLE_OPERATIONS`: bold → italic → strikethrough → code の順で、ツールバーと同じアイコン名・`toolbar.*` キー・prefix/suffix を持つ（1.3, 3.4）。
2. `computeAnchorRect`: head 矩形の水平中心とバブル幅の中心が一致し、上下座標は変わらない。幅 0 でも有効な矩形を返す（2.1）。
3. `createSelectionBubbleField`:
   - 非空選択 + フォーカスありで tooltip を返し、空選択で `null`（1.1, 1.2, 5.1）。
   - `pos` が前方向選択では末尾、後方向選択では先頭になる（2.2, 2.3）。
   - `offset.y` が 8（2.6）。
   - `dismissBubbleEffect` で `null`、その後の `selection` を指定したトランザクションで再表示（5.3）。
   - `dismissBubbleEffect` の後に、本文の変更だけで `selection` を指定しないトランザクション（他ユーザーの編集に相当）を流しても `null` のまま（7.4）。
   - 表示中に本文の変更だけのトランザクションを流しても、`tooltip.create` が前回と同じ関数である（7.4）。
   - `bubbleFocusEffect(false)` で `null`、`true` で再表示（5.4）。
   - field の初期状態は `focused = false` で、非空選択でも `null`。
   - `EditorState.readOnly` が `true` の状態では、非空選択でも `null`（1.4）。
4. `createBubbleDom`:
   - 4 ボタンが `title` / `aria-label` に `t(labelKey)` を持つ（6.1, 6.2）。
   - クリックで選択範囲が `**…**` 等に囲まれ、変更後全体が選択される。囲まれた選択で再クリックすると解除される（4.1, 4.2, 4.3）。
   - 1 回の undo で元に戻る（4.5）。
   - `mousedown` がデフォルト動作を抑止する（4.6）。

### Integration Tests
1. `selectionBubble(t)` を組み込んだ EditorView で、Escape 押下時に表示中なら閉じて選択が維持され、非表示中なら `simplifySelection` が動く（5.2, 7.3）。
2. 書式適用後も選択が非空のためバブルが表示され続ける（4.4）。
3. 絵文字・slash の autocomplete と同時に登録しても、補完の表示とバブルの表示が互いを妨げない（7.1）。
4. Ctrl+B 等の既存キーバインドの結果が変わらない（7.2）。
5. 協調編集相当（他ユーザーの編集を、`changes` だけを持ち `selection` を指定しないトランザクションで再現する）:
   - 表示中に本文の変更だけのトランザクションを流しても、バブルの DOM 要素が同じもの（同一の要素参照）のまま変わらない（7.4）。
   - Escape で閉じた後に同じトランザクションを流しても、バブルが再表示されない（5.3, 7.4）。
6. `vim()` を `Prec.high` で読み込んだ EditorView で、visual モードで範囲を選んでバブルが出た状態から Escape を押すと、visual モードを抜けて選択が空になり、バブルも閉じる（5.5）。
7. フォーカス済みのエディタに後から `selectionBubble(t)` を登録しても、非空選択でバブルが出る（1.1。ページ下部のコメント入力欄と、言語切替による登録し直しの再現）。
8. フォーカスの変化の直後に同じタスク内で別の dispatch が続いても、`focused` が実際のフォーカスに合う（1.1, 5.4）:
   - バブルを閉じたままフォーカスを外し、フォーカスを戻した直後に dispatch を続けてから非空選択すると、バブルが出る。
   - 表示中にフォーカスを外した直後に dispatch を続けると、バブルが閉じる。
9. `CodeMirrorEditorComment`（コンポーネントテスト）:
   - `enableSelectionBubble` を渡さない場合、非空のテキストを選択してもバブルが出ない（Boundary：インラインコメントの入力欄）。
   - `enableSelectionBubble` を渡した場合、非空のテキストを選択するとバブルが出る（Boundary：ページ下部のコメント入力欄）。
   - **テスト方法**: `packages/editor` で初めての React コンポーネントのテストになる。vitest の既存設定（`environment: 'happy-dom'`、`**/*.spec.tsx` を対象に含む）のまま、`@testing-library/react` の `render` で `CodeMirrorEditorComment` を描画する。エディタは `useCodeMirrorEditorIsolated(editorKey)` で取得した `view` に選択を dispatch して操作し、バブルの有無は `.cm-tooltip` 内のバブルのルート要素の有無で判定する。テストごとに別の `editorKey` を使い、jotai の `atomFamily` に `editorKey` ごとに保持されるエディタがテスト間で共有されないようにする。
   - **描画できない場合の代わりの方法**: ツールバーやファイルのドロップ領域などの描画が happy-dom で動かない場合は、次の 2 段に分ける。1 つ目は、`useSelectionBubble` を `renderHook` と実際の EditorView で確かめるテスト（`enabled = false` では非空選択でもバブルが出ず、`true` では出る）。2 つ目は、apps/app 側の既存の `CommentEditor.spec.tsx` で、`CodeMirrorEditorComment` に `enableSelectionBubble` が渡されることを確かめるテスト（同 spec は既に `CodeMirrorEditorComment` をモックして受け取った props を記録しているので、それに対する検証を 1 つ足す）。どちらの方法にしたかは実装時に tasks.md へ記録する。

### E2E/UI Tests（手動スモーク）
1. エディタでテキストを前方向/後方向に選択し、バブルがカーソル側の端の上・中央に出る。エディタ上端付近の行では下側に出る。左右端付近でははみ出さない（2.1–2.5）。
2. 閲覧ページの「Comment」バブルと並べて、ライト/ダークおよび複数テーマで配色・枠・影・ホバー/押下の見た目が一致する。「Comment」バブル自体の見た目が変わっていない（3.1–3.3, 7.5）。
3. 太字をクリック → `**…**`、再クリックで解除、undo で復元（4.1, 4.2, 4.5）。
4. vim キーマップの visual モードで Escape を押すと、visual モードを抜けて選択が外れ、バブルも閉じる（5.5）。
5. メインのエディタとページ下部のコメント入力欄ではバブルが出て、インラインコメントの入力欄・競合解消の差分画面・過去リビジョンの表示では出ない（Boundary, 1.4）。
6. 閲覧モードと編集モードを数回往復した後、メインのエディタでマウスのドラッグで選択するとバブルが出る（1.1, 5.4）。
