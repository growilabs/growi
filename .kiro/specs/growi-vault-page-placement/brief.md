# Brief: growi-vault-page-placement

**Parent**: umbrella spec `growi-vault`（進行管理は [roadmap.md](../growi-vault/roadmap.md)）

## Problem

GROWI Vault は、ページのファイルをページの権限に合った namespace（権限ごとのファイルの置き場）に置く。権限の変更・削除・改名のあとには、外れた namespace やパスから古いファイルを取り除く必要がある。

いまの vault-manager はファイルをパスだけで扱い、どのファイルがどのページのものかを知らない。そのため apps/app は、知らせ・DB・改名の記録から「そのページのファイルが、いまどの namespace のどのパスにありうるか」を推し量って取り除きの指示を出している。判定は apps/app が DB を読んだ時点で行い、vault-manager が適用するのはその後なので、判定と適用のあいだに別の変更がはさまると、古い判定のまま書く。

その結果、次の 2 種類の問題が作りとして残っている（一覧は GitHub issue #12494）。

- 取り除き損ねて、読めてはいけない namespace にファイルが残りうる。権限の変更・削除・改名と別の処理とが短い時間の中で重なったときか、DB の読み書きが失敗したときに起きる。
- 取り除きすぎや、古いリビジョンでの上書きで、読めるはずのファイルが消えたり古くなったりする。

ずれ検出と手動の再同期はファイルを書き足すだけで、余分なファイルを取り除けない。そのため、これらは Vault を作り直すまで直らない。推し量りのための仕組み（rename gate、改名をまたいだパスの読み替え、namespace の和からの取り除き、書き込み待ちの付け替えなど）は、apps/app と GROWI 本体の `PageOperation` に積み重なっており、取り除き損ねを個別に塞ぐたびに増えてきた。

## Current State

- 指示（`@growi/core` の `vault-instruction.ts`）は `upsert` / `bulk-upsert` / `remove` / `rename-prefix` / `reset-all`。payload は全 op 共通の平たい形で、全項目が省略可能。apps/app と vault-manager に、同じスキーマが手で重複している。
- vault-manager は、指示を全体で 1 列に 1 件ずつ処理する。apps/app は指示を並行に書くので、書き込みの順は保証されない。
- vault-manager は、ページとファイルの対応をどこにも持たない（growi-vault-manager の要件 3 が「逆引きのコレクションは要らない」と決めている）。一方で、GROWI の `revisions` はすでに直接読んでいる。
- 権限から namespace を決める処理は、ページの `grant` / `grantedGroups` / `grantedUsers` だけで決まる純粋な関数で、apps/app にある。
- 知らない種類の指示を受けた vault-manager は、再試行せずに「諦めた」と記録する。
- bootstrap は `reset-all` のあと、namespace ごとにためた `bulk-upsert` で全ページを書く。ずれ検出と手動の再同期も `bulk-upsert` だけを出す。

## Desired Outcome

- ページのファイルの配置先（namespace とパスの組）を、vault-manager が配置先の一覧として持つ。取り除きはパスではなくページを単位に行い、一覧にある配置先のうち、DB の記録と整合しない配置先をすべて取り除く。
- 配置先の判定は、vault-manager が指示を適用する時点の DB の記録だけで決まる。知らせの順番、判定から書き込みまでの隙間、古い知らせ、apps/app 側の読み取りの失敗によって、読めてはいけない namespace にファイルが残ることがない。
- 完全削除されたページ、ゴミ箱にあるページ、空のページ、リビジョンの無いページのファイルは、どの namespace にも残らない。
- 知らせの書き込みに失敗したり出し忘れたりしても、配置先の一覧と DB の全件の突合で自動で直る。ずれ検出・手動の再同期・bootstrap は、取り除きも含めた修復になる。
- apps/app の推し量りの仕組み（rename gate、保留と引き継ぎ、パスの読み替え、namespace の和からの取り除き、書き込み待ちの付け替え、入れ子の改名の 1 件ずつの移動）と、Vault のために GROWI 本体に足した欄が無くなる。
- この spec を入れたバージョンに上げたあと、管理者が Vault を作り直すまで、Vault は指示を処理せず clone も受け付けない。これを運用の約束ではなく、作りで守る。

## Approach

**vault-manager が、適用する時点の DB からページを読んで、配置を反映する。**

この文書では、GROWI の DB にあるページのいまの状態を「DB の記録」、そこから求めた配置先を「DB の記録と整合する配置先」、ページのファイルをその配置先にだけ置き、それ以外の配置先から取り除くことを「配置の反映」と呼ぶ。

- apps/app の指示は「これらのページが変わった」という知らせ（ページ ID の一覧、または全件の突合のためのページ ID の範囲）だけにする。パス・権限・リビジョンは持たせない。
- vault-manager は適用する時点で `pages` を読み、パス、権限から決まる namespace の集合、最新のリビジョンを求める。配置先の一覧と比べて、DB の記録と整合しない配置先のファイルを取り除き、整合する配置先に書く。ページが DB に無い、ゴミ箱にある、空である、リビジョンが無いときは「配置先なし」として、一覧にある配置先をすべて取り除く。
- namespace は vault-manager の中だけの概念にする。ページの権限から namespace を決める規則と、読む人が読める namespace を決める規則を vault-manager に置く。apps/app は clone のとき、namespace の名前の一覧ではなく、読む人の情報（利用者の ID と所属グループの ID）を渡す。所属グループを引くことと、PAT のスコープで読める範囲を絞ること（将来）は、apps/app が決めて読む人の情報に含める。`@growi/core` には、指示と clone の受け渡しの型だけを置く。
- フォルダの移動（`rename-prefix`）は残さない。大きな配下の改名も、ページごとの配置の反映で扱う。
- 配置先の一覧は「先に配置先を足す → git を書く → 一覧を確定する」の順で更新し、一覧がつねに「ファイルがありうる配置先」を含むようにする。
- 取り除きを諦めない。ページの側の理由で置けないとき（リビジョンが無いなど）は、失敗ではなく「配置先なし」として扱う。
- 配置先の一覧と `pages` の全件の突合を vault-manager の処理として持ち、bootstrap・ずれ検出・手動の再同期をその上に載せる。

**この形を選んだ理由**: 判定を「適用する時点の DB」1 か所に集めるので、順番・隙間・古い知らせの問題が、対策を足すのではなく、原因になっているコードを消すことで閉じる。apps/app から推し量りの仕組みが無くなり、コードは全体で大きく減る見込み。知らせが ID だけなので、知らせの出どころ（ページのイベント、全件の突合、将来の `pages` の変更の購読）を増やしても、配置の反映の本体は変わらない。

**退けた案**:
- apps/app が配置先を計算し、DB を読んだ時刻を指示に付けて、vault-manager が古い指示を捨てる案。vault-manager に同じ配置先の一覧が要るうえ、apps/app に計算と時刻の受け渡しが残る。すべての書き手が時刻を正しく付ける必要があり、完全削除は別の扱いが要る。
- 今の指示を残し、ページ ID で取り除けるようにするだけの案。古い判定のまま書く問題が残るうえ、古い `upsert` が新しい正しいファイルを消し、外れたはずの namespace に書き戻す筋が新しく生まれる。
- vault-manager が `pages` の変更を直接購読し、apps/app の知らせをなくす案。閲覧の記録などで `pages` の更新は多く、再開位置の失効や多重化での配り方も別に要る。この spec の形なら、後で知らせの出どころをこれに替えても本体は変わらないので、今は採らない。
- 権限から namespace を決める規則を `@growi/core` に置き、apps/app と vault-manager の両方から使う案。namespace は Vault の中だけの概念で、この spec のあとはページの namespace を決めるのが vault-manager だけになるので、共有の型と汎用の関数を置く `@growi/core` に置く理由が無い。
- 配置先の一覧を git の中に持つ案。ref と一覧が同時に更新されるが、ページ ID から引く処理が重くなり、多重化でのページ単位の排他にも使えない。

## Scope

- **In**:
  - vault-manager が持つ配置先の一覧と、配置の反映
  - 指示の新しい形（`@growi/core` の型。op ごとに分けた型にし、重複しているスキーマを 1 つにする）
  - namespace を vault-manager の中だけの概念にすること（ページの namespace と、読む人が読める namespace の規則を vault-manager に置き、clone の受け渡しを読む人の情報に変える）
  - apps/app の知らせの出し方の簡素化と、推し量りの仕組みの削除
  - 配置先の一覧と `pages` の全件の突合と、bootstrap・ずれ検出・手動の再同期の載せ替え
  - 配置先の一覧の形式のバージョンを持ち、バージョンが合わない Vault を作り直すまで動かさない仕組み
  - growi-vault-manager の境界（「GROWI の知識を持たない」「逆引きのコレクションは要らない」）を改めること
- **Out**:
  - vault-manager の多重化（growi-vault-ha が後で扱う）
  - 利用者ごとのビューの合成と、clone の配信（パスと namespace の優先順で合成する今の形を変えない）
  - PAT 認証と、読む人の所属グループを引く処理（apps/app が持ち続ける）
  - 配置先の一覧を作り直さずに既存の Vault を移す処理（管理者の作り直しで始める）
  - GROWI 本体のページ保存の不具合（#12494 の「Vault の外の不具合」）
  - Vault のビューの履歴が残り続ける件（roadmap の別の節）

## Boundary Candidates

- **配置先の規則**: ページの DB の記録（パス、権限、ゴミ箱・空・リビジョンの有無）から、DB の記録と整合する配置先の集合を求める純粋な関数。vault-manager に置き、namespace の決め方とパスの対応を含む。
- **配置先の一覧**: ページ ID から配置先を引け、配置先から主張しているページを引ける一覧と、その更新の順序。
- **配置の反映**: 配置先の一覧と、DB の記録と整合する配置先の差から、取り除きと書き込みを namespace ごとの commit にまとめて適用する処理。
- **知らせ**: apps/app がページの変更を ID で知らせる経路。まとめ方と、書き込みの失敗の扱いを含む。
- **全件の突合**: 配置先の一覧と `pages` の両方を範囲ごとに読み、配置の反映に渡す処理と、それを使う bootstrap・ずれ検出・手動の再同期。
- **形式のバージョンと移行**: 配置先の一覧の形式のバージョンの判定と、バージョンが合わないあいだ指示と clone を止める仕組み。

## Out of Boundary

- 利用者ごとのビューの合成（`vault-view-composer.ts`）とツリーの正規化
- git smart HTTP の配信、PAT 認証、読む人の所属グループの解決
- squash と gc（配置先の一覧と矛盾しない範囲の調整は含む）
- vault-manager の多重化、指示の取り合い、namespace ごとの排他

## Upstream / Downstream

- **Upstream**:
  - `growi-vault-manager`: 指示の購読、失敗時の方針、`reset-all`、namespace の commit と `vault_namespace_state`
  - `growi-vault-gateway`: PageService のイベントの購読と VaultDispatcher（この spec が置き換える部分を含む）
  - `growi-vault-resilience`: bootstrap の状態の管理と heartbeat、ずれ検出の起動
  - `growi-vault-reconcile`: 手動の再同期の受け付け、権限による対象の絞り込み、回数の制限、履歴
  - GROWI 本体の `pages` と `revisions` のスキーマ（vault-manager が読み取り専用で読む）
- **Downstream**:
  - `growi-vault-ha`: 配置先の一覧をページ単位の排他の単位として使う。namespace ごとの排他だけでは、複数の namespace にまたがる配置の反映の古い書き込みを防げない。

## Existing Spec Touchpoints

- **Extends**（この spec が約束を変える。この spec が該当部分を引き継いで残る sub-spec になり、各 spec には参照と Out of Boundary を残す）:
  - `growi-vault-manager`: 冒頭の境界（GROWI の知識を持たない）、要件 2（指示の種類）、要件 3（逆引きのコレクションは要らない）、要件 14・15（取り除きを諦める方針）
  - `growi-vault-gateway`: 要件 4 のうち、イベントから指示を作る部分（rename gate、パスの読み替え、namespace の和からの取り除き、書き込み待ちの扱い）
  - `growi-vault-resilience`: ずれ検出と bootstrap が出す指示（取り除きを含む修復になる）
  - `growi-vault-reconcile`: 再同期が出す指示（取り除きを含む修復になる）
- **Adjacent**:
  - `growi-vault-ha`: 配置先の一覧の持ち方を前提として使う。この spec は多重化を扱わない。

## Constraints

- **知る範囲を絞る**: vault-manager が読む `pages` の欄は、配置先の規則に要るもの（パス、権限の 3 欄、ゴミ箱・空の判定、リビジョン）に限る。読み取りは primary から行い、遅れた複製から読まない。
- **更新の順番と互換**: 指示の型は `@growi/core` の公開の型なので、changeset とリリースが要る。古い vault-manager は知らない種類の指示を諦めるので、vault-manager と apps/app は同じリリースにそろえて上げ、配置先の一覧の形式のバージョンが合わないあいだは Vault を動かさない。
- **移行**: 新しいバージョンに上げたあと、管理者が作り直すまで Vault を動かさない。作り直しは bootstrap で行うので、bootstrap が途中のページを落とさないこと（#12494 の C の bootstrap の 4 件）を、この spec を出す前に直す。
- **公開の文書に書かないもの**: まだ直していない取り除き損ねの具体的な起こし方（どの操作をどの順に重ねると何が残るか）は、この spec の文書にも PR にも書かない。
- **未決（design の段階で決める）**:
  - 大きな配下の改名（1 万ページ、10 万ページ）が、ページごとの配置の反映で十分に速いか。配置先の一覧に blob の ID を持つ形で測って決める。足りなければ、まず木の書き換えを 1 回の走査にまとめる。
  - 知らせをまとめる場所（apps/app 側か、vault-manager が待っている知らせを合わせて読む形か）。
  - 全件の突合の頻度と起動のきっかけ、今の更新日時によるずれ検出を残すかどうか。
  - 同じ namespace の同じパスに 2 つのページが当たったとき、どちらのページの内容を置くか（`pages.path` に一意の制約は無い）。
  - `@growi/core` のバージョンの上げ方（minor か major か）。
  - bootstrap を GROWI のメンテナンスモードの間だけ始められるようにするか（データのインポートと同じ形）。読んでから書くまでの編集を古い本文で上書きする問題を避けるための案だが、この spec では vault-manager が適用する時点のリビジョンを読むので、要らなくなる見込み。
