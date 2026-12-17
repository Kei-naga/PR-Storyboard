# ADR-0017: オラクルの Law は、編集のたびではなくロックファイルの差分で承認する

- ステータス: Accepted
- 日付: 2026-12-16

## 文脈

ADR-0011 は、承認済みの Law の強化（履歴・観測・比較の補強）を承認なしで認め、約束・対象・前提・limits の変更にだけ人の承認を求めている。一方、ADR-0012 は `oracles/**` の編集をすべて毎回の承認対象にした。強化と変更を機械で見分けられないため、安全側に倒したものである。

その結果、Law を変えない強化でも、編集のたびに承認を求められる。承認が多すぎると、差分を読まずに承認するようになる。それでは、Law を人が握るという目的に反する。

Law はどれも `oracleProperty({ id, law: { statement, authority, limits } })` の形で書かれている。

## 決定

- **承認済みの Law は `oracles/laws.lock.json` に置く。**
  - 各 Law の `id`・`statement`・`authority`・`limits` の値を、`id` の順に並べる。
  - 毎回の承認対象（`.claude/settings.json` の `permissions.ask`）は、`oracles/**` からこのファイルだけに絞る。オラクルファイルと `oracles/mutants/` は、承認なしで編集してよい。
- **`npm run test:laws`（`scripts/oracle-laws.mjs`）で、オラクルが述べている Law とロックを比べる。**
  - 違いがあれば失敗する。新しい Law、どのオラクルも述べなくなった Law、文言・根拠・limits の変更、`id` の重複、読み込めないオラクルファイルが対象である。
  - `npm run check` に含めるので、Stop フックと CI で止まる。
  - Law は実行時に値として読む。Vitest の setup file（`scripts/oracle-laws-recorder.mjs`）で `oracleProperty` を置き換え、履歴は流さずに Law だけを記録する。定数や式で組み立てた Law も、ソースを解析せずに実際の値で比べられる。
- **ロックを書き換えるコマンドは置かない。**
  - `--print` は、オラクルが述べている Law をロックの形式で出力するだけにする。
  - ロックへの書き込みは、Safety Gate が承認を求める編集として行う。スクリプトが直接書き込むと、Safety Gate を通らずにロックを変えられるからである。
- **採らなかった案**
  - Safety Gate が編集内容を見て、`law:` ブロックへの変更だけに承認を求める案。Write による全体の書き換えや、定数に切り出した `authority` の変更を見逃す。
  - 毎回の承認をやめ、PR レビューだけで確認する案。作業中に Law を緩めてオラクルを緑にする逃げ道が戻る。

## 結果

- ADR-0012 の「`oracles/**` の編集は毎回人の確認を要する」は、本 ADR で「`oracles/laws.lock.json` の編集は毎回人の確認を要する」に置き換える。ADR-0012 のほかの決定は変わらない。
- Law を変える PR では、変更が `oracles/laws.lock.json` の差分に現れる。レビューでは、まずこの差分を読む（ADR-0011 のレビューの順番）。
- Law の文言を変えずにモデルやチェックを弱める変更は、編集の時点では止まらない。このような変更は、`npm run test:gaps` と PR レビューで見つける。オラクルを弱めないという `AGENTS.md` の決まりは変わらない。
- 正本は `scripts/oracle-laws.mjs` と `scripts/oracle-laws-recorder.mjs`。振る舞いの検査は `tests/acceptance/harness/oracle-laws.test.ts` と `tests/acceptance/harness/safety-gate.test.ts`。
