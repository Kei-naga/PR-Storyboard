import { describe, expect, it } from "vitest";
import { analyzePr, FactsSchema, parseStoryboardConfig } from "../../../src/core/index.js";
import { buildPr } from "../../support/builders/index.js";

describe("analyzePr acceptance flow", () => {
  it("produces schema-valid Facts with noise exclusions, diff ranges, and deterministic risks", () => {
    const config = parseStoryboardConfig(`
language: ja
noise:
  extra:
    - "generated_client/**"
risk:
  auth_paths:
    - "src/middleware/session*"
limits:
  max_changed_lines: 1000
`);

    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(77)
      .withTitle("Switch session middleware and add DB migration")
      .withFiles([
        {
          path: "src/middleware/session-check.ts",
          status: "modified",
          additions: 20,
          deletions: 4,
          patch: "@@ -10,4 +10,20 @@\n+const secretFlag = process.env.SESSION_STRICT;\n",
        },
        {
          path: "db/migrations/004_sessions.sql",
          status: "added",
          additions: 15,
          deletions: 0,
          patch: "@@ -0,0 +1,15 @@\n+CREATE TABLE sessions (id TEXT);\n",
        },
        {
          path: "package-lock.json",
          status: "modified",
          additions: 400,
          deletions: 200,
        },
        {
          path: "generated_client/api.ts",
          status: "modified",
          additions: 80,
          deletions: 10,
        },
      ])
      .build();

    const facts = FactsSchema.parse(analyzePr(pr, { config }));

    expect(facts.stats).toEqual({
      totalFiles: 4,
      includedFiles: 2,
      excludedFiles: 2,
      totalAdditions: 515,
      totalDeletions: 214,
      truncated: false,
    });

    const byPath = new Map(facts.files.map((file) => [file.path, file]));
    expect(byPath.get("package-lock.json")?.classification).toBe("noise");
    expect(byPath.get("package-lock.json")?.exclusionReason).toBe("lockfile");
    expect(byPath.get("generated_client/api.ts")?.classification).toBe("noise");
    expect(byPath.get("generated_client/api.ts")?.exclusionReason).toBe("config:noise.extra");
    expect(byPath.get("src/middleware/session-check.ts")?.changedLineRanges).toEqual([
      { start: 10, end: 29 },
    ]);

    const riskKinds = facts.risks.map((risk) => risk.kind);
    expect(riskKinds).toEqual(
      expect.arrayContaining(["auth-permission", "config-env", "db-migration"]),
    );
  });
});
