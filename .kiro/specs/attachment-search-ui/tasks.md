# Implementation Plan

> **並行して進めるときの取り決め**
> - 文言のファイル (5 言語の `translation.json` / `admin.json`) と `i18next.config.ts` は 1.4 だけが変える。後のタスクは 1.4 で足したキーを使い、これらのファイルを変えない。キーが足りなければ 1.4 に戻って足す
> - feature module の入口 (`features/search-attachments/client/index.ts`) に外へ出す名前を足すのは、組み立てのタスク (6.1、6.2、7.2、8.4) だけである。それより前のタスクのテストは、入口を通さずにファイルを直接読み込む

- [x] 1. 土台: 共有の定数、機能の判定、型と画面の状態、文言
- [x] 1.1 1 ページあたりの添付ヒットの上限を、サーバと画面が読む共有の型の置き場所へ移す
  - 上限の値と意味は変えず、サーバの query のファイルは共有の置き場所から読んで再び外に出す。サーバ側のほかの読み手は書き換えない
  - 上流 spec の design.md の、上限の定数の置き場所の記述を新しい場所に合わせる
  - 画面のコードから上限の値を読めて、上流の既存のテスト (`attachment-search-permission.integ.ts` を含む) が変更なしに通る
  - _Requirements: 1.4_
  - _Boundary: search-attachments interfaces, build-attachments-by-page-ids-query, attachment-search-indexing design.md_

- [x] 1.2 (P) 機能が有効かどうかを、検索結果画面と添付ファイル一覧が読めるようにする
  - 既存のサーバの設定の atom と同じ場所に、既定が無効の atom を足す
  - 基本レイアウトのページの hydrate で、SSR prop の値 (無いときは無効) を入れる
  - SSR prop が有効なら atom が有効になり、SSR prop が無い経路では無効のままであることをテストで確かめる
  - _Requirements: 3.5, 4.1, 4.4_
  - _Boundary: server-configurations, basic-layout-page hydrate_

- [x] 1.3 (P) feature module の画面側の入口、共通の型、画面の状態の atom を用意する
  - 検索の対象 (「すべて」「ページのみ」「添付ファイルのみ」)、1 ページ分の添付ヒットを取るための文脈、取得の状態 (取得中・取得済み・失敗・使えない)、添付ファイルごとにまとめた一致の型を定める
  - プレビューのページ・開くタブ・先頭に出す添付ファイルを持つ atom と、モーダルに出すページと先頭に出す添付ファイルを持つ atom (null で閉じる) を置く
  - 入口のファイルを空の状態で置き、サーバ専用のモジュールを読み込まない
  - 型の検査が通り、2 つの atom の初期値が null である
  - _Requirements: 1.3, 1.6, 1.8, 1.9, 2.8, 2.9, 3.2_
  - _Boundary: search-attachments client index, interfaces, states_

- [x] 1.4 (P) 追加する画面の文言を 5 言語で用意する
  - 検索結果画面 (検索の対象、添付の一致、「N件以上」、取得中・失敗・再試行、ファイル名だけの一致、スライドとシートの位置の表し方、「フィルター」の中の検索範囲の見出し)、再抽出 (成功、結果の種類ごと、エラーのコードごと)、管理画面 (設定、環境変数での固定、保存されなかった旨、案内、作り直しの選択と進み具合と進行中と失敗、失敗の表と理由コード) の文言を、translation と admin の 2 つの namespace に足す
  - 「N件以上」は言語ごとに design.md の「見た目の決定」の表の形にする
  - 実行時に組み立てるキー (再抽出の結果の種類、エラーのコード、抽出の失敗の理由コード) を、i18n の検査が使われていないと数えないように、`i18next.config.ts` の保持する型の一覧に 1 つずつ足す
  - 足したキーが 5 言語すべてにそろっている。i18n の検査 (`lint:i18n`) は、キーを使うコードがそろう 9.5 で通す
  - _Requirements: 1.4, 1.5, 2.7, 3.1, 4.2, 4.3, 5.2, 5.5, 5.6, 6.4, 6.5, 7.1_
  - _Boundary: locales, i18next.config_

- [x] 2. 純粋関数: 組の作り方、数え方、添付だけの検索のまとまり、表示の形、作り直しの状態、設定の欄
- [x] 2.1 (P) 読み込んだまとまりのページを、添付ヒットを取る 20 ページの組に分ける
  - まとまりごとに先頭から 20 件ずつ区切り、前のまとまりに出たページは後のまとまりで数えない
  - 50 件のまとまりが 20・20・10 になり、2 つ目のまとまりを足しても 1 つ目の組が変わらず、重複するページが前の組だけに属することを単体テストで確かめる
  - _Requirements: 1.6, 1.7, 2.9_
  - _Boundary: group-page-ids-for-attachment-hits_

- [x] 2.2 (P) 添付ヒットを添付ファイルごとにまとめ、数と「以上」とピン留めを決める
  - 同じ添付ファイルの複数の一致箇所を 1 件にし、最初 (点数が最も高い) の箇所を代表にする。並びはサーバの順
  - 受け取った添付ヒットが上限に達していれば「以上」とする。ピン留めした添付ファイルを先頭に移し、無ければ先頭に足して数に含める
  - 「添付ファイルのみ」の結果の項目から、添付ファイルごとの行を親ページ付きで作る。添付ヒットの無い項目は行を作らない
  - 3 か所が 1 件になる、上限 5 件ちょうどで「以上」・4 件で「以上」でない、1 つの添付ファイルの 5 か所で数が 1 かつ「以上」、ピン留めが先頭・無ければ足される、行の順、を単体テストで確かめる
  - _Requirements: 1.2, 1.4, 1.5, 2.1, 2.4, 2.9_
  - _Boundary: summarize-attachment-hits, to-attachment-rows_
  - _Depends: 1.3_

- [x] 2.3 (P) 「添付ファイルのみ」の無限読み込みのキーと、まとまりの統合を作る
  - 検索語が空ならキーを作らず、前のまとまりの一致の数が 1 回に読む件数に満たなければ終わりとする
  - まとまりを 1 つの一覧にし、空かどうかと終わりかどうかを返す。件数が無い (null) ことで最初のまとまりで終わりと判定しない。重複するページを 1 つにする
  - これらの判定を単体テストで確かめる
  - _Requirements: 1.5, 3.4_
  - _Boundary: attachment-search-infinite-key, merge-infinite-attachment-search-result_

- [x] 2.4 (P) 添付の一致の表示に使う、位置・形式のアイコン・ファイル名の分け方を作る
  - 位置は、PDF はページ番号、スライドは番号、表計算はシート名で表す。翻訳はせず、文言のキーと差し込む値を返す (表示の部品が翻訳する)。それ以外の形式と位置が無いときは何も返さない
  - MIME から 6 種類のアイコンを選び、分からない MIME は「その他」にする。ファイル名を拡張子の前と拡張子に分ける
  - 形式ごとの出力、位置が無いとき、拡張子の無い名前とドットで始まる名前を単体テストで確かめる
  - _Requirements: 1.5, 2.2_
  - _Boundary: format-attachment-hit-location, file-format-icon, split-file-name_

- [x] 2.5 (P) 添付を含む作り直しの状態の移り方を作る
  - design.md の Flow 4 の移り方をすべて実装する。この画面で始めていない作り直しの添付の段階の進み具合を受けたら、添付の段階に移る
  - ページの段階の失敗と、その後に届く添付の段階の失敗は通知しない印を持たせる
  - Flow 4 の各移り方、ページの段階の失敗の後に通知しないこと、409 の後に終わりのイベントで待機に戻ること、外から始まった作り直しの進み具合で実行中になることを単体テストで確かめる
  - _Requirements: 6.2, 6.4, 6.5_
  - _Boundary: attachment-rebuild-state_

- [x] 2.6 (P) 管理画面の設定の欄の検証、送る内容、案内の判定を作る
  - URI は空か http/https の URL、時間切れは 1000〜600000 の整数、大きさの上限は 1〜524288000 の整数であることを確かめる
  - トークンの入力欄が空なら送る内容にトークンを入れず、URI が空なら null を送る
  - 保存の前後の設定を比べ、機能が無効から有効に変わったときだけ作り直しの案内を出すと判定する (URI とトークンのどちらを後に保存しても出る)
  - 範囲の境目、トークンを含めないこと、URI の空が null になること、案内の判定を単体テストで確かめる
  - _Requirements: 5.2, 5.3, 5.5_
  - _Boundary: attachment-search-config-form_

- [x] 3. サーバの値を取る hook
- [x] 3.1 (P) 1 ページ分の添付ヒットの状態を返す hook を作る
  - ページの組を文脈から引き、無ければ「使えない」にする。組ごとに 1 回だけ要求し、そのページの添付ヒットを返す
  - 503 の `feature_disabled` は「使えない」、それ以外のエラーは「失敗」にし、再試行でその組を取り直す。自動の再試行、フォーカスや再接続での取り直し、古い値の取り直しはしない
  - 検索語はページ検索に送るものをそのまま渡す (この API は decode しない)
  - 取得済みのすべての組の値を消し、表示中の組を取り直させる関数を用意する。検索をもう一度実行したときに使う
  - 同じ組の 2 行で要求が 1 回、500 で失敗になり再試行で取り直す、503 で「使えない」、検索語を変えると前の応答を使わない、値を消すと表示中の組も表示していなかった組も取り直される、をテストで確かめる
  - _Requirements: 1.6, 1.7, 1.8, 1.9, 2.6, 2.7, 3.3, 3.7_
  - _Boundary: use-attachment-hits_
  - _Depends: 1.3_

- [x] 3.2 (P) 「添付ファイルのみ」の検索を無限に読み込む hook を作る
  - 添付だけを対象にした検索に、検索語を 1 回 encode して渡す。1 回に読む件数は呼び手が 200 以下にしたもの
  - 結果が不完全だった応答は例外にし、そのまとまりを保存させない
  - 不完全なまとまりがエラーになって読み直しで取り直されること、検索語が 1 回だけ encode されて届くことをテストで確かめる
  - _Requirements: 1.5, 3.4_
  - _Boundary: use-swrinf-attachment-search_
  - _Depends: 2.3_

- [x] 3.3 (P) 添付 1 件を再抽出し、結果を種類とコードに直す hook を作る
  - 200 の応答は抽出の結果の種類で、エラーは 404・429 (`too-many-requests`)・500・503 のコードで返す。分からないものは「不明」にする
  - 実行中かどうかを返す
  - 種類とコードの読み替えをテストで確かめる
  - _Requirements: 4.2, 4.3_
  - _Boundary: use-attachment-reextract_

- [x] 3.4 (P) 管理画面の設定と抽出の失敗を取る hook を作る
  - 設定を取り、保存したら取り直す。環境変数で固定されているかと、機能が有効かどうかも返す
  - 抽出の失敗の件数と最近の項目を取る。フォーカスでは取り直さない
  - 保存の後に取り直されることと、取得の失敗がエラーとして返ることをテストで確かめる
  - _Requirements: 5.1, 5.6, 6.3, 7.1, 7.2, 7.3_
  - _Boundary: use-swrx-attachment-search-config, use-swrx-attachment-extraction-failures_

- [x] 3.5 (P) 添付を含む作り直しを始め、管理者用の socket の通知で状態を進める hook を作る
  - 添付も含める作り直しを要求し、409 は進行中として警告を出す。ページと添付の段階の 5 つの通知を受け、外れるときに受けるのをやめる
  - 実行中かどうかを返す (要求中、ページの段階、添付の段階、ほかで進行中)
  - 添付の段階の失敗で 1 回だけ通知し、ページの段階の失敗では通知しないことをテストで確かめる
  - _Requirements: 6.2, 6.4, 6.5_
  - _Boundary: use-attachment-rebuild_
  - _Depends: 1.4, 2.5_

- [x] 4. 既存部品の差し込み口
- [x] 4.1 (P) 一覧の行の抜粋の横に、外から要素を置ける口を足す
  - 行の部品に、抜粋の右に置く要素をページから作る関数を受け取れるようにする。渡されたときは抜粋の欄の高さを 2 行分に固定する
  - 一覧の部品はその関数を各行にそのまま渡す
  - 渡さないときは今と同じ DOM になって既存のテストが通り、渡すと抜粋の右に要素が出て抜粋の欄が 2 行分の高さになることをテストで確かめる
  - _Requirements: 1.2, 1.9_
  - _Boundary: PageListItemL, SearchResultList_

- [x] 4.2 (P) プレビューの本文の入れ物を、外から包める口を足す
  - 本文の入れ物を受け取って包んだ要素を返す関数を受け取り、パスの表示の下に描く。検索語の位置へのスクロールの参照は変えず、包むかどうかが変わったときは新しい要素を監視し直す
  - 渡さないときは今と同じ DOM になり、既存のテストが通る。包む関数を渡す・外すと切り替えた後も、一致箇所へのスクロールが動くことをテストで確かめる
  - _Requirements: 2.1, 2.10_
  - _Boundary: SearchResultContent_

- [x] 4.3 (P) 検索条件の欄の先頭に操作を置ける口と、並べ替えを選べなくする口を足す
  - 操作の列の先頭に要素を置き、lg 未満ではその行を 1 行の幅いっぱいにしてほかの操作を次の行に送る
  - 並べ替えを選べなくするときは、選ばれている並べ替えを変えずに「関連度順」を示して押せない状態にする
  - 渡さないときは今と同じ表示になり、選べない状態で並べ替えを押せないことをテストで確かめる
  - _Requirements: 3.1, 3.4_
  - _Boundary: SearchControl, SortControl_

- [x] 4.4 検索結果画面の土台に、行の横・プレビューの本文・一覧の差し替えの口を足す
  - 行の横の口を一覧へ、プレビューの本文の口を選んだページ付きでプレビューへ渡す。一覧の差し替えがあれば、無限読み込みの中で既存の一覧の代わりに描く (チェックボックスの選択はつながない)
  - 無限読み込みの応答の型を、ページ検索の結果だけに限らないようにする
  - 渡さないときは今と同じ表示で既存のテストが通る。行の横の口を渡しても、プレビューの切り替えとチェックボックスの操作でほかの行を描き直さないこと (`SearchPageBase.rerender.spec.tsx`) と、一覧の差し替えを渡すとそれが描かれることをテストで確かめる
  - _Requirements: 1.5, 1.10, 2.1_
  - _Boundary: SearchPageBase_
  - _Depends: 4.1, 4.2_

- [x] 4.5 (P) 添付ファイルの行に、追加の操作ボタンを置ける口を足す
  - 追加の操作を、ダウンロードと削除の前に出す
  - 渡さないときは今と同じ表示になる
  - _Requirements: 4.1_
  - _Boundary: @growi/ui Attachment_

- [x] 4.6 lg 以上の絞り込みと検索範囲を、1 つの「フィルター」のドロップダウンにまとめる
  - 今の 2 つのチェックボックスと下に開く絞り込みの欄を、1 つのドロップダウンに置き換える。中には既存の絞り込みの欄と検索範囲の 2 つのチェックボックスを置く。機能の有効/無効によらず同じ形にし、lg 未満のモーダルは変えない
  - ボタンに効いている条件の数を出す。条件の行に検索範囲も出して、そこから外せるようにし、「すべてクリア」で検索範囲も外す
  - 中を操作しても閉じず、外を押すと閉じる (フォーカスは動かさない)。Esc でも閉じてフォーカスをボタンに戻す。入力欄にフォーカスがあっても Esc が効き、候補の一覧が開いているときの Esc はその一覧だけを閉じる。値を変えるとすぐに検索し直す今の動きを保つ
  - 条件の数、検索範囲を変えると検索し直すこと、条件の行から外せること、絞り込みと検索範囲の両方がある状態の「すべてクリア」で両方が空の検索が 1 回だけ出ること、閉じ方をテストで確かめ、既存の絞り込みの E2E (`search-filter-ui.spec.ts`) を新しい開き方に合わせて通す
  - _Requirements: 3.8_
  - _Boundary: SearchControl, SearchFilterDropdown, SearchFilterChips, playwright 30-search search-filter-ui.spec_
  - _Depends: 1.4, 4.3_

- [x] 5. 検索結果画面の feature の部品
- [x] 5.1 (P) 検索の対象を選ぶドロップダウンを作る
  - 「検索対象: {選んでいる対象}」を出し、長い名前は省略する。キーボードで選べる
  - 3 つから選ぶと選んだ値が呼び手に渡ることをテストで確かめる
  - _Requirements: 3.1, 3.2_
  - _Boundary: SearchTargetDropdown_
  - _Depends: 1.3, 1.4_

- [x] 5.2 (P) 添付の一致 1 件の表示と、抜粋・ファイル名の部品を作る
  - 抜粋は区間をテキストとして描き、一致した区間だけを強調する。HTML として描かない
  - ファイル名は拡張子の前だけを省略する。1 件の表示には形式のアイコン、名前、位置、大きさ、新しいタブで添付を開く操作、抜粋 (無ければファイル名だけが一致した旨) を出す
  - 抜粋に `<script>` や `<img onerror>` を含めても要素にならず、開く操作が添付の表示先を指すことをテストで確かめる
  - _Requirements: 1.5, 2.2, 2.3_
  - _Boundary: AttachmentHitItem, SnippetSegments, FileNameWithExtension_
  - _Depends: 1.3, 1.4, 2.4_

- [x] 5.3 (P) 行の抜粋の横に出す、添付の一致ボタンを作る
  - 取得中は押せない印、0 件と「使えない」は何も出さない、1 件以上は数 (上限に達したら「N件以上」) のボタンと名前の一覧の補助、失敗は再試行のボタンを出す
  - lg 以上で押すと、プレビューでそのページの添付ファイルの一致を開く指示を書き、クリックを行に伝えてページを選ばせる。lg 未満ではモーダルを開く。再試行のクリックは行に伝えない
  - 状態ごとの表示、「N件以上」の文言、lg 以上・未満の動き、再試行で行が選ばれないことをテストで確かめる
  - _Requirements: 1.2, 1.3, 1.4, 1.8, 1.9, 2.8_
  - _Boundary: AttachmentMatchButton_
  - _Depends: 1.3, 1.4, 2.2, 3.1_

- [x] 5.4 プレビューの「本文」「添付ファイルの一致」のタブと、添付の一致の一覧を作る
  - タブの有無と数は、取得した添付ヒットにピン留めを足した後の数で決める。取得中は印を付けて選べず、0 件は数 0 の選べないタブで出し (機能が無効などで添付ヒットを取りに行かないときは出さない)、失敗は警告を付けて開くと理由と再試行を出す
  - 開くタブは、プレビューの atom の指示が自分のページならそのタブ、違うページの指示なら無視して既定のタブにする。開くはずのタブが無ければ本文を出す。本文はタブを替えても外さず、大きさを保ったまま見えなくする (`visibility: hidden`。`display: none` にすると、検索語の一致箇所へのスクロールが効かない)
  - 一覧はピン留めを先頭に、残りはサーバの順に 1 件ずつ出す
  - 状態ごとのタブ、取得中のタブが選べないこと、0 件でタブが無いこと、失敗のタブの再試行、違うページの指示が無視されること、同じページのタブを替えてもピン留めが残ること、本文が外れず `display: none` にもならないこと、ピン留めが先頭であることをテストで確かめる
  - _Requirements: 2.1, 2.4, 2.5, 2.6, 2.7, 2.9, 2.10_
  - _Boundary: AttachmentPreviewTabs, AttachmentHitsPanel_
  - _Depends: 2.2, 3.1, 5.2_

- [x] 5.5 lg 未満で添付の一致を見せるモーダルを作る
  - 見出しは「添付ファイルの一致」と数、本文はページのパスと名前 (ページへのリンク) と、5.4 の添付の一致の一覧。ページの操作は置かない
  - 数と並びはプレビューと同じく、ピン留めを足した後で決める
  - ページのパスと名前と添付の一致が出て、ページの操作が無く、閉じると atom が空になることをテストで確かめる
  - _Requirements: 2.8, 2.9_
  - _Boundary: AttachmentHitsModal_
  - _Depends: 3.1, 5.4_

- [x] 5.6 (P) 「添付ファイルのみ」の、添付ファイルごとの一覧を作る
  - 行を、既存の一覧と同じく見えている行と前後 5 行だけ描く。行には形式のアイコン、拡張子を残した名前、位置と大きさ、抜粋 2 行、添付先のページのパスと名前を出す。チェックボックスとページの操作は無い
  - lg 以上で行を押すと親ページを選び、プレビューで添付ファイルの一致をその添付ファイルを先頭にして開く指示を書く。lg 未満ではモーダルを開く。選ばれた添付ファイルの行を強調する
  - ファイル名は添付を新しいタブで開くリンク、添付先は親ページへのリンクにし、どちらを押しても行は選ばれないようにする。行はキーボード (Enter / Space) でも選べ、一覧の中の位置の属性を既存のページの行と同じように付ける
  - 同じ添付ファイルの複数の箇所が 1 行でほかの箇所の数を出さないこと、ファイル名だけの一致の表示、チェックボックスが無いこと、lg 以上・未満の動き、Enter での選択、2 つのリンク先とリンクを押しても行が選ばれないことをテストで確かめる
  - _Requirements: 1.5, 1.10, 1.11, 2.9, 3.4_
  - _Boundary: AttachmentResultList, AttachmentResultRow_
  - _Depends: 1.4, 2.2, 2.4, 5.2_

- [x] 6. 検索結果画面の組み立て
- [x] 6.1 「すべて」と「ページのみ」を検索結果画面に組み込む
  - ページ検索の送る検索語を作る関数を外から使えるようにし、添付ヒットの要求にも同じ値を使う
  - 検索の対象の state (既定は「すべて」) とドロップダウンを置く。機能が無効なら常に「ページのみ」として扱い、ドロップダウンを出さない
  - 「すべて」では、ページ検索のまとまりから組を作り、行の横の口に添付の一致ボタン、プレビューの本文の口にタブ (既定は本文) を渡し、モーダルを置く。「ページのみ」では何も渡さない。2 つの切り替えでは選択とプレビューを消さず、ページ検索を取り直さない
  - 検索を実行したら、同じ検索語でも、ページ検索を取り直す既存の処理に続けて添付ヒットの値を消して取り直す
  - 使う部品・hook・関数・型を feature module の入口から外に出す
  - 既定が「すべて」、機能が無効でドロップダウンが無く添付ヒットを要求しない、「ページのみ」で要求しない、切り替えで選択が残る、一覧が添付ヒットを待たずに出ること、同じ検索語でもう一度検索すると添付ヒットの要求がもう一度出て新しい結果になることをテストで確かめる
  - _Requirements: 1.1, 1.6, 1.7, 3.1, 3.2, 3.3, 3.5, 3.6, 3.7_
  - _Boundary: SearchPage, stores/search, search-attachments client index_
  - _Depends: 1.2, 2.1, 4.3, 4.4, 5.1, 5.3, 5.4, 5.5_

- [x] 6.2 「添付ファイルのみ」を検索結果画面に組み込む
  - 「添付ファイルのみ」ではページ検索の代わりに添付だけの検索を読み、一覧の差し替えに添付ファイルごとの一覧、プレビューの本文の口にタブ (既定は「添付ファイルの一致」) を渡し、モーダルを置く。組は添付だけの検索のまとまりから作る
  - 「添付ファイルのみ」との切り替えで選択とプレビューを消し、プレビューとモーダルの atom を空にする
  - 件数の見出しは出さず、空なら既存の「0 件」を出す。並べ替えは「関連度順」のまま選べなくし、一括操作は渡さない。読み込みの失敗は既存の再試行で出す
  - 検索を実行したら、同じ検索語でも、添付だけの検索を先頭から取り直し、プレビューとモーダルの添付ヒットも取り直す。先頭に出す添付ファイルの指示は消す
  - 選んでいない側の検索も、読み込み済みのまとまりを消し、対象を切り替えたときに取り直させる
  - 使う部品・hook・関数を feature module の入口から外に出す
  - 添付だけの検索で読むこと、件数が無いこと、並べ替えが選べないこと、一括操作が無いこと、選択が消えること、同じ検索語でもう一度検索すると要求がもう一度出ること、「添付ファイルのみ」で検索し、「すべて」で同じ検索をもう一度実行してから戻すと新しい結果が出ること (逆の順も) をテストで確かめる
  - _Requirements: 1.5, 1.10, 2.9, 3.4, 3.7_
  - _Boundary: SearchPage, search-attachments client index_
  - _Depends: 3.2, 5.6, 6.1_

- [x] 7. 添付ファイル一覧の再抽出
- [x] 7.1 (P) 再抽出ボタンを作る
  - 押すと処理中にして押せなくし、成功は成功の toast、抽出の結果の種類とエラーのコードはそれぞれの文の toast で出す。添付の一覧は取り直さない
  - 種類とコードごとの toast と、処理中に押せないことをテストで確かめる
  - _Requirements: 4.2, 4.3_
  - _Boundary: ReextractButton_
  - _Depends: 1.4, 3.3_

- [x] 7.2 添付ファイル一覧に再抽出ボタンを組み込む
  - 添付ファイル一覧の部品に、各行の追加の操作を外から受け取る口を足し、行の部品の追加の操作の口へ渡す (この部品は feature module を読み込まない)
  - 添付ファイル一覧を組み立てる画面は、機能が有効で、ログイン済みかつ読み取り専用でない利用者のときだけ、その口に再抽出ボタンを渡す。再抽出ボタンを feature module の入口から外に出す
  - 機能が無効・ゲスト・読み取り専用ではボタンが出ず、そのほかでは各行に出ることをテストで確かめる
  - _Requirements: 4.1, 4.4_
  - _Boundary: PageAttachment, PageAttachmentList, search-attachments client index_
  - _Depends: 1.2, 4.5, 7.1_

- [x] 8. 管理画面
- [x] 8.1 (P) 添付ファイル全文検索の設定の区画を作る
  - 環境変数で固定されているときは 4 つの設定を読み取り専用で出し、固定されている旨を示して、保存とトークンの削除を出さない
  - 編集できるときは、URI、値を出さないトークンの入力欄と設定済みの表示、時間切れ、大きさの上限 (MiB も添える) を編集できる。誤りは欄に出して保存を押せなくし、400 `invalid_extractor_uri` は URI の欄の誤りにする。トークンの削除は確認の後に行う
  - 保存の 409 `config_locked_by_env_vars` は、保存されていないことを示して設定を取り直し、読み取り専用に切り替える。保存で機能が無効から有効に変わったら作り直しの案内を出す。取得の失敗は区画の中に出す
  - 読み取り専用で保存が無いこと、誤りで保存が押せないこと、トークンが空なら送らないこと、409 で読み取り専用になること、URI を先に保存してトークンを後で保存したときに案内が出ること、保存の後の取り直しが失敗しても次に取り直せたときに案内が出ること、トークンを削除すると案内が消えることをテストで確かめる
  - _Requirements: 5.1, 5.2, 5.3, 5.5, 5.6_
  - _Boundary: AttachmentSearchSettings_
  - _Depends: 1.4, 2.6, 3.4_

- [x] 8.2 (P) 抽出の失敗の区画を作る
  - 件数と新しい順の 20 件を、発生時刻、ファイル名と添付 ID、形式、大きさ、理由 (翻訳した文と、あればメッセージ)、ページへのリンクの表で出す。取り直しの操作を置く
  - 取得の失敗は区画の中に出し、ほかの区画を妨げない
  - 表の中身と、取得の失敗の表示をテストで確かめる
  - _Requirements: 7.1, 7.3_
  - _Boundary: AttachmentExtractionFailures_
  - _Depends: 1.4, 3.4_

- [x] 8.3 (P) 作り直しに添付を含める選択と、添付の段階の進み具合の表示を作る
  - 「添付も対象にする」の選択と、添付の段階・完了の処理済み件数と総件数、失敗の表示、ほかで進行中の表示を出す
  - 状態ごとの表示をテストで確かめる
  - _Requirements: 6.1, 6.2, 6.4, 6.5_
  - _Boundary: AttachmentRebuildOption_
  - _Depends: 1.4, 2.5_

- [x] 8.4 管理画面に設定・失敗・作り直しの選択を組み込む
  - ページの索引の管理の後に「添付ファイル全文検索」の見出しと設定の区画を置き、設定の取得 API で機能が有効なときだけ失敗の区画を出す
  - 機能が有効なときだけ作り直しの操作の下に選択を出し、初期値を「含める」にする。含めるときは添付を含む作り直しを、含めないときは既存の作り直しを呼ぶ。押せるのは既存の条件を満たし、添付の作り直しが実行中でないときだけ
  - 使う部品と hook を feature module の入口から外に出す
  - 設定を初めて保存した直後に、読み込み直さずに選択と失敗の区画が出ること、添付を含む作り直しで `FinishAddPage` の後も押せず `FinishAddAttachment` で押せること、409 で進行中の表示、ページの段階の失敗で toast が 1 回、この画面で始めていない作り直しの進み具合で押せなくなることをテストで確かめる
  - _Requirements: 5.4, 6.1, 6.2, 6.3, 6.4, 6.5, 7.2_
  - _Boundary: ElasticsearchManagement, ElasticsearchManagementPage, search-attachments client index_
  - _Depends: 3.5, 8.1, 8.2, 8.3_

- [x] 9. E2E と回帰の確認
- [x] 9.1 (P) E2E のための、添付ファイル全文検索の準備と片付けの helper を作る
  - 既存の代わりの抽出サービス (`test/setup/search-attachments/fake-extractor-server.ts`) を、E2E のテストの `beforeAll` から同じプロセスで立て、`afterAll` で止める helper にする。Playwright の setup の project や CI のワークフローには置かない (setup の worker は先に止まるため)
  - 管理用 API で接続先とトークンを設定し、片付けでは接続先を空に戻して機能を無効にする。ほかの E2E は機能が無効のまま動く
  - 本文と添付の両方が検索語に一致するページと、本文は一致せず添付だけが一致するページを作り、ページの索引と添付の索引の両方で見つかるまで待つ (既存の索引の作り直しと再試行で待つ型に合わせる)
  - helper を使うと、ページ検索と添付だけの検索の API で用意したページと添付が見つかり、片付けの後は機能が無効に戻る
  - _Requirements: 3.3, 3.4_
  - _Boundary: playwright utils_

- [x] 9.2 (P) 既存の検索の E2E が、検索の対象のドロップダウンがあっても並べ替えの操作を正しく選ぶようにする
  - 既存の検索の E2E は、検索条件の欄の最初のボタンを並べ替えの操作とみなしている。機能が有効だとドロップダウンが先頭に来るので、並べ替えの操作そのものを指すように直す
  - 機能が無効でも有効でも、既存の検索の E2E の並べ替えのシナリオが通る
  - _Requirements: 3.1, 3.3_
  - _Boundary: playwright 30-search search.spec_

- [x] 9.3 添付ファイル全文検索の E2E を書く
  - 同じ GROWI の索引を共有するので、すべてのシナリオを 1 つのファイルに置き、ファイルの中は順に実行する。準備と片付けは 9.1 の helper で行う
  - 「すべて」で行に添付の一致ボタンが出て、押すとプレビューの「添付ファイルの一致」が開き、添付を開ける
  - 「添付ファイルのみ」に切り替えると、本文が一致しないページの添付が添付ファイルごとの行で出て、行を選ぶと親ページのプレビューでその添付ファイルが先頭に出る
  - 「添付ファイルのみ」で、本文にも一致するページの添付ファイルを選んだ後に「本文」へ切り替えると、本文の検索語の一致箇所が見えている (9.1 のページの本文を、一致箇所が最初の画面に入らない長さにする)
  - lg 未満の画面幅で添付の一致ボタンを押すと、モーダルで添付の一致が出る
  - 管理画面で「添付も対象にする」を付けて作り直すと、添付の段階の進み具合が出て、最後まで進んで完了が表示される (最後のシナリオにする)
  - すべてのシナリオが CI の E2E で通る
  - _Requirements: 1.2, 1.3, 1.5, 2.1, 2.3, 2.8, 2.9, 2.10, 3.4, 6.1, 6.2_
  - _Depends: 6.2, 8.4, 9.1, 9.2_

- [x] 9.4 機能が無効なときに、添付ファイル全文検索のための表示と要求が 1 つも出ないことを、まとめて確かめる
  - 機能が無効な状態で、検索結果画面にドロップダウン・ボタン・タブが無く添付ヒットを要求しないこと、添付ファイル一覧に再抽出ボタンが無いこと、管理画面に選択と失敗の区画が無いことを、1 つのテストのまとまりで確かめる
  - 3 つの画面すべてについて、機能が無効なときの表示と要求のテストがそろっている
  - _Requirements: 3.5, 4.4, 6.3, 7.2_
  - _Depends: 6.2, 7.2, 8.4_

- [x] 9.5 全体の検査を通す
  - apps/app の lint (i18n の検査を含む) とテストを通す。i18n の検査で使われていないと数えられるキーが残っていたら、1.4 の保持する型の一覧か、キーそのものを直す
  - `turbo run lint --filter @growi/app` と `turbo run test --filter @growi/app` が通る
  - _Requirements: 1.4, 4.3, 7.1_
  - _Depends: 4.6, 9.3, 9.4_

## Implementation Notes
- 1.1: apps/app imports `@growi/core` / `@growi/ui` / `@growi/editor` from their `dist`; after changing a package under `packages/*`, run `turbo run build --filter <pkg>` before apps/app's typecheck or tests
- 1.4: Locale keys: `search_result.attachment_search.*` (target.*, count_at_least, count_exact, match_label / match_with_names take a preformatted `{{countText}}`, loading, tab_failed, failed_reason, retry, open, attached_to, filename_only_match, location.page/slide/sheet, row_aria_label, tab_title*, body_tab), `search_result.filter_scope` (the scope heading in the filter dropdown, used whether or not the feature is enabled), `attachment_reextract.*` (success, outcome.<kind except success>, error.<code>; 500 `internal_server_error` and 401 map to `error.unknown`, 429 to `error.too_many_requests`), `admin:attachment_full_text_search.*`. `count_at_least_one` / `_other` and `count_exact_one` / `_other` are in `status.ignoreKeys` and the base `count_at_least` / `count_exact` are in `extract.preservePatterns` (the call site passes `count`)
- 1.4: When building `attachment_reextract.outcome.${kind}` from a variable typed as the outcome kind, narrow the type to exclude `success`, or i18next-cli may count `outcome.success` as missing (confirm in 9.5)
- 2.3: In "添付ファイルのみ", `isEmpty` can be true while `isReachingEnd` is false (a chunk whose items were all dropped server-side but `hitsCount === limit`). When wiring it into SearchPageBase / InfiniteScroll (6.2), keep requesting the next chunk while `!isReachingEnd`; do not show the final "no results" state until it is the end
- 2.5: `isAttachmentRebuildRunning(state)` in `utils/attachment-rebuild-state.ts` is the pure form of the hook's `isRunning` (3.5 should use it). `pageFinished` enters `attachmentPhase` with `count: 0, totalCount: 0` until the first progress event; the progress display (8.3) should not show "0 / 0" for that moment. The PUT response is always sent before any rebuild socket event (search.js rebuild branch), so dropping events in `requested` is safe
- 2.6: `buildConfigUpdate` assumes `validateConfigForm` reported no errors (invalid numbers become NaN or 0); AttachmentSearchSettings (8.1) must keep save disabled while there are errors. The server rejects tokens over 1024 characters with a plain 400 (no client check, per design)
- 3.1: `refreshAttachmentHits()` resolves only after the mounted groups finish refetching (SWR's `mutate` returns the revalidation promise); the re-run search handler (6.1) should call it with `void`, not await it. The response type `SearchAttachmentsResponse` is declared in `hooks/use-attachment-hits.ts` because the server's type is server-only
- 3.3: Reextract result types and the response/error mapping live in `utils/reextract-result.ts` (`ReextractResult`, `ReextractErrorCode`); the hook file does not re-export them. A 429 on `/_api/v3` carries the rate limiter's `too-many-requests` code (the client never sees the HTTP status)
- 3.4: `ExtractionFailureEntry.occurredAt` is typed `Date` but arrives as an ISO string over JSON; AttachmentExtractionFailures (8.2) renders it with `new Date(entry.occurredAt)`. The failures hook's `error` is typed `Error` but apiv3 rejects with an ErrorV3 array, so 8.2 shows a generic message, not `error.message`. A failed `update` (incl. 409 `config_locked_by_env_vars`) rejects with that array; 8.1 reads its `code`
- 3.5: `useAttachmentRebuild` stays silent on a page-phase failure because the existing `useIndexManagement` already toasts `RebuildingFailed`; ElasticsearchManagement (8.4) must keep both hooks mounted and must not add another toast for it
- 4.2: `SearchResultContent`'s rescroll key changes only with whether `renderBody` is given, not with its identity. The `renderPreviewBody` built in SearchPage (6.1) and passed through SearchPageBase (4.4) must return elements whose wrapper component type is stable (defined at module level), or the body remounts on every render without the rescroll re-observing it
- 4.3: While `isSortDisabled` is set, SearchControl only overrides the displayed sort; `invokeSearch` still passes the user's real `sort`/`order` to `onSearchInvoked` and the URL keeps them. The 「添付ファイルのみ」 wiring in SearchPage (6.2) must ignore sort for `facet=attachments`
- 4.4: When `renderResultList` replaces the list, SearchPageBase does not pass on `renderRowAside`, `forceHideMenuItems`, `onItemMutated` or `onPreviewedPageDeleted`, and the select-all ref stays unattached; the replacement list applies its own lg-only selection guard (design.md AttachmentResultList), and SearchPage (6.2) must not show the bulk-operation controls in that mode
- 4.6: Bootstrap's global data-api (loaded in `_app.page.tsx`) handles keydown on every `.dropdown-menu` in the capture phase and throws when no `[data-bs-toggle]` exists, so `SearchFilterDropdown` maps the menu class away via reactstrap `cssModule`; a new reactstrap menu that contains inputs needs the same. `.search-control-include-options` in `components/Layout/SearchResultLayout.module.scss` is now unused (outside 4.6's boundary). Esc on a checkbox inside the open group list closes the whole filter dropdown (GroupFilterField has no `aria-expanded` on its checkboxes)
- 5.1: A React `stopPropagation` cannot keep Bootstrap's dropdown data-api off a reactstrap menu: it listens on `document` in the capture phase. The resulting console error on arrow keys / Esc is left to an app-wide follow-up; do not add per-component workarounds (or tests that stand in for Bootstrap with a bubbling listener). reactstrap reads the legacy `e.which`, so keyboard tests use `fireEvent` with explicit `which`/`keyCode`
- 5.3: For 9.5: AttachmentMatchButton builds `countText` as `String(count)` (or `count_at_least` at the limit), so the ja `match_with_names` title/aria-label reads 「添付ファイルの一致 2 (…)」 without 件; decide whether to add a count wording or accept it. `search_result.attachment_search.match_label` is not used by the button (its ja text equals `tab_title_with_count`); remove it in 9.5 unless 5.4/5.5 use it
- 5.4: The count wording shared by the button, tabs and (5.5) modal heading is `attachmentMatchCountText(summary, t)` in `utils/attachment-match-count-text.ts`. The `min-height: 0` on the preview wrappers keeps `#search-result-content-body-container` scrollable; confirm in the 6.1 smoke test that the body still scrolls and rescrolls to the keyword while hidden
- 5.6: For the simplify pass: the attached-page link markup (`DevidedPagePath` + `PagePathHierarchicalLink` + `Link` to `returnPathForURL`) is in both AttachmentResultRow and AttachmentHitsModal, and the icon/name/location/size header in AttachmentResultRow repeats AttachmentHitItem's; AttachmentResultList.spec deep-imports `stubVirtualListLayout` from `features/search`. `findHighlightedRowKey` highlights nothing if the pinned attachment is not among the rows
- 6.1: For 6.2: reset `attachmentPreviewFocusAtom` and `attachmentHitsModalAtom` on every `resetKey` change (design §SearchPage), not only on the switch to/from 「添付ファイルのみ」; today a page that stays first after a new keyword in 「すべて」 can reopen on the attachments tab. SearchPage repeats the page-search hook's normalization when building `attachmentQuery`; add a spec case with `includeTrashPages: true` so the two terms stay tied. The filter chips are serialized into `keyword`, so `filters` is always `EMPTY_FILTER_STATE`
- 6.2: SWR's filtered `mutate(filter)` skips `$inf$`/`$sub$` keys, so clearing an inactive `useSWRInfinite` search also needs `mutate(unstable_serialize(getKey), undefined)` (default revalidate drops the FETCH dedupe marker). Tests for cache invalidation must run with the default `dedupingInterval`; `0` hid this. Simplify pass: `ATTACHMENT_SEARCH_MAX_CHUNK_SIZE = 200` in SearchPage duplicates the server's `FACET_SEARCH_MAX_LIMIT` (move to a shared isomorphic constant); with an empty keyword the `$inf$` clear writes an unused `'$inf$'` entry (guard on a non-empty keyword)
- 7.1: While processing, ReextractButton shows only a spinner laid over the hidden refresh icon (the icon keeps its box via `invisible`), and the `processing` text is only its visually-hidden accessible name, so the row's download/delete buttons do not move. For the simplify pass: the spec's `failedKinds` / `errorCodes` lists are not compiler-checked for completeness (an exhaustive `Record<..., true>` would force coverage)
- 7.2: Still unverified in a browser: how the spinner overlaid on the hidden icon looks, and that the row does not shift. `PageAttachmentList.spec` stubs `@growi/ui` `Attachment`, so its cases check prop wiring; the end-to-end contract is in `PageAttachment.spec` (real `Attachment`)
- 8.1: `useSWRxAttachmentSearchConfig().update` refetches in `finally` (also after a failed PUT) so a 409 can switch the section to read-only; SWR's bound `mutate()` does not reject, so the PUT error still reaches the caller. 8.4 must pass `rebuildSectionHref` and put the matching `id` on the rebuild row. `SettingsForm` re-seeds its inputs (and clears the rejected-URI flag) whenever the fetched `config` changes, like the other SWR-based admin screens; SWR keeps the reference while the data is equal, so typing survives a revalidation that returns the same settings. For the simplify pass: `hasErrorCode` repeats `isRebuildInProgress` (use-attachment-rebuild), `isFeatureDisabled` (use-attachment-hits) and `codeOf` (reextract-result); the field errors lack `aria-invalid` / `aria-describedby`
- 8.2: On `/admin/search` the top-level sections are `<h3>` (ElasticsearchManagementPage), so AttachmentExtractionFailures renders its own `failures.title` as `<h4>`; 8.4 adds only the parent 「添付ファイル全文検索」 `<h3>` and no second heading for this section (AttachmentSearchSettings renders none). For the simplify pass: the loading/error block is duplicated with AttachmentSearchSettings
- 8.3: `rebuild.in_progress` reads "already in progress" in en/fr/ko and is the 409 / `busyElsewhere` text, so the moment between `pageFinished` and the first progress event uses its own key `rebuild.preparing_attachments`. 8.4 must use `rebuild.requested` (the argument to `start()`) and `attachment_full_text_search.title` (the section heading); they are the only unused keys under `attachment_full_text_search`. The attachment progress bar looks different from the page-phase `LabeledProgressBar` above it; check it in 8.4's browser check
- 8.4: The attachment block on `/admin/search` is last because it grows after loading and would push `#audit-log-index-management` below the fold (the page scrolls to the hash once, on mount). `useIndexManagement.onProgress` resets `isRebuildingCompleted`, because the include-attachments path calls `useAttachmentRebuild().start` and never `rebuildIndices`. Not done: the immediate status refresh after the include-attachments PUT (the status table refreshes on `FinishAddPage`). Unverified in the browser: the attachment progress bar during a real rebuild (9.x E2E covers a full rebuild)
- 9.1: Use `createAttachmentSearchFixture()` at describe scope, then `setUp(request)` in `beforeAll` and `tearDown(request)` in `afterAll`, so teardown runs even when setUp never returned. `fixture.holdExtraction()` returns `{ reached, release }` for the admin rebuild scenario in 9.3. The keyword is letters only: a keyword with digits matched seed pages through the kuromoji/edge_ngram analyzers. 9.3 folds `attachment-search-fixture.spec.ts` into its own serial file and deletes it, so only one file toggles the global feature. `lint:typecheck` does not include `playwright/`. In local runs `auth.setup.ts` expects the admin's UI language to be en_US (the dev DB has ja_JP). The existing `30-search/search.spec.ts` had 2–4 varying failures with the feature off (checkboxes behaviors, Repeated search works, bookmark, tags); 9.2 triages them
- 9.2: In local dev-server runs, `search.spec.ts` still has 2 failures that also occur on base 601ebb8b7a and pass in CI's prod-build E2E: `Repeated search works` (SearchPageBase's initial-preview effects leave the preview empty under StrictMode when pages are cached; same on base) and `checkboxes behaviors` (`cb-select-all` is inside a closed Collapse; not explained). `Successfully add bookmark` / `Successfully created tags` fail on a reused DB because earlier runs leave the bookmark and the tag; CI's DB is fresh. Disk is near Elasticsearch's flood stage (93%); a git worktree (~4 GB) pushed it over once
- 9.3: Local dev-server runs pass (chromium). The bullet 「すべてのシナリオが CI の E2E で通る」 is still to be confirmed on the PR's CI run. `attachmentOnlyPage` has two attachments, so 「先頭に出る」 and the per-attachment rows can fail. Only the last-uploaded attachment carries the hold key, so `addAllAttachments` (DB rows, id asc) reports progress for the earlier ones before it stops. `playwright.config.ts` maps every browser project to `undefined` devices, so CI's firefox/webkit projects actually run chromium (predates this spec)
- 9.4: `feature-disabled.spec.tsx` has no enabled-state control of its own; it relies on the per-screen enabled tests (keep the per-screen disabled tests, they pair with those). The match-button DOM check matches only the loaded label, so the `/search/attachments` request check is what catches a leaked button. The shared `vi.mock`s of `~/states/*` / `~/stores/*` export only what the three screens use today, so a new import in any of them breaks this file
- 9.5: An exact count now goes through the separate key `count_exact` (ja 「{{count}}件」, like `count_at_least` it is passed `count`, so its `_one`/`_other` are in `status.ignoreKeys` and the base key in `extract.preservePatterns`), so `match_with_names` / `tab_title_with_count` read 「添付ファイルの一致 2件 (…)」 and match design.md (AttachmentMatchButton states); the limit form still reads 「20件以上」, and a separate key was needed because appending 件 to the template would double it at the limit. `match_label` and `target.aria_label` were removed (no reader; the dropdown's visible text is its accessible name). `tools/i18n-audit/baseline.json` was not tightened (unused 1522 vs 1558). Plain `pnpm run test` fails the `app-integration-vault` suites unless `@growi/vault-manager` is built first (`turbo run test` builds it)
