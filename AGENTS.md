# PR-Storyboard AI エージェント向けガイド

**PR-Storyboard** は、プルリクエストを読む前に理解できるように、変更の背景・方針・影響範囲・リスクシグナルを 1 枚のボードにまとめるツール。

> 現在は設計〜フェーズ 1 立ち上げ段階。`package.json` やコードの土台が揃うまで、下記コマンドは予定（整備後にそのまま有効化される）。

## 参照する文書

作業を始める前に、関係する文書を読む。

- `docs/CONCEPT.md` — コンセプト（実現したいこと・大切にする原則）
- `docs/DEVELOPMENT.md` — 全体構成・Core パイプライン・MCP サーバ・チームサーバ・技術スタック・スケジュール
- `docs/PROCESS.md` — 開発プロセス（TanStack Oracles 公式スキルに沿った開発サイクル・テスト層・ブランチと PR・DoD）
- `docs/HARNESS.md` — テストハーネスと AI 開発ハーネスの設計
- `CONTRIBUTING.md` — 貢献ガイド（英語）

<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

This repository tests its design with `@tanstack/oracles`. An oracle
captures the code's design as laws and enforces them against an independent
model. Work oracle first, production second.

**Who owns what.** The laws belong to the people who maintain this
repository: what the code promises, the authority for each promise, and its
limits. Propose a law, but do not adopt or change one without their
approval. The production code that the oracles own is yours. Whenever you
change it, do a good job, not a minimal or lazy one: the fast, small,
elegant version, as an optimizing compiler for the oracle would write it.
Anything that keeps every oracle passing is allowed, so a big refactor is
fine when it makes the code better; the oracle is the review. Keep it in
proportion to the task: improve the code the work touches, and when you see
a larger win elsewhere, offer it instead of turning the task into a long
optimization project.

**How the work goes.**

- **Probe first.** Before you propose anything, call the real code with
  small scripts and show what they print. Every law and every finding comes
  with a probe that can be rerun.
- **Propose the laws, then build only the approved ones.** Each law is a
  "For every …" sentence with where its promise is written: the docs, a
  test, or a maintainer's decision. A question nobody has decided is fine:
  state it as a limit.
- **Red first, like TDD, but the oracle goes red.** A bug becomes a law and
  a history that fail on the unchanged code. Then fix production at once,
  and show the run going green.
- **Never weaken or quarantine an oracle:** no skip, no `test.fails`, no
  loosened expectation, no switch that turns a check off.
- **Build the strongest model the laws need.** Compare every observable
  result they speak about. The model states the rule a user relies on,
  never the code's algorithm, even when the docs describe that algorithm.
  Give each law a calibration: a wrong answer the check must reject.
- **Run the oracles only through the gap check, never Vitest alone.** It
  prints each test file's result first, then each gap as it is judged, and
  ends with one `oracle-gaps: done` line. A run
  can take minutes: start it in the background with output to a log at a
  path of its own (never a fixed path under `/tmp`), and read the new lines
  every few seconds, acting on a failure first. Stop a
  run only by the process ID you recorded, never by name.
- **Green is not done.** A gap is a change to the owned code that no law
  notices. There are no equivalent mutants: never call one equivalent.
  Widen the histories or the check until the oracle sees it, and keep going
  until a bug or a design question turns up.
- **Report classes of bugs:** the rule broken, and the measured share of
  generated inputs that break it. Never call one minor.

**Skills.**

- To explore an area of the code (or the whole repository), find where an
  oracle would help, or propose a new one, read
  `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md` in full
  and follow it.
- Before you create or change an oracle, or change production code that an
  oracle owns, read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`
  in full and follow it.
- Before you review oracle work, read
  `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md` in full.
- Before you act on review findings, read
  `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md`
  in full.
- Lint each oracle file and each changed production file after you edit it.
  Fix every report. Do not disable a rule.
- Typecheck each oracle file after you edit it (Vitest strips types without
  checking them).
- Oracle files: `oracles/**/*oracle*.test.ts`. Gap check: `npx oracle-gaps --package . --config vitest.oracle.config.ts --source <src/file.ts> --seed <n>`.

<!-- END @tanstack/oracles -->

## スキル（リポジトリ内のポインタ）

公式スキル本体は `@tanstack/oracles` パッケージ内（`node_modules/@tanstack/oracles/skills/`）にあり、`.agents/skills/` のポインタ（Claude Code 向けには `.claude/skills/` からシンボリックリンク）経由で参照する。

- `oracles-setup` — `@tanstack/oracles`・`@tanstack/eslint-plugin-oracles`・Vitest 設定・ポインタのセットアップとアップグレード
- `oracles-explore` — 既存コードのプローブ・オラクル候補と Law 案の提案・初回オラクル構築
- `oracles-design` — 承認済み Law に基づくオラクル設計・作成・変更・所有コード変更・ギャップ解消
- `oracles-review` — オラクルと所有コード変更のレビュー（ショートカットや見落としの検出）
- `oracles-evaluate-review` — レビュー指摘の台帳化とバグクラスの根治

## オラクル以外のテスト層と使い分け

コアの不変条件・状態遷移・検証ロジック（`analyze` / `validate` / `publish`・`server` の状態・認可）は上記の TanStack Oracles で検証する。一方、以下の層は素の Vitest で簡潔に書く（詳細: `docs/PROCESS.md` §4〜§5）。

- **受け入れテスト**（`tests/acceptance/**/*.test.ts`）: CLI / MCP / チームサーバの入口から出口までの縦切りフロー
- **単体テスト**（`src/**/*.test.ts`）: 部品単位の素早い検証（オラクルファイル内に通常テストは混ぜない）
- **契約テスト**（`tests/contract/**/*.test.ts`）: Zod / JSON Schema、MCP 入出力、記録済み GitHub API 応答
- **スナップショットテスト**: 固定入力からのボード HTML 描画

## コマンド（予定）

| コマンド | 用途 |
|---|---|
| `npm run check` | Biome lint・`lint:oracles`・型チェック・単体・オラクル（ベースライン）・受け入れ・契約・スナップショット（E2E・`oracle-gaps` 除く。共通の入口） |
| `npm run test:unit` | 単体テストのみ |
| `npm run test:oracles` | TanStack Oracles の Vitest ベースライン（`vitest.oracle.config.ts`） |
| `npm run test:gaps` | `oracle-gaps` によるギャップ検証（オラクル／所有コード変更時の本検証） |
| `npm run test:acceptance` | 受け入れテストのみ（`tests/acceptance/`） |
| `npm run test:e2e` | E2E テスト（外部サービス接続あり・手動／定期のみ） |
| `npm run lint` / `npm run lint:oracles` / `npm run typecheck` | Biome 静的チェック・`@tanstack/eslint-plugin-oracles`・TypeScript 型チェック |

## 守ること

- **承認済みの `oracles/**`（Law・独立モデル）を勝手に変えない・緩めない。** Law の採用・変更には人の承認を取る。
- **テストを `skip` / `only` / `test.fails` にしない。** テストを消したりアサーションを緩めたりして緑にしない。
- **オラクルファイルには `oracleProperty` のみを置き、通常テストを混ぜない。** `@tanstack/eslint-plugin-oracles` の報告は無効化せずすべて直す。
- **通常のチェックから外部サービス（GitHub・AI・ネットワーク）につながない。** ポート越しにフェイクと記録済みフィクスチャを使い、時刻・ID・シードも固定する。AI の自由出力はテストの合否に使わない。
- **ハーネスや品質基準を勝手に緩めない。** `.claude/`・`.agents/`・`CLAUDE.md`・`AGENTS.md`・`vitest*.config.*`・`eslint*.config.*`・Biome 設定・CI ワークフローの編集は人に確認する。
- **シークレットや非公開コードをコミットしない。** フィクスチャは公開リポジトリ由来または自作データに限る。

## 書き分けの原則（How / What / Why / Why not）

情報の置き場所を役割ごとに分け、同じ説明を重複させない。

| 場所 | 書くこと | 具体指針 |
|---|---|---|
| **コード** | **How** | どう実現するかを明確な命名と構造で表現する。自明な処理をコメントで言い換えない |
| **テスト・オラクル** | **What** | 何を保証する振る舞いかを Law ブロック・`oracleProperty`・テスト名と検証で示す。内部実装の詳細に依存しない |
| **コミットログ** | **Why** | なぜその変更が必要だったか（背景・動機・意図）を英語・命令形で残す |
| **コードコメント** | **Why not** | なぜ別の自然な選択肢を採らなかったか・なぜこの制約や回避策が要るかだけを書く（オラクルファイル先頭の Law ブロックは除く） |

## 言語とブランチ運用

- **言語**: 設計文書（`docs/`）とエージェント向けガイドの独自部分は日本語。コード・コメント・オラクル（Law ブロック含む）／テスト・コミットメッセージ（命令形）・`CONTRIBUTING.md` は英語。
- **ブランチ名**: `feat/...`・`fix/...`・`spec/...`・`docs/...`・`chore/...`。短命ブランチから PR を出し、マージコミットで取り込む（軽微な文書修正のみ `main` 直可）。
- **PR の確認**: `.github/pull_request_template.md` と `docs/PROCESS.md` §7 の完了の定義を満たすこと。
