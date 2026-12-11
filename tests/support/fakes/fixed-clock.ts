import type { Clock } from "../../../src/core/ports/clock.js";

const EXPLICIT_TZ_ISO_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;

function parseFixedTimestamp(input: Date | string): Date {
  if (typeof input === "string" && !EXPLICIT_TZ_ISO_PATTERN.test(input)) {
    throw new RangeError(
      `FixedClock string timestamp must include an explicit timezone (Z or ±HH:MM): ${input}`,
    );
  }
  const parsed = new Date(input);
  if (!Number.isFinite(parsed.getTime())) {
    throw new RangeError(`FixedClock received an invalid timestamp: ${input}`);
  }
  return parsed;
}

export class FixedClock implements Clock {
  private current: Date;

  constructor(initial: Date | string = "2026-01-01T00:00:00.000Z") {
    this.current = parseFixedTimestamp(initial);
  }

  now(): Date {
    // Return a copy instead of this.current so callers mutating the Date cannot alter clock state.
    return new Date(this.current.getTime());
  }

  set(next: Date | string): void {
    this.current = parseFixedTimestamp(next);
  }

  advanceMs(milliseconds: number): void {
    const next = new Date(this.current.getTime() + milliseconds);
    if (!Number.isFinite(next.getTime())) {
      throw new RangeError(`FixedClock.advanceMs produced an invalid timestamp: ${milliseconds}`);
    }
    this.current = next;
  }
}
