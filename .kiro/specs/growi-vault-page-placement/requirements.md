# Requirements Document

## Project Description (Input)
GROWI Vault の管理者と、Vault を clone する利用者は、ページの権限の変更・削除・改名のあとに、読めてはいけない namespace（権限ごとのファイルの置き場）にページのファイルが残ったり、読めるはずのファイルが消えたり古くなったりする問題を抱えている。いまの vault-manager はファイルをパスだけで扱い、どのファイルがどのページのものかを知らないので、apps/app が知らせ・DB・改名の記録から置き場所を推し量って取り除きの指示を出している。判定は apps/app が DB を読んだ時点で行い、適用はその後なので、あいだに別の変更がはさまると古い判定のまま書く。ずれ検出と手動の再同期はファイルを書き足すだけなので、こうした食い違いは Vault を作り直すまで直らない（一覧は GitHub issue #12494）。

この spec では、vault-manager がページの置き場所（namespace とパス）の記録を持ち、指示を適用する時点の DB からページを読んで置き直すようにする。apps/app の指示は「これらのページが変わった」という知らせだけにし、推し量りの仕組み（rename gate、改名をまたいだパスの読み替え、namespace の和からの取り除き、フォルダの移動など）を取り除く。記録と `pages` の全件の突き合わせを vault-manager に持たせ、bootstrap・ずれ検出・手動の再同期を、取り除きを含む修復にする。この spec を入れたバージョンに上げたあとは、管理者が Vault を作り直すまで Vault を動かさない。背景、退けた案、未決の点は [brief.md](./brief.md) にある。

## Requirements
<!-- Will be generated in /kiro-spec-requirements phase -->
