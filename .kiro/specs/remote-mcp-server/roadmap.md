# remote-mcp-server Sub-spec Roadmap

> 本ファイルは umbrella spec `remote-mcp-server` 内の sub-spec 進行管理。リポジトリ全体の roadmap は `.kiro/steering/roadmap.md` を参照すること。調査で確かめた事実と出典は [research.md](./research.md) にある。

## Overview

GROWI 本体に MCP サーバーを組み込み、claude.ai（web 版 Claude）のカスタムコネクタから、利用者が自分の閲覧権限の範囲で wiki を検索・閲覧できるようにする。

目標とする体験は次のとおり。

- **管理者**: 管理画面で MCP 連携を有効にし、表示される MCP サーバー URL（`https://<site>/_api/v3/mcp`）を利用者に案内する。
- **利用者**:
  1. claude.ai の「設定」→「コネクタ」→「カスタムコネクタを追加」で名前と URL を入力する。
  2. claude.ai がサーバーを自動確認する。認証は「今すぐサインイン」、OAuth クライアントは「Claude の公開アイデンティティを使用」（CIMD）が既定で選ばれるので、何も変えずに「追加」を押す。
  3. 「連携させる」を押すとブラウザで GROWI が開く。未ログインなら既存のログイン画面を経て、同意画面で「許可」を押す。
  4. claude.ai に戻ると接続済みになり、チャットから wiki を検索・閲覧できる。
  5. 解除は、claude.ai でコネクタを削除するか、GROWI の設定画面で連携を失効させる。

## Approach Decision

- **Chosen**: MCP の公式の TypeScript SDK（`@modelcontextprotocol/server`）で作った MCP サーバーを既存の Express に `POST /_api/v3/mcp` としてマウントし、GROWI 本体が OAuth 2.1 認可サーバーを兼ねる。接続方式は「カスタムコネクタ + Sign in 方式」でリリースする。
- **Why**:
  - 別サービスを立てないので、セルフホストの構成が増えない。MCP 仕様は認可サーバーとリソースサーバーの同居を認めている。
  - 公開するツールは既存の AI チャットが持つ全文検索とページ本文取得の 2 本で、処理の中身（閲覧権限の判定を含む）をそのまま使える。ツール定義（名前、説明、結果の形）は、MCP 用に別に持つ。
  - リリース時の `/_api/v3/mcp` は、認可サーバーが発行したトークンだけを受け付ける。`/_api/v3/mcp` に届くトークンが、利用者の同意を経て `/_api/v3/mcp` のために発行されたものに限られる。
- **Rejected alternatives**:
  - **外部 IdP を認可サーバーにする構成**: セルフホストの利用者に IdP の用意を求めることになる。
  - **固定トークン方式だけでリリースする**: 利用者がトークンを発行してヘッダーに貼る手順が必要で、目標の体験にならない。claude.ai のリクエストヘッダー指定は一部の組織向けのベータ機能でもある（research.md の D）。手動発行のアクセストークンは、認可サーバーが揃うまでの開発・検証用にだけ使い、リリース時には受け付けない。
  - **Mastra の `createOAuthMiddleware` を使う**: パスつきの well-known を出さず、401 のチャレンジに `scope` が無く、`validateToken` を省くとどのトークンも通す（research.md の B）。自前のミドルウェアを書く。

## Scope

- **In**:
  - `POST /_api/v3/mcp`（ステートレス）と、全文検索・ページ本文取得の 2 ツールの公開
  - 管理者が切り替える有効化フラグ（既定は無効）
  - OAuth 2.1 認可サーバー（well-known 2 本、`/oauth/authorize`、`/oauth/token`、CIMD によるクライアント確認、同意画面）
  - 利用者向けの「連携中のアプリ」一覧と失効
- **Out**:
  - 手動発行のアクセストークンでの `/_api/v3/mcp` 利用（リリース時）。Basic 認証つきの環境向けの代替の認証手段も用意しない
  - claude.ai の「人気のコネクタ」（ディレクトリ）への掲載
  - 外部 IdP を認可サーバーにする構成
  - 書き込み系ツール（Change Proposal を MCP から作る入口は `change-proposal` umbrella の将来 spec が持つ）
  - エージェントを `ask_*` ツールとして公開すること（運用者側に LLM の費用が発生し、ディレクトリ審査でも拒否されるため）

## Constraints

- apps/app のルールに従う: `server-boot-imports`、`activity-recording`、`page-write-action-403-404`、新しいモデルは Prisma で作る。
- ツールのエラー応答でも、ページの存在を「見つからない」と「権限がない」の違いで漏らさない。
- claude.ai から到達するには、GROWI が公開 HTTPS（443 番、IPv4）で Anthropic のサーバーから見える必要がある。社内ネットワーク内だけの GROWI は対象にできない。
- 複数インスタンス構成を前提にする。プロセス内にセッションや利用者ごとの状態を持たない。
- MCP サーバーは、`@modelcontextprotocol/server` 2.4.x と `@modelcontextprotocol/node` 2.1.x で作る。discovery の時点では `@mastra/mcp` 2.8.0 を選んでいたが、Mastra の機能を使わないことが分かったので、PR のレビュー（2026-11-27）を受けて SDK の直接利用に改めた（`remote-mcp-server-route` の research.md の Decision）。
- SDK の `createMcpHandler` には `legacy: 'stateless'` を指定する（SDK の既定値でもある）。`'reject'` にすると 2025 年系のクライアントをすべて拒否する。claude.ai の接続確認は 2025-11-25 の `initialize` で来るという報告がある（第三者の報告。公式の記載は無い）。

## Boundary Strategy

- **Why this split**: MCP ルートは「特定された利用者としてツールを実行する」ことを持ち、認可サーバーは「トークンを発行・失効し、`/_api/v3/mcp` に届いたトークンを検証する」ことを持つ。前者は、暫定の認証（手動発行のアクセストークン）で動作確認できるので、認可サーバーの未決事項を待たずに実装を進められる。
- **2 spec の接点**: 「リクエストから利用者を得る」認証の差し込み口だけにする。`remote-mcp-server-route` は、中身を暫定の認証（`Authorization: Bearer` のアクセストークンを、AccessToken モデルで直接検証する。`accessTokenParser` は使わない）にしておく。`remote-mcp-server-oauth` は、中身を「認可サーバーが発行したトークンだけを受け付ける」認証に入れ替える。ツールと、利用者を特定したあとの処理（回数制限、Activity）は変更しない。
- **Shared seams to watch**:
  - **認証に失敗したときの応答**: `remote-mcp-server-route` は、理由によらず `WWW-Authenticate` チャレンジを出さない 401 を返す。`remote-mcp-server-oauth` はここに `resource_metadata` と `scope` を足し、失敗の理由に応じて応答を出し分ける（トークンなしは案内だけの 401、無効なトークンは `invalid_token` の 401、スコープ不足は `insufficient_scope` の 403）。出し分けに使う失敗の理由は、認証の差し込み口の型（`McpAuthFailureReason`）が最初から運ぶ。ハンドラを書き換えずに足せるよう、`remote-mcp-server-route` の設計で 401 応答の差し込み口を用意する。
  - **discovery を出すタイミング**: claude.ai は接続のたびに well-known を確認し、認可サーバーのメタデータを見つけたのに CIMD も DCR も無いと接続を拒否する。well-known と 401 のチャレンジは `remote-mcp-server-oauth` が全部そろった状態でだけ出す。
  - **要求スコープ**: `/_api/v3/mcp` が要求するスコープは、`remote-mcp-server-oauth` の protected-resource メタデータ・同意画面・401 のチャレンジが同じ値を使う。値は 1 か所で宣言する。スコープは、暫定の認証でもリリース時でも、既存のスコープ（`read:features:page` など）を使う。MCP 専用のスコープは作らない。既存のスコープは「`read` / `write`」と機能の領域の組み合わせで、ツールにもそのまま当てはまるためである。接続のときに求めるスコープは `read:features:page` である。
  - **ツールを使える条件**: あるツールを使えるのは、次の 3 つをすべて満たすときだけにする。(a) 管理者がツールごとに ON/OFF を切り替える設定があるときは、管理者がそのツールを MCP に出している。(b) 利用者に、そのツールを使う資格がある（閲覧専用の利用者は、書き込みを伴うツールを使えない。ツール呼び出しのたびに判定する）。(c) 連携が、そのツールに必要なスコープを許可されている。ツールの中では、これまでどおりページごとの権限も判定する。(c) の判定は、MCP エンドポイントの入口で 1 回行うのではなく、ツールの呼び出しごとに行う。それぞれのツールが、必要なスコープを既存のスコープから選んで宣言する（複数でもよい）。足りないときは 403（`insufficient_scope`）で、必要なスコープを示す。認可サーバーが発行できるスコープは、ツールが必要とするものだけに限る。書き込みのスコープは閲覧専用の利用者に、管理のスコープ（`admin`）は管理者でない利用者に、許可しない。初回リリースの 2 本はどちらも `read:features:page` を必要とし、発行できるスコープもこの 1 つだけなので、(a) の設定は作らず、スコープによって使えるツールが変わることも無い。別のスコープを必要とするツールを足す spec が、発行できるスコープを足す。(a) の設定は Future に挙げた。スコープをツールごとに新しく作ることはしない。
  - **有効化フラグ**: `/_api/v3/mcp` と認可サーバーのエンドポイントは、1 つのフラグ（`app:mcpEnabled`。「MCP 連携全体」を表す）で一緒に切り替える。`remote-mcp-server-route` がキーを定義し、`remote-mcp-server-oauth` は同じキーを読む。別のフラグは作らない。管理画面のスイッチも 1 つである。実際に応答するかどうかは、フラグが有効で、かつサイト URL が設定済みのとき、という 1 つの判定（`isMcpAvailable`）で決め、2 つの spec が同じ判定を使う。
  - **AccessToken モデル**: 発行トークンを既存の AccessToken に載せるかは未決（下記）。載せる場合、個人設定の一覧・全削除・期限切れ削除のジョブに影響し、`/_api/v3/mcp` では「連携から発行したトークン」だけを選り分ける必要がある。
  - **Basic 認証つきの環境**: プロキシで `/_api/v3/mcp`、well-known、`/oauth/token` を Basic 認証の対象から外すことが必須になる。代替手段は無い。

## Specs (dependency order)

- [ ] remote-mcp-server-route -- `POST /_api/v3/mcp` のマウント、既存 2 ツールの公開、有効化フラグ、回数制限、Activity 記録。この spec だけではリリースしない。実装は完了し、PR #12415（統合ブランチ `feat/remote-mcp-server` 向け）でレビュー中。マージしたら、この項目を完了にする。Dependencies: none
- [ ] remote-mcp-server-oauth -- OAuth 2.1 認可サーバー（well-known、authorize と同意画面、token、CIMD、連携中のアプリの一覧と失効）と `/_api/v3/mcp` の 401 チャレンジ。`remote-mcp-server-route` と合わせてリリースする。Dependencies: remote-mcp-server-route

## Future (brief はまだ作らない)

- **ディレクトリ掲載**: claude.ai の「人気のコネクタ」への掲載。審査要件の確認から始める。
- **書き込み系ツール**: `change-proposal` umbrella が将来の `change-proposal-mcp` として持つ。
- **Skills over MCP（Skills 拡張）**: 2026-11-24 に Claude と Claude Code で公開された MCP の拡張。SDK 2.4.0 は対応している。初回リリースの範囲には入れない。
- **管理者によるツールごとの ON/OFF**: 管理者が、MCP に出すツールを 1 つずつ切り替える設定。初回リリースの 2 本はどちらも読み取りで、同じ閲覧権限に従うので、初回リリースには入れない。入れるときは、`remote-mcp-server-route` の「ツールの一覧は GROWI の設定によらず同じ」（Requirement 3.9）を改める。書き込みを伴うツールを足すときに、あわせて入れるかを決める。
- **DCR 対応**: 下記の未決 1 で初回リリースに入れないと決めた場合、ここに残す。

## 未決の論点

1. **DCR（`POST /oauth/register`）に対応するか。** claude.ai・Claude Code・ChatGPT・VS Code は CIMD に対応している。Cursor と Gemini CLI は DCR が必須という第三者の報告がある。手動発行のトークンを受け付けないので、CIMD だけに対応した場合、これらのクライアントは接続する手段が無い。DCR は MCP 仕様 2026-07-28 で非推奨。推奨案は「初回は CIMD のみ。要望が出てから足す」。`remote-mcp-server-oauth` の要件で決める。
2. **OAuth で発行するアクセストークンの持ち方。** 案 A は既存の AccessToken に「どの連携から発行したか」の参照を足す（`/_api/v3/mcp` の認証が、参照を持つトークンだけを選り分ける。発行トークンは、同じスコープを要求する REST API でも通る）。案 B は OAuth 専用の Prisma モデル（発行トークンを `/_api/v3/mcp` 専用に閉じられる）。`/_api/v3/mcp` は暫定の認証の時点から `accessTokenParser` を使わないので、どちらの案でも同 parser の約束は変わらない。推奨案は B。「認可サーバーが発行したトークンだけを受け付ける」という決定に、そのまま沿うためである。`remote-mcp-server-oauth` の要件で決める。
3. ~~Basic 認証つき環境向けのプロキシ除外設定を、どこに書くか。~~ 管理画面には表示せず、手順の文書も作らないと決めた（2026-12-14）。外すパスの一覧は、`remote-mcp-server-oauth` の requirements.md の Boundary Context に記録する。GROWI.cloud で提供するときは、運用の担当者にこのパスを伝える。
4. ~~`remote-mcp-server-route` を単独でリリースしない方法。~~ 統合ブランチ `feat/remote-mcp-server` の運用で守ると決めた。`remote-mcp-server-oauth` が揃うまで master へ入れない。管理画面の項目を隠す仕組みは作らない。

---
_Updated: 2026-12-16. スコープは既存のものを使い、判定をツールの呼び出しごとに行うと決めた（2026-12-14 の「MCP 専用のスコープに替える」を取り消した）。Prior: 2026-12-14. ツールを使える条件を 2 spec の接点に足した。Prior: 2026-11-27. MCP サーバーを `@mastra/mcp` から SDK の直接利用に改め、Future に Skills 拡張を足した。Prior: 2026-11-25. MCP エンドポイントのパスを `/mcp` から `/_api/v3/mcp` に変えた（wiki のページのパスと衝突しないため）。Prior: 2026-11-24. リリース時の `/_api/v3/mcp` は認可サーバーが発行したトークンだけを受け付ける、と決めた。手動発行のトークンを代替手段として残す決定を取り消し、2 spec の接点と未決 1・2 を合わせて直した。Prior: 2026-11-24. discovery で作成。_
