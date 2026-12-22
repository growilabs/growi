# Technical Design Document

## Overview

**Purpose**: 編集画面のエディタとプレビューのスクロール同期で、左右の内容が揃う位置（基準位置）を画面中央にする。一番上付近・一番下付近では基準位置を上端・下端へ比例して移し、一方を一番上（一番下）までスクロールしたら、もう一方も一番上（一番下）までスクロールされるようにする。末尾の余白もスクロールの範囲に含める。

**Users**: エディタとプレビューを並べて執筆・確認するユーザー（ページ編集画面、過去リビジョンの読み取り専用表示）。

**Impact**: `apps/app` のスクロール同期（`ScrollSyncHelper.tsx`）を、純粋関数に切り出した新しい実装に置き換える。変更は `apps/app/src/client/components/PageEditor/` の中に閉じる。`packages/editor`、プレビューの描画、エディタ・プレビューの見た目（余白の高さを含む）は変えない。プレビューの末尾の余白（`scroll-past-end`）と `overflow-anchor: none` は #12568 のものをそのまま使う。

### Goals
- 中間では画面中央で左右が揃う（Req 1）。
- 一番上同士・一番下同士が揃い、その間は表示が跳ばない（Req 2.1–2.4, 3, 4.1, 4.2）。
- エディタを操作している間に、図・画像の読み込みなどの描き直しで動いたプレビューの位置を、エディタへ伝えない（Req 4.7）。
- スクロールを続けている間の 1 回の同期の時間が、プレビューのブロックの数に比例しない（Req 4.8）。
- 計算は DOM に依存しない純粋関数として単体テストできる。

### Non-Goals
- エディタ・プレビューのフォントサイズ・行の高さ・余白の高さの変更。
- 入力中のカーソル行基準、内容の変更をきっかけにした再同期。
- 余白を挟んで全域を一致させる方式。
- 同期の設定 UI。
- `packages/editor` の変更（`setDataLine` の整理を含む。research.md の Follow-up を参照）。

## Boundary Commitments

### This Spec Owns
- 基準位置の決定と、基準位置からスクロール量への逆算。
- 行番号の目印から作る、エディタ ↔ プレビューの対応点の列と、その上での位置の変換。
- エディタ・プレビューの計測（スクロール量、表示領域の高さ、内容の末尾、スクロールできる高さ、目印の位置）。読み取りのみ。
- プレビューの目印の位置の使い回しと、プレビューが変わったときの作り直し。
- スクロールイベントを受けて同期先へ書き込むこと、跳ね返りの防止。
- 同期元の決定（ユーザーが最後に操作したペイン）。
- `useScrollSync` フックの契約（引数・戻り値は現行と同じ）。

### Out of Boundary
- `packages/editor` の一切（`setDataLine` 拡張、`scrollPastEnd()`、エディタの拡張構成、スタイル）。`setDataLine` が付ける行の目印は今後スクロール同期では読まないが、拡張自体は残す。
- プレビューの目印を付ける rehype プラグイン（`add-line-number-attribute.ts`）とプレビューの描画。
- 2 ペインのレイアウト、`PageEditor` / `PageEditorReadOnly` のハンドラの登録方法と 25ms の間引き、エディタの末尾の余白（`scrollPastEnd()`）。
- フォント・行の高さ・余白の高さのスタイル。
- プレビューの末尾の余白（`_editor.scss` の `scroll-past-end`）の付け方。

### Allowed Dependencies
- `@growi/editor` が再 export する `@codemirror/view` の `EditorView`（型のみ import。`apps/app` から `@codemirror/*` を直接 import することは biome の `noRestrictedImports` で禁じられている。再 export は `useCodeMirrorEditorIsolated` が返すものと同じ 6.44.2 のクラス）。使うのは `scrollDOM`、`documentTop`、`lineBlockAt`、`state.doc`。
- `@growi/editor/dist/client/stores/codemirror-editor` の `useCodeMirrorEditorIsolated`（現行どおり）。
- プレビューの DOM 上の `has-data-line` クラスと `data-line` 属性（読み取りのみ）。
- プレビューの本文要素（`previewRef` の要素の最初の子要素 = `Preview` の root）の位置と大きさ（読み取りのみ）。
- プレビューの本文要素への `MutationObserver`（目印の位置を読み直す合図として使うだけ）。
- `window` への入力のリスナー（`pointerdown`・`wheel`・`touchstart`・`keydown`。すべて capture・passive）。フックが登録・解除する。`PageEditor` / `PageEditorReadOnly` の `onScroll` の登録方法は変えない。
- プレビューのスクロール要素の `overflow-anchor: none`（`_editor.scss`）。外すと、最後に操作したのがプレビューのとき、ほかの人が上のほうに追記しただけでエディタが動く。
- 純粋関数のモジュール（`types`、`scroll-anchor`、`sync-map`、`compute-target-scroll-top`）は、DOM と CodeMirror のどちらにも依存しない。

### Revalidation Triggers
- プレビューの目印の付け方の変更（クラス名・属性名、対象タグ、行番号が 1 始まりであること）。Marp のスライドの目印は 0 始まりで、1 行のずれを許容している（research.md「プレビュー側の目印」）。
- プレビューに渡す Markdown とエディタの文書とで、行番号がずれる変更（Front Matter の除去など）。
- 編集画面のペイン構成の変更（スクロールする要素が `previewRef` の要素や `scrollDOM` でなくなる場合）。
- `scrollPastEnd()` の高さの決め方、またはプレビューの末尾の余白（`_editor.scss` の `scroll-past-end`）の高さの変更。末尾の余白は一番下同士を揃える範囲の一部で、余白の中は高さの比率で対応させるので、余白の高さが左右で大きく違うようになると、一番下付近での左右の見え方が変わる。
- `Preview` の DOM 構造の変更（本文要素が `previewRef` の要素の最初の子要素でなくなる場合）。
- `useScrollSync` を使う画面の追加、または 25ms の間引きの変更（Req 4.6, 4.8）。
- スクロールやマウスの位置に応じて、プレビューの本文要素の中の要素の属性・クラス・子要素を書き換える機能の追加（遅延読み込み、ホバーで付け替えるクラスなど。プラグインによるものを含む）。目印の監視の通知になり、スクロールしているだけで同期のたびに目印を読み直すようになる（Req 4.8。research.md の Risks「スクロールしているだけで読み直しが続く」）。
- どちらかのペインを、ユーザーの操作なしに自動でスクロールさせる機能の追加。最後に操作したのがもう一方のペインだと同期されない（Req 4.3, 4.7）。
- エディタに高さ 0 の行を作る機能（折りたたみ、行を隠すブロックの装飾など）の追加。対応点の列がエディタ側で真に増加するという前提（sync-map）が崩れる。

## Architecture

### Existing Architecture Analysis
- `PageEditor` と `PageEditorReadOnly` が `useScrollSync(codeMirrorKey, previewRef)` を呼び、返ってきた 2 つのハンドラを 25ms で間引いて、エディタとプレビューの `onScroll` に渡す。この契約は変えない。
- 現行の計算は DOM の `getBoundingClientRect` に直接結びつき、基準線はモジュール全体で共有する変数にある（詳細は research.md の「現行ロジックの計算」）。

### Architecture Pattern & Boundary Map

```mermaid
graph LR
  subgraph apps_app[apps/app PageEditor]
    PE[PageEditor] --> Hook
    PER[PageEditorReadOnly] --> Hook
    subgraph scroll_sync[scroll-sync]
      Hook[useScrollSync] --> Measure[measure]
      Hook --> Compute[computeTargetScrollTop]
      Hook --> Reader[preview-marker-reader]
      Compute --> Anchor[scroll-anchor]
      Compute --> Map[sync-map]
    end
  end
  Measure -. read only .-> CM[EditorView]
  Measure -. read only .-> DOM[Preview DOM]
  Reader -. read and observe .-> DOM
```

- **パターン**: 「計測（アダプタ）→ 純粋な計算 → 書き込み（フック）」の 3 段。計測は数値のスナップショットを作るだけ、計算はそのスナップショットから同期先のスクロール量を返すだけ、フックはイベント処理と書き込みだけを持つ。
- **既存パターンの踏襲**: フックの公開 API は現行と同じ。モジュールは barrel（`index.ts`）で `useScrollSync` だけを公開する。
- **新しい部品を置く理由**: 純粋関数として単体テストするため（テスト環境の happy-dom では要素の位置がすべて 0 になる）。
- **実装の進め方**: `/kiro-impl` の手順どおり、最終レビューの前に `/simplify` を通す（`.claude/rules/kiro-impl-orchestration.md` §6）。この spec では、同じ結果を出すなら少ないコードの方を選ぶ。補正や状態機械を持たない設計（research.md の Decision「エディタへの補正は行わない」「最後に操作したペインだけが、もう一方を動かす」）は、そのために選んだものである。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React（既存） | `useScrollSync` フック | 契約は不変 |
| Editor | `@codemirror/view` 6.44.2（既存） | 行の位置・内容の末尾の取得 | 読み取り API のみ |
| Browser API | `MutationObserver` | プレビューの目印の位置を読み直す合図 | 新しい依存は無い |
| Test | Vitest（既存）、Playwright（既存） | 純粋関数とフックのテスト、実ブラウザで左右が揃うことの確認 | 新しい依存は無い |

## File Structure Plan

### Directory Structure
```
apps/app/src/client/components/PageEditor/
└── scroll-sync/
    ├── index.ts                         # 公開 API: useScrollSync のみ
    ├── types.ts                         # ScrollMetrics / LineMarker / ScrollSyncSnapshot / ScrollSide（複数のモジュールが使う型）
    ├── scroll-anchor.ts                 # 純粋: 基準線の位置、基準線 → スクロール量の逆算
    ├── scroll-anchor.spec.ts
    ├── sync-map.ts                      # 純粋: 目印の正規化、対応点の列の上での位置の変換（二分探索）
    ├── sync-map.spec.ts
    ├── compute-target-scroll-top.ts     # 純粋: スナップショット → 同期先のスクロール量
    ├── compute-target-scroll-top.spec.ts
    ├── preview-marker-reader.ts         # アダプタ: プレビューの目印の位置の読み取りと使い回し
    ├── preview-marker-reader.spec.ts    # 先頭に `// @vitest-environment happy-dom`
    ├── measure.ts                       # アダプタ: EditorView / プレビュー DOM → スナップショット
    ├── use-scroll-sync.ts               # フック: イベント処理、入力のリスナー、書き込み
    └── use-scroll-sync.spec.ts          # 先頭に `// @vitest-environment happy-dom`（app-unit プロジェクトの既定は node 環境のため）
apps/app/playwright/23-editor/
└── scroll-sync.spec.ts                  # 実ブラウザで、中央と一番下で左右が揃うこと（Req 1, 2.1, 2.2）
```

### Modified Files
- `apps/app/src/client/components/PageEditor/ScrollSyncHelper.tsx` — 削除（`scroll-sync/` に置き換え）。
- `apps/app/src/client/components/PageEditor/PageEditor.tsx` — `useScrollSync` の import 元を `./scroll-sync` に変える。それ以外は変えない。
- `apps/app/src/client/components/PageEditor/PageEditorReadOnly.tsx` — 同上。
- `apps/app/src/styles/_editor.scss` — `overflow-anchor: none` の理由のコメントを、新しい同期の条件に合わせる。指定は変えない。

## System Flows

```mermaid
sequenceDiagram
  participant U as User
  participant S as Source pane
  participant H as useScrollSync
  participant K as preview-marker-reader
  participant M as measure
  participant C as computeTargetScrollTop
  participant T as Target pane
  U->>H: 入力（window のリスナー）
  Note over H: 最後に操作したペインとして覚える
  U->>S: scroll
  S->>H: onScroll (throttled 25ms)
  Note over H: 最後に操作したペインでなければ、ここで終了する（Req 4.3, 4.7）
  H->>K: 目印を読む（プレビューが変わっていなければ前回の結果）
  K-->>H: markers
  H->>M: スナップショットを取る（markers を渡す）
  M-->>H: ScrollSyncSnapshot or null
  H->>C: (snapshot, source)
  C-->>H: 同期先のスクロール量
  opt 同期先の現在値と 1px 以上違う
    H->>T: scrollTop を書き込む
  end
```

- **同期元の決定（Req 4.3, 4.4, 4.7）**: `scroll` イベントには原因の情報が無い。同期で動いたスクロール、CodeMirror が測り直しで自ら動かしたスクロール、描き直しで位置が変わったスクロールは、どれもユーザーの操作と区別できない（research.md「跳ね返り防止のフラグ」「描き直しで起きるプレビューのスクロール」）。そのため、スクロールの原因になる入力を見て、ユーザーが最後に操作したペインのスクロールだけを同期する。
  - 初めは「エディタ」とする。
  - `window` で `pointerdown`・`wheel`・`touchstart`・`keydown` を受け、対象がプレビューの中なら「プレビュー」、外なら「エディタ」を覚える。`pointerdown` はどのボタンでもよい（中ボタンの自動スクロールも追従する）。
  - 対象が `document.body` のときは変えない。プレビューをクリックするとフォーカスが `body` に移るので、続く PageDown などは直前の操作の続きとして扱う。
  - プレビューの中の `iframe` にポインタが入ったとき（`pointerover`）も「プレビュー」とする。`iframe` の上でのホイールやタッチは `iframe` の中の文書に届き、`window` のリスナーでは受けられないため。`iframe` 以外の要素にポインタが入っただけでは変えない。
  - リモートカーソルへの移動は、プレビューの外にあるユーザーのアイコンのクリックで始まるので、エディタを同期元として扱う。
  - リスナーをプレビューの要素に直接付けないのは、フックの effect が動いた時点でプレビューの要素がまだ無いことや、後から付け外しされることがあるため（`PageEditor` が描画の設定を読み込む前、`PageEditorReadOnly` が最新のリビジョンを表示する場合など）。
  - 書き込みで状態を変えないので、値が変わらず書き込まなかった場合も、ユーザーの次のスクロールは必ず同期の判定にかかる（Req 4.4）。
- **一番下同士（Req 2.2）**: 同期元が一番下にあると、同期先のスクロール量は同期先の一番下（`scrollHeight − clientHeight`）になる。エディタの高さの一部は CodeMirror の推定値だが、書き込んだ後に CodeMirror が測り直しても、画面の一番上の行を動かさないように位置を調整するので、一番下では最終行と余白が見えたままになる（research.md の Decision「エディタへの補正は行わない」）。
- **何もしない場合（Req 4.5）**: エディタのインスタンスかプレビューの要素が無い、またはスナップショットを取れないときは書き込まない。同期先のスクロールできる量が 0 のときは一番上（0）に置き、すでに一番上なら書き込まない（Req 3.2）。

## Requirements Traceability

| Requirement | Summary | Components | Flows |
|-------------|---------|------------|-------|
| 1.1, 1.2 | 中間では中央で揃う（両方向） | scroll-anchor, sync-map, computeTargetScrollTop | 同期フロー |
| 1.3 | ブロック内は高さの比率で対応 | sync-map（区間内の線形補間。内容の末尾の点と一番下の点も含む） | — |
| 1.4 | 見た目を変えない | measure / preview-marker-reader（読み取りと監視のみ） | — |
| 2.1 | 一番上同士 | scroll-anchor（`s = 0` で基準線 0）、sync-map（先頭点 `{0,0}`）、computeTargetScrollTop | — |
| 2.2 | 一番下同士 | scroll-anchor（`s ≥ R` で基準線 `scrollHeight`、逆算は `[0, R]`）、sync-map（最後の点 `{editor.scrollHeight, preview.scrollHeight}`）、measure（`R` に末尾の余白を含める） | 同期フロー |
| 2.3, 2.4 | 端での基準位置の比例移行 | scroll-anchor（`R > H` の端の区間） | — |
| 2.5 | プレビューの末尾の余白が常に付く | #12568 の `scroll-past-end`（この spec では変えない） | — |
| 3.1 | 短い文書は比例 | scroll-anchor（`R ≤ H`） | — |
| 3.2 | スクロールできる量が 0 の同期先は一番上に置く | scroll-anchor（`R ≤ 0` で `scrollTopForAnchor` が 0）、use-scroll-sync（現在値と 1px 未満の差なら書き込まない） | 同期フロー |
| 3.3 | 目印が無いときは全体の比率 | sync-map（先頭点・内容の末尾の点・最後の点だけの列） | — |
| 4.1, 4.2 | 単調・連続 | scroll-anchor（連続・単調増加の区分線形）、sync-map（正規化した単調な列）、computeTargetScrollTop（両者の合成）。4.1 の但し書きは、エディタを大きく飛ばしたときの同期の、次のプレビューへの同期（research.md の Risks） | 同期フロー |
| 4.3 | 跳ね返り防止 | use-scroll-sync（最後に操作したペインのスクロールだけを同期する） | 同期フロー |
| 4.4 | ユーザーの次のスクロールを取りこぼさない | use-scroll-sync（書き込みで状態を変えない。値が変わらない書き込みをしない） | 同期フロー |
| 4.5 | 準備前は何もしない | measure（null）、use-scroll-sync | 同期フロー |
| 4.6 | スクロール中も追従 | use-scroll-sync（スクロールイベントごとに同期。慣性スクロールの間も、最後に操作したペインは変わらない）。既存の 25ms 間引きを維持（呼び出し側は変更しない） | 同期フロー |
| 4.7 | 描き直しで動いたプレビューの位置をエディタへ伝えない | use-scroll-sync（同上）、`overflow-anchor: none` | 同期フロー |
| 4.8 | スクロール中の同期の時間をブロックの数に比例させない | preview-marker-reader（プレビューが変わるまで目印の位置を使い回す）、sync-map（二分探索で必要な区間だけを求め、`editorTopOfLine` の呼び出しを O(log N) に抑える）、measure（目印の要素を読まない） | 同期フロー |
| 5.1 | 両画面で同じ挙動 | use-scroll-sync（`PageEditor` / `PageEditorReadOnly` 共通）、measure（末尾の余白の有無を同じ式で扱う） | — |
| 5.2 | プレビュー非表示時はエディタに影響しない | measure（プレビューの表示領域の高さが 0 なら null）、use-scroll-sync（null なら書き込まない）。非表示のプレビューではスクロールイベントが起きないので、エディタへは書き込まない | 同期フロー |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Contracts |
|-----------|-------|--------|--------------|-----------|
| types | 型 | スナップショットと目印の型 | — | State |
| scroll-anchor | 純粋 | 基準線の位置と逆算 | 1.1, 1.2, 2.1–2.4, 3.1, 3.2, 4.1, 4.2 | Service |
| sync-map | 純粋 | 目印の正規化と位置の変換 | 1.1, 1.2, 1.3, 2.1, 2.2, 3.3, 4.1, 4.2, 4.8 | Service |
| computeTargetScrollTop | 純粋 | 同期先のスクロール量を決める | 1.1, 1.2, 2.1, 2.2, 3.2, 4.1 | Service |
| preview-marker-reader | アダプタ | 目印の位置の読み取りと使い回し | 4.8 | Service |
| measure | アダプタ | スナップショットを取る | 1.4, 2.2, 4.5, 4.8, 5.1, 5.2 | Service |
| useScrollSync | フック | イベント処理、最後に操作したペインの記録、書き込み | 3.2, 4.3–4.8, 5.1, 5.2 | — |

### 型（types.ts）

```typescript
/** Positions are in the pane's scroll coordinates (0 = top of scrollable content). */
export interface ScrollMetrics {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  /** Scroll coordinate of the content's bottom edge, excluding any scroll-past-end padding. */
  readonly contentEnd: number;
  /** Full scrollable height, including any scroll-past-end padding. */
  readonly scrollHeight: number;
}

/** A preview block's Markdown start line (1-based) and its top in preview scroll coordinates. */
export interface LineMarker {
  readonly line: number;
  readonly top: number;
}

export type ScrollSide = 'editor' | 'preview';

export interface ScrollSyncSnapshot {
  readonly editor: ScrollMetrics;
  readonly preview: ScrollMetrics;
  /** Normalized: strictly increasing in both line and top (see normalizeMarkers). */
  readonly markers: readonly LineMarker[];
  readonly editorLineCount: number;
  /** Top of an editor line (1..editorLineCount) in editor scroll coordinates. Called lazily. */
  readonly editorTopOfLine: (line: number) => number;
}
```

### 純粋関数

#### scroll-anchor

```typescript
export const anchorPosition: (metrics: ScrollMetrics) => number;
export const scrollTopForAnchor: (anchor: number, metrics: ScrollMetrics) => number;
```

- `R = max(0, scrollHeight − viewportHeight)`（要件の「スクロールできる量」。末尾の余白を含む）、`H = viewportHeight`、`s = clamp(scrollTop, 0, R)`。
- `anchorPosition = s + r·H`。`r` は次で決める。
  - `R ≤ 0`: `0`
  - `R ≤ H`: `s / R`（Req 3.1）
  - `s < H/2`: `s / H`（Req 2.3）
  - `s > R − H/2`: `1 − (R − s) / H`（Req 2.4）
  - それ以外: `0.5`（Req 1.1, 1.2）
- `scrollTopForAnchor` は上の逆関数。`y = clamp(anchor, 0, R + H)` として次で決め、結果は `[0, R]` に収まる。
  - `R ≤ 0`: `0`
  - `R ≤ H`: `y · R / (R + H)`
  - `y < H`: `y / 2`
  - `y > R`: `(y − H + R) / 2`
  - それ以外: `y − H/2`
- 不変条件:
  - `anchorPosition` は `scrollTop` に対して連続で単調非減少（Req 4.1, 4.2）。
  - `R > 0` で `s ∈ [0, R]` のとき `scrollTopForAnchor(anchorPosition(m), m) = s`。
  - `anchorPosition` は `s = 0` で `0`、`s ≥ R` で `scrollHeight`（`R > 0` のとき。Req 2.1, 2.2）。

#### sync-map

```typescript
export const normalizeMarkers: (markers: readonly LineMarker[]) => readonly LineMarker[];

export const mapPosition: (
  snapshot: ScrollSyncSnapshot,
  position: number,
  from: ScrollSide,
) => number;
```

- `normalizeMarkers`（目印を読み直すときに 1 回だけ呼ぶ）:
  - 直前に残した目印より `line` と `top` の両方が真に大きい目印だけを、先頭から順に残す。最初の比較相手は `{ line: 1, top: 0 }`（先頭点 `{0,0}` が 1 行目の始まりを表すので、1 行目の目印と `top ≤ 0` の目印は残らない）。
  - 同じ行から始まる入れ子のブロック（引用の中の段落など）は、外側（先に現れる方）だけが残る。
  - 位置が実際より大きい目印が 1 つあると、それより後の正しい目印がまとめて捨てられ、その範囲は比例配分になる。表示上の箱を持たない目印（閉じた `<details>` の中のブロック、`display: none` の要素など）は位置がスクロールに連動する偽の値になるため、preview-marker-reader の段階で除く。それ以外に該当する要素は見つかっていない（research.md の Trade-offs）。
- `mapPosition`:
  - 次の点の列の上で、`from` 軸の `position` を相手の軸へ線形補間で変換する（Req 1.3）。
    1. 先頭点 `{editor: 0, preview: 0}`。
    2. `markers` のうち、`line ≤ editorLineCount` かつ `top < preview.contentEnd` のもの（`markers` は `line`・`top` とも昇順なので、範囲は二分探索で決まる）。エディタ側の値は `editorTopOfLine(line)`。
    3. 内容の末尾の点 `{editor.contentEnd, preview.contentEnd}`。次の最後の点より両軸とも真に小さいときだけ含める（過去リビジョンの表示のように末尾の余白が無いと最後の点と重なるので含めない）。
    4. 最後の点 `{editor.scrollHeight, preview.scrollHeight}`。
  - 列は両軸とも真に増加する。プレビュー側は `normalizeMarkers` と 2 の範囲による。エディタ側は、行番号が真に増加し、CodeMirror の行の高さが正であることによる（Revalidation Triggers）。念のため、長さ 0 の区間に当たったときは区間の始点の値を返し、0 で割らない。
  - 点の列は配列として作らない。点 `k` の値をその場で求め、`from` 軸で二分探索して `position` を含む区間を見つける。エディタ側の値を求める `editorTopOfLine` の呼び出しは、1 回の変換で `⌈log2(点の数)⌉ + 2` 回以内になる（探索の分と、見つけた区間の両端の分。Req 4.8）。
  - `position` は `from` 軸の `[0, scrollHeight]` に収める。
  - 目印が無いときは、先頭点・内容の末尾の点・最後の点だけの列になる（Req 3.3）。
- 不変条件: `mapPosition` は `position` に対して連続で単調増加。先頭点同士、内容の末尾同士、最後の点同士が対応する（Req 2.1, 2.2）。

#### computeTargetScrollTop

```typescript
export const computeTargetScrollTop: (
  snapshot: ScrollSyncSnapshot,
  source: ScrollSide,
) => number;
```

- 同期元の `anchorPosition` → `mapPosition(snapshot, ·, source)` → 同期先の `scrollTopForAnchor`。
- 同期元の `R ≤ 0`（スクロールできない）のときは基準線が 0 になり、同期先は一番上に置かれる。スクロールできないペインでスクロールイベントが起きるのは、内容が縮んで位置が 0 に切り詰められたときだけなので、Req 2.1 と同じ結果になる。
- 同期先の `R ≤ 0` は特別扱いしない。`scrollTopForAnchor` が 0 を返すので、同期先は一番上に置かれる（Req 3.2）。

### アダプタ

#### preview-marker-reader

```typescript
export interface PreviewMarkerReader {
  /** Normalized markers of the preview body, in `root` scroll coordinates. */
  readonly read: (root: HTMLElement) => readonly LineMarker[];
  readonly dispose: () => void;
}

export const createPreviewMarkerReader: () => PreviewMarkerReader;
```

- 目印の位置はスクロール座標で持つので、スクロールしても変わらない。プレビューの内容か配置が変わるまで、前回読んだ目印を返す（Req 4.8。research.md の Decision「目印の位置の使い回し」）。
- 本文要素は `root.firstElementChild`（measure と同じ）。無ければ空の列を返す。
- 次のどれかに当たれば、その場で読み直す。
  - 本文要素が、前回と違う要素である（監視も付け直す）。
  - 前回読んだ後に、本文要素への `MutationObserver`（`subtree`・`childList`・`attributes`・`characterData`）の通知が来た。入力による描き直しは、大きさが変わらなくてもこれで捉える。
  - 本文要素の幅か高さが、前回と違う。図・画像の読み込み、`<details>` の開閉、ペインの幅の変化はこれで見つける。
- 読み直し: `has-data-line` 要素のうち、`data-line` が正の整数で、表示上の箱を持つもの（`getClientRects()` が空でないもの）について、最初の矩形で `top = rect.top − rootRect.top + root.scrollTop` を求め、`normalizeMarkers` に通す。
- フックがアンマウント時に `dispose` を呼び、監視を外す。

#### measure

```typescript
export const measureSnapshot: (
  view: EditorView,
  previewRoot: HTMLElement,
  markers: readonly LineMarker[],
) => ScrollSyncSnapshot | null;
```

- **エディタ**:
  - `scroller = view.scrollDOM`、`offset = view.documentTop − scroller.getBoundingClientRect().top + scroller.scrollTop`。
  - `editorTopOfLine(n) = offset + view.lineBlockAt(doc.line(n).from).top`。呼び出し側（sync-map）が必要な行だけを呼ぶ。
  - `contentEnd = offset + view.lineBlockAt(doc.length).bottom`、`scrollHeight = scroller.scrollHeight`（`scrollPastEnd` の余白を含む）、`viewportHeight = scroller.clientHeight`、`editorLineCount = doc.lines`。
- **プレビュー**:
  - プレビューの `clientHeight` が 0（画面幅が狭くプレビューが表示されていない）なら、すぐ `null` を返す（Req 5.2）。
  - 本文要素 `body = root.firstElementChild`（`Preview` の root）。無ければ `null`。
  - `contentEnd = bodyRect.bottom − rootRect.top + root.scrollTop`。末尾の余白（`scroll-past-end` の `::after`）は本文要素の外にあるので、余白の無い過去リビジョンの表示も同じ式で扱える（Req 5.1）。
  - `scrollHeight = root.scrollHeight`、`viewportHeight = root.clientHeight`、`markers` は呼び出し側（フック）が preview-marker-reader から取って渡す。
- 読む DOM は、両ペインの要素と本文要素の位置・大きさだけで、目印の要素は読まない（Req 4.8）。
- 読み取りだけを行い、DOM・エディタの状態を変更しない。
- 呼び出し側（フック）は、エディタのインスタンスとプレビューの要素の両方が取れたときだけ呼ぶ。

### フック

#### useScrollSync（use-scroll-sync.ts）

```typescript
export const useScrollSync: (
  codeMirrorKey: GlobalCodeMirrorEditorKey,
  previewRef: RefObject<HTMLDivElement | null>,
) => { scrollEditorHandler: () => void; scrollPreviewHandler: () => void };
```

- 契約は現行と同じ。呼び出し側（`PageEditor`、`PageEditorReadOnly`）は import 元を変えるだけ。
- 状態（それぞれ `useRef`）: 最後に操作したペイン（`ScrollSide`、初めは `'editor'`）と `PreviewMarkerReader`。書き込みを覚える状態は持たない。
- 各ハンドラの手順:
  1. 自分のペインが最後に操作したペインでなければ終了する（Req 4.3, 4.7）。エディタのインスタンスかプレビューの要素が取れないときも終了する（Req 4.5）。
  2. `read` で目印を取り、`measureSnapshot` → `computeTargetScrollTop` で同期先のスクロール量を求める。スナップショットが `null` なら終了する（Req 4.5, 5.2）。
  3. 同期先の現在の scrollTop と 1px 以上違うときだけ書き込む（Req 3.2, 4.4）。
- 入力のリスナー（System Flows「同期元の決定」）を `useEffect` で登録し、アンマウント時に解除する。

## Error Handling

- 計測できない — 何もしない（例外を投げない、ログも出さない。スクロールのたびに起きうる正常な状態のため）。
- 目印の `data-line` が不正 — その目印を捨てる。
- 長さ 0 の区間 — 列の作り方で生じない。生じた場合も区間の始点の値を返し、0 除算は起こさない。

## Testing Strategy

### Unit Tests
- 要件 1.4（見た目を変えない）はテストを置かない。スタイルのファイルを変更しないこと（File Structure Plan）を、レビューで差分に含まれないことにより確かめる。
- **scroll-anchor**:
  - `s = 0` で基準線 `0`、`s = R` で基準線 `scrollHeight`（Req 2.1, 2.2）。
  - `s ∈ [H/2, R − H/2]` で基準線 `s + H/2`（Req 1.1）。
  - `R > H` で `s = H/4` なら `r = 0.25`、残りのスクロール量が `H/4` なら `r = 0.75`（Req 2.3, 2.4）。
  - `s = H/2` と `s = R − H/2` の境目の前後で値が連続する（Req 4.2）。
  - `R ≤ H` では `r = s / R`、`R = H` で両方の式が一致する（Req 3.1）。
  - 逆算の結果は `[0, R]` に収まる。往復 `scrollTopForAnchor(anchorPosition(m), m) = s`。
- **sync-map**:
  - `normalizeMarkers`: 減少する目印、直前と同じ行・同じ位置の目印（同じ行の入れ子のブロック）、1 行目の目印、`top ≤ 0` の目印を捨て、`line`・`top` とも真に増加する。
  - `mapPosition`:
    - 区間内の線形補間（Req 1.3）。入れ子のブロック（引用 > 段落）を含む文書で、変換が入れ子の行の前後で連続する（Req 4.2）。
    - 内容の末尾同士、最後の点（`scrollHeight`）同士が対応し、末尾の余白の中は余白の高さの比率で対応する（Req 2.2）。
    - 末尾の余白が無い（`contentEnd = scrollHeight`）ペインを含んでも、0 除算せず、最後の点同士が対応する（Req 5.1）。
    - `editorLineCount` を超える行の目印と、`preview.contentEnd` 以降の目印を使わない。
    - 目印が無いと先頭点・内容の末尾・最後の点だけで変換する（Req 3.3）。範囲外の入力は端に収める。
    - 目印が 350 / 1,000 / 5,000 個のとき、1 回の変換での `editorTopOfLine` の呼び出しが `⌈log2(点の数)⌉ + 2` 回以内（Req 4.8）。
- **computeTargetScrollTop**:
  - 中間で、同期元の中央の内容が同期先の中央に来るスクロール量を返す（Req 1.1, 1.2）。
  - 同期元が一番上なら `0`、一番下なら同期先の `R`（両方向。Req 2.1, 2.2）。
  - 同期先の `R ≤ 0` で `0`（Req 3.2）。
  - 同期元のスクロール量を増やしていくと、結果が単調非減少（Req 4.1）。
- **measure**: テスト環境の happy-dom では要素の位置と表示領域の高さがすべて 0 になる（表示領域の高さが 0 なので常に `null` を返す）ため、単体テストの対象にしない。座標の変換（エディタのオフセット、内容の末尾）は、下の Playwright のテストと手動スモークで確かめる。

### Integration Tests
ここでの結合テストは、フックと純粋関数を組み合わせて確かめるテストを指す。`scroll-sync/use-scroll-sync.spec.ts` に書き、app-unit プロジェクト（happy-dom を指定）で実行する。MongoDB を使う `*.integ.ts` は作らない。

- **useScrollSync**（`measure` をモックしてスナップショットを与え、ペインの scrollTop を操作する）:
  - 入力の前は、エディタからプレビューへ同期する。
  - プレビューでの `wheel`・タッチ・キー・主ボタン・中ボタンの後は、プレビューからエディタへ同期する（Req 1.2, 4.6）。
  - 最後に操作したのがエディタなら、プレビューのハンドラが呼ばれてもエディタへ書き込まない（Req 4.3, 4.7）。最後に操作したのがプレビューなら、CodeMirror の調整を模したエディタのハンドラの呼び出しでプレビューへ書き込まない（Req 4.3）。
  - 両ペインの外を操作した後のエディタのスクロールは、プレビューへ同期する（リモートカーソルへの移動を模す）。
  - `document.body` 宛てのキーは、直前に操作したペインの続きとして扱う（プレビュー・エディタの両方）。
  - ポインタがプレビューの中の `iframe` に入った後は、プレビューからエディタへ同期する。ほかの要素に入っただけでは同期しない。
  - 書き込む値と現在値の差が 1px 未満なら書き込まず、続くスクロールで同期が行われる（Req 4.4）。
  - フックを呼んだ後に付いたプレビューの要素の中の入力も、プレビューの操作として扱う。
  - エディタのインスタンスかプレビューの要素が無いとき、またはスナップショットが取れないとき、どちらにも書き込まない（Req 4.5）。
- **preview-marker-reader**（`getBoundingClientRect` / `getClientRects` を差し替えた happy-dom の要素で確かめる）:
  - 目印をスクロール座標で返し、表示上の箱を持たない要素と、`data-line` が正の整数でない要素を除く。
  - プレビューが変わっていなければ、スクロールしても目印の要素を読み直さない（Req 4.8）。
  - 大きさの変わらない内容の変化、幅だけ・高さだけの変化、本文要素の差し替えの後は、新しい位置を返す。

### E2E Tests（Playwright）
- `scroll-sync.spec.ts`: 見出しを並べた小さなページで、エディタ・プレビューのそれぞれをホイールで動かし、一番上同士、中間での中央同士、一番下同士が揃い、一番下でプレビューの最後の内容が見えることを確かめる（Req 1.1, 1.2, 2.1, 2.2）。末尾の余白が二重になったときも、このテストが失敗する。
- 処理時間は自動テストで測らない。CI のマシンの速さで値が変わり、マージキューの時間も使うため。試作の計測値は research.md の Decision「目印の位置の使い回し」にある。

### E2E/UI Tests（手動スモーク）
- 長い文書（見出し・段落・リスト・表・画像・コードブロックを含む）で、エディタ・プレビューのそれぞれをスクロールし、中間では中央で同じ箇所が並ぶこと（Req 1）。
- 編集画面を開いた直後に、プレビューを一番下までスクロールすると、最後の内容が上端付近に来ること（Req 2.5）。
- 一番上同士・一番下同士が揃うこと。ページの編集画面で、エディタを一番下までスクロールすると最終行が上端付近に来て、プレビューも一番下まで動き、最後の内容が上端付近に来ること。プレビューを一番下までスクロールしたときも、エディタが一番下まで動くこと（Req 2.1, 2.2）。
- 長い文書でプレビューを一番下まで一気に飛ばしたとき、エディタが一番下（最終行が上端付近）に止まること（Req 2.2）。ずれが目立つ場合は、research.md の Decision「エディタへの補正は行わない」の Follow-up に従う。
- 端の移行区間をゆっくりスクロールして、表示が跳ばないこと（Req 4.2）。内容の末尾が見えている辺りから一番下へスクロールしても、相手側が引き戻されないこと（Req 4.1）。
- 閉じた `<details>` を含む文書で、その前後をスクロールしても対応が跳ばず、逆戻りしないこと（Req 1.3, 4.1, 4.2）。`<details>` を開閉した後も対応がずれないこと（目印の読み直し）。
- Marp のスライドのページで、同期が従来と同程度に追従すること（1 行のずれは許容。research.md「プレビュー側の目印」）。
- 短い文書（1 画面に少し収まらない程度）で、自然に追従すること（Req 3.1）。
- 過去リビジョンの読み取り専用表示（どちらのペインにも末尾の余白が無い）でも、ページの編集画面と同じ考え方で一番上同士・一番下同士が揃うこと（Req 5.1）。
- 画面幅を狭めてプレビューを隠した状態で、エディタのスクロールが従来どおりであること（Req 5.2）。
- 長い文書の末尾に PlantUML の図を置き、図を編集し続けても、エディタのスクロール位置とカーソルが動かないこと（Req 4.7）。PlantUML の GET / POST の両方で、書きかけの記述でエラーの画像・文言に変わる場合を含む。PlantUML サーバーを使えない環境では、末尾に大きな画像や mermaid の図を置いて同じことを確かめる。
- プレビューを、ホイール、スクロールバーのドラッグ、キー操作（プレビューをクリックしてから PageDown など）、中ボタンの自動スクロール（Windows）、タッチの慣性スクロール（タブレット）で動かしたとき、エディタが追従し続け、プレビューが引き戻されないこと（Req 1.2, 4.3, 4.6）。
- プレビューを操作した直後に、ユーザーのアイコンをクリックしてリモートカーソルへ移動すると、プレビューが追従すること（Adjacent expectations）。
- 末尾付近を編集しているときに、ほかの人が上のほうに段落を足しても、エディタが引き戻されないこと（Req 4.7。#12568 の再現手順）。
- 編集画面を開いた直後（描画の設定を読み込む前にフックが動いた場合）や、過去リビジョンの表示を切り替えた後でも、プレビューのスクロールでエディタが追従すること（Req 1.2, 5.1）。
- 入力でプレビューが描き直された後や、画像が読み込まれた後にスクロールしても、対応がずれないこと（目印の読み直し）。

## Performance & Scalability
- スクロールイベントは既存の 25ms 間引きのまま。
- スクロールを続けている間の 1 回の同期の処理量: 両ペインの要素・本文要素の位置と大きさの読み取りが定数回、二分探索が O(log N)、`lineBlockAt` が O(log N) 回（1 回あたり O(log L)、L は文書の行数）。
- プレビューが変わった直後の最初の同期だけは、目印を読み直すので O(N) になる（目印 1 つにつき `getClientRects` 1 回）。描き直しそのもの（文書全体の Markdown の変換と描画）も O(N) で、`PageEditor` の間引き（100ms の debounce と 150ms の throttle）を経るので、キー入力ごとには起きない。
- 書き込みは 1 回の同期につき同期先への 1 回だけで、補正のための 2 回目の計測は無い。
