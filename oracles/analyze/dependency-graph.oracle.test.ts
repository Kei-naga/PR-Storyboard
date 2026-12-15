/**
 * This oracle owns `buildDependencyGraph`'s promise of deterministic, directory-level module
 * dependency graphs scoped to changed directories and their direct 1-hop neighbors, checked on
 * the `DependencyGraph` returned by `buildDependencyGraph(repoFiles, changedIncludedPaths, parser)`.
 * It owns `src/core/analyze/dependency-graph.ts`.
 *
 * ```ts
 * buildDependencyGraph(repoWithApiImportingAuth, ["src/api/handler.ts"], parser)
 * // → { modules: [{ id: "src/api", changed: true }, { id: "src/auth", changed: false }], edges: [{ from: "src/api", to: "src/auth" }] }
 *
 * buildDependencyGraph(repoWithExternalAndSelfImports, ["src/api/handler.ts"], parser)
 * // → external packages ("zod") and same-directory imports ("./util") produce no nodes or edges
 *
 * buildDependencyGraph(repoWithTwoHopChain, ["src/b/mid.ts"], parser)
 * // → includes src/a (1-hop importer), src/b (changed), src/c (1-hop dependency), omitting 2-hop src/d
 *
 * buildDependencyGraph(repoWithMalformedSyntax, ["src/broken/bad.ts"], parser)
 * // → returns a valid DependencyGraph without throwing
 * ```
 *
 * A naive graph builder either includes every external package specifier as a fake module node,
 * keeps self-loops when sibling files import each other, renders an unreadable full-repository
 * graph on large repos instead of 1-hop impact scope, or crashes when a changed file contains
 * incomplete syntax.
 *
 * Three mechanisms govern `buildDependencyGraph`: directory normalization (mapping root files to
 * `"."` and nested paths to POSIX directory prefixes), import resolution against the repository
 * file table (TypeScript/JavaScript relative specifiers with extension and index resolution,
 * Python relative imports, Go package path suffixes preferring the longest matching directory, and
 * Rust/fallback `crate::`/`super::`/relative imports, dropping external or unresolved specifiers),
 * and 1-hop neighborhood projection (retaining changed directories plus directories directly
 * connected to a changed directory by an edge incident to a changed directory, deduplicated and
 * sorted in UTF-16 code-unit order).
 *
 * For every repository snapshot and set of changed included file paths, `buildDependencyGraph`
 * returns a `DependencyGraph` whose `modules` have unique normalized directory IDs, whose `edges`
 * have unique `{ from, to }` pairs with `from !== to`, whose edge endpoints all exist in
 * `modules`, and where external package imports or unresolved specifiers never produce nodes or
 * edges (docs/adr/0005-deterministic-shallow-analysis.md; src/core/schemas/facts.ts; Decision by Kei-naga (GitHub
 * Kei-naga), 2026-12-12).
 *
 * For every repository snapshot and set of included changed files, a module `m` has
 * `m.changed === true` iff at least one included changed file resides in directory `m.id`, and
 * `modules` contains exactly the changed directories plus their direct 1-hop neighbors connected
 * by resolved cross-directory imports incident to a changed directory (docs/adr/0005-deterministic-shallow-analysis.md;
 * Decision by Kei-naga (GitHub Kei-naga), 2026-12-12).
 *
 * For every source file in a supported language (TypeScript, TSX, JavaScript, Python, Go via
 * tree-sitter) or an unsupported language (Rust and custom extensions via regex fallback),
 * resolved cross-directory imports appear as directed edges, and empty or syntactically broken
 * files never throw (docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12).
 *
 * For every repository snapshot and changed-file list, `buildDependencyGraph` is deterministic
 * across repeated calls and produces the exact same UTF-16 sorted `modules` and `edges` regardless
 * of file input ordering (docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga),
 * 2026-12-12).
 *
 * The model predicts expected module lists, changed flags, and directed edge sets directly from
 * abstract scenario descriptors without calling `buildDependencyGraph` or the parser. Constructed
 * histories target root-directory files, self-loops, external/unresolved imports, duplicate
 * cross-directory imports, multi-target edge ordering, 1-hop vs 2-hop filtering, every supported
 * language (including Python root/parent escapes, Rust `crate::`/`super::`, and Go longest-suffix
 * resolution), regex fallback, malformed syntax, and input permutations.
 *
 * Limits: Single-repository snapshots with up to 6 directories and standard import syntax for
 * TS/TSX/JS/Python/Go and regex-fallback languages; dynamic runtime `import(variable)` and
 * tsconfig path aliases are not resolved.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  buildDependencyGraph,
  createTreeSitterCodeParser,
  type RepoFileSnapshot,
} from "../../src/core/analyze/index.js";
import type { DependencyGraph } from "../../src/core/schemas/index.js";

const parser = await createTreeSitterCodeParser();

const AUTHORITY_INTEGRITY =
  "docs/adr/0005-deterministic-shallow-analysis.md; src/core/schemas/facts.ts; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: directory IDs are normalized, self-loops/duplicates/external/unresolved imports are excluded, and all edge endpoints exist in modules";
const AUTHORITY_SCOPE =
  "docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: modules are scoped to changed directories (changed: true) plus direct 1-hop neighbors (changed: false) connected by edges incident to changed directories";
const AUTHORITY_LANGUAGES =
  "docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: TypeScript, TSX, JavaScript, Python, and Go use tree-sitter queries while unsupported languages fall back to regex; malformed or empty files never throw";
const AUTHORITY_DETERMINISM =
  "docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: buildDependencyGraph is deterministic and invariant to file ordering with UTF-16 sorted modules and edges";

type GraphIntegrityKind =
  | "cross-dir-ts-js-ext"
  | "cross-dir-ts-index"
  | "self-import-excluded"
  | "external-and-unresolved-excluded"
  | "duplicate-edges-collapsed"
  | "multi-outgoing-edges-sorted"
  | "root-dir-normalized"
  | "backslash-and-dot-prefix-normalized"
  | "empty-changed-list";

interface GraphIntegrityPlan {
  kind: GraphIntegrityKind;
  variant: number;
}

type GraphScopeKind =
  | "one-hop-inbound-and-outbound"
  | "two-hop-excluded"
  | "disconnected-unchanged-excluded"
  | "multiple-changed-dirs"
  | "unchanged-neighbor-edge-excluded";

interface GraphScopePlan {
  kind: GraphScopeKind;
  variant: number;
}

type LanguageCaseKind =
  | "typescript"
  | "tsx"
  | "javascript"
  | "python-relative"
  | "python-root-and-escape"
  | "go-package-suffix"
  | "go-multi-package-longest-suffix"
  | "rust-regex-fallback"
  | "rust-super-and-single-segment"
  | "unknown-ext-regex-fallback"
  | "malformed-ts"
  | "empty-file";

interface LanguageCasePlan {
  kind: LanguageCaseKind;
  variant: number;
}

interface PermutationPlan {
  scopeKind: GraphScopeKind;
  languageKind: LanguageCaseKind;
  permutation: "reverse" | "rotate";
}

const graphIntegrityKindArb: fc.Arbitrary<GraphIntegrityKind> = fc.constantFrom(
  "cross-dir-ts-js-ext" as const,
  "cross-dir-ts-index" as const,
  "self-import-excluded" as const,
  "external-and-unresolved-excluded" as const,
  "duplicate-edges-collapsed" as const,
  "multi-outgoing-edges-sorted" as const,
  "root-dir-normalized" as const,
  "backslash-and-dot-prefix-normalized" as const,
  "empty-changed-list" as const,
);

const graphIntegrityPlanArb: fc.Arbitrary<GraphIntegrityPlan> = fc.record({
  kind: graphIntegrityKindArb,
  variant: fc.integer({ min: 1, max: 5 }),
});

const graphScopeKindArb: fc.Arbitrary<GraphScopeKind> = fc.constantFrom(
  "one-hop-inbound-and-outbound" as const,
  "two-hop-excluded" as const,
  "disconnected-unchanged-excluded" as const,
  "multiple-changed-dirs" as const,
  "unchanged-neighbor-edge-excluded" as const,
);

const graphScopePlanArb: fc.Arbitrary<GraphScopePlan> = fc.record({
  kind: graphScopeKindArb,
  variant: fc.integer({ min: 1, max: 5 }),
});

const languageCaseKindArb: fc.Arbitrary<LanguageCaseKind> = fc.constantFrom(
  "typescript" as const,
  "tsx" as const,
  "javascript" as const,
  "python-relative" as const,
  "python-root-and-escape" as const,
  "go-package-suffix" as const,
  "go-multi-package-longest-suffix" as const,
  "rust-regex-fallback" as const,
  "rust-super-and-single-segment" as const,
  "unknown-ext-regex-fallback" as const,
  "malformed-ts" as const,
  "empty-file" as const,
);

const languageCasePlanArb: fc.Arbitrary<LanguageCasePlan> = fc.record({
  kind: languageCaseKindArb,
  variant: fc.integer({ min: 1, max: 5 }),
});

const permutationPlanArb: fc.Arbitrary<PermutationPlan> = fc.record({
  scopeKind: graphScopeKindArb,
  languageKind: languageCaseKindArb,
  permutation: fc.constantFrom("reverse" as const, "rotate" as const),
});

function sortGraphExpected(graph: DependencyGraph): DependencyGraph {
  const modules = [...graph.modules].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const edges = [...graph.edges].sort((a, b) => {
    if (a.from !== b.from) return a.from < b.from ? -1 : 1;
    return a.to < b.to ? -1 : a.to > b.to ? 1 : 0;
  });
  return { modules, edges };
}

function getObs(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
  lawId: string,
): { ok: true; value: unknown } | { ok: false; result: ReturnType<typeof violation> } {
  const threw = observations.find((entry) => entry.checkpoint === "threw");
  if (threw !== undefined) {
    return {
      ok: false,
      result: violation("threw", "buildDependencyGraph threw unexpectedly", lawId, {
        actual: threw.value,
        expected: "returns DependencyGraph without throwing",
      }),
    };
  }
  const found = observations.find((entry) => entry.checkpoint === checkpoint);
  if (found === undefined) {
    return {
      ok: false,
      result: violation(checkpoint, `missing observation at ${checkpoint}`, lawId, {
        actual: undefined,
        expected: checkpoint,
      }),
    };
  }
  return { ok: true, value: found.value };
}

function materializeIntegrityScenario(plan: GraphIntegrityPlan): {
  repoFiles: Array<RepoFileSnapshot>;
  changedPaths: Array<string>;
  expected: DependencyGraph;
} {
  const suffix = `v${plan.variant}`;
  switch (plan.kind) {
    case "cross-dir-ts-js-ext":
      return {
        repoFiles: [
          {
            path: `src/api/handler-${suffix}.ts`,
            content: `import { check } from "../auth/token-${suffix}.js";\nexport const run = () => check();\n`,
          },
          {
            path: `src/auth/token-${suffix}.ts`,
            content: `export function check(): boolean { return true; }\n`,
          },
        ],
        changedPaths: [`src/api/handler-${suffix}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/api", changed: true },
            { id: "src/auth", changed: false },
          ],
          edges: [{ from: "src/api", to: "src/auth" }],
        }),
      };
    case "cross-dir-ts-index":
      return {
        repoFiles: [
          {
            path: `src/cli/main-${suffix}.ts`,
            content: `import { core } from "../core";\nexport const x = core;\n`,
          },
          {
            path: "src/core/index.ts",
            content: "export const core = 1;\n",
          },
        ],
        changedPaths: [`src/cli/main-${suffix}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/cli", changed: true },
            { id: "src/core", changed: false },
          ],
          edges: [{ from: "src/cli", to: "src/core" }],
        }),
      };
    case "self-import-excluded":
      return {
        repoFiles: [
          {
            path: `src/api/a-${suffix}.ts`,
            content: `import { b } from "./b-${suffix}.js";\nexport const a = b;\n`,
          },
          {
            path: `src/api/b-${suffix}.ts`,
            content: "export const b = 2;\n",
          },
        ],
        changedPaths: [`src/api/a-${suffix}.ts`],
        expected: {
          modules: [{ id: "src/api", changed: true }],
          edges: [],
        },
      };
    case "external-and-unresolved-excluded":
      return {
        repoFiles: [
          {
            path: `src/api/ext-${suffix}.ts`,
            content: [
              'import { z } from "zod";',
              'import path from "node:path";',
              'import { scoped } from "@scope/auth";',
              'import { ghost } from "../nonexistent/missing.js";',
              'import { escaped } from "../../../../outside.js";',
              "export const v = [z, path, scoped, ghost, escaped];",
            ].join("\n"),
          },
          { path: "outside.ts", content: "export const escaped = 1;\n" },
          { path: "auth/pkg.go", content: "package auth\nfunc A() {}\n" },
        ],
        changedPaths: [`src/api/ext-${suffix}.ts`],
        expected: {
          modules: [{ id: "src/api", changed: true }],
          edges: [],
        },
      };
    case "duplicate-edges-collapsed":
      return {
        repoFiles: [
          {
            path: `src/api/one-${suffix}.ts`,
            content: `import { x } from "../shared/x.js";\nimport { y } from "../shared/y.js";\nexport const r = x + y;\n`,
          },
          {
            path: `src/api/two-${suffix}.ts`,
            content: `export { x } from "../shared/x.js";\n`,
          },
          { path: "src/shared/x.ts", content: "export const x = 1;\n" },
          { path: "src/shared/y.ts", content: "export const y = 2;\n" },
        ],
        changedPaths: [`src/api/one-${suffix}.ts`, `src/api/two-${suffix}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/api", changed: true },
            { id: "src/shared", changed: false },
          ],
          edges: [{ from: "src/api", to: "src/shared" }],
        }),
      };
    case "multi-outgoing-edges-sorted":
      return {
        repoFiles: [
          {
            path: `src/api/multi-${suffix}.ts`,
            content: [
              'import { z } from "../zeta/z.js";',
              'import { a } from "../alpha/a.js";',
              "export const r = z + a;",
            ].join("\n"),
          },
          { path: "src/zeta/z.ts", content: "export const z = 1;\n" },
          { path: "src/alpha/a.ts", content: "export const a = 2;\n" },
        ],
        changedPaths: [`src/api/multi-${suffix}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/alpha", changed: false },
            { id: "src/api", changed: true },
            { id: "src/zeta", changed: false },
          ],
          edges: [
            { from: "src/api", to: "src/alpha" },
            { from: "src/api", to: "src/zeta" },
          ],
        }),
      };
    case "root-dir-normalized":
      return {
        repoFiles: [
          {
            path: `entry-${suffix}.ts`,
            content: `import { util } from "./lib/util.js";\nexport const start = util;\n`,
          },
          { path: "lib/util.ts", content: "export const util = 1;\n" },
        ],
        changedPaths: [`entry-${suffix}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: ".", changed: true },
            { id: "lib", changed: false },
          ],
          edges: [{ from: ".", to: "lib" }],
        }),
      };
    case "backslash-and-dot-prefix-normalized":
      return {
        repoFiles: [
          {
            path: `./src\\web\\page-${suffix}.ts`,
            content: 'import { api } from "../api/client.js";\nexport const p = api;\n',
          },
          { path: "src\\api\\client.ts", content: "export const api = 1;\n" },
        ],
        changedPaths: [`./src\\web\\page-${suffix}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/api", changed: false },
            { id: "src/web", changed: true },
          ],
          edges: [{ from: "src/web", to: "src/api" }],
        }),
      };
    case "empty-changed-list":
      return {
        repoFiles: [
          {
            path: `src/a/f-${suffix}.ts`,
            content: 'import { b } from "../b/g.js";\nexport const a = b;\n',
          },
          { path: "src/b/g.ts", content: "export const b = 1;\n" },
        ],
        changedPaths: [],
        expected: { modules: [], edges: [] },
      };
  }
}

function materializeScopeScenario(plan: GraphScopePlan): {
  repoFiles: Array<RepoFileSnapshot>;
  changedPaths: Array<string>;
  expected: DependencyGraph;
} {
  const s = `v${plan.variant}`;
  switch (plan.kind) {
    case "one-hop-inbound-and-outbound":
      return {
        repoFiles: [
          {
            path: `src/caller/c-${s}.ts`,
            content: `import { mid } from "../core/m-${s}.js";\nexport const c = mid;\n`,
          },
          {
            path: `src/core/m-${s}.ts`,
            content: `import { db } from "../db/d-${s}.js";\nexport const mid = db;\n`,
          },
          { path: `src/db/d-${s}.ts`, content: "export const db = 1;\n" },
        ],
        changedPaths: [`src/core/m-${s}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/caller", changed: false },
            { id: "src/core", changed: true },
            { id: "src/db", changed: false },
          ],
          edges: [
            { from: "src/caller", to: "src/core" },
            { from: "src/core", to: "src/db" },
          ],
        }),
      };
    case "two-hop-excluded":
      return {
        repoFiles: [
          {
            path: `src/entry/e-${s}.ts`,
            content: `import { a } from "../a/a-${s}.js";\nexport const e = a;\n`,
          },
          {
            path: `src/a/a-${s}.ts`,
            content: `import { b } from "../b/b-${s}.js";\nexport const a = b;\n`,
          },
          {
            path: `src/b/b-${s}.ts`,
            content: `import { c } from "../c/c-${s}.js";\nexport const b = c;\n`,
          },
          {
            path: `src/c/c-${s}.ts`,
            content: `import { d } from "../d/d-${s}.js";\nexport const c = d;\n`,
          },
          { path: `src/d/d-${s}.ts`, content: "export const d = 1;\n" },
        ],
        changedPaths: [`src/b/b-${s}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/a", changed: false },
            { id: "src/b", changed: true },
            { id: "src/c", changed: false },
          ],
          edges: [
            { from: "src/a", to: "src/b" },
            { from: "src/b", to: "src/c" },
          ],
        }),
      };
    case "disconnected-unchanged-excluded":
      return {
        repoFiles: [
          { path: `src/changed/x-${s}.ts`, content: "export const x = 1;\n" },
          {
            path: `src/other/y-${s}.ts`,
            content: `import { z } from "../far/z-${s}.js";\nexport const y = z;\n`,
          },
          { path: `src/far/z-${s}.ts`, content: "export const z = 2;\n" },
        ],
        changedPaths: [`src/changed/x-${s}.ts`],
        expected: {
          modules: [{ id: "src/changed", changed: true }],
          edges: [],
        },
      };
    case "multiple-changed-dirs":
      return {
        repoFiles: [
          {
            path: `src/a/a-${s}.ts`,
            content: `import { b } from "../b/b-${s}.js";\nexport const a = b;\n`,
          },
          {
            path: `src/b/b-${s}.ts`,
            content: `import { c } from "../c/c-${s}.js";\nexport const b = c;\n`,
          },
          { path: `src/c/c-${s}.ts`, content: "export const c = 1;\n" },
        ],
        changedPaths: [`src/a/a-${s}.ts`, `src/b/b-${s}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/a", changed: true },
            { id: "src/b", changed: true },
            { id: "src/c", changed: false },
          ],
          edges: [
            { from: "src/a", to: "src/b" },
            { from: "src/b", to: "src/c" },
          ],
        }),
      };
    case "unchanged-neighbor-edge-excluded":
      return {
        repoFiles: [
          {
            path: `src/caller/c-${s}.ts`,
            content: `import { mid } from "../core/m-${s}.js";\nimport { db } from "../db/d-${s}.js";\nexport const c = mid + db;\n`,
          },
          {
            path: `src/core/m-${s}.ts`,
            content: `import { db } from "../db/d-${s}.js";\nexport const mid = db;\n`,
          },
          { path: `src/db/d-${s}.ts`, content: "export const db = 1;\n" },
        ],
        changedPaths: [`src/core/m-${s}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/caller", changed: false },
            { id: "src/core", changed: true },
            { id: "src/db", changed: false },
          ],
          edges: [
            { from: "src/caller", to: "src/core" },
            { from: "src/core", to: "src/db" },
          ],
        }),
      };
  }
}

function materializeLanguageScenario(plan: LanguageCasePlan): {
  repoFiles: Array<RepoFileSnapshot>;
  changedPaths: Array<string>;
  expected: DependencyGraph;
} {
  const s = `v${plan.variant}`;
  switch (plan.kind) {
    case "typescript":
      return {
        repoFiles: [
          {
            path: `src/api/ts-${s}.ts`,
            content: `import type { Token } from "../auth/token.js";\nexport const ok = (t: Token) => t;\n`,
          },
          { path: "src/auth/token.ts", content: "export type Token = string;\n" },
        ],
        changedPaths: [`src/api/ts-${s}.ts`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/api", changed: true },
            { id: "src/auth", changed: false },
          ],
          edges: [{ from: "src/api", to: "src/auth" }],
        }),
      };
    case "tsx":
      return {
        repoFiles: [
          {
            path: `src/ui/card-${s}.tsx`,
            content: `import { Badge } from "../components/Badge";\nexport const Card = () => <div><Badge /></div>;\n`,
          },
          { path: "src/components/Badge.tsx", content: "export const Badge = () => <span />;\n" },
        ],
        changedPaths: [`src/ui/card-${s}.tsx`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/components", changed: false },
            { id: "src/ui", changed: true },
          ],
          edges: [{ from: "src/ui", to: "src/components" }],
        }),
      };
    case "javascript":
      return {
        repoFiles: [
          {
            path: `src/web/app-${s}.mjs`,
            content: `import { fmt } from "../util/format.js";\nexport const out = fmt();\n`,
          },
          { path: "src/util/format.js", content: "export function fmt() { return 'ok'; }\n" },
        ],
        changedPaths: [`src/web/app-${s}.mjs`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/util", changed: false },
            { id: "src/web", changed: true },
          ],
          edges: [{ from: "src/web", to: "src/util" }],
        }),
      };
    case "python-relative":
      return {
        repoFiles: [
          {
            path: `pkg/api/view_${s}.py`,
            content:
              "import os\nfrom ..auth.token import verify\n\ndef handle():\n    return verify()\n",
          },
          { path: "pkg/auth/token.py", content: "def verify():\n    return True\n" },
        ],
        changedPaths: [`pkg/api/view_${s}.py`],
        expected: sortGraphExpected({
          modules: [
            { id: "pkg/api", changed: true },
            { id: "pkg/auth", changed: false },
          ],
          edges: [{ from: "pkg/api", to: "pkg/auth" }],
        }),
      };
    case "python-root-and-escape":
      return {
        repoFiles: [
          {
            path: `pkg/sub/mod_${s}.py`,
            content: [
              "from .. import init_fn",
              "from ...top_pkg.util import top_fn",
              "from ....escape_mod.deep import nope",
              "from ..other.dep import run",
            ].join("\n"),
          },
          { path: "pkg/__init__.py", content: "def init_fn():\n    return 1\n" },
          { path: "pkg/other/dep.py", content: "def run():\n    return 2\n" },
          { path: "top_pkg/util.py", content: "def top_fn():\n    return 3\n" },
          { path: "pkg/escape_mod/deep.py", content: "def nope():\n    return 4\n" },
        ],
        changedPaths: [`pkg/sub/mod_${s}.py`],
        expected: sortGraphExpected({
          modules: [
            { id: "pkg", changed: false },
            { id: "pkg/other", changed: false },
            { id: "pkg/sub", changed: true },
            { id: "top_pkg", changed: false },
          ],
          edges: [
            { from: "pkg/sub", to: "pkg" },
            { from: "pkg/sub", to: "pkg/other" },
            { from: "pkg/sub", to: "top_pkg" },
          ],
        }),
      };
    case "go-package-suffix":
      return {
        repoFiles: [
          {
            path: `cmd/server/main_${s}.go`,
            content: [
              "package main",
              "import (",
              '  "fmt"',
              '  "github.com/example/app/internal/auth"',
              ")",
              "func main() { fmt.Println(auth.Check()) }",
            ].join("\n"),
          },
          {
            path: "internal/auth/check.go",
            content: "package auth\nfunc Check() bool { return true }\n",
          },
        ],
        changedPaths: [`cmd/server/main_${s}.go`],
        expected: sortGraphExpected({
          modules: [
            { id: "cmd/server", changed: true },
            { id: "internal/auth", changed: false },
          ],
          edges: [{ from: "cmd/server", to: "internal/auth" }],
        }),
      };
    case "go-multi-package-longest-suffix":
      return {
        repoFiles: [
          {
            path: "root.go",
            content: "package root\nfunc RootFn() {}\n",
          },
          {
            path: `cmd/app/main_${s}.go`,
            content: [
              "package main",
              "import (",
              '  "github.com/example/app/internal/auth"',
              '  "pkg/util"',
              '  "github.com/example/app/leaf"',
              '  "github.com/example/app/non_go_only"',
              '  "github.com/third/party/unknown"',
              ")",
              "func main() {}",
            ].join("\n"),
          },
          { path: "auth/short.go", content: "package auth\nfunc Short() {}\n" },
          { path: "internal/auth/deep.go", content: "package auth\nfunc Deep() {}\n" },
          { path: "pkg/util/u.go", content: "package util\nfunc U() {}\n" },
          { path: "leaf/l.go", content: "package leaf\nfunc L() {}\n" },
          { path: "non_go_only/readme.ts", content: "export const x = 1;\n" },
        ],
        changedPaths: [`cmd/app/main_${s}.go`],
        expected: sortGraphExpected({
          modules: [
            { id: "cmd/app", changed: true },
            { id: "internal/auth", changed: false },
            { id: "leaf", changed: false },
            { id: "pkg/util", changed: false },
          ],
          edges: [
            { from: "cmd/app", to: "internal/auth" },
            { from: "cmd/app", to: "leaf" },
            { from: "cmd/app", to: "pkg/util" },
          ],
        }),
      };
    case "rust-regex-fallback":
      return {
        repoFiles: [
          {
            path: `src/api/v1/handler_${s}.rs`,
            content: "use std::fmt;\nuse crate::auth::token::verify;\npub fn run() {}\n",
          },
          { path: "src/auth/token.rs", content: "pub fn verify() -> bool { true }\n" },
        ],
        changedPaths: [`src/api/v1/handler_${s}.rs`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/api/v1", changed: true },
            { id: "src/auth", changed: false },
          ],
          edges: [{ from: "src/api/v1", to: "src/auth" }],
        }),
      };
    case "rust-super-and-single-segment":
      return {
        repoFiles: [
          {
            path: `src/api/sub_${s}.rs`,
            content: "use super::shared::helper;\nuse crate::util;\npub fn run() {}\n",
          },
          { path: "src/shared/helper.rs", content: "pub fn help() {}\n" },
          { path: "src/util.rs", content: "pub fn u() {}\n" },
        ],
        changedPaths: [`src/api/sub_${s}.rs`],
        expected: sortGraphExpected({
          modules: [
            { id: "src", changed: false },
            { id: "src/api", changed: true },
            { id: "src/shared", changed: false },
          ],
          edges: [
            { from: "src/api", to: "src" },
            { from: "src/api", to: "src/shared" },
          ],
        }),
      };
    case "unknown-ext-regex-fallback":
      return {
        repoFiles: [
          {
            path: `src/dsl/entry_${s}.custom`,
            content: 'import { x } from "../core/base.custom";\n',
          },
          { path: "src/core/base.custom", content: "export x = 1\n" },
        ],
        changedPaths: [`src/dsl/entry_${s}.custom`],
        expected: sortGraphExpected({
          modules: [
            { id: "src/core", changed: false },
            { id: "src/dsl", changed: true },
          ],
          edges: [{ from: "src/dsl", to: "src/core" }],
        }),
      };
    case "malformed-ts":
      return {
        repoFiles: [
          {
            path: `src/broken/bad-${s}.ts`,
            content: "export function broken( { { { === >>> import from ;;;",
          },
        ],
        changedPaths: [`src/broken/bad-${s}.ts`],
        expected: {
          modules: [{ id: "src/broken", changed: true }],
          edges: [],
        },
      };
    case "empty-file":
      return {
        repoFiles: [{ path: `src/empty/e-${s}.ts`, content: "" }],
        changedPaths: [`src/empty/e-${s}.ts`],
        expected: {
          modules: [{ id: "src/empty", changed: true }],
          edges: [],
        },
      };
  }
}

// Law DG-1: Directory normalization, self-loop/external/unresolved exclusion, deduplication, endpoint integrity.
oracleProperty({
  id: "dep-graph-integrity-and-normalization",
  owns: ["src/core/analyze/dependency-graph.ts"],
  work: { ratio: 5 },
  law: {
    statement:
      "For every repository snapshot and changed included file paths, buildDependencyGraph returns unique normalized directory modules and unique cross-directory edges (from !== to) whose endpoints exist in modules, excluding external and unresolved imports.",
    authority: AUTHORITY_INTEGRITY,
    limits: "Single-repository snapshots with static import specifiers (no tsconfig path aliases).",
  },
  histories: {
    arbitrary: graphIntegrityPlanArb,
    runs: 60,
    fixedSeeds: [42],
    states: [
      "cross-dir-ts-js-ext",
      "cross-dir-ts-index",
      "self-import-excluded",
      "external-and-unresolved-excluded",
      "duplicate-edges-collapsed",
      "multi-outgoing-edges-sorted",
      "root-dir-normalized",
      "backslash-and-dot-prefix-normalized",
      "empty-changed-list",
    ],
    constructed: [
      {
        name: "resolves TS .js extension to .ts target",
        enters: ["cross-dir-ts-js-ext"],
        build: (base): GraphIntegrityPlan => ({ ...base, kind: "cross-dir-ts-js-ext" }),
      },
      {
        name: "resolves directory index import",
        enters: ["cross-dir-ts-index"],
        build: (base): GraphIntegrityPlan => ({ ...base, kind: "cross-dir-ts-index" }),
      },
      {
        name: "excludes same-directory self-import edges",
        enters: ["self-import-excluded"],
        build: (base): GraphIntegrityPlan => ({ ...base, kind: "self-import-excluded" }),
      },
      {
        name: "excludes external packages and unresolved relative imports",
        enters: ["external-and-unresolved-excluded"],
        build: (base): GraphIntegrityPlan => ({
          ...base,
          kind: "external-and-unresolved-excluded",
        }),
      },
      {
        name: "deduplicates multiple imports between same directories",
        enters: ["duplicate-edges-collapsed"],
        build: (base): GraphIntegrityPlan => ({ ...base, kind: "duplicate-edges-collapsed" }),
      },
      {
        name: "sorts multiple outgoing edges from the same module by target",
        enters: ["multi-outgoing-edges-sorted"],
        build: (base): GraphIntegrityPlan => ({ ...base, kind: "multi-outgoing-edges-sorted" }),
      },
      {
        name: "normalizes repository root files to '.' module",
        enters: ["root-dir-normalized"],
        build: (base): GraphIntegrityPlan => ({ ...base, kind: "root-dir-normalized" }),
      },
      {
        name: "normalizes backslashes and leading ./ prefixes",
        enters: ["backslash-and-dot-prefix-normalized"],
        build: (base): GraphIntegrityPlan => ({
          ...base,
          kind: "backslash-and-dot-prefix-normalized",
        }),
      },
      {
        name: "returns empty graph when no included files changed",
        enters: ["empty-changed-list"],
        build: (base): GraphIntegrityPlan => ({ ...base, kind: "empty-changed-list" }),
      },
    ],
  },
  model: (plan) => materializeIntegrityScenario(plan).expected,
  reached: (plan) => [plan.kind],
  driver: (plan, observe) => {
    const scenario = materializeIntegrityScenario(plan);
    try {
      const graph = buildDependencyGraph(scenario.repoFiles, scenario.changedPaths, parser);
      const moduleIds = new Set(graph.modules.map((m) => m.id));
      const uniqueModuleCount = moduleIds.size === graph.modules.length;
      const edgeKeys = new Set(graph.edges.map((e) => `${e.from}->${e.to}`));
      const uniqueEdgeCount = edgeKeys.size === graph.edges.length;
      const noSelfLoops = graph.edges.every((e) => e.from !== e.to);
      const allEndpointsExist = graph.edges.every(
        (e) => moduleIds.has(e.from) && moduleIds.has(e.to),
      );
      observe("graph", {
        graph,
        uniqueModuleCount,
        uniqueEdgeCount,
        noSelfLoops,
        allEndpointsExist,
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "graph", "dep-graph-integrity-and-normalization");
    if (!obs.ok) return obs.result;
    const actual = obs.value as {
      graph: DependencyGraph;
      uniqueModuleCount: boolean;
      uniqueEdgeCount: boolean;
      noSelfLoops: boolean;
      allEndpointsExist: boolean;
    };
    if (
      !actual.uniqueModuleCount ||
      !actual.uniqueEdgeCount ||
      !actual.noSelfLoops ||
      !actual.allEndpointsExist
    ) {
      return violation(
        "graph",
        "dependency graph violated structural invariants (duplicates, self-loop, or dangling edge)",
        "dep-graph-integrity-and-normalization",
        { actual, expected },
      );
    }
    return (
      differs(
        "graph",
        "dep-graph-integrity-and-normalization",
        actual.graph,
        expected,
        "dependency graph differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects self-loop edge on same-directory import",
      law: "dep-graph-integrity-and-normalization",
      history: { constructed: "excludes same-directory self-import edges" },
      driver: (_plan, observe) => {
        observe("graph", {
          graph: {
            modules: [{ id: "src/api", changed: true }],
            edges: [{ from: "src/api", to: "src/api" }],
          },
          uniqueModuleCount: true,
          uniqueEdgeCount: true,
          noSelfLoops: false,
          allEndpointsExist: true,
        });
      },
    },
    {
      name: "rejects external package leaked as a module node",
      law: "dep-graph-integrity-and-normalization",
      history: { constructed: "excludes external packages and unresolved relative imports" },
      driver: (_plan, observe) => {
        observe("graph", {
          graph: {
            modules: [
              { id: "src/api", changed: true },
              { id: "zod", changed: false },
            ],
            edges: [{ from: "src/api", to: "zod" }],
          },
          uniqueModuleCount: true,
          uniqueEdgeCount: true,
          noSelfLoops: true,
          allEndpointsExist: true,
        });
      },
    },
  ],
});

// Law DG-2: Changed-module marking and 1-hop blast-radius scope.
oracleProperty({
  id: "dep-graph-changed-marking-and-one-hop-scope",
  owns: ["src/core/analyze/dependency-graph.ts"],
  law: {
    statement:
      "For every repository snapshot and included changed files, a module has changed === true iff an included changed file is in its directory, and only changed directories plus direct 1-hop neighbors connected by incident edges appear in the graph.",
    authority: AUTHORITY_SCOPE,
    limits: "Directed dependency chains up to 5 directories.",
  },
  histories: {
    arbitrary: graphScopePlanArb,
    runs: 60,
    fixedSeeds: [42],
    states: [
      "one-hop-inbound-and-outbound",
      "two-hop-excluded",
      "disconnected-unchanged-excluded",
      "multiple-changed-dirs",
      "unchanged-neighbor-edge-excluded",
    ],
    constructed: [
      {
        name: "includes inbound and outbound 1-hop neighbors",
        enters: ["one-hop-inbound-and-outbound"],
        build: (base): GraphScopePlan => ({ ...base, kind: "one-hop-inbound-and-outbound" }),
      },
      {
        name: "excludes 2-hop transitive modules",
        enters: ["two-hop-excluded"],
        build: (base): GraphScopePlan => ({ ...base, kind: "two-hop-excluded" }),
      },
      {
        name: "excludes disconnected unchanged directories",
        enters: ["disconnected-unchanged-excluded"],
        build: (base): GraphScopePlan => ({ ...base, kind: "disconnected-unchanged-excluded" }),
      },
      {
        name: "marks all changed directories accurately",
        enters: ["multiple-changed-dirs"],
        build: (base): GraphScopePlan => ({ ...base, kind: "multiple-changed-dirs" }),
      },
      {
        name: "excludes edges strictly between two unchanged neighbors",
        enters: ["unchanged-neighbor-edge-excluded"],
        build: (base): GraphScopePlan => ({ ...base, kind: "unchanged-neighbor-edge-excluded" }),
      },
    ],
  },
  model: (plan) => materializeScopeScenario(plan).expected,
  reached: (plan) => [plan.kind],
  driver: (plan, observe) => {
    const scenario = materializeScopeScenario(plan);
    try {
      const graph = buildDependencyGraph(scenario.repoFiles, scenario.changedPaths, parser);
      observe("scopedGraph", graph);
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "scopedGraph", "dep-graph-changed-marking-and-one-hop-scope");
    if (!obs.ok) return obs.result;
    return (
      differs(
        "scopedGraph",
        "dep-graph-changed-marking-and-one-hop-scope",
        obs.value,
        expected,
        "1-hop dependency graph scope or changed flags differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects 2-hop module leaked into graph",
      law: "dep-graph-changed-marking-and-one-hop-scope",
      history: { constructed: "excludes 2-hop transitive modules" },
      driver: (_plan, observe) => {
        observe("scopedGraph", {
          modules: [
            { id: "src/a", changed: false },
            { id: "src/b", changed: true },
            { id: "src/c", changed: false },
            { id: "src/d", changed: false },
          ],
          edges: [
            { from: "src/a", to: "src/b" },
            { from: "src/b", to: "src/c" },
            { from: "src/c", to: "src/d" },
          ],
        });
      },
    },
  ],
});

// Law DG-3: Multi-language tree-sitter queries, regex fallback, and no-throw on malformed input.
oracleProperty({
  id: "dep-graph-languages-fallback-and-no-throw",
  owns: ["src/core/analyze/dependency-graph.ts"],
  law: {
    statement:
      "For every source file in a tree-sitter supported language (TS/TSX/JS/Python/Go) or regex-fallback language (Rust/unknown), resolved cross-directory imports produce edges, and malformed or empty files never throw.",
    authority: AUTHORITY_LANGUAGES,
    limits:
      "Covers standard static import syntax per language; malformed syntax yields an empty edge set without throwing.",
  },
  histories: {
    arbitrary: languageCasePlanArb,
    runs: 60,
    fixedSeeds: [42],
    states: [
      "typescript",
      "tsx",
      "javascript",
      "python-relative",
      "python-root-and-escape",
      "go-package-suffix",
      "go-multi-package-longest-suffix",
      "rust-regex-fallback",
      "rust-super-and-single-segment",
      "unknown-ext-regex-fallback",
      "malformed-ts",
      "empty-file",
    ],
    constructed: [
      {
        name: "extracts TypeScript type import edge",
        enters: ["typescript"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "typescript" }),
      },
      {
        name: "extracts TSX component import edge",
        enters: ["tsx"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "tsx" }),
      },
      {
        name: "extracts JavaScript ESM import edge",
        enters: ["javascript"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "javascript" }),
      },
      {
        name: "extracts Python relative import edge",
        enters: ["python-relative"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "python-relative" }),
      },
      {
        name: "handles Python root-relative and parent-escape imports safely",
        enters: ["python-root-and-escape"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "python-root-and-escape" }),
      },
      {
        name: "extracts Go package suffix import edge",
        enters: ["go-package-suffix"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "go-package-suffix" }),
      },
      {
        name: "prefers longest matching Go package directory and ignores root/non-Go files",
        enters: ["go-multi-package-longest-suffix"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "go-multi-package-longest-suffix" }),
      },
      {
        name: "extracts Rust crate import via regex fallback",
        enters: ["rust-regex-fallback"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "rust-regex-fallback" }),
      },
      {
        name: "extracts Rust super and single-segment crate imports via regex fallback",
        enters: ["rust-super-and-single-segment"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "rust-super-and-single-segment" }),
      },
      {
        name: "extracts unknown extension import via regex fallback",
        enters: ["unknown-ext-regex-fallback"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "unknown-ext-regex-fallback" }),
      },
      {
        name: "does not throw on malformed TypeScript syntax",
        enters: ["malformed-ts"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "malformed-ts" }),
      },
      {
        name: "does not throw on empty file",
        enters: ["empty-file"],
        build: (base): LanguageCasePlan => ({ ...base, kind: "empty-file" }),
      },
    ],
  },
  model: (plan) => materializeLanguageScenario(plan).expected,
  reached: (plan) => [plan.kind],
  driver: (plan, observe) => {
    const scenario = materializeLanguageScenario(plan);
    try {
      const graph = buildDependencyGraph(scenario.repoFiles, scenario.changedPaths, parser);
      observe("langGraph", graph);
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "langGraph", "dep-graph-languages-fallback-and-no-throw");
    if (!obs.ok) return obs.result;
    return (
      differs(
        "langGraph",
        "dep-graph-languages-fallback-and-no-throw",
        obs.value,
        expected,
        "language import extraction differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects thrown error on malformed TypeScript file",
      law: "dep-graph-languages-fallback-and-no-throw",
      history: { constructed: "does not throw on malformed TypeScript syntax" },
      driver: (_plan, observe) => {
        observe("threw", "SyntaxError: unexpected token");
      },
    },
  ],
});

// Law DG-4: Determinism and input-order invariance with UTF-16 sorted output.
oracleProperty({
  id: "dep-graph-deterministic-and-order-independent",
  owns: ["src/core/analyze/dependency-graph.ts"],
  law: {
    statement:
      "For every repository snapshot and changed-file list, buildDependencyGraph is deterministic across repeated calls and returns identical UTF-16 sorted modules and edges regardless of input file order.",
    authority: AUTHORITY_DETERMINISM,
    limits: "Tests reverse and rotate permutations of combined multi-directory repositories.",
  },
  histories: {
    arbitrary: permutationPlanArb,
    runs: 60,
    fixedSeeds: [42],
    states: ["perm-reverse", "perm-rotate"],
    constructed: [
      {
        name: "reversing repoFiles and changedPaths preserves DependencyGraph",
        enters: ["perm-reverse"],
        build: (base): PermutationPlan => ({ ...base, permutation: "reverse" }),
      },
      {
        name: "rotating repoFiles and changedPaths preserves DependencyGraph",
        enters: ["perm-rotate"],
        build: (base): PermutationPlan => ({ ...base, permutation: "rotate" }),
      },
    ],
  },
  model: () => ({ deterministic: true, orderIndependent: true }),
  reached: (plan) => [`perm-${plan.permutation}`],
  driver: (plan, observe) => {
    const s1 = materializeScopeScenario({ kind: plan.scopeKind, variant: 1 });
    const s2 = materializeLanguageScenario({ kind: plan.languageKind, variant: 2 });

    const seen = new Set<string>();
    const repoFiles: Array<RepoFileSnapshot> = [];
    for (const file of [...s1.repoFiles, ...s2.repoFiles]) {
      if (!seen.has(file.path)) {
        seen.add(file.path);
        repoFiles.push(file);
      }
    }
    const changedPaths = [...new Set([...s1.changedPaths, ...s2.changedPaths])];
    const permFiles =
      plan.permutation === "reverse"
        ? [...repoFiles].reverse()
        : repoFiles.length <= 1
          ? [...repoFiles]
          : [...repoFiles.slice(1), repoFiles[0] as RepoFileSnapshot];
    const permChanged =
      plan.permutation === "reverse"
        ? [...changedPaths].reverse()
        : changedPaths.length <= 1
          ? [...changedPaths]
          : [...changedPaths.slice(1), changedPaths[0] as string];

    try {
      const first = buildDependencyGraph(repoFiles, changedPaths, parser);
      const second = buildDependencyGraph(repoFiles, changedPaths, parser);
      const permuted = buildDependencyGraph(permFiles, permChanged, parser);
      const modulesSorted = first.modules.every(
        (m, idx) => idx === 0 || (first.modules[idx - 1]?.id ?? "") < m.id,
      );
      const edgesSorted = first.edges.every((e, idx) => {
        if (idx === 0) return true;
        const prev = first.edges[idx - 1];
        if (!prev) return true;
        return prev.from < e.from || (prev.from === e.from && prev.to < e.to);
      });
      observe("comparison", { first, second, permuted, modulesSorted, edgesSorted });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations) => {
    const obs = getObs(observations, "comparison", "dep-graph-deterministic-and-order-independent");
    if (!obs.ok) return obs.result;
    const actual = obs.value as {
      first: DependencyGraph;
      second: DependencyGraph;
      permuted: DependencyGraph;
      modulesSorted: boolean;
      edgesSorted: boolean;
    };
    if (!actual.modulesSorted || !actual.edgesSorted) {
      return violation(
        "comparison",
        "DependencyGraph modules or edges were not strictly UTF-16 sorted",
        "dep-graph-deterministic-and-order-independent",
        { actual: actual.first, expected: "UTF-16 sorted modules and edges" },
      );
    }
    const repeatDiff = differs(
      "comparison",
      "dep-graph-deterministic-and-order-independent",
      actual.second,
      actual.first,
      "repeated calls returned different DependencyGraph",
    );
    if (repeatDiff !== undefined) return repeatDiff;
    return (
      differs(
        "comparison",
        "dep-graph-deterministic-and-order-independent",
        actual.permuted,
        actual.first,
        "permuting repoFiles altered DependencyGraph",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects order-dependent DependencyGraph output",
      law: "dep-graph-deterministic-and-order-independent",
      history: { constructed: "reversing repoFiles and changedPaths preserves DependencyGraph" },
      driver: (_plan, observe) => {
        observe("comparison", {
          first: { modules: [{ id: "src/a", changed: true }], edges: [] },
          second: { modules: [{ id: "src/a", changed: true }], edges: [] },
          permuted: { modules: [{ id: "src/b", changed: true }], edges: [] },
          modulesSorted: true,
          edgesSorted: true,
        });
      },
    },
  ],
});
