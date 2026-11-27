# Brief: growi-vault-manager-failed-instructions

この spec は、完了済みの spec の契約を変えるための一時的な spec（amend spec）である。実装が終わったら、変更点を対象の spec に書き戻し、この spec のディレクトリを削除する（`.claude/rules/spec-lifecycle.md`）。

## Amend target（変える契約）

### `growi-vault-manager`

- **要件 1.5**（指示の処理に失敗したときの扱い）: いまは「`processedAt` を null のままにして、次回の起動時の流し直しか change stream でやり直せるようにする」と定めている。これを「その場で再試行し、再試行を使い切ったら諦めたと記録して、起動時の流し直しの対象から外す」に変える。
- **要件 1.2 / 1.6**（起動時に `processedAt: null` の指示をすべて流し直す）: 流し直しの対象から「諦めた」指示を除く。
- **要件 2.5**（`grant-change-prefix`）: 指示の種類ごと削除する。要件 2 の目的文にある「6 種類」も変わる。
- **design.md**: 指示の処理の失敗、dead-letter、`grant-change-prefix` に関する記述。
- **Revalidation Triggers**: 「失敗した指示は次の起動で必ず流し直される」という前提に頼っている下流の spec（`growi-vault-resilience` のずれ検出、`growi-vault-reconcile`）は、再確認の対象になる。該当する記述があるかどうかは設計の段階で確かめる。

### `growi-vault-gateway`

- design.md の `grant-change-prefix` に関する行（apps/app 側の `vault-dispatcher.ts` の分岐と型を削除するため）。

### `@growi/core`（spec ではないが公開している契約）

- `packages/core/src/interfaces/vault/vault-instruction.ts` の指示の種類の型から `grant-change-prefix` を除く。公開パッケージなので changeset が要る。

## Problem

vault-manager は、動いている間は失敗した指示をやり直さず、未処理（`processedAt: null`）のまま次の指示へ進む。次に起動したとき、未処理の指示をすべて発行時刻（`issuedAt`）の順に流し直す。そのため、古い失敗した指示が、あとから成功した新しい指示の結果を上書きする。

例: ページの「版 1 に更新」が失敗し、「版 2 に更新」が成功したあと、再起動で「版 1 に更新」が流し直されて、Vault の中身が版 1 に戻る。

## Approach（ユーザーが 2026-11-27 に決めた方針）

1. 指示の処理に失敗したら、その場で間隔を空けて数回（合計 1 分ほど）再試行する。指示は 1 本の列で順に処理しているので、再試行している間は後続の指示を進めない。
2. 再試行を使い切ったら「諦めた」と記録し、起動時の流し直しの対象から外す。失敗の原因で分類する処理は作らない。
3. 「全部作り直す」指示（`reset-all`）だけは、成功するまで後続を止めて再試行を続ける。指示の種類ごとの「失敗時の方針」を表として持ち、コードの中で `reset-all` を名指しで分岐しない。
4. 再試行は、「適用」と「処理済みの記録」を分けて行う。適用に成功して記録だけ失敗した場合は、記録だけをやり直す。
5. 指示の種類 `grant-change-prefix` を削除する。

採らなかった案: 「あとから同じ区分・同じファイルの位置に成功した指示があれば、失敗した指示を捨てる」。指示の種類ごとに対象のパスを取り出す処理や、まとめて更新する指示・フォルダごと動かす指示との照合が要り、コードが大きく増えるため。

## Scope

- **In**: 上の 1〜5。
- **Out**: 諦めた「消す」指示（`remove`）や「フォルダごと動かす」指示（`rename-prefix`）が古いパスに残す余分なファイルの後始末（別の作業が担当する）。
