# PR-Storyboard 開発方針・スケジュール

> [コンセプト](./CONCEPT.md) を実現するための、作り方・技術選定・スケジュールをまとめた文書。
> 開発の進め方は [開発プロセス](./PROCESS.md)、テストと AI 開発の仕組みは [ハーネス設計](./HARNESS.md) を参照。
> 「決定」は合意済み、「提案」は未合意の推奨、「未決」は今後判断が必要な事項。

---

## 1. 決定事項サマリ

| 論点 | 決定 |
|---|---|
| 主な使われ方 | **PR の作成・push をトリガーに自動生成**。手動生成（AI アシスタントから頼む）は補助 |
| 自動生成の仕組み | **GitHub Actions**。公式の AI エージェント Action（まず Claude Code Action）を動かし、本プロダクトの MCP サーバのツールでボードを作る。専用の生成サーバは持たない |
| ボードの置き場所 | **チームサーバのビューア**。Actions が生成したボードをアップロードし、PR には要約と固定のリンクを付ける |
| チームサーバの役割 | ボードの保存と閲覧（ビューア）。LLM は呼ばない。将来はリモート MCP として手動生成の共用も担う |
| LLM の扱い | 本プロダクト自体は LLM を呼ばない。Actions では公式 Action が、チームの API キーまたはサブスクのトークンで動かす。手動生成では利用者の AI クライアントが書く |
| 共通化 | 決定的処理・スキーマ・描画を **Core（ライブラリ + CLI）** に集約し、MCP サーバ・Action・チームサーバで共有 |
| 手動生成 | MCP サーバ（ローカル起動）。Claude Code プラグインは MCP サーバと `/storyboard` を同梱する薄い包み |
| SCM | MVP は GitHub のみ。SCM アダプタ層は切っておく |
| 静的解析 | 言語非依存・浅く |
| リポジトリ構成 | 単一パッケージで始め（`core` / `cli` / `mcp` / `server` のモジュール境界は分ける）、配布分離が必要になった段階でモノレポへ切り出す |
| スキーマの正本 | `facts` / `narrative` / `board` は Zod で定義し、実行時検証・型・JSON Schema を一元生成する。保存データには `schemaVersion` を持たせる |
| 開発基盤 | パッケージマネージャは `npm`、lint／整形は `Biome` |
| 価値検証の進め方 | 使い捨て試作は作らず、フェーズ 1 の最小縦切り（`collect` → `analyze` → `render`）で実際の PR を回しながらボード仕様を固める |
| 配布 | OSS。npm パッケージ、GitHub Action（Marketplace）、チームサーバの Docker イメージ、Claude Code プラグイン |

---

## 2. 全体構成

```
 ┌───────────────────────── GitHub ─────────────────────────┐
 │  PR 作成 / push                                           │
 │     │                                                     │
 │     ▼                                                     │
 │  GitHub Actions（PR-Storyboard Action）                    │
 │   1. 公式 AI エージェント Action（Claude Code Action）       │
 │        └─ 本プロダクトの MCP サーバ（get_pr_facts /        │
 │           get_board_schema / render_board）でボード生成    │
 │   2. publish ステップ（決定的・LLM なし）                   │
 │        ├─ ボードをチームサーバへアップロード（OIDC 認証）─────┼──┐
 │        └─ PR に要約とリンクの sticky コメント               │  │
 └──────────────────────────────────────────────────────────┘  │
                                                                ▼
                               ┌──────── チームサーバ（単一コンテナ）────────┐
   利用者 ──────ブラウザ──────▶│ Viewer（GitHub OAuth で閲覧権限を確認）       │
                               │ Store: /data/{repo}/{pr}/{sha}/board.json     │
                               │ Upload API（Actions の OIDC トークンで認証）   │
   AI アシスタント ─MCP（将来）─▶│ リモート MCP（手動生成の共用）                │
                               └──────────────────────────────────────────────┘

   手動生成（補助）: AI アシスタント ─▶ ローカル MCP サーバ ─▶ 会話内表示 / ローカル HTML
```

| 構成要素 | 役割 | LLM |
|---|---|---|
| Core | 取得・解析・検証・描画 | 呼ばない |
| MCP サーバ | Core をツールとして AI に提供する（Actions 内でも手元でも同じもの） | 呼ばない（呼ぶ側の AI が書く） |
| PR-Storyboard Action | 公式 AI エージェント Action と MCP サーバを組み合わせて生成し、結果を公開する | 公式 Action の中で動く |
| チームサーバ | ボードの保存と閲覧。将来はリモート MCP | 呼ばない |

---

## 3. Core

### 3.1 パイプライン

| 段 | 役割 | 実装 |
|---|---|---|
| `collect` | PR 情報・diff・本文・コミットを取得 | GitHub API（SCM アダプタ）またはローカル git |
| `analyze` | 決定的解析（§5）→ `facts.json` | Core |
| narrative | 目的・方針・振る舞いの変化・目的や説明との乖離・検証との対応付け（§4.1 の提案）・根拠ファイルの順位付け → `narrative.json` | AI（Actions では公式 Action、手動では利用者の AI クライアント） |
| `validate` | `narrative.json` を JSON スキーマで検証し、根拠リンクが実在するか確認 | Core |
| `render` | `facts` + `narrative` → `board.json` → HTML | Core（テンプレートは決定的） |
| `publish` | チームサーバへのアップロードと PR への sticky コメント | Core（LLM なし） |

- **LLM の出力は信用しない**: スキーマ検証と根拠実在検証を必須とし、HTML / SVG には必ずエスケープして埋め込む。図表は LLM に生テキスト DSL（Mermaid 等）を書かせるのではなく、Zod で検証した構造化データ（`behaviorFlow`）から Core が安全なインライン SVG として決定的に描画する。クライアント側のインタラクション用スクリプトは DOM 属性操作のみとし、`innerHTML` 等の動的 HTML 挿入は行わない。
- **巨大 PR**: ノイズ除外後にモジュール単位で分割して要約し、統合する。上限超過時は縮退版（事実のみ）を出す。
- **自動生成では、外部への書き込みは決定的な処理だけが行う**: Actions の中の AI にはコメント投稿やアップロードをさせず、検証済みのボードを `publish` が公開する。手動生成の `publish_board`（§8.1）は、利用者が自分のクライアントで承認したときだけ動く例外とする。

### 3.2 CLI（提案）

```
pr-storyboard collect  --pr 123 [--repo owner/name]  → .storyboard/<owner>/<name>/<pr>-<sha>/pr.json
pr-storyboard analyze  → .storyboard/<owner>/<name>/<pr>-<sha>/facts.json
pr-storyboard validate .storyboard/<owner>/<name>/<pr>-<sha>/narrative.json
pr-storyboard render   → .storyboard/<owner>/<name>/<pr>-<sha>/board.html（自己完結）
pr-storyboard publish  --server <url>   （アップロードと sticky コメント）
pr-storyboard mcp      （MCP サーバ。stdio / Streamable HTTP）
pr-storyboard serve    （チームサーバ）
```

---

## 4. ボード仕様

### 4.1 表現方針とセクション

- **目的と振る舞いの突き合わせ**: ボードの中心は「この変更は何のためか（目的）」と「結果として振る舞いがどう変わったか」の対応である。目的や PR の説明では説明のつかない振る舞いの変化を、乖離として示す。
- **振る舞い中心・コードは根拠（Behavior-First, Code-as-Evidence）**: サマリ・As-Is → To-Be・振る舞いフロー・根拠ファイルの選定理由・リスクシグナルのすべてで、外部から観測できる振る舞い・入出力・状態遷移・利用者／呼び出し元の体験の変化を中心に据える。実装構造やコード差分の説明も必要に応じて添えるが、コード・ファイル・行範囲はあくまで根拠とドリルダウン先として結び付ける。
- **品質の担保は検証に置く（Verification over Reading、提案）**: ボードは差分を要約してコードを読んだことの代わりにはしない。変わった振る舞いごとに、それを守る自動検証（型・テスト・オラクル・契約）があるかと、検証そのものの変化を示し、裏付けのない振る舞いの変化と仕様・制約の変化を、人の判断が要る場所として目立たせる。
- **優先度付けとハイブリッドビュー構成**: 単一の自己完結 HTML（完全オフライン・外部依存なし）の中で、上部に常設の PR ヘッダとシグナル・トリアージバー（影響有無・乖離件数・リスク深刻度内訳・主要ファイル数。提案: 裏付けのない振る舞い変化の件数）を配置し、初期表示の **概要（Overview）** だけで、振る舞いが目的に沿っているかの判断材料を 30 秒で掴めるようにする。そのうえで **流れと影響（Flow & Map）**・**変更ファイル（Changed Files）**・**リスクと乖離（Risks & Checks）** の目的別ビュー切替と **すべて表示（All）** 切替・根拠クロスリンク・フィルタ／検索を備える（JS 無効環境や印刷時は全セクションが読める形にフォールバックする）。提案: 検証の裏付けと仕様・制約の変化を見せる **検証（Verification）** ビューを加える。
- **脱 Markdown / Mermaid 制約**: 処理・状態遷移フローは構造化データ（`behaviorFlow`）から Core が安全なインライン SVG として描画し、変更マップはディレクトリ単位の視覚タイル（`dependencyGraph` 利用時は SVG 依存グラフ）として描画する。

| # | セクション | 内容 | 出所 |
|---|---|---|---|
| H | ヘッダ & トリアージバー | PR タイトル、base…head SHA、生成日時、生成手段（自動／手動・AI とモデル名）、古さ表示、変更規模・影響・乖離・リスク件数の要約バーとビュー切替 | 事実（AI 推定件数を含む場合は内訳明示） |
| 1 | サマリ | 一言ヘッドライン / 目的（Why） / 方針 / 振る舞いの変化（What） / 利用者・クライアント影響の有無（必要に応じて実装差分の補足を添える） | AI 推定 |
| 1a | 変更前後（As-Is → To-Be） | 主要な変更観点ごとの変更前（As-Is）と変更後（To-Be）の振る舞い対比（アクター／境界ラベル任意・根拠付き） | AI 推定 |
| 1b | 目的・PR 説明との乖離 | 本文にない変更、本文にあるのに実装されていない変更。提案: 目的では説明のつかない振る舞いの変化 | AI 推定 |
| 1c | 検証の裏付け（提案） | As-Is → To-Be の各項目を裏付ける検証（テスト・オラクル・型・契約）の有無と、その検証が今回の PR で追加・変更・削除・無効化されたか。裏付けのない振る舞い変化の一覧 | 検証ファイルの変化・無効化＝事実、振る舞いとの対応付け＝AI 推定（根拠必須） |
| 1d | 仕様・制約の変化（提案） | 公開 API・データ構造・設定・権限・依存・CI／デプロイ・アーキテクチャ境界の変化を、コードの変化と分けて一覧する。戻しにくい変更（マイグレーション・公開契約）を強調する | 事実（§4.2 の決定的シグナルを再構成） |
| 2 | 流れと影響（Flow & Map） | 変更モジュールマップ（規模・リスク可視化、依存グラフ取得時は SVG 依存グラフ）。振る舞い／状態遷移フロー（構造化 SVG）は該当時のみ | マップ・依存グラフ＝事実、振る舞いフロー＝AI 推定 |
| 3 | 変更ファイル | 振る舞いの根拠として最初にたどる主要ファイル（1〜5 件）と選定理由、全対象ファイルの検索・フィルタ付き 1 行要約、除外ファイルの件数と理由 | 分類＝事実、要約・順位＝AI 推定 |
| 4 | リスク・副作用シグナル | §4.2（深刻度・事実／AI 推定フィルタ付き） | 混在（ラベル付き） |

### 4.2 リスク・副作用シグナルの検出方法

| シグナル | 検出方法 |
|---|---|
| 新規／メジャーアップデートの依存パッケージ | manifest/lockfile の差分解析（決定的） |
| DB スキーマ／マイグレーション変更 | パスパターン＋ファイル種別（決定的） |
| 環境変数・設定ファイル・フィーチャーフラグ | `process.env` / `os.Getenv` 等のパターン、設定ファイルのパス（決定的） |
| CI／デプロイ設定の変更 | `.github/workflows` / Dockerfile / IaC パス（決定的） |
| 認証・権限まわりのパスへの変更 | パスとキーワードのヒューリスティック（決定的） |
| 公開 API／export の追加・削除・シグネチャ変更 | tree-sitter による浅い抽出（決定的） |
| テストの削除・変更規模に対してテストが少ない | 統計（決定的） |
| 検証の弱体化（提案）: テストの skip / only / 無効化、アサーションや期待値の削除、スナップショットの一括更新、lint・型チェックの抑制コメントの追加 | パッチのパターンとパス（決定的） |
| シークレットらしき文字列 | パターンマッチ（決定的） |
| 過剰実装の兆候 | 実装が 1 つしかない新規抽象、未使用の export、既存依存と機能が重なる新規依存、意図に対して不釣り合いな変更量（事実＋AI 推定） |
| 振る舞い変更なのにテストが追従していない | AI 推定 |

### 4.3 PR コメント（sticky・1 つを上書き更新）

```
📘 PR-Storyboard  (head: a1b2c3d)
認証トークンの保存先を Cookie に移行し…（1〜2 行）
⚠ DB migration  ⚠ 新規依存 2  ・ 裏付けのない振る舞い変化 1
→ ボードを開く（チームサーバ）
```

---

## 5. 決定的解析（言語非依存・浅く）

- **import 抽出**: web-tree-sitter と主要言語向けクエリ。クエリがない言語は正規表現にフォールバック。モジュール（ディレクトリ）単位の依存グラフを作る。
- **manifest 差分**: package.json / lockfile、go.mod、requirements・pyproject、Cargo.toml、Gemfile、pom/gradle など。
- **ノイズ分類**: `.gitattributes` の `linguist-generated` / `linguist-vendored`、`Code generated ... DO NOT EDIT` などのマーカー、lockfile、スナップショット、フィクスチャ、モックのパスパターン。
- **パス規則**: マイグレーション、CI、IaC、設定ファイル、認証関連。
- 利用者は `.pr-storyboard.yml` で規則を追加・上書きできる（§10）。

---

## 6. 自動生成（GitHub Actions）

### 6.1 流れ

```
PR 作成 / push
  └─ PR-Storyboard Action（composite action）
      1. checkout（PR の head）
      2. 公式 Claude Code Action を、本プロダクトの MCP サーバ付きで起動
         - prompt: 「get_pr_facts → get_board_schema → narrative を書く → render_board」
         - 許可するツール: 本プロダクトの MCP ツール + Read / Grep / Glob のみ
      3. publish（決定的）: 検証済みボードをチームサーバへアップロードし、PR の sticky コメントを更新
```

### 6.2 利用者のワークフロー（イメージ）

公式 Action の入力名は実装時に公式ドキュメントで確認する。

```yaml
name: PR Storyboard
on:
  pull_request:
    types: [opened, synchronize, ready_for_review]

concurrency:                       # 連続 push では古い実行をキャンセル
  group: storyboard-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  storyboard:
    # draft と fork からの PR（secrets が使えない）は実行しない
    if: >-
      github.event.pull_request.draft == false &&
      github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
      id-token: write              # チームサーバへのアップロード認証（OIDC）
    steps:
      - uses: pr-storyboard/action@v1
        with:
          server_url: https://storyboard.example.internal
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          # または claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

### 6.3 要点

- **専用の生成サーバを持たない**: 生成は GitHub Actions の実行環境で行う。
- **公式 Action を使う**: AI の実行は公式の Claude Code Action に任せ、本プロダクトは MCP サーバとプロンプトを渡すだけ。他の AI の公式 Action への対応は後から足す。
- **AI の権限を絞る**: 許可するツールは本プロダクトの MCP ツールと読み取り（Read / Grep / Glob）だけにし、Bash や書き込みは許可しない。PR への投稿やアップロードは `publish` が行う。
- **プロジェクト設定の読み込みに注意**: 公式 Action は作業ディレクトリの `.mcp.json` や `CLAUDE.md` などを読む。PR がそれを書き換えられるため、MCP の設定は Action 側から渡し、信頼できない PR では動かさない。
- **fork からの PR**: secrets が使えないため自動生成は動かない。ワークフローの実行条件で fork からの PR を除外し、失敗したチェックを残さないようにする。`pull_request_target` で信頼できないコードを checkout する構成は採らない。fork PR には手動生成で対応する。
- **実行の節約**: draft はスキップ、連続 push は古い実行をキャンセル、ドキュメントだけの変更は `paths-ignore` でスキップできるようにする。

---

## 7. チームサーバ

- **役割**: ボードの保存と閲覧。LLM は呼ばない。
- **アップロード認証**: GitHub Actions の OIDC トークンで認証し、トークンに含まれるリポジトリ情報と照合する。共有シークレットを Actions に配らずに済む。
- **閲覧認証**: 閲覧者が GitHub OAuth でログインし、そのリポジトリの読み取り権限を持つ人だけがボードを見られる。`signed-url`（推測困難な署名付き URL）と `none`（VPN 内のみ）も選べる。
- **状態はファイルだけ**: DB なし。`/data/{repo}/{pr}/{sha}/board.json` に保存し、HTML は閲覧時にテンプレートで描画する。ストレージはアダプタ化し、将来 S3 互換にも対応可能にする。
- **鮮度表示**: 同じ PR の新しい SHA のボードがあれば、古いボードに「最新ではない」と表示し、最新へのリンクを出す。
- **置き場所**: 非公開コードの要約を保存する。ビューアは社内ネットワークに置けるが、GitHub がホストする Actions ランナーからはアップロード API に届く必要がある（§13）。
- **将来: リモート MCP**: 手動生成をチームで共用する入口としても使う。各メンバーが MCP の OAuth で GitHub にログインし、同じ PR・同じ SHA のボードがあれば作り直さずに返す。手元にリポジトリがないクライアントのために `read_file` を提供する。

---

## 8. 手動生成（MCP サーバ、補助）

### 8.1 提供するもの

| 種類 | 名前 | 役割 |
|---|---|---|
| tool | `get_pr_facts(pr, repo?)` | PR を取得して決定的解析をし、事実を JSON で返す。巨大 PR はページ分割 |
| tool | `get_board_schema()` | narrative の JSON スキーマと書き方の指示（目的と振る舞いの突き合わせ、振る舞い中心・コードは根拠の原則、事実と推定の区別、根拠の付け方、構造化 `behaviorFlow` の書き方）を返す |
| tool | `render_board(pr, narrative)` | 検証してボードを生成する。違反はエラーで返し、AI に書き直させる。MCP Apps 対応クライアントには UI を返す。非対応クライアントには、ローカル MCP ならローカル HTML のパスを、リモート MCP（チームサーバ）ならビューアの URL を返す（§8.2） |
| tool | `read_file(pr, path)`（リモートのみ） | PR の head 時点のファイルを読み取り専用で返す |
| tool | `publish_board(pr)`（任意） | 手動で作ったボードをチームサーバへ上げ、PR の sticky コメントを更新する。外部に書き込む唯一のツールで、利用者がクライアントで承認したときだけ動く前提 |
| prompt | `storyboard` | 上の手順をまとめたプロンプト。クライアントのスラッシュコマンドとして使える |

- 同じ MCP サーバを、Actions 内の自動生成でも使う（自動生成では `publish_board` は使わず、`publish` ステップが公開する）。

### 8.2 表示

- **MCP Apps**: ツールが対話型 UI を返せる MCP の公式拡張（2026-01 に正式化）。Claude（Web・デスクトップ）や ChatGPT などが対応しており、ボードを会話内に表示できる（[MCP blog](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)）。
- **非対応クライアント**（Claude Code のターミナルなど）:
  - ローカル MCP: 自己完結 HTML を `.storyboard/` に書き出し、そのパスを返す。
  - リモート MCP（チームサーバ）: サーバ側のパスはクライアントから参照できないため、ボードをチームサーバに保存し、ビューアの URL を返す。

### 8.3 起動と認証

- `npx pr-storyboard mcp` を stdio で起動する。GitHub 認証は `gh` の認証か `GITHUB_TOKEN`。

### 8.4 セキュリティと品質

- PR の中身はプロンプトインジェクションの入力になり得る。ツールの返り値では、PR 由来のテキストを「データ」として明示的に区切って返す。
- PR の head を見る必要があるときは、使い捨ての読み取り専用 worktree に展開し、利用者の作業ツリーに触れない。
- 出来は AI のモデルと手順の守り方に左右される。`render_board` の検証（スキーマ・根拠の実在・必須セクション）で最低限の品質を保証し、ヘッダに生成手段とモデル名を表示する。

---

## 9. LLM 利用と規約

> 公開情報に基づく整理で、法的助言ではない。各社のポリシーは短期間で変わるため、実装時と公開前に再確認する。

### 9.1 前提（Anthropic、2026-09 時点）

- サードパーティ製品が Claude.ai ログインを提供すること、利用者の代わりにサブスクの認証情報でリクエストを流すこと、認証情報やセッショントークンを収集・保存・中継することは禁止。
- 利用者が改変していない Claude Code に自分のサブスクでログインして使うことは、他製品の中で動く場合も含めて妨げない。
- Pro/Max の利用上限は通常の個人利用を前提にしている。
- 公式の Claude Code Action は、API キーとサブスクのトークン（`claude setup-token` で発行）の両方に対応している。ただし公式ドキュメントは、複数リポジトリで共有するシークレットには API キーを推奨している（トークンは発行した人のサブスクに紐づくため）。
- 出典: [Claude Code Docs: Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)、[Claude Code Docs: GitHub Actions](https://code.claude.com/docs/en/github-actions)

### 9.2 形態ごとの扱い

| 形態 | LLM | 条件 |
|---|---|---|
| 自動生成（チーム） | **API キー**（チームの契約） | 公式 Action に渡す。本プロダクトは読まない・保存しない |
| 自動生成（個人のリポジトリ） | サブスクのトークンも可 | 公式 Action の正式な使い方。チームの全 PR を 1 人のサブスクで処理する使い方は推奨しない |
| 手動生成（MCP） | 利用者の AI クライアントのモデル | 本プロダクトは LLM を呼ばず、認証情報にも触れない |
| チームサーバ | なし | LLM を呼ばない |

- 製品名・ロゴに「Claude」「Anthropic」を使わない。「Claude Code で動く」と文章で書くのは可。

---

## 10. 設定

- **リポジトリ設定（`.pr-storyboard.yml`）**: 規則と生成ポリシー。自動生成・手動生成で同じファイルを読む。
- **ワークフロー（`.github/workflows/*.yml`）**: トリガー、チームサーバの URL、AI の認証情報（secrets）。
- **チームサーバ設定（環境変数またはファイル）**: 閲覧認証、ストレージ、アップロードを受け付けるリポジトリ（組織）。

```yaml
# .pr-storyboard.yml（例）
language: ja
noise:
  extra: ["**/__generated__/**"]
risk:
  auth_paths: ["src/auth/**", "src/middleware/session*"]
limits:
  max_changed_lines: 20000    # 超えたら事実のみの縮退版
```

---

## 11. 技術スタック

- **TypeScript / Node.js**: MCP の TypeScript SDK と MCP Apps の SDK があり、`npx` で起動できる。Octokit・web-tree-sitter（WASM）とも相性が良い。図表は構造化データから Core が安全なインライン SVG として決定的に描画する。GitHub Action も Node で書ける。
- **パッケージ構成・開発基盤**: 単一パッケージ（`npm`）で始め、ソース内で `core` / `cli` / `mcp` / `server` のモジュール境界を保つ。配布の分離が必要になった段階でモノレポへ切り出す。lint・整形は **Biome** に統一する。
- **Zod**（スキーマの正本）: `facts`・`narrative`・`board` のスキーマを Zod で定義し、実行時検証・TypeScript 型・JSON Schema（`get_board_schema` や契約テスト用）を一元生成する。保存データには `schemaVersion` を持たせる。
- **Hono**（チームサーバ）: アップロード API・ビューア・GitHub OAuth ログイン・リモート MCP の受け口を、薄い構成でまとめる。MCP の Streamable HTTP 用（`@hono/mcp`）と GitHub ログイン用（`@hono/oauth-providers`）の公式ミドルウェアがある。ボードの HTML は Core のテンプレートで作るため、UI フレームワークは使わない。
- **配布**:
  - npm パッケージ（Core / CLI / MCP サーバ）
  - GitHub Action（composite action。Marketplace で公開）
  - チームサーバの Docker イメージ
  - Claude Code プラグイン（マーケットプレイス）

---

## 12. スケジュール

日付は未定。各フェーズは完了条件を満たしたら次へ進む。

| フェーズ | 目的 | 主な作業 | 完了条件 |
|---|---|---|---|
| 0. 価値検証 | ボードで、振る舞いが目的に沿っているかを速く正しく判断できるかを確かめる | 使い捨て試作は作らず、フェーズ 1 の最小縦切り（`collect` → `analyze` → `render`）で実際の PR 20〜30 件のボードを作り、人手で評価する | 目的と振る舞いの変化の正確さ、乖離・裏付けのない振る舞い変化・リスクの見落としの少なさが実用水準。ボード仕様を確定 |
| 1. 生成の土台 | 手元でボードを作れる | 開発基盤とハーネス（[ハーネス設計](./HARNESS.md) §5）、Core（collect / analyze / validate / render）、ローカル MCP サーバ（`get_pr_facts` / `get_board_schema` / `render_board` / `storyboard`）、ローカル HTML 出力 | Claude Code から同じ PR のボードを安定して作れる |
| 2. 自動で届ける（MVP） | PR の作成・push で自動的にボードが届く | PR-Storyboard Action（公式 Claude Code Action + MCP）、`publish`（sticky コメント）、チームサーバ（ビューア・保存・OIDC アップロード・GitHub OAuth 閲覧）、Docker イメージ | PR の作成・push でボードが自動生成され、PR のリンクからチームサーバで閲覧できる。権限のない人は見られない |
| 3. 広げる | 手動生成と他の AI への対応 | Claude Code プラグイン、MCP Apps による会話内表示、`publish_board`、チームサーバのリモート MCP（共用・キャッシュ・`read_file`）、他の AI の公式 Action への対応 | 主要な AI クライアントから手動生成でき、チームサーバで共有できる |
| 以降 | 拡張 | 処理フロー図、過剰実装シグナルの拡充、push 間差分、👍/👎 フィードバック、GitLab アダプタ | — |

---

## 13. 未決事項・リスク

| # | 項目 | メモ |
|---|---|---|
| 1 | 名称 | 比較対象の Storybook と紛らわしい。「Glance」系は 30 秒の約束と直結する。いずれにせよ「Claude」を名前に含めない |
| 2 | スケジュールの日付 | 各フェーズの期日は未定 |
| 3 | チームサーバの置き場所 | GitHub がホストする Actions ランナーからアップロード API に届く必要がある。アップロード API だけを OIDC 認証付きで外に出すか、セルフホストランナーを使って社内に閉じるか |
| 4 | fork からの PR | secrets が使えず自動生成できない。OSS で使う場合の案内（手動生成）が必要 |
| 5 | 実行コスト | push のたびに AI が動く。draft のスキップ、連続 push のキャンセル、変更規模による縮退で抑える。生成 1 回あたりの目安を価値検証で測る |
| 6 | 生成時間 | エージェント型の生成は数分かかる。生成中であることを sticky コメントで示すか |
| 7 | 他の AI への対応 | Claude Code Action 以外の公式エージェント Action（Codex など）の対応状況を確認する |
| 8 | 規約変更リスク | サブスクのトークンでの利用は各社のポリシー変更の影響を受けうる。API キーへすぐ切り替えられるようにする |
| 9 | チームサーバの運用 | 非公開コードの要約を保存する。保存期間と削除手順をドキュメントで示す |
| 10 | 成功指標の測り方 | PR を開いてから判断までの時間、目的とずれた振る舞いや裏付けのない振る舞い変化をマージ前に検出できた割合、ボードの閲覧率（サーバのアクセスログ）、フィードバックの正答率など |
| 11 | 検証の対応付けの方法 | 振る舞いの変化と検証（テスト・オラクルなど）の対応を、AI の推定（根拠必須）で付けるか、テスト名・パス・カバレッジなど決定的な手掛かりをどこまで使うか |
