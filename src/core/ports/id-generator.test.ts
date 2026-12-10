import { describe, expect, it } from "vitest";
import { RandomIdGenerator } from "./id-generator.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("RandomIdGenerator", () => {
  it("generates unique UUID strings on each call", () => {
    const generator = new RandomIdGenerator();
    const first = generator.next();
    const second = generator.next();

    expect(first).toMatch(UUID_PATTERN);
    expect(second).toMatch(UUID_PATTERN);
    expect(first).not.toBe(second);
  });
});
