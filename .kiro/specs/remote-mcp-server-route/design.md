# Design Document: remote-mcp-server-route

## Overview

**Purpose**: GROWI 本体に MCP エンドポイント `/_api/v3/mcp` を追加し、MCP クライアントが、トークンの持ち主の閲覧権限の範囲で wiki を全文検索し、ページの本文を読めるようにする。

**Users**: 管理者は、AI 連携の管理ページで MCP 連携を切り替える。開発者・検証者は、アクセストークンを MCP クライアントに設定して接続する。この spec は単独ではリリースしない。リリース時の認証は `remote-mcp-server-oauth` が差し替える。

**Impact**: 新しい feature `features/mcp-server` に、MCP のルート・MCP 用のツール定義・管理 API・管理画面の節を置く。`features/mastra` の全文検索ツールとページ本文取得ツールから処理の中身を関数として取り出し、中立の新しい feature `features/shared-ai-tools` に置く。エージェント用のツールと MCP 用のツールが同じ関数を呼ぶ形にする。全リクエストが通る場所への変更は 2 つである: `express-init.js` で、`bodyParser.json` の直後（セッションより前）に MCP のルートをマウントする 1 行と、回数制限の既定の設定への `/_api/v3/mcp` の追加。既存の共通処理（セッション、`CertifyOrigin`、`mongoSanitize` など）の動きは変えない。

### Goals

- MCP 連携が有効なとき、`/_api/v3/mcp` が MCP の Streamable HTTP として、2026-07-28 版と 2025 年の各版のクライアントに応答する。
- 利用者の特定（認証）を 1 つの差し込み口に閉じ込め、`remote-mcp-server-oauth` が、ツール・回数制限・Activity を変えずに中身を差し替えられるようにする。
- ページの閲覧権限の判定を、エージェント用のツールと MCP 用のツールで 1 か所に保つ。
- MCP 連携が動かない状態のときは、MCP サーバーのためのメモリを消費しない。動かない状態で起動したプロセスは、MCP の SDK を読み込まない。動かない状態に戻したときは、保持している部品への参照を手放す。
- MCP エンドポイントは、Mastra（`@mastra/*`）を読み込まない。MCP の SDK（`@modelcontextprotocol/server`）を直接使う。

### Non-Goals

- 認可サーバーの案内（`/.well-known/*`、401 の `WWW-Authenticate`）、トークンの発行・失効（`remote-mcp-server-oauth`）。
- 書き込みを伴うツール、エージェントの公開。
- `/_api/v3/mcp` だけ本文サイズの上限を下げること。本文は、ルートに届く前にグローバルの `bodyParser.json`（上限 50 MB）が読み終えている。ルートで上限を見ても、メモリの消費は防げない。上限を下げるなら全 API に関わる変更になるので、この spec では扱わない。
- ブラウザの中から直接つなぐ MCP クライアントへの対応（CORS の応答ヘッダー）。

## Boundary Commitments

### This Spec Owns

- `/_api/v3/mcp` のリクエストの処理の流れ: MCP 連携が動く状態かどうかの判定（`isMcpAvailable`）、認証の呼び出し、利用者単位の回数制限、バッチの拒否、MCP の SDK のハンドラへの受け渡し。
- `/_api/v3/mcp` をマウントする位置（セッションより前）と、その結果ルートが自分で行うことになる処理: メンテナンスモードの判定、IP 単位の回数の計数、送信元（`Origin`）の検査。
- **認証の差し込み口の型**（`McpAuth`）と、その暫定の中身（アクセストークンでの認証、チャレンジなしの 401）。
- MCP 用のツール定義（名前・説明・annotation・出力の形）と、ツール呼び出しの Activity の記録。
- 既存の 2 ツールから取り出し、`features/shared-ai-tools` に置いた共有関数 `searchPages` と `readPageContent`。
- 設定キー `app:mcpEnabled`、管理 API `/_api/v3/mcp-settings`、AI 連携の管理ページの MCP の節。
- 要求するスコープの宣言（`MCP_REQUIRED_SCOPES`）と、エンドポイントのパスの宣言（`MCP_ENDPOINT_PATH`）。
- Activity のアクション 3 つと、監査ログのカテゴリ `Mcp`。

### Out of Boundary

- 認可サーバーが発行するトークンの検証、401 への認可サーバーの案内の追加、well-known（`remote-mcp-server-oauth`）。
- アクセストークンの発行・失効・一覧、`accessTokenParser` の約束。この spec は `accessTokenParser` を変更しない。MCP エンドポイント（`/_api/v3/mcp`）の認証では使わない。管理 API（`/_api/v3/mcp-settings`）は、他の管理 API と同じく `accessTokenParser` を使う。
- 全文検索とページ閲覧の権限判定そのもの（`SearchService`、`Page.findByIdAndViewer` / `findByPathAndViewer`）。
- エージェント用のツール（`fullTextSearchTool`、`getPageContentTool`、`limitedSearchTool`）の入出力の約束。取り出しの前後で変えない。例外は、次のとおりである（要件 8.1 の (a)〜(c)。research.md の Decision）。入力の長さに上限を設けた（`query` は 500 文字、`pagePath` は 1,000 文字）。`getPageContentTool` が 1 回に返す本文は 50,000 文字までで、切ったときは、`limit` が実際に返した行数になり、`hasMore` が `true` になる。1 行だけで上限を超える行は途中で切り、`truncated: true` を付ける（出力に足した、省略できる項目）。見出しの一覧は 500 件まで、見出し 1 つは 200 文字までで、件数で切ったときは `outlineTruncated: true` を付ける（同じく、省略できる項目）。そのほかは、`getPageContentTool` の次の 3 点である。入力の `pageId` は ObjectId の形式を検証する。`security:disableUserPages` が有効のとき、ユーザーページは `not_found_or_forbidden` になる。LLM に渡る説明文（ツールの description と、入力の `offset` の説明）のうち、`offset` を省いたときに返る内容の誤りを直した。出力の形は変えていない。
- 監査ログの記録対象を決める仕組み（グループ、追加・除外の設定）。

### Allowed Dependencies

- `@modelcontextprotocol/server` 2.4.x と `@modelcontextprotocol/node` 2.1.x（新規。MCP の公式の TypeScript SDK）。遅延ロードの内側でだけ読み込む。`@mastra/*` は使わない。
- `AccessToken` モデルと `extractBearerToken`（暫定の認証の中身だけが使う）。
- `features/rate-limiter` の公開の口（この spec が `createEndpointLimiter` を足す。利用者単位の `consumeUserPoints` と IP 単位の `consumeIpPoints` は、その戻り値が持つ）。
- `crowi.searchService`、`crowi.activityService.createActivity`、`configManager`、`Page` モデル。
- 依存の向き（`features/mcp-server` の中）: `interfaces` → `server/services` → `server/routes/mcp`・`server/routes/admin-mcp-settings` → `client/admin`（`interfaces` だけを読む）。逆向きの import はしない。`server/services` は Express に依存しない。
- feature をまたぐ依存: `features/mcp-server` と `features/mastra` は、共有関数（`searchPages`、`readPageContent`）を、`features/shared-ai-tools` が公開する barrel（`features/shared-ai-tools/server/index.ts`）から読み込む。`features/shared-ai-tools` は、どちらの feature も読み込まない。`features/mastra` と `features/mcp-server` も、互いを読み込まない。

### Revalidation Triggers

次の変更は、`remote-mcp-server-oauth` の再確認を要する。

- `McpAuth` の型（`authenticate` の戻り値、`McpAuthFailureReason` の種類、`respondAuthFailure` の引数）と、`authenticate` が例外を投げる条件（検証そのものの失敗は、失敗の結果にせずに投げる）の変更。成功の結果の `extra` に入れるキーを足すこと・変えることは、型の変更ではないので、ここに当たらない。
- `MCP_ENDPOINT_PATH` または `MCP_REQUIRED_SCOPES` の値の変更。認可サーバーのメタデータ・同意画面・トークンの宛先が同じ値を使う。
- `app:mcpEnabled` の意味の変更（「MCP 連携全体」を 1 つで切り替える前提）。
- `isMcpAvailable` の条件の変更（有効で、かつサイト URL が設定済み）。認可サーバーのエンドポイントも、同じ関数で応答するかどうかを決める。
- ルートの処理の順序の変更（認証より前に利用者単位の処理を置く、など）。

次の変更は、`ai-agentic-search`、`suggest-path`、`change-proposal-ai-agent` の再確認を要する。

- `searchPages` / `readPageContent` の結果の型の変更。エージェント用のツールが、この結果を既存の出力へ写している。
- `searchPagesInputSchema` / `readPageContentInputSchema` の変更（入力の検証、項目の説明文）と、`readPageContent` がページを返す条件の変更。エージェント用のツールの入力のスキーマと閲覧の範囲が、そのまま変わる。suggest-path は `getPageContentTool` を使う。

次の変更は、この spec の 3.6 の扱い（GrowiMcpServerFactory の `listChanged: false`）の見直しを要する。

- ツールの一覧が動的になること（利用者ごとのツール、プラグインが足すツール、`change-proposal` umbrella が足すツールを設定で出し入れする、など）や、更新の通知を持つリソース・プロンプトを公開すること。そのときは `listChanged` を広告し直し、開いたままの接続の扱いを設計する: 購読の上限、回数制限（購読を始めるときの 1 回しか数えない）、リバースプロキシの切断時間、複数インスタンスへの通知の配り方（SDK の既定のイベントバスはプロセス内だけ）、無効にしたときに開いている接続を閉じること。

## Architecture

### Existing Architecture Analysis

- **`features/mastra` のルーター**（`/_api/v3/mastra`）は、全体に `aiReadyGuard` をかけ、最初のリクエストでハンドラ群を動的に読み込む。MCP は LLM の設定を必要としないので（1.8）、このルーターの下には置かない。遅延ロードの形（Promise を保持し、失敗したら捨てる）は同じものを使う。
- **feature の中のコードを `/_api/v3` の下の別の URL にマウントする前例**は、`features/mastra` の `routes/admin-ai-settings`（`/_api/v3/ai-settings`）にある。管理 API はこれに倣う。
- **共通処理の順序**: リクエストは、次の処理をこの順に通ってから、各ルートに届く。1〜6 は `server/crowi/express-init.js`、7 は `server/routes/index.js` にある。
  1. `bodyParser.json`: 本文を読み終える（上限 50 MB）。
  2. セッション: Cookie の無いリクエストには、新しいセッションの記録を作り、`Set-Cookie` を返す。
  3. csurf。
  4. `CertifyOrigin`（`/_api` 配下）: `Origin` ヘッダーが GROWI のオリジンと違い、クエリにも本文にも `access_token` が無い JSON の POST を拒否する。
  5. passport: セッションから、ログイン中の利用者を `req.user` に入れる。
  6. `mongoSanitize`: 本文から、`.` を含むキーと `$` で始まるキーを削除する。
  7. グローバルの回数制限（利用者単位と IP 単位）。
  8. HTTP のアクセスロガー（pino-http）: `server/crowi/index.ts` の `buildServer` で、`express-init` の後に登録される。
- **MCP のルートは、1 の直後、2 より前にマウントする。** MCP エンドポイントは、セッションを使わず、Bearer トークンだけで認証する。2〜6 は MCP に不要で、そのうち 3 つは害になる。
  - 2: MCP クライアントは Cookie を保持しないので、リクエストごとにセッションの記録が増える。
  - 4: 別のオリジンの `Origin` を送るクライアントは、Bearer トークンを持っていても拒否される。応答は apiv3 のエラー形式で、JSON-RPC の形式ではない。
  - 6: 2026-07-28 版のリクエストは、`params._meta` に `.` を含むキーを必ず持つ。削除されると、SDK が全件を拒否する。
- 1 の直後にマウントすれば、MCP のリクエストは 2〜7 を通らない。既存の共通処理を、MCP のために変更する必要が無い。代わりに、MCP に必要なもの（メンテナンスモードの判定、IP 単位の回数の計数、送信元の検査）を、ルートが自分で行う。静的なファイルの配信が、同じ理由でセッションより前に置かれている。
- この位置で成り立つことは、開発サーバーに仮のルートを置いて確かめた（research.md の Decision「MCP のルートは、セッションより前にマウントする」）。素通ししたリクエストは 2 以降の通常の経路に入り、存在しないパスと同じ応答になる。
- **既存の 2 ツール**は、Mastra の `createTool` で作られたモジュールの読み込み時の定数で、`searchService` を Mastra の requestContext から読む。MCP エンドポイントは Mastra を使わないので、そのままでは使えない。また 2 ツールとも、例外の文面（`err.message`）をそのまま結果に入れる。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    Client[MCP client]
    subgraph Global[Express global middleware]
        Body[Body parser]
        Rest[Session csurf CertifyOrigin passport mongoSanitize rate limiter]
    end
    subgraph Route[routes mcp light mounted before session]
        Router[McpRouter]
        IpLimit[consumeIpPoints]
        OriginCheck[isAllowedOrigin]
        Auth[McpAuth seam]
        UserLimit[consumeUserPoints]
    end
    subgraph Lazy[Lazy loaded on first enabled request]
        Handler[McpRequestHandler]
        Server[MCP SDK handler and server factory]
        Tools[MCP tool declarations]
    end
    subgraph Shared[Shared core functions]
        Search[searchPages]
        Read[readPageContent]
    end
    AgentTools[Agent tools existing]
    Activity[ActivityService]
    SearchService[SearchService]
    PageModel[Page model]

    Client --> Body --> Router
    Router -->|not the endpoint or unavailable| Rest
    Router --> IpLimit
    Router --> OriginCheck
    Router --> Auth
    Router --> UserLimit
    Router --> Handler
    Handler --> Server
    Server --> Tools
    Tools --> Search
    Tools --> Read
    Tools --> Activity
    AgentTools --> Search
    AgentTools --> Read
    Search --> SearchService
    Read --> PageModel
```

**Architecture Integration**:

- **Selected pattern**: 軽いルーター（起動時に読み込まれる）と、重いハンドラ（最初の有効なリクエストで読み込まれる）の 2 層。認証は、型で定めた差し込み口に置く。
- **Domain boundaries**: 「誰のリクエストか」を決めるのは `McpAuth` だけである。それより後ろ（回数制限、ツール、Activity）は、渡された利用者だけを見る。`req.user` は見ない。
- **Existing patterns preserved**: 遅延ロードと再試行の形、管理 API のミドルウェアの並び（`activity-recording` のルール）、フレームワークの包みから中身を関数として取り出す規約、実行役は対象の一覧を引数で受け取る規約。
- **New components rationale**: 下の Components 表を参照。
- **Steering compliance**: `server-boot-imports`（遅延ロードと drift spec）、`activity-recording`、`package-dependencies` に従う。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend | `@modelcontextprotocol/server` `~2.4.0` | `McpServer`、`createMcpHandler`（2026-07-28 版と、2025 年の各版のセッションなしの扱い） | 新規の依存。MCP の公式の TypeScript SDK |
| Backend | `@modelcontextprotocol/node` `~2.1.2` | `toNodeHandler`（SDK のハンドラを Express の `(req, res)` に載せる） | 新規の依存。実行時に `hono` と `@hono/node-server` を伴う |
| Backend | Express（既存） | ルーター、ミドルウェア | `express-init.js` に、MCP のルートをマウントする 1 行を足す |
| Data | MongoDB（既存） | 設定値、回数制限の計数（`RateLimiterMongo`）、Activity | 新しいコレクションは無い |
| Frontend | React、SWR、reactstrap（既存） | 管理画面の MCP の節 | 既存の AI 連携ページに足す |

## File Structure Plan

パスは `apps/app/src` からの相対。

### Directory Structure

```
features/mcp-server/                     # 新設。Mastra（@mastra/*）を読み込まない
├── interfaces/
│   └── mcp-settings.ts                  # MCP_ENDPOINT_PATH、管理 API の入出力の型（サーバーとクライアントで共有）
├── server/
│   ├── routes/
│   │   ├── mcp/                         # 軽い層。@modelcontextprotocol/* と @mastra/* を静的に読み込まない
│   │   │   ├── index.ts                 # McpRouter: 処理の流れを組み立てるファクトリ
│   │   │   ├── auth/
│   │   │   │   ├── index.ts             # mcpAuth（差し込み口の現在の中身）を公開する
│   │   │   │   ├── types.ts             # McpAuth、McpAuthResult、McpAuthFailureReason
│   │   │   │   ├── access-token-authenticator.ts   # 暫定: Bearer のアクセストークンから利用者を得る
│   │   │   │   └── auth-failure-response.ts        # 暫定: 理由によらず、チャレンジなしの 401
│   │   │   ├── json-rpc-error-response.ts          # 401 / 403 / 429 / 400 / 500 の固定の応答を書く
│   │   │   ├── is-batch-request.ts                 # 本文が配列かどうかの判定（純粋な関数）
│   │   │   ├── is-allowed-origin.ts                # 送信元（Origin）の検査（純粋な関数）
│   │   │   ├── lazy-mcp-request-handler.ts         # 重い層の遅延ロードと、保持している参照の解放
│   │   │   ├── mcp-request-handler.ts              # 重い層の入口。SDK のハンドラを作り、リクエストを渡す
│   │   │   └── no-eager-mcp-imports.spec.ts        # drift spec（Guard / Drift Specs）
│   │   └── admin-mcp-settings/
│   │       ├── index.ts                 # /_api/v3/mcp-settings のルーター
│   │       ├── get-mcp-settings.ts
│   │       └── put-mcp-settings.ts
│   └── services/                        # Express に依存しない
│       ├── is-mcp-available.ts          # isMcpAvailable（有効で、かつサイト URL が設定済み）
│       ├── required-scopes.ts           # MCP_REQUIRED_SCOPES（1 か所の宣言）
│       ├── caller-context.ts            # McpCallerContext と、AuthInfo との相互変換
│       ├── mcp-tools/
│       │   ├── index.ts                 # MCP_TOOL_DECLARATIONS（公開するツールの一覧）
│       │   ├── types.ts                 # McpToolDeclaration、McpToolDeps
│       │   ├── search-pages-tool.ts
│       │   └── get-page-content-tool.ts
│       ├── register-mcp-tools.ts        # 宣言の一覧を McpServer に登録する（Activity、例外の封じ込め）
│       └── mcp-server-factory.ts        # createGrowiMcpServerFactory（リクエストごとに McpServer を作る）
└── client/admin/
    ├── index.ts                         # McpSettings だけを公開する barrel
    ├── McpSettings.tsx                  # MCP の節（スイッチ、URL の表示）
    └── use-mcp-settings.ts              # SWR のフック

features/shared-ai-tools/server/         # 新設。Mastra・MCP SDK・LLM の設定に依存しない共有関数
├── index.ts                             # searchPages、readPageContent と、入力スキーマ、結果の中身のスキーマを公開する barrel
├── search-pages/
│   ├── index.ts
│   ├── search-pages.ts                  # 全文検索の中身（入力スキーマを含む）
│   └── search-pages.spec.ts
└── read-page-content/
    ├── index.ts
    ├── read-page-content.ts             # ページ本文取得の中身（入力スキーマを含む）
    └── read-page-content.spec.ts
```

- **共有関数の置き場所**: 2 つの関数は、既存のエージェント用のツールから取り出したもので、Mastra にも AI にも依存しない。そのため、中立の feature `features/shared-ai-tools` に置く。依存の向きは `features/mastra` → `features/shared-ai-tools` ← `features/mcp-server` になり、置き場所そのものでこの向きが決まる。`features/shared-ai-tools` に置くのは、複数の呼び出し元が使うツールの中身だけである。`features/mcp-server` は、`features/mastra` の `createTool` で作ったツールやエージェントを読み込まない。この約束は drift spec で守る（`mcp-request-handler.ts` から `@mastra/` に届かないこと、`features/shared-ai-tools` から `@mastra/*` と `@modelcontextprotocol/*` に届かないこと）。

テストは各ファイルの隣に置く（`*.spec.ts` / `*.integ.ts` / `*.spec.tsx`）。

### Modified Files

- `features/mastra/server/services/mastra-modules/tools/full-text-search-tool.ts` — 中身を `features/shared-ai-tools` の `searchPages` の呼び出しに置き換える。出力は変えない。
- `features/mastra/server/services/mastra-modules/tools/get-page-content-tool.ts` — 中身を `features/shared-ai-tools` の `readPageContent` の呼び出しに置き換える。出力は変えない。
- `features/mastra/client/admin/AiSettings.tsx`、`AllowedModelsField.tsx`、`AzureOpenaiSettings.tsx` と、5 言語の `admin.json`（`ai_settings.agent_section_title`）— AI の設定の先頭に見出し「GROWI AI Agent」を足し、その下の見出しの段を 1 つずつ下げる（文字の大きさは変えない）。AI の設定の画面は `ai-provider-multi-vendor` の持ち物だが、同じページに MCP のセクションを並べた結果、2 つのセクションの区切りが要るので、この spec で変える。変えるのは見出しだけで、設定の項目と動作は変えない。
- `pages/admin/ai.page.tsx` — `AiSettings` の下に、`features/mcp-server/client/admin` の `McpSettings` を並べる。`AiSettings` と同じく `dynamic` で読み込む（pages から feature の client を読み込む既存の書き方に合わせる）。
- `server/crowi/express-init.js` — `bodyParser.json` の直後、セッションより前に、MCP のルートをマウントする 1 行を足す。既存の行は変えない。
- `server/routes/apiv3/index.js` — `routerForAdmin` に `/mcp-settings` をマウントする。
- `server/service/config-manager/config-definition.ts` — `app:mcpEnabled` を足す。
- `features/rate-limiter/config/index.ts` — `defaultConfig` に `/_api/v3/mcp` を足す。パスは文字列で書かず、`features/mcp-server/interfaces/mcp-settings.ts` の `MCP_ENDPOINT_PATH` を読み込む。その結果、`features/mcp-server` が `features/rate-limiter` を読み込み、`features/rate-limiter` が `features/mcp-server` の定数を読み込む形になる。これは意図した形である。パスを 2 か所に書くと、片方だけ変えたときに、MCP が黙って既定の上限で数えられ、設計した上限が効かなくなる。読み込むのは、ほかの何も読み込まない定数と型だけのファイルなので、モジュールの読み込みの循環にはならない。
- `features/rate-limiter/middleware/` — 設定の解決を `endpoint-config.ts` に、計数を `consume-endpoint-points.ts` に取り出し、`middleware/index.ts` から `createEndpointLimiter`（`consumeUserPoints` と `consumeIpPoints` を持つ値を返す）を公開する。`features/rate-limiter/index.ts` は、`middleware` を丸ごと再公開しているので、変えない。
- `interfaces/activity.ts` — アクション 3 つ、カテゴリ `Mcp`、`McpActions` を足す。
- `client/components/Admin/AuditLog/SelectActionDropdown.tsx` — カテゴリ `Mcp` を足す。
- `public/static/locales/{en_US,ja_JP,zh_CN,ko_KR,fr_FR}/admin.json` — MCP の節の文言、アクションとカテゴリの表示名。
- `apps/app/package.json` — `@modelcontextprotocol/server` と `@modelcontextprotocol/node` を足す（`dependencies` か `devDependencies` かは、ビルドして `package-dependencies` のルールで決める）。`@mastra/mcp` は足さない。
- `.kiro/specs/ai-agentic-search/design.md` — 2 ツールのファイル構成の記述を、取り出し後の事実に合わせる。ツールの約束は変わらないので、amend spec は作らない。

## System Flows

### リクエストの処理の流れ

```mermaid
flowchart TD
    Start[Request under api v3 mcp] --> Maint{Maintenance mode}
    Maint -->|yes| R503[503]
    Maint -->|no| Exact{Path is exactly the endpoint}
    Exact -->|no| Fall
    Exact -->|yes| Enabled{isMcpAvailable}
    Enabled -->|no| Fall[Fall through as unknown path]
    Enabled -->|yes| OriginQ{isAllowedOrigin}
    OriginQ -->|no| IpLimitA{consumeIpPoints}
    IpLimitA -->|exceeded| R429
    IpLimitA -->|ok| R403[403]
    OriginQ -->|yes| AuthQ{authenticate}
    AuthQ -->|not authenticated| IpLimitB{consumeIpPoints}
    IpLimitB -->|exceeded| R429
    IpLimitB -->|ok| R401[respondAuthFailure]
    AuthQ -->|authenticated| Limit{consumeUserPoints}
    Limit -->|exceeded| R429[429]
    Limit -->|ok| Batch{Body is array}
    Batch -->|yes| R400[400 invalid request]
    Batch -->|no| Load{Load handler}
    Load -->|failed| R500[500 and retry next time]
    Load -->|ok| Dispatch[SDK handler with caller context]
```

- **IP 単位の枠は、利用者が分からないまま拒否するリクエスト（送信元の検査と認証での拒否）だけで数え、そこでだけ上限を当てる（6.4）。** 拒否するときに枠を数え、上限を超えていれば 403 や 401 の代わりに 429 を返す。認証できたリクエストは、IP 単位の枠を数えず、枠が尽きていても通る（利用者単位の枠だけがかかる）。理由は 2 つある。claude.ai の利用者は全員が同じ送信元アドレスから届くので、認証できたリクエストを IP 単位で数えると、1 人の使いすぎや利用者の合計で、他の利用者まで 429 になる（6.3）。また、認証の前に IP 単位の枠で止めると、トークンを持たない者が枠を使い切るだけで、同じ送信元アドレスの有効なトークンを止められる。動かない状態やパスが違うリクエストは素通しするので、通常の経路のグローバルの制限が数える（research.md の Decision「IP 単位の枠は、利用者が分からないリクエストだけを数える」）。
- 認証は、利用者単位の回数制限より前に置く。未認証のリクエストは、IP 単位の制限だけが数える。
- バッチの拒否は、回数制限の後に置く。拒否されるリクエストも 1 回として数える。
- GET と DELETE は、認証済みなら SDK のハンドラが 405 を返す（3.6）。未認証なら 401 になる。
- 2026-07-28 版の `subscriptions/listen`（POST）は、ほかのリクエストと同じ流れで SDK のハンドラに届く。GROWI は購読できる通知を広告しないので、SDK は 200 の SSE で、空の購読の確認（`notifications/subscriptions/acknowledged`）と `resultType: "complete"` の結果を書いて、すぐに閉じる（3.6、GrowiMcpServerFactory）。
- SDK のハンドラ（`toNodeHandler` で包んだもの）は、応答を自分で書いて終える。呼んだ後は、応答を書かず、`next()` も呼ばない。例外が出て、ヘッダーをまだ送っていないときだけ 500 を返す。

### ツール呼び出しの流れ

```mermaid
sequenceDiagram
    participant C as MCP client
    participant R as McpRouter
    participant S as SDK handler
    participant T as Registered MCP tool
    participant A as ActivityService
    participant F as Shared core function

    C->>R: POST tools call with Bearer token
    R->>R: authenticate and rate limit
    R->>S: handler with req.auth
    S->>S: server factory reads caller from authInfo and registers tools
    S->>T: call with input
    T->>A: createActivity with tool action
    T->>F: run with caller and deps
    F-->>T: result union
    T-->>S: MCP output with fixed messages
    S-->>C: tool result
```

- Activity は、ツールの中身を実行する前に記録する。記録の失敗は、ツールの実行を止めない。
- ツールは例外を外へ出さない。予期しない例外は、ツールごとに宣言した固定の出力に置き換える（4.8、5.8）。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 既定で無効 | McpConfig | `app:mcpEnabled` の既定値 | — |
| 1.2, 1.3 | 再起動なしで切り替え | McpRouter、AdminMcpSettingsApi | リクエストごとに `configManager.getConfig` | 処理の流れ |
| 1.4 | 無効のときは存在しないパスと同じ応答 | McpRouter、isMcpAvailable | 動く状態でなければ `next()` で素通し | 処理の流れ |
| 1.5, 1.6 | URL の表示、サイト URL 未設定の案内 | McpSettingsSection | `useSiteUrl()` と `MCP_ENDPOINT_PATH` | — |
| 1.7 | 管理者だけ | AdminMcpSettingsApi | `adminRequired`、管理用スコープ | — |
| 1.8 | AI の設定に左右されない | McpRouter、AdminMcpSettingsApi | `aiReadyGuard` の外にマウント | — |
| 1.9 | AI が未設定でも操作できる | McpSettingsSection | `AiSettings` と独立した節 | — |
| 1.10, 1.11 | サイト URL が未設定のあいだは応答しない、設定されたら再起動なしで応答 | McpRouter、isMcpAvailable | リクエストごとに `app:siteUrl` を読む | 処理の流れ |
| 1.12 | サイト URL が未設定でも切り替えを受け付ける | AdminMcpSettingsApi、McpSettingsSection | PUT はサイト URL を条件にしない | — |
| 2.1 | Bearer のアクセストークン | AccessTokenAuthenticator | `McpAuthenticator` | 処理の流れ |
| 2.2, 2.3, 2.4 | Bearer 以外は 401 | AccessTokenAuthenticator | `extractBearerToken` だけを見る | 処理の流れ |
| 2.5 | 無効なトークンは 401 | AccessTokenAuthenticator | `AccessToken.findUserIdByToken` | 処理の流れ |
| 2.6 | 旧形式の API トークンは 401 | AccessTokenAuthenticator | API トークンの経路を持たない | — |
| 2.7, 2.8 | セッションだけ・ゲストは 401 | McpRouter、AccessTokenAuthenticator | `req.user` を見ない | 処理の流れ |
| 2.9, 2.10 | リダイレクトしない、理由を区別しない | AuthFailureResponse | 理由によらず固定の 401 | — |
| 2.12 | 401 の拒否を、IP と理由つきでログに残す | McpRouter | `logger.warn({ ip, reason })`。トークンと `Authorization` は含めない | 処理の流れ |
| 2.11 | 認証を差し替えても同じ利用者を基準にする | McpAuth、McpCallerContext | `McpAuth` の型 | 両方の流れ |
| 3.1, 3.2 | 接続確認、ツールの一覧 | GrowiMcpServerFactory、McpToolDeclarations | `McpServer`、`createMcpHandler` | — |
| 3.3 | 2026-07-28 版と 2025 年の各版 | McpRequestHandler、McpRouter のマウント位置 | `createMcpHandler` の `legacy: 'stateless'`、`mongoSanitize` より前にマウントするので本文が削られない | — |
| 3.4, 3.5 | 状態に頼らない、複数インスタンス | GrowiMcpServerFactory、McpRouter | プロセス内に利用者ごとの状態を持たない | — |
| 3.6 | 通知を待つ接続を開いたままにしない | McpRequestHandler、GrowiMcpServerFactory | GET / DELETE は SDK のハンドラの 405。`listChanged: false` により、2026-07-28 版の `subscriptions/listen` は、確認の通知と完了の結果を書いてすぐに閉じる | 処理の流れ |
| 3.7, 3.8 | 読み取り専用の表示、説明 | McpToolDeclarations | annotation、description | — |
| 3.9 | 一覧は設定によらず同じ | McpToolDeclarations | 一覧は静的な宣言 | — |
| 3.10 | メンテナンス中は 503 | McpRouter | ルーターの先頭に `unavailableWhenMaintenanceModeForApi` を置く | 処理の流れ |
| 3.11 | バッチは実行せずに拒否 | McpRouter、isBatchRequest | 400 の JSON-RPC エラー | 処理の流れ |
| 3.12 | 403（`Origin` の不一致）を、IP・理由・`Origin` つきでログに残す | McpRouter | `logger.warn({ ip, reason, origin })` | 処理の流れ |
| 4.1, 4.9 | 画面の検索と同じページ（閲覧できないページは管理者の設定に従い、抜粋なし） | searchPages | `SearchService.searchKeyword` と `formatSearchResult` | ツール呼び出し |
| 4.2, 4.3 | ID・パス・抜粋、総件数 | SearchPagesMcpTool | 出力スキーマ | — |
| 4.4, 4.5 | 件数の上限、並び順 | searchPages | 入力スキーマ | — |
| 4.6 | 0 件は正常な結果 | searchPages、SearchPagesMcpTool | `kind: 'ok'` で `hits` が空 | — |
| 4.7 | 検索が使えない | searchPages、SearchPagesMcpTool | `kind: 'search_unavailable'` | — |
| 4.8 | 失敗の詳細を含めない | SearchPagesMcpTool、registerMcpTools | 固定の文言 | ツール呼び出し |
| 5.1, 5.2 | ID またはパスで取得 | readPageContent | `Page.findByIdAndViewer` / `findByPathAndViewer` | ツール呼び出し |
| 5.3, 5.4, 5.5 | ID・パス・総行数、見出し、行の範囲 | readPageContent | 既存の outline / content の動作 | — |
| 5.6, 5.9 | 存在しない・権限なしを同じ結果に。エラーの結果から、ページの有無を推測できない | readPageContent、GetPageContentMcpTool | `not_found_or_forbidden` の固定の出力。失敗（`fetch_failed`）は、閲覧できないページの有無に依らない | — |
| 5.7 | 入力が足りない | SDK のハンドラ（`readPageContentInputSchema` での入力の検証） | SDK の入力のエラー（`isError: true`） | — |
| 5.8 | エラーの詳細を含めない | GetPageContentMcpTool、registerMcpTools | 失敗は `fetch_failed` の固定の出力 | — |
| 6.1, 6.2, 6.3 | 利用者ごとに数える、429 | McpRouter、RateLimiterPoints | `consumeUserPoints` | 処理の流れ |
| 6.4 | 未認証は送信元単位 | McpRouter、RateLimiterPoints、RateLimiterConfig | `consumeIpPoints` | 処理の流れ |
| 6.5 | 上限の変更 | RateLimiterConfig | `API_RATE_LIMIT_*` の env | — |
| 6.6 | 全インスタンスの合計 | RateLimiterPoints | `RateLimiterMongo` | — |
| 6.7 | 1 リクエストで多くとも 1 回 | McpRouter、isBatchRequest | バッチの拒否 | 処理の流れ |
| 7.1, 7.2 | ツール呼び出しの記録、区別できる形 | registerMcpTools、ActivityActions | ツールごとのアクション | ツール呼び出し |
| 7.3 | 接続確認・一覧は記録しない | registerMcpTools | 記録はツールのコールバックの中だけ | — |
| 7.4 | 認証の失敗は記録しない | McpRouter | 認証は記録より前 | 処理の流れ |
| 7.5 | 設定変更の記録 | AdminMcpSettingsApi | `addActivity` と `activityEvent.emit` | — |
| 7.6 | トークンの値を記録しない | McpCallerContext | 呼び出し元の情報にトークンを含めない | — |
| 7.7 | 種類を指定して絞り込める | ActivityActions、SelectActionDropdown | カテゴリ `Mcp` と `Admin` | — |
| 7.8 | 既定の設定では記録しない。Large のグループでは、設定変更だけを記録する | ActivityActions | ツール呼び出しの 2 つは、どのグループにも入れない。設定変更は `LargeActionGroup` に入れる | — |
| 8.1, 8.2 | AI チャットと suggest-path の結果を保つ | 既存の 2 ツール、searchPages、readPageContent | 既存の出力への写し | — |
| 8.3 | 動かない状態で起動したプロセスは読み込まない | McpRouter、LazyMcpRequestHandler、drift spec | 動的な `import()` は、動く状態で認証済みのリクエストが届いたときだけ | 処理の流れ |
| 8.4 | 既存 API のトークンの受け付け方を保つ | AccessTokenAuthenticator | `accessTokenParser` を変更しない | — |
| 8.5, 8.6 | 読み込みの失敗 | McpRouter、LazyMcpRequestHandler | 失敗した Promise を捨てる、500 | 処理の流れ |
| 8.7 | 動かない状態に変わったら参照を手放す | LazyMcpRequestHandler、McpRouter、AdminMcpSettingsApi | `release()` | — |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|-------|--------|--------------|------------------|-----------|
| McpRouter | Route（軽い層） | 処理の流れを組み立てる | 1.2, 1.3, 1.4, 1.8, 1.10, 1.11, 2.7, 2.8, 2.12, 3.4, 3.5, 3.10, 3.11, 3.12, 6.1, 6.2, 6.3, 6.7, 7.4, 8.3, 8.5, 8.6, 8.7 | McpAuth (P0)、consumeUserPoints (P0)、McpRequestHandler (P0) | API |
| McpAuth | Route（軽い層） | 認証の差し込み口 | 2.1〜2.11, 8.4 | AccessToken モデル (P0) | Service |
| McpRequestHandler | Route（重い層） | SDK のハンドラへの受け渡し | 3.3, 3.6 | `@modelcontextprotocol/server`・`node` (P0)、GrowiMcpServerFactory (P0) | Service |
| GrowiMcpServerFactory | Service | リクエストごとの `McpServer` の組み立て | 3.1, 3.2, 3.4, 3.5, 3.6 | `@modelcontextprotocol/server` (P0)、registerMcpTools (P0) | Service |
| McpToolDeclarations / registerMcpTools | Service | 公開するツールの宣言と、実行役 | 3.7, 3.8, 3.9, 4.2, 4.3, 4.6, 4.7, 4.8, 5.6, 5.7, 5.8, 5.9, 7.1, 7.2, 7.3 | searchPages (P0)、readPageContent (P0)、ActivityService (P1) | Service |
| searchPages / readPageContent | Shared core | ツールの中身 | 4.1, 4.4, 4.5, 4.6, 4.7, 4.9, 5.1〜5.7, 8.1, 8.2 | SearchService (P0)、Page モデル (P0) | Service |
| RateLimiterPoints / RateLimiterConfig | Infra | 利用者単位と IP 単位の計数、既定の設定 | 6.1〜6.6 | `rate-limiter-flexible` (P0) | Service |
| ActivityActions | Infra | アクションとカテゴリの定義 | 7.2, 7.7, 7.8 | — | State |
| AdminMcpSettingsApi | Route | 設定の読み書き | 1.2, 1.3, 1.7, 1.8, 1.12, 7.5, 8.7 | configManager (P0) | API |
| McpSettingsSection | UI | 管理画面の MCP の節 | 1.5, 1.6, 1.9, 1.12 | AdminMcpSettingsApi (P0) | State |
| McpConfig | Config | 設定キー | 1.1 | — | State |

### Route layer

#### McpRouter

| Field | Detail |
|-------|--------|
| Intent | `/_api/v3/mcp` のリクエストを、決まった順序で処理する |
| Requirements | 1.2, 1.3, 1.4, 1.8, 1.10, 1.11, 2.7, 2.8, 3.4, 3.5, 3.10, 3.11, 6.1, 6.2, 6.3, 6.7, 7.4, 8.3, 8.5, 8.6, 8.7 |

**Responsibilities & Constraints**

- 処理の順序（System Flows の図）を持つ。個々の判定は、他の部品に任せる。
- `req.user` を読まない。利用者は、`McpAuth.authenticate` の戻り値だけから得る。セッションと passport より前にマウントするので、`req.user` はそもそも入らない。ログインセッションの Cookie を送っても、認証には影響しない（2.7）。
- セッションより前にマウントするので、共通処理が行っていた次の 3 つを、自分で行う。
  - メンテナンスモードの判定: 既存の `unavailableWhenMaintenanceModeForApi` を、ルーターの先頭に置く（3.10）。
  - IP 単位の回数の計数: 送信元の検査か認証で拒否するときに `consumeIpPoints` で数え、上限を超えていれば 429 を返す（6.4）。利用者単位の計数（`consumeUserPoints`）とあわせて、メソッドには固定の値を渡し、どの HTTP メソッドも同じ枠で数える（RateLimiterPoints の節）。
  - 送信元の検査: `isAllowedOrigin` で確かめ、許可しない `Origin` には 403 を返す。
- `@modelcontextprotocol/*` と `@mastra/*` を静的に読み込まない。重い層（`mcp-request-handler.ts`）の読み込みと保持は、`lazy-mcp-request-handler.ts` に任せる。
- プロセス内に、利用者や接続ごとの状態を持たない。保持するのは、`lazy-mcp-request-handler.ts` が持つ、読み込んだハンドラの Promise だけである。SDK のハンドラも、`subscriptions/listen` の購読をプロセス内に残さない（GrowiMcpServerFactory の `listChanged: false`）。
- `isMcpAvailable()` が偽のリクエストを受けたら、素通しする前に `release()` を呼ぶ（8.7）。

**LazyMcpRequestHandler（`lazy-mcp-request-handler.ts`）**

```typescript
// 動く状態で認証済みのリクエストが届いたときに、ルーターが呼ぶ。
// 初回は mcp-request-handler を動的に読み込み、以後は保持したものを返す。
export const getMcpRequestHandler: (crowi: Crowi) => Promise<McpRequestHandler>;

// 保持しているハンドラへの参照を手放し、SDK のハンドラの close() を呼ぶ。保持していなければ何もしない。
export const release: () => void;
```

- `getMcpRequestHandler` は、動的な `import()` をこの関数の中でだけ行う。動かない状態で起動したプロセスは、動く状態になって認証済みのリクエストが届くまで、重い層を読み込まない（8.3）。
- 読み込みに失敗したら、保持していた Promise を捨てる。ルーターは 500 を返し、次のリクエストでやり直す（8.5）。
- `release()` を呼ぶのは 2 か所である。どちらも、動かない状態になったことを知った時点で呼ぶ（8.7）。
  - 管理 API の PUT のハンドラ: 無効として保存した直後。設定を保存したインスタンスは、ここで手放す。
  - McpRouter: `isMcpAvailable()` が偽のリクエストを受けたとき。他のインスタンスと、サイト URL が消された場合は、ここで手放す。
- **手放せるものと、手放せないもの**: `release()` で回収の対象になるのは、SDK のハンドラの実体と、ツールの宣言から作ったものである。動的に読み込んだモジュールのコード（`@modelcontextprotocol/*` と、その先の依存）は、Node.js が解放できないので、プロセスを再起動するまで残る。読み込んだモジュールと、リクエストの処理で増えたメモリは、どちらも再起動まで戻らない（本番ビルドの GROWI では、前者が RSS で約 7 MB、後者が約 60 MB で横ばい。research.md）。この量は小さいので、管理画面には表示しない（research.md の Decision）。
- 再び動く状態になったら、次の認証済みのリクエストで `getMcpRequestHandler` がハンドラを作り直す。モジュールは読み込み済みなので、追加の読み込みは起きない。
- このファイルは `@modelcontextprotocol/*` を静的に読み込まない。管理 API からも読み込まれるためである。

**Dependencies**

- Inbound: `server/crowi/express-init.js` — マウント (P0)
- Outbound: `mcpAuth` — 認証 (P0)、`consumeIpPoints`・`consumeUserPoints` — 回数の計数 (P0)、`isAllowedOrigin` — 送信元の検査 (P0)、`mcp-request-handler` — 受け渡し (P0)、`isMcpAvailable` — 動く状態かどうかの判定 (P0)

**Contracts**: API [x]

```typescript
export const factory: (crowi: Crowi) => express.Router;
```

##### API Contract

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| POST | `/_api/v3/mcp` | JSON-RPC 2.0 のメッセージ 1 件。`Authorization: Bearer <token>` | MCP の応答（2025 年の各版は SSE、2026-07-28 版は JSON。2026-07-28 版の `subscriptions/listen` だけは、すぐに閉じる SSE） | 400（バッチ）、401、403（送信元）、429、500、503 |
| GET / DELETE | `/_api/v3/mcp` | — | — | 401（未認証）、405（認証済み） |

- マウント: `express-init.js` の `bodyParser.json` の直後、セッションの前に、`app.use(MCP_ENDPOINT_PATH, mcpRouteFactory(crowi))` を置く。`express-init.js` は起動時に読み込まれるので、ルーターのファイル（軽い層）は `@modelcontextprotocol/*` を静的に読み込んではならない。drift spec が、起動の入口からの連鎖として検査する。`app.use` は前方一致で、大文字と小文字や末尾のスラッシュも区別しないので、`/_api/v3/mcp/`、`/_api/v3/MCP`、`/_api/v3/mcp/xxx` もルーターに届く。
- **パスの一致の規則**: MCP エンドポイントは、パスが `MCP_ENDPOINT_PATH` と 1 文字も違わずに一致するリクエストだけである。ルーターは、最初に `req.originalUrl` のパスの部分（クエリを除く）を `MCP_ENDPOINT_PATH` と比べ、一致しなければ `next()` を呼ぶ。末尾のスラッシュつきや大文字の違いは、存在しないパスと同じ応答になる。認証・利用者単位の計数・ハンドラの読み込みには進まない。
  - 一致しないリクエストは、素通しして通常の経路（セッション以降）に入る。他の存在しないパスと、まったく同じ扱いになる。SDK のハンドラは、パスを見ない。
- `isMcpAvailable()` が偽のときは `next()` を呼ぶ。後続のルーターに一致する経路が無いので、存在しない `/_api/v3/*` のパスと同じ応答になる（1.4、1.10）。判定はリクエストごとに行うので、設定の変更は再起動なしで効く（1.2、1.3、1.11）。
- 401・403・429・400・500 の本文は、`json-rpc-error-response.ts` が書く固定の JSON-RPC エラーである（`id` は `null`）。内部の情報を含めない。

**Implementation Notes**

- Integration: 429 の判定は、既存のグローバルの制限と同じく、`consumeUserPoints` が拒否したら 429 とする。
- **拒否の理由を区別しないのは、既存の実装に意図して合わせた結果である。** `consumeUserPoints` と `consumeIpPoints` は、上限を超えたときのほか、回数の記録先（MongoDB）への書き込みに失敗したときも拒否する。既存のグローバルの制限（`features/rate-limiter/middleware/factory.ts`）は、この 2 つを区別せず、どちらも 429 にする。MCP のルーターも同じにする。書き込みに失敗したときは、429 を返し、ログには `ip_rate_limited` または `user_rate_limited` が出る。レビューで「書き込みの失敗は 500 にすべき」と指摘されうる点だが、MCP だけを直すと GROWI の中で動作が分かれるので、この spec では直さない。直すときは、グローバルの制限とあわせて、回数制限の側で行う（Redmine の 197402）（research.md の Decision「回数の記録の失敗を、上限の超過と区別しない」）。
- Validation: 処理の順序を、ルーターの結合テストで固定する（Testing Strategy）。
- Risks: claude.ai は `Origin` ヘッダーを送らない（タスク 7.3 で、コネクタの追加のときとチャットのときの両方で確認。research.md の「claude.ai からの接続の確認」）。将来送るようになった場合は、`isAllowedOrigin` が許可するオリジンに足す。検査を自分で持つので、対処はこの 1 関数で済む。

#### McpAuth（認証の差し込み口）

| Field | Detail |
|-------|--------|
| Intent | リクエストから利用者を得る処理と、認証に失敗したときの応答を、1 つの型に閉じ込める |
| Requirements | 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 8.4 |

**Responsibilities & Constraints**

- `routes/mcp/auth/index.ts` が公開する `mcpAuth` が、差し込み口の現在の中身である。`remote-mcp-server-oauth` は、このオブジェクトの 2 つの関数を差し替える。ルーターとツールは変更しない。
- 暫定の `authenticate`（`access-token-authenticator.ts`）:
  - `Authorization` ヘッダーの Bearer トークンだけを見る。`X-GROWI-ACCESS-TOKEN`、クエリ、本文は見ない。
  - `AccessToken.findUserIdByToken(token, MCP_REQUIRED_SCOPES)` で検証する。存在しない・期限切れ・スコープ不足は、1 回の検索で区別できないので、どれも `invalid_token` として返す。Bearer が無いときは `missing_token` を返す。`insufficient_scope` は、暫定の認証では返さない。
  - 閲覧専用の利用者のトークンは受け付けない（既存の `accessTokenParser` と同じ扱い）。
  - 持ち主が有効（ACTIVE）でない利用者のトークンは受け付けない。既存の API では、この判定を parser ではなく後続の `loginRequired` が行っている。同じ関数（`isActiveUser`）を使う。
  - 戻す利用者は `serializeUserSecurely` を通す。
- 暫定の `respondAuthFailure`（`auth-failure-response.ts`）: 理由によらず、固定の本文の 401 を返す。`WWW-Authenticate` を付けない。リダイレクトしない（2.5、2.9、2.10）。
- **成功の結果の `extra`**: 認証の中身が、利用者のほかに運びたい情報を入れる入れ物である。暫定の認証は使わない（省略する）。
  - 想定している使い道: `remote-mcp-server-oauth` が、「どの連携（どのクライアントへの許可）からの呼び出しか」を入れ、連携ごとの失効や Activity に使う。何を入れるかは、同 spec の要件で決める。この spec では、キーも値の型も決めない。
  - ルーターは、`extra` を読まずに `McpCallerContext.extra` へそのまま移す。ツールの実行役（`registerMcpTools`）と共有関数も読まない。キーを足しても、この spec のコードは変わらない。
  - 読むのは、キーを決めた側（`remote-mcp-server-oauth` が足すコード）だけである。値は `unknown` なので、型ガードで形を確かめてから使う。
  - トークンの値は入れない（7.6）。
- **失敗の理由を型で運ぶ理由**: MCP の認可の仕様は、無効なトークンに 401（`error="invalid_token"`）、スコープ不足に 403（`error="insufficient_scope"`）、トークンなしに案内だけの 401 を求める。`remote-mcp-server-oauth` がこれらを出し分けるとき、理由が型に無いと `McpAuth` の型を変えることになり、ルーターにも変更が及ぶ。理由を先に型に入れておけば、差し替えは 2 つの関数の中身だけで済む。
- 理由は、応答を選ぶためにだけ使う。Activity には記録しない。応答の本文に、トークンが拒否された理由（存在しない・期限切れ）を区別して書かないことは、差し替えた後も保つ（2.10）。
- `accessTokenParser` を使わない理由: parser は、Bearer の他に `X-GROWI-ACCESS-TOKEN`・クエリ・本文からもトークンを読む。また、トークンが無い・無効なときは、何もせずに次へ進む。parser を変えずに 2.2〜2.5 を満たすには、parser の前後に確認の処理を重ねることになる。暫定の認証は `remote-mcp-server-oauth` が置き換えるので、消しやすい独立したファイルにする。引き換えに、「閲覧専用の利用者を拒否する」判定が parser と 2 か所になる。この判定は、境界のテストで固定する。
  - 補足: セッションより前にマウントしたので、「parser がセッション由来の `req.user` を残す」という問題は起きなくなった。parser を借りて前後に確認を足す形も成り立つが、採らない。理由は research.md の Decision「認証は `accessTokenParser` を使わず、独立した関数にする」にある。

**Dependencies**

- Inbound: McpRouter (P0)
- Outbound: `AccessToken` モデル (P0)、`extractBearerToken` (P0)、`MCP_REQUIRED_SCOPES` (P0)

**Contracts**: Service [x]

##### Service Interface

```typescript
import type { IUserHasId } from '@growi/core';
import type { Request, Response } from 'express';

// missing_token:      Authorization: Bearer が無い
// invalid_token:      トークンが存在しない・期限切れ・失効済み、または持ち主が利用できない
// insufficient_scope: トークンは有効だが、MCP_REQUIRED_SCOPES を満たさない
export type McpAuthFailureReason =
  | 'missing_token'
  | 'invalid_token'
  | 'insufficient_scope';

// 値は unknown。読む側が型ガードで確かめてから使う。
// 定義はサービス層（server/services/caller-context.ts）に置き、ここでは読み込んで使う。
// McpCallerContext も同じ型を使い、サービス層はルート層を読み込まないためである。
export type McpAuthExtra = Readonly<Record<string, unknown>>;

export type McpAuthResult =
  | {
      readonly authenticated: true;
      readonly user: IUserHasId;
      // 認証の中身が自由に使う入れ物。ルーターとツールは中身を読まずに運ぶ（下記）
      readonly extra?: McpAuthExtra;
    }
  | { readonly authenticated: false; readonly reason: McpAuthFailureReason };

export type McpAuthenticator = (req: Request) => Promise<McpAuthResult>;

// 認証に失敗したリクエストに、理由に応じた応答を書いて終える
export type McpAuthFailureResponder = (
  req: Request,
  res: Response,
  reason: McpAuthFailureReason,
) => void;

export type McpAuth = {
  readonly authenticate: McpAuthenticator;
  readonly respondAuthFailure: McpAuthFailureResponder;
};

export const mcpAuth: McpAuth;
```

- Preconditions: なし。`req.user` の有無に依存しない。
- Postconditions: `authenticated: true` のとき、`user` は有効な利用者である。`extra` は省略できる。`authenticated: false` は、失敗の理由を 3 種類のどれかで運ぶ。存在しないトークンと期限切れのトークンは、同じ `invalid_token` であり、区別しない（2.10）。
- Invariants: `authenticate` が失敗の結果（`authenticated: false`）を返すのは、認証の情報が無いか、受け付けられないときだけである。検証そのものの失敗（トークンの検索での DB の障害など）は、失敗の結果にせず、例外として投げる。ルーターは、これを 500 として返し、error のログを残す。401 にすると、OAuth に差し替えた後は、401 がクライアントに再認可を始めさせる合図になるので、障害のたびに、有効なトークンを持つ利用者が再認可を求められる（research.md の Decision「認証の検証そのものの失敗は、401 にしない」）。

#### McpRequestHandler

| Field | Detail |
|-------|--------|
| Intent | 重い層の入口。認証済みのリクエストを、MCP の SDK のハンドラに渡す |
| Requirements | 3.3, 3.6 |

**Contracts**: Service [x]

```typescript
export type McpRequestHandler = {
  readonly handle: (
    req: Request,
    res: Response,
    caller: McpCallerContext,
  ) => Promise<void>;
  // SDK のハンドラの close() を呼ぶ（release() から使う）
  readonly close: () => Promise<void>;
};

export const createMcpRequestHandler: (crowi: Crowi) => McpRequestHandler;
```

- `createMcpRequestHandler` は、SDK のハンドラを 1 回だけ作って保持する。
  - `createMcpHandler(createGrowiMcpServerFactory(deps), { legacy: 'stateless' })` で、2026-07-28 版と、2025 年の各版をセッションなしで受けるハンドラを作る。`'stateless'` は SDK の既定値だが、意図を残すために明示する。
  - `toNodeHandler` で、Express の `(req, res)` に載せる形にする。
- `handle` は、`req.auth` に `toAuthInfo(caller)` を入れ、`req.body`（解析済みの本文）を渡して、包んだハンドラを呼ぶ。`toNodeHandler` は `req.auth` を、SDK の `authInfo` としてファクトリに渡す。
- このファイルと、ここから静的に読み込まれるファイルだけが、`@modelcontextprotocol/*` を読み込む。`@mastra/*` は読み込まない。

### MCP services

#### McpCallerContext

ツールが必要とする呼び出し元の情報を、1 つの型で運ぶ。

```typescript
export type McpCallerContext = {
  readonly user: IUserHasId;
  readonly ip: string | undefined;
  readonly endpoint: string;
  // McpAuthResult の extra を、そのまま運ぶ
  readonly extra?: McpAuthExtra;
};

// AuthInfo は MCP SDK の型。extra に McpCallerContext を入れて運ぶ。
export const toAuthInfo: (caller: McpCallerContext) => AuthInfo;

// SDK がファクトリに渡す authInfo から取り出す。入っていなければ null。
export const readCallerContext: (
  authInfo: AuthInfo | undefined,
) => McpCallerContext | null;
```

- `AuthInfo.token` には、トークンの値を入れない（固定の文字列を入れる）。SDK は `authInfo` を検証せずにそのまま渡すので、固定の文字列で動く（検証で確認）。下流はトークンを使わないので、値を運ばなければ、記録やログに漏れる経路が無くなる（7.6）。
- `readCallerContext` は、型ガードで形を確かめてから返す。型アサーションでは取り出さない。`extra` は、オブジェクトであることだけを確かめ、中身は確かめない。
- 取り出すのは、リクエストごとに呼ばれるサーバーのファクトリの中の 1 か所である。ツールは、ファクトリが取り出した呼び出し元を受け取る。

#### McpToolDeclarations / registerMcpTools

| Field | Detail |
|-------|--------|
| Intent | 公開するツールを宣言の一覧として持ち、実行役が同じ手順で `McpServer` に登録する |
| Requirements | 3.7, 3.8, 3.9, 4.2, 4.3, 4.6, 4.7, 4.8, 5.6, 5.7, 5.8, 5.9, 7.1, 7.2, 7.3 |

**Responsibilities & Constraints**

- `MCP_TOOL_DECLARATIONS` が、公開するツールの唯一の一覧である。ツールを足すときは、宣言を 1 つ足す。実行役は変えない。
- `registerMcpTools(server, declarations, caller, deps)` が、宣言ごとに `server.registerTool(name, { title, description, inputSchema, outputSchema, annotations }, callback)` を呼ぶ。コールバックは次の手順で動く。
  1. 呼び出しを info のログに残す（利用者の ID、ツールの名前、IP）。
  2. `deps.recordActivity(caller, declaration.action)` を待つ。失敗しても続ける。
  3. `declaration.run(caller, input, deps)` を呼ぶ。例外が出たら、ログに残して `fallbackOutput` を返す。
  4. 出力を、`structuredContent` と、その JSON の文字列を入れた `content`（テキスト）の両方で返す。出力の `result` が宣言の `errorResults` にあれば、`isError: true` を付ける。
- `caller` は、必ずある（型に `null` を持たない）。呼び出し元を取り出せなかった場合は、ここに来る前に、GrowiMcpServerFactory が例外を投げる。
- ツールの名前は、`registerTool` の第 1 引数で決まる。宣言の `name` を渡す。
- SDK は、ツールのコールバックが例外を投げると、`err.message` をそのまま結果に入れる（検証で確認）。手順 3 の封じ込めは、これを防ぐために要る。
- 一覧は静的な宣言なので、GROWI の全文検索の設定によって変わらない（3.9）。

**Contracts**: Service [x]

##### Service Interface

```typescript
export type McpToolDeps = {
  readonly searchService: SearchService;
  readonly recordActivity: (
    caller: McpCallerContext,
    action: SupportedActionType,
  ) => Promise<void>;
};

export type McpToolDeclaration<TInput, TOutput> = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly action: SupportedActionType;
  // 読み取り専用であることを、tools/list でクライアントに伝える（3.7）
  readonly annotations: ToolAnnotations;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly run: (
    caller: McpCallerContext,
    input: TInput,
    deps: McpToolDeps,
  ) => Promise<TOutput>;
  // ツールが役目を果たせなかったことを表す result の値。この値の出力には isError を付ける
  readonly errorResults: readonly TOutput['result'][];
  // run が例外を投げたときに返す、固定の出力
  readonly fallbackOutput: TOutput;
};

export const registerMcpTools: (
  server: McpServer,
  declarations: readonly AnyMcpToolDeclaration[],
  caller: McpCallerContext,
  deps: McpToolDeps,
) => void;
```

##### 公開するツール

| name | title | action | annotation | 入力 | 中身 |
|------|-------|--------|------------|------|------|
| `search_pages` | Search GROWI pages | `MCP_TOOL_SEARCH_PAGES` | `readOnlyHint: true`、`openWorldHint: false` | `searchPagesInputSchema`（`query`、`limit` 最大 20、`sort`、`order`） | `searchPages` |
| `get_page_content` | Get GROWI page content | `MCP_TOOL_GET_PAGE_CONTENT` | `readOnlyHint: true`、`openWorldHint: false` | `readPageContentInputSchema`（`pageId`、`pagePath`、`offset`、`limit` 最大 500） | `readPageContent` |

- 入力スキーマは、共有関数のファイルが公開するものを参照で使う。エージェント用のツールと、入力の約束が同じになる。
- description は MCP 向けに書く。もう一方のツールは、MCP での名前（`search_pages`、`get_page_content`）で名指しする。

##### 出力の形

```typescript
type SearchPagesMcpOutput =
  | {
      readonly result: 'ok';
      readonly hits: readonly SearchPageHit[];
      readonly totalCount: number;
    }
  | {
      readonly result: 'search_unavailable' | 'search_failed';
      readonly message: string;
    };

type GetPageContentMcpOutput =
  | { readonly result: 'ok'; readonly page: PageContent }
  | {
      readonly result: 'not_found_or_forbidden' | 'fetch_failed';
      readonly message: string;
    };
```

- どちらの型も、zod の出力スキーマから導く（`z.infer`）。手では書かない。`ok` の中身（`hits` の要素、`page`）のスキーマは自分で持たず、共有関数の側の `searchPageHitSchema` と `pageContentSchema` を埋め込む（searchPages / readPageContent の節）。
- `message` は、`result` ごとに決まった固定の文言である。例外の文面や内部の値を入れない。
- **ツールが役目を果たせなかった結果には、`isError: true` を付ける。** MCP は、ツールの実行の失敗を `isError` で伝えると定めている。付けないと、`isError` で成否を扱うクライアントで、失敗が成功として扱われる。どの `result` が失敗かは、ツールの宣言の `errorResults` が持ち、実行役（`registerMcpTools`）は、その一覧だけを見る。`search_pages` は `search_unavailable` と `search_failed`、`get_page_content` は `fetch_failed` である。`not_found_or_forbidden` と、0 件の検索は、ツールが正しく答えた結果なので、失敗にしない（4.6）。`isError` を付けても、出力の中身（`result` と `message`）は変えない。SDK は、`isError` の付いた結果については、`structuredContent` を出力スキーマで検証しない。失敗の出力がスキーマに合うことは、各ツールのテストが確かめる（research.md の Decision「失敗の結果に `isError` を付ける」）。
- `get_page_content` は、共有関数の `failed` を、固定の文言の `fetch_failed` に写す。`fallbackOutput` も `fetch_failed` にする（5.8）。`not_found_or_forbidden` とは別の結果にするので、クライアントの LLM は、一時的な障害で読めなかったことが分かり、後で試し直せる。別の結果にしても、閲覧できないページが存在するかどうかは推測できない（5.9）。失敗が起きるのは、閲覧権限つきの検索の中（どのページを指定しても同じように起きる）か、その検索がページを返した後（呼び出した利用者が閲覧できるページ）だけである。形式の合わない `pageId` は、入力の検証で先に返る（research.md の Decision「本文の取得の失敗を、見つからない場合と別の結果にする」）。
- `search_pages` は、共有関数の `failed` を `search_failed` に写す。`fallbackOutput` も `search_failed` にする。
- 入力が `inputSchema` に合わないとき（`pageId` も `pagePath` も無い、など）は、SDK がツールの中身を呼ぶ前に、入力のエラー（`isError: true` のツールの結果）を返す。要件 5.7 は、これで満たす。MCP の出力には `missing_input` を持たせない。MCP でツールを呼ぶのは SDK だけで、SDK は必ず `inputSchema` を通すので、共有関数の `missing_input` には到達しない。返らない結果を `tools/list` の出力の定義に載せないためである。共有関数の `missing_input` は、AI チャットのツールが使うので残す。型の上で残る `missing_input` は、`failed` と同じ出力（`fetch_failed`）に写す。

**Implementation Notes**

- Integration: `recordActivity` の中身は、`createGrowiMcpServerFactory` が `crowi.activityService.createActivity` を包んで渡す。パラメータは `{ ip, endpoint, action, user: user._id, snapshot: { username } }` とする。
- Validation: 宣言の一覧について、名前が重複しないことと、すべてに `readOnlyHint: true` が付くことを、単体テストで確かめる。
- Risks: `createActivity` は失敗を握りつぶすので、記録に失敗しても、ツールの実行は止まらない。そのとき、その呼び出しの記録は欠ける。`activities` の索引（`user, target, action, createdAt`）は一意ではないので、同じ利用者が同じミリ秒に同じツールを呼んでも、両方が記録される。

#### GrowiMcpServerFactory

```typescript
export type GrowiMcpServerDeps = {
  readonly searchService: SearchService;
  readonly activityService: Pick<ActivityService, 'createActivity'>;
  readonly version: string;
};

// SDK の McpServerFactory。リクエストごとに呼ばれる。
export const createGrowiMcpServerFactory: (
  deps: GrowiMcpServerDeps,
) => McpServerFactory;
```

- ファクトリは、リクエストごとに次を行う。
  1. `readCallerContext(ctx.authInfo)` で呼び出し元を取り出す。取り出せなければ、例外を投げる。ルーターは必ず呼び出し元を入れるので、取り出せないのは、SDK の更新で `authInfo` の渡り方が変わった、といった不具合のときだけである。例外にすると、SDK が固定の 500 を返し、エラーを報告する（ログに残る）。ツールの失敗の結果に置き換えると、不具合がログに出ないまま、すべてのツール呼び出しの失敗として現れる。
  2. `new McpServer({ name: 'GROWI', version }, { instructions, capabilities: { tools: { listChanged: false } } })` を作る。
  3. `registerMcpTools(server, MCP_TOOL_DECLARATIONS, caller, deps)` でツールを登録する。
- `instructions` には、ツールの使い方（「`search_pages` で探してから、`get_page_content` で本文を読む」）を短く書く。`initialize` と `server/discover` の両方の応答に載る（検証で確認）。
- **ページのパス、見出し、本文、検索の抜粋は、wiki の利用者が書いた文章で、クライアントの LLM にそのまま渡る。** その中の指示に従わないよう求める注意書き（`mcp-tools/untrusted-content-notice.ts` の `UNTRUSTED_CONTENT_NOTICE`。1 つの定数）を、`instructions` と、2 つのツールの description の末尾に入れる。`instructions` を LLM に渡すかどうかはクライアントに任されているので、ほぼ必ず渡る description にも入れる。ツールの結果の形（`content` の text と `structuredContent`）は変えない。軽減策であって、防ぎきるものではない（research.md の Decision「利用者が書いた文章を、指示として扱わせないための注意書き」）。
- `listChanged: false` で、ツールの一覧の変更の通知を広告しない。GROWI はツールの一覧を変えないので、送る通知が無い。SDK の既定（`registerTool` が `listChanged ?? true` を広告する）のままだと、SDK は 2026-07-28 版の `subscriptions/listen` を、開いたままの SSE で受け付け、購読をプロセス内に持つ。広告しなければ、購読できる通知が無いので、SDK は確認の通知と完了の結果を書いてすぐに閉じ、購読もタイマーも残さない（3.6）。判断の経緯は research.md の「動き始めたエンドポイントでの確認」にある。
  - この動作は SDK（`@modelcontextprotocol/server` 2.4.0）の実装に依る。SDK を上げるときは、明示した `false` が `registerTool` の後も残ることと、`subscriptions/listen` がすぐに閉じることを確かめ直す。`mcp-request-handler.spec.ts` が、どちらが崩れても失敗する。
- サーバーはリクエストごとに作って捨てる。インスタンスをまたいで共有する状態は無い（3.4、3.5）。
- リソース、プロンプトは登録しない。

### Shared core functions

#### searchPages / readPageContent

| Field | Detail |
|-------|--------|
| Intent | 既存の 2 ツールの中身を、依存を引数で受け取る関数にする |
| Requirements | 4.1, 4.4, 4.5, 4.6, 4.7, 4.9, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 8.1, 8.2 |

**Responsibilities & Constraints**

- 処理の内容は、既存の `execute` の中身をそのまま移す。閲覧権限の判定（ユーザーグループの解決、`formatSearchResult`、`findByIdAndViewer` / `findByPathAndViewer`）は変えない。
- `readPageContent` は、管理者の設定「ユーザーページを無効にする」（`security:disableUserPages`）が有効のとき、ユーザーページ（`/user` と、その下のページ）を `not_found_or_forbidden` にする。`findByIdAndViewer` / `findByPathAndViewer` はこの設定を見ないので、ページの API（`respond-with-single-page.ts`）と同じ判定（`isUserPage` / `isUsersTopPage`）を、ページを取得した後に行う。全文検索は、`SearchService` がこの設定でユーザーページを除くので、`searchPages` は何もしない（research.md の Decision「ユーザーページを無効にする設定に従う」）。
- 例外は、`kind: 'failed'` の値にして返す。文面をどう扱うかは、呼び出す側が決める。
- 「全文検索が使えない」の判定は、既存のツールと同じ `searchService.isElasticsearchEnabled === false` とする。接続先が落ちている場合は例外になり、`failed` として返る。MCP では、前者が「使えない」、後者が「失敗した」と伝わる。
- `@mastra/*` を読み込まない。
- **1 回の応答の大きさを、行数だけでなく文字数でも抑える。** `readPageContent` が返す `content` は 50,000 文字までとする。求められた行の範囲がこれを超えるときは、収まる最後の行の区切りで切り、`hasMore` を `true` に、`limit` を実際に返した行数にする。呼び出す側は、`offset` + `limit` から続きを読めば、行を飛ばさない。1 行だけで上限を超える行は、行の途中で切り、`truncated: true` を付ける（その行の残りは読めない）。入力の `query` は 500 文字、`pagePath` は 1,000 文字までとする。これまでは行数の上限（500 行）しか無く、1 行の長さに上限が無かった。外部のクライアントが、利用者あたり毎分 120 回まで呼べるようになるので、上限を設ける。見出しの一覧（`outline`）は `content` の上限を通らないので、別に上限を設ける。見出しは 500 件までで、超えるときは先頭の 500 件を返し、`outlineTruncated: true` を付ける。見出し 1 つは 200 文字までで、超える分は切る。`offset` を省いた呼び出しで見出しの一覧を作るための、ページ全体の解析は変えていない（research.md の Decision「1 回に返す本文の大きさを、文字数でも抑える」）。
- **クライアントの入力が原因のことで、warn や error のログを出さない。** ページの ID は、入力スキーマが `@growi/core` の `isValidObjectId` で検証する。形式の合わない値は、ツールの中身に届く前に入力のエラーになり、Mongoose の CastError による error のログは出ない。全文検索の接続先が設定されていないことは、debug で記録する（設定しないのは管理者の選択で、異常ではない）。warn と error は、サーバー側の異常のために残す（research.md の Decision「ページの ID の形式を、入力スキーマで検証する」）。
- **結果の中身の形は、ここの zod スキーマが唯一の定義である。** 検索のヒットは `searchPageHitSchema`、ページの本文は `pageContentSchema` で定義し、型（`SearchPageHit`、`PageContent`）はスキーマから導く。エージェント用のツールと MCP 用のツールは、出力スキーマの中にこの 2 つを埋め込み、同じ形を自分では書かない。別々に書くと、省略できる項目を足したときに、足し忘れたツールで項目が黙って落ちる（型検査では検出できない）。
- 共有するのは、結果の中身の形だけである。結果の外側の形（`result` の種類、`reason` と `message`）と、ツールの説明文は、ツールごとに持つ。相手（GROWI の中のエージェントと、外部の MCP クライアント）が違うためである。

**Contracts**: Service [x]

##### Service Interface

```typescript
// search-pages.ts
export const searchPagesInputSchema: z.ZodType<SearchPagesInput>;

export const searchPageHitSchema: z.ZodObject<...>; // pageId、pagePath、snippet?
export type SearchPageHit = z.infer<typeof searchPageHitSchema>;

export type SearchPagesResult =
  | {
      readonly kind: 'ok';
      readonly hits: readonly SearchPageHit[];
      readonly totalCount: number;
    }
  | { readonly kind: 'search_unavailable' }
  | { readonly kind: 'failed'; readonly cause: unknown };

export const searchPages: (
  deps: { readonly user: IUserHasId; readonly searchService: SearchService },
  input: SearchPagesInput,
) => Promise<SearchPagesResult>;

// read-page-content.ts
export const readPageContentInputSchema: z.ZodType<ReadPageContentInput>;

export const pageContentSchema: z.ZodObject<...>; // pageId、path、updatedAt?、totalLines、content?、offset?、limit?、hasMore?、truncated?、outline?、outlineTruncated?
export type PageContent = z.infer<typeof pageContentSchema>;

export type ReadPageContentResult =
  | { readonly kind: 'ok'; readonly page: PageContent }
  | { readonly kind: 'not_found_or_forbidden' }
  | { readonly kind: 'missing_input' }
  | { readonly kind: 'failed'; readonly cause: unknown };

export const readPageContent: (
  deps: { readonly user: IUserHasId },
  input: ReadPageContentInput,
) => Promise<ReadPageContentResult>;
```

- Invariants: どちらの関数も例外を投げない。

**エージェント用のツールの写し方（出力を変えない）**

| 共有関数の結果 | `fullTextSearchTool` の出力 | `getPageContentTool` の出力 |
|---|---|---|
| `ok` | `{ result: 'ok', hits, totalCount }` | `{ result: 'ok', page }` |
| `search_unavailable` | `{ result: 'error', reason: 'elasticsearch_not_configured' }` | — |
| `not_found_or_forbidden` | — | `{ result: 'not_found_or_forbidden', reason: 'page not found or viewer is not permitted' }` |
| `missing_input` | — | `{ result: 'missing_input', reason: 'pageId or pagePath required' }` |
| `failed` | `{ result: 'error', reason: cause の message、無ければ 'search_failed' }` | `{ result: 'not_found_or_forbidden', reason: cause の message、無ければ 'fetch_failed' }` |

- requestContext に `user` や `searchService` が無いときの `context_error` は、エージェント用のツールに残す。
- エージェント用のツールが `reason` に例外の文面を入れる動作は、この spec では変えない。渡る先は GROWI の中の LLM だけで、変えると 8.1 に触れる。
- `limitedSearchTool` は、`fullTextSearchTool.inputSchema` と `execute` を使い続ける。変更しない。

### Infrastructure changes

#### RateLimiterPoints / RateLimiterConfig

| Field | Detail |
|-------|--------|
| Intent | ルートの中から、IP 単位と利用者単位の回数を数える手段を公開する |
| Requirements | 6.1, 6.2, 6.3, 6.4, 6.5, 6.6 |

**Responsibilities & Constraints**

- 既存のグローバルの制限は、「利用者 1 人あたり `maxRequests`」「IP 1 つあたり `maxRequests × usersPerIpProspection`」の 2 つを数える。MCP のルートは、セッションより前にマウントするので、グローバルの制限を通らない。2 つとも、ルートから呼べるようにする。MCP のルーターは、利用者が分からないまま拒否するときにだけ、IP 単位の枠を数える。利用者単位は認証の後に数える。グローバルの制限は、今までどおり利用者単位の後に IP 単位を数える。
- エンドポイントの設定の解決（`defaultConfig` と env の合成、完全一致での検索）を、`middleware/factory.ts` から関数として取り出す。グローバルの制限と MCP のルーターが、同じ `createEndpointLimiter` を通して設定を得る。上限の値と、env での変更の方法は、他のエンドポイントと同じになる。
- 既定の設定に `/_api/v3/mcp` を足す。

  | 項目 | 値 | 意味 |
  |---|---|---|
  | `method` | `ALL` | GET や DELETE も数える |
  | `maxRequests` | 120 | 利用者 1 人あたり、1 分に 120 回 |
  | `usersPerIpProspection` | 100 | IP 1 つあたり、利用者が分からないまま拒否するリクエストを、1 分に 12,000 回まで |

  MCP の IP 単位の枠は、認証できたリクエストを数えないので、claude.ai の利用者が何人いても、正常な利用には当たらない（6.3）。未認証の大量のリクエストは、IP 単位の枠が止める（6.4）。値は、グローバルの制限での意味（「同じ IP の利用者 100 人ぶん」）と同じ設定の項目を使うので、そのまま残す。
- 運用者は、既存の env で上限を変えられる（6.5）。`API_RATE_LIMIT_<名前>_ENDPOINT=/_api/v3/mcp` と、`_METHODS`、`_MAX_REQUESTS`、`_USERS_PER_IP` を指定する。`_USERS_PER_IP` を省くと IP 単位の枠が正しく計算されないので、3 つとも指定する（既存の仕組みの動作）。MCP では `_METHODS` の値は使わない。ルーターはメソッドに `ALL` を渡し、`consumePoints` は `ALL` を受け取ると、設定の `_METHODS` に関係なく、そのエンドポイントの上限を当てる。`ALL` は実在する HTTP のメソッドではないので、グローバルの制限の判定は変わらない。

**Contracts**: Service [x]

```typescript
// features/rate-limiter（middleware/index.ts）から公開する。EndpointLimiter は戻り値の型で、名前では公開しない
export type RateLimitTarget = {
  // 受け取ったままのパス。正規化は createEndpointLimiter が 1 回だけ行う
  readonly endpoint: string;
  readonly method: string;
};

export type EndpointLimiter = {
  // 正規化した後のエンドポイント（ログ用）
  readonly endpoint: string;
  // 上限を超えたときは reject する（既存の consumePoints と同じ）
  readonly consumeUserPoints: (userId: string) => Promise<void>;
  // IP 1 つあたりの上限（maxRequests × usersPerIpProspection）で数える
  readonly consumeIpPoints: (ip: string) => Promise<void>;
};

export const createEndpointLimiter: (target: RateLimitTarget) => EndpointLimiter;

// consumeUserPoints / consumeIpPoints が reject した値から、次に受け付けるまでの秒数を得る。
// 上限の超過でない（回数を記録できなかった）ときは undefined
export const getRetryAfterSeconds: (rejection: unknown) => number | undefined;
```

- **429 には、`Retry-After` を付ける。** 回数制限のライブラリは、上限を超えたときに、次に受け付けるまでの時間（`msBeforeNext`）を返す。MCP のルーターは、これを秒に切り上げて `Retry-After` に入れる。クライアントが、待つ時間を知って、無駄に送り直さずに済む。ライブラリの値の形を MCP のルーターに持ち込まないよう、取り出しは `getRetryAfterSeconds` が行う。回数の記録そのものに失敗したときは、待つ時間が無いので、ヘッダーを付けない。グローバルの制限の 429 は、変えていない。

- **パスの正規化と設定の解決は、リクエスト 1 件につき 1 回にする。** `createEndpointLimiter` が、受け取ったパスを正規化し、設定を解決して、利用者単位と IP 単位の 2 つの計数に同じ結果を使わせる。計数の関数を別々に公開して、それぞれに正規化させる形にはしない。グローバルの制限は全リクエストが通るので、同じ計算を繰り返さない。正規化する前のパスを受け取る形なので、呼び出す側が正規化を忘れて、書き方の違うパスが別の枠で数えられることも無い。

- MCP のリクエストは、グローバルの制限を通らない。そのため、同じリクエストを 2 つの場所で数えて、同じ枠を 2 回消費することは無い。計数のキーは、グローバルの制限と同じ形式（利用者または IP・エンドポイント・メソッド）である。キーにメソッドが入るので、MCP のルーターは、`RateLimitTarget` の `method` に、リクエストのメソッドではなく固定の値 `ALL` を渡す。リクエストのメソッドを渡すと、メソッドごとに別の枠で数えることになり、メソッドを変える（または `X-HTTP-Method-Override` を付ける）だけで、上限がメソッドの数だけ緩む。設定の `method: ALL` は、上限の値をどのメソッドにも当てるだけで、枠を 1 つにまとめる働きは無い。

#### 送信元の検査（isAllowedOrigin）

```typescript
// routes/mcp/is-allowed-origin.ts
export const isAllowedOrigin: (
  originHeader: string | undefined,
  siteUrl: string,
) => boolean;
```

- `Origin` ヘッダーが無いときは、真を返す。サーバーどうしの通信や、ブラウザ以外のクライアントは `Origin` を送らない。
- `Origin` ヘッダーがあるときは、GROWI のサイト URL のオリジンと一致する場合だけ、真を返す。
- 偽のとき、ルーターは 403 を固定の JSON-RPC エラーで返す。認証には進まない。
- 既存の `CertifyOrigin` と同じ判断（別のオリジンのブラウザからのリクエストを通さない）を、MCP のルートの中で行うものである。MCP の仕様は、サーバーが `Origin` を検証することを求めている。`CertifyOrigin` そのものは使わない。クエリや本文の `access_token` があれば通す、という MCP に合わない分岐を持ち、応答が apiv3 のエラー形式のためである。
- 許可するオリジンを増やす必要が出た場合（claude.ai が `Origin` を送る場合など）は、この関数に足す。

#### ActivityActions

| アクション | 値 | カテゴリ | グループ |
|---|---|---|---|
| `ACTION_MCP_TOOL_SEARCH_PAGES` | `MCP_TOOL_SEARCH_PAGES` | `Mcp`（新設） | なし |
| `ACTION_MCP_TOOL_GET_PAGE_CONTENT` | `MCP_TOOL_GET_PAGE_CONTENT` | `Mcp`（新設） | なし |
| `ACTION_ADMIN_MCP_SETTING_UPDATE` | `ADMIN_MCP_SETTING_UPDATE` | `Admin`（既存） | なし |

- ツールごとにアクションを分ける。アクションがツールの名前を表し、画面での検索（`SEARCH_PAGE`）やページ閲覧（`PAGE_VIEW`）と区別できる（7.1、7.2）。
- 監査ログのカテゴリは、アクション名の接頭辞で決まる。`MCP_` に合うカテゴリが無いので、`SupportedActionCategory.MCP` と `McpActions` を足し、`SelectActionDropdown` に並べる（7.7）。
- ツール呼び出しの 2 つは、どのグループ（Essential / Small / Medium / Large）にも入れない。監査ログが有効で、管理者が追加の設定（`app:auditLogAdditionalActions`）でアクションを記録対象にしたときだけ残る（7.8）。
- 設定変更（`ADMIN_MCP_SETTING_UPDATE`）は、`LargeActionGroup` に入れる。ほかの管理の設定変更（`ADMIN_AI_SETTING_UPDATE` など）と同じ扱いで、監査ログの記録対象のグループを Large にしたときに残る。既定のグループは Small なので、既定の設定では残らない（7.8）。

### Admin

#### AdminMcpSettingsApi

| Field | Detail |
|-------|--------|
| Intent | MCP 連携の設定を、管理者が読み書きする |
| Requirements | 1.2, 1.3, 1.7, 1.8, 7.5 |

**Contracts**: API [x]

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/_api/v3/mcp-settings` | — | `McpSettingsResponse` | 403（未認証）、302（管理者でない利用者。`adminRequired` がトップページへリダイレクトする） |
| PUT | `/_api/v3/mcp-settings` | `McpSettingsUpdateRequest` | `McpSettingsResponse` | 400、403（未認証）、302（管理者でない利用者）、500 |

```typescript
// features/mcp-server/interfaces/mcp-settings.ts
export const MCP_ENDPOINT_PATH = '/_api/v3/mcp';

export type McpSettingsResponse = { readonly mcpEnabled: boolean };
export type McpSettingsUpdateRequest = { readonly mcpEnabled: boolean };
```

- ミドルウェアの並びは、`admin-ai-settings` と `activity-recording` のルールに従う。
  - GET: `accessTokenParser([SCOPE.READ.ADMIN.AI], { acceptLegacy: true })` → `loginRequiredStrictly` → `adminRequired` → ハンドラ
  - PUT: `accessTokenParser([SCOPE.WRITE.ADMIN.AI], { acceptLegacy: true })` → `loginRequiredStrictly` → `adminRequired` → `addActivity` → 入力の検証 → ハンドラ
- 管理用スコープは、AI 連携の設定と同じものを使う。同じ管理ページの設定で、新しいスコープは作らない。
- PUT のハンドラは、`configManager.updateConfigs({ 'app:mcpEnabled': ... })` で保存し、`res.apiv3()` の前に `activityEvent.emit('update', ..., { action: ACTION_ADMIN_MCP_SETTING_UPDATE })` を呼ぶ。
- PUT のハンドラは、無効として保存したとき、`release()`（`lazy-mcp-request-handler.ts`）を呼んで、このインスタンスが保持している部品への参照を手放す（8.7）。
- `aiReadyGuard` を付けない（1.8）。`@mastra/*` を静的に読み込まない。
- 他のインスタンスへの反映は、`configManager` の既存の仕組みに従う。

#### McpSettingsSection

- 「AI 連携」のページは、「GROWI AI Agent」（AI の設定）と「MCP 連携」の 2 つのセクションからなる。2 つの見出しは、同じ大きさ（`fs-3`）と下線にして、並んだセクションであることが見て分かるようにする。管理画面のほかのページの見出し（`admin-setting-header`）は、ページのタイトルと同じ大きさで表示されるので使わない。
- `pages/admin/ai.page.tsx` が、`AiSettings` の下に `McpSettings` を並べる。`McpSettings` は `AiSettings` のフォームに属さず、自分の SWR のフック（`use-mcp-settings.ts`）と保存のボタンを持つ。AI の設定が未読み込み・未設定・env だけで設定する方式のどれであっても、操作できる（1.9）。
- 表示するもの:
  - MCP 連携のスイッチと、更新のボタン。
  - サイト URL が設定されているとき: MCP エンドポイントの URL（`useSiteUrl()` の値と `MCP_ENDPOINT_PATH` をつなぐ）と、コピーのボタンを、有効・無効にかかわらず出す（1.5）。URL は秘密ではなく（サイト URL に固定のパスを付けただけ）、有効にする前に確認や案内の準備ができるようにするためである。保存済みの値が無効のあいだは、その URL にまだ接続できないことの注意書きを添える。注意書きは保存済みの値に従うので、スイッチを有効にしただけ（保存前）では消えない。
  - 設定の取得に失敗したとき: 見出しと、取得に失敗したことのエラー、再試行のボタンを出す。スイッチは出さない。取得の途中は、何も出さない。失敗したときに何も出さないと、管理者には節が存在しないように見え、機能が無いのか取得に失敗したのかを区別できない。同じページの AI の設定の節は、取得に失敗すると何も出さない（既存の動作）。この spec では、MCP の節だけをこの形にする。
  - サイト URL が未設定のとき: URL の代わりに、サイト URL を設定するまで MCP 連携が動かないことの警告と、アプリ設定ページへのリンク（1.6）。スイッチの有効・無効にかかわらず出す。警告は、この節の専用の文言（`mcp_settings.site_url_warning`）を、warning の色の枠で出す。外部認証の設定画面がサイト URL の未設定で出す警告（`alert.siteUrl_is_not_set`）は、文言が外部認証のコールバック URL を前提にしているので、使わない。
  - スイッチと更新のボタンは、サイト URL が未設定でも操作できる（1.12）。
- 保存に成功したらトーストを出して再取得する。失敗したら、入力を保ったままトーストを出す。

#### McpConfig

- `'app:mcpEnabled': defineConfig<boolean>({ envVarName: 'MCP_ENABLED', defaultValue: false })`（1.1）。
- 「MCP 連携全体」を表すキーである。`remote-mcp-server-oauth` が足す認可サーバーも、同じキーで切り替える前提にする。

#### isMcpAvailable

```typescript
// features/mcp-server/server/services/is-mcp-available.ts
export const isMcpAvailable: () => boolean;
```

- `app:mcpEnabled` が真で、かつ `app:siteUrl` が設定されている（空でない）ときだけ真を返す（1.10）。
- 「MCP 連携が動いている」の唯一の判定である。McpRouter が使い、`remote-mcp-server-oauth` の認可サーバーのエンドポイントも同じ関数を使う。スイッチ（`app:mcpEnabled`）は管理者の意思を表し、この関数は実際に応答するかどうかを表す。
- `@mastra/*` を読み込まない。

## Error Handling

### Error Strategy

HTTP の層のエラーと、ツールの結果としてのエラーを分ける。前者は、ルーターが固定の応答を返す。後者は、ツールが正常な応答の中で `result` として返す。

### Error Categories and Responses

| 状況 | 応答 | 書く場所 |
|---|---|---|
| メンテナンスモード | 503 `{ error: 'GROWI is under maintenance.' }` | 既存のミドルウェア |
| MCP 連携が無効 | 存在しないパスと同じ | McpRouter（素通し） |
| 送信元の検査に失敗 | 403、固定の JSON-RPC エラー | McpRouter（`isAllowedOrigin`） |
| 認証に失敗（理由によらず） | 401、固定の JSON-RPC エラー、`WWW-Authenticate` なし | `mcpAuth.respondAuthFailure` |
| 利用者単位の上限を超過 | 429、固定の JSON-RPC エラー。`Retry-After`（秒）を付ける | McpRouter |
| 利用者が分からないまま拒否するリクエストが、IP 単位の上限を超過 | 429、固定の JSON-RPC エラー（403 や 401 の代わり）。`Retry-After`（秒）を付ける | McpRouter（`consumeIpPoints`） |
| 回数の記録（MongoDB への書き込み）に失敗 | 429、固定の JSON-RPC エラー。上限の超過と区別しない（既存のグローバルの制限と同じ動作）。待つ時間が分からないので、`Retry-After` は付けない | McpRouter |
| バッチのリクエスト | 400、JSON-RPC の Invalid Request（-32600） | McpRouter |
| 本文が JSON として壊れている | 400、GROWI の通常のエラーの形（JSON-RPC のエラーではない）。MCP ルーターに届く前に応答するので、認証・回数制限・有効かどうかの判定を通らない | グローバルの `bodyParser.json` と GROWI のエラー処理 |
| ハンドラの読み込みに失敗、SDK のハンドラの例外 | 500、固定の JSON-RPC エラー | McpRouter |

| プロトコルの不正、未知のメソッド | JSON-RPC エラー | SDK のハンドラ |
| 入力がスキーマに合わない（ページの ID もパスも無い、を含む） | 200 の中の、SDK の入力のエラー（`isError: true`） | SDK のハンドラ |
| 検索が使えない、検索に失敗、本文の取得に失敗 | 200 の中のツールの結果（`result` と固定の `message`）。`isError: true` を付ける | MCP 用のツール |
| ページが見つからない・権限がない、検索が 0 件 | 200 の中のツールの結果。正常な結果なので、`isError` は付けない | MCP 用のツール |

- **本文が JSON として壊れているリクエストは、意図して、JSON-RPC のエラー（-32700）にしない。** 本文の解析は、MCP ルーターより前の、全リクエスト共通の `bodyParser.json` が行う。解析に失敗したリクエストは MCP ルーターを通らず、GROWI のエラー処理が 400 を返す。MCP の仕様（Streamable HTTP）が求めるのは HTTP のエラーのステータスで、本文を JSON-RPC のエラーにすることは任意なので、仕様には反しない。JSON-RPC のエラーにするには、MCP のパスで解析のエラーを受け取る処理が要る。その処理は認証と回数制限より前に応答するので、「認証されていないリクエストには 401 を返す」という処理の順序が崩れる。正しく作られたクライアントは壊れた JSON を送らないので、この形のままにする。GROWI のほかの API も、壊れた JSON には、認証より前に同じ 400 を返す。

### Monitoring

- ルーターとツールは、拒否と失敗をロガー（`growi:features:mcp-server:*`）に残す。トークンの値は残さない。
- MCP ルーターは、アクセスロガーより前にマウントされる。ルーターが応答したリクエスト（成功も、401・403・429・400・503 も）は、HTTP のアクセスログに出ない。そのため、拒否の記録はルーターが自分で書く。
- ルーターが書くログ（ロガー `growi:features:mcp-server:router`）:

  | 応答 | レベル | 記録する項目 |
  |---|---|---|
  | 401（トークンなし、トークンが無効） | warn、1 行 | `ip`、`reason`（`missing_token` または `invalid_token`） |
  | 403（`Origin` の不一致） | warn、1 行 | `ip`、`reason`（`origin_mismatch`）、`origin` |
  | 429（IP の上限） | warn、1 行 | `ip`、`reason`（`ip_rate_limited`） |
  | 429（利用者の上限） | warn、1 行 | `ip`、`reason`（`user_rate_limited`）、`userId` |
  | 500（ルーターが返すもの。重い層の読み込みの失敗、処理中の例外） | error | 例外 |

  SDK が自分で応答したリクエストのエラー（ロガー `growi:features:mcp-server:mcp-request-handler`）は、warn で記録する。SDK は、内部の不具合（ファクトリの例外など）と、クライアントの誤り（対応していない版、ヘッダーと本文の版の食い違い、415 など）を、同じ経路（`onerror`）で報告し、区別できない。クライアントの誤りで error のログがあふれないように、warn にする。

  拒否の理由は、応答の本文では区別しない（2.10）。区別はサーバーのログにだけ残る。`reason` は `McpAuth` が返す失敗の理由をそのまま書くので、認証を差し替えても、同じ場所に同じ形で出る。
- ツール呼び出しは、呼び出しごとに info のログを 1 行残す（ロガー `growi:features:mcp-server:register-mcp-tools`。利用者の ID、ツールの名前、IP。入力とトークンは書かない）。成功したリクエストはアクセスログに出ず、Activity は管理者が追加の設定をしたときだけ保存されるので、既定の設定でも、誰がどのツールを呼んだかを後から追えるようにする。
- 成功したツール呼び出しは、Activity でも追える（7.1。監査ログで追加の設定をしたとき）。
- 例外の詳細は、サーバーのログにだけ残す。

## Testing Strategy

テストを書く前に、`essential-test-design` と `essential-test-patterns` のスキルを読む。

### Unit Tests

- `isBatchRequest`: 配列・オブジェクト・`undefined` の判定。
- `searchPages` / `readPageContent`: 既存のツールのテストが見ている動作（ユーザーグループの解決、抜粋、outline と content の切り替え、行の範囲）を、関数に対して確かめる。例外が `failed` になり、投げられないこと。
- `fullTextSearchTool` / `getPageContentTool`: 既存の spec の検証の内容を変えずに通す。取り出しの前後で出力が同じであることの検査になる（8.1、8.2）。`getPageContentTool` の spec は、入力に使うページの ID だけを、形式の合う値に置き換えてある（ページの ID の形式を検証するようにしたため。research.md の同じ Decision）。
- `registerMcpTools`: `run` が例外を投げたときに、`fallbackOutput` を返し、例外の文面を含めないこと（4.8、5.8）。宣言の `errorResults` にある結果に、`isError` を付けること。呼び出しを、入力を含めずに info のログに残すこと。
- `createGrowiMcpServerFactory`: 呼び出し元を取り出せないとき、サーバーを作らずに例外を投げること。`recordActivity` が失敗しても `run` を呼ぶこと。`run` より前に `recordActivity` を呼ぶこと。
- MCP 用のツール: `failed` が、固定の文言の `fetch_failed` になり、例外の文面を含まないこと（5.8）。
- `MCP_TOOL_DECLARATIONS`: 名前が重複しないこと。すべてに `readOnlyHint: true` が付くこと（3.7）。
- `isAllowedOrigin`: `Origin` なし、サイト URL と同じオリジン、別のオリジン。
- `McpSettings`: 有効・無効のどちらでも URL とコピーのボタンが出る、保存済みの値が無効のあいだは注意書きが出て、保存するまで消えない、サイト URL が未設定のときは有効・無効のどちらでも警告が出てスイッチは操作できる（1.5、1.6、1.12）。
- `isMcpAvailable`: 有効とサイト URL の 4 通りの組み合わせ（1.10）。

### Integration Tests

- **認証の境界**（`access-token-authenticator.integ.ts`、MongoDB を使う）: 有効なトークン、期限切れ、スコープ不足、存在しないトークン、閲覧専用の利用者、有効（ACTIVE）でない利用者、`X-GROWI-ACCESS-TOKEN` だけ、クエリだけ、本文だけ、旧形式の API トークン（2.1〜2.6）。
- **ルーターの処理の順序**（`routes/mcp/index.exclusive.integ.ts`、`McpRequestHandler` は差し替える。テストのリクエストはすべて同じ IP から届くので、各テストの前に回数の記録（`rlflx`）を丸ごと消す。そのため、専用のデータベースで動く `*.exclusive.integ.ts` にする）:
  - `/_api/v3/mcp/`、`/_api/v3/MCP`、`/_api/v3/mcp/xxx` は、有効で正しいトークンがあっても、存在しないパスと同じ応答になり、認証もハンドラも呼ばれない。
  - 無効のとき、存在しないパスと同じ応答になる（1.4）。有効でもサイト URL が未設定なら、同じ応答になる（1.10）。
  - ログインセッションの Cookie を送っても、Bearer が無ければ 401 になる（2.7）。401 に `WWW-Authenticate` と `Location` が無い（2.9）。
  - 401 の応答が、失敗の理由（`missing_token`、`invalid_token`）によらず同じである（2.10）。
  - 利用者単位の上限を超えると 429 になり、別の利用者は通る（6.2、6.3）。
  - 認証に失敗するリクエストと、送信元の検査で拒否するリクエストは、IP 単位の上限を超えると 429 になる（6.4）。
  - 未認証のリクエストや別オリジンのリクエストが IP 単位の枠を使い切った後も、有効なトークンのリクエストは通る。
  - 1 人が利用者単位の上限を超えて、IP 単位の枠を超える数を送り続けても、同じ IP の他の利用者は通る。認証できたリクエストを合計で IP 単位の枠より多く送っても、429 にならない（6.3）。
  - 別のオリジンの `Origin` を付けたリクエストは、正しいトークンがあっても 403 になる。
  - 応答に `Set-Cookie` が無く、セッションの記録が増えない。
  - 本文の `.` を含むキー（`params._meta` の中）が、削られずにハンドラへ届く（3.3）。
  - メンテナンスモードのあいだは 503 になる（3.10）。
  - 配列の本文は 400 になり、ハンドラが呼ばれない（3.11、6.7）。
  - ハンドラの読み込みに失敗すると 500 になり、次のリクエストで読み込みをやり直す（8.5）。
  - 動く状態から動かない状態に変えたあとのリクエストで、保持していたハンドラが手放される。再び動く状態にすると、ハンドラが作り直される（8.7）。
  - 動かない状態のあいだは、認証済みのリクエストが届いても、ハンドラの読み込みが起きない（8.3）。
- **SDK を通した結合**（`mcp-request-handler.spec.ts`、実物の `@modelcontextprotocol/server` を使う。全文検索と Activity のサービスは差し替えるので、MongoDB を使わない。この repo の `*.integ.ts` は MongoDB を使うテストのための枠なので、`*.spec.ts` にする）:
  - `initialize`（2025 年の版）と `server/discover`（2026-07-28 版）に応答する（3.1、3.3）。
  - `tools/list` が 2 つのツールを、annotation つきで返す（3.2、3.7）。
  - `initialize` を経ていない `tools/call` に応答する（3.4）。
  - `tools/call` で Activity が 1 件、ツールのアクションで記録される。`tools/list` では記録されない（7.1、7.3）。
  - GET と DELETE に 405 を返す（3.6）。
  - `initialize` と `server/discover` の応答が、`capabilities.tools.listChanged` を `false` で返す（3.6）。
  - 2026-07-28 版の `subscriptions/listen`（`notifications: { toolsListChanged: true }`）の応答が、短い期限の内に自分で終わる。本文は、空の購読の確認と `resultType: "complete"` の結果の 2 件だけである（3.6）。
- **管理 API**（`put-mcp-settings.integ.ts`）: 管理者でない利用者は拒否される（1.7）。保存すると `app:mcpEnabled` が変わる。応答がすぐ終わっても、Activity に操作した管理者が残る（`activity-recording` の drift test）。

### Guard / Drift Specs

- `features/mcp-server/server/routes/mcp/no-eager-mcp-imports.spec.ts`（新設。`server-boot-imports` のルールの 2 つの起点で歩く）（8.3）:
  - `BOOT_ENTRYPOINTS` と、`features/mcp-server/server/routes/mcp/index.ts`・`.../routes/admin-mcp-settings/index.ts` を起点にして、`@modelcontextprotocol/` への静的な import の連鎖が無いこと。`express-init.js` が MCP のルーターを静的に読み込むので、起動の入口からの連鎖も検査の対象になる。
  - `features/mcp-server/server/routes/mcp/mcp-request-handler.ts` を起点にして、`@mastra/` への静的な import の連鎖が無いこと。MCP エンドポイントが Mastra を読み込まないこと（共有関数は `features/shared-ai-tools` だけから読むこと）を守る。あわせて、`features/shared-ai-tools/server/index.ts` を起点にして、`@mastra/` と `@modelcontextprotocol/` への静的な import の連鎖が無いことを守る。
  - 起点のファイルが存在することの検査も足す。コミットの前に、禁止の import をわざと足して、失敗することを確かめる。
- 既存の `no-eager-ai-imports.spec.ts` は変えない。

### 実機での確認

- 開発環境を HTTPS で公開し、Claude Code または MCP Inspector に `Authorization: Bearer` を設定して接続する。接続確認、ツールの一覧、2 つのツールの呼び出しを確かめる。
- claude.ai のカスタムコネクタ（「サインインなし」とリクエストヘッダー。設計の時点ではベータで、一部の組織に限られるとされていた。2026-12-09 の確認では、Free プランの Web 版で使えた）で接続できる場合は、同じ確認を行う。

## Verification Checkpoints

設計の前提のうち、動かして確かめていないものがある。5〜8 は、動くエンドポイントか本番ビルドが要る。5 と、8 のうち手元のクライアントで分かる部分は、エンドポイントが動いた直後に確かめる。結果が違えば、先へ進まずに設計を直す。

| # | 確かめること | 前提が崩れたとき |
|---|---|---|
| 1 | **確認済み（2026-11-27）**。`mongoSanitize` は `_meta` の `.` を含むキーを削除する。セッションより前にマウントすれば、キーはそのまま届く（開発サーバーで確認）。`_meta` の 2 つのキーが無いリクエストを SDK が 400 で拒否することは、PR のレビューで確認された | — |
| 2 | **確認済み（2026-11-27）**。SDK の `createMcpHandler`（`legacy: 'stateless'`）は、`initialize` を経ていない `tools/list`・`tools/call` に応答する | — |
| 3 | **確認済み（2026-11-27）**。`req.auth` は `toNodeHandler` を通って、ファクトリの `ctx.authInfo` に届き、`extra` もそのまま読める | — |
| 4 | **確認済み（2026-11-27）**。SDK は `authInfo` を検証せずに渡すので、`token` に固定の文字列を入れても動く | — |
| 5 | `compression()` の下で、2025 年の版の SSE の応答が遅れずに届く | `/_api/v3/mcp` を圧縮の対象から外す |
| 6 | 本番ビルドの GROWI で、MCP の部品を読み込む前後と、リクエストを処理した後のメモリ（RSS とヒープ）。無効に戻して `release()` したあとに、どれだけ戻るか | 数値を research.md に記録する（8.3・8.7 の根拠）。単独のプロセスでの参考値は research.md にある |
| 7 | ビルド後に、`@modelcontextprotocol/*`、`hono`、`@hono/node-server` が `.next/node_modules/` に現れるか | `dependencies` に置く |
| 8 | **確認済み（2026-12-09、タスク 7.3）**。コネクタの追加のときの `initialize` は 2025-11-25 版で、それ以外（`server/discover`、`tools/list`、`tools/call`）は 2026-07-28 版で届く。ヘッダーと本文の版は、どのリクエストでも一致する。`Origin` とバッチは送らない（research.md の「claude.ai からの接続の確認」）。確かめた内容: claude.ai が送るプロトコルの版、`Origin` ヘッダーの有無、バッチの有無。特に、ヘッダー（`MCP-Protocol-Version`）と本文（`_meta`）で版が食い違うリクエストを送るか。SDK は、この食い違いを 400（-32020）で拒否する（PR のレビューで確認。SDK の分類の仕様でもある） | `Origin` を送るなら、`isAllowedOrigin` が許可するオリジンに足すかを、バッチを送るなら 3.11 を、利用者と相談する。版が食い違うリクエストを送るなら、claude.ai から接続できない。ルーターでヘッダーを本文に合わせて直してから SDK に渡す、などの対処を、利用者と相談する |

## Security Considerations

- **利用者の特定**: 利用者は Bearer トークンからだけ決まる。セッションと passport より前にマウントするので、ログインセッションは認証に関わらない。この前提を、ルーターの結合テストで固定する。
- **情報の漏れ**: 401 は拒否の理由を区別しない。ツールは、例外の文面を結果に入れない。ページが存在しないことと、権限が無いことを、同じ出力にする。
- **`mongoSanitize` を通らないこと**: MCP のリクエストは `mongoSanitize` を通らない。ツールの入力は zod で検証し、スキーマに無いキーは捨てる。MongoDB に渡るのは、文字列の ID とパスだけである。既存のルートは、今までどおり `mongoSanitize` を通る。
- **トークンの値**: 呼び出し元の情報（`McpCallerContext`）に、トークンを含めない。Activity とログに出る経路が無い。拒否のログ（Monitoring）にも、トークンの値と `Authorization` ヘッダーは書かない。書くのは、`ip`、`reason`、`origin`、`userId` の 4 項目だけで、リクエストのヘッダー全体は渡さない。
- **ログに書く `Origin`**: `Origin` の値は、呼び出し側が自由に決められる入力である。ログのメッセージに文字列として埋め込まず、構造化ログの項目（`origin`）として渡す。pino が JSON の文字列としてエスケープするので、改行や制御文字で、ログの行を偽造することはできない。長さは、Node の HTTP ヘッダーの上限（16 KB）で抑えられるので、切り詰めは行わない。
- **`Origin`**: `isAllowedOrigin` が、別のオリジンからのブラウザのリクエストを拒否する。MCP エンドポイントは Cookie で認証しないので、ブラウザが利用者の権限を勝手に使う攻撃は成り立たないが、MCP の仕様が求める検証として行う。
- **csurf を通らないこと**: 同じ理由（Cookie で認証しない）で、問題にならない。
- **無効のときの露出**: 無効な GROWI と、サイト URL が未設定の GROWI は、MCP の入口があることを応答で示さない。

## Performance & Scalability

- **動かない状態のメモリ**: MCP の SDK は、動く状態で認証済みのリクエストが最初に届くまで読み込まない。動かない状態で起動した GROWI と、未認証のリクエストしか届かない GROWI では、読み込まれない。
- **読み込んだあとのメモリ**: 本番ビルドの GROWI の中では、SDK（`server` と `node`）の読み込みで、RSS が約 7 MB、使用中のヒープが約 6 MB 増える。`zod` などを GROWI がすでに読み込んでいるので、単独のプロセスでの値（RSS 36〜45 MB。`@mastra/mcp` なら 69 MB）より小さい。リクエストを処理すると、RSS がさらに約 60 MB 増える。増えるのは V8 のヒープの外で、最初の 200 件の後は横ばいになる。使用中のヒープは増えず、漏れは無い。MCP 以外のリクエストでも、同じ形で RSS が増える（約 36 MB）。無効に戻しても、これらは再起動まで戻らない（research.md の「本番ビルドでの確認」）。
- **複数インスタンス**: プロセス内に利用者ごとの状態を持たない。回数は MongoDB で数える。設定の反映は `configManager` に従う。
- **認証のコスト**: リクエストごとに、トークンのハッシュでの検索が 1 回と、利用者の取得が 1 回かかる。トークンの検索は、IP 単位の枠が尽きた後も、リクエストごとに走る（認証の前では止めない。止めると、有効なトークンも止まるため）。検索は、トークンのハッシュの索引を使う 1 件の検索である。送信元の検査で拒否するリクエストは、検索まで進まない。グローバルの制限で、ログインした利用者のリクエストが上限を超えても毎回セッションを読むのと、同じ水準である。
- **セッション**: MCP のリクエストは、セッションストアを読み書きしない。
