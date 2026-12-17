/**
 * This oracle owns the rendering safety and board-construction boundary: HTML/SVG entity escaping
 * (`escapeHtml`), safe external URL filtering (`isSafeHttpUrl`), and deterministic board assembly
 * with forced facts-only degradation (`buildBoard`), checked on their return values. It owns
 * `src/core/render/sanitize.ts` and `src/core/render/build-board.ts`.
 *
 * ```ts
 * escapeHtml('<script>alert("x")</script>')
 * // → "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"
 *
 * isSafeHttpUrl("https://github.com/example/app/pull/42")
 * // → true (accepts only http:// and https:// with a valid host)
 *
 * isSafeHttpUrl("javascript:alert(1)")
 * // → false (rejects undefined, dangerous schemes, protocol-relative, bare, hostless, and malformed URLs)
 *
 * buildBoard({ facts: truncatedFacts, narrative, clock, generation })
 * // → Board { degraded: true, narrative: null, generation: { mode: "facts-only", ... }, generatedAt: clock.now().toISOString() }
 * ```
 *
 * PR metadata and AI-authored narrative text come from untrusted PR context and model output.
 * Missing a single HTML quote escape enables attribute injection across HTML and inline SVG;
 * accepting `javascript:`, `data:`, or leading-whitespace URLs enables clickable XSS links on the
 * PR header; and letting a truncated PR retain a partial AI narrative violates the facts-only
 * degradation guarantee.
 *
 * Three guards govern this boundary: single-pass escaping of `&`, `<`, `>`, `"`, and `'` in
 * `escapeHtml`, strict `http://`/`https://` scheme-plus-valid-host validation in `isSafeHttpUrl`,
 * and deterministic `Board` assembly in `buildBoard` using `clock.now().toISOString()` and
 * enforcing `degraded: true` / `narrative: null` / `mode: "facts-only"` whenever
 * `facts.stats.truncated` is true or `narrative` is null.
 *
 * For every arbitrary string, `escapeHtml(text)` replaces every `&`, `<`, `>`, `"`, and `'` with
 * its HTML entity so the output matches the exact entity mapping, never contains unescaped tag
 * delimiters or quotes, and is deterministic (docs/adr/0003-untrusted-ai-output.md; Decision by Kei-naga
 * (GitHub Kei-naga), 2026-12-11).
 *
 * For every optional URL candidate, `isSafeHttpUrl(url)` returns `true` iff `url` is a defined
 * string starting with `http://` or `https://` (case-insensitive) immediately followed by a valid
 * host character (not whitespace, `/`, `?`, or `#`) and parseable by the URL parser, rejecting
 * `undefined`, empty strings, bare schemes, hostless URLs (`https:///path`, `https://?q=1`,
 * `https://#frag`), malformed hosts (`https://:80/path`, `https://bad host/path`),
 * leading-whitespace URLs, protocol-relative URLs, and non-HTTP schemes (`javascript:`,
 * `vbscript:`, `data:`, `file:`) deterministically without throwing (docs/adr/0003-untrusted-ai-output.md;
 * Issue #26; PR #30 review; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12).
 *
 * For every valid `Facts`, `Clock`, and optional `Narrative`, `buildBoard(options)` returns a
 * `Board` whose `generatedAt` equals `clock.now().toISOString()`, and whenever
 * `facts.stats.truncated` is true or `narrative` is null, sets `degraded: true`, `narrative: null`,
 * `generation: { mode: "facts-only", generator }`, and a non-empty `degradedReason`; otherwise sets
 * `degraded: false`, preserves `narrative` and `generation`, and omits `degradedReason`
 * (docs/adr/0003-untrusted-ai-output.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * The model computes expected escaped strings, URL acceptance verdicts, and exact `Board`
 * structures directly from pure plans without calling production helpers. Constructed histories
 * cover every HTML special character, every allowed and forbidden URL class (including mixed-case
 * HTTP schemes, bare schemes, leading spaces, protocol-relative URLs, and dangerous URI schemes),
 * and all `buildBoard` normal/truncated/null-narrative/custom-reason combinations.
 *
 * Limits: ASCII and Unicode BMP strings for HTML escaping; representative URL candidates across
 * safe HTTP(S) and unsafe schemes; valid `Facts` and `Narrative` fixtures for `buildBoard`.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { buildBoard, escapeHtml, isSafeHttpUrl } from "../../src/core/render/index.js";
import type { Facts, GenerationInfo, Narrative } from "../../src/core/schemas/index.js";
import { FixedClock } from "../../tests/support/fakes/fixed-clock.js";

const AUTHORITY_ESCAPE =
  "docs/adr/0003-untrusted-ai-output.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: escapeHtml deterministically escapes &, <, >, double-quote, and single-quote";
const AUTHORITY_SAFE_URL =
  "docs/adr/0003-untrusted-ai-output.md; Issue #26; PR #30 review; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: isSafeHttpUrl accepts only defined http:// or https:// URLs with a real parseable host (rejecting bare, hostless, malformed, leading-whitespace, protocol-relative, and non-HTTP URLs)";
const AUTHORITY_BUILD_BOARD =
  "docs/adr/0003-untrusted-ai-output.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: buildBoard timestamps with clock.now().toISOString() and forces facts-only degraded board whenever facts.stats.truncated is true or narrative is null";

type UrlCaseKind =
  | "https-valid"
  | "http-valid"
  | "ipv6-http-valid"
  | "mixed-case-https"
  | "undefined-url"
  | "empty-url"
  | "bare-scheme"
  | "scheme-space"
  | "hostless-slash"
  | "hostless-query"
  | "hostless-hash"
  | "malformed-port-only"
  | "malformed-space-in-host"
  | "leading-space-https"
  | "protocol-relative"
  | "javascript-url"
  | "vbscript-url"
  | "data-url"
  | "file-url";

interface UrlPlan {
  kind: UrlCaseKind;
  prNumber: number;
}

interface BuildBoardPlan {
  truncated: boolean;
  hasNarrative: boolean;
  mode: "auto" | "manual";
  hasModel: boolean;
  hasCustomDegradedReason: boolean;
  epochMs: number;
}

const urlCaseKindArbitrary: fc.Arbitrary<UrlCaseKind> = fc.constantFrom(
  "https-valid" as const,
  "http-valid" as const,
  "ipv6-http-valid" as const,
  "mixed-case-https" as const,
  "undefined-url" as const,
  "empty-url" as const,
  "bare-scheme" as const,
  "scheme-space" as const,
  "hostless-slash" as const,
  "hostless-query" as const,
  "hostless-hash" as const,
  "malformed-port-only" as const,
  "malformed-space-in-host" as const,
  "leading-space-https" as const,
  "protocol-relative" as const,
  "javascript-url" as const,
  "vbscript-url" as const,
  "data-url" as const,
  "file-url" as const,
);

const urlPlanArbitrary: fc.Arbitrary<UrlPlan> = fc.record({
  kind: urlCaseKindArbitrary,
  prNumber: fc.integer({ min: 1, max: 999 }),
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

function materializeUrl(plan: UrlPlan): { url: string | undefined; expectedSafe: boolean } {
  const n = plan.prNumber;
  switch (plan.kind) {
    case "https-valid":
      return { url: `https://github.com/example/app/pull/${n}`, expectedSafe: true };
    case "http-valid":
      return { url: `http://storyboard.internal/pr/${n}`, expectedSafe: true };
    case "ipv6-http-valid":
      return { url: `http://[::1]:3000/pr/${n}`, expectedSafe: true };
    case "mixed-case-https":
      return { url: `HtTpS://github.com/example/app/pull/${n}`, expectedSafe: true };
    case "undefined-url":
      return { url: undefined, expectedSafe: false };
    case "empty-url":
      return { url: "", expectedSafe: false };
    case "bare-scheme":
      return { url: "https://", expectedSafe: false };
    case "scheme-space":
      return { url: "https:// example.com", expectedSafe: false };
    case "hostless-slash":
      return { url: `https:///path/${n}`, expectedSafe: false };
    case "hostless-query":
      return { url: `https://?pr=${n}`, expectedSafe: false };
    case "hostless-hash":
      return { url: `https://#pr-${n}`, expectedSafe: false };
    case "malformed-port-only":
      return { url: `https://:80/pr/${n}`, expectedSafe: false };
    case "malformed-space-in-host":
      return { url: `https://bad host/pr/${n}`, expectedSafe: false };
    case "leading-space-https":
      return { url: ` https://github.com/example/app/pull/${n}`, expectedSafe: false };
    case "protocol-relative":
      return { url: `//github.com/example/app/pull/${n}`, expectedSafe: false };
    case "javascript-url":
      return { url: `javascript:alert(${n})`, expectedSafe: false };
    case "vbscript-url":
      return { url: `vbscript:msgbox(${n})`, expectedSafe: false };
    case "data-url":
      return { url: "data:text/html,<script>alert(1)</script>", expectedSafe: false };
    case "file-url":
      return { url: "file:///etc/passwd", expectedSafe: false };
  }
}

function makeSampleFacts(truncated: boolean): Facts {
  return {
    schemaVersion: 2,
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
    verificationFiles: [],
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
    schemaVersion: 2,
    summary: {
      headline: "Render an interactive self-contained HTML board from facts and narrative.",
      why: "Provide readable PR overview",
      approach: "Render self-contained HTML with deterministic inline SVG",
      what: "Produces an interactive board view with behavior-first sections",
      userImpact: { hasImpact: false, description: "New internal board view" },
      evidence: [{ path: "src/render.ts", startLine: 1, endLine: 40 }],
    },
    asIsToBe: [
      {
        topic: "Board rendering",
        actor: "Reviewer",
        asIs: "No HTML board renderer existed.",
        toBe: "Renders an interactive self-contained HTML board from facts and narrative.",
        evidence: [{ path: "src/render.ts", startLine: 1, endLine: 40 }],
        verification: { status: "uncovered" },
      },
    ],
    discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
    readingGuide: {
      startingPoints: [{ path: "src/render.ts", reason: "Board template implementation" }],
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
        "escaped string differed from exact HTML entity mapping",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects unescaped script payload",
      law: "render-escape-html-safety",
      history: { constructed: "escapes script tag and quotes" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "escaped"
            ? { ...entry, value: { first: "<script>", second: "<script>" } }
            : entry,
        ),
    },
  ],
});

// Law 2: Strict HTTP(S) external URL guard.
oracleProperty({
  id: "render-safe-http-url",
  owns: ["src/core/render/sanitize.ts"],
  law: {
    statement:
      "For every optional URL candidate, isSafeHttpUrl(url) returns true iff url is a defined string starting with http:// or https:// (case-insensitive) immediately followed by a valid host character (not whitespace, /, ?, or #) and parseable as a URL, rejecting undefined, empty strings, bare schemes, hostless URLs, malformed hosts, leading-whitespace URLs, protocol-relative URLs, and non-HTTP schemes deterministically without throwing.",
    authority: AUTHORITY_SAFE_URL,
    limits:
      "Representative safe HTTP(S) URLs and unsafe scheme, hostless, or malformed URL candidates.",
  },
  histories: {
    arbitrary: urlPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "url-https-valid",
      "url-http-valid",
      "url-ipv6-http-valid",
      "url-mixed-case-https",
      "url-undefined-url",
      "url-empty-url",
      "url-bare-scheme",
      "url-scheme-space",
      "url-hostless-slash",
      "url-hostless-query",
      "url-hostless-hash",
      "url-malformed-port-only",
      "url-malformed-space-in-host",
      "url-leading-space-https",
      "url-protocol-relative",
      "url-javascript-url",
      "url-vbscript-url",
      "url-data-url",
      "url-file-url",
    ],
    constructed: (
      [
        "https-valid",
        "http-valid",
        "ipv6-http-valid",
        "mixed-case-https",
        "undefined-url",
        "empty-url",
        "bare-scheme",
        "scheme-space",
        "hostless-slash",
        "hostless-query",
        "hostless-hash",
        "malformed-port-only",
        "malformed-space-in-host",
        "leading-space-https",
        "protocol-relative",
        "javascript-url",
        "vbscript-url",
        "data-url",
        "file-url",
      ] as const
    ).map((kind) => ({
      name: `safe url guard handles ${kind}`,
      enters: [`url-${kind}`],
      build: (base: UrlPlan): UrlPlan => ({ ...base, kind }),
    })),
  },
  model: (plan) => ({ expectedSafe: materializeUrl(plan).expectedSafe }),
  reached: (plan) => [`url-${plan.kind}`],
  driver: (plan, observe) => {
    const { url } = materializeUrl(plan);
    try {
      const first = isSafeHttpUrl(url);
      const second = isSafeHttpUrl(url);
      observe("verdict", { first, second });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "verdict", "render-safe-http-url");
    if (!obs.ok) return obs.result;
    const actual = obs.value as { first: unknown; second: unknown };
    const detDiff = differs(
      "verdict",
      "render-safe-http-url",
      actual.second,
      actual.first,
      "isSafeHttpUrl was not deterministic",
    );
    if (detDiff !== undefined) return detDiff;
    return (
      differs(
        "verdict",
        "render-safe-http-url",
        actual.first,
        expected.expectedSafe,
        "isSafeHttpUrl verdict differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects accepting javascript: URL",
      law: "render-safe-http-url",
      history: { constructed: "safe url guard handles javascript-url" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "verdict"
            ? { ...entry, value: { first: true, second: true } }
            : entry,
        ),
    },
    {
      name: "rejects accepting hostless https:///path URL",
      law: "render-safe-http-url",
      history: { constructed: "safe url guard handles hostless-slash" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "verdict"
            ? { ...entry, value: { first: true, second: true } }
            : entry,
        ),
    },
  ],
});

// Law 3: Deterministic board construction with forced facts-only degradation.
oracleProperty({
  id: "render-build-board-degradation",
  owns: ["src/core/render/build-board.ts"],
  law: {
    statement:
      "For every valid Facts, Clock, and optional Narrative, buildBoard(options) sets generatedAt to clock.now().toISOString() and forces degraded: true, narrative: null, mode: 'facts-only', and non-empty degradedReason whenever facts.stats.truncated is true or narrative is null; otherwise it sets degraded: false, preserves narrative and generation, and omits degradedReason.",
    authority: AUTHORITY_BUILD_BOARD,
    limits: "Valid Facts and Narrative fixtures with auto/manual modes and fixed timestamps.",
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
        name: "normal PR preserves narrative and model",
        enters: ["board-normal-with-model"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: false,
          hasNarrative: true,
          hasModel: true,
          hasCustomDegradedReason: false,
        }),
      },
      {
        name: "normal PR without model omits model field",
        enters: ["board-normal-without-model"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: false,
          hasNarrative: true,
          hasModel: false,
          hasCustomDegradedReason: false,
        }),
      },
      {
        name: "truncated facts force degraded facts-only even when narrative is passed",
        enters: ["board-truncated-strips-narrative"],
        build: (base): BuildBoardPlan => ({
          ...base,
          truncated: true,
          hasNarrative: true,
          hasModel: true,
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
          hasModel: false,
          hasCustomDegradedReason: false,
        }),
      },
      {
        name: "custom degraded reason preserved on degraded board",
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
      schemaVersion: 2,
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
