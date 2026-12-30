# Research & Design Decisions

## Summary
- **Feature**: `i18n-community-translation`
- **Discovery Scope**: Extension（既存の翻訳ファイル・既存の i18n CI ゲートに統合する外部サービス連携）
- **Key Findings**:
  - POEditor の1プロジェクトは「フラットな用語リスト1本」であり、複数ファイル・複数namespaceを1プロジェクト内で構造的に分離する機能は無い。brief.md で未確認としていた論点はこれで解消した。ただし、その分離の実現方法については判断が一度変わっている: 当初は namespace（`admin`/`translation`/`commons`）ごとに別の POEditor プロジェクトを作る方式を採用したが、後の検証でこの方式は撤回した。**現在の方式は、単一の共有プロジェクトに対し、アップロードするJSON自体をnamespace名でラップする**（例: `{"commons": {...}}`）ことでキー衝突を避けるというものである。経緯は「単一プロジェクト方式への転換」（Research Log）を参照
  - POEditor API v2 は `type=i18next` を upload/export 双方でサポートしており、入れ子 JSON をそのまま扱える（フラット化は不要）。この入れ子保持は namespace ラップ方式の前提でもあり、実プロジェクトでの実測でも確認済み
  - upload エンドポイントには「20秒に1リクエスト」という明文化されたレート制限があり、逐次呼び出しはこの間隔を空ける必要がある
  - POEditor の GitHub 連携は存在せず、API 呼び出しを自作する前提（brief.md の判断と一致）
  - `master` の branch protection は classic Required Pull Request Reviews を有効化しておらず、Mergify アプリと merge queue に委ねている。取り込みの PR も、既存の `.github/mergify.yml` にある「Automatic queue to merge」ルール（`#approved-reviews-by >= 1` 条件）にそのまま乗る（下記「既存 `master` の branch protection / マージ経路」参照）
  - POEditor は言語コードとして GROWI のロケールコード（`en_US`/`ja_JP`/`zh_CN`/`fr_FR`/`ko_KR`）をそのままでは受け付けない。`en_US` を渡すと `"Wrong language code"` エラーになる。正しくは `en-us`/`ja`/`zh-CN`/`fr`/`ko` へ変換する必要があり、これを行わない実装は push のたびに失敗する（実プロジェクトでの実測により判明。`en_US` に対応する具体的なコードは実測当初は単なる `en` としていたが、PRレビューでの指摘を受け `en-us`（English (US)、POEditor公式の言語コード一覧に別掲）へ修正した。`en` のままだとPOEditor画面上でイギリス国旗アイコンが表示されるため。`en-us` への変更後、task 6.1/6.2の実環境確認で実際に push/pull が成功することを確認済み）

## Research Log

### POEditor API v2 の契約
- **Context**: brief.md が「POEditor の1プロジェクトが namespace ファイル1個に対応するのか」を設計前の要確認事項として明記していたため調査
- **Sources Consulted**: https://poeditor.com/docs/api （projects/upload, projects/export, languages/list, languages/add, contributors/add の各節）
- **Findings**:
  - `projects/upload`: `id`（プロジェクトID） / `updating`（`terms` | `terms_translations` | `translations`） / `file` / `language` / `overwrite` / `sync_terms`（0|1） / `tags` を受け付ける。ファイル形式は `i18next` を含む多数をサポート。**`sync_terms` が制御するのは削除のみ**（アップロードしたファイルに無い既存キーの削除）で、ファイルに新しく含まれるキーの追加は `sync_terms` の値に関わらず常に行われる（詳細は下記「`sync_terms:false` でも新規termが作成される」参照）
  - `projects/export`: `id` / `language`（必須） / `type`（`i18next` 含む） / `filters` / `tags` / `options` を受け付け、10分で失効するダウンロードURLを返す
  - レート制限: upload は「20秒に1リクエスト」と明記。export には明文化された制限の記載なし（念のため逐次実行する）
  - プロジェクト構造: 1プロジェクト＝1つのフラットな用語リスト。複数ファイル/namespaceの分離機能は無い。同一キー文字列が別namespaceで別訳を持つ場合（例: `commons.json` への複製キー）、1プロジェクトに混在させると衝突する
  - `contributors/add` はメール個別追加が前提で、公開 join page の有無は API ドキュメントに記載が無い（brief.md 記載の「public join page」は POEditor 製品側のプロジェクト設定機能であり、API 経由の自動化対象ではない）
  - GitHub 連携（App/Action）はドキュメント上に記載が無く、API 呼び出しの自作が前提
- **Implications**: この時点では、namespace ごとに独立した POEditor プロジェクトを作る（`admin` / `translation` / `commons` の3プロジェクト）方針とした。`sync_terms=1` 付きの `terms_translations` アップロードを namespace ごとに直列実行し、呼び出し間隔を20秒以上空ける想定だった。**この方針は下記「単一プロジェクト方式への転換」で撤回している**

### 単一プロジェクト方式への転換：namespace衝突回避とタグ付けの両立
- **Context**: 3プロジェクト構成を実装に落とし込む前段階で、POEditor の OSS（無償）プラン承認がプロジェクト単位でのみ有効であること（ユーザー確認済み）が判明し、namespace が増えるたびに OSS 再申請が発生するという運用上の負担が見えた。単一プロジェクトに統合できないかを、キー衝突回避と翻訳者向けタグ付けの両立という観点から再検討した
- **Sources Consulted**: https://poeditor.com/docs/api （`terms/add`, `terms/update`, `projects/upload`, `projects/export` の各節）
- **Findings**:
  - `terms/add`/`terms/update` は term + context の組み合わせで用語を一意に識別し、同じ term 文字列でも context が異なれば別用語として共存できる。しかし実際に使う一括アップロードのエンドポイント `projects/upload` には、用語ごとに個別の context を指定する手段が無い。用語の数だけ個別API呼び出しが必要になり非現実的なため、この方式では namespace 分離を実現できない
  - i18next 形式はネストした JSON をそのまま扱える（上記「POEditor API v2 の契約」で確認済み）。この性質を使い、アップロードするJSON自体を `{"commons": {...}}` のように namespace 名でラップすれば、ラップした1階層が用語パスの一部になり、`commons.pageTitle` と `translation.pageTitle` は別の用語として区別される。これなら単一プロジェクトでも衝突が起きない
  - `projects/upload` の `tags` パラメータは、値が `{"all": "..."}` / `{"new": [...], "obsolete": [...], "overwritten_translations": [...]}` という**呼び出し単位のステータス分類**であり、アップロードしたファイル内の特定のキー範囲だけに別タグを付ける機能ではない。そのため、namespaceごとに翻訳者向けタグを分けて付けるには、全namespace統合アップロードとは別に、**namespaceごとに範囲を絞った追加のアップロード呼び出し**（後述の「2段階アップロード」参照）が必要になる
- **Implications**: namespace 分離の実現手段を「別プロジェクト」から「単一プロジェクト内でのJSON構造ラップ」に変更する。OSS プラン再申請が将来 namespace が増えても発生しなくなる副次効果もある

### `sync_terms=1` の削除挙動とアップロード呼び出しの分割可否
- **Context**: 単一プロジェクトでnamespaceごとに3回アップロードする素朴な実装に切り替えた場合、何が起きるかを検証した
- **Sources Consulted**: https://poeditor.com/docs/api （`projects/upload` の `sync_terms` パラメータ説明）
- **Findings**: `sync_terms=1` は「アップロードしたファイルの内容にプロジェクト全体を収束させる（ファイルに無いキーを削除する）」操作である。3プロジェクト構成では各プロジェクトが独立していたため問題にならなかったが、単一プロジェクトで namespace ごとに3回 `sync_terms=1` を呼ぶと、2回目以降の呼び出しが前の呼び出しで入れた別namespaceのキーを「今回のファイルに無いキー」とみなして削除してしまう
- **Implications**: 1回のpush実行につき、**全namespaceを1つのJSONにまとめた `sync_terms=1` 呼び出しを1回だけ**行う設計に変更する。namespaceごとのタグ付けは、この統合アップロードとは別に、`sync_terms` を無効にした（＝削除を発生させない）追加アップロードで行う。この2段階構成により、単一プロジェクトへの移行で pull 側のexport呼び出しも `3 namespace × 4 言語 = 12回` から `4回`（言語ごとに1回）へ減らせるため、push側でアップロード回数が1回から4回（統合1回＋タグ付け3回）に増えても、全体のAPI呼び出し回数は増えない

### 実プロジェクトでの実測検証（POEditor上の"GROWI"プロジェクト, id: 839626）
- **Context**: 上記2つの転換で前提としていた「namespaceラップの入れ子保持」と「namespaceごとの`sync_terms=1`が相互削除を起こすこと」は、いずれも実装前に確認が要る未検証の前提だった。使い捨てのテストアカウントではなく、既にOSS承認済みの実プロジェクトを使い、明らかにテスト用と分かるダミーキー（`_amend_probe.*`）だけをアップロード・削除する形で検証した
- **Sources Consulted**: POEditor API v2（実際のAPI呼び出し、`projects/upload`/`projects/export`/`languages/add`/`languages/list`/`terms/list`/`terms/delete`）
- **Findings**:
  - `{"_amend_probe": {"dummy_key": "..."}}` としてアップロードし `type=i18next` でexportしたところ、`_amend_probe` というトップレベルキーの下に入れ子構造のまま返ってきた。namespaceラップの入れ子保持は実証済み
  - `_amend_probe` が存在する状態で、別namespace `_amend_probe_2` だけを含むファイルを `sync_terms=1` でアップロードしたところ、レスポンスに `"deleted": 1` と出て `_amend_probe` が実際に削除された。namespaceごとに `sync_terms=1` を呼ぶと相互に削除し合うという懸念は、実際に起きる不具合であることが実証された
  - POEditor内部の用語モデルは、i18nextの入れ子構造から term（末端のキー）と context（親キーパス、`"_amend_probe_2"` のように引用符ごと文字列化された形）を自動的に導出していた（`terms/list`で確認）。ただしこれは内部表現の詳細であり、export（`type=i18next`）の入出力契約には影響しない
  - この検証の過程で、POEditorが言語コードとして `en_US` を受け付けず `"Wrong language code"` エラーになることを発見した。この場では代わりに単なる `en` が受理されることを実測で確認したが、後日のPRレビューで「`en` だとPOEditor画面上でイギリス国旗アイコンが表示されて紛らわしい」との指摘を受け、POEditor公式の言語コード一覧にある `en-us`（English (US)）に変更した（`ja`/`zh-CN`/`fr`/`ko` は変更なし）。`en-us` は task 6.1/6.2 の実環境確認（PR #11943・#11945）で実際に push/pull が成功することも確認済み
- **Implications**: namespaceラップの入れ子保持、および namespaceごとの `sync_terms=1` が相互削除を起こすことの2点は、どちらも確認済みとしてリスクから除去できる。言語コード変換（GROWIロケール→POEditor言語コードの対応表）は新たに必要な実装項目として追加する

### 既存 `master` の branch protection / マージ経路
- **Context**: 取り込みの PR がどの条件でマージされるかを確認
- **Sources Consulted**: `gh api repos/growilabs/growi/branches/master/protection`、`.github/mergify.yml`
- **Findings**: classic の Required Pull Request Reviews は無効。承認レビューの件数条件（`#approved-reviews-by >= 1`）は GitHub のブランチ保護ではなく `.github/mergify.yml` の `pull_request_rules`（「Automatic queue to merge」ルール）だけに書かれている。`queue_rules.default` 自体には承認条件は無く、CI チェック（`ci-app-lint` 等）だけが `queue_conditions`/`merge_conditions` として課されている
- **Implications**: 取り込みの PR には専用のルールもキューも要らない。人の承認（`pull_request_rules`）と通常の CI（`queue_rules.default`）の両方が、他の PR と同じように課される

### 既存 i18n CI ゲート・ツール構成との整合
- **Context**: 同期ワークフローが作るコード資産をどこに置くか、既存パターンをどう踏襲するかの確認
- **Sources Consulted**: `apps/app/tools/i18n-audit/`（`run-audit.ts`, `baseline.ts` 等）、`apps/app/package.json` の `lint:i18n` スクリプト、`.github/workflows/*.yml`（`check-changesets.yml` 等のトリガー/secrets/concurrency の書き方）
- **Findings**:
  - `lint:i18n` は `apps/app/tools/i18n-audit/run-audit.ts` を実行し、`turbo run lint`（`run-p lint:**`）経由で通常の lint パイプラインに統合済み。同期で取り込む変更もこのコマンドを素通りできない
  - 既存ツールは「pure function（判定ロジック）」と「I/O を伴う薄いラッパー」を分離する構成（coding-style.md のパターンに準拠）。同期ツールも同じ構成を踏襲する
  - GitHub Actions の慣習: `paths:` フィルタでトリガー範囲を絞る、`concurrency: group: ${{ github.workflow }}-${{ github.ref }}` で多重実行を防ぐ、secrets は `${{ secrets.XXX }}` で注入
- **Implications**: 同期ツールは `apps/app/tools/i18n-sync/` に、既存の `i18n-audit/` と同じ「pure function + 薄いI/Oラッパー」構成で置く。ワークフローは既存の慣習（paths filter, concurrency group）に揃える

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| namespace 1個 = POEditor 1プロジェクト（当初採用 → 撤回） | `admin`/`translation`/`commons` それぞれに専用プロジェクト | 用語の衝突が起きない。既存の namespace 境界とそのまま対応し、CI ゲートの namespace 単位の検査と整合する | プロジェクトが3つに増え、プロビジョニング・API呼び出しが3倍になる。POEditor OSSプランの承認がプロジェクト単位でのみ有効なため、namespace が増えるたびにOSS再申請が発生する | brief.md の未確認事項を解消する当初の決定だったが、単一プロジェクト方式に置き換えた（下記参照） |
| 1プロジェクトに全namespaceを混在させ `context` で区別 | POEditor の `context` フィールドで namespace を模す | プロジェクトが1つで済む | `context` は本来「同一キー文字列の意味分岐」用途であり、namespace 全体の分離用途ではない。`commons.json` への複製キー（i18n-key-audit で導入済み）は同一キー文字列で別ファイルという構成そのものなので、1プロジェクトに混在させると衝突するリスクが高い | 不採用 |
| namespace を JSON構造でラップして単一プロジェクトに格納（現在の採用方式） | アップロード前に `{namespace: content}` でラップし、1回の統合アップロード（`sync_terms=1`）＋ namespaceごとの追加タグ付けアップロード（`sync_terms`無効）で運用 | POEditorの追加APIパラメータに依存しない。i18next形式のネスト対応だけで衝突を回避できる。OSSプラン再申請が発生しない。タグによる翻訳者向け絞り込みも両立できる | アップロード呼び出しが1(統合)+namespace数(タグ付け)回に増える(3namespaceなら4回、20秒間隔で約80秒)。ただしexport呼び出しが12回→4回に減るため全体では相殺される | 採用。実プロジェクトでの実測により前提を検証済み |
| term + context フィールドで衝突を回避 | `terms/add`/`terms/update` で個別に context を設定 | 用語ごとに意味的なcontextを持てる | 一括アップロード(`projects/upload`)にはcontextを個別指定する手段が無く、キーの数だけ個別API呼び出しが必要になり非現実的 | 不採用 |
| namespaceごとに個別アップロード(単一プロジェクトで`sync_terms=1`を毎回使用) | 3プロジェクト構成のロジックをそのまま単一プロジェクトに転用 | 実装差分が最小 | 2回目以降の呼び出しが前のnamespaceのキーを削除してしまう。実プロジェクトでの実測により実際に発生することを確認済み | 不採用（致命的な欠陥） |

## Design Decisions

### Decision: namespace ごとに独立した POEditor プロジェクトを作る（撤回済み — 「単一の POEditor プロジェクトに統合する」に置き換え）
- **Status**: この決定は下記「単一の POEditor プロジェクトに統合し、namespace をJSON構造でラップして衝突を回避する」に置き換えられた。当時の判断根拠として記録を残す
- **Context**: brief.md の未確認事項（1プロジェクトが1namespaceファイルに対応するのか）
- **Alternatives Considered**:
  1. namespace ごとに専用プロジェクト（3プロジェクト）
  2. 1プロジェクトに全namespaceを混在させ `context` フィールドで区別
- **Selected Approach**: 1
- **Rationale**: POEditor のプロジェクトはフラットな用語リストであり、`commons.json` への複製キーのような「同一キー文字列・別ファイル」の実態と構造的に相性が悪い。namespace 単位でプロジェクトを分ければ、衝突が起きようがない
- **Trade-offs**: プロジェクト数・API呼び出し回数が増える。ただしレート制限（20秒に1回）を踏まえても、3プロジェクト分の逐次呼び出しは数十秒で収まる規模であり許容範囲
- **Follow-up**: この方式は、POEditor OSSプランの承認がプロジェクト単位でのみ有効であること（namespace が増えるたびにOSS再申請が必要になる）が判明したことで再検討され、撤回された

### Decision: 単一の POEditor プロジェクトに統合し、namespace をJSON構造でラップして衝突を回避する
- **Context**: 単一プロジェクトでのキー衝突回避と、翻訳者向けタグ付けの両立
- **Alternatives Considered**: 上記 Architecture Pattern Evaluation の「term + context フィールドで衝突を回避」「namespaceごとに個別アップロード」を含む各案
- **Selected Approach**: アップロード前にJSONを `{namespace: content}` の形でラップし、単一の共有プロジェクトへ格納する
- **Rationale**: POEditorの追加APIやcontext個別指定に依存せず、既存の「i18next形式はネストしたJSONをそのまま扱える」という確認済みの仕様だけで衝突を回避できる。OSSプランの再申請が将来 namespace が増えても発生しなくなる
- **Trade-offs**: namespaceラップの入れ子保持は当初未検証の前提だったが、実プロジェクトでの実測により確認済み
- **Follow-up**: なし（検証完了）

### Decision: 統合アップロード（1回）とnamespace別タグ付けアップロード（複数回）の2段階でpushする
- **Context**: `sync_terms=1` の削除挙動（アップロードしたファイルに無いキーを削除する）が、単一プロジェクトでnamespaceごとに`sync_terms=1`を呼ぶと相互削除を引き起こす致命的な不具合につながることが判明したため
- **Alternatives Considered**: namespaceごとに毎回`sync_terms=1`を使う素朴な実装（Architecture Pattern Evaluation参照。相互削除の不具合を実測で確認したため不採用）
- **Selected Approach**: 1回のpush実行につき、全namespaceを1つのJSONにまとめた`sync_terms=1`呼び出しを1回だけ行い、その後にnamespaceごとの追加タグ付けアップロード（`sync_terms`を無効にし、削除を発生させない）を行う
- **Rationale**: `sync_terms`の削除挙動を1回の統合呼び出しに閉じ込めることで、致命的なデータ消失バグを防げる
- **Trade-offs**: アップロード呼び出しが1回（3プロジェクト構成の直列3回）から4回（統合1回＋タグ付け3回）に増え、pushにかかる時間が約60秒から約80秒に伸びる。ただしCIジョブの非同期実行であり許容範囲。一方でpull側のexport呼び出しは`3 namespace × 4 言語 = 12回`から`4回`（言語ごと）へ減るため、全体としてAPI呼び出し回数は増えない
- **Follow-up**: タグ付けアップロード（`sync_terms`無効）が他namespaceのキーを`tags`の`obsolete`スコープの対象にしないかは、当初は他namespaceの内容が空の状態でのテストに留まり未確認だったが、task 6.1の実環境確認（3 namespace分の実データが同時に存在する状態）で解消済み。POEditorのTagsフィルターにはそもそも`obsolete`という項目自体が存在せず、`admin`タグで絞り込んでも他namespaceのtermが混ざらないことを目視で確認した

### Decision: pull は言語ごとに1回の統合exportを行い、クライアント側でnamespaceに分割する
- **Context**: 単一プロジェクトになったことで、namespaceごとに個別exportする必要が無くなった
- **Selected Approach**: 言語ごとに1回exportを呼び、返ってきた統合JSONをnamespaceごとに分割してから既存の差分判定ロジックに渡す
- **Rationale**: exportにはPOEditor側の明文化されたレート制限が無く、呼び出し回数を減らせるなら減らす方が単純
- **Trade-offs**: 使えない export が1つでもあれば、その言語だけを飛ばさずに全体を失敗させる。1言語が壊れている間は他の言語も取り込まれないが、ワークフローが失敗するので気づける。一部だけの取り込みを扱う処理も要らない

### Decision: 取り込む変更は、すべて1つの PR にまとめて人が確認する
- **Context**: 訳文の変更は月に1〜2回で、メンテナーがすべて確認しても負担は小さい
- **Alternatives Considered**:
  1. キー構造が変わらない訳文の更新は、ボットが承認して自動でマージし、それ以外だけを人が確認する
  2. すべて人が確認する
- **Selected Approach**: 2。GitHub Actions は、取り出して PR を1つ作るところまでを受け持つ。訳文の意味・リンク・記号・変数の抜けは、PR を読む人が確かめる
- **Rationale**: 案1には、変更を振り分ける判定、2本の PR、承認専用の identity、軽いマージキューが要る。この頻度では、その維持に見合わない
- **Trade-offs**: 人が PR を処理するまで訳文は反映されない

### Decision: 開いている取り込み PR には手を付けない
- **Context**: 承認は、PR に新しいコミットを push しても自動では消えない。同期が PR の中身を差し替えると、承認していない内容がマージされうる
- **Alternatives Considered**:
  1. 内容が変わったら、古い PR を閉じて新しい PR を作る
  2. PR が開いている間は何もしない
- **Selected Approach**: 2。取り込み用のブランチから開いている PR があれば、マージ先を問わず何もせずに終わる
- **Rationale**: 案1では、内容が同じかを比べる処理、閉じる処理、閉じた後に失敗したときの復旧が要る。案2ならどれも要らず、承認した内容が変わらないことは「触らない」だけで守れる
- **Trade-offs**: PR を放置すると、その後の訳文も取り込まれない。`master` と衝突した PR は、人が閉じると次の実行で作り直される

### Decision: POEditor の未翻訳キーは export の空文字列で判定し、fallback言語には頼らない
- **Context**: task 6.2（pull経路の実環境確認）で、実プロジェクト（ja/zh/fr/ko がほぼ0%翻訳の状態）に対して実際に pull を実行したところ、既存の正しい訳文が軒並み English に置き換わる致命的な PR（#11925、マージせず close 済み）が生成された
- **Sources Consulted**: https://poeditor.com/kb/fallback-languages 、実プロジェクトでの実測（Fallback Language を「未設定」に変更した上での fr export）
- **Findings**:
  - 原因は POEditor プロジェクトの Fallback Language 設定。設定されていると、ある言語で未翻訳のキーは export 時にフォールバック言語（本件では English）の文言で埋められる
  - Fallback Language を「未設定（None）」にすると、未翻訳のキーは export 上で**キーごと消えるのではなく、値が空文字列 `""` になる**ことを実測で確認した（`{"admin": {"Page": "", ...}}` のような形。省略されるのではない点が重要）
  - `filters=translated`（POEditor API の export フィルタ。未翻訳の用語を export から除外する）を試したが、これは逆効果と判明した。未翻訳キーが export から丸ごと消えるため、リポジトリ側の既存キーを「削除された」と誤判定し、より広範囲の削除を提案するPRになってしまう（一時的にコードへ入れたが検証後に取り消し済み）
- **Selected Approach**: `TranslationDiff.mergeTranslations(before, after)` で書き込む内容を作る。export側の値が空文字列 `""` の leaf は「今回POEditorから得られる情報が無い（未翻訳）」として、既存の値を残し、既存の値がなければ書かない。空文字列ではなく leaf 自体が export に存在しない場合（push の `sync_terms=1` によってPOEditor側のterm自体が本当に削除された場合）は削除として扱う。**何が変わったかは、export ではなく、この書き込む内容を元の内容と比べて求める。** 2つを別々に判定すると、一覧と実際の変更が食い違い、ファイルが変わらないのに「変更あり」となってコミットに失敗しうる
- **Rationale**: 「未翻訳（空文字列）」と「値が空であることが意図された変更」「キー自体の削除」を区別できる唯一の手がかりが、値が空文字列かどうかとPOEditor側にkeyが存在するかどうかの組み合わせだった。空文字列を「情報なし」として扱うことで、リポジトリ側の既存翻訳を誤って上書き・削除する経路を塞げる
- **Trade-offs**: 翻訳者が意図的に訳文を空文字列にしたい場合（UI文言を意図的に空にする等）は今の実装では区別できず、常に「未翻訳」として無視される。この用途は稀とみなし、今回は対応しない（将来必要になれば別の明示的なマーカーの検討が要る）
- **Follow-up**: POEditor プロジェクトの Fallback Language は必ず「未設定」で運用すること（`docs/i18n-community-translation-setup.md` §2.2 に明記済み）。加えて、POEditor が ja/zh/fr/ko の既存翻訳を1件も持っていない（push が en_US しかアップロードしないため）という別の未解決事項がある。既存翻訳を初回投入するまでは、翻訳者が参加してもPOEditor上は0%表示のままになる（`docs/i18n-community-translation-setup.md` §2.3 に記載済み。実装はタスク化して別途対応する）

### Decision: 既存翻訳投入（`seed-existing-translations.ts`）は en_US の既存キーだけを対象にする
- **Context**: task 5.5 で ja_JP を実プロジェクトへ投入した直後、POEditor上のterm数が想定より43件多いことが判明した。当初の実装は `syncTerms: false`（削除しない設定）を根拠に「termの新規作成も一切起きない」と誤って仮定していた
- **Sources Consulted**: 実プロジェクトでの実測（ja_JP投入前後のterm数比較、en_US にしか無いキーとen_US・ja_JP双方にしかないキーの照合）
- **Findings**: `sync_terms` が制御するのは「アップロードしたファイルに無い既存キーの削除」のみで、ファイルに新しく含まれるキーの追加は `sync_terms` の値に関わらず常に行われる。ja_JP の翻訳ファイルには en_US に存在しないキーが44件ある（`admin.json` 8件・`translation.json` 36件・`commons.json` 0件）。これらが `syncTerms: false` のまま新規termとしてPOEditorに作成されてしまった。実測したterm増加数は43件で、44件との1件の差は原因未特定のまま残る
- **Selected Approach**: `seed-existing-translations.ts` の `runSeed` を、対象言語のファイルに加えて en_US のファイルも読み込むよう変更し、`TranslationDiff.filterToKnownKeys(en_US側の内容, 対象言語側の内容)`（新設の純粋関数）でアップロード前に en_US の既存キーだけへ絞り込む
- **Rationale**: POEditorのterm一覧は push（en_US由来）が権威を持つ唯一の情報源であるべきで、翻訳ファイル側だけに存在するキーをterm一覧に紛れ込ませると、次回の通常push（`sync_terms=1`、en_USのみ基準）でそれらのtermが削除され、その後のpullが「削除された」と誤ってキーを消すPRを提案する結果になる
- **Trade-offs**: 翻訳ファイル側にあってen_US側に無いキー（リポジトリの既存ドリフト。今回の実測では `translation.json` 単体で ja側36件・en側15件）は投入対象から外れる。これは元々POEditorのterm一覧に載る資格が無いキーであり、この施策のスコープ外（別問題）として扱う
- **Follow-up**: 既に ja_JP 投入で作成された44件（内訳は上記Findings参照）の孤立termは、実プロジェクトからAPI経由の一括削除で対応済み。同様の絞り込み前提で試算すると、`zh_CN` は25件（admin 8・translation 15・commons 2）、`fr_FR` は5件（admin 2・translation 3・commons 0）、`ko_KR` は0件の孤立termを生んでいたはずで、修正後のツールで実行すればこれらは発生しない。`zh_CN`/`fr_FR`/`ko_KR` の投入は、この修正が反映されたツールで行うこと（既に投入済みの `ja_JP` を再実行する必要はない）

### Decision: `PoeditorClient` は HTTP ステータスだけでなくレスポンス本文の `response.status` も確認する
- **Context**: `zh_CN`/`fr_FR`/`ko_KR` を修正後ツールで投入したところ、`fr_FR`/`ko_KR` はCLI上「成功」と表示されたにもかかわらず、POEditor上では0%（実際には何も書き込まれていない）ままだった
- **Sources Consulted**: 実プロジェクトに対する診断用アップロード（同じペイロードを直接呼び出し、レスポンス本文を生のまま出力）
- **Findings**: `PoeditorClient.uploadTerms`/`exportTranslations`/`listLanguages` はいずれもHTTPステータスが2xxかどうかしか見ておらず、POEditor自身が返すレスポンス本文の `response.status` フィールド（`"success"`か否か）を確認していなかった。診断用アップロードを実行したところ、同じペイロードが`{"response":{"status":"success",...},"result":{"translations":{"added":2253,"updated":0}}}`という形で正しく書き込まれた（=このアップロード自体は成功する内容だった）。つまり直前の本番実行時は、何らかの理由でPOEditorがHTTP 200のまま論理的な失敗を返し、それをコード側が検知できなかったと考えられる。手順書が `zh_CN`→`fr_FR`→`ko_KR` を別プロセスの連続実行として案内しており、`PoeditorClient`のアップロード20秒スロットルはプロセス内state（`lastUploadAt`）にしか依存しないため、プロセスをまたいだ間隔は保証されない ― POEditor側のレート制限に引っかかった可能性が高いが、実際に失敗した時のレスポンス本文そのものは取得できておらず、原因はここまでで確定はしていない
- **Selected Approach**: `PoeditorClient`内部に`parseSuccessBody`を新設し、HTTPステータスが2xxでも本文の`response.status`が`"success"`以外なら失敗として扱うよう修正した（`response.status`自体が無い応答は互換のため成功扱いのまま）。原因（レート制限か否か）が確定していないため、`rate_limited`への分類は行わず、常に`invalid_request`としてメッセージ付きで返す
- **Rationale**: 原因を推測で決め打ちして`rate_limited`に分類すると、実際には別の原因だった場合に誤った対処（待って再実行すれば直るという誤解）を招く。今わかっている事実だけを反映し、未確定の原因を憶測で埋めない
- **Trade-offs**: プロセスをまたいだ20秒間隔の保証はまだ実装していない。複数言語を続けて実行する場合は、実行者が手動で間隔を空けるか、`docs/i18n-community-translation-setup.md`の手順に注意書きを追加する必要がある
- **Follow-up**: 修正後のツールで`fr_FR`/`ko_KR`を再実行（今回は各コマンドの間を20秒以上空けて実行）し、CLIの成功表示に加えてPOEditor上でも全言語が90%以上の進捗を示すことを確認済み

### Decision: pushの統合アップロードは `overwrite: true` を明示的に送る
- **Context**: task 6.1の実環境確認で、en_USの既存キーの文言を変更してpushしても、POEditor側の値が更新されないことが判明した
- **Sources Consulted**: https://poeditor.com/kb/import-options 、https://poeditor.com/docs/api （`projects/upload`の`overwrite`パラメータ）
- **Findings**: `overwrite`パラメータの既定値は`0`（既存の翻訳を上書きしない）である。`PoeditorClient.uploadTerms`はこのパラメータを一度も送っていなかったため、新規キーの追加は反映される一方、既存キーの文言変更だけがPOEditor側に一切反映されない状態だった。この既定値は、翻訳者が既に入力した訳文を誤って上書きしないための保護であり、非ソース言語向けの`seed-existing-translations.ts`にとっては望ましい既定動作だが、en_US自身の内容を反映するpushの統合アップロードにとっては逆に不都合だった
- **Selected Approach**: `PoeditorClient.uploadTerms`に`overwrite`オプションを追加し、`PushSourceSync`の統合アップロード（en_USが権威を持つソース）だけで`overwrite: true`を明示的に送る。namespaceごとのタグ付けアップロード、および`seed-existing-translations.ts`は既定値（上書きしない）のまま変更しない
- **Rationale**: en_USはリポジトリ側が唯一の真実（source of truth）であり、pushのたびに全内容を反映すべきなので、既存キーであっても常に上書きしてよい。一方、非ソース言語の翻訳はコミュニティの翻訳者が入力するものであり、機械的なアップロード処理がそれを不用意に上書きしてはならない
- **Trade-offs**: 特になし。`overwrite: true`はpushの統合アップロードのみに限定しているため、他の非破壊アップロード（タグ付け・seed）の安全性には影響しない
- **Follow-up**: この修正は実プロジェクトに対する再pushで検証済み（テスト用キーの文言変更が正しく反映されることを確認）

## Risks & Mitigations
- POEditor OSS プランの申請が承認されない可能性 — 承認されるまで本番運用（実際の同期起動）を進めない。requirements.md 要件7.2で明示済み
- upload のレート制限（20秒に1回）を超過すると同期が失敗する — 呼び出し間に待機を入れて直列実行する設計とする
- `sync_terms=1` はキー削除も行うため、リポジトリ側の一時的なファイル欠損や取得漏れがあると POEditor 側の翻訳を誤って削除しうる — push 対象ファイルの読み込みに失敗した場合は同期自体を中止する（部分実行しない）
- 統合アップロード（`sync_terms=1`）とnamespace別タグ付けアップロードの間で失敗が起きた場合、プロジェクトの内容（統合アップロード分）は既に正しく反映済みだが、一部namespaceのタグ付けが未完了のまま終わる可能性がある — タグは翻訳者向け絞り込み表示にのみ影響し、キー内容の正しさには影響しない。ワークフロー再実行で回復できる（統合アップロードは冪等、タグ付けアップロードも`sync_terms`無効で非破壊的なため再実行安全）
- 1言語の統合exportが使えないと、全言語の取り込みが止まる — ワークフローの失敗として通知される。POEditor 側の訳文は残るので、直った後の実行で取り込める
- タグ付けアップロード（`sync_terms`無効）が他namespaceのキーを`tags`の`obsolete`スコープの対象にしてしまわないかは、当初は他namespaceの内容が存在しない状態でのテストに留まっていたが、task 6.1の実環境確認（複数namespaceが実データで共存する状態）で問題が無いことを確認済み
- POEditor プロジェクトの Fallback Language 設定が誤って有効化されると、未翻訳キーの export値が別言語の文言で埋まり、`TranslationDiff`が「訳文が変更された」と誤判定して既存の正しい翻訳を上書きしうる（task 6.2の実環境確認で実際に発生し、生成されたPRはマージせずclose済み） — `TranslationDiff.mergeTranslations`が空文字列を「情報なし」として扱う実装に修正済み（上記Decision参照）だが、Fallback Language自体は引き続き「未設定」運用が前提。プロジェクト設定が意図せず変わっていないか、定期的な実環境確認（tasks.md 6.x）で確認すること
- POEditorが ja/zh/fr/ko の既存翻訳を1件も持っていない（push が en_US しかアップロードしないため）状態が続くと、翻訳者が参加してもPOEditor上は0%表示のままになり、体験を損なう — 既存翻訳の初回投入をタスク化して対応する（`docs/i18n-community-translation-setup.md` §2.3）
- 既存翻訳投入ツールは `sync_terms:false` でも新規termを作成しうる（上記Decision参照）。ja_JP投入時にen_USに無い44件のtermが作成されたが、ツールをen_USの既存キーへの絞り込みに修正し、作成済みだった44件のtermはAPI経由の一括削除で対応済み
- `PoeditorClient`はHTTPステータスしか見ておらず、POEditorがHTTP 200のまま論理的な失敗を返すケース（`fr_FR`/`ko_KR`投入時に実際に発生、原因未確定だがプロセスをまたいだ20秒レート制限が濃厚）を検知できていなかった（上記Decision参照）。`response.status`確認を追加して修正済みだが、プロセスをまたいだ間隔保証はまだ無いため、複数言語を連続実行する際は手動で間隔を空けること

## References
- [POEditor API Reference](https://poeditor.com/docs/api) — upload/export のパラメータ、レート制限、対応フォーマットの一次情報。`terms/add`/`terms/update`の用語一意性（term+context）と、`projects/upload`（一括アップロード）にはcontextを個別指定する手段が無いことも、この一次情報から確認した
