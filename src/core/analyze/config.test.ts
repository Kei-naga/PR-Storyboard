import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_MAX_CHANGED_LINES, parseStoryboardConfig } from "./config.js";

describe("parseStoryboardConfig", () => {
  it("returns default configuration for empty YAML", () => {
    expect(parseStoryboardConfig("")).toEqual({
      language: "en",
      noise: { extra: [] },
      risk: { authPaths: [] },
      limits: { maxChangedLines: DEFAULT_MAX_CHANGED_LINES },
    });
  });

  it("parses noise.extra, risk.auth_paths, language, and limits.max_changed_lines", () => {
    const yaml = `
language: en
noise:
  extra:
    - "**/__generated__/**"
    - "*.pb.go"
risk:
  auth_paths:
    - "src/auth/**"
    - "src/middleware/session*"
limits:
  max_changed_lines: 5000
`;
    expect(parseStoryboardConfig(yaml)).toEqual({
      language: "en",
      noise: { extra: ["**/__generated__/**", "*.pb.go"] },
      risk: { authPaths: ["src/auth/**", "src/middleware/session*"] },
      limits: { maxChangedLines: 5000 },
    });
  });

  it("keeps risk.public_api_paths apart from unset, so an explicit empty list names no surface", () => {
    expect(
      parseStoryboardConfig('risk:\n  public_api_paths: ["src/index.ts"]\n').risk.publicApiPaths,
    ).toEqual(["src/index.ts"]);
    expect(parseStoryboardConfig("risk:\n  public_api_paths: []\n").risk.publicApiPaths).toEqual(
      [],
    );
    expect(parseStoryboardConfig("risk:\n  auth_paths: []\n").risk).not.toHaveProperty(
      "publicApiPaths",
    );
    expect(() => parseStoryboardConfig('risk:\n  public_api_paths: [""]\n')).toThrow();
  });

  it("reads risk.module_dependencies as a boolean only", () => {
    for (const value of [true, false]) {
      expect(
        parseStoryboardConfig(`risk:\n  module_dependencies: ${value}\n`).risk.moduleDependencies,
      ).toBe(value);
    }
    expect(() => parseStoryboardConfig("risk:\n  module_dependencies: [src]\n")).toThrow();
  });

  it("reads publish.allow_private_pages as a boolean only and leaves it unset by default", () => {
    for (const value of [true, false]) {
      expect(parseStoryboardConfig(`publish:\n  allow_private_pages: ${value}\n`).publish).toEqual({
        allowPrivatePages: value,
      });
    }
    expect(parseStoryboardConfig("language: en\n")).not.toHaveProperty("publish");
    expect(() => parseStoryboardConfig('publish:\n  allow_private_pages: "yes"\n')).toThrow();
    expect(() => parseStoryboardConfig("publish:\n  allow_private: true\n")).toThrow();
  });

  it("reads language, and falls back to English when the file does not name one", () => {
    expect(parseStoryboardConfig("language: ja\n").language).toBe("ja");
    expect(parseStoryboardConfig("noise:\n  extra: []\n").language).toBe("en");
  });

  it.each([
    ["language: EN\n", 'language: expected "ja" or "en"'],
    ["noise: 1\n", "noise: expected a mapping of settings"],
    ["- a\n", "expected a mapping of settings"],
    ["noise:\n  extra: gen/**\n", "noise.extra: expected a list"],
    ["noise:\n  extra: [a, 1]\n", "noise.extra.1: expected text"],
    ["risk:\n  module_dependencies: [src]\n", "risk.module_dependencies: expected true or false"],
    ["limits:\n  max_changed_lines: many\n", "limits.max_changed_lines: expected a number"],
    ["limits:\n  max_changed_lines: 1.5\n", "limits.max_changed_lines: expected a whole number"],
    ["limits:\n  max_changed_lines: 0\n", "limits.max_changed_lines: expected 1 or more"],
    ["risk:\n  auth: []\n", 'risk: unknown setting "auth"'],
    ["a: 1\nlanguage: fr\n", 'language: expected "ja" or "en"; unknown setting "a"'],
  ])("says where %j is wrong, in one line without schema terms", (yaml, problem) => {
    expect(() => parseStoryboardConfig(yaml, "other.yml")).toThrow(
      new ConfigError("other.yml", problem),
    );
  });

  it("names the file and the line of a syntax error", () => {
    expect(() => parseStoryboardConfig("noise: [\n")).toThrow(
      /^Invalid config \.behavvy\.yml: [^\n]+ at line \d+, column \d+$/,
    );
  });

  it("rejects invalid limit values, unsupported languages, and unknown keys", () => {
    expect(() => parseStoryboardConfig("limits:\n  max_changed_lines: 0\n")).toThrow();
    expect(() => parseStoryboardConfig("language: EN\n")).toThrow();
    expect(() => parseStoryboardConfig("language: fr\n")).toThrow();
    expect(() => parseStoryboardConfig("unknown_key: true\n")).toThrow();
  });
});
