# PR-Storyboard ハーネス設計

> [開発プロセス](./PROCESS.md) の BDD サイクルを支える仕組みの設計。
> 2 つのハーネスを扱う。
>
> - **テストハーネス**: シナリオと単体テストを、速く・決定的に・外部サービスなしで実行するための仕組み（§2〜§3）
> - **AI 開発ハーネス**: AI エージェントが同じ BDD サイクルを守って開発できるようにする仕組み（§4）
>
> どちらもフェーズ 1（生成の土台）の土台として用意する。具体的なコマンドや設定の詳細は `package.json`・`vitest.config.ts`・`biome.json`・`.claude/settings.json` を正本とする。

---

## 1. 設計の原則

1. **入口は 1 つ**: 人も CI も AI も、同じコマンド（`npm run check`）で同じチェックを回す。
2. **速く・決定的に**: 通常のチェックは外部サービス（GitHub・AI・ネットワーク）に一切つながず、数十秒以内で終わる。時刻や ID も固定できるようにする。
3. **仕様と実装のずれを機械で止める**: シナリオに対応する実装がない、ステップが足りない、といったずれは、テスト実行時にエラーにする。
4. **外部とのつなぎ目は差し替えられる形にする**: Core は外部サービスに直接依存せず、インタフェース（ポート）越しに使う。テストでは偽物（フェイク）に差し替える。
5. **AI にも同じ規律を**: AI が「テストを飛ばす」「仕様を書き換える」「赤のまま終える」ことを、お願いではなく仕組みで防ぐ。

---

## 2. テストハーネス

### 2.1 実行基盤

- **ランナーは Vitest に統一する。** 単体テストも受け入れシナリオも同じランナー・同じ型チェックで動かす。
- **シナリオは vitest-cucumber で実行する。** `.feature` を読み込み、ステップ定義と結び付けて Vitest のテストとして動かす。
  - `.feature` にあるシナリオに対応する実装がない、ステップ定義が足りない、シナリオ名が一致しない、といったずれは、テスト収集の時点でエラーになる。仕様と実装のずれを放置できない。
  - タグ（`@wip` / `@e2e` など）で実行対象を絞れる。
  - 出典: [vitest-cucumber](https://github.com/amiceli/vitest-cucumber)

### 2.2 ディレクトリ構成

```
features/                     振る舞いの仕様（.feature、英語）
  analyze/ board/ narrative/ mcp/ publish/ server/ action/
tests/
  acceptance/                 ステップ定義（.feature ごとに 1 ファイル）
    analyze/files-to-read.steps.ts
  support/                    ハーネス本体
    world.ts                  シナリオごとの状態（テスト用の組み立て）
    fakes/                    外部サービスの偽物（§2.4）
    builders/                 テストデータの組み立て（PR・diff・要約）
    steps/                    複数の .feature で共有するステップ
  fixtures/
    prs/<name>/               記録済みの PR（メタデータ・diff・ファイル）
    narratives/<name>.json    記録済みの要約（正常・わざと壊したもの）
    github/                   記録済みの GitHub API 応答（契約テスト用）
  e2e/                        @e2e のステップと検証用リポジトリの設定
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

- アダプタ自体は、**契約テスト**で記録済みの応答に対して確かめる。同じテストを本物の API に向けて流せるようにし、`@e2e` で定期的に確認する。

### 2.4 フェイクとフィクスチャ

- **記録済みの PR（`tests/fixtures/prs/`）**: 実在の PR を参考に作った、または実際の PR から記録したデータ。シナリオの `Given` から名前で呼び出せるようにする。機密を含まない公開リポジトリのものか、手で作ったものに限る。
- **ビルダー（`tests/support/builders/`）**: 「`package-lock.json` だけが変わった PR」のような前提を、数行で組み立てられるようにする。シナリオのステップはビルダーを呼ぶだけにする。
- **記録済みの要約（`tests/fixtures/narratives/`）**: 正常なものに加え、「スキーマ違反」「存在しないファイルを根拠にしている」「必須セクションが欠けている」などの壊れたものを用意し、検証の振る舞いを確かめる。
- **AI は呼ばない**: 通常のチェックでは AI に一切つながない。要約は記録済みのものを使う。

### 2.5 入口ごとの組み立て

シナリオは同じ振る舞いを、利用者が触れる入口ごとに確かめる。どの入口でも、外部サービスにはつながない。

| 入口 | テストでの動かし方 |
|---|---|
| Core / CLI | 関数を直接呼ぶ。CLI は引数を渡してプロセス内で実行し、出力ファイルを確かめる |
| MCP サーバ | MCP SDK の `createMcpHandler(...)` が返す `handler.fetch` をクライアントの `StreamableHTTPClientTransport` の `fetch` に渡し、ポートを開かずに同じプロセス内でツールを呼ぶ。stdio の疎通は `StdioClientTransport` でプロセスを起動して確かめる（[MCP SDK: testing](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/testing.md)） |
| チームサーバ | Hono のアプリにリクエストを直接渡して応答を確かめる（ポートを開かない） |
| GitHub Action | 決定的な部分（`publish` など）は CLI として確かめる。ワークフロー全体は `@e2e` で検証用リポジトリに対して確かめる |

### 2.6 決定性

- 時刻・ID はフェイクで固定する。
- ボード HTML のスナップショットは、固定した入力から作る。スナップショットの更新は意図した変更のときだけ行い、PR で差分を確認する。
- 並列実行しても互いに影響しないよう、シナリオごとに状態（`world`）を作り直す。

### 2.7 コマンド

| コマンド | 内容 | 使う場面 |
|---|---|---|
| `npm run check` | lint・型チェック・単体・受け入れ（`@wip` と `@e2e` を除く）・契約・スナップショット | 人・CI・AI の共通の入口 |
| `npm run test:unit` | 単体テストだけ | 内側のループ |
| `npm run test:acceptance` | 受け入れシナリオだけ（`@wip` と `@e2e` を除く） | 外側のループ |
| `npm run test:wip` | `@wip` のシナリオだけ | 実装中の機能の赤／緑の確認 |
| `npm run test:e2e` | `@e2e` のシナリオ | 定期実行・手動 |
| `npm run lint` / `npm run typecheck` | 静的チェック | 保存時・コミット前 |

### 2.8 CI

| ワークフロー | トリガー | 内容 |
|---|---|---|
| `check` | PR・`main` への push | `npm run check`。必須チェックにする |
| `e2e` | 定期（毎日）・手動 | `npm run test:e2e`。検証用リポジトリに PR を作り、Action・チームサーバ・PR コメントまで通す |
| `quality-eval` | 手動・モデルやプロンプトの変更時 | 評価用の PR セットで要約を生成し、点数を記録する（合否には使わない） |

- lint（Biome の `noFocusedTests` / `noSkippedTests`）で `it.only` / `describe.skip` などのテストの `skip` / `only` を禁止する。

---

## 3. 生成品質の評価（参考）

AI の要約は毎回変わるので、BDD のシナリオでは扱わず、別の仕組みで測る。

- **評価用の PR セット**: フェーズ 0（価値検証）で作った 20〜30 件の PR と、人が付けた期待値（主な変更理由・読むべきファイル・見落としてはいけないリスク）。
- **測ること**: 読むべきファイルの一致率、リスクの見落とし、根拠の誤り、PR 説明との乖離の検出率。
- **記録**: 結果を残し、モデル・プロンプト・Core の変更の前後で比べる。

---

## 4. AI 開発ハーネス

AI エージェント（Claude Code・Codex・Antigravity など）が、人と同じ BDD サイクルで開発できるようにする。共通のルールとスキルは `AGENTS.md` と `.agents/skills/` に置き、Claude Code 向けには `CLAUDE.md`（`@AGENTS.md` で取り込み）・`.claude/skills/`（シンボリックリンク）・`.claude/settings.json`（フックと権限）をつなぐ。

### 4.1 構成

```
AGENTS.md                     AI 向けの共通の入口（ルール・コマンド・文書への案内）
CLAUDE.md                     Claude Code 向け（@AGENTS.md を取り込み、フック・権限を案内）
.agents/
  skills/
    write-feature/SKILL.md    Discovery と Formulation の手順
    bdd-cycle/SKILL.md        承認済みシナリオの実装手順（外側・内側のループ）
.claude/
  settings.json               フックと権限（リポジトリで共有）
  hooks/
    check-on-stop.sh          終了時の全体チェック
    lint-changed.sh           編集したファイルの lint・整形
  skills/
    write-feature             -> ../../.agents/skills/write-feature
    bdd-cycle                 -> ../../.agents/skills/bdd-cycle
```

### 4.2 `AGENTS.md` / `CLAUDE.md` に書くこと

- プロダクトの一言説明と、`docs/` の各文書への案内
- 開発サイクル（[開発プロセス](./PROCESS.md) §3）の要点
- コマンド（§2.7）
- 守ること:
  - 承認済みの `.feature` は変えない。振る舞いを変えたいときは、理由を書いて人に確認する
  - テストを `skip` / `only` にしない。テストを消して緑にしない
  - `@wip` は実装中のシナリオにだけ付け、完了したら外す
  - 外部サービス（GitHub・AI）にテストからつながない。フェイクとフィクスチャを使う
- 書き分けの原則: コードには **How**、テストコードには **What**、コミットログには **Why**、コードコメントには **Why not** を書く
- 言語: 文書は日本語、コード・コメント・`.feature`・コミットメッセージは英語

### 4.3 スキル

| スキル | 使う場面 | 手順の要点 |
|---|---|---|
| `write-feature` | Issue から振る舞いを起こすとき | Example Mapping（ストーリー・ルール・具体例・質問）を作る → 質問を人に返す → 質問が解消したら `.feature` を `@wip` 付きで書く → **人の承認を待つ**（実装に進まない） |
| `bdd-cycle` | 承認済みシナリオを実装するとき | `npm run test:wip` で赤を確認（ステップ定義の誤りでないことも確認）→ 単体テストを書いて赤 → 最小の実装で緑 → リファクタリング → シナリオが緑になるまで繰り返す → `@wip` を外す → `npm run check` |

### 4.4 フック

| フック | タイミング | 動き |
|---|---|---|
| `lint-changed.sh` | ファイルを編集した後（`PostToolUse`、`Write` / `Edit`） | 編集したファイルに lint と整形をかけ、問題を AI に返す |
| `check-on-stop.sh` | AI が作業を終えようとしたとき（`Stop`） | `npm run check` を実行し、失敗したら終了させずに（exit 2）失敗内容を AI に返す。赤のまま終われない |

- 実装中で赤のシナリオは `@wip` で `npm run check` の対象から外れるため、`Stop` フックとサイクル中の「赤」は両立する。
- `check-on-stop.sh` は入力の `stop_hook_active` が `true` のとき終了 0 で抜け、無限ループを防ぐ。
- `package.json` や対応スクリプト・ツールが未整備の間は、どちらのフックも安全に何もしない（終了 0）。
- 出典: [Claude Code Docs: Hooks](https://code.claude.com/docs/en/hooks)、[Best practices](https://code.claude.com/docs/en/best-practices)

### 4.5 権限

`.claude/settings.json` の権限設定で、仕様と品質の仕組みを AI が勝手に変えられないようにする。

| 対象 | 設定 | 理由 |
|---|---|---|
| `features/**` の編集 | 毎回確認（ask） | 仕様の正本。人の承認が要る |
| `.claude/**`・`.agents/**`・`CLAUDE.md`・`AGENTS.md` の編集 | 毎回確認 | ハーネス自体を AI が緩められないようにする |
| `vitest.config.*`・lint 設定・CI のワークフローの編集 | 毎回確認 | テストの対象や基準を変えられないようにする |
| `npm run check` などのコマンド | 許可（allow） | 毎回の確認なしで回せるようにする |

### 4.6 AI と人の分担

| 段階 | AI | 人 |
|---|---|---|
| Discovery | Example Mapping の叩き台、質問の洗い出し | 質問に答える、ルールを決める |
| Formulation | `.feature` の下書き | **承認する** |
| Automation | ステップ定義・単体テスト・実装・リファクタリング | 必要に応じて途中で確認する |
| PR | PR の作成、CI の失敗やレビュー指摘への対応 | **レビューとマージ** |

---

## 5. 用意する順番（フェーズ 1 の最初）

1. リポジトリの土台（TypeScript・Vitest・lint・整形・`npm run check`）
2. vitest-cucumber の組み込みと、最初の `.feature` 1 本を通す
3. ポートとフェイク、フィクスチャの置き場所
4. CI（`check` ワークフロー、必須チェック化）
5. AI 開発ハーネス（`CLAUDE.md`・`AGENTS.md`・スキル・フック・権限）
6. 以降、機能ごとに BDD サイクルで進める
