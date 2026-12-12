import type { BoardStore, SavedBoardPaths } from "../ports/index.js";
import type { Board, EvidenceRef, FactFile } from "../schemas/index.js";
import { type BuildBoardOptions, buildBoard } from "./build-board.js";
import { escapeHtml, sanitizeMermaid } from "./sanitize.js";

export type BoardLanguage = "ja" | "en";

export interface RenderBoardHtmlOptions {
  language?: BoardLanguage;
}

export interface RenderAndSaveBoardOptions extends BuildBoardOptions, RenderBoardHtmlOptions {
  store: BoardStore;
}

export interface RenderAndSaveBoardResult extends SavedBoardPaths {
  board: Board;
  html: string;
}

interface Labels {
  factBadge: string;
  aiBadge: string;
  degradedBannerTitle: string;
  generatedAt: string;
  generation: string;
  commitsRange: string;
  summaryHeading: string;
  why: string;
  approach: string;
  what: string;
  userImpact: string;
  impactYes: string;
  impactNo: string;
  asIsToBeHeading: string;
  asIsLabel: string;
  toBeLabel: string;
  discrepanciesHeading: string;
  undocumentedChanges: string;
  unimplementedClaims: string;
  noneFound: string;
  changeMapHeading: string;
  changedModules: string;
  flowDiagram: string;
  unsafeDiagramNotice: string;
  readingGuideHeading: string;
  mustRead: string;
  includedFiles: string;
  excludedFiles: string;
  risksHeading: string;
  noRisks: string;
  evidence: string;
}

const LABELS: Record<BoardLanguage, Labels> = {
  ja: {
    factBadge: "事実",
    aiBadge: "AI 推定",
    degradedBannerTitle: "縮退版（事実のみ）",
    generatedAt: "生成日時",
    generation: "生成手段",
    commitsRange: "対象範囲",
    summaryHeading: "1. サマリ",
    why: "Why（背景・目的）",
    approach: "方針",
    what: "What（変更内容）",
    userImpact: "利用者・クライアント影響",
    impactYes: "あり",
    impactNo: "なし",
    asIsToBeHeading: "1a. 変更前後（As-Is → To-Be）",
    asIsLabel: "変更前（As-Is）",
    toBeLabel: "変更後（To-Be）",
    discrepanciesHeading: "1b. PR 説明との乖離",
    undocumentedChanges: "本文にない変更",
    unimplementedClaims: "本文にあるが未実装の主張",
    noneFound: "該当なし",
    changeMapHeading: "2. 変更マップ",
    changedModules: "変更モジュール（ディレクトリ単位）",
    flowDiagram: "処理フロー図",
    unsafeDiagramNotice: "安全でない Mermaid 図のため表示を省略しました",
    readingGuideHeading: "3. 読むべき箇所",
    mustRead: "優先して読むファイル",
    includedFiles: "対象ファイル一覧",
    excludedFiles: "除外ファイル（ノイズ）",
    risksHeading: "4. リスク・副作用シグナル",
    noRisks: "検出されたリスクシグナルはありません。",
    evidence: "根拠",
  },
  en: {
    factBadge: "Fact",
    aiBadge: "AI Inference",
    degradedBannerTitle: "Facts-only (Degraded)",
    generatedAt: "Generated",
    generation: "Generator",
    commitsRange: "Range",
    summaryHeading: "1. Summary",
    why: "Why",
    approach: "Approach",
    what: "What Changed",
    userImpact: "User / Client Impact",
    impactYes: "Yes",
    impactNo: "No",
    asIsToBeHeading: "1a. Before & After (As-Is → To-Be)",
    asIsLabel: "Before (As-Is)",
    toBeLabel: "After (To-Be)",
    discrepanciesHeading: "1b. Discrepancies with PR Description",
    undocumentedChanges: "Undocumented Changes",
    unimplementedClaims: "Unimplemented Claims",
    noneFound: "None",
    changeMapHeading: "2. Change Map",
    changedModules: "Changed Modules (by directory)",
    flowDiagram: "Flow Diagram",
    unsafeDiagramNotice: "Mermaid diagram omitted because it failed safety validation",
    readingGuideHeading: "3. Reading Guide",
    mustRead: "Must-Read Files",
    includedFiles: "Included Files",
    excludedFiles: "Excluded Files (Noise)",
    risksHeading: "4. Risk & Side-Effect Signals",
    noRisks: "No risk signals detected.",
    evidence: "Evidence",
  },
};

function badge(source: "fact" | "ai", labels: Labels): string {
  const text = source === "fact" ? labels.factBadge : labels.aiBadge;
  return `<span class="badge badge-${source}" data-source="${source}">${escapeHtml(text)}</span>`;
}

function formatEvidenceRef(ref: EvidenceRef): string {
  if (ref.startLine !== undefined) {
    const lineLabel =
      ref.endLine !== undefined && ref.endLine !== ref.startLine
        ? `L${ref.startLine}-L${ref.endLine}`
        : `L${ref.startLine}`;
    return `${ref.path}:${lineLabel}`;
  }
  return ref.path;
}

function renderEvidenceList(refs: ReadonlyArray<EvidenceRef>, labels: Labels): string {
  if (refs.length === 0) {
    return "";
  }
  const items = refs.map((ref) => `<code>${escapeHtml(formatEvidenceRef(ref))}</code>`).join(", ");
  return `<div class="evidence"><span class="evidence-label">${escapeHtml(labels.evidence)}:</span> ${items}</div>`;
}

function extractModules(files: ReadonlyArray<FactFile>): Array<string> {
  const dirs = new Set<string>();
  for (const file of files) {
    if (file.classification !== "included") continue;
    const slash = file.path.lastIndexOf("/");
    dirs.add(slash === -1 ? "." : file.path.slice(0, slash));
  }
  return [...dirs].sort();
}

function isSafeHttpUrl(url: string | undefined): url is string {
  return url !== undefined && /^https?:\/\//i.test(url);
}

export function renderBoardHtml(board: Board, options: RenderBoardHtmlOptions = {}): string {
  const lang: BoardLanguage = options.language ?? "ja";
  const labels = LABELS[lang];
  const { facts, narrative } = board;
  const included = facts.files.filter((file) => file.classification === "included");
  const excluded = facts.files.filter((file) => file.classification === "noise");
  const modules = extractModules(facts.files);

  const generationText =
    board.generation.model !== undefined
      ? `${board.generation.mode} / ${board.generation.generator} (${board.generation.model})`
      : `${board.generation.mode} / ${board.generation.generator}`;

  const prTitleHtml = isSafeHttpUrl(facts.pr.url)
    ? `<a href="${escapeHtml(facts.pr.url)}" rel="noopener noreferrer">${escapeHtml(facts.pr.title)}</a>`
    : escapeHtml(facts.pr.title);

  const degradedBanner = board.degraded
    ? `<div class="banner-degraded" data-source="fact"><strong>${escapeHtml(labels.degradedBannerTitle)}</strong>: ${escapeHtml(board.degradedReason ?? "")}</div>`
    : "";

  const summarySection =
    narrative === null
      ? ""
      : `<section class="card" id="summary" data-source="ai">
  <h2>${escapeHtml(labels.summaryHeading)} ${badge("ai", labels)}</h2>
  <dl class="summary-grid">
    <dt>${escapeHtml(labels.why)}</dt><dd>${escapeHtml(narrative.summary.why)}</dd>
    <dt>${escapeHtml(labels.approach)}</dt><dd>${escapeHtml(narrative.summary.approach)}</dd>
    <dt>${escapeHtml(labels.what)}</dt><dd>${escapeHtml(narrative.summary.what)}</dd>
    <dt>${escapeHtml(labels.userImpact)}</dt><dd><strong>${escapeHtml(narrative.summary.userImpact.hasImpact ? labels.impactYes : labels.impactNo)}</strong> — ${escapeHtml(narrative.summary.userImpact.description)}</dd>
  </dl>
  ${renderEvidenceList(narrative.summary.evidence, labels)}
</section>`;

  const asIsToBeSection =
    narrative === null
      ? ""
      : `<section class="card" id="as-is-to-be" data-source="ai">
  <h2>${escapeHtml(labels.asIsToBeHeading)} ${badge("ai", labels)}</h2>
  <div class="comparison-list">
    ${narrative.asIsToBe
      .map(
        (item) => `<article class="comparison-card" data-source="ai">
      <h3 class="comparison-topic">${escapeHtml(item.topic)}</h3>
      <div class="comparison-grid">
        <div class="comparison-pane comparison-as-is">
          <div class="comparison-pane-label">${escapeHtml(labels.asIsLabel)}</div>
          <p>${escapeHtml(item.asIs)}</p>
        </div>
        <div class="comparison-arrow" aria-hidden="true">→</div>
        <div class="comparison-pane comparison-to-be">
          <div class="comparison-pane-label">${escapeHtml(labels.toBeLabel)}</div>
          <p>${escapeHtml(item.toBe)}</p>
        </div>
      </div>
      ${renderEvidenceList(item.evidence, labels)}
    </article>`,
      )
      .join("\n    ")}
  </div>
</section>`;

  const discrepanciesSection =
    narrative === null
      ? ""
      : `<section class="card" id="discrepancies" data-source="ai">
  <h2>${escapeHtml(labels.discrepanciesHeading)} ${badge("ai", labels)}</h2>
  <div class="two-col">
    <div>
      <h3>${escapeHtml(labels.undocumentedChanges)}</h3>
      ${
        narrative.discrepancies.undocumentedChanges.length === 0
          ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
          : `<ul>${narrative.discrepancies.undocumentedChanges
              .map(
                (item) =>
                  `<li>${escapeHtml(item.description)}${renderEvidenceList(item.evidence, labels)}</li>`,
              )
              .join("")}</ul>`
      }
    </div>
    <div>
      <h3>${escapeHtml(labels.unimplementedClaims)}</h3>
      ${
        narrative.discrepancies.unimplementedClaims.length === 0
          ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
          : `<ul>${narrative.discrepancies.unimplementedClaims
              .map(
                (item) =>
                  `<li>${escapeHtml(item.description)}${renderEvidenceList(item.evidence, labels)}</li>`,
              )
              .join("")}</ul>`
      }
    </div>
  </div>
</section>`;

  let flowDiagramHtml = "";
  if (narrative?.flowDiagram !== undefined) {
    const sanitized = sanitizeMermaid(narrative.flowDiagram);
    flowDiagramHtml = sanitized.ok
      ? `<div class="flow-diagram" data-source="ai">
    <h3>${escapeHtml(labels.flowDiagram)} ${badge("ai", labels)}</h3>
    <pre class="mermaid">${escapeHtml(sanitized.diagram)}</pre>
  </div>`
      : `<div class="flow-diagram muted" data-source="fact">${escapeHtml(labels.unsafeDiagramNotice)}: ${escapeHtml(sanitized.reason)}</div>`;
  }

  const changeMapSection = `<section class="card" id="change-map">
  <h2>${escapeHtml(labels.changeMapHeading)} ${badge("fact", labels)}</h2>
  <h3>${escapeHtml(labels.changedModules)}</h3>
  ${
    modules.length === 0
      ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
      : `<ul class="module-list">${modules.map((mod) => `<li><code>${escapeHtml(mod)}</code></li>`).join("")}</ul>`
  }
  ${flowDiagramHtml}
</section>`;

  const summaryByPath = new Map(
    (narrative?.readingGuide.fileSummaries ?? []).map((entry) => [entry.path, entry.summary]),
  );

  const mustReadHtml =
    narrative === null
      ? ""
      : `<h3>${escapeHtml(labels.mustRead)} ${badge("ai", labels)}</h3>
  ${
    narrative.readingGuide.mustRead.length === 0
      ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
      : `<ol class="must-read">${narrative.readingGuide.mustRead
          .map(
            (item) =>
              `<li data-source="ai"><code>${escapeHtml(item.path)}</code> — ${escapeHtml(item.reason)}${renderEvidenceList(item.evidence ?? [], labels)}</li>`,
          )
          .join("")}</ol>`
  }`;

  const includedRows = included
    .map((file) => {
      const aiSummary = summaryByPath.get(file.path);
      const summaryCell =
        aiSummary !== undefined
          ? `<span data-source="ai">${escapeHtml(aiSummary)}</span>`
          : `<span class="muted">—</span>`;
      return `<tr><td><code>${escapeHtml(file.path)}</code></td><td>${escapeHtml(file.status)}</td><td>+${file.additions} / -${file.deletions}</td><td>${summaryCell}</td></tr>`;
    })
    .join("");

  const excludedHtml =
    excluded.length === 0
      ? `<p class="muted">${escapeHtml(labels.excludedFiles)}: 0</p>`
      : `<details data-source="fact">
    <summary>${escapeHtml(labels.excludedFiles)} (${excluded.length}) ${badge("fact", labels)}</summary>
    <ul>${excluded
      .map(
        (file) =>
          `<li><code>${escapeHtml(file.path)}</code> — <span class="reason">${escapeHtml(file.exclusionReason ?? "noise")}</span> (+${file.additions}/-${file.deletions})</li>`,
      )
      .join("")}</ul>
  </details>`;

  const readingGuideSection = `<section class="card" id="reading-guide">
  <h2>${escapeHtml(labels.readingGuideHeading)} ${badge("fact", labels)}</h2>
  ${mustReadHtml}
  <h3>${escapeHtml(labels.includedFiles)} (${included.length})</h3>
  ${
    included.length === 0
      ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
      : `<table class="file-table"><tbody>${includedRows}</tbody></table>`
  }
  ${excludedHtml}
</section>`;

  const factRiskItems = facts.risks.map(
    (risk) =>
      `<li class="risk risk-${escapeHtml(risk.severity)}" data-source="fact">${badge("fact", labels)} <span class="severity">[${escapeHtml(risk.severity.toUpperCase())}]</span> <strong>${escapeHtml(risk.title)}</strong>${risk.detail !== undefined ? ` — ${escapeHtml(risk.detail)}` : ""}${renderEvidenceList(risk.evidence, labels)}</li>`,
  );
  const aiRiskItems = (narrative?.risks ?? []).map(
    (risk) =>
      `<li class="risk risk-${escapeHtml(risk.severity)}" data-source="ai">${badge("ai", labels)} <span class="severity">[${escapeHtml(risk.severity.toUpperCase())}]</span> <strong>${escapeHtml(risk.title)}</strong> — ${escapeHtml(risk.detail)}${renderEvidenceList(risk.evidence, labels)}</li>`,
  );
  const allRiskItems = [...factRiskItems, ...aiRiskItems];

  const risksSection = `<section class="card" id="risks">
  <h2>${escapeHtml(labels.risksHeading)}</h2>
  ${
    allRiskItems.length === 0
      ? `<p class="muted">${escapeHtml(labels.noRisks)}</p>`
      : `<ul class="risk-list">${allRiskItems.join("")}</ul>`
  }
</section>`;

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PR-Storyboard: ${escapeHtml(facts.pr.repo)}#${facts.pr.number} ${escapeHtml(facts.pr.title)}</title>
  <style>
    :root { --bg: #f8fafc; --card: #ffffff; --fg: #0f172a; --muted: #475569; --border: #cbd5e1; --fact-bg: #dbeafe; --fact-fg: #1e40af; --ai-bg: #f3e8ff; --ai-fg: #6b21a8; --as-is-bg: #fff7ed; --as-is-border: #fdba74; --as-is-fg: #9a3412; --to-be-bg: #ecfdf5; --to-be-border: #6ee7b7; --to-be-fg: #065f46; --high: #b91c1c; --med: #b45309; --low: #334155; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.5; }
    main { max-width: 1040px; margin: 0 auto; padding: 24px 16px 48px; }
    header.board-header { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 20px; margin-bottom: 16px; }
    header.board-header h1 { margin: 8px 0; font-size: 1.4rem; }
    .meta { display: flex; flex-wrap: wrap; gap: 12px; font-size: 0.875rem; color: var(--muted); }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 18px 20px; margin-bottom: 16px; }
    .card h2 { margin-top: 0; font-size: 1.1rem; display: flex; align-items: center; gap: 8px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.75rem; font-weight: 600; }
    .badge-fact { background: var(--fact-bg); color: var(--fact-fg); }
    .badge-ai { background: var(--ai-bg); color: var(--ai-fg); }
    .banner-degraded { background: #fef3c7; border: 1px solid #f59e0b; color: #78350f; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
    .summary-grid { display: grid; grid-template-columns: 180px 1fr; gap: 8px 16px; margin: 0; }
    .summary-grid dt { font-weight: 600; color: var(--muted); }
    .summary-grid dd { margin: 0; }
    .comparison-list { display: grid; gap: 12px; }
    .comparison-card { border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; background: #fbfdff; }
    .comparison-topic { margin: 0 0 10px; font-size: 0.98rem; color: var(--fg); }
    .comparison-grid { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 10px; align-items: stretch; }
    .comparison-pane { border-radius: 6px; padding: 10px 12px; border: 1px solid var(--border); border-left-width: 4px; }
    .comparison-pane p { margin: 4px 0 0; }
    .comparison-pane-label { font-size: 0.75rem; font-weight: 700; letter-spacing: 0.02em; }
    .comparison-as-is { background: var(--as-is-bg); border-color: var(--as-is-border); }
    .comparison-as-is .comparison-pane-label { color: var(--as-is-fg); }
    .comparison-to-be { background: var(--to-be-bg); border-color: var(--to-be-border); }
    .comparison-to-be .comparison-pane-label { color: var(--to-be-fg); }
    .comparison-arrow { display: flex; align-items: center; justify-content: center; font-size: 1.2rem; font-weight: 700; color: var(--muted); padding: 0 2px; }
    @media (max-width: 640px) { .comparison-grid { grid-template-columns: 1fr; } .comparison-arrow { transform: rotate(90deg); padding: 2px 0; } }
    .two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
    .evidence { font-size: 0.82rem; color: var(--muted); margin-top: 4px; }
    .file-table { width: 100%; border-collapse: collapse; font-size: 0.9rem; margin-bottom: 12px; }
    .file-table td { border-top: 1px solid var(--border); padding: 6px 8px; vertical-align: top; }
    .risk-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
    .risk { padding: 10px 12px; border-left: 4px solid var(--border); background: #f8fafc; border-radius: 4px; }
    .risk-high { border-left-color: var(--high); }
    .risk-medium { border-left-color: var(--med); }
    .risk-low { border-left-color: var(--low); }
    pre.mermaid { background: #f1f5f9; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 0.85rem; }
    .muted { color: var(--muted); }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88em; }
  </style>
</head>
<body>
  <main>
    <header class="board-header" data-source="fact">
      <div>${badge("fact", labels)} <code>${escapeHtml(facts.pr.repo)}#${facts.pr.number}</code></div>
      <h1>${prTitleHtml}</h1>
      <div class="meta">
        <span>${escapeHtml(labels.commitsRange)}: <code>${escapeHtml(facts.pr.baseSha)}…${escapeHtml(facts.pr.headSha)}</code></span>
        <span>${escapeHtml(labels.generatedAt)}: <code>${escapeHtml(board.generatedAt)}</code></span>
        <span>${escapeHtml(labels.generation)}: <code>${escapeHtml(generationText)}</code></span>
        <span>+${facts.stats.totalAdditions} / -${facts.stats.totalDeletions} (${facts.stats.includedFiles}/${facts.stats.totalFiles})</span>
      </div>
    </header>
    ${degradedBanner}
    ${summarySection}
    ${asIsToBeSection}
    ${discrepanciesSection}
    ${changeMapSection}
    ${readingGuideSection}
    ${risksSection}
  </main>
</body>
</html>
`;
}

export async function renderAndSaveBoard(
  options: RenderAndSaveBoardOptions,
): Promise<RenderAndSaveBoardResult> {
  const board = buildBoard(options);
  const html = renderBoardHtml(board, {
    ...(options.language !== undefined ? { language: options.language } : {}),
  });
  const paths = await options.store.saveBoard(
    {
      repo: board.facts.pr.repo,
      prNumber: board.facts.pr.number,
      sha: board.facts.pr.headSha,
    },
    board,
    html,
  );
  return { board, html, ...paths };
}
