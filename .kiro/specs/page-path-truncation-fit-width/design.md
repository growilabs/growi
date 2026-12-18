# 技術設計書 — page-path-truncation-fit-width

## Overview

検索モーダルと検索結果一覧（`/_search`）のパス表示で、基本形を「すべての祖先を表示する形」に変え、利用可能な横幅に入りきらない場合にだけ、決められた順序で祖先を 1 つずつ省略記号に畳む。畳む順序は、中間（3 番目から親の方へ）→ 親の一つ上 → 2 番目 → 先頭 → 親。

変えるのは 2 点。「各段階でどの祖先を畳むか」の定義と、収まる段階の探し方（段階の数が祖先の数まで増えるため、1 段ずつ試す方式から、範囲を半分ずつ絞る方式へ）。描画コンポーネント、1 行表示の CSS、リンク・ハイライトの対応付け、幅の監視は `page-path-truncation` のものをそのまま使う。

### Goals
- 横幅に余裕があれば、表示単位の数に関わらずパスを省略しない（要件 1）。
- 入りきらないときも、2 番目の階層と親の一つ上をできるだけ長く残す（要件 2）。
- 検索モーダルと検索結果一覧で同じ規則を使い続ける。
- ページの深さの上限（129）までのどのパスでも、段階を選ぶための描画し直しの回数を少なく抑え、画面を落とさない。

### Non-Goals
- 祖先を文字単位で切り詰める・頭の数文字だけを残す表示（判断は research.md）。
- 検索モーダル・検索結果一覧以外の画面。

## Amend target

| 対象 spec | 変わる契約 | 本仕様での置き換え |
|---|---|---|
| `page-path-truncation` | 要件 1.1、1.2（表示単位の数で決まる基本形）、要件 2.1（短いパスの全表示） | 要件 1 |
| `page-path-truncation` | 要件 3.2（先頭側から畳み、親は最後） | 要件 2 |
| `page-path-truncation` | design.md の `formatTruncatedPagePath` の Postconditions / Invariants、`useFittingCollapseLevel` の段階の上げ方、System Flows「畳み込み段階の選択」 | 本書の Components and Interfaces、System Flows |
| `page-path-truncation` | research.md の Decision「収まるかの判定: 描画してから溢れを確認し 1 段ずつ上げる」（段階は最大 2 という前提）、Decision「段階の表現」の理由（段階 0 が既存の基本形そのもの） | 本仕様の research.md の Decision「収まる段階の探し方」ほか |
| `page-path-truncation` | roadmap.md の Overview（テーマの規則を「先頭＋…＋親＋ページ名」としている記述） | 規則の記述を本仕様の要件 1、2 に合わせる |
| `search-modal-path-truncation` | 要件 1.1、1.2（4 単位以上の基本形）、2.1（3 単位以下の全表示）、3.2（先頭側から畳む）、Introduction の規則の記述 | 規則の正本は `page-path-truncation` に一本化し、これらは `page-path-truncation` の該当要件を参照する形に書き換える |

**要件 ID の扱い**: 既存の ID は振り直さず、同じ ID の内容を書き換える（`page-path-truncation` の 1.1・1.2・2.1 → 本仕様の要件 1、3.2 → 本仕様の 2.1・2.2）。対応する既存 ID が無い本仕様の 2.3（祖先が 3 つ以下の重なり）は、`page-path-truncation` の要件 3 の末尾に新しい ID として追加する。既存テストの describe 名などが参照している要件番号は、内容の変わった ID に合わせて見直す。

**触れる Revalidation Trigger**（いずれも `page-path-truncation` の design.md）:
- 「`formatTruncatedPagePath` の戻り値（`TruncatedPagePath.parts` の形状・順序）が変わる場合」— 段階 0 の `parts` が全祖先の表示に変わり、段階ごとの形も変わるため該当する。
- 「`collapseLevel` の意味（先頭側から畳む・省略記号は高々 1 個）を変える場合。`buildAncestorPathNodes` の対応付けがこの不変条件に依存する」— 本改訂後も「畳まれた祖先は 1 つの連続した範囲で、その後ろの祖先は元の並びの末尾と一致する」ため対応付けは成り立つ。取り込み時に、この Trigger の文言を新しい不変条件に合わせて書き換える。

## Boundary Commitments

### This Spec Owns
- 祖先を畳む順序の定義と、それに基づく各段階の表示パーツ（`parsePagePath` / `formatTruncatedPagePath`）。
- 収まる段階の探し方（`useFittingCollapseLevel` の段階の上げ方）。
- 上記の変更に伴う、既存テストの期待値の更新。

### Out of Boundary
- `useFittingCollapseLevel` のうち、探し方以外の振る舞い（溢れの判定箇所、幅の監視、幅が広がったとき・パスが変わったとき・Web フォント読み込み後に段階 0 から判定し直すこと）と、`usePathCollapseLevel`。
- 祖先とリンク・ハイライトの対応付け（`buildAncestorPathNodes`）、ハイライトの整列（`alignHighlightedPathSegments`）。
- 描画コンポーネント（`SearchResultPagePath` / `SearchResultAncestorPath` / `PageListItemL`）と共有 CSS。
- ページ名の決定規則（`DevidedPagePath` の `evalDatePath`）。

### Allowed Dependencies
- `@growi/core/dist/models` の `DevidedPagePath`、`@growi/core/dist/utils/path-utils` の `normalizePath`（現行どおり）。

### Revalidation Triggers
- 畳む順序を変える場合（2 番目と親の一つ上の優先を入れ替えるなど）。両画面の見え方と、段階ごとの形を検証するテストが変わる。
- 畳まれた祖先が 2 つ以上の範囲に分かれる順序にする場合（例: 先頭を 2 番目より先に畳む）。`buildAncestorPathNodes` の対応付けと「省略記号は 1 つ」（要件 2.2）が成り立たなくなる。
- 段階を上げても表示が狭くならない段階の定義にする場合（例: 畳んだ祖先の代わりに別の要素を足す）。半分ずつ絞る探し方は「ある段階で収まるなら、それより上の段階でも収まる」ことに依存する。

## Architecture

### Existing Architecture Analysis
- `parsePagePath` がパスを 1 回だけ分割し、最大段階 `maxCollapseLevel` を求める。`formatTruncatedPagePath(parsed, level)` がその段階の表示パーツを作る。
- `usePathCollapseLevel` → `useFittingCollapseLevel` が、描画後・表示前に溢れを確かめ、段階 0 から 1 つずつ上げて収まる段階を選ぶ。段階の意味は知らない。
- 現行の段階は最大 2 で、段階 0 が表示単位の数で決まる（4 以上なら「先頭 / … / 親」）。
- layout effect の中で段階を上げるたびに同期的な描画し直しが起き、React はこれが連続 50 回を超えると "Maximum update depth exceeded" で止まる。段階が祖先の数（最大 128）まで増えると、1 段ずつ試す方式ではこの上限に達しうる。

### Architecture Pattern & Boundary Map

```mermaid
graph LR
    Path[path] --> Parse[parsePagePath]
    Parse -->|foldOrder, maxCollapseLevel| Hook[usePathCollapseLevel]
    Hook -->|collapseLevel| Format[formatTruncatedPagePath]
    Parse --> Format
    Format --> Modal[SearchResultPagePath]
    Format --> Nodes[buildAncestorPathNodes]
    Nodes --> List[SearchResultAncestorPath]
```

変更は `parsePagePath` と `formatTruncatedPagePath`（図の Parse / Format）、および `useFittingCollapseLevel` の探し方（図の Hook の内部）に閉じる。

### Technology Stack
新しいライブラリは使わない。

## File Structure Plan

### Modified Files
- `apps/app/src/client/util/format-truncated-page-path.ts` — `ParsedPagePath` の段階の表し方を「畳む位置の並び」に変え、段階ごとの表示パーツをそこから作る。
- `apps/app/src/client/util/format-truncated-page-path.spec.ts` — 段階 0 の形と、段階ごとの形・順序の期待値を新しい規則に合わせる。
- `apps/app/src/features/search/client/hooks/use-fitting-collapse-level.ts` — 収まる段階の探し方を、1 段ずつ試す方式から倍々探索に変える。
- `apps/app/src/features/search/client/hooks/use-fitting-collapse-level.spec.tsx` — 段階の数が多い場合でも、既存のケースが収まる最小の段階に確定することと、最大段階 128 でも例外にならないことを検証する。
- `apps/app/src/client/util/build-ancestor-path-nodes.spec.ts` — 新しい段階の形（2 番目の後ろの省略記号など）でも、リンク先とハイライトが正しい祖先に付くことの期待値に合わせる。
- `apps/app/src/features/search/client/components/SearchResultPagePath.spec.tsx` — 段階 0（幅の差し替えなし）で省略記号を前提にしているテストと、幅に応じた表示のテストの期待値を新しい規則に合わせる。
- `apps/app/src/features/search/client/components/SearchResultAncestorPath.spec.tsx` — 同上。段階 0 で省略記号・生き残る祖先を前提にしている要件 5.1・5.2 のテストも含む。
- `apps/app/src/features/search/client/components/SearchResultMenuItem.spec.tsx` — 段階 0 で省略記号が 1 つ出ることを前提にしているテストを、全表示の期待値に合わせる。

`buildAncestorPathNodes`、`usePathCollapseLevel`、描画コンポーネント、共有 CSS のコードは変更しない。試作で加えた表示パーツの祖先位置（`ancestorIndex` / `abbreviated`）と、案を切り替える仕組み（`pathVariant`）は残さない。

## System Flows

### 畳み込み段階
段階 0 はすべての祖先を表示する形。段階 k は、畳む位置の並びの先頭 k 個を畳んだ形。最大段階は祖先の数と等しい。

| パス（祖先） | 畳む位置の並び | 段階 0 | 段階 1 | 段階 2 | … | 最大段階 |
|---|---|---|---|---|---|---|
| `/a/leaf`（a） | a | `a` | `…` | — | | 1 |
| `/a/b/leaf`（a, b） | a, b | `a / b` | `… / b` | `…` | | 2 |
| `/a/b/c/leaf`（a, b, c） | b, a, c | `a / b / c` | `a / … / c` | `… / c` | `…` | 3 |
| `/a/b/c/d/leaf` | c, b, a, d | `a / b / c / d` | `a / b / … / d` | `a / … / d` | `… / d` → `…` | 4 |
| `/a/b/c/d/e/f/leaf` | c, d, e, b, a, f | `a / b / c / d / e / f` | `a / b / … / d / e / f` | `a / b / … / e / f` | … `a / b / … / f` → `a / … / f` → `… / f` → `…` | 6 |

- 畳む位置の並びは、中間（3 番目から親の二つ上まで、ルート側から）→ 親の一つ上 → 2 番目 → 先頭 → 親。同じ位置は 2 度含めない（要件 2.3）。
- この並びでは、どの段階でも畳まれた祖先は 1 つの連続した範囲になり、省略記号は 1 つで済む（要件 2.2）。
- ページ名は全段階で表示する（検索結果一覧は別行に表示するため、祖先部分だけを使う）。

### 収まる段階の探し方

どの段階から探し始めるかは `page-path-truncation` のまま（最初の描画・パスの変更・幅が広がったとき・Web フォント読み込み後は段階 0、幅が狭まったときは現在の段階）。探し方だけを変える。

探し方が満たすべき制約:
- 確定するのは、収まる最小の段階（どの段階でも収まらなければ最大段階）とする（1.2）。
- 描画し直しの回数を段階の数の対数程度に抑え、最大段階 128 でも React の同期更新の上限（連続 50 回）に余裕を持って届かない。
- 少しだけ畳めば収まる行（もっとも多い場合）では、1 段ずつの方式とほぼ同じ回数で済む。
- 途中の段階は、これまでどおり描画後・表示前に判定するため画面には出ない。

開始段階の 1 つ上、2 つ上、4 つ上…と、離れ方を倍々に広げた段階を試し、初めて収まった段階とその直前に試した段階の間を半分ずつ絞る（倍々探索。判断の理由は research.md「収まる段階の探し方」）。段階 0 → 1 は祖先 1 つを省略記号に置き換えるだけで幅が縮まらないことがあるが、この 1 段は必ず個別に試す。段階 1 以降は祖先と区切りが消えるため段階を上げるほど必ず狭くなり、間隔の中を半分ずつ絞っても収まる最小の段階が見つかる。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|---|---|---|---|---|
| 1.1 | 収まるなら畳まない | `formatTruncatedPagePath`（段階 0）, `useFittingCollapseLevel` | `ParsedPagePath.foldOrder` | 畳み込み段階、収まる段階の探し方 |
| 1.2 | 収まらなければ順序どおりに畳み、収まったら止める | `formatTruncatedPagePath`, `useFittingCollapseLevel` | `collapseLevel` | 畳み込み段階、収まる段階の探し方 |
| 1.3 | 幅が広がったら畳んだ祖先を戻す | `useFittingCollapseLevel`（判定し直しの開始段階は現行のまま） | — | 収まる段階の探し方 |
| 2.1 | 畳む順序 | `parsePagePath` | `ParsedPagePath.foldOrder` | 畳み込み段階 |
| 2.2 | 省略記号は 1 つ | `parsePagePath`, `formatTruncatedPagePath` | `TruncatedPagePath.parts` | 畳み込み段階 |
| 2.3 | 祖先が 3 つ以下の重なり | `parsePagePath` | `ParsedPagePath.foldOrder` | 畳み込み段階 |

## Components and Interfaces

### Shared Util

#### `parsePagePath` / `formatTruncatedPagePath`（変更、`client/util/format-truncated-page-path.ts`）

| Field | Detail |
|---|---|
| Intent | パスを祖先とページ名に分け、畳む位置の並びを決める。指定された段階の表示パーツを作る |
| Requirements | 1.1, 1.2, 2.1, 2.2, 2.3 |

##### Service Interface

```typescript
export interface ParsedPagePath {
  readonly path: string;
  readonly isRoot: boolean;
  readonly fullPath: string;
  readonly ancestors: readonly string[];
  readonly pageName: string;
  /** Ancestor indexes in the order they are folded; level k folds the first k. */
  readonly foldOrder: readonly number[];
  /** foldOrder.length */
  readonly maxCollapseLevel: number;
}

export const parsePagePath: (path: string) => ParsedPagePath;
export const formatTruncatedPagePath: (
  parsed: ParsedPagePath,
  collapseLevel?: number,
) => TruncatedPagePath; // TruncatedPagePath / PagePathPart are unchanged
```

- `visibleAncestors` / `hasMiddleEllipsis` は段階 0 が常に全表示になるため不要になり、`foldOrder` に置き換える。外部の参照は `maxCollapseLevel` のみ（`usePathCollapseLevel`）で、名前と意味（受け付ける最大段階）は変わらない。
- Preconditions: `collapseLevel` は `0..maxCollapseLevel` に丸める（現行どおり）。
- Postconditions: 段階 0 の `parts` は全祖先＋ページ名。段階 k の `parts` は、`foldOrder` の先頭 k 個の祖先を 1 つの省略記号にまとめた形＋ページ名。最後の `segment` は常に `isPageName: true`。
- Invariants: どの段階でも省略記号は高々 1 個で、省略記号より後ろの祖先は元の並びの末尾と一致する（`buildAncestorPathNodes` の対応付けが依存する）。

### `features/search` Domain

#### `useFittingCollapseLevel`（変更、`features/search/client/hooks/use-fitting-collapse-level.ts`）

| Field | Detail |
|---|---|
| Intent | パス表示の描画結果が 1 行に収まる最小の畳み込み段階を、少ない描画し直しで選ぶ |
| Requirements | 1.1, 1.2, 1.3 |

- 引数・戻り値（`maxCollapseLevel`、`resetKey` → `containerRef` / `shrinkableRef` / `collapseLevel`）は変えない。
- 変えるのは、溢れていたときに次に試す段階の決め方だけ（System Flows「収まる段階の探し方」）。溢れの判定（コンテナとページ名の 2 か所）、幅の監視（`useResizeObserver`）、判定し直しの開始段階、Web フォント読み込みの扱いは `page-path-truncation` のまま。
- Invariants: 確定する段階は、収まる最小の段階（どの段階でも収まらなければ最大段階）。判定し直す 4 つの入口（`resetKey` の変化、幅の変化の通知、Web フォントの読み込み、描画後の確認で段階を決めたときより幅が広がっていた場合）では、探索の状態も開始段階から作り直す。

## Error Handling
入力はページパス文字列のみで、新たな失敗経路は無い。深いパスでも描画し直しの回数が React の同期更新の上限に届かないことを、探し方で保証する（System Flows「収まる段階の探し方」）。ルートページ（祖先 0 個）は `maxCollapseLevel` 0 で、現行どおりの表現になる。

## Testing Strategy

### Unit Tests（`format-truncated-page-path.spec.ts`）
- 表示単位が 4 以上のパスでも、段階 0 ではすべての祖先が表示され省略記号が無い（1.1）。
- 祖先が 1〜6 個の代表的なパスで、段階ごとの形が System Flows の表のとおりになる（2.1、2.3）。
- 祖先が 1〜12 個のすべてで、どの段階でも省略記号が 1 つ以下で、省略記号の後ろが元の並びの末尾と一致し、最大段階では祖先がすべて畳まれる（2.2、不変条件）。

### Unit Tests（`use-fitting-collapse-level.spec.tsx`、既存のレイアウト差し替えを使用）
- 最大段階を 10 以上にした差し替えで、既存のケースが収まる最小の段階に確定する: 収まる段階で止まる、最大段階で止まる、ページ名の溢れも収まらないとみなす、幅が狭まったら現在の段階から・広がったら段階 0 から判定し直す、パスの変化と Web フォント読み込みで段階 0 から判定し直す（1.1、1.2、1.3）。
- 最大段階が 128 の場合でも例外にならず、収まる最小の段階に確定する。
- 段階 1 の方が段階 0 より広い（1 文字の祖先を畳む）場合でも、収まる最小の段階に確定する。

### Unit Tests（`build-ancestor-path-nodes.spec.ts`）
- 2 番目の後ろに省略記号が来る段階で、残った祖先のリンク先とハイライトが正しい祖先に付く（不変条件に依存する対応付けの確認）。

### Component Tests（`SearchResultPagePath.spec.tsx` / `SearchResultAncestorPath.spec.tsx`、既存のレイアウト差し替えを使用）
- 幅が十分なときは、表示単位が 4 以上でも省略記号が出ない（1.1）。
- 幅を狭めると中間から畳まれ、2 番目と親の一つ上が後まで残る（1.2、2.1）。
- 幅を広げると、畳んでいた祖先が再び表示される（1.3）。

### 実画面での確認
- 開発環境の `/_search` と検索モーダルで、深いパスを含む結果を 1920 / 1440 / 1024 / 390px で確認する。
- 8 階層程度のパスを 200 行表示し、狭い幅で開いたときとリサイズしたときに、もたつき・ちらつきが無いことを確認する。60 階層程度のパスを含めても画面が落ちないことを確認する（research.md「収まる段階の探し方」）。
