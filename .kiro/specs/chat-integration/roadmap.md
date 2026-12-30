# chat-integration Sub-spec Roadmap

> 本ファイルは umbrella spec `chat-integration` 内の sub-spec 進行管理。リポジトリ全体の roadmap は `.kiro/steering/roadmap.md` を参照すること。

## Overview

`apps/slackbot-proxy`（Slack 専用の中継サーバ、以下 Gen 1）を、Slack・Mattermost・Discord・Microsoft Teams の
4 サービスに対応した中継サーバへ**完全に作り直す**。Gen 1 との後方互換は取らず、段階的な移行も考えない。
Gen 1 には手を入れず、GROWI 本体で両方を同時に有効にできる形で併存させる。

前提・確定済みの決定（決定 1〜22）・調査の記録は、本ディレクトリの `brief.md` と `research.md` にある。
要件（16 件・受け入れ条件 213 件。うち 5.1〜5.6 の 6 件は廃止）は本 umbrella の `requirements.md` が持ち、**sub-spec は要件 ID を参照する。番号は振り直さない。**

## 分割の経緯

当初は単一 spec として設計し、`design.md` が 1882 行まで肥大した
（テンプレートの警告水準 1000 行の約 2 倍）。敵対的レビューを Opus のサブエージェント 4 体・のべ 5 巡かけた結果、
**2 種類の欠陥が別々の原因で出続けた**。

1. **修正が別の箇所を壊す。** 4 回の修正すべてが「A 節を直したら B 節と食い違った」型だった
   （口の向きが逆・鍵の口が片方向・資格情報が 1 組・返信の経路が古いまま）。
   1882 行を一望できないことによる取りこぼしで、設計判断の誤りではない
2. **境界に散った欠陥が見つからない。** 新しいレビュアーに替えたところ、
   3 巡かけて誰も見つけていなかった critical が 6 件出た。**うち 2 件は両側の境界の問題**
   （相手が付けた識別子を自分側の一意キーにしていた／層の順序と部品の依存が食い違っていた）で、
   通信契約が独立していれば構造として気づけたはずのものだった

そこで **3 つの sub-spec に分割する**。1 の出血を止め、2 を構造で防ぐことが目的。（この 3 つに加え、管理画面は app の中で閉じているので、4 つ目の sub-spec `chat-integration-admin-ui` として常に置く。）

## Approach Decision

- **Chosen**: 「どの資格情報とデータストアに触れるか」を境界として 3 つに割る。
  通信契約（`packages/chat`）を独立させ、proxy と GROWI 本体をその両側に置く。
- **Why**: 壊れ続けたのがまさに**両側の境界**だった — 口の向き、鍵の向き、封筒に何を載せるか、識別子の一意性。
  「両者の間を何がどちら向きに流れるか」だけを扱う spec があれば一望できる。
  contract が固まれば proxy と app は**並行して実装できる**。
- **Rejected alternatives**:
  - 単一 spec のまま修正を続ける案: 4 回中 4 回、修正が別の箇所を壊している。5 回目も同じになる公算が高い
  - 機能で割る案（通知 / 検索 / ページ作成 …）: どの機能も 3 つの成果物すべてにまたがるので、境界が引けない
  - proxy と app の 2 つに割る案: 契約が両方に重複して置かれ、食い違いを止められない。**契約を独立させることが分割の主目的**

## Sub-specs

| Sub-spec | 成果物 | 責務 | 状態 |
|---|---|---|---|
| [chat-integration-protocol](../chat-integration-protocol/) | `packages/chat`（`@growi/chat`） | GROWI ⇄ proxy の通信契約、RFC 9421 署名、チャンネル権限の判定（両側が使う純粋関数） | 実装完了（`/kiro-validate-impl` GO） |
| [chat-integration-proxy](../chat-integration-proxy/) | `apps/chat-integration-proxy` | 4 サービスとのやり取り、関係管理、コマンドの解釈、検索の統合、常時接続 | 実装完了（`/kiro-validate-impl` GO。残タスク12.4「スラッシュコマンドを実際に動かす」のみ意図して未着手・追跡中） |
| [chat-integration-app](../chat-integration-app/) | `apps/app/src/features/chat-integration/` | 通知の送出、コマンドの処理、利用者の紐付け、鍵の保持 | 実装完了（`/kiro-validate-impl` GO。1回目 NO-GO の是正4件を含む。umbrella 要件6への受け入れ条件6.6〜6.8追加＋固定リンクの非公開・存在確認対策を含む、2026-09-09） |
| [chat-integration-admin-ui](../chat-integration-admin-ui/) | `apps/app/src/features/chat-integration/client/admin/` と管理画面の API（`server/admin/admin-router.ts` のルート） | 管理画面 | 実装中（タスク 1〜7 が完了し、仕様の整理も済んだ。`/kiro-validate-impl` は未実施） |

**依存の向き**: `protocol` ← `proxy` / `app`。protocol は他の 2 つを知らない。
proxy と app は互いを知らず、protocol の契約だけで話す。
`chat-integration-admin-ui` は app の中の管理画面だけを持ち、app の model と、保存・ペアリング・切断の処理を呼ぶ。protocol と proxy の契約は変えない。

## リリース前に直すもの

**この節に載っているものは、すべて直してからリリースする。** 直さずに残すと決めた項目は、この節から「リリース判定に入れていないもの」へ移し、理由を書く。その判断はユーザーが行う。

**次の 2 つは、後のバージョンに回す（2026-12-26 にユーザーが決定）。** v8.1.0 のリリースの条件には含めない。順 9 と順 10 の表と本文は、着手するときの材料として残す。順 10 の「リリースに含める」（2026-10-27 の決定）は、この決定で取り消した。

- **スラッシュコマンド（順 9）**: `@GROWI` へのメンションで、同じコマンドを使えるため。
- **URL の展開の確認フロー（順 10）**: 未着手で、3 つの spec すべてに及ぶため。確認の手順が無い今の版でも、公開範囲が「公開」でないページの本文・コメント数・更新日時は出さない（要件 6.3・6.12）。

完了した項目は、この節から消す（経緯は git の履歴に残る）。amend spec は、対象の spec へ書き戻して自分を削除することが最後のタスクになる（`.claude/rules/spec-lifecycle.md`）。

### 並べ方の基準

項目ごとに「`agent`（コマンドの再編。実装済み）の上に作る項目か、`agent` を変える項目か」で分ける。

- **上に作る** → 先に直す。
- **変える** → 後に直す。先にやると 2 度手間になる。
- **どちらでもない** → 先に直す。費用が小さく、`agent` が動く土台の上で試せる。

### 作業の順序

| 順 | まとまり | 含む項目 | 進め方 | 対象 |
|---|---|---|---|---|
| 9 | コマンドの表示の締め | スラッシュコマンドの実機確認、`help` の一覧の書き方、Discord のスレッドでの追加入力 | proxy の残タスク 12.4 | proxy |
| 10 | URL の展開の確認フロー | 共有してよいかを本人に尋ねてから展開する | `/kiro-discovery` から着手する。`agent` が作った「本人にだけ届ける」しくみの上に作る | 3 spec すべて |

- 順 3（proxy の不具合の一括修正: Enterprise Grid のチャンネル一覧、installation の特定、Mattermost の 403、接続の更新の失敗）はすべて直したので表から外した。ほかの順の番号を変えないよう、3 は空き番号のまま残す。直した内容は [chat-integration-proxy の research.md](../chat-integration-proxy/research.md) の決定 P14・P15・P16 と「既知の問題」1。
- 順 4（app の見え方: 承認画面、ページの編集画面、紐付け解除後のバッジ）は済んだので表から外した。4 も空き番号のまま残す。決まったことは要件 2.12〜2.14・7.9〜7.12・9.10〜9.13（[requirements.md](./requirements.md)）、設計は 9.10〜9.13 が [chat-integration-admin-ui の design.md](../chat-integration-admin-ui/design.md)「ConnectionCard / ConnectionDetails / DisconnectModal」、それ以外が [chat-integration-app の design.md](../chat-integration-app/design.md)、理由は [chat-integration-app の research.md](../chat-integration-app/research.md)。
- 順 5（URL の展開の方針: ログインが必要な GROWI でも、公開範囲が「公開」のページは題名と更新日時を出す）は済んだので表から外した。5 も空き番号のまま残す。決まったことは要件 6.9〜6.13（[requirements.md](./requirements.md)）、設計は [chat-integration-app の design.md](../chat-integration-app/design.md)「LinkPreviewMapper（URL の展開の応答）」、理由は [chat-integration-app の research.md](../chat-integration-app/research.md) と本ディレクトリの research.md の決定 15。
- 順 6（通知の定期処理の負荷: 連携が無いテナントの問い合わせを飛ばす、解除済みの連携の掃除を 1 日 1 回にする）は済んだので表から外した。6 も空き番号のまま残す。決まったことは要件 2.7〜2.9・9.8（[requirements.md](./requirements.md)）、設計は [chat-integration-app の design.md](../chat-integration-app/design.md)「通知を 2 段に分ける」、理由は [chat-integration-app の research.md](../chat-integration-app/research.md) と本ディレクトリの research.md の決定 16。定期処理の間隔を延ばす設計は [chat-integration-app の design.md](../chat-integration-app/design.md)「書き留めた直後に送る（要件 2.10・2.11）」にある。
- 順 11（順 5・6 の実装で見つかった小さな直し: 繋ぎ直しの引き継ぎ元の期限、掃除の 1 回の上限、空ページの扱い）は直したので表から外した。11 も空き番号のまま残す。決まったことは要件 6.14・9.9（[requirements.md](./requirements.md)）、設計は [chat-integration-app の design.md](../chat-integration-app/design.md)、理由は [chat-integration-app の research.md](../chat-integration-app/research.md)。ゴミ箱に入ったページは、除かないままにした（同 research.md）。
- 順 1（表示順: Slack で、本人にだけ見える返事が入力より上に出る）は直したので表から外した。1 も空き番号のまま残す。原因は、`chat.postEphemeral` が返す `message_ts` が合成した値であること。直し方は、Slack だけ依頼の次の秒まで待ってから出すこと。決まったことは [chat-integration-proxy の design.md](../chat-integration-proxy/design.md) と [research.md](../chat-integration-proxy/research.md) の `EPHEMERAL_MUST_FOLLOW_REQUEST_SECOND` の決定にある。
- 順 2（proxy の見え方: 検索結果のリンクの描き方、Slack への通知の文面）は直したので表から外した。2 も空き番号のまま残す。検索結果はサービスごとの組み版で出し、通知は 1 行の文面にした。決まったことは [chat-integration-proxy の design.md](../chat-integration-proxy/design.md)（`ListRow`）と [chat-integration-app の design.md](../chat-integration-app/design.md)（`NotificationContent`）にある。
- 順 7（コマンドの再編: `search`・`create-page`・`agent` の 3 つ、`agent` の追加）は直したので表から外した。7 も空き番号のまま残す。決まったことは要件 15 と 5.7〜5.18（[requirements.md](./requirements.md)）、設計は [chat-integration-protocol の design.md](../chat-integration-protocol/design.md)・[chat-integration-proxy の design.md](../chat-integration-proxy/design.md)・[chat-integration-app の design.md](../chat-integration-app/design.md)、理由は本ディレクトリの research.md の決定 17〜22 と、proxy・app の research.md にある。
- 順 8（管理画面の作り直し: 接続の追加、接続の一覧、チャンネル権限の編集、通知先、文言の 5 言語化）は実装したので表から外した（検証は `/kiro-validate-impl` 待ち）。8 も空き番号のまま残す。決まったことは要件 1.23〜1.24・2.15〜2.17・9.14〜9.29・11.9〜11.20・16（[requirements.md](./requirements.md)）、設計は [chat-integration-admin-ui の design.md](../chat-integration-admin-ui/design.md)、理由は [chat-integration-admin-ui の research.md](../chat-integration-admin-ui/research.md)。

### 9. コマンドの表示の締め

- **スラッシュコマンドを実際に動かす**: proxy の残タスク 12.4（`chat-integration-proxy/tasks.md`）。意図して未着手のまま追跡している。
- **Discord のスレッド内で打ったスラッシュコマンドの追加入力が結び付かない**: 入力待ちを 4 区切りの `Channel.id`（`discord:<guild>:<parent>:<thread>`）で保存する一方、スレッドでの返答のイベントは 3 区切りの `Thread.channelId` を持つ。スラッシュコマンドから始めた場合の不具合である（メンションから始めた場合は、始めるときも続きも同じ 3 区切りの id を使うので影響しない）。スラッシュコマンドは上の残タスク 12.4 に含まれるので、ここで直す

### 10. URL の展開の確認フロー

- **案**: 投稿者にだけ見える確認メッセージ（例: Slack の ephemeral message）で「全員に見せるか」を尋ね、「共有する」を選んだ場合だけ中身を展開する対話的な確認フロー（2026-09-09 の提案）。「今それを見ている人が誰か」をその場で判定し、チャット側のボタン操作を GROWI へ伝え返す往復が要るので、今の一往復の `link-preview` では成り立たない

- **リリースに含める**（2026-10-27 に決定）。`agent` が作った「本人にだけ届ける」しくみと近いので、`/kiro-discovery` から着手する。要件 6 の受け入れ条件の追記になるので、番号は振り直さず、6.15 から振る。投稿者が「共有する」を選ぶ前に出すものは、要件 6.9〜6.12 で決めた範囲（公開範囲が「公開」のページの題名と更新日時など）の上に乗る

## リリース判定に入れていないもの

直さずにリリースしてよいかの判断を、ユーザーに預けている。リリースに含めるなら、「リリース前に直すもの」へ移す。

- **会話を要約したページの作り方の見直し**: 初版の `agent` は、本人の確認を取らずに、作成中（WIP）のページとして作る（[requirements.md](./requirements.md) の要件 5 の 5.8・5.9）。PR #12222 で実装中の変更の提案（Change Proposal）が完成したら、ページを直接作る代わりに提案として出す形にするか、どちらにするかを管理画面で選べるようにするかを、改めて判断する（2026-11-10 にユーザーが決定）
- **Teams の `email` リアクションが未確認**: Teams が受け付けるかは実機でしか分からない（[proxy の research.md](../chat-integration-proxy/research.md)「既知の問題」3）
- **依頼のメッセージが無い依頼で、短い知らせが繰り返される**: slash command から始まった依頼など（同 4）。順 9 でスラッシュコマンドを扱うときに、あわせて見直せる
- **Mattermost で installation が複数あるとき、DM での「入力の期限切れ」の知らせが installation を引けない**（同 5）
- **通知の書き込み口と定期処理が、同じ「連携があるか」の記憶（IntegrationPresence）を共有していることを確かめる結合試験が無い**: 今は書き込み口が `createChatOutbox`（`chatOutbox`）の 1 か所だけで、通知と `agent` の答えの両方がここを通り、既定で同じインスタンスを使うので壊れていない。書き込み口が増えるときに足す
- **表示順の待ちの配線と、続けて返した 2 つの返事の順番の試験が無い**: `runtime/dependencies.spec.ts` に `onOrderingWait` の配線を確かめる試験が無く、2 つの返事を続けて返したときの順番も確かめていない。proxy の返事の経路を触るときに足す

## Scope

- **In**: 要件 1〜16（`requirements.md`）のすべて
- **Out**: Gen 1（`apps/slackbot-proxy`、`packages/slack`）の変更 / Chatwork と Google Chat / 公式アプリ審査 /
  Cloudflare Workers 向けの 2 つ目のビルド（決定 10 で不採用）

## Constraints

- **要件 ID を振り直さない。** テストとタスクが番号を直接参照するため（`.claude/rules/spec-lifecycle.md`）
- **契約の変更は 3 spec すべてに効く。** `protocol` の design を変えたら `proxy` と `app` を必ず再確認する。管理画面は `@growi/chat` の型を読むので、`chat-integration-admin-ui` も確かめる
- **Gen 1 には手を入れない**
