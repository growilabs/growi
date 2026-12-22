# Research & Design Decisions: page-path-truncation

---
**Purpose**: Capture discovery findings, architectural investigations, and rationale that inform the technical design.
---

## Summary
- **Feature**: `page-path-truncation`
- **Discovery Scope**: Extension (existing system) — light discovery
- **Key Findings**:
  - The two "Research Needed" bridging problems identified during gap analysis (backward `LinkedPagePath` vs. forward `formatTruncatedPagePath` array; highlight-segment-boundary assumption) both resolve cleanly because the folded ancestors are always one contiguous range shown as a single ellipsis, and the ancestors after it match the tail of the original list. `buildAncestorPathNodes` maps the ancestors before the ellipsis by counting from the head and those after it by counting from the tail, so no index-matching by text is needed.
  - The existing `PageListItemL` row already separates the ancestor breadcrumb (row 1, via `PagePathHierarchicalLink`) from the page name (row 2, a separate `<Clamp>`-wrapped H5 link). The new truncation behavior is scoped to row 1 only; row 2 is unaffected in structure, but its `DevidedPagePath` split point shifts when `evalDatePath` is unified (Requirement 7), which changes its displayed text for date-suffixed paths — this is the accepted, in-scope side effect Requirement 7.2 names.
  - `PageList.tsx` and `IdenticalPathPage.tsx` pass no path-truncation-related props to `PageListItemL` today, so a new prop defaulting to the current behavior leaves both untouched (confirmed by reading both call sites).

## Research Log

### Extension Point Analysis: where does the new behavior plug in?
- **Context**: Requirement 8 requires the change to be opt-in so only `/_search` is affected.
- **Sources Consulted**: `apps/app/src/client/components/PageList/PageListItemL.tsx`, `PageList.tsx`, `apps/app/src/client/components/IdenticalPathPage.tsx`, `apps/app/src/features/search/client/components/SearchPage/SearchResultList.tsx`.
- **Findings**: `PageListItemL` is the sole renderer of the ancestor breadcrumb (via `PagePathHierarchicalLink`, fed `pageData.path`'s "former" segment) across all three consumers. Only `SearchResultList.tsx` is exclusive to `/_search`.
- **Implications**: A new boolean prop on `PageListItemL`, read only by `SearchResultList.tsx`, is the minimal opt-in seam. `PagePathHierarchicalLink.tsx` itself stays untouched — the new component lives beside it, not inside it.

### Bridging backward `LinkedPagePath` with forward truncation output
- **Context**: Gap analysis Research-Needed item 1 — `LinkedPagePath.parent` walks leaf→root; `formatTruncatedPagePath`'s `parts` array is root→leaf.
- **Findings**: `formatTruncatedPagePath`'s truncation decision has exactly two shapes:
  1. units ≤ 3 → every ancestor segment appears, in root→leaf order.
  2. units ≥ 4 → exactly `ancestors[0]` (first), an ellipsis, `ancestors[length-1]` (parent), then the page name.
  There is never a partial/sliding-window case. This means the surviving ancestor *positions* are always either "all of them" or "the first and the last" — no text-based matching against the ancestors array is required.
- **Implications**: A small pure helper can flatten a `LinkedPagePath` chain into a root→leaf array once (`toRootFirstChain`), and the renderer picks index `0` and index `length - 1` directly for the truncated case, or the whole array for the untruncated case. This removes the need for any generic index-mapping abstraction.

### Highlight-segment-boundary assumption
- **Context**: Gap analysis Research-Needed item 2 — does `highlightedPath`'s `<em>` markup ever change where `/` segment boundaries fall relative to the plain path?
- **Findings**: `DevidedPagePath`'s `PATTERN_DEFAULT` regex already special-cases a `/` immediately following `</em>` so it is not misread as a segment boundary (`PagePathHierarchicalLink` already depends on this for its own dual-tree walk). Elasticsearch highlighting wraps only matched substrings *within* a path segment (segment text never contains a literal `/`), so segment count parity between the plain and highlighted chains holds for all realistic inputs.
- **Correction (PR #11743 review)**: The Findings above do not hold for the date-bundling regex (`evalDatePath`), which can match the `/` of `</em>` (e.g. `/<em>daily</em>/2024/01/02`) and shift the split. Highlights are therefore matched to plain-path segments by text instead (design.md), and the Implications below are superseded.
- **Implications**: Build the plain and highlighted `LinkedPagePath` chains in parallel (mirroring `PagePathHierarchicalLink`'s existing dual-tree pattern) and zip them by index. As a defensive fallback (not expected to trigger in practice, but cheap to guard), if the two chains ever differ in length, fall back to rendering the plain (non-highlighted) text for that ancestor rather than risking a misaligned zip or a crash.
- **Correction (review of the truncation-unification revision, 2026-11-12)**: Walking one `LinkedPagePath` chain (the implications above and the Design Decision below) is no longer used. `LinkedPagePath` does not split on `</`, so a plain path like `/a</b/c` produced fewer chain nodes than `/`-separated segments and crashed the list. Each ancestor is now built from its own path prefix (`buildAncestorSegments`); the href is `encodeURI` of the ancestor's own prefix, so `LinkedPagePath` is no longer involved.

### Row 1 vs Row 2 の scope (ancestor breadcrumb vs. page name)
- **Context**: Requirement 1's acceptance criteria describe the truncated format as "first + ellipsis + parent + page name" — the Project Description's scope list (item 2), however, only asks for a new component that keeps ancestor-segment links, maps highlight markup for surviving ancestor segments, and adds a hover tooltip. It does not ask to change how the page name itself is rendered.
- **Findings**: `PageListItemL` already renders the page name in a structurally separate row (own `<Clamp lines={1}>` + H5 link, next to `UserPicture` and `PageListMeta`), which already guarantees single-line, non-overflowing page-name display. Folding the page name into row 1's markup would duplicate it visually and would require rebuilding the existing title row, which is out of the stated scope (Non-Goals: "検索クエリ挙動・データ取得ロジックの変更は対象外" plus the explicit two-bullet scope for the new component).
- **Selected Approach**: The unit-counting algorithm (ancestors + page name) from `formatTruncatedPagePath` is reused as-is to decide *whether/how much* to collapse the ancestor row, but the page-name segment it returns is dropped before rendering row 1. The hover tooltip (Requirement 4) still exposes the complete path *including* the page name via `fullPath`, so the full hierarchy remains discoverable even though the page name is not duplicated into row 1's text.
- **Rationale**: Matches the Project Description's explicit two-bullet scope for the new component, avoids an unrequested redesign of the title row, and keeps Requirement 9 (non-destructive of unrelated row elements) easy to satisfy.
- **Trade-off**: Requirement 1's literal wording ("...ページ名の形式で表示") is satisfied at the level of the row *pair* (breadcrumb ends at parent, title row shows the page name immediately below) rather than within a single DOM node.
- **Confirmed during `/kiro-validate-design`**: Presented both options (2-row split vs. folding the page name into row 1, which would duplicate it against the existing title row and require restructuring row 2) to the user with a concrete before/after example. User selected the 2-row split (this decision) explicitly. No further action needed on this point.

### Root-icon duplication vs. extraction
- **Context**: `PagePathHierarchicalLink`'s root case (home icon / trash icon + link) must still render identically when a search result has zero ancestors, but the Project Description frames `PagePathHierarchicalLink` as an unmodified, pre-existing component.
- **Alternatives Considered**:
  1. Extract the root-icon JSX into a small shared sub-component imported by both `PagePathHierarchicalLink` and the new component.
  2. Duplicate the ~15-line root-icon JSX block into the new component.
- **Selected Approach**: Option 2 (duplicate).
- **Rationale**: The block is small, has no independent behavior to unit-test beyond what `PagePathHierarchicalLink`'s existing tests already cover, and avoids touching a component the spec explicitly treats as stable/unmodified. Per the Simplification lens, introducing a shared abstraction for two call sites of a ~15-line static block is not justified.
- **Follow-up (revised after PR #11743 review)**: The copy drifted (it lost the `/` after the icon). Replaced by rendering `PagePathHierarchicalLink` itself with the root node, which reuses it without modifying it.
- **Trade-off**: If the icon block changes in the future, both places need updating. Acceptable given its size and low change frequency (it hasn't changed across the `search-modal-path-truncation` effort).

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| A: Extend `PageListItemL` only | Branch inside `PageListItemL` between old/new rendering, no new component | Fewest new files | Adds a conditional to an already 380-line file; mixes concerns | Rejected: violates file cohesion guidance |
| B: New component only | New component, but no opt-in seam in `PageListItemL` | Clean separation | Every `PageListItemL` consumer would need its own call-site branching, duplicating the wiring 3x | Rejected: pushes the decision to the wrong layer |
| C: Hybrid (selected) | Opt-in prop on `PageListItemL` (Option A's seam) + dedicated new component for the ancestor row (Option B's separation) | Existing consumers (`PageList.tsx`, `IdenticalPathPage.tsx`) stay untouched; new logic is isolated and independently testable | One prop threading point to keep in sync | Matches gap-analysis recommendation |

## Design Decisions

### Decision: Track the "page path truncation" theme via `roadmap.md`, not a merged spec
- **Context**: `search-modal-path-truncation` (#141445, shipped), this spec (#188233/#188237), and at least one more future surface (`PagePathNav`/`PagePathHeader`/`PagePathNavSticky`, and possibly `RecentChangesSubstance`) all implement the same underlying truncation behavior. Reviewer feedback raised the concern that three-plus independent, uncoordinated specs for one theme is too fragmented, while also confirming that per-surface components should stay separate (different rendering needs).
- **Alternatives Considered**:
  1. Merge all surfaces into one spec (rejected earlier in this document — mixes independent responsibility boundaries, risks an oversized `design.md`, couples unrelated approval/task gates).
  2. Leave the specs fully independent with no cross-reference, relying on each new spec's author to rediscover the shared logic.
  3. Add a `roadmap.md` (matching the project's existing convention, e.g. `bulk-export-pdf-rendering/roadmap.md`, `search-filters/roadmap.md`) that names the phases, their dependency order, and the shared seams to watch, without merging their requirements/design/tasks lifecycles.
- **Selected Approach**: Option 3 — `roadmap.md` added to this spec's directory, phasing `search-modal-path-truncation` (done) → `page-path-truncation` (this spec) → `page-path-truncation-navigation` (future, working name, brief created just-in-time).
- **Rationale**: Matches actual project convention (not the possibly-stale `.kiro/steering/roadmap.md` location described in the `kiro-discovery` skill doc — this repo's real precedent keeps per-initiative roadmaps inside the current/anchor spec's own directory). Gives the theme a single place to look up phase status and shared-contract seams, without forcing unrelated approval gates together.
- **Trade-off**: The roadmap needs to be kept in sync manually (no tooling parses it automatically the way `/kiro-spec-batch` parses `.kiro/steering/roadmap.md`); acceptable since this is a 3-phase, human-paced initiative, not a batch-generated one.

### Decision: Relocate `formatTruncatedPagePath` without changing its contract
- **Context**: Requirement scope item 1 — move to a shared location, behavior unchanged.
- **Alternatives Considered**:
  1. Copy the function into a new shared module and keep the original as a re-export (compatibility shim).
  2. Move the file outright and update the single existing import site.
- **Selected Approach**: Option 2 — move `apps/app/src/features/search/client/utils/format-truncated-page-path.ts` (and its spec) to `apps/app/src/client/util/format-truncated-page-path.ts`, matching the existing flat `src/client/util/*.ts` + co-located `*.spec.ts` convention (e.g. `mongo-id.ts`). Update the one existing import in `SearchResultPagePath.tsx`.
- **Rationale**: There is exactly one existing consumer, so a compatibility shim would be pure indirection with no migration benefit (Simplification lens; also project guidance disfavors re-export shims for "removed" locations).
- **Trade-off**: None material — a single import line changes.

### Decision: New pure function to bridge truncation decision with linked/highlighted ancestor chains
- **Context**: The new ancestor-row component needs both *what to show* (from `formatTruncatedPagePath`) and *how to link/highlight it* (from `LinkedPagePath`).
- **Selected Approach**: A new pure function, `buildAncestorPathNodes(path, highlightedPath)`, internally calls `formatTruncatedPagePath(path)`, drops the trailing page-name part, builds the plain and highlighted `LinkedPagePath` chains via `toRootFirstChain`, and returns an ordered, React-agnostic list of `{ type: 'link', href, text, highlightedHtml? } | { type: 'ellipsis' }` plus `fullPath` and a `hasAncestors` flag (for the root-icon-only case). The rendering component only maps this list to JSX.
  - Superseded detail: see the 2026-11-12 correction under the highlight-boundary finding above.
- **Rationale**: Follows the Pure Function Extraction principle — the non-trivial bridging logic becomes independently unit-testable (root case, short path, truncated path, highlight mapping, mismatched-length fallback) without React Testing Library.
- **Trade-off**: One more file, justified by testability.
- **Follow-up (revised after user review)**: Placed in `client/util/` (not `features/search/`), not `features/search`-scoped, because the bridging problem it solves (truncation decision ⇔ `LinkedPagePath` backward chain) is not specific to search — the requirements' own Non-Goals name `PagePathNav`/`PagePathHeader`/`PagePathNavSticky`/`RecentChangesSubstance` as deferred future consumers of the exact same truncation-with-links need. `highlightedPath` is an optional parameter so a future highlight-less caller can use the same function unmodified. Only the call site (this spec's `SearchResultAncestorPath`) stays scoped to search results — no other consumer is wired up in this spec. See the new `page-path-truncation-navigation` roadmap entry in `roadmap.md`.

### Decision: Opt-in prop name and default
- **Context**: Requirement 8 — non-search consumers of `PageListItemL` must be unaffected by default.
- **Selected Approach**: Add `isPathTruncationEnabled?: boolean` to `PageListItemL`'s `Props`, defaulting to `false` when omitted. Only `SearchResultList.tsx` passes `true`. When `true`, `PageListItemL` also switches `evalDatePath` to `true` for the `DevidedPagePath` calls that back both the ancestor row and the existing page-name row (Requirement 7's unification applies to both, since they are two views over the same former/latter split).
- **Rationale**: A single flag keeps the two Requirement-7-driven behavior changes (breadcrumb truncation, date-bundled page name) consistently gated together, matching "opt-in wholesale for `/_search`" rather than introducing two independently-toggleable flags nothing in requirements asks for.
- **Follow-up (revised after PR #11743 review)**: The boolean became a render prop, `renderTruncatedAncestorPath`. The flag forced the shared `PageListItemL` to import `features/search`, inverting the dependency direction. The prop is still the single opt-in switch.

## Risks & Mitigations
- **Risk**: The row-1/row-2 scope reading (see Research Log) turns out not to match reviewer intent. — **Mitigation**: Called out explicitly in `design.md` boundary section for confirmation before/at `/kiro-validate-design`.
- **Risk**: CSS `flex-shrink` priorities tuned for the modal's compact row (`SearchResultPagePath.module.scss`) do not directly transfer to `PageListItemL`'s wider, differently-composed row (checkbox + icon + "last update" sibling). — **Mitigation**: New, independent `.module.scss` for the new component; verified visually against the `/_search` page during implementation, not assumed from the modal's CSS.
- **Risk**: Highlighted/plain `LinkedPagePath` chain length mismatch (extremely unlikely per the highlight-boundary research, but not provably impossible for all ES outputs). — **Mitigation**: `buildAncestorPathNodes` falls back to plain text for the **entire** ancestor path (not per-node) when the two chains' total lengths differ, since a length mismatch gives no reliable way to know which index caused the drift — a partial/per-node fallback would risk silently misaligning the remaining nodes. (Corrected during `/kiro-validate-design`: the initial research/design wording said "fall back for that node," which implied a per-node granularity that isn't actually safe.) **Superseded (PR #11743 review)**: each segment is now verified by text, so falling back only for the segments that fail the check no longer risks misalignment.
- **Risk**: 深いパスで描画し直しが React の同期更新の上限（連続 50 回）に達する。 — **Mitigation**: 収まる段階を倍々探索で探す（「収まる段階の探し方」）。最大段階 128 のテストと実画面で確認する。
- **Risk**: 2 番目と親の一つ上のどちらを長く残すかを入れ替えたくなる。 — **Mitigation**: 畳む位置の並びの入れ替えとテストの更新だけで対応できる形にしている（「畳む順序は位置の並び（データ）で表す」）。
- **Effort**: M (3–7 days) — unchanged from gap analysis; the bridging risk that drove this estimate is now resolved to a small, well-scoped pure function rather than an open design question.

## References
- `.kiro/specs/page-path-truncation/roadmap.md` — phased plan for the "page path truncation" theme across search modal / search results / future nav surfaces.
- `.kiro/specs/search-modal-path-truncation/design.md` — prior spec this one extends; source of `formatTruncatedPagePath` and its unit-counting algorithm.
- `packages/core/src/models/devided-page-path.ts` — `DevidedPagePath`, including the `evalDatePath` date-bundling rule and the `<em>`-aware segment regex.
- `apps/app/src/models/linked-page-path.ts` — `LinkedPagePath`, the backward-linked ancestor chain model reused (not modified) by the new component.

---

# Gap Analysis: 省略表記の統一（改訂 Requirement 1〜3、2026-11-12）

## 背景
- 階層数で静的に決める中間省略（`/…/`）と、幅に応じて CSS が各セグメントを文字単位で縮める切り詰め（`ga…`）の 2 つの仕組みが独立して動いていたため、検索モーダル・検索結果一覧の両方で省略表記が混在し、祖先セグメントが幅 0 まで縮んで区切り `/` だけが残る表示（`///page`、`//…//page`）も出ていた。これを、祖先をセグメント単位で省略記号へ畳む 1 種類に統一する（Requirement 3）。

## 分析サマリ
- 改訂要件の中心は「実際の表示幅に収まるかどうかで、祖先セグメントの畳み込み段階を決める」こと。現行コードは判断ロジック・描画ともに DOM 計測を一切行わない前提で作られており、ここが最大のギャップ。
- 判断ロジック（`formatTruncatedPagePath`）とハイライト・リンクの橋渡し（`buildAncestorPathNodes`）は、「省略記号は高々 1 個」という不変条件を持つ。改訂後の段階（`先頭/…/親` → `…/親` → `…`）もすべて省略記号 1 個に収まるため、この不変条件と対応付けの仕組みはそのまま使える。
- 共通 CSS（`_truncated-path-row.scss`）は祖先セグメントを `flex-shrink: 100` と `min-width: 0` で幅 0 まで縮める設計で、要件 3.4・3.5 と正面から矛盾する。祖先セグメントは縮めない形に変える必要がある。
- 計測には、既存依存の `usehooks-ts`（2.16.0）の `useResizeObserver` が使える。新しいライブラリは不要。
- `/_search` は 1 ページ最大 200 行あり、行ごとの計測コストと jsdom（レイアウトなし・ResizeObserver なし）でのテスト方法が設計上の主要論点。

## 1. 現状
| 資産 | 場所 | 改訂要件との関係 |
|---|---|---|
| `formatTruncatedPagePath` | `apps/app/src/client/util/format-truncated-page-path.ts` | 表示単位数だけで基本形を決める純粋関数。幅に応じた段階（要件 3.2）を表す入力・出力が無い |
| `buildAncestorPathNodes` | `apps/app/src/client/util/build-ancestor-path-nodes.ts` | 省略記号の前は先頭から、後ろは末尾から数えて元の階層に対応付ける。省略記号 1 個の形なら段階が変わっても成り立つ |
| `SearchResultPagePath` | `features/search/client/components/` | 検索モーダル用。ページ名を含む 1 行 |
| `SearchResultAncestorPath` | 同上 | `/_search` 用。祖先のみ（ページ名は別行）。リンク・ハイライト付き、`memo` 化済み |
| 共通 CSS | `_truncated-path-row.scss`、`truncated-path-row-classes.ts` | 祖先・ページ名とも `text-truncate` と `flex-shrink: 100; min-width: 0`。区切りと省略記号は縮めない |
| 計測ユーティリティ | `usehooks-ts` 2.16.0（`useResizeObserver`、`useIsomorphicLayoutEffect`） | `useIsomorphicLayoutEffect` は app 内で使用実績あり。`useResizeObserver` は未使用 |

## 2. 要件ごとのギャップ
| 要件 | 状態 | ギャップ |
|---|---|---|
| 1.1–1.3 基本形 | 実装済み | 変更なし |
| 2.1–2.2 短いパス | 実装済み | 基本形としては変更なし（畳むのは 3.2 の段階で行う） |
| 3.2 先頭側から段階的に畳む | Missing | 段階を表すデータ表現と、段階を選ぶ仕組みが無い |
| 3.3 連続する省略記号をまとめる | 実質充足 | 段階の作り方を「先頭側から連続して畳む」にすれば、省略記号は常に 1 個になる |
| 3.4 / 3.5 祖先を文字単位で切らない・`//` を出さない | Constraint | 共通 CSS が祖先を幅 0 まで縮める。祖先は縮めず、溢れは段階の切り替えで解消する形に変える |
| 3.6 ページ名のみ文字単位で切る | 部分的 | モーダルのページ名は既に `text-truncate`。祖先を縮めなくなった後も、ページ名だけが縮む構成を確認する必要がある |
| 3.7 幅の変化で判定し直す | Missing | リサイズの検知が無い |
| 3.8 幅を超えない | 部分的 | 段階の判定が終わる前（初回描画・リサイズ直後）にも溢れを見せない仕組みが必要 |
| 3.9 両画面で同じ規則 | 部分的 | 判断ロジックは共有済み。段階の選び方も共有する必要がある |
| 4.1 ツールチップ | 実装済み | 常に `title` を付けているので変更不要 |
| 5 / 6 リンク・ハイライト | 実装済み | 段階が変わっても、残った祖先は従来通りリンク・ハイライトを保つ（対応付けの仕組みで成立） |

## 3. 実装アプローチの選択肢

### 段階の表現
- **A-1: `formatTruncatedPagePath` に「畳む段階」の引数を足す** — 変更箇所は少ない。既存の呼び出し側は段階 0 として今の動きを保てる。
- **A-2: 基本形から最大まで畳んだ形までの「段階の一覧」を返す純粋関数を新しく作る** — 描画側は一覧から 1 つ選ぶだけになる。段階の生成と選択を分けてテストできる。

### 収まるかどうかの判定（Research Needed）
- **M-1: 描画してから溢れを確認し、1 段ずつ進める** — `useLayoutEffect` 内で `scrollWidth > clientWidth` を確認し、溢れていれば次の段階で描画し直す。描画前に確定するのでちらつきは出にくい。実装は単純だが、行ごとに最大で数回描画し直す。幅が広がったときは段階 0 からやり直す必要がある。
- **M-2: 各セグメントの自然な幅を一度測り、計算で段階を決める** — 描画し直しは 1 回で済む。ただし計測用の要素（非表示の複製など）が必要で、ハイライト HTML を含む描画を二重に持つことになる。
- どちらも、判定部分を「幅の数値を受け取って段階を返す純粋関数」に切り出せば、jsdom でもテストできる。

### 描画・CSS
- 2 つのコンポーネントは別のまま（表現するものが異なるため。roadmap の方針どおり）とし、段階を選ぶ仕組み（フック）と CSS は共有する。
- 祖先セグメントは縮めない（`flex-shrink: 0`・文字単位の省略なし）。モーダルではページ名だけが縮む。行全体の `overflow: hidden` は、判定が終わる前の保険として残す。

### 推奨の方向性（design で確定）
段階の一覧を返す純粋関数（A-2）と、計測して段階を選ぶ薄いフックを共通の場所に置き、両コンポーネントがそれを使う構成。コーディング規約の「純粋関数を切り出し、フレームワーク側は薄いアダプタにする」に沿う。収まるかどうかの判定方式（M-1 / M-2）は、下記の調査事項を踏まえて design で決める。

## 4. Research Needed（design で確定する事項）
1. **計測方式**: M-1 と M-2 のどちらにするか。`/_search` の最大 200 行での描画し直しの回数と体感性能を確認する。
2. **ResizeObserver の数**: 行ごとに監視するか、一覧（またはモーダル）の幅を 1 回監視して全行で共有するか。全行が同じ幅になる前提が `/_search` で成り立つか（チェックボックス・アイコン・最終更新日などの兄弟要素の幅）。
3. **Web フォントの読み込み**: フォント読み込み後に文字幅が変わっても、コンテナの幅は変わらないため ResizeObserver は発火しない。`document.fonts.ready` などで判定し直す必要があるか。
4. **初回描画**: 判定前の描画（SSR を含む）で溢れや段階の飛びが見えないか。モーダルはクライアントのみで描画、`/_search` の結果もクライアント側の取得だが要確認。
5. **テスト**: jsdom には ResizeObserver もレイアウトも無い。判定の純粋関数の単体テストと、フックのモック方針（`essential-test-patterns` に従う）。
6. **ページ名の切り詰め（3.6）と省略記号の区別（1.3）**: ページ名を切り詰めたときの「…」と、祖先を畳んだ「…」が見分けられるか（区切り `/` で囲まれた独立要素かどうかで区別できる想定）。

## 5. 工数・リスク
- **Effort**: M（3〜7 日）— 判断ロジックは小さな拡張だが、計測フック・共通 CSS の組み替え・2 コンポーネントの改修・レイアウト依存のテスト方針が加わる。
- **Risk**: Medium — 既存の仕組みにない DOM 計測を導入する。実績のあるライブラリ（`usehooks-ts`）で賄え、範囲も検索モーダルと `/_search` の 2 か所に閉じているが、性能（最大 200 行）とフォント読み込みのタイミングは実機での確認が必要。

## Design Decisions（幅に応じた畳み込み）

### 段階の表現: `formatTruncatedPagePath` に `collapseLevel` 引数を追加（段階の一覧を返す関数は作らない）
- **Why**: 描画側が一度に使うのは 1 つの段階だけなので、「段階の一覧を返す関数」を別に作る案（gap 分析の A-2）は不要な層になる（Simplification）。段階 k は畳む位置の並びの先頭 k 個を畳んだ形として、段階の数と形を 1 か所で決める（下記「畳む順序は位置の並び（データ）で表す」）。
- パスの分割と最大段階の算出は `parsePagePath` に分け、描画側は 1 回分割した結果を段階の選択と parts の生成の両方に使う。

### 畳む順序は位置の並び（データ）で表す
- **Context**: 要件 3.2 の順序（中間 → 親の一つ上 → 2 番目 → 先頭 → 親）を、祖先の数に関わらず同じ規則で適用したい（要件 2.1）。2 番目と親の一つ上のどちらを長く残すかは、利用者の使い方次第で入れ替えたくなりうる。
- **Alternatives Considered**:
  1. 段階番号ごとの場合分けで表示の形を作る
  2. 祖先の数から「畳む位置の並び」（`foldOrder`）を作り、段階 k はその先頭 k 個を畳んだ形とする
- **Selected Approach**: 2。並びは同じ位置を 2 度含めない（祖先が 3 つ以下で複数の呼び名が同じ祖先を指す場合、要件 3.10）。
- **Rationale**: 段階は祖先の数だけあるため、1 では分岐が増え、順序の変更が分岐の書き換えになる。2 は規則がデータとして 1 か所にまとまり、順序の差し替えが並びの入れ替えとテストの更新だけで済む（`module-design.md` の Data-Driven Control）。
- **Trade-offs**: 最大段階は祖先の数（ページの深さの上限 129 から最大 128）と等しくなり、収まる段階の探し方に効いてくる（下記「収まる段階の探し方」）。

### 祖先とリンク・ハイライトの対応付けは `buildAncestorPathNodes` の数え方のまま
- **Context**: 表示パーツに祖先の位置を持たせる案と、省略記号の前は先頭から・後ろは末尾から数えて元の祖先に対応付ける方式とを比べた。
- **Selected Approach**: 後者。表示パーツの型に祖先の位置は持たせない。
- **Rationale**: 上記の畳む順序では、どの段階でも畳まれた祖先は 1 つの連続した範囲で、その範囲より後ろの祖先は元の並びの末尾と一致する。数え方はこの性質だけに依存するので、表示パーツの型を広げる必要がない。先頭を 2 番目より先に畳むなど、畳まれた範囲が 2 つ以上に分かれる順序にすると、この対応付けと要件 3.3 が成り立たなくなる。
- **Follow-up**: 2 番目の後ろに省略記号が来る形でも、リンク先とハイライトが正しい祖先に付くことをテストで確かめている。

### 祖先を頭の数文字に略す表示はしない
- **Context**: 畳む前に祖先を頭 2 文字＋省略記号に略す段階を入れる案（下記「試作による比較」の案 B）を比べた。
- **Selected Approach**: 採らない。祖先は「全文を表示する」か「省略記号に畳む」かのどちらかとする（要件 3.4）。
- **Rationale**: 深いパスでは略した祖先と省略記号が交互に並び、読みにくい。浅いパスでは略さない案との差がほとんど見えない。違いが末尾にある名前（`プロジェクトA` / `プロジェクトB`）は、略すと区別できなくなる。試作では、検索モーダルでページ名が切れたまま止まる不具合も出た。

### 試作による比較（2026-12-18）
- **Context**: 「スペースが十分なら省略しない」「2 番目の階層や親の一つ上は見えていてほしい」という利用者の意見に対し、どの順序・表記が応えられるかを実画面で確かめた。
- **Sources Consulted**: 開発環境の `/_search` と検索モーダルを 1920 / 1440 / 1024 / 390px で撮影し（架空のパスを使用）、先頭 / … / 親 を基本にして幅に応じて畳む表示・案 A（全祖先を基本形とし、2 番目を長く残す）・案 A2（親の一つ上を長く残す）・案 B（A＋祖先を頭 2 文字に略す段階）を比較した。
- **Findings**:
  - 案 A・A2 とも、1920px では省略が 1 つも出ず、2 番目だけが違うパス同士を区別できた。
  - 1440px でも一覧の列は約 510px で、7〜8 階層のパスは畳まれる。A と A2 の差は、2 番目と親の一つ上の両方は入りきらない幅でのみ現れる。
  - 狭い幅（390px、モーダル）では、どの案も 先頭 / … / 親 を基本にする表示とほぼ同じ見え方になる。
- **Implications**: 案 A（要件 3.2 の順序）を採る。A と A2 の差は畳む位置の並びの入れ替えだけで済む形にする。案 B は採らない（上記「祖先を頭の数文字に略す表示はしない」）。

### 収まるかの判定: 描画してから溢れを確認する（gap 分析の M-1）
- **Why**: 判定は layout effect 内で終わるため、途中の段階は表示されない。各祖先の幅を測って計算で段階を決める案（M-2）は、段階 0 で全祖先が描画されるので測ること自体はできるが、フックが段階の意味と DOM 構造を知る必要がある。M-1 ならフックは段階の意味を持たず、溢れの有無だけで段階を選べる。どの段階を試していくかは「収まる段階の探し方」で決める。
- 「収まらない」はコンテナの溢れとページ名の溢れの 2 か所だけで判定する。祖先を縮めない CSS にしたことで、祖先が収まらなければ必ずどちらかが溢れる。

### 収まる段階の探し方
- **Context**: 最大段階は祖先の数（最大 128）まである。段階を試すたびの描画し直しは layout effect 内の同期更新で、react-dom 18.2 は連続 50 回を超えると "Maximum update depth exceeded" で止まる（`NESTED_UPDATE_LIMIT = 50`）。段階を 1 つずつ試すと、祖先が 50 を超えるパスが狭い幅で表示されたときに検索結果一覧や検索モーダルが落ちる。
- **Alternatives Considered**:
  1. 段階を 1 つずつ試し、深いパスは対象外とする
  2. 段階の数に上限を設け、祖先が多いときは中間をまとめて畳む
  3. 範囲全体を最初から半分ずつ絞る二分探索
  4. 倍々探索: 開始段階の 1 つ上、2 つ上、4 つ上…と離れ方を倍々に広げた段階を試し、初めて収まった段階とその直前に溢れた段階の間を半分ずつ絞る
- **Selected Approach**: 4。確定するのは収まる最小の段階（どの段階でも収まらなければ最大段階）。
- **Rationale**: 1 は画面が落ちる経路が残る。2 は非常に深いパスで「1 つずつ畳む」（要件 3.2）と深さに依らない規則（要件 2.1）を崩す。3 と 4 は要件を変えずに、どの深さでも描画し直しを 10 回程度に抑えられる。段階 1 以降は段階を上げると表示が狭くなるので、間隔の中を半分ずつ絞っても収まる最小の段階が見つかる（段階 0 → 1 は祖先 1 つを省略記号に置き換えるだけで幅が縮まらないことがあるため、開始段階の 1 つ上は必ず個別に試す）。3 ではなく 4 にするのは、少しだけ畳めば収まる行（1440px 幅でも 2〜4 段畳む行はよくある）で、試す回数を 1 つずつ試す場合とほぼ同じにするため。例: 最大段階 8 で段階 2 が答えのとき、二分探索は 5 回、倍々探索は 1 つずつ試す場合と同じ 3 回。各祖先の幅から計算する方式（M-2）を採らない理由は「収まるかの判定」のとおり。
- **Trade-offs**: 段階の選び方は `useFittingCollapseLevel` に閉じる。描画して溢れを確かめる方式、幅の監視（`useResizeObserver`）、判定し直しの開始段階（広がったら段階 0、狭まったら現在の段階）は探し方と独立している。
- **Follow-up**: 200 行の表示は 1 回のコミットにまとめて処理されるため、かかる時間は最も回数の多い行で決まる。最大段階 128 で例外にならないことをテストで、8 階層程度のパス 200 行を狭い幅で表示・リサイズしてももたつき・ちらつきが無く、60 階層程度のパスでも画面が落ちないことを実画面で確かめている。

### 幅の監視: `usehooks-ts` の `useResizeObserver` を行ごとに使う（Build vs Adopt: Adopt）
- 既存依存で、ResizeObserver の無い環境（jsdom・SSR）では何もしないため、既存テストへの影響がない。
- 一覧の幅を 1 回だけ測って全行で共有する案は、行ごとにチェックボックス・アイコン等の兄弟要素で使える幅が変わりうるため採らなかった。ResizeObserver 自体は 200 件程度の監視なら軽い。
- 幅が広がったときだけ段階 0 からやり直す。縮小中に毎回段階 0 へ戻すと、ドラッグ中にちらつくため。ResizeObserver の通知は描画のタイミングと揃わないことがあり、広がった直後に 1 フレームだけ基本形が `overflow: hidden` で切れて見える可能性があるが、`//` にはならないので許容する。
- PR #12255 のレビューで ResizeObserver のインスタンスを全行で 1 つに共有する案を一度実装したが、`useResizeObserver` をやめて自作するほどの利点がないため元に戻した（Adopt を維持）。

### Web フォントの読み込み: 対策しない（→ PR レビュー後に対応、下記）
- フォント読み込みで文字幅が変わってもコンテナ幅は変わらず、判定し直されない。ただし行の `overflow: hidden` で横幅は超えず、祖先は縮まないので `//` も出ない。検索モーダル・`/_search` の結果はページ読み込み後に表示されるので、通常はフォント読み込み済み。発生しても次のリサイズまで畳み方が最適でないだけなので、`document.fonts` の監視は入れない（Simplification）。

- **Superseded (PR #12255 review)**: a late font swap leaves ancestors clipped mid-character at the row edge (or over-collapsed) until the next resize, which is the very look this revision removes. The hook now listens to `document.fonts` `loadingdone` and re-fits from level 0; the cost is one re-fit per font load. All rows share a single `loadingdone` listener (registered at module level while any row is mounted) instead of one per row, since `/_search` renders up to 200 rows.

### フックの置き場所: `features/search/client/hooks/`
- 現時点の消費者は `features/search` 内の 2 コンポーネントのみ。roadmap Phase 2（パンくず）で必要になった時点で共有の場所へ移す。
