# Requirements Document

## Project Description (Input)
**誰が困っているか**: GROWI Vault を使うサイトの管理者と利用者。大きな配下を持つページを改名している最中に GROWI が再起動すると、起動の直後に改名が自動で再開され、Vault への反映に長い時間がかかる。そのあいだ、ほかのページの更新も vault-manager の処理の順番待ちになる。

**今の状況**: 中断した v5 の改名を再開すると、Vault では残りの descendants を 1 件ずつ、旧パスの `remove` と新パスの `upsert` で動かしている（growi-vault-gateway の要件 4.8、research.md の Decision 9）。開発用コンテナでの計測では、1,000 ページで指示 2,000 件・30 秒、3,000 ページで 106 秒かかった（フォルダごとの移動なら 0.06 秒）。1 件ずつにしたのは、中断の前にすでにフォルダごと動いた namespace にもう一度 `rename-prefix` を当てると、自分の配下への改名（`/a` → `/a/b`）でディレクトリが二重に入れ子になるためだった。

**何を変えるか**: 旧パスと新パスが入れ子でない v5 の改名の再開では、通常の改名と同じく、namespace ごとに `rename-prefix` を 1 回だけ出す。`rename-prefix` は、移動元のディレクトリが無ければ何もせず、移動先があれば中身を合わせるので、入れ子でなければ 2 回当てても結果が変わらない。入れ子の改名（`/a` → `/a/b` と `/a/b` → `/a` の両方向）と、v4 互換の改名（操作ユーザーが編集できるページだけを動かす）は、今の 1 件ずつの移動のまま残す。vault-manager と `@growi/core` の指示の契約は変えない。

## Introduction

この spec は growi-vault-gateway の要件 4.8 を変える amend spec である（対象の一覧は brief.md の「Amend target」）。中断した v5 の改名の再開で、Vault への指示の数を「残りの descendants の数 × 2」から「namespace の数」に減らし、再起動の直後に Vault の反映とほかのページの更新が長く滞らないようにする。ここでの「入れ子の改名」は、新パスが旧パスの配下にある改名（`/a` → `/a/b`）と、旧パスが新パスの配下にある改名（`/a/b` → `/a`）の両方を指す。

## Boundary Context

- **In scope**: 中断した v5 の改名を再開したときの、Vault への反映の仕方。入れ子でない改名ではフォルダごとの移動に変え、入れ子の改名では今の 1 件ずつの移動を残す
- **Out of scope**:
  - vault-manager と `@growi/core` の指示の種類と中身の変更（新しい種類の指示は足さない）
  - 入れ子の改名の再開と、v4 互換の改名の速さ（今の 1 件ずつの移動のまま）
  - 中断の前に、ある batch の DB への書き込みのあと Vault への通知を出す前に止まった場合の回収（roadmap.md の「改名まわりの残りの食い違い」に既にある）
- **Adjacent expectations**:
  - GROWI 本体は、起動時に中断した v5 の改名を同じ改名の記録のまま再開し、再開で改名した descendants を batch ごとに知らせる。その知らせから、Vault は「v5 の改名の再開」であることと、旧パスと新パスを読み取れる
  - vault-manager の `rename-prefix` は、移動元のディレクトリが無ければ何もせず、移動先のディレクトリがあれば中身を合わせる。入れ子でない改名では、同じ指示を 2 回当てても結果は変わらない（growi-vault-manager の要件 2.4、2.7）
- **既知の制約**: 改名が止まったとみなされた後（growi-vault-gateway の要件 4.12）、再開されるまでのあいだに範囲のページが旧パスに書かれ、そのあとで入れ子でない改名が再開された場合、そのページの新パスのファイルには、旧パスに書かれた新しい内容ではなく、中断の前にフォルダごと移った古い内容が残ることがある。そのページが次に更新されると直る。同じ namespace の中のことなので、別の namespace へ内容が漏れることはない。この場合は roadmap.md の「改名まわりの残りの食い違い」に書く

## Requirements

### Requirement 1: 入れ子でない改名の再開をフォルダごとに反映する
**Objective:** As a GROWI Vault を使うサイトの管理者, I want 中断した改名の再開が Vault にすぐ反映されること, so that 再起動の直後に Vault の反映とほかのページの更新が長く滞らない

#### Acceptance Criteria
1. When 中断した v5 の親ページの改名が再開され、新パスが旧パスの配下になく、旧パスも新パスの配下にない場合, the GROWI Vault Gateway shall 再開で改名された descendants が属する各 namespace に、`op: 'rename-prefix'` instruction を 1 回の再開につき 1 件だけ挿入する（再開で改名される descendants の数と batch の数によらず、namespace の数の件数で収束する）
2. When 1 の再開が行われる場合, the GROWI Vault Gateway shall 再開で改名された descendants について、ページごとの `op: 'remove'` と `op: 'upsert'` を挿入しない
3. When 1 の再開が終わった場合, the GROWI Vault Gateway shall 各 namespace の descendants のファイルを、中断が無かった場合と同じく新パスの下に置く（中断の前にその namespace のフォルダがすでに移っていた場合も、ファイルを二重に動かさない）

### Requirement 2: 入れ子の改名の再開は 1 件ずつ反映する
**Objective:** As a GROWI Vault を使うサイトの管理者, I want 入れ子の改名を再開しても Vault のディレクトリが二重に入れ子にならないこと, so that 再開の後も Vault の配置が GROWI と食い違わない

#### Acceptance Criteria
1. When 中断した v5 の親ページの改名が再開され、新パスが旧パスの配下にある、または旧パスが新パスの配下にある場合, the GROWI Vault Gateway shall `op: 'rename-prefix'` instruction を挿入せず、再開で改名された各 descendant（空ページを除く）について旧パスの `op: 'remove'` と新パスの `op: 'upsert'` を挿入する
2. When 1 の再開が行われる場合, the GROWI Vault Gateway shall 中断の前に改名済みだった descendants には instruction を挿入しない

### Requirement 3: ほかの改名の反映と保留の扱いを変えない
**Objective:** As a GROWI Vault を使うサイトの管理者, I want 再開の扱いを変えても、ほかの改名の反映と、改名中の変更の保留が今までどおりであること, so that 変更の影響が再開の場面だけにとどまる

#### Acceptance Criteria
1. The GROWI Vault Gateway shall 中断していない v5 の改名と、v4 互換処理の改名の Vault への反映（growi-vault-gateway の要件 4.4）を変えない
2. The GROWI Vault Gateway shall 改名の再開で挿入する `op: 'rename-prefix'` instruction と、1 件ずつの移動の instruction を、走っている改名の範囲にあることを理由に保留しない（growi-vault-gateway の要件 4.16 と同じ扱い）
3. The GROWI Vault Gateway shall 改名の再開のあいだも、範囲内のページの変更の保留と、改名の終了後の反映（growi-vault-gateway の要件 4.9〜4.24）を変えない
