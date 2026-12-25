import type { FactRiskSignal, PrData, PrFile } from "../schemas/index.js";
import type { AnalyzePrOptions } from "./analyze-pr.js";
import { CONFIG_PATH, parseStoryboardConfig } from "./config.js";
import { classifyRisk } from "./constraint-signals.js";

export const GITATTRIBUTES_PATH = ".gitattributes";

/**
 * The settings to analyze `pr` with: the ones given, else the ones at its base commit. The change's
 * own version is never used, or a change could hide itself from its board (ADR-0042).
 */
export function resolveAnalysisSettings(pr: PrData, given: AnalyzePrOptions): AnalyzePrOptions {
  const { config: configText, gitattributes: baseGitattributes } = pr.baseSettings ?? {};
  const config =
    given.config ??
    (configText !== undefined
      ? parseStoryboardConfig(configText, `${CONFIG_PATH} of ${pr.repo} at ${pr.baseSha}`)
      : undefined);
  const gitattributes = given.gitattributes ?? baseGitattributes;
  return {
    ...(config !== undefined ? { config } : {}),
    ...(gitattributes !== undefined ? { gitattributes } : {}),
  };
}

function changesSettings({ path, previousPath, patch }: PrFile): boolean {
  if (path === CONFIG_PATH || previousPath === CONFIG_PATH) return true;
  if (path !== GITATTRIBUTES_PATH && previousPath !== GITATTRIBUTES_PATH) return false;
  // Most of what .gitattributes holds, such as line endings, does not concern the analysis.
  return previousPath !== undefined || patch === undefined || /^[+-].*linguist-/m.test(patch);
}

/** A signal for every changed file that steers how later changes are analyzed. */
export function detectSettingsChanges(files: ReadonlyArray<PrFile>): Array<FactRiskSignal> {
  return files.filter(changesSettings).map(({ path }) =>
    classifyRisk({
      kind: "config-env",
      severity: "medium",
      title: `Behavvy settings changed: ${path}`,
      detail: "They decide which files boards leave out and which risks boards report.",
      evidence: [{ path }],
    }),
  );
}
