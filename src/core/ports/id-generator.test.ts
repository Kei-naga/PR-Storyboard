import { describe, expect, it } from "vitest";
import { RandomIdGenerator } from "./id-generator.js";

describe("RandomIdGenerator", () => {
  it("generates distinct UUID strings", () => {
    const generator = new RandomIdGenerator();
    const first = generator.next();
    const second = generator.next();

    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(second).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(first).not.toBe(second);
  });
});
