# Technical Design Document

## Overview

**Purpose**: 編集画面のエディタとプレビューのスクロール同期で、左右の内容が揃う位置（基準位置）を画面中央にする。文書の先頭付近・末尾付近では基準位置を上端・下端へ比例して移し、先頭同士・末尾同士を揃える。

**Users**: エディタとプレビューを並べて執筆・確認するユーザー（ページ編集画面、過去リビジョンの読み取り専用表示）。

**Impact**: `apps/app` のスクロール同期（`ScrollSyncHelper.tsx`）を、純粋関数に切り出した新しい実装に置き換える。変更は `apps/app/src/client/components/PageEditor/` の中に閉じる。`packages/editor`、プレビューの描画、エディタ・プレビューの見た目は変えない。

### Goals
- 中間では画面中央で左右が揃う（Req 1）。
- 先頭では先頭同士、末尾では末尾同士が揃い、その間は表示が跳ばない（Req 2, 3, 4）。
- 計算は DOM に依存しない純粋関数として単体テストできる。

### Non-Goals
- エディタ・プレビューのフォントサイズ・行の高さ・余白の変更。
- 入力中のカーソル行基準、内容の変更をきっかけにした再同期。
- 余白を挟んで全域を一致させる方式。
- 同期の設定 UI。
- `packages/editor` の変更（`setDataLine` の整理を含む。research.md の Follow-up を参照）。

## Boundary Commitments

### This Spec Owns
- 基準位置の決定と、基準位置からスクロール量への逆算。
- 行番号の目印から作る、エディタ ↔ プレビューの対応点の列と、その上での位置の変換。
- エディタ・プレビューの計測（スクロール量、表示領域の高さ、内容の末尾、目印の位置）。読み取りのみ。
- スクロールイベントを受けて同期先へ書き込むこと、跳ね返りの防止、エディタへ書き込んだ後の 1 回の補正。
- `useScrollSync` フックの契約（引数・戻り値は現行と同じ）。

### Out of Boundary
- `packages/editor` の一切（`setDataLine` 拡張、`scrollPastEnd()`、エディタの拡張構成、スタイル）。`setDataLine` が付ける行の目印は今後スクロール同期では読まないが、拡張自体は残す。
- プレビューの目印を付ける rehype プラグイン（`add-line-number-attribute.ts`）とプレビューの描画。
- 2 ペインのレイアウト、`PageEditor` / `PageEditorReadOnly` のハンドラの登録方法と 25ms の間引き。
- フォント・行の高さ・余白のスタイル。

### Allowed Dependencies
- `@codemirror/view` の `EditorView`（型のみ import。`apps/app` は既に依存しており、`apps/app` と `packages/editor` はどちらも 6.44.2 に解決される）。使うのは `scrollDOM`、`documentTop`、`lineBlockAt`、`requestMeasure`、`state.doc`。
- `@growi/editor/dist/client/stores/codemirror-editor` の `useCodeMirrorEditorIsolated`（現行どおり）。
- プレビューの DOM 上の `has-data-line` クラスと `data-line` 属性（読み取りのみ）。
- プレビューの本文要素（`previewRef` の要素の最初の子要素 = `Preview` の root）の計算後の `padding-bottom`（読み取りのみ）。
- 純粋関数のモジュール（`types`、`scroll-anchor`、`sync-map`、`compute-target-scroll-top`、`scroll-guard`）は、DOM と CodeMirror のどちらにも依存しない。

### Revalidation Triggers
- プレビューの目印の付け方の変更（クラス名・属性名、対象タグ、行番号が 1 始まりであること）。Marp のスライドの目印は 0 始まりで、1 行のずれを許容している（research.md「プレビュー側の目印」）。
- プレビューに渡す Markdown とエディタの文書とで、行番号がずれる変更（Front Matter の除去など）。
- 編集画面のペイン構成の変更（スクロールする要素が `previewRef` の要素や `scrollDOM` でなくなる場合）。
- `scrollPastEnd()` の高さの決め方、または `PageEditor` がプレビューに付ける末尾の余白（`pastEndStyle`）の付け方の変更（本設計はどちらも内容の末尾で範囲を決めるので影響しない想定だが、確認する）。
- `Preview` の DOM 構造の変更（本文要素が `previewRef` の要素の最初の子要素でなくなる場合）。
- `useScrollSync` を使う画面の追加、または 25ms の間引きの変更（Req 4.6）。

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
      Compute --> Anchor[scroll-anchor]
      Compute --> Map[sync-map]
    end
  end
  Measure -. read only .-> CM[EditorView]
  Measure -. read only .-> DOM[Preview DOM]
```

- **パターン**: 「計測（アダプタ）→ 純粋な計算 → 書き込み（フック）」の 3 段。計測は数値のスナップショットを作るだけ、計算はそのスナップショットから同期先のスクロール量を返すだけ、フックはイベント処理と書き込みだけを持つ。
- **既存パターンの踏襲**: フックの公開 API は現行と同じ。モジュールは barrel（`index.ts`）で `useScrollSync` だけを公開する。
- **新しい部品を置く理由**: 純粋関数として単体テストするため（テスト環境の happy-dom では要素の位置がすべて 0 になる）。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React（既存） | `useScrollSync` フック | 契約は不変 |
| Editor | `@codemirror/view` 6.44.2（既存） | 行の位置・内容の末尾の取得、測り直し後の補正 | 読み取り API と `requestMeasure` のみ |
| Test | Vitest（既存） | 純粋関数とフックのテスト | 新しい依存は無い |

## File Structure Plan

### Directory Structure
```
apps/app/src/client/components/PageEditor/
└── scroll-sync/
    ├── index.ts                         # 公開 API: useScrollSync のみ
    ├── types.ts                         # ScrollMetrics / SyncPoint / ScrollSyncSnapshot / ScrollSide（複数のモジュールが使う型）
    ├── scroll-anchor.ts                 # 純粋: 基準線の位置、基準線 → スクロール量の逆算
    ├── scroll-anchor.spec.ts
    ├── sync-map.ts                      # 純粋: 対応点の列の構築（単調化）、位置の変換。LineMarker 型もここに置く
    ├── sync-map.spec.ts
    ├── compute-target-scroll-top.ts     # 純粋: スナップショット → 同期先のスクロール量
    ├── compute-target-scroll-top.spec.ts
    ├── scroll-guard.ts                  # 純粋: 跳ね返り防止の状態と遷移（イベントを無視するかの判定）
    ├── scroll-guard.spec.ts
    ├── measure.ts                       # アダプタ: EditorView / プレビュー DOM → スナップショット
    ├── use-scroll-sync.ts               # フック: イベント処理、跳ね返り防止、書き込み、補正
    └── use-scroll-sync.spec.ts          # 先頭に `// @vitest-environment happy-dom`（app-unit プロジェクトの既定は node 環境のため）
```

### Modified Files
- `apps/app/src/client/components/PageEditor/ScrollSyncHelper.tsx` — 削除（`scroll-sync/` に置き換え）。
- `apps/app/src/client/components/PageEditor/PageEditor.tsx` — `useScrollSync` の import 元を `./scroll-sync` に変える。それ以外は変えない。
- `apps/app/src/client/components/PageEditor/PageEditorReadOnly.tsx` — 同上。

## System Flows

```mermaid
sequenceDiagram
  participant U as User
  participant S as Source pane
  participant H as useScrollSync
  participant M as measure
  participant C as computeTargetScrollTop
  participant T as Target pane
  U->>S: scroll
  S->>H: onScroll (throttled 25ms)
  alt このペインの状態が settling、または expect で現在の scrollTop がその値と 1px 未満の差
    H->>H: 同期で動いたものとして無視（状態は変えない）
  else ユーザー操作
    H->>M: スナップショットを取る
    M-->>H: ScrollSyncSnapshot or null
    H->>C: (snapshot, source)
    C-->>H: 同期先のスクロール量 or null
    opt 値があり、同期先の現在値と 1px 以上違う
      alt 同期先がプレビュー
        H->>T: scrollTop を書き込み、読み直した値でプレビューを expect にする
      else 同期先がエディタ
        H->>T: scrollTop を書き込み、エディタを settling(新しい番号) にする
        H->>T: requestMeasure を登録（key 付き、read は何もしない）
        T-->>H: 測り直しのサイクル内の write で、次のフレームの処理を予約
        H->>M: 次のフレームで、エディタの状態がまだ settling(n)（番号も同じ）ならスナップショットを取り直す
        H->>T: 1 回だけ再計算し、1px 以上違えば書き込み直す
        opt 補正で書き込んだ
          H->>T: requestMeasure をもう 1 回登録（同じ key）し、その測り直しのサイクルの後のフレームの処理まで settling(n) を続ける
        end
        H->>H: エディタの状態がまだ settling(n) なら expect(その時点の scrollTop) にする
        Note over H: 100ms たってもまだ settling(n) なら保険のタイマーが動く。補正がまだなら補正を 1 回行い、書き込んだ場合は補正の後の待ちに入る（タイマーは 1 回だけ張り直す）。それ以外は expect(その時点の scrollTop) にする
      end
    end
  end
```

- **跳ね返り防止（Req 4.3, 4.4）**: ペインごとに次の 3 つの状態のどれかを持つ（`scroll-guard`）。
  - `idle`: スクロールイベントはユーザー操作として同期する。
  - `expect(v)`: 同期で書き込んだ後。`v` は書き込んだ直後に読み直した `scrollTop` で、ブラウザによる丸めや範囲の切り詰めが反映された値である。現在の scrollTop が `v` と 1px 未満の差であるハンドラ呼び出しは、何度でも同期で動いたものとして無視し、状態も変えない。差があればユーザー操作として同期し、`idle` に戻す（間引きで同期のイベントとユーザーのイベントが 1 回にまとまった場合を含む）。1 回で使い切る形にしないのは、25ms の間引きでは、後回しになっていた呼び出しが書き込みのスクロールイベントより先に動くことがあり、呼び出しの回数とイベントの回数が対応しないためである（research.md）。
  - `settling(n)`: エディタへ書き込んでから補正の後の待ちが終わるまで（エディタだけ）。この間のエディタのスクロールイベントは、値にかかわらずすべて無視する。CodeMirror はスクロールイベントのたびにその場で測り直し、画面の一番上の行が動かないように自分で `scrollTop` を書き換える（research.md）。この書き換えをユーザー操作と取り違えて、プレビューへ同期し返さないためである。`n` は書き込みごとに増やす番号で、ユーザーがプレビューをスクロールし続けて書き込みが続くと、古い補正は状態が自分の番号の `settling` でなくなっているので何もしない。`settling` から抜けるのは補正の後の待ち（下の「エディタへの補正」）が終わったときか、下の保険のどちらか早い方である。
  - 値が変わらない書き込みはせず、状態も変えない。そのため、ユーザーの次のスクロールは必ず同期のきっかけになる（Req 4.4）。補正の後の待ちが終わるまで（2〜3 フレーム）の間にユーザーがエディタをスクロールした場合はそのイベントを無視するが、スクロールを続ければ次のイベントで同期される。
- **エディタへの補正（Req 2.2, 2.4）**:
  - 画面外の行の高さは推定値なので、エディタへ書き込むと、CodeMirror が新しく見えた行を測り直し、位置がずれうる。
  - CodeMirror の測り直しのサイクルは「高さの測り直し → requestMeasure の read → write → 画面の一番上の行が動かないように高さの変化ぶん `scrollTop` を足す」の順に進む（research.md）。サイクルの中で補正を書き込むと、最後の足し込みで二重にずれるため、**補正はサイクルが終わった後に行う**。
  - 手順（方式 B）: 書き込みと同じ同期の中で `view.requestMeasure({ key: 補正用の固定の key, read: 何もしない, write: 次のフレームの処理を予約 })` を登録する。key を付けるので、書き込みが続いても予約は積み重ならず、まだ実行されていない予約は最新のものに置き換わる。CodeMirror は表示範囲が変わらなかった測り直しのループで requestMeasure を実行し、write の後に自分の位置の調整を行う。補正をこの write の中で書き込まず次のフレームへ回すので、補正は CodeMirror の調整が済んだ後の値をもとに行われる。次のフレームで、エディタの状態がまだ `settling(n)`（番号も同じ）ならスナップショットを取り直して再計算し、1px 以上ずれていれば書き込み直す。補正で書き込んだ場合は、その書き込みで CodeMirror が自分で行う位置の調整を待つため、同じ key で requestMeasure をもう 1 回登録し、そのサイクルの write で予約した次のフレームで（状態がまだ `settling(n)`（番号も同じ）なら）エディタの状態を `expect(その時点の scrollTop)` にする。補正で書き込まなかった場合は、その場で `expect(その時点の scrollTop)` にする。こうして、補正の書き込みと、それに続く CodeMirror の調整で起きるイベントの両方を `settling` の間に受けて無視し、それ以降のイベントだけをユーザー操作として扱う（Req 4.3）。2 回目の待ちでは再計算も書き込みもしないので、補正は 1 回のままである。補正の中から、さらに補正（再計算）は登録しない。
  - 補正と補正の後の待ちのために予約した次のフレームの処理と、下の保険のタイマーは、アンマウント時とエディタのインスタンスが変わったときに取り消す。新しく登録するときは、前に登録したものを先に取り消す（ID を 1 つずつ持つだけで、すべて取り消せるようにするため）。
  - 保険: CodeMirror は、測り直しが 5 回を超えて打ち切られたときやビューが破棄されたときに、予約した処理（requestMeasure）を実行しないことがある（research.md）。そこで `settling(n)` に入るときに 100ms のタイマーも登録し、その時点でまだ `settling(n)`（番号も同じ）なら、次のようにする。補正がまだなら、タイマーの中で補正を 1 回行う（スナップショットを取り直して再計算し、1px 以上ずれていれば書き込み直す）。タイマーは CodeMirror の測り直しのサイクルの外で動くので、二重にずれることはない。補正で書き込んだ場合は、通常の経路と同じく、同じ key で requestMeasure を登録して補正の後の待ちに入り、`settling(n)` を続ける。あわせて 100ms のタイマーを 1 回だけ張り直す。書き込まなかった場合は、その場で `expect(その時点の scrollTop)` へ移す。補正が済んで補正の後の待ちの途中なら（張り直したタイマーの場合を含む）、待ちを打ち切って `expect(その時点の scrollTop)` へ移す。補正を済ませたかどうかは、フックが「補正を済ませた最新の番号」を 1 つの ref で持って判断する。補正の後の待ちが先に終われば、タイマーは何もしない。低速な環境で保険が先に動いても、補正が抜けず（Req 2.2, 2.4）、補正の書き込みに続く CodeMirror の調整のイベントも `settling` の間に受けて無視する（Req 4.3）ためである。
  - 実装の最初のタスクで、長い文書でプレビューを末尾まで飛ばしてエディタが末尾に止まることを実機で確かめる。止まらない場合は、research.md に残した代替案を検討して設計を改訂する。
  - 補正では、エディタが書き込んだ値より上へ戻ることがある（新しく見えた行が推定より低かった場合）。文書の途中でも末尾でも起きうる。これは要件 4.1 の但し書き (a)（同期でエディタを動かした直後に、同期 1 回につき 1 回まで、要件 1〜3 の対応位置へ合わせ直す）で許された動きで、末尾では要件 2.4 を守るためにも必要になる。
  - 補正は同期の一部であり、新しい同期のきっかけ（Boundary Context の「スクロールだけ」）は増やさない。
- **何もしない場合（Req 3.4, 4.5）**: スナップショットを取れない、または同期元のスクロールできる量が 0 のときは書き込まない。同期先のスクロールできる量が 0 のときは一番上（0）に置き、すでに一番上なら書き込まない（Req 3.2）。

## Requirements Traceability

| Requirement | Summary | Components | Flows |
|-------------|---------|------------|-------|
| 1.1, 1.2 | 中間では中央で揃う（両方向） | scroll-anchor, sync-map, computeTargetScrollTop | 同期フロー |
| 1.3 | ブロック内は高さの比率で対応 | sync-map | — |
| 1.4 | 見た目を変えない | measure（読み取りのみ）。スタイルのファイルを変更しない（File Structure Plan） | — |
| 2.1 | 一番上で先頭同士 | scroll-anchor（`s = 0` で基準線 0）、sync-map（先頭点 `{0,0}`）、computeTargetScrollTop | — |
| 2.2 | 末尾到達で末尾同士 | scroll-anchor（`s ≥ R` で基準線 `contentEnd`）、sync-map（末尾点）、computeTargetScrollTop、use-scroll-sync（エディタへの補正） | 同期フロー |
| 2.3 | 一方が末尾余白にあるとき、もう一方は末尾到達 | measure（両ペインとも `contentEnd` に末尾の余白を含めない）、scroll-anchor（`s` を `[0, R]` に収める） | — |
| 2.4 | 同期先を末尾余白へ動かさない | measure（同上）、scroll-anchor（逆算結果を `[0, R]` に収める）、computeTargetScrollTop、use-scroll-sync（エディタへの補正） | 同期フロー |
| 2.5, 2.6 | 端での基準位置の比例移行 | scroll-anchor（`R > H` の端の区間） | — |
| 3.1 | 短い文書は比例 | scroll-anchor（`R ≤ H`） | — |
| 3.2 | スクロールできる量が 0 の同期先は一番上に置く | scroll-anchor（`R ≤ 0` で `scrollTopForAnchor` が 0）、computeTargetScrollTop（同期先の `R ≤ 0` で 0）、use-scroll-sync（現在値と 1px 未満の差なら書き込まない） | 同期フロー |
| 3.3 | 目印が無いときは全体の比率 | sync-map（先頭点と末尾点だけの列） | — |
| 3.4 | スクロールできる量が 0 のペインは同期のきっかけにならない | computeTargetScrollTop（同期元の `R ≤ 0` で null）、use-scroll-sync（null なら書き込まない） | 同期フロー |
| 4.1, 4.2 | 単調・連続 | scroll-anchor（連続・単調増加の区分線形）、sync-map（単調化）、computeTargetScrollTop（両者の合成）。4.1 の但し書き (a) は use-scroll-sync のエディタへの補正、(b) はエディタを大きく飛ばしたときの同期の、次のプレビューへの同期（research.md の Risks） | 同期フロー |
| 4.3 | 跳ね返り防止 | scroll-guard（`expect` / `settling`）、use-scroll-sync（補正で書き込んだ後、CodeMirror の調整が終わるまで `settling` を続ける）。4.3 の但し書き（補正の後の待ちが終わった後に、エディタが自ら位置を変えた場合）は research.md の Risks | 同期フロー |
| 4.4 | ユーザーの次のスクロールを取りこぼさない | scroll-guard（`expect` で値の違うイベントは同期する）、use-scroll-sync（値が変わらない書き込みをしない、補正の後の待ちの最後に `expect` へ移す） | 同期フロー |
| 4.5 | 準備前は何もしない | measure（null）、use-scroll-sync | 同期フロー |
| 4.6 | スクロール中も追従 | use-scroll-sync（スクロールイベントごとに同期）。既存の 25ms 間引きを維持（呼び出し側は変更しない） | 同期フロー |
| 5.1 | 両画面で同じ挙動 | use-scroll-sync（`PageEditor` / `PageEditorReadOnly` 共通） | — |
| 5.2 | プレビュー非表示時はエディタに影響しない | measure（プレビューの表示領域の高さが 0 なら、目印を読まずに null）、use-scroll-sync（null なら書き込まない）。非表示のプレビューではスクロールイベントが起きないので、エディタへは書き込まない | 同期フロー |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Contracts |
|-----------|-------|--------|--------------|-----------|
| types | 型 | スナップショットと対応点の型 | — | State |
| scroll-anchor | 純粋 | 基準線の位置と逆算 | 1.1, 1.2, 2.1–2.6, 3.1, 3.2, 4.1, 4.2 | Service |
| sync-map | 純粋 | 対応点の列と位置の変換 | 1.1, 1.2, 1.3, 2.1, 2.2, 3.3, 4.1, 4.2 | Service |
| computeTargetScrollTop | 純粋 | 同期先のスクロール量を決める | 1.1, 1.2, 2.1, 2.2, 2.4, 3.2, 3.4, 4.1 | Service |
| scroll-guard | 純粋 | 跳ね返り防止の状態と遷移 | 4.3, 4.4 | State |
| measure | アダプタ | スナップショットを取る | 1.4, 2.3, 2.4, 4.5, 5.2 | Service |
| useScrollSync | フック | イベント処理、書き込み、補正 | 2.2, 2.4, 3.2, 3.4, 4.1, 4.3–4.6, 5.1, 5.2 | — |

### 型（types.ts）

```typescript
/** Positions are in the pane's scroll coordinates (0 = top of scrollable content). */
export interface ScrollMetrics {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  /** Scroll coordinate of the content's bottom edge, excluding any scroll-past-end padding. */
  readonly contentEnd: number;
}

export interface SyncPoint {
  readonly editor: number;
  readonly preview: number;
}

export type ScrollSide = 'editor' | 'preview';

export interface ScrollSyncSnapshot {
  readonly editor: ScrollMetrics;
  readonly preview: ScrollMetrics;
  /**
   * Strictly increasing on both axes. The last point is always {editor: editorEnd, preview: previewEnd};
   * the first is {0,0} unless it was replaced by the end point (e.g. an empty preview).
   */
  readonly points: readonly SyncPoint[];
}

```

### 純粋関数

#### scroll-anchor

```typescript
export const anchorPosition: (metrics: ScrollMetrics) => number;
export const scrollTopForAnchor: (anchor: number, metrics: ScrollMetrics) => number;
```

- `R = max(0, contentEnd − viewportHeight)`（要件の「スクロールできる量」）、`H = viewportHeight`、`s = clamp(scrollTop, 0, R)`。
- `anchorPosition = s + r·H`。`r` は次で決める。
  - `R ≤ 0`: `0`
  - `R ≤ H`: `s / R`（Req 3.1）
  - `s < H/2`: `s / H`（Req 2.5）
  - `s > R − H/2`: `1 − (R − s) / H`（Req 2.6）
  - それ以外: `0.5`（Req 1.1, 1.2）
- `scrollTopForAnchor` は上の逆関数。`y = clamp(anchor, 0, R + H)` として次で決め、結果は `[0, R]` に収まる（Req 2.4）。
  - `R ≤ 0`: `0`
  - `R ≤ H`: `y · R / (R + H)`
  - `y < H`: `y / 2`
  - `y > R`: `(y − H + R) / 2`
  - それ以外: `y − H/2`
- 不変条件:
  - `anchorPosition` は `scrollTop` に対して連続で単調非減少（Req 4.1, 4.2）。
  - `R > 0` で `s ∈ [0, R]` のとき `scrollTopForAnchor(anchorPosition(m), m) = s`。
  - `anchorPosition` は `s = 0` で `0`、`s ≥ R` で `contentEnd`（`R > 0` のとき）。

#### sync-map

```typescript
/** A preview block's Markdown start line (1-based) and its top in preview scroll coordinates. */
export interface LineMarker {
  readonly line: number;
  readonly top: number;
}

export const buildSyncPoints: (input: {
  readonly markers: readonly LineMarker[];
  readonly editorTopOfLine: (line: number) => number;
  readonly editorEnd: number;
  readonly previewEnd: number;
}) => readonly SyncPoint[];

export const mapPosition: (
  points: readonly SyncPoint[],
  position: number,
  from: ScrollSide,
) => number;
```

- `buildSyncPoints`:
  - 次の順に処理する。
    1. 末尾点（`editorEnd` または `previewEnd`）を超える目印を先に捨てる。
    2. 残った目印を `{ editor: editorTopOfLine(line), preview: top }` に変換する。
    3. `{0,0}`、変換した目印、末尾点 `{editorEnd, previewEnd}` の順に並べ、下の単調化を行う。
  - 両軸とも直前に残した点より真に大きい点だけを残す（単調化）。直前の点と同じ位置になる点も捨てる。たとえば引用の中の段落のように、同じ行から始まる入れ子のブロックは、エディタ側の位置が同じになるので、外側（先に現れる方）の点だけが残る。こうすると変換に段差ができない（Req 4.2）。
  - 末尾点は必ず残す。末尾点が直前に残した点より真に大きくない軸があれば、その点を取り除いてから末尾点を加える。
  - 単調化は先頭から順に「直前に残した点」とだけ比べるので、位置が実際より大きい目印が 1 つあると、それより後の正しい目印がまとめて捨てられ、その範囲は比例配分になる。表示上の箱を持たない目印（閉じた `<details>` の中のブロック、`display: none` の要素など）は位置がスクロールに連動する偽の値になるため、measure の段階で除く（下記「measure」のプレビュー）。それ以外に該当する要素は見つかっていない（research.md の Trade-offs）。
  - 目印が無いときは、先頭点と末尾点の 2 点になる（Req 3.3）。
- `mapPosition`:
  - `position` を列の `from` 軸の範囲に収める。
  - 列は両軸とも真に増加するので、区間 `[p_i, p_{i+1}]` の長さは 0 にならない。その中で線形補間し、相手の軸の値を返す（Req 1.3）。
  - 列が 1 点だけ（先頭点と末尾点が同じ位置。空の文書など）のときは、その点の相手側の値を返す。
- 不変条件: `mapPosition` は `position` に対して連続で単調増加（列が 2 点以上のとき）。

#### computeTargetScrollTop

```typescript
export const computeTargetScrollTop: (
  snapshot: ScrollSyncSnapshot,
  source: ScrollSide,
) => number | null;
```

- 同期元の `anchorPosition` → `mapPosition(points, ·, source)` → 同期先の `scrollTopForAnchor`。
- 同期元の `R ≤ 0`（スクロールできる量が 0。エディタは末尾の余白でスクロールできても、内容が表示領域に収まれば `R = 0`）のときは `null`（Req 3.4）。このときスクロール量 0 は「一番上」と「末尾到達」の両方に当たり、要件 2.1 と 2.2 / 2.3 が逆の位置を求めるため、同期のきっかけにしない。
- 同期先の `R ≤ 0` は特別扱いしない。`scrollTopForAnchor` が 0 を返すので、同期先は一番上に置かれる（Req 3.2。エディタが末尾の余白までスクロールされていても一番上に戻り、Req 2.1 を満たす）。

### アダプタ

#### measure

```typescript
export const measureSnapshot: (
  view: EditorView,
  previewRoot: HTMLElement,
) => ScrollSyncSnapshot | null;
```

- **エディタ**:
  - `scroller = view.scrollDOM`、`offset = view.documentTop − scroller.getBoundingClientRect().top + scroller.scrollTop`。
  - 行 `n` の位置: `offset + view.lineBlockAt(doc.line(clamp(n, 1, doc.lines)).from).top`。
  - `contentEnd = offset + view.lineBlockAt(doc.length).bottom`（`scrollPastEnd` の余白を含めない）。
  - `viewportHeight = scroller.clientHeight`。
- **プレビュー**:
  - `has-data-line` 要素のうち、`data-line` が正の整数のものだけを使う（Marp のスライドの 0 始まりの目印の扱いは research.md「プレビュー側の目印」）。
  - 表示上の箱を持たない要素（`getClientRects().length === 0`。閉じた `<details>` の中のブロック、`display: none` の要素など）は除く。こうした要素は `rect.top` が 0 になり、位置がスクロール量に連動する偽の値になるため。
  - `top = rect.top − rootRect.top + root.scrollTop`。
  - 本文要素 `body = root.firstElementChild`（`Preview` の root）。`contentEnd = bodyRect.bottom − rootRect.top + root.scrollTop − (body の計算後の padding-bottom)`。ページの編集画面では、`PageEditor` が本文要素に末尾の余白（`padding-bottom`）を付けているので、それを含めない。過去リビジョンの表示では余白が 0 なので、同じ式で扱える。
  - `viewportHeight = root.clientHeight`。
  - 本文要素が無いときは `null`。
- プレビューの `clientHeight` が 0（画面幅が狭くプレビューが表示されていない）なら、目印を読まずにすぐ `null` を返す（Req 5.2。狭い画面でスクロールのたびに全ブロックを読む無駄を避ける）。
- 読み取りだけを行い、DOM・エディタの状態を変更しない。間に書き込みを挟まないので、レイアウトは 1 回で済む。
- 呼び出し側（フック）は、エディタのインスタンスとプレビューの要素の両方が取れたときだけ呼ぶ。

### 跳ね返り防止

#### scroll-guard

```typescript
export type ScrollGuard =
  | { readonly state: 'idle' }
  | { readonly state: 'expect'; readonly scrollTop: number }
  | { readonly state: 'settling'; readonly token: number };

/** Decides whether a scroll event on a pane was caused by sync, and returns the next guard. */
export const receiveScrollEvent: (
  guard: ScrollGuard,
  currentScrollTop: number,
) => { readonly ignore: boolean; readonly next: ScrollGuard };
```

- `idle` → `ignore: false`、`next: idle`。
- `expect(v)` → `|current − v| < 1` なら `ignore: true`、`next: expect(v)`（使い切らない）。そうでなければ `ignore: false`、`next: idle`。
- `settling(n)` → `ignore: true`、`next: settling(n)`（補正の後の待ちが終わるまで変えない）。
- `settling` に入るのはエディタへの書き込み時だけ、抜けるのは補正の後の待ちの最後か 100ms の保険のタイマーのどちらか早い方（フックが行う）。補正、補正の後の待ち、タイマーのどれも、状態がまだ同じ番号の `settling(n)` のときだけ動く。

### フック

#### useScrollSync（use-scroll-sync.ts）

```typescript
export const useScrollSync: (
  codeMirrorKey: GlobalCodeMirrorEditorKey,
  previewRef: RefObject<HTMLDivElement | null>,
) => { scrollEditorHandler: () => void; scrollPreviewHandler: () => void };
```

- 契約は現行と同じ。呼び出し側（`PageEditor`、`PageEditorReadOnly`）は import 元を変えるだけ。
- 状態: ペインごとの `ScrollGuard`（`useRef`）と、エディタへの書き込みの番号（`useRef<number>`）。
- 各ハンドラの手順:
  1. エディタのインスタンスかプレビューの要素が取れなければ終了する（Req 4.5）。
  2. 自分側の `receiveScrollEvent` を呼び、状態を `next` に更新する。`ignore` なら終了する（Req 4.3）。
  3. `measureSnapshot` → `computeTargetScrollTop` で同期先のスクロール量を求める。`null` なら終了する（Req 3.4）。
  4. 同期先の現在の scrollTop と 1px 以上違うときだけ書き込む（Req 4.4）。同期先がプレビューなら、書き込んだ直後に `scrollTop` を読み直し、その値で状態を `expect` にする。
  5. 同期先がエディタなら、番号を増やして状態を `settling(番号)` にし、System Flows の「エディタへの補正」の手順で、CodeMirror の測り直しのサイクルが終わった後に 1 回だけ補正する（Req 2.2, 2.4）。補正は、実行時に状態がまだ同じ番号の `settling(番号)` のときだけ行う（保険のタイマーで抜けた後に遅れて実行された補正が、エディタを引き戻さないため。Req 4.1）。補正で書き込んだ場合は、CodeMirror の調整が終わるまで `settling(番号)` を続け、その後に状態を `expect(その時点の scrollTop)` にする（Req 4.3）。書き込まなかった場合は、その場で `expect(その時点の scrollTop)` にする。補正の中からさらに補正（再計算）は登録しない。同時に 100ms の保険のタイマーを登録し、`settling(番号)` のまま期限が来たら、番号が同じ場合に限って、System Flows の「保険」の手順で処理する（補正がまだなら補正を 1 回行い、書き込んだ場合は補正の後の待ちに入ってタイマーを 1 回だけ張り直す。それ以外は `expect(その時点の scrollTop)` にする）（Req 2.2, 2.4, 4.3, 4.4, 4.6）。
- 状態にはほかに、保険のタイマーの ID、補正（または補正の後の待ち）のために予約した次のフレームの処理の ID、補正を済ませた最新の番号の 3 つを、それぞれ 1 つの `useRef` で持つ。タイマーと次のフレームの処理は、新しく登録するときに前に登録したものを先に取り消す。アンマウント時と、エディタのインスタンスが変わったときに、タイマーと次のフレームの処理を取り消し、状態を `idle` に戻す。CodeMirror に登録した requestMeasure は取り消せないが、実行されても状態が `settling(n)` でないので何もしない。

## Error Handling

- 計測できない、同期元のスクロールできる量が 0 — 何もしない（例外を投げない、ログも出さない。スクロールのたびに起きうる正常な状態のため）。
- 目印の `data-line` が不正 — その目印を捨てる。
- 長さ 0 の区間 — `buildSyncPoints` が作らない。0 除算は起こさない。

## Testing Strategy

### Unit Tests
- 要件 1.4（見た目を変えない）はテストを置かない。スタイルのファイルを変更しないこと（File Structure Plan）を、レビューで差分に含まれないことにより確かめる。
- **scroll-anchor**:
  - `s = 0` で基準線 `0`、`s = R` で基準線 `contentEnd`（Req 2.1, 2.2）。
  - `s ∈ [H/2, R − H/2]` で基準線 `s + H/2`（Req 1.1）。
  - `R > H` で `s = H/4` なら `r = 0.25`、残りのスクロール量が `H/4` なら `r = 0.75`（Req 2.5, 2.6）。
  - `s = H/2` と `s = R − H/2` の境目の前後で値が連続する（Req 4.2）。
  - `R ≤ H` では `r = s / R`、`R = H` で両方の式が一致する（Req 3.1）。
  - `scrollTop > R`（末尾の余白）は `R` と同じ基準線になる（Req 2.3）。逆算の結果は `R` を超えない（Req 2.4）。
  - 往復 `scrollTopForAnchor(anchorPosition(m), m) = s`。
- **sync-map**:
  - 減少する目印と、直前の点と同じ位置の目印（同じ行の入れ子のブロック）を捨て、列が両軸で真に増加する。末尾点は必ず残る。
  - 入れ子のブロック（引用 > 段落）を含む列で、エディタ → プレビューの変換が入れ子の行の前後で連続する（Req 4.2）。
  - 目印が無いと 2 点になり、全体の比率で変換する（Req 3.3）。
  - 区間内の線形補間（Req 1.3）。
  - 列が 1 点だけのときに 0 除算しない。範囲外の入力は端に収める。
- **computeTargetScrollTop**:
  - 中間で、同期元の中央の内容が同期先の中央に来るスクロール量を返す（Req 1.1, 1.2）。
  - 同期元が先頭なら `0`、末尾到達なら同期先の `R`（Req 2.1, 2.2）。
  - プレビュー → エディタの結果が、エディタの `R` を超えない（Req 2.4）。
  - 同期先の `R ≤ 0` で `0`。同期先のエディタが末尾の余白までスクロールされていても `0` を返す（Req 3.2, 2.1）。
  - 同期元の `R ≤ 0` で `null`。エディタの `contentEnd ≤ viewportHeight` で `scrollTop > 0`（末尾の余白だけスクロールした状態）でも `null`（Req 3.4）。
  - 同期元のスクロール量を増やしていくと、結果が単調非減少（Req 4.1）。

- **scroll-guard**:
  - `expect(v)` で `v` と 1px 未満の差の呼び出しは、何度来ても無視し、状態は `expect(v)` のまま（Req 4.3）。差が 1px 以上なら同期し、`idle` に戻る（Req 4.4）。
  - `settling` では値にかかわらず無視し、状態は変わらない（Req 4.3）。
  - `idle` では同期する。

- **measure**: テスト環境の happy-dom では要素の位置と表示領域の高さがすべて 0 になる（表示領域の高さが 0 なので常に `null` を返す）ため、単体テストの対象にしない。座標の変換（エディタのオフセット、プレビューの末尾の余白の除外）と、表示上の箱を持たない目印の除外は、下の手動スモークで確かめる。

### Integration Tests
ここでの結合テストは、フックと純粋関数を組み合わせて確かめるテストを指す。`scroll-sync/use-scroll-sync.spec.ts` に書き、app-unit プロジェクト（happy-dom を指定）で実行する。MongoDB を使う `*.integ.ts` は作らない。

- **useScrollSync**（`measure` をモックしてスナップショットを与え、ペインの scrollTop を操作する）:
  - プレビューへ書き込んだ値と同じ scrollTop でプレビューのハンドラが呼ばれても、エディタへは書き込まない（Req 4.3）。
  - エディタへ書き込んだ後、補正が終わる前に、CodeMirror の調整を模して書き込んだ値と違う scrollTop でエディタのハンドラが呼ばれても、プレビューへは書き込まない（Req 4.3）。
  - 補正で書き込んだ後、2 回目の requestMeasure の処理と次のフレームが実行されるまでは、CodeMirror の調整を模して値の違う scrollTop でエディタのハンドラが呼ばれても、プレビューへは書き込まない（Req 4.3）。
  - 補正で書き込まなかった場合は、2 回目の requestMeasure を登録せず、すぐ `expect` に移る。
  - 補正の後の待ちが終わった後のエディタのハンドラ呼び出しは、その時点の scrollTop と同じなら無視し、違えばユーザー操作として同期する（Req 4.3, 4.4）。
  - エディタへの書き込みが続いたとき、古い補正は何もせず、最新の補正だけが行われる。
  - requestMeasure の処理が実行されないまま 100ms たつと、タイマーの中で補正が 1 回行われ（ずれていればエディタへ書き込み直す）、エディタの状態が `expect(その時点の scrollTop)` になり、その後のエディタのハンドラ呼び出しで値が違えばプレビューへ同期する（Req 2.2, 2.4, 4.4, 4.6）。フェイクタイマーで確かめる。
  - 補正が済んで補正の後の待ちの途中で 100ms たつと、補正をもう一度は行わず、`expect(その時点の scrollTop)` になる。
  - 保険のタイマーの中の補正でエディタへ書き込んだ場合は、すぐには `expect` に移らず、requestMeasure の処理と次のフレームが実行されるまでは、値の違う scrollTop でエディタのハンドラが呼ばれてもプレビューへ書き込まない（Req 4.3）。requestMeasure が実行されなければ、張り直したタイマーで `expect` に移り、補正はもう一度行わない。
  - 補正が 100ms より前に終わった場合、保険のタイマーは状態を変えない。
  - 保険のタイマーで `expect` に移った後に、予約していた補正が遅れて実行されても、エディタへ書き込まず、状態も変えない（Req 4.1）。
  - アンマウントすると、予約した次のフレームの処理と保険のタイマーが取り消される。書き込みが続いて登録し直したときも、前に予約したものは取り消されている。
  - プレビューへの書き込みで、ブラウザが値を丸めた場合（書き込んだ値と読み直した値が違う場合）でも、その書き込みで起きたプレビューのハンドラ呼び出しを無視する（Req 4.3）。
  - 書き込む値が現在値と同じなら書き込まず、続く同期先のハンドラ呼び出しで同期が行われる（Req 4.4）。
  - プレビューへ書き込んだ値と 1px 以上違う scrollTop でプレビューのハンドラが呼ばれたら、ユーザー操作として同期する（Req 4.4）。
  - エディタのインスタンスかプレビューの要素が無いとき、どちらにも書き込まない（Req 4.5）。
  - 同期先がエディタのとき、補正は requestMeasure の write の中では書き込まず、その次のフレームで 1 回だけ行われる（Req 2.2, 2.4）。`EditorView` は `mock<EditorView>()` で作り、`requestMeasure` と `requestAnimationFrame` を順に実行して確かめる。
  - スナップショットが取れない（`measure` が `null` を返す）とき、エディタのハンドラはどちらのペインにも書き込まない（Req 4.5。表示領域の高さが 0 なら `null` を返す規則そのもの（Req 5.2）は手動スモークで確かめる）。

### E2E/UI Tests（手動スモーク）
- 長い文書（見出し・段落・リスト・表・画像・コードブロックを含む）で、エディタ・プレビューのそれぞれをスクロールし、中間では中央で同じ箇所が並ぶこと（Req 1）。
- 先頭・末尾で、先頭同士・末尾同士が揃うこと。ページの編集画面で、エディタを末尾の余白までスクロールしてもプレビューが末尾到達（内容の末尾が下端）に留まり、プレビューを末尾の余白までスクロールしてもエディタが末尾到達に留まること（Req 2.1–2.3）。
- 長い文書でプレビューを末尾まで一気に飛ばしたとき、エディタが末尾にちょうど止まり、余白に入らないこと（Req 2.2, 2.4）。満たせなければ research.md の代替案を検討して設計を改訂する。
- 端の移行区間をゆっくりスクロールして、表示が跳ばないこと（Req 4.2）。
- 閉じた `<details>` を含む文書で、その前後をスクロールしても対応が跳ばず、逆戻りしないこと（Req 1.3, 4.1, 4.2）。
- Marp のスライドのページで、同期が従来と同程度に追従すること（1 行のずれは許容。research.md「プレビュー側の目印」）。
- 短い文書（1 画面に少し収まらない程度）で、自然に追従すること（Req 3.1）。
- 過去リビジョンの読み取り専用表示（プレビューに末尾の余白が無い）でも、ページの編集画面と同じ挙動であること（Req 5.1）。
- 画面幅を狭めてプレビューを隠した状態で、エディタのスクロールが従来どおりであること（Req 5.2）。
- ブラウザの開発者ツールで CPU を低速にした状態（4〜6 倍程度）で、長い文書でプレビューを末尾まで一気に飛ばしても、エディタが末尾にちょうど止まること（Req 2.2, 2.4。保険のタイマーが先に動く場合の確認）。

### Performance
- 約 3,000 ブロックのページで、スクロール中の 1 回の同期処理（計測 + 計算 + 書き込み）が 4ms 以内に収まること（Req 4.6）。ブラウザの Performance パネルで確認する。

## Performance & Scalability
- スクロールイベントは既存の 25ms 間引きのまま。1 回の同期で、目印の数 N に対して O(N) の DOM 読み取りと O(N log L)（L は文書の行数）の `lineBlockAt` を行う。現行（二分探索で O(log N) 回の読み取り）より読み取りは増えるが、読み取りだけなのでレイアウトは 1 回。
- 上の性能確認で 4ms を超えた場合に限り、プレビューの目印の位置（スクロール座標で、スクロールしても変わらない）をキャッシュし、プレビューの内容の変更とリサイズで作り直す。超えなければキャッシュは入れない。
