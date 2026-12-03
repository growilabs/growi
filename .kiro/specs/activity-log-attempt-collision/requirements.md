# Requirements Document

## Project Description (Input)
`activity-log` spec の amend spec。

**誰が困っているか**: 監査ログ（activities）で操作の記録を確かめる管理者と、失敗したリクエストの記録（`ACTION_UNSETTLED`）を前提にする機能やテスト。

**今の状況**: activities コレクションには、利用者・target・action・createdAt の組み合わせに一意索引 `user_1_target_1_action_1_createdAt_1` がある。同じ利用者が、target なし（または同じ target）・同じ action で、到着時刻が同じミリ秒になる別々のリクエストを送ると、2 件目の記録が重複エラー（P2002）で弾かれる。`recordFailsafeAttempt` はすべての P2002 を「同じ id がすでに書き込み済み」とみなして黙って捨てるため、2 件目の `ACTION_UNSETTLED` 行はログも残さずに失われる。settle 側の `createByParameters` も同じ索引で記録を失いうる（こちらは P2002 の扱いがない）。`activity-log` の design.md（558 行目付近）は「unique index は id 事前採番で意味が変わらない」としており、この重なりを想定していない。同じミリ秒に 4 件の失敗リクエストを送る change-proposal の `write-routes.integ.ts`「identical 404」テストが、手元で 31 回中 3 回時間切れになる真因がこれ（失われた行を待ち続ける）。索引は 2021 年の activity モデル作成時からあり、一意にした理由の記録はない。

**何を変えたいか**: 別々のリクエストの記録が、到着時刻が重なっても失われないようにする。同じ id の二重書き込み（settle と finalizer の競合）を防ぐ仕組みは保つ。推奨案は、migrate-mongo の migration で索引を一意でない索引に変え、`schema.prisma` の `@@unique` を `@@index` に合わせること。再現テスト（`record-failsafe-attempt.integ.ts` に、同じ利用者・同じ時刻の失敗 2 件が 2 行とも残ることを確かめるケース）は作成済みで、現状は毎回失敗する。

## Introduction

`activity-log` の Requirement 4.1 は、失敗・中断した更新系リクエストごとに試行記録を残すことを求めている。ところが今は、同じ操作者の別々のリクエストが「同じ対象・同じ操作・同じ時刻（ミリ秒）」で重なると、記録の保存先にある「この 4 つが同じ記録は 1 件まで」という制約に弾かれ、2 件目以降の記録がログも残さずに失われる。記録が確定した操作（承認など）の記録も、同じ条件で失われうる。

この spec は、到着時刻が重なった別々の操作の記録を失わないようにする。あわせて、1 つのリクエストの記録が二重に作られない仕組み（確定した記録と失敗時の試行記録が競合したときに 1 件にまとめる仕組み）は今のまま保つ。

## Boundary Context

- **In scope**:
  - 同じ操作者・同じ対象・同じ操作・同じ時刻で重なった、別々のリクエストの試行記録を 1 件ずつ残す。
  - 同じ条件で重なった、別々の操作の確定した記録を 1 件ずつ残す。
  - 記録を書き込めなかったときに、黙って捨てずに運用者が気づける形で残す。
  - 既存の環境を更新したときにも、新規インストールと同じ挙動にする。
- **Out of scope**:
  - すでに失われた記録の復元（元の情報が残っていないため不可能）。
  - どの操作を記録対象にするか（記録ゲート）の判断と、`addActivity` をルートのどこに置くかの規約。
  - 試行記録や確定した記録に何を書くか（記録の中身）、監査ログ画面での表示。
  - 保持期間（TTL）の変更。
  - change-proposal の `write-routes.integ.ts` の変更。このテストは正しい内容を確かめており、本 spec の修正で間欠的な時間切れが止まることを確かめるだけに使う。
- **Adjacent expectations**:
  - 修正の対象は `activity-log` の契約（Requirement 4.1 を満たす前提として design が置いていた「記録の保存先の制約は、別々のリクエストの記録を妨げない」という見立て）である。完了後、この spec の内容は `activity-log` に書き戻して削除する（`.claude/rules/spec-lifecycle.md`）。
  - 監査ログの一覧・絞り込み・通知・貢献度の集計は、記録の行を読むだけの既存機能であり、本変更でそれらの使い方は変わらない。

## Requirements

### Requirement 1: 時刻が重なった別々の操作の記録を失わない

**Objective:** 監査・コンプライアンス対応を行う GROWI 管理者として、同じ操作者が同じ時刻に複数のリクエストを送っても、そのすべての記録を監査ログで確かめたい。並行に送られたリクエスト（スクリプトによる連続操作や、公開エンドポイントへの集中的なアクセスを含む）を事後に漏れなく追跡するため。

#### Acceptance Criteria
1. When 同じ操作者（未ログインを含む）の別々の更新系リクエストが、同じ対象（対象なしを含む）について、同じ時刻（ミリ秒単位）に届いて失敗・中断で終了した場合, the Activity Log System shall それぞれのリクエストの試行記録を 1 件ずつ監査ログに保持する。
2. When 同じ操作者の別々の操作が、同じ対象・同じ操作として記録対象と確定し、それぞれの記録時刻が同じ（ミリ秒単位）になった場合, the Activity Log System shall それぞれの操作の記録を 1 件ずつ監査ログに保持する。
3. If 試行記録または確定した記録を書き込めなかった場合, the Activity Log System shall その記録を黙って捨てず、どのリクエストの記録が失われたかを運用者がサーバーログで確かめられる形で残す。

### Requirement 2: 1 つのリクエストの記録を二重に作らない

**Objective:** 監査ログを読む GROWI 管理者として、1 つのリクエストについては記録が 1 件だけであってほしい。同じ操作が 2 回行われたように見える誤った記録を避けるため。

#### Acceptance Criteria
1. When 1 つのリクエストの操作が記録対象と確定して記録され、かつ同じリクエストが失敗・中断としても終了した場合, the Activity Log System shall そのリクエストの記録を確定した記録の 1 件だけ保持し、試行記録を追加しない。
2. The Activity Log System shall 1 つのリクエストについて同じ記録を 2 件以上保持しない。

### Requirement 3: 既存環境への適用

**Objective:** GROWI を運用する管理者として、更新するだけでこの修正が効き、それまでの監査ログはそのまま残ってほしい。監査の記録を途切れさせないため。

#### Acceptance Criteria
1. When 既存の GROWI 環境を本変更を含む版に更新した場合, the Activity Log System shall 更新前に保持していた監査ログの記録を変更・削除せずに残す。
2. When 既存の GROWI 環境を本変更を含む版に更新した場合, the Activity Log System shall 更新後に行われた操作について、新規インストールした環境と同じく Requirement 1 と Requirement 2 を満たす。
3. The Activity Log System shall 監査ログの一覧・絞り込みで得られる結果を、本変更で記録が失われなくなった分を除いて変えない。
