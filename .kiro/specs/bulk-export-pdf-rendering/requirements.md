# Requirements Document

## Introduction

一括エクスポート（bulk export）の PDF 出力（中間 HTML を介する）における **サーバ側 Markdown
レンダリング** を、GROWI の Web 表示に「寄せて」リッチ化する。現状は Web レンダラとは別系統の
最小パイプラインのため、テーブル以外（GitHub アラート/ディレクティブ/数式/見出し ID 等）が
未対応で、出力がブラウザ印刷版より著しく貧弱になっている。

本施策のゴールは、GROWI 実レンダラが対象とする **npm 由来の Markdown 機能集合** を現行サーバ
環境で再利用し、GROWI 共通のデザインシステム由来のスタイルを当てることで、**より少ない継続
改修で、Web 表示に近い構造とスタイル** を得ること。GROWI テーマの完全再現は目的としない。

発端は PR #11288。背景・スコープ決定・将来フェーズ（`support/esm` 完了後のローカルプラグイン
再利用）の詳細は [brief.md](./brief.md) を参照。

## Boundary Context

- **In scope**:
  - 一括エクスポート PDF（中間 HTML 経由）のサーバ側 Markdown レンダリングのリッチ化
  - GFM テーブル / 数式 / 見出し ID / frontmatter / 引用・コード等 標準 Markdown 要素の扱い
  - 絵文字ショートコード（`:smile:` 等）→ 絵文字グリフへの変換
  - CSV / TSV コードブロック → 表への変換
  - ディレクティブ記法（`:foo[...]` / `::bar` 等の text/leaf ディレクティブ）の可読テキスト化
  - GROWI 共通デザインシステム由来のスタイル適用
  - 出力 HTML のサニタイズ（安全性）
  - 管理者が許可したホストの外部画像（`<img>` の参照先）の取り込み（許可の一覧の設定、ホストの照合、
    取得先を公開アドレスに限る守り、取得量の上限）
  - スコープ外記法のグレースフルな劣化
  - bulk-export と Web レンダラが対象とする機能集合の整合検知（ドリフト防止）
- **Out of scope**:
  - リポジトリ全体の ESM 化（`support/esm`）そのもの
  - **装飾（色付き）コールアウト描画**。色付きコールアウトの見た目は React コンポーネント
    （`CalloutViewer`）駆動のため本 spec では再現しない（将来フェーズ renderer-convergence）。
    GitHub アラート（`> [!NOTE]` 等）は blockquote のまま描画する。これを `:::note` ディレクティブへ
    変換する `remark-github-admonitions-to-directives` は **callout 不在ではアラート種別ラベルを失い
    無名ブロックに劣化する（blockquote のままより視認性が下がる）ため、本 spec では採用しない**
  - コードのシンタックスハイライト配色 / drawio・plantuml・lsx・mermaid・attachment-refs のライブ
    描画（React コンポーネント / ブラウザ DOM 駆動。ESM 化後の将来フェーズ renderer-convergence）
  - GROWI テーマ・レイアウト・画面 chrome（サイドバー・パンくず等）の再現
  - 再生成 dedup キャッシュの無効化（`revisionListHash` のレンダラ版反映）── 運用対応とする
  - pdf-converter 側でのレンダリング（Markdown を渡す契約への変更）
  - md 形式エクスポートの出力内容の変更
  - pdf-converter の取得の制限（Requirement 4.5）を緩めること
  - `<img>` の参照先以外の外部参照（`srcset`、`<picture>` の `<source>`、`style` 属性や CSS の `url()`、
    フォントなど）の取り込み。これらは取り込まず、PDF には描画されない
  - Web 表示での外部画像の扱い
  - ページの中（frontmatter など）から外部画像の許可を与える仕組み
  - 取り込んだ外部画像をジョブをまたいで再利用すること
- **Adjacent expectations**:
  - PDF への変換は引き続き pdf-converter が担う（HTML を読み描画する既存契約は不変）
  - GROWI にアップロードされた添付画像と、管理者が許可したホストの外部画像（`![](https://…)`）は、変換前に
    ジョブ配下へ取り込まれるため描画される。それ以外の外部 URL の画像は PDF に描画されない（Requirement 4.5）
  - スタイルは GROWI 共通デザインシステム（`@growi/core-styles`）から供給する想定
  - 既存の bulk-export パイプライン（スナップショット作成・ストリーミング・resume・圧縮アップ
    ロード）は不変
  - 本文は `<div class="wiki">` でラップし、GROWI 本文スタイル（`.wiki` 由来 + `@growi/core-styles`）
    をプリコンパイルした CSS を注入して、素の HTML 要素（table/blockquote/h*/code 等）を装飾する

## Requirements

### Requirement 1: リッチな Markdown 構造のレンダリング

**Objective:** As a エクスポート利用者, I want エクスポート文書内で Markdown が Web 表示同様に構造化されて描画されること, so that 生の Markdown 記法を読まずに内容を把握できる

#### Acceptance Criteria
1. When ページ本文に GFM テーブルが含まれる状態で一括エクスポートが PDF を生成する, the Bulk Export Renderer shall 当該テーブルを行・列・ヘッダを持つ構造化された表として描画する。
2. When ページ本文に GitHub アラート記法（`> [!NOTE]` 等）が含まれる, the Bulk Export Renderer shall それを引用ブロック（blockquote）として描画する。
3. When ページ本文に数式記法が含まれる, the Bulk Export Renderer shall それを数式として描画する。
4. When ページ本文に見出しが含まれる, the Bulk Export Renderer shall 各見出しに一意な識別子（id）を付与する。
5. When ページ本文に frontmatter が含まれる, the Bulk Export Renderer shall それを出力本文に露出させない。
6. The Bulk Export Renderer shall in-scope の Markdown 機能について、GROWI Web レンダラと構造的に整合する HTML を生成する。
7. When ページ本文に絵文字ショートコード（`:smile:` 等）が含まれる, the Bulk Export Renderer shall それを対応する絵文字グリフに変換する。未知のショートコードは元のテキストのまま残す。
8. When ページ本文に CSV/TSV コードブロック（`csv` / `csv-h` / `tsv` / `tsv-h`）が含まれる, the Bulk Export Renderer shall それを行・列を持つ構造化された表として描画する。

### Requirement 2: 出力のスタイル適用（Web 表示への接近）

**Objective:** As a エクスポート利用者, I want エクスポート文書が読みやすくスタイルされること, so that ブラウザ印刷版に近い体裁で閲覧・配布できる

#### Acceptance Criteria
1. When レンダリングされた表・コールアウト・コードブロック・見出し・引用が出力に含まれる, the Bulk Export Renderer shall 各要素に視認可能なスタイル（枠線・背景・余白・配色等）を適用する。
2. The Bulk Export Renderer shall GROWI 共通デザインシステム由来のスタイルを出力に適用する。
3. When 出力にスタイルを適用する, the Bulk Export Renderer shall GROWI のテーマ・レイアウト・画面 chrome（サイドバー・パンくず等）は再現しない。

### Requirement 3: 未対応機能のグレースフルな劣化

**Objective:** As a エクスポート利用者, I want 本施策で未対応の記法があっても出力が壊れないこと, so that 一部機能が未対応でも文書全体を取得できる

#### Acceptance Criteria
1. If ページ本文にスコープ外機能に依存する記法（コンテナディレクティブ `:::note` 等・drawio/plantuml/lsx/mermaid フェンス等）が含まれる, then the Bulk Export Renderer shall エクスポートを失敗させず、当該箇所の内部テキストを保持した可読なブロックまたはコードブロックとして出力する。
1a. When ページ本文に text/leaf ディレクティブ（`:foo[...]` / `::bar` 等）が含まれる, the Bulk Export Renderer shall ディレクティブ記法の属性構文（`{...}`）を生のまま露出させず、可読なテキストとして出力する。
2. If Markdown 変換中にエラーが発生する, then the Bulk Export Service shall 既存のエラーハンドリングに従ってジョブ状態を更新し、無効な出力をサイレントに完了扱いしない。

### Requirement 4: 出力の安全性（サニタイズ）

**Objective:** As a 管理者, I want エクスポート出力が安全に生成されること, so that 悪意ある Markdown により PDF 生成や閲覧で不正動作が起きない

#### Acceptance Criteria
1. The Bulk Export Renderer shall 出力 HTML をサニタイズし、許可されない要素・属性を除去する。
2. While pdf-converter が PDF 生成時に HTML エスケープに依存する状態, the Bulk Export Renderer shall HTML エスケープを無効化しない。
3. If ページ本文に危険な埋め込み（スクリプト等）が含まれる, then the Bulk Export Renderer shall それらを出力から除去または無害化する。
4. If ページ本文に別リソースを埋め込む要素（`iframe` / `video`）が含まれる, then the Bulk Export Renderer shall Web 表示の許可リストがそれを許可していても、PDF 用の出力 HTML から除去する。
5. While PDF を生成する, the pdf-converter shall ページの HTML が参照するリソースのうち、当該ジョブの HTML ディレクトリ配下のファイルとインラインの `data:` URI だけを取得し、それ以外（ジョブ外のローカルファイル・ネットワーク上の URL）は取得しない。

### Requirement 5: 既存エクスポートパイプライン契約の維持

**Objective:** As a 運用者, I want レンダリング変更が既存のエクスポート/変換フローを壊さないこと, so that 既存のジョブ・再開・PDF 変換が従来どおり動作する

#### Acceptance Criteria
1. The Bulk Export Renderer shall 変換結果を pdf-converter が読み取れる静的 HTML ファイルとして出力する。
2. When エクスポート形式が md である, the Bulk Export Service shall 本施策の HTML レンダリングを適用せず、従来どおり Markdown を出力する。
3. The Bulk Export Service shall 既存のページ走査・ストリーミング・再開（resume）挙動を維持する。
4. The Bulk Export Renderer shall リポジトリ全体の ESM 化を前提とせず、現行のサーバ実行環境で動作する。

### Requirement 6: レンダラ整合の維持（ドリフト防止）

**Objective:** As a メンテナ, I want bulk-export と Web レンダラのレンダリング対象が乖離しないことを検知できること, so that 将来 Web レンダラ側が変わっても出力品質の乖離に気づける

#### Acceptance Criteria
1. The Bulk Export Renderer shall 対象とする Markdown 機能の集合を Web レンダラの選定と整合させる。
2. If bulk-export と Web レンダラが対象とする Markdown 機能の集合・適用順が乖離する, then the テストスイート shall その不整合を検知して失敗する。

### Requirement 7: 許可の一覧の設定

**Objective:** As a 管理者, I want 外部画像を取得してよいホストを wiki ごとに決められること, so that 信頼できる画像サーバーの画像だけを PDF に入れられる

#### Acceptance Criteria
1. The 管理画面 shall 一括エクスポートの設定として、許可の一覧を表示し、編集し、保存できるようにする。
2. The Bulk Export Service shall 許可の一覧を環境変数からも設定できるようにする。
3. While 許可の一覧を環境変数だけで決める設定が有効である, the 管理画面 shall 許可の一覧を編集できないようにし、環境変数で決まった値を表示する。
4. The 許可の一覧 shall 項目として、ホスト名、先頭がワイルドカードのホスト名（`*.example.com`）、IP アドレスを受け付ける。
5. If 管理者が、ホスト名・ワイルドカードのホスト名・IP アドレスのどれとしても成り立たない項目（ワイルドカードが先頭の 1 ラベル以外にあるもの、`*` だけのもの、スキームやパスを含むものなど）を保存しようとする, then the 管理画面 shall 保存せず、どの項目が受け付けられないかを示す。
6. The Bulk Export Service shall 許可の一覧の既定値を空とする。
7. The 管理画面 shall 許可の一覧に関する文言を、GROWI が対応するすべての表示言語で表示する。

### Requirement 8: ホストの照合

**Objective:** As a 管理者, I want 許可の一覧がどの URL に当たるかを予想できること, so that 意図しないホストから画像を取らせずに済む

#### Acceptance Criteria
1. When 画像の URL のホストが許可の一覧のホスト名または IP アドレスと一致する, the Bulk Export Service shall その URL を許可されたものとして扱う。ホスト名の大文字と小文字は区別しない。
2. When 許可の一覧に `*.example.com` がある, the Bulk Export Service shall `a.example.com` を許可されたものとして扱う。
3. When 許可の一覧に `*.example.com` があり、`example.com` そのものの項目がない, the Bulk Export Service shall `example.com` を許可されたものとして扱わない。
4. The Bulk Export Service shall ワイルドカードの照合（多段のサブドメインに当たるかを含む）を、確立された一つの標準の規則に従わせる。どの標準に従うかは設計で決め、管理画面の説明にその規則を示す。
5. The Bulk Export Service shall 国際化ドメイン名を、URL と許可の一覧の両方で同じ表記にそろえてから照合する。
6. The Bulk Export Service shall `http` と `https` の URL を照合の対象とし、ポート番号では許可を絞らない。
7. If 画像の参照先が `http` と `https` 以外のスキームの URL である, then the Bulk Export Service shall それを外部画像として取得しない。

### Requirement 9: 内部ネットワークへの取得の防止

**Objective:** As a 管理者, I want ページを書く人が内部ネットワークのサーバーへ取りに行かせられないこと, so that 外部画像の取り込みを有効にしても、内部の情報が PDF に取り込まれない

#### Acceptance Criteria
1. When 許可された外部画像を取得する, the Bulk Export Service shall ホスト名を引いて得たすべてのアドレスが公開アドレスであるときだけ取得し、一つでもループバック・プライベート・リンクローカル・クラウドのメタデータ・そのほか特別な用途のアドレスを含むときは取得しない。
2. The Bulk Export Service shall IP アドレスで書かれたホスト（10 進や 16 進で書いた IPv4、IPv4 を埋め込んだ IPv6 を含む）にも、Requirement 9.1 と同じ判定を当てる。
3. The Bulk Export Service shall 判定で確かめたアドレスにだけ接続し、判定のあとでホスト名の向き先が変わっても、確かめていないアドレスへは接続しない。
4. When 取得の応答が別の URL への転送である, the Bulk Export Service shall 転送先ごとに Requirement 8 の許可の照合と Requirement 9.1・9.2 の判定をやり直し、どちらかに外れたらその画像を取得しない。
5. If 1 枚の画像の転送が決まった回数を超えて続く, then the Bulk Export Service shall その画像を取得しない。
6. The Bulk Export Service shall 外部画像の取得の要求に、エクスポートを要求した利用者の認証情報や GROWI の秘密の設定値を含めない。
7. Where 内部アドレスへの取得を許す環境変数が設定されている, the Bulk Export Service shall 許可の一覧に当たるホストに限り、プライベートアドレスへの取得を許す。ループバックとクラウドのメタデータのアドレスへの取得は、この場合も許さない。
8. The 管理画面 shall 内部アドレスへの取得を許す設定を変更できる手段を持たない。

### Requirement 10: PDF への取り込み

**Objective:** As a エクスポート利用者, I want 許可されたホストの外部画像が PDF に描画されること, so that 外部の画像サーバーに置いた図を含む文書を欠けずに保存・配布できる

#### Acceptance Criteria
1. When PDF 形式の一括エクスポートで、本文の画像の参照先が許可された外部 URL である, the Bulk Export Service shall その画像を取得し、生成される PDF に描画されるようにする。
2. The Bulk Export Service shall 同じ URL の画像を、ジョブの 1 回の実行の中では一度だけ取得する（中断したジョブを再開したときは取得し直す）。
3. The Bulk Export Service shall 添付画像と同じ種類の画像（PNG、JPEG、GIF、WebP、AVIF、BMP、SVG）だけを取り込み、応答がそれ以外の種類であれば取り込まない。
4. If 画像が許可されていない、取得に失敗した、または Requirement 11 の上限に当たった, then the Bulk Export Service shall その画像だけを取り込まず、ページとジョブの処理は続ける。
5. When 画像を取り込まなかった, the Bulk Export Service shall その画像を、pdf-converter が取得を拒否した画像（読み込めなかった画像）として PDF に表示する。
6. When 画像を取り込まなかった, the Bulk Export Service shall 取り込まなかった理由と対象のホストをサーバーのログに記録する。
7. When エクスポートのジョブが取り消されるか中断される, the Bulk Export Service shall 進行中の外部画像の取得を止める。
8. The Bulk Export Service shall 取り込んだ外部画像を、PDF への変換でページとして扱われない形でジョブのディレクトリに保存する。

### Requirement 11: 負荷の上限

**Objective:** As a 運用者, I want 外部画像の取り込みにかかる時間・ディスク・通信量に上限があること, so that 大量のページや大きな画像を含むジョブでもサーバーの資源を使い切らない

#### Acceptance Criteria
1. The Bulk Export Service shall 1 枚の大きさ、ジョブの 1 回の実行で取り込む合計の大きさ、ジョブの 1 回の実行で取り込む外部画像の枚数、1 枚の取得の待ち時間に上限を設け、既定値をそれぞれ 10MB、1GB、2,000 枚、30 秒とする。
2. The Bulk Export Service shall Requirement 11.1 の上限を、環境変数で変更できるようにする。
3. If 1 枚の画像の大きさが上限を超える, then the Bulk Export Service shall 応答が事前に示した大きさにかかわらず、実際に受け取った量で上限を判定し、その画像を取り込まず、受け取り途中のデータを残さない。
4. If 1 枚の取得が待ち時間の上限を超える, then the Bulk Export Service shall その画像の取得を打ち切り、取り込まない。
5. When ジョブの 1 回の実行で合計の大きさまたは枚数が上限に達した, the Bulk Export Service shall その実行ではそれ以降の外部画像を取得せず、ジョブの処理は続ける。
6. The Bulk Export Service shall 外部画像の取り込みによって、ジョブのメモリ使用量がページ数や画像の大きさに比例して増えないようにする。

### Requirement 12: 既存の挙動の維持

**Objective:** As a 運用者, I want 本機能を有効にしない wiki や既存の機能の挙動が変わらないこと, so that 既存の運用を変えずに更新できる

#### Acceptance Criteria
1. While 許可の一覧が空である, the Bulk Export Service shall 外部画像を取得せず、外部画像を pdf-converter が取得を拒否した画像（読み込めなかった画像）として PDF に表示する。
2. The Bulk Export Service shall 添付画像の取り込みの挙動を変えない。
3. When エクスポートの形式が md である, the Bulk Export Service shall 外部画像を取得しない。
4. The pdf-converter shall 本機能の有無にかかわらず、ジョブの HTML ディレクトリ配下のファイルと `data:` URI 以外を取得しない（Requirement 4.5 のまま）。
