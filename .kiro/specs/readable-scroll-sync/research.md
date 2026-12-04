# Research & Design Decisions: readable-scroll-sync

## Summary
- **Feature**: `readable-scroll-sync`
- **Discovery Scope**: Extension（既存のスクロール同期 `useScrollSync` とエディタ本文スタイルの改修。light discovery）
- **Key Findings**:
  - 現行の同期は「ソース側ペイン上端 + 5px」を唯一の基準 y 座標とし、モジュールレベルの可変変数 `defaultTop` に書き込んでターゲット側でも流用している。**左右ペインの上端の y 座標が一致すること**に暗黙に依存しており、中央基準にするとこの前提が崩れる（Editor 列はスクロール領域の下にツールバーを持つため、Editor のスクロール領域は Preview コンテナより低い）。
  - Editor 側の位置は DOM の `.cm-line[data-line]` から読んでいるが、`setDataLine` は `view.visibleRanges` にしか属性を付けない。CodeMirror の高さマップ（`EditorView.lineBlockAt` / `documentTop`）を使えば、描画範囲外の行も含めて任意の行の位置を DOM なしで求められる。`setDataLine` を読むのはスクロール同期だけなので、置き換えれば拡張ごと不要になる。
  - Editor 本文の書体は font-family のみ CSS 変数（`--grw-codemirror-editor-content-font-family`、apps/app 定義・packages/editor 参照）で、font-size は継承（16px）、line-height は CodeMirror base theme の `.cm-scroller { lineHeight: 1.4 }`。Preview `.wiki` は `font-size: 16px`、line-height は Bootstrap 既定 `$line-height-base`（1.5）を継承、段落 `margin: 15px 0`。
  - `CodeMirrorEditor.module.scss` はページエディタ・読み取り専用エディタ・コメントエディタ（インラインコメント入力を含む）で共有されている。本文スタイルを無条件に変えると Req 3.4 に反する。

## 検証済みの事実（コードベース実機確認）
- **同期フック**: `apps/app/src/client/components/PageEditor/ScrollSyncHelper.tsx` の `useScrollSync(codeMirrorKey, previewRef)`。呼び出し元は `PageEditor.tsx`（`GlobalCodeMirrorEditorKey.MAIN`）と `PageEditorReadOnly.tsx`（`READONLY`）。いずれも `throttle(25, handler)` で両ペインの `onScroll` に結線。ユニットテストなし。
- **往復ループ抑止**: `isOriginOfScrollSyncEditor` / `isOriginOfScrollSyncPreview` の 2 つの ref フラグ。同期で scrollTop を書いたペインから届く次の scroll イベントを 1 回だけ捨てる。scrollTop が変化しない書き込みでは scroll イベントが発火しないため、フラグが立ったまま残り、次のユーザー操作を 1 回飲み込む可能性がある（既存の潜在バグ）。
- **Preview の対応要素**: rehype `add-line-number-attribute` が `h1-6, p, img, pre, blockquote, hr, ol, ul, table` に `data-line`（Markdown の開始行, 1 始まり）と `has-data-line` クラスを付与。`li` は対象外なので、長いリストは 1 ブロック扱いで粗くしか対応しない。`footnote-label` に到達すると `EXIT` で以降の付与を打ち切る。
- **末尾の余白**: 通常編集では Editor に `scrollPastEnd()`、Preview に `paddingBottom: calc(previewHeight - 2em)`。読み取り専用編集ではどちらも**ない**。
- **ペイン構造**: `CodeMirrorEditor` は `flex-expand-vert` の中に（dropzone > エディタ本体）+ `Toolbar` を縦に並べる。読み取り専用・ツールバー非表示時は高さが揃うが、通常編集では揃わない。
- **CodeMirror API**（`@codemirror/view@6.43.15`）: `lineBlockAt(pos): BlockInfo`（`top`/`bottom` は文書上端基準）、`lineBlockAtHeight(h)`、`documentTop`（文書上端のスクリーン y 座標。padding を含まない）、`documentPadding`、`state.doc.line(n)`。
- **Preview は Editor より遅れる**: Preview の markdown は `debounce(100, throttle(150))` で更新されるため、編集直後は Preview の `data-line` が Editor の総行数を超えることがある。

## Requirement-to-Asset Map

| Req | 必要な要素 | 既存資産 | ギャップ |
|-----|-----------|----------|----------|
| 1.1, 1.2 | 中央基準の双方向同期 | `useScrollSync` | **Missing**: アンカー位置の計算。**Constraint**: ペインごとに別のアンカー |
| 1.3 | 2 要素間の比率補間 | `calcScorllElementByRatio`（方向ごとに非対称な実装） | 方向に依存しない補間に統一 |
| 1.4 | 高さの異なるペイン | なし（共通 `defaultTop`） | **Missing**: ソース・ターゲットのアンカーを別々に渡す |
| 2.1, 2.2 | 先頭・末尾での一致 | なし（先頭要素より上は 0 を返す） | **Missing**: 文書の始点・終点を同期点として扱う |
| 2.3, 2.4 | 先頭付近のアンカー移動・連続性 | なし | **Missing**: アンカー関数と、その逆関数によるターゲット scrollTop の算出 |
| 3.1, 3.2 | 本文の行の高さ・文字サイズ | font-family 用の CSS 変数パターン | **Missing**: font-size / line-height の CSS 変数 |
| 3.3 | 見出しの強調維持 | `.cm-header-N { font-size: N em }` | なし（em 指定なので本文サイズに追従） |
| 3.4 | 他エディタへ波及させない | 共有 SCSS | **Constraint**: 値はページエディタのコンテナ内だけで定義する |
| 4.1 | 2 つの呼び出し元 | `PageEditor` / `PageEditorReadOnly` | なし（フック共有） |
| 4.2 | 往復ループ抑止 | ref フラグ | **Constraint**: 維持し、scrollTop が変化しない場合はフラグを立てない |
| 4.3 | Preview 非表示時 | `d-none d-lg-flex` | **Missing**: 高さ 0 のペインでは何もしない |
| 4.4 | 応答性 | throttle 25ms・二分探索 | **Constraint**: 1 イベントあたりのレイアウト読み取りを O(log n) に保つ |
| 4.5 | リモートカーソル | `y-rich-cursors`（px 固定サイズ） | **Unknown**: 行の高さ変更後の見た目は実機確認が必要 |

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations |
|--------|-------------|-----------|---------------------|
| A. 現行コードに中央オフセットを足す | `getDefaultTop()` を中央に変えるだけ | 差分最小 | ペイン高さの差（1.4）を扱えない。可変なモジュール状態が残る。先頭付近で破綻（2.1） |
| B. 純粋な計算コア + 薄いフック（採用） | 「同期点列」と「アンカー」から目標 scrollTop を返す純粋関数。DOM と CodeMirror への読み取りはアダプタに分離 | 方向に依存しない 1 本の計算になる。ユニットテスト可能。可変状態なし | 既存ファイルの書き換え量は A より多い |
| C. scrollTop の比率同期 | 全体の scrollTop / scrollHeight の比率を揃える | 実装が簡単 | 内容単位で揃わず、本 spec の目的（中央の対応箇所を揃える）を満たさない |

## Design Decisions

### Decision: 同期は方向に依存しない 1 つの補間関数に統一する（Generalization）
- **Context**: 現行の `scrollEditor` / `scrollPreview` は同じ問題（基準位置にある内容をもう一方の基準位置へ写す）を、非対称な 2 つの手順で解いている。
- **Selected Approach**: Preview のブロック（`has-data-line`）を**同期点**とし、各同期点について Editor 側と Preview 側の「コンテンツ座標」（スクロール領域上端からの距離）を求める。文書の始点 `(0, 0)` と終点（Editor は最終行の下端、Preview は past-end padding を除いた描画内容の下端）を両端の同期点として加える。Preview の終点を最後の `has-data-line` 要素の下端にしないのは、`footnote-label` 以降の脚注には `data-line` が付かず、Editor の脚注定義行と Preview の脚注欄が対応しなくなるため。ソース側アンカーのコンテンツ座標を含む区間を二分探索で見つけ、区間内の比率でターゲット側座標を補間する。方向は「どちらの座標列をソースとして読むか」の違いだけになる。
- **Rationale**: 2.1・2.2（両端の同期点）と 1.3（比率補間）が同じ仕組みで満たせる。
- **Trade-offs**: Preview の同期点が粗い箇所（長いリスト・大きな表）では区間内の線形補間になる。これは現行と同じ精度。

### Decision: Editor 側の位置は CodeMirror の高さマップから求め、`setDataLine` を削除する（Build vs Adopt / Simplification）
- **Context**: DOM の `.cm-line[data-line]` は描画中の範囲にしかない。Preview → Editor 方向で大きく移動すると、目標行が描画範囲外になり、最寄りの描画済み行に丸められる。
- **Alternatives Considered**:
  1. DOM の `data-line` を継続利用する。変更は少ないが、仮想化による丸めが残る。
  2. `EditorView.lineBlockAt(doc.line(n).from)` で行の位置を得る。描画範囲外の行も推定高さで扱え、DOM の走査も不要になる。
- **Selected Approach**: 2。Editor のコンテンツ座標は `block.top + (view.documentTop - scrollDOMRect.top + scrollDOM.scrollTop)`、つまり文書上端からの距離に、スクロール領域内での文書の開始位置（上 padding 分）を足した値とする。
- **Consequence**: スクロール同期以外に `setDataLine` を読む箇所はない（`grep` で確認済み）。`CodeMirrorEditorMain` / `CodeMirrorEditorReadOnly` から外し、ファイルごと削除する。
- **Follow-up**: Preview の `data-line` が Editor の総行数を超える場合（Preview の更新遅延）は、`doc.lines` に丸める。

### Decision: アンカーは「先頭付近で上端から中央へ移動する」関数とし、ターゲット側は逆関数で解く
- **Context**: 中央固定にすると、ソースが scrollTop 0 のとき中央には表示領域の高さの半分ほど下の内容があり、ターゲット側が先頭を表示しない（2.1 違反）。
- **Alternatives Considered**:
  1. 中央固定 + scrollTop 0 のときだけ強制的に先頭揃え。先頭を外れた瞬間に表示が跳ね、2.4 に違反する。
  2. アンカー位置 `offset(s) = min(s, H/2)`（s: scrollTop, H: 表示領域の高さ）。scrollTop 0 で上端、H/2 以上で中央。連続かつ単調。
- **Selected Approach**: 2。ターゲット側では「`s + offset(s) = 目標座標 Y`」を s について解く。`Y ≤ H` なら `s = Y / 2`、そうでなければ `s = Y − H/2`。`Y = H` の境界で両式は `H/2` で一致するので連続。結果を `[0, scrollHeight − H]` に丸める。
- **Rationale**: 2.1（Y=0 → s=0）、2.3（アンカーの連続移動）、2.4（合成関数が単調で連続）を同時に満たす。
- **Trade-offs**: 表示領域の高さの半分までスクロールする間は中央基準ではない。要件 2.3 で明示済み。

### Decision: 末尾は既存の余白と丸めに任せ、読み取り専用モードに余白を追加しない
- **Context**: 読み取り専用モードには `scrollPastEnd` も Preview の past-end padding もない。
- **Selected Approach**: 最終行より下の区間は傾き 1 で外挿し、ターゲットの scrollTop を最大値に丸める。これにより、ソースが最下部に達すればターゲットも最下部（文書末尾が見える状態）になり、2.2 を満たす。通常編集モードでは両側に余白があるため、最終行を中央まで送った状態でも左右が一致する。
- **Rationale**: 読み取り専用のレイアウト変更は本 spec の目的に不要（Simplification）。

### Decision: 書体は CSS 変数で外出しし、値はページエディタのコンテナ内でだけ定義する
- **Context**: 3.1・3.2（Preview に揃える）と 3.4（他エディタへの非波及）を両立する必要がある。
- **Selected Approach**: packages/editor の `.cm-scroller` に `font-size: var(--grw-codemirror-editor-content-font-size, 1em)` と `line-height: var(--grw-codemirror-editor-content-line-height, 1.4)` を指定する（未定義時は現状と同じ値）。apps/app の `_editor.scss` で `.page-editor-editor-container` に値を与える: font-size `16px`（`.wiki` と同値）、line-height `bs.$line-height-base`（Preview と同じトークン）。
- **Rationale**: line-height は CodeMirror base theme と同じ `.cm-scroller` に置けば、ガター等とも揃う。モジュールのセレクタ（3 クラス）が base theme（2 クラス）より優先される。見出しは `em` 指定なので本文サイズに追従し、3.3 を満たす。
- **Trade-offs**: `.wiki` の `16px` は SCSS 変数化されていないため、Editor 側の値と二重管理になる。`_editor.scss` 側に参照元をコメントで記す。`.wiki` を変数化する案は Preview 側の変更になるため対象外とした。
- **Follow-up**: 実装時にブラウザの computed style で Preview 段落の line-height が 24px（16 × 1.5）であることを確認する。異なる場合は変数の値をそれに合わせる。あわせて変更前の Editor `.cm-line` の computed font-size も確認する。現状すでに 16px（body から継承）なら、文字サイズの変数は値を明示するだけで見た目は変わらず、実質的な書体の変更は行の高さ 1.4 → 1.5 だけになる。

### Decision: 往復ループ抑止は維持し、scrollTop が変わらない書き込みではフラグを立てない
- **Context**: ブラウザは値が変わらない scrollTop 代入では scroll イベントを発火しない。その場合フラグが残り、次のユーザー操作による同期を 1 回飲み込む。
- **Selected Approach**: 新しい scrollTop と現在値の差が 1px 未満なら代入もフラグ設定もしない。
- **Rationale**: 4.2 を壊さず、既存の潜在バグも解消する。最小の変更で済む。

## Risks & Mitigations
- **非表示要素の同期点**: `display: none` の要素（折りたたまれた `<details>` の中など）は矩形の top が 0 になり、Preview 側の座標列の単調性が崩れる。→ 二分探索は単調性を前提とするため、区間の長さが 0 以下の場合は区間の始点を返す（跳ねずに留まる）。根本対応（同期点の除外）は本 spec の対象外。
- **行の高さ変更とリモートカーソル**: `y-rich-cursors` はアバター・名前ラベルが px 固定。→ 実機のスモーク確認をタスクに含める（4.5）。
- **大きな文書での性能**: 二分探索の各ステップで Preview 要素の `getBoundingClientRect()` を 1 回読む（O(log n)）。Editor 側は高さマップの参照のみで DOM レイアウトを発生させない。throttle 25ms は維持する。
- **Preview の更新遅延**: 行番号を `doc.lines` に丸め、範囲外参照を防ぐ。

## References
- CodeMirror 6 `EditorView.lineBlockAt` / `documentTop` / `scrollPastEnd` — `@codemirror/view` の型定義（`node_modules/@codemirror/view/dist/index.d.ts`）
- 既存パターン: `--grw-codemirror-editor-content-font-family`（`apps/app/src/styles/_editor.scss` で定義、`packages/editor/.../CodeMirrorEditor.module.scss` で参照）
