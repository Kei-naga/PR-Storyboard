/**
 * This oracle owns `FixedClock`'s promise of deterministic timestamp progression and defensive
 * isolation, checked at the epoch millisecond readings returned by `clock.now().getTime()`. It
 * owns `tests/support/fakes/fixed-clock.ts`.
 *
 * ```ts
 * new FixedClock().now().getTime() // → 1767225600000 (2026-01-01T00:00:00.000Z)
 * new FixedClock(t).advanceMs(d); clock.now().getTime() // → t + d
 * clock.set(next); clock.now().getTime() // → next
 * const d = clock.now(); d.setTime(0); clock.now().getTime() // → unchanged
 * ```
 *
 * Storing the caller's `Date` reference directly in `constructor` or `set`, or returning the
 * internal `Date` instance directly from `now()`, looks identical whenever callers only read
 * timestamps, yet silently corrupts deterministic test state as soon as any caller mutates a
 * `Date` it passed in or received back.
 *
 * Three parts govern the clock: the stored epoch (defaulting to `2026-01-01T00:00:00.000Z`),
 * transitions that replace or shift that epoch (`set` and `advanceMs`), and defensive copies
 * taken across every `Date` boundary (`constructor`, `set`, and `now`).
 *
 * For every sequence of default or explicit (`Date` or ISO-8601 string) construction, `set`, and
 * `advanceMs` operations over valid UTC timestamps, `now().getTime()` equals the exact millisecond
 * epoch produced by starting at the initial timestamp, replacing it on `set`, and adding each
 * offset on `advanceMs` (docs/HARNESS.md §2.3 and §2.6). Getting sign, default initialization, or
 * string/Date conversion wrong shifts every downstream timestamp recorded by a test.
 *
 * For every `FixedClock`, mutating a `Date` passed into `constructor` or `set`, or mutating a
 * `Date` returned by `now()`, never alters the timestamp returned by subsequent `now()` calls
 * (docs/HARNESS.md §2.6). Breaking any boundary copy leaks external mutations into the clock.
 *
 * The model tracks a single integer millisecond epoch with no `Date` instances and predicts the
 * list of epoch readings at checkpoint `readings`. Constructed histories exercise default, `Date`,
 * and ISO-string construction, both forms of `set`, positive/zero/negative `advanceMs`, and
 * caller-side mutation of constructor, `set`, and returned `Date` instances. The driver records
 * epoch integers and any thrown error as plain data (never raw `Date` instances), and the check
 * rejects thrown errors and any divergence from the predicted readings.
 *
 * Limits: Valid UTC timestamps from 1970-01-01T00:00:00.000Z through 2100-01-01T00:00:00.000Z with
 * finite integer millisecond offsets within ±10 years. Invalid `Date` (`NaN`) and non-finite
 * offsets are outside the harness clock contract.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { FixedClock } from "../../tests/support/fakes/fixed-clock.js";

const DEFAULT_EPOCH_MS = 1_767_225_600_000;
const MIN_EPOCH_MS = 0;
const MAX_EPOCH_MS = 4_102_444_800_000;
const MAX_DELTA_MS = 315_360_000_000;

type InitAction = { kind: "default" } | { kind: "date"; ms: number } | { kind: "iso"; ms: number };

type ProgressionStep =
  | { kind: "set-date"; ms: number }
  | { kind: "set-iso"; ms: number }
  | { kind: "advance"; deltaMs: number };

interface ProgressionHistory {
  init: InitAction;
  steps: ReadonlyArray<ProgressionStep>;
}

interface IsolationHistory {
  initMs: number;
  mutateTarget: "constructor-date" | "set-date" | "returned-date";
  setMs: number;
  corruptMs: number;
}

const epochMsArbitrary = fc.integer({ min: MIN_EPOCH_MS, max: MAX_EPOCH_MS });
const deltaMsArbitrary = fc.integer({ min: -MAX_DELTA_MS, max: MAX_DELTA_MS });

const initActionArbitrary: fc.Arbitrary<InitAction> = fc.oneof(
  fc.record({ kind: fc.constant("default" as const) }),
  fc.record({ kind: fc.constant("date" as const), ms: epochMsArbitrary }),
  fc.record({ kind: fc.constant("iso" as const), ms: epochMsArbitrary }),
);

const progressionStepArbitrary: fc.Arbitrary<ProgressionStep> = fc.oneof(
  fc.record({ kind: fc.constant("set-date" as const), ms: epochMsArbitrary }),
  fc.record({ kind: fc.constant("set-iso" as const), ms: epochMsArbitrary }),
  fc.record({ kind: fc.constant("advance" as const), deltaMs: deltaMsArbitrary }),
);

const progressionHistoryArbitrary: fc.Arbitrary<ProgressionHistory> = fc.record({
  init: initActionArbitrary,
  steps: fc.array(progressionStepArbitrary, { minLength: 0, maxLength: 8 }),
});

const isolationHistoryArbitrary: fc.Arbitrary<IsolationHistory> = fc.record({
  initMs: epochMsArbitrary,
  mutateTarget: fc.constantFrom(
    "constructor-date" as const,
    "set-date" as const,
    "returned-date" as const,
  ),
  setMs: epochMsArbitrary,
  corruptMs: epochMsArbitrary,
});

function formatIso(ms: number): string {
  return new Date(ms).toISOString();
}

function predictProgression(history: ProgressionHistory): { readings: Array<number> } {
  let currentMs = history.init.kind === "default" ? DEFAULT_EPOCH_MS : history.init.ms;
  const readings: Array<number> = [currentMs];

  for (const step of history.steps) {
    switch (step.kind) {
      case "set-date":
      case "set-iso":
        currentMs = step.ms;
        break;
      case "advance":
        currentMs += step.deltaMs;
        break;
    }
    readings.push(currentMs);
  }

  return { readings };
}

function reachedProgressionStates(history: ProgressionHistory): Array<string> {
  const states = new Set<string>();
  states.add(`${history.init.kind}-init`);
  for (const step of history.steps) {
    if (step.kind === "set-date") {
      states.add("set-date");
    } else if (step.kind === "set-iso") {
      states.add("set-iso");
    } else if (step.deltaMs > 0) {
      states.add("advance-positive");
    } else if (step.deltaMs < 0) {
      states.add("advance-negative");
    } else {
      states.add("advance-zero");
    }
  }
  return [...states];
}

function checkReadings(
  lawName: string,
  observations: ReadonlyArray<Observation>,
  expectedReadings: ReadonlyArray<number>,
) {
  const errorObservation = observations.find((entry) => entry.checkpoint === "error");
  if (errorObservation !== undefined) {
    return violation(
      "error",
      `FixedClock threw unexpectedly: ${String(errorObservation.value)}`,
      lawName,
      { actual: errorObservation.value, expected: null },
    );
  }

  const readingsObservation = observations.find((entry) => entry.checkpoint === "readings");
  if (readingsObservation === undefined) {
    return violation("readings", "missing readings observation", lawName, {
      actual: undefined,
      expected: expectedReadings,
    });
  }

  return (
    differs(
      "readings",
      lawName,
      readingsObservation.value,
      expectedReadings,
      "observed epoch millisecond readings differed from model",
    ) ?? pass
  );
}

// Law 1: Deterministic epoch progression across default/explicit init, set, and advanceMs.
oracleProperty({
  id: "fixed-clock-progression",
  owns: ["tests/support/fakes/fixed-clock.ts"],
  law: {
    statement:
      "For every sequence of default or explicit (Date or ISO string) construction, set, and advanceMs operations over valid UTC timestamps, FixedClock.now().getTime() equals the exact millisecond epoch obtained by applying those transitions in order.",
    authority:
      "docs/HARNESS.md §2.3 (Clock fake provides fixed timestamps) and §2.6 (deterministic execution)",
    limits:
      "Valid UTC timestamps from 1970-01-01T00:00:00.000Z to 2100-01-01T00:00:00.000Z and finite integer millisecond offsets within ±10 years.",
  },
  histories: {
    arbitrary: progressionHistoryArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "default-init",
      "date-init",
      "iso-init",
      "set-date",
      "set-iso",
      "advance-positive",
      "advance-negative",
      "advance-zero",
    ],
    constructed: [
      {
        name: "default init and advance positive",
        enters: ["default-init", "advance-positive"],
        build: (base): ProgressionHistory => ({
          init: { kind: "default" },
          steps: [
            { kind: "advance", deltaMs: Math.max(1, Math.abs(base.steps.length) * 1000 + 1) },
          ],
        }),
      },
      {
        name: "date init with set-iso and advance negative",
        enters: ["date-init", "set-iso", "advance-negative"],
        build: (base): ProgressionHistory => ({
          init: {
            kind: "date",
            ms: base.init.kind === "default" ? DEFAULT_EPOCH_MS : base.init.ms,
          },
          steps: [
            { kind: "set-iso", ms: 1_700_000_000_000 },
            { kind: "advance", deltaMs: -5_000 },
          ],
        }),
      },
      {
        name: "iso init with set-date and advance zero",
        enters: ["iso-init", "set-date", "advance-zero"],
        build: (base): ProgressionHistory => ({
          init: { kind: "iso", ms: base.init.kind === "default" ? DEFAULT_EPOCH_MS : base.init.ms },
          steps: [
            { kind: "set-date", ms: 1_800_000_000_000 },
            { kind: "advance", deltaMs: 0 },
          ],
        }),
      },
    ],
  },
  model: (plan) => predictProgression(plan),
  reached: (plan) => reachedProgressionStates(plan),
  driver: (plan, observe) => {
    try {
      const clock =
        plan.init.kind === "default"
          ? new FixedClock()
          : plan.init.kind === "date"
            ? new FixedClock(new Date(plan.init.ms))
            : new FixedClock(formatIso(plan.init.ms));

      const readings: Array<number> = [clock.now().getTime()];

      for (const step of plan.steps) {
        switch (step.kind) {
          case "set-date":
            clock.set(new Date(step.ms));
            break;
          case "set-iso":
            clock.set(formatIso(step.ms));
            break;
          case "advance":
            clock.advanceMs(step.deltaMs);
            break;
        }
        readings.push(clock.now().getTime());
      }

      observe("readings", readings);
    } catch (error) {
      observe("error", error instanceof Error ? error.message : String(error));
    }
  },
  check: (_plan, observations, expected) =>
    checkReadings("fixed-clock-progression", observations, expected.readings),
  calibrations: [
    {
      name: "rejects shifted epoch reading",
      law: "fixed-clock-progression",
      history: { constructed: "default init and advance positive" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readings" && Array.isArray(entry.value)
            ? { ...entry, value: entry.value.map((value: number) => value + 1) }
            : entry,
        ),
    },
  ],
});

// Law 2: Defensive copying prevents external Date mutation from altering stored clock state.
oracleProperty({
  id: "fixed-clock-defensive-copy",
  owns: ["tests/support/fakes/fixed-clock.ts"],
  law: {
    statement:
      "For every FixedClock, mutating a Date passed into the constructor or set(), or mutating a Date returned by now(), never alters the timestamp returned by subsequent now() calls.",
    authority: "docs/HARNESS.md §2.6 (deterministic execution without cross-caller state leakage)",
    limits: "Valid UTC timestamps from 1970-01-01T00:00:00.000Z to 2100-01-01T00:00:00.000Z.",
  },
  histories: {
    arbitrary: isolationHistoryArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: ["mutate-constructor-date", "mutate-set-date", "mutate-returned-date"],
    constructed: [
      {
        name: "mutate constructor date",
        enters: ["mutate-constructor-date"],
        build: (base): IsolationHistory => ({
          ...base,
          mutateTarget: "constructor-date",
          corruptMs: base.initMs === 0 ? 1_000 : 0,
        }),
      },
      {
        name: "mutate set date",
        enters: ["mutate-set-date"],
        build: (base): IsolationHistory => ({
          ...base,
          mutateTarget: "set-date",
          corruptMs: base.setMs === 0 ? 1_000 : 0,
        }),
      },
      {
        name: "mutate returned date",
        enters: ["mutate-returned-date"],
        build: (base): IsolationHistory => ({
          ...base,
          mutateTarget: "returned-date",
          corruptMs: base.initMs === 0 ? 1_000 : 0,
        }),
      },
    ],
  },
  model: (plan) => ({
    readings: [plan.mutateTarget === "set-date" ? plan.setMs : plan.initMs],
  }),
  reached: (plan) => [`mutate-${plan.mutateTarget}`],
  driver: (plan, observe) => {
    try {
      if (plan.mutateTarget === "constructor-date") {
        const input = new Date(plan.initMs);
        const clock = new FixedClock(input);
        input.setTime(plan.corruptMs);
        observe("readings", [clock.now().getTime()]);
        return;
      }

      if (plan.mutateTarget === "set-date") {
        const clock = new FixedClock(new Date(plan.initMs));
        const next = new Date(plan.setMs);
        clock.set(next);
        next.setTime(plan.corruptMs);
        observe("readings", [clock.now().getTime()]);
        return;
      }

      const clock = new FixedClock(new Date(plan.initMs));
      const snapshot = clock.now();
      snapshot.setTime(plan.corruptMs);
      observe("readings", [clock.now().getTime()]);
    } catch (error) {
      observe("error", error instanceof Error ? error.message : String(error));
    }
  },
  check: (_plan, observations, expected) =>
    checkReadings("fixed-clock-defensive-copy", observations, expected.readings),
  calibrations: [
    {
      name: "rejects leaked returned-Date mutation",
      law: "fixed-clock-defensive-copy",
      history: { constructed: "mutate returned date" },
      driver: (plan, observe) => {
        const shared = new Date(plan.initMs);
        shared.setTime(plan.corruptMs);
        observe("readings", [shared.getTime()]);
      },
    },
  ],
});
