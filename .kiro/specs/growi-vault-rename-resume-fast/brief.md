# Brief: growi-vault-rename-resume-fast

## Amend target

この spec は、実装が完了した `growi-vault-gateway` の契約を変える amend spec である。最後のタスクで変更を書き戻し、このディレクトリを消す（`.claude/rules/spec-lifecycle.md`）。

- `growi-vault-gateway/requirements.md`
  - 要件 4.8（中断した改名の再開での Vault への反映）: 入れ子でない v5 の改名の再開では、1 件ずつの移動ではなく `rename-prefix` を出すように変える
  - 要件 4.16（改名の処理そのものが出す指示を保留しない）: 「要件 4.8 の再開での 1 件ずつの移動」という書き方を、変更後の 4.8 に合わせる
- `growi-vault-gateway/research.md`
  - Decision 9: 再開で 1 件ずつにする理由を「入れ子の改名」に絞り、入れ子でない改名の再開は `rename-prefix` にする判断と、その理由を書く
  - Decision 13 の Context (a) と Trade-offs: 再開の始めに期限を 1 回延ばすことと、止まった改名の範囲のページが旧パスに書かれた場合に「再開時の 1 件ずつの移動で回収される見込み」としている前提を直す
- `growi-vault-gateway/design.md`: descendants の改名のハンドラの節
- `growi-vault/roadmap.md`
  - 「中断した改名の再開時の、Vault への反映の遅さ」の節（解決した内容と、入れ子・v4 互換が遅いまま残ることに書き換える）
  - 「改名まわりの残りの食い違い」の、止まった改名の範囲のページが旧パスに書かれた場合の箇条

Revalidation Triggers への影響: gateway の design.md の Revalidation Triggers のうち、descendants の改名の Vault への反映の仕方（`rename-prefix` を出す条件）に関わるものを書き戻しのときに見直す。growi-vault-resilience（ずれ検出）と growi-vault-reconcile（手動の再同期）は、改名の再開の反映の仕方に依存していないので、見直しは要らない見込み（requirements の段階で確かめる）。

## 背景

- 計測と当初の案: `growi-vault/roadmap.md` の「中断した改名の再開時の、Vault への反映の遅さ」
- roadmap の案（`vault_instructions` に同じ改名の `rename-prefix` が残っているかで判断する）は採らない。処理済みの指示は 24 時間で消えるので、週末をまたぐ停止の後の再開で `rename-prefix` をもう一度出し、自分の配下への改名を二重に入れ子にする。また、計測した場面（公開ページばかりのフォルダ）では public の namespace が最初のバッチで動いているので、残りのページは結局 1 件ずつになる
- vault-manager に「複数のページをまとめて 1 commit で動かす」新しい指示を足す案も採らない。入れ子の改名も速くなるが、`@growi/core` と vault-manager の両方を変えてリリースする必要がある。古い vault-manager は知らない種類の指示をすぐ諦めるので、vault-manager を先に更新しないと移動が失われる（growi-vault-manager の design.md は「どちらを先に更新しても動く」としている）

## 範囲

- 範囲内: v5 の改名の再開を Vault 側で見分ける印、入れ子かどうかの判定、入れ子でない再開での `rename-prefix` の発行（1 回の再開につき namespace ごとに 1 回）
- 範囲外: vault-manager と `@growi/core` の変更、入れ子の改名と v4 互換の改名の速さ、中断の前に DB だけ動いて Vault への通知が出なかったバッチの回収（今もある食い違い）

## 古い内容を残さないための書き直し

止まった改名（期限切れから 10 分超）のあいだに範囲のページが旧パスに書かれ、その後に再開された場合、`rename-prefix` のフォルダの合成では移動先側のファイルが残り、旧パスに書かれた新しい内容が消える。今の 1 件ずつの移動は新パスに最新の版を書き直していたので、フォルダごとの移動だけにすると、この場面だけ今より悪くなる。そこで、フォルダごとの移動に加えて、再開で動いたページの最新の内容を新パスへまとめて書き直す（2026-12-07、ユーザーが選んだ）。指示は namespace の数に、namespace ごとに「ページ数 ÷ 100」件ほどが足されるが、1,000 ページで数十件にとどまる。
