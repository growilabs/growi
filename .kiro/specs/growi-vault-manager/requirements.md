# 要件定義書

## はじめに

`growi-vault-manager` は GROWI Vault 機能における内部実行エンジンである。`apps/app` が書く `vault_instructions` を change stream 経由で受信し、共有ファイルシステム上の git bare repository を namespace 単位で維持する。per-user view ref の合成、`git upload-pack` によるクローン配信、および周期的なメンテナンス（squash / gc）を担うマイクロサービスである。

vault-manager は、GROWI の `pages` と `revisions` を、使う欄だけを宣言した読み取り専用のモデルで読む。ページの DB の記録から配置先（namespace とパスの組）を決める規則、読む人が読める namespace を決める規則、配置先の一覧（`vault_page_placements`）、配置の反映と全件の突合は vault-manager の中で動くが、その約束は `growi-vault-page-placement` が持つ。PAT 認証と、利用者の所属グループを引くことは apps/app が行う。この spec が持つのは、instruction の受け取りと記録、namespace の木の書き込み、ファイルのパスの規則、ビューの合成、クローンの配信、メンテナンス、認証、監視である。

## 境界コンテキスト

- **スコープ内**: `vault_instructions` の change stream 購読、起動時とつなぎ直しのあとの drain、1 本の列での処理、処理済み・諦めたの記録、namespace の木の書き込み（blob/tree/commit + ref）と作り直しで中身を消す手順、ページのパスからファイルのパスを求める規則、per-user view ref の合成とキャッシュ、`git upload-pack` spawn によるクローン/フェッチ配信、周期 squash と git gc の自走スケジューリング、shared secret による service-to-service 認証、health endpoint
- **スコープ外**: PAT 認証・利用者の所属グループを引くこと・監査ログ書き込み（apps/app の責務）、bootstrap 主導・管理 UI（apps/app の責務）、bare repo の delta 圧縮・pack format 実装（git binary に委譲）、git push 受付（将来 spec）、shared secret の発行・rotation 機構
- **スコープ外（growi-vault-page-placement が持つもの）**: 配置先の規則（ページの権限から namespace を決める規則、ゴミ箱・空・リビジョン無しのページを置かないことを含む）、読む人が読める namespace の規則、配置先の一覧（`vault_page_placements`）、配置の反映、突合と作り直し（`vault_reconcile_runs`）、instruction の種類と payload の形、compose-view の依頼の形、Vault の中身の形式のバージョン、配置の指示が失敗したときの再試行の仕方と、再試行の状態（`applyRetry`）の表示
- **スコープ外（指示の処理の失敗）**: 失敗の原因を分類して原因ごとに扱いを変えること、諦めた指示を管理者が手動でやり直す操作、apps/app の管理画面に諦めた指示を表示すること
- **隣接する期待**: apps/app が `vault_instructions` を書き込み（どの操作でどの指示を書くかは `growi-vault-page-placement`）、`growi-vault-gateway` が `compose-view` RPC とクローンの中継を呼び出す。`@growi/core` の型（`packages/core/src/interfaces/vault/`）が両者の契約基盤として機能する。知らせが届かなかったページや、諦めた指示で反映されなかったページは、`growi-vault-page-placement` の定期の全件の突合が反映し直す

---

## 要件

### 要件 1: change stream による instruction 購読と冪等処理

**目的**: システム管理者として、vault-manager が MongoDB の `vault_instructions` コレクションを change stream で購読し、各 instruction を冪等に処理してほしい。これにより at-least-once 配送保証の下で bare repo の namespace state が正確に維持される。

#### 受け入れ基準

1. vault-manager が起動したとき、VaultInstructionWatcher は `vault_sync_state` から resume token を読み込み、change stream の購読を開始する
2. vault-manager が起動したとき、VaultInstructionWatcher は未処理の instruction（`processedAt` と `abandonedAt` がともに null のもの）をすべて、発行時刻（`issuedAt`）、次に識別子の順に drain し、変更漏れを回避する。諦めた instruction（要件 14）は drain の対象にしない
3. change stream で新規 insert イベントを受信したとき、vault-manager は処理の直前に instruction を読み直し、処理済みの instruction と諦めた instruction は再処理しない
4. instruction の処理に成功したとき、vault-manager は `processedAt` を現在時刻に更新し、resume token を `vault_sync_state` に保存する
5. instruction の処理に失敗したとき、vault-manager は、反映する種類（`place-pages`・`reconcile`・`rebuild`）の instruction を growi-vault-page-placement の要件 5.1 に従って再試行し、反映する種類でない instruction と payload の形が違う instruction を要件 15.6 に従って「諦めた」と記録する
6. resume token が期限切れになったとき、VaultInstructionWatcher は drain で未処理の instruction（諦めた instruction を除く）を全件回収することで取りこぼしを防ぐ

---

### 要件 2: 全 instruction 種別の namespace tree 更新

この要件（受け入れ基準 2.1〜2.8）の約束は、growi-vault-page-placement の要件 1.5・2・5.2・7.1 が持つ。commit message の形は、同 spec の design.md の PagePlacer が決める。

---

### 要件 3: ページパスの純関数マッピング

**目的**: 開発者として、VaultPathMapper が pagePath を同一の base filePath に決定論的にマッピングしてほしい。これにより、ファイルのパスがページのパスだけから決まり、ページの DB の記録からいつでも同じパスを求め直せる。配置先の規則（growi-vault-page-placement の要件 1）は、ファイルのパスをこの要件の規則で求める。大文字小文字非区別 fs での大小衝突回避は、ACL merge 後の view 構造に依存するため、純関数 `map()` ではなく per-view の tree 正規化（要件 4）が担う。なお、子を持つページの本文はフォルダの隣の `<name>.md` に置き（`<name>.md` とフォルダ `<name>/` は別名のため衝突しない）、index 化（README.md 集約）は行わない。

#### 受け入れ基準

1. 同一の pagePath を入力したとき、VaultPathMapper は常に同一の base filePath を返す（純関数性・tree state 非依存）
2. GROWI ページパス `/A/B/C` を入力したとき、VaultPathMapper は `A/B/C.md` 形式の filePath を返し、先頭スラッシュを除去して `.md` を付与する
3. Windows 予約文字（`<>:"/\|?*`）、先頭・末尾空白、制御文字を含むページパスを入力したとき、VaultPathMapper はそれらを `%XX` パーセントエンコーディングに変換する
4. Windows 予約ファイル名（CON / PRN / AUX / NUL / COM[0-9] / LPT[0-9]）を含むページパスを入力したとき、VaultPathMapper はその名前の前に `_` プレフィックスを付加する
5. VaultPathMapper は大小衝突回避の suffix を付与しない。`map()` は suffix なしの素の `<encoded-name>.md`（base path）のみを返し、pageId 引数を取らない。大文字小文字非区別 fs での衝突解消は per-view の tree 正規化（要件 4）が担う
6. VaultPathMapper は、親ページの有無や可視性によって filePath を変えない。親ページが存在しないページのパスにも、同じ規則で filePath を返す。ゴミ箱のページを Vault に置かないことは、growi-vault-page-placement の要件 1.3 が持つ
7. この番号の約束は growi-vault-page-placement の要件 2.2・3.1 が持つ。
8. If エンコードしたあとの tree のエントリー名が、tree の読み取りが拒む名前（`.git` とその別名、`.`、`..`）になる場合, VaultPathMapper はその名前の前に `_` を付ける。ページのファイル名は `.md` で終わるので拒まれる名前にならず、対象はディレクトリ名だけになる

---

### 要件 4: per-user view ref の合成とキャッシュ

**目的**: git クライアントとして、`compose-view` RPC によって per-user の view ref が合成され、アクセス可能な namespace の tree が merge されてほしい。これにより各ユーザーは自身の ACL に基づいたページのみを含むリポジトリをクローンできる。

#### 受け入れ基準

1. `POST /internal/compose-view` を受信したとき、ComposeViewController は依頼の読む人の情報（`reader`。利用者 ID と所属グループの ID）から読める namespace を求め、`VaultViewComposer.compose(userId, namespaces)` を呼び出し、`{ viewRef, commitOid }` を返す。依頼の形、読める namespace の規則、形式のバージョンによる断り（409・503）は、growi-vault-page-placement の要件 9.1・9.4・10.1 が持つ
2. VaultViewComposer が `compose` を呼び出したとき、現在の namespace versions を `vault_namespace_state` から読み込み、`vault_user_views` に保存された `sourceVersions` と比較する
3. `sourceVersions` が一致するとき、VaultViewComposer は再合成をスキップして既存の `viewCommitOid` を返す（キャッシュヒット）
4. `sourceVersions` が不一致のとき、VaultViewComposer は変動した namespace の subtree のみ再計算する delta merge を実行し、新しい merged tree を作成する
5. VaultViewComposer が初回 compose（`vault_user_views` に既存なし）を実行したとき、全 namespace を full merge して新しい view ref を作成する
6. 同一 path に複数 namespace からのエントリが衝突するとき、VaultViewComposer は `user-<uid>-only-me` > `group-*` > `restricted-link` > `public` の優先順位で解決する
7. 読む人の情報が受け付けられる形でない（利用者 ID が ObjectId の形の文字列でない場合と、`null` を含む）compose-view の依頼を受信したとき、ComposeViewController は 400 を返してその依頼を拒否し、view ref も `vault_user_views` の記録も作らない。VaultViewComposer が作る view ref は常に `user-<uid>-view` であり、1 本の view は 1 人の利用者にだけ対応する
8. VaultViewComposer が delta merge の base tree が gc により消失していることを検知したとき、full merge にフォールバックする
9. VaultViewComposer は merged tree を生成したのち、その view の最終ファイル構造を確定する **tree 正規化**（大小衝突解消）を実行する。正規化は merged tree の構造のみから決定論的に導出され、reverse-index コレクションを必要としない
10. （大小衝突解消）同一ディレクトリ直下で、小文字化して一致する名前が 2 件以上存在するとき（blob・subtree の双方を対象）、VaultViewComposer は各メンバーの名前に `__<hash8>` suffix を付与して衝突を解消する。`hash8` は当該エントリの suffix 付与前 filePath の SHA-1 先頭 8 文字とする
11. （reactive churn）衝突していたエントリの一方が view から消え、グループのメンバーが 1 件になったとき、VaultViewComposer は残ったエントリの suffix を取り除いて素の名前に戻す。suffix 付与の有無を示す状態は永続化しない
12. （名前の長さの上限）エントリ名が UTF-8 で 255 バイトを超えるとき、VaultViewComposer は拡張子より前の部分を文字の境界で切り詰め、10 と同じ `__<hash8>` suffix を付与して 255 バイト以内に収める。判定は suffix を付けたあとの最終的な名前に対して行う（10 の suffix を付けたことで上限を超える場合も切り詰めの対象になる）。255 バイト以内に収まる名前は一切変更しない

---

### 要件 5: git smart HTTP の lower-half 提供（upload-pack spawn）

**目的**: git クライアントとして、`git clone` / `git fetch` / `git pull` を実行したとき、標準 git プロトコルに従ったレスポンスを受け取り、ページ内容を取得できる。

#### 受け入れ基準

1. `GET /internal/git/info/refs?service=git-upload-pack` を受信したとき、GitProxyController は `GIT_NAMESPACE=<viewRef>` 環境変数を設定した `git upload-pack --stateless-rpc --advertise-refs <repoPath>` を spawn し、stdout を HTTP レスポンスとして返す
2. `POST /internal/git/git-upload-pack` を受信したとき、GitProxyController は `GIT_NAMESPACE=<viewRef>` を設定した `git upload-pack --stateless-rpc <repoPath>` を spawn し、request body を stdin にパイプし、stdout を HTTP レスポンスとして返す
3. git upload-pack を spawn したとき、GitProxyController は vault-manager の Node.js プロセスがメモリを O(1) でのみ消費するよう、stdout を直接 HTTP body にストリーム転送する（フルバッファリングしない）
4. git upload-pack プロセスが起動したとき、GitProxyController は `uploadpack.allowAnySHA1InWant=false`（git のデフォルト）が維持され、namespace 外の OID が直接 fetch されないことを保証する
5. git upload-pack プロセスでエラーが発生したとき、GitProxyController はプロセスを終了させ、エラーをログに記録する
6. `POST /internal/git/git-upload-pack` を受信したとき、GitProxyController は upload-pack を起動する前にクライアントが要求した object の ID を取り出し、`refs/namespaces/<viewRef>/refs/heads/main` からたどれない ID が 1 つでも含まれる場合は、リクエストを upload-pack に渡さず pkt-line 1 本の `ERR` を返して拒否し、拒否をログに記録する。「ビューに無い」場合と「そもそも存在しない」場合で応答の文言は変えない
7. 上記 6 の解析はリクエスト本文の先頭（want 区間）のみを対象とし、読み取った先頭は upload-pack の標準入力にそのまま書き戻す。want 区間が終わらないまま 64 KiB を超えた場合、または protocol v0 の形式として解釈できない場合、GitProxyController はリクエストを拒否する
8. 上記 6 の確認を行うとき、GitProxyController は同一 ID の重複を排除し、異なる ID が 64 件を超えるリクエストは確認せずに拒否し、残った確認は直列に実行する。これによりクライアントが要求件数を増やして vault-manager の処理量を増幅させられないようにする
9. `POST /internal/git/git-upload-pack` を受信したとき、GitProxyController は want 区間から partial clone の絞り込み指定（`filter` 行）を取り出し、サーバが公開した sparse-checkout パターン集合を指す `sparse:oid=<ID>` 以外の指定が 1 つでも含まれる場合は、リクエストを upload-pack に渡さず pkt-line 1 本の `ERR` で拒否し、拒否をログに記録する。この応答には、対応している指定の形を含める
10. vault-manager が起動したとき、公開する sparse-checkout パターン集合を bare repo の blob として書き込み、`refs/vault/sparse-filters/<name>` から参照させる。これにより gc（受け入れ基準 6.4）で削除されず、公開した object の ID が常に解決できる。この ref は `refs/namespaces/` の外に置き、どのビューにも広告されない
11. git upload-pack を spawn するとき、GitProxyController は `uploadpack.allowFilter=true` を設定し、`uploadpack.allowReachableSHA1InWant` は設定しない（git 既定の false を維持する）。これによりクライアントが object を ID で名指しして取得する経路は開かず、絞り込みはサーバ側で完結する方式に限られる

> **注記（2026-07-29）**: 受け入れ基準 9–11 は #11595（clone の転送量を絞る手段が README 通りに動かない）への対応。git の絞り込み指定のうち、除外をサーバ側で適用して 1 リクエストで完結するのは `sparse:oid` だけで、他（`blob:none` 等）はクライアントがファイルの中身を後から ID で名指しして取り直すため、上記 6 の検査と両立しない。実測と案の比較は [`research.md`](./research.md)（Research Log と Decision D・E）、設計は [`design.md`](./design.md) の「転送量を絞る手段」に記録する。

> **注記（2026-07-28）**: 上記 4 の保証は、実際には commit にしか効いていない。ファイル 1 個の中身とディレクトリ 1 個分の一覧は、ビューを越えて取得できる（git 2.49.0 で実測）。承認済みの受け入れ基準 4 はそのまま残し、これを補う検査として 6–8 を追加した。実測結果と設計判断は [`research.md`](./research.md)、検査の位置と内容および残る制約は [`design.md`](./design.md) の「ビュー外 object の要求の拒否」に記録する。

---

### 要件 6: メンテナンス自走スケジューリング（squash + gc）

**目的**: システム管理者として、vault-manager が k8s CronJob や外部スケジューラに依存せず、namespace ref の commit chain と bare repo の object pool を自律的に bounded に保ってほしい。これにより docker-compose 環境と k8s 環境で追加の cron 設定なしに同一動作する。

#### 受け入れ基準

1. vault-manager が起動したとき、VaultMaintenanceScheduler は 5 分間隔で namespace ref の commit 数と経過時間を確認する
2. namespace ref の commit 数が閾値（デフォルト 1000）を超えたとき、または最終 squash から経過時間が閾値（デフォルト 1 時間）を超えたとき、VaultMaintenanceScheduler は対象 namespace を squash する。ただし、前回の squash（まだ squash していなければ最初の commit）の後に書き込みがない namespace は squash しない
3. squash を実行したとき、VaultMaintenanceScheduler は現在の tree OID を取得し、`parents: []` で新しい commit を作成し、namespace ref を上書きし、`vault_namespace_state.version` を 1 に戻す
4. loose object 数が閾値（デフォルト 50,000）を超えたとき、または前回 gc から 24 時間が経過したとき、VaultMaintenanceScheduler は `git gc --prune=2.weeks.ago` を spawn する。このとき ref を `packed-refs` にまとめず、loose ファイルのまま保つ
5. 環境変数 `VAULT_SQUASH_COMMIT_THRESHOLD` / `VAULT_SQUASH_AGE_HOURS` / `VAULT_GC_INTERVAL_HOURS` / `VAULT_GC_LOOSE_OBJECT_THRESHOLD` を設定したとき、VaultMaintenanceScheduler はそれらの値でデフォルト閾値を上書きする
6. 同一 namespace に対する squash と、instruction の処理による書き込み（配置の反映と、作り直しで中身を消す手順）が重なるとき、vault-manager は namespace ごとの排他でそれらを直列化する（他の namespace は blocking しない）。gc は namespace の ref を書き換えないため、直列化の対象としない
7. VaultMaintenanceScheduler が起動したとき、外部の cron job、k8s CronJob、または systemd timer なしに動作する

---

### 要件 7: shared secret による service-to-service 認証

**目的**: セキュリティ担当者として、vault-manager のすべての endpoint が `Authorization: Bearer <secret>` ヘッダによる認証を要求し、apps/app 以外からのリクエストを拒否してほしい。これにより security perimeter が apps/app に集約される。

#### 受け入れ基準

1. `Authorization: Bearer <token>` ヘッダを含むリクエストを受信したとき、SharedSecretAuth は constant-time 比較で token と環境変数 `VAULT_MANAGER_INTERNAL_SECRET` を検証する
2. token が不一致のとき、SharedSecretAuth は 401 Unauthorized を返す
3. `Authorization` ヘッダが存在しないとき、SharedSecretAuth は 401 Unauthorized を返す
4. secret は環境変数からのみ読み込まれ、MongoDB や設定 DB には保存されない
5. SharedSecretAuth の検証は timing attack を防ぐために constant-time 比較を使用する

---

### 要件 8: health endpoint による監視

**目的**: 運用担当者として、vault-manager の health endpoint が MongoDB 接続・change stream・bare repo 到達性を報告してほしい。これにより k8s liveness / readiness probe および監視システムが vault-manager の稼働状態を把握できる。

#### 受け入れ基準

1. `GET /health` を受信したとき、health endpoint は MongoDB 接続・change stream の稼働状態・bare repo ディレクトリの到達性を確認し、200 OK または 503 Service Unavailable を返す
2. MongoDB 接続が失われたとき、health endpoint は 503 を返し、エラー詳細を含む JSON を返す
3. bare repo ディレクトリが到達不能なとき、health endpoint は 503 を返す
4. 全チェックが正常のとき、health endpoint は 200 と `{ status: "ok" }` を返す

---

### 要件 9: bare repo ストレージ抽象化

**目的**: 開発者として、VaultRepoStorage が local fs / NFS / Filestore のいずれの環境でも POSIX semantics に基づいて bare repo の object I/O と ref 操作を提供してほしい。これにより dev 環境と GROWI Cloud 環境で同一のストレージ抽象が機能する。

#### 受け入れ基準

1. vault-manager が起動したとき、VaultRepoStorage はリポジトリが存在しなければ `git init --bare` を実行して初期化する（冪等）
2. blob / tree / commit の書き込み操作を実行したとき、VaultRepoStorage は isomorphic-git の `writeBlob` / `writeTree` / `writeCommit` API を使用してオブジェクトを object pool に書き込む
3. 同一 OID のオブジェクトが既に存在するとき、VaultRepoStorage は書き込みをスキップし（content-addressed no-op）、エラーを発生させない
4. ref 更新を実行したとき、VaultRepoStorage はファイルシステムの atomic rename を使用して ref を更新する（POSIX fs 前提）
5. GCSFuse 等の object storage backed FUSE（random small read 性能不足・ref atomic rename semantics 非保証）は動作保証の対象外とする

---

### 要件 10: アプリケーションスケルトンとデプロイ構成

**目的**: 開発者として、`apps/growi-vault-manager` が Ts.ED ベースで起動し、`apps/pdf-converter` と同等の Dockerfile / docker-compose 統合が提供されてほしい。これにより既存の GROWI Cloud デプロイパターンと整合した運用が可能になる。

#### 受け入れ基準

1. vault-manager アプリを起動したとき、Ts.ED サーバが指定ポート（デフォルト 3001）で HTTP リクエストを受け付ける
2. Dockerfile をビルドしたとき、node.js ランタイムと git binary（v2.30 以上）が同梱された Docker イメージが生成される
3. docker-compose でアプリを起動したとき、vault-manager と apps/app が同一の共有 volume を通じて bare repo にアクセスできる
4. pnpm workspace に `apps/growi-vault-manager` が登録され、Turborepo の `build` / `dev` / `test` タスクが機能する

---

### 要件 11: storage stats RPC（admin UI 観測用）

**目的**: GROWI 管理者として、admin UI から bare repo のストレージ使用状況（namespace 数・合計 commit 数・loose object 数・repo size）を観測できるようにしたい。これにより `vault_namespace_state` の owner 越境を発生させずに、admin UI が必要な観測情報を取得できる。

#### 受け入れ基準

1. `GET /internal/storage-stats` を受信したとき、StorageStatsController は `vault_namespace_state` を集約して `{ namespaceCount, totalCommitCount, looseObjectCount, repoSizeBytes, lastSquashAt, lastGcAt }` を返す。あわせて、諦めた instruction の件数 `abandonedInstructionCount` を返す（要件 16.2）
2. StorageStatsController は SharedSecretAuth middleware を適用し、`Authorization: Bearer <secret>` を要求する
3. `looseObjectCount` および `repoSizeBytes` の取得は bare repo ディレクトリの低コストなファイルシステム操作（`fs.stat` / `git count-objects` 相当）で行い、O(repo size) の重い処理を行わない
4. `lastSquashAt` および `lastGcAt` は `VaultMaintenanceScheduler.getStatus()` の値を返し、未実行時は null を返す
5. ストレージ統計の集計に失敗したとき、StorageStatsController は 500 を返し、エラー詳細をログに記録する

---

### 要件 12: 利用者に対応しない view の起動時の片付け

**目的**: システム管理者として、以前の版が作った、利用者に対応しない共有の view（`anonymous-view`）とその記録が、vault-manager を更新して起動するだけで取り除かれてほしい。これにより、共有の view の履歴に残った過去の内容を、bare repo から取り出せる状態が残らない。

#### 受け入れ基準

1. vault-manager が起動したとき、vault-manager は bare repo の初期化（要件 9.1）の後、sparse-checkout パターン集合の設置（要件 5.10）と instruction の購読（要件 1.1）より前に、管理者の操作なしに `refs/namespaces/anonymous-view/` の ref と HEAD を取り除き、続けて `vault_user_views` の `userId` が null の記録を取り除く
2. `anonymous-view` の ref を取り除くとき、vault-manager は ref が loose ファイルにある場合も `packed-refs` の中にある場合も取り除く
3. `anonymous-view` の ref・HEAD・記録のいずれも存在しないとき、vault-manager は何も変更せず、エラーも出さずに起動を続ける。片付けは毎回の起動で実行する
4. 片付けに失敗したとき、vault-manager は失敗を error ログに残して例外を投げずに起動を続け、次の起動でもう一度取り除きを試みる
5. vault-manager は片付けのために Vault の作り直し（`rebuild`）を必要としない
6. 片付けを実行するとき、vault-manager はほかの namespace（`user-<uid>-view`、`public` などのコンテンツの namespace）とその HEAD、`refs/vault/sparse-filters/` の ref、`userId` が文字列の `vault_user_views` の記録を変えない
7. 片付けの後、vault-manager は、`anonymous-view` の履歴からしかたどれない object を、要件 5.6 の検査によってどの view の clone / fetch にも返さない。これらの object を object pool から消すのは周期 gc（要件 6.4）であり、片付けはその場では消さない

---

### 要件 13: 失敗した instruction の再試行と記録

**目的**: Vault をクローンして読む利用者として、一時的な失敗があっても、instruction が失われず、反映し終えた instruction が正しく記録されてほしい。これにより、一時的な失敗のあとも、Vault が GROWI のページに追いつく。

#### 受け入れ基準

1. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
2. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
3. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
4. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
5. instruction の Vault への反映には成功したが、処理済みの記録に失敗したとき、vault-manager は、反映をやり直さず、処理済みの記録だけを再試行する
6. instruction を再試行している最中、または再試行を待っている最中に停止を求められたとき、vault-manager は、再試行を打ち切って停止し、その instruction を未処理のまま残す
7. 起動したとき、vault-manager は、未処理のまま残っている instruction（諦めた instruction を除く）を発行時刻の順に処理する。そこで失敗した instruction は、起動のあとに届いた instruction と同じく、growi-vault-page-placement の要件 5.1 に従って再試行する

---

### 要件 14: 反映できない instruction を諦める

**目的**: システム管理者として、反映できない instruction（vault-manager が反映しない種類のもの、payload の形が違うもの）が、再起動のたびに流し直されないでほしい。これにより、反映できない 1 件の instruction が、ほかの instruction の処理を妨げなくなる。

#### 受け入れ基準

1. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
2. instruction を「諦めた」と記録するとき、vault-manager は、instruction の種類・試行した回数・最後の失敗の内容・諦めた時刻を、あとから確認できる形で残す
3. vault-manager は、「諦めた」instruction を、「処理済み」の instruction と区別できる形で記録する
4. 起動したとき、vault-manager は、「諦めた」instruction を流し直さない
5. `rebuild` の instruction がそれより前に発行された未処理の instruction を処理済みにすることは、growi-vault-page-placement の要件 7.1 が持つ。このとき vault-manager は、「諦めた」instruction には手を加えない
6. vault-manager は、失敗の原因によって再試行の仕方や諦めるかどうかを変えない

---

### 要件 15: 反映する種類と、そうでない種類の扱い

**目的**: システム管理者として、vault-manager が反映しない種類の instruction や、payload の形が違う instruction が、再試行に時間を使わずにすぐ脇へ除けられてほしい。これにより、古い版が残した instruction や形の壊れた instruction が、ほかの instruction の処理を遅らせなくなる。

#### 受け入れ基準

1. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
2. この番号の約束は要件 15.6 が持つ。
3. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
4. この番号の約束は growi-vault-page-placement の要件 5.1 が持つ。
5. instruction の再試行が長引いているとき、vault-manager は、管理者が気づけるように、再試行を続けていることをエラーとして繰り返し知らせる。ただし、再試行のたびに知らせて記録を埋め尽くすことはしない
6. vault-manager が反映する種類（`place-pages`・`reconcile`・`rebuild`）でない instruction、または payload にその種類に要るものが欠けている instruction を受け取ったとき、vault-manager は、再試行をせずにその instruction を「諦めた」と記録し、後続の instruction の処理を続ける。payload が欠けた `reconcile`・`rebuild` の突合の記録の扱いは、growi-vault-page-placement が持つ

---

### 要件 16: 「諦めた」instruction を管理者が確認できる

**目的**: システム管理者として、Vault に反映されなかった instruction があることと、その内容を知りたい。これにより、Vault の中身が GROWI とずれている可能性に気づき、再同期などの対処を判断できる。

#### 受け入れ基準

1. instruction を「諦めた」と記録したとき、vault-manager は、その instruction の識別子・種類・試行した回数・最後の失敗の内容を、エラーとして 1 回知らせる
2. vault-manager が状態の統計を返すとき、「諦めた」instruction の件数を含める
3. vault-manager は、「諦めた」instruction の記録を、管理者が確認できるだけの期間は消さずに保つ

---

### 要件 17: 以前の版が残した、失敗した instruction の扱い

**目的**: システム管理者として、vault-manager を更新したとき、以前の版で失敗したまま残っている古い instruction が流し直されないでほしい。これにより、更新の直後の起動で、古い instruction が新しい内容を上書きすることがなくなる。

#### 受け入れ基準

1. 起動したとき、vault-manager は、以前の版で 1 回以上失敗して未処理のまま残っている instruction を流し直さず、「諦めた」instruction として扱う
2. 起動したとき、vault-manager は、以前の版のときに発行され、まだ 1 回も試行されていない未処理の instruction を、発行時刻の順に処理する
3. vault-manager は、再試行の最中に停止して未処理のまま残った instruction（要件 13.6）を、17.1 の対象にせず、次の起動で流し直す

---

### 要件 18: instruction を受け取る接続が切れたらつなぎ直す

**目的**: システム管理者として、instruction を受け取る接続（change stream）でエラーが起きても、vault-manager を再起動せずに instruction の処理が再開されてほしい。これにより、一時的な接続のエラーのあとで、Vault の同期が止まったままになることがなくなる。

#### 受け入れ基準

1. instruction を受け取る接続でエラーが起きたとき、vault-manager は、接続をつなぎ直す。開いた直後に壊れる接続が続けて起きているときは、つなぎ直しの前に間隔を空ける
2. つなぎ直しに失敗したとき、vault-manager は、つなぎ直しが成功するか停止を求められるまで、間隔を空けてつなぎ直しを続ける
3. つなぎ直しに成功したとき、vault-manager は、接続が切れていた間に発行された instruction を含めて、未処理の instruction（諦めた instruction を除く）を発行時刻の順に処理し、どの instruction も取りこぼさない
4. つなぎ直しの前後で同じ instruction を 2 回受け取ったとき、vault-manager は、処理済みの instruction と諦めた instruction を再び処理しない
5. つなぎ直しのあとも、vault-manager は、instruction を 1 件ずつ、1 本の列で処理する。失敗した instruction を待ってから列の最後へ積み直す扱い（growi-vault-page-placement の要件 5.1）は、つなぎ直しの前後で変わらず、同じ instruction を列に 2 つ入れない
6. 接続のエラーが起きたときと、つなぎ直しが長引いているとき、vault-manager は、管理者が気づけるようにエラーとして知らせる。ただし、つなぎ直しのたびに知らせて記録を埋め尽くすことはしない。接続が開いた直後に壊れることが続けて起きた場合は、続けて起きた切断のうち 1 回目と、以後 20 回ごとだけをエラーとして知らせる
7. つなぎ直しを待っている最中に停止を求められたとき、vault-manager は、つなぎ直しを打ち切って停止する
