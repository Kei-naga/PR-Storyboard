# PR-Storyboard ハーネス設計

> [開発プロセス](./PROCESS.md) の開発サイクルを支える仕組みの設計。
> 2 つのハーネスを扱う。
>
> - **テストハーネス**: TanStack Oracles（Law・独立モデル・`oracle-gaps`・`@tanstack/eslint-plugin-oracles`）と素の Vitest テストを、速く・決定的に・外部サービスなしで実行する仕組み（§2〜§3）
> - **AI 開発ハーネス**: AI エージェントが TanStack Oracles 公式スキルと本リポジトリの規律を守って開発できるようにする仕組み（§4）
>
> どちらもフェーズ 1（生成の土台）の最初に用意した。個別の機能向けディレクトリ（`analyze`・`validate`・`publish`・`server` 等）は各機能の実装に合わせて中身を拡充する。

---

## 1. 設計の原則

1. **入口は 1 つ**: 人も CI も AI も、同じコマンド（`npm run check`）で日常チェックを回し、オラクルや所有コードの変更時は `oracle-gaps` で完全検証する。
2. **速く・決定的に**: 通常のチェックは外部サービス（GitHub・AI・ネットワーク）に一切つながず、数十秒以内で終わる。時刻・ID・ジェネレータのシードも固定できるようにする。
3. **仕様と実装のずれ・検証の抜けを機械で止める**: コアの不変条件は TanStack Oracles で独立モデル＋生成入力に対して検証し、`oracle-gaps`（ミューテーション検証）で検証漏れを、`@tanstack/eslint-plugin-oracles` でオラクル規律違反を機械的に検出する。
4. **外部とのつなぎ目は差し替えられる形にする**: Core は外部サービスに直接依存せず、インタフェース（ポート）越しに使う。テストでは偽物（フェイク）に差し替える。
5. **AI にも同じ規律を**: AI が「テストを飛ばす」「承認済みの Law を緩める」「オラクルの lint を無効化する」「赤のまま終える」ことを、お願いではなく仕組みで防ぐ。

---

## 2. テストハーネス

### 2.1 実行基盤

- **ランナーは Vitest に統一する。** 単体・オラクル・受け入れ・契約・スナップショットをすべて Vitest 上で動かす。
- **コアの不変条件検証に TanStack Oracles（`@tanstack/oracles` + `fast-check`）を使う。**
  - プロパティベーステスト・モデルベーステスト・ファジング・ミューテーション検証を組み合わせ、手書きの具体例だけでは見落としやすいエッジケースや AI 実装の回帰を検出する。
  - オラクル専用の Vitest 設定（`vitest.oracle.config.ts`）を切り、`oracles/**/*oracle*.test.ts` を対象にする。
  - `oracle-gaps` CLI（`npx oracle-gaps --package . --config vitest.oracle.config.ts --source <src/file.ts> --seed <n>`）により、`owns` で指定した本番コードへ変異（ミュータント）を注入してオラクルを実行し、ベースライン結果と未解消ギャップを報告する。
  - 出典: [TanStack Oracles](https://tanstack.com/oracles)
- **オラクル専用の静的チェックに `@tanstack/eslint-plugin-oracles` を併用する。**
  - リポジトリ全体の lint・整形は Biome に統一しつつ、オラクルファイルと `src/**` の probe-form チェックのためだけに ESLint（flat config・`eslint.oracle.config.mjs`・`@typescript-eslint/parser`）で `oracles.configs.recommended` と `oracles.configs.production` を実行する（`npm run lint:oracles`）。
  - `recommended` はオラクルファイル内のインライン無効化コメントを無効化し、通常テストの混入や空テストを機械的に防ぐ。
- **TypeScript 型チェックでオラクルファイルも検査する。** Vitest は型を剥がして実行するため、`tsconfig.json`（または `tsconfig.oracles.json`）に `oracles/` を含めて `npm run typecheck` で検証する。
- **縦切りの受け入れテストは素の Vitest で書く。** Gherkin（`.feature`）とステップ定義の翻訳層は持たず、TypeScript で直接ビルダーとフェイクを組み合わせて検証する。

### 2.2 ディレクトリ構成

```
oracles/                      振る舞いの法則（TanStack Oracles、*oracle*.test.ts）
  harness/                    テストハーネス自体のオラクル（FixedClock 等）
  mutants/                    手書きミュータント定義（--mutants 用 JSON）
  analyze/                    決定的解析（ノイズ分類・上書き規則・リスクシグナル・依存グラフ）
  validate/                   要約検証・根拠実在・サニタイズ
  publish/                    公開の冪等性・sticky コメント更新
  server/                     鮮度判定・アップロード認証・閲覧認可
tests/
  acceptance/                 受け入れテスト（Vitest、入口ごとの縦切りフロー）
  contract/                   契約テスト（Zod/JSON Schema・MCP 入出力・GitHub API 応答）
  support/                    ハーネス本体
    fakes/                    外部サービスの偽物（§2.4）
    builders/                 テストデータの組み立て（PR・diff・要約）
    generators/               オラクル用の入力ジェネレータ（fast-check 等）
  fixtures/
    prs/<name>/               記録済みの PR（メタデータ・diff・ファイル）
    narratives/<name>.json    記録済みの要約（正常・わざと壊したもの）
    github/                   記録済みの GitHub API 応答（契約テスト用）
  e2e/                        E2E テストと検証用リポジトリの設定
src/
  **/*.ts                     実装
  **/*.test.ts                単体テスト（実装の隣に置く）
vitest.config.ts              通常の Vitest 設定（単体・受け入れ・契約・スナップショット）
vitest.oracle.config.ts       オラクル専用の Vitest 設定（oracles/**/*oracle*.test.ts）
eslint.oracle.config.mjs      @tanstack/eslint-plugin-oracles 専用設定
```

### 2.3 ポートとアダプタ

Core は次のインタフェース（ポート）だけに依存する。本番ではアダプタを、テストではフェイクを差し込む。

| ポート | 役割 | 本番のアダプタ | テストのフェイク |
|---|---|---|---|
| `ScmClient` | PR・diff・ファイルの取得、コメントの作成・更新 | GitHub API（Octokit） | 記録済みの PR を返し、書き込みを記録するインメモリ実装 |
| `NarrativeSource` | 要約（narrative）を受け取る | MCP 経由で AI が書いたもの | 記録済みの要約を返す |
| `BoardStore` | ボードの保存と読み出し | ローカルファイル／チームサーバのファイル | インメモリ |
| `BoardPublisher` | チームサーバへのアップロード | HTTP（OIDC 付き） | 呼び出しを記録する |
| `TokenVerifier` | Actions の OIDC トークンの検証 | GitHub の公開鍵で検証 | 受け入れる／拒否するを指定できる |
| `AccessChecker` | 閲覧者がリポジトリを読めるか | GitHub API | 許可表で判定する |
| `Clock` / `IdGenerator` | 時刻と ID | システム時刻・乱数 | 固定値 |

- アダプタ自体は、**契約テスト**で記録済みの応答に対して確かめる。同じテストを本物の API に向けて流せるようにし、E2E で定期的に確認する。

### 2.4 フェイク・フィクスチャ・ジェネレータ

- **記録済みの PR（`tests/fixtures/prs/`）**: 実在の PR を参考に作った、または実際の PR から記録したデータ。機密を含まない公開リポジトリのものか、手で作ったものに限る。
- **ビルダー（`tests/support/builders/`）**: 「`package-lock.json` だけが変わった PR」のような前提を、数行で組み立てられるようにする。受け入れテストはビルダーを呼ぶだけにする。
- **ジェネレータ（`tests/support/generators/`）**: TanStack Oracles の `histories` に渡す PR・ファイル一覧・設定・操作列のジェネレータを共通化する。
- **記録済みの要約（`tests/fixtures/narratives/`）**: 正常なものに加え、「スキーマ違反」「存在しないファイルを根拠にしている」「必須セクションが欠けている」などの壊れたものを用意し、検証の振る舞いを確かめる。
- **AI は呼ばない**: 通常のチェックでは AI に一切つながない。要約は記録済みのものかジェネレータで作った決定的データを使う。

### 2.5 入口ごとの組み立て

受け入れテストは同じ振る舞いを、利用者が触れる入口ごとに確かめる。どの入口でも、外部サービスにはつながない。

| 入口 | テストでの動かし方 |
|---|---|
| Core / CLI | 関数を直接呼ぶ。CLI は引数を渡してプロセス内で実行し、出力ファイルを確かめる |
| MCP サーバ | MCP SDK の `createMcpHandler(...)` が返す `handler.fetch` をクライアントの `StreamableHTTPClientTransport` の `fetch` に渡し、ポートを開かずに同じプロセス内でツールを呼ぶ。stdio の疎通は `StdioClientTransport` でプロセスを起動して確かめる（[MCP SDK: testing](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/testing.md)） |
| チームサーバ | Hono のアプリにリクエストを直接渡して応答を確かめる（ポートを開かない） |
| GitHub Action | 決定的な部分（`publish` など）は CLI として確かめる。ワークフロー全体は E2E で検証用リポジトリに対して確かめる |

### 2.6 決定性

- 時刻・ID はフェイクで固定する。
- オラクルのランダム生成（`histories`）は `--seed` で固定し、失敗時はレポートのリプレイコマンドで再現したうえで固定の回帰履歴として残す。
- ボード HTML のスナップショットは、固定した入力から作る。スナップショットの更新は意図した変更のときだけ行い、PR で差分を確認する。
- 並列実行しても互いに影響しないよう、テストごとにフェイクと状態を独立して初期化する。

### 2.7 コマンド

| コマンド | 内容 | 使う場面 |
|---|---|---|
| `npm run check` | Biome lint・`lint:oracles`・型チェック・単体・オラクル（ベースライン）・受け入れ・契約（スナップショットはボード描画実装時に追加。E2E・`oracle-gaps` 除く） | 人・CI・AI の共通の入口 |
| `npm run test:unit` | 単体テストのみ | 内側のループ（TDD） |
| `npm run test:oracles` | `vitest run --config vitest.oracle.config.ts`（オラクルのベースライン） | `npm run check` の一部 |
| `npm run test:gaps` | `node scripts/run-gaps.mjs`（`oracles/` の `owns` と `oracles/mutants/` に対する `oracle-gaps` 0 gaps 検証） | オラクル／所有コード変更時の本検証・CI |
| `npm run test:acceptance` | 受け入れテストのみ（`tests/acceptance/`） | 縦切りフロー確認 |
| `npm run test:contract` | 契約テストのみ（`tests/contract/`） | スキーマ・アダプタ境界確認 |
| `npm run test:e2e` | E2E テスト（外部サービス接続あり） | 定期実行・手動 |
| `npm run lint` / `npm run lint:oracles` / `npm run typecheck` | Biome・`@tanstack/eslint-plugin-oracles`・TypeScript 型チェック | 保存時・コミット前 |

- `oracle-gaps` はミュータントごとに反復実行して数分かかることがあるため、`npm run check`（数十秒以内）からは分離する。一方、オラクルや所有コードを変更するときは Vitest 単体で完了とせず、公式スキルの手順通りに必ず `oracle-gaps` を通して 0 gaps を確認する。

### 2.8 CI

| ワークフロー | トリガー | 内容 |
|---|---|---|
| `check` | PR・`main` への push | `npm run check`。必須チェックにする |
| `oracle-gaps` | PR（オラクル／所有コードの変更時）・定期・手動 | `oracle-gaps` を固定シードで実行し、未解消ギャップがないことを検証 |
| `e2e` | 定期（毎日）・手動 | `npm run test:e2e`。検証用リポジトリに PR を作り、Action・チームサーバ・PR コメントまで通す |
| `quality-eval` | 手動・モデルやプロンプトの変更時 | 評価用の PR セットで要約を生成し、点数を記録する（合否には使わない） |

- Biome の `noFocusedTests` / `noSkippedTests` と `@tanstack/eslint-plugin-oracles` で `skip` / `only` / `test.fails` やオラクル規律違反を機械的に禁止する。

---

## 3. 生成品質の評価（参考）

AI の要約は毎回変わるので、オラクルや受け入れテストでは扱わず、別の仕組みで測る。

- **評価用の PR セット**: フェーズ 0（価値検証）で作った 20〜30 件の PR と、人が付けた期待値（主な変更理由・読むべきファイル・見落としてはいけないリスク）。
- **測ること**: 読むべきファイルの一致率、リスクの見落とし、根拠の誤り、PR 説明との乖離の検出率。
- **記録**: 結果を残し、モデル・プロンプト・Core の変更の前後で比べる。

---

## 4. AI 開発ハーネス

AI エージェント（Claude Code・Codex・Antigravity など）が、TanStack Oracles の公式スキルと本リポジトリの規律に沿って開発できるようにする。共通のルールとポインタスキルは `AGENTS.md` と `.agents/skills/` に置き、Claude Code 向けには `CLAUDE.md`（`@AGENTS.md` で取り込み）・`.claude/skills/`（`.agents/skills/` へのシンボリックリンク）・`.claude/settings.json`（フックと権限）、Antigravity 向けには `.agents/hooks.json`（`.agents/hooks/*.mjs`）をつなぐ。

### 4.1 構成

```
AGENTS.md                     AI 向けの共通の入口（公式 @tanstack/oracles ブロック＋独自ルール）
CLAUDE.md                     Claude Code 向け（@AGENTS.md を取り込み、フック・権限を案内）
.agents/
  hooks.json                  Antigravity 用フック定義（保護対象編集の確認・編集後 lint・終了時チェック）
  hooks/
    lib.mjs                   フック共通ヘルパ（パス正規化・保護対象判定・npm 実行）
    guard-protected-edits.mjs 保護ファイル編集前の確認要求（PreToolUse）
    lint-changed.mjs          編集したファイルの lint・整形（PostToolUse）
    check-on-stop.mjs         終了時の全体チェック（Stop）
  skills/                     TanStack Oracles 公式スキルへのポインタ（node_modules 内の実体を参照）
    oracles-setup/SKILL.md
    oracles-explore/SKILL.md
    oracles-design/SKILL.md
    oracles-review/SKILL.md
    oracles-evaluate-review/SKILL.md
.claude/
  settings.json               フックと権限（リポジトリで共有）
  hooks/
    check-on-stop.sh          終了時の全体チェック
    lint-changed.sh           編集したファイルの lint・整形
  skills/
    oracles-setup             -> ../../.agents/skills/oracles-setup
    oracles-explore           -> ../../.agents/skills/oracles-explore
    oracles-design            -> ../../.agents/skills/oracles-design
    oracles-review            -> ../../.agents/skills/oracles-review
    oracles-evaluate-review   -> ../../.agents/skills/oracles-evaluate-review
```

- **ポインタ方式を採る理由（`oracles-setup` 準拠）**: スキル本体と参照先ドキュメント（`glossary.md`・`oracle-checklist.md`・`instruments/`）はインストールされた `node_modules/@tanstack/oracles/` に同梱される。ポインタファイルにしておくことで、`npm install` 前でも壊れず、パッケージ更新時に常にインストール済みバージョンの公式スキルとドキュメントを参照できる。

### 4.2 `AGENTS.md` / `CLAUDE.md` に書くこと

- プロダクトの一言説明と、`docs/` の各文書への案内
- **`oracles-setup` 公式テンプレートの指示ブロック**（`<!-- BEGIN @tanstack/oracles (template 4) -->`〜`<!-- END @tanstack/oracles -->`）
- ポインタスキル一覧・オラクル以外の Vitest テスト層・コマンド（§2.7）
- 守ること:
  - 承認済みの `oracles/**`（Law・独立モデル）を勝手に変えない・緩めない
  - テストを `skip` / `only` / `test.fails` にしない。オラクル lint を無効化しない
  - 外部サービス（GitHub・AI）にテストからつながない。フェイクとフィクスチャを使う
- 書き分けの原則: コードには **How**、テスト・オラクルには **What**、コミットログには **Why**、コードコメントには **Why not** を書く
- 言語: 設計文書は日本語、コード・コメント・オラクル（Law ブロック含む）／テスト・コミットメッセージは英語

### 4.3 公式スキル一覧

| スキル | 使う場面 | 役割 |
|---|---|---|
| `oracles-setup` | 初期導入・アップグレード時 | `@tanstack/oracles`・`@tanstack/eslint-plugin-oracles`・Vitest 設定・ポインタ・初回 `oracle-gaps` の整備 |
| `oracles-explore` | 領域探索・初回オラクル作成時 | 実コードのプローブ・Potential Laws の提案・初回オラクル構築とバグ発見 |
| `oracles-design` | オラクル作成・変更・所有コード変更時 | 承認済み Law に基づくオラクル設計（Law ブロック・独立モデル・履歴・calibration）・ギャップ解消 |
| `oracles-review` | オラクル／所有コードのレビュー時 | ショートカット検出・ツールが見落とす弱点の点検・Instrument cards による検証 |
| `oracles-evaluate-review` | レビュー指摘の対応時 | 欠落のない台帳化・バグクラスのオラクル化と根治 |

### 4.4 フック

| フック | タイミング | 動き |
|---|---|---|
| `lint-changed.sh` / `lint-changed.mjs` | ファイルを編集した後（Claude Code: `PostToolUse` `Write\|Edit`、Antigravity: `.agents/hooks.json` の `PostToolUse`） | 編集したファイルに lint と整形をかけ、問題を AI に返す（Antigravity は `overwriteResult` で返す） |
| `check-on-stop.sh` / `check-on-stop.mjs` | AI が作業を終えようとしたとき（`Stop`） | `npm run check` を実行し、失敗したら終了させずに（Claude Code: exit 2、Antigravity: `decision: "continue"`）失敗内容を AI に返す。赤のまま終われない |

- Law 承認待ちの段階では未実装の失敗テストを書かずに会話や Issue で合意するため、`Stop` フックの `npm run check` と無理なく両立する。
- Claude Code の `check-on-stop.sh` は入力の `stop_hook_active` が `true` のとき終了 0 で抜け、Antigravity の `check-on-stop.mjs` は `continuationActive === true`・`fullyIdle === false`・`NO_TOOL_CALL` 以外の `terminationReason` のとき `decision: "stop"` を返して無限ループや強制停止時の再起動を防ぐ。
- Antigravity のフックスクリプトは Windows（`cmd /c` 経由）でも macOS / Linux でもそのまま動くよう Node.js（`.mjs`）で実装し、Antigravity の strict JSON 契約に合わせて標準出力へ JSON のみを返して終了 0 で抜ける。
- `package.json` や対応スクリプト・ツールが未整備の間は、どちらのフックも安全に何もしない（Claude Code は終了 0、Antigravity は `{}` / `decision: "stop"`）。
- 出典: [Claude Code Docs: Hooks](https://code.claude.com/docs/en/hooks)、[Best practices](https://code.claude.com/docs/en/best-practices)

### 4.5 権限

Claude Code では `.claude/settings.json` の権限設定で、Antigravity では `.agents/hooks.json` の `PreToolUse` フック（`guard-protected-edits.mjs` が `decision: "force_ask"` を返す）で、Law（仕様の正本）と品質の仕組みを AI が勝手に変えられないようにする。

| 対象 | 設定 | 理由 |
|---|---|---|
| `oracles/**` の編集 | 毎回確認（Claude Code: `ask`、Antigravity: `force_ask`） | コアの法則（Law）と独立モデルの正本。人の承認が要る |
| `.claude/**`・`.agents/**`（および Antigravity の `.agent/**`・`_agents/**`・`_agent/**`）・`CLAUDE.md`・`AGENTS.md`・`GEMINI.md` の編集 | 毎回確認 | ハーネス自体を AI が緩められないようにする |
| `vitest*.config.*`・`eslint*.config.*`・Biome 設定・Prettier 設定・CI のワークフローの編集 | 毎回確認 | テスト・オラクル lint の対象や基準を変えられないようにする |
| `npm run check`・`npm run test:oracles`・`npm run test:gaps`・`npm run lint:oracles`・`npx oracle-gaps` 等 | 許可（Claude Code: `.claude/settings.json` の `allow`。Antigravity ではマシンローカル設定のためリポジトリ共有対象外） | 毎回の確認なしで回せるようにする |

### 4.6 AI と人の分担

| 段階 | AI | 人 |
|---|---|---|
| Discovery / Explore | 実コードのプローブ、Potential Laws・具体例・質問の起案 | 質問に答える、方針・ルールを決める |
| Law 承認 | Law・authority・limits・受け入れ観点の整理 | **承認する（Adopted Laws に確定）** |
| Design & Implementation | オラクル（Law ブロック・モデル・履歴・calibration）・受け入れ・単体テスト・実装・リファクタ | `oracles/**` の作成・変更を確認する |
| Gap Check & Review | `oracle-gaps` 実行とギャップ解消、`oracles-review` / `oracles-evaluate-review` | Law 変更や未決設計の判断を承認する |
| PR | PR の作成、CI の失敗やレビュー指摘への対応 | **レビューとマージ** |

---

## 5. 用意する順番（フェーズ 1 の最初）

1. リポジトリの土台（TypeScript・Vitest・Biome・`npm run check`）
2. `oracles-setup` スキルに沿って `@tanstack/oracles`・`@tanstack/eslint-plugin-oracles`・`fast-check`・`vitest.oracle.config.ts`・`eslint.oracle.config.mjs` を組み込み、最初のオラクル 1 本＋`oracle-gaps`（0 gaps）を通す
3. ポートとフェイク、フィクスチャ、ジェネレータの置き場所
4. CI（`check` ワークフローの必須チェック化、`oracle-gaps` ワークフロー）
5. AI 開発ハーネス（`CLAUDE.md`・`AGENTS.md`・公式ポインタスキル・フック・権限）の確認
6. 以降、公式スキル（`oracles-explore` → `oracles-design` → `oracles-review`）と Vitest テスト層で進める
