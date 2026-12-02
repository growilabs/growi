# Research & Design Decisions — growi-vault-gateway

> 本ファイルは、gateway が「利用者を特定できないリクエストを通さない」ことの選定根拠を記録する。umbrella spec の `.kiro/specs/growi-vault/research.md` がアーキテクチャ全体の選定根拠を持つ。起動時の片付けと ref の消し方は `.kiro/specs/growi-vault-manager/research.md` にある。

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
- **Implications**: 「認証情報なし」と「無効な認証情報」を同じに扱って後段に流すと、無効な PAT に cookie の利用者が重なって通ってしまう。次の Decision 5 の根拠になる。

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

- **Context**: PAT が無く、ログイン中のセッションも無いリクエストの 401 は `loginRequiredFactory(crowi, false, …)` が返す。では、無効な認証情報のリクエストも後段に流して同じ所で拒否できるのか。
- **Alternatives Considered**:
  1. 無効な PAT のときは credential adapter が、その場で 401 を返して終わる（`next()` を呼ばない）
  2. 無効な PAT は `req.user` を設定せずに後段へ流し、`loginRequiredFactory` に拒否させる
- **Selected Approach**: 1。
- **Rationale**: 2 は、セッション cookie 付きのリクエストで、passport が先に埋めた `req.user`（cookie の利用者）が残ったまま後段に進み、無効な PAT を送ったのに cookie の利用者として通る。PAT の検証が通らなかった時点で、そのリクエストは終わらせる必要がある。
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
- **Trade-offs**: 改名の処理中に、まだ改名されていない descendant を編集すると、DB ではそのページはまだ旧パスにあるが、Vault ではディレクトリがすでに移っている。そのまま旧パスに書くと旧パスにファイルが残るので、改名が終わるまで新パスに書き換える（Decision 10）。ページツリーに載っていない未変換のページが、改名されたページと同じ namespace の旧パスの下にあると、ファイルだけが移動する。v4 と再開では、指示の数が（残りの）descendants の数に比例する。再開で、まだ動いていないページの旧パスが、中断の前に動いた別のページの新しいパスと同じだと、`remove` がそのページのファイルを消す（自分の配下への改名で、改名先の下にもとからページがあった場合に限られる）。防ぐには、ほかのページがいるパスのファイルを消さない `remove` が要るので、ここでは扱わない。

### Decision 10: 改名の処理中の編集は、メモリ上の記録で新パスへ書き換える（要件 4.9）

- **Context**: Decision 9 の 3 では、ある namespace の `rename-prefix` を出した後も、改名がまだ届いていない descendants は DB では旧パスにある。その間にそのページが編集されると、dispatcher は旧パスで `upsert` を出し、Vault の旧パスにファイルが残る。改名の処理中も、改名・削除・複製は `canOperate` で拒否されるが、編集は拒否されない。
- **Alternatives Considered**:
  1. 編集のたびに、DB の `pageoperations` を引いて、進行中の改名の配下かを調べる
  2. dispatcher が、`rename-prefix` を出した namespace と旧 prefix・新 prefix を改名ごとにメモリに持ち、改名が終わるまでパスを書き換える
  3. 改名が終わった後で、旧 prefix の配下に残ったファイルを消す
- **Selected Approach**: 2。改名の終わりは、page service が `renameDescendantsSettled` で `operation` を渡して知らせる。
- **Rationale**: 書き換えてよいのは「`rename-prefix` をもう出した namespace」に限られ、それは DB に記録されていない（1 では判定できず、すべての保存に問い合わせが加わる）。3 は vault-manager に新しい op が要り、改名の後に旧 prefix の下に作られたページとの区別も要る。2 は、プロセスが止まると記録が消えるが、止まった改名の再開は 1 ページずつ移す（Decision 9 の 4）ので、編集はもともと正しい位置に書かれる。単一レプリカが前提なので、別のプロセスに届いた編集を考えなくてよい。
- **Trade-offs**: 改名が失敗して終わった後は書き換えないので、その後の編集は旧パスに書かれる。この場合は DB と Vault がすでに食い違っており、Vault の作り直しで直す。自分の配下への改名（`/a` → `/a/b`）では、新パスの配下にあるパスは書き換えない。そこにあるのは、改名されたページ自身と、すでに移った descendants だからである。改名の前から `/a/b` の下にあって、まだ移っていない descendant だけは、パスだけでは区別できないので旧パスに書かれる（Decision 9 の、改名先の下にもとからページがあった場合と同じく、作り直しで直す）。

---

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| 認証情報のないクローンに頼っていた利用者（CI など）が、更新後に失敗する | 401 と `WWW-Authenticate` を返すので、git が認証情報を尋ねる。リリースノートに、PAT を発行すればよいことを書く |
| apps/app と vault-manager を別々に更新する | どちらを先に更新しても、認証情報のない要求に内容は渡らない。apps/app だけが新しいとき、gateway は 401 を返し、残った `anonymous-view` はだれにも配られない（vault-manager を更新した後の起動で消える）。vault-manager だけが新しいとき、古い gateway が送る `userId: null` を controller が 400 で拒否し、gateway はそれを 502 として返す。`anonymous-view` は起動時に消える。そのため更新の順番は問わない |
| 更新の前に、認証情報なしでクローンされた内容 | 取り消せない。リリースノートに書く |
| 将来、だれかが認証情報のないクローンを足し直す | 型が `userId: string` なので、型検査で止まる。design.md の「再検証トリガー」に、先に決めるべきことを挙げている |

---

## References

- `.claude/rules/coding-style.md` — 「Make Invalid States Unrepresentable」
- `.kiro/specs/growi-vault-manager/research.md` — ゲスト用ビューの片付け、ref の削除方法
