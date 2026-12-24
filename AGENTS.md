# Behavvy エージェント向けガイド

Behavvy は、PR で入れた変更の振る舞いが目的に沿っているかを確かめるためのボードを作るツール。

## 情報の正本（ADR-0001）

- 実現したいこと・原則: `docs/CONCEPT.md`
- 設計判断とその理由: `docs/adr/`（Accepted の本文は書き換えず、新しい ADR で置き換える）
- 現在の振る舞い: コード・スキーマ・`oracles/`・`tests/`。説明文書を書き足さない
- 未実装・残作業・未決事項: GitHub Issues（`gh issue list`）。リポジトリ内に計画を書かない

<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

This repository tests its design with `@tanstack/oracles`. An oracle
captures the code's design as laws and enforces them against an independent
model. Work oracle first, production second.

**Who owns what.** The laws belong to the people who maintain this
repository: what the code promises, the authority for each promise, and its
limits. Propose a law, but do not adopt or change one without their
approval. The production code that the oracles own is yours. Whenever you
change it, do a good job, not a minimal or lazy one: the fast, small,
elegant version, as an optimizing compiler for the oracle would write it.
Anything that keeps every oracle passing is allowed, so a big refactor is
fine when it makes the code better; the oracle is the review. Keep it in
proportion to the task: improve the code the work touches, and when you see
a larger win elsewhere, offer it instead of turning the task into a long
optimization project.

**How the work goes.**

- **Probe first.** Before you propose anything, call the real code with
  small scripts and show what they print. Every law and every finding comes
  with a probe that can be rerun.
- **Propose the laws, then build only the approved ones.** Each law is a
  "For every …" sentence with where its promise is written: the docs, a
  test, or a maintainer's decision. A question nobody has decided is fine:
  state it as a limit.
- **Red first, like TDD, but the oracle goes red.** A bug becomes a law and
  a history that fail on the unchanged code. Then fix production at once,
  and show the run going green.
- **Never weaken or quarantine an oracle:** no skip, no `test.fails`, no
  loosened expectation, no switch that turns a check off.
- **Build the strongest model the laws need.** Compare every observable
  result they speak about. The model states the rule a user relies on,
  never the code's algorithm, even when the docs describe that algorithm.
  Give each law a calibration: a wrong answer the check must reject.
- **Run the oracles only through the gap check, never Vitest alone.** It
  prints each test file's result first, then each gap as it is judged, and
  ends with one `oracle-gaps: done` line. A run
  can take minutes: start it in the background with output to a log at a
  path of its own (never a fixed path under `/tmp`), and read the new lines
  every few seconds, acting on a failure first. Stop a
  run only by the process ID you recorded, never by name.
- **Green is not done.** A gap is a change to the owned code that no law
  notices. There are no equivalent mutants: never call one equivalent.
  Widen the histories or the check until the oracle sees it, and keep going
  until a bug or a design question turns up.
- **Report classes of bugs:** the rule broken, and the measured share of
  generated inputs that break it. Never call one minor.

**Skills.**

- To explore an area of the code (or the whole repository), find where an
  oracle would help, or propose a new one, read
  `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md` in full
  and follow it.
- Before you create or change an oracle, or change production code that an
  oracle owns, read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`
  in full and follow it.
- Before you review oracle work, read
  `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md` in full.
- Before you act on review findings, read
  `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md`
  in full.
- Lint each oracle file and each changed production file after you edit it.
  Fix every report. Do not disable a rule.
- Typecheck each oracle file after you edit it (Vitest strips types without
  checking them).
- Oracle files: `oracles/**/*oracle*.test.ts`. Gap check: `npx oracle-gaps --package . --config vitest.oracle.config.ts --source <src/file.ts> --seed <n>`.

<!-- END @tanstack/oracles -->

## コマンド

- `npm run check` — 共通の入口。Stop フックでも実行される
- `npm run test:gaps -- --source <所有コード>` — オラクルか所有コードを変えたとき、関わる所有コードだけを回す（未解消ギャップ 0）。全件は CI に任せる（ADR-0031）
- `npm run review:agy` — PR を出す前に、skill `agy-review` の手順で回す（ADR-0014）
- その他のスクリプトは `package.json`

## 守ること

- 承認済みの `oracles/**` の Law を、人の承認なしに変えない・緩めない（ADR-0011）
- テストを `skip` / `only` / `test.fails` にしない。lint を無効化しない
- 通常のチェックから GitHub・AI・ネットワークにつながない。フェイクとフィクスチャを使う（ADR-0010）
- ハーネス・テスト／lint 設定・CI の編集は人に確認する（`.claude/settings.json`）
- シークレットや非公開コードをコミットしない
- 依存の追加・`src/` 直下の新しい領域・ハーネス方針の変更では `docs/adr/` に ADR を足す（ADR-0013。Stop フックが止める）
- 書き分け: コード＝How、テスト・オラクル＝What、コミット＝Why（英語・命令形）、コメント＝Why not

## 言語とブランチ

- `docs/` と本ガイドの独自部分は日本語。コード・コメント・オラクル・テスト・コミット・`CONTRIBUTING.md` は英語
- ブランチは `feat/` `fix/` `spec/` `docs/` `chore/`。PR は `.github/pull_request_template.md` に沿い、マージコミットで取り込む
