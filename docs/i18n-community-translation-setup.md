# GROWI 翻訳プログラム運用準備手順（メンテナー向け）

このドキュメントは、GROWI のコミュニティ翻訳の受け皿となる POEditor 環境と、翻訳の取り込みに必要な GitHub App を、メンテナーが実際に用意するための手順書です。

対象読者は、GROWI 組織の GitHub リポジトリ設定権限と、GROWI 用の POEditor アカウントを作成できる立場にあるメンテナーです。貢献者（翻訳者）向けの案内は [`docs/i18n-community-translation.md`](./i18n-community-translation.md) を参照してください。この文書はその前提となる環境を作る側の手順です。

## この手順が満たすべき条件

- POEditor の OSS プランが承認されるまで、本番運用（実際の同期ワークフローの起動）を進めてはいけません（`.kiro/specs/i18n-community-translation/requirements.md` 要件7.2）。OSS プランが承認されない場合は、同等の規模を満たす代替プラン・代替サービスが確認できるまで本番運用へ移行しません。
- この条件は、以下の手順のうち「1. POEditor OSS プランの申請」が承認された後にのみ、後続タスク（5.1・5.2 のワークフロー配線、6.1・6.2 の実環境確認）を本番相当で動かしてよいことを意味します。承認前の段階では、テスト用の POEditor プロジェクト（無償の Free プランなど、上限のある個人・テスト用プロジェクト）で動作確認を行っても構いません。OSS プラン承認前に行うのはあくまで動作確認であり、実際の翻訳者を受け入れる本番運用ではありません。

## 1. POEditor OSS プランの申請

POEditor 上のプロジェクトは単一（後述の「2. 単一の POEditor プロジェクトを作成する」）なので、この OSS プラン申請も GROWI プロジェクト全体に対して一度だけ行えば済みます。namespace ごとに申請し直す必要はありません。

### 1.1 申請できる条件

POEditor が公開している OSS プログラムの適用条件は「OSI 認定ライセンスであること」のみで、商用製品の有無を理由にした除外条項はありません（`.kiro/specs/i18n-community-translation/brief.md` の Approach 節）。GROWI は MIT ライセンスなので、この条件を満たします。

承認された場合、文字列数・言語数・貢献者数の上限が撤廃されます（要件7.1）。承認されるかどうか、および承認までの所要期間は POEditor 側の裁量であり、GROWI 側でコントロールできません。

### 1.2 申請手順

1. POEditor（`https://poeditor.com/`）にサインインします。GROWI 組織として使うアカウント（個人アカウントではなく、複数のメンテナーが引き継げるアカウント）を用意してください。
2. POEditor が提供している OSS プログラムの申請ページへ進みます（POEditor 側のサイト内に申請導線があります。具体的な申請フォームの URL はサイト構成の変更で変わる可能性があるため、`poeditor.com` 内の OSS / Open Source 向けページを都度確認してください）。
3. 申請フォームには少なくとも次の情報を用意します。
   - プロジェクト名（GROWI）
   - ライセンス種別（MIT）
   - リポジトリの公開 URL（`https://github.com/growilabs/growi`）
   - プロジェクトの簡単な説明（GROWI がチーム向け Wiki プラットフォームであること）
4. 申請後は POEditor からの返信を待ちます。承認・却下いずれの通知が来ても、このドキュメントの「1. この手順が満たすべき条件」に戻り、次のステップに進んでよいかを確認してください。

### 1.3 承認の確認

2026-09-25 時点で、POEditor のプロジェクト画面上に "Open Source Project (Request approved)" と表示されていることを確認した。1.2 の申請自体がいつ行われたかの記録は残っていないが、この表示により申請が承認されていることは確認できている。本番運用（5.1・5.2 のワークフロー配線、6.1・6.2 の実環境確認）を進めてよい状態にある。

### 1.4 却下された場合

要件7.2により、却下された場合は同等規模（文字列数・言語数・貢献者数に実用上の上限がない）の代替プラン・代替サービスが確認できるまで本番運用に進みません。代替の検討は本ドキュメントの範囲外です（`.kiro/specs/i18n-community-translation/brief.md` の「他候補を落とした理由」に、検討済みの候補とその却下理由が記録されています。POEditor 自体が使えなくなった場合はこの記録を出発点に再検討してください）。

## 2. 単一の POEditor プロジェクトを作成する

### 2.1 なぜ1プロジェクトで足りるのか

GROWI の翻訳ファイルは `admin.json` / `translation.json` / `commons.json` の3 namespace に分かれており、`commons.json` には他ファイルと同一のキー文字列が意図的に複製されているものがあります。以前はこの衝突を避けるため namespace ごとに POEditor プロジェクトを分ける設計でしたが、現在は同期ツール側（`apps/app/tools/i18n-sync/`）が各 namespace の用語を `{namespace: 内容}` という構造で包んでから POEditor に送るようになっており、同一キー文字列が別の namespace に存在してもツール側の仕組みで区別できます。そのため、POEditor 上のプロジェクトを namespace ごとに分ける必要がなくなり、単一のプロジェクトで全 namespace の内容をまとめて扱えます（詳しい実装は `.kiro/specs/i18n-community-translation-single-project/design.md` を参照してください。この手順書ではその詳細までは踏み込みません）。

なお、GROWI 側で namespace ごとの絞り込み表示自体が不要になったわけではありません。同期ツールは用語を POEditor に送る際、その用語がどの namespace に属するかをタグとして付与します。貢献者は POEditor 画面上のタグ絞り込み機能を使うことで、関心のある namespace だけに絞って翻訳作業ができます（詳細は `docs/i18n-community-translation.md` の「参加方法」を参照してください）。

### 2.2 作成するプロジェクト

POEditor の「New project」機能で、GROWI の翻訳全体を受け皿とするプロジェクトを1つ作成します。

| 対応するリポジトリ側ファイル | プロジェクト名の例 |
|---|---|
| `apps/app/public/static/locales/<lang>/{admin,translation,commons}.json`（3 namespace すべて。`translation.json` には `packages/editor` の `toolbar.*` キーも含まれる） | GROWI |

このプロジェクトに、対応する言語を追加します。基準言語（ソース言語）は `en_US`、翻訳対象言語は `ja_JP` / `zh_CN` / `fr_FR` / `ko_KR` の4言語です（`docs/i18n-community-translation.md` の「対応している言語」と同じ一覧）。

**プロジェクト設定で Fallback Language を必ず「未設定（None）」にしてください。** 設定されていると、ある言語で未翻訳のままのキーが、export 時にフォールバック言語（多くの場合ソース言語の English）の文言で埋められてしまいます。この状態で pull を実行すると、まだ翻訳が入っていないキーが軒並み English に置き換わったとみなされ、リポジトリ側の既存の正しい翻訳を上書きしてしまいます（実プロジェクトでの実測により確認済み。`.kiro/specs/i18n-community-translation/research.md` 参照）。

### 2.3 初回の用語投入

プロジェクト作成直後は用語（キー）が空です。初回投入は、後続タスク5.1で配線される `i18n-sync-push` ワークフロー（または `apps/app/tools/i18n-sync/` のスクリプトを手動実行する形）で、リポジトリ側の `en_US` の JSON ファイルをアップロードして行います。この初回投入自体は本ドキュメントの手順の範囲外です（後続タスクの担当）。

**ソース言語（en_US）だけでなく、既存の ja_JP / zh_CN / fr_FR / ko_KR の訳文も初回に投入してください。** push ワークフローは `en_US` しかアップロードしないため、これを行わないと POEditor 上でこれら4言語が実際には翻訳済みであるにもかかわらず0%のまま表示され、翻訳者に「何も翻訳されていない」という誤った状態を見せてしまいます。

この投入には `apps/app/tools/i18n-sync/seed-existing-translations.ts`（`pnpm run i18n:sync:seed`）を使います。`POEDITOR_API_TOKEN` と `I18N_SYNC_SEED_LANGUAGE`（`ja_JP` / `zh_CN` / `fr_FR` / `ko_KR` のいずれか1つ）を環境変数に設定し、4言語それぞれについて1回ずつ実行してください（`uploadTerms`のレート制限により1回の実行につき1言語のみを扱う設計です）。

```bash
cd apps/app
POEDITOR_API_TOKEN=<token> I18N_SYNC_SEED_LANGUAGE=ja_JP pnpm run i18n:sync:seed
POEDITOR_API_TOKEN=<token> I18N_SYNC_SEED_LANGUAGE=zh_CN pnpm run i18n:sync:seed
POEDITOR_API_TOKEN=<token> I18N_SYNC_SEED_LANGUAGE=fr_FR pnpm run i18n:sync:seed
POEDITOR_API_TOKEN=<token> I18N_SYNC_SEED_LANGUAGE=ko_KR pnpm run i18n:sync:seed
```

この処理は非破壊（`syncTerms: false`）なので、途中で失敗しても再実行して問題ありません。

### 2.4 プロジェクト ID をリポジトリに反映する（後続の作業）

プロジェクトを作成すると、POEditor 上のプロジェクト ID が割り当てられます。このプロジェクト ID は非公開情報ではなく、公開してよい情報です（トークンではないため）。

`apps/app/tools/i18n-sync/sync-config.ts` の `SHARED_POEDITOR_PROJECT_ID` には、現在プレースホルダー値 `'PENDING_SHARED_PROJECT_ID'` が入っています。

プロジェクトの作成後、このプレースホルダーを実際のプロジェクト ID に置き換えるコード変更を行ってください。この置き換えは本ドキュメントの手順書という文書だけでは完結せず、`sync-config.ts` を編集してコミットする作業が別途必要です。

## 3. public join page を有効化する

貢献者向けの参加方法（`docs/i18n-community-translation.md` の「参加方法」）は、GitHub アカウントなしで POEditor プロジェクトに参加できることを前提にしています。これは POEditor プロジェクトの「public join page」機能で実現します（要件1.1: GitHub アカウントを要求せずに参加手段を提示する）。プロジェクトが単一になったことで、この設定も一度だけ行えば済みます。

1. 作成したプロジェクトの設定画面を開きます。
2. 「Public」または「Join」に相当する設定を有効化し、招待メールなしで誰でも参加できる公開参加リンク（public join page の URL）を発行します。
3. 発行された参加リンクを控えます。プロジェクトは1つなので、URL も1つです。
4. 控えた参加リンクを `docs/i18n-community-translation.md` の「参加方法」セクションにある `（参加リンクをここに追記する。...）` の記載箇所に追記してください。これは `docs/i18n-community-translation.md` 自体の編集であり、本タスクの境界外（タスク4.1で作成済みの別ファイル）のため、別のコード変更として行ってください。

参加した利用者は、POEditor アカウント自体は必要です（匿名投稿はできません）が、個別の招待メールを待つ必要はありません（`.kiro/specs/i18n-community-translation/brief.md` の Constraints 節）。

## 4. 取り込みの PR を作る GitHub App を用意する

### 4.1 なぜ必要か

取り込みのワークフロー（`.github/workflows/i18n-sync-pull.yml`）は、POEditor の翻訳を1つの PR にして提案します。ワークフロー既定の `GITHUB_TOKEN` で作った PR は他のワークフローを起動しないため、マージに必要な CI が動きません。そこで、PR を作る専用の GitHub App（publish 用 App）を用意します。

### 4.2 用意する GitHub App

次の権限を持つ GitHub App を1つ作成し、リポジトリにインストールします。

- `contents: write`（取り込み用ブランチの push）
- `pull_requests: write`（PR の作成）

### 4.3 リポジトリに保存するもの

- repository **secret**: `I18N_SYNC_PUBLISH_APP_PRIVATE_KEY` — App の秘密鍵（PEM 形式）
- repository **variable**: `I18N_SYNC_PUBLISH_APP_ID` — App ID（秘密ではない値）

installation token は1時間ほどで失効する値なので、保存しません。ワークフローが実行のたびに [`actions/create-github-app-token`](https://github.com/actions/create-github-app-token) で発行します。人が作り直す作業は要りません。

> 重要: ワークフローに `|| secrets.GITHUB_TOKEN` のようなフォールバックは書きません。秘密鍵の登録が漏れていたときに `GITHUB_TOKEN` へ静かに切り替わると、CI の動かない PR ができ、マージできない理由が分かりにくくなります。発行のステップをその場で失敗させます。

### 4.4 取り込みの PR を確認する

取り込みは毎日1回動き、変更があれば `i18n-sync/structural-review` ブランチから PR を1つ作ります。本文には、変わったキーと件数だけが載ります。訳文の意味、リンク、記号、`{{name}}` のような変数の抜けは、差分を見て確かめてください。

- **問題がなければ**、承認します。通常の PR と同じく、CI を通るとマージされます。
- **訳文に誤りがあれば**、先に POEditor で直してから PR を閉じます。次の実行が、直した内容で PR を作り直します。POEditor を直さずに閉じると、同じ訳文がまた提案されます。
- **`master` と衝突したときは**、PR を閉じます。次の実行が、最新の `master` に POEditor の訳文を重ねて作り直します。`master` 側の訳文を残したいときは、先に POEditor を同じ内容に直してから閉じます。直さずに閉じると、`master` 側の訳文を元に戻す PR ができます。

PR が開いている間、取り込みは何もしません。承認した内容が後から変わることはありませんが、PR を放置すると新しい翻訳も取り込まれません。すぐに作り直したいときは、PR を閉じてからワークフローを手動で実行してください。

## 5. POEditor API トークンを用意する

上記のプロジェクト作成・public join page 有効化とは別に、同期ワークフロー（push/pull）が POEditor API を呼び出すための API トークンが必要です。POEditor のアカウント設定画面から API トークンを発行し、GitHub Actions のリポジトリシークレット `POEDITOR_API_TOKEN` として登録してください（`.kiro/specs/i18n-community-translation/design.md` の Security Considerations、および要件2〜3で参照される同期ワークフローの認証情報）。このトークンもログやコードに平文で出力しないでください。

## 6. この手順の成果物を使う後続タスク

この手順を実行すると、以下が用意された状態になります。

- POEditor 上の1プロジェクトと、その public join page の URL
- `apps/app/tools/i18n-sync/sync-config.ts` の `SHARED_POEDITOR_PROJECT_ID` プレースホルダー値を置き換えるためのプロジェクト ID
- GitHub App（publish 用）とその private key、App ID
- POEditor API トークン（`POEDITOR_API_TOKEN` として登録予定）

これらは以下の後続タスクが直接使う前提です。

- タスク5.1（push ワークフローの配線）・5.2（pull ワークフローの配線、GitHub 操作の実装）・5.3（pull ワークフローの GitHub 認証を runtime 発行 token 方式へ移行）は、上記のシークレット（`POEDITOR_API_TOKEN`、および App の private key / App ID）と、置き換え済みのプロジェクト ID を前提に配線します。
- タスク6.1（push 経路の実環境確認）・6.2（pull 経路の実環境確認）は、実際の POEditor プロジェクト（本番用のプロジェクト、または OSS プラン承認前であればテスト用の POEditor プロジェクト）に対して動作確認を行うために、この手順で用意した環境を使います。

OSS プラン承認前にタスク6.1・6.2を進める場合は、本ドキュメント冒頭の「この手順が満たすべき条件」に従い、本番のプロジェクトではなくテスト用のプロジェクトを使ってください。
