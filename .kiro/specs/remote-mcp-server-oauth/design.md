# Design Document: remote-mcp-server-oauth

## Overview

**Purpose**: GROWI 本体に OAuth 2.1 の認可サーバーを追加し、MCP クライアント（claude.ai、Claude Code など）が、利用者のログインと同意を経て MCP エンドポイント `/_api/v3/mcp` に接続できるようにする。

**Users**: 利用者は、MCP クライアントに MCP エンドポイントの URL を入れ、GROWI のログイン画面と同意画面で許可する。許可したアプリは、ユーザー設定の画面で確認し、失効できる。管理者は、既存の MCP 連携のスイッチで、認可サーバーも一緒に切り替える。

**Impact**: 新しい feature `features/oauth-server` に、認可サーバー（入口、モデル、同意画面、連携の一覧）を置く。`features/mcp-server` では、暫定の認証（手動発行のアクセストークン）を、発行トークンを検証する認証に差し替え、401 の応答に認可サーバーの案内を足す。全リクエストが通る場所への変更は 3 つである: `express-init.js` へのルーター 2 本のマウント、`server/routes/index.js` への `/oauth/authorize` の登録、回数制限の既定の設定への追加。ログイン画面は、ログイン後の戻り先が Express だけが受けるパスのとき、ページを読み込み直す形に変える。

### Goals

- claude.ai のカスタムコネクタの既定の手順（今すぐサインイン + CIMD）で接続が完了する。
- MCP エンドポイントは、認可サーバーが発行したトークンだけを受け付ける。
- 認可サーバーは、守る対象（MCP エンドポイント）の知識を持たない。対象の URL・スコープ・動く状態の判定は、`features/mcp-server` から引数で受け取る。
- 発行トークンと認可コードは、ハッシュだけを保存する。1 回限りの消費とローテーションは、複数インスタンスで同時に届いても、片方だけが成功する。
- `remote-mcp-server-route` のルーター、ツール、利用者単位の回数制限、ツール呼び出しの Activity を変えない。

### Non-Goals

- DCR、OIDC、認可コードとリフレッシュトークン以外の方式、MCP クライアントからの失効の入口。
- 管理者による連携の一覧・失効、接続できるクライアントの限定、ツールごとの ON/OFF、「ページの閲覧」以外のスコープの発行。
- ブラウザの中から直接つなぐ MCP クライアントへの対応（CORS の応答ヘッダー）。`remote-mcp-server-route` の Non-Goal と同じである。claude.ai の Office アドインは、これに当たるので接続できない。
- サイト URL がパスを含む構成（`https://example.com/wiki`）。GROWI は、サブパスでの配信に対応していない（research.md の「サイト URL がパスを含む場合」）。
- 外向きの通信にプロキシが要る環境でのクライアントの確認。GROWI に外向きのプロキシの設定が無い。

## Boundary Commitments

### This Spec Owns

- 認可サーバーの入口: `/oauth/authorize`（GET と POST）、`/oauth/token`、`/.well-known/oauth-authorization-server`。
- クライアントの確認（CIMD）: 識別子の検証、文書の取得と検証、キャッシュ、戻り先の一致の判定。
- 同意画面と、同意の POST の CSRF 対策。
- モデル 3 つ（連携、認可コード、発行トークン）と、その索引・期限切れの削除。
- 発行トークンの検証の関数（`verifyAccessToken`）。`features/oauth-server` が外へ公開する。
- 連携の一覧と失効の API（`/_api/v3/connected-apps`）と、ユーザー設定の画面の節。
- 守る対象を受け取る型（`ProtectedResource`）。
- Activity のアクション 6 つ、カテゴリ `Oauth`、スナップショットの項目 2 つ（`oauthClientName`、`oauthClientId`）。
- `features/mcp-server` の次の部分（`remote-mcp-server-route` から引き継ぐ）:
  - 認証の差し込み口の中身（`routes/mcp/auth/index.ts` の `mcpAuth` の 2 つの関数）。
  - 認可サーバーが発行できるスコープの一覧（`MCP_ISSUABLE_SCOPES`）と、ツールごとのスコープの判定（ツールの宣言の `requiredScopes`、`resolveRequiredScopes`）。`MCP_REQUIRED_SCOPES` は、値を変えず、「接続のときに求めるスコープ」として使う。
  - MCP エンドポイントについてのメタデータ（`/.well-known/oauth-protected-resource`）。
  - `ProtectedResource` の中身（`mcpProtectedResource`）。
- ログイン後の戻り先が Express だけが受けるパスのときの、ログイン画面の遷移の方法。

### Out of Boundary

- `McpAuth` の型、MCP のルーターの処理の順、ツール、利用者単位の回数制限、ツール呼び出しの Activity（`remote-mcp-server-route`）。この spec は、これらを変更しない。
- `isMcpAvailable` の条件と、`app:mcpEnabled` の意味（`remote-mcp-server-route`）。
- 既存のログイン方式の認証の処理、`loginRequired` の判定、`req.session.redirectTo` の仕組み。この spec は、これらを使うだけである。
- 手動発行のアクセストークン（`AccessToken` モデル、`accessTokenParser`、個人設定の API と画面）。
- 監査ログの記録対象を決める仕組み（グループ、追加・除外の設定）と、スナップショットを保存する 2 つの経路の作り（`activity-log`、`activity-log-snapshot`）。この spec は、項目を足すだけである。
- 利用者の無効化・有効化の処理。この spec は、利用者の状態を読むだけである。

### Allowed Dependencies

- `request-filtering-agent` `^3.3.1`（新規。接続先のアドレスを検査して固定する HTTPS のエージェント）。クライアントの文書を取得する関数の中でだけ、動的に読み込む。
- Node の組み込み: `node:crypto`、`node:https`。
- `features/rate-limiter` の `createEndpointLimiter`。
- `crowi.activityService.createActivity`、`addActivity` と `activityEvent`、`configManager`、`growiInfoService`、`User` モデル、`~/utils/prisma`、`loginRequiredFactory`、`generateUnavailableWhenMaintenanceModeMiddlewareForApi`、`nextApp.render`。
- 依存の向き（`features/oauth-server` の中）: `interfaces` → `server/models` → `server/services` → `server/routes` → `client`（`interfaces` だけを読む）。逆向きの import はしない。`server/services` は Express に依存しない。例外は、セッションを読み書きする `pending-consent-store.ts` だけで、これは `req.session` の値を引数で受け取る。
- feature をまたぐ依存: `features/mcp-server` → `features/oauth-server`（`server/index.ts` と `interfaces` の barrel だけを読む）。`features/oauth-server` は、`features/mcp-server` を読み込まない。
- `features/rate-limiter/config` は、`features/oauth-server/interfaces` のパスの定数を読み込む（`MCP_ENDPOINT_PATH` と同じ形）。

### Revalidation Triggers

次の変更は、`remote-mcp-server-route` と、書き込みを伴うツールを足す spec の再確認を要する。

- `verifyAccessToken` の戻り値の型、または「有効」の条件（期限、連携の存在、利用者の状態、宛先）の変更。
- `ProtectedResource` の型の変更。
- 発行できるスコープ（`MCP_ISSUABLE_SCOPES`）の追加、ツールの `requiredScopes` の変更、スコープどうしの包含関係（`read:features:*` などのワイルドカード）の導入。
- `mcpAuth` が成功の結果の `extra` に入れるキー（`oauthGrantId`）の変更。
- 発行トークンの有効期間、猶予の長さの変更。

次の変更は、`activity-log-snapshot` の再確認を要する。

- スナップショットの項目 `oauthClientName`、`oauthClientId` の名前・型の変更。

次の変更は、GROWI を運用する側（Basic 認証の除外設定）への連絡を要する。

- ログインなしで呼ばれる入口のパスの追加・変更（`/oauth/token`、well-known の 3 本）。

## Architecture

### Existing Architecture Analysis

- **認証の差し込み口**: `remote-mcp-server-route` が、`McpAuth`（`authenticate` と `respondAuthFailure`）を型で定めている。失敗の理由は `missing_token`、`invalid_token`、`insufficient_scope` の 3 種類で、ルーターは理由をログに残してから `respondAuthFailure` を呼ぶ。検証そのものの失敗（DB の障害）は、失敗の結果にせず、例外として投げる約束である。この spec は、型を変えずに 2 つの関数を差し替える。
- **セッションより前のマウント**: MCP のルーターは、`bodyParser` の直後、セッションより前にある。セッションの設定が `saveUninitialized: true` なので、Cookie を持たないリクエストをセッションより後ろで受けると、1 回ごとにセッションが 1 件保存される。
- **最上位のパスの「存在しないパス」の応答**: GET は、最後の `app.get('/*', loginRequired, …)` に落ちて、ログイン画面への 302 か、wiki の「ページが見つからない」画面（200）になる。POST は、Express の既定の 404 になる。
- **ログイン後の戻り先**: `loginRequired` が、クエリつきの `originalUrl` を `req.session.redirectTo` に入れる。外部 IdP のコールバックは 302 で戻す。パスワードと LDAP は、JSON で戻り先を返し、ログイン画面が `router.push` で移る。`router.push` は Next のクライアント側の遷移なので、Express だけが受けるパスには届かない（`[[...path]]` のページに一致し、wiki のページとして扱われる）。
- **CSRF**: csurf は POST を検査しない設定で、`CertifyOrigin` は `/_api` 配下にだけかかる。`/oauth/*` には、どちらもかからない。
- **Next のページを Express から描画する前例**: `/forgot-password` は、Express のミドルウェアのあとで `nextApp.render` を呼ぶ。ただし、同じページは `/_next/data/…` からも届き、その経路は Express のミドルウェアを通らない。
- **Next のサーバー側のコードから、Express 側のモジュールを直接読み込めない**: `getServerSideProps` が読み込むモジュールは、Express 側とは別の実体になる。認可サーバーの処理は Express のルートで行い、ページには値だけを渡す。
- **モデル**: 新しいモデルは Prisma の拡張（`defineExtension`）で作る。索引は migrate-mongo で作り、`schema.prisma` に同じ名前で宣言する。`$transaction` は使われておらず、前提を `where` に入れた `updateMany` の件数で成否を見る（`runConditionalWrite`）。
- **フォームの解釈**: グローバルの `bodyParser.urlencoded({ extended: true })` が、全パスのフォームを解釈する。パラメータは、配列やオブジェクトになって届きうる。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    Client[MCP client]
    Browser[User browser]
    subgraph Pre[Mounted before session]
        McpRouter[McpRouter existing]
        PrmRoute[Protected resource metadata route]
        AsPre[OAuth pre session router]
    end
    subgraph Post[Mounted after session and passport]
        Authorize[Authorize router]
        ConnectedApi[Connected apps API]
    end
    subgraph McpFeature[features mcp-server]
        McpAuth[mcpAuth OAuth implementation]
        Resource[mcpProtectedResource]
    end
    subgraph OauthFeature[features oauth-server]
        TokenSvc[TokenService]
        GrantSvc[GrantService]
        ClientResolver[ClientResolver]
        Pending[PendingConsentStore]
        Models[Grant Code Token models]
        ConsentPage[Consent page]
    end
    ClientDoc[Client metadata document]

    Client --> McpRouter
    Client --> PrmRoute
    Client --> AsPre
    Browser --> Authorize
    Browser --> ConnectedApi
    McpRouter --> McpAuth
    McpAuth --> TokenSvc
    PrmRoute --> Resource
    AsPre --> TokenSvc
    Authorize --> ClientResolver
    Authorize --> Pending
    Authorize --> GrantSvc
    Authorize --> ConsentPage
    ConnectedApi --> GrantSvc
    ClientResolver --> ClientDoc
    TokenSvc --> Models
    GrantSvc --> Models
    Resource -.passed as argument.-> AsPre
    Resource -.passed as argument.-> Authorize
```

**Architecture Integration**:

- **Selected pattern**: 認可サーバー（`features/oauth-server`）と、リソースサーバー（`features/mcp-server`）を、OAuth の役割の分け方どおりに 2 つの feature に分ける。認可サーバーは、守る対象を `ProtectedResource` として引数で受け取る。組み立ては、マウントする場所（`express-init.js` と `server/routes/index.js`）で行う。
- **Domain boundaries**:
  - 「このトークンは誰の、何を許されたものか」を決めるのは `verifyAccessToken` だけである。
  - 「このリクエストを MCP エンドポイントが受けてよいか」（呼び出されたツールが必要とするスコープを満たすか、どの応答を返すか）を決めるのは `mcpAuth` だけである。ツールがどのスコープを必要とするかは、ツールの宣言が持つ。
  - 「このクライアントは名乗るとおりのものか」を決めるのは `ClientResolver` だけである。
- **Existing patterns preserved**: セッションより前に置くルーターの作り（完全一致、動かない状態では `next()`、自分でメンテナンスモードと IP 単位の回数を扱う）、Prisma のモデルと migration、条件つきの更新、`activity-recording` の並び、フレームワークの包みから中身を関数として取り出す規約。
- **New components rationale**: 下の Components 表を参照。
- **Steering compliance**: `server-boot-imports`（遅延ロードと drift spec）、`activity-recording`、`routes`（意図した違いを明記する）、`esm-authoring`、`import-convention`、`model`、`security`（実装のあとにセキュリティレビューを行う）に従う。

**置き場所を 2 つの feature に分けた理由**: 認可サーバーを `features/mcp-server` の中に置く案と比べた。同じ feature に置くと、依存の向きを考えずに済むが、feature が 2 つの役割を持ち、ファイル数がおよそ倍になる。分けたうえで、認可サーバーが MCP の定数を読み込むと、feature どうしが互いを読み込む。守る対象を引数で渡せば、依存は `features/mcp-server` → `features/oauth-server` の一方向になり、認可サーバーのテストは、小さな対象の定義を渡すだけで書ける（research.md の Decision「認可サーバーは、守る対象を引数で受け取る」）。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend | Express（既存） | ルーター 4 本（セッションより前 2 本、後ろ 2 本） | OAuth のライブラリは使わない。理由は下記 |
| Backend | `request-filtering-agent` `^3.3.1` | クライアントの文書を取得するときに、名前解決の結果を検査し、検査したアドレスに接続を固定する | 新規の依存。MIT、ESM。動的に読み込む |
| Backend | `node:https`、`node:crypto`（組み込み） | 文書の取得、トークンの生成（256 ビット）、SHA-256、定数時間の比較 | Node 24 の `fetch` は、接続先を固定する手段を公開していない |
| Data | MongoDB + Prisma（既存） | コレクション 3 つ。TTL の索引で期限切れを削除する | 索引は migrate-mongo で作る |
| Data | セッション（既存、connect-mongo） | 同意の待ち状態を持つ | 全インスタンスで共有される |
| Frontend | Next.js のページ、React、SWR、reactstrap（既存） | 同意画面、連携の一覧 | 同意画面は、JavaScript なしで動く HTML のフォームにする |

**OAuth のライブラリを使わない理由**: 候補の `@node-oauth/oauth2-server` 5.3.1 のソースを読んで確かめた。この spec が要る次の部分を持たない: クライアントの確認（CIMD）、`resource` の検証と記録、発行元（`iss`）の返却、再利用の検知と猶予、認可コードの再利用での連携の失効、エラー応答の `Cache-Control: no-store`。加えて、PKCE の検証より前に認可コードを消費するので、検証値を持たない者が、盗み見たコードを無効にできる。扱う方式は 2 つだけなので、自前で書く（research.md の Decision「OAuth のライブラリを使わない」）。

## File Structure Plan

パスは `apps/app/src` からの相対。テストは各ファイルの隣に置く（`*.spec.ts` / `*.integ.ts` / `*.spec.tsx`）。

### Directory Structure

```
features/oauth-server/                       # 新設。features/mcp-server を読み込まない
├── interfaces/
│   ├── index.ts                             # barrel
│   ├── paths.ts                             # OAUTH_AUTHORIZE_PATH、OAUTH_TOKEN_PATH、AUTHORIZATION_SERVER_METADATA_PATH
│   ├── protected-resource.ts                # ProtectedResource、OAuthScopeDeclaration
│   ├── authorize-view.ts                    # OAuthAuthorizeView（同意画面とエラー画面の props）、フォームの項目名
│   └── connected-app.ts                     # IConnectedApp、一覧の API の入出力の型
├── server/
│   ├── index.ts                             # barrel: ルーターのファクトリ 3 つ、verifyAccessToken、revokeAllGrantsOfUser
│   ├── models/
│   │   ├── oauth-grant.ts                   # 連携（Prisma の拡張）
│   │   ├── oauth-authorization-code.ts      # 認可コード
│   │   └── oauth-token.ts                   # 発行トークンの組
│   ├── services/                            # Express に依存しない
│   │   ├── lifetimes.ts                     # 有効期間と猶予の定数（1 か所の宣言）
│   │   ├── token-secret.ts                  # トークンの値の生成と、ハッシュ
│   │   ├── pkce.ts                          # チャレンジと検証値の形式の検査、S256 の照合
│   │   ├── request-param.ts                 # パラメータが 1 つの文字列であることの検査
│   │   ├── client-metadata/
│   │   │   ├── index.ts                     # resolveClient、matchRedirectUri だけを公開する barrel
│   │   │   ├── validate-client-id-url.ts    # 識別子の URL の検査（純粋な関数）
│   │   │   ├── fetch-client-metadata-document.ts  # 取得（遅延ロードの内側で request-filtering-agent を使う）
│   │   │   ├── parse-client-metadata.ts     # 文書の検証（純粋な関数）
│   │   │   ├── client-metadata-cache.ts     # プロセス内のキャッシュ
│   │   │   ├── match-redirect-uri.ts        # 戻り先の一致（ループバックはポートを問わない）
│   │   │   └── resolve-client.ts            # 上を組み合わせる
│   │   ├── authorize-request/
│   │   │   ├── index.ts
│   │   │   ├── evaluate-authorize-request.ts          # サインインの求めの検証（判別可能ユニオンを返す）
│   │   │   └── build-authorization-response-url.ts    # 戻り先の URL の組み立て（code / error、state、iss）
│   │   ├── pending-consent-store.ts         # セッション上の、同意の待ち状態
│   │   ├── grant-service.ts                 # 連携の作成・一覧・失効
│   │   ├── token-service.ts                 # 認可コードの引き換え、更新、アクセストークンの検証
│   │   ├── authorization-server-metadata.ts # メタデータの組み立て（純粋な関数）
│   │   └── oauth-activity.ts                # Activity の記録（スナップショットの組み立てを含む）
│   └── routes/
│       ├── pre-session/
│       │   ├── index.ts                     # セッションより前のルーター（メタデータ、/oauth/token）
│       │   ├── token-endpoint.ts            # /oauth/token のハンドラ
│       │   └── oauth-error-response.ts      # トークンの入口の、固定のエラー応答
│       ├── authorize/
│       │   ├── index.ts                     # /oauth/authorize の GET と POST のルーター
│       │   ├── get-authorize.ts
│       │   ├── post-authorize.ts
│       │   └── is-same-origin-post.ts       # Origin の検査（純粋な関数）
│       ├── connected-apps/
│       │   ├── index.ts                     # /_api/v3/connected-apps のルーター
│       │   ├── get-connected-apps.ts
│       │   └── delete-connected-app.ts
│       └── no-eager-oauth-imports.spec.ts   # drift spec
├── client/
│   ├── consent/
│   │   ├── index.ts                         # OAuthAuthorizePage だけを公開する barrel
│   │   ├── OAuthAuthorizePage.tsx           # props の種類で、同意画面とエラー画面を出し分ける
│   │   ├── ConsentForm.tsx
│   │   └── AuthorizeError.tsx
│   └── connected-apps/
│       ├── index.ts                         # ConnectedApps だけを公開する barrel
│       ├── ConnectedApps.tsx
│       └── use-connected-apps.ts            # SWR のフック
└── test-kit/
    └── issue-test-grant.ts                  # テスト用に、連携とアクセストークンを作る

features/mcp-server/                         # 既存。下記のファイルを足す・変える
├── interfaces/
│   └── mcp-endpoint.ts                      # 新規: buildMcpEndpointUrl、メタデータのパスの定数
├── server/
│   ├── services/
│   │   ├── mcp-protected-resource.ts        # 新規: mcpProtectedResource（ProtectedResource の中身）、MCP_ISSUABLE_SCOPES
│   │   ├── resolve-required-scopes.ts       # 新規: リクエストの本文から、必要なスコープを得る（純粋な関数）
│   │   └── protected-resource-metadata.ts   # 新規: メタデータと、その URL の組み立て（純粋な関数）
│   └── routes/
│       ├── protected-resource-metadata/
│       │   └── index.ts                     # 新規: /.well-known/oauth-protected-resource のルーター
│       └── mcp/auth/
│           ├── oauth-token-authenticator.ts # 新規: 発行トークンで利用者を得る
│           └── oauth-challenge-response.ts  # 新規: 理由に応じた 401 / 403 と WWW-Authenticate

pages/oauth-consent/
└── index.page.tsx                           # 新規: 同意画面のページ。Express から渡された値だけを描画する

migrations/
└── <timestamp>-add-oauth-server-indexes.js  # 新規: 3 つのコレクションの索引（一意、TTL）
```

### Modified Files

- `features/mcp-server/server/routes/mcp/auth/index.ts` — `mcpAuth` の 2 つの関数を、新しい実装に差し替える。
- `features/mcp-server/server/routes/mcp/auth/access-token-authenticator.ts`、`auth-failure-response.ts` と、それぞれのテスト — 削除する。
- `features/mcp-server/server/services/mcp-tools/types.ts` と、2 本のツールの宣言 — `McpToolDeclaration` に `requiredScopes` を足し、2 本とも `[SCOPE.READ.FEATURES.PAGE]` にする。
- `features/mcp-server/server/services/required-scopes.ts` — 値は変えない。入口での判定には使わなくなり、401 の応答で示す「接続のときに求めるスコープ」として使う。
- `features/mcp-server/server/routes/mcp/index.exclusive.integ.ts` — トークンの用意を、`issue-test-grant` に替える。401 の検証を、理由ごとの応答に合わせる。
- `features/mcp-server/client/admin/McpSettings.tsx` — URL の組み立てを `buildMcpEndpointUrl` に替える（メタデータと同じ値にする）。
- `server/crowi/express-init.js` — MCP のルーターのマウントの直後に、MCP エンドポイントについてのメタデータのルーターと、認可サーバーのセッションより前のルーターをマウントする。
- `server/routes/index.js` — メンテナンスモードの判定より後ろに、`/oauth/authorize` のルーターを登録する。
- `server/routes/apiv3/index.js` — `/connected-apps` をマウントする。
- `server/routes/apiv3/users.js` — 利用者の削除（`/:id/remove`）で、`revokeAllGrantsOfUser` を呼ぶ。
- `utils/prisma.ts` — 3 つのモデルの拡張をつなぐ。
- `prisma/schema.prisma` — モデル 3 つと、`ActivitiesSnapshot` の項目 2 つを足す。
- `interfaces/activity.ts` — アクション 6 つ、カテゴリ `Oauth`、`OauthActions`、スナップショットの型 `OauthGrantSnapshot` と型ガードを足す。
- `server/models/activity.ts` — スナップショットを保存する 2 つの経路（`createByParameters`、`updateByParameters`）と `PersistableSnapshotFields` に、項目 2 つを足す。
- `client/components/Admin/AuditLog/SelectActionDropdown.tsx` — カテゴリ `Oauth` を足す。
- `features/rate-limiter/config/index.ts` — `/oauth/token`、`/oauth/authorize` と、well-known の 3 本を足す。パスは、定数を読み込む。
- `client/components/LoginForm/LoginForm.tsx` — ログインと登録のあとの遷移を、戻り先が Express だけが受けるパスのときは、ページの読み込み直しにする。
- `utils/is-next-page-route.ts` — `EXPRESS_EXCLUSIVE_PATH_PATTERNS` に `/oauth` を足す。この一覧だけで判定する `isExpressExclusivePath` を公開する。既存の `isNextPageRoute` は、`/oauth` の下のパスを「Next のページでない」と返すようになる。それ以外の結果は変わらない。
- `client/components/Me/ApiSettings.tsx` — 連携中のアプリの節（`ConnectedApps`）を足す。
- `public/static/locales/{en_US,ja_JP,zh_CN,ko_KR,fr_FR}/translation.json` — 同意画面、エラー画面、連携中のアプリの節の文言。
- `public/static/locales/{en_US,ja_JP,zh_CN,ko_KR,fr_FR}/admin.json` — アクションとカテゴリの表示名。
- `apps/app/bin/openapi/generate-spec-apiv3.sh` — `features/oauth-server/server/routes/connected-apps/*.ts` を足す。
- `apps/app/package.json` — `request-filtering-agent` を `dependencies` に足す。
- `.kiro/specs/remote-mcp-server-route/design.md` — この spec が引き継ぐ部分の持ち主を、同 spec の側でもはっきりさせる。同 spec はリリース前なので、amend spec は作らない。
  - McpAuth の節と File Structure を、差し替え後の事実に合わせる（暫定の認証の記述を消す）。
  - 同 spec の「This Spec Owns」から、この spec が引き継いだ部分を外し、「Out of Boundary」へ移して、この spec を持ち主として示す: 認証の差し込み口の中身（`mcpAuth` の 2 つの関数）、スコープの判定の場所（入口からツールの呼び出しごとへ）。ツールの宣言の型に `requiredScopes` が加わることを、同 spec の McpToolDeclaration の節に書く。`McpAuth` の型と、ルーターの処理の順は、同 spec の持ち物のままである。
  - 同 spec の「Revalidation Triggers」に、この spec の側の変更で、同 spec の再確認を要するものを足す: `verifyAccessToken` の戻り値と「有効」の条件、`ProtectedResource` の型、発行できるスコープ、`extra` のキー（`oauthGrantId`）。内容は、この spec の Revalidation Triggers と対にする。
- `.kiro/specs/activity-log-snapshot/design.md` — スナップショットの種類の一覧に、`OauthGrantSnapshot` を足す。項目の追加は、`emoji`、`reviewChannel` と同じ手順に従うもので、同 spec の約束は変えない。
- `.kiro/specs/remote-mcp-server/roadmap.md` — 未決 1 と 2 を決定済みにする。

## System Flows

### 接続の流れ

```mermaid
sequenceDiagram
    participant C as MCP client
    participant B as User browser
    participant M as MCP endpoint
    participant A as Authorize router
    participant D as Client metadata document
    participant T as Token endpoint

    C->>M: POST without token
    M-->>C: 401 with resource metadata URL and scope
    C->>M: GET protected resource metadata
    C->>T: GET authorization server metadata
    C->>B: Open authorize URL
    B->>A: GET authorize
    A-->>B: 302 to login when not logged in
    B->>A: GET authorize after login
    A->>D: Fetch client document on cache miss
    A-->>B: Consent page with pending consent id and token
    B->>A: POST decision
    A-->>B: 302 to redirect URI with code state iss
    B->>C: Deliver code
    C->>T: POST code and code verifier
    T-->>C: Access token and refresh token
    C->>M: POST with access token
```

- **ログインを、クライアントの確認より前に置く。** 未ログインのリクエストは、文書の取得を一切起こさない。外向きの通信を起こせるのは、ログイン済みの利用者だけになる（9.3）。クライアントや戻り先が不正なときは、ログインのあとに GROWI の画面でエラーを表示する（3.10）。
- **同意の待ち状態は、GET のときに検証済みの値をセッションに保存する。** POST は、待ち状態の ID と、使い捨ての値だけを送る。POST は、クエリや本文の OAuth のパラメータを読まない。画面に表示した内容と、許可される内容が食い違わない。
- **トークンの入口は、クライアントの文書を取得しない。** 送られた `client_id` を、連携に記録した識別子と文字列で比べるだけである。

### サインインの求めの検証

```mermaid
flowchart TD
    Start[GET authorize logged in] --> Shape{Params are single strings}
    Shape -->|no| ErrPage[Error page 400]
    Shape -->|yes| Form{Redirect URI is https or http loopback without fragment}
    Form -->|no| ErrPage
    Form -->|yes| Resolve{Resolve client}
    Resolve -->|failed| ErrPage
    Resolve -->|ok| Redirect{Redirect URI matches}
    Redirect -->|no| ErrPage
    Redirect -->|yes| Type{response type is code}
    Type -->|no| RedirErr[302 to redirect URI with error state iss]
    Type -->|yes| Pkce{S256 challenge present}
    Pkce -->|no| RedirErr
    Pkce -->|yes| Res{resource absent or equals resource URL}
    Res -->|no| RedirErr
    Res -->|yes| Scope{Any supported scope requested or none requested}
    Scope -->|no| RedirErr
    Scope -->|yes| Save[Save pending consent in session]
    Save --> Consent[Render consent page]
```

クライアントと戻り先を確かめるまでは、戻り先へ戻さない（3.10）。戻り先の形（3.13）は、クライアントの文書を取得する前に確かめる。許されない形の求めは、外向きの取得を起こさない。確かめたあとのエラーは、戻り先へ戻す（4.8、4.9、4.13）。エラーの値は、`unsupported_response_type`、`invalid_request`（PKCE）、`invalid_target`（`resource`）、`invalid_scope` である。

### リフレッシュトークンの入れ替え

```mermaid
flowchart TD
    Start[POST token with refresh token] --> Find{Row found by hash and not expired}
    Find -->|no| Invalid[invalid grant]
    Find -->|yes| Grant{Grant exists and client id matches and resource matches when sent and user is active}
    Grant -->|no| Invalid
    Grant -->|yes| Limit{Per grant refresh limit}
    Limit -->|exceeded| TooMany[429 and keep the grant]
    Limit -->|ok| Claim{Conditional update sets rotatedAt where rotatedAt is null}
    Claim -->|updated| Issue[Create new token row and extend grant expiry]
    Claim -->|not updated| Grace{rotatedAt within grace}
    Grace -->|yes| Issue
    Grace -->|no| Revoke[Delete grant and its tokens then log and record activity]
    Revoke --> Invalid
    Issue --> Ok[200 with new pair]
```

- **更新は、連携単位で回数を数える。** 連携を特定し、クライアントと利用者を確かめたあと、入れ替えの前に数える。上限を超えたリクエストは 429 で拒否し、連携は失効しない（9.10）。成功する更新は、新しいリフレッシュトークンを返すので、数えなければ、有効なリフレッシュトークンを持つクライアントが、更新を際限なく繰り返して行を増やせる。猶予のうちの再送も同じ場所を通るので、枝分かれして増える組も、同じ上限に収まる。
- 同時に届いた 2 つの更新は、条件つきの更新で片方だけが「入れ替えた側」になる。もう片方は、猶予のうちなので、同じ連携の新しい組をもう 1 つ受け取る（6.5）。結果として、連携に有効な組が 2 つできる。それぞれは、以後、別々に入れ替わる。
- 猶予のうちの再送に新しい組を返すのは、要件 6.5 に従うためである。保存しているのはハッシュだけなので、直前に返した組をもう一度返すことはできない（research.md の Decision「猶予のうちの再送には、新しい組を発行する」）。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1, 1.2, 1.3 | MCP エンドポイントについてのメタデータ | ProtectedResourceMetadataRoute、McpProtectedResource | `buildProtectedResourceMetadata` | 接続の流れ |
| 1.4, 1.5, 1.6, 1.7 | 認可サーバーのメタデータ | OAuthPreSessionRouter、AuthorizationServerMetadata | `buildAuthorizationServerMetadata` | 接続の流れ |
| 1.8, 1.9, 1.10 | 動かない状態では出さない、再起動なしで切り替わる | OAuthPreSessionRouter、ProtectedResourceMetadataRoute | `ProtectedResource.isAvailable` | — |
| 2.1 | 有効なアクセストークンで利用者を得て、スコープを満たすツールを実行する | OAuthTokenAuthenticator、TokenService | `verifyAccessToken`、`resolveRequiredScopes` | 接続の流れ |
| 2.2, 2.3, 2.7 | 理由ごとの 401 とヘッダー | OAuthChallengeResponse | `respondAuthFailure` | — |
| 2.6 | ツールが必要とするスコープが足りないときの 403 | OAuthTokenAuthenticator、OAuthChallengeResponse | `resolveRequiredScopes`、`McpToolDeclaration.requiredScopes` | — |
| 2.4, 2.5 | 手動発行のトークン、リフレッシュトークン、認可コードを受け付けない | TokenService、OAuthToken | アクセストークンのハッシュの項目だけを検索する | — |
| 2.8, 2.9, 2.10 | ヘッダー以外のトークン、セッションだけ、ゲスト | OAuthTokenAuthenticator | `extractBearerToken` だけを見る | — |
| 2.11 | 閲覧専用の利用者を受け付ける | OAuthTokenAuthenticator | 閲覧専用を判定しない | — |
| 2.12 | 無効化・削除された利用者 | TokenService | `verifyAccessToken` が利用者の状態を確かめる | — |
| 2.13 | 発行トークンを、ほかの API で使わせない | OAuthToken | 別のコレクション。`accessTokenParser` は参照しない | — |
| 2.14 | 認証の失敗のログ | McpRouter（既存） | ルーターが `reason` を記録する | — |
| 3.1, 3.2 | 識別子の URL から情報を取得する、事前の登録なし | ClientResolver | `resolveClient` | サインインの求めの検証 |
| 3.3 | 識別子の形式 | ClientResolver | `validateClientIdUrl` | — |
| 3.4, 3.5 | 取得の失敗、特殊用途のアドレス | ClientResolver | `fetchClientMetadataDocument` | — |
| 3.6, 3.7 | 識別子の不一致、秘密を使うクライアント | ClientResolver | `parseClientMetadata` | — |
| 3.8, 3.9 | 戻り先の一致、ループバック | ClientResolver | `matchRedirectUri` | サインインの求めの検証 |
| 3.13 | 戻り先の形（HTTPS か、ループバック） | AuthorizeRequestEvaluator、ClientResolver | `isAllowedRedirectUri` | サインインの求めの検証 |
| 3.10 | 失敗のときは戻り先へ戻さない | AuthorizeRouter | `OAuthAuthorizeView` の `error` | サインインの求めの検証 |
| 3.11, 3.12 | 失敗を持ち越さない、24 時間以内に取り直す | ClientResolver | `client-metadata-cache` | — |
| 4.1, 4.2, 4.3 | ログインを経て同意画面を表示する | AuthorizeRouter、LoginForm | `loginRequiredStrictly`、`navigateAfterLogin` | 接続の流れ |
| 4.4 | 同意画面の表示内容 | ConsentPage | `OAuthAuthorizeView` の `consent` | — |
| 4.5, 4.6 | 許可と拒否 | AuthorizeRouter、GrantService | `approveConsent`、`buildAuthorizationResponseUrl` | 接続の流れ |
| 4.7 | 毎回、同意画面を表示する | AuthorizeRouter | 過去の連携を参照しない | — |
| 4.8, 4.9, 4.10, 4.11, 4.12, 4.13 | サインインの求めの検証 | AuthorizeRequestEvaluator | `evaluateAuthorizeRequest` | サインインの求めの検証 |
| 4.14 | 他のサイトからの操作を受け付けない | AuthorizeRouter、PendingConsentStore | `takePendingConsent`、`isSameOriginPost` | — |
| 4.15 | 埋め込みの禁止 | （既存の `helmet`） | `X-Frame-Options: SAMEORIGIN` | — |
| 4.16 | ゲストに同意画面を表示しない | AuthorizeRouter | `loginRequiredStrictly` | — |
| 4.17 | 閲覧専用の利用者の許可 | AuthorizeRouter | `excludeReadOnlyUser` を通さない | — |
| 4.18 | 認可コードは 5 分、1 回限り | GrantService、TokenService、OAuthAuthorizationCode | `lifetimes`、条件つきの更新 | — |
| 4.19 | Basic 認証の対象のままで動く | AuthorizeRouter | `Authorization` ヘッダーを読まない | — |
| 5.1, 5.2, 5.3 | 認可コードの引き換え | TokenEndpoint、TokenService | `exchangeAuthorizationCode` | 接続の流れ |
| 5.4, 5.5, 5.6, 5.9 | 引き換えの失敗 | TokenService | `TokenResult` の `invalid_grant` | — |
| 5.7 | 認可コードの再利用で連携を失効する | TokenService、GrantService | `revokeGrant` | — |
| 5.8 | 対応していない方式 | TokenEndpoint | `unsupported_grant_type` | — |
| 5.10 | 値そのものでは保存しない | TokenSecret、3 つのモデル | `hashSecret` | — |
| 5.11 | 複数インスタンス | PendingConsentStore、3 つのモデル | セッションと DB だけに状態を持つ | — |
| 6.1, 6.2, 6.9 | 更新 | TokenService | `refreshTokens` | リフレッシュトークンの入れ替え |
| 6.3, 6.6, 6.8 | 更新の失敗 | TokenService | `TokenResult` の `invalid_grant` | リフレッシュトークンの入れ替え |
| 6.4, 6.5 | 再利用の検知と猶予 | TokenService | 条件つきの更新、`REFRESH_REUSE_GRACE_MS` | リフレッシュトークンの入れ替え |
| 6.7 | 許可されていないスコープを与えない | TokenService | 連携のスコープだけを使う | — |
| 6.10 | 期限切れで連携が終わる | OAuthGrant | `expiresAt` と TTL の索引 | — |
| 7.1, 7.2, 7.8, 7.9, 7.12 | 連携の一覧 | ConnectedAppsApi、ConnectedApps | `GET /_api/v3/connected-apps` | — |
| 7.3, 7.4, 7.5, 7.6 | 失効が直ちに効く | GrantService、TokenService | `revokeGrant`。検証のたびに連携を読む | — |
| 7.7 | 他の利用者の連携 | ConnectedAppsApi | 持ち主を条件に入れた削除。一律の 404 | — |
| 7.10, 7.11 | 閲覧専用の利用者、動かない状態 | ConnectedAppsApi | `excludeReadOnlyUser` も、動く状態の判定も通さない | — |
| 8.1, 8.2 | 動かない状態で入口を閉じる | OAuthPreSessionRouter、AuthorizeRouter | `ProtectedResource.isAvailable` | — |
| 8.3 | 有効に戻すと、連携が使える | 3 つのモデル | 無効化で何も消さない | — |
| 8.4 | 利用者の無効化 | TokenService | 検証と更新のたびに、利用者の状態を確かめる | — |
| 8.5 | 利用者の削除 | GrantService | `revokeAllGrantsOfUser` | — |
| 8.6 | 閲覧専用への変更 | OAuthTokenAuthenticator | 閲覧専用を判定しない | — |
| 8.7 | メンテナンスモード | OAuthPreSessionRouter、AuthorizeRouter | 503 / メンテナンスの画面 | — |
| 8.8 | 発行できるスコープ以外を許可しない | AuthorizeRequestEvaluator、McpProtectedResource | `ProtectedResource.scopes` | — |
| 9.1, 9.2 | トークンの入口の失敗だけを数える | TokenEndpoint | `consumeIpPoints` | — |
| 9.3 | 未ログインのサインインの求め | AuthorizeRouter | ログインより前に取得しない。グローバルの回数制限 | サインインの求めの検証 |
| 9.4 | 認可サーバーの案内の回数制限 | OAuthPreSessionRouter、ProtectedResourceMetadataRoute | `consumeIpPoints` | — |
| 9.5, 9.6 | 上限の変更、全インスタンスの合計 | RateLimiterConfig | `API_RATE_LIMIT_*`、`RateLimiterMongo` | — |
| 9.7, 9.8 | サーバーのログ | TokenEndpoint、TokenService | Monitoring の表 | — |
| 9.10 | 連携単位の、更新の回数制限 | TokenService、TokenEndpoint、RateLimiterConfig | `consumeUserPoints` に連携の ID を渡す。`TokenResult` の `rate_limited` | リフレッシュトークンの入れ替え |
| 9.9 | 期限切れの削除 | 3 つのモデル | TTL の索引 | — |
| 10.1, 10.2, 10.3 | 許可と失効の記録 | OAuthActivity | `recordOAuthActivity`、`OauthGrantSnapshot` | — |
| 10.4, 10.5, 10.6 | 記録対象のグループ | ActivityDefinitions | `MediumActionGroup` | — |
| 10.7 | トークンの入口の拒否を記録しない | TokenEndpoint | Activity を呼ばない | — |
| 10.8 | 値を記録しない | OAuthActivity | スナップショットの型 | — |
| 10.9 | 種類での絞り込み | ActivityDefinitions | カテゴリ `Oauth` | — |
| 11.1, 11.2, 11.3, 11.4 | 手動発行のアクセストークンを変えない | （変更なし） | `AccessToken` モデルに触れない | — |
| 11.5 | ログイン後の戻り先を保つ | LoginForm | `navigateAfterLogin` | — |
| 11.6 | route のツールなどを変えない | （変更なし） | `McpAuth` の型を保つ | — |
| 11.7 | 動かない状態で外部の部品を読み込まない | ClientResolver | 動的な読み込み、drift spec | — |
| 11.8 | 既存のスコープの定義と発行画面を変えない | McpProtectedResource | `@growi/core` の `SCOPE` を読むだけで、変えない | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| ProtectedResource / McpProtectedResource | Interface / MCP service | 守る対象を、認可サーバーへ引数で渡す | 1.2, 1.3, 1.9, 8.1, 8.8, 11.8 | `isMcpAvailable` (P0) | Service |
| OAuthPreSessionRouter | Route | 認可サーバーのメタデータと `/oauth/token` を、セッションより前で受ける | 1.4, 1.8, 1.9, 1.10, 8.1, 8.2, 8.7, 9.4 | TokenEndpoint (P0)、`createEndpointLimiter` (P0) | API |
| TokenEndpoint | Route | `/oauth/token` の入力を確かめ、結果を応答に写す | 5.1, 5.3, 5.8, 9.1, 9.2, 9.7, 9.10, 10.7 | TokenService (P0) | API |
| TokenService | Service | 認可コードの引き換え、更新、アクセストークンの検証 | 2.1, 2.4, 2.5, 2.12, 4.18, 5.1〜5.7, 5.9, 6.1〜6.9, 7.4, 7.5, 8.4, 9.8, 9.10 | 3 つのモデル (P0)、GrantService (P0)、`createEndpointLimiter` (P0)、`User` (P0) | Service |
| GrantService | Service | 連携の作成・一覧・失効 | 4.5, 5.7, 7.1, 7.3, 7.6, 7.7, 7.8, 8.5 | 3 つのモデル (P0) | Service |
| ClientResolver | Service | クライアントの確認 | 3.1〜3.9, 3.11, 3.12, 11.7 | `request-filtering-agent` (P0) | Service |
| AuthorizeRequestEvaluator | Service | サインインの求めを検証し、次の動作を決める | 3.13, 4.8〜4.13, 8.8 | ClientResolver (P0) | Service |
| PendingConsentStore | Service | 同意の待ち状態を、セッションに持つ | 4.14, 5.11 | セッション (P0) | State |
| AuthorizeRouter | Route | `/oauth/authorize` の GET と POST | 3.10, 4.1〜4.7, 4.14, 4.16, 4.17, 4.19, 8.1, 8.7, 9.3 | `loginRequiredStrictly` (P0)、`nextApp.render` (P0) | API |
| ConsentPage | UI | 同意画面とエラー画面 | 4.4, 3.10 | `OAuthAuthorizeView` (P0) | — |
| ConnectedAppsApi | Route | 連携の一覧と失効 | 7.1, 7.2, 7.3, 7.7, 7.10, 7.11, 7.12, 10.2 | GrantService (P0) | API |
| ConnectedApps | UI | ユーザー設定の画面の節 | 7.1, 7.2, 7.9 | ConnectedAppsApi (P0) | — |
| OAuthActivity | Service | Activity の記録 | 10.1〜10.3, 10.5, 10.8 | `createActivity` (P0) | Service |
| ActivityDefinitions | Interface | アクション、カテゴリ、スナップショットの型 | 10.4, 10.6, 10.9 | — | — |
| OAuthTokenAuthenticator | MCP route | 発行トークンで利用者を得て、ツールが必要とするスコープを確かめる | 2.1, 2.6, 2.8〜2.12, 8.6 | `verifyAccessToken` (P0)、`resolveRequiredScopes` (P0) | Service |
| OAuthChallengeResponse | MCP route | 理由ごとの応答 | 2.2, 2.3, 2.6, 2.7 | `buildProtectedResourceMetadataUrl` (P0) | Service |
| ProtectedResourceMetadataRoute | MCP route | MCP エンドポイントについてのメタデータ | 1.1, 1.2, 1.3, 1.8, 9.4 | `mcpProtectedResource` (P0) | API |
| LoginForm（変更） | UI | Express だけが受ける戻り先へ、読み込み直しで移る | 4.1, 4.2, 11.5 | `isExpressExclusivePath` (P0) | — |
| RateLimiterConfig（変更） | Config | 入口の上限の既定値 | 9.5, 9.6 | — | — |

### Interfaces

#### ProtectedResource / McpProtectedResource

| Field | Detail |
|-------|--------|
| Intent | 認可サーバーが守る対象の定義を、1 つの値にまとめる |
| Requirements | 1.2, 1.3, 1.9, 8.1, 8.8, 11.8 |

**Contracts**: Service [x]

```typescript
// features/oauth-server/interfaces/protected-resource.ts
export type OAuthScopeDeclaration = {
  readonly name: string;
  // 同意画面と連携の一覧に表示する説明の、i18n のキー（translation 名前空間）
  readonly descriptionI18nKey: string;
};

export type ProtectedResource = {
  // 認可サーバーの入口が応答してよいかどうか。リクエストごとに呼ぶ
  readonly isAvailable: () => boolean;
  // 対象の URL。isAvailable() が真のときだけ呼ぶ
  readonly getResourceUrl: () => string;
  // 認可サーバーが許可できるスコープの一覧。これ以外は許可しない
  readonly scopes: readonly OAuthScopeDeclaration[];
};
```

```typescript
// features/mcp-server/interfaces/mcp-endpoint.ts
// サイト URL（末尾のスラッシュなし）から、MCP エンドポイントの URL を作る。
// 管理画面の表示・メタデータ・resource の検証が、この 1 つの関数を使う
export const buildMcpEndpointUrl: (siteUrl: string) => string;

// features/mcp-server/server/services/mcp-protected-resource.ts
// 認可サーバーが発行できるスコープ。初回リリースは read:features:page の 1 つ
export const MCP_ISSUABLE_SCOPES: readonly OAuthScopeDeclaration[];
export const mcpProtectedResource: ProtectedResource;

// features/mcp-server/server/services/mcp-tools/types.ts（既存の型に足す）
export type McpToolDeclaration<TInput, TOutput> = {
  // このツールの呼び出しに、連携が許可されていなければならないスコープ。すべて要る
  readonly requiredScopes: readonly Scope[];
  // …既存の項目
};

// features/mcp-server/server/services/resolve-required-scopes.ts
// JSON-RPC の本文が、宣言にあるツールの tools/call のとき、そのツールの requiredScopes を返す。
// それ以外（initialize、tools/list、宣言に無いツール、形の崩れた本文）は、空の配列を返す
export const resolveRequiredScopes: (
  body: unknown,
  declarations: readonly AnyMcpToolDeclaration[],
) => readonly Scope[];
```

- `mcpProtectedResource.isAvailable` は `isMcpAvailable` である。`getResourceUrl` は、`growiInfoService.getSiteUrl()` と `buildMcpEndpointUrl` で作る。`scopes` は `MCP_ISSUABLE_SCOPES` である。
- スコープは、既存のスコープ（`@growi/core` の `SCOPE`）の値を使う。MCP 専用のスコープは定義しない（research.md の Decision「既存のスコープを使い、ツールごとに判定する」）。`SCOPE` の定義と、個人設定の発行画面は変えない（11.8）。
- `MCP_ISSUABLE_SCOPES` は、ツールの宣言から自動では作らず、明示して書く。ツールを足しただけで、発行できるスコープが増えることを防ぐ。次の 2 つを、テストで確かめる: どのツールの `requiredScopes` も `MCP_ISSUABLE_SCOPES` に含まれる。`MCP_REQUIRED_SCOPES` も含まれる。
- スコープの比較は、文字列の一致で行う。既存のスコープのワイルドカード（`read:features:*`）と、「`write` は `read` を含む」の扱いは持ち込まない。発行できるスコープに、ワイルドカードを入れない。
- `resolveRequiredScopes` は、SDK を読み込まない。ルーターが SDK に渡す前の、解析済みの本文（`req.body`）を見る。ツールの宣言は、SDK を型としてだけ読み込んでいるので、認証の層から読んでも、`remote-mcp-server-route` の「軽い層から SDK に届かない」約束は保たれる。
- 発行元（issuer）は、サイト URL そのものである。認可サーバーは、`growiInfoService.getSiteUrl()` から自分で得る。

#### AuthorizationServerMetadata

```typescript
// features/oauth-server/server/services/authorization-server-metadata.ts
export type AuthorizationServerMetadata = {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly response_types_supported: readonly ['code'];
  readonly grant_types_supported: readonly ['authorization_code', 'refresh_token'];
  readonly code_challenge_methods_supported: readonly ['S256'];
  readonly token_endpoint_auth_methods_supported: readonly ['none'];
  readonly scopes_supported: readonly string[];
  readonly authorization_response_iss_parameter_supported: true;
  readonly client_id_metadata_document_supported: true;
};

export const buildAuthorizationServerMetadata: (
  issuer: string,
  resource: ProtectedResource,
) => AuthorizationServerMetadata;
```

- `registration_endpoint` は含めない（1.7）。`scopes_supported` に `offline_access` は含めない。claude.ai は、含まれていると、それを求めるスコープに足す。リフレッシュトークンは、スコープによらず発行する。
- claude.ai は、`client_id_metadata_document_supported: true` と、`token_endpoint_auth_methods_supported` の `"none"` の両方があるときだけ、CIMD を選ぶ。どちらかが欠けると DCR に切り替え、DCR が無いので接続を拒否する。この 2 つは、テストで固定する。

### OAuth routes（セッションより前）

#### OAuthPreSessionRouter

| Field | Detail |
|-------|--------|
| Intent | ログインなしで呼ばれる入口を、セッションを作らずに受ける |
| Requirements | 1.4, 1.8, 1.9, 1.10, 8.1, 8.2, 8.7, 9.4 |

**Responsibilities & Constraints**

- `express-init.js` で、MCP のルーターの直後、セッションより前にマウントする。受けるのは次の 2 つで、どちらもパスの完全一致だけである。それ以外は `next()` で素通しする。
  - `GET /.well-known/oauth-authorization-server`
  - `POST /oauth/token`
- `resource.isAvailable()` が偽のときは、`next()` で素通しする。その結果、存在しないパスと同じ応答になる（1.8、8.1）。GET は、通常の経路の最後のルートに落ちて、ログイン画面への 302 か、wiki の「ページが見つからない」画面になる。POST は、Express の既定の 404 になる。判定はリクエストごとに行うので、設定の変更は再起動なしで効く（1.9、8.2）。
- セッションより前に置くので、通常の経路の処理を通らない。必要なものは、ルーターが自分で行う。
  - メンテナンスモード: `/oauth/token` は 503 と `{"error":"temporarily_unavailable"}` を返す（8.7）。メタデータは、メンテナンス中も返す。
  - IP 単位の回数: メタデータは、すべてのリクエストを数える（9.4）。`/oauth/token` は、失敗したリクエストだけを数える（下記）。
- `mongoSanitize` を通らないので、パラメータの形は、各ハンドラが `request-param.ts` で確かめる。
- 応答に `Set-Cookie` を付けない。

**Contracts**: API [x]

```typescript
// features/oauth-server/server/index.ts
export const createOAuthPreSessionRouter: (
  crowi: Crowi,
  resource: ProtectedResource,
) => Router;
```

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/.well-known/oauth-authorization-server` | なし | `AuthorizationServerMetadata`（JSON） | 429 |
| POST | `/oauth/token` | フォーム形式。下記 | `TokenResponse`（JSON） | 400、429、503 |

#### TokenEndpoint

| Field | Detail |
|-------|--------|
| Intent | `/oauth/token` の入力の形を確かめ、TokenService の結果を OAuth の応答に写す |
| Requirements | 5.1, 5.3, 5.8, 9.1, 9.2, 9.7, 9.10, 10.7 |

**Responsibilities & Constraints**

- `Content-Type` が `application/x-www-form-urlencoded` でないリクエストは、`invalid_request` で拒否する。
- 各パラメータが、1 つの文字列であることを確かめる。配列やオブジェクトは `invalid_request` にする。確かめた値だけを TokenService に渡す。
- `grant_type` が `authorization_code` と `refresh_token` 以外なら、`unsupported_grant_type` を返す（5.8）。
- `client_id` は必須である。クライアントの認証（`client_secret`、`Authorization` ヘッダーでの認証）は受け付けない。`client_secret` が送られたら、`invalid_client` を返す。
- すべての応答に `Cache-Control: no-store` を付ける。成功は 200、失敗は 400 である。TokenService が `rate_limited` を返したときは、429 を返す。待つ秒数が分かるときは、`Retry-After` を付ける。
- **失敗したリクエストだけを、IP 単位の枠で数える。** 失敗の応答を返す前に `consumeIpPoints` を呼び、上限を超えていれば、その応答の代わりに 429 を返す。成功したリクエストは数えず、枠が尽きていても通る。claude.ai の利用者は全員が同じ送信元アドレスから届くので、成功も数えると、利用者の合計で全員が 429 になる（9.1、9.2）。MCP のルーターと同じ考え方である。
- **成功する更新は、IP 単位ではなく、連携単位で数える。** 計数は TokenService が行い（下記）、連携単位の上限による 429 は、IP 単位の枠を減らさない。キーが送信元アドレスでないので、同じアドレスから届く、ほかの利用者の更新を巻き込まない（9.2、9.10）。
- 拒否したときは、サーバーのログに残す（Monitoring）。Activity は記録しない（10.7）。

##### API Contract

リクエスト（`grant_type=authorization_code`）: `code`、`code_verifier`、`client_id`、`redirect_uri`（すべて必須）、`resource`（省略できる）。

リクエスト（`grant_type=refresh_token`）: `refresh_token`、`client_id`（必須）、`scope`、`resource`（省略できる）。

```typescript
export type TokenResponse = {
  readonly access_token: string;
  readonly token_type: 'Bearer';
  readonly expires_in: number; // 秒。3600
  readonly refresh_token: string;
  readonly scope: string; // 空白区切り
};

export type TokenErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unsupported_grant_type'
  | 'temporarily_unavailable';

export type TokenErrorResponse = {
  readonly error: TokenErrorCode;
  readonly error_description: string; // エラーの種類ごとに固定の文面
};
```

- `error_description` は、エラーの種類ごとに 1 つの固定の文面である。`invalid_grant` の理由（存在しない・期限切れ・使用済み・不一致）を区別しない（5.9）。

### OAuth services

#### TokenService

| Field | Detail |
|-------|--------|
| Intent | 発行トークンの発行・更新・検証の規則を、1 か所に持つ |
| Requirements | 2.1, 2.4, 2.5, 2.12, 4.18, 5.1, 5.2, 5.4, 5.5, 5.6, 5.7, 5.9, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 7.4, 7.5, 8.4, 9.8, 9.10 |

**Contracts**: Service [x]

```typescript
export type TokenRequestContext = {
  readonly ip: string | undefined;
};

export type TokenFailureReason =
  | 'unknown_or_expired'
  | 'client_mismatch'
  | 'redirect_uri_mismatch'
  | 'resource_mismatch'
  | 'pkce_mismatch'
  | 'code_reused'
  | 'refresh_token_reused'
  | 'grant_not_found'
  | 'user_unavailable';

// reason はログのためだけに使う。応答には出さない
export type TokenResult =
  | { readonly ok: true; readonly response: TokenResponse }
  | { readonly ok: false; readonly error: 'invalid_grant'; readonly reason: TokenFailureReason }
  // 連携単位の、更新の上限を超えた。連携は失効しない。トークンの入口が 429 にする
  | {
      readonly ok: false;
      readonly error: 'rate_limited';
      readonly retryAfterSeconds: number | undefined;
    };

export type CodeExchangeInput = {
  readonly code: string;
  readonly codeVerifier: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly resource: string | undefined;
};

export type RefreshInput = {
  readonly refreshToken: string;
  readonly clientId: string;
  readonly resource: string | undefined;
};

export const exchangeAuthorizationCode: (
  input: CodeExchangeInput,
  context: TokenRequestContext,
) => Promise<TokenResult>;

export const refreshTokens: (
  input: RefreshInput,
  context: TokenRequestContext,
) => Promise<TokenResult>;

export type AccessTokenVerification =
  | {
      readonly valid: true;
      readonly user: IUserHasId;
      readonly scopes: readonly string[];
      readonly grantId: string;
    }
  | { readonly valid: false };

export const verifyAccessToken: (
  token: string,
  expected: { readonly resource: string },
) => Promise<AccessTokenVerification>;
```

**`exchangeAuthorizationCode`**

1. 認可コードのハッシュで行を探す。無い、または期限切れなら、失敗する。
2. 行が使用済みなら、その連携を失効し（5.7）、ログと Activity を残して、失敗する。
3. `clientId`、`redirectUri` が、記録と文字列で一致することを確かめる。`resource` は、送られていれば、記録と一致することを確かめる（5.6）。
4. `codeVerifier` の形式（43〜128 文字、決められた文字）と、S256 での照合を確かめる（5.5）。
5. 連携の持ち主が、有効な利用者であることを確かめる。
6. 条件つきの更新で、行を使用済みにする（`consumedAt` が空であることを条件にする）。更新できなければ、2 と同じ扱いにする。
7. 発行トークンの組を作り、連携の `activatedAt` と `expiresAt` を更新する。

- 3〜5 の確認を、6 の消費より前に置く。検証値を持たない者が、盗み見た認可コードを無効にできないようにするためである。
- 6 と 7 のあいだでプロセスが止まると、認可コードは使用済みで、発行トークンは無い状態になる。利用者は、サインインをやり直す。認可コードは 5 分で消えるので、後始末は要らない。

**`refreshTokens`**: 流れは System Flows のとおりである。

- **`resource`**: 送られていれば、連携に記録した宛先と、文字列で一致することを確かめる。一致しなければ、`invalid_grant` を返す（ログの理由は `resource_mismatch`）。認可コードの引き換え（5.6）と同じ扱いである。送られていなければ、照合しない。発行する組の宛先は、どちらの場合も、連携に記録した宛先である。更新で、宛先を変えることはできない。
- 発行する組のスコープは、連携に記録したスコープである。リクエストの `scope` は読まない（6.7）。
- 新しい組を作るたびに、連携の `expiresAt` を、新しいリフレッシュトークンの期限に更新する（6.9、6.10）。
- **連携単位の計数**: 連携を特定し、`clientId` と利用者の状態を確かめたあと、条件つきの更新より前に、`createEndpointLimiter({ endpoint: OAUTH_TOKEN_PATH, method: 'POST' })` の `consumeUserPoints` に、連携の ID を渡して数える。この関数は、渡された文字列をキーにして数えるだけなので、利用者の ID の代わりに連携の ID を渡せる。拒否されたら、何も書き込まずに `rate_limited` を返す（9.10）。
  - 上限は、`/oauth/token` の設定の `maxRequests` である（既定は 1 分あたり 5 回）。正常なクライアントの更新は、1 時間に 1 回である。
  - 単位を利用者ではなく連携にするのは、複数の端末で使う利用者が、互いの枠を使い合わないようにするためである。
  - 確かめる前（リフレッシュトークンが無効、クライアントの不一致など）の失敗は、ここでは数えない。トークンの入口が、IP 単位の枠で数える。
  - 認可コードの引き換えは、数えない。認可コードは同意 1 回につき 1 つで、同意は `/oauth/authorize` の上限で抑えられている。

**`verifyAccessToken`**

1. アクセストークンのハッシュの項目で、行を探す。リフレッシュトークンのハッシュの項目は見ない（2.5）。無い、または期限切れなら、無効である。
2. 連携を読む。無い（失効済み、または終了）なら、無効である（7.4）。
3. 連携の `resource` が、`expected.resource` と一致することを確かめる。
4. 連携の持ち主を読み、有効（ACTIVE）な利用者であることを確かめる（2.12、8.4）。閲覧専用かどうかは見ない。
5. 連携の `lastUsedAt` が 5 分より古ければ、更新する。この更新が失敗しても、検証の結果は変えない（ログに残す）。

- 戻す利用者は `serializeUserSecurely` を通す。
- 無効の理由は、区別して返さない（2.7）。
- DB の障害は、無効の結果にせず、例外として投げる（`McpAuth` の約束）。
- 入力の `token` は、長さの上限（256 文字）を超えていれば、検索せずに無効とする。

**Dependencies**

- Outbound: `OAuthToken`・`OAuthAuthorizationCode`・`OAuthGrant` モデル (P0)、GrantService の `revokeGrant` (P0)、`User` モデル (P0)、OAuthActivity (P1)

#### GrantService

| Field | Detail |
|-------|--------|
| Intent | 連携の作成・一覧・失効 |
| Requirements | 4.5, 5.7, 7.1, 7.3, 7.6, 7.7, 7.8, 8.5 |

**Contracts**: Service [x]

```typescript
export type ApprovedConsent = {
  readonly userId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly scopes: readonly string[];
};

// 連携と認可コードを作り、認可コードの値を返す
export const approveConsent: (consent: ApprovedConsent) => Promise<{
  readonly grantId: string;
  readonly code: string;
}>;

export const listActiveGrants: (userId: string) => Promise<readonly IConnectedApp[]>;

export type RevokedGrant = {
  readonly userId: string;
  readonly clientId: string;
  readonly clientName: string;
};

// 持ち主を指定したときは、その利用者の連携だけを失効する。
// 該当する連携が無ければ null を返す
export const revokeGrant: (
  grantId: string,
  owner?: { readonly userId: string },
) => Promise<RevokedGrant | null>;

export const revokeAllGrantsOfUser: (userId: string) => Promise<void>;
```

- **失効は、連携の行の削除である。** 先に連携を削除し、そのあとで、その連携の発行トークンと認可コードを削除する。`verifyAccessToken` と `refreshTokens` は、毎回連携を読むので、連携を削除した時点で、どのインスタンスでも失効が効く（7.4、7.5、7.6）。後半の削除が失敗しても、残った行は TTL の索引で消える。
- `listActiveGrants` は、`activatedAt` があり、`expiresAt` が現在より後の連携だけを返す（7.8）。認可コードを引き換える前の連携は、一覧に出ない。
- `approveConsent` が作る連携は、`expiresAt` を認可コードの期限にする。引き換えられなければ、5 分で消える。

#### ClientResolver

| Field | Detail |
|-------|--------|
| Intent | MCP クライアントが名乗る識別子から、確かめたクライアントの情報を得る |
| Requirements | 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.11, 3.12, 11.7 |

**Contracts**: Service [x]

```typescript
export type ResolvedClient = {
  readonly clientId: string;
  readonly clientIdHost: string;
  // 文書に名前が無いときは、clientIdHost を入れる
  readonly clientName: string;
  readonly redirectUris: readonly string[];
};

export type ClientResolutionFailure =
  | 'invalid_client_id'
  | 'blocked_address'
  | 'fetch_failed'
  | 'invalid_document'
  | 'client_id_mismatch'
  | 'confidential_client';

export type ClientResolution =
  | { readonly ok: true; readonly client: ResolvedClient }
  | { readonly ok: false; readonly reason: ClientResolutionFailure };

export const resolveClient: (clientId: string) => Promise<ClientResolution>;

// 戻り先として許す形かどうか: https、または、http でホストがループバック（localhost / 127.0.0.1 / [::1]）。
// フラグメントつき、ユーザー情報つき、URL として解釈できないものは許さない
export const isAllowedRedirectUri: (redirectUri: string) => boolean;

// 完全一致。http でホストが localhost / 127.0.0.1 / [::1] のときだけ、ポートを無視して比べる
export const matchRedirectUri: (
  requested: string,
  registered: readonly string[],
) => boolean;
```

**Responsibilities & Constraints**

- **識別子の検査**（`validate-client-id-url.ts`）: `https` であること、パスが `/` 以外であること、フラグメント・ユーザー情報・`.` や `..` の区間を含まないこと、ポートを指定していないこと（443 だけを許す）、長さが 2,048 文字以内であること。通らなければ、取得しない（3.3）。
- **取得**（`fetch-client-metadata-document.ts`）:
  - `node:https` で GET する。`Accept: application/json` を送る。Cookie や利用者の情報は送らない。
  - `request-filtering-agent` のエージェントを使う。名前解決の結果がすべて公開のアドレスであることを確かめ、確かめたアドレスにだけ接続する。ホストが IP アドレスの場合も、同じ検査を通す（3.5）。
  - リダイレクトを追わない。200 以外、`Content-Type` が JSON でない応答、5 秒を超える応答、5 KB を超える本文は、失敗とする（3.4）。本文は、上限を超えた時点で読むのをやめる。
  - `request-filtering-agent` は、この関数の中で動的に読み込む。起動時には読み込まれない（11.7）。drift spec で守る。
- **文書の検証**（`parse-client-metadata.ts`）:
  - `client_id` が、取得した URL と文字列で完全に一致すること（3.6）。
  - `redirect_uris` が、1 件以上の文字列の配列であること。個々の値の形は、ここでは確かめない（下記の「戻り先の形」）。
  - `token_endpoint_auth_method` が、無いか、`"none"` であること。`client_secret` を持たないこと（3.7）。
  - `grant_types` があるときは、`authorization_code` を含むこと。対応していない値（claude.ai の文書が持つ `jwt-bearer` など）が混ざっていても、拒否しない。
  - `client_name` は、あれば文字列として読む（200 文字まで）。`logo_uri` などは読まない。
- **キャッシュ**（`client-metadata-cache.ts`）: 成功した結果だけを、プロセス内に持つ（3.11）。保持する時間は、応答の `Cache-Control` の `max-age` を、5 分から 24 時間の範囲に丸めた値にする。無ければ 1 時間とする（3.12）。件数は 100 件までで、超えたら古いものから捨てる。インスタンスごとに持つ。
- 失敗の理由は、エラー画面の文面と、サーバーのログに使う。取得の失敗の詳細（接続先のアドレスなど）は、画面に出さない。

**Dependencies**

- External: `request-filtering-agent` `^3.3.1` — 接続先の検査と固定 (P0)。エージェントの作り方（既定で拒否するアドレスの範囲、ループバックを許さない設定）は、実装の最初に、パッケージの型定義で確かめる

#### AuthorizeRequestEvaluator

| Field | Detail |
|-------|--------|
| Intent | サインインの求めを検証し、「エラー画面」「戻り先へエラー」「同意画面」のどれにするかを決める |
| Requirements | 3.13, 4.8, 4.9, 4.10, 4.11, 4.12, 4.13, 8.8 |

**Contracts**: Service [x]

```typescript
export type AuthorizeQuery = Readonly<Record<string, unknown>>;

export type AuthorizeErrorPageReason =
  | 'malformed_request'
  | ClientResolutionFailure
  | 'unsupported_redirect_uri'
  | 'redirect_uri_mismatch';

export type AuthorizeRedirectError =
  | 'invalid_request'
  | 'unsupported_response_type'
  | 'invalid_target'
  | 'invalid_scope';

export type ValidatedAuthorizeRequest = {
  readonly client: ResolvedClient;
  readonly redirectUri: string;
  readonly state: string | undefined;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly scopes: readonly string[];
};

export type AuthorizeEvaluation =
  | { readonly kind: 'error_page'; readonly reason: AuthorizeErrorPageReason }
  | {
      readonly kind: 'redirect_error';
      readonly redirectUri: string;
      readonly state: string | undefined;
      readonly error: AuthorizeRedirectError;
    }
  | { readonly kind: 'consent'; readonly request: ValidatedAuthorizeRequest };

export const evaluateAuthorizeRequest: (
  query: AuthorizeQuery,
  resource: ProtectedResource,
) => Promise<AuthorizeEvaluation>;

export type AuthorizationResponse =
  | { readonly code: string }
  | { readonly error: AuthorizeRedirectError | 'access_denied' };

// 戻り先の URL に、code または error、state、iss を足す
export const buildAuthorizationResponseUrl: (
  redirectUri: string,
  response: AuthorizationResponse,
  options: { readonly state: string | undefined; readonly issuer: string },
) => string;
```

- 検証の順序は、System Flows の「サインインの求めの検証」のとおりである。
- `redirect_uri` は必須とする。省略されたリクエストは、エラー画面にする。
- **戻り先の形**: リクエストされた `redirect_uri` が、`isAllowedRedirectUri` を通らなければ、エラー画面にする（理由は `unsupported_redirect_uri`）。戻り先へは戻さない（3.13、3.10）。
  - 許す形は、`https`、または、`http` でホストがループバックのものである。MCP の認可の仕様が、戻り先をこの 2 つに限っている。それ以外（ループバックでないホストへの `http`、`cursor://` のような独自のスキーム）は、認可コードが平文で流れるか、ホスト名が無くて同意画面に戻り先を表示できない（4.4、7.2）。
  - フラグメントつきの戻り先は、許さない。認可コードを付けた URL を、正しく組み立てられない。
  - **確かめるのは、リクエストされた戻り先だけである。** クライアントの文書の `redirect_uris` の個々の値は、確かめない。文書の側で拒否すると、対応していない戻り先を 1 つ載せているだけで、そのクライアントの全体が接続できなくなる。登録との一致（`matchRedirectUri`）は、このあとで確かめるので、許されない形の値が文書にあっても、それが使われることは無い。
  - 検査は、クライアントの文書を取得する前に行う。
- スコープ: 求められたもののうち、`resource.scopes` にあるものだけを残す（4.12、8.8）。1 つも残らなければ `invalid_scope`（4.13）。求められていなければ、`resource.scopes` のすべてを対象にする（4.11）。
- `resource`: 省略されていれば、`resource.getResourceUrl()` とする（4.10）。送られていれば、文字列で一致することを確かめる（4.9）。
- `state` は、あれば、そのまま返す（1,024 文字まで）。無くても拒否しない。
- 戻り先へ返す応答には、成功・失敗のどちらにも、発行元（`iss`）を付ける。

#### PendingConsentStore

| Field | Detail |
|-------|--------|
| Intent | 同意画面を表示してから、利用者が選ぶまでのあいだ、検証済みの求めをセッションに持つ |
| Requirements | 4.14, 5.11 |

**Contracts**: State [x]

```typescript
export type PendingConsent = {
  readonly id: string;
  readonly csrfToken: string;
  readonly userId: string;
  readonly request: ValidatedAuthorizeRequest;
  readonly expiresAt: number;
};

// express-session のセッション。この spec が使う項目だけを見る
export type ConsentSession = { oauthPendingConsents?: unknown };

export const savePendingConsent: (
  session: ConsentSession,
  userId: string,
  request: ValidatedAuthorizeRequest,
) => { readonly id: string; readonly csrfToken: string };

// 一致する待ち状態を取り出して、セッションから消す。
// ID が無い、値が違う、利用者が違う、期限切れのどれかなら null を返す
export const takePendingConsent: (
  session: ConsentSession,
  input: { readonly id: string; readonly csrfToken: string; readonly userId: string },
) => PendingConsent | null;
```

##### State Management

- **State model**: セッションの `oauthPendingConsents` に、ID をキーにして持つ。1 つのセッションにつき 5 件までで、超えたら古いものから捨てる（複数のタブで同時に開いた場合のため）。期限は 10 分である。
- **Persistence & consistency**: セッションは、既存の保存先（MongoDB）にあり、全インスタンスで共有される。GET と POST が別のインスタンスに届いても成り立つ（5.11）。
- **Concurrency strategy**: `takePendingConsent` は、見つけた待ち状態を、成否にかかわらずセッションから消す。同じ待ち状態は、1 回しか使えない。
- `csrfToken` は 256 ビットの乱数で、比較は `crypto.timingSafeEqual` で行う。
- セッションの値は、型ガードで形を確かめてから使う。型アサーションでは取り出さない。
- ログインすると、セッションは作り直される（passport の動作）。待ち状態は、ログインのあとの GET で作るので、影響を受けない。

### OAuth routes（セッションより後ろ）

#### AuthorizeRouter

| Field | Detail |
|-------|--------|
| Intent | `/oauth/authorize` の GET と POST を受ける |
| Requirements | 3.10, 4.1, 4.2, 4.3, 4.5, 4.6, 4.7, 4.14, 4.16, 4.17, 4.19, 8.1, 8.7, 9.3 |

**Responsibilities & Constraints**

- `server/routes/index.js` の、メンテナンスモードの判定（`app.use(unavailableWhenMaintenanceMode)`）より後ろに登録する。メンテナンス中は、既存のメンテナンスの画面になる（8.7）。グローバルの回数制限より後ろなので、利用者単位と IP 単位の既定の上限がかかる（9.3）。
- ミドルウェアの並びは、GET と POST で同じである: 動く状態の判定 → `loginRequiredStrictly` → ハンドラ。
  - **動く状態の判定**: `resource.isAvailable()` が偽なら、`next('route')` で素通しする（8.1）。
  - **`loginRequiredStrictly`**: ゲストの閲覧を許す wiki でも、ログインを求める（4.16）。未ログインの GET は、クエリつきの URL を `req.session.redirectTo` に入れて、ログイン画面へ 302 する（4.1）。未ログインの POST（同意画面を開いたままセッションが切れた場合）は、`fallback` で、エラー画面を 400 で返す。
- **`routes.md` の標準の並びとの、意図した違い**:
  - `accessTokenParser` を通さない。同意は、ブラウザのログインセッションでだけ行える。手動発行のアクセストークンや、リバースプロキシの Basic 認証の `Authorization` ヘッダーを、認証に使わない（4.19）。
  - `excludeReadOnlyUser` を通さない。閲覧専用の利用者も許可できる（4.17）。
  - `/_api` 配下でないので、`CertifyOrigin` がかからない。CSRF 対策は、下記のとおり自分で行う。
- **GET**: `evaluateAuthorizeRequest` の結果で分かれる。
  - `error_page`: エラー画面を 400 で描画する。戻り先へは戻さない（3.10）。
  - `redirect_error`: 戻り先へ 302 する。
  - `consent`: 待ち状態を保存し、同意画面を 200 で描画する。過去に同じクライアントを許可していても、必ず表示する（4.7）。
- **POST**: 本文は、待ち状態の ID、使い捨ての値、利用者の選択（`approve` / `deny`）の 3 つだけである。
  1. `Origin` ヘッダーがあるときは、サイト URL のオリジンと一致することを確かめる（`is-same-origin-post.ts`）。
  2. `takePendingConsent` で、待ち状態を取り出す。得られなければ、エラー画面を 400 で返し、何も作らない（4.14）。
  3. 許可なら、`approveConsent` で連携と認可コードを作り、Activity を記録して、戻り先へ 302 する（4.5）。
  4. 拒否なら、Activity を記録して、`access_denied` を付けた戻り先へ 302 する（4.6）。
- 画面の描画は、`nextApp.render(req, res, '/oauth-consent')` で行う。その前に、`req.oauthAuthorizeView` に表示する値を入れる。
- 応答に `Cache-Control: no-store` と `Referrer-Policy: no-referrer` を付ける。認可コードを含む URL が、`Referer` で外へ出ないようにする。
- ハンドラは、すべての経路で応答を返す。例外は、エラー画面の 500 にする。

**Contracts**: API [x]

```typescript
export const createOAuthAuthorizeRouter: (
  crowi: Crowi,
  resource: ProtectedResource,
) => Router;
```

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/oauth/authorize` | クエリ: `response_type`、`client_id`、`redirect_uri`、`code_challenge`、`code_challenge_method`、`state`、`scope`、`resource` | 同意画面（200）、または戻り先への 302 | 400（エラー画面）、429 |
| POST | `/oauth/authorize` | フォーム: `consent_id`、`consent_token`、`decision` | 戻り先への 302 | 400（エラー画面）、429 |

#### ConsentPage

同意画面とエラー画面を、1 つのページ（`pages/oauth-consent`）で出し分ける。ページは、`features/oauth-server/client/consent` の `OAuthAuthorizePage` を `dynamic` で読み込む。

```typescript
// features/oauth-server/interfaces/authorize-view.ts
export type OAuthConsentView = {
  readonly kind: 'consent';
  readonly consentId: string;
  readonly consentToken: string;
  readonly clientName: string;
  readonly clientIdHost: string;
  readonly redirectHost: string;
  readonly isLoopbackRedirect: boolean;
  readonly scopeDescriptionI18nKeys: readonly string[];
  readonly username: string;
};

export type OAuthAuthorizeErrorView = {
  readonly kind: 'error';
  readonly reason: AuthorizeErrorPageReason | 'consent_expired' | 'server_error';
};

export type OAuthAuthorizeView = OAuthConsentView | OAuthAuthorizeErrorView;
```

- 同意画面は、`<form method="post" action="/oauth/authorize">` と、2 つの送信ボタンで作る。JavaScript が動かなくても、許可と拒否ができる。
- 表示する内容: クライアントの名前、識別子のホスト名、戻り先のホスト名、許可する内容、許可を与えるアカウント（4.4）。クライアントの名前は、クライアントが自分で名乗ったものなので、識別子のホスト名を並べて表示する。戻り先がループバックのときは、利用者の端末で動くアプリへ許可を渡すことを、注意として表示する。
- ページの `getServerSideProps` は、`req.oauthAuthorizeView` を型ガードで確かめて、props にする。**無いとき（`/_next/data/…` や `/oauth-consent` への直接のアクセス）は、`notFound: true` を返す。** ページは、値を表示するだけで、検証も発行も行わない。POST が、待ち状態を自分で確かめるので、ページへ直接アクセスされても、何も起きない。
- ページのパスを `/oauth-consent` にして、`/oauth/` の下に置かない理由: `/oauth/` の下は、Express だけが受けるパスとして `is-next-page-route.ts` に登録する。その下に Next のページがあると、この一覧の前提（Express だけが受けるパスには、ページのファイルが無い）と食い違う。

#### LoginForm（変更）

- パスワードと LDAP のログインのあと、ログイン画面は `router.push(redirectTo)` で移る。戻り先が `/oauth/authorize?…` のとき、この遷移は Express のルートに届かない。
- `LoginForm.tsx` の 2 か所（ログイン、登録）の遷移を、次の関数に替える。

```typescript
// client/components/LoginForm/navigate-after-login.ts
// 戻り先が、`/` で始まる同一サイトのパスで、そのパス名が Express だけが受けるパスのときは、
// ページを読み込み直す。それ以外は、これまでどおり router.push を呼ぶ
export const navigateAfterLogin: (
  router: Pick<NextRouter, 'push'>,
  redirectTo: string | undefined,
) => Promise<boolean> | void;
```

```typescript
// utils/is-next-page-route.ts
// パス名が、Express だけが受けるパス（EXPRESS_EXCLUSIVE_PATH_PATTERNS）に一致するかどうか。
// クエリとハッシュを含まないパス名を渡す
export const isExpressExclusivePath: (pathname: string) => boolean;
```

- **読み込み直すのは、パス名が `EXPRESS_EXCLUSIVE_PATH_PATTERNS` に一致するときだけである。** この一覧に `/^\/oauth(\/.*)?$/` を足し、一覧だけで判定する `isExpressExclusivePath` を公開する。`navigateAfterLogin` は、戻り先からクエリ（`?` 以降）とハッシュ（`#` 以降）を落とし、パス名だけを渡す。
- **既存の `isNextPageRoute` は、判定に使わない。** この関数は、Markdown の中のリンクのためのもので、Express だけが受けるパスに加えて、リンク先として危険な形（`?`、`#`、`%` などを含む文字列）も「Next のページでない」と返す。ログイン後の戻り先は `req.originalUrl` に由来するので、クエリつきのパス、パーセントエンコードされた日本語のページのパス、`/me#password_settings` が、これに当たる。この関数で判定すると、通常のページへの遷移まで、読み込み直しに変わる。
- 戻り先が Next のページのときの動作は、記号を含むパスでも、変わらない（11.5）。Express だけが受ける戻り先（添付ファイルのダウンロードなど）は、これまで wiki の「ページが見つからない」画面になっていたが、正しく届くようになる。
- `isNextPageRoute` は、一覧に `/oauth` を足した分だけ、結果が変わる（`/oauth` の下のパスを「Next のページでない」と返す。Markdown の中の `/oauth/…` へのリンクが、読み込み直しになる）。それ以外の結果は変わらない。`isExpressExclusivePath` は、同じ一覧を読むだけである。
- 外部 IdP のログインは、サーバーが 302 で戻すので、変更は要らない（4.2）。

### Connected apps

#### ConnectedAppsApi

| Field | Detail |
|-------|--------|
| Intent | 利用者が、自分の連携を一覧し、失効する |
| Requirements | 7.1, 7.2, 7.3, 7.7, 7.10, 7.11, 7.12, 10.2 |

**Contracts**: API [x]

```typescript
// features/oauth-server/interfaces/connected-app.ts
export type IConnectedApp = {
  readonly id: string;
  readonly clientName: string;
  readonly clientIdHost: string;
  readonly redirectHost: string;
  readonly scopes: readonly string[];
  readonly grantedAt: string; // ISO 8601
  readonly lastUsedAt: string | null;
};

export type ConnectedAppsResponse = {
  readonly connectedApps: readonly IConnectedApp[];
};
```

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/_api/v3/connected-apps` | なし | `ConnectedAppsResponse` | 403（未ログイン） |
| DELETE | `/_api/v3/connected-apps/:id` | パス: 連携の ID | `{}` | 400（ID の形式）、403、404 |

- ミドルウェアの並び:
  - GET: `loginRequiredStrictly` → ハンドラ。
  - DELETE: `loginRequiredStrictly` → `addActivity` → 検証（ID が ObjectId の形式）→ `apiV3FormValidator` → ハンドラ。Activity は、`res.apiv3()` より前に emit する（`activity-recording` のルール）。
- **`routes.md` の標準の並びとの、意図した違い**:
  - `accessTokenParser` を通さない。ログインセッションだけで呼べる。手動発行のアクセストークンで、連携の一覧と失効はできない。既存の API 用のスコープに、新しい値を足さずに済む。
  - `excludeReadOnlyUser` を通さない。閲覧専用の利用者も、自分の連携を見て、失効できる（7.10）。
  - 動く状態の判定を通さない。MCP 連携が動かないあいだも使える（7.11）。
- DELETE は、`revokeGrant(id, { userId })` を呼ぶ。他の利用者の連携と、存在しない連携は、どちらも 404 で、同じ本文を返す（7.7）。
- 応答に、発行トークンの値もハッシュも含めない（7.12）。

#### ConnectedApps

- ユーザー設定の「API 設定」のタブ（`ApiSettings.tsx`）の、アクセストークンの節の下に置く。閲覧専用の利用者にも表示する（7.10）。
- 各行に、クライアントの名前、識別子のホスト名、戻り先のホスト名、許可した内容、許可した日時、最後に使われた日時、失効のボタンを表示する（7.2）。失効は、確認のモーダルを経る。
- 0 件のときは、連携中のアプリが無いことを表示する（7.9）。
- 「API 設定」のタブに置く理由: 手動発行のアクセストークンと並べて、自分のアカウントへの外部からのアクセスを 1 か所で管理できる。新しいタブを足す案は、MCP 連携を使わない wiki でも、全員のユーザー設定にタブが増えるので採らない。

### Activity

#### ActivityDefinitions / OAuthActivity

| Field | Detail |
|-------|--------|
| Intent | 連携の許可・拒否・失効と、発行トークンの発行・更新を、Activity として記録する |
| Requirements | 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.8, 10.9 |

| アクション | 記録する場面 | グループ |
|---|---|---|
| `OAUTH_GRANT_APPROVE` | 同意画面で許可した | Medium |
| `OAUTH_GRANT_REVOKE` | 利用者が、自分の連携を失効した | Medium |
| `OAUTH_GRANT_REVOKE_BY_REUSE_DETECTION` | 再利用の検知で、連携を失効した | Medium |
| `OAUTH_GRANT_DENY` | 同意画面で拒否した | なし（追加の設定で記録する） |
| `OAUTH_TOKEN_ISSUE` | 認可コードを引き換えた | なし |
| `OAUTH_TOKEN_REFRESH` | 発行トークンを更新した | なし |

- カテゴリ `Oauth` を足す。アクションは、名前の接頭辞（`OAUTH_`）でこのカテゴリに入る。監査ログの画面で、カテゴリと種類で絞り込める（10.9）。
- Medium に入れた 3 つは、監査ログが有効で、グループが Medium か Large のときに記録される（10.4）。グループに入れない 3 つは、管理者が追加の設定で指定したときだけ記録される（10.5）。監査ログの既定（無効）では、どれも記録されない（10.6）。
- **スナップショットに、項目を 2 つ足す**: `oauthClientName` と `oauthClientId`（10.1、10.2、10.3）。

```typescript
// interfaces/activity.ts
export type OauthGrantSnapshot = DefaultSnapshot & {
  readonly oauthClientName: string;
  readonly oauthClientId: string;
};

// features/oauth-server/server/services/oauth-activity.ts
export type OAuthActivityInput = {
  readonly action: OauthAction;
  readonly user: { readonly _id: string; readonly username: string };
  readonly client: { readonly clientId: string; readonly clientName: string };
  readonly ip: string | undefined;
  readonly endpoint: string;
};

export const recordOAuthActivity: (
  activityService: Pick<ActivityService, 'createActivity'>,
  input: OAuthActivityInput,
) => Promise<void>;
```

- 項目の追加は、`emoji`（コメントのリアクション）と `reviewChannel`（Change Proposal）が行った手順に従う: `schema.prisma` の `ActivitiesSnapshot`、`interfaces/activity.ts` の型と型ガード、`server/models/activity.ts` の 2 つの保存の経路と `PersistableSnapshotFields`。どれか 1 つを漏らすと、値が保存されずに黙って捨てられるので、保存して読み戻すテストで固定する。
- 監査ログの画面は、専用の表示を持たないスナップショットを、キーと値の一覧で表示する。項目を足すだけで、クライアントの名前と識別子が表示される。
- 連携を `targetModel` に足す案は採らない。失効は連携の行を削除するので、失効の Activity の参照先が、記録の時点で無くなる。
- 記録の経路:
  - 同意の許可・拒否（`/oauth/authorize` の POST）と、トークンの発行・更新、再利用の検知（`/oauth/token`）は、`recordOAuthActivity` で直接記録する。`addActivity` のミドルウェアは、apiv3 のルートのためのもので、ここでは使わない。ログインの記録と同じ形である。
  - 利用者による失効（apiv3 の DELETE）は、`addActivity` と `activityEvent.emit('update', id, { action, snapshot })` で記録する。スナップショットは、`recordOAuthActivity` と同じ組み立ての関数で作る。emit でスナップショットを渡す形は、Change Proposal のレビューの記録と同じである。
- `/oauth/token` で記録する Activity の利用者は、連携の持ち主である。`ip` は、リクエストの送信元である。
- `recordOAuthActivity` は、失敗しても例外を投げない（ログに残す）。Activity の記録の失敗で、発行や失効を止めない。
- 認可コードと発行トークンの値は、入力の型に無いので、記録されない（10.8）。

### MCP endpoint（`features/mcp-server` の変更）

#### OAuthTokenAuthenticator / OAuthChallengeResponse

| Field | Detail |
|-------|--------|
| Intent | `McpAuth` の 2 つの関数の、リリース時の中身 |
| Requirements | 2.1, 2.2, 2.3, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 8.6 |

```typescript
// routes/mcp/auth/oauth-token-authenticator.ts
export const authenticateByOAuthToken: McpAuthenticator;

// routes/mcp/auth/oauth-challenge-response.ts
export const respondOAuthChallenge: McpAuthFailureResponder;

// routes/mcp/auth/index.ts
export const mcpAuth: McpAuth = {
  authenticate: authenticateByOAuthToken,
  respondAuthFailure: respondOAuthChallenge,
};
```

**`authenticateByOAuthToken`**

1. `extractBearerToken(req.headers.authorization)` でトークンを得る。無ければ `missing_token`（2.2、2.8、2.9、2.10）。
2. `verifyAccessToken(token, { resource: mcpProtectedResource.getResourceUrl() })` を呼ぶ。無効なら `invalid_token`（2.3、2.4、2.5、2.12）。
3. `resolveRequiredScopes(req.body, MCP_TOOL_DECLARATIONS)` で、このリクエストに必要なスコープを得る。得たトークンのスコープが、それをすべて含むことを確かめる。含まなければ `insufficient_scope`（2.6）。ツールの呼び出しでないリクエスト（`initialize`、`tools/list` など）は、必要なスコープが無いので、有効なトークンであれば通る。
4. `{ authenticated: true, user, extra: { oauthGrantId } }` を返す（2.1）。

- スコープを、入口で一律に確かめない理由: 入口の条件は 1 つしか書けないので、必要なスコープの違うツールが増えると、どれかのツールに合わなくなる。ツールごとに確かめれば、ツールを足しても、この関数と入口は変わらない。
- `tools/list` は、トークンのスコープによらず、すべてのツールを返す（`remote-mcp-server-route` の Requirement 3.9 のまま）。使えないツールは、呼び出したときに 403 になる。
- 閲覧専用かどうかは判定しない（2.11、8.6）。
- 成功の結果の `extra` に入れるキーは、`oauthGrantId`（連携の ID、文字列）の 1 つである。この spec では、読む側は無い。書き込みを伴うツールを足す spec が、連携ごとの判定に使える。

**`respondOAuthChallenge`**

| 理由 | 状態 | `WWW-Authenticate` |
|---|---|---|
| `missing_token` | 401 | `Bearer resource_metadata="<URL>", scope="read:features:page"` |
| `invalid_token` | 401 | `Bearer error="invalid_token", resource_metadata="<URL>", scope="read:features:page"` |
| `insufficient_scope` | 403 | `Bearer error="insufficient_scope", scope="<呼び出されたツールが必要とするスコープ>", resource_metadata="<URL>"` |

- `<URL>` は、`buildProtectedResourceMetadataUrl(siteUrl)` が返す、`/.well-known/oauth-protected-resource/_api/v3/mcp` の URL である。
- 401 の `scope` は、`MCP_REQUIRED_SCOPES`（接続のときに求めるスコープ）を空白でつないだ値である。403 の `scope` は、`resolveRequiredScopes(req.body, MCP_TOOL_DECLARATIONS)` の結果を空白でつないだ値で、認証のときと同じ関数から得る。MCP クライアントは、この値を見て、利用者に追加の許可を求める（step-up）。メタデータの `scopes_supported` は、`MCP_ISSUABLE_SCOPES` から作る。
- 本文は、これまでと同じ固定の JSON-RPC エラーである（`respondJsonRpcError` の `unauthorized` と `forbidden`）。理由の詳細を含めない（2.7）。
- ヘッダーは、自分で組み立てる。SDK の `@modelcontextprotocol/express`（`requireBearerAuth`）と、`@modelcontextprotocol/server` の `bearerAuthChallengeResponse` は使わない。どちらも、認証の前に SDK を読み込むことになり、`remote-mcp-server-route` の「軽い層から SDK に届かない」約束と合わない。`requireBearerAuth` は、失敗のときに自分で応答を書いて終えるので、ルーターの IP 単位の計数とログも通らない（research.md の Decision「`@modelcontextprotocol/express` を使わない」）。形のずれは、テストの中で SDK の関数と突き合わせて防ぐ（Testing Strategy）。
- リダイレクトしない（2.9）。

#### ProtectedResourceMetadataRoute

| Field | Detail |
|-------|--------|
| Intent | MCP エンドポイントについてのメタデータを返す |
| Requirements | 1.1, 1.2, 1.3, 1.8, 9.4 |

```typescript
// server/services/protected-resource-metadata.ts
export type ProtectedResourceMetadata = {
  readonly resource: string;
  readonly authorization_servers: readonly [string];
  readonly scopes_supported: readonly string[];
  readonly bearer_methods_supported: readonly ['header'];
  readonly resource_name: string;
};

export const buildProtectedResourceMetadata: (siteUrl: string) => ProtectedResourceMetadata;
export const buildProtectedResourceMetadataUrl: (siteUrl: string) => string;

// server/routes/protected-resource-metadata/index.ts
export const factory: (crowi: Crowi) => Router;
```

- `GET /.well-known/oauth-protected-resource/_api/v3/mcp` と `GET /.well-known/oauth-protected-resource` の 2 つを、完全一致で受ける。どちらも同じ内容を返す（1.1）。claude.ai は、パスつきを先に、次にルートを確かめる。
- `resource` は、`buildMcpEndpointUrl(siteUrl)` である（1.2）。`authorization_servers` は、サイト URL の 1 件である（1.3）。claude.ai は、先頭の 1 件だけを使う。
- セッションより前にマウントする。動く状態の判定、IP 単位の回数の計数は、OAuthPreSessionRouter と同じ形である（1.8、9.4）。
- このメタデータをリソースサーバーの側（`features/mcp-server`）に置く理由: 内容（対象の URL、スコープ）は MCP エンドポイントのもので、認可サーバーは、対象ごとのメタデータを持たない。

### RateLimiterConfig（変更）

`features/rate-limiter/config/index.ts` の `defaultConfig` に、次を足す。

| パス | メソッド | `maxRequests` | `usersPerIpProspection` | 数え方 |
|---|---|---|---|---|
| `/oauth/token` | POST | 5 | 100 | IP 単位は、失敗したリクエストだけ。連携単位は、連携を特定できた更新のすべて |
| `/oauth/authorize` | ALL | 30 | 100 | すべて（グローバルの回数制限が数える） |
| `/.well-known/oauth-authorization-server` | GET | 60 | 100 | すべて |
| `/.well-known/oauth-protected-resource` | GET | 60 | 100 | すべて |
| `/.well-known/oauth-protected-resource/_api/v3/mcp` | GET | 60 | 100 | すべて |

- IP 単位の上限は、`maxRequests × usersPerIpProspection` である（1 分あたり、`/oauth/token` の失敗が 500 回、メタデータが 6,000 回）。`/oauth/token` の `maxRequests`（1 分あたり 5 回）は、連携単位の、更新の上限でもある（9.10）。claude.ai の利用者は、同じ送信元アドレスを共有するので、`usersPerIpProspection` を `/_api/v3/login` や MCP エンドポイントと同じ 100 にする。
- 運用者は、既存の `API_RATE_LIMIT_*` の env で変えられる（9.5）。計数は `RateLimiterMongo` で、全インスタンスの合計である（9.6）。
- `/oauth/authorize` は、グローバルの回数制限が、この設定で数える（利用者単位で 1 分あたり 30 回）。ログイン済みの利用者 1 人が起こせる、クライアントの文書の取得の回数を抑えるためである。確認の失敗はキャッシュしないので（3.11）、上限が無いと、1 人の利用者が、任意のホストへの取得を既定の上限（1 分あたり 500 回）まで起こせる。
- well-known のパスは、`features/mcp-server/interfaces/mcp-endpoint.ts`（MCP エンドポイントについてのメタデータの 2 本）と、`features/oauth-server/interfaces/paths.ts`（認可サーバーのメタデータ）の定数を読み込む。パスを 2 か所に書かない。

## Data Models

### Domain Model

- **連携（OAuthGrant）** が集約の根である。認可コードと発行トークンは、連携に属する。連携を削除すると、属するものはすべて無効になる。
- 不変の規則:
  - 連携のスコープ・クライアント・宛先・持ち主は、作ったあと変わらない。
  - 認可コードは、1 回だけ消費できる。
  - 発行トークンの組は、1 回だけ「入れ替えた側」になれる。
  - 連携の `expiresAt` は、その連携で最後に発行したリフレッシュトークンの期限である。

```mermaid
erDiagram
    USER ||--o{ OAUTH_GRANT : owns
    OAUTH_GRANT ||--o{ OAUTH_AUTHORIZATION_CODE : has
    OAUTH_GRANT ||--o{ OAUTH_TOKEN : has
```

### Physical Data Model

`prisma/schema.prisma` に足す。日時は `DateTime`、ID は ObjectId である。利用者への参照は、ID だけを持ち、Prisma の relation は宣言しない（`users` モデルに逆向きの項目を足さずに済む）。

```prisma
model oauthgrants {
  id          String    @id @default(auto()) @map("_id") @db.ObjectId
  v           Int?      @map("__v")
  userId      String    @map("user") @db.ObjectId
  clientId    String
  clientName  String
  redirectUri String
  resource    String
  scopes      String[]
  createdAt   DateTime
  activatedAt DateTime?
  lastUsedAt  DateTime?
  expiresAt   DateTime

  @@index([userId], map: "user_1")
  @@index([expiresAt], map: "expiresAt_1")
}

model oauthauthorizationcodes {
  id            String    @id @default(auto()) @map("_id") @db.ObjectId
  v             Int?      @map("__v")
  codeHash      String
  grantId       String    @map("grant") @db.ObjectId
  clientId      String
  redirectUri   String
  resource      String
  codeChallenge String
  expiresAt     DateTime
  consumedAt    DateTime?

  @@unique([codeHash], map: "codeHash_1")
  @@index([grantId], map: "grant_1")
  @@index([expiresAt], map: "expiresAt_1")
}

model oauthtokens {
  id                    String    @id @default(auto()) @map("_id") @db.ObjectId
  v                     Int?      @map("__v")
  grantId               String    @map("grant") @db.ObjectId
  accessTokenHash       String
  accessTokenExpiresAt  DateTime
  refreshTokenHash      String
  refreshTokenExpiresAt DateTime
  rotatedAt             DateTime?

  @@unique([accessTokenHash], map: "accessTokenHash_1")
  @@unique([refreshTokenHash], map: "refreshTokenHash_1")
  @@index([grantId], map: "grant_1")
  @@index([refreshTokenExpiresAt], map: "refreshTokenExpiresAt_1")
}
```

- **索引は、migration で作る。** `expiresAt_1`（2 つ）と `refreshTokenExpiresAt_1` は、`expireAfterSeconds: 0` の TTL の索引にする。Prisma は TTL を表せないので、`schema.prisma` には通常の索引として同じ名前で宣言し、コメントで TTL であることを書く（9.9）。
- **アクセストークンとリフレッシュトークンを、1 つの行に組で持つ。** 2 つは常に一緒に発行される。別の項目なので、MCP エンドポイントはアクセストークンの項目だけを、トークンの入口はリフレッシュトークンの項目だけを検索する。種別の取り違えが起きない（2.5）。
- **使用済みのリフレッシュトークンの行は、元の期限まで残す。** 再利用を検知するためである（6.4）。正常なクライアント（1 時間に 1 回の更新）では、1 つの連携につき、30 日で 720 行ほどになる。行の数の上限は、連携単位の、更新の回数制限で決まる（9.10。既定では、1 つの連携につき 1 分あたり 5 行まで）。
- **認可コードの行は、期限（5 分）で消える。** 5 分を過ぎた再利用は、存在しないコードとして扱う。
- 有効期間と猶予は、`services/lifetimes.ts` に定数で持つ。

| 定数 | 値 |
|---|---|
| `AUTHORIZATION_CODE_TTL_MS` | 5 分 |
| `ACCESS_TOKEN_TTL_MS` | 1 時間 |
| `REFRESH_TOKEN_TTL_MS` | 30 日 |
| `REFRESH_REUSE_GRACE_MS` | 10 秒 |
| `PENDING_CONSENT_TTL_MS` | 10 分 |
| `LAST_USED_UPDATE_INTERVAL_MS` | 5 分 |

**トークンの値**（`services/token-secret.ts`）

```typescript
// 256 ビットの乱数を、base64url（43 文字）で返す
export const generateSecret: () => string;
// SHA-256 の 16 進
export const hashSecret: (secret: string) => string;
```

- 認可コード、アクセストークン、リフレッシュトークンは、同じ関数で作る。保存するのは、ハッシュだけである（5.10）。値は、発行の応答で 1 回だけ返す。
- 値が 256 ビットの乱数なので、ハッシュにソルトは要らない。ハッシュの一意の索引で検索する。

### Data Contracts & Integration

- `ActivitiesSnapshot`（`schema.prisma`）に、`oauthClientName String?` と `oauthClientId String?` を足す。既存の行には影響しない。
- 同意の待ち状態は、セッションの `oauthPendingConsents` に持つ（PendingConsentStore）。

## Error Handling

### Error Strategy

失敗の種類ごとに、返す先と形が決まっている。

| 場面 | 返す先 | 形 |
|---|---|---|
| クライアントや戻り先が確かめられない | 利用者の画面 | エラー画面（400）。戻り先へは戻さない |
| サインインの求めの、そのほかの不備 | MCP クライアント | 戻り先への 302。`error`、`state`、`iss` |
| 同意の POST の不備（待ち状態が無い、値が違う） | 利用者の画面 | エラー画面（400）。接続をやり直すよう案内する |
| トークンの入口の失敗 | MCP クライアント | 400 と `{error, error_description}`。`Cache-Control: no-store` |
| MCP エンドポイントの認証の失敗 | MCP クライアント | 401 / 403 と `WWW-Authenticate`。本文は固定の JSON-RPC エラー |
| 回数の超過 | 呼び出し元 | 429 |
| メンテナンスモード | 呼び出し元 | `/oauth/token` は 503、`/oauth/authorize` はメンテナンスの画面 |
| 検証そのものの失敗（DB の障害） | 呼び出し元 | 500。401 や `invalid_grant` にしない |

- **DB の障害を、401 や `invalid_grant` にしない。** どちらも、MCP クライアントに再サインインを始めさせる合図である。障害のたびに、有効な連携を持つ利用者が、再サインインを求められる。
- エラー画面の文面は、理由ごとの i18n のキーで決まる。内部の情報（接続先のアドレス、例外の文面）を含めない。

### Monitoring

サーバーのログ（pino）に、次を残す。ロガーの名前は `growi:features:oauth-server:<ファイル名>` である。

| 場面 | レベル | 項目 |
|---|---|---|
| `/oauth/token` の拒否（9.7） | warn | `ip`、`reason`（`TokenFailureReason`、または入力の不備の種類）、`clientId` |
| 再利用の検知による連携の失効（9.8） | warn | `userId`、`clientId`、`ip`、`reason`（`code_reused` / `refresh_token_reused`） |
| クライアントの確認の失敗 | warn | `clientId`、`reason`（`ClientResolutionFailure`）、`userId` |
| 同意の POST の拒否 | warn | `userId`、`ip`、`reason` |
| 回数の超過 | warn | `ip`、`reason`（`ip_rate_limited`） |
| 連携単位の、更新の上限の超過（9.10） | warn | `userId`、`clientId`、`ip`、`reason`（`grant_rate_limited`） |
| 例外 | error | 例外 |

- ログに、認可コード、発行トークン、検証値（PKCE）、`Authorization` ヘッダー、同意の待ち状態の値を含めない。`clientId` は、検査を通った長さのものだけを記録する。
- MCP エンドポイントの認証の失敗のログ（2.14）は、既存のルーターが、`McpAuth` の返した理由をそのまま記録する。この spec は変えない。

## Testing Strategy

`essential-test-design` と `essential-test-patterns` に従う。観測できる約束（応答、保存された状態）を確かめ、内部の呼び出しは確かめない。

### Unit Tests

- `validateClientIdUrl`: `http`、パスなし、フラグメント、ユーザー情報、`..` の区間、ポートの指定、長すぎる URL を拒否する（3.3）。
- `parseClientMetadata`: 識別子の不一致、`redirect_uris` の欠落、`token_endpoint_auth_method` が `none` 以外、`client_secret` を持つ文書を拒否する。claude.ai と Claude Code の実際の文書を受け付ける（3.6、3.7）。
- `isAllowedRedirectUri`: `https` と、`http` のループバック（`localhost`、`127.0.0.1`、`[::1]`。ポートつきを含む）を許す。ループバックでないホストへの `http`、独自のスキーム、フラグメントつき、ユーザー情報つき、URL でない文字列を拒否する（3.13）。
- `matchRedirectUri`: 完全一致。`http://localhost/callback` の登録に `http://localhost:3118/callback` が一致する。`127.0.0.1` も同じ。`https` のホストではポートの違いを許さない。パスの違いを許さない（3.8、3.9）。
- `pkce`: RFC 7636 の付録の値で照合が通る。形式が不正な検証値を拒否する（5.5）。
- `buildAuthorizationServerMetadata` / `buildProtectedResourceMetadata`: claude.ai が CIMD を選ぶための 2 つの値、`registration_endpoint` が無いこと、`resource` が `buildMcpEndpointUrl` と一致すること（1.2、1.3、1.5、1.6、1.7）。
- `evaluateAuthorizeRequest`: 各分岐（エラー画面 / 戻り先へのエラー / 同意）と、スコープと `resource` の既定値（4.8〜4.13、8.8）。許されない形の戻り先は、クライアントの文書を取得せずに、エラー画面になること。文書に、許されない形の戻り先が混ざっていても、許される形の戻り先でのサインインは通ること（3.13）。`ProtectedResource` は、テスト用の小さな定義を渡す。
- `buildAuthorizationResponseUrl`: `state` と `iss` が付く。戻り先が元から持つクエリを保つ。
- `PendingConsentStore`: 1 回しか取り出せない。利用者が違う、値が違う、期限切れは `null`。6 件目で最古が消える（4.14）。
- `navigateAfterLogin`: `/oauth/authorize?…` は読み込み直し。次の戻り先は `router.push` のままであること: 英数字だけのページのパス、パーセントエンコードされた日本語のページのパス、クエリつきのページのパス、`/me#password_settings`。外部の URL は、読み込み直さない（11.5）。
- `isExpressExclusivePath`: 一覧の各パスと `/oauth/authorize` に一致し、記号を含む通常のページのパスに一致しないこと。`isNextPageRoute` の既存のテストが、そのまま通ること。
- `respondOAuthChallenge`: 理由ごとの状態とヘッダー（2.2、2.3、2.6）。403 の `scope` が、呼び出されたツールの `requiredScopes` であること。
- `resolveRequiredScopes`: 宣言にあるツールの `tools/call` は、そのツールの `requiredScopes`。`initialize`、`tools/list`、宣言に無いツール、配列の本文、形の崩れた本文は、空の配列（2.1、2.6）。
- スコープの一覧の整合: どのツールの `requiredScopes` も、`MCP_REQUIRED_SCOPES` も、`MCP_ISSUABLE_SCOPES` に含まれること。
- SDK との突き合わせ: `buildProtectedResourceMetadataUrl` の結果が、SDK の `getOAuthProtectedResourceMetadataUrl` と一致する。`buildProtectedResourceMetadata` の `resource`・`authorization_servers`・`scopes_supported` が、SDK の `buildOAuthProtectedResourceMetadata` と一致する。テストだけが SDK を読み込む。

### Integration Tests（MongoDB を使う）

- **TokenService**（`token-service.integ.ts`）:
  - 引き換えの成功と、保存されるのがハッシュだけであること（5.1、5.2、5.10）。
  - 引き換えの失敗の各理由。検証値の不一致では、認可コードが使用済みにならないこと（5.4、5.5、5.6）。
  - 同じ認可コードの 2 回目で、連携が削除されること。同時に 2 回送って、成功が 1 回だけであること（5.7、4.18）。
  - 更新の成功、連携の期限の延長、スコープが変わらないこと（6.1、6.2、6.7、6.9）。
  - 更新で、連携の記録と違う `resource` を送ると失敗し、リフレッシュトークンが使用済みにならないこと。`resource` を送らない更新が通ること。
  - 使用済みのリフレッシュトークンを、猶予のうちに送ると新しい組が返り、猶予のあとに送ると連携が削除されること。時刻は、偽の時計で進める（6.4、6.5）。
  - 1 つの連携の更新を、上限を超えて続けると `rate_limited` になり、連携と、それまでの発行トークンが残ること。猶予のうちの再送も、同じ枠で数えられること。別の連携の更新は、通ること（9.10）。上限は、テスト用の env で小さくする。
  - 同時に 2 つの更新を送って、両方が成功し、連携が残ること（6.5）。
  - `verifyAccessToken`: 期限切れ、失効済み、宛先の違い、無効化された利用者、リフレッシュトークンをアクセストークンとして送った場合が、無効になること。閲覧専用の利用者が有効であること（2.1、2.5、2.11、2.12、7.4、8.4）。
- **トークンの入口**（`token-endpoint.integ.ts`）: フォーム以外の拒否、配列やオブジェクトのパラメータの拒否、`unsupported_grant_type`、`Cache-Control`、失敗だけが IP 単位の枠を減らすこと、連携単位の上限が 429 と `Retry-After` になり、IP 単位の枠を減らさないこと、動かない状態で素通しすること、メンテナンスモードの 503（5.3、5.8、8.1、8.7、9.1、9.2）。
- **`/oauth/authorize`**（`authorize.integ.ts`）: 未ログインの 302 と `redirectTo`、ゲストの閲覧を許す wiki でもログインを求めること、同意の許可で連携と認可コードができること、拒否で何もできないこと、待ち状態なしの POST・他のオリジンからの POST・別の利用者のセッションからの POST で何もできないこと、`Authorization: Basic` ヘッダーつきでも完了すること、閲覧専用の利用者が許可できること、`X-Frame-Options` が付くこと（4.1、4.5、4.6、4.14、4.15、4.16、4.17、4.19）。クライアントの文書の取得は、差し替える。
- **連携の一覧と失効**（`connected-apps.integ.ts`）: 自分の連携だけが返ること、他の利用者の連携の削除が 404 であること、失効のあとにアクセストークンが無効になること、閲覧専用の利用者と、動かない状態で使えること、Activity が利用者つきで保存されること（7.1、7.3、7.7、7.10、7.11、10.2）。
- **MCP のルーター**（既存の `index.exclusive.integ.ts` を直す）: 発行トークンで通ること、手動発行のアクセストークンが 401 になること、理由ごとの応答、セッションの Cookie を返さないこと（2.1、2.4、11.6）。
- **Activity のスナップショット**（既存の `activity-create-by-parameters.integ.ts` などに足す）: 項目 2 つが、2 つの保存の経路で保存され、読み戻せること（10.1）。
- **migration**: 索引の名前と、TTL と一意の設定。`down` で消えること。

### Guard / Drift Specs

- `no-eager-oauth-imports.spec.ts`: 起動時の入口（`BOOT_ENTRYPOINTS`）と、`features/oauth-server/server/index.ts` から、`request-filtering-agent` に静的に届かないこと。既存の `static-import-graph` を使う（11.7）。
- `features/oauth-server` から `features/mcp-server` に届かないこと（依存の向き）。
- `interfaces/activity.spec.ts`: 6 つのアクションのグループと、カテゴリへの所属（10.4、10.5、10.9）。

### E2E（実機での確認）

自動のテストでは確かめられないので、開発環境を ngrok で公開して、手で確かめる。

1. claude.ai のカスタムコネクタを、既定の設定（今すぐサインイン + CIMD）で追加し、ログイン済み・未ログインの両方で、接続が完了する。
2. パスワードのログインと、外部 IdP のログインの両方で、ログインのあとに同意画面へ戻る（4.2）。
3. Claude Code から接続し、ループバックの戻り先で完了する。
4. GROWI で連携を失効したあと、claude.ai からの呼び出しが 401 になり、再度のサインインを求められる。
5. アクセストークンの期限を短くした状態で、更新が行われる。

## Security Considerations

`security.md` により、実装のあとにセキュリティレビュー（`/security-review`）を行う。この spec に固有の判断は、次のとおりである。

- **外向きの取得（SSRF）**: 取得を起こせるのは、ログイン済みの利用者だけである。接続先は、名前解決の結果を検査し、検査したアドレスに固定する。リダイレクトを追わず、443 番だけを許す。応答の内容を、画面やエラーに出さない。
- **同意の偽造（CSRF、クリックジャッキング）**: 同意の POST は、セッションに結び付いた使い捨ての値と、`Origin` の検査で守る。画面は、他のサイトに埋め込めない（既存の `X-Frame-Options`）。同意画面を省略する経路は無い。
- **戻り先の形**: 戻り先は、`https` か、ループバックへの `http` に限る。クライアントの文書は、クライアントが自分で書くので、登録との一致だけでは、平文の HTTP や独自のスキームの戻り先を防げない。
- **クライアントのなりすまし**: クライアントは秘密を持たない。守りは、戻り先の完全一致と、PKCE と、毎回の同意である。ループバックの戻り先では、同じ端末の別のアプリが、Claude Code を名乗れる。同意画面で、戻り先がループバックであることを表示する。
- **トークンの保存と漏えい**: 保存するのはハッシュだけである。値を、ログ・Activity・画面・エラーに出さない。認可コードを含む URL が `Referer` で出ないよう、`Referrer-Policy: no-referrer` を付ける。
- **入力の形**: フォームとクエリのパラメータは、文字列であることを確かめてから使う。検索の条件に、オブジェクトを渡さない。
- **発行トークンの行の増加**: 成功する更新は、連携単位で数える。接続できるクライアントを限定しないので、ログインできる利用者は、自分で用意したクライアントで、有効なリフレッシュトークンを得られる。数えなければ、更新と、猶予のうちの再送を繰り返して、`oauthtokens` を際限なく増やせる。
- **発行トークンの宛先**: 連携が宛先を記録し、MCP エンドポイントが、自分宛てであることを確かめる。発行トークンは、別のコレクションにあり、既存の API の認証では参照されない。
- **猶予のうちの再送**: 入れ替えから 10 秒のあいだは、使用済みのリフレッシュトークンで、新しい組を受け取れる。盗んだ者が、この 10 秒のうちに使うと、検知されずに組を得る。要件 6.5（確認済み）による、受け入れた危険である。
- **オープンリダイレクト**: 戻り先は、クライアントの文書に登録されたものだけである。ログイン後の読み込み直しは、`/` で始まる同一サイトのパスに限る。

## Performance & Scalability

- **MCP のリクエスト 1 回あたりの追加の読み取りは、3 回である**（発行トークン、連携、利用者）。どれも、一意の索引か、主キーでの検索である。`lastUsedAt` の書き込みは、1 つの連携につき 5 分に 1 回までである。
- 発行トークンを、プロセス内にキャッシュしない。失効と利用者の無効化を、どのインスタンスでも直ちに効かせるためである（7.6、8.4）。
- クライアントの文書の取得は、キャッシュがあるあいだは起きない。取得は 5 秒で打ち切る。
- claude.ai は、メタデータとトークンの発行の応答を 10 秒、更新の応答を 30 秒まで待つ。どの入口も、DB の読み書きが数回だけで、この範囲に収まる。

## Migration Strategy

- データの移行は無い。新しいコレクション 3 つと、その索引を足すだけである。
- 索引は、migration で作る。`pnpm migrate` は起動の前に走るので、アプリが動く時点で、一意と TTL の索引がある。
- `remote-mcp-server-route` と合わせて、統合ブランチ `feat/remote-mcp-server` から master へ入れる。暫定の認証は、この spec の実装で削除するので、手動発行のアクセストークンで MCP エンドポイントを使える状態は、リリースされない。
- 開発や検証のために手動発行のアクセストークンで接続していた MCP クライアントは、この spec の実装のあと、接続をやり直す必要がある。

## Open Questions / Risks

| # | 論点 | 扱い |
|---|---|---|
| 1 | MCP 連携を無効にしているあいだ、`/oauth/token` は存在しないパスの応答（404）を返す。claude.ai が、更新の 404 を受けたとき、連携を保つか、再サインインを求めるかは、公開された記載が無い。保たない場合、要件 8.3（有効に戻すと、再サインインなしで使える）は、GROWI の側では成り立つが、claude.ai の側で再サインインになる | 実機で確かめる。再サインインになる場合は、要件 8.3 の文言に、MCP クライアントの動作によることを書き足す |
| 2 | `request-filtering-agent` の、エージェントの作り方と、既定で拒否する範囲 | 実装の最初に、型定義とソースで確かめる。足りなければ、`node:net` の `BlockList` と、検査つきの `lookup` で自前に替える。`fetch-client-metadata-document.ts` の中だけの変更で済む |
| 3 | 利用者の登録（招待や自己登録）を経てログインした場合、既存の作りでは、登録のあとの戻り先が失われる。同意画面へは戻らず、wiki のトップへ移る | この spec では直さない。利用者は、MCP クライアントから接続をやり直す。登録の流れの変更は、範囲を超える |
| 4 | ログイン画面を開いたまま、ほかのページ（検索、タグ、ゴミ箱）へ移ってからログインすると、戻り先が、そのページの直前のページで上書きされる | 既存の動作である。同意画面へ戻らなかった場合、利用者は接続をやり直す |
| 5 | claude.ai が `Origin` ヘッダーを送るかどうかは、`/oauth/token` と well-known では確かめていない。MCP エンドポイントでは、送らないことを確認済みである | セッションより前のルーターは、`Origin` を検査しない。ログインセッションを使わず、応答が公開の情報か、トークンを持つ者への応答だけだからである |
