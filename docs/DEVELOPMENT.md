# PR-Storyboard 開発方針・スケジュール

> [コンセプト](./CONCEPT.md) を実現するための、作り方・技術選定・進め方をまとめた文書。
> 「決定」は合意済み、「提案」は未合意の推奨、「未決」は今後判断が必要な事項。

---

## 1. 決定事項サマリ

| 論点 | 決定 |
|---|---|
| 主な提供形態 | **MCP サーバ**。利用者の AI クライアント（Claude Code / Claude Desktop / Codex / Cursor など）から呼ぶ |
| LLM の扱い | **MCP 形態では本プロダクトは LLM を呼ばない**。文章化は利用者の AI クライアントのモデルが行う（LLM の API キー不要） |
| 個人利用 | ローカルで MCP サーバを起動（インフラなし） |
| チーム利用 | リモート MCP サーバを 1 つ立てて共用（MVP の次の段階） |
| 自動生成 | Webhook で PR ごとに生成。API キー必須。後回し |
| Claude Code プラグイン | MCP サーバと `/storyboard` コマンドを同梱する薄い包みとして配る |
| 共通化 | 決定的処理・スキーマ・描画を **Core（ライブラリ + CLI）** に集約し、全形態で共有 |
| 表示 | MCP Apps 対応クライアントでは会話内、非対応ならローカルの自己完結 HTML |
| SCM | MVP は GitHub のみ。SCM アダプタ層は切っておく |
| 静的解析 | 言語非依存・浅く |
| 配布 | OSS。npm パッケージ、Claude Code プラグイン（マーケットプレイス） |

---

## 2. 全体構成

```
                   ┌──────────────── Core（ライブラリ + CLI）────────────────┐
                   │ collect → analyze（決定的） → [narrative] → validate → render │
                   │ board.json スキーマ / HTML テンプレート / 規則セット          │
                   └────────────────────────────────────────────────────────┘
                        ▲                                   ▲
      narrative を書くのは│                                   │narrative を書くのは
      利用者の AI クライアント│                                   │LLM API（キー必須）
                        │                                   │
   ① MCP サーバ                                   ② 自動生成（後回し）
   ・個人: ローカル起動（MVP）                      Webhook/polling → 自動生成
   ・チーム: リモート共用（MVP の次）               → PR にリンク付き sticky コメント
   → 会話内（MCP Apps）またはローカル HTML
```

| | ① MCP（個人・ローカル） | ① MCP（チーム・リモート） | ② 自動生成 |
|---|---|---|---|
| 起動 | 手動（AI に頼む） | 手動（AI に頼む） | 自動（イベント・コマンド・ラベル） |
| LLM | 利用者のクライアント | 各メンバーのクライアント | API キー |
| LLM の API キー | 不要 | 不要 | 必須 |
| GitHub 認証 | `gh` / `GITHUB_TOKEN` | 各メンバーの OAuth | GitHub App |
| インフラ | なし | 単一コンテナ | 単一コンテナ（チーム共用と同居） |
| 段階 | MVP | MVP の次 | 後回し |

---

## 3. Core

### 3.1 パイプライン

| 段 | 役割 | 実装 |
|---|---|---|
| `collect` | PR 情報・diff・本文・コミットを取得 | GitHub API（SCM アダプタ）またはローカル git |
| `analyze` | 決定的解析（§4）→ `facts.json` | Core |
| narrative | 要約・方針・順位付け・乖離検出 → `narrative.json` | 形態ごとに異なる（MCP＝利用者の AI クライアント、自動生成＝LLM API） |
| `validate` | `narrative.json` を JSON スキーマで検証し、根拠リンクが実在するか確認 | Core |
| `render` | `facts` + `narrative` → `board.json` → HTML | Core（テンプレートは決定的） |

- **LLM の出力は信用しない**: スキーマ検証を必須とし、HTML には必ずエスケープして埋め込む。LLM 由来の Mermaid は構文検証とサニタイズを通す（`securityLevel: 'strict'`）。
- **巨大 PR**: ノイズ除外後にモジュール単位で分割して要約し、統合する。上限超過時は縮退版（事実のみ）を出す。MCP 形態では `get_pr_facts` がページ分割して返し、クライアントに順に処理させる。
- **保存・キャッシュ・認証はアダプタ化**: ローカルとリモートで同じ Core を使えるよう、MVP の段階から切っておく。

### 3.2 CLI（提案）

```
pr-storyboard collect  --pr 123 [--repo owner/name]  → .storyboard/<pr>-<sha>/pr.json
pr-storyboard analyze  → .storyboard/<pr>-<sha>/facts.json
pr-storyboard validate .storyboard/<pr>-<sha>/narrative.json
pr-storyboard render   → .storyboard/<pr>-<sha>/board.html（自己完結）
pr-storyboard mcp      （MCP サーバ。stdio / Streamable HTTP）
pr-storyboard serve    （自動生成。後回し）
```

---

## 4. ボード仕様

### 4.1 セクション

| # | セクション | 内容 | 出所 |
|---|---|---|---|
| H | ヘッダ | PR タイトル、base…head SHA、生成日時、作成者・クライアント名・モデル名、古さ表示 | 事実 |
| 1 | サマリ | Why / 方針 / What / 利用者・クライアント影響の有無 | AI 推定 |
| 1b | PR 説明との乖離 | 本文にない変更、本文にあるのに実装されていない変更 | AI 推定 |
| 2 | 変更マップ | モジュール依存グラフ上で変更ノードを色付け。処理フロー図は該当時のみ | グラフ＝事実、フロー図＝AI 推定 |
| 3 | 読むべき箇所 | 上位ファイル（2〜5 件）と選定理由、全ファイルの 1 行要約、除外ファイルの件数と理由 | 分類＝事実、要約・順位＝AI 推定 |
| 4 | リスク・副作用シグナル | §4.2 | 混在（ラベル付き） |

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
| シークレットらしき文字列 | パターンマッチ（決定的） |
| 過剰実装の兆候 | 実装が 1 つしかない新規抽象、未使用の export、既存依存と機能が重なる新規依存、意図に対して不釣り合いな変更量（事実＋AI 推定） |
| 振る舞い変更なのにテストが追従していない | AI 推定 |

---

## 5. 決定的解析（言語非依存・浅く）

- **import 抽出**: web-tree-sitter と主要言語向けクエリ。クエリがない言語は正規表現にフォールバック。モジュール（ディレクトリ）単位の依存グラフを作る。
- **manifest 差分**: package.json / lockfile、go.mod、requirements・pyproject、Cargo.toml、Gemfile、pom/gradle など。
- **ノイズ分類**: `.gitattributes` の `linguist-generated` / `linguist-vendored`、`Code generated ... DO NOT EDIT` などのマーカー、lockfile、スナップショット、フィクスチャ、モックのパスパターン。
- **パス規則**: マイグレーション、CI、IaC、設定ファイル、認証関連。
- 利用者は `.pr-storyboard.yml` で規則を追加・上書きできる（§10）。

---

## 6. ① MCP サーバ

### 6.1 提供するもの

| 種類 | 名前 | 役割 |
|---|---|---|
| tool | `get_pr_facts(pr, repo?)` | PR を取得して決定的解析をし、事実を JSON で返す。巨大 PR はページ分割 |
| tool | `get_board_schema()` | narrative の JSON スキーマと書き方の指示（事実と推定の区別、根拠の付け方）を返す |
| tool | `render_board(pr, narrative)` | 検証してボードを生成する。違反はエラーで返し、クライアントのモデルに書き直させる。MCP Apps 対応クライアントには UI を、非対応にはローカル HTML のパスを返す |
| tool | `read_file(pr, path)`（リモートのみ） | PR の head 時点のファイルを読み取り専用で返す。手元にリポジトリがないクライアント向け |
| tool | `publish_board(pr, target)`（任意） | 要約を利用者自身のアカウントで PR にコメントする、またはチーム共用サーバへアップロードする。外部に書き込む唯一のツール |
| prompt | `storyboard` | 上の手順をまとめたプロンプト。クライアントのスラッシュコマンドとして使える |

### 6.2 フロー

```
利用者: 「PR #123 のボードを作って」（または /storyboard 123）
  1. get_pr_facts(123)            → 事実（diff 統計・依存差分・リスクシグナル・ノイズ分類）
  2. get_board_schema()           → narrative の形式
  3. クライアントのモデルが事実と周辺コードを読み、narrative を書く
  4. render_board(123, narrative) → 検証。失敗したら 3 に戻る
  5. 会話内にボード表示（MCP Apps）／ローカル HTML を開く
  6. （任意）publish_board         → PR にコメントして共有
```

### 6.3 表示

- **MCP Apps**: ツールが対話型 UI を返せる MCP の公式拡張（2026-01 に正式化）。Claude（Web・デスクトップ）や ChatGPT などが対応しており、ボードを会話内に表示できる（[MCP blog](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)）。
- **非対応クライアント**（Claude Code のターミナルなど）: 自己完結 HTML を `.storyboard/` に書き出し、パスを返す。プラグインの `/storyboard` はブラウザで開くところまで行う。

### 6.4 起動と認証（個人・ローカル）

- `npx pr-storyboard mcp` を stdio で起動する。GitHub 認証は `gh` の認証か `GITHUB_TOKEN`。

### 6.5 セキュリティ

- PR の中身はプロンプトインジェクションの入力になり得る。ツールの返り値では、PR 由来のテキストを「データ」として明示的に区切って返す。
- `publish_board` 以外は読み取り専用。`publish_board` は利用者がクライアントで承認したときだけ動く前提で設計し、ツール説明にもそう書く。
- PR の head を見る必要があるときは、使い捨ての読み取り専用 worktree に展開し、利用者の作業ツリーに触れない。

### 6.6 品質

- 出来はクライアントのモデルと、手順をどれだけ守るかに左右される。`render_board` の検証（スキーマ・根拠の実在・必須セクション）で最低限の品質を保証する。
- ヘッダに作成者・クライアント名・モデル名を表示し、読み手が出来を判断できるようにする。

---

## 7. チーム共用（リモート MCP）

```
 メンバー A（Claude Code）──┐
 メンバー B（Claude Desktop）─┼─ MCP（Streamable HTTP + OAuth）─▶ PR-Storyboard（単一コンテナ）
 メンバー C（Cursor）─────┘                                   ├─ Core（取得・解析・検証・描画）
                                                              ├─ Store: /data/{repo}/{pr}/{sha}/board.json
 AI を使わない人 ──── ブラウザ（閲覧認証）───────────────────▶ └─ Viewer
```

- **サーバは LLM を呼ばない**: 各メンバーが自分のクライアントで、自分のサブスクの範囲で推論する。
- **キャッシュと共有**: 同じ PR・同じ head SHA のボードがあれば作り直さずに返す。作り直しも選べる。
- **認証は 1 人ずつ**: 共有の GitHub トークンをサーバに置かない。各メンバーが MCP の OAuth で GitHub にログインし、本人が読めるリポジトリのボードだけを作成・閲覧できる。保存済みボードの閲覧にも同じ権限確認をかける。
- **置き場所**: 非公開コードの要約を保存するので、社内ネットワークや VPN の内側を基本とする。
- **周辺コード**: 手元にリポジトリがないクライアントのために `read_file` を提供する。
- **状態はファイルだけ**: DB なし。ストレージはアダプタ化し、将来 S3 互換にも対応可能にする。
- **閲覧認証**: `github-oauth`（標準）、`signed-url`（推測困難な署名付き URL）、`none`（VPN 内のみ）から選ぶ。

---

## 8. ② 自動生成（後回し）

MCP 形態では、PR が作られた瞬間に誰の LLM も動いていないため、PR ごとの自動生成はできない。必要なチーム向けに、API キー必須で、チーム共用サーバへの機能追加として提供する。

```
GitHub ─webhook/poll─▶ Receiver ─▶ Job Runner（プロセス内キュー）
                                     ├─ Core: collect → analyze
                                     ├─ Narrator: LLM API（§9）
                                     ├─ Core: validate → render → Store
                                     └─ Commenter: PR に sticky コメント（1 つを上書き）
```

- **GitHub App 方式**: 権限は `pull_requests: write`・`contents: read`・`metadata: read` に最小化。App Manifest フローで作成を簡単にする。
- **連続 push 対策**: 同じ PR の古いジョブは新しい push でキャンセルする。
- **受信経路**: webhook（公開 URL が必要）と polling（外から到達できない環境向け）。
- **fork PR**: シークレットはサーバ側にあるため、GitHub Actions の fork 制約を受けない。
- **エージェント実行の隔離**: 公式 CLI をバックエンドに使う場合、読み取り専用ツールのみ許可し、ネットワーク・書き込みを禁止し、環境変数にシークレットを渡さない。

---

## 9. LLM 利用と規約

> 公開情報に基づく整理で、法的助言ではない。各社のポリシーは短期間で変わるため、実装時と公開前に再確認する。

### 9.1 前提（Anthropic、2026-09 時点）

- サードパーティ製品が Claude.ai ログインを提供すること、利用者の代わりにサブスクの認証情報でリクエストを流すこと、認証情報やセッショントークンを収集・保存・中継することは禁止。
- 利用者が改変していない Claude Code に自分のサブスクでログインして使うことは、他製品の中で動く場合も含めて妨げない。
- Pro/Max の利用上限は通常の個人利用を前提にしている。
- 出典: [Claude Code Docs: Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)、[Claude Help Center: Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)

### 9.2 形態ごとの扱い

| 形態 | LLM | 条件 |
|---|---|---|
| MCP（個人） | 利用者の AI クライアントのモデル | 本プロダクトは LLM を呼ばず、認証情報にも触れない |
| MCP（チーム共用） | 各メンバーの AI クライアントのモデル | サーバは LLM を呼ばない。各メンバーが自分の分だけ推論するので、1 人のサブスクでチーム全員分を処理する問題は起きない |
| 自動生成（チーム） | API キー（Anthropic / OpenAI / Gemini、将来 Bedrock・Vertex・Azure） | キー所有者の契約で課金。再販・仲介をしない |
| 自動生成（個人） | 公式 CLI（`claude -p` / `codex exec` / `gemini`）も可 | 公式配布物を改変しない。ログインは CLI 自身の公式フローで行い、本プロダクトは認証情報を読まない。チーム全員分を 1 人のサブスクで処理しない |

- サーバから利用者のクライアントに推論を依頼する MCP の sampling は、Claude Code が未対応（[claude-code#1785](https://github.com/anthropics/claude-code/issues/1785)）。本プロダクトは sampling に依存しない。
- 製品名・ロゴに「Claude」「Anthropic」を使わない。「Claude Code で使える」と文章で書くのは可。

---

## 10. 設定

- リポジトリ設定（`.pr-storyboard.yml`）: 規則と生成ポリシー。全形態で同じファイルを読む。
- サーバ設定（環境変数またはファイル）: 閲覧認証・ストレージ・（自動生成時）LLM バックエンド。

```yaml
# .pr-storyboard.yml（例）
language: ja
noise:
  extra: ["**/__generated__/**"]
risk:
  auth_paths: ["src/auth/**", "src/middleware/session*"]
skip:
  max_changed_lines: 20000    # 超えたら事実のみの縮退版
  draft: true                 # 以下 2 つは自動生成のみ
  paths_only: ["docs/**", "**/*.md"]
triggers:                     # 自動生成のみ
  events: [opened, ready_for_review, synchronize]
  command: /storyboard
  label: storyboard
  debounce_seconds: 120
backend:                      # 自動生成のみ
  prefer: [anthropic-api, claude-cli]
  on_rate_limit: fallback     # wait | fallback | skip
```

---

## 11. 技術スタック（提案）

- **TypeScript / Node.js**: MCP の TypeScript SDK と MCP Apps の SDK があり、`npx` で起動できる。Octokit・web-tree-sitter（WASM）・Mermaid とも相性が良い。
- **配布**: npm パッケージ（Core / CLI / MCP サーバ）、Claude Code プラグイン（マーケットプレイス）。チーム共用サーバは Docker イメージ。

---

## 12. スケジュール

日付は未定。各フェーズは完了条件を満たしたら次へ進む。

| フェーズ | 目的 | 主な作業 | 完了条件 |
|---|---|---|---|
| 0. 価値検証 | ボードが本当に理解を速めるかを確かめる | 手作業に近い試作で、実際の PR 20〜30 件のボードを作り、人手で評価する | サマリの正確さ・読むべきファイルの妥当性が実用水準。評価結果をもとにボード仕様を確定 |
| 1. MVP: 個人で使える | 個人がいつもの AI から使える | Core（collect / analyze / validate / render）、ローカル MCP サーバ（`get_pr_facts` / `get_board_schema` / `render_board` / `storyboard`）、ローカル HTML 出力、Claude Code プラグイン | 主要クライアント（Claude Code・Claude Desktop・Codex・Cursor）で同じ PR のボードが作れる。npm とマーケットプレイスで公開 |
| 2. MVP: 見せる・共有する | 会話内で見られ、PR に残せる | MCP Apps による会話内表示、`publish_board`（PR コメント） | MCP Apps 対応クライアントで会話内に表示できる。PR へのコメントで共有できる |
| 3. チームで共用する | チームで 1 か所に置いて使う | リモート MCP（Streamable HTTP・GitHub OAuth）、ボードの保存とキャッシュ、ビューア、`read_file`、Docker イメージ | 複数メンバーが各自のクライアントから接続し、権限に応じてボードを作成・閲覧・共有できる |
| 4. 自動で届ける | PR ごとに自動でボードを用意する | GitHub App、webhook / polling、sticky コメント、API キーのバックエンド | PR 作成時に自動でボードが作られ、PR にリンクが付く |
| 以降 | 拡張 | 処理フロー図、過剰実装シグナルの拡充、push 間差分、👍/👎 フィードバック、MCP sampling 対応クライアントへの対応、GitLab アダプタ | — |

---

## 13. 未決事項・リスク

| # | 項目 | メモ |
|---|---|---|
| 1 | 名称 | 比較対象の Storybook と紛らわしい。「Glance」系は 30 秒の約束と直結する。いずれにせよ「Claude」を名前に含めない |
| 2 | スケジュールの日付 | 各フェーズの期日は未定 |
| 3 | クライアントごとの品質差 | モデルや手順の守り方でボードの出来がぶれる。フェーズ 1 で主要クライアントを比較する |
| 4 | MCP Apps の対応状況 | 対応クライアントと UI の表現力に差がある。非対応時のローカル HTML を常に用意する |
| 5 | 巨大 PR とコンテキスト | クライアントのコンテキスト長を超える PR で、ページ分割をクライアントに守らせられるか |
| 6 | チーム共用サーバの運用 | 非公開コードの要約を保存する。置き場所・保存期間・削除手順をドキュメントで示す |
| 7 | 規約変更リスク | 自動生成で公式 CLI を使う場合、サブスク周りのポリシー変更で使えなくなりうる。API キーへ即切り替えられる設計を保つ |
| 8 | 成功指標の測り方 | コンセプトの「うまくいったと言える状態」を、何でどう測るか（生成から最初のレビューまでの時間、共有の利用率、フィードバックの正答率など） |
