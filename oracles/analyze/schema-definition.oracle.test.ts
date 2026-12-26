/**
 * This oracle owns the promise that a changed interface definition raises one schema-definition
 * signal, checked on the `facts.risks` that `analyzePr(pr)` returns. It owns
 * `src/core/analyze/analyze-pr.ts#detectFileRisks`, which places the signal among the file's risks.
 *
 * ```ts
 * analyzePr(pr("api0/openapi.yaml", "+  email: string")) // → schema-definition (medium)
 * analyzePr(pr("api0/openapi.yaml", "-  name: string")) // → schema-definition (high)
 * analyzePr(pr("tests/api0/openapi.yaml", "-  name: string")) // → no schema-definition
 * analyzePr(pr("api0/openapi.yaml.bak", "-  name: string")) // → no schema-definition
 * ```
 *
 * Why does `api0/schema.json` raise nothing while `schemas/m0.schema.json` does? The approved
 * patterns name whole file names (`openapi.yaml`) or suffixes (`.schema.json`), so a file named
 * after the format alone, a backup, or a name that only contains `openapi` is not a definition.
 *
 * Two parts decide the signal. The definition is a file whose name is `openapi` or `swagger` with a
 * YAML or JSON extension, or ends in `.proto`, `.graphql`, `.gql`, `.avsc`, or `.schema.json`,
 * unless the file is a test or a doc. A file is a doc by its extension, and no definition has a
 * doc's extension, so a definition under `docs/` counts like any other (issue #168). The loss is a line the diff removes: a deleted definition
 * loses every line, an added one loses none.
 *
 * For every changed file that is neither a test nor a doc and whose path is an interface
 * definition, schema-definition fires once, high when the file loses a line and medium otherwise
 * (docs/adr/0002-board-checks-behavior-against-purpose.md; issue #47; Decision by Kei-naga (GitHub
 * Kei-naga), 2026-12-18). A break shows up as a removed field the board does not set apart, or as
 * a test fixture shown as a change of specification.
 *
 * The model reads each history's construction: each file's role, its path shape, its status, and
 * whether its lines include a removed field. It predicts the schema-definition signals in UTF-16
 * path order. The driver renders a unified diff for each file, runs `analyzePr`, and records the
 * schema-definition signals with their severity, path, and evidence. Files of other roles share
 * each PR, so a signal raised for the wrong file shows. The area and the hard-to-reverse mark of
 * each signal, and the pattern table itself, are checked by `src/core/analyze/constraint-signals.test.ts`.
 *
 * Limits: file names are matched case-sensitively, as the other path rules are; no file is noise
 * or renamed; each file holds a few fixed lines; up to 5 files.
 */
import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { analyzePr } from "../../src/core/analyze/index.js";
import type { PrData } from "../../src/core/schemas/index.js";

const DECISION =
  "docs/adr/0002-board-checks-behavior-against-purpose.md; issue #47; Decision by Kei-naga (GitHub Kei-naga), 2026-12-18";
const AUTHORITY_SCHEMA = `${DECISION}: interface definition files (*.proto, *.graphql, *.gql, *.avsc, *.schema.json, openapi and swagger in YAML or JSON) are a data-structure change, detected by path; schemas written as values in code, such as Zod, are not detected; issue #168; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an extension (.md, .mdx, .rst, .adoc) alone makes a file a doc, so a docs/ directory decides no role`;
const LIMITS =
  "File names matched case-sensitively; no definition has a doc's extension, so none here is a doc; no noise or renamed files; a few fixed lines per role, so a public-api loss comes only from `export function` declarations; which signals other than schema-definition fire is owned by the other analyze oracles; no ignore or tests list is configured, whose effect is owned by file-handling.oracle.test.ts; up to 5 files.";

const MAX_FILES = 5;

// ---------------------------------------------------------------------------------------------
// The grammar: files by role, each with a path shape, a status, and a variant of its lines.
// ---------------------------------------------------------------------------------------------

type Role = "idl" | "idl-test" | "idl-lookalike" | "config" | "code";
type Status = "modified" | "added" | "deleted";

interface FilePlan {
  role: Role;
  shape: number;
  status: Status;
  variant: number;
}

interface Plan {
  files: Array<FilePlan>;
}

const ROLES: ReadonlyArray<Role> = ["idl", "idl-test", "idl-lookalike", "config", "code"];

// Path shapes by role; the index keeps paths distinct. Each IDL shape names one approved pattern,
// at the top, nested, or under `docs/` or `e2e/`.
const IDL_SHAPES: ReadonlyArray<(i: number) => string> = [
  (i) => `api${i}/openapi.yaml`,
  (i) => `api${i}/openapi.yml`,
  (i) => `api${i}/openapi.json`,
  (i) => `api${i}/swagger.yaml`,
  (i) => `api${i}/swagger.yml`,
  (i) => `api${i}/swagger.json`,
  (i) => `proto/m${i}.proto`,
  (i) => `graph/m${i}.graphql`,
  (i) => `graph/m${i}.gql`,
  (i) => `events/m${i}.avsc`,
  (i) => `schemas/m${i}.schema.json`,
  (i) => `src/api${i}/nested/openapi.json`,
  (i) => `docs/api${i}/openapi.yaml`,
  (i) => `docs/m${i}.proto`,
  (i) => `guide/docs/m${i}.avsc`,
  (i) => `e2e/m${i}.graphql`,
];
const SHAPES: Record<Role, ReadonlyArray<(i: number) => string>> = {
  idl: IDL_SHAPES,
  "idl-test": [
    (i) => `tests/api${i}/openapi.yaml`,
    (i) => `src/__tests__/m${i}.proto`,
    (i) => `src/test/m${i}.graphql`,
    (i) => `src/m${i}.test.schema.json`,
  ],
  "idl-lookalike": [
    (i) => `api${i}/openapi.yaml.bak`,
    (i) => `api${i}/myopenapi.yaml`,
    (i) => `api${i}/schema.json`,
    (i) => `notes/m${i}.proto.txt`,
    (i) => `api${i}/openapi.toml`,
    (i) => `graph/m${i}.graphql.map`,
  ],
  config: [(i) => `config/app${i}.yml`],
  code: [(i) => `src/lib/m${i}.ts`],
};
const MAX_SHAPE = Math.max(...Object.values(SHAPES).map((list) => list.length)) - 1;

const fileArb: fc.Arbitrary<FilePlan> = fc.record({
  role: fc.constantFrom<Role>(...ROLES),
  shape: fc.nat({ max: MAX_SHAPE }),
  status: fc.constantFrom<Status>("modified", "added", "deleted"),
  variant: fc.nat({ max: 3 }),
});

const planArb: fc.Arbitrary<Plan> = fc.record({
  files: fc.array(fileArb, { maxLength: MAX_FILES }),
});

function pathOf(file: FilePlan, index: number): string {
  const shapes = SHAPES[file.role];
  return (shapes[file.shape % shapes.length] as (i: number) => string)(index);
}

// ---------------------------------------------------------------------------------------------
// The lines: what each file keeps, loses, and gains.
// ---------------------------------------------------------------------------------------------

interface Lines {
  kept: Array<string>;
  lost: Array<string>;
  gained: Array<string>;
}

function linesOf(file: FilePlan): Lines {
  switch (file.role) {
    case "idl":
    case "idl-test":
    case "idl-lookalike":
      // Odd variants remove a field; every variant adds one.
      return {
        kept: ["openapi: 3.0.0"],
        lost: file.variant % 2 === 1 ? ["  name: string"] : [],
        gained: ["  email: string"],
      };
    case "config":
      return { kept: [], lost: ["port: 1"], gained: ["port: 2"] };
    case "code":
      return { kept: ["export const keep = 1;"], lost: [], gained: ["export const made = 2;"] };
  }
}

// The status decides which side exists: an added file has no base, a deleted one no head.
function sidesOf(file: FilePlan): { base: Array<string>; head: Array<string> } {
  const { kept, lost, gained } = linesOf(file);
  return {
    base: file.status === "added" ? [] : [...kept, ...lost],
    head: file.status === "deleted" ? [] : [...kept, ...gained],
  };
}

function toPr(plan: Plan): PrData {
  return {
    schemaVersion: 3,
    repo: "example/pr-storyboard",
    pullRequest: {
      number: 47,
      title: "Change interface definitions",
      body: "",
    },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Change interface definitions" }],
    files: plan.files.map((file, index) => {
      const { kept, lost, gained } = linesOf(file);
      const { base, head } = sidesOf(file);
      const body =
        file.status === "added"
          ? head.map((line) => `+${line}`)
          : file.status === "deleted"
            ? base.map((line) => `-${line}`)
            : [
                ...kept.map((line) => ` ${line}`),
                ...lost.map((line) => `-${line}`),
                ...gained.map((line) => `+${line}`),
              ];
      const hunk = `@@ -${base.length === 0 ? 0 : 1},${base.length} +${head.length === 0 ? 0 : 1},${head.length} @@`;
      return {
        path: pathOf(file, index),
        status: file.status,
        additions: body.filter((line) => line.startsWith("+")).length,
        deletions: body.filter((line) => line.startsWith("-")).length,
        patch: [hunk, ...body].join("\n"),
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// The model: the schema-definition signals, from the construction alone.
// ---------------------------------------------------------------------------------------------

interface SchemaSignal {
  severity: string;
  path: string;
  evidence: Array<string>;
}

const compareUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function model(plan: Plan): Array<SchemaSignal> {
  return plan.files
    .flatMap((file, index) => {
      // Rule: an interface definition that is neither a test nor a doc raises schema-definition.
      if (file.role !== "idl") return [];
      const path = pathOf(file, index);
      const { base } = sidesOf(file);
      const { lost } = linesOf(file);
      // A deleted file loses every line it had; a modified file loses its removed lines.
      const lineLost =
        file.status === "deleted" ? base.length > 0 : file.status === "modified" && lost.length > 0;
      return [
        {
          severity: lineLost ? "high" : "medium",
          path,
          evidence: [path],
        },
      ];
    })
    .sort((a, b) => compareUtf16(a.path, b.path));
}

// ---------------------------------------------------------------------------------------------
// The driver and the check.
// ---------------------------------------------------------------------------------------------

function drive(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  try {
    observe(
      "schema",
      analyzePr(toPr(plan))
        .risks.filter((risk) => risk.kind === "schema-definition")
        .map(({ kind: _kind, constraint: _area, hardToReverse: _hard, evidence, ...values }) => ({
          ...values,
          evidence: evidence.map((ref) => ref.path),
        })),
    );
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

const LAW = "schema-definition-files";

function check(observations: ReadonlyArray<Observation>, expected: Array<SchemaSignal>) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, LAW, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const found = observations.find((obs) => obs.checkpoint === "schema");
  if (found === undefined) {
    return violation("schema", "driver recorded no schema observation", LAW, {
      actual: undefined,
      expected: "a schema observation",
    });
  }
  return (
    differs(
      "schema",
      LAW,
      found.value,
      expected,
      "schema-definition signals differed from the model",
    ) ?? pass
  );
}

// ---------------------------------------------------------------------------------------------
// Constructions: one history per state, each a plan the arbitrary can generate.
// ---------------------------------------------------------------------------------------------

const file = (role: Role, status: Status = "modified", variant = 0, shape = 0): FilePlan => ({
  role,
  shape,
  status,
  variant,
});

interface Construction {
  state: string;
  plan: Plan;
  holds: (plan: Plan) => boolean;
}

const has =
  (role: Role, test: (f: FilePlan) => boolean = () => true) =>
  (plan: Plan) =>
    plan.files.some((f) => f.role === role && test(f));

const SCHEMA_CASES: ReadonlyArray<Construction> = [
  ...IDL_SHAPES.map((_, shape) => ({
    state: `interface definition shape ${shape} fires`,
    plan: { files: [file("idl", "modified", 0, shape)] },
    holds: has("idl", (f) => f.shape % IDL_SHAPES.length === shape),
  })),
  {
    state: "lost line fires high",
    plan: { files: [file("idl", "modified", 1)] },
    holds: has("idl", (f) => f.status === "modified" && f.variant % 2 === 1),
  },
  {
    state: "deleted definition fires high",
    plan: { files: [file("idl", "deleted", 0, 6)] },
    holds: has("idl", (f) => f.status === "deleted"),
  },
  {
    state: "added definition fires medium",
    plan: { files: [file("idl", "added", 1, 7)] },
    holds: has("idl", (f) => f.status === "added"),
  },
  ...SHAPES["idl-test"].map((_, shape) => ({
    state: `test definition shape ${shape} silent`,
    plan: { files: [file("idl-test", "modified", 1, shape)] },
    holds: has("idl-test", (f) => f.shape % SHAPES["idl-test"].length === shape),
  })),
  ...SHAPES["idl-lookalike"].map((_, shape) => ({
    state: `look-alike shape ${shape} silent`,
    plan: { files: [file("idl-lookalike", "modified", 1, shape)] },
    holds: has("idl-lookalike", (f) => f.shape % SHAPES["idl-lookalike"].length === shape),
  })),
  {
    state: "two definitions fire once each",
    plan: { files: [file("idl", "modified", 0, 0), file("idl", "modified", 1, 6)] },
    holds: (plan) => plan.files.filter((f) => f.role === "idl").length >= 2,
  },
  {
    state: "definition among other files",
    plan: { files: [file("config"), file("idl", "modified", 1, 10), file("code")] },
    holds: (plan) => has("idl")(plan) && plan.files.some((f) => f.role !== "idl"),
  },
];

oracleProperty({
  id: LAW,
  owns: ["src/core/analyze/analyze-pr.ts#detectFileRisks"],
  law: {
    statement:
      "For every changed file that is neither a test nor a doc and whose path is an interface definition (*.proto, *.graphql, *.gql, *.avsc, *.schema.json, openapi.{yaml,yml,json}, swagger.{yaml,yml,json}), schema-definition fires once: high when the file loses a line, medium otherwise.",
    authority: AUTHORITY_SCHEMA,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 50,
    fixedSeeds: [47],
    states: SCHEMA_CASES.map((c) => c.state),
    constructed: SCHEMA_CASES.map(({ state, plan }) => ({
      name: state,
      enters: [state],
      build: (_base: Plan): Plan => plan,
    })),
  },
  model,
  reached: (plan) => SCHEMA_CASES.filter((c) => c.holds(plan)).map((c) => c.state),
  driver: drive,
  check: (_plan, observations, expected) => check(observations, expected),
  calibrations: [
    {
      name: "rejects an additive change reported as high",
      law: LAW,
      history: { constructed: "interface definition shape 0 fires" },
      driver: (plan, observe) => {
        const path = pathOf(plan.files[0] as FilePlan, 0);
        observe("schema", [{ severity: "high", path, evidence: [path] }]);
      },
    },
    {
      name: "rejects a signal for a test fixture",
      law: LAW,
      history: { constructed: "test definition shape 0 silent" },
      driver: (plan, observe) => {
        const path = pathOf(plan.files[0] as FilePlan, 0);
        observe("schema", [{ severity: "high", path, evidence: [path] }]);
      },
    },
  ],
});
