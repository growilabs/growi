# Requirements Document

## Project Description (Input)
`change-proposal` umbrella の sub-spec。外部の AI クライアントが、GROWI に組み込まれた MCP サーバー（Remote MCP server）の道具（tool）を呼んで、Change Proposal を作れるようにする入口。

- **困っている人**: Claude Desktop などの外部の AI クライアントを GROWI の MCP サーバーにつないで使う利用者。
- **今の状況**: GROWI の MCP サーバーの道具は、ページの検索と本文の取得という読み取りだけである。外部の AI に GROWI のページを書き換えさせるには、ページを直接書き換える外部の `@growi/mcp-server` の `editPage` を使うしかなく、Change Proposal の承認・適用・取り消しの仕組みを通らない。Change Proposal を作れる入口は、GROWI の AI チャット（`change-proposal-ai-agent`）だけである。
- **変えたいこと**: 外部の AI が、MCP の道具から Change Proposal を作れるようにする。
  - REST API を呼ぶのと同じく、アクセストークンの持ち主を Proposal 作成者として、core の作成を直接呼ぶ。Proposal 作成元は `mcp` とする（`change-proposal-core` の research.md の決定: Proposal 作成元は、入口の spec が自分で決める）。
  - `change-proposal-ai-agent` の保留の判定（利用者の文と、会話ごとに AI が読んだページの記録による確認）は使わない。何を書くかの責任は、REST API と同じく、利用者とその AI の側にある。
  - 作れる Change オペレーションは編集・新規作成・移動。編集は、`change-proposal-ai-agent` と同じ `@growi/core` の「置き換えの指示から本文を組み立てる」関数を使う。

前提と制約:
- 道具の登録は `remote-mcp-server-route` の仕組みに乗る。この仕組みは `feat/remote-mcp-server` ブランチにあり、`dev/8.1.x` にはまだ合流していない。
- spec は `dev/8.1.x` で書く。実装は、`feat/remote-mcp-server` が `dev/8.1.x` に合流してから行う。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
