# Requirements Document

## Project Description (Input)

### 誰が困っているか

GROWI をホスティングして提供する運用者（GROWI.cloud など）。顧客が GROWI の管理画面で自分のストレージ（owned の S3 など）を設定する形で提供しつつ、ファイル配信方式（中継／リダイレクト）だけは運用者側で決めたい。

### 今の状態

- ファイル配信方式の設定（`aws:referenceFileWithRelayMode`・`gcs:referenceFileWithRelayMode`・`azure:referenceFileWithRelayMode`）は、各ストレージの env-only グループ（`env:useOnlyEnvVars:aws` / `gcs` / `azure`）に含まれている。v8.0.2（PR #11771）で gcs に加え、v8.0.8（PR #12074）で aws・azure も同じ形にそろえた。
- そのため配信方式を環境変数で固定しようとすると、バケット名や認証情報も環境変数だけで決まり、管理画面で入力できなくなる。owned のストレージでは配信方式だけを固定する方法がない。
- 逆に、ストレージの接続設定を固定している運用者では、配信方式も巻き込まれて固定される。GROWI.cloud では、hosted の GCS のアプリの DB に保存されていた「中継」が、v8.0.2 以降は使われず、リダイレクトに切り替わった。

### 何を変えるか

- ファイル配信方式だけを環境変数で固定するフラグを 1 本新しく作る（名前の例: `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE`）。対象は aws・gcs・azure の `referenceFileWithRelayMode` の 3 キー。配信方式を中継にしたい理由は利用者側のネットワークやセキュリティの事情で、ストレージの種類と関係がないため、フラグはストレージごとに分けない。
- 配信方式の値を決める環境変数は、今のままストレージごとに使う（`GCS_REFERENCE_FILE_WITH_RELAY_MODE` / `S3_REFERENCE_FILE_WITH_RELAY_MODE` / `AZURE_REFERENCE_FILE_WITH_RELAY_MODE`）。すでに公開している設定で、1 本にまとめると既存の設定と DB の値の移行が要るため。
- 既存の aws・gcs・azure の env-only グループから `referenceFileWithRelayMode` を外す。ストレージのフラグだけを立てている利用者では、配信方式は v8.0.1 までと同じく DB の値で決まる動きに戻る。この動きの変化はリリースノートと `docs/storage-env-only.md` に書く。
- 新しいフラグが立っているとき、管理画面の配信方式の選択は操作できないようにし、設定更新 API は配信方式の変更を断る（ストレージの接続設定は、そのストレージのフラグに従って今までどおり扱う）。

### 対象外

GROWI.cloud 側の対応（app 詳細画面で配信方式を選べるようにすること、brigade が新しいフラグと値の環境変数を渡すこと）は、この spec では扱わない。

### 関連

- `docs/storage-env-only.md`
- `apps/app/src/server/service/config-manager/config-definition.ts`（`ENV_ONLY_GROUPS`）
- `apps/app/src/server/routes/apiv3/app-settings/file-upload-setting.ts`
- `apps/app/src/client/components/Admin/App/GcsSetting.tsx` / `AwsSetting.tsx` / `AzureSetting.tsx`
- PR #11771（v8.0.2）、PR #12074（v8.0.8）

## Introduction

GROWI の添付ファイルの配信方式（中継／リダイレクト）を、ストレージの接続設定（バケット名・認証情報など）とは別に、環境変数だけで固定できるようにする。運用者は、顧客に管理画面で自分のストレージを設定させたまま、配信方式だけを運用者側で決められるようになる。

用語:

- **配信方式**: 添付ファイルを利用者に届ける方法。「中継」は GROWI のサーバーがストレージから読んだファイルをそのまま利用者へ送る方式、「リダイレクト」は GROWI が権限を確かめたあと、ストレージの署名付き URL へ転送する方式。対象のストレージは AWS S3・GCS・Azure の 3 つ。
- **配信方式固定フラグ**: この spec で新しく作る環境変数。有効にすると、3 つのストレージの配信方式を環境変数だけで決める。
- **ストレージ固定フラグ**: 既存の `AWS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS`・`GCS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS`・`AZURE_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS`。有効にすると、そのストレージの接続設定を環境変数だけで決める。
- **配信方式の環境変数**: 既存の `S3_REFERENCE_FILE_WITH_RELAY_MODE`・`GCS_REFERENCE_FILE_WITH_RELAY_MODE`・`AZURE_REFERENCE_FILE_WITH_RELAY_MODE`。
- **既定値**: 配信方式の環境変数が未設定のときの値。3 つのストレージともリダイレクト。

## Boundary Context

- **In scope**: 配信方式固定フラグの追加、ストレージ固定フラグの対象から配信方式を外すこと、それに合わせた管理画面のファイルアップロード設定と設定更新 API の動き、`docs/storage-env-only.md` とリリースノートへの記載。
- **Out of scope**:
    - GROWI.cloud の app 詳細画面で配信方式を選べるようにすること、brigade が配信方式固定フラグと配信方式の環境変数を渡すこと。
    - DB に保存されている配信方式の値の移行。
    - 署名付き URL の有効期間（`*:lifetimeSecForTemporaryUrl`）の扱い。今までどおりストレージ固定フラグの対象に残す。
    - ローカルと GridFS のストレージ。リダイレクトの仕組みがないため対象外。
    - 配信方式の環境変数を 1 本にまとめること。
- **Adjacent expectations**:
    - ストレージ固定フラグだけを有効にしている運用者（GROWI.cloud を含む）では、このリリースを入れた時点で配信方式が DB の値で決まる動きに戻る。DB に「中継」が保存されているアプリは中継に戻り、管理者は管理画面で配信方式を変えられるようになる。配信方式を運用者側で決めたい場合は、このリリースを入れるのと同時に配信方式固定フラグを有効にすることを、運用者に期待する。
    - GROWI.cloud は、配信方式固定フラグを有効にしたうえで、app 詳細画面で選ばれた値を、使っているストレージの配信方式の環境変数として渡すことを想定している。フラグを有効にすると「GROWI.cloud の管理画面から変更できる」と顧客に案内されるので（Requirement 3.5）、app 詳細画面で選べるようになるのに合わせてフラグを有効にすることを期待する。

## Requirements

### Requirement 1: 配信方式固定フラグ

**Objective:** As a GROWI の運用者, I want 配信方式だけを環境変数で固定する 1 本のフラグ, so that ストレージの種類に関係なく、管理者に変えさせずに配信方式を決められる

#### Acceptance Criteria

1. The GROWI サーバー shall AWS S3・GCS・Azure の 3 つのストレージの配信方式をまとめて対象にする、配信方式固定フラグを 1 つ受け付ける。
2. While 配信方式固定フラグが有効, the GROWI サーバー shall 各ストレージの配信方式を、そのストレージの配信方式の環境変数の値だけで決め、未設定なら既定値（リダイレクト）を使い、DB に保存された値を使わない。
3. While 配信方式固定フラグが無効または未設定, the GROWI サーバー shall 各ストレージの配信方式を、DB に保存された値があればその値で、なければ配信方式の環境変数の値で、それも未設定なら既定値で決める。
4. The GROWI サーバー shall 配信方式固定フラグが未設定のとき、無効として扱う。
5. When 配信方式固定フラグを有効から無効に戻して GROWI を起動した, the GROWI サーバー shall フラグを有効にする前から DB に保存されていた配信方式の値で動く。

### Requirement 2: ストレージの接続設定の固定から配信方式を切り離す

**Objective:** As a GROWI の運用者, I want ストレージ固定フラグと配信方式固定フラグを独立に使えること, so that 接続設定と配信方式を、それぞれ管理画面と環境変数のどちらで決めるかを別々に選べる

#### Acceptance Criteria

1. While あるストレージのストレージ固定フラグが有効で、配信方式固定フラグが無効, the GROWI サーバー shall そのストレージの配信方式を Requirement 1.3 のとおり DB の値を優先して決める。
2. While あるストレージのストレージ固定フラグが有効, the GROWI サーバー shall そのストレージの配信方式以外の設定（バケット名、認証情報、署名付き URL の有効期間など、今までストレージ固定フラグの対象だったもの）を、配信方式固定フラグの状態に関係なく、今までどおり環境変数だけで決める。
3. While 配信方式固定フラグが有効で、あるストレージのストレージ固定フラグが無効, the GROWI サーバー shall そのストレージの配信方式以外の設定を、今までどおり DB の値を優先して決める。

### Requirement 3: 管理画面のファイルアップロード設定

**Objective:** As a GROWI の管理者, I want 配信方式が固定されているかどうかが管理画面で分かること, so that 変えられない設定を変えようとして迷わない

#### Acceptance Criteria

1. While 配信方式固定フラグが有効, the ファイルアップロード設定画面 shall AWS S3・GCS・Azure の配信方式の選択を操作できない状態で表示し、実際に使われている配信方式を選択中の値として示す。
2. While 配信方式固定フラグが有効で、GROWI が GROWI.cloud 以外で動いている, the ファイルアップロード設定画面 shall 配信方式が環境変数で固定されていることを、その環境変数の名前とともに示す。
3. While 配信方式固定フラグが無効, the ファイルアップロード設定画面 shall 配信方式の選択を、そのストレージのストレージ固定フラグの状態に関係なく操作できる状態で表示する。
4. While 配信方式固定フラグが有効で、選択中のストレージのストレージ固定フラグが無効, the ファイルアップロード設定画面 shall そのストレージの接続設定（バケット名、認証情報など）を、今までどおり編集できる状態で表示する。
5. While 配信方式固定フラグが有効で、GROWI が GROWI.cloud で動いている, the ファイルアップロード設定画面 shall 環境変数の名前を出さずに、ファイルの配信方法を GROWI.cloud の管理画面から変更できることを示す。

### Requirement 4: 設定の保存

**Objective:** As a GROWI の運用者, I want 配信方式が固定されているときは、管理者の保存操作で DB の配信方式の値が変わらないこと, so that 固定を解除したときに以前の選択が残り、固定中に保存した値が後で効いてしまうこともない

#### Acceptance Criteria

1. While 配信方式固定フラグが有効, when 管理者がファイルアップロード設定を保存した, the 設定更新 API shall どのストレージの配信方式も DB に書かず、DB に保存済みの配信方式の値を変えない。
2. While 配信方式固定フラグが有効, when 配信方式の値を含まない保存のリクエストが届いた, the 設定更新 API shall 配信方式以外の設定を、そのストレージのストレージ固定フラグに従って今までどおり保存する。
3. If 配信方式固定フラグが有効なときに保存のリクエストに配信方式の値が含まれていた, the 設定更新 API shall 配信方式が環境変数で固定されていて変更できないことを示すエラーを返し、ほかの設定も含めて何も保存しない。
4. While 配信方式固定フラグが無効, when 配信方式の値を含む保存のリクエストが届いた, the 設定更新 API shall 選択中のストレージの配信方式を、そのストレージのストレージ固定フラグの状態に関係なく DB に保存する。
5. When 設定の保存に成功した, the 設定更新 API shall 実際に使われる配信方式（Requirement 1 と 2 で決まる値）を応答に含める。
6. When 管理者が配信方式を変えずにファイルアップロード設定を保存した, the ファイルアップロード設定画面 shall 配信方式を保存のリクエストに含めず、DB に保存済みの配信方式の値（保存されていないことを含む）を変えない。

### Requirement 5: ドキュメントとリリースノート

**Objective:** As a GROWI の運用者, I want 新しいフラグと動きの変化が文書で分かること, so that アップグレードの前に影響を判断し、必要な環境変数を設定できる

#### Acceptance Criteria

1. The ストレージの環境変数のドキュメント（`docs/storage-env-only.md`） shall 配信方式固定フラグの名前、対象の 3 つの設定、値を決める配信方式の環境変数、既定値（リダイレクト）、ストレージ固定フラグとは独立に効くことを記載する。
2. The ストレージの環境変数のドキュメント shall ストレージ固定フラグの対象に配信方式が含まれないことを記載する。
3. The このリリースのリリースノート shall ストレージ固定フラグだけを有効にしている環境では、配信方式が DB の値で決まる動きに戻ること、DB に「中継」が保存されているアプリは中継に戻ること、配信方式を固定したい場合は配信方式固定フラグを有効にすることを記載する。
