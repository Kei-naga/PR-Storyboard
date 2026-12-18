/**
 * This oracle owns the promise that `Facts.risks` sets a change of specification or constraint
 * apart from a change of code, and marks the changes that are hard to take back, checked on the
 * signals that `analyzePr(pr)` and `analyzePrDeep(pr, options)` return. It owns
 * `src/core/analyze/constraint-signals.ts`, and `detectFileRisks`, which raises schema-definition.
 *
 * ```ts
 * analyzePr(pr("db/migrations/m0.sql")) // → db-migration, constraint "data-structure", hardToReverse
 * analyzePr(pr("config/app0.yml")) // → config-env, constraint "config", not hardToReverse
 * analyzePr(pr("src/m0.test.ts", "+it.skip('b', run);")) // → test-disabled, no constraint
 * analyzePrDeep(pr("src/lib/m0.ts", "-export function f0(x: string) {}"))
 * // → public-api, constraint "public-api", hardToReverse: an export is gone
 * analyzePr(pr("api0/openapi.yaml", "+  email: string")) // → schema-definition (medium)
 * analyzePr(pr("api0/openapi.yaml", "-  name: string")) // → schema-definition (high), hardToReverse
 * ```
 *
 * Why is a new export in `src/lib/m0.ts` easy to take back, while rewriting `f0(x: string)` to
 * `f0(x: number)` is not, although both raise public-api? A contract that only grows breaks no
 * caller, so reverting it is free. A contract that loses or changes a part breaks its callers when
 * it ships and again when it is reverted, and a migration changes data that a revert does not
 * restore. So the mark follows what the file lost, never the kind alone.
 *
 * Three parts decide each signal. The area is fixed by the kind: ADR-0002 lists the specification
 * and constraint areas (public API, data structure, configuration, permission, dependency,
 * CI/deploy, architecture boundaries), and every kind that is about code or verification has
 * none. The loss is read from the file: an export removed or rewritten, or a line removed from an
 * interface definition. The interface definitions are the files named `openapi`/`swagger` with a
 * YAML or JSON extension and the files ending in `.proto`, `.graphql`, `.gql`, `.avsc`, or
 * `.schema.json`, unless the file is a test or a doc.
 *
 * For every risk signal in `facts.risks`, `constraint` names its area by kind and is absent for
 * the other kinds. For every risk signal, `hardToReverse` is true iff it is db-migration, a
 * public-api signal whose file removes or changes an existing export, or a schema-definition
 * signal whose file loses a line. For every changed interface definition that is neither a test
 * nor a doc, schema-definition fires once, high when the file loses a line and medium otherwise.
 * All rest on docs/adr/0002-board-checks-behavior-against-purpose.md and the decision in each
 * law's authority. A break shows up as a migration or a removed field that the board does not
 * set apart, or as a test change shown as a change of specification.
 *
 * The model reads each history's construction: each file's role, its path shape, its status, and
 * the lines it keeps, loses, and gains, where each code line is an export with a known name and
 * parameter type. It never reads production's severity to decide a loss. The driver renders a
 * unified diff for each file and runs `analyzePr`, `analyzePrDeep` from the patches alone, and
 * `analyzePrDeep` over a full snapshot of the head, and records every signal of each run with its
 * area, whether the key is present, and its mark.
 *
 * Limits: file names are matched case-sensitively, as the other path rules are; no file is noise
 * or renamed; each file holds a few fixed lines per role, so a public-api loss comes only from
 * `export function` declarations; which signals other than schema-definition fire is owned by the
 * other analyze oracles, so the first two laws judge each signal that fires.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  analyzePr,
  analyzePrDeep,
  type CodeParser,
  createTreeSitterCodeParser,
} from "../../src/core/analyze/index.js";
import type { FactRiskSignal, PrData } from "../../src/core/schemas/index.js";

const DECISION =
  "docs/adr/0002-board-checks-behavior-against-purpose.md; issue #47; Decision by Kei-naga (GitHub Kei-naga), 2026-12-18";
const AUTHORITY_AREA = `${DECISION}: a risk signal names the specification or constraint area that ADR-0002 lists (public API, data structure, configuration, permission, dependency, CI/deploy, architecture boundary) by its kind, and a signal about code or verification names none`;
const AUTHORITY_HARD = `${DECISION}: hard to reverse means a migration or a public contract that loses or changes a part (ADR-0002: migrations and public contracts are emphasized); additions, permissions and CI are not`;
const AUTHORITY_SCHEMA = `${DECISION}: interface definition files (*.proto, *.graphql, *.gql, *.avsc, *.schema.json, openapi and swagger in YAML or JSON) are a data-structure change, detected by path; schemas written as values in code, such as Zod, are not detected`;
const LIMITS =
  "File names matched case-sensitively; no noise or renamed files; a few fixed lines per role, so a public-api loss comes only from `export function` declarations; which signals other than schema-definition fire is owned by the other analyze oracles; up to 5 files.";

const MAX_FILES = 5;

// The approved areas, by kind. A kind that is absent has no area.
const AREA_BY_KIND: Readonly<Record<string, string>> = {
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

// ---------------------------------------------------------------------------------------------
// The grammar: files by role, each with a path shape, a status, and a variant of its lines.
// ---------------------------------------------------------------------------------------------

type Role =
  | "idl"
  | "idl-test"
  | "idl-doc"
  | "idl-lookalike"
  | "migration"
  | "config"
  | "ci"
  | "auth"
  | "manifest"
  | "code"
  | "test"
  | "secret"
  | "bulk"
  | "snapshot"
  | "importer";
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

const ROLES: ReadonlyArray<Role> = [
  "idl",
  "idl-test",
  "idl-doc",
  "idl-lookalike",
  "migration",
  "config",
  "ci",
  "auth",
  "manifest",
  "code",
  "test",
  "secret",
  "bulk",
  "snapshot",
  "importer",
];

// Path shapes by role; the index keeps paths distinct. Each IDL shape names one approved pattern.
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
];
const SHAPES: Record<Role, ReadonlyArray<(i: number) => string>> = {
  idl: IDL_SHAPES,
  "idl-test": [
    (i) => `tests/api${i}/openapi.yaml`,
    (i) => `src/__tests__/m${i}.proto`,
    (i) => `e2e/m${i}.graphql`,
    (i) => `src/m${i}.test.schema.json`,
  ],
  "idl-doc": [
    (i) => `docs/api${i}/openapi.yaml`,
    (i) => `docs/m${i}.proto`,
    (i) => `guide/docs/m${i}.avsc`,
  ],
  "idl-lookalike": [
    (i) => `api${i}/openapi.yaml.bak`,
    (i) => `api${i}/myopenapi.yaml`,
    (i) => `api${i}/schema.json`,
    (i) => `notes/m${i}.proto.txt`,
    (i) => `api${i}/openapi.toml`,
    (i) => `graph/m${i}.graphql.map`,
  ],
  migration: [
    (i) => `db/migrations/m${i}.sql`,
    (i) => `prisma${i}/schema.prisma`,
    (i) => `sql/m${i}.sql`,
  ],
  config: [(i) => `config/app${i}.yml`],
  ci: [(i) => `.github/workflows/ci${i}.yml`, (i) => `deploy${i}/Dockerfile`],
  auth: [(i) => `src/auth/session${i}.ts`],
  manifest: [(i) => `pkg${i}/package.json`],
  code: [(i) => `src/lib/m${i}.ts`],
  test: [(i) => `src/m${i}.test.ts`],
  secret: [(i) => `src/keys${i}.ts`],
  bulk: [(i) => `src/bulk${i}.ts`],
  snapshot: [(i) => `src/__snapshots__/m${i}.test.ts.snap`],
  importer: [(i) => `src/use${i}/main.ts`],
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
// The lines: what each file keeps, loses, and gains. Code lines are exports with a known name and
// parameter type, so the model reads a loss from the construction.
// ---------------------------------------------------------------------------------------------

interface ExportLine {
  name: string;
  param: string;
}

type Line = string | ExportLine;

interface Lines {
  kept: Array<Line>;
  lost: Array<Line>;
  gained: Array<Line>;
}

const textOf = (line: Line): string =>
  typeof line === "string"
    ? line
    : line.param === "const"
      ? `export const ${line.name} = 1;`
      : `export function ${line.name}(x: ${line.param}) {}`;

function linesOf(file: FilePlan, index: number): Lines {
  const v = file.variant;
  switch (file.role) {
    case "idl":
    case "idl-test":
    case "idl-doc":
    case "idl-lookalike":
      // Odd variants remove a field; every variant adds one.
      return {
        kept: ["openapi: 3.0.0"],
        lost: v % 2 === 1 ? ["  name: string"] : [],
        gained: ["  email: string"],
      };
    case "migration":
      return { kept: ["CREATE TABLE a (id int);"], lost: [], gained: ["ALTER TABLE a ADD b int;"] };
    case "config":
      return { kept: [], lost: ["port: 1"], gained: ["port: 2"] };
    case "ci":
      return { kept: [], lost: ["on: push"], gained: ["on: pull_request"] };
    case "auth":
      return { kept: [], lost: ["const ttl = 1;"], gained: ["const ttl = 2;"] };
    case "manifest": {
      const bump = v % 3 !== 0;
      const fresh = v % 3 !== 1;
      return {
        kept: ['  "dependencies": {'],
        lost: bump ? ['    "zod": "^3.0.0",'] : [],
        gained: [
          ...(bump ? ['    "zod": "^4.0.0",'] : []),
          ...(fresh ? ['    "left-pad": "^1.0.0",'] : []),
        ],
      };
    }
    case "code": {
      const kept: Array<Line> = [{ name: `keep${index}`, param: "const" }];
      if (v % 3 === 0)
        return { kept, lost: [], gained: [{ name: `made${index}`, param: "string" }] };
      if (v % 3 === 1)
        return { kept, lost: [{ name: `gone${index}`, param: "string" }], gained: [] };
      return {
        kept,
        lost: [{ name: `f${index}`, param: "string" }],
        gained: [{ name: `f${index}`, param: "number" }],
      };
    }
    case "test": {
      const kept = ["it('a', run);"];
      if (v === 0) return { kept, lost: [], gained: ["it.skip('b', run);"] };
      if (v === 1) return { kept, lost: ["expect(a).toBe(1);"], gained: [] };
      if (v === 2) return { kept, lost: [], gained: ["// @ts-ignore"] };
      return { kept, lost: ["expect(a).toBe(1);"], gained: ["expect(a).toBe(2);"] };
    }
    case "secret":
      return { kept: [], lost: [], gained: ['const key = "AKIAABCDEFGHIJKLMNOP";'] };
    case "bulk":
      return {
        kept: [],
        lost: [],
        gained: Array.from({ length: 50 }, (_, k) => `const v${k} = ${k};`),
      };
    case "importer":
      // Imports the shared module that every full snapshot holds, so src/use<i> depends on it.
      return { kept: [], lost: [], gained: [`import { shared } from "../shared/base";`] };
    case "snapshot":
      return {
        kept: [],
        lost: Array.from({ length: 20 }, (_, k) => `exports[\`case ${k}\`] = \`${k}\`;`),
        gained: [],
      };
  }
}

// The status decides which side exists: an added file has no base, a deleted one no head.
function sidesOf(file: FilePlan, index: number): { base: Array<Line>; head: Array<Line> } {
  const { kept, lost, gained } = linesOf(file, index);
  return {
    base: file.status === "added" ? [] : [...kept, ...lost],
    head: file.status === "deleted" ? [] : [...kept, ...gained],
  };
}

interface Rendered {
  path: string;
  status: Status;
  base: string | undefined;
  head: string | undefined;
  patch: string | undefined;
  additions: number;
  deletions: number;
}

function render(file: FilePlan, index: number): Rendered {
  const path = pathOf(file, index);
  const { kept, lost, gained } = linesOf(file, index);
  const { base, head } = sidesOf(file, index);
  let body: Array<string>;
  if (file.status === "added") body = head.map((line) => `+${textOf(line)}`);
  else if (file.status === "deleted") body = base.map((line) => `-${textOf(line)}`);
  else
    body = [
      ...kept.map((line) => ` ${textOf(line)}`),
      ...lost.map((line) => `-${textOf(line)}`),
      ...gained.map((line) => `+${textOf(line)}`),
    ];
  const deletions = body.filter((line) => line.startsWith("-")).length;
  const additions = body.filter((line) => line.startsWith("+")).length;
  const patch =
    body.length === 0
      ? undefined
      : [
          `@@ -${base.length === 0 ? 0 : 1},${base.length} +${head.length === 0 ? 0 : 1},${head.length} @@`,
          ...body,
        ].join("\n");
  return {
    path,
    status: file.status,
    base: file.status === "added" ? undefined : base.map(textOf).join("\n"),
    head: file.status === "deleted" ? undefined : head.map(textOf).join("\n"),
    patch,
    additions,
    deletions,
  };
}

function toPr(files: ReadonlyArray<Rendered>): PrData {
  return {
    schemaVersion: 2,
    repo: "example/pr-storyboard",
    number: 47,
    title: "Change constraints",
    body: "",
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Change constraints" }],
    files: files.map((file) => ({
      path: file.path,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      ...(file.patch !== undefined ? { patch: file.patch } : {}),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// The model: what each file lost, and the schema-definition signals, from the construction alone.
// ---------------------------------------------------------------------------------------------

interface FileFacts {
  /** Some export at base is gone or has another parameter type at head. */
  exportLost: boolean;
  /** The file's diff removes at least one line. */
  lineLost: boolean;
}

interface ExpectedSchemaSignal {
  kind: string;
  severity: string;
  title: string;
  evidence: Array<string>;
}

interface Expected {
  byPath: Record<string, FileFacts>;
  schema: Array<ExpectedSchemaSignal>;
}

const compareUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const exportsOf = (lines: ReadonlyArray<Line>): Map<string, string> =>
  new Map(
    lines
      .filter((line): line is ExportLine => typeof line !== "string")
      .map((e) => [e.name, e.param]),
  );

function model(plan: Plan): Expected {
  const byPath: Record<string, FileFacts> = {};
  const schema: Array<ExpectedSchemaSignal> = [];
  plan.files.forEach((file, index) => {
    const path = pathOf(file, index);
    const { base, head } = sidesOf(file, index);
    const { lost } = linesOf(file, index);
    const headExports = exportsOf(head);
    const exportLost = [...exportsOf(base)].some(
      ([name, param]) => headExports.get(name) !== param,
    );
    // A deleted file loses every line it had; a modified file loses its removed lines.
    const lineLost =
      file.status === "deleted" ? base.length > 0 : file.status === "modified" && lost.length > 0;
    byPath[path] = { exportLost, lineLost };
    // Rule: an interface definition that is neither a test nor a doc raises schema-definition.
    if (file.role === "idl") {
      schema.push({
        kind: "schema-definition",
        severity: lineLost ? "high" : "medium",
        title: `Schema definition changed: ${path}`,
        evidence: [path],
      });
    }
  });
  return { byPath, schema: schema.sort((a, b) => compareUtf16(a.title, b.title)) };
}

// ---------------------------------------------------------------------------------------------
// The driver: three runs over the same files, each signal recorded with its area and mark.
// ---------------------------------------------------------------------------------------------

const parser: CodeParser = await createTreeSitterCodeParser();

interface ObservedSignal {
  kind: string;
  severity: string;
  title: string;
  evidence: Array<string>;
  hasConstraint: boolean;
  constraint: string | null;
  hardToReverse: unknown;
}

const MODES = ["shallow", "patch", "full"] as const;

function toObserved(risks: ReadonlyArray<FactRiskSignal>): Array<ObservedSignal> {
  return risks.map((risk) => ({
    kind: String(risk.kind),
    severity: String(risk.severity),
    title: String(risk.title),
    evidence: risk.evidence.map((ref) => String(ref.path)),
    hasConstraint: Object.hasOwn(risk, "constraint"),
    constraint: risk.constraint === undefined ? null : String(risk.constraint),
    hardToReverse: risk.hardToReverse,
  }));
}

async function drive(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  const rendered = plan.files.map(render);
  const pr = toPr(rendered);
  try {
    observe("shallow", toObserved(analyzePr(pr).risks));
    observe("patch", toObserved((await analyzePrDeep(pr, { parser })).risks));
    const repoSnapshot = {
      // Every full snapshot holds an unchanged shared module for the importer role to depend on.
      repoFiles: [
        { path: "src/shared/base.ts", content: "export const shared = 1;" },
        ...rendered.flatMap((file) =>
          file.head === undefined ? [] : [{ path: file.path, content: file.head }],
        ),
      ],
      changedFilePairs: rendered.map((file) => ({
        path: file.path,
        status: file.status,
        ...(file.base !== undefined ? { baseContent: file.base } : {}),
        ...(file.head !== undefined ? { headContent: file.head } : {}),
        ...(file.patch !== undefined ? { patch: file.patch } : {}),
      })),
      baseFiles: rendered.flatMap((file) =>
        file.base === undefined ? [] : [{ path: file.path, content: file.base }],
      ),
    };
    observe("full", toObserved((await analyzePrDeep(pr, { parser, repoSnapshot })).risks));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

type Signals = Record<(typeof MODES)[number], Array<ObservedSignal>>;

function getSignals(
  observations: ReadonlyArray<Observation>,
  law: string,
): { ok: true; value: Signals } | { ok: false; result: ReturnType<typeof violation> } {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return {
      ok: false,
      result: violation("threw", `production threw: ${String(threw.value)}`, law, {
        actual: threw.value,
        expected: "no throw",
      }),
    };
  }
  const value: Partial<Signals> = {};
  for (const mode of MODES) {
    const found = observations.find((obs) => obs.checkpoint === mode);
    if (found === undefined) {
      return {
        ok: false,
        result: violation(mode, `driver recorded no ${mode} observation`, law, {
          actual: undefined,
          expected: `a ${mode} observation`,
        }),
      };
    }
    value[mode] = found.value as Array<ObservedSignal>;
  }
  return { ok: true, value: value as Signals };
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

function constructed(list: ReadonlyArray<Construction>) {
  return list.map(({ state, plan }) => ({
    name: state,
    enters: [state],
    build: (_base: Plan): Plan => plan,
  }));
}

const reachedFrom =
  (list: ReadonlyArray<Construction>) =>
  (plan: Plan): Array<string> =>
    list.filter((c) => c.holds(plan)).map((c) => c.state);

// ---------------------------------------------------------------------------------------------
// Law: the area follows the kind.
// ---------------------------------------------------------------------------------------------

const AREA_CASES: ReadonlyArray<Construction> = [
  {
    state: "public-api area",
    plan: { files: [file("code", "modified", 2)] },
    holds: has("code"),
  },
  {
    state: "migration is data-structure",
    plan: { files: [file("migration")] },
    holds: has("migration"),
  },
  {
    state: "interface definition is data-structure",
    plan: { files: [file("idl")] },
    holds: has("idl"),
  },
  { state: "config area", plan: { files: [file("config")] }, holds: has("config") },
  { state: "permission area", plan: { files: [file("auth")] }, holds: has("auth") },
  {
    state: "new dependency area",
    plan: { files: [file("manifest", "modified", 0)] },
    holds: has("manifest", (f) => f.status !== "deleted" && f.variant % 3 !== 1),
  },
  {
    state: "major dependency area",
    plan: { files: [file("manifest", "modified", 1)] },
    holds: has("manifest", (f) => f.status === "modified" && f.variant % 3 !== 0),
  },
  { state: "ci-deploy area", plan: { files: [file("ci")] }, holds: has("ci") },
  {
    state: "architecture area",
    plan: { files: [file("importer")] },
    holds: has("importer", (f) => f.status !== "deleted"),
  },
  {
    state: "test-disabled has none",
    plan: { files: [file("test", "modified", 0)] },
    holds: has("test", (f) => f.status !== "deleted" && f.variant === 0),
  },
  {
    state: "test-deletion has none",
    plan: { files: [file("test", "deleted")] },
    holds: has("test", (f) => f.status === "deleted"),
  },
  {
    state: "check-suppressed has none",
    plan: { files: [file("test", "modified", 2)] },
    holds: has("test", (f) => f.status !== "deleted" && f.variant === 2),
  },
  {
    state: "assertion-removed has none",
    plan: { files: [file("test", "modified", 1)] },
    holds: has("test", (f) => f.status === "modified" && f.variant === 1),
  },
  {
    state: "expectation-changed has none",
    plan: { files: [file("test", "modified", 3)] },
    holds: has("test", (f) => f.status === "modified" && f.variant === 3),
  },
  { state: "secret has none", plan: { files: [file("secret")] }, holds: has("secret") },
  {
    state: "test-insufficient has none",
    plan: { files: [file("bulk")] },
    holds: (plan) => has("bulk", (f) => f.status !== "deleted")(plan) && !has("test")(plan),
  },
  {
    state: "snapshot-bulk-update has none",
    plan: { files: [file("snapshot")] },
    holds: has("snapshot", (f) => f.status !== "added"),
  },
  {
    state: "over-engineering has none",
    plan: { files: [file("code", "added")] },
    holds: has("code", (f) => f.status === "added"),
  },
];

function checkAreas(observations: ReadonlyArray<Observation>) {
  const law = "constraint-area-by-kind";
  const signals = getSignals(observations, law);
  if (!signals.ok) return signals.result;
  const project = (expect: boolean) =>
    MODES.flatMap((mode) =>
      signals.value[mode].map((signal) => {
        const area = expect ? AREA_BY_KIND[signal.kind] : (signal.constraint ?? undefined);
        const present = expect ? area !== undefined : signal.hasConstraint;
        return { mode, title: signal.title, kind: signal.kind, present, area: area ?? null };
      }),
    );
  return (
    differs(
      "risks",
      law,
      project(false),
      project(true),
      "constraint differed from the kind's area",
    ) ?? pass
  );
}

oracleProperty({
  id: "constraint-area-by-kind",
  owns: ["src/core/analyze/constraint-signals.ts"],
  law: {
    statement:
      'For every risk signal in facts.risks, constraint is "public-api" for public-api, "data-structure" for db-migration and schema-definition, "config" for config-env, "permission" for auth-permission, "dependency" for dependency-new and dependency-major, "ci-deploy" for ci-deploy, "architecture" for module-dependency-new, and absent for every other kind.',
    authority: AUTHORITY_AREA,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 50,
    fixedSeeds: [47],
    states: AREA_CASES.map((c) => c.state),
    constructed: constructed(AREA_CASES),
  },
  model,
  reached: reachedFrom(AREA_CASES),
  driver: drive,
  check: (_plan, observations) => checkAreas(observations),
  calibrations: [
    {
      name: "rejects a migration without its area",
      law: "constraint-area-by-kind",
      history: { constructed: "migration is data-structure" },
      driver: (plan, observe) => {
        const path = pathOf(plan.files[0] as FilePlan, 0);
        const wrong = [
          {
            kind: "db-migration",
            severity: "high",
            title: `Database migration or schema changed: ${path}`,
            evidence: [path],
            hasConstraint: false,
            constraint: null,
            hardToReverse: true,
          },
        ];
        for (const mode of MODES) observe(mode, wrong);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: a migration, and a contract that loses a part, are hard to reverse.
// ---------------------------------------------------------------------------------------------

const HARD_CASES: ReadonlyArray<Construction> = [
  { state: "migration hard", plan: { files: [file("migration")] }, holds: has("migration") },
  {
    state: "removed export hard",
    plan: { files: [file("code", "modified", 1)] },
    holds: has("code", (f) => f.status === "modified" && f.variant % 3 === 1),
  },
  {
    state: "changed export hard",
    plan: { files: [file("code", "modified", 2)] },
    holds: has("code", (f) => f.status === "modified" && f.variant % 3 === 2),
  },
  {
    state: "deleted module hard",
    plan: { files: [file("code", "deleted")] },
    holds: has("code", (f) => f.status === "deleted"),
  },
  {
    state: "added export easy",
    plan: { files: [file("code", "modified", 0)] },
    holds: has("code", (f) => f.status === "modified" && f.variant % 3 === 0),
  },
  {
    state: "added module easy",
    plan: { files: [file("code", "added", 1)] },
    holds: has("code", (f) => f.status === "added"),
  },
  {
    state: "schema losing a line hard",
    plan: { files: [file("idl", "modified", 1)] },
    holds: has("idl", (f) => f.status === "modified" && f.variant % 2 === 1),
  },
  {
    state: "deleted schema hard",
    plan: { files: [file("idl", "deleted")] },
    holds: has("idl", (f) => f.status === "deleted"),
  },
  {
    state: "schema only adding easy",
    plan: { files: [file("idl", "modified", 0)] },
    holds: has("idl", (f) => f.status === "modified" && f.variant % 2 === 0),
  },
  {
    state: "added schema easy",
    plan: { files: [file("idl", "added", 1)] },
    holds: has("idl", (f) => f.status === "added"),
  },
  {
    state: "module dependency easy",
    plan: { files: [file("importer", "added")] },
    holds: has("importer", (f) => f.status !== "deleted"),
  },
  {
    state: "permission and ci easy",
    plan: { files: [file("auth"), file("ci")] },
    holds: (plan) => has("auth")(plan) && has("ci")(plan),
  },
  {
    state: "removed test lines easy",
    plan: { files: [file("test", "modified", 1)] },
    holds: has("test", (f) => f.status === "modified" && f.variant === 1),
  },
];

const HARD_BY_LOSS: Readonly<Record<string, keyof FileFacts>> = {
  "public-api": "exportLost",
  "schema-definition": "lineLost",
};

function checkHard(observations: ReadonlyArray<Observation>, expected: Expected) {
  const law = "hard-to-reverse-signals";
  const signals = getSignals(observations, law);
  if (!signals.ok) return signals.result;
  // Rule: the mark is the migration itself, or the loss in the file a contract signal cites.
  const hardOf = (signal: ObservedSignal): boolean => {
    if (signal.kind === "db-migration") return true;
    const loss = HARD_BY_LOSS[signal.kind];
    const facts = expected.byPath[signal.evidence[0] ?? ""];
    return loss !== undefined && facts?.[loss] === true;
  };
  const project = (expect: boolean) =>
    MODES.flatMap((mode) =>
      signals.value[mode].map((signal) => ({
        mode,
        title: signal.title,
        hardToReverse: expect ? hardOf(signal) : signal.hardToReverse,
      })),
    );
  return (
    differs(
      "risks",
      law,
      project(false),
      project(true),
      "hardToReverse differed from the file's loss",
    ) ?? pass
  );
}

oracleProperty({
  id: "hard-to-reverse-signals",
  owns: ["src/core/analyze/constraint-signals.ts"],
  law: {
    statement:
      "For every risk signal in facts.risks, hardToReverse is true iff it is db-migration, a public-api signal whose file removes or changes an existing export, or a schema-definition signal whose file loses at least one line; otherwise it is false.",
    authority: AUTHORITY_HARD,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 50,
    fixedSeeds: [47],
    states: HARD_CASES.map((c) => c.state),
    constructed: constructed(HARD_CASES),
  },
  model,
  reached: reachedFrom(HARD_CASES),
  driver: drive,
  check: (_plan, observations, expected) => checkHard(observations, expected),
  calibrations: [
    {
      name: "rejects marking an added export as hard to reverse",
      law: "hard-to-reverse-signals",
      history: { constructed: "added export easy" },
      driver: (plan, observe) => {
        const path = pathOf(plan.files[0] as FilePlan, 0);
        const wrong = [
          {
            kind: "public-api",
            severity: "medium",
            title: `Public API export added in ${path}`,
            evidence: [path],
            hasConstraint: true,
            constraint: "public-api",
            hardToReverse: true,
          },
        ];
        for (const mode of MODES) observe(mode, wrong);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: a changed interface definition raises schema-definition, high when it loses a line.
// ---------------------------------------------------------------------------------------------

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
  ...SHAPES["idl-doc"].map((_, shape) => ({
    state: `doc definition shape ${shape} silent`,
    plan: { files: [file("idl-doc", "modified", 1, shape)] },
    holds: has("idl-doc", (f) => f.shape % SHAPES["idl-doc"].length === shape),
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
];

function checkSchema(observations: ReadonlyArray<Observation>, expected: Expected) {
  const law = "schema-definition-files";
  const signals = getSignals(observations, law);
  if (!signals.ok) return signals.result;
  const actual = MODES.map((mode) => ({
    mode,
    signals: signals.value[mode]
      .filter((signal) => signal.kind === "schema-definition")
      .map(({ kind, severity, title, evidence }) => ({ kind, severity, title, evidence })),
  }));
  const wanted = MODES.map((mode) => ({ mode, signals: expected.schema }));
  return (
    differs("risks", law, actual, wanted, "schema-definition signals differed from the model") ??
    pass
  );
}

oracleProperty({
  id: "schema-definition-files",
  owns: [
    "src/core/analyze/constraint-signals.ts",
    "src/core/analyze/analyze-pr.ts#detectFileRisks",
  ],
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
    constructed: constructed(SCHEMA_CASES),
  },
  model,
  reached: reachedFrom(SCHEMA_CASES),
  driver: drive,
  check: (_plan, observations, expected) => checkSchema(observations, expected),
  calibrations: [
    {
      name: "rejects an additive change reported as high",
      law: "schema-definition-files",
      history: { constructed: "interface definition shape 0 fires" },
      driver: (plan, observe) => {
        const path = pathOf(plan.files[0] as FilePlan, 0);
        const wrong = [
          {
            kind: "schema-definition",
            severity: "high",
            title: `Schema definition changed: ${path}`,
            evidence: [path],
            hasConstraint: true,
            constraint: "data-structure",
            hardToReverse: true,
          },
        ];
        for (const mode of MODES) observe(mode, wrong);
      },
    },
  ],
});
