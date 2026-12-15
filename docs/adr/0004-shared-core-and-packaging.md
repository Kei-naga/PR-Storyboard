# ADR-0004: 決定的処理を Core に集約し、各入口で共有する

- ステータス: Accepted
- 日付: 2026-12-14

## 文脈

ボードを作る入口は 3 つある。

- 自動生成（GitHub Actions）
- 手動生成（MCP）
- チームサーバ

入口ごとに解析・検証・描画を実装すると、結果がずれる。

## 決定

- **決定的処理・スキーマ・描画を Core（ライブラリ＋CLI）に集約する。** MCP サーバ・GitHub Action・チームサーバは Core を共有する。
- **パイプライン**:
  1. collect: PR を取得する
  2. analyze: 決定的解析で facts を作る
  3. narrative: 外部の AI が書く
  4. validate: narrative を検証する
  5. render: board を作る
  6. publish: 公開する
- **単一パッケージで始める。**
  - `core` / `cli` / `mcp` / `server` のモジュール境界は保つ。
  - 配布を分ける必要が出た段階で、モノレポに切り出す。
- **スキーマの正本は Zod とする**（facts / narrative / board）。
  - 実行時検証・型・JSON Schema を Zod から生成する。
  - 保存データには `schemaVersion` を持たせる。
- **SCM は当面 GitHub だけとする。** 外部サービスはポート（インタフェース）越しに使い、アダプタを差し替えられるようにする。
- **技術スタック**: TypeScript / Node.js、npm、Biome。チームサーバは Hono で作り、UI フレームワークは使わない。
- **配布形態**: OSS として、次の 4 つで配布する。
  - npm パッケージ
  - GitHub Action
  - チームサーバの Docker イメージ
  - Claude Code プラグイン

## 結果

- 入口が違っても、同じ PR・同じ SHA なら同じ facts と検証結果になる。
- 依存パッケージとバージョンの正本は `package.json`、モジュール構成の正本は `src/` である。
