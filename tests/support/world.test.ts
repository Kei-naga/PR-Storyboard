import { describe, expect, it } from "vitest";
import { createTestWorld } from "./world.js";

describe("createTestWorld", () => {
  it("isolates clock and ID generator state across worlds", () => {
    const first = createTestWorld({ initialTime: "2026-01-01T00:00:00.000Z", idPrefix: "run" });
    first.clock.advanceMs(60_000);
    expect(first.clock.now().toISOString()).toBe("2026-01-01T00:01:00.000Z");
    expect(first.idGenerator.next()).toBe("run-1");

    const second = createTestWorld({ initialTime: "2026-01-01T00:00:00.000Z", idPrefix: "run" });
    expect(second.clock.now().toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(second.idGenerator.next()).toBe("run-1");
  });

  it("returns defensive copies from FixedClock.now()", () => {
    const world = createTestWorld({ initialTime: "2026-05-01T12:00:00.000Z" });
    const snapshot = world.clock.now();
    snapshot.setUTCFullYear(1999);

    expect(world.clock.now().toISOString()).toBe("2026-05-01T12:00:00.000Z");
  });
});
