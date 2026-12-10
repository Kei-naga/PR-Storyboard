import { describe, expect, it } from "vitest";
import { SystemClock } from "./clock.js";

describe("SystemClock", () => {
  it("returns the current system timestamp as a Date instance", () => {
    const clock = new SystemClock();
    const before = Date.now();
    const current = clock.now();
    const after = Date.now();

    expect(current).toBeInstanceOf(Date);
    expect(current.getTime()).toBeGreaterThanOrEqual(before);
    expect(current.getTime()).toBeLessThanOrEqual(after);
  });
});
