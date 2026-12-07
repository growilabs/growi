# Technical Design — chat-integration-app

> umbrella spec: [chat-integration](../chat-integration/)。要件は umbrella の `requirements.md` が持つ。
> 通信契約・署名・チャンネル権限の判定は [chat-integration-protocol](../chat-integration-protocol/) が持つ。
> 設計判断の根拠（決定 1〜10）は umbrella の `research.md`。

## Overview

**Purpose**: GROWI 本体の Gen 2 連携。proxy から届くコマンドを既存の機能（検索・ページ作成・権限判定・GROWI の AI Agent）へつなぎ、
GROWI 内のイベントを通知として送り、チャットの利用者を GROWI ユーザーへ紐付ける。`agent` の依頼は受け付けた後で AI を動かし、答えをあとから proxy へ送る。

**Impact**: `apps/app/src/features/chat-integration/` に置く。feature の外の既存ファイルの変更は、**通知の配り口と、保存時に宛先を指定する経路**（要件 2.2）、
メモ置き場のパスの決まりの共有（`features/ai-tools/suggest-path` の `memoAreaPath`）、AI の部品を起動時に読み込まないことの検査（`features/mastra` の `no-eager-ai-imports.spec.ts`）。
**Gen 1（`packages/slack` と既存の `slack-integration`）には手を入れない。**

### Non-Goals

- チャットサービスとのやり取り（`chat-integration-proxy`）
- 通信契約・署名・権限判定そのもの（`chat-integration-protocol`）
- GROWI の検索の索引・クエリ・スコアリングの変更
- 既存のページ作成の処理そのものの変更
- GROWI の AI Agent そのもの（道具、指示文、言語モデルの選び方、利用量の記録の区分）の変更
- 要約のページを作る前の確認、変更の提案（Change Proposal）として出すこと、管理者が決める `agent` の回数の上限

### 固定リンクが見つからない場合の表示（要件 6.8 のために受け入れる変化）

固定リンク（ページをパス以外の識別子で指す URL）を貼ったとき、対象が見つからない場合と、見つかったが非公開だった場合を応答の違いから見分けられないようにする（要件 6.8）ため、**固定リンクで対象が見つからない場合もチャンネルへ表示が付くようになる**（今までは何も投稿されなかった）。

ページが無い場合と、公開範囲を絞ったページの場合に表示される内容は「ページが存在しないか、非公開のページです」という同じ固定文言で、実在パスや個別の識別子は一切含まない。公開範囲が「公開」のページは、ログインが必要な GROWI なら題名と更新日時だけ（要件 6.9・6.10）、ログインしていない人も読める GROWI なら全部（要件 6.2）を表示する。詳細な設計判断とインターフェイスは下記「LinkPreviewMapper（URL の展開の応答）」を参照。

> **「呼ぶだけ」では済まない。** 検索結果を**返す前の絞り込み**と、ページ作成の**権限判定と重複の事前確認**は
> **この feature が持つ**（下記「既存の機能を呼ぶだけでは要件を満たせない」）。

---

## Boundary Commitments

### This Spec Owns

- `CommandEndpoint` — proxy から届くコマンドの処理（要件 3.6/3.7, 4, 6, 14.2, 15.3, 15.20）
- **`agent/`** — `agent` の受け付け・実行・答えの書き留め、会話の要約とページの作成、止まった実行の掃除（要件 5.8–5.12, 5.17, 5.18, 15.2–15.4, 15.6, 15.10, 15.12, 15.14, 15.18）
- **`content/`** — GROWI が送り出す中身の組み立てと、公開範囲による絞り込み（要件 2.1–2.3, 3.6, 3.7, 3.9, 6.2, 6.3, 6.9–6.12, 14.2, 14.6）
- **`ProxyClient`** — GROWI から proxy へ送る唯一の口
- `ChatOutbox` と `OutboxDispatcher` — 種類つきの書き留めと送り手。Gen 2 の宛先への通知と、`agent` の答え（要件 2, 12.3, 15.6, 15.11）
- `IntegrationPresence` と 2 つの定期処理（書き留めの送信と止まった `agent` の実行の掃除、解除済みの連携の掃除）— 連携が無い GROWI で問い合わせを飛ばすことと、掃除の頻度（要件 2.7–2.11, 9.8）
- `DestinationRegistry` — 宛先の集合（Gen 1 / Gen 2 を種類で分岐しない。要件 12.2）
- `ChatAccountLink` — チャット利用者と GROWI ユーザーの紐付け（要件 7）
- `KeyStore`（GROWI 側の実装）— 自分の鍵と proxy の公開鍵（要件 9.5, 10.5）
- 管理画面と個人設定（要件 1.3, 11, 12.4, 12.5, 7.7）、保存時の通知先の選択部品（要件 2.2, 2.12–2.14）、アカウントの紐付けの承認画面（要件 7.9–7.12）、関係の「接続が切れている」表示（要件 9.9–9.12）
- **GROWI 側の新しいデータの一覧と、その消し方**

### Out of Boundary

- **Gen 1 の実装。** `packages/slack`、`slack-integration.ts`、`slack-command-handler/*`、
  `User.slackMemberId` — いずれも読むだけで変更しない
- GROWI の検索の索引・クエリ・スコアリング、既存のページ作成の処理そのもの
  （**返す前の絞り込みと、ページ作成の権限判定・重複の事前確認はこの spec が持つ**）
- **`features/mastra` の中身**（`growiAgent`、道具、会話の記録、AI が使えるかの判定）。この feature は呼ぶだけである

### Allowed Dependencies

| 依存先 | 制約 |
|---|---|
| `@growi/chat` | 契約型・権限判定は `index.ts` から、署名は `server.ts` から。**client 側は `index.ts` だけ** |
| GROWI 既存の検索サービス・ページ作成・権限判定 | 呼ぶ。**返す前の絞り込みはこの spec が足す**（実装は変えない） |
| `features/mastra`・`features/ai-usage` | 静的に値として import してよいのは、AI が有効かの軽い判定（`is-ai-enabled`）だけ。型は `agent/growi-ai-gateway-types.ts` が `import type` で読む。それ以外（`mastra-modules`・`get-or-create-thread`・`effective-model-key`・`resolve-provider-options`・`ai-usage`）は、`agent/load-growi-ai-runtime.ts` が dynamic import で読み込む `agent/growi-ai-runtime.ts` の中だけで読む。**`features/mastra` から chat-integration への import は作らない**（`no-eager-ai-imports.spec.ts` が chat-integration のファイルの名前を挙げて検査するのは除く） |
| `features/ai-tools/suggest-path` | メモ置き場のパスの決まり `memoAreaPath`（`server/services/memo-area-path.ts`）だけを読む |

### Revalidation Triggers

- `@growi/chat` の契約が変わったとき
- GROWI 本体の検索・権限判定の呼び出し契約が変わったとき（要件 3.6 / 3.7 が影響を受ける）
- proxy の署名の検査が、署名を受け付けないとき 401 以外を返すようになったとき（`ProxyCallFailure` の `rejected` の判定を見直す。「管理画面の関係の状態」参照）
- `chat-integration-proxy` の能力表・通知契約が変わったとき（下記「OAuth install `state` の発行・照合（task 9.0 で決着）」を参照）
- `@growi/chat` の `CommandResponse`（`link-preview` kind）に「見つからない」を独立に表現するフィールド（例: `notFound: boolean`）が将来追加された場合、`buildLinkPreview` が固定文言を `path` に入れて表現している今のやり方は不要になるため見直すこと（下記「LinkPreviewMapper」参照）
- `resolvePageFromUrl` の固定リンク判定（`PAGE_ID_PATTERN`。末尾セグメントが24桁16進文字列かどうかで判定している）の意味が変わった場合（例: 別の識別子形式を追加する）、`LinkPreviewMapper` 側のロジックも合わせて確認すること
- GROWI のページの階層と公開範囲の決まり（子のページを親より広く公開できない、という正規化）や、「公開」の意味が変わったとき、`buildLinkPreview` が公開範囲が「公開」のページについてログインが必要な GROWI でも出す題名と更新日時が、何を漏らしうるかを見直すこと。固定リンクでパス全体を出すように変える提案が出たときは、research.md の「固定リンクで出すのは、パス全体ではなく題名だけ」（祖先の名前が漏れうる）を先に読むこと
- outbox の行を書く場所が `chatOutbox.enqueue` のほかに増えたとき。その場所でも `IntegrationPresence.markPresent` を呼ばないと、書き留めたプロセスが覚えた「無い」のせいで送信を飛ばし、要件 2.8 が崩れる（下記「連携が無い GROWI では問い合わせない」）
- proxy へ通知を送る経路が `drain` のほかに増え、その経路が outbox の行を通らないとき。連携があるかの判定が、その経路で送るものを見落としうる
- `chat_relations` の行を、解除のときに残さず消すように変えたとき。連携があるかの判定は解除済みの行も数えることで掃除の対象を見つけているので、判定と掃除の両方を見直す
- `AgentCommandRequest`・`AgentAnswer`・`ConversationResult`・`ChannelRef`・`RelationSettings` の形、または `command-answer`・`conversation` の口の本文の形が変わったとき。`agent/`・`outbox/command-answer-deliverer.ts`・`proxy-client.ts`・`settings/` を確かめ直す（proxy の側も同じ契約を読む）
- **Gen 2 をリリースした後で、protocol の契約（口・本文の形・コマンドの語彙）を変えるとき** — この設計は、Gen 2 が未リリースであることを前提に、版の違う proxy と GROWI が混ざる組み合わせを扱わない。リリースした後の契約の変更では、片側だけを更新した組み合わせでの振る舞いを決める
- 書き留めの `kind` が増えたとき、または取り直しの時間（`CLAIM_STALE_AFTER_MS`）・定期処理の間隔・覚えている答えの期限（`PRESENCE_ANSWER_TTL_MS`）を変えたとき。要件 2.9・2.11 の時間の約束を計算し直す（下記「通知を 2 段に分ける」）
- 実行の上限（`AGENT_RUN_TIMEOUT_MS`）、止まった実行とみなす時間（`STALE_AGENT_REQUEST_AFTER_MS`）、定期処理の間隔のどれかを変えたとき。要件 15.10 の例外（上限の前にページの作成を始めていれば、作り終えたのが上限の後でも `page-created`）が効く時間の幅と、同じ利用者が `busy` で断られる最長の時間が変わる（下記「RunAgentRequest」）
- `features/mastra` が `RequestContext` の形、`getOrCreateThread` の引数、会話の id の検査、`generate` の打ち切りの振る舞い（例外にせず返す）、ページを読む道具の登録の名前を変えたとき。`agent/growi-ai-runtime.ts` と `agent/growi-ai-gateway.ts`（`agent/opened-pages.ts` を含む）の両方を確かめ直す

### proxy にまたがる制約 — 「黙って何も投稿しない」判定を復活させない

**この制約は `chat-integration-proxy`（別の sub-spec）の実装に対するものであり、この spec 自身の実装を変える話ではない。** proxy 側の変更を検討する人は、着手する前にここを読むこと。

`chat-integration-proxy` は今、GROWI からの応答が `link-preview` 以外（`kind: 'error'`）だったとき、チャンネルには何も投稿しない（`command-flow.ts` のコメント: 「リンクが貼られるたびに毎回文句を言うより、黙って何もしない方がよい」という判断）。

本 spec の実装により、固定リンクで対象が見つからない場合も `kind: 'link-preview', restricted: true` を返すようになったため（要件 6.8、下記「LinkPreviewMapper」参照）、**GROWI のドメインの URL で、末尾が固定リンクの形（24桁16進文字列）でありさえすれば、実在しないページでも表示が付くようになった。** これは要件 6.8（対象の有無を応答の違いから見分けられないようにする）を守るために避けられない結果であり、意図した変化である。

**この「表示が付くようになった」ことを理由に、`chat-integration-proxy` 側で「黙って何も投稿しない」判定を固定リンクにも復活させる変更が提案されたら、要件 6.8 を壊すため差し戻すこと。** 見分けられない応答を proxy 側で再び選別してしまうと、パス形式 URL とは違う経路で「対象が存在するかどうか」が推測できる状態に逆戻りする。

### OAuth install `state` の発行・照合（task 9.0 で決着）

`chat-integration-proxy` の実装（task 8.4/8.5）で見つかった隙間——Slack/Discord の OAuth 折り
返し（`routes/install-routes.ts`）が `code` だけで受け付けており、Gen 1 の `GET /oauth_redirect`
が持っていた CSRF 対策の `state` 検査に相当するものが無かった——について、**発行元はこの spec
（chat-integration-app / 管理画面）と決定した**（2026-09-07）。

**実装済みの範囲（この spec が持てる、自己完結した半分）**: `server/oauth-install-state/` に、
`state` の発行（`issueOAuthInstallState`）・保持（`chat_oauth_install_states`, TTL 5 分——account-link
オーダーの 10 分より短い。OAuth の同意画面往復は数十秒〜数分で終わるため）・一度きりの照合
（`verifyOAuthInstallState`）を持つ。管理画面向けの発行口（`POST /oauth-install/state`, admin
必須）と、照合口（`POST /oauth-install/verify`, セッション不要——トークン自体が資格情報）を
`createOAuthInstallRouter` として公開済み。空・未発行・失効・二重使用のいずれも 400 で断られる
ことは `oauth-install-router.spec.ts` / `oauth-install-state-service.spec.ts` が示す。

**未接続のまま残る半分（chat-integration-proxy 側の変更が要る）**: Slack/Discord の認可画面の
リダイレクト先は `chat-integration-proxy` に固定されている（OAuth クライアントとして proxy 自身
が登録されているため）。したがって、
1. **導入 URL を誰が組み立てるか**——GROWI はどのサービスの `client_id` も持たないため、この
   spec 単独では認可 URL を作れない。proxy 側に「`state` を埋め込んだ導入 URL を返す」新しい口が
   要る。
2. **`routes/install-routes.ts` が受け取った `state` をどう GROWI の `verify` に渡すか**——proxy
   からのサーバー間呼び出しにせよ、ブラウザを GROWI へ再リダイレクトするにせよ、`@growi/chat` に
   新しい契約（chat-integration-protocol の管轄）を追加する判断が要る。

この 2 点は `chat-integration-proxy` の実装に手を入れる別タスクであり、この spec の境界
（`AdminChatIntegration`）の外にあるため、ここでは実装しない。着手する側は、上の「実装済みの
範囲」にある `issueOAuthInstallState` / `verifyOAuthInstallState` をそのまま呼び出せばよく、
GROWI 側の状態管理を作り直す必要はない。

---

## File Structure Plan

```
apps/app/src/features/chat-integration/
├── server/
│   ├── command/
│   │   ├── command-endpoint.ts        # CommandRequest の種類ごとの処理。agent は権限と紐付けの関門の後で agent/ へ渡す
│   │   ├── perform-write-command.ts   # ページ作成の権限判定・重複の事前確認・作成・監査の記録（create-page と要約のページ）
│   │   └── resolve-actor.ts           # actor → GROWI ユーザー + 所属グループ
│   ├── agent/                         # ★ agent の依頼（要件 15、5.8–5.12・5.17・5.18）
│   │   ├── index.ts                   # 外へ出すのは handleAgentCommand・agentRequestRunnerFor・型の AgentRequestRunner
│   │   ├── handle-agent-command.ts    # AI が使えるかの関門と、実行中の行の挿入。応答の後で実行を始める
│   │   ├── run-agent-request.ts       # 種類の判断から答えの書き留めまで（createAgentRequestRunner）
│   │   ├── agent-request-runner-for.ts # 本番の実行役の組み立て（最初の実行のときに 1 回だけ作る）
│   │   ├── agent-answer.ts            # 実行の結果を AgentAnswer にする純粋関数（上限への切り詰め）
│   │   ├── record-agent-answer.ts     # 答えを書き留める → 行を done にする（実行役と掃除が共通で使う）
│   │   ├── sweep-stale-agent-requests.ts # 止まった実行の掃除（定期処理がこのファイルを直接読む）
│   │   ├── growi-ai-gateway.ts        # AI の入口: 3 つの操作の手順・打ち切りの判定・出典の作成。features/mastra を値として読まない
│   │   ├── growi-ai-runtime.ts        # AI に触れる唯一のモジュール。dynamic import でだけ読み込まれる
│   │   ├── load-growi-ai-runtime.ts   # growi-ai-runtime.ts を dynamic import する読み込み役
│   │   ├── growi-ai-gateway-types.ts  # GrowiAiGateway などの型だけ（import type）
│   │   ├── conversation-thread-id.ts  # 会話の id の計算（純粋関数）
│   │   ├── opened-pages.ts            # 道具が開いたページ → 出典（純粋関数）
│   │   ├── summary-page.ts            # 要約のページの作成
│   │   ├── summary-page-path.ts       # パスと公開範囲の決定（純粋関数）
│   │   └── models/chat-agent-request.ts # 実行中の依頼
│   ├── content/                       # ★ GROWI が送り出す中身を組み立てる
│   │   ├── index.ts                   # この層の公開窓口
│   │   ├── notification-content.ts    # 6 イベントぶんの文面（要件 2.1・2.2）
│   │   ├── search-result-mapper.ts    # 検索結果 → SearchResultItem（要件 3.9）
│   │   ├── link-preview-mapper.ts     # ページ → 要約（要件 6.2・6.3・6.6–6.12）
│   │   ├── title-from-path.ts         # ページの題名 = パスの最後の部分（要件 3.9・6.10）
│   │   ├── help-content.ts            # このバージョンが提供するコマンド（要件 14.2・14.6）
│   │   ├── viewer-page-filter.ts      # ★ 「この利用者が見てよいか」（要件 3.6・3.7）
│   │   └── public-page-filter.ts      # ★ 「誰でも見られるページか」（要件 2.3・6.3・6.9・6.12）
│   ├── outbox/                        # ★ 種類つきの書き留めと送り手（要件 2.4–2.6・2.10・2.11・15.6・15.11）
│   │   ├── index.ts
│   │   ├── chat-outbox.ts             # enqueue（書き留めて、送り手に requestDrain を頼む）
│   │   ├── outbox-dispatcher.ts       # 取る、送る、送り直す。送る部分は種類ごとの表で受け取る
│   │   ├── coalescing-runner.ts       # requestDrain の「同時に 1 つだけ、走っている間の頼みは後の 1 回にまとめる」
│   │   ├── deliverers.ts              # 種類ごとの送り方の表 OUTBOX_DELIVERERS（単一の宣言）と、送り手の唯一のインスタンス
│   │   ├── command-answer-deliverer.ts # 答え 1 件の送り方
│   │   ├── outbox-dispatch-cron.ts    # 5 分に 1 回、連携があれば掃除 → requestDrain（要件 2.7・2.9・2.11）
│   │   └── models/chat-outbox.ts      # chat_notification_outbox（kind つき）
│   ├── notification/
│   │   ├── notification-deliverer.ts  # 通知 1 件の送り方
│   │   └── destination-registry.ts    # 宛先の集合（Gen 1 / Gen 2 を種類で分岐しない）
│   ├── integration-presence.ts        # 「連携があるか」の判定と、答えを覚える 10 分（要件 2.7–2.9）
│   ├── account-link/
│   │   ├── account-link-service.ts    # 紐付けの開始・承認・解除
│   │   └── models/chat-account-link.ts
│   ├── settings/
│   │   ├── allowed-channels.ts        # 権限の行 ⇔ protocol の形の読み替え（toWireChannelPermission。allowedInDirectMessage を含む）
│   │   └── models/chat-channel-permission.ts
│   ├── keys/
│   │   ├── key-store.ts               # KeyStore の GROWI 側の実装
│   │   └── models/chat-integration-key.ts
│   ├── signature-guard.ts             # proxy から届くリクエストの検証（要件 10.1–10.4）
│   ├── proxy-client.ts                # GROWI → proxy の唯一の口（署名を付ける）
│   ├── pairing/
│   │   ├── pairing-endpoint.ts        # 保留中の登録コードと突き合わせて確認に答える
│   │   ├── sweep-unpaired-relations.ts # 保持期間を過ぎた解除済みの連携と、その紐付けを消す
│   │   ├── unpaired-relation-sweep-cron.ts # 1 日 1 回、ランダムに待ってから掃除を呼ぶ（要件 9.8）
│   │   └── models/pending-pairing.ts
│   ├── oauth-install-state/           # OAuth 導入 URL の state 発行・照合（task 9.0）
│   │   ├── oauth-install-state-service.ts
│   │   ├── oauth-install-router.ts
│   │   └── models/chat-oauth-install-state.ts
│   └── models/
│       ├── chat-relation.ts
│       ├── chat-notification-destination.ts
│       ├── chat-processed-request.ts
│       └── chat-request-nonce.ts
├── client/
│   ├── admin/                         # 要件 1.3, 11, 12.4, 12.5, 9.10–9.13（AdminChatIntegration.tsx。関係の状態の導き方は relation-connection-state.ts）
│   ├── components/                    # AccountLinkApproval.tsx（要件 7.9–7.12。置き場所は専用ページ）、MyChatAccountLinks.tsx（要件 7.7）
│   └── notification/                  # ChatIntegrationDestinationSelect.tsx（要件 2.2, 2.12–2.14。保存時の通知先の選択部品）
└── interfaces/
```

### Modified Files（既存）

| ファイル | 変更内容 |
|---|---|
| `server/service/global-notification/index.ts` | **Gen 2 の宛先を既存の `Promise.all` の外に足す**（Gen 1 の 2 つの宛先の呼び方には手を入れない）。種類で分岐せず `DestinationRegistry` を回す形にするのは Gen 2 側だけ（要件 12.2・12.3） |
| `server/service/user-notification/index.ts` | Slack 未設定で例外を投げる作りなので、Gen 2 の宛先だけでも成立するようにする |
| `server/routes/apiv3/`（新規 1 ファイル） | Gen 2 の受け口。既存の `slack-integration.js` は変更しない |
| `server/routes/apiv3/page/create-page.ts` / `update-page.ts`、`routes/comment.js` | **要件 2.2 の入力経路。** 現在は `isSlackEnabled` と `slackChannels`（カンマ区切りの名前）を読むが、Gen 2 は platform と channelId が要る。**Gen 1 の項目は残したまま** Gen 2 の宛先を別項目で受ける |
| `client/notification/ChatIntegrationDestinationSelect.tsx`（`SavePageControls.tsx` の 2 か所が使う。モーダルの中の方へ `openInModal` を渡す） | 保存時に宛先を選ぶ UI。Gen 2 はチャンネルを **id で選ぶ**ので、`ProxyClient` 経由で取ったチャンネルの一覧から選ばせる（自由入力は無い。出力は `{ relationId, platform, channelId }` だけで名前を含まない）。形は `GrantSelector` と同じ — **1 行のトグルのボタン**（選択件数を出す）と**チェックボックスのメニュー**（workspace ごとの見出し、`max-height` は編集画面の下端の欄で `50vh`・モーダルの中で `30vh`、中をスクロール、1 つ選んでもメニューは閉じない）。閉じている間はメニューの中身を描かない（reactstrap は閉じていてもメニューを元の場所に描くので、描くとチャンネル数だけ要素が増える）。取得できなかった workspace はボタンに警告の印、メニューに詳細を出す。キーボード: 開いたら最初のチェックボックスへフォーカスを移し、Escape で閉じてボタンへ戻す（reactstrap の a11y 処理は `role="menuitem"` を前提とするので切る）。ボタンの件数の文言は `{{selectedCount}}`（`count` は i18next の複数形のキーを要求するので使わない） |
| `pages/me/chat-integration/account-link/[token].page.tsx`（新規） | 承認画面の専用ページ。`RawLayout` で包み（サイドバー・ナビゲーションなし）、`getServerSideProps` は共通のプロパティと `translation` の i18n だけを取る。URL（`ACCOUNT_LINK_ACCEPT_PATH`）は `/me/chat-integration/account-link/:token`。Next.js は固定の経路を `[[...path]]` より優先する。`/me/*` は Express の `loginRequiredStrictly` を通る |
| `pages/me/[[...path]].page.tsx` | `chat-integration` の項目を持たない（承認画面は専用ページへ） |
| `client/components/PageEditor/EditorNavbarBottom/SavePageControls.tsx` | 選択部品の使用箇所のうち、モーダルの中の方へ `openInModal` を渡す |
| `apps/app/package.json` | `@growi/chat` を `workspace:^` で追加 |
| `apps/app/turbo.json` | **`@growi/chat#build` への依存を宣言する。** 同じリポジトリ内の build を作る依存が増えたら書き足す決まりである（`.claude/rules/project-structure.md`）。書かないと build の順序が狂い `dist/` が無い状態で型エラーになる |
| `server/crowi/express-init.js` | **`bodyParser.json` より前に** `/peer/` だけ `express.raw` を通し、**`mongoSanitize` を `/peer/` の下から外す**（上記 2 節） |
| `server/routes/avoid-session-routes.js` | `/peer/` を足して session を張らせない（上記） |
| `server/crowi/index.ts` | `setupCron` で、書き留めの定期処理（`outboxDispatchCronService`）と、その直後に解除済みの連携の掃除の定期処理を起動する（すべての定期処理を起動する 1 か所） |
| `src/migrations/20261116*` | 書き留めの既存の行に `kind: 'notification'` を補い、答えの行の一意の索引を作る（`120000`）。諦めた答えの行の 7 日の期限の索引（`130000`）。`chat_agent_requests` の索引（`140000`）。`chat_channel_permissions` の `commandName: 'keep'` の行を消す（`150000`）。下記「Data Models」 |
| `features/ai-tools/suggest-path/server/services/memo-area-path.ts` | メモ置き場のパスの決まり `memoAreaPath(user, disableUserPages)` を、suggest-path と要約のページが共有する（suggest-path の振る舞いは同じ） |
| `features/mastra/server/no-eager-ai-imports.spec.ts` | `CHAT_INTEGRATION_AI_ENTRY_ROOTS` に、AI の部品を静的に読んではいけない chat-integration のファイルを並べる。`agent/` に入口のファイルが増えたら、ここにも並べる |
| `public/static/locales/*/admin.json` | 管理画面の `agent` の行の注意書きと DM の欄の文言（`chat_integration.permissions.creates_pages_notice`・`allow_in_direct_message`）を 5 言語で持つ |
| `pages/admin/*.page.tsx`（新規） | 管理画面は feature の外に薄い受け皿が要る（Next.js の Pages Router の決まり） |
| `components/Admin/Common/AdminNavigation.tsx` | **手作業の追記が 3 か所**（`MenuLabel` の分岐、一覧、スマートフォン用の一覧）。データ駆動になっていないので漏れやすい |

---

## Components and Interfaces

| Component | File | Intent | Req Coverage |
|---|---|---|---|
| `NotificationContent` | `server/content/notification-content.ts` | 6 イベントぶんの通知の文面 | 2.1, 2.2, 2.3 |
| `SearchResultMapper` | `server/content/search-result-mapper.ts` | 検索結果を構造化データへ（日時は RFC 3339 の UTC 表記） | **3.9** |
| `LinkPreviewMapper` | `server/content/link-preview-mapper.ts` | ページを要約へ。公開範囲が「公開」でログインが必要な GROWI なら題名（パスで指す URL ならパス）と更新日時だけを返す。固定リンクで対象が見つからない／公開範囲を絞ったページの場合は見分けられない固定文言を返す | 6.2, 6.3, 6.6–6.12 |
| `DestinationRegistry` | `server/notification/destination-registry.ts` | 宛先の集合。**種類で分岐しない** | 12.2, 12.3 |
| `HelpContent` | `server/content/help-content.ts` | このバージョンが提供するコマンド。AI が使えなければ `agent` を含めない | 14.2, 14.6 |
| `ViewerPageFilter` | `server/content/viewer-page-filter.ts` | **相手による判定** — この利用者が見てよいページだけを残す | 3.6, 3.7 |
| `PublicPageFilter` | `server/content/public-page-filter.ts` | **相手によらない判定** — 誰でも見られるページか | 2.3, 6.3, 6.9, 6.12 |
| `CommandEndpoint` | `server/command/command-endpoint.ts` | proxy からのコマンドを処理。`agent` は権限と紐付けの関門の後で `HandleAgentCommand` へ渡す | 3.6, 3.7, 4.2–4.6, 6.2, 6.3, 6.6–6.12, 11.6, 14.2, 15.3, 15.20 |
| `PerformWriteCommand` | `server/command/perform-write-command.ts` | ページ作成の権限判定・重複の事前確認・作成・監査の記録。作成の選択肢（作成中・公開範囲）と、作成の直後に自動削除の期限を消すことを受け取る | 4.2–4.6, 5.9, 5.11, 5.18 |
| `ResolveActor` | `server/command/resolve-actor.ts` | actor → GROWI ユーザー | 3.6, 3.7, 4.3, 4.4, 7.6, 15.3 |
| `HandleAgentCommand` | `server/agent/handle-agent-command.ts` | AI が使えるかの関門、実行中の行の挿入、応答の後の実行の開始 | 15.4, 15.12 |
| `ChatAgentRequest` | `server/agent/models/chat-agent-request.ts` | 実行中の依頼。1 人に `running` は 1 つ | 15.12 |
| `RunAgentRequest` | `server/agent/run-agent-request.ts` | 種類の判断・答えか要約とページ・答えの書き留め。5 分の上限 | 5.8, 5.17, 15.2, 15.6, 15.10 |
| `StaleAgentRequestSweep` | `server/agent/sweep-stale-agent-requests.ts` | 止まった実行に「時間切れ」の答えを書き留めて閉じる | 15.6, 15.10 |
| `GrowiAiGateway` | `server/agent/growi-ai-gateway.ts`、`growi-ai-runtime.ts` | GROWI の AI を、紐付けた利用者として呼ぶ入口と、AI に触れる唯一のモジュール | 15.2, 15.14, 15.18 |
| `ConversationThreadId` | `server/agent/conversation-thread-id.ts` | 連携・利用者・会話の鍵から会話の id を計算する | 15.14 |
| `SummaryPage` | `server/agent/summary-page.ts`、`summary-page-path.ts` | 要約のページのパス・公開範囲の決定と作成 | 5.9, 5.10, 5.11, 5.18 |
| `AgentAnswer`（組み立て） | `server/agent/agent-answer.ts` | 実行の結果を、protocol の上限に収めた `AgentAnswer` にする | 5.8, 5.12, 15.6 |
| `ChatOutbox` | `server/outbox/chat-outbox.ts` | 種類つきの書き留め。書いたら自分のプロセスに「連携がある」の印を付け、送り手に送り始めを頼む | 2.1–2.3, 2.5, 2.6, 2.8, 2.10, 15.6 |
| `OutboxDispatcher` | `server/outbox/outbox-dispatcher.ts` | 取る・送る・送り直す・諦める。送る部分は種類ごとの表（`OUTBOX_DELIVERERS`）で受け取る | 2.4, 2.10, 2.11, 10.4, 10.7, 15.11 |
| `NotificationDeliverer` | `server/notification/notification-deliverer.ts` | 通知 1 件の送り方 | 2.4, 2.6, 10.4 |
| `CommandAnswerDeliverer` | `server/outbox/command-answer-deliverer.ts` | 答え 1 件の送り方 | 15.6, 15.11 |
| `IntegrationPresence` | `server/integration-presence.ts` | この GROWI に連携があるかを答え、その答えを 10 分覚える | 2.7, 2.8, 2.9 |
| `OutboxDispatchCronService` | `server/outbox/outbox-dispatch-cron.ts` | 5 分に 1 回、連携があれば止まった `agent` の実行を掃除し、`requestDrain` を呼ぶ | 2.7, 2.9, 2.11, 15.10 |
| `UnpairedRelationSweepCronService` | `server/pairing/unpaired-relation-sweep-cron.ts` | 1 日 1 回、ランダムに待ってから、連携があれば保持期間を過ぎた解除済みの連携を消す | 2.7, 9.8 |
| `ChatAccountLink` | `server/account-link/` | 紐付け | 7.1–7.7 |
| `KeyStore` | `server/keys/key-store.ts` | 鍵の保持と入れ替え | 9.5, 10.5, 10.6 |
| `SignatureGuard` | `server/signature-guard.ts` | 届くリクエストの検証 | 10.1–10.4 |
| `ProxyClient` | `server/proxy-client.ts` | **GROWI から proxy へ送る唯一の口**（通知・ペアリングの申請・設定の反映・鍵の登録と失効・能力の一覧・接続の状態・チャンネルの一覧・`agent` の答え・会話の求め）。署名つきの呼び出しには口ごとの打ち切り時間（`OP_DEADLINES_MS`）を付ける。**失敗の種類は粗いまま**（`unknown-relation` / `no-signing-key` / `unreachable` / `rejected` / `http-error` / `malformed-response`）。`rejected` は署名付きの呼び出しが 401 で答えられたとき — proxy は署名を受け付けなかった理由を返さない（呼び出す側が関係の有無を探れないため）ので、理由は分からない。**受け取った応答は必ず検査関数を通す**（`parseNotificationResult` / `parsePairingResult` ほか。応答に署名は付かず、`ChannelInventory` は通知の宛先を判定する唯一の材料、`PairingResult` は関係と相手の鍵になるので、壊れた値が入ると後から原因を辿れない） | 1.3, 1.4, 2.1–2.6, 5.7, 9.5, 10.1, 10.5, 11.1, 11.2, 11.4, 15.6, 15.19 |
| `PairingEndpoint` | `server/pairing/pairing-endpoint.ts` | 所有確認に答える | 9.2, 9.3 |

---

### CommandEndpoint

```typescript
export interface ResolvedActor {
  /**
   * 紐付いていない、**または GROWI ユーザーとして操作できる状態にない**ときは `null`。
   * 「行が引けたか」ではなく「操作してよいか」で決める（下記）
   */
  readonly user: IUser | null;
  readonly userGroups: ReadonlyArray<ObjectIdLike>;   // `user` が null なら空
  /** 断る理由。**利用者に返す案内が違うので 1 つに丸めない** */
  readonly writeDenied: 'not-linked' | 'read-only' | 'inactive' | null;
}

export interface CommandEndpoint {
  handle(request: CommandRequest): Promise<CommandResponse>;
  /** `ChatAccountRef` に workspace の軸は無いので、`relationId` も受け取る（一意キーに入っているため） */
  resolveActor(relationId: string, actor: ChatAccountRef): Promise<ResolvedActor>;
}
```

- Preconditions: 署名の検証を通過している。`agent` 以外のコマンドは `(relationId, requestId)` の重複判定（`chat_processed_requests`）も通過している。`agent` は実行中の行の一意の索引で再送を見分ける（下記「HandleAgentCommand」）
- Preconditions: **`handle` の冒頭で `@growi/chat` の `judge` を `CommandEnvelope.channel` で通す**（要件 11.3）
- Postconditions: 例外を投げず、必ず `CommandResponse` を返す
- Invariants: **`resolveActor` が `user: null` のときは書き込みを実行しない**（要件 4.4 / 7.6）
- Invariants: **`writeDenied` が `null` でないときは書き込みを実行しない。**
  `'not-linked'` は要件 7.6 の案内（`account-link-required`）へ、`'read-only'` は `forbidden` へ落とす

#### `resolveActor` は「行が引けたか」では決められない（実コードで確認）

**紐付けの行が引けても、その GROWI ユーザーが操作してよいとは限らない。**
GROWI が画面からの操作に対して掛けている確認が 2 つあり、どちらも `chat_account_links` には現れない。

| 確認 | 実コード | 落ちる状態 |
|---|---|---|
| **利用者の状態が「有効」であること** | `middlewares/login-required.ts:45-47` が `status === UserStatus.STATUS_ACTIVE` の人だけ先へ通す | 承認待ち(1) / 停止(3) / 削除(4) / 招待中(5)（`models/user/conts.ts:1-8`） |
| **読み取り専用でないこと** | `middlewares/exclude-read-only-user.ts:20-29` が `user.readOnly` なら断る | 読み取り専用の利用者 |

実際の並びは `accessTokenParser → loginRequiredStrictly → excludeReadOnlyUser → addActivity`
（`routes/apiv3/page/create-page.ts:301-306`）。

**この 2 つを落とすと、GROWI の画面からは何もできない人が、チャットからだけは操作できる。**
停止した人・退職して削除扱いにした人が**ページを作れ、その人の閲覧権限で検索できる**。
検索結果は本人宛ての返事（本人にだけ見えるメッセージか、本人への DM）で届くが、**GROWI の画面では読めなくなったはずの人が、その人の権限で読めたページのパスとタイトルを受け取る。**
運用者から見て食い違いに気づく手がかりが無い。

**3 つ目がある — この GROWI が、ログインしていない相手に何かを見せる設定かどうか。**
`loginRequired` はログインしていない相手を通すかどうかを `crowi.aclService.isGuestAllowedToRead()` で
決めている（`middlewares/login-required.ts:56-59`）。この関数は `security:wikiMode` が `private` なら偽、
そうでなければ `security:restrictGuestMode` が `Readonly` のときだけ真を返す（`service/acl.ts:50-67`）。
つまり**閉じた運用の GROWI では、ログインしていない相手は公開ページであっても 1 枚も読めない。**

要件 3.7 の道（`user: null` なら公開ページだけを返す）は、この設定を一度も見ていない。
**紐付けていない人が検索を打つと、閉じた GROWI でも公開扱いのページのパスとタイトルが
全部その人に届く。** 結果は本人宛ての返事で届くが、受け取るのは GROWI にログインしていない人（アカウントを持っていない人も含む）である。
**「GROWI にログインできない人には何も見せない」という運用者の設定が、チャット経由でだけ効かない。**

GROWI 自身は、外の相手にページの中身を見せる口ではこの設定を必ず見ている —
`routes/ogp.ts:152-153` は `isGuestAllowedToRead()` が偽なら `This GROWI is not public` と断る。
**チャットの検索とリンクの展開は、まさに同じ性質の口である。**

→ **`resolveActor` の後条件**:
- `status !== STATUS_ACTIVE` なら **`user` を `null` として扱う**（読み取りも紐付いていない扱いになる）。
  ただし **`writeDenied: 'inactive'`** を立て、案内を分ける — その人は既に紐付けているので、
  「紐付けが要る」と返してリンクを開かせても何も変わらない。
  **「あなたの GROWI ユーザーはいま利用できません」**と返す
- `user.readOnly` が真なら `user` は返すが **`writeDenied: 'read-only'`** を立てる（検索は本人の権限で通す）
- **`user` が `null` で、かつ `aclService.isGuestAllowedToRead()` が偽なら、読み取りも実行しない。**
  検索もリンクの展開も行わず、要件 7.6 の案内（`account-link-required`）を返す
- 条件は自前で書かず、`excludeReadOnlyUser` と同じ判定を**1 か所から共有する**
  （`.claude/rules/coding-style.md`「枠組みに寄った包み込みから素の関数を切り出す」）

**`PublicPageFilter` を呼ぶ側も、閉じた GROWI での扱いを決める。**

| 呼ぶ側 | 閉じた GROWI ではどうするか |
|---|---|
| 通知（要件 2.3） | **そのまま出す。** 宛先は管理者が設定したものなので、運用者が意図して外へ出している |
| リンクの展開（要件 6.2・6.3・6.9〜6.12） | **公開範囲が「公開」のページは、題名（パスで指す URL ならパス）と更新日時だけにする。** 本文の冒頭とコメント数は出さない。URL を貼った本人が中身を知っていても、チャンネルの全員がそうとは限らない。題名と更新日時は、その GROWI にログインできる人なら誰でも見られるので出す。**公開範囲を絞ったページはパスだけ**（固定リンクなら固定文言）。理由は research.md の「URL の展開で題名を出すのは、公開範囲が「公開」のページに限る」 |

#### 既存の機能を呼ぶだけでは要件を満たせない（実コードで確認）

**検索（要件 3.6 / 3.7）** — `searchKeyword` を 5 引数で正しく呼んでも足りない。
絞り込みを作っている `filterPagesByViewer`（`server/service/search-delegator/elasticsearch.ts:1331-1398`）は
2 つの設定値で分岐し、**その既定値は両方 `false`**（`config-manager/config-definition.ts:809-814`）。
既定のままだと `showPagesRestrictedByOwner` と `showPagesRestrictedByGroup` が真になり、
**`user` と `userGroups` を見る分岐に一度も入らない。** 除かれるのはリンクを知っている人だけが読めるページだけで、
`canShowSnippet`（`search.ts:869-896`）は本文の抜粋を消すだけなので**パスとタイトルは残る**。

**Gen 2 の検索結果は、検索した本人に届く。** 届けてよいのは、その本人に紐付いた GROWI ユーザーが読めるページだけである。
Gen 1 の `/growi search` は既定設定のまま非公開ページのパスをチャンネルに出しており
（`slack-command-handler/search.js:48-63` は `formatSearchResult` すら通っていない）、
**「Gen 1 の呼び方を正す」だけでは同じ状態が残る。**

→ **この feature が、返す前にページごとの公開範囲を見て落とす段を持つ。** ただし次の 3 つを決めないと実装できない。

**規則** — **`PageQueryBuilder.addConditionToFilteringByViewer` と同じ判定にする。**
**ただし第 3 引数（`includeAnyoneWithTheLink`）は既定の `false` のまま呼ぶ。**
参照実装として名前を挙げた `Page.isAccessiblePageByViewer` は `true` を渡しているので、
**そのまま写すと、リンクを知っている人だけが読めるページが、リンクを知らない検索者にも届く。**
一番近く見える `canShowSnippet`（`search.ts`）を写してはいけない — **両方向に間違っている**。
特定ユーザー限定（`GRANT_SPECIFIED`）は 4 つの分岐のどれにも当たらず最後の `return true` に落ちて**素通り**し、
グループ限定は `grantedGroups` の中身が `{ type, item }` の形なのに 24 桁の ID 文字列と比べているので**常に一致せず、
メンバー本人でも落ちる**。後者は安全な側に外れているため誰も気づいておらず、確かめるテストもリポジトリにない。

**材料** — **検索結果だけでは判断できない。** `createSearchQuery` が取り出すのは `path` / 各種の件数 /
`updated_at` / `tag_names` / `comments` だけで、`grant` も `grantedUsers` も `grantedGroups` も含まれない。
判定にはページ本体が要る。ヒットした id をまとめて 1 回問い合わせる — `Page.find({ _id: { $in: ids } }).and(generateGrantCondition(user, userGroups))`。
**`findPageListByIds` に絞り込みを足さない** — これは GROWI の通常の検索も使う共有の関数なので、
足すと本体の検索結果まで変わり Non-Goals に反する。`generateGrantCondition` は `export` されているので単体で使える。

**件数と順位** — `limit` 件取ってから落とすと、利用者が求めた件数に届かず `SearchResultItem.rank` に穴が空く。
proxy はこの `rank` を `weight / (k + 順位)` に入れて複数 GROWI の結果を混ぜるので、穴がそのまま最終的な並びに効く。
**`limit` の 3 倍を取ってから落とし、落とした後に順位を 1 から振り直す。** 3 倍でも足りなければ足りないまま返す。

**ページ作成（要件 4.5 / 4.6）** — `pageService.create`（`server/service/page/index.ts:4840`）が見るのは
パスの重複と公開範囲の整合性だけで、**「この人がここに書いてよいか」は判定していない**。
その判定は呼び出し口（`routes/apiv3/page/create-page.ts`）にあり、並びは
`accessTokenParser`（`:301`）→ `loginRequiredStrictly` → `excludeReadOnlyUser` → `addActivity` である。
`isCreatablePage` は middleware ではなく `determinePath` の中で呼ばれる素の関数である（`:75`, `:95`）。
またパス重複時の例外は `Error('Cannot process create')` という汎用のもので、**他の失敗と区別できない**。

→ **この feature が `isCreatablePage` と作成権限の判定、パス重複の事前確認を行い、
`path-conflict` と `forbidden` を区別して返す。**

**監査ログ（要件 7 の目的文・Adjacent expectations）** — GROWI が「誰が何をしたか」を記録するのは
サービスの中ではなく**入口の route** である。`create-page.ts` は `addActivity`（`:298`, `:304`）で
`res.locals.activity` を作り、作成の後に
`activityEvent.emit('update', res.locals.activity._id, { action: ACTION_PAGE_CREATE, contributor: req.user, ... })`
を出している（`:238-245`）。**`pageService.create` を直に呼ぶと、この経路をまるごと飛ばす。**

umbrella の `requirements.md` は Adjacent expectations に
「チャット経由の操作も他の操作と同じように記録されることを期待する」を挙げており、要件 7 の目的文も
「ページの履歴と**監査ログ**で追える」ことを掲げている。今のままだとページの履歴（revision の作者）には
残るが監査ログには残らない。**チャット経由は GROWI の外から入ってくる書き込みなので、
画面からの操作より記録が要る経路である。**

→ **書き込みを行うコマンド（`create-page` と、`agent` の要約のページの作成）は、route と同じ形で Activity を出す。**
ただし**`addActivity` を middleware としては使わない**（下記）。

**`addActivity` はリクエストが届いた時点で `req.user` を読む**（`middlewares/add-activity.ts:36-42` が
`{ ip, endpoint, userId: req.user?._id, username: req.user?.username, createdAt }` を組み立てて預ける）。
**この口ではその時点の `req.user` は空である** — 誰が操作したかは署名付きの本体に入っていて、
`resolveActor` が処理の中で初めて解決するからである。並びに置くと `userId` も `username` も
入らないまま行が確定し、`apps/app/.claude/rules/activity-recording.md` の Rule 1 が
「操作者が抜けた行は通知一覧を壊した（#11510）」と名指ししている形になる。
**行はできるので、動かして眺めても壊れているように見えない。**

→ **`resolveActor` で操作者が決まった後に、自分で文脈を組み立てて `beginActivity()` を呼ぶ。**

```typescript
// router の入口で 1 度取って持ち回る（beginActivity を呼ぶのは処理の後半なので）
const requestArrivedAt = new Date();
// ...

// 操作者が決まってから。応答を返す前に emit する（Rule 1）
const { activityId } = beginActivity({
  ip: req.ip, endpoint: req.originalUrl,
  userId: actor.user._id.toString(), username: actor.user.username,
  createdAt: requestArrivedAt,     // 到着時刻。beginActivity を呼ぶ時刻ではない
});
try {
  // ... 書き込み ...
  activityEvent.emit('update', activityId, { action, contributor: actor.user, ... });
}
finally {
  // emit に届かなかったすべての道で消す（下記）
  pendingActivityContext.clear(activityId);
}
```

**`beginActivity` を呼んだら、必ず `take()` か `clear()` のどちらかで終わる。** これが不変条件である。

`beginActivity` は process の中の `Map` に文脈を預けるだけで、
**時間による掃除も古い順の追い出しも意図的に置かれていない**（`pending-activity-context.ts` の注記）。
成り立っているのは、既存の 2 か所がどちらも後始末を対にしているからである
（手本の `service/page/index.ts` の `revertDeletedPage` は `pendingActivityContext.clear(activityId)` を呼び、
「これが無いと `res` の後始末が無いこの経路では文脈が永久に残る」と理由まで書いている）。

**`CommandEndpoint` は例外を投げず必ず `CommandResponse` を返す**ので、`path-conflict` や `forbidden` は
**ふつうに起きる正常な失敗**である。そのたびに `Map` の項目が 1 つ残り、
proxy は届かなかった要求をやり直すので**失敗は繰り返し届く**。
時間で消える仕組みが無いため、この漏れは process を再起動するまで戻らない。

- **切り出す必要は無い。** `beginActivity` と `registerFailsafeFinalizer` は
  `~/server/service/activity/index` から**既に素の関数として出ている**（`add-activity.ts:5-8, 50-55`）。
  決めるのは「どう呼ぶか」だけである。この形は規則も逃げ道として用意していて、
  手本が 2 つある（`routes/apiv3/import.ts` + `import-executor.ts`、`service/page/index.ts` の `revertDeletedPage`）
- **断った要求（`not-linked` / `read-only`）は記録しない。** 規則の並び
  （認可の確認 → `addActivity` → 入力の検査）が「認可で断った要求は記録しない」方針だからである。
  この口では認可にあたる判断が middleware ではなく処理の中にあるので、明示的にそう決める
- **失敗した書き込み（`path-conflict` など）は `ACTION_UNSETTLED` として残す。**
  `CommandEndpoint` は「例外を投げず必ず `CommandResponse` を返す」ので応答は 200 になり、
  規則の失敗検知（`statusCode >= 400` と接続の切断）は**この口では一度も働かない**。
  その行を書くのは `recordFailsafeAttempt(activityId, context)` で、通常はこれを
  `registerFailsafeFinalizer` が `res` の出来事から呼ぶ。**`res` の仕組みを使わないと決めた以上、
  自分で `recordFailsafeAttempt` を呼ぶ**（`clear()` の前に）
- **チャット経由であることと発言元のチャンネルを残す。** protocol 側も `CommandEnvelope.channel` を
  残す価値の 1 つとして監査ログを挙げている

**要約のページ（要件 5.9〜5.11・5.18）** — `agent` が作る要約のページも、`create-page` と同じ
`performWriteCommand`（`command/perform-write-command.ts`）を通る。権限の判定・パス重複の事前確認・監査の記録は
`create-page` と同じに効き、作成者は依頼した人である（下記「SummaryPage」）。

**再送への応答**: 処理済みの `(relationId, requestId)` には**1 回目の `CommandResponse` をそのまま返す**。
これをしないと 2 回目が `path-conflict` になり、利用者がページのリンク（要件 4.2）を受け取れない。
`agent` はこの記録（`chat_processed_requests`）を通らず、実行中の行の一意の索引で再送を見分ける（下記「HandleAgentCommand」）。

---

### `agent` の依頼（要件 15、要件 5.7〜5.18 の GROWI の受け持ち）

`agent` は、proxy が GROWI へ送り GROWI が 10 秒以内に応答する一往復の中では終わらない。GROWI は関門を通った依頼に `accepted` を返し、AI の実行は応答の後で行う。
答えは書き留め（`kind: 'command-answer'`）に入れ、GROWI から proxy への口 `command-answer` で送る。要約の依頼では、GROWI が口 `conversation` で会話を求める。

- 宛先は proxy が持ち、会話の id は GROWI が計算する。GROWI は答えの宛先も、読む会話の場所も指定しない（送るのは元の依頼の `requestId` だけ）
- 答えの送り方は通知と同じ書き留めと送り手を使う（下記「通知を 2 段に分ける」）。インターネットから GROWI へ届く経路は要らない（要件 15.19）
- `agent` を許すかは、ほかの書き込みのコマンドと同じく権限の行で決まる（`writes: true`）。設定の行が無い連携では断られる
- AI が使えない GROWI でも、`search` と `create-page` の経路は AI の判定を通らない（要件 15.20）

```mermaid
sequenceDiagram
    participant P as Proxy
    participant E as CommandEndpoint
    participant H as HandleAgentCommand
    participant R as RunAgentRequest
    participant A as GROWI AI
    participant O as ChatOutbox
    P->>E: command agent
    E->>E: channel permission and account link
    E->>H: linked user
    H->>H: AI ready and insert running row
    H-->>P: accepted
    H->>R: start after response
    R->>A: classify
    alt question
        R->>A: answer with memory
    else summary
        R->>P: conversation
        P-->>R: messages and range
        R->>A: summarize
        R->>R: create WIP page
    end
    R->>O: enqueue command answer
    R->>R: row done
    O->>P: command answer
    P-->>O: delivered
```

#### 依頼の行の状態（`chat_agent_requests`）

```mermaid
stateDiagram-v2
    [*] --> running: accepted
    running --> done: answer enqueued
    running --> done: failure answer enqueued
    running --> done: stale sweep
    done --> [*]: expires 24h after start
```

- `running` の行は、GROWI ユーザーごとに 1 つだけ存在できる（`userId` に `state: 'running'` で絞った一意の部分索引）。連携をまたいで数える。これが要件 15.12 の判定になる
- 1 件の依頼に書き留められる答えは 1 つだけである。書き留めの collection の、`kind: 'command-answer'` の行に限った `(relationId, requestId)` の一意の部分索引がこれを守る
- 実行の側も掃除の側も「答えを書き留める → `state: 'running'` を条件に行を `done` にする」の順で進む（`agent/record-agent-answer.ts` の `recordAgentAnswer`。結果は `stored`・`already-stored`・`not-stored` の 3 つ）
  - 書き留めが重複のエラー（E11000）なら、もう片方が先に答えたとみなし、答えを書かずに行だけを `done` にする（`already-stored`）
  - それ以外の失敗では行を `running` のまま残し、掃除に任せる（`not-stored`）。答えの無いまま行を閉じると、本人に何も届かないため
  - 行を閉じる更新の失敗は例外のまま返す。答えはもう書き留めてあるので、次の掃除が重複を受けて行を閉じる
- 実行の上限は 5 分（`AGENT_RUN_TIMEOUT_MS`）。プロセスが止まって `running` のまま残った行は、定期処理の掃除が「受け付けてから 7 分を過ぎた `running`」として拾う（下記「RunAgentRequest」）

#### HandleAgentCommand

関門は次の順に調べる。0 と 1 は `command/command-endpoint.ts` の `handleAgent` が、2 と 3 は `agent/handle-agent-command.ts` の `handleAgentCommand` が受け持つ。

0. `checkChannelPermission`（protocol の `judge`）。許されなければ `error/not-permitted-in-channel`。ほかのコマンドと同じく、GROWI でも改めて判定する
1. `resolveActor`。紐付けが無ければ `account-link-required`（要件 15.3）。読み取り専用・有効でない利用者は `error/forbidden`。`search` の「紐付けが無くても読める」扱いは使わない
2. `crowi.isAiReady()` が偽なら `error/ai-unavailable`（要件 15.4）。理由の文は、`isAiEnabled()`（mastra の判定）が偽なら「AI が有効になっていない」、真なら「AI のモデルが設定されていない」に分ける（mastra の画面の経路の判定と同じ分け方）
3. `chat_agent_requests` に `running` の行を挿入する。挿入が重複のエラー（E11000）になったら、索引の名前を見ずに `exists({ relationId, requestId })` を引く。行があれば再送なので `accepted`、無ければ同じ利用者の実行中なので `error/busy`（要件 15.12）
4. `accepted` を返し、実行役を `setImmediate` で、応答を書いた後に始める。実行役が失敗しても（Promise の失敗でも、その場の例外でも）応答は `accepted` のままである。実行役は失敗にならない作りなので、ここで捕まえるのは想定外の失敗だけで、受け付けの側のログに例外の名前とメッセージだけを書く（HTTP の例外は署名つきのヘッダを持つため、例外オブジェクトは書かない）

```typescript
// agent/handle-agent-command.ts
type AgentRequestRunner = (request: ChatAgentRequestDocument) => Promise<void>;

const handleAgentCommand: (params: {
  readonly request: AgentCommandRequest;
  readonly user: HydratedDocument<IUser>;   // 関門 1 を通った、紐付けた GROWI ユーザー
  readonly auditContext: CommandAuditContext;
  readonly aiReady: boolean;
  readonly runAgentRequest: AgentRequestRunner;
}) => Promise<CommandResponse>;

// command/command-endpoint.ts — 実行役は引数で受け取る。既定は agentRequestRunnerFor(crowi)
const createCommandEndpoint: (
  crowi: Crowi,
  dependencies?: { readonly runAgentRequest: AgentRequestRunner },
) => CommandEndpoint;
```

- `agent` は `handleWithIdempotency`（`chat_processed_requests`）を通らない。挿入を先に行うので、同じ依頼が同時に届いても AI は 1 回しか走らない。`ai-unavailable` や `busy` が 24 時間繰り返し返ることもない
- 重複を索引の名前で見分けないのは、同じ利用者の 2 件目と同じ番号の再送が重なったとき、どちらの一意の索引が先に重複を報告するかが決まっていないためである。再送に `busy` を返すと、proxy が依頼の記録を消し、後で届く本物の答えが `unknown-request` で失われる
- 再送の見分けは AI の判定（2）より後にある。受け付けた後に管理者が AI を無効にし、同じ番号の依頼が再送されると、`ai-unavailable` で断られ、proxy が記録を消して答えが失われる。proxy は同じ番号を送り直さないので、起きにくい
- 行の `auditContext.endpoint` には、`create-page` と同じくチャンネルの印（`chat-channel=<platform>:<channelId> (...)`）が入る。要約のページの監査の記録は、これをそのまま使う

#### ChatAgentRequest（`agent/models/chat-agent-request.ts`）

| Field | Type | Note |
|---|---|---|
| `relationId`、`requestId` | string | 組で一意 |
| `userId` | ObjectId | `state: 'running'` の行に限った一意の部分索引 |
| `state` | `'running' \| 'done'` | 既定は `running` |
| `text`、`conversationKey`、`actor`、`channel` | | 実行に要る入力 |
| `auditContext` | `{ ip?, endpoint?, requestArrivedAt }` | 受け付けたときの値を、あとのページ作成に使う |
| `startedAt` | Date | 既定は作成時刻。7 分の掃除の判定と、24 時間の TTL の両方がこの欄を見る |

- 索引は migration（`20261116140000-add-chat-agent-request-indexes`）だけが作る: `relationId_1_requestId_1_unique`、`userId_1_running_unique`（部分条件 `{ state: 'running' }`）、`startedAt_1_ttl`（`expireAfterSeconds: 86400`）。schema は索引を宣言せず、`autoIndex: false` にしてある。この collection に `syncIndexes` を使わない（schema に無い索引が消える）
- 期限の欄を別に持たない。同じ時刻を 2 つの欄に持たないためで、`chat_processed_requests` と同じ形である

#### RunAgentRequest

```typescript
// agent/run-agent-request.ts
const AGENT_RUN_TIMEOUT_MS = 5 * 60 * 1000;

interface AgentRunnerDeps {
  readonly gateway: GrowiAiGateway;
  readonly fetchConversation: (relationId: string, params: { readonly requestId: string }) => Promise<ProxyCallResult<ConversationResult>>;
  readonly outbox: ChatOutbox;
  readonly requests: Pick<ChatAgentRequestModel, 'updateOne'>;
  readonly resolveActor: (relationId: string, actor: ChatAccountRef) => Promise<ResolvedActor>;
  readonly isAiReady: () => boolean;
  readonly createSummaryPage: (params: SummaryPageParams) => Promise<SummaryPageResult>;
  readonly siteUrl: () => string;
  readonly now: () => Date;
  readonly timeoutMs?: number; // 既定は AGENT_RUN_TIMEOUT_MS。試験だけが縮める
}

/** 失敗にならない。受け付けの経路は応答の後で始め、待たない */
const createAgentRequestRunner: (deps: AgentRunnerDeps) => AgentRequestRunner;

// agent/agent-request-runner-for.ts — 本番の組み立て。最初の実行のときに 1 回だけ作る
const agentRequestRunnerFor: (crowi: Crowi) => AgentRequestRunner;
```

**手順**: 確かめ直す → 種類を判断する → 質問なら答えを作る。要約なら会話を求めて要約し、ページを作る → 結果を `AgentAnswer` にして `chatOutbox.enqueue({ kind: 'command-answer', relationId, requestId, answer })` で書き留める → 行を `done` にする（上記「依頼の行の状態」）。どの段で失敗しても、`failed` の答えを書き留めてから `done` にする（要件 15.10）。

- **確かめ直す**: 実行の始めに、AI がまだ使えるか（`isAiReady()`）と、利用者がまだ使えるか（`resolveActor(row.relationId, row.actor)` で、利用者がいて・`writeDenied` が `null` で・紐付けの先が行の `userId` と同じ人）を確かめる。どちらかが駄目なら AI を呼ばずに `failed/agent-error` にする
  - 受け付けた後に管理者が AI を無効にしても、モデルの設定が残っていれば実行が進んでしまう。要件 15.4 は実行の時点でも守る
  - 紐付けの先が別の GROWI ユーザーに替わっていたら断る。そのまま進めると、実行中の枠（1 人 1 件）を持つ人とは別の人として、AI とページの作成が動くため
  - 理由を `agent-error` にするのは、protocol の失敗の理由に「AI が使えない」「利用者が使えない」が無く、`forbidden` の文は「そのパスにページを作る権限がない」で質問の依頼に合わないためである
  - AI の入口に渡す `user` は、`resolveActor` が返した Mongoose のユーザーの文書そのもの（`lean` にしない）。道具が、ブラウザの AI の `req.user` と同じ形を前提に閲覧の権限を判定するため
- **打ち切り**: 全体に 5 分の上限を掛け、`AbortSignal` を AI の呼び出しすべてに渡す。AI の入口は、合図が出ていれば `aborted` を返す（下記「GrowiAiGateway」）。実行役は `aborted` を `failed/timeout` に、入口の例外を `failed/agent-error` にする。入口の外で待つ会話の求めの後では、実行役が `signal.aborted` を見る。例外を受けたときも、先に `signal.aborted` を見て、真なら `failed/timeout` にする
- **会話の求めの失敗**: `fetchConversation` が呼び出しの失敗（打ち切りを含む `unreachable`・`http-error`・`malformed-response`・`rejected` など、proxy が結果を返さなかった場合すべて）で終わったときは、`failed/conversation-unavailable` を `conversationFailure` なしで返す。proxy は `conversationFailure` の無い `conversation-unavailable` を、原因を名指ししない「時間を置いてもう一度依頼してください」の文にする。`rate-limited` を付けると、チャットサービスの頻度の制限のせいにする文になり、原因を偽るため付けない
  - proxy が答えた失敗（`not-in-channel`・`rate-limited` など）は、その理由と `remedy` をそのまま `conversationFailure` に入れる（要件 5.13〜5.15・5.17）
  - 読めた発言が 0 件なら、proxy の件数を信じずに `conversationFailure.reason: 'empty'` にし、要約しない（要件 5.14）
- **ページを作った後**: `createSummaryPage` が `created` を返したら、その間に 5 分の上限の合図が出ていても `page-created`（リンクつき）を書き留める。ページの作成は打ち切りの合図を受けず、作り終えたページのリンクを届けないと、本人はページの場所を知らないまま、やり直すと同じ日・同じ題名なら `path-conflict` になるためである（要件 15.6・15.10）。`path-conflict`・`forbidden` は、上限を過ぎた後でもその理由のまま返し、`timeout` にしない
  - この例外が効くのは、掃除がその依頼に答えるまでである。掃除は、始めてから 7 分を過ぎた後の最初の定期処理（5 分に 1 回）で答えるので、受け付けからおよそ 7〜12 分のあいだに `failed/timeout` を書き留める。それより後に終わった実行の `page-created` は、答えの一意の索引に断られて捨てられ、先に書き留められた答えだけが届く。ページは残る
- **答えの形**（`agent/agent-answer.ts` の `failedAnswer`・`textAnswerOf`・`pageCreatedAnswerOf`。純粋関数）
  - 答えの本文が空（空白だけを含む）なら `failed/agent-error` にする。protocol は空の本文を拒むので、そのまま書き留めると proxy が 400 で断り、送り直しの末に諦め、本人に何も届かない
  - 長い答えは、本文を 30,000 文字（UTF-16 の単位。サロゲートペアを割らない）に、末尾の注記「…（チャットに収まらないため、答えを途中で切りました）」を含めて収める。出典は 20 件まで、題名は 500 文字まで、URL が 2,000 文字を超える出典は除く。protocol の上限を 1 つでも超えると答え全体が拒まれるためで、出典を除いたことは本文に書かない
  - ページを作った答えのリンクは `urljoin(siteUrl, pageId)`（パーマリンク）。メモ置き場のパスには空白が入り、パスのままだとチャットのリンクが空白で切れるため。題名は protocol の `page-created` に欄が無いので送らない。要約した範囲（`ConversationRange`）は、受け取った `messages` の件数と最初・最後の日時から作り、`truncated` は受け取った値をそのまま渡す（要件 5.12・5.16）
  - `failed` の `conversationFailure` は、proxy が答えた会話の失敗と、0 件の `empty` のときだけ付く。会話の求めの呼び出しの失敗・`timeout`・`agent-error`・`path-conflict`・`forbidden` には付かない
- **ログ**: relationId・requestId・答えの種類・呼び出しの失敗の名前・例外の `name` だけを書く。例外の `message` も書かない。AI のプロバイダの例外の文に、依頼の文章や API キーの断片が入ることがあるため。答えを書き留めたときは `{ outcome: 'stored', answer }`、先に別の答えがあって捨てたときは `{ outcome: 'already-stored', droppedAnswer }` と書く

##### 止まった実行の掃除（`agent/sweep-stale-agent-requests.ts`）

```typescript
const STALE_AGENT_REQUEST_AFTER_MS = 7 * 60 * 1000;
const STALE_AGENT_REQUEST_PAGE_SIZE = 50;

type StaleAgentRequestSweep = (now: Date) => Promise<void>;
const createStaleAgentRequestSweep: (deps: StaleAgentRequestSweepDeps) => StaleAgentRequestSweep;
/** 本番用。最初の呼び出しのときに本物の依存で 1 回だけ作る */
const sweepStaleAgentRequests: StaleAgentRequestSweep;
```

- `startedAt` が `now` より 7 分より前の `running` の行を、古い順に 1 回 50 行まで読み、1 行ずつ `failed/timeout` の答えを書き留めてから行を閉じる（`recordAgentAnswer`）。7 分は、実行の上限 5 分に、合図を見るのが遅れて少し超える実行の余裕を加えた値である
- 1 回の呼び出しの中で読み直さない。残りは次の定期処理に回す。止まったプロセスの行しか対象にならず、1 人に実行中は 1 つなので、50 行に届くことはまず無い
- 読む欄は `relationId`・`requestId` だけ（依頼の文章をメモリにもログにも載せない）
- 例外を呼び出し元へ投げない。1 行の失敗はその行の id と例外の `name` をログに書いて次の行へ進み、その行は `running` のまま次の掃除に任せる。行の読み出しが失敗したら、ログを書いて終わる
- 時計は依存にせず、定期処理の `clock()` の値を引数で受け取る
- 定期処理はこのファイルを直接読む。使う側が定期処理だけなので、`agent/index.ts` からは出さない。このファイルは `outbox/index.ts` を通さず `outbox/chat-outbox` を直接読む（index は定期処理を読み込むので、通すと import が輪になる）。AI の部品は読み込まない
- プロセスが止まって `running` のまま残った行は、掃除が拾うまで、同じ利用者を `busy` で断り続ける（最長でおよそ 7 分 + 定期処理の間隔 5 分）。書き留めが重複以外の理由で失敗して残った行も同じである

#### GrowiAiGateway（`agent/growi-ai-gateway.ts`、`agent/growi-ai-runtime.ts`）

AI の入口は 2 つのファイルに分かれる。

- `agent/growi-ai-gateway.ts` が入口である。`createGrowiAiGateway({ loadRuntime, siteUrl })` が、3 つの操作の手順・打ち切りの判定・出典の作成を受け持つ。Mastra も `features/mastra` も値としては読まない
- `agent/growi-ai-runtime.ts` が AI に触れる唯一のモジュールである。`mastra.getAgent('growiAgent')`・`getOrCreateThread`・呼び出しごとの `RequestContext`（`user`・`searchService`・既定のモデルの `modelKey`・`usageMeter`）と `providerOptions` を用意する。利用量はブラウザの AI と同じ `'chat'` で記録する
- 読み込み役は `agent/load-growi-ai-runtime.ts` の `growiAiRuntimeLoaderFor(searchService)` で、`growi-ai-runtime.ts` を dynamic import する。同時に呼ばれても読み込みは 1 回で、失敗したら次の呼び出しで読み直す
- 型は `agent/growi-ai-gateway-types.ts`（`import type` だけ）。実行役は型と入口だけを静的に読む
- 入口と runtime を分けているのは、入口の手順を本物の Mastra の `Agent` と偽の言語モデルで試験するためである。入口が `features/mastra` を値として読むと、試験のたびに MongoDB の保存先などの AI 一式が読み込まれる

```typescript
// agent/growi-ai-gateway-types.ts
interface AiRunContext { readonly user: IUserHasId; readonly signal: AbortSignal }

type RequestClassification =
  | { readonly intent: 'answer' }
  | { readonly intent: 'summarize-to-page'; readonly path: string | null };

interface AnswerRequest { readonly text: string; readonly relationId: string; readonly conversationKey: string }

/** 合図が出ていれば、途中までの値を持たない aborted。合図が出ていない失敗は例外になる */
type GrowiAiRunOutcome<T> =
  | { readonly kind: 'completed'; readonly value: T }
  | { readonly kind: 'aborted' };

interface GrowiAiGateway {
  classify(text: string, context: AiRunContext): Promise<GrowiAiRunOutcome<RequestClassification>>;
  answer(request: AnswerRequest, context: AiRunContext): Promise<GrowiAiRunOutcome<{ readonly markdown: string; readonly sources: ReadonlyArray<AnswerSource> }>>;
  summarize(messages: ReadonlyArray<ConversationMessage>, instruction: string, context: AiRunContext): Promise<GrowiAiRunOutcome<{ readonly title: string; readonly body: string }>>;
}

// agent/growi-ai-gateway.ts
const createGrowiAiGateway: (deps: { readonly loadRuntime: GrowiAiRuntimeLoader; readonly siteUrl: () => string }) => GrowiAiGateway;
```

- 3 つとも `growiAgent` の `generate` を、紐付けた利用者の `RequestContext` つきで呼ぶ（要件 15.2）。形は suggest-path の `agentic-engine.ts` にならう
- `classify` と `summarize` は、指示文の上書き・`toolChoice: 'none'`・`maxSteps: 1`・出力の形（JSON Schema）を決めて、会話の記録なしで呼ぶ。`classify` のパスは前後の空白を除き、空なら `null`（パスとして正しいかは `SummaryPage` が確かめる）。`summarize` の題名は前後の空白を除いた空でない文字列
- `answer` は `maxSteps: 10`、会話の記録つき（`getOrCreateThread({ memory, resourceId: userId, threadId })`）で呼ぶ。ブラウザの AI と同じ設定である（要件 15.18）。会話の id は、入口の中で `user._id` から計算する（`ConversationThreadId`）。呼び出し側が別の利用者で計算した id を渡せないようにするため。会話は `features/mastra` の会話の記録（`mastra_threads`）に、利用者の `resourceId` で作られる（この feature の collection ではない）
- 打ち切りの判定: Mastra は打ち切られた `generate` を例外にせず結果を返す（`error` は `undefined`、`text` には途中までの答えが入りうる、`structuredOutput` の `object` は `undefined`）。入口は、`generate` が返ったときも例外を投げたときも、結果を読む前に `signal.aborted` を見て、真なら `aborted` を返す
- 出典（`agent/opened-pages.ts`）: `result.toolResults` のうち、道具の登録の名前が `getPageContentTool` で結果が `ok` のものの `page` から取り、`pageId` で重複を除く（`extractOpenedPages`）。題名は `content/title-from-path.ts` の `titleFromPath`（`search` と同じ）、URL は GROWI のサイトの URL に `returnPathForURL(path, pageId)` をつないで作る（`toAnswerSources`）
- 1 件の `agent` の依頼で、利用量の記録（`'chat'`）が 2 件できる（種類の判断と、答えか要約）。ブラウザの AI はやり取り 1 回で 1 件である
- 打ち切られた `answer` の回の、利用者の文章と途中までの答え（道具の呼び出しと結果を含む）は、会話の記録に残り、次の依頼で読み直される。入口では消していない

#### ConversationThreadId（`agent/conversation-thread-id.ts`、純粋関数）

```typescript
const conversationThreadIdOf: (input: { relationId: string; userId: string; conversationKey: string }) => string; // UUID v5
```

- 同じスレッドの続きの依頼は、proxy が同じ `conversationKey` を送るので、同じ会話になる（要件 15.14）。GROWI ユーザーを入力に入れるので、会話は利用者ごとに分かれる。`conversationKey` は解釈しない
- 3 つを JSON の配列にした文字列から作るので、区切りの文字が部分の中にあっても、別々の入力が同じ id にならない
- 名前空間の UUID はファイルの中の定数で、**変えると、それまでのチャットの会話がどれも続かなくなる**

#### SummaryPage（`agent/summary-page.ts`、`agent/summary-page-path.ts`）

```typescript
// agent/summary-page-path.ts（純粋関数）
const decideSummaryPath: (input: {
  requestedPath: string | null;
  user: Pick<IUser, 'username'>;
  title: string;
  now: Date;
  disableUserPages: boolean;
}) => { readonly path: string; readonly grant: PageGrant | undefined };

// agent/summary-page.ts — 例外を投げない
const createSummaryPage: (params: {
  crowi: Crowi; user: WriteActor; requestedPath: string | null;
  title: string; body: string; now: Date; auditContext: CommandAuditContext;
}) => Promise<{ readonly kind: 'created'; readonly pageId: string; readonly path: string }
            | { readonly kind: 'failed'; readonly reason: 'path-conflict' | 'forbidden' }>;

// command/perform-write-command.ts
const performWriteCommand: (params: {
  /* path, actor, crowi, auditContext, buildBody */
  readonly createOptions?: { readonly wip?: boolean; readonly grant?: PageGrant };
  readonly clearWipExpiry?: boolean;
}) => Promise<
  | { readonly kind: 'created'; readonly pageId: string; readonly path: string }
  | { readonly kind: 'path-conflict' }
  | { readonly kind: 'forbidden'; readonly reason: 'reserved-path' | 'create-failed' }
>;
```

- **パス**（要件 5.10）: 指定が無い（`null` か空白だけ）なら、メモ置き場に `<yyyy-MM-dd> <題名>` で作り、公開範囲は本人だけ（`GRANT_OWNER`）。メモ置き場は suggest-path と同じ `memoAreaPath(user, disableUserPages)` が決める。`security:disableUserPages` が無効なら `/user/<username>/memo/`、有効なら `/memo/<username>/`（有効な GROWI では `/user/...` のページを本人も開けないため）。`createSummaryPage` が設定の値を読んで渡す
  - 日付はサーバーの地方時の日付
  - 題名は、スラッシュ・バックスラッシュ・`isCreatablePage` が拒む文字（`^ $ * + # < > % ?`）・制御文字を空白にし、空白をまとめて前後を除き、100 文字（コードポイント単位）で切り、末尾の `.md` を除く。何も残らなければ `Chat summary`
  - 指定があれば `normalizePath`（先頭に `/` を付け、末尾の `/` を除く）だけを行い、公開範囲は渡さない（直近の祖先から引き継ぐ。`create-page` と同じ）
- **作成**: `performWriteCommand` に `createOptions: { wip: true, grant }` と `clearWipExpiry: true` を渡す。使えるパスか・権限があるかは、`create-page` と同じ `isCreatablePage` の関門と、`pageService.create` の公開範囲の検査に任せる（自前の権限判定は持たない）。作成者は依頼した人（要件 5.9）
- **自動削除の期限**（要件 5.18）: 作った直後に、`{ _id, wip: true }` を条件にした 1 回の更新で `wipExpiredAt` を消す（GROWI の `clearWipExpirationOf` と同じ。ページ全体の `save()` はしない）。`wip` は真のまま。期限を消すのに失敗しても、ページはもうあるので `created` を返し、`pageId` とパスを入れたエラーをログに書く
- **失敗**（要件 5.11）: 既にページがある場合は `path-conflict`、作成できない場合（予約されたパス、予想外の作成の失敗 `create-failed`）は `forbidden` を、`failed` の答えにする
- `performWriteCommand` は応答の形ではなく型つきの結果を返し、`create-page` がそれを応答（同じ文面）にする。`create-page` は選択肢を渡さないので、作成の選択肢は `{}` のままである
- 同じ日に同じ題名で 2 回要約すると、2 回目は `path-conflict` になる

#### Error Handling

| 場面 | 本人に返るもの | 記録 |
|---|---|---|
| チャンネルで許されていない | `error/not-permitted-in-channel` | — |
| 紐付けが無い | 紐付けの手順（`account-link-required`。ほかのコマンドと同じ） | — |
| 読み取り専用・有効でない利用者 | `error/forbidden` | — |
| AI が使えない（受け付けの時点） | 使えない理由（`error/ai-unavailable`。有効でない / モデルが無い） | — |
| 前の依頼を処理中 | 処理中であること（`error/busy`） | — |
| AI が使えない・利用者が使えない（実行の時点） | `failed/agent-error` | app のログ（id だけ） |
| 実行の時間切れ | `failed/timeout`（上限の前にページの作成を始めていれば `page-created`） | — |
| AI の失敗、空の答え | `failed/agent-error` | app のログ（例外の `name` だけ） |
| 会話の求めの呼び出しの失敗・打ち切り | `failed/conversation-unavailable`（`conversationFailure` なし） | app のログ（呼び出しの失敗の名前） |
| proxy が会話を読めないと答えた、0 件 | `failed/conversation-unavailable`（proxy の理由と `remedy`、または `empty`） | — |
| ページを作れない | `failed/path-conflict` または `failed/forbidden` | 既存の監査の記録 |
| 止まった実行 | 掃除の `failed/timeout` | app のログ |
| 答えを送れない | 送れるまで何も届かない | 送り直しの後、書き留めの行に理由を残す（要件 15.11。下記「通知を 2 段に分ける」） |

#### Security Considerations

- **答えの宛先と読む会話**: GROWI は `requestId` しか送らない。宛先も読む会話の場所も proxy が依頼の記録から引くので、GROWI からは指定できない
- **AI が読む内容**: 道具は、紐付けた GROWI ユーザーの閲覧権限で検索し、ページを読む（要件 15.2）。この feature は権限の判定を持たない。実行の始めに、利用者がまだ使えるか・紐付けの先が同じ人かを確かめ直す
- **要約のページの公開範囲**: パスの指定が無ければ、本人だけが閲覧できるページにする。パスの指定があれば、`create-page` と同じく、いちばん近い祖先のページの公開範囲になる。非公開チャンネルの要約を全員に公開される場所に指定すると、全員に見えるページになる
- **答えの保存**: 答えの本文は、送れた時点で書き留めの行から消す。諦めた答えの行も、書いた時刻から 7 日で消える（下記「Data Models」）
- **ログ**: 依頼の文章・会話・AI の本文・例外の `message` をログに書かない

#### 既知の制限

- v5 に移行していない GROWI（`app:isV5Compatible` が偽）では、`pageService.create` が `createV4` を通り `wip` を無視するので、要約のページは作成中にならない（要件 5.9 を満たさない）
- ユーザー名に `+` や `#` を含む外部認証のユーザーは、メモ置き場のパスが `isCreatablePage` に断られ、要約のページが `forbidden` になる
- 会話の求めは、proxy の読み取りが長引くと、口の打ち切り（10 秒）より長くなりうる。打ち切られたときは「時間を置いてもう一度」の答えになり、誤ったデータにはならない
- `truncated` は「会話の全部は読めていない」の意味で、古い発言が残った場合のほか、サービスの件数の制限で最新まで読めなかった場合も真になる。GROWI は受け取った値を答えに渡すだけである
- 掃除は古い順に 1 回 50 行なので、書き留めが失敗し続ける行が 50 行より多く積もると、新しい行に掃除が届かない（失敗の原因は DB の不調のように全部の行に共通のはずなので、手当てはしていない）
- 7 分を過ぎてもまだ動いている実行は、掃除の `failed/timeout` に負け、後からできた答えは捨てられる。ページを作り終えていた場合は、ページだけが残る
- 書き留めの行が諦めるまでは、実際は 25〜30 分ほどかかる（送り直しの間隔と、5 分ごとの定期処理から）。行に残る `{ failure: 'http-error' }` からは、400（答えが長すぎる）と 5xx を見分けられない
- proxy が受け付けを断って依頼の記録を消した経路では、答えは `unknown-request` で静かに終わる

#### Requirements Traceability

| Requirement | Summary | Components | Interfaces |
|---|---|---|---|
| 5.8 | 要約をページにし、リンクを返す | RunAgentRequest、SummaryPage、AgentAnswer（組み立て） | `pageCreatedAnswerOf`、`kind: 'command-answer'` |
| 5.9 | 作成者と WIP | SummaryPage、PerformWriteCommand | `createOptions.wip` |
| 5.10 | 指定のパス、またはメモ置き場 | SummaryPage | `decideSummaryPath`、`memoAreaPath` |
| 5.11 | 既にある、権限が無い | SummaryPage、PerformWriteCommand | `failed` の `path-conflict`・`forbidden` |
| 5.12 | 要約した範囲を示す | AgentAnswer（組み立て） | `ConversationRange` |
| 5.13 | 履歴を取得できない | RunAgentRequest | proxy の `ConversationFailure` をそのまま渡す |
| 5.14 | 発言が無い | RunAgentRequest | `conversationFailure.reason: 'empty'` |
| 5.15 | サービスが対応していない | RunAgentRequest | proxy の `ConversationFailure`（`unsupported`） |
| 5.16 | 読める件数が限られる | AgentAnswer（組み立て） | `truncated` |
| 5.17 | 頻度の制限で断られた | RunAgentRequest | proxy の `ConversationFailure`（`rate-limited`） |
| 5.18 | 自動削除の対象にしない | SummaryPage、PerformWriteCommand | `clearWipExpiry` |
| 15.2 | 紐付けた利用者として AI に渡す | RunAgentRequest、GrowiAiGateway | `RequestContext.user` |
| 15.3 | 紐付けが無ければ断る | CommandEndpoint、ResolveActor | `account-link-required` |
| 15.4 | AI が使えなければ断る | HandleAgentCommand、RunAgentRequest | `error/ai-unavailable`、実行の時点の `isAiReady()` |
| 15.6 | 時間にかかわらず答えを送る | RunAgentRequest、ChatOutbox、CommandAnswerDeliverer | `kind: 'command-answer'` |
| 15.10 | 時間切れと失敗を知らせる（上限の前にページの作成を始めていれば例外） | RunAgentRequest、StaleAgentRequestSweep | `failed/timeout`・`failed/agent-error`、`page-created` |
| 15.11 | 送り直しと、諦めたときの記録 | OutboxDispatcher、CommandAnswerDeliverer | `NOTIFICATION_RETRY_CONFIG` |
| 15.12 | 同じ人は同時に 1 件 | HandleAgentCommand、ChatAgentRequest | `userId_1_running_unique` |
| 15.14 | 同じスレッドは 1 本の会話 | ConversationThreadId、GrowiAiGateway | `conversationThreadIdOf` |
| 15.18 | AI の会話の記録として残す | GrowiAiGateway | `getOrCreateThread` |
| 15.19 | GROWI へ届く経路を要しない | ProxyClient | `command-answer`・`conversation`（GROWI から proxy への向き） |
| 15.20 | AI なしでも `search`・`create-page` | CommandEndpoint | AI の判定は `agent` の経路だけ |
| 2.10 | 書き留めた直後に送り始める | ChatOutbox、OutboxDispatcher | `enqueue`、`requestDrain` |
| 2.11 | 定期処理は 5 分、取り直しは 10 分以内 | OutboxDispatchCronService、OutboxDispatcher | `CLAIM_STALE_AFTER_MS` |
| 5.7 | 会話を求める | RunAgentRequest、ProxyClient | `fetchConversation` |
| 11.6 | `agent` のチャンネルの設定 | CommandEndpoint、管理画面 | `COMMAND_NAMES.agent` |
| 11.7 | DM の設定を別に持つ | `settings/`、管理画面 | `allowedInDirectMessage` |
| 11.8 | ページを作りうることを示す | 管理画面 | `mayCreatePages`、文言 |
| 14.6 | AI が使えなければヘルプに出さない | HelpContent | `buildHelpContent({ aiReady })` |

---

### LinkPreviewMapper（URL の展開の応答）

`link-preview` コマンドの URL 展開は 2 段に分かれている。

1. `resolvePageFromUrl`（`command-endpoint.ts`）— URL からページを解決する。末尾セグメントが24桁16進文字列（Mongo の ObjectId 形式。ページをパス以外の識別子で指す「固定リンク」の形）なら `_id` で、そうでなければ `path` で `Page.findOne` する。本文の無い空の親ページ（`isEmpty: true`）は検索で除き、見つからなかったものとして扱う（research.md の「空の親ページは「見つからない」と同じに扱う」）
2. `buildLinkPreview`（`content/link-preview-mapper.ts`）— 解決結果（ページの有無・固定リンクかどうか）と、GROWI がログインしていない人にも読ませるか（`isGuestAllowedToRead`）を受け取り、応答を組み立てる純粋関数

何を出すかは、ページの公開範囲と GROWI の設定の 2 つだけで決まる。URL を貼った人やチャンネルの参加者によらない（`buildLinkPreview` は `user` も `userGroups` も受け取らない）。

**固定リンクで対象が見つからない場合と、見つかったが公開範囲を絞ったページだった場合は、どちらも同じ固定文言の応答に合流させる。** 中身は完全に同じ文字列で、識別子もページの状態も一切反映しない。これにより、対象が存在するかどうかを応答の違いから探れないようにする（要件 6.8・6.12）。パスで指す URL で見つからない場合は `error` を返す（URL 自体にパスが見えているので、存在を探る口にならない）。「固定リンクが見つからない場合もチャンネルへ表示が付く」という受け入れる変化については、上記 Overview「固定リンクが見つからない場合の表示」と、上記「proxy にまたがる制約」を参照。

#### System Flow

```mermaid
flowchart TD
    Start[URLを受け取る] --> Parse{pathnameを取り出せる}
    Parse -->|できない| ErrInvalid[error invalid]
    Parse -->|できる| IsPermalink{末尾が24桁16進か}
    IsPermalink -->|はい 固定リンク| FindById[_idで検索]
    IsPermalink -->|いいえ パス| FindByPath[pathで検索]
    FindByPath --> FoundByPath{見つかった}
    FindById --> FoundById{見つかった}
    FoundByPath -->|いいえ| ErrInvalid
    FoundById -->|いいえ| Unavailable[restricted true / path は固定文言]
    FoundByPath -->|はい| Scope{公開範囲が「公開」か}
    FoundById -->|はい| Scope
    Scope -->|いいえ| Hidden{固定リンクか}
    Hidden -->|はい| Unavailable
    Hidden -->|いいえ| PathOnly[restricted true / path は実在のパス]
    Scope -->|はい| Guest{ログインしていない人も読める GROWI か}
    Guest -->|はい| Full[restricted false / 実在のパス・本文の冒頭・更新日時・コメント数]
    Guest -->|いいえ| TitleOnly{固定リンクか}
    TitleOnly -->|はい| T1[restricted true / path は題名 / updatedAt]
    TitleOnly -->|いいえ| T2[restricted true / path は実在のパス / updatedAt]
```

**鍵となる分岐**:

- 「見つからない」（固定リンクの場合）と「見つかったが公開範囲を絞ったページ」（固定リンクの場合）は、どちらも同じ固定文言の応答（図の `Unavailable`）に合流する
- 公開範囲（`Scope`）を GROWI の設定（`Guest`）より先に見る。ログインが必要な GROWI でだけ出す題名と更新日時（`T1`・`T2`）に、公開範囲を絞ったページは届かない
- パスで指す URL で見つからない場合だけが `error` に分かれる。URL の参照先がそのチャンネルに紐づく GROWI かどうかの判定（要件 3.6/3.7 系統）と、紐付いていない人が貼ったときの `account-link-required`（上記「`resolveActor` の後条件」）は、この図の外、より手前の段階で決まる

#### Service Interface

```typescript
interface ResolvedUrlTarget {
  /** 末尾セグメントが24桁16進文字列（ページをパス以外の識別子で指す形）だったか。 */
  readonly isPermalink: boolean;
  /** 見つかったページ。見つからなければ null。 */
  readonly page: ResolvedLinkPreviewPage | null;
}

function resolvePageFromUrl(pageUrl: string): Promise<ResolvedUrlTarget | null>;
```
- Preconditions: `pageUrl` は文字列として渡される（空でも可）
- Postconditions: `pageUrl` の pathname を取り出せない場合のみ `null` を返す。取り出せた場合は必ず `ResolvedUrlTarget` を返す（`page` が `null` になることはあるが、トップレベルの `null` にはならない）
- Invariants: 同じ `pageUrl` に対して `isPermalink` の値は常に同じ

```typescript
const PERMALINK_UNAVAILABLE_MESSAGE =
  'This page does not exist, or is not visible to everyone.';

function buildLinkPreview(
  target: ResolvedUrlTarget,
  isGuestAllowedToRead: boolean,
): LinkPreviewResult | null;
```
- Preconditions: `target` は `resolvePageFromUrl` の返り値をそのまま渡す（「`isPermalink` と `page` は同じ解決結果から来ている」という前提を、引数を分けて渡すことで壊さないため）。`isGuestAllowedToRead` は呼び出し元（`handleLinkPreview`）が `crowi.aclService.isGuestAllowedToRead()` を渡す
- Postconditions: `target.page === null && !target.isPermalink`（パスで指す URL で見つからない場合）のときのみ `null` を返す。呼び出し元がこれを受けて `errorResponse('invalid')` にする。それ以外は必ず `LinkPreviewResult` を返す
- Invariants:
  - `restricted === true` のとき、`excerpt` と `commentCount` は含まない
  - `restricted === true` かつ `updatedAt` を含むのは、公開範囲が「公開」で `isGuestAllowedToRead` が偽のとき（下の判定の 3）だけ
  - `isPermalink === true` かつ `restricted === true` かつ `updatedAt` を含まないとき、`path` は常に `PERMALINK_UNAVAILABLE_MESSAGE`（ページが見つからない場合・公開範囲を絞ったページの場合のどちらでも同じ。要件 6.8・6.12）
  - `isPermalink === true` のとき、`path` にパス全体を入れるのは判定の 4（全部出す）だけ。判定の 3 では題名（`titleFromPath(page.path)`）を入れる。ルートのページ（`/`）は題名も `/` なので、どちらでも `/` になる

**判定**（`buildLinkPreview` が上から順に見る）:

1. `page == null`: パスで指す URL なら `null`。固定リンクなら `{ path: PERMALINK_UNAVAILABLE_MESSAGE, restricted: true }`
2. `!isPubliclyReadablePage(page)`（公開範囲を絞ったページ）: `{ path: 固定リンクなら PERMALINK_UNAVAILABLE_MESSAGE、パスで指す URL なら page.path, restricted: true }`。GROWI の設定に関わらず同じ（要件 6.3・6.6・6.7・6.12）
3. `!isGuestAllowedToRead`（公開範囲が「公開」で、ログインが必要な GROWI）: `{ path: 固定リンクなら titleFromPath(page.path)、パスで指す URL なら page.path, restricted: true, updatedAt }`（要件 6.9〜6.11）
4. それ以外（公開範囲が「公開」で、ログインしていない人も読める GROWI）: `{ path: page.path, restricted: false, excerpt, updatedAt, commentCount }`（要件 6.2）

公開範囲が「公開」かどうかは `PublicPageFilter`（`isPubliclyReadablePage`）が決める。`GRANT_PUBLIC` と、公開範囲の設定を持たない古いページが当たる。`GRANT_RESTRICTED`（リンクを知っている人だけ）は当たらない（理由は research.md の「「リンクを知っている人だけ」（`GRANT_RESTRICTED`）は「公開」に含めない」）。ゴミ箱に入ったページも、公開範囲だけで同じように扱う（research.md の「ゴミ箱に入ったページも、同じ扱いのままにする」）。空の親ページは、ここに届く前に `resolvePageFromUrl` が「見つからない」にする。

**固定文言**: `PERMALINK_UNAVAILABLE_MESSAGE` は、`errorResponse('invalid', 'This URL does not match any page on this GROWI.')` と同じ英語表記の慣習に合わせた定数。ページの状態にもリクエストにも依存しない定数であることが重要——「見つからない」と「公開範囲を絞ったページ」で呼び出しコードが変わっても、同じ定数を参照する限り文字列は必ず一致する。

**題名**: `titleFromPath`（`content/title-from-path.ts`）が、パスの最後の部分（ルートでは `/`）を返す。検索の結果の題名（`SearchResultMapper`、要件 3.9）と同じ関数を使い、2 か所で決め方がずれないようにする。固定リンクでパス全体ではなく題名だけを出す理由は research.md の「固定リンクで出すのは、パス全体ではなく題名だけ」。

**通信契約の使い方**: `restricted: true` の応答に `updatedAt` を入れ、`path` には「場所として表示する文字列」（実在のパス・題名・固定文言のどれか）を入れる。`@growi/chat` の型の形はそのままで、この意味は protocol の design.md の `CommandResponse` の説明にも書いてある。型を変えずにこう使う理由は research.md の「通信契約の型は変えず、`restricted: true` の応答に `updatedAt` を入れてよいことにする」。

#### Requirements Traceability

| Requirement | Summary | Interfaces | Flow |
|---|---|---|---|
| 6.6 | 固定リンク・公開範囲を絞ったページならパスを含めない | `ResolvedUrlTarget`, `LinkPreviewResult` | `Hidden` はい → `Unavailable` |
| 6.7 | パスで指す URL ならパスを含める | `LinkPreviewResult` | `FoundByPath` はい → `PathOnly` / `T2` / `Full` |
| 6.8 | 固定リンクの「見つからない」と「公開範囲を絞ったページ」を区別できない応答にする | `ResolvedUrlTarget`, `LinkPreviewResult` | `FoundById` いいえ → `Unavailable`、`Hidden` はい → `Unavailable` |
| 6.9 | 公開範囲が「公開」でログインが必要な GROWI なら、題名（パス）と更新日時だけ | `LinkPreviewResult` | `Guest` いいえ → `T1` / `T2` |
| 6.10 | 6.9 で固定リンクなら題名。パス全体は出さない | `LinkPreviewResult`, `titleFromPath` | `T1` |
| 6.11 | 6.9 でパスで指す URL ならパスと更新日時 | `LinkPreviewResult` | `T2` |
| 6.12 | 公開範囲を絞ったページは GROWI の設定に関わらず更新日時を出さない。固定リンクは存在しない場合と同じ応答、パスで指す URL はパスだけ | `LinkPreviewResult`, `PERMALINK_UNAVAILABLE_MESSAGE` | `Scope` いいえ → `Unavailable` / `PathOnly` |

---

### 通知を 2 段に分ける（要件 2.4 / 2.5 の両立）

**この 2 つは 1 段では両立しない。** 要件 2.5 は「通知が失敗してもページ操作は完了させる」、
要件 2.4 は「投稿できなかったことを運用者が後から確認できる形で記録する」。
待たなければ結果を受け取れず、待てばページ操作が通知に引きずられる。

さらに**再送する主体が居ないと、`requestId` と proxy 側の `processed_notification_target` が働かない**。
重複を取り除く仕組みだけがあって、受け止める相手が居ない状態になる。

```
① ページ保存の処理  →  chat_notification_outbox に 1 行書き、送り手に送り始めを頼んで、送信を待たずに戻る（要件 2.5・2.10）
                          ↓
② OutboxDispatcher（requestDrain、または 5 分ごとの定期処理）
      → 行の種類（kind）の送り方で proxy へ送る → 結果を受け取る → 行に書き戻す
      → 届かなければ間隔を空けてやり直す（同じ requestId・**まだ posted でない宛先だけ**。要件 10.4）
      → 諦めた分と bot-not-in-channel を運用者が見られる場所に残す（要件 2.4）
```

**同じ書き留めと送り手が、`agent` の答えも運ぶ。** 行は種類（`kind`）を持ち、`notification` の行は通知の宛先と本文を、
`command-answer` の行は `agent` の答えを持つ。取る・送り直す・諦めるの仕組みは 1 つで、種類ごとに違うのは「1 件の送り方」だけである。

**文面は `NotificationContent` が作る。** `enqueue` が `markdown` を受け取るのは、
**非公開ページの本文を落とす作業を `PublicPageFilter` が済ませた後**だからである
（`containsRestrictedPage` は proxy への申し送りにすぎず、落とす場所ではない）。
Gen 1 では `server/util/slack.js`（202 行）が本文を 2000 文字で切って埋め込み、更新時は差分を作っていた。
その仕事は Gen 2 でもそのまま残る。

```typescript
// outbox/chat-outbox.ts
type OutboxEntry =
  | { readonly kind: 'notification'; readonly relationId: string;
      readonly targets: ReadonlyArray<{ platform: PlatformName; channelId: string }>;
      readonly markdown: string; readonly containsRestrictedPage: boolean }
  | { readonly kind: 'command-answer'; readonly relationId: string;
      readonly requestId: string;   // 元の agent の依頼の requestId
      readonly answer: AgentAnswer };

export interface ChatOutbox {
  /** 行を書き、印を付け、送り手に requestDrain を頼む。**行を書いたら解決し、送信を待たない** */
  enqueue(entry: OutboxEntry): Promise<void>;
}

// outbox/outbox-dispatcher.ts
type DeliveryVerdict =
  | { readonly outcome: 'sent'; readonly result?: unknown }
  | { readonly outcome: 'retry'; readonly result?: unknown; readonly retryAfterMs?: number };

/** 失敗は例外ではなく retry で返す */
type Deliverer<K extends OutboxKind = OutboxKind> = (row: OutboxRow<K>, now: Date) => Promise<DeliveryVerdict>;
type DelivererTable = { readonly [K in OutboxKind]: Deliverer<K> };   // 全種類が必須

export interface OutboxDispatcher {
  /**
   * 未送信・再送待ちの行を処理する。
   *
   * **複数台のうち 1 台だけが実行する仕組みを、この feature が用意する必要がある。**
   * リポジトリに共有の分散ロックは無い（`server/service/cron.ts` は `node-cron` をそのまま回し、
   * `crowi/index.ts` は全インスタンスで無条件に起動する。`features/news` は最大 5 時間の
   * ランダムな待ち時間で散らしているだけで、`s2s-messaging` の redis 実装は警告を出す空実装）。
   * **MongoDB の条件つき更新（`findOneAndUpdate` で `state` を奪う）で 1 行ずつ排他する**のが最も軽い。
   * 行単位なので、複数台が同時に走っても同じ行を 2 回送らない。
   *
   * **奪った印には期限を付ける（`claimedAt`）。** 期限が無いと、送っている途中で
   * プロセスが落ちた行が `claimed` のまま**誰のものでもなくなり**、やり直しの対象にも
   * `given-up` にもならない。要件 2.4 が最も働いてほしい場面で働かなくなる。
   * 奪う条件は「`nextAttemptAt` が来た `pending` の行」または「`claimed` だが `claimedAt` が
   * `CLAIM_STALE_AFTER_MS`（4 分）より古い行」。`state` は `'pending' | 'claimed' | 'sent' | 'given-up'`。
   * `now` は drain を始めた時刻で、行を取った時刻（`claimedAt`）は `now` + drain が始まってからの経過時間にする。
   */
  drain(now: Date): Promise<{ sent: number; failed: number; givenUp: number }>;
  /** 同時に 1 つだけ走らせる。走っている間に頼まれたら、終わった後にもう 1 回だけ走らせる。失敗にならない */
  requestDrain(): Promise<void>;
}

const createOutboxDispatcher: (deps: { readonly deliverers: DelivererTable /* ... */ }) => OutboxDispatcher;
```

- **誰が回すか。** GROWI には `state` の列を持つコレクションを定期的に回す形が既に 3 つある
  （`page-bulk-export` / `audit-log-bulk-export` / `growi-vault`。いずれも `server/service/cron.ts` の
  `CronService` を継承し、後者には `resilience/retry-policy.ts` もある）。**4 つ目を新しく起こさず
  `CronService` を継承する**（`OutboxDispatchCronService`、5 分間隔。下記「定期処理」）。
  `crowi/index.ts` の `setupCron` から、すべてのプロセスで起動する。
  解除済みの連携の掃除はこの定期処理では行わない（別の定期処理。下記「紐付けの一意性に workspace の軸が要る」）。
  やり直しの間隔は `growi-vault` の retry-policy に倣う
- **`requestId` は行を作るときに 1 度だけ採番し、再送しても変えない**（要件 10.4）。答えの行は、元の `agent` の依頼の `requestId` をそのまま持つ
- **やり直しは宛先ごと。** proxy は `(relationId, requestId, platform, channelId)` の単位で記録するので、
  `posted` になった宛先は飛ばされ、失敗した宛先だけが再び試される。
  `(relationId, requestId)` だけで記録する形だと、**やり直しは記録を読み直すだけで投稿を一度も試みない**
- **署名は作り直す。** `requestId` は据え置くが `nonce` と `created` / `expires` は取り直す
  （protocol の `MessageSignature` の不変条件。しないと 2 回目が必ず `replayed` で弾かれる）
- **`enqueue` は関係を 1 つだけ取る。** 要件 2.6 は紐づく全ての連携先へ配ることを求めるので、
  **呼ぶ側が関係ごとに繰り返す**（1 件だけ入れて終わる実装にならないよう明記する）。
  **実装（task 8.1）は `targets` を1宛先ずつの1要素配列で呼び、同じ関係に複数の宛先があっても
  1回にまとめない**（宛先ごとに別の行・別の`requestId`になる）。`DestinationRegistry` が
  宛先ごとに`dispatch`を呼ぶ形（種類で分岐しない設計、要件12.2/12.3）を保つための選択で、
  task 8.2 のやり直しの単位（`(relationId, requestId, platform, channelId)`）は行ごとに
  自己完結するため崩れない。まとめて1行にする最適化は将来の改善として残す
- 書き留める契機は 3 つ。**管理者がパス条件ごとに設定した通知**（要件 2.1）、
  **編集した人がページの保存時に宛先を指定した通知**（要件 2.2）、**`agent` の答え**（要件 15.6）。どれも同じ outbox に入る
- やり直しは間隔を空けて数回（`NOTIFICATION_RETRY_CONFIG`。両方の種類で使う）。5 回目の失敗で `given-up` として残し、行の `result` に最後の理由を残す（要件 2.4・15.11）
- **`inventory-not-ready` は諦めの回数に数えない。** proxy がまだチャンネルの一覧を取れていない
  というだけの失敗で、**10 分待てば直る**。ふつうの失敗と同じ数え方をすると、
  紐付けた直後の通知が数回で `given-up` に落ちる。間隔を長くしてやり直す
- **宛先の集合を種類で分岐しない。** 既存の `GlobalNotificationSettingType` は `{ MAIL, SLACK }` の閉じた 2 値で、
  分岐は `routes/apiv3/notification-setting.js` の入力検査（`isIn(['mail','slack'])`）と種類の切り替え時の後始末、
  型の宣言（**`models/GlobalNotificationSetting/consts.ts:16-19` の 1 か所だけ**。
  `index.ts:177-180` は再輸出、`types.d.ts:5` は型の取り込み）、
  **クライアント側 4 ファイル**（`client/interfaces/global-notification.ts:1-6`、`GlobalNotificationList.jsx`、
  `NotificationTypeIcon.tsx`、`ManageGlobalNotification.tsx`）に散っている。
  なおクライアント側の宣言は server 側とは**別物**で、鍵の名前も食い違っている（`Email` 対 `MAIL`）。
  3 つ目を足す形は `.claude/rules/coding-style.md`「モード名で分岐しない」に反する。**宛先の集合を受け取って配る形へ寄せる**
- **既存の `Promise.all` を「他が落ちる」と読まない（実コードで確認）。** `.map()` がすべての送信を
  先に走らせるので、**止まるものは無い**。実際に起きているのは、**最初に失敗した 1 件で `Promise.all` が
  終わり、残りの成否が捨てられる**ことと、呼び出し側がそれを log の 1 行に飲み込むこと
  （`create-page.ts:262-264`、`update-page.ts:201-203`、`comment.js:397-399`）。
  つまり問題は「他が落ちる」ではなく**「結果が見えなくなる」**である
- **それでも Gen 1 の送信処理は変えない。** umbrella の `requirements.md` は Out of scope に
  「Gen 1 の実装の変更 — Gen 1 には手を入れない」を置いており、本 spec の Out of Boundary も
  Gen 1 は読むだけと書いている。**sub-spec の判断で umbrella の範囲は広げられない。**
  変えるべきだと考えるなら、先に umbrella 側を直す。
  Gen 2 の宛先は**既存の `Promise.all` の外**に足し、Gen 2 側だけが宛先ごとの成否を返す
  （要件 2.6 は Gen 2 に対する条件であり、Gen 1 の振る舞いを求めていない）
- **パス条件の突き合わせを二重に書かない。** 既存の `findSettingByPathAndEvent` が
  `generatePathsToMatch`（外へ出していない関数）で `/a/b/c → /a/b/c, /a/b/*, /a/*, /*` を作っている。
  **この関数を外へ出して共有する。振る舞いは変えない** — 置き場所を変えるだけなので、
  「Gen 1 には手を入れない」（上記）との線引きは保たれる

#### 種類つきの書き留めと送り手（Batch / Job Contract）

- **Trigger**: (1) `enqueue` の直後の `requestDrain`（要件 2.10）、(2) 定期処理（`'*/5 * * * *'`）。定期処理も `drain` を直接呼ばずに `requestDrain` を通るので、書き留めた直後の送信と定期処理が同じプロセスの中で重ならない
- **`requestDrain`**（`outbox/coalescing-runner.ts` の `createCoalescingRunner`）: プロセスの中で、同時に走る `drain` を 1 つに限る。走っている間の頼みは、何件あっても終わった後の 1 回にまとめる。返す Promise は失敗にならず、頼んだ後に始まった drain が終わったときに解決する。失敗はログ（例外の名前とメッセージだけ。HTTP の例外は署名つきのヘッダを持つため）に残し、`enqueue` の呼び出し元へは伝えない（要件 2.5）
  - 1 回の `drain` は 50 行まで扱う。50 行を扱い切った drain の後は、もう一度 drain する。この繰り返しが取るのは、`requestDrain` の 1 回の実行が始まった時点で送る時刻が来ていた行と、取り直してよい古い取得の行だけで、同じ行は 1 回の実行の中で 2 度取らない。実行の途中で書き留めた行は、その書き留めが頼んだ次の実行が送る
- **取り直し**（要件 2.11）: `CLAIM_STALE_AFTER_MS` は 4 分。途中で止まった送信は、取ってから 4 分後の最初の定期処理で取り直されるので、最長でも 4 + 5 = 9 分で送り直しが始まる。これは、取り直すプロセスが「連携あり」と覚えている場合の値で、連携ができてから 10 分以内に別のプロセスが「連携なし」と覚えていると、最長で約 15 分になる（要件 2.9 と同じ前提。下記「連携が無い GROWI では問い合わせない」）
- **送り方の表**（`outbox/deliverers.ts` の `OUTBOX_DELIVERERS`。単一の宣言）: 種類ごとに「1 件の送り方」を 1 行持つ。表は全種類が必須で、種類を足して送り方を書き忘れると型検査で失敗する。送り方は `kind` だけを絞った行（`OutboxRow<K>`）を受け取る。取る行は、そのプロセスのコードが知る種類（`OUTBOX_KINDS`）の行だけである。送り手の唯一のインスタンス `outboxDispatcher` も同じファイルにある
- **判定**: 送り方は `sent` か `retry` を返し、失敗を例外で投げない（投げると、その行は `claimed` のまま 4 分残り、その drain は残りの行を送らずに終わる）。`retryAfterMs` 付きの `retry` は「相手の準備がまだ」の意味で、回数に数えず、その時間だけ待つ（通知の `inventory-not-ready`）。付けない `retry` はふつうの失敗で、回数に数えて間隔を延ばす
- **通知 1 件の送り方**（`notification/notification-deliverer.ts`）: 宛先ごとの結果の合成と `inventory-not-ready` の特例を持つ
- **答え 1 件の送り方**（`outbox/command-answer-deliverer.ts`）: `sendCommandAnswer` を呼ぶ。結果が `delivered`・`undeliverable`・`unknown-request` なら `sent` で、`result` に `{ status }` を残す。`in-progress` と、呼び出しの失敗（打ち切りを含む `unreachable`・`http-error`・`malformed-response`・`rejected`・`unknown-relation`・`no-signing-key`）は、どれも回数に数える `retry`（`retryAfterMs` を付けない）で、`result` に `{ status: 'in-progress' }` か `{ failure: '<理由>' }` を残す。`in-progress` を数えるのは、数えないと `in-progress` を返し続ける proxy に永久に送り直すためである。送信が例外を投げたときは `{ failure: 'unexpected-error' }`、`answer` の無い答えの行は送らずに `{ failure: 'missing-answer' }` とし、どちらも数える `retry` にする
- **結果を行に書く**: 行の結果は、`_id` に加えて「`state` が `claimed` で、`claimedAt` が取ったときの値のまま」を条件に書く（全種類の行）。4 分を超えて止まったプロセスの結果は、その間に別のプロセスが行を取り直していれば書かずに捨て、警告をログに書く。条件が無いと、別のプロセスが送り終えて本文を消した答えの行を、止まっていたプロセスが `pending` に戻し、次の送信が `missing-answer` で諦めてしまう
- **残し方**: 送れた行からは、種類に関係なく `answer` を消す（送り手が `$unset` する）。送れた行は `kind`・`relationId`・`requestId`・`state`・`result` を残して 30 日で消える。諦めた答えの行は、書いた時刻（`createdAt`）から 7 日で消える（行は書かれてからおよそ 30 分で諦めるので、諦めてから 7 日弱）。諦めた通知の行は、運用者が確認するまで残る
- **冪等性**: 行ごとの条件つき更新で取り合う。答えは、1 件の依頼につき 1 行しか書き留められない（上記「依頼の行の状態」の一意の部分索引）。送り直しで同じ答えが 2 回届いても、proxy が `requestId` で 2 回目を届けない

#### 定期処理

`OutboxDispatchCronService`（`outbox/outbox-dispatch-cron.ts`）は 5 分に 1 回（`'*/5 * * * *'`）動く。各回の最初に、この GROWI に
チャット連携があるかを確かめ（要件 2.7。下記「連携が無い GROWI では問い合わせない」）、無ければ何もしない。あれば、止まった `agent` の実行の掃除（`sweepStaleAgentRequests(now)`）→ `requestDrain` の順に呼ぶ。

- 掃除を先にするのは、掃除が書き留めた答えが、その回の drain の時点で既に書かれているようにするため（書き留め自体も送り手を起こすので、順は届く時刻をほとんど左右しない）
- 2 つの段はそれぞれ失敗を捕まえてログ（段の名前と例外の `name`）に書く。掃除が失敗しても drain は頼まれ、drain の頼みが失敗しても掃除は済んでいる
- 定期処理は掃除のファイル（`agent/sweep-stale-agent-requests.ts`）を直接読み、掃除のファイルは `outbox/chat-outbox` を直接読む（`outbox/index.ts` は定期処理を読み込むので、掃除が index を通すと import が輪になる）。どちらも AI の部品は読み込まない

#### 連携が無い GROWI では問い合わせない（要件 2.7〜2.9）

書き留めの定期処理は、チャット連携を使っているかに関係なく、すべてのプロセスで 5 分ごとに動く。
GROWI.cloud のように多くの GROWI が 1 つのデータベースを共有する環境では、使っていない GROWI の問い合わせも
テナントの数に比例してかかり続ける。そこで各回の最初に `IntegrationPresence`（`server/integration-presence.ts`）へ
「この GROWI に連携があるか」を尋ね、無ければ何もしない。

```typescript
/** How long a presence answer, either way, is trusted before asking again. */
export const PRESENCE_ANSWER_TTL_MS = 10 * 60 * 1000;

export interface IntegrationPresence {
  /** True when at least one `chat_relations` row exists, in any state. */
  hasAnyIntegration(now: Date): Promise<boolean>;
  /** Record that this process just wrote an outbox row. Never queries. */
  markPresent(now: Date): void;
}
```

- **判定は `ChatRelation.exists({})`。状態で絞らない。** 解除済みで保持期間中の行も数える。
  解除済みの行は掃除の対象なので、数えないと掃除が飛ばされる
- **答えは「ある」も「無い」も、決めた時刻から 10 分覚える。** 覚えている間は問い合わせない。
  「ある」も期限で切るのは、最後の連携が掃除で消えた後に、問い合わせを飛ばす状態へ戻るため
- **`chatOutbox.enqueue` は、行の書き込みに成功した直後に `markPresent` を呼ぶ。**
  問い合わせはせず、そのプロセスの答えを「ある」にする。書き込みが失敗したら印を付けない。
  これで、書き留めたプロセスは、覚えた「無い」が残っていても次の回で送信待ちの行を探す（要件 2.8）。
  問い合わせをしないので、ページ保存の時間は延びない（要件 2.5）。書き留めた直後の送信（`requestDrain`）は、この判定を通らない
- **書き留めたプロセスが送る前に止まったとき**は、ほかのプロセスが、覚えた答えの期限が切れた後の
  最初の回で問い合わせ、「ある」を得て送る（要件 2.9）。答えを決めた回の起動の遅れを δ0、k 回後（5k 分後）の回の遅れを δk とすると、
  答えが切れるのは `k × 300 秒 + δk − δ0 ≥ 600 秒` のときなので k = 2 か 3（10 分後か 15 分後の回）。
  行はその答えを決めた後に書かれるので、書いてから送るまでは最大およそ 15 分（覚えている答えの期限 10 分＋定期処理の間隔 5 分）
- **問い合わせが失敗したら「ある」を返し、答えは覚えない**（警告をログに残す）。
  判定の失敗で通知を止めるより、問い合わせが 1 回増えるほうがよい。次の回でもう一度問い合わせる
- **期限切れの答えを同時に見た呼び出しは、問い合わせ中の 1 つの Promise を共有する。**
  2 つの定期処理が同時に尋ねても問い合わせは 1 回で、「10 分に 1 回以下」（要件 2.7）を守る
- **問い合わせ中に付いた `markPresent` の印は残す。** 問い合わせの結果は、印より古い時刻で決めた答えなら上書きしない
- 時刻は呼ぶ側が `now` で渡し、この部品は時計を持たない。定期処理は差し替え口 `clock` から時刻を取る
- 状態はプロセスの中だけに持ち（`{ present, decidedAt }` を丸ごと置き換える）、再起動で空に戻る。
  GROWI の 1 プロセスは 1 つのデータベースにだけ接続するので、プロセスの答えがそのテナントの答えになる。
  `integrationPresence` はプロセスに 1 つで、2 つの定期処理（書き留めの送信と、解除済みの連携の掃除）と `enqueue` が共有する

#### 書き留めた直後に送る（要件 2.10・2.11）

`chatOutbox.enqueue` は行を書いた後、送り手に `requestDrain` を頼み、送り終わるのを待たずに返る。ふつうの通知と答えの最初の送信は、この経路が担う。
定期処理（5 分に 1 回）が拾うのは、間隔を空けたやり直しと、途中で止まった送信の取り直しである。間隔を 5 分にできるのは、最初の送信を直後の経路が担うためである
（research.md「通知の定期処理の間隔は、直後に送る経路と一緒に延ばす」）。

1. `drain(now)` は、誰から何度呼ばれても安全（行ごとの条件つき更新）。「定期処理だけが呼ぶ」という前提をコードにも文書にも置かない
2. 「送るべきものができた」ことを知る場所は `enqueue` の 1 か所だけ
3. 連携があるかの判定は定期処理の中だけで使い、`drain` と `requestDrain` の中には入れない。直後に送る経路は、行を書いたばかりなので判定が要らない

---

### 要件 12.4 — 宛先が重なるときの注意喚起

**Gen 1 側に workspace の識別子が無い。** `SlackAppIntegration` が持つのはトークン 2 本と権限の Map だけで、
どの Slack workspace につながっているかを保持していない（実コードで確認済み）。
したがって「Gen 1 と Gen 2 が同じ workspace か」を識別子で突き合わせることはできない。

**そこで判定はチャンネル名の一致で行う。**

- Gen 2 の宛先は `PairingResult.workspace`（`workspaceId` / `workspaceName`）を持つ
- Gen 1 の宛先は `slackChannels` の文字列だけを持つ
- **同じチャンネル名が Gen 1 と Gen 2 の両方の宛先にあれば、設定の時点で運用者に示す**

正確ではない（別の workspace に同名のチャンネルがあれば誤検知する）が、要件 12.4 が求めているのは
**設定の時点での注意喚起**であり、誤検知の側に倒すのが妥当である。
「判定できないので可能性があります」としか出せない形よりは実用に足る。

---

### ChatAccountLink

**Contracts**: Service [x] / State [x]

- 状態モデル: `{ relationId, userId, platform, accountId, linkedAt }`、**`(relationId, platform, accountId)` に複合ユニーク索引**
- **`User` に項目を足さない。** 要件 7.1 が 1 ユーザー対 N アカウントを求めるため別コレクションにする。
  Gen 1 の `User.slackMemberId` はそのまま残し、Gen 2 は参照しない
- **紐付けは GROWI ごとに成立する**（要件 7.2）。他の GROWI での紐付けには影響されない
- 本人確認（要件 7.3）: 利用者がチャットで紐付けを求めると、GROWI が**一度きり・短時間で失効するリンク**を
  本人宛ての返事（本人にだけ見えるメッセージ、出せなければ本人への DM）で返す。**GROWI にログインした状態で**そのリンクを開いて承認したときに成立する

#### 一度きりのリンクは既存の仕組みに倣う（新しく起こさない）

GROWI には同じ形のものが既に 3 つある（`models/password-reset-order.ts` /
`models/user-registration-order.ts` / `models/transfer-key.ts`）。**`password-reset-order.ts` を手本にする** —
`crypto.randomBytes(256)` で token を作り、`expiredAt` は 10 分後、`isRevoked` /
`isExpired()` / `revokeOneTimeToken()` を持つ。消費する route の手本は `routes/apiv3/forgot-password.ts`。

| 段 | 何をするか |
|---|---|
| 発行 | `AccountLinkStartRequest` を受けて `chat_account_link_orders` に 1 行作り、`linkUrl` と `expiresAt` を返す |
| 承認画面 | 専用ページ `pages/me/chat-integration/account-link/[token].page.tsx`（サイドバーなし。要件 7.9）。**ログイン必須**。**どの GROWI に、どの GROWI ユーザーとして、どのチャットアカウントを結び付けるのかを画面に出す** — 出さないと利用者が取り違えたまま承認する（要件 7.10）。`workspaceName` と `platform` は `chat_relations` から、チャットアカウントの表示名は注文（`chat_account_link_orders.accountDisplayName`）から引いて添える。ログイン中のユーザー（`name` と `username`）と GROWI の名前（`useAppTitle()`・`useSiteUrl()` のホスト。ポート番号があれば含める。同じホストで別のポートの GROWI と取り違えないため）も出す。有効期限と「心当たりがなければ承認せずに閉じてください」も出す（要件 7.12） |
| 承認 | `chat_account_links` に書き、**同じトランザクションで token を失効させる**。既に別の利用者に紐付いていれば複合ユニーク索引が弾き、`taken-by-another-user` として扱う（要件 7.4） |
| 失効 | `expiredAt` の TTL 索引で自然に消える |
- **表示名は識別の根拠にしない。** Slack などの表示名は本人が自由に決められる。承認画面は表示名を出すときも、**識別子（`accountId`）と workspace を同じ強さで必ず併記する**（要件 7.10・7.11）。表示名が無い注文は識別子だけを出す。表示名・workspace 名・識別子は `<bdi>` で囲み、右から左への制御文字で並びを入れ替えられないようにする
- 承認画面のトークンは `router.query.token` から読み、**サーバーが発行する形（32 バイトの 16 進 64 桁）に合うものだけ**を API の経路に入れる（細工したリンクが別の API を指さないようにする）。承認後に注文は失効するので、承認画面は再取得（フォーカス・再接続）で取り直さない。成功の画面は承認した時点の表示データから描き、あわせて SWR のキャッシュを「取り消し済み」（`mutate(null, { revalidate: false })`）にして、画面を作り直してもキャッシュの注文がまた承認できる形で出ないようにする
- **「無効または期限切れ」を出すのは、サーバーが code `invalid-or-expired` の 404 を返したときだけ。** 注文の取得と承認の API は、有効でないトークンに、理由（存在しない・使用済み・期限切れ）によらず同じ code の 404 を返す（理由を外に漏らさない）。通信の失敗・5xx・ログイン切れは「無効」と区別して扱い、取得の失敗は `load_failed`、承認の失敗は結果 `failed` と `approve_failed` を出す。承認ボタンは押せるまま残し、やり直せるようにする
- 一意性の衝突（要件 7.4）は**複合ユニーク索引で**実現する。アプリ側の事前確認だけに頼らない
- 解除（要件 7.5）: 行を削除する。以降の書き込みは要件 7.6 の経路に落ちる
- **GROWI ユーザーが使えなくなったとき**: GROWI の利用者削除は文書を消さず `status` を
  `STATUS_DELETED`(4) に変えるだけである（`models/user/index.js:374-380`）。したがって
  **掃除の引き金は「文書が消えたとき」ではなく「`status` が `STATUS_ACTIVE` でなくなったとき」**にする。
  ただし行を消す必要は無い — `resolveActor` が状態を見て `user: null` にするので（上記）、
  **紐付けの行は残したままで安全**である。利用者が復帰したときに紐付け直さずに済む

### 管理画面の関係の状態（要件 9.10–9.13）

GROWI の記録（`chat_relations.state`）は `active` / `unpaired` の 2 つだけで、チャット側で関係が解除されたことを GROWI は知らない。知る手段を新しく作らず（proxy → GROWI の通知を足すと `@growi/chat` と proxy の契約が変わる）、今ある信号を使う: 鍵を消した関係からの署名付きの呼び出しを、proxy は署名の検査で拒否して**空の 401** を返す。拒否の理由は返さない。

- `ProxyClient` は署名付きの呼び出しが 401 で答えられたとき `rejected` を返す。管理画面の経路（`connectionStatusHandler`）は `rejected` を `ErrorV3` の code にして **502** で返す。**401 のまま返さない**（クライアントの共通処理が 401 をログイン切れと読むため）
- `client/admin/relation-connection-state.ts` の純粋関数 `deriveRelationBadge(state, connectionStatusError)` と `isConnectionRejected(error)` が、`state` と接続の状態の問い合わせの失敗から、関係の行のバッジを決める。`apiv3` の失敗（配列の `errors[0].code`）を読む。フレームワークに依存しない

| `relation.state` | 接続の状態の問い合わせ | バッジ | 「Connection」の行 |
|---|---|---|---|
| `unpaired` | 問い合わせない | `unpaired`（灰色） | 出さない |
| `active` | 成功 | `active`（緑） | `connected` などの `health` |
| `active` | 失敗（`rejected`） | **「接続が切れています」（赤）** | 説明文（要件 9.11）。**古い `health` は出さない** |
| `active` | 失敗（それ以外） | `active`（緑のまま） | 「Failed to load connection status」（赤字） |
| `active` | まだ読み込み中 | `active`（緑） | 何も出さない |

- 「失敗（それ以外）」で緑のバッジを残すのは、GROWI の記録としては関係が `active` であり、切れたと断定できる材料が無いため（要件 9.12）
- **前に成功した値が SWR のキャッシュに残る。** SWR は再取得が失敗しても前の成功値（`data`）を返し続けるので `error` と `data` が同時に入る。`rejected` のときは `data` を出さない（出すと「connected」と「接続が切れています」が並ぶ）
- 説明文は原因を断定しない。時計のずれや鍵の不一致でも同じ状態になりうるので「チャット側で `unregister` された可能性」と書き、GROWI 側の関係を片付ける「Disconnect」（`UnpairButton`。proxy を呼ばず GROWI 側だけで完結するので、接続が切れていても動く）と、再度ペアリングを試す案内を添える。文言は `admin.json` の `chat_integration.connection_lost.badge` と `.detail`（管理画面は `admin` namespace だけを読み込む）。**自動では解除しない**（要件 9.13）

### 保存時の通知先の選択部品が保つ契約（要件 2.2）

選択部品の作りを変えても保つ。自由入力の欄が無い（`textbox`・`combobox` が無い）／出力は `relationId`・`platform`・`channelId` だけで `channelName` を含まない／2 つの workspace に同じ `channelId` があっても、選んだ方の `relationId` が出る／紐づく workspace が無ければ何も描かない。検索ボックスは付けない（付けると「選択肢からしか選べない」を崩しうる）。

### `agent` の権限の保存（要件 11.6・11.7）

- `agent` の権限は、`search`・`create-page` と同じ `chat_channel_permissions` の行で、コマンドごとに持つ（要件 11.6）。protocol の性質は `{ writes: true, targeting: 'single', directMessagePolicy: 'separate-flag', mayCreatePages: true }` で、ほかのコマンドは `directMessagePolicy: 'follows-all-channels'`、`mayCreatePages: false`
- 「DM で許す」は行の `allowedInDirectMessage`（boolean、省略できる。schema に既定値は無く、保存時に値があった行だけが持つ）（要件 11.7）。行から protocol の形への読み替えは `settings/allowed-channels.ts` の `toWireChannelPermission(row)` 1 か所で、`readRelationSettings`（管理画面の API と `settings-pull`）と `command-endpoint.ts` の `checkChannelPermission` の両方がこれを使う。値がある行だけ欄を付け、明示の `false` は `false` のまま返す。push は検査済みの設定をそのまま送る
- 保存時の検査（`admin/save-relation-settings.ts`）: `allowedInDirectMessage` が boolean でなければ `invalid-settings`。boolean でも、そのコマンドの `COMMAND_TRAITS[...].directMessagePolicy` が `separate-flag` でなければ（`false` でも）`invalid-settings` で断る。黙って捨てない。コマンドの名前では分岐しない
- 判定（protocol の `judge`）は、`channel.isDirectMessage` が真で、そのコマンドの `directMessagePolicy` が `separate-flag` なら、`allowedInDirectMessage === true` のときだけ許す。チャンネルの設定が `'all'` でも、DM の欄が偽なら DM では断る
- `agent` は、管理者が設定を保存するまで、どの連携でも使えない（`writes: true` のコマンドは、設定の行が無ければ断られる）

### ヘルプの内容（要件 14.2・14.6）

`buildHelpContent({ aiReady })`（`content/help-content.ts`）は、項目ごとに `requiresAi` を宣言し、`aiReady` が偽なら `requiresAi` の項目（`agent`）を含めない（要件 14.6）。コマンドの名前では分岐しない。`agent` の使い方の欄は `@GROWI agent [request]`。`aiReady` は `crowi.isAiReady()`（AI が有効で、モデルが設定されている）。

### 管理画面の `agent` の行（要件 11.6〜11.8）

- チャンネルの権限の表の行は `Object.values(COMMAND_NAMES)` から作る（`agent` の行が出る。要件 11.6）
- `mayCreatePages` が真の行（`agent`）に、ページを作りうることの注意書きを出す（要件 11.8）。`directMessagePolicy` が `separate-flag` の行（`agent`）に、「DM（Slack の AI アプリの画面を含む）で使わせる」の欄を出す（要件 11.7）。行の出し分けはコマンドの性質で決め、コマンドの名前では分岐しない
- 保存では、`separate-flag` の行にだけ `allowedInDirectMessage` を載せ（`false` も明示で送る）、ほかの行には付けない（付けるとサーバーが断る）。保存されていない行は未チェックとして読む
- チャンネルの設定が「未設定」でも DM をチェックした場合は、DM の許可を置く行が要るので、コマンドの既定の振る舞いの行（書き込みのコマンドは `allowedChannels: 'none'`）を送る。書き込みのコマンドは未設定でもチャンネルでは断られるので、チャンネルでの結果は同じである
- 文言は `admin.json` の `chat_integration.permissions.creates_pages_notice` と `allow_in_direct_message`（5 言語）。ja の DM の欄は「DM（Slack の AI アプリの画面を含む）で使わせる」

### 触れない部品

管理画面の「できること」の表（`CapabilityReportTable`）・チャンネルの権限の節（`ChannelPermissionsSection`）・通知の宛先の節（`NotificationDestinationsSection`）・`UnpairButton` は、`RelationRow` の中での並びを含め、roadmap 順 8 が作り直すまで変えない（チャンネルの権限の節の `agent` の行の注意書きと DM の欄は、上記「管理画面の `agent` の行」のとおり）。管理画面の、関係のバッジと「Connection」の行と、`agent` の行の注意書きと DM の欄以外の文言は英語の直書きのまま。

---

## Data Models（GROWI / MongoDB）

**この spec が新しく作るコレクションの一覧と、それぞれ「いつ誰が消すのか」。**

| コレクション | 主な項目 | 索引・寿命 |
|---|---|---|
| `chat_relations` | `relationId`, `proxyUri`, `platform`, `workspaceId`, `workspaceName`, `label`, `state`, `settingsVersion`, `createdAt`, `unpairedAt` | **`relationId` 単独で一意**（複合にしない。理由は下記）。**既にある `relationId` を返す `PairingResult` はペアリングを成立させず、管理者に知らせる**。**これが無いと送り先も分からない**（下記）。**紐付け解除（要件 9.7）では削除せず `state: 'unpaired'` にし、`unpairedAt` に解除時刻を持たせる** — `workspaceId` を残さないと繋ぎ直しのときに紐付けを引き継げない。`unpairedAt` は「いちばん新しい解除済みの行から引き継ぐ」（下記）の判定（引き継ぎ元になれる範囲も `unpairedAt` で絞る）と、45日掃除（task 8.2）が起点にする値で、`createdAt`（最初のペアリング時刻）では代用できない。消すのは**鍵・チャンネル権限・宛先**だけ（秘密鍵を残さない目的はこれで満たせる） |
| `chat_account_links` | `relationId`, `userId`, `platform`, `accountId`, `linkedAt` | **`(relationId, platform, accountId)` 複合ユニーク**（下記）。**利用者が解除するまで残る。** 関係の解除では消さない（下記の再ペアリングを参照） |
| `chat_integration_keys` | `relationId`, `side`(`own`/`peer`), `keyId`, `key`, `validFrom`, `revokedAt` | `(relationId, side, keyId)` 一意。**紐付け解除で削除**（秘密鍵を残さない） |
| `chat_notification_outbox` | `kind`(`notification`/`command-answer`), `requestId`, `relationId`, `targets`, `markdown`, `containsRestrictedPage`, `answer`, `state`, `attempts`, `claimedAt`, `nextAttemptAt`, `result`, `createdAt` | 種類つきの書き留め（collection の名前は `chat_notification_outbox`、Mongoose の登録名は `ChatNotificationOutbox`、TypeScript の名前は `ChatOutboxRow`）。`targets`・`markdown`・`containsRestrictedPage` は `notification` の行だけ、`answer` は `command-answer` の行だけが持つ（schema の必須もその種類の行だけ。`answer` の必須は作成時にだけ効く）。答えの行の `requestId` は元の `agent` の依頼の `requestId`。**`(state, claimedAt)` と `(state, nextAttemptAt)` に索引**（`drain` が奪うときに引く）、**`(relationId, requestId)` に索引**（結果を書き戻すときに引く）。**`kind: 'command-answer'` の行に限った `(relationId, requestId)` の一意の部分索引**（`relationId_1_requestId_1_command_answer_unique`。migration `20261116120000` が作る。同じ migration が `kind` の無い行に `'notification'` を補う。送り手は DB に入っている `kind` で行を選ぶ）。**送信済みは 30 日で TTL 索引により消す**（送れた行は `answer` を持たない）。諦めた答えの行は `createdAt` から 7 日で消す（`createdAt_1_command_answer_given_up_ttl`、部分条件 `{ kind: 'command-answer', state: 'given-up' }`。migration `20261116130000` が作る）。諦めた通知の行は運用者が確認するまで残す |
| `chat_processed_requests` | `relationId`, `requestId`, `response`, `processedAt` | `(relationId, requestId)` 一意。**TTL 索引で 24 時間**（再送が起こりうる間だけ）。`agent` の依頼は記録しない |
| `chat_agent_requests` | `relationId`, `requestId`, `userId`, `state`(`running`/`done`), `text`, `conversationKey`, `actor`, `channel`, `auditContext`, `startedAt` | 実行中の `agent` の依頼（上記「ChatAgentRequest」）。`(relationId, requestId)` 一意、`state: 'running'` に限った `userId` の一意の部分索引、`startedAt` から 24 時間の TTL 索引。索引は migration `20261116140000` だけが作る |
| `chat_request_nonces` | `relationId`, `keyId`, `nonce`, `expiresAt` | `(relationId, keyId, nonce)` 一意。**`expiresAt` に TTL 索引** |
| `chat_pending_pairings` | `registrationCode`, `proxyUri`, `growiUri`, `createdBy`, **`ownKeyId`**, **`ownKeyPair`（暗号化）**, `expiresAt` | `registrationCode` 一意。**`expiresAt` に TTL 索引**。要件 9.2 の所有確認に使う。**答えた `challenge` は記録しない** — どの問いにも答える形にしたため（上記） |
| `chat_challenge_attempts` | `registrationCode`, `sourceKey`, `windowStartedAt`, `count` | **主キー `(registrationCode, sourceKey)`。`windowStartedAt` に TTL 索引。** 回数の上限は**送り元ごと**に数えると決めたので、保留の行に 1 組だけ持つ形では足りない（1 つの保留に対して送り元は複数ある）。**`sourceKey` の決め方は protocol spec の「送り元アドレスの決め方」に従う** — `req.ip` は Express の `trust proxy` に従うので、GROWI 側でも同じ前提が要る（設定が無ければ送り元を区別できていないことを運用者に見せる） |
| `chat_account_link_orders` | `token`, `relationId`, `platform`, `accountId`, `accountDisplayName`（任意）, `isRevoked`, `createdAt`, `expiredAt` | `token` 一意。**`expiredAt` に TTL 索引**（既定 10 分）。要件 7.3 の一度きりのリンク。**`models/password-reset-order.ts` に倣う**（下記）。`accountDisplayName` は注文を新しく作るとき `actor.displayName` を保存する（前後の空白を落とし、空なら `null`）。使い回す注文は書き換えない |
| `chat_channel_permissions` | `relationId`, `commandName`, **`channelScope`**(`all`/`none`/`listed`), `allowedChannels` | **`(relationId, commandName)` 一意。** **`allowedChannels` の値を 2 つの欄に分けて持つ** — protocol の `RelationSettings.channelPermissions[].allowedChannels` は「`'all'`（全チャンネル）／`'none'`（どこでも不可）／チャンネル id の並び」のどれかを取るが、Mongoose の 1 つの欄でこの 3 択をそのまま持つには `Schema.Types.Mixed` にするしかない。`Mixed` にすると、(a) 知らない値が保存されるのを防ぐ enum の検査が効かなくなり、(b) 変更の検出が `markModified` の呼び出し漏れで静かに失敗する（呼ばないと古い値が残る）。そこで `channelScope` に 3 択を持ち、id の並びは `channelScope` が `listed` のときだけ意味を持つ形にした。**どちらの向きの読み替えも `settings/allowed-channels.ts` の 1 か所だけが知っている** — 行を直接読む書き方をすると、`'all'`（全チャンネルで可）が空の並び、つまり「どこでも不可」に見えてしまう。 **`allowedInDirectMessage`**（boolean、省略できる）は `directMessagePolicy` が `separate-flag` のコマンドの行だけが持つ（上記「`agent` の権限の保存」）。**`keep` の行は持たない** — migration `20261116150000` が `commandName: 'keep'` の行を消す（`down` は何もしない。`settingsVersion` は上げない。protocol の `parseRelationSettings` は知らない `commandName` の行が 1 つでもあると設定全体を断るので、この migration が先に流れていることが設定の送受信の前提になる）。 **行ごとの `updatedAt` は持たない** — protocol の `SettingsPushRequest.version` は関係ごとに 1 つの値なので、行ごとに持つと比べる基準が決まらない。版は `chat_relations.settingsVersion` に 1 つ持ち、**保存のたびに 1 増やす**。proxy が取りに来たときはそこから返す（要件 11.4） |
| `chat_notification_destinations` | `platform`, `channelId`, **`channelName`**, `pathPattern`, `triggerEvents`, `relationId` | `channelName` は表示と要件 12.4 の突き合わせ用。**`ChannelInventory` を引いたときに合わせて更新する**（名前は変わりうるので、古いままだと注意喚起が出たり出なかったりする）。管理者が設定する。Gen 1 の設定とは**別に保存する**（要件 12.2） |
| `chat_oauth_install_states` | `state`, `platform`, `createdBy`, `consumedAt`, `createdAt`, `expiresAt` | `state` 一意。**`expiresAt` に TTL 索引**（既定 5 分——account-link オーダーの 10 分より短い）。task 9.0 の CSRF 対策 `state`。**`consumedAt` で一度きりの使用を強制する**（`isRevoked` ではなく——人が明示的に取り消す概念ではないため） |

#### ペアリングの途中に、自分の鍵を置く場所が要る（順序の矛盾）

protocol の手順 ⑤ で GROWI は **③ で申告した秘密鍵で `challenge` に署名する**。
つまり**鍵ペアは ③ を送る前に作って保存されていなければならない**。
ところが `chat_integration_keys` の一意キーは `(relationId, side, keyId)` で、
その **`relationId` は ⑥ で proxy が採番して初めて手に入る**。このままでは置き場所が無い。

→ **ペアリングの途中の鍵は `chat_pending_pairings` の行に持つ**（`ownKeyId` と暗号化した `ownKeyPair`）。
⑥ で `PairingResult.relationId` を受け取った時点で `chat_integration_keys` へ移し、保留の行は消す。

**⑤ で署名するのは `challenge` そのものではない。** protocol の `pairingChallengePayload()`
（`growi-chat-pairing-challenge:v1:` + **登録コード** + `challenge`）に署名する。
**`proxyUri` は入れない** — GROWI 側は管理者が入力した文字列、proxy 側は自分の設定値と出どころが違い、
1 文字ずれただけでペアリングが 1 度も成立しないため。**両側が同じ文字列を持っている値だけで組み立てる。**
proxy 間の持ち回しは、登録コード（proxy が発行し ④ で送り返される乱数）が既に塞いでいる。
`challenge` だけに署名すると、**⑤ が「相手の指定した文字列に、後で本番のリクエスト署名に使う同じ鍵で
署名して返す窓口」**になり、登録コードを見た第三者が RFC 9421 の署名対象文字列を投げ込んで
その GROWI 本人として通る署名を手に入れられる。

**⑤ は、保留中の登録コードが生きている限りどの `challenge` にも答える。**
答えた内容を覚えて次から断る形にはしない（protocol spec「⑤ に条件が要る理由」）。
守りは 3 つ — 用途を示す接頭辞、**保留 1 件あたり 1 分 30 回**の上限（超えたら 429）、
`challenge` が base64url の 32〜128 文字であること（外れたら 400）。

**「1 回だけ答える」「同じ問いにしか答えない」にすると、外から潰される。**
⑤ は誰でも叩ける口なので、**登録コードを見た第三者が本物の proxy より先に自分の `challenge` で叩けば、
本物の ④ が来たときには断られる。** やり直しても記録は変わらないので、その登録コードでは二度と成立しない。
答えられる問いの数に上限を置いても、攻撃の手数がその数になるだけである。
症状は保留の失効と同じ 410 なので、運用者は原因に辿り着けない。

回数を増やしても危なくならないのは、**接頭辞が付いた文字列が RFC 9421 の署名対象としては
絶対に現れない**からである。署名を何本集めても本番のリクエストには使えない。

**`OwnershipChallenge` には送り主を示す値が入っていない**（`registrationCode` と `challenge` の 2 つだけ）。
したがって「送信先の proxy や申告した `keyId` と突き合わせる」形の確認は**書いても実装できない**。
守りとして数えない。③ で申告した鍵は、⑤ が**その鍵で署名する**ことで縛る。

> **設定の保存は 1 つのトランザクションで行う。** 権限の行（`chat_channel_permissions`）と
> 版（`chat_relations.settingsVersion`）が別のコレクションなので、片方だけ書けた状態がありうる。
> **版だけ進むと proxy は古い設定を新しいものとして受け取る。**
> devcontainer の MongoDB はレプリカセットなのでトランザクションが使える。

#### GROWI 側の受け口（proxy から届くもの）

**署名が要る口は `SignatureGuard` を通し、その後 `@growi/chat` の検査関数で本文の形を確かめてから**処理する
（署名は「経路上で書き換えられていない」ことしか示さない）。検査関数は契約ごとにある（`parseCommandRequest` ほか）。
**すべて `POST`。** パスと `op` は protocol spec の「口の一覧」が持つ。

| 口（`op`） | パス | 中身 | 署名 | 要件 |
|---|---|---|:--:|---|
| `command` | `/_api/v3/chat-integration/peer/command` | `CommandRequest` → `CommandResponse` | 要 | 3.6, 3.7, 4, 6, 14.2, 15.3, 15.4, 15.12 |
| `key-register-to-growi` | `/_api/v3/chat-integration/peer/keys/register` | `KeyRegistrationRequest` → `KeyOperationResult` | 要 | 10.5 |
| `key-revoke-to-growi` | `/_api/v3/chat-integration/peer/keys/revoke` | `KeyRevocationRequest` → `KeyOperationResult`。**有効な鍵が 0 本になる要求は `would-leave-no-valid-key` で断る** | 要 | 10.5 |
| `settings-pull` | `/_api/v3/chat-integration/peer/settings` | `OpOnlyRequest` → `SettingsPullResponse` | 要 | 11.4 |
| `account-link-start` | `/_api/v3/chat-integration/peer/account-link/start` | `AccountLinkStartRequest` → `AccountLinkStartResponse` | 要 | 7.3 |
| （署名なし） | `/_api/v3/chat-integration/peer/pairing/challenge` | `OwnershipChallenge` → `ChallengeResponse` | **不要** | 9.2 |

> **proxy 向けの口は `/peer/` の下にまとめる。** 同じ feature の中に管理画面が叩く口
> （設定の保存・チャンネル一覧の取得・ペアリングの申し込み）もあり、そちらは**普通の JSON API** である。
> 下記の生のバイト列の扱いを掛ける範囲を分けるために、接頭辞で切り分ける。

**署名を確かめた後、`acceptEnvelope()` で本体の `relationId` と `op` を突き合わせてから処理する。**

#### 二重に処理しないための手立ては口によって違う（要件 10.4）

**`requestId` を持つのは `CommandRequest` だけ**なので、他の口を同じ形では守れない。

| 口 | どう守るか |
|---|---|
| `command` | `chat_processed_requests` に `(relationId, requestId)` で記録し、2 回目は 1 回目の応答をそのまま返す。`agent` は記録せず、実行中の行（`chat_agent_requests`）の `(relationId, requestId)` の一意の索引で再送を見分けて `accepted` を返す（上記「HandleAgentCommand」） |
| `account-link-start` | **保留中のリンクがあればそれを返し、新しく作らない。** 作り直すと、再送のたびに一度きりのリンクが 1 本ずつ増える |
| `key-register-to-growi` | `(relationId, side, keyId)` が一意なので、同じ鍵の 2 度目の登録は**何も変えずに成功を返す** |
| `key-revoke-to-growi` | 失効は「`revokedAt` を立てる」だけなので、2 度目も結果が変わらない |
| `settings-pull` | 読み取りだけなので、何度呼ばれても変わらない |
| 所有の確認（署名なし） | **どの `challenge` にも答える**（上記）。同じ問いには同じ署名が返るので、結果は変わらない |

**「所有の確認」だけが署名なし**（proxy 側にもう 1 つ、ペアリングの申請がある）。
鍵がまだ無い時点の口なので署名で守れない。
**この口も `/peer/` の下なので本体は `Buffer` で届く** — 署名は無いが、
`JSON.parse` する手順は他の口と同じである。
守るのは**保留中の登録コードとの一致**と、**用途を示す接頭辞つきの文字列に署名すること**、
そして**口ごとの回数の上限**（保留 1 件あたり 1 分 30 回）である。

> **「1 つの保留につき 1 回だけ答える」「同じ問いにしか答えない」という形にしてはいけない。**
> ⑤ は誰でも叩ける口なので、**登録コードを見た第三者が本物の proxy より先に自分の `challenge` で叩けば、
> その登録コードでは二度とペアリングできなくなる。** 保留が生きている間は**どの `challenge` にも答える**
> （protocol spec「⑤ に条件が要る理由」）。

#### 署名の検証には**届いたバイト列そのもの**が要る（実コードで確認）

`content-digest` は本文のバイト列に対するハッシュなので、`verify` には**解析前のバイト列**を渡す必要がある。
ところが GROWI は `bodyParser.json({ limit: '50mb' })` を**アプリ全体に、すべての router より前に**
登録している（`server/crowi/express-init.js:116-117`）。router へ処理が回った時点で本文は読み終わっており、
残っているのは解析済みの JavaScript の値だけである。

**Gen 1 の書き方は写せない。** `routes/apiv3/slack-integration.js:41-48` は router の中で
`req.on('data', ...)` を後から付けているが、上の全体設定が読み切った後なので**何も拾わない**。
さらに受け取った塊を**文字列として足し込んでいる**ので、日本語のように複数バイトの文字が塊の境目で
分かれると壊れる。Gen 2 は `create-page` の本文（ページ 1 枚ぶん）を運ぶので、まさにその大きさになる。

→ **この feature の router だけ、全体の JSON 解析より前に生のバイト列で受ける。**

```javascript
// server/crowi/express-init.js — bodyParser.json より前に置く
const CHAT_INTEGRATION_PEER_PREFIX = '/_api/v3/chat-integration/peer';

app.use(
  CHAT_INTEGRATION_PEER_PREFIX,
  express.raw({ type: 'application/json', limit: '10mb' }),
);
```

`express.raw` は `req.body` に `Buffer` を入れ、`req._body` を立てる。
後続の `bodyParser.json` は `req._body` が立っている要求を飛ばすので、**既存の経路には影響しない。**
署名を確かめた後、この feature が自分で `JSON.parse` する。

- **掛ける範囲は `/peer/` の下だけ。** `/_api/v3/chat-integration` の全体に掛けると、
  **同じ接頭辞の下にある管理画面用の口まで生のバイト列になり、入力検査ごと動かなくなる**
- **`content-type` が `application/json` でなければ、署名の検証に入る前に断る。**
  `express.raw` はこの type のときだけ働くので、違う値で届くと `req.body` は空の object になる。
  `content-type` は署名対象なのでどのみち検証は通らないが、
  **`Buffer` である前提のコードがその手前で落ちる**
- **`Buffer` のまま扱う。** 文字列に足し込まない（複数バイトの文字が壊れる）
- **解析した値から本文を組み立て直してハッシュを取らない。** 鍵の並び順や数値の書き方が
  送信時と一致する保証が無く、**正しい相手が弾かれる**。Gen 1 の
  `packages/slack/src/middlewares/verify-slack-request.ts:52-57` がこの形になっているが、写さない
- 上限を 10mb にするのは、この口が運ぶのがページ 1 枚ぶんの本文だからである（全体の 50mb は要らない）

#### `mongoSanitize` を `/peer/` の下から外す（実測で確認）

GROWI は `express-mongo-sanitize` をアプリ全体に登録している（`server/crowi/express-init.js:150`）。
その `isPlainObject` は `typeof obj === 'object' && obj !== null` という判定なので、
**`Buffer` に対して真を返す**。すると `Object.keys()` が**全バイトぶんの添字**を返し、
1 バイトずつ正規表現の判定が走る。

実測: **1 MiB の `Buffer` で `Object.keys()` が 1,048,576 個・57 ms。**
その後さらに 1 件ずつコールバックが回るので、実際の費用はこれよりずっと大きい。
ページ 1 枚ぶんの本文を運ぶ `create-page` は、この大きさになりうる。

→ **`/peer/` の下を `mongoSanitize` の対象から外す。** そもそも `Buffer` に MongoDB の演算子は
入りようがないので、掛ける意味も無い。JSON に直した後の値には、この feature が自分で検査関数を掛ける。

`app.use(mongoSanitize())` は条件の無い登録なので、Express に「この道だけ外す」書き方は無い。包む。

```javascript
// server/crowi/express-init.js
const sanitizer = mongoSanitize();
const isChatIntegrationPeerRequest = (req) =>
  req.path === CHAT_INTEGRATION_PEER_PREFIX
  || req.path.startsWith(`${CHAT_INTEGRATION_PEER_PREFIX}/`);
app.use((req, res, next) =>
  isChatIntegrationPeerRequest(req) ? next() : sanitizer(req, res, next));
```

**区切り単位で判定する。** `req.path.startsWith(CHAT_INTEGRATION_PEER_PREFIX)` のように
文字列の前方一致だけで判定すると、`/_api/v3/chat-integration/peering` のような紛らわしい
隣接パスまで巻き込む。`===` か「接頭辞 + `/`」で始まるかの2択にすることで、この口自身と
その配下だけに絞る。

（実測は `Object.keys()` だけの値である。`sanitize()` 全体では 1 MiB で 133 ms、
**上限に決めた 10 MiB では 1,071 ms** — 要求 1 本で 1 秒以上、他の処理を止める。）

#### `/peer/` の下では session を張らない

`/peer/` の下で当たる全体設定を数え上げると、**session が残っている。**

- 全体設定は `/api-docs/` 以外のすべてに session を掛ける
  （`crowi/express-init.js:120-131` と `routes/avoid-session-routes.js` — 中身は `[/^\/api-docs\//]` の 1 件だけ）
- その設定は **`saveUninitialized: true`**、`rolling: true`（`crowi/index.ts:402-405`）
- 保存先は Redis が無ければ **MongoDB**（`connect-mongo`。`crowi/index.ts:432-437`）

つまり **`/peer/` への要求 1 本ごとに session の文書が 1 件 MongoDB に書かれ、
proxy が捨てる `Set-Cookie` が返る。** `rolling: true` なので応答のたびに書き直しも起きる。

重いのは**署名の要らない `/peer/pairing/challenge`** である。この口には回数の上限を置いたが、
その上限は router の中にある。**session はその手前の全体設定で張られるので、
上限に達して断る要求も、断る前に文書を 1 件書く** — 外から誰でも GROWI の DB に文書を積める経路になる。

→ **`routes/avoid-session-routes.js` に `^${CHAT_INTEGRATION_PEER_PREFIX}(\/|$)` を足す。**
末尾スラッシュを必須にすると（`/^\/_api\/v3\/chat-integration\/peer\//` のように）、
接頭辞そのもの（末尾に何も続かない `/peer` 単体）への要求を取りこぼす。
上記の消毒の判定と同じ「接頭辞そのもの、または接頭辞 + `/`」の区切り単位に揃える。
この口はチャットの proxy との機械同士のやり取りで、cookie も session も一切使わない。

**Gen 1 の `slack-integration` も同じ状態だが、直さない**（Gen 1 には手を入れない方針）。

> **CSRF は `ignoreMethods` だけでは判断できない（実測で確認、当初の記述は誤り）。**
> GROWI の `csurf` は `cookie: false` のとき、秘密の置き場を `req.session` から取る
> （`getSecretBag`）。**session が無いと、`ignoreMethods` を見る手前の `verifyConfiguration`
> で要求そのものを落とす**（500 相当のエラー）。同じ理由で `passport.session()` も
> `req.session` が無いと要求を落とす。**したがって session を `/peer/` の下から外すときは、
> `csurf` と `passport.session()` も同じ判定で同じ場所から外す必要がある**
> （元の登録位置は動かさない）。
>
> こう外しても安全性は落ちない。`csurf` を外して実際に検証が無くなるのは
> **PATCH だけ**である（`ignoreMethods` が他の方式を全て並べているため）。
> `/_api` の守りである `CertifyOrigin` は外さずそのまま残す。この関数は `Origin` ヘッダが
> 無い要求を同一元とみなすので、サーバ同士の POST は通る。`/peer` の口は全て POST と
> 決めているので当面問題にならないが、**将来 `/peer` の下に PATCH の口を足すときはここを
> 読み直すこと。**

> **メンテナンスモードでは止まる。** apiv3 は `unavailableWhenMaintenanceModeForApi` の下にある
> （`server/routes/index.js:215`）ので、メンテナンス中は proxy からの口が全て止まる。
> **通知は outbox に残るので後から回復する**が、**ペアリングと所有確認は失敗する**。
> これは意図どおりとする — メンテナンス中に新しい連携を成立させる必要は無い。

`ProxyClient`（GROWI → proxy）が送るもの:

**すべて `POST`。** パスは protocol spec の「口の一覧」が持つ。土台は `chat_relations.proxyUri`。

| 送るもの（`op`） | パス | 型 | 要件 |
|---|---|---|---|
| 通知（`notification`） | `{proxyUri}/chat-integration/notification` | `NotificationRequest` → `NotificationResult` | 2.1–2.6 |
| 設定の押し込み（`settings-push`） | `{proxyUri}/chat-integration/settings-push` | **`SettingsPushRequest`**（`version` つき） | 11.1, 11.2, 11.4 |
| 鍵の追加（`key-register-to-proxy`） | `{proxyUri}/chat-integration/keys/register` | `KeyRegistrationRequest` → `KeyOperationResult` | 10.5 |
| 鍵の失効（`key-revoke-to-proxy`） | `{proxyUri}/chat-integration/keys/revoke` | `KeyRevocationRequest` → `KeyOperationResult` | 10.5 |
| 能力の一覧（`capabilities`） | `{proxyUri}/chat-integration/capabilities` | `OpOnlyRequest` → **`CapabilityReport`** | 1.3 |
| 接続の状態（`connection-status`） | `{proxyUri}/chat-integration/connection-status` | `OpOnlyRequest` → `ConnectionStatusView` | 1.4（管理画面の「連携の状態」に出す） |
| チャンネルの一覧（`channels`） | `{proxyUri}/chat-integration/channels` | `OpOnlyRequest` → **`ChannelInventory`** | 2.2, 11.1（管理画面が宛先を選ぶため。**`channelName` が取れるので要件 12.4 の突き合わせもこれで解ける**） |
| ペアリングの申請（**署名なし**） | `{proxyUri}/chat-integration/pairing/submit` | `PairingSubmission` → `PairingResult` | 9.1–9.5 |
| `agent` の答え（`command-answer`） | `{proxyUri}/chat-integration/command-answer` | `CommandAnswerRequest` → `CommandAnswerResult`（`sendCommandAnswer`） | 15.6, 15.7, 15.19 |
| 会話の求め（`conversation`） | `{proxyUri}/chat-integration/conversation` | `ConversationRequest` → `ConversationResult`（`fetchConversation`） | 5.7, 5.13–5.17 |

**署名つきの呼び出しには、口ごとの打ち切り時間を付ける**（`OP_DEADLINES_MS: Record<SignedProxyOp, number>`。口が増えると、表に行が無いので型検査で失敗する）。
通知は、proxy が全部の宛先へ投稿し終えてから応答するので、proxy 側の上限（8 秒）より長い 15 秒、ほかの口は 10 秒にする。
直後に送る経路が、応答しない proxy で止まり続けないようにするためである。打ち切りには `AbortSignal.timeout` を使う（axios の `timeout` は、本文を少しずつ送る相手に効かない）。
打ち切りは `{ ok: false, reason: 'unreachable' }`、応答の形の不正は `malformed-response`、proxy が返した会話の失敗は `{ ok: true, response: { ok: false, failure } }` になる。

**設定を変えたら押し込む**（要件 11.4「次の実行から反映」はこれで満たす）。押し込みが失敗しても、
proxy が `SettingsPullResponse` で取りに来るので取りこぼしは埋まる。

#### `relationId` は単独で一意にする（複合ユニークにしない）

一度 `(proxyUri, relationId)` という案を採ったが、**誤りだったので戻した。**

**届くリクエストが関係を名乗る値は `relationId` だけである** — 署名ヘッダの `keyid` は
`relationId:keyId`、本体は `RequestEnvelope.relationId`。この GROWI が引く先も全部 `relationId` 単独である
（`chat_integration_keys` / `chat_request_nonces` / `chat_processed_requests` /
`chat_account_links` / `chat_channel_permissions`）。**どこにも `proxyUri` の軸が無い。**

`chat_relations` だけ複合にすると、`proxyUri` が違えば同じ `relationId` の行を 2 つ作れる。
すると `chat_integration_keys` の `(relationId, side, keyId)` は `proxyUri` を持たないので、
**2 台目の proxy の公開鍵が 1 台目の関係の「相手の鍵」として登録される** — 以後 2 台目は
1 台目になりすました署名を作れる。要件 10.6 が守ると言っているものが崩れる。

**`proxyUri` は鍵の材料にも向かない。** 署名の材料から `proxyUri` を外したのと同じ理由で、
末尾スラッシュ・大文字小文字・`:443` の有無が両側で揺れる。**一意制約は例外を投げず、ただ働かない。**

**GROWI 内部の代理キー（`chat_relations._id`）を立てて他の 8 コレクションをそれに載せ替える案も検討したが、採らない。**
代理キーを立てても、その手前に「`relationId` → 代理キー」の引き当てが要り、
**それが一意に決まるには結局 `relationId` の一意索引が要る。** 索引を張った時点で保証は済むので、
間接の層は何も足さず、8 コレクションを載せ替える費用だけが残る。**関係を指す軸は `relationId` 1 本に保つ。**

> **解除済みの行も一意索引の対象である。** 解除では行を消さず `state: 'unpaired'` のまま 45 日残すので、
> **proxy が繋ぎ直しのときに同じ `relationId` を再発行すると、ペアリングが弾かれる。**
> これが起きないのは **proxy が毎回新しい乱数を採番する**からである（protocol の
> 「`relationId` は推測できない値にする。連番にしない」）。前提としてここに書いておく —
> 書かないと、繋ぎ直しが通らないときに原因へ辿り着けない。

#### 関係を表すコレクションが要る理由

`relationId` を持つ行はいくつもあるのに、**その `relationId` が何を指すのか**（どの proxy か、
どのチャットサービスのどの workspace か、表示名は何か）を保持する場所が無いと、次が成立しない。

- `OutboxDispatcher` が**どこへ送るか**を決められない（Gen 1 は設定値 `slackbot:proxyUri` を持っていた）
- ペアリングの手順 ③（GROWI が `PairingSubmission` を proxy へ送る）を行う部品が無い
- 鍵の入れ替え（10.5）で新しい公開鍵を proxy へ渡す経路が無い
- チャンネル権限（11.1・11.2）の保存先と、proxy へ反映する経路（11.4）が無い
- 使える機能の一覧（1.3）と、どちらの連携がどのサービスに繋がっているかの表示（12.5）の材料が無い

#### 紐付けの一意性に workspace の軸が要る

**Slack のメンバー ID はその workspace の中でだけ一意**である。1 つの GROWI に複数の連携先が紐づく前提
（要件 2.6・8.1。Gen 1 でも最大 10 件まで作れる）では、`(platform, accountId)` だけを一意にすると
**別の workspace の別人が、同じ GROWI ユーザーとして解決される。**

protocol spec が「`keyId` を単独で鍵にすると別の関係のものを引く」を最も間違えやすい箇所として挙げているのと
**同じ形の誤り**である。したがって `(relationId, platform, accountId)` を一意にする。

> **再ペアリングで紐付けを失わせない。** `relationId` は proxy が採番するので、一度解除して繋ぎ直すと値が変わる。
> `chat_account_links` の一意キーを `relationId` にすると、**繋ぎ直しただけで全利用者の紐付けが消える。**
> そこで**索引は `(relationId, platform, accountId)` にしつつ、繋ぎ直しのときに引き継ぐ** —
> 解除では `chat_relations` の行を消さず `state: 'unpaired'` にして `platform` と `workspaceId` を残し、
> 繋ぎ直したときに**同じ `platform` と `workspaceId` を持つ解除済みの行**を探して紐付けを新しい `relationId` へ移し、
> 古い行を消す。**行を消してしまうと、古い `relationId` がどの workspace のものだったか分からなくなり、引き継げない。**
>
> **引き継ぎ元が複数あるときは、いちばん新しい解除済みの行から引き継ぐ。**
> 引き継ぎ元は保持期間の内側にある行に限る（`unpairedAt >= now − 45 日`。掃除の `$lt` の条件と境目が同じ）。
> 保持期間を過ぎた行は、掃除が消すより前でも引き継ぎ元にならない。
> 移す途中で `(relationId, platform, accountId)` がぶつかったら**新しいほうを残す**。
> **解除済みの `chat_relations` の行そのものも 45 日で消す**（`chat_account_links` と揃える）。
> 45 日の掃除は、通知とは別の定期処理（`UnpairedRelationSweepCronService`）が**1 日 1 回**回す（要件 9.8）。
> 毎日 2 時（`'0 2 * * *'`）にすべてのプロセスで動き、多くの GROWI が同じ瞬間にデータベースへ問い合わせないよう、
> 最初に最大 60 分ランダムに待つ。待った後に連携があるかを確かめ（上記「連携が無い GROWI では問い合わせない」）、
> あるときだけ掃除する。1 回の実行で期限切れの行をすべて消しきる（1 回の実行の上限は安全のための 10,000 件で、超えた分は翌日の実行が続ける）。掃除は紐付けを先に消し、関係の行は選んだときと同じ条件で消すので、
> 複数のプロセスが同じ日に回しても同じ結果に落ち着く。保持期間が過ぎてから消えるまでは最大 1 日と 1 時間。
> 管理画面の解除済みのカードには、消える日（解除した日 + 45 日）を表示する。いつまで残るのかが画面から分かるようにするためである。
>
> **`chat_account_links` を消すのは 2 つの場合だけ** — 利用者が解除したとき（要件 7.5）と、
> 引き継ぎ先が無いまま一定期間（既定 45 日）過ぎたとき。
> **GROWI ユーザーが使えなくなっても消さない** — 利用者削除は `status` を変えるだけで
> 文書は残り、`resolveActor` が状態を見て `user: null` にするので、行が残っていても安全である。
> 復帰したときに紐付け直さずに済む（上記「`resolveActor` は「行が引けたか」では決められない」）。
>
> **要件 7.4 の「同じ GROWI 内で一意」との関係**: 同じ GROWI に 2 つの workspace が紐づくとき、
> 同じ `accountId` を別の利用者が取れる。**これは正しい振る舞い**（別の workspace の別人なので）。
> protocol の `taken-by-another-user` の注記もこの意味で読む。

> **要件 7.2（紐付けは GROWI ごと）とも噛み合う。** 同じ GROWI に 2 つの workspace が紐づくなら、
> 利用者はそれぞれについて紐付ける。

**鍵の識別子も `(relationId, keyId)` の組で扱う。** `keyId` 単独では別の関係の鍵を引きうる
（protocol spec の「鍵の識別子」を参照）。

#### 新しい model がいつ読み込まれるか

GROWI では feature の中の Mongoose model は **import された瞬間に `mongoose.model()` が走り、
そこで索引が作られる**（この feature で `autoIndex` を切っているのは `chat_agent_requests` だけで、その索引と、書き留めの答えの行の一意の索引・期限の索引は migration が作る）。起動時にどこからも import されない
置き方をすると、**機能を最初に使うまで索引ができない** — この spec の複合ユニーク索引
（`chat_account_links` の `(relationId, platform, accountId)`）は要件 7.4 の実現手段なので、
索引が無い時間帯があると**その間だけ二重の紐付けが通る**。

→ **`features/growi-vault/server/index.ts` と同じ形にする。** feature の `server/index.ts` が
model を静的に import し、それが `routes/apiv3/index.js` から辿れるようにする。

**`setup-models.ts` の `setupIndependentModels()` に足すのは誤り。** これは起動経路ではなく、
インポートと復元の処理からしか呼ばれない。

#### 秘密鍵の暗号化は GROWI に前例が無いので、この spec が仕組みごと決める

暗号化する対象は `chat_integration_keys.key` のうち `side: 'own'` のものと、
`chat_pending_pairings.ownKeyPair` の 2 つである。

**既存の仕組みは使えない。** `config-manager` の `isSecret` は**画面で伏せ字にするだけ**で暗号化ではない
（`config-manager.ts:202-210`）。Gen 1 の `SlackAppIntegration` はトークンを**平文で持っている**。
proxy 側の「`runtime/config.ts` が環境変数から読む」も proxy の話で、GROWI には当てはまらない。

| 決めること | 決めた内容 |
|---|---|
| 暗号化に使う鍵の出どころ | **環境変数 `CHAT_INTEGRATION_KEY_ENCRYPTION_KEY`**（32 バイトを base64 で）。設定画面からは入れられないようにする — DB に入れると、DB を取られた人が暗号化した鍵も一緒に取れて意味が無くなる |
| 未設定のときの振る舞い | **ペアリングを始められない。** 管理画面に「環境変数が未設定である」ことを出す。**平文で保存に落とさない** |
| 方式 | `node:crypto` の AES-256-GCM。行ごとに 12 バイトの初期化ベクトルを作り、認証タグと一緒に保存する |
| 復号する場所 | **署名する関数の中だけ。** 他の層へは復号した値ではなく**署名する関数**を渡す（proxy 側と同じ形） |
| 入れ替え | 環境変数を変えたら、**古い鍵で復号して新しい鍵で入れ直す**移行を 1 本用意する。入れ替えの最中に読めない行が出ないよう、行に**どの世代の鍵で暗号化したか**を持たせる |

---

## Testing Strategy

### Unit Tests

1. `resolveActor` — 紐付いていれば GROWI ユーザーと所属グループを返し、いなければ `null` と空を返すこと（3.6・3.7）
2. **`searchKeyword` の引数の並び**を明示的に検証すること。引数がずれても型が通る形だったのが Gen 1 の欠陥（3.6）
3. `ViewerPageFilter` — 公開・特定ユーザー限定・所有者限定・グループ限定・リンク限定の 5 種について、
   紐付いている場合といない場合で落ちるものが正しいこと（3.6・3.7）
4. `PublicPageFilter` — 同じ 5 種について、**相手によらず**「誰でも見られる」ものだけが残ること（2.3・6.3）
5. `resolveActor` の状態の確認 — `status` が有効でない 4 種（承認待ち・停止・削除・招待中）で
   `user` が `null` になること。`readOnly` の利用者で `writeDenied: 'read-only'` が立ち、
   **検索は通り書き込みだけが断られる**こと（3.6・4.5・7.6）
6. `decideSummaryPath` — パスの指定の有無、`security:disableUserPages` の有無（`/user/<username>/memo/` と `/memo/<username>/`）、
   題名に使えない文字、長い題名、何も残らない題名（`Chat summary`）。日付は `vi.stubEnv('TZ', 'Pacific/Kiritimati')` で UTC より進んだ時間帯に固定し、
   UTC では前日にあたる時刻から当日の日付が出ること（5.10）
7. 再送への応答 — 同じ `(relationId, requestId)` の 2 回目に**1 回目の応答がそのまま返ること**（10.4・4.2）
8. 要件 12.4 の判定 — Gen 1 と Gen 2 に同じチャンネル名があれば注意喚起が出ること
9. **署名の検証に届いたバイト列が渡ること** — 鍵の並び順だけが違う同じ内容の JSON を送り、
   **解析して組み立て直した本文では通らない**こと（`content-digest` が一致しないこと）を確かめる。
   組み立て直す実装に戻ったら落ちる形にする（10.1）
10. **書き込みが監査ログに残ること** — `create-page` と要約のページの作成の後に `Activity` が 1 件でき、
    操作した人とチャンネルが残ること（要件 7 の目的文）

時間の経過に関わる 11〜16 は、時刻を引数や差し替え口（`now`、`clock`、`sleep`）で渡して確かめる。実時間の待ちも、vitest の偽のタイマーも使わない（`randomSleep` は差し替え口 `sleep` で置き換える）。

11. `IntegrationPresence` — 覚えた答えを 10 分信じ、ちょうど 10 分で 1 回だけ問い合わせ直すこと。「ある」も 10 分で切れ、
    切れた後に問い合わせが「無い」を返せば偽になること（2.7）
12. `IntegrationPresence` — `markPresent` の後は、覚えた「無い」が残っていても問い合わせずに真を返し、その答えを印を付けた時刻から数えること。
    問い合わせ中に付けた印が、その問い合わせの結果で上書きされないこと（2.8）
13. `IntegrationPresence` — 問い合わせが失敗したら（同期の例外を含む）真を返し、次の呼び出しでもう一度問い合わせること。
    期限切れのときの同時の呼び出しが 1 回の問い合わせを共有し、それが終わって答えが切れた後は改めて問い合わせること（2.7）
14. `OutboxDispatchCronService` — 5 分ごと（`'*/5 * * * *'`）に動き、判定が偽なら掃除も `requestDrain` も呼ばず、
    真なら（判定の失敗で真になったときも）`clock()` の時刻で止まった `agent` の実行の掃除（差し替え口 `sweep`）を 1 回呼び、その後で `requestDrain` を 1 回呼ぶこと。
    どちらかが失敗しても、もう一方は呼ばれ、job が失敗しないこと。解除済みの連携の掃除（`sweepUnpairedRelations`）は呼ばないこと（2.7・2.11・9.8・15.10）
15. 要件 2.9 の上限 — 実際の `IntegrationPresence` と 5 分刻みの時刻を使い、ほかのプロセスが「無い」を覚えた回から数えて、
    最初に送信待ちの行を探すのが 10 分後の回であること。答えを決めた回の起動が遅れた場合は 15 分後の回であること（2.9）
16. `UnpairedRelationSweepCronService` — 1 日 1 回（`'0 2 * * *'`）動き、最初に `sleep` を 60 分の上限で呼び、
    待った後に判定し、真なら `clock()` の時刻で掃除を 1 回呼ぶこと。偽なら呼ばないこと。掃除が失敗しても job が失敗しないこと（9.8・2.7）
17. `createChatOutbox` — 行を書いたら、書いた時刻で `markPresent` を 1 回呼び、送り手に `requestDrain` を頼むこと。書き込みが失敗したら印を付けないこと。
    行の中身だけを確かめる試験では、何も送らない dispatcher を `createChatOutbox({ dispatcher })` に渡す（渡さないと裏で本物の drain が走る）（2.8・2.10）
18. 起動の配線 — `crowi/index.ts` のソースを読み、書き留めの定期処理と、その直後に掃除の定期処理を `startCron()` で起動していること。
    名前の変更や行の削除で定期処理が黙って止まるのを防ぐ
19. `conversationThreadIdOf` — 同じ入力は同じ UUID。利用者・連携・会話の鍵のどれかが違えば違う id（15.14）
20. `buildHelpContent` — `aiReady` の真偽で `agent` の有無が変わること（14.6）
21. `agent-answer` — 空の答えが `agent-error` になること。本文の切り詰め（注記を含めて 30,000、サロゲートペアを割らない）、出典の件数・題名・URL の上限。ページを作った答えのリンクがパーマリンクになること（5.8・5.12・15.6）
22. `no-eager-ai-imports.spec.ts` — `CHAT_INTEGRATION_AI_ENTRY_ROOTS` のファイルから重い AI のパッケージへの静的な import の連なりが無く、挙げたファイルがすべて存在すること（15.20）
23. `mastra-generate-library-contract.spec.ts` — インストール済みの Mastra で、打ち切った `generate` が例外にならずに返ること、道具が開いたページを `toolResults` から取り出せること（15.2・15.10）
24. 送り方の表 — `DelivererTable` に種類が欠けると型検査で失敗すること（`@ts-expect-error`）。答えの送り方が、proxy の結果と呼び出しの失敗ごとに `sent` と数える `retry` を返し、5 回目で諦めて理由が残ること（15.6・15.11）

### Integration Tests

1. **未紐付けの利用者の検索が、誰でも閲覧できるページだけを返すこと**（3.7）。
   **`hideRestrictedByOwner` などの設定を触らず、既定のまま走らせる。**
   既定では `filterPagesByViewer` の絞り込みが効かないので、設定を変えて通すテストは意味を持たない
2. 紐付け — チャットから開始 → リンクを開いて承認 → 成立。**他人が同じアカウントを紐付けようとすると拒まれること**（7.3・7.4）
3. **通知の 2 段** — proxy が応答しないとき、ページ保存は完了し（2.5）、行が再送待ちとして残り、
   やり直しの上限を超えたら運用者が確認できる形で残ること（2.4）
4. Gen 1 との併存 — Gen 2 を設定しても Gen 1 の通知先と設定が変わらないこと（12.2・12.3）
5. 署名の検証に失敗したリクエストが処理されず、記録が残ること。**その際 nonce の表が増えないこと**（10.2）
6. `IntegrationPresence` の既定の問い合わせ — `chat_relations` が空なら偽、`state: 'unpaired'` の行 1 つだけでも真、`active` の行で真（2.7。解除済みを数えないと掃除が飛ばされる）

`agent/` の試験は、self-contained の DB と、各試験の前の migration（`20261116120000`・`20261116140000`）の `up` で、本物の一意の索引を作って行う。
AI はゲートウェイごと `mock<GrowiAiGateway>()` で差し替えるか、`loadRuntime` に偽の runtime（本物の `Agent`・偽の言語モデル・`InMemoryStore`）を渡す。
偽の言語モデルは `doGenerate` を差し替え、失敗させる試験では `modelSettings: { maxRetries: 0 }` を渡す。打ち切りの試験は実時間（`timeoutMs` を数十 ms に縮める）で行う。

7. `handle-agent-command` — 紐付けなし、AI が使えない（2 つの理由の文）、同じ利用者の 2 件目（`busy`）、同じ `requestId` の再送（`accepted`、実行は 1 回）、権限なし。2 つの一意の索引を逆の順に作って、どちらの索引が重複を報告しても再送と分かること（15.3・15.4・15.12）
8. `run-agent-request` — 質問 → `text` の答えが書き留められる。要約 → 会話を求め、WIP で期限の無いページができ、`page-created` が書き留められる。時間切れ → `failed/timeout`。打ち切られた `classify` が `object: undefined` を受け取って例外を投げても、答えができた後に合図が出ても、`failed/timeout` になる。会話の求めの呼び出しの失敗 → `conversationFailure` の無い `conversation-unavailable`。proxy が答えた失敗 → その理由と `remedy`。0 件 → `empty`。ページを作り終えた後に上限の合図が出ていても `page-created`。実行の時点で AI を無効にした・利用者を停止した・紐付けの先が替わった → AI を呼ばずに `agent-error`。ログに依頼の文章・会話・AI の本文が出ないこと（5.8・5.9・5.14・5.17・5.18・15.2・15.4・15.6・15.10）
9. `sweep-stale-agent-requests` — プロセスが止まって残った行を掃除が拾い、`failed/timeout` が 1 つだけ書き留められ、行が `done` になる。実行役と掃除の競り合いを 3 通り（掃除が先に書く／実行役が書いた後で行を閉じる前に掃除が来る／両方が同時に書く）確かめ、どれも答えは 1 つ。書き留めが重複以外の理由で失敗した行は `running` のまま残る（15.6・15.10・15.12）
10. `summary-page.integ` — 作ったページが作成者・作成中・期限なし・決めたパスと公開範囲になり、既にある・作れないときに理由が返る。`security:disableUserPages` が有効な GROWI で、作ったページを本人が開け、他人が開けないこと。`create-page` の既存の試験が選択肢なしで通ること（5.9・5.10・5.11・5.18）
11. `outbox-dispatcher` — 2 種類の行が、それぞれの送り方で送られる。答えの行は送れたら本文が消える。`requestDrain` が、連続した `enqueue` で 1 つずつしか走らない。取り直しが 10 分以内（4 + 5 = 9 分）に起きる。4 分を超えて止まったプロセスの結果が、取り直した行を上書きしない（2.10・2.11・15.11）
12. 書き留めの migration — `kind` の無い既存の行が `notification` として送られる。答えの行の一意の索引と、諦めた答えの行の 7 日の索引が、MongoDB 6.0 と 8.x で作る順を入れ替えても作れ、2 回目は何もしない。`keep` の権限の行が残らない（2.11・15.6・15.11）
13. `proxy-client.loopback.spec.ts` — 応答しない proxy に対して呼び出しが口ごとの打ち切り時間で `unreachable` として返り、`sendCommandAnswer`・`fetchConversation` が往復すること（5.7・15.6）
