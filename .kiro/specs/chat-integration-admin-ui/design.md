# Design Document: chat-integration-admin-ui

## Write / Don't-Write Test

この spec の各セクションは、次の問いを基準に書く・書かないを判断する: **読み手がコードとテストファイルを読めば再構築できる内容か?**

| 書く | 書かない |
|---|---|
| 実際に調査しないと分からない事実（コードを軽く読んだだけでは分からない挙動、外部ライブラリの隠れた仕様） | 関数シグネチャ、ファイル配置図、「どのファイルに何があるか」 |
| 通常と違う設計を選んだ理由（**特に、試して却下した案とその理由**） | 素直な実装のありのままの説明 |
| 自動テストが**カバーできていない**残存ギャップ | どのテストが何をカバーしているかの列挙（spec・テストファイルを読めば分かる） |
| コードから再構築できない手動検証手順（再現環境の作り方、確認すべき観点、合否を分ける閾値） | 差分の有無や実装時期などの時系列の記録 |

迷ったら書かない。コードから読み取れる内容を spec に書くと、コードが変わった瞬間に静かに陳腐化し、文書全体の信頼性を落とす。

この基準は `design.md`・`research.md` などの**説明的な内容**に対するものであり、umbrella の [requirements.md](../chat-integration/requirements.md) の EARS 形式の受け入れ条件には適用しない。受け入れ条件は実装の説明ではなく、実装を測る**契約**である。

## Overview

**Purpose**: 管理画面（`/admin/chat-integration`）を作り直し、GROWI の管理者が、接続の追加、チャンネル権限と通知先の設定、接続の切断と再接続までを、画面の案内だけで進められるようにする。

**Users**: GROWI の管理者。チャットサービス（Slack など）と GROWI をつなぎ、どのチャンネルでどのコマンドを使わせるか、どのチャンネルへ通知するかを決める。

**Impact**: 変えるのは `apps/app/src/features/chat-integration/` の管理画面（`client/admin/`）と、その画面が呼ぶ 2 つの API（チャンネルの一覧、通知先の削除）、および `apps/app/public/static/locales/*/admin.json` の `chat_integration` 以下の文言（キーの追加と、既存の `connection_lost.detail` の書き直し）だけである。`@growi/chat` と chat-integration proxy の契約、GROWI application の他の部分（コマンドの処理、通知の送出、ペアリングの処理）は変えない。画面の文言は、英語の直書きから `admin` namespace の表示言語ごとの文言に改める。

### Goals

- 要件 1・2・9・11 の追記分（43 件中 1.23〜1.24、2.15〜2.17、9.14〜9.29、11.9〜11.20）と、要件 16 を満たす。
- チャンネルの指定を、手打ちの ID から、一覧からチェックして選ぶ操作に置き換える。選んだ結果は、これまでどおり識別子で保存する。
- 管理画面の文言を、GROWI の 5 つの表示言語（`en_US`・`ja_JP`・`zh_CN`・`fr_FR`・`ko_KR`）で用意し、`pnpm run lint:i18n` の基準値を上げない。

### Non-Goals

- チャットサービスへの bot の導入（OAuth の入口）の画面化。
- GROWI での切断を chat-integration proxy へ自動で伝えること。
- 切断済みの接続を、保持期間の前に手動で消すこと。
- 通知先を追加するときのチャンネルの選び方、および保存時の通知先の選択部品（要件 2.12〜2.14）。
- 「既定値」と「すべてのチャンネルで使う」が同じ結果になる場合の区別を見せる工夫。
- proxy が返す「代わりの方法」の文（`substitute`）の翻訳。proxy の契約を変えずには翻訳できない。

## Boundary Commitments

### This Spec Owns

- 管理画面（`client/admin/`）と、管理画面の API（`server/admin/admin-router.ts` のルート）。この spec は、umbrella `chat-integration` の下に、`chat-integration-protocol`・`-proxy`・`-app` と並ぶ 4 つ目の sub-spec として常に置く（書き戻して消す amend spec にしない理由は brief.md の「なぜ amend spec ではなく sub-spec にするか」）。要件は umbrella の [requirements.md](../chat-integration/requirements.md) が持ち、この spec は番号を参照する。
- 管理画面の構成: 接続の追加、接続の一覧（並び順、2 列、折りたたみ、空の表示）、切断の確認と再接続の案内、状態と「できること」の表の言葉づかい。
- 関係のバッジの決め方と「接続が切れている」の表示（9.10〜9.13）。
- チャンネル権限の編集の仕組み: 4 つの選択肢、「既定値」の表示、チャンネルを選ぶ汎用の部品、一覧が取れないとき・一覧にないときの扱い、変更の検出、保存結果の言葉づかい。
- コマンドの性質で出し分ける権限の行の欄: ページを作りうるコマンドの注意書き、DM の欄、DM だけを許す行（11.6〜11.8、11.13）。
- 通知先の削除と、配信イベントが 0 件の検査（管理画面の側）。
- 管理画面の API の追加 2 つ（チャンネルの一覧、通知先の削除）。
- `admin.json` の `chat_integration` 以下の文言（5 言語）。

### Out of Boundary

- `@growi/chat` の型・コマンドの語彙・特性（`COMMAND_TRAITS`）と、proxy の API。読むだけで、変えない。
- 設定の保存（`saveRelationSettings`）、ペアリング（`submitPairingRequest`）、切断（`unpairRelation`）の処理。呼ぶだけで、変えない。
- 通知の送出の経路。通知先を消しても、すでに outbox に書き留められた通知（書き留めた時点の宛先の写しを持つ）は、そのまま送られる。
- 管理画面の通知先を追加する側のチャンネルの選び方（`<select>`）。文言の i18n 化と、配信イベントの検査の表示だけを足す。
- 権限の行の DM の許可の保存と検査（`allowedInDirectMessage` を `separate-flag` のコマンドの行にだけ認める）と、チャット側での判定。`chat-integration-app` が持つ（[chat-integration-app の design.md](../chat-integration-app/design.md)「`agent` の権限の保存（要件 11.6・11.7）」）。この spec は、画面がその形で送ることだけを持つ。
- 権限（`RelationSettings` の保存の形）と通知先（`ChatNotificationDestination`）の model。`chat-integration-app` が持つ。
- チャットサービス側の登録の解除（`unregister`）。chat-integration proxy の管理コマンドが受け持つ。GROWI での切断は、これを呼ばない。切断の確認と再接続の案内（9.21・9.27・9.28）は、その前提で書く。

### Allowed Dependencies

- `@growi/chat`: `COMMAND_NAMES`・`COMMAND_TRAITS`・`CapabilityReport`・`ConnectionStatusView`・`RelationSettings`・`ChannelInventory`・`NativeChannelId` の型と値（読み取りのみ）。
- GROWI application の既存の部品: `useSiteUrl`・`useAppTitle`（`~/states/global`）、`apiv3-client`、`toastr`、reactstrap の `Modal`・`Collapse`、SWR、`next-i18next`。**新しい依存は足さない。**
- server 側: `loadChannelInventory`（`server/channel-inventory.ts`）、`ChatNotificationDestination` モデル。
- 依存の向き: 純粋な関数（フォーム・行の組み立て・並び順）と文言の hook ← 部品 ← `AdminChatIntegration`。client は server のコードを import しない。HTTP は `apiv3-client` を通す。口の多くは `client/admin/api.ts` に集めるが、通知先の取得と追加、接続の追加は、部品から `apiv3-client` を直接呼ぶ（通知先の口のうち、`api.ts` にあるのは削除だけ）。

### Revalidation Triggers

- `CommandTraits` に、管理画面の行の見せ方を変える新しい欄が増えたとき（今は `writes`・`directMessagePolicy`・`mayCreatePages`）。「既定値」の表示と DM の欄がそれに依存する。
- `COMMAND_NAMES` に、行の特性が `separate-flag` の読み取り系コマンドが足されたとき（下の「DM だけを許す行」）。
- `CapabilityReport` の機能の名前、`CapabilityLevel`、`ConnectionHealth` の値が増えたとき。知らない値は生のまま出るので壊れないが、言葉が未登録になる。
- chat-integration proxy が、GROWI の URL の持ち主を確認できなかった理由を返すようになったとき。9.19 の知らせは、理由が返らず原因を断定できない前提で書いている。
- 管理画面の API（`GET …/channels`、`DELETE …/notification-destinations`）を、管理画面の外から呼ぶ者が現れたとき。
- `chat-integration-app` の権限や通知先の model、または設定の保存・ペアリング・切断の処理の契約が変わったとき。

## Architecture

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph Client
        Shell[AdminChatIntegration]
        PairingSection
        PairingForm
        ConnectionList
        ConnectionCard
        ConnectionDetails
        CapabilityReportTable
        PermissionsSection[ChannelPermissionsSection]
        PermissionsForm[ChannelPermissionsForm]
        ChannelPicker[ChannelPickerModal]
        Destinations[NotificationDestinationsSection]
        DisconnectModal
        PureLogic[Pure modules]
        LabelHooks[Label hooks]
        Api[api.ts]
    end
    subgraph Server
        Router[admin-router]
        ChannelsView[channel-list view]
        DestinationsStore[notification-destinations]
        Inventory[channel-inventory]
    end
    Shell --> PairingSection
    PairingSection --> PairingForm
    Shell --> ConnectionList
    ConnectionList --> ConnectionCard
    ConnectionCard --> CapabilityReportTable
    ConnectionCard --> ConnectionDetails
    ConnectionCard --> DisconnectModal
    ConnectionDetails --> PermissionsSection
    ConnectionDetails --> Destinations
    PermissionsSection --> PermissionsForm
    PermissionsForm --> ChannelPicker
    PermissionsForm --> PureLogic
    ConnectionCard --> PureLogic
    ConnectionCard --> LabelHooks
    CapabilityReportTable --> LabelHooks
    PermissionsForm --> LabelHooks
    ChannelPicker --> LabelHooks
    Destinations --> LabelHooks
    PairingForm --> LabelHooks
    Shell --> Api
    PermissionsSection --> Api
    Destinations --> Api
    Api --> Router
    Router --> ChannelsView
    Router --> DestinationsStore
    ChannelsView --> Inventory
    DestinationsStore --> Inventory
```

**Architecture Integration**:

- **Selected pattern**: 既存の「素の hook と SWR の部品」を保ち、肥大した 1 ファイルを責務ごとの小さなファイルに割る。ロジックは純粋な関数に出し、部品は薄く保つ（`coding-style.md`）。
- **Domain/feature boundaries**: 部品は「何を見せるか」、純粋な関数は「何を意味するか（既定値の分類、フォームから保存の形への変換、変更の検出、行の組み立て、並び順）」、文言の hook は「値をどの言葉で示すか」を持つ。文言は、ほかの管理画面と同じく `useTranslation('admin')` を呼ぶ場所（部品か文言の hook）でだけ引く。HTTP は `api.ts` だけ。
- **Existing patterns preserved**: `data-testid` の名前、`ErrorV3` の code による分岐、反応の遅れを「保存は成功」と扱うこと、機能表を「proxy が決めた値を欠落させず出す」こと。
- **New components rationale**: チャンネルを選ぶ部品はサービスに依存しない汎用の部品として切り出す（Slack・Discord・Teams・Mattermost で共通）。ほかの新しい部品は、既存の 1 ファイルを割った結果である。
- **Steering compliance**: named export、`import type`、バレルは `index.ts` のみ、コメントは英語で「なぜ」だけ。

### Directory Structure

`apps/app/src/features/chat-integration/` の中で、管理画面は次のように責務で分ける。ファイルの一覧は木を読むこと。

- `client/admin/`（直下）: 画面の骨組み（`AdminChatIntegration`。暗号化キーの警告、接続の追加、接続の一覧だけ）、HTTP の口（`api.ts`）と画面の型、関係のバッジを決める純粋な関数（`relation-connection-state.ts`）、状態・機能表・保存結果の文言の hook、通知先の節。外へ出すのは barrel（`index.ts`）の `AdminChatIntegration` だけ。
- `pairing/`: 接続の追加（入力の手がかり、初期値、失敗の知らせ）と、その失敗の知らせの文言の hook。追加の結果の型（`PairingOutcome`）もここに置く。
- `connections/`: 接続の一覧（並び順、2 列、空の表示）、接続のカード（機能表を含む）と折りたたみ、切断の確認。barrel は `ConnectionList` だけを出す。
- `permissions/`: チャンネル権限の節・フォーム・行と、フォームの意味を決める純粋な関数（`permission-form.ts`）、一覧が取れない理由の文言の hook。
- `channel-picker/`: サービスにも権限という用途にも依存しない、チャンネルの選択の部品と、チャンネルの表示の hook。barrel は、`PermissionRow` と通知先の節が共有する `ChannelPickerModal`・`useDescribeChannel`・`PickerChannel` を出す。
- `server/admin/`: 管理画面の API のルート（`admin-router.ts`）。チャンネルの一覧の口は `channel-list-view.ts`、通知先の削除は `notification-destinations.ts` に置く。
- 文言: `apps/app/public/static/locales/{en_US,ja_JP,zh_CN,fr_FR,ko_KR}/admin.json` の `chat_integration` 以下。

## System Flows

### 接続の追加（失敗の知らせを閉じずに残す）

```mermaid
sequenceDiagram
    participant Admin
    participant Form as PairingForm
    participant Api as admin API
    Admin->>Form: open modal
    Form->>Form: set initial URL and label from site settings
    Admin->>Form: submit
    Form->>Form: clear previous alert
    Form->>Api: POST pairing
    alt paired
        Api-->>Form: status paired
        Form->>Admin: success toast, close modal, reload list
    else failed outcome
        Api-->>Form: status other than paired
        Form->>Admin: alert in modal with title and steps, modal stays open
    else request error
        Api-->>Form: error
        Form->>Admin: alert with generic retry message
    end
```

失敗の知らせは、モーダルの中のアラートとして、次の送信を始めるまで、またはモーダルを閉じるまで残す（9.17）。入力を直している間は消さない。

### チャンネル権限の編集と保存

```mermaid
stateDiagram-v2
    [*] --> Loaded: settings fetched
    Loaded --> Dirty: form differs from saved
    Dirty --> Loaded: form equals saved again
    Dirty --> Invalid: listed selected with no channel
    Invalid --> Dirty: channel chosen or scope changed
    Dirty --> Saving: save pressed
    Saving --> Loaded: saved, form rebuilt from new version
    Saving --> Dirty: save failed, edits kept
```

`Loaded` では保存を押せない（16.4）。`Dirty` と `Invalid` では「保存していない変更があります」を示す（16.5）。`Invalid` は、保存を押したときに該当の行にエラーを示して止める（11.20）。保存に成功すると、設定の版をキーにしてフォームを組み直す（今と同じ）。

## Components and Interfaces

### Logic（純粋な関数）

#### permission-form

- コマンドの一覧は `Object.values(COMMAND_NAMES)`。分類は `COMMAND_TRAITS` から引き、コマンド名では分岐しない。既定の挙動（`defaultBehaviorOf`）は `writes` だけで決まる（書き込み系は `deny`、それ以外は `allow`）。
- 保存の形（`RelationSettings['channelPermissions']`）は変えない。
- フォームは、選択肢が `listed` でない間も `channelIds` を保つ（`listed` に戻したときに失わないため）。

- Postconditions: `toFormState` は、行が無いコマンドを `scope: 'default'` にする（11.12）。DM の欄は、行の `allowedInDirectMessage` が `true` のときだけチェックありと読む（行や欄が無ければチェックなし）。`separate-flag` のコマンドの行には、`allowedInDirectMessage` を `false` のときも必ず載せる。`normalizeForm` は、`default` のコマンドの行を出力しない（11.13。DM だけを許す行は例外）。`listed` 以外の行に `channelIds` を出さず、`separate-flag` でないコマンドの行に `allowedInDirectMessage` を出さない。`channelIds` は重複を除いて並べ替える。`toChannelPermissions` は、`listed` で `channelIds` が空のコマンドを `errors` に入れて `ok: false` にし、それ以外は `normalizeForm` の結果を返す（11.20）。
- Invariants: `isFormDirty(saved, current)` は、`normalizeForm(saved)` と `normalizeForm(current)` が等しくないこと。「変更あり」は「保存すると送る内容が保存済みと違う」と同じ意味であり、フォームの欄ごとの比べ方の規則は持たない（`listed` から別の選択に変えて戻した、保存の形に出ない欄だけが変わった、などを、欄ごとの例外なしに「変更なし」と扱える）。`listed` で 0 件の行は、保存の形が保存済みと違うので「変更あり」になる（状態遷移図の `Invalid` は `Dirty` の一種）。
- **DM だけを許す行（11.13 のただし書き）**: DM の許可（`directMessagePolicy === 'separate-flag'`）は行の中にしか置けない。`default` のコマンドで DM を許したときは、行を 1 つ書く。行の `allowedChannels` は、そのコマンドの既定の挙動に等しい値（`deny` → `'none'`、`allow` → `'all'`）にして、チャンネルでの挙動を変えない。今の語彙で `separate-flag` は書き込み系の `agent` だけなので、結果は今と同じ `'none'` になる。保存後に読み込み直すと、その行は「使わない」＋DM の許可として現れる。

#### channel-picker-rows

- `missing` は、選択済みなのに一覧にない識別子。**絞り込みに関わらず、常に先頭に出す**（絞り込みで隠れて、残っていることに気づけなくなるのを防ぐ。11.19）。
- 絞り込みは、名前または識別子への、大文字小文字を区別しない部分一致。

### 文言の hook

値を画面の文に変える処理は、管理画面のほかの部品と同じく、`useTranslation('admin')` を呼ぶ場所に置く。同じ対応を部品ごとに書かないよう、小さな hook にまとめる。hook は、中で `useTranslation('admin')` を呼び、文を返す関数を返す。

- **`t` を引数で受け取る純粋な関数にはしない。** `pnpm run lint:i18n`（i18next-cli）は、同じ関数の中に `useTranslation('admin')` が無い `t('…')` を、既定の namespace（`translation`）のキーとして数える。`admin.json` のキーは未使用、`translation.json` には無いキーとなり、基準値が上がる（research.md の「i18n の検査」）。
- 既知の値ごとに、文字列リテラルの `t('chat_integration.…')` を 1 つずつ書く（`admin:` の前置きは付けない。ほかの管理画面と同じ）。値から文への対応の形（`Map` の thunk か `switch` か）は問わない。動的に組んだキーは、検査で使われているとみなされない。
- どの対応も、**知らない値には、受け取った値をそのまま返す**（1.24、9.29。知らない値を欠落させず、`undefined` にもしない）。
- サービス名（Slack・Discord・Microsoft Teams・Mattermost）は固有名なので、5 言語で同じ値にする。`substitute`（代わりの方法）の文は、proxy が返した文をそのまま出す。
- 保存結果の文（16.6〜16.8）は、どれも内部の用語（設定の版、proxy）を含めない。サーバーの `ErrorV3` の英語のメッセージは使わず、code から文を引く。

#### use-pairing-failure-view

- `ownership-unverified` は、`detail` を使わず、原因を断定しない（9.19）。確認点 3 つを `steps` に入れる。
- `call-failed` は `reason` を補足として `title` に添える（9.20）。
- `already-paired` は、一覧の確認を案内し、`unregister` の手順を `steps` に**常に**足す（9.21）。手順の文は、「一覧に有効な接続が無い場合は、proxy 側の登録が残っています」と、条件を自分で述べる形にする。proxy の `already-paired` の `detail` は、GROWI の表示名しか含まず、どのワークスペースかを特定できない。そのため、一覧の状態から出し分ける作りにすると、別のワークスペースの有効な接続があるだけで、手順が出なくなる。常に出せば、どの場合も要件を満たし、判断は管理者が一覧を見て行える。

### UI

#### PairingForm

- 初期値: 「この GROWI の URL」← `useSiteUrl()`（未設定なら空）、「表示名」← `useAppTitle()`。モーダルを開くたびに作り直す（閉じると状態が消える現在の作りのまま）。
- 4 つの入力欄すべてに placeholder を付ける（登録コード、proxy の URL、GROWI の URL の例、表示名）。何を入力するかの補足の文を、欄の下に置く（9.14）。
- 失敗の知らせは `alert alert-danger`（`role="alert"`）。`title` と、あれば `steps` の番号つきの一覧を示す。通信そのものの失敗など `PairingOutcome` にならない失敗は、汎用の「もう一度試す」文を出す。

#### ConnectionList / EmptyConnections

- 一覧の読み込みと暗号化キーの状態が、どちらも揃うまで、空の表示を出さない（揃う前に「接続がありません」と出して、すぐ変わるのを防ぐ）。
- 並びは `sortRelations`。`div.row` の中に `div.col-12.col-xl-6` で `ConnectionCard` を置く（16.1）。折りたたみの開閉でカードの高さが変わっても、隣のカードを引き伸ばさないため、`align-items-start` を付け、カードに `h-100` は付けない。
- 空の表示（9.24）: 暗号化キーが設定されているとき、「接続がありません。「接続を追加」から、チャットサービスと連携できます。」。設定されていないとき（9.25）、接続を追加できない理由が暗号化キーの未設定であることだけを示す。

#### ConnectionCard / ConnectionDetails / DisconnectModal

- カードの上部（折りたたみの外）: 名前（`label ?? workspaceName`）、サービス名、状態のバッジ（`useStatusLabels` の `describeRelationBadge`）、接続状態の行（同じく `describeConnectionHealth`。接続が切れているときは今の文言を使う）、機能表。
- **関係のバッジ（9.10〜9.13）**: GROWI の記録（`chat_relations.state`）は `active` / `unpaired` の 2 つだけで、チャット側で関係が解除されたことを GROWI は知らない。使う信号は、proxy が署名の検査で拒否した、という 1 つだけである（この信号を選んだ理由は、[chat-integration-app の research.md](../chat-integration-app/research.md) の Decision 「「接続が切れた」の信号は、新しい通信を足さず、今ある 401 を使う」と、「`ProxyCallFailure` に `rejected`（401）を 1 種類だけ足す」）。`relation-connection-state.ts` の純粋関数 `deriveRelationBadge(state, connectionStatusError)` が、記録の状態と、接続の状態の問い合わせ（`GET …/connection-status`。SWR で 15 秒ごとに取り直す）の失敗から、バッジ（`RelationBadge`）を決める。`isConnectionRejected(error)` は、`apiv3` の失敗（`ErrorV3` の配列）の先頭の code が `rejected` かを見る。どちらもフレームワークに依存しない。

| `relation.state` | 接続の状態の問い合わせ | バッジ | 「接続状態」の行 |
|---|---|---|---|
| `unpaired` | 問い合わせない | `unpaired`（灰色、「切断済み」） | 出さない（切断済みのカードの案内を出す。9.28） |
| `active` | 成功 | `active`（緑、「使用中」） | `describeConnectionHealth(health)` |
| `active` | 失敗（code `rejected`） | `connection-lost`（赤、「接続が切れています」） | 説明文 `chat_integration.connection_lost.detail`（9.11）。前に取れた `health` は出さない |
| `active` | 失敗（それ以外） | `active`（緑のまま） | 「接続状態を取得できませんでした。」（赤字。9.12。前に取れた `health` があれば並ぶ） |
| `active` | まだ読み込み中 | `active`（緑） | 見出しだけ（値は出さない） |

- 「失敗（それ以外）」で緑のバッジを残すのは、GROWI の記録としては関係が `active` であり、切れたと断定できる材料が無いため（9.12）。
- SWR は、取り直しが失敗しても、前に成功した値（`data`）を返し続ける（`error` と `data` が同時に入る）。`connection-lost` のときは、`ConnectionCard` が `data` の `health` を出さない（出すと「接続中」と「接続が切れています」が並ぶ）。この抑止は `connection-lost` のときだけで、「失敗（それ以外）」で前の値があれば、取得できなかった文と前の `health` が並ぶ。
- 「接続が切れている」と示しても、自動では解除しない。切断（`DisconnectModal` → `unpairRelation`）は proxy を呼ばず GROWI 側だけで完結するので、接続が切れていても、折りたたみの中から使える（9.13）。
- 使用中のカードは、「チャンネル権限・通知先・切断」を 1 つの `Collapse` にまとめ、開閉のボタンで開く。**初めて開いたときに初めて描画し、そのあとは閉じても描画したままにする**（編集中の内容を、閉じても失わないため）。初めて開くまで、権限と通知先の取得（proxy へのチャンネル一覧の問い合わせを含む）は走らない。
- 接続が切れているカード（`connection-lost`）の説明（`chat_integration.connection_lost.detail`）は、切断の操作が折りたたみの中にあるので、「この接続の設定を開き、「切断」を押すか、もう一度ペアリングする」と案内する（5 言語。切断のボタンの名前は、画面の言語の「切断」にそろえる）。自動で開く作りにはしない（開閉の状態を、接続の状態の取得の結果に結び付けないため）。
- 切断済みのカードは、`Collapse` を持たない。消える日（今と同じ）と、再接続の手順（チャットサービスで `unregister` を実行し、新しい登録コードで接続を追加する）を示す（9.28）。
- `DisconnectModal`: タイトルは「「{{name}}」との接続を切断しますか?」。本文は 3 つの見出し（削除されるもの／残るもの／注意）に分け、件数は出さない（9.27）。確認の操作が実行中のあいだ、閉じる・取り消しを無効にする。成功したら閉じ、一覧を読み直す。失敗したら、モーダルの中にアラートで示す。

#### ChannelPermissionsSection / Form / PermissionRow

チャンネル権限の節と、コマンドごとの権限の行（`PermissionRow`）。行は `Object.values(COMMAND_NAMES)` の全コマンドについて 1 つずつ並ぶ。

- `ChannelPermissionsSection` が、設定（`GET settings`）とチャンネルの一覧（`GET channels`）を取る。チャンネルの一覧は `useSWRImmutable` で取り、画面に戻ったときも取り直さない（編集中に一覧が変わって「一覧にない」の判定が揺れないようにする）。
- `ChannelPermissionsForm` は `PermissionForm` を持ち、`isFormDirty` で保存ボタンを制御する（押せるのは「変更あり」かつ「保存中でない」）。「保存していない変更があります」を保存ボタンの横に示す（16.5）。保存を押したとき、`toChannelPermissions` が `ok: false` なら、該当の行にエラーを示して、送らない（11.20）。エラーの文は、一覧が取れているときは「チャンネルを 1 つ以上選んでください」、取れていないときは「チャンネルの一覧を取得できないため、チャンネルを選べません。別の選択にするか、時間をおいてやり直してください」（選べない状態で「選んでください」と言わない）。
- `PermissionRow`: コマンド名（翻訳しない。16.10）、選択肢の `<select>`。「既定値」の項目は、`defaultBehaviorOf` に応じて「既定値（すべてのチャンネルで許可）」または「既定値（許可しない）」。`listed` のとき、選ばれたチャンネルを `useDescribeChannel` で並べ（一覧にない識別子には印を付ける）、「チャンネルを選ぶ」で `ChannelPickerModal` を開く。
- **コマンドの性質で出す欄**（`COMMAND_TRAITS` から引き、コマンド名では分岐しない）: `mayCreatePages` が真の行に、ページを作りうることの注意書き（`chat_integration.permissions.creates_pages_notice`。11.8）を出す。`directMessagePolicy === 'separate-flag'` の行に、「DM（Slack の AI アプリの画面を含む）で使わせる」のチェックボックス（`chat_integration.permissions.allow_in_direct_message`。フォームの `allowedInDirectMessage`。11.7）を出す。今の語彙では、どちらも `agent` の行だけに出る。`agent` は書き込み系なので「既定値」は「既定値（許可しない）」と表示され、管理者が保存するまで使えない（11.6）。DM の欄の保存の形（DM だけを許す行を含む）は permission-form、サーバーの検査は [chat-integration-app の design.md](../chat-integration-app/design.md)「`agent` の権限の保存（要件 11.6・11.7）」。
- **一覧が取れないとき**（11.17）: 取れなかったことと理由（`unavailable`）を、セクションの上部に示す。選択肢の `<select>` は、`listed` を含め、すべて選べるままにする（項目を無効にすると、なぜ選べないかを示せないため）。「チャンネルを選ぶ」だけを無効にし、`listed` が選ばれた行の中に、「チャンネルの一覧を取得できないため、チャンネルを選べません。時間をおいて画面を開き直してください」を示す。新しく `listed` にした行は 0 件のままなので、保存は 11.20 の検査で止まり、誤った設定は保存されない。保存済みの指定チャンネルは、フォームが識別子を保つので、別の選択に変えて `listed` に戻しても残り、保存しても変わらない（11.18）。名前が引けないので、識別子だけを示し、「一覧にない」の印は付けない（一覧が無いので、判定できない）。
- 「設定の版」の表示は消す（16.6）。

#### ChannelPickerModal

- サービスにも、権限という用途にも依存しない。渡されるのは平らなデータだけ。
- 内部に下書きの選択と絞り込みの文字列を持つ。「決定」で `onConfirm`、「キャンセル」と閉じる操作で `onCancel`（下書きは捨てる）。開くたびに、渡された `selectedIds` から下書きを作り直す。
- 絞り込みの入力欄、チェックボックスの一覧、選択数の表示。`missing` の行は先頭に、「一覧にない」の印つきで出し、チェックを外せる。

#### NotificationDestinationsSection

- 追加の側の見た目と選び方（`<select>`）は変えない。文言を `t()` にし、配信イベントの名前は、Gen 1 の通知設定の画面が使う既存のキー（`notification_settings.event_<値>`）を使う。
- 追加ボタンは、チャンネルが未選択か、配信イベントが 0 件のとき押せない。0 件のあいだ、「配信イベントを 1 つ以上選んでください」を示す（2.17）。サーバーの検査（既存の 400）はそのまま残る。
- 各行に「削除」を置く。押すと `DELETE` を呼び、成功したら一覧を読み直し、通知を出す。確認のモーダルは設けない（誤って足しても、足し直せば元に戻る。切断と違い、消えるのが 1 行だけである）。

### Server

#### API Contract

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/chat-integration/admin/relations/:relationId/channels` | — | `AdminChannelListView` | 401/403（既存の認可） |
| DELETE | `/chat-integration/admin/relations/:relationId/notification-destinations` | query: `channelId`, `pathPattern` | `{ status: 'deleted' }` | 400 `invalid-destination`、404 `destination-not-found` |

```typescript
type AdminChannelListView =
  | { readonly channels: ChannelInventory['channels']; readonly unavailable: null }
  | { readonly channels: readonly []; readonly unavailable: string };
```

- **チャンネルの一覧**: 通知先の画面の取得と同じく、proxy に届かないことを**エラーの状態にしない**。`200` で `unavailable` に理由を入れる（画面は、設定の保存を続けられる）。`loadChannelInventory` を通す（宛先の名前を最新に直す既存の副作用も、そのまま起きる）。
- **接続の状態**（既存の `GET /chat-integration/admin/relations/:relationId/connection-status`）: proxy から取れなかったときは、失敗の種類（`ProxyClient` の `reason`）を `ErrorV3` の code にして **502** で返す。proxy が署名を受け付けなかった（proxy の 401）ときの code が `rejected` で、画面はこの code でバッジを決める（上の「関係のバッジ」）。**401 のまま返さない**。401 は、この GROWI への要求そのものの認証の失敗を表す。proxy での拒否は、その先（上流）での失敗なので、上流の失敗を表す 502 にし、種類は code で渡す。
- **通知先の削除**: 識別は `(relationId, channelId, pathPattern)`。`pathPattern` は `/` を含むので、パスではなく query で渡す。`apiv3Delete(path, params)` が query にする。該当の行が無ければ `404`。クライアントは、`404` も「すでに無い」として一覧を読み直す。
- **2.16 の解釈**: 「以降」は、削除より後に起きるイベントのこと。通知は、ページの保存時に宛先を引いて outbox に書き留める（宛先の写しを持つ）ので、削除の前に書き留められた通知は、そのまま送られる（書き留めてから送るまで、およそ 15 分以内。umbrella 要件 2.9）。outbox の行を書き換えて消す処理は、この spec では足さない。
- 認可は既存の `loginRequired` と `adminRequired`。既存の管理画面の書き込みと同じく、監査ログ（`Activity`）には記録しない。

## Data Models

新しい保存の形は無い。`chat_notification_destinations` の行を 1 行消すだけで、スキーマ・索引は変えない。

## Error Handling

| 場面 | 見せ方 |
|---|---|
| 接続の追加が `paired` 以外 | モーダルの中のアラート（`title` と `steps`）。閉じない |
| 接続の追加の通信の失敗 | 同じアラートに、汎用の「もう一度試す」 |
| 設定の保存の成功 | トースト（内部の用語を含まない） |
| 設定の保存はできたが、proxy への即時の反映に失敗 | トースト（保存はできていて、あとで自動で反映される） |
| 設定の保存の失敗 | トースト。`save-conflict` は「ほかの管理者が同時に保存したため保存されなかった。読み込み直して、もう一度」。それ以外は、汎用の「保存できなかった。もう一度」 |
| チャンネルの一覧が取れない | 権限のセクションの上部に、取れなかったことと理由。「チャンネルを選ぶ」を無効にし、`listed` の行の中に選べない理由を示す |
| 切断の失敗 | `DisconnectModal` の中のアラート |
| 通知先の削除の失敗 | トースト（汎用） |
| 機能表・接続状態の取得の失敗 | 行の中に、取得できなかったことを示す |
| 接続状態の取得が 502 の `rejected`（署名の拒否） | 赤の「接続が切れています」のバッジと説明文。前に取れた接続状態は出さない（「ConnectionCard / ConnectionDetails / DisconnectModal」の「関係のバッジ」） |

サーバーが返す `ErrorV3` の英語のメッセージは、画面に出さない。画面は、`code` から自分の言語の文を引き、知らない `code` は汎用の文にする。

## Testing Strategy

- 純粋な関数と文言の hook は単体で試す。文言の hook は、`renderHook` と、キーをそのまま返す `t` の差し替えで試し、部品を実際の言葉では試さない。部品は `@testing-library/react` で試す（`essential-test-design`・`essential-test-patterns` に従う）。管理画面の API は `admin-router.spec.ts` で試す。
- **自動テストでは確かめられないこと**: 画面の幅による 2 列・1 列の切り替えと、2 列のカードの中での権限の行の体裁。5 言語で、キーの文字がそのまま出ていないこと。実機の proxy とチャットサービスが要る振る舞い（接続の追加の成功、チャンネルの選択のモーダルの実機の操作、正常系の接続状態・機能表、「接続が切れている」のバッジ、proxy に反映された保存の成功の文）。開発サーバーでの確認の手順・結果と、確認できなかった項目は research.md の「開発サーバーでの画面確認（タスク 6.1）」にある。

### Manual / Smoke（devcontainer で開発サーバーを起動）

- 画面幅が 1200px 以上で 2 列、未満で 1 列になる。2 列のカードの中で、権限の行が崩れない。
- 5 言語に切り替えて、キーの文字がそのまま出ていない。
- 実機の proxy があるときに、チャンネルの選択のモーダルが一覧を出し、選んだ結果が識別子で保存される。

### Mechanical Checks

- `pnpm run lint:i18n`: 基準値（`baseline.json`）を上げずに通る。5 言語に同時にキーを足す。`{ count }` を渡す文（チャンネルの選択数など）は、`_one`・`_other` のキーも足す（i18next-cli は複数形のキーを求める）。
- `turbo run lint --filter @growi/app`・`turbo run test --filter @growi/app`（chat-integration の spec は、1 ファイルずつ回す）。

## Security Considerations

- チャンネルは識別子で保存する（名前は、チャットサービスで誰でも変えられるので、権限の根拠にしない。今の方針のまま）。画面に出す名前は表示のためだけ。
- 通知先の削除は、`relationId` に属する行だけを消す。`channelId` と `pathPattern` は、query の値が文字列であること（Express の query の解析は、配列やオブジェクトも作る）を確かめてから、既存の保存（`parseDestinationInput`）と同じ上限で長さを検査する。文字列でない値は MongoDB の条件に渡さず `400` にする。

## Performance & Scalability

- 折りたたみの中を初回に開くまで描かないので、画面を開いただけでは、接続ごとの proxy へのチャンネル一覧の問い合わせは走らない（通知先の取得が、そのたびに一覧を問い合わせるため）。
- 一方、1 つのカードを開くと、チャンネル一覧が 2 回（権限の側と、通知先の側）問い合わせられる。通知先の側は変えない範囲なので、そのままにする。proxy の一覧の取得が遅いと分かったときの候補は、2 つの取得を 1 つにまとめること。
- チャンネルを選ぶ一覧は、全件を描く。1 つの workspace のチャンネルが数千件でも、チェックボックスの一覧として許容できると見込む。実機で遅いと分かったら、表示件数を絞る。
