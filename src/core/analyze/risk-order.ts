import type { RiskDraft } from "./constraint-signals.js";

/** What a signal is about, which with its kind tells it apart from every other signal of a change. */
function targetOf(signal: RiskDraft): Array<string> {
  switch (signal.kind) {
    case "module-dependency-new":
      return [signal.from, signal.to];
    case "over-engineering":
      return [signal.path, signal.name];
    case "config-env":
      return [signal.path, signal.subject];
    case "ci-deploy":
    case "test-insufficient":
    case "snapshot-bulk-update":
      return [];
    default:
      return [signal.path];
  }
}

/**
 * Keeps the last signal of each kind and target, ordered by both. The order is that of UTF-16 code
 * units, not of a locale, so it is the same on every ICU build.
 */
export function orderRisks<T extends RiskDraft>(risks: ReadonlyArray<T>): Array<T> {
  const byKey = new Map(risks.map((risk) => [[risk.kind, ...targetOf(risk)].join("\0"), risk]));
  return [...byKey.keys()].sort().map((key) => byKey.get(key) as T);
}
