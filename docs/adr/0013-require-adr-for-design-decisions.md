# ADR-0013: 設計判断を含む変更には ADR を Stop フックで求める

- ステータス: Accepted
- 日付: 2026-12-15

## 文脈

設計判断とその理由は `docs/adr/` に置く（ADR-0001）。これまでは ADR の形式・参照先の検査や既存決定を守る lint ルールはあったが、ADR を書くべき変更で ADR が書かれていないことを検出する仕組みがなかった。ADR-0012 が決めるとおり、注意書きのお願いではなく仕組みで守らせる必要がある。

## 決定

- **ADR を求める変更の線引き**: `origin/main`（無ければ `main`）と `HEAD` の merge-base を基準に、作業ツリーと未追跡ファイルを含めて次のいずれかに当てはまるとき ADR を求める。
  1. `package.json` の `dependencies` に新しいパッケージが追加された（`devDependencies` や既存パッケージのバージョン変更は除く）。
  2. `src/` 直下に新しい領域ディレクトリが増え、配下にファイルが存在する（ADR-0004 のパッケージ境界）。
  3. エージェントハーネスの設定やフック（`.claude/settings.json`・`.claude/hooks/`・`.agents/hooks.json`・`.agents/hooks/`）が変更された（削除を含む。ADR-0012）。
- **CI ではなく Stop フックで止める**: エージェントが作業を終える時点で検出し、その場で気づかせる（ADR-0012 の「速い層へ寄せる」方針）。CI では判定しない。人の PR には `.github/pull_request_template.md` のチェック項目で確認を促す。
- **満たし方と逃げ道**: `docs/adr/` 配下に `.md` ファイルが追加または変更されていれば通す。設計判断を含まない変更であることを人と確認したときは、`merge-base..HEAD` のコミットメッセージに空でない値を持つ `ADR-Not-Needed: <理由>` トレーラーを置くことで通す（Why をコミットログに残す ADR-0001 の書き分けに沿う）。
- **ADR ステータスは変えない**: `Proposed` のような仮ステータスは導入せず、ADR-0001 の `Accepted` と `Superseded by ADR-NNNN` を維持する。PR での提案と人のマージをもって受理とみなす。

## 結果

- Stop フックの正本は `.claude/hooks/adr-on-stop.mjs` と `.agents/hooks/check-on-stop.mjs`、その振る舞いの検査は `tests/acceptance/harness/adr-on-stop.test.ts` である。
- `AGENTS.md` と `.github/pull_request_template.md` から本 ADR を参照する。
