# ADR-0022: ボードの公開方式は publish アダプタで段階的に広げ、GitHub Pages から始める

- ステータス: Accepted
- 日付: 2026-12-19

## 文脈

ボードは、PR を見る人がブラウザで開ける場所に届いて初めて役に立つ（`docs/CONCEPT.md` §3.5・§3.7）。ボードは対話型で（同 §6）、タブ切替・検索/フィルタ・SVG インスペクタなどを `CLIENT_SCRIPT` の JavaScript が担う。JavaScript が動かない場所では、プログレッシブエンハンスメントで表示は保てても、体験の中心が失われる。

公開先の本命であるチームサーバ（ADR-0007）は、ADR-0018 で価値検証の後（P2）に回した。その前のドッグフーディング（#83）とサンプル公開（#82）には、サーバなしで届く公開先が要る。

候補として、2026-12-15 に Public preview になった GitHub の Pull request artifacts（#87）を調べた。PR の `Artifacts` タブに Markdown（`generic`）か自己完結型 HTML（`embedded_html`）を添付でき、REST API（`PUT /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{name}`、`pull-requests: write`）・`gh pr-artifact`・GitHub Actions・GitHub MCP Server（v2.3.0 以降、`--features=pull_request_artifacts`）から投稿できる。コミットに紐づき、新しい push で自動的に `Outdated` になる。一方で、調査時点では次の制約がある。

- 閲覧する人が一人ずつ Feature preview にオプトインする必要がある
- Public リポジトリでも、ログインしていない人は見られない（401）
- HTML は最初にソースコードとして表示される
- サンドボックス内で `<script>` は実行されず、外部への通信も遮断される
- サイズ上限と保持期間が公式に書かれていない

## 決定

### 共通の成果物と publish アダプタ

- 公開方式によらず、成果物は `board.json` と自己完結型 HTML の 2 つとする。HTML は外部への通信を持たない。
- `publish`（#49）は公開先ごとのアダプタにする。最初は `github-pages` と `actions-artifact` を作り、後から `static-storage` / `gist` / `pr-artifact` / `team-server` を同じ境界で足せるようにする。

### 公開方式のロードマップと優先度

| 優先度 | 公開方式 | 主な対象 | 採用する理由 |
| --- | --- | --- | --- |
| 1（P1・最速のドッグフーディング） | GitHub Pages（`gh-pages` の `pr-<番号>/index.html`、PR のコメントからリンク） | OSS / Public（本リポジトリ自身） | Public なら無料で、`GITHUB_TOKEN` だけで動き PAT が要らない。外部のプレビュー機能に頼らず、JavaScript がすべて動く。#83 と #82 にそのまま使える |
| 2（P1・Private の最小構成） | Actions Artifact ＋ ローカルで開く `open` CLI | Private の小規模チーム | インフラが要らず、閲覧権限は GitHub の権限にそのまま従う。手元で開くので JavaScript がすべて動く |
| 3（P2・軽量なチーム展開） | 静的ストレージ（S3 / R2 / GCS）＋ 認証プロキシ（Cloudflare Access / IAP / VPC など） | Private の小〜中規模チーム | コンテナを運用せずに、ブラウザで 1 クリックで開ける。チームサーバへの踏み台にする |
| 4（P3・任意） | GitHub Gist（＋ プレビュー URL） | OSS での手動の一時共有 | 手動生成（CLI / MCP、ADR-0008）で一時的に URL を渡したいときの軽い選択肢。Private リポジトリからは既定で拒否する |
| 5（Watch・保留） | Pull request artifacts（#87） | 全般 | Public preview の間は採用しない。GA で組織単位の有効化・既定のプレビュー表示・JavaScript の制限・サイズ上限が固まったら、補助の導線として再評価する |
| 最終到達点 | 自前の Web サーバ（チームサーバ、ADR-0007・#50） | チーム運用・中長期 | `board.json` を蓄積し、ボードの一覧・横断検索とトリアージ・マージ後の振る舞いの変化の履歴を見せるレビューハブを目指す（下の「チームサーバの位置づけ」） |

- 1 と 2 を先に作る。どちらも Public / Private それぞれで、サーバなしに JavaScript がすべて動く形で届けられるからである。
- 1 と 2 は、ADR-0018 が P1 に置いた「チームサーバを待たない最小の自動配信」（#83）の具体化である。チームサーバへのアップロードは、ADR-0018 のとおり P2 に残す。
- 3 以降は、ADR-0018 の価値検証を終えてから着手する。

### Pull request artifacts（#87）は現時点で採用しない

- 対話型ボードの中心である JavaScript が動かず、未ログインの人や未オプトインの人が見られないため、ボード本体の公開先にはできない。
- Public preview のため仕様が変わりうる。GA の後に、上の 5 の観点で再評価する。

### Markdown の sticky コメントはボード本体にしない

- Markdown だけのコメントは、対話型ボード（`docs/CONCEPT.md` §6）を表せない。
- sticky コメントは、ボード本体の代わりにせず、ボードへの導線として使う。中身は ADR-0002 のとおり要旨・注意すべきシグナル・ボードへのリンクとし、リンクには対象のコミット SHA を添える。
- ボードを外部 URL に置かない公開先（2 の Actions Artifact）では、リンク先は Artifact とその開き方になる。

### チームサーバの位置づけ

- 公開方式の最終到達点として、チームサーバは単なる HTML の置き場ではなく、蓄積したボードの一覧・横断検索・履歴を見せるレビューハブを目指す。
- ただし、この ADR は ADR-0007 を置き換えない。役割を「保存と閲覧」から広げる判断は、#50 に着手するときに、ADR-0007 を置き換える新しい ADR で決める。それまでは ADR-0007 が有効である。
- 着手は P2 以降のまま据え置く。

## 結果

- #83 は GitHub Pages（`pr-<番号>/index.html`）と Actions Artifact への保存で実装し、本リポジトリの日々の開発で回す。
- #49 は sticky コメントとチームサーバへのアップロードだけでなく、上のアダプタを並べられる設計にする。
- #87 は、この判断を記録して保留にする。GA の発表が再評価のきっかけになる。
- GitHub Pages で公開したボードは、Public リポジトリでは誰でも見られる。Private リポジトリで GitHub Pages を使うかどうか（Enterprise の閲覧制限の有無）は、利用者が判断する。
- 各公開方式の具体的な手順と設定の正本は、アダプタの実装とワークフローの定義である。
