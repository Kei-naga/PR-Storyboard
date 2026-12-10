---
name: oracle-cycle
description: Implement approved behavioral Laws and acceptance criteria using TanStack Oracles, Vitest acceptance/unit TDD, and oracle-gaps verification for PR-Storyboard. Use only after a human has approved the specification.
---

# oracle-cycle: 承認済み仕様・Law の実装と検証強化

人に承認された Law と受け入れ仕様を、外側のループ（オラクル・受け入れテスト）と内側のループ（単体 TDD）で実装し、`oracle-gaps` と `npm run check` を緑にして仕上げる手順。

## 開始前の確認

1. 対象の Law と受け入れ観点が人に承認済みであることを確認する。未承認なら実装に入らず `define-spec` の手順に戻る。
2. 関連する設計（`docs/DEVELOPMENT.md`・`docs/HARNESS.md` §2）を確認し、使うポート・フェイク・フィクスチャ・ジェネレータを把握する。
3. **承認済みの既存 `oracles/**` は勝手に書き換えたり緩めたりしない。** 実装中に Law の矛盾や抜けに気づいたら、いったん手を止めて理由を説明し、人の承認を取る。

## Step 1: 外側のループ — オラクル・受け入れテストと「赤」の確認

1. 承認された仕様に基づき、対象に応じたテストを書く。
   - **TanStack Oracles（該当領域がある場合）**: `oracles/<area>/<name>.oracle.test.ts` に `oracleProperty` を書く。
     - `owns` に判定対象の本番ファイルを明記する。
     - `law.statement` は英語で明確に書く。
     - `model` は本番の最適化・キャッシュ・内部ヘルパを流用せず、素朴で検算しやすい独立実装にする。
     - 共通ジェネレータは `tests/support/generators/` に置く。
   - **受け入れテスト（縦切りフローがある場合）**: `tests/acceptance/<area>/<name>.test.ts` に Vitest で書く。
     - 前提データの組み立てには `tests/support/builders/` と `tests/fixtures/` を使う。
   - 外部サービス（GitHub・AI・ネットワーク）には一切つながず、ポートとフェイク（`tests/support/fakes/`）を使う。時刻・ID も固定する。
   - 並列実行で干渉しないよう、テストごとに状態を独立して初期化する。
2. `npm run test:oracle` および `npm run test:acceptance` を実行する。
3. **実装がないことが理由で赤（失敗）になること**を確認する。テストやモデルの誤りによる失敗なら先に直す。

## Step 2: 内側のループ — 単体 TDD で部品を作る

オラクルと受け入れテストを緑にするために必要な部品ごとに、次の 3 段階を繰り返す。

1. **Red**: 実装の隣（`src/**/*.test.ts`）に単体テストを書き、`npm run test:unit` で赤を確認する。
2. **Green**: そのテストを通す最小限の実装を書く。
3. **Refactor**: `npm run test:unit` が緑のままコードを整える。

必要に応じて次も追加する:
- **契約テスト（`tests/contract/`）**: `facts` / `narrative` / `board` スキーマ、MCP ツールの入出力、記録済み GitHub API 応答などの境界を固定する。
- **スナップショットテスト**: 固定入力から生成されるボード HTML の意図しない変化を検知する。

厳守事項:
- `it.skip` / `describe.skip` / `it.only` / `describe.only` を書かない。
- テストを消したりアサーションを緩めたりして緑にしない。
- Core は外部サービスに直接依存させず、ポート（インタフェース）経由にする。
- 書き分けの原則を守る:
  - **コードには How**: 命名と構造で処理を表現する。
  - **テストコードには What**: 内部実装の詳細ではなく、保証する振る舞いと Law を示す。
  - **コードコメントには Why not**: 自明な How/What の説明は書かず、別の自然な選択肢を採らなかった理由・制約・回避策の根拠だけを書く。

## Step 3: 外側のループ — オラクル・受け入れテストの「緑」を確認

1. `npm run test:oracle` と `npm run test:acceptance` を実行する。
2. まだ赤なら Step 2 に戻る。すべて緑になったら Step 4 へ進む。

## Step 4: ギャップ検証 — `oracle-gaps` で検証漏れを潰す

オラクルが `owns` している実装ファイルに対して `npm run test:gaps` を実行する。

- 生き残るミュータント（ギャップ）が報告された場合:
  - 入力空間・境界ケースの不足であれば、`histories` や回帰ケースを補強する（`oracles/**` の編集時は変更理由を人に確認する）。
  - 不要な分岐や死んだコードが原因であれば、実装をシンプルに整理する。
  - そもそも仕様（Law）として未定義の振る舞いが見つかった場合は、人に確認して Law を追加する。
- 意図しない生き残りミュータントが解消されるまで確認する。

## Step 5: 仕上げと完了確認

1. `npm run check` を実行し、lint・型チェック・単体・オラクル・受け入れ・契約・スナップショットがすべて緑であることを確認する。
2. 完了の定義（`docs/PROCESS.md` §7 / `CONTRIBUTING.md`）を確認する:
   - [ ] 対象の振る舞い・Law が合意され、対応するオラクルまたは受け入れテストが書かれている
   - [ ] オラクル対象コードに対して `npm run test:gaps` を実行し、意図しない生き残りミュータントがない
   - [ ] `npm run check` がすべて緑
   - [ ] テストに `skip` / `only` が残っていない
   - [ ] 書き分けの原則（コード=How・テスト=What・コメント=Why not・コミットログ=Why）を満たしている
   - [ ] 振る舞いや設定が変わった場合、関連する文書（`docs/`、README 等）が更新されている
   - [ ] フィクスチャやコードにシークレット・非公開コードが含まれていない
3. コミットする場合は、コミットログに **Why**（なぜこの変更が必要だったか）を英語・命令形で記す。
4. 変更内容・テスト結果（`oracle-gaps` の結果を含む）・残課題があれば簡潔に報告する。
