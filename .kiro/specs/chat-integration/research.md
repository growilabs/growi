# Research & Design Decisions — chat-integration

## Summary

- **Feature**: `chat-integration`
- **Discovery Scope**: New Feature（完全なスクラッチ開発。Gen 1 との後方互換は取らない）
- **調査日**: 2026-08-26。`brief.md` の調査（2026-08-25）を引き継ぎ、**実物のパッケージを取得して確認**した。

### Key Findings

1. **ブリーフが「Gen 2 で最も重要な設計判断」と書いていた「チャットサービスに依存しないメッセージ形式」は、Chat SDK が既に持っている。** 自前で定義する必要が無くなり、`@growi/chat` の位置づけが「メッセージ形式ライブラリ」から「GROWI ⇄ proxy の契約型と署名を置く小さな共有パッケージ」へ縮む。
2. **プラットフォームごとの能力差は、ブリーフの想定より大きい。** Teams と Mattermost は slash command を受けられず、Discord と Mattermost は modal を出せない。**mention をコマンド起動の主経路にする**ことで 4 サービス共通の 1 本の経路にまとめられる。
3. **未決 7-a は解決。Discord に外部からの穴は要らない。** 常駐プロセスなら Gateway だけで slash command もボタンも受けられる。閉域構成で穴が要るのは **Teams だけ**。
4. **未決 6-a は解決。** 暗号は **`node:crypto`** に任せる（決定 7）。**WebCrypto の Ed25519 `verify` は Node v24.17.0 でも workerd でも使えない**ことを実測した（研究ログ 8・9）ため `crypto.subtle` は使わない。`@noble/ed25519` / `jose` / `http-message-signatures` はいずれも不要。
5. **Cloudflare Workers は技術的には成立したが、採用しない**（研究ログ 9・決定 10）。成果物は **Docker image 1 つ**とし、official proxy も custom proxy も同じものを動かす。理由は費用ではなく、Workers では Discord の mention と Mattermost が使えず、2 つ目のビルドを保守し続けることになるため。
6. **自由な文章の依頼は、GROWI の AI Agent に `agent` コマンドで渡す**（2026-11-10 に調べた。研究ログ 11・12、決定 17〜22）。GROWI の AI Agent は利用者を `RequestContext` で受け取り、会話の id を外から指定できるので、紐付けた本人として呼べる。AI の答えは 10 秒に収まらないのが普通なので、受け付けてからあとで届ける。通知の書き留めと送り直しの仕組みは、答えをあとから送る処理にそのまま使え、違うのは「1 件を送る」部分だけである。proxy はイベントを受けた時点でスレッドの根元を捨てていたので、根元を platform 層から通す必要がある（proxy の research.md）。

---

## Research Log

### 1. Chat SDK の実物確認

- **Context**: ブリーフは npm registry のメタデータと同梱 docs から書かれていたが、その `node_modules` はこの worktree に無い。設計の土台なので実物で確認する必要があった。
- **Sources Consulted**: npm registry API、`npm pack` で取得した tarball（`chat@4.38.1`、`@chat-adapter/{slack,discord,teams,state-pg}@4.38.1`、`chat-adapter-mattermost@1.1.3`）の同梱 `docs/` と `dist/*.d.ts`
- **Findings**:
  - `chat` 4.38.1 / MIT / `node >= 20`。ブリーフの記述どおり。
  - **peer 依存 `ai` / `workflow` / `zod` は 3 つとも `optional: true`。** Vercel AI SDK や workflow ランタイムを引き込まずに使える。
  - `chat-adapter-mattermost` 1.1.3 の peer は `chat: "^4.29.0"` で、4.38.1 と両立する。
  - 公式アダプタは拡張面を `protected` で公開しており、fork せずに subclass で差し替えられる。ただし docs 自身が「まだ完全に安定とは見なしていない。マイナーリリースでシグネチャが変わりうる」と明記している。
- **Implications**: 依存として受け入れられる。ただしバージョンは完全固定し、Chat SDK に触れる範囲を 1 つの層に閉じ込める（設計決定 1・2）。

### 2. メッセージ表現 — 自前で定義する必要があるか

- **Context**: ブリーフ §3.3 は「Gen 2 で最も重要な設計判断は、チャットサービスに依存しないメッセージ形式をどう定義するか」「工数はここに最も集中する」としていた。
- **Sources Consulted**: `chat@4.38.1/docs/cards.mdx`、`docs/posting-messages.mdx`
- **Findings**:
  - `thread.post()` は 4 つの形式を受け付ける — プレーン文字列 / `{ markdown: string }` / `{ ast: <mdast> }` / Card。
  - Card は `Card` / `CardText` / `Section` / `Fields` / `Button` / `Actions` / `CardLink` / `LinkButton` という部品で書き、**SDK が Block Kit・Adaptive Cards・Discord embeds・Google Chat Cards へ変換する**。
  - `{ markdown }` は SDK 内部で mdast へ解析され、各アダプタがネイティブ形式へ落とす。
  - Card は JSX（`jsxImportSource: "chat"`）でも関数呼び出しでも書ける。
- **Implications**: **中立表現は既にある。** GROWI 本体が新しいメッセージ形式を定義する理由が消えた。設計決定 3 へ。

### 3. プラットフォームごとの能力差

- **Context**: 要件 1.2 / 5.6 / 6.5 が「このサービスではこの機能を使えない」を書き分けることを求めている。具体的な差を知らずには書けない。
- **Sources Consulted**: `docs/modals.mdx`、`docs/slash-commands.mdx`、`docs/platform-adapters.mdx`、`chat-adapter-mattermost@1.1.3/README.md` の Feature Support 表、`@chat-adapter/discord` README
- **Findings**:

  | 機能 | Slack | Discord | Teams | Mattermost |
  |---|:--:|:--:|:--:|:--:|
  | slash command | ○ | ○ | **×** | **×** |
  | mention の受信 | ○ | ○ | ○ | ○ |
  | modal（フォーム） | ○ | **×** | ○ | **×** |
  | ボタン等の操作 | ○ | ○ | ○ | **×**（ライフサイクル未完） |
  | Card | ○ | ○ | ○ | △（プレーンテキスト代替） |
  | メッセージ投稿・編集・削除 | ○ | ○ | ○ | ○ |
  | 本人にだけ見えるメッセージ | ○ | **×** | ○ | **△**（システム管理者の権限が要る） |
  | 本人への DM | ○ | ○ | ○ | ○ |
  | 履歴の取得（`fetchMessages`） | ○ | ○ | ○ | ○ |
  | 外部からの接続が要るか | 不要 | 不要 | **必要** | 不要 |

  - slash command は SDK が Slack / Discord / Telegram のみと明記。
  - modal は「Currently supported on Slack and Teams」と明記。
  - `fetchMessages(threadId, options)` は `Adapter` インタフェースの**必須メソッド**（`dist/types-*.d.ts`）。任意メソッドの `fetchChannelMessages` があればそちらが使われる。
  - **本人にだけ見えるメッセージ**: Discord のアダプタは `postEphemeral` を持たない。Discord 自体にも、メンションへの返事を本人にだけ見せる手段が無い（EPHEMERAL のフラグは interaction への応答にだけ使える。https://docs.discord.com/developers/resources/message ）。Mattermost の `POST /api/v4/posts/ephemeral` は `create_post_ephemeral` の権限を求め、これは今のところシステム管理者にしか無い（https://raw.githubusercontent.com/mattermost/mattermost/master/api/v4/source/posts.yaml ）。普通の bot では 403 になる。
  - **本人への DM**: 4 つのアダプタとも `openDM` を持つ。Slack は `im:write` の権限が要る。Teams は、利用者が一度 bot に呼びかけていないと DM を開けない。
- **Implications**: 4 サービス共通の入口は **mention だけ**。設計決定 4（コマンド起動を mention に寄せる）と設計決定 5（引数収集の切り替え）へ。本人に宛てた返事は、本人にだけ見えるメッセージを出せる場所ではそれを使い、出せなければ全サービスで使える本人への DM で届ける（要件 1.6〜1.13。届け方の判断と根拠は `chat-integration-proxy` の design.md「PrivateReplier — 本人宛ての返事の届け方」と research.md）。

### 4. 未決 7-a — Discord に外部からの穴は要るか

- **Context**: ブリーフの決定 7 が「Discord アダプタが公開エンドポイント無しでスラッシュコマンドとボタンを受けられるか」を未確認として残していた。閉域構成で開ける通信が変わる。
- **Sources Consulted**: `@chat-adapter/discord@4.38.1/README.md` の "Architecture: HTTP Interactions vs Gateway"
- **Findings**（原文）:
  > Receives slash commands and button clicks **when no Interactions Endpoint URL is configured** … For resident gateway-only apps, leave the Interactions Endpoint URL unset and start the Gateway listener without `webhookUrl` so interactions are processed directly.
  - Vercel の docs が案内する cron による接続維持は **serverless 向けの回避策**であり、常駐プロセスには当てはまらない。
- **Implications**: **Discord に穴は不要。** chat-integration proxy は常駐プロセスなので Gateway 一本で運用する。Slack も `@slack/socket-mode` 依存があり Socket Mode で穴が要らない。Mattermost は proxy から接続しに行く。**閉域構成で外部から通す必要があるのは Teams だけ**（要件 13.2 / 13.3）。

### 5. 未決 6-a — 署名を何で実装するか

- **Context**: ブリーフが `http-message-signatures`（総リリース 10 本）を「セキュリティ検証パスの依存として知った上で受け入れるか、正準化だけ自前で書くか」を明示的に決める必要がある、としていた。
- **Sources Consulted**: npm registry（実測 2026-08-26）、`node:crypto` の実行確認
- **Findings**:

  | パッケージ | 最新 | ライセンス | 総リリース | 型定義 | 依存 |
  |---|---|---|---|---|---|
  | `http-message-signatures` | 1.0.6 | ISC | 10 | あり | `structured-headers` |
  | `structured-headers` | 2.0.3 | MIT | 14 | **なし** | なし |
  | `jose` | 6.2.10 | MIT | 243 | あり | なし |

  - **`node:crypto` だけで Ed25519 の鍵生成・署名・検証・JWK 書き出しがすべてできる**ことを実行して確認した:
    ```
    generateKeyPairSync('ed25519') → sign(null, data, priv) / verify(null, data, pub, sig) === true
    publicKey.export({ format: 'jwk' }) → { crv: 'Ed25519', x: '...', kty: 'OKP' }
    ```
- **Implications**: 設計決定 7 へ。暗号は `node:crypto`、RFC 8941 の正準化は `structured-headers`、RFC 9421 の署名対象文字列の組み立てのみ自前。`jose` と `http-message-signatures` は採らない。

### 6. GROWI 本体側の実装（Gen 1）

- **Context**: 要件が Gen 1 の機能の作り直しなので、利用者から見える振る舞いの実体を押さえる必要がある。
- **Sources Consulted**: `apps/app/src/server/service/slack-command-handler/*`、`apps/app/src/server/service/global-notification/*`、`apps/app/src/server/models/user/index.js`、`apps/slackbot-proxy/src/**`
- **Findings**:
  - **通知に対話的な要素は無い。** `global-notification-slack.ts` は本文テキストと attachment テキストだけを組み立て、`generateAttachmentBody` は `// TODO: create attachment` のまま空文字を返す。
  - `keep` は「メッセージを選ぶ」のではなく **時間の範囲（`yyyy/MM/dd-HH:mm` の 2 つ）を入力して `conversations.history` をまとめて取得する**機能。private channel では `conversations.join` を試み、失敗したら取得できない旨を返す。
  - **チャット利用者と GROWI ユーザーの対応づけは既に明示的な紐付け**。`User.slackMemberId`（`unique: true, sparse: true`）を個人設定（`Me/BasicInfoSettings.tsx`）で利用者が手入力する。本人確認が無く、他人の ID を先に貼ると本人の紐付けを塞げる。
  - `/growi search` の権限適用は**参照にならない**。`searchKeyword(keywords, null, {}, options)` の 4 引数呼び出しに対し定義は `(keyword, nqName, user, userGroups, searchOpts)` の 5 引数で、引数がずれている。
- **Implications**: 通知は markdown 文字列で足りる（設計決定 3 を支える）。紐付けは新概念ではなく既存の粗さを直す作業（要件 7）。検索の権限適用は要件 3.6 / 3.7 で新たに定めた。

### 7. リポジトリ側の前提

- **Sources Consulted**: `apps/*/package.json`、`.kiro/steering/tech.md`、`apps/app/prisma/`
- **Findings**:
  - **Ts.ED は 8.5.0 が現行**。`apps/pdf-converter` と `apps/growi-vault-manager` が `=8.5.0` で採用している。6.43.0 に取り残されているのは Gen 1 だけ。
  - **Prisma 6.19.2 が既にリポジトリにある**（`apps/app/prisma/`）。
  - `apps/app` のサーバは **Node v24 の型剥がし（strip-only）** で動き、`tsconfig.json` が `erasableSyntaxOnly: true` を設定している（`enum` / パラメータプロパティ / namespace はリポジトリ全体で禁止）。
- **Implications**: Ts.ED 8.5.0 が現行版であり、Gen 1 の 6.43 固定は Ts.ED 自体の問題ではない。**ただし決定 8 は Hono を選び、兄弟アプリには揃えない** — Chat SDK の webhook ハンドラが Web 標準の `Request` / `Response` を取るため、Express だと橋渡しのコードが要るのが理由。**JSX は「剥がすだけ」では実行できないので、apps/app のサーバコードで Chat SDK の Card を書くには実行方式そのものを変える必要がある** — 設計決定 3 の技術的な裏付けになる。

### 8. Node の WebCrypto は Ed25519 の検証が壊れている（2026-08-26 実測）

- **Context**: 署名を「Node と Cloudflare Workers の両方で動く 1 本のコード」で書けるかを確かめた。
- **Findings**: Node v24.17.0 で、`crypto.subtle.sign` は正しい 64 バイトの署名を返す（`node:crypto` の `verify` に通すと true）が、
  **`crypto.subtle.verify` は正しい署名に対して `false` を返す**。ArrayBuffer / Uint8Array / Buffer のどの形で渡しても、
  公開鍵を raw で入れ直しても false。`generateKey` / `sign` / `exportKey` / `digest` は正常で、**壊れているのは `verify` だけ**。
- **Implications**: **`crypto.subtle` を署名の検証に使わない**根拠。決定 7 が使うのは `node:crypto` の `sign` / `verify` であり `crypto.subtle` ではない。
  一時は実行環境の両立のために `@noble/ed25519` を選んだが、決定 10 で Cloudflare Workers を採らないことになり `node:crypto` へ戻した（研究ログ 10）。

### 9. Cloudflare Workers 技術検証（2026-08-27 実施）

- **Context**: 「official proxy は Cloudflare Workers、custom proxy は Docker image」という運用像が出た。採用可否を決める前に、技術的に成立するかを確かめた。
- **方法**: scratchpad に検証用プロジェクトを作り、実パッケージを入れて `wrangler 4.127.0` でビルド（`--dry-run`）と実行（`wrangler dev` = workerd）を行った。`compatibility_flags = ["nodejs_compat"]`、`compatibility_date = 2026-08-01`。

#### ビルド結果 — 全部通った

| 対象 | gzip |
|---|---|
| `chat` core | 110 KiB |
| `@chat-adapter/slack` | 216 KiB |
| `@chat-adapter/discord` | 809 KiB |
| `@chat-adapter/teams` | 737 KiB |
| `chat-adapter-mattermost` | 110 KiB |
| `@chat-adapter/state-pg` | 136 KiB |
| Hono + `@noble/ed25519` | 21 KiB |
| **4 アダプタ + core + Hono + noble の全部入り** | **1612 KiB** |

Workers の上限（無料 3 MiB / 有料 10 MiB）に収まる。**事前の予想は外れた** — `@chat-adapter/discord` は `discord.js` を静的に import しているのでここで落ちると見ていたが、ビルドは通った（`discord.js` への legacy module import という非推奨警告のみ）。

#### 実行結果（workerd 上）

| 項目 | 結果 |
|---|---|
| `chat` core の読み込み | ○ |
| 4 アダプタすべての構築 | ○ |
| `bot.webhooks` に 4 種のハンドラが関数として存在 | ○ |
| **Discord + Teams**: `initialize()` → webhook 実行 | ○ **未署名リクエストを 401 で拒否**（＝署名検証が workerd 上で実際に走っている） |
| **Slack**: `initialize()` | **✗ → パッチ後 ○**（下記） |
| `@noble/ed25519` の署名・検証 | ○（64 バイト、`verify` が true） |
| WebCrypto の Ed25519 `verify` | **✗ workerd でも失敗**（`OperationError: Invalid Ed25519 signature length 5`。`sign` は正しく 64 バイトを返す） |
| `crypto.subtle.digest('SHA-512')` | ○ |
| `@chat-adapter/state-pg` の TCP 到達 | 到達する（PG でないポートへ繋いで `Connection terminated unexpectedly`）。**実 PostgreSQL への接続は未検証** |

#### 唯一の障壁は Slack。ただしパッチは不要だった（2026-08-27 追試）

最初の検証では Slack だけが動かず、原因は依存の 3 段先にあった。

```
@chat-adapter/slack → @slack/web-api 7.19.0 → axios → lib/adapters/fetch.js:21
                                                        cache: 'default'
```

workerd はこの cache mode を受け付けず `Unsupported cache mode: default` を投げる。`@slack/web-api` はこれをネットワーク障害と見なして
再試行を繰り返すため、**エラーで落ちるのではなく応答が返らなくなる**（150 秒待って打ち切った）。

**追試の結果、axios へのパッチは不要と分かった。** 順に 3 つの壁があり、すべて**公式に用意された差し替え口だけ**で越えられる。

| 壁 | 版 | 症状 | 越え方 |
|---|---|---|---|
| 1 | `@slack/web-api` 7.19.0 | axios の `cache: 'default'` を workerd が拒否 | **8.1.0 へ上げる**（axios 依存が消えている） |
| 2 | 8.1.0 | `Illegal invocation`（`fetch` を `this` から切り離して呼んでいる） | `fetch` を束ねて渡す |
| 3 | 8.1.0 | `Invalid redirect value` | 同じラッパで `redirect: 'follow'` に正規化する |

差し替え口は 2 段とも公開されている — `@slack/web-api` 8.x の **`fetch?: FetchFunction`**、`@chat-adapter/slack` の
**`webClientOptions?: Omit<WebClientOptions, "slackApiUrl">`**。したがって設定はこれだけで済む:

```typescript
createSlackAdapter({
  botToken, signingSecret,
  webClientOptions: {
    fetch: (input, init = {}) => {
      const { cache, redirect, ...rest } = init;   // workerd が受け付けない指定を落とす
      return globalThis.fetch(input, { ...rest, redirect: 'follow' });
    },
  },
});
```

**この構成で Slack が完全に動いた** — `initialize()` 成功、未署名 webhook を 401 で拒否、`auth.test()` が Slack から
`invalid_auth`（偽トークンに対する正しい応答）を返した。**リクエストが Slack のサーバまで往復している。**

**ただし `@chat-adapter/slack@4.38.1` は `@slack/web-api: "^7.18.0"` を要求している**ので、8.1.0 を使うには
`pnpm.overrides` が要る。Chat SDK 側が 8.x に追随すれば不要になる（`@slack/web-api` 8.0.0 は 2026-07-14、8.1.0 は 2026-08-27 公開）。

#### この検証が確定させたこと

- **`crypto.subtle` を署名の検証に使えないことが確定した。** WebCrypto の Ed25519 `verify` は **Node v24.17.0 と workerd の両方で使えない**（症状は違う — Node は正しい署名に `false` を返し、workerd は `OperationError` を投げる）。当時はこれを根拠に `@noble/ed25519` を採ったが、決定 10 で Workers を採らないことになり `node:crypto` に戻した（研究ログ 10・決定 7）。
- **決定 9（`runtime/` の線引き）に実利がある。** Workers 上で動く見込みが立った以上、頭脳が Node 固有に触れない状態を保つ価値は仮定ではなくなった。
- **bundle サイズは論点にならない。**

#### 検証の結末

**技術的には成立する見込みが立ったが、採用しないことにした（決定 10）。** 失うもの（Discord の mention、Mattermost、2 つ目のビルドの保守、`@slack/web-api` の override）が、得るもの（コールドスタート無し・アイドルゼロ）を上回ると判断した。以下の未確認項目は、その判断により**追う必要が無くなった**。

#### 残った未確認（追わない）

- **実 PostgreSQL への接続**（Hyperdrive 経由 / 直接）。ローカルの workerd では TCP に到達することまで確認したが、本番 Workers の外向き TCP は制約が異なる
- **Mattermost の起動時接続**。`initialize()` が `/users/me` を叩くため、実サーバが無いと確かめられない。ただし official proxy に Mattermost は来ない想定なので、Workers 側では論点にならない
- **Teams の実際の送信**。`initialize()` と webhook の署名検証は通ったが、外向きの API 呼び出しは検証できていない。
  **Teams アダプタは `@microsoft/teams.*` 経由で axios をまだ引いている**ので、送信時に壁 1 と同じ問題に当たる可能性がある。
  `@slack/web-api` のような fetch の差し替え口が `@microsoft/teams.*` にあるかは未確認
- **`@slack/web-api` を 8.1.0 に上げることの副作用**。semver のメジャー更新なので、`@chat-adapter/slack` が
  7.x 前提で使っている API が変わっていないかを確かめる必要がある（今回の検証で触れたのは `auth.test` と webhook 経路だけ）
- **本番 Workers での実行**（ローカルの workerd で確認したところまで）

### 10. Ed25519 の署名・検証の速度（2026-08-27 実測）

- **Context**: 決定 10 で Workers を採らないことになり、`@noble/ed25519` を採る理由（実行環境の両立）が消えた。`node:crypto` に戻すかを判断するため実測した。
- **方法**: Node v24.17.0、256 バイトのメッセージ、各 2000 回。
- **Findings**:

  | | 1 回あたり | 毎秒 |
  |---|---|---|
  | `node:crypto` verify | **0.075 ms** | 13,368 回 |
  | `@noble/ed25519` verify | 1.115 ms | 897 回 |
  | `node:crypto` sign | **0.025 ms** | 40,505 回 |
  | `@noble/ed25519` sign | 0.306 ms | 3,266 回 |

- **Implications**: **検証で 15 倍、署名で 12 倍の差**。署名検証は proxy と GROWI の全リクエストが通る経路なので、この差はそのまま 1 コアあたりの処理能力の上限になる。
  `@noble/ed25519` は純粋な JavaScript 実装、`node:crypto` は OpenSSL を呼ぶ。実行環境の両立が要らなくなった以上、標準ライブラリを使わない理由が無い。決定 7 を `node:crypto` に戻した。

---

### 11. `agent` を足す前の、コマンドと通知の経路（2026-11-10）

- **Context**: `agent` の依頼を受け付け、AI の答えをあとから届けるために、今の経路のどこを使い、どこが足りないかを調べた（コードは `feat/slackbot-proxy-gen2` の `778c0d0b0a`）。proxy と app のそれぞれの調査は、proxy の research.md「`agent`: コマンドの流れと、スレッドの根元」と、app の research.md の「Research Log — `agent` の実行と、答えをあとから送る仕組み」にある。
- **Findings**:
  - コマンドは、proxy が解釈して GROWI へ署名つきで送り、GROWI が 10 秒以内に応答する一往復である。GROWI があとからコマンドの答えを送る口は無い。GROWI から proxy への口は、通知・設定の送信・鍵の登録などで、すべて同じ署名を使う
  - proxy の `PrivateReplier` は、`origin.installationId` があれば、イベントの処理の外でも投稿できる。足りないのは、あとまで残る宛先と、スレッドの根元である
  - app の通知は「書き留める → 定期処理が取って送る → 失敗したら間隔を空けて送り直す」の 2 段である。送り手（`drain`）は、誰から何度呼ばれても安全に作られている
  - GROWI の AI Agent（`features/mastra` の `growiAgent`）の道具は読み取りの 2 つだけで、どちらも依頼した利用者の閲覧権限で動く。管理者が AI を有効にし言語モデルを設定して初めて使える。サーバ側から呼ぶ公開の関数は無く、suggest-path の `agent.generate` が前例である。時間の上限は無く、最大 10 手まで回る
- **Implications**: 決定 18（受け付けてからあとで届ける。書き留めを種類つきに広げる）

### 12. protocol: コマンドの語彙と、GROWI から proxy への口（2026-11-10）

- **Sources Consulted**: `packages/chat/src/commands/command-names.ts`、`contract/command.ts`、`contract/notification.ts`、`contract/settings.ts`、`contract/common.ts`、`endpoints/op-names.ts`、`permission/channel-permission.ts`、`signature/*`
- **Findings**（調べた時点のコード）:
  - コマンドは `COMMAND_NAMES` と `COMMAND_TRAITS: Record<CommandName, CommandTraits>`（`writes`・`targeting`）で宣言する。性質の無いコマンドはコンパイルできない
  - 応答の種類（`RESPONSE_KINDS`）に「受け付けた。答えはあとで送る」が無い。エラーの符号に「AI が使えない」「前の依頼を処理中」が無い
  - 口は `OP_NAMES` と `OP_ENDPOINTS`（向き・パス・本文の型）の表で宣言する。proxy の受け口の表（`INBOUND_OP_BY_PATH`）と GROWI の `pathForOp` は、この表から導かれる。向きが `growi-to-proxy` の行を足せば、署名の検査と経路は追加の配線なしで働く
  - 署名は `@method`・`content-type`・`content-digest` に掛かり、本文の `op` が口を縛る（`acceptEnvelope`。決定 11）。再送の検査は nonce と `requestId` の 2 段
  - 権限の判定は純粋関数 `judge(settings, commandName, channel)`。設定の行が無いと、書き込みを伴うコマンドは `no-settings` で断られる
  - `ChannelRef` に「DM である」ことを表す欄が無い。`allowedChannels` が `'all'` なら DM も通る（proxy の research.md の決定 P16）。一覧で絞った設定では、DM は決して一致しない
  - GROWI が受け取る利用者の情報は `ChatAccountRef { platform; accountId; displayName }` だけ。スレッドを表す欄は、コマンドの依頼に無い
- **Implications**: 口は 2 つ足す（答えを送る口、会話を求める口）。どちらも通知と同じ向き・同じ署名（決定 21）。DM の権限には、`ChannelRef` と設定の両方に欄が要る（決定 22）

## Architecture Pattern Evaluation

| 案 | 内容 | 強み | 弱み・リスク | 判断 |
|---|---|---|---|---|
| A. GROWI 本体が Card を組み立てる | apps/app が `chat` を依存に持ち、Card を作って proxy へ渡す | 表現力が最大。proxy は素通しでよい | apps/app が Chat SDK のリリース頻度（約 8 か月で 54 本）を直接受ける。**JSX は Node の型剥がしで実行できず、apps/app の実行方式を変えることになる** | **不採用** |
| B. GROWI は markdown と構造化データだけを送る | proxy が Chat SDK に触れる唯一の場所。整形は proxy が持つ | Chat SDK の影響が 1 アプリに閉じる。apps/app の依存も実行方式も変わらない。決定 3「検索結果の整形は proxy が行う」と整合 | GROWI 側から凝った見た目を作れない。ただし Gen 1 の通知に対話的要素は無く、必要が無い | **採用** |
| C. 中立表現を自前で定義する（ブリーフの当初案） | `@growi/chat` が独自のメッセージ形式を持ち、proxy が各サービスへ変換 | 特定 SDK に縛られない | **Chat SDK が既に持っているものを作り直すことになる。** 4 サービス分の変換を自前で保守する | **不採用** |

---

## Design Decisions

### 決定 1: Chat SDK 4.38.1 を採用し、バージョンを完全固定する

- **Context**: 各チャットサービスとのやり取り（OAuth、webhook の検証、ネイティブ形式への変換、分散ロック）を自前で書くか、既製に任せるか。
- **Alternatives Considered**: 自前実装 / Matterbridge（Go の別プロセス）/ Botkit（停止）/ Bot Framework SDK（アーカイブ済み）
- **Selected Approach**: `chat@4.38.1` + `@chat-adapter/{slack,discord,teams}@4.38.1` + `chat-adapter-mattermost@1.1.3`。すべて `=` で完全固定する（リポジトリが `@tsed/*` で既に採っている方式）。
- **Rationale**: 4 サービスのうち 3 つが公式アダプタ。peer 依存はすべて任意で、AI SDK や workflow ランタイムを引き込まない。
- **Trade-offs**: リリース頻度が高く、`protected` の拡張面は「まだ安定と見なしていない」と明記されている。→ 決定 2 で緩和する。
- **Follow-up**: アダプタの能力表（研究ログ 3）は SDK の更新で変わりうる。更新時に必ず突き合わせる（Revalidation Trigger）。

### 決定 2: Chat SDK に触れてよいのは proxy の platform 層だけとする

- **Context**: 決定 1 のリリース頻度リスクを、どこかに閉じ込める必要がある。
- **Selected Approach**: `chat` と `@chat-adapter/*` を `import` してよいのは `apps/chat-integration-proxy/src/platform/**` だけとし、他の層は platform 層が公開する型と関数だけを使う。lint で機械的に守る。
- **Rationale**: SDK の破壊的変更の影響範囲が 1 ディレクトリに収まり、アップグレードの検証範囲が読める。
- **Trade-offs**: 薄い変換層を 1 枚挟むぶん、記述が増える。

### 決定 3: GROWI 本体は Chat SDK に依存しない

- **Context**: ブリーフは `@growi/chat` を「Block Kit 表面を置き換える中立メッセージ形式」として構想し、そこに工数が最も集中すると見ていた。
- **Alternatives Considered**: 上の Architecture Pattern Evaluation の A / B / C
- **Selected Approach**: GROWI 本体が proxy へ渡すのは 2 種類だけ — **通知や案内は markdown 文字列**、**検索結果などは構造化データ**。Card・modal・ボタンの組み立ては proxy が全部持つ。
- **Rationale**:
  1. ブリーフ §3.1 のレイヤ分割そのもの。
  2. 決定 1 のリスク緩和（決定 2）が GROWI 本体にも効く。
  3. 決定 3（ブリーフ）が既に「検索結果の整形は proxy が行う」と決めている。
  4. Gen 1 の通知に対話的な要素は無い（研究ログ 6）ので、markdown で表現力は足りる。
  5. **技術的な裏付け**: apps/app のサーバは Node の型剥がしで動いており、JSX は剥がすだけでは実行できない（研究ログ 7）。
- **Trade-offs**: GROWI 側から凝った見た目を指定できない。将来必要になったら、markdown の代わりに mdast AST を送る余地は残る（`thread.post({ ast })` が受け付ける）。
- **結果として**: `@growi/chat` は**メッセージ形式ライブラリではなく、GROWI ⇄ proxy の契約型と署名を置く小さな共有パッケージ**になる。ブリーフの「工数はここに最も集中する」という見立ては覆る。

### 決定 4: コマンドの起動は mention を主経路とし、slash command は対応サービスでの追加入口に留める

- **Context**: Teams と Mattermost は slash command を受けられない（研究ログ 3）。要件 3 / 4 / 5 / 14 のコマンドをどう起動するか。
- **Alternatives Considered**:
  1. slash command を主とし、Teams / Mattermost は通知専用にする → 要件 1.1 を満たせない
  2. Mattermost アダプタを fork して slash command を実装する → 保守を丸ごと引き受けることになる（未決 M が確定的な作業に変わる）
  3. mention を主経路にする
- **Selected Approach**: 3。`@growi search foo` の形を 4 サービス共通の入口とし、Slack と Discord では `/growi search foo` も同じ処理へ流す。両者を 1 つの内部表現へ正規化する。
- **Rationale**: 4 サービスすべてが mention の受信に対応している唯一の入口。コマンド解釈の経路が 1 本になり、分岐が減る。**Mattermost アダプタに必要な機能が「投稿・mention・本人への DM」だけになり、いずれも対応済み（○）なので fork が不要になる。** 本人にだけ見えるメッセージはシステム管理者の権限が要る（△）が、出せなければ本人への DM で届けるので、無くても機能は欠けない。
- **Trade-offs**: slash command のような入力補完が既定では効かない。対応サービスでは slash command も登録するので、そこでは従来どおり。

### 決定 5: 引数の収集はプラットフォームの能力に応じて切り替える

- **Context**: modal は Slack と Teams でしか出せない（研究ログ 3）。要件 4.1（パスと本文の入力）、5.1（取り込む範囲の指定）、8.2（GROWI の選択）が該当する。
- **Selected Approach**: 「必要な情報を集める」を 1 つの仕組みに抽象化し、能力表を見て手段を選ぶ。modal が使えるなら modal、使えないならコマンド行の引数を読み、足りない分を本人に宛てた返事（本人にだけ見えるメッセージ、出せなければ本人への DM）で聞き返す。DM で聞き返したときは、DM での答えも元の依頼の引数として受け付ける（要件 1.16）。
- **Rationale**: 3 つの要件が「利用者から必要な値を集める」という同じ問題の変種。1 か所にまとめれば、対応サービスが増えたときも能力表への 1 行追加で済む。
- **Trade-offs**: modal が使えないサービスでは往復が増える。
- **Follow-up**: 能力表は**データとして 1 か所に宣言し、各所で `if (platform === 'mattermost')` と書かない**（`.claude/rules/coding-style.md` の「モード名で分岐しない」）。

### 決定 6: PostgreSQL を Prisma で扱い、Chat SDK の state は公式の `state-pg` に任せる

- **Context**: ブリーフの決定 1 で PostgreSQL は確定済み。ORM とスキーマ管理をどうするか。
- **Selected Approach**: proxy 自身のテーブル（関係管理・鍵・nonce）は **Prisma 6.19.2**（リポジトリに既にある）。Chat SDK が要求する state（購読・分散ロック・重複排除）は `@chat-adapter/state-pg` が自分のテーブルを持つ。同じ PostgreSQL インスタンスを共有し、スキーマを分ける。
- **Rationale**: モノレポに 2 つ目の ORM を持ち込まない。state は公式実装に任せて自前保守を負わない。
- **Trade-offs**: Prisma と `pg`（state-pg 経由）の 2 つの接続経路がぶら下がる。接続数の上限設定で見る必要がある。
- **Redis は採らない**: ブリーフの決定 7 で「接続の所在管理が不要」が確定したため、`state-pg` 一本で足りる見込み。

### 決定 7: 署名は `node:crypto` + `structured-headers`。RFC 9421 の署名対象文字列の組み立てのみ自前で書く

- **Context**: 未決 6-a。
- **Alternatives Considered**:
  1. `http-message-signatures`（1.0.6 / ISC / 総リリース 10）をそのまま使う
  2. `structured-headers` + `node:crypto` で、署名対象文字列の組み立てだけ自前
  3. `structured-headers` + `@noble/ed25519` で、署名対象文字列の組み立てだけ自前
  4. RFC 8941 の解析まで含めて全部自前
- **Selected Approach**: 2（一度 3 へ変えたが、決定 10 で Workers を採らないことが決まったため 2 に戻した）
- **Rationale**:
  - **暗号は 1 行も自前で書かない。** `node:crypto` が Ed25519 の署名・検証・JWK 書き出しを標準で持つことを実測で確認した（研究ログ 5）。
  - **`@noble/ed25519` を一度採ったが戻した。** 採った理由は Cloudflare Workers との両立だけであり、決定 10 でその前提が消えた。
    加えて**毎リクエストの検証速度が 15 倍違う**（実測、研究ログ 10）。署名検証は全リクエストが通る経路なので、この差はそのまま処理能力の上限になる。
  - **ただし `crypto.subtle`（WebCrypto）は使わない。** Node v24.17.0 の WebCrypto は Ed25519 の検証が壊れている（研究ログ 8）。
    使うのは `node:crypto` の `sign` / `verify` / `createPublicKey`。ハッシュだけは `crypto.subtle.digest('SHA-512')` でも `node:crypto` でもよい。
  - 自前で書くのは RFC 9421 の署名対象文字列（`@method` / `content-type` / `content-digest` / `@signature-params` を規定の順で連結する）だけで、**決まった手順の文字列組み立て**にすぎず、RFC 9421 が公開しているテストベクタで検証できる。
  - **セキュリティの検証経路に総リリース 10 本の依存を置かない**というブリーフの懸念にそのまま答える。
  - `jose` は不要（243 リリースで成熟しているが、JWS / JWE / JWT を使わないため）。
  - `Content-Digest` の SHA-512 は `node:crypto` の `createHash` を使う。
- **Trade-offs**: `structured-headers` に型定義が無いので、薄い型付きラッパを 1 つ書く。
- **Follow-up**: 署名の生成と検証は `@growi/chat` に置き、GROWI 側と proxy 側が**同じコードを使う**。片方だけ直して食い違うことが起きない。

### 決定 8: proxy は Hono で作り、DI コンテナは使わない

- **Context**: スクラッチなので自由に選べる。ブリーフは Gen 1 の Ts.ED 6.43 固定を技術的負債として挙げていた。
- **Alternatives Considered**: Ts.ED 8.5.0 + Express（兄弟アプリに揃う）/ Hono / Fastify
- **Selected Approach**: **Hono `^4.13.5`**（MIT・依存ゼロ）。**DI コンテナは入れず**、`composition-root.ts` で明示的に組み立てる。
- **Rationale**:
  1. **Chat SDK の webhook ハンドラは Web 標準の `(request: Request) => Promise<Response>`。** Hono はこれをそのまま扱えるので、
     Express で必要だった橋渡しのコード（`web-request-bridge.ts`）が丸ごと要らなくなる。
  2. **依存ゼロで軽い。** Hono 自体が Node 上で問題なく動き、Express + Ts.ED より持ち込む依存が少ない。
  3. **DI コンテナを入れない理由**: デコレータによる DI は `emitDecoratorMetadata` を要求し、リポジトリが `erasableSyntaxOnly: true` で
     進めている方向と逆になる。加えて `.claude/rules/coding-style.md` の「Executors Take Their Work-Set as Input」は実質的に手動の組み立てを勧めている。
     この規模なら `composition-root.ts` 1 枚で足り、テストからも同じ形で組める。
- **Trade-offs**: `apps/pdf-converter` / `apps/growi-vault-manager` とは違う HTTP 層になる。
  **揃えることより、Chat SDK との噛み合わせ（橋渡しコードが要らない）を優先する。** 決定 10 で Workers を採らないことになった後も、この理由は変わらない。

### 決定 9: 設定は `runtime/` が組み立て、頭脳へ引数で渡す

- **Context**: もともとは Cloudflare Workers との両立のために「`runtime/` 以外は `node:*` を import しない」という広い制約として置いた。
  決定 10 でその前提が消えたため、**残す価値のある部分だけに絞る**。
- **Selected Approach**: `node:*` の全面禁止はやめる（Docker 一本なら意味が無い）。残すのは 1 点だけ —
  **`process.env` を読んでよいのは `src/runtime/config.ts` だけ**とし、他の層は組み立て済みの設定オブジェクトを引数で受け取る。lint で強制する。
- **Rationale**:
  - **移植性と無関係に元が取れる。** `process.env` を直接読まないコードは、テストで環境変数を書き換えずに済む。
    設定オブジェクトを渡すだけでテストが書ける。
  - `.claude/rules/coding-style.md` の「Executors Take Their Work-Set as Input」と同じ形。
  - 前例がある。`routes/` 配下でトップレベルの初期化呼び出しを禁じる `route-top-level-guard` が既に `pnpm run lint` で回っている。
- **Trade-offs**: ほぼ無い。`runtime/` ディレクトリは残るが、担うのは設定の組み立て・プロセス起動・アダプタ集合の組み立てで、
  「Node 固有を隔離する殻」という位置づけではなくなる。

### 決定 10: official proxy も custom proxy も同じ Docker image を動かす

- **Context**: 「official proxy は Cloudflare Workers、custom proxy は Docker image」という案を技術検証した（研究ログ 9）。
  技術的には成立する見込みが立ったが、**採用しない**と決めた。
- **Selected Approach**: **成果物は Docker image 1 つ。** official proxy も custom proxy も同じものを動かし、置き場所だけが違う。
- **Rationale**: Workers が買うのは「コールドスタート無し」と「アイドル完全ゼロ」。**失うものの方が大きい。**
  - Workers 向けの **2 つ目のビルドを保守し続けることになる**
  - **Discord で mention を受け取れない**（HTTP Interactions のみになるため）。決定 4 が official proxy でだけ成立しなくなる
  - **Mattermost を official proxy で使えない**（常時接続が要る）
  - `@slack/web-api` の `pnpm.overrides` と fetch ラッパが要る（研究ログ 9）
  - Teams の実送信、本番 Workers での PostgreSQL 接続がいずれも未検証のまま
- **この決定が閉じるもの**:
  - **決定 4（mention を主経路）が無条件に成立する。** 常駐プロセスなら Discord も Gateway で mention を受けられる
  - **プラットフォーム能力表に「デプロイ先」の軸を足さずに済む**
  - `@slack/web-api` は Chat SDK が要求する 7.x のままでよい。override も fetch ラッパも要らない
  - PostgreSQL は Hyperdrive を検討せず、素直に接続すればよい
  - 決定 7 が `node:crypto` に戻せる（15 倍速い）
- **Trade-offs**: official proxy はアイドル時もインスタンスを保つか、コールドスタートを受け入れるかの選択になる。
  ただし Slack の Socket Mode と Discord の Gateway、Mattermost の WebSocket を張る以上、**そもそも常駐が要る**ので、
  アイドルをゼロにする選択肢は元から無かった。

---

### 決定 11: 署名の材料は「両側がデータとして同じ値を持つもの」だけにし、口の区別は本体の `op` で行う

- **Context**: 敵対的レビューで、署名対象に入れていた `@target-uri` がリバースプロキシの内側で一致しないと指摘された。
  同じ欠陥に**この設計は 3 回当たっている**。
- **Alternatives Considered**:
  1. `@target-uri` を保つ。両側が保存した相手の URL から組み立てる
  2. `@target-uri` を `@path` に替える
  3. 宛先もパスも署名対象から外し、**どの口を叩いたかを本体の `op` に載せる**（読み取りの口も POST にする）
- **Selected Approach**: 3
- **Rationale**:
  - **判定の基準は「送る側と受ける側が、データとして同じ値を持っているか」である。**
    HTTP の層から取り出す値は途中の機器が書き換えるので、この条件を満たさない。
  - 1 は成立しない。送る側は自分が保存した相手の URL、受ける側は自分の設定値や `Host` ヘッダで、**出どころが違う**。
    これは `pairingChallengePayload` から `proxyUri` を外したのと**同じ理由**である（決定の再演）。
  - 2 も成立しない。nginx の `proxy_pass http://app:3000/;`（末尾スラッシュ）は location の前置きを削るので、
    **前置きを付けて公開している構成で全リクエストが落ちる**。しかも読み取りの 3 つの口では `@path` が唯一の縛りだった。
  - 3 なら `op` は両側がデータとして持つ値で、途中の機器の設定に左右されない。本体は `content-digest` で覆われるので書き換えられない。
  - 守りの分担: **別の口への流用 → `op` の突き合わせ / 別の相手への流用 → 鍵が関係ごと / 同じ口への再送 → `nonce`**。
  - 副産物として、**覆う一覧が本体の有無で 2 つに分かれる問題が消える**。GET には `Content-Type` が無く、
    RFC 9421 は署名対象に挙げた項目がリクエストに無いと組み立てそのものを失敗させるため、
    読み取りの口をそのままにすると署名できなかった。
- **Trade-offs**: 能力の一覧・接続の状態・チャンネルの一覧という**読み取りだけの 3 つの口が POST になる**。
  機械同士の署名付きのやり取りなので、この不格好さは受け入れる。
- **Follow-up**: 口の一覧（`op` ↔ パス ↔ 向き）は `chat-integration-protocol` が持ち、proxy と app は自分の側だけを合わせる。

### 決定 12: 所有確認（⑤）は回数の上限だけで守り、答えた内容を覚えない

- **Context**: ⑤ は鍵がまだ無い時点の口なので署名で守れない。当初は「同じ問いには同じ答え、違う問いには 410」としていた。
- **Alternatives Considered**:
  1. 1 つの保留につき 1 回だけ答える
  2. 答えた `challenge` と署名を記録し、同じ問いには同じ答え、違う問いには 410
  3. 記録できる問いの数に上限（5 件など）を置く
  4. **保留が生きている間はどの問いにも答え、回数の上限（速度制限）だけを置く**
- **Selected Approach**: 4
- **Rationale**:
  - 1 は**正常系を塞ぐ**。proxy の ④ には応答の待ち時間の上限があるので、GROWI が重いと
    「GROWI は答えて印を付け、proxy は受け取れない」が起き、やり直しても通らない。
  - 2 と 3 は**外から潰される**。⑤ は誰でも叩ける口なので、登録コードを盗み見た第三者が
    本物の proxy より先に自分の `challenge` で叩くと、本物の ④ が断られる。
    **3 は攻撃の手数がその数になるだけ**で、性質は 2 と同じである。
  - 4 が安全なのは、**用途を示す接頭辞**（`growi-chat-pairing-challenge:v1:`）を付けた文字列が
    RFC 9421 の署名対象としては絶対に現れないからである。署名を何本集めても本番のリクエストには使えず、
    Ed25519 は署名を集めても秘密鍵が出る方式ではない。
  - あわせて、**`OwnershipChallenge` には送り主を示す値が入っていない**ため、
    「送信先の proxy や申告した `keyId` と突き合わせる」形の確認は書いても実装できないと分かった。
    守りとして数えると、**実際より安全に見える**。
- **Trade-offs**: 保留 1 件あたり 1 分 30 回という上限を持つ必要がある。
- **Follow-up**: `chat_pending_pairings` は `answeredChallenge` / `answeredSignature` を持たず、`answerCount` と窓の開始時刻を持つ。

### 決定 13: `allowList` は 3 つの条件をまとめて外し、証明書の根拠も指定できるようにする

- **Context**: 申告された URL の判定を「https のみ・既定ポートのみ・私的アドレス帯でない」としていた。
- **Alternatives Considered**:
  1. `allowList` は私的アドレス帯の条件だけを外す
  2. **`allowList` は 3 つとも外し、証明書の根拠も指定できるようにする**
- **Selected Approach**: 2
- **Rationale**:
  - 1 だと、閉域の GROWI がふつうに使う `http://growi.internal:3000` が scheme とポートで断られ、
    **要件 13 の構成でペアリングが 1 度も成立しない**。
  - そのとき運用者に見えるのは `ownership-unverified` だけなので、原因に辿り着けないまま
    **証明書の検証を切るなどの、この検証を丸ごと無効にする回避**へ向かう。
    厳しすぎる条件は、守るどころか**守りを外す方向へ人を押す**。
  - 照合するのは **URI に書かれたホスト名**であって引き終わったアドレスではない。
    アドレスで照合すると、名前の引き先が変わっただけで許可が別のホストへ移る。
  - あわせて、判定を**ペアリングのときだけでなく毎リクエストに掛ける**と決めた。
    1 回だけだと、④ で公開アドレスを申告して通したあと名前の引き先を閉域内へ付け替えるだけで、
    **この検証が防ごうとしたものがそのまま成立する**。
- **Trade-offs**: 運用者が `allowList` に書いた宛先については、条件が 3 つとも外れる。明示した宛先に限るので受け入れる。
- **Follow-up**: 判定を毎回掛けるのは `chat-integration-proxy` の `relation/growi-uri-resolver.ts`。

### 決定 14: チャンネル id は、契約の上ではサービスが表示するままの形、proxy の中では Chat SDK の形にし、2 つを型で分ける

- **Context**: 同じチャンネルの id に 2 つの形がある。チャットサービス自身が表示する id（Slack の `C0CBFQ5558V`）と、
  Chat SDK のアダプタが付ける形（`adapter.channelIdFromThreadId` が作る `slack:C…`、`discord:<guild>:<channel>`。
  Mattermost は表示するままと同じ。Teams は会話の `serviceUrl` を含む形）。管理者がチャンネル権限の画面に入力するのは前者で、
  GROWI はその値と照合する。一方、proxy が受けるイベントと、送信・差し替え・履歴の読み取りは後者で動く。
  2 つを文字列のまま比べると、許可したチャンネルでもコマンドが断られる。
- **Alternatives Considered**:
  1. すべてをサービスが表示する形にそろえ、proxy は送るたびに Chat SDK の形へ戻す
  2. すべてを Chat SDK の形にそろえ、GROWI にもその形で保存する
  3. **契約（GROWI ⇄ proxy）の上はサービスが表示する形、proxy の中は Chat SDK の形にし、境目で変換する。2 つの形を別々の型にする**
- **Selected Approach**: 3
- **Rationale**:
  - 2 は、管理者が入力する値と食い違う。`slack:` を付けることを管理者は知りようがなく、GROWI が Chat SDK の id の作り方に
    依存することにもなる（決定 3 に反する）。
  - 1 は、送る側に材料が無い。Discord の id にはサーバー（guild）が入り、Teams の id には `serviceUrl` が入るが、
    返信の時点ではどちらも手元に無い。チャンネル一覧から引き直す形にすると、一覧にまだ載っていないチャンネル（作ったばかりの
    チャンネル、DM）で返信できなくなる。
  - 3 では、Chat SDK の形からサービスが表示する形への変換は材料が要らない。逆向きが要るのは GROWI から届く通知先だけで、
    GROWI からの依頼には必ず関係（つまり installation）が付いているので、その installation のチャンネル一覧の行から引ける。
    宛先がその installation のチャンネルかの確認も、同じ引き当てで済む。
  - 型を分けるのは、2 つの形が同じ `string` だと取り違えがコンパイルを通るからである。契約の id は `@growi/chat` の
    `NativeChannelId`、proxy の中の id は `SdkChannelId` で、どちらもただの文字列からは作れず、検査する作成関数か
    境目の変換からしか得られない。契約の検査は `slack:` などで始まる値を断るので、型の外から入ってきた値も実行時に止まる。
- **Trade-offs**: 境目の変換を 1 か所に保つ必要がある。Teams はチャンネル一覧（Microsoft Graph）の id から Chat SDK の形を
  作れないので、Teams の通知先は宛先にできないものとして扱う。
- **Follow-up**: 契約側は `packages/chat`（`parse/channel-id.ts`）、proxy 側は `capabilities/channel-id.ts` が境目を持つ（`db/` の読み出しも同じ検査を使うので、層の順で `db/` より左に置く）。
  一覧の行とイベントの id が一致することと、契約の id が往復して元の Chat SDK の形に戻ることは、本物のアダプタを使う
  テストで確かめる。Teams の扱いは未解決のまま残っている。

### 決定 15: URL の展開で、ログインが必要な GROWI でも出すのは、公開範囲が「公開」のページの題名と更新日時に限る

- **Context**: ログインしていない人の閲覧を許さない GROWI（`security:restrictGuestMode` が `Deny` など）では、
  公開範囲が「公開」のページでも展開がパスだけ（固定リンクでは固定文言だけ）になり、社内向けの GROWI のほとんどで
  URL の展開がほぼ使えなかった（2026-10-26 の Slack での実機試験）。
- **Alternatives Considered**: 公開範囲に関わらず題名を出す（Notion に近い）／公開範囲が「公開」のページに限って題名を出す（Confluence Cloud に近い）
- **Selected Approach**: 公開範囲が「公開」のページに限り、題名（パスで指す URL ならパス）と更新日時を出す。本文の冒頭とコメント数は出さない（要件 6.9〜6.13）
- **Rationale**: GROWI の題名はパスの最後の部分で、利用者が中身を表す言葉を書くことが多い。公開範囲を絞ったページでは題名を出すこと自体が漏れになる。
  公開範囲が「公開」のページは、その GROWI にログインできる人なら誰でも題名と更新日時を見られる。
- **Follow-up**: 理由の詳細、`GRANT_RESTRICTED` を「公開」に含めない理由、固定リンクで題名だけを出す理由、採らなかった案は
  [chat-integration-app の research.md](../chat-integration-app/research.md)。投稿者に「全員に見せるか」を尋ねる確認フローは roadmap の順 10 で扱う

### 決定 16: チャット連携が無い GROWI では通知の定期処理の問い合わせを飛ばし、解除済みの連携の掃除は 1 日 1 回にする

- **Context**: 通知の定期処理は、チャット連携を使っているかに関係なく、すべてのプロセスで 1 分ごとに 2 回（送信待ちの行と、掃除の対象を探す）データベースへ問い合わせていた。
  GROWI.cloud のように多くの GROWI が 1 つのデータベースを共有する環境では、使っていない GROWI の分もテナントの数に比例してかかり続ける
- **Selected Approach**: 「連携があるか」（`chat_relations` に状態を問わず行が 1 つでもあるか）をプロセスの中に 10 分覚え、無ければ問い合わせない。
  通知を書き留めたプロセスは自分の答えを「ある」にして、次の回で送る。解除済みの連携の掃除は別の定期処理にし、1 日 1 回、ランダムに待ってから行う（要件 2.7〜2.9・9.8）
- **Rationale**: 覚える時間を長くするほど問い合わせは減るが、書き留めたプロセスが止まったときに、ほかのプロセスが送り始めるまでの時間（要件 2.9）が延びる。10 分なら、連携の無いプロセスの問い合わせは 10〜15 分に 1 回（1 日 144 回以下）になり、その時間は、定期処理が 5 分に 1 回の今、およそ 15 分（覚える時間 10 分 + 間隔 5 分）に収まる
- **Follow-up**: 通知の定期処理は、書き込んだ直後に送る経路（要件 2.10）と一緒に 5 分に 1 回にした（要件 2.11）。最初の送信は直後の経路が担い、定期処理は送り直しと止まった送信の取り直しだけを担う。
  理由の詳細と採らなかった案は [chat-integration-app の research.md](../chat-integration-app/research.md)（Decision「通知の定期処理の間隔は、直後に送る経路と一緒に延ばす」）、設計は [chat-integration-app の design.md](../chat-integration-app/design.md)「通知を 2 段に分ける」

### 決定 17: 自由な文章の依頼は GROWI の AI Agent が `agent` コマンドで受け持ち、コマンドは `search`・`create-page`・`agent` の 3 つにする（brief.md・requirements.md の決定 4）

- **Context**: brief.md と requirements.md の決定 4（ページ作成を決まったコマンドのままにするか、自由な文章から作れるようにするか）。本書の決定 4（コマンドの起動を mention に寄せる）とは別の決定である。
  チャットで話している人が、GROWI を開かずに「〜について書かれたページを探して要点を教えて」「このチャンネルの議論を要約してページにして」と頼みたい。決まった形の検索・作成だけでは、要約や、調べながら答える依頼には応えられない。
  一方で「チャット側に LLM が居るなら、GROWI の MCP サーバで直接作れるので、proxy を経由させる理由が無い」という考えがあった。
- **Alternatives Considered**:
  1. 自由な文章の依頼は、チャット側の AI（GROWI の MCP サーバを使う）だけに任せ、proxy は決まったコマンドだけを扱う
  2. proxy が MCP クライアントになり、LLM も proxy 側で動かす（brief.md の決定 4 の案 3）
  3. チャット内の AI bot に `@GROWI create-page` などのコマンドを打たせ、MCP の代わりに使う
  4. コマンドを `agent` の 1 つにまとめる
  5. **`search`・`create-page` は AI を使わない決まったコマンドのまま残し、自由な文章の依頼を `agent` で受けて、GROWI の中の AI Agent（`features/mastra`）に渡す**
- **Selected Approach**: 5。
  - LLM は GROWI の中で動き、proxy は LLM を動かさない。GROWI に MCP サーバは立てない
  - 依頼は proxy 経由で GROWI に届き、答えは GROWI から proxy へ送る（決定 18）。`agent` のためにインターネットから GROWI へ届く経路は要らない（要件 15.19。brief.md の決定 7 と整合する）
  - 会話を原文のまま取り込む `keep`（要件 5.1〜5.6）は `agent` に吸収する。proxy が会話を読み、GROWI の AI が要約して、作成中（WIP）のページにする（要件 5.7〜5.18。決定 19）
  - GROWI の AI Agent に書き込みの道具は足さない。要約は AI に作らせ（`agent.generate` の形）、ページの作成は `create-page` と同じ書き込みの処理（`performWriteCommand`）で、依頼した本人を作成者として行う。`search`・`create-page` と `agent` で、GROWI の処理を 2 通り持たない
  - 答えは本人にだけ見せる。共有したいときは、本人がページの URL を貼り、要件 6 の規則に任せる
- **Rationale**:
  - **brief.md・requirements.md の決定 4 で、自由な文章の依頼を範囲外にしない理由**: 1 の考えは、チャット側の AI を使う場合には今も正しく、その経路は本筋として残す（特定の AI 製品には寄せない）。ただし次の 2 つは、チャット側の AI では満たせない
    - GROWI がインターネットから届かない閉域の構成で、GROWI の AI を使うこと。依頼は proxy 経由で GROWI に届き、AI の処理は GROWI の中で行う
    - 紐付け（要件 7）をそのまま使い、頼んだ本人を履歴と監査記録に残すこと
  - 2 は採らない（brief.md の決定 4 の決定内容。LLM は GROWI の中で動かす）
  - 3 は採らない。書き込みが bot の名義になる。本人にだけ見えるメッセージは bot に届かない。応答も、AI が読む前提の書式になっていない
  - 4 は採らない。GROWI の AI は任意の機能なので、AI を使わない GROWI でコマンドが 1 つも無くなる。複数の GROWI をまとめて検索できるのは proxy だけ（各 GROWI の AI は自分の wiki しか見えない）。読み取りと書き込みのコマンドが分かれていないと、チャンネル単位の権限で「検索は許すが書き込みは許さない」を表せない。`search` は、Slack の時間制限の内に安く同じ結果を返せる
  - チャンネル単位の権限（要件 11）は残す。`agent` は書き込みもしうるので、管理者がチャンネルごとに使わせるかを決められる必要がある（決定 22）。通知（要件 2）、URL の展開（要件 6）、proxy と GROWI の紐付け（要件 9・10）は、AI では代わりにならないので今のまま残す
- **Trade-offs**: AI を使わない GROWI では、会話の取り込み（要約のページ）ができない。AI の答えは 10 秒に収まらないのが普通なので、答えをあとから送る仕組みが要る（決定 18）
- **Follow-up**: 既にあるページの編集を AI に任せる依頼が必要になったら、GROWI の AI Agent に書き込みの道具を足す spec を `features/mastra` 側に別に起こす（決定 20）

### 決定 18: `agent` の答えは、受け付けてからあとで届け、通知と同じ書き留めで送る

- **Context**: 研究ログ 11。コマンドは 10 秒以内の一往復で、AI Agent の答えはこれに収まらないのが普通である。
- **Alternatives Considered**:
  1. 10 秒の内に答えるまで待つ
  2. GROWI が答えを途中経過ごとに proxy へ流す（少しずつの書き出し）
  3. **GROWI は 10 秒の内に `accepted` を返し、AI の実行は応答の後で行う。答えができたら、書き留めてから新しい口で proxy へ送る**
- **Selected Approach**: 3。境界の分け方は「宛先は proxy が持ち、会話の id は GROWI が計算する。互いの持ち物を相手に渡さない」。保つものは、署名、口の表、proxy の層の順、`PrivateReplier` の届け方の順、`performWriteCommand` の書き込みの経路。足すものは次の 3 つ。
  - proxy の `pending_agent_request` — 宛先を GROWI に預けないため（proxy の research.md の決定 P19）
  - app の `chat_agent_requests` — 二重の実行と、止まった実行を扱うため（app の research.md の Decision「依頼の行は、計算の前に一意の索引つきで書く」）
  - 種類つきの書き留め — 通知と答えの送り方を 1 つにするため。通知を書き留めた直後に送る経路（要件 2.10）も、この同じ仕組みで作る（app の research.md の Decision「答えは、通知の書き留めを種類つきに広げて送る」）
- **Rationale**: 1 は、AI の答えの長さに上限が無いので成り立たない。2 は、GROWI から proxy へ途中経過を流す仕組みが要る。答えを送る口は通知と同じ向き・同じ署名なので、閉域の構成でも新しい通信経路は要らない（要件 15.19）。書き留めてから送るので、送れなかった答えやプロセスが止まった答えも失われない
- **Trade-offs**: proxy と app にそれぞれ表が 1 つ増え、答えの到着は依頼の数秒〜数分後になる。受け付けたことは、依頼へのリアクション（Slack の AI アプリの画面では処理中の表示）で示す（要件 15.5・15.16）

### 決定 19: 会話を要約する依頼は GROWI の AI が見分け、要るときだけ proxy に会話を求める

- **Context**: `keep` を `agent` に吸収する（決定 17）と、依頼の文章のうちどれが「会話を要約してページにする」依頼かを、誰かが見分ける必要がある。
- **Alternatives Considered**:
  1. **GROWI の AI が判断し、要るときだけ会話を求める** — GROWI が依頼文を AI に読ませて種類を決め、要約のときだけ proxy に会話を求める。自由な文章で頼め、ふつうの質問では会話を読まない。口が 1 つ増え、AI の呼び出しが 1 回増える
  2. 決まった言葉で頼む — `agent summarize` のように、proxy が言葉で見分ける。単純で速いが、自由な文章で頼めない
  3. いつも会話を添える — チャンネルやスレッドからの依頼に、毎回会話を添える。口は増えないが、質問のたびに履歴を読み（共用の Slack アプリでは 1 分に 1 回の制限に掛かる）、関係ない会話が GROWI に渡る
- **Selected Approach**: 1（2026-11-10 にユーザーが決定）。proxy は、GROWI に求められたときだけ、依頼のスレッド（スレッドの外の依頼ならその場所の直近）を読む（要件 5.7）
- **Rationale**: 自由な文章で頼めることが `agent` の目的である。会話は要るときだけ読むので、履歴の読み取りの制限にも掛かりにくく、関係の無い会話を GROWI に渡さない
- **Trade-offs**: 種類の判断の AI の呼び出しが 1 回増える（app の research.md の Decision「依頼の種類の判断と要約には、会話の記録を使わない」）。会話を求める口が 1 つ増える（決定 21）

### 決定 20: `agent` が受け持たないこと

- **Context**: `agent` は GROWI の AI Agent を「使う側」として呼ぶ。何を作らず、何を周りに期待するかを、理由とともに決めておく。
- **Selected Approach と理由**:
  - **GROWI の AI Agent そのもの**（道具、指示文、言語モデルの選び方、利用量の記録の区分）は変えない — 使う側に徹する。`ai-agentic-search`・`ai-chat-page-mention` など `features/mastra` の spec の持ち物である
  - **AI Agent に書き込みの道具を足すこと**（既にあるページの編集を AI に任せる依頼）はしない — ページの作成は `create-page` と同じ処理で本人を作成者として行えば足りる（決定 17）。必要になったら `features/mastra` 側の spec として別に起こす
  - **答えの少しずつの書き出し**はしない — GROWI から proxy へ途中経過を流す仕組みが要る。Slack では、書き出しはチャンネルのスレッドでは使えず、アダプタは 1 つの workspace で使えないと分かると全 workspace で止める（proxy の research.md の「実現性の確認の結果」9）。できあがった答えをまとめて届ける
  - **GROWI の AI を有効にする設定と、言語モデルの設定**は既存の管理画面のまま。AI が使えない GROWI では、ヘルプに `agent` を出さず、打たれたら使えない理由を返す（要件 14.6・15.4）
  - **要約したページを作る前に本人の確認を取ること、変更の提案（Change Proposal）として出すこと**はしない — 初版は確認を取らず、作成中（WIP）のページとして作る（要件 5.8・5.9）。PR #12222 の Change Proposal が完成した後に、提案として出す形にするか、管理画面で選べるようにするかを改めて判断する（2026-11-10 にユーザーが決定。roadmap.md に記録してある）
  - **スラッシュコマンドからの `agent`** は受けない — 依頼の発言の id も返信の根元も無く、会話の鍵が作れないので、「`agent` は今使えません。」と返す（能力表の `slashCommand` は全サービス `none`）
  - **Discord の DM からの依頼**は受けない — Discord の DM はどの workspace にも属さず、対象の GROWI が決まらない（proxy の research.md の決定 P16）。Discord で `agent` の答えが本人への DM に届くこと（要件 1.8）は含む
  - **管理者が決める利用回数の上限**は作らない — 同じ人の依頼を同時に 1 件までにすること（要件 15.12）だけを行う
  - **Slack の AI アプリの画面の付属の機能**（画面を開いたときの依頼の例の表示、利用者が見ているものの通知 `app_context_changed`、止めるボタン `agent_session_stopped` への対応）は扱わない — どれも要件に無い。利用者が見ているものは、いつもチャンネルとは限らず、空のこともある（proxy の research.md の「実現性の確認の結果」7）
- **周りに期待すること**:
  - GROWI の AI Agent は、依頼した利用者の閲覧権限で読める内容だけを使う（既存の道具がそう動く）
  - 本人に宛てた返事の届け方は、要件 1.6〜1.13 の仕組み（proxy の `PrivateReplier`）を使う。`agent` は、その上に「依頼の処理が終わった後で届けること」を足す
  - proxy はチャットのアカウントと GROWI ユーザーの対応表を持たない（要件 7.8）。続きの会話の対応づけも、この制約の中で行う（app の research.md の Decision「チャットのスレッドと AI の会話の対応は、id を計算して決める」）
  - `agent` によるページの作成も、GROWI application の監査ログに、ほかの操作と同じように記録される
  - チャットサービスの会話の履歴の制限（サービスや配布の形によって、読める件数や頻度が限られる）は解消しない。限られたときの振る舞いだけを定める（要件 5.16・5.17）
- **まだ確かめていないこと**: Slack の API の利用規約が会話の要約の保存を制限するか（下の Risks & Mitigations）、Slack で返事の無いメッセージのスレッドに本人にだけ見えるメッセージが表示されるか、Teams で本人にだけ見えるメッセージがスレッドの中に出るか・1 対 1 の会話にアプリを個人の範囲でも入れる必要があるか、Slack の AI アプリの画面が無料のプランで使えるか。要件の内容は変えずに、proxy の research.md の「実機での確認を #194404 へ引き継ぐ項目（未確認）」で追う

### 決定 21: GROWI から proxy への口を 2 つ足す（答えを送る口、会話を求める口）。向きと署名は通知と同じにする

- **Context**: 研究ログ 12。GROWI から proxy への口は通知などだけで、コマンドの答えをあとから送る口も、会話を求める口も無い。
- **Selected Approach**:
  - 口の表（`OP_ENDPOINTS`）に、向きが `growi-to-proxy` の行を 2 つ足す: 答えを送る口（`command-answer`）と、会話を求める口（`conversation`）。どちらも本文は元の依頼の番号（`requestId`）で依頼を指し、宛先や読む場所は proxy が自分の記録から引く（proxy の research.md の決定 P19）
  - `agent` の依頼・応答・答えの長さに、protocol が上限を持つ（依頼の文章 8000 文字、会話の鍵 256 文字、答えの本文 30,000 文字、出典 20 件など）。送る側が、送る前に自分で上限に収める。proxy は GROWI へ送る前に依頼の長さを確かめ、本人に「依頼が長すぎる」と返す。GROWI は書き留める前に答えを切り詰める
  - 会話の成功の結果は、`messages` が空のときや、`range.messageCount` と `messages` の件数が食い違うときも parser を通す。受け取る GROWI は件数を信用せず `messages` から数え直し、0 件なら要約しない。proxy は 0 件なら失敗の `empty` を返す
  - `ConversationResult.truncated` は「会話の全部は読めていない」を表す（「古い発言が残っている」より広い）。Slack の 1000 件を超えるスレッドや、Marketplace の外の Slack アプリの 1 回 15 件の制限でも真になるため（proxy の research.md の「会話の読み取り（サービスごとの上限とやり直し）」）。返事の文は範囲の最初と最後の日時を添えた中立な言い方にする（「古い発言は含まれていません」と書かない）
- **Rationale**: 向きが `growi-to-proxy` の行を足せば、署名の検査と経路は追加の配線なしで働く（研究ログ 12）。通知と同じ向き・同じ署名なので、閉域の構成でも新しい通信経路は要らない。上限を超える本文は受け取り側の parser が全体を拒むので、送る側が収めないと、利用者には「GROWI に届きませんでした」としか見えなかったり、答えが 400 で断られ続けて送り直しの末に諦められたりする
- **Trade-offs**: proxy と GROWI の両方に、口の受け口と呼び出しが 1 つずつ増える。proxy の受け口の数を数える既存の試験にも影響する

### 決定 22: DM の権限は、`agent` だけ別の欄で決める

- **Context**: 要件 11.7 は、`agent` を DM で使わせるかを、チャンネルの設定とは別に決められることを求める。proxy の決定 P16 は、「すべてのチャンネル」に DM を含める。
- **Alternatives Considered**:
  1. 「すべてのチャンネル」なら DM も可、に加えて「DM も許す」欄を足す（欄は、一覧で絞った設定に DM を足すためだけに働く）
  2. コマンドの性質に「DM の扱い」を足し、`agent` は DM を別の欄だけで決める。ほかのコマンドは決定 P16 のまま
- **Selected Approach**: 2。`CommandTraits.directMessagePolicy: 'follows-all-channels' | 'separate-flag'`。`ChannelRef` に `isDirectMessage`、権限の設定に `allowedInDirectMessage` を、どちらも省略できる欄として足す（省略は「DM ではない」「許さない」と読む）。判定（`judge`）は「DM で、専用の欄で判定するコマンドなら、その欄が真のときだけ許す」。管理画面の注意書きも、コマンドの性質 `mayCreatePages`（ページを作りうる。今は `agent` だけ）で出す
- **Rationale**: 1 では「チャンネルは全部許すが、DM では使わせない」を表せない。Slack の AI アプリの画面は中身が DM なので、これを切れる必要がある。性質として宣言すれば、判定の関数も管理画面もコマンドの名前で分岐せずに済む
- **Trade-offs**: `ChannelRef` と設定に欄が増える。Gen 2 はまだリリースしていないので、古い proxy との互換は考えない。チャンネルの設定が「未設定」でも DM だけを許すときは、DM の許可を置く行が要るので `allowedChannels: 'none'` の行として保存する（書き込みのコマンドは未設定でもチャンネルでは断られるので、チャンネル側の結果は変わらない）。GROWI は、`directMessagePolicy` が `separate-flag` でないコマンドの行に `allowedInDirectMessage` が付いていたら、保存を断る（黙って捨てない）

## Risks & Mitigations

| リスク | 緩和 |
|---|---|
| Chat SDK のリリース頻度が高く、`protected` 拡張面が「安定と見なされていない」 | バージョン完全固定（決定 1）+ 触れてよい層を 1 つに限定（決定 2）+ 能力表の突き合わせを Revalidation Trigger にする |
| `chat-adapter-mattermost` が有志作（メンテナ 1 名・4 リリース） | 決定 4 により必要な機能が「投稿・mention・本人への DM」だけになり、いずれも対応済み。本人にだけ見えるメッセージはシステム管理者の権限が要るが、無ければ本人への DM で届ける。**fork は現時点で不要**。必要になったら `protected` 拡張面での subclass が先の手段 |
| `structured-headers` に型定義が無い | 薄い型付きラッパを 1 つ書き、そこだけが未型付き API に触れる |
| 自前で書く RFC 9421 の署名対象文字列に取りこぼしがある | 署名対象を 1 か所に定数として宣言し、RFC 9421 のテストベクタと、対象を 1 つずつ削った改ざん検知テストで担保する |
| **`op` の突き合わせを実装が忘れる・取り違える** | 忘れても間違えても正常系は動くので、実装でも受け入れ確認でも気づけない。**別の口へ宛てた署名付きリクエストが通らないこと**を 12 の口すべてで確かめる試験で固定する（決定 11） |
| Teams だけ外部からの接続が要る | Azure Bot Service の IP レンジに絞る手順を導入ドキュメントに含める（要件 13.3） |
| proxy が侵害されたとき閉域内の GROWI への足がかりになる | GROWI 側でも毎リクエストを検証する（要件 10）。導入ドキュメントに影響範囲を明記（要件 13.5） |
| PostgreSQL への接続経路が Prisma と `state-pg` の 2 系統になる | 双方の接続上限を明示的に設定し、合計が PostgreSQL の上限を超えないことを起動時に検査する |
| official proxy が常駐コストを持つ（アイドル時もインスタンスが要る） | Socket Mode / Gateway / Mattermost の WebSocket を張る以上そもそも常駐が要るので、これは Workers を捨てたことによる損失ではない。インスタンス数は installation の数に比例し、登録された GROWI の数には比例しない |
| **Slack API の利用規約が、会話の要約を GROWI のページとして残すことを制限しうる**（未確認・法務の確認が要る。proxy の research.md の「実現性の確認の結果」4） | 確認が済むまで、official proxy の導入ドキュメントには会話の要約を載せない |
| Marketplace の外で配布する Slack アプリは、会話の履歴の読み取りが 1 分に 1 回・1 回 15 件に限られる（同 3） | GROWI が運営する 1 つのアプリ（official proxy）では、チャンネルの議論の要約は事実上できない。能力表の `conversation-summary` の Slack を `degraded` にし、範囲が限られたことを答えに書く（要件 5.16）。運用者が自分で Slack アプリを作る custom proxy なら影響は無い。Marketplace への掲載は brief.md・requirements.md の決定 5（公式アプリ審査）の範囲で、Gen 2 の技術スコープの外 |
| 更新の直後は、`agent` がどこでも断られる | 管理者が許すまで使わせない仕様どおりの動き（書き込みを伴うコマンドは、権限の行が無ければ `no-settings`）。導入ドキュメントに書く |

---

## References

- [vercel/chat（Chat SDK, MIT）](https://github.com/vercel/chat) — 本 spec が採用する土台。同梱 docs を tarball から確認
- [RFC 9421 HTTP Message Signatures](https://datatracker.ietf.org/doc/html/rfc9421) — 毎リクエストの相手確認。テストベクタも規定されている
- [RFC 9530 Digest Fields](https://www.rfc-editor.org/rfc/rfc9530.html) — `Content-Digest`
- [RFC 8941 Structured Field Values](https://www.rfc-editor.org/rfc/rfc8941.html) — 署名パラメータの正準化
- [Service tags for Azure Bot](https://techcommunity.microsoft.com/blog/iis-support-blog/service-tags-for-azure-bot-simplifying-ip-management/4369246) — Teams の接続元を絞るための IP レンジ
- `.kiro/specs/chat-integration/brief.md` — discovery 段階の調査と、確定済みの決定 1〜8
- [chat-integration-proxy の research.md](../chat-integration-proxy/research.md) — `agent` の実現性の確認の結果（2026-10-26。Slack・Mattermost・Teams の公式文書の出典つき）、proxy の決定 P17〜P25、「実機での確認を #194404 へ引き継ぐ項目（未確認）」
- [chat-integration-app の research.md](../chat-integration-app/research.md) — インストール済みの Mastra の `generate` の結果と打ち切り、`agent` の実行と答えの書き留めの決定
