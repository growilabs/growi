# remote-mcp-server-oauth Research

umbrella の調査結果（claude.ai の動作、MCP の認可仕様、先行事例、ライブラリ）は [../remote-mcp-server/research.md](../remote-mcp-server/research.md) にある。ここには、この spec の調査だけを書く。

## Gap Analysis

実施日: 2026-12-14。対象: requirements.md（未承認、Requirement 1〜11）。パスは、断りが無い限り `apps/app/src` からの相対。

この節は、設計で選ぶための材料であり、決定ではない。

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
6. MCP 専用のスコープの名前と、定義の置き場所。`MCP_REQUIRED_SCOPES` の差し替え。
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
