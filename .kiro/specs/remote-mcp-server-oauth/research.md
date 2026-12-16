# remote-mcp-server-oauth Research

umbrella の調査結果（claude.ai の動作、MCP の認可仕様、先行事例、ライブラリ）は [../remote-mcp-server/research.md](../remote-mcp-server/research.md) にある。ここには、この spec の調査と決定を書く。

根拠の種類は、umbrella の research.md と同じである: **[src]** はコードやパッケージのソースを読んで確認、**[doc]** は公式ページで確認、**[3p]** は第三者の報告、**[未確認]** は確認できなかったもの。パスは、断りが無い限り `apps/app/src` からの相対。

## Summary

- **Feature**: `remote-mcp-server-oauth`
- **Discovery Scope**: Complex Integration（既存のログイン、MCP エンドポイント、Activity、回数制限に重なる、新しい認証の機能）
- **Key Findings**:
  - パスワードと LDAP のログインのあと、ログイン画面は Next のクライアント側の遷移で戻り先へ移る。`/oauth/authorize` は Express のルートなので、この遷移では届かない。ログイン画面の遷移を直す必要がある。
  - Next のページは、`/_next/data/…` から、Express のミドルウェアを通らずに届く。同意画面のページに、検証や発行を持たせられない。
  - 候補だった OAuth のライブラリは、この spec が要る部分のほとんどを持たない。自前で書く。
  - Node 24 の `fetch` は、接続先を固定する手段を公開していない。SSRF を防ぐ取得は、`node:https` と、接続先を検査するエージェントで作る。
  - Activity のスナップショットへの項目の追加は、ほかの feature が 2 回行っている。同じ手順に従える。

## Research Log

### ログイン後に `/oauth/authorize` へ戻れるか

- **Context**: ギャップ分析の R1 と R2。
- **Sources Consulted**: `client/components/LoginForm/LoginForm.tsx:108-115,330-334`、`server/routes/login-success-response.ts:24-35`、`server/routes/login-passport.js`、`server/routes/index.js:96,434-435`、`pages/utils/nextjs-routing-utils.ts:28-50`、`utils/is-next-page-route.ts`、`pages/login/index.page.tsx:125-141`、`packages/core/src/utils/page-path-utils/index.ts`
- **Findings**:
  - パスワードと LDAP のログインは、サーバーが JSON で `redirectTo` を返し、クライアントが `router.push(redirectTo)` する。サーバー側で `safeRedirect` を通さない。[src]
  - `router.push('/oauth/authorize?…')` は、Next の `[[...path]]` のページに一致し、`/_next/data/…/oauth/authorize.json` を取りに行く。`/_next/*` は Next へ直接渡されるので、Express の `/oauth/authorize` には届かない。パスは wiki のページとして扱われ、「ページが見つからない」画面になる。[src]（Next のルーターの動作は、コードからの推定）
  - 外部 IdP（Google、GitHub、OIDC、SAML）のコールバックは、`res.safeRedirect` で 302 する。クエリは保たれる。[src]
  - `utils/is-next-page-route.ts` に、Express だけが受けるパスの一覧（`EXPRESS_EXCLUSIVE_PATH_PATTERNS`）がある。今は、Markdown の中のリンク（`NextLink`）だけが使っている。公開されている `isNextPageRoute` は、この一覧に加えて、`?`、`#`、`%` などを含む文字列も「Next のページでない」と返す。[src]
  - ログインページの Referer による上書きは、Referer のパスが、`/` と 24 桁の 16 進（パーマリンク）、`/user`、`/user/…` のどれかのときだけ起きる。claude.ai から来たときの Referer は、ブラウザの既定の方針ではオリジンだけ（パスは `/`）なので、上書きされない。`/oauth/authorize` も一致しない。[src]
  - ログイン画面を開いたまま、検索・タグ・ゴミ箱のページへ移ると、それらのページの `getServerSideProps` が、同じ仕組みで `redirectTo` を上書きしうる。[src]
  - 利用者の登録（`registerSuccessHandler`）は、`req.login` のあとで `req.session.redirectTo` を読む。`req.login` はセッションを作り直すので、戻り先は失われている可能性が高い。[src]（推定）
  - Passkey のログインは、コードに無い。[src]
- **Implications**: ログイン画面の遷移を、戻り先が Next のページでないときは、ページの読み込み直しにする（Decision「ログイン後の遷移を、戻り先の種類で分ける」）。登録の流れと、ログイン前に別のページへ移った場合は、直さない（design.md の Open Questions 3 と 4）。

### 同意画面を Next のページにできるか

- **Context**: 同意画面の作り方。
- **Sources Consulted**: `server/routes/forgot-password.ts`、`server/routes/user-activation.ts`、`pages/forgot-password/index.page.tsx`、`pages/user-activation/index.page.tsx`、`server/routes/next.ts`、メモリ「SSR realm config singleton」
- **Findings**:
  - Express から `nextApp.render(req, res, '/page')` で描画するページは、`/_next/data/…` からも、ページのパスへの直接のアクセスからも届く。その経路は、Express のミドルウェアを通らない。[src]
  - `/user-activation` のページは、Express が `req` に置いた値が無いとき、空の値で描画する。自分を守っているページは無い（`notFound` を返すページは無い）。[src]
  - `getServerSideProps` から読み込むサーバー側のモジュールは、Express 側とは別の実体になる。設定の読み込み済みのシングルトンや、Prisma のクライアントを、直接は使えない。[src]（過去の作業で確認済み）
  - テンプレートエンジンは設定されていない。Next を使わずに HTML のページを返している前例は無い。[src]
- **Implications**: 検証と発行は、Express のルートで行う。ページには、表示する値だけを `req` で渡す。値が無いとき、ページは `notFound` を返す。POST は、ページを信用せず、待ち状態を自分で確かめる。

### `@node-oauth/oauth2-server` 5.3.1 は使えるか

- **Context**: ギャップ分析の R4。
- **Sources Consulted**: パッケージの `lib/` と `index.d.ts`（npm pack で取得して読んだ。実行はしていない）
- **Findings**:
  - CommonJS、型定義あり、MIT、依存 3 つ。[src]
  - PKCE: `requirePKCE` で必須にでき、`plain` は既定で無効。**認可コードを、PKCE の検証より前に失効する**（`authorization-code-grant-type` の 68〜72 行）。[src]
  - 戻り先: `model.validateRedirectUri` で差し替えられる。[src]
  - 認可コードに、決まった項目以外（`resource`）を持たせられない。リダイレクトに `iss` を足せない。トークンの入口のパラメータは、モデルに渡らない。[src]
  - リフレッシュトークン: 入れ替えはできる。再利用の検知、猶予、連携ごとの失効は無い。[src]
  - トークンの入口のエラー応答に `Cache-Control: no-store` を付けない。[src]
  - 401 の `WWW-Authenticate` に `resource_metadata` と `scope` を付けられない。[src]
- **Implications**: ライブラリが受け持てるのは、パラメータの検証とエラーの形だけである。残りは、ライブラリの外側に書くことになる。自前で書く（Decision「OAuth のライブラリを使わない」）。

### `@modelcontextprotocol/express` と、SDK の Bearer 認証の部品は使えるか

- **Context**: 設計のレビューで、MCP の公式の SDK の Express 用のパッケージを使うかどうかを問われた。設計の調査では、調べていなかった。
- **Sources Consulted**: `@modelcontextprotocol/express` 2.0.2 の README・型定義・ソース（npm pack で取得して読んだ。実行はしていない）、導入済みの `@modelcontextprotocol/server` 2.4.0 の型定義とソース
- **Findings**:
  - `@modelcontextprotocol/express` 2.0.2 は、Apache-2.0、依存は `cors`、peer は `express` と `@modelcontextprotocol/server` `^2.3.0`。導入済みの版と合う。[src]
  - 公開するのは、リソースサーバーの側の部品だけである: `requireBearerAuth`（Bearer トークンを検証するミドルウェア）、`mcpAuthMetadataRouter`（メタデータを返すルーター）、Host と Origin の検査、`createMcpExpressApp`。**認可サーバー（authorize、token、同意、CIMD）は含まない。** [src]
  - 中身は、`@modelcontextprotocol/server` が公開する関数の薄い包みである: `verifyBearerToken`、`bearerAuthChallengeResponse`、`buildOAuthProtectedResourceMetadata`、`getOAuthProtectedResourceMetadataUrl`、`oauthMetadataResponse`。これらは、導入済みの 2.4.0 にすでにある。[src]
  - `requireBearerAuth` は、失敗のときに自分で応答を書いて終える。本文は OAuth のエラーの JSON（`error`、`error_description`）である。[src]
  - 応答のヘッダーは、`Bearer error="…", error_description="…", scope="…", resource_metadata="…"` の形である。トークンが無いリクエストにも、`error="invalid_token"` を付ける。宛先が違うトークンには、その旨の文面を付ける。[src]
  - `mcpAuthMetadataRouter` は、メタデータを、ルーターを作る時点で 1 回組み立てる。MCP エンドポイントについてのメタデータは、パスつきの URL だけで返し、ルートの URL では返さない。発行元が https でないと、例外を投げる（環境変数で外せる）。応答に、制限なしの CORS のヘッダーを付ける。[src]
- **Implications**: 使わない（Decision「`@modelcontextprotocol/express` を使わない」）。

### 仕様が認可サーバーとリソースサーバーに求めること

- **Context**: メタデータ、応答、検証の内容を決める。
- **Sources Consulted**: MCP の認可仕様（2026-07-28）、`draft-ietf-oauth-client-id-metadata-document-03`、RFC 9728、RFC 8414、RFC 6750、RFC 8707、RFC 9207、RFC 8252、`draft-ietf-oauth-v2-1-18`、Anthropic のコネクタの文書（claude.com/docs/connectors）
- **Findings**:
  - リソースサーバー: 401 に `resource_metadata` を付ける。`scope` を付けることが推奨。無効なトークンは 401、スコープ不足は 403 と `insufficient_scope`。トークンが自分宛てであることの検証が必須。[doc]
  - RFC 6750: トークンが無いリクエストへの 401 には、エラーの値を付けないことが推奨。[doc]
  - 認可サーバーのメタデータ: `code_challenge_methods_supported` が無いと、クライアントは先へ進まない。`grant_types_supported` と `token_endpoint_auth_methods_supported` は、省くと既定値（`implicit`、`client_secret_basic`）と見なされるので、明示する。[doc]
  - CIMD: 識別子は https、パスあり、フラグメント・ユーザー情報・`.` の区間なし。文書の `client_id` は、URL と文字列で一致。リダイレクトを追わない。200 だけ。大きさの上限は 5 KB が目安。エラーと不正な文書はキャッシュしない。特殊用途のアドレスに解決される URL は取得しない。認証の方式は `none` か鍵によるものだけで、省かれていれば `none`。同意画面に、識別子のホスト名を表示することが推奨。[doc]（節の番号は未確認）
  - OAuth 2.1: 認可コードは 1 回だけ。再利用は拒否し、そのコードから発行したトークンを失効することが推奨。公開クライアントのリフレッシュトークンは、入れ替えが必須で、無効にしたものが使われたら、連携を失効する。猶予は、仕様に無い（実装の判断）。クライアントや戻り先が不正なら、戻り先へ戻さない。それ以外のエラーは、`state` と `iss` を付けて戻す。トークンの応答に `Cache-Control: no-store` が必須。[doc]
  - RFC 8252: ループバックの IP アドレスは、どのポートも許す。[doc]
  - CORS: どの仕様にも記載が無い。claude.ai のサーバー側のコネクタは、CORS を必要としない。ブラウザで動く Office アドインは、必要とする。[doc]
  - claude.ai の動作:
    - スコープは、401 の `scope`、無ければ `scopes_supported` から取る。認可サーバーの `scopes_supported` に `offline_access` があれば、足す。[doc]
    - `resource` を、authorize と token の両方に必ず送る。[doc]
    - CIMD は、`client_id_metadata_document_supported: true` と、`token_endpoint_auth_methods_supported` の `"none"` の両方があるときだけ選ぶ。[doc]
    - リフレッシュトークンが使えないときは、`invalid_grant` を期待する。[doc]
    - トークンの入口の 404 や 5xx を受けたときの動作は、記載が無い。[未確認]
  - 実際の文書（2026-12-14 に取得）:
    - `https://claude.ai/oauth/mcp-oauth-client-metadata`: `client_name` は `Claude`、`redirect_uris` は `https://claude.ai/api/mcp/auth_callback`、`grant_types` に `urn:ietf:params:oauth:grant-type:jwt-bearer` を含む、`token_endpoint_auth_method` は `none`。`Cache-Control: public, max-age=300`。[doc]
    - `https://claude.ai/oauth/claude-code-client-metadata`: `client_name` は `Claude Code`、`redirect_uris` は `http://localhost/callback` と `http://127.0.0.1/callback`（ポートなし）。[doc]
- **Implications**: design.md のメタデータ、`respondOAuthChallenge`、`parseClientMetadata`、`matchRedirectUri` の内容は、ここから決めた。`grant_types` は、対応していない値が混ざっていても拒否しない。`offline_access` は、`scopes_supported` に入れない。

### SSRF を防ぐ取得を、Node 24 でどう作るか

- **Context**: ギャップ分析の R3。
- **Sources Consulted**: Node 24.22.0 での確認、`request-filtering-agent` 3.3.1 のソース、npm の情報
- **Findings**:
  - Node 24 の `fetch` は、組み込みの undici で動くが、`Agent` や `Dispatcher` を公開していない（`node:undici` は無い）。接続の処理を差し替えるには、npm の `undici` を足す必要がある。[src]
  - `node:https` の `lookup` を差し替えると、名前解決の結果を検査し、検査したアドレスにだけ接続できる。Node 24 では、`lookup` は配列を返す形で呼ばれる。ホストが IP アドレスのときは `lookup` が呼ばれないので、別に検査が要る。[src]
  - `request-filtering-agent` 3.3.1（MIT、ESM、依存は `ipaddr.js`、2026-11 更新、週 46 万ダウンロード）は、この処理を持つ HTTPS のエージェントである。公開のアドレス（グローバルなユニキャスト）だけを許す方式で、IP アドレスのホストも検査する。[src]
  - 特殊用途のアドレスの範囲を自分で列挙する方法もある。範囲の一覧は、今回は公式の登録簿で確かめていない。[未確認]
- **Implications**: `request-filtering-agent` を使う（Decision「接続先の検査は、既存のライブラリを使う」）。

### 猶予のうちの再送に、何を返すか

- **Context**: ギャップ分析の 3.8。要件 6.5。
- **Sources Consulted**: Outline の `server/utils/oauth/OAuthInterface.ts`
- **Findings**:
  - Outline は、入れ替えから 10 秒以内の再送を、連携を失効しない `invalid_grant` にする。新しい組は返さない。10 秒を過ぎた再送は、連携を失効する。[src]
  - Outline の入れ替えは、ハッシュを条件にした削除の件数で、1 つの勝者を決める。[src]
- **Implications**: Outline の扱いでは、応答を受け取り損ねて再送したクライアントは、`invalid_grant` を受けて、再サインインになる。要件 6.5 は、発行トークンを返すことを求めているので、Outline とは違う扱いにする（Decision「猶予のうちの再送には、新しい組を発行する」）。

### Activity にクライアントの情報を残す方法

- **Context**: ギャップ分析の R6。要件 10.1〜10.3。
- **Sources Consulted**: `.kiro/specs/activity-log/design.md`、`.kiro/specs/activity-log-snapshot/design.md`、`interfaces/activity.ts`、`server/models/activity.ts`、`prisma/schema.prisma`、コミット 93417dd94a と e115b959db、`client/components/Admin/AuditLog/`
- **Findings**:
  - スナップショットの型と中身は、`activity-log-snapshot` spec の持ち物である。`ISnapshot` の形の変更と、`ActivitiesSnapshot` の項目の変更は、同 spec の再確認の条件に挙がっている。[src]
  - 項目の追加の前例が 2 つある: `emoji`（コメントのリアクション）と `reviewChannel`（Change Proposal）。どちらも、`schema.prisma`、`interfaces/activity.ts`、`server/models/activity.ts` の 2 つの保存の経路、テスト、5 言語の文言を変えている。[src]
  - `server/models/activity.ts` に、「`ISnapshot` に種類を足したら、ここにも足すこと。足さないと、項目が保存時に黙って捨てられる」というコメントがある。[src]
  - 監査ログの画面は、`target` を表示しない。専用の表示を持たないスナップショットは、キーと値の一覧で表示する。[src]
  - `createActivity` は、`user` が無くても、`ip` と `endpoint` が無くても記録できる。[src]
  - カテゴリは、アクションの名前の接頭辞で決まる。カテゴリを足すには、`interfaces/activity.ts`、`SelectActionDropdown.tsx`、5 言語の `admin.json` を変える。[src]
- **Implications**: スナップショットに項目を 2 つ足す。前例と同じ手順なので、amend spec は作らず、`activity-log-snapshot` の design.md の種類の一覧を直す。

### 利用者の削除と無効化

- **Context**: ギャップ分析の 3.10。要件 8.4 と 8.5。
- **Sources Consulted**: `server/routes/apiv3/users.js:952-1059`、`server/models/user/index.js`
- **Findings**:
  - 利用者の行は、実行時には削除されない。削除は、状態を DELETED にし、名前とメールアドレスを書き換えるだけである。[src]
  - 無効化と削除の経路は、管理の API の 2 つだけである。一括の操作や、自分での削除は無い。[src]
  - 削除のルートは、外部アカウントの削除を、ルートの中に直接書いている。[src]
- **Implications**: 無効化は、検証のたびに利用者の状態を確かめることで満たす（連携は消さない。利用者の判断による）。削除は、削除のルートに、連携を失効する 1 行を足す。

### サイト URL がパスを含む場合

- **Context**: ギャップ分析の R5。
- **Sources Consulted**: `next.config.ts`、`client/util/apiv3-client.ts:9`、`server/middlewares/safe-redirect/target.ts`、`server/service/passport.ts`
- **Findings**: Next の `basePath` も、Express のマウントの接頭辞も無い。クライアントは `/_api/v3` を固定で呼ぶ。サブパスでの配信は、既存の機能がすでに動かない。[src]
- **Implications**: サイト URL がパスを含む構成は、対象外とする。発行元と各 URL は、サイト URL に、パスをそのままつないで作る（管理画面の表示と同じ作り方）。

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| A: `features/mcp-server` にすべて置く | 認可サーバーを、MCP の feature の中の一部にする | 依存の向きを考えなくてよい。新しい feature が要らない | feature が 2 つの役割を持つ。ファイル数がおよそ倍になる | — |
| B: 新しい feature にすべて置く | MCP エンドポイント用の認証と応答も、認可サーバーの feature が持つ | 1 か所にまとまる | 認可サーバーが、MCP のパスや JSON-RPC の形を知ることになる | — |
| C: 認可サーバーとリソースサーバーで分ける（採用） | 認可サーバーを新しい feature に置き、守る対象は引数で受け取る | OAuth の役割と feature の境界が一致する。依存が一方向になる | 境界をまたぐ型（`ProtectedResource`、`verifyAccessToken`）を保つ必要がある | 既存の差し込み口（`McpAuth`）に、そのまま入る |

## Design Decisions

### Decision: 認可サーバーは、守る対象を引数で受け取る

- **Context**: 認可サーバーは、動く状態の判定、対象の URL、スコープを必要とする。どれも `features/mcp-server` の持ち物である。一方、MCP エンドポイントの認証は、認可サーバーの検証の関数を必要とする。
- **Alternatives Considered**:
  1. 認可サーバーが、`features/mcp-server` の定数と関数を読み込む — feature どうしが互いを読み込む。
  2. スコープと対象の URL を、認可サーバーの側に定義する — MCP エンドポイントのパスの持ち主が 2 つになる。
  3. 守る対象を、型（`ProtectedResource`）で受け取る。
- **Selected Approach**: 3。`features/mcp-server` が `mcpProtectedResource` を定義し、マウントする場所で、認可サーバーのルーターのファクトリに渡す。
- **Rationale**: `module-design.md` の「実行役は、対象を引数で受け取る」に当たる。依存が一方向になり、認可サーバーのテストは、小さな定義を渡すだけで書ける。
- **Trade-offs**: 型が 1 つ増える。守る対象は 1 つだけなので、複数の対象を登録する仕組みは作らない。
- **Follow-up**: `features/oauth-server` から `features/mcp-server` に届かないことを、drift spec で守る。

### Decision: OAuth のライブラリを使わない

- **Context**: brief は、`@node-oauth/oauth2-server` と自前の実装を、候補に挙げていた。
- **Alternatives Considered**:
  1. `@node-oauth/oauth2-server` 5.3.1。
  2. 自前の実装。
- **Selected Approach**: 2。
- **Rationale**: ライブラリが持たない部分（CIMD、`resource`、`iss`、再利用の検知と猶予、認可コードの再利用での失効、エラー応答のヘッダー）が、この spec の大半である。ライブラリの外側に書くと、処理が 2 か所に分かれる。加えて、ライブラリは、PKCE の検証より前に認可コードを消費する。扱う方式は 2 つだけで、公開クライアントだけを受け付けるので、入力の検証は小さい。
- **Trade-offs**: パラメータの検証とエラーの形を、自分で書き、仕様に対するテストを自分で揃える。
- **Follow-up**: 実装のあとに、セキュリティレビューを行う。

### Decision: `@modelcontextprotocol/express` を使わない

- **Context**: MCP エンドポイントの 401 / 403 の応答と、MCP エンドポイントについてのメタデータを、SDK の部品で作れるかどうか。
- **Alternatives Considered**:
  1. `@modelcontextprotocol/express` を足し、`requireBearerAuth` と `mcpAuthMetadataRouter` を使う。
  2. パッケージは足さず、導入済みの `@modelcontextprotocol/server` の関数（`verifyBearerToken`、`bearerAuthChallengeResponse` など）を、認証の差し込み口の中から呼ぶ。
  3. どちらも使わず、ヘッダーとメタデータを自分で組み立てる。
- **Selected Approach**: 3。
- **Rationale**:
  - 置き換えられるのは、リソースサーバーの側の小さな部分（ヘッダーの組み立て、メタデータの 1 文書）だけである。認可サーバーは、どちらの案でも自分で書く。
  - 1 は、`remote-mcp-server-route` の作りと合わない。同 spec のルーターは、認証の失敗のあとに、IP 単位の回数を数え、理由をログに残してから、応答を書く（同 spec の 2.12、6.4）。自分で応答を書いて終えるミドルウェアを置くと、この 2 つを通らない。本文も、同 spec が定めた固定の JSON-RPC エラーにならない。
  - 1 と 2 は、SDK を、認証の前に読み込むことになる。同 spec は、SDK を、認証と回数制限を通ったリクエストで初めて読み込む作りにしていて、軽い層から SDK に届かないことを drift spec で守っている。認証で SDK を使うと、トークンを持たない者のリクエストでも、SDK を読み込む。
  - `mcpAuthMetadataRouter` は、メタデータを作る時点で固定するので、サイト URL や MCP 連携の切り替えを、再起動なしで反映できない（要件 1.9）。ルートの URL でも返すこと（要件 1.1）と、IP 単位の回数制限（要件 9.4）も、別に書くことになる。
- **Trade-offs**: ヘッダーの形と、メタデータの URL の組み立てを、自分で保つ。仕様が変わったときに、SDK の更新では追従しない。
- **Follow-up**: テストの中で、SDK の関数と突き合わせる。メタデータの URL は `getOAuthProtectedResourceMetadataUrl` の結果と、メタデータの文書は `buildOAuthProtectedResourceMetadata` の結果と一致することを確かめる。テストは SDK を読み込んでよいので、遅延ロードの約束に触れない。

### Decision: 接続先の検査は、既存のライブラリを使う

- **Context**: クライアントの文書を取得するとき、名前解決の結果を検査し、検査したアドレスに接続を固定する必要がある。
- **Alternatives Considered**:
  1. `node:net` の `BlockList` と、検査つきの `lookup` を自分で書く — 依存が増えない。特殊用途のアドレスの範囲を、自分で保守する。
  2. `request-filtering-agent` 3.3.1 — 公開のアドレスだけを許す方式。保守されている。
  3. npm の `undici` を足して、`fetch` に接続の処理を渡す — 組み込みの undici と版がずれる。
- **Selected Approach**: 2。動的に読み込む。
- **Rationale**: 範囲の列挙の漏れが、そのまま脆弱性になる部分である。拒否する範囲を列挙する方式より、許す範囲を決める方式のほうが、漏れにくい。依存は小さい（`ipaddr.js` だけ）。
- **Trade-offs**: 依存が 1 つ増える。遅延ロードと drift spec が要る。
- **Follow-up**: エージェントの作り方と既定の動作を、実装の最初に確かめる。合わなければ 1 に替える。変更は、取得の関数の中だけで済む。

### Decision: ログインを、クライアントの確認より前に置く

- **Context**: brief は、「クライアントの確認 → ログイン → 同意画面」の順を書いていた。
- **Alternatives Considered**:
  1. クライアントの確認を先に行う — 不正な求めのときに、利用者がログインせずに済む。未ログインのリクエストが、外向きの取得を起こせる。
  2. ログインを先に行う。
- **Selected Approach**: 2。
- **Rationale**: 外向きの取得を起こせるのが、ログイン済みの利用者だけになる。未ログインのリクエストの回数制限（要件 9.3）は、既存のグローバルの制限で満たせる。仕様は、クライアントや戻り先が不正なときに、戻り先へ戻さず、利用者に知らせることを求めているだけで、順序は定めていない。
- **Trade-offs**: 不正な求めのとき、利用者は、ログインしたあとでエラーを見る。

### Decision: 同意の待ち状態を、セッションに持つ

- **Context**: 同意の POST は、他のサイトからの操作でないことと、画面に表示した内容のとおりに許可することを、確かめる必要がある。
- **Alternatives Considered**:
  1. POST が、OAuth のパラメータをすべて送り直し、サーバーが検証し直す — クライアントの文書の取得を、もう一度行う。CSRF 対策は別に要る。
  2. 検証済みの求めを、セッションに保存し、POST は ID と使い捨ての値だけを送る。
- **Selected Approach**: 2。
- **Rationale**: 1 つの値で、CSRF 対策と、表示と許可の一致の両方を満たす。セッションは、全インスタンスで共有される。
- **Trade-offs**: セッションに、最大 5 件の待ち状態を持つ。

### Decision: 同意画面のページを、`/oauth-consent` に置く

- **Context**: 同意画面を、Next のページとして描画する。
- **Alternatives Considered**:
  1. ページを `/oauth/authorize` に置く — Express のルートと同じパスになる。クライアント側の遷移で、ページに直接届く。
  2. ページを `/oauth-consent` に置き、`/oauth` の下は Express だけが受けるパスにする。
- **Selected Approach**: 2。
- **Rationale**: `is-next-page-route.ts` の一覧は、「Express だけが受けるパスには、ページのファイルが無い」ことを前提にしている。`/oauth` の下にページを置くと、この前提と食い違う。
- **Trade-offs**: ページのパスと、利用者が見る URL が違う（`/forgot-password/:token` が `/reset-password` のページを描画するのと同じ形）。

### Decision: ログイン後の遷移を、戻り先の種類で分ける

- **Context**: パスワードと LDAP のログインのあと、`router.push` では `/oauth/authorize` に届かない。
- **Alternatives Considered**:
  1. サーバーが、ログインの応答を 302 にする — LDAP とパスワードが JSON を返すのは、意図した作りである（`login-success-response.ts` のコメント）。
  2. `/oauth/authorize` の処理を、ページの `getServerSideProps` で行う — Express 側のモジュールを、直接は使えない。
  3. ログイン画面が、戻り先が Next のページでないときに、ページを読み込み直す。
- **Selected Approach**: 3。戻り先のパス名（クエリとハッシュを落としたもの）が、Express だけが受けるパスの一覧（`EXPRESS_EXCLUSIVE_PATH_PATTERNS`）に一致するときだけ、読み込み直す。一覧だけで判定する `isExpressExclusivePath` を、`utils/is-next-page-route.ts` から公開する。
- **Rationale**: 変更が、遷移の 1 か所で済む。Express だけが受ける、ほかの戻り先（添付ファイルなど）も、正しく届くようになる。
- **Trade-offs**: ログイン画面（既存の機能）に手が入る。戻り先が Next のページのときの動作は、変わらない。
- **既存の `isNextPageRoute` を使わない理由**: 最初の設計は、この関数で判定するとしていた。設計のレビュー（2026-12-15）で、誤りを指摘された。この関数は、Express だけが受けるパスに加えて、リンク先として危険な形（`UNSAFE_PATH_PATTERNS`。`?`、`#`、`%` などを含む文字列）も「Next のページでない」と返す。ログイン後の戻り先には、クエリつきのパスや、パーセントエンコードされた日本語のページのパスが普通に来るので、通常のページへの遷移まで、読み込み直しに変わる。要件 11.5 と食い違う。[src]
- **Follow-up**: 単体テストで、日本語のページのパス、クエリつきのパス、`/me#password_settings` が `router.push` のままであることを固定する。

### Decision: 猶予のうちの再送には、新しい組を発行する

- **Context**: 要件 6.5（確認済み）は、猶予のうちの再送に、連携で使える発行トークンを返すことを求める。
- **Alternatives Considered**:
  1. `invalid_grant` を返し、連携は失効しない（Outline の扱い）— 応答を受け取り損ねたクライアントは、再サインインになる。
  2. 直前に返した組を、もう一度返す — ハッシュしか保存していないので、できない。
  3. 新しい組を、もう 1 つ発行する。
- **Selected Approach**: 3。
- **Rationale**: 猶予の目的は、応答を受け取り損ねたクライアントが、再サインインせずに済むことである。1 では、この目的を満たさない。
- **Trade-offs**: 連携に、有効な組が 2 つできる。盗んだ者が、入れ替えから 10 秒のうちに使うと、検知されずに組を得る。
- **Follow-up**: 同時の更新のテストで、両方が成功し、連携が残ることを固定する。

### Decision: 成功する更新を、連携単位で数える

- **Context**: 設計のレビュー（2026-12-15）で、成功する更新に上限が無いことを指摘された。トークンの入口の回数制限は、失敗したリクエストだけを、IP 単位で数えていた。成功する更新は、新しいリフレッシュトークンを返すので、すぐに次の更新ができる。1 回ごとに、30 日残る行が 1 つ増える。猶予のうちの再送は、条件つきの更新を経ずに新しい組を発行するので、組が枝分かれして増える。接続できるクライアントを限定しないので、ログインできる利用者なら、自分で用意したクライアントで、これができる。
- **Alternatives Considered**:
  1. 成功する更新も、IP 単位で数える — claude.ai の利用者は、同じ送信元アドレスを共有する。利用者の合計で、全員が 429 になる（要件 9.2 に反する）。
  2. 利用者単位で数える — 複数の端末で使う利用者が、互いの枠を使い合う。
  3. 連携単位で数える。
  4. 使用済みの行を、早く消す — 再利用の検知（要件 6.4）ができなくなる。
- **Selected Approach**: 3。連携を特定し、クライアントと利用者を確かめたあと、入れ替えの前に、`createEndpointLimiter` の `consumeUserPoints` に連携の ID を渡して数える。上限を超えたら 429 を返し、連携は失効しない。
- **Rationale**: MCP のルーターが、認証のあとに利用者単位で数えるのと、同じ形である。既存の回数制限の部品を、そのまま使える。猶予のうちの再送も、同じ場所を通るので、一緒に数えられる。`invalid_grant` ではなく 429 にするのは、`invalid_grant` が再サインインの合図だからである。
- **Trade-offs**: `/oauth/token` の設定の `maxRequests` が、「IP 単位の上限の元の値」と「連携単位の上限」の 2 つの意味を持つ。既存の回数制限の設定が、エンドポイントごとに 1 つの値しか持たないためである。
- **Follow-up**: 要件 9.10 として足した。連携を特定する前の失敗は、これまでどおり IP 単位で数える。

### Decision: 戻り先の形を、HTTPS かループバックに限る

- **Context**: 設計のレビュー（2026-12-15）で、戻り先の URL のスキームの制約が、設計に無いことを指摘された。最初の設計は、クライアントの文書の `redirect_uris` を「1 件以上の文字列の配列」としか確かめず、リクエストされた戻り先は、登録との一致だけを見ていた。文書はクライアントが自分で書くので、`http://evil.example/cb` や独自のスキームも通る。
- **Alternatives Considered**:
  1. 文書を検証するときに、`redirect_uris` の全部の形を確かめ、1 つでも許されなければ、クライアントを拒否する。
  2. リクエストされた戻り先の形だけを確かめる。
- **Selected Approach**: 2。許す形は、`https`、または、`http` でホストがループバック（`localhost`、`127.0.0.1`、`[::1]`）。フラグメントつきは許さない。通らなければ、エラー画面にして、戻り先へは戻さない。検査は、クライアントの文書を取得する前に行う。
- **Rationale**: MCP の認可の仕様は、戻り先を HTTPS かループバックに限っている。1 では、対応していない戻り先を 1 つ載せているだけで、そのクライアントの全体が接続できなくなる。登録との一致は別に確かめるので、許されない形の値が文書にあっても、使われることは無い。
- **Trade-offs**: 独自のスキームの戻り先を使うクライアントは、初回リリースでは接続できない。対応する 4 つのクライアントは、HTTPS かループバックを使う。
- **Follow-up**: 要件 3.13 として足した。

### Decision: 失効は、連携の行の削除にする

- **Context**: 失効を、どのインスタンスでも直ちに効かせる（要件 7.6）。
- **Alternatives Considered**:
  1. 連携に、失効の日時を持たせる — 行が残る。一覧と検証の両方で、条件に入れる必要がある。
  2. 連携の行を削除する。
- **Selected Approach**: 2。検証と更新は、毎回連携を読む。
- **Rationale**: 「連携があること」が、有効であることの唯一の条件になる。条件の入れ忘れが起きない。失効の記録は、Activity が持つ。
- **Trade-offs**: 失効した連携の内容は、DB に残らない。Activity のスナップショットに、クライアントの名前と識別子を残す理由の 1 つである。

### Decision: 連携を、同意の時点で作る

- **Context**: 要件 4.5 は、許可のときに連携を作ることを求める。
- **Alternatives Considered**:
  1. 認可コードの引き換えの時点で作る — 引き換えられない連携ができない。認可コードの行が、利用者・クライアント・スコープを持つ。
  2. 同意の時点で作り、引き換えるまでは一覧に出さない。
- **Selected Approach**: 2。連携に `activatedAt` を持たせ、期限を認可コードの期限にしておく。
- **Rationale**: 要件の文言のとおりである。認可コードの行は、連携への参照と、引き換えの検証に要る値だけを持てばよい。認可コードの再利用での失効（要件 5.7）が、連携の ID で直接できる。
- **Trade-offs**: 引き換えられなかった連携の行が、5 分のあいだ残る。

### Decision: 既存のスコープを使い、ツールごとに判定する

- **Context**: 当初は、MCP 専用のスコープ（`mcp:read`）を新しく定義し、MCP エンドポイントの入口で 1 回だけ確かめる設計だった。理由は「既存のスコープは API ごとの単位で、ツールの単位と合わない」だったが、これは事実と違った。`packages/core/src/interfaces/scope.ts` の区切りは、「`read` / `write`」と機能の領域（`features` の `page`、`admin` の `app` など）の組み合わせである。設計のレビューで指摘を受けて、改めた（2026-12-16）。
- **Alternatives Considered**:
  1. MCP 専用のスコープ（`mcp:read`、後で `mcp:write`）を、入口で確かめる — 語彙が REST API から独立する。2 段では粗く、管理のツールも `mcp:write` に入る。後でスコープを細かくすると、発行済みの連携の読み替えか、再同意が要る。
  2. ツールごとに、専用のスコープを作る — 同意画面の項目がツールの数だけ並び、ツールを足すたびに再同意が要る。
  3. 既存のスコープを使い、それぞれのツールが必要なスコープを宣言する。判定は、ツールの呼び出しごとに行う。
- **Selected Approach**: 3。ツールの宣言に `requiredScopes` を足す。認証の関数が、解析済みの本文から呼び出されたツールを見て、そのスコープを確かめる。足りなければ、403（`insufficient_scope`）で、必要なスコープを示す。認可サーバーが発行できるスコープは、明示した一覧（`MCP_ISSUABLE_SCOPES`）に限り、初回リリースは `read:features:page` の 1 つにする。
- **Rationale**: 当初の懸念（ツールが増えると、入口の 1 つの条件では合わなくなる）の原因は、語彙ではなく、判定の場所だった。判定をツールごとにすれば、既存の語彙のままで、書き込みや管理のツール、複数の領域にまたがるツール（スコープを複数並べる）を表せる。語彙は、利用者がすでに個人設定の画面で見ているもので、同意画面でも判断しやすい。MCP の認可の仕様（2026-07-28）も、足りないスコープを 403 で示して追加の許可を求める流れ（step-up）を定めている。判定を `authenticate` の中に置いたので、`McpAuth` の型とルーターの処理の順は変わらない。
- **Trade-offs**: スコープの語彙が、REST API の `SCOPE` の定義に結びつく。同じ文字列のスコープを持っていても、発行トークンでは REST API を呼べない（発行トークンは MCP エンドポイント専用で、別のモデルに保存し、宛先を確かめる）。既存の領域に当てはまらないツールを足すときは、`SCOPE` に領域を足すことになる。HTTP の層が、JSON-RPC の本文（`tools/call` のツール名）を読む。
- **Follow-up**: 書き込みや管理のスコープを発行できるようにする spec が、利用者の種別による制限（書き込みは閲覧専用でない利用者だけ、`admin` は管理者だけ）を、同意のときと、ツールの呼び出しのたびの両方に足す。claude.ai が、403 の `scope` を受けて追加の許可を求めるかは、そのときに実機で確かめる。

### Decision: Activity のカテゴリを、`Oauth` として足す

- **Context**: 要件 10.9。
- **Alternatives Considered**:
  1. 既存の `Mcp` に入れる（アクションの名前を `MCP_` で始める）— カテゴリを足さずに済む。認可サーバーが、MCP の名前を持つ。
  2. `Oauth` を足す。
- **Selected Approach**: 2。
- **Rationale**: 認可サーバーは、MCP の知識を持たない作りにした。アクションの名前だけが MCP を名乗ると、境界と食い違う。
- **Trade-offs**: 監査ログで、MCP のツール呼び出しと、連携の許可・失効が、別のカテゴリに分かれる。

## Risks & Mitigations

- claude.ai の実際の動作（無効のあいだの 404 の受け取り方、同時の更新）が、想定と違う — 実装の早い段階で、ngrok で公開して確かめる（design.md の Testing Strategy の E2E）。
- 自前の OAuth の実装の、検証の漏れ — 仕様の各条件をテストに写す。実装のあとに、セキュリティレビューを行う。
- スナップショットの保存の経路の、どれかを変え忘れる — 保存して読み戻す結合テストで固定する。
- ログイン画面の変更が、既存のログインに影響する — 戻り先が Next のページのときは `router.push` のままであることを、単体テストで固定する。
- `request-filtering-agent` が、想定した検査をしない — 実装の最初に確かめる。特殊用途のアドレスと、IP アドレスのホストを拒否することを、結合テストで固定する。
- design.md が 1,400 行を超えた（テンプレートの目安は 1,000 行）— 入口が 6 つ、モデルが 3 つあり、型の定義を省くと、実装の解釈がぶれる。タスクは、認可サーバーの中核、MCP エンドポイントの差し替え、連携の一覧、Activity の順に分ける。

## References

- [MCP Authorization（2026-07-28）](https://modelcontextprotocol.io/specification/draft/basic/authorization) — リソースサーバーと認可サーバーの要件
- [OAuth Client ID Metadata Document（draft-03）](https://www.ietf.org/archive/id/draft-ietf-oauth-client-id-metadata-document-03.html) — CIMD の検証と取得の規則
- [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) — 保護されたリソースのメタデータ
- [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414) — 認可サーバーのメタデータ
- [RFC 6750](https://www.rfc-editor.org/rfc/rfc6750) — `WWW-Authenticate: Bearer` の形
- [RFC 8707](https://www.rfc-editor.org/rfc/rfc8707) — `resource` と `invalid_target`
- [RFC 9207](https://www.rfc-editor.org/rfc/rfc9207) — 認可の応答の `iss`
- [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) — ループバックの戻り先
- [OAuth 2.1（draft-18）](https://www.ietf.org/archive/id/draft-ietf-oauth-v2-1-18.html) — 認可コードとリフレッシュトークンの扱い
- [Claude のコネクタの認証](https://claude.com/docs/connectors/building/authentication) — claude.ai の動作
- [Outline の OAuth の実装](https://github.com/outline/outline/blob/main/server/utils/oauth/OAuthInterface.ts) — 再利用の猶予の扱い
- [request-filtering-agent](https://www.npmjs.com/package/request-filtering-agent) — 接続先の検査

## Gap Analysis

実施日: 2026-12-14。対象: requirements.md（Requirement 1〜11）。設計の前に行った分析で、選択肢を並べたものである。決定は、上の Design Decisions にある。「Research Needed」と書いた項目の結果は、上の Research Log にある。

### 1. 現状のまとめ

使える土台は多いが、認可サーバーそのものに当たるコードは無い。

| 領域 | 現状 | 根拠 |
|---|---|---|
| 認証の差し込み口 | `McpAuth`（`authenticate` と `respondAuthFailure`）がある。失敗の理由は 3 種類で、`insufficient_scope` を含む。暫定の中身には「リリースに入れない」という印が付いている | `features/mcp-server/server/routes/mcp/auth/{types,index,access-token-authenticator,auth-failure-response}.ts` |
| 要求スコープの宣言 | `MCP_REQUIRED_SCOPES = [SCOPE.READ.FEATURES.PAGE]`。読み込むのは暫定の認証と、テスト 2 本だけ | `features/mcp-server/server/services/required-scopes.ts` |
| 動く状態の判定 | `isMcpAvailable()`（`app:mcpEnabled` が真で、`app:siteUrl` が空でない） | `features/mcp-server/server/services/is-mcp-available.ts` |
| MCP ルートの位置 | `bodyParser` の直後、セッションより前。動かない状態では `next()` で素通しする | `server/crowi/express-init.js:133`、`features/mcp-server/server/routes/mcp/index.ts:138-142` |
| 新しいモデル | Prisma の拡張（`defineExtension`）の前例がある。索引は migrate-mongo で作り、`schema.prisma` に同じ名前で宣言する。TTL は migration でだけ作れる | `server/models/external-account.ts`、`.claude/rules/model.md`、`migrations/20261117120000-add-indexes-to-extractionfailurelogs.js` |
| 条件つきの更新 | `$transaction` は使われていない。前提を `where` に入れた `updateMany` の件数で成否を見る（`runConditionalWrite`） | `features/change-proposal/server/models/conditional-write.ts:7-25` |
| トークンの生成 | `crypto.randomBytes(32)` の 16 進（256 ビット）を返し、SHA-256 のハッシュを保存する | `server/models/access-token.ts:15-16,80` |
| 回数制限 | `createEndpointLimiter` が `consumeUserPoints` と `consumeIpPoints` を返す。いつ数えるかは呼ぶ側が決められる。上限は `API_RATE_LIMIT_*` の env で変えられる | `features/rate-limiter/middleware/consume-endpoint-points.ts`、`config/index.ts` |
| Activity | ミドルウェアを通さない記録（`activityService.createActivity`）の前例がある。どのグループにも入れないアクションの前例（MCP のツール呼び出し）もある | `server/service/activity.ts:259-276`、`server/routes/login-passport.js:73-83`、`interfaces/activity.ts:122-124` |
| ログイン後の戻り先 | `loginRequired` が、クエリつきの `originalUrl` を `req.session.redirectTo` に入れる。外部 IdP のコールバックは `res.safeRedirect` で戻し、クエリを保つ | `server/middlewares/login-required.ts:93-96`、`server/middlewares/safe-redirect/target.ts:63-104` |
| Express から Next のページを描画 | `nextApp.render(req, res, '/page', query)` の前例がある | `server/routes/forgot-password.ts:65-87`、`server/routes/user-activation.ts:35-61` |
| 埋め込みの禁止 | `helmet` の既定で、全応答に `X-Frame-Options: SAMEORIGIN` が付く | `server/crowi/express-init.js:75-82` |
| ユーザー設定の画面 | タブは `navTabMapping` で定義する。アクセストークンの一覧は SWR と apiv3 で作られている | `client/components/Me/PersonalSettings.jsx:67-108`、`stores/personal-settings.tsx:138-170` |
| 設定値 | `CONFIG_KEYS` と `CONFIG_DEFINITIONS` に足す。数値は既定値の型で解釈される | `server/service/config-manager/config-definition.ts` |

### 2. 要件と既存資産の対応

タグの意味: **Missing** は新しく作るもの、**Constraint** は既存の作りが選択肢を狭めるもの、**Unknown** は調べないと決められないもの。

| 要件 | 使える資産 | ギャップ |
|---|---|---|
| 1 認可サーバーの案内 | `isMcpAvailable`、`MCP_ENDPOINT_PATH`、`growiInfoService.getSiteUrl()` | **Missing**: `/.well-known/*` のルート 3 本。**Constraint**: 下記 3.1（存在しないパスの応答）、3.2（セッションの作成）。**Unknown**: 下記 3.9（サイト URL がパスを含む場合） |
| 2 MCP エンドポイントの認証 | `McpAuth` の型、ルーターの処理の順（認証の失敗 → IP 単位の計数 → `respondAuthFailure`） | **Missing**: 発行トークンを検証する認証と、`WWW-Authenticate` を付ける応答。`MCP_REQUIRED_SCOPES` の値と型の差し替え。暫定の認証とそのテストの削除。型は変えずに済む見込み |
| 3 クライアントの確認 | なし | **Missing**: SSRF を防ぐ取得関数、文書の検証、キャッシュ。**Unknown**: 下記 3.6 |
| 4 サインインと同意 | `loginRequired`、`session.redirectTo`、`safeRedirect`、`nextApp.render` | **Missing**: `/oauth/authorize` の GET と POST、同意画面、CSRF 対策。**Constraint**: 下記 3.3、3.4、3.5 |
| 5 発行 / 6 更新 | トークンの生成とハッシュの前例、`runConditionalWrite` | **Missing**: `/oauth/token`、PKCE の検証、モデル（連携、認可コード、発行トークン）、migration。**Constraint**: 下記 3.7（フォームの解釈）。**Unknown**: 下記 3.8（同時更新） |
| 7 連携の一覧と失効 | `PersonalSettings.jsx`、`useSWRxAccessToken` の作り | **Missing**: apiv3 のルート、タブまたは節、i18n。**Constraint**: 下記 3.11（閲覧専用の利用者） |
| 8 切り替えと利用者の状態 | `isMcpAvailable`、利用者の状態の判定（`isActiveUser`） | **Constraint**: 下記 3.10（利用者の無効化・削除にイベントが無い）、3.12（メンテナンスモード） |
| 9 回数制限とログ | `createEndpointLimiter`、env での上限の変更 | **Missing**: `/oauth/*` と well-known の設定の追加、失敗だけを数える処理、期限切れの削除（TTL の索引か cron） |
| 10 Activity | `createActivity`、アクションの定義の手順、監査ログの絞り込み | **Missing**: アクション、5 言語の i18n。**Constraint**: 下記 3.13（スナップショットに自由な項目が無い） |
| 11 既存機能への影響 | 遅延ロードの検査（`no-eager-mcp-imports.spec.ts`） | **Constraint**: ライブラリを足す場合は、禁止リストへの追加と遅延ロードが要る |

### 3. 設計に効く発見

#### 3.1 最上位のパスには「存在しないパスの応答」が 1 つに決まっていない

Requirement 1.8 と 8.1 は、動かない状態で「存在しないパスと同じ応答」を求める。`/_api/v3/mcp` と違い、`/oauth/*` と `/.well-known/*` では、その応答がメソッドと状態で変わる。

- **GET**: 最後の `app.get('/*', loginRequired, …)` に落ちる。未ログインで、ゲストの閲覧を許さない wiki では、`session.redirectTo` を設定して `/login` へ 302。それ以外は、wiki の「ページが見つからない」画面を HTML の 200 で返す。404 にはならない（`server/routes/index.js:434-435`、`server/routes/apiv3/index.js:274` のコメント）。
- **POST**: 受けるルートが無いので、Express の既定の 404（`Cannot POST /oauth/token`）になる。

MCP ルートと同じく、動かない状態では `next()` で素通しすれば、要件の文言どおりになる。ただし、GET の「存在しないパスの応答」は 404 ではない。要件の文言を「404 を返す」に変えるかどうかは、設計で決める。

#### 3.2 セッションより後ろに置くと、リクエストごとにセッションができる

セッションの設定は `saveUninitialized: true` である（`server/crowi/index.ts:429-438`）。`/oauth/token` と well-known をセッションより後ろに置くと、Cookie を持たない claude.ai からのリクエスト 1 回ごとに、セッションが 1 件保存される。

MCP ルートは、この理由でセッションより前に置かれている。`/oauth/token` と well-known も同じ位置に置けるが、その場合、MCP ルートと同じく次の処理を自分で持つことになる: メンテナンスモードの判定、IP 単位の回数の計数。グローバルの回数制限（`server/routes/index.js:85`）は、それより後ろのルートにしか効かない。

`/oauth/authorize` は、ログインセッションが要るので、セッションと passport より後ろに置く。

#### 3.3 ログイン後に authorize へ戻る経路は、ログイン方式で 2 つに分かれる

- **外部 IdP（Google、GitHub、OIDC、SAML）**: コールバックが `res.safeRedirect` で 302 する。クエリは保たれる。
- **パスワードと LDAP**: `/_api/v3/login` が JSON で `redirectTo` を返し、クライアントが `router.push(redirectTo)` する（`client/components/LoginForm/LoginForm.tsx:108-115`）。サーバー側の検証は無い。

2 つ目の経路では、Next のクライアント側の遷移で authorize の URL へ移る。同意画面を Next のページにして、確認の処理を Express のミドルウェアに置いた場合、この遷移がミドルウェアを通るかどうかを確かめる必要がある（`/_next/*` は、`server/routes/index.js:96` で Next へ直接渡される）。**Research Needed**。

ほかに、次の 2 点がある。

- **Referer による上書き**: ログインページの `getServerSideProps` は、Referer のパスがページのパスに見えるとき、`session.redirectTo` を無条件に上書きする。Referer のホストは見ていない（`pages/login/index.page.tsx:130-140`）。`loginRequired` からの 302 では Referer が claude.ai のままになりうるので、実際の値で確かめる。**Research Needed**。
- **Passkey**: コードに Passkey のログインは無い。requirements.md の Boundary Context は、既存のログイン方式に Passkey を挙げているので、直す。

#### 3.4 CSRF 対策は、既存の仕組みに無い

- csurf は、POST を検査しない設定である（`server/crowi/express-init.js:151-156`）。CSRF トークンを発行・検査しているコードは無い。
- `CertifyOrigin` は `/_api` 配下にだけかかる。`/oauth/*` にはかからない。
- セッションの Cookie は `sameSite` を設定していない。

同意の POST（Requirement 4.14）には、この spec の中で対策を作る。候補は、セッションに結び付けた使い捨ての値を同意画面に埋めることと、`Origin` の検査の併用である。

#### 3.5 埋め込みの禁止は、すでに満たされている

`helmet` の既定で `X-Frame-Options: SAMEORIGIN` が全応答に付くので、Requirement 4.15 は、追加の実装なしで満たされる見込みである。CSP の `frame-ancestors` は設定されていない。同意画面のテストで固定する。

#### 3.6 SSRF を防ぐ取得関数は、作り直しになる

- 既存の `validate-extractor-uri.ts` は、クラウドのメタデータのアドレスだけを塞ぎ、ループバックとプライベートアドレスを通す。名前解決の確認は 1 回だけで、実際の接続に固定していない（`features/search-attachments/server/services/attachment-text-extractor.ts:316-335`）。
- サーバー側の HTTP は、`~/utils/axios` か、Node の `fetch` を使っている。`axios` の直接の読み込みは Biome が禁じている。
- 遠隔の文書をキャッシュする共通の部品は無い。外向きのプロキシの設定も無い。

Requirement 3.4〜3.5 を満たすには、名前解決した結果を検査し、その検査したアドレスに接続を固定する取得関数が要る。Node 24 でどう実現するか（`fetch` に独自の接続処理を渡すには `undici` の読み込みが要る。`node:https` の `lookup` を使う方法もある）は、**Research Needed**。

キャッシュは、プロセス内で足りる見込みである（インスタンスごとに取得し直しても、要件 3.11 と 3.12 は満たせる）。

#### 3.7 フォームの本文は、入れ子の値として届きうる

グローバルの `bodyParser.urlencoded({ extended: true, limit: '50mb' })` が、全パスのフォームを解釈する（`server/crowi/express-init.js:129`）。`client_id[]=a` や `code[$ne]=` のような入力は、配列やオブジェクトになって届く。セッションより前に置いたルートには、`mongoSanitize` もかからない。

`/oauth/token` と `/oauth/authorize` は、各パラメータが文字列であることを最初に確かめる必要がある。確かめずにモデルの検索へ渡すと、検索条件の注入になる。

#### 3.8 1 回限りの消費とローテーションは、条件つきの更新で作れる

認可コードの消費（Requirement 5.4、5.7）と、リフレッシュトークンの入れ替え（Requirement 6.1、6.4、6.5）は、複数インスタンスで同時に届いても、片方だけが成功する必要がある。既存の `runConditionalWrite`（前提を `where` に入れた `updateMany` の件数で判定する）がそのまま使える。

決めることは、猶予（10 秒程度）のあいだの再送に何を返すかである。新しい組をもう一度発行するか、直前に発行した組を返すか（後者はハッシュしか持たないのでできない）で、モデルの形が変わる。**Research Needed**（設計の中で決める）。

#### 3.9 サイト URL がパスを含む場合と、http の場合

管理画面の検証は、`app:siteUrl` に `^https?://` と URL の形式だけを求める（`server/routes/apiv3/app-settings/index.ts:347-350`）。パスを含む URL や、http の URL も設定できる。

- 発行元がパスを含むと、well-known の URL の組み立て方が変わる（RFC 8414 は、ホストとパスのあいだに `/.well-known/…` を入れる）。GROWI がサブパスでの運用を想定しているかを確かめる。**Research Needed**。
- OAuth 2.1 は、ループバックを除いて https を求める。開発環境の http をどう扱うかを決める。

#### 3.10 利用者の無効化・削除には、通知の仕組みが無い

- 利用者のイベントは `'activated'` だけで、購読しているコードは無い（`server/events/user.ts`）。無効化（`statusSuspend`）と削除（`statusDelete`）は、保存するだけである。
- 削除のときの後始末（外部アカウントの削除）は、ルートの中に直接書かれている（`server/routes/apiv3/users.js` の `/:id/remove`）。
- 既存の手動発行のアクセストークンは、利用者を無効化・削除しても消えない。

Requirement 8.4（無効化で使えなくする）は、認証と更新のたびに利用者の状態を確かめれば、通知なしで満たせる。暫定の認証が、すでにこの形である。

Requirement 8.5（削除で失効する）には、2 つの作り方がある。

- 状態の確認だけにする。削除された利用者は有効でないので、発行トークンは通らない。行は期限切れの削除で消える。
- 削除のルートに、連携を失効する処理を足す。既存のファイルに手が入る。

要件で未決の 2 点（管理者による一括の失効、無効化のときに連携を失効するか）は、ここに関わる。無効化のときに失効しない場合、無効化を解除すると、期限内の連携はそのまま使える。

#### 3.11 閲覧専用の利用者に失効を許すと、既存の並びから外れる

個人設定のアクセストークンのルートは、すべて `excludeReadOnlyUser` を通す。画面も、閲覧専用の利用者にはアクセストークンの節を出さない（`client/components/Me/ApiSettings.tsx`）。

Requirement 7.10 は、閲覧専用の利用者にも一覧と失効を許す。このルートは `excludeReadOnlyUser` を通さない。意図した違いなので、設計に理由を書き、テストで固定する。`activity-recording.md` の並び（認可 → `addActivity` → 検証）は保つ。

連携の一覧と失効を、手動発行のアクセストークンで呼べるようにするかも決める。呼べるようにすると、既存の API 用のスコープに新しい値が要る。ログインセッションだけにすれば、要らない。

#### 3.12 メンテナンスモードの応答は、ページと API で違う

- ページ: `/maintenance` のページを 200 で描画する（`server/routes/index.js:358` より後ろのルート）。
- API: 503 と JSON を返す。
- `/login`、`/passport/*`、apiv3 の認証のルートは、判定より前に登録されていて、メンテナンス中も動く。

Requirement 8.7 を満たすには、`/oauth/authorize` を判定より後ろに登録し、`/oauth/token` は（セッションより前に置くなら）自分で 503 を返す。

#### 3.13 Activity のスナップショットに、クライアントの名前を入れる場所が無い

Requirement 10.1〜10.3 は、MCP クライアントの名前と識別子の記録を求める。Activity のスナップショットは、決まった項目だけを持つ型である（`schema.prisma` の `ActivitiesSnapshot`: `username`、`originalName`、`pagePath` など）。自由な項目は無い。`targetModel` も、決まったモデルに限られる。

作り方は 3 つある。

- スナップショットに項目を足す。Prisma の型と `ISnapshot` の両方を変える。`activity-log` spec の持ち物に手が入る。
- 連携のモデルを `targetModel` に足す。`change-proposal` に前例がある（`features/change-proposal/server/models/change-proposal.ts:70-72`）。連携を削除したあとは、参照先が無くなる。
- Activity には利用者とアクションだけを記録し、クライアントの名前と識別子はサーバーのログに残す。要件 10.1 と 10.2 の文言を変えることになる。

**Research Needed**: `activity-log` spec の約束を確かめ、変える場合は spec-lifecycle のルールに従う。

#### 3.14 そのほか

- **回数制限の env の不具合の疑い**: `API_RATE_LIMIT_<ID>_USERS_PER_IP` を省くと、`Number(undefined)` が NaN になり、既定値に戻らない（`features/rate-limiter/utils/config-generator.ts`）。この spec の範囲外だが、Requirement 9.5 の検証で踏む可能性がある。
- **手動発行のアクセストークンの 1 件削除**: 所有者を確かめていない（umbrella の research.md の H）。発行トークンを別のモデルにしたので、この spec の前提にはならない。
- **期限切れの削除**（Requirement 9.9）: TTL の索引なら、MongoDB が全インスタンスに対して 1 回だけ行う。cron の場合、分散ロックが無いので、全インスタンスが走る（`randomSleep` でずらす前例がある）。
- **最後に使われた日時**（Requirement 7.2）: MCP のリクエストのたびに書くと、利用者あたり毎分 120 回まで書き込みが増える。更新の間隔を設計で決める。認証の結果の `extra` で、連携の ID をツールの実行役へ運べる。
- **監査ログの分類**: アクションの分類は、名前の接頭辞で決まる（`^MCP_`）。連携のアクションを既存の `Mcp` に入れるか、新しい分類を作るかを決める。

### 4. 実装方針の選択肢

#### 4.1 置き場所

**Option A: `features/mcp-server` の中にすべて置く**

- 認可サーバーのルート、モデル、同意画面、連携の一覧を、`features/mcp-server` に足す。
- ✅ 有効化の判定、要求スコープ、エンドポイントのパスが同じ feature にあり、読み込みの向きを考えなくてよい。
- ✅ 新しい feature を作らない。
- ❌ feature が、MCP サーバーと認可サーバーの 2 つの責務を持つ。ファイル数がおよそ倍になる。
- ❌ 将来、別の保護対象を足すと、名前と中身が合わなくなる。

**Option B: 新しい feature（`features/oauth-server` など）にすべて置く**

- 認可サーバーに加えて、MCP エンドポイント用の認証と 401 の応答も、新しい feature が持つ。`features/mcp-server` の `auth/index.ts` は、それを読み込むだけにする。
- ✅ 認可サーバーが 1 つの feature にまとまる。
- ❌ 新しい feature が、MCP エンドポイントの知識（パス、要求スコープ、JSON-RPC の形のエラー）を持つ。読み込みが双方向になる。

**Option C: 認可サーバーを新しい feature に、リソースサーバーの部分を `features/mcp-server` に置く**

- 新しい feature: `/oauth/authorize`、`/oauth/token`、認可サーバーのメタデータ、クライアントの確認、モデル、連携の一覧と失効。外へは「アクセストークンを検証して、利用者とスコープと連携を返す」関数を公開する。
- `features/mcp-server`: MCP エンドポイントについてのメタデータ、`WWW-Authenticate` つきの応答、公開された関数を呼ぶだけの認証。
- ✅ OAuth の役割の分け方（認可サーバーとリソースサーバー）と、feature の境界が一致する。`remote-mcp-server-route` の設計が置いた差し込み口に、そのまま入る。
- ✅ 読み込みは `mcp-server` → 新しい feature の一方向にできる。有効化の判定と、スコープの定義の置き場所は、設計で決める。
- ❌ 境界をまたぐ約束（検証の関数の戻り値、スコープの値）を、設計で決める必要がある。

#### 4.2 プロトコルの処理

**ライブラリ（`@node-oauth/oauth2-server` 5.3.1）を使う**

- MIT、CommonJS、依存は 3 つ、2026-10 に更新。
- ✅ トークンの入口のパラメータの検証、エラーの形、PKCE の検証が、実績のある実装になる。
- ❌ この spec が要る次の部分は、ライブラリに無い: クライアントの確認（CIMD）、`resource` の検証、発行元の返却、再利用の検知と猶予、ループバックのポートを問わない一致、失敗だけを数える回数制限。
- ❌ PKCE は `plain` も通すので、自分で絞る。遅延ロードの検査に足す。
- **Research Needed**: 戻り先の検証や、認可コードに追加の値を結び付ける差し込み口が、5.3.1 にあるか。

**自前で書く**

- 扱う方式は、認可コード（PKCE S256）とリフレッシュトークンの 2 つだけである。
- ✅ 依存が増えない。上の「ライブラリに無い」部分と、同じ形で書ける。
- ❌ 検証の漏れが、そのまま脆弱性になる。仕様に対するテストを自分で揃える。

### 5. 規模とリスク

- **規模: XL（2 週間以上）**。新しいモデルが 3 つ前後と migration、入口が 5 つ、SSRF を防ぐ取得関数、同意画面、ユーザー設定の画面、Activity、回数制限、5 言語の i18n、暫定の認証の差し替えがある。個々は既存の作り方に沿うが、数が多い。
- **リスク: High**。理由は 3 つある。
  - 認証・認可の新しい実装で、検証の漏れが直接の脆弱性になる（`security.md` により、セキュリティレビューが必須）。
  - ログイン後の戻りと同意の POST は、既存のログインの流れに重なる。全ログイン方式での確認が要る。
  - claude.ai の実際の動作（送るスコープ、更新の同時実行、無効のあいだの 404 の受け取り方）は、公開された環境での実機確認でしか分からない。

### 6. 設計への申し送り

**方向**: 置き場所は Option C が、既存の差し込み口と OAuth の役割の分け方に最も合う。プロトコルの処理は、ライブラリの差し込み口を確かめてから決める。

**設計で決めること**

1. 入口ごとの置く位置（セッションの前か後ろか）と、その結果、自分で持つ処理（3.1、3.2、3.12）。
2. 同意画面の作り方と、ログイン後の戻りの確実さ（3.3）。
3. 同意の POST の CSRF 対策（3.4）。
4. SSRF を防ぐ取得関数とキャッシュ（3.6）。
5. モデルの構成、索引、1 回限りの消費と猶予の扱い（3.8）。
6. スコープの扱い（Design Decisions の「既存のスコープを使い、ツールごとに判定する」で決めた）。
7. Activity にクライアントの情報をどう残すか（3.13）。
8. 利用者の削除のときの扱い（3.10）。
9. 連携の一覧と失効のルートの並びと、認証の手段（3.11）。

**Research Needed（設計の中で調べる）**

- R1: Next のクライアント側の遷移で authorize の URL へ移ったとき、Express のミドルウェアを通るか（3.3）。
- R2: 実際の Referer で、ログインページが `redirectTo` を上書きしないか（3.3）。
- R3: Node 24 で、検査したアドレスに接続を固定する取得の作り方（3.6）。
- R4: `@node-oauth/oauth2-server` 5.3.1 の差し込み口（4.2）。
- R5: サイト URL がパスを含む運用の有無と、発行元・well-known の組み立て（3.9）。
- R6: `activity-log` spec のスナップショットと `targetModel` の約束（3.13）。
- R7: claude.ai の実機での動作。ngrok で公開して確かめる（brief の検証方法）。

**要件に戻す点**

- Boundary Context の「既存のログイン」から Passkey を外す（3.3）。
- Requirement 1.8 と 8.1 の「存在しないパスと同じ応答」は、GET では 404 にならない（3.1）。文言を保つか、404 に変えるかを決める。
- Requirement 10.1〜10.3 の「MCP クライアントの名前と識別子を Activity に記録する」は、Activity の型の変更を伴う（3.13）。
- 未決の 2 点（管理者による一括の失効、無効化のときに連携を失効するか）は、3.10 の作り方に影響する。
