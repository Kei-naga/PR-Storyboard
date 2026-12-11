import { describe, expect, it } from "vitest";
import { createTestWorld } from "../../support/world.js";

describe("Deterministic test harness execution", () => {
  it("produces reproducible timestamps and identifiers within a run", () => {
    const world = createTestWorld({
      initialTime: "2026-06-15T09:30:00.000Z",
      idPrefix: "board",
    });

    const firstTimestamp = world.clock.now().toISOString();
    const firstId = world.idGenerator.next();

    world.clock.advanceMs(5_000);

    const secondTimestamp = world.clock.now().toISOString();
    const secondId = world.idGenerator.next();

    expect(firstTimestamp).toBe("2026-06-15T09:30:00.000Z");
    expect(secondTimestamp).toBe("2026-06-15T09:30:05.000Z");
    expect(firstId).toBe("board-1");
    expect(secondId).toBe("board-2");
  });

  it("does not leak clock or identifier state across independent test worlds", () => {
    const polluted = createTestWorld({
      initialTime: "2026-06-15T09:30:00.000Z",
      idPrefix: "board",
    });
    polluted.clock.advanceMs(120_000);
    polluted.idGenerator.next();
    polluted.idGenerator.next();

    const fresh = createTestWorld({
      initialTime: "2026-06-15T09:30:00.000Z",
      idPrefix: "board",
    });

    expect(fresh.clock.now().toISOString()).toBe("2026-06-15T09:30:00.000Z");
    expect(fresh.idGenerator.next()).toBe("board-1");
  });
});
