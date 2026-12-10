# Requirements Document

## Project Description (Input)
一括エクスポート（PDF）を使う wiki の管理者と利用者が対象。#12504（v8.0.14）で PDF 変換サーバーがジョブ配下のファイルと `data:` URI しか取得しなくなったため、本文に貼った外部 URL の画像（`![](https://…)`）が PDF から抜け落ちるようになった。

管理者が許可したホスト（`*.example.com` のようなドメインのワイルドカードを含む）の外部画像だけを、GROWI 本体が PDF 用の HTML を作る段階で取得し、添付画像と同じくジョブの `_bulk-export-assets/` に保存して `<img src>` を書き換える。許可の一覧は wiki ごとに管理画面と環境変数で設定でき、空なら今と同じく取得しない。取得は公開アドレスだけに限り、ページを書く人が内部ネットワークへ取りに行かせることはできないようにする。pdf-converter の制限（要件 4.5）は変えない。`bulk-export-pdf-rendering` を変える amend spec で、対象は v8.0 系。背景・方式・未決事項は [brief.md](./brief.md) を参照。

## Introduction

一括エクスポートの PDF に、管理者が許可したホストの外部画像を描画できるようにする。v8.0.14 で PDF 変換サーバー
（pdf-converter）がジョブ配下のファイルと `data:` URI しか取得しなくなり、外部 URL の画像は PDF に出なくなった。
本 spec は、その制限を緩めずに、GROWI 本体が許可された外部画像だけを先に取り込むことで描画を取り戻す。

ページを書く人は、エクスポートを要求する人と別人でありうる（攻撃する側になりうる）。そのため、どのホストから
取ってよいかは管理者だけが決め、取得先は公開アドレスに限る。何も設定しなければ v8.0.14 と同じ挙動になる。

本 spec は `bulk-export-pdf-rendering` を変える amend spec である。下の要件番号は本 spec の中の番号で、
書き戻すときは `bulk-export-pdf-rendering` の既存の番号を振り直さず、末尾に足す。背景と採らなかった方式は
[brief.md](./brief.md) を参照。

## Boundary Context

- **In scope**:
  - 外部画像を取得してよいホストの一覧（以下「許可の一覧」）の設定。管理画面と環境変数の両方から設定できる
  - PDF 形式の一括エクスポートで、本文の画像（`<img>` の参照先）が許可の一覧に当たる外部 URL のとき、その画像を
    取り込んで PDF に描画すること
  - 取得先を公開アドレスに限る守りと、それを環境変数で一部外す手段
  - 1 枚の大きさ・1 ジョブの合計・1 ジョブの枚数・1 枚の待ち時間の上限
- **Out of scope**:
  - pdf-converter の取得の制限を緩めること（`bulk-export-pdf-rendering` の要件 4.5 は変えない）
  - `<img>` の参照先以外の外部参照（`srcset`、`<picture>` の `<source>`、`style` 属性や CSS の `url()`、
    フォントなど）。取り込まず、PDF には描画されない
  - md 形式のエクスポート（Markdown をそのまま出すので画像を取得しない）
  - Web 表示での外部画像の扱い
  - ページの frontmatter など、ページの中から許可を与える仕組み
  - 取り込んだ外部画像をジョブをまたいで再利用すること
  - 添付画像の取り込みの挙動
- **Adjacent expectations**:
  - pdf-converter は引き続き、ジョブの HTML ディレクトリ配下のファイルと `data:` URI だけを取得する
    （`bulk-export-pdf-rendering` 要件 4.5）。本機能はこの制限に頼り、取り込まなかった外部画像は pdf-converter が
    取得を拒否するので PDF に描画されない
  - 取り込んだ画像は、添付画像と同じくジョブのディレクトリに置かれ、ジョブの片付けで一緒に消える

## Requirements

### Requirement 1: 許可の一覧の設定

**Objective:** As a 管理者, I want 外部画像を取得してよいホストを wiki ごとに決められること, so that 信頼できる画像サーバーの画像だけを PDF に入れられる

#### Acceptance Criteria
1. The 管理画面 shall 一括エクスポートの設定として、許可の一覧を表示し、編集し、保存できるようにする。
2. The Bulk Export Service shall 許可の一覧を環境変数からも設定できるようにする。
3. While 許可の一覧を環境変数だけで決める設定が有効である, the 管理画面 shall 許可の一覧を編集できないようにし、環境変数で決まった値を表示する。
4. The 許可の一覧 shall 項目として、ホスト名、先頭がワイルドカードのホスト名（`*.example.com`）、IP アドレスを受け付ける。
5. If 管理者が、ホスト名・ワイルドカードのホスト名・IP アドレスのどれとしても成り立たない項目（ワイルドカードが先頭の 1 ラベル以外にあるもの、`*` だけのもの、スキームやパスを含むものなど）を保存しようとする, then the 管理画面 shall 保存せず、どの項目が受け付けられないかを示す。
6. The Bulk Export Service shall 許可の一覧の既定値を空とする。
7. The 管理画面 shall 許可の一覧に関する文言を、GROWI が対応するすべての表示言語で表示する。

### Requirement 2: ホストの照合

**Objective:** As a 管理者, I want 許可の一覧がどの URL に当たるかを予想できること, so that 意図しないホストから画像を取らせずに済む

#### Acceptance Criteria
1. When 画像の URL のホストが許可の一覧のホスト名または IP アドレスと一致する, the Bulk Export Service shall その URL を許可されたものとして扱う。ホスト名の大文字と小文字は区別しない。
2. When 許可の一覧に `*.example.com` がある, the Bulk Export Service shall `a.example.com` を許可されたものとして扱う。
3. When 許可の一覧に `*.example.com` があり、`example.com` そのものの項目がない, the Bulk Export Service shall `example.com` を許可されたものとして扱わない。
4. The Bulk Export Service shall ワイルドカードの照合（多段のサブドメインに当たるかを含む）を、確立された一つの標準の規則に従わせる。どの標準に従うかは設計で決め、管理画面の説明にその規則を示す。
5. The Bulk Export Service shall 国際化ドメイン名を、URL と許可の一覧の両方で同じ表記にそろえてから照合する。
6. The Bulk Export Service shall `http` と `https` の URL を照合の対象とし、ポート番号では許可を絞らない。
7. If 画像の参照先が `http` と `https` 以外のスキームの URL である, then the Bulk Export Service shall それを外部画像として取得しない。

### Requirement 3: 内部ネットワークへの取得の防止

**Objective:** As a 管理者, I want ページを書く人が内部ネットワークのサーバーへ取りに行かせられないこと, so that 外部画像の取り込みを有効にしても、内部の情報が PDF に取り込まれない

#### Acceptance Criteria
1. When 許可された外部画像を取得する, the Bulk Export Service shall ホスト名を引いて得たすべてのアドレスが公開アドレスであるときだけ取得し、一つでもループバック・プライベート・リンクローカル・クラウドのメタデータ・そのほか特別な用途のアドレスを含むときは取得しない。
2. The Bulk Export Service shall IP アドレスで書かれたホスト（10 進や 16 進で書いた IPv4、IPv4 を埋め込んだ IPv6 を含む）にも、Requirement 3.1 と同じ判定を当てる。
3. The Bulk Export Service shall 判定で確かめたアドレスにだけ接続し、判定のあとでホスト名の向き先が変わっても、確かめていないアドレスへは接続しない。
4. When 取得の応答が別の URL への転送である, the Bulk Export Service shall 転送先ごとに Requirement 2 の許可の照合と Requirement 3.1・3.2 の判定をやり直し、どちらかに外れたらその画像を取得しない。
5. If 1 枚の画像の転送が決まった回数を超えて続く, then the Bulk Export Service shall その画像を取得しない。
6. The Bulk Export Service shall 外部画像の取得の要求に、エクスポートを要求した利用者の認証情報や GROWI の秘密の設定値を含めない。
7. Where 内部アドレスへの取得を許す環境変数が設定されている, the Bulk Export Service shall 許可の一覧に当たるホストに限り、プライベートアドレスへの取得を許す。ループバックとクラウドのメタデータのアドレスへの取得は、この場合も許さない。
8. The 管理画面 shall 内部アドレスへの取得を許す設定を変更できる手段を持たない。

### Requirement 4: PDF への取り込み

**Objective:** As a エクスポート利用者, I want 許可されたホストの外部画像が PDF に描画されること, so that 外部の画像サーバーに置いた図を含む文書を欠けずに保存・配布できる

#### Acceptance Criteria
1. When PDF 形式の一括エクスポートで、本文の画像の参照先が許可された外部 URL である, the Bulk Export Service shall その画像を取得し、生成される PDF に描画されるようにする。
2. The Bulk Export Service shall 同じ URL の画像を、1 つのジョブの中では一度だけ取得する。
3. The Bulk Export Service shall 添付画像と同じ種類の画像（PNG、JPEG、GIF、WebP、AVIF、BMP、SVG）だけを取り込み、応答がそれ以外の種類であれば取り込まない。
4. If 画像が許可されていない、取得に失敗した、または Requirement 5 の上限に当たった, then the Bulk Export Service shall その画像だけを取り込まず、ページとジョブの処理は続ける。
5. When 画像を取り込まなかった, the Bulk Export Service shall PDF でのその画像の見え方を v8.0.14 と同じ（読み込めなかった画像としての表示）にする。
6. When 画像を取り込まなかった, the Bulk Export Service shall 取り込まなかった理由と対象のホストをサーバーのログに記録する。
7. When エクスポートのジョブが取り消されるか中断される, the Bulk Export Service shall 進行中の外部画像の取得を止める。
8. The Bulk Export Service shall 取り込んだ外部画像を、PDF への変換でページとして扱われない形でジョブのディレクトリに保存する。

### Requirement 5: 負荷の上限

**Objective:** As a 運用者, I want 外部画像の取り込みにかかる時間・ディスク・通信量に上限があること, so that 大量のページや大きな画像を含むジョブでもサーバーの資源を使い切らない

#### Acceptance Criteria
1. The Bulk Export Service shall 1 枚の大きさ、1 ジョブで取り込む合計の大きさ、1 ジョブで取り込む外部画像の枚数、1 枚の取得の待ち時間に上限を設け、既定値をそれぞれ 10MB、1GB、2,000 枚、30 秒とする。
2. The Bulk Export Service shall Requirement 5.1 の上限を、環境変数で変更できるようにする。
3. If 1 枚の画像の大きさが上限を超える, then the Bulk Export Service shall 応答が事前に示した大きさにかかわらず、実際に受け取った量で上限を判定し、その画像を取り込まず、受け取り途中のデータを残さない。
4. If 1 枚の取得が待ち時間の上限を超える, then the Bulk Export Service shall その画像の取得を打ち切り、取り込まない。
5. When 1 ジョブの合計の大きさまたは枚数が上限に達した, the Bulk Export Service shall そのジョブではそれ以降の外部画像を取得せず、ジョブの処理は続ける。
6. The Bulk Export Service shall 外部画像の取り込みによって、ジョブのメモリ使用量がページ数や画像の大きさに比例して増えないようにする。

### Requirement 6: 既存の挙動の維持

**Objective:** As a 運用者, I want 本機能を有効にしない wiki や既存の機能の挙動が変わらないこと, so that v8.0 系のパッチ版で安心して更新できる

#### Acceptance Criteria
1. While 許可の一覧が空である, the Bulk Export Service shall 外部画像を取得せず、v8.0.14 と同じ PDF を生成する。
2. The Bulk Export Service shall 添付画像の取り込みの挙動を変えない。
3. When エクスポートの形式が md である, the Bulk Export Service shall 外部画像を取得しない。
4. The pdf-converter shall 本機能の有無にかかわらず、ジョブの HTML ディレクトリ配下のファイルと `data:` URI 以外を取得しない（`bulk-export-pdf-rendering` 要件 4.5 のまま）。
