/**
 * This oracle owns what the board says about verification and about specification and constraint
 * changes: the status of each behavior change's verification, where each cited test comes from,
 * and the group each fact signal is shown in, checked on what `assessVerification(narrative,
 * facts)` and `groupSignals(facts.risks)` return. It owns `src/core/render/board-checks.ts`.
 *
 * ```ts
 * assessVerification(narrative, facts).behaviors[i].status
 * // → "uncovered" when the AI names no test for asIsToBe[i]
 * // → "weakened" when a test it names is in the evidence of a test-disabled, test-deletion,
 * //   assertion-removed, snapshot-bulk-update or check-suppressed signal
 * // → "covered" otherwise
 * assessVerification(narrative, facts).behaviors[i].cited[j].changedInPr // → path in facts.files
 * groupSignals(facts.risks) // → { constraint: hard to reverse first, verification, risk }
 * ```
 *
 * Why does a test whose expectations were rewritten still count as covering? ADR-0016 keeps
 * "weakened" to the weakening that can be detected: an `expectation-changed` signal looks the
 * same whether the promise was meant to change or not, so it is shown as a change of verification
 * and left to the reader, never folded into the status. And why is a test the AI names "weakened"
 * although the AI said it covers the change? "Weakened" is not the AI's claim: the narrative only
 * says covered or uncovered, and the board lays the fact signals over the tests it names.
 *
 * Three parts decide what the board shows. The claim is the AI's: covered with the tests it
 * names, or uncovered. The overlap is factual: a weakening signal whose evidence holds a named
 * test, matched by path. The origin is factual too: a named test the PR changed is in
 * `facts.files`, whatever its classification, and one it did not change is an existing test,
 * shown as inferred.
 *
 * For every narrative and facts, each behavior change's status is uncovered when the AI claims
 * uncovered, weakened when the AI claims covered and a weakening signal's evidence holds a test
 * it names, and covered otherwise; the signals listed with it are exactly the overlapping
 * weakening signals in facts order, and the counts of uncovered and weakened behaviors are the
 * counts of those statuses (ADR-0016: "「裏付けが弱まった」は、決定的に検出できる弱体化に限る").
 * For every named test, the board marks it changed by the PR iff its path is in facts.files
 * (ADR-0016: existing tests are shown as "既存の検証（PR で未変更・推定）"). For every list of fact
 * signals, each signal lands in exactly one group: specification and constraint when it names a
 * constraint area, verification change when its kind is test-deletion, test-disabled,
 * assertion-removed, expectation-changed, snapshot-bulk-update or check-suppressed, and risk
 * otherwise; the constraint group puts the hard-to-reverse signals first, and every group keeps
 * facts order (ADR-0002: specification and constraint changes are shown apart from code, and
 * the hard-to-reverse ones are emphasized).
 *
 * The model reads the plan: which tests each behavior names, which pool paths the PR changed,
 * and each signal's kind, area flag, mark and evidence. It never calls production. Each signal is
 * named by its place in the facts, so two signals that carry equal values are still told apart, and
 * the driver records names, statuses and origins as plain data.
 * Constructed histories reach every weakening kind, the overlap missed on an unnamed file, an
 * uncovered claim beside a weakening signal, expectation-changed on a named test, tests changed
 * as included and as noise, a verification kind that names an area, and a hard-to-reverse signal
 * after a soft one.
 *
 * Limits: the overlap is by path, so a bulk-updated snapshot weakens only a behavior that names
 * the snapshot file itself, not the test that owns it; signal severity does not vary, since no
 * law reads it; up to 4 pool paths, 6 signals and 4 behaviors.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { assessVerification, groupSignals } from "../../src/core/render/index.js";
import type {
  ConstraintArea,
  DeterministicRiskKind,
  FactFile,
  FactRiskSignal,
  Facts,
  Narrative,
} from "../../src/core/schemas/index.js";

const DECISION =
  "Issue #48; Decision by Kei-naga (GitHub Kei-naga), 2026-12-19, approving the recommended options";
const AUTHORITY_STATUS = `docs/adr/0016-mapping-behavior-to-verification.md; ${DECISION}: a behavior change is uncovered when the AI claims uncovered, weakened when it claims covered and a named test is in the evidence of a test-deletion, test-disabled, assertion-removed, snapshot-bulk-update or check-suppressed signal (matched by path; expectation-changed is not weakening), and covered otherwise`;
const AUTHORITY_ORIGIN = `docs/adr/0016-mapping-behavior-to-verification.md; ${DECISION}: a named test is shown as changed by the PR when it is in facts.files, and as an existing test (unchanged by the PR, inferred) otherwise`;
const AUTHORITY_GROUPS = `docs/adr/0002-board-checks-behavior-against-purpose.md; issue #47; ${DECISION}: a fact signal with a constraint area is shown as a specification or constraint change, a verification-change kind as a change of verification, and the rest as risks, each in one group only; hard-to-reverse constraint changes come first; test-insufficient stays a risk`;
const LIMITS =
  "Overlap is by path, so a bulk-updated snapshot weakens only a behavior naming the snapshot file itself; severity is fixed; up to 4 pool paths, 6 signals and 4 behaviors.";

// The pool: the first three are tests at head, the last a code file a signal may cite.
const POOL: ReadonlyArray<string> = [
  "src/a.test.ts",
  "src/b.test.ts",
  "src/__snapshots__/b.test.ts.snap",
  "src/a.ts",
];
const TEST_COUNT = 3;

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

const KINDS: ReadonlyArray<DeterministicRiskKind> = [
  "dependency-new",
  "dependency-major",
  "db-migration",
  "config-env",
  "ci-deploy",
  "auth-permission",
  "public-api",
  "test-deletion",
  "test-insufficient",
  "secret-suspect",
  "over-engineering",
  "test-disabled",
  "assertion-removed",
  "expectation-changed",
  "snapshot-bulk-update",
  "check-suppressed",
  "schema-definition",
  "module-dependency-new",
];

// ---------------------------------------------------------------------------------------------
// The grammar: which pool paths the PR changed, the fact signals, and the AI's claims.
// ---------------------------------------------------------------------------------------------

type Change = "unchanged" | "included" | "noise";

interface SignalPlan {
  kind: DeterministicRiskKind;
  hasConstraint: boolean;
  hard: boolean;
  evidence: Array<number>;
}

interface BehaviorPlan {
  covered: boolean;
  cited: Array<number>;
}

interface Plan {
  changes: Array<Change>;
  signals: Array<SignalPlan>;
  behaviors: Array<BehaviorPlan>;
}

const poolIndex = fc.integer({ min: 0, max: POOL.length - 1 });
const testIndex = fc.integer({ min: 0, max: TEST_COUNT - 1 });

const signalArbitrary: fc.Arbitrary<SignalPlan> = fc.record({
  kind: fc.constantFrom(...KINDS),
  hasConstraint: fc.boolean(),
  hard: fc.boolean(),
  evidence: fc.uniqueArray(poolIndex, { minLength: 0, maxLength: POOL.length }),
});

// A covered claim names at least one test; an uncovered one names none (the narrative schema).
const behaviorArbitrary: fc.Arbitrary<BehaviorPlan> = fc.oneof(
  fc.record({
    covered: fc.constant(true),
    cited: fc.uniqueArray(testIndex, { minLength: 1, maxLength: TEST_COUNT }),
  }),
  fc.record({ covered: fc.constant(false), cited: fc.uniqueArray(testIndex, { maxLength: 0 }) }),
);

const planArbitrary: fc.Arbitrary<Plan> = fc.record({
  changes: fc.array(fc.constantFrom<Change>("unchanged", "included", "noise"), {
    minLength: POOL.length,
    maxLength: POOL.length,
  }),
  signals: fc.array(signalArbitrary, { minLength: 0, maxLength: 6 }),
  behaviors: fc.array(behaviorArbitrary, { minLength: 1, maxLength: 4 }),
});

const nameOf = (index: number): string => `s${index}`;

// The values each kind carries; no law here reads them.
type SharedField = "severity" | "evidence" | "constraint" | "hardToReverse";
type SignalValues = {
  [K in DeterministicRiskKind]: Omit<Extract<FactRiskSignal, { kind: K }>, SharedField>;
};
const PATH = "src/a.ts";
const COUNTS = { added: 1, removed: 2 };
const VALUES: SignalValues = {
  "dependency-new": { kind: "dependency-new", path: PATH, packages: ["p"] },
  "dependency-major": { kind: "dependency-major", path: PATH, packages: ["p"] },
  "db-migration": { kind: "db-migration", path: PATH },
  "config-env": { kind: "config-env", path: PATH, subject: "environment" },
  "ci-deploy": { kind: "ci-deploy" },
  "auth-permission": { kind: "auth-permission", path: PATH },
  "public-api": { kind: "public-api", path: PATH, removed: ["x"], changed: [], added: [] },
  "test-deletion": { kind: "test-deletion", path: PATH, deletedImplementations: [] },
  "test-insufficient": { kind: "test-insufficient", changedLines: 60 },
  "secret-suspect": { kind: "secret-suspect", path: PATH, secret: "github-token" },
  "over-engineering": {
    kind: "over-engineering",
    path: PATH,
    name: "Port",
    abstraction: "interface",
    implementation: { path: PATH, name: "Adapter" },
  },
  "test-disabled": { kind: "test-disabled", path: PATH, ...COUNTS },
  "assertion-removed": { kind: "assertion-removed", path: PATH, ...COUNTS },
  "expectation-changed": { kind: "expectation-changed", path: PATH, ...COUNTS },
  "snapshot-bulk-update": { kind: "snapshot-bulk-update", removedLines: 20 },
  "check-suppressed": { kind: "check-suppressed", path: PATH, ...COUNTS },
  "schema-definition": { kind: "schema-definition", path: PATH },
  "module-dependency-new": { kind: "module-dependency-new", from: "src/a", to: "src/b" },
};
const AREA: ConstraintArea = "architecture";

function materialize(plan: Plan): { facts: Facts; narrative: Narrative } {
  const files: Array<FactFile> = [];
  plan.changes.forEach((change, index) => {
    if (change !== "unchanged") {
      files.push({
        path: POOL[index] as string,
        status: "modified",
        additions: 1,
        deletions: 1,
        classification: change === "noise" ? "noise" : "included",
        ...(change === "noise"
          ? { exclusion: { source: "built-in" as const, pattern: "*.snap" } }
          : {}),
        changedLineRanges: [{ start: 1, end: 1 }],
      });
    }
  });
  const risks: Array<FactRiskSignal> = plan.signals.map((signal) => ({
    ...VALUES[signal.kind],
    severity: "medium",
    evidence: signal.evidence.map((at) => ({ path: POOL[at] as string })),
    ...(signal.hasConstraint ? { constraint: AREA } : {}),
    hardToReverse: signal.hard,
  }));
  const facts: Facts = {
    schemaVersion: 3,
    change: {
      repo: "o/r",
      pullRequest: {
        number: 1,
        title: "t",
        body: "",
      },
      baseSha: "a",
      headSha: "b",
    },
    files,
    verificationFiles: POOL.slice(0, TEST_COUNT),
    risks,
    coverage: {
      unjudged: [],
      repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
    },
    stats: {
      totalFiles: files.length,
      includedFiles: files.filter((file) => file.classification === "included").length,
      excludedFiles: files.filter((file) => file.classification === "noise").length,
      totalAdditions: files.length,
      totalDeletions: files.length,
      truncated: false,
    },
  };
  const narrative: Narrative = {
    schemaVersion: 2,
    summary: {
      headline: "h",
      why: "w",
      approach: "a",
      what: "x",
      userImpact: { hasImpact: false, description: "d" },
      evidence: [{ path: "src/a.ts" }],
    },
    asIsToBe: plan.behaviors.map((behavior, index) => ({
      topic: `b${index}`,
      asIs: "before",
      toBe: "after",
      evidence: [{ path: "src/a.ts" }],
      verification: behavior.covered
        ? {
            status: "covered" as const,
            evidence: behavior.cited.map((at) => ({ path: POOL[at] as string })),
          }
        : { status: "uncovered" as const },
    })),
    discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
    readingGuide: { startingPoints: [], fileSummaries: [] },
    risks: [],
  };
  return { facts, narrative };
}

// ---------------------------------------------------------------------------------------------
// The model: the statuses, origins and groups, from the plan alone.
// ---------------------------------------------------------------------------------------------

type Status = "covered" | "uncovered" | "weakened";

interface ExpectedBehavior {
  status: Status;
  cited: Array<{ path: string; changedInPr: boolean }>;
  weakenedBy: Array<string>;
}

interface Expected {
  behaviors: Array<ExpectedBehavior>;
  uncovered: number;
  weakened: number;
  groups: { constraint: Array<string>; verification: Array<string>; risk: Array<string> };
}

function model(plan: Plan): Expected {
  const behaviors = plan.behaviors.map((behavior): ExpectedBehavior => {
    // ADR-0016: only a weakening kind whose evidence holds a named test weakens the claim.
    const weakenedBy = behavior.covered
      ? plan.signals.flatMap((signal, index) =>
          WEAKENING_KINDS.has(signal.kind) &&
          signal.evidence.some((at) => behavior.cited.includes(at))
            ? [nameOf(index)]
            : [],
        )
      : [];
    const status: Status = !behavior.covered
      ? "uncovered"
      : weakenedBy.length > 0
        ? "weakened"
        : "covered";
    return {
      status,
      cited: behavior.cited.map((at) => ({
        path: POOL[at] as string,
        changedInPr: plan.changes[at] !== "unchanged",
      })),
      weakenedBy,
    };
  });
  const named = plan.signals.map((signal, index) => ({ signal, name: nameOf(index) }));
  const constraint = named.filter(({ signal }) => signal.hasConstraint);
  return {
    behaviors,
    uncovered: behaviors.filter((behavior) => behavior.status === "uncovered").length,
    weakened: behaviors.filter((behavior) => behavior.status === "weakened").length,
    groups: {
      constraint: [
        ...constraint.filter(({ signal }) => signal.hard),
        ...constraint.filter(({ signal }) => !signal.hard),
      ].map(({ name }) => name),
      verification: named
        .filter(({ signal }) => !signal.hasConstraint && VERIFICATION_KINDS.has(signal.kind))
        .map(({ name }) => name),
      risk: named
        .filter(({ signal }) => !signal.hasConstraint && !VERIFICATION_KINDS.has(signal.kind))
        .map(({ name }) => name),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Reach: the edges each law needs.
// ---------------------------------------------------------------------------------------------

const WEAKENING_STATES = [...WEAKENING_KINDS].map((kind) => `weakened-by-${kind}`);

function reached(plan: Plan): Array<string> {
  const states = new Set<string>();
  const expected = model(plan);
  expected.behaviors.forEach((behavior, index) => {
    const named = plan.behaviors[index]?.cited ?? [];
    states.add(`behavior-${behavior.status}`);
    for (const name of behavior.weakenedBy) {
      const signal = plan.signals[Number(name.slice(1))];
      if (signal !== undefined) states.add(`weakened-by-${signal.kind}`);
    }
    const overlaps = (signal: SignalPlan) => signal.evidence.some((at) => named.includes(at));
    if (
      behavior.status === "covered" &&
      plan.signals.some((signal) => signal.kind === "expectation-changed" && overlaps(signal))
    ) {
      states.add("covered-despite-expectation-changed");
    }
    if (
      behavior.status === "covered" &&
      plan.signals.some((signal) => WEAKENING_KINDS.has(signal.kind) && signal.evidence.length > 0)
    ) {
      states.add("covered-weakening-elsewhere");
    }
    if (
      behavior.status === "uncovered" &&
      plan.signals.some((signal) => WEAKENING_KINDS.has(signal.kind))
    ) {
      states.add("uncovered-beside-weakening");
    }
    for (const at of named) states.add(`cited-${plan.changes[at]}`);
  });
  plan.signals.forEach((signal, index) => {
    if (signal.hasConstraint && VERIFICATION_KINDS.has(signal.kind)) {
      states.add("verification-kind-with-area");
    }
    if (!signal.hasConstraint && signal.kind === "test-insufficient") {
      states.add("test-insufficient-is-risk");
    }
    if (
      signal.hasConstraint &&
      signal.hard &&
      plan.signals.slice(0, index).some((before) => before.hasConstraint && !before.hard)
    ) {
      states.add("hard-after-soft");
    }
  });
  return [...states];
}

// ---------------------------------------------------------------------------------------------
// Constructed histories.
// ---------------------------------------------------------------------------------------------

const ALL_UNCHANGED: Array<Change> = ["unchanged", "unchanged", "unchanged", "unchanged"];

const signal = (
  kind: DeterministicRiskKind,
  evidence: Array<number>,
  hasConstraint = false,
  hard = false,
): SignalPlan => ({ kind, hasConstraint, hard, evidence });

const coveredBy = (...cited: Array<number>): BehaviorPlan => ({ covered: true, cited });
const UNCOVERED: BehaviorPlan = { covered: false, cited: [] };

interface Constructed {
  name: string;
  enters: Array<string>;
  build: (base: Plan) => Plan;
}

const weakeningHistories: Array<Constructed> = [...WEAKENING_KINDS].map((kind) => ({
  name: `${kind} on a named test weakens the claim`,
  enters: [`weakened-by-${kind}`, "behavior-weakened"],
  // The snapshot file is a test at head, so a behavior may name it as the snapshot's own evidence.
  build: (): Plan => ({
    changes: ["included", "unchanged", "noise", "unchanged"],
    signals: [
      signal("expectation-changed", [1]),
      signal(kind, kind === "snapshot-bulk-update" ? [2] : [0, 3]),
    ],
    behaviors: [coveredBy(1, kind === "snapshot-bulk-update" ? 2 : 0), coveredBy(1)],
  }),
}));

const constructed: Array<Constructed> = [
  ...weakeningHistories,
  {
    name: "expectation-changed on a named test leaves it covered",
    enters: ["covered-despite-expectation-changed", "behavior-covered"],
    build: (): Plan => ({
      changes: ["included", "unchanged", "unchanged", "unchanged"],
      signals: [signal("expectation-changed", [0])],
      behaviors: [coveredBy(0)],
    }),
  },
  {
    name: "a weakening signal on a test nobody names leaves the claim covered",
    enters: ["covered-weakening-elsewhere", "behavior-covered"],
    build: (): Plan => ({
      changes: ["included", "included", "unchanged", "included"],
      signals: [signal("test-disabled", [1, 3]), signal("check-suppressed", [3])],
      behaviors: [coveredBy(0)],
    }),
  },
  {
    name: "an uncovered claim stays uncovered beside a weakening signal",
    enters: ["uncovered-beside-weakening", "behavior-uncovered"],
    build: (): Plan => ({
      changes: ["included", "unchanged", "unchanged", "unchanged"],
      signals: [signal("assertion-removed", [0])],
      behaviors: [UNCOVERED, coveredBy(1), UNCOVERED],
    }),
  },
  {
    name: "named tests changed as included and as noise, and left unchanged",
    enters: ["cited-included", "cited-noise", "cited-unchanged"],
    build: (): Plan => ({
      changes: ["included", "unchanged", "noise", "included"],
      signals: [],
      behaviors: [coveredBy(2, 0, 1)],
    }),
  },
  {
    name: "a verification kind that names an area is a constraint change",
    enters: ["verification-kind-with-area", "test-insufficient-is-risk"],
    build: (base): Plan => ({
      ...base,
      changes: ALL_UNCHANGED,
      signals: [
        signal("test-disabled", [0], true, false),
        signal("test-insufficient", [3]),
        signal("check-suppressed", [3]),
        signal("config-env", [3]),
      ],
    }),
  },
  {
    name: "a hard-to-reverse constraint after a soft one comes first",
    enters: ["hard-after-soft"],
    build: (base): Plan => ({
      ...base,
      signals: [
        signal("config-env", [3], true, false),
        signal("expectation-changed", [0]),
        signal("public-api", [3], true, false),
        signal("db-migration", [3], true, true),
        signal("secret-suspect", [3]),
        signal("schema-definition", [3], true, true),
      ],
    }),
  },
];

const STATES = [
  ...WEAKENING_STATES,
  "behavior-weakened",
  "behavior-covered",
  "behavior-uncovered",
  "covered-despite-expectation-changed",
  "covered-weakening-elsewhere",
  "uncovered-beside-weakening",
  "cited-included",
  "cited-noise",
  "cited-unchanged",
  "verification-kind-with-area",
  "test-insufficient-is-risk",
  "hard-after-soft",
];

const histories = {
  arbitrary: planArbitrary,
  runs: 100,
  fixedSeeds: [48],
  states: STATES,
  constructed,
};

// ---------------------------------------------------------------------------------------------
// The driver and the checks.
// ---------------------------------------------------------------------------------------------

function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  const { facts, narrative } = materialize(plan);
  const nameIn = (signal: FactRiskSignal): string => nameOf(facts.risks.indexOf(signal));
  try {
    const summary = assessVerification(narrative, facts);
    observe("verification", {
      behaviors: summary.behaviors.map((behavior) => ({
        status: behavior.status,
        cited: behavior.cited.map((cited) => ({
          path: cited.ref.path,
          changedInPr: cited.changedInPr,
        })),
        weakenedBy: behavior.weakenedBy.map(nameIn),
      })),
      uncovered: summary.uncovered,
      weakened: summary.weakened,
    });
    const groups = groupSignals(facts.risks);
    observe("groups", {
      constraint: groups.constraint.map(nameIn),
      verification: groups.verification.map(nameIn),
      risk: groups.risk.map(nameIn),
    });
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function observed(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
  law: string,
): { value: unknown } | { failure: ReturnType<typeof violation> } {
  const threw = observations.find((entry) => entry.checkpoint === "threw");
  if (threw !== undefined) {
    return {
      failure: violation("threw", `production threw: ${String(threw.value)}`, law, {
        actual: threw.value,
        expected: null,
      }),
    };
  }
  const found = observations.find((entry) => entry.checkpoint === checkpoint);
  if (found === undefined) {
    return {
      failure: violation(checkpoint, `missing ${checkpoint} observation`, law, {
        actual: undefined,
        expected: "present",
      }),
    };
  }
  return { value: found.value };
}

interface ObservedVerification {
  behaviors: Array<{
    status: unknown;
    cited: Array<{ path: unknown; changedInPr: unknown }>;
    weakenedBy: Array<unknown>;
  }>;
  uncovered: unknown;
  weakened: unknown;
}

const corruptAt =
  (checkpoint: string, change: (value: Record<string, unknown>) => Record<string, unknown>) =>
  (trace: ReadonlyArray<Observation>): Array<Observation> =>
    trace.map((entry) =>
      entry.checkpoint === checkpoint
        ? { ...entry, value: change(entry.value as Record<string, unknown>) }
        : entry,
    );

oracleProperty({
  id: "board-verification-status",
  owns: ["src/core/render/board-checks.ts"],
  law: {
    statement:
      "For every narrative and facts, assessVerification gives each asIsToBe item, in order, status uncovered when the AI claims uncovered, weakened when it claims covered and a test-deletion, test-disabled, assertion-removed, snapshot-bulk-update or check-suppressed signal's evidence holds a test it names, and covered otherwise; lists exactly those overlapping signals in facts order; and counts the uncovered and weakened items.",
    authority: AUTHORITY_STATUS,
    limits: LIMITS,
  },
  histories,
  model,
  reached,
  driver,
  // The statuses, the overlapping signals and the counts; the origins belong to the next law.
  check: (_plan, observations, expected) => {
    const law = "board-verification-status";
    const found = observed(observations, "verification", law);
    if ("failure" in found) return found.failure;
    const actual = found.value as ObservedVerification;
    return (
      differs(
        "verification",
        law,
        {
          behaviors: actual.behaviors.map(({ status, weakenedBy }) => ({ status, weakenedBy })),
          uncovered: actual.uncovered,
          weakened: actual.weakened,
        },
        {
          behaviors: expected.behaviors.map(({ status, weakenedBy }) => ({ status, weakenedBy })),
          uncovered: expected.uncovered,
          weakened: expected.weakened,
        },
        "verification statuses differed from the model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects a disabled named test left covered",
      law: "board-verification-status",
      history: { constructed: "test-disabled on a named test weakens the claim" },
      corrupt: corruptAt("verification", (value) => {
        const behaviors = value.behaviors as ObservedVerification["behaviors"];
        return {
          ...value,
          behaviors: behaviors.map((behavior) => ({
            ...behavior,
            status: "covered",
            weakenedBy: [],
          })),
          weakened: 0,
        };
      }),
    },
  ],
});

oracleProperty({
  id: "board-verification-origin",
  owns: ["src/core/render/board-checks.ts"],
  law: {
    statement:
      "For every narrative and facts, assessVerification lists each test that an asIsToBe item names, in order, marked changedInPr iff its path is in facts.files, whatever that file's classification; a test the PR left unchanged is an existing test.",
    authority: AUTHORITY_ORIGIN,
    limits: LIMITS,
  },
  histories,
  model,
  reached,
  driver,
  check: (_plan, observations, expected) => {
    const law = "board-verification-origin";
    const found = observed(observations, "verification", law);
    if ("failure" in found) return found.failure;
    const actual = found.value as ObservedVerification;
    return (
      differs(
        "verification",
        law,
        actual.behaviors.map(({ cited }) => cited),
        expected.behaviors.map(({ cited }) => cited),
        "named tests or their origin differed from the model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects a noise-classified changed test shown as existing",
      law: "board-verification-origin",
      history: { constructed: "named tests changed as included and as noise, and left unchanged" },
      corrupt: corruptAt("verification", (value) => {
        const behaviors = value.behaviors as ObservedVerification["behaviors"];
        return {
          ...value,
          behaviors: behaviors.map((behavior) => ({
            ...behavior,
            cited: behavior.cited.map((cited) => ({ ...cited, changedInPr: false })),
          })),
        };
      }),
    },
  ],
});

oracleProperty({
  id: "board-signal-groups",
  owns: ["src/core/render/board-checks.ts"],
  law: {
    statement:
      "For every list of fact signals, groupSignals puts each signal in exactly one group: constraint when it names a constraint area, verification when its kind is test-deletion, test-disabled, assertion-removed, expectation-changed, snapshot-bulk-update or check-suppressed, and risk otherwise; the constraint group lists the hard-to-reverse signals first, and every group keeps facts order.",
    authority: AUTHORITY_GROUPS,
    limits: LIMITS,
  },
  histories,
  model,
  reached,
  driver,
  check: (_plan, observations, expected) => {
    const law = "board-signal-groups";
    const found = observed(observations, "groups", law);
    if ("failure" in found) return found.failure;
    return (
      differs(
        "groups",
        law,
        found.value,
        expected.groups,
        "signal groups differed from the model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects a soft constraint listed before a hard one",
      law: "board-signal-groups",
      history: { constructed: "a hard-to-reverse constraint after a soft one comes first" },
      corrupt: corruptAt("groups", (value) => ({
        ...value,
        constraint: [...(value.constraint as Array<string>)].reverse(),
      })),
    },
  ],
});
