# Research & Design Decisions

## Summary
- **Feature**: `growi-vault-rename-resume-fast`
- **Discovery Scope**: Extension（growi-vault-gateway の descendants の改名の反映を変える）
- **Key Findings**:
  - vault-manager の `rename-prefix` は、移動元のディレクトリが無ければ tree を変えず、移動先のディレクトリがあれば中身を合わせ、同じ名前のファイルは移動先のものを残す。入れ子でない改名では、同じ指示を 2 回当てても結果が変わらない
  - 入れ子の改名は両方向とも 2 回当てると壊れる。`/a` → `/a/b` はディレクトリが二重に入れ子になる。`/a/b` → `/a` は、1 回目で旧フォルダ `a/b/` がまた現れ（`a/b/b/x` が `a/b/x` に移る）、2 回目でさらに `a/x` へ動く
  - フォルダごとの移動だけでは、改名が止まってから再開されるまでのあいだに旧パスへ書かれた新しい内容が、移動先に残っていた古いファイルに負けて消える。今の 1 件ずつの移動は新パスへ最新の版を書き直していたので、この場面だけ今より悪くなる

## Research Log

### `rename-prefix` を 2 回当てたときの結果
- **Context**: 再開でもう一度 `rename-prefix` を出してよいかを決める
- **Sources Consulted**: `apps/growi-vault-manager/src/services/vault-namespace-builder.ts` の `applyRenamePrefix`、growi-vault-manager の requirements.md の要件 2.4・2.7
- **Findings**:
  - 移動元の subtree が無ければ「Source prefix did not exist — tree is already in desired state」として tree を変えない（commit は 1 つ作る）
  - 移動先があれば `mergeTrees` で合わせ、同じ名前のファイルは移動先のものを残す
  - 移動先が移動元の配下にある場合（自分の配下への改名）は、改名されたページ自身のファイルだけを特別に扱う。2 回目には旧フォルダがまだあるので、もう一段入れ子になる
- **Implications**: 入れ子でない改名なら、中断の前にその namespace がフォルダごと動いていても、もう一度当てて結果は変わらない。入れ子の改名は今の 1 件ずつの移動に残す。ただしこれは、中断から再開までのあいだに、改名と関係のないページが旧パスの配下に現れないことを前提にしている。今は `PageOperationService.canOperate` が、残っている改名の記録（期限切れを含む）の旧パス・新パスの配下での作成・改名・削除・複製を断るので成り立つ（`page-operation.ts` の `canOperate`）

### 再開の知らせの中身
- **Context**: Vault 側が「v5 の改名の再開」を見分けられるか
- **Sources Consulted**: `apps/app/src/server/service/page/index.ts`（`resumeRenameSubOperation`、`renameSubOperation`、`renameDescendantsWithStream`、`renameDescendantsV4`）、`apps/app/src/server/events/page.ts`（`PageUpdateManyEventExtras`）
- **Findings**:
  - 再開と v4 互換の改名は、どちらも `scope: 'listed-pages'` で知らされ、見分けられない。`listed-pages` には、どの batch が同じ改名に属するかを示す `operation` も無い
  - `updateMany` の `pages` は、batch の DB 更新の前に読んだページで、旧パスと、そのときの `revision` を持つ
  - 再開の `renameSubOperation` は、すでに新パスにある descendants を event に載せない
- **Implications**: event に「v5 の改名の再開」の種類を足し、`subtree` と同じく `operation` を持たせる。入れ子かどうかは Vault のハンドラが旧パスと新パスから判定する

### 古い内容が残る場面
- **Context**: フォルダごとの移動だけで、今の 1 件ずつの移動と同じ結果になるか
- **Sources Consulted**: growi-vault-gateway の要件 4.12（止まった改名は保留しない）、`vault-dispatcher.ts`、`rename-gate`
- **Findings**: 改名が止まったとみなされると、範囲のページの変更は DB のパス（まだ旧パスのページなら旧パス）へすぐ書かれる。中断の前にその namespace のフォルダが動いていれば、新パスには中断の前の内容のファイルがある。再開の `rename-prefix` は移動先のファイルを残すので、旧パスの新しい内容は消える
- **Implications**: フォルダごとの移動のあとに、再開で動いたページの最新の内容を新パスへまとめて書き直す（`bulk-upsert`）。書き直しと `rename-prefix` の順番はどちらでも結果が同じになる（書き直しが先なら、合成で移動先の最新のファイルが残る。後なら上書きする）

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| (a) 指示の履歴で判断 | `vault_instructions` に同じ改名の `rename-prefix` があるかで、まだ動いていない namespace だけフォルダごと動かす | apps/app だけ | 処理済みの指示は 24 時間で消え、週末をまたぐ停止の後に二重に当てる。計測した場面（public が最初の batch で動いている）では速くならない | roadmap の当初の案。採らない |
| (b) 入れ子でなければ出し直す | 入れ子でない再開では、通常の改名と同じく namespace ごとに 1 回 `rename-prefix` を出し、最新の内容を `bulk-upsert` で書き直す | apps/app だけ。新しい状態を持たない | 入れ子と v4 互換は遅いまま | 採る |
| (c) まとめて動かす新しい指示 | 複数ページの（旧パス、新パス、版）を 1 commit で動かす op を vault-manager に足す | 入れ子と v4 互換も速い | `@growi/core` と vault-manager の変更とリリースが要る。古い vault-manager は知らない op をすぐ諦めるので、vault-manager を先に更新しないと移動が失われる | 採らない |
| (d) 今のまま | 遅さを受け入れて記録する | 変更なし | 1 万ページで 6 分前後の見込み | 採らない |

## Design Decisions

### Decision: 入れ子でない v5 の改名の再開は、フォルダごとの移動と最新の内容の書き直しで反映する
- **Context**: 再開での 1 件ずつの移動は、指示が「残りの descendants の数 × 2」になり、1,000 ページで 30 秒かかる
- **Alternatives Considered**: 上の表の (a)〜(d)
- **Selected Approach**: (b)。入れ子でない再開では namespace ごとに `rename-prefix` を 1 回の再開につき 1 回出し、batch ごとに、そのページの新パスへ最新の版を `bulk-upsert` で書き直す。入れ子の再開と v4 互換は今の 1 件ずつのまま
- **Rationale**: 1 件ずつにした理由（growi-vault-gateway の Decision 9）は入れ子の改名にしか当てはまらない。(a) は計測した場面を速くしないうえ、履歴が消えると壊れる。(c) は更新の順番の制約を初めて持ち込む。書き直しを足すのは、止まった改名のあいだに旧パスへ書かれた新しい内容を残すため
- **Trade-offs**: 指示は namespace の数に、namespace ごとに batch の数（100 ページで 1 件）が足される。1,000 ページで数十件。入れ子と v4 互換は遅いまま
- **Follow-up**: 実装後に、本物の vault-manager で 1,000 ページの再開の所要時間を測った（2026-12-07、開発用コンテナ）。公開ページ 1,001 件を 1 つのフォルダに並べ（namespace は public の 1 つ）、中断の前の batch で 1 件とフォルダを動かしたあと、残りの 1,000 件を 100 件ずつの再開の知らせとしてハンドラに渡した。再開の最初の知らせを渡した時刻から、vault-manager が最後の指示を処理し終えた時刻（`processedAt`）までを測った。3 回測り、入れ子でない再開は指示 11 件（`rename-prefix` 1 件と `bulk-upsert` 10 件）で 4.0 秒前後だった。同じ仕組みで今までの 1 件ずつの移動も測ると、指示 2,000 件で 32 秒前後かかり、roadmap.md の計測（2,000 件・30 秒）とほぼ同じだった。指示は 2,000 件から 11 件に、時間は 32 秒前後から 4.0 秒前後になった。指示 1 件あたりでは、`bulk-upsert`（100 ページ分）が 0.39 秒ほどで、1 件ずつの移動の 16 ミリ秒ほどより長い

### Decision: 再開の印は page service が付け、入れ子かどうかは Vault のハンドラが判定する
- **Context**: 再開と v4 互換は同じ `listed-pages` で知らされる
- **Alternatives Considered**:
  1. page service が入れ子かどうかを見て、`subtree` と `listed-pages` を選び分ける（Vault 側は変えない）
  2. page service は「v5 の改名の再開」の種類（`resumed-subtree`）で知らせ、Vault のハンドラが入れ子かどうかで反映の仕方を選ぶ
- **Selected Approach**: 2
- **Rationale**: 「入れ子の改名にフォルダごとの移動を 2 回当てると壊れる」のは Vault の事情で、page service が知るべきことではない。1 は page service に Vault の事情を持ち込む。2 なら page service は事実（v5 の再開であること）だけを伝え、最新の内容の書き直しも Vault 側で決められる
- **Trade-offs**: event の種類が 1 つ増える。`updateMany` のほかの購読者は 4 番目の引数を読まないので影響しない

### Decision: 書き直しは改名の処理そのものの指示として、保留しない
- **Context**: 再開のあいだ、範囲のページの変更は rename gate が保留する（growi-vault-gateway の要件 4.9〜4.13）
- **Selected Approach**: 書き直しの `bulk-upsert` は、`rename-prefix` と同じく改名の処理そのものの指示として gate を通さない（growi-vault-gateway の要件 4.16）
- **Rationale**: gate を通すと、再開している改名の範囲にあるので必ず保留になり、書き直しが改名の終了まで遅れる。再開のあいだに変わったページは gate が保留し、改名の終了後に最新の状態で書く（要件 4.18）ので、書き直しが古い版を書いても、終了後の反映が上書きする。この前提を、止まった改名の再開でも最初の batch から成り立たせるため、再開は descendants を動かす前に記録の期限を 1 回延ばす（次の Decision）
- **Trade-offs**: 書き直しの版は batch を読んだときのもので、そのあとの変更は改名の終了後の反映に任せる

### Decision: 改名の再開は、descendants を動かす前に記録の期限を 1 回延ばす
- **Context**: 期限の自動延長は 5 秒ごとの `setInterval` で、最初の延長は 5 秒後である。期限切れから 10 分を超えた記録（止まった改名）を API や起動から 10 分を超えた後に再開すると、その 5 秒のあいだ rename gate は改名を止まったとみなし、範囲内の変更を DB のパスへすぐ書く。まだ動いていないページの旧パスへの `upsert` は、すでに出た `rename-prefix` の後に処理されて旧フォルダを作り直す。入れ子でない再開では、旧パスを片付けるのは namespace ごとに 1 回の `rename-prefix` だけなので、このファイルを消す指示はどこからも出ない（今の 1 件ずつの移動は、ページごとに旧パスの `remove` を出していたので消えていた）。1,000 ページほどの再開は 5 秒以内に終わりうる
- **Alternatives Considered**:
  1. 再開の始めに期限を 1 回延ばす
  2. 書き直しのとき、旧パスの `remove` もページごとに出す（指示の数が今と同じ桁に戻る）
  3. 受け入れて、残りの食い違いに書く
- **Selected Approach**: 1。`resumeRenameSubOperation` の `isProcessable()` の確認の後、`renameSubOperation` を呼ぶ前に `PageOperation.extendExpiryDate` を呼ぶ
- **Rationale**: 1 行で、gate が最初の batch から改名を走っているとみなす。確認の後なので再開は拒否されない（gateway の Decision 13 が起動時の延長を退けた理由は、確認の前に延ばすと再開が拒否されること）。待機中の `upsert` を捨てたときに、batch を読んだ後の新しい版を捨てる穴（今の `handlePageRenamed` にもある）も、同じ理由で閉じる
- **Trade-offs**: 起動時の再開では `init()` が期限を「今」にそろえているので変化は無い

## Risks & Mitigations
- 書き直しの `bulk-upsert` の書き込みが失敗すると、止まった改名のあいだに書かれた新しい内容が新パスに戻らない — 書き込みは既存の `writeInstruction` の再試行に乗せる。諦めた指示が残す食い違いは、roadmap.md の「改名まわりの残りの食い違い」の vault-manager が諦めた指示の箇条と同じ扱いになる
- 入れ子の改名を判定し損ねると、ディレクトリが二重に入れ子になる — 判定は旧パスと新パスの文字列だけで決まる純粋な関数にし、両方向と、パスの一部が同じだけの兄弟（`/a` と `/ab`）を単体テストで押さえる
- 入れ子の判定はページのパスで行うが、vault-manager はファイルのパスに変換してから動かす。変換は 1 対 1 ではない（`/CON` と `/_CON` はどちらも `_CON` になる。`vault-path-mapper.ts`）ので、`/CON` → `/_CON/x` のような改名では判定が食い違いうる — ごくまれなので扱わず、ここに残す
- 1 回の再開で同じ namespace に `rename-prefix` を 2 回出すと、余分な commit が増える（入れ子でなければ結果は変わらない） — `subtree` と同じく `operation` ごとに動かした namespace を覚え、1 回だけにする

## References
- `.kiro/specs/growi-vault/roadmap.md` の「中断した改名の再開時の、Vault への反映の遅さ」 — 計測結果
- `.kiro/specs/growi-vault-gateway/research.md` の Decision 9・13・16 — 改名の反映と保留の判断
- `.kiro/specs/growi-vault-manager/requirements.md` の要件 2.4・2.7 — `rename-prefix` の合成と冪等性
