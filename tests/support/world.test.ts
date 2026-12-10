import { describe, expect, it } from "vitest";
import { createTestWorld } from "./world.js";

describe("createTestWorld", () => {
  it("provides isolated deterministic clocks across separate worlds", () => {
    const first = createTestWorld({ now: "2026-05-01T10:00:00.000Z" });
    const second = createTestWorld({ now: "2026-05-01T10:00:00.000Z" });

    const returnedDate = first.clock.now();
    returnedDate.setUTCFullYear(1999);
    first.clock.advanceMs(60_000);

    expect(first.clock.now().toISOString()).toBe("2026-05-01T10:01:00.000Z");
    expect(second.clock.now().toISOString()).toBe("2026-05-01T10:00:00.000Z");
  });

  it("provides isolated sequential ID generators across separate worlds", () => {
    const first = createTestWorld({ idPrefix: "board" });
    const second = createTestWorld({ idPrefix: "board" });

    expect(first.idGenerator.next()).toBe("board-1");
    expect(first.idGenerator.next()).toBe("board-2");
    expect(second.idGenerator.next()).toBe("board-1");
  });
});
