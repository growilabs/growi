# Research & Design Decisions — growi-vault-gateway

> 本ファイルは、gateway が「利用者を特定できないリクエストを通さない」ことと、配下のページの改名を Vault にどう伝えるか（Decision 9〜18、20〜23）の選定根拠を記録する。Decision 9〜18、20〜23 の仕組みはいまは無く、growi-vault-page-placement の research.md の Decisions が置き換えた。umbrella spec の `.kiro/specs/growi-vault/research.md` がアーキテクチャ全体の選定根拠を持つ。起動時の片付けと ref の消し方は `.kiro/specs/growi-vault-manager/research.md` にある。

## Summary

- **Feature**: growi-vault-gateway（growi-vault・growi-vault-manager にまたがる設計判断を含む）
- **Key Findings**:
  - 以前の版は、認証情報のないリクエストを「利用者なし（`userId: null`）」として通し、ゲスト閲覧を許可したサイトでは public のページだけのビューを配っていた。このビューは全ゲストで 1 本の ref を共有し、履歴を持つため、権限を絞ったページや削除したページの内容がクローンで取り出せた。
  - 「利用者なし」は `userId: null` という 1 つの値で、middleware・namespace の計算・RPC・ビューの合成の 4 層を通っていた。入口で拒否し、型を `userId: string` にすると、この分岐はどの層にも要らない。
  - ゲストの可否は、標準の `loginRequiredFactory` に任せてある。第 2 引数を `false` にするだけで、ゲスト閲覧の設定によらず拒否になる。

---

## Research Log

### 漏れの経路

- **Context**: ゲストのクローンで、権限を絞ったページや削除したページの内容が取り出せた。
- **Findings**:
  - ビューの合成（`vault-view-composer.ts`）は、合成するたびに、前回のビューの commit を親にする。
  - ゲスト用のビュー（`anonymous-view`）はすべてのゲストで 1 本なので、その履歴には、過去のどの時点の public の内容も残る。
  - clone は履歴ごと受け取るので、新しくクローンしたゲストは、今は public でない内容も受け取る。
  - ログインユーザーのビューは 1 人に 1 本で、ビューは本人が clone / fetch したときにだけ合成される。履歴に入るのは、本人がその時点で受け取った内容だけである。
- **Implications**: 問題は「ビューを複数の相手が共有すること」と「ビューが履歴を持つこと」の組み合わせで起きる。どちらかをなくせば止まる。

### 認証の前段に session と passport が走る

- **Context**: `/vault.git` の route には express-session と passport が先に走る。
- **Findings**: セッション cookie が付いたリクエストでは、credential adapter（`vault-pat-auth.ts`）に着く前に、passport が `req.user` をセッションの利用者で埋めることがある。
- **Implications**: credential adapter が `req.user` に手を付けずに後段へ流すと、PAT が無い要求も無効な PAT の要求も、cookie の利用者として通ってしまう。Decision 5 と Decision 19 の前提になる。

### 改名中の編集で旧パスにファイルが残る仕組み

- **現在**: ここに書いた仕組み（フォルダごとの移動 `rename-prefix`）はいまは無い。growi-vault-page-placement の research.md の Decision P4 が置き換えた。

- **Context**: 要件 4.9〜4.24。
- **Sources Consulted**: `vault-descendants-rename-handler.ts`、`vault-dispatcher.ts`、`PageService.renameDescendantsWithStream` / `renameSubOperation`。
- **Findings**: DB の書き換えは 100 件ずつのバッチ、Vault のフォルダの移動（`rename-prefix`）は namespace ごとに最初のバッチで 1 回（Decision 9）。改名中は「DB で移ったページ」と「まだのページ」が混ざり、まだのページの編集は旧パスで Vault に書かれる。
- **Implications**: 「移ったか」を推し量るのではなく、改名が走っているあいだは範囲内の反映を書かず、終わってから DB の状態で書けば、移ったかどうかを区別しなくてよい。

### 「改名中に変更されたページ」を後から DB で見分けられない

- **現在**: 変更の時点で記録に残す仕組みはいまは無い。growi-vault-page-placement の research.md の Decision P4・P13 が置き換えた。

- **Findings**:
  - 権限だけの変更（`updateGrant` → `updatePage(page, null, …)`）は版を作らず `page.save()` だけを行い、`canOperate` の判定も通らないので、改名中でも行える。
  - 改名そのものも配下のページの更新日時を新しくする（「メタデータを保持」を選ばない場合）。
  - ページの `updatedAt` は作成時の既定値だけで、保存しても自動では新しくならない（`timestamps.updatedAt: false`）。
  - 保存のイベントが持つ `page.path` は要求の最初に読んだ文書の値で、そのあいだに改名が進んでいても古いままである。
- **Implications**: 版の作成時刻でも更新日時でも、改名中に変更されたページは正確に見分けられない。変更の時点で記録に残す必要がある（Decision 10）。

### 改名の記録の寿命と再開

- **現在**: Vault がこの記録を読む仕組み（`changedPageIds`、起動時の期限のそろえ、`renameFinished`）はいまは無い。growi-vault-page-placement の research.md の Decision P13 が置き換えた。

- **Sources Consulted**: `PageOperationService.init` / `afterExpressServerReady` / `autoUpdateExpiryDate`、`PageOperation.extendExpiryDate`、`PageService.resumeRenameSubOperation` / `renameSubOperation`。
- **Findings**:
  - 改名の記録（`pageoperations` の文書）は `actionStage: Main` で作られ、`renamePage` が改名されたページ自身を移した後に `actionStage: Sub` へ進む。`renameSubOperation` が配下のページを移し終えた最後に `PageOperation.findByIdAndDelete(pageOpId)` により消える。消す時の戻り値で中身を受け取れる。
  - `renameSubOperation` の処理中は `unprocessableExpiryDate` が 5 秒ごとに「今から 10 秒後」へ延長される。期限が未来にある記録が処理中の改名である（`isProcessable()` はその否定で、記録の期限が過ぎていて再開してよいかを返す）。
  - 起動時、`init()` は `actionStage: Main` の記録を消し、`afterExpressServerReady()`（サーバーが要求を受け付け始めた後の処理）が `actionStage: Sub` の記録を同じ記録のまま再開する。再開は `isProcessable()`（期限が過ぎている）でなければ拒否される。
- **Implications**: 起動時に期限を未来へ延ばすことはできない。記録に「この改名の最中に変更されたページ」を載せれば、再起動しても同じ記録を再開したプロセスが読める。

### vault-manager の指示の処理順

- **現在**: `rename-prefix` はいまは無く、指示の処理順も変わった（失敗した指示は列の最後へ積み直す）。growi-vault-page-placement の research.md の Decision P4・P5 が置き換えた。

- **Sources Consulted**: `apps/growi-vault-manager/src/services/vault-namespace-builder.ts` の `applyRenamePrefix`、growi-vault-manager の requirements.md の要件 2.4・2.7。
- **Findings**:
  - vault-manager は `vault_instructions` を挿入された順に処理する（change stream）。`rename-prefix` は移動先がすでにあれば `mergeTrees` で合成し、同名ファイルは移動先側を残す。自分の配下への改名では、移動元ごと取り外して載せ直すので、移動先に先に書いたファイルも一段深く運ばれる。改名の終了の知らせは、全バッチの処理と件数の更新の後に出るので、改名の終了時の書き込みはフォルダの移動の後に処理される（vault-manager を使う結合テスト `clone-e2e.integ.ts` で確認）。
  - `rename-prefix` は、移動元のディレクトリが無ければ tree を変えない（commit は 1 つ作る）。そのため、旧パスと新パスが入れ子でない改名では、同じ指示を 2 回当てても結果は変わらない。
  - 入れ子の改名は、どちらの向きでも 2 回当てると壊れる。`/a` → `/a/b` は、2 回目に旧フォルダがまだあるので、ディレクトリがもう一段入れ子になる。`/a/b` → `/a` は、1 回目で旧フォルダ `a/b/` がまた現れ（`a/b/b/x` が `a/b/x` に移る）、2 回目でさらに `a/x` へ動く。
- **Implications**: 中断した改名を再開するとき、入れ子でなければ、中断の前にその namespace のフォルダが動いていても、もう一度 `rename-prefix` を当ててよい（Decision 9、Decision 20）。ただしこれは、中断から再開までのあいだに、改名と関係のないページが旧パスの配下に現れないことを前提にしている。現れると、再開の `rename-prefix` がそのファイルまで新パスへ運ぶ。今は `PageOperationService.canOperate` が、残っている改名の記録（期限切れを含む）の旧パス・新パスの配下での作成・改名・削除・複製を断るので成り立つ。

### 改名の再開で、旧パスに書かれた新しい内容が消える場面

- **現在**: ここに書いた仕組みはいまは無い。growi-vault-page-placement の research.md の Decision P4 が置き換えた。

- **Context**: 中断した改名の再開を、フォルダの移動（`rename-prefix`）だけで反映できるか。
- **Sources Consulted**: 要件 4.12（止まった改名は保留しない）、`vault-dispatcher.ts`、`rename-gate.ts`。
- **Findings**: 改名が止まったとみなされると、範囲のページの変更は DB のパス（まだ動いていないページなら旧パス）へすぐ書かれる。中断の前にその namespace のフォルダが動いていれば、新パスには中断の前の内容のファイルがある。再開の `rename-prefix` は合成で移動先のファイルを残すので、旧パスに書かれた新しい内容は消える。
- **Implications**: フォルダの移動に加えて、再開で動いたページの最新の内容を新パスへまとめて書き直す（`bulk-upsert`）。書き直しと `rename-prefix` は、どちらが先に処理されても結果が同じになる（書き直しが先なら、合成で移動先の最新のファイルが残る。後なら上書きする）。

---

## Design Decisions

### Decision 1: 認証情報のないクローンを受け付けない（共有のビューを残して履歴だけを断つ方法は採らない）

- **Alternatives Considered**:
  1. 認証情報のないクローンを受け付けない
  2. ゲスト用のビューだけ、毎回親なしの commit にする
- **Selected Approach**: 1。
- **Rationale**: 2 は、クローン済みのゲストの `git pull` が「無関係な履歴」として失敗するようになる。また、利用者を特定できない相手に内容を配る経路が残り、将来ビューの持ち方を変えたときに同じ種類の漏れを作りうる。1 は経路そのものをなくす。
- **Trade-offs**: ゲスト閲覧を許可しているサイトでも、クローンには PAT（つまりアカウント）が必要になる。

### Decision 2: 入口で拒否し、その先の型から `null` を消す

- **Alternatives Considered**:
  1. middleware の引数だけを変え、`userId: string | null` の型は残す
  2. 型を `string` にして、`null` の分岐をすべて消す
- **Selected Approach**: 2。
- **Rationale**: 1 では、`null` を受け取れる関数が残る。middleware の並びを変えたり、別の呼び出し元を足したりしたときに、利用者なしの経路が黙って復活しうる。2 は、その経路を型検査で止める（`.claude/rules/coding-style.md` の「Make Invalid States Unrepresentable」）。
- **Trade-offs**: `@growi/core` の型が変わるので、changeset が要る。

### Decision 3: 既存のゲスト用ビューは vault-manager の起動時に消す

選択肢と理由は `.kiro/specs/growi-vault-manager/research.md` の「Decision F: ゲスト用ビューの片付けは vault-manager の起動時に行う」に記録してある（片付けを動かすのが vault-manager のため）。

### Decision 4: 片付けが失敗しても、vault-manager は起動を続ける

理由は同じく `.kiro/specs/growi-vault-manager/research.md` の「Decision G: 片付けが失敗しても起動を続ける」に記録してある。gateway がゲストを通さないことが、この判断の前提である。

### Decision 5: 無効な認証情報の早期拒否は credential adapter に残す

- **Context**: PAT が無いリクエストの 401 は `loginRequiredFactory(crowi, false, …)` が返す。では、無効な認証情報のリクエストも後段に流して同じ所で拒否できるのか。
- **Alternatives Considered**:
  1. 無効な PAT のときは credential adapter が、その場で 401 を返して終わる（`next()` を呼ばない）
  2. 無効な PAT は `req.user` を設定せずに後段へ流し、`loginRequiredFactory` に拒否させる
- **Selected Approach**: 1。
- **Rationale**: 2 でも、adapter が `req.user` を空にしてから流せば、cookie の利用者は残らない（Decision 19 で PAT が無い要求に行っているのと同じ）。それでも 1 を選ぶのは、提示された資格情報が無効だと分かった時点で要求を終わらせれば、後段にどの middleware が並ぶかに頼らずに断れるからである。`req.user` を空にし忘れる、後段の構成が変わる、といった誤りがあっても、無効な PAT が通ることはない。
- **Trade-offs**: 拒否の経路が複数（無効な認証情報、`loginRequiredFactory` の代替応答、handler が利用者を見つけられなかった場合）になる。

### Decision 6: 401 の応答と `VAULT_AUTH_FAILURE` の監査記録は 1 か所で組み立てる

- **Alternatives Considered**:
  1. 拒否する各地点で、401 の応答と監査記録を個別に書く
  2. `createVaultAuthChallenge`（`vault-auth-challenge.ts`）で一度だけ組み立て、各地点が呼ぶ
- **Selected Approach**: 2。無効な認証情報、`loginRequiredFactory(crowi, false, …)` の代替応答、handler が利用者を見つけられなかった場合の 3 地点が同じ関数を使う。
- **Rationale**: 応答（`401` と `WWW-Authenticate: Basic realm="GROWI Vault"`、本文なし）と監査記録（総当たりの検知に使う）が、どの拒否経路でも同じになることを構造で保つ。経路ごとに書くと、片方の経路だけ監査記録が欠けるなどの差が出やすい。

### Decision 7: 検証は「ゲストを通さないこと」を直接確かめ、閲覧設定の組み合わせは試験しない

- **Context**: ゲスト閲覧の設定（`security:wikiMode`・`restrictGuestMode` など）の組み合わせごとに試験を書くか。
- **Selected Approach**: 設定を変えた試験は書かない。gateway の単体試験で、「ゲストが閲覧できるサイトで、認証情報のないリクエストが、gateway の初期化が終わっていない間でも 401 になる」ことを確かめる。通してしまうと、初期化待ちの 503 になるので、拒否が先に行われていることが分かる。
- **Rationale**: ゲストを一切通さないので、これらの設定は読まれない。設定を変える試験は、読まれない値を動かすだけで何も検証しない。

### Decision 8: 認可は標準の middleware に任せ、gateway で判定し直さない（要件 11）

- **Context**: git smart HTTP は、認証情報の渡し方（HTTP Basic の password に PAT を入れる）がブラウザと違う。この違いに合わせるために、認可の判定まで gateway の中に書き直すか。
- **Alternatives Considered**:
  1. gateway の中で、資格情報の有無やゲスト閲覧の設定を見て、通すかどうかを決める
  2. 資格情報の渡し方の違いだけを credential adapter で吸収し、通すかどうかは `loginRequiredFactory` に任せる
- **Selected Approach**: 2。
- **Rationale**: 1 は GROWI 本体の判定と食い違う。実際に、adapter が「Authorization ヘッダーが無ければ public だけを返す」と自分で決めていた実装では、`security:restrictGuestMode='Deny'` のサイトでも、認証情報のない clone が public のページを受け取れた。判定を標準の middleware に任せれば、GROWI 本体の判定の変更が、gateway のコードを変えずに clone にも及ぶ。
- **Trade-offs**: 標準の middleware の振る舞い（`/login` へのリダイレクトなど）が git に合わない所は、`fallback` と credential adapter で個別に置き換える（要件 11.2）。

### Decision 9: descendants の改名は、namespace が初めて現れたバッチで `rename-prefix` を 1 件だけ出す（要件 4.4、4.8）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4 が置き換えた。

- **Context**: 親ページを改名すると、GROWI は descendants を 100 件ずつのバッチで改名し、バッチごとに `updateMany` を発行する。Vault は、descendants のファイルを新しいパスへ移す必要がある。
- **Findings**:
  - v5 のページツリーでは、改名は操作ユーザーの権限に関係なく、ツリー上の descendants をすべて動かす。Vault から見ると、これは namespace ごとのディレクトリの改名と同じである。
  - v4 互換の処理は、操作ユーザーが編集できる descendants だけを改名する。ディレクトリごと動かすと、改名されなかったページまで動く。
  - 入れ子の改名（新パスが旧パスの配下にある、または旧パスが新パスの配下にある）の `rename-prefix` は、2 回当てると壊れる。`/a` → `/a/b` ではディレクトリがもう一段入れ子になり、`/a/b` → `/a` では移し終えたファイルがもう一度動く。入れ子でない改名では、2 回当てても結果は変わらない（Research Log「vault-manager の指示の処理順」）。
  - ある namespace に属する descendants が、最初のバッチに含まれるとは限らない。
  - 中断した v5 の改名を再開すると、page service は descendants を最初からたどり直し、新しい `operation` を作る。中断の前に、すでに `rename-prefix` を出した namespace がありうる。
- **Alternatives Considered**:
  1. バッチごとに、そのバッチの namespace へ `rename-prefix` を出す
  2. 最後のバッチの後で、まとめて出す
  3. namespace が初めて現れたバッチで 1 件だけ出し、同じ改名の後続のバッチでは出さない
  4. descendants を 1 ページずつ、旧パスの `remove` と新パスの `upsert` で移す
- **Selected Approach**: v5 は 3、v4 は 4。中断した v5 の改名の再開は、入れ子でなければ 3 を再開ごとに行い（1 回の再開につき namespace ごとに 1 件）、再開で動いたページの最新の内容を新パスへまとめて書き直す（Decision 20）。入れ子なら 4。同じ改名に属するバッチかどうかは、page service が改名 1 回ごと（再開では再開 1 回ごと）に作って全バッチの event に付けるオブジェクト（`operation`）が同じかどうかで見分ける。どの形で移すかは、event の `scope`（v5 の `subtree`、v5 の再開の `resumed-subtree`、v4 の `listed-pages`）と、再開では旧パスと新パスが入れ子かどうかで決まる（Decision 21）。再開では、page service はすでに新しいパスにある descendants を event に載せない（要件 4.8）。3 で `rename-prefix` の書き込みがやり直しても失敗した namespace は、入れ子でない改名なら、失敗が分かった後に届く、その namespace のページを持つバッチでもう一度出す。入れ子の改名では出し直さない。
- **Rationale**: 1 は、自分の配下への改名でディレクトリを二重に入れ子にする。2 は、改名の途中で旧パスの下に作られたページまで動かし、改名済みのページの削除とも食い違う。4 は正しいが、descendants の数だけ指示と commit が要り、途中の状態が clone に見える。3 は、指示の数が namespace の数で済み、ディレクトリの移動が 1 つの commit で終わる。再開で 3 を使うと、中断の前に出した `rename-prefix` にもう一度重なる。どの namespace が中断の前に動いたかは、確かには分からない（Vault のハンドラのメモリ上の記録はプロセスとともに消え、`vault_instructions` の処理済みの指示も 24 時間で消える。Decision 20 の 1）。入れ子でない改名では、重なっても結果は変わらないので 3 を使える。入れ子の改名では、`/a` → `/a/b` ならディレクトリが二重に入れ子になり、`/a/b` → `/a` なら移し終えたファイルがもう一度動くので、4 を使う。4 は、中断の前に動いたかどうかに関係なく、残りの descendants を新しい位置に置く。空ページは Vault にファイルが無いので移さない。空ページの旧パスは、そのページへ改名したページ自身のパスと同じになりうるので、`remove` を出すとそのファイルを消してしまう。書き込みに失敗した `rename-prefix` を出し直さないと、旧フォルダが残る。再開の改名では、新パスへの書き直しは続くので、同じページが旧パスと新パスの両方に見える。出し直すのを入れ子でない改名に限るのは、書き込みが失敗と返っても指示が入っていることがあり、入れ子の改名では 2 回当てると壊れるからである。dispatcher は 1 回目の書き込みに失敗すると、入れ子かどうかに関係なく同じ指示をもう 1 回書くので、入れ子の改名でも 2 回当たることはありうる。ハンドラは、それより多くは出し直さない。
- **Trade-offs**: ページツリーに載っていない未変換のページが、改名されたページと同じ namespace の旧パスの下にあると、ファイルだけが移動する。v4 と、入れ子の改名の再開では、指示の数が（残りの）descendants の数に比例する（1,000 ページで指示 2,000 件・32 秒前後。Decision 20）。入れ子の改名の再開で、まだ動いていないページの旧パスが、中断の前に動いた別のページの新しいパスと同じだと、`remove` がそのページのファイルを消す（自分の配下への改名で、改名先の下にもとからページがあった場合に限られる）。防ぐには、ほかのページがいるパスのファイルを消さない `remove` が要るので、ここでは扱わない。入れ子でない改名の再開は、中断から再開までのあいだに、改名と関係のないページが旧パスの配下に現れないことを前提にする（Research Log「vault-manager の指示の処理順」）。`rename-prefix` の書き込みに失敗した namespace を出し直すのは、失敗が分かった後に、その namespace のページを持つバッチが届いたときだけである。page service は `updateMany` の購読の処理を待たずに次のバッチへ進むので、失敗が分かる前に届いたバッチでは出し直さない。失敗が分かった後にその namespace のページを持つバッチが届かなかったときと、入れ子の改名で失敗したときは、旧フォルダが残る。

### Decision 10: 改名の範囲の変更は、変更の時点で改名の記録に残し、すべての書き手が通る共通の入口（RenameGate）で書き込みを見送る（要件 4.9〜4.24）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4・P13 が置き換えた。

- **Context**: Decision 9 の 3 では、ある namespace の `rename-prefix` を出した後も、改名がまだ届いていない descendants は DB では旧パスにある。その間にそのページが編集されると、旧パスにファイルが残る。改名の処理中も、改名・削除・複製は `canOperate` で拒否されるが、編集と権限の変更は拒否されない。
- **Alternatives Considered**:
  1. dispatcher のメモリ上に「どの namespace を移したか」「どのページを移したか」を記録し、改名が終わるまで書き込み先のパスを新パスに書き換える
  2. 改名の終了時に「改名の開始より後に作られた版」を持つページを探して書く
  3. 改名の終了時に「更新日時が改名の開始より後」のページを探して書く
  4. 改名中は配下の編集を止める（`canOperate` に編集も加える）
  5. 自分の配下への改名（`/a` → `/a/b`）を禁止する
  6. 範囲内の変更があった時点で、改名の記録にページ ID を残し、書き込みを見送る。改名の終了時に DB から読み直して書く
- **Selected Approach**: 6。dispatcher の作成・更新・権限変更、ずれ検出、手動の再同期、改名の終了時の書き込みは、どれも書く前に RenameGate を通る。RenameGate は DB にあるページのパスを読み、そのパスを範囲に含む走っている改名の記録へページ ID を足す。足せたら書かず、足せなかったら読んだパスで書く。改名の処理そのものが出す指示（`rename-prefix`、改名されたページ自身の移動、改名の再開での最新の内容の書き直しと 1 件ずつの移動）は RenameGate を通さない（要件 4.16）。
- **Rationale**: 1 は、メモリ上の写しが別の時刻・別の単位で作られるので、必ず実体とずれる隙間がある（書き込みの失敗、改名が先に終わる場合、DB の書き換えから通知までの一瞬）。実際にこの方式は直すたびに新しい隙間が見つかって収束しなかった。自分の配下への改名では、パスだけでは移ったかを見分けられず、特別扱いも要る。2 は権限だけの変更を拾えない。3 は、改名そのものが更新日時を新しくし、権限だけの変更は更新日時を変えない（Research Log「『改名中に変更されたページ』を後から DB で見分けられない」）。4 は利用者の保存を止める。5 は本体の機能を削る。6 は起きた事実をその場で残すので推し量りが無く、ページが移ったかどうかを区別しなくてよいので、自分の配下への改名も同じ規則で扱える。確認と記録を 1 回の更新で行うので、そのあいだに改名が終わる隙間も無い。書き手が 1 つの入口を通るので、ずれ検出と再同期だけ別の規則になることもない。改名の再開での書き直しを RenameGate に通すと、再開している改名の範囲にあるので必ず保留になり、改名が終わるまで遅れる。通さずに書くときに、書く版と namespace をバッチを読んだときのページで決めると、古くなりうる。バッチを読んだ後に保存された版は、RenameGate が保留し、改名の終了後に書く（要件 4.18）。しかし、その `upsert` が書き直しより先に coalesce 待ちに入っていると、書き直しはそれを捨てて、古い版を書く。権限は、終了後の反映では直らない。終了後の反映は、ページがいま属する namespace に `upsert` を書くだけで、どの namespace からも取り除かないからである。そのため、改名の処理が書く版と namespace は、書き込みの時点で DB から読み直したページで決める（Decision 22）。止まった改名の再開でも、範囲内の変更を最初のバッチから保留するように、再開は descendants を動かす前に記録の期限を延ばす（Decision 13）。
- **Trade-offs**: 改名中の編集の Vault への反映は、改名が終わるまで遅れる。dispatcher では、書くたびに DB の問い合わせが増える（ページのパスの読み取りと読み直し、改名の記録の検索と追記。1 件ずつの `admit` で約 0.84 ミリ秒/件）。改名の再開での書き直しは、版と権限を書き込みの時点で読み直して書く（Decision 22）。

### Decision 11: 判定と書き込みには、イベントのパスではなく DB のパスを使い、保留にならなければ読み直す（要件 4.15）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4 と、growi-vault-page-placement の要件 2.1・2.4 が置き換えた。

- **Context**: 保存のイベントが持つ `page.path` は要求の最初に読んだ値で、古いことがある。また、RenameGate が DB からパスを読んでから追記を試みるまでのあいだに、改名がそのページを移し、記録を消して終わることがある。
- **Selected Approach**: RenameGate がページの `path` を DB から読み、そのパスで判定し、そのパスを書き手に返す。保留にならなかったときは返す前にパスを読み直し、変わっていれば判定をやり直す（判定は最大 3 回）。`admitMany` も、保留にならなかったページを読み直し、パスが変わったページだけを 1 件ずつ判定し直す。
- **Rationale**: 改名の記録は配下をすべて DB で移し終えてから消えるので、保留にならなかったと分かった後に読んだパスは、改名の前か後の正しいパスである。読み直さないと、最初に読んだ旧パスで書いてしまう。回数に上限を設けるのは、改名が次々に同じページを動かす場合でも判定が終わるようにするためで、上限に達したら最後に読んだパスで書く。

### Decision 12: 保留の記録の置き場所は、新しいコレクションではなく改名の記録そのもの

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P13 が置き換えた。

- **Alternatives Considered**:
  1. 新しいコレクションに、保留したページを書く
  2. `pageoperations` の文書に欄 `changedPageIds` を足す
- **Selected Approach**: 2。
- **Rationale**: 記録の寿命が改名の寿命と同じになるので、片付けが要らず、「改名は終わったのに記録が残る」「記録が消えたのに改名が残る」というずれが構造的に起きない。再開される改名は同じ文書を使い続けるので、再起動しても読める。1 は、片付けと、取り残された行を消す仕組みが要る。
- **Trade-offs**: 本体のモデルを変える。欄は Vault 専用の名前にせず「この操作の最中に変更されたページ」という一般的な意味にする。

### Decision 13: 「走っている改名」は `actionStage: Sub` の記録で、期限切れが猶予以内のもの。起動時に、期限が過ぎた記録の期限を「今」にそろえ、改名の再開は descendants を動かす前に期限を 1 回延ばす（要件 4.11〜4.13、4.27）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4・P13 が置き換えた。

- **Context**: 3 つの隙間がある。(a) 再起動の後、記録の期限はすでに過ぎており、再開は要求の受け付けの後に始まるので、そのあいだ範囲内の変更が保留されず、まだ移っていないページの編集が旧パスに書かれる（権限の変更で外れた namespace からの取り除きは、保留とは別に、止まった改名でも前後のパスに出す。Decision 16）。(b) `actionStage: Main` の記録は失敗時や起動時に消され、`renameFinished` が出ないので、`actionStage: Main` の記録に保留した変更が書かれないまま残る。(c) 再開が始まってからも、期限の自動延長（`autoUpdateExpiryDate`）は 5 秒ごとで、最初の延長は 5 秒後である。止まった改名（期限切れが猶予を超えた記録）を、API から、または起動から猶予を超えた後に再開すると、その 5 秒のあいだ RenameGate は改名を止まったとみなし、範囲内の変更を DB のパスへすぐ書く。まだ動いていないページの旧パスへの `upsert` が、すでに出た `rename-prefix` の後に処理されると、旧フォルダが作り直される。入れ子でない改名の再開では、旧パスを片付けるのは namespace ごとに 1 回の `rename-prefix` だけなので、このファイルを消す指示はどこからも出ない（1 件ずつの移動なら、ページごとに旧パスの `remove` を出すので消える）。1,000 ページほどの再開は 5 秒以内に終わりうる。
- **Alternatives Considered**:
  1. 起動時に期限を未来へ延ばす
  2. 起動時に期限を「今」にそろえ、期限切れでも猶予以内なら走っているとみなす
  3. 期限を見ず、`actionStage: Sub` の記録があれば走っているとみなす
  4. （(c) について）再開の始めに、期限を 1 回延ばす
  5. （(c) について）書き直しのとき、旧パスの `remove` もページごとに出す
  6. （(c) について）受け入れて、既知の食い違いとして残す
- **Selected Approach**: (a)(b) には 2。`actionStage: Main` の記録は含めない。猶予（`RENAME_STUCK_GRACE_MS`）は 10 分。期限を「今」にするのは、期限がすでに過ぎた記録だけに限る。(c) には 4。`resumeRenameSubOperation` で、`isProcessable()` の確認の後、`renameSubOperation` を呼ぶ前に `PageOperation.extendExpiryDate` を呼ぶ。延長に失敗しても、WARN ログを残して再開を続ける。
- **Rationale**: 1 は `resumeRenameSubOperation` の `isProcessable()` を偽にし、再開を拒否させる。3 は、再開に失敗して残り続ける記録の範囲で、反映が永久に止まる。2 は、起動から再開までを猶予で覆い、再開も拒否されず、止まった記録は猶予の後に「止まった」と分かる。`actionStage: Main` のあいだはまだ `rename-prefix` が出ないので、旧パスに書いたものは後のフォルダの移動で運ばれ、保留は要らない。期限が未来の記録を変えないのは、期限が、同じ改名を 2 か所で同時に処理しないための印でもあり、別のプロセスがまだ処理している改名の期限を戻すと二重に処理しうるからである。4 は、再開の処理の中で期限を 1 回延ばすだけで、RenameGate が再開の最初のバッチから改名を走っているとみなす。延ばすのは `isProcessable()` の確認の後なので、1 と違って再開は拒否されない。延長の失敗で再開を止めないのは、起動時の再開（`executeAllRenameOperationBySystem`）が記録を 1 件ずつ順に再開するので、1 件の失敗で残りの改名の再開まで止まるからである。5 は、Decision 20 で選んだ形と比べて、指示が descendants の数に比例する。6 は、自動では直らない食い違いを残す。
- **Trade-offs**: 猶予は時間の定数である。起動から再開までが 10 分を超える環境では、記録が止まったとみなされ、そのあいだに変わった、まだ移っていないページは旧パスに書かれうる。再開が始まった後の変更は、4 の延長で保留される。旧パスに書かれたものは、入れ子でない改名では、再開のフォルダの移動が旧パスを片付け、最新の内容の書き直しが新パスに編集後の内容を置く（page service の知らせを再現して本物の vault-manager に反映させる結合テスト `rename-resume.integ.ts` で確認）。入れ子の改名では、再開の 1 件ずつの移動が旧パスの `remove` と、書き込みの時点の版での新パスの `upsert` を出すので回収される見込みだが、確かめていない。起動時の再開では `init()` が期限を「今」にそろえているので、4 の延長で扱いは変わらない。延長に失敗したときに影響があるのは、期限切れが猶予を超えた記録を再開する場合（画面からの再開など）だけで、最初の自動延長までの 5 秒ほど、RenameGate はその改名を止まったとみなす（延長しないときと同じ）。起動時の再開では `init()` が期限を「今」にそろえているので、延長に失敗しても扱いは変わらない。

### Decision 14: 止まった改名に残った保留は、ずれ検出が引き取り、書けたものだけを記録から外す（要件 4.23）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4・P11 が置き換えた。

- **Context**: 権限だけの変更は更新日時を変えないので、止まった改名に保留されたままだと、ずれ検出の watermark からも見つからず、どこからも書かれない。
- **Alternatives Considered**:
  1. 読み出すときに記録から外す
  2. 読み出した後、書けたページと書くものが無いページだけを、読み出した記録のうちまだ止まっているものから外す
- **Selected Approach**: 2。書くものが無いページは、DB に無いページ、版の無いページ、新しく走っている改名が保留したページである。版の無いページは、版が付くときに `pushRevision` が更新日時を変えるので、後で watermark から拾われる。新しく走っている改名が保留したページは、その改名の終了時に書かれる。
- **Rationale**: 1 は、書き込みに失敗したときに保留が失われる。外す先を「読み出した記録のうち、まだ止まっているもの」に限るのは、読み出した後に再開された改名は終わったときに自分の保留を書く必要があり、読み出した後に止まった記録は読み出した後の変更を保留しているかもしれないからである。読み出した後、外す前に再開された改名が終わると、同じページを二度書くことがあるが、結果は同じなので害は無い。

### Decision 15: 改名の終了は、記録を消した後に、消した記録の中身を付けて知らせる（要件 4.18、4.22）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P13 が置き換えた。

- **Selected Approach**: `renameSubOperation` の最後で記録を消し（`findByIdAndDelete` の戻り値で中身を受け取る）、その後に `renameFinished` を、保留したページ ID と旧パス・新パスを付けて発行する。
- **Rationale**: 記録が残っているあいだに書くと、RenameGate で「走っている」と判定されて保留に戻る。再開された改名も同じ `renameSubOperation` を通るので、同じ経路で扱える。

### Decision 16: 外れた namespace からの取り除きは、変更の時点で、イベントのパスと DB のパスを改名の前後に読み替えたすべてのパスに出す（要件 4.20）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4 と、growi-vault-page-placement の要件 2.2・2.6 が置き換えた。

- **Context**: 改名の終了時には「改名中にどの namespace から外れたか」は DB から分からない（権限の変更前の状態は残っていない）。また、止まった改名（要件 4.12）の範囲では反映を保留しないので、RenameGate は `write` と DB のパスを返す。しかし止まった改名はフォルダをすでに移していることがあり、ファイルは DB のパスの反対側にもありうる。さらに、保存のイベントが持つパス（権限が変わったときにページがあったパス）と、処理の時点の DB のパスは食い違いうる。権限の保存から処理までのあいだにページが改名されたかゴミ箱へ移されると、その改名やゴミ箱への移動の処理は、変更後の権限で求めた namespace からしか元のパスを取り除かない。外れた namespace の元のパスのファイルは、権限の変更の処理が取り除くしかない。
- **Selected Approach**: 権限の変更で外れた namespace への `remove` は保留せず、その時点で、イベントのパスと DB のパスの 2 つと、それぞれを範囲に含む改名の前後に読み替えたパス（`pathsAcrossRenames`）のすべてに出す。改名は、ページを保留した走っている改名と、`renamesInProgress` が期限を見ずに読む `actionStage: Sub` の記録（走っているものと止まったもの）のすべてで、範囲に含むかの判定は `pathsAcrossRenames` が行う。`renamesInProgress` は `admit` の前に読む。ページが DB に無い（`gone`）ときは、イベントのパスとその読み替えに出す。`renamesInProgress` の読み取りに失敗したら、WARN ログを残し、改名が無いものとしてイベントのパスと DB のパスにだけ出す。存在しないファイルへの `remove` は空振りで終わる。
- **Rationale**: 取り除きがフォルダの移動より前に書かれれば旧パスのファイルが消え、後に書かれれば新パスのファイルが消える。どちらの順でも取り除ける。止まった改名を候補に入れるのは、保留の結果（`held` の改名）には現れないが、フォルダはすでに移っていることがあるからである。前後の両方向に読み替えるのは、DB とフォルダのどちらが先に動いたかが決まっていないからである。DB のパスが旧パスでも、フォルダの移動が先に済んでいればファイルは新パスにある。DB のパスが新パスでも、フォルダが動いていないことがある（バッチの DB 更新の後、`updateMany` の知らせを処理する前に止まった場合や、`rename-prefix` の書き込みの失敗が捨てられた場合）。`admit` の前に読むのは、2 つの読み取りのあいだにページを動かして終わった改名も候補に残すためである（後に読むと、その改名の記録はもう消えている）。改名の記録を範囲で絞らずにすべて読むのは、DB のパスが `admit` の後でないと分からず、DB のパスで絞った読み取りを `admit` の前に置けないからである。DB のパスだけが改名の範囲にある場合（権限の変更の後に、ページが改名の範囲へ移された場合）も、これで前後に読み替えられる。範囲に含まない改名は `pathsAcrossRenames` が読み替えに使わないので、絞らなくても結果は変わらない。イベントのパスにも出すのは、Context のとおり、処理までのあいだにページが改名されたかゴミ箱へ移されていると、外れた namespace に元のパスのファイルが残るからである。ページが DB に無いときも改名の前後に読み替えるのは、削除と同じく、フォルダがすでに移っていることがあるからである。読み取りに失敗したときは、改名の範囲が分からないので、イベントのパスと DB のパスのほかに取り除くべきパスも分からない。その 2 つでの取り除きが出せる最大であり、イベントごと諦めると、それまで失う。
- **Trade-offs**: vault-manager の `remove` はパスだけを見て消す。新パスが旧パスの祖先になる改名（`/a/b` → `/a`）と自分の配下への改名（`/a` → `/a/b`）では、読み替えたパスの候補に、まだ移っていない別のページのパス（例: `/a/b/x` に対する `/a/b/b/x`）が入りうるので、同じ namespace にいる別のページのファイルが消えうる。パスだけでは区別できない。候補には止まった改名も入るので、これが起きうるのは、改名が走っているあいだだけでなく、止まった記録が残っているあいだ全体である。止まった記録は、再開（次の起動での自動の再開か、利用者が画面から行う再開）が成功するまで残る。改名されたページが DB に無い記録は、起動時の再開（`executeAllRenameOperationBySystem`）が飛ばすので残り続け、ある記録の再開が例外を投げると、それより後の記録も再開されない。そのため、いつまでも残ることがある。取り除き損ねると、権限を失った namespace に内容が残る（読めてはいけない人に読める）。取り除きすぎは、別のページのファイルが読めなくなるだけで、内容は漏れない。そのページが次に更新されるか Vault を作り直せば戻る（「メタデータを保持」を選んだ改名では更新日時が変わらないので、ずれ検出は戻さない）。権限を外したページを早く確実に消すことを優先した。削除も同じ規則で、範囲にかかる改名の前後に読み替えたすべてのパスに `remove` を出す（design.md の VaultDispatcher の `delete`）。利用者の削除は `canOperate` が改名の範囲で断るので、削除で取り除きすぎが起きうるのは、`canOperate` を通らないシステムの完全削除と、それと一緒に削除される配下のページに限られる。取り除き損ねると削除したページの内容が Vault に残り、取り除きすぎても別のページが一時的に読めなくなるだけなので、こちらも取り除く側を選んだ。イベントのパスへの取り除きも、権限の変更から処理までのあいだにページが移り、そのパスに別のページが作られていれば、そのページのファイルを消しうる（取り除きすぎ。内容は漏れない）。権限の変更と削除の 1 件ごとに、改名の記録（`actionStage: Sub`。ふだんは 0〜数件）を読む問い合わせが 1 回増える（権限の変更では、外れた namespace が無い保存でも読む。Decision 23）。削除では、取り除く先に処理の時点の権限の namespace を加えるために、ページの権限を読む問い合わせももう 1 回増える（design.md の VaultDispatcher の `delete`）。`renamesInProgress` の読み取りに失敗すると、イベントのパスと DB のパスの反対側にあるファイルが、外れた namespace に残りうる（読めてはいけない人に読める）。ずれ検出と改名の終了時の反映は `upsert` しか書かないので、これを消すのは Vault の作り直しだけである。DB の一時的な失敗と、改名の範囲にあるページの権限の変更が重なった場合に限られるので、受け入れる。取り除きをパスから推し量る作りに残る隙間は、取り除きをページ単位にする作り直し（growi-vault-page-placement）で扱う。

### Decision 17: dispatcher は同じページのイベントを届いた順に処理し、フォルダの移動の前に判定中の処理を待つ

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P8 と、growi-vault-page-placement の要件 2.3 が置き換えた。

- **Context**: dispatcher は RenameGate の答えを待ってから instruction を積むので、判定のあいだに次のイベントやフォルダの移動が追い越しうる。
- **Selected Approach**: (1) 同じページのイベントは、ページごとの列（`runInPagesOrder`）で届いた順に処理する。列に入るのは `onPageChanged`・`onPageRenamed`・`onPagesRelocated` である。複数のページを扱う処理（`onPagesRelocated` のバッチ）は、そのページのどれかについて先に入った処理がすべて終わるのを待ってから始まり、それらのページについて後に入る処理は、その処理が終わるのを待つ。列の末尾の取り出しと付け替えは同期的に行うので、処理は先に入った処理だけを待ち、2 つの処理が互いを待つことはない。失敗した処理は後の処理を止めない。(2) `onBulkOperation`（`rename-prefix` を出す処理）は、判定中の処理（`inFlight`）が instruction を積み終えるのを待ってから、待機中の `upsert` の付け替えと `rename-prefix` の挿入を行う。
- **Rationale**: (1) がないと、先のイベントの `upsert` が後のイベントの `remove` より後に積まれ、取り除いたはずのファイルが戻る。`onPageRenamed`・`onPagesRelocated` も列に入れるのは、書き込みの時点で権限と版を読み直す（Decision 22）ので、読み直しのあいだに、同じページの権限の変更の処理が追い越しうるからである。追い越されると、権限の変更が外れた namespace から取り除いた後に、変更の前の権限で求めた namespace へ改名の書き込みが入る。列にすれば、後に届いた権限の変更は、改名の書き込みの後に取り除く。複数のページを 1 つの処理として列に入れるのは、`onPagesRelocated` が namespace ごとに 1 件の `bulk-upsert` にまとめて書くためで、ページごとに分けるとまとめ書きができない（Decision 20）。(2) がないと、2 つのことが起きる。旧パスで判定された `upsert` がまだバッファに無いので、付け替えから漏れる。また、判定を待っている旧パスへの `remove` が、フォルダの移動の後に書かれる。待った後に始まる判定は、走っている改名に出会って保留になる。
- **Trade-offs**: 保留せずに書く場合のパスは DB のものなので、DB に入っていないページを dispatcher に渡すと `gone` になり、書かれない。バッチは、そのページのどれかについて先に入った処理のうち最も遅いものを待ち、それらのページの後のイベントはバッチ全体（権限の読み直しと書き込み）を待つ。どれだけ遅れるかは測っていない。Decision 20 の計測には、この読み直しと列での待ち合わせの分は含まれていない。

### Decision 18: ずれ検出と手動の再同期は、まとめて通す入口（`admitMany`）を、書き込む直前に呼ぶ

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4・P11 が置き換えた。

- **Context**: ずれ検出と手動の再同期は、多数のページを cursor で読んで書く。1 件ずつの `admit` は DB の往復が 1 件あたり 3 回ある。
- **Findings**: 1,000 ページでの実測で、1 件ずつの `admit`（約 0.84 ミリ秒/件）は、ずれ検出の 1 ページあたりの処理時間を約 33%、手動の再同期のまとめ書きでは約 4.7 倍分を足した。`admitMany` では 1,000 件で約 15 ミリ秒だった。
- **Selected Approach**: `admitMany` を作り、走っている改名の一覧を 1 回だけ読んで範囲の判定をメモリ上で行い、追記は改名ごとに 1 回にまとめる。呼ぶのは、ページを読んだときではなく書き込む直前とする（ずれ検出は 100 ページずつ判定してすぐ書き、手動の再同期は namespace ごとのまとめ書きを挿入する直前に呼ぶ）。
- **Rationale**: 読んだときに判定すると、書くまでのあいだに改名が始まった場合に、そのページが旧パスで書かれ、改名後のパスと両方が Vault に残る。
- **Trade-offs**: 手動の再同期と bootstrap は namespace のまとめ書き 1 回ごとに `admitMany` を 1 回呼ぶので、小さな namespace が多いほど呼び出しが増える。bootstrap では、利用者ごとの only-me やグループのように 1,000 件に満たない namespace は最後にまとめて書くので、そのとき namespace の数だけ `admitMany`（改名の記録とページを 1 回ずつ読む）を呼ぶ（指示の数と同じ回数）。ずれ検出・再同期の watermark と処理件数の扱いは、それぞれ growi-vault-resilience / growi-vault-reconcile の design.md にある。判定してから書くまでのあいだ（手動の再同期では 1 回書くあいだ、ずれ検出では最大で 100 ページ分を書くあいだ）に改名が始まると、旧パスにファイルが残る。起きることを承知して残す。この隙間をなくすには、dispatcher が持つ待ち合わせ（判定から instruction を積み終えるまでを、フォルダの移動が待つ仕組み）を RenameGate に移し、ずれ検出と再同期もそれを通す必要がある。その手間は、起きる頻度に見合わない。残ったファイルは Vault の作り直しで消える。

### Decision 19: Vault の利用者は PAT だけで特定し、セッション cookie の利用者は使わない（要件 2.7）

- **Context**: `/vault.git` の route には express-session と passport が先に走るので、PAT が無くても、有効なセッション cookie があれば `req.user` が埋まり、その利用者としてクローンできた。
- **Alternatives Considered**:
  1. セッション cookie での clone も認め、design に書いて決まりにする
  2. PAT が無いときは、credential adapter が `req.user` を空にして後段に流し、`loginRequiredFactory` の `fallback` に 401 を返させる
  3. PAT が無いときは、credential adapter がその場で 401 を返す
- **Selected Approach**: 2。
- **Rationale**: 1 では、PAT を取り消しても、期限が切れても、ログイン中のセッションがあればクローンを続けられる。運用者は Vault へのアクセスを PAT で出し入れできると考えるので、この動きは意外である。監査記録にも、どちらで入ったかは残らない。普通の git はブラウザの cookie を送らないので、cookie でのクローンを使う正当な場面も見当たらない。3 は拒否の判断を adapter に持ち込み、「利用者必須の判断は `loginRequiredFactory` に任せる」という分担（要件 11）を崩す。2 なら adapter は「PAT から利用者を決める」役目だけを持ち、拒否は今までどおり後段が行う。
- **Trade-offs**: 見られる範囲は PAT でも cookie でも同じで（PAT のスコープは読める namespace を絞らない。requirements.md の要件 2.5）、cookie でのクローンが権限を広げていたわけではない。この判断は、アクセスの出し入れを PAT に一本化するためのものである。

### Decision 20: 入れ子でない v5 の改名の再開は、フォルダごとの移動と最新の内容の書き直しで反映する（要件 4.8、4.25、4.26）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4 が置き換えた。

- **Context**: GROWI は起動のたびに、中断している改名をすべて自動で再開する（`PageOperationService.afterExpressServerReady`）。再開を 1 件ずつの移動だけで反映すると、指示は「残りの descendants の数 × 2」になる。vault-manager は指示を 1 件ずつ順に処理し、1 件ごとに commit を作るので、1,000 ページで 30 秒かかり、そのあいだほかのページの更新も順番待ちになる（下の Follow-up の計測では 1,000 ページで指示 2,000 件・32 秒前後）。
- **Alternatives Considered**:
  1. 指示の履歴で判断する: `vault_instructions` に同じ改名の `rename-prefix` が残っているかを調べ、まだ動いていない namespace だけをフォルダごと動かす
  2. 入れ子でなければ出し直す: 入れ子でない再開では、中断していない改名と同じく namespace ごとに 1 回 `rename-prefix` を出し、再開で動いたページの最新の内容を `bulk-upsert` で書き直す
  3. まとめて動かす新しい指示: 複数のページの（旧パス、新パス、版）を 1 commit で動かす指示を vault-manager に足す
  4. 1 件ずつの移動のまま、遅さを受け入れる
- **Selected Approach**: 2。入れ子でない再開では、namespace ごとに `rename-prefix` を 1 回の再開につき 1 件出し、バッチごとに、そのページの新パスへ最新の版を `bulk-upsert` で書き直す。入れ子の再開と v4 は 1 件ずつの移動のまま（Decision 9）。
- **Rationale**: 1 件ずつの移動が要るのは、`rename-prefix` を 2 回当てると壊れる入れ子の改名だけである（Decision 9）。1 は、処理済みの指示が 24 時間で消えるので、週末をまたぐ停止の後の再開で `rename-prefix` をもう一度出し、入れ子の改名を壊す。また、公開ページばかりのフォルダでは public の namespace が最初のバッチで動くので、残りのページは結局 1 件ずつになり、速くならない。3 は、入れ子の改名と v4 も速くするが、`@growi/core` と vault-manager の変更とリリースが要る。古い vault-manager は知らない種類の指示をすぐ諦めるので、vault-manager を先に更新しないと移動が失われ、apps/app と vault-manager の更新の順番を問わないという前提（growi-vault-manager の design.md）を崩す。4 は、1 万ページで 6 分前後かかる見込みである。2 で書き直しを足すのは、止まった改名のあいだに旧パスへ書かれた新しい内容を残すためである（Research Log「改名の再開で、旧パスに書かれた新しい内容が消える場面」）。
- **Trade-offs**: 指示は、namespace の数に、namespace ごとの バッチ の数（100 ページで 1 件）を足した数になる。1,000 ページで数十件にとどまる。入れ子の改名の再開と v4 は遅いまま残る。
- **Follow-up**: 1,000 ページの再開の所要時間を、本物の vault-manager で測った（2026-12-07、開発用コンテナ）。公開ページ 1,001 件を 1 つのフォルダに並べ（namespace は public の 1 つ）、中断の前の バッチ で 1 件とフォルダを動かしたあと、残りの 1,000 件を 100 件ずつの再開の知らせとしてハンドラに渡した。再開の最初の知らせを渡した時刻から、vault-manager が最後の指示を処理し終えた時刻（`processedAt`）までを、3 回測った。入れ子でない再開は、指示 11 件（`rename-prefix` 1 件と `bulk-upsert` 10 件）で 4.0 秒前後だった。同じ仕組みで 1 件ずつの移動も測ると、指示 2,000 件で 32 秒前後かかった。指示 1 件あたりでは、`bulk-upsert`（100 ページ分）が 0.39 秒ほどで、1 件ずつの移動の 16 ミリ秒ほどより長い。

### Decision 21: v5 の改名の再開であることは page service が知らせ、入れ子かどうかは Vault のハンドラが判定する（要件 4.8）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4・P13 が置き換えた。

- **Context**: v4 の改名は、`listed-pages`（知らせたページだけが改名されたという種類）で知らせる。この種類は、どの バッチ が同じ改名に属するかを示す `operation` を持たない。Vault は、v5 の改名の再開を v4 の改名と見分け、再開の バッチ をまとめる必要がある。`updateMany` の知らせに載るページは、バッチ の DB 更新の前に読んだもので、旧パスと、そのときの `revision` を持つ。
- **Alternatives Considered**:
  1. page service が入れ子かどうかを見て、`subtree` と `listed-pages` を選び分ける（Vault 側は変えない）
  2. page service は v5 の改名の再開の種類（`resumed-subtree`）で、`subtree` と同じく `operation` を付けて知らせ、Vault のハンドラが入れ子かどうかで反映の仕方を選ぶ
- **Selected Approach**: 2。入れ子かどうかは、旧パスと新パスの文字列だけで決める純粋な関数で判定する（区切りの `/` を含めて比べるので、`/a` と `/ab` は入れ子ではない）。
- **Rationale**: 「入れ子の改名にフォルダの移動を 2 回当てると壊れる」のは Vault の事情で、page service が知るべきことではない。1 は page service に Vault の事情を持ち込む。2 なら page service は事実（v5 の改名の再開であること）だけを伝え、最新の内容の書き直しも Vault 側で決められる。
- **Trade-offs**: 知らせの種類が 1 つ増える。`updateMany` のほかの購読者は第 4 引数を読まないので影響しない。

### Decision 22: 改名の処理が書く namespace と版は、書き込みの時点で DB から読み直したページで決め、読めなければ書かない（要件 4.8、4.28）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P8 と、growi-vault-page-placement の要件 2.1・2.4 が置き換えた。

- **Context**: 改名の処理が書くページ（`onPageRenamed` の単一ページの改名、入れ子の改名の再開と v4 互換処理の 1 件ずつの移動、`onPagesRelocated` の入れ子でない改名の再開での書き直し）のうち、改名されたページ自身はパスを書き換えたときに DB から返ったもの、descendants は PageService がバッチの DB 更新の前に読んだものである。そのあとに権限が狭まると、権限の変更の処理は外れた namespace からページを取り除くが、改名の処理が読んだときの権限で書くと、ページをその namespace に戻してしまう。改名の終了時の反映（要件 4.18）とずれ検出は `upsert` しか書かないので、戻ったファイルはどこからも取り除かれない（読めてはいけない人に読める）。版も同じで、読んだ後に保存された版は RenameGate に保留され、改名の終了時に `upsert` として coalesce 待ちに入る。入れ子でない改名の再開では、ハンドラはフォルダの移動の書き込みを待ってから書き直しを渡すので、そのあいだに改名が終わり、新しい版の `upsert` が書き直しより先に待ちに入りうる。書き直しはそのページの待機中の `upsert` を捨てるので、知らせのページの版で書くと、新パスに古い版が残る。
- **Alternatives Considered**:
  1. 改名の処理の書き込みも RenameGate に通して保留し、改名の終了後に書く
  2. 権限の変更のときに外れた namespace を覚えておき、改名の書き込みでその namespace を避ける
  3. 書き込みの時点で、ページの権限を DB から読み直す
- **Selected Approach**: 3。権限と一緒に版（`revision`）も読み直す。`upsert`・`bulk-upsert` は、読み直した版を、読み直した権限で求めた namespace にだけ書く。DB に無いページと版の無いページは書かない。知らせ（`onPageRenamed`・`onPagesRelocated` のイベント）は版を持たない。`onPageRenamed` の旧パスの `remove` は、イベントのページの権限で求めた namespace と、読み直した権限で求めた namespace の和に出す。読み直しは `onPageRenamed` で 1 ページにつき 1 回、`onPagesRelocated` でバッチにつき 1 回の問い合わせで行う。読み直しに失敗したら 1 回だけやり直し、それでも失敗したら、ページが DB に無いものとして扱い（新パスには書かない。`onPageRenamed` は旧パスの `remove` を出す）、WARN ログを残す。
- **Rationale**: 1 は、再開の書き直しが必ず保留になって改名が終わるまで遅れる（Decision 10）うえ、単一ページの改名ではページが改名の範囲（配下）に入らないので保留にならない。2 は、推し量る状態をメモリに持つので、再起動や書き込みの失敗で実体とずれる（Decision 10 の 1 と同じ）。3 は、書く直前の事実を読むだけである。読み直しはページごとの列の中で行う（Decision 17）。そのため、先に列に入った同じページの処理が積んだ `upsert` は、書く前に捨てても、読み直した同じかより新しい版で置き換わる。後に列に入った処理は、改名の書き込みの後に書く。読み直した後に権限が変わっても、その変更のイベントはページごとの列で改名の書き込みの後に処理され、外れた namespace から取り除く（Decision 17）。旧パスの `remove` を両方の namespace に出すのは、読んだときから書くまでのあいだに権限の変更が処理されていると、旧パスのファイルがどちらの権限の namespace にもありうるからである。この和が覆うのは、改名の知らせのページを読んでから書くまでのあいだの権限の変更だけである。読み直しに失敗したときに書かないのは、`admit` の失敗のとき（イベントのパスと権限で書く。要件 4.17）と逆の向きである。改名の処理の書き込みはページの内容を namespace に入れるので、権限が分からないまま書くと、読める人を広げうる。Decision 16 と同じく、書かなすぎは一時的に読めなくなるだけで済み、書きすぎは漏れになる。
- **Trade-offs**: 読み直しに失敗したときの影響は経路で異なる。入れ子でない改名の再開では、フォルダの移動（`rename-prefix`。イベントのページの権限で求めた namespace に出す）は済むので、失われるのは最新の内容の書き直しだけである。新パスには、改名が止まる前の内容が残ることがある（Research Log「改名の再開で、旧パスに書かれた新しい内容が消える場面」）。入れ子の改名の再開、v4 互換処理、単一ページの改名では、旧パスは取り除かれ、新パスには書かれないので、ページが Vault から消える。そのページが次に更新されるか、ずれ検出が拾うか、手動の再同期（growi-vault-reconcile）を行えば戻る（「メタデータを保持」を選んだ改名では更新日時が変わらないので、ずれ検出は拾わない）。DB の問い合わせは、単一ページの改名と、v4 互換処理と入れ子の改名の再開の 1 ページごとに 1 回、入れ子でない改名の再開のバッチごとに 1 回増える。ページごとの列での待ち合わせの費用は Decision 17 にある。

### Decision 23: 作成・更新・権限の変更で書く namespace は、RenameGate がパスと一緒に読んだ権限で決める（要件 4.29）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P8 と、growi-vault-page-placement の要件 2.1・2.4 が置き換えた。

- **Context**: 保存のイベントが持つページは、保存の要求の最初に読まれたもの（権限の変更では、購読側の `vault-page-update-handler.ts` が dispatcher に渡す前に読み直したもの）で、どちらも dispatcher が書くより前の値である。作成・更新・権限の変更で書く namespace をこの権限で決めると、そのあいだに同じページの別の権限の変更が処理されたとき、古い権限で、ページが外れた namespace に書き戻すことになる（読めてはいけない人に読める）。権限の変更が 2 つ重なり、保存と逆の順に処理された場合は、先の保存の権限で外れた namespace を決めるので、最後の権限で属する namespace から取り除き、属さない namespace に書く。改名の終了時の反映（要件 4.18）も、RenameFinishedHandler が読んだページの権限で `update` として書くので、同じことが起きる。
- **Alternatives Considered**:
  1. Decision 22 と同じく、書く直前に権限を別の問い合わせで読み直す
  2. RenameGate がパスを読む問い合わせで権限も読み、`admit` の答えに載せる
- **Selected Approach**: 2。`admit` / `admitMany` の `write` と `held` は、返すパスと同じ読み取りで得た権限（`grantState`）を持つ。`gone` は持たない。dispatcher は、`upsert` を書く namespace と、権限の変更での「いまの namespace」を、この権限で求める。外れた namespace は「変更前の namespace − いまの namespace」で、`gone` のときはいまの namespace を空とし、変更前の namespace のすべてから取り除く。イベントのページの権限は、`admit` が失敗したときだけ使う（イベントのパスと権限で書く。要件 4.17）。ずれ検出、手動の再同期、bootstrap も、書く namespace を `admitMany` の答えの権限で決める（growi-vault-resilience の要件 4.12・8.1、growi-vault-reconcile の要件 3.9）。権限の変更は、外れた namespace があるかどうかを `admit` の答えで決めるので、外れた namespace が無い場合も `admit` の前に改名の記録を読む（Decision 16）。
- **Rationale**: RenameGate はすでに書く直前に DB からページのパスを読んでいる（Decision 11）。同じ問い合わせに権限の欄を足すだけなので、`admit` の問い合わせは増えない（`admitMany` だけは、すべてのページが保留になる場合にも保留したページの権限を読むので、1 回増える）。1 は問い合わせが 1 回増えるうえ、パスと権限が別の時点の値になる。2 では、パスと権限が同じ時点の値で、保留にならなかったと分かった後に読み直した値である（Decision 11）。dispatcher はページごとの列で処理するので（Decision 17）、読んだ後に保存された権限の変更は、この書き込みの後に処理され、外れた namespace から取り除く。外れた namespace を DB の権限で決めるのは、イベントの権限で決めると、2 つの権限の変更が逆の順に処理されたときに、最後の権限で属する namespace から取り除き、属さない namespace に書くからである。Decision 22 の読み直しは、RenameGate を通らない改名の処理の書き込みのために残す。
- **Trade-offs**: `updatePage` の保存はすべて権限の変更の経路を通るので、外れた namespace が無い保存でも、改名の記録（`actionStage: Sub`。ふだんは 0〜数件）を読む問い合わせが保存 1 回につき 1 回増える。イベントのページの権限と DB の権限が食い違うときは DB の権限で書くので、後に保存された権限が、その権限の変更の処理より先に反映されることがある（後で届く処理も同じ権限で書くので、結果は変わらない）。

### Decision 24: 権限を書き換える保存は、読んだ権限が DB に残っているときだけ書く（要件 4.30）

- **現在**: この保存の条件は GROWI 本体に残っている（requirements.md の要件 4.30）。Vault の配置の反映は変更前の権限を使わない（growi-vault-page-placement の research.md の Decision P13）。

- **Context**: `updatePage` / `updatePageV4` が `'update'` の第 3 引数で渡す変更前の権限は、保存の要求が最初にページを読んだときの値である。権限だけを変える保存は版（`revision`）を変えないので、同じページの権限の変更 S1（A → B）と、S1 より前に A を読んだ保存 S2（A → C）が重なると、S2 は版の確認を通り、変更前の権限を A と知らせる。購読側は A の namespace からしか取り除かないので、B の namespace に置かれたファイルが残る。Mongoose の版番号（`__v`）の確認は、両方の保存が `grantedUsers`・`grantedGroups` の配列を丸ごと書き換えるときにしか働かない。`grant` の数値だけが変わる場合（public とリンクを知っている人の間など）と、配列に追加するだけの書き換えでは、2 つ目の保存が通る。
- **Alternatives Considered**:
  1. 権限を書き換える保存で、Mongoose の版番号を必ず確かめて上げる（`increment()`）
  2. 保存の直前に DB の権限を読み直し、それを変更前の権限として知らせる
  3. 権限を書き換える保存の条件に、読んだときの権限を加える。一致しなければ断る
- **Selected Approach**: 3。`grant`・`grantedGroups`・`grantedUsers` のどれかを書き換える保存は、DB の権限が読んだときの権限と同じであることを保存の条件に加える（`savePageIfUnchanged`）。配列は件数と ID の集合で比べる（`grantedGroups` の要素はそれぞれ `_id` を持つので、配列をそのまま比べると、同じ権限でも一致しないことがある）。一致しなければ、何も書かずに `PageGrantConflictError` を投げる。本文のある保存では、作ったリビジョンも消す。人の保存（`update-page-body.ts`）は、版の衝突と同じくページを読み直して書き直し、適用は `conflict` を返す。
- **Rationale**: 1 は、配下のページの権限をまとめて書き換える処理など、版番号を上げずに権限を書く経路があるので、それらと重なったときに働かない。2 は、読み直してから保存するまでのあいだに別の保存が入りうるので、隙間を狭めるだけで閉じない。3 は、条件と書き込みが 1 回の更新なので、保存が通ったときの第 3 引数は、必ずその保存が置き換えた権限になる。人の保存は読み直して書き直すので、利用者には今と同じく保存できる。
- **Trade-offs**: 権限だけを変える API（`PUT /page/:pageId/grant`）は書き直さないので、重なった 2 つ目の変更はエラーになる（今も配列を書き換える組み合わせでは `VersionError` で同じくエラーになっている）。ページツリーからリンクを知っている人へ移る保存は、子の付け替えと空のページの作成を保存が通った後に行うので、断られても木は変わらない（保存の前に行うと、断られたときに付け替えだけが残る）。その代わり、保存の後の付け替えが DB のエラーで失敗すると、ページは木から外れ、子はその下に残ったままになる（保存の前に行っていたときは、同じエラーで権限の変更そのものが書かれなかった）。DB のエラーは、保存が断られるよりずっとまれなので、こちらを選んだ。どちらの向きでも、木とリンクを知っている人の間を移る保存は人の保存でも書き直さず、エラーになる。`grantedUsers`・`grantedGroups` を毎回置き換える保存（only-me とグループのページ）は、閲覧範囲を変えない本文の保存でも条件が付くが、これらは今も Mongoose の版番号で同じく断られている。保存が断られた後の確認までに権限が元に戻った（A → B → A）ときは、条件が成り立って見えるので `PageGrantConflictError` にならず、元の Mongoose のエラーがそのまま返り、作ったリビジョンも残る（ごくまれなので受け入れる）。権限の欄を書かない保存は条件を加えないので、今と同じく通る。

---

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| 認証情報のないクローンに頼っていた利用者（CI など）が、更新後に失敗する | 401 と `WWW-Authenticate` を返すので、git が認証情報を尋ねる。リリースノートに、PAT を発行すればよいことを書く |
| apps/app と vault-manager を別々に更新する | どちらを先に更新しても、認証情報のない要求に内容は渡らない。apps/app だけが新しいとき、gateway は 401 を返し、残った `anonymous-view` はだれにも配られない（vault-manager を更新した後の起動で消える）。vault-manager だけが新しいとき、古い gateway が送る `userId: null` を controller が 400 で拒否し、gateway はそれを 502 として返す。`anonymous-view` は起動時に消える。そのため更新の順番は問わない |
| 更新の前に、認証情報なしでクローンされた内容 | 取り消せない。リリースノートに書く |
| 共同編集（Yjs）の保存はページのイベントを出さない | 既存の制約。定期の全件の突合（growi-vault-page-placement の要件 6.1）で反映する |
| 将来、だれかが認証情報のないクローンを足し直す | 型が `userId: string` なので、型検査で止まる。design.md の「再検証トリガー」に、先に決めるべきことを挙げている |

---

## References

- `.claude/rules/coding-style.md` — 「Make Invalid States Unrepresentable」
- `.kiro/specs/growi-vault-manager/research.md` — ゲスト用ビューの片付け、ref の削除方法
