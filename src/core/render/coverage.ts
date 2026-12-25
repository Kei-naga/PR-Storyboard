import type { Coverage, JudgedItem, RepositoryCoverage } from "../schemas/index.js";
import { escapeHtml } from "./sanitize.js";

export interface CoverageLabels {
  heading: string;
  depths: Record<RepositoryCoverage["depth"], string>;
  sourcesRead: string;
  unjudged: Record<JudgedItem, string>;
}

/** Whether the analysis looked everywhere, so that finding nothing means there is nothing. */
export function isFullyJudged({ unjudged, repository }: Coverage): boolean {
  return (
    unjudged.length === 0 &&
    repository.depth === "head-and-base" &&
    repository.sourcesRead === repository.sourcesTotal
  );
}

/** States how far the analysis looked and what it did not judge, `badge` marking it as a fact. */
export function renderCoverage(
  { unjudged, repository }: Coverage,
  labels: CoverageLabels,
  badge: string,
): string {
  const sources =
    repository.depth === "patch-only"
      ? ""
      : `<p data-sources>${escapeHtml(labels.sourcesRead)}: ${repository.sourcesRead} / ${repository.sourcesTotal}</p>`;
  const items = unjudged.map(({ item, language, files }) => {
    const paths = files.map((path) => `<li><code>${escapeHtml(path)}</code></li>`).join("");
    return `<li data-unjudged="${item}"><details><summary>${escapeHtml(labels.unjudged[item])} — ${escapeHtml(language)} (${files.length})</summary><ul>${paths}</ul></details></li>`;
  });
  return `<section class="card" id="coverage" data-source="fact">
  <div class="section-head">
    <h2>${escapeHtml(labels.heading)} ${badge}</h2>
  </div>
  <p data-depth="${repository.depth}">${escapeHtml(labels.depths[repository.depth])}</p>
  ${sources}
  ${items.length === 0 ? "" : `<ul class="unjudged-list">${items.join("")}</ul>`}
</section>`;
}
