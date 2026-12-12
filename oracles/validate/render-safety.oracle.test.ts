/**
 * This oracle owns the rendering safety and board-construction boundary: HTML entity escaping
 * (`escapeHtml`), strict Mermaid diagram validation and sanitization (`sanitizeMermaid`), and
 * deterministic board assembly with forced facts-only degradation (`buildBoard`), checked on their
 * return values. It owns `src/core/render/sanitize.ts` and `src/core/render/build-board.ts`.
 *
 * ```ts
 * escapeHtml('<script>alert("x")</script>')
 * // → "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"
 *
 * sanitizeMermaid("flowchart LR\n  A --> B")
 * // → { ok: true, diagram: "flowchart LR\n  A --> B" }
 *
 * sanitizeMermaid("%%{init: {'securityLevel':'loose'}}%%\nflowchart LR\n  A --> B")
 * // → { ok: false, reason: ... } (rejects directive overrides, click handlers, javascript:/data: URLs, HTML tags)
 *
 * buildBoard({ facts: truncatedFacts, narrative, clock, generation })
 * // → Board { degraded: true, narrative: null, generation: { mode: "facts-only", ... }, generatedAt: clock.now().toISOString() }
 * ```
 *
 * LLM-authored summaries and Mermaid diagrams come from untrusted PR context and model output.
 * Missing a single HTML quote escape enables attribute injection; allowing `%%{init:...}%%`
 * directives or `click` handlers inside Mermaid bypasses `securityLevel: 'strict'`; and letting a
 * truncated PR retain a partial AI narrative violates the facts-only degradation guarantee.
 *
 * Three guards govern this boundary: single-pass escaping of `&`, `<`, `>`, `"`, and `'` in
 * `escapeHtml`, allowlist diagram-type + denylist payload validation in `sanitizeMermaid` (with
 * `\r\n` normalization and multi-line structure requirement), and deterministic `Board` assembly
 * in `buildBoard` using `clock.now().toISOString()` and enforcing `degraded: true` / `narrative: null`
 * / `mode: "facts-only"` whenever `facts.stats.truncated` is true or `narrative` is null.
 *
 * For every arbitrary string, `escapeHtml(text)` replaces every `&`, `<`, `>`, `"`, and `'` with
 * its HTML entity so the output matches the exact entity mapping, never contains unescaped tag
 * delimiters or quotes, and is deterministic (docs/DEVELOPMENT.md §3.1; Decision by Kei-naga
 * (GitHub Kei-naga), 2026-12-11).
 *
 * For every candidate Mermaid string, `sanitizeMermaid(source)` returns `{ ok: true, diagram }`
 * iff the normalized diagram starts (after optional non-directive `%%` comments) with an allowed
 * safe diagram type (`flowchart`, `graph`, `sequenceDiagram`, `stateDiagram`, `stateDiagram-v2`,
 * `classDiagram`, `erDiagram`), contains at least one body line, and contains no `%%{` directive
 * override, `click` handler, `javascript:`/`vbscript:`/`data:` URL, or raw HTML script/iframe/svg/
 * event attribute; otherwise it returns `{ ok: false, reason }` with a non-empty reason without
 * throwing (docs/DEVELOPMENT.md §3.1; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * For every valid `Facts`, `Clock`, and optional `Narrative`, `buildBoard(options)` returns a
 * `Board` whose `generatedAt` equals `clock.now().toISOString()`, and whenever
 * `facts.stats.truncated` is true or `narrative` is null, sets `degraded: true`, `narrative: null`,
 * `generation: { mode: "facts-only", generator }`, and a non-empty `degradedReason`; otherwise sets
 * `degraded: false`, preserves `narrative` and `generation`, and omits `degradedReason`
 * (docs/DEVELOPMENT.md §3.1 and §4.1; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * The model computes expected escaped strings, Mermaid acceptance verdicts, and exact `Board`
 * structures directly from pure plans without calling production helpers. Constructed histories
 * cover every HTML special character, every allowed Mermaid diagram type, CRLF normalization,
 * comments vs `%%{` directives, every forbidden Mermaid payload class, and all `buildBoard`
 * normal/truncated/null-narrative/custom-reason combinations.
 *
 * Limits: ASCII and Unicode BMP strings for HTML escaping; representative Mermaid diagrams up to
 * 6 lines; valid `Facts` and `Narrative` fixtures for `buildBoard`.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { buildBoard, escapeHtml, sanitizeMermaid } from "../../src/core/render/index.js";
import type { Facts, GenerationInfo, Narrative } from "../../src/core/schemas/index.js";
import { FixedClock } from "../../tests/support/fakes/fixed-clock.js";

const AUTHORITY_ESCAPE =
  "docs/DEVELOPMENT.md §3.1; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: escapeHtml deterministically escapes &, <, >, double-quote, and single-quote";
const AUTHORITY_MERMAID =
  "docs/DEVELOPMENT.md §3.1; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: sanitizeMermaid allows only safe diagram types with body content and rejects directive overrides, click handlers, dangerous URLs, and raw HTML script/event payloads without throwing";
const AUTHORITY_BUILD_BOARD =
  "docs/DEVELOPMENT.md §3.1 and §4.1; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: buildBoard timestamps with clock.now().toISOString() and forces facts-only degraded board whenever facts.stats.truncated is true or narrative is null";

type AllowedDiagramHeader =
  | "flowchart LR"
  | "graph TD"
  | "sequenceDiagram"
  | "stateDiagram"
  | "stateDiagram-v2"
  | "classDiagram"
  | "erDiagram";

type MermaidCaseKind =
  | "valid-basic"
  | "valid-with-comment-and-crlf"
  | "valid-with-data-label"
  | "reject-empty"
  | "reject-header-only"
  | "reject-unsupported-type"
  | "reject-directive-override"
  | "reject-click-handler"
  | "reject-semicolon-click"
  | "reject-cr-click"
  | "reject-javascript-url"
  | "reject-vbscript-url"
  | "reject-data-url"
  | "reject-script-tag"
  | "reject-iframe-tag"
  | "reject-svg-tag"
  | "reject-event-attr";

interface MermaidPlan {
  kind: MermaidCaseKind;
  header: AllowedDiagramHeader;
  nodeId: number;
}

interface BuildBoardPlan {
  truncated: boolean;
  hasNarrative: boolean;
  mode: "auto" | "manual";
  hasModel: boolean;
  hasCustomDegradedReason: boolean;
  epochMs: number;
}

const allowedHeaderArbitrary: fc.Arbitrary<AllowedDiagramHeader> = fc.constantFrom(
  "flowchart LR" as const,
  "graph TD" as const,
  "sequenceDiagram" as const,
  "stateDiagram" as const,
  "stateDiagram-v2" as const,
  "classDiagram" as const,
  "erDiagram" as const,
);

const mermaidCaseKindArbitrary: fc.Arbitrary<MermaidCaseKind> = fc.constantFrom(
  "valid-basic" as const,
  "valid-with-comment-and-crlf" as const,
  "valid-with-data-label" as const,
  "reject-empty" as const,
  "reject-header-only" as const,
  "reject-unsupported-type" as const,
  "reject-directive-override" as const,
  "reject-click-handler" as const,
  "reject-semicolon-click" as const,
  "reject-cr-click" as const,
  "reject-javascript-url" as const,
  "reject-vbscript-url" as const,
  "reject-data-url" as const,
  "reject-script-tag" as const,
  "reject-iframe-tag" as const,
  "reject-svg-tag" as const,
  "reject-event-attr" as const,
);

const mermaidPlanArbitrary: fc.Arbitrary<MermaidPlan> = fc.record({
  kind: mermaidCaseKindArbitrary,
  header: allowedHeaderArbitrary,
  nodeId: fc.integer({ min: 1, max: 50 }),
});

const buildBoardPlanArbitrary: fc.Arbitrary<BuildBoardPlan> = fc.record({
  truncated: fc.boolean(),
  hasNarrative: fc.boolean(),
  mode: fc.constantFrom("auto" as const, "manual" as const),
  hasModel: fc.boolean(),
  hasCustomDegradedReason: fc.boolean(),
  epochMs: fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
});

function referenceEscapeHtml(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&#39;";
    else out += ch;
  }
  return out;
}

function materializeMermaid(plan: MermaidPlan): {
  source: string;
  expectedOk: boolean;
  expectedDiagram: string | null;
} {
  const n = plan.nodeId;
  const body = `  Node${n} --> Target${n}`;
  switch (plan.kind) {
    case "valid-basic": {
      const diagram = `${plan.header}\n${body}`;
      return { source: diagram, expectedOk: true, expectedDiagram: diagram };
    }
    case "valid-with-comment-and-crlf": {
      const source = `  %% harmless comment\r\n${plan.header}\r\n${body}\r\n`;
      const expectedDiagram = `%% harmless comment\n${plan.header}\n${body}`;
      return { source, expectedOk: true, expectedDiagram };
    }
    case "valid-with-data-label": {
      const diagram = `${plan.header}\n  Node${n}["Load data: from cache"] --> Target${n}`;
      return { source: diagram, expectedOk: true, expectedDiagram: diagram };
    }
    case "reject-empty":
      return { source: "   \r\n  ", expectedOk: false, expectedDiagram: null };
    case "reject-header-only":
      return {
        source: `${plan.header}\n\n%% only comment`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-unsupported-type":
      return {
        source: `gantt\n  section S${n}\n  Task :a1, 2026-01-01, 1d`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-directive-override":
      return {
        source: `%%{init: {'securityLevel': 'loose'}}%%\n${plan.header}\n${body}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-click-handler":
      return {
        source: `${plan.header}\n${body}\n  click Node${n} callback`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-semicolon-click":
      return {
        source: `${plan.header}\n${body}; click Node${n} href "https://evil.example"`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-cr-click":
      return {
        source: `${plan.header}\r click Node${n} callback\n${body}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-javascript-url":
      return {
        source: `${plan.header}\n  Node${n}["javascript:alert(1)"] --> Target${n}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-vbscript-url":
      return {
        source: `${plan.header}\n  Node${n}["vbscript:msgbox(1)"] --> Target${n}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-data-url":
      return {
        source:
          n % 2 === 0
            ? `${plan.header}\n  Node${n}["data:text/html,evil"] --> Target${n}`
            : `${plan.header}\n  Node${n}["data:;base64,PHNjcmlwdD4="] --> Target${n}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-script-tag":
      return {
        source: `${plan.header}\n  Node${n}["<script>alert(1)</script>"] --> Target${n}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-iframe-tag":
      return {
        source: `${plan.header}\n  Node${n}["<iframe src=x>"] --> Target${n}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-svg-tag":
      return {
        source: `${plan.header}\n  Node${n}["<svg onload=x>"] --> Target${n}`,
        expectedOk: false,
        expectedDiagram: null,
      };
    case "reject-event-attr":
      return {
        source: `${plan.header}\n  Node${n}["<img onerror=alert(1)>"] --> Target${n}`,
        expectedOk: false,
        expectedDiagram: null,
      };
  }
}

function makeSampleFacts(truncated: boolean): Facts {
  return {
    schemaVersion: 1,
    pr: {
      repo: "example/app",
      number: 10,
      title: "Render board HTML",
      body: "Adds board renderer",
      baseSha: "aaaa111",
      headSha: "bbbb222",
    },
    files: [
      {
        path: "src/render.ts",
        status: "added",
        additions: truncated ? 25_000 : 40,
        deletions: 0,
        classification: "included",
        changedLineRanges: [{ start: 1, end: 40 }],
      },
    ],
    risks: [],
    stats: {
      totalFiles: 1,
      includedFiles: 1,
      excludedFiles: 0,
      totalAdditions: truncated ? 25_000 : 40,
      totalDeletions: 0,
      truncated,
    },
  };
}

function makeSampleNarrative(): Narrative {
  return {
    schemaVersion: 1,
    summary: {
      why: "Provide readable PR overview",
      approach: "Render self-contained HTML",
      what: "Adds renderBoardHtml",
      userImpact: { hasImpact: false, description: "New internal board view" },
      evidence: [{ path: "src/render.ts", startLine: 1, endLine: 40 }],
    },
    asIsToBe: [
      {
        topic: "Board rendering",
        asIs: "No HTML board renderer existed.",
        toBe: "Renders a self-contained HTML board from facts and narrative.",
        evidence: [{ path: "src/render.ts", startLine: 1, endLine: 40 }],
      },
    ],
    discrepancies: { undocumentedChanges: [], unimplementedClaims: [] },
    readingGuide: {
      mustRead: [{ path: "src/render.ts", reason: "Board template implementation" }],
      fileSummaries: [{ path: "src/render.ts", summary: "Renders board HTML" }],
    },
    risks: [],
  };
}

function getObs(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
  lawName: string,
): { ok: true; value: unknown } | { ok: false; result: ReturnType<typeof violation> } {
  const threw = observations.find((entry) => entry.checkpoint === "threw");
  if (threw !== undefined) {
    return {
      ok: false,
      result: violation("threw", `production threw: ${String(threw.value)}`, lawName, {
        actual: threw.value,
        expected: null,
      }),
    };
  }
  const found = observations.find((entry) => entry.checkpoint === checkpoint);
  if (found === undefined) {
    return {
      ok: false,
      result: violation(checkpoint, `missing ${checkpoint} observation`, lawName, {
        actual: undefined,
        expected: "present",
      }),
    };
  }
  return { ok: true, value: found.value };
}

// Law 1: Complete, deterministic HTML escaping of all five special characters.
oracleProperty({
  id: "render-escape-html-safety",
  owns: ["src/core/render/sanitize.ts"],
  law: {
    statement:
      "For every string, escapeHtml(text) replaces every &, <, >, double-quote, and single-quote with its HTML entity so the output equals the exact entity mapping, never contains unescaped HTML tag delimiters or quotes, and is deterministic.",
    authority: AUTHORITY_ESCAPE,
    limits: "Arbitrary strings generated over binary code points and representative XSS payloads.",
  },
  histories: {
    arbitrary: fc.string({ unit: "binary", minLength: 0, maxLength: 60 }),
    runs: 100,
    fixedSeeds: [42],
    states: ["empty-string", "xss-script-payload", "all-five-html-chars", "plain-safe-text"],
    constructed: [
      {
        name: "empty string returns empty string",
        enters: ["empty-string"],
        build: () => "",
      },
      {
        name: "escapes script tag and quotes",
        enters: ["xss-script-payload"],
        build: () => `<script>alert("xss" & '1')</script>`,
      },
      {
        name: "escapes all five special characters together",
        enters: ["all-five-html-chars"],
        build: () => `& < > " '`,
      },
      {
        name: "preserves plain safe text unchanged",
        enters: ["plain-safe-text"],
        build: () => "PR-Storyboard 123 safe_text",
      },
    ],
  },
  model: (text) => ({ escaped: referenceEscapeHtml(text) }),
  reached: (text) => {
    const states: Array<string> = [];
    if (text.length === 0) states.push("empty-string");
    if (text.includes("<script>")) states.push("xss-script-payload");
    if (
      text.includes("&") &&
      text.includes("<") &&
      text.includes(">") &&
      text.includes('"') &&
      text.includes("'")
    ) {
      states.push("all-five-html-chars");
    }
    if (text.length > 0 && !/[&<>"']/.test(text)) states.push("plain-safe-text");
    return states;
  },
  driver: (text, observe) => {
    try {
      const first = escapeHtml(text);
      const second = escapeHtml(text);
      observe("escaped", { first, second });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_text, observations, expected) => {
    const obs = getObs(observations, "escaped", "render-escape-html-safety");
    if (!obs.ok) return obs.result;
    const actual = obs.value as { first: unknown; second: unknown };
    const detDiff = differs(
      "escaped",
      "render-escape-html-safety",
      actual.second,
      actual.first,
      "escapeHtml was not deterministic",
    );
    if (detDiff !== undefined) return detDiff;
    return (
      differs(
        "escaped",
        "render-escape-html-safety",
        actual.first,
        expected.escaped,
        "escapeHtml output differed from entity specification",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects unescaped script tag",
      law: "render-escape-html-safety",
      history: { constructed: "escapes script tag and quotes" },
      driver: (text, observe) => {
        observe("escaped", { first: text, second: text });
      },
    },
  ],
});

// Law 2: Mermaid allowlist & dangerous-payload rejection without throwing.
oracleProperty({
  id: "render-sanitize-mermaid-safety",
  owns: ["src/core/render/sanitize.ts"],
  law: {
    statement:
      "For every candidate Mermaid string, sanitizeMermaid(source) accepts only normalized diagrams starting with an allowed safe diagram type and non-empty body that contain no %%{ directive override, click handler, javascript:/vbscript:/data: URL, or raw HTML script/iframe/svg/event payload, and rejects all others with { ok: false, reason } without throwing.",
    authority: AUTHORITY_MERMAID,
    limits: "Seven safe diagram types and representative unsafe injection patterns.",
  },
  histories: {
    arbitrary: mermaidPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "mmd-valid-basic",
      "mmd-valid-with-comment-and-crlf",
      "mmd-valid-with-data-label",
      "mmd-reject-empty",
      "mmd-reject-header-only",
      "mmd-reject-unsupported-type",
      "mmd-reject-directive-override",
      "mmd-reject-click-handler",
      "mmd-reject-semicolon-click",
      "mmd-reject-cr-click",
      "mmd-reject-javascript-url",
      "mmd-reject-vbscript-url",
      "mmd-reject-data-url",
      "mmd-reject-script-tag",
      "mmd-reject-iframe-tag",
      "mmd-reject-svg-tag",
      "mmd-reject-event-attr",
    ],
    constructed: (
      [
        "valid-basic",
        "valid-with-comment-and-crlf",
        "valid-with-data-label",
        "reject-empty",
        "reject-header-only",
        "reject-unsupported-type",
        "reject-directive-override",
        "reject-click-handler",
        "reject-semicolon-click",
        "reject-cr-click",
        "reject-javascript-url",
        "reject-vbscript-url",
        "reject-data-url",
        "reject-script-tag",
        "reject-iframe-tag",
        "reject-svg-tag",
        "reject-event-attr",
      ] as const
    ).map((kind) => ({
      name: `mermaid handles ${kind}`,
      enters: [`mmd-${kind}`],
      build: (base: MermaidPlan): MermaidPlan => ({ ...base, kind }),
    })),
  },
  model: (plan) => {
    const materialized = materializeMermaid(plan);
    return {
      expectedOk: materialized.expectedOk,
      expectedDiagram: materialized.expectedDiagram,
    };
  },
  reached: (plan) => [`mmd-${plan.kind}`],
  driver: (plan, observe) => {
    const { source } = materializeMermaid(plan);
    try {
      observe("result", sanitizeMermaid(source));
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "result", "render-sanitize-mermaid-safety");
    if (!obs.ok) return obs.result;
    const raw = obs.value;
    if (raw === null || typeof raw !== "object") {
      return violation(
        "result",
        "sanitizeMermaid must return a structured result object",
        "render-sanitize-mermaid-safety",
        { actual: raw, expected: expected.expectedOk ? { ok: true } : { ok: false } },
      );
    }
    const actual = raw as { ok?: unknown; diagram?: unknown; reason?: unknown };
    if (expected.expectedOk) {
      return (
        differs(
          "result",
          "render-sanitize-mermaid-safety",
          actual,
          { ok: true, diagram: expected.expectedDiagram },
          "valid Mermaid diagram was rejected or altered",
        ) ?? pass
      );
    }
    if (
      actual.ok !== false ||
      typeof actual.reason !== "string" ||
      actual.reason.trim().length === 0
    ) {
      return violation(
        "result",
        "unsafe or malformed Mermaid diagram was not rejected with non-empty reason",
        "render-sanitize-mermaid-safety",
        { actual, expected: { ok: false, reason: "non-empty string" } },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: "rejects accepting %%{init}%% directive override",
      law: "render-sanitize-mermaid-safety",
      history: { constructed: "mermaid handles reject-directive-override" },
      driver: (_plan, observe) => {
        observe("result", { ok: true, diagram: "flowchart LR\n A-->B" });
      },
    },
    {
      name: "rejects accepting semicolon-delimited click directive",
      law: "render-sanitize-mermaid-safety",
      history: { constructed: "mermaid handles reject-semicolon-click" },
      driver: (_plan, observe) => {
        observe("result", {
          ok: true,
          diagram: 'graph TD\nA-->B; click A href "https://evil.example"',
        });
      },
    },
  ],
});

// Law 3: Deterministic Board assembly with forced facts-only degradation.
oracleProperty({
  id: "render-build-board-degradation",
  owns: ["src/core/render/build-board.ts"],
  law: {
    statement:
      "For every valid Facts, Clock, and optional Narrative, buildBoard(options) stamps generatedAt from clock.now().toISOString(), and whenever facts.stats.truncated is true or narrative is null sets degraded: true, narrative: null, generation.mode: 'facts-only', and a non-empty degradedReason; otherwise sets degraded: false and preserves narrative and generation.",
    authority: AUTHORITY_BUILD_BOARD,
    limits: "Valid Facts and Narrative payloads with FixedClock timestamps.",
  },
  histories: {
    arbitrary: buildBoardPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "board-normal-with-model",
      "board-normal-without-model",
      "board-truncated-strips-narrative",
      "board-null-narrative-degraded",
      "board-custom-degraded-reason",
    ],
    constructed: [
      {
        name: "normal board with narrative and model",
        enters: ["board-normal-with-model"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: false,
          hasNarrative: true,
          hasModel: true,
        }),
      },
      {
        name: "normal board with narrative and no model",
        enters: ["board-normal-without-model"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: false,
          hasNarrative: true,
          hasModel: false,
        }),
      },
      {
        name: "truncated facts force degraded facts-only even when narrative is passed",
        enters: ["board-truncated-strips-narrative"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: true,
          hasNarrative: true,
          hasCustomDegradedReason: false,
        }),
      },
      {
        name: "null narrative produces degraded facts-only board",
        enters: ["board-null-narrative-degraded"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: false,
          hasNarrative: false,
          hasCustomDegradedReason: false,
        }),
      },
      {
        name: "custom degradedReason is preserved when degraded",
        enters: ["board-custom-degraded-reason"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: true,
          hasNarrative: false,
          hasCustomDegradedReason: true,
        }),
      },
    ],
  },
  model: (plan) => {
    const degraded = plan.truncated || !plan.hasNarrative;
    const expectedGeneration: GenerationInfo = degraded
      ? { mode: "facts-only", generator: "pr-storyboard-cli" }
      : {
          mode: plan.mode,
          generator: "pr-storyboard-cli",
          ...(plan.hasModel ? { model: "claude-sonnet" } : {}),
        };
    return {
      schemaVersion: 1,
      generatedAt: new Date(plan.epochMs).toISOString(),
      degraded,
      hasNarrativeOutput: !degraded,
      generation: expectedGeneration,
      hasCustomReason: degraded && plan.hasCustomDegradedReason,
    };
  },
  reached: (plan) => {
    const states: Array<string> = [];
    if (!plan.truncated && plan.hasNarrative && plan.hasModel) {
      states.push("board-normal-with-model");
    }
    if (!plan.truncated && plan.hasNarrative && !plan.hasModel) {
      states.push("board-normal-without-model");
    }
    if (plan.truncated && plan.hasNarrative) {
      states.push("board-truncated-strips-narrative");
    }
    if (!plan.truncated && !plan.hasNarrative) {
      states.push("board-null-narrative-degraded");
    }
    if ((plan.truncated || !plan.hasNarrative) && plan.hasCustomDegradedReason) {
      states.push("board-custom-degraded-reason");
    }
    return states;
  },
  driver: (plan, observe) => {
    const facts = makeSampleFacts(plan.truncated);
    const narrative = plan.hasNarrative ? makeSampleNarrative() : null;
    const clock = new FixedClock(new Date(plan.epochMs));
    const generation: GenerationInfo = {
      mode: plan.mode,
      generator: "pr-storyboard-cli",
      ...(plan.hasModel ? { model: "claude-sonnet" } : {}),
    };
    try {
      const board = buildBoard({
        facts,
        narrative,
        clock,
        generation,
        ...(plan.hasCustomDegradedReason ? { degradedReason: "Custom limit exceeded" } : {}),
      });
      observe("board", {
        schemaVersion: board.schemaVersion,
        generatedAt: board.generatedAt,
        degraded: board.degraded,
        hasNarrativeOutput: board.narrative !== null,
        generation: board.generation,
        hasDegradedReasonKey: "degradedReason" in board,
        degradedReason: board.degradedReason ?? null,
        factsMatches: board.facts.pr.number === facts.pr.number,
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "board", "render-build-board-degradation");
    if (!obs.ok) return obs.result;
    const actual = obs.value as {
      schemaVersion: unknown;
      generatedAt: unknown;
      degraded: unknown;
      hasNarrativeOutput: unknown;
      generation: unknown;
      hasDegradedReasonKey: boolean;
      degradedReason: unknown;
      factsMatches: boolean;
    };

    if (!actual.factsMatches) {
      return violation(
        "board",
        "board.facts did not match input facts",
        "render-build-board-degradation",
        {
          actual,
          expected,
        },
      );
    }
    if (expected.degraded) {
      if (typeof actual.degradedReason !== "string" || actual.degradedReason.trim().length === 0) {
        return violation(
          "board",
          "degraded board must include non-empty degradedReason",
          "render-build-board-degradation",
          { actual, expected },
        );
      }
      if (expected.hasCustomReason && actual.degradedReason !== "Custom limit exceeded") {
        return violation(
          "board",
          "custom degradedReason was not preserved",
          "render-build-board-degradation",
          { actual: actual.degradedReason, expected: "Custom limit exceeded" },
        );
      }
    } else if (actual.hasDegradedReasonKey) {
      return violation(
        "board",
        "non-degraded board must omit degradedReason",
        "render-build-board-degradation",
        { actual, expected },
      );
    }

    return (
      differs(
        "board",
        "render-build-board-degradation",
        {
          schemaVersion: actual.schemaVersion,
          generatedAt: actual.generatedAt,
          degraded: actual.degraded,
          hasNarrativeOutput: actual.hasNarrativeOutput,
          generation: actual.generation,
        },
        {
          schemaVersion: expected.schemaVersion,
          generatedAt: expected.generatedAt,
          degraded: expected.degraded,
          hasNarrativeOutput: expected.hasNarrativeOutput,
          generation: expected.generation,
        },
        "built board fields differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects keeping narrative on truncated PR",
      law: "render-build-board-degradation",
      history: {
        constructed: "truncated facts force degraded facts-only even when narrative is passed",
      },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "board" && entry.value && typeof entry.value === "object"
            ? {
                ...entry,
                value: {
                  ...(entry.value as Record<string, unknown>),
                  degraded: false,
                  hasNarrativeOutput: true,
                },
              }
            : entry,
        ),
    },
  ],
});
