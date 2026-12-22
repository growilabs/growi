# Research & Design Decisions

## Summary

- **Feature**: `disable-user-pages-viewer-scope`
- **Discovery Scope**: Extension（既存の閲覧判定に設定を入れる。影響は広い）
- **Key Findings**:
  - 閲覧者に見せるページを決める関数は「上の層」と「下の層」に分かれる。設定の判定は上の層の `PageQueryBuilder.addViewerCondition` に入れ、下の層を直接呼んでいる上の層の関数 4 つをそこへ付け替えるのが、最も少ない変更で全体に効く。下の層（`addConditionToFilteringByViewer`、`generateGrantCondition`、`addConditionToFilteringByViewerToEdit`）は配下をたどる削除・改名・複製や空の祖先ページの作成が使っており、触ってはいけない。
  - 中心を通らない入口が 5 種類残る: 共有リンク（2 つのミドルウェアと `findPageAndMetaDataByViewer` の共有リンクの分岐）、ユーザーの活動の一覧、新しいパスへの書き込み（改名の移動先、Slack からの作成）、管理画面の共有リンク一覧、2026-12-07 の購読を消す移行処理。
  - 移行処理は上の層を使っているため、中心の変更の後はユーザーページへの購読を消してしまう（要件 7.2 違反）。さらに migrate-mongo の CLI では設定が読み込まれておらず、`configManager.getConfig` が例外を投げる見込み。下の層に置き換えれば両方が消える。公開済みのリリースには未収録なので、ファイルを直接直せばよい。

この調査はコードを読んだだけで、動かしての確認はしていない。根拠の行番号は `apps/app/src/` からの相対。

## 1. 今のコードの構造

### 1.1 上の層と下の層

| 層 | 関数 | 場所 |
|---|---|---|
| 下 | `generateGrantCondition` | models/page.ts:1357 |
| 下 | `PageQueryBuilder.addConditionToFilteringByViewer` | models/page.ts:568 |
| 下 | `addConditionToFilteringByViewerToEdit` | models/obsolete-page.js:635 |
| 上（中心の候補） | `PageQueryBuilder.addViewerCondition` | models/page.ts:541-565。グループを解決して下の層を呼ぶ |
| 上（addViewerCondition 経由） | `findByIdsAndViewer`、`findByPathAndViewer`、`countByPathAndViewer`、`descendantCountByPaths`、`findRecentUpdatedPages`、`findTargetAndAncestorsByPathOrId` | models/page.ts:823-1021 |
| 上（下の層を直接呼ぶ。付け替えが要る） | `findByIdAndViewer`、`countByIdAndViewer` | models/page.ts:711-760 |
| 上（同上） | `addConditionToFilteringByViewerForList`（`findListWithDescendants`、`findManageableListWithDescendants`、`findListByStartWith`、`findListByCreator` が使う） | models/obsolete-page.js:592-624 |
| 上（同上） | `isAccessiblePageByViewer`。設定は読むが `isUserPage` だけなので `/user` そのものを通す | models/obsolete-page.js:348-379 |
| 上（同上。影響は小さい） | `findTemplate`、`findAncestorByPathAndViewer`（model の外から呼ばれない） | models/obsolete-page.js:717, 432 |
| 上 | `findPageAndMetaDataByViewer` | service/page/find-page-and-meta-data-by-viewer.ts |

- 除外の条件はすでにある: `addConditionToListByNotMatchPathAndChildren('/user')`（page.ts:451-465、`^/user(/|$)` を `$not` で除く）。`findRecentUpdatedPages` と `findListWithDescendants` が `option.disableUserPages` のときに使っている。`escapeStringForMongoRegex` を通している。
- model から設定を読む前例: obsolete-page.js:20-29（`getConfigManager()`）。page.ts は今は configManager を import していない。

### 1.2 addViewerCondition に入れたときの影響

- ごみ箱だけを扱う `findAllTrashPages`（service/page/index.ts:5289）は `^/trash/` で絞るため、`^/user(/|$)` の除外は結果を変えない。ごみ箱を空にする処理に影響はない。
- `findPageAndMetaDataByViewer` の通常の分岐は、上の層が null を返すと絞り込みなしの `Page.count` で存在を数え、`isNotFound: true, isForbidden: true` を返す（:94-101）。存在するユーザーページは閲覧権限の無いページと同じ形になり、要件 6.1 と 6.2 は追加の変更なしで満たせる。
- ページツリーのルート（findRootByViewer、page-listing.ts:59）は `/` を返し続けるが、`descendantCount` にユーザーページの数が残る見込み（推測）。

### 1.3 上の層を使っていて、変更後に困る呼び出し元

| 呼び出し元 | 困ること | 直し方の候補 |
|---|---|---|
| migrations/20261207120000-delete-subscriptions-to-unviewable-pages.js:60（`findByIdsAndViewer`） | ユーザーページへの購読を消す。CLI では getConfig が例外を投げる見込み | 下の層（`addConditionToFilteringByViewer` とグループの解決）に置き換える |
| service/page/index.ts の古い形式のページの変換（normalizeParentByPath :3069 など 4 か所） | ユーザーページの変換が「見つからない」で止まる | 書き込みを断る扱いとして要件どおり。ユーザーページ以外は下の層を使うので影響なし（推測） |
| `findManageableListWithDescendants`（obsolete-page.js:483-486） | 対象が GRANT_RESTRICTED（リンクを知る人だけ）のページだと、絞り込みと関係なく結果に足す | 対象がユーザーページの場合を確かめる（Research Needed） |

影響しないもの（読んで確かめた）: 配下をたどる削除・改名・複製（ToEdit）、空の祖先ページの作成（generateGrantCondition）、`revertDeletedPage`、`ensure-user-homepage.ts`、`delete-completely-user-home-by-system.ts`。`util/createGrowiPagesFromImports.js` は呼び出し元が無い。

## 2. 中心を通らない入口

### 2.1 共有リンク

- `req.isSharedPage = true` を付けるのは `middlewares/certify-shared-page.js:63` と `middlewares/certify-shared-page-attachment/certify-shared-page-attachment.ts:58` の 2 か所だけ。この印があると、v1 コメント（routes/comment.js:171）、`can-view-comments-of-page.ts:33`、添付（resolve-accessible-attachment.ts:59）、リビジョン（revisions.js:74）、`/page/info`（get-page-info.ts:90）が閲覧の判定を飛ばす。
- 2 つのミドルウェアで、対象がユーザーページなら印を付けないようにすれば、要求は普通の閲覧判定へ落ち、中心の変更でまとめて閉じる。certifySharedPage は id しか持たないので、パスを取る検索が 1 回増える。
- `findPageAndMetaDataByViewer` の共有リンクの分岐（:82-88）は `Page.findOne` を直接呼ぶ。SSR の共有ページ（pages/share/[[...path]]/page-data-props.ts:59-72）はミドルウェアを通らずこの分岐を呼ぶので、ここにも判定が要る。
- SSR の共有ページは、データが null だと :76 で `notFoundProps`（isForbidden: false）を返し、表示が「見つからない」に変わる。要件 6.2 に合わせるには :76 の側も直す必要がある。
- 共有リンクのルート（apiv3/share-links/share-links.ts）は一覧 :183、発行 :279、ページ単位の削除 :358 がすべて `findByIdAndViewer` を使い、中心の変更で閉じる。副作用として、持ち主も自分のユーザーページの共有リンクをページ単位では消せなくなる。`DELETE /:id`（:493）は管理者なら判定を飛ばすので、管理者は消せる。
- **拾えない**: 管理画面の共有リンク一覧（security-settings/index.js:1195-1216、`/all-share-links`）は、管理者に `relatedPage.path` を閲覧の判定なしで返す。

### 2.2 一覧

| 入口 | 使う関数 | 中心の変更で拾えるか |
|---|---|---|
| ユーザーの活動 `service/activity/build-listable-page-filter.ts:58` | `generateGrantCondition` と Prisma のフィルタ | 拾えない。`/user` を除く条件を足す |
| ページツリー `service/page-listing/page-listing.ts`、AI の子ページ一覧 `list-children-tool.ts:139` | `addViewerCondition` | 拾える。page-listing.ts:161-178 のルート独自の絞り込みは消せる |
| `/page-listing/info` の本文の冒頭 `service/page/index.ts:2974-2991` | `generateGrantCondition` | 呼び出し元が先に `findByIdsAndViewer` で絞るので間接的に拾える。lint の許可リストに載せる |
| `users.js /:id/recent` :481 | `findListByCreator` → ForList | 拾える（付け替え後） |
| remark-lsx `generate-base-query.ts:34` | ForList | 拾える（付け替え後） |
| remark-attachment-refs `/ref` refs.ts:125,175 | `findByPathAndViewer`、`isAccessiblePageByViewer` | 拾える |
| remark-attachment-refs `/refs` refs.ts:250 | ForList を **await せずに**呼ぶ | 既存の不具合の疑い（下記） |
| 全文検索 `service/search.ts:447-477` | クエリから `/user` を前方一致で除く | 今も除いている |

- **既存の不具合の疑い（セキュリティ）**: refs.ts:250 は async の `addConditionToFilteringByViewerForList` を await せずに `builder.query` を exec する。ログイン中の利用者では、グループを await してから足す公開範囲の条件が、exec の前に入らない恐れがある（推測。動かしていない）。設定と関係なく公開範囲の漏れになりうる。
- **検索の除外が広すぎる**: ES の除外は `prefix: {'path.raw': '/user'}`（elasticsearch.ts:1249）で、`/users` や `/user2` も消える。PrivateLegacyPages の `^(?!/user)`（page.ts:445）も同じ。一覧の `^/user(/|$)` は正しい。要件 1.2（`/users` は設定に関わらず今と同じ）と食い違う。

### 2.3 新しいパスへの書き込み

| 操作 | 今 | 必要なこと |
|---|---|---|
| 作成 create-page.ts:275-291 | 設定と持ち主を自前で判定 | `findUserPageWriteRefusal({ newPath })` に寄せる |
| 複製 apiv3/pages/index.js:787-794, 826-838 | 複製元・移動先・持ち主を自前で判定。409 の判定（:797）が設定より前 | 複製元の判定は中心で不要になる。移動先と持ち主は `findUserPageWriteRefusal` に寄せる |
| 改名 apiv3/pages/index.js:361-367 | 移動先は持ち主だけ。設定を見ない | `findUserPageWriteRefusal({ newPath })` に置き換える。移動元は中心で拾える |
| Slack から作成 service/slack-command-handler/create-page-service.js:39 | 判定なし | 要件 5.3 に含めるなら判定を足す |
| Change Proposal create.ts:47、check-create-targets.ts:65,79、move.ts:77 の newPath | `findUserPageWriteRefusal` | 残す。existingPath だけの判定（edit.ts:113、resolve-operations.ts:97、move.ts）は中心で不要になる |
| システムの作成（installer.ts:59、ensure-user-homepage.ts:45） | 判定なし | 判定してはいけない（要件 7.3）。`pageService.create` に判定を入れる形は取りにくい |

- 'User pages are disabled' は文字列だけを渡すので、400 で `code` がない。クライアントの ApiErrorMessage.jsx は英語のまま表示し、訳は無い。この文字列に頼るクライアントのコードは無い。新しい code を足すなら、`page-write-action-403-404.md` に従い case と 5 言語の訳が要る。

### 2.4 中心の変更で消せる入口ごとの判定

消せる: revisions.js:71-80、apiv3/page/index.ts:197,235 と respond-with-single-page.ts:63-72、get-page-by-share-link.ts:108-111（共有リンクの分岐を直した後）、update-page.ts:178-186、page-listing.ts:161-178、bookmarks.ts:305-315、bookmark-folder.ts:296,369-375、pages/index.js の `/recent`・`/list` の `disableUserPages` オプションと model の分岐、pages/[[...path]]/page-data-props.ts:163-184、mastra get-page-content-tool.ts:226-227、Change Proposal の existingPath だけの判定。

残す: create・複製・改名の移動先（`findUserPageWriteRefusal` に寄せる）、search.ts:447、generate-memo-suggestion.ts:16（メモの置き場を変える処理）、画面の表示用の設定値（SSR の props、PersonalDropdown、検索画面、管理画面）、is-disabled-user-page-path.ts と user-page-write-guard.ts（要件 8.3 の一つの定義）。

`service/page/index.ts:827` の `getExcludedPathsBySystem` は使われていないと書いていたが誤り。`packages/remark-lsx/src/server/index.ts:69` が呼び、`list-pages` で `/user` を除く条件に使っている。lsx の検索の土台は上の層の関数を通るため、この除外は同じ範囲を二重に除いているだけで、残しても結果は変わらない。そのまま残す。

### 2.5 断るときの答え（中心の変更の後）

- GET /page: 403 `page-is-forbidden`（閲覧できないページと同じ。`page-write-action-403-404.md` が決めた例外）
- 改名・複製・`/page/info`: 404 `notfound_or_forbidden`
- 更新: 400 `notfound_or_forbidden`
- 共有リンクのルート: 400 とルートごとの code
- 共有リンクの API（get-page-by-share-link.ts:86-93）: 404 `share-link-invalid`（期限切れのリンクと同じ）

どれも閲覧できないページと同じ答えになる。

## 3. 開発の検査（要件 8.2）

- `apps/app/package.json:48-55` の `lint` は `run-p lint:**`。`tools/lint/route-top-level-guard.cjs` と `import-extension-guard.cjs` は CJS の 1 ファイルで、`collectViolations(source, filename)` を export し、`file:line [rule] detail` を出して exit 1 する。隣の `*.spec.ts` が createRequire で読み込んで試す。
- 許可リストの前例: route-top-level-guard.cjs:41-71 の `ALLOWED_*`、`tools/i18n-audit/baseline.json`。
- 許可リストの候補（今の下の層の利用者）: models/page.ts、obsolete-page.js、service/page-grant.ts:681、service/page/index.ts:2991,3648,4201、page/duplicate/run-descendant-duplication-v4.ts、growi-vault の reconcile-acl-evaluator.ts、build-listable-page-filter.ts、（直した後の）2026-12-07 の移行処理。
- `addConditionToFilteringByViewerForList` と名前の前半が同じなので、識別子の完全一致で判定する。packages/* は今は下の層を使っていない。

## 4. 既存のテストと設定の切り替え

- models/page.integ.ts に `isAccessiblePageByViewer`（:215）、`findByIdAndViewer`（:269, :298）、`findListWithDescendants`（:399）、`findManageableListWithDescendants`（:473）のテストがある。上の層を通るルートの integ テストは約 30 本。
- 設定の切り替えは `configManager.updateConfigs({'security:disableUserPages': v})` の前例がある（change-proposal-service-user-pages.integ.ts:103、revisions.integ.ts:246 など）。

## 5. Requirement-to-Asset Map

| 要件 | 今ある資産 | 差 |
|---|---|---|
| 1 対象と相手 | is-disabled-user-page-path.ts、`addConditionToListByNotMatchPathAndChildren` | Constraint: 検索の除外が `/users` も消す（1.2 と食い違い） |
| 2 読み取り | 上の層の関数 | Missing: addViewerCondition への判定と、4 関数の付け替え。共有リンクの印 |
| 3 一覧 | ページツリー・ブックマークのルート独自の絞り込み | Missing: ユーザーの活動。Unknown: `/refs` の await 抜け、ルートの配下の件数 |
| 4 共有リンク | SSR と API の個別判定 | Missing: 2 つのミドルウェア、共有リンクの分岐、SSR の共有ページの表示（:76）。Unknown: 管理画面の共有リンク一覧 |
| 5 書き込み | `findUserPageWriteRefusal`、create・複製・更新の個別判定 | Missing: 改名の移動先、Slack からの作成 |
| 6 答え | `findPageAndMetaDataByViewer` の isForbidden | 中心の変更でそろう。6.3 の文言は今の英語の文字列のまま（訳なし） |
| 7 データを消さない | システムの作成・削除は上の層を通らない | Missing: 移行処理の置き換え |
| 8 ずれを防ぐ | tools/lint の仕組みと許可リストの前例 | Missing: 下の層の利用を縛る検査 |

## 6. 実装の進め方の候補

### Option A: 中心を広げる（addViewerCondition に入れ、4 関数を付け替える）

- 変えるファイル: models/page.ts、obsolete-page.js、find-page-and-meta-data-by-viewer.ts（共有リンクの分岐）、2 つのミドルウェア、移行処理、build-listable-page-filter.ts、改名ルート、lint を 1 本。
- ✅ 約 60 の呼び出し元ファイルを直さずに全体へ効く。新しい機能も自動で従う（要件 8.1）。
- ✅ 約 15 ファイルの入口ごとの判定を消せる。
- ❌ 影響が広く、上の層を使うのにユーザーページを見る必要がある呼び出し元（今は移行処理だけ）を取りこぼすと、データが消える。
- ❌ model が設定を読む（`module-design.md` の「実行する側は対象を引数で受け取る」に反する面がある）。ただし `isAccessiblePageByViewer` が前例で、引数で渡す形こそが渡し忘れの原因だった。

### Option B: 設定に従う閲覧専用の新しい関数を作り、呼び出し元を乗り換える

- ✅ 既存の関数の動作を変えないので、思わぬ壊れ方をしない。
- ❌ 約 60 ファイルの乗り換えが要り、新しいコードが古い関数を呼べばまた漏れる。要件 8.1 を満たすには、古い関数の利用を禁じる lint が必要で、許可リストが長くなる。

### Option C: A を主にし、入口ごとの判定を消す作業を別の段階に分ける

- 段階 1: 中心の変更、共有リンク、移行処理、ユーザーの活動、改名の移動先、契約のテスト。
- 段階 2: 重複した入口ごとの判定を消す。
- 段階 3: lint。
- ✅ 段階 1 の差分が「足した条件とテスト」だけになり、認可の変更を単独でレビューできる。
- ❌ 段階 1 と 2 の間は、同じ判定が二重にある（害はない）。

## 7. Effort と Risk

- **Effort: M（3〜7 日）**。中心の変更は数十行だが、契約のテスト（関数 × パス × 設定）、共有リンク、移行処理、lint、入口ごとの判定の削除が重なる。
- **Risk: Medium**。既存の仕組み（除外の条件、設定を読む前例、lint の前例）の上に作れる。一方、認可の変更で影響が広く、取りこぼすとデータが消える呼び出し元が 1 つ確かめられている。

## 8. Research Needed（設計で決める）

1. 検索が `/users`・`/user2` も除いている既存の不具合を、この spec で直すか（要件 1.2 と食い違う）。
2. 管理画面の共有リンク一覧（`/all-share-links`）で、ユーザーページのパスを隠すか（要件 1.3 の「管理者にも隠す」）。
3. 持ち主がユーザーページの共有リンクを、ページ単位で消せなくなることを受け入れるか。
4. Slack からの作成を要件 5.3 に含めるか。含めるなら判定をどこに置くか。
5. remark-attachment-refs `/refs`（refs.ts:250）の await 抜けが、実際に公開範囲の条件を落としているか。
6. ページツリーのルートの配下の件数にユーザーページの数が残る点を、要件 2.3 の対象とみなすか。
7. `findManageableListWithDescendants` が GRANT_RESTRICTED のページを無条件に足す動きと、ユーザーページの関係。
8. migrate-mongo の CLI で、設定を読み込む前に getConfig が本当に例外を投げるか。
9. 添付の検索に `/user` の除外が届いているか。
10. `pageService.create` の内部に上の層を通る処理が無いか（ホームページの作成への影響）。

## 9. ほかの spec との関係（amend spec の扱い）

この spec は、完成済みの spec の決定や記述を変える。`.claude/rules/spec-lifecycle.md` に従い、設計で「Amend target」を書き、最後のタスクで書き戻すか、この spec が設定の扱いを持ち続けるかを決める。

| spec | 変わる記述 |
|---|---|
| `change-proposal-core` research.md:324-326 | 「完全な削除は、人の完全な削除と同じく `disableUserPages` を確かめない」という決定。要件 5.1・5.4 で削除も断る |
| `ai-agentic-search` design.md:144, 197, 311、requirements.md:87 | `GetPageContentTool` が設定を自分で判定する例外（#12523）。中心の判定に任せれば不要になる |
| `change-proposal-ai-agent` design.md:325 | AI の編集の経路の個別の判定（#12521） |
| `attachment-search-indexing` | 添付の検索の権限は `filterPagesByViewer` と同じ権限モデルに従う、という記述。設定の扱いを確かめる（Research Needed 9） |

設定そのものの spec はほかに無い（最初の spec は 2026-04 に消されている）。この spec が設定の扱いを持ち続ける「standing spec」になる案もある。

---

## 10. Design Decisions（設計の段階）

### Decision: 判定は addViewerCondition に入れ、4 関数を付け替える
- **Context**: 上の層の関数のうち 4 つ（`findByIdAndViewer`、`countByIdAndViewer`、`addConditionToFilteringByViewerForList`、`isAccessiblePageByViewer`）は下の層を直接呼ぶ。
- **Alternatives**: (1) 下の層の `generateGrantCondition` に入れる。(2) 閲覧専用の新しい関数を作り、呼び出し元を乗り換える。(3) 入口ごとの判定のまま穴を塞ぐ。
- **Selected**: `addViewerCondition` に入れ、4 関数をここへ付け替える。
- **Rationale**: (1) は配下をたどる削除・改名・複製と空の祖先ページの作成を壊す。(2) は約 60 ファイルの乗り換えが要り、古い関数を呼べばまた漏れる。(3) は今回の問題の原因そのもの。
- **Trade-offs**: model が設定を自分で読む（`module-design.md` の「実行する側は対象を引数で受け取る」と食い違う）。引数で渡す形が渡し忘れの原因だったので受け入れる。前例は `isAccessiblePageByViewer` と ForList。
- **Follow-up**: 移行処理のように、上の層を使うのにユーザーページを見る必要がある呼び出し元を lint の許可リストで管理する。

### Decision: 共有リンクは印を付けない形で閉じる
- **Selected**: 2 つの middleware で、対象が無効なユーザーページなら `req.isSharedPage` を付けない。`findPageAndMetaDataByViewer` の共有リンクの分岐でも `null` として扱う。
- **Rationale**: 印を見る 5 か所（コメント 2、添付、リビジョン、`/page/info`）を個別に直さずに済む。印の無い要求は普通の閲覧判定へ落ち、中心の変更で閉じる。
- **Trade-offs**: certifySharedPage でパスを取る検索が 1 回増える。

### Decision: 新しいパスへの書き込みは既存の findUserPageWriteRefusal に寄せ、答えの文字列は変えない
- **Rationale**: 新しい関数を作らない。新しい error code を足すとクライアントの case と 5 言語の訳が要る（`page-write-action-403-404.md`）。パスを見ればユーザーページだと分かるので、理由を答えても存在は漏れない（要件 6.3）。

### Decision: 研究段階の未決事項の扱い（コードを簡単に保つ方針に従う）
- 検索の `/users`・`/user2` の除外（既存の動き）: 直さない。requirements.md の対象外に書いた。
- 管理画面の共有リンク一覧: 隠す（要件 1.3 の「管理者にも隠す」に従う。一覧から除くだけで小さい）。
- 持ち主がページ単位で共有リンクを消せなくなること: 受け入れる（管理画面の `DELETE /:id` は管理者なら消せる）。
- Slack からの作成: 断る（要件 5.3。`findUserPageWriteRefusal` を 1 か所呼ぶだけ）。
- ページツリーのルートの配下の件数: 直さない（ユーザーページ自身の情報ではない）。requirements.md の対象外に書いた。
- `findManageableListWithDescendants` の GRANT_RESTRICTED: 対象が無効なユーザーページなら足さない。
- `/refs` の await 抜け: 直す。設定と関係のない既存の公開範囲の漏れなので、先に単独の修正として出してよい。

### Decision: グループのページ一覧とグループの削除は変えない
- **Context**: 管理画面のグループ詳細のページ一覧（`GET /user-groups/:id/pages`）は、設定が有効でもユーザーページのパスを返す。グループの削除（`handlePrivatePagesForGroupsToDelete`）は設定を見ずに対象のページを集めるので、隠したユーザーページにも処理が及ぶ。どちらも前からの動作で、要件 1.3 と 7.1 に合わない。
- **Selected**: 両方とも変えず、要件の例外とする（ユーザーの決定、2026-12-22）。
- **Rationale**: グループ詳細の一覧は、グループを削除する前に、処理が及ぶユーザーページに気づける唯一の手がかりである。返すのはページの情報で、本文は含まない。
- **変えた場合の弊害**:
  - 一覧からだけ隠す: 管理者は、対象のページが無いと考えてグループを削除しうる。そのとき、一覧に出なかったユーザーページは、選んだ処理によって次のようになる。
    - 「全て削除する」: ごみ箱に入らずに完全に消え、設定を無効に戻しても復元できない（一覧から隠す変更を一度入れ、テストで確かめて取り消した）。
    - 「公開可能なページを公開する」: そのグループだけに公開していたページが全体公開になり、設定を無効に戻すと誰でも読める。
    - 「全て他のグループに移譲する」: 設定を無効に戻すと、移譲先のグループの利用者が読める。
  - 削除の対象からユーザーページを外す: 消えたグループだけに公開されたページが残り、設定を無効に戻しても、そのグループの利用者は読めない。
  - ユーザーページが残るグループの削除を断る: ページは守れるが、設定を無効に戻すか公開範囲を変えるまで、グループを削除できない。設定が有効な間はユーザーページの公開範囲も変えられないので、実際には設定を戻すしかない。断る理由の表示と 5 言語の訳も要る。
- **残る弱点**: 削除の確認画面は、対象のページも件数も示さない。子グループも一緒に削除されるが、子グループだけに公開したページは親グループの一覧に出ない。
- **見直すとき**: 一覧とグループの削除を必ず一緒に変える。

### Decision: この spec は standing spec として設定の扱いを持ち続ける
- **Rationale**: 設定そのものの spec はほかに無い。`change-proposal-core`、`ai-agentic-search`、`change-proposal-ai-agent` は設定の個別の扱いを書いているが、どれも設定の持ち主ではない。書き戻す先が無いので、この spec が持ち続け、各 spec の記述をこの spec への参照に置き換える。

### Synthesis
- Generalization: 要件 2〜5 の入口の大半は「上の層の関数が null を返す」1 つの変化で覆える。個別に直すのは、上の層を通らない 5 種類だけ。
- Build vs. Adopt: 除外条件（`addConditionToListByNotMatchPathAndChildren`）、新しいパスの判定（`findUserPageWriteRefusal`）、lint の形（`route-top-level-guard.cjs`）を再利用する。新しく作るのは lint の検査 1 本だけ。
- Simplification: 上の層の関数に引数を足さない。新しい error code を作らない。`findTemplate` と `findAncestorByPathAndViewer` は付け替えない。
