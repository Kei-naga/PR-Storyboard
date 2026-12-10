import { describe, expect, it } from "vitest";
import { resolveCucumberTagConfig } from "./cucumber-tags.js";

describe("resolveCucumberTagConfig", () => {
  it("excludes @wip, @e2e, and @ignore in default acceptance mode", () => {
    expect(resolveCucumberTagConfig(undefined)).toEqual({
      includeTags: [],
      excludeTags: ["wip", "e2e", "ignore"],
    });
  });

  it("includes only @wip while excluding @e2e and @ignore in wip mode", () => {
    expect(resolveCucumberTagConfig("wip")).toEqual({
      includeTags: ["wip"],
      excludeTags: ["e2e", "ignore"],
    });
  });

  it("includes only @e2e while excluding @wip and @ignore in e2e mode", () => {
    expect(resolveCucumberTagConfig("e2e")).toEqual({
      includeTags: ["e2e"],
      excludeTags: ["wip", "ignore"],
    });
  });
});
