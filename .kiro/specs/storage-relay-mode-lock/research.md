# Research & Design Decisions

## Gap Analysis（2026-12-15）

### 現状のしくみ

- **設定の解決**: `apps/app/src/server/service/config-manager/config-manager.ts` の `getConfig()` は、キーが `ENV_ONLY_GROUPS` のどれかのグループに入っていて、そのグループの制御キー（`env:useOnlyEnvVars:*`）が環境変数で `true` なら環境変数の値だけを返す（`shouldUseEnvOnly`）。それ以外は DB の値、なければ環境変数の値を返す。キーからグループへの対応は `keyToGroupMap` で 1 対 1 なので、1 つのキーは 1 つのグループにしか属せない。
- **グループの定義**: `apps/app/src/server/service/config-manager/config-definition.ts`
    - 制御キーは `CONFIG_KEYS` に並べ、`CONFIG_DEFINITIONS` で `envVarName` と既定値 `false` を定義する（例: `env:useOnlyEnvVars:app:fileUploadType` → `FILE_UPLOAD_USES_ONLY_ENV_VAR_FOR_FILE_UPLOAD_TYPE`）。
    - `ENV_ONLY_GROUPS` の aws・gcs・azure の各グループに `*:referenceFileWithRelayMode` と `*:lifetimeSecForTemporaryUrl` が入っている（#11771 と #12074 による）。
- **配信方式を使う側**: `service/file-uploader/{aws/index.ts,gcs/index.ts,azure.ts}` の `determineResponseMode()` が `getConfig('*:referenceFileWithRelayMode')` を読むだけ。設定の解決が変われば、使う側は変更不要。
- **設定更新 API**: `apps/app/src/server/routes/apiv3/app-settings/file-upload-setting.ts`（PUT）
    - 選択中のストレージのフラグが有効なら `isEnvOnlyStorage` が真になり、`app:fileUploadType` だけを保存して、配信方式を含むそのストレージの設定を一切書かない。
    - フラグが無効なら、配信方式を接続設定と同じ `updateConfigs` 呼び出しで保存する（aws は必須項目の検証つき）。
    - `updateConfigs` は、`removeIfUndefined` を付けない限り、値が `undefined` でも上書き保存する。
    - 応答は選択中のストレージの設定を `getConfig()` で読み直して返すので、配信方式も実際に使われる値になる（Requirement 4.5 は今の作りで満たされる）。
- **設定取得 API**: `apps/app/src/server/routes/apiv3/app-settings/index.ts`（GET）は `awsUseOnlyEnvVars`・`gcsUseOnlyEnvVars`・`azureUseOnlyEnvVars` を返す。型は `apps/app/src/interfaces/res/admin/app-settings.ts`。
- **管理画面**: `apps/app/src/client/components/Admin/App/`
    - `useFileUploadSettings.ts` が GET の結果をフォームの状態に入れ、`FileUploadSetting.tsx` が各ストレージの設定コンポーネントに渡す（型は `FileUploadSetting.types.ts`）。
    - `AwsSetting.tsx`・`GcsSetting.tsx`・`AzureSetting.tsx` は、`*UseOnlyEnvVars` が真のとき、配信方式のドロップダウンを `disabled` にし、接続設定の入力欄を `readOnly` にする。冒頭に i18n キー `admin:app_setting.fixed_by_env_var`（`envKey` と `envVar` を差し込む）で「環境変数で固定されている」旨を出す。
- **ドキュメント**: `docs/storage-env-only.md`（#12074 で追加）が、各ストレージのフラグの対象として `*_REFERENCE_FILE_WITH_RELAY_MODE` を挙げている。`README.md` / `README_JP.md` はこの文書へのリンクだけ。
- **既存テスト**（配信方式をストレージのグループの一員として扱っているもの）
    - `server/service/config-manager/storage-env-only.spec.ts`: 各ストレージのキー一覧に `*:referenceFileWithRelayMode` があり、フラグ有効時は環境変数の値になることを確かめている。
    - `server/service/config-manager/config-definition.spec.ts`: gcs のグループに `gcs:referenceFileWithRelayMode` が含まれることを確かめている（#11771 の回帰テスト）。
    - `server/routes/apiv3/app-settings/env-only-storage.spec.ts`: フラグ有効時に配信方式が保存されないことを確かめている。
    - `client/components/Admin/App/GcsSetting.spec.tsx`・`StorageSettings.spec.tsx`: フラグ有効時にドロップダウンが操作できないことを確かめている。
    - `server/routes/apiv3/app-settings/file-upload-setting.integ.ts`: 保存の結合テスト。
- **G2G 転送**: `client/components/Admin/G2GDataTransfer.tsx` の配信方式の項目はコメントアウトされており、影響なし。

### 要件ごとの差分

| 要件 | 今の作り | 足りないもの |
|---|---|---|
| 1.1〜1.4 配信方式固定フラグ | なし | 制御キーと環境変数の定義、`ENV_ONLY_GROUPS` への新グループの追加 |
| 1.5 フラグを外すと DB の値に戻る | env-only の解決は DB の値を消さないので、今の作りのまま満たされる | なし（4.1 で DB を書かないことが前提） |
| 2.1 ストレージのフラグ有効でも配信方式は DB 優先 | 配信方式がストレージのグループに入っているので満たさない | 3 つのグループから配信方式を外す（新グループへ移す） |
| 2.2・2.3 接続設定は今までどおり | 満たされる | なし（グループから配信方式を外すだけ） |
| 3.1・3.2 固定中は操作不可と表示 | ストレージのフラグで操作不可になっている | GET で新フラグを返し、フォームへ渡し、ドロップダウンの `disabled` と注意書きの条件を新フラグに切り替える |
| 3.3 固定していなければ操作できる | ストレージのフラグ有効時は操作不可 | 同上 |
| 3.4 接続設定は編集できる | 満たされる（`readOnly` はストレージのフラグで決まる） | なし |
| 4.1〜4.3 固定中は配信方式を書かない | ストレージのフラグで書くかどうかが決まる | 配信方式を書くかどうかを新フラグで決める |
| 4.4 固定していなければ保存 | ストレージのフラグ有効時は書かない | ストレージのフラグ有効時でも、配信方式だけは書く経路が要る |
| 4.5 応答は実際の値 | 満たされる | なし |
| 5.x ドキュメント | 配信方式をストレージのフラグの対象として書いている | 書き直しと新フラグの節。リリースノートの文面 |

### 実装の選択肢

#### Option A: 既存の部品を広げる（`ENV_ONLY_GROUPS` に新グループを 1 つ足す）

- `config-definition.ts`: 制御キー（例 `env:useOnlyEnvVars:fileUpload:relayMode`）を足し、3 つのキーを持つグループを 1 つ足し、各ストレージのグループから配信方式を外す。設定の解決（`config-manager.ts`）は変更不要。
- `file-upload-setting.ts`: 配信方式の書き込みを、接続設定の書き込みから分ける。「ストレージのフラグ無効なら接続設定を書く」「新フラグ無効なら選択中のストレージの配信方式を書く」の 2 つの独立した判断にする。
- `index.ts`（GET）と型: 新フラグを返す。
- 管理画面: 3 つの設定コンポーネントに新フラグを渡し、ドロップダウンの `disabled` と注意書きを新フラグで決める。注意書きは既存の `fixed_by_env_var` を `envKey` だけ変えて使えるので、新しい i18n キーは要らない見込み。
- ✅ 既存の env-only の仕組み（解決、GET でフラグを返す、画面で操作不可にする）をそのまま使える。変更は各ファイルの数か所。
- ✅ 1 キー 1 グループの制約に合う（配信方式を新グループへ移すだけ）。
- ❌ PUT のハンドラはストレージごとの分岐が長く、配信方式の書き込みを分けると分岐がさらに増える。

#### Option B: 新しい部品を作る（配信方式の解決や保存を専用のモジュールにする）

- 配信方式だけを扱う解決関数や保存関数を作り、既存の env-only の仕組みを通さない。
- ✅ PUT のハンドラから配信方式の扱いを追い出せる。
- ❌ env-only の仕組みが 2 系統になる。GET でフラグを返す、画面で操作不可にする、という既存の流れと二重になる。この規模の変更に見合わない。

#### Option C: 組み合わせ

- 設定の解決は Option A（新グループ）。PUT のハンドラでは、ストレージの種類ごとの配信方式のキーとリクエストのフィールド名の対応を表（データ）にし、配信方式の書き込みを 1 か所にまとめる（`module-design.md` の「Data-Driven Control」）。
- ✅ Option A の小ささを保ちつつ、PUT のストレージごとの分岐を増やさずに済む。
- ❌ PUT のハンドラを少し組み替えるので、既存の結合テストで動きが変わらないことを確かめる必要がある。

### 設計で決めること・調べること

- **制御キーと環境変数の名前**: requirements では例として `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE` を挙げた。既存の `FILE_UPLOAD_USES_ONLY_ENV_VAR_FOR_FILE_UPLOAD_TYPE`（VAR が単数）と、ストレージ側の `*_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS`（VARS が複数）で表記がそろっていない。どちらに合わせるかを design で決める。
- **ストレージのフラグ有効・新フラグ無効のときの PUT**: 今は `app:fileUploadType` だけを書く分岐に入る。この分岐でも配信方式を書くようにする必要がある。aws の必須項目の検証（バケット・リージョン）は接続設定の書き込みに属するので、配信方式だけを書くときは通さない。
- **リクエストに配信方式が無いとき**: 今は `undefined` のまま `updateConfigs` に渡り、上書きされうる。配信方式を分けて書くときに、値が無ければ書かない形にするか、今の挙動を保つかを決める（管理画面は常に送るので、実害は API を直接呼んだときだけ）。
- **注意書きの出し方**: ストレージのフラグの注意書きと新フラグの注意書きが両方出る場合の見え方。owned の S3（ストレージのフラグ無効・新フラグ有効）では、配信方式の行だけに注意書きを出すのが自然か、冒頭にまとめるか。
- **既存テストの書き換え**: 上に挙げた 5 つの spec は、配信方式をストレージのグループの一員として確かめている。今回の変更で期待が反対になるものがあるので、意図した変更として書き換える（`config-definition.spec.ts` の #11771 の回帰テストを含む）。
- **リリースノート**: GROWI のリリースノートは PR タイトルから作られる。動きの変化を伝える文面をどこに置くか（PR 本文、`docs/storage-env-only.md` の注意書き、リリースの説明文）を design で決める。

### 規模とリスク

- **規模: S（1〜3 日）**。既存の env-only の仕組みにグループを 1 つ足し、PUT・GET・画面の 3 か所を合わせて直す。新しい仕組みは要らない。
- **リスク: 低〜中**。仕組み自体は既存のものを使うので低い。ただし、ストレージのフラグだけを立てている環境（GROWI.cloud の hosted の GCS）では、リリースを入れた時点で配信方式の決まり方が変わる。これは requirements の Adjacent expectations に書いた意図した変化だが、リリースノートで確実に伝える必要がある。

### 推奨

Option C（設定の解決は新グループ、PUT は配信方式の書き込みをデータで 1 か所にまとめる）を design の出発点にするのがよい。

---

## Design Decisions（design フェーズ、2026-12-15）

Discovery は light（既存の env-only の仕組みの拡張）。外部ライブラリの調査は不要。

### 決めたこと

- **配信方式固定フラグも `ENV_ONLY_GROUPS` のグループとして定義する**（Build vs Adopt: 既存の仕組みを使う）。設定の解決（`shouldUseEnvOnly`）、GET でフラグを返す流れ、画面で操作不可にする流れがすでにあり、グループを 1 つ足せば解決側の変更は要らない。配信方式専用の解決関数を作る案（gap 分析の Option B）は、env-only の仕組みが 2 系統になるので採らない。
- **名前**: 設定キー `env:useOnlyEnvVars:app:fileUploadRelayMode`、環境変数 `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE`。既存の `env:useOnlyEnvVars:app:fileUploadType` / `FILE_UPLOAD_USES_ONLY_ENV_VAR_FOR_FILE_UPLOAD_TYPE` と同じ並びに置く。対象が 3 つの環境変数なので `VARS`（複数形）にする。
- **PUT は、配信方式の書き込みを対応表（`RELAY_MODE_FIELDS`）から 1 か所で行う**（Generalization: 3 つのストレージの配信方式の書き込みは同じ処理の変種）。ストレージごとの分岐に配信方式の判断を足すと 3 か所に同じ条件が入る。`module-design.md` の「Data-Driven Control」に合わせる。
- **リクエストに配信方式が無ければ書かない**。今までは `undefined` で上書きしていたが、分けて書くのを機に、値が無いときに DB を変えない形にする。
- **管理画面でも、配信方式を接続設定から分ける**。配信方式の欄を 1 つのコンポーネント（`FileDeliveryMethodField`）にして、ストレージごとの設定コンポーネントの外に置く。最初は「重複はまとめない」とし、3 つのコンポーネントの中で操作可否の条件だけを変えたが、固定の単位が違うものが同じコンポーネントに同居し、注意書きが何を指すのか分からなくなった。設定の定義と API で分けたものは、画面でも分ける。
- **配信方式は、変えたときだけ送る**。画面が触っていない値まで送ると、環境変数から来ている値が DB に固定される。フラグの切り替えをまたいで開いていた画面から、DB に残した選択を上書きすることにもなる。「固定中は送らない」では足りない。固定を知らない古い画面では、接続設定だけの保存まで断られるため。
- **固定中に送られた配信方式は、無視せず 409 で断る**。無視して成功と答えると、保存されていない変更が保存されたように見える。`refuseAllowedHostsWhilePinnedByEnvVars` と同じコードを使う。
- **GROWI.cloud では注意書きを専用の文言にする**。顧客は環境変数を変えられず、環境変数名を見ても次に何をすればよいか分からないため（`file_delivery_method_note_for_the_only_env_option_cloud`）。
- **リリースノートは PR 本文の「Release note」節に英語で書く**。GROWI のリリースノートは PR タイトルから作られ、動きの変化を書く場所がないため。`docs/storage-env-only.md` にも同じ注意を書く。

### 簡素化で外したもの

- 対応表と書き込み処理を別ファイルの純粋関数に切り出すことはしない。既存の `env-only-storage.spec.ts` が実際の Express ルーターで保存の動きを確かめており、ルート経由のテストで足りる。

### リスク

- ストレージ固定フラグだけを有効にしている環境（GROWI.cloud の hosted の GCS）では、リリースを入れた時点で配信方式が DB の値で決まる動きに戻る。意図した変化だが、リリースノートと `docs/storage-env-only.md` で確実に伝える。
- 既存テストのうち、配信方式をストレージのグループの一員として確かめているもの（特に `config-definition.spec.ts` の #11771 の回帰テスト）は、期待を反対にする。意図した変更であることを PR で説明する。
