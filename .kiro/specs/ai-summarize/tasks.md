# Implementation Plan: ai-summarize

> **LLMテストダブルの共通方針**: 本specの全テストは実LLMを呼ばない。Agentをモック化し、tool-call / tool-result を偽の `data` で埋める方式を採る（design.md「Testing Strategy → LLM Test Double Strategy」を参照）。前例は `apps/app/src/features/ai-tools/suggest-path/server/integration-tests/suggest-path-agentic-integration.spec.ts`。各タスクの記述では、この方針に従うことを前提に固有の注意点のみを記す。

- [x] 1. SummarizeAgent: 全文カバレッジ方針で単一ページを要約するAgentができる
- [x] 1.1 LimitedGetPageContentTool: 読み取り文字数バジェットが強制される
  - `RequestContext` の `pageReadBudget: { used: number; limit: number }` を読み、未設定時は `getPageContentTool` に委譲せず `context_error` を返す
  - `used >= limit` の場合は委譲せず `limit_exceeded` を返す（このとき `used`/`limit` は変更しない）
  - それ以外は `getPageContentTool` に委譲し、LLMに渡す文字数を `used` に加算する。見出しの一覧（`outline`）はJSONにした文字数で数える。残りの文字数に収まらない見出しは末尾から落とす。本文（`content`）は、見出しの一覧を数えた後の残りの文字数で切り（サロゲートペアの途中では切らない）、切った場合は `hasMore: true` にする。失敗応答は数えない
  - 切らなかった場合、委譲結果の `hasMore` / `totalLines` は加工せずそのまま通す（Agentが段階的読み取りの判断に使う）
  - 未設定／上限到達／通常委譲＋文字数の加算（1行がとても長い場合を含む）／見出しの一覧の加算／最後の1回で残りの分だけを返す／収まらない見出しを落とす／サロゲートペアで切らない／失敗応答で非加算、をユニットテストで確認できる
  - _Requirements: 2.2, 2.3_

- [x] 1.2 要約instructionsができる
  - **段階的な全文読み取り手順**を、`getPageContentTool` の実際の入出力契約に沿った具体手順として明文化する:
    - 初回呼び出しは `offset` を省略する。この呼び出しではアウトライン（見出し構成）と `totalLines` が返る
    - ページが1回分（`limitedGetPageContentTool` が固定する500行）に収まる場合は、初回呼び出しで `content` と `hasMore`（`false`）も同時に返るため1回で読み終わる
    - ページが `limit` を超える場合、初回呼び出しは**アウトラインのみ**を返し `content` と `hasMore` はいずれも `undefined` になる。この `hasMore === undefined` を「偽だから読み終わった」と解釈してはならない（＝**まだ本文を1行も読んでいない**状態）。`totalLines` は見積り参考値として使うが、**打ち切り判定には使わない**
    - 2回目以降は `offset`（1始まりの行番号）を明示して先頭から順に読み進める。各呼び出しの結果の `hasMore` と、読み込んだ行数の累計を参考に次の `offset` を決める。**`content` が `undefined` 以外のときだけ行数を累積カウンタに加算する**
    - 打ち切り条件は3つのみ: `hasMore === false`（全文読了）／`limit_exceeded`（ハード上限到達）／`not_found_or_forbidden` 等の失敗。アウトラインだけを見て「構成が分かったので本文は読まない」と判断してはならない。`totalLines` の値で打ち切ってもいけない
    - `totalLines` は**参考値**（残り行数の見積り）として使い、打ち切り条件の代替にはしない
  - 「`limitedGetPageContentTool` から `limit_exceeded` を受け取ったら打ち切り、読み取れた範囲から要約を書く」ことを明文化する。部分的な要約である旨はルートの `partialCoverage` で示すため、LLMには書かせない
  - 「リード文1文＋主要ポイント3〜5個の箇条書き」という出力形式を明文化する
  - リクエストで指定されたロケールの言語（指定がなければページ本文の言語）で応答する指示を含める
  - instructions文字列に上記4方針（段階的読み取り手順・打ち切り時の振る舞い・出力形式・応答言語）の指示が含まれることをユニットテストで確認できる
  - _Requirements: 2.1, 3.1_

- [x] 1.3 SummarizeAgentがMastraから取得できる
  - `limitedGetPageContentTool`（タスク1.1）のみをツールとして持ち、`memory` を接続しない（`suggestPathAgent` と同じくステートレスな）Agent定義を作成する
  - ツールの登録**キー**を `getPageContentTool` にする（`tools: { getPageContentTool: limitedGetPageContentTool }`）。クライアントの `tool-getPageContentTool` パートの型を要約ストリームにもそのまま使うため
  - モデル解決は `post-message.ts` と同じ `resolveEffectiveModelKey` の丸め込みを経由し、リクエストの `modelKey` 省略時はデフォルトモデルへフォールバックする
  - Mastraインスタンスに `summarizeAgent` として登録し、`mastra.getAgent('summarizeAgent')` で取得できる
  - `growi-agent.ts` は一切変更しないことをユニットテスト（またはdiffレビュー観点の明記）で確認できる
  - _Requirements: 1.1, 2.3_
  - _Depends: 1.1, 1.2_

- [x] 1.4 GetPageContentTool: 埋め込み画像と draw.io の図が短い文字に置き換えられ、置き換えた本文が1回のリクエストの中で使い回される
  - 共通の `getPageContentTool` の中で、`data:` の画像を `[embedded image]` に、それ以外の `data:` の URL を `[embedded data]` に、`drawio` のコードブロックを図に書かれた文字だけの1行（`[draw.io diagram: ...]`）に置き換える。mermaid は置き換えない（詳細は design.md「GetPageContentTool」）
  - 置き換える場所は `fromMarkdown` の構文解析で探し、元の本文の文字列の上で置き換える。見出しの一覧と行の切り出しは置き換えた後の本文から作る
  - 置き換えた本文と見出しの一覧は、ページごとに最初の1回だけ作って `RequestContext` の `preparedPageBodies` に入れる。閲覧権限の確認は呼び出しのたびに行う
  - 置き換えの各ケース（画像・draw.io の圧縮した形と圧縮していない形・`<mxfile>`・`~~~`・箇条書きと引用の中・別のコードブロックの中の説明文・mermaid）と、本文を1回のリクエストで1回だけ読むことをユニットテストで、画像と draw.io（両方の形）を含むページを `get-page-content-tool.integ.ts` で確認できる
  - _Requirements: 2.2, 4.1_

- [x] 2. (P) AiSummarizeMetrics: 要約生成のたびにCounterがインクリメントされる
  - 既存の `custom-metrics/` ディレクトリのパターンに沿って、要約生成専用のCounterメトリクスを新規ファイルに実装する
  - **Counterはモジュールのトップレベルで生成しない**。`addAiSummarizeMetrics()` の内部で `metrics.getMeter()` を呼んでmeterを取得し、その中で `createCounter()` を実行してモジュールスコープの変数に束縛する。**このため、`addAiSummarizeMetrics()` が呼ばれるまで Counter は `undefined` のままであり、モジュール import だけでは `getMeter()` が実行されない**（モジュール評価時点ではOpenTelemetry SDKが未初期化のことがあり、トップレベルで取得すると no-op meter に永久に束縛されて計測が失われるため）
  - `setupCustomMetrics()` からの登録呼び出しを追加し、サーバ起動時（SDK初期化後）にCounterが初期化される
  - インクリメント用の関数を呼ぶとCounterの値が1増えることをユニットテスト（モックMeter/Counter使用）で確認できる
  - **`addAiSummarizeMetrics()` を呼んでいない状態（＝OpenTelemetry無効時）でインクリメント関数を呼んでも例外を投げず、静かに何もせずに戻ることをユニットテストで確認できる**（計測の欠落が要約機能そのものの失敗を引き起こしてはならない）
  - Counterが `addAiSummarizeMetrics()` の内部で生成されること、および`addAiSummarizeMetrics()` を呼ばずにインクリメント関数を呼んでも例外が発生しないことをユニットテストで確認できる
  - ユーザー識別情報・ページ内容を含まない属性のみを付与する
  - _Requirements: 6.1, 6.2_
  - _Boundary: AiSummarizeMetrics_

- [x] 3. SummarizeMessageRoute: 要約を1回実行できる
- [x] 3.1 要約リクエストの妥当性が検証される
  - `pageId` と `pagePath` のいずれか一方が必須であることを検証するバリデータを実装する
  - `modelKey` に `post-message-validator.ts` と同じ型・長さ制約を課す
  - 両方欠落時にリクエストが400相当で拒否され、片方のみ指定時は通過することをユニットテストで確認できる
  - _Requirements: 1.3_

- [x] 3.2 要約リクエストがSummarizeAgentのストリーム応答を返せる
  - `summarizeAgent.stream()` を呼ぶ前に `Page.findByIdAndViewer`（既存、無変更）を1回呼び出す。これが**権限なし時の唯一の応答経路**であり、結果が `null` の場合は**ストリームを開始せず**、不存在と権限なしを区別しない単一の応答（403/404 のいずれか一方に統一）でその場で短絡する（検証はタスク4.1）
  - 結果が得られた場合は、その時点の `page.revision`（populate されていないため ObjectId そのもの。populate 済みの場合は `revision._id`）を `sourceRevisionId` として保持する
  - **`capturedAt` を、`sourceRevisionId` を取得するのと同じ時点（生成開始時点）に `new Date()` でサーバ側に生成する**（クライアントから受け取った日時は使わない）。ストリーム応答に含める
  - スレッドを作らず、`summarizeAgent.stream()` に `memory` を渡さない
  - クライアントの自由入力を受け取らず、`pageId`/`pagePath` からサーバ側で固定形式の初期リクエストを組み立てて `summarizeAgent.stream()` に渡す
  - ストリーム応答に `sourceRevisionId`・**`capturedAt`** を含める
  - **`summarizeAgent.stream()` に渡す `RequestContext` をリクエスト毎に新規生成し**、その中の `pageReadBudget` も毎回 `{ used: 0, limit: 60000 }` の新規オブジェクトとする。モジュールスコープ・Agentインスタンス・シングルトンに保持したコンテキストやバジェットを再利用しない
  - `post-message.ts` の `maxSteps: 10` とは独立した `maxSteps: 6` を設定する（見出しの一覧1回＋本文の読み込み最大4回＋要約を書く1回）
  - `summarizeAgent.stream()` に `prepareStep` を渡し、上限に達した後と最後のステップでは `{ toolChoice: 'none' }` を返してツールを使えなくする。判定は純粋関数に置き、ツールと同じ `pageReadBudget` を見る
  - 正常終了の判定（`finishReason` と最後のステップの本文の有無）は純粋関数に置き、ハンドラはそれを呼ぶだけにする
  - `post-message.ts` と同型のUIメッセージストリーム（`createUIMessageStream`/`toAISdkStream`/`pipeUIMessageStreamToResponse`）で応答を返し、ストリームが正常終了した時点でのみタスク2のCounterをインクリメントする
  - モデル呼び出し失敗・ストリーム構築失敗時は、プロバイダ由来の一行メッセージのみを含む500を返し、スタックトレースやレスポンス本体を転送しないこと、かつこの失敗パスではタスク2のCounterをインクリメントしないことを統合テストで確認できる
  - ページ本文の取得が `limitedGetPageContentTool` 経由のツール呼び出しループのみで行われ、ルート層に本文の事前取得・直接DB参照が存在しないことをコードレビュー観点として明記する（`findByIdAndViewer` はメタデータと権限ゲートのみで、本文は読まない）
  - **統合テストのLLMモック**: `~/features/mastra/server/services/mastra-modules` を `vi.mock` し `{ mastra: { getAgent } }` を返す。偽Agentの `stream()` が `options.requestContext` を捕捉した上で**実物の `limitedGetPageContentTool.execute()` を実際に呼び**、`limit_exceeded` でループを抜ける。実物のツールは**バレル経由ではなく直接ファイルから**インポートする（バレル経由では `@mastra/core/agent` が引き込まれvitest下でロードできない）。認証ミドルウェアはデフォルトエクスポートを含めてモックし `req.user` を注入する。`Crowi` は `mock<Crowi>()` を使い型アサーションを避ける
  - 権限のあるページに対するリクエストが、スレッドを作らずにストリーム応答を返すことを統合テストで確認できる
  - 上限を超えるページを読んだ後、ルートが渡した `prepareStep` が以後のステップでツールを使えなくすることを統合テストで確認できる
  - **連続する2リクエストで捕捉した `requestContext` が別インスタンスであり、2回目の `pageReadBudget.used` が0から始まること（バジェット独立性）**を統合テストで確認できる
  - **応答に含まれる `capturedAt` が有効なISO Date Stringであり、リクエスト時刻の近傍であること**を統合テストで確認できる
  - _Requirements: 1.1, 1.2, 2.2, 4.1, 4.2, 7.2_
  - _Depends: 1.3, 1.4, 2_

- [x] 3.3 要約ルートがExpressに登録され、AI未設定時は既存ガードで利用不可になる
  - `routes/index.ts` の遅延ロードパターンに沿って `POST /_api/v3/mastra/summary` を追加登録する（既存の `router.use(aiReadyGuard)` の適用範囲内）
  - `generateAddActivityMiddleware()`（既存、`apps/app/src/server/middlewares/add-activity.ts`）を、認可ミドルウェアの後・バリデータの前に挟む
  - AI未設定・無効時に本ルートが501を返すことを統合テストで確認できる（既存の `aiReadyGuard` の回帰確認）
  - _Requirements: 5.1_

- [x] 3.4 要約の生成イベントがAudit Logに記録される
  - `apps/app/src/interfaces/activity.ts` に `ACTION_PAGE_AI_SUMMARIZE = 'PAGE_AI_SUMMARIZE'` を追加し、`SupportedAction` と `LargeActionGroup` に登録する（既存の `ACTION_ADMIN_AI_SETTING_UPDATE` 追加時と同じ形。カテゴリ分類は `PAGE_` プレフィックスにより既存の正規表現判定で自動的に `PageActions` に含まれるため、新規カテゴリの追加は不要）
  - 要約ハンドラ（タスク3.2）で、ストリームが正常終了した時点（レスポンス送信前）に `crowi.events.activity.emit('update', res.locals.activity._id, { action: SupportedAction.ACTION_PAGE_AI_SUMMARIZE, targetModel: SupportedTargetModel.MODEL_PAGE, target: page, contributor: req.user })` を呼ぶ（既存の `create-page.ts` と同じ呼び出し形）。エラー終了時は呼ばない
  - `apps/app/public/static/locales/{en_US,fr_FR,ja_JP,ko_KR,zh_CN}/admin.json` に `audit_log_action.PAGE_AI_SUMMARIZE` の表示ラベルを5ロケール分追加する（`/admin/audit-log` での表示用）
  - **永続化ルート（`ai-summary-persistence.ts`）にはこの `emit` を追加しない**（対象は生成アクションのみ）
  - `ACTION_PAGE_AI_SUMMARIZE` が `SupportedAction` と `AllLargeGroupActions` の両方に含まれることをユニットテストで確認できる（既存の `activity.spec.ts` のパターンに追加）
  - ストリームが正常終了したとき `emit` が上記の引数で1回呼ばれ、エラー終了時は呼ばれないことを統合テストで確認できる（`mock<Crowi>({ events: { activity: { emit } } })` を用い、既存の `put-ai-settings.spec.ts` と同じ検証パターン）
  - _Requirements: 18.1, 18.2, 18.3_
  - _Depends: 3.2, 3.3_

- [x] 4. Integration & Validation（生成側）
- [x] 4.1 権限のないページ／存在しないページへの要約要求が、ルート層で短絡し存在を明らかにしない
  - **権限のないページ・存在しないページの両方に対して要約を要求し、ルート層の `Page.findByIdAndViewer` が `null` を返した時点で 403（または404、実装で統一した側）で短絡することを統合テストで確認できる**
  - **ストリームが開始されないことを確認できる**（偽Agentの `stream()` モックが呼ばれていないこと、およびレスポンスがUIメッセージストリーム形式でないこと）
  - **2ケースで同一のステータスコード・同一の応答本文になり、ページの存在有無が判別できないことを確認できる**
  - 2ケースの比較は本物のMongoDBを使う `summarize-message.integ.ts` で行い、権限のないページには本物の grant（`GRANT_OWNER`）を設定する。`pageId` と `pagePath` の両方の指定で確認し、同じページを持ち主が要約すると200になることを対照として確認できる
  - ツール呼び出しループは権限のあるページに対してのみ到達するため、`getPageContentTool` の `not_found_or_forbidden` がストリーム内で返るのは、ゲート通過後にページが削除・権限変更された競合（TOCTOU）ケースに限られる。この二重防護は削除せず維持することをコードレビュー観点として明記する
  - _Requirements: 4.1, 4.2_
  - _Depends: 3.3_

- [x] 4.3 長いページで読み取り量の上限に到達すると、打ち切りと部分要約である旨が明示される
  - 60,000文字を超える長いページのフィクスチャで、`pageReadBudget.used` がちょうど上限で止まり、その後の呼び出しで `limitedGetPageContentTool` が `limit_exceeded` を返すことを確認できる
  - 長いページの要約では message-metadata に `partialCoverage: true` が届き、全文を読み終えた短いページの要約では届かないことを確認できる
  - `limitedGetPageContentTool` が本文を返したときだけ `pageReadBudget.lastBodyHasMore` を更新し、`isPartialCoverage` がページがちょうど上限で終わった場合を部分的な要約としないことをユニットテストで確認できる
  - リード文1文＋主要ポイント3〜5個の箇条書き形式は、要約エージェントの指示文に含まれることを `instructions.spec.ts` で確認する（LLMの指示追従性そのものは検証対象としない）
  - `partialCoverage` をクライアントで表示することは、タスク8.2で確認する
  - _Requirements: 2.1, 2.2, 3.1_
  - _Depends: 3.3_

- [x] 4.4 同一ページへの同時要約リクエストが互いを破壊せず安全に処理される
  - 同一ページへの1件目の要約リクエストを最初のツール呼び出し（見出しの一覧の取得）で止め、その間に2件目を最後まで処理してから1件目を再開させる。2件がそれぞれ独立して正常に処理され、状態の破壊や競合エラーが起きないことを統合テストで確認できる
  - **2件のリクエストで捕捉した `RequestContext` および `pageReadBudget` がそれぞれ新規インスタンスであり、一方の読み取りが他方の `used` を消費していないことを確認できる**（バジェット独立性。2件目が上限まで読んでも、止まっている1件目の `used` は0のまま）
  - 偽Agentの `stream()` が2件の呼び出しでそれぞれ別の `requestContext` を受け取ることを、モックで捕捉した値の同一性比較で確認できる
  - 要約は状態を書き換えないため、サーバ側の新規ロック機構は追加しない設計であることを踏まえたテストとする
  - 重複生成の抑止（送信中の再送信を防ぐUX）は、要約トリガーUIコンポーネント（タスク8、`isGenerating`フラグ）側の実装に依存することをテストの説明に明記する
  - _Requirements: 1.5_
  - _Depends: 3.3_

- [ ] 5. PageAiSummaryField: Pageスキーマが要約を保持できる
  - `apps/app/src/server/models/page.ts` に `summary: { body: String, sourceRevisionId: ObjectId, capturedAt: Date }`（デフォルト `null`）を追加する
  - **`apps/app/prisma/schema.prisma` の `model pages` に `summary` フィールドを追加し、Prismaの型生成（出力先 `src/generated/prisma`）が成功することを確認できる**。`Page` モデルはMongooseからPrismaへの移行途上（`.claude/rules/model.md`）であり、Mongoose側だけを更新すると型不整合が後から表面化するため両方を同時に更新する。埋め込みオブジェクトの表現は同スキーマ内の既存の埋め込みフィールド（`grantedGroups` が `Json?`）と同じ扱いに揃える
  - `packages/core/src/interfaces/page.ts` の `IPage` に同じ形の型を追加する
  - **`npx changeset` で Changeset を作成する**（`@growi/core` は公開パッケージであり `.claude/rules/project-structure.md` により必須）
  - 既存のPageモデルのユニットテストが引き続き通ることを確認できる
  - _Requirements: 7.1, 7.2, 7.4, 8.1, 9.2_
  - _Boundary: PageAiSummaryField_

- [ ] 6. AiSummaryPersistenceRoute: 要約の保存ができる（削除・非表示はサーバAPIを持たず、タスク7でクライアントローカルに実現する）
- [ ] 6.1 要約保存リクエストの妥当性が検証される
  - `body` の長さ上限、`sourceRevisionId` のObjectId形式を検証するバリデータを実装する
  - **`capturedAt` が有効なISO 8601 Date Stringとしてパース可能であること（`Date` に変換して `Invalid Date` にならないこと）を検証する**。パース不能な文字列・数値・オブジェクト等は400で拒否する。値そのものが「本当に生成時刻か」は検証しない（改変された場合の影響は表示文言の日時が不正確になることに限られ、権限やデータ整合性には影響しない）。**タスク3.2で返された`capturedAt`の形式（ISO Date String）とここでの検証形式の対応を確認できる**
  - 上限超過・ObjectId形式不正・**`capturedAt` パース不能**のそれぞれで400相当で拒否され、正常値は通過することをユニットテストで確認できる
  - _Requirements: 7.1, 7.2_

- [ ] 6.2 要約が保存され、既存の永続化要約を置き換えられる
  - `Page.findByIdAndViewer` で権限確認後、クライアントから受け取った `summary.body`・`summary.sourceRevisionId`・`summary.capturedAt` をそのまま保存する（サーバ側でrevisionや日時を導出し直さない）
  - 既に永続化済みの要約がある場合は新しい内容で置き換わることを統合テストで確認できる
  - 権限のないページ・存在しないページへの保存要求が `not_found_or_forbidden` を返すことを確認できる
  - _Requirements: 7.1, 7.2, 7.4_
  - _Depends: 5, 6.1_

- [ ] 6.3 保存ルートが書き込み権限とレート制限で保護される
  - ハンドラファクトリに以下を順に適用する: `accessTokenParser([SCOPE.WRITE.FEATURES.PAGE])` → `loginRequiredStrictly` → `excludeReadOnlyUser` → バリデータ（タスク6.1）＋ `apiV3FormValidator` → 本体ハンドラ
  - `loginRequiredStrictly` は export された名前ではなく、`import loginRequiredFactory from '~/server/middlewares/login-required';` のデフォルトエクスポートから `loginRequiredFactory(crowi)` でハンドラファクトリ内にローカル生成する（第2引数 `isGuestAllowed` の既定値 `false` が「strictly」の意味）
  - `excludeReadOnlyUser` は `~/server/middlewares/exclude-read-only-user` の named export をそのまま使う
  - `findByIdAndViewer` は**閲覧**権限しか判定しないため、これらのミドルウェアの代替にはならないことをコードレビュー観点として明記する
  - **レート制限を `apps/app/src/features/rate-limiter/config/index.ts` の `defaultConfigWithRegExp` にエントリ追加で実装する**（`pageId` を含む動的パスのため完全一致マップ `defaultConfig` ではなく正規表現マップを使う。`/_api/v3/page/[^/]+/ai-summary`、`POST`、`MAX_REQUESTS_TIER_1`、`usersPerIpProspection: 20`。倍率の根拠は research.md 7.10）。GROWIのレート制限は `app.use(rateLimiterFactory())` として全体に1回適用される方式であり、ルートにミドルウェアを差し込む実装にはしない。独自の数値をハードコードせず既存のティア定数を使う
  - **統合テスト**: 未ログイン（ゲスト）からの保存が拒否されること、読み取り専用ユーザーからの保存が403で拒否されること、いずれの場合も `Page.summary` が書き込まれていないことを確認できる
  - **統合テスト（レート制限）**: 設定した上限を超える回数の保存リクエストを短時間に送ると、上限超過分が **429** を返し、上限内のリクエストは正常に処理されることを確認できる
  - _Requirements: 7.1_
  - _Depends: 6.2_

- [ ] 6.4 要約を残さない選択が永続化を発生させない（要件7.3）
  - **`POST /_api/v3/mastra/summary` が正常に完了しても、続けて `POST /_api/v3/page/{pageId}/ai-summary` を呼ばなかった場合、対象ページの `summary` が `null` のまま（＝書き込まれていない）であることをDBの状態で統合テストで確認できる**。「留める」ボタンを押さない限り永続化されないことを保証する
  - 要約の生成自体が永続化の副作用を一切持たないこと（生成ルートが `Page` への書き込みを行わないこと）をコードレビュー観点として明記する
  - _Requirements: 7.3_
  - _Depends: 5, 6.2_

- [ ] 7. PersistedSummaryView: ページ表示時に永続化要約が共有表示される
- [ ] 7.1 永続化された要約が本文の外側にMarkdownとして表示される
  - `PageView.tsx` の既存のページ取得結果から `summary` を受け取り、存在する場合のみ本文の外側に描画する
  - **`summary.body` をMarkdownとして描画する**。リード文＋箇条書き形式（要件3.1）を正しく表現するため。`apps/app/src/components/PageView/RevisionRenderer.tsx`（`rendererOptions` と `markdown: string` を受け取る既存コンポーネント）を再利用する。`PageContentRenderer` は `pagePath` を前提とするため、revision本文でない任意のMarkdown文字列には `RevisionRenderer` を直接使う（既存の先例: `PageComment/Comment.tsx`、`PageEditor/Preview.tsx`、`Sidebar/Custom/CustomSidebarSubstance.tsx`）
  - `rendererOptions` は `~/stores/renderer.tsx` の `generateSimpleViewOptions` 系フックから取得する。オプションを自前で組み立てない
  - **サニタイズは既存パイプに委譲する**。上記オプションの `rehypePlugins` には `rehype-sanitize` が `[sanitize, getCommonSanitizeOption(config)]` として既に含まれている。本コンポーネント側で独自のHTMLエスケープ・サニタイズ処理を追加実装しない。既存パイプの `verifySanitizePlugin` / `hasSanitizePlugin` ガードを回避する実装（ガードを外す・独自オプションを作る）は禁止する
  - マウント時に `localStorage` の **`growi.summary.hidden.{userId}.{pageId}`** を読み、非表示フラグが立っている場合は描画しない
  - **`userId` は `useCurrentUser()`（`~/states/global/global`、`IUserHasId | undefined` を直接返すJotaiフック）から `currentUser?._id` として取得し、キーに含める**。`undefined`（未ログイン・取得前）の場合は非表示フラグの読み書きを行わず常に表示する。**このため、ブラウザ×ユーザー単位で非表示状態が独立され、共用端末での他ユーザーへの波及が防がれる**（要件9.3）
  - 見出し「AI要約」を含む表示文言を、既存の `react-i18next` パターンに沿って5ロケール分の翻訳キーとして追加する
  - **コンポーネントテスト**: 箇条書きを含む `body` が `<ul>`/`<li>` としてDOMに現れること（Markdownとして描画されている観察可能な帰結）、および `body` にスクリプトタグや危険な属性を含めた場合に描画結果からそれらが除去されること（既存sanitizerが適用されていること）を確認できる
  - **コンポーネントテスト**: `useCurrentUser()` をモックして異なる `userId` を返させたとき、一方のユーザーで非表示にしても他方のユーザーでは表示されること（キーに `userId` が含まれる帰結）。`useCurrentUser()` が `undefined` を返す場合は非表示機能が働かず常に表示されること
  - 権限のない閲覧者には `summary` を含むページデータ自体が返らないため、表示もされないことを確認できる
  - _Requirements: 8.1, 8.2, 8.3_
  - _Depends: 5_

- [ ] 7.2 永続化された要約の鮮度が控えめに示される
  - `summary.sourceRevisionId` と `page.revision._id` をクライアント側で比較し、不一致時に控えめな鮮度ヒント（背景色を変えない、`summary.capturedAt` を使ったタイムスタンプ表現の文言）を表示する
  - revision IDそのものはUIに出さない
  - 追加のAPI呼び出しが発生しないことをコードレビュー観点として明記する
  - 一致/不一致それぞれの表示をコンポーネントテストで確認できる
  - _Requirements: 9.1, 9.2_
  - _Depends: 7.1_

- [ ] 7.3 閲覧者ごとに要約をローカルで非表示にできる
  - 削除ボタンのクリックで `localStorage` の **`growi.summary.hidden.{userId}.{pageId}`** に非表示フラグを書き込む（サーバへのリクエストは発生しない）
  - `localStorage` の read 失敗時はフラグなしとして常に表示し、write 失敗時は画面上の非表示化のみ反映する（次回訪問時に復活しうることを容認する）
  - 非表示化後、表示から要約が消えること、ページ再訪問（再マウント）でも非表示のままであることをコンポーネントテストで確認できる（`localStorage` はテスト用にモックする）
  - `summary`（Page本体の永続データ）自体は変更されないことをコードレビュー観点として明記する
  - 再表示するUIを持たないことを確認できる
  - _Requirements: 9.3, 9.4_
  - _Depends: 7.1_

- [ ] 8. AiSummarizeQuickMenuItem: AiSidebarのクイックメニューから要約生成を開始できる
- [ ] 8.1 要約トリガーボタンが適切に表示・非表示される
  - `AiSidebarContent`にクイックメニュー構造を新規に用意し、「このページを要約」ボタンを追加する（既存の「新規チャット」ボタン以外に複数項目を並べる構造はまだ無いため、メニュー構造自体の新規実装を含む）
  - 表示条件: `useAtomValue(aiEnabledAtom)（~/states/server-configurations、既存）=== true` AND `useCurrentPageId() !== undefined`
  - AI設定が無効・未設定時は非表示（エラーメッセージは表示しない）
  - 現在ページを開いていない場合は非表示
  - 可視性・不可視性の切り替えをコンポーネントテストで確認できる
  - _Requirements: 10.1, 10.2, 10.3_

- [ ] 8.2 ボタンクリックで要約生成を開始し、中途で二重送信を防ぐ
  - クリック直後にボタンを無効化し、ローディング状態に切り替える（`isGenerating` フラグ）
  - `POST /_api/v3/mastra/summary` をcurrentPageIdを指定して呼び出す
  - ストリーム応答から `sourceRevisionId`, `capturedAt` を解析する
  - 新規チャット画面をChatSidebarで開き、要約のストリームを表示する。要約の画面ではメッセージの入力欄を出さない
  - 生成完了時：ローディング表示を終了し、ボタンを再度有効化する。結果の要約メッセージは既存のチャット描画に任せる
  - 生成がエラーで終了時：エラー通知を表示し、ボタンを再度有効化する
  - クリック直後から生成完了まで、再クリックは受け付けない（`isGenerating` フラグで防止）
  - 要約のメッセージの metadata に `partialCoverage: true` があれば、ページの一部だけを読んだ要約である旨を決まった文言で表示する（既存の `IncompleteResponseNotice` と同じ形の注意書き）
  - ボタンの無効化・有効化状態と、要約の画面に入力欄が出ないことをコンポーネントテストで確認できる
  - `partialCoverage: true` の要約では注意書きが表示され、フラグのない要約では表示されないことをコンポーネントテストで確認できる
  - _Requirements: 2.2, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6_

- [ ] 8.3 トークン消費が明示される
  - ボタンテキスト・ツールチップ・説明文で「AIトークンを消費します」旨を明示する
  - 表現は主張を強くしすぎない見た目にする（警告ではなく、事実の低姿勢な提示）
  - テキスト内容をコンポーネントテストで確認できる
  - _Requirements: 12.1, 12.2_

- [ ] 9. AiSummarizePersistenceButtons: 生成された要約について「残す / 閉じる」を選択できる
- [ ] 9.1 保存ボタンUIが表示される
  - アシスタントメッセージの下に「残す」「閉じる」ボタンを表示する
  - 既存のChatMessageのレイアウト下に自然に配置される
  - ボタンラベルは`ai_summarize.persistence.save_button` / `ai_summarize.persistence.close_button`翻訳キーを使用
  - UIが正しく描画されることをコンポーネントテストで確認できる
  - _Requirements: 13.1, 13.2_

- [ ] 9.2 要約の保存操作が実行される
  - 「残す」ボタンをクリック後、`POST /_api/v3/page/{pageId}/ai-summary` を呼び出す
  - リクエストボディに: `body` (チャットメッセージテキスト), `sourceRevisionId` (タスク8.2で受け取った値), `capturedAt` (タスク8.2で受け取った値)を含める
  - クリック直後にボタンを無効化し、ローディング表示に切り替える
  - 保存が正常終了時：ボタンを非表示にし、保存完了を簡潔に通知する（トーストメッセージ）
  - 保存がエラーで終了時：エラー通知を表示し、ボタンを再度有効化する
  - APIの成功・失敗・ローディング状態遷移をコンポーネントテストで確認できる
  - _Requirements: 14.1, 14.2, 14.3, 14.4_

- [ ] 9.3 既存要約の置き換え前に確認を取る
  - ページに既に永続化された要約が存在し、新しい「残す」操作が行われる場合、確認ダイアログを表示する
  - ダイアログテキスト：「既存の要約を新しい内容で置き換えますか？」
  - ユーザーが確認を取り消した場合：APIを呼び出さない
  - ユーザーが確認を進めた場合：タスク9.2の保存操作を続行する
  - 確認ダイアログの表示・キャンセル・進行をコンポーネントテストで確認できる
  - _Requirements: 15.1, 15.2, 15.3, 15.4_

- [ ] 9.4 削除（非表示）導線がクライアント側で完結する
  - 永続化された要約がページに表示されている場合、要約エリア内に「非表示にする」ボタン（またはメニュー）を表示する
  - クリック時、`localStorage` の `growi.summary.hidden.{userId}.{pageId}` に非表示フラグを書き込む（サーバへの呼び出しなし）
  - 「非表示にする」を選択後、以後当該ブラウザ・当該ユーザーでは表示されない
  - 再表示機能は設けない（必要な場合は要約を再生成し、改めて残すことを選択）
  - UIボタン、localStorage書き込み、表示の消失をコンポーネント・統合テストで確認できる
  - _Requirements: 15.5, 15.6_

- [ ] 10. PersistedSummaryView UI統合: 永続化要約がページに統合表示される
- [ ] 10.1 永続化要約の表示UI全体がMarkdownで描画される
  - タスク7.1のMarkdown描画が正しく、箇条書きが`<ul>`/`<li>`として見えることをテストで確認
  - タスク7.2の鮮度ヒント文言が「ページが更新されました」と表示されることを確認
  - タスク7.3の削除ボタンが表示され、クリック時に非表示になることを確認
  - _Requirements: 8.3, 9.1, 9.2, 9.3, 9.4_
  - _Depends: 7.1, 7.2, 7.3_

- [ ] 11. 多言語化: トリガー・保存・鮮度表示がサポート言語で表示される
- [ ] 11.1 翻訳キーが全ロケールで登録される
  - `apps/app/public/static/locales/{en_US, fr_FR, ja_JP, ko_KR, zh_CN}/translation.json` に以下を追加:
    - `ai_sidebar.summarize_page`: "このページを要約" (ja_JP例)
    - `ai_sidebar.summarize_tooltip`: "AIでこのページを要約します（トークンを消費します）"
    - `ai_summarize.persistence.save_button`: "残す"
    - `ai_summarize.persistence.close_button`: "閉じる"
    - `ai_summarize.persistence.hide_button`: "非表示にする"
    - `ai_summarize.persistence.confirm_title`: "要約を上書きしますか？"
    - `ai_summarize.persistence.saved`: "要約を保存しました"
    - `ai_summarize.persistence.hidden`: "非表示にしました"
    - `ai_summarize.freshness.updated`: "ページが更新されました"
    - `ai_summarize.partial_coverage`: "ページの一部だけを読んだ要約です"
    - `ai_summarize.error.network`, `ai_summarize.error.server`など
  - 既存のi18n体系（react-i18next等）に従い、対応ロケールで表示されることを統合テストで確認できる
  - _Requirements: 16.1, 16.2_

- [ ] 12. UI層エラーハンドリング: ユーザーは原因がわかる通知を受ける
- [ ] 12.1 エラーメッセージが技術詳細を含まず、簡潔である
  - ネットワークエラー・サーバエラー・レート制限等のエラー時、ユーザー向けの簡潔なメッセージを通知する（トーストメッセージ）
  - 技術的詳細（スタックトレース等）は含めない
  - 既存のエラー表示パターン（`ui/base/NotificationManager`等）に合わせる
  - エラー通知の表示をコンポーネントテストで確認できる
  - _Requirements: 17.1, 17.2_

- [ ] 13. E2E Integration Test: ページ表示 → 要約生成 → 保存の完全フロー
- [ ] 13.1 ページ表示から保存完了まで、全UIコンポーネントが協調して動作する
  - ページ表示 → ボタンクリック → ストリーム応答 → メッセージ表示 → 「残す」クリック → 永続化 → ページ再読み込み → 永続化要約表示、の全フロー
  - マルチユーザーシナリオ：一方のユーザーが要約を非表示に → 別ユーザーは表示されたまま
  - 既存要約がある場合の置き換え確認ダイアログ動作
  - 多言語表示確認（複数ロケール選択時の正しい表示）
  - 権限なしユーザーが永続化要約を見ない
  - テストの全シナリオが通過することを確認できる
  - _Requirements: 1, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17_
  - _Depends: 8, 9, 10, 11, 12_

## Deferred Requirements

- **1.5**（重複・競合する生成を新たに開始しない）: タスク4.4の `_Requirements: 1.5_` は、この要件のうち「同時リクエストが状態を破壊しない・安全に処理される」という安全性の部分のみをカバーする。「送信中は新たな生成を開始させない」というUXレベルの防止そのものは、タスク8.2（`isGenerating`フラグ）で確認される。
- **5.1**（AI未設定時の利用不可）: タスク3.3がサーバ側の利用不可化（501）をカバーする。「AI未設定・無効時にトリガー導線自体を出さない」というクライアント側の表現は、タスク8.1で確認される。

## Task Numbering Note

要件7.3（未選択時は永続化しない）に対応するタスクは、永続化ルートの責務であるためタスク**6.4**として配置している（既存のタスク7.3は要件9.3/9.4のローカル非表示であり、別物）。

## Implementation Notes

- ~~タスク1.2完了時点で、instructions.ts の「アウトラインだけで打ち切らず先頭から順に読み進める」（design.md a-2/a-3、`read forward from the start of the page` 文言・2箇所のアンチショートカット文）はユニットテストで文言拘束されていない（残存指摘、非ブロッキング）。~~ **解消済み**: `instructions.spec.ts` に2文それぞれを対象とする `toMatch` アサーションを追加し、mutation-check（各文を個別に削除してREDになることを確認→revert）で検証済み。
- タスク2で判明した落とし穴: 「モジュールをimportするだけではトップレベルの副作用（`getMeter()`呼び出し等）が起きないこと」を検証するテストは、対象モジュールをspecファイル先頭で静的importしていると`beforeEach`の`vi.clearAllMocks()`より前にその副作用が発生し、モック呼び出し履歴が消えて常にパスしてしまう（リグレッションを検知できない）。`vi.resetModules()` + モックの`mockClear()` + `await import(...)`によるテスト内での動的再importで検証する必要がある。以降のタスクで同種の「トップレベルで生成しない」不変条件をテストする際はこのパターンを使う。
- タスク3.1で判明した落とし穴: express-validator v6 の `.optional()` はチェーン内の位置に関係なくそのチェーン全体をスキップする。「いずれか一方が必須」のような横断チェックは `.optional()` を持たない別チェーンに置く必要がある。また標準バリデータは配列を要素ごとに検証するため、`isMongoId()` 等の前に `isString()` を置かないと配列入力がすり抜ける。
- タスク3.2への引き継ぎ: バリデータは `{ pageId: 有効値, pagePath: '' }` を通過させる。ハンドラ側で `pageId`/`pagePath` 両方存在時の優先順位を決め、空の `pagePath` を参照先として使わないこと。
