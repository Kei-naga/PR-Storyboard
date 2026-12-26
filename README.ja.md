# Behavvy

[English](README.md) | **日本語**

Behavvy は、PR でソフトウェアの振る舞いがどう変わるのかを、ひと目で分かるようにするツールです。

AI がコードを書くようになり、PR は人が読み切れないほど増えました。コードの誤りはテストなどで機械的に見つけられても、振る舞いが目的からずれていないかは、人が判断するしかありません。Behavvy は、変更の目的、振る舞いの変化、テストの裏付けを 1 枚のボードにまとめ、そのずれに人がすぐ気づけるようにします。

![PR のボード。見出し、注意が要る点の件数、変更の理由と内容の要約、根拠を添えた変更前後の比較が並ぶ](docs/images/sample-board.png)

ボードは、普段使っている AI エージェントが作ります。新しい AI の契約や API キーは要りません。

## ボードで分かること

- **振る舞いは目的に合っているか。** 変更の理由と、それぞれの振る舞いの変更前・変更後を並べて見られる。
- **何がテストされていて、何がされていないか。** 振る舞いの変化ごとに、それを守るテストを示す。なければ、ないと示す。
- **どこを注意して見るべきか。** リスクのある変更と、PR の説明とコードの食い違いを示す。
- **どこまでが事実で、どこからが AI の解釈か。** ラベルで見分けられる。AI の文章からは、根拠にしたコードをたどれる。

## 使い始める

必要なもの:

- Node.js 22（22.13 以降）、24、または 26 以降
- GitHub 上のリポジトリと、`gh auth login` でログイン済みの [GitHub CLI](https://cli.github.com/)
- そのリポジトリの clone。差分をここから読むので、`git fetch origin` が動くこと

Behavvy は、MCP に対応した AI エージェントから使います。現在、動作を確認できているのは Claude Code だけで、以下の設定も Claude Code 用です。

### 1. ボードを作る

リポジトリのルートの `.mcp.json` に、Behavvy を追加します。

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

エージェントを再起動してサーバを承認し、次のように指示します。

> PR 123 の Behavvy のボードを作って。

HTML ファイルができるので、ブラウザで開きます。GitHub には何も投稿されません。

### 2. PR で共有する

> PR 123 のボードを公開して。

ボードが GitHub Pages に公開され、リンクが PR にコメントされます。コミットを追加で push したら、もう一度、ボードの作成と公開を指示します。コメントのリンク先は新しいボードに変わり、前のボードも元の URL に残ります。

初めて公開した後に、GitHub Pages を有効にします。**Settings → Pages** で **Deploy from a branch** を選び、`gh-pages` と `/ (root)` を指定します。

- **Private リポジトリの場合:** 公開したページは誰でも見られることがあるため、[設定](#設定)で許可しない限り公開しない。
- **すでに GitHub Pages を使っている場合:** サイトを `gh-pages` から配信しているときだけ、ボードが表示される。公開すると、サイト全体で Jekyll が無効になる。
- **公開したボードを消す場合:** `gh-pages` ブランチから `changes/<base SHA>..<head SHA>/` を削除して push する。`pr-<番号>/` がそのボードを開くなら、それも削除する。ブランチの Git の履歴には残る。

### 3. 自動でボードを作る（任意）

Claude Code では、エージェントが PR を作るたびに、フックでボードの作成と公開まで行えます。`.claude/settings.json` に追加します。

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

## 対応言語

変更の説明は、どの言語の PR でも作れます。言語によって違うのは、AI に頼らず自動で検出できる範囲です。

| 対応 | 言語 | 検出できること |
| --- | --- | --- |
| 完全対応 | TypeScript / JavaScript, Python, Go | export の変更、テストの無効化、アサーションの削除、新しい依存 |
| 一部対応 | Rust, Java, Kotlin, C#, Ruby, PHP, Swift, Scala, Groovy, Elixir, Dart, C / C++, Haskell | テストの変更と、上の項目の一部 |
| 基本のみ | その他 | CI や DB マイグレーションの変更など、ファイル名から分かること |

確かめられなかった項目は、ボードに「未判定」と表示します。「問題なし」と取り違えることはありません。

## 設定

設定しなくても使えます。既定の動作を変えたいときは、リポジトリのルートに `.behavvy.yml` を置いて必要な項目だけを書きます。

`ignore`・`tests`・`risk`・`limits` は、PR のベースブランチにある設定を使います。マージすると効き始め、すでに開いている PR には、ベースブランチを取り込むと効きます。PR の中で設定を変えても、その PR 自身のボードには影響しません。`language` と `publish` は手元の設定を使うので、変えたらエージェントを再起動します。

```yaml
# ボードの見出しやラベルの言語。en（既定）か ja。
language: en

# ボードの対象から外すファイル。ロックファイルや生成ファイルは、書かなくても外れる。
# ! で始まる行は、対象に戻す。複数の行に当たるファイルは、最後に当たった行で決まる。
ignore:
  - "**/generated/**"
  - "**/vendor/**"
  - "**/dist/**"
  - "examples/**"
  - "!examples/auth/**"

# テストとして扱うファイル。一般的なテストの名前やディレクトリは、書かなくてもよい。! も使える。
tests:
  - "**/e2e/**"
  - "qa/**"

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

`generated/`・`vendor/`・`dist/`・`e2e/` は、本番コードを置くリポジトリもあるので、名前だけでは判断しません。本番コードを置いていなければ、上の例から、その行を写してください。

`ignore` のファイルには、シークレットの疑いと Behavvy の設定の変更を除いて、シグナルを出しません。変更されていれば、外した理由の規則とともにボードの一覧に残ります。

## 今後の予定

- GitHub Pages 以外の公開先を増やす（Amazon S3 などのクラウドストレージ）
- Private リポジトリのボードもチーム内で共有できる、チームサーバを用意する

## ライセンス

[MIT](LICENSE)
