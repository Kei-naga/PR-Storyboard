---
name: write-feature
description: Run BDD Discovery (Example Mapping) and Formulation (writing @wip Gherkin .feature specs) for PR-Storyboard. Use when turning an issue or requirement into behavior specifications before any implementation begins.
---

# write-feature: Discovery と Formulation

Issue や要件から振る舞いの仕様（`.feature`）を起こし、人の仕様承認を得るための手順。
**人の承認が得られるまで、ステップ定義や実装コードには絶対に進まない。**

## 事前確認

1. `docs/PROCESS.md`（§2, §3, §5）と関連する `docs/DEVELOPMENT.md` の節を読む。
2. 既存の `features/` があれば確認し、重複・矛盾や既存の語彙（ドメイン用語）を揃える。

## Step 1: Discovery（Example Mapping）

対象の機能について、次の 4 種類を Markdown で整理して人に提示する。

- **ストーリー**: 誰が・何のために・何をしたいか
- **ルール**: 守るべき決まり（1 つずつ箇条書き）
- **具体例**: 各ルールに対して 1 つ以上の具体的な場面（正常系・境界値・異常系）
- **質問**: 仕様として未決・曖昧なこと

確認ポイント:
- ルールが多すぎる、または具体例が思いつかない場合は、ストーリーの分割を提案する。
- **質問が 1 つでも残っている場合は、ここで作業を止めて人に質問を返す。** 仮定で埋めずに回答を待つ。

## Step 2: Formulation（`.feature` の作成）

すべての質問が解消し、ルールと具体例に合意できてから `.feature` を書く。

### 配置先（`docs/PROCESS.md` §5.3）

機能領域に合わせて `features/` 配下に置く:

- `features/analyze/` — 決定的解析（ノイズ分類・リスクシグナル・依存グラフ）
- `features/board/` — ボードの内容と描画（セクション・鮮度表示・事実と推定の区別）
- `features/narrative/` — 要約の検証（スキーマ・根拠の実在・必須セクション）
- `features/mcp/` — MCP ツールとしての振る舞い
- `features/publish/` — PR コメントとチームサーバへの公開
- `features/server/` — チームサーバ（アップロード認証・閲覧認証・ビューア）
- `features/action/` — GitHub Actions での自動生成

### Gherkin の書き方（厳守）

- **英語で書く**（`Feature` / `Rule` / `Scenario` / `Scenario Outline` / `Given` / `When` / `Then` / `And`）。
- **宣言的に書く**: 「何が起きるか」を書き、「どう操作するか」や内部実装（関数名・ツール名・ファイル形式など利用者に見えないもの）は書かない。
- **1 シナリオ 1 振る舞い**: `Then` が別々の振る舞いを確かめ始めたらシナリオを分ける。シナリオ名は振る舞いを一文で表す。
- **ルールが複数あるときは `Rule:` で分ける**（Example Mapping のルールと 1 対 1 に対応させる）。
- **表で並ぶ具体例・境界値は `Scenario Outline` + `Examples` を使う。**
- **`Background` は最小限にする**（全シナリオに本当に共通する前提だけ）。
- **タグ**:
  - 新規・未実装のシナリオには **`@wip`** を付ける。
  - 必要に応じて `@slow` / `@security` / `@e2e` を付ける。
- **決定的な振る舞いだけを書く**: AI の自由生成出力そのものは合否に使わず、記録済み要約や検証・描画・公開などの決定的な振る舞いを記述する。
- 既存の承認済み `.feature` を変更する必要がある場合は、変更理由を明記して人の確認を取る。

## Step 3: 仕様レビュー待ち（ここで必ず停止）

作成した `.feature` と Example Mapping との対応を簡潔にまとめ、人にレビューと承認を依頼する。

- **実装（ステップ定義・単体テスト・プロダクトコード）には進まない。**
- コミット／PR 構成の目安を伝える:
  - 小さな機能: 実装 PR の最初のコミットを `.feature` のみにする。
  - 大きな機能・方針に関わる機能: `spec/...` ブランチで `.feature` だけの PR を先に出す。
  - 仕様コミットのログには **Why**（なぜこの振る舞いが必要か）を残す。
- 人が承認した後に `bdd-cycle` スキルで実装へ進む。
