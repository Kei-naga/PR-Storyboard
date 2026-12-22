import { beforeAll, describe, expect, it } from "vitest";
import {
  type ConstraintArea,
  type DeterministicRiskKind,
  DeterministicRiskKindSchema,
  type FactRiskSignal,
  type PrData,
  type PrFile,
  type RiskSeverity,
} from "../schemas/index.js";
import { analyzePr } from "./analyze-pr.js";
import { analyzePrDeep } from "./analyze-pr-deep.js";
import { type CodeParser, createTreeSitterCodeParser } from "./code-parser.js";
import { DEFAULT_STORYBOARD_CONFIG, parseStoryboardConfig } from "./config.js";
import { classifyRisk, detectSchemaDefinitionChange } from "./constraint-signals.js";

// ADR-0002 lists the specification and constraint areas; a kind about code or verification has none.
const AREA: Readonly<Partial<Record<DeterministicRiskKind, ConstraintArea>>> = {
  "public-api": "public-api",
  "db-migration": "data-structure",
  "schema-definition": "data-structure",
  "config-env": "config",
  "auth-permission": "permission",
  "dependency-new": "dependency",
  "dependency-major": "dependency",
  "ci-deploy": "ci-deploy",
  "module-dependency-new": "architecture",
};

// Hard to reverse: a migration, or a published contract that changes (raised as high).
const hardToReverse = (kind: DeterministicRiskKind, severity: RiskSeverity): boolean =>
  kind === "db-migration" ||
  ((kind === "public-api" || kind === "schema-definition") && severity === "high");

const SEVERITIES: ReadonlyArray<RiskSeverity> = ["high", "medium", "low"];

function expectClassified(risk: FactRiskSignal): void {
  const area = AREA[risk.kind];
  expect(Object.hasOwn(risk, "constraint"), risk.title).toBe(area !== undefined);
  expect(risk.constraint, risk.title).toBe(area);
  expect(risk.hardToReverse, risk.title).toBe(hardToReverse(risk.kind, risk.severity));
}

describe("classifyRisk", () => {
  const cases = DeterministicRiskKindSchema.options.flatMap((kind) =>
    SEVERITIES.map((severity) => [kind, severity] as const),
  );

  it.each(cases)("names the area and the mark of %s (%s)", (kind, severity) => {
    const draft = { kind, severity, title: `t ${kind}`, detail: "d", evidence: [{ path: "a.ts" }] };
    const risk = classifyRisk(draft);
    expectClassified(risk);
    expect(risk).toMatchObject(draft);
  });
});

const file = (path: string, deletions: number): PrFile => ({
  path,
  status: "modified",
  additions: 1,
  deletions,
});

describe("detectSchemaDefinitionChange", () => {
  const definitions = [
    "api/openapi.yaml",
    "api/openapi.yml",
    "api/openapi.json",
    "api/swagger.yaml",
    "api/swagger.yml",
    "api/swagger.json",
    "openapi.yaml",
    "proto/m.proto",
    "graph/m.graphql",
    "graph/m.gql",
    "events/m.avsc",
    "schemas/m.schema.json",
    "src/api/nested/openapi.json",
  ];

  it.each(definitions)("raises %s once, high when it loses a line and medium otherwise", (path) => {
    expect(detectSchemaDefinitionChange(file(path, 1))).toEqual({
      kind: "schema-definition",
      severity: "high",
      title: `Schema definition changed: ${path}`,
      evidence: [{ path }],
    });
    expect(detectSchemaDefinitionChange(file(path, 0))?.severity).toBe("medium");
  });

  const ignored = [
    // tests and docs
    "tests/api/openapi.yaml",
    "src/__tests__/m.proto",
    "e2e/m.graphql",
    "src/m.test.schema.json",
    "docs/api/openapi.yaml",
    "docs/m.proto",
    "guide/docs/m.avsc",
    // look-alikes
    "api/openapi.yaml.bak",
    "api/myopenapi.yaml",
    "api/schema.json",
    "notes/m.proto.txt",
    "api/openapi.toml",
    "graph/m.graphql.map",
    "api/OpenAPI.yaml",
    "proto/m.PROTO",
  ];

  it.each(ignored)("does not raise %s", (path) => {
    expect(detectSchemaDefinitionChange(file(path, 1))).toBeUndefined();
  });
});

// The signals analyzePr and analyzePrDeep return carry the area and mark, whichever detector raised them.
interface Change {
  path: string;
  status?: "modified" | "added";
  removed?: Array<string>;
  added?: Array<string>;
}

function prOf(changes: ReadonlyArray<Change>): PrData {
  return {
    schemaVersion: 2,
    repo: "example/app",
    number: 47,
    title: "Change constraints",
    body: "",
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Change constraints" }],
    files: changes.map(({ path, status = "modified", removed = [], added = [] }) => ({
      path,
      status,
      additions: added.length,
      deletions: removed.length,
      patch: [
        `@@ -1,${removed.length} +1,${added.length} @@`,
        ...removed.map((line) => `-${line}`),
        ...added.map((line) => `+${line}`),
      ].join("\n"),
    })),
  };
}

function kindsOf(risks: ReadonlyArray<FactRiskSignal>): Array<string> {
  return [...new Set(risks.map((risk) => risk.kind))].sort();
}

describe("analyzePr", () => {
  it("marks every signal with its area and whether it is hard to reverse", () => {
    const { risks } = analyzePr(
      prOf([
        { path: "db/migrations/m0.sql", added: ["ALTER TABLE a ADD b int;"] },
        { path: ".env.example", removed: ["PORT=1"], added: ["PORT=2"] },
        { path: ".github/workflows/ci.yml", removed: ["on: push"], added: ["on: pull_request"] },
        { path: "src/auth/session.ts", removed: ["const ttl = 1;"], added: ["const ttl = 2;"] },
        {
          path: "package.json",
          removed: ['    "zod": "^3.0.0",'],
          added: ['    "zod": "^4.0.0",', '    "left-pad": "^1.0.0",'],
        },
        { path: "api/openapi.yaml", removed: ["  name: string"], added: ["  email: string"] },
        { path: "proto/m.proto", added: ["  string email = 2;"] },
        { path: "src/m0.test.ts", added: ["it.skip('b', run);"] },
        { path: "src/keys.ts", added: ['const key = "AKIAABCDEFGHIJKLMNOP";'] },
      ]),
    );

    expect(kindsOf(risks)).toEqual(
      expect.arrayContaining([
        "auth-permission",
        "ci-deploy",
        "config-env",
        "db-migration",
        "dependency-major",
        "dependency-new",
        "schema-definition",
        "secret-suspect",
        "test-disabled",
      ]),
    );
    expect(
      risks.filter((risk) => risk.kind === "schema-definition").map((r) => r.severity),
    ).toEqual(["high", "medium"]);
    for (const risk of risks) expectClassified(risk);
    const hard = risks.filter((risk) => risk.hardToReverse).map((risk) => risk.title);
    expect(hard.sort()).toEqual(
      risks
        .filter((r) => r.kind === "db-migration" || r.title.endsWith("api/openapi.yaml"))
        .map((r) => r.title)
        .sort(),
    );
  });
});

describe("analyzePrDeep", () => {
  let parser: CodeParser;
  beforeAll(async () => {
    parser = await createTreeSitterCodeParser();
  });

  const changes: ReadonlyArray<{
    name: string;
    base: ReadonlyArray<string>;
    head: ReadonlyArray<string>;
  }> = [
    {
      name: "only grows",
      base: ["export const keep = 1;"],
      head: ["export const keep = 1;", "export function made(x: string) {}"],
    },
    {
      name: "loses an export",
      base: ["export const keep = 1;", "export function gone(x: string) {}"],
      head: ["export const keep = 1;"],
    },
    {
      name: "changes an export",
      base: ["export function f(x: string) {}"],
      head: ["export function f(x: number) {}"],
    },
  ];
  // How an export changed never decides; only whether the file is a declared public API path does.
  const contracts = changes.flatMap((change) => [
    { ...change, surface: "src/lib/**", kind: "public-api", hard: true },
    { ...change, surface: "src/other/**", kind: "export-change", hard: false },
  ]);

  it.each(contracts)(
    "raises $kind (hard to reverse: $hard) when public API paths are $surface and the file $name",
    async ({ base, head, surface, kind, hard }) => {
      const path = "src/lib/m0.ts";
      const removed = base.filter((line) => !head.includes(line));
      const added = head.filter((line) => !base.includes(line));
      const pr = prOf([{ path, removed, added }]);
      const { risks } = await analyzePrDeep(pr, {
        parser,
        config: {
          ...DEFAULT_STORYBOARD_CONFIG,
          risk: { authPaths: [], publicApiPaths: [surface] },
        },
        repoSnapshot: {
          repoFiles: [{ path, content: head.join("\n") }],
          changedFilePairs: [
            {
              path,
              status: "modified",
              baseContent: base.join("\n"),
              headContent: head.join("\n"),
            },
          ],
          baseFiles: [{ path, content: base.join("\n") }],
        },
      });
      const exportRisks = risks.filter(
        (risk) => risk.kind === "public-api" || risk.kind === "export-change",
      );
      expect(exportRisks.map((risk) => risk.kind)).toEqual([kind]);
      for (const risk of risks) expectClassified(risk);
      expect(exportRisks.every((risk) => risk.hardToReverse === hard)).toBe(true);
    },
  );

  it("marks a new module dependency as an architecture change", async () => {
    const path = "src/use0/main.ts";
    const line = `import { shared } from "../shared/base";`;
    const pr = prOf([{ path, status: "added", added: [line] }]);
    const { risks } = await analyzePrDeep(pr, {
      parser,
      config: parseStoryboardConfig("risk:\n  module_dependencies: true\n"),
      repoSnapshot: {
        repoFiles: [
          { path: "src/shared/base.ts", content: "export const shared = 1;" },
          { path, content: line },
        ],
        changedFilePairs: [{ path, status: "added", headContent: line }],
        baseFiles: [{ path: "src/shared/base.ts", content: "export const shared = 1;" }],
      },
    });
    expect(risks.some((risk) => risk.kind === "module-dependency-new")).toBe(true);
    for (const risk of risks) expectClassified(risk);
  });
});
