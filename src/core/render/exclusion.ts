import type { Exclusion } from "../schemas/index.js";
import { escapeHtml } from "./sanitize.js";

export interface ExclusionLabels {
  sources: Record<Exclusion["source"], string>;
  /** What stands in for the glob when a marker in the file's text excluded it. */
  marker: string;
}

/** Names the rule that excluded a file and where that rule lives, so a reader can change it. */
export function renderExclusion(exclusion: Exclusion, labels: ExclusionLabels): string {
  const rule =
    exclusion.pattern === undefined
      ? escapeHtml(labels.marker)
      : `<code>${escapeHtml(exclusion.pattern)}</code>`;
  return ` <span class="reason-pill" data-exclusion-source="${exclusion.source}">${escapeHtml(labels.sources[exclusion.source])}: ${rule}</span>`;
}
