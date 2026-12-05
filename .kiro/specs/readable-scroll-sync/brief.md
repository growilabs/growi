# Brief: readable-scroll-sync

## Problem
ページエディタで Editor と Preview を左右に並べて編集するとき、スクロール同期は各ペイン表示領域の**上端**を基準に揃えられている。Editor の行の高さと Preview のレンダリング後の要素の高さは異なるため、上端では揃っていても、ユーザーの目が最も向きやすい**画面中央**では左右の対応箇所がずれ、見比べにくい。

## Current State
- スクロール同期は `apps/app/src/client/components/PageEditor/ScrollSyncHelper.tsx` の `useScrollSync` が担う。`PageEditor`（通常編集）と `PageEditorReadOnly`（旧リビジョン閲覧）の 2 箇所から使われ、それぞれ 25ms の throttle を挟んで両ペインの `onScroll` に結線されている。
- 基準位置は **ソース側ペインの上端 + 5px** に固定。その値はモジュールレベルの可変変数 `defaultTop` に毎回書き込まれ、ターゲット側の計算にもそのまま流用されている（左右ペインの上端の y 座標が同じであることに依存）。
- 対応付けは行番号ベース。Editor 側は CodeMirror の `setDataLine` 拡張が可視範囲の `.cm-line` に `data-line` を付け、Preview 側は rehype プラグイン `add-line-number-attribute` が見出し・段落・リスト・表などのブロック要素に `data-line` と `has-data-line` クラスを付ける。基準位置を挟む 2 要素間は高さの比率で補間する。
- 基準位置 → 中央 化を阻む構造上の事実:
  - Editor 列はスクロール領域の下にツールバーを持つため、**Editor のスクロール領域と Preview コンテナは高さが異なる**。中央の y 座標はペインごとに異なる。
  - 末尾側は Editor に `scrollPastEnd()`、Preview に `paddingBottom: calc(previewHeight - 2em)` があり、末尾要素を画面中央まで送れる余白は両側にある。先頭側にはそのような余白がない。
- 書体: Editor 本文はフォントファミリーのみ CSS 変数 `--grw-codemirror-editor-content-font-family` で指定され、フォントサイズは継承（16px 相当）、行の高さは CodeMirror 既定の 1.4。Preview（`.wiki`）は 16px・行の高さ 1.5（Bootstrap 既定）・段落マージン 15px。
- Editor 本文スタイル（`CodeMirrorEditor.module.scss`）は**コメントエディタ等とも共有**されている。
- スクロール同期のユニットテストは存在しない。

## Desired Outcome
- Editor / Preview どちらをスクロールしても、**各ペインの表示領域の中央**にある内容同士が揃う。
- 文書の先頭・末尾付近でも破綻せず、片側が先頭（末尾）を表示しているときはもう片側も先頭（末尾）を表示する。
- Editor の 1 行あたりの高さ（必要ならフォントサイズ）が Preview の本文に近づき、中央以外の位置でも左右のズレが小さくなる。
- 通常編集・旧リビジョン閲覧のどちらでも同じ挙動になる。

## Approach
1. 同期計算を「ペインごとのアンカー（基準 y 座標）を引数に取る純粋関数」に作り替え、モジュールレベルの可変状態をなくす。アンカーは Editor / Preview で個別に求める。
2. アンカーは各ペイン表示領域の中央を基本とし、先頭付近では上端寄りから中央へ連続的に移動させる（先頭揃えと中央揃えの間で表示が跳ねないようにする）。末尾は既存の past-end 余白で中央まで送れることを確認する。
3. Editor 本文のフォントサイズ・行の高さを CSS 変数で外出しし、**ページエディタのスコープでのみ** Preview 本文に寄せた値を与える（コメントエディタ等には影響させない）。

## Scope
- **In**:
  - スクロール同期の基準位置を各ペイン中央にする（Editor → Preview、Preview → Editor の両方向）
  - 先頭・末尾付近の同期挙動
  - ページエディタ（通常編集・旧リビジョン閲覧）の Editor 本文のフォントサイズ・行の高さの調整
  - 同期計算のユニットテスト新設
- **Out**:
  - 同期の ON/OFF やアンカー位置のユーザー設定化
  - Preview 側の書体・余白の変更
  - 行番号付与の粒度変更（`li` など現在 `data-line` を持たない要素への付与）
  - コメントエディタ・差分エディタ・インラインコメント入力の書体変更
  - URL ハッシュによるスクロール（`auto-scroll`）、リモートカーソルへのスクロール

## Boundary Candidates
- **同期計算（純粋関数）**: アンカー位置・要素の矩形・現在の scrollTop から新しい scrollTop を求める。DOM を書き換えない。
- **アンカー決定**: ペインの矩形と scrollTop から基準 y 座標を求める（先頭付近の補間を含む）。
- **フック（薄いアダプタ）**: DOM から要素を集めて同期計算を呼び、scrollTop を反映し、往復ループを抑止する。
- **Editor 本文書体**: CSS 変数の定義（apps/app 側）と適用（packages/editor 側）。

## Out of Boundary
- rehype の `add-line-number-attribute`（Preview の `data-line` 付与）の仕様変更。
  - 一方 Editor 側の位置は CodeMirror の高さマップから直接求めるため、スクロール同期だけが使っていた `setDataLine` 拡張は不要になり、本 spec で削除する（詳細は design.md）。
- `PageEditor` / `PageEditorReadOnly` のレイアウト構造、throttle 間隔。
- エディタテーマ（`editor-theme/*`）の色定義。

## Upstream / Downstream
- **Upstream**: `add-line-number-attribute`（Preview の `data-line`）、`useCodeMirrorEditorIsolated`（EditorView の取得）と CodeMirror の行位置 API、CodeMirror `scrollPastEnd()`、`PageEditor` の past-end padding。
- **Downstream**: なし（UI 挙動の変更のみ。公開 API・データの変更はない）。

## Existing Spec Touchpoints
- **Extends/Depends**: なし（既存のスクロール同期を扱う spec はない。新規 spec であり amend spec ではない）。
- **Adjacent**:
  - `auto-scroll`（URL ハッシュへのスクロール。別系統で変更しない）
  - `collaborative-editor-awareness`（リモートカーソル表示 `y-rich-cursors` は px 固定のサイズを持つため、行の高さ変更時に表示崩れがないか確認する）
  - リモートカーソルへのスクロール（`scroll-to-remote-cursor`。Editor 側のスクロールで同期が走るが挙動は変えない）

## Constraints
- TypeScript strict、Biome、Vitest（co-located `*.spec.ts`）。
- 同期は 1 スクロールイベントあたりの処理を現状と同等の軽さに保つ（throttle 25ms 下で体感の遅延を増やさない）。
- 書体変更は apps/app で CSS 変数を定義し packages/editor で参照する既存パターン（`--grw-codemirror-editor-content-font-family`）に倣い、ページエディタ外へ波及させない。
- 往復ループ抑止（片側の同期スクロールが逆方向の同期を誘発しない）を維持する。
