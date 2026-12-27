# Design Document: storage-relay-mode-lock

## Overview

**Purpose**: 添付ファイルの配信方式（中継／リダイレクト）を、ストレージの接続設定とは別に、環境変数だけで固定できるようにする。

**Users**: GROWI をホスティングして提供する運用者（GROWI.cloud など）が、顧客に管理画面で自分のストレージを設定させたまま、配信方式だけを運用者側で決めるために使う。

**Impact**: 既存の env-only の仕組み（`ENV_ONLY_GROUPS`）に「配信方式」のグループを 1 つ足し、aws・gcs・azure の各グループから配信方式のキーを外す。設定更新 API は、配信方式の書き込みを接続設定の書き込みから分ける。ストレージ固定フラグだけを有効にしている環境では、配信方式の決まり方が v8.0.1 までと同じ（DB の値を優先）に戻る。

### Goals

- 配信方式固定フラグ 1 本で、3 つのストレージの配信方式を環境変数だけで決められる（1.1〜1.5）。
- ストレージ固定フラグと配信方式固定フラグが、互いに影響せずに効く（2.1〜2.3、3.3、3.4、4.4）。
- 固定中は管理画面で変えられず、その理由か変更できる場所が示され、保存しても DB の値が変わらない（3.1、3.2、3.5、4.1〜4.3）。

### Non-Goals

- GROWI.cloud の app 詳細画面、brigade の変更、DB の値の移行。
- 署名付き URL の有効期間の扱いの変更（ストレージ固定フラグの対象に残す）。
- 配信方式の環境変数を 1 本にまとめること。

## Boundary Commitments

### This Spec Owns

- 配信方式固定フラグ（設定キー `env:useOnlyEnvVars:app:fileUploadRelayMode`、環境変数 `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE`）の定義と、その対象の 3 キー。
- aws・gcs・azure の env-only グループの対象から、配信方式のキーを外すこと。
- 設定更新 API（PUT `/_api/v3/app-settings/file-upload-setting`）で、配信方式を DB に書くかどうかの判断。
- 設定取得 API（GET `/_api/v3/app-settings/`）の応答に配信方式固定フラグを足すこと。
- 管理画面のファイルアップロード設定で、配信方式のドロップダウンを操作可能にするかどうかと、固定中の注意書き。
- `docs/storage-env-only.md` の記載と、リリースノートに載せる文面。

### Out of Boundary

- 配信方式の値の使い方（`service/file-uploader/*` の `determineResponseMode()`）。今までどおり `getConfig()` を読むだけで、変更しない。
- 設定の解決そのもの（`config-manager.ts` の `shouldUseEnvOnly`）。グループの定義を読む既存の仕組みをそのまま使う。
- ストレージの接続設定の保存処理の中身（必須項目の検証、秘密情報の扱い）。配信方式のキーを取り除く以外は変えない。
- GROWI.cloud 側（app 詳細画面、brigade、DB の値の移行）。

### Allowed Dependencies

- `config-manager` の `getConfig()` / `updateConfigs()` と、`ENV_ONLY_GROUPS` の既存の解決の仕組み。
- 既存の i18n キー `admin:app_setting.fixed_by_env_var` と、GROWI.cloud 用に足す `admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud`。
- 管理画面の既存のデータの流れ（GET → `useFileUploadSettings` → `FileUploadSetting` → 各ストレージの設定コンポーネント）。

### Revalidation Triggers

- 環境変数名 `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE` を変えたとき: GROWI.cloud の brigade が同じ名前で設定する前提なので、brigade 側を見直す。
- 配信方式の環境変数（`S3_/GCS_/AZURE_REFERENCE_FILE_WITH_RELAY_MODE`）の名前や既定値を変えたとき: 同上。
- ストレージ固定フラグの対象に配信方式を戻したとき: 本 spec の Requirement 2 が成り立たなくなる。
- GET の応答のフィールド名 `useOnlyEnvVarsForRelayMode` を変えたとき: 管理画面の `useFileUploadSettings` を見直す。

## Architecture

### Existing Architecture Analysis

- 設定の解決は `ConfigManager.getConfig()` が受け持つ。キーが `ENV_ONLY_GROUPS` のどれかのグループに入っていて、その制御キーが環境変数で `true` なら環境変数の値だけを返し、そうでなければ DB の値、なければ環境変数の値を返す。キーからグループへの対応は 1 対 1（`keyToGroupMap`）。
- 設定更新 API は、選択中のストレージのストレージ固定フラグが有効なら `app:fileUploadType` だけを保存し、無効なら配信方式を含むそのストレージの設定をまとめて保存する。配信方式の保存はストレージ固定フラグに縛られている。
- 管理画面は、GET の応答のストレージ固定フラグ（`awsUseOnlyEnvVars` など）で、配信方式のドロップダウンと接続設定の入力欄の両方を操作不可にしている。

### Architecture Pattern & Boundary Map

既存の env-only の仕組みを広げる（gap 分析の Option C）。設定の解決はグループを 1 つ足すだけで済ませ、設定更新 API では配信方式の書き込みを、ストレージの種類とキーの対応表から 1 か所で行う。

```mermaid
graph TB
    subgraph Config
        Def[config definition ENV_ONLY_GROUPS]
        CM[ConfigManager getConfig]
    end
    subgraph API
        Put[PUT file upload setting]
        Get[GET app settings]
    end
    subgraph AdminUI
        Hook[useFileUploadSettings]
        Form[FileUploadSetting]
        Method[FileDeliveryMethodField]
        Storage[Aws Gcs Azure Setting]
    end
    Uploader[file uploader determineResponseMode]

    Def --> CM
    CM --> Uploader
    CM --> Put
    CM --> Get
    Get --> Hook
    Hook --> Form
    Form --> Method
    Form --> Storage
    Form --> Put
```

- 配信方式固定フラグも、ストレージ固定フラグも、同じ `ENV_ONLY_GROUPS` の仕組みで解決する。2 本のフラグは別々のグループの制御キーなので、互いに影響しない（2.1〜2.3）。
- `Uploader` は変更しない。
- 管理画面でも、配信方式を接続設定から分ける。配信方式の欄はストレージごとの設定コンポーネントの外に 1 つだけ置き、接続設定のコンポーネントは配信方式を知らない。固定の理由を示す注意書きは、それぞれが固定する欄のそばに出る。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React（既存の管理画面） | ドロップダウンの操作可否と注意書き | 新しいライブラリなし |
| Backend | Express（既存の apiv3 ルート） | 配信方式を DB に書くかどうかの判断 | |
| Config | 既存の `ConfigManager` / `ENV_ONLY_GROUPS` | 配信方式固定フラグの解決 | 解決の仕組みは変更しない |

## File Structure Plan

### New Files

- `apps/app/src/client/components/Admin/App/FileDeliveryMethodField.tsx` — 配信方式の欄。選択、説明、固定中の注意書きを受け持つ。どのストレージのものかは知らない。
- `apps/app/src/client/components/Admin/App/relay-mode-field-names.ts` — ストレージの種類から、配信方式のフォーム項目名を引く対応表。欄の表示と保存の両方が使う。
- `FileDeliveryMethodField.spec.tsx`、`FileUploadSetting.delivery-method.spec.tsx`（フォーム全体での表示と、保存で送る内容）、`apps/app/src/server/routes/apiv3/app-settings/relay-mode-lock-setting.integ.ts`。

### Modified Files

- `apps/app/src/server/service/config-manager/config-definition.ts` — 制御キー `env:useOnlyEnvVars:app:fileUploadRelayMode` を `CONFIG_KEYS` と `CONFIG_DEFINITIONS` に足し、3 キーを対象とするグループを `ENV_ONLY_GROUPS` に足す。aws・gcs・azure のグループから `*:referenceFileWithRelayMode` を外す（コメントで #11771 の経緯を書いていればそれも直す）。
- `apps/app/src/server/routes/apiv3/app-settings/file-upload-setting.ts` — 各ストレージの保存処理から配信方式のキーを外し、配信方式の書き込みを対応表から 1 か所で行う。
- `apps/app/src/server/routes/apiv3/app-settings/index.ts` — GET の応答に `useOnlyEnvVarsForRelayMode` を足し、OpenAPI の `AppSettingParams` に同じフィールドを足す。
- `apps/app/src/interfaces/res/admin/app-settings.ts` — 応答の型に `useOnlyEnvVarsForRelayMode: boolean` を足す。
- `apps/app/src/client/components/Admin/App/FileUploadSetting.types.ts` — フォームのデータ型に `relayModeUseOnlyEnvVars: boolean` を足す。
- `apps/app/src/client/components/Admin/App/useFileUploadSettings.ts` — GET の応答から `relayModeUseOnlyEnvVars` を入れる。配信方式は、変えたとき（`dirtyFields`）だけ送る。
- `apps/app/src/client/components/Admin/App/FileUploadSetting.tsx` — 選択中のストレージに配信方式があれば `FileDeliveryMethodField` を 1 つ置く。
- `apps/app/src/client/components/Admin/App/AwsSetting.tsx` / `GcsSetting.tsx` / `AzureSetting.tsx` — 配信方式の欄を取り除き、接続設定だけにする。
- `apps/app/public/static/locales/{en_US,ja_JP,fr_FR,ko_KR,zh_CN}/admin.json` — `app_setting` に `file_delivery_method_note_for_the_only_env_option_cloud` を足す。
- `docs/storage-env-only.md` — 各ストレージのフラグの対象から配信方式の環境変数を外し、配信方式固定フラグの節と、動きの変化の注意を足す。
- 既存テスト（Testing Strategy を参照）: `config-definition.spec.ts`、`config-manager.spec.ts`、`storage-env-only.spec.ts`、`env-only-storage.spec.ts`、`StorageSettings.spec.tsx`（接続設定だけを確かめる）、`GcsSetting.spec.tsx`（配信方式だけのテストだったので削除）、`useFileUploadSettings.env-only.spec.tsx`。

## System Flows

設定更新 API で、配信方式を DB に書くかどうかの判断:

```mermaid
flowchart TD
    Start[PUT file upload setting] --> Lock{relay mode locked and relay value in request}
    Lock -- yes --> Refuse[409 and save nothing]
    Lock -- no --> Storage{selected storage locked}
    Storage -- yes --> TypeOnly[save fileUploadType only]
    Storage -- no --> Conn[save connection settings without relay mode]
    TypeOnly --> Field{selected storage has relay mode and request has its value}
    Conn --> Field
    Field -- no --> Resp[respond with resolved settings]
    Field -- yes --> Write[write relay mode of selected storage]
    Write --> Resp
```

- リクエストの検証や保存より前に、固定中の配信方式の変更を断るので、断ったときは何も保存されていない。
- 接続設定の保存に失敗したら、今までどおりその時点でエラーを返し、配信方式は書かない。
- ローカルと GridFS には配信方式が無い。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 配信方式固定フラグを 1 つ受け付ける | ConfigDefinition | `env:useOnlyEnvVars:app:fileUploadRelayMode` | — |
| 1.2 | 固定中は環境変数（なければ既定値）だけ | ConfigDefinition, ConfigManager（既存） | `ENV_ONLY_GROUPS` | — |
| 1.3 | 固定していなければ DB 優先 | ConfigManager（既存） | `getConfig()` | — |
| 1.4 | 未設定は無効 | ConfigDefinition | `defaultValue: false` | — |
| 1.5 | 固定を外すと DB の値に戻る | ConfigManager（既存）, FileUploadSettingRoute | 4.1 で DB を書かない | 保存フロー |
| 2.1 | ストレージ固定でも配信方式は DB 優先 | ConfigDefinition | 各ストレージのグループから外す | — |
| 2.2 | ストレージ固定は接続設定を今までどおり固定 | ConfigDefinition | 各ストレージのグループ | — |
| 2.3 | 配信方式固定でも接続設定は DB 優先 | ConfigDefinition | 別グループ | — |
| 3.1 | 固定中はドロップダウン操作不可・実際の値を表示 | FileDeliveryMethodField, SettingsAppSettingsRoute | `useOnlyEnvVarsForRelayMode`, `relayModeUseOnlyEnvVars` | — |
| 3.2 | 固定中の注意書き（GROWI.cloud 以外） | FileDeliveryMethodField | `fixed_by_env_var` | — |
| 3.3 | 固定していなければ操作可能 | FileDeliveryMethodField | `relayModeUseOnlyEnvVars` | — |
| 3.4 | 接続設定は今までどおり編集可能 | StorageSettingComponents | `*UseOnlyEnvVars`（既存） | — |
| 3.5 | 固定中の注意書き（GROWI.cloud） | FileDeliveryMethodField | `file_delivery_method_note_for_the_only_env_option_cloud` | — |
| 4.1 | 固定中は DB に書かない | FileUploadSettingRoute | 保存フロー | 保存フロー |
| 4.2 | 接続設定は今までどおり保存 | FileUploadSettingRoute | 保存フロー | 保存フロー |
| 4.3 | 送られたら断り、何も保存しない | FileUploadSettingRoute | 409 `config_locked_by_env_vars` | 保存フロー |
| 4.4 | 固定していなければストレージ固定に関係なく保存 | FileUploadSettingRoute | `RELAY_MODE_FIELDS` | 保存フロー |
| 4.5 | 応答は実際の値 | FileUploadSettingRoute（既存の応答） | `getConfig()` で読み直す | 保存フロー |
| 4.6 | 変えていない配信方式は送らない | UseFileUploadSettings | `RELAY_MODE_FIELD_NAMES`, `dirtyFields` | — |
| 5.1 | ドキュメントに新フラグ | Docs | `docs/storage-env-only.md` | — |
| 5.2 | ストレージ固定の対象に配信方式を含めない | Docs | `docs/storage-env-only.md` | — |
| 5.3 | リリースノートに動きの変化 | ReleaseNote | PR 本文の「Release note」節 | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| ConfigDefinition | Config | 配信方式固定フラグとグループの定義 | 1.1, 1.2, 1.4, 2.1〜2.3 | ConfigManager（P0） | State |
| FileUploadSettingRoute | API | 配信方式を書くかどうかの判断 | 1.5, 4.1〜4.5 | ConfigManager（P0） | API |
| SettingsAppSettingsRoute | API | 配信方式固定フラグを返す | 3.1, 3.3 | ConfigManager（P0） | API |
| FileDeliveryMethodField | Admin UI | 配信方式の選択と、固定中の注意書き | 3.1, 3.2, 3.3, 3.5 | i18n（P0） | State |
| UseFileUploadSettings | Admin UI | フラグをフォームに渡し、変えた配信方式だけを送る | 3.1, 4.6 | GET / PUT（P0） | State |
| StorageSettingComponents | Admin UI | 接続設定だけを扱う | 3.4 | — | — |
| Docs / ReleaseNote | Docs | 新フラグと動きの変化の記載 | 5.1〜5.3 | — | — |

### Config

#### ConfigDefinition（`config-definition.ts`）

| Field | Detail |
|-------|--------|
| Intent | 配信方式固定フラグを定義し、配信方式の 3 キーをそのグループへ移す |
| Requirements | 1.1, 1.2, 1.4, 2.1, 2.2, 2.3 |

**Responsibilities & Constraints**

- `CONFIG_KEYS` に `'env:useOnlyEnvVars:app:fileUploadRelayMode'` を足す（既存の `env:useOnlyEnvVars:app:fileUploadType` の隣）。
- `CONFIG_DEFINITIONS` に次を足す。

```typescript
'env:useOnlyEnvVars:app:fileUploadRelayMode': defineConfig<boolean>({
  envVarName: 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE',
  defaultValue: false,
}),
```

- `ENV_ONLY_GROUPS` に次のグループを足し、aws・gcs・azure のグループの `targetKeys` から同じ 3 キーを外す。`*:lifetimeSecForTemporaryUrl` はストレージのグループに残す。

```typescript
{
  controlKey: 'env:useOnlyEnvVars:app:fileUploadRelayMode',
  targetKeys: [
    'aws:referenceFileWithRelayMode',
    'gcs:referenceFileWithRelayMode',
    'azure:referenceFileWithRelayMode',
  ],
},
```

- 不変条件: 1 つのキーは 1 つのグループにだけ属する（`keyToGroupMap` の前提）。配信方式の 3 キーは新グループにだけ属する。

**Implementation Notes**

- 環境変数名は、既存の `FILE_UPLOAD_USES_ONLY_ENV_VAR_FOR_FILE_UPLOAD_TYPE` と同じ `FILE_UPLOAD_` で始め、対象が 3 つの環境変数なので `VARS`（複数形）にする（ストレージ側の `*_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS` と同じ）。

### API

#### FileUploadSettingRoute（`file-upload-setting.ts` の PUT）

| Field | Detail |
|-------|--------|
| Intent | 接続設定の保存と配信方式の保存を、それぞれのフラグで別々に判断する |
| Requirements | 1.5, 4.1, 4.2, 4.3, 4.4, 4.5 |

**Responsibilities & Constraints**

- aws・gcs・azure の保存処理の `updateConfigs` から `*:referenceFileWithRelayMode` を外す。それ以外（`isEnvOnlyStorage` の判断、必須項目の検証、秘密情報の扱い）は変えない。
- 接続設定の保存が終わったあと、ストレージの種類と配信方式のキー・リクエストのフィールド名の対応表で、配信方式を 1 か所で書く。

```typescript
// An array looked up by strict equality: `fileUploadType` comes from the untyped
// request body, so indexing a keyed record would need a cast.
const RELAY_MODE_FIELDS = [
  { storage: 'aws', configKey: 'aws:referenceFileWithRelayMode', bodyKey: 's3ReferenceFileWithRelayMode' },
  { storage: 'gcs', configKey: 'gcs:referenceFileWithRelayMode', bodyKey: 'gcsReferenceFileWithRelayMode' },
  { storage: 'azure', configKey: 'azure:referenceFileWithRelayMode', bodyKey: 'azureReferenceFileWithRelayMode' },
] as const;
```

- 書く条件: 選択中のストレージが `RELAY_MODE_FIELDS` にあり、リクエストの該当フィールドに値がある（`null` でも `undefined` でもない。リクエストの検証は `null` を通すため、両方を除く）。
- 配信方式固定フラグが有効なときに、3 つのどれかの配信方式の値がリクエストにあれば、409 `config_locked_by_env_vars` を返して何も保存しない（4.3）。`addActivity` のあと、検証の前に置くミドルウェアで断る（監査に残り、本文は検証も保存もされない）。`index.ts` の `refuseAllowedHostsWhilePinnedByEnvVars` と同じ形。DB の既存の値は残る（1.5、4.1）。
- 応答は今までどおり `getConfig()` で読み直した値を返す（4.5）。

**Contracts**: API [x]

##### API Contract

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| PUT | `/_api/v3/app-settings/file-upload-setting` | 変更なし（`*ReferenceFileWithRelayMode` を含む既存のフィールド） | 変更なし（`responseParams`） | `update-fileUploadType-failed`（変更なし）、409 `config_locked_by_env_vars` |

**Implementation Notes**

- 今までは、リクエストに配信方式が無くても `undefined` で上書きしていた。分けて書くときは、値が無ければ書かない。管理画面は、管理者が変えたときだけ値を送る（4.6）。
- 配信方式は、接続設定とは別に `updateConfig()` で書く。接続設定の保存に失敗したら、その時点で今までどおりエラーを返すので、配信方式だけが書かれることはない。

#### SettingsAppSettingsRoute（`index.ts` の GET）

| Field | Detail |
|-------|--------|
| Intent | 管理画面に配信方式固定フラグの状態を渡す |
| Requirements | 3.1, 3.3 |

- 応答の `appSettingsParams` に `useOnlyEnvVarsForRelayMode: configManager.getConfig('env:useOnlyEnvVars:app:fileUploadRelayMode')` を足す。既存の `useOnlyEnvVarForFileUploadType` の近くに置く。
- OpenAPI の `AppSettingParams` に `useOnlyEnvVarsForRelayMode`（`type: boolean`）を足す。
- `interfaces/res/admin/app-settings.ts` の型に `useOnlyEnvVarsForRelayMode: boolean` を足す。
- 配信方式の値（`s3ReferenceFileWithRelayMode` など）は今までどおり `getConfig()` の値を返すので、固定中は環境変数の値（実際に使われる値）になる（3.1）。

### Admin UI

#### FileDeliveryMethodField（新規）

| Field | Detail |
|-------|--------|
| Intent | 配信方式を選ぶ欄。固定中は選べなくし、その理由（GROWI.cloud では変更できる場所）を示す |
| Requirements | 3.1, 3.2, 3.3, 3.5 |

```typescript
type FileDeliveryMethodFieldProps = {
  readonly isRelayMode: boolean;
  readonly onChange: (isRelayMode: boolean) => void;
  readonly isFixedByEnvVar: boolean;
  readonly isCloud: boolean;
};
```

- 注意書きは欄の中に出す。行の見出し「ファイルの配信方法」が対象を示すので、注意書きの文に対象を足す必要がない。
    - GROWI.cloud 以外: `t('admin:app_setting.fixed_by_env_var', { envKey: 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE', envVar: 'true' })`。
    - GROWI.cloud: `t('admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud')`。日本語は「ファイルの配信方法は GROWI.cloud の管理画面から変更できます」。HTML を差し込まずに表示する。
- `FileUploadSetting.tsx` が、`RELAY_MODE_FIELD_NAMES` で選択中のストレージの項目名を引き、接続設定のコンポーネントの前に 1 つ置く。

#### UseFileUploadSettings（`useFileUploadSettings.ts`）

| Field | Detail |
|-------|--------|
| Intent | 配信方式固定フラグをフォームのデータに入れ、変えた配信方式だけを保存のリクエストに含める |
| Requirements | 3.1, 4.6 |

- GET の `useOnlyEnvVarsForRelayMode` を `relayModeUseOnlyEnvVars` として持つ。応答に無ければ無効として扱う。
- 配信方式は `dirtyFields` にあるときだけ送る（秘密情報の項目と同じ扱い）。触っていない値を送ると、環境変数から来ている値が DB に保存され、以後は環境変数を変えても効かなくなる。

#### StorageSettingComponents（`AwsSetting.tsx` / `GcsSetting.tsx` / `AzureSetting.tsx`）

- 接続設定だけを扱う。入力欄の `readOnly` とストレージ固定フラグの注意書きは、今までどおり `*UseOnlyEnvVars` で決める（3.4）。

## Data Models

DB のスキーマは変えない。配信方式の値は今までどおり `configs` コレクションの `aws:referenceFileWithRelayMode` などのキーに保存される。固定中は書かれず、既存の値が残る。

## Error Handling

- 配信方式固定中に配信方式の値が送られたら、409 `config_locked_by_env_vars` を返す（4.3）。画面を開いたあとにフラグが有効になった場合も、保存されていない変更が成功と表示されることはない。
- 接続設定の保存エラーは今までどおり `update-fileUploadType-failed` を返す。

## Migration & Rollout

- DB の移行はしない。
- **GROWI.cloud でフラグを有効にする時期**: 有効にすると、顧客に「GROWI.cloud の管理画面から変更できます」と案内される。app 詳細画面で配信方式を選べるようになる前に有効にすると、案内が事実と違ってしまうので、画面の提供に合わせて有効にする。
- **動きの変化**: ストレージ固定フラグだけを有効にしている環境では、このリリースを入れると配信方式が DB の値で決まる動きに戻る。DB に「中継」が保存されていれば中継になり、管理者が管理画面で配信方式を変えられるようになる。配信方式を固定したい運用者は、同時に `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE=true` を設定する。
- **リリースノート（5.3）**: GROWI のリリースノートは PR のタイトルから作られるため、PR 本文に「Release note」節を設け、上の動きの変化を英語で書く。リリース担当はこれをリリースの説明に転記する。`docs/storage-env-only.md` にも同じ注意を書く（5.1、5.2）。文面は次のとおり。

```markdown
## Release note

**Behavior change for deployments that fix storage settings with environment variables**

`AWS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS`, `GCS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS` and `AZURE_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS` no longer fix the file delivery method (redirect or relay). If you enable only these flags, a delivery method stored in the database takes effect again after the upgrade: a provider for which relay is stored goes back to relaying files. Likewise, if the environment variable selects relay but redirect is stored, browsers are redirected to signed URLs of the storage. Administrators can also change the method in the admin form.

To keep the delivery method fixed by `S3_REFERENCE_FILE_WITH_RELAY_MODE`, `GCS_REFERENCE_FILE_WITH_RELAY_MODE` or `AZURE_REFERENCE_FILE_WITH_RELAY_MODE`, set the new flag `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE=true` when you upgrade. This one flag covers all three providers. See `docs/storage-env-only.md`.
```

## Testing Strategy

### Unit Tests

- `config-definition.spec.ts`: 新しい制御キーが `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE`・既定値 `false` で定義されていること（1.1、1.4）。新グループの対象が配信方式の 3 キーであること、aws・gcs・azure のグループに配信方式が含まれないこと（2.1）。今ある「gcs のグループに配信方式が含まれる」回帰テストは、意図した変更として期待を反対にする。
- `storage-env-only.spec.ts`（実際の ConfigLoader / ConfigManager を使う既存のテスト）:
    - 配信方式固定フラグ有効で、DB に値があっても環境変数の値、環境変数が無ければリダイレクトになる（1.2）。
    - 配信方式固定フラグ無効で、ストレージ固定フラグ有効でも DB の値になる（1.3、2.1）。
    - フラグを有効から無効に戻すと、DB の値になる（1.5）。
    - ストレージ固定フラグ有効で、接続設定と署名付き URL の有効期間は環境変数の値のまま（2.2）。
    - 配信方式固定フラグ有効・ストレージ固定フラグ無効で、接続設定は DB の値（2.3）。
    - ストレージごとのキー一覧から配信方式を外す。

- `config-manager.spec.ts`: GCS の固定のテストの対象から配信方式を外す（テスト用の設定に新しい制御キーが無く、そのままでは失敗するため）。

### API Tests

- `env-only-storage.spec.ts`（実際の Express ルーターを使う既存のテスト）:
    - 配信方式固定フラグ有効で保存すると、3 つのストレージのどれでも配信方式の値があれば 409 で何も保存されず（4.1、4.3）、値が無いか `null` ならほかの設定が保存される（4.2）。
    - 配信方式固定フラグ無効・ストレージ固定フラグ有効で保存すると、配信方式だけが書かれ、接続設定は書かれない（4.4）。
    - 配信方式固定フラグ有効で保存した応答の配信方式が、環境変数の値になる（4.5）。
      - リクエストに配信方式が無いとき、または `null` のとき、DB の値を上書きしない。

### Component Tests

- `FileDeliveryMethodField.spec.tsx`: 固定中は選べず、今の方式を示す（3.1）。固定していなければ選べる（3.3）。注意書きは固定中だけ出て、GROWI.cloud 以外では環境変数名を含み（3.2）、GROWI.cloud では含まない（3.5）。
- `FileUploadSetting.delivery-method.spec.tsx`（API クライアントだけを置き換え、実際のフォームとフックを使う）: 選択中のストレージの配信方式を示す。変えていなければ送らず、変えたら 1 回だけ送る（4.6）。サーバーが断ったら成功と表示しない（4.3）。固定中も接続設定は保存できる（3.4）。
- `StorageSettings.spec.tsx`: 接続設定はストレージ固定フラグだけで読み取り専用になる（3.4）。
- `useFileUploadSettings.env-only.spec.tsx`: GET の `useOnlyEnvVarsForRelayMode` がフォームの `relayModeUseOnlyEnvVars` に入る（3.1）。

### Documentation Check

- `docs/storage-env-only.md` に新フラグの名前、対象、値の環境変数、既定値、ストレージ固定フラグとは独立であること、ストレージ固定フラグの対象に配信方式が含まれないこと、動きの変化が書かれていることを、レビューで確かめる（5.1、5.2）。
