---
name: bdd-cycle
description: Implement an approved @wip Gherkin scenario following PR-Storyboard's outside-in BDD and unit TDD cycle. Use only after a human has approved the .feature specification.
---

# bdd-cycle: 承認済みシナリオの実装

人に承認された `@wip` シナリオを、外側のループ（受け入れシナリオ）と内側のループ（単体 TDD）で実装し、`npm run check` を緑にして仕上げる手順。

## 開始前の確認

1. 対象の `.feature` が人に承認済みであり、`@wip` が付いていることを確認する。未承認なら実装に入らず `write-feature` の手順に戻る。
2. 関連する設計（`docs/DEVELOPMENT.md`・`docs/HARNESS.md` §2）を確認し、使うポート・フェイク・フィクスチャを把握する。
3. **承認済みの `.feature` は勝手に書き換えない。** 実装中に仕様の矛盾や抜けに気づいたら、いったん手を止めて理由を説明し、人の承認を取る。

## Step 1: 外側のループ — ステップ定義と「赤」の確認

1. 対象 `.feature` に対応するステップ定義を `tests/acceptance/<area>/<name>.steps.ts` に書く。
   - 複数 `.feature` で共有できるステップは `tests/support/steps/` に置く。
   - 前提データの組み立てには `tests/support/builders/` と `tests/fixtures/` を使う。
   - 外部サービス（GitHub・AI・ネットワーク）には一切つながず、ポートとフェイク（`tests/support/fakes/`）を使う。時刻・ID も固定する。
   - 並列実行で干渉しないよう、シナリオごとに `world` を初期化する。
2. `npm run test:wip` を実行する。
3. **実装がないことが理由で赤（失敗）になること**を確認する。ステップ定義の構文エラーや未結び付けによる失敗なら先に直す。

## Step 2: 内側のループ — 単体 TDD で部品を作る

受け入れシナリオを緑にするために必要な部品ごとに、次の 3 段階を繰り返す。

1. **Red**: 実装の隣（`src/**/*.test.ts`）に単体テストを書き、`npm run test:unit` で赤を確認する。
2. **Green**: そのテストを通す最小限の実装を書く。
3. **Refactor**: `npm run test:unit` が緑のままコードを整える。

必要に応じて次も追加する:
- **契約テスト**: `board.json` スキーマ、MCP ツールの入出力、記録済み GitHub API 応答などの境界を固定する。
- **スナップショットテスト**: 固定入力から生成されるボード HTML の意図しない変化を検知する。

厳守事項:
- `it.skip` / `describe.skip` / `it.only` / `describe.only` を書かない。
- テストを消したりアサーションを緩めたりして緑にしない。
- Core は外部サービスに直接依存させず、ポート（インタフェース）経由にする。
- 書き分けの原則を守る:
  - **コードには How**: 命名と構造で処理を表現する。
  - **テストコードには What**: 内部実装の詳細ではなく、保証する振る舞いをテスト名と検証で示す。
  - **コードコメントには Why not**: 自明な How/What の説明は書かず、別の自然な選択肢を採らなかった理由・制約・回避策の根拠だけを書く。

## Step 3: 外側のループ — シナリオの「緑」を確認

1. `npm run test:wip` を実行する。
2. まだ赤なら Step 2 に戻る。対象シナリオがすべて緑になったら Step 4 へ進む。

## Step 4: 仕上げと完了確認

1. 完了したシナリオから `@wip` タグを外す（`.feature` の編集なので、タグ除去のみであることを人に明示する）。
2. `npm run check` を実行し、lint・型チェック・単体・受け入れ・契約・スナップショットがすべて緑であることを確認する。
3. 完了の定義（`docs/PROCESS.md` §7 / `CONTRIBUTING.md`）を確認する:
   - [ ] 対象の振る舞いが承認済みシナリオとして書かれている
   - [ ] `@wip` が外れ、対象シナリオが緑
   - [ ] `npm run check` がすべて緑
   - [ ] テストに `skip` / `only` が残っていない
   - [ ] 書き分けの原則（コード=How・テスト=What・コメント=Why not・コミットログ=Why）を満たしている
   - [ ] 振る舞いや設定が変わった場合、関連する文書（`docs/`、README 等）が更新されている
   - [ ] フィクスチャやコードにシークレット・非公開コードが含まれていない
4. コミットする場合は、コミットログに **Why**（なぜこの変更が必要だったか）を英語・命令形で記す。
5. 変更内容・テスト結果・残課題があれば簡潔に報告する。
