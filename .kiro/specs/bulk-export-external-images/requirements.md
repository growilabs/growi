# Requirements Document

## Project Description (Input)
一括エクスポート（PDF）を使う wiki の管理者と利用者が対象。#12504（v8.0.14）で PDF 変換サーバーがジョブ配下のファイルと `data:` URI しか取得しなくなったため、本文に貼った外部 URL の画像（`![](https://…)`）が PDF から抜け落ちるようになった。

管理者が許可したホスト（`*.example.com` のようなドメインのワイルドカードを含む）の外部画像だけを、GROWI 本体が PDF 用の HTML を作る段階で取得し、添付画像と同じくジョブの `_bulk-export-assets/` に保存して `<img src>` を書き換える。許可の一覧は wiki ごとに管理画面と環境変数で設定でき、空なら今と同じく取得しない。取得は公開アドレスだけに限り、ページを書く人が内部ネットワークへ取りに行かせることはできないようにする。pdf-converter の制限（要件 4.5）は変えない。`bulk-export-pdf-rendering` を変える amend spec で、対象は v8.0 系。背景・方式・未決事項は [brief.md](./brief.md) を参照。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
