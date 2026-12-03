# Requirements Document

## Project Description (Input)

### 誰が困っているか
GROWI Vault で wiki を clone して読む利用者と、Vault を運用する管理者。

### いまの状況
配下のあるページを改名すると、GROWI は配下のページの DB 上のパスを 100 件ずつ書き換える。一方 Vault には、権限の区分ごとにフォルダを丸ごと移す指示（`rename-prefix`）を、その区分のページが最初に現れたバッチで 1 回だけ出す。改名の処理中は、DB では「もう移ったページ」と「まだ移っていないページ」が混ざっている。そのあいだに配下のページが編集されると、dispatcher はそのときの DB のパスで Vault に書くので、旧パスにファイルが残る（`.kiro/specs/growi-vault/roadmap.md` の問題 2）。

PR #12410 では、dispatcher がメモリ上に「どの区分を移したか」「どのページを移したか」を記録し、パスを書き換える方式で直そうとした。しかし、記録が DB や Vault の実際の状態とずれる隙間が繰り返し見つかり、デグレが残ったため、PR #12413 で取り消した。自分の配下への改名（`/a` → `/a/b`）では、ページが移ったかをパスで区別できず、特別扱いも必要だった。

### 何を変えたいか
推し量った記録を持つのをやめ、確かな情報源で判断する。ページの作成・更新・権限変更のとき、そのパスが**いま走っている改名**の範囲に入っていれば、Vault には書かずに保留する。「走っている改名」は、`pageoperations` にある rename の記録のうち、処理中に延長される期限（`unprocessableExpiryDate`）が切れていないもの。「範囲」は、パスが `fromPath/` か `toPath/` で始まること。GROWI での保存そのものは止めず、Vault への反映だけを保留する。保留したものは一定の間隔で再び試し、その改名がまだ走っていればまた保留する。改名が終わった後の最初の試行で、ページを DB から読み直し、そのときのパスと版で Vault に書く。保留の判定にかけるのは、ページの作成・更新・権限変更による Vault への反映だけで、改名の処理そのものが出す Vault への指示（フォルダを移す `rename-prefix`、改名されたページ自身や再開時の 1 件ずつの移動）は保留しない。こうすれば、ページが移ったかどうかを区別する必要がなく、自分の配下への改名も同じ規則で扱える。5 分ごとのずれ検出と手動の再同期も、同じ「走っている改名の範囲」の判定に揃える。

設計で決めること: 保留の置き場所（メモリに持ち、ずれ検出を保険にするか、DB に小さなコレクションを作るか）。

### Amend target
- **growi-vault-gateway**: 要件 4（dispatcher が instruction を書く規則）。改名の範囲にあるページの反映を保留する受入条件を末尾に追加する。research.md の Decision 9（配下の改名を `rename-prefix` で伝える）の Trade-offs にある「改名の処理中に、まだ改名されていない descendant を旧パスで編集すると、旧パスにファイルが残る」は解消される。
- **growi-vault-resilience**: 要件 4（ずれ検出）。改名の範囲にあるページの扱いを受入条件として末尾に追加する。
- **growi-vault-reconcile**: 要件 3（instruction 経路）。改名の範囲にあるページの扱いを受入条件として末尾に追加する。
- **growi-vault**（umbrella）: roadmap.md の「改名まわりの未解決の不具合」の問題 2 を、この spec で直すものとして書き換える。問題 1 と、書き込みの失敗や処理の隙間での停止による食い違いは、Vault の作り直しで直す方針として整理する（PR #12410 で行い、PR #12413 で戻った整理を入れ直す）。
- Revalidation Triggers: growi-vault-gateway の dispatcher が instruction を書く時点が変わる（改名の範囲内では、改名が終わるまで遅れる）。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
