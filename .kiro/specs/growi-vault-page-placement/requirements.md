# Requirements Document

## Project Description (Input)
GROWI Vault の管理者と、Vault を clone する利用者は、ページの権限の変更・削除・改名のあとに、読めてはいけない namespace（権限ごとのファイルの置き場）にページのファイルが残ったり、読めるはずのファイルが消えたり古くなったりする問題を抱えている。いまの vault-manager はファイルをパスだけで扱い、どのファイルがどのページのものかを知らないので、apps/app が知らせ・DB・改名の記録から置き場所を推し量って取り除きの指示を出している。判定は apps/app が DB を読んだ時点で行い、適用はその後なので、あいだに別の変更がはさまると古い判定のまま書く。ずれ検出と手動の再同期はファイルを書き足すだけなので、こうした食い違いは Vault を作り直すまで直らない（一覧は GitHub issue #12494）。

この spec では、vault-manager がページの置き場所（namespace とパス）の記録を持ち、指示を適用する時点の DB からページを読んで置き直すようにする。apps/app の指示は「これらのページが変わった」という知らせだけにし、推し量りの仕組み（rename gate、改名をまたいだパスの読み替え、namespace の和からの取り除き、フォルダの移動など）を取り除く。記録と `pages` の全件の突き合わせを vault-manager に持たせ、bootstrap・ずれ検出・手動の再同期を、取り除きを含む修復にする。この spec を入れたバージョンに上げたあとは、管理者が Vault を作り直すまで Vault を動かさない。背景、退けた案、未決の点は [brief.md](./brief.md) にある。

## Introduction

GROWI Vault は、wiki のページを権限ごとの namespace に分けて置き、利用者が読める namespace を合わせたものを git リポジトリとして clone させる。ページの権限が変わる、ページが削除される、ページが改名されると、そのページのファイルを古い置き場所から取り除き、新しい置き場所に置く必要がある。

この spec は、ページのファイルの置き場所を、ページの「いまの状態」だけで決まるものにする。GROWI はページが変わったことだけを Vault に知らせ、Vault は知らせを反映する時点のページの状態から置き場所を求めて、そのページのファイルを、あるべき場所にだけ置く。知らせの順番や古さによって、読めてはいけない namespace にファイルが残らないようにし、知らせが届かなかったときも、定期的な全件の突き合わせで直るようにする。

この文書では、次の言葉を使う。

- **namespace**: 権限ごとのファイルの置き場（公開、リンクを知っている人だけ、グループごと、本人だけ）。
- **置き場所**: ページのファイルがある namespace とパスの組。1 つのページが複数のグループに公開されていれば、置き場所は複数になる。
- **あるべき置き場所**: 要件 1 の規則でページのいまの状態から求めた置き場所の集まり。
- **置き直し**: ページのファイルを、あるべき置き場所にだけ置き、それ以外の置き場所から取り除くこと。
- **全件の突き合わせ**: Vault にあるファイルと GROWI のページの全体を突き合わせ、食い違っているページを置き直すこと。

## Boundary Context

- **In scope**:
  - ページの状態からあるべき置き場所を決める規則
  - ページが変わったときの Vault への知らせと、知らせを受けた置き直し
  - ページの作成・更新・削除・完全削除・ゴミ箱からの復元（配下ごとの復元を含む）・リビジョンの差し戻し・改名（配下の改名、中断した改名の再開を含む）・権限の変更（配下の一括変更、グループの削除による書き換えを含む）の反映
  - 同じパスを複数のページが主張する場合の扱い
  - 全件の突き合わせと、それによる自動の修復
  - Vault の作り直し（bootstrap）と、管理者・一般の利用者が起動する手動の再同期を、取り除きを含む修復にすること
  - この spec を入れたバージョンに上げたあと、作り直すまで Vault を止めること
- **Out of scope**:
  - vault-manager を複数動かすこと（`growi-vault-ha` が扱う）
  - 利用者ごとのビューの合成、clone の配信、PAT 認証、利用者が読める namespace の判定
  - ページのパスからファイルのパスを決める規則の変更（今の規則を変えない）
  - 作り直さずに既存の Vault を新しい作りへ移す処理
  - GROWI 本体のページ保存の不具合（GitHub issue #12494 の「Vault の外の不具合」）
  - Vault のビューの履歴が残り続ける件
- **Adjacent expectations**:
  - GROWI の DB にあるページの状態（パス、権限、ゴミ箱にあるか、空か、いまのリビジョン）が、置き場所を決める唯一のよりどころである。
  - 作り直しは、`growi-vault-resilience` の bootstrap の進め方（状態の管理、再試行、管理画面の表示）に乗る。bootstrap が途中のページを落とさないこと（GitHub issue #12494 の bootstrap の項目）は、この spec を出す前に別に直す。
  - 手動の再同期の受け付け、起動できる範囲の上限、同時に動かせる数、履歴の表示は、`growi-vault-reconcile` の仕組みに乗る。

## Requirements

### Requirement 1: あるべき置き場所の規則

**Objective:** As a Vault を clone する利用者, I want 各ページのファイルが、ページのいまの権限で読める namespace にだけ、いまのパスとリビジョンで置かれていること, so that 読めてはいけないページを読めず、読めるページは最新の内容で読める

#### Acceptance Criteria
1. The GROWI Vault shall ページのあるべき置き場所を、そのページのいまのパス、権限、ゴミ箱にあるかどうか、空かどうか、いまのリビジョンの有無だけから決める。
2. The GROWI Vault shall ページの権限から namespace を決める規則と、ページのパスからファイルのパスを決める規則を、この spec の前と同じにする。
3. If ページが GROWI の DB に無い、ゴミ箱にある、空である、またはいまのリビジョンが無い場合, the GROWI Vault shall そのページのあるべき置き場所を無しとする。
4. If ページの権限が、Vault の知らない種類である場合, the GROWI Vault shall そのページのあるべき置き場所を無しとする。
5. The GROWI Vault shall ページのファイルの中身を、そのページのいまのリビジョンの本文にする。

### Requirement 2: 置き直し

**Objective:** As a GROWI の管理者, I want Vault が、ページが変わるたびにそのページを、反映する時点の状態に合わせて置き直すこと, so that 知らせの順番や古さによって、読めてはいけない namespace にファイルが残らない

#### Acceptance Criteria
1. When ページが変わったことを知った場合, the GROWI Vault shall そのページを、知らせを反映する時点で GROWI の DB に確定している最新のページの状態から求めたあるべき置き場所に合わせて置き直す。
2. When ページを置き直す場合, the GROWI Vault shall そのページのファイルを、あるべき置き場所のすべてに置き、それ以外のすべての置き場所から取り除く。
3. The GROWI Vault shall 置き直しの結果を、知らせが届いた順番、知らせの数、知らせを出した時点のページの状態によらず、最後に置き直した時点のページの状態だけで決める。
4. The GROWI Vault shall ページの置き場所の判定に、知らせが運んできたパスや権限を使わない。
5. When ページが完全に削除された場合, the GROWI Vault shall そのページのファイルを、削除の前に置かれていたすべての置き場所から取り除く。
6. The GROWI Vault shall ページのファイルがどの置き場所にあるかを把握し、そのページを置き直すとき、把握しているすべての置き場所を取り除きの対象にする。
7. The GROWI Vault shall 同じ状態のページを何度置き直しても、同じ結果にする。
8. If 置き直しの途中で処理が止まった場合, the GROWI Vault shall 止まった時点でそのページのファイルが置かれているすべての置き場所を、把握している状態にする。

### Requirement 3: ページの変更の知らせ

**Objective:** As a GROWI の管理者, I want GROWI のページが変わるすべての操作が Vault に知らされること, so that Vault が変更を取りこぼさない

#### Acceptance Criteria
1. When ページが作成・更新・削除・完全削除・ゴミ箱から復元・リビジョンの差し戻し・改名・権限の変更のいずれかをされた場合, the GROWI Vault shall その操作で状態が変わったすべてのページを置き直す。
2. When 配下のページがまとめて改名・削除・復元された場合, the GROWI Vault shall 配下のうち状態が変わったすべてのページを置き直す。
3. When 配下のページの権限がまとめて変更された場合, the GROWI Vault shall 権限が変わったすべてのページを置き直す。
4. When グループが削除され、そのグループに公開していたページの権限が書き換えられた場合, the GROWI Vault shall 権限が変わったすべてのページを置き直す。
5. When 中断した改名が再開された場合, the GROWI Vault shall 再開で状態が変わったすべてのページを置き直す。
6. If 改名の範囲にあるのに、改名で DB のパスが変わらなかったページがある場合, the GROWI Vault shall そのページのファイルを動かさない。
7. The GROWI Vault shall 知らせや置き直しのために、GROWI でのページの保存・削除・改名・権限の変更を遅らせたり失敗させたりしない。

### Requirement 4: 同じパスを複数のページが主張する場合

**Objective:** As a Vault を clone する利用者, I want 同じ namespace の同じパスに当たるページが複数あっても、ほかのページのファイルが巻き添えで消えないこと, so that 読めるはずのページが Vault から欠けない

#### Acceptance Criteria
1. While 同じ namespace の同じパスに当たるページが複数ある間, the GROWI Vault shall その置き場所にファイルを 1 つだけ置き、その中身を決まった規則で選んだ 1 つのページのものにする。
2. When 同じ置き場所に当たるページの 1 つがその置き場所から外れた場合, the GROWI Vault shall 残りのページがあるあいだはその置き場所のファイルを取り除かず、外れたページの中身が置かれていたときは、残りのページから選び直した中身に置き換える。
3. When 置き場所に当たるページが 1 つも無くなった場合, the GROWI Vault shall その置き場所のファイルを取り除く。
4. The GROWI Vault shall 同じ置き場所に当たるページの集まりが同じであれば、ページを置き直した順番によらず、同じページの中身を置く。

### Requirement 5: 失敗と再試行

**Objective:** As a GROWI の管理者, I want 置き直しの失敗によって、読めてはいけない namespace にファイルが残り続けないこと, so that 一時的な障害のあとも Vault が正しい状態に戻る

#### Acceptance Criteria
1. If 置き直しが一時的な障害で失敗した場合, the GROWI Vault shall 成功するまで置き直しを再試行し、取り除くべきファイルを残したまま置き直しを諦めない。
2. If ページのリビジョンの本文が見つからないなど、ページの側の理由でファイルを置けない場合, the GROWI Vault shall そのページのあるべき置き場所を無しとして置き直し、置き直しを失敗として扱わない。
3. While 置き直しの再試行が続いている間, the GROWI Vault shall 再試行が続いていることと最後の失敗の内容を、管理者が管理画面と状態の確認の口から確かめられるようにする。
4. If Vault への知らせの書き込みが失敗した場合, the GROWI Vault shall 失敗をログに残し、その知らせで置き直すはずだったページを、全件の突き合わせ（要件 6）で置き直す。

### Requirement 6: 全件の突き合わせ

**Objective:** As a GROWI の管理者, I want 知らせが届かなかったページや、Vault にだけ残っているファイルが、管理者の操作なしに直ること, so that Vault の食い違いが作り直すまで残らない

#### Acceptance Criteria
1. The GROWI Vault shall 全件の突き合わせを定期的に行い、その間隔を管理者が設定で変えられるようにする。
2. When 全件の突き合わせを行う場合, the GROWI Vault shall GROWI のページと、Vault がファイルの置き場所を把握しているページの両方を対象にし、置き場所が食い違っているページを置き直す。
3. When 全件の突き合わせで、GROWI の DB に無いページのファイルが Vault にあることを見つけた場合, the GROWI Vault shall そのファイルを取り除く。
4. While 全件の突き合わせを行っている間, the GROWI Vault shall 利用者の clone と、ほかのページの変更の反映を止めない。
5. The GROWI Vault shall 最後に全件の突き合わせを行った時刻、置き直したページの数、失敗の有無を、管理者が管理画面から確かめられるようにする。
6. When 全件の突き合わせで食い違いが無かったページがある場合, the GROWI Vault shall そのページの namespace の内容を変えない。

### Requirement 7: 作り直し

**Objective:** As a GROWI の管理者, I want Vault の作り直しが、ページを落とさず、余分なファイルも残さないこと, so that 作り直したあとの Vault が GROWI のページと一致する

#### Acceptance Criteria
1. When 管理者が Vault の作り直しを始めた場合, the GROWI Vault shall それまでの Vault の内容と、ファイルの置き場所の把握をすべて捨て、全件の突き合わせで全ページを置き直す。
2. While 作り直しが終わるまでの間, the GROWI Vault shall 利用者の clone を断り、作り直し中であることを伝える。
3. When 作り直しが終わった場合, the GROWI Vault shall 作り直しを始めた時点より後に変わったページも、変わったあとの状態で置かれているようにする。
4. The GROWI Vault shall 作り直しの途中で GROWI が再起動しても、作り直しを終えたときに置かれていないページを残さない。

### Requirement 8: 手動の再同期

**Objective:** As a GROWI の管理者または一般の利用者, I want 特定の範囲を再同期すると、書き足すだけでなく余分なファイルも取り除かれること, so that 局所的な食い違いを、作り直さずに直せる

#### Acceptance Criteria
1. When 管理者または一般の利用者が範囲を指定して再同期を起動した場合, the GROWI Vault shall その範囲にある GROWI のページと、その範囲にファイルが置かれていると把握しているページの両方を置き直す。
2. When 一般の利用者が再同期を起動した場合, the GROWI Vault shall 範囲の中のページを、その利用者が読めるかどうかによらず置き直す。
3. The GROWI Vault shall 再同期による置き直しで、起動した利用者が読める namespace を広げない。
4. The GROWI Vault shall 再同期を起動する経路、範囲のページ数の上限、同時に動かせる再同期の数の制限、再同期の履歴の表示を、この spec の前と同じにする。
5. When 再同期の範囲に、削除されて GROWI の DB に無いページのファイルがある場合, the GROWI Vault shall そのファイルを取り除く。
6. When 一般の利用者に再同期の受け付けや結果を返す場合, the GROWI Vault shall その利用者が読めないページの存在や数が分かる情報を含めない。

### Requirement 9: 新しいバージョンへの移行

**Objective:** As a GROWI の管理者, I want この spec を入れたバージョンに上げたとき、作り直すまで Vault が古い作りの内容を配らないこと, so that 取り除けないファイルを含む Vault が clone されない

#### Acceptance Criteria
1. While この spec を入れたバージョンに上げたあと、Vault が作り直されていない間, the GROWI Vault shall ページの変更を Vault に反映せず、利用者の clone を断り、作り直しが必要であることを伝える。
2. While Vault が作り直されていない間, the GROWI Vault shall 作り直しが必要であることと、作り直しを始める操作を、管理画面に表示する。
3. While Vault が作り直されていない間, the GROWI Vault shall GROWI の wiki の利用（閲覧、編集、改名、権限の変更など）を妨げない。
4. If GROWI と vault-manager が、ファイルの置き場所の把握のしかたが異なる組み合わせのバージョンで動いている場合, the GROWI Vault shall ページの変更を反映せず、利用者の clone を断り、管理画面にバージョンの不一致を表示する。
5. When 管理者が作り直しを終えた場合, the GROWI Vault shall ページの変更の反映と、利用者の clone の受け付けを始める。

### Requirement 10: 変えないこと

**Objective:** As a Vault を clone する利用者, I want この spec の前と同じ形で Vault を clone できること, so that 作り直したあとも同じ手順と同じファイルの配置で使える

#### Acceptance Criteria
1. The GROWI Vault shall clone の認証、利用者が読める namespace の判定、ビューの合成、clone で得られるファイルのパスの規則を、この spec の前と同じにする。
2. The GROWI Vault shall 作り直したあとの各 namespace のファイルの配置を、同じページの状態に対して、この spec の前の作りが正しく反映した場合と同じにする。
