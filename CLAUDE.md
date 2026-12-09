@AGENTS.md

## Claude Code 固有のハーネス

- 権限とフックは `.claude/settings.json` で共有している（設計: `docs/HARNESS.md` §4）。
- `PostToolUse`（`Edit|Write`）で `.claude/hooks/lint-changed.sh` が、`Stop` で `.claude/hooks/check-on-stop.sh` が実行される。
- `features/**`・ハーネス設定・テスト／lint 設定・CI ワークフローの編集は毎回確認（`ask`）になる。
