---
name: define-spec
description: Run Discovery and formulate behavioral Laws (for TanStack Oracles) and acceptance criteria (for Vitest) for PR-Storyboard. Use when turning an issue or requirement into approved specifications before any code is written.
---

# define-spec: Discovery と Law／受け入れ仕様の設計

Issue や要件から守るべき法則（Law）と受け入れ観点を整理し、人の仕様承認を得るための手順。
**人の承認が得られるまで、オラクル・テスト・実装コードは一切書かない。**

## 事前確認

1. `docs/PROCESS.md`（§2, §3, §5）と関連する `docs/DEVELOPMENT.md` の節を読む。
2. 既存の `oracles/` と `tests/acceptance/` があれば確認し、既存の語彙（ドメイン用語）・Law・対象モジュールの重複や矛盾がないか確認する。

## Step 1: Discovery（発見）

対象の機能について、次の 4 種類を Markdown で整理して人に提示する。

- **ストーリー**: 誰が・何のために・何をしたいか
- **法則（Law）／ルール**: 入力や状態が変わっても常に成り立つべき決まり（1 つずつ箇条書き）
- **具体例**: 各ルールに対する代表的な場面・境界値・異常系
- **質問**: 仕様として未決・曖昧なこと

確認ポイント:
- ルールが多すぎる、または Law や具体例が思いつかない場合は、ストーリーの分割を提案する。
- **質問が 1 つでも残っている場合は、ここで作業を止めて人に質問を返す。** 仮定で埋めずに回答を待つ。

## Step 2: 検証層の切り分けと Law／受け入れ仕様の設計

すべての質問が解消してから、どの層で何を保証するかを整理する（目安: `docs/PROCESS.md` §5.1）。

### TanStack Oracles で固定する対象（コアの不変条件・状態遷移・検証ロジック）

該当する振る舞いごとに、以下を整理する:

- **配置先と `id` 案**: `oracles/<area>/<name>.oracle.test.ts`（`analyze` / `validate` / `publish` / `server`）
- **`owns`（対象モジュール）**: このオラクルが判定する実装ファイル（`oracle-gaps` の対象）
- **`law.statement`（英語）**: 入力や操作列が変わっても必ず成り立つ不変条件を簡潔に記述
- **`histories`（入力・操作列の生成方針）**: `fast-check` 等で生成する入力空間と、明示的に含める境界値・異常系
- **`model`（独立モデルの方針）**: 本番コードの最適化やヘルパを流用せず、素朴な純粋関数や `Map`/`Set` で期待値を計算する方針
- **決定性の確認**: 外部サービス・AI の自由出力・現在時刻に依存しないこと

### 素の Vitest で固定する対象

- **受け入れテスト（`tests/acceptance/`）**: 入口（CLI / MCP / チームサーバ）から出口までの縦切りフローと検証観点
- **契約テスト（`tests/contract/`）**: Zod / JSON Schema、MCP 入出力、記録済み GitHub API 応答
- **スナップショット（Vitest）**: 固定入力からのボード HTML 描画

既存の承認済み `oracles/**` を変更する必要がある場合は、変更理由と影響範囲を明記して人の確認を取る。

## Step 3: 仕様・Law レビュー待ち（ここで必ず停止）

整理した Law 設計と受け入れ観点を簡潔にまとめ、人にレビューと承認を依頼する。

- **この段階ではオラクル・テスト・実装ファイルを作成しない**（未実装の失敗テストを作らないことで、`Stop` フックの `npm run check` を緑に保つ）。
- 大きな機能・方針に関わる機能であれば、Issue や設計メモへ仕様を残すことを提案する。
- 人が承認した後に `oracle-cycle` スキルで実装へ進む。
