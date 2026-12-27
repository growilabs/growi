# Requirements Document

## Project Description (Input)
GROWI Vault の管理者と、Vault を clone する利用者は、ページの権限の変更・削除・改名のあとに、読めてはいけない namespace（権限ごとのファイルの置き場）にページのファイルが残ったり、読めるはずのファイルが消えたり古くなったりする問題を抱えている。いまの vault-manager はファイルをパスだけで扱い、どのファイルがどのページのものかを知らないので、apps/app が知らせ・DB・改名の記録からファイルの配置先を推し量って取り除きの指示を出している。判定は apps/app が DB を読んだ時点で行い、適用はその後なので、あいだに別の変更がはさまると古い判定のまま書く。ずれ検出と手動の再同期はファイルを書き足すだけなので、こうした食い違いは Vault を作り直すまで直らない（一覧は GitHub issue #12494）。

この spec では、vault-manager がページごとの配置先（namespace とパスの組）の一覧を持ち、指示を適用する時点の DB からページを読んで、配置を反映するようにする。apps/app の指示は「これらのページが変わった」という知らせだけにし、推し量りの仕組み（rename gate、改名をまたいだパスの読み替え、namespace の和からの取り除き、フォルダの移動など）を取り除く。配置先の一覧と `pages` の全件の突合を vault-manager に持たせ、bootstrap・ずれ検出・手動の再同期を、取り除きを含む修復にする。この spec を入れたバージョンに上げたあとは、管理者が Vault を作り直すまで Vault を動かさない。背景、退けた案、未決の点は [brief.md](./brief.md) にある。

## Introduction

GROWI Vault は、wiki のページを権限ごとの namespace に分けて置き、利用者が読める namespace を合わせたものを git リポジトリとして clone させる。ページの権限が変わる、ページが削除される、ページが改名されると、そのページのファイルを古い配置先から取り除き、新しい配置先に置く必要がある。

この spec は、ページのファイルの配置先を、GROWI の DB にあるページのいまの記録だけで決まるものにする。GROWI はページが変わったことだけを Vault に知らせ、Vault は知らせを反映する時点の DB の記録から配置先を求めて、そのページのファイルをその配置先にだけ置く。知らせの順番や古さによって、読めてはいけない namespace にファイルが残らないようにし、知らせが届かなかったときも、定期的な全件の突合で直るようにする。

この文書では、次の言葉を使う。

- **namespace**: 権限ごとのファイルの置き場（公開、リンクを知っている人だけ、グループごと、本人だけ）。
- **配置先**: ページのファイルがある namespace とパスの組。1 つのページが複数のグループに公開されていれば、配置先は複数になる。
- **DB の記録**: GROWI の DB にある、ページのいまの状態（パス、権限、ゴミ箱にあるかどうか、空かどうか、いまのリビジョン）。
- **DB の記録と整合する配置先**: 要件 1 の規則で、ページの DB の記録から求めた配置先の集まり。
- **配置の反映**: ページのファイルを、DB の記録と整合する配置先にだけ置き、それ以外の配置先から取り除くこと。
- **全件の突合**: Vault にあるファイルと GROWI のページの全体を突き合わせ、配置先が食い違っているページの配置を反映すること。

## Boundary Context

- **In scope**:
  - ページの DB の記録から、DB の記録と整合する配置先を決める規則
  - ページが変わったときの Vault への知らせと、知らせを受けた配置の反映
  - ページの作成・複製（配下ごとの複製を含む）・更新・削除・完全削除・ゴミ箱からの復元（配下ごとの復元を含む）・リビジョンの差し戻し・改名（配下の改名、中断した改名の再開を含む）・権限の変更（配下の一括変更、グループの削除による書き換えを含む）の反映
  - 同じ配置先を複数のページが主張する場合の扱い
  - 全件の突合と、それによる自動の修復
  - Vault の作り直し（bootstrap）と、管理者・一般の利用者が起動する手動の再同期を、取り除きを含む修復にすること
  - この spec を入れたバージョンに上げたあと、作り直すまで Vault を止めること
- **Out of scope**:
  - vault-manager を複数動かすこと（`growi-vault-ha` が扱う）
  - 利用者ごとのビューの合成、clone の配信、PAT 認証、利用者が読める namespace の規則の変更
  - ページのパスからファイルのパスを決める規則の変更（今の規則を変えない）
  - 作り直さずに既存の Vault を新しい作りへ移す処理
  - GROWI 本体のページ保存の不具合（GitHub issue #12494 の「Vault の外の不具合」）
  - Vault のビューの履歴が残り続ける件
- **Adjacent expectations**:
  - GROWI の DB の記録が、配置先を決める唯一のよりどころである。
  - 作り直しは、`growi-vault-resilience` の bootstrap の進め方（状態の管理、再試行、管理画面の表示）に乗る。bootstrap が途中のページを落とさないこと（GitHub issue #12494 の bootstrap の項目）は、この spec を出す前に別に直す。
  - 手動の再同期の受け付け、起動できる範囲の上限、同時に動かせる数、履歴の表示は、`growi-vault-reconcile` の仕組みに乗る。

## Requirements

### Requirement 1: DB の記録と整合する配置先の規則

**Objective:** As a Vault を clone する利用者, I want 各ページのファイルが、ページのいまの権限で読める namespace にだけ、いまのパスとリビジョンで置かれていること, so that 読めてはいけないページを読めず、読めるページは最新の内容で読める

#### Acceptance Criteria
1. The GROWI Vault shall ページの DB の記録と整合する配置先を、そのページのいまのパス、権限、ゴミ箱にあるかどうか、空かどうか、いまのリビジョンの有無だけから決める。
2. The GROWI Vault shall ページの権限から namespace を決める規則と、ページのパスからファイルのパスを決める規則を、この spec の前と同じにする。
3. If ページが GROWI の DB に無い、ゴミ箱にある、空である、またはいまのリビジョンが無い場合, the GROWI Vault shall そのページの DB の記録と整合する配置先を無しとする。
4. If ページの権限が、Vault の知らない種類である場合, the GROWI Vault shall そのページの DB の記録と整合する配置先を無しとする。
5. The GROWI Vault shall ページのファイルの中身を、そのページのいまのリビジョンの本文にする。

### Requirement 2: 配置の反映

**Objective:** As a GROWI の管理者, I want Vault が、ページが変わるたびに、反映する時点の DB の記録に合わせてそのページの配置を反映すること, so that 知らせの順番や古さによって、読めてはいけない namespace にファイルが残らない

#### Acceptance Criteria
1. When ページが変わったことを知った場合, the GROWI Vault shall 知らせを反映する時点で GROWI の DB に確定している最新の記録から、そのページの DB の記録と整合する配置先を求め、配置を反映する。
2. When ページの配置を反映する場合, the GROWI Vault shall そのページのファイルを、DB の記録と整合する配置先のすべてに置き、それ以外のすべての配置先から取り除く。
3. The GROWI Vault shall 配置の反映の結果を、知らせが届いた順番、知らせの数、知らせを出した時点のページの状態によらず、最後に反映した時点の DB の記録だけで決める。
4. The GROWI Vault shall ページの配置先の判定に、知らせが運んできたパスや権限を使わない。
5. When ページが完全に削除された場合, the GROWI Vault shall そのページのファイルを、削除の前に置かれていたすべての配置先から取り除く。
6. The GROWI Vault shall ページのファイルがどの配置先にあるかを把握し、そのページの配置を反映するとき、把握しているすべての配置先を取り除きの対象にする。
7. The GROWI Vault shall 同じ DB の記録のページの配置を何度反映しても、同じ結果にする。
8. If 配置の反映の途中で処理が止まった場合, the GROWI Vault shall 止まった時点でそのページのファイルが置かれているすべての配置先を、把握している状態にする。

### Requirement 3: ページの変更の知らせ

**Objective:** As a GROWI の管理者, I want GROWI のページが変わるすべての操作が Vault に知らされること, so that Vault が変更を取りこぼさない

#### Acceptance Criteria
1. When ページが作成・複製・更新・削除・完全削除・ゴミ箱から復元・リビジョンの差し戻し・改名・権限の変更のいずれかをされた場合, the GROWI Vault shall その操作で DB の記録が変わったすべてのページの配置を反映する。
2. When 配下のページがまとめて複製・改名・削除・復元された場合, the GROWI Vault shall 配下のうち DB の記録が変わったすべてのページの配置を反映する。
3. When 配下のページの権限がまとめて変更された場合, the GROWI Vault shall 権限が変わったすべてのページの配置を反映する。
4. When グループが削除され、そのグループに公開していたページの権限が書き換えられた場合, the GROWI Vault shall 権限が変わったすべてのページの配置を反映する。
5. When 中断した改名が再開された場合, the GROWI Vault shall 再開で DB の記録が変わったすべてのページの配置を反映する。
6. If 改名の範囲にあるのに、改名で DB のパスが変わらなかったページがある場合, the GROWI Vault shall そのページのファイルを動かさない。
7. The GROWI Vault shall 知らせや配置の反映のために、GROWI でのページの保存・削除・改名・権限の変更を遅らせたり失敗させたりしない。

### Requirement 4: 同じ配置先を複数のページが主張する場合

**Objective:** As a Vault を clone する利用者, I want 同じ namespace の同じパスに当たるページが複数あっても、ほかのページのファイルが巻き添えで消えないこと, so that 読めるはずのページが Vault から欠けない

#### Acceptance Criteria
1. While 同じ配置先に当たるページが複数ある間, the GROWI Vault shall その配置先にファイルを 1 つだけ置き、その中身を決まった規則で選んだ 1 つのページのものにする。
2. When 同じ配置先に当たるページの 1 つがその配置先から外れた場合, the GROWI Vault shall 残りのページがあるあいだはその配置先のファイルを取り除かず、外れたページの中身が置かれていたときは、残りのページから選び直した中身に置き換える。
3. When 配置先に当たるページが 1 つも無くなった場合, the GROWI Vault shall その配置先のファイルを取り除く。
4. The GROWI Vault shall 同じ配置先に当たるページの集まりが同じであれば、ページの配置を反映した順番によらず、同じページの中身を置く。

### Requirement 5: 失敗と再試行

**Objective:** As a GROWI の管理者, I want 配置の反映の失敗によって、読めてはいけない namespace にファイルが残り続けないこと, so that 一時的な障害のあとも Vault が正しい状態に戻る

#### Acceptance Criteria
1. If 配置の反映が一時的な障害で失敗した場合, the GROWI Vault shall 成功するまで配置の反映を再試行し、取り除くべきファイルを残したまま配置の反映を諦めない。
2. If ページのリビジョンの本文が見つからないなど、ページの側の理由でファイルを置けない場合, the GROWI Vault shall そのページの DB の記録と整合する配置先を無しとして配置を反映し、配置の反映を失敗として扱わない。
3. While 配置の反映の再試行が続いている間, the GROWI Vault shall 再試行が続いていることを、管理者が管理画面と状態の確認の口から確かめられるようにし、最後の失敗の内容は管理画面だけで見せる。
4. If Vault への知らせの書き込みが失敗した場合, the GROWI Vault shall 失敗をログに残し、その知らせで配置を反映するはずだったページを、全件の突合（要件 6）で反映する。

### Requirement 6: 全件の突合

**Objective:** As a GROWI の管理者, I want 知らせが届かなかったページや、Vault にだけ残っているファイルが、管理者の操作なしに直ること, so that Vault の食い違いが作り直すまで残らない

#### Acceptance Criteria
1. The GROWI Vault shall 全件の突合を定期的に行い、その間隔を管理者が設定で変えられるようにする。
2. When 全件の突合を行う場合, the GROWI Vault shall GROWI のページと、Vault がファイルの配置先を把握しているページの両方を対象にし、配置先が食い違っているページの配置を反映する。
3. When 全件の突合で、GROWI の DB に無いページのファイルが Vault にあることを見つけた場合, the GROWI Vault shall そのファイルを取り除く。
4. While 全件の突合を行っている間, the GROWI Vault shall 利用者の clone と、ほかのページの変更の反映を止めない。
5. The GROWI Vault shall 最後に全件の突合を行った時刻、配置を反映したページの数、失敗の有無を、管理者が管理画面から確かめられるようにする。
6. When 全件の突合で食い違いが無かったページがある場合, the GROWI Vault shall そのページの namespace の内容を変えない。

### Requirement 7: 作り直し

**Objective:** As a GROWI の管理者, I want Vault の作り直しが、ページを落とさず、余分なファイルも残さないこと, so that 作り直したあとの Vault が GROWI のページと一致する

#### Acceptance Criteria
1. When 管理者が Vault の作り直しを始めた場合, the GROWI Vault shall それまでの Vault の内容と、ファイルの配置先の把握をすべて捨て、全件の突合で全ページの配置を反映する。
2. While 作り直しが終わるまでの間, the GROWI Vault shall 利用者の clone を断り、作り直し中であることを伝える。
3. When 作り直しが終わった場合, the GROWI Vault shall 作り直しを始めた時点より後に変わったページも、変わったあとの DB の記録のとおりに置かれているようにする。
4. The GROWI Vault shall 作り直しの途中で GROWI が再起動しても、作り直しを終えたときに置かれていないページを残さない。

### Requirement 8: 手動の再同期

**Objective:** As a GROWI の管理者または一般の利用者, I want 特定の範囲を再同期すると、書き足すだけでなく余分なファイルも取り除かれること, so that 局所的な食い違いを、作り直さずに直せる

#### Acceptance Criteria
1. When 管理者または一般の利用者が範囲を指定して再同期を起動した場合, the GROWI Vault shall その範囲にある GROWI のページと、その範囲にファイルが置かれていると把握しているページの両方の配置を反映する。
2. When 一般の利用者が再同期を起動した場合, the GROWI Vault shall 範囲の中のページの配置を、その利用者が読めるかどうかによらず反映する。
3. The GROWI Vault shall 再同期による配置の反映で、起動した利用者が読める namespace を広げない。
4. The GROWI Vault shall 再同期を起動する経路、範囲のページ数の上限、同時に動かせる再同期の数の制限、再同期の履歴の表示を、この spec の前と同じにする。
5. When 再同期の範囲に、削除されて GROWI の DB に無いページのファイルがある場合, the GROWI Vault shall そのファイルを取り除く。
6. When 一般の利用者に再同期の受け付けや結果を返す場合, the GROWI Vault shall その利用者が読めないページの存在や数が分かる情報を含めない。ただし、範囲のページ数の上限（要件 8.4）で受け付けたか断ったかの違いは除く（上限の判定は読めないページも数えるので、読めないページが上限を超えるほどあることは分かりうる。GROWI のページツリーも読めないページを含む配下の数を見せている）。

### Requirement 9: 新しいバージョンへの移行

**Objective:** As a GROWI の管理者, I want この spec を入れたバージョンに上げたとき、作り直すまで Vault が古い作りの内容を配らないこと, so that 取り除けないファイルを含む Vault が clone されない

#### Acceptance Criteria
1. While この spec を入れたバージョンに上げたあと、Vault が作り直されていない間, the GROWI Vault shall ページの変更を Vault に反映せず、利用者の clone を断り、作り直しが必要であることを伝える。
2. While Vault が作り直されていない間, the GROWI Vault shall 作り直しが必要であることと、作り直しを始める操作を、管理画面に表示する。
3. While Vault が作り直されていない間, the GROWI Vault shall GROWI の wiki の利用（閲覧、編集、改名、権限の変更など）を妨げない。
4. If GROWI と vault-manager が、ファイルの配置先の把握のしかたが異なる組み合わせのバージョンで動いている場合, the GROWI Vault shall ページの変更を反映せず、利用者の clone を断り、管理画面にバージョンの不一致を表示する。
5. When 管理者が作り直しを終えた場合, the GROWI Vault shall ページの変更の反映と、利用者の clone の受け付けを始める。
6. If この spec の vault-manager が、この spec より前の GROWI と組み合わされた場合, the GROWI Vault shall その GROWI からの内部の要求（ビューの合成、git の取得、ストレージの統計）を断り、組み合わせが合わないことと、合う GROWI と vault-manager のバージョンを、断る理由として返し、その GROWI が書いた指示を諦めるときの理由にも残す。

### Requirement 10: 変えないこと

**Objective:** As a Vault を clone する利用者, I want この spec の前と同じ形で Vault を clone できること, so that 作り直したあとも同じ手順と同じファイルの配置で使える

#### Acceptance Criteria
1. The GROWI Vault shall clone の認証、利用者が読める namespace の判定、ビューの合成、clone で得られるファイルのパスの規則を、この spec の前と同じにする。
2. The GROWI Vault shall 作り直したあとの各 namespace のファイルの配置を、同じ DB の記録に対して、この spec の前の作りが正しく反映した場合と同じにする。
