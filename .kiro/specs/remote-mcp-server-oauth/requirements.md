# Requirements Document

## Project Description (Input)

umbrella `remote-mcp-server` の sub-spec。背景・範囲・制約の詳細は [brief.md](./brief.md)、調査で確かめた事実は [research.md](../remote-mcp-server/research.md) にある。

**誰が困っているか**: claude.ai などの MCP クライアントから GROWI に接続したい利用者と、その利用者に接続方法を案内する管理者。

**現状**: GROWI は OAuth の認可サーバーの機能を持たず、`/.well-known/*` のルートも無い。`remote-mcp-server-route` の `/_api/v3/mcp` は、暫定として手動発行のアクセストークンで認証し、未認証のリクエストにはチャレンジなしの 401 を返す。そのため利用者は、GROWI の個人設定でアクセストークンを発行し、MCP クライアントのリクエストヘッダーに貼る必要がある。claude.ai のカスタムコネクタの既定の手順（URL を入れて「今すぐサインイン」）では接続できず、リクエストヘッダーの指定は一部の組織でしか使えないベータ機能である。

**何を変えるか**: GROWI 本体が OAuth 2.1 の認可サーバーを兼ねる。

- 利用者が claude.ai の「カスタムコネクタを追加」に `https://<site>/_api/v3/mcp` を入れ、既定の設定のまま進むと、GROWI のログイン画面と同意画面を経て接続が完了する。
- 接続後、Claude はその利用者の閲覧権限の範囲で wiki を検索・閲覧できる。
- 利用者は、GROWI の設定画面で連携中のアプリを確認し、失効できる。
- `/_api/v3/mcp` は、認可サーバーが発行したトークンだけを受け付ける。手動発行のアクセストークンは受け付けない。

そのために、well-known の 2 つのメタデータ、`/oauth/authorize` と同意画面、`/oauth/token`、CIMD によるクライアントの確認、連携中のアプリの一覧と失効を作り、`/_api/v3/mcp` の認証と 401 の応答を、`remote-mcp-server-route` が用意した差し込み口を使って入れ替える。`/_api/v3/mcp` のツールと、利用者を特定したあとの処理は変更しない。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
