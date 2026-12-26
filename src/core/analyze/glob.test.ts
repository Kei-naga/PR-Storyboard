import { describe, expect, it } from "vitest";
import { createGlobMatcher, createLastMatch, matchGlob } from "./glob.js";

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

describe("createGlobMatcher", () => {
  const patterns = ["*.test.*", "**/tests/**", "src/a?/file.ts", "  ", "Dockerfile"];
  const paths = [
    "src/foo.test.ts",
    "src/foo.ts",
    "pkg/tests/helper.go",
    "pkg/testsuite/helper.go",
    "src\\a1\\file.ts",
    "src/a12/file.ts",
    "deploy/Dockerfile",
    "Dockerfile.prod",
    "/tests/x.ts",
  ];

  it("agrees with matching each pattern in turn", () => {
    const matches = createGlobMatcher(patterns);
    for (const filePath of paths) {
      expect(matches(filePath), filePath).toBe(
        patterns.some((pattern) => matchGlob(filePath, pattern)),
      );
    }
  });

  it("matches a trailing dir/** only inside the directory, never a file named like it", () => {
    expect(matchGlob("bin/test", "**/test/**")).toBe(false);
    expect(matchGlob("bin/test/run.sh", "**/test/**")).toBe(true);
    expect(matchGlob("src/a/b", "src/**/b")).toBe(true);
    expect(createGlobMatcher(["**/docs/**"])("scripts/docs")).toBe(false);
  });

  it("ignores case only when asked", () => {
    expect(createGlobMatcher(["*.md"])("README.MD")).toBe(false);
    expect(createGlobMatcher(["*.md"], { ignoreCase: true })("README.MD")).toBe(true);
    expect(createGlobMatcher(["**/docs/**"], { ignoreCase: true })("Docs/guide.txt")).toBe(true);
  });

  it("matches nothing for an empty or blank pattern list", () => {
    expect(createGlobMatcher([])("src/foo.ts")).toBe(false);
    expect(createGlobMatcher(["", "  "])("src/foo.ts")).toBe(false);
  });
});

describe("createLastMatch", () => {
  it("returns the last rule that matches, as the list writes it", () => {
    const lastMatch = createLastMatch(["examples/**", "!examples/auth/**", " *.min.js "]);
    expect(lastMatch("examples/a.ts")).toEqual({ pattern: "examples/**", negated: false });
    expect(lastMatch("examples/auth/a.ts")).toEqual({
      pattern: "!examples/auth/**",
      negated: true,
    });
    expect(lastMatch("examples/auth/a.min.js")).toEqual({ pattern: "*.min.js", negated: false });
    expect(lastMatch("src/a.ts")).toBeUndefined();
  });

  it("reads dir/ as everything inside the directory, also after !", () => {
    const lastMatch = createLastMatch(["examples/", "!examples/auth/"]);
    expect(lastMatch("examples/a/b.ts")?.pattern).toBe("examples/");
    expect(lastMatch("examples/auth/b.ts")?.negated).toBe(true);
    expect(lastMatch("src/examples/a.ts")).toBeUndefined();
  });
});
