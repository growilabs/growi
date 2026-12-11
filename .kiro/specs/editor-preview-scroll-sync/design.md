# Technical Design Document

## Overview

**Purpose**: 編集画面のエディタとプレビューのスクロール同期で、左右の内容が揃う位置（基準位置）を画面中央にする。文書の先頭付近・末尾付近では基準位置を上端・下端へ比例して移し、先頭同士・末尾同士を揃える。

**Users**: エディタとプレビューを並べて執筆・確認するユーザー（ページ編集画面、過去リビジョンの読み取り専用表示）。

**Impact**: `apps/app` のスクロール同期（`ScrollSyncHelper.tsx`）を、純粋関数に切り出した新しい実装に置き換える。変更は `apps/app/src/client/components/PageEditor/` の中に閉じる。`packages/editor`、プレビューの描画、エディタ・プレビューの見た目は変えない。

### Goals
- 中間では画面中央で左右が揃う（Req 1）。
- 先頭では先頭同士、末尾では末尾同士が揃い、その間は表示が跳ばない（Req 2, 3, 4）。
- 図・画像の読み込みなどの描き直しで動いたプレビューの位置を、エディタへ伝えない（Req 4.7）。
- 計算と状態の遷移は DOM に依存しない純粋関数として単体テストできる。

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
- プレビューでのスクロール操作の検出（プレビュー → エディタの同期を、ユーザーの操作に続くスクロールに限る条件）。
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
- `window` への入力のリスナー（`wheel`・`touchstart`・`touchmove`・`pointerdown`・`keydown` を capture で、`pointerup`・`pointercancel`・`blur`）。フックが登録・解除する。`PageEditor` / `PageEditorReadOnly` の `onScroll` の登録方法は変えない。
- 純粋関数のモジュール（`types`、`scroll-anchor`、`sync-map`、`compute-target-scroll-top`、`scroll-guard`、`preview-gesture`）は、DOM と CodeMirror のどちらにも依存しない。

### Revalidation Triggers
- プレビューの目印の付け方の変更（クラス名・属性名、対象タグ、行番号が 1 始まりであること）。Marp のスライドの目印は 0 始まりで、1 行のずれを許容している（research.md「プレビュー側の目印」）。
- プレビューに渡す Markdown とエディタの文書とで、行番号がずれる変更（Front Matter の除去など）。
- 編集画面のペイン構成の変更（スクロールする要素が `previewRef` の要素や `scrollDOM` でなくなる場合）。
- `scrollPastEnd()` の高さの決め方、または `PageEditor` がプレビューに付ける末尾の余白（`pastEndStyle`）の付け方の変更（本設計はどちらも内容の末尾で範囲を決めるので影響しない想定だが、確認する）。
- `Preview` の DOM 構造の変更（本文要素が `previewRef` の要素の最初の子要素でなくなる場合）。
- `useScrollSync` を使う画面の追加、または 25ms の間引きの変更（Req 4.6）。
- プレビューを自動でスクロールさせる機能の追加（ユーザーの操作なしにプレビューの位置を変えるものは、Req 4.7 によりエディタへ伝わらない。伝えるべきものなら、その機能を入力として扱う）。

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
      Hook --> Guard[scroll-guard]
      Hook --> Gesture[preview-gesture]
      Compute --> Anchor[scroll-anchor]
      Compute --> Map[sync-map]
    end
  end
  Measure -. read only .-> CM[EditorView]
  Measure -. read only .-> DOM[Preview DOM]
```

- **パターン**: 「計測（アダプタ）→ 純粋な計算 → 書き込み（フック）」の 3 段。計測は数値のスナップショットを作るだけ、計算はそのスナップショットから同期先のスクロール量を返すだけ、フックはイベント処理と書き込みだけを持つ。同期するかどうかの判断（跳ね返り防止と補正の段階、プレビューでの操作の検出）も純粋関数の状態の遷移にし、フックはその結果に従って予約と取り消しを行う。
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
    ├── scroll-guard.ts                  # 純粋: 跳ね返り防止と補正の段階の状態と遷移
    ├── scroll-guard.spec.ts
    ├── preview-gesture.ts               # 純粋: プレビューでのスクロール操作の検出（スクロールがユーザーの操作に続くものかの判定）
    ├── preview-gesture.spec.ts
    ├── measure.ts                       # アダプタ: EditorView / プレビュー DOM → スナップショット
    ├── use-scroll-sync.ts               # フック: イベント処理、入力のリスナー、書き込み、補正、予約と取り消し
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
  participant G as scroll-guard
  participant M as measure
  participant C as computeTargetScrollTop
  participant T as Target pane
  U->>S: scroll
  S->>H: onScroll (throttled 25ms)
  H->>G: scroll（このペインの状態）
  alt effect が none（同期で動いたもの）
    H->>H: 何もしない
  else effect が sync
    opt 同期元がプレビュー
      H->>H: receivePreviewScroll で、プレビューでのスクロール操作に続くスクロールかを判定
      Note over H: 操作に続かない（描き直しによる位置の調整など）なら、ここで終了する（Req 4.7）
    end
    H->>M: スナップショットを取る
    M-->>H: ScrollSyncSnapshot or null
    H->>C: (snapshot, source)
    C-->>H: 同期先のスクロール量 or null
    opt 値があり、同期先の現在値と 1px 以上違う
      alt 同期先がプレビュー
        H->>T: scrollTop を書き込み、読み直す
        H->>G: wrote-preview(読み直した値) → expect
      else 同期先がエディタ
        H->>T: scrollTop を書き込む
        H->>G: wrote-editor(新しい番号 n) → settling(n, awaiting-correction)
        H->>T: 段階に入ったので、requestMeasure（key 付き）と 100ms のタイマーを登録する
        T-->>H: requestMeasure の write で次のフレームを予約し、そのフレームで（またはタイマーの期限で）due(n, awaiting-correction)
        H->>G: due(n, awaiting-correction) → effect が correct
        H->>M: スナップショットを取り直し、1 回だけ再計算する
        H->>T: 1px 以上違えば書き込み直す
        H->>G: corrected(n, 書き込んだか, その時点の scrollTop)
        alt 補正で書き込んだ
          G-->>H: settling(n, awaiting-settle)
          H->>T: 段階に入ったので、requestMeasure と 100ms のタイマーを登録し直す
          T-->>H: 次のフレームで（またはタイマーの期限で）due(n, awaiting-settle)
          H->>G: due(n, awaiting-settle) → expect(その時点の scrollTop)
        else 書き込まなかった
          G-->>H: expect(その時点の scrollTop)
        end
      end
    end
  end
```

- **跳ね返り防止と補正の段階（Req 4.3, 4.4）**: ペインごとに次のいずれかの状態を持つ（`scroll-guard`）。状態の遷移はすべて純粋関数 `stepScrollGuard` が決め、フックはその結果に従って書き込み・予約・取り消しを行うだけにする。
  - `idle`: スクロールイベントはユーザー操作として同期する（プレビューでは、さらに下の「プレビューでのスクロール操作の検出」を通ったものだけ）。
  - `expect(v)`: 同期で書き込んだ後。`v` は書き込んだ直後に読み直した `scrollTop` で、ブラウザによる丸めや範囲の切り詰めが反映された値である。現在の scrollTop が `v` と 1px 未満の差であるハンドラ呼び出しは、何度でも同期で動いたものとして無視し、状態も変えない。差があればユーザー操作として同期し、`idle` に戻す（間引きで同期のイベントとユーザーのイベントが 1 回にまとまった場合を含む）。1 回で使い切る形にしないのは、25ms の間引きでは、後回しになっていた呼び出しが書き込みのスクロールイベントより先に動くことがあり、呼び出しの回数とイベントの回数が対応しないためである（research.md）。
  - `settling(n, phase)`: エディタへ書き込んでから補正の後の待ちが終わるまで（エディタだけ）。この間のエディタのスクロールイベントは、値にかかわらずすべて無視する。CodeMirror はスクロールイベントのたびにその場で測り直し、画面の一番上の行が動かないように自分で `scrollTop` を書き換える（research.md）。この書き換えをユーザー操作と取り違えて、プレビューへ同期し返さないためである。`n` は書き込みごとに増やす番号で、ユーザーがプレビューをスクロールし続けて書き込みが続くと、古い番号に宛てた `due` / `corrected` は状態と番号が合わないので何もしない。`phase` は補正がどこまで進んだかを表す。
    - `awaiting-correction`: 書き込んだ後、補正を行うのを待っている。
    - `awaiting-settle`: 補正で書き込んだ後、その書き込みに続く CodeMirror の位置の調整が終わるのを待っている。
    - 補正を済ませたかどうかは `phase` だけで決まり、状態の外に別の記録を持たない。`awaiting-settle` から `awaiting-correction` へは戻らないので、補正は同期 1 回につき 1 回である。
  - 値が変わらない書き込みはせず、状態も変えない。そのため、ユーザーの次のスクロールは必ず同期のきっかけになる（Req 4.4）。補正の後の待ちが終わるまで（通常 2〜3 フレーム、保険の経路では最大約 200ms）の間にユーザーがエディタをスクロールした場合はそのイベントを無視するが、スクロールを続ければ次のイベントで同期される。
- **段階ごとの予約（フック）**: エディタの状態が `settling` のある段階に入るたびに（番号か段階が変わるたびに）、前に予約したものを取り消してから、次の 2 つを登録する。状態が `settling` でなくなったときも、予約したものを取り消す。
  - `view.requestMeasure({ key: 補正用の固定の key, read: 何もしない, write: 次のフレームの処理を予約 })` と、そのフレームでの `due(n, 登録したときの段階)`。key を付けるので、書き込みが続いても予約は積み重ならず、まだ実行されていない予約は最新のものに置き換わる。
  - 100ms の保険のタイマーと、その期限での `due(n, 登録したときの段階)`。
  - `due` は登録したときの番号と段階を持ち、`stepScrollGuard` は今の状態と番号・段階の両方が合うときだけ扱う。先に来た方の `due` で補正が行われるか状態が `expect` に移り、段階を出るときにもう一方は取り消される。取り消せない requestMeasure が遅れて実行されても、番号か段階が合わないので何もしない。`due` の扱いは段階だけで決まり、フレームから来てもタイマーから来ても同じである。`awaiting-correction` なら補正を 1 回行い（effect `correct`）、`awaiting-settle` なら `expect(その時点の scrollTop)` に移る。
- **エディタへの補正（Req 2.2, 2.4）**:
  - 画面外の行の高さは推定値なので、エディタへ書き込むと、CodeMirror が新しく見えた行を測り直し、位置がずれうる。
  - CodeMirror の測り直しのサイクルは「高さの測り直し → requestMeasure の read → write → 画面の一番上の行が動かないように高さの変化ぶん `scrollTop` を足す」の順に進む（research.md）。サイクルの中で補正を書き込むと、最後の足し込みで二重にずれるため、**補正はサイクルが終わった後に行う**。
  - 手順（方式 B）: `awaiting-correction` で登録した requestMeasure の write で次のフレームを予約し、そのフレームで `due(n, awaiting-correction)` を送る。CodeMirror は表示範囲が変わらなかった測り直しのループで requestMeasure を実行し、write の後に自分の位置の調整を行う。補正をこの write の中で書き込まず次のフレームへ回すので、補正は CodeMirror の調整が済んだ後の値をもとに行われる。`due(n)` に対して `stepScrollGuard` が `correct` を返したら、スナップショットを取り直して再計算し、1px 以上ずれていれば書き込み直して、`corrected(n, 書き込んだか, その時点の scrollTop)` を送る。書き込んだ場合は `awaiting-settle` に進み、その書き込みに続く CodeMirror の調整を、同じ key の requestMeasure の後のフレームまで待つ。こうして、補正の書き込みと、それに続く CodeMirror の調整で起きるイベントの両方を `settling` の間に受けて無視し、それ以降のイベントだけをユーザー操作として扱う（Req 4.3）。書き込まなかった場合は、その場で `expect(その時点の scrollTop)` に移る。
  - 取り消し: アンマウント時とエディタのインスタンスが変わったときに、予約した次のフレームの処理とタイマーを取り消し、状態を `idle` に戻す。
  - 保険: CodeMirror は、測り直しが 5 回を超えて打ち切られたときやビューが破棄されたときに、requestMeasure を実行しないことがある（research.md）。各段階の 100ms のタイマーがこれを補う。`awaiting-correction` でタイマーが先に来たときは、タイマーの中で補正を行う。タイマーは CodeMirror の測り直しのサイクルの外で動くので、二重にずれることはない。補正で書き込めば、通常の経路と同じく `awaiting-settle` に進み、その段階の予約が改めて登録される。`awaiting-settle` でタイマーが先に来たときは、待ちを打ち切って `expect` に移る。段階は 2 つで後戻りしないので、1 回の同期で登録するタイマーは最大 2 回である。低速な環境で保険が先に動いても、補正が抜けず（Req 2.2, 2.4）、補正の書き込みに続く CodeMirror の調整のイベントも `settling` の間に受けて無視する（Req 4.3）。
  - 実装の最初のタスクで、長い文書でプレビューを末尾まで飛ばしてエディタが末尾に止まることを実機で確かめる。止まらない場合は、research.md に残した代替案を検討して設計を改訂する。
  - 補正では、エディタが書き込んだ値より上へ戻ることがある（新しく見えた行が推定より低かった場合）。文書の途中でも末尾でも起きうる。これは要件 4.1 の但し書き (a)（同期でエディタを動かした直後に、同期 1 回につき 1 回まで、要件 1〜3 の対応位置へ合わせ直す）で許された動きで、末尾では要件 2.4 を守るためにも必要になる。
  - 補正は同期の一部であり、新しい同期のきっかけ（Boundary Context の「スクロールだけ」）は増やさない。
- **プレビューでのスクロール操作の検出（Req 4.7）**:
  - 図・画像の読み込みや内容の描き直しでプレビューの高さが変わると、ブラウザはスクロール位置を調整する（scroll anchoring による位置合わせや、スクロールできる範囲が縮んだときの切り詰め）。このときも `scroll` イベントが起き、イベントからはユーザーの操作と区別できない（research.md「描き直しで起きるプレビューのスクロール」）。そのため、プレビュー → エディタの同期は、プレビューでのスクロール操作に続くスクロールに限る。
  - フックはプレビューでの操作の状況を `PreviewGesture`（`preview-gesture`、純粋関数）として持ち、次のイベントを入力として渡す。
    - リスナーはすべて `window` に付け、イベントの対象がプレビューの要素の中かどうかを、イベントのたびに `previewRef.current?.contains(target)` で確かめる。呼び出し側は `useScrollSync` を呼んだ後に描画を早く打ち切ることがあり（`PageEditor` の編集できない場合や描画の設定を読み込む前、`PageEditorReadOnly` の最新のリビジョンを表示する場合）、フックの effect が動いた時点ではプレビューの要素がまだ無いことや、後から付け外しされることがあるため、プレビューの要素に直接は付けない。
    - `pointerdown`（capture。対象がプレビューの中なら押している）と、`pointerup` / `pointercancel` / `blur`（離した。`blur` は、押している途中でウィンドウのフォーカスが外れて `pointerup` が届かない場合のため）。スクロールバーのドラッグは、ドラッグ中にプレビューの要素へ移動のイベントが来ないので、時間ではなく押している間で判定する。プレビュー内のリンクのクリックによるスクロールも、離した直後の期限の中に入る。
    - `wheel`・`touchstart`・`touchmove`（capture。対象がプレビューの中のもの）。
    - `keydown`（capture）のうち、イベントの対象がプレビューの中の要素か `document.body` のもの。フォーカスがエディタにあるときのキー入力は、対象がエディタの中の要素なので含めない。
  - 判定: 押している間のスクロールはすべてユーザーの操作とする。それ以外は、最後の入力から 300ms 以内のスクロールをユーザーの操作とし、ユーザーの操作と判定するたびに期限を「そのときから 150ms 後」まで延ばす（今の期限の方が遅ければそのまま）。慣性スクロール（タッチを離した後やホイールの後に続くスクロール）は途切れずにイベントが続くので、期限が延び続けて同期が続く（Req 4.6）。スクロールが 150ms 途切れると期限が切れ、その後の描き直しによるスクロールはエディタへ伝えない（Req 4.7）。期限の中に起きた描き直しによる調整は、ユーザーの操作と区別できないのでエディタへ伝わり、期限も延びる（Req 4.7 の但し書き。research.md の Decision）。
  - 判定は、跳ね返り防止で `sync` になった呼び出しにだけ行う。同期で動いたプレビューのイベントは、期限を延ばさない。
  - ユーザーの操作でないと判定したときは、エディタへ書き込まない。プレビューの跳ね返り防止の状態は `stepScrollGuard` の結果のままにする。プレビューは、次にエディタがスクロールしたときに合わせ直される（再同期しないことは Out of scope のとおり）。
  - エディタ → プレビューの同期には、この判定を入れない。リモートカーソルへの移動など、エディタを自動でスクロールさせる機能は従来どおり同期のきっかけになる（Adjacent expectations）。プレビューを操作した直後にエディタが自動でスクロールしても、プレビューは追従する。ただし、プレビューからの同期でエディタへ書き込んだ後の `settling` の間（通常 2〜3 フレーム、保険の経路では最大約 200ms）に起きたエディタの自動スクロールは無視される（research.md の Risks）。
  - リスナーはフックが `useEffect` で登録し、アンマウント時に解除する。`wheel`・`touchstart`・`touchmove` は passive で登録し、スクロールを妨げない。
- **何もしない場合（Req 3.4, 4.5）**: スナップショットを取れない、または同期元のスクロールできる量が 0 のときは書き込まない。同期先のスクロールできる量が 0 のときは一番上（0）に置き、すでに一番上なら書き込まない（Req 3.2）。

## Requirements Traceability

| Requirement | Summary | Components | Flows |
|-------------|---------|------------|-------|
| 1.1, 1.2 | 中間では中央で揃う（両方向） | scroll-anchor, sync-map, computeTargetScrollTop。1.2 は preview-gesture（プレビューでの操作に続くスクロールだけを同期元にする）と use-scroll-sync を通る | 同期フロー |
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
| 4.3 | 跳ね返り防止 | scroll-guard（`expect` / `settling` とその段階）、use-scroll-sync（段階ごとの予約。補正で書き込んだ後は `awaiting-settle` で CodeMirror の調整が終わるまで待つ）。4.3 の但し書き（補正の後の待ちが終わった後に、エディタが自ら位置を変えた場合）は research.md の Risks | 同期フロー |
| 4.4 | ユーザーの次のスクロールを取りこぼさない | scroll-guard（`expect` で値の違うイベントは同期する、`awaiting-settle` の `due` と書き込まなかった補正で `expect` へ移す）、use-scroll-sync（値が変わらない書き込みをしない） | 同期フロー |
| 4.5 | 準備前は何もしない | measure（null）、use-scroll-sync | 同期フロー |
| 4.6 | スクロール中も追従 | use-scroll-sync（スクロールイベントごとに同期）。既存の 25ms 間引きを維持（呼び出し側は変更しない）。preview-gesture（押している間と、スクロールが続く間は期限を延ばし、慣性スクロール中も同期を続ける） | 同期フロー |
| 4.7 | 描き直しで動いたプレビューの位置をエディタへ伝えない | preview-gesture（プレビューでのスクロール操作に続くスクロールかの判定）、use-scroll-sync（入力のリスナーの登録、プレビューのハンドラでの判定） | 同期フロー |
| 5.1 | 両画面で同じ挙動 | use-scroll-sync（`PageEditor` / `PageEditorReadOnly` 共通） | — |
| 5.2 | プレビュー非表示時はエディタに影響しない | measure（プレビューの表示領域の高さが 0 なら、目印を読まずに null）、use-scroll-sync（null なら書き込まない）。非表示のプレビューではスクロールイベントが起きないので、エディタへは書き込まない | 同期フロー |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Contracts |
|-----------|-------|--------|--------------|-----------|
| types | 型 | スナップショットと対応点の型 | — | State |
| scroll-anchor | 純粋 | 基準線の位置と逆算 | 1.1, 1.2, 2.1–2.6, 3.1, 3.2, 4.1, 4.2 | Service |
| sync-map | 純粋 | 対応点の列と位置の変換 | 1.1, 1.2, 1.3, 2.1, 2.2, 3.3, 4.1, 4.2 | Service |
| computeTargetScrollTop | 純粋 | 同期先のスクロール量を決める | 1.1, 1.2, 2.1, 2.2, 2.4, 3.2, 3.4, 4.1 | Service |
| scroll-guard | 純粋 | 跳ね返り防止と補正の段階の状態と遷移 | 2.2, 2.4, 4.1, 4.3, 4.4 | State |
| preview-gesture | 純粋 | プレビューでのスクロール操作の検出 | 4.6, 4.7 | State |
| measure | アダプタ | スナップショットを取る | 1.4, 2.3, 2.4, 4.5, 5.2 | Service |
| useScrollSync | フック | イベント処理、入力のリスナー、書き込み、補正、予約と取り消し | 2.2, 2.4, 3.2, 3.4, 4.1, 4.3–4.7, 5.1, 5.2 | — |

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

### 跳ね返り防止と補正の段階

#### scroll-guard

```typescript
export type SettlingPhase = 'awaiting-correction' | 'awaiting-settle';

export type ScrollGuard =
  | { readonly state: 'idle' }
  | { readonly state: 'expect'; readonly scrollTop: number }
  | { readonly state: 'settling'; readonly token: number; readonly phase: SettlingPhase };

export type GuardEvent =
  | { readonly type: 'scroll'; readonly scrollTop: number }
  | { readonly type: 'wrote-preview'; readonly scrollTop: number }
  | { readonly type: 'wrote-editor'; readonly token: number }
  | {
      readonly type: 'due';
      readonly token: number;
      readonly phase: SettlingPhase;
      readonly scrollTop: number;
    }
  | {
      readonly type: 'corrected';
      readonly token: number;
      readonly wrote: boolean;
      readonly scrollTop: number;
    };

/** sync: treat the scroll as the user's and sync the other pane. correct: run the one correction now. */
export type GuardEffect = 'none' | 'sync' | 'correct';

export const stepScrollGuard: (
  guard: ScrollGuard,
  event: GuardEvent,
) => { readonly next: ScrollGuard; readonly effect: GuardEffect };
```

遷移表（表に無い組み合わせは `next: guard`（そのまま）、`effect: none`）:

| 状態 | イベント | next | effect |
|------|----------|------|--------|
| `idle` | `scroll` | `idle` | `sync` |
| `expect(v)` | `scroll`（`v` との差が 1px 未満） | `expect(v)`（使い切らない） | `none` |
| `expect(v)` | `scroll`（1px 以上の差） | `idle` | `sync` |
| `settling(n, *)` | `scroll` | そのまま | `none` |
| 任意 | `wrote-preview(v)` | `expect(v)` | `none` |
| 任意 | `wrote-editor(n)` | `settling(n, awaiting-correction)` | `none` |
| `settling(n, awaiting-correction)` | `due(n, awaiting-correction)` | そのまま | `correct` |
| `settling(n, awaiting-settle)` | `due(n, awaiting-settle, s)` | `expect(s)` | `none` |
| `settling(n, awaiting-correction)` | `corrected(n, wrote: true)` | `settling(n, awaiting-settle)` | `none` |
| `settling(n, awaiting-correction)` | `corrected(n, wrote: false, s)` | `expect(s)` | `none` |

- 番号か段階が今の状態と違う `due`、番号が違うか `awaiting-correction` でない状態への `corrected`、`settling` でない状態への `due` / `corrected` は何もしない（古い同期や前の段階の予約が遅れて来た場合。Req 4.1）。
- `wrote-preview` はプレビューの状態に、`wrote-editor` / `due` / `corrected` はエディタの状態にだけ送る（フックが守る）。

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
```

- `receivePreviewInput`:
  - `pointer-down` → `holding`。
  - `pointer-up`: `holding` なら `active(now + INPUT_GRACE_MS)`。それ以外はそのまま（プレビューの外で押して離した場合）。
  - `wheel` / `touch` / `key`: `holding` ならそのまま。それ以外は `active(max(until, now + INPUT_GRACE_MS))`（`none` は `until` を持たないので `now + INPUT_GRACE_MS`）。
- `receivePreviewScroll`:
  - `holding` → `byUser: true`、そのまま。
  - `active(until)` で `now ≤ until` → `byUser: true`、`active(max(until, now + SCROLL_CONTINUE_MS))`。
  - `active(until)` で `now > until`、または `none` → `byUser: false`、`none`。
- `now` はフックが渡す（`performance.now()`）。純粋関数は時刻を読まない。
- 定数の決め方は research.md の Decision「プレビュー → エディタの同期は、プレビューでのスクロール操作に続くスクロールに限る」。

### フック

#### useScrollSync（use-scroll-sync.ts）

```typescript
export const useScrollSync: (
  codeMirrorKey: GlobalCodeMirrorEditorKey,
  previewRef: RefObject<HTMLDivElement | null>,
) => { scrollEditorHandler: () => void; scrollPreviewHandler: () => void };
```

- 契約は現行と同じ。呼び出し側（`PageEditor`、`PageEditorReadOnly`）は import 元を変えるだけ。
- 状態（それぞれ `useRef`）: ペインごとの `ScrollGuard`、プレビューの `PreviewGesture`、エディタへの書き込みの番号、予約した次のフレームの処理の ID、保険のタイマーの ID。フレームの処理とタイマーは、エディタの状態が今の段階に入ったときに登録した 1 つずつだけを持つ。補正を済ませたかどうかなど、段階を表す情報を `ScrollGuard` の外に持たない。
- 状態の更新は、すべて `stepScrollGuard` / `receivePreviewInput` / `receivePreviewScroll` の結果で行う。エディタの状態を更新して番号か段階が変わったら、予約を取り消し、新しい状態が `settling` ならその段階の予約を登録する（System Flows「段階ごとの予約」）。
- 各ハンドラの手順:
  1. エディタのインスタンスかプレビューの要素が取れなければ終了する（Req 4.5）。
  2. 自分側の状態に `scroll` を送る。effect が `none` なら終了する（Req 4.3）。
  3. プレビューのハンドラだけ: `receivePreviewScroll` で判定し、`byUser` が false なら終了する（Req 4.7）。
  4. `measureSnapshot` → `computeTargetScrollTop` で同期先のスクロール量を求める。`null` なら終了する（Req 3.4）。
  5. 同期先の現在の scrollTop と 1px 以上違うときだけ書き込む（Req 4.4）。プレビューへ書き込んだら、直後に読み直した値で `wrote-preview` を送る。エディタへ書き込んだら、番号を増やして `wrote-editor(番号)` を送る。以降は段階ごとの予約から `due` が来る（Req 2.2, 2.4, 4.3, 4.4, 4.6）。
- `due` に対して effect が `correct` のとき: スナップショットを取り直して再計算し、エディタの現在値と 1px 以上違えば書き込み、`corrected(番号, 書き込んだか, その時点の scrollTop)` を送る。再計算が `null` のときは書き込まなかったものとして送る。補正の中から補正は登録しない（`awaiting-settle` の `due` は `correct` を返さない）。
- 入力のリスナー（System Flows「プレビューでのスクロール操作の検出」）を `useEffect` で登録し、`receivePreviewInput` に渡す。アンマウント時に解除する。
- アンマウント時と、エディタのインスタンスが変わったときに、予約を取り消し、両ペインの状態を `idle`、プレビューの操作を `none` に戻す。CodeMirror に登録した requestMeasure は取り消せないが、実行されても `due` の番号か段階が今の状態と合わないので何もしない。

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

- **scroll-guard**（遷移表の各行を確かめる）:
  - `idle` の `scroll` は `sync`。`expect(v)` で `v` と 1px 未満の差の `scroll` は、何度来ても `none` で `expect(v)` のまま（Req 4.3）。差が 1px 以上なら `sync` で `idle` に戻る（Req 4.4）。
  - `settling` の `scroll` は値にかかわらず `none` で、状態は変わらない（Req 4.3）。
  - `wrote-editor(n)` は、どの状態からでも（古い番号の `settling` からでも）`settling(n, awaiting-correction)` になる。
  - `awaiting-correction` の `due(n, awaiting-correction)` は `correct` を返し、状態を変えない。`corrected(n, wrote: true)` で `awaiting-settle`、`wrote: false` で `expect(s)` になる（Req 2.2, 2.4, 4.3）。
  - `awaiting-settle` の `due(n, awaiting-settle, s)` は `expect(s)` になり、`correct` を返さない（補正は同期 1 回につき 1 回）。`awaiting-settle` に届いた `due(n, awaiting-correction)`（前の段階の予約）は何もしない。
  - 番号か段階の違う `due`、番号の違う `corrected`、`settling` でない状態への `due` / `corrected` は何もしない（Req 4.1）。

- **preview-gesture**:
  - 入力が無い（`none`）ままのスクロールは `byUser: false`（Req 4.7）。
  - `wheel` / `touch` / `key` の後 `INPUT_GRACE_MS` 以内のスクロールは `byUser: true`。期限を過ぎたスクロールは `byUser: false` で `none` に戻る（Req 4.7）。
  - `SCROLL_CONTINUE_MS` より短い間隔でスクロールが続く間は、入力から `INPUT_GRACE_MS` を過ぎても `byUser: true` が続く（慣性スクロール。Req 4.6）。
  - `pointer-down` から `pointer-up` までは、時間がたってもスクロールは `byUser: true`（スクロールバーのドラッグ）。`pointer-up` の後は `INPUT_GRACE_MS` の期限になる。
  - `holding` の間の `wheel` などは `holding` のまま。`holding` でないときの `pointer-up` は状態を変えない。
  - 期限は短くならない（遅い期限があるときの入力・スクロールで、期限が前へ戻らない）。

- **measure**: テスト環境の happy-dom では要素の位置と表示領域の高さがすべて 0 になる（表示領域の高さが 0 なので常に `null` を返す）ため、単体テストの対象にしない。座標の変換（エディタのオフセット、プレビューの末尾の余白の除外）と、表示上の箱を持たない目印の除外は、下の手動スモークで確かめる。

### Integration Tests
ここでの結合テストは、フックと純粋関数を組み合わせて確かめるテストを指す。`scroll-sync/use-scroll-sync.spec.ts` に書き、app-unit プロジェクト（happy-dom を指定）で実行する。MongoDB を使う `*.integ.ts` は作らない。

- **useScrollSync**（`measure` をモックしてスナップショットを与え、ペインの scrollTop を操作する。状態の遷移そのものは scroll-guard / preview-gesture の単体テストで確かめ、ここではフックが遷移の結果どおりに書き込み・予約・取り消しを行うことを確かめる）:
  - プレビューへ書き込んだ値と同じ scrollTop でプレビューのハンドラが呼ばれても、エディタへは書き込まない（Req 4.3）。
  - プレビューへの書き込みで、ブラウザが値を丸めた場合（書き込んだ値と読み直した値が違う場合）でも、その書き込みで起きたプレビューのハンドラ呼び出しを無視する（Req 4.3）。
  - エディタへ書き込んだ後、補正が終わる前に、CodeMirror の調整を模して値の違う scrollTop でエディタのハンドラが呼ばれても、プレビューへは書き込まない（Req 4.3）。
  - 同期先がエディタのとき、補正は requestMeasure の write の中では書き込まず、その次のフレームで 1 回だけ行われる（Req 2.2, 2.4）。`EditorView` は `mock<EditorView>()` で作り、`requestMeasure` と `requestAnimationFrame` を順に実行して確かめる。
  - 補正で書き込んだ場合は requestMeasure を登録し直し、その後のフレームが来るまでは、値の違う scrollTop でエディタのハンドラが呼ばれてもプレビューへ書き込まない。補正で書き込まなかった場合は登録し直さない（Req 4.3）。
  - 補正の後の待ちが終わった後のエディタのハンドラ呼び出しは、その時点の scrollTop と同じなら無視し、違えばプレビューへ同期する（Req 4.3, 4.4）。
  - requestMeasure の処理が実行されないまま 100ms たつと、タイマーの中で補正が 1 回行われる（ずれていればエディタへ書き込み直す）。補正で書き込んだ場合はその段階のタイマーが登録され、それも期限が来ると `expect` に移り、その後のエディタのハンドラ呼び出しで値が違えばプレビューへ同期する（Req 2.2, 2.4, 4.4, 4.6）。フェイクタイマーで確かめる。
  - 段階が進んだとき、エディタへの書き込みが続いたとき、アンマウントしたときに、前に予約した次のフレームの処理とタイマーが取り消される。古い番号の requestMeasure が遅れて実行されても、エディタへ書き込まない（Req 4.1）。
  - 書き込む値が現在値と同じなら書き込まず、続く同期先のハンドラ呼び出しで同期が行われる（Req 4.4）。
  - プレビューで `wheel` を起こした直後に、プレビューへ書き込んだ値と 1px 以上違う scrollTop でプレビューのハンドラが呼ばれたら、エディタへ同期する（Req 1.2, 4.4）。
  - プレビューで入力が無いまま、または入力の期限が切れた後に、値の違う scrollTop でプレビューのハンドラが呼ばれても、エディタへは書き込まない（Req 4.7）。
  - プレビューの要素で `pointerdown` してから `window` で `pointerup` するまでは、時間がたってもプレビューのハンドラ呼び出しでエディタへ同期する（スクロールバーのドラッグ。Req 4.6）。
  - `keydown` の対象がエディタの中の要素のときは、プレビューでの入力として扱わない（Req 4.7）。
  - プレビューで `wheel` を起こした直後でも、エディタのハンドラが呼ばれればプレビューへ同期する（リモートカーソルへの移動を模す。Adjacent expectations）。
  - フックを呼んだ時点でプレビューの要素が無く、後から要素が付いた場合でも、その要素の中で起きた `wheel` を入力として扱う（呼び出し側の描画の打ち切り）。
  - プレビューの要素で `pointerdown` した後、`pointerup` の代わりに `window` の `blur` が来たら、押している状態が終わる（Req 4.7）。
  - アンマウントすると、入力のリスナーが解除される。
  - エディタのインスタンスかプレビューの要素が無いとき、どちらにも書き込まない（Req 4.5）。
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
- 長い文書の末尾に PlantUML の図を置き、図を編集し続けても、エディタのスクロール位置とカーソルが動かないこと（Req 4.7）。PlantUML の GET / POST の両方で、書きかけの記述でエラーの画像・文言に変わる場合を含む。PlantUML サーバーを使えない環境では、末尾に大きな画像や mermaid の図を置いて同じことを確かめる。
- プレビューを、ホイール、スクロールバーのドラッグ、キー操作（プレビューをクリックしてから PageDown など）、プレビュー内の見出しへのリンクのクリック、タッチの慣性スクロール（タブレット）で動かしたとき、エディタが追従し続けること（Req 1.2, 4.6）。
- プレビューを操作してから少しおいて（`settling` が終わった後に）、リモートカーソルへの移動でエディタを動かしても、プレビューが追従すること（Adjacent expectations）。
- 編集画面を開いた直後（描画の設定を読み込む前にフックが動いた場合）や、過去リビジョンの表示を切り替えた後でも、プレビューのスクロールでエディタが追従すること（Req 1.2, 5.1）。
- ブラウザの開発者ツールで CPU を低速にした状態（4〜6 倍程度）で、長い文書でプレビューを末尾まで一気に飛ばしても、エディタが末尾にちょうど止まること（Req 2.2, 2.4。保険のタイマーが先に動く場合の確認）。

### Performance
- プレビューで行番号の目印が付く要素（入れ子を含む。以下「ブロック」）が約 350 個のページで、Chrome の CPU 4 倍低速化の条件のもと、スクロール中の 1 回の同期処理（計測 + 計算 + 書き込み）の時間が中央値 4ms 以内、95 パーセンタイル 10ms 以内であること（Req 4.6）。同期元がエディタの場合とプレビューの場合のそれぞれで、200 回程度スクロールして測る。350 個は、リポジトリで最も長い手書きの文書に相当する規模である。基準の根拠と試作での計測値は research.md の Decision「性能の基準」。

## Performance & Scalability
- スクロールイベントは既存の 25ms 間引きのまま。1 回の同期で、目印の数 N に対して O(N) の DOM 読み取りと O(N log L)（L は文書の行数）の `lineBlockAt` を行う。現行（二分探索で O(log N) 回の読み取り）より読み取りは増えるが、読み取りだけなのでレイアウトは 1 回。
- 目印の位置のキャッシュは入れない（試作で上の基準を満たした。research.md の Decision「性能の基準」）。上の性能確認で基準を超えた場合は、プレビューの目印の位置（スクロール座標で、スクロールしても変わらない）のキャッシュを検討して設計を改訂する。キャッシュには、プレビューの描き直し、図・画像の読み込み、リサイズで作り直す仕組みが要る。
