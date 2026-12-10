# PR-Storyboard ハーネス設計

> [開発プロセス](./PROCESS.md) の開発サイクルを支える仕組みの設計。
> 2 つのハーネスを扱う。
>
> - **テストハーネス**: オラクル（Law）・受け入れ・単体テストを、速く・決定的に・外部サービスなしで実行し、`oracle-gaps` で検証の抜けを機械的に炙り出す仕組み（§2〜§3）
> - **AI 開発ハーネス**: AI エージェントが同じ規律とサイクルを守って開発できるようにする仕組み（§4）
>
> どちらもフェーズ 1（生成の土台）の最初に用意する。ここに書くファイル構成・コマンドは予定であり、実装時に確定する。

---

## 1. 設計の原則

1. **入口は 1 つ**: 人も CI も AI も、同じコマンド（`npm run check`）で同じチェックを回す。
2. **速く・決定的に**: 通常のチェックは外部サービス（GitHub・AI・ネットワーク）に一切つながず、数十秒以内で終わる。時刻・ID・ジェネレータのシードも固定できるようにする。
3. **仕様と実装のずれ・検証の抜けを機械で止める**: コアの不変条件は TanStack Oracles で独立モデル＋生成入力に対して検証し、`oracle-gaps`（ミューテーション検証）で検証漏れ（生き残るミュータント）を機械的に検出する。
4. **外部とのつなぎ目は差し替えられる形にする**: Core は外部サービスに直接依存せず、インタフェース（ポート）越しに使う。テストでは偽物（フェイク）に差し替える。
5. **AI にも同じ規律を**: AI が「テストを飛ばす」「承認済みの Law を緩める」「赤のまま終える」ことを、お願いではなく仕組みで防ぐ。

---

## 2. テストハーネス

### 2.1 実行基盤

- **ランナーは Vitest に統一する。** 単体・オラクル・受け入れ・契約・スナップショットをすべて同じランナー・同じ型チェックで動かす。
- **コアの不変条件検証に TanStack Oracles（`@tanstack/oracles`）を使う。**
  - プロパティベーステスト・モデルベーステスト・ファジング・ミューテーション検証を組み合わせ、手書きの具体例だけでは見落としやすいエッジケースや AI 実装の回帰を検出する。
  - `oracleProperty` で法則（`law`）・対象コード（`owns`）・生成履歴（`histories`）・単純な独立モデル（`model`）・実行ドライバ（`driver`）・照合（`check`）を定義する。
  - `oracle-gaps` CLI により、`owns` で指定した本番コードへ小さな変異（ミュータント）を注入してオラクルを実行し、生き残ったミュータント＝検証の抜けを報告させる。
  - 出典: [TanStack Oracles](https://tanstack.com/oracles)
- **縦切りの受け入れテストは素の Vitest で書く。** Gherkin（`.feature`）とステップ定義の翻訳層は持たず、TypeScript で直接ビルダーとフェイクを組み合わせて検証する。

### 2.2 ディレクトリ構成（予定）

```
oracles/                      振る舞いの法則（TanStack Oracles、*.oracle.test.ts）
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
- オラクルのランダム生成（`histories`）はシードを出力・再現できるようにし、失敗した反例を固定の回帰ケースとして残せるようにする。
- ボード HTML のスナップショットは、固定した入力から作る。スナップショットの更新は意図した変更のときだけ行い、PR で差分を確認する。
- 並列実行しても互いに影響しないよう、テストごとにフェイクと状態を独立して初期化する。

### 2.7 コマンド（予定）

| コマンド | 内容 | 使う場面 |
|---|---|---|
| `npm run check` | lint・型チェック・単体・オラクル・受け入れ・契約・スナップショット（E2E・`oracle-gaps` 除く） | 人・CI・AI の共通の入口 |
| `npm run test:unit` | 単体テストのみ | 内側のループ（TDD） |
| `npm run test:oracle` | TanStack Oracles のみ（`oracles/**/*.oracle.test.ts`） | Law の赤／緑確認 |
| `npm run test:gaps` | `oracle-gaps` によるミューテーション（ギャップ）検証 | 実装仕上げ・リファクタ後・CI |
| `npm run test:acceptance` | 受け入れテストのみ（`tests/acceptance/`） | 縦切りフロー確認 |
| `npm run test:e2e` | E2E テスト（外部サービス接続あり） | 定期実行・手動 |
| `npm run lint` / `npm run typecheck` | 静的チェック | 保存時・コミット前 |

- `oracle-gaps` はミュータントごとにオラクルを反復実行するため、`npm run check`（数十秒以内）からは分離し、`npm run test:gaps` として仕上げ時と CI で回す。
- `vitest.config.ts` は `oracle-gaps` の静的オラクル検出と相性がよい構成にする（必要ならオラクル専用の Vitest 設定を切り出す）。

### 2.8 CI

| ワークフロー | トリガー | 内容 |
|---|---|---|
| `check` | PR・`main` への push | `npm run check`。必須チェックにする |
| `oracle-gaps` | PR（オラクル対象コードの変更時）・定期・手動 | `npm run test:gaps`。生き残るミュータントを検出 |
| `e2e` | 定期（毎日）・手動 | `npm run test:e2e`。検証用リポジトリに PR を作り、Action・チームサーバ・PR コメントまで通す |
| `quality-eval` | 手動・モデルやプロンプトの変更時 | 評価用の PR セットで要約を生成し、点数を記録する（合否には使わない） |

- lint（Biome の `noFocusedTests` / `noSkippedTests`）で `it.only` / `describe.skip` などのテストの `skip` / `only` を禁止する。

---

## 3. 生成品質の評価（参考）

AI の要約は毎回変わるので、オラクルや受け入れテストでは扱わず、別の仕組みで測る。

- **評価用の PR セット**: フェーズ 0（価値検証）で作った 20〜30 件の PR と、人が付けた期待値（主な変更理由・読むべきファイル・見落としてはいけないリスク）。
- **測ること**: 読むべきファイルの一致率、リスクの見落とし、根拠の誤り、PR 説明との乖離の検出率。
- **記録**: 結果を残し、モデル・プロンプト・Core の変更の前後で比べる。

---

## 4. AI 開発ハーネス

AI エージェント（Claude Code・Codex・Antigravity など）が、人と同じ開発サイクルと規律で開発できるようにする。共通のルールとスキルは `AGENTS.md` と `.agents/skills/` に置き、Claude Code 向けには `CLAUDE.md`（`@AGENTS.md` で取り込み）・`.claude/skills/`（シンボリックリンク）・`.claude/settings.json`（フックと権限）をつなぐ。

### 4.1 構成

```
AGENTS.md                     AI 向けの共通の入口（ルール・コマンド・文書への案内）
CLAUDE.md                     Claude Code 向け（@AGENTS.md を取り込み、フック・権限を案内）
.agents/
  skills/
    define-spec/SKILL.md      Discovery と Law／受け入れ仕様の設計（承認待ちで停止）
    oracle-cycle/SKILL.md     承認済み仕様の実装（オラクル・受け入れ・単体 TDD・oracle-gaps）
.claude/
  settings.json               フックと権限（リポジトリで共有）
  hooks/
    check-on-stop.sh          終了時の全体チェック
    lint-changed.sh           編集したファイルの lint・整形
  skills/
    define-spec               -> ../../.agents/skills/define-spec
    oracle-cycle              -> ../../.agents/skills/oracle-cycle
```

### 4.2 `AGENTS.md` / `CLAUDE.md` に書くこと

- プロダクトの一言説明と、`docs/` の各文書への案内
- 開発サイクル（[開発プロセス](./PROCESS.md) §3）の要点
- コマンド（§2.7）
- 守ること:
  - 承認済みの `oracles/**`（Law・独立モデル）を勝手に変えない・緩めない。変更したいときは理由を書いて人に確認する
  - テストを `skip` / `only` にしない。テストを消したり緩めたりして緑にしない
  - 外部サービス（GitHub・AI）にテストからつながない。フェイクとフィクスチャを使う
- 書き分けの原則: コードには **How**、テストコードには **What**、コミットログには **Why**、コードコメントには **Why not** を書く
- 言語: 文書は日本語、コード・コメント・オラクル／テスト・コミットメッセージは英語

### 4.3 スキル

| スキル | 使う場面 | 手順の要点 |
|---|---|---|
| `define-spec` | Issue や要件から振る舞い・Law を起こすとき | ストーリー・Law・具体例・質問を整理 → 質問を人に返す → 質問が解消したら Law（対象・前提・独立モデル方針）と受け入れ観点をまとめて **人の承認を待つ**（コードは書かずに止める） |
| `oracle-cycle` | 承認済みの Law・受け入れ仕様を実装するとき | オラクル（`oracles/`）と受け入れテスト（`tests/acceptance/`）を書いて赤を確認 → 単体 TDD で実装して緑 → `npm run test:gaps` で検証漏れを確認・補強 → `npm run check` で仕上げ |

### 4.4 フック

| フック | タイミング | 動き |
|---|---|---|
| `lint-changed.sh` | ファイルを編集した後（`PostToolUse`、`Write` / `Edit`） | 編集したファイルに lint と整形をかけ、問題を AI に返す |
| `check-on-stop.sh` | AI が作業を終えようとしたとき（`Stop`） | `npm run check` を実行し、失敗したら終了させずに（exit 2）失敗内容を AI に返す。赤のまま終われない |

- `define-spec` ではコード（未実装の失敗テスト）を書かずに Law・受け入れ観点の承認を取るため、`Stop` フックの `npm run check` と無理なく両立する。
- `check-on-stop.sh` は入力の `stop_hook_active` が `true` のとき終了 0 で抜け、無限ループを防ぐ。
- `package.json` や対応スクリプト・ツールが未整備の間は、どちらのフックも安全に何もしない（終了 0）。
- 出典: [Claude Code Docs: Hooks](https://code.claude.com/docs/en/hooks)、[Best practices](https://code.claude.com/docs/en/best-practices)

### 4.5 権限

`.claude/settings.json` の権限設定で、Law（仕様の正本）と品質の仕組みを AI が勝手に変えられないようにする。

| 対象 | 設定 | 理由 |
|---|---|---|
| `oracles/**` の編集 | 毎回確認（ask） | コアの法則（Law）と独立モデルの正本。人の承認が要る |
| `.claude/**`・`.agents/**`・`CLAUDE.md`・`AGENTS.md` の編集 | 毎回確認 | ハーネス自体を AI が緩められないようにする |
| `vitest.config.*`・lint 設定・CI のワークフローの編集 | 毎回確認 | テストの対象や基準を変えられないようにする |
| `npm run check`・`npm run test:oracle`・`npm run test:gaps` などのコマンド | 許可（allow） | 毎回の確認なしで回せるようにする |

### 4.6 AI と人の分担

| 段階 | AI | 人 |
|---|---|---|
| Discovery | ストーリー・Law 候補・具体例・質問の叩き台 | 質問に答える、方針・ルールを決める |
| Spec / Law 承認 | Law と独立モデル方針・受け入れ観点の整理 | **承認する** |
| Implementation | オラクル・受け入れ・単体テスト・実装・リファクタリング | 新規／変更される `oracles/**` を確認する |
| Verification | `oracle-gaps` の実行と抜けの調査・補強案の提示 | Law 追加や例外判断を承認する |
| PR | PR の作成、CI の失敗やレビュー指摘への対応 | **レビューとマージ** |

---

## 5. 用意する順番（フェーズ 1 の最初）

1. リポジトリの土台（TypeScript・Vitest・Biome・`npm run check`）
2. `@tanstack/oracles` の組み込みと、最初のオラクル 1 本＋`oracle-gaps` を通す
3. ポートとフェイク、フィクスチャ、ジェネレータの置き場所
4. CI（`check` ワークフローの必須チェック化、`oracle-gaps` ワークフロー）
5. AI 開発ハーネス（`CLAUDE.md`・`AGENTS.md`・スキル・フック・権限）
6. 以降、機能ごとに `define-spec` → `oracle-cycle` で進める
