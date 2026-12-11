import { describe, expect, it } from "vitest";
import { matchGlob } from "./glob.js";

describe("matchGlob", () => {
  it("matches basename patterns without slashes against nested paths", () => {
    expect(matchGlob("packages/web/package-lock.json", "package-lock.json")).toBe(true);
    expect(matchGlob("src/components/Button.test.tsx.snap", "*.snap")).toBe(true);
    expect(matchGlob("src/components/Button.test.tsx", "*.snap")).toBe(false);
  });

  it("matches double-star directory globs accurately", () => {
    expect(matchGlob("__generated__/schema.ts", "**/__generated__/**")).toBe(true);
    expect(matchGlob("src/api/__generated__/client.ts", "**/__generated__/**")).toBe(true);
    expect(matchGlob("src/api/generated_helper.ts", "**/__generated__/**")).toBe(false);
    expect(matchGlob("src/auth/session.ts", "src/auth/**")).toBe(true);
    expect(matchGlob("src/author.ts", "src/auth/**")).toBe(false);
  });

  it("supports single-character ? wildcard and normalizes backslashes", () => {
    expect(matchGlob("src\\a1\\file.ts", "src/a?/file.ts")).toBe(true);
    expect(matchGlob("src/a12/file.ts", "src/a?/file.ts")).toBe(false);
  });
});
