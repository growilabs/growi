# Design Document

## Overview

**Purpose**: 監査ログのインデックスの再構築を、「削除して作り直す」方式から「新しいインデックスを作ってエイリアスを切り替える」方式に変える。書き込みを止める仕組みをなくし、再構築の失敗が後からでも分かるようにする。

**Users**: 管理画面で監査ログのインデックスを管理する管理者と、GROWI の運用者。

**Impact**: `auditlogs` は、最初の再構築を境に、インデックスの名前からエイリアスの名前に変わる。

### Goals
- 監査ログの同期を止めずに再構築する（8.1〜8.4）
- 再構築の失敗を、画面を開き直しても分かるようにする（9.1〜9.5）
- 追加の作業なしで既存の環境を移行する（10.1〜10.4）

### Non-Goals
- ページのインデックスの再構築（`rebuildIndex`）の変更
- 管理画面の文言と見た目の変更
- 複数のプロセスで同時に再構築することの保証
- 検索サーバーのデータが失われたことの検知

## Amend target

この spec は `auditlog-endpoint-search` の amend spec である。最後のタスクで次を書き戻し、このディレクトリを削除する。

| ファイル | 変わる内容 |
|---|---|
| research.md | Decision「監査ログのインデックスの再構築中、削除から作り直しまでの間は全プロセスの書き込みを止め…」を、本 spec の Decision と実測の結果に置き換える |
| requirements.md | Requirement 8〜10 と、関係する用語・Boundary Context を末尾に足す（既存の番号は変えない） |
| design.md | Boundary Commitments、File Structure Plan、System Flows、Traceability に本 spec の内容を足す |
| design.md | Revalidation Triggers に下記の項目を足す（既存の項目は変えない） |
| spec.json | `updated_at` を更新する |

## Boundary Commitments

### This Spec Owns
- 監査ログのインデックスの名前と、2 つのエイリアスの意味
- 監査ログのインデックスの作成・切り替え・巻き戻し・片付けの手順
- 再構築が、再構築を促す警告のフラグを立てて消す時点

### Out of Boundary
- ページのインデックスと、その正規化（`normalizeIndexSet`）
- change stream の再試行・読み飛ばし・resume token の扱い
- 監査ログのマッピングの内容と、候補の検索条件

### Allowed Dependencies
- Elasticsearch 8 / 9 の `_aliases`、`_alias`、`_bulk` API（既存の `ElasticsearchClientDelegator` を通す）
- `AuditlogEsSyncStatus`（既存のフラグ）
- 新しい MongoDB のコレクションや、プロセス間で共有する状態は足さない

### Revalidation Triggers
- `auditlogs` / `auditlogs-alias` の名前か意味を変えるとき
- 監査ログのインデックスに書き込む、または読み取る処理を足すとき
- `getAuditlogInfoForAdmin` の `isNormalized` の意味を変えるとき

## Architecture

### 名前と構成

| 名前 | 役割 |
|---|---|
| `auditlogs` | **書き込み用**。リアルタイムの同期と、再構築の入れ直しが使う |
| `auditlogs-alias` | **読み取り用**。候補の検索が使う |
| `auditlogs-<数字>` | 実体のインデックス（以下「世代」）。再構築ではミリ秒の時刻、新規の環境では `0` を付ける |

どちらの構成でも、アプリは同じ 2 つの名前を使う。そのため、書き込みと検索の宛先は変えない（10.1）。

| 状態 | `auditlogs` の実体 | `auditlogs-alias` の実体 | `isNormalized` |
|---|---|---|---|
| 従来の構成 | `auditlogs`（実体の名前） | `auditlogs` | true |
| 新しい構成 | 世代 A | 世代 A | true |
| 再構築中、または途中でプロセスが落ちた | 世代 B | 世代 A | false |
| 従来の構成からの初回の再構築中、またはその失敗の後 | 世代 B | 世代 B | true |
| 古いバージョンの再構築が途中で落ちた | `auditlogs`（実体の名前） | `auditlogs-tmp` | false |

`isNormalized` は、2 つの名前がどちらもちょうど 1 つの、同じ実体を指すときだけ true とする。どのエイリアスも付いていない世代が残っていても、判定には影響しない。

初回の再構築中は true のままなので、画面を開き直すと、次の進み具合の通知が届くまでリビルドのボタンが押せる。同じプロセスで再構築が動いていれば、2 つ目は何もせずに失敗する（画面には失敗を通知しない。動いている再構築の失敗と区別できないため）。別のプロセスとの同時の再構築は本 spec の範囲外で、初回の移行中に重なると、記録が欠けたまま警告が消えることがある。

本 spec が扱う（消してよい）実体は、名前が `auditlogs`、`auditlogs-tmp`、`auditlogs-<数字>` に完全に一致するものだけとする。

### Technology Stack

| Layer | Choice / Version | Role |
|---|---|---|
| Backend | 既存の `ElasticsearchDelegator` | 再構築の手順 |
| Data | Elasticsearch 8.19 / 9.3 | エイリアスの切り替え |
| Data | MongoDB `auditlog_es_sync_status` | 警告のフラグ（既存。スキーマの変更なし） |

新しい依存はない。

## File Structure Plan

パスは `apps/app/src/` から。

### 新しいファイル
- `server/service/search-delegator/auditlog-index-generation.ts` — 世代の状態の読み取りと、切り替え・完了・巻き戻し・正規化の `_aliases` の操作の組み立て
- `server/service/search-delegator/auditlog-index-generation.spec.ts` — 上の純粋関数の単体テスト
- `server/service/search-delegator/auditlog-index-rebuild.integ.ts` — 実際の Elasticsearch を使う統合テスト

### 変更するファイル
- `server/service/search-delegator/elasticsearch.ts`
  - `rebuildAuditlogIndex` を新しい手順にする
  - `normalizeAuditlogIndices` を監査ログ専用にし、起動時用の `ensureAuditlogIndex` を分ける
  - `getAuditlogInfoForAdmin` の判定を監査ログ専用にする
  - `auditlogs` / `auditlogs-alias` の固定の名前を、コンストラクターの省略可能な引数 `AuditlogIndexNames` にする（既定値は今の名前。統合テストが別の名前を渡すため）
  - `addAllAuditlogs` の bulk に `require_alias: true` を付ける
  - `dropAndRecreateAuditlogIndex`、`isIndexAlreadyExists`、`RECREATE_AUDITLOG_INDEX_ATTEMPTS` を消す
  - `normalizeIndexSet` から、監査ログだけが使っていた `syncMappingFn` を消す（ページの動きは変えない）
- `server/service/search-delegator/elasticsearch.spec.ts`、`elasticsearch.auditlog.integ.ts` — 新しい手順に合わせる
- `features/auditlog-es-sync/server/service/auditlog-changestream.ts` と spec — `waitWhileWritesPaused` と呼び出しを消す
- `features/auditlog-es-sync/server/models/window-ttl.ts` — コメントから書き込みの停止の説明を消す
- `features/auditlog-es-sync/server/index.ts` — `AuditlogEsWritePause` の export を消す

### 消すファイル
- `features/auditlog-es-sync/server/models/auditlog-es-write-pause.ts` と、その integ テスト

## System Flows

### 再構築

```mermaid
sequenceDiagram
    participant R as rebuildAuditlogIndex
    participant M as MongoDB
    participant E as Elasticsearch
    participant S as change stream
    R->>M: 1. 警告のフラグを立てる
    R->>E: 2. 新しい世代 B を今のマッピングで作る
    R->>E: 3. auditlogs を A から B に移す
    S->>E: 以降の書き込みは B に入る
    R->>M: 4. activities のカーソルを開く
    R->>E: 5. auditlogs に入れ直す
    Note over E: 候補の検索は A を使い続ける
    R->>E: 6. auditlogs-alias を B に移し A を消す
    R->>M: 7. 警告のフラグを消す
```

- **記録が欠けない理由（8.2）**: change stream が流す記録は、すでに MongoDB にある。3 より前に A に書かれた記録は、3 の後に開くカーソルで必ず読まれる。3 より後の書き込みは B に入る。このため、**カーソルは必ず 3 の後に開く**。両方で書かれた記録は、同じ `_id` への上書きになる。
- **1 が失敗したら**、インデックスに触れずに再構築を失敗とする。失敗を握りつぶす `flagAuditlogRebuild` は使わない。
- **2 の前に**、どのエイリアスも付いていない世代を消す（過去の失敗の残り）。
- **6 の前に**、`auditlogs` が自分の作った B を指していることを確かめる。違っていれば、ほかの操作に置き換えられたとして失敗にする。確かめた直後に移される場合に備えて、6 の操作自体にも「B から `auditlogs` を外して付け直す」（`must_exist: true`）を含める。移されていれば操作全体が失敗し、使用中の世代を消さない。
- 3 の時点で `auditlogs-alias` がどこも指していなければ、同じ操作で B に付ける。入れ直しが失敗しても、リビルドのボタンが押せる状態になる。
- 7 の失敗は、今と同じくログに残すだけにする。警告が残るが、記録は欠けていない。
- 進み具合・完了・失敗の socket のイベントの種類と内容は変えない。`FinishAddAuditlog` は 7 の後に出す。
- **`AuditlogRebuildingFailed` は、巻き戻しが終わってから出す**（今は片付けの前に出している）。画面はこのイベントで状態を 1 回だけ読み直すので、先に出すと未正規化と表示され、リビルドのボタンが押せないままになる。

### 途中で落ちた状態からの再構築

起動時の再構築（`app:elasticsearchAuditlogReindexOnBoot`）は、管理画面と違い、`auditlogs` が B0、`auditlogs-alias` が A を指した状態からも始まる。

- 3 では、`auditlogs` を B0 から B に移す。
- 失敗したら、**読み取り用が指す A** に戻す。入れ直しの途中だった B0 には戻さない。
- 6 では、A だけでなく、B 以外の世代をすべて消す。

### 従来の構成からの初回

3 の操作だけが変わる。`auditlogs`（と、あれば `auditlogs-tmp`）の `remove_index` と、B への 2 つのエイリアスの追加を、1 回の `_aliases` で行う。A は残らないので、6 で行うことはない（10.2）。

処理中の書き込みがまれに `index_not_found_exception` で失敗するが、change stream が再送する。

### 失敗したとき

```mermaid
flowchart TD
    F[再構築が失敗] --> Q1{auditlogs は B を指しているか}
    Q1 -->|いいえ| D[何もしない。残った B は次の再構築で消す]
    Q1 -->|はい| Q2{A が残っているか}
    Q2 -->|はい| B1[auditlogs を A に戻す] --> B2[その後で B を消す]
    Q2 -->|いいえ 初回| K[B を使い続ける]
    D --> W[警告のフラグは立ったまま]
    B2 --> W
    K --> W
```

- B を消すのは、この巻き戻しで `auditlogs` を B から外したときだけとする。3 の操作が時間切れになっても、Elasticsearch が後から適用することがある。そのとき B を消していると、書き込み先がなくなる。
- 巻き戻したら、マッピングを同期し直す。A には、B の作成時に増えた項目がないことがある。
- 巻き戻しと削除は、必ず別の操作にする。同時に行うと、処理中の書き込みが失敗しうる。
- 巻き戻すと、再構築中の新しい記録は A に入っていない。フラグが立ったままなので、警告で分かる（9.1）。
- 2 つの名前が同じ実体を指すので `isNormalized` は true になり、リビルドのボタンが押せる（9.5）。例外は、途中で落ちた状態から始めた再構築が、切り替えの前に失敗したとき。始める前と同じ未正規化のまま残るので、「正規化」の後に「リビルド」を押す。
- 巻き戻し自体が失敗したら、ログに残し、元のエラーを投げる。プロセスが落ちたときと同じ状態になる。管理者は「正規化」の後に「リビルド」を押して復旧できる。

### 正規化

| | 起動時（`ensureAuditlogIndex`） | 管理画面（`normalizeAuditlogIndices`） |
|---|---|---|
| 実体が 1 つもない | `auditlogs-0` を 2 つのエイリアス付きで作る | 同じ |
| 片方の名前だけがない | もう片方と同じ実体に付ける | 同じ |
| 2 つの名前が別の実体を指す | **何もしない**（再構築中かもしれない） | 残す実体に両方を向けてから、ほかの世代を消す |
| 世代はあるが、どちらの名前もない | 何も作らず、ログに残す | エイリアスのない世代を消し、`auditlogs-0` を作る |
| エイリアスのない世代 | 何もしない | 消す |
| 最後に | マッピングを同期する | 同じ |

- 管理画面で残す実体は、`auditlogs` が実体の名前ならそれ、そうでなければ `auditlogs-alias` が指す世代（入れ直しが済んでいる方）とする。
- 新規の環境の名前を `auditlogs-0` に固定するのは、複数のプロセスが同時に起動しても、作成に成功するのを 1 つだけにするため。失敗した方は、今と同じくログに残す。
- 再構築中に管理画面から正規化されると、B は消える。入れ直しは残った A に入り（または `require_alias` で失敗し）、6 の前の確認で再構築は失敗になる。誤った型のインデックスはできず、警告も残る。
- 正規化が「B はどちらの名前も指していない」と読んだ直後に再構築が B へ切り替えると、書き込み先の B が消える。ごく短い間にしか起きず、再構築は失敗して警告が残るので、受け入れる。

## Requirements Traceability

| Requirement | Summary | Components | Flows |
|---|---|---|---|
| 8.1 | 同期を止めない | 書き込みの停止の削除、AuditlogIndexGeneration | 再構築 3 |
| 8.2 | 記録が欠けない | rebuildAuditlogIndex | 再構築 3〜5 |
| 8.3 | 再構築中も候補を出す | AuditlogIndexGeneration | 再構築 6 |
| 8.4 | 書き込みと衝突しない | AuditlogIndexGeneration | 再構築 2〜3 |
| 9.1 | 失敗の警告が残る | rebuildAuditlogIndex、AuditlogEsSyncStatus | 再構築 1、失敗したとき |
| 9.2 | プロセスの終了でも警告 | rebuildAuditlogIndex、AuditlogEsSyncStatus | 再構築 1 |
| 9.3 | 失敗後も候補を出す | AuditlogIndexGeneration | 失敗したとき |
| 9.4 | 成功で警告を消す | rebuildAuditlogIndex | 再構築 7 |
| 9.5 | 画面からやり直せる | getAuditlogInfoForAdmin、normalizeAuditlogIndices | 失敗したとき、正規化 |
| 10.1 | 移行前も動く | 2 つの名前の維持、ensureAuditlogIndex | 正規化 |
| 10.2 | 初回に移行する | AuditlogIndexGeneration | 従来の構成からの初回 |
| 10.3 | 初回の失敗 | rebuildAuditlogIndex | 失敗したとき |
| 10.4 | 起動が妨げない | ensureAuditlogIndex | 正規化 |

## Components and Interfaces

### AuditlogIndexGeneration（`auditlog-index-generation.ts`）

| Field | Detail |
|---|---|
| Intent | 世代の状態を読み、状態から `_aliases` の操作を組み立てる |
| Requirements | 8.1, 8.3, 8.4, 9.3, 9.5, 10.2 |

状態の読み取りだけが Elasticsearch に触れる。操作の組み立ては純粋関数とし、実行は `ElasticsearchDelegator` が行う。

```typescript
interface AuditlogIndexNames {
  readonly write: string; // 'auditlogs' in production
  readonly read: string; // 'auditlogs-alias' in production
}

interface AuditlogIndexState {
  readonly names: AuditlogIndexNames;
  /** Managed concrete indices, whether or not an alias points at them. */
  readonly indices: readonly string[];
  /** Concrete indices `auditlogs` resolves to (itself in the legacy layout). */
  readonly writeTargets: readonly string[];
  /** Concrete indices `auditlogs-alias` resolves to. */
  readonly readTargets: readonly string[];
}

// Declared narrowly: the ES 8 and ES 9 client types for `_aliases` actions are incompatible.
type AuditlogAliasAction =
  | { add: { index: string; alias: string } }
  | { remove: { index: string; alias: string; must_exist: true } }
  | { remove_index: { index: string } };

declare const readAuditlogIndexState: (
  client: ElasticsearchClientDelegator,
  names: AuditlogIndexNames,
) => Promise<AuditlogIndexState>;
declare const isAuditlogIndexNormalized: (state: AuditlogIndexState) => boolean;

declare const buildSwitchActions: (state: AuditlogIndexState, newIndex: string) => AuditlogAliasAction[];
declare const buildFinishActions: (state: AuditlogIndexState, newIndex: string) => AuditlogAliasAction[];
declare const buildRollbackActions: (state: AuditlogIndexState, newIndex: string) => AuditlogAliasAction[];
declare const buildNormalizeActions: (state: AuditlogIndexState) => AuditlogAliasAction[];
```

- **Preconditions**: 各関数には、直前に読み直した状態を渡す。
- **Postconditions**: 行うことがなければ空の配列を返す。呼び出し側は、空なら `_aliases` を呼ばない。
- **Invariants**:
  - エイリアスを外す操作には、必ず `must_exist: true` を付ける。付けないと、応答が 200 でも `add` だけが適用され、書き込み用エイリアスが 2 つの実体を指して、以降の書き込みがすべて失敗する。
  - 世代を消すのは、直前に読み直した状態でどちらの名前も指していないとき、または同じ操作で名前を別の世代に移すときだけとする。
  - 書き込み先の実体の `remove_index` を含むのは、従来の構成からの初回だけとする。
  - 世代と `-tmp` の名前は `names.write` から作る。名前をこのファイルに固定しない。
  - 状態は `<names.write>*` のエイリアスの一覧から読み、扱う名前（「名前と構成」を参照）に絞る。

### ElasticsearchDelegator（変更）

| メソッド | 約束 |
|---|---|
| `rebuildAuditlogIndex(option)` | 引数・戻り値・イベントは変えない。成功したときだけ警告のフラグを消す。失敗したら、できる範囲で巻き戻してから元のエラーを投げる |
| `ensureAuditlogIndex()` | `init()` から呼ぶ。足りないものを足すだけで、消したり移したりしない |
| `normalizeAuditlogIndices()` | 管理画面から呼ぶ。2 つの名前を 1 つの実体にそろえる |
| `getAuditlogInfoForAdmin()` | 応答の形は変えない。`indices` と `aliases` は、扱う実体をすべて返す |
| `bulkSyncAuditlogs(...)` | 変えない。`require_alias` は付けない（従来の構成で失敗するため） |

再構築の後の片付けは手順の中で済むので、`finally` での正規化はしない。

## Error Handling

| 失敗 | 扱い | 管理者に見えるもの |
|---|---|---|
| フラグを立てられない | インデックスに触れずに失敗 | 失敗の通知 |
| 世代を作れない（権限不足など） | 切り替えずに失敗 | 失敗の通知、警告 |
| 入れ直し中の失敗 | 巻き戻す（初回は B を使い続ける） | 失敗の通知、警告 |
| プロセスの終了 | 別の世代を指したまま残る | 警告、未正規化の表示 |
| 同じプロセスで再構築が動いている | 何もせずに失敗し、ログに残す | 受け付けの通知（応答は 200 のまま）と、動いている再構築の進み具合 |
| 切り替え中の書き込みの失敗 | change stream が再送する | なし |

## Testing Strategy

### 単体テスト（`auditlog-index-generation.spec.ts`）
- 「名前と構成」の 4 つの状態それぞれの `isAuditlogIndexNormalized`（9.5、10.1）
- 切り替え・完了・巻き戻し・正規化の操作を、新しい構成と従来の構成で組み立てる（8.3、10.2）
- 名前の似た別のインデックス（`auditlogs-backup` など）を操作に含めない

### 単体テスト（`elasticsearch.spec.ts`、`auditlog-changestream.spec.ts`）
- フラグを立てられないとき、Elasticsearch に触れずに失敗する（9.1）
- 入れ直しの失敗で、フラグが立ったまま、巻き戻し、失敗のイベント、元のエラーの順に進む（9.1、9.3、9.5）
- 成功したときだけフラグが消える（9.4）
- 切り替えが時間切れの後に適用されても、書き込み先が残る（8.2）
- 完了の直前に書き込み先が移されると、再構築は失敗し、警告が残る（9.1）
- 再構築中の 2 つ目の再構築は、1 つ目に影響せずに失敗する
- ページの正規化と再構築の既存のテストが、変更なしで通る

### 統合テスト（実際の Elasticsearch。CI の 8.19 と 9.3 の両方）
- 従来の構成から再構築し、2 回目も再構築できる。どちらも `endpoint` が `keyword` のままである（8.4、10.2）
- 書き込みを続けながら再構築し、再構築の前と最中の記録がどちらも検索できる（8.1、8.2）
- 入れ直しの途中で、再構築の前からある候補が検索できる。失敗させた後も同じである（8.3、9.3）
- 初回の再構築を失敗させた後、再構築をやり直せる（10.3）
- 再構築の途中で `ensureAuditlogIndex` を呼んでも、再構築が成功する（10.4）
- 再構築の途中で落ちた状態を作り、正規化の後に再構築できる。正規化せずに再構築しても成功し、失敗させると読み取り用の世代に戻る（9.2、9.5）
- 再構築の途中で正規化すると、再構築は失敗し、誤った型のインデックスができない

`.env.test` は開発用と同じ検索サーバーを指し、ほかの統合テストも `auditlogs` を使う。開発用のデータを消さず、テストどうしが干渉しないように、テストごとに固有の名前を `AuditlogIndexNames` で渡し、終わったら自分が作った実体だけを消す。開発サーバーの片付けに巻き込まれないように、`auditlogs-<数字>` に一致しない名前にする。

### 手動の確認
- 管理画面で、失敗の後に画面を開き直しても警告が残り、再構築の成功で消える（9.1、9.4）

## Migration & Rollout

- アップグレードの時点では何も変わらない。最初の再構築で移行する。
- 再構築は、すべてのプロセスをアップグレードしてから行う。古いバージョンの再構築は、`auditlogs` がエイリアスになった後は動かない。
- 移行した後に古いバージョンへ戻すと、管理画面は未正規化と表示し、再構築もできない。戻す場合は、検索サーバーの監査ログのインデックスを手で消してから起動する。
- 本 spec は、`feat/179911-url-fuzzy-search` が `master` に入る前にマージする。先にリリースされると、`AuditlogEsWritePause` のコレクションが利用者の環境に作られ、消す migration が必要になる。
- リリースノートに次を書く: 初回の再構築の間は候補の一部が出ないこと、検索サーバーの権限を名前で絞っている環境では `auditlogs*` への権限が要ること。
