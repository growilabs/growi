# Technical Design Document

## Overview

**Purpose**: 編集画面のエディタとプレビューのスクロール同期で、左右の内容が揃う位置（基準位置）を画面中央にする。一番上付近・一番下付近では基準位置を上端・下端へ比例して移し、一方を一番上（一番下）までスクロールしたら、もう一方も一番上（一番下）までスクロールされるようにする。末尾の余白もスクロールの範囲に含める。

**Users**: エディタとプレビューを並べて執筆・確認するユーザー（ページ編集画面、過去リビジョンの読み取り専用表示）。

**Impact**: `apps/app` のスクロール同期（`ScrollSyncHelper.tsx`）を、純粋関数に切り出した新しい実装に置き換える。あわせて、`PageEditor` がプレビューに付ける末尾の余白を、計測（`useRect`）をやめて CSS のコンテナクエリの単位で付け、画面を開いた直後から付くようにする。変更は `apps/app/src/client/components/PageEditor/` の中に閉じる。`packages/editor`、プレビューの描画、エディタ・プレビューの見た目（余白の高さを含む）は変えない。

### Goals
- 中間では画面中央で左右が揃う（Req 1）。
- 一番上同士・一番下同士が揃い、その間は表示が跳ばない（Req 2.1–2.4, 3, 4.1, 4.2）。
- 編集画面を開いた直後から、プレビューの最後の内容を上端付近までスクロールできる（Req 2.5）。
- 図・画像の読み込みなどの描き直しで動いたプレビューの位置を、エディタへ伝えない（Req 4.7）。
- 1 回の同期の時間が、プレビューのブロックの数によらず現行の実装と同程度（Req 4.8）。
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
- プレビューでのスクロール操作の検出（プレビュー → エディタの同期を、ユーザーの操作に続くスクロールに限り、操作している間はエディタ → プレビューの同期を止める条件）。
- `useScrollSync` フックの契約（引数・戻り値は現行と同じ）。
- `PageEditor` がプレビューに付ける末尾の余白の付け方（高さは現行の「表示領域の高さ − 2em」のまま）。

### Out of Boundary
- `packages/editor` の一切（`setDataLine` 拡張、`scrollPastEnd()`、エディタの拡張構成、スタイル）。`setDataLine` が付ける行の目印は今後スクロール同期では読まないが、拡張自体は残す。
- プレビューの目印を付ける rehype プラグイン（`add-line-number-attribute.ts`）とプレビューの描画。
- 2 ペインのレイアウト、`PageEditor` / `PageEditorReadOnly` のハンドラの登録方法と 25ms の間引き、エディタの末尾の余白（`scrollPastEnd()`）。
- フォント・行の高さ・余白の高さのスタイル。
- `@growi/ui` の `useRect`（`PageEditor` は使わなくなるが、他の呼び出し元のために残す）。

### Allowed Dependencies
- `@growi/editor` が再 export する `@codemirror/view` の `EditorView`（型のみ import。`apps/app` から `@codemirror/*` を直接 import することは biome の `noRestrictedImports` で禁じられている。再 export は `useCodeMirrorEditorIsolated` が返すものと同じ 6.44.2 のクラス）。使うのは `scrollDOM`、`documentTop`、`lineBlockAt`、`state.doc`。
- `@growi/editor/dist/client/stores/codemirror-editor` の `useCodeMirrorEditorIsolated`（現行どおり）。
- プレビューの DOM 上の `has-data-line` クラスと `data-line` 属性（読み取りのみ）。
- プレビューの本文要素（`previewRef` の要素の最初の子要素 = `Preview` の root）の計算後の `padding-bottom`（読み取りのみ）。
- プレビューの本文要素への `MutationObserver`（目印の位置を作り直す合図として使うだけ）と `requestAnimationFrame`（作り直しを同期の外で行うため）。
- `window` への入力のリスナー（`wheel`・`touchstart`・`touchmove`・`pointerdown`・`keydown`・`pointerup`・`pointercancel` を capture で、`blur`）。フックが登録・解除する。`PageEditor` / `PageEditorReadOnly` の `onScroll` の登録方法は変えない。
- 純粋関数のモジュール（`types`、`scroll-anchor`、`sync-map`、`compute-target-scroll-top`、`preview-gesture`）は、DOM と CodeMirror のどちらにも依存しない。

### Revalidation Triggers
- プレビューの目印の付け方の変更（クラス名・属性名、対象タグ、行番号が 1 始まりであること）。Marp のスライドの目印は 0 始まりで、1 行のずれを許容している（research.md「プレビュー側の目印」）。
- プレビューに渡す Markdown とエディタの文書とで、行番号がずれる変更（Front Matter の除去など）。
- 編集画面のペイン構成の変更（スクロールする要素が `previewRef` の要素や `scrollDOM` でなくなる場合）。`previewRef` の要素はプレビューの余白の高さの基準（`container-type: size`）も兼ねるので、その要素の高さが親から決まらなくなる変更も含む。
- `scrollPastEnd()` の高さの決め方、または `PageEditor` がプレビューに付ける末尾の余白（`PREVIEW_PAST_END_STYLE`）の高さの変更。末尾の余白は一番下同士を揃える範囲の一部で、余白の中は高さの比率で対応させるので、余白の高さが左右で大きく違うようになると、一番下付近での左右の見え方が変わる。
- `Preview` の DOM 構造の変更（本文要素が `previewRef` の要素の最初の子要素でなくなる場合）。
- `useScrollSync` を使う画面の追加、または 25ms の間引きの変更（Req 4.6, 4.8）。
- スクロールやマウスの位置に応じて、プレビューの本文要素の中の要素の属性・クラス・子要素を書き換える機能の追加（遅延読み込み、ホバーで付け替えるクラスなど。プラグインによるものを含む）。目印の監視の通知になり、スクロールしているだけでフレームごとに目印を読み直すようになる（Req 4.8。research.md の Risks「スクロールしているだけで読み直しが続く」）。
- プレビューを自動でスクロールさせる機能の追加（ユーザーの操作なしにプレビューの位置を変えるものは、Req 4.7 によりエディタへ伝わらない。伝えるべきものなら、その機能を入力として扱う）。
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
      Hook --> Gesture[preview-gesture]
      Measure --> Cache[preview-marker-cache]
      Compute --> Anchor[scroll-anchor]
      Compute --> Map[sync-map]
    end
  end
  Measure -. read only .-> CM[EditorView]
  Cache -. read and observe .-> DOM[Preview DOM]
```

- **パターン**: 「計測（アダプタ）→ 純粋な計算 → 書き込み（フック）」の 3 段。計測は数値のスナップショットを作るだけ、計算はそのスナップショットから同期先のスクロール量を返すだけ、フックはイベント処理と書き込みだけを持つ。同期するかどうかの判断（プレビューでの操作の検出）も純粋関数にする。
- **既存パターンの踏襲**: フックの公開 API は現行と同じ。モジュールは barrel（`index.ts`）で `useScrollSync` だけを公開する。
- **新しい部品を置く理由**: 純粋関数として単体テストするため（テスト環境の happy-dom では要素の位置がすべて 0 になる）。
- **実装の進め方**: `/kiro-impl` の手順どおり、最終レビューの前に `/simplify` を通す（`.claude/rules/kiro-impl-orchestration.md` §6）。この spec では、同じ結果を出すなら少ないコードの方を選ぶ。補正や状態機械を持たない設計（research.md の Decision「エディタへの補正は行わない」「跳ね返りの防止は、プレビューを操作している間かどうかで決める」）は、そのために選んだものである。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React（既存） | `useScrollSync` フック | 契約は不変 |
| Editor | `@codemirror/view` 6.44.2（既存） | 行の位置・内容の末尾の取得 | 読み取り API のみ |
| Browser API | `MutationObserver` / `requestAnimationFrame` | プレビューの目印の位置を作り直す合図と、作り直しを同期の外で行うこと | 新しい依存は無い |
| Test | Vitest（既存）、Playwright（既存） | 純粋関数とフックのテスト、実ブラウザでの処理時間の確認 | 新しい依存は無い |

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
    ├── preview-gesture.ts               # 純粋: プレビューでのスクロール操作の検出
    ├── preview-gesture.spec.ts
    ├── preview-marker-cache.ts          # アダプタ: プレビューの目印の位置の使い回しと作り直し
    ├── preview-marker-cache.spec.ts     # 先頭に `// @vitest-environment happy-dom`
    ├── measure.ts                       # アダプタ: EditorView / プレビュー DOM → スナップショット
    ├── use-scroll-sync.ts               # フック: イベント処理、入力のリスナー、書き込み
    ├── use-scroll-sync.spec.ts          # 先頭に `// @vitest-environment happy-dom`（app-unit プロジェクトの既定は node 環境のため）
    └── scroll-sync-cost.spec.ts         # 同上。1 回の同期の処理量がブロックの数によらないこと（Req 4.8）
apps/app/playwright/23-editor/
└── scroll-sync-performance.spec.ts      # 実ブラウザでの 1 回の同期の時間（Req 4.8）
```

### Modified Files
- `apps/app/src/client/components/PageEditor/ScrollSyncHelper.tsx` — 削除（`scroll-sync/` に置き換え）。
- `apps/app/src/client/components/PageEditor/PageEditor.tsx` — `useScrollSync` の import 元を `./scroll-sync` に変える。プレビューの末尾の余白を、`useRect` で測った高さから付けるのをやめ、モジュールの定数 2 つで付ける（`previewRef` の要素に `PREVIEW_CONTAINER_STYLE = { containerType: 'size' }`、`Preview` に `PREVIEW_PAST_END_STYLE = { paddingBottom: 'calc(100cqh - 2em)' }`）。`useRect`・`previewRect`・`pastEndStyle` の `useMemo` を消す（research.md の Decision「プレビューの末尾の余白は CSS のコンテナクエリの単位で付ける」）。それ以外は変えない。
- `apps/app/src/client/components/PageEditor/PageEditorReadOnly.tsx` — 同上。

## System Flows

```mermaid
sequenceDiagram
  participant U as User
  participant S as Source pane
  participant H as useScrollSync
  participant G as preview-gesture
  participant K as preview-marker-cache
  participant M as measure
  participant C as computeTargetScrollTop
  participant T as Target pane
  U->>S: scroll
  S->>H: onScroll (throttled 25ms)
  alt 同期元がエディタ
    H->>G: isPreviewOperating
    Note over H: プレビューを操作している間なら、ここで終了する（Req 4.3）
  else 同期元がプレビュー
    H->>G: receivePreviewScroll
    Note over H: 操作に続かない（同期で動いた、描き直しによる位置の調整など）なら、ここで終了する（Req 4.3, 4.7）
  end
  H->>K: 目印を取る（preview-marker-cache。目印の要素は読まない）
  alt 目印の読み直しを待っている（プレビューが変わった直後）
    K-->>H: null
    Note over H: 同期元を覚えて終了する。次のフレームの読み直しの後に、覚えた同期元からこの同期を行う（Req 4.8）
  end
  K-->>H: markers
  H->>M: スナップショットを取る（markers を渡す）
  M-->>H: ScrollSyncSnapshot or null
  H->>C: (snapshot, source)
  C-->>H: 同期先のスクロール量
  opt 同期先の現在値と 1px 以上違う
    H->>T: scrollTop を書き込む
  end
```

- **跳ね返りの防止（Req 4.3, 4.4）**: 書き込んだことを覚える状態は持たず、プレビューでのスクロール操作の有無だけで決める（`preview-gesture`）。
  - プレビュー → エディタの同期は、プレビューでのスクロール操作に続くスクロールに限る（下の「プレビューでのスクロール操作の検出」）。エディタ → プレビューの同期で動いたプレビューのスクロールイベントは、プレビューでの入力が無いので同期しない。
  - エディタ → プレビューの同期は、プレビューを操作している間は行わない。プレビュー → エディタの同期でエディタへ書き込むと、そのスクロールイベントと、CodeMirror が新しく見えた行を測り直して自ら `scrollTop` を書き換えたときのスクロールイベントが続く（research.md「CodeMirror の測り直しのサイクル」）。これらは、ユーザーがプレビューを操作している間（最後のスクロールから `SCROLL_CONTINUE_MS` の間を含む）に起きるので、エディタからプレビューへは同期し返さない。
  - 書き込みによって状態を変えないので、値が変わらず書き込まなかった場合も含め、ユーザーの次のスクロールは必ず同期の判定にかかる（Req 4.4）。
  - プレビューを操作している間に起きた、リモートカーソルへの移動などによるエディタの自動スクロールも同期しない（Req 4.3、Adjacent expectations）。操作が終われば、次のエディタのスクロールで同期される。
- **プレビューでのスクロール操作の検出（Req 4.3, 4.7）**:
  - 図・画像の読み込みや内容の描き直しでプレビューの高さが変わると、ブラウザはスクロール位置を調整する（scroll anchoring による位置合わせや、スクロールできる範囲が縮んだときの切り詰め）。このときも `scroll` イベントが起き、イベントからはユーザーの操作と区別できない（research.md「描き直しで起きるプレビューのスクロール」）。そのため、プレビュー → エディタの同期は、プレビューでのスクロール操作に続くスクロールに限る。
  - フックはプレビューでの操作の状況を `PreviewGesture`（`preview-gesture`、純粋関数）として持ち、次のイベントを入力として渡す。
    - リスナーはすべて `window` に付け、イベントの対象がプレビューの要素の中かどうかを、イベントのたびに `previewRef.current?.contains(target)` で確かめる。呼び出し側は `useScrollSync` を呼んだ後に描画を早く打ち切ることがあり（`PageEditor` の編集できない場合や描画の設定を読み込む前、`PageEditorReadOnly` の最新のリビジョンを表示する場合）、フックの effect が動いた時点ではプレビューの要素がまだ無いことや、後から付け外しされることがあるため、プレビューの要素に直接は付けない。
    - `pointerdown`（capture。主ボタン（`button === 0`）で、対象がプレビューの中なら押している。右クリックなど主ボタン以外は、コンテキストメニューが `pointerup` を飲み込むことがあるので押しているとしない）と、`pointerup` / `pointercancel`（capture。プレビューの中のハンドラが伝播を止めても届くように）/ `blur`（離した。`blur` は、押している途中でウィンドウのフォーカスが外れて `pointerup` が届かない場合のため）。スクロールバーのドラッグは、ドラッグ中にプレビューの要素へ移動のイベントが来ないので、時間ではなく押している間で判定する。プレビュー内のリンクのクリックによるスクロールも、離した直後の期限の中に入る。
    - `wheel`・`touchstart`・`touchmove`（capture。対象がプレビューの中のもの）。
    - `keydown`（capture）のうち、イベントの対象がプレビューの中の要素か `document.body` のもの。フォーカスがエディタにあるときのキー入力は、対象がエディタの中の要素なので含めない。
  - 判定: 押している間のスクロールはすべてユーザーの操作とする。それ以外は、最後の入力から 300ms 以内のスクロールをユーザーの操作とし、ユーザーの操作と判定するたびに期限を「そのときから 150ms 後」まで延ばす（今の期限の方が遅ければそのまま）。慣性スクロール（タッチを離した後やホイールの後に続くスクロール）は途切れずにイベントが続くので、期限が延び続けて同期が続く（Req 4.6）。スクロールが 150ms 途切れると期限が切れ、その後の描き直しによるスクロールはエディタへ伝えない（Req 4.7）。期限の中に起きた描き直しによる調整は、ユーザーの操作と区別できないのでエディタへ伝わり、期限も延びる（Req 4.7 の但し書き。research.md の Decision）。
  - 押している間と期限の中が、要件の「プレビューを操作している間」に当たる（`isPreviewOperating`）。
  - ユーザーの操作でないと判定したときは、エディタへ書き込まない。プレビューは、次にエディタがスクロールしたときに合わせ直される（再同期しないことは Out of scope のとおり）。
  - リスナーはフックが `useEffect` で登録し、アンマウント時に解除する。`wheel`・`touchstart`・`touchmove` は passive で登録し、スクロールを妨げない。
- **一番下同士（Req 2.2）**: 同期元が一番下にあると、同期先のスクロール量は同期先の一番下（`scrollHeight − clientHeight`）になる。エディタの高さの一部は CodeMirror の推定値だが、書き込んだ後に CodeMirror が測り直しても、画面の一番上の行を動かさないように位置を調整するので、一番下では最終行と余白が見えたままになる（research.md の Decision「エディタへの補正は行わない」）。
- **何もしない場合（Req 4.5）**: エディタのインスタンスかプレビューの要素が無い、またはスナップショットを取れないときは書き込まない。同期先のスクロールできる量が 0 のときは一番上（0）に置き、すでに一番上なら書き込まない（Req 3.2）。

## Requirements Traceability

| Requirement | Summary | Components | Flows |
|-------------|---------|------------|-------|
| 1.1, 1.2 | 中間では中央で揃う（両方向） | scroll-anchor, sync-map, computeTargetScrollTop。1.2 は preview-gesture（プレビューでの操作に続くスクロールだけを同期元にする）と use-scroll-sync を通る | 同期フロー |
| 1.3 | ブロック内は高さの比率で対応 | sync-map（区間内の線形補間。内容の末尾の点と一番下の点も含む） | — |
| 1.4 | 見た目を変えない | measure / preview-marker-cache（読み取りと監視のみ）。スタイルのファイルを変更しない（File Structure Plan）。PageEditor のプレビューの余白は付け方だけを変え、高さ（表示領域の高さ − 2em）は変えない | — |
| 2.1 | 一番上同士 | scroll-anchor（`s = 0` で基準線 0）、sync-map（先頭点 `{0,0}`）、computeTargetScrollTop | — |
| 2.2 | 一番下同士 | scroll-anchor（`s ≥ R` で基準線 `scrollHeight`、逆算は `[0, R]`）、sync-map（最後の点 `{editor.scrollHeight, preview.scrollHeight}`）、measure（`R` に末尾の余白を含める） | 同期フロー |
| 2.3, 2.4 | 端での基準位置の比例移行 | scroll-anchor（`R > H` の端の区間） | — |
| 2.5 | プレビューの末尾の余白が常に付く | PageEditor のプレビューの余白（`container-type: size` と `calc(100cqh − 2em)`。計測しない） | — |
| 3.1 | 短い文書は比例 | scroll-anchor（`R ≤ H`） | — |
| 3.2 | スクロールできる量が 0 の同期先は一番上に置く | scroll-anchor（`R ≤ 0` で `scrollTopForAnchor` が 0）、use-scroll-sync（現在値と 1px 未満の差なら書き込まない） | 同期フロー |
| 3.3 | 目印が無いときは全体の比率 | sync-map（先頭点・内容の末尾の点・最後の点だけの列） | — |
| 4.1, 4.2 | 単調・連続 | scroll-anchor（連続・単調増加の区分線形）、sync-map（正規化した単調な列）、computeTargetScrollTop（両者の合成）。4.1 の但し書きは、エディタを大きく飛ばしたときの同期の、次のプレビューへの同期（research.md の Risks） | 同期フロー |
| 4.3 | 跳ね返り防止 | preview-gesture（`receivePreviewScroll`、`isPreviewOperating`）、use-scroll-sync（エディタのハンドラはプレビューを操作している間は同期しない） | 同期フロー |
| 4.4 | ユーザーの次のスクロールを取りこぼさない | use-scroll-sync（書き込みで状態を変えない。値が変わらない書き込みをしない） | 同期フロー |
| 4.5 | 準備前は何もしない | measure（null）、use-scroll-sync | 同期フロー |
| 4.6 | スクロール中も追従 | use-scroll-sync（スクロールイベントごとに同期）。既存の 25ms 間引きを維持（呼び出し側は変更しない）。preview-gesture（押している間と、スクロールが続く間は期限を延ばし、慣性スクロール中も同期を続ける） | 同期フロー |
| 4.7 | 描き直しで動いたプレビューの位置をエディタへ伝えない | preview-gesture（プレビューでのスクロール操作に続くスクロールかの判定）、use-scroll-sync（入力のリスナーの登録、プレビューのハンドラでの判定） | 同期フロー |
| 4.8 | 1 回の同期の時間をブロックの数によらず保つ（プレビューが変わった直後も） | preview-marker-cache（目印の位置を使い回し、読み直しは同期の外の次のフレームで、目印 1 つにつき `getClientRects` 1 回）、use-scroll-sync（読み直しを待つ間の同期を、読み直しの後まで遅らせる）、sync-map（二分探索で必要な区間だけを求め、`editorTopOfLine` の呼び出しを O(log N) に抑える）、measure（目印の要素を読まない） | 同期フロー |
| 5.1 | 両画面で同じ挙動 | use-scroll-sync（`PageEditor` / `PageEditorReadOnly` 共通）、measure（末尾の余白の有無を同じ式で扱う） | — |
| 5.2 | プレビュー非表示時はエディタに影響しない | measure（プレビューの表示領域の高さが 0 なら null）、use-scroll-sync（null なら書き込まない）。非表示のプレビューではスクロールイベントが起きないので、エディタへは書き込まない | 同期フロー |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Contracts |
|-----------|-------|--------|--------------|-----------|
| types | 型 | スナップショットと目印の型 | — | State |
| scroll-anchor | 純粋 | 基準線の位置と逆算 | 1.1, 1.2, 2.1–2.4, 3.1, 3.2, 4.1, 4.2 | Service |
| sync-map | 純粋 | 目印の正規化と位置の変換 | 1.1, 1.2, 1.3, 2.1, 2.2, 3.3, 4.1, 4.2, 4.8 | Service |
| computeTargetScrollTop | 純粋 | 同期先のスクロール量を決める | 1.1, 1.2, 2.1, 2.2, 3.2, 4.1 | Service |
| preview-gesture | 純粋 | プレビューでのスクロール操作の検出 | 4.3, 4.6, 4.7 | State |
| preview-marker-cache | アダプタ | 目印の位置の使い回しと作り直し | 4.8 | Service |
| measure | アダプタ | スナップショットを取る | 1.4, 2.2, 4.5, 4.8, 5.1, 5.2 | Service |
| useScrollSync | フック | イベント処理、入力のリスナー、書き込み、目印の読み直しを待つ同期の遅延 | 3.2, 4.3–4.8, 5.1, 5.2 | — |
| PageEditor のプレビューの余白 | 既存コンポーネントの変更 | プレビューの末尾の余白を CSS で付ける | 2.5 | — |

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

- `normalizeMarkers`（目印を作り直すときに 1 回だけ呼ぶ）:
  - 直前に残した目印より `line` と `top` の両方が真に大きい目印だけを、先頭から順に残す。最初の比較相手は `{ line: 1, top: 0 }`（先頭点 `{0,0}` が 1 行目の始まりを表すので、1 行目の目印と `top ≤ 0` の目印は残らない）。
  - 同じ行から始まる入れ子のブロック（引用の中の段落など）は、外側（先に現れる方）だけが残る。
  - 位置が実際より大きい目印が 1 つあると、それより後の正しい目印がまとめて捨てられ、その範囲は比例配分になる。表示上の箱を持たない目印（閉じた `<details>` の中のブロック、`display: none` の要素など）は位置がスクロールに連動する偽の値になるため、preview-marker-cache の段階で除く。それ以外に該当する要素は見つかっていない（research.md の Trade-offs）。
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

#### preview-gesture

```typescript
export type PreviewGesture =
  | { readonly state: 'none' }
  | { readonly state: 'holding' }
  | { readonly state: 'active'; readonly until: number };

/** pointer-up also covers pointercancel and window blur. */
export type PreviewInput = 'pointer-down' | 'pointer-up' | 'wheel' | 'touch' | 'key';

export const INPUT_GRACE_MS = 300;
export const SCROLL_CONTINUE_MS = 150;

export const receivePreviewInput: (
  gesture: PreviewGesture,
  input: PreviewInput,
  now: number,
) => PreviewGesture;

/** Decides whether a preview scroll follows the user's own operation on the preview. */
export const receivePreviewScroll: (
  gesture: PreviewGesture,
  now: number,
) => { readonly byUser: boolean; readonly next: PreviewGesture };

/** True while the user is operating the preview: holding, or within the active deadline. */
export const isPreviewOperating: (gesture: PreviewGesture, now: number) => boolean;
```

- `receivePreviewInput`:
  - `pointer-down` → `holding`。
  - `pointer-up`: `holding` なら `active(now + INPUT_GRACE_MS)`。それ以外はそのまま（プレビューの外で押して離した場合）。
  - `wheel` / `touch` / `key`: `holding` ならそのまま。それ以外は `active(max(until, now + INPUT_GRACE_MS))`（`none` は `until` を持たないので `now + INPUT_GRACE_MS`）。
- `receivePreviewScroll`:
  - `holding` → `byUser: true`、そのまま。
  - `active(until)` で `now ≤ until` → `byUser: true`、`active(max(until, now + SCROLL_CONTINUE_MS))`。
  - `active(until)` で `now > until`、または `none` → `byUser: false`、`none`。
- `isPreviewOperating`: `holding`、または `active(until)` で `now ≤ until` のとき true。状態は変えない。
- `now` はフックが渡す（`performance.now()`）。純粋関数は時刻を読まない。
- 定数の決め方は research.md の Decision「プレビュー → エディタの同期は、プレビューでのスクロール操作に続くスクロールに限る」。

### アダプタ

#### preview-marker-cache

```typescript
export interface PreviewMarkerCache {
  /**
   * Normalized markers of the preview body, in `root` scroll coordinates.
   * Never reads marker elements: returns null while a re-read is pending (scheduled for the next frame).
   */
  readonly get: (root: HTMLElement) => readonly LineMarker[] | null;
  readonly dispose: () => void;
}

/** `onRefreshed` is called after each re-read. */
export const createPreviewMarkerCache: (onRefreshed: () => void) => PreviewMarkerCache;
```

- 目印の位置はスクロール座標で持つので、スクロールしても変わらない。プレビューの内容か配置が変わったときだけ読み直す。読み直しは同期の外で行い、`get` は目印の要素を読まない（Req 4.8。research.md の Decision「性能の基準と、目印の位置の使い回し」）。
- 本文要素は `root.firstElementChild`（measure と同じ）。
- `get` は、次のすべてを満たすときだけ持っている目印を返す（確かめるのは本文要素の位置と大きさの読み取り 1 回だけ）。
  - 本文要素が、前回読んだときと同じ要素である。
  - 前回読んだ後に、`MutationObserver` の通知が来ていない。
  - 本文要素の幅と高さが、前回読んだときと同じである。図・画像の読み込み、`<details>` の開閉、ペインの幅の変化はこれで見つける（`ResizeObserver` は使わない。通知が同期より後のフレームに届くことがあり、同期のときに確かめる方が確実なため）。
  満たさなければ、読み直しを予約して `null` を返す。
- 監視: 本文要素に `MutationObserver`（`subtree`・`childList`・`attributes`・`characterData`）を付け、通知が来たら読み直しを予約する。入力による描き直し（行番号の変化を含む）は、大きさが変わらなくてもこれで捉える。本文要素が前回と違う要素なら、前の監視を外して付け直す。
- 予約: `requestAnimationFrame` で次のフレームに読み直す。予約済みなら重ねない（複数の通知でも読み直しは 1 回）。読み直しの後に `onRefreshed` を呼ぶ。
- 読み直し: `has-data-line` 要素のうち、`data-line` が正の整数のものについて、`getClientRects()` を 1 回だけ呼ぶ。長さが 0（表示上の箱を持たない）なら除き、そうでなければ最初の矩形で `top = rects[0].top − rootRect.top + root.scrollTop` を求める。`getBoundingClientRect()` は目印の要素には呼ばない。目印の付く要素はブロック要素か `img` なので、最初の矩形の `top` は要素の上端になる（research.md の Decision「性能の基準と、目印の位置の使い回し」）。求めた目印を `normalizeMarkers` に通し、本文要素とその幅・高さとともに持つ。
- `dispose` で監視を外し、予約を取り消す。フックがアンマウント時に呼ぶ。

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
  - `contentEnd = bodyRect.bottom − rootRect.top + root.scrollTop − (body の計算後の padding-bottom)`。ページの編集画面では `PageEditor` が本文要素に末尾の余白を付けているので、それを除いた内容の末尾になる。過去リビジョンの表示では余白が 0 なので、同じ式で扱える（Req 5.1）。
  - `scrollHeight = root.scrollHeight`、`viewportHeight = root.clientHeight`、`markers` は呼び出し側（フック）が preview-marker-cache から取って渡す。
- 1 回の同期で読む DOM は、両ペインの要素と本文要素の位置・大きさだけで、目印の要素は読まない（Req 4.8）。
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
- 状態（それぞれ `useRef`）: プレビューの `PreviewGesture`、`PreviewMarkerCache`、目印の読み直しを待って遅らせている同期の同期元（`'editor' | 'preview' | null`）。書き込みを覚える状態は持たない。
- 各ハンドラの手順:
  1. エディタのインスタンスかプレビューの要素が取れなければ終了する（Req 4.5）。
  2. エディタのハンドラ: `isPreviewOperating(gesture, now)` なら終了する（Req 4.3）。プレビューのハンドラ: `receivePreviewScroll(gesture, now)` で状態を更新し、`byUser` が false なら終了する（Req 4.3, 4.7）。
  3. `markerCache.get` で目印を取る。`null`（読み直しを待っている）なら、同期元を覚えて終了する（Req 4.8）。
  4. `measureSnapshot` → `computeTargetScrollTop` で同期先のスクロール量を求める。スナップショットが `null` なら終了する（Req 4.5, 5.2）。
  5. 同期先の現在の scrollTop と 1px 以上違うときだけ書き込む（Req 3.2, 4.4）。
- 遅らせた同期（`onRefreshed`）: 覚えた同期元があれば消してから、その同期元について手順 1〜5 を行う。ただし、同期元がプレビューのときは手順 2 を行わない（`receivePreviewScroll` はスクロールイベントごとの判定で、そのイベントはすでに判定を通っている）。同期元がエディタのときは手順 2 を行い、遅らせている間にプレビューの操作が始まっていれば同期しない（Req 4.3）。読み直しの後に本文要素がまた変わっていれば、手順 3 でまた遅らせる。遅らせるのは最大 1 フレームで、間引きの 25ms より短い（Req 4.6）。
- 入力のリスナー（System Flows「プレビューでのスクロール操作の検出」）を `useEffect` で登録し、`receivePreviewInput` に渡す。アンマウント時に解除し、`PreviewMarkerCache` の `dispose` を呼ぶ。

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
- **preview-gesture**:
  - 入力が無い（`none`）ままのスクロールは `byUser: false`（Req 4.7）。
  - `wheel` / `touch` / `key` の後 `INPUT_GRACE_MS` 以内のスクロールは `byUser: true`。期限を過ぎたスクロールは `byUser: false` で `none` に戻る（Req 4.7）。
  - `SCROLL_CONTINUE_MS` より短い間隔でスクロールが続く間は、入力から `INPUT_GRACE_MS` を過ぎても `byUser: true` が続く（慣性スクロール。Req 4.6）。
  - `pointer-down` から `pointer-up` までは、時間がたってもスクロールは `byUser: true`（スクロールバーのドラッグ）。`pointer-up` の後は `INPUT_GRACE_MS` の期限になる。
  - `holding` の間の `wheel` などは `holding` のまま。`holding` でないときの `pointer-up` は状態を変えない。
  - 期限は短くならない（遅い期限があるときの入力・スクロールで、期限が前へ戻らない）。
  - `isPreviewOperating` は `holding` と期限の中で true、期限を過ぎた `active` と `none` で false（Req 4.3）。
- **measure**: テスト環境の happy-dom では要素の位置と表示領域の高さがすべて 0 になる（表示領域の高さが 0 なので常に `null` を返す）ため、単体テストの対象にしない。座標の変換（エディタのオフセット、プレビューの末尾の余白の除外）は、下の手動スモークで確かめる。

### Integration Tests
ここでの結合テストは、フックと純粋関数を組み合わせて確かめるテストを指す。`scroll-sync/use-scroll-sync.spec.ts` に書き、app-unit プロジェクト（happy-dom を指定）で実行する。MongoDB を使う `*.integ.ts` は作らない。

- **useScrollSync**（`measure` と `preview-marker-cache` をモックしてスナップショットと目印を与え、ペインの scrollTop を操作する。判定そのものは preview-gesture の単体テストで確かめ、ここではフックが判定どおりに書き込むことを確かめる）:
  - エディタのハンドラでプレビューへ同期し、プレビューで `wheel` を起こした後のプレビューのハンドラでエディタへ同期する（Req 1.1, 1.2）。
  - エディタからプレビューへ書き込んだ後、プレビューでの入力が無いままプレビューのハンドラが呼ばれても、エディタへは書き込まない（Req 4.3）。
  - プレビューからエディタへ書き込んだ後、プレビューを操作している間に、CodeMirror の調整を模して値の違う scrollTop でエディタのハンドラが呼ばれても、プレビューへは書き込まない（Req 4.3）。
  - プレビューの操作の期限が切れた後のエディタのハンドラ呼び出しは、プレビューへ同期する（リモートカーソルへの移動を模す。Adjacent expectations）。
  - 書き込む値が現在値と同じなら書き込まず、続くユーザーのスクロールで同期が行われる（Req 4.4）。
  - プレビューで入力が無いまま、または入力の期限が切れた後に、値の違う scrollTop でプレビューのハンドラが呼ばれても、エディタへは書き込まない（Req 4.7）。
  - プレビューの要素で `pointerdown` してから `window` で `pointerup` するまでは、時間がたってもプレビューのハンドラ呼び出しでエディタへ同期する（スクロールバーのドラッグ。Req 4.6）。
  - `keydown` の対象がエディタの中の要素のときは、プレビューでの入力として扱わない（Req 4.7）。
  - フックを呼んだ時点でプレビューの要素が無く、後から要素が付いた場合でも、その要素の中で起きた `wheel` を入力として扱う（呼び出し側の描画の打ち切り）。
  - プレビューの要素で `pointerdown` した後、`pointerup` の代わりに `window` の `blur` が来たら、押している状態が終わる（Req 4.7）。
  - 主ボタン以外の `pointerdown` では押している状態にならない。プレビューの中のハンドラが `pointerup` の伝播を止めても、押している状態は終わる。
  - 目印の読み直しを待っている（`get` が `null`）間のハンドラ呼び出しは書き込まず、`onRefreshed` の後に、覚えた同期元からの同期を書き込む。エディタからの同期を遅らせている間にプレビューで `wheel` が起きたら、`onRefreshed` の後もプレビューへは書き込まない（Req 4.3, 4.8）。
  - アンマウントすると、入力のリスナーと目印の監視が解除される。
  - エディタのインスタンスかプレビューの要素が無いとき、またはスナップショットが取れないとき、どちらにも書き込まない（Req 4.5。表示領域の高さが 0 なら `null` を返す規則そのもの（Req 5.2）は手動スモークで確かめる）。
- **preview-marker-cache**（`preview-marker-cache.spec.ts`。`getBoundingClientRect` / `getClientRects` を差し替えた happy-dom の要素で確かめる。`requestAnimationFrame` は Vitest の偽のタイマーで進める）:
  - `get` は目印の要素を読まない。最初の `get` は `null` を返し、次のフレームで 1 回だけ読み直して `onRefreshed` を呼ぶ。その後の `get` は読み直した目印を返し、何回呼んでも目印の要素を読まない。
  - 本文要素の子孫の追加・削除・属性の変更の後、本文要素の幅か高さが変わった後、本文要素が別の要素に替わった後の `get` は `null` を返し、次のフレームで読み直す。
  - 同じフレームの中の複数の変化と `get` で、読み直しは 1 回だけ。読み直しでは目印 1 つにつき `getClientRects` を 1 回だけ呼び、`getBoundingClientRect` は呼ばない。
  - `data-line` が正の整数でない要素と、表示上の箱を持たない要素を除く。
  - `dispose` の後は通知が来ても何もせず、予約していた読み直しも行わない。

### Performance Tests（Req 4.8）
現行の実装は、1 回の同期で位置を読む要素は二分探索の O(log N) 個だが、毎回すべての目印を取り直して `data-line` 属性を読むので、処理量は O(N) である（research.md「現行ロジックの計算」）。新しい実装は、プレビューが変わった直後を含めて、1 回の同期の処理量がブロックの数 N によらない（O(log N)）ことを確かめる。O(N) の目印の読み直しは同期の外で、プレビューの変化 1 回につき 1 回までであることを確かめる。

- **処理量（`scroll-sync/scroll-sync-cost.spec.ts`、Vitest・happy-dom、CI で実行）**:
  - 目印の要素を 350 / 1,000 / 5,000 個持つプレビューの DOM と、`lineBlockAt` の呼び出しを数える `mock<EditorView>()` を用意し、`measure` はモックせずにフックのハンドラを呼ぶ。happy-dom では位置と大きさがすべて 0 で、そのままでは `measure` が `null` を返して何も確かめられないので、次を差し替える。
    - 両ペインのスクロール要素（プレビューの要素と、実際の要素にした `scrollDOM`）の `clientHeight`・`scrollHeight`（`Object.defineProperty`）。
    - 目印の要素・本文要素・スクロール要素の `getBoundingClientRect` / `getClientRects`。
    - `EditorView` のモックの `documentTop`・`lineBlockAt`・`state.doc`。
  - エディタのハンドラを 200 回呼んだ後、プレビューで `wheel` を起こしてからプレビューのハンドラを 200 回呼ぶ（順を逆にすると、プレビューの操作の期限の中でエディタのハンドラが何もしない）。毎回、ペインの scrollTop を変えてから呼び、`requestAnimationFrame` を 1 フレーム進めた後に、同期先の scrollTop が書き換わったことを確かめる（同期が実際に走っていることの確認。読み直しを待って遅れた同期も含む）。途中で 1 回、本文要素の子孫を 1 つ書き換える。
  - ハンドラの中では、目印の要素の位置を一度も読まない。目印を読むのは、最初の読み直しと、書き換えの後の読み直しの 2 回だけで、どちらもハンドラの外の読み直しの中。`lineBlockAt` の呼び出しは 1 回の同期あたり `⌈log2(N + 3)⌉ + 3` 回以内（`mapPosition` の `⌈log2(点の数)⌉ + 2` 回と、measure が内容の末尾を求める 1 回）。
  - 処理時間はこのテストでは測らない。happy-dom では位置の読み取りに描画の処理が伴わず、差し替えた関数の時間を測るだけになり、並列の CI では揺れも大きいため。処理時間は下の Playwright のテストで測る。
- **実ブラウザでの処理時間（`apps/app/playwright/23-editor/scroll-sync-performance.spec.ts`、Playwright・Chromium）**:
  - 見出し・段落・リスト・表・コードブロック・画像を繰り返した Markdown で、ブロックが約 350 個・約 1,000 個・約 5,000 個のページを作り、編集画面を開く。画像は、スクロールしているだけで読み直しが続いていないことを確かめるために含める（research.md の Risks「スクロールしているだけで読み直しが続く」）。
  - 各ペインのスクロール要素の scrollTop を変えてスクロールイベントを同期的に送り（プレビューは先に `wheel` を送る）、送る前後の時間をページの中で `performance.now()` で測る。目印の読み直しを待って同期が遅れた場合は、次のフレームの同期先の書き込みまでの処理時間を、読み直しの時間を除いて足す（同期先の scrollTop が変わったフレームで判断する）。`PageEditor` の 25ms の間引きは最初の呼び出しをその場で実行するので、測った時間に同期の処理が入る。間引きの間隔より長く間を空けて、各方向 100 回ずつ測る。
  - テストは DOM のイベントと画面の操作、DOM の関数の呼び出しを数えること（`Element.prototype.getClientRects` などを `page.addInitScript` で包む）だけを使い、スクロール同期の実装の内部（モジュール・関数）に触れない。置き換える前の実装（master）でも同じテストがそのまま動き、下の「現行の実装との比較」に使う。
  - 時間の基準（下の 2 倍以内の判定と「現行の実装との比較」）は、環境変数 `SCROLL_SYNC_TIMING_CHECKS=1` を付けた計測の実行でだけ判定し、満たさなければテストを失敗させる。付けない実行（CI を含む）では、時間の判定の結果を注記（`scroll-sync-performance-checks`）に記録するだけで、テストを失敗させるのは目印の `getClientRects` の呼び出しの回数だけである（research.md の Decision「性能の基準と、目印の位置の使い回し」）。計測の実行は、`apps/app` で `SCROLL_SYNC_TIMING_CHECKS=1 pnpm playwright test 23-editor/scroll-sync-performance --project=chromium --workers=1 --reporter=json` を、低速化なしで 1 回、`SCROLL_SYNC_CPU_THROTTLE=4` を付けて `--grep "about (350|1000) blocks|compare the medians"` で 1 回、1 つずつ行う。規模をまたぐ判定のために、規模ごとのテストは直列の describe の中で同じワーカーで動き、最後のテストでまとめて判定する。
  - **スクロールを続けているときの同期**: 画像の読み込みが終わり、プレビューの DOM が 1 秒間変わらなくなった後に測る（コードブロックは最初の描画の後に色付けの部品へ 1 回差し替わるため）。1,000 個と 5,000 個のページの中央値が、350 個のページの中央値の 2 倍以内（ただし差が 0.5ms 未満なら可）。測っている間、目印の要素（`.has-data-line`）の `getClientRects` が呼ばれない。
  - **プレビューが変わった直後の同期**: エディタで 1 文字入力し、プレビューの本文要素が書き換わるのを待ってから、プレビューのスクロールで 1 回同期させて測る。これを 20 回繰り返す。基準は上と同じ（1,000 個と 5,000 個のページの中央値が、350 個のページの中央値の 2 倍以内）。
  - **目印の読み直しそのもの**: 上の 20 回で、読み直しの時間（同期の外）も測って各規模の中央値を記録する。基準は置かない（research.md の Decision「性能の基準と、目印の位置の使い回し」）。
- **現行の実装との比較（手動。実装の最初のタスクと最後のタスクで行い、research.md に記録する。テストの中の現行の値の表との判定は、上の計測の実行でだけ行う）**: 上の Playwright のテストを、置き換える前の実装（master）と新しい実装の両方で、Chrome の CPU 4 倍低速化の条件で 350 / 1,000 個のページについて、低速化なしの条件で 350 / 1,000 / 5,000 個のページについて実行する（5,000 個のページは、低速化するとプレビューが変わった直後の計測がテストの制限時間を超えるため、低速化なしだけで測る）。スクロールを続けているときの同期と、プレビューが変わった直後の同期のそれぞれで、新しい実装の時間の中央値が、各規模・各条件で現行の中央値の 2 倍以内（現行が 0.5ms 未満なら 1ms 以内）であること。目印の読み直しそのものの時間も記録する。基準の根拠は research.md の Decision「性能の基準と、目印の位置の使い回し」。

### E2E/UI Tests（手動スモーク）
- 長い文書（見出し・段落・リスト・表・画像・コードブロックを含む）で、エディタ・プレビューのそれぞれをスクロールし、中間では中央で同じ箇所が並ぶこと（Req 1）。
- 編集画面を開いた直後（ウィンドウの大きさを変えずに）、プレビューを一番下までスクロールすると、最後の内容が上端付近に来ること。閲覧モードに戻ってウィンドウの大きさを変え、編集画面に戻った後も同じであること（Req 2.5）。
- 一番上同士・一番下同士が揃うこと。ページの編集画面で、エディタを一番下までスクロールすると最終行が上端付近に来て、プレビューも一番下まで動き、最後の内容が上端付近に来ること。プレビューを一番下までスクロールしたときも、エディタが一番下まで動くこと（Req 2.1, 2.2）。
- 長い文書でプレビューを一番下まで一気に飛ばしたとき、エディタが一番下（最終行が上端付近）に止まること（Req 2.2）。ずれが目立つ場合は、research.md の Decision「エディタへの補正は行わない」の Follow-up に従う。
- 端の移行区間をゆっくりスクロールして、表示が跳ばないこと（Req 4.2）。内容の末尾が見えている辺りから一番下へスクロールしても、相手側が引き戻されないこと（Req 4.1）。
- 閉じた `<details>` を含む文書で、その前後をスクロールしても対応が跳ばず、逆戻りしないこと（Req 1.3, 4.1, 4.2）。`<details>` を開閉した後も対応がずれないこと（目印の読み直し）。
- Marp のスライドのページで、同期が従来と同程度に追従すること（1 行のずれは許容。research.md「プレビュー側の目印」）。
- 短い文書（1 画面に少し収まらない程度）で、自然に追従すること（Req 3.1）。
- 過去リビジョンの読み取り専用表示（どちらのペインにも末尾の余白が無い）でも、ページの編集画面と同じ考え方で一番上同士・一番下同士が揃うこと（Req 5.1）。
- 画面幅を狭めてプレビューを隠した状態で、エディタのスクロールが従来どおりであること（Req 5.2）。
- 長い文書の末尾に PlantUML の図を置き、図を編集し続けても、エディタのスクロール位置とカーソルが動かないこと（Req 4.7）。PlantUML の GET / POST の両方で、書きかけの記述でエラーの画像・文言に変わる場合を含む。PlantUML サーバーを使えない環境では、末尾に大きな画像や mermaid の図を置いて同じことを確かめる。
- プレビューを、ホイール、スクロールバーのドラッグ、キー操作（プレビューをクリックしてから PageDown など）、プレビュー内の見出しへのリンクのクリック、タッチの慣性スクロール（タブレット）で動かしたとき、エディタが追従し続け、プレビューが引き戻されないこと（Req 1.2, 4.3, 4.6）。
- プレビューを操作してから少しおいて（操作の期限が切れた後に）、リモートカーソルへの移動でエディタを動かしても、プレビューが追従すること（Adjacent expectations）。
- 編集画面を開いた直後（描画の設定を読み込む前にフックが動いた場合）や、過去リビジョンの表示を切り替えた後でも、プレビューのスクロールでエディタが追従すること（Req 1.2, 5.1）。
- 入力でプレビューが描き直された後や、画像が読み込まれた後にスクロールしても、対応がずれないこと（目印の読み直し）。

## Performance & Scalability
- スクロールイベントは既存の 25ms 間引きのまま。
- 1 回の同期の処理量: 両ペインの要素・本文要素の位置と大きさの読み取りが定数回、二分探索が O(log N)、`lineBlockAt` が O(log N) 回（1 回あたり O(log L)、L は文書の行数）。現行（位置の読み取りは O(log N) 個だが、毎回すべての目印の属性を読むので O(N)）より、ブロックの数が多いほど小さくなる。
- 目印の読み直しは O(N) の要素の読み取り（目印 1 つにつき `getClientRects` 1 回）で、同期の外（次のフレーム）で行う。同期は、プレビューが変わった直後も O(log N) のまま（Req 4.8）。読み直しを待つ間の同期は最大 1 フレーム遅れる。読み直しが起きるのは次の場合（research.md の Risks「目印の読み直しのコスト」）。
  - 入力によるプレビューの描き直しの後。プレビューは `PageEditor` の間引き（100ms の debounce と 150ms の throttle）を経て描き直されるので、キー入力ごとではない。描き直し自体が文書全体の Markdown の変換と描画で O(N) の処理なので、読み直しが入力 1 回あたりの処理の桁を変えることはない。
  - 図・画像の読み込み、`<details>` の開閉、ペインの幅の変化の後（次の同期が本文要素の大きさの変化を見つけたとき）。
- 書き込みは 1 回の同期につき同期先への 1 回だけで、補正のための 2 回目の計測は無い。
