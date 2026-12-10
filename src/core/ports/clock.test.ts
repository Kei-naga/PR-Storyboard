import { describe, expect, it } from "vitest";
import { SystemClock } from "./clock.js";

describe("SystemClock", () => {
  it("returns the current system timestamp", () => {
    const clock = new SystemClock();
    const before = Date.now();
    const actual = clock.now().getTime();
    const after = Date.now();

    expect(actual).toBeGreaterThanOrEqual(before);
    expect(actual).toBeLessThanOrEqual(after);
  });
});
