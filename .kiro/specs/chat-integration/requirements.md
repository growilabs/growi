# Requirements Document

## Project Description (Input)

### 誰が困っているか

GROWI を self-host している運用者と、GROWI をチャットから使うチーム。

### 今どうなっているか

`apps/slackbot-proxy`（以下 Gen 1）は GROWI と Slack をつなぐ中継サーバで、次の 3 つを担っている。

- GROWI から Slack の channel への通知
- Slack のスラッシュコマンドからの検索・ページ作成
- **複数の GROWI 対 複数の Slack workspace を 1 台でさばくハブ機能**（Gen 2 でも核心）

行き詰まっているのは次の 3 点。

- **Slack にしか対応していない。** `@slack/oauth` / `@slack/web-api` / Block Kit がコードベース全域に
  散らばっており、Mattermost・Discord・Microsoft Teams・Chatwork を足す余地が無い。
  GROWI 本体側も `packages/slack` を通じて Slack Block Kit をそのまま組み立てているので、
  Slack 依存は proxy だけの問題ではない。
- **どのチャットサービスでも公式アプリになっていない。** 運用者が自分で Slack App を作る必要がある。
- **private channel への投稿に事前準備が要る。** bot を招待しておくことが前提になっている
  （`join-to-conversation` ミドルウェアが存在する理由）。

### 何を変えるか

Slack 専用の中継サーバを、**複数のチャットサービスに対応した中継サーバ**（以下 Gen 2）へ作り直す。
作るものは 3 つに分かれる。

1. **中継サーバ本体（`apps/chat-integration-proxy`）** — 各チャットサービスとのやり取り
   （OAuth、webhook の検証、ネイティブなメッセージ形式への変換、分散ロック）を
   Vercel Chat SDK（`chat` + adapters、MIT）に任せる形で作り直す。
   GROWI 独自の関係管理 — 1 workspace 対 N GROWI のルーティング、トークンのペア、チャンネル単位の権限 —
   は Chat SDK では代替できないので、Gen 2 でも自前で持ち続ける。
2. **チャットサービスに依存しないメッセージ形式（`@growi/chat`、名前は仮）** — Slack Block Kit を置き換える。
   `packages/slack` は Gen 1 用のレガシーとして凍結する。
3. **GROWI 本体側の置き換え** — 本体がその中立形式を出す側になる。
   `growi-uri-injector` の Delegator ツリーは役目を終え、GROWI URI の埋め込みは中立形式側のメタデータへ移す。
   **工数はここに最も集中する。**

### 前提

**Gen 2 は完全なスクラッチ開発とする。Gen 1 との後方互換は取らない。段階的な移行も考えない。**
既存のデータモデル・プロトコル・依存ライブラリのいずれにも縛られない。

**Gen 1 の実装には手を入れない。** Gen 1 と Gen 2 はしばらく併存し、既存の利用者は Gen 1 を使い続ける。

### discovery で確定済みの決定

根拠は同じディレクトリの `brief.md` にある。

| # | 決定 |
|---|---|
| 1 | **データベースは PostgreSQL。** Chat SDK が必須とする state adapter に公式の `pg` 実装があり、MySQL 実装が無いため。Gen 1 の MySQL + TypeORM 0.2.45 からは離れる |
| 2 | **Microsoft Teams はサポートする。** 運用者ごとに Azure Bot 登録が要る点は変えられないので、手順をどこまで用意するかだけが残る |
| 3 | **複数 GROWI にまたがる検索結果は、proxy が Reciprocal Rank Fusion（RRF）で 1 本のリストに統合する。** LLM は使わない。これにより検索結果は整形済みの表示物ではなく**構造化データ**で proxy へ返すことが確定した |
| 4 | **`create-page` は決まったコマンドのまま作り直す。** LLM は使わない。自由な文章の依頼からのページ作成は、GROWI の AI Agent への依頼（`agent`。Requirement 15）が受け持ち、会話を要約したページを依頼した本人として作る（Requirement 5） |
| 6 | **proxy と GROWI がお互いを本物だと確認する方法は RFC 9421 HTTP Message Signatures + Ed25519（非対称鍵）。** 公開鍵は最初の紐付けのときに相手へ登録する。Gen 1 の固定文字列トークン 2 本は使わない |
| 7 | **接続方向は proxy から GROWI へ**（Gen 1 と同じ）。GROWI 側から常時接続を張る案は採らない。閉域ネットワークは「proxy と GROWI をどちらも閉域に置き、外部からの通信を proxy だけに通す」構成で満たし、これを名前の付いた推奨デプロイ構成として設計・文書化する |
| 8 | **Gen 1 と Gen 2 は GROWI 本体で同時に有効にできる**（ブリーフの案 1）。利用者は好きなタイミングで乗り換えられる |

なお、対応するチャットサービス・作る機能の範囲・チャット利用者と GROWI ユーザーの対応づけは、
本書の Boundary Context と Requirement 1 / 7 で確定させた。

### まだ決めていないこと

| # | 未決の論点 |
|---|---|
| 5 | **各チャットサービスの公式アプリ審査を通すかどうか。** 技術ではなく審査・組織の問題（Slack App Directory、Discord verified bot、Teams AppSource）。Gen 2 の技術スコープから外して別トラックにするのが妥当か |
| 6-a | **決定 6 のうち、署名を何で実装するか。** RFC 9421 + Ed25519 という方式は確定しているが、`http-message-signatures`（総リリース 10 本）をそのまま使うか、RFC 8941 Structured Fields の正準化だけ薄く自前で書いて署名・鍵管理は `jose` に載せるかが未決。検証コードの範囲が変わるので要件フェーズで決める。**暗号そのものは自前で書かない** |
| 7-a | **決定 7 の「どのサービスが proxy への外部からの接続を必要とするか」の確定。** Discord のアダプタが、外部から届くエンドポイントを開けずにスラッシュコマンドとボタンを受けられるかが未確認。受けられないなら、閉域構成で外部から通す経路が Teams だけでなく Discord にも要る |
| M | **Mattermost のアダプタを引き取って保守するか。** `chat-adapter-mattermost` はメンテナ 1 名・4 リリースの有志作で、対応する 4 サービスのうちここだけが公式アダプタではない。実際に GROWI からの通知経路で動かして、fork 保守の現実味を測ってから決める |

### 要件フェーズで扱う必要があるリスク

`brief.md` の 2.4 に詳しい。

- Chat SDK のリリース頻度が高い（約 8 か月で 54 リリース）。バージョン完全固定と、薄い facade で包んで
  影響を 1 モジュールに閉じ込めることを設計判断として明記する
- Teams は「Webhook URL を貼るだけ」の導入方法が 2026-05 に廃止済みで、運用者ごとに Azure Bot 登録が要る


---

## Introduction

この文書は、Slack 専用の中継サーバ（Gen 1）を複数のチャットサービスに対応した中継サーバへ作り直すにあたって、
**利用者と運用者から見て何ができるようになるか**を定める。

前提・確定済みの決定・まだ決めていないことは上の Project Description に、その根拠は同じディレクトリの
`brief.md` にある。技術的な選択（どのデータベースを使うか、相手の確認にどの標準を使うか、
各チャットサービスとのやり取りをどのライブラリに任せるか）は既に確定しているが、それらは design で扱う。
ここでは確定した選択が**利用者と運用者に何をもたらすか**だけを書く。

以下、中継サーバを **chat-integration proxy**、GROWI 本体を **GROWI application** と呼ぶ。
依頼した本人にだけ返事を届ける手段として、次の 2 つを区別する。

- **本人にだけ見えるメッセージ**: チャンネルやスレッドの中に出るが、依頼した本人にしか見えないメッセージ（Slack の ephemeral message など）
- **本人への DM**: chat-integration の bot と、依頼した本人との 1 対 1 の会話に送るメッセージ

また、依頼した本人だけに向けた返事（登録コード、アカウントの紐付けの URL と案内、許可されていないことの案内、エラー、引数の聞き返し、検索の結果など）を **本人に宛てた返事** と呼ぶ。

## Boundary Context

### In scope

- **対応するチャットサービスは Slack・Mattermost・Discord・Microsoft Teams の 4 つ**
- Gen 1 の利用者向け機能の作り直し — 通知（管理者が設定するもの・編集した人が指定するもの）、
  複数 GROWI をまたぐ検索、ページ作成、GROWI の URL の展開、ヘルプ
- GROWI の AI Agent への依頼
- チャットの利用者と GROWI ユーザーの紐付け（1 人の GROWI ユーザーに複数サービスのアカウント）
- 1 つのチャット workspace に複数の GROWI が紐づくときの振る舞い
- chat-integration proxy と GROWI application が相手を本物だと確認する仕組み（最初の紐付けと、
  リクエストごとの確認、鍵の入れ替え）
- チャンネル単位のコマンド権限
- 本人に宛てた返事（検索の結果を含む）を、本人にだけ見えるメッセージか本人への DM で届けること
- 閉域ネットワークでの運用構成と、その導入手順
- Gen 1 との同時有効化

### Out of scope

- **Chatwork と Google Chat への対応** — 今回の対応先に含めない。Chatwork は thread も対話的な入力部品も
  持たないため、代わりの手段の設計が他の 4 つと大きく異なる
- **各チャットサービスの公式アプリ審査**（決定 5）— 審査要件も期間もサービスごとに違い、実装ではなく
  申請の作業。別トラックで扱う
- **複数 GROWI の検索結果を LLM で関連度順に並べ替えること**（決定 3）— 交互に並べる形を既定とする
- **検索結果の要約** — 本文の取得が必要になり、ある GROWI が他の GROWI を読む手段が要る
- **Gen 1 の実装の変更** — Gen 1 には手を入れない
- **チャットサービス側の制約そのものの解消** — bot が参加していないチャンネルへ投稿できないこと、
  そのチャンネルの会話履歴を取得できないことは Gen 2 でも変わらない。本書が定めるのは、
  そうなったときに何が必要かを利用者に示すことである
- **検索の結果などをチャンネルに共有する専用の操作** — 共有したい人はページの URL を貼る。何を誰に見せるかは要件 6（URL の展開）が決める
- **GROWI の AI Agent そのもの** — 道具、指示文、言語モデルの選び方、利用量の記録の区分は変えない。`agent` は AI Agent を使う側に徹する
- **AI Agent に書き込みの道具を足すこと** — 既にあるページの編集を AI に任せる依頼はしない。ページの作成は `create-page` と同じ処理で、本人を作成者として行う
- **`agent` の答えの少しずつの書き出し** — できあがった答えをまとめて届ける
- **GROWI の AI を有効にする設定と、言語モデルの設定** — 既存の管理画面のままとする
- **要約したページを作る前に本人の確認を取ること、変更の提案（Change Proposal）として出すこと** — 確認は取らず、作成中（WIP）のページとして作る
- **スラッシュコマンドからの `agent`** — 依頼の発言の id も返信の根元も無く会話の鍵が作れないので、受けない
- **Discord の DM からの `agent` の依頼** — Discord の DM はどの workspace にも属さず、対象の GROWI が決まらないので、受けない
- **管理者が決める `agent` の利用回数の上限** — 同じ人の依頼を同時に 1 件までにすることだけを行う
- **Slack の AI アプリの画面の付属の機能** — 画面を開いたときの依頼の例の表示、利用者が見ているものの通知、止めるボタンへの対応は扱わない

### Adjacent expectations

- **GROWI application の権限判定** — ページの閲覧・作成の可否は GROWI application が判定する。
  chat-integration proxy は独自の権限判定を持たない
- **GROWI application の検索** — 各 GROWI の既存の検索をそのまま使う。本 spec は検索の仕組みに手を入れない
- **GROWI application の監査ログ** — チャット経由の操作（`agent` によるページの作成を含む）も他の操作と同じように記録されることを期待する。
  本 spec は記録の仕組みを作らない
- **GROWI の AI Agent の閲覧権限** — 依頼した利用者の閲覧権限で読める内容だけを使うことを期待する（既存の道具がそう動く）
- **チャットのアカウントと GROWI ユーザーの対応表** — chat-integration proxy は持たない（要件 7.8）。`agent` の続きの会話の対応づけも、この制約の中で行う
- **チャットサービスの会話の履歴の制限** — サービスや配布の形によって、読める件数や頻度が限られることは解消しない。限られたときの振る舞いだけを定める（要件 5.16・5.17）
- **`packages/slack`** — Gen 1 用として凍結する。本 spec は変更しない
- **bot から本人への DM** — 各チャットサービスが bot から本人への DM を許していることを期待する。
  利用者が bot からの DM を受け取らない設定にしている場合は、要件 1.11 の扱いになる
- **本人への返事の届け方** — `agent` の答えも、要件 1.6〜1.13 の本人に宛てた返事の仕組み（`PrivateReplier`）で届ける。`agent` は、その上に「依頼の処理が終わった後で届けること」を足す
- **本人にだけ見えるメッセージの消え方** — そのサービスの仕様上、利用者の画面から消えることがある
  （Slack では再読み込みで消える）。本書はそれを防がない

## Requirements

### Requirement 1: 複数のチャットサービスへの対応と、サービスごとの機能差

**Objective:** As a GROWI を self-host する運用者, I want 自分たちが使っているチャットサービスで GROWI 連携を使えること, so that GROWI に合わせてチャットサービスを選び直さずに済む

#### Acceptance Criteria

1. The chat-integration proxy shall Slack・Mattermost・Discord・Microsoft Teams のそれぞれに対して、本書の他の要件が定める機能を提供する
2. Where あるチャットサービスが、ある機能に必要な仕組み（対話的な入力部品、会話履歴の取得、投稿されたリンクの通知）を持たない, the chat-integration proxy shall その仕組みを使わない代わりの手段でその機能を提供するか、そのサービスではその機能を使えないことを利用者に示す
3. When 運用者があるチャットサービスとの連携を設定した, the chat-integration proxy shall そのサービスで使える機能と使えない機能を運用者に示す
4. If あるチャットサービス向けの処理が想定外に失敗した, then the chat-integration proxy shall 他のチャットサービスの処理を継続する
5. The 導入ドキュメント shall チャットサービスごとに、運用者が事前に用意しておく必要があるものを示す
6. The chat-integration proxy shall 本人に宛てた返事を、依頼した本人以外のチャンネル参加者が読める形で投稿しない
7. Where 依頼が行われた場所で、そのサービスが本人にだけ見えるメッセージを出せる, the chat-integration proxy shall 本人に宛てた返事を、依頼が行われた場所に本人にだけ見えるメッセージとして届ける
8. Where 依頼が行われた場所で、そのサービスが本人にだけ見えるメッセージを出せない、またはそのサービスの仕様でその場所には表示されないことが分かっている, the chat-integration proxy shall 本人に宛てた返事を本人への DM で届ける
9. If 本人にだけ見えるメッセージを出そうとして失敗した, then the chat-integration proxy shall 同じ返事を本人への DM で届け直す
10. When 本人に宛てた返事を本人への DM で届けた, the chat-integration proxy shall 返事の内容を含まない形で、返事が DM に届いたことを依頼が行われた場所で本人が分かるようにする
11. If 本人にだけ見えるメッセージでも本人への DM でも届けられなかった, then the chat-integration proxy shall 返事の内容を含まない形で、届けられなかったことと、本人が取れる操作（bot からの DM を受け取れるようにする など）を依頼が行われた場所に示す
12. If 本人にだけ見えるメッセージでも本人への DM でも届けられなかった, then the chat-integration proxy shall 届けられなかったこと・対象のサービス・理由を、運用者が後から確認できる形で記録する
13. The chat-integration proxy shall 本人への DM で届けた返事を、本人がそれだけを読んで、どの場所での何の依頼に対する返事かを分かる形にする
14. The chat-integration proxy shall 次の返事を要件 1.6〜1.13 に従って届ける: GROWI との紐付けの登録コード、アカウントの紐付けの URL、紐付けが必要であることの案内、そのチャンネルでは許可されていないことの案内、コマンドの実行に失敗したことの案内、引数の聞き返し、本人にだけ返す管理コマンドの返事
15. When 本人に宛てた返事を本人への DM で届けた, the chat-integration proxy shall その返事の内容を、依頼が行われた場所に届ける場合と同じにする（どの場所の何の依頼への返事かを示す見出しを除く）
16. While 引数の聞き返しを本人への DM で届けた, when 本人がその聞き返しに答えた, the chat-integration proxy shall その答えを元の依頼の引数として受け付ける
17. The chat-integration proxy shall 運用者に示すサービスごとの機能（要件 1.3）として、本人に宛てた返事が依頼が行われた場所に届くか、本人への DM になるかを示す
18. The 導入ドキュメント shall チャットサービスごとに、本人への DM を送るために bot に必要な権限を示す
19. Where あるチャットサービスで、本人にだけ見えるメッセージを出すために bot に追加の権限が要る, the 導入ドキュメント shall その権限と、与えない場合は本人に宛てた返事が本人への DM で届くことを示す
20. The chat-integration proxy shall 運用者に示すサービスごとの機能（要件 1.3）として、`agent` の答えが届く場所、続けてやり取りできる場所の有無、会話の要約が使えるか、使える場合に読める範囲が限られるかを示す
21. The 導入ドキュメント shall Slack の AI アプリの画面を使うために Slack アプリに要る設定と権限を示す
22. Where Teams で、利用者が bot との 1 対 1 の会話に書き込むために、アプリを個人の範囲にも入れる必要がある, the 導入ドキュメント shall その導入の手順を示す
23. The GROWI application shall 運用者に示すサービスごとの機能（要件 1.3）を管理画面に示すとき、サービス・機能・対応の程度を、管理者が意味を理解できる言葉で示す
24. If 管理画面が、知らないサービス・機能・対応の程度の値を受け取った, then the GROWI application shall その値をそのまま示し、その行を欠落させない

### Requirement 2: GROWI からチャットへの通知

**Objective:** As a GROWI を使うチームのメンバー, I want ページの変更をふだん使っているチャットのチャンネルで受け取ること, so that GROWI を開かなくても更新に気づける

#### Acceptance Criteria

1. When 管理者が設定したパス条件に一致するページで、ページ作成・ページ編集・ページ削除・ページ移動・いいね・コメント のいずれかが起きた, the GROWI application shall 設定されたチャンネルへ、そのページへのリンクと、操作した人を含む通知を投稿する
2. When 編集した人がページの保存時に通知先のチャンネルを指定した, the GROWI application shall 指定されたチャンネルへ通知を投稿する
3. While 通知の対象が、誰でも閲覧できるわけではないページである, the GROWI application shall 通知にページ本文を含めない
4. If 通知先のチャンネルに bot が参加していないために投稿できなかった, then the chat-integration proxy shall 投稿できなかったこと・対象のチャンネル・投稿できるようにするために必要な操作 を運用者が後から確認できる形で記録する
5. If 通知先のチャットサービスが応答しなかった, then the GROWI application shall ページの作成・編集・削除・移動そのものは完了させる
6. When 1 つの GROWI に複数のチャットサービスが紐づいている, the GROWI application shall 設定された全ての宛先へ通知を投稿する
7. While GROWI にチャット連携が 1 つも無い（解除済みで保持期間中のものも無い）, the GROWI application shall 通知の定期処理で、送信待ちの通知と掃除の対象を探す問い合わせを行わず、連携の有無を確かめる問い合わせを 1 プロセスあたり 10 分に 1 回以下に抑える
8. When ある GROWI のプロセスが通知を書き留めた, the GROWI application shall そのプロセスで次に動く通知の定期処理で、連携が無いと覚えている答えが残っていても、送信待ちの通知を探して送る処理を飛ばさない
9. If 通知を書き留めたプロセスが、その通知を送る前に止まった, then the GROWI application shall ほかのプロセスで、連携の有無について覚えている答えの期限（10 分）が切れた後に最初に動く通知の定期処理で、送信待ちの通知を探して送る（定期処理は 5 分に 1 回なので、書き留めてからおよそ 15 分以内）
10. When GROWI application が通知を書き留めた, the GROWI application shall 通知の定期処理を待たずに、その通知を送り始める
11. The GROWI application shall 通知の定期処理を 5 分に 1 回動かし、送っている途中で止まった通知を、止まってから 10 分以内に取り直して送る
12. While 保存時の通知先を選ぶ部品が表示されている, the GROWI application shall 選べるチャンネルの数にかかわらず、保存の操作欄の高さと、ほかの部品の並びを変えない
13. The GROWI application shall 保存時の通知先を選ぶ部品に、選択中のチャンネルの件数を、選択肢を開かなくても分かる形で示す
14. When 編集した人が通知先の選択肢を開いた, the GROWI application shall チャンネルを workspace ごとにまとめ、チャンネルの数が多くても選択肢の領域が画面からはみ出さず、中をスクロールして選べるようにする
15. When 管理者が管理画面で、設定済みの通知先の削除を求めた, the GROWI application shall その通知先を削除する
16. When 通知先を削除した, the GROWI application shall 以降、その通知先（チャンネルとページのパス条件の組）へは通知を投稿しない
17. If 通知先の配信イベントが 1 つも選ばれていない, then the GROWI application shall その通知先を保存せず、配信イベントを 1 つ以上選ぶ必要があることを示す

### Requirement 3: 複数の GROWI をまたぐ検索

**Objective:** As a 複数の GROWI を使っているチームのメンバー, I want チャットから 1 回検索するだけで全ての GROWI の結果を見られること, so that どの GROWI に書いたか思い出せなくても探せる

#### Acceptance Criteria

1. When 利用者が検索コマンドを実行した, the chat-integration proxy shall そのチャンネルに紐づく全ての GROWI へ同じ検索語を送る
2. When 紐づく全ての GROWI から結果が返った, the chat-integration proxy shall 各 GROWI の上位から順に交互に取り出して並べた 1 本のリストとして利用者に示す
3. The chat-integration proxy shall 結果が複数の GROWI から混ざるときは結果の各行に、どの GROWI の結果かを示し、1 つの GROWI の結果だけのときはその GROWI の名前を一覧に 1 回だけ示す
4. If 定められた待ち時間の内に応答しなかった GROWI があった, then the chat-integration proxy shall 間に合った GROWI の結果を利用者に示したうえで、応答しなかった GROWI を名前付きで示す
5. If 紐づく全ての GROWI が待ち時間の内に応答しなかった, then the chat-integration proxy shall 結果が得られなかったことと、応答しなかった GROWI を利用者に示す
6. The GROWI application shall 検索を実行した利用者に対応する GROWI ユーザーの閲覧権限を適用した結果だけを返す
7. If 検索を実行した利用者に対応する GROWI ユーザーが紐付いていない, then the GROWI application shall 誰でも閲覧できるページだけを結果に含める
8. Where 運用者が GROWI ごとの重みを設定した, the chat-integration proxy shall 重みの大きい GROWI の結果をより上位に配置する
9. The GROWI application shall 検索結果を、順位・パス・タイトル・URL・更新日時を個別に取り出せる形で返す
10. When 利用者が検索コマンドを実行した, the chat-integration proxy shall 検索の結果の一覧を要件 1.6〜1.13 に従って、検索した本人にだけ届ける
11. The chat-integration proxy shall 結果の注記（応答しなかった GROWI、紐付けが必要な GROWI、エラーを返した GROWI、結果が得られなかったこと）を、結果の一覧と同じく本人にだけ届ける
12. When 利用者が検索コマンドを実行した, the chat-integration proxy shall 結果が届くまでの間、検索を受け付けたことを本人が分かるようにする
13. The chat-integration proxy shall 検索を受け付けたことの表示と、DM に届いたことの表示に、検索の結果と注記を含めない
14. The chat-integration proxy shall 結果の並べ方と注記の内容（要件 3.2〜3.5・3.8）を、結果が依頼が行われた場所に届くか本人への DM に届くかによって変えない

### Requirement 4: チャットからのページ作成

**Objective:** As a チャットで議論しているチームメンバー, I want 話の内容をその場で GROWI のページにできること, so that チャットに流れて消えるのを防げる

#### Acceptance Criteria

1. When 利用者がページ作成のコマンドを実行した, the chat-integration proxy shall ページのパスと本文を入力する手段を利用者に示す
2. When 利用者がパスと本文を確定した, the GROWI application shall そのパスにページを作成し、作成されたページへのリンクを利用者に返す
3. The 作成されたページ shall 作成者として、操作した利用者に紐付いた GROWI ユーザーを記録する
4. If 操作した利用者に対応する GROWI ユーザーが紐付いていない, then the GROWI application shall ページを作成せず、紐付けの手順を chat-integration proxy 経由で利用者に返す
5. If 紐付いた GROWI ユーザーがそのパスへページを作成する権限を持たない, then the GROWI application shall ページを作成せず、権限が足りないことを利用者に示す
6. If 指定されたパスに既にページが存在する, then the GROWI application shall 既存のページを上書きせず、既にページがあることを利用者に示す

### Requirement 5: チャットの会話を要約してページにする

**Objective:** As a チャットで議論したチームメンバー, I want その会話の要約を GROWI のページとして残せること, so that 後から議論の結論と経緯を読み返せる

#### Acceptance Criteria

1. （廃止）
2. （廃止）
3. （廃止）
4. （廃止）
5. （廃止）
6. （廃止）
7. When GROWI application が、`agent` の依頼を会話を要約してページにする依頼だと判断して、その会話を chat-integration proxy に求めた, the chat-integration proxy shall 依頼がスレッドの中で行われたならそのスレッドの発言を、そうでなければ依頼が行われた場所の直近の発言を読み、GROWI application へ渡す
8. When GROWI application が、要約する会話を受け取った, the GROWI application shall その会話の要約を本文とするページを、本人の確認を取らずに作成し、作成されたページへのリンクを本人に返す
9. The 作成されたページ shall 作成者として、依頼した利用者に紐付いた GROWI ユーザーを記録し、作成中（WIP）の状態になる
10. The GROWI application shall 依頼がページのパスを指定していれば、そのパスに、`create-page` で作る場合と同じ公開範囲でページを作成し、指定していなければ、依頼した本人のメモ置き場（本人のユーザーページの下の `memo`。ユーザーページを無効にする設定（`security:disableUserPages`）が有効なときは `/memo/<ユーザー名>/`）に、GROWI の AI が付けた題名で、本人だけが閲覧できるページとして作成する
11. If 決まったパスに既にページが存在する、または紐付いた GROWI ユーザーがそのパスへページを作成する権限を持たない, then the GROWI application shall ページを作成せず、その理由を本人に示す
12. The GROWI application shall 本人への返事に、要約の対象にした会話の範囲（発言の件数と、最初と最後の発言の日時）を示す
13. If bot がその会話の履歴を取得できない, then the chat-integration proxy shall ページを作成させず、取得できない理由と、取得できるようにするために必要な操作を本人に示す
14. If 対象の範囲に発言が 1 件も無い, then the chat-integration proxy shall ページを作成させず、その旨を本人に示す
15. Where あるチャットサービスが会話の履歴の取得に対応していない, the chat-integration proxy shall そのサービスでは会話の要約を使えないことを本人に示す
16. Where チャットサービスが、会話の履歴を読める件数を制限している, the chat-integration proxy shall 読めた範囲の発言だけを GROWI application へ渡し、範囲が限られたことを本人への返事に示す
17. If チャットサービスが、会話の履歴を読む頻度の制限によって読み取りを断った, then the chat-integration proxy shall ページを作成させず、時間を置いてやり直す必要があることを本人に示す
18. The 作成されたページ shall 作成中（WIP）のページの自動削除の対象にならない

### Requirement 6: GROWI の URL の展開

**Objective:** As a チャンネルで GROWI のリンクを共有する人, I want リンクを貼るだけで中身の概要が見えること, so that 相手が開かなくても何の話か分かる

この要件で使う言葉:

- **公開範囲が「公開」のページ**: GROWI のページの公開範囲の設定が「公開」（`GRANT_PUBLIC`）のページ。公開範囲の設定を持たない古いページも含める。**「リンクを知っている人だけ」（`GRANT_RESTRICTED`）は含めない**
- **ログインが必要な GROWI**: ログインしていない人にページを読ませない設定の GROWI（`aclService.isGuestAllowedToRead()` が偽）。`security:wikiMode` が `private` のとき、および `security:wikiMode` が `public` ではなく、`security:restrictGuestMode` が `Readonly` 以外（`Deny`・未設定を含む）のとき
- **誰でも閲覧できるページ**: 公開範囲が「公開」で、かつログインが必要な GROWI ではないページ
- **題名**: ページのパスの最後の部分。ルートのページ（`/`）では `/`。検索の結果の題名（要件 3.9 の `title`）と同じ決め方

#### Acceptance Criteria

1. When 利用者が、紐づく GROWI のページ URL をチャンネルに投稿した, the chat-integration proxy shall そのメッセージに、ページのパスを含む要約を添える
2. While 対象のページが誰でも閲覧できるページである, the chat-integration proxy shall 要約に本文の冒頭・更新日時・コメント数を含める
3. While 対象のページが誰でも閲覧できるわけではないページであり、6.9 の状態でもない, the chat-integration proxy shall 要約にパス以外の内容を含めない
4. If 対象の URL が、そのチャンネルに紐づくどの GROWI のものでもない, then the chat-integration proxy shall 何も添えない
5. Where あるチャットサービスが、投稿されたリンクを bot に通知する仕組みを持たない, the chat-integration proxy shall そのサービスではこの機能を使えないことを運用者に示す
6. While 利用者が投稿した URL が対象のページをパス以外の識別子で指す固定リンクであり、かつそのページが誰でも閲覧できるページでない, the GROWI application shall 要約にパスを含めない
7. While 利用者が投稿した URL がパスで対象のページを指している（固定リンクではない）, the GROWI application shall そのページが誰でも閲覧できるページでない場合であっても、要約にパスを含める
8. If 利用者が投稿した URL が、対象のページをパス以外の識別子で指す固定リンクであり、その識別子に一致するページがこの GROWI に存在しない, then the GROWI application shall 対象のページは存在するが誰でも閲覧できるページではなく、6.9 の状態でもない場合と、区別できない形の応答を返す
9. While 対象のページの公開範囲が「公開」であり、かつ紐づく GROWI がログインが必要な GROWI である, the GROWI application shall 要約にページの題名と更新日時を含め、本文の冒頭とコメント数を含めない
10. While 6.9 の状態であり、かつ利用者が投稿した URL が、対象のページをパス以外の識別子で指す固定リンクである, the GROWI application shall 要約に題名を含め、パス全体を含めない
11. While 6.9 の状態であり、かつ利用者が投稿した URL がパスで対象のページを指している, the GROWI application shall 要約にパスと更新日時を含める
12. While 対象のページの公開範囲が「公開」以外（本人だけ・グループだけ・リンクを知っている人だけ・特定のユーザーだけ）である, the GROWI application shall GROWI がログインを必要とするかどうかに関わらず、要約に更新日時を含めず、固定リンクの場合は題名も含めずに対象のページが存在しない場合と区別できない形の応答を返し、パスで指す URL の場合は 6.3・6.7 のとおりパスだけを含める
13. When the chat-integration proxy が 6.9 の状態の要約を受け取った, the chat-integration proxy shall パス（固定リンクの場合は題名）と更新日時を表示し、本文の冒頭とコメント数を表示しない
14. While 対象のページが、子ページを作ったときに自動でできる本文の無い親ページ（空のページ）である, the GROWI application shall GROWI がログインを必要とするかどうかに関わらず、ページが存在しない場合と区別できない形の応答を返す

### Requirement 7: チャットの利用者と GROWI ユーザーの紐付け

**Objective:** As a チャットから GROWI を操作する人, I want 自分の操作が自分の GROWI ユーザーとして記録されること, so that 誰が何をしたかがページの履歴と監査ログで追える

#### Acceptance Criteria

1. The GROWI application shall 1 人の GROWI ユーザーに対して、複数のチャットサービスのアカウントを紐付けられるようにする
2. The GROWI application shall 紐付けを自分の GROWI の中だけで成立させ、同じ workspace に紐づく他の GROWI での紐付けの有無に影響されないようにする
3. When 利用者がある GROWI に対する紐付けを始めた, the GROWI application shall そのチャットのアカウントが本人のものであることを確認できた場合にだけ紐付けを成立させる
4. If 紐付けようとしたチャットのアカウントが、同じ GROWI 内で既に別の GROWI ユーザーに紐付いている, then the GROWI application shall 紐付けを成立させず、その旨を利用者に示す
5. When 利用者が紐付けを解除した, the GROWI application shall 以降そのチャットアカウントからの書き込みを伴う操作を実行しない
6. If 紐付いていない利用者が書き込みを伴う操作を実行した, then the GROWI application shall その操作を実行せず、どの GROWI に対する紐付けが必要かが分かる形で手順を返す
7. The GROWI application shall 利用者が、自分に紐付いているチャットアカウントの一覧を確認して個別に解除できるようにする
8. The chat-integration proxy shall チャットのアカウントと GROWI ユーザーの対応表を保持しない
9. The GROWI application shall アカウントの紐付けの承認画面を、GROWI のサイドバーやナビゲーションなど承認に関係しない部品を含まない、承認のためだけの画面として表示する
10. When 承認画面が表示された, the GROWI application shall 承認の前に次の 3 つを、互いに区別できる形で示す: この GROWI の名前、この GROWI にログインしているユーザー、紐付けるチャットのアカウント（チャットサービス・workspace・アカウントの識別子）
11. Where 紐付けの開始時にチャットサービスがアカウントの表示名を伝えていた, the GROWI application shall 承認画面に表示名を、アカウントの識別子と併せて示す。表示名を単独では示さず、必ず識別子と併せて示す
12. When 承認画面が表示された, the GROWI application shall 承認の前に、リンクの有効期限と、心当たりがなければ承認せずに閉じてよいことを示す

### Requirement 8: 1 つの workspace に複数の GROWI が紐づくときの振る舞い

**Objective:** As a 複数の GROWI を 1 つのチャット workspace から使うチーム, I want どの GROWI に対する操作かを取り違えずに済むこと, so that 意図しない GROWI にページを作ってしまわない

#### Acceptance Criteria

1. The chat-integration proxy shall 1 つのチャット workspace に対して複数の GROWI を紐付けられるようにする
2. When 対象が 1 つに定まる操作が、複数の GROWI が紐づくチャンネルで実行された, the chat-integration proxy shall どの GROWI に対して実行するかを利用者に選ばせる
3. When 対象が 1 つに定まる操作が、1 つの GROWI しか紐づかないチャンネルで実行された, the chat-integration proxy shall 選択を求めずにその GROWI に対して実行する
4. When 全ての GROWI を対象とする操作が実行された, the chat-integration proxy shall 選択を求めずに紐づく全ての GROWI に対して実行する
5. If 同じ GROWI を同じ workspace へ二重に紐付けようとした, then the chat-integration proxy shall 紐付けを成立させず、既に紐付いていることを示す
6. If 操作が実行されたチャンネルにどの GROWI も紐づいていない, then the chat-integration proxy shall 操作を実行せず、紐付けの手順を示す

### Requirement 9: chat-integration proxy と GROWI の紐付け

**Objective:** As a GROWI の管理者, I want proxy と自分の GROWI を安全に紐付けられること, so that 第三者が自分の GROWI を勝手に proxy へ登録できない

#### Acceptance Criteria

1. When 管理者がチャット側で登録操作を行った, the chat-integration proxy shall 一定時間で失効する登録コードを発行する
2. When 管理者が GROWI 側でその登録コードを入力した, the chat-integration proxy shall 申告された GROWI の URL に対して、その URL の持ち主だけが答えられる確認を行う
3. If URL の持ち主であることを確認できなかった, then the chat-integration proxy shall 紐付けを成立させず、確認に失敗したことを管理者に示す
4. If 登録コードが既に失効している, then the chat-integration proxy shall 紐付けを成立させず、やり直しの手順を管理者に示す
5. When 紐付けが成立した, the chat-integration proxy shall 以降お互いを確認するために必要な情報を双方に登録する
6. The chat-integration proxy shall 紐付けの過程で、相手になりすますために使える秘密を通信路に流さない
7. When 管理者が紐付けを解除した, the chat-integration proxy shall 以降その GROWI との間のリクエストを処理しない
8. When 紐付けを解除してから保持期間（45 日）が過ぎた, the GROWI application shall その連携と、それに属するチャット利用者の紐付けを、保持期間が過ぎてから 1 日と 1 時間以内に消し、この掃除のための問い合わせは通知の定期処理とは別に 1 日 1 回だけ行う
9. When 同じ workspace が再び紐付けられた, the GROWI application shall 解除から保持期間（45 日）が過ぎた連携からは、まだ消えていなくても、チャット利用者の紐付けを引き継がない
10. If 管理画面が関係の接続の状態を proxy に問い合わせ、proxy が GROWI の署名を受け付けなかった, then the GROWI application shall その関係に「接続が切れている」状態を示し、「active」としては示さない
11. When 管理画面が関係の「接続が切れている」状態を示した, the GROWI application shall 原因を断定せず、チャット側で解除された可能性があることと、GROWI 側の解除（要件 9.7）で片付けられることを示す
12. If 接続の状態を、proxy に届かない・proxy が失敗を返したなど、署名の拒否以外の理由で取得できなかった, then the GROWI application shall 「接続が切れている」とは示さず、状態を確認できなかったことだけを示す
13. While 関係が「接続が切れている」状態として示されている, the GROWI application shall その関係を自動では解除せず、管理者が GROWI 側で解除する操作（要件 9.7）を使えるままにする
14. The GROWI application shall 接続を追加する画面の入力欄に、何を入力するかが分かる例または説明を示す
15. When 接続を追加する画面が開かれた, the GROWI application shall 「この GROWI の URL」にこの GROWI のサイト URL を、「表示名」にこの GROWI のアプリ名を、管理者が書き換えられる初期値として入れる
16. If この GROWI のサイト URL が設定されていない, then the GROWI application shall 「この GROWI の URL」を空にし、入力する URL の例を示す
17. If 接続の追加が失敗した, then the GROWI application shall 失敗したことと、次に取れる操作を、接続を追加する画面を閉じずに、画面の中に、管理者が次に操作するまで示し続ける
18. If 登録コードの有効期限が切れていた, then the GROWI application shall 有効期限が切れたことと、チャットサービスで新しい登録コードを発行する必要があることを示す
19. If chat-integration proxy が、GROWI の URL の持ち主であることを確認できなかった, then the GROWI application shall chat-integration proxy から GROWI の URL にアクセスできなかったことと、確認する点（入力した GROWI の URL が proxy から到達できること、GROWI が起動していて HTTPS の証明書が有効であること、閉域ネットワークの場合は proxy の許可リストにこの GROWI のホスト名が登録されていること）を示し、原因は断定しない
20. If GROWI application が chat-integration proxy に接続できなかった, then the GROWI application shall proxy に接続できなかったことと、確認する点（入力した proxy の URL が正しいこと、proxy が起動していること）を示し、失敗の種類を補足として示す
21. If 同じ workspace とこの GROWI の接続が、chat-integration proxy 側に既に存在する, then the GROWI application shall この workspace がすでにこの GROWI と接続されていることを示し、接続の一覧を確認するよう案内する。あわせて、一覧に有効な接続が無い場合（GROWI 側だけで切断した場合）は、chat-integration proxy 側の登録が残っているので、チャットサービスで登録を解除（`unregister`）してから、新しい登録コードでもう一度試す必要があることを示す
22. If chat-integration proxy が返した接続の識別子を、この GROWI が既に持っていた, then the GROWI application shall すでに登録されていることを示し、接続の一覧を確認するよう案内する
23. If 暗号化キーが設定されていないために接続を追加できない, then the GROWI application shall 暗号化キーが設定されていないことと、画面上部の案内に従う必要があることを示す
24. While 一覧に示す接続が 1 件もなく、暗号化キーが設定されている, the GROWI application shall 接続がないことと、「接続を追加」から追加できることを、エラーに見えない形で示す
25. While 一覧に示す接続が 1 件もなく、暗号化キーが設定されていない, the GROWI application shall 接続を追加できない理由が暗号化キーの未設定であることを示し、「接続を追加」へは誘導しない
26. When 管理者が接続の切断を始めた, the GROWI application shall 対象の接続の名前を示し、ほかの操作をさえぎる確認を求め、管理者が確認するまでは切断しない
27. The GROWI application shall 接続の切断の確認で、次の 3 点を分けて示す。削除されるもの: チャンネル権限、通知先、署名用の鍵、および元に戻せないこと。残るもの: ユーザーのアカウント連携、その保持期間（要件 9.8）、同じ workspace を再接続すると引き継がれること（要件 9.9）。注意: 切断は GROWI 側だけに反映されること、チャットサービス側の登録は残ること、再接続するには先にチャットサービスで登録を解除する必要があること
28. While 接続が切断済みである, the GROWI application shall その接続の表示に、再接続の手順（チャットサービスで登録を解除し、新しい登録コードで接続を追加する）を示す
29. The GROWI application shall 接続の状態（使用中、切断済み、接続が切れている、接続の健全性）を、プロトコル上の値ではなく、管理者が意味を理解できる言葉で示す

### Requirement 10: リクエストごとの相手の確認と鍵の入れ替え

**Objective:** As a GROWI を閉域に置いている運用者, I want proxy から届くリクエストが本物であることを GROWI 側でも確認できること, so that proxy が侵害されても GROWI が無条件に従うことにならない

#### Acceptance Criteria

1. When chat-integration proxy が GROWI へリクエストを送った, the GROWI application shall そのリクエストの宛先・操作の種類・本文が送信時から変わっていないことを確認してから処理する
2. If 確認に失敗した, then the GROWI application shall そのリクエストを処理せず、失敗したことを運用者が後から確認できる形で記録する
3. If リクエストに付された有効期限を過ぎている, then the GROWI application shall そのリクエストを処理しない
4. If 一度処理したリクエストと同じものが再び届いた, then the GROWI application shall 二重に処理しない
5. While 運用者が鍵の入れ替えを行っている, the GROWI application shall 新旧どちらの鍵で送られたリクエストも処理する
6. The GROWI application shall 相手を確認するために保持している情報が漏れても、その相手になりすませない状態を保つ
7. The chat-integration proxy shall GROWI から届くリクエストに対しても、1 から 4 および 6 と同じ確認を行う

### Requirement 11: チャンネル単位のコマンド権限

**Objective:** As a GROWI の管理者, I want どのチャンネルからどのコマンドを使えるかを決められること, so that 想定していないチャンネルから書き込まれるのを防げる

#### Acceptance Criteria

1. The GROWI application shall コマンドごとに、実行を許すチャンネルを管理者が設定できるようにする
2. The GROWI application shall 全ての GROWI を対象とするコマンドと、1 つの GROWI を対象とするコマンドを、別々に設定できるようにする
3. If 許可されていないチャンネルからコマンドが実行された, then the chat-integration proxy shall そのコマンドを実行せず、そのチャンネルでは許可されていないことを利用者に示す
4. When 管理者が権限設定を変更した, the chat-integration proxy shall 次に実行されるコマンドから変更後の設定を適用する
5. If コマンドの実行後に表示された部品（ボタン・フォームなど）が操作された, then the chat-integration proxy shall そのコマンドと同じ権限設定を適用する
6. The GROWI application shall `agent` の実行を許すチャンネルを、`search`・`create-page` とは別に管理者が設定できるようにする
7. The GROWI application shall `agent` を DM（Slack の AI アプリの画面を含む）で使わせるかどうかを、チャンネルの設定とは別に管理者が設定できるようにする
8. The GROWI application shall 管理者が `agent` の許可を設定するときに、`agent` がページを作成しうることを示す
9. The GROWI application shall コマンドごとに、「既定値」「すべてのチャンネルで使う」「指定したチャンネルのみ」「使わない」の 4 つから選べるようにする
10. The GROWI application shall 「既定値」の選択肢の表示に、そのコマンドを何も設定しなかったときの挙動を添える。ページを作るなど書き込みを伴うコマンドは「既定値（許可しない）」、それ以外のコマンドは「既定値（すべてのチャンネルで許可）」と表示する
11. The GROWI application shall 「既定値」の挙動の分類を、コマンドごとの性質から決め、コマンドが増えたときも、そのコマンドの性質に合った表示になるようにする
12. While コマンドに保存された設定がない, the GROWI application shall そのコマンドを、「既定値」が選ばれた状態で示す
13. When 管理者が「既定値」を選んで保存した, the GROWI application shall そのコマンドの設定を保存せず、既定の挙動のままにする。ただし、ダイレクトメッセージでの実行をチャンネルとは別に許可できるコマンドで、ダイレクトメッセージでの実行を許可した場合は、その許可と、チャンネルでの挙動を既定の挙動と同じにする設定を保存する
14. When 管理者が「指定したチャンネルのみ」を選んだ, the GROWI application shall チャンネルの一覧から、絞り込みながらチェックして選ぶ画面を示す
15. The GROWI application shall チャンネルの選択肢に、チャンネルの名前と識別子を示し、非公開のチャンネルはそれと分かるようにする
16. The GROWI application shall 選んだチャンネルを、名前ではなく識別子で保存する
17. If チャンネルの一覧を取得できなかった, then the GROWI application shall 取得できなかったことと理由を示し、選ぶチャンネルの変更を受け付けない。「指定したチャンネルのみ」が選ばれた行には、チャンネルを選べない理由を示す
18. While チャンネルの一覧を取得できていない, the GROWI application shall 保存済みの指定チャンネルを、保存しても変更せずに残す
19. If 保存済みの指定チャンネルが、いま取得した一覧にない, then the GROWI application shall そのチャンネルを、一覧にないことが分かる印を付けて示し、管理者が外すまで、保存しても残す
20. If 「指定したチャンネルのみ」が選ばれていて、チャンネルが 1 つも選ばれていない, then the GROWI application shall 保存せず、チャンネルを 1 つ以上選ぶ必要があることを示す

### Requirement 12: Gen 1 との併存

**Objective:** As a Gen 1 を使っている運用者, I want 好きなタイミングで Gen 2 へ移れること, so that GROWI のバージョンアップに移行作業を巻き込まれない

#### Acceptance Criteria

1. The GROWI application shall Gen 1 の連携と Gen 2 の連携を同時に有効にできるようにする
2. When 運用者が Gen 2 の連携を設定した, the GROWI application shall Gen 1 の設定を変更しない
3. While 両方の連携が有効である, the GROWI application shall それぞれの連携先へ独立に通知を投稿する
4. If 同じチャンネルが Gen 1 と Gen 2 の両方の通知先になっている, then the GROWI application shall 設定の時点でその旨を運用者に示す
5. The GROWI application shall 設定画面で、どちらの連携がどのチャットサービスに繋がっているかを区別して示す

### Requirement 13: 閉域ネットワークでの運用

**Objective:** As a GROWI をインターネットに公開できない組織の運用者, I want GROWI を公開せずにチャット連携を使えること, so that セキュリティ方針を変えずに導入できる

#### Acceptance Criteria

1. The chat-integration proxy shall GROWI がインターネットから到達できない構成で動作する
2. Where 対応するチャットサービスが chat-integration proxy への外部からの接続を必要としない, the chat-integration proxy shall 外部から proxy へ届く経路を開けずに動作する
3. Where 対応するチャットサービスが chat-integration proxy への外部からの接続を必要とする, the chat-integration proxy shall 接続元を限定するために必要な情報を運用者に示す
4. The 導入ドキュメント shall 閉域で運用する場合の構成図・必要な通信・chat-integration proxy と GROWI application の役割分担 を含む
5. The 導入ドキュメント shall chat-integration proxy が侵害された場合に閉域内の GROWI が受ける影響と、Requirement 10 がそれをどう抑えるかを示す

### Requirement 14: ヘルプ

**Objective:** As a チャットから GROWI を使う人, I want そのチャンネルで何ができるかをその場で確認できること, so that 使い方を調べるために GROWI やドキュメントを開かなくて済む

#### Acceptance Criteria

1. When 利用者がヘルプのコマンドを実行した, the chat-integration proxy shall そのチャンネルで実行できるコマンドとその使い方を利用者に示す
2. The GROWI application shall ヘルプの内容として、その GROWI が実際に提供しているコマンドとその使い方を返す
3. When 複数の GROWI が紐づくチャンネルでヘルプが実行された, the chat-integration proxy shall どの GROWI のヘルプかが分かる形で、GROWI ごとに区別して示す
4. The chat-integration proxy shall そのチャンネルで許可されていないコマンドを、ヘルプに含めないか、許可されていないことが分かる形で示す
5. If ある GROWI がヘルプの内容を返さなかった, then the chat-integration proxy shall その GROWI についてヘルプを表示できなかったことを示す
6. While GROWI の AI が使えない状態である（管理者が有効にしていない、または言語モデルが設定されていない）, the GROWI application shall ヘルプの内容に `agent` を含めない

### Requirement 15: GROWI の AI Agent への依頼

**Objective:** As a チャットで話している人, I want GROWI を開かずに、GROWI の AI に調べものや要約を頼めること, so that 会話の流れを止めずに、GROWI に書かれた知識を使える

#### Acceptance Criteria

1. When 利用者が `agent` コマンドに依頼の文章を添えて実行した, the chat-integration proxy shall その文章を、依頼した利用者を示す情報とともに、対象の GROWI application へ渡す
2. When GROWI application が `agent` の依頼を受け取った, the GROWI application shall 依頼した利用者に紐付いた GROWI ユーザーとして GROWI の AI Agent に依頼を渡し、そのユーザーが閲覧できる内容だけを答えの材料にする
3. If 依頼した利用者に対応する GROWI ユーザーが紐付いていない, then the GROWI application shall 依頼を AI Agent に渡さず、紐付けの手順を本人に返す
4. If GROWI の AI が使えない状態である, then the GROWI application shall 依頼を AI Agent に渡さず、使えない理由を本人に返す
5. When chat-integration proxy が `agent` の依頼を受け付けた, the chat-integration proxy shall 答えが届くまでの間、依頼を受け付けたことを、答えの内容を含まない形で本人が分かるようにする
6. When AI Agent の答えができた, the GROWI application shall 依頼を受け付けてからの時間にかかわらず、その答えを chat-integration proxy へ送る
7. When chat-integration proxy が `agent` の答えを受け取った, the chat-integration proxy shall その答えを要件 1.6〜1.13 に従って、依頼した本人にだけ届ける
8. Where 依頼がチャンネルで行われ、そのサービスがスレッドの中に本人にだけ見えるメッセージを出せる, the chat-integration proxy shall 答えを、依頼のメッセージのスレッドの中に届ける
9. Where そのチャットサービスに、bot と続けてやり取りできる場所（Slack の AI アプリの画面、bot との DM）がある, the chat-integration proxy shall チャンネルでの依頼への答えに、その場所で続けられることの案内を添える
10. If AI Agent が、定められた上限の時間の内に答えを出せなかった、または途中で失敗した, then the GROWI application shall 答えを得られなかったことを、本人に宛てた返事として届ける。ただし、ページを作る依頼で、上限の時間を過ぎる前にページの作成を始めていた場合は、作り終えたのが上限の後でも、ページを作ったことを、リンクつきで答えとして届ける。この例外が効くのは、停止した実行の掃除が答えを書き留めるまで（受け付けから 7 分を過ぎた後の最初の定期処理まで）である。それより後に終わった実行の答えは、掃除の「時間切れ」の答えに先を越され、届かない
11. If GROWI application が答えを chat-integration proxy へ送れなかった, then the GROWI application shall 定められた回数まで送り直し、それでも送れなかった場合は、送れなかったことを運用者が後から確認できる形で記録する
12. While ある利用者の `agent` の依頼を GROWI application が処理している, when 同じ利用者が同じ GROWI に新しい `agent` の依頼をした, the GROWI application shall 新しい依頼を受け付けず、前の依頼を処理中であることを本人に返す
13. The chat-integration proxy shall `agent` を、対象が 1 つの GROWI に定まる操作として扱い、要件 8.2・8.3 に従って対象の GROWI を決める
14. When 利用者が、bot との DM（Slack の AI アプリの画面を含む）の同じスレッドで続けて依頼した, the GROWI application shall それまでのやり取りを踏まえた 1 本の会話として答える
15. Where Slack の AI アプリの画面が使える, when 利用者がその画面に文章を送った, the chat-integration proxy shall その文章を、先頭の語がほかのコマンドの名前と同じであっても、`agent` の依頼として扱う
16. While Slack の AI アプリの画面で `agent` の答えを待っている, the chat-integration proxy shall 処理中であることをその画面に表示する
17. The chat-integration proxy shall 依頼の文章から bot 自身への呼びかけだけを取り除き、ほかの利用者への言及は、文章の先頭にあるものを含めて、打たれたとおりに GROWI application へ渡す
18. The GROWI application shall チャットからの `agent` のやり取り（会話を要約してページにする依頼を除く）を、紐付いた GROWI ユーザーの AI の会話の記録として残す
19. The GROWI application shall `agent` の答えを届けるために、インターネットから GROWI application へ届く通信経路を必要としない
20. While GROWI の AI が使えない状態である, the GROWI application shall `search` と `create-page` を、AI が使える場合と同じように提供する

### Requirement 16: 管理画面の使いやすさ

**Objective:** As a GROWI の管理者, I want 接続・権限・通知先を、画面を何度もスクロールせずに見渡して設定でき、保存の結果が分かること, so that 設定の抜けや誤りに気づきやすく、自分の言語で作業できる

#### Acceptance Criteria

1. While 画面の幅が広い, the GROWI application shall 接続のカードを、1 行に 2 枚並べて示す
2. The GROWI application shall 接続のカードの、チャンネル権限・通知先・切断の操作を、管理者が開くまで閉じた状態で示す
3. The GROWI application shall 切断済みの接続を、一覧の最後に示す
4. While 編集中の設定に、保存済みの内容からの変更がない, the GROWI application shall 保存の操作を押せない状態にする
5. While 保存していない変更がある, the GROWI application shall 保存していない変更があることを示す
6. When 設定の保存に成功した, the GROWI application shall 保存できたことを、内部の用語（設定の版、proxy など）を含まない言葉で示す
7. If 設定の保存はできたが、chat-integration proxy への即時の反映に失敗した, then the GROWI application shall 保存はできていることと、チャットサービス側へはあとで自動で反映されることを、内部の用語を含まない言葉で示す
8. If 設定の保存に失敗した, then the GROWI application shall 保存できなかったことと、管理者が取れる操作を、内部の用語を含まない言葉で示す
9. The GROWI application shall 管理画面の文言を、GROWI が持つすべての表示言語（英語・日本語・中国語・フランス語・韓国語）で用意する
10. The GROWI application shall コマンド名や、チャンネルの名前と識別子のように、利用者が入力・識別する値を、翻訳せずに示す
