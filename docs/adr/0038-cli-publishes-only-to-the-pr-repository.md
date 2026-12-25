# ADR-0038: CLI の `publish --push` も、PR のリポジトリにだけ push する

- ステータス: Accepted
- 日付: 2026-12-26
- ADR-0024 の `publish_board` の push 先の確認を、CLI にも広げる

## 文脈

`publish_board` は、`origin` の push 先が PR のリポジトリだけでなければ何も書き込まない（ADR-0024）。CLI の `publish --target github-pages --push` にはこの確認がなく、別のリポジトリの clone で動かすと、その `gh-pages` にボードを push していた。公開範囲の確認（ADR-0030）は PR のリポジトリに対して行うので、これを止められない。

## 決定

- **CLI の `--push` は、`--remote` で選んだ remote（既定は `origin`）の push 先が PR のリポジトリだけでなければ、何も書き込まずに終了コード 1 で止まる。** 判定は MCP と共有する。
- **別のリポジトリへの `--push` は認めない。** `publish.allow_private_pages` を設定していても同じとする。
- **採らなかった案**
  - オプションや設定で、別のリポジトリへの push を許可する案。必要とする利用者がまだいない。公開範囲の確認も、置き先のリポジトリに対して行うように変える必要がある。

## 結果

- 別のリポジトリにボードを置きたいときは、`--site-dir` で手元のチェックアウトに並べ、利用者が自分で push する。
- remote の URL は、GitHub の通常の HTTPS か SSH の形で書かれている必要がある。トークンを埋め込んだ URL や、SSH のホストの別名は、PR のリポジトリを指していても拒否する。
