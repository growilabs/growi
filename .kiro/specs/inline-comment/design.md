# Technical Design: inline-comment

## この文書に何を書き、何を書かないか（Write / Don't-Write test）

この設計文書を今後編集するときは、追加・維持する内容ごとに次の問いを当てる：**そのコードとテストファイルを読めば、読み手はこの内容を自分で再構築できるか？** できるなら、この文書には書かない。

| 書く | 書かない |
|---|---|
| 実際に調査しないと分からない事実（コードをざっと読んだだけでは分からない挙動、外部ライブラリの隠れた仕様） | 関数シグネチャ・ファイル配置図・「どのファイルに何があるか」 |
| 採用しなかった設計（特にどんな形を検討し、なぜ却下したか） | ありふれた実装のありふれた説明 |
| 自動テストが**検出できない**残課題 | どのテストが何をカバーしているかの一覧（rot するのでテスト自体を読む） |
| コードから再構築できない手動検証手順（再現環境の作り方、何を見るか、合否のしきい値） | 差分の有無・実装時期などの時点情報 |

迷ったら書かない。コードから読み取れる内容を書いても、コードが変わった瞬間に静かに古くなり、文書全体の信頼性を損なう。

## Overview

インラインコメント機能は、ページ本文の読み取り専用ビュー（`RevisionRenderer.tsx` がレンダリングした結果）に対して、閲覧者が選んだテキスト範囲を対象としたコメントを作成・閲覧できるようにする。位置情報はDOM XPathやmarkdownソースの文字オフセットではなく、レンダリング後のプレーンテキストに対する「選択文字列（exact quote）＋前後文脈（prefix/suffix）＋おおよそのオフセット」（W3C Web Annotation Data Model の TextQuoteSelector/TextPositionSelector 相当）として保存し、表示のたびにクライアント側で再検索してハイライトを復元する。

**Users**: ページ閲覧者・編集者が、本文の特定範囲について議論するために利用する。
**Impact**: 既存のページ末尾コメントスレッド（`apps/app/src/features/comment/`、`/_api/comments.*`）の**投稿・編集・削除・通知の挙動は変更しない**。データは既存の `comments` Prisma/Mongooseモデルに新しいフィールドを追加する形で共存させ、新しい種類の行（インラインコメント）を区別するための識別フィールドを1つ追加する。旧式の一覧取得（`/_api/comments.get`）は、この新しい種類の行を返さない。旧式の一覧取得が使う取得関数（`findCommentsByPageId`／`findCommentsByRevisionId`）がインラインコメントの行を除いて返し、この約束は `comment` スペックの要件 5.2 が定める。インラインコメントを画面に出すための取得と、ページのコメント件数は、`comment` スペックが持つ（`GET /_api/v3/comments` が通常コメントとインラインコメントを1つの平らな一覧で返し、件数はインラインコメントも合算する）。既存の `RevisionRenderer.tsx` に対する変更は「コンテナへのref転送」1点のみに限定する。本文レンダリング用コンポーネントのうち `Header.tsx`／`TableWithEditButton.tsx`／`DrawioViewerWithEditButton.tsx` の3つには、条件付き表示の編集ボタンのアイコン要素へ `aria-hidden="true"` を付与する変更が入る（本文テキストの抽出範囲を安定させるための標準属性の付与であり、これらのコンポーネントの表示条件・振る舞い・見た目は変えない）。同じ目的で、添付ファイルの表示（`RichAttachment.tsx`、`packages/ui` の `Attachment.tsx`）のアイコンと投稿者のアバターを包む要素には `GROWI_DECORATION_ATTR`（`@growi/core` の定数）を付与する（同じく表示・振る舞いは変えない）。既存の `PageView.tsx` に対する変更は、本文コンテナへの参照を得るための配線と、この機能のクライアントコンポーネント3つ（`SelectionCapture`／`InlineCommentHighlight`／`InlineCommentBodyInteraction`。いずれも `next/dynamic(..., { ssr: false })` 経由）およびフック2つ（`useAnchorResolver`／`useSWRxInlineComments`）の組み込みで構成される。`InlineCommentForm` はこの一覧に含まれない——`SelectionCapture` の内部で描画される子コンポーネントであり、`PageView.tsx` が直接組み込むわけではない。また `PageView.tsx` は、この配線とは別に、本文サブツリーを `useMemo` で作った要素（値）としてレンダーする。`useCallback` で作った関数を要素の型にすると、依存が変わるたびにサブツリー全体が再マウントされ、`SelectionCapture` の入力途中のフォームが消えてしまうためである。

### Goals
- 文字単位で選択したテキスト範囲にインラインコメントを作成・表示できる（1.1–2.6）
- インラインコメントへの返信をスレッドとして持てる（1.8–1.9）
- 本文編集後もベストエフォートで対象範囲を再アンカーし、失敗時はハイライトなしでコメントを保持する（5.1–5.5）
- 既存のメンション通知・ハイライト機構をそのまま再利用する（3.1–3.2）
- 解決/未解決を管理できる（4.1–4.5）
- 共有リンク画面にインラインコメントのUIを出さない（6.2）
- 起点コメント・返信の投稿者本人が、通常コメントと同じ権限モデルで編集・削除できる。解決済みのインラインコメントは本文中から見えなくなる（一覧には残る）（18.1–18.9, 2.7–2.8, 15.5, 15.12）
- 作成の起点と入力フォームを、選択範囲の上側・カーソルがある側の端に出す。フォームは上方向に伸び、幅は内容と画面幅に合わせる（19.1–19.7, 23.1–23.5）
- 画面最下部の一覧で、解決済みのインラインコメントを既定で折りたたみ、1件ずつ、または一覧右端のメニューからまとめて展開できる（20.1–22.7）

### Non-Goals
- エディタ（Yjs共同編集セッション）内でのインラインコメント作成・表示
- 共有リンク画面でのインラインコメントの表示・作成
- コメントの取得（一覧）とページのコメント件数の数え方（`comment` スペックが持つ）
- @メンション機能自体の変更
- 一覧での折りたたみ・展開の状態の保存（サーバー・ブラウザとも保存しない。ページを開き直すと既定に戻る）

## Boundary Commitments

### This Spec Owns
- 既存 `comments` Prisma/Mongooseモデルへの拡張フィールド（`isInline`／アンカー4項目／`anchorOriginRevisionId`／`resolvedById`／`resolvedAt`）と、それらが `true` である行（インラインコメントのスレッド。起点・返信とも）に対する作成・解決トグル・更新・削除を提供する新規 `apiv3` ルート（`/_api/v3/inline-comments*`）。読み取りのルートは持たない（後述のOut of Boundary参照）
- 起点コメント・返信の編集・削除を、投稿者本人限定で（通常コメントと同じ権限判定に従い）画面最下部の一覧および本文中プレビューポップオーバー（編集のみ）から提供する
- クライアント側のテキスト選択キャプチャ、アンカー計算（quote/prefix/suffix/おおよそのオフセット）、表示時の再アンカー（完全一致→あいまい一致→ハイライトなし）、ハイライト描画
- 解決/未解決状態とその操作者・日時の記録（起点コメントのみが状態を持つ）
- 通常コメントとの共通部品（`apps/app/src/client/components/PageComment/DeleteConfirmAlert.tsx`／`CommentEditDeleteButtons.tsx`／`CommentRevisionLink.tsx`）の新設と、それに伴う `Comment.tsx`／`CommentControl.tsx`／`Comment.module.scss`／`ReplyComments.tsx`／`PageComment.tsx` の見た目・マークアップの変更（削除確認方式のモーダルからインライン警告帯への変更、編集・削除アイコンの共通化、`.page-comment-control` の配置をヘッダー行の`ms-auto`flowへ）
- 画面最下部の一覧での、解決済みインラインコメントの折りたたみ状態（画面上だけの状態で保存しない）とその表示の切り替え、および一覧右端のメニュー（`PageComment.tsx` への組み込みを含む）。通常コメント（`Comment`）の表示は折りたたみの対象にしない

### Out of Boundary
- 既存コメント（`isInline` が `true` でない行）の投稿・編集・削除・通知に関する**機能・データフロー**の変更 — 既存の呼び出し元から見た振る舞い・API契約は変わらない（見た目・マークアップの共通化は上記This Spec Ownsの対象）
- エディタ（Yjs共同編集セッション）内でのインラインコメント作成・表示、CodeMirror/Yjsのドキュメントモデルやawareness機構への変更
- 共有リンク画面でのインラインコメントの表示・作成
- コメントの取得と件数。`comment` スペックが持つ：コメント一覧 API（`GET /_api/v3/comments`。共有リンク経由でもインラインコメントを含めて返す）、画面側の取得（共有の取得フック `useSWRxCommentList`（キー `['/comments', pageId, shareLinkId]`）と、それを起点コメントと返信の親子にして返す `useSWRxInlineComments` の取得部分・`groupInlineComments`。ファイルは `features/inline-comment/client/` にある）、旧式 `/_api/comments.get` がインラインコメントを返さないこと（`findCommentsByPageId`／`findCommentsByRevisionId` の除外）、ページのコメント件数（`Page.commentCount`）の数え方と、インラインコメントの書き込みに伴う件数の更新
- 本文レンダリングパイプライン（rehype/remarkプラグイン構成、`generateViewOptions`）自体の変更。`RevisionRenderer.tsx` へのref転送以外、レンダリングパイプラインには一切触れない。本文レンダリング用コンポーネントのうち、条件付きで表示される操作ボタンのアイコン要素に `aria-hidden="true"` を付与する3ファイル（`Header.tsx`／`TableWithEditButton.tsx`／`DrawioViewerWithEditButton.tsx`）のみ例外とする——これは標準属性の付与であり、表示条件・クリック時の振る舞い・見た目はいずれも変更しない（後述「本文テキストの抽出範囲」参照）
- 解決済みオフセットの永続キャッシュ（設計の簡素化として意図的に見送り。詳細はArchitecture節参照）

### Allowed Dependencies
- `comment` スペックが持つ画面側の取得：`useSWRxInlineComments` が返す、起点コメントと返信の親子の一覧（`InlineCommentWithReplies[]`）と、その元になる共有の取得フック `useSWRxCommentList`・型 `ICommentListItem`。本文のハイライトと末尾の一覧は、この親子の一覧を使って描く。依存の向きは「`inline-comment` → `comment`」のみ。`InlineCommentService` は、ページのコメント件数を更新する関数（`updateCommentCount`）を依存として受け取り、作成・返信の作成・削除・返信の削除のあとに呼ぶ（呼ぶ条件と失敗時の扱いは `comment` スペックが定める）
- 既存 `comments` Prisma/Mongooseモデルへの直接的なフィールド追加。`.claude/rules/model.md` の通り、Mongooseスキーマ（`apps/app/src/features/comment/server/models/comment.ts`）と `apps/app/prisma/schema.prisma` の両方を同期させる
- 既存の `replyToId` フィールドと、返信のネスト構造を返す取得パターン（既存クライアントの `ReplyComments.tsx` が確立した表示パターンを参考にする）
- `crowi.commentService.prepareMentionNotifications`（`apps/app/src/server/service/comment.ts`）— メンション通知経路の再利用。同一 `comments` テーブル・同一 `comment_id` 空間を使うため、**変更なしでそのまま呼び出せる**
- `apps/app/src/interfaces/activity.ts` の `SupportedAction` — 新しい `ACTION_INLINE_COMMENT_*` 定数を追加する
- 既存 `apiv3` ミドルウェアチェーン（`accessTokenParser` → `loginRequired` → express-validator → `apiV3FormValidator` → `res.apiv3()`/`res.apiv3Err()`）、`revision-diff` フィーチャーモジュールが確立した構成規約（`interfaces/` + `server/{service,routes}`）
- 外部ライブラリ `approx-string-match`（新規直接依存、あいまい一致の実装に採用。選定理由は後述）
- `RevisionRenderer.tsx` が `forwardRef` で転送するコンテナDOM要素への参照（この設計唯一のレンダリングパイプライン変更点）。ただし`PageView.tsx`とこのrefの間に挟まる`PageContentRenderer.tsx`はこのrefを中継しない。そのため`PageView.tsx`は、`PageContentRenderer`（スライド表示のときは`SlideRenderer`）を自前の`<div ref={pageBodyContainerRef}>`で包み、この要素を本文コンテナとして`SelectionCapture`／`InlineCommentHighlight`／`InlineCommentBodyInteraction`／`useAnchorResolver`に渡している。`RevisionRenderer.tsx`のrefには、現在どの呼び出し元もrefを渡していない
- `GROWI_IS_CONTENT_RENDERING_ATTR`/`GROWI_IS_CONTENT_RENDERING_SELECTOR`（`@growi/core/dist/consts`）— [auto-scroll](../auto-scroll/) スペックが確立した「レンダリング状態属性プロトコル」を静定検知にそのまま再利用する（後述）。drawio・mermaid・plantUML・lsxはこのプロトコルに既に参加している
- `prisma.comments.removeWithReplies(id)`（既存、`apps/app/src/features/comment/server/models/comment.ts`）— 通常コメントの削除が使っているカスケード削除を、起点インラインコメント削除時の返信道連れ削除にそのまま流用する
- `NotAvailableIfReadOnlyUserNotAllowedToComment`（既存、`apps/app/src/client/components/NotAvailableForReadOnlyUser.tsx`）— 一覧・ポップオーバーの編集・削除操作に組み込み、通常コメントと同じリードオンリー制限をかける
- `packages/editor` の `CodeMirrorEditorComment`／`useCodeMirrorEditorIsolated`（既存） — `MentionAwareCommentInput`の土台として利用する。`MentionAwareCommentInput`は、`useCodeMirrorEditorIsolated`の次の2つの性質を前提にしている：初期化が終わっていないエディタ（`view`／`state`が未設定）は共有atomに入らない（最初の値としても入らない）。エディタを持つ側（`container`を渡したフックのインスタンス）がアンマウントされると、そのキーのatomが空に戻る（理由は research.md「`useCodeMirrorEditorIsolated` の初期値が復元されない2つの原因」）。この機能固有のロジックはpackages/editor側には無い

### Revalidation Triggers
- `comments` Prisma/Mongooseスキーマの構造変更、特に `isInline` の意味・型・デフォルト値の変更
- `comment` スペックの `ICommentListItem` のインライン用の項目（`isInline`／`replyToId`／アンカー4項目／`anchorOriginRevisionId`／`resolvedAt`／`resolvedById`）や、共有の取得フックのキー `['/comments', pageId, shareLinkId]` が変わる場合。`groupInlineComments` の起点と返信の見分け方と、書き込み後の再取得で本文のハイライトと末尾の一覧が一緒に更新される前提を再確認する
- `getMentionedUsers`（`prisma.comments.findUnique` を直書き）のクエリ対象コレクションが変わる場合
- `SupportedAction` の値の削除・リネーム
- `PageView.tsx` が本文を包む `<div ref={pageBodyContainerRef}>` の中身が変わる場合（この要素が本文の描画結果だけを含む前提で、選択のキャプチャ・アンカー解決・ハイライトがこの要素を本文コンテナとして使う）。`RevisionRenderer.tsx` のref転送は、この機能の配線では使っていない
- `GROWI_IS_CONTENT_RENDERING_ATTR` プロトコルに参加するコンポーネントの追加・変更。添付ファイル埋め込み（Ref/Refs/RefImg/RefsImg/Gallery、RichAttachment）は [auto-scroll](../auto-scroll/) スペックの時点でこのプロトコルへの参加が見送られており、これらを含むページでは埋め込みの内容が確定する前のテキストに対してマッチングが走ることがある。埋め込みが確定する際のDOM変化そのものは静定シグナルを発火させるため（後述 `use-container-settle`）、その変化が監視期間（マウント時点から10秒）の内側で起きれば、誤ったマッチング結果はその発火による再計算で自己修復する。ただしこれらの埋め込みはレンダリング状態属性プロトコルに参加しておらず、確定までの時間はネットワーク次第であるため、監視期間の内側に収まる保証はない。監視期間を過ぎてから確定した場合はハイライトのズレがページを開き直すまで残るため、残存するリスクとして扱う
- 静定シグナルの発火条件（`use-container-settle` が「描画が落ち着いた」と判定する条件）が変わる場合、`useAnchorResolver` の再計算タイミング全体に影響する
- `renderedTextOf` の除外条件（`.katex` または `aria-hidden="true"`）が変わる場合、その変更以前に作成されたアンカーの再アンカー成否に影響しうる。KaTeX（数式）のDOM出力構造（`.katex` クラス）が変わる場合も同様に前提が崩れる
- `.wiki` 配下に、条件付きで表示される操作用の画面要素（アイコン用の素のテキストノードを持つもの）が新たに追加された場合、同じ `aria-hidden="true"` の付与を横展開する必要がある
- `_comment-inheritance.scss` の `%bg-comment`／`%comment-section`／`%user-picture` の中身が変わったとき（通常コメントの箱とインラインコメントの箱の両方が同時に変わる、共有の抽象のため。`%user-picture` はポップオーバーの投稿者アイコン（`InlineCommentPreviewPopover.module.scss`）にも効く）
- `packages/core-styles/scss/bootstrap/theming/_root.scss` のprimary/secondary限定の絞り込みが外れたとき（`--bs-warning-*` 等がテーマ対応になれば、専用のカスタムプロパティを持つ理由が薄れる）
- `Comments`／`PageComment` の呼び出し元が増えたとき（共有リンク画面（`ShareLinkPageView.tsx`）に `inlineComments` が渡らないことを再確認する。`PageComment` が使う `useSWRxPageComment` は共有の一覧を取得するが、`isInline` が `true` の行を除いて返すため、インラインコメントは `PageView.tsx` から `inlineComments` として渡されたときだけ表示される。共有リンク経由の API はインラインコメントも返すので、画面に出さないことは、次の2点だけで実現している：共有リンク画面が `inlineComments` を渡さないこと（`PageView.tsx` も共有リンクの文脈では `useSWRxInlineComments` に `null` を渡す）と、`useSWRxPageComment` の除外）
- `PageView.tsx` の `inlineCommentAnchors`／`bodyInlineComments`／`visibleResolvedRanges` が別の理由で変更された場合、「アンカー解決とスクロールナビゲーションは解決済みコメントも含めた全件に対して行う（`inlineCommentAnchors`は未フィルタのまま）」「本文中のハイライト・当たり判定・ポップオーバーだけを解決済み除外した`visibleResolvedRanges`経由で描画する」という2段構えの分離が保たれているか再確認する必要がある。`inlineCommentAnchors`自体を`.filter((c) => c.resolvedAt == null)`してしまうと、一覧クリックでの解決済みコメントへのスクロールナビゲーション（Requirement 16.1）が壊れる（`scrollToRange` が解決済みコメントを見つけられなくなる）
- `removeWithReplies` の挙動（例えば `isInline` によるフィルタが追加される等）が変わった場合、起点コメント削除時の返信道連れ削除が引き続き機能するか再確認する必要がある
- `IInlineComment`／`InlineCommentReply` の形（フィールドの追加・削除）が変わった場合、更新用DTOとサービス側の行形状チェック（起点／返信の判別）を再確認する必要がある
- 書き込み系7ルートのパス、HTTP メソッド、入力、応答の項目を変える場合、同じ変更で各ルートの `@swagger` を直す。7ルートは公開 API 仕様に載っており（要件25）、パスと HTTP メソッドから SDK の関数名が、入力と応答の項目から SDK の型が生成されるため、変更は growi-sdk-typescript と GROWI MCP サーバーの利用者に影響する
- `packages/editor` の `useCodeMirrorEditorIsolated`（共有atomのライフサイクル）が変わる場合、`MentionAwareCommentInput` の一度きりの`initialValue`適用（マウント時1回だけ`initDoc`）が引き続き成立するか再確認する必要がある。前提にしている2つの性質（初期化が終わっていないエディタをatomに入れない／エディタを持つ側のアンマウント時にatomを空に戻す）は`packages/editor`側の一般的な振る舞いであり、他の`CodeMirrorEditorComment`利用箇所（通常コメントの返信・編集）も同じ振る舞いの上で動いている
- `InlineCommentItem` は折りたたみの状態を自分で持たず、`collapsed`／`onExpand`／`onCollapse` を親から受け取る。`InlineCommentItem` を使う呼び出し元（現在は `PageComment` のみ）が増えたときは、その呼び出し元でも `use-resolved-collapse` を通して状態を渡しているか再確認する
- 「解決済みは既定で折りたたむ」という表示規則があるため、一覧で解決済みコメントの本文・返信が見えている前提の機能（一覧からハイライトへのスクロール、E2E）を足すときは、折りたたみ中でも成り立つか再確認する。折りたたみ中も引用文は押せてスクロールできる
- `SelectionPopover` は `cursorEdge` を渡すと選択範囲の上側・その端に、渡さないと選択範囲全体の下側・中央に配置する。`SelectionPopover` の呼び出し元を足すときは、どちらの配置にするかを決める
- `PageComment` の途中で描画を終える分岐（コメント0件などの早期 return）を動かすときは、`useResolvedCollapse` の呼び出しがその分岐より前に残っているか確認する（Rules of Hooks）

## Architecture

### Existing Architecture Analysis

- `comments` Prisma/Mongooseモデルは既存の通常コメント専用であり、`commentPosition`（常に`-1`）は事実上未使用。インラインコメントの位置情報の土台にはしない（`brief.md` の Constraints）。新設するアンカーフィールドは `commentPosition` とは独立した新しいフィールド群である。
- `apps/app/prisma/schema.prisma` には、Mongooseからの移行に伴う機械的な `Json` フィールドは存在するが、意図的に設計された構造化フィールドの前例はない（`research.md` 参照）。本設計ではアンカーの各要素を独立したスカラーフィールドとして宣言し（`Json` にまとめない）、既存スキーマの一貫したフィールド宣言スタイルに合わせる。

### アーキテクチャ選定：既存 `comments` モデルへの拡張＋新規ルート

インラインコメントは、専用の新規Prismaモデルに分離せず、既存の `comments` モデルに `isInline` を含む拡張フィールドを追加する形で同居させる。書き込み（作成・返信の作成・解決トグル・編集・削除）は新規の `apiv3` ルート（`/_api/v3/inline-comments*`）が受け持つ。読み取りは、`comment` スペックのコメント一覧 API（`GET /_api/v3/comments`）が通常コメントとまとめて返す。

この決定は、次の3つの利益が決め手になった：

- **返信の再利用**: 既存の `replyToId` フィールドと、既存クライアントが確立した「ネストした返信一覧」の表示パターン（`ReplyComments.tsx`）をそのまま使える。新しいスキーマや新しいAPIを発明する必要がない。
- **メンション通知の変更不要**: `getMentionedUsers`（`prisma.comments.findUnique` を直書き）の一般化が不要になる。同じテーブル・同じ `comment_id` 空間なので、変更なしでそのまま動く。
- **取得を1本にできる**: 同じテーブルにあるので、1回の問い合わせで通常コメントとインラインコメントを返せる。画面側は、`isInline` と `replyToId` を見て、起点コメントと返信を組み直す（`groupInlineComments`）。

比較検討した代替案（新規モデルに分離する案）は、通常コメントの行に意味を持たない列が増えない点で優れていた。しかし、`getMentionedUsers` の一般化が必要になり、通常コメントとインラインコメントを1つの一覧で読むことも難しくなる。上記3つの利益がそれを上回ると判断した。副作用として、`resolvedById`/`resolvedAt` が通常コメントの行に対して常に `null` の列として現れることも受け入れている。

同じテーブルを読む経路について、次の2点を守る：

- 旧式の `/_api/comments.get` が使う `findCommentsByPageId`／`findCommentsByRevisionId` は、`isInline: { not: true }` を無条件に付けて、インラインコメントの行を返さない（契約は `comment` スペックの要件 5.2）。
- `getMentionedUsers` の `findUnique` は、IDを1つ指定して取得する経路である。メンション通知はインラインコメントの行に対しても正しく動く必要があるため、ここに `isInline` の除外を入れてはいけない。

### データ所有権の分割（同一テーブルの明示的な分担）

`comments` テーブルを既存コメント機能と本スペックの両方が書き込む形になるため、**責務の境界を明示する**（`.claude/rules/coding-style.md` の「Reviewing for Design Quality」にある「Right seams」——処理をそれを持つ層に置き、不要な結合を作らない——に対応）：

- **`isInline` フィールドが唯一の判別子。** 既存コメント機能（`comment.js`、`CommentEditor.tsx` 等）は `isInline` を常に `false`（省略時のデフォルト）で書き込み、`isInline: true` の行を作成・更新することはない。本スペックの新規ルートは常に `isInline: true` を明示して書き込み、`isInline` が `false`／未設定の行を作成・更新することはない。
- **起点コメント（アンカーを持つ）と返信は、どちらも `isInline: true`。** アンカー4フィールド（`quote`/`prefix`/`suffix`/`approxOffset`）と `anchorOriginRevisionId`／`resolvedById`／`resolvedAt` は起点コメントにのみ値を持つ。返信の行はこれらの項目を書き込まない（MongoDBのドキュメントに項目自体が無く、Prismaで読むと `null`）。「このコメントがどのスレッドに属するか」は `isInline` で、「起点か返信か」は `replyToId` の有無で判定する（既存コメントの返信判定と同じロジックを流用できる）。
- **本スペックは読み取りの経路を持たない。** 旧式の取得メソッド（`findCommentsByPageId`／`findCommentsByRevisionId`）は `isInline: true` の行を常に除き、`comment` スペックのコメント一覧 API は両方の行を返す。どちらの行かは、応答の `isInline` で見分ける。

### レンダリングパイプラインへの意図的な非依存（クライアント側マッチング）

`data-line` 機構を文字オフセットまで拡張する案は、「(a) 読み取りパス全体へのレンダリングパイプライン変更が必要」「(b) sanitizeより前の段階に新しいhastウォーカーを差し込む必要があり本文レンダリングの他機能にも影響しうる」という理由で採らない（`brief.md` の Approach）。サーバー側でレンダリング済みプレーンテキストを取得する案（SSR中に抽出する案）も、次の理由で採らない：

- `PageContentRenderer` は `{ ssr: true }` でサーバーレンダリングされる（`PageView.tsx`）が、本文中の `lsx`（子ページ一覧）ブロックは `packages/remark-lsx/src/client/` 配下のSWRフックによって**クライアント側でのみ**解決される。サーバーが構築するAST由来のプレーンテキストは、閲覧者が実際に見るテキストと一致しない。
- したがって、アンカーの計算・再検索は**クライアント側で、レンダリング（および非同期ウィジェットの解決）が完了した後のDOMに対して**行う。
- GROWIには「非同期にレンダリングされる要素が今も描画中かどうか」を判定する既存の共通プロトコルが既にある：`GROWI_IS_CONTENT_RENDERING_ATTR`（`data-growi-is-content-rendering`、`@growi/core/dist/consts`）を描画中の要素に `"true"` として立て、完了時に `"false"` に落とすという規約で、`drawio`・`mermaid`・`plantUML`・`lsx` が既にこのプロトコルに参加している（[auto-scroll](../auto-scroll/) スペックで確立・整理済み）。本設計はこれを**そのまま**「静定検知」に再利用する（後述の `use-container-settle`）。これにより、非同期ウィジェットの内容を独自に「除外対象」として一覧管理する必要がなくなる——描画完了を待ってからテキスト抽出すれば、`lsx`/`drawio`/`mermaid` の出力も他の本文と同様にアンカーの対象に含めてよい。

### 本文テキストの抽出範囲（除外条件と単一の情報源）

「この本文コンテナに今どんな文字が存在するか」を定義する処理は `renderedTextOf`（`services/rendered-text.ts`）**1箇所だけ**であり、コメント作成時（`use-text-selection` の `captureSelection`）とハイライト解決時（`useAnchorResolver`）は同じ関数を通して同じ答えを得る。一本化の対象は本文テキスト（`fullText`）と位置（`startOffset`／`endOffset`／`approxOffset`）であり、`quote` は選択時の原文をそのまま保持する（要件1.4。この違いから生じる帰結はSystem Flowsの「フロー上の決定事項」を参照）。作成時に保存する `approxOffset` と、解決時に `quote-matcher` へ渡す本文テキストが同一の座標系に乗るのはこの一本化によるものであり、除外条件が将来変わっても両方の呼び出し元に自動的に反映される。この性質を満たすため、`renderedTextOf` は「テキストオフセット→DOM位置」（`resolveDomPosition`）と「DOM境界点→テキストオフセット」（`textOffsetOf`）の双方向の変換を提供する。

除外するサブツリーは次の3条件のOR（`isExcludedRoot`）で判定する：

- **`.katex` クラスを持つ要素**（数式）。KaTeXはアクセシビリティ用の `.katex-mathml` とビジュアル表示用の `.katex-html` を並べて出力する二重構造のため、そのまま数えると数式の文字が重複・破綻する
- **`aria-hidden="true"` を持つ要素**。「装飾であって内容ではない」ことを表す標準の宣言的な印である。たとえば見出し・表・draw.io図に付く編集ボタンのアイコンは、DOM上は Material Symbols のリガチャ名（`edit_square` など）という素のテキストノードとして存在し、その有無は共同編集データの読み込み進捗といったインラインコメントとは無関係なクライアント側の状態で切り替わる。これを本文テキストに含めると、同じページでも読み込みの進み具合によって前後文脈・位置の数え方が変わってしまう
- **`GROWI_DECORATION_ATTR`（`data-growi-decoration`）を持つ要素**。画面の飾りであって本文ではないが、支援技術からは見えたままにしておく必要がある要素に付ける。添付ファイルの表示のアイコンと投稿者のアバターがこれに当たる。アバターはユーザーページへのリンクとしてフォーカスできるため、`aria-hidden="true"` を付けると操作できる要素を支援技術から隠してしまう

除外すべき対象の知識は、除外する側（`renderedTextOf`）がセレクタを列挙するのではなく、**除外されるべき要素を持つ側**が `aria-hidden="true"` を付けることで表明する（`.claude/rules/coding-style.md` の「実行する側で個別分岐せず、宣言された集合を参照する」原則）。これにより、同じ形の要素が今後どの機能で増えても `renderedTextOf` は変更不要であり、付与する側も `inline-comment` フィーチャーへの依存を持たない。

**本文中の画像（`<img>`）は、それぞれを1文字の `IMAGE_TOKEN`（U+FFFC）として数える**（Requirement 27.1）。画像は文字を持たないため、数えなければ画像だけの選択はクオートが空になり、コメントの対象にできない。除外されたサブツリーの中の画像は数えない（Requirement 27.2）。画像に作成の起点を出す側は、`isCountedImage` で「この画像が本文テキストで1文字として数えられるか」を同じ除外条件で確かめてから出す（数えられない画像にコメントを作ると、クオートに画像の文字が入らないため）。画像を1文字にした理由（Markdown の表記などの長い文字列にしない理由）は research.md を参照。

`lsx`/`drawio`/`mermaid` の出力は除外しない——上記のレンダリング状態属性プロトコルで静定を待ってから抽出するため、他の本文と同様にアンカーの対象に含めてよい。コードブロックも同期的・決定的にレンダリングされるため除外しない。

### 範囲内の画像は塗らずに枠線で示す

CSS Custom Highlight API の `::highlight()` は、範囲に含まれる `<img>` の上に背景色を重ねて描く。そのままでは不透明な色（保存済み・一時的な強調）で画像が塗りつぶされ、半透明の色（作成中）でも画像が薄くなる。そこで、ハイライトを描く3つの箇所（`InlineCommentHighlight`・`PendingSelectionHighlight`・`PageView` の一時的な強調）はいずれも `image-in-range` を通して次のように描く（Requirement 26.1–26.3）。

- **文字だけを塗る**: `splitRangeAroundImages(range, isImage)` が、範囲を画像の前後で区切った文字だけの `Range` の列と、範囲に含まれる画像の列を返す。ハイライトには文字だけの `Range` を登録する。画像の判定には `isCountedImage` を渡し、本文テキストで数える画像と同じ画像を対象にする
- **画像には枠線を付ける**: `markImages(images, state)` が画像に `data-inline-comment-image` 属性（状態を空白区切りで並べる）を足し、取り除く関数を返す。要素の追加・移動はせず属性だけを変えるので、React が持つ本文の DOM 構造は変わらない。枠線は、各ハイライトの部品が `imageOutlineSelector(state)` で選んだ画像に、同じ状態のハイライト色トークンで4pxの `outline` を引く。`::highlight()` には `border`/`outline` を使えないため、画像は通常の要素の装飾として描く
- **優先順位**: 1つの画像が複数の状態にあるときは、`imageOutlineSelector` が最も優先度の高い状態（一時的な強調 > 作成中 > 保存済み）だけに一致するので、枠線は1つだけになる（Requirement 26.4）
- **当たり判定は元の範囲で行う**: `useHighlightHitTest` には区切る前の `Range`（`rangesById`）を渡すので、画像にポインタを乗せてもポップオーバーが開く
- **作成中のハイライトは保存後の範囲で描く**: `PendingSelectionHighlight` は選択範囲そのものではなく、保存後に復元される範囲（`savedRangeOf`）を描く。保存するのは文字のオフセットだけなので、範囲の端にある文字を持たない要素は復元される範囲から外れる。作成中もその範囲で描けば、保存の前後で見た目が変わらない（Requirement 26.5）。また、ブラウザ標準の選択色が画像に重ならないよう、本文の `img::selection` を透明にする
- **終わりの境界は前のノードに寄せる**: `resolveDomPosition` は、範囲の終わりがテキストノードの境目に当たるとき前のノードの末尾に解決する（`'end'` の寄せ方）。後ろのノードの先頭に解決すると、コメントした文字のすぐ後ろにある画像が範囲に入ってしまうため（Requirement 26.6）

### 画像だけを対象にした作成の起点

`ImageCommentButton` は、本文コンテナ上の `pointerover` を見て、数えられる画像（`isCountedImage`）で、保存済みのコメントの範囲に含まれていない画像にポインタが乗ったときだけ、その画像だけを囲む `Range` に対して `SelectionActionButton` を `SelectionPopover` で出す（Requirement 27.3–27.5）。

- `pointerType` が `touch` のとき、キーボードのフォーカス、`useIsCommentActionBlockedForReadOnlyUser` が真のときは出さない（Requirement 27.4）。キーボードとタッチでは、画像も文字と同じく選択から作成する
- 保存済みのコメントの範囲にある画像に出さないのは、その画像へのポインタでコメントのポップオーバーが開き、ボタンと重なるため
- ポインタが画像から離れても250ms は消さず、その間にボタンに乗れば出したままにする（画像からボタンへポインタを動かせるように）。Esc で消す
- ボタンを押すと `SelectionCapture` は `selecting` を通らず、その画像の `Range` を `captureRange` で取り込んで `composing` に入る。`captureRange` は `captureSelection` と同じ取り込み処理で、ドキュメントの選択を変えない
- `SelectionCapture` は `idle` の段階でだけ `ImageCommentButton` を描く

### 解決済みオフセットキャッシュを持たない判断

再アンカーに成功した場合の解決済みオフセットをキャッシュとして永続化することは、`requirements.md` の要件5（5.1–5.5）が求めていない。持続的なキャッシュを実装すると、(a) 新しい永続フィールド、(b) リビジョン一致判定によるキャッシュ無効化ロジック、(c) 本文編集直後に複数閲覧者が同時に閲覧した場合の再計算競合、という3つのコストが生じる一方、得られるのは「クライアント側での文字列検索1回分の節約」という未計測の効果でしかない。設計をシンプルに保つため、キャッシュを持たず、**ページ表示のたびにクライアント側で再計算する**（後述のAnchorResolverが冪等な再計算として扱う）。将来、実際の計測でボトルネックと判明した場合にキャッシュ導入を検討する（`research.md` の「解決済みオフセットの永続キャッシュは見送り」の項を参照）。

`anchorOriginRevisionId`（既存の `revisionId` とは別に保持する不変フィールド）は、この決定により**再アンカーのオフセット計算やキャッシュ無効化には使われない**。役割は「このアンカーがどの本文に対して作られたものかを、diffを行わずに判定できるようにする」provenance（来歴）情報のみであり、作成後は再アンカーの成否にかかわらず書き換えない。

### 解決済みインラインコメントの本文中非表示は、アンカー解決を全件に対して行ったうえで表示側だけを絞り込む2段構えで実現する

「解決済みコメントには本文中でハイライトを付けない」（Requirement 2.7）と「一覧クリックでの解決済みコメントへのスクロールナビゲーション」（Requirement 16.1）は両立する必要がある。`PageView.tsx` の `inlineCommentAnchors`（アンカー解決の入力そのもの）を `.filter((c) => c.resolvedAt == null)` で絞ると、解決済みコメントの `Range` がそもそも計算されず、一覧からのスクロールナビゲーション（`scrollToRange`）が解決済みコメントに対して機能しない。そのため次の2段構えを取る：

- `inlineCommentAnchors`（→ `useAnchorResolver` への入力）は**未フィルタのまま**、解決済みを含む全件を渡す。これにより `resolvedInlineCommentRanges`（全件分の`Range`）と、それを参照する `scrollToRange` は解決済みコメントに対しても機能する
- `bodyInlineComments`（`inlineComments.filter((c) => c.resolvedAt == null)`）と、それで`resolvedInlineCommentRanges`を絞り込んだ `visibleResolvedRanges` を新たに導出し、本文中のハイライト・当たり判定・ポップオーバーはこちらだけを参照する

`InlineCommentHighlight`／`InlineCommentBodyInteraction` それぞれが個別に解決状態をチェックするのではなく、この `visibleResolvedRanges` 1箇所への絞り込みだけで実現する点は変わらない（`.claude/rules/coding-style.md` の「単一の情報源を持ち、消費者ごとに個別分岐しない」原則）。`InlineCommentBodyInteraction` の `displayedId` は `bodyInlineComments` によって駆動されているため、`bodyInlineComments.find((c) => c.id === displayedId)` が `undefined` を返すようになった時点で、既存の「対象が見つからなければポップオーバーを描画しない」ガード（再アンカリング失敗時にも使われている、Requirement 15.6と同じ仕組み）が自然にポップオーバーを閉じる。ポップオーバーを開いたまま対象が解決済みに変わった場合（Requirement 15.12）も同じ経路で閉じるが、`pinnedId`／`hoverPreviewId` が消えたidを指したまま残らないよう、対象が `bodyInlineComments` から消えた時点でこれらもクリアする小さなeffectを `InlineCommentBodyInteraction` に持たせている。画面最下部の一覧側（`inlineCommentAnchors`／`bodyInlineComments` いずれも経由しない、`inlineComments` を直接参照する）は影響を受けず、解決済みのインラインコメントも引き続き表示される。

### 編集・削除の権限判定は通常コメントと同じ規律に従う

起点コメント・返信の編集・削除は、通常コメント（`comments.update`／`comments.remove`）とまったく同じ権限モデルに従う：可否は最終的にサーバー側が判定し、判定基準は「投稿者本人であること（`creatorId` 比較）」と「リードオンリー利用者の制限」の2つだけである。クライアント側の表示切り替え（`NotAvailableIfReadOnlyUserNotAllowedToComment` によるガード、`creatorId === currentUser?._id` による編集・削除ボタンの表示可否）は利便性のためのものであり、認可の境界そのものはサーバー側の `InlineCommentService` とそのルートの内側だけで完結させる。投稿者本人チェックは意図的に2回行う——ルート側（`findUnique` で `creatorId` を取得するのと同じタイミングで確認する）と、サービス側内部（`setResolved()` が行の形（起点か返信か）を確かめ直すのと同じ、多層防御としての再検証）。`creatorId`（持ち主）の不一致に限っては、両者は必ず一致する。コメントの更新処理（通常コメントの `comments.update`、インラインコメントの起点・返信の更新）はどれも `comment` 本文などだけを書き、`creatorId` を書き換えないので、食い違えばそれはレースではなくバグである。ルートの確認を通ったあとにサービスが失敗する他の場合（その間に行が削除された、など）はレースでありうるもので、`*-failed` のコードの400として返る。起点コメントの削除は `prisma.comments.removeWithReplies(id)`（通常コメントの削除がすでに使っているカスケード削除）をそのまま流用し、返信も道連れに削除する。返信の削除は単純な単一行削除で、道連れ削除は不要である。編集で変わるのは `comment` 本文フィールドだけであり、アンカー関連フィールド（`quote`/`prefix`/`suffix`/`approxOffset`/`anchorOriginRevisionId`）・`resolvedAt`／`resolvedById` はいずれの操作でも変更されない——対象範囲（アンカー）自体の再選択・変更は提供しない。

### 作成の起点と入力フォームは、選択範囲の上側・カーソル側の端に置く

作成の起点（`SelectionActionButton`）と入力フォーム（`InlineCommentForm`）は、どちらも `SelectionPopover` に `cursorEdge` を渡して配置する（Requirement 19）。

- **カーソルがある側の端**は、`Selection` の anchor と focus の前後関係から求める（`cursorEdgeOf`）。`Range` は常に始点が終点より前にあり、選択した方向を持たないため。左から右（上から下）へ選択したら終わり側（`end`）、右から左（下から上）へ選択したら始まり側（`start`）になる。`SelectionCapture` は、作成の起点を選んで入力フォームへ切り替えるときも同じ `cursorEdge` を引き継ぐ（Requirement 19.5）
- **基準にする矩形**は、その端の x 座標にある幅0の矩形で、高さは選択範囲全体と同じ（`rangeToEdgeVirtualElement`）。端の位置は、端に縮めた `Range` のキャレットの矩形から取る。ただしその矩形が選択範囲の縦の範囲から外れているとき（選択が次の段落の先頭で終わっていると、キャレットが1行下に来る）は、選択範囲の一番外側の行の矩形の端を使う
- **配置**は Popper の `top` で、基準の矩形の上に、端の x 座標を中心として置く。上に余白がなければ Popper 標準の `flip` が下側へ切り替える（Requirement 19.4・19.7）。`use-popper-position` はポップオーバー要素のサイズ変化を `ResizeObserver` で拾って位置を計算し直すので、入力フォームの行数が増えても下端が選択範囲の上に固定されたまま上へ伸びる（Requirement 19.6）
- **入力フォームの幅**は `max-content`（内容に合わせる）を、最小幅 `min(24rem, calc(100vw - 2rem))`・最大幅 `min(40rem, calc(100vw - 2rem))` で挟む（Requirement 23.1–23.4）。どちらも画面幅から左右の余白を引いた値で頭打ちにするのは、Popper の `preventOverflow` は箱をずらすだけで縮めないため。幅が変わったときの位置の再計算は、上の `ResizeObserver` がそのまま受け持つ（Requirement 23.5）
- `cursorEdge` を渡さない場合、`SelectionPopover` は選択範囲全体の矩形の下側・中央に置く（`bottom`）。`SelectionCapture` は作成の起点・入力フォームのどちらの段階でも `cursorEdge` を渡す
- 画像にポインタを乗せたときの作成の起点（`ImageCommentButton`）も、画像だけを囲む `Range` に `cursorEdge="end"` を渡して、文字を左から右へ選んだときと同じ位置（画像の上側・終わり側の端）に置く（Requirement 27.5）

### 解決済みインラインコメントは、一覧で既定で折りたたむ

画面最下部の一覧では、解決済みのインラインコメントを既定で折りたたみ、1件ずつ、または一覧右端の三点メニューからまとめて展開できる（Requirement 20〜22）。折りたたみは画面の上だけの状態で、API・DB・共有の型は変わらない。

- **状態は `PageComment` が持つ。** 一括展開は全件に同時に効くため、各行が自分で状態を持つと親から操作できない。`PageComment` が `use-resolved-collapse` を呼び、その結果を各 `InlineCommentItem` に `collapsed`／`onExpand`／`onCollapse` として渡す。`InlineCommentItem` 自身は状態を持たない
- **状態は「展開済みのコメント id の集合」**（`ReadonlySet<string>`。更新のたびに新しい集合を作って差し替える）とし、折りたたみ中かどうかは「解決済み かつ 集合にない」で導く（`isCollapsed`。hook と同じファイルで export する純粋関数）。未解決のコメントは集合の中身に関係なく常に展開して見えるので、未解決に戻したときの展開（Requirement 20.4）に追加の処理は要らない。集合は React の state だけにあり、保存しない（Requirement 20.5）
- **解決／未解決の切り替えが成功するたびに、そのコメントの展開済みの記録を消す。** `use-resolved-collapse` は渡された `resolve` を包んで返し、成功したら（どちら向きの切り替えでも）集合からその id を消す。失敗したときは消さない。渡される `resolve` はデータの再取得を待ってから返るので、記録を消す時点では新しいデータが届いている。これで、展開して未解決に戻したコメントを再び解決済みにすると、折りたたみに戻る
- **折りたたみ中の表示は別の部品（`CollapsedInlineCommentItem`）にする。** 出すのは投稿者・投稿日時・解決済みの札・引用文・本文の覗き見（展開時と同じ `RevisionRenderer` で markdown を描き、`max-height` で高さ切り＋下端フェード）・展開ボタンだけで、返信の一覧・返信フォーム・編集／削除・解決の切り替え・履歴リンクは出さない（Requirement 20.2）。折りたたみ中はコンパクトな行（余白を詰め、引用文は1行で省略）にし、展開／折りたたみ操作はラベルではなく Material Symbols の `expand_more`／`expand_less`（`aria-label` に翻訳キー）とする。引用文の省略（`-webkit-line-clamp`）は余白付きの `blockquote` の内側の要素（`.inline-comment-quote-clamped`）に掛ける——余白のある `blockquote` 自体に掛けると、余白の部分に次の行の上端がのぞくため。このクラスは `.inline-comment-quote` と同じく CSS モジュールの `:global` の中にあるので、素の文字列で参照する。折りたたみ中も引用文は押せて、本文中の該当箇所へスクロールする（Requirement 16.1。アンカー解決は解決済みも含む全件に対して行っているため）
- **`InlineCommentItem` は、hook を呼び終えた直後に、`collapsed` なら `CollapsedInlineCommentItem` を返す分岐を1回だけ置く。** 分岐がフックの後にあるため、折りたたみ中も `InlineCommentItem` は画面から外れず（アンマウントされず）、編集中・削除の確認中といった自分の state を持ち続ける。そのため、削除の確認（`isDeleteConfirmOpen`）を開いている間は、解決／未解決の切り替えボタンと折りたたむボタンを出さない。解決すると折りたたまれ、残った削除の確認が次に展開したときに再び現れてしまうため
- **展開中の解決済みコメント**は、未解決と同じ内容・操作をそのまま出し（Requirement 21.4）、見出し行の札の左隣に折りたたむボタンを置く。折りたたみ中の展開ボタンも同じ位置に置く（Requirement 21.3）。未解決のコメントにはどちらのボタンも出さない
- **引用文と札は小さな共有部品（`InlineCommentQuote`・`InlineCommentStatusBadge`）にして、展開中と折りたたみ中の2つの表示から使う。** 2つの表示で見た目が食い違わないようにするため。共有するのは一覧の2つの表示の間だけで、本文中のポップオーバーは自分のマークアップを持つ
- **一覧右端のメニュー（`InlineCommentListMenu`）は、項目の配列を受け取って描くだけで、個々の項目の中身を知らない**（Requirement 22.6）。項目（`InlineCommentListMenuItem`。名前の翻訳キー・無効かどうか・選んだときの処理）の配列は、処理を持つ `use-resolved-collapse` が組み立てて返す（`listMenuItems`）。現状は「全ての解決済みのコメントを展開する」の1項目で、解決済みが1件もないときは無効にする（Requirement 22.3–22.5）。項目を足すときはこの配列に要素を足すだけで、メニュー部品と `PageComment` は変わらない
- **メニューは、インラインコメントが1件以上あるときだけ、見出し「Comments」と同じ行の右端に置く。** `Comments.tsx` が見出し行にスロットを用意し、`PageComment` が `createPortal` でメニューを差し込む（Requirement 22.1）。見出しを持たない呼び出し元（単体テスト・検索結果プレビュー）では、一覧の先頭に右寄せの1行として置く。三点ボタンは reactstrap の `Dropdown` を `MentionPickerButton` と同じく `color="link"` で使い（テーマに追従させるため）、メニューは右端に合わせて開く（`end`）。このメニューは表示の状態を変えるだけでデータに触れないため、`NotAvailableIfReadOnlyUserNotAllowedToComment` などの権限判定で包まない（Requirement 22.7）。折りたたみ中の展開ボタン・展開中の折りたたむボタンも同じ理由で包まない
- `PageComment` は `useResolvedCollapse` を、途中で描画を終える分岐（コメント0件などの早期 return）より前で常に呼ぶ。インラインコメントを渡されない呼び出し元（共有リンク画面）でも、モジュールに置いた固定の空配列と何もしない `resolve` を渡すので、描画のたびに引数が変わらない

### 狭い画面では起点コメントの操作を三点メニューにまとめる

タッチ端末ではホバー開示が使えず、編集／削除／解決／履歴を横並びにするとヘッダーが折り返す（Requirement 24）。

- **分岐は `useDeviceLargerThanMd`（本文ヒット判定と同じ `md`）。** `md` 以上は従来どおり（履歴は日付の直後、編集／削除／解決はホバー開示、折りたたみと札は常時）。`md` 未満は編集・削除・解決／未解決・履歴を三点メニューにまとめ、折りたたみと札だけをメニューの外に常時出す
- **メニュー部品は一覧右端と同じ `InlineCommentListMenu`。** `ariaLabelKey` だけ起点用（`inline_comment.item_menu`）に差し替える。項目配列は `InlineCommentItem` が組み立てる（本人以外は編集・削除を載せない、リードオンリー制限時は解決を `disabled`、履歴は `router.push` で `CommentRevisionLink` と同じ URL へ）
- **削除確認中はメニューごと出さない**（広い画面で解決／折りたたみを隠すのと同じ理由）
- 返信行・本文ポップオーバーはこの Requirement の対象外（起点コメントの一覧ヘッダーのみ）

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph Client
        SelectionCapture[SelectionCapture]
        SelectionActionButton[SelectionActionButton]
        SelectionPopover[SelectionPopover]
        AnchorResolver[AnchorResolver]
        RenderedText[renderedTextOf]
        QuoteMatcher[quoteMatcher]
        HighlightOverlay[InlineCommentHighlight]
        InlineCommentForm[InlineCommentForm]
        MentionPickerButton[MentionPickerButton]
        MentionAwareInput[MentionAwareCommentInput]
        FetchMentionUsers[fetchMentionUsers]
        InlineCommentItem[InlineCommentItem]
        CollapsedInlineCommentItem[CollapsedInlineCommentItem]
        PageComment[PageComment]
        ResolvedCollapse[use-resolved-collapse]
        InlineCommentListMenu[InlineCommentListMenu]
        InlineCommentStore[inline-comment SWR store]
        GroupInline[comment spec groupInlineComments]
        SharedCommentList[comment spec useSWRxCommentList]
    end

    subgraph Server
        InlineCommentRoutes[apiv3 inline-comment routes]
        InlineCommentService[InlineCommentService]
        CommentService[CommentService prepareMentionNotifications]
        LegacyCommentRoutes[legacy comment.js routes]
        CommentListApi[comment spec GET comments]
        CommentsTable[(comments isInline true and false)]
    end

    SelectionCapture --> SelectionPopover
    SelectionCapture --> SelectionActionButton
    SelectionCapture --> InlineCommentForm
    InlineCommentForm --> MentionPickerButton
    InlineCommentForm --> MentionAwareInput
    MentionPickerButton --> FetchMentionUsers
    MentionAwareInput --> FetchMentionUsers
    InlineCommentForm --> InlineCommentStore
    InlineCommentStore --> InlineCommentRoutes
    InlineCommentStore --> SharedCommentList
    InlineCommentStore --> GroupInline
    SharedCommentList --> CommentListApi
    CommentListApi --> CommentsTable
    InlineCommentRoutes --> InlineCommentService
    InlineCommentService --> CommentsTable
    InlineCommentService --> CommentService
    CommentService --> CommentsTable
    LegacyCommentRoutes --> CommentsTable

    InlineCommentStore --> AnchorResolver
    AnchorResolver --> RenderedText
    AnchorResolver --> QuoteMatcher
    AnchorResolver --> HighlightOverlay
    AnchorResolver --> InlineCommentItem

    PageComment --> ResolvedCollapse
    PageComment --> InlineCommentListMenu
    PageComment --> InlineCommentItem
    ResolvedCollapse -->|listMenuItems| InlineCommentListMenu
    InlineCommentItem -->|collapsed| CollapsedInlineCommentItem
```

**Architecture Integration**:
- 選定パターン: 既存の `revision-diff` フィーチャーモジュール構成（`interfaces/` + `server/{service,routes}`）を踏襲し、クライアント層 (`client/`) を同一フィーチャーディレクトリに追加する
- ドメイン境界: サーバー側は永続化・認可・通知連携のみを担当し、アンカー計算アルゴリズム（テキスト抽出・あいまい一致・DOM位置解決）はすべてクライアント側に閉じる
- 既存パターンの維持: `apiv3` ミドルウェアチェーン、`Activity`/`SupportedAction` 記録、`CommentEditor.tsx` が確立したメンション対応テキストエリアの利用パターン、`ReplyComments.tsx` が確立した返信のネスト表示パターン
- 新規コンポーネントの理由: 「レンダリング後・非同期ウィジェット解決後のDOMに対する再検索」という要求は既存のどのコンポーネントも担っていないため、`AnchorResolver` を中心とした新規クライアントロジックが必要

### Technology Stack

主要な技術選定（`approx-string-match` の採用、`diff-match-patch` の不採用とその理由）は `research.md`「Build vs Adopt」節を参照。バージョン等はpackage.jsonを参照。

## File Structure Plan

`apps/app/src/features/inline-comment/` を新設し、既存の `revision-diff` フィーチャーモジュールと同じ構成規約（`interfaces/` + `server/{routes,service}/` + `client/{components,services,stores}/`）に従う。永続化・認可・通知連携（サーバー側）とアンカー計算アルゴリズム（クライアント側）を同一フィーチャー内の層で分離する、というドメイン境界の判断はArchitecture節の通り。ファイル単位の内訳は現在のディレクトリ構成を参照。

既存ファイルへの変更は、通常コメント（`apps/app/src/client/components/PageComment/`）との見た目・部品共有（`CommentCard`／`DeleteConfirmAlert`／`CommentEditDeleteButtons`／`CommentRevisionLink`。理由は research.md の「`CommentCard`は自分のCSSモジュールを持たない」および「見た目の刷新」参照）、本文レンダリング側への最小限の変更（`RevisionRenderer.tsx`へのref転送、`Header.tsx`等3ファイルへの`aria-hidden="true"`付与。理由はArchitecture節「本文テキストの抽出範囲」参照）、データモデル変更（`comment.ts`／`schema.prisma`。理由はData Models節参照）、一覧への折りたたみ状態と一覧メニューの組み込み（`PageComment.tsx`、見出し行にメニューの置き場所を用意する`Comments.tsx`。理由はArchitecture節「解決済みインラインコメントは、一覧で既定で折りたたむ」参照）に集約される。個別ファイルの変更内容はコードの差分そのものから読み取れるため、ここには列挙しない。

非自明な1件のみ記録する: `apps/app/turbo.json` の `test:components` タスクの `dependsOn` に `dev:pre:styles-commons`／`dev:pre:styles-components` を追加している。ベンダースタイルの事前生成が揃わないまま `test:components` が走ると失敗するためである。

## System Flows

### 作成フロー（起点コメント）

選択してから送信するまでは二段階になっている：選択直後は`SelectionActionButton`（軽量な作成の起点）だけが選択範囲の上側・カーソル側の端に表示され、これを選んで初めて`InlineCommentForm`へ展開する。両方の表示位置は`SelectionPopover`が担い、どちらの段階でも同じ`cursorEdge`（選択したときにカーソルがあった側の端）を基準にする（配置と幅の決め方はArchitecture節「作成の起点と入力フォームは、選択範囲の上側・カーソル側の端に置く」を参照）。

```mermaid
sequenceDiagram
    participant User
    participant SelectionCapture
    participant SelectionPopover
    participant SelectionActionButton
    participant InlineCommentForm
    participant Store as inline-comment store
    participant Route as apiv3 inline-comment routes
    participant Service as InlineCommentService
    participant CommentSvc as CommentService
    participant DB as comments (isInline true)

    User->>SelectionCapture: 本文中のテキストを選択
    SelectionCapture->>SelectionCapture: Selectionのanchor/focusからcursorEdgeを求める
    SelectionCapture->>SelectionPopover: selecting段階。range=選択中のRange、cursorEdge、子にSelectionActionButton
    SelectionPopover->>SelectionActionButton: 選択範囲の上側・cursorEdgeの端に配置して表示（上に余白がなければ下側）
    User->>SelectionActionButton: 作成の起点を選ぶ
    SelectionActionButton->>SelectionCapture: onCommit()
    SelectionCapture->>SelectionCapture: range.cloneRange()をcommittedRangeとして保持
    SelectionCapture->>SelectionPopover: composing段階。range=committedRange、同じcursorEdge、子にInlineCommentForm（SelectionCaptureがcommittedAnchor（quote/prefix/suffix/approxOffset）を渡す）
    SelectionPopover->>InlineCommentForm: 同じ基準で配置して表示。行数が増えたら下端を固定して上へ伸ばす
    User->>InlineCommentForm: コメント本文を入力し送信
    InlineCommentForm->>Store: create({ pageId, anchorOriginRevisionId, comment, anchor })
    Store->>Route: POST /inline-comments
    Route->>Service: create()
    Service->>DB: insert（isInline: true, anchorOriginRevisionId固定）
    Service->>CommentSvc: prepareMentionNotifications(commentId, ...)
    CommentSvc-->>Service: 通知準備完了
    Service-->>Route: 作成結果
    Route-->>Store: 201
    Store-->>InlineCommentForm: 共有のコメント一覧を再取得
```

返信作成フローも同じ形だが、`Service` は `isInline: true, replyToId: <起点id>` を挿入し、アンカー4フィールド・`anchorOriginRevisionId`・`resolvedById`・`resolvedAt` は書き込まない（ドキュメントに項目自体が無い。要件1.9）。

### 表示・再アンカーフロー

```mermaid
flowchart TD
    Extract[renderedTextOf: 除外条件に該当するサブツリーを飛ばしプレーンテキストを構築]

    subgraph トリガー1[トリガー1 静定シグナル]
        Mount[ページ表示 コンテナref取得] --> Settle[use-container-settle: コンテナ内のDOM変化を監視]
        Settle --> HasRendering{描画中の目印付き要素が残っているか}
        HasRendering -- はい --> Keep[発火しない 次のDOM変化を待つ]
        Keep -.-> Settle
        HasRendering -- いいえ --> Fire[静定シグナル発火 rAF単位で1回にまとめる]
    end

    subgraph トリガー2[トリガー2 anchors の内容変化]
        Fetch[共有のコメント一覧を取得し groupInlineComments で起点+返信に組み直す] --> Guard{描画中の目印付き要素が残っているか}
        Guard -- はい --> Defer[今回は再計算せず 次の静定シグナルに委ねる]
    end

    Fire --> Extract
    Guard -- いいえ --> Extract

    Extract --> Loop[各起点アンカーについて quoteMatcher を実行]
    Loop --> Exact{原文に対する完全一致}
    Exact -- あり --> Highlight[新しい resolvedRanges Map を作りハイライト描画]
    Exact -- なし --> Fuzzy[NFC正規化後 approx-string-match]
    Fuzzy --> Found{一致あり}
    Found -- あり --> BackMap[正規化後オフセットを原文オフセットへ逆変換]
    BackMap --> Highlight
    Found -- なし --> NoHighlight[ハイライトなし。コメントは一覧に保持]
```

**フロー上の決定事項**:
- 再アンカーの対象は**起点コメントのみ**。返信はアンカーを持たないため、マッチング対象にはならず、一覧上は起点コメントにネストして表示されるだけである。
- `AnchorResolver`（`useAnchorResolver`）は**2つのトリガーそれぞれで全アンカーの再計算を冪等に再実行する**。(1) `use-container-settle` が静定シグナルを出したとき。(2) `anchors` 引数の内容が変化したとき（一覧取得の完了タイミングが静定と無関係なため — 詳細はAnchorResolverコンポーネントのResponsibilities & Constraintsを参照）。トリガー(2)は、描画中の目印付き要素が残っている間は再計算を見送り、トリガー(1)に委ねる（描画途中のDOMに対してマッチングしないため）。永続キャッシュを持たないため、どちらのトリガーで再計算しても常に安全であり、`lsx` 等の非同期ウィジェットが遅れて内容を更新した場合でも、その更新が監視期間（マウント時点から10秒。詳細は `use-container-settle` の節）の内側であれば、次の静定シグナルで再計算が走り、ハイライトのズレは自己修復される。監視期間を過ぎるとシグナルは届かないため、自己修復はこの期間内に限られる。
- 静定シグナルは「描画中の目印付き要素が0個であることを確認するたび」に発火する。目印を持たない普通のDOM変化——たとえば見出しの編集ボタンが後から現れる・消える——も本文テキストを変えるため、再計算のきっかけになる（詳細は `use-container-settle` の節）。
- 再計算のたびに `resolvedRanges` は新しい `Map` として作り直される。`InlineCommentHighlight`／`InlineCommentBodyInteraction` はこの `Map` を入力として `Range` を組み立て直すため、本文が再描画されて古い `Range` が画面上の位置を失っても、次の再計算で見た目と当たり判定の両方が最新の `Range` に揃う。これは再描画に対して再計算のトリガーが届くこと——`useAnchorResolver` に静定シグナルが届く（＝監視期間の内側である）か、`anchors` の内容が変化する——を前提とする。
- 除外対象サブツリー（`renderedTextOf` が読み飛ばす範囲）は **`.katex`（数式）または `aria-hidden="true"` を持つ要素**。それぞれの理由はArchitecture節「本文テキストの抽出範囲」を参照。`lsx`/`drawio`/`mermaid` は上記のレンダリング状態属性プロトコルで静定を待ってから抽出するため、除外する必要がない。コードブロックも同期的・決定的にレンダリングされるため除外しない。
- `quote` は選択範囲の原文（`Range.toString()`）をそのまま保持する（要件1.4）。このため、選択範囲が除外対象のサブツリーの内側にある、またはそれを跨ぐ場合、`quote` には本文テキスト（`renderedTextOf` の `text`）に存在しない文字が混ざり、完全一致・あいまい一致のどちらも当たらず「ハイライトなし」に落ちる。装飾要素を跨いで選択したケースに限られるため、要件2.4/5.3のフォールバックの範囲内として扱う。
- 除外条件が将来変わった場合、その変更以前に作成されたアンカーが再アンカーできなくなることがある。これは要件2.4/5.3が定める「ハイライトなしでコメントを保持する」という正常系フォールバックとして扱い、データ移行やマイグレーションは行わない。

### 本文ハイライトのhover/click/tapからポップオーバー表示まで

```mermaid
sequenceDiagram
    participant User
    participant Document
    participant HitTest as useHighlightHitTest
    participant Body as InlineCommentBodyInteraction
    participant Popover as InlineCommentPreviewPopover

    User->>Document: pointermove（デスクトップ幅のみ） / click
    Document->>HitTest: イベント（本文コンテナ内が起点かをcontains()で判定）
    HitTest->>HitTest: 解決済みRangeのgetClientRects()と座標を比較
    HitTest-->>Body: 一致したコメントidと発生源（hover/click）（無ければnull）
    Body->>Body: source==='click'ならpinnedIdを更新。既にピン留め中は他のhoverを無視
    Body->>Popover: 表示するコメント・Rangeを決定
    Popover->>Popover: rangeToVirtualElement + usePopperPosition で配置（document.bodyへポータル）
    Popover-->>User: 投稿者・投稿日時・本文・既存の返信＋簡易返信欄を表示
    User->>Popover: 外側をクリック、または閉じる操作
    Popover->>Body: onClose（pinnedIdをクリアし、直前の当たり判定結果を一時的に抑制）
```

タブレット以下の幅では `pointermove` を監視せず、`click`（タップ）のみが当たり判定のトリガーになる。保存済みハイライトはDOM要素を持たない（`CSS.highlights`へのRange登録のみ）ため、当たり判定はコンテナ要素へのイベントリスナーではなく、`document`レベルで拾ったイベントを対象コンテナの内側かどうかで絞り込む形で行う。

### 一覧クリックからスクロール・強調表示まで

```mermaid
sequenceDiagram
    participant User
    participant Item as InlineCommentItem
    participant PageView
    participant Body as PageBody Container

    User->>Item: 一覧のインラインコメント項目の引用文（ボタン）をクリック
    Item->>PageView: scrollToRange(commentId)
    PageView->>PageView: rangesById() でRangeを再構築
    alt Rangeが見つかった
        PageView->>Body: scrollIntoView({ behavior: 'smooth', block: 'center' }) でスクロール
        PageView->>Body: 一時的な強調ハイライト（growi-inline-comment-emphasis）を登録→2秒後に削除
    else 再アンカーに失敗
        PageView-->>User: 既存の通知UI（toastr）で知らせる
    end
```

### 一覧での解決済みコメントの折りたたみ

```mermaid
stateDiagram-v2
  [*] --> Collapsed: 解決済みで一覧を表示
  Collapsed --> Expanded: 個別展開 / 一括展開
  Expanded --> Collapsed: 折りたたむ操作
  Expanded --> Unresolved: 自分で「未解決に戻す」（展開済みの記録を消す）
  Collapsed --> Unresolved: 他の利用者が未解決に戻した（再取得で反映）
  Unresolved --> Collapsed: 解決済みにした
```

- 解決済みにした直後は折りたたまれる。自分の操作で解決／未解決を切り替えると、成功するたびにそのコメントの展開済みの記録が消えるので、未解決に戻したあとで再び解決済みにしても、展開されたままにはならない
- 展開済みの集合は `PageComment` の中の state なので、ページを開き直すと空に戻り、解決済みはすべて折りたたまれる（Requirement 20.5）

### 更新・削除フロー上の決定事項

更新・削除の実際の呼び出し順（route → findUnique → service → prisma → mutate）はルートファイル・サービスファイル自体から読み取れるため、シーケンス図としては持たない。ここにはコードだけからは読み取れない決定だけを残す：

- 投稿者本人チェックは**2回**行う——1回はルート側（形状チェックと同じ `findUnique` で `creatorId` も一緒に取得できるので、そのついでに確認する）、もう1回はサービス側の内部（`setResolved()` が行の形を確かめ直すのと同じ、多層防御）。`creatorId`（持ち主）の不一致に限っては、コメントの更新処理が `creatorId` を書き換えないため、両者が食い違えばそれはレースではなくバグである。ルートの確認を通ったあとのサービスの失敗（その間に行が削除された、など）はレースでありうるもので、`*-failed` のコードの400になる。ポップオーバーからの編集（15.5）も一覧側と同じ `update` を呼ぶだけで、経路は同一になる
- 起点コメントの削除は返信も道連れに削除する（`removeWithReplies`）。削除後の一覧再取得の結果、`PageView.tsx` の `inlineCommentAnchors` にも当該idが存在しなくなるため、本文中のハイライトも自然に消える（2.8）。返信削除は単純な単一行削除で、道連れ削除の対象を持たない

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|---|---|---|---|---|---|
| InlineCommentService | Server | 作成・返信・解決トグル・編集・削除の永続化とActivity発行 | 1.1-1.6, 1.8-1.9, 18.1-18.9, 3.2, 4.1-4.5, 5.4-5.5 | `prisma.comments`(P0), `CommentService`(P0), `removeWithReplies`(P0) | Service, API |
| rendered-text (`renderedTextOf`) | Client / ロジック | 除外対象を除いたプレーンテキストと、テキストオフセット⇄DOM位置の双方向マッピングを構築（本文テキストの唯一の情報源） | 1.2-1.3, 2.1-2.4, 5.1-5.3 | DOMコンテナ(P0) | State |
| quote-matcher (`matchQuote`) | Client / ロジック | 完全一致→NFCあいまい一致→逆変換 | 2.1-2.4, 5.1-5.3 | `approx-string-match`(P0), `Intl.Segmenter`(P0) | Service |
| AnchorResolver (`useAnchorResolver`) | Client / ロジック | 静定シグナル、またはanchors内容の変化（描画中でないことを確認したうえで）のたびに全起点アンカーを再計算しResolvedRangeを供給 | 2.1-2.4, 5.1-5.3 | rendered-text(P0), quote-matcher(P0), use-container-settle(P0) | State |
| use-container-settle | Client / ロジック | レンダリング状態属性プロトコルでコンテナを監視し、描画中の要素が残っていないことを確認するたびに静定シグナルを出す。判定自体（`hasRenderingElements`）も公開する | 2.1-2.4, 5.1-5.3 | `GROWI_IS_CONTENT_RENDERING_ATTR`(P0) | State |
| use-text-selection | Client / ロジック | Selectionからアンカー候補（quote/prefix/suffix/offset）を構築。本文テキストと位置は`renderedTextOf`を通して求める | 1.1-1.4, 1.7 | rendered-text(P0), `Intl.Segmenter`(P1) | State |
| SelectionCapture | Client / State | 選択監視から入力フォームのクローズまでの状態機械（`idle`/`selecting`/`composing`の3段階）を管理する。選択方向から求めた`cursorEdge`（`cursorEdgeOf`）を両方の段階で`SelectionPopover`に渡す | 1.1-1.2, 1.7, 7.1-7.4, 8.1, 8.3-8.4, 10.2, 19.2-19.3, 19.5 | use-text-selection(P0), SelectionPopover(P0), SelectionActionButton(P0), InlineCommentForm(P0) | State |
| SelectionActionButton | Client / UI | 選択直後に現れる軽量な作成の起点（提示専用、`onCommit`のみを受け取る） | 7.1, 8.1 | SelectionCapture(P0) | — |
| SelectionPopover | Client / UI | 与えられた`Range`の近傍へ`children`を浮動配置する汎用コンポーネント。`@popperjs/core`の仮想要素パターンで位置計算し、ゼロ矩形時は直前の有効な位置を保持するフォールバックを持つ。`cursorEdge`を渡すと、その端のx座標にある幅0の矩形（`rangeToEdgeVirtualElement`）を基準に`top`で配置し、上に余白がなければ`flip`で下側に置く。サイズ変化は`use-popper-position`の`ResizeObserver`で拾って配置し直す | 7.3, 10.1, 19.1-19.7, 23.5 | `@popperjs/core`(P0) | State |
| InlineCommentForm | Client / UI | コメント入力・送信。エディタ組み立て・送信・エラー表示は`MentionAwareCommentInput`に委譲し、`MentionPickerButton`を組み込む。幅は`max-content`を最小24rem・最大40rem（どちらも画面幅から左右の余白を引いた値で頭打ち）で挟む | 1.1-1.2, 1.8, 3.1, 8.2, 8.4, 9.1, 9.3-9.4, 23.1-23.4 | useSWRxInlineComments(P0), MentionAwareCommentInput(P0), MentionPickerButton(P1) | Service |
| MentionPickerButton | Client / UI | メンション相手をボタン操作で選び、選ばれたユーザー名を `onInsert` で呼び出し側に渡す（一覧内の絞り込み検索はしない）。エディタへの挿入（`codeMirrorEditor.insertText`）は、呼び出し側が `MentionAwareCommentInput` から受け取った `insertMention` が行う | 9.1-9.3 | fetchMentionUsers(P0), `onInsert` prop(P0) | Service |
| fetchMentionUsers | Client / Service | `/users/`検索APIの呼び出し（`@`タイプ補完・メンションボタン一覧の双方から利用。`CommentEditor.tsx`側の同種実装とは共有しない） | 9.2 | `apiv3Get`(P0) | Service |
| InlineCommentItem / InlineCommentReplies / InlineCommentHighlight | Client / UI | 一覧の起点コメント・返信ネスト表示（読み取り表示でのメンションハイライト含む）・保存済みハイライト描画（提示層）。`InlineCommentItem`のアンカー引用文クリックが`scrollToRange`を呼ぶ。投稿者本人限定の編集・削除操作（`CommentEditor`への切り替え、`DeleteConfirmAlert`による削除確認）とリビジョン履歴リンク（`CommentRevisionLink`）を持つ。ヘッダー行`headerEnd`は画面幅で切り替える：`md`以上は編集/削除アイコン→解決トグル→折りたたむボタン（展開中の解決済みのみ）→状態バッジ（カードの角）の順で、編集/削除と解決はホバーでのみ表示；`md`未満は編集・削除・解決・履歴を三点メニューにまとめ、折りたたみと札だけを常時出す（Requirement 24）。削除の確認を開いている間は解決トグル・折りたたむボタン・狭い画面のメニューを出さない。折りたたみの状態は持たず`collapsed`/`onExpand`/`onCollapse`を親から受け取り、フックを呼んだ直後に`collapsed`なら`CollapsedInlineCommentItem`を返す | 1.8, 18.1-18.9, 2.5-2.6, 3.1, 4.4, 13.11, 14.1, 14.3-14.4, 16.1, 20.3, 21.3-21.4, 24.1-24.5 | 上記ロジック層, resolved-range(P0), CommentEditor(P0), DeleteConfirmAlert(P0), CommentEditDeleteButtons(P0), CommentRevisionLink(P0), InlineCommentListMenu(P0), useDeviceLargerThanMd(P0), useCurrentUser(P0), NotAvailableIfReadOnlyUserNotAllowedToComment(P0) | State |
| use-resolved-collapse (`useResolvedCollapse`, `isCollapsed`) | Client / State | 一覧の折りたたみ状態（展開済みのコメント id の集合）を持つ。折りたたみ中かの判定（解決済み かつ 集合にない）、1件の展開・折りたたみ、`resolve`の包み（成功したらそのidの記録を消す）、一覧メニューの項目の配列（`listMenuItems`）を返す。`PageComment`が呼ぶ | 20.1, 20.3-20.5, 21.2, 22.3-22.5 | React state(P0) | State |
| CollapsedInlineCommentItem | Client / UI | 折りたたみ中の解決済みインラインコメントの表示。投稿者・投稿日時・札・引用文（1行で省略、押すとスクロール）・本文の覗き見（展開時と同じ `RevisionRenderer`。`max-height` で高さ切り＋下端フェード）・展開アイコン（`expand_more`）を出し、返信・各操作は出さない。カードはコンパクト余白 | 20.2, 21.1, 21.3 | CommentCard(P0), InlineCommentQuote(P0), InlineCommentStatusBadge(P0), RevisionRenderer(P0) | — |
| InlineCommentQuote / InlineCommentStatusBadge | Client / UI | 引用文（押せるボタン。`clamped`で省略表示）と解決済み／未解決の札。`InlineCommentItem`と`CollapsedInlineCommentItem`の両方から使い、2つの表示の見た目を揃える | 20.2 | — | — |
| InlineCommentListMenu | Client / UI | 三点ボタンとドロップダウン。項目の配列（`InlineCommentListMenuItem`）を受け取って描くだけで、個々の項目の中身を知らない。一覧右端（一括展開）と、狭い画面の起点コメント操作の両方から使う。`ariaLabelKey`でボタンのaccessible nameを差し替える（既定は一覧用）。権限判定では包まない | 22.1-22.2, 22.6-22.7, 24.1 | reactstrap `Dropdown`(P0) | — |
| resolved-range (`rangeForResolved`, `rangesById`) | Client / ロジック | 解決済みオフセット（`ResolvedRange`）からDOM `Range`を再構築する共有ユーティリティ。`InlineCommentHighlight`・`InlineCommentBodyInteraction`・`PageView.scrollToRange`の3箇所から使われる | 14.2, 15.1-15.2, 15.6, 16.1 | rendered-text(P0) | State |
| image-in-range (`splitRangeAroundImages`, `markImages`, `imageOutlineSelector`, `isImageInState`) | Client / ロジック | 範囲を画像の前後で区切った文字だけの`Range`と、範囲内の画像を返す。画像に状態の属性を付け外しし、最も優先度の高い状態の画像を選ぶセレクタを返す | 26.1-26.4 | rendered-text(P0) | State |
| ImageCommentButton | Client / UI | ポインタを乗せた画像に、その画像だけを対象にした作成の起点を出す。押すと画像の`Range`を`SelectionCapture`に渡す | 27.3-27.5 | rendered-text(P0), image-in-range(P0), SelectionPopover(P0), SelectionActionButton(P0), useIsCommentActionBlockedForReadOnlyUser(P0) | — |
| quote-for-display (`quoteForDisplay`) | Client / ロジック | 保存されたクオートの`IMAGE_TOKEN`を「[Image]」に置き換えて表示用の文字列にする。一覧の引用文・ポップオーバー・入力フォームが使う | 27.6 | rendered-text(P0) | — |
| PendingSelectionHighlight | Client / UI | 作成中（選択中・入力中）の範囲を、保存済みとは別のテーマ対応トークン（半透明）で描画する。画像は塗らずに枠線を付け、保存後に復元される範囲で描く | 14.1, 14.2, 14.3, 14.4, 26.1-26.5 | `--grw-inline-comment-marker-bg-pending`(P0) | — |
| use-highlight-hit-test (`useHighlightHitTest`) | Client / ロジック | document上のpointermove/clickの座標を、引数で受け取った各`Range`の`getClientRects()`と比較し、当たったコメントidと発生源（hover/click）を返す | 15.1, 15.2, 15.6 | `useDeviceLargerThanMd`(P0)。判定対象の`Range`は呼び出し側（`InlineCommentBodyInteraction`が`rangesById`で作る）から引数で受け取る | State |
| InlineCommentBodyInteraction / InlineCommentPreviewPopover / InlineCommentPopoverEntry | Client / UI | 当たり判定結果に応じてポップオーバーの開閉・対象コメントを決定する（`InlineCommentBodyInteraction`）。クリックは即座にピン留めし、hoverは出現(150ms)・消失(250ms)双方に遅延を設けたうえで、ポインタがポップオーバー自体に到達した時点で同じピン留め状態へ昇格させる（以後は明示的な閉じる操作まで維持）。ポップオーバーは`CommentCard`を使わず独自のフラットなマークアップで描き、起点コメント・返信の1件ごとの表示は共通の`InlineCommentPopoverEntry`が受け持つ（違いは引用ブロックと解決トグル・閉じるボタンの有無のみ）。内容確認＋簡易返信欄に加え、起点コメント・返信双方の投稿者本人限定の編集・削除手段（起点の削除は返信も道連れに削除する）、解決する切り替えボタン（起点コメントのみ。一覧側`InlineCommentItem`と同じ判定・マークアップを個別に実装。ただし一覧側は広い画面ではホバーでのみ表示し（狭い画面では三点メニューに入る）、ポップオーバー側は常に表示する——解決トグルのUIは一覧とポップオーバーで共有コンポーネント化していない。状態バッジは持たない——未解決のコメントに対してしか開かれないため）、引用の帯を表示する。返信は投稿日時の古い順に並べ直して表示する。対象コメントが解決済み（または削除済み）になり`inlineComments`から消えた時点で`pinnedId`/`hoverPreviewId`をクリアしポップオーバーを閉じる | 15.1-15.17, 4.6, 2.7, 9.5 | use-highlight-hit-test(P0), resolved-range(P0), createReply(P0), resolve(P0), update(P0), updateReply(P0), remove(P0), removeReply(P0), MentionAwareCommentInput(P0) | Service, State |
| MentionAwareCommentInput | Client / UI | メンション対応コメント入力の共有部品（CodeMirrorエディタ組み立て・メンション補完・送信・エラー表示）。永続化は持たず`onSubmit`で注入される。`InlineCommentForm`・`InlineCommentPopoverEntry`・`InlineCommentPreviewPopover`の3つから使われる。一覧側の返信・編集（`InlineCommentReplies`、`InlineCommentItem`）は`CommentEditor`を使い、この部品は使わない | 17.2, 17.5 | `CodeMirrorEditorComment`(P0), `createMentionCompletionExtension`(P0), fetchMentionUsers(P0) | Service |
| CommentCard | Client / UI | コメント1件の箱（投稿者アイコン・名前・投稿日時・本文の入れ物）だけを持つ共有コンポーネント。自分のCSSモジュールを持たず、使う側のモジュールが`_comment-inheritance.scss`の`%bg-comment`／`%comment-section`／`%user-picture`を`@extend`する。通常コメント（`Comment.tsx`）と一覧側のインラインコメント（起点の`InlineCommentItem.tsx`、返信の`InlineCommentReplies.tsx`、折りたたみ中の`CollapsedInlineCommentItem.tsx`）の4つから使われ（ポップオーバーは使わない）、見出し行の右側（`headerEnd`）・本文前（`beforeBody`）・本文後（`footer`）を差し込みで受け取る。見出し行は幅が足りないとき折り返す（狭い画面で解決済みの札が箱からはみ出さないため。通常コメントにも効く） | 13.3, 13.4, 13.9 | `UserPicture`(P0), `Username`(P0), `FormattedDistanceDate`(P0) | — |
| DeleteConfirmAlert（`PageComment/`） | Client / UI | 削除確認のインライン警告帯（モーダルは使わない）。通常コメント（`Comment.tsx`）・一覧側インラインコメント（起点の`InlineCommentItem`、返信の`InlineCommentReplies`）・ポップオーバー（`InlineCommentPopoverEntry`）の4つで共用する。呼び出し元ごとに`testIdPrefix`で`data-testid`を切り替える。ボタンの並びはCancel→Delete | 18.5, 18.8, 15.15, 15.16 | — | — |
| CommentEditDeleteButtons（`PageComment/`） | Client / UI | 編集・削除アイコンボタンの組（32px四方、`opacity: 0.5`／ホバーで`0.75`）。通常コメント（`CommentControl.tsx`が薄くラップする）・一覧側インラインコメントで共用する。ホバーで出す仕組み（`visibility`切り替えのトリガーとなるラッパー）は各呼び出し元が持ち、この部品自体は持たない | 18.1, 18.5 | — | — |
| CommentRevisionLink（`PageComment/`） | Client / UI | リビジョン履歴へのリンク。通常コメント・一覧側インラインコメントで共用する。投稿日時の直後、`ms-2`で配置する | 13.11 | — | — |
| PageView (`inlineCommentAnchors`, `bodyInlineComments`, `visibleResolvedRanges`) | Client / Orchestration | アンカー解決自体は解決済みコメントも含む全件（`inlineCommentAnchors`）に対して行い（一覧からのスクロールナビゲーションを成立させるため）、本文中のハイライト・ポップオーバーだけを解決済み除外後の`visibleResolvedRanges`に絞り込む。`update`/`updateReply`/`remove`/`removeReply`を一覧・ポップオーバーへ配線する | 2.7-2.8, 4.4, 16.1 | useAnchorResolver(P0), useSWRxInlineComments(P0) | State |

### Server

#### InlineCommentService

| Field | Detail |
|---|---|
| Intent | インラインコメント（起点・返信）の作成・解決トグル・編集・削除の永続化、メンション通知の起動、Activity記録 |
| Requirements | 1.1, 1.2, 1.5, 1.6, 1.8, 1.9, 18.1-18.9, 3.2, 4.1, 4.2, 4.3, 4.5, 5.4, 5.5, 15.5, 15.12 |

**Responsibilities & Constraints**
- `comments` テーブルのうち `isInline: true` の行に対する唯一の書き込み経路。作成後は `anchorOriginRevisionId` を再アンカーの成否にかかわらず書き換えない（5.5）。編集で更新されるのは `comment` 本文フィールドのみで、アンカー関連フィールド・`resolvedAt`／`resolvedById` は編集・削除いずれの操作でも変更しない
- 作成・返信作成それぞれで `Activity` レコードを発行してから `CommentService.prepareMentionNotifications` を呼び出す（`prepareMentionNotifications` が `activityId` を要求するため）
- 解決トグルの認可は、ページへのコメント権限を持つログイン済みユーザーであれば作成者に限定しない（4.2, 4.3の文言通り）。解決トグルは起点コメントに対してのみ行える（返信や通常コメントのIDを渡された場合は400を返す）
- 一覧の取得は持たない。画面は、`useSWRxInlineComments` の取得部分（`comment` スペックが持つ）から、起点コメントと返信の親子の一覧を受け取る（取得と組み直しの規則は `comment` スペックの design.md を参照）。同じフックが返す書き込みの関数（作成・解決トグル・編集・削除）は本スペックが持つ（タスク 4.1）
- `updateComment`／`updateReply` は形状（起点／返信）と `creatorId === actorId` を再検証してから `comment` を更新する（編集・削除の認可は投稿者本人限定。通常コメントの `comments.update`／`comments.remove` と同じ規律に従う）。`deleteComment` は形状・投稿者を検証したうえで `removeWithReplies(id)` を呼び返信も道連れに削除し、`deleteReply` は単純な単一行削除を行う

**Dependencies**
- Outbound: `crowi.commentService.prepareMentionNotifications` — メンション通知（P0）
- Outbound: `apps/app/src/interfaces/activity.ts` の `SupportedAction` — Activity記録（P0）
- Outbound: `prisma.comments`（既存の共有モデル。`isInline: true` の行のみを対象にする）— 永続化（P0）
- Outbound: `prisma.comments.removeWithReplies`（既存、通常コメント削除からの流用）— 起点コメント削除時の返信道連れ削除（P0）

**Contracts**: Service [x] / API [x] / Event [ ] / Batch [ ] / State [ ]

##### Service Interface
```typescript
interface CreateInlineCommentInput {
  pageId: string;
  anchorOriginRevisionId: string;
  comment: string;
  anchor: InlineCommentAnchor;
}

interface CreateInlineCommentReplyInput {
  parentId: string; // 起点コメントのID
  comment: string;
}

interface InlineCommentService {
  create(input: CreateInlineCommentInput, creatorId: string): Promise<IInlineComment>;
  createReply(input: CreateInlineCommentReplyInput, creatorId: string): Promise<InlineCommentReply>;
  setResolved(id: string, resolved: boolean, actorId: string): Promise<IInlineComment>;
  updateComment(id: string, comment: string, actorId: string): Promise<IInlineComment>;
  updateReply(id: string, comment: string, actorId: string): Promise<InlineCommentReply>;
  deleteComment(id: string, actorId: string): Promise<void>;
  deleteReply(id: string, actorId: string): Promise<void>;
}
```
- Preconditions: `create` は `anchor.quote` が空文字でないこと（1.7 はクライアント側でも防ぐが、サーバー側でも検証する）。`createReply` は `parentId` が指す行が `isInline: true` かつ `replyToId` が `null`（＝起点コメントである）こと。`updateComment`／`deleteComment` は `id` が起点コメントであること、`updateReply`／`deleteReply` は `id` が返信であることを要求し、いずれも `actorId` が対象行の `creatorId` と一致することを要求する
- Postconditions: `createReply` は `InlineCommentReply` を返す。この型はアンカー関連フィールドと解決状態の項目をそもそも持たない（`null` として持つのではない）。`setResolved(true)` は `resolvedById`/`resolvedAt` を設定し、`setResolved(false)` は両方を `null` に戻す。`setResolved` の対象が起点コメントでない場合（存在しない、通常コメント、または返信）はエラーとする。`updateComment`／`updateReply` は成功時に `comment` フィールドのみを更新した行を返す。`deleteComment` は対象行とその全返信を削除し、`deleteReply` は対象の返信のみを削除する
- Invariants: `anchorOriginRevisionId` は `create` 時にのみ設定され、以後変更されない。`anchor`／`anchorOriginRevisionId`／`resolvedAt`／`resolvedById` は `updateComment`／`updateReply`／`deleteComment`／`deleteReply` のいずれによっても一切変更されない

##### API Contract
| Method | Endpoint | Request | Response | Errors |
|---|---|---|---|---|
| POST | `/_api/v3/inline-comments` | `CreateInlineCommentRequestBody` | `{ inlineComment: IInlineComment }`（ステータス201） | 400（入力の検証エラー、サービスの失敗〔空クオートなど。コード `inline-comment-create-failed`〕、または読み取り専用利用者にコメントが許可されていない）, 404（ページが存在しない、または閲覧権限がない。両者を区別しない一様な404。コード `notfound_or_forbidden`。`apps/app/.claude/rules/page-write-action-403-404.md`） |
| POST | `/_api/v3/inline-comments/:id/replies` | `CreateInlineCommentReplyRequestBody`（`{ comment: string }`。起点コメントのIDは本文ではなくURLの`:id`） | `{ inlineCommentReply: InlineCommentReply }`（ステータス201） | 400（入力の検証エラー、`:id`が起点コメントでない〔`inline-comment-not-origin`〕、サービスの失敗〔`inline-comment-reply-create-failed`〕、または読み取り専用利用者にコメントが許可されていない）, 404（`:id`が存在しない〔`inline-comment-not-found`〕、または`:id`が属するページが存在しないか閲覧権限がない〔`notfound_or_forbidden`〕。ステータスはどちらも404だが、コードは異なる） |
| PUT | `/_api/v3/inline-comments/:id/resolve` | `ResolveInlineCommentRequestBody`（`{ resolved: boolean }`） | `{ inlineComment: IInlineComment }` | 400（入力の検証エラー、`:id`が起点コメントでない〔返信または通常コメント。`inline-comment-not-origin`〕、サービスの失敗〔`inline-comment-resolve-failed`〕、または読み取り専用利用者にコメントが許可されていない）, 404（`:id`が存在しない〔`inline-comment-not-found`〕、または`:id`が属するページが存在しないか閲覧権限がない〔`notfound_or_forbidden`〕。ステータスはどちらも404だが、コードは異なる） |
| PUT | `/_api/v3/inline-comments/:id` | `UpdateInlineCommentRequestBody`（`{ comment: string }`） | `{ inlineComment: IInlineComment }` | 400（入力の検証エラー、`:id`が起点コメントでない〔`inline-comment-not-origin`〕、サービスの失敗〔`inline-comment-update-failed`〕、または読み取り専用利用者にコメントが許可されていない）, 403（投稿者でない。`inline-comment-forbidden`）, 404（`:id`が存在しない〔`inline-comment-not-found`〕、または`:id`が属するページが存在しないか閲覧権限がない〔`notfound_or_forbidden`〕。ステータスはどちらも404だが、コードは異なる） |
| PUT | `/_api/v3/inline-comments/replies/:id` | `UpdateInlineCommentReplyRequestBody`（`{ comment: string }`） | `{ inlineCommentReply: InlineCommentReply }` | 400（入力の検証エラー、`:id`が返信でない〔`inline-comment-not-reply`〕、サービスの失敗〔`inline-comment-update-failed`〕、または読み取り専用利用者にコメントが許可されていない）, 403（投稿者でない。`inline-comment-forbidden`）, 404（`:id`が存在しない〔`inline-comment-not-found`〕、または`:id`が属するページが存在しないか閲覧権限がない〔`notfound_or_forbidden`〕。ステータスはどちらも404だが、コードは異なる） |
| DELETE | `/_api/v3/inline-comments/:id` | — | `{}` | 400（入力の検証エラー、`:id`が起点コメントでない〔`inline-comment-not-origin`〕、サービスの失敗〔`inline-comment-delete-failed`〕、または読み取り専用利用者にコメントが許可されていない）, 403（投稿者でない。`inline-comment-forbidden`）, 404（`:id`が存在しない〔`inline-comment-not-found`〕、または`:id`が属するページが存在しないか閲覧権限がない〔`notfound_or_forbidden`〕。ステータスはどちらも404だが、コードは異なる） |
| DELETE | `/_api/v3/inline-comments/replies/:id` | — | `{}` | 400（入力の検証エラー、`:id`が返信でない〔`inline-comment-not-reply`〕、サービスの失敗〔`inline-comment-delete-failed`〕、または読み取り専用利用者にコメントが許可されていない）, 403（投稿者でない。`inline-comment-forbidden`）, 404（`:id`が存在しない〔`inline-comment-not-found`〕、または`:id`が属するページが存在しないか閲覧権限がない〔`notfound_or_forbidden`〕。ステータスはどちらも404だが、コードは異なる） |

7ルートの入力、応答、エラーは、各ルートの `@swagger` で公開 API 仕様（apiv3）にも記述する（要件25）。共通の型（`InlineCommentAnchor`／`InlineComment`／`InlineCommentReply`）は `create.ts` の `@swagger` に置く。

サービスが投げた例外は500にならず、上記の `*-failed` コードの400として返る。ただし、`try` の外の処理（対象行の照会、ページの閲覧権限の確認など）で例外が出た場合は500になりうる。

すべてのルートで、ページ（または対象コメントが属するページ）が存在しない場合と、存在するが閲覧権限がない場合を区別せず、一様に404を返す（`apps/app/.claude/rules/page-write-action-403-404.md`——ページの存在をレスポンスから漏らさないための既存規則）。表中の403は「対象は見つかったが投稿者本人でない」場合だけで、こちらは意図的に区別している。未ログインのアクセスには403を返す。この実装が使う `loginRequiredFactory` は、未ログインの apiv3 リクエストに403を返す（401ではない。`routing.integ.ts` が7ルートすべてで確かめている）。

すべてのエンドポイントは `accessTokenParser` → `loginRequired` → express-validator → `apiV3FormValidator` のチェーンを通す。**`certifySharedPage` ミドルウェアはこれらのルートに一切適用しない**（すべて書き込みのルートであり、共有リンク閲覧者には書き込みの手段を与えないため）。インラインコメントの読み取りはこの表に無い。`comment` スペックの `GET /_api/v3/comments` を使う。書き込み系の7ルート（`create.ts`／`create-reply.ts`／`resolve.ts`／`update.ts`／`update-reply.ts`／`delete.ts`／`delete-reply.ts`）はすべて、`loginRequired` の直後・express-validatorより前に `excludeReadOnlyUserIfCommentNotAllowed` を通す。apiv1の `/comments.add`／`/comments.update`／`/comments.remove` も、このミドルウェアをログイン確認（`loginRequiredStrictly`）の直後に置く点は同じである。ただし apiv1 の `/comments.add`／`/comments.update` は、入力の検証の定義（`comment.api.validators.add()`）をログイン確認より前に置いており、検証より前にこのミドルウェアを置く本スペックのルートとは順番が違う。読み取り専用利用者にコメントが許可されていない場合、この時点で400（`validation_failed`）を返す（サーバー側の最終判定。要件1.10、4.7、18.9。画面側で操作の手段を無効にするのは要件18.4／18.8）。編集・削除ルートの投稿者本人チェックはルート側（`findUnique` で `creatorId` を取得するのと同じタイミング）とサービス側内部（多層防御としての再検証）の2回行う。

## Client / ロジック層

#### AnchorResolver (`useAnchorResolver`)

| Field | Detail |
|---|---|
| Intent | 本文コンテナの静定シグナル、および `anchors` の内容変化のたびに全起点アンカーを再計算し、ハイライト用の位置情報を供給する |
| Requirements | 2.1, 2.2, 2.3, 2.4, 5.1, 5.2, 5.3 |

**Responsibilities & Constraints**
- 永続キャッシュを持たない（Architecture節参照）。以下の2つのトリガーそれぞれで全件を冪等に再計算する
- 対象は起点コメントのアンカーのみ。返信は対象外（アンカーを持たないため）
- `renderedTextOf`／`quote-matcher` の合成のみを行い、DOM書き換え（ハイライト描画そのもの）は行わない。描画は `InlineCommentHighlight` の責務
- **再計算トリガーは2つある。** (1) `use-container-settle` の静定シグナル（描画中の要素が残っていないことが確認されるたびに届く）。(2) `anchors` 引数の**内容**が変化したとき（`useSWRxInlineComments` の一覧取得が非同期ウィジェットの静定と無関係なタイミングで完了するため）。静定シグナルはコンテナ内のDOM変化を契機に届くため、DOM変化が一切起きなければ次のシグナルも来ない。この場合、静定シグナルだけに依存すると、シグナル発火時点でまだ空だった `anchors`（一覧取得が未完了）が実際のアンカーに置き換わっても再計算が走らず、ハイライトが復元されない。トリガー(2)はこの隙間を埋める。`anchors` は再取得のたびに内容が同じでも新しい配列参照になりうるため、内容比較（深い等価性比較）で安定化した値を副作用の依存にし、内容が変わらない限り再計算しない
- トリガー(2)は `resolveAll` を呼ぶ前に `hasRenderingElements(container)` を確認し、描画中の目印付き要素が残っている間は再計算を見送る。一覧取得が非同期ウィジェットの解決より先に完了しても、描画途中のDOMに対してマッチングして誤った結果（多くは `not_found`）を publish することがない。見送った分の再計算はトリガー(1)が引き受ける
- ただし `use-container-settle` は `WATCH_TIMEOUT_MS`（10秒）を過ぎると監視を打ち切るため、それ以降に描画中の目印付き要素が残ったまま `anchors` が変化した場合、トリガー(2)は見送るがトリガー(1)も来ない——このコメントはページを開き直すまでハイライトされない。「描画中」を10秒以上出しっぱなしにする上流側の異常が前提であり、残存するリスクとして扱う
- 再計算のたびに `Map` を新しく作り直して返す（永続キャッシュを持たない方針の帰結）。これにより `InlineCommentHighlight`／`InlineCommentBodyInteraction` は毎回この `Map` から `Range` を組み立て直すため、本文が再描画されても見た目と当たり判定が最新のDOMに揃う

**Dependencies**
- Inbound: `use-container-settle` — 静定シグナル、および `hasRenderingElements` 判定（P0）
- Inbound: `anchors` 引数自体の内容変化（P0）
- Outbound: `rendered-text`, `quote-matcher`（P0）

**Contracts**: Service [ ] / API [ ] / Event [ ] / Batch [ ] / State [x]

##### State Management
```typescript
type ResolvedRange =
  | { status: 'exact' | 'fuzzy'; startOffset: number; endOffset: number }
  | { status: 'not_found' };

function useAnchorResolver(
  containerRef: RefObject<HTMLElement | null>,
  anchors: ReadonlyArray<{ id: string; anchor: InlineCommentAnchor }>,
): ReadonlyMap<string, ResolvedRange>;
```
- 状態モデル: `containerRef` が指すDOMの静定シグナルを購読し、そのたびに `renderedTextOf(container)` → 各アンカーへの `matchQuote` を実行して `Map` を再構築する。加えて、`anchors` の内容が変化するたびに、描画中の要素が残っていないことを確認したうえで同じ再構築を独立して行う（上記Responsibilities参照）
- 整合性: 再計算は純粋な読み取り専用処理であり、DOMを変更しない。読み取り専用であるため、監視対象のDOM変化が自分自身の出力によって連鎖する構造にはならない。並行呼び出し（複数の静定シグナル、または静定シグナルとanchors変化が短時間に連続した場合）は最後の完了分が状態を上書きする（React の状態更新の通常のセマンティクスに従う。追加のロック機構は設けない）

#### `use-container-settle`

既存の [auto-scroll](../auto-scroll/) スペックが確立した「レンダリング状態属性プロトコル」をそのまま再利用する。新規のヒューリスティック（固定フレーム数など）は導入しない。

```typescript
/** 現在、GROWI_IS_CONTENT_RENDERING_SELECTOR に一致する要素が container 内に存在するか。 */
function hasRenderingElements(container: HTMLElement): boolean;
```

- `GROWI_IS_CONTENT_RENDERING_SELECTOR`（`@growi/core/dist/consts`）でコンテナ内に描画中要素（`data-growi-is-content-rendering="true"`）が存在するかを判定する。この判定は `hasRenderingElements` として公開し、静定シグナルの発火判断と `useAnchorResolver` のトリガー(2)のガードが同じ1つの関数を使う（「何を描画中とみなすか」の定義を複製しない）
- `MutationObserver` でコンテナを `childList: true, subtree: true, attributes: true, attributeFilter: [GROWI_IS_CONTENT_RENDERING_ATTR], characterData: true` の設定で監視する。`apps/app/src/client/util/watch-rendering-and-rescroll.ts` の監視設定に `characterData: true` を足したもの。同じ長さの文字の打ち直しでは、React が要素を作り直さず既存のテキストノードの中身だけを書き換えるので、`characterData` を見ないとこの変化で再解決が走らない
- **静定シグナルは「描画中要素が0個であることを確認するたび」に発火する**（0個になった瞬間の1回だけではない）。ただし「たび」の範囲は監視期間（マウント時点から `WATCH_TIMEOUT_MS`＝10秒）の内側に限られ、無期限ではない（後述の打ち切り参照）。この監視設定では、目印を持たない普通のDOM変化——見出しの編集ボタンが共同編集データの読み込み完了にあわせて現れる、など——でも判定が走る。こうした変化も本文テキストを変えるため、購読側に再解決の機会を渡す必要がある（要件2.1/5.1の「現在レンダリングされている本文テキストに対して再検索する」を満たすため）。描画中要素が残っている間は発火しない
- 発火の間引き: DOM変化を契機とする判定は `requestAnimationFrame` 単位でまとめ、1つの描画パスに属する多数の変化から高々1回の発火にする（`MermaidViewer.tsx` 等が使う「1フレーム待ってから完了を知らせる」やり方を踏襲）。すでにフレームが予約済みなら再予約しない
- 初回マウント時にも1回判定する（非同期ウィジェットが一切ないページでも再アンカーが動作するため）。この初回判定だけは**同期的に**発火させ、間引きの対象にしない。`useAnchorResolver` はマウント時に静定シグナル経由と `anchors` 経由の2回解決するため、初回を1フレーム遅らせるとこの2つの順序が入れ替わる
- `watchRenderingAndReScroll` 自体（スクロール専用）は呼び出さない。共有するのは定数 `WATCH_TIMEOUT_MS` だけで（`watch-rendering-and-rescroll.ts` から import する）、監視設定は上のとおり `characterData: true` の分だけ異なる。将来 `watchRenderingAndReScroll` 側が汎用化されればそちらへの統合を検討してよいが、本スペックの実装ではロジックを複製する
- 元の `watchRenderingAndReScroll` と同じ `WATCH_TIMEOUT_MS`（10秒）の考え方を踏襲し、監視はマウント時点から10秒間だけ行う。10秒が経った時点で、描画中要素が残っているかどうかにかかわらず監視を打ち切る（`MutationObserver` を切断し、予約済みのフレームも取り消す）ため、それ以降はこのコンテナに対して静定シグナルが二度と届かない。打ち切りの時点で、最後に判定したときに描画中要素が残っていた場合（drawioの取得失敗・lsxのリクエスト停滞等）は、その時点のDOMに対して1回だけ `renderedTextOf`／`matchQuote` を実行する。つまり「無限にハイライトが出ない」状態にはせず、タイムアウト後は多少のズレを許容してでも表示を試みる（要件2.4/5.3の「見つからなければハイライトなし」というフォールバックで最終的に吸収される）。逆に、最後の判定で描画中要素が0個だった（その判定で静定シグナルを発火済みの）場合は最後の1回は走らず、以後の再解決の機会も残らない

#### `rendered-text` (`renderedTextOf`)

| Field | Detail |
|---|---|
| Intent | 除外対象のサブツリーを読み飛ばしたプレーンテキスト（画像は1文字）と、テキストオフセット⇄DOM位置の双方向の対応を構築する。「このコンテナに今どんな文字が存在するか」の唯一の情報源 |
| Requirements | 1.2, 1.3, 2.1, 2.2, 2.3, 5.1, 5.2, 26.6, 27.1, 27.2 |

**Contracts**: Service [ ] / API [ ] / Event [ ] / Batch [ ] / State [x]

```typescript
interface RenderedText {
  /**
   * `.katex` サブツリーと、`aria-hidden="true"` を持つ要素を根とするサブツリーを
   * 除いたプレーンテキスト。lsx/drawio/mermaidの出力は含む（静定後に呼ばれる前提のため）
   */
  text: string;
  /** text 上のオフセットをDOM位置へ。範囲外なら null。 */
  resolveDomPosition(textOffset: number): { node: Node; offset: number } | null;
  /**
   * text を構築したのと同じ除外条件・同じ走査順で、DOM上の境界点
   * （`Range.setEnd(node, offset)` が指すのと同じ意味の境界）を text 上の
   * オフセットへ変換する。境界が除外済みサブツリーの内側にある場合は、
   * そのサブツリーの直前までの長さを返す。
   */
  textOffsetOf(node: Node, offset: number): number;
}

function renderedTextOf(container: HTMLElement): RenderedText;
```
- 除外条件は `isExcludedRoot(node)` として1箇所にまとめる: `.katex` クラスを持つ要素、`aria-hidden="true"` を持つ要素、または `GROWI_DECORATION_ATTR` を持つ要素。それぞれの理由はArchitecture節「本文テキストの抽出範囲」を参照
- 除外されていない `<img>` は、テキストノードと同じ1つの単位として走査し、`text` には `IMAGE_TOKEN`（U+FFFC）1文字として入れる。`isCountedImage(image, container)` は、画像から `container` までの祖先に除外対象がないかを同じ `isExcludedRoot` で確かめ、走査と同じ答えを返す
- **判定は要素そのものに対してのみ行い、祖先を遡らない。** `aria-hidden` は除外したい要素そのものに付ける前提である。この判定に祖先参照や算出スタイル参照（例: `getComputedStyle(el).display`）を足してはならない——`textOffsetOf` は後述の通りレイアウトを持たないクローンDOM上でこの同じ判定を評価するため、`text` 側の判定結果と静かに食い違う
- `textOffsetOf` は、`container` の先頭から `(node, offset)` までを範囲とする `Range` を作り、その `cloneContents()` に対して `text` を構築したのと同一の走査関数（除外条件込み）を適用して文字数を数える。走査ロジックを2箇所に複製しないことで、2方向の変換が食い違わない。部分的に選択された除外対象の要素も属性ごとクローンされるため、`isExcludedRoot` が引き続きそれを弾き、除外済みサブツリー内部の境界は自然に「その直前までの長さ」になる
- 呼び出し元は2つあり、どちらも同じインスタンス経由で本文テキストと位置を得る: コメント作成時の `use-text-selection`（`fullText`／`startOffset`／`endOffset`）と、ハイライト解決時の `useAnchorResolver`
- 呼び出し前提: `use-container-settle` が静定シグナルを出した後、または `hasRenderingElements` が偽であることを確認した後にのみ呼ぶ（`useAnchorResolver` の2つのトリガーはいずれもこれを守る）。描画途中に呼ぶと、ローディングスピナーのテキストのような一時的な内容を対象にしてしまう

#### `quote-matcher` (`matchQuote`)

| Field | Detail |
|---|---|
| Intent | 選択したテキスト（クオート）だけを `RenderedText.text` から探す。まず完全一致を試し、見つからなければNFC正規化後のあいまい一致を試す。同じ文字列が複数ある場合は、記録した `approxOffset` に最も近い候補を選ぶ。`prefix`／`suffix` は、画像だけのクオートの場合を除いて検索に使わない |
| Requirements | 2.1, 2.2, 2.3, 5.1, 5.2, 5.3, 27.7, 27.8 |

**Contracts**: Service [x] / API [ ] / Event [ ] / Batch [ ] / State [ ]

```typescript
interface QuoteMatchResult {
  status: 'exact' | 'fuzzy' | 'not_found';
  startOffset: number | null; // text（正規化前）上のUTF-16コード単位オフセット
  endOffset: number | null;
}

function matchQuote(text: string, anchor: InlineCommentAnchor): QuoteMatchResult;
```

**アルゴリズム契約（brief.md の Constraints を具体化）**:
1. まず正規化前の `text` に対して `anchor.quote` の完全一致箇所を**すべて**列挙する（`String.prototype.indexOf` を使った反復検索）。1件以上見つかれば、`anchor.approxOffset` に最も近い開始位置を持つ候補を選び、`status: 'exact'` としてそのオフセットを返す（クオートがページ内に複数回出現する場合の曖昧性を、作成時に記録したおおよその位置で解消する。`approxOffset` はこの目的のためだけに保存・使用し、他の用途では読まない）
2. 完全一致が0件であれば、`text` と `anchor.quote` の両方を `String.prototype.normalize('NFC')` で正規化し（`anchor.prefix`／`anchor.suffix` は使わない。理由は research.md）、`approx-string-match` の `search(normalizedText, normalizedQuote, maxErrors)` を実行する。`maxErrors` は `Math.min(Math.ceil(quote.length * 0.2), 20, quote.length - 1)`（クオート長の20%、ただし20編集を上限とするキャップ付き。さらにクオートの文字数より少なくする。ずれの数がクオートの文字数と同じだと、短いクオートが同じ長さの任意の文字列に一致してしまうため（Requirement 27.8）。長いクオートほど誤差を甘くしすぎないための固定上限。2つの値は `quote-matcher.ts` の定数 `FUZZY_MATCH_ERROR_RATE`／`FUZZY_MATCH_MAX_ERRORS` として切り出してあり、`quote` の長さは正規化前の長さを使う）
3. `approx-string-match` が複数の候補を返した場合は、`anchor.approxOffset` を同じNFC正規化後の座標系に変換した上で、最も近い開始位置を持つ候補を選ぶ（ステップ1と同じ曖昧性解消の考え方）
4. 選ばれた候補の一致位置は正規化後の `normalizedText` 上のオフセットである。これを正規化前の `text` 上のオフセットへ逆変換する（`normalized-offset-mapping.ts`）。逆変換は、正規化前後の文字列を先頭から並行して走査し、各正規化ステップが何コード単位を消費・生成したかを記録することで実装する（結合文字・互換分解でコード単位数が変わりうるため、単純な差分オフセットの流用はしない）。この関数はステップ3の `approxOffset` 変換にも同じロジックを使う。逆変換の前に、一致の終了位置を `snapToGraphemeEnd` で書記素境界まで後ろへ延ばす（終了位置が NFC で書き換えられた文字の途中に当たると、逆変換でその文字の先頭へ丸められ、文字が一致から落ちるため。NFC は書記素の境界をまたいで書き換えないので、書記素境界は逆変換で正確に戻せる）
5. あいまい一致でも見つからなければ `status: 'not_found'` を返す（2.4, 5.3）

**画像だけのクオートの例外**（Requirement 27.7）: クオートが `IMAGE_TOKEN` と空白だけからなるときは、上の手順の代わりに `matchImagesInContext` を使う。完全一致箇所のうち、直前の本文が `anchor.prefix` で終わり、かつ直後の本文が `anchor.suffix` で始まるものだけを候補にし、その中から `approxOffset` に最も近いものを選ぶ。候補がなければ、あいまい一致は試さずに `status: 'not_found'` を返す。どの画像も同じ1文字なので、クオートだけでは画像を見分けられないため（理由は research.md）

`matchQuote` は選択したテキスト（クオート）だけを探し、`anchor.prefix`／`anchor.suffix` は使わない（画像だけのクオートを除く）。`prefix`／`suffix` の文脈窓は `matchQuote` ではなく、選択を取り込む側の `use-text-selection.ts`（`buildPrefixWindow`／`buildSuffixWindow`）がコメント作成時に作る。選択位置の周辺のテキストに対して `Intl.Segmenter(locale, { granularity: 'grapheme' })` で書記素境界を求め、目標の窓サイズに収まる最も近い境界へ**内側に**スナップする。各セグメントの `index` はコード単位オフセットであり、そのままスライスの境界に使うため、単位の変換は要らない。

#### `resolved-range` (`rangeForResolved`, `rangesById`)

| Field | Detail |
|---|---|
| Intent | 解決済みオフセット（`ResolvedRange`）から現在のDOMに対するRangeを再構築する共有ユーティリティ |
| Requirements | 14.2, 15.1, 15.2, 15.6, 16.1 |

**Contracts**: Service [ ] / API [ ] / Event [ ] / Batch [ ] / State [x]

```typescript
function rangeForResolved(renderedText: RenderedText, resolved: ResolvedRange): Range | null;

function rangesById(
  container: HTMLElement,
  resolvedRanges: ReadonlyMap<string, ResolvedRange>,
): ReadonlyMap<string, Range>;
```
- `rangeForResolved` は `resolved.status === 'not_found'` の場合、または DOM位置に解決できない場合は `null` を返す。`rangesById` の内部から呼ばれる（外部の利用側は `rangesById` だけを使う）
- `rangesById` は `resolvedRanges` の各エントリに対して `rangeForResolved` を呼び、解決できたものだけを同じidキーの `Map` に詰めて返す（`not_found` は結果に含まれない）
- `Range` オブジェクトは呼び出しのたびに `container` の現在のDOMから再構築し、キャッシュしない（rendered-text/quote-matcherと同じ方針）
- `rangesById` には3つの呼び出し元がある: `InlineCommentHighlight`（保存済みハイライトの描画）、`InlineCommentBodyInteraction`（当たり判定・ポップオーバーの位置決め）、`PageView.scrollToRange`（一覧からのスクロール・一時的強調のためのRange取得）

#### `use-highlight-hit-test` (`useHighlightHitTest`)

| Field | Detail |
|---|---|
| Intent | 本文中の保存済みハイライトへのpointermove/clickを当たり判定し、当たったコメントidと発生源（hover/click）を供給する |
| Requirements | 15.1, 15.2, 15.6 |

**Contracts**: Service [ ] / API [ ] / Event [ ] / Batch [ ] / State [x]

```typescript
interface HitTestTarget {
  getClientRects(): ArrayLike<DOMRectReadOnly>;
}

type HighlightHitSource = 'hover' | 'click';

interface HighlightHit {
  commentId: string;
  source: HighlightHitSource;
}

function hitTestRanges(
  candidates: Iterable<readonly [string, HitTestTarget]>,
  clientX: number,
  clientY: number,
): string | null;

function useHighlightHitTest(
  containerRef: RefObject<HTMLElement | null>,
  ranges: ReadonlyMap<string, HitTestTarget>,
): HighlightHit | null;
```
- 保存済みハイライトはDOM要素を持たない（`CSS.highlights`へのRange登録のみ）ため、コンテナ要素へリスナーを付けるのではなく、`document`レベルで`pointermove`／`click`を取り、イベントの発生元がコンテナの部分木に含まれるかを`Node.contains()`で絞り込む
- `pointermove`はデスクトップ幅（`useDeviceLargerThanMd()`）でのみ有効。`requestAnimationFrame`単位でフレームあたり最大1回に間引く。タブレット以下の幅では`click`（タップ）のみが有効
- 当たり判定は`getClientRects()`の矩形リストに対して行う（`getBoundingClientRect()`ではない）。矩形が0件の候補（折り返し途中で未レイアウトのRange等）は一致しない
- `not_found`で解決されなかったアンカーは、`rangesById()`の時点で候補から除外されているため、このフック自身は`not_found`を意識する必要がない（15.6）
- フックは現在の当たり判定結果のみを報告し、クリックで選ばれたコメントidを保持し続けない。クリック後にポインタがハイライトの外へ出れば、次の`pointermove`で結果は`null`に戻る。「クリックで開いたポップオーバーを、明示的に閉じるまで表示し続ける」というピン留めの状態管理は呼び出し側（`InlineCommentBodyInteraction`）の責務

## Data Models

### Domain Model

- **InlineComment**（集約ルート、起点コメント。型は `IInlineComment`、返信を含めた形は `InlineCommentWithReplies`）: `pageId` を所有境界とし、1レコードが1つのアンカー＋1つのコメント本文＋解決状態＋ネストした `InlineCommentReply` の配列を保持する
- **InlineCommentReply**（子エンティティ）: `parentId`（＝既存の `replyToId`）で起点コメントに従属する。アンカー・解決状態を持たない
- **InlineCommentAnchor**（値オブジェクト）: `quote`/`prefix`/`suffix`/`approxOffset` の組。作成後は不変。起点コメントにのみ存在する
- ドメインイベント: 明示的なイベント発行は行わない（`Activity` 記録がこの役割を代替する）

### Logical Data Model

- `InlineComment`／`InlineCommentReply` はどちらも既存の `comments`（Prismaモデル名は `comments` のまま）の行であり、`Page`（`pageId`）と `User`（`creatorId`、起点コメントは任意で `resolvedBy`）を参照する。返信は既存の `replyTo` 自己参照リレーションで起点コメントを参照する
- `anchorOriginRevisionId` は `Revision` を参照するが、**外部キー的な整合性維持は行わない**（対象リビジョンが削除されても、provenance情報としての文字列IDはそのまま残る。既存 `comments.revisionId` の扱いと同様）

### Physical Data Model

`comments` モデル（Mongoose・Prisma両方）に以下のフィールドを追加する。既存フィールド（`page`/`creator`/`revision`/`comment`/`commentPosition`/`replyTo`/timestamps）は変更しない。

```prisma
model comments {
  // ...既存フィールドは変更なし...

  isInline               Boolean   @default(false)
  quote                  String?
  prefix                 String?
  suffix                 String?
  approxOffset           Int?
  anchorOriginRevisionId String?   @db.ObjectId
  resolvedById           String?   @db.ObjectId
  resolvedAt             DateTime?

  resolvedBy users? @relation("InlineCommentResolver", fields: [resolvedById], references: [id])

  @@index([pageId, isInline])
}
```
既存の `creator` リレーションも、上記の追加にあわせて明示的に名前を付ける（変更差分のみ抜粋）：
```prisma
  creator  users?     @relation("CommentCreator", fields: [creatorId], references: [id], onDelete: NoAction, onUpdate: NoAction)
```
`users` モデル側も対応する2本のリレーションを持つ：
```prisma
  comments               comments[] @relation("CommentCreator")
  resolvedInlineComments comments[] @relation("InlineCommentResolver")
```
- `isInline` はデフォルト `false`。旧式の取得メソッド（`findCommentsByPageId`／`findCommentsByRevisionId`）のフィルタは `isInline: { not: true }` とする。ただし、既存の通常コメント行はこのフィールドを一切書き込んでいない（フィールド自体が存在しない）ため、PrismaのMongoコネクタの `{ not: true }`（および同等の `NOT`/`OR` 条件）は「フィールドが存在しない」ドキュメントにはマッチしない——マッチするのは「明示的に `false` 等の非true値が格納されている」ドキュメントのみである。このため、既存データに対して `isInline: false` を書き込むバックフィル用migration（`20260901160138-backfill-comments-isinline`）が必須であり、これを行わないと既存コメントが旧式の一覧取得（`/_api/comments.get`）から全消失する
- `quote`/`prefix`/`suffix`/`approxOffset` はそれぞれ独立したスカラーフィールドとして宣言する（`Json` 型の構造化フィールドという前例のない選択肢は避け、既存スキーマの一貫したフィールド宣言スタイルに合わせる）。起点コメントのみ値を持つ。返信・通常コメントの行はこれらの項目を書き込まない（Prismaで読むと `null`）
- `@@index([pageId, isInline])` を新設する。旧式の取得メソッドが、`pageId` を起点に `isInline` で絞り込むため。**このインデックス作成もMongooseスキーマ側で宣言する必要がある**（`.claude/rules/model.md`：Mongooseがインデックス作成を引き続き所有するため）

### Data Contracts & Integration

- **API Data Transfer**: リクエスト/レスポンスの型は `interfaces/dto/` 配下の `*RequestBody`／`*ResponseBody` で、レスポンスはサービスが返す `IInlineComment`／`InlineCommentReply` をそのままJSONへシリアライズする。`quote`/`prefix`/`suffix` は正規化前の原文のままシリアライズし、クライアント側での再選択・再表示に使う
- **一覧の取得と投稿者情報**: インラインコメントの一覧は、`comment` スペックのコメント一覧 API の応答（`ICommentListItem` の平らな一覧）から作る。投稿者の情報は、`comment` スペックの整形（`toCommentListItem`）が ID・ユーザー名・表示名・プロフィール画像の URL の4項目（`ICommentCreatorSummary`）だけにする（13.5、`comment` の要件 1.7、1.9）。`IInlineComment.creator` と返信の `creator` の型は `ICommentCreatorSummary | null`
- **旧式の取得からの除外**: `/_api/comments.get` が使う `findCommentsByPageId`／`findCommentsByRevisionId` は、共有リンクかどうかによらず常に `isInline: { not: true }` を条件に含める。旧式の取得の応答を通常コメントだけに保つためで、契約は `comment` スペックの要件 5.2 が持つ
- **編集・削除のDTO**: `UpdateInlineCommentRequestBody`/`ResponseBody`・`UpdateInlineCommentReplyRequestBody`/`ResponseBody`（いずれも `interfaces/dto/` 配下）のリクエストは `comment: string` 1フィールドのみを持つ。レスポンスは、起点コメントの編集が `{ inlineComment: IInlineComment }`、返信の編集が `{ inlineCommentReply: InlineCommentReply }` で、更新後の行を返す。削除にはリクエスト本文がなく（idはURLパラメータ）、レスポンスにも意味のあるペイロードがない（`res.apiv3({})`）ため、DTOファイルは追加しない

## Error Handling

### Error Strategy
- **User Errors (4xx)**: 空クオート・ページ不存在・権限不足・起点でない対象への解決トグル・起点でないIDへの返信作成・投稿者本人以外による編集/削除・形状違いのidへの編集/削除はAPI層のバリデーション（express-validator + `apiV3FormValidator`）と `InlineCommentService` の事前条件チェックで防ぎ、`res.apiv3Err()` で返す
- **再アンカー失敗**: エラーではない。要件2.4/5.3が定める正常系のフォールバックであり、`QuoteMatchResult.status === 'not_found'` はクライアント側で「ハイライトなしでコメントを一覧に残す」という表示ロジックに直結する（例外を投げない）
- **解決トグル・編集・削除の対象コメントが存在しない**: `404`
- **投稿者本人以外による編集・削除**: `403`（新しいエラーコード `inline-comment-forbidden`。`resolve.ts` の `inline-comment-not-origin` の命名にならう）。クライアント側では編集・削除ボタン自体を投稿者本人にしか表示しないため実運用では起きにくいが、直接APIを叩いた場合の最終防御としてサーバー側が独立に判定する
- **形状違いのidへの編集・削除**（返信のidを起点専用ルートに投げた、あるいはその逆）: `400`

### Monitoring
- インラインコメント作成・返信作成・解決トグル・編集・削除は既存の `Activity` 記録機構を通じて監査ログに残る（新規の監視基盤は追加しない）

## Testing Strategy

各構成要素の網羅的なテスト内訳はテストファイル自体（`*.spec.ts`／`*.integ.ts`）とtasks.mdの完了条件を参照。ここには、テストファイルを読むだけでは再現手順が分からない、または要求される検証状況が非自明なE2Eの再現レシピだけを残す：

- `lsx` ブロックを含むページで、`lsx` の非同期解決（`GROWI_IS_CONTENT_RENDERING_ATTR` が `"false"` になるまで）を待ってからハイライトが正しい位置に付くこと（静定検知の実効性を検証する、このフィーチャー固有のリスクに対応するテスト）
- draw.io図を含むページで、**図の描画完了を人為的に遅らせた場合**も、完了後に図より後ろのコメントが正しい位置にハイライトされること（レンダリング状態属性プロトコルの参加範囲を固定する）
- 数式を含み、かつ同一文字列が複数回登場するページで、数式より後ろの重複文字列のうち、実際にコメントを付けた出現箇所にのみハイライトが表示されること（作成時と解決時の位置の数え方が一致していることの検証）
- 見出し直後にコメントを作成し、**共同編集データの読み込みを人為的に遅らせた**状態でページを表示しても、読み込み完了後に正しい位置にハイライトが復元されること
- ハイライト表示後、監視期間（マウント時点から10秒）の内側で、目印を持たない画面要素（見出しの編集ボタン等）が現れる・消える状況を作っても、ハイライトへのマウスオーバー・クリックで引き続きポップオーバーが開くこと（監視期間を過ぎてからの変化は静定シグナルが届かないため、このテストの対象外）
- 一覧の解決済みコメントの折りたたみは、自動テストで確かめにくい見た目を手動で確認する：長い引用文を1行で省略したときに次の行がのぞかないこと、本文の覗き見が markdown として描かれ高さで切れて下端がフェードすること、狭い画面で三点メニューが見切れないこと、ダークテーマで三点ボタンが背景に溶けないこと
- 旧式の `/_api/comments.get` が `isInline: true` の行を一切返さないこと（`comment` スペックの要件 5.2）は、通常文脈・共有リンク文脈の**両方**で検証する。`isSharedPage` の値にかかわらず同じ結果になることを両方のケースで確かめ、無条件の除外が効いていることをテストで固定する（`apps/app/src/server/routes/comment.integ.ts`）

## Security Considerations

- 認可はすべて既存の `apiv3` ミドルウェアチェーン（`accessTokenParser` → `loginRequired`）を再利用し、独自の認可ロジックを新設しない。書き込み系の7ルート（作成・返信作成・解決トグル・編集2・削除2）はすべて、これに加えて `excludeReadOnlyUserIfCommentNotAllowed` も既存ミドルウェアとして再利用し、読み取り専用利用者の制限をサーバー側で最終判定する（要件1.10、4.7、18.9）
- 新規の `inline-comment` ルートはすべて書き込みのルートで、`certifySharedPage` を一切経由しない。共有リンク経由でインラインコメントを作成・編集・削除・解決する経路は無い。共有リンク経由でインラインコメントを読めるかどうか（読める。読み取り専用）と、その根拠は `comment` スペック（要件 3.3、`research.md`）が持つ。共有リンク画面にインラインコメントを出さないこと（要件6.2）は、画面側の表示の範囲の決定であり、データを隠すための仕組みではない
- 解決トグルはページへのコメント権限を持つ任意のログイン済みユーザーが行える（作成者限定ではない）。これは要件4.2/4.3の文言通りの決定であり、将来「作成者限定にすべきか」が論点になった場合は要件フェーズに立ち戻って明示的に決定する
- 編集・削除は解決トグルとは異なり投稿者本人限定（`creatorId === actorId`）である。クライアント側の `creatorId === currentUser?._id` チェックはそれ自体では認可の境界にならず（クライアント側のstateは古い可能性・偽装される可能性がある）、`comments.update`／`comments.remove` とまったく同じく、サーバー側のルート・サービスが変更前に投稿者本人であることを独立に再検証する

## 既知の制約

- **ポップオーバーの横幅は576px。** ヘッダー行にアバター・投稿者名・日時・編集/削除アイコン・解決トグル・閉じるボタンが入り、文字サイズ16px基準で約470px必要になる。544pxを下回るとヘッダー行の要素が黙って切れる
- **保存ボタンの文言は "Update"。** このコードベースに汎用の "Save" 翻訳キーが無く、既存の慣習が `t('Update')` であるため（例: `SavePageControls.tsx`）
- **送信ボタン（2rem四方）の寸法指定は箇所によって書き方が違う。** `InlineCommentForm.tsx`（起点コメント作成フォーム）はtsx内のインラインstyle、ポップオーバーの返信フォームはCSS Modulesの規則。いずれも他の場所と共有されていない単発の指定であるため、単一の情報源が割れているわけではなく、統一の優先度は低い
- **二重送信のガードが無い。** `MentionAwareCommentInput` を使う4箇所（本文側の作成フォームと、ポップオーバーの起点編集・返信編集・返信フォーム）のいずれも、送信中の再クリックを防いでいない
- **編集モードの入力欄（CodeMirror）はダークモードでも背景が白い。** インラインコメント固有ではなく、GROWIのコメント入力欄全体（通常のページコメントも同じ）の既存の挙動。文字は白地に濃い文字（コントラスト比約13）で読める
- **削除に失敗した後、確認帯を開き直しても `deleteError` がリセットされない。** 削除の失敗時に `deleteError` を設定して確認帯を閉じ、確認帯を開く操作では `deleteError` を消さない。同じ作りが `Comment.tsx`・`InlineCommentItem.tsx`・`InlineCommentReplies.tsx`・`InlineCommentPopoverEntry.tsx` の4つにある（`CollapsedInlineCommentItem.tsx` は削除の操作を持たない）
- **他の利用者による解決／未解決の切り替えでは、展開済みの記録は消えない。** 記録を消すのは自分の操作で包んだ `resolve` が成功したときだけで、他の利用者の切り替えは再取得されたときに「解決済み かつ 集合にない なら折りたたみ」の規則どおりに表示される。そのため、自分が展開していたコメントを他の利用者が未解決に戻し、さらに解決済みにした場合は、展開されたまま残る
- **折りたたみ中は編集・削除・解決の切り替えができない。** 一度展開する必要がある（折りたたみの目的は一覧を短くすることで、操作を並べると高さも情報量も減らないため）
- **展開済みの集合には、削除されたコメントの id が残ることがある。** 集合はページを開いている間だけの小さなもので、実害はない
- **画像を1文字として数える前に作られたコメントのうち、短いクオートの中に画像が複数あるものは、ハイライトが復元されないことがある。** そのころのクオートには画像の文字が入っていないため、画像の数だけ現在の本文とずれる。画像が1つならあいまい一致で見つかるが、短いクオートに複数あるとずれが許容範囲を超える。コメント自体は一覧に残る
- **画像だけのコメントは、画像の前後の文字（前後文脈の範囲。それぞれ最大40文字）を編集するとハイライトされなくなる。** 別の画像に移るのを防ぐために前後文脈の一致を求めているため。コメント自体は一覧に残る

## Supporting References

- あいまい一致ライブラリの比較調査（`dom-anchor-text-quote`／`approx-string-match`／`diff-match-patch` の詳細な比較、`Match_MaxBits` の挙動検証）は `research.md` を参照
- 実装アプローチの選択肢の比較は `research.md` の「実装アプローチの選択肢」節を参照
- [Inline Comment Redesign (Artifact)](https://claude.ai/code/artifact/d19799da-fedc-4687-ad14-24d134bc7e89) — 一覧アイテム・ポップオーバーの見た目刷新に使った承認済みデザインモックアップ
