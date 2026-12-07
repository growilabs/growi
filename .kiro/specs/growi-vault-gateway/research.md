# Research & Design Decisions — growi-vault-gateway

> 本ファイルは、gateway が「利用者を特定できないリクエストを通さない」ことと、配下のページの改名を Vault にどう伝えるか（Decision 9〜18）の選定根拠を記録する。umbrella spec の `.kiro/specs/growi-vault/research.md` がアーキテクチャ全体の選定根拠を持つ。起動時の片付けと ref の消し方は `.kiro/specs/growi-vault-manager/research.md` にある。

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

- **Context**: 要件 4.9〜4.24。
- **Sources Consulted**: `vault-descendants-rename-handler.ts`、`vault-dispatcher.ts`、`PageService.renameDescendantsWithStream` / `renameSubOperation`。
- **Findings**: DB の書き換えは 100 件ずつのバッチ、Vault のフォルダの移動（`rename-prefix`）は namespace ごとに最初のバッチで 1 回（Decision 9）。改名中は「DB で移ったページ」と「まだのページ」が混ざり、まだのページの編集は旧パスで Vault に書かれる。
- **Implications**: 「移ったか」を推し量るのではなく、改名が走っているあいだは範囲内の反映を書かず、終わってから DB の状態で書けば、移ったかどうかを区別しなくてよい。

### 「改名中に変更されたページ」を後から DB で見分けられない

- **Findings**:
  - 権限だけの変更（`updateGrant` → `updatePage(page, null, …)`）は版を作らず `page.save()` だけを行い、`canOperate` の判定も通らないので、改名中でも行える。
  - 改名そのものも配下のページの更新日時を新しくする（「メタデータを保持」を選ばない場合）。
  - ページの `updatedAt` は作成時の既定値だけで、保存しても自動では新しくならない（`timestamps.updatedAt: false`）。
  - 保存のイベントが持つ `page.path` は要求の最初に読んだ文書の値で、そのあいだに改名が進んでいても古いままである。
- **Implications**: 版の作成時刻でも更新日時でも、改名中に変更されたページは正確に見分けられない。変更の時点で記録に残す必要がある（Decision 10）。

### 改名の記録の寿命と再開

- **Sources Consulted**: `PageOperationService.init` / `afterExpressServerReady` / `autoUpdateExpiryDate`、`PageOperation.extendExpiryDate`、`PageService.resumeRenameSubOperation` / `renameSubOperation`。
- **Findings**:
  - 改名の記録（`pageoperations` の文書）は `actionStage: Main` で作られ、`renamePage` が改名されたページ自身を移した後に `actionStage: Sub` へ進む。`renameSubOperation` が配下のページを移し終えた最後に `PageOperation.findByIdAndDelete(pageOpId)` により消える。消す時の戻り値で中身を受け取れる。
  - `renameSubOperation` の処理中は `unprocessableExpiryDate` が 5 秒ごとに「今から 10 秒後」へ延長される。期限が未来にある記録が処理中の改名である（`isProcessable()` はその否定で、記録の期限が過ぎていて再開してよいかを返す）。
  - 起動時、`init()` は `actionStage: Main` の記録を消し、`afterExpressServerReady()`（サーバーが要求を受け付け始めた後の処理）が `actionStage: Sub` の記録を同じ記録のまま再開する。再開は `isProcessable()`（期限が過ぎている）でなければ拒否される。
- **Implications**: 起動時に期限を未来へ延ばすことはできない。記録に「この改名の最中に変更されたページ」を載せれば、再起動しても同じ記録を再開したプロセスが読める。

### vault-manager の指示の処理順

- **Findings**: vault-manager は `vault_instructions` を挿入された順に処理する（change stream）。`rename-prefix` は移動先がすでにあれば `mergeTrees` で合成し、同名ファイルは移動先側を残す。自分の配下への改名では、移動元ごと取り外して載せ直すので、移動先に先に書いたファイルも一段深く運ばれる。改名の終了の知らせは、全バッチの処理と件数の更新の後に出るので、改名の終了時の書き込みはフォルダの移動の後に処理される（vault-manager を使う結合テスト `clone-e2e.integ.ts` で確認）。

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

### Decision 9: descendants の改名は、namespace が初めて現れたバッチで `rename-prefix` を 1 件だけ出す（要件 4.4）

- **Context**: 親ページを改名すると、GROWI は descendants を 100 件ずつのバッチで改名し、バッチごとに `updateMany` を発行する。Vault は、descendants のファイルを新しいパスへ移す必要がある。
- **Findings**:
  - v5 のページツリーでは、改名は操作ユーザーの権限に関係なく、ツリー上の descendants をすべて動かす。Vault から見ると、これは namespace ごとのディレクトリの改名と同じである。
  - v4 互換の処理は、操作ユーザーが編集できる descendants だけを改名する。ディレクトリごと動かすと、改名されなかったページまで動く。
  - 移動先が移動元の配下にある `rename-prefix`（`/a` → `/a/b`）は、2 回適用するとディレクトリがもう一段入れ子になる。
  - ある namespace に属する descendants が、最初のバッチに含まれるとは限らない。
  - 中断した v5 の改名を再開すると、page service は descendants を最初からたどり直し、新しい `operation` を作る。中断の前に、すでに `rename-prefix` を出した namespace がありうる。
- **Alternatives Considered**:
  1. バッチごとに、そのバッチの namespace へ `rename-prefix` を出す
  2. 最後のバッチの後で、まとめて出す
  3. namespace が初めて現れたバッチで 1 件だけ出し、同じ改名の後続のバッチでは出さない
  4. descendants を 1 ページずつ、旧パスの `remove` と新パスの `upsert` で移す
- **Selected Approach**: v5 は 3、v4 と、中断した v5 の改名の再開は 4。同じ改名に属するバッチかどうかは、page service が改名 1 回ごとに作って全バッチの event に付けるオブジェクト（`operation`）が同じかどうかで見分ける。どちらの形で移すかは、event の `scope` が決める。再開では、page service は `scope: 'listed-pages'` を付け、すでに新しいパスにある descendants を event に載せない（要件 4.8）。
- **Rationale**: 1 は、自分の配下への改名でディレクトリを二重に入れ子にする。2 は、改名の途中で旧パスの下に作られたページまで動かし、改名済みのページの削除とも食い違う。4 は正しいが、descendants の数だけ指示と commit が要り、途中の状態が clone に見える。3 は、指示の数が namespace の数で済み、ディレクトリの移動が 1 つの commit で終わる。再開で 3 を使うと、中断の前に出した `rename-prefix` にもう一度重なり、自分の配下への改名ではディレクトリが二重に入れ子になる。4 は、中断の前に動いたかどうかに関係なく、残りの descendants を新しい位置に置く。空ページは Vault にファイルが無いので移さない。空ページの旧パスは、そのページへ改名したページ自身のパスと同じになりうるので、`remove` を出すとそのファイルを消してしまう。
- **Trade-offs**: ページツリーに載っていない未変換のページが、改名されたページと同じ namespace の旧パスの下にあると、ファイルだけが移動する。v4 と再開では、指示の数が（残りの）descendants の数に比例する。再開で、まだ動いていないページの旧パスが、中断の前に動いた別のページの新しいパスと同じだと、`remove` がそのページのファイルを消す（自分の配下への改名で、改名先の下にもとからページがあった場合に限られる）。防ぐには、ほかのページがいるパスのファイルを消さない `remove` が要るので、ここでは扱わない。

### Decision 10: 改名の範囲の変更は、変更の時点で改名の記録に残し、すべての書き手が通る共通の入口（RenameGate）で書き込みを見送る（要件 4.9〜4.24）

- **Context**: Decision 9 の 3 では、ある namespace の `rename-prefix` を出した後も、改名がまだ届いていない descendants は DB では旧パスにある。その間にそのページが編集されると、旧パスにファイルが残る。改名の処理中も、改名・削除・複製は `canOperate` で拒否されるが、編集と権限の変更は拒否されない。
- **Alternatives Considered**:
  1. dispatcher のメモリ上に「どの namespace を移したか」「どのページを移したか」を記録し、改名が終わるまで書き込み先のパスを新パスに書き換える
  2. 改名の終了時に「改名の開始より後に作られた版」を持つページを探して書く
  3. 改名の終了時に「更新日時が改名の開始より後」のページを探して書く
  4. 改名中は配下の編集を止める（`canOperate` に編集も加える）
  5. 自分の配下への改名（`/a` → `/a/b`）を禁止する
  6. 範囲内の変更があった時点で、改名の記録にページ ID を残し、書き込みを見送る。改名の終了時に DB から読み直して書く
- **Selected Approach**: 6。dispatcher の作成・更新・権限変更、ずれ検出、手動の再同期、改名の終了時の書き込みは、どれも書く前に RenameGate を通る。RenameGate は DB にあるページのパスを読み、そのパスを範囲に含む走っている改名の記録へページ ID を足す。足せたら書かず、足せなかったら読んだパスで書く。
- **Rationale**: 1 は、メモリ上の写しが別の時刻・別の単位で作られるので、必ず実体とずれる隙間がある（書き込みの失敗、改名が先に終わる場合、DB の書き換えから通知までの一瞬）。実際にこの方式は直すたびに新しい隙間が見つかって収束しなかった。自分の配下への改名では、パスだけでは移ったかを見分けられず、特別扱いも要る。2 は権限だけの変更を拾えない。3 は、改名そのものが更新日時を新しくし、権限だけの変更は更新日時を変えない（Research Log「『改名中に変更されたページ』を後から DB で見分けられない」）。4 は利用者の保存を止める。5 は本体の機能を削る。6 は起きた事実をその場で残すので推し量りが無く、ページが移ったかどうかを区別しなくてよいので、自分の配下への改名も同じ規則で扱える。確認と記録を 1 回の更新で行うので、そのあいだに改名が終わる隙間も無い。書き手が 1 つの入口を通るので、ずれ検出と再同期だけ別の規則になることもない。
- **Trade-offs**: 改名中の編集の Vault への反映は、改名が終わるまで遅れる。dispatcher では、書くたびに DB の問い合わせが増える（ページのパスの読み取りと読み直し、改名の記録の検索と追記。1 件ずつの `admit` で約 0.84 ミリ秒/件）。

### Decision 11: 判定と書き込みには、イベントのパスではなく DB のパスを使い、保留にならなければ読み直す（要件 4.15）

- **Context**: 保存のイベントが持つ `page.path` は要求の最初に読んだ値で、古いことがある。また、RenameGate が DB からパスを読んでから追記を試みるまでのあいだに、改名がそのページを移し、記録を消して終わることがある。
- **Selected Approach**: RenameGate がページの `path` を DB から読み、そのパスで判定し、そのパスを書き手に返す。保留にならなかったときは返す前にパスを読み直し、変わっていれば判定をやり直す（判定は最大 3 回）。`admitMany` も、保留にならなかったページを読み直し、パスが変わったページだけを 1 件ずつ判定し直す。
- **Rationale**: 改名の記録は配下をすべて DB で移し終えてから消えるので、保留にならなかったと分かった後に読んだパスは、改名の前か後の正しいパスである。読み直さないと、最初に読んだ旧パスで書いてしまう。回数に上限を設けるのは、改名が次々に同じページを動かす場合でも判定が終わるようにするためで、上限に達したら最後に読んだパスで書く。

### Decision 12: 保留の記録の置き場所は、新しいコレクションではなく改名の記録そのもの

- **Alternatives Considered**:
  1. 新しいコレクションに、保留したページを書く
  2. `pageoperations` の文書に欄 `changedPageIds` を足す
- **Selected Approach**: 2。
- **Rationale**: 記録の寿命が改名の寿命と同じになるので、片付けが要らず、「改名は終わったのに記録が残る」「記録が消えたのに改名が残る」というずれが構造的に起きない。再開される改名は同じ文書を使い続けるので、再起動しても読める。1 は、片付けと、取り残された行を消す仕組みが要る。
- **Trade-offs**: 本体のモデルを変える。欄は Vault 専用の名前にせず「この操作の最中に変更されたページ」という一般的な意味にする。

### Decision 13: 「走っている改名」は `actionStage: Sub` の記録で、期限切れが猶予以内のもの。起動時に、期限が過ぎた記録の期限を「今」にそろえる（要件 4.11〜4.13）

- **Context**: 2 つの隙間がある。(a) 再起動の後、記録の期限はすでに過ぎており、再開は要求の受け付けの後に始まり、最初の延長はさらに 5 秒後なので、そのあいだ範囲内の変更が保留されない。とくに権限の変更で外れた namespace の `remove` が旧パスにだけ出て、新パスのファイルが残る（見えてはいけない人に見える）。(b) `actionStage: Main` の記録は失敗時や起動時に消され、`renameFinished` が出ないので、`actionStage: Main` の記録に保留した変更が書かれないまま残る。
- **Alternatives Considered**:
  1. 起動時に期限を未来へ延ばす
  2. 起動時に期限を「今」にそろえ、期限切れでも猶予以内なら走っているとみなす
  3. 期限を見ず、`actionStage: Sub` の記録があれば走っているとみなす
- **Selected Approach**: 2。`actionStage: Main` の記録は含めない。猶予（`RENAME_STUCK_GRACE_MS`）は 10 分。期限を「今」にするのは、期限がすでに過ぎた記録だけに限る。
- **Rationale**: 1 は `resumeRenameSubOperation` の `isProcessable()` を偽にし、再開を拒否させる。3 は、再開に失敗して残り続ける記録の範囲で、反映が永久に止まる。2 は、起動から再開までを猶予で覆い、再開も拒否されず、止まった記録は猶予の後に「止まった」と分かる。`actionStage: Main` のあいだはまだ `rename-prefix` が出ないので、旧パスに書いたものは後のフォルダの移動で運ばれ、保留は要らない。期限が未来の記録を変えないのは、期限が、同じ改名を 2 か所で同時に処理しないための印でもあり、別のプロセスがまだ処理している改名の期限を戻すと二重に処理しうるからである。
- **Trade-offs**: 猶予は時間の定数である。起動から再開までが 10 分を超える環境では、記録が止まったとみなされ、まだ移っていないページは旧パスに書かれうる。この場合は、再開時の 1 件ずつの移動（旧パスの `remove`）で回収される見込みである（確かめていない）。

### Decision 14: 止まった改名に残った保留は、ずれ検出が引き取り、書けたものだけを記録から外す（要件 4.23）

- **Context**: 権限だけの変更は更新日時を変えないので、止まった改名に保留されたままだと、ずれ検出の watermark からも見つからず、どこからも書かれない。
- **Alternatives Considered**:
  1. 読み出すときに記録から外す
  2. 読み出した後、書けたページと書くものが無いページだけを、読み出した記録のうちまだ止まっているものから外す
- **Selected Approach**: 2。書くものが無いページは、DB に無いページ、版の無いページ、新しく走っている改名が保留したページである。版の無いページは、版が付くときに `pushRevision` が更新日時を変えるので、後で watermark から拾われる。新しく走っている改名が保留したページは、その改名の終了時に書かれる。
- **Rationale**: 1 は、書き込みに失敗したときに保留が失われる。外す先を「読み出した記録のうち、まだ止まっているもの」に限るのは、読み出した後に再開された改名は終わったときに自分の保留を書く必要があり、読み出した後に止まった記録は読み出した後の変更を保留しているかもしれないからである。読み出した後、外す前に再開された改名が終わると、同じページを二度書くことがあるが、結果は同じなので害は無い。

### Decision 15: 改名の終了は、記録を消した後に、消した記録の中身を付けて知らせる（要件 4.18、4.22）

- **Selected Approach**: `renameSubOperation` の最後で記録を消し（`findByIdAndDelete` の戻り値で中身を受け取る）、その後に `renameFinished` を、保留したページ ID と旧パス・新パスを付けて発行する。
- **Rationale**: 記録が残っているあいだに書くと、RenameGate で「走っている」と判定されて保留に戻る。再開された改名も同じ `renameSubOperation` を通るので、同じ経路で扱える。

### Decision 16: 外れた namespace からの取り除きは、変更の時点で、改名の前後に読み替えたすべてのパスに出す（要件 4.20）

- **Context**: 改名の終了時には「改名中にどの namespace から外れたか」は DB から分からない（権限の変更前の状態は残っていない）。
- **Selected Approach**: 権限の変更で外れた namespace への `remove` は保留せず、その時点で、ページのパスと、それを保留した改名それぞれの前後に読み替えたパス（`pathsAcrossRenames`）のすべてに出す。存在しないファイルへの `remove` は空振りで終わる。
- **Rationale**: フォルダの移動の前に処理されれば旧パスのファイルが消え、後なら新パスのファイルが消える。どの順でも取り除ける。
- **Trade-offs**: vault-manager の `remove` はパスだけを見て消す。新パスが旧パスの祖先になる改名（`/a/b` → `/a`）と自分の配下への改名（`/a` → `/a/b`）では、読み替えたパスの候補に、まだ移っていない別のページのパス（例: `/a/b/x` に対する `/a/b/b/x`）が入りうるので、同じ namespace にいる別のページのファイルが消えうる。パスだけでは区別できない。取り除き損ねると、権限を失った namespace に内容が残る（読めてはいけない人に読める）。取り除きすぎは、別のページのファイルが一時的に消えるだけで、そのページが次に更新されるか Vault を作り直せば戻る（「メタデータを保持」を選んだ改名では更新日時が変わらないので、ずれ検出は戻さない）。権限を外したページを早く確実に消すことを優先した。

### Decision 17: dispatcher は同じページのイベントを届いた順に処理し、フォルダの移動の前に判定中の処理を待つ

- **Context**: dispatcher は RenameGate の答えを待ってから instruction を積むので、判定のあいだに次のイベントやフォルダの移動が追い越しうる。
- **Selected Approach**: (1) 同じページのイベントは、ページごとの列（`runInPageOrder`）で届いた順に処理する。(2) `onBulkOperation`（`rename-prefix` を出す処理）は、判定中の処理（`inFlight`）が instruction を積み終えるのを待ってから、待機中の `upsert` の付け替えと `rename-prefix` の挿入を行う。
- **Rationale**: (1) がないと、先のイベントの `upsert` が後のイベントの `remove` より後に積まれ、取り除いたはずのファイルが戻る。(2) がないと、2 つのことが起きる。旧パスで判定された `upsert` がまだバッファに無いので、付け替えから漏れる。また、判定を待っている旧パスへの `remove` が、フォルダの移動の後に書かれる。待った後に始まる判定は、走っている改名に出会って保留になる。
- **Trade-offs**: 保留せずに書く場合のパスは DB のものなので、DB に入っていないページを dispatcher に渡すと `gone` になり、書かれない。

### Decision 18: ずれ検出と手動の再同期は、まとめて通す入口（`admitMany`）を、書き込む直前に呼ぶ

- **Context**: ずれ検出と手動の再同期は、多数のページを cursor で読んで書く。1 件ずつの `admit` は DB の往復が 1 件あたり 3 回ある。
- **Findings**: 1,000 ページでの実測で、1 件ずつの `admit`（約 0.84 ミリ秒/件）は、ずれ検出の 1 ページあたりの処理時間を約 33%、手動の再同期のまとめ書きでは約 4.7 倍分を足した。`admitMany` では 1,000 件で約 15 ミリ秒だった。
- **Selected Approach**: `admitMany` を作り、走っている改名の一覧を 1 回だけ読んで範囲の判定をメモリ上で行い、追記は改名ごとに 1 回にまとめる。呼ぶのは、ページを読んだときではなく書き込む直前とする（ずれ検出は 100 ページずつ判定してすぐ書き、手動の再同期は namespace ごとのまとめ書きを挿入する直前に呼ぶ）。
- **Rationale**: 読んだときに判定すると、書くまでのあいだに改名が始まった場合に、そのページが旧パスで書かれ、改名後のパスと両方が Vault に残る。
- **Trade-offs**: 手動の再同期は namespace のまとめ書き 1 回ごとに `admitMany` を 1 回呼ぶので、小さな namespace が多いほど呼び出しが増える。ずれ検出・再同期の watermark と処理件数の扱いは、それぞれ growi-vault-resilience / growi-vault-reconcile の design.md にある。判定してから書くまでのあいだ（手動の再同期では 1 回書くあいだ、ずれ検出では最大で 100 ページ分を書くあいだ）に改名が始まると、旧パスにファイルが残る。起きることを承知して残す。この隙間をなくすには、dispatcher が持つ待ち合わせ（判定から instruction を積み終えるまでを、フォルダの移動が待つ仕組み）を RenameGate に移し、ずれ検出と再同期もそれを通す必要がある。その手間は、起きる頻度に見合わない。残ったファイルは Vault の作り直しで消える（roadmap.md の「改名まわりの残りの食い違い」）。

### Decision 19: Vault の利用者は PAT だけで特定し、セッション cookie の利用者は使わない（要件 2.7）

- **Context**: `/vault.git` の route には express-session と passport が先に走るので、PAT が無くても、有効なセッション cookie があれば `req.user` が埋まり、その利用者としてクローンできた。
- **Alternatives Considered**:
  1. セッション cookie での clone も認め、design に書いて決まりにする
  2. PAT が無いときは、credential adapter が `req.user` を空にして後段に流し、`loginRequiredFactory` の `fallback` に 401 を返させる
  3. PAT が無いときは、credential adapter がその場で 401 を返す
- **Selected Approach**: 2。
- **Rationale**: 1 では、PAT を取り消しても、期限が切れても、ログイン中のセッションがあればクローンを続けられる。運用者は Vault へのアクセスを PAT で出し入れできると考えるので、この動きは意外である。監査記録にも、どちらで入ったかは残らない。普通の git はブラウザの cookie を送らないので、cookie でのクローンを使う正当な場面も見当たらない。3 は拒否の判断を adapter に持ち込み、「利用者必須の判断は `loginRequiredFactory` に任せる」という分担（要件 11）を崩す。2 なら adapter は「PAT から利用者を決める」役目だけを持ち、拒否は今までどおり後段が行う。
- **Trade-offs**: 見られる範囲は PAT でも cookie でも同じで（PAT のスコープは namespace の計算にまだ使っていない）、cookie でのクローンが権限を広げていたわけではない。この判断は、アクセスの出し入れを PAT に一本化するためのものである。

---

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| 認証情報のないクローンに頼っていた利用者（CI など）が、更新後に失敗する | 401 と `WWW-Authenticate` を返すので、git が認証情報を尋ねる。リリースノートに、PAT を発行すればよいことを書く |
| apps/app と vault-manager を別々に更新する | どちらを先に更新しても、認証情報のない要求に内容は渡らない。apps/app だけが新しいとき、gateway は 401 を返し、残った `anonymous-view` はだれにも配られない（vault-manager を更新した後の起動で消える）。vault-manager だけが新しいとき、古い gateway が送る `userId: null` を controller が 400 で拒否し、gateway はそれを 502 として返す。`anonymous-view` は起動時に消える。そのため更新の順番は問わない |
| 更新の前に、認証情報なしでクローンされた内容 | 取り消せない。リリースノートに書く |
| 別のプロセスで改名が始まった場合の、1 秒まとめている `upsert` | 同じプロセスの `upsert` は、`rename-prefix` を出すときに `retargetPendingUpserts` が新パスへ付け替えるが、別のプロセスで改名が始まった場合は付け替わらない。Vault は単一レプリカを前提にしている（growi-vault-ha の範囲）ので、既知の制約として残す |
| 共同編集（Yjs）の保存はページのイベントを出さない | 既存の制約。ずれ検出で拾う |
| 将来、だれかが認証情報のないクローンを足し直す | 型が `userId: string` なので、型検査で止まる。design.md の「再検証トリガー」に、先に決めるべきことを挙げている |

---

## References

- `.claude/rules/coding-style.md` — 「Make Invalid States Unrepresentable」
- `.kiro/specs/growi-vault-manager/research.md` — ゲスト用ビューの片付け、ref の削除方法
