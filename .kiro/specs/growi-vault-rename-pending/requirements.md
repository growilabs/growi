# Requirements Document

## Project Description (Input)

### 誰が困っているか
GROWI Vault で wiki を clone して読む利用者と、Vault を運用する管理者。

### いまの状況
配下のあるページを改名すると、GROWI は配下のページの DB 上のパスを 100 件ずつ書き換える。一方 Vault には、権限の区分ごとにフォルダを丸ごと移す指示（`rename-prefix`）を、その区分のページが最初に現れたバッチで 1 回だけ出す。改名の処理中は、DB では「もう移ったページ」と「まだ移っていないページ」が混ざっている。そのあいだに配下のページが編集されると、dispatcher はそのときの DB のパスで Vault に書くので、旧パスにファイルが残る（`.kiro/specs/growi-vault/roadmap.md` の問題 2）。

PR #12410 では、dispatcher がメモリ上に「どの区分を移したか」「どのページを移したか」を記録し、パスを書き換える方式で直そうとした。しかし、記録が DB や Vault の実際の状態とずれる隙間が繰り返し見つかり、デグレが残ったため、PR #12413 で取り消した。自分の配下への改名（`/a` → `/a/b`）では、ページが移ったかをパスで区別できず、特別扱いも必要だった。

### 何を変えたいか
推し量った記録を持つのをやめ、確かな情報源で判断する。ページの作成・更新・権限変更のとき、そのパスが**いま走っている改名**の範囲に入っていれば、Vault には書かずに保留する。「走っている改名」は、`pageoperations` にある rename の記録のうち、処理中に延長される期限（`unprocessableExpiryDate`）が切れていないもの。「範囲」は、パスが `fromPath/` か `toPath/` で始まること。GROWI での保存そのものは止めず、Vault への反映だけを保留する。範囲内で変更されたページは、その改名の記録に書き残しておく。改名が終わったら、改名を終わらせたプロセスがその記録を読み、変更されたページを DB から読み直して、そのときのパスと版で Vault に書く。記録は改名と同じ寿命なので片付けが要らず、途中で GROWI が再起動しても、再開された改名が終わったときに同じく反映できる。保留の判定にかけるのは、ページの作成・更新・権限変更による Vault への反映だけで、改名の処理そのものが出す Vault への指示（フォルダを移す `rename-prefix`、改名されたページ自身や再開時の 1 件ずつの移動）は保留しない。こうすれば、ページが移ったかどうかを区別する必要がなく、自分の配下への改名も同じ規則で扱える。5 分ごとのずれ検出と手動の再同期も、同じ「走っている改名の範囲」の判定に揃える。

（権限だけの変更は版を作らず、改名そのものもページの更新日時を新しくするので、「改名中に変更されたページ」は版や更新日時からは見分けられない。そのため変更の時点で記録に残す。設計の判断は research.md を参照。）

### Amend target
- **growi-vault-gateway**: 要件 4（dispatcher が instruction を書く規則）。改名の範囲にあるページの反映を保留する受入条件を末尾に追加する。research.md の Decision 9（配下の改名を `rename-prefix` で伝える）の Trade-offs にある「改名の処理中に、まだ改名されていない descendant を旧パスで編集すると、旧パスにファイルが残る」は解消される。
- **growi-vault-resilience**: 要件 4（ずれ検出）。改名の範囲にあるページの扱いを受入条件として末尾に追加する。
- **growi-vault-reconcile**: 要件 3（instruction 経路）。改名の範囲にあるページの扱いを受入条件として末尾に追加する。
- **growi-vault**（umbrella）: roadmap.md の「改名まわりの未解決の不具合」の問題 2 を、この spec で直すものとして書き換える。問題 1 と、書き込みの失敗や処理の隙間での停止による食い違いは、Vault の作り直しで直す方針として整理する（PR #12410 で行い、PR #12413 で戻った整理を入れ直す）。
- Revalidation Triggers: growi-vault-gateway の dispatcher が instruction を書く時点が変わる（改名の範囲内では、改名が終わるまで遅れる）。

## Introduction

配下のあるページの改名が走っているあいだに、その配下のページが編集されると、Vault の旧パスにファイルが残る。この spec は、走っている改名の範囲にあるページについて、Vault への反映を改名が終わるまで保留し、終わった後にそのときの DB の状態で反映することで、この食い違いを起こさないようにする。GROWI での保存は止めない。

## Boundary Context

- **In scope**:
  - 走っている改名の範囲にあるページの、作成・更新・権限変更による Vault への反映を保留し、改名の終了後に反映すること
  - 5 分ごとのずれ検出と手動の再同期が、同じ範囲のページを同じ規則で扱うこと
  - GROWI の起動時に、再開を待つ改名を走っているものとして扱えるようにすること（改名の記録の期限を揃える）
  - 上の変更に合わせて growi-vault-gateway / growi-vault-resilience / growi-vault-reconcile の要件と、growi-vault の roadmap を書き換えること
- **Out of scope**:
  - GROWI での保存・編集を止めること（保存はこれまでどおり完了する）
  - 改名の処理そのものが出す Vault への指示（フォルダの移動、改名されたページ自身の移動、中断した改名の再開での 1 件ずつの移動）の扱いを変えること
  - v8.0.12 以前の改名で Vault に残ったファイル（roadmap の問題 1）を消すこと
  - 書き込みの失敗や、処理と処理の隙間でサーバーが止まったことによる食い違いを直すこと（Vault の作り直しで直す）
  - 自分の配下への改名（`/a` → `/a/b`）を禁止すること
- **Adjacent expectations**:
  - GROWI 本体は、改名が走っているあいだ `pageoperations` に rename の記録を持ち、配下を移す段階のあいだはその記録の期限を延長し続け、改名が終わると記録を消す。起動時には、配下を移す段階で止まっていた改名を同じ記録のまま再開する
  - vault-manager は、指示を `vault_instructions` に挿入された順に処理する

## Requirements

### Requirement 1: 走っている改名の範囲にあるページの反映を保留する

**Objective:** As a Vault の利用者, I want 改名の最中に変更されたページが Vault の旧パスに残らないこと, so that clone した内容が GROWI のページ構成と食い違わない

#### Acceptance Criteria
1. While Vault が有効で、ページのパスが走っている改名の範囲に入っている, when そのページが更新された、または権限が変わった, the GROWI Vault Gateway shall そのページの Vault への反映を保留する。
2. The GROWI Vault Gateway shall 改名の旧パスまたは新パスの配下にあるパスを「改名の範囲」とみなし、ページがすでに新パスへ移ったかどうかで扱いを変えない。自分の配下への改名（新パスが旧パスの配下にある改名）にも同じ規則を当てはめる。
3. The GROWI Vault Gateway shall 配下のページを移す段階に入った改名のうち、止まったとみなされていないものを「走っている改名」とみなす。
4. If 改名の処理中に延長される期限が、決められた猶予を超えて過ぎている, the GROWI Vault Gateway shall その改名を止まったものとみなし、範囲内のページの反映を保留せずにすぐ行う。
5. When GROWI が起動した, the GROWI Vault Gateway shall 再開を待つ改名を、利用者の要求を受け付ける前から走っているものとみなす（起動から再開までのあいだも、範囲内のページの反映を保留する）。
6. When ページのパスがどの走っている改名の範囲にも入っていない, the GROWI Vault Gateway shall これまでどおり、そのページの反映をすぐ行う。
7. The GROWI Vault Gateway shall 範囲に入るかの判定と Vault への書き込みに、保存のイベントが持つパスではなく、そのときの DB にあるページのパスを使う。
8. The GROWI Vault Gateway shall 改名の処理そのものが出す Vault への指示（フォルダの移動、改名されたページ自身の移動、中断した改名の再開での 1 件ずつの移動）を保留しない。
9. The GROWI Vault Gateway shall 反映を保留するかどうかにかかわらず、GROWI でのページの保存を遅らせたり失敗させたりしない。

### Requirement 2: 改名が終わったときに、改名中に変更されたページを反映する

**Objective:** As a Vault の利用者, I want 改名の最中に変更したページが、改名が終わった後に正しいパスで Vault に入ること, so that 変更した内容が失われず、正しい場所で読める

#### Acceptance Criteria
1. When 改名が終わった, the GROWI Vault Gateway shall 改名中に反映を保留したページを、そのときの DB にあるパスと最新の状態で、ページが属している区分に反映する。
2. When 改名中に同じページが複数回変更された, the GROWI Vault Gateway shall 改名の終了後に、そのときの最新の状態を 1 回反映する（途中の版をそれぞれ反映し直す必要はない）。
3. When 改名中に権限の変更で、ページがある区分に属さなくなった, the GROWI Vault Gateway shall その区分からそのページのファイルを、旧パスにあっても新パスにあっても、保留せずに取り除く。
4. If 改名の終了後の反映のとき、ページが DB に無い、または版を持たない, the GROWI Vault Gateway shall そのページについて Vault への書き込みを行わない。
5. When 途中で GROWI が再起動し、再開された改名が終わった, the GROWI Vault Gateway shall 再起動の前と後のどちらで保留したページも、Requirement 2.1 と同じく反映する。
6. When 改名が止まったとみなされた（Requirement 1.4）, the GROWI Vault Gateway shall その改名のあいだに反映を保留したページを、5 分ごとのずれ検出で反映する（改名が終わらなかったことを理由に、反映されないまま残さない）。
7. The GROWI Vault Gateway shall 改名の終了後の反映で、改名中に変更されていないページを 1 件ずつ移し直さない（改名の Vault への反映はフォルダの移動で行われており、変更されていないページは正しい位置にある）。

### Requirement 3: ずれ検出と手動の再同期も同じ規則で扱う

**Objective:** As a Vault の管理者, I want 5 分ごとのずれ検出と手動の再同期が、改名の最中のページを旧パスに書かないこと, so that 補修の仕組みが新たな食い違いを作らない

#### Acceptance Criteria
1. When ずれ検出の補修で書こうとしたページが走っている改名の範囲に入っている, the GROWI Vault Resilience Layer shall そのページを Requirement 1 と同じく保留し、Requirement 2 と同じく反映する。
2. When 手動の再同期で書こうとしたページが走っている改名の範囲に入っている, the GROWI Vault Reconcile Service shall そのページを Requirement 1 と同じく保留し、Requirement 2 と同じく反映する。
3. The GROWI Vault Reconcile Service shall 改名の範囲にあったために保留したページも、その再同期で処理したページとして数える。
