# Research & Design Decisions

## Design Decisions

### Decision: 固定リンクの `restricted: true` 応答は、実在パスではなく固定文言を `path` に入れる
- **Context**: 固定リンク（ページIDでのURL指定）の展開結果として、非公開ページであることをチャンネルに伝える際、応答の `path` フィールドに何を入れるかを決める必要がある。「非公開ならパスを含めない」という要求と、「固定リンクが見つからない場合と区別できない応答にする」という要求を、`@growi/chat` の契約変更なしで両立させる必要があった
- **Alternatives Considered**:
  1. 契約に `path?: string`（省略可）を追加し、無いときは proxy 側で行を省く案。「情報が無いことを持たない」という表現ができるが、`@growi/chat`・`chat-integration-proxy` 双方の変更が要り、両方とも `/kiro-validate-impl` 済みの sub-spec の再検証が要るため、範囲が広がりすぎる
  2. 固定リンクは常に `errorResponse('invalid')` に倒し、`link-preview` を返さない案。実装は最も単純だが、非公開ページを開いた場合と「そもそも固定リンク機能を使うな」という区別が付かなくなる
  3. `path` に「URL から読み取った pathname（固定リンクの ID を含む文字列）」を流用する案。投稿者はこの文字列を既に知っているため新しい情報の開示にはならないが、レビューで「テストで2つの応答を比べるとき、渡す ID が違えば `path` の値も違ってしまい、比較が成り立たない」という指摘を受けた。ユーザー確認の結果、そもそも「ページの状態を一切反映しない固定文言」にする方が単純で確実と判断し、この案は不採用
- **Selected Approach**: `resolvePageFromUrl` が返す情報に「固定リンクかどうか」を追加する（元の pathname 自体は応答に使わないため運ばない）。`buildLinkPreview` は、固定リンクで非公開（または見つからない）と判定したとき、`path` に固定文言 `PERMALINK_UNAVAILABLE_MESSAGE`（`'This page does not exist, or is not visible to everyone.'`）を入れる。この定数はどの呼び出しからも同じ値なので、「見つからない」と「見つかったが非公開」の応答は必ず完全に一致する
- **Rationale**: 固定文言はページの状態にもリクエストの中身にも依存しないため、「区別できない」という要求を、テスト側の工夫（同じ ID を使う等）なしに構造的に満たせる。パス形式 URL では従来どおり実在パスを返すので、既存の挙動は文字どおり無変更のまま保たれる
- **Trade-offs**: 固定リンクで非公開ページを開いたとき、これまでの「本文は隠すがパスは見せる」という体験が失われ、代わりに常に同じ文言が出るだけになる。ただしこれはパスを含めないという要求がまさに求めていることであり、副作用ではなく目的そのもの
- **Follow-up**: なし

### Decision: 固定リンクが見つからない場合もチャンネルへの表示が新しく出るようになることを受け入れる
- **Context**: `chat-integration-proxy` は、`kind: 'error'` の応答（今の「固定リンクが見つからない」の扱い）に対しては何も投稿しない。固定リンクが見つからない場合も `kind: 'link-preview'` を返すようになると、実在しないページでも表示が付くようになる。レビューでこの変化が設計のどこにも書かれていないと指摘された
- **Alternatives Considered**: 「見つからない」と「見つかったが非公開」の区別を、応答の中身ではなく「チャンネルへ投稿するかどうか」で定義し直す案（両方とも何も投稿しない、に倒す）
- **Selected Approach**: 応答の中身で区別できないようにする現行の設計を維持する。チャンネルへの表示が新しく出るようになる点は、設計ドキュメントの Overview に明記し、受け入れる
- **Rationale**: ユーザーに確認し、この変化（実在しないページでも同じ固定文言が表示されるようになること）を受け入れる方針で合意した。「投稿するかどうか」で区別しない設計にすると、`chat-integration-proxy` 側の変更が必要になり、`chat-integration-app` 内で完結させたい範囲を超える
- **Trade-offs**: 固定リンクを含むメッセージには、実在するかどうかに関わらず必ず何らかの表示が付くようになる。ユーザー体験としては「毎回何か言われる」側に倒すが、非公開ページの情報を漏らさないという目的には合っている
- **Follow-up**: なし

### Decision: 通知本文の 1 行目の書式と、差分の印の置き場所は Gen 1 から意図して変える

- **決めたこと**: 1 行目を `**Page edited** · [/path](url) · by alice` の形にし、差分の `:lower_left_fountain_pen:` の印は追加した文の末尾と同じ行に置き、本文の末尾に改行を付けない。
- **理由**: 実機試験（2026-10-27、Slack）で、変更の種類・操作した人・ページが区切られておらず読みにくいこと、印が改行のあとの別の行に落ちることが分かった。差分の作り方（行ごとの比較、追加行に印を付ける、2 行以上の削除を要約にまとめる）は Gen 1 と同じで、変えたのは見た目だけである。
- **契約への影響**: `NotificationRequest` は変えない。文面は GROWI が組み立てた markdown をそのまま proxy が投稿するだけなので、proxy 側の変更は要らない。

### Decision: 保存時の通知先の選択は、トグルのボタン + チェックボックスのメニューにする
- **Context**: `<select multiple>` が選択肢の数だけ縦に伸び、`flex-nowrap` の保存の操作欄を押し広げる（要件 2.12）
- **Alternatives Considered**:
  1. `<select multiple size={1}>` や固定の高さ + スクロール: ブラウザごとに見え方が違う。複数選択に Ctrl/Cmd を押しながら選ぶ操作が要り、知らない人は 1 つしか選べない
  2. 検索つきのコンボボックス（入力欄を持つ）: チャンネルが非常に多い GROWI には便利だが、入力欄が付くと、既存の契約「自由入力が無い」（要件 2.2 の、名前でなく識別子で選ぶ）を、テストと設計の両方で見直す必要がある。今回の問題（高さ）を直すのに要らない
  3. `GrantSelector` と同じ、トグル + メニュー（採用）
- **Selected Approach**: `design.md` の Modified Files「`client/notification/ChatIntegrationDestinationSelect.tsx`」の行を参照
- **Rationale**: 同じ操作欄の隣の部品（公開範囲の選択）と同じ操作になる。ボタンは 1 行で、選択数に関わらず高さが変わらない
- **Trade-offs**: 取得できなかった workspace の警告は、今は選択肢の下に常に出ているが、メニューへ移すと開くまで見えない。そのため、ボタンに警告の印を付ける。検索は付けないので、チャンネルが数百件になる GROWI では、メニュー内のスクロールだけになる
- **確かめたこと**: reactstrap 9.2.2 の `Dropdown` は、メニュー内のクリックを「外側のクリック」と判定しない（`container="body"` でも閉じない）。ただし、Tab で `role="menuitem"` 以外へ入れず、チェックボックスにキーボードで届かない。`a11y={false}` にして、開いたら最初のチェックボックスへフォーカスを移し、Escape は自前で閉じる。メニューは閉じている間も reactstrap が元の場所に描くので、中身は開いている間だけ描く（チャンネル数ぶんの要素が操作欄に残らない）。モーダルの中は中央から下向きに開くので、`max-height` は `30vh`（下端の欄は `50vh`）。ボタンの件数の文言は i18next の複数形のキーを避けるため `{{selectedCount}}`

### Decision: 「接続が切れた」の信号は、新しい通信を足さず、今ある 401 を使う
- **Context**: `unregister` は GROWI に知らせない。バッジの緑を正すには、GROWI が「切れた」と知る必要がある
- **Alternatives Considered**:
  1. proxy が `unregister` のとき GROWI へ「解除した」と通知する: 閉域・接続方向の設計（proxy → GROWI の口は通知とペアリングだけ）に新しい種類の通信を足し、`@growi/chat` の契約と proxy を変える。3 つの sub-spec の再検証が要り、この spec の範囲（見え方）を超える。GROWI が落ちているときの送り直しの設計も要る
  2. GROWI が定期的に proxy へ問い合わせて、拒否されたら `state` を `unpaired` に書き換える: 一時的な拒否（時計のずれ、鍵の入れ替えの途中）で関係を壊す。GROWI 側の関係には再ペアリングの引き継ぎ（`inherit-account-links`）が絡むので、自動で状態を変えるのは危険
  3. 管理画面が既に読んでいる接続の状態の呼び出しの失敗を、種類を分けて表示するだけにする（採用）
- **Rationale**: 見た目の誤りを正すには足りる。状態は書き換えない（要件 9.13）ので、誤判定しても管理者の「Disconnect」の判断に任せられ、壊れない
- **Trade-offs**: 管理画面を開いている間（15 秒ごとの読み取り）と、開いたときにしか分からない。通知の送信失敗は、今までどおり通知の記録に残る
- **Follow-up**: GROWI に「解除された」と届ける仕組みが要るなら、別の spec（proxy と protocol を含む）で扱う

### Decision: `ProxyCallFailure` に `rejected`（401）を 1 種類だけ足す
- **Context**: `proxy-client.ts` は、失敗の種類を粗くしている（「それ以上細かくすると、proxy から見たネットワークの事情を呼び出し側へ流してしまう」）。401 を分けるのは、この方針に反しないか
- **Alternatives Considered**:
  1. 分けず、接続の状態の失敗はすべて「接続を確認できません」と出す（proxy-client を変えない）: 実装は最小。だが、「切れている」と「一時的に届かない」が同じ表示になり、管理者が取る行動（片付ける／待つ）が変わらないまま。今回直したい誤り（緑のまま）は、「確認できません」の表示でも直るが、`unregister` の結果として最も起きる状態を、他の失敗と区別できない
  2. 分ける（採用）
- **Rationale**: 401 は、この GROWI の署名を proxy が受け付けなかったという、**呼び出した GROWI 自身の事柄**で、proxy の内側（ほかの GROWI の有無やネットワークの形）を表さない。方針が避けたいのは後者である。proxy は拒否の理由（鍵が無い・署名が合わない・期限切れ）を返さないので、理由の細分化にはならない
- **Trade-offs**: 401 は、unregister のほか、時計が 300 秒以上ずれたとき、鍵の入れ替えの途中、鍵の不一致でも起きる。**「切れた」と断定できない**ので、文言は「可能性がある」とし、状態は自動では書き換えない（要件 9.11・9.13）。また、GROWI の前に認証つきのリバースプロキシがあると、それが返した 401 も `rejected` になる（紛らわしいが、「接続が使えない」ことは確かなので害は小さい）
- **Follow-up**: proxy が拒否のとき 401 以外を返すようになったら、この判定を見直す（Revalidation Trigger として design.md に足す）

### Decision: 承認画面は専用ページ + `RawLayout` にする
- **Context**: 今は `me/[[...path]].page.tsx`（`BasicLayout` = サイドバー付き）の 1 項目。サイドバーを外したい
- **Alternatives Considered**:
  1. `[[...path]]` の `getLayout` で、パスを見てレイアウトを切り替える: 変更は小さいが、1 つのページが 2 つのレイアウトを持ち、`getServerSideProps`（サイドバー用の設定の取得）も承認画面には不要なまま走る
  2. 専用ページ `me/chat-integration/account-link/[token].page.tsx`（採用）。Next.js は固定の経路を `[[...path]]` より優先する。`/me/*` の Express のログイン必須（`routes/index.js:359-360`）は変わらない
  3. `NoLoginLayout`（ログイン前の画面用）を使う: ロゴと GROWI の名前の見出しが付く利点はあるが、「ログインしていない人向け」の見た目で、承認する人がログイン済みであることと、カードの内容（3 つの塊）と二重に GROWI の名前を出す。`RawLayout` + 自前のカードのほうが、承認の画面に必要なものだけを置ける
- **Rationale**: 1 ページ 1 レイアウトで、不要な取得も無い。URL は変わらない（チャットに送られた古いリンクも動く）
- **Trade-offs**: `pages/` に新しいファイルが増える。Express が横取りする経路の一覧（`is-next-page-route.ts`）との食い違いは無かった（`/me/*` は Express が Next に渡す経路で、一覧に `/me` の項目は無い）。承認後は注文が失効するので、承認画面は SWR の再取得（フォーカス・再接続）を止める（止めないと成功の画面が「無効または期限切れ」に変わる）。トークンは API の経路に入れる前に、サーバーが発行する形（16 進 64 桁）に合うものだけを通す
- **Follow-up**: なし

### Decision: 表示名は注文を作るときに保存する（任意の項目）
- **Context**: 承認画面に出せる情報は、`platform`・`accountId`（Slack なら `U…`）・`workspaceName` で、表示名が無い。`U0123ABCD` だけでは、誰のアカウントか分からない
- **Alternatives Considered**:
  1. 保存せず、識別子だけを出す: 実装は不要。だが誤った承認を防ぐ効果が弱い
  2. 承認画面を開くとき、proxy に表示名を問い合わせる: protocol に新しい口が要る。proxy は「チャットのアカウントと GROWI ユーザーの対応表を持たない」（要件 7.8）ので、個々のアカウントの情報の問い合わせは筋が悪い
  3. 注文を作るとき `actor.displayName` を保存する（採用）
- **Rationale**: 注文を作る 2 か所が `actor.displayName` を既に持っているので、足りないのは保存だけ。protocol も proxy も変わらない。注文の寿命は 10 分（TTL 索引）なので、個人情報が長く残らず、足す前に作られた注文は `null` のまま動く
- **Trade-offs**: 表示名は本人が自由に決められる（他人の名前を名乗れる）ので、**識別の根拠にしない**。表示名を出すときも `accountId` と workspace を併記する。使い回す注文は表示名を書き換えない（同じチャットアカウントの注文で、判断への影響が無いため）
- **Follow-up**: なし

### Decision: 触れる画面の文言は、`t()` にして 5 言語の訳をその spec の中で用意する
- **Context**: `chat-integration` の画面は英語の直書きで、roadmap に「i18n は未対応」とある。一方、開発者の方針（2026-09-29）は「新しいキーは 5 言語をその spec の中で訳す。基準値を引き上げない」。`lint:i18n` が見るのは `t()` のキーで、直書きの英語は見ない
- **Alternatives Considered**:
  1. 触れる文言も直書きの英語のままにする: 規則には反しない（キーを足さない）。だが承認画面は一般の利用者が見る画面で、日本語の GROWI で英語の確認画面を出すのは、承認の取り違えを防ぐ目的に反する
  2. 英語のキーだけ足し、訳は後続に回す: 方針で却下済み（基準値を緩めることになる）
  3. 手を入れる文言だけ `t()` にして、5 言語を揃える（採用）
- **Selected Approach**: 範囲は「その変更で足す・書き換える文言」だけ。承認画面全体と、保存時の選択部品の文言（`translation.json`）、管理画面の「接続が切れています」の 2 文（`admin.json`）。管理画面のほかの文言（表・権限・宛先・解除・ペアリング）は、順 8 の作り直しのときに扱う
- **Rationale**: 管理画面を丸ごと `t()` にすると、順 8 が作り直す部品の文言を先に固定してしまい、順 8 で二重に作業する。逆に承認画面と選択部品は、この spec が全体を作り直す・触るので、ここで揃えるのが自然
- **Trade-offs**: 管理画面の 1 行だけが翻訳され、周りが英語のままという、不揃いな期間ができる
- **Follow-up**: 順 8 の spec で、管理画面の残りを `admin` namespace に直す。このとき `admin.json` の `chat_integration.*` の名前の付け方（`chat_integration.connection_lost.*`）を引き継ぐ
### Decision: URL の展開で題名を出すのは、公開範囲が「公開」のページに限る

- **Context**: ログインが必要な GROWI（`aclService.isGuestAllowedToRead()` が偽）では、公開範囲が「公開」のページでも、展開がパスだけ（固定リンクでは固定文言だけ）になり、機能がほぼ使えなかった（2026-10-26 の Slack での実機試験。固定リンクを貼っても「This page does not exist, or is not visible to everyone.」としか出なかった）。社内向けの GROWI はほとんどがこの設定なので、どこまで出すかを決める必要があった（要件 6.9〜6.12）
- **Alternatives Considered**:
  1. パスだけ・固定文言だけのままにする — 社内向けの GROWI のほとんどで機能が使えない
  2. 公開範囲に関わらず題名を出す（Notion に近い。Notion は見る権限が無い人にも題名と作成者で展開する）— GROWI の題名はパスの最後の部分で、利用者が中身を表す言葉を書くことが多い（例: `/人事/2027年の組織変更`）。公開範囲を絞ったページの題名を出すと、それ自体が漏れになる
  3. 公開範囲が「公開」のページに限って題名を出す（Confluence Cloud に近い。閲覧を制限したページだけを展開せず、ログインしたユーザーなら誰でも見られるページは展開する）
- **Selected Approach**: 3
- **Rationale**: 公開範囲が「公開」のページは、その GROWI にログインできる人なら誰でも題名と更新日時を見られる。新しく見えるのは、チャンネルにいる GROWI のユーザーでない人に対してだけで、見えるのは「何のページか」を示す題名と更新日時に限る。本文・コメント数・作成者は出さない。パスで指す URL は URL 自体に題名を含むので、この判断が新しく情報を足すのは主に固定リンクのとき
- **Trade-offs**: チャンネルに GROWI のユーザーでない人がいると、その人に公開ページの題名が見える。これを避けたい運用者のための設定は作っていない（下の「URL の展開の未決事項」3）

### Decision: 「リンクを知っている人だけ」（`GRANT_RESTRICTED`）は「公開」に含めない

- **Context**: `GRANT_RESTRICTED` のページは URL を知っていれば読めるので、URL を貼った時点で「公開」と同じに扱えるようにも見える
- **Selected Approach**: 含めない。`isPubliclyReadablePage` が偽を返すので、公開範囲を絞ったページと同じく、固定リンクなら固定文言、パスで指す URL ならパスだけになる。題名も更新日時も出さない
- **Rationale**: GROWI の画面でも、ログインした全員に見えるページではない（一覧や検索に出ない）。チャンネルに貼られた URL は、貼った人が意図した相手より広く届くことがある。「ログインできる人なら誰でも見られる」という、題名を出してよい理由が成り立たない

### Decision: 固定リンクで出すのは、パス全体ではなく題名だけ

- **Context**: 固定リンク（`/<pageId>` の形）は URL にパスを含まない。公開範囲が「公開」のページで、ログインが必要な GROWI のとき、場所として何を出すかを決める必要があった
- **Alternatives Considered**:
  1. パス全体を出す — GROWI には子のページを親より広く公開できないようにする正規化の仕組み（`apps/app/src/server/service/page-grant.ts` の `isGrantNormalized`）があるが、正規化されていない古いページ（v4 以前から移行したページなど）は残りうる。公開範囲が「公開」のページの祖先が公開範囲を絞ったページである可能性を否定できず、パス全体を出すとその祖先の名前が漏れる
  2. 題名（パスの最後の部分）だけを出す
- **Selected Approach**: 2。題名は `content/title-from-path.ts` の `titleFromPath`（`nodePath.basename(path) || path`。ルートでは `/`）で作り、検索の結果の題名（要件 3.9）と同じ関数を使う。2 か所で別々に書くと決め方がずれるため
- **Rationale**: パス全体より狭く、要件 6.6（固定リンクで、誰でも閲覧できるページでなければパスを含めない）と食い違わない
- **Trade-offs**: 同じ題名のページが多い wiki（例: 各部署の下の「議事録」）では、題名だけでは場所が分からない（下の「URL の展開の未決事項」2）
- **Follow-up**: 固定リンクでパス全体を出すように変える提案が出たときは、この決定を先に読む

### Decision: 通信契約の型は変えず、`restricted: true` の応答に `updatedAt` を入れてよいことにする

- **Context**: 「題名と更新日時だけ」の状態を proxy へ伝える必要があった。`@growi/chat` の `link-preview` 応答は `{ path; restricted; excerpt?; updatedAt?; commentCount? }`
- **Alternatives Considered**:
  1. `restricted: false` で、`excerpt`・`commentCount` を省いて送る — proxy のコードを変えずに表示できるが、`restricted` の意味が「全部出してよい」から「本文を出してよい」へずれ、次に読む人が間違える
  2. `title?: string` を新しく足す（検索の `SearchResultItem.title` が前例）— パスで指す URL ではパスを出す（要件 6.11）ので、GROWI が題名を入れる場合と入れない場合を作り分けることになり、`path` と `title` のどちらを出すかの判断が GROWI と proxy の 2 か所に分かれる
  3. 状態を表す列挙（例: `visibility: 'full' | 'title-only' | 'restricted'`）に置き換える — 型の形が変わるので、protocol・proxy・app の 3 つを同時に直す必要がある
  4. 型はそのまま。`restricted: true` のとき `updatedAt` を入れてよいことにし、`path` には「場所として表示する文字列」を GROWI が入れる（パスで指す URL なら実在のパス、固定リンクなら題名か固定文言）
- **Selected Approach**: 4
- **Rationale**: `path` は既に「表示する場所の文字列」として使われていた（固定リンクで出せないとき、固定文言を入れている）。何を出すかを決めるのは GROWI の `buildLinkPreview` だけになり、proxy は受け取ったものを出すだけで済む。解析関数（`packages/chat/src/parse/parse-command.ts`）は `restricted` の値に関係なく `excerpt`・`updatedAt`・`commentCount` を任意で受け付けるので、コードも変えずに済む。型の形が変わらないので、古い proxy と新しい GROWI を組み合わせても壊れない（古い proxy は `restricted: true` なら `path` だけを出すので、更新日時が出ないだけ）
- **Trade-offs**: `path` という名前と中身（題名や固定文言が入ることがある）がずれたまま残る。design.md の Revalidation Triggers の「`link-preview` に『見つからない』を独立に表すフィールドが足されたとき」に、名前の付け直しもあわせて考える

### Decision: 「題名と更新日時だけ」の状態では、コメント数を出さない

- **Context**: 出すものを「題名（と更新日など最小限）」と決めたが、コメント数をどうするかは決めていなかった
- **Selected Approach**: 更新日時だけを出し、コメント数は出さない
- **Rationale**: 「最小限」をいちばん狭く読んだ。コメント数や作成者を足すかは、URL の展開の確認フロー（umbrella の roadmap の 10）を設計するときに、出す情報全体と合わせて決められる（下の「URL の展開の未決事項」4）

### Decision: ゴミ箱に入ったページも、同じ扱いのままにする

- **Context**: `resolvePageFromUrl` はゴミ箱に入ったページを除かない（`Page.findOne` にゴミ箱の条件が無い）。ログインが必要な GROWI で、ゴミ箱に入った公開ページの固定リンクを貼ると、その題名と更新日時が出る。実装のレビューで、これを除くべきかを確かめた
- **Selected Approach**: そのままにする（除かない）
- **Rationale**: GROWI は、ゴミ箱に入った公開範囲が「公開」のページを、ログインした人には見せている（ページの markdown の取得や、ページツリー）。ログインが必要な GROWI で題名とパスを出しても、ログインした人が既に見られる以上のことは明かさない。これは「公開範囲が『公開』に限る」決定と同じ理由である

### Decision: 空の親ページは「見つからない」と同じに扱う

- **Context**: 子ページを作ると、その上の階層にページが無ければ GROWI は本文の無い親ページ（`isEmpty: true`）を自動で作る。公開範囲は既定で「公開」なので、ログインが必要な GROWI でこのページの固定リンクを貼ると、題名と更新日時が出ていた
- **Selected Approach**: `resolvePageFromUrl` の検索条件に `isEmpty: { $ne: true }` を足し、空の親ページは見つからなかったときと同じ応答にする（固定リンクは固定文言、パスの URL は「見つからない」の `error`）。ログインしていない人も読める GROWI でも同じにする。`isEmpty` を持たない古いページは今までどおり展開する（GROWI の `PageQueryBuilder` が既定で残す範囲と同じ）
- **Rationale**: 空の親ページは誰かが書いた内容ではなく、展開しても役に立たない。一方、その更新日時は、下に作られた非公開ページの作成時刻の手がかりになりうる。パスの URL にも「見つからない」と同じ `error` を返すのは、応答から、そのパスにページがあるかどうかが分かってはならないからである
- **範囲の注記**: ゴミ箱に入ったページは、この決定の対象に含めず、上の「ゴミ箱に入ったページも、同じ扱いのままにする」のとおりにする

## Research Log — URL の展開（要件 6.9〜6.13）

- **判定の材料**: `isGuestAllowedToRead()`（`apps/app/src/server/service/acl.ts`）は、`security:wikiMode` が `private` なら偽、`public` なら真、それ以外は `security:restrictGuestMode` が `Readonly` のときだけ真。`Deny` だけでなく未設定・空でも偽になる。要件 6 の「ログインが必要な GROWI」は、この関数が偽のとき全部を指す。`command-endpoint.ts` の `handleLinkPreview` がこの値を `buildLinkPreview` へ渡す
- **貼った人の確認が手前にある**: `command-endpoint.ts` は、`link-preview` でも `search` と同じく、先に `resolveReadDenial(resolved, isGuestAllowedToRead())` を通す。ログインが必要な GROWI で、貼った人が GROWI ユーザーに紐付いていなければ、`buildLinkPreview` まで届かず `account-link-required` が返る。proxy の `previewLinks`（`apps/chat-integration-proxy/src/orchestration/command-flow.ts`）は `link-preview` 以外の応答を黙って捨てるので、紐付いていない人が貼った URL は、ログインが必要な GROWI では何も展開されない（下の「URL の展開の未決事項」1）
- **他製品の扱い（公式の説明で確かめた範囲）**: Notion は Slack に貼られたリンクを、ページを見る権限が無い人にも題名と作成者で展開し、見る権限が無い人がいれば貼った本人に権限を与えるかを尋ねる。Confluence Cloud は閲覧を制限したページだけを展開せず、ログインしたユーザーなら誰でも見られるページは展開する

## Risks & Mitigations — URL の展開（要件 6.9〜6.13）

- **公開ページの固定リンクの存在が分かる**: 公開範囲が「公開」のページは、固定リンクの応答が題名になるので存在が分かる。そのページは GROWI にログインできる人なら誰でも存在を知れるので、漏れではない。公開範囲を絞ったページと存在しないページとは、同じバイト列の応答（`PERMALINK_UNAVAILABLE_MESSAGE`）のまま見分けられない（要件 6.8・6.12）。`link-preview-mapper.spec.ts` が、`GRANT_OWNER`・`GRANT_USER_GROUP`・`GRANT_RESTRICTED`・`GRANT_SPECIFIED` のそれぞれで、開いた GROWI・閉じた GROWI の両方について `toStrictEqual` で確かめる
- **古い proxy と新しい GROWI の組み合わせ**: 古い proxy は `restricted: true` なら `path` だけを出すので、固定リンクでは題名だけが出て更新日時が出ない。壊れはしない
- **正規化されていない古いページ**: 固定リンクで題名だけを出すことで、祖先の名前が漏れる経路を作らない（「固定リンクで出すのは、パス全体ではなく題名だけ」）

## URL の展開の未決事項（repo の中からは答えを決められなかったもの）

1. ログインが必要な GROWI で、紐付いていない人が貼った URL は何も展開されない。題名だけの展開は、貼った人が紐付いているときにしか出ない。「誰が貼っても、公開ページなら題名を出す」にするかは決めていない（紐付けの確認を外すと、紐付けていない人が GROWI のページの存在を探れる口が増える）
2. 固定リンクで、題名だけでは場所が分からない場合に、パス全体を出すべきか。正規化されていない古いページがどれだけ残っているかで判断が変わる
3. チャンネルに GROWI のユーザーでない人がいる場合に、題名も出したくない運用者のための設定を作るか
4. 「最小限」にコメント数（や作成者）を含めるか

## Research Log — 通知の定期処理の負荷（要件 2.7〜2.9・9.8）

### 複数台での排他と、通知の定期処理の間隔を延ばしたときの時間の変化

- **Context**: 間隔を 1 分から 5 分にしたとき、設計に書かれた時間の約束がどう変わるかを、間隔が 1 分だったときのコードで確かめた。この結果をもとに、間隔を 5 分にし、取り直しの条件と行を取った時刻を直した（下の Decision「通知の定期処理の間隔は、直後に送る経路と一緒に延ばす」）
- **Sources Consulted**: `notification-dispatcher.ts`（`claimOneRow`、`backoffMsFor`、`NOTIFICATION_RETRY_CONFIG`、`INVENTORY_NOT_READY_RETRY_INTERVAL_MS`、`MAX_ROWS_PER_DRAIN`）、`notification-dispatch-cron.ts`、`server/service/cron.ts`、design.md「通知を 2 段に分ける」
- **Findings**:
  - 排他は行ごとの `findOneAndUpdate`（`state` を `claimed` に変える）。共有の分散ロックは無く、定期処理はすべてのプロセスで動く。間隔を変えても排他の仕組みは変わらない
  - 止まった送信を取り直すまでの時間（`CLAIM_STALE_AFTER_MS` = 5 分）は定数で、定期処理の間隔とは結び付いていない。ただし取り直しが実際に起きる時刻は、定期処理が動く時刻に丸められる
  - 定期処理の 1 回の中では、すべての行に同じ `now`（定期処理が動いた時刻）を使う。`claimedAt` もこの `now` になる
  - 取り直しの条件は `claimedAt < now - 5 分`（厳密な不等号）。時刻 T に取った行は、T + 5 分の回では、その回の起動の遅れが T の回より大きいときだけ取り直せる。そうでなければ次の回になる。1 分間隔なら 5〜6 分、5 分間隔なら 5〜10 分
  - 送り直しの待ち時間は 60 秒から倍々（60・120・240・480 秒、それぞれに最大 6 秒の揺らぎ）で、5 回目の失敗で諦める。行が送れるようになった後の最初の回で送るので、間隔が 5 分だと最初の 3 回の待ちはどれも 5 分に丸められる。最初の送信から諦めるまでは、1 分間隔でおよそ 19 分、5 分間隔でおよそ 25 分になる（最初の送信 t0 → t0+5 → t0+10 → t0+15 → t0+25 で 5 回目が失敗）
  - `inventory-not-ready` の 10 分待ちは、1 分間隔で 10〜11 分、5 分間隔で 10〜15 分になる
  - `drain` は 1 回に最大 50 行。1 分あたりに送れる行は、1 分間隔で 50 行、5 分間隔で 10 行
- **Implications**: 間隔を延ばすなら、止まった送信の取り直しの上限は「定期処理 2 回分」の形で書ける。送り直しの回数・間隔の定数は変えなくても壊れない。ただし取り直しの条件が 5 分のままだと、5 分間隔では取り直しが 5〜10 分後になり、要件 2.11 の「10 分以内」に余裕が無い。1 回の中で全行に同じ `now` を使う形のままだと、条件を縮めたときに送っている最中の行が取り直される（どちらも下の Decision で直した）

### 「連携があるか」を安く答えられる場所

- **Context**: 連携が 1 つも無い GROWI で問い合わせを飛ばすには、その判定自体が安くなければならない
- **Sources Consulted**: `server/models/chat-relation.ts`、`pairing/pairing-service.ts`（`establishRelation`、`unpairRelation`）、`pairing/sweep-unpaired-relations.ts`、`proxy-client.ts`、`notification/destination-dispatcher.ts`
- **Findings**:
  - `chat_relations` の行は、ペアリングの成立で作られ（`establishRelation`）、解除で `state: 'unpaired'` になり（行は残る）、45 日後に掃除で消える。行が 1 つも無いことは「この GROWI はチャット連携を使っていない（解除済みの保持もない）」とちょうど一致する
  - `ChatRelation.exists({})` は条件の無い 1 件だけの検索で、行が無ければすぐ終わる
  - 通知の宛先（`chat_notification_destinations`）は連携が無いと作れない。宛先が無ければ `enqueue` は呼ばれない。したがって「outbox に送信待ちの行があるのに `chat_relations` に行が無い」は、解除から 45 日たって掃除された後にしか起きない
  - 解除すると鍵が消えるので、解除済みの連携宛ての送信待ちの行は `notify` が `no-signing-key` を返し、ふつうの失敗として数えられて、およそ 19 分（間隔 1 分のとき。5 分の間隔ではおよそ 25 分）で `given-up` になる。45 日よりずっと前に送信待ちではなくなる
  - Gen 2 の通知を proxy へ送るのは送り手の `drain` だけで、`drain` は outbox の行しか送らない。outbox の行を書くのは `enqueue`（今の `chatOutbox.enqueue`）の 1 か所だけ。したがって「送るべきものが生まれた」ことは `enqueue` の 1 か所で必ず分かる
- **Implications**: 判定は「`chat_relations` に行が 1 つでもあるか（状態を問わない）」で足りる。outbox を合わせて見る必要は無い

### GROWI.cloud とプロセスの関係

- **Context**: 覚えた答えはプロセスの中に持つ。これがテナントごとの答えになるかを確かめた
- **Findings**: GROWI の 1 プロセスは、起動時の設定で決まる 1 つのデータベースにだけ接続する。したがってプロセスの中に覚えた答えは、そのプロセスが受け持つ 1 つのテナントの答えになる。GROWI.cloud で 1 テナントあたり何プロセス動くか、全体で何テナントあるかはリポジトリからは分からない。負荷の減り方の見積もりは「1 プロセスあたり」で書く

### 前例: 1 日 1 回の掃除とランダムな待ち

- **Sources Consulted**: `server/service/page/wip-page-cleanup-cron.ts`、`server/util/random-sleep.ts`、`server/service/config-manager/config-definition.ts`
- **Findings**: WIP ページの掃除は `CronService` を継承し、既定 `'0 3 * * *'` で 1 日 1 回動き、実行の前に最大 5 分ランダムに待って、全プロセスが同じ瞬間にデータベースへ問い合わせないようにしている。正しさはランダムな待ちではなく条件つきの削除が保つ、と注記している。解除済みの連携の掃除も、条件つきの削除で複数プロセスが同時に動いても同じ結果になる（`sweep-unpaired-relations.ts`）ので、同じ形にできる

## Architecture Pattern Evaluation — 連携が無い GROWI での問い合わせの省略

| Option | Description | Strengths | Risks / Limitations | Notes |
|---|---|---|---|---|
| 定期処理を起動しない | 連携が無ければ `startCron` しない | 問い合わせが完全に 0 | 起動した後にペアリングされたとき、どのプロセスが定期処理を始めるかを別に決める必要がある。再起動まで送られないプロセスが残る | 採らない |
| 定期処理は動かし、中で判定する（採用） | 毎回「連携があるか」を覚えた答えで判定し、無ければ何もしない | 起動の経路を変えない。新しい連携は `enqueue` の印ですぐ拾える | 覚えている間にほかのプロセスで連携ができても気付かない（印で補う） | 判定の問い合わせは 10 分に 1 回 |
| 判定を毎回問い合わせる | 覚えない | 単純 | 問い合わせが別の問い合わせに置き換わるだけで、負荷が減らない | 採らない |

## Design Decisions — 通知の定期処理の負荷（要件 2.7〜2.9・9.8）

### Decision: 「連携があるか」は `chat_relations` に行があるかで決め、10 分覚える

- **Context**: 要件 2.7。連携の無い GROWI で、定期処理の問い合わせを飛ばしたい
- **Alternatives Considered**:
  1. 有効な連携（`state: 'active'`）だけを数える — 解除済みの連携の掃除が飛ばされ、45 日後に消えなくなる
  2. outbox の送信待ちの行も合わせて数える — 問い合わせが 2 つになる。上の Research Log のとおり、連携が無いのに送信待ちの行がある状態は実際には起きない
  3. 覚える時間を長くする（例: 1 時間） — 問い合わせはさらに減るが、行を書いたプロセスが送る前に止まったとき、ほかのプロセスが送り始めるまでの時間（要件 2.9）が延びる
- **Selected Approach**: 状態を問わず行が 1 つでもあれば「ある」。答えは「ある」も「無い」も 10 分覚える
- **Rationale**: 覚える時間を長くするほど問い合わせは減るが、要件 2.9 の上限（覚える時間 + 定期処理の間隔）が延びる。10 分なら、連携の無いプロセスの問い合わせは 10〜15 分に 1 回（1 日 144 回以下。判定が無ければ、通知と掃除で 1 分に 2 回、1 日 2,880 回だった）になり、2.9 の上限は、定期処理が 5 分に 1 回の今、およそ 15 分（覚える時間 10 分 + 間隔 5 分）に収まる。計算は design.md「連携が無い GROWI では問い合わせない」。「ある」の答えも期限で切るのは、最後の連携が掃除で消えた後に、問い合わせを飛ばす状態へ戻れるようにするため
- **Trade-offs**: ほかのプロセスでペアリングされても、このプロセスは最大 10 分気付かない。送るべきものは必ず `enqueue` を通るので、送り手が誰も居なくなることは無い（下の Decision）
- **Follow-up**: GROWI.cloud での実際の問い合わせ回数の減り方は、導入後に測る

### Decision: 新しい連携を待たせない仕組みは、`enqueue` が自分のプロセスに印を付けること

- **Context**: 初めてペアリングした GROWI で、覚えた「無い」が残っていても、通知を待たせたくない（要件 2.8）
- **Alternatives Considered**:
  1. ペアリングの成立時に印を付ける — ペアリングを受け付けたプロセスにしか届かない。通知を書き留めるのは別のプロセスかもしれない。そもそも送るべきものはペアリングの時点ではまだ無い
  2. ほかのプロセスへ知らせる（プロセス間の通知） — リポジトリに使える共有の仕組みが無い（`s2s-messaging` の redis 実装は空実装。design.md「通知を 2 段に分ける」）
  3. 覚えた「無い」をすぐ期限切れにする — 覚える意味が無くなる
- **Selected Approach**: `chatOutbox.enqueue` が行を書いた直後に、そのプロセスの答えを「ある」にする。問い合わせは増えない
- **Rationale**: 通知を proxy へ送るのは `drain` だけで、`drain` は outbox の行しか送らない。行を書いたプロセスは、書き留めた直後の送信（`requestDrain`）と次の定期処理で、その行を自分で送れる。ほかのプロセスが気付かなくても、行ごとの排他があるので 1 台が送れば足りる。行を書いたプロセスが送る前に止まった場合は、ほかのプロセスの答えが期限切れになった後の定期処理で拾われる（要件 2.9）
- **Trade-offs**: 印はプロセスの中だけで効く。行を書いたプロセスが止まると、最大およそ 15 分遅れる
- **Follow-up**: 書き込んだ直後に送る経路は、この同じ `enqueue` の 1 か所にある（下の Decision「通知の定期処理の間隔は、直後に送る経路と一緒に延ばす」）

### Decision: 掃除は通知の定期処理から切り離し、1 日 1 回、ランダムに待ってから行う

- **Context**: 要件 9.8。保持期間は 45 日で、管理画面に表示する消える日も日の単位。45 日の期限を 1 分の精度で守る必要は無い
- **Alternatives Considered**:
  1. 通知の定期処理の中で、前回の掃除から 24 時間たっていれば掃除する — プロセスの中に前回の時刻を覚える必要があり、再起動するたびに掃除が走る。起動時刻が散るので一斉にはならないが、起動の仕方に左右されて分かりにくい
  2. 掃除を通知の定期処理と同じ 1 分間隔のまま残す — 連携のあるプロセスでは毎日 1,440 回の問い合わせが残る
- **Selected Approach**: `CronService` を継承した別の定期処理（`UnpairedRelationSweepCronService`）にし、1 日 1 回（`'0 2 * * *'`。同じく毎日動く WIP ページの掃除の 3 時、AI のモデル一覧の更新の 4 時と重ねない）動かす。実行前に最大 60 分ランダムに待つ。待った後に、通知と同じ `IntegrationPresence` で連携があるかを確かめる（待っている間に答えが変わりうるため）
- **Rationale**: WIP ページの掃除と同じ形で、起動の場所も `crowi/index.ts` の 1 か所のまま。待ちを WIP の 5 分より長い 60 分にしたのは、GROWI.cloud では同じ時刻に動く定期処理が全テナント分あるからで、1 日 1 回の掃除なら 60 分ずれても困らない。保持期間が過ぎてから消えるまでは最大 1 日と 1 時間（要件 9.8）
- **Trade-offs**: 1 回の掃除は、期限切れの行をすべて消しきる。ただしデータベースへの負荷が際限なく続かないよう、1 回の実行の安全のための上限を 10,000 件（`MAX_RELATIONS_PER_SWEEP`）に置き、超えた分は翌日の実行が続ける。1 つの GROWI に紐づく連携の数（Gen 1 でも最大 10 件）からみて上限に届くことは無いと判断した。定期処理の時刻は設定で変えられない（通知の定期処理も設定を持たない）
- **Follow-up**: なし

### Decision: 繋ぎ直しの引き継ぎ元は、保持期間の内側にある解除済みの行に限る

- **Context**: 解除済みの行は 45 日残り、管理画面は「消える日」を示す。掃除は 1 日 1 回なので、保持期間を過ぎても行が消えていない時間が最大 1 日と 1 時間ある。その間に繋ぎ直すと、管理画面が「自動で消える」と示した連携の利用者の紐付けが、新しい連携へ移ってしまう
- **Selected Approach**: 引き継ぎ元の探索に `unpairedAt >= now − 45 日` を足す。掃除の条件（`unpairedAt < now − 45 日`）のちょうど反対側で、境目の時刻はどちらか一方にだけ入る
- **Rationale**: 管理者に「消える」と知らせた行から、紐付けを新しい連携へ持ち込ませない。掃除と引き継ぎで保持期間の境目が一致するので、行が消えているかどうかに関わらず結果が同じになる
- **Follow-up**: なし

### Decision: 通知の定期処理の間隔は、直後に送る経路と一緒に延ばす

- **Context**: 連携のあるテナントでも、通知の定期処理の問い合わせを減らしたい。間隔を延ばす（5 分）と、定期処理がふつうの通知の最初の送信も担っている限り、通知が遅れる
- **Alternatives Considered**:
  1. 直後に送る経路を作らずに、間隔だけを 5 分にする — 保存から届くまでが 0〜60 秒（平均 30 秒）から 0〜5 分（平均 2.5 分）に延びる。1 回に送るのは最大 50 行なので、送れる通知の数が 1 分あたり 50 行から 10 行に減り、ページの一括の移動や削除で通知がたくさん書かれたとき、送り終えるまでが 5 倍かかる
  2. 送り直しの最初の待ち（60 秒）も間隔に合わせて 5 分にする — 諦めるまでがおよそ 65 分に延び、proxy が止まっていることに運用者が気付くのが遅れる
  3. 間隔を 1 分のままにする — 連携のあるプロセスでは、通知の問い合わせが 1 分に 1 回残る
- **Selected Approach**: 書き留めた直後に送る経路（`chatOutbox.enqueue` が行を書いた後に `requestDrain` を頼む。要件 2.10）と一緒に、定期処理を 5 分に 1 回（`'*/5 * * * *'`）にする。定期処理が担うのは、間隔を空けた送り直しと、途中で止まった送信の取り直しだけである。あわせて、止まった送信を取り直す条件（`CLAIM_STALE_AFTER_MS`）を 5 分から 4 分に縮め、行を取った時刻を drain の開始時刻ではなく 1 件ごとの現在時刻（drain に渡された時刻 + drain が始まってからの経過時間）にする。送り直しの回数・間隔の定数は変えない
- **Rationale**:
  - 最初の送信を直後の経路が担うので、上の 1 の遅れは起きない。答え（`agent`）も同じ経路で送るので、送り方は 1 つのまま
  - 取り直しを 4 分にするのは、5 分のままだと、5 分間隔では取り直しが 5〜10 分後になり、要件 2.11 の「10 分以内」に余裕が無いためである。4 分なら、取ってから最長 4 + 5 = 9 分で取り直される
  - 行を取った時刻を 1 件ごとにするのは、取り直しを 4 分に縮めると、drain の開始時刻を全件に使う形では、1 回の drain が長いときに送っている最中の行が取り直されるためである
  - 書き留めたプロセスが送る前に止まったときに、ほかのプロセスが送り始めるまで（要件 2.9）は、覚えている「連携があるか」の答えの期限 10 分 + 定期処理の間隔 5 分 = およそ 15 分になる（上の Decision「『連携があるか』は `chat_relations` に行があるかで決め、10 分覚える」）
- **Trade-offs**: 間隔が 5 分なので、送り直しで諦めるまでがおよそ 25 分に（送り直しの間隔 1・2・4 分は 5 分に丸められる）、`inventory-not-ready` の 10 分待ちは 10〜15 分になる（上の Research Log）。止まった送信と送り直しは、直後の経路ではなく定期処理が拾うので、最初の送信より遅い
- **Follow-up**: 定期処理の間隔か `CLAIM_STALE_AFTER_MS` を変えるときは、要件 2.9・2.11 の時間の約束を計算し直す（design.md の Revalidation Triggers）

### Decision: 書き込んだ直後に送る経路は、連携の判定を通さない

- **Context**: 書き込んだ直後に送る経路は、`agent` の答えをあとから送る経路と同じものである
- **Selected Approach**: design.md「書き留めた直後に送る（要件 2.10・2.11）」の 3 点（`drain` を誰から呼ばれても安全に保つ、「送るべきものができた」ことを知る場所を `enqueue` の 1 か所に保つ、連携の判定を `drain` と `requestDrain` の中に入れない）
- **Rationale**: 判定を `drain` の中に入れると、直後に送る経路もその判定を通ることになり、意味の無い問い合わせが増える。行を書いたばかりのプロセスには判定が要らない

### 要件 ID 2.10・2.11 の使い道

- 要件 2.10（書き留めた直後に送り始める）と 2.11（定期処理を 5 分に 1 回動かし、送っている途中で止まった通知を、止まってから 10 分以内に取り直す）は、定期処理の間隔を 5 分にするための受け入れ条件である（上の Decision「通知の定期処理の間隔は、直後に送る経路と一緒に延ばす」）
- 2.12 以降は、app の見え方の要件（保存時の通知先を選ぶ部品）が使っている

## Risks & Mitigations — 通知の定期処理の負荷（要件 2.7〜2.9・9.8）

- **全テナントの定期処理が同じ時刻に動く** — `'*/5 * * * *'` は全テナントで同じ瞬間に動く。連携のあるテナントだけが問い合わせるので軽くなったが、瞬間の山は残る。今は直さない
- **送っている最中の行を、ほかのプロセスが取り直す** — 行を取った時刻は 1 件ごとの現在時刻なので、1 件の送信が 4 分を超えない限り起きない。4 分を超えて止まったプロセスが後から結果を書こうとしても、結果は「`state` が `claimed` で、`claimedAt` が取ったときの値のまま」を条件に書くので、取り直した別のプロセスの結果を上書きしない。通知は proxy が `(relationId, requestId, platform, channelId)` で、答えは proxy が `requestId` で重複を除くので、二重には投稿されない

## Research Log — `agent` の実行と、答えをあとから送る仕組み（要件 2.10・2.11・5.7〜5.18・15）

2026-11-10 に調べた（コードは `feat/slackbot-proxy-gen2` の `778c0d0b0a`）。Mastra の振る舞いは、インストール済みのライブラリを実際に動かして確かめた（下の「インストール済みの Mastra の generate の結果と打ち切り」）。

### コマンドの処理と、通知の送り方

- **Sources Consulted**: `apps/app/src/features/chat-integration/server/{peer/peer-router,signature-guard,proxy-client,integration-presence}.ts`、`command/{command-endpoint,resolve-actor}.ts`、`content/{help-content,conversation-page}.ts`、`settings/*`、`admin/*`、`notification/{notification-outbox,notification-dispatcher,notification-dispatch-cron}.ts`、`notification/models/chat-notification-outbox.ts`
- **Findings**（調べた時点のコード）:
  - コマンドの振り分け（`computeResponse`）は if の連なりで、表になっていない
  - `handleWithIdempotency` は「探す → 計算する → 保存する」の順。同じ依頼が同時に 2 つ届くと、両方が計算する
  - `performWriteCommand` は、ページ作成の選択肢を `{}` に固定している。権限が無い場合と想定外の失敗を、同じ `forbidden` にまとめている
  - `resolveActor(relationId, actor)` が、紐付いた GROWI ユーザーとグループを返す。紐付けが無ければ `account-link-required` の応答を作れる
  - ヘルプ（`buildHelpContent`）は引数の無い固定の一覧
  - `sendSigned` は HTTP の打ち切り時間を持たない。proxy が応答しないと、呼び出しが終わらない
  - 通知の送り手（`drain`）は、行ごとの条件つき更新で取り合うので、誰から何度呼ばれても安全。送る部分（`deliverClaimedRow`）だけが通知に固有（宛先ごとの結果の合成、`inventory-not-ready` の特例）
  - 送信済みの行は 30 日で消える。諦めた行は消えない
  - 定期処理の間隔を 5 分にしても、送り直しの定数は変えなくてよい。ただし、止まった送信を取り直す条件（`claimedAt < now − 5 分`、厳密な不等号）のままだと、取り直しは 5〜10 分後で、要件 2.11 の「10 分以内」に余裕が無い
- **Implications**: 送り直しの仕組みを 1 つにして、「1 件を送る」部分を種類ごとに差し替える（下の Architecture Pattern Evaluation）。取り直しの条件は 4 分に縮める（上の Decision「通知の定期処理の間隔は、直後に送る経路と一緒に延ばす」）。`agent` は `handleWithIdempotency` を通さず、実行中の依頼の行を一意の索引つきで先に書く。proxy への呼び出しには口ごとの打ち切りを付ける（下の Decision「proxy への呼び出しの打ち切りは、口ごとに決める」）

### GROWI の AI Agent（`features/mastra`）

- **Sources Consulted**: `features/mastra/server/services/mastra-modules/{agents/growi-agent,tools/*,memory/index,types/request-context}.ts`、`services/{is-ai-enabled,is-ai-configured,get-or-create-thread}.ts`、`routes/{index,ai-ready-guard,post-message,get-threads}.ts`、`no-eager-ai-imports.spec.ts`、`features/ai-tools/suggest-path/server/services/engines/agentic-engine.ts`
- **Findings**:
  - `growiAgent` の道具は、`RequestContext` の `user` を見て、その利用者の閲覧権限で検索し、ページを読む
  - サーバ側から止めずに呼ぶ入口は無い。前例は suggest-path の `agent.generate(prompt, { structuredOutput, maxSteps, abortSignal, requestContext })`。`abortSignal` で打ち切れる
  - 使えるかの判定は `isAiReady()`（有効、かつ言語モデルが 1 つ以上ある）。このモジュールは軽く、起動時に読み込んでよい
  - 会話は `getOrCreateThread({ memory, resourceId: userId, threadId? })` で作る。id を外から渡せる。持ち主が違う id を使うと例外になる。ブラウザ側の API は、id が UUID の形であることを検査する
  - 利用者の `resourceId` を持つ会話は、GROWI の AI の画面の一覧に自動で出る
  - `growiAgent` の指示文は、答えに URL やリンクを書かないよう求めている（ブラウザの画面が、開いたページを出典として並べるため）
  - 利用量の記録は、`growiAgent` の中で `'chat'` に固定されている
  - 起動時に AI の部品を読み込まないことを、`no-eager-ai-imports.spec.ts` が静的な import の連なりで検査する。chat-integration の経路は起動時に読み込まれるので、AI に触れるモジュールは dynamic import の向こうに置く
- **Implications**: 会話の id は計算で決める（下の Decision「チャットのスレッドと AI の会話の対応は、id を計算して決める」）。出典のリンクは、呼び出す側が道具の実行結果から作って答えに添える。AI に触れるのは `agent/growi-ai-runtime.ts` だけにし、入口（`agent/growi-ai-gateway.ts`）は Mastra も `features/mastra` も値としては読まない。入口の手順を、本物の Mastra の `Agent` と偽の言語モデルで試験できるようにするためで、入口が `features/mastra` を値として読むと、試験のたびに MongoDB の保存先などの AI 一式が読み込まれる

### インストール済みの Mastra の generate の結果と打ち切り

- **Context**: 設計は 2 つのことを前提にしている。(1) 道具が開いたページを `generate` の戻り値から取り出せる。(2) 打ち切られた `generate` は例外を投げずに結果を返す。AI を呼ぶ入口を作る前に、インストール済みのライブラリを実際に動かして確かめた
- **確かめた版**: `@mastra/core` 1.41.0（`apps/app/package.json` の指定は `^1.32.1`）、`@mastra/memory` 1.20.2、`ai` 6.0.197（偽の言語モデル `MockLanguageModelV3` は `ai/test` のもの）
- **確かめ方**: 本物の `Agent` に偽の言語モデルと小さな道具をつなぎ、ネットワークにも API キーにも触れずに `generate` を呼んだ。試験は `apps/app/src/features/chat-integration/server/agent/mastra-generate-library-contract.spec.ts`。版を上げてこの振る舞いが変わると、この試験が落ちる
- **Findings（偽の言語モデルの作り方）**:
  - `generate` は言語モデルの `doGenerate` を呼ぶ。`doStream` は呼ばない。試験で偽の言語モデルを作るときは `doGenerate` を差し替える（`doStream` だけを用意すると `Not implemented` で失敗する）
  - `doGenerate` は 1 回の呼び出しで答え全体を返すので、`generate` には「文字が少しずつ届く途中」が無い。「途中で打ち切る」に当たるのは、2 回目以降の言語モデルの呼び出しの最中に打ち切ることである
  - 言語モデルの呼び出しが失敗すると、Mastra は既定で 2 回やり直し、その間に実時間で待つ。試験で失敗させるときは `modelSettings: { maxRetries: 0 }` を渡す
- **Findings（道具が開いたページ）**:
  - 道具の結果は `result.toolResults` にある。1 件の形は `{ type: 'tool-result', payload: { toolCallId, toolName, args, result } }` で、`payload.result` が道具の出力そのもの
  - `result.toolResults` は、その実行のすべての段の結果を集めたもの（最後の段だけではない）。段ごとの結果は `result.steps[i].toolResults` にもある
  - 1 つの段で複数の道具を同時に呼んだとき、`toolResults` は道具を呼んだ順に並ぶ。道具が終わった順ではない（別に行った確認で、後に呼んだ道具を先に終わらせて確かめた。試験では固定していない）。「最初に開いた順に並べる」はこの並びに頼っている
  - `payload.toolName` は、agent の `tools` に登録したときの名前（`growiAgent` では `getPageContentTool`）で、道具の `id`（`get-page-content-tool`）ではない
  - 道具が例外を投げた呼び出しは `toolResults` に入らない（`toolCalls` には入る）。`{ result: 'not_found_or_forbidden' }` のように失敗を値で返した呼び出しは `toolResults` に入る
  - 会話の記録つきで 2 回目の依頼を実行すると、`toolResults` にはその回の道具の結果だけが入る。前の回の結果は混ざらない
  - `result.steps[i].content` は、同じ段の呼び出しの一部を落とすことがあった。取り出しには使わない
  - `getPageContentTool` の出力にはページの題名が無い（`pageId` と `path` だけ）。ブラウザの出典の一覧（`features/mastra/client/components/ChatSidebar/page-sources.ts` の `extractPageSources`）も、`pageId` と `path` だけを並べている
- **Findings（打ち切り）**:
  - 打ち切った `generate` は、どの時点で打ち切っても例外を投げずに結果を返した。試した時点は、呼ぶ前から打ち切り済み・最初の言語モデルの呼び出しの最中・2 回目の言語モデルの呼び出しの最中・道具の実行の最中、の 4 つ。打ち切りの理由（`AbortController.abort()` の引数）は、既定の `AbortError`、`AbortSignal.timeout` と同じ `TimeoutError`、ふつうの `Error` の 3 種類で試し、どれも同じだった
  - 返った結果には、打ち切られたことを示す欄が無い。`error` は `undefined`。上の 4 つの時点では、`finishReason` は `'tripwire'` で、`tripwire.reason` は `'Processor tripwire triggered'` になる（打ち切りとは関係のない文言）
  - 最後の言語モデルの呼び出しが終わった後（`generate` が返る直前、`onFinish` の中）に打ち切りの合図が出ると、`finishReason` は `'stop'`、`text` は答え全体のまま返り、`signal.aborted` は真になる。つまり `finishReason` が `'tripwire'` になるのは、それより前に打ち切った場合だけで、`finishReason` で打ち切りを判定するのは誤りである。この場合も、呼び出した側の上限の時間は過ぎているので、時間切れとして扱う
  - 打ち切りより前に終わった段の中身は残る。たとえば 1 段目が文章と道具の呼び出しを返し、2 段目の最中に打ち切ると、`text` には 1 段目の文章（途中までの答え）が入り、`toolResults` には 1 段目の道具の結果が入る
  - 道具の実行の最中に打ち切っても、道具は止まらずに最後まで動き、その結果も `toolResults` に入る。その後で言語モデルを呼び直すことはない
  - 出力の形を決めた（`structuredOutput`）呼び出しを打ち切ると、`object` は `undefined` で返る（例外にはならない）
  - 打ち切りの合図（`abortSignal`）は、言語モデルの呼び出しにそのまま渡る（試験で確かめた）。その先で送信中の HTTP 要求も止まることは、`@ai-sdk/openai` 3.0.69 のコードが `abortSignal` を HTTP 要求に渡していることを読んで確かめただけである。ほかの provider（anthropic・azure・google）は読んでおらず、実際の HTTP 要求でも試していない
  - 会話の記録つきの `generate` を 2 回目の言語モデルの呼び出しの最中に打ち切ると、利用者の文章と途中までの答え（1 段目の文章、道具の呼び出しとその結果）が会話の記録に保存され、次の依頼のときに言語モデルへ渡す内容に入る。確かめたのは試験用の `InMemoryStore` だけで、本番の MongoDB の保存先（同じ `Memory` を使う）では動かしていない
  - 打ち切り以外の失敗は例外になる。言語モデルの呼び出しの失敗は、そのエラーで `generate` が失敗する。出力の形を決めた呼び出しで、言語モデルの答えが形に合わないときは `MastraError`（`Structured output validation failed`）で失敗する

#### 設計の前提との照合（設計の修正は不要）

- 打ち切られた `generate` は例外にならず結果を返す: **YES**
- 打ち切られたかどうかは、呼び出した側の `signal.aborted` で見分ける: **YES**。結果の中には見分ける手段が無いので、これが唯一の方法である
- 道具が開いたページを戻り値から取り出せる: **YES**。`result.toolResults` から取り出せる

#### 取り出しと打ち切りの判定の決まり

上の結果から、AI の入口（design.md の「GrowiAiGateway」）と実行役（同「RunAgentRequest」）は次を守る。

- 出典は、`result.toolResults` のうち `payload.toolName === 'getPageContentTool'` かつ `payload.result.result === 'ok'` のものから、`payload.result.page` の `pageId` と `path` を取る。同じページを 2 回開く（見出しの一覧を読んでから、その節を読む）ので、`pageId` で重複を除き、最初に開いた順に並べる。ブラウザの `extractPageSources` と同じ決まりである。`AnswerSource` の `title` は道具の出力に無いので、`search` の答えと同じく `content/title-from-path.ts` の `titleFromPath`（最後の階層。ルート `/` はそのまま）で作る。`url` は GROWI のサイトの URL に `returnPathForURL(path, pageId)`（`@growi/core` の path-utils。ふつうは `/{pageId}`、ルート `/` は `/` のまま）をつないで作る
- 取り出しの関数は本番のファイル（`agent/opened-pages.ts` の `extractOpenedPages`・`toAnswerSources`）に 1 つだけ置き、ライブラリの振る舞いを固定する試験もそれを読み込む。同じ決まりを 2 か所に書かないため
- 打ち切りは、`generate` が返った後に `signal.aborted` を見て判定する。`finishReason`・`error`・`text` が空かどうかでは判定できない（途中までの答えが `text` に入っていることがある）。打ち切られたときは、途中までの答えも出典も使わない
- 結果を読む前に `signal.aborted` を見る。`classify`・`summarize` が先に `object` の形を検査して例外を投げる作りにすると、打ち切られたときに「形が違う」という失敗になり、時間切れの判定から漏れる
- `generate` は打ち切り以外の失敗では例外を投げるので、呼び出しを `try/catch` で囲む。`catch` の中でも先に `signal.aborted` を見て、真なら時間切れにする（suggest-path の `agentic-engine.ts` と同じ）。入口は、打ち切りの合図が出ていれば `aborted` を返し、合図が出ていないときの失敗は例外にする。実行役は `aborted` を `failed/timeout` に、例外を `failed/agent-error` にする
- 答えができた後に打ち切りの合図が出た場合（`finishReason` は `'stop'`、答えは全体）も、`signal.aborted` が真なら時間切れにする
- 打ち切られた `answer` の回は、利用者の文章と途中までの答えが会話の記録に残り、次の依頼で読み直される。入口はこれを消さない（ブラウザの AI を途中で止めたときと同じ扱いになる）

### 作成中（WIP）のページの自動削除

- **Context**: 要約のページを WIP で作ると、既定で 2 日後に消えるのではないか、という懸念を確かめた
- **Sources Consulted**: `apps/app/src/server/service/page/index.ts`（`create` の 5136〜5141 行、`updatePage` の 5542〜5549 行）、`server/models/page.ts`（`makeWip`・`publish`・`unpublish`）、`server/service/page/wip-page-cleanup-cron.ts`、`delete-expired-wip-page-by-system.ts`
- **Findings**:
  - `create` に `wip: true` を渡すと、子ページが無ければ `wipExpiredAt`（既定で 2 日後）が付く。本文が空かどうかは見ていない
  - 掃除は「`wip` が真、`wipExpiredAt` が過ぎた、子孫が無い」ページを消す。ここでも本文は見ていない
  - `updatePage` は、`wip` の指定が無い更新で `wipExpiredAt` を外す（コメント「Once updated it's exempt from automatic deletion」）。画面から作った WIP のページは、空で作られ、利用者が本文を保存した時点で期限が外れる。「本文があるページは消えない」のは、この更新のためである
  - `unpublish()` は、`wip` を真にして `wipExpiredAt` を外す
- **Implications**: 本文つきで直接 `create` すると、期限が付いたまま残る。要約のページは、作った直後に期限を外す（要件 5.18。下の Decision「要約のページは、作った直後に自動削除の期限を外す」）

## Architecture Pattern Evaluation — 答えを送る仕組み

| Option | Description | Strengths | Risks / Limitations | Notes |
|---|---|---|---|---|
| 通知の書き留めを種類つきに広げる（採用） | 同じ collection に `kind` を足し、「1 件を送る」部分だけを種類ごとに持つ | 送り直し・取り合い・定期処理が 1 つ。直後に送る経路も 1 つ | 既存の行に `kind` を補う migration が要る | 送り方を 2 通りにしない |
| 答え専用の collection と送り手 | 通知とは別に作る | 既存に触れない | 送り直しの仕組みが 2 つになる | 採らない |
| 書き留めずに直接送る | AI の答えができたら、その場で送る | 単純 | 送れなかったときに答えが消える。プロセスが止まると失われる | 採らない |

## Design Decisions — `agent` の実行と、答えをあとから送る仕組み

### Decision: 答えは、通知の書き留めを種類つきに広げて送る

- **Context**: 「GROWI が proxy へ、あとから何かを送る」は、通知と `agent` の答えで同じ問題である
- **Alternatives Considered**: 上の Architecture Pattern Evaluation
- **Selected Approach**: 書き留めに `kind` を足し、送り手は種類ごとの「1 件を送る」関数（`Deliverer`）を表（`OUTBOX_DELIVERERS`）で受け取る。表は全種類必須にし、種類を足して送り方を書き忘れると型検査で失敗する。通知を直後に送る経路（要件 2.10）は、この仕組みの「書き留めたらすぐ送り始める」（`requestDrain`）として 1 回だけ作る。送り方は失敗を例外で投げず、`sent`・`retry` の 2 つの判定を返す（例外を投げると、その行は `claimed` のまま 4 分残り、その drain は残りの行を送らずに終わる）
- **Rationale**: 送り直し・取り合い・定期処理を 2 つ持たない。答えも、書き留めてから送るので、送れなかったときに失われず、プロセスが止まっても取り直される
- **Trade-offs**: 既存の行に `kind` を補う migration が要る。答えの行の `in-progress`（proxy が配達中）と、呼び出しの失敗は、どれも回数に数える送り直しにする。数えないと、`in-progress` を返し続ける proxy に永久に送り直す

### Decision: 答えは 1 件の依頼につき 1 つだけにする

- **Context**: 実行役と、止まった実行の掃除が、同じ依頼の答えを同時に書き留めうる。答えの書き留めと、依頼の行を終える更新は、1 つの transaction ではない
- **Selected Approach**: 書き留めの collection に、答えの行に限った「連携と依頼の番号」の一意の部分索引を張る（名前は `relationId_1_requestId_1_command_answer_unique`。同じ欄の索引が schema 側に既にあるので、既定の名前は使えない）。実行役と掃除は、共通の `recordAgentAnswer`（`agent/record-agent-answer.ts`）で「答えを書き留める → `state: 'running'` を条件に行を `done` にする」の順に進める。書き留めが重複のエラー（E11000）なら、答えは既にあるとみなし、答えを書かずに行だけを終える。それ以外の失敗では行を `running` のまま残し、掃除に任せる。proxy も、届ける前に記録を「配達中」にする（proxy の research.md の決定 P22）
- **Rationale**: 答えの無いまま行を終えると、本人に何も届かない。行を終える更新が失敗しても、答えはもう書き留めてあるので、次の掃除が E11000 を受けて行を閉じれば済む
- **Trade-offs**: 7 分を過ぎてもまだ動いている実行（AI の呼び出しが合図を見るのが遅れた場合など）は、掃除の `failed/timeout` が先に届き、後からできた本当の答えは捨てられる。ページを作り終えていた場合はページだけが残る

### Decision: 依頼の行は、計算の前に一意の索引つきで書く

- **Context**: `handleWithIdempotency` は「探す → 計算する → 保存する」の順なので、同じ依頼が同時に 2 つ届くと AI が 2 回走る。要件 15.12 は、同じ人の依頼を同時に 1 件までにすることを求める
- **Selected Approach**: `agent` は `handleWithIdempotency`（`chat_processed_requests`）を通さず、受け付けの時点で `chat_agent_requests` に `running` の行を挿入する。索引は 2 つ（「連携と依頼の番号」の一意、「実行中は 1 利用者に 1 つ」の部分一意。後者は連携をまたいで数える）で、migration だけが作る（`autoIndex: false`。`syncIndexes` は使わない）。挿入が E11000 になったら、索引の名前を見ずに `exists({ relationId, requestId })` を引き、行があれば同じ依頼の再送として `accepted`、無ければ `busy` にする。行は `startedAt` から 24 時間で TTL の索引が消す（同じ時刻を 2 つの欄に持たないため、`expiresAt` 欄は持たない）
- **Rationale**: 同じ利用者の 2 件目かつ同じ番号が同時に来たとき、どちらの索引が先に重複を報告するかは決まっていない。索引の名前で判定して再送に `busy` を返すと、proxy が依頼の記録を消し、後で届く本物の答えが `unknown-request` で失われる。`handleWithIdempotency` を通さないので、`ai-unavailable` や `busy` が 24 時間繰り返されることもない
- **Trade-offs**: プロセスが止まって `running` のまま残った行は、掃除が拾うまで（始めてから 7 分を過ぎた後の最初の定期処理まで）その人を `busy` で断る

### Decision: proxy への呼び出しの打ち切りは、口ごとに決める

- **Context**: `sendSigned` には打ち切りが無く、proxy が応答しないと呼び出しが終わらない。直後に送る経路が、応答しない proxy で止まり続けないようにしたい
- **Selected Approach**: 口ごとの打ち切り `OP_DEADLINES_MS`（通知 15 秒、ほかは 10 秒。`Record<SignedProxyOp, number>` なので、口を足すと型エラーになる）を、`AbortSignal.timeout` で掛ける（axios の `timeout` は本文を少しずつ送る相手に効かない）
- **Rationale**: 通知は proxy が全部の宛先へ投稿し終えてから応答するので、一律 10 秒では、投稿できているのに失敗と数えられる
- **Trade-offs**: 打ち切りは `unreachable` になり、ふつうの失敗として送り直す。答えは proxy が `requestId` ごとに結果を覚えるので、送り直しても二重に届かない

### Decision: GROWI 側でも権限を判定し、実行の始めに AI と利用者を確かめ直す

- **Context**: 受け付けてから実行するまでの間に、管理者が AI を無効にしたり、利用者を停止したり、紐付けを付け替えたりしうる
- **Selected Approach**: 受け付けでは、`create-page` と同じくチャンネルの権限と紐付けの関門を GROWI 側でも通す（`command/command-endpoint.ts` の `handleAgent`。チャンネルの権限は、proxy と同じ `@growi/chat` の `judge` で判定する。読み取り専用・無効な利用者は `forbidden`）。その後に、AI が使えるか（`isAiReady()`）を確かめて行を挿入する（`agent/handle-agent-command.ts`）。実行の始めに、AI がまだ使えるかと、利用者がまだ使えるか（`resolveActor(row.relationId, row.actor)` で、利用者がいて・`writeDenied` が `null` で・紐付けの先が行の `userId` と同じ人）を確かめ直し、どちらかが駄目なら AI を呼ばずに `failed/agent-error` にする
- **Rationale**: 受け付けた後に AI を無効にしても、モデルの設定が残っていれば実行が進んでしまい、要件 15.4 に反する。紐付けの先が別の GROWI ユーザーに替わっていたら、実行中の枠（1 人 1 件）を持つ人とは別の人として AI とページの作成が動く。理由を `agent-error` にするのは、protocol の失敗の理由に「AI が使えない」「利用者が使えない」が無く、`forbidden` の文は「そのパスにページを作る権限がない」で質問の依頼に合わないためで、`agent-error`（「エラーが起きました。時間を置いて、もう一度」）がいちばん害が少ない
- **Trade-offs**: 本人には本当の理由が伝わらない。protocol に「AI が使えない」「利用者が使えない」の専用の理由は足さず、`agent-error` のままにする（2026-12-07 にユーザーが決定）。再送の見分けは AI の判定より後にあるので、受け付けた後に AI を無効にされ、同じ番号が再送されると `ai-unavailable` で断られ、proxy が記録を消して答えが失われる（proxy は同じ番号を送り直さないので起きにくい）

### Decision: チャットのスレッドと AI の会話の対応は、id を計算して決める

- **Context**: 同じスレッドでの続きの依頼を、GROWI の 1 本の会話にする（要件 15.14）。proxy は対応表を持たない（要件 7.8）
- **Alternatives Considered**:
  1. GROWI に対応表（スレッド → 会話の id）を持つ
  2. proxy が、チャット側の id だけから作った文字列（会話の鍵）を依頼に載せる。GROWI は、連携・GROWI ユーザー・会話の鍵から UUID v5 を計算して、会話の id にする
- **Selected Approach**: 2。会話の鍵は proxy の `conversationKeyOf`（「同じスレッドなら同じ」という 1 つの決まり。proxy の research.md の決定 P20）。GROWI は `agent/conversation-thread-id.ts` の `conversationThreadIdOf({ relationId, userId, conversationKey })` で、3 つを JSON の配列にした文字列から UUID v5 を作る（区切りの文字が部分の中にあっても、別々の入力が同じ id にならない）。AI の入口の `answer` は会話の id ではなく `{ relationId, conversationKey }` を受け取り、id は入口の中で `user._id` から計算する
- **Rationale**: 表も掃除も要らない。同じ入力からは同じ id が出るので、プロセスをまたいでも続きになる。GROWI ユーザーの id を入力に入れるので、紐付けを付け替えた後に、他人の会話の id と重ならない（重なると `getOrCreateThread` が例外を投げる）。UUID の形なので、利用者は GROWI の AI の画面から開いて続けられ、削除もできる。入口の中で計算するのは、呼び出し側が別の利用者で計算した id を渡せないようにするため
- **Trade-offs**: 利用者が GROWI 側でその会話を削除すると、次の依頼で同じ id の新しい会話が作られる。名前空間の UUID はファイルの中の定数で、変えると、それまでのチャットの会話がどれも続かなくなる。チャンネルのスレッドでも同じ決まりが働くが、会話は利用者ごとに分かれる。id を先に作られる危険は下の Risks & Mitigations

### Decision: 依頼の種類の判断と要約には、会話の記録を使わない

- **Context**: `growiAgent` を会話の記録つきで呼ぶと、渡した文章がすべて利用者の会話に残り、後の依頼で読み直される
- **Selected Approach**: 種類の判断（質問か、要約か、パスの指定はあるか）と、要約の作成は、会話の記録なし・出力の形を決めた `generate` で行う。質問への答えだけを、会話の記録つきで行う
- **Rationale**: チャットの会話の全文が、利用者の AI の会話に残るのを避ける。要約の結果はページとして残る
- **Trade-offs**: 要約の依頼は、AI の会話の一覧に出ない（要件 15.18 に明記した）。1 件の依頼で AI の呼び出しが 2 回（種類の判断と、答えか要約）になり、利用量の記録も 2 件できる（下の Risks & Mitigations）

### Decision: 出典のリンクは、呼び出す側が添える

- **Context**: `growiAgent` の指示文は、答えにリンクを書かないよう求めている。チャットには、出典を並べる画面が無い
- **Selected Approach**: 答えを作った実行の中で、ページを読む道具が開いたページを集め、題名と URL の一覧として答えに添える。取り出し方は上の「インストール済みの Mastra の generate の結果と打ち切り」で確かめた
- **Rationale**: `growiAgent` そのものは変えない（AI Agent は使う側に徹する）

### Decision: 要約のページは、作った直後に自動削除の期限を外す

- **Context**: 上の Research Log「作成中（WIP）のページの自動削除」
- **Selected Approach**: `performWriteCommand`（`command/perform-write-command.ts`）に、作成の選択肢（`wip`・`grant`）と「自動削除の期限を外す」（`clearWipExpiry`）を渡せるようにする。要約のページは `wip: true` で作り、作った直後に `{ _id, wip: true }` を条件にした 1 回の更新で `wipExpiredAt` を消す（`unpublish()` と同じ状態。GROWI の `clearWipExpirationOf` と同じ形で、ページ全体の `save()` はしない）。期限を消すのに失敗しても、ページはもうあるので `created` を返し、`pageId` とパスを入れてログに書く
- **Rationale**: 「一度でも更新されたページは自動で消さない」という既存の考え方に合わせる。本文を書いたのは AI だが、頼んだのは本人であり、勝手に消えると困る。作れなかったと答えると事実と違い、やり直すと `path-conflict` になる
- **Trade-offs**: ページの保存のあとに更新が 1 回増える。期限を消すのに失敗したページは、ログを見た運用者が直さないと 2 日後に消える
- **関連して決めたこと**:
  - パスの指定が無いときは、本人のメモ置き場に `<yyyy-MM-dd> <題名>` で、本人だけが閲覧できる（`GRANT_OWNER`）ページとして作る。日付はサーバーの地方時の日付。題名に何も残らないときは `Chat summary` にする
  - 管理者が `security:disableUserPages` を有効にしている GROWI では、メモ置き場を `/memo/<username>/` にする（2026-11-17 にユーザーが決定。要件 5.10）。`pageService.create` はこの設定を見ないので、`/user/<username>/memo/...` に作ると本人も開けないページができるためである。メモ置き場のパスは suggest-path と同じ純粋関数 `memoAreaPath(user, disableUserPages)` で決める（suggest-path は親の公開範囲を引き継ぐが、要約のページは本人だけにする）
  - パスの指定があれば、`create-page` と同じく、そのパスの既定の公開範囲（いちばん近い祖先のページの範囲）にする。非公開チャンネルの要約を全員に公開される場所に指定すると、全員に見えるページになるが、それを受け入れる（2026-11-12 にユーザーが決定）。使えるパスかどうかと権限は、`create-page` と同じ `isCreatablePage` の関門と、`pageService.create` の公開範囲の検査に任せ、自前の権限判定は作らない
  - ユーザー名に `+` や `#` を含む外部認証のユーザーは、メモ置き場が `forbidden` になる。受け入れる
  - suggest-path でパスを提案させることはしない（パスは本人のメモ置き場に決めた）

### Decision: ページができていれば、上限の時間を過ぎていても「ページを作りました」を返す

- **Context**: 実行には 5 分の上限がある。ページの作成は打ち切りの合図を受けないので、上限の直前に作成を始めると、作り終えたのが上限の後になる
- **Alternatives Considered**:
  1. 上限を過ぎていれば `failed/timeout` にする（打ち切られたら失敗にする、の決まりのまま）
  2. ページができていれば `page-created`（リンクつき）を返す
- **Selected Approach**: 2（2026-11-17 にユーザーが決定。要件 15.10 の例外）。`createSummaryPage` が `created` を返したら、その間に上限の合図が出ていても `page-created` を書き留める。`path-conflict`・`forbidden` は、上限を過ぎた後でもその理由を返す
- **Rationale**: 1 では、ページは残るのにリンクが届かず、本人はページの場所を知らないまま、やり直すと同じ日・同じ題名なら `path-conflict` になる。要件 15.6（答えができたら、時間にかかわらず送る）とも一致する
- **Trade-offs**: この例外が効くのは、掃除がその依頼に答えるまで（始めてから 7 分を過ぎた後の最初の定期処理まで）である。それより後に終わった実行の `page-created` は、答えの一意の索引に断られて捨てられ、ページだけが残る

### Decision: 会話の求めが呼び出しの失敗で終わったら、会話の失敗の理由を付けずに返す

- **Context**: 会話の求め（`fetchConversation`）は、proxy が答えた失敗（`not-in-channel`・`rate-limited` など）と、proxy が答えを返さなかった失敗（打ち切りを含む `unreachable`・`http-error`・`malformed-response`・`rejected` など）で終わりうる
- **Selected Approach**: proxy が答えを返さなかったときは、`failed/conversation-unavailable` を `conversationFailure` なしで返す。proxy が答えた失敗は、その理由と `remedy` をそのまま渡す。読めた発言が 0 件なら、proxy の件数を信じずに `empty` にして要約しない
- **Rationale**: `rate-limited` を付けると、proxy の文は「チャットサービスの制限で」と原因をチャットサービスのせいにする。`conversationFailure` が無いときの proxy の文は「会話を読めませんでした。時間を置いて、もう一度依頼してください。」で、要件 5.17 の「時間を置いて」を満たし、原因を偽らない
- **ユーザー確認済み**（2026-12-07）: 会話の求めが呼び出しの失敗で終わったときは、`conversationFailure` を付けずに `failed/conversation-unavailable` を返す（上の決定の内容）

## Synthesis — `agent` の実行と、答えをあとから送る仕組み

- **一般化**: 「GROWI が proxy へ、あとから何かを送る」は、通知と答えで同じ問題として 1 つの書き留めと送り手で扱う（上の Decision「答えは、通知の書き留めを種類つきに広げて送る」）
- **既にあるものを使う**: 署名・口の表・`resolveActor`・`performWriteCommand`・`getOrCreateThread`・`isAiReady` は、そのまま使う。suggest-path のパスの提案は使わない（パスは本人のメモ置き場に決めた）。メモ置き場のパスの決まりだけを suggest-path と共有する

## Risks & Mitigations — `agent` の実行と、答えをあとから送る仕組み

- **AI の実行の途中でプロセスが止まる** — 依頼を collection に書き留め、始めてから 7 分（実行の上限 5 分＋少し超えた実行の余裕）を過ぎた `running` の行を定期処理の掃除が見つけて、`failed/timeout` の答えを送る。掃除は古い順に 1 回 50 行までで、読み直しはしない
- **書き留めが失敗し続ける行が 50 行より多く積もる** — 古い順なので、新しい行には掃除が届かない。失敗の原因は DB の不調のように全部の行に共通のはずなので、今は何もしていない
- **同じ依頼が同時に 2 つ届き、AI が 2 回走る** — 依頼の行を、計算の前に一意の索引つきで書く（上の Decision「依頼の行は、計算の前に一意の索引つきで書く」）
- **答えの文章（本人の権限で読める内容）がデータベースに残る** — 送れた時点で、種類に関係なく送り手が本文（`answer`）を消す。諦めた答えの行は、書いた時刻（`createdAt`）から 7 日で消える（行は書かれてからおよそ 25〜30 分で諦めるので、諦めてから 7 日弱）。消すための索引は migration が名前を明示して作る（`createdAt_1_command_answer_given_up_ttl`。schema 側の「送れた行の期限」の索引と同じ欄だが、名前と部分条件が違うので両方作れることを MongoDB 6.0 と 8.x で確かめた）
- **`keep` の権限の行が残っている** — migration（`20261116150000-remove-keep-channel-permissions`）で消す。protocol の `parseRelationSettings` は知らない `commandName` の行が 1 つでもあると設定全体を断るので、この migration が先に流れていることが前提になる（開発用 DB を `pnpm run dev` だけで起動すると未適用のことがある。`pnpm run dev:migrate` を流す）
- **利用量の記録が、ブラウザの AI の利用と区別できない** — `growiAgent` の中で `'chat'` に固定されているので、変えない（AI Agent は使う側に徹する）。1 件の `agent` の依頼で、利用量の記録が 2 件できる（種類の判断と、答えか要約。ブラウザの AI はやり取り 1 回で 1 件）。design.md にこの事実を書いてある。受け入れるかは、まだ決めていない
- **会話の id を先に作られる（受け入れた危険）** — ブラウザの AI の `POST /mastra/message` は、まだ使われていない UUID を `threadId` に渡すと、その id の会話を呼び出した人の持ち物として作る。そのため、連携の id・相手の GROWI ユーザーの id・会話の鍵の 3 つを知っている人は、相手の会話の id を先に作っておける。そうすると、相手のその会話での `agent` の依頼は、`getOrCreateThread` が「Thread does not belong to the resource」で失敗し続ける。相手の会話の中身が漏れることはなく、連携の id は管理者の API でしか見えないので、この危険を受け入れた
- **打ち切られた回が会話の記録に残る** — 利用者の文章と途中までの答えが残り、次の依頼で読み直される。ブラウザの AI を途中で止めたときと同じ扱いなので消さない。本番の MongoDB の保存先では確かめていない（proxy の research.md の「実機での確認を #194404 へ引き継ぐ項目（未確認）」）
- **v5 に移行していない GROWI** — `app:isV5Compatible` が偽の GROWI では、`createV4` が `wip` を無視するので、要約のページが作成中（WIP）にならない（要件 5.9 を満たさない）
- **試験の回し方** — app の chat-integration の試験は `MONGO_URI='mongodb://mongo:27017/growi_test_chat?replicaSet=rs0'` を付けて 1 ファイルずつ回す（共有の mongo は全体を並列で回すと接続が切れる）。`turbo run test` は既定（strict）で `MONGO_URI` を試験に渡さず、トランザクションを使う spec が落ちる。`agent/run-agent-request.spec.ts`・`agent/sweep-stale-agent-requests.spec.ts` は固定の DB 名（`growi_test_unit_run_agent_request`・`growi_test_unit_sweep_stale_agent_requests`）を使うので、同じ spec を同時に 2 つ走らせない。`.integ.ts`（`summary-page`・`command-endpoint`・`create-page-defaults`・`unlinked-to-linked-write`）は git 管理外の `bulk-export.generated.ts` が要るので、先に `apps/app` で `node bin/build-bulk-export-css.ts` を流す
- **`isDuplicateKeyError` が重複している** — `apps/app/src/features/chat-integration` の中に同じ関数が 7 か所ある（`signature-guard.ts`・`pairing/inherit-account-links.ts`・`agent/handle-agent-command.ts`・`agent/record-agent-answer.ts`・`account-link/account-link-service.ts`・`keys/key-store.ts`・`command/command-endpoint.ts`）。1 か所にまとめるのは別の変更で行う
- **`OP_ENDPOINTS.command.requirementIds` に `15` が無い** — `agent` は `command` の口で運ばれるが、`packages/chat/src/endpoints/op-names.ts` の `OP_ENDPOINTS.command.requirementIds` と protocol の design.md の口の表の行は `3, 4, 5, 6, 14` のままで `15` を含まない。コードと表は互いに写しなので、`15` を入れるなら両方を一緒に変える
