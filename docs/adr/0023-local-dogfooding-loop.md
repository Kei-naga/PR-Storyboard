# ADR-0023: ドッグフーディングでは、作業中のエージェントがボードを書いて手元から公開する

- ステータス: Accepted
- 日付: 2026-12-20

## 文脈

ADR-0022 は、#83 の最小の自動配信を GitHub Pages と Actions Artifact で作ると決めた。その時点では、narrative も GitHub Actions の中で公式のエージェント Action（ADR-0006）に書かせる想定だった。

しかし、Action の中の AI は PR の差分と説明しか知らない。PR を作ったエージェントは、なぜその変更をしたか・何を試して何をやめたかを会話の文脈として持っている。後から別の実行で読み直すと、その文脈が落ちる。ボードの中心は振る舞いと目的の突き合わせ（ADR-0002）なので、目的の文脈が落ちることの損失が大きい。

また、Action で AI を回すには、シークレットの登録と実行ごとの費用が要る。

## 決定

- **narrative は、PR を作った手元のエージェントが MCP の手動生成（ADR-0008）で書く。** #83 では CI で AI を呼ばない。ADR-0006 の自動生成は #51 として残す。
- **公開も手元で行う。** CI のワークフローは足さない。
  - `pr-storyboard publish --target github-pages --push` が、使い捨ての worktree に Pages のブランチ（既定は `gh-pages`）を取り出し、`pr-<番号>/` にボードを置いて commit・push する。ブランチがなければ、ソースを含まない orphan として始める。push で競合したら、新しい先端からやり直す。
  - `pr-storyboard comment` が、PR の sticky コメント（ADR-0002 の要旨・注意シグナル・リンク・対象 SHA）を作成・上書きする。
  - 公開に使う HTML は、検証した `board.json` から描き直す。
  - 認証は、利用者の git と `gh` の認証を使う。外部への書き込みは決定的な CLI が行い、エージェントがそれを実行するたびに利用者のクライアントの権限確認を通る（ADR-0003 の手動生成の例外）。
- **きっかけは Claude Code の PostToolUse フックが作る。**
  - `git push` か `gh pr create` が成功し、そのブランチに open な PR があり、その head の SHA のボードが `.storyboard/` にまだないとき、生成と公開の手順を `additionalContext` でエージェントに渡す。
  - フック自身は AI を呼ばず、公開もしない。PR がない・閉じている・ボードがある・`gh` が使えないときは何も出さない。
- **MCP サーバは `.mcp.json` で登録し、起動のたびに作業中のチェックアウトからビルドする。** 作業中のブランチのコードでボードを作ることが、そのままドッグフーディングになる。
- `actions-artifact` アダプタは、Artifact に置くファイルを並べるところまで作る。Private リポジトリ向けの CI からの配信（ADR-0022 の 2）で使う。

## 結果

- ADR-0022 の公開方式のロードマップと優先度は変わらない。変わるのは、#83 で narrative を書く場所と、Pages に公開する主体（Actions ではなく手元）だけである。
- ボードは、エージェントが作った PR にだけ付く。人が手で push した PR には付かない。人が作った PR にも付けたくなったら、CI からの事実のみ版の配信を、別の判断として足す。
- Pages の有効化（`gh-pages` ブランチからの配信）は、リポジトリの設定で一度だけ行う。
- 手順の正本は、`.claude/hooks/storyboard-on-push.mjs`・`scripts/storyboard-mcp.mjs`・`src/core/publish/` である。
