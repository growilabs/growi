# Design Document

## Write / Don't-Write Test

このスペックの各セクションは、次の問いを基準に書く・書かないを判断する: **読み手がコードとテストファイルを読めば再構築できる内容か?**

| 書く | 書かない |
|---|---|
| 実際に調査しないと分からない事実(コードを軽く読んだだけでは分からない挙動、外部サービスの隠れた仕様) | 関数シグネチャ、ファイル配置図、「どのファイルに何があるか」 |
| 通常と違う設計を選んだ理由(**特に、試して却下した案とその理由**) | 素直な実装のありのままの説明 |
| 自動テストが**カバーできていない**残存ギャップ | どのテストが何をカバーしているかの列挙(スペック/テストファイルを読めば分かる) |
| コードから再構築できない手動検証手順(再現環境の作り方、確認すべき観点、合否を分ける閾値) | 差分の有無や実装時期などの時系列の記録 |

迷ったら書かない。コードから読み取れる内容をスペックに書くと、コードが変わった瞬間に静かに陳腐化し、ドキュメント全体の信頼性を落とす。

この基準は `design.md`/`research.md` などの**説明的な内容**に対するものであり、`requirements.md` の EARS 形式 Acceptance Criteria には適用しない。Acceptance Criteria は実装の説明ではなく、実装を測る**契約**である。

## Overview

GROWI は5言語の翻訳ファイルを `apps/app/public/static/locales/` に持つが、コミュニティが翻訳に貢献する導線が無い。本機能は、翻訳管理サービス POEditor を受け皿として接続し、(1) GitHub 操作なしで翻訳に参加できる導線、(2) リポジトリと POEditor 間の双方向同期、(3) 取り込む変更をすべて人がレビューする体制を実現する。

**Users**: GitHub アカウントを持たない翻訳ボランティア（POEditor 上で翻訳を投稿する）と、GROWI メンテナー（取り込みをレビューする）。

**Impact**: 現在の翻訳ファイルは手動の PR でのみ更新されている。本機能により、ソース言語（en_US）の変更が自動的に POEditor へ反映され、翻訳者が投稿した訳文は 1 つの PR として提案され、メンテナーの承認と既存の CI を経てリポジトリへ反映される。

### Goals
- GitHub アカウント不要で翻訳に参加できる導線を確立する
- ソース言語（en_US）の変更を人手のコピーなしに POEditor へ反映する
- POEditor から取り込む変更を 1 つの PR にまとめ、すべて人がレビューする
- 既存の i18n CI ゲート（`lint:i18n`）を迂回しない
- 翻訳内容は引き続き git にコミットされたファイルのみから配信し、GROWI の実行時に POEditor への依存を作らない

### Non-Goals
- 翻訳そのものを埋める作業（本 spec は導線と同期の仕組みのみを扱う）
- `apps/app/resource/locales/`（markdown・メール ejs テンプレート）への対応
- i18next の namespace 再編、または Paraglide 等コンパイラ方式への移行（`.kiro/specs/i18n/roadmap.md` の未決事項として別途判断）
- 翻訳内容の品質保証・機械翻訳の導入
- GROWI 側で独自の翻訳進捗表示 UI を新設すること（POEditor 自体の画面を使う）

## Boundary Commitments

### This Spec Owns
- リポジトリの翻訳ファイル（`apps/app/public/static/locales/*/{admin,translation,commons}.json`）と単一の共有 POEditor プロジェクト間の双方向同期ロジック（push/pull それぞれの GitHub Actions ワークフローとその実装コード）
- 取り込む変更を PR として提案する処理と、開いている PR に手を付けないという決まり
- POEditor 側のプロジェクト構成（全 namespace を単一の共有プロジェクトへ集約する）の決定と、単一プロジェクト内で namespace を区別する方法（JSON 構造での namespace ラップ、翻訳者向けの namespace タグ付け）
- GROWI のロケールコード（`en_US` 等）と POEditor が受け付ける言語コード（`en-us` 等）の対応付け
- 貢献者向けガイド文書の設置場所と内容

### Out of Boundary
- POEditor の OSS プラン申請そのもの（人手の手続き。本 spec は「承認されるまで本番運用を進めない」という条件だけを持つ）
- 訳文の意味・リンク・記号・変数の抜けを同期ツールが判定すること（PR を読む人が確かめる）
- 既存の i18n CI ゲート（`apps/app/tools/i18n-audit/`）自体の変更。ゲートの検出ロジックには一切手を入れない
- i18next の namespace 構成の変更。本機能は既存の3 namespace（`admin`/`translation`/`commons`）をそのまま同期単位として使う
- GROWI アプリケーション本体（`apps/app/src/`）のコード変更。本機能が触れるのは同期用ツール（`apps/app/tools/i18n-sync/`）と GitHub Actions ワークフローのみ

### Allowed Dependencies
- 既存の i18n CI ゲート（`pnpm run lint:i18n` / `apps/app/tools/i18n-audit/`）: 取り込みの PR でも、他の PR と同じく `ci-app-lint` の中で動く。同期ツールからは呼び出さない
- POEditor API v2（`https://api.poeditor.com/v2/*`）: `projects/upload` / `projects/export` を使う
- リポジトリの既存 CI 慣習（`paths:` トリガー、`concurrency` グループ、`secrets.*` によるトークン注入）
- `.github/mergify.yml` の既存ルール「Automatic queue to merge」: 取り込みの PR も、他の PR と同じく、人の承認と通常の CI を経てマージされる
- PR を作る GitHub App（publish 用）: 既定の `GITHUB_TOKEN` で作った PR では CI が起動しないため、別の identity が要る（`Security Considerations` 参照）

### Revalidation Triggers
- `apps/app/public/static/locales/` の namespace 構成が変わる（分割・統合・ファイル名変更）→ `SyncConfig` の宣言、`namespace-envelope.ts` のラップ/アンラップ対象、両ワークフローのトリガーパスをすべて見直す必要がある
- POEditor が `projects/upload` の `tags` パラメータの仕様を変更する → namespace 単位のタグ付けを今の2段階アップロード（統合アップロード1回＋namespace ごとの非破壊的なタグ付けアップロード）で実現できなくなるため、タグ付け方式を再設計する必要がある
- namespace 単位ではなく機能単位（`comment`/`search`/`ai-agent` 等）のタグ付けを追加する場合 → キー→機能の対応表（未着手）を前提に、タグ付けアップロードの対象範囲（現在は namespace 単位）を機能単位へ広げる必要がある。既存の2段階構成はそのまま使えるため、この変更は追加であって設計のやり直しではない
- POEditor プロジェクトを複数に分ける判断がされた場合 → 単一プロジェクトを前提にした `NamespaceEnvelope` のラップ方式・タグ付け方式・`SHARED_POEDITOR_PROJECT_ID` の宣言を見直す必要がある
- i18next から Paraglide 等コンパイラ方式へ移行する（`.kiro/specs/i18n/roadmap.md` 未決事項2）→ 同期対象のファイル形式・POEditor のフォーマット指定（`type=i18next`）が成立しなくなるため、同期設定の作り直しが要る
- `master` の branch protection / Mergify ルールが変わる → 取り込みの PR が、人の承認と CI の両方を経ないとマージされないままか再確認が要る

## Architecture

### Existing Architecture Analysis
- 翻訳ファイルは `apps/app/public/static/locales/<lang>/{admin,translation,commons}.json` に5言語×3 namespace で存在し、実行時は `next-i18next` がこれをそのまま読み込む（`apps/app/config/next-i18next.config.mjs`）
- 既存の i18n CI ゲート（`i18n-key-audit` spec で実装済み）は `apps/app/tools/i18n-audit/run-audit.ts` が `i18next-cli status` を実行し、未使用キー・言語間欠損・存在しないキー参照を検出して `pnpm run lint:i18n`（`turbo run lint` の一部）で強制している。これは「pure function（判定ロジック）＋ 薄い I/O ラッパー」という構成を取っており、本機能もこのパターンを踏襲する
- リポジトリの GitHub Actions は `paths:` フィルタでトリガー範囲を絞り、`concurrency` グループで多重実行を防ぐ慣習がある
- `master` の branch protection は classic Required Reviews を使っておらず、Mergify アプリと merge queue に委ねている

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph Repo
        SourceLocale[en_US locale files]
        OtherLocale[other language locale files]
        ReviewPR[pull request reviewed by a person]
        AuditGate[i18n CI gate lint colon i18n]
        Envelope[namespace envelope wrap unwrap]
        SyncTools[i18n sync tools]
    end

    subgraph Actions
        PushWorkflow[Push Source Workflow]
        PullWorkflow[Pull Translation Workflow]
    end

    subgraph POEditor
        SharedProject[single shared project]
    end

    SourceLocale --> PushWorkflow
    PushWorkflow --> Envelope
    Envelope --> SyncTools
    SyncTools -->|converge upload sync terms true| SharedProject
    SyncTools -->|tag upload per namespace sync terms false| SharedProject

    SharedProject -->|export per language| PullWorkflow
    PullWorkflow --> SyncTools
    SyncTools --> Envelope
    Envelope --> ReviewPR
    ReviewPR --> AuditGate
    AuditGate --> OtherLocale
```

**Architecture Integration**:
- Selected pattern: 既存リポジトリを起点にした双方向 ETL（push = リポジトリ→POEditor、pull = POEditor→リポジトリ）。GitHub Actions を実行基盤とし、独立した常駐サービスは持たない
- Domain/feature boundaries: 単一の共有 POEditor プロジェクトが全 namespace の翻訳を保持する。namespace 間の区別は JSON 構造（`{namespace: content}`）とタグで表現し、プロジェクト境界では表現しない。これにより、namespace 間で意図的に重複しているキー（`commons.json` が `translation.json` から複製しているキーなど）も、1つのプロジェクトの中で互いを上書きせずに共存できる（`research.md` 参照）
- Existing patterns preserved: 既存ツールの pure function 分離、GitHub Actions の `paths:`/`concurrency` 慣習
- New components rationale: POEditor という新しい外部システムとの通信と、訳文の差分・合成のロジックが必要なため、`apps/app/tools/i18n-sync/` を新設した。namespace の JSON ラップ/アンラップは `PoeditorClient`（POEditor API の抽象化）にも `PushSourceSync`/`PullTranslationSync`（同期オーケストレーション）にも属さない責務のため、独立した pure function モジュール（`namespace-envelope.ts`）として切り出した。ロケールコードの変換も同様に独立させている（`language-code-map.ts`）
- Steering compliance: Executors はマッピング（namespace↔ロケールファイルパス）を宣言データとして受け取り、ハードコードしない（`coding-style.md` の Executor パターン）。`namespace-envelope.ts`/`language-code-map.ts` は pure function（同 Pure Function Extraction パターン）
- 依存方向: `SyncConfig` → `PoeditorClient` → `PushSourceSync` / `PullTranslationSync` → GitHub Actions ワークフロー。`NamespaceEnvelope` と `LanguageCodeMap` はどこにも依存しない pure function で、2つのCLIだけが直接呼ぶ（`PoeditorClient` はこれらを参照しない）。逆方向の参照（ワークフローが `PoeditorClient` を直接呼ぶ、`PoeditorClient` が `SyncConfig` を書き換える等）は禁止

## File Structure Plan

同期ツール一式は `apps/app/tools/i18n-sync/` に集約し、既存の `apps/app/tools/i18n-audit/` と同じ実行方式（Node.js Native ESM の CLI + pure function モジュール）に揃えた。ワークフローは `.github/workflows/i18n-sync-push.yml` / `i18n-sync-pull.yml` の2本、貢献者向け・メンテナー向けの文書はそれぞれ `docs/i18n-community-translation.md` / `docs/i18n-community-translation-setup.md` に置く（`docs/` はこの機能で新設した）。ファイル単位の内訳は現在のディレクトリ構成をそのまま参照すること。

## System Flows

### Push: ソース言語の同期（Requirement 2）
```mermaid
sequenceDiagram
    participant Repo as Repository default branch
    participant Push as Push Workflow
    participant Envelope as NamespaceEnvelope
    participant Client as PoeditorClient
    participant PE as POEditor shared project

    Repo->>Push: en_US locale files changed
    Push->>Envelope: combine all namespace contents
    Envelope-->>Push: combined JSON
    Push->>Client: uploadTerms sync terms true (combined JSON, no tag)
    Client->>PE: converge whole project to combined JSON
    PE-->>Client: ok
    Client->>Client: wait 20s throttle
    loop each namespace
        Push->>Envelope: wrap this namespace only
        Envelope-->>Push: wrapped JSON
        Push->>Client: uploadTerms sync terms false, tag equals namespace
        Client->>PE: tag this namespace's terms, no deletion
        PE-->>Client: ok
        Client->>Client: wait 20s throttle
    end
    Push-->>Repo: workflow success or failure surfaced
```
- 統合アップロード（`syncTerms: true`）は1回のpush実行につき必ず1回だけ行う。`sync_terms` はプロジェクト全体を「今回アップロードしたファイルの内容」に収束させる操作なので、これを namespace ごとに分けて呼ぶと、後続の呼び出しが前の namespace のキーを「今回のファイルに無いキー」とみなして削除してしまう（`research.md` 参照）
- タグ付けアップロード（`syncTerms: false`）は namespace ごとに行い、削除を発生させずにタグだけを付与する。これにより翻訳者は共有プロジェクトの中を namespace で絞り込める
- アップロードは直列に実行し、POEditor の20秒レート制限を守るために呼び出し間隔を空ける
- いずれかの namespace ファイルが読み込めない場合、アップロードを一切行わずに中止する（プロジェクトが一部の namespace だけの状態へ収束してしまうことを避ける）。統合アップロードとタグ付けアップロードのいずれかが失敗した場合も、以降の呼び出しを中止する
- POEditor は GROWI のロケールコード（`en_US`）を受け付けないため、`LanguageCodeMap.toPoeditorLanguageCode` で POEditor の言語コード（`en-us`）へ変換してから `PoeditorClient` を呼ぶ。変換は API 呼び出しの直前だけで行い、ファイルパスの解決や namespace の処理は GROWI のロケールコードのまま扱う
- 統合アップロードは `overwrite: true` を明示して呼ぶ。POEditor 側の `overwrite` パラメータの既定値は 0（上書きしない）で、これを送らないと既存キーの文言変更が反映されない（`research.md` のDecision参照）

### Pull: 翻訳の取り込み（Requirement 3）
```mermaid
flowchart TD
    Start[Scheduled or manual run on master] --> ExportLang[Export combined JSON per language]
    ExportLang -->|any export unusable| Fail[Fail and change nothing]
    ExportLang --> Diff[Compare with the locale files on master]
    Diff -->|no difference| NoAction[No action]
    Diff --> OpenPR{Open pull request from the sync branch}
    OpenPR -->|exists| NoAction
    OpenPR -->|none| Create[Push a branch cut from master and open one pull request]
    Create --> Review[A person reviews and approves]
    Review --> Queue[Existing Automatic queue to merge rule]
```
- export は namespace ごとではなく**言語ごとに1回**行う。単一の共有プロジェクトなので、1回の export で全 namespace を含む統合JSONが得られる。これを namespace ごとに分割してから比べる
- **開いている PR には手を付けない（不変条件）**: 取り込み用のブランチから開いている PR が1つでもあれば、マージ先のブランチがどこであっても何もしない。承認は新しいコミットを push しても自動では消えないので、中身を差し替えると、承認していない内容がマージされうる。残りの変更は、その PR がマージされるか閉じられた後の実行で取り込む。PR が `master` と衝突したときも、PR を閉じれば次の実行が最新の `master` から作り直す。中身は POEditor の訳文なので、`master` 側の訳文を残すときは、閉じる前に POEditor を同じ内容に直す
- 「差がない」かどうかはキーと値で判定し、キーの並び順の違いは差に数えない。POEditor が返すキーの順番はリポジトリと一致しないため、ファイルの文字列で比べると、並び順だけの PR ができてしまう。書き込むときも元のファイルの順番を保ち、新しいキーは末尾に足す。人が読む差分に並べ替えを混ぜないためである
- POEditor の未翻訳キーは export 結果で空文字列 `""` として現れる（キー自体は省略されない）。この空文字列は「POEditor側で未翻訳（情報なし）」を意味するため、書き込む内容を合成するときに、既存の値を残す（`research.md` のDecision参照）
- export にキー自体が無くても、en_US がまだそのキーを持っていれば既存の訳を残す。POEditor の取り込みが遅れているだけのキーを消さないため

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage |
|-----------|--------------|--------|--------------|
| SyncConfig | Sync Tooling | 共有POEditorプロジェクトIDとnamespace↔ロケールファイルパスの宣言データ | 2.1, 6.1, 7.1 |
| NamespaceEnvelope | Sync Tooling | namespaceのJSONラップ/アンラップを行うpure function | 2.1, 2.2, 3.1, 9.1 |
| LanguageCodeMap | Sync Tooling | GROWIロケールコード→POEditor言語コードの対応表（pure function） | 10.1, 10.2 |
| PoeditorClient | Sync Tooling | POEditor API v2 の薄いラッパー（`sync_terms`/`tags` に対応） | 2.1, 3.1, 9.1 |
| TranslationDiff | Sync Tooling | 取り込み前後の差分（追加・削除・変更されたキー）と、書き込む内容の合成を行うpure function | 3.1 |
| PushSourceSync | Sync Tooling | en_USを統合アップロード+namespace別タグ付けの2段階でpushするCLI | 2.1, 2.2, 2.3, 8.1, 9.1, 10.1 |
| PullTranslationSync | Sync Tooling | 言語ごとに統合exportし、namespaceへ分割して、差分を1つのPRにするCLI | 3.1, 3.5, 3.6, 8.1, 10.1 |
| PullRequestPublisher | Sync Tooling | 開いている取り込みPRの確認と、ブランチのpush・PRの作成 | 3.1, 3.5 |
| Contributor Guide | Docs | 貢献手順・進捗の見方の文書 | 1.3, 5.1, 5.2 |
| Operational Prerequisites | Ops（非コード） | OSSプラン申請、共有プロジェクトの作成、public join page有効化（いずれも1プロジェクト分で完結する） | 1.1, 1.2, 7.1, 7.2, 9.2 |

`Operational Prerequisites` は `docs/i18n-community-translation-setup.md` に手順として記録されている（対応する file path を持つ非コード成果物）。

各コンポーネントの入出力・型・エラー分類は実装（`apps/app/tools/i18n-sync/`）とそのテストファイルを参照。以下は実装だけでは読み取れない設計判断のみを記す。

- **SyncConfig**: 全 namespace が同期先とする単一の共有プロジェクトIDを持つ（namespace 単位のプロジェクトIDは持たない）。namespace名やプロジェクトIDはコード中にハードコードせず、宣言データとしてのみ持つ（`coding-style.md` の Executor パターンに準拠）
- **LanguageCodeMap**: `en_US`（米国英語）には POEditor 公式の言語コード一覧にある `en-us`（English (US)）を使う。単なる `en` は POEditor 画面上でイギリス国旗アイコンが表示されるため使わない。変換は `PoeditorClient` を呼ぶ直前にのみ適用し、ファイルパスの解決や namespace の処理は GROWI のロケールコードのまま行う（変換を POEditor API 境界の直前だけに閉じる）
- **PoeditorClient**: API トークンは呼び出し元から注入される（`process.env.POEDITOR_API_TOKEN` を直接読まない。Config層が読み、Clientには値として渡す）。`syncTerms: false` のときは POEditor の `sync_terms` パラメータ自体を送らない（POEditor は値に関わらずパラメータの存在だけで削除を有効にするため、無効化はパラメータを送らないことで表す）。export はダウンロードURL取得までを行い、10分の有効期限内にファイル取得まで完了させる
- **TranslationDiff**: `mergeTranslations` が書き込む内容を作り、`diffTranslations` は元の内容とその書き込む内容を比べる。PR の本文の一覧と実際の変更が食い違わないよう、export を直接は比べない。空文字列の扱いは `mergeTranslations` だけが持つ（`research.md` 参照）。`filterToKnownKeys` は `seed-existing-translations.ts` が非ソース言語ファイルを en_US の既存キー集合へ絞り込むために使う（`sync_terms:false` でも新規term作成は防げないため。`research.md` のDecision参照）
- **PushSourceSync**: 3 namespace のいずれか1つでも読み込み・パースに失敗した場合、アップロードを一度も行わずに中止する（プロジェクトが一部の namespace だけの状態へ収束することを避ける）
## Data Models

本機能はデータベースを持たない。唯一の永続構造は `SyncConfig`（上記）と、リポジトリ内の翻訳JSONファイルそのものである。

## Error Handling

### Error Strategy
- POEditor API呼び出しの失敗（レート制限・ネットワークエラー・不正リクエスト）は握りつぶさず、呼び出し元に伝播させる
- Push/Pullいずれも、POEditor API の呼び出しが1つ失敗した場合は残りを継続せず、ワークフロー全体を失敗として終了する（部分反映によるリポジトリとPOEditor間のドリフトを避ける）

### Error Categories and Responses
- **外部サービスエラー**（POEditor APIの4xx/5xx、レート制限）: ワークフローを失敗させ、GitHub Actionsの実行失敗として既存の通知経路（リポジトリの標準的なワークフロー失敗通知）に乗せる。新しい通知チャネルは作らない（Requirement 8.1 はこれで満たす）
- **既存i18n CIゲートの失敗**: 取り込みのPRに失敗したチェックとして残り、マージキューに入らない(Requirement 3.3)
- **統合アップロードの失敗**: 以降のタグ付けアップロードを行わず、ワークフローを失敗させる（POEditor側の内容が中途半端に更新された可能性はあるが、`sync_terms=1` は冪等なため再実行で正しい状態に収束する）
- **タグ付けアップロードの失敗**: 内容の同期（統合アップロード）はすでに成功しているため翻訳内容の正しさには影響しないが、これもワークフロー失敗として扱い、タグ付けが不完全なまま放置されないようにする
- **使えない export**: POEditor API のエラー、JSON として読めない、対象の namespace がオブジェクトとして入っていない、のどれか1つでも起きた言語があれば、全体を失敗で終える。ファイルにも PR にも触らない。未翻訳の言語はキーごと空文字列で返るので、これには当たらない
- **PR の作成に失敗**: push 済みのブランチだけが残る。次の実行は「開いている PR がない」状態なので、最新の `master` から作り直す

### Monitoring
- 既存のGitHub Actions実行ログとワークフロー失敗通知に委ねる。本機能独自のログ基盤・アラートは新設しない

## Testing Strategy

自動テストの範囲・観点は各モジュールの `*.spec.ts`/`*.integ.ts` を参照。以下は実装・テストファイルからは読み取れない、実環境での手動検証観点のみを記す。

- POEditor の実プロジェクトに対する dry-run では、統合アップロードの `sync_terms=1` によるキー追加・削除が意図通り反映されること、namespace別のタグ付けが他namespaceの用語を削除しないことを、POEditor のプロジェクト画面上で目視確認する必要がある（レート制限・タグ表示の実際の挙動は自動テストのモックでは代替できない）
- POEditor プロジェクトの Fallback Language 設定は、テストプロジェクトでも本番と同じ値（未設定）にしてから検証すること。設定が違うと未翻訳キーの export 結果（空文字列 vs フォールバック言語の文言）が変わり、取り込む内容も変わる

## Security Considerations

- POEditor APIトークンは GitHub Actions の `secrets.POEDITOR_API_TOKEN` として注入し、コード・ログに平文で出力しない(`security.md`のSecret Management原則に準拠)
- PR を作る identity として GitHub App（publish 用）を用意する。長期保存するのは App の秘密鍵（`secrets.I18N_SYNC_PUBLISH_APP_PRIVATE_KEY`）と App ID（非秘密の repository variable）のみで、短命な installation token は保存せず、ワークフロー実行のたびに `actions/create-github-app-token` でその場で発行する。権限は `contents: write` / `pull-requests: write` だけを付与する。詳細な手順は `docs/i18n-community-translation-setup.md` §4 を参照
- 同期ワークフロー自体（`i18n-sync-push.yml` / `i18n-sync-pull.yml`）の既定の `GITHUB_TOKEN` は `permissions: contents: read` に限定する。実際の push・PR作成は上記の App が発行したトークンで行うため、ワークフロー自身のデフォルトトークンに書き込み権限を持たせる必要はない
- Appの秘密鍵登録が漏れていた場合に `|| secrets.GITHUB_TOKEN` のようなフォールバックへ静かに切り替わることを避けるため、token発行ステップにフォールバックは書かない。登録漏れはその場で失敗させる（`docs/i18n-community-translation-setup.md` §4.3）
- 取り込みの PR をボットが承認する仕組みは持たない
- POEditorから取り込む翻訳文字列はそのままJSONファイルへ書き込まれる。本機能は値を書き換えず、中身の良し悪しも判定しない。訳文は外部の人が書けるので、すべて人が確認してから反映する
