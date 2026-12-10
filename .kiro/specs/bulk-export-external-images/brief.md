# Brief: bulk-export-external-images

> 本 spec は `bulk-export-pdf-rendering`（実装完了）の約束を変える **amend spec** である。
> 最後のタスクで変更を `bulk-export-pdf-rendering` に書き戻し、この spec を削除する
> （`.claude/rules/spec-lifecycle.md`）。対象リリースは v8.0 系（v8.0.15 を想定）。

## Amend target

**対象 spec**: `bulk-export-pdf-rendering`

変わる約束と変わらない約束を分けて書く。書き戻しのときに、変わらない行を書き換えないため。

- **変わらない: Requirement 4.5**（pdf-converter はジョブの HTML ディレクトリ配下のファイルと `data:` URI
  だけを取得する）。本 spec はこの約束を文言どおり保ち、むしろそれに頼る。外部画像は GROWI 本体が
  先にジョブ配下へ保存するので、pdf-converter から見れば添付画像と同じ「ジョブ配下のファイル」になる。
- **変わる: `requirements.md` の Boundary Context → Adjacent expectations** の「外部 URL の画像
  （`![](https://…)`）は PDF に描画されない（Requirement 4.5）」の行。管理者が許可したホストの画像は
  描画される、に変わる。
- **変わる: `design.md` の Security Considerations** の「共有 CSS は `data:` で内包し、添付画像は
  ジョブ配下 `_bulk-export-assets/` に取り込み済みのため、正常系の描画はこの 2 種で足りる」の段落。
  許可した外部画像も `_bulk-export-assets/` に取り込む、と、取得時の守り（公開アドレスだけに取りに行く等）
  の説明が加わる。
- **変わる: `design.md` の Modified Files / Components and Interfaces / Requirements Traceability**。
  apps/app に外部画像を取得する部品が加わり、`export-pages-to-fs-async.ts` がそれを呼ぶ。
- **追加: 受け入れ基準**。既存の番号は振り直さず、末尾に足す（新しい Requirement 7、または 4.6 以降。
  どちらにするかは要件の段階で決める）。
- **Revalidation Triggers**: 1 件足す見込み。「`_bulk-export-assets/` のファイル名と拡張子の規則
  （添付画像と外部画像で共有する）を変えるとき」。pdf-converter が `*.html` だけを変換対象にする前提と
  結びついているため。

## Problem

#12504（v8.0.14）で、PDF 変換サーバー（apps/pdf-converter）はジョブの HTML ディレクトリの中の
ファイルと `data:` URI しか取得しなくなった。ページを編集できる人が書いた URL によって、変換サーバーの
ローカルファイルや内部 HTTP の応答が PDF に取り込まれる穴を閉じるためである。

その結果、外部 URL の画像（`![](https://…)`）は PDF に出なくなった。社外の画像サーバーや CDN の
画像を本文に貼っている wiki では、一括エクスポートの PDF から図が抜け落ちる。監査・保存用の
エクスポートとして使う利用者にとっては、内容が欠けた文書になる。

## Current State

- PDF 用の HTML は GROWI 本体（apps/app）の
  `apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/steps/export-pages-to-fs-async.ts`
  がページごとに作り、そのあと `embed-images.ts` の `embedAttachmentImages` が、添付画像
  （`<img src="/attachment/<id>">`）を 1 枚ずつ取得してジョブの `_bulk-export-assets/` に保存し、
  `src` をそのファイルへの相対パスに書き換える。
  - 1 枚ずつ取得する。ディスクへ少しずつ流し込む（`pipeline`）。
  - 1 枚ごとのタイムアウト（`app:fileUploadTimeout`）とジョブの中断を `AbortSignal.any` で合わせる。
  - 失敗した画像だけを落とし、ページは失敗させない（ジョブの中断だけは例外として投げ直す）。
  - 同じ画像はジョブ内で 1 回だけ保存する（`fs.existsSync` で確かめる）。
  - ファイル名は添付 ID と content type から作り、利用者が付けた名前の拡張子は使わない
    （`.html` の資産が pdf-converter に「ページ」として変換されるのを防ぐ）。
- 外部 URL の `<img src="https://…">` は書き換えられずに HTML に残り、pdf-converter の
  `request-policy.ts`（`isAllowedRequest`）で取得を拒否されて、空の枠になる。
- 既存の URL 検査 `apps/app/src/features/search-attachments/server/services/validate-extractor-uri.ts`
  は、クラウドのメタデータのアドレスしか拒否しない（ループバック・プライベートアドレスは通す。
  ホスト名も名前解決しない）。管理者が設定する抽出サーバーの URI 用であり、ページを書く人が
  決める URL の検査にはそのままでは使えない。`isCloudMetadataAddress` などの部品は再利用できる。
- 一括エクスポートの設定は `config-definition.ts` の `app:*`（例: `app:isBulkExportPagesEnabled` と
  `env:useOnlyEnvVars:app:isBulkExportPagesEnabled`）にあり、管理画面の「アプリ設定」の一括エクスポートの節
  （`apps/app/src/client/components/Admin/App/PageBulkExportSettings.tsx`）で切り替えている。

## Desired Outcome

- 管理者が許可したホストの外部画像が、一括エクスポートの PDF に描画される。
- 許可していないホストの画像、および「公開アドレスでない」宛先への取得は行われず、これまでどおり
  PDF には出ない。ページを書く人が、変換サーバーや GROWI 本体から内部ネットワークへ取りに行かせる
  ことはできない。
- 許可の一覧は wiki ごとに、管理画面と環境変数の両方で決められる。何も設定しなければ、今
  （v8.0.14）と同じく外部画像は取得しない。
- 大量のページ・画像を含むジョブでも、メモリ使用量はページ数や画像の大きさでほとんど増えない。
  ジョブの時間・ディスク・外への通信量には上限がかかる。

## Approach

**GROWI 本体が、PDF 用の HTML を作る段階で、許可したホストの外部画像を取得する。**
添付画像と同じく、ジョブの `_bulk-export-assets/` にファイルとして保存し、`<img src>` をそのファイルへの
相対パスに書き換える。取得の流れは `embed-images.ts` の仕組み（1 枚ずつ取得、ディスクへ流し込む、
タイムアウトと中断、失敗した画像だけ落とす、ジョブ内で 1 回だけ取得）に沿わせる。
pdf-converter は変えず、#12504 の防御はそのまま残す。

「公開アドレスだけに取りに行く」守りは GROWI 本体の取得処理に置く。

- 名前を引いた**すべての**アドレスを確かめ、ループバック・プライベート・リンクローカル・クラウドの
  メタデータなどの宛先を拒否する。IPv4 を埋め込んだ IPv6 や、10 進・16 進の IP 表記も拒否する。
- 確かめた IP アドレスにだけ接続する（確かめたあとで名前の向き先を変える DNS rebinding 対策）。
- 転送（リダイレクト）は自動で追わず、1 段ずつ転送先の IP を確かめ直す（公開アドレスだけの守りは
  どの段にも当てる）。転送先に許可の一覧も当てるかは Open Questions 1 で決める。

**採らなかった案と理由**

- **変換サーバーが代わりに取得して、Puppeteer の `request.respond()` でブラウザに渡す案**:
  GROWI.cloud では変換サーバーを複数の wiki で共有しており、受付口の `/pdf/sync-job` に認証がない
  （appId も自己申告）。wiki ごとの許可の一覧を変換サーバーに渡しても、それが本当にその wiki の
  設定だと確かめられない。また画像を丸ごとメモリに載せることになる。
- **Chrome の通信を中継（プロキシ）に通す案**: puppeteer-cluster ではジョブごとに中継を分けられず、
  wiki ごとの許可の一覧を当てられない。
- **ネットワークの設定（外向き通信の制限）だけで守る案**: wiki ごとに決められず、ネットワークを
  細かく設定できないセルフホスト環境を守れない。
- **ページの frontmatter で許可する案**: ページを書く人が攻撃する側になりうるため、許可を決める
  権限を渡せない。

## Scope

- **In**:
  - 許可の一覧（ホスト名、`*.example.com` のようなドメインのワイルドカードを含む）の設定項目。
    管理画面（アプリ設定の一括エクスポートの節 `PageBulkExportSettings.tsx` に入力欄を足す）と
    環境変数の両方から設定できる。
    既存の `app:*` と `env:useOnlyEnvVars:*` の組み合わせに合わせる。
  - PDF 用 HTML の `<img src="http(s)://…">` のうち、許可したホストのものを取得し、
    `_bulk-export-assets/` に保存して `src` を書き換える処理。
  - 取得時の守り: 公開アドレスだけに接続する、確かめた IP にだけ接続する、転送先の IP を 1 段ずつ
    確かめ直す。
  - 負荷の上限: 1 枚の大きさ、1 ジョブの合計の大きさ、1 ジョブの外部画像の数、1 枚のタイムアウト。
    同じ URL は 1 ジョブで 1 回だけ取得する。
  - 取得しなかった・失敗した画像の扱い（PDF でどう見せるか）とログ。
  - 最後のタスクとして、`bulk-export-pdf-rendering` への書き戻しと、この spec の削除。
- **Out**:
  - pdf-converter の変更（`request-policy.ts` の許可の範囲を広げること）。
  - `<img src>` 以外の外部参照: `srcset`、`<picture><source>`、`style` 属性や CSS の `url()`、
    `<link>`、フォントなど。書き換えなければ pdf-converter が拒否するので、描画されないだけで
    安全側に倒れる。
  - md 形式のエクスポート（Markdown をそのまま出すので画像を取得しない）。
  - Web 表示での外部画像の扱い（ブラウザが直接取得する。本 spec は変えない）。
  - ページの frontmatter やページ単位で許可を決める仕組み。
  - 外部画像のキャッシュをジョブをまたいで持つこと（ジョブごとに取得し、ジョブの片付けで消える）。

## Boundary Candidates

- **許可の判定**: URL と許可の一覧から「取得してよいか」を決める純粋な関数（ホストの照合規則、
  スキーム・ポートの扱い）。
- **安全な取得**: 名前解決・アドレスの検査・確かめた IP への接続・転送の追跡・大きさとタイムアウトの
  上限を受け持つ HTTP 取得の部品。一括エクスポートの外でも使える形にできるが、本 spec では
  一括エクスポートからだけ使う。
- **HTML の書き換えと資産の保存**: `embed-images.ts` と同じ層。外部画像の参照を見つけ、取得部品を
  呼び、`_bulk-export-assets/` に保存し、`src` を書き換える。ジョブ単位の上限と重複除去もここ。
- **設定と管理画面**: 設定の定義、管理画面の入力欄、API。

## Out of Boundary

- pdf-converter（apps/pdf-converter）の内部。`isAllowedRequest` の許可の範囲は変えない。
- Markdown→HTML 変換（`BulkExportMarkdownRenderer`、sanitize の許可リスト）。外部画像の `<img>` は
  今も sanitize を通って HTML に残っているので、変換側は変えない。
- 添付画像の取り込み（`embedAttachmentImages`）の振る舞い。ファイル名の規則を共有する場合も、
  添付画像の挙動は変えない。
- 抽出サーバー URI の検査（`validateExtractorUri`）の振る舞い。部品を再利用しても、その検査の
  許容範囲は変えない。

## Upstream / Downstream

- **Upstream**:
  - `bulk-export-pdf-rendering` の約束: Requirement 4.5（pdf-converter はジョブ配下と `data:` だけを
    取得する）、`_bulk-export-assets/` に資産を置く規約、`.html` 以外の拡張子で保存する規約。
  - 既存の一括エクスポートのジョブ処理（`export-pages-to-fs-async.ts`、ジョブの中断用の `AbortController`、
    ジョブの片付けでディレクトリごと消える仕組み）。
  - 設定の仕組み（`config-definition.ts`、`configManager`）と管理画面のアプリ設定。
- **Downstream**:
  - 同じ「公開アドレスだけに取りに行く」取得部品を、将来ほかの機能（外部 URL を GROWI 本体が
    取りに行く機能）が使う可能性がある。本 spec ではそのための汎用化はしない。

## Existing Spec Touchpoints

- **Extends**: `bulk-export-pdf-rendering`（amend。上の Amend target を参照）。
- **Adjacent**: `attachment-search-indexing`（`validate-extractor-uri.ts` を設計に持つ spec。部品を
  再利用する場合も、その検査の振る舞いは変えない）。

## Constraints

- **ファイル名を URL や応答のヘッダから作らない**。拡張子は、確かめた content type から決める
  （`embed-images.ts` の `IMAGE_EXTENSIONS` と同じ規則）。名前の本体は URL のハッシュなどにして、
  24 桁の添付 ID と衝突せず、ディレクトリの外に出られない形にする。`.html` の資産は pdf-converter に
  ページとして変換されてしまう。
- **書き換えの対象は、sanitize 済みで文字列にした HTML**。`src` の値は `&amp;` などに置き換わって
  いるので、取得する前に戻し、書き換えるときは元の表記と正確に照合する。
- **大きさの上限は、流し込みながら数えて守る**。`Content-Length` だけを信じない。
- **既存の仕組みに合わせる**: ジョブ内での重複除去、1 枚のタイムアウトとジョブ中断の合成
  （`AbortSignal.any`）、失敗はその画像だけを落とす（ジョブの中断は投げ直す）。
- **既定は「取得しない」**。許可の一覧が空なら、v8.0.14 と同じ挙動になる。
- **「公開アドレスだけ」の守りを外す手段は、作るとしても環境変数だけにする**
  （管理画面からは外せない）。作るかどうかは要件の段階で決める。
- 管理画面の文言は 5 言語すべてを訳す（i18n の baseline を緩めない）。
- apps/app のサーバーは native ESM で動く（`apps/app/.claude/rules/esm-authoring.md`）。新しい npm の依存は
  なるべく足さず、足すなら依存の分類と本番での確認が要る（`package-dependencies.md`）。コードコメントは英語、
  Biome、テストは隣に置く。
- マージ先は master（v8.0 系）。#12504 とその spec の変更も master にあるので、作業ブランチは master から
  作る。`dev/8.1.x` には、通常の master のマージで届く（一括エクスポート・管理画面のアプリ設定・
  pdf-converter は、`dev/8.1.x` 側で分岐後に変更されていない）。
- パッチ版に入れるので、既定で無効であることを守り、実装後に `/security-review` を必ず通す
  （外向きに取得する処理を新しく足すため）。

## Open Questions（要件の段階でユーザーに決めてもらう）

1. **ホストの照合規則**: `*.example.com` が `example.com` 自身に当たるか、多段のサブドメイン
   （`a.b.example.com`）に当たるか。IP アドレスやポートの直接の指定を許すか。`http:` を許すか
   （`https:` だけにするか）。転送先にも許可の一覧を当てるか。
2. **「公開アドレスだけ」の守りを外せるか**: セルフホストで社内の画像サーバー（プライベート
   アドレス）を使いたい場合への対応。外せるようにするなら、環境変数だけにする案。
3. **上限の値と見せ方**: 1 枚の大きさ・1 ジョブの合計・1 ジョブの画像数・1 枚のタイムアウトの既定値。
   取得しなかった・失敗した画像を PDF でどう見せるか（空の枠のまま、代わりの文字、URL を出す等）。
   受け付ける画像の種類（SVG を含めるか）。
4. **負荷の確認方法**: 上の負荷の見立て（メモリはほぼ増えず、時間・ディスク・通信が増える）は
   まだ測っていない。実装のときに大量のページ・画像で測る手順と合格の目安を決める。
