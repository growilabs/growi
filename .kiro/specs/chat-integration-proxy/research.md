# Research & Design Decisions — chat-integration-proxy

> 本書は proxy に固有の設計判断の根拠を持つ。扱うのは **本人宛ての返事の届け方**（umbrella の要件 1.6〜1.19・3.10〜3.14）と、
> **`agent` の依頼の受け付け・あとから届く答えの届け方・会話の読み取り・Slack の AI アプリの画面**（umbrella の要件 5.7〜5.17・15）である。
> 4 つの spec に共通する決定（決定 1 から始まる番号）は umbrella の `research.md` にある。番号がぶつからないよう、本書の決定には P を付ける（決定 P1 など）。
> 決定 P8 は廃止した（決定 P17 が置き換える）。番号は使い回さない。
> 設計そのものは `design.md` の「PrivateReplier — 本人宛ての返事の届け方」「EventMapping — スレッドの根元と、呼びかけを外した文章」「ConversationReader — 会話を読む」
> 「AgentFlow — `agent` の依頼を受け付ける」「AnswerFlow — あとから届く答えを届け、会話の求めに応える」と、そこから参照する各節。

## Summary

- **対象**: 本人宛ての返事（登録コード、紐付けの URL と案内、許可されていないことの案内、エラー、引数の聞き返し、本人にだけ返す管理コマンドの返事、検索の結果と注記）を、本人にだけ見えるメッセージか本人への DM で届けること
- **調べたもの**: インストール済みのアダプタ（`@chat-adapter/{slack,discord,teams}@4.38.1`、`chat-adapter-mattermost@1.1.3`）と `chat@4.38.1` のコード、各サービスの公式文書、本物のアダプタを使う結合試験（`src/platform/private-reply-adapters.integ.ts`。送信先の HTTP と Mattermost の WebSocket だけを手元の代役に置き換える）
- **Key Findings**:
  1. **Chat SDK の DM への切り替えは、アダプタに本人だけのメッセージの機能が無いときにしか働かない。** `ChannelImpl.postEphemeral`（`chat` の `dist/chunk-QNDIGWSS.js`）は、アダプタが `postEphemeral` を持てばそれを呼んで結果をそのまま返す。失敗しても DM に切り替えない。`fallbackToDM` が効くのは、アダプタが `postEphemeral` を持たない Discord だけである。しかも SDK が DM に送ると、どの依頼への返事かを示す見出し（要件 1.13）を付けられない
  2. **`ChannelImpl` 経由では、Mattermost の本人だけのメッセージは権限より前に必ず失敗する。** `ChannelImpl` は proxy のチャンネル id（Mattermost は `mattermost:` の付かない素の id）をそのままアダプタに渡す。Mattermost のアダプタの `decodeThreadId` は `mattermost:<base64>` の形以外で例外を投げるので、`/posts/ephemeral` は一度も呼ばれない。普通の投稿は素の id を受ける別の口（`postChannelMessage`）を通るので動いており、見落としやすい。スレッドの形の id（`channelThreadId`）を渡せば `/posts/ephemeral` に届き、そこで初めてシステム管理者の権限（`create_post_ephemeral`）の要否が効く
  3. **Chat SDK は DM のメッセージを mention として届ける**（`chat` の `dist/index.js` で、スレッドが DM なら `isMention = true`）。聞き返しへの答えを (チャンネル, 本人) で探すだけでは、DM で打たれた答えは見つからない。さらに、先頭の語を必ず呼びかけとして落とすと、DM で打った答えの最初の語が消える
- **`agent` の Key Findings**（2026-11-10 に調べた。コードは `feat/slackbot-proxy-gen2` の `778c0d0b0a`）:
  1. **proxy は、チャットのイベントを受けた時点でスレッドの根元を捨てていた。** スレッドを読む・スレッドの中に答える・同じスレッドを 1 本の会話にする、のすべてに根元が要る（下の「`agent`: コマンドの流れと、スレッドの根元」）
  2. **答えはイベントの処理の外で、あとから届く。** `PrivateReplier` は installation を名指しすればイベントの外でも投稿できるので、足りないのはあとまで残る宛先とスレッドの根元だけである（決定 P19・P20）
  3. **Slack の AI アプリの画面（`agentView`）を有効にすると、DM のスレッドの扱いが全コマンドで変わる。** 運用者が選ぶ設定にする（下の「Slack の AI アプリの画面（インストール済みのアダプタ 4.38.1）」）

## Research Log

### サービスごとの本人だけのメッセージと DM

- **Context**: 要件 1.7〜1.9（出せる・出せない・失敗する）をサービスごとに確かめる。
- **Sources Consulted**: 各アダプタの `postEphemeral`・`openDM`・`addReaction`・`fetchChannelInfo`、`ChannelImpl.postEphemeral`、各サービスの公式文書（References）
- **Findings**:
  - **Slack**: `chat.postEphemeral`。利用者か bot がチャンネルにいないと失敗する。届く保証は無く、再読み込みで消え、あとから書き換えられない。返事の無いメッセージのスレッドの中に出すと表示されないことがある。本人宛ての返事は、本人だけのメッセージをチャンネルの直下に出す（スレッドの部分が無い id を渡すので `thread_ts` が付かない）ので、この制約は効かない。`agent` の答えは、依頼がスレッドの中にあったときだけスレッドの根元を渡す（決定 P18）。DM は `conversations.open` で開き、**`im:write` の権限が要る**
  - **Discord**: アダプタに `postEphemeral` が無い。メンションへの返事を本人にだけ見せる手段は Discord 自体に無い（EPHEMERAL のフラグは interaction への応答にだけ使える）。DM は `openDM`
  - **Teams**: アダプタは本人だけのメッセージ（targeted message）を送る。Teams の文書では 24 時間で消える。DM は 1 対 1 の会話を作る。テナントの id と接続先が要り、アダプタは利用者が bot に呼びかけたときにそれを記録する（30 日で消える）。一度も呼びかけていない利用者には DM を開けない
  - **Mattermost**: `/posts/ephemeral` は `create_post_ephemeral`（今のところシステム管理者だけが持つ）を要し、普通の bot では 403 になる。DM は `/channels/direct`
  - **リアクション**: 4 つのアダプタとも `addReaction` を持つ。Chat SDK の共通の絵文字名に `eyes`・`email` があり、各アダプタが自分のサービスの名前に直す。Slack は `reactions:write`（マニフェストに有る）が要る
- **利用者が DM に書けるか**: DM を「開く」こと（Slack の `im:write`）と、利用者が bot との DM に「書き込める」ことは別の設定で決まる。Slack は App Home の Messages タブ（マニフェストの `features.app_home.messages_tab_enabled: true` と `messages_tab_read_only_enabled: false`）。Teams は、利用者が 1 対 1 の会話で bot に答えるのに、アプリを `personal` の範囲でも入れる必要があるかは確かめていない（下の「既知の問題」）
- **Slack の本人だけのメッセージの `ts` は作り物**: `chat.postEphemeral` が返す `message_ts` は、秒の部分が Slack の現在の秒で、小数部は時刻ではなく通し番号（`.001000`、`.001100`、`.001200` と、本人だけのメッセージ 1 通ごとに 100 ずつ増える）。利用者の本物のメッセージの ts は本物のマイクロ秒を持つ（例 `1793094041.008789`）。Slack は ts で並べるので、返事の並びは「依頼と同じ秒か、あとの秒か」で決まる（決定 P12）。`agent` の答えをスレッドの中に本人だけに出す作り（決定 P18）も、この並び方に頼る
- **installation の指定**: Mattermost は installation ごとに接続を持つので、installation が 2 つ以上開いていると、installation を名指ししない呼び出しは宛先のアダプタを決められない（`platform/index.ts` の `outboundContext`）。Slack はイベントの処理の中ならイベントから token を選べるが、イベントの外（あとで届ける返事）では installation を名指ししないと token が無い
- **Implications**: 本人だけのメッセージ → 失敗・未対応なら DM、の 2 段にする。DM に切り替えるかは SDK に任せず proxy 側で決める（決定 P2）。installation は 4 つの platform 呼び出しすべてに同じ値を渡す（決定 P9）

### 本物のアダプタで確かめたこと

`src/platform/private-reply-adapters.integ.ts`。各サービスの代役（`src/platform/chat-service-stand-in.ts`）は、サービスが返すと分かっている応答を返す。仮定した応答の上で確かめた試験は、名前に「assuming …」と書いてある。

- **DM のチャンネル id が一致する**: 4 サービスとも、`postDirect` が返す DM のチャンネル id と、利用者がその DM に書いたときのイベントの `channel.channelId` が同じ値になった。保存の検査（`parseSdkChannelId`）もその id を受け付ける。DM での答えを受け付ける仕組み（決定 P6）はこの一致に頼っている
- **DM の本文の先頭の形**: bot に呼びかけた DM の本文の先頭は、Slack が `@<bot の user id>`、Discord が `<@<application id>>`、Teams が `@<アプリの Teams での表示名>`、Mattermost が打たれたまま（`@<bot のユーザー名>`）。呼びかけの無い DM は、4 サービスとも本文がそのまま届く。決定 P17 の根拠の 1 つ
- **Discord**: `postEphemeral` は `unsupported` を返し、何も送らない（SDK の自動の DM を通らない）
- **Mattermost（installation が 2 つ開いている場合）**: `scope` が無いと宛先を決められず、何も送らない。`scope` を渡すと、proxy の素のチャンネル id のまま、その installation の接続から `/posts/ephemeral` に要求が出る。403 が返ったあと、同じ `scope` の `postDirect` は同じ installation の `/channels/direct` と `/posts` に届く
- **Teams のリアクション**: `eyes` は Teams の `1f440_eyes` に直るが、`email` はアダプタの対応表に無く、`email` のまま送られる
- **同じリアクションを 2 回付ける**: Slack は 2 回目に `already_reacted` を返し、`addReaction` はそれを成功として返す（アダプタのコードで確かめた）。Discord（204）・Mattermost（200）・Teams（200）は、2 回目も成功を返すと仮定した応答の上で確かめた

### 一覧の行のリンク

2026-10-27 に本物の Slack で、検索結果の行が `[タイトル](URL)` の文字のまま出て、URL の部分だけがリンクになっているのを見た。インストール済みのアダプタ（4.38.1。Mattermost は 1.1.3）のコードを読み、Slack は `cardToBlockKit` に実際に通して確かめた。

- **Slack**: `CardText` は `mrkdwn` の section（`muted` なら context）になる。変換は絵文字と `**太字**` → `*太字*` だけで、`[t](u)` はそのまま送られる。Slack の `mrkdwn` は `[t](u)` を知らないので文字のまま出る。これが見えた症状の原因。
  `CardLink` は `<url|label>` の section になり、リンクとして出る。一方、Card ではない `{ markdown }` の投稿（`postMessage`・`postEphemeral`）は `markdown_text` で送られ、Slack が markdown として描くので `[t](u)` もリンクになる。response_url での書き換えでは、アダプタが markdown を `mrkdwn` に直し、リンクを `<u|t>` にする
- **Discord**: `CardText` の中身はそのまま embed（または Components v2 の text display）に入る。Discord は `[t](u)` をリンクとして描く。`CardLink` は `[label](url)` になる。`muted` は `*…*`（斜体）で囲まれる
- **Teams**: `CardText` は Adaptive Card の TextBlock になる。TextBlock は `[t](u)` をリンクとして描く。`CardLink` は `[label](url)` の TextBlock になる。`muted` は `isSubtle`。Card の `subtitle` も薄い TextBlock として描かれる
- **Mattermost**: 能力表で `card` が `degraded` なので、proxy は Card を送らず markdown を送る。アダプタは markdown をいったん解析してから markdown に戻して送るので、`[t](u)` はリンクになる
- **Implications**: 一覧の行の中身を文字列に組み立てず、リンクを `CardLink` として渡せば、4 サービスとも各アダプタがそのサービスの書き方でリンクを描く。proxy 側にサービスごとの表は要らない（design.md の「一覧の描き方」）。
- **リンクの URL に入る文字**: GROWI はページのパスをエンコードせずにサイトの URL へつなぐ（app の `search-result-mapper.ts` の `urljoin(siteUrl, page.path)`）。そのため URL に空白・`|`・`(`・`)`・`[`・`]`・`` ` `` が入りうる。
  これらはリンクの書き方の区切りと同じ文字なので、そのまま送るとリンクが途中で切れる。Slack の `<url|label>` では、URL の中の `|` から後ろがリンクの文字として読まれ、別のページへのリンクになる。`[label](url)`（Discord・Teams・Mattermost）では、空白や `)` でリンクが終わる。`` ` `` はパスの最後の部分（＝リンクの文字）と URL の両方に入るので、markdown が `](` をまたいで 2 つの `` ` `` を組にしてコードとして読み、リンクが消える（Mattermost で `` [a`b](https://g.example/a`b) `` を解析して戻すと、ただの文字になる。`%60` にすればリンクのまま残る）。Mattermost のアダプタは markdown をいったん解析してから戻すので、そこでリンクでなくなる。
  アダプタはどれも URL をエンコードしない。そこで proxy が `platform/outbound.ts` で、これらの文字と `<` `>` だけをパーセントエンコードしてから `CardLink` と markdown のリンクに渡す。`%` やその他の文字は変えないので、すでにエンコード済みの URL を二重にエンコードしない
- **リンクの文字（label）**: Slack では label の中の `|` は区切りとして扱われず、そのまま表示される。一方、markdown で描くサービス（Discord・Teams・Mattermost）では、組になっていない `[` や `]`、リンクの形をしたタイトル（`foo]` や `[x](https:evil.example)` など）があると、リンクの文字の側が崩れる。
  これはこの変更で生まれたものではない（以前のコードも同じ `[title](url)` を組み立てていた）。バックスラッシュでエスケープすると Slack では `\` がそのまま見えてしまい、サービスごとに扱いを変えるにはサービス名での分岐が要る。また、これを悪用できるのはページを編集できる人だけで、その人はもともとページ本文に任意のリンクを書ける。そのため、あえて対処しない
- **文字参照を含むパス（既知の制限）**: パスに `&lt;` のような HTML の文字参照がそのまま入っていると、Slack の `<url|label>` と、Mattermost のアダプタの解析と組み立て直しで `<` として読まれる。まれなので対処しない
- **薄い文字で出す補足**: パスは Slack の context（mrkdwn）と Discord の `*…*` の中にそのまま入るので、パスに `_x_` や `~x~` があると斜体や取り消し線になる。今は対処しない

### 引数の聞き返しと DM

- **Context**: 要件 1.16（DM で聞き返したら DM での答えを受け付ける）。
- **Sources Consulted**: `src/command/argument-collector.ts`（`resume`）、`src/orchestration/event-sink.ts`、`src/db/repositories/pending-collection-repository.ts`、`prisma/schema.prisma`（`PendingCollection`）、`src/platform/event-mapping.ts`
- **Findings**:
  - `resume` は mention を (platform, チャンネル, 本人) で探す。DM での答えはチャンネルが違うので、そのままでは見つからない
  - `toRecord` は、保存した invocation のチャンネルと行のチャンネルが一致しない行を捨てる。答えを受け付けるチャンネルを別の列で持てば、この検査と衝突しない
  - 答えを受け付けたあとの処理は、保存した invocation で installation を引く（依頼のイベントが名指しした installation、無ければ元のチャンネル。決定 P16）。DM のチャンネルで installation を引く箇所は無い
  - DM かどうかは、推測ではなく対応付けの段階（`event-mapping.ts`。スレッドが DM かを知っている）で印を付けられる
- **Implications**: 決定 P6・P17

### 運用者への報告

- **Sources Consulted**: `src/runtime/dependencies.ts`（`ProxyReporters.reportOperationalFailure`）、`src/platform/index.ts`（`createPlatformFacade` の `reportOperationalFailure`）
- **Findings**: proxy は自前の logger を持たず、運用者に見せる事実は注入された `reportOperationalFailure` に渡す。最も外側（`runtime/`）が標準エラー出力に書く
- **Implications**: 同じ関数を `PrivateReplier` に注入する。返事の内容は渡さない（要件 1.12）

### DM に落ちる経路は Slack の実機では起こせない

- **Findings**: Slack では、bot がいないチャンネルでの呼びかけはそもそもイベントが proxy に届かない。引数の聞き返しは依頼の直後、本人がチャンネルにいる間に出るので、本人だけのメッセージが成功する。DM に落ちるのは、依頼のあとで本人がチャンネルを抜けるといった、返事を出す直前の競合に限られる
- **Implications**: DM に落ちる経路（見出し、封筒のリアクション、内容を含まない知らせ、DM での答え）は、実機試験の手順に入れず、単体試験（`command/private-reply.spec.ts`・`command/argument-collector.spec.ts`）と結合試験（`platform/private-reply-adapters.integ.ts`）で守る。実機試験の手順（`docs/manual-e2e-slack.md`）もそう書いている

### Discord の Gateway の生涯

- **Context**: Discord の DM と mention は Gateway（Discord への常時接続の WebSocket）でしか届かない。アダプタは初期化しただけでは Gateway を開かない（Slack は `initialize` の中で Socket Mode を開くので違う）。
- **Sources Consulted**: `@chat-adapter/discord@4.38.1` の `dist/index.js`（`startGatewayListener`・`runGatewayListener`・`setupLegacyGatewayHandlers`・`handleGatewayMessage`・`initialize`）、`@discordjs/ws@1.2.3` の `dist/index.js`（`WebSocketShard.onClose`）
- **Findings**:
  - `startGatewayListener(options, durationMs = 180000, abortSignal?, webhookUrl?)` は、ログインを待たずにすぐ `Response` を返す。アダプタが Chat のインスタンスで初期化されていない（`initialize(chat)` を呼んでいない）とき、または `options.waitUntil` が無いときは 500 を返し、何も始めない。それ以外は 200 を返し、聞き続ける処理の promise を `waitUntil` に渡す。promise はここからしか受け取れない
  - 聞き続ける処理は、discord.js の Client を作ってログインし、`durationMs` が過ぎるか `abortSignal` が abort されるまで待ってから Client を壊す。**1 回の呼び出しで聞くのは決まった長さの間だけ**なので、常駐するには呼び直し続けるしかない。abort を待ち始めるのはログインが終わったあとなので、ログインの途中で abort しても、ログインが終わるまで Client は壊れない。Client を壊す `client.destroy()` は待たずに呼ばれるので、聞き続ける処理の promise は WebSocket が閉じ切る前に終わる
  - abort の listener は `{ once: true }` で signal に付けられ、期間が時間切れで終わったときは外されない
  - 期間の途中で接続が切れたとき、`@discordjs/ws` は close code ごとに、同じセッションを続ける（Resume）か、新しく接続し直す（Reconnect）。ただし、認証の失敗（4004）・許されていない intent（4014）・不正な intent・shard の誤り・API の版の誤りでは、エラーを出して接続し直さない。この場合、その期間が終わるまで Gateway は止まったままになる（コードを読んで確かめた。実機では起こしていない）
  - ログインの失敗（トークンの誤り、Message Content Intent が無効で close code 4014 など）は、アダプタが自分のログに書いて握りつぶす。promise は失敗にならず、すぐに終わる。**外から見える失敗の印は「期間より早く終わった」ことだけ**である
  - `durationMs` は `setTimeout` に渡される。2^31-1 ms を超える値は 1 ms として扱われ、すぐ終わってしまう
  - `webhookUrl` を渡さないと、届いたメッセージ・リアクション・interaction をアダプタが自分で処理し、初期化に使った Chat のインスタンスの `handleIncomingMessage` などに渡す。proxy は platform ごとの Chat のインスタンスに `registerEventHandlers` で処理を登録しているので、Slack の Socket Mode と同じ入口（`onNewMention`・`onNewMessage`）に入る
  - アダプタには `disconnect` が無い。止めるには `abortSignal` を使うしかない
  - mention がスレッドの外で届くと、アダプタはそのメッセージに Discord のスレッドを作り、スレッドを宛先にしてイベントを渡す
- **Implications**: 決定 P13

### `agent`: コマンドの流れと、スレッドの根元

- **Context**: `agent` の依頼を受け付け、答えをあとから本人に届けるために、今のコマンドの流れのどこが足りないかを調べた（2026-11-10。コードは `feat/slackbot-proxy-gen2` の `778c0d0b0a`）
- **Sources Consulted**: `src/command/{command-set,invocation,private-reply,argument-collector}.ts`、`src/orchestration/{event-sink,command-flow,inbound-flow}.ts`、`src/platform/{event-mapping,event-handlers,outbound,index,history,adapter-set,ephemeral-ordering}.ts`、`src/types/{invocation,platform-event}.ts`、`prisma/schema.prisma`
- **Findings**（調べた時点のコード）:
  - `fromMessage`（`platform/event-mapping.ts`）は `thread.channelId` と `message.id` だけを写し、`thread.id` を捨てていた。`Invocation` にスレッドの欄は無かった
  - `postEphemeral`（`platform/outbound.ts`）は、いつも根元なしで `channelThreadId` を呼ぶので、チャンネルの階層に出る。`channelThreadId` 自体は、Slack と Mattermost の根元を受け取れる
  - 履歴は `fetchChannelMessages` でチャンネルの階層だけを読んでいた。スレッドの読み取りも、「直近の何件」という読み方も無く、結果に「頻度の制限で断られた」「途中で切れた」が無かった
  - `PrivateReplier` は facade だけを持つ素の部品で、`origin.installationId` があれば、イベントの処理の外でも `bindInstallation` の中で投稿できる（通知と同じ経路）。足りないのは、あとまで残る `origin` と、スレッドの根元
  - `event-sink` は、先頭の語が既知のコマンドのときだけコマンドを始める。それ以外は聞き返しへの答えとして扱い、当てはまらなければ捨てる
  - DM の先頭の語を落とす処理（`stripAddressToken`）は、語の形（`@…`、`<@…>`）だけで判断していた。command 層は bot 自身の id を知らない（「既知の問題」2）
  - 通知の宛先は、チャンネルの一覧（inventory）から引く。DM と、一覧にまだ無いチャンネルは引けない
  - 保存先に「答えを待っている依頼」を覚える場所は無かった。近いのは `pending_collection`（`Invocation` を JSON で持ち、期限で掃除する）
  - テーブルを足すと、掃除の一覧（`runtime/dependencies.ts`。その試験は表の数を確かめている）、連携の解除で消す順序（`db/relation-cascade.ts`）、保存の往復の試験（`storage-round-trip.integ.ts`）にも足す必要がある
- **Implications**: スレッドの根元を platform 層から command 層まで通す（決定 P20）。答えを待つ依頼は proxy の表（`pending_agent_request`）に覚え、答えの宛先は GROWI から受け取らずに自分の表から引く（決定 P19）。bot への呼びかけは platform 層が外す（決定 P17）

### Slack の AI アプリの画面（インストール済みのアダプタ 4.38.1）

- **Sources Consulted**: `node_modules/.pnpm/@chat-adapter+slack@4.38.1_*/dist/index.{d.ts,js}`、`chat/dist/*`
- **Findings**:
  - `createSlackAdapter` は `agentView?: boolean` を受け取る。有効にすると、DM の先頭のメッセージのスレッド id が `slack:D…:<ts>` になり、1 通ごとに別のスレッドの根元になる。無効のときは、先頭のメッセージの `threadTs` は空
  - `postEphemeral(threadId, userId, message)` は `thread_ts` を送るので、スレッドの根元を受け取れる
  - `setAssistantStatus(channelId, threadTs, status)` は `threadTs` が必須。bot のトークンが要るので、イベントの外では `bindInstallation` の中で呼ぶ必要がある
  - コアの SDK は、DM のメッセージすべてに `isMention = true` を付ける。DM の文章は、`@` が無くても proxy の `mention` のイベントとして届く
  - `agent_session_stopped`（利用者が止めるボタンを押した）を扱う処理は無い
  - Slack のアダプタの `WebClient` は、既定では 429 を約 30 分かけてやり直す（`index.d.ts` の `webClientOptions` の説明。`retryConfig: tenRetriesInAboutThirtyMinutes`・`rejectRateLimitedCalls: false`・`timeout: 0`）。決定 P22・P23 の前提
- **Implications**: `agentView` を有効にすると、DM のスレッドの扱いが全コマンドで変わる。既存の「DM へ届け直す」「DM での聞き返し」を、有効・無効の両方で確かめ直す。Slack アプリの設定の変更（マニフェストと権限）が要るので、運用者が有効にするかを選べる設定（環境変数 `SLACK_AGENT_VIEW`、既定は無効）にする。処理中の表示を出すのは、DM で返信の根元があるときだけ（Slack の assistant のスレッドは DM 専用）

### 会話の読み取り（サービスごとの上限とやり直し）

- **Context**: 要件 5.7・5.13・5.15〜5.17。GROWI に求められたときだけ、依頼のスレッド（無ければその場所の直近）を読む
- **Findings と決めたこと**:
  - 1 回で読む件数はサービスごとの上限の表（`CONVERSATION_SOURCES`。Slack 200・Discord 100・Teams 50・Mattermost 200）に持ち、ページをたどらずに 1 回で読む
  - Slack の読み取りは、アダプタの `WebClient` を使わず、installation のトークンで作る自前の `WebClient`（`@slack/web-api`、アダプタと同じ範囲の版）で行う。`rejectRateLimitedCalls: true`・打ち切り 5 秒・やり直し 0・`attachOriginalToWebAPIRequestError: false`・何も出さない logger を渡す。アダプタの既定では 429 で約 30 分待つため（決定 P23）。発言者の表示名は `users.info` で自前で引く
  - Slack の長いスレッドは、1 回の呼び出しで最大 1000 件を取り、新しい側の 200 件を返す。1000 件を超えるスレッドは最新まで届かず、返る 200 件は最新ではないことがある。Marketplace の外で配布した Slack アプリは 1 回 15 件・1 分に 1 回まで（「実現性の確認の結果」3）で、スレッドの読み取りは根元から 15 件になる。どちらも `truncated` が真になる。`truncated` の意味は「古い発言が残る」ではなく「会話の全部は読めていない」である（umbrella の research.md の決定 21）
  - Mattermost の「スレッドの外の依頼の直近」は、アダプタ（`chat-adapter-mattermost` 1.1.3）が問い合わせの部分を URL のパスに入れてしまう不具合があるので、上流で直るまで `unsupported` を返す。アダプタの版を上げたら確かめ直す（`conversation-history.integ.ts` の固定の試験が落ちて気づける）
  - Teams のチャンネルのスレッドの読み取りは、アダプタが返信の全ページをたどる（design.md の「ConversationReader — 会話を読む」の既知の制限）。2 ページ目以降の 429・403・404 は `GraphError` ではなく `AxiosError` で届くので、`READ_FAILURE_ROWS` の Teams の行に当たらず、名前の付かない失敗になる（トークンは漏れない）
  - 読み取り全体が、GROWI の「会話の求め」の打ち切り（10 秒）より長くなりうる（bot の id をまだ引いていないと約 15 秒、引いた後で約 10 秒。書き手が多いと延びる）。打ち切られたときは GROWI が「時間を置いて」の答えにするので、誤ったデータにはならない
- **Implications**: 未確認の点（Teams の上限 50 件と Graph の失敗の分類、Mattermost の本物のサーバーの応答、Slack が `limit=1000` をどう扱うか）は「実機での確認を #194404 へ引き継ぐ項目（未確認）」に載せた

### 実現性の確認の結果（2026-10-26）

`agent` の要件を決める前に、サブエージェントが公式ドキュメントとインストール済みのアダプタのコードで確かめた。出典は各項目に書く。項目の末尾に、その後どう扱ったかを書く。

1. **Slack の AI アプリの画面は、新しい仕組み（agent_view）で作る。** Slack は 2026-06-30 に、新しく作るアプリは「Agent messaging experience」（agent_view）しか使えないとした。古い仕組み（assistant_view）は将来なくなる（https://docs.slack.dev/changelog/2026/06/30/agent-messages-tab/ 、https://docs.slack.dev/ai/migrating-to-agent-messaging ）。agent_view でも、チャンネルの横の画面は残る。変わる点は次のとおり。
   - 利用者が画面を開いたことは `app_home_opened`（`tab` が `messages`）で知る。利用者が見ているものは `app_context_changed` で受け取り、`assistant:write` の権限が要る。
   - マニフェストに `features.agent_view`、`assistant:write`、イベント `app_home_opened`・`app_context_changed`・`agent_session_stopped` を足す。proxy はアダプタに `agentView: true` を渡す。
   - アダプタ 4.38.1 は `agent_session_stopped`（利用者が止めるボタンを押した）を扱わない。`setStatus`・`setTitle` は廃止予定で、互換の仕組みで当面は動く。
   - 扱い: `SLACK_AGENT_VIEW` で有効にする（既定は無効）。マニフェストに要るイベントは未確認（#194404 の一覧）
2. **Slack では、返事の無いメッセージのスレッドに、本人にだけ見えるメッセージを出せないことがある。** `chat.postEphemeral` の文書に「スレッドの中の ephemeral は、スレッドが既にある場合にだけ表示される」とある（https://docs.slack.dev/reference/methods/chat.postEphemeral ）。届くことの保証も無く、再読み込みで消え、あとから書き換えられない。
   - 実機試験（`register` の登録コード、`link` の URL）では、メンションへの本人だけの返事は届いている。スレッドの中に出たのか、チャンネルに出たのかは確かめていない。
   - 対策の候補は 2 つあった: 先にスレッドへ全員に見える「受け付けました」を返してスレッドを作り、そのあとで本人だけの答えを出す。答えが消えても困らないよう、同じ答えを AI アプリの画面（DM）にも残し、続きはそこで行う。
   - 扱い: 決定 P18「Slack のチャンネルでの答えの出し方」。実際の見え方は未確認（#194404 の一覧）
3. **Slack Marketplace の外で配布するアプリは、会話の履歴の読み取りが厳しく制限される。** 2025-05-29 以降に作られたアプリ（と新しい導入）は、`conversations.history` が 1 分に 1 回・1 回 15 件までになる。組織が自分で作ったアプリ（社内用）は対象外（https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps ）。
   - 運用者が自分で Slack アプリを作る custom proxy なら影響は無い。GROWI が運営する 1 つのアプリを多くの workspace に導入する official proxy では、チャンネルの議論の要約は事実上できない。
   - 扱い: 能力表の `conversation-summary` の Slack は `degraded`。返事の文は範囲の最初と最後の日時を添えた中立な言い方にする（「会話の読み取り」）。配布を有効にしたアプリが社内用とみなされるか、`conversations.replies` も対象かは未確認（#194404 の一覧）
4. **（未確認・法務の確認が要る）Slack API の利用規約が、データの保存を制限している。** 組織の外に配布するアプリは、API で得たデータを使い・保存するのに、導入する組織から明示の許可を得る必要があり、使い方は最小限にする（https://slack.com/terms-of-service/api ）。会話の要約を GROWI のページとして残すことが、これに当たるかは確かめていない。
   - 扱い: umbrella の research.md の Risks & Mitigations。確認が済むまで、official proxy の導入ドキュメントには会話の要約を載せない
5. **Mattermost で本人にだけ見えるメッセージを出すには、システム管理者の権限が要る。** `POST /api/v4/posts/ephemeral` は `create_post_ephemeral` の権限を求め、これは今のところシステム管理者にしか無い。コミュニティ製のアダプタ（`chat-adapter-mattermost@1.1.3`）はこの API を直接呼び、DM に切り替えない。普通の bot ではエラーになる。
   - 扱い: 本人だけのメッセージが失敗したら本人への DM で届ける（決定 P3。design.md「PrivateReplier — 本人宛ての返事の届け方」）
6. **リンクからチャンネルの横の画面を開く方法は無い。** 文書にある深いリンク（`slack://app?...&tab=messages`、`https://slack.com/app_redirect?...`）は、アプリの Messages タブを開く（https://docs.slack.dev/interactivity/deep-linking ）。案内は「右上の Add agent から GROWI を開く」という文と、`app_redirect` のリンクにする。リンクから来た利用者はチャンネルを見ていないので、どのチャンネルの依頼だったかは proxy 側で覚えておく必要がある（推測、未確認）。
   - 扱い: 続きの案内は、Slack では設定にかかわらず「bot との DM」と書く（決定 P25）。リンクは付けない
7. **利用者が見ているものが、いつもチャンネルとは限らない。** `app_context_changed` の中身は関連の強い順の一覧で、canvas や list のこともあり、空のこともある。画面が見えている間だけ届く。bot が参加していないチャンネルは読めない。
   - 扱い: `app_context_changed` は扱わない（umbrella の research.md の決定 20）
8. **Teams（未確認）**: 本人にだけ見えるメッセージ（targeted message）がスレッドの中に出るかは確かめていない。Microsoft の文書は、targeted message は返信に対応しないとしている（https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/targeted-messages ）。Teams には、Slack の横の画面にあたるものがアダプタに無い。
   - 扱い: 能力表の `agent-continue-conversation` の Teams は無し。スレッドの中の見え方と、1 対 1 の会話に要る導入の範囲は未確認（#194404 の一覧）
9. **あとから届ける答えの投稿**: Slack のアダプタは、イベントの処理の外では bot トークンを持たない。今の `bindInstallation`（通知の投稿で使っている）の中で投稿する必要がある。少しずつの書き出しは、DM（AI アプリの画面を含む）でなら追加の情報なしで使える。チャンネルのスレッドでは使えず、投稿して書き換える形になる。アダプタは、1 つの workspace で書き出しが使えないと分かると、全 workspace で書き出しを止める。
   - 扱い: 答えは installation を名指しして `bindInstallation` の中で投稿する（決定 P9・P19）。少しずつの書き出しはしない（umbrella の research.md の決定 20）
10. **（未確認）Slack のプラン**: ヘルプセンターは「全プランで使える」とし、開発者向けの案内は「AI の機能の一部は有料プランが要る」とする。どの機能が当たるかは書かれていない。
   - 扱い: `docs/setup-slack.md` に「未確認」と明記。無料の workspace での可否は未確認（#194404 の一覧）

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| A. 判断を platform 層に置く | `PlatformFacade` に「本人に届ける」を 1 つ足し、中で本人だけ → DM → 知らせ を決める | 呼ぶ側が最も単純 | 見出しの文言、運用者への報告、場所の名前の引き当て（`db/`）が platform 層に入る。platform 層は Chat SDK を包む層で、文言と方針を持たない | 不採用 |
| **B. 仕組みは platform、判断は command 層の 1 か所** | platform に「本人だけ」「DM」「リアクション」の 3 つの仕組みを置き、`command/private-reply.ts` が順番・見出し・知らせ・報告を決める | platform 層は仕組みだけのまま。`command/`・`orchestration/` の両方から使える（層の順で左にある） | 呼ぶ側が直接 `postEphemeral` を呼べると判断を飛ばせる → 呼ぶ側の型から外し、層の試験で検査する | **採用** |
| C. 判断を orchestration 層に置く | `command-flow` の `tell` を広げる | 変更が少ない | `argument-collector`（`command/`）が使えない（層の順で右の層を import できない） | 不採用 |

## Design Decisions

### 決定 P1: 届け方の判断を `command/private-reply.ts` の 1 か所に集め、呼ぶ側の型から `postEphemeral` を外す

- **Context**: 要件 1.6 は「チャンネルの全員に見える形にしない」という保証である。判断が呼び出し元ごとに散ると、1 か所の書き忘れで崩れる。
- **Alternatives Considered**: 上の表の A・C。各呼び出し元で個別に DM へ切り替える案（散らばりが残る）。
- **Selected Approach**: B。`CommandFlowPlatform`・`AdminFlowPlatform`・`ArgumentCollectorPlatform` は `postEphemeral` を持たず、代わりに `PrivateReplier` を受け取る。書き忘れは型の検査で止まる。加えて `architecture.spec.ts` が「`src/platform/**` の外で `postEphemeral(`・`postDirect(` を呼ぶのは `command/private-reply.ts` だけ」を確かめる（facade は注入されるオブジェクトなので、import の検査ではこれを表せない）。
- **Rationale**: 守りを型と試験に任せ、レビューの注意力に頼らない。
- **Trade-offs**: 呼ぶ側の依存が 1 つ増える。呼ぶ側の型には `post`・`replace` が残るので、「本人宛てにすべき返事を誤ってチャンネルに出す」ことは型では止まらない。検索の結果はこの道でチャンネルに出うるので、`command-flow.spec.ts` と `testing/command-flow-e2e.integ.ts` が「`search` は `post`・`replace` を呼ばず、結果は本人宛ての返事 1 通で届く」を確かめる。

### 決定 P2: DM への切り替えは Chat SDK に任せず proxy が行い、本人だけのメッセージは `ChannelImpl` を通さずアダプタを直接呼ぶ

- **Context**: Key Findings 1・2。
- **Selected Approach**: `platform/outbound.ts` の `postEphemeral` は、`channelThreadId(adapter, platform, channelId, null)` で作ったスレッドの形の id を宛先にして、アダプタの `postEphemeral` を直接呼ぶ（`replace`・`attachPreview` と同じやり方）。アダプタに機能が無ければ `unsupported` を返し、何も送らない。DM は別の操作 `postDirect` で送る。結果の型は `PostOutcome` を広げず、本人だけのメッセージ（`EphemeralPostOutcome`）・DM（`DirectPostOutcome`）・リアクション（`ReactionOutcome`）にそれぞれ専用の型を置く（`post`・`replace`・`attachPreview` の呼び出し側に、起こりえない場合を扱わせない）。
- **Rationale**: `fallbackToDM` を切るなら `ChannelImpl` に任せる意味が無い。しかも `ChannelImpl` は素の id を渡すので Mattermost で必ず失敗する。`ChannelImpl` を通さずに失う処理はコールバックの URL の差し込み（`processCallbackUrls`）だけで、本人宛ての返事のカード（選択肢）はボタンの id で答えを受け取りコールバックの URL を使わないので、影響は無い。
- **Trade-offs**: SDK の `ChannelImpl` の振る舞いが変わっても追従しない。Chat SDK を更新するときは、`postEphemeral`・`openDM`・`addReaction` の振る舞いを突き合わせる（design.md の Revalidation Triggers）。

### 決定 P3: 本人だけのメッセージが失敗したら、失敗の種類を問わず DM へ進む

- **Context**: 要件 1.9 は「失敗したら DM で届け直す」で、失敗の種類を区別しない。
- **Alternatives Considered**: 失敗の種類（bot がチャンネルにいない、権限が無い、サービスの障害）ごとに、DM に進むか利用者に案内するかを分ける。
- **Selected Approach**: `bot-not-in-channel`・`platform-error`・`unsupported` のどれでも DM へ進み、利用者には何も出さない。
- **Rationale**: どの失敗でも、本人は返事を見ていない。DM は返事の内容をチャンネルに出さない道なので、どの場合に進んでも安全である。また、失敗の種類はいつも正しく見分けられるわけではない（Discord の 403 は、チャンネルに入っていない場合と権限が足りない場合を区別できず、どちらも `bot-not-in-channel` に分類される）。種類で分けると、その見分けの誤りがそのまま返事の取りこぼしになる。
- **Trade-offs**: Mattermost で権限が無い間は、毎回いったん失敗してから DM に送る。1 回分の無駄な API 呼び出しは許容する（権限の有無を覚えておく仕組みは足さない。簡素さを優先）。

### 決定 P4: 「DM に届いた」「受け付けた」の知らせは、依頼のメッセージへのリアクションにする。付けられなければ内容を含まない短い文にする

- **Context**: 要件 1.10（DM に届いたことを内容なしで知らせる）と 3.12（検索を受け付けたことを知らせる）。Slack の本人だけのメッセージは書き換えられないので、「検索しています…」を結果で差し替える段取りは本人宛てには使えない。
- **Alternatives Considered**: 本人だけの「検索しています…」を出して、結果は別のメッセージで届ける（Discord では DM が 2 通になる）。チャンネルに短い文を出す（Discord では毎回チャンネルに文が残る）。
- **Selected Approach**: 受け付けたら依頼のメッセージに `eyes`、DM に届けたら `email`（封筒）のリアクションを付ける。付けられないとき（依頼のメッセージが無い、サービスが拒んだ）は、受け付けの知らせは本人宛ての返事として「「…」を検索しています…」を出し、DM の知らせは「<表示名> さん、返事を DM で送りました。」という内容を含まない短い文をその場に出す。同じリアクションが既に付いているとき（Slack の `already_reacted`）は成功として扱う。
- **Rationale**: リアクションは内容を含まず、チャンネルに文を増やさない。1 つの依頼から本人宛ての返事が何通も DM に届く（GROWI ごとの紐付けの案内と結果、複数の聞き返し）ので、2 通目以降で短い文に落ちないよう「既に付いている」を成功にする。
- **Trade-offs**: リアクションは誰からも見える（何かを頼んだことは分かる）。頼んだこと自体は、メンションが全員に見えている時点で既に見えている。次の場面ではリアクションが付かず短い文になるが、どれも返事の内容は出ないので受け入れる: Teams（`email` を直せない）、Discord の既存のスレッドの中での依頼（リアクションの宛先が親のチャンネルになって失敗しうる）、依頼のメッセージが無い依頼（slash command から始まった依頼など。下の「既知の問題」4）。

### 決定 P5: DM の見出しに使う場所の名前は、保存済みのチャンネル一覧から引く

- **Context**: 要件 1.13（DM だけを読んで、どの場所の何の依頼への返事か分かる）。
- **Alternatives Considered**: アダプタの `fetchChannelInfo` で毎回引く（API の往復が 1 回増え、Teams などで権限の問題が出うる）。
- **Selected Approach**: `installation_channel.channel_name` を引く（`runtime/describe-place.ts`）。コマンドはチャンネル一覧で installation を引けたときにしか走らないので、名前はほぼ必ずある。無いときは「元のチャンネル」と書く。依頼の要約は `${commandName} ${argsText}` の 1 行目を 80 文字で切ったもの（`privateReplyOriginOf`）。`create-page` の引数はページの本文を含みうるので、見出しに本文を丸ごと載せない。
- **Trade-offs**: 新しい表は作らない。一覧に載っていない場所（DM など）では「元のチャンネル」になる。

### 決定 P6: DM で聞き返したら、答えを受け付けるチャンネルを `pending_collection` の行に持つ。同じ DM では新しい聞き返しが勝つ

- **Context**: 要件 1.16。Discord では、1 人の利用者と bot の DM は 1 つしか無い。チャンネル A の `search` とチャンネル B の `create-page` が同時に聞き返しを DM に出すと、DM での答えがどちらへのものか決まらない。
- **Selected Approach**: `pending_collection` に `answer_channel_id`（null 可）を足す。聞き返しが DM に届いたら、その DM のチャンネルを書く（`routeAnswersVia`）。同じ (platform, `answer_channel_id`, 本人) の古い行があれば、その行の `answer_channel_id` を消す。`findInFlight` は、まずイベントのチャンネルで探し、見つからなければ `answer_channel_id` で探す。DM で新しいコマンドを打っても、DM に経路を向けただけの行（元は別のチャンネルの依頼）は破棄しない。
- **Rationale**: 既存の「新しいコマンドが優先される」規則と同じ向き。行を消さないので、古い依頼は元のチャンネルで引き続き答えられる。

### 決定 P7: `routeAnswersVia` は transaction を開かず、1 つの UPDATE 文で行う

- **Context**: 「古い行の経路を外す」と「この行に書く」は同時に起きなければならない。片方だけが起きると、1 つの DM が 2 つの依頼に答えうる。
- **Alternatives Considered**: 2 つの更新を Prisma の `$transaction` で包む。
- **Selected Approach**: `UPDATE ... SET answer_channel_id = CASE WHEN correlation_id = 対象 THEN DM ELSE NULL END FROM pending_collection AS target WHERE ...` の 1 文で、対象の行と、同じ platform・本人で同じ DM を持つ他の行をまとめて書き換える。対象の行が無ければ例外を投げる。
- **Rationale**: repository は transaction を自分で開かない（`db/prisma-client.ts` の `DbClient` の約束。transaction を開くかは、作業の単位を知っている 1 つ上の層が決める）。PostgreSQL の 1 文は単独で不可分なので、この約束を崩さずに 2 つの書き換えを同時に起こせる。

### 決定 P8: 廃止 — DM で打たれた文の先頭の語を、形だけで呼びかけとみなして落とす

- **状態**: 廃止。command 層が語の形（`@語`・`<@…>`）で bot への呼びかけを推測する決まりは使っていない。bot への呼びかけは platform 層が、bot 自身の id・名前と突き合わせて外す（決定 P17）。番号は使い回さない。
- **廃止した理由**: 形だけの判定では、DM の答えが `@誰か` で始まるとその語が落ちる（「既知の問題」2）。`agent` は自由な文章を受け取るので、ほかの利用者への言及で始まる依頼が壊れる。command 層は bot 自身を知らないので、command 層の中では直せない。
- DM で `search foo` と打てばコマンドとして読まれること、DM がどの installation のものかをイベントが名指しする workspace で決めること（決定 P16）は変わらない。

### 決定 P9: 返事の宛先の情報に installation を持たせ、4 つの platform 呼び出しすべてに同じ値を渡す

- **Context**: 上の Research Log の「installation の指定」。
- **Selected Approach**: `PrivateReplyOrigin.installationId: string | null`。`command-flow` と `admin-flow` は、すでに引いた値を渡す。まだ引いていない呼び出し元（`argument-collector`、「workspace がまだ登録されていません」の返事、入力の期限切れの知らせ）は、依頼のイベントが名指しした installation（決定 P16）を渡し、それも無ければ `null` を渡す。`null` なら `PrivateReplier` が依頼のチャンネルから既存の `resolveInstallationId` で引く。引いた installation を、本人だけのメッセージ・DM・リアクション・知らせの 4 つすべてに同じ `scope` として渡す。引けなければ `scope` 無しで呼ぶ。
- **Trade-offs**: `null` のときにチャンネル一覧を 1 回引く。イベントが installation を名指ししないサービス（今は Teams）の DM では引けない。

### 決定 P10: 届けられなかった返事を受けた呼び出し元は、重ねて知らせない

- **Context**: `PrivateReplier` は `undeliverable` のとき、内容を含まない知らせと運用者への報告を済ませている。
- **Selected Approach**: `ArgumentCollector` の `StartOutcome` の `unavailable` は理由を持たない。`CommandFlow` は `unavailable` を受けても利用者に何も言わない。
- **Rationale**: 呼び出し元が重ねて知らせると、知らせも報告も 2 回になる。

### 決定 P11: 利用者が DM に書けるようにする設定を、導入の手順に含める

- **Context**: 要件 1.16 は、利用者が bot との DM に書き込めることが前提。
- **Selected Approach**: Slack のマニフェストに `im:write` と、`features.app_home.messages_tab_enabled: true`・`messages_tab_read_only_enabled: false` を入れる（`docs/setup-slack.md`・`docs/manual-e2e-slack.md`）。導入済みの workspace は導入し直さないと `im:write` を持たない。
- **Trade-offs**: 導入し直すまでは、本人だけのメッセージが失敗したときに DM に落ちず、内容を含まない知らせになる。返事の内容がチャンネルに出ることは無い。

### 決定 P12: Slack の本人だけのメッセージは、依頼のメッセージの次の秒まで待ってから出す

- **Context**: Slack で、bot の本人だけのメッセージ（返事）が、利用者自身の依頼のメッセージより上に並ぶことがある。proxy は依頼のイベントを、依頼の ts の 0.3〜0.6 秒後に受けるので、すぐ出すと依頼と同じ秒に入りやすい。
- **Evidence**（実機 5 回の手動試行の全件。時刻はタイミング記録 `CHAT_INTEGRATION_TRACE_PRIVATE_REPLY_TIMING=1` で取った）:

  | 試行 | 依頼の ts | 返事の `message_ts` | 依頼と同じ秒か | 実際の並び |
  |---|---|---|---|---|
  | 1 | 1793094041.008789 | 1793094041.001000 | 同じ秒 | 依頼の上 |
  | 2 | 1793094048.046589 | 1793094048.001100、1793094048.001200 | 同じ秒（2 通とも） | 2 通とも依頼の上 |
  | 3 | 1793094055.650889 | 1793094056.001300、1793094056.001400 | 次の秒（2 通とも） | 2 通とも依頼の下 |
  | 4 | 1793094064.140309 | 1793094064.001500、1793094065.001600 | 同じ秒、次の秒 | 前者が上、後者が下 |
  | 5 | 1793094077.494289 | 1793094077.001700、1793094078.001800 | 同じ秒、次の秒 | 前者が上、後者が下 |

  「同じ秒なら上、次の秒なら下」の予測が 5 回すべてで合った。
- **Selected Approach**: 待つかどうかはサービスごとの表 `EPHEMERAL_MUST_FOLLOW_REQUEST_SECOND`（`capabilities/platform-capabilities.ts`。今は Slack だけ `true`）で宣言し、Slack では、依頼の ts の秒の次の秒の頭 + 時計のずれの余裕（250 ms）まで待ってから `chat.postEphemeral` を呼ぶ。待ちは最大 1500 ms で、その時刻をすでに過ぎていれば待たない。依頼の id は `PrivateReplier` が `origin.sourceMessageId` から `postEphemeral` の `scope.requestMessageId` に渡す。Slack の ts の形（`^\d+\.\d+$`）でないときは待たない。時計と sleep は差し替えられるので、試験は実時間を待たない。
- **Rationale**: 並びを決めるのは ts で、呼び出す側が ts を指定できない。次の秒へ送れば、小数部の通し番号が何であっても依頼より後ろに並ぶ。上限を置くのは、proxy の時計が大きくずれていても返事を止めないため。
  余裕の 250 ms が守るのは、proxy の時計が Slack の時計より進んでいるときだけである。proxy の時計が Slack より遅れている場合は、proxy が目標の時刻に着いたとき、Slack の時計はもう「依頼の次の秒 + 余裕」を過ぎている。待ちが上限に当たっても、投稿は Slack の時計で「依頼の ts + 1.5 秒以上」になり、次の秒に入るので、対策は効く。危ないのは proxy が Slack より 250 ms を超えて進んでいる場合で、待ちが短く、または 0 になり、返事が依頼と同じ秒に入りうる。タイミング記録の `request_ts` と `returned_id` の整数部（秒）が同じなら、その返事は依頼の上に出る。
- **Alternatives considered**:
  - `thread_ts` を付けてスレッドの中に出す: 依頼にスレッドが無いと表示されないことがあり（上の「サービスごとの本人だけのメッセージと DM」）、チャンネル直下に出す今の作りを変えてしまう
  - あとから本人だけのメッセージを差し替えて並べ直す: Slack は本人だけのメッセージを書き換えられない
  - 待たない: 依頼と同じ秒に入る場合が多く、上に並ぶ問題が残る
- **Trade-offs**: 返事が最大でおよそ 1.25 秒遅れる（依頼の次の秒の頭までの残り + 余裕。proxy の時計が Slack より遅れているときの最悪値は上限の 1.5 秒）。余裕の 250 ms は、proxy と Slack の時計のずれが分からないまま置いた未検証の初期値で、実機で確かめて直す。待ちは本人だけのメッセージの投稿の前に入るので、それが失敗して DM に進む場合は DM も同じだけ遅れ、依頼にリアクションを付けられないときの `acknowledge`（本人だけのメッセージで「検索しています…」を出す経路）も同じ待ちを受けて、検索の問い合わせの開始が遅れる。DM を直接出す経路とリアクションそのものは並びの問題が無いので待たない。

### 決定 P13: Discord の Gateway は `app:discord` のロックを持つ間だけ、24 時間ずつ呼び直して開き続ける

- **Context**: 上の「Discord の Gateway の生涯」。同じ bot トークンで 2 つの Gateway を開くと、すべてのイベントが 2 回処理される。
- **Selected Approach**:
  - Gateway を開くのは、`ConnectionManager` が `app:discord` のロックを取って接続を開くとき（`platform/index.ts` の `openConnection`）。閉じるのは、ロックを失ったときと終了するとき（`closeConnection`）。サービス名で分けず、`ADAPTER_FACTORIES` のエントリに「1 回分の期間だけ聞く」関数 `startListenerWindow` を持たせ、持っているサービスだけで動かす。今は Discord だけが持つ
  - 呼び直しは `platform/listener-loop.ts` が受け持つ。期間は 24 時間（`LISTENER_WINDOW_MS`）。期間いっぱい聞いて終わったら、すぐ次を開く。早く終わったら（＝ログインの失敗）運用者への報告（`reportOperationalFailure`）に経過時間と次の試行までの待ちを書き、5 秒から倍々で最大 5 分まで待ってから開き直す。期間いっぱい聞けたら待ちを最初に戻す。開き直しが拒まれたときも同じく報告して待つ
  - 最初の 1 回が開けないとき（500 が返ったとき）だけは、接続を開く処理そのものを失敗させる。`ConnectionManager` がロックを返し、自分の間隔で再試行する
  - 閉じるときは abort してから、聞き続ける処理が終わるまで待つ。終わった時点で、アダプタはイベントの処理をやめ、Client を閉じ始めている（アダプタは `client.destroy()` の完了を待たないので、WebSocket はまだ閉じている途中のことがある）。そのあとでロックを返すので、別のインスタンスが Gateway を開く時点では、こちらはもうイベントを処理しない。ただし待つのは最大 5 秒（`STOP_WAIT_MS`）で、超えたら運用者への報告に残して先へ進む。閉じる処理は `ConnectionManager` の周回の中で走るので、ログインが長引いたときに待ち続けると、他の接続のロックの延長が止まって期限が切れ、別のインスタンスとの二重処理を招くため。超えた場合の短い重なりは、design.md の「(c) で閉じ終わるまでの短い間」と同じく、state による重複の取り除きが受け止める。開き直しの途中で止められたときは、開きかけの期間も同じく待つ。間隔を空けている間の abort は、待ちをすぐ終わらせる
  - 期間ごとに新しい `AbortController` を作り、その期間にだけ渡す。アダプタは期間が時間切れで終わっても abort の listener を signal から外さないので、1 つの signal を使い回すと、終わった期間の Client がその listener から参照され続けてメモリに残る
  - `webhookUrl` は渡さない。イベントは他のサービスと同じ入口に入る
- **Rationale**: 1 回の期間を長くするほど、開き直しの回数（＝開き直しのログインの間に送られたイベントを取りこぼす回数）が減る。24 時間はタイマーの上限（約 24.8 日）より十分短く、1 日 1 回の短い切れ目で済む。期間の途中の切断は discord.js が自分で再接続する。
- **Trade-offs**:
  - 開き直しのたびに、ログインの間（数秒）に送られたイベントは届かないと見込む。開き直しは新しいセッションを始める（Resume しない）ためで、Discord が前のセッションの間のイベントを新しいセッションに送らないことは Gateway の仕組みからの推定であり、実機では確かめていない
  - 期間の途中で、接続し直さない種類の切断（上の Findings。例: 運用中に bot トークンを作り直した）が起きると、その期間が終わるまで最大 24 時間、Discord のイベントが届かない。proxy はこれを検知しない。トークンを作り直したら proxy を再起動する（`docs/setup-discord.md`）
  - ログインに失敗し続けても、`ConnectionManager` の状態は `connected` のままになる。接続を開く処理はログインを待たずに終わり、ログインの成否は外から分からないため。失敗は運用者への報告に毎回残る。アダプタのログの文言を読んで判定する作りは、アダプタの更新で黙って壊れるので採らない
  - ログインの失敗の理由そのものは、アダプタのログ（標準出力）にしか出ない。proxy の報告は「早く終わった」ことと経過時間だけを書く

### 決定 P14: ロックの延長が例外になったときは、自分の接続を閉じ、閉じられたらロックも返す

- **Context**: `renew` が例外を投げる（データベース障害など）と、結果が分からないロックは誰も延ばさず、寿命（60 秒）で切れて別の台が接続を開く。接続を開いたままにすると 2 台がすべてのイベントを処理する。`releaseAndClose` と `stopAll` は `connected` の接続しか閉じないので、状態を `connected` のまま変えずに放置すると、誰も閉じない。ロックの取得は `ON CONFLICT ... WHERE expires_at <= now()` なので、同じ持ち主でも寿命が切れるまで取り直せない。
- **Selected Approach**: 結果が分からない延長は、ロックを失ったものとして扱う。失敗を記録する前に `close` を呼び、`close` が成功したときだけ `release` も試みる（どちらの失敗も周回を止めず、失敗の記録と他の接続の処理に進む）。閉じた時点で状態は `connected` でなくなり、あとの `releaseAndClose` / `stopAll` は二重に閉じない。ロックを取り直せた周回で通常どおり開き直す。
- **Rationale**: `release` の DELETE はトークンが一致する行だけを消すので、他の台のロックは消えない。返さないと、60〜80 秒は誰も接続しないまま、取れない側の状態が `held-by-other` になり、外向きには `connected` に見える（`HEALTH_BY_STATE`）。`close` が失敗したときは接続がまだ開いている可能性があり、このときロックを返すと別の台が早く取って二重処理になるので、返さずに寿命で切れるのを待つ。
- **Trade-offs**: `close` が失敗した場合は、寿命が切れてから別の台が取るまでの間、二重処理が起きうる（design.md の「(c) で閉じ終わるまでの短い間」と同じく、state による重複の取り除きが受け止める）。データベースに届かないときは `release` も失敗するが、握りつぶして寿命に任せる。

### 決定 P15: Slack の組織全体への導入では、`auth.teams.list` の workspace ごとにチャンネルを取り、取れなかった workspace があるときは消す処理を行わない

- **Context**: 組織全体への導入の installation は `workspace_id` に組織の id（`E…`）を持つ。これを `conversations.list` の `team_id` に渡すと `team_access_not_granted` になり、一覧が空になる。一覧が空だと、その installation ではコマンドの権限確認も通知もできない。
- **Selected Approach**: `workspace_id` が `E` で始まるときだけ、`auth.teams.list` でアプリが許可された workspace を取り（`cursor` で最後まで、1 ページ 100 件）、それぞれを `team_id` にして `conversations.list` を呼び、結果を 1 つにまとめる。複数の workspace に共有されたチャンネルは同じ id で返るので、1 行にする。`T…` の導入は従来どおり、その id でそのまま呼ぶ。`E` で判定してよい根拠は、`oauth-callback.ts` が `is_enterprise_install` のときだけ enterprise の id を `workspace_id` に保存することである。
- 一部の workspace が失敗したとき: その workspace の分は 1 ページ目で失敗しても途中で失敗しても丸ごと捨て（半分だけ保存しない）、`ChannelListing.unlisted`（`{scope, reason}`）に載せる。保存側（`refreshChannelInventory`）は取れた分を保存し、`channels_synced_at` も更新するが、`deleteAllExcept` は呼ばない。呼ぶと、読めなかっただけの workspace のチャンネルがすべて消え、GROWI の宛先の候補と宛先の検査から消えてしまう。代わりに消えたチャンネルが残るが、次に全 workspace が取れた周期で消える。ある workspace が失敗し続ける間は、その installation の「消す処理」は止まったままで、運用者への報告も取り直しの周期ごとに繰り返される。
- 全部が失敗、または `auth.teams.list` 自体が失敗したとき: 空の一覧にすると保存済みの正しい一覧を空で上書きするので、一覧全体の失敗として投げる（今までの「最後に取れた一覧を使い続ける」）。許可された workspace が 0 件のときは、空の一覧を完全な答えとして返す。
- `unlisted` の知らせ先: `ChannelRefreshDeps.onPartialListing`（省略できる）。`runtime/dependencies.ts` の `refreshChannels` が、これを `reportOperationalFailure`（installation の id、取れなかった workspace とその理由、保存済みの行は残したこと）に繋ぐ。
- 確かめたこと: 入っている `@chat-adapter/slack@4.38.1` が使う `@slack/web-api@7.19.0` の型定義で、`auth.teams.list` の引数（`cursor`・`limit`・`include_icon`）、応答の `Team.id`（workspace の id）、`conversations.list` の `team_id`（「組織の token では `team_id` が必須」と型の注記にある）を確認した。`auth.teams.list` は scope を要しない、というのは Slack の公式ドキュメントについての記憶で、`node_modules` では確かめられない。呼ぶ token の種類は、同梱のソースからは読み取れず、実機の Slack では確かめていない（組織全体の導入の token で呼ぶ前提）。

### 決定 P16: イベントがどの installation のものかは、イベントが名指しする workspace で決め、チャンネル一覧はイベントが何も名指ししないときだけ使う

- **Context**: これまでは保存済みのチャンネル一覧だけで、チャンネルから installation を引いていた。一覧には DM が載らず、bot の招待を伴わずに入れるようになったチャンネルも次の取り直しまで載らない。そこでのコマンドは「workspace がまだ登録されていません」と断られていた（bot が招待されたときは一覧をすぐ取り直すので、その場合だけは直っていた）。`agent` を DM と Slack の AI アプリの画面（中身は DM）で受けるには、この修正が前提になる。
- **確かめたこと**（インストール済みのアダプタのコードと、本物のアダプタを使う結合試験 `src/platform/event-installation-adapters.integ.ts`）:
  - Slack（`@chat-adapter/slack@4.38.1`）: Socket Mode の `events_api` は封筒の `authorizations[0]`／`team_id`／`enterprise_id`、`slash_commands` は `team_id`／`enterprise_id`／`is_enterprise_install`、`interactive` は `team.id`／`enterprise.id` から installation の鍵（普通は `team_id`、組織全体の導入では `enterprise_id`。`oauth-callback.ts` が `workspace_id` に保存する値と同じ）を作り、その bot トークンを `requestContext`（`AsyncLocalStorage`）に結び付けてから処理する。DM も同じ。`requestContext` は `protected` で外から読めないが、`webClient` はその中のトークンを使う。Chat SDK の `processMessage` は既定の並行処理（`drop`）ではハンドラを同じ非同期の流れの中で呼ぶので、ハンドラからもトークンが見える（結合試験で、DM のメッセージと DM の slash command の両方で確かめた。team を名指ししない封筒ではトークンが結び付かず、`webClient` が例外を投げ、運用者に報告されてイベントに installation が付かないことも同じ試験で確かめた）。これが正しいのは、Chat SDK の並行処理が既定の `drop` のときだけである。`queue`・`debounce`・`burst` では、待たされたメッセージを前のイベントの非同期の流れの中で処理するので、ハンドラが別のイベントのトークンを見る（例: Slack Connect の共有チャンネルで、別の workspace の bot として扱われる）。並行処理の設定を変える前に、この決定を見直す
  - Discord（`@chat-adapter/discord@4.38.1`）: チャンネル id は `discord:<guild_id>:<channel_id>`。DM は `guild_id` が無く、`@me` が入る（`parseMessage`・interaction の処理）。公開されている `decodeThreadId`・`isDM` で読める。`oauth-callback.ts` は guild の id を `workspace_id` に保存する
  - Mattermost: installation ごとに接続を開くので、イベントを受けた接続が installation そのもの
  - Teams: activity は `conversation.tenantId`／`channelData.tenant.id` を持つが、proxy には Teams の installation を作る入口が無い（design.md の installation の入口の表）
- **Selected Approach**: platform 層がハンドラの中で `lookUpEventInstallation`（`platform/event-installation.ts`）を呼び、結果を `PlatformEvent.installation` に載せる。サービスごとの違いは `ADAPTER_FACTORIES` の `workspaceOfEvent(adapter, channelId)` の宣言だけに置く（Slack は `auth.test` をトークンごとに 1 回、Discord は guild、DM なら `null`）。`Invocation` に写して `pending_collection` にも保存する。`resolveInstallationId` は `identified` ならそれを、`no-workspace` なら「無し」を返し、項目が無いときだけ一覧で引く。bot がチャンネルに追加されたときの取り直しも同じ関数で installation を決める。
- **Alternatives Considered**:
  - Slack の `requestContext` を、アダプタを継承して読む: API の呼び出しは要らないが、`createSlackAdapter` が組み立てる既定値（logger など）を proxy 側で写す必要があり、アダプタの更新で黙ってずれる
  - Slack のメッセージの `raw` の `team` を読む: 組織全体の導入では installation の鍵が `enterprise_id` なので、`team` では引けない
  - 一覧を先に引き、引けないときだけイベントを見る: Slack Connect の共有チャンネルのように、1 つのチャンネルが複数の installation の一覧に載るとき、一覧の最初に見つかったものを選んでしまう
  - Discord の DM で、Discord の installation が 1 つしか無ければそれを使う: DM を送った人がその guild の参加者とは限らないので、参加していない guild の GROWI に依頼できてしまう。採らない
- **Rationale**: イベントを受けたアダプタは、そのイベントがどの workspace のものかを知っている（Slack はそのトークンで処理している）。一覧はそれを後から推測しているだけである。
- **Trade-offs**:
  - Slack では、トークンごとに最初の 1 回だけ `auth.test` を呼ぶ（プロセスの中で覚える。失敗した答えは覚えない）。`event-mapping.ts` がイベントを作らなかったメッセージでは呼ばない
  - Discord の DM は、どの guild のものかが分からないので、どの installation にも決めない。コマンドには「Discord では DM から bot に呼びかけることはできません。bot を追加したチャンネルで呼びかけてください」と答える。Discord の DM は当面このまま断ると決めた（利用者が決めた。`agent` も Discord の DM からの依頼は受けない）（design.md の「どの installation のイベントか」）。DM の中で GROWI を選ばせる案など、Discord の DM を使えるようにするかは、必要になったときに umbrella の要件 11 で決める
  - DM の installation が決まると、DM でもチャンネル単位の権限の判定（`@growi/chat` の `judge`。proxy の `relation/growi-selection.ts` の `judgeEach` と、GROWI の `command-endpoint.ts` の `checkChannelPermission` が同じ関数を使う）にそのまま届く。読み取りのコマンドは既定で許される。書き込みのコマンドは、そのコマンドに権限の行が無ければ `no-settings` で断られる。ただし関係の権限が `'all'`（管理画面の「すべてのチャンネル」）なら、チャンネルを問わず許されるので、DM からも `create-page` などの書き込みが届く。このときも GROWI では紐付けた利用者として動き、他の workspace の GROWI には届かない。**「すべてのチャンネル」には DM を含める**（利用者が決めた）。ただし `agent` だけは、DM で使わせるかを「すべてのチャンネル」とは別の欄（「DM で許す」）で決める（umbrella の research.md の決定 22）。リンクの展開も DM で動くようになる（出るのは、ログインしていない人も見られるページの題名などだけ）。管理コマンドも、DM で installation が決まれば、従来どおり管理者かどうかを確かめたうえで実行まで進む。管理者の判定はチャンネルで広がらない: Slack の `is_admin`・`is_owner` は利用者そのものの属性で、Mattermost の DM はどのチームにも属さないので `team_admin` は効かず、`system_admin` だけが通る（`platform/actor-roles.ts`）
  - 調べる処理が失敗した（`auth.test` が失敗した）ときは運用者への報告に残し、そのイベントは一覧で引く
  - Teams は今までどおり一覧だけで引く

### 決定 P17: 依頼の文章は、platform 層で bot への呼びかけを外してから渡す

- **Context**: 語の形で呼びかけを推測すると、DM の先頭の `@誰か` が落ちる（要件 15.17、「既知の問題」2）。`agent` は自由な文章を受け取るので、ほかの利用者への言及で始まる依頼がそのまま壊れる。
- **Selected Approach**: platform 層が、bot 自身の id や名前を使って、bot への呼びかけだけを外した文章（`textWithoutBotAddress`）をイベントに載せる（`platform/bot-address.ts`）。command 層は、語の形で推測するのをやめる。ほかの利用者への言及は、文章の先頭にあるものも打たれたとおりに残す。
- **Rationale**: bot 自身を知っているのは platform 層（アダプタ）だけである。呼びかけの形はサービスごとに違い（Slack は `@<bot の user id>`、Discord は `<@<application id>>`、Teams は `@<表示名>`、Mattermost は `@<bot のユーザー名>`）、上の「本物のアダプタで確かめたこと」で確かめてある。名前の比べ方（大文字小文字の扱い、名前の続きとみなす文字）もサービスごとに違うので、宣言の表に持つ。
- **Trade-offs**:
  - `PlatformEvent` の形が変わる。`search` など既存のコマンドの引数の取り方も、同じ文章から始まるようになる
  - 既知の制限: Teams で、アプリと大文字小文字まで同じ表示名の人に、アプリと同じ発言の中で言及すると、その人への言及も外れる。adapter が `<at>` を `@名前` にした後の文章には、どの `@名前` がどの言及かを結ぶ情報が無いため。tenant にアプリと同じ表示名の人がいる場合だけに起こる。Teams が言及を姓と名で別々の `<at>` に分ける場合（Microsoft Tech Community で報告がある。実機では未確認）は、表示名の最初の語がアプリの名前と同じ人でも、同じ理由でその人への言及の頭が外れうる。逆に、アプリの名前に何かが続く表示名の人（`GROWI Admin`）への言及が同じ発言にあり、依頼の最初の語がその続き（`Administrator` など）で始まると、アプリへの呼びかけが外れずに残り、コマンドとして読めない（Teams の名前の続きを語の切れ目まで見ていないため。条件が狭い）。また、呼びかけの前後に空白を入れずに英数字の語がくっついている場合（`@GROWIsearch`、`hi<@id>`）は、呼びかけを外さずにそのまま渡す。手で打った `@GROWIX` や長い別人の ID を壊さないことを優先した

### 決定 P18: Slack のチャンネルでの答えの出し方

- **Context**: Slack は、返事の無いメッセージのスレッドに、本人にだけ見えるメッセージを表示しないことがある（上の「実現性の確認の結果」2）。実機ではまだ確かめていない。
- **Alternatives Considered**:
  1. 全員に見える「受け付けました」を先にスレッドへ返して、スレッドを作る
  2. 依頼がすでにスレッドの中にあるときだけ、そのスレッドに出す。そうでないときは、今と同じくチャンネルの階層に、本人にだけ見えるメッセージを出す
- **Selected Approach**: 2 を既定にする。能力表に「返事の無いメッセージのスレッドに、本人にだけ見えるメッセージを出せるか」（`ephemeral-in-unreplied-thread`）を足し、Slack は「未確認」（`unverified`）にする。`AnswerFlow` の `channelAnswerRootOf` は、依頼がスレッドの中にあったとき（`threadRootId`）か、この行が `full` のとき（依頼の発言）だけ根元を渡す。実機で表示されると分かったら、表を書き換えるだけで、スレッドに出すようになる。
- **Rationale**: 1 は、依頼のたびに全員に見える投稿が 1 つ増える。受け付けたことは、既にリアクションで本人に示している（要件 15.5）。
- **Follow-up**: 実機での確認は、下の「実機での確認を #194404 へ引き継ぐ項目（未確認）」に載せた。Teams と Mattermost の同じ行も `unverified` である。

### 決定 P19: 答えの宛先は proxy が覚える

- **Context**: 答えは、依頼の数秒〜数分後に届く。どこへ届けるか（チャンネル、スレッド、本人、installation）が要る。
- **Alternatives Considered**:
  1. GROWI に宛先を渡し、答えと一緒に送り返してもらう
  2. proxy が依頼ごとに宛先を覚え、GROWI は依頼の `requestId` だけを送り返す
- **Selected Approach**: 2。proxy に `pending_agent_request` を足し、依頼を GROWI へ送る前に、宛先（`StoredAnswerOrigin`: 場所の種類・2 つのスレッドの根元・依頼の発言・installation）を保存する。会話の求めも、GROWI からは元の依頼の番号だけを受け取り、記録の場所とスレッドだけを読む。
- **Rationale**: 1 は、GROWI が任意の宛先を指定できることになる。本文の署名はその GROWI のものなので、侵害された GROWI が、同じ workspace の任意の人に DM を送れてしまう（会話の求めなら、任意の場所の会話を読めてしまう）。2 なら、答えを届けられる先と読める会話は、実際に依頼した本人とその場所だけに限られる。通知の宛先のようにチャンネルの一覧から引く方法は、DM が一覧に無いので使えない。
- **Trade-offs**: proxy にテーブルが 1 つ増える。持つのはチャット側の id と `requestId` だけで、GROWI ユーザーは持たない（要件 7.8 に反しない）。記録の installation は relation の `installationId` を入れる（`installation` への外部キーが Restrict なので、別の値を入れると、その installation の削除が記録の期限まで拒まれる）。会話は、記録が残っている 24 時間のうちなら、ふつうの質問の依頼でも何度でも読める。侵害された GROWI は、依頼のあった場所の直近 200 件を 24 時間読み続けられる。読める回数を 1 回に絞る案は採らない（2026-11-12 にユーザーが決定）。
- **Follow-up**: 行の期限（24 時間）を過ぎた答えには、掃除の前でも `unknown-request` を返し、GROWI は送り直さない。

### 決定 P20: スレッドの根元は 2 つの欄に分け、DM のスレッドの外の依頼は依頼の発言を根元にする

- **Context**: スレッドの根元には 2 つの使い道がある。会話をどこまで読むか（利用者が実際にスレッドの中で書いたか）と、答えをどこに置くか（会話の鍵もこれで作る）。Slack の DM は、`agentView` が無効だと先頭の発言のスレッドの欄が空になる。Teams の DM には返信の階層が無く、Discord の DM ではスレッドを作れない。
- **Selected Approach**: `threadRootId`（依頼がスレッドの中の発言ならその根元、外なら `null`。会話の読み取りに使う）と、`replyThreadRootId`（答えを置く場所と会話の鍵に使う）の 2 つの欄にする（`platform/thread-roots.ts`）。DM のスレッドの外の発言は、`agentView` の有無にかかわらず、その発言そのものを `replyThreadRootId` にする。Teams の DM と Discord の DM では `null`。
- **Rationale**: 1 つの欄に「答えを置く場所」と「実際にスレッドの中で書いたか」を兼ねさせると、答えの置き場所のための決まりが会話の読み取りに効く。たとえば DM のスレッドの外での要約の依頼が、依頼の発言だけのスレッドを読み、いつも「発言がありません」になる。DM の依頼の発言を根元にすると、答えがそのスレッドに置かれ、利用者がそのスレッドで返信すれば同じ会話の鍵になる（要件 15.14）。
- **Trade-offs**: `Invocation`・`PrivateReplyOrigin` に欄が増える。どちらも省略できる欄にし（省略は根元なし・チャンネル）、`pending_collection` に残った古い JSON も読める。

### 決定 P21: GROWI が 10 秒以内に応答しないときは、依頼の記録を残し、答えが後から届くことがあると伝える

- **Context**: proxy は GROWI への署名つきの依頼を 10 秒で打ち切る。打ち切った時点で、GROWI がすでに受け付けて AI を動かしていることがある。
- **Selected Approach**: 送信の失敗が `unreachable` のときは、依頼の記録を消さずに「GROWI「X」から、受け付けの返事が時間内に届きませんでした。依頼が受け付けられていれば、答えが後から届くことがあります。」と本人に返し、運用者のログに文字列で書く。GROWI に断られた・紐付けが要る・想定外の応答・それ以外の送信の失敗では、本人に返事を送ってから記録を消す。
- **Rationale**: 時間切れは「失敗」ではなく「分からない」である。記録を消すと、後から届く本物の答えが `unknown-request` で失われる。
- **Trade-offs**: `growi-client` は送信の失敗をまとめて `unreachable` にするので、接続の拒否も時間切れと同じ「後から届くことがある」になる（文面は「受け付けられていれば」と条件付きなので誤りではない。区別するには `growi/` の変更が要る）。

### 決定 P22: 配達中の印は 2 分で取り直し、Slack の 1 回の呼び出しは 10 秒で打ち切る

- **Context**: 答えは、実行の側と掃除の側が同時に書き留めうる（GROWI 側は一意の索引で 1 つに絞る）うえ、GROWI は送り直しで同じ答えを何度も送りうる。proxy が答えを届けている途中で止まると、印が `delivering` のまま残り、送り直しが「届けた」と数えられて、答えが記録も無く失われうる。取り直しの時間は「1 回分の配達の最長」より長くないと、生きていて遅いだけの配達と重なって 2 回届く。Slack のアダプタの `WebClient` は既定のままだと、429・5xx・接続断が続けば 1 回の投稿が約 30 分続きうる（上の「Slack の AI アプリの画面」）。
- **Alternatives Considered**:
  1. 2 分を、投稿の最長（約 30 分）より長くする
  2. 投稿に使う Slack の呼び出しの打ち切りとやり直しに上限を付けて、1 回分を 2 分以内に収める
  3. このまま、生きていて遅いだけの配達との二重配達を許す
- **Selected Approach**: 届ける前に、1 回の条件つき更新で記録を `delivering` にする（`claimDelivery`。印が空か、取ってから `ANSWER_DELIVERY_RECLAIM_MS`（2 分）を過ぎた `delivering` だけ）。まだ新しい `delivering` には `in-progress` を返し、GROWI に送り直させる。結果はいまの印を持つ配達だけが書ける（`recordDeliveryResult`）。あわせて 2 を採り、Slack のアダプタの API 呼び出しを 1 回ごとに 10 秒で打ち切り、やり直さず、429 でも待たずにすぐ失敗にする（`requestInterceptor` で `AbortSignal.timeout` を付ける。`WebClient` の `timeout` は通信が止まっている時間しか測らないので使わない）。チャンネルへの答えは最悪 5 回続けて呼ぶので、1 回の配達の最長は 5 × 10 秒 + 並び順の待ち 1.5 秒 = 51.5 秒で、取り直しの 120 秒より短い。2 つの値は `platform/answer-delivery-window.ts` に置く。
- **Rationale**: 1 は、止まった配達の答えが届くまで 30 分以上待たせる。3 は、遅いだけで二重に届く。止まる直前に投稿が済んでいたときは 2 回届きうるが、黙って失うよりよい。
- **Trade-offs**:
  - この上限はアダプタのすべての Slack の呼び出しにかかる（イベントへの返事や通知も、もうやり直さない）
  - Slack が投稿を受け付けた後で応答だけが失われると時間切れになる。チャンネル宛てでは DM へ回り、本人だけのメッセージと DM の両方が届きうる。DM 宛てでは、届いていても `undeliverable` と記録されうる
  - Discord・Mattermost は素の `fetch`（Node の既定で、通信が止まっている時間の上限が 300 秒。少しずつ送り続ける相手には合計の上限が無い）、Teams のクライアントは打ち切りが無く、どれもアダプタの設定から変えられない。止まったサーバーが相手だと、1 回の投稿が 2 分の取り直しより長く続きうる（コードを読んだ限りでは、3 つとも投稿の失敗を自分ではやり直さず、429 もすぐ失敗になる）
  - 配達中の DB の処理と、`WebClient` の中の順番待ち（同時に 100 件まで）の時間には上限が無い
  - 届けられなかった答え（`PostOutcome` の失敗）は `undeliverable` を記録し、届け直さない

### 決定 P23: 会話の読み取りは、頻度の制限でやり直さずにすぐ返す

- **Context**: Slack のアダプタは、既定で 429 を約 30 分かけてやり直す。GROWI の「会話の求め」は 10 秒で打ち切られる。
- **Selected Approach**: 会話の読み取りだけは、アダプタの `WebClient` を使わず、やり直さずにすぐ返す自前の呼び出しにし、429 は `rate-limited` として返す（上の「会話の読み取り（サービスごとの上限とやり直し）」）。GROWI は、会話の求めの打ち切りを、原因をチャットサービスのせいにしない「時間を置いて」の答えにする。
- **Rationale**: 待っても 10 秒の内には読めない。すぐ返せば、本人に「時間を置いて、もう一度」と正しく伝えられる（要件 5.17）。
- **Trade-offs**: 一時的な 429 でも、その依頼は失敗の答えになる。

### 決定 P24: Slack の AI アプリの画面は「GROWI の AI と話す欄」として扱う

- **Context**: AI アプリの画面は、Slack がサードパーティーのアプリ向けに用意した会話欄で、中身はアプリが返す。利用者はそこに、ふつうの文章で話しかける。
- **Alternatives Considered**:
  1. 先頭の語がコマンド名なら、そのコマンドとして扱う
  2. 書かれた文章は、すべて `agent` の依頼として扱う
- **Selected Approach**: 2（2026-11-12 にユーザーが決定。要件 15.15）。答えとして解釈できる聞き返しへの答えだけを先に扱い、それ以外は先頭の語にかかわらず `agent` の依頼にする（`orchestration/event-sink.ts` の `inAgentView`）。答えにならない文章が来たら、聞き返しの記録を消して「前の `x` コマンドの入力は取り消しました。」を本人に知らせる。GROWI の選択の番号は、前後の空白を除いた文章全体が数字だけのときだけ番号として読む（「1月の議事録を探して」は新しい依頼）。振り分けは、能力表の行ではなく、実際の `agentView` の設定（`agentViewPlatforms(appConfig)`）で決める。ふつうの DM・チャンネル・Slack 以外のサービスの振り分けは変えない。
- **Rationale**: 1 では、「help me find …」「search for …」のような自然な文章が、別のコマンドとして動く。GROWI の AI は自分で検索できるので、`search` がこの欄で使えなくても困らない。例外の無い決まりの方が、利用者が予想しやすい。AI アプリの画面には聞き返しから抜け出す手段が他に無いので、答えにならない文章で聞き返しを捨てる。能力の報告は静的で、`SLACK_AGENT_VIEW` を有効にしても変わらないので、振り分けには使えない。
- **Trade-offs**: この欄では `search`・`create-page`・`help` を使えない。チャンネルとふつうの DM では使える。期限切れの聞き返しは知らせなしで `agent` の依頼になる。引数の聞き返し（自由な文章の欄）にはどんな文章も答えとして受け付ける。貼った URL はリンクのプレビューではなく `agent` の依頼になる（DM の発言はいつも `mention` として届くため）。スラッシュコマンドのイベントには DM かどうかの印が無く、AI アプリの画面で打たれても今までどおり動く

### 決定 P25: 答えの先頭に GROWI の名前を付け、続きの案内は「bot との DM」とだけ書く

- **Context**: 受け付けはリアクションで示すので、答えの文面に GROWI の名前が無いと、複数の GROWI を使う利用者は、特に `path-conflict`・`forbidden` のような失敗の文で、どの GROWI の答えか分からない。チャンネルでの答えには、続けてやり取りできる場所の案内を添える（要件 15.9）。
- **Selected Approach**: どの種類の答えも、先頭に `GROWI「<label>」からの答え:` の 1 行を付ける（label は `AnswerFlow` が関係から引く。引けなければ行を付けずに届ける）。続けられる場所は、サービスごとの静的な表（`CONTINUE_PLACE`。Slack と Mattermost は DM、Discord と Teams は無し）に持ち、案内は「channel の `text` の答え」で、その場所が DM のときだけ付ける。Slack は `agentView` の設定にかかわらず「bot との DM」と書く（ユーザーが決定）。
- **Rationale**: Slack では、AI アプリの画面を有効にしても DM がそのまま AI アプリの画面になるので、設定を読む必要が無い。リンクからチャンネルの横の画面を開く方法も無い（上の「実現性の確認の結果」6）。Discord は本人にだけ見せる手段が無く、答えも DM に届くので、続きの案内は要らない（`'none'`）。Teams にはアダプタに続きの場所にあたるものが無い。
- **Trade-offs**: 表と能力表の `agent-continue-conversation` の行が食い違わないよう、試験で対応を確かめる。代わりの文は能力ごとに 1 つという設計の限界で、`ephemeral-in-unreplied-thread` の代わりの文は Discord には合わない（Discord の代わりは DM）

## Synthesis

- **Generalization**: 「本人に届ける」は、検索の結果・聞き返し・エラー・登録コードに共通する 1 つの問題として扱う。インターフェースは「何の依頼への、どの installation としての返事か」を受け取る形である。あとから（イベントの処理の外で）届ける返事も、installation を名指しすれば token の問題は解ける。`agent` の答えはこの上に載り、「スレッドの中で本人だけに見せる」ための 2 つのスレッドの根元と場所の種類を `PrivateReplyOrigin` に足した（決定 P20。design.md の Revalidation Triggers）
- **Build vs. Adopt**: Chat SDK の `fallbackToDM` を採らない理由は決定 P2。リアクションと DM はアダプタの既存の機能を使う。`agent` も、署名・口の表・`PrivateReplier` をそのまま使う
- **Simplification**: 権限の有無を覚える仕組み、DM の既読の確認、届いたかの追跡は足さない。本人宛ての返事のために能力表に足すのは `directMessage` の 1 行だけである。処理中の表示は能力表に行を足さず、アダプタの工場（`ADAPTER_FACTORIES`）の `processingStatus(appConfig)` だけが判定する

## Risks & Mitigations

- Slack の既存の導入は `im:write` を持たない — 導入し直すまで、DM に切り替えられず内容を含まない知らせだけになる。導入ドキュメントに「導入し直す」と書いてある
- Mattermost で権限が無い運用者は、毎回 1 回分の失敗する呼び出しを払う — 導入ドキュメント（`docs/setup-mattermost.md`）で、権限を与えるか DM で受け取るかを選べることが書いてある
- Mattermost の本人だけのメッセージの id の形の問題が再発する — 本物のアダプタに proxy の id を渡し、`/posts/ephemeral` への要求が実際に出ることを結合試験で確かめる（HTTP の 403 を真似るだけの試験では、要求の前の例外を見逃す）
- Slack の Messages タブの設定が無い導入では、DM の聞き返しに答えられない — マニフェストと導入ドキュメントに含まれている
- DM で打たれた本文の先頭の扱いが、本物の本文の形と食い違う — 4 サービスの本文を本物のアダプタの試験で確かめており、その形が試験の中に事実として書いてある
- **`agentView` を有効にすると、DM のスレッドの扱いが変わる** — 運用者が選ぶ設定（既定は無効）にし、有効・無効の両方で、既存の「DM へ届け直す」「DM での聞き返し」の結合試験を回す
- **会話の読み取りが、GROWI の会話の求めの打ち切り（10 秒）より長くなる** — GROWI は「時間を置いて」の答えにするので、誤ったデータにはならない（「会話の読み取り（サービスごとの上限とやり直し）」）
- **Teams のスレッドの 2 ページ目以降の読み取りの失敗が、名前の付かない失敗になる** — トークンは漏れない。実機での分類は #194404 の一覧で確かめる
- **proxy の DB に `keep` の権限の行が残る** — proxy の migration は足していない。設定の push は連携ごとに `channel_permission` の行を全部消してから書き直し（`inbound-flow.ts` の `pushSettings`）、行を読むのは宣言されたコマンドの `find(relationId, commandName)` だけなので、残った行は読まれず、次に管理者が設定を保存したときに消える。Gen 2 は未リリースなので、残った行を消す migration は要らない
- **`@growi/chat` の `dist` が古いまま試験が走る** — `dist` は git 管理外なので、protocol のソースを変えたあとや新しい作業ツリーでは、先に `packages/chat` で `pnpm run build` を流してから proxy の試験を回す
- **運用の報告にトークンが載る** — `reportOperationalFailure`（`runtime/dependencies.ts`）は渡された例外をそのまま書く（ユーザーの決定）。Slack のアダプタの `WebClient` は `attachOriginalToWebAPIRequestError: false` と、例外を 1 行に要約するロガー（`platform/sdk-logger.ts` の `createSdkLogger`）で、トークン入りの HTTP の要求が例外に付かないようにしてある。新しい処理が例外をこの報告に渡すときは、トークンを含みうるかを確かめる。`SocketModeClient` の `xapp-` トークンは、ログに届く経路が見つからず、対策していない
- **`encodeLinkUrl` の写しと Slack の時間切れの見え方** — `orchestration/agent-answer-message.ts` の `encodeLinkUrl` は `platform/outbound.ts` のものと同じ規則の写しで、1 か所にはまとめていない（試験で符号化を固定してある）。Slack の API 呼び出しの時間切れ（`platform/adapter-set.ts` の `AbortSignal.timeout`）は、運用者の報告に `A request error occurred: canceled` としか出ない。`platform/slack-conversation.ts` の読み取り用 `WebClient` は、止まっている時間だけを測る `timeout` のままである

## 既知の問題

1. **（解消済み）** Mattermost の本人だけのメッセージの 403 は、`classifyOutboundFailure`（`platform/outbound.ts`）が権限不足として扱い、`bot-not-in-channel` にしない。`platform-error` の detail に「bot に本人宛てのメッセージを出す権限が無いかもしれない」と載る。アダプタが投げる `PermissionError` は応答の本文を持たず、Mattermost のサーバーは `/posts/ephemeral` をシステム権限 `create_post_ephemeral` だけで認可し、チャンネルの参加は調べない（サーバーの `createEphemeralPost` で確認）ので、この呼び出しの 403 は `create_post_ephemeral` の不足だけを意味する。そこで本人だけのメッセージの呼び出し（`postEphemeral`）の 403 は権限不足とみなし、通常の投稿の 403 は従来どおり `bot-not-in-channel` とする
2. **（解消済み）** DM の先頭の `@誰か` が落ちる件。platform 層が bot 自身の id・名前と突き合わせて bot への呼びかけだけを外した文章を渡し、command 層は語の形で推測しない（決定 P17。廃止した決定 P8 の形の判定が原因だった）。ほかの利用者への言及は先頭にあっても残る。Teams の表示名の扱いに残る狭い既知の制限は決定 P17 の Trade-offs
3. **Teams と、2 回目のリアクションは一部が未確認。** Teams の `email` リアクションはアダプタの対応表に無く、Teams が受け付けるかは実機で確かめていない（受け付けなければ短い文の知らせに落ちる。決定 P4）。同じリアクションの 2 回付けが成功になることは、Slack だけアダプタのコードで確かめた。Discord・Mattermost・Teams は仮定した応答の上での確認である。Teams で、利用者が 1 対 1 の会話で bot に答えるのにアプリを `personal` の範囲でも入れる必要があるかも未確認（`docs/setup-teams.md`）
4. **依頼のメッセージが無い依頼では、DM に届くたびにその場に短い文が出る。** slash command から始まった依頼は依頼のメッセージの id（`sourceMessageId`）を持たない（`sourceMessageId` が無い古い保存済みの行から再開した依頼も同じ）ので、リアクションを付けられない。DM に届くたびに「返事を DM で送りました」という内容を含まない文がその場に出る。うるさいが、返事の内容は漏れない
5. **（解消済み）** Mattermost で installation が複数あるときの、DM の中で届いたイベントへの「入力の期限切れ」の知らせ。`reportExpired`（`orchestration/command-flow.ts`）は、イベントを受けた接続の installation（決定 P16）を `installationId` に渡すので、DM がチャンネル一覧に載らなくても宛先の接続が決まる
6. **DM に落ちる経路は Slack の実機では起こせない**（上の Research Log）。結合試験と単体試験で守る
7. **（本機能の外）`src/testing/instance-ownership-e2e.integ.ts` の「runs the periodic sweep on one instance at a time」は約 12 秒かかる。** 時間の上限を指定していないと既定の 5 秒で時間切れになり、毎回失敗する。上限を延ばせば通る（実測 約 12 秒）。判定が間違っているのではなく、遅いだけである。
8. **会話の読み取りで名前の付かない例外が出ると、`reportOperationalFailure` を通らずに Hono の 500 応答と `console.error` になる。** 会話の求めの口（`routes/agent-inbound-routes.ts`）は例外を受け止めず、`readConversation`（`orchestration/answer-flow.ts`）も `reportOperationalFailure` を呼ばない。トークンは含まれない（名前の付かない失敗は元の `name` と `message` だけを持つ新しい `Error` にしてある）が、運用者の通知の経路には載らない

## 実機での確認を #194404 へ引き継ぐ項目（未確認）

この節の項目は、`agent` の実装の流れの中では実機で確かめていない。すべて未確認のまま、Redmine #194404「動作確認」で追跡する。この節はその引き継ぎの一覧であり、Redmine への記入は別に行う。能力表の `unverified`（`agent-answer-in-thread`・`ephemeral-in-unreplied-thread`・Teams の `conversation-summary`）は、実機で確定するまでの置き場として、そのまま残してある。各行の「由来」は、コードと文書から分かっていることと、未確認のことを書く。

| 項目 | 何を確かめるか | 由来 | 確かめないままの今の扱い |
|---|---|---|---|
| Slack: 返事の無いメッセージのスレッドへの本人だけのメッセージ | スレッドの外の依頼への本人だけのメッセージが、スレッドの中に表示されるか | Slack の `chat.postEphemeral` の文書に「スレッドの中の ephemeral は、スレッドが既にある場合にだけ表示される」とある（上の「実現性の確認の結果」2）。proxy の `postEphemeral` は根元を受け取って投稿できるところまで作ってあり、実際のクライアントでの見え方だけが未確認。代役のサービスを使う通しの試験では、スレッドの外の依頼への答えがチャンネルの階層に出ることを確かめている | 能力表 `ephemeral-in-unreplied-thread`・`agent-answer-in-thread` の Slack は `unverified`。答えはチャンネルの階層に出す（決定 P18、design.md の「AnswerFlow」）。結果で表を書き換えるだけで、スレッドに出すようになる |
| Slack: AI アプリの画面と無料プラン | 無料の workspace で AI アプリの画面が使えるか | Slack のヘルプセンターは「全プランで使える」とし、開発者向けの案内は「AI の機能の一部は有料プランが要る」とする。どの機能が当たるかは書かれていない（上の「実現性の確認の結果」10） | `setup-slack.md` に「未確認」と明記。能力表 `free-text-agent-in-direct` の Slack は `degraded`（既定で無効） |
| Slack: 処理中の表示の寿命 | 処理中の表示が答えまでの最長 5 分、消えずに残るか。途中で消えるなら、本人に何が見えるか。答えの投稿で消えるか。DM で、GROWI に断られた・時間切れのときに残ることがあるか | 処理中の表示（`setAssistantStatus`）は、DM で返信の根元があるときだけ出す（チャンネルでは出さない）。Slack は bot が同じスレッドに投稿すると表示を消すとされるが、proxy には表示を消す処理が無く、GROWI に断られた・時間切れのときは答えの投稿も無い。偽のチャットサービスは表示の呼び出しを記録するだけなので、表示の寿命は試験では分からない | `setup-slack.md` に「未確認」と明記。一定の間隔で表示し直す処理は足していない（#194404 の結果で、途中で消えると分かったときに、別の作業として足す。要件 15.16） |
| Teams: 本人だけのメッセージがスレッドの中に出るか | targeted message がスレッドの中に出るか | Microsoft の文書は、targeted message は返信に対応しないとしている（上の「実現性の確認の結果」8）。アダプタは targeted message を送るが、スレッドの中での見え方は実機で見ていない | 能力表 `ephemeral-in-unreplied-thread`・`agent-answer-in-thread` の Teams は `unverified`。`setup-teams.md` 7 章に未確認と記す |
| Mattermost: 答えのスレッドへの置き方と、返事の無いスレッドへの本人だけのメッセージ | 答えがスレッドの中に出るか、チャンネルの階層・DM に出るか。本人だけのメッセージ（ephemeral）が、返事の無いスレッドの中に表示されるか | 能力表の `agent-answer-in-thread`・`ephemeral-in-unreplied-thread` は、API の呼び出しはつないであるが、実際のクライアントでの表示を確かめていないので、Slack・Teams・Mattermost とも `unverified` にした。Mattermost の本人だけのメッセージにはシステム管理者の権限が要る（上の「実現性の確認の結果」5） | 能力表の両行の Mattermost は `unverified`（`platform-capabilities.spec.ts` が固定）。`setup-mattermost.md` はこの 2 点について何も断定していない（本人だけのメッセージの権限の話だけがある） |
| Teams: 個人の範囲への導入 | 1 対 1 の会話に、アプリを個人の範囲（`personal`）でも入れる必要があるか。要るならマニフェストをどう設定するか | 要件 1.22。利用者が 1 対 1 の会話で bot に答えるのに `personal` の範囲が要るかは、文書でもコードでも確かめていない（「既知の問題」3、上の「実現性の確認の結果」8） | `setup-teams.md` 7 章に「未確認」と明記し、分かっていることだけを書く |
| Slack: マニフェストの必要イベント | マニフェストに要るイベント・`features.agent_view` の書き方。`app_home_opened`・`app_context_changed`・`agent_session_stopped` を Slack が送ってくるか | Slack の agent_view の文書から、マニフェストに `features.agent_view`・`assistant:write`・3 つのイベントを足すと読んだ（上の「実現性の確認の結果」1）。proxy は `app_context_changed` と `agent_session_stopped` を扱わず（umbrella の research.md の決定 20）、アダプタ 4.38.1 も `agent_session_stopped` を扱わない。実際のアプリでは確かめていない | `setup-slack.md` 手順 4 に「未確認」と明記済み |
| Slack: 配布を有効にしたアプリの扱い | 配布（Manage Distribution）を有効にしたアプリが社内用とみなされ、2025-05-29 の制限の対象外になるか。`conversations.replies` も対象か | Slack の 2025-05-29 の変更で、Marketplace の外で配布するアプリの `conversations.history` は 1 分に 1 回・1 回 15 件になり、組織が自分で作った社内用のアプリは対象外とされた（上の「実現性の確認の結果」3）。配布を有効にしたアプリがどちらに当たるか、`conversations.replies` も対象かは、文書に書かれていない | `setup-slack.md` 手順 5 に「未確認」と明記し、確かめるまで制限を受けるものとして扱うと書いた。能力表 `conversation-summary` の Slack は `degraded` |
| Slack: スレッドの読み取りの件数 | `limit=1000` を送ったとき、Slack が 15 件に黙って減らすのかエラーで断るのか | Slack の長いスレッドは 1 回の呼び出しで最大 1000 件を取り、新しい側の 200 件を返す。Marketplace の外で配布したアプリは 1 回 15 件までなので、そのアプリに `limit=1000` を送ったときの Slack の応答が分からない（上の「会話の読み取り（サービスごとの上限とやり直し）」） | `truncated` が真になる（会話の全部は読めていない）。返事の文は中立な言い方 |
| Teams・Mattermost の会話の読み取り | Teams の 1 回の上限 50 件、Graph の 403・404・429 の分類、Mattermost の直近の読み取りで本物のサーバーが返す応答 | Teams の上限 50 件と、Graph の失敗の分類（`READ_FAILURE_ROWS`）は、文書とコードから決めただけである。Mattermost の直近の読み取りは、アダプタが問い合わせの部分を URL のパスに入れてしまう（`posts%3F…`）ので `unsupported` にしてあり、本物のサーバーがその要求に何を返すかは見ていない（上の「会話の読み取り（サービスごとの上限とやり直し）」） | 能力表 `conversation-summary` の Teams は `unverified`。Graph の権限不足は名前の付かない失敗になりうる（`setup-teams.md` 補足） |
| Teams: 会話の鍵の長さ | Teams の個人チャットの channelId と発言の id を足した鍵が 256 文字に収まるか | 会話の鍵は `<サービス名>:<ネイティブのチャンネル ID>:<返信の根元、無ければ依頼の発言の id>` で、protocol の上限は 256 文字。Teams の個人チャットの channelId は長いが、実際の値の長さを見ていない | 収まらないときは「`agent` は今使えません。」と返す |
| 投稿の失敗のやり直し | Mattermost・Teams・Discord のアダプタが投稿の失敗を自分でやり直すか。やり直さないなら、一時的な失敗でもすぐ `undeliverable` になる | Slack は proxy が 1 回 10 秒で打ち切り、やり直さない設定にした（決定 P22）。ほかの 3 つは、コードを読んだ限りでは投稿の失敗を自分ではやり直さず、429 もすぐ失敗になるが、実機の失敗では確かめていない | design.md どおり `undeliverable` を終わりの状態とする |
| 止まったサーバーへの投稿 | Discord・Mattermost・Teams で、止まったサーバーが相手のとき、1 回の投稿が 2 分の取り直しより長く続くか。Slack が投稿を受け付けた後に応答だけが失われたとき、ephemeral と DM の両方が届くか、届いたのに `undeliverable` と記録されるか | Discord・Mattermost は素の `fetch`（Node の既定で、通信が止まっている時間の上限が 300 秒。少しずつ送り続ける相手には合計の上限が無い）、Teams のクライアントは打ち切りが無く、どれもアダプタの設定から変えられない。Slack は 1 回 10 秒で打ち切るので、受け付けた後に応答だけが失われると時間切れになる。どちらもコードから読んだ帰結で、実際の止まったサーバーでは試していない（決定 P22） | Slack は 1 回 10 秒で打ち切る。ほかは既定の打ち切りのまま |
| イベントの再送 | Chat SDK が重複したイベントを除くか。除かないと、依頼のたびに新しい requestId を作るので 2 件目が `busy` で断られうる | proxy は依頼のたびに新しい requestId を作るので、チャットのイベントが再送されると、GROWI の「同じ requestId の再送」の扱いが効かず、2 件目は同じ利用者の実行中として断られうる。Chat SDK が重複を除くかはコードでも実機でも確かめていない | 既存のコマンドの `envelopeFor` と同じ作り |
| メンションの通知 | Slack の `markdown_text` に `<!channel>`・`@here` などが含まれたとき、通知が実際に飛ぶか | 出典の題名にも AI の本文にも、`<!channel>`・`@here`・`@everyone` などの無害化が無い（既存の `search` の結果の題名も同じ）。Slack が `markdown_text` の中のこれらを通知として扱うかは確かめていない | 無害化は無い（platform 層の `markdown` の送信に共通の処理として置く課題として残してある） |
| accountId | Discord・Teams・Mattermost のアダプタが、accountId を空にしないか（空だと parser が会話全体を拒む） | protocol の parser は、accountId が空の発言が 1 件でもあると会話全体を拒む。Slack のアダプタは空にならないことをコードで確かめた（`user \|\| bot_id \|\| "unknown"`）。Discord・Teams・Mattermost のアダプタも空でない値を入れるようにコードからは読めるが、本物のサービスの応答では確かめていない | Slack のアダプタは空にならない（`user \|\| bot_id \|\| "unknown"`）。ほかの 3 つは実機で未確認で、空の値に備える処理は足していない |
| AI アプリの画面の知らせの見え方 | 「前の `x` コマンドの入力は取り消しました。」が、AI アプリの画面のスレッドの中・外のどこに見えるか。AI アプリの画面での URL の貼り付け、空の `agent` の聞き返しの文面が画面に合うか | AI アプリの画面では、答えにならない文章が来ると聞き返しを捨てて、この知らせを本人に出す（決定 P24）。貼った URL はリンクのプレビューではなく `agent` の依頼になる（DM の発言はいつも `mention` として届くため）。`agent` の文章が空のときの聞き返しの文面（「この投稿に返信せず、bot に呼びかけて」）は AI アプリの画面に合っていない。実際の画面での見え方は確かめていない | 設計どおりの動き（決定 P24 の Trade-offs） |
| 本物の言語モデルでの挙動 | `classify`・`summarize` が `toolChoice: 'none'` と構造化出力の組み合わせで、道具を呼ばずに JSON を返すか。4 つのプロバイダがこの組み合わせを受け付けるか。本物の `growiAgent` と本物のモデルの設定で動くか。新しい会話の最初の依頼で題名を作る呼び出しがもう 1 回あること。MongoDB の保存先で、計算した id の会話が作られ 2 回目に読み直されるか。打ち切られた回が会話の記録に残る件 | `classify`・`summarize` は `growiAgent` を、指示文の上書き・`toolChoice: 'none'`・`maxSteps: 1`・手書きの厳密な JSON Schema で呼ぶ。本物のモデルと 4 つのプロバイダ（OpenAI・Anthropic・Azure・Google）では試していない。`growi-ai-runtime.ts` は AI に触れる import を差し替えた試験だけで確かめている。本番の会話の記録は新しい会話の最初の依頼で題名を作るために言語モデルをもう 1 回呼ぶ（試験の Memory には無い）。会話の作成と読み直し、打ち切られた回が記録に残ることは、試験用の `InMemoryStore` でだけ確かめた（app の research.md「インストール済みの Mastra の generate の結果と打ち切り」） | 試験は偽の言語モデルと `InMemoryStore` で通している |
| 要約の答えのリンクと切り詰めの注記 | 要約の答え `<siteUrl>/<pageId>` のリンクが各サービスで正しく開くか。切り詰めの注記「…（チャットに収まらないため、答えを途中で切りました）」の表示 | ページを作った答えのリンクは、GROWI のサイトの URL にページの id をつないだパーマリンクで作る（メモ置き場のパスには空白が入り、パスのままだとチャットのリンクが切れるため）。長い答えは、末尾の注記を含めて本文 30,000（UTF-16 の単位）に収める。どちらも各サービスの実際の画面では見ていない | 注記は日本語で、注記を含めて 30,000 単位を超えない |
| AI を無効にした後・利用者を停止した後の依頼 | 受け付けた後に AI を無効にした・利用者を停止したとき、「エラーが起きました」の答えが届くか | GROWI は実行の始めに、AI がまだ使えるか（`isAiReady()`）と、利用者がまだ使えるか（`resolveActor`）を確かめ直し、駄目なら AI を呼ばずに `failed/agent-error`（「エラーが起きました」）を書き留める（app の design.md の「RunAgentRequest」）。チャットに答えが届くまでの流れは実機で見ていない | 実機では未確認。GROWI 側の判定は app の試験で確かめてある |
| GROWI の再起動 | 実行中に GROWI を止めて起動し直したとき、最長でおよそ 7 分＋定期処理の間隔 5 分＝12 分で「時間切れ」の答えが届くか。その間に同じ人が頼むと「実行中」で断られるか。処理中の表示（最長 5 分）が先に消えたときの見え方 | 実行の上限は 5 分。止まった実行は、始めてから 7 分を過ぎた後の最初の定期処理（5 分に 1 回）が「時間切れ」の答えを書き留めて行を終える。それまで同じ利用者の依頼は「実行中」で断られる。処理中の表示は答えまでの最長 5 分なので、その前に消えうる。GROWI 側の振る舞いは試験で確かめたが、止めて起動し直す流れは実機で見ていない | app の `sweep-stale-agent-requests.spec.ts`・`run-agent-request.spec.ts` で確かめてある |
| 通しの試験が通っていない範囲 | 偽のチャットサービスが処理中の表示を設定にかかわらず記録すること（`SLACK_AGENT_VIEW` 無効のときに本物の facade が表示を出さないことは、処理中の表示の設定の試験の担当）。`platform/event-mapping.ts` から先と、会話の読み取りの上限・429。Teams・Discord・Mattermost の 3 つの流れ。GROWI 側の実行（app）と proxy をつないだ流れ | proxy の通しの試験（`testing/agent-channel-flow-e2e.integ.ts`・`agent-view-flow-e2e.integ.ts`・`agent-summary-flow-e2e.integ.ts`）は、本物の proxy の配線と PostgreSQL を使い、チャットサービスと GROWI だけを偽物にしている。チャットサービスとのやり取りは偽物の手前で止まり、通したのは Slack だけで、答えは試験が GROWI の代わりに送る | proxy の通しの試験は Slack だけ。答えは試験が GROWI の代わりに送る |
| 手がかりのメンションの反応（コードを読んだだけ） | Mattermost の `detectMention`（`(^\|\s)@growi\b`）が `@growi-admin` だけに宛てた投稿でも反応するか。Discord・Teams で手で打った `@bot` で反応するか | Mattermost のアダプタの `detectMention` はこの正規表現を使うので、`@growi-admin` だけに宛てた投稿でも bot が反応しうる。`chat` 本体の `detectMention` は Discord と Teams で `adapter.userName`（既定 `bot`）を使うので、手で打った `@bot` で反応しうる。どちらもコードを読んだだけ | コードを読んだだけの推測 |
| Teams: 名前の言及の分かれ方 | Teams が言及を姓と名で別々の `<at>` に分けるか（Microsoft Tech Community の報告。実機では未確認） | Microsoft Tech Community に、Teams が言及を姓と名で別々の `<at>` に分けるという報告がある。そうなると、表示名の最初の語がアプリの名前と同じ人への言及の頭が外れうる（決定 P17 の既知の制限） | 既知の制限として記してある |
| Teams: 封筒のリアクション | DM が届いたときの封筒のリアクション（`email`）を Teams が受け付けるか | `email` はアダプタの絵文字の対応表に無く、`email` のまま送られる（上の「本物のアダプタで確かめたこと」、「既知の問題」3。`setup-teams.md` 6 章にも記した） | 受け付けなければ、内容を含まない短い知らせが元の会話に出る |
| 法務・規約（実機ではなく文書の確認） | Slack API の利用規約が、会話の要約を GROWI のページとして残すことを制限するか | Slack API の利用規約は、組織の外に配布するアプリが API で得たデータを使い・保存するのに、導入する組織の明示の許可を求め、使い方を最小限にするよう求める（上の「実現性の確認の結果」4、umbrella の research.md の Risks & Mitigations） | 確認が済むまで、official proxy の導入ドキュメントには会話の要約を載せない |
| 実機で動かす前の準備（未確認の項目ではない） | 実機で使う GROWI を `pnpm run dev` だけで起動する場合は、先に `pnpm run dev:migrate` を流す（開発用 DB では `20261116150000` が未適用で、`keep` の行が残っていると proxy の設定の取り込みが全体ごと断られる） | protocol の `parseRelationSettings` は、知らない `commandName` の行が 1 つでもあると設定全体を断る。app の migration `20261116150000-remove-keep-channel-permissions` が `keep` の権限の行を消すので、これが流れている必要がある（app の research.md の Risks & Mitigations） | — |

## References

- Slack `chat.postEphemeral`: https://docs.slack.dev/reference/methods/chat.postEphemeral
- Mattermost API `POST /posts/ephemeral`: https://raw.githubusercontent.com/mattermost/mattermost/master/api/v4/source/posts.yaml
- Discord Create Message（EPHEMERAL は interaction への応答だけ）: https://docs.discord.com/developers/resources/message
- Teams targeted messages: https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/targeted-messages
- 本書の「実現性の確認の結果（2026-10-26）」（Slack・Mattermost・Teams の同じ調査の全体と、その出典）
- Slack agent_view: https://docs.slack.dev/changelog/2026/06/30/agent-messages-tab/ 、https://docs.slack.dev/ai/migrating-to-agent-messaging
- Slack の Marketplace の外のアプリの頻度の制限: https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps
- Slack API の利用規約: https://slack.com/terms-of-service/api
- Slack の深いリンク: https://docs.slack.dev/interactivity/deep-linking
