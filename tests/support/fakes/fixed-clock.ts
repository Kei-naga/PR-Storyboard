import type { Clock } from "../../../src/core/ports/clock.js";

export class FixedClock implements Clock {
  private current: Date;

  constructor(initial: Date | string = "2026-01-01T00:00:00.000Z") {
    this.current = new Date(initial);
  }

  now(): Date {
    // Return a copy instead of this.current so callers mutating the Date cannot alter clock state.
    return new Date(this.current.getTime());
  }

  set(next: Date | string): void {
    this.current = new Date(next);
  }

  advanceMs(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}
