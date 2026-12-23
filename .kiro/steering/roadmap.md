# Roadmap

リポジトリ全体のロードマップ。プロジェクト横断的なマイルストーンや方針をここに記す。リポジトリ全体に共通する公式な roadmap はまだ確立されていないため、現時点の中身は**複数 spec にまたがるイニシアチブの索引**である。

## ここに書くもの / 書かないもの

- **書く**: **進行中の**、複数 spec にまたがるイニシアチブ（umbrella spec、または flagship spec を持つファミリー）を 1 行だけ。
- **書かない**: 決定事項・未決の論点・実測値・PR 番号・実装ファイルパス。これらは各イニシアチブ側（umbrella の `roadmap.md`、flagship の `brief.md`、各 spec の `spec.json`）が一次情報源として持つ。ここに写すと二重管理になり、必ず片方が古くなる。
- **書かない**: 完了したイニシアチブ。**完了した時点でここから消す。** 何をやったかの記録は各 spec 側（`spec.json` の `increment_note`、flagship の `brief.md`）に残るので、roadmap に完了済みの行を積む理由が無い。
- **書かない**: 単発の spec（`drawio`、`g2g-import-conflict-detection` など）。完了・未完了を問わずイニシアチブではないので、状態は各 spec 側に残す。

## 新しいイニシアチブを足すとき

複数の spec に分ける取り組み（`/kiro-discovery` で複数の spec に分解した場合など）の roadmap は、このファイルではなく、umbrella spec の `roadmap.md`（`.kiro/specs/<umbrella>/roadmap.md`）に書く。このファイルには、下の表に 1 行足すだけにする。`kiro-discovery` スキルの手順は、このファイルに roadmap を書くよう指示するが、このリポジトリでは umbrella 側に書く。

- **形式は既存の umbrella に合わせる。** `.kiro/specs/change-proposal/` の `spec.json` と `roadmap.md` を見本にする。
- **umbrella の `spec.json`**: `kind` を `"umbrella"` にし、`sub_specs` に sub-spec の名前を並べる。`approvals` の各項目には `delegated_to_sub_specs: true` を付ける。
- **umbrella の `roadmap.md`**: 冒頭に「本ファイルは umbrella spec `X` 内の sub-spec 進行管理。リポジトリ全体の roadmap は `.kiro/steering/roadmap.md` を参照すること」と書く。節は Overview / Approach Decision / Scope / Constraints / Boundary Strategy / Specs (dependency order) の順に置く。
- **未決の論点は umbrella が持つ。** 結論を出さずに、独立した節として残す。sub-spec に移すのは、どの spec が受け持つかが決まったものだけにする。
- **sub-spec の `brief.md`** には `**Parent**: umbrella spec X` と書き、参照先をこのファイルではなく umbrella の `roadmap.md` に向ける。
- **roadmap の数値を直したら、sub-spec の `brief.md` も確かめる。** 同じ数値が brief にも書かれていることがある。

## Umbrella Specs

大型イニシアチブは umbrella spec 内に自身の sub-spec roadmap を持つ。詳細は各 umbrella の `roadmap.md` を参照すること。

| Umbrella spec | Status | Sub-spec roadmap |
|---|---|---|
| [growi-vault](../specs/growi-vault/) | resilience / reconcile 完了、page-placement はタスク 1〜8 を実装（最後の検証の前）、ha は brief 段階 | [roadmap.md](../specs/growi-vault/roadmap.md) |
| [editor-commands](../specs/editor-commands/) | spec 整備中（slash-command は tasks 生成済み、extended-elements / selection-palette は WIP） | [roadmap.md](../specs/editor-commands/roadmap.md) |
| [ai-usage](../specs/ai-usage/) | sub-spec 3 本（計測の中核・GROWI.cloud 連携・fair-use 上限）に分割。計測の中核は tasks 承認済み | [roadmap.md](../specs/ai-usage/roadmap.md) |
| [i18n](../specs/i18n/) | sub-spec 2 本（検出ゲート・コミュニティ翻訳導線）は実装完了。翻訳ファイル構成の整理方式（namespace 再編かコンパイラ移行か）が未決のまま残っており、umbrella はその判断待ちで継続中 | [roadmap.md](../specs/i18n/roadmap.md) |
| [comment-reactions](../specs/comment-reactions/)（絵文字イニシアチブ: コメントリアクション → Slack カスタム絵文字） | コメントリアクションは実装完了。Slack カスタム絵文字は未着手（別 spec）。絵文字基盤を独立パッケージへ出す構想あり | [brief.md](../specs/comment-reactions/brief.md) |
| [change-proposal](../specs/change-proposal/) | sub-spec 3 本のうち core と viewer は実装完了。ai-agent は spec を今の core に合わせ直して tasks まで承認済み、実装は未着手。承認者の機能の公開は、承認者向けの画面（デザイナーとの連携待ち）と ai-agent の承認者を指定する入口を待つ | [roadmap.md](../specs/change-proposal/roadmap.md) |
| [attachment-search](../specs/attachment-search/) | 抽出サービス（Node 版に書き直し済み）と索引づくりの 2 本は実装中、検索画面は要件定義の段階 | [roadmap.md](../specs/attachment-search/roadmap.md) |
| [remote-mcp-server](../specs/remote-mcp-server/) | sub-spec 2 本（MCP ルート・OAuth 認可サーバー）に分割。MCP ルートは実装完了（PR #12415。統合ブランチ `feat/remote-mcp-server` 向けで、単独ではリリースしない）、OAuth 認可サーバーは brief 段階 | [roadmap.md](../specs/remote-mcp-server/roadmap.md) |

---
_Updated: 2026-12-09. remote-mcp-server の行を、MCP ルートの実装完了に合わせた。change-proposal の行を実態（ai-agent は spec を今の core に合わせ直して tasks まで承認済み、承認者向けの画面はデザイナーとの連携待ち）に合わせた。Prior: 2026-12-04. 複数 spec に分ける取り組みを足すときの手順（roadmap は umbrella 側に書く）を「新しいイニシアチブを足すとき」の節として足した。comment-reactions・change-proposal・attachment-search の行を各 spec.json の段階に合わせた。attachment-search の行からは、本文の方針に反していた PR 番号を消した。Prior: 2026-11-25. remote-mcp-server の行を進捗（MCP ルートは design 生成済み）に合わせた。Prior: 2026-11-24. GROWI 本体に MCP サーバーを組み込む umbrella `remote-mcp-server` の行を足した。Prior: 2026-11-18. change-proposal の行から、承認者の amend spec の記載を消した（core に戻して削除済み）。Prior: 2026-11-16. change-proposal の行を実態（core 実装完了、ai-agent・viewer は実装中、承認者の amend spec は tasks 生成済み）に、ai-usage の行を計測の中核の進捗（tasks 承認済み）に合わせた。Prior: 2026-10-20. AI などからの書き込みを Change Proposal という単位で扱う umbrella `change-proposal` の行を足した。Prior: 2026-09-25. i18n の行を実態に合わせて更新した（前回記載時は「sub-spec 2 本とも brief 段階」だったが、実際には `i18n-key-audit` は全タスク完了、`i18n-community-translation` は実装完了かつクリーンアップ済みまで進んでいた）。翻訳ファイル構成の整理方式が未決のまま残っているため、行自体はまだ削除せず継続中として残した。Prior: 2026-08-07. 完了済みの activity log ファミリー（`activity-log` / `activity-log-snapshot` / `activity-log-snapshot-viewer`、3 spec とも master にマージ済み）の節を削除した。PR 番号・実装ファイルパス・将来課題は各 `spec.json` の `increment_note` と flagship の `brief.md`（関心マップ）に既にあり、そこにしか無かった「spec 分割・改名の経緯」は削除前に flagship の brief へ移設済み。あわせて footer に溜まっていた編集履歴を落とし、「ここに書くもの / 書かないもの」を本文の方針として明示した。_
