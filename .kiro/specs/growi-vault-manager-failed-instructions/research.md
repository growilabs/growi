# Research & Design Decisions — growi-vault-manager-failed-instructions

> この spec は amend spec である。ここに書いた設計の理由は、最終タスクで `growi-vault-manager` の `research.md` に移す（`.claude/rules/spec-lifecycle.md`）。

## Summary

- **Feature**: `growi-vault-manager-failed-instructions`
- **Discovery Scope**: Extension（既存の vault-manager の指示処理を変える。外部ライブラリの追加は無い）
- **Key Findings**:
  - いまの vault-manager は、失敗した指示を未処理のまま残して次へ進み、次の起動で発行時刻の順に流し直す。これが「古い指示が新しい結果を上書きする」不具合の原因である。
  - 「諦めた」を表す状態は、いまのデータには無い。`processedAt` が null かどうかの 2 値しかなく、`attempts` は数えるだけで流し直しを止めない。
  - 指示を Vault に反映する処理（`commitAndUpdateRef`）は、ref を進めたあとで `vault_namespace_state` を更新する。この 2 つの間で失敗すると、ref は進んでいるのに指示は失敗に見える。
  - `grant-change-prefix` を除くと、どの指示も「1 つの namespace に commit を 1 回だけ書く」か「commit を書かない（`reset-all`）」のどちらかになる。途中まで進んだ反映の続きを、1 つの処理として表せる。

## Research Log

### 失敗した指示の今の流れ

- **Context**: 直す不具合の原因を、コードで確かめる。
- **Sources Consulted**: `apps/growi-vault-manager/src/services/vault-instruction-watcher.ts`、`models/vault-instruction.ts`
- **Findings**:
  - `processInstruction` は、失敗すると `recordFailure`（`attempts` を 1 増やし `lastError` を書く）を呼び、`'failed'` を返して終わる。呼び出し側は次の指示へ進む。
  - 起動時の流し直し（`runDrain`）は `find({ processedAt: null }).sort({ issuedAt: 1 })` を順に処理する。失敗した指示を除く条件は無い。
  - `DEAD_LETTER_THRESHOLD = 5` は、`attempts` がちょうど 5 になったときにエラーログを 1 回出すだけである。
  - `issuedAt` が同じ指示どうしの順番を決める第 2 のキーが無い。apps/app は複数の指示を同時に書くので、同じ時刻になることがある。
  - 流し直しの最中に届いた指示は、届いた時点で読んだ文書をそのまま保持して、流し直しのあとで処理する。流し直しが同じ指示を先に処理していても、保持している文書の `processedAt` は null のままなので、同じ指示をもう一度処理する。
- **Implications**: 「諦めた」状態の追加、流し直しの条件の変更、同時刻の順番の固定、処理の直前に指示を読み直すこと、の 4 つが要る。

### 反映の途中で失敗する境目

- **Context**: 方針「適用と処理済みの記録を分ける」が、反映の処理の内側でも成り立つかを確かめる。
- **Sources Consulted**: `vault-namespace-builder.ts` の `commitAndUpdateRef`、`models/vault-namespace-state.ts` の `upsertNamespace`
- **Findings**:
  - 順番は、ref の読み取り → commit の作成 → `updateRef` → `upsertNamespace`（`commitOid` を書き、`version` を 1 増やす）。
  - `updateRef` のあとで `upsertNamespace` が失敗すると、例外が上がり、指示は失敗として扱われる。このとき反映をやり直すと、すでに進んだ ref の上にもう一度同じ変更を重ねる。ほとんどの指示は同じ結果に収束するが、移動先が移動元の配下にある `rename-prefix`（`/a` → `/a/b`）は、フォルダがもう一段深くなる。
  - `version` が進まないままだと、`VaultViewComposer` は変更に気づかず、古いビューを返し続ける。
- **Implications**: 「ref は進んだが状態の記録が残っている」ことを、失敗の種類として区別して上に伝え、再試行では反映をやり直さずに記録の続きだけを行う。

### 指示を受け取る接続のエラー

- **Context**: 要件 7（つなぎ直し）の設計の前提を確かめる。
- **Sources Consulted**: `vault-instruction-watcher.ts` の `attachChangeStreamListener` と `start`、`models/vault-instruction.ts` の `watchInserts`
- **Findings**:
  - change stream の `error` はログに出すだけである。つなぎ直しも、プロセスの終了もしない。
  - 起動の手順は、保存した再開位置（resume token）を読む → その位置から change stream を開く → 受け取りの処理を付ける → 未処理の指示を流し直す、の順である。この手順は、つなぎ直しにもそのまま使える。
  - 再開位置が古すぎて使えない場合、その位置から開いた change stream はエラーになる。いまのコードは、この場合に再開位置を捨てる処理を持たない。
- **Implications**: つなぎ直しは「起動の手順をもう一度実行する」ことで実現する。使えない再開位置を捨てる処理が要る。
- **実測で確かめたこと**（タスク 4.1。MongoDB 8.2.7、ドライバ 4.17.2）:
  - サーバーの時刻 T を取り、そのあとで指示を書き、さらに別の書き込みを挟んでから、T を開始の時刻にして change stream を開くと、その指示は必ず届いた（20 回の繰り返しを含むテスト）。開始の位置を指定しない場合は届かない。
  - 開始の時刻は「その時刻を含む」。ある指示の書き込みの時刻ちょうどから開くと、その指示が届く。ドライバの型定義のコメントは「そのあとから」と書いているが、実測は異なる。
  - でたらめな再開位置で開くと、すぐに `close`、続けて `error` が出て（この順番。タスク 4.4 で実測）、接続は閉じる。ドライバは自分ではつなぎ直さない。別のコレクションの再開位置で開くと、最初の指示が届くまで何も起きず、届いた時点で `error` になる。
  - サーバー側で cursor を打ち切る（`killCursors` / `killOp`）と、`close` だけが出て、`error` は出ない。接続は閉じた状態にもならず、以後の指示は届かない。コレクションを消した場合も `close` だけが出る。
  - 指示を書く処理が戻るより先に、その指示の変更の通知が届くことがある（200 回に 1 回）。テストでは、指示の識別子を書く前に決めておく。
- **確かめていないこと**: 古すぎて oplog から消えた再開位置で開いた場合の動き（作れなかった）。ドライバが自分でつなぎ直す種類のエラー（ネットワークの切断など）が、本当に `error` を出さずに復旧するかどうか（ソースを読んだだけで、起こせなかった）。
- **T の取り方**: `ping` が返す時刻は、ほかの処理が時刻だけ先に確保してまだ確定していない書き込みを追い越すことがありうる（理屈の上の懸念。軽い確認では 1 件も起きなかった）。その書き込みは、流し直しからも接続からも届かない。過半数に確定した時点を T にすれば、T より前の書き込みは必ず確定している。タスク 4.2 で T の取り方をこちらに変え、テストで確かめる。

### `grant-change-prefix` の利用箇所

- **Context**: 削除で触る場所を特定する。
- **Sources Consulted**: リポジトリ全体の検索（`grant-change-prefix`、`fromNamespace`）
- **Findings**:
  - コード: `packages/core/src/interfaces/vault/vault-instruction.ts`（指示の種類の型と `fromNamespace`）、apps/app の `models/vault-instruction.ts`・`services/vault-dispatcher.ts`（とその spec）・`server/index.ts`（コメント）、vault-manager の `models/vault-instruction.ts`・`services/vault-namespace-builder.ts`（とその spec）・`README.md`。
  - spec: `growi-vault-manager`（requirements / design）、`growi-vault-gateway`（design）、`growi-vault`（design の「6 op」）、`growi-vault-resilience` と `growi-vault-reconcile`（「既存 op の挙動を変えない」という列挙の中に名前がある）。
  - `growi-vault-gateway` の design.md は、すでに「`grant-change-prefix` は現状は使用していない」と書いている。
- **Implications**: 下流の spec の列挙は、名前を除くだけでよい（その spec の契約は変わらない）。

### 下流の spec が「失敗した指示は流し直される」に頼っているか

- **Context**: Revalidation Triggers に何を書くかを決める。
- **Sources Consulted**: `growi-vault-resilience` と `growi-vault-reconcile` の requirements / design
- **Findings**:
  - `growi-vault-resilience` のずれ検出は、ページの更新日時をもとに `bulk-upsert` を発行する。失敗した指示の流し直しには頼っていない。
  - `growi-vault-reconcile` の design.md は「outbox の processedAt + ack 機構で attempts 重複は許容範囲」と書いているが、流し直しそのものを前提にした記述は無い。
  - どちらも、`bulk-upsert` が版の見つからないページに空のファイルを書くことには頼っていない。
- **Implications**: 下流の契約は変わらない。ただし「諦めた指示は二度と流し直されない」ことは、下流の spec を読む人が知っておくべき前提なので、Revalidation Triggers に書く。

## Architecture Pattern Evaluation

| 案 | 内容 | 良い点 | 懸念 | 判断 |
|---|---|---|---|---|
| その場で再試行し、使い切ったら諦める | 失敗した指示を約 1 分再試行し、その間は後続を止める | 一時的な失敗で順番が入れ替わらない。コードが小さい | 成功しない指示が 1 件あると、後続が約 1 分止まる | 採用（ユーザーが 2026-11-27 に決定） |
| 位置で判定して捨てる | あとから同じ namespace・同じファイルの位置に成功した指示があれば、失敗した指示を捨てる | 後続を止めない | 指示の種類ごとに対象のパスを取り出す処理と、`bulk-upsert`・`rename-prefix` との照合が要り、コードが大きく増える | 不採用 |

## Design Decisions

### Decision: 「諦めた」は `abandonedAt` という日時の項目で記録する

- **Context**: 要件 2.2・2.3・2.4・4.3。「諦めた」を「処理済み」と区別し、流し直しから外し、一定期間残す。
- **Alternatives Considered**:
  1. `processedAt` を入れて、別の項目で「諦めた」と印を付ける — 流し直しの条件は変えずに済むが、「処理済み」と同じ 24 時間で消える。「処理済み」を数えている箇所が、諦めた指示を成功として数える。
  2. `status` という 1 つの項目に状態をまとめる — 状態の組み合わせの誤りは起きないが、`processedAt` を前提にした既存の索引・TTL・apps/app 側のコードをすべて変えることになる。
  3. `abandonedAt: Date | null` を足す — 既存の項目と索引はそのまま使える。
- **Selected Approach**: 案 3。流し直しの条件は `{ processedAt: null, abandonedAt: null }` にする。`abandonedAt` に TTL 索引（30 日）を付ける。
- **Rationale**: 変更が最も小さい。項目の無い古い文書は `abandonedAt: null` の条件に一致するので、データの移行が要らない。
- **Trade-offs**: `processedAt` と `abandonedAt` の両方が入った文書を、型では防げない。書き込む箇所を `markProcessed` と `markAbandoned` の 2 つに限ることで防ぐ。
- **Follow-up**: 30 日という保持期間は、管理者が週次や月次で確認しても間に合う長さとして選んだ。根拠になる運用の実績は無い。

### Decision: 試行回数は、諦めるときにだけ DB に書く

- **Context**: 要件 5。更新の前に失敗して残った指示（流し直さない）と、新しい版で再試行の最中に停止して残った指示（流し直す）を、区別する必要がある。
- **Alternatives Considered**:
  1. `vault_sync_state` に「移行済み」の印を持ち、最初の起動で 1 回だけ古い失敗を諦める — 印の管理が増える。古い版に戻してから再び上げた場合に、印が合わなくなる。
  2. 再試行のたびに `attempts` を書くのをやめ、諦めるときに `abandonedAt` と一緒に書く — 新しい版では「未処理で、諦めてもおらず、`attempts` が 1 以上」という文書が生まれなくなる。この形の文書は、古い版が残したものだけになる。
- **Selected Approach**: 案 2。起動時の流し直しの前に、`{ processedAt: null, abandonedAt: null, attempts: { $gte: 1 } }` の指示をまとめて「諦めた」にする。
- **Rationale**: 印が要らず、何度実行しても結果が同じである。古い版に戻してから上げ直しても正しく動く。
- **Trade-offs**: 再試行中の回数が DB に残らない。再試行の様子は、ログで確認する。

### Decision: 再試行の実行は 1 つの関数にまとめ、4 つの場面で使う

- **Context**: 要件 1（反映の再試行）、要件 1.5・2.1（記録の再試行）、要件 3.4（成功するまでの再試行）、要件 7（つなぎ直し）。どれも「間隔を空けて繰り返し、停止を求められたら打ち切る」である。
- **Selected Approach**: `retryWithBackoff(step, { schedule, signal })` を 1 つ作る。間隔の並びと「最後の間隔を繰り返すか」を引数で受け取る。待ち時間の関数も引数で差し替えられるようにし、テストでは実際には待たない。
- **Rationale**: 場面ごとに再試行のループを書くと、打ち切りの扱いがずれる。
- **Trade-offs**: なし。

### Decision: 処理済みの記録と「諦めた」の記録は、成功するまで再試行する

- **Context**: 要件 1.5。反映には成功したが、処理済みの記録に失敗した場合。
- **Alternatives Considered**:
  1. 記録の再試行も約 1 分で打ち切る — 打ち切ると、指示は未処理のまま残り、次の起動で流し直される。これは、直そうとしている不具合と同じ形である。
  2. 記録は、成功するか停止を求められるまで続ける。
- **Selected Approach**: 案 2。
- **Rationale**: 記録に失敗するのは DB に書けないときであり、そのときは後続の指示も処理できない（指示も版も DB から読む）。先へ進めても得るものが無い。
- **Trade-offs**: 反映に成功したあと、記録の再試行の最中に停止した場合は、指示が未処理のまま残り、次の起動で反映がもう一度行われる。後続の指示は止まっていたので順番は保たれるが、移動先が移動元の配下にある `rename-prefix` だけは、フォルダがもう一段深くなる（`growi-vault-manager` の要件 2.7 の例外のまま）。この場合を防ぐには、反映済みかどうかを Vault 側の記録から判定する仕組みが要る。発生する条件が狭い（DB に書けない状態が続いている間に停止し、かつ自分の配下への改名である）ので、この spec では扱わない。

### Decision: ref が進んだあとの失敗は、種類を分けて上に伝える

- **Context**: 「反映の途中で失敗する境目」の調査結果。
- **Alternatives Considered**:
  1. 何もしない — 反映をやり直すので、自分の配下への `rename-prefix` でフォルダが深くなる。
  2. commit のメッセージに指示の識別子を書き、反映の前に「この指示はすでに反映済みか」を調べる — 再起動をまたいでも効くが、指示ごとに commit を 1 回読む処理が増え、squash でメッセージが消えると効かない。
  3. `commitAndUpdateRef` が、ref を進めたあとの失敗を専用のエラー（続きの処理を持つ）として投げる。再試行では、反映の代わりにその続きを実行する。
- **Selected Approach**: 案 3。
- **Rationale**: `grant-change-prefix` を除くと、どの指示も commit を 1 回しか書かないので、「続き」は `upsertNamespace` の 1 回だけになる。追加するコードが小さい。
- **Trade-offs**: 再起動をまたぐ場合には効かない（前の Decision の Trade-offs と同じ狭い条件）。

### Decision: 方針の無い種類の指示は、再試行せずに諦める

- **Context**: 要件 3.6・6.4。DB に残った `grant-change-prefix` や、将来 apps/app だけが先に更新された場合の未知の種類。
- **Selected Approach**: DB から読んだ `op` の文字列を、方針の表で引く。表に無ければ、反映を試みずに「諦めた」と記録する。表にあった場合だけ、型の付いた指示に変換して反映の処理に渡す。
- **Rationale**: 再試行しても結果は変わらない。約 1 分のあいだ後続を止める理由が無い。これは失敗の原因による分類（要件 2.6 で禁止）ではなく、指示の入口での検査である。
- **Trade-offs**: なし。

### Decision: つなぎ直しは、起動の手順をもう一度実行する

- **Context**: 要件 7。
- **Alternatives Considered**:
  1. エラーが起きたらプロセスを終了し、コンテナの再起動に任せる — コードは最も小さいが、クローンの配信も一緒に止まる。再起動の設定が無い環境では止まったままになる。
  2. change stream だけを開き直し、流し直しはしない — 再開位置が使えないときに、切れていた間の指示を取りこぼす。
  3. 「再開位置を読む → 開く → 受け取りの処理を付ける → 未処理を流し直す」を、つなぎ直しでも実行する。
- **Selected Approach**: 案 3。つなぎ直しは、指示を処理している 1 本の列につなぐ。処理中の指示（再試行を含む）が終わってから始まる。
- **Rationale**: 取りこぼしを防ぐ仕組み（流し直し）がすでにあり、それを使うのが最も確実である。
- **Trade-offs**: 再開位置が使えない場合に備えて、「保存した再開位置で開いた接続が、指示を 1 件も受け取らないうちに再びエラーになったら、再開位置を捨てて開き直す」という処理が要る。

### Decision: 流し直しの順番に、第 2 のキーとして `_id` を足す

- **Context**: `issuedAt` が同じ指示どうしの順番が決まっていない。
- **Selected Approach**: `sort({ issuedAt: 1, _id: 1 })`。
- **Rationale**: この spec の目的は「指示が発行された順のまま反映されること」であり、同じ時刻の指示の順番が実行のたびに変わりうる状態は、その目的に反する。変更は 1 行である。
- **Trade-offs**: `_id`（ObjectId）は、同じプロセスが発行した指示については発行の順になるが、別のプロセスが同じ秒に発行した指示については、発行の順を保証しない。順番が毎回同じになることだけを保証する。

### Decision: `bulk-upsert` は、版の見つからないページを飛ばす

- **Context**: 要件 8。
- **Alternatives Considered**:
  1. 指示全体を失敗にする — 1 ページのせいで、まとめて送った全ページの更新を諦めることになる。
  2. 版の見つからないページを飛ばし、残りを反映する。
- **Selected Approach**: 案 2。飛ばしたページは警告としてログに出す。
- **Rationale**: `bulk-upsert` は、初期構築・再同期・ずれ検出が発行する。発行から処理までの間にページが消えることは普通に起きる。
- **Trade-offs**: 1 件ずつの `upsert` は同じ場面で失敗する（要件 8.6）ので、2 つの指示で扱いが違う。`upsert` は「そのページを今すぐ反映する」指示なので、反映できないことを失敗として残すほうが、管理者にとって分かりやすい。

## Risks & Mitigations

- 成功しない指示が続けて届くと、1 件ごとに約 1 分ずつ後続が止まる — 「諦めた」のエラーログと統計の件数で気づけるようにする。原因の分類はしない（ユーザーの方針）。
- `reset-all` が成功しない間、すべての指示が止まる — 意図した動きである（先へ進むと Vault の中身が壊れる）。再試行が続いていることを、エラーログで繰り返し知らせる。
- 再開位置なしで開く change stream が、指示を取りこぼす可能性 — 実装のタスクで、実際の MongoDB を使った結合テストで確かめる。取りこぼす場合は、設計に戻る。
- 「Vault 改善 3」の作業が同じファイル（`vault-namespace-builder.ts`）を触る可能性 — この spec が片付くまで、向こうの作業は止まっている（ユーザーに確認済み、2026-11-27）。

## References

- `.claude/rules/spec-lifecycle.md` — amend spec の進め方
- `.kiro/specs/growi-vault-manager/research.md` — Decision I（`rename-prefix` の合成と、2 回適用したときの結果）
- `.kiro/specs/growi-vault-gateway/research.md` — Decision 9（1 回の改名につき namespace ごとに 1 件だけ発行する）
