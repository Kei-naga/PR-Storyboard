# ADR-0015: Safety Gate は書き込み先を含むチェックアウトから判定し、シェル変数を展開する

- ステータス: Accepted
- 日付: 2026-12-16

## 文脈

Safety Gate（ADR-0012）は、書き込み先を `CLAUDE_PROJECT_DIR` からの相対パスにして、`.claude/settings.json` の `permissions.ask` と照らし合わせていた。

- Claude Code のデスクトップアプリは、セッションを `.claude/worktrees/<name>/` のワークツリーで動かすことがある。このときもフックに渡る `CLAUDE_PROJECT_DIR` は本体のルートなので、ワークツリー内のすべての書き込みが `Edit(/.claude/**)` に当たり、承認を求めていた（#76）。
- シェルコマンドの書き込み先にあるシェル変数（`"$D/x"`）を展開せず、文字どおりのパスとして判定していた。そのため scratchpad への書き込みに承認を求める一方で、`P=.claude/settings.json; echo x > "$P"` のような保護対象への書き込みは素通りしていた（#77）。

## 決定

- **判定の基準は、書き込み先を含むチェックアウトのルートにする。**
  - 書き込み先から `CLAUDE_PROJECT_DIR` まで親をたどり、最初に `.git` を持つディレクトリをルートとする。見つからなければ `CLAUDE_PROJECT_DIR` をルートとする。
  - ワークツリーの中でも、そのワークツリー自身の `.claude/**`・`oracles/**`・`scripts/**` などは引き続き承認を求める。本体のファイルと、本体から見たワークツリーのディレクトリそのもの（`.claude/worktrees/<name>`）も同じ。
  - 保護対象の一覧は、本体の `.claude/settings.json` から読む。フックを動かしている設定がそれだからである。
  - 再帰的な削除は、本体に加えて、セッションが動いているワークツリーとその `.git` も止める。
  - `.claude/worktrees/<name>/` という置き場所を特別扱いする案は採らない。ワークツリーの置き場所がツールごとに違っても、同じ規則で判定できるからである。
- **シェル変数は、シェルと同じように展開する。**
  - 同じコマンドの中で代入した変数（`D=...;`、`export D=...`、`D+=...`、PowerShell の `$d = '...'`）と、フックが受け取った環境変数を展開する。シングルクォートとエスケープの中の `$` は展開しない。`P=x cmd` のようにそのコマンドにだけ効く代入は、あとのコマンドの展開に影響させない。
  - 値が分からない展開（コマンド置換、未設定の変数、`$_` のような特殊変数）を含むパスは判定しない。資格情報のファイル名だけは引き続き止める。
  - 分からないパスに承認を求める案は採らない。`D=$(mktemp -d); rm -rf "$D"` のようなよくある書き方で、確認が増えるからである。Safety Gate が防ぐのは、うっかり品質基準を緩めることであり、意図的なすり抜けではない。後ろには Stop フックと CI がある。

## 結果

- 正本は `.claude/hooks/safety-gate.mjs` と、同じ規則を Antigravity 固有の保護対象に使う `.agents/hooks/safety-gate.mjs`。振る舞いの検査は `tests/acceptance/harness/safety-gate.test.ts` と `tests/acceptance/harness/antigravity-hooks.test.ts`。
- `CLAUDE_PROJECT_DIR` の外にあるワークツリーは、これまでどおり判定しない。
