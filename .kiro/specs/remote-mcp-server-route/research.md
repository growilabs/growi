# Research: remote-mcp-server-route

umbrella 全体の調査（claude.ai の挙動、MCP の仕様、先行事例）は [../remote-mcp-server/research.md](../remote-mcp-server/research.md) にある。このファイルは、この spec の要件と既存コードの差を扱う。

## Gap Analysis（2026-11-24）

要件（[requirements.md](./requirements.md)）と既存コードを突き合わせた。コードは読んで確認しただけで、動かしてはいない。`@mastra/mcp` 2.8.0 は依存に入っていないので、tarball の `dist` を読んで確認した。動かさないと分からない項目は「Research Needed」に挙げた。

パスは、断りがなければ `apps/app/src` からの相対。

### 1. 要件に影響する発見

要件を書いた時点で分かっていなかった事実が 4 つある。1.1〜1.3 は要件に反映した。1.4 は設計で扱う。

#### 1.1 エンドポイントのパスと、wiki のページのパス（解決済み）

- GROWI のページは `app.get('/*', ...)` で配信されるので、`/mcp` のような `/_api` の外のパスは、wiki のページのパスと衝突する。
- パスを `/_api/v3/mcp` にすると決めたので、衝突は起きない（要件の確定済みの判断 5）。`/_api` 配下は、ページを作れないパスである（`packages/core/src/utils/page-path-utils/index.ts` の `restrictedPatternsToCreate`）。`utils/is-next-page-route.ts` も、`/_api` をすでに Express 専用として扱う。
- 引き換えに、`/_api` 全体にかかる `CertifyOrigin`（`server/crowi/express-init.js:153`）の検査を受ける。3.9 を参照。

#### 1.2 Activity は、監査ログの設定で記録対象になっているときだけ残る

- `activityService.createActivity` は、`shoudUpdateActivity(action)` が真のときだけ保存する（`server/service/activity.ts:245, 259`）。
- 記録対象は `getAvailableActions()` が決める。`app:auditLogEnabled` の既定は **false** で、そのときは Essential のアクションだけが対象になる。有効のときは、アクションのグループ（Small / Medium / Large）と、追加・除外の設定で決まる。
- 既存の `ACTION_SEARCH_PAGE` は Medium のグループにある。`ACTION_PAGE_VIEW` はどのグループにも入っておらず、追加の設定をしたときだけ残る。
- 要件 7.1 と 7.5 は「記録する」と無条件に書いている。既存の仕組みに乗せるなら、「監査ログの設定で記録対象になっているとき」という条件が付く。
- **決定（2026-11-25）**: どのグループにも入れず、`SupportedAction` に足すだけにする。`ACTION_PAGE_VIEW` と同じ扱いで、追加の設定をしたときだけ残る（要件の確定済みの判断 6、要件 7.1・7.5・7.8）。
- **決定の見直し（2026-12-09、PR のレビュー yuki-takei）**: MCP 連携の設定変更（`ADMIN_MCP_SETTING_UPDATE`）だけを、`LargeActionGroup` に入れる。外部からの入口を開け閉めする操作は、監査の対象にしたいためである。`ADMIN_AI_SETTING_UPDATE` など、ほかの管理の設定変更は、もともと `LargeActionGroup` に入っている。ツール呼び出しの 2 つは、今までどおり、どのグループにも入れない。記録対象のグループの既定は Small なので、既定の設定では、設定変更も記録されない（要件 7.8 の前半は変わらない）。

#### 1.3 2025 年系のクライアントは、1 リクエストに複数の呼び出しをまとめられる

- `legacy: 'stateless'` のとき、2025 年系のリクエストは JSON-RPC の配列（最大 100 件）を受け付ける。2026-07-28 版は配列を受け付けない。
- 要件 6 は回数を「リクエスト」で数える。配列を使うと、1 リクエストで 100 回のツール呼び出しができる。
- **決定（2026-11-25）**: 配列のリクエストを拒否する（要件の確定済みの判断 7、要件 3.11・6.7）。回数はリクエストで数えたままでよい。`MCPServer` には配列を拒否するオプションが無いので、`startHTTP` に渡す前に、ルートで本文が配列かどうかを見て拒否する。claude.ai は配列を送らない（タスク 7.3。コネクタの追加のときとチャットのときの両方で確認。「claude.ai からの接続の確認」）。

#### 1.4 全文検索が「使えない」の判定が 2 種類ある

- 既存の全文検索ツールは `searchService.isElasticsearchEnabled`（接続先が設定されているか）だけを見る。
- 既存の `/_api/search` は `searchService.isReachable`（設定済みで、かつ接続や検索でエラーが起きていない）を見る。
- 要件 4.7 の「使えない状態」がどちらを指すかで、結果が変わる。接続先が落ちているとき、前者では例外が起きて要件 4.8（検索に失敗した）の経路になる。どちらでも利用者には「検索できない」と伝わるので、設計で決めてよい。

### 2. 要件と既存の資産の対応

凡例: **Reuse** そのまま使える / **Extend** 既存のものを直す / **Missing** 新しく作る / **Constraint** 既存の構造による制約 / **Unknown** 未確認

| 要件 | 既存の資産 | 差 |
|---|---|---|
| 1.1〜1.4 有効化フラグ | `config-definition.ts` の `'app:aiEnabled'`、`'app:vaultEnabled'`（真偽値の設定の前例） | **Missing**: 設定キー。`configManager.getConfig` はリクエストごとに読めるので、再起動なしの切り替えは既存の仕組みで足りる |
| 1.4 無効のときは存在しないパスと同じ応答 | 経路の無い POST は Express の既定の 404（HTML）になる。`/vault.git` は無効のとき 404 のテキストを返す | **Constraint**: 無効のときに `next()` を呼んで素通しすれば、存在しないパスと同じ応答になる。`/_api` 配下なので、GET も他の存在しない API のパスと同じ扱いになる |
| 1.5〜1.6 管理画面 | `pages/admin/vault.page.tsx` と `features/growi-vault/client/admin/VaultAdminSettings.tsx`（`useSiteUrl()` で URL を組み立てて表示する前例）、`AdminNavigation.tsx` | **Missing**: 管理画面の MCP の節、i18n（5 言語）。新しい管理ページとナビゲーションの項目は作らず、既存の AI 連携ページに節を足す（6 の申し送り） |
| 1.7 管理者だけ | `routerForAdmin` と `adminRequired`。最小の前例は `customize-setting.js` の PUT `/presentation` | **Missing**: 管理 API。管理用スコープは、AI 連携の設定と同じ `admin:ai` の読み書きを使う（Design Discovery） |
| 1.8 AI の設定に左右されない | `aiReadyGuard` は mastra のルートにだけかかる | **Reuse**: `/_api/v3/mcp` を `aiReadyGuard` の外にマウントすれば足りる |
| 2.1 Bearer のアクセストークン | `accessTokenParser`、`extractBearerToken`、`AccessToken.findUserIdByToken(token, scopes)` | **Constraint**: 3.1 を参照 |
| 2.2〜2.4 Bearer 以外は 401 | `extractAccessToken` は Bearer を最優先で読む | **Missing**: 「Bearer が無ければ 401」の判定。parser は変えずに済む |
| 2.6 旧形式の API トークン | `acceptLegacy` を付けなければ通らない | **Reuse** |
| 2.7 セッションだけでは 401 | parser は、トークンが無い・不正なとき、セッションの `req.user` を残す | **Constraint**: 3.1 を参照 |
| 2.9 リダイレクトしない | `loginRequired` は `/_api` 配下ではリダイレクトせず 403 を返す。401 にはならない | **Missing**: `/_api/v3/mcp` 用の 401 応答 |
| 2.11 認証の差し替え | なし | **Missing**: 認証の差し込み口 |
| 3.1〜3.4、3.7〜3.9 MCP の接続 | なし | **Missing**: `@mastra/mcp` 2.8.0 の追加と `MCPServer` の組み立て。annotation は `createTool` の `mcp.annotations` で書ける |
| 3.3 2025 年系のクライアント | なし | `legacy: 'stateless'` で受けられる。**Constraint**: 3.2 を参照 |
| 3.5 複数インスタンス | — | **Reuse**: 2.x はリクエストごとにサーバーを作る。インスタンスに残る状態は無い |
| 3.6 GET / DELETE | `startHTTP` は GET と DELETE に 405 を返す | **Reuse**: `/_api` 配下なので、wiki のページ配信とは衝突しない |
| 3.10 メンテナンスモード | `generateUnavailableWhenMaintenanceModeMiddlewareForApi`（503 の JSON） | **Reuse**: マウントするときに、ルートの先頭に置く |
| 4.x 全文検索ツール | `full-text-search-tool.ts` | **Extend**: `searchService` の受け取り方、エラー文の漏れ（3.4）。3.3 を参照 |
| 5.x ページ本文取得ツール | `get-page-content-tool.ts` | **Extend**: エラー文の漏れ（3.4）。「見つからない」と「権限がない」はすでに同じ結果を返す |
| 6.1〜6.3 利用者単位の回数制限 | `features/rate-limiter` の `consumePoints(method, key, config)` | **Extend**: `consumePoints` は公開されていない（barrel から出ていない）。3.5 を参照 |
| 6.4 未認証は送信元単位 | グローバルの回数制限が IP 単位で数える | **Reuse**: `/_api/v3/mcp` の設定を足す |
| 6.5 上限の変更 | `API_RATE_LIMIT_*` の env（グローバルの制限用） | **Reuse**: 設定の解決を関数に取り出せば、同じ env が利用者単位の上限にも効く（Design Discovery） |
| 6.6 全インスタンスの合計 | `RateLimiterMongo`（MongoDB に保存） | **Reuse** |
| 7.1〜7.2 ツール呼び出しの記録 | `activityService.createActivity`（ミドルウェアなしで直接記録する経路。`server/routes/search.ts` と growi-vault が使っている） | **Missing**: アクションの定義、グループ、カテゴリ、i18n（5 言語）。**Constraint**: 1.2、3.6 を参照 |
| 7.5 設定変更の記録 | `addActivity` と `activityEvent.emit('update', ...)`（管理 API の標準の形） | **Missing**: アクションの定義（既存の `ACTION_ADMIN_*` に倣う） |
| 7.7 監査ログでの絞り込み | `SelectActionDropdown.tsx` は、カテゴリごとの配列（アクション名の接頭辞で決まる）を表示する | **Constraint**: 既存のカテゴリの接頭辞に合わないアクションは、どのカテゴリにも出ない。カテゴリを足すか、既存の接頭辞に合わせる |
| 8.1〜8.2 既存の AI 機能を変えない | 既存ツールの spec と integ テスト、`limited-search-tool.spec.ts` | **Reuse**: 既存のテストが退行の検査になる |
| 8.3 起動時に読み込まない | `features/mastra/server/routes/index.ts` の遅延ロード、`no-eager-ai-imports.spec.ts` | **Extend**: 3.7 を参照 |
| 8.5〜8.6 読み込みの失敗 | 同上（失敗したら Promise を捨てて、次のリクエストでやり直す） | **Reuse**: 同じ形で書ける |

### 3. 既存の構造による制約

#### 3.1 `accessTokenParser` をそのまま置くと、セッションの利用者が通ってしまう

- parser は、有効なトークンがあれば `req.user` を上書きする。トークンが無い・不正なときは何もせず、セッションが設定した `req.user` を残す（`server/middlewares/access-token-parser/access-token.ts`）。
- `/_api/v3/mcp` のルートで `req.user` があるかどうかだけを見ると、ブラウザのセッションを持つリクエストが、不正なトークンでも通る。要件 2.5 と 2.7 に反する。
- 対処の候補:
  - **(a)** `/_api/v3/mcp` をセッションの対象から外す（3.8 と同じ対処）。`req.user` はトークンからしか入らなくなる。
  - **(b)** parser の前に `req.user` を消す。
  - **(c)** parser を使わず、`extractBearerToken` と `AccessToken.findUserIdByToken` を直接呼ぶ。growi-vault の `resolvePatUser` が同じ形をとっている。parser が行う「閲覧専用の利用者を拒否する」判定を、自分で書き直すことになる。
- **結論**: (c) を採る。その後、MCP のルートをセッションより前にマウントすると決めたので（Decision「MCP のルートは、セッションより前にマウントする」）、セッションの利用者が `req.user` に入ること自体が起きなくなった。

#### 3.2 `mongoSanitize` が、2026-07-28 版のリクエストを壊す

- `express-init.js` は `mongoSanitize()` を全リクエストにかけている。本文・クエリ・ヘッダーの中で、`$` で始まるキーと `.` を含むキーを、深さを問わず削除する。
- 2026-07-28 版のリクエストは、`params._meta` に `io.modelcontextprotocol/protocolVersion` と `io.modelcontextprotocol/clientCapabilities` を必ず持つ。どちらのキーも `.` を含むので、削除される。SDK は、この 2 つが無いリクエストを 400（-32602）で拒否する。
- つまり、何もしなければ、2026-07-28 版のクライアントは 1 件も通らない。2025 年系のリクエストも、ツールの引数に `.` を含むキーがあれば黙って削られる。
- 対処の候補:
  - **(a)** `/_api/v3/mcp` を `mongoSanitize` より前に処理する（`express-init.js` に手を入れる）。
  - **(b)** `mongoSanitize` に、`/_api/v3/mcp` を除外する条件を足す。
  - **(c)** `bodyParser.json` の `verify` で生の本文を残し、`/_api/v3/mcp` で解析し直す。
- どれも `express-init.js` の変更を伴う。`/_api/v3/mcp` の本文は MongoDB のクエリに渡らない（ツールの引数は zod で検証される）ので、除外しても `mongoSanitize` の目的は損なわない。
- **確認済み（2026-11-27）**: 開発サーバーで、`mongoSanitize` の後ろに置いたルートでは `_meta` の中のキーが削除されることを確かめた。
- **結論**: 除外はしない。MCP のルートを `mongoSanitize` より前にマウントするので、対処そのものが要らなくなった。

#### 3.3 ツールは、モジュールの読み込み時に作られる定数である

- 2 ツールとも `export const xxxTool = createTool({...})` で、ファクトリではない。`searchService` を引数で渡す場所が無い。
- 利用している場所:
  - `agents/growi-agent.ts`（エージェントに静的に登録）
  - `agents/suggest-path/suggest-path-agent.ts`（ページ本文取得ツール）
  - `agents/suggest-path/limited-search-tool.ts`（`fullTextSearchTool.inputSchema` を再利用し、`fullTextSearchTool.execute` へ委譲する）
  - テスト 6 本
- ファクトリに変えると、エージェントもモジュールの読み込み時に作られているので、`searchService` を渡せるタイミングまで生成を遅らせる変更が、エージェント側まで広がる。
- MCP のツール名は、ツールの `id` ではなく、`MCPServer` の `tools` に渡すオブジェクトのキーで決まる。既存ツールの description は、もう一方のツールを `id`（`get-page-content-tool`）で名指ししている。MCP 向けには、名前と説明を別に持つほうが自然である。

#### 3.4 エラーの文面が、3 か所でそのまま外へ出る

- `full-text-search-tool.ts:209-216`: `reason: err.message || 'search_failed'`
- `get-page-content-tool.ts:313-320`: `reason: err.message || 'fetch_failed'`
- `limited-search-tool.ts:109-116`: 同じ形（MCP には公開しないが、同じ問題を持つ）
- `MCPServer` 側にも経路がある。
  - ツールが例外を投げると、`err.message` を含む JSON がクライアントへ返る。
  - 出力が `outputSchema` に合わないと、出力の先頭 200 文字を含むエラー文が返る。
  - 入力が `inputSchema` に合わないと、渡された引数の先頭 200 文字を含むエラー文が返る（利用者自身の入力なので問題は小さい）。
- 要件 4.8 と 5.8 を守るには、MCP に出すツールが例外を投げないことと、`reason` を固定の文言にすることの両方が要る。既存の AI チャットでは、`reason` は GROWI の中の LLM にしか渡らない。そちらを変えるかは、要件 8.1（結果を同じに保つ）との兼ね合いで決める。

#### 3.5 回数制限は、認証の前に走る

- グローバルの回数制限（`server/routes/index.js:84`）は、ルートごとの認証より前に走る。Bearer のリクエストには IP 単位の枠しか効かない。
- `/_api/v3/mcp` に設定を足さない場合、IP 単位の枠は既定の 500 回 × 5 = 1 分あたり 2,500 回になる。claude.ai の通信は Anthropic の送信元アドレスに集まるので、この枠を全利用者で分け合う。要件 6.3（他の利用者を巻き込まない）のためには、IP 単位の枠を十分に大きくし、利用者単位の枠を認証の後に別に数える必要がある。
- `consumePoints` は `middleware/consume-points.ts` から export されているが、feature の barrel（`features/rate-limiter/index.ts`）からは出ていない。ルートから使うには、barrel に足す。
- 利用者単位のキーを、グローバルの制限と同じ形式（`userId_endpoint_method` の md5）にすると、同じ枠を 2 回消費する場合がある。別の形式のキーにする。
- 正規表現で設定するエンドポイントは、前方一致でしか比べない（`/_api/v3/mcp` は `/_api/v3/mcpfoo` にも一致する）。完全一致の設定（`defaultConfig`）に `/_api/v3/mcp` を足す。

#### 3.6 ツール呼び出しを外から観測する仕組みが無い

- `MCPServer` に、ツール呼び出しごとのフックは無い。あるのは `toolResult.transform`（引数を受け取らず、例外のときは呼ばれない）と `mapAuthInfoToUser`（全メソッドで呼ばれる）だけである。
- Activity を記録する場所の候補:
  - **(a)** ツールの `execute` を包む。ツール名と結果が分かる。IP とエンドポイントは、`req.auth.extra` に入れておけば `context.mcp.extra.authInfo` から取れる。
  - **(b)** Express 側で、`startHTTP` の前に本文の `method` と `params.name` を読む。2025 年系の配列を自分で扱う必要がある。
- (a) のほうが、「実際に実行されたツール」と記録が 1 対 1 になる。
- 調査の時点では、`activities` に `(user, target, action, createdAt)` の一意の索引があり、同じ利用者が同じミリ秒に同じツールを 2 回呼ぶと、2 件目の保存が失敗した。その後、この索引は migration（`20261203120000-make-activity-user-target-action-created-at-index-non-unique`）で一意でなくなったので、この欠けは起きない。`createActivity` が失敗を握りつぶして `null` を返すこと（ツールの実行は止まらない）は、変わらない。

#### 3.7 遅延ロードの検査は、いまの起点では `/_api/v3/mcp` を見張れない

- `server/routes/index.js` は、`server/crowi/index.ts` から動的に `import` されている。そのため、`BOOT_ENTRYPOINTS` からの静的な追跡の外にある。`/_api/v3/mcp` のルートを `routes/index.js` にマウントし、そこから `@mastra/mcp` を静的に読み込んでも、既存の検査は失敗しない。
- `/_api/v3/mcp` 用の検査には、ルートの入口のファイルを起点として明示する必要がある（ai-usage が独自の起点リストを持つ前例がある）。
- 禁止リストの正規表現は `@mastra/` を含むので、`@mastra/mcp` はすでに対象である。
- 既存の 2 ツールのファイルは、`@mastra/core/tools`、`mdast-util-*`、Mongoose のモデルを静的に読み込む。MCP のツールがこれらを使うなら、ツールを含めて遅延ロードの内側に置く。
- `@mastra/mcp` の入口は 1 つだけで（約 926 KB）、サーバーだけを読み込む入口は無い。クライアントの部品と `hono` も一緒に読み込まれる。

#### 3.8 `/_api/v3/mcp` のリクエストのたびに、セッションが作られる

- セッションは `saveUninitialized: true` で動いている。Cookie を持たないクライアントのリクエストごとに、新しいセッションの記録が作られ、`Set-Cookie` が返る。MCP クライアントは Cookie を保持しないので、リクエストの数だけ記録が増える。
- 既存の回避策が 2 つある。
  - `routes/avoid-session-routes.js`: セッションのミドルウェア自体を通さない（`/api-docs` が使っている）。
  - `server/crowi/session-id.ts` の `FIXED_SESSION_ID_PATHS`: 固定のセッション ID を共有する（healthcheck と ai-usage が使っている）。
- **結論**: どちらも使わない。MCP のルートをセッションより前にマウントするので、セッションが作られない。Design Discovery の時点では固定のセッション ID を選んでいたが、PR のレビューを受けて見直した。

#### 3.9 その他

- **`Origin` の検査**: `CertifyOrigin` は `/_api` 全体にかかる。`Origin` ヘッダーが GROWI のオリジンと違い、クエリにも本文にも `access_token` が無い JSON の POST を、ルートに届く前に拒否する（`server/middlewares/certify-origin.ts`）。`Origin` を送らないリクエストは通す。ブラウザの中から直接つなぐ MCP クライアントは拒否される（GROWI は CORS の応答ヘッダーを返さないので、どのみち接続できない）。MCP の仕様が求める `Origin` の検証とは、向きが合う。拒否の応答は apiv3 のエラー形式で、JSON-RPC の形式ではない。
  - **結論**: MCP のルートは `CertifyOrigin` より前にマウントするので、この検査を通らない。同じ判断を、ルートの中の `isAllowedOrigin` で行う。
- **メンテナンスモード**: `/_api/v3` の本体のルーターには `unavailableWhenMaintenanceModeForApi` がかかっている（`server/routes/index.js:215`）。その下か、同じミドルウェアを付けてマウントすれば、要件 3.10 のメンテナンス中の応答は既存の仕組みで満たせる。
- **本文サイズ**: グローバルの `bodyParser.json` の上限（50 MB）は、ルートに届く前に適用される。SDK 側の 4 MiB の上限は、本文が解析済みのときは効かない。`/_api/v3/mcp` だけ上限を下げるには、`Content-Length` を自分で見るか、`express-init.js` に手を入れる。
- **応答の形式**: 2025 年系のリクエストへの応答は、常に SSE（`text/event-stream`）である。JSON に固定するオプションは 2.8.0 に無い。GROWI は全応答に `compression()` をかけており、SSE も圧縮の対象になる。イベントを 1 つ送って接続を閉じるので、応答が失われることはないはずだが、遅れないかは未確認。
- **`startHTTP` のパスの比較**: `url.pathname` と `httpPath` の完全一致で比べる。末尾のスラッシュが付くと 404 になる。
- **`startHTTP` は応答を自分で書いて終える**。呼んだあとに `next()` を呼んだり、応答を書いたりしてはいけない。
- **`requestState.key`**: 指定しないと、起動のたびに乱数の鍵を作って警告のログを出す。`suspend()` を使うツールが無ければ害は無い。
- **型の欠け**: `@mastra/mcp` 2.8.0 の型定義は、`@mastra/core` 1.80.0 に無い型を 2 つ参照している。`skipLibCheck: true` なので、ビルドは通る。
- **バージョンの固定**: `^2.8.0` と書くと 2.9.0 以降が入りうる。2.9.0 以降は `@mastra/core` 1.83 以上を要求するので、2.8.x に固定する。
- **依存の分類**: `package-dependencies` のルールでは、ビルド後に `.next/node_modules/` に現れるパッケージは `dependencies` に置く。`@mastra/mcp` はサーバーだけで使うが、ビルドして確かめる。

### 4. 実装方針の選択肢

#### Option A: `features/mastra` を拡張する

- `/_api/v3/mcp` のルート、管理 API、管理画面を `features/mastra` の下に足す。
- 既存の 2 ツールを、そのまま `MCPServer` に渡す。`searchService` は、`mapAuthInfoToUser` の中で requestContext に入れる（この関数は requestContext を受け取る）。
- **利点**: 新しいファイルが最も少ない。既存ツールを作り直さない。
- **欠点**:
  - `mapAuthInfoToUser`（利用者を返す関数）に、別の値を入れる副作用を持たせることになる。
  - `features/mastra` は LLM のエージェントの feature で、`aiReadyGuard` の内側にあるものが多い。LLM を使わない MCP が同居すると、境界が読みにくくなる。
  - MCP 向けの名前・説明・annotation を、エージェント用のツール定義に混ぜることになる。
  - エラー文の漏れ（3.4）を直すには、結局ツールの中身に手を入れる。

#### Option B: 新しい feature を作り、ツールも別に書く

- `features/` の下に新しい feature を作り、検索とページ取得の処理を MCP 用に書く。
- **利点**: 既存の AI 機能に一切触れない。要件 8.1 と 8.2 を、変更しないことで満たせる。
- **欠点**: 閲覧権限の判定を含む処理が 2 か所に分かれる。片方だけを直す事故が起きる。要件 4.9（画面の検索と同じ範囲）を、2 か所で守り続けることになる。

#### Option C: 新しい feature を作り、ツールの中身を共有する

- ルート、認証の差し込み口、`MCPServer` の組み立て、管理 API、管理画面、Activity、回数制限を、新しい feature に置く。
- 既存の 2 ツールから、処理の中身を「入力と依存（利用者、`searchService`）を受け取って結果を返す関数」として取り出す。既存のツールは、requestContext から依存を取り出してその関数を呼ぶだけにする。
- MCP 用のツールは、新しい feature の中で定義する。名前、説明、annotation を MCP 向けに書き、同じ関数を呼ぶ。Activity の記録と、エラー文を固定の文言にする処理も、ここに置く。
- **利点**:
  - 閲覧権限の判定は 1 か所のままになる。
  - `searchService` を引数で渡す形になり、brief の「外から注入できる形」を満たす。エージェントの生成のタイミングは変えずに済む。
  - リポジトリの規約（フレームワークの包みから、中身を純粋な関数として取り出す）に沿う。
  - `limited-search-tool` は、既存ツールの `execute` と `inputSchema` を使い続けられる。
- **欠点**:
  - `ai-agentic-search` が持つファイルに手を入れる。spec-lifecycle のルールに従い、変えた内容を同 spec へ書き戻す必要があるかを、設計で判断する。
  - `change-proposal-ai-agent` が、同じ 2 ツールを包んで登録し直す予定を持っている。取り出した関数の形を、その予定と突き合わせる。

### 5. 工数とリスク

- **工数: L（1〜2 週間）**。新しいライブラリの組み込みに加えて、既存ツールの作り直し、管理画面と i18n、Activity のアクション追加、回数制限、遅延ロードの検査、`express-init.js` の変更と、触る場所が多い。個々は既存の前例に倣える。
- **リスク: Medium**。
  - `@mastra/mcp` 2.x は新しく（2.0.0 が 2026-09-22）、claude.ai が送るプロトコルは公表されていない。実機で確かめるまで、接続できるかは分からない。
  - `mongoSanitize`（3.2）とセッション（3.8）は、全リクエストに関わる `express-init.js` の変更を伴う。除外の範囲を `/_api/v3/mcp` に限れば、既存の経路への影響は小さい。
  - 既存ツールの作り直しは、テストが揃っているので退行を検出しやすい。

### 6. 設計への申し送り

#### 推奨する方針

- ~~**置き場所は `features/mastra`（2026-11-25、ユーザー確認済み）**。~~ 2026-11-27 に、新しい feature `features/mcp-server` に改めた（Decision「コードは新しい feature `features/mcp-server` に置く」）。以下はもとの記述。MCP サーバーは Mastra を使う前提なので、ルート、認証の差し込み口、`MCPServer` の組み立て、管理 API、管理画面を `features/mastra` の下に置く。新しい feature は作らない。
- **管理画面は、既存の「AI 連携」の管理ページ（`pages/admin/ai.page.tsx`、`features/mastra/client/admin/`）に MCP の節を足す（2026-11-25、ユーザー確認済み）**。新しい管理ページとナビゲーションの項目は作らない。MCP の節は、GROWI AI の有効・無効や LLM の設定の状態にかかわらず操作できるようにする（要件 1.8・1.9）。既存の AI 設定の画面が、未設定のときに他の項目を隠す・無効にする作りになっていないかを、設計で確かめる。
- **ツールの構成は Option C のまま**。既存の 2 ツールから処理の中身を関数として取り出し、MCP 用のツール定義を `features/mastra` の中に、エージェント用の定義とは別に置く。閲覧権限の判定を 1 か所に保ったまま、MCP 向けの定義を分けられる。Option A の欠点（`mapAuthInfoToUser` の副作用、定義の混在）は、これで避けられる。
- **URL は `/_api/v3/mcp` のまま**。`features/mastra` のルーター（`/_api/v3/mastra`）は、全体に `aiReadyGuard` をかけている（`features/mastra/server/routes/index.ts`）。その下に置くと要件 1.8（AI の設定に左右されない）に反するので、MCP のルートは別にマウントする。`features/mastra` の中のコードを別の URL にマウントする前例は、`routes/admin-ai-settings` にある。
- ~~認証は、`/_api/v3/mcp` をセッションの対象から外したうえで（3.8）、「Bearer が無ければ 401」の判定と `accessTokenParser` を、差し込み口の暫定の中身にする（3.1 の (a)）。~~ 設計で取り下げた。セッションの対象から外すと csurf と passport がエラーになる。下の「Design Discovery」の Decision を参照。
- Activity は、MCP 用のツールの `execute` の中で `createActivity` を直接呼ぶ（3.6 の (a)）。
- ~~`mongoSanitize` は、`/_api/v3/mcp` を除外する（3.2）。~~ 取り下げた。セッションより前にマウントするので、除外が要らない。

#### 設計の前に、要件で決めること

1. ~~パスを予約するか（1.1）。~~ パスを `/_api/v3/mcp` にすると決めて解決した。
2. ~~Activity のアクションをどのグループに入れるか（1.2）。~~ グループには入れず、`SupportedAction` に足すだけにすると決めて解決した。
3. ~~回数を、リクエストで数えるか、ツール呼び出しで数えるか（1.3）。~~ 配列のリクエストを拒否すると決めて解決した。

#### Research Needed（設計または実装の最初に、動かして確かめる）

1. `mongoSanitize` が、`_meta` の `.` を含むキーを実際に削除すること。除外したあとに、2026-07-28 版のリクエストが通ること。
2. `legacy: 'stateless'` で、`initialize` を経ていないサーバーが `tools/call` に応答すること（Mastra の文書には応答すると書かれているが、コードでは確かめていない）。
3. claude.ai が実際に送るプロトコルリビジョンと、ヘッダーと本文のリビジョンが食い違うリクエストの有無。
4. `compression()` の下で、2025 年系の SSE の応答が遅れずに届くこと。
5. `@mastra/mcp` を読み込んだときのメモリの増加量（要件 8.3 を説明する根拠にする）。
6. ビルド後に、`@mastra/mcp` と `@modelcontextprotocol/*` が `.next/node_modules/` に現れるか。
7. ~~管理 API に要求する、既存の管理用スコープ。~~ 解決済み（`admin:ai` の読み書き。Design Discovery）。
8. ~~ルート内の利用者単位の回数制限に、運用者が上限を変える手段をどう持たせるか。~~ 解決済み（既存の `API_RATE_LIMIT_*` の env を使える。Design Discovery）。
9. claude.ai などの MCP クライアントが `Origin` ヘッダーを送るか。送る場合、`CertifyOrigin` に拒否される（3.9）。
10. claude.ai が配列のリクエストを送らないこと（1.3）。

---

## Design Discovery（2026-11-25）

- **Discovery Scope**: Extension（既存の Express と `features/mastra` への組み込み）。ギャップ分析と umbrella の調査が済んでいるので、統合点の確認に絞った。
- **Key Findings**:
  - セッションを通さないリクエストは、csurf と passport でエラーになる。`avoid-session-routes` は `/_api/v3/mcp` に使えない。
  - 既存の回数制限は「利用者 1 人あたり」と「IP 1 つあたり」の 2 つをすでに持っている。足りないのは、認証の後に前者を呼ぶ手段だけである。
  - 監査ログのカテゴリは、アクション名の接頭辞で決まる。接頭辞に合わないアクションは、絞り込みの一覧に出ない。

### Research Log

#### セッションを通さない経路の可否

- **Context**: ギャップ分析の 3.1 と 3.8 は、`/_api/v3/mcp` をセッションの対象から外すことを勧めていた。
- **Sources Consulted**: `server/crowi/express-init.js`、`csurf@1.11.0` の `index.js`、`passport@0.6.0` の `lib/strategies/session.js`。
- **Findings**:
  - csurf は、メソッドの判定より前に `req.session` から secret を読む。`req.session` が無いと `misconfigured csrf` を投げる。
  - passport 0.6 の `SessionStrategy` は、`req.session` が無いと `Login sessions require session support` のエラーにする。
  - `FIXED_SESSION_ID_PATHS`（`server/crowi/session-id.ts`）は、Cookie の無いリクエストに固定のセッション ID を割り当てる。healthcheck と ai-usage が使っている。
- **Implications**: `avoid-session-routes` は使えない。この時点では固定のセッション ID を選んだ。その後、セッションより前にマウントする案に改めた（Decision「MCP のルートは、セッションより前にマウントする」）。

#### 既存の回数制限の構造

- **Context**: ギャップ分析の Research Needed 8（利用者単位の上限を、運用者がどう変えるか）。
- **Sources Consulted**: `features/rate-limiter/middleware/factory.ts`、`consume-points.ts`、`rate-limiter-factory.ts`、`utils/config-generator.ts`、`config/index.ts`。
- **Findings**:
  - グローバルの制限は、利用者単位（`maxRequests`）と IP 単位（`maxRequests × usersPerIpProspection`）を、同じエンドポイントの設定から数える。
  - エンドポイントの設定は、`defaultConfig` と env（`API_RATE_LIMIT_<名前>_ENDPOINT` / `_METHODS` / `_MAX_REQUESTS` / `_USERS_PER_IP`）を合成して作る。合成の結果は `factory.ts` のモジュールの中にあり、外から読めない。
  - env で `_USERS_PER_IP` を省くと、`Number(undefined)` が `NaN` になり、IP 単位の枠が `NaN` になる。
- **Implications**: 設定の解決を関数として取り出し、`consumeUserPoints` を公開する。同じ設定を使うので、既存の env がそのまま利用者単位の上限にも効く。Research Needed 8 は解決した。

#### 管理 API のスコープ

- **Context**: ギャップ分析の Research Needed 7。
- **Findings**: `admin-ai-settings` は `SCOPE.READ.ADMIN.AI` と `SCOPE.WRITE.ADMIN.AI` を使っている。
- **Implications**: MCP の設定は同じ管理ページに置くので、同じスコープを使う。新しいスコープは作らない。

#### 既存の AI 設定の画面の作り

- **Context**: MCP の節を、AI の設定の状態によらず操作できるようにする（要件 1.9）。
- **Findings**: `AiSettings` は、1 つの react-hook-form と 1 回の PUT で全体を保存する。設定の読み込みが済むまで何も描画しない。env だけで設定する方式では、有効化のスイッチが無効になる。
- **Implications**: MCP の節を `AiSettings` のフォームに入れると、これらの影響を受ける。`AiSettings` と並ぶ独立した部品にして、自分の取得と保存を持たせる。

### Design Decisions

#### Decision: 認証は `accessTokenParser` を使わず、独立した関数にする

- **Context**: 要件 2.2〜2.4（Bearer だけ）と 2.7（セッションだけでは 401）。この Decision を書いた時点では、固定のセッション ID を使う設計で、`req.user` が入った状態で届くことがあった。セッションより前にマウントすると決めた後は、この前提は無くなり、parser を借りる形（Bearer があることを確かめてから parser を呼び、利用者がいなければ失敗にする）も成り立つようになった。見直したうえで、3 のままとした（2026-11-27）。
  - parser を借りると、「閲覧専用の利用者を拒否する」判定の重複は無くなる。ただし、「有効でない利用者を拒否する」判定は parser の外（`loginRequired`）にあるので、どちらの形でも自分で書く。
  - 3 は、リリース時の認証（トークンを直接調べて利用者を返す）と同じ形で、境界のテストを `remote-mcp-server-oauth` の下敷きにできる。
  - この認証は `remote-mcp-server-oauth` が置き換える暫定のもので、判定の重複が問題になる期間が短い。重複は境界のテストで固定する。
- **Alternatives Considered**:
  1. `accessTokenParser` の前に `req.user` を消し、Bearer の有無を先に見る。
  2. parser の中身を関数として取り出し、parser と MCP の両方から使う。
  3. `extractBearerToken` と `AccessToken.findUserIdByToken` を直接使う、独立した認証を書く。
- **Selected Approach**: 3。
- **Rationale**: 認証は `remote-mcp-server-oauth` が置き換える。置き換えたあとに残るものを作らないよう、1 ファイルで消せる形にする。2 は、置き換えの後に使われない公開の関数が `access-token-parser` に残る。1 は、打ち消しの処理が parser の内部の動作に依存する。
- **Trade-offs**: 「閲覧専用の利用者を拒否する」判定が、parser と 2 か所になる。境界のテストで固定する。
- **Follow-up**: `remote-mcp-server-oauth` が認証を差し替えるときに、`access-token-authenticator.ts` を削除する。

#### Decision: 呼び出し元の情報は `AuthInfo.extra` で運ぶ

- **Context**: ツールは、利用者・IP・エンドポイントを必要とする（閲覧権限の判定と Activity）。
- **Alternatives Considered**:
  1. `mapAuthInfoToUser` で利用者を requestContext に入れ、IP とエンドポイントは `authInfo.extra` から読む。
  2. `AsyncLocalStorage` で運ぶ（Postiz の方法）。
  3. 3 つとも `authInfo.extra` に入れ、1 つの関数で取り出す。
- **Selected Approach**: 3。
- **Rationale**: 取り出す場所が 1 か所になり、型ガードも 1 つで済む。ライブラリが用意した経路だけを使う。
- **Follow-up**: `extra` の値がそのまま届くことを、実装の最初に確かめる（design.md の Verification Checkpoints 3）。届かなければ 1 にする。

#### Decision: MCP 用のツールは宣言の一覧にして、実行役を 1 つにする

- **Context**: Activity の記録と、例外を固定の出力に置き換える処理は、どのツールでも同じである。
- **Selected Approach**: ツールごとに宣言（名前、アクション、スキーマ、中身、固定の出力）を書き、`buildMcpTools` が同じ手順で `createTool` のツールにする。
- **Rationale**: リポジトリの規約（実行役は対象の一覧を引数で受け取る）に沿う。ツールを足すときに、記録や例外の扱いを書き忘れない。`change-proposal` umbrella が将来 MCP のツールを足すときも、宣言を足すだけで済む。

#### Decision: 「全文検索が使えない」は、接続先が設定されていないことを指す

- **Context**: ギャップ分析の 1.4。
- **Selected Approach**: 共有関数は、既存のツールと同じ `isElasticsearchEnabled === false` を「使えない」とする。接続先が落ちているときは例外になり、「失敗した」として返る。
- **Rationale**: エージェント用のツールの動作を変えずに、中身を共有できる（要件 8.1）。MCP の利用者には、どちらも「検索できない」ことが伝わる。

#### Decision: 本文サイズの上限は、この spec で扱わない

- **Context**: brief は「`/_api/v3/mcp` に合った上限を設計で決める」としていた。
- **Selected Approach**: 扱わない（design.md の Non-Goals）。
- **Rationale**: 本文は、ルートに届く前にグローバルの `bodyParser.json` が読み終える。ルートで上限を見ても、メモリの消費は防げない。上限を下げるには、全 API に関わる `express-init.js` の変更が要る。

#### Decision: MCP 連携が動く条件に、サイト URL の設定を含める

- **Context**: 認可サーバーは、案内する URL をサイト URL から作るので、未設定では動かせない。MCP エンドポイントだけが応答すると、同じフラグの意味が 2 つの spec で食い違う。
- **Alternatives Considered**:
  1. サイト URL が未設定なら、MCP 連携全体を無効と同じに扱う。
  2. MCP エンドポイントは応答し、認可サーバーだけが止まる。
  3. サイト URL が未設定のときは、有効への切り替えを拒否する。
- **Selected Approach**: 1。判定を `isMcpAvailable`（有効で、かつサイト URL が設定済み）の 1 つにまとめ、2 つの spec が同じ関数を使う。切り替えそのものは、未設定でも受け付ける。
- **Rationale**: 2 は、認証を差し替えた後に「401 だけ返り、サインインの案内が作れない」状態が残る。3 は、有効にした後でサイト URL が消された場合に、結局 1 の判定が要る。

#### Decision: 認証の差し込み口は、失敗の理由を型で運ぶ

- **Context**: MCP の認可の仕様は、トークンなし・無効なトークン・スコープ不足で、応答を出し分けることを求める。出し分けるのは `remote-mcp-server-oauth` である。
- **Selected Approach**: `McpAuthResult` の失敗に、`missing_token` / `invalid_token` / `insufficient_scope` の理由を持たせる。暫定の認証は、理由によらず同じ 401 を返す。
- **Rationale**: 理由が型に無いと、認証を差し替えるときに型とルーターの両方を変えることになる。型だけを先に広げれば、差し替えは 2 つの関数の中身で済む。
- **Trade-offs**: 暫定の認証は `insufficient_scope` を返さない（1 回の検索では、無効とスコープ不足を区別できない）。この種類を使うのは、差し替えた後である。

#### Decision: MCP エンドポイントは、パスが完全に一致するリクエストだけにする

- **Context**: Express の `app.use` は、末尾のスラッシュや大文字と小文字の違いを区別せずにルーターへ届ける。`mongoSanitize` の除外、固定のセッション ID、`startHTTP` は、完全一致で比べる。
- **Selected Approach**: ルーターの入口でパスを `MCP_ENDPOINT_PATH` と比べ、一致しなければ素通しする。
- **Rationale**: 除外とセッションの設定がすでに完全一致なので、ルーターを同じ規則に揃えれば、判定を共有する関数を作らなくても、対象のリクエストの集合が一致する。

#### Decision: MCP サーバーは SDK を直接使う（`@mastra/mcp` を使わない）

- **Context**: discovery では `@mastra/mcp`（`MCPServer`）を使うと決めていた。設計を進めると、Mastra の機能（`mapAuthInfoToUser`、requestContext、`createOAuthMiddleware`、エージェントの公開）を 1 つも使わないことになった。PR のレビュー（2026-11-27）で、SDK を直接使う案との比較を求められた。
- **Alternatives Considered**:
  1. `@mastra/mcp` 2.8 系（`MCPServer` と `startHTTP`、ツールは `createTool`）。
  2. `@modelcontextprotocol/server` 2.4 系と `@modelcontextprotocol/node` 2.1 系（`createMcpHandler` と `toNodeHandler`、ツールは `McpServer.registerTool`）。
- **Selected Approach**: 2（2026-11-27、ユーザー確認済み）。
- **Rationale**（検証の詳細は「`@mastra/mcp` と SDK の直接利用の比較」）:
  - 動作は同じで、どちらも設計が求める動き（2 つの版、セッションなし、`authInfo` の受け渡し、405、`instructions`）を満たす。
  - 読み込み時のメモリが少ない。AI を使わない GROWI で、RSS が約 30 MB 少ない。
  - SDK の版を、Mastra の対応を待たずに上げられる。`@mastra/core` の版とも無関係になる。Skills 拡張のような新しい拡張に、早く追従できる。
  - 使わない部品（MCP クライアント、`tsx` など）を持ち込まない。
  - 自分で書く量はほぼ変わらない。SDK の `createMcpHandler` はリクエストごとにサーバーを作るので、リクエストごとに呼び出し元が決まる設計に素直に合う。
- **Trade-offs**:
  - 既存の Mastra のツール（`createTool`）をそのまま公開するには、変換を自分で書くことになる。今の設計は、MCP 用のツールを宣言の一覧として別に持つので、影響しない。Mastra のツールを大量にそのまま公開する方針になれば、見直す。
  - コードの置き場所の理由（「Mastra を使うので `features/mastra` に置く」）が成り立たなくなった。置き場所は、次の Decision で決めた。
- **Follow-up**: 本番ビルドの GROWI でのメモリと、`.next/node_modules/` に現れるパッケージを、実装で確かめる（design.md の Verification Checkpoints 6・7）。

#### Decision: コードは新しい feature `features/mcp-server` に置く

- **Context**: `features/mastra` に置く理由は「MCP サーバーに Mastra を使う」ことだった。SDK を直接使うと決めたので、この理由が無くなった。
- **Alternatives Considered**:
  1. `features/mastra` のまま。共有関数と管理画面（AI 連携ページ）が近くにまとまる。
  2. 新しい feature `features/mcp-server` に分ける。
- **Selected Approach**: 2（2026-11-27、ユーザー確認済み）。
- **Rationale**: 名前と中身が一致する。Mastra（AI のエージェント）と MCP サーバーの境界がはっきりし、Mastra を入れ替える・外す場合にも、MCP 側の変更が共有関数の移動だけで済む。
- **共有関数の置き場所**: `searchPages` と `readPageContent` は、中立の feature `features/shared-ai-tools` に置く。
  - 理由 1: 2 つの関数は、Mastra にも AI にも依存しない。
  - 理由 2: 共有するツールは今後も増える予定である。
  - 理由 3: 中立の feature に置くと、依存の向き（`features/mastra` → `features/shared-ai-tools` ← `features/mcp-server`）が、drift spec だけでなく置き場所そのもので保たれる。
  - 置くものの基準: 複数の呼び出し元が使うツールの中身。呼び出し元ごとのツール定義（`createTool`、MCP のツール宣言）は置かない。
  - 退けた案: `features/mastra` に残し、`@mastra/*` を読み込まない `tools/shared/` に分ける（`ai-agentic-search` の spec が持つツールの中身なので）。共有の関数を使う側の `features/mcp-server` が、AI のエージェントの feature の中のパスを読み込むことになり、置き場所が名前と合わない。
  - drift spec は、MCP のハンドラから `@mastra/` に届かないことと、`features/shared-ai-tools` から `@mastra/*` と `@modelcontextprotocol/*` に届かないことを守る。
- **管理画面**: 節は AI 連携ページに置く決定のまま。`pages/admin/ai.page.tsx` が、`features/mcp-server/client/admin` の部品を `dynamic` で読み込む。

#### Decision: 動かない状態のメモリの扱い

- **Context**: PR のレビュー（2026-11-27）で、「MCP 連携が無効のときは、メモリを消費しない」ことが方針として求められた。もとの要件 8.3 は「一度も有効にされていないあいだ」だけを約束しており、有効にしてから無効に戻した場合が抜けていた。
- **Selected Approach**:
  - 要件 8.3 を「動かない状態で起動したプロセスは、MCP の部品を読み込まない」に言い直す。
  - 動かない状態に変わったら、保持しているハンドラと `MCPServer` への参照を手放す（要件 8.7）。
  - 読み込んだモジュールのコードは再起動まで残る。管理画面には表示しない。本番ビルドの GROWI での実測で、読み込みで増えるのが RSS で約 7 MB と小さく、管理者が取る行動につながらないためである（「本番ビルドでの確認」）。
- **Alternatives Considered**（管理画面の表示）:
  1. 「このプロセスは MCP の部品を読み込み済みで、完全に戻すには再起動が要る」と、状態に応じて出す。
  2. 「無効にしても、再起動するまでメモリは解放されない」という説明を、常に出す。
  3. 表示しない。
- **Rationale**: 3 を採る。読み込み済みかどうかは、プロセスごとの状態である。複数のインスタンスで動いている場合、管理画面に応答した 1 つのインスタンスの状態しか分からないので、1 は実態と食い違う表示になりうる。2 は、実装の事情の説明で、管理者が取る行動につながらない。残る量も小さい（本番ビルドの GROWI で、読み込みが RSS で約 7 MB）。
- **Trade-offs**: `release()` で回収されるのは、ハンドラの実体だけで、読み込んだモジュールのコードは戻らない。完全に戻すには再起動が要るが、そのことは管理画面からは分からない。

#### Decision: 認証の成功の結果に、中身を決めない入れ物（`extra`）を持たせる

- **Context**: PR のレビュー（2026-11-27）で、`McpAuthResult` が利用者しか運ばないことが指摘された。OAuth では「どの連携からの呼び出しか」が、失効や Activity で要る。`remote-mcp-server-oauth` の要件が決まる前に型を固定すると、Revalidation Triggers に当たる型の変更が後で出る。
- **Alternatives Considered**:
  1. 連携を表す項目（連携の ID、クライアントの名前など）を、型として今決める。
  2. 中身を決めない入れ物（`Readonly<Record<string, unknown>>`）を、任意の項目として持たせる。
  3. `McpAuth` を、成功の結果の型で総称型にする。
- **Selected Approach**: 2。
- **Rationale**: 1 は、決まっていない spec 2 の要件を先取りする。3 は、ルーターとツールにも型引数が広がり、使わない spec 1 のコードが複雑になる。2 なら、spec 1 のコードは中身を読まずに運ぶだけで、キーを足しても型が変わらない。
- **Trade-offs**: 中身が `unknown` なので、読む側（spec 2 が足すコード）が型ガードを書く。読む場所は spec 2 の中に限られるので、受け入れる。

#### Decision: MCP のルートは、セッションより前にマウントする

- **Context**: PR のレビュー（2026-11-27）で、セッションより前にマウントする案との比較を求められた。それまでの設計は、他の API と同じ位置（共通処理の後）にマウントし、MCP に合わない共通処理を個別に打ち消していた。
- **Alternatives Considered**:
  1. 共通処理の後（`routes/index.js`）にマウントする。`mongoSanitize` に除外パスを足し、固定のセッション ID を使い、認証は `req.user` を信用しない。
  2. `express-init.js` の `bodyParser.json` の直後、セッションより前にマウントする。メンテナンスモードの判定、IP 単位の回数制限、送信元の検査は、ルートが自分で行う。
- **Selected Approach**: 2。
- **検証**: 開発サーバーに、同じ内容の仮のルートを 2 つの位置に置いて比べた（検証後に削除）。

  | 確かめたこと | セッションより前 | 共通処理の後 |
  |---|---|---|
  | 本文の `.` を含むキーと `$` で始まるキー | そのまま届く | 削除される |
  | Cookie の無いリクエスト | セッションが作られない。`Set-Cookie` も返らない | リクエストごとに新しいセッションが作られ、`Set-Cookie` が返る |
  | `Origin: https://claude.ai` を付けた JSON の POST | 通る | `CertifyOrigin` が 400 で拒否する |
  | ルートの中から呼ぶ IP 単位の回数制限 | 動く（上限 3 回で、4 回目から 429） | — |
  | 設定の読み取り（`app:siteUrl`）、送信元 IP の取得 | できる | できる |
  | 素通ししたリクエスト | 存在しないパスと同じ応答（POST は本文まで一致、GET も同じ） | 同じ |

- **Rationale**:
  - 全リクエストが通る既存の処理への変更が、3 つから 1 つ（回数制限の既定の設定）に減る。`mongoSanitize` とセッションの処理には手を入れない。足すのは、マウントする 1 行だけである。
  - MCP のリクエストが、セッションストアを読み書きしなくなる。
  - 「`req.user` を信用しない」という規約に頼らなくなる。`req.user` は、そもそも入らない。
  - 送信元の検査を自分で持つので、応答を JSON-RPC の形式にでき、許可するオリジンを MCP の都合で決められる。共通処理の後に置いた場合、claude.ai が `Origin` を送っていれば拒否されることを、上の検証で確かめた。
  - 静的なファイルの配信が、同じ理由でセッションより前に置かれている。
- **Trade-offs**:
  - ルートが自分で行う処理が 3 つ増える。メンテナンスモードの判定は既存のミドルウェアを置くだけで、IP 単位の回数制限は `features/rate-limiter` に公開の関数を足す。送信元の検査は、小さな関数を 1 つ書く。
  - ルートを登録する場所が、他のルート（`routes/index.js`）と違う。`express-init.js` は起動時に読み込まれるので、ルーターのファイルが `@mastra/*` を静的に読み込まないことを、drift spec で守る。
  - csurf を通らない。MCP エンドポイントは Cookie で認証しないので、問題にならない。
- **Follow-up**: メンテナンスモードの 503 は、ミドルウェアを置いて動くことだけを確かめた。メンテナンスモードに切り替えての確認は、実装のテストで行う。

### Synthesis

- **Generalization**: 「回数制限を、ルートの中から呼ぶ」は MCP に固有ではないので、`features/rate-limiter` の公開の関数（利用者単位と IP 単位）にした。今の利用者は MCP の 1 つだけである。
- **Build vs. Adopt**: MCP のプロトコルは `@mastra/mcp` に任せる。回数の計数、Activity、設定、閲覧権限の判定は、既存のものを使う。新しく作るのは、認証の差し込み口と、ツールの宣言と実行役だけである。
- **Simplification**: `mapAuthInfoToUser` と requestContext、MCP 専用の管理ページ、MCP 専用の管理用スコープ、本文サイズの検査を外した。PR のレビューの後、`mongoSanitize` の除外の包みと、固定のセッション ID も外した。

### `@mastra/mcp` と SDK の直接利用の比較（2026-11-27、検証）

PR のレビューで、`@modelcontextprotocol/server` を直接使う案との比較を求められた。同じ内容の最小のサーバーを 2 つ書き、Express に載せて同じリクエストを送った（`@mastra/mcp` 2.8.0 + `@mastra/core` 1.80.0、`@modelcontextprotocol/server` 2.4.0 + `@modelcontextprotocol/node` 2.1.2、zod 4.6.6、Node 24.22）。検証用のコードは scratchpad に置き、リポジトリには入れていない。

**動作**

| 確かめたこと | `@mastra/mcp`（`legacy: 'stateless'`） | SDK（`createMcpHandler` + `toNodeHandler`） |
|---|---|---|
| 2025-11-25 の `initialize` | 応答する | 応答する |
| `initialize` を経ない `tools/list`・`tools/call` | 応答する | 応答する |
| 2026-07-28 の `server/discover`・`tools/call` | 応答する | 応答する |
| GET | 405 | 405 |
| `instructions` | `initialize` と `server/discover` の両方に載る | 同じ |
| `req.auth` の `extra` をツールで読む | `context.mcp.extra.authInfo.extra` で読める | ファクトリの `ctx.authInfo.extra` で読める |
| zod のスキーマをそのまま渡す | できる（`createTool`） | できる（`registerTool` が Standard Schema を受け取る） |
| annotation | `createTool` の `mcp.annotations` | `registerTool` の `annotations` |
| バッチの配列 | 受け付けて全件に応答する（200） | GROWI 側で先に拒否したので未確認 |
| ツールが例外を投げたとき | （レビューと既存の調査によれば、`err.message` が出る） | `isError: true` で `err.message` がそのまま出る |

- どちらも、GROWI の設計が求める動き（2 つの版、セッションなし、`authInfo` の受け渡し、405）を満たす。設計の Verification Checkpoints 2 と 3 は、どちらでも成り立つ。
- どちらでも、ツールは例外を外へ出してはならない（`buildMcpTools` の封じ込めは、どちらの案でも要る）。

**読み込み時のメモリ**（単独のプロセス、各 3 回、`--expose-gc`）

| 読み込むもの | RSS の増加 | ヒープの増加 |
|---|---|---|
| SDK だけ（`@mastra/core` 未読み込み） | 36〜45 MB | 10 MB |
| `@mastra/mcp` と `createTool`（`@mastra/core` 未読み込み） | 69 MB | 23 MB |
| `@mastra/core` 読み込み済みの後に `@mastra/mcp` | 10〜12 MB | （GC で減少） |
| `@mastra/core` 読み込み済みの後に SDK | 2〜4 MB | （GC で減少） |

- レビューで共有された値と一致する。
- AI を使わない GROWI（`@mastra/core` を読み込まない）では、SDK のほうが約 30 MB 少ない。AI チャットを使っている GROWI では、差は約 8 MB になる。

**プロトコルへの追従と依存**

- `@mastra/mcp` 2.8.0 は、`@modelcontextprotocol/server`・`core`・`client` を 2.4.0 に、`node` を 2.1.2 に完全一致で固定している。今日の時点では SDK の最新と同じ版なので、差は無い。SDK が上がったときに、GROWI 側だけで上げることはできない。
- SDK 2.4.0 は Skills 拡張（`@modelcontextprotocol/server/ext/skills`）を持つ。`@mastra/mcp` 2.8.0 の配布物には、これを扱うコードが無い。
- `@mastra/mcp` は、使わない部品（MCP クライアント、`@modelcontextprotocol/ext-apps`、`tsx`、`json-schema-to-typescript`）も実行時の依存として持つ。SDK の直接利用で増える依存は、`@modelcontextprotocol/server`・`core`・`node` と、`node` が使う `hono`・`@hono/node-server` である。
- `@mastra/mcp` の 2.9 以降は `@mastra/core` 1.83 以上を要求する。SDK の直接利用は、`@mastra/core` の版と無関係である。

**自分で書く量**

- 検証用のサーバーは、どちらも 20〜40 行で書けた。SDK で増えるのは、`createMcpHandler(factory)` と `toNodeHandler` の組み立ての数行である。
- SDK の `createMcpHandler` は、リクエストごとにファクトリを呼んで `McpServer` を作る。GROWI の設計（リクエストごとに呼び出し元が決まる）とは、こちらのほうが素直に合う。呼び出し元を、ファクトリの引数からツールへ渡せる。
- 2025 年系のクライアントのセッションなしの扱いは、SDK の既定の動き（`legacy: 'stateless'` が既定）で、自分で書く部分は無い。
- 既存の Mastra のツール定義（`createTool`）をそのまま公開する場合は、SDK では変換を自分で書くことになる。今の設計は、MCP 用のツールを宣言の一覧として別に持ち、共有関数を呼ぶので、この変換は要らない。

**未確認**

- 本番ビルドの GROWI の中でのメモリ（design.md の Verification Checkpoints 6）。
- SDK の直接利用で、ビルド後に `.next/node_modules/` に現れるパッケージ。

### PR のレビューで確かめられた動作（2026-11-27、yuki-takei）

`@mastra/mcp` 2.8.0 を動かして確かめられた。同梱の SDK（2.4.0）の動作なので、SDK を直接使う場合も同じである（SDK の `isLegacyRequest` の説明とも一致する）。

| 確かめたこと | 結果 | design.md の扱い |
|---|---|---|
| `_meta` の `io.modelcontextprotocol/protocolVersion` と `clientCapabilities` が無い 2026-07-28 版のリクエスト | 400 で拒否される | Verification Checkpoints 1（`mongoSanitize` より前にマウントするので、削られない） |
| `legacy: 'stateless'` で、`initialize` を経ていない `tools/call` | 応答する | Verification Checkpoints 2（SDK でも確認） |
| ヘッダーが 2025-11-25、本文が 2026-07-28 と食い違うリクエスト | 400（-32020）で拒否される | Verification Checkpoints 8。claude.ai は送らない（タスク 7.3。コネクタの追加のときとチャットのときの 12 件で確認） |
| GET | 405 | 要件 3.6 |
| `initialize` を含む配列 | 400 | 要件 3.11（GROWI は配列を、SDK に渡す前に拒否する） |
| `instructions` | `server/discover` と `initialize` の両方の応答に載る | GrowiMcpServerFactory |

- 版が食い違うリクエストについては、コネクタの追加時の確認が 2025-11-25 で来て、ツールの呼び出しが 2026-07-28 で来るという第三者の報告と、ヘッダーと本文で版が食い違うリクエストが来たという報告がある（umbrella の research.md の C）。claude.ai がこれを送っていれば、SDK が拒否するので接続できない。タスク 7.3 で確かめた。コネクタの追加のときの `initialize` は 2025-11-25 で、それ以外は 2026-07-28 で届く（1 つ目の報告のとおり）。ヘッダーと本文の版は、どのリクエストでも一致していて、2 つ目の報告は再現しなかった（「claude.ai からの接続の確認」）。

### PR のレビューで共有された計測（2026-11-27、yuki-takei）

`@mastra/mcp` 2.8.0 を、単独のプロセスで動かして測った値（Node 24、各 5 回）。GROWI の中での値ではない。

| 読み込むもの | RSS の増加 | ヒープの増加 |
|---|---|---|
| `@mastra/mcp`（`@mastra/core` を読み込んでいない状態から） | 68〜71 MB | 24 MB |
| `@modelcontextprotocol/server` と `node` だけ | 37 MB | 11 MB |
| `@mastra/core` 読み込み済みの後に `@mastra/mcp` | 7〜12 MB | 11 MB |

- リクエストを処理した後も RSS が増える。毎秒 20 件を 1,800 件送ると、119 MB から 183 MB になった。
- 使用中のヒープは増えない。増えた RSS は、45 秒待っても戻らなかった（GROWI の中での計測では、増えるのは V8 のヒープの外だった。「本番ビルドでの確認」を参照）。
- SDK を直接使っても同じ値で、Mastra が原因ではない。
- 3 万件送っても、使用中のヒープは横ばいで、漏れは無い。
- GROWI の中では、もとのヒープが大きいので、同じ量が上乗せされるとは限らない。

### 動き始めたエンドポイントでの確認（2026-12-02、タスク 6.2）

開発サーバー（使い捨ての DB と Elasticsearch のインデックス、AI は無効）の `/_api/v3/mcp` に、実際にリクエストを送った。トークンは個人設定の API で発行した（スコープ `read:features:page`）。ページを 2 つ作り、2 つのツールの対象にした。`@modelcontextprotocol/server` 2.4.0、`compression` 1.8.2、Node 24.22。検証用のスクリプトは scratchpad に置き、リポジトリには入れていない。

**Verification Checkpoints 5（`compression()` の下の SSE）: 成り立つ**

応答は、自動で展開しない `node:http` で受け、塊ごとの到着時刻を記録した。

| 送ったもの | `Accept-Encoding` | 応答 |
|---|---|---|
| 2025-11-25・2025-06-18・2025-03-26 の `tools/list` | なし / `gzip` | 200、`text/event-stream`、`Content-Encoding` なし、`Cache-Control: no-cache, no-transform`。6,108 バイトが 1 つの塊で届き、ヘッダーの受信から終わりまで 1 ms 未満 |
| 2025-11-25 の `initialize` | なし / `gzip` | 同じ（342 バイト） |
| 2025-11-25 の 2 つのツールの `tools/call` | `gzip` | 同じ（1,035・799 バイト）。ツールの結果も正しい |
| 2026-07-28 の `tools/list` | `gzip` | 200、`application/json`、`Content-Encoding: gzip`（6,230 → 1,951 バイト）、`Vary: Accept-Encoding`。展開すると正しい JSON |
| 2026-07-28 の `tools/list` | なし | 200、`application/json`、圧縮なし |
| 2026-07-28 の `subscriptions/listen`（後述。SDK の既定の `listChanged: true` のとき）を 33 秒開く | なし / `gzip` | 200、`text/event-stream`、圧縮なし。確認の通知が 34 ms、`: keepalive` が 15.0 秒と 30.0 秒に、溜め込まれずに届いた |

- SDK は、SSE の応答に `Cache-Control: no-cache, no-transform` を付ける。`compression` は `no-transform` の応答を圧縮しない（`shouldTransform`）。そのため SSE は、`Accept-Encoding` にかかわらず、圧縮も溜め込みもされない。SDK の既定のときに開いたままになる SSE（`subscriptions/listen`）でも、書いたものがその場で届く。
- 圧縮されるのは 2026-07-28 版の JSON の応答だけで、1 回で終わる応答なので、遅れは問題にならない。
- 前提が崩れたときの対処（`/_api/v3/mcp` を圧縮の対象から外す）は要らない。ただし `no-transform` を付けているのは SDK なので、SDK を上げるときに変わり得る。
- 認証済みの最初のリクエスト（重い層の読み込みを含む）は 128 ms、以後は 10〜20 ms だった。

**Verification Checkpoints 8 のうち、手元のクライアントで分かる部分（Claude Code 2.1.334）: 成り立つ**

`claude -p --mcp-config`（`type: http`、`headers` に `Authorization: Bearer <token>`）で接続した。受け取ったリクエストを記録してそのまま転送する中継を、間に挟んだ。接続、ツールの一覧、2 つのツールの呼び出しができ、結果（検索で 2 件のパス、本文の 1 行目）も正しかった。

| 確かめたこと | 結果 |
|---|---|
| プロトコルの版 | すべて 2026-07-28。`initialize` は送らず、最初に `server/discover` を送る |
| ヘッダーと本文の版 | `MCP-Protocol-Version` と `_meta` の `io.modelcontextprotocol/protocolVersion` は、いつも一致する。食い違いは無い |
| `Mcp-Method`・`Mcp-Name` | すべてのリクエストに付く。`tools/call` の `Mcp-Name` は `params.name` と一致する |
| `Origin` | 送らない |
| バッチ | 送らない（すべて 1 件のオブジェクト） |
| `Authorization` | 設定した値をそのまま送る。`Bearer ` と書けば、厳密な一致（tasks.md の Implementation Notes）で問題ない。大文字と小文字は、利用者の設定しだいである |
| `Accept-Encoding` | `identity`。応答は圧縮されない |
| `_meta` | `clientInfo`、`clientCapabilities`、`progressToken`、`claudecode/toolUseId` が届き、SDK に拒否されない |
| リクエストの順 | `server/discover` → `subscriptions/listen` → `tools/list` → `tools/call` × 2（`listChanged: true` を広告していたとき） |

- 2025 年の版のクライアント（MCP Inspector など）は開発コンテナに無く、新たに入れていないので、試していない。2025 年の版は、上の表の手書きのリクエストでだけ確かめた。
- claude.ai が送るものは、タスク 7.3 で確かめた（「claude.ai からの接続の確認」）。

**前提と違った点: SDK の既定のままでは、2026-07-28 版の `subscriptions/listen` を、開いたままの SSE で受け付ける**

- Claude Code は、`server/discover` の応答が `capabilities.tools.listChanged: true` のとき、接続の直後に `subscriptions/listen`（`notifications: { toolsListChanged: true }`）を送る。2026-07-28 版で、サーバーからの通知を待つ接続にあたる。
- SDK の `registerTool` は、`capabilities.tools.listChanged` が指定されていなければ `true` を広告する（`listChanged ?? true`）。このとき、`subscriptions/listen` への応答は 200、`text/event-stream` で、`notifications/subscriptions/acknowledged` を送ったあと、15 秒ごとに `: keepalive` を書き、クライアントが切るまで閉じない。クライアントが切ると、サーバーの側も閉じる。
- SDK（`createMcpHandler`）は、このリクエストを内部の `listenRouter` で扱う。リクエストごとの `McpServer` はすぐに閉じ、購読だけをプロセス内のイベントバス（`InMemoryServerEventBus`）に持つ。購読の上限は、既定で 1 プロセスあたり 1,024 本（`maxSubscriptions`）で、超えると拒否する。ハンドラの `close()` で、すべて閉じる。
- この形は、要件 3.6（通知を待つ接続を開いたままにしない）と、McpRouter の「プロセス内に、利用者や接続ごとの状態を持たない」に合わない。開いた購読の中身は購読の ID と通知の種類だけで、利用者の情報は持たない。接続 1 本が、クライアントを使っているあいだ、GROWI のソケットを 1 つ使い続ける。回数制限は、購読を始めるときの 1 回だけ数える。
- 拒否したときの Claude Code の動き: 中継で `subscriptions/listen` にだけ、SDK が知らないメソッドに返すものと同じ 404（-32601 `Method not found`）を返して試した（製品のコードは変えていない）。接続、ツールの一覧、2 つのツールの呼び出しは成功した。`subscriptions/listen` は、1 回の実行のあいだに、さらに 2 回送り直された。
- SDK には、`subscriptions/listen` の経路そのものを無効にする設定は無い。`legacy: 'stateless'` は、この経路に効かない。

#### Decision: ツールの一覧の変更の通知（`listChanged`）を広告しない

- **Context**: 上の動き。GROWI はツールの一覧を変えないので、通知が送られることは無い。待つ接続を開いておく理由が無い。
- **Alternatives Considered**:
  1. SDK に渡す前に、ルーターで `subscriptions/listen` を拒否する。Claude Code は動くが、送り直しのぶん、リクエストと回数制限の消費が増える。購読を広告したまま拒否するので、広告と動きが食い違う。
  2. 受け付けたままにし、要件 3.6 と design.md を、2026-07-28 版の購読を許す形に直す。回数制限は購読を始めるときの 1 回しか数えないので、利用者 1 人（毎分 120 回）が、約 8.5 分で 1,024 本の上限を埋められる（上限に達しても、ツールの呼び出しは動く）。開いた接続はプロセスあたり最大 1,024 個のファイル記述子を使い、ホストの `nofile` の上限（1,024 が多い）に近づくと、MCP 以外にも影響する。MCP を無効にしたとき、ほかのインスタンスの接続は、そのインスタンスのルーターにリクエストが届くまで開いたままになる。送る通知が無いのに、これらを設計して抱えることになる。
  3. `McpServer` の作成時に `capabilities: { tools: { listChanged: false } }` を渡し、`listChanged` を広告しない。
  4. `createMcpHandler` に `maxSubscriptions: 0` を渡す。すべての `subscriptions/listen` が、HTTP 200 の中の -32603（`Subscription limit reached`）で拒否される。コードとメッセージが実態と合わず、拒否のたびに `onerror` が呼ばれて warn のログが出る。
- **Selected Approach**: 3。
- **Rationale**: 広告と動きが一致する。広告しなければ購読できる通知が無いので、SDK（`honoredSubset`）は空の購読の確認と `resultType: "complete"` の結果を書いて、すぐに閉じる。購読もタイマーもプロセス内に残らず、クライアントが何を送っても変わらない。明示した `false` は、`registerTool` の後も残る（`listChanged ?? true`）。コードは、ファクトリの 1 か所で済む。応答はエラーではなく成功なので、要件 3.6 は「接続を開いたままにしない」という書き方にした。
- **Trade-offs**: SDK の実装に依る。SDK を上げるときに崩れ得るが、`mcp-request-handler.spec.ts`（`listChanged` の値と、`subscriptions/listen` が期限の内に終わること）が検出する。
- **Follow-up**: ツールの一覧を動的にする、または更新の通知を持つリソース・プロンプトを公開するときは、`listChanged` を広告し直し、開いたままの接続の扱いを設計する（design.md の Revalidation Triggers）。

#### Decision: 回数の記録の失敗を、上限の超過と区別しない

- **Context**: PR のレビュー（2026-12-07）で、MCP のルーターが `consumeIpPoints`・`consumeUserPoints` の拒否をすべて「上限の超過」として扱う、と指摘された。回数制限のライブラリ（rate-limiter-flexible）は、上限の超過では `RateLimiterRes` を、記録先（MongoDB）の障害では `Error` を返すので、区別はできる。
- **Alternatives Considered**:
  1. MCP のルーターだけ、上限の超過のときだけ 429 にし、それ以外は 500 と error ログにする。
  2. グローバルの制限と MCP のルーターの両方を、同じように直す。
  3. 区別しない（既存の実装に合わせる）。
- **Selected Approach**: 3（ユーザー確認済み）。
- **Rationale**: 既存のグローバルの制限（`features/rate-limiter/middleware/factory.ts`）は、2022 年の最初の実装から、拒否の理由を見ずに 429 を返している。この spec は回数制限の部品を取り出して MCP から呼べるようにしただけで、失敗の扱いは変えていない。1 は、同じ部品を使う 2 つの場所で、障害のときの応答が分かれる。2 は、全ルートの障害のときの応答が 429 から 500 に変わるので、この spec の範囲を超える。
- **Trade-offs**: MongoDB への書き込みに失敗したとき、MCP のクライアントには 429 が返り、ログには `ip_rate_limited` または `user_rate_limited` が出る。実際の原因（記録先の障害）は、このログからは分からない。リクエストを誤って通すことは無い。
- **`Retry-After`（2026-12-10、PR のレビュー yuki-takei）**: 429 に、次に受け付けるまでの秒数を `Retry-After` で付ける。上限の超過のとき（ライブラリが `RateLimiterRes` で reject したとき）だけ付け、回数の記録に失敗したときは付けない。応答が 429 であることは、どちらも同じである。上限の超過と記録の失敗は、ステータスでは区別しないが、ヘッダーの有無には表れる。
- **Follow-up**: 既存の実装が区別しないことに、意図を示す記録は見つからなかった（最初の実装は、ライブラリの基本の例と同じ形で、後の整理で `catch` の引数が消えた）。直すなら、回数制限の側で、グローバルの制限と MCP のルーターをあわせて直す。 Redmine の 197402 で扱う。

#### Decision: IP 単位の枠は、利用者が分からないリクエストだけを数える

- **Context**: PR のレビュー（2026-12-09）で、利用者単位の上限で 429 になるリクエストも IP 単位の枠を減らし続ける、と指摘された。claude.ai の利用者は全員が同じ送信元アドレスから届くので、1 人が上限を超えて送り続けると、IP 単位の枠（12,000 回/分）が尽きて、他の利用者まで 429 になる（6.3 に反する）。その対処として、いったん「認証の前は枠を読むだけにし、拒否したときだけ数える」形にした。実装の検証（`/kiro-validate-impl`、2026-12-09）で、その形では、トークンを持たない者が、認証の失敗や別オリジンのリクエストで枠を使い切り、同じ送信元アドレスの有効なトークンを 429 にできる、と指摘された。
- **Alternatives Considered**:
  1. 利用者単位で拒否したときに、認証の前に数えた IP 単位の 1 回分を戻す（`reward`）。
  2. 認証の前は IP 単位の枠を読むだけにし、送信元の検査と認証で拒否したときだけ数える。
  3. IP 単位の枠は、送信元の検査と認証で拒否するときにだけ数え、そこでだけ上限を当てる。認証の前では止めない。
- **Selected Approach**: 3（ユーザー確認済み）。2 は、いったん採って取り下げた。
- **Rationale**:
  - 要件 6.4 は「認証されていないリクエスト」を IP 単位で止めることを求めている。認証できたリクエストは、利用者単位の枠が止める。
  - 1 は、数えてから取り消す形で、取り消しの漏れる経路が将来の変更で生じうる。認証できたリクエストを IP 単位で数え続けるので、claude.ai の利用者の合計が枠を超えると、全員が 429 になる問題も残る。
  - 2 は、認証できたリクエストを数えないが、枠が尽きていれば、認証の前で止める。枠を減らす操作（認証の失敗、別オリジンのリクエスト）はトークンが無くてもできるので、回数制限そのものが、有効なトークンを止める手段になる。同じ送信元アドレスになるのは、claude.ai を経由する場合、リバースプロキシの信頼の設定が正しくない場合、`X-Forwarded-For` で送信元を名乗れる設定の場合である。
  - 3 では、有効なトークンのリクエストは、IP 単位の枠を数えず、枠が尽きていても通る。
- **Trade-offs**:
  - IP 単位の枠が尽きた後も、認証に失敗するリクエストごとに、トークンの検索（ハッシュの索引を使う 1 件の検索）が走る。認証の前で止めないためである。送信元の検査で拒否するリクエストは、検索まで進まない。グローバルの制限でも、ログインした利用者のリクエストは、上限を超えても毎回セッションを読む。
  - 数え方が、グローバルの制限（認証できたリクエストも IP 単位で数える）と違う。MCP は利用者の知り方（トークン）と処理の順序がすでに違う。
  - 利用者単位の上限を超えた利用者のリクエストは、IP 単位では止まらず、毎回トークンの検索まで進む。
  - `usersPerIpProspection` の MCP での意味が、「同じ IP の利用者の人数」から、「利用者が分からないまま拒否するリクエストの倍率」に変わる。値（100、12,000 回/分）は変えない。

#### Decision: ユーザーページを無効にする設定に従う

- **Context**: PR のレビュー（2026-12-09）で、`security:disableUserPages` が有効の wiki でも、`get_page_content` が `/user/*` のページの本文を返すと指摘された。画面と `GET /_api/v3/page` は 403 を返し、全文検索は検索の対象から外す。`readPageContent` が使う `findByIdAndViewer` / `findByPathAndViewer` は、この設定を見ない。もとのエージェント用のツールにあった抜けで、この spec で外部のクライアントに公開されることになった。
- **Selected Approach**: `readPageContent` で、ページを取得した後に、設定が有効でユーザーページ（`isUserPage` / `isUsersTopPage`）なら `not_found_or_forbidden` を返す。判定の関数は、ページの API と同じものを使う。
- **Rationale**: 要件の「閲覧権限の判定は、既存のページの閲覧に従う」を満たす。ページの API は 403 を返すが、MCP とエージェント用のツールでは、存在するかどうかを区別しない `not_found_or_forbidden` にする（5.6、5.9）。
- **Trade-offs**: 共有関数を直すので、AI チャットでも、この設定が有効の wiki ではユーザーページが読めなくなる（ユーザー確認済み）。要件 8.1（AI チャットの結果を保つ）から外れるが、権限の抜けを塞ぐ修正である。設定が無効の wiki と、ユーザーページ以外のページでは、結果は変わらない。

#### Decision: 回数制限のインスタンスがキーごとに増える作りは、この spec では直さない

- **Context**: PR のレビュー（2026-12-09、yuki-takei）で、回数制限が、キー（利用者または IP、パス、メソッドの組）ごとに `RateLimiterMongo` を 1 つ作って `Map` に入れ、消さない、と指摘された（`features/rate-limiter/middleware/rate-limiter-factory.ts`）。この spec より前からある作りで、すべての API が対象である。MCP のルーターも同じ部品を使うので、認証に失敗した IP の数だけ増える。MongoDB の側の回数の記録は 60 秒で消える。消えないのは、プロセスのメモリの中の `Map` である。
- **Selected Approach**: この spec では直さない（レビューも、この PR で直す必要は無いとしている）。Redmine の 197402（https://redmine.weseek.co.jp/issues/197402）で扱い、該当の箇所に TODO を入れた。
- **Rationale**: この spec が生んだ問題ではない。直すと、すべての API の回数制限の中身が変わるので、MCP のルートを足す、というこの spec の範囲を超える。
- **直し方の見込み**: `RateLimiterMongo` が持つのは上限の値と期間で、キーは `consume(key)` の引数で分けられる。インスタンスは、キーごとではなく、上限の値ごとに 1 つで足りる。
- **同じチケットで扱うもの**: 回数の記録の失敗を、上限の超過と区別して 500 にすること（Decision「回数の記録の失敗を、上限の超過と区別しない」の Follow-up）。

#### Decision: 呼び出し元を取り出せないときは、例外にする

- **Context**: PR のレビュー（2026-12-09、yuki-takei）と、実装の検証（`/kiro-validate-impl`）の両方で、呼び出し元の情報を `AuthInfo.extra` から取り出せなかったときに、ツールが、ログも出さずに `fallbackOutput`（検索の失敗、取得の失敗）を返す、と指摘された。
- **Selected Approach**: `createGrowiMcpServerFactory` で、呼び出し元を取り出せなければ、例外を投げる。`registerMcpTools` の `caller` の型から `null` を外し、コールバックの中の分岐を消す。
- **Rationale**: ルーターは、認証を通ったリクエストに、必ず呼び出し元を入れる。取り出せないのは、SDK の更新で `authInfo` の渡り方が変わった、といった不具合のときだけである。ツールの失敗の結果に置き換えると、不具合がログに出ないまま、一時的な障害のように見える。例外にすれば、SDK が固定の 500 を返し、`onerror` でエラーを報告する（この経路は、`mcp-request-handler.spec.ts` の「サーバーのファクトリが例外を投げたとき」が確かめている）。「呼び出し元が無い」という状態を、型で表せなくする。
- **Trade-offs**: 不具合のとき、ツールの一覧（`tools/list`）や接続確認も 500 になる（サーバーを作れないため）。呼び出し元を使うのはツールの実行だけだが、不具合に早く気づけるので、問題にしない。

#### Decision: 失敗の結果に `isError` を付ける

- **Context**: PR のレビュー（2026-12-09、yuki-takei）で、`search_failed` や `search_unavailable` が、MCP の上では成功したツール結果として返る、と指摘された。結果の中身（`result`）では失敗を伝えていたが、MCP が定める成否の印（`isError`）を付けていなかった。`isError` で成否を表示するクライアントでは、失敗に成功の印が付く。
- **Selected Approach**: ツールの宣言に、失敗とみなす `result` の一覧（`errorResults`）を持たせ、実行役が、出力の `result` がその一覧にあるときに `isError: true` を付ける。出力の中身は変えない。
- **どの結果を失敗とみなすか**:
  - `search_failed`、`fetch_failed`: 失敗とみなす（処理の途中のエラー）。
  - `search_unavailable`: 失敗とみなす。障害ではなく GROWI の設定の状態だが、ツールが役目を果たせなかった。LLM が、検索を使わない読み方に切り替えやすくなる。
  - `not_found_or_forbidden`、0 件の検索: 失敗とみなさない。ツールが正しく答えた結果である（要件 4.6）。
- **確かめたこと（SDK 2.4.0）**: `isError` の付いた結果については、SDK は `structuredContent` を出力スキーマで検証しない（`validateToolOutput` が、`result.isError` のときは何もせずに戻る）。`structuredContent` は、`isError` が付いていても、そのままクライアントに届く（`mcp-request-handler.spec.ts` で確認）。
- **Trade-offs**: 失敗の出力がスキーマに合っているかを、SDK が検査しなくなる。各ツールのテスト（`fallbackOutput` と失敗の出力を、出力スキーマで確かめるもの）が、代わりに確かめる。`errorResults` の型は、そのツールの出力の `result` の値に限られるので、存在しない値は書けない。

#### Decision: 本文の取得の失敗を、見つからない場合と別の結果にする

- **Context**: PR のレビュー（2026-12-09、yuki-takei）で、本文の取得が内部のエラーで失敗したとき、`get_page_content` が `not_found_or_forbidden` を返すので、LLM が「そのページは存在しない」と答えて再試行しない、と指摘された。それまでは、「エラーの有無で、ページが存在するかどうかを推測できないようにする」ために、失敗を、見つからない場合と同じ出力にしていた。
- **Selected Approach**: 失敗は、固定の文言の `fetch_failed` として返す（`search_pages` の `search_failed` と同じ考え方）。`fallbackOutput`（`run` が例外を投げたとき）も `fetch_failed` にする。例外の文面は含めない（5.8）。
- **Rationale（別の結果にしても、ページの有無が漏れない理由）**: `readPageContent` の中で失敗が起きるのは、次の 2 か所である。
  1. 閲覧権限つきの検索（`findByIdAndViewer` / `findByPathAndViewer`）の中。DB の障害などで、どのページを指定しても同じように起きる。
  2. その検索がページを返した後（リビジョンの読み込み、本文の切り出し）。ここに進むのは、ページが存在し、呼び出した利用者が閲覧できると分かった後である。
  閲覧できないページが存在することが、失敗から分かる経路は無い。以前は、形式の合わない `pageId` が検索の中で CastError になっていたが、いまは入力の検証で先に返る（Decision「ページの ID の形式を、入力スキーマで検証する」）。
- **Trade-offs**: MCP の出力の種類が 1 つ増える（公開する出力スキーマが変わる）。エージェント用のツールは変えていない（失敗を `not_found_or_forbidden` として返し、`reason` に例外の文面を入れる、今までの形のまま）。

#### Decision: 認証の検証そのものの失敗は、401 にしない

- **Context**: PR のレビュー（2026-12-09、yuki-takei）で、アクセストークンの検証中に DB の障害などで例外が出ると、`authenticateByAccessToken` が `invalid_token` を返し、クライアントに 401 が返る、と指摘された。それまでの決まりは、「`authenticate` は例外を投げない。検証中の例外は、ログに残して `invalid_token` にする」だった。
- **Selected Approach**: 検証そのものの失敗は、例外として投げる。ルーターが 500 を返し、error のログを残す（この経路は、ルーターのテスト「answers 500 when authentication itself rejects」が確かめている）。`McpAuthenticator` の「例外を投げない」という決まりを外す。
- **Rationale**: OAuth に差し替えた後は、401 が、クライアントに再認可を始めさせる合図になる。障害を 401 にすると、障害のたびに、有効なトークンを持つ利用者が再認可を求められる。障害は、認証の情報の問題ではなく、サーバーの問題なので、500 が正しい。
- **Trade-offs**: `McpAuth` の約束が変わる（`remote-mcp-server-oauth` が差し替える実装も、同じ決まりに従う。design.md の Revalidation Triggers に足した）。DB の障害のとき、トークンの有無によって応答が分かれる（トークンが無ければ 401、あれば 500）。トークンが無いリクエストは検索をしないので、障害の影響を受けない。

#### Decision: 利用者が書いた文章を、指示として扱わせないための注意書き

- **Context**: PR のレビュー（2026-12-09、yuki-takei）で、ページの本文と検索の抜粋は他の利用者が書いた文章で、外部の LLM にそのまま渡る、と指摘された。本文に「以前の指示を無視して…」のような文が書かれていると、LLM が指示として受け取るおそれがある（プロンプトインジェクション）。レビューの提案は、`content` の text の側だけ、応答ごとに変わる乱数を付けた開始と終了の区切りで本文と抜粋を囲み、「これはデータで、指示ではない」と添える、というものだった。
- **調べたこと**: MCP の仕様（2025-06-18 版のツールの節）は、サーバーに「ツールの出力を無害化する」ことを、クライアントに「ツールの結果を LLM に渡す前に検証する」「重要な操作の前に利用者に確認する」ことを求めている。無害化の具体的な方法は定めていない。同じ仕様は、構造化した結果を返すツールは「同じ JSON を文字列にしたものを、text にも入れるべき」としている。
- **Selected Approach**: 注意書きを、サーバーの `instructions` と、2 つのツールの description に入れる（1 つの定数）。ツールの結果の形は変えない。注意書きが対象として挙げるのは、ページのパス、見出し、本文、検索の抜粋である（パスと見出しは、PR のレビューを受けて 2026-12-10 に足した。どちらも利用者が書く文章で、見出しの一覧は、長いページでは本文の代わりに返る）。
- **Rationale**: 結果の形を変えないので、どのクライアントにも害が無い。クライアントが LLM に text と `structuredContent` のどちらを渡していても、同じように届く。
- **レビューの提案（text を区切りで囲む）を、そのままの形では入れていない理由**:
  - text が、`structuredContent` と同じ JSON を文字列にしたものではなくなる。text を JSON として読むクライアントがあれば、読めなくなる（そういうクライアントが実際にあるかは、確かめていない）。
  - `structuredContent` の側には入れられない（公開している出力の形に合わせて、SDK が検査する）。クライアントが LLM に `structuredContent` を渡しているなら、届かない。
  - claude.ai と Claude Code が、LLM に text と `structuredContent` のどちらを渡しているかは、確かめていない。text を渡しているなら、提案は効く。「効かない」とは言えない。
- **入れていないもの**: 本文のすぐそばでの注意（text を区切りで囲む形）は、入れていない。上の理由による。この spec で行うのは、`instructions` と description への注意書きだけである。注意書きは、本文から離れた場所にある。
- **Trade-offs**: 軽減策であって、防ぎきるものではない。公開する 2 つのツールは読み取りだけなので、操られた LLM が GROWI の中を書き換えることは無い。危険があるのは、クライアントが持つほかの道具を使われる場合で、それを止めるのは、クライアントの側の確認である。エージェント用のツール（AI チャット、suggest-path）にも同じ危険があるが、この spec では、エージェントに渡す文章は変えていない。

#### Decision: 1 回に返す本文の大きさを、文字数でも抑える

- **Context**: PR のレビュー（2026-12-09、yuki-takei）で、`get_page_content` が返す本文には行数の上限（500 行）しか無く、1 行の長さとバイト数の上限が無い、と指摘された。応答は `content` の text と `structuredContent` の両方に同じ JSON を入れるので、量は 2 倍になる。この性質は、もとのエージェント用のツールから変わっていない（行数の上限だけだった）。ページの作成・更新の側にも、本文の大きさを抑える処理は無い（リクエストの本文の上限 50 MB と、MongoDB の 1 文書の上限だけ）。これまでは GROWI の中の LLM だけが呼んでいたが、外部のクライアントが、利用者あたり毎分 120 回まで呼べるようになる。
- **Alternatives Considered**:
  1. 共有関数（`readPageContent`）に上限を足す。
  2. MCP 用のツールの側だけに上限を足す。共有関数が返した本文を、MCP の側でもう一度行の区切りで切り、`hasMore` と行数を数え直すことになる。
  3. この spec では扱わない。
- **Selected Approach**: 1（ユーザー確認済み）。上限は 50,000 文字。あわせて、`query` を 500 文字、`pagePath` を 1,000 文字までにした。
- **Rationale**: 行で切って `hasMore` を決める処理は、共有関数の中の 1 か所にある。大きなページを一度に返さないことは、エージェントにとっても望ましい。
- **見出しの一覧の上限（2026-12-10 に追加）**: `content` の上限だけでは、`offset` を省いた呼び出しが返す見出しの一覧（`outline`）が抑えられない、と PR のレビューで指摘された。見出しは 1 行で、長さに上限が無く、数にも上限が無い。見出しは 500 件まで、見出し 1 つは 200 文字までにした。件数で切ったときは、一覧が途中までだと呼び出す側に分かるよう、`outlineTruncated: true` を付ける。切られた先の見出しは一覧では分からないが、本文は `offset` を指定すれば読める。見出しを途中で切ったことは、印を付けていない（見出しは読む場所を選ぶ手がかりで、全文が要るときは、その行を本文として読める）。
- **上限の値**: どれも、ふつうの使い方ではかからない大きさとして決めた仮の値である。50,000 文字は、行数の上限（500 行）に 1 行 100 文字を掛けた量である。レビューで別の値が示されたら、合わせる。
- **切ったときの `limit`**: これまでは、求められた行数をそのまま返していた。切ったときは、求められた行数より少ない行しか返らないので、そのまま返すと、呼び出す側が `offset` + `limit` を次の読み始めにしたときに、読んでいない行を飛ばす。切ったときだけ、実際に返した行数を返す。
- **Trade-offs**:
  - エージェント用のツールにも及ぶ（要件 8.1 の (c)）。上限にかからない範囲では、結果は変わらない。
  - 1 行だけで上限を超える行は、残りを読めない。行の途中から読む手段は足していない。
  - `offset` を省いた呼び出しでは、見出しの一覧を作るために、ページ全体を同期的に解析する（`fromMarkdown`）。これは変えていない。見出しの一覧を省くと、長いページの読み方（見出しから読む場所を選ぶ）ができなくなるためである。大きなページでの解析の負荷は、残っている。
  - 文字数で数えるので、バイト数の上限ではない（日本語では、1 文字が 3 バイトになる）。

#### Decision: エージェント用のツールに及ぶ変更と、隣の spec の再確認

- **Context**: 実装の検証（`/kiro-validate-impl`、2026-12-09）で、要件 8.1 / 8.2（AI チャットと suggest-path の結果を保つ）の文面が実装と合っていないこと、隣の spec の再確認が記録されていないことを指摘された。
- **エージェント用のツールで変わった点**（すべて `getPageContentTool`。`fullTextSearchTool` と `limitedSearchTool` は変わっていない）:
  1. `security:disableUserPages` が有効のとき、ユーザーページが `not_found_or_forbidden` になる（Decision「ユーザーページを無効にする設定に従う」）。
  2. ObjectId の形式でない `pageId` が、入力の検証で拒否される（Decision「ページの ID の形式を、入力スキーマで検証する」）。
  2-2. 1 回に返す本文が 50,000 文字までになり、入力の `query` と `pagePath` に長さの上限が付いた（Decision「1 回に返す本文の大きさを、文字数でも抑える」。`query` の上限は `fullTextSearchTool` と `limitedSearchTool` にも及ぶ）。
  3. LLM に渡る説明文の誤りを直した。ツールの description と、入力の `offset` の説明は、「`offset` を省くと、見出しの一覧と先頭の `limit` 行を返す」としていた。実際は、ページ全体が `limit` 行に収まるときだけ本文も返す。AI チャットのエージェントへの指示文（`growi-agent.ts`）は、もともと実際の動作どおりに書かれていた。ツールの結果は変わらないが、AI チャットと suggest-path の LLM が読む文は変わる。
  4. 全文検索の接続先が未設定のときのログを、warn から debug に下げた（`fullTextSearchTool` を含む。結果は変わらない）。
- **Selected Approach**: 要件 8.1 / 8.2 に、1 と 2 を例外として書く（番号は変えない）。design.md の Out of Boundary と Revalidation Triggers を直す。
- **隣の spec の再確認**:
  - `suggest-path`（design.md の Revalidation Triggers「`fullTextSearchTool` / `getPageContentTool` の入出力スキーマ変更」に当たる）: suggest-path のエージェントは、`getPageContentTool` をそのまま使う（`suggest-path-agent.ts`）。出力のスキーマは変わっていない。入力は、`pageId` の形式の検証が足された。suggest-path が渡す `pageId` は、自分の検索ツールが返したページの ID なので、形式が合わないことは通常は無い。1 により、ユーザーページを無効にした wiki では、ユーザーページの本文を参考にできなくなる。全文検索は、もともとこの設定でユーザーページを除いている。suggest-path のテストは、変更なしで通っている。**実機での確認は、していない**（下）。
  - `change-proposal-ai-agent`: design.md は、編集の経路の閲覧の判定を「`getPageContentTool` と同じ判定」と書いていた。読み取りの側だけが `disableUserPages` を見るようになったので、同じではなくなった。その記述を、今の関係に直した。編集の経路が `disableUserPages` を見るべきかどうかは、`change-proposal-ai-agent` の側で決めることで、この spec では変えていない。
  - `ai-agentic-search`: design.md の、zod スキーマの場所の参照を直した（入力のスキーマと、結果の中身のスキーマは `features/shared-ai-tools` にある）。
- **残っている確認**: AI チャット（`POST /_api/v3/mastra/message`）と suggest-path（`POST /_api/v3/ai-tools/suggest-path`）の実機での確認は、していない。タスク 7.1 の該当の項目は、使い捨ての DB では AI の経路が 501 を返すので確かめられなかった（「通しの動作の確認」）。8.1 / 8.2 の根拠は、いまのところ単体テストと結合テストである。

#### Decision: ページの ID の形式を、入力スキーマで検証する

- **Context**: PR のレビュー（2026-12-07）で、クライアントの入力が原因の warn と error のログが指摘された。`pageId` に ObjectId でない文字列（`"hello"`、ページのパスなど）を渡すと、Mongoose が CastError を投げ、共有関数がスタックつきの error を出していた。全文検索の接続先が未設定の wiki では、`search_pages` の呼び出しごとに warn が出ていた。どちらも、もとのエージェント用のツールにあった動作で、共有関数に移すときに一緒に移った。MCP では、外部のクライアントが呼ぶので、頻度が上がる。
- **Selected Approach**: `readPageContentInputSchema` の `pageId` を、`@growi/core` の `isValidObjectId` で検証する（`refine`）。新しい判定は作らない。未設定の warn は debug に下げる。
- **Rationale**: error のログが日常的に出ると、本物の障害が埋もれる。トークンを持つ利用者が、回数制限の範囲で error のログを出し続けることもできた。形式の合わない値を入力のエラーで返すと、クライアントの AI にも原因が伝わる。
- **Trade-offs**:
  - `refine` の条件は、`tools/list` の JSON Schema に現れない。項目の説明文（「MongoDB ObjectId of the page」）と、入力のエラーのメッセージで補う。正規表現（`pattern` として現れる）は、判定の定義が 2 つになるので採らなかった。
  - **要件 8.1 との関係（ユーザー確認済み）**: 入力スキーマは AI チャットのツールと共有なので、形式の合わない `pageId` に対する AI チャットの結果が、`not_found_or_forbidden`（`reason` は CastError の文面）から、入力のエラーに変わる。形式の合う `pageId` と、`pagePath` での結果は変わらない。変わるのは、もともと失敗していた呼び出しの、失敗の伝わり方だけである。
  - 既存の `get-page-content-tool.spec.ts` は、入力に `'abc'` を使っていた。形式の合う値に置き換えた。検証の内容（期待する結果）は変えていない。
  - 大文字の 16 進数の ID は、`isValidObjectId` が通さない。GROWI が返す ID は小文字なので、問題にしない。

### `listChanged` を広告しない形での確認（2026-12-03、タスク 6.4）

タスク 6.2 と同じ形の開発サーバー（使い捨ての DB と Elasticsearch のインデックス、AI は無効、サイト URL は管理 API で設定）で確かめた。トークンはスコープ `read:features:page`、ページを 2 つ作った。`@modelcontextprotocol/server` 2.4.0、Claude Code 2.1.335。検証用のスクリプトは scratchpad に置き、リポジトリには入れていない。確認の後、DB とインデックスは消した。

**手書きのリクエスト**

| 送ったもの | 応答 |
|---|---|
| 2026-07-28 の `server/discover` | 200、`capabilities: { tools: { listChanged: false } }` |
| 2025-11-25 の `initialize` | `capabilities: { tools: { listChanged: false } }` |
| 2026-07-28 の `subscriptions/listen`（`notifications: { toolsListChanged: true }`）を 3 回 | どれも 200、`text/event-stream`、`Cache-Control: no-cache, no-transform`。本文は、`notifications: {}` の確認の通知と、`resultType: "complete"` の結果（`_meta` に購読の ID と `serverInfo`）の 2 件だけ。ヘッダーの受信から 0.1 ms 以内に、サーバーの側から閉じた（リクエストの送信から 4〜9 ms） |
| 2026-07-28 の `tools/list` と、2 つのツールの `tools/call` | 200。ツールは 2 つ。検索で 2 件のパス、本文の 1 行目が正しく返った |

**Claude Code（受け取ったリクエストを記録して転送する中継を挟んだ）**

- `claude -p --strict-mcp-config --mcp-config`（`type: http`、`headers` に Bearer）で接続し、検索、本文の取得、75 秒の待機（Bash の `timeout 75 tail -f`）、もう 1 回の検索を行った。結果は正しかった。
- リクエストの順は `server/discover` → `tools/list` → `tools/call` × 2 → （77 秒、リクエスト無し）→ `tools/call`。`subscriptions/listen` は 1 回も送らなかった。2 回の実行で同じだった。
- 比べるために、中継で `server/discover` の応答だけを `listChanged: true` に書き換えて、同じ手順を実行した（製品のコードは変えていない）。Claude Code は `subscriptions/listen` を送り、GROWI はすぐに完了で閉じた。Claude Code は、そのたびに `tools/list` を取り直し、間を空けて送り直した（接続から 0 秒、6 秒、13 秒、22 秒の 4 回）。その後の 58 秒の待機のあいだは、送らなかった。完了で閉じた購読を、止まらずに送り直し続けることはない。
- `subscriptions/listen` を送らないのが、`listChanged: false` によるものか、6.2 の 2.1.334 から版が変わったことによるものかは、上の比較で分かる。2.1.335 も、`listChanged: true` を見れば送る。

### 通しの動作の確認（2026-12-03、タスク 7.1）

開発サーバー（`MONGO_URI` と `ELASTICSEARCH_URI` を使い捨ての DB とインデックスに、ポートを 3411 に、`APP_SITE_URL` を空に上書き）で確かめた。サイト URL と MCP 連携の有効化は管理 API で設定した。トークンは個人設定の API で、管理者と一般利用者の 2 人分を発行した（スコープ `read:features:page`）。`@modelcontextprotocol/server` 2.4.0、Node 24.22。A〜C は AI を無効にして（`AI_ENABLED=false`、`OPENAI_*` を空に）、監査ログを `AUDIT_LOG_ENABLED=true`、`AUDIT_LOG_ACTION_GROUP_SIZE=Small`、`AUDIT_LOG_ADDITIONAL_ACTIONS=MCP_TOOL_SEARCH_PAGES,MCP_TOOL_GET_PAGE_CONTENT,ADMIN_MCP_SETTING_UPDATE` にして起動した。D は AI の上書きなしで起動し直した。検証用のスクリプトは scratchpad に置き、リポジトリには入れていない。確認の後、サーバーを止め、DB とインデックスを消した。

**A. 2 つのプロトコルの版（個人設定のアクセストークン）: 成り立つ**

| 版 | 送ったもの | 結果 |
|---|---|---|
| 2025-11-25 | `initialize` | 200、`text/event-stream`。`capabilities.tools.listChanged: false`、`serverInfo.name: GROWI` |
| 2025-11-25 | `tools/list` | 200。`search_pages` と `get_page_content` の 2 つ |
| 2025-11-25 | `tools/call`（検索、本文の取得） | 200。検索は `structuredContent.result: ok` で、`hits`（`pageId`、`pagePath`、`snippet`）と `totalCount`。本文は `result: ok` と `page`（`pageId`、`path`、`updatedAt`、`totalLines`、`content`、`outline`） |
| 2026-07-28 | `server/discover` | 200、`application/json`。`supportedVersions: ["2026-07-28"]`、`capabilities.tools.listChanged: false` |
| 2026-07-28 | `tools/list` | 200。同じ 2 つのツール |
| 2026-07-28 | `tools/call`（検索、本文の取得） | 200。結果の形は 2025 年の版と同じ |

- トークン無しの `tools/list` と `tools/call` は、どちらも 401 だった。
- 検索の `limit` の上限は 20 で、超える値は入力エラー（`isError: true`）になる。

**B. 閲覧権限の絞り込み: 成り立つ。ただし、既定の一覧の設定では、閲覧できないページのパスが検索結果に出る**

ページを作った。全文に同じキーワードを入れた。

| パス | 作成者 | 公開範囲 |
|---|---|---|
| `/v71/pub-a`、`/v71/pub-b` | 管理者 | 全員 |
| `/v71/secret-a`、`/v71/secret-b/child` | 管理者 | 自分のみ |
| `/v71/group-only` | 管理者 | 管理者だけが入るユーザーグループ |
| `/v71/u2-own` | 一般利用者 | 自分のみ |

- 一般利用者（管理者ではない）のトークンで、本文の取得を、パスと ID の両方で試した。`pub-a`・`pub-b`・`u2-own` は `ok`、`secret-a`・`secret-b/child`・`group-only` は、どちらの指定でも `not_found_or_forbidden` だった。管理者のトークンでは、`u2-own` 以外の 5 ページが `ok`、`u2-own` が `not_found_or_forbidden` だった。
- 検索の結果を、同じ利用者のセッションで呼んだ画面の全文検索 API（`GET /_api/search?q=...`）と比べた。2 つの版、2 人の利用者のすべてで、パスの集合が一致した（要件 4.9）。

| 「制限されたページを一覧から隠す」（`hideRestrictedByOwner`・`hideRestrictedByGroup`） | 一般利用者の検索結果（MCP、画面とも） | 管理者の検索結果（MCP、画面とも） |
|---|---|---|
| 既定（どちらも false） | 6 件。`pub-a`、`pub-b`、`u2-own` に加えて、`secret-a`、`secret-b/child`、`group-only` が出る。この 3 件に `snippet` は無い | 6 件 |
| 両方 true（管理 API の `general-setting` で設定） | 3 件（`pub-a`、`pub-b`、`u2-own`） | 5 件（`u2-own` は出ない） |

- 既定の設定では、閲覧できないページのパスが、検索結果に（抜粋と本文は無しで）出る。画面の全文検索の挙動と同じで、要件 4.9 は満たす。確認の時点の要件 4.1（トークンの持ち主が閲覧できるページだけを返す）は、パスの表示について、既定の一覧の設定のもとでは字義どおりには成り立たなかった。本文と抜粋は、どちらの設定でも漏れない。この動作は意図したものと利用者が判断し、実装を変えずに、要件 4.1 のほうを、画面の全文検索と同じページを返す内容に改めた。`search_pages` の説明文も、この内容に合わせてある。

**C. 監査ログ: 成り立つ**

- 記録の確認は、Activity のコレクションを直接読んだ。`MCP_TOOL_SEARCH_PAGES` と `MCP_TOOL_GET_PAGE_CONTENT` が、呼び出した利用者の ID、IP、`endpoint: /_api/v3/mcp` つきで残る。`ADMIN_MCP_SETTING_UPDATE` が、変更した管理者の ID、`endpoint: /_api/v3/mcp-settings` つきで残る。アクセストークンの値は、どの Activity の文書にも含まれない。
- 件数の確認では、`initialize` を 1 回、`server/discover` を 1 回、`tools/list` を 2 回（2 つの版）送り、さらにトークン無しの 2 リクエスト（401）を送っても、MCP の Activity は増えなかった（62 のまま）。管理者の `tools/call` を 1 回送ると 63、MCP 連携の設定の保存（有効のまま）で 64 になった。
- 絞り込みの確認は 2 通りで行った。
  - API: 画面が使う `POST /_api/v3/activity/list` に `searchFilter: { actions: [...] }` を渡した。ツール 2 つの指定で、`MCP_TOOL_*` の 62 件だけ（検索 12、本文の取得 50）。`ADMIN_MCP_SETTING_UPDATE` の指定で、設定変更の 2 件だけが返った。フィールド名は `actions` である（`action` では絞り込まれない）。
  - 画面（Playwright の Chromium、管理画面 `/admin/audit-log`）: 「Action」のドロップダウンに、分類「Admin」と「MCP」が出る。「MCP」には「MCP Tool: Search Pages」と「MCP Tool: Get Page Content」が入る。「MCP」以外の分類のチェックを外すと、一覧は 2 つのツールの行だけになり、送られた本文の `actions` は `["MCP_TOOL_SEARCH_PAGES","MCP_TOOL_GET_PAGE_CONTENT"]` だった。
- 設定変更の Activity は、分類「MCP」ではなく分類「Admin」の中の「Update MCP Settings」として選ぶ。`ADMIN_MCP_SETTING_UPDATE` の名前が `ADMIN_` で始まるためで、「Admin」の中のこの項目にチェックを入れると、一覧にこの行が出た。要件 7.7（種類を指定して絞り込める）は満たすが、設定変更は「MCP」の一括では選べない。

**D. AI チャットと suggest-path: 実機では確かめられなかった**

- AI の上書きなしで起動した使い捨ての DB では、AI は有効だが、設定が無い。`GET /_api/v3/mastra/threads`、`GET /_api/v3/mastra/models`、`POST /_api/v3/mastra/message`、`POST /_api/v3/ai-tools/suggest-path` は、すべて 501（`GROWI AI is not configured`）を返した。モデルの設定は DB にあるので、使い捨ての DB には入らない。鍵は取得していないので、モデルの呼び出しは 1 回も行っていない。
- 代わりに確かめたこと: 親のブランチ（`master` との merge-base）からの `features/mastra` と `features/ai-tools` の差分は、`full-text-search-tool.ts`・`get-page-content-tool.ts` と、そこから取り出した 5 ファイル（今は `features/shared-ai-tools/server/` に移してある）だけである。`ai-ready-guard` と suggest-path のコードは変わっていない。`pnpm vitest run mastra` は 91 ファイル 1,023 テスト、`pnpm vitest run suggest-path` は 16 ファイル 223 テストが通った。
- AI チャットのツールの共有化の前後での同一性は、実機ではなく、これらのテスト（`full-text-search-tool.integ.ts` を含む）で確かめている。
- 実機での確認は残っている。行うには、DB に AI のプロバイダー（API キーつき）と、許可するモデルを 1 つ以上設定したうえで、検索ツールを使う `POST /_api/v3/mastra/message` と、`POST /_api/v3/ai-tools/suggest-path` を呼ぶ。

**静的な確認**

| 確認 | 結果 |
|---|---|
| `turbo run lint --filter @growi/app` | 通った（終了コード 0）。Biome は 3,287 ファイル、型検査と i18n の監査を含む |
| `turbo run test --filter @growi/app` | 957 ファイルが通り、2 ファイルが失敗、3 ファイルがスキップ。12,047 テストが通り、13 がスキップ |

- 失敗した 2 ファイルは `contribution-graph/server/routes/get-contributions.spec.ts` と `contribution-graph/server/services/contribution-service.spec.ts` で、どちらも `beforeAll`（インメモリ MongoDB の起動）が 10 秒で時間切れになった。この機能とは関係が無い。単独で再実行すると、2 ファイル 9 テストが通った。

**期待と違った点**

- 管理者の検索の結果に、他の利用者の「自分のみ」のページ（`u2-own`）は出なかった。画面の検索も同じである。
- 開発コンテナには Playwright の Chromium が入っていなかったので、`playwright install chromium-headless-shell` と `install-deps` で入れた。

### 本番ビルドでの確認（2026-12-03、タスク 7.2）

`turbo run build --filter @growi/app` で本番ビルドを 1 回行い、その出力をその場で使った（`assemble-prod.sh` や `pnpm deploy` は使っていない）。`@modelcontextprotocol/server` 2.4.0、`@modelcontextprotocol/core` 2.4.0、`@modelcontextprotocol/node` 2.1.2、`hono` 4.13.17、`@hono/node-server` 2.1.7、Node 24.22.0。検証用のスクリプトは scratchpad に置き、リポジトリには入れていない。

**Verification Checkpoints 7（依存の分類）: `dependencies` のまま。package.json は変えていない**

| 確かめたこと | 結果 |
|---|---|
| `.next/node_modules/` に現れるか | 現れない。135 件のうち、`@modelcontextprotocol/*`・`hono`・`@hono/node-server` は 1 つも無い |
| `.next/server/` の中の文字列 | SSR のチャンク 1 つに `@modelcontextprotocol/node` と `@modelcontextprotocol/server` の文字列があるが、埋め込まれた `package.json` の依存の一覧であり、読み込みではない |
| Express の側（`dist/`）の読み込み | `dist/features/mcp-server/server/routes/mcp/mcp-request-handler.js` が `@modelcontextprotocol/node` と `@modelcontextprotocol/server` を、`dist/features/mcp-server/server/services/mcp-server-factory.js` が `@modelcontextprotocol/server` を、ESM の `import` で読む。前者は遅延ローダーの動的 `import()` の先である |
| 本番の依存の木（`pnpm --filter @growi/app list --prod` と `why --prod`） | 2 つの SDK は `dependencies` に入っている。`@modelcontextprotocol/core` は `server` の依存、`hono` と `@hono/node-server` は `node` の依存として、本番の木に入る |

- `package-dependencies` のルールの判定（`.next/node_modules/` に現れるか）だけなら、`devDependencies` でもよいことになる。しかし、Express のサーバーは `dist/` から実行時に SDK を読む。`pnpm deploy --prod` は `devDependencies` を入れないので、`devDependencies` に置くと、本番では最初の MCP のリクエストで読み込みに失敗する。同じく Express の側だけで使う `@mastra/core` も、`.next/node_modules/` に現れず、`dependencies` にある。
- `hono`・`@hono/node-server`・`@modelcontextprotocol/core` は、SDK の `dependencies` として入るので、`apps/app` の package.json には書かない。

**Verification Checkpoints 6（メモリ）**

起動の方法は、package.json の `server` のスクリプトと同じ（`NODE_ENV=production`、`node --import ./bin/runtime/env-preload.mjs dist/server/app.js`、その前に `pnpm run migrate`）に、`--expose-gc` と `--inspect=127.0.0.1:<port>` を足した。DB と Elasticsearch のインデックスは使い捨てにし、AI は無効、サイト URL は管理 API で設定した。インストーラーで管理者を作り、MCP 連携を有効にし、アクセストークン（スコープ `read:features:page`）を発行した。

各時点の値は、インスペクターから `Runtime.evaluate` で `gc()` を 2 回、3 秒待って `gc()` を 2 回、0.5 秒待って `process.memoryUsage()` を読んだ。これを 1 秒おきに 5 回繰り返した。各時点の前に 10 秒置いた。`--inspect` は全時点で有効にしてあり、各時点の計測のたびにインスペクターに接続した。

手順:

1. 準備運動として、`GET /Sandbox`（SSR のページ）、`GET /_api/v3/healthcheck`、`GET /_api/v3/page?path=/Sandbox`、トークン無しの `POST /_api/v3/mcp`（401）を、20 回ずつ 2 巡送った。ここで時点 1 を測った。
2. 認証済みの 2025-11-25 の `tools/list` を 1 回送った（重い層が読み込まれる）。ここで時点 2 を測った。
3. 200 件を 550 ms おきに送った（利用者単位の上限 毎分 120 回を超えない間隔。117 秒）。2025-11-25 と 2026-07-28 の `tools/list`、`search_pages`（`query: "Sandbox"`）、`get_page_content`（`pagePath: "/Sandbox"`）の 6 種類を順に繰り返した。すべて 200 で、ツールの結果は `ok` だった。ここで時点 3 を測った。
4. `PUT /_api/v3/mcp-settings {"mcpEnabled":false}`（200）の後、`/_api/v3/mcp` に 1 回送った（404 の HTML）。ここで時点 4 を測った。

| 時点 | RSS（中央値、範囲） | 使用中のヒープ（中央値、範囲） | ヒープの確保量（中央値） |
|---|---|---|---|
| 1. 有効、MCP のリクエスト前（未読み込み） | 372.5 MB（372.4〜372.5） | 137.2 MB（137.2〜137.3） | 147.6 MB |
| 2. 最初の MCP のリクエストの後 | 379.7 MB（373.9〜379.7） | 143.2 MB（143.2〜143.2） | 152.9 MB |
| 3. 200 件の処理の後 | 445.0 MB（445.0〜445.3） | 138.6 MB（138.6〜138.6） | 154.3 MB |
| 4. 無効に戻し、`release()` の後 | 441.3 MB（441.3〜441.3） | 138.7 MB（138.7〜138.7） | 154.3 MB |

| 区間 | RSS | 使用中のヒープ | ヒープの確保量 |
|---|---|---|---|
| 1 → 2（読み込み） | +7.2 MB | +6.0 MB | +5.3 MB |
| 2 → 3（200 件） | +65.3 MB | −4.6 MB | +1.4 MB |
| 3 → 4（解放） | −3.7 MB | +0.1 MB | 0 MB |
| 1 → 4 | +68.8 MB | +1.5 MB | +6.7 MB |

比べるために、MCP 連携を無効のまま起動した別のプロセスで、同じ準備運動の後に、MCP 以外のリクエスト 200 件（`GET /_api/search?q=Sandbox` と `GET /_api/v3/page?path=/Sandbox` を交互に、550 ms おき）を送って、同じ方法で測った。

| 時点（無効のプロセス） | RSS（中央値、範囲） | 使用中のヒープ（中央値、範囲） | ヒープの確保量（中央値） |
|---|---|---|---|
| 準備運動の後 | 376.0 MB（369.4〜382.6） | 138.4 MB（138.4〜138.5） | 145.1 MB |
| MCP 以外の 200 件の後 | 403.1 MB（403.1〜403.1） | 134.1 MB（134.1〜134.2） | 146.5 MB |

- 読み込みで増えるのは、RSS が約 7 MB、使用中のヒープが約 6 MB である。単独のプロセスでの値（RSS 36〜45 MB、ヒープ 10 MB）より小さい。読み込まれたのは、`@modelcontextprotocol/server`・`core`・`node` の 12 ファイルと、`@hono/node-server`・`hono` の 3 ファイルで、`zod` は GROWI がすでに読み込んでいる。
- 200 件の処理の後、RSS は 65 MB 増えた。使用中のヒープは増えず（−4.6 MB）、ヒープの確保量もほぼ変わらない（+1.4 MB）。増えた RSS は、V8 のヒープの外にある。MCP 以外の 200 件でも、RSS は 27 MB 増え、使用中のヒープは 4.3 MB 減った。使用中のヒープが減るのは、MCP の有無によらない。
- 無効に戻しても、使用中のヒープは戻らない（+0.1 MB）。RSS は 3.7 MB 減っただけである。
- `release()` が参照を手放したことは、ヒープのスナップショットで確かめた（`HeapProfiler.takeHeapSnapshot`、名前が一致するオブジェクトを数えた）。時点 4 の後に有効に戻して 1 回送ると、SDK のハンドラが持つ `InMemoryServerEventBus` が 1 個になり、`PUT … {"mcpEnabled":false}` の後は 0 個になった。リクエストごとの `McpServer` は、有効のあいだも 0 個（リクエストの後に残らない）。SDK のモジュールが作る `Ajv` 3 個と `Protocol` 1 個は、無効に戻した後も残った。無効で起動したプロセスでは、どちらも 0 個だった。
- 手放せるのは、ハンドラの実体だけで、その大きさは使用中のヒープの差に現れないほど小さい。読み込んだモジュールと、それが作ったオブジェクト、リクエストの処理で増えた RSS は、再起動まで戻らない。

**リクエストを続けたときの RSS**

1 つのプロセス（有効）に、同じ内訳の MCP のリクエスト 200 件を、続けて 5 回送った。同時に、無効で起動した別のプロセスに、MCP 以外のリクエスト 200 件を 5 回送った。各回の後に GC を行い、3 回測った中央値（MB）を示す。1,000 件の MCP のリクエストは、すべて 200 で成功した。

| MCP のプロセス | 読み込み前 | 読み込み後 | 1 回目 | 2 回目 | 3 回目 | 4 回目 | 5 回目 |
|---|---|---|---|---|---|---|---|
| RSS | 367.0 | 378.9 | 439.7 | 443.0 | 446.0 | 446.3 | 443.1 |
| 使用中のヒープ | 133.4 | 139.3 | 138.9 | 138.8 | 139.0 | 139.2 | 139.2 |
| ヒープの確保量 | 143.3 | 148.3 | 150.8 | 151.5 | 151.8 | 152.5 | 152.0 |

| 対照（無効、MCP 以外） | 送る前 | 1 回目 | 2 回目 | 3 回目 | 4 回目 | 5 回目 |
|---|---|---|---|---|---|---|
| RSS | 369.0 | 393.1 | 404.9 | 407.2 | 404.7 | 405.0 |
| 使用中のヒープ | 138.4 | 134.3 | 130.2 | 130.2 | 130.3 | 130.5 |

- RSS は最初の 200 件で約 61 MB 増え、その後の 800 件では −3〜+3 MB で横ばいだった。使用中のヒープ・確保量・`external`（39.6〜39.7）・`arrayBuffers`（35.5〜35.6）も横ばいだった。
- 1,000 件の後のヒープのスナップショットでは、リクエストごとに作る `McpServer` とトランスポートは 0 個だった。
- MCP 以外のリクエストでも、RSS は約 36 MB 増えて横ばいになる。
- リクエストごとの漏れではない。処理の量に応じて、V8 のヒープの外のメモリの確保が一度増える動きと見られる（何が確保しているかは、特定していない）。

**動かない状態で起動したプロセスは、MCP の部品を読み込まない（要件 8.3）: 成り立つ**

読み込まれたかどうかは、インスペクターの `Debugger.enable` が送る `Debugger.scriptParsed`（そのプロセスでコンパイルされたスクリプトの URL）で判定した。

| プロセスの状態 | `@modelcontextprotocol/*` | `hono`・`@hono/node-server` | `mcp-request-handler.js` | `mcp-server-factory.js` | `lazy-mcp-request-handler.js`（ルーター、静的） |
|---|---|---|---|---|---|
| 無効で起動。準備運動、`/_api/v3/mcp` への 50 件（トークン無し 40 件、トークンつき 10 件。すべて 404）、MCP 以外の 200 件の後 | 0 | 0 | 0 | 0 | 1 |
| 同じプロセスで、管理 API で有効にし、認証済みの `tools/list` を 1 回送った後 | 12 | 3 | 1 | 1 | 1 |
| 時点 1〜4 を測ったプロセス（時点 4 の後） | 12 | 3 | 1 | 1 | 1 |

- 無効のプロセスでも、静的に読み込まれるルーターのファイルは見えるので、この判定は `dist/` のファイルを拾えている。同じ判定が、有効にして 1 回送った後には陽性になる。
- 無効のプロセスのヒープのスナップショットにも、`InMemoryServerEventBus`・`McpServer`・`Ajv`・`Protocol` は 1 個も無かった。

**後片付け**

サーバーを止め、ポートが空いたことを確かめた。使い捨ての DB 2 つと Elasticsearch のインデックス 2 つ（と別名）を消し、残っていないことを確かめた。ビルドの出力（`.next`、`dist`）は残した。

### claude.ai からの接続の確認（2026-12-09、タスク 7.3）

**Verification Checkpoints 8 の claude.ai の部分: 成り立つ。コネクタの追加のときと、チャットのときの両方で、版の食い違い・`Origin`・バッチは、どれも見つからなかった。追加のときの確認は 2025-11-25 版で、それ以外は 2026-07-28 版で届く**

利用者が、開発サーバー（`turbo run dev`、`growi` の DB）を ngrok で HTTPS に公開し、claude.ai（Web 版、Free プラン、モデルは Sonnet 5.5）にカスタムコネクタとして登録して確かめた。登録は、サーバーの URL とリクエストヘッダー（`Authorization: Bearer <トークン>`）で行った。claude.ai の設定の画面の操作と、ツールの使用の承認は、利用者が行った。

確認は 2 回に分けて行った。

1. **登録済みのコネクタでのチャット**: 記録を始めてから、新しいチャットで 2 つのツールを呼んだ（3 件）。
2. **コネクタの登録のし直しと、その後のチャット**: 記録を始めてから、利用者がコネクタを削除して登録し直し、そのあと新しいチャットで 2 つのツールを呼んだ（9 件）。

GROWI が受け取ったリクエストは、開発サーバーの Node のインスペクタ（`--inspect`）から、HTTP サーバーの `request` イベントに一時的なリスナーを足して記録した（コードは変えていない。確認の後に外した）。記録したのは、決まったヘッダーの値、ヘッダーの名前の一覧、`Authorization` の方式（`Bearer` かどうか）、応答のステータスと種類、解析済みの本文のうちメソッド名・ツール名・版・`_meta` のキー・`clientInfo.name`（`initialize` の 2 件で `Anthropic`）だけである。`Authorization` と Cookie の値、ツールの引数は記録していない。

**2 回目に受け取った 9 件（時刻は UTC）**

| # | 時刻 | 場面 | メソッド | 版（ヘッダー / 本文） | `Authorization` | `User-Agent` | 応答 |
|---|---|---|---|---|---|---|---|
| 1 | 10:17:59 | URL とトークンを入力した後、追加ボタンを押す前 | `initialize` | 2025-11-25 / 2025-11-25 | 無し | `python-httpx/0.28.1` | 401 |
| 2 | 10:21:00 | 追加ボタンを押した直後 | `initialize` | 2025-11-25 / 2025-11-25 | `Bearer` | `python-httpx/0.28.1` | 200（SSE） |
| 3 | 10:21:00 | 同上 | `server/discover` | 2026-07-28 / 2026-07-28 | `Bearer` | `Claude-User` | 200 |
| 4 | 10:21:01 | 同上 | `tools/list` | 2026-07-28 / 2026-07-28 | `Bearer` | `Claude-User` | 200 |
| 5 | 10:21:02 | 同上 | `server/discover` | 2026-07-28 / 2026-07-28 | `Bearer` | `Claude-User` | 200 |
| 6 | 10:21:03 | 同上 | `tools/list` | 2026-07-28 / 2026-07-28 | `Bearer` | `Claude-User` | 200 |
| 7 | 10:22:21 | チャット | `server/discover` | 2026-07-28 / 2026-07-28 | `Bearer` | `Claude-User` | 200 |
| 8 | 10:22:21 | チャット | `tools/call`（`search_pages`） | 2026-07-28 / 2026-07-28 | `Bearer` | `Claude-User` | 200 |
| 9 | 10:23:04 | チャット | `tools/call`（`get_page_content`） | 2026-07-28 / 2026-07-28 | `Bearer` | `Claude-User` | 200 |

「本文の版」は、`initialize` では `params.protocolVersion`、それ以外では `params._meta` の `io.modelcontextprotocol/protocolVersion` である。1 回目のチャットの 3 件は、7〜9 と同じ内容だった（`server/discover`、`search_pages`、`get_page_content`。すべて 2026-07-28、200）。

| 確かめたこと | 結果 |
|---|---|
| プロトコルの版 | コネクタの追加のときの `initialize`（1、2）は 2025-11-25。それ以外（`server/discover`、`tools/list`、`tools/call`）は 2026-07-28。claude.ai は 2 つの版を使い分ける |
| ヘッダーと本文の版 | 12 件すべてで一致した。食い違いは無い |
| `Origin` | 12 件すべてで送らない（ヘッダーの名前の一覧に無い）。`isAllowedOrigin` は「`Origin` が無い」で許可する |
| バッチ | 12 件すべてで送らない（本文は 1 件のオブジェクト） |
| 接続確認 | `initialize`（2025-11-25）にも、`server/discover`（2026-07-28）にも、200 で応答した |
| ツールの一覧 | `tools/list` は、コネクタの追加のときに 2 回届き、200 で応答した。チャットの中では届かなかった |
| 2 つのツールの呼び出し | 2 回のチャットの両方で、どちらも HTTP 200。結果の中身は記録していない。結果の正しさは、2 回目のチャットの画面の表示と DB で確かめた（下） |
| `Authorization` | トークン付きのリクエストは `Bearer` で届き、認証を通った（記録したのは方式だけで、値は記録していない） |
| `Mcp-Method`・`Mcp-Name` | 2026-07-28 版のリクエストには、すべて `Mcp-Method` が付く。`tools/call` の `Mcp-Name` は `params.name` と一致する。2025-11-25 版の `initialize` には、どちらも付かない |
| `Accept`・`Accept-Encoding` | `Accept` は、すべて `application/json, text/event-stream`。`Accept-Encoding` は、`python-httpx` のリクエストが `gzip, deflate`、`Claude-User` のリクエストが `identity` |
| 応答の種類 | 2025-11-25 版の `initialize` の 200 は `text/event-stream`、2026-07-28 版は `application/json` |
| `_meta` のキー | 2026-07-28 版は `io.modelcontextprotocol/clientCapabilities`、`io.modelcontextprotocol/clientInfo`、`io.modelcontextprotocol/protocolVersion`。`tools/call` には `com.anthropic/session` も付く。SDK に拒否されない |
| そのほかのヘッダー | `x-forwarded-for`・`x-forwarded-host`・`x-forwarded-proto` が、すべてに付く。`x-anthropic-client` は、`Claude-User` のリクエストの一部に付く。Cookie は、どれにも無い |

- **第三者の報告との関係**: 「コネクタの追加時の確認が 2025-11-25 で来て、ツールの呼び出しが 2026-07-28 で来る」という報告（「PR のレビューで確かめられた動作」の節）は、この確認で裏づけられた。「ヘッダーと本文で版が食い違うリクエストが来た」という報告は、再現しなかった。claude.ai は、コネクタの追加のときに 2025-11-25 版を、それ以外で 2026-07-28 版を使うので、2 つの版の両方に応答する設計（要件 3.3）が、そのまま使われている。2025-11-25 版に応答しなかった場合に、追加が失敗するかどうかは、確かめていない。
- **トークン無しの `initialize`（1）**: 追加ボタンを押す前に、`Authorization` の無い `initialize` が 1 件届き、GROWI は 401 を返した。そのあと、追加ボタンを押すと、トークン付きの `initialize`（2）が届いて 200 になった。1 が何のためのリクエストかは、記録からは分からない。`remote-mcp-server-oauth` で 401 に `WWW-Authenticate` を付けると、この 1 への応答が変わるので、そのときの claude.ai の動きを確かめる必要がある。
- 2025-11-25 版の `initialize`（2）の後に、`notifications/initialized` は届かなかった。GROWI はリクエストをまたぐ状態を持たないので、影響は無い。
- ツールの結果は正しかった。2 回目のチャットで、検索（「Sandbox」）は 6 件を返し、`get_page_content` は `/Sandbox` について、1 行目が「# GROWI の砂場へようこそ！」、全 177 行と答えた。DB の `/Sandbox` の最新のリビジョンを直接読んで、1 行目と行数が一致することを確かめた。承認の表示に出たツールの表示名（「Search GROWI pages」「Get GROWI page content」）は、GROWI の宣言の `title` と一致していた。
- 推測（記録から直接確かめたことではない）: `Claude-User` と `python-httpx` のどちらのリクエストも、利用者のブラウザからではなく、Anthropic のサーバーから届いていると見られる（`Origin` と Cookie が無いことから）。`x-forwarded-*` の 3 つは、ngrok が付けたものと見られる。claude.ai がチャットの中で `tools/list` を送らないのは、追加のときに得た一覧を claude.ai の側で持っているためと見られる。`server/discover` と `tools/list` が追加のときに 2 回ずつ届いた理由は、分からない。
- **コネクタの設定の画面は、こちらでは見ていない。** claude.ai の設定とプラグインの画面は、ブラウザの操作の道具では見られないためである。「サインインなし」を選んだかどうかは、利用者の操作による。リクエストヘッダーの機能が使えることは、`Authorization` が `Bearer` で届いたことから分かる。
- 版の食い違い・`Origin`・バッチのどれも見つからなかったので、実装の変更と、対処の相談は要らない。`isAllowedOrigin` が許可するオリジンに claude.ai を足す必要も無い。
- 確認の対象は、Free プランの Web 版の claude.ai での、コネクタの登録 1 回と、チャット 2 回である。ほかのクライアント（デスクトップ版、モバイル版）は、試していない。

### Risks & Mitigations

- claude.ai が送るプロトコルの版・`Origin`・バッチの有無 — タスク 7.3 で確かめた（コネクタの追加のときの `initialize` は 2025-11-25、それ以外は 2026-07-28。ヘッダーと本文の版は一致する。`Origin` とバッチは送らない）。claude.ai の側の変更で変わりうるので、接続できなくなったときは、まずルーターの warn（`origin_mismatch`）と、SDK の warn（版の食い違い）を見る。
- `@mastra/mcp` 2.8.0 の動作のうち、コードを読んだだけのものがある — Verification Checkpoints 1〜5 を、実装の最初のタスクにする。
- 既存ツールからの取り出しで、AI チャットの結果が変わる — 既存の spec を変えずに通すことを、取り出しのタスクの完了条件にする。
- 2026-07-28 版の `subscriptions/listen` の扱いが、SDK の実装に依る（`listChanged` を広告しなければ、すぐに完了で閉じる）— SDK を上げるときは、`mcp-request-handler.spec.ts` が崩れを検出する。ツールの一覧を動的にするときは、design.md の Revalidation Triggers に従って、開いたままの接続の扱いを設計する（Decision「ツールの一覧の変更の通知（`listChanged`）を広告しない」）。

---
_Updated: 2026-12-10. PR のレビューを受けて、回数制限のインスタンスの作りを直さない Decision を足した。Prior: 2026-12-10. PR のレビューを受けて、呼び出し元を取り出せないときに例外にする Decision を足した。Prior: 2026-12-10. PR のレビューを受けて、429 に Retry-After を付けることを記録した。Prior: 2026-12-10. PR のレビューを受けて、失敗の結果に isError を付ける Decision を足した。Prior: 2026-12-10. PR のレビューを受けて、本文の取得の失敗を別の結果にする Decision を足した。Prior: 2026-12-09. PR のレビューを受けて、認証の検証そのものの失敗を 401 にしない Decision を足した。Prior: 2026-12-09. PR のレビューを受けて、利用者が書いた文章についての注意書きの Decision を足した。Prior: 2026-12-09. PR のレビューを受けて、MCP 連携の設定変更を Large のグループに入れる決定を足した。Prior: 2026-12-09. PR のレビューを受けて、1 回に返す本文の大きさの Decision を足した。Prior: 2026-12-09. 実装の検証を受けて、エージェント用のツールに及ぶ変更と、隣の spec の再確認を記録した。Prior: 2026-12-09. 実装の検証を受けて、IP 単位の枠の Decision を改めた（認証の前では止めない）。Prior: 2026-12-09. タスク 7.3 の claude.ai からの接続の確認を記録した。Prior: 2026-12-09. PR のレビューを受けて、IP 単位の枠で数えるリクエストの Decision を足した。Prior: 2026-12-09. PR のレビューを受けて、ユーザーページを無効にする設定に従う Decision を足した。Prior: 2026-12-08. PR のレビューを受けて、ページの ID の形式を入力スキーマで検証する Decision を足した。Prior: 2026-12-08. PR のレビューを受けて、`activities` の索引についての記述を現状に合わせた。Prior: 2026-12-07. PR のレビューを受けて、回数の記録の失敗を上限の超過と区別しない Decision を足した。Prior: 2026-12-07. タスク 7.1 の B の記録を、要件 4.1 を改めた後の内容に直した。Prior: 2026-12-03. 共有のツールの置き場所を features/shared-ai-tools に改めた。Prior: 2026-12-03. 管理画面にメモリの説明を出さない決定に合わせて、「動かない状態のメモリの扱い」の Decision を直した。Prior: 2026-12-03. タスク 7.2 の本番ビルドでの確認を記録した。Prior: 2026-12-03. タスク 7.1 の通しの確認を記録した。Prior: 2026-12-03. タスク 6.4 で、ツールの一覧の変更の通知（`listChanged`）を広告しない Decision と、その形での確認を足し、6.2 の記録と Risks を決まった内容に直した。Prior: 2026-12-02. タスク 6.2 の確認（Verification Checkpoints 5、8 のうち手元のクライアントの部分、`subscriptions/listen` の扱い）を記録した。Prior: 2026-11-27. PR のレビューで確かめられた動作を記録した。Prior: 2026-11-27. 認証の成功の結果に `extra` を持たせる Decision を足した。Prior: 2026-11-27. 置き場所を `features/mcp-server` に改める Decision を足した。Prior: 2026-11-27. `@mastra/mcp` と SDK の比較の検証と、SDK を直接使う Decision を足した。Prior: 2026-11-27. マウントする位置の Decision（セッションより前）と検証の結果を足し、それで覆った記述（3.1、3.2、3.8、3.9）に結論を書いた。Prior: 2026-11-27. PR のレビューを受けて、動かない状態のメモリの扱いの Decision と、共有された計測値を足した。Prior: 2026-11-25. PR のレビューを受けて、後の決定で覆った記述（ギャップ分析の 2 と 3）を直し、Decision を 3 つ足した。Prior: 2026-11-25. 設計の調査と判断（Design Discovery）を足した。Prior: 2026-11-25. 置き場所を `features/mastra` にする決定を、設計への申し送りに足した。Prior: 2026-11-25. パスを `/_api/v3/mcp` にする決定を反映した（1.1 を解決済みにし、`CertifyOrigin` の制約を 3.9 に足した）。Prior: 2026-11-24. ギャップ分析を記録。_
