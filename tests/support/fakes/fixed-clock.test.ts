import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FixedClock } from "./fixed-clock.js";

const DEFAULT_EPOCH_MS = Date.UTC(2026, 0, 1);
const MIN_MS = 0;
const MAX_MS = Date.UTC(2100, 0, 1);
const TEN_YEARS_MS = 10 * 365 * 24 * 60 * 60 * 1000;

const epochArb = fc.integer({ min: MIN_MS, max: MAX_MS });
// ±HH:MM offsets in [-12:00, +14:00], in whole minutes.
const offsetArb = fc.integer({ min: -12 * 60, max: 14 * 60 });

const pad = (value: number, width = 2): string => String(value).padStart(width, "0");

function isoWithOffset(ms: number, offsetMinutes: number): string {
  const local = new Date(ms + offsetMinutes * 60_000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  return (
    `${pad(local.getUTCFullYear(), 4)}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
    `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}` +
    `.${pad(local.getUTCMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

type Input = { kind: "date"; ms: number } | { kind: "iso-z"; ms: number } | IsoOffset;
type IsoOffset = { kind: "iso-offset"; ms: number; offset: number };

const inputArb: fc.Arbitrary<Input> = fc.oneof(
  fc.record({ kind: fc.constant("date" as const), ms: epochArb }),
  fc.record({ kind: fc.constant("iso-z" as const), ms: epochArb }),
  fc.record({ kind: fc.constant("iso-offset" as const), ms: epochArb, offset: offsetArb }),
);

function materialize(input: Input): Date | string {
  if (input.kind === "date") return new Date(input.ms);
  if (input.kind === "iso-z") return new Date(input.ms).toISOString();
  return isoWithOffset(input.ms, input.offset);
}

type Step = { kind: "set"; input: Input } | { kind: "advance"; deltaMs: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("set" as const), input: inputArb }),
  fc.record({
    kind: fc.constant("advance" as const),
    deltaMs: fc.oneof(fc.constant(0), fc.integer({ min: -TEN_YEARS_MS, max: TEN_YEARS_MS })),
  }),
);

describe("FixedClock", () => {
  it("starts at 2026-01-01T00:00:00.000Z by default", () => {
    expect(new FixedClock().now().getTime()).toBe(DEFAULT_EPOCH_MS);
  });

  it("reads the instant an ISO string with an offset names, whatever the host timezone", () => {
    expect(new FixedClock("2026-06-15T18:30:00+09:00").now().getTime()).toBe(
      Date.UTC(2026, 5, 15, 9, 30),
    );
    expect(new FixedClock("2026-06-15T04:00:00.500-05:30").now().getTime()).toBe(
      Date.UTC(2026, 5, 15, 9, 30, 0, 500),
    );
  });

  it("reads the epoch that applying construction, set, and advanceMs in order gives", () => {
    fc.assert(
      fc.property(
        fc.option(inputArb, { nil: undefined }),
        fc.array(stepArb, { maxLength: 8 }),
        (init, steps) => {
          const clock = init === undefined ? new FixedClock() : new FixedClock(materialize(init));
          let expected = init === undefined ? DEFAULT_EPOCH_MS : init.ms;
          const readings = [clock.now().getTime()];
          const expectedReadings = [expected];
          for (const step of steps) {
            if (step.kind === "set") {
              clock.set(materialize(step.input));
              expected = step.input.ms;
            } else {
              clock.advanceMs(step.deltaMs);
              expected += step.deltaMs;
            }
            readings.push(clock.now().getTime());
            expectedReadings.push(expected);
          }
          expect(readings).toEqual(expectedReadings);
        },
      ),
      { seed: 42, numRuns: 200 },
    );
  });

  it("keeps a sub-second advance exact", () => {
    const clock = new FixedClock();
    clock.advanceMs(1_250);
    expect(clock.now().getTime()).toBe(DEFAULT_EPOCH_MS + 1_250);
  });

  describe("never lets a Date outside the clock change its time", () => {
    const pairArb = fc.tuple(epochArb, epochArb).filter(([a, b]) => a !== b);

    it("when the Date passed to the constructor is mutated", () => {
      fc.assert(
        fc.property(pairArb, ([initMs, corruptMs]) => {
          const input = new Date(initMs);
          const clock = new FixedClock(input);
          input.setTime(corruptMs);
          expect(clock.now().getTime()).toBe(initMs);
        }),
        { seed: 42 },
      );
    });

    it("when the Date passed to set is mutated", () => {
      fc.assert(
        fc.property(pairArb, ([setMs, corruptMs]) => {
          const clock = new FixedClock();
          const next = new Date(setMs);
          clock.set(next);
          next.setTime(corruptMs);
          expect(clock.now().getTime()).toBe(setMs);
        }),
        { seed: 42 },
      );
    });

    it("when a Date returned by now is mutated", () => {
      fc.assert(
        fc.property(pairArb, ([initMs, corruptMs]) => {
          const clock = new FixedClock(new Date(initMs));
          clock.now().setTime(corruptMs);
          expect(clock.now().getTime()).toBe(initMs);
        }),
        { seed: 42 },
      );
    });
  });

  describe("throws a RangeError and keeps its time on input it cannot read exactly", () => {
    const invalidInputs: ReadonlyArray<[string, Date | string]> = [
      ["a timezone-less date-time", "2026-06-15T09:30:00"],
      ["a timezone-less date-time with milliseconds", "2026-06-15T09:30:00.250"],
      ["a date-only string", "2026-06-15"],
      ["a month out of range", "2026-13-01T00:00:00Z"],
      ["a garbage string", "garbage"],
      ["an empty string", ""],
      ["an Invalid Date", new Date(Number.NaN)],
    ];

    it.each(invalidInputs)("constructor rejects %s", (_name, input) => {
      expect(() => new FixedClock(input)).toThrow(RangeError);
    });

    it.each(invalidInputs)("set rejects %s", (_name, input) => {
      fc.assert(
        fc.property(epochArb, (initMs) => {
          const clock = new FixedClock(new Date(initMs));
          expect(() => clock.set(input)).toThrow(RangeError);
          expect(clock.now().getTime()).toBe(initMs);
        }),
        { seed: 42, numRuns: 20 },
      );
    });

    const invalidOffsets: ReadonlyArray<[string, number]> = [
      ["NaN", Number.NaN],
      ["+Infinity", Number.POSITIVE_INFINITY],
      ["-Infinity", Number.NEGATIVE_INFINITY],
      ["an offset past the Date range", 2 * 8.64e15],
      ["an offset before the Date range", -2 * 8.64e15],
    ];

    it.each(invalidOffsets)("advanceMs rejects %s", (_name, deltaMs) => {
      fc.assert(
        fc.property(epochArb, (initMs) => {
          const clock = new FixedClock(new Date(initMs));
          expect(() => clock.advanceMs(deltaMs)).toThrow(RangeError);
          expect(clock.now().getTime()).toBe(initMs);
        }),
        { seed: 42, numRuns: 20 },
      );
    });
  });
});
