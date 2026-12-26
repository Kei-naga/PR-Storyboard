/**
 * This oracle owns the promise that changed CI and deployment files raise one ci-deploy signal
 * together, checked on the `facts.risks` that `analyzePr(pr)` returns. It owns
 * `src/core/analyze/analyze-pr.ts#analyzePr`, which places the signal among the PR's risks.
 *
 * ```ts
 * analyzePr(pr("k8s/app0.yaml")) // → one ci-deploy, citing k8s/app0.yaml
 * analyzePr(pr("k8s/app0.yaml", ".github/workflows/ci1.yml"))
 * // → one ci-deploy, citing the workflow, then k8s/app0.yaml
 * analyzePr(pr("tests/app0/Dockerfile")) // → no ci-deploy
 * analyzePr(pr("sub0/.github/workflows/ci.yml")) // → no ci-deploy
 * ```
 *
 * Why does a workflow in a subdirectory raise nothing while a `k8s/` directory counts anywhere?
 * GitHub runs only the workflows at the repository root, but a monorepo keeps deployment files
 * beside each application.
 *
 * The signal belongs to the PR, not to a file: a reader checks a change of the pipeline as a whole,
 * so the files are its evidence and it carries no other value. A file counts when its path is a
 * workflow, a Dockerfile, a Compose file, a Terraform file, or lies under `k8s/`, `helm/`, or
 * `deploy/`, unless the file is a test or a doc. A file is a doc by its extension, so a script
 * under `docs/deploy/` counts.
 *
 * For every PrData, analyzePr emits exactly one high ci-deploy signal when at least one changed
 * file that is neither a test nor a doc matches a CI or deployment path, and none otherwise; its
 * evidence lists every matching file exactly once in path order
 * (docs/adr/0005-deterministic-shallow-analysis.md; issue #84; Decision by Kei-naga (GitHub
 * Kei-naga), 2026-12-22; issue #168). A break shows up as a board filled with one card per workflow, a file
 * missing from the card, or a test fixture shown as a change of the pipeline.
 *
 * The model reads each history's construction: each file's role and its path. It predicts the
 * ci-deploy signals with the paths in UTF-16 order. The driver runs `analyzePr` and records every
 * ci-deploy signal with its severity, its evidence, and any other value it carries. Files of other
 * roles share each PR, so a signal that cites the wrong file shows. The area and the
 * hard-to-reverse mark are checked by `src/core/analyze/constraint-signals.test.ts`.
 *
 * Limits: file names are matched case-sensitively, as the other path rules are; a renamed file
 * counts by its new path and is not generated; paths in one PR are distinct; up to 6 files.
 */
import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { analyzePr } from "../../src/core/analyze/index.js";
import type { PrData } from "../../src/core/schemas/index.js";

const AUTHORITY_CI_DEPLOY =
  "docs/adr/0005-deterministic-shallow-analysis.md; issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22: ci-deploy is one signal for the whole PR with the files as its evidence, and test and doc files do not count; issue #172; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: a signal carries values, not sentences, and the evidence already gives the number of files; issue #168; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an extension (.md, .mdx, .rst, .adoc) alone makes a file a doc, so a docs/ directory decides no role";
const LIMITS =
  "File names matched case-sensitively; no renamed files, which count by their new path; distinct paths in one PR; which signals other than ci-deploy fire is owned by the other analyze oracles; no ignore or tests list is configured, whose effect is owned by file-handling.oracle.test.ts; up to 6 files.";

const MAX_FILES = 6;

// ---------------------------------------------------------------------------------------------
// The grammar: files by role, each with a path shape, a separator, and a status.
// ---------------------------------------------------------------------------------------------

type Role = "pipeline" | "pipeline-noise" | "pipeline-test" | "pipeline-doc" | "lookalike" | "code";
type Status = "modified" | "added" | "deleted";

interface FilePlan {
  role: Role;
  shape: number;
  backslash: boolean;
  status: Status;
}

interface Plan {
  files: Array<FilePlan>;
}

// Path shapes by role; the index keeps paths distinct. The pipeline shapes cover each approved path.
const SHAPES: Record<Role, ReadonlyArray<(i: number) => string>> = {
  pipeline: [
    (i) => `.github/workflows/ci${i}.yml`,
    (i) => `app${i}/Dockerfile`,
    (i) => `app${i}/Dockerfile.prod`,
    (i) => `app${i}/web.dockerfile`,
    (i) => `app${i}/docker-compose.yml`,
    (i) => `app${i}/docker-compose.dev.yaml`,
    (i) => `infra/m${i}.tf`,
    (i) => `k8s/app${i}.yaml`,
    (i) => `charts/helm/app${i}.yaml`,
    (i) => `deploy/run${i}.sh`,
    (i) => `Ops/deploy/nested/run${i}.ts`,
    (i) => `docs/deploy/guide${i}.txt`,
    (i) => `e2e/k8s/app${i}.yaml`,
  ],
  "pipeline-noise": [(i) => `fixtures/deploy/run${i}.sh`],
  "pipeline-test": [
    (i) => `tests/app${i}/Dockerfile`,
    (i) => `deploy/run${i}.test.ts`,
    (i) => `src/test/k8s/app${i}.yaml`,
  ],
  "pipeline-doc": [(i) => `deploy/README${i}.md`, (i) => `.github/workflows/README${i}.md`],
  lookalike: [
    (i) => `sub${i}/.github/workflows/ci.yml`,
    (i) => `.github/scripts/s${i}.sh`,
    (i) => `app${i}/MyDockerfile`,
    (i) => `app${i}/docker-compose.json`,
    (i) => `infra/m${i}.tfvars`,
    (i) => `src/deployer/m${i}.ts`,
    (i) => `bin${i}/deploy`,
  ],
  code: [(i) => `src/lib/m${i}.ts`],
};
const ROLES = Object.keys(SHAPES) as ReadonlyArray<Role>;
const MAX_SHAPE = Math.max(...Object.values(SHAPES).map((list) => list.length)) - 1;

const planArb: fc.Arbitrary<Plan> = fc.record({
  files: fc.array(
    fc.record({
      role: fc.constantFrom<Role>(...ROLES),
      shape: fc.nat({ max: MAX_SHAPE }),
      backslash: fc.boolean(),
      status: fc.constantFrom<Status>("modified", "added", "deleted"),
    }),
    { maxLength: MAX_FILES },
  ),
});

function pathOf(file: FilePlan, index: number): string {
  const shapes = SHAPES[file.role];
  const path = (shapes[file.shape % shapes.length] as (i: number) => string)(index);
  return file.backslash ? path.replaceAll("/", "\\") : path;
}

const PATCHES: Record<Status, { additions: number; deletions: number; patch: string }> = {
  modified: { additions: 1, deletions: 1, patch: "@@ -1,1 +1,1 @@\n-one\n+two" },
  added: { additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+two" },
  deleted: { additions: 0, deletions: 1, patch: "@@ -1,1 +0,0 @@\n-one" },
};

function toPr(plan: Plan): PrData {
  return {
    schemaVersion: 3,
    repo: "example/pr-storyboard",
    pullRequest: {
      number: 84,
      title: "Change the pipeline",
      body: "",
    },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Change the pipeline" }],
    files: plan.files.map((file, index) => ({
      path: pathOf(file, index),
      status: file.status,
      ...PATCHES[file.status],
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// The model: the ci-deploy signals, from the construction alone.
// ---------------------------------------------------------------------------------------------

interface CiDeploySignal {
  severity: string;
  evidence: Array<unknown>;
}

const compareUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// Rule: a noise file still changes the pipeline; a test or a doc of the pipeline does not.
const counts = (file: FilePlan): boolean =>
  file.role === "pipeline" || file.role === "pipeline-noise";

const countingPaths = (plan: Plan): Array<string> =>
  plan.files.flatMap((file, index) => (counts(file) ? [pathOf(file, index)] : []));

function signal(paths: ReadonlyArray<string>): CiDeploySignal {
  return { severity: "high", evidence: paths.map((path) => ({ path })) };
}

function model(plan: Plan): Array<CiDeploySignal> {
  const paths = countingPaths(plan).sort(compareUtf16);
  return paths.length === 0 ? [] : [signal(paths)];
}

// ---------------------------------------------------------------------------------------------
// The driver and the check.
// ---------------------------------------------------------------------------------------------

function drive(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  try {
    observe(
      "ci-deploy",
      analyzePr(toPr(plan))
        .risks.filter((risk) => risk.kind === "ci-deploy")
        .map(({ kind: _kind, constraint: _area, hardToReverse: _hard, ...values }) => values),
    );
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

const LAW = "ci-deploy-one-signal-per-pr";

function check(observations: ReadonlyArray<Observation>, expected: Array<CiDeploySignal>) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, LAW, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const found = observations.find((obs) => obs.checkpoint === "ci-deploy");
  if (found === undefined) {
    return violation("ci-deploy", "driver recorded no ci-deploy observation", LAW, {
      actual: undefined,
      expected: "a ci-deploy observation",
    });
  }
  return (
    differs("ci-deploy", LAW, found.value, expected, "ci-deploy signals differed from the model") ??
    pass
  );
}

// ---------------------------------------------------------------------------------------------
// Constructions: one history per state, each a plan the arbitrary can generate.
// ---------------------------------------------------------------------------------------------

const file = (role: Role, shape = 0, over: Partial<FilePlan> = {}): FilePlan => ({
  role,
  shape,
  backslash: false,
  status: "modified",
  ...over,
});

interface Construction {
  state: string;
  plan: Plan;
  holds: (plan: Plan) => boolean;
}

// A shape stands alone, so the signal can come from no other file.
const aloneInPr = (role: Role, label: string): Array<Construction> =>
  SHAPES[role].map((_, shape) => ({
    state: `${label} shape ${shape} alone`,
    plan: { files: [file(role, shape)] },
    holds: ({ files: [only, ...rest] }) =>
      rest.length === 0 &&
      only !== undefined &&
      only.role === role &&
      only.shape % SHAPES[role].length === shape,
  }));

const CASES: ReadonlyArray<Construction> = [
  ...aloneInPr("pipeline", "pipeline"),
  ...aloneInPr("pipeline-noise", "noise pipeline"),
  ...aloneInPr("pipeline-test", "pipeline test"),
  ...aloneInPr("pipeline-doc", "pipeline doc"),
  ...aloneInPr("lookalike", "look-alike"),
  {
    state: "files out of path order",
    plan: { files: [file("pipeline", 7), file("pipeline", 10), file("pipeline", 0)] },
    holds: (plan) => {
      const paths = countingPaths(plan);
      return paths.some((path, i) => i > 0 && path < (paths[i - 1] as string));
    },
  },
  {
    state: "deleted file among several",
    plan: { files: [file("pipeline", 0), file("pipeline", 6, { status: "deleted" })] },
    holds: (plan) =>
      countingPaths(plan).length >= 2 &&
      plan.files.some((f) => counts(f) && f.status === "deleted"),
  },
  {
    state: "backslash path",
    plan: { files: [file("pipeline", 0, { backslash: true })] },
    holds: (plan) => plan.files.some((f) => counts(f) && f.backslash),
  },
  {
    state: "several files beside a test, a doc, and code",
    plan: {
      files: [
        file("pipeline-test"),
        file("pipeline", 9),
        file("pipeline-doc"),
        file("code"),
        file("pipeline", 1),
      ],
    },
    holds: (plan) =>
      countingPaths(plan).length >= 2 &&
      (["pipeline-test", "pipeline-doc", "code"] as const).every((role) =>
        plan.files.some((f) => f.role === role),
      ),
  },
  {
    state: "only a test and a doc",
    plan: { files: [file("pipeline-test"), file("pipeline-doc")] },
    holds: ({ files }) =>
      files.length === 2 &&
      files.some((f) => f.role === "pipeline-test") &&
      files.some((f) => f.role === "pipeline-doc"),
  },
];

oracleProperty({
  id: LAW,
  owns: ["src/core/analyze/analyze-pr.ts#analyzePr"],
  law: {
    statement:
      "For every PrData, analyzePr emits exactly one high ci-deploy signal when at least one changed file that is neither a test nor a doc matches a CI or deployment path, and none otherwise; its evidence lists every matching file exactly once in path order.",
    authority: AUTHORITY_CI_DEPLOY,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 50,
    fixedSeeds: [84],
    states: CASES.map((c) => c.state),
    constructed: CASES.map(({ state, plan }) => ({
      name: state,
      enters: [state],
      build: (_base: Plan): Plan => plan,
    })),
  },
  model,
  reached: (plan) => CASES.filter((c) => c.holds(plan)).map((c) => c.state),
  driver: drive,
  check: (_plan, observations, expected) => check(observations, expected),
  calibrations: [
    {
      name: "rejects one signal per file",
      law: LAW,
      history: { constructed: "deleted file among several" },
      driver: (plan, observe) => {
        observe(
          "ci-deploy",
          plan.files.map((f, index) => signal([pathOf(f, index)])),
        );
      },
    },
    {
      name: "rejects evidence in the order of the PR",
      law: LAW,
      history: { constructed: "files out of path order" },
      driver: (plan, observe) => {
        observe("ci-deploy", [signal(plan.files.map(pathOf))]);
      },
    },
    {
      name: "rejects a signal for a test and a doc",
      law: LAW,
      history: { constructed: "only a test and a doc" },
      driver: (plan, observe) => {
        observe("ci-deploy", [signal(plan.files.map(pathOf).sort(compareUtf16))]);
      },
    },
  ],
});
