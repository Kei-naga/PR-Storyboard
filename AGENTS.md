# PR-Storyboard AI エージェント向けガイド

**PR-Storyboard** は、プルリクエストを読む前に理解できるように、変更の背景・方針・影響範囲・リスクシグナルを 1 枚のボードにまとめるツール。

> 現在は設計〜フェーズ 1 立ち上げ段階。`package.json` やコードの土台が揃うまで、下記コマンドは予定（整備後にそのまま有効化される）。

## 参照する文書

作業を始める前に、関係する文書を読む。

- `docs/CONCEPT.md` — コンセプト（実現したいこと・大切にする原則）
- `docs/DEVELOPMENT.md` — 全体構成・Core パイプライン・MCP サーバ・チームサーバ・技術スタック・スケジュール
- `docs/PROCESS.md` — 開発プロセス（開発サイクル・テスト層・TanStack Oracles と受け入れテストの書き方・ブランチと PR・DoD）
- `docs/HARNESS.md` — テストハーネスと AI 開発ハーネスの設計
- `CONTRIBUTING.md` — 貢献ガイド（英語）

## 開発サイクル（TanStack Oracles + Vitest TDD）

振る舞いの変更は、守るべき法則（Law）と受け入れ観点を先に決めてから実装する（詳細: `docs/PROCESS.md` §3）。

1. **Discovery**: Issue や要件からストーリー・法則（Law）／ルール・具体例・質問を整理し、TanStack Oracles で固定する対象と Vitest 受け入れ／単体／スナップショットテストの対象を切り分ける。質問が残っているうちは次へ進まない。
2. **Spec / Law 承認**: **人の承認を待つ。** Law（主張・前提・独立モデル方針・対象モジュール）と受け入れ観点が承認されるまで、テストや実装コードを書かない。
3. **Implementation（外側から内側へ）**:
   - 外側のループ: 承認された Law を `oracles/**/*.oracle.test.ts`（`@tanstack/oracles`）、縦切りの利用フローを `tests/acceptance/**/*.test.ts`（Vitest）に書き、実装不在による「赤」を確認する。
   - 内側のループ: 単体テスト（`src/**/*.test.ts`）を書いて赤 → 最小の実装で緑 → リファクタリングを、オラクルと受け入れテストが緑になるまで繰り返す。
4. **Verification & 仕上げ**: オラクル対象コードに対して `npm run test:gaps`（`oracle-gaps`）で生き残るミュータント（検証漏れ）を確認・補強し、`npm run check` を緑にして PR を出す。

- **バグ修正**: 再現するオラクル（Law または反例の履歴）・受け入れテスト・単体テストのいずれかを先に書いて赤を確認してから直す。
- **リファクタリング**: 振る舞いと Law を変えないので `oracles/**` は原則変えず、`npm run check` と `npm run test:gaps` を緑のまま進める。

## スキル

共通スキルは `.agents/skills/` に置き、Claude Code 向けには `.claude/skills/` からシンボリックリンクで参照する。

- `define-spec` — Issue や要件から Discovery を行い、Law（TanStack Oracles 用）と受け入れ観点（Vitest 用）を整理して承認待ちで止める
- `oracle-cycle` — 承認済みの Law・受け入れ仕様を、オラクル／受け入れテスト → 単体 TDD → `oracle-gaps` 検証 → `npm run check` で実装して仕上げる

## コマンド（予定）

| コマンド | 用途 |
|---|---|
| `npm run check` | lint・型チェック・単体・オラクル・受け入れ・契約・スナップショット（E2E・`oracle-gaps` 除く。共通の入口） |
| `npm run test:unit` | 単体テストのみ（内側のループ） |
| `npm run test:oracle` | TanStack Oracles のみ（`oracles/**/*.oracle.test.ts`） |
| `npm run test:gaps` | `oracle-gaps` によるミューテーション（ギャップ）検証 |
| `npm run test:acceptance` | 受け入れテストのみ（`tests/acceptance/`） |
| `npm run test:e2e` | E2E テスト（外部サービス接続あり・手動／定期のみ） |
| `npm run lint` / `npm run typecheck` | 静的チェック |

## 守ること

- **承認済みの `oracles/**`（Law・独立モデル）を勝手に変えない・緩めない。** 振る舞いや Law を変えたいときは理由を書いて人に確認する。
- **テストを `skip` / `only` にしない。** テストを消したりアサーションを緩めたりして緑にしない。
- **独立モデル（`model`）に本番の実装やヘルパを流用しない。** 素朴で検証しやすい純粋な計算で期待値を算出する。
- **通常のチェックから外部サービス（GitHub・AI・ネットワーク）につながない。** ポート越しにフェイクと記録済みフィクスチャを使い、時刻・ID も固定する。AI の自由出力はテストの合否に使わない。
- **ハーネスや品質基準を勝手に緩めない。** `.claude/`・`.agents/`・`CLAUDE.md`・`AGENTS.md`・`vitest.config.*`・lint 設定・CI ワークフローの編集は人に確認する。
- **シークレットや非公開コードをコミットしない。** フィクスチャは公開リポジトリ由来または自作データに限る。

## 書き分けの原則（How / What / Why / Why not）

情報の置き場所を役割ごとに分け、同じ説明を重複させない。

| 場所 | 書くこと | 具体指針 |
|---|---|---|
| **コード** | **How** | どう実現するかを明確な命名と構造で表現する。自明な処理をコメントで言い換えない |
| **テストコード** | **What** | 何を保証する振る舞いかをテスト名・Law・検証で示す。内部実装の詳細に依存しない |
| **コミットログ** | **Why** | なぜその変更が必要だったか（背景・動機・意図）を英語・命令形で残す |
| **コードコメント** | **Why not** | なぜ別の自然な選択肢を採らなかったか・なぜこの制約や回避策が要るかだけを書く |

## 言語とブランチ運用

- **言語**: 設計文書（`docs/`）とエージェント向けガイドは日本語。コード・コメント・オラクル／テスト・コミットメッセージ（命令形）・`CONTRIBUTING.md` は英語。
- **ブランチ名**: `feat/...`・`fix/...`・`spec/...`・`docs/...`・`chore/...`。短命ブランチから PR を出し、マージコミットで取り込む（軽微な文書修正のみ `main` 直可）。
- **PR の確認**: `.github/pull_request_template.md` と `docs/PROCESS.md` §7 の完了の定義を満たすこと。
