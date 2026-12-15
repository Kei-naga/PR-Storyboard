/**
 * This oracle owns `FixedClock`'s promise of deterministic timestamp progression, defensive
 * isolation, and strict boundary validation, checked on the epoch millisecond readings returned by
 * `clock.now().getTime()` and on boundary `RangeError` outcomes. It owns
 * `tests/support/fakes/fixed-clock.ts`.
 *
 * ```ts
 * new FixedClock().now().getTime() // → 1767225600000 (2026-01-01T00:00:00.000Z)
 * new FixedClock("2026-06-15T18:30:00+09:00").now().getTime() // → 1781515800000
 * new FixedClock(t).advanceMs(d); clock.now().getTime() // → t + d
 * const d = clock.now(); d.setTime(0); clock.now().getTime() // → unchanged
 * new FixedClock("2026-06-15T09:30:00") // → throws RangeError (missing timezone)
 * ```
 *
 * Passing `"2026-06-15T09:30:00"` (without `Z` or a `±HH:MM` offset) to `new Date(...)` silently
 * parses in the host timezone, shifting timestamps by 9 hours between UTC CI and `Asia/Tokyo`,
 * while invalid strings or `NaN` silently poison the clock instead of failing fast. Likewise,
 * storing or returning a `Date` reference directly leaks external mutations into the clock.
 *
 * Three parts govern the clock: the stored epoch (defaulting to `2026-01-01T00:00:00.000Z`),
 * transitions that replace or shift that epoch (`set` and `advanceMs`) with boundary validation
 * (explicit-timezone ISO-8601 strings, valid `Date`, and finite in-range millisecond offsets), and
 * defensive copies taken across every `Date` boundary (`constructor`, `set`, and `now`).
 *
 * For every sequence of default or explicit (`Date` with finite time, or ISO-8601 date-time string
 * with `Z` or `±HH:MM` offset) construction, `set`, and finite in-range `advanceMs` operations,
 * `now().getTime()` equals the exact millisecond epoch obtained by applying those transitions in
 * order (docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * For every `FixedClock`, mutating a `Date` passed into `constructor` or `set`, or mutating a
 * `Date` returned by `now()`, never alters the timestamp returned by subsequent `now()` calls
 * (docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * For every `FixedClock`, passing a timezone-less or date-only or malformed string or an invalid
 * `Date` (`NaN`) to `constructor` or `set()`, or passing a non-finite or out-of-range offset to
 * `advanceMs()`, throws a `RangeError` and leaves an existing clock's stored timestamp unchanged
 * (docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * The model tracks only integer millisecond epochs with no `Date` instances and predicts exact
 * epoch readings (`readings`) or rejection/preservation outcomes (`outcome`). Constructed
 * histories cover UTC `Z` and `±HH:MM` offset ISO strings, `Date` inputs, positive/negative/zero
 * millisecond offsets, external `Date` mutations, and every invalid-input class. Drivers record
 * plain data (epoch integers, error names, booleans) and never raw `Date` instances.
 *
 * Limits: Valid UTC timestamps from 1970-01-01T00:00:00.000Z through 2100-01-01T00:00:00.000Z with
 * `±HH:MM` offsets in `[-12:00, +14:00]` and valid-transition offsets within ±10 years.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { FixedClock } from "../../tests/support/fakes/fixed-clock.js";

const DEFAULT_EPOCH_MS = 1_767_225_600_000;
const MIN_EPOCH_MS = 0;
const MAX_EPOCH_MS = 4_102_444_800_000;
const MAX_DELTA_MS = 315_360_000_000;
const OVERFLOW_DELTA_MS = 9_000_000_000_000_000;

const DECISION_AUTHORITY =
  "docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: FixedClock requires explicit timezone (Z or ±HH:MM) for ISO strings, rejects invalid Dates/strings and non-finite or out-of-range advanceMs with RangeError while preserving existing clock state, and isolates Date references";

type InitAction =
  | { kind: "default" }
  | { kind: "date"; ms: number }
  | { kind: "iso-z"; ms: number }
  | { kind: "iso-offset"; ms: number; offsetMinutes: number };

type ProgressionStep =
  | { kind: "set-date"; ms: number }
  | { kind: "set-iso-z"; ms: number }
  | { kind: "set-iso-offset"; ms: number; offsetMinutes: number }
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

type InvalidTimestampInput =
  | { kind: "tz-less-iso"; ms: number }
  | { kind: "date-only"; ms: number }
  | { kind: "malformed-string"; text: string }
  | { kind: "invalid-date" };

type BadAdvanceDelta = "nan" | "pos-inf" | "neg-inf" | "overflow";

type RejectionTarget =
  | { op: "constructor"; invalid: InvalidTimestampInput }
  | { op: "set"; invalid: InvalidTimestampInput }
  | { op: "advance"; badDelta: BadAdvanceDelta };

interface RejectionHistory {
  initMs: number;
  target: RejectionTarget;
}

const epochMsArbitrary = fc.integer({ min: MIN_EPOCH_MS, max: MAX_EPOCH_MS });
const deltaMsArbitrary = fc.integer({ min: -MAX_DELTA_MS, max: MAX_DELTA_MS });
const offsetMinutesArbitrary = fc.integer({ min: -720, max: 840 });

const initActionArbitrary: fc.Arbitrary<InitAction> = fc.oneof(
  fc.record({ kind: fc.constant("default" as const) }),
  fc.record({ kind: fc.constant("date" as const), ms: epochMsArbitrary }),
  fc.record({ kind: fc.constant("iso-z" as const), ms: epochMsArbitrary }),
  fc.record({
    kind: fc.constant("iso-offset" as const),
    ms: epochMsArbitrary,
    offsetMinutes: offsetMinutesArbitrary,
  }),
);

const progressionStepArbitrary: fc.Arbitrary<ProgressionStep> = fc.oneof(
  fc.record({ kind: fc.constant("set-date" as const), ms: epochMsArbitrary }),
  fc.record({ kind: fc.constant("set-iso-z" as const), ms: epochMsArbitrary }),
  fc.record({
    kind: fc.constant("set-iso-offset" as const),
    ms: epochMsArbitrary,
    offsetMinutes: offsetMinutesArbitrary,
  }),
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

const malformedStringArbitrary = fc.constantFrom(
  "garbage",
  "",
  "   ",
  "2026-13-01T00:00:00Z",
  "2026-06-15T25:00:00Z",
  "2026-06-15T09:30:00+99:99",
  "2026/06/15 09:30:00Z",
  "Mon, 15 Jun 2026 09:30:00 GMT",
);

const invalidTimestampInputArbitrary: fc.Arbitrary<InvalidTimestampInput> = fc.oneof(
  fc.record({ kind: fc.constant("tz-less-iso" as const), ms: epochMsArbitrary }),
  fc.record({ kind: fc.constant("date-only" as const), ms: epochMsArbitrary }),
  fc.record({ kind: fc.constant("malformed-string" as const), text: malformedStringArbitrary }),
  fc.record({ kind: fc.constant("invalid-date" as const) }),
);

const badAdvanceDeltaArbitrary: fc.Arbitrary<BadAdvanceDelta> = fc.constantFrom(
  "nan" as const,
  "pos-inf" as const,
  "neg-inf" as const,
  "overflow" as const,
);

const rejectionHistoryArbitrary: fc.Arbitrary<RejectionHistory> = fc.record({
  initMs: epochMsArbitrary,
  target: fc.oneof(
    fc.record({ op: fc.constant("constructor" as const), invalid: invalidTimestampInputArbitrary }),
    fc.record({ op: fc.constant("set" as const), invalid: invalidTimestampInputArbitrary }),
    fc.record({ op: fc.constant("advance" as const), badDelta: badAdvanceDeltaArbitrary }),
  ),
});

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatIsoUtc(ms: number): string {
  return new Date(ms).toISOString();
}

function formatIsoWithOffset(ms: number, offsetMinutes: number): string {
  const shifted = new Date(ms + offsetMinutes * 60_000);
  const localBody = shifted.toISOString().slice(0, -1);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absMinutes = Math.abs(offsetMinutes);
  const hours = Math.floor(absMinutes / 60);
  const minutes = absMinutes % 60;
  return `${localBody}${sign}${pad2(hours)}:${pad2(minutes)}`;
}

function materializeInvalidInput(input: InvalidTimestampInput): Date | string {
  switch (input.kind) {
    case "tz-less-iso":
      return new Date(input.ms).toISOString().slice(0, -1);
    case "date-only":
      return new Date(input.ms).toISOString().slice(0, 10);
    case "malformed-string":
      return input.text;
    case "invalid-date":
      return new Date(Number.NaN);
  }
}

function materializeBadDelta(badDelta: BadAdvanceDelta): number {
  switch (badDelta) {
    case "nan":
      return Number.NaN;
    case "pos-inf":
      return Number.POSITIVE_INFINITY;
    case "neg-inf":
      return Number.NEGATIVE_INFINITY;
    case "overflow":
      return OVERFLOW_DELTA_MS;
  }
}

function predictProgression(history: ProgressionHistory): { readings: Array<number> } {
  let currentMs = history.init.kind === "default" ? DEFAULT_EPOCH_MS : history.init.ms;
  const readings: Array<number> = [currentMs];

  for (const step of history.steps) {
    switch (step.kind) {
      case "set-date":
      case "set-iso-z":
      case "set-iso-offset":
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
    if (step.kind === "advance") {
      if (step.deltaMs > 0) {
        states.add("advance-positive");
      } else if (step.deltaMs < 0) {
        states.add("advance-negative");
      } else {
        states.add("advance-zero");
      }
    } else {
      states.add(step.kind);
    }
  }
  return [...states];
}

function reachedRejectionStates(history: RejectionHistory): Array<string> {
  const { target } = history;
  if (target.op === "constructor") {
    return [`ctor-${target.invalid.kind}`];
  }
  if (target.op === "set") {
    return [`set-${target.invalid.kind}`];
  }
  return [`advance-${target.badDelta}`];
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

// Law 1: Deterministic epoch progression across default/Date/ISO(Z and ±HH:MM) init, set, and advanceMs.
oracleProperty({
  id: "fixed-clock-progression",
  owns: ["tests/support/fakes/fixed-clock.ts"],
  law: {
    statement:
      "For every sequence of default or explicit (valid Date, or ISO-8601 date-time string with Z or ±HH:MM offset) construction, set, and finite in-range advanceMs operations, FixedClock.now().getTime() equals the exact millisecond epoch obtained by applying those transitions in order.",
    authority: DECISION_AUTHORITY,
    limits:
      "Valid UTC timestamps from 1970-01-01T00:00:00.000Z to 2100-01-01T00:00:00.000Z, ±HH:MM offsets in [-12:00, +14:00], and integer millisecond offsets within ±10 years.",
  },
  histories: {
    arbitrary: progressionHistoryArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "default-init",
      "date-init",
      "iso-z-init",
      "iso-offset-init",
      "set-date",
      "set-iso-z",
      "set-iso-offset",
      "advance-positive",
      "advance-negative",
      "advance-zero",
    ],
    constructed: [
      {
        name: "default init and sub-second advance positive",
        enters: ["default-init", "advance-positive"],
        build: (base): ProgressionHistory => ({
          init: { kind: "default" },
          steps: [{ kind: "advance", deltaMs: (base.steps.length + 1) * 1_000 + 250 }],
        }),
      },
      {
        name: "date init with set-iso-z and advance negative",
        enters: ["date-init", "set-iso-z", "advance-negative"],
        build: (base): ProgressionHistory => ({
          init: {
            kind: "date",
            ms: base.init.kind === "default" ? DEFAULT_EPOCH_MS : base.init.ms,
          },
          steps: [
            { kind: "set-iso-z", ms: 1_700_000_000_000 },
            { kind: "advance", deltaMs: -5_250 },
          ],
        }),
      },
      {
        name: "iso-z init with set-date and advance zero",
        enters: ["iso-z-init", "set-date", "advance-zero"],
        build: (base): ProgressionHistory => ({
          init: {
            kind: "iso-z",
            ms: base.init.kind === "default" ? DEFAULT_EPOCH_MS : base.init.ms,
          },
          steps: [
            { kind: "set-date", ms: 1_800_000_000_000 },
            { kind: "advance", deltaMs: 0 },
          ],
        }),
      },
      {
        name: "iso-offset init (+09:00) and set-iso-offset (-05:30)",
        enters: ["iso-offset-init", "set-iso-offset"],
        build: (base): ProgressionHistory => ({
          init: {
            kind: "iso-offset",
            ms: base.init.kind === "default" ? 1_781_515_800_000 : base.init.ms,
            offsetMinutes: 540,
          },
          steps: [{ kind: "set-iso-offset", ms: 1_781_515_800_500, offsetMinutes: -330 }],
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
            : plan.init.kind === "iso-z"
              ? new FixedClock(formatIsoUtc(plan.init.ms))
              : new FixedClock(formatIsoWithOffset(plan.init.ms, plan.init.offsetMinutes));

      const readings: Array<number> = [clock.now().getTime()];

      for (const step of plan.steps) {
        switch (step.kind) {
          case "set-date":
            clock.set(new Date(step.ms));
            break;
          case "set-iso-z":
            clock.set(formatIsoUtc(step.ms));
            break;
          case "set-iso-offset":
            clock.set(formatIsoWithOffset(step.ms, step.offsetMinutes));
            break;
          case "advance":
            clock.advanceMs(step.deltaMs);
            break;
        }
        readings.push(clock.now().getTime());
      }

      observe("readings", readings);
    } catch (error) {
      observe("error", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) =>
    checkReadings("fixed-clock-progression", observations, expected.readings),
  calibrations: [
    {
      name: "rejects shifted epoch reading",
      law: "fixed-clock-progression",
      history: { constructed: "default init and sub-second advance positive" },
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
    authority: DECISION_AUTHORITY,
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
      observe("error", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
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

// Law 3: Invalid or timezone-ambiguous inputs throw RangeError and preserve existing clock state.
oracleProperty({
  id: "fixed-clock-input-rejection",
  owns: ["tests/support/fakes/fixed-clock.ts"],
  law: {
    statement:
      "For every FixedClock, passing a timezone-less, date-only, or malformed string or an invalid Date to constructor or set(), or passing a non-finite or out-of-range offset to advanceMs(), throws a RangeError and leaves an existing clock's stored timestamp unchanged.",
    authority: DECISION_AUTHORITY,
    limits:
      "Covers timezone-less ISO date-times, date-only ISO strings, representative malformed strings, Invalid Date, NaN, ±Infinity, and Date-range overflow offsets.",
  },
  histories: {
    arbitrary: rejectionHistoryArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "ctor-tz-less-iso",
      "ctor-date-only",
      "ctor-malformed-string",
      "ctor-invalid-date",
      "set-tz-less-iso",
      "set-date-only",
      "set-malformed-string",
      "set-invalid-date",
      "advance-nan",
      "advance-pos-inf",
      "advance-neg-inf",
      "advance-overflow",
    ],
    constructed: [
      {
        name: "constructor rejects timezone-less ISO string",
        enters: ["ctor-tz-less-iso"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "constructor", invalid: { kind: "tz-less-iso", ms: base.initMs } },
        }),
      },
      {
        name: "constructor rejects date-only string",
        enters: ["ctor-date-only"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "constructor", invalid: { kind: "date-only", ms: base.initMs } },
        }),
      },
      {
        name: "constructor rejects malformed string",
        enters: ["ctor-malformed-string"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: {
            op: "constructor",
            invalid: { kind: "malformed-string", text: "2026-13-01T00:00:00Z" },
          },
        }),
      },
      {
        name: "constructor rejects invalid Date",
        enters: ["ctor-invalid-date"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "constructor", invalid: { kind: "invalid-date" } },
        }),
      },
      {
        name: "set rejects timezone-less ISO string and preserves state",
        enters: ["set-tz-less-iso"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "set", invalid: { kind: "tz-less-iso", ms: base.initMs } },
        }),
      },
      {
        name: "set rejects date-only string and preserves state",
        enters: ["set-date-only"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "set", invalid: { kind: "date-only", ms: base.initMs } },
        }),
      },
      {
        name: "set rejects malformed string and preserves state",
        enters: ["set-malformed-string"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "set", invalid: { kind: "malformed-string", text: "garbage" } },
        }),
      },
      {
        name: "set rejects invalid Date and preserves state",
        enters: ["set-invalid-date"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "set", invalid: { kind: "invalid-date" } },
        }),
      },
      {
        name: "advanceMs rejects NaN and preserves state",
        enters: ["advance-nan"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "advance", badDelta: "nan" },
        }),
      },
      {
        name: "advanceMs rejects +Infinity and preserves state",
        enters: ["advance-pos-inf"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "advance", badDelta: "pos-inf" },
        }),
      },
      {
        name: "advanceMs rejects -Infinity and preserves state",
        enters: ["advance-neg-inf"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "advance", badDelta: "neg-inf" },
        }),
      },
      {
        name: "advanceMs rejects out-of-range overflow and preserves state",
        enters: ["advance-overflow"],
        build: (base): RejectionHistory => ({
          initMs: base.initMs,
          target: { op: "advance", badDelta: "overflow" },
        }),
      },
    ],
    fixed: [
      {
        name: "review regression: timezone-less 2026-06-15T09:30:00",
        enters: ["ctor-tz-less-iso"],
        history: {
          initMs: 1_781_515_800_000,
          target: { op: "constructor", invalid: { kind: "tz-less-iso", ms: 1_781_515_800_000 } },
        },
      },
      {
        name: "review regression: garbage string",
        enters: ["ctor-malformed-string"],
        history: {
          initMs: DEFAULT_EPOCH_MS,
          target: { op: "constructor", invalid: { kind: "malformed-string", text: "garbage" } },
        },
      },
    ],
  },
  model: (plan) => ({
    threwRangeError: true,
    preservedMs: plan.target.op === "constructor" ? null : plan.initMs,
  }),
  reached: (plan) => reachedRejectionStates(plan),
  driver: (plan, observe) => {
    if (plan.target.op === "constructor") {
      const invalidInput = materializeInvalidInput(plan.target.invalid);
      let threwRangeError = false;
      try {
        new FixedClock(invalidInput);
      } catch (error) {
        threwRangeError = error instanceof RangeError;
      }
      observe("outcome", { threwRangeError, preservedMs: null });
      return;
    }

    const clock = new FixedClock(new Date(plan.initMs));
    let threwRangeError = false;
    try {
      if (plan.target.op === "set") {
        clock.set(materializeInvalidInput(plan.target.invalid));
      } else {
        clock.advanceMs(materializeBadDelta(plan.target.badDelta));
      }
    } catch (error) {
      threwRangeError = error instanceof RangeError;
    }
    observe("outcome", { threwRangeError, preservedMs: clock.now().getTime() });
  },
  check: (_plan, observations, expected) => {
    const outcome = observations.find((entry) => entry.checkpoint === "outcome");
    if (outcome === undefined) {
      return violation("outcome", "missing outcome observation", "fixed-clock-input-rejection", {
        actual: undefined,
        expected,
      });
    }
    return (
      differs(
        "outcome",
        "fixed-clock-input-rejection",
        outcome.value,
        expected,
        "invalid input was not rejected with RangeError or altered clock state",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects silent acceptance of timezone-less string",
      law: "fixed-clock-input-rejection",
      history: { constructed: "constructor rejects timezone-less ISO string" },
      driver: (_plan, observe) => {
        observe("outcome", { threwRangeError: false, preservedMs: null });
      },
    },
    {
      name: "rejects state corruption after failed set",
      law: "fixed-clock-input-rejection",
      history: { constructed: "set rejects timezone-less ISO string and preserves state" },
      driver: (_plan, observe) => {
        observe("outcome", { threwRangeError: true, preservedMs: Number.NaN });
      },
    },
  ],
});
