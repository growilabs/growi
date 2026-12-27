# Research & Design Decisions — growi-vault-manager

> umbrella spec の `.kiro/specs/growi-vault/research.md` がアーキテクチャ全体の選定根拠（Decision 1–8）を持つ。本ファイルは vault-manager 実装フェーズ以降に判明した調査結果と、この spec の範囲で下した設計判断を記録する。

## Summary

実装後の調査で、要件 5.4 が前提にしていた「`uploadpack.allowAnySHA1InWant=false`（git の既定値）を維持すればビューに広告していない object は取得できない」が **commit にしか当てはまらない**ことが実測で判明した。umbrella の Decision 3（namespace モデル採用）が「namespace 分離で per-user の可視範囲を表現する」としていた前提のうち、**読み取りの遮断は git 側が提供していない**部分に相当する。対策として、upload-pack を起動する前に要求された object を検査する層を GitProxyController に置いた（要件 5.6–5.8）。

あわせて #11595（clone の転送量を絞る手段が README 通りに動かない）の残件として、転送量を絞る方式を決めた。git の絞り込み指定のうち `sparse:oid` だけが除外をサーバ側で適用して 1 リクエストで完結するため、上記の検査を無変更で通る。他の指定は object を ID で名指しする経路を必要とするため通らず、`uploadpack.allowFilter` が種類ごとに分けられないことから、受理してしまう分は同じ検査で拒否する（要件 5.9–5.11）。

失敗した instruction の扱いを決めた（要件 13〜18、Decision J〜W）。失敗した instruction を未処理のまま残して次の起動で流し直すと、古い失敗した instruction が、あとから成功した新しい instruction の結果を上書きする。そこで「諦めた」（`abandonedAt`）という状態を足し、諦めた instruction を二度と流し直さないようにした。あわせて、change stream が壊れたあとのつなぎ直しを決めた。いまの instruction の種類は `place-pages`・`reconcile`・`rebuild` で、反映の失敗は、待ってから列の最後へ積み直して諦めない（growi-vault-page-placement の research.md の Decision P5）。その場で続けるのは、ref が進んだあとの状態の記録の失敗だけである（Decision O）。諦めるのは、反映しない種類と payload の形が違う instruction だけである（Decision P）。

大きな wiki の初期構築で vault-manager が 256〜768Mi のメモリ上限で OOMKilled になり、instruction の処理も非常に遅くなった。主な原因は、gc が bare repo を pack にまとめたあと、isomorphic-git が tree を 1 つ読むたびに pack 全体をメモリに読み込んでいたことだった。tree の読み取りを長く動かす `git cat-file --batch` に移し、あわせて tree の書き込みをディレクトリごとにまとめ、revision の本文を読みながら書くようにし、V8 の heap に上限を付けた（Decision X〜AA）。

---

## Research Log

### `GIT_NAMESPACE` は読み取りの隔離にならない（2026-07-28 実測 / git 2.49.0）

**調べた動機**: #11595（clone の転送量を絞る手段が README 通りに動かない）で、`--filter=blob:none` を有効化できるかを検討する過程で、要件 5.4 の保証範囲を確認する必要が生じた。

**方法**: 2 つのビュー（`nsA` / `nsB`）を持つ bare repo を作り、`spawnUploadPack()` と同じ形（`GIT_NAMESPACE=nsA` を設定した `git upload-pack --stateless-rpc`）で起動したプロセスの標準入力に、`nsB` 側の object の ID を「これが欲しい」という要求として送った。git の通信手順を直接組み立てるクライアント（Node で約 40 行）を用いた。

| 要求した object | 結果 |
|---|---|
| `nsA` の中のファイル 1 個の中身（ref では広告されていないもの） | 受け取れる |
| **`nsB` の中のファイル 1 個の中身** | **受け取れる。中身をそのまま復元できた** |
| **`nsB` のディレクトリ 1 個分の一覧** | **受け取れる** |
| **どの履歴からも参照されなくなった、消し忘れのファイルの中身** | **受け取れる** |
| `nsB` の commit | `ERR upload-pack: not our ref <ID>` で拒否される |

ディレクトリ 1 個分の一覧が取れると、そこに並んでいるファイル名（＝ページのパス）と各ファイルの中身の ID が得られるため、同じ手順の繰り返しで部分木を丸ごと読み出せる。

**原因**: git が「広告していない object を要求されたとき、それが本当にこのビューからたどれるか」を確かめる処理は commit を前提に作られており、ファイルの中身やディレクトリの一覧を渡された場合は実質的に何も確認しない。`GIT_NAMESPACE` は ref の広告範囲を絞るだけで、object の保管領域はビュー間で共有されたままである（この共有は同一本文の重複排除という設計上の利点でもある。umbrella Decision 4）。

**上流の位置づけ**: git 側は仕様通りの動作で、`gitnamespaces(7)` に明記されている。

> namespaces on a server are not effective for read access control; you should only grant read access to a namespace to clients that you would trust with read access to the entire repository.
>
> （サーバ上の namespace は読み取りのアクセス制御には有効ではない。namespace への読み取りを許すのは、リポジトリ全体の読み取りを許してよい相手だけにすべきである。）

したがって **git の設定変更では解決できない**。

**修正前の悪用条件**: 素の git コマンドでは踏めない。サーバが「広告していない object を要求してよい」という合図（`allow-reachable-sha1-in-want`）を出していないため、git クライアントが要求を送る前に自ら諦める（`error: Server does not allow request for unadvertised object <ID>`）。git の通信手順を直接扱うクライアントが必要で、サーバ側には拒否のログも残らなかった。`VAULT_ENABLED` は既定 false なので、影響は vault を明示的に有効化した環境に限られる。object の ID を知る必要があるが、以前アクセスできたときに clone して ID を控えていた元メンバー、public から非公開へ変更したページは現実的な経路である。他のビューから参照されている object は gc でも削除されない。

### 検査 1 回のコストと、規模が増えたときの挙動（実測）

20,000 ページ・1,001 commit のビューを持つ bare repo（view ref 5,000 本を含む）で計測。

| 測ったもの | 結果 |
|---|---|
| `merge-base --is-ancestor` — 正常な clone の要求 | 1〜2 ms |
| 同 — 1,001 commit 前の祖先（祖先判定の最悪ケース） | 2 ms |
| 同 — 他ビューの commit（非祖先の確定に commit を全走査） | 2 ms |
| 同 — blob / tree / 存在しない ID（commit でないので即失敗） | 1 ms |
| view ref を 5,000 本にしたときの検査 1 回 | 1 ms（変化なし） |
| 同条件の `upload-pack --advertise-refs`（既存経路） | 1 ms（変化なし） |

**規模が増えても悪化しない理由**: `merge-base` が読むのは commit だけで、tree も blob も開かない。したがってページ数は無関係。ビューの commit chain は squash の対象外で、変化のあった取得のたびに 1 commit 伸び、長さに上限は無い（`.kiro/specs/growi-vault/roadmap.md` の「ビューの履歴が残り続けること」）。実測は 1,001 commit 前の祖先で 2 ms で、それより長い chain は測っていない。ビューの数（＝利用者数）は ref 名の解決だけに関わり、解決は loose ref のファイルを 1 つ読むだけなので 5,000 本でも変わらない（ref は常に loose で保つ。design.md の VaultMaintenanceScheduler を参照）。長期運用で伸びるのは object の総数だが、commit の解決は pack index の探索 1 回で済む（loose object 蓄積による劣化は既存の gc が受け持つ）。

**未計測**: 同時 clone が多数走るときのスループット、GB 規模の object store（計測に用いた pack は 1.85 MiB）。前者は追加コストが POST 1 回あたり直列 1 プロセス（約 2 ms）で、同経路の `upload-pack` 本体（clone 1 回あたり数百 ms）より小さいという推論にとどまる。

### 要求件数による処理量の増幅（実測）

検査は要求 1 件ごとに git を 1 プロセス起動するが、**要求の件数を決めるのはクライアント**である。want 区間の上限 64 KiB には want 行が約 1,310 行入り、素朴に `Promise.all` で並列化した初版は 1 リクエストで **git プロセス 1,310 個の同時起動・1.3 秒**を引き起こせた（in-process カウンタで同時ピーク 1,310 を確認）。Decision C の上限を入れた後の実測:

| リクエストの形 | 所要 | git プロセス同時ピーク |
|---|---|---|
| 正常な clone（要求 1 件） | 5 ms | 1 |
| 同一 ID を 1,310 回 | 3 ms | 1 |
| 異なる ID を 1,310 件 | 0 ms（検査せず拒否） | 0 |
| 異なる ID を 64 件（上限ぎりぎり） | 141 ms | 1 |

### 転送量を絞る手段 — git の絞り込み指定の比較（2026-07-29 実測 / git 2.49.0）

**調べた動機**: #11595 の残件。README が案内していた 2 つの手段（`--filter=blob:none` と cone mode の sparse-checkout）がどちらも動かず、長く運用した wiki の clone を小さくする手段が実質存在しなかった。

**方法**: `wiki/` 配下 15,000 ページ ＋ `user/` 配下 5,000 ページを持つビュー（親なし commit 1 個で、履歴の無い状態）の bare repo を作り、GitProxyController と同じ形（`GIT_NAMESPACE` を設定した `git upload-pack --stateless-rpc`）で起動する最小の HTTP サーバに実際の `git clone` を当てて、サーバが書き出したバイト数・クライアントが送った本文・要求された object の件数を数えた。

| 手段 | HTTP のやりとり | クライアントが送る本文 | 要求 object 件数 | 転送量 | 削減 |
|---|---|---|---|---|---|
| 通常の clone | 1 回 | 183 B | 1 | 6,269,214 | — |
| `--filter=blob:none` ＋ sparse-checkout | 2 回 | 210 B → **359,260 B（圧縮済み）** | 1 → **15,000** | 4,815,233 | 23.2% |
| **`--filter=sparse:oid=<blob>` ＋ sparse-checkout** | **1 回** | **252 B** | **1** | 4,815,099 | 23.2% |
| `user/` を外したビュー用ブランチを配る（採用せず） | 1 回 | 195 B | 1 | 4,690,525 | 25.2% |
| `--depth=1` | 1 回 | — | — | 削減なし | — |

**分かったこと 3 点**:

1. **`blob:none` の 2 回目のリクエストは圧縮されて届く。** git クライアントは HTTP リクエスト本文が大きいと `Content-Encoding: gzip` を付ける（750,160 B → 359,260 B）。マージ済みの `parseWantSection` に実物を通すと、圧縮された形は `malformed pkt-line length prefix`、展開した形も `want section exceeds the size a git client would send`（64 KiB 上限）で拒否される。`upload-pack` 自身も圧縮された本文は読めず `fatal: protocol error: bad line length character` で落ちるため、通すなら proxy 側での展開が前提になる。
2. **`sparse:oid` は遅延取得を発生させない。** 除外がサーバ側で適用されるため、クライアントは 1 回目の応答で checkout に必要なものを全部受け取る。要求は commit 1 件で、マージ済みの検査をそのまま通る（実物の本文 252 バイトを `parseWantSection` に通して `complete` / want 1 件を確認）。必要なサーバ設定は `uploadpack.allowFilter=true` のみで、`allowReachableSHA1InWant` は不要。
3. **`allowFilter` を有効にすると `blob:none` の失敗の仕方が悪化する。** 有効化前は `warning: filtering not recognized by server, ignoring` で全量転送になり、clone は使える状態で終わる。有効化後（かつ object を ID で名指しする経路を許さない状態）では `error: Server does not allow request for unadvertised object <ID>` が数千行続いたのち `warning: Clone succeeded, but checkout failed.` で終了コード 128・作業ツリー 0 件になる。

**副産物 2 点**:

- `--filter=sparse:oid` に他人のページの blob を指定すると応答サイズが変わる（正規のパターン 4,815,099 B / 他人のページを指定 488,217 B / 何にも一致しないパターン 488,167 B）。object の ID を知っている相手に、その内容についてのわずかな手がかりを与える。
- `sparse:path`（サーバ上のパスをクライアントが指定する形式）は git 側で削除済み（`fatal: sparse:path filters support has been dropped`）。同じ理由（クライアントがサーバ上の任意のファイルを名指しできる）による。

---

### gc と object の再利用（2026-11-25 実測 / git 2.55.0 / isomorphic-git 1.38.6）

**調べたこと**: 書き込みが既存の object を再利用した後、ref がそれを指す前に `git gc --prune=2.weeks.ago` が走ると、その object が消されるか。

**方法**: bare repo に blob を書き、loose ファイルの更新時刻を 3 週間前にしてから、同じ内容をもう一度 `writeBlob` し、どの ref からも参照しないまま gc を実行した。

| 場合 | gc の後 |
|---|---|
| loose ファイルがあり、書き込みが再利用した（修正前） | **消えた** |
| pack の中にだけあり（`gc --prune=never` で cruft pack に入れた）、書き込みが再利用した | 残った |
| loose ファイルがあり、どの書き込みも再利用しなかった（対照） | 消えた |

**分かったこと**:
- isomorphic-git の `writeObjectLoose` は、loose ファイルがあれば書き込みを省き、更新時刻も変えない。gc は更新時刻だけで古さを判定するので、再利用された object を「2 週間使われていない」と扱う
- pack の中にしかない object は、isomorphic-git が pack を見ずに loose ファイルを新しく書く。git は loose ファイルと cruft pack の記録のうち新しい方の時刻を使うので、消されない
- git は、新しい object からたどれる object も残す。そのため、tree と commit（毎回新しく作られる）を書いた後に gc が走る場合は、再利用した blob も残る。消えるのは、再利用の確認から commit の書き込みまでの間に gc の判定が入った場合に限られる

### 失敗した instruction を流し直すと、古い内容が新しい内容を上書きする（2026-11-27 調査）

**調べた動機**: 「ページを版 1 に更新」が失敗し、「版 2 に更新」が成功したあと、再起動で「版 1 に更新」が流し直されて、Vault の中身が版 1 に戻る不具合。

**以前の版の流れ**（`vault-instruction-watcher.ts` と `models/vault-instruction.ts` を読んで確かめた）:

- 1 件の処理が失敗すると、`attempts` を 1 増やして `lastError` を書き、`processedAt` を null のままにして次の instruction へ進む。
- 起動時の drain は `find({ processedAt: null }).sort({ issuedAt: 1 })` を順に処理する。失敗した instruction を除く条件は無い。そのため、失敗した古い instruction が、その後に成功した新しい instruction のあとで流し直される。
- `attempts` がちょうど 5 になったときにエラーログを 1 回出すだけで、流し直しは止まらない。「諦めた」を表す状態はデータに無かった。
- `issuedAt` が同じ instruction どうしの順番を決める第 2 のキーが無い。apps/app は複数の instruction を同時に書くので、同じ時刻になることがある。
- drain の最中に届いた instruction は、届いた時点で読んだ文書をそのまま保持して drain のあとで処理していた。drain が同じ instruction を先に処理していても、保持している文書の `processedAt` は null のままなので、同じ instruction をもう一度処理していた。

**分かったこと**: 「諦めた」状態の追加、drain の条件の変更、同時刻の順番の固定、処理の直前に instruction を読み直すこと、の 4 つが要る。

### 反映の途中で失敗する境目

**現在**: 1 回の配置の反映は、複数の namespace に 1 つずつ commit を書く。`NamespaceStateNotRecordedError` は記録できなかった namespace の一覧を持ち、続き（状態の記録）のあとで反映をその場でやり直す（何度反映しても同じ結果。growi-vault-page-placement の要件 2.7）。下の記述は、1 つの instruction が 1 つの namespace にだけ書いていたときの調べである。

- `commitAndUpdateRef` の順番は、ref の読み取り → commit の作成 → `updateRef` → `upsertNamespace`（`commitOid` を書き、`version` を 1 増やす）である。
- `updateRef` のあとで `upsertNamespace` が失敗すると、ref は進んでいるのに instruction は失敗に見える。このとき反映をやり直すと、すでに進んだ ref の上にもう一度同じ変更を重ねる。ほとんどの instruction は同じ結果に収束するが、移動先が移動元の配下にある `rename-prefix`（`/a` → `/a/b`）は、フォルダがもう一段深くなる。
- `version` が進まないままだと、`VaultViewComposer` は変更に気づかず、古いビューを返し続ける。
- 要件 2.5 で削除した種類を除くと、どの instruction も「1 つの namespace に commit を 1 回だけ書く」か「commit を書かない（`reset-all`）」のどちらかになる。途中まで進んだ反映の続きを、1 つの処理として表せる（Decision O）。

### 指示を受け取る接続のエラー

**以前の版で確かめたこと**: change stream の `error` はログに出すだけで、つなぎ直しも、プロセスの終了もしなかった。起動の手順は「保存した再開位置を読む → その位置から開く → 受け取りの処理を付ける → 未処理の instruction を drain する」で、この手順はつなぎ直しにもそのまま使える。再開位置が古すぎて使えない場合に、再開位置を捨てる処理は無かった。

**実測**（MongoDB 8.2.7、ドライバ 4.17.2）:

- サーバーの時刻 T を取り、そのあとで instruction を書き、さらに別の書き込みを挟んでから、T を開始の時刻にして change stream を開くと、その instruction は必ず届いた（20 回の繰り返しを含むテスト。`vault-instruction-watch-start.integ.ts`）。開始の位置を指定しない場合は届かない。したがって、再開位置なしで開いても、T を drain の前に取れば取りこぼさない。
- 開始の時刻は「その時刻を含む」。ある instruction の書き込みの時刻ちょうどから開くと、その instruction が届く。ドライバの型定義のコメントは「そのあとから」と書いているが、実測は異なる。そのため、T の直前に書かれた instruction は drain と接続の両方から届くことがあり、処理の直前の読み直しで 2 回目を飛ばす。
- でたらめな再開位置で開くと、すぐに `close`、続けて `error` が出て（この順番）、接続は閉じる。ドライバは自分ではつなぎ直さない。`close` が先に届くので、`error` の内容はつなぎ直しのログに入らない（ドライバが閉じたあとの `error` を落とす）。別のコレクションの再開位置で開くと、最初の instruction が届くまで何も起きず、届いた時点で `error` になる。
- サーバー側で cursor を打ち切る（`killCursors` / `killOp`）と、`close` だけが出て、`error` は出ない。接続は閉じた状態にもならず、以後の instruction は届かない。コレクションを消した場合も `close` だけが出る。そのため、停止を求めていない `close` も「壊れた」として扱う。
- 結合テストで「接続が壊れた」を作る方法は、でたらめな再開位置で開く（`error` が出る）か、`killCursors`（`close` だけが出る）である（`vault-instruction-watcher.reconnect.integ.ts`）。
- instruction を書く処理が戻るより先に、その instruction の変更の通知が届くことがある（200 回に 1 回）。届くのを待つテストでは、instruction の ID を書く前に決めておく。

**確かめていないこと**: 古すぎて oplog から消えた再開位置で開いた場合の動き（作れなかった）。ドライバが自分でつなぎ直す種類のエラー（ネットワークの切断など）が、本当に `error` を出さずに復旧するかどうか（ソースを読んだだけで、起こせなかった）。

#### T の取り方

T には、過半数に書き込みが確定した時点（`readConcern: majority` の読み取りが返す `operationTime`）を使う。`ping` が返す時刻は使わない。

- `ping` が返す時刻は、ほかの処理が時刻だけ先に確保してまだ確定していない書き込みを追い越すことがありうる。その書き込みは、T より前の時刻を持つので接続からは届かず、drain の問い合わせの時点でまだ見えなければ drain からも届かない。
- 過半数に確定した時点を T にすれば、T より前の書き込みは必ず確定していて、あとの drain の問い合わせから見える。
- この懸念は理屈の上のもので、軽い確認では 1 件も起きなかった。T を `ping` の時刻に戻しても落ちるテストは無い（テストでは観測できない）。過半数に確定した時点を使っても上の取りこぼさないことの結合テストは通り、その時刻が直後に出した `ping` の時刻を超えないことも同じテスト（`vault-instruction-watch-start.integ.ts`）で確かめている。

### pack からの読み取りとメモリ（2026-12-10 実測 / git 2.55.0 / isomorphic-git 1.38.8 / Node.js 24）

**調べたこと**: 初期構築（1,000 ページの `bulk-upsert` が 20 件、計 20,000 ページ、本文の合計 331MB）で、vault-manager のメモリと 1 件あたりの処理時間が何で決まるか。

**方法**: ビルドした `dist` を別プロセスで起動し、250ms ごとにプロセスとその子プロセスの RSS を記録した。「pack 済み」の条件は、一度 20,000 ページを書いた bare repo を `git gc` で pack にまとめ、同じ 20 件の instruction を処理済みでない状態に戻して流し直したもの（現場で gc の後に instruction が続く状況に当たる）。どの条件でも、結果の root tree の ID は修正前（master）と同じ `af8f8575a216…` だった。

| 条件 | Node.js の RSS の最大 | 子プロセス（git）の RSS の最大 | 1 件あたり（中央値） |
|---|---|---|---|
| 修正前、pack 済み | 714MB | — | 約 150 秒 |
| 試作: tree の読み取りだけ `cat-file` に変更 | 532MB | 84MB | 2.2 秒 |
| 試作: 上に加え、tree の書き込みをまとめ、本文を読みながら書く | 415MB | 84MB | 0.56 秒 |
| 試作: 上に加え、heap の上限 120MB 相当、圧縮を pako に変更 | 205MB | 84MB | 1.55 秒 |
| 本実装、heap の上限なし | 516MB | 7MB | 0.50 秒 |
| 本実装、`--max-heap-size=64` | 305MB | 7MB | 9 件目で V8 が heap 不足で異常終了（SIGABRT） |
| 本実装、`--max-heap-size=96` | 307MB | 7MB | 0.76 秒 |
| 本実装、`--max-heap-size=128` | 284MB | 7MB | 0.75 秒 |
| 本実装、`--max-heap-size=192` | 320MB | 7MB | 0.71 秒 |
| 本実装、`--max-heap-size=256` | 330MB | 7MB | 0.68 秒 |
| 本実装、`--max-heap-size=128`、処理中に gc を走らせる | 323MB | 144MB（gc 中） | 0.78 秒 |

**分かったこと**:
- isomorphic-git の `readTree` は、`cache` を渡さないと、pack にある object を読むたびに `.pack` 全体（20,000 ページで約 110MB）を読み込んで検証する。gc の後はすべての tree の読み取りがこれに当たり、1 件の処理に数分かかった。
- `git cat-file --batch` を 1 本動かし続けて読むと、Node.js 側に pack は載らない。`-c core.deltaBaseCacheLimit=8m -c core.packedGitLimit=32m -c core.packedGitWindowSize=4m` を付けると、`cat-file` 自身の RSS は単独の計測で 197MB から 29MB に、初期構築の中では 84MB から 7MB に下がった。
- 動き続ける `cat-file` は、gc が置き換えた古い pack を mmap したまま持ち続ける（ファイルは消えても領域が残る）。gc の後に新しい `cat-file` に入れ替える必要がある。
- 1 件ずつ root から tree を書き直す方式は、変わるディレクトリの数ではなくページの数だけ tree を書く。ディレクトリごとにまとめると、root tree は同じまま 3.3 倍速くなり、loose object は 95,247 個から 48,590 個に減った（gc が走る間隔が倍になる）。
- 1,000 件の本文を mongoose の document のまま Map に持つのをやめ、lean な cursor から読みながら書くと、RSS が約 95MB 減った。
- heap に上限を付けないと、V8 は heap を 190MB 前後まで広げる。`--max-heap-size` を付けると、128〜256MB のどれでも heap は 65MB 前後に収まり、RSS は 280〜330MB になった。処理時間は 1.4〜1.5 倍になる。上限を付けた場合、heap の大きさは上限の値にはほとんど左右されなかった（若い世代の大きさが上限から決まるため、と考えている。確かめてはいない）。
- 圧縮を CompressionStream から pako に替えると（`CompressionStream` を消して isomorphic-git に pako を使わせると）約 60MB 減るが、heap の上限なしでも 1 件あたり 1.5 倍遅くなった（2.3 秒 → 3.6 秒、tree の読み取りの修正前の条件）。
- GC の後の生きている heap は、待機中で約 30MB、初期構築の処理中で約 50MB だった。`--max-heap-size=64` では処理の途中で V8 が heap 不足で異常終了し、96 では最後まで処理できた。
- 処理中に gc を走らせると、gc の子プロセスは合計 144MB まで使い、プロセス全体の最大は 459MB だった。ただしこの計測では gc が 1 回途中で失敗しており（下記）、完走した gc の値ではない。試作の計測（tree の読み取りの修正前、gc を処理中に走らせた条件）では、gc の子プロセスは 220MB まで使った。Node.js の 284MB と足すと約 504MB で、512Mi の上限に対して余裕はほとんどない。512Mi の上限の中で収まるかは、実際に上限を掛けて確かめていない（この devcontainer では cgroup を作れなかった）。
- tree の書き込みを 1 つずつにした版（`--max-heap-size=128`）で測り直した。プロセス全体（Node.js と git の子プロセス）の最大は、ページが散らばり 1 件で約 1,000 ディレクトリが変わる初期構築で 200MB（0.77 秒/件）、`/user` の直下が 2 万件まで増える初期構築で 218MB（0.64 秒/件）、pack 済みの 20,000 ページに流し直す条件で 207MB（0.82 秒/件）、散らばった初期構築の途中で gc が走る条件で 241〜267MB だった。どれも 512Mi を大きく下回る。ただしこの gc は初めて pack を作る gc で、子プロセスは 44〜59MB だった。既存の大きな pack を作り直す gc（単独で 238MB、うち匿名メモリ約 102MB）と初期構築が重なる場合は測っていない。
- 処理中の gc が 1 回、「object file … is empty」で失敗した。isomorphic-git が loose object を書いている途中のファイルを gc が読んだと考えている。この変更の前からある挙動で、次の gc で回復した。

### 下流の spec が「失敗した instruction は流し直される」に頼っているか

**現在**: ずれ検出と、最後の instruction の `processedAt` を待つ初期構築の完了確認は無い。定期の全件の突合と、突合の記録を待つ bootstrap に置き換わった（growi-vault-page-placement の research.md の Decision P11・P12）。

- `growi-vault-resilience` のずれ検出は、ページの更新日時をもとに `bulk-upsert` を発行する。失敗した instruction の流し直しには頼っていない。諦めた `upsert` / `bulk-upsert` で反映されなかったページは、ずれ検出が拾い直す。諦めた `remove` / `rename-prefix` の結果は拾い直せない。
- `growi-vault-reconcile` も、流し直しそのものを前提にした記述を持たない。
- どちらも、`bulk-upsert` が revision の見つからないページに空のファイルを書くことには頼っていない。
- apps/app の初期構築の完了確認（`bootstrap-runner.ts`）は、最後に発行した instruction の `processedAt` を待つ。その instruction が諦められると、5 分の時間切れまで待って「時間内に処理されなかった」と報告する（`growi-vault-resilience` の Revalidation Triggers に記載）。

---

## Design Decisions

### Decision A: ビュー外 object の要求は proxy 層で拒否する

- **Context**: 上記 Research Log の通り、git の設定では blob / tree の取得を止められない。要件 3（他ユーザの非公開ページの内容や存在が leak しない）を満たす手段が必要
- **Alternatives Considered**:
  1. **GitProxyController が要求を検査する** — 要求を upload-pack に渡す前に解析し、ビューからたどれない object の要求を拒否
  2. object の保管領域の共有をやめ、ビューごとに独立させる — 確実だが保存容量がビュー数に比例し、umbrella Decision 4（content-addressed な重複排除）の前提を捨てる
  3. 制約として受け入れ、「vault の読み取り権限は bare repo 全体の読み取り権限と同じ」と明示する — 要件 3 の目的を諦めることになる
- **Selected Approach**: 案 1。要求の先頭（want 区間）のみを解析し、要求された各 object について `git merge-base --is-ancestor <要求された ID> refs/namespaces/<viewRef>/refs/heads/main` を実行、非ゼロ終了なら upload-pack を起動せず pkt-line 1 本の `ERR` を返す
- **Rationale**: この 1 コマンドで、commit でないもの（blob・tree）・他ビューの commit・存在しない ID・ビュー ref 自体が無い場合のすべてが拒否側に落ちる（閉じる方向に倒れる）。要件 5.3（pack をメモリに溜めず一定量のメモリで転送する）も、解析対象を先頭に限れば保てる（実測で 183〜345 バイト）
- **Trade-offs**: partial clone の遅延取得（ファイル単体の要求）が拒否される。`uploadpack.allowFilter` を有効にするならこの検査の拡張が前提（#11595）。protocol v2 の本文は解釈せず拒否するため、gateway が `Git-Protocol` ヘッダを転送するようになる場合も拡張が前提
- **Follow-up**: 上記 2 点は design.md の Revalidation Triggers に登録済み

### Decision B: 判定は「広告した ID と一致」ではなく「ビュー ref からたどれるか」

- **Context**: 拒否の条件として「広告した commit の ID と完全一致」を採る案があった
- **Alternatives Considered**:
  1. 広告した ID との完全一致 — 実装は最も単純
  2. **ビュー ref からの到達性（ancestry）** — 少し古い commit も許す
- **Selected Approach**: 案 2
- **Rationale**: 広告（`GET info/refs`）と本文送信（`POST git-upload-pack`）は別リクエストで、POST 側でも compose-view が走るためその間にビュー ref が動きうる。完全一致だと、この間に更新が入った正当な fetch を壊す。到達性判定なら少し古い commit も通り、Vault の作り直しでビューが親なしの commit から始め直した場合は従来どおり（git 自身も拒否する状態）に一致する
- **Trade-offs**: 判定に commit chain の走査が入る。ビューの履歴は squash されないので長さに上限は無いが、Research Log の実測では 1,001 commit 前の祖先で 2 ms だった（それより長い chain は未計測）

### Decision C: 検査の作業量に上限を設ける（重複排除・64 件・直列）

- **Context**: 要求件数はクライアントが決められ、1 件ごとに git プロセスが必要（Research Log の増幅の実測）
- **Alternatives Considered**:
  1. `Promise.all` で並列実行（初版）— 1 リクエストで 1,310 プロセス
  2. 同時実行数に上限を設ける（並列度 N）
  3. **重複 ID の排除 ＋ 異なる ID の件数上限 ＋ 直列実行**
- **Selected Approach**: 案 3。同一 ID は 1 回に畳み、異なる ID が 64 件を超えるリクエストは 1 件も検査せず拒否し、残りは直列に確認する
- **Rationale**: ビューが広告するのは commit 1 個（と HEAD）で、full clone / shallow clone / 差分 fetch はいずれも実測で要求 1 件。64 は実用の 30 倍以上の余裕。直列にすれば同時に走る git プロセスは 1 個に収まり、並列度の調整パラメータも増えない
- **Trade-offs**: 上限内の最悪ケース（異なる ID 64 件）は直列で 141 ms かかる。正当な利用では起こらない形

### Decision D: 転送量削減は `sparse:oid` で行う

- **Context**: #11595。転送量を絞る手段が実質存在しない状態で、方式の選択が未決だった
- **Alternatives Considered**:
  1. `blob:none` を通す — 検査に 3 つの拡張が必要（本文の展開、want 区間 64 KiB と異なる ID 64 件の上限引き上げ、到達性の確認を「そのビューから使われている object を全列挙して照合する」形へ差し替え）。除外パスをクライアントが自由に選べる利点はあるが、マージ直後のセキュリティ経路に手を入れることになり、要件 5.3 の「一定量のメモリ」がビュー規模に比例する形（1 リクエスト 1 MB 前後）に変わる
  2. **`sparse:oid` を通す** — サーバ設定 1 行（`allowFilter`）とパターン集合の公開のみ。要件 5.6–5.8 の検査は無変更で通る
  3. `user/` を外したビュー用ブランチを配る — 削減幅は最大（25.2%）でクライアントの手順も最短（`--single-branch --branch <名前>`）だが、git の標準の仕組みではなく VaultViewComposer にブランチ生成を足す必要があり、検査も「ビュー内のどのブランチからたどれるか」に広げる必要がある
  4. 何もせず README に非対応と明記する（#11605 の当初案）
- **Selected Approach**: 案 2
- **Rationale**: git の標準の仕組みのまま成立し、セキュリティ経路（要件 5.6–5.8）に一切手を入れずに済むことを実物のリクエスト本文で確認できた。削減幅は案 3 と 2 ポイント差で、案 1 と同等
- **Trade-offs**: 除外できるのはサーバが公開したパターン集合だけ（現在 1 つ）。filter を付けた clone は partial clone として記録され、除外したページを後から取得することはできない（`allowReachableSHA1InWant` を有効にしないため、クライアントの手前で止まる）

### Decision E: 公開していない絞り込み指定は clone の時点で拒否する

- **Context**: `uploadpack.allowFilter` は指定の種類ごとに分けられないため、有効にすると `blob:none` も受理される
- **Alternatives Considered**:
  1. 放置する — clone は成功し checkout が失敗、作業ツリーは空（Research Log の 3 点目）。有効化前の「無視されるが動く」より悪化する
  2. **want 区間の `filter` 行を検査し、公開した `sparse:oid` 以外を拒否する**
- **Selected Approach**: 案 2。既存の検査と同じ場所（upload-pack 起動前）で判定し、pkt-line 1 本の `ERR` に対応している指定の形を書いて返す
- **Rationale**: clone の時点で 1 行で止まり、次に何をすればよいかが分かる。同じ判定が、公開していない object を `sparse:oid` に指定して応答サイズの差から内容を推し量る余地も塞ぐ
- **Trade-offs**: 応答の文言がサーバの対応状況を明かす。ただしこれはリポジトリの保持内容ではないため要件 2.3 には触れない

### Decision F: ゲスト用ビューの片付けは vault-manager の起動時に行う

- **Context**: 以前の版は、認証情報のないクローンのために、ゲスト用のビュー（`anonymous-view` の ref と HEAD、および `userId` が null の `vault_user_views` 記録）を持っていた。gateway はゲストを通さないが、これらが残っている限り、履歴に過去の public の内容を抱えたまま残る。
- **Alternatives Considered**:
  1. 起動のたびに消す（なければ何もしない）
  2. 管理者が Vault を再構築したときに消す
  3. migrate-mongo の migration で消す
- **Selected Approach**: 案 1。`vault-legacy-anonymous-view.ts` の `removeLegacyAnonymousView()` を起動時に呼ぶ。
- **Rationale**: 案 2 は、再構築するまで古いビューが残る。案 3 は、migration が apps/app の側で動くので、vault-manager の持つ bare repo に手が届かない。案 1 は、更新した時点で消え、管理者の操作が要らない。
- **Where the knowledge lives**: 旧ゲスト用ビューに関する知識（namespace 名、記録の消し方）は `vault-legacy-anonymous-view.ts` の 1 ファイルに閉じる。次のメジャー版で、このファイルと呼び出しを削除するだけで済ませるため。モデルに static は足さない。`VaultRepoStorage` には namespace 名を引数に取る汎用の `deleteNamespace` だけを足し、`anonymous-view` という名前は持たせない。
- **記録の消し方**: `VaultUserViewModel.deleteMany({ userId: { $type: "null" } })` を直接呼ぶ。`userId: null` という単純な条件だと、フィールドが存在しない文書にも一致してしまうので、値が null で保存された記録だけに一致する `$type: "null"` を使う。
- **Trade-offs**: 更新が行き渡った後は何もしない処理が、起動のたびに動く。git の起動 1 回とファイルの削除 1 回、記録の削除 1 回なので、負担は小さい。

### Decision G: 片付けが失敗しても起動を続ける

- **Rationale**: gateway がゲストを通さないので、ref が残っていても内容は配られない。一方、vault-manager が起動しないと、ログインユーザーのクローンが止まる。`removeLegacyAnonymousView()` は例外を投げず、失敗を error ログに残して、次の起動でやり直す。

### Decision H: ref の削除は `git update-ref -d` で行い、ファイルの削除だけにしない

- **Context**: `deleteNamespace`（`vault-repo-storage.ts`）が、1 つの namespace の ref と HEAD を消す。
- **Findings**:
  - `VaultRepoStorage` は ref を loose ファイルとして直接読み書きし、`packed-refs` は読まない。
  - 以前の版の `git gc` は ref を既定で `packed-refs` にまとめるため、その環境では ref が `packed-refs` の中にある。loose ファイルだけを消すと、ref が残る。
  - `git update-ref -d` は、loose の ref も `packed-refs` の中の ref も消す。vault-manager は gc と upload-pack のためにすでに git を起動しているので、新しい依存は増えない。
- **Selected Approach**: `git update-ref -d refs/namespaces/<namespace>/refs/heads/main` で ref を消し、その後で namespace のディレクトリ（HEAD を含む）を削除する。
- **現在の gc との関係**: vault-manager の gc は `gc.packRefs=false` で動くので、vault-manager が `packed-refs` を作ることはない（過去の版の gc や手作業の gc が残したものはありうる）。`packed-refs` が残っている repo は、再構築が必要な状態として扱われる（`init()` が error ログを出し、`readRef` が例外を投げる）。`git update-ref -d` は `packed-refs` から対象の行だけを消し、ほかの行は変えない（`vault-repo-storage.spec.ts` の `keeps other namespaces and sparse-filter refs (packed)` で固定）。ほかに packed の ref がある限りファイルも残るので、再構築が必要な状態は片付けの後も残る。対象が唯一の packed の ref だった場合にファイルが残るかどうかは git の版による（git 2.55.0 ではヘッダーだけのファイルが残った。テストでは固定していない）。その場合はほかに packed の ref がないので、隠れる状態もない。

### Decision I: `rename-prefix` は移動先のディレクトリと合成し、同名の項目は移動先の側を残す

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4 が置き換えた。
- **Context**: `rename-prefix` は `oldFilePrefix` のディレクトリを `newFilePrefix` へ移す。移動先のディレクトリが、その namespace にすでにあることがある。GROWI は、改名先のパスにページがなく（empty page）、その配下にだけページがある場合の改名を許すためである。
- **Alternatives Considered**:
  1. 移動先のディレクトリを、移動してきたディレクトリで置き換える
  2. 再帰的に合成し、同名の項目は移動してきた側を残す
  3. 再帰的に合成し、同名の項目は移動先にすでにある側を残す
- **Selected Approach**: 3。片側にしかない項目はどちらも残す。ディレクトリ同士は中へ再帰する。それ以外で名前がぶつかったら、移動先にすでにある項目を残す。
- **Rationale**: 1 は、移動先にもとからあったページのファイルを Vault から消す。同名の項目がぶつかるのは、2 つのページが同じファイルの位置に対応する場合で、どちらか一方しか残せない。3 は、すでにそこにある内容を消さない。移動してきた側は改名の前に書かれた内容であり、移動先の側は別のページか、改名の後に新しいパスへ書かれた内容である。
- **自分の配下への改名（`/a` → `/a/b`）**: 改名したページ自身のファイル（`a/b.md`）は、移動元のディレクトリ `a/` の中に書かれる。ディレクトリごと移すと `a/b/b.md` へ運ばれてしまうので、このファイルは移動の対象から外し、元の位置に残す。ページ自身のファイルを書く指示と `rename-prefix` のどちらが先に適用されるかは決まっていないため、適用の順番に頼らず、vault-manager の側で外す。
- **Trade-offs**: 移動先が移動元の配下にある `rename-prefix` は、2 回適用すると結果が変わる（1 回目で作られた `a/` がもう一度動き、`a/b/b/` になる）。gateway は 1 回の改名につき namespace ごとに 1 件だけ発行する。中断した改名の再開では、入れ子でない改名なら `rename-prefix` をもう一度出す（2 回当てても結果は変わらない）が、入れ子の改名では出さずに残りのページを 1 件ずつ移すので、gateway の側からは起きない（growi-vault-gateway の research.md、Decision 9・20）。vault-manager の側で同じ instruction を 2 回適用するのは、ref が進んだあと、`processedAt` が書かれる前に vault-manager が止まった場合（停止のあとに 1 回だけ試みる処理済みの記録も失敗した場合、`vault_namespace_state` の更新が残っている間に停止を求められた場合、停止の合図なしにプロセスが終了した場合）に、次の起動の drain でもう一度反映されるときである（要件 2.7、Decision N）。反映のあとで `vault_namespace_state` の更新や処理済みの記録だけが失敗した場合は、反映をやり直さずに記録だけを再試行する（Decision N、Decision O）。

### Decision J: 失敗した instruction はその場で再試行し、使い切ったら諦める

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P5 が置き換えた。「諦めた」という状態（Decision K）は残り、反映しない種類と payload の形が違う instruction に使う。
- **Context**: 要件 13・14。失敗した instruction を未処理のまま残して次の起動で流し直すと、古い instruction が新しい instruction の結果を上書きする（Research Log の「失敗した instruction を流し直すと…」）。
- **Alternatives Considered**:
  1. **その場で再試行し、使い切ったら諦める** — 失敗した instruction を約 1 分再試行し、その間は後続を止める。一時的な失敗で順番が入れ替わらず、コードが小さい。成功しない instruction が 1 件あると、後続が約 1 分止まる。
  2. 位置で判定して捨てる — あとから同じ namespace・同じファイルの位置に成功した instruction があれば、失敗した instruction を捨てる。後続を止めないが、instruction の種類ごとに対象のパスを取り出す処理と、`bulk-upsert`・`rename-prefix` との照合が要り、コードが大きく増える。
- **Selected Approach**: 案 1（ユーザーが 2026-11-27 に決定）。再試行の間隔は 1・2・4・8・15・30 秒（合計 60 秒、最大 7 回）。失敗の原因で分類する処理は作らない。`reset-all` だけは成功するまで後続を止めて再試行を続ける（先へ進むと Vault の中身が全消去や不整合になる）。instruction の種類ごとの「失敗時の方針」を表として持ち、コードの中で `reset-all` を名指しで分岐しない。
- **Trade-offs**: 成功しない instruction が続けて届くと、1 件ごとに約 1 分ずつ後続が止まる。「諦めた」のエラーログと統計の件数（`abandonedInstructionCount`）で気づけるようにする。`reset-all` が成功しない間は、すべての instruction が止まる（意図した動き）。再試行が続いていることを、1 回目と以後 20 回ごと（30 秒間隔で約 10 分ごと）に error で知らせる。

### Decision K: 「諦めた」は `abandonedAt` という日時の項目で記録する

- **Context**: 要件 14.2・14.3・14.4・16.3。「諦めた」を「処理済み」と区別し、drain から外し、一定期間残す。
- **Alternatives Considered**:
  1. `processedAt` を入れて、別の項目で「諦めた」と印を付ける — drain の条件は変えずに済むが、「処理済み」と同じ 24 時間で消える。「処理済み」を数えている箇所が、諦めた instruction を成功として数える。
  2. `status` という 1 つの項目に状態をまとめる — 状態の組み合わせの誤りは起きないが、`processedAt` を前提にした既存の索引・TTL・apps/app 側のコードをすべて変えることになる。
  3. `abandonedAt: Date | null` を足す — 既存の項目と索引はそのまま使える。
- **Selected Approach**: 案 3。drain の条件は `{ processedAt: null, abandonedAt: null }`。`abandonedAt` に TTL 索引（30 日）を付ける。
- **Rationale**: 変更が最も小さい。項目の無い文書は `abandonedAt: null` の条件に一致するので、データの移行が要らない。
- **Trade-offs**: `processedAt` と `abandonedAt` の両方が入った文書を、型では防げない。書き込む箇所を `markProcessed` と `markAbandoned` などに限ることで防ぐ。
- **Follow-up**: 30 日という保持期間は、管理者が週次や月次で確認しても間に合う長さとして選んだ。根拠になる運用の実績は無い。

### Decision L: 試行回数は、諦めるときにだけ DB に書く

- **Context**: 要件 17。以前の版で失敗して残った instruction（流し直さない）と、いまの版で再試行の最中に停止して残った instruction（流し直す）を、区別する必要がある。
- **Alternatives Considered**:
  1. `vault_sync_state` に「移行済み」の印を持ち、最初の起動で 1 回だけ古い失敗を諦める — 印の管理が増える。以前の版に戻してから再び上げた場合に、印が合わなくなる。
  2. 再試行のたびに `attempts` を書くのをやめ、諦めるときに `abandonedAt` と一緒に書く — いまの版では「未処理で、諦めてもおらず、`attempts` が 1 以上」という文書が生まれなくなる。この形の文書は、以前の版が残したものだけになる。
- **Selected Approach**: 案 2。drain の前に、`{ processedAt: null, abandonedAt: null, attempts: { $gte: 1 } }` の instruction をまとめて「諦めた」にする（`abandonLegacyFailures`。`abandonedAt` だけを書き、以前の版の `attempts` と `lastError` は残す。ログは件数だけ）。
- **Rationale**: 印が要らず、何度実行しても結果が同じである。以前の版に戻してから上げ直しても正しく動く。
- **Trade-offs**: 再試行中の回数が DB に残らない。再試行の様子はログで確認する。

### Decision M: 再試行の実行は 1 つの関数にまとめる

- **Context**: 反映の再試行（要件 13）、読み直しと記録の再試行（要件 13.5、14.1）、成功するまでの再試行（要件 15.4）、つなぎ直し（要件 18）。どれも「間隔を空けて繰り返し、停止を求められたら打ち切る」である。
- **Selected Approach**: `retryWithBackoff(step, { schedule, signal })` を 1 つ作る。間隔の並びと「最後の間隔を繰り返すか」を引数で受け取る。待ち時間の関数も引数で差し替えられるようにし、テストでは実際には待たない。既定の待ち時間の実装は `sleepUnlessAborted` の 1 つだけにする。
- **Rationale**: 場面ごとに再試行のループを書くと、打ち切りの扱いがずれる。
- **Trade-offs**: なし。

### Decision N: 処理済みの記録と「諦めた」の記録は、成功するまで再試行する

- **現在**: 判断は今も有効。Trade-offs にある自分の配下への `rename-prefix` の問題は無い（配置の反映は何度やっても同じ結果。growi-vault-page-placement の research.md の Decision P4）。
- **Context**: 要件 13.5。反映には成功したが、処理済みの記録に失敗した場合。
- **Alternatives Considered**:
  1. 記録の再試行も約 1 分で打ち切る — 打ち切ると、instruction は未処理のまま残り、次の起動で流し直される。これは、防ぎたい「古い instruction が新しい結果を上書きする」と同じ形である。
  2. 記録は、成功するか停止を求められるまで続ける。
- **Selected Approach**: 案 2。処理前の読み直しも同じように成功するまで再試行する。
- **Rationale**: 記録に失敗するのは DB に書けないときであり、そのときは後続の instruction も処理できない（instruction も revision も DB から読む）。先へ進めても得るものが無い。
- **停止の合図との関係**: 反映に成功したあとの処理済みの記録は、停止の合図がすでに出ていても必ず 1 回は試す（その 1 回が終わったら打ち切る）。試さないと、通常の停止のたびに、反映を終えた instruction が未処理のまま残り、次の起動でもう一度反映される（2026-11-30 に決定）。「諦めた」の記録と処理前の読み直しは、停止の合図が先なら試さずに打ち切る。どちらも試さなくても Vault の中身は変わらず、次の起動でやり直せば済むためである。
- **Trade-offs**: ref が進んだあと、`processedAt` が書かれる前に vault-manager が止まった場合（停止のあとに 1 回だけ試みる処理済みの記録も失敗した場合、`vault_namespace_state` の更新が残っている間に停止を求められた場合、停止の合図なしにプロセスが終了した場合）は、instruction が未処理のまま残り、次の起動で反映がもう一度行われる（`completeRecording` の続きはメモリの中にしか無く、再起動をまたがない）。後続の instruction は止まっていたので順番は保たれるが、移動先が移動元の配下にある `rename-prefix` だけは、フォルダがもう一段深くなる（要件 2.7）。この場合を防ぐには、反映済みかどうかを Vault 側の記録から判定する仕組みが要る。結果が変わるのは自分の配下への改名だけで、ほかの instruction は同じ結果に収束するので扱わない。

### Decision O: ref が進んだあとの失敗は、種類を分けて上に伝える

- **現在**: 仕組みは残る。1 回の配置の反映が複数の namespace に書くので、エラーは記録できなかった namespace の一覧を持つ。InstructionProcessor は、続きを実行したあとで反映をその場でやり直す（何度やっても同じ結果で、積み直すとすでに ref が進んだ namespace の状態の記録が古いまま残るため）。design.md の VaultNamespaceBuilder と InstructionProcessor。
- **Context**: Research Log の「反映の途中で失敗する境目」。
- **Alternatives Considered**:
  1. 何もしない — 反映をやり直すので、自分の配下への `rename-prefix` でフォルダが深くなる。
  2. commit のメッセージに instruction の ID を書き、反映の前に「この instruction はすでに反映済みか」を調べる — 再起動をまたいでも効くが、instruction ごとに commit を 1 回読む処理が増え、squash でメッセージが消えると効かない。
  3. `commitAndUpdateRef` が、ref を進めたあとの失敗を専用のエラー（続きの処理を持つ）として投げる。再試行では、反映の代わりにその続きを実行する。
- **Selected Approach**: 案 3（`NamespaceStateNotRecordedError` と `completeRecording`）。続きは、その時点の ref を読み直して `vault_namespace_state` に書く。反映のときの commit を覚えて書かないのは、間に squash が ref を書き換えうるためである。続きは namespace の排他の中で行い、ref の読み直しと状態の更新の間に squash が割り込まないようにする。排他は再入できないので、続きは反映が失敗して戻ったあと（排他の外）からだけ呼ぶ。ref が無くなっていた場合は通常の `Error` で失敗し、方針に従って再試行または諦めになる（設計上は起きない）。
- **Rationale**: 要件 2.5 で削除した種類（2 つの namespace に commit を書いていた）を除くと、どの instruction も commit を 1 回しか書かないので、「続き」は `upsertNamespace` の 1 回だけになる。追加するコードが小さい。
- **Trade-offs**: 再起動をまたぐ場合には効かない（Decision N の Trade-offs と同じ条件）。

### Decision P: 方針の無い種類の instruction は、再試行せずに諦める

- **現在**: 判断は今も有効。方針の表は無く、反映する種類（`place-pages`・`reconcile`・`rebuild`）でない instruction と、payload の形が違う instruction を、再試行せずに諦める。
- **Context**: 要件 15.6。DB に残った、削除した種類（要件 2.5）の instruction や、apps/app だけが先に更新された場合の未知の種類。
- **Selected Approach**: DB から読んだ `op` の文字列を、方針の表で引く。表に無ければ、反映を試みずに「諦めた」と記録する。表にあった場合だけ、型の付いた instruction に変換して反映の処理に渡す。
- **Rationale**: 再試行しても結果は変わらない。約 1 分のあいだ後続を止める理由が無い。これは失敗の原因による分類（要件 14.6 で禁止）ではなく、instruction の入口での検査である。
- **Trade-offs**: なし。

### Decision Q: つなぎ直しは、起動の手順をもう一度実行する

- **Context**: 要件 18。
- **Alternatives Considered**:
  1. エラーが起きたらプロセスを終了し、コンテナの再起動に任せる — コードは最も小さいが、クローンの配信も一緒に止まる。再起動の設定が無い環境では止まったままになる。
  2. change stream だけを開き直し、drain はしない — 再開位置が使えないときに、切れていた間の instruction を取りこぼす。
  3. 「再開位置を読む → 開く → 受け取りの処理を付ける → 未処理を drain する」を、つなぎ直しでも実行する。
- **Selected Approach**: 案 3。つなぎ直しは、instruction を処理している 1 本の列につなぐ。処理中の instruction（再試行を含む）が終わってから始まる。停止を求めていない `close` も、`error` と同じく壊れたとみなす（Research Log の実測）。
- **Rationale**: 取りこぼしを防ぐ仕組み（drain）がすでにあり、それを使うのが最も確実である。
- **Trade-offs**: 再開位置が使えない場合に備えて、「保存した再開位置で開いた接続が、instruction を 1 件も届けないうちに壊れたら、再開位置を捨てて開き直す」という処理が要る。

### Decision R: 開いた直後に壊れる接続が続くときは、つなぎ直しの前に間隔を空ける

- **Context**: Decision Q のつなぎ直しは、`connect()` 自体が失敗したときだけ間隔を空けて再試行する。`connect()` は成功するが、開いた接続がすぐに壊れる場合（使えない再開位置、サーバー側で繰り返し打ち切られる cursor など）は、そのままでは間隔なしにつなぎ直しを繰り返す。
- **Selected Approach**: 「instruction を 1 件も届けず、かつ 5 分未満で壊れた」接続が n 回続いたら、つなぎ直しの前に、再試行の間隔の並びの n 番目（最長 30 秒）だけ待つ。instruction を届けた接続、または 5 分以上つながっていた接続（健全な接続）が壊れたら、回数を 0 に戻してすぐにつなぎ直す。壊れたことのログは 1 回の切断につき 1 回で、回数が 0 のときと、続けて壊れた 1 回目・以後 20 回ごとのときに error、それ以外は debug にする。要件 18.6 は、この「続けて起きた切断は 1 回目と以後 20 回ごとだけを error で知らせる」という読み方をする。2026-12-01 にユーザーが承認した。
- **Rationale**:
  - 間隔なしのつなぎ直しは、共有の MongoDB への接続とログを埋める。
  - 「健全な接続」を instruction の到着だけで判定すると、編集の無い時間帯に起きた無関係な切断（長くつながっていた接続の切断）が「続けて壊れた」に数えられ、error で出なくなる。つながっていた時間でも判定することで、そうした切断は毎回 error で出る。
  - 5 分は、つなぎ直しの最長の間隔（30 秒）より十分に長い。定期的に打ち切られる接続が出す error のログの量も、この長さで抑えられる。
- **Trade-offs**: 開いた直後に壊れる接続が続く間、つなぎ直しは最長 30 秒遅れる。その間に発行された instruction は、つなぎ直しのあとの drain が拾う。

### Decision S: drain は、未処理の instruction の ID を先に全部読む

- **Context**: drain の中で再試行するようになり、1 件につき最大 60 秒、`reset-all` は無期限に処理が続きうる。cursor を開いたまま 1 件ずつ処理すると、MongoDB の cursor の時間切れ（10 分）を超えうる。
- **Selected Approach**: `drainCursor()` と同じ条件と順番で、未処理の instruction の ID だけを最初に全部読み、その ID を順に処理する。各 instruction の内容は、処理の直前に読み直す。
- **Rationale**: cursor の時間切れを気にせずに済み、処理の直前の読み直しで、drain の最中に処理済みや諦めたになった instruction も飛ばせる。
- **Trade-offs**: 未処理の件数に比例してメモリを使う（ID 1 件ずつ）。未処理の instruction は通常少数なので受け入れる。

### Decision T: `start()` は drain の処理の終わりを待たない

- **Context**: `server-runtime.ts` は watcher の `start()` が戻ってから HTTP サーバー（クローンの配信と `/health`）を始める。drain の中で再試行するようになったので、drain の終わりまで `start()` で待つと、成功しない instruction があるだけで起動が 1 分以上遅れ、`reset-all` が成功しない間は起動が終わらない。その間 `/health` が応答しないので、生存確認で落とされて再起動を繰り返す。
- **Selected Approach**: `start()` は、接続を開き、以前の版の失敗を諦め、未処理の instruction の ID を読んだ時点で戻る。これらの失敗は起動の失敗とする。読んだ instruction の処理は列の上で続ける。
- **Rationale**: 起動の失敗として扱うべきもの（DB に届かない、接続を開けない）は `start()` で拾い、時間のかかる処理だけを起動から切り離す。drain の処理は列の上にあるので、drain のあとに届いた instruction との順番は変わらない。
- **Trade-offs**: drain 完了のログが HTTP と `/health` の開始の前後のどちらに出るかは決まっておらず、起動が終わった印には使えない。

### Decision U: drain の順番に、第 2 のキーとして `_id` を足す

- **Context**: `issuedAt` が同じ instruction どうしの順番が決まっていない。
- **Selected Approach**: `sort({ issuedAt: 1, _id: 1 })`。
- **Rationale**: 目的は「instruction が発行された順のまま反映されること」であり、同じ時刻の instruction の順番が実行のたびに変わりうる状態は、その目的に反する。
- **Trade-offs**: `_id`（ObjectId）は、同じプロセスが発行した instruction については発行の順になるが、別のプロセスが同じ秒に発行した instruction については、発行の順を保証しない。順番が毎回同じになることだけを保証する。

### Decision V: `bulk-upsert` は、revision の見つからないページを飛ばす

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P5 が置き換えた（本文が見つからないページは、配置先なしとして反映する）。
- **Context**: 要件 2.2。以前は、revision が見つからないページに空のファイルを書いていた。空のファイルは「本文が空のページ」と読み違えられる。
- **Alternatives Considered**:
  1. instruction 全体を失敗にする — 1 ページのせいで、まとめて送った全ページの更新を諦めることになる。
  2. revision の見つからないページを飛ばし、残りを反映する。
- **Selected Approach**: 案 2。飛ばしたページは警告としてログに出す（`missingCount`、`missingRevisionIds`）。判定は revision の有無で行い、本文が空の revision は「見つかった」に入れる。
- **Rationale**: `bulk-upsert` は、初期構築・再同期・ずれ検出が発行する。発行から処理までの間にページが消えることは普通に起きる。
- **Trade-offs**: 1 件ずつの `upsert` は同じ場面で失敗する（要件 2.1）ので、2 つの instruction で扱いが違う。`upsert` は「そのページを今すぐ反映する」instruction なので、反映できないことを失敗として残すほうが、管理者にとって分かりやすい。

### Decision W: 発行されていない instruction の種類を削除する（要件 2.5）

- **現在**: この判断の仕組みは無い。growi-vault-page-placement の research.md の Decision P4 が置き換えた（instruction の種類は `place-pages`・`reconcile`・`rebuild` の 3 つ）。
- **Context**: 要件 2.5。apps/app はこの種類を発行しておらず（配下のページの権限をまとめて変える操作は、ページごとの `remove` と `upsert` として発行する）、発行されても必ず失敗する状態だった。
- **Selected Approach**: `@growi/core` の型、apps/app と vault-manager のコード、関連する spec の記述から取り除く。DB に残っていた場合は、方針の無い種類として諦める（Decision P）。
- **Rationale**: instruction の種類の一覧が実際の動きと一致し、「失敗時の方針」を決める対象が実在する instruction だけになる。どの instruction も 1 つの namespace にだけ commit を書く形になり、Decision O が成り立つ。
- **Trade-offs**: なし。

### Decision X: tree は長く動かす `git cat-file --batch` で読む

- **Context**: gc の後、isomorphic-git の `readTree` が読むたびに pack 全体をメモリに載せ、OOMKilled と処理の遅れを起こしていた（Research Log「pack からの読み取りとメモリ」）。
- **Alternatives Considered**:
  1. isomorphic-git に `cache` を渡す — pack の読み込みは 1 回で済むが、pack 全体（20,000 ページで約 110MB）が JS のメモリに残る。
  2. instruction ごとに `cache` を作り直す — 1 件の処理中は pack 全体を持ち、1 件ごとに読み直す。
  3. 読み取りのたびに `git cat-file` を起動する — 1 件の instruction で数千回プロセスを起動する。
  4. 長く動かす `git cat-file --batch` を 1 本使う。
- **Selected Approach**: 案 4。repo ごとに 1 本、最初の読み取りで起動し、cache の上限を小さくする `-c` を付ける。子プロセスが終了したら、答えを待っていた要求を新しい子プロセスで 1 回だけやり直す。答えの見出し行が要求と食い違ったときも、その子プロセスを止めて同じくやり直す。gc の後と停止時に入れ替える。tree の形式は自前で解析し、isomorphic-git と同じ名前の検査・並び順・mode の表記にする。書き込みは isomorphic-git のまま。
- **Rationale**: pack の読み取りと delta の展開を git に任せると、Node.js 側には読んだ tree だけが載る。git はすでに upload-pack・gc・`update-ref` のために container に入っている。
- **Trade-offs**: 子プロセスの管理（終了の検知、やり直し、gc の後の入れ替え）を自前で持つ。isomorphic-git が木を読むときの検査を写しているので、isomorphic-git の検査が変わったら追従が要る（design.md の Revalidation Triggers）。

### Decision Y: `bulk-upsert` の tree はディレクトリごとに 1 回だけ書く

- **現在**: 判断は今も有効。ディレクトリごとに 1 回だけ、1 つずつ書く作りは `applyNamespaceChanges` にあり、配置の反映（growi-vault-page-placement の PagePlacer）が書き込みと取り除きの両方に使う。`bulk-upsert` は無い。
- **Context**: 1 件ずつ root から tree を書き直す方式は、ページの数だけ途中の tree を書き、どこからも参照されない object を増やしていた。
- **Selected Approach**: 変わるディレクトリをメモリ上に組み立て、下から順に 1 回ずつ、同時には 1 つだけ書く。entry は instruction の順に反映する。同じ名前のファイルとディレクトリがあれば、後の entry の方が残る（`/x` が `x.md`、`/x.md/y` がディレクトリ `x.md` を作るので起こりうる）。
- **Rationale**: 結果の tree が 1 件ずつ反映した場合と同じであることを、git の index で同じ変更を加えた結果と比べるテストで固定した。書く tree が減るので、速くなり、gc の間隔も延びる。
- **Trade-offs**: 1 件の instruction の間、変わるディレクトリの項目をメモリに持つ（1,000 ページで高々その数のディレクトリ分）。tree の書き込みを並べて走らせないのは、isomorphic-git が書き込みごとに圧縮用の領域を V8 の heap の外に取るため。同時に書く数に比例して増え（1 件あたり約 0.28MB、1,000 件同時で RSS 344MB）、`--max-heap-size` では抑えられない。1 件ずつなら 2,000 件書いても 146MB だった。

### Decision Z: `bulk-upsert` は revision の本文を読みながら blob に書く

- **現在**: 判断は今も有効。本文を読みながら書く作りは `writeRevisionBlobs` にあり、配置の反映（growi-vault-page-placement の PagePlacer）が使う。`bulk-upsert` は無い。revision が見つからないページの扱いは Decision V ではなく、growi-vault-page-placement の Decision P5 による。
- **Context**: 本文を全部 Map に集めてから書いていたため、1,000 件分の本文（mongoose の document）と、MongoDB の既定のまとまり（最大 16MB）を同時に持っていた。
- **Selected Approach**: `bodyQueryByIds` を lean かつ 50 件ずつの cursor にし、読みながら blob を書く（同時に 16 件まで）。残すのは revision ID と blob の ID の対応だけ。書き込みが失敗したら、読み取りをやめ、書き込み中のものを待ってから失敗を返す（待たずに返すと、後から失敗した書き込みが誰にも受け取られない例外になり、プロセスが落ちる）。
- **Rationale**: 本文を持つのは書き込み中の 16 件と cursor の 50 件までになる。entry の順に patch を組み立てるので、revision が届く順に関係なく結果は同じ。
- **Trade-offs**: なし（revision が見つからない・本文が空・除外パスの扱いは Decision V のまま）。

### Decision AA: V8 の heap の上限は container のメモリ上限の 25% を既定にする

- **Context**: 上限を付けないと、V8 は heap を 190MB 前後まで広げ、Node.js の RSS は 500MB を超えた（Research Log）。apps/app の entrypoint は `V8_MAX_HEAP_SIZE`、無ければ cgroup の上限の 60%、無ければ V8 の既定値、の順で `--max-heap-size` を決めている。
- **Alternatives Considered**:
  1. apps/app と同じ 60% — 512Mi で 307MB。vault-manager では `cat-file`・upload-pack・gc の子プロセスと、heap の外のバッファ（40〜100MB）が同じ上限を使うので、足りなくなる。
  2. 25% — 512Mi で 128MB。実測で heap は 65MB 前後、RSS は 284MB、処理時間は上限なしの 1.5 倍。
  3. 上限を付けず、圧縮を pako に替える — 約 60MB 減るが 1.5 倍遅く、ブラウザ向けの API を消して isomorphic-git の分岐を変える回避策になる。
- **Selected Approach**: 案 2。順番は apps/app に合わせ、`V8_MAX_HEAP_SIZE` が数値でなければ、エラーを出して cgroup の値に進む。圧縮は CompressionStream のまま。
- **Rationale**: 128〜256MB のどれでも heap の大きさはほぼ同じで、小さい方が gc の子プロセスに余裕を残せる。
- **Trade-offs**: 上限なしより 1 件あたり約 1.5 倍遅い。heap の上限が 96MB を下回ると、大きな初期構築の途中で V8 が heap 不足で異常終了する（実測で 64MB は異常終了、96MB は完走）。25% が 96MB を下回るのはメモリ上限が 384Mi 未満の container で、そのような container は heap を広げても 20,000 ページの初期構築に足りない（Node.js だけで約 290MB 使う）。下限を設けて隠すことはせず、README に 512Mi 以上を前提と書き、小さい container では `V8_MAX_HEAP_SIZE` で上書きしてもらう。96MB を下回るときは entrypoint が警告を 1 行出し、OOMKilled の代わりに出る V8 の異常終了の原因を追えるようにする。512Mi の上限の中で、gc を含めて OOMKilled にならないかは確かめていない（Research Log）。

---

## 実装知見（Post-Implementation Discoveries）

### リクエスト本文の先頭を読むとき、ストリームを閉じてはいけない

検査のために本文の先頭を読む必要があるが、本文は upload-pack に**そのまま全部**渡さなければならない。`for await` で読むと、途中で抜けた時点でストリームが閉じられ、want 区間の後ろにある negotiation（`done` 等）が失われる。結果として upload-pack が入力待ちのまま応答せず、**shallow clone がハングした**（試作段階で実際に踏んだ）。

対処は、`pause()` で読み取りを止めて listener を外し、読み取った先頭を `spawnUploadPack({ stdinPrefix })` で書き戻してから残りを pipe する形。回帰試験は「読み取った先頭 ＋ 残り == 元の本文」という等式で固定した（`vault-want-guard.spec.ts`）。

### 拒否は HTTP 200 ＋ pkt-line 1 本の `ERR` で返す

upload-pack 自身が拒否時に返す形と同じなので、git クライアントは `fatal: remote error: <message>` と表示する。HTTP 4xx で返すと gateway が 502 に変換し（`proxyResult.status >= 400` の分岐）、クライアントには通信障害として見えて原因が分からなくなる。文言は「ビューに無い」と「そもそも存在しない」で共通にし、リポジトリが何を保持しているかを応答から推測できないようにする（要件 2.3）。

---

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| 検査を通さず `spawnUploadPack` を 'rpc' で呼ぶ実装が将来追加される | spawner の冒頭コメントで検査必須を明示。要件 5.6 として受け入れ基準化 |
| `uploadpack.allowReachableSHA1InWant` を有効化して object を ID で名指しできるようにする | design.md の Revalidation Triggers に登録。要件 5.6 の検査を blob / tree の到達性まで拡張することが前提（Decision D の案 1） |
| 公開する sparse filter のパターンを変えて README を直し忘れる | パターンから object ID を計算する単体テストが README を突き合わせる（`vault-sparse-filter.spec.ts`） |
| gc が公開した filter の blob を消し、README の clone コマンドが解決できなくなる | `refs/vault/sparse-filters/<name>` から参照させ、起動ごとに再設置する。ref 経由の blob が `gc --prune=now` を越えて残ることを単体テストで固定 |
| protocol v2 を通すと本文が解釈できず全拒否になる | 同上。gateway が `Git-Protocol` を転送しない現状が前提条件であることを明記 |
| 旧ゲスト用ビューの片付けが失敗し、ref や記録が残る | gateway がゲストを通さないので内容は配られない。失敗は error ログに残し、次の起動で再実行する（Decision G） |
| ref をファイルの削除だけで消して、`packed-refs` の中に残す | `git update-ref -d` を使う（Decision H） |
| 配置の指示が毎回失敗し、再試行が続く | 後続は止めず、待ってから列の最後へ積み直す。再試行が続いていることを error ログと `applyRetry` で知らせる。作り直しで、それより前の指示は処理済みになる（growi-vault-page-placement の research.md の Decision P5） |
| vault-manager を以前の版に戻すと、諦めた instruction が流し直される | design.md の「Migration Strategy」に記載し、リリースノートに書く |
| MongoDB のドライバを上げると、change stream の `close` だけで止まる動きや開始の時刻の扱いが変わる | design.md の Revalidation Triggers に登録。`vault-instruction-watch-start.integ.ts` と `vault-instruction-watcher.reconnect.integ.ts` で確かめ直す |
| `cat-file` の子プロセスが gc の置き換えた pack を持ち続け、メモリとディスクを使い続ける | gc の後（失敗した場合も）に入れ替える（Decision X）。単体テストで固定 |
| git の内部挙動（commit の到達性判定）に依存している | 到達性判定は自前の `merge-base` で行い、git 側の暗黙の挙動には依存しない。他ビューの commit 拒否は結合試験で固定 |

---

## References

- [gitnamespaces(7)](https://git-scm.com/docs/gitnamespaces) — namespace が読み取りのアクセス制御に使えないことの上流記述
- [git http-protocol](https://git-scm.com/docs/http-protocol) — want 区間を含む smart HTTP のリクエスト形式
- `.kiro/specs/growi-vault/research.md` — umbrella のアーキテクチャ選定根拠（Decision 3: namespace モデル採用 / Decision 4: view ref の合成）
- GitHub issue #11595 — 転送量削減の手段（partial clone / sparse-checkout）と本件の関係
