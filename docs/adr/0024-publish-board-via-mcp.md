# ADR-0024: 手元での公開は MCP の `publish_board` で行う

- ステータス: Accepted
- 日付: 2026-12-20
- ADR-0023 の「公開も手元で行う」と「きっかけは Claude Code の PostToolUse フックが作る」のうち、公開の手段とフックの指示を置き換える

## 文脈

ADR-0023 では、手元での公開を CLI（`pr-storyboard publish --target github-pages --push` と `pr-storyboard comment`）で行い、フックがエージェントにその CLI を叩くよう指示していた。

しかし ADR-0008 は、手元での公開を「MCP のツールで、利用者が承認したときだけ動く」としている。CLI を叩く指示には次の問題もあった。

- `render_board` が返した `boardPath` を、エージェントが CLI に受け渡す必要がある。
- `dist/` にビルド済みであることを前提にしている。
- フックが「`storyboard` prompt に従う」と指示していたが、MCP の prompt は利用者がスラッシュコマンドで呼ぶもので、エージェントは自分で読み込めない。

## 決定

- **MCP サーバに `publish_board(pr, repo?, language?)` を足す。**
  - PR の今の head の SHA で保存済みのボードを探し、`verifyPublishableBoard` で検証し、HTML を描き直して `pushToGitHubPages` で Pages に置き、`upsertStickyComment` で sticky コメントを作成・上書きして、URL を返す。中身は `src/core/publish/` を CLI と共有する。
  - 保存済みのボードがなければ何も書き込まず、`render_board` を先に呼ぶよう返す。
  - 保存済みのボードが別の PR・別の SHA のものなら、何も書き込まない（ADR-0003。手元の `board.json` も信頼しない）。
  - 公開に使う clone の `origin` の push 先（`pushurl` があればそのすべて、なければ `url`）が PR のリポジトリだけでなければ、何も書き込まない。フォークや別のリポジトリの Pages にボードを置かないためである。
  - 外部に書き込むツールなので、`readOnlyHint: false`・`openWorldHint: true` を宣言する。利用者の承認は、クライアントのツール実行の権限確認で取る。
  - 既定では公開のたびに承認を求める。常時承認にするかは利用者が自分の設定（Claude Code なら `permissions.allow` に `mcp__pr-storyboard__publish_board`）で選ぶ。リポジトリにコミットする設定では許可しない。
  - 公開の手段（git の clone とコメントの書き込み先）を渡されたサーバだけが、このツールを出す。CLI の `mcp` は常に渡す。GitHub の認証は、最初に公開するときに解決する。
- **フックは「`pr-storyboard` の MCP ツールでボードを作って公開する」とだけ指示する。** `get_pr_facts`・`get_board_schema`・`render_board`・`publish_board` を順に呼ばせる。`boardPath` の受け渡し、`dist/` の前提、prompt への言及はなくす。
- CLI の `publish` / `comment` は、CI から配る場面（ADR-0022 の Private 向け）のために残す。

## 結果

- 公開の手順は MCP サーバの中にまとまり、エージェントはパスやビルド成果物を気にしなくてよい。
- 公開の権限確認は、CLI の実行（Bash）ではなく MCP ツールの実行として利用者に出る。
- 手順の正本は、`.claude/hooks/storyboard-on-pr-create.mjs`・`src/mcp/server.ts`・`src/core/publish/` である。
