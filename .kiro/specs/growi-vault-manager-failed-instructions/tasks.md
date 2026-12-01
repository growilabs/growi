# 実装計画

> 並列の印 `(P)` は付けていない。ほとんどのタスクが vault-manager の同じファイル群を触ることと、このリポジトリでは pnpm の処理を同時に走らせられないこと（`.claude/rules/devcontainer.md`）が理由である。
>
> どのタスクも、テストを先に書き、変更の前に落ちることを確かめてから実装する。

- [x] 1. 土台: 指示の契約と、再試行の部品
- [x] 1.1 指示の種類 `grant-change-prefix` を、共有の契約と両方のアプリから削除する
  - 共有の契約（`@growi/core`）から、指示の種類 `grant-change-prefix` と、それだけが使っていた項目 `fromNamespace` を除く。`@growi/core` の変更を changeset に記録する（手で書く）
  - apps/app から、この指示を発行する分岐と型、指示のモデルの列挙を除く
  - vault-manager から、この指示を反映する処理と分岐、指示のモデルの列挙を除く。`rename-prefix` も使っている tree の合成の処理は残す。README の該当する 1 文を直す
  - これは 3 つのパッケージをまたぐ変更である。型を先に変えると残りがコンパイルできなくなるので、1 つのタスクで行う
  - 完了の状態: `@growi/core`・apps/app・vault-manager の型検査とビルドが通る。リポジトリのコード（spec の文書を除く）を `grant-change-prefix` で検索しても、後のタスクで足すテストの入力以外に残っていない。配下のページの権限をまとめて変えたときに、ページごとの「消す」と「入れる」が発行されることを確かめる既存のテストが通る
  - _Requirements: 6.1, 6.2, 6.3, 6.5_
  - _Boundary: @growi/core, VaultDispatcher, VaultNamespaceBuilder, VaultInstructionModel_

- [x] 1.2 指示のモデルに「諦めた」状態を足す
  - 指示の文書に、諦めた日時の項目を足す（共有の契約、apps/app と vault-manager の両方のモデル）。諦めた記録が 30 日で消えるように、vault-manager のモデルに索引を足す
  - 指示を「諦めた」と記録する操作を足す。諦めた日時・試行した回数・最後の失敗の内容を、1 回の更新で書く
  - 起動時の流し直しの対象を「未処理で、かつ諦めていない」指示にする。順番は、発行時刻、次に識別子の順にする
  - 「未処理で、諦めておらず、試行回数が 1 以上」の指示を、まとめて「諦めた」にして件数を返す操作を足す
  - 諦めた指示の件数を返す操作を足す
  - `reset-all` が「それより前の未処理の指示」を処理済みにする操作が、諦めた指示に手を加えないようにする
  - 呼び出す箇所が無くなる「失敗を記録する」操作は、1.2 では残す（4.3 で呼び出しが無くなったあとに削除する）
  - 共有の契約に項目を足すと、指示の受け取りの処理が指示の文書を組み立てている箇所がコンパイルできなくなる。その箇所にも、諦めた日時の項目を足す（動きは変えない）
  - `@growi/core` の変更を、1.1 で作った changeset に書き足す
  - 完了の状態: 実際の MongoDB を使ったテストで、次を確かめられる。(a) 諦めた指示と処理済みの指示が、流し直しの対象に出てこない。(b) 項目の無い古い文書は、未処理として出てくる。(c) 発行時刻が同じ指示が、識別子の順に出てくる。(d) 試行回数が 1 以上の未処理の指示だけが「諦めた」に変わり、試行回数 0 の指示は変わらない。(e) `reset-all` の操作のあとも、諦めた指示の諦めた日時が変わらず、処理済みの日時が入らない。(f) apps/app が作る指示は、諦めた日時が null である（apps/app は、この項目に値を書かない）。あわせて、3 つのパッケージの型検査とビルドが通る
  - _Requirements: 2.2, 2.3, 2.4, 2.5, 4.3, 5.1, 5.2_
  - _Boundary: VaultInstructionModel, @growi/core, VaultInstructionWatcher_

- [x] 1.3 間隔を空けて繰り返す部品を作る
  - 渡された処理を、渡された間隔の並びで繰り返す。結果は「成功」「使い切った（最後の失敗を持つ）」「打ち切られた」のどれかで返し、例外は投げない
  - 間隔の並びを使い切ったあと、最後の間隔で続けるかどうかを、呼び出し側が選べる
  - 待っている最中に停止の合図が来たら、すぐに「打ち切られた」を返し、それ以上は処理を呼ばない
  - 待ち時間の実装は差し替えられるようにする（テストでは実際に待たない）
  - 完了の状態: 単体テストで、間隔の並びどおりに待つこと、使い切ると最後の失敗を返すこと、最後の間隔で続ける設定では使い切らないこと、停止の合図で打ち切ることを確かめられる
  - _Requirements: 1.1, 1.6, 3.4, 7.2, 7.7_
  - _Boundary: retryWithBackoff_

- [x] 1.4 指示の種類ごとの「失敗時の方針」の表を作る
  - 5 つの種類それぞれに方針を 1 つ定める。`upsert` / `bulk-upsert` / `remove` / `rename-prefix` は「回数を決めて再試行し、使い切ったら諦める」、`reset-all` は「成功するまで再試行を続ける」
  - 共有の契約に種類が足されたとき、方針を決めないとコンパイルが通らない形にする
  - DB から読んだままの文字列で方針を引けるようにし、表に無い種類には「無い」と返す
  - 方針ごとの再試行の間隔を定める。回数を決める方は、失敗のあと 1・2・4・8・15・30 秒（合計 60 秒）。成功するまでの方は、同じ間隔で始めて 30 秒で続ける
  - 長引く再試行をエラーとして知らせる試行（1 回目と、以後 20 回ごと）を判定する関数を足す
  - 完了の状態: 単体テストで、5 つの種類の方針、`grant-change-prefix` と未知の文字列が「無い」になること、回数を決める方の間隔の合計が 60 秒であること、知らせる試行の判定を確かめられる
  - _Requirements: 1.4, 3.1, 3.2, 3.3, 3.5, 3.6_
  - _Boundary: InstructionFailurePolicy_
  - _Depends: 1.1, 1.3_

- [x] 2. 指示を Vault に反映する処理の変更
- [x] 2.1 `bulk-upsert` が、版の見つからないページを飛ばすようにする
  - 版が見つからないページは、ファイルを書かず、既存のファイルにも手を加えない。版が見つかるページはすべて反映する
  - 版が見つからないページがあったら、指示の識別子・件数・版の識別子を、警告として 1 回出す
  - 版が見つかるページが 1 つも無ければ、commit を作らずに戻る
  - 版はあって本文が空のページは、これまでどおり空のファイルを書く
  - commit のメッセージの件数は、実際に書いたページの件数にする
  - 1 件ずつの `upsert` は変えない（版が見つからなければ失敗する）
  - 完了の状態: テストで、版のあるページ・版の無いページ・本文が空のページを 1 つの指示で送ると、版の無いページのファイルだけが作られない（先にファイルがあれば中身が変わらない）こと、全ページの版が無い指示では namespace の ref が変わらないこと、`upsert` で版が無いと例外になることを確かめられる
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_
  - _Boundary: VaultNamespaceBuilder_

- [x] 2.2 ref が進んだあとの失敗を、専用のエラーで伝える
  - ref を進めたあとで namespace の状態の更新に失敗したら、「状態の更新だけをやり直す続き」を持つ専用のエラーを投げる。ref を進める前の失敗は、これまでどおりの例外にする
  - 続きは、その namespace の排他の中で、ref をその時点で読み直し、読んだ commit で状態を更新する
  - 完了の状態: テストで、状態の更新を 1 回失敗させると専用のエラーが投げられること、その続きを呼ぶと namespace の状態の commit が ref と一致し、ref と tree は反映の直後から変わっていないこと、反映と続きの間に squash が入っても、続きのあとで状態の commit が ref と一致することを確かめられる
  - _Requirements: 1.5_
  - _Boundary: VaultNamespaceBuilder_

- [x] 3. 1 件の指示を処理する手順
- [x] 3.1 読み直し・方針・反映の再試行・諦める、の流れを作る
  - 指示の識別子を受け取り、処理の直前に DB から読み直す。指示が無い、処理済み、諦めた、のどれかなら何もしない
  - 種類を方針の表で引く。表に無ければ、反映を試みずに「諦めた」と記録する
  - 反映を、方針の間隔で再試行する。成功したら処理済みと記録する。使い切ったら「諦めた」と記録する。停止の合図で打ち切られたら、指示の文書を変えずに「打ち切られた」を返す
  - 試行の回数と失敗の内容は、処理の中で数え、諦めるときにだけ DB に書く。再試行のたびには書かない
  - 失敗の内容によって、再試行の回数や諦めるかどうかを変えない
  - 待ち時間の実装を、呼び出し側から渡せるようにする（渡さなければ実際に待つ）。テストで 60 秒待たないためである
  - ログ: 1 回の失敗ごとに debug。諦めたときに error を 1 回（識別子・種類・試行した回数・最後の失敗の内容）。「成功するまで」の再試行では、知らせる試行で error
  - 処理済みにしたあと、最後に処理した時刻を更新する。この更新の失敗は警告にとどめ、結果に影響させない
  - 完了の状態: テストで、次を確かめられる（待ち時間は差し替える）。(a) 2 回失敗してから成功する反映で、指示が処理済みになり、試行回数が DB に書かれていない。(b) 成功しない反映で、指示が「諦めた」になり、試行回数 7・最後の失敗の内容・諦めた日時が入り、処理済みの日時は入らない。(c) 方針の無い種類の文書は、待たずに「諦めた」になる。(d) 処理済みの指示と諦めた指示は、反映が呼ばれない。(e) `reset-all` は、間隔の並びを使い切っても諦めず、成功するまで続く。(f) 停止の合図で、指示が未処理・試行回数 0 のまま残る
  - _Requirements: 1.1, 1.3, 2.1, 2.6, 3.4, 3.5, 3.6, 4.1, 5.3, 6.4, 7.4_
  - _Boundary: InstructionProcessor_

- [x] 3.2 結果の記録の再試行と、ref が進んだあとの続きを組み込む
  - 処理済みの記録と「諦めた」の記録を、成功するか停止の合図が来るまで再試行する。反映はやり直さない。知らせる試行で error を出す
  - 処理の直前の読み直しが失敗した場合も、同じように再試行する
  - 反映が「ref は進んだが状態の更新が残っている」のエラーで失敗したら、以後の試行では、反映の代わりにエラーが持つ続きを実行する
  - 完了の状態: テストで、次を確かめられる。(a) 反映のあとの処理済みの記録を 1 回失敗させても、反映は 1 回しか呼ばれず、指示が処理済みになる。(b) 実際の bare リポジトリを使う結合テスト（`src/__tests__/`）で、自分の配下への `rename-prefix`（`/a` → `/a/b`）の、ref を進めたあとの状態の更新を 1 回失敗させても、フォルダが 1 段だけ深くなり（`a/b/b/` にならない）、指示が処理済みになる。(c) 記録の再試行の最中の停止の合図で、処理が戻る
  - _Requirements: 1.5, 2.1_
  - _Boundary: InstructionProcessor_

- [x] 4. 指示の受け取りと順番
- [x] 4.1 再開位置なしで接続を開いたときに、指示を取りこぼさないことを確かめる
  - 指示を受け取る接続を、再開位置が無いときに「指定したサーバーの時刻から」開けるようにする
  - 実際の MongoDB を使った結合テストで、サーバーの時刻を取得する → その直後に指示を書く → その時刻から接続を開く、の順に行い、書いた指示が接続から届くことを確かめる
  - 届かない場合（設計の前提が成り立たない場合）は、このタスクで作業を止めて、ユーザーに報告し、設計に戻る。4.2 以降には進まない
  - 完了の状態: 上の結合テストが通る。または、前提が成り立たないことが実測の結果とともに報告されている
  - _Requirements: 7.3_
  - _Boundary: VaultInstructionModel_

- [x] 4.2 指示の受け取りを、新しい処理の手順に切り替える
  - 起動時の流し直しと、届いた指示の処理を、3 の手順を呼ぶ形に変える。流し直しの最中に届いた指示は、識別子だけをためておく。流し直しのあとに届いた指示は、識別子を 1 本の列につなぐ
  - サーバーの時刻の取り方を、`ping` の時刻から、過半数に確定した時点（`readConcern: majority` の読み取りが返す `operationTime`）に変える。4.1 のテストが通り続けることと、変更後の時刻が `ping` の時刻を超えないことをテストで確かめる（理由は research.md の「T の取り方」）
  - 接続を開く手順を 1 つにまとめる（再開位置を読む → 開く → 流し直す）。保存した再開位置が無いときは、起動のときも、流し直しの前に取得したサーバーの時刻から開く（4.1 の仕組みを使う）
  - 停止の合図を持ち、停止を求められたら合図を出して、列が終わるのを待つ。処理が「打ち切られた」を返したら、流し直しも列も残りの指示を処理しない
  - 届いた指示の再開位置は、処理が終わったあとに保存する（打ち切られたときは保存しない）
  - 待ち時間の実装を、指示の受け取りを作るときに渡せるようにし、3 の手順に渡す。結合テスト用のサーバーの起動では、待たない実装を渡す。テストの時間制限は延ばさない
  - いまの動き（失敗を記録して次へ進む、試行回数 5 でエラーを出す、失敗した指示を次の起動で流し直す）を前提にした既存のテストを、新しい動きに合わせて書き直すか削除する。少なくとも、指示の受け取りの単体テストと、`compose-view-maintenance.integ.ts` の「1 回の失敗で失敗の内容が入る」「試行回数 7 の指示が再構築で処理済みになる」を確かめている箇所が当たる。ほかの結合テスト（`instruction-idempotency.integ.ts`、`clone-e2e.integ.ts`）が古い動きに頼っていないかも確かめる
  - 完了の状態: 実際の MongoDB と bare リポジトリを使った結合テストで、次を確かめられる。(a)「版 1 に更新」を 2 回失敗させてから成功させ、その間に「版 2 に更新」を発行すると、Vault の中身が版 2 になり、再起動しても版 2 のままである。(b) 成功しない `upsert` のあとに同じページの成功する `upsert` を発行すると、前者が「諦めた」になり、後者が反映され、再起動のあとも中身が変わらない。(c) `reset-all` を数回失敗させている間に発行した `upsert` は、`reset-all` が成功するまで反映されない。(d) 再試行の最中に停止を求めると停止が完了し、指示が未処理のまま残り、次の起動で処理される。あわせて、vault-manager の既存の単体テストと結合テストがすべて通る
  - _Requirements: 1.2, 1.6, 1.7, 2.4, 3.4, 5.3, 7.4_
  - _Boundary: VaultInstructionWatcher（サーバーの起動と、結合テスト用のサーバーの起動で、待ち時間の実装を渡す箇所を含む）_

- [x] 4.3 起動時に、更新の前から残っている失敗した指示を諦める
  - 流し直しの前に、「未処理で試行回数が 1 以上」の指示をまとめて諦める。1 件以上あれば、件数を error として 1 回出す
  - 起動時の流し直しのまとめのログに、諦めた件数を足す
  - 呼び出す箇所が無くなった「失敗を記録する」操作を、指示のモデルから削除する
  - 完了の状態: 結合テストで、次を確かめられる。(a) 試行回数 3 の未処理の指示と、試行回数 0 の未処理の指示を置いて起動すると、前者は反映されずに「諦めた」になり、後者は反映される。(b) `grant-change-prefix` の文書を直接置いて起動すると、その指示が「諦めた」になり、後続の指示が反映される。(c) 再試行の最中に停止して残った指示（試行回数 0）は、次の起動で諦められずに処理される
  - _Requirements: 5.1, 5.2, 5.3, 6.4_
  - _Boundary: VaultInstructionWatcher, VaultInstructionModel_

- [x] 4.4 接続のエラーのあとで、つなぎ直す
  - 接続でエラーが起きたら、エラーをログに出し、つなぎ直しを指示の列につなぐ。すでに列にあれば重ねない。停止の最中なら何もしない
  - 停止を求めていないのに接続が `close` を出した場合も、エラーと同じに扱う（接続は `error` を出さずに `close` だけで止まることがある。設計の VaultInstructionWatcher と research.md の実測を参照）。`error` と `close` が続けて届いても、つなぎ直しは 1 回だけにする
  - つなぎ直しは、古い接続を閉じ、4.2 でまとめた「接続を開く手順」を、成功するか停止を求められるまで間隔を空けて繰り返す。知らせる試行で error を出す
  - 保存した再開位置で開いた接続が、指示を 1 件も受け取らないうちに再びエラーになったら、保存した再開位置を捨てる
  - 起動のときの失敗は、これまでどおり起動の失敗として扱う
  - 完了の状態: 結合テストで、次を確かめられる。(a) 動いている接続をエラーで終わらせ、切れている間に指示を発行すると、再起動なしで、その指示と、つなぎ直しのあとに発行した指示が、発行した順に反映される。(b) 使えない再開位置を保存した状態でも、同じ結果になる。(c) つなぎ直しの前後で同じ指示が 2 回届いても、反映は 1 回である。(d) つなぎ直しを待っている最中に停止を求めると、停止が完了する
  - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7_
  - _Boundary: VaultInstructionWatcher_

- [x] 5. 統計に「諦めた」指示の件数を出す
  - 統計の応答の `stuckInstructionCount` を、諦めた指示の件数 `abandonedInstructionCount` に置き換える
  - 完了の状態: テストで、諦めた指示が 1 件あるとき、統計の応答が `abandonedInstructionCount: 1` を返し、`stuckInstructionCount` を含まないことを確かめられる
  - _Requirements: 4.2_
  - _Boundary: StorageStatsController_
  - _Depends: 1.2_

- [x] 6. 全体の確認
  - vault-manager の単体テスト・結合テスト・lint と、apps/app の Vault 関連の単体テスト・クローンの結合テスト・lint を、すべて実行する（apps/app は `env -u MONGO_URI` を付ける）
  - `@growi/core`・apps/app・vault-manager のビルドが通ることを確かめる
  - 要件 1.1〜8.6 のそれぞれについて、確かめているテストを 1 つ以上挙げられることを確かめる。挙げられない要件があれば、テストを足す
  - 実装していない Opus のサブエージェントによるレビュー（`/kiro-validate-impl`）を受ける
  - 完了の状態: 上のテスト・lint・ビルドがすべて通り、レビューの判定が GO である
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.1, 4.2, 4.3, 5.1, 5.2, 5.3, 6.1, 6.2, 6.3, 6.4, 6.5, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_

- [ ] 7. 変更を対象の spec に書き戻し、この spec を片付ける
- [ ] 7.1 `growi-vault-manager` の requirements.md と design.md を書き直す
  - design.md の「Amend target」の表のとおりに書き直す。新しい要件は末尾に足し、既存の番号は詰めない（要件 2.5 は番号を残して「削除した」と書く）
  - 本文は、変更の経緯を書かず、いまの事実だけを書く
  - 完了の状態: `growi-vault-manager` の requirements.md と design.md を読むだけで、失敗した指示の扱い・つなぎ直し・`bulk-upsert` の動き・5 つの指示の種類が分かる。`grant-change-prefix` という語が、要件 2.5 の「削除した」の記述以外に残っていない
  - _Requirements: 1.1, 2.1, 3.1, 4.1, 5.1, 6.3, 7.1, 8.1_
- [ ] 7.2 設計の理由を `growi-vault-manager` の research.md に移す
  - この spec の research.md の Design Decisions を、Decision J 以降として移す
  - 完了の状態: `growi-vault-manager` の research.md に、「諦めた」の記録の方法、試行回数を諦めるときにだけ書く理由、記録を成功するまで再試行する理由と残る制約、つなぎ直しの方法、`bulk-upsert` が版の無いページを飛ばす理由が書かれている
  - _Requirements: 2.3, 5.3, 1.5, 7.3, 8.1_
- [ ] 7.3 ほかの spec の `grant-change-prefix` の記述を直す
  - `growi-vault-gateway`（design.md）、`growi-vault`（design.md の「6 op」）、`growi-vault-resilience` と `growi-vault-reconcile`（指示の種類の列挙）
  - 完了の状態: `.kiro/specs/` を `grant-change-prefix` で検索して、7.1 の「削除した」の記述と、完了済みの spec の tasks.md（過去の作業の記録）以外に残っていない
  - _Requirements: 6.3_
- [ ] 7.4 書き直した spec の `spec.json` の `updated_at` を更新する
  - `phase` と `approvals` は変えない
  - 完了の状態: 7.1〜7.3 で書き直した spec の `updated_at` が、書き戻した日付になっている
  - _Requirements: 6.3_
- [ ] 7.5 `.kiro/specs/growi-vault-manager-failed-instructions/` を削除する
  - この spec は umbrella の roadmap.md に登録していないので、そこから消す行は無い。`.kiro/steering/` からこのディレクトリの中のファイルを名前で参照している箇所が無いことを、検索で確かめてから削除する
  - 完了の状態: ディレクトリが無く、リポジトリの中にこの spec への参照が残っていない
  - _Requirements: 6.3_

## Implementation Notes

- `apps/growi-vault-manager/src/services/vault-path-mapper.ts` は生の制御文字を含むので、grep がバイナリ扱いして一致行を出さない。検索には `git grep -a` を使う。
- apps/app の `pnpm run lint:typecheck` は、この作業ツリーでは `page-bulk-export` の生成ファイル `bulk-export.generated` が無いために 3 件の TS2307 を出す（この spec とは無関係。`pre:styles-bulk-export` が生成する）。growi-vault 配下にエラーが無いことで判断する。
- 結合テスト用の DB（worker ごと）は、実行をまたいで索引が残る。索引の宣言を確かめるテストは、DB の索引ではなく `schema.indexes()` を見る。
- `abandonedAt` に 30 日より古い日時を入れたテストデータは、MongoDB の TTL の処理（60 秒ごと）に消されることがある。テストでは直近の日時を使う。
- 指示を流し直しの対象として DB に置く結合テストは、テスト用サーバーの change stream に先に処理されないよう、`restartIntegServer` でサーバーを止めてから置く（`vault-instruction-model.integ.ts` の `withServerStopped` を参照）。
- `vault-namespace-builder.spec.ts` の `makeInstruction` は `as VaultInstructionDoc` の cast で `abandonedAt` の欠落を隠している。このファイルを触るタスクで、cast を外して `abandonedAt: null` を足す。
- `vault-namespace-builder.spec.ts` は repo の保存の処理をファイル全体で mock している。ファイルの中身を確かめるテストは、実際の bare リポジトリを一時ディレクトリに作る別の spec（`vault-namespace-builder.bulk-missing-revision.spec.ts` が手本）に書く。テストは 1 件ずつ単独で通ること（`-t` で確かめる）、一時ディレクトリを `afterAll` で消すこと。
- `withNamespaceLock` は再入できない（同じ namespace の lock を持ったまま取り直すと永久に待つ）。`NamespaceStateNotRecordedError.completeRecording()` は、lock の外（`applyInstruction` が失敗して戻ったあと）からだけ呼ぶ。
- `completeRecording()` は、ref が無くなっていた場合に普通の `Error` で失敗する（設計上は起きない。起きたら、呼び出し側が方針に従って再試行するか諦める）。書き戻しのとき、この動きを `growi-vault-manager` の design.md に書く。
- 1 件の指示を処理する手順のテストは、DB の文書の状態を確かめる必要があるので、`src/__tests__/vault-instruction-processor.integ.ts`（実際の MongoDB、`applyInstruction` だけ mock）にある。設計の File Structure Plan が挙げる `services/vault-instruction-processor.spec.ts` は作っていない（書き戻しのときに直す）。
- ログの確認は、`@growi/logger` を名前ごとに mock し、`growi:vault-manager:vault-instruction-processor` の logger だけを見る（テスト用サーバーのほかの logger も error を出すため）。
- `withServerStopped` が 2 つの結合テストに複製されている。4.2 で `src/__tests__/setup/with-server-stopped.ts` に切り出す（`integ-server.ts` には置かない。setupFile なので、モデルを先に読み込んでテストの mock より前になる）。
- タスクが名指しする保証（排他・ログ・索引・順番）は、それを外すとテストが落ちることを実装者が確かめて報告する。これまでのタスクは、ここが抜けてレビューで差し戻された。
- 反映に成功したあとの「処理済み」の記録は、停止の合図がすでに出ていても必ず 1 回は試す（進行役の判断、2026-11-30。試さないと、通常の停止のたびに同じ指示が次の起動でもう一度反映される）。「諦めた」の記録と処理前の読み直しは、停止の合図が先なら試さずに打ち切る。書き戻しのとき、この動きを `growi-vault-manager` の design.md と research.md に書く。
- `withServerStopped` の複製は 3 つになった（`vault-instruction-model.integ.ts`、`vault-instruction-processor.integ.ts`、`vault-instruction-processor.real-builder.integ.ts`）。4.2 で 1 つにまとめる。テスト用サーバーを 1 つの worker で 10 回以上起動すると `MaxListenersExceededWarning` が出る（害は無い）。
- 4.1 の実測: サーバーの時刻から接続を開けば、指示を取りこぼさない（設計の前提は成り立った）。接続は `error` を出さずに `close` だけで止まることがある。結合テストで「接続が壊れた」を作る方法は、でたらめな再開位置で開く（`error` が出る）か、`killCursors`（`close` だけが出る）。詳しくは research.md。
- 指示を書く処理が戻るより先に変更の通知が届くことがある。届くのを待つテストは、指示の識別子を書く前に決めておく（`vault-instruction-watch-start.integ.ts` が手本）。
- 共有の MongoDB に負荷の高い確認をかけない（2026-11-30 に、レビュー担当の確認スクリプトで再起動が起きた）。
- `withServerStopped` の複製は 4 つになった（`vault-instruction-watch-start.integ.ts` が増えた）。
- 起動時の流し直しは、cursor を開いたままにせず、未処理の指示の識別子を最初に全部読む（順番と条件は `drainCursor()` のまま）。流し直しの中で再試行する（1 件につき最大 60 秒、`reset-all` は無期限）ようになり、MongoDB の cursor の時間切れ（10 分）を超えうるため。未処理の件数に比例してメモリを使う。設計の「cursor で流し直す」という書き方とは違うので、書き戻しのときに design.md と research.md に書く。
- `withServerStopped` は `src/__tests__/setup/with-server-stopped.ts` にまとめた（4 つの複製を置き換え済み）。
- 指示の受け取りの結合テスト（`vault-instruction-watcher.integ.ts`）は、テスト用サーバーを止めた状態で自分の watcher を動かす。失敗は `RevisionModel.findBodyById` などの spy で起こす。「再起動」は、その watcher の `stop()` と `start()` である。
- サーバーの時刻を `ping` に戻しても落ちるテストは無い（過半数に確定した時点を使う理由は理屈の上の保証で、テストでは観測できない）。
- つなぎ直しには、設計に無かった決まりを 1 つ足した（進行役の判断、2026-11-30。design.md の VaultInstructionWatcher に追記済み）: 開いた直後に壊れる接続が続く場合に、間隔を空ける。「健全な接続」は、指示を届けたか、5 分以上つながっていた接続。書き戻しのとき、理由（間隔なしのつなぎ直しが共有の DB とログを埋める。指示の到着だけを基準にすると、編集の無い時間帯の無関係な切断が error で出なくなる）を research.md に書く。
- でたらめな再開位置で開いた接続は `close` が先に届くので、そのときの切断のログにはエラーの内容が入らない（ドライバが、閉じたあとの `error` を落とすため。受け入れた制約）。
- 再試行やつなぎ直しのループを確かめる単体テストでは、待ち時間の差し替えを `setImmediate` で 1 回ゆずる形にする（`Promise.resolve()` だと、ループの不具合がテストの失敗にならずに固まる）。
- 待ち時間の既定の実装は `retry-with-backoff.ts` の `sleepUnlessAborted` の 1 つだけ（watcher も使う）。`VaultSyncStateModel.clearResumeToken()` を足した。つなぎ直しのテストは `services/vault-instruction-watcher.reconnect.spec.ts` と `__tests__/vault-instruction-watcher.reconnect.integ.ts` にある。
- 最終レビュー（1 回目、2026-11-30）は NO-GO。指摘は 1 件: 起動時の流し直しが終わるまで HTTP と `/health` が始まらず、再試行で起動が長引くと、生存確認で落とされて再起動を繰り返す。修正済み（`start()` は未処理の指示の識別子を読んだ時点で完了し、処理は列の上で続ける。design.md の VaultInstructionWatcher に追記済み）。あわせて、使われなくなった `skippedIds` を削除し、結合テストの共通の補助関数を `src/__tests__/setup/instruction-integ-helpers.ts` にまとめた。**この修正はまだレビューを受けていない。次は `/kiro-validate-impl` をもう一度（Opus の別のサブエージェントで）実行する。**
- 最終レビューが挙げた、書き戻しで記録すること: (1) 更新後に古い版へ戻すと、諦めた指示が流し直される。(2) `/internal/storage-stats` の `stuckInstructionCount` は `abandonedInstructionCount` に変わった。(3) apps/app の初期構築の完了確認（`bootstrap-runner.ts`）は、最後の指示の `processedAt` を待つ。その指示が諦められると、5 分の時間切れまで待って「時間内に処理されなかった」と報告する（`growi-vault-resilience` の Revalidation Trigger に 1 行足す）。(4) 更新前から残る失敗した指示を諦めたときのログは件数だけ。(5) `bulk-upsert` の警告の項目名は `missingCount` / `missingRevisionIds`。(6) 流し直しの最中に届いた指示をためておく仕組みは、順番のためではなく、再開位置を保存しない決まりと流し直しの件数のために残っている。
- 設計に無かった判断のうち、ユーザーにはっきり確認を取るべきもの（最終レビューの意見）: つなぎ直しの前に間隔を空ける決まり（5 分のしきい値、連続 2〜20 回目の切断のログを debug に下げること）。 **ユーザーが 2026-12-01 に承認した。** 実装はこのままでよい。書き戻しのとき、要件 7.6 の読み方（続けて起きた切断は、1 回目と以後 20 回ごとだけを error で知らせる）とあわせて `growi-vault-manager` の requirements.md / design.md / research.md に書く。
- 共有の MongoDB は 2026-11-30 に 6 回再起動した（10:26、10:36、10:37、10:46、12:53、12:56 UTC）。原因は未特定。再起動と重なった結合テストは `MongoNetworkError` で落ちる。起動時刻は `local.startup_log` で確かめられる。
- 最終レビュー（2 回目、2026-12-01、Opus の別のサブエージェント）は GO。指摘は 0 件。1 回目の指摘の修正は、`start()` で流し直しの終わりを待つ形に戻すと単体テストが 3 件落ちることで確かめた。vault-manager の単体 377 件・結合 81 件、apps/app の Vault 関連 778 件（`clone-e2e.integ` を含む）、lint、ビルドが通った。
- 2 回目の最終レビューが挙げた、書き戻しで記録すること: (7) `growi-vault-manager` の design.md の `start(): drain → change stream subscribe` と「並行して drain する」は、いまの動き（接続を開き、更新前の失敗を諦め、未処理の指示の識別子を読んだ時点で `start()` が戻り、処理は列の上で続く）に書き直す。(8)「起動 drain 完了」のログの項目は `{ processed, abandoned, legacyFailuresAbandoned, aborted, durationMs }` になり、HTTP と `/health` が動き始めたあとに出るので、起動が終わった印には使えない。停止で打ち切られたときも `aborted: true` で出る。(9) File Structure Plan に、計画に無かったファイル（`vault-instruction-watcher.reconnect.spec.ts`、`__tests__/vault-instruction-watch-start.integ.ts`、`__tests__/vault-instruction-watcher.reconnect.integ.ts`、`__tests__/setup/with-server-stopped.ts`、`__tests__/setup/instruction-integ-helpers.ts`）を足す。
