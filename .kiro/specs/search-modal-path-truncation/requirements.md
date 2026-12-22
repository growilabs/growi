# Requirements Document

## Introduction

全文検索モーダル（Search Modal / クイック検索）の検索結果は、各ヒットのページパスをパンくず状に表示する。現状、パスは単一文字列としてレンダリングされ、折り返し（`text-break text-wrap`）で複数行に展開されるため、階層が深い・セグメント名が長い（特に CJK）ページではパス表示が縦に伸び、モーダルのレイアウトが崩れる。

本フィーチャーは、Notion 風の省略表示を導入してこれを解決する。すなわち、パスを 1 行で表示し、利用可能な横幅に収まる限りはすべての祖先セグメントとページ名を省略せずに表示する。収まらない場合に限り祖先セグメントを省略記号（…）に畳み、すべて畳んでも収まらない場合はページ名を文字単位で切り詰める。基本形と、祖先を畳む順序を含む畳み込みの規則は検索結果一覧（`/_search`）と共通で、`.kiro/specs/page-path-truncation/` の requirements.md が正本として定める。本仕様はその該当要件を参照し、規則を重ねて定めない。省略で隠れた情報は、ホバー時のツールチップでフルパスとして確認できるようにする。

**用語定義**:
- 「**ページ名**」は、現行のパス表示（`DevidedPagePath` の `evalDatePath`）と同じ規則で決まる末尾の表示単位を指す。すなわち、パス末尾が日付（`/YYYY`, `/YYYY/MM`, `/YYYY/MM/DD`）で終わり、かつ**その日付より前に祖先が 2 セグメント以上ある**場合のみ、日付をまとめて 1 単位のページ名とする（例: `/team/notes/2024/01/01` のページ名は `2024/01/01`）。日付の前の祖先が 1 セグメントしかない場合は束ねられず最後のパス要素がページ名となる（例: `/notes/2024/01/01` のページ名は `01`）。日付で終わらない場合も最後のパス要素をページ名とする（例: `/A/B/C` のページ名は `C`）。この日付束ねの規則は現行挙動を踏襲する（現行実装の実挙動に一致）。
- 「**祖先セグメント**」は、パスからページ名を除いた残り（祖先パス）を `/` で分割した各要素を指す。例: `/Projects/team/notes/2024/01/01` の祖先セグメントは `[Projects, team, notes]`。
- 「**表示単位数**」は「祖先セグメント数 + 1（ページ名）」とする。例: `/Projects/team/notes/2024/01/01` は 4（祖先 3 + ページ名 1）。

## Boundary Context

- **In scope**: 全文検索モーダル（Search Modal）内の各検索結果行に表示されるページパスの表示形式（祖先セグメントの省略・横幅制御・ホバーでのフルパス表示）。
- **Out of scope**: 全文検索結果ページ（`/_search`）の結果一覧・詳細ペインのパス表示、ページツリー・パンくず等モーダル外のパス表示、検索クエリの挙動（検索対象・マッチ方式・件数）、検索結果のデータ取得ロジック。
- **Adjacent expectations**: 各検索結果が持つページパス文字列は既存の検索結果データからそのまま利用できることを前提とする（本フィーチャーは新たなデータ取得や追加リクエストを要求しない）。検索結果行のクリックによるページ遷移など、パス表示以外の既存の挙動は変更しない。

## Requirements

### Requirement 1: 長いパスの省略表示
**Objective:** 検索モーダルの利用者として、階層が深い結果でも各行のパスを 1 行で見渡せるようにしたい。これにより、目的のページを素早く判別でき、モーダルのレイアウトが崩れない。

#### Acceptance Criteria
1. When すべての祖先セグメントを表示したパスが利用可能な横幅に 1 行で収まる, the Search Modal shall `.kiro/specs/page-path-truncation/` の requirements.md Requirement 1.1 に従い、祖先セグメントを省略記号に畳まずに表示する。
2. The Search Modal shall 基本形を `.kiro/specs/page-path-truncation/` の requirements.md Requirement 1.2 の定義に従って決める（基本形が横幅に収まらないときの畳み込みは本仕様の Requirement 3 に従う）。
3. The Search Modal shall ページ名を現行と同様の規則（末尾日付は 1 単位として束ねる）で決定し、強調（太字）で表示する。
4. The Search Modal shall `.kiro/specs/page-path-truncation/` の requirements.md Requirement 1.3 に従い、省略記号（…）が祖先セグメントの省略を表すものであることが視覚的に区別できる形で表示する。

### Requirement 2: パスの深さに依らない基本形とルートの表現
**Objective:** 検索モーダルの利用者として、省略が不要なときはパスの深さに関わらず省略せず全て見えるようにしたい。これにより、不要な情報欠落を避けられる。

#### Acceptance Criteria
1. The Search Modal shall `.kiro/specs/page-path-truncation/` の requirements.md Requirement 2.1 に従い、表示単位数（パスの深さ）によって基本形や畳み込みの規則を変えない。
2. Where 検索結果がルートページ（`/`）である, the Search Modal shall ルートを現行と同じ表現で表示する。
3. Where 祖先セグメントが 3 つ以下である, the Search Modal shall 祖先セグメントを畳む順序を `.kiro/specs/page-path-truncation/` の requirements.md Requirement 3.10 に従って決める。

### Requirement 3: 1 行固定と幅に応じた段階的な畳み込み
**Objective:** 検索モーダルの利用者として、どんなに深い階層・長いセグメント名でもモーダルが崩れないことを保証したい。これにより、常に安定したレイアウトで結果を閲覧できる。

#### Acceptance Criteria
1. The Search Modal shall 各検索結果のページパスを 1 行で表示し、複数行への折り返しを行わない。
2. If 基本形が利用可能な横幅に収まらない, then the Search Modal shall `.kiro/specs/page-path-truncation/` の requirements.md Requirement 3.2〜3.7 および 3.10 に従って祖先セグメントを省略記号に畳み、ページ名の文字単位の切り詰めもそれに従う。
3. The Search Modal shall パスの階層の深さやセグメント文字列の長さ（CJK を含む）に関わらず、パス表示が横方向にモーダルの内容幅を超えない状態を保つ。

### Requirement 4: フルパスのホバー確認
**Objective:** 検索モーダルの利用者として、省略で隠れたパスの全体を確認できるようにしたい。これにより、省略しても目的のページのフルパスを把握できる。

#### Acceptance Criteria
1. When パスが省略された形（祖先セグメントの畳み込み、またはページ名の切り詰め）で表示されている, the Search Modal shall 当該結果行に対しホバー時のツールチップで省略のないフルパスを提示する。
2. While 省略されたパスにポインタをホバーしている, the Search Modal shall そのページの完全なパス文字列を表示する。

### Requirement 5: 既存挙動の非破壊
**Objective:** 検索モーダルの利用者・運用者として、パス表示の変更が検索結果行の他の機能を壊さないことを求める。これにより、既存のワークフローが維持される。

#### Acceptance Criteria
1. The Search Modal shall パス表示の変更後も、検索結果行のクリックによる該当ページへの遷移を現行どおり機能させる。
2. The Search Modal shall パス表示の変更後も、各結果行のユーザーアイコン・既読ユーザー数などパス以外の既存要素を現行どおり表示する。
3. The Search Modal shall パス表示のために新たなネットワークリクエストや追加のデータ取得を行わず、既存の検索結果データに含まれるパス文字列のみを用いる。
