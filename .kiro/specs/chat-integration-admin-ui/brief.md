# Brief: chat-integration-admin-ui

> discovery 時点の記録である。今の事実は、umbrella の [requirements.md](../chat-integration/requirements.md) とこの spec の design.md を正とする（食い違うときは、そちらに従う）。

管理画面（`/admin/chat-integration`）を受け持つ sub-spec。umbrella `chat-integration` の下に、`chat-integration-protocol`・`-proxy`・`-app` と並ぶ 4 つ目の sub-spec として常に置く（[roadmap.md](../chat-integration/roadmap.md) の順 8 で作り直す）。
接続の追加から、権限と通知先の設定、切断と再接続までを、管理者が画面の案内だけで進められるようにする。
protocol と proxy の契約は変えない。app の管理画面と、その API だけを変える。

## chat-integration-app から移す受け持ち

| 対象 | 移すもの・変わること |
|---|---|
| `chat-integration-app` | 管理画面（`client/admin/`。要件 1.3・11・12.4・12.5・9.10〜9.13 の管理画面の側）と、管理画面の API（`server/admin/admin-router.ts` のルート）の受け持ちを、この spec へ移す。app の design.md からは管理画面の節（「管理画面の関係の状態」「触れない部品」、ファイル構成と API の表のうち管理画面の部分）を除き、この spec への参照に置き換える。あわせて、「触れない部品」（`CapabilityReportTable`・`ChannelPermissionsSection`・`NotificationDestinationsSection`・`UnpairButton`）の取り決めと、管理画面の文言を英語の直書きとする取り決めは無くなる（i18n 対応にする）。設定の保存・ペアリング・切断の処理と、権限や通知先の model は app に残る |
| `chat-integration`（umbrella） | 要件は umbrella が持つ。この spec で決めた受け入れ条件（要件 1・2・9・11 への追記と、新しい要件 16）を umbrella の requirements.md へ移し、この spec は番号を参照するだけにする。新しい受け入れ条件は**末尾に足し、既存の番号は振り直さない**。spec.json の `sub_specs` にこの spec を足す |
| roadmap.md | Sub-specs の表にこの spec を足し、`chat-integration-app` の行の責務から「管理画面」を外す。順 8 の対象は今「チャンネルの権限と『できること』の表」だけなので、この spec の範囲（上の表と Scope）に広げる。順 8 の行は、完了したときに消す |

- Revalidation Triggers への影響: protocol と proxy の契約は変えない（管理画面の API は app の中で完結する）。app の Revalidation Triggers に「権限や通知先の model を変えたら、`chat-integration-admin-ui` も確かめ直す」を足す。
- 前提: 権限の行には、`agent` の行（DM の欄、ページを作りうることの注意書き）がすでにあり、コマンドの語彙に `keep` は無い。`agent` の権限の要件は umbrella の [requirements.md](../chat-integration/requirements.md) の要件 11.6〜11.8、保存と検査は [chat-integration-app の design.md](../chat-integration-app/design.md)「`agent` の権限の保存（要件 11.6・11.7）」にある。

## なぜ amend spec ではなく sub-spec にするか

- **書き戻すと、app の design.md が分割前の大きさに戻る。** roadmap.md の「分割の経緯」のとおり、1 つの spec の design.md が 1882 行になり、「ある節を直すと別の節と食い違う」欠陥が出続けたので 3 つに分けた。app の design.md はすでに 1202 行で、テンプレートが警告を出す 1000 行を超えている。この spec の design.md（約 650 行）を書き戻すと、分割前の 1882 行に近づく。
- **分量が多く、今後も変わり続ける。** 足す受け入れ条件は 43 件ある。範囲外として先送りしたもの（「既定値」と「すべてのチャンネルで使う」の違いの見せ方、Slack への bot の導入の画面化など）もある。手を付けるたびに amend spec を作って書き戻すより、置き場所を決めておくほうが楽である。
- **範囲の線引きがはっきりしている。** 対象は `client/admin/` と管理画面の API だけで、protocol と proxy の契約には触れない。roadmap の Approach Decision が「機能で割る案」を退けた理由は「どの機能も 3 つの成果物すべてにまたがるので線が引けない」ことだったが、管理画面は app の中で閉じているので、この理由に当たらない。

## Problem

- 管理画面は動くが、初めての管理者が迷わず設定を終えられない（下の Current State）。
- チャンネル権限は、設定を誤ると、書き込み系コマンドがどのチャンネルで通るかに直結する。誤りやすい入力のままにしておけない。

## Current State

- **接続の追加**（`PairingForm`）: 4 項目すべてが必須の手入力で、案内がない。失敗は `toastError` の短い英語 1 行。`ownership-unverified` は原因を返さない設計（proxy の `pairing-routes.ts`）で、画面側に手がかりがない。
- **接続が 0 件のとき**: `No connection has been added yet.` のみ。
- **カード**: 接続ごとに、機能表・チャンネル権限・通知先・切断を縦に並べる。
- **チャンネル権限**（`ChannelPermissionsForm`）: `Only these channels` を選ぶとチャンネル ID の手打ち。選択肢に `Not configured (protocol default)` がある。既定の挙動は `COMMAND_TRAITS` の `writes` で決まる（書き込み系は許可されず、それ以外はすべてのチャンネルで許可）。
- **通知先**（`NotificationDestinationsSection`）: 追加はできるが、管理画面の API に削除がない（GET と POST のみ）。配信イベントが 0 件でも保存できる。
- **切断**（`UnpairButton`）: 同じカードの中の 2 回クリック。確認文は消えるものしか書かない。GROWI 側だけで完結し、proxy には伝えない。proxy の `(installation_id, growi_uri)` は一意なので、proxy 側の登録（チャットサービスの `unregister`）が残る間は、同じワークスペースへ再接続すると `already-paired` で断られる。account-link は 45 日残り、再接続で引き継がれる。
- **文言**: 関係のバッジと接続の行以外は英語の直書き。保存結果のトーストに version・proxy が出る。機能表と状態は生の値（`active`・`Level` など）。

## Desired Outcome

決まったこと（2026-11 のチーム内レビュー）:

1. **接続の追加**: 機能開発をせず、入力の手がかりで下げる。Registration code に placeholder「チャットサービスの bot が発行したコード」、Proxy URL に placeholder `https://chat-proxy.example.com`、This GROWI's URL は `useSiteUrl()` を初期値（無いときの placeholder は `https://wiki.example.com`）、Label は `useAppTitle()` を初期値にする。
2. **接続が 0 件のとき**: 「接続がありません。「接続を追加」から、チャットサービスと連携できます。」を出す。
3. **レイアウト**: PC サイズではカードを 2 枚横並びにし、Channel permissions 以降を折りたたみにする。両方同時に行う。
4. **チャンネルの選択**: モーダルでチェックして選ぶ**汎用の選択部品**にする。一覧表示と絞り込みだけの単純な仕様にし、Slack・Discord・Teams など、サービスに依存しない。一覧の表示は `#general (C0123ABCDEF)`、非公開は `- private` を付ける。ドロップダウンやタグ入力は採らない。
5. **接続の追加の失敗**: トーストではなく、モーダル内のアラートで出す。status ごとの文言は次のとおり。
   - `code-expired`: 登録コードの有効期限が切れています。チャットサービスで新しいコードを発行してください。
   - `ownership-unverified`: 接続を確認できませんでした。proxy から、この GROWI の URL にアクセスできませんでした。次を確認してください。①「This GROWI's URL」が proxy から到達できる URL になっている ②GROWI が起動していて、HTTPS の証明書が有効である ③社内ネットワークの場合、proxy の許可リストに、この GROWI のホスト名が登録されている
   - `call-failed`: proxy に接続できませんでした。「Proxy URL」が正しいこと、proxy が起動していることを確認してください。（詳細: `{{reason}}`）
   - `already-paired`: このチャットサービスのワークスペースは、すでにこの GROWI と接続されています。接続の一覧を確認してください。
   - `relation-already-known`: この接続はすでに登録されています。接続の一覧を確認してください。
   - `key-encryption-unconfigured`: 暗号化キーが設定されていないため、接続を追加できません。画面上部の案内に従ってください。
6. **権限の既定値**: 「既定値」の選択肢を残し、ラベルをコマンドの性質に合わせる。分類は `COMMAND_TRAITS` の `writes` で決め、コマンド名では分岐しない。
   - 読み取り系（`search`・`help`・`link-preview`）: 既定値（すべてのチャンネルで許可）
   - 書き込み系（`create-page`・`agent`）: 既定値（許可しない）
   - ほかの選択肢: すべてのチャンネルで使う / 指定したチャンネルのみ / 使わない
   - 保存済みの設定が無いコマンドは、初期状態で「既定値」を選び、その場合は設定を保存しない。
7. **切断**: 確認をモーダルにする。「「{{name}}」との接続を切断しますか?」。削除されるもの（チャンネル権限、通知先、署名用の鍵。元に戻せない）、残るもの（ユーザーのアカウント連携。45 日間保持され、同じワークスペースを再接続すると引き継がれる）、注意（GROWI 側だけに反映され、チャットサービス側の登録は残る。再接続するには、先にチャットサービスで `unregister` を実行する）を示す。件数は出さない。
8. **切断済み（`unpaired`）のカード**: 「再接続するには、チャットサービスで `unregister` を実行してから、新しい登録コードで接続を追加してください。」を出す。表示順は最下位にする。
9. **その他**: 通知先を削除できるようにし、配信イベントが 0 件では保存できなくする。変更がない間は保存ボタンを無効にし、未保存の変更を示す。保存結果の文言から version・proxy などの内部用語をなくす。状態バッジ・接続状態・機能表の生の値を、管理者に分かる文言にする。画面の文言を i18n 対応する。

## Scope

- **In**: 上の Desired Outcome の 1〜9。`client/admin/` と、管理画面の API（チャンネル一覧の口、通知先の削除）、`admin.json` の文言。
- **Out**:
  - Slack への bot の導入（OAuth の入口）の画面化。今は導入用の URL を手で組む必要がある。別の spec が要る大きさ。
  - GROWI の切断を proxy へ自動で伝える機能。署名付きの新しい通信と protocol の契約変更になる。将来の候補。
  - 保存時の通知先の選択部品（`ChatIntegrationDestinationSelect`）。要件 2.2 の契約を保つ。

## 未決（requirements フェーズで決める）

- 「既定値」と「すべてのチャンネルで使う」が並ぶことで、読み取り系の 2 つが同じ結果になる。この区別をどう見せるかは後回し（チームで合意済み）。
- i18n の対象言語。ja/en だけにするか、GROWI の 5 言語にするか。
- 通知先の削除、配信イベントの検査、切断後の案内を、既存の要件の範囲で足りるとするか、新しい要件を足すか。

## 出典と後始末

- この spec は、umbrella `chat-integration` の下に常に置く sub-spec である。実装の後、最終タスク（tasks.md のタスク 7）で、要件を umbrella の requirements.md へ移し、`chat-integration-app` の design.md から管理画面の節を除いてこの spec への参照に置き換え、umbrella の spec.json と roadmap.md にこの spec を載せる。そのあと `/kiro-spec-cleanup` で、この spec の HOW を削り、WHY を残す。
- [spec-lifecycle.md](../../../.claude/rules/spec-lifecycle.md) の amend spec（書き戻して自分を消す）の扱いは、この spec には当てはめない（上の「なぜ amend spec ではなく sub-spec にするか」。2026-11 のレビューで決定）。
