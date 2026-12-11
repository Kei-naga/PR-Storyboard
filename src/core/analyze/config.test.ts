import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_CHANGED_LINES, parseStoryboardConfig } from "./config.js";

describe("parseStoryboardConfig", () => {
  it("returns default configuration for empty YAML", () => {
    expect(parseStoryboardConfig("")).toEqual({
      language: "ja",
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

  it("rejects invalid limit values, unsupported languages, and unknown keys", () => {
    expect(() => parseStoryboardConfig("limits:\n  max_changed_lines: 0\n")).toThrow();
    expect(() => parseStoryboardConfig("language: EN\n")).toThrow();
    expect(() => parseStoryboardConfig("language: fr\n")).toThrow();
    expect(() => parseStoryboardConfig("unknown_key: true\n")).toThrow();
  });
});
