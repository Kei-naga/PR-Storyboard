# Behavvy

[English](README.md) | **日本語**

Behavvy は、PR で変わった振る舞いが目的に沿っているかを確かめるためのボードを 1 枚作ります。差分を読む前に、変更の良し悪しを判断できます。

ボードの文章は、あなたが使っている AI コーディングエージェントが MCP サーバを通して書きます。Behavvy は、事実を集め、エージェントが書いた内容をスキーマで検証し、1 つの HTML ファイルに描画します。Behavvy のサーバはなく、AI の API キーを別に用意する必要もありません。

![PR のボード。見出し、注意が要る点の件数、変更の理由と内容の要約、根拠を添えた変更前後の比較が並ぶ](docs/images/sample-board.png)

このリポジトリの [#144](https://github.com/Kei-naga/behavvy/pull/144) のボードの先頭部分を、英語に訳したものです。[公開しているボード](https://kei-naga.github.io/behavvy/pr-144/)（日本語）は、実際に操作できます。

## ボードで分かること

- **目的と振る舞いの対応。** なぜ変更したのか、それぞれの振る舞いが前後でどう変わったのか。
- **テストの裏付けがあるものと、ないもの。** 振る舞いの変化ごとに、エージェントが見つけたテストを示します。なければ、ないと示します。
- **人が見るべき場所。** リスクのシグナルと、PR の説明とコードの食い違い。
- **事実と推測の区別。** PR から計算したものと AI が書いたものを、ラベルで分けます。AI が書いたものには、根拠にしたファイルと行も示します。

ボードは PR を承認せず、点数も付けません。考え方は [docs/CONCEPT.md](docs/CONCEPT.md) にあります。

## 使い始める

必要なもの:

- Node.js 22（22.13 以降）、24、または 26 以降
- GitHub 上のリポジトリ
- 環境変数 `GITHUB_TOKEN` か `GH_TOKEN` に入れた GitHub のトークン、または `gh auth login` でログイン済みの [GitHub CLI](https://cli.github.com/)

動作を確かめたのは Claude Code だけです。ボードのツールは標準の MCP なので、ほかの MCP クライアントでも使える見込みですが、まだ確かめていません（[#39](https://github.com/Kei-naga/behavvy/issues/39)）。

### 1. 手元でボードを作る

リポジトリのルートの `.mcp.json` に、サーバを追加します。

```json
{
  "mcpServers": {
    "behavvy": {
      "command": "npx",
      "args": ["-y", "behavvy@0.1.0-beta.0", "mcp"]
    }
  }
}
```

ボードは `.behavvy/` に保存されるので、`.gitignore` に足します。

```gitignore
.behavvy/
```

Claude Code を再起動してサーバを承認し、ボードを頼みます。

> PR 123 の Behavvy のボードを作って。

エージェントが HTML ファイルのパスを返すので、ブラウザで開きます。この時点では、GitHub には何も書き込みません。

### 2. PR で共有する

エージェントに公開を頼みます。

> PR 123 のボードを公開して。

ボードを `origin` の `gh-pages` ブランチに push し、リンクを載せたコメントを PR に付けます。もう一度公開すると、同じページと同じコメントを更新します。

`gh-pages` ブランチは、初めて公開したときに作られます。その後で一度だけ、GitHub Pages を有効にしてください。**Settings → Pages** で **Deploy from a branch** を選び、`gh-pages` と `/ (root)` を指定します。

公開する前に、次の点に注意してください。

- **リポジトリが Private でも、Pages は誰でも見られる場合があります。** そのため、GitHub で Public と確かめられないリポジトリからは公開しません。それでも公開するときは、`publish.allow_private_pages` を設定します（[設定](#設定)）。
- **すでに GitHub Pages を使っている場合**、ボードが表示されるのは、サイトを `gh-pages` から配信しているときだけです。Behavvy はそこに `pr-<番号>/` ディレクトリと `.nojekyll` ファイルを足します。`.nojekyll` があると、サイト全体で Jekyll が無効になります。

### 3. 任意: Claude Code が PR を作るたびに、ボードも作る

`.claude/settings.json` にフックを追加します。Claude Code が `gh pr create` を実行すると、フックがボードの作成**と公開**を促します。先に手順 2 を済ませてください。フックには GitHub CLI が必要です。

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "if": "Bash(gh pr create *)",
            "command": "npx -y behavvy@0.1.0-beta.0 hook pr-create",
            "timeout": 60
          }
        ]
      },
      {
        "matcher": "PowerShell",
        "hooks": [
          {
            "type": "command",
            "if": "PowerShell(gh pr create *)",
            "command": "npx -y behavvy@0.1.0-beta.0 hook pr-create",
            "timeout": 60
          }
        ]
      }
    ]
  }
}
```

この方法が使えるのは Claude Code だけです。

## 設定

設定しなくても使えます。変えたいときは、リポジトリのルートに `.behavvy.yml` を置いて必要な項目だけを書き、MCP サーバを再起動します。パスは glob で書きます。

```yaml
# ボードの見出しやラベルの言語。en（既定）か ja。
language: en

noise:
  # ボードの対象から外すファイル。ロックファイルや生成ファイルは、書かなくても外れる。
  extra:
    - "examples/**"

risk:
  # 変更されたら必ず認証・権限のシグナルを出すファイル。
  auth_paths:
    - "src/accounts/**"
  # 公開 API を export しているファイル。ここの export が変わるとシグナルを出す。
  public_api_paths:
    - "src/index.ts"
  # あるディレクトリが別のディレクトリを新しく import したら、シグナルを出す。既定では出さない。
  module_dependencies: true

limits:
  # 変更行数がこれを超えると、AI の文章を載せず、事実だけのボードにする。
  max_changed_lines: 20000

publish:
  # リポジトリが Public でなくても GitHub Pages に公開する。既定では公開しない。
  allow_private_pages: false
```

## まだできないこと

- **人が作った PR に、自動でボードを付けること。** フックの対象は、Claude Code が作った PR だけです。それ以外は、エージェントにボードを頼んでください。
- **push のたびに更新すること。** ボードは 1 つのコミットについて書かれています。push した後は、新しいボードを頼んでください。
- **Private リポジトリから、既定のまま公開すること。** [手順 2](#2-pr-で共有する) を見てください。
- **GitHub 以外のホスティングサービス。**

予定と既知の問題は [Issues](https://github.com/Kei-naga/behavvy/issues) にあります。

## さらに詳しく

- コマンドライン: `npx behavvy@0.1.0-beta.0 --help`
- 設計判断: [docs/adr/](docs/adr/)
- 貢献の手引き: [CONTRIBUTING.md](CONTRIBUTING.md)（英語）
- 脆弱性の報告: [SECURITY.md](SECURITY.md)（英語）

## ライセンス

[MIT](LICENSE)
