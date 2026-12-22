import type { ExportChanges } from "../schemas/index.js";
import { escapeHtml } from "./sanitize.js";

export type ExportChangeLabels = Record<keyof ExportChanges, string>;

const GROUPS = ["removed", "changed", "added"] as const;

/** Lists a file's export changes as facts, or nothing when it has none. They are not a risk (ADR-0027). */
export function renderExportChanges(
  changes: ExportChanges | undefined,
  labels: ExportChangeLabels,
): string {
  if (changes === undefined) return "";
  const items = GROUPS.filter((group) => changes[group].length > 0).map((group) => {
    const names = changes[group].map((name) => ` <code>${escapeHtml(name)}</code>`).join("");
    return `<li data-export-change="${group}"><span>${labels[group]}</span>${names}</li>`;
  });
  return items.length === 0
    ? ""
    : `<ul class="export-changes" data-source="fact">${items.join("")}</ul>`;
}
