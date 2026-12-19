import type {
  DeterministicRiskKind,
  EvidenceRef,
  FactRiskSignal,
  Facts,
  Narrative,
} from "../schemas/index.js";

export type VerificationStatus = "covered" | "uncovered" | "weakened";

export interface CitedVerification {
  ref: EvidenceRef;
  /** False for an existing test the PR left unchanged: shown as inferred (ADR-0016). */
  changedInPr: boolean;
}

export interface BehaviorVerification {
  status: VerificationStatus;
  cited: Array<CitedVerification>;
  weakenedBy: Array<FactRiskSignal>;
}

export interface VerificationSummary {
  /** One per `narrative.asIsToBe` item, in the same order. */
  behaviors: Array<BehaviorVerification>;
  uncovered: number;
  weakened: number;
}

export interface SignalGroups {
  constraint: Array<FactRiskSignal>;
  verification: Array<FactRiskSignal>;
  risk: Array<FactRiskSignal>;
}

// An expectation rewrite looks the same whether or not the promise was meant to change, so it is
// a change of verification but never weakens a claim (ADR-0016).
const WEAKENING_KINDS: ReadonlySet<DeterministicRiskKind> = new Set([
  "test-deletion",
  "test-disabled",
  "assertion-removed",
  "snapshot-bulk-update",
  "check-suppressed",
]);

const VERIFICATION_KINDS: ReadonlySet<DeterministicRiskKind> = new Set([
  ...WEAKENING_KINDS,
  "expectation-changed",
]);

/** Lays the fact signals over the tests the AI names for each behavior change. */
export function assessVerification(narrative: Narrative, facts: Facts): VerificationSummary {
  const changed = new Set(facts.files.map((file) => file.path));
  const weakening = facts.risks.filter((risk) => WEAKENING_KINDS.has(risk.kind));
  const summary: VerificationSummary = { behaviors: [], uncovered: 0, weakened: 0 };
  for (const { verification } of narrative.asIsToBe) {
    if (verification.status === "uncovered") {
      summary.uncovered += 1;
      summary.behaviors.push({ status: "uncovered", cited: [], weakenedBy: [] });
      continue;
    }
    const named = new Set(verification.evidence.map((ref) => ref.path));
    const weakenedBy = weakening.filter((risk) => risk.evidence.some((ref) => named.has(ref.path)));
    if (weakenedBy.length > 0) summary.weakened += 1;
    summary.behaviors.push({
      status: weakenedBy.length > 0 ? "weakened" : "covered",
      cited: verification.evidence.map((ref) => ({ ref, changedInPr: changed.has(ref.path) })),
      weakenedBy,
    });
  }
  return summary;
}

/** Sets specification and constraint changes and changes of verification apart from code risks. */
export function groupSignals(signals: ReadonlyArray<FactRiskSignal>): SignalGroups {
  const groups: SignalGroups = { constraint: [], verification: [], risk: [] };
  for (const signal of signals) {
    if (signal.constraint !== undefined) groups.constraint.push(signal);
    else if (VERIFICATION_KINDS.has(signal.kind)) groups.verification.push(signal);
    else groups.risk.push(signal);
  }
  groups.constraint = [
    ...groups.constraint.filter((signal) => signal.hardToReverse),
    ...groups.constraint.filter((signal) => !signal.hardToReverse),
  ];
  return groups;
}
