# Design Document: readable-scroll-sync

## Overview

**Purpose**: ページエディタの Editor と Preview のスクロール同期の基準位置を、各ペインの表示領域の上端から**中央**に移す。あわせて Editor 本文の文字サイズと行の高さを Preview 本文に揃える。ユーザーの視線が集まる画面中央で、Markdown とその表示結果の対応箇所が左右で揃うようにする。

**Users**: Editor と Preview を並べてページを編集するユーザー、および旧リビジョンを読み取り専用エディタで閲覧するユーザー。

**Impact**: `ScrollSyncHelper.tsx` を、純粋な計算コア・DOM/CodeMirror 読み取りアダプタ・薄いフックの 3 層に作り替える。Editor 側の位置取得を CodeMirror の高さマップに切り替えるため、スクロール同期専用だった `setDataLine` 拡張は削除する。書体は CSS 変数で外出しし、ページエディタのコンテナ内でだけ値を与える。

### Goals
- 両方向の同期で、各ペインの基準位置（通常は表示領域の中央）にある内容同士を揃える（1.1–1.4）
- 文書の先頭・末尾でも左右の表示が食い違わず、スクロールに対してターゲットが連続的に動く（2.1–2.4）
- Editor 本文の 1 行の高さと文字サイズを Preview 本文と同じにし、他のエディタには波及させない（3.1–3.4）
- 通常編集と読み取り専用で同じ挙動にし、往復ループ抑止と応答性を維持する（4.1–4.5）

### Non-Goals
- 同期の ON/OFF、基準位置のユーザー設定
- Preview 側の書体・余白、同期点の粒度（`li` 単位など）の変更
- 読み取り専用モードへの past-end 余白の追加
- コメント・差分・インラインコメント入力など、ページエディタ以外のエディタの書体変更

## Boundary Commitments

### This Spec Owns
- 同期の計算規則: アンカー位置の関数、同期点の区間補間、ターゲット scrollTop の算出（純粋関数）
- 同期点の組み立て: Preview の `has-data-line` 要素と CodeMirror の行位置から、両ペインのコンテンツ座標列を作るアダプタ
- `useScrollSync` フックの振る舞い: スクロールイベントの受け口、往復ループ抑止、Preview 非表示時の無動作
- ページエディタ用の Editor 本文書体の値（CSS 変数の定義）と、`CodeMirrorEditor.module.scss` での変数の参照
- `setDataLine` 拡張の削除（スクロール同期以外に利用者がないため）

### Out of Boundary
- Preview の行番号付与（rehype `add-line-number-attribute`）の対象タグ・付与規則
- `PageEditor` / `PageEditorReadOnly` のレイアウト、past-end 余白、throttle 間隔（25ms）
- エディタテーマ（`editor-theme/*`）の色や、テーマ単位の書体
- URL ハッシュによるスクロール（`auto-scroll` spec）、リモートカーソル位置へのスクロール
- `y-rich-cursors` の見た目の変更（行の高さ変更後に崩れないことの確認のみ担う）

### Allowed Dependencies
- `@codemirror/view` の `EditorView` の読み取り API（`lineBlockAt`, `documentTop`, `state.doc`, `scrollDOM`）
- `@growi/editor` の `useCodeMirrorEditorIsolated`（EditorView の取得）と `GlobalCodeMirrorEditorKey`
- Preview DOM の `has-data-line` クラスと `data-line` 属性（読み取りのみ）
- `@growi/core-styles` の Bootstrap 変数 `$line-height-base`
- 依存方向: 計算コア ← アダプタ ← フック ← `PageEditor` / `PageEditorReadOnly`。計算コアは DOM・CodeMirror・React に依存しない

### Revalidation Triggers
- `add-line-number-attribute` の対象タグや `data-line` の意味（開始行・1 始まり）が変わったとき
- `PageEditor` の past-end 余白や Editor の `scrollPastEnd()` が変わったとき（2.2 の末尾挙動の前提）
- Editor 列のレイアウト（ツールバーの位置など）が変わり、スクロール領域が変わったとき
- `.wiki` 本文の font-size / line-height が変わったとき（3.1・3.2 の値の前提）
- CodeMirror のメジャー更新で `lineBlockAt` / `documentTop` の座標系が変わったとき

## Architecture

### Existing Architecture Analysis
- `useScrollSync` は DOM 要素の列挙・二分探索・比率計算・scrollTop の書き込みを 1 ファイル（約 280 行）に持つ。基準 y 座標はモジュールレベルの可変変数 `defaultTop` で、MAIN と READONLY の 2 インスタンス間でも共有される。
- Editor → Preview と Preview → Editor は別々の非対称な手順で実装されている。
- 往復ループ抑止の ref フラグと、呼び出し側の 25ms throttle は妥当で、そのまま維持する。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    PageEditor --> Hook
    PageEditorReadOnly --> Hook
    subgraph scroll_sync
        Hook[useScrollSync]
        Adapter[createSyncPoints / readViewport]
        Core[computeSyncScrollTop]
        Guard[createScrollOriginGuard]
    end
    Hook --> Adapter
    Hook --> Core
    Hook --> Guard
    Adapter --> CMView[EditorView height map]
    Adapter --> PreviewDOM[Preview has-data-line elements]
    subgraph styles
        AppVars[_editor.scss CSS variables]
        EditorScss[CodeMirrorEditor.module.scss]
    end
    AppVars --> EditorScss
```

**Architecture Integration**:
- Selected pattern: 純粋な計算コア + 薄いアダプタ（`coding-style.md` の Pure Function Extraction）。代替案の比較は `research.md` を参照。
- 境界: 計算コアは数値だけを扱う。DOM と CodeMirror を読むのはアダプタだけ。scrollTop を書くのはフックだけ。
- 既存パターンの維持: フックのシグネチャ（`useScrollSync(codeMirrorKey, previewRef)`）、throttle、ref フラグによるループ抑止、CSS 変数の定義を apps/app・参照を packages/editor に置く書体パターン。
- 新規コンポーネントの理由: 計算コアはテスト可能性と方向非依存化のため。アダプタは座標系の変換（スクリーン座標 → コンテンツ座標）を 1 箇所に閉じ込めるため。ガードは scrollTop 不変時のフラグ取り残しを防ぐ規則を明示するため。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React（既存）, TypeScript strict | フックと計算コア | 新規依存なし |
| Editor | `@codemirror/view` 6.43.x（既存） | 行位置（高さマップ）の取得 | DOM の `.cm-line` 走査を廃止 |
| Styles | SCSS + CSS カスタムプロパティ（既存パターン） | Editor 本文の font-size / line-height | `--grw-codemirror-editor-content-font-family` に倣う |
| Test | Vitest（既存） | 計算コア・ガードのユニットテスト | co-located `*.spec.ts` |

## File Structure Plan

### Directory Structure
```
apps/app/src/client/components/PageEditor/scroll-sync/
├── index.ts                          # Barrel: useScrollSync のみ公開
├── use-scroll-sync.ts                # フック: イベント受け口、ガード判定、scrollTop の書き込み
├── sync-points.ts                    # アダプタ: EditorView と Preview DOM から SyncPoints / PaneViewport を作る
├── compute-sync-scroll-top.ts        # 純粋関数: アンカー、区間探索、補間、ターゲット scrollTop
├── compute-sync-scroll-top.spec.ts   # 計算コアのユニットテスト
├── scroll-origin-guard.ts            # 純粋なロジック: 同期起点の記録と 1 回限りの消費
└── scroll-origin-guard.spec.ts       # ガードのユニットテスト
```

### Modified Files
- `apps/app/src/client/components/PageEditor/ScrollSyncHelper.tsx` — **削除**（`scroll-sync/` に置き換え）
- `apps/app/src/client/components/PageEditor/PageEditor.tsx` — `useScrollSync` の import を `./scroll-sync` に変更
- `apps/app/src/client/components/PageEditor/PageEditorReadOnly.tsx` — 同上
- `apps/app/src/styles/_editor.scss` — `.page-editor-editor-container` に `--grw-codemirror-editor-content-font-size: 16px` と `--grw-codemirror-editor-content-line-height: #{bs.$line-height-base}` を定義（`.wiki` の値が出典であることをコメントで記す）
- `packages/editor/src/client/components-internal/CodeMirrorEditor/CodeMirrorEditor.module.scss` — `.cm-scroller` に `font-size: var(--grw-codemirror-editor-content-font-size, 1em)` と `line-height: var(--grw-codemirror-editor-content-line-height, 1.4)` を追加（未定義時は現状と同じ値）
- `packages/editor/src/client/components/CodeMirrorEditorMain.tsx` / `CodeMirrorEditorReadOnly.tsx` — `setDataLine` を拡張リストから外す
- `packages/editor/src/client/services-internal/extensions/setDataLine.ts` — **削除**。`extensions/index.ts` の re-export も削除

## System Flows

```mermaid
sequenceDiagram
    participant User
    participant Source as Source pane
    participant Hook as useScrollSync
    participant Guard as ScrollOriginGuard
    participant Adapter as createSyncPoints
    participant Core as computeSyncScrollTop
    participant Target as Target pane

    User->>Source: scroll (throttled 25ms)
    Source->>Hook: onScroll
    Hook->>Guard: consumeIfProgrammatic(source)
    alt scroll was caused by sync
        Guard-->>Hook: true, stop
    else user scroll
        Hook->>Adapter: build SyncPoints and viewports
        Hook->>Core: computeSyncScrollTop(points, source, target)
        Core-->>Hook: nextScrollTop or null
        opt nextScrollTop is not null
            Hook->>Guard: markProgrammatic(target)
            Hook->>Target: set scrollTop
        end
    end
```

- `null` が返るのは、どちらかのペインが非表示（`clientHeight === 0`）か、ターゲットの scrollTop の変化が 1px 未満のとき。どちらの場合もガードに記録しない。これにより、scroll イベントが発火しない書き込みでフラグが残ることを防ぐ（4.2, 4.3）。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | Editor → Preview を基準位置で揃える | computeSyncScrollTop, createSyncPoints, useScrollSync | `computeSyncScrollTop(points, 'editor', ...)` | 同期フロー |
| 1.2 | Preview → Editor を基準位置で揃える | 同上 | `computeSyncScrollTop(points, 'preview', ...)` | 同期フロー |
| 1.3 | 2 要素間の比率補間 | computeSyncScrollTop | `interpolate` の規則 | — |
| 1.4 | ペインごとのアンカー | computeSyncScrollTop, createSyncPoints | `PaneViewport` をソース・ターゲット別に渡す | — |
| 2.1 | 最上部どうしの一致 | computeSyncScrollTop, createSyncPoints | 始点同期点 `(0, 0)`、`anchorOffset(0) = 0` | — |
| 2.2 | 最下部で末尾を表示 | computeSyncScrollTop, createSyncPoints | 終点同期点、最終区間の外挿、最大 scrollTop への丸め | — |
| 2.3 | 先頭付近のアンカー移動 | computeSyncScrollTop | `anchorOffset(v) = min(scrollTop, clientHeight / 2)` | — |
| 2.4 | ターゲットの単調・連続な変化 | computeSyncScrollTop | `scrollTopForAnchor` の逆関数、長さ 0 以下の区間の扱い | — |
| 3.1 | 本文の行の高さを Preview と同じに | _editor.scss, CodeMirrorEditor.module.scss | `--grw-codemirror-editor-content-line-height` | — |
| 3.2 | 本文の文字サイズを Preview と同じに | 同上 | `--grw-codemirror-editor-content-font-size` | — |
| 3.3 | 見出しの強調維持 | CodeMirrorEditor.module.scss（既存 `.cm-header-N` の em 指定） | — | — |
| 3.4 | 他エディタへ波及させない | _editor.scss（`.page-editor-editor-container` スコープ）、変数のフォールバック値 | — | — |
| 4.1 | 通常編集・読み取り専用の両方 | useScrollSync（両呼び出し元で共有） | `useScrollSync(codeMirrorKey, previewRef)` | — |
| 4.2 | 往復ループ抑止 | createScrollOriginGuard, useScrollSync | `markProgrammatic` / `consumeIfProgrammatic` | 同期フロー |
| 4.3 | Preview 非表示時は無動作 | computeSyncScrollTop | `clientHeight === 0` → `null` | 同期フロー |
| 4.4 | 応答性の維持 | createSyncPoints, computeSyncScrollTop | 同期点の位置を遅延評価し、二分探索で O(log n) 回だけ読む | — |
| 4.5 | リモートカーソル表示の維持 | （確認のみ）_editor.scss の値 | — | スモーク確認 |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| computeSyncScrollTop | 計算コア（純粋） | 同期点とビューポートからターゲット scrollTop を求める | 1.1–1.4, 2.1–2.4, 4.3 | なし | Service |
| createSyncPoints / readViewport | アダプタ | EditorView と Preview DOM を同期点・ビューポートに変換 | 1.1, 1.2, 1.4, 2.1, 2.2, 4.4 | EditorView (P0), Preview DOM (P0) | Service |
| createScrollOriginGuard | ロジック（純粋） | 同期起点の scroll イベントを 1 回だけ捨てる | 4.2 | なし | State |
| useScrollSync | フック | イベント受け口、上記の結線、scrollTop の書き込み | 4.1, 4.2, 4.3 | useCodeMirrorEditorIsolated (P0) | Service |
| Editor 本文書体 | スタイル | ページエディタ内でだけ本文の font-size / line-height を Preview に揃える | 3.1–3.4, 4.5 | `bs.$line-height-base` (P1) | — |

### 計算コア

#### computeSyncScrollTop

| Field | Detail |
|-------|--------|
| Intent | ソースペインの基準位置にある内容を、ターゲットペインの基準位置へ写す scrollTop を返す |
| Requirements | 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 2.4, 4.3 |

**Responsibilities & Constraints**
- DOM・CodeMirror・React に依存しない。入力は数値と位置アクセサだけ。
- 方向は `source: Pane` で選ぶだけで、手順は共通。
- 同期点の位置は、呼び出し側が遅延評価で提供する。二分探索で必要な分だけ読む。

**Contracts**: Service [x]

##### Service Interface
```typescript
export type Pane = 'editor' | 'preview';

export type PaneViewport = {
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
};

/**
 * Ordered sync points. Index 0 is the document start (both positions 0) and
 * index count-1 is the document end. Positions are content coordinates:
 * distance from the top of the scroll container's content box.
 */
export type SyncPoints = {
  readonly count: number;
  readonly positionAt: (pane: Pane, index: number) => number;
};

export const anchorOffset: (viewport: PaneViewport) => number;

export const scrollTopForAnchor: (
  anchorY: number,
  viewport: PaneViewport,
) => number;

export const computeSyncScrollTop: (
  points: SyncPoints,
  source: { readonly pane: Pane; readonly viewport: PaneViewport },
  target: { readonly pane: Pane; readonly viewport: PaneViewport },
) => number | null;
```

- **アンカー**: `anchorOffset(v) = min(v.scrollTop, v.clientHeight / 2)`。ソースのアンカー座標は `v.scrollTop + anchorOffset(v)`。
- **区間探索**: ソース側の位置列で `positionAt(source, i) ≤ anchorY` となる最大の `i` を二分探索で求める。
- **補間**: 区間 `[i, i+1]` のソース長 `ls`、ターゲット長 `lt` について、`ls > 0` なら `targetY = t_i + lt * (anchorY - s_i) / ls`。`ls ≤ 0` なら `targetY = t_i`。`i` が最終同期点のときは傾き 1 で外挿し、`targetY = t_last + (anchorY - s_last)` とする。
- **ターゲット scrollTop**: `scrollTopForAnchor(Y, v)` は、`Y ≤ v.clientHeight` なら `Y / 2`、それ以外は `Y - v.clientHeight / 2`。結果を `[0, scrollHeight - clientHeight]` に丸める。
- Preconditions: `count ≥ 2`。各ペインの位置列は非減少であることを期待するが、崩れていても例外は投げない（長さ 0 以下の区間として扱う）。
- Postconditions: どちらかの `clientHeight === 0`、または `|next - target.scrollTop| < 1` のとき `null` を返す。それ以外は丸め済みの scrollTop を返す。
- Invariants: ソースの scrollTop に対して出力は連続かつ非減少になる（位置列が非減少の場合）。

### アダプタ

#### createSyncPoints / readViewport

| Field | Detail |
|-------|--------|
| Intent | EditorView と Preview ルート要素から、`SyncPoints` と各ペインの `PaneViewport` を作る |
| Requirements | 1.1, 1.2, 1.4, 2.1, 2.2, 4.4 |

**Responsibilities & Constraints**
- Preview の同期点: `previewRoot.getElementsByClassName('has-data-line')` を文書順に使う。行番号は `data-line` 属性から、位置は `rect.top - previewRootRect.top + previewRoot.scrollTop` で求める。
- Editor の同期点: 同じ行番号 `n` を `min(n, doc.lines)` に丸め、`view.lineBlockAt(doc.line(n).from).top + editorOffset` で求める。`editorOffset = view.documentTop - scrollDOMRect.top + scrollDOM.scrollTop` は呼び出しごとに 1 回だけ計算する。
- 終点: Editor は `lineBlockAt(doc.length).bottom + editorOffset`。Preview は描画内容全体（Preview 本文要素。past-end の `paddingBottom` を含まない）の下端のコンテンツ座標とする。最後の `has-data-line` 要素の下端は使わない。脚注（`add-line-number-attribute` は `footnote-label` 以降に `data-line` を付けない）や行番号を持たない末尾要素があっても、Editor の末尾行と Preview の描画末尾が対応するようにするため。始点は両ペインとも 0。
- 同期点が始点と終点だけになる場合（スライド表示など、行番号付き要素がない Preview）は、文書全体の比率による同期に自然に退化する。
- 位置は遅延評価し、1 回の呼び出しの中で同じ index を再計算しない。DOM と CodeMirror には読み取りだけを行い、書き込みはしない。
- `data-line` が数値でない要素は除外する（既存の挙動を踏襲）。

**Dependencies**
- External: `@codemirror/view` の `EditorView`（P0）
- Inbound: useScrollSync（P0）

**Contracts**: Service [x]

```typescript
export const createSyncPoints: (
  view: EditorView,
  previewRoot: HTMLElement,
) => SyncPoints;

export const readViewport: (element: HTMLElement) => PaneViewport;
```

### ロジック

#### createScrollOriginGuard

| Field | Detail |
|-------|--------|
| Intent | 同期で scrollTop を書いたペインから届く次の scroll イベントを 1 回だけ無視する |
| Requirements | 4.2 |

**Contracts**: State [x]

```typescript
export type ScrollOriginGuard = {
  readonly markProgrammatic: (pane: Pane) => void;
  /** Returns true (and clears the mark) if the pane's latest scroll was programmatic. */
  readonly consumeIfProgrammatic: (pane: Pane) => boolean;
};

export const createScrollOriginGuard: () => ScrollOriginGuard;
```
- State model: ペインごとの真偽値。フックの `useRef` に 1 つ保持し、MAIN と READONLY のインスタンス間では共有しない。
- 不変条件: `markProgrammatic` を呼ぶのは scrollTop を実際に書き込むときだけ（`computeSyncScrollTop` が `null` を返したときは呼ばない）。

### フック

#### useScrollSync

| Field | Detail |
|-------|--------|
| Intent | 両ペインの onScroll ハンドラを返し、ガード・アダプタ・計算コアを結線する |
| Requirements | 4.1, 4.2, 4.3 |

**Contracts**: Service [x]

```typescript
export const useScrollSync: (
  codeMirrorKey: GlobalCodeMirrorEditorKey,
  previewRef: RefObject<HTMLDivElement | null>,
) => { scrollEditorHandler: () => void; scrollPreviewHandler: () => void };
```
- 戻り値の形は現行と同じ。呼び出し元は import パスの変更だけで済む。
- EditorView または Preview 要素がまだない場合は何もしない。
- 手順: ガードで起点を判定 → アダプタで同期点とビューポートを作る → `computeSyncScrollTop` → 非 `null` ならガードに記録して scrollTop を書き込む。

**Implementation Notes**
- Risks: Preview の markdown は Editor より遅れて更新される（debounce）。行番号の丸めで範囲外参照を防ぐ。

### スタイル

#### Editor 本文書体

**Implementation Notes**
- 変数の参照（packages/editor）: `.codemirror-editor-container :global(.cm-editor) :global(.cm-scroller)` に `font-size` と `line-height` を追加する。セレクタは 3 クラスなので、CodeMirror base theme の `.ͼ1 .cm-scroller`（2 クラス）より優先される。フォールバックは `1em`（継承と同じ）と `1.4`（CodeMirror 既定）で、変数を定義しないエディタ（コメント・差分など）の見た目は変わらない（3.4）。
- 変数の定義（apps/app）: `.page-editor-editor-container` に定義する。通常編集と読み取り専用の両方がこのクラスを持つ（4.1）。値は font-size `16px`（`.wiki` の font-size）、line-height `bs.$line-height-base`（Preview 本文が継承する Bootstrap 既定）。
- 見出し: `.cm-header-N` は `em` 指定なので本文の 16px に追従し、本文より大きい表示が保たれる（3.3）。
- 検証: 実装時に computed style で、Preview 段落と Editor 本文行の行の高さ・文字サイズが一致することを確認する（3.1, 3.2）。変更前の Editor `.cm-line` の font-size も記録し、文字サイズが実際に変わるかどうかを把握する。リモートカーソルの名前ラベル・アバターが行と重なって読めなくならないことをスモークで確認する（4.5）。

## Error Handling

### Error Strategy
- スクロール同期はベストエフォートの UI 補助で、失敗してもユーザー操作を妨げてはならない。
- 計算コアは例外を投げない。入力の不整合（位置列の非単調、同期点が始点と終点だけ）は、長さ 0 以下の区間の規則と外挿で吸収する。
- 前提が欠ける場合（EditorView 未生成、Preview 要素なし、ペインの高さ 0）は何もせずに戻る（4.3）。
- ログ出力は追加しない（スクロールごとに呼ばれる経路のため）。

## Testing Strategy

`essential-test-design`（観測可能な契約を検証する）と `essential-test-patterns`（Vitest）に従う。

### Unit Tests（`compute-sync-scroll-top.spec.ts`）
- 中央揃え: スクロール量が表示領域の高さの半分以上のとき、ソース中央にある同期点がターゲットの中央に来る scrollTop を返す（1.1, 1.2）
- 比率補間: ソースアンカーが区間の 30% の位置にあるとき、ターゲットでも対応区間の 30% の位置がアンカーに来る（1.3）
- 高さの異なるペイン: `clientHeight` が異なる 2 つのビューポートで、それぞれの中央が揃う（1.4）
- 先頭: ソースの scrollTop 0 でターゲットの scrollTop 0 を返す。scrollTop 0 → H まで単調に増やしたとき、出力が連続かつ非減少になる（2.1, 2.3, 2.4）
- 末尾: ソースが最大 scrollTop のとき、ターゲットが最大 scrollTop に丸められる（2.2）
- 非表示と不変: ターゲットまたはソースの `clientHeight` が 0 のとき、また変化が 1px 未満のときに `null` を返す（4.3, 4.2）
- 非単調な位置列（長さ 0・負の区間）でも例外を投げず、区間の始点を返す（2.4）

### Unit Tests（`scroll-origin-guard.spec.ts`）
- `markProgrammatic(target)` の後、`consumeIfProgrammatic(target)` は 1 回だけ true を返し、2 回目は false になる（4.2）
- ペインごとに独立している（editor への記録が preview の判定に影響しない）（4.2）

### Integration / Smoke（実アプリ、手動）
- 通常編集で、見出し・段落・コードブロック・表・画像を含むページを Editor と Preview の双方からスクロールし、中央の対応箇所が揃う。先頭・末尾で左右が一致する（1.x, 2.x）
- 旧リビジョンの読み取り専用エディタで同じ確認を行う（4.1）
- 画面幅を狭めて Preview を非表示にし、Editor のスクロールが阻害されずエラーも出ない（4.3）
- 協調編集で他ユーザーのカーソル・名前ラベルが読める（4.5）
- コメント入力欄の書体が変わっていない（3.4）

### Performance
- 数千行のページで連続スクロールしてもカクつきが増えないことを確認する。同期点の位置読み取りは 1 イベントあたり O(log n) 回（4.4）。
