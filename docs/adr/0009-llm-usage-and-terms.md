# ADR-0009: LLM の利用形態と規約への対応

- ステータス: Accepted
- 日付: 2026-12-14

## 文脈

AI は、チームがすでに持っている契約で動かしたい（`docs/CONCEPT.md` §3.6）。ただし、各社の規約は短期間で変わる。

この ADR は、2026-09 時点の公開情報に基づく整理であり、法的助言ではない。主な出典は次の 2 つ。

- [Claude Code Docs: Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- [Claude Code Docs: GitHub Actions](https://code.claude.com/docs/en/github-actions)

## 決定

- **本プロダクトは、利用者の AI の認証情報に触れない。** 読まない、保存しない、中継しない。
- **自動生成（チーム）では API キーを使う。**
  - 公式 Action に渡す。
  - 複数のリポジトリで共有するシークレットには、API キーを推奨する。
- **自動生成（個人のリポジトリ）では、サブスクのトークンも使える。**
  - これは公式 Action の正式な使い方である。
  - ただし、チームの全 PR を 1 人のサブスクで処理する使い方は推奨しない。
- **手動生成では、利用者の AI クライアントのモデルを使う。**
- **チームサーバは LLM を呼ばない。**
- **製品名とロゴに「Claude」「Anthropic」を使わない。** 「Claude Code で動く」と文章で書くことは可とする。

## 結果

- 規約が変わっても、API キーにすぐ切り替えられる構成を保つ。
- 公開前には規約を再確認する。その作業は Issues で追う。
