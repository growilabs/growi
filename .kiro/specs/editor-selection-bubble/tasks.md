# Implementation Plan

> **依存**: 本スペックは基盤 `editor-slash-command` に依存しない（独立実装可）。基底ユーティリティ `toggleMarkdownSymbol`・CodeMirror `showTooltip`・既存 `toolbar.*` i18n キーとツールバーのアイコンを再利用し、見た目は閲覧ページの「Comment」バブルと core-styles の mixin で共有する（design.md 参照）。新規の実行時依存ライブラリなし（テスト用に `@testing-library/react` を devDependencies に宣言するのみ）。
>
> **登録先**: 全エディタ共通の既定拡張には入れない。メインのエディタには常に、コメント入力欄のラッパーには新しい prop が有効なときだけ登録し、その prop を渡すのはページ下部のコメント入力欄だけとする（design.md「Boundary Commitments」）。

- [x] 1. 基盤: 共有スタイルとテスト環境の準備

- [x] 1.1 選択バブルの共通配色を core-styles に切り出し、「Comment」バブルを参照側へ移す
  - core-styles と apps/app の 2 パッケージにまたがる明示的な統合タスクとする
  - 「Comment」バブルのボタン配色上書き（背景・文字・枠線・ホバー・押下の 9 宣言）を core-styles の共有 mixin として新設する
  - 閲覧ページの「Comment」バブルのスタイルを同 mixin の参照に置き換え、全テーマで必ず出力される変数だけを使う理由のコメントは mixin 側へ移す
  - 観測: 置き換え前後で「Comment」バブル用にコンパイルされる 9 宣言が同一であることを確認でき、`turbo run lint --filter @growi/core-styles` と `turbo run lint --filter @growi/app` が通る
  - _Requirements: 3.1, 3.2, 3.3, 7.5_
  - _Boundary: selection-bubble mixin, SelectionActionButton.module.scss_

- [x] 1.2 (P) エディタパッケージに React コンポーネントテストの依存を宣言する
  - エディタパッケージの devDependencies に `@testing-library/react` を追加し、ルートから lockfile を更新する（他の pnpm コマンドと並行して install しない）
  - 観測: エディタパッケージの依存として `@testing-library/react` が宣言され lockfile が更新されている。確認のための一時的なテストファイルは残さない（実際の利用は 3.3・3.5 のテストで確かめる）
  - _Requirements: 1.1_
  - _Boundary: packages/editor package.json_

- [x] 2. コア: 操作データ・配置計算・バブル DOM・表示状態

- [x] 2.1 (P) バブルメニューの操作集合をデータ宣言する
  - 太字・斜体・取り消し線・インラインコードを、この表示順で、ツールバーと同じアイコン名・同じ `toolbar.*` 操作名キー・書式記号（取り消し線はショートカットと同じ `~~`）とともに宣言する
  - 観測: 4 操作が表示順どおりに並び、各々のアイコン名・操作名キー・書式記号がツールバー/ショートカットと一致することを単体テストで確認できる
  - _Requirements: 1.3, 3.4, 4.1, 4.2_
  - _Boundary: selection-bubble-operations_

- [x] 2.2 (P) 中央寄せの基準矩形を算出する純粋関数を実装する
  - カーソル位置の座標矩形とバブル幅から、バブルの水平中心がカーソル位置の水平中心に一致するよう左へずらした基準矩形を返す（上下座標は変えず、幅 0 でも有効な矩形を返す）
  - 観測: 任意の座標と幅について中心が一致し上下座標が保たれること、幅 0 の場合の結果を単体テストで確認できる
  - _Requirements: 2.1_
  - _Boundary: selection-bubble-anchor_

- [x] 2.3 (P) バブル用スタイルモジュールを作成する
  - 「Comment」バブルと同じ外形・影のボタングループと、各ボタンへの共有配色 mixin の適用を定義する
  - CodeMirror tooltip 既定の枠線・背景・余白を打ち消す
  - このスタイルモジュールとそのクラスはバブル DOM（2.4）だけが参照し、ファクトリ（3.1）はスタイルに関与しない
  - 観測: エディタパッケージのビルドで、core-styles の mixin を含むスタイルモジュールが解決・コンパイルされる
  - _Requirements: 3.1, 3.2, 3.3_
  - _Boundary: selection-bubble-dom（スタイル）_
  - _Depends: 1.1_

- [x] 2.4 バブル DOM を構築し書式トグルに結線する
  - 引数で受け取った操作集合の各操作を、小サイズボタン + ツールバーと同じアイコン（「Comment」バブルと同じアイコンサイズ）で表示順に並べ、ルートに 2.3 のスタイルクラスを付ける
  - 各ボタンのツールチップと読み上げ名に、表示言語で解決した操作名を設定する
  - ルートで押下（mousedown）の既定動作を抑止し、押下でエディタのフォーカスと選択を失わないようにする
  - クリックで既存の書式トグル関数を呼び、選択範囲を書式記号で囲む/外す（適用後の選択とフォーカスは既存関数に委ねる）
  - 観測: 単体テストで、4 ボタンが表示順・ツールチップ・読み上げ名を持ち、クリックで `**…**` 等に囲まれて変更後全体が選択され、囲まれた選択での再クリックで解除され、1 回の undo で元に戻り、mousedown の既定動作が抑止されることを確認できる
  - _Requirements: 1.3, 3.1, 3.4, 4.1, 4.2, 4.3, 4.5, 4.6, 6.1, 6.2_
  - _Boundary: selection-bubble-dom_
  - _Depends: 2.1, 2.3_

- [x] 2.5 選択・dismiss・フォーカスから表示状態を決める StateField を実装する
  - 「読み取り専用でない かつ 非空選択 かつ 未 dismiss かつ フォーカスあり」のときだけ tooltip を供給し、それ以外は非表示にする。フォーカスの初期値は「なし」とする
  - Escape 用の dismiss 効果とフォーカス変化の効果を定義する（発行はファクトリ 3.1 が担う）。dismiss の解除は選択を指定したトランザクションでだけ行い、選択を指定しないトランザクション（他ユーザーの編集）では解除しない
  - tooltip の DOM は引数で受け取った生成関数で作り（DOM ビルダーを直接参照しない）、tooltip の生成関数は field ごとに 1 回だけ作って表示中は同じ関数を使い回す
  - tooltip はカーソル側の端（選択の head）を基準に上側優先で表示し、選択範囲との間隔を「Comment」バブルと同じ 8px とする。基準座標はその時点の選択の向きから求め（前方向選択は末尾側・後方向選択は先頭側の文字の座標）、中央寄せの純粋関数で算出する。座標が得られないときは表示しない
  - 観測: 単体テストで、非空選択+フォーカスありで表示・空選択で非表示、初期状態（フォーカスなし）で非表示、読み取り専用で非表示、前方向/後方向選択で基準位置が末尾/先頭、間隔 8px、dismiss 後に非表示となり選択を指定したトランザクションで再表示・本文変更だけのトランザクションでは非表示のまま、表示中の本文変更だけのトランザクションで tooltip の生成関数が同一、フォーカス喪失で非表示・回復で再表示されることを確認できる
  - _Requirements: 1.1, 1.2, 1.4, 2.1, 2.2, 2.3, 2.6, 4.4, 5.1, 5.3, 5.4, 7.4_
  - 2.2 の純粋関数を使うため 2.2 と並行にはしない（2.3・2.4 とは独立）
  - _Boundary: selection-bubble-tooltip_
  - _Depends: 2.2_

- [x] 3. 統合: 拡張の合成とエディタへの登録

- [x] 3.1 バブルメニュー拡張のファクトリを実装する
  - 表示状態を CodeMirror の tooltip 機構へ供給し、上下反転・左右のはみ出し回避・スクロール追従は CodeMirror 標準の挙動に任せる
  - バブル DOM の生成関数（翻訳関数と操作集合を束縛したもの）を表示状態へ渡す
  - Escape を通常優先度で登録し、バブル表示中のみ dismiss して消費し（選択は維持）、非表示時は既存のエディタ挙動へ通過させる。Escape 以外のキーは追加しない
  - 表示状態のフォーカスを、フォーカス変化の通知に頼らず実際のフォーカスへ合わせ続ける。登録時・エディタの更新のたび・focus/blur のたびに実際のフォーカスと比べ、異なれば更新処理の外（マイクロタスク）で、その時点の値を読み直してまだ異なるときだけ反映する（その前に破棄されていたら何もしない）
  - モジュールの公開面（barrel）はファクトリのみとし、services-internal の barrel から公開する
  - 観測: 実 EditorView の統合テストで、表示中の Escape で閉じて選択が残ること、非表示中の Escape で既存の選択解除が動くこと、フォーカス喪失で閉じること、ボタンで書式を適用した後もバブルが表示され続けること、Ctrl+B 等の既存キーバインドの結果が変わらないこと、フォーカス済みのエディタに後から登録しても非空選択でバブルが出ること、フォーカスを戻した直後に dispatch が続いても非空選択でバブルが出ること、フォーカスを外した直後に dispatch が続いても表示中のバブルが閉じることを確認できる
  - _Requirements: 1.1, 2.4, 2.5, 2.7, 4.4, 5.2, 5.4, 7.2, 7.3_
  - _Boundary: selection-bubble（factory）_
  - _Depends: 2.4, 2.5_

- [x] 3.2 既存機能との共存を統合テストで確認する
  - 絵文字・スラッシュの補完と同時に登録しても、補完の表示とバブルの表示が互いを妨げないことを確かめる
  - 他ユーザーの編集を「本文の変更だけで選択を指定しないトランザクション」で再現し、表示中はバブルの DOM 要素が同一のまま、Escape で閉じた後は再表示されないことを確かめる
  - vim キーマップを高優先度で読み込んだ EditorView で、visual モードで範囲を選んでバブルが出た状態から Escape を押すと、visual モードを抜けて選択が空になりバブルも閉じることを確かめる
  - 観測: 上記の統合テストがすべて通る（vim の Escape で不整合があれば 3.1 の Escape の優先度を見直して再確認する）
  - _Requirements: 5.3, 5.5, 7.1, 7.4_
  - _Boundary: selection-bubble（factory）の統合テスト_
  - _Depends: 3.1_

- [x] 3.3 バブルメニューを登録するフックを実装する
  - 表示言語の翻訳関数を注入してバブルメニュー拡張を生成し、有効なときだけエディタへ追加登録し、無効化・言語切替・アンマウント時は前の登録を外す
  - 全エディタ共通の既定拡張は変更しない
  - 観測: フックのテスト（実 EditorView）で、無効では非空選択でもバブルが出ず、有効では出ること、無効へ切り替えると消えることを確認できる
  - _Requirements: 6.1, 6.3_
  - _Boundary: use-selection-bubble_
  - _Depends: 1.2, 3.1_

- [x] 3.4 (P) メインのエディタにバブルを常に登録する
  - メインのエディタのラッパーから、バブルを有効にした状態でフックを呼ぶ
  - 観測: エディタパッケージの型チェックとビルドが通り、開発サーバーのメインのエディタで非空選択するとバブルが出る（4.2 のスモークでも再確認する）
  - _Requirements: 1.1_
  - _Boundary: CodeMirrorEditorMain_
  - _Depends: 3.3_

- [x] 3.5 (P) コメント入力欄のラッパーに、バブルを出すかを決める prop を追加する
  - バブルを出すかを決める prop（既定は出さない）を追加し、その値でフックを呼ぶ。この prop は内側のエディタへは渡さない
  - インラインコメントの入力欄・差分画面・読み取り専用エディタ側のコードは変更しない
  - コンポーネントテストで、prop なしでは非空選択でもバブルが出ず、prop ありでは出ることを確かめる（エディタはテストごとに別のキーで取得する）
  - happy-dom で描画できない場合は、3.3 のフックのテストと 3.6 の props 検証の 2 段で代替し、採った方法をこのタスクの詳細に追記する
  - 採った方法: 代替ではなく本来の方法（実コンポーネントを `@testing-library/react` で描画）。環境は happy-dom ではなく jsdom で、jsdom に無い `Range.prototype.getClientRects` と `CSS.escape`（ツールバーの reactstrap `UncontrolledTooltip` が使用）だけを差し替え、GROWI のコンポーネントはモックしていない
  - 観測: 上記のテスト（または代替）が通り、`turbo run test --filter @growi/editor` が通る
  - _Requirements: 1.1, 1.4_
  - _Boundary: CodeMirrorEditorComment_
  - _Depends: 1.2, 3.3_

- [x] 3.6 ページ下部のコメント入力欄でバブルを有効にする
  - apps/app 側からエディタパッケージの新しい prop を使う、パッケージをまたぐ統合タスクとする
  - ページ下部のコメント入力欄だけが、コメント入力欄のラッパーへバブルを出す prop を渡す
  - 観測: ページ下部のコメント入力欄の既存テスト（ラッパーをモックして受け取った props を記録しているもの）に、その prop が渡されることの検証が追加されて通る
  - _Requirements: 1.1_
  - _Boundary: CommentEditor（apps/app）_
  - _Depends: 3.5_

- [x] 4. 検証

- [x] 4.1 自動チェックを通す
  - `turbo run lint`・`test`・`build` を `@growi/core-styles`（lint）・`@growi/editor`・`@growi/app` に対して実行する
  - 観測: すべて green
  - _Requirements: 7.1, 7.2, 7.5_
  - _Depends: 1.1, 3.2, 3.4, 3.6_

- [x] 4.2 実アプリでのスモーク
  - 前方向/後方向選択時にバブルがカーソル側の端の上・中央に出ること、エディタ上端付近の行で下側に出ること、左右端付近ではみ出さないこと、スクロールで追従することを確認する
  - 閲覧ページの「Comment」バブルと並べ、ライト/ダークと複数テーマで配色・枠・影・ホバー/押下が一致し、「Comment」バブル自体とツールバーの見た目が変わっていないことを確認する
  - 太字を適用→解除→undo、vim キーマップの visual モードでの Escape、協調編集中の適用が他ユーザーに同期されることを確認する
  - メインのエディタとページ下部のコメント入力欄ではバブルが出て、インラインコメントの入力欄・競合解消の差分画面・過去リビジョンの表示では出ないことを確認する
  - 観測: 上記シナリオがすべて再現する
  - _Depends: 4.1_
  - _Requirements: 1.1, 1.4, 2.1, 2.2, 2.3, 2.4, 2.5, 2.7, 3.1, 3.2, 3.3, 4.1, 4.2, 4.5, 5.5, 7.4, 7.5_

## Implementation Notes

- 2.2: CodeMirror の tooltip は `getCoords` の `left` だけで水平位置を決め、`right` は「表示範囲外なら隠す」判定に使う。基準矩形の `right` は head の右端のまま残す（ずらすと行頭付近でバブルが誤って隠れる）。
- 2.3: スタイルモジュールのクラスは `styles['selection-bubble']`（ルート = CM が `cm-tooltip` を付ける要素、Bootstrap `btn-group shadow-sm` と併用）と `styles['selection-bubble-button']`（各ボタン、`btn btn-sm` と併用）。CM は tooltip の `position` をインラインスタイルで設定するため、`btn-group` の `position: relative` とは衝突しない。
- 3.1: happy-dom 15.7.4 では、フォーカスのある EditorView に選択を dispatch すると `selectionchange` が同期的に発火し「Calls to EditorView.update are not allowed while an update is in progress」で落ちる。選択を伴う EditorView のテストは `// @vitest-environment jsdom` を使い、jsdom に無い `Range.prototype.getClientRects` は `beforeAll`/`afterAll` で差し替え、EditorView は `afterEach` で破棄する（未破棄だと測定フレームが後から走り、スイート全体で不定期にエラーになる）。
- 3.1: `selectionBubble(t)` は配列を返す。`appendExtensions` は配列の各要素を同じ Compartment で包むため、そのまま渡すと「Duplicate use of compartment」になる。フックからは `appendExtensions([extension])` のように 1 要素で渡す。
- 3.5: エディタのコンポーネントテストを jsdom で描画するときは、`CSS.escape` を `vi.stubGlobal` で補い `afterAll` で `vi.unstubAllGlobals()` する。simplebar-react の `getComputedStyle` 未実装ログと act() 警告は stderr に出るが失敗ではない。
- 4.1: 7 項目を通しで実行すると、apps/app の lint の `tsgo --noEmit` がシグナルで落ち（status null、並列実行によるメモリ不足とみられる）、apps/app のテストは負荷で 3 件がタイムアウトした（contribution-service / i18n-sync no-runtime-dependency / bulk-export-markdown-renderer。本機能とは無関係）。`pnpm run lint:typecheck` の単独実行と、該当 3 ファイルの単独再実行はいずれも成功。他の 5 項目は通しの実行で成功。
- 4.2: 実アプリのスモークは Playwright（Chromium headless shell、必要なライブラリとフォントは .deb から展開）で実施。位置合わせ（間隔 8px・中央寄せ・左右の clamp・スクロール追従）、「Comment」バブルとの見た目（default / hufflepuff × ライト / ダークで 104 項目すべて一致）、書式の適用・解除・undo、vim の visual モードでの Escape、協調編集、バブルを出す / 出さないエディタの区別はすべて再現した。
- 4.2: 上下の反転は CodeMirror 標準のとおりウィンドウ基準で、メインのエディタは画面上端から離れているため、エディタ上端付近の行でも上側に出る（ウィンドウ上端付近では下側に出る。「Comment」バブルと同じ）。design.md の E2E/UI Tests 1「エディタ上端付近の行では下側に出る」とはこの点が合わないが、要件 2.4 と design.md の要件対応表 2.4・selection-bubble-tooltip（反転は CM 標準の挙動による）のとおりの実装としている。
- 4.2: ページ下部のコメント入力欄では、フォーム（`.bg-comment`）の `backdrop-filter` により CM の tooltip がエディタ内の絶対配置に切り替わり、エディタ外枠の `overflow: hidden` に切り取られる。1 行目の選択ではバブルがフォームに隠れて押せず、固定表示のサブナビゲーションと重なる位置では隠れる。承認済みの design.md に対処がないため直していない。
