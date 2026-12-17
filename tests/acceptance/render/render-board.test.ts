import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzePr,
  BoardSchema,
  LocalFileBoardStore,
  renderAndSaveBoard,
  validateNarrative,
} from "../../../src/core/index.js";
import type { Narrative } from "../../../src/core/schemas/index.js";
import { buildPr } from "../../support/builders/index.js";
import { createTestWorld } from "../../support/world.js";

const tempDirs: Array<string> = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-render-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("renderAndSaveBoard acceptance flow", () => {
  it("renders interactive self-contained HTML with structured SVG flow, escapes XSS, separates facts vs AI, and saves via InMemoryBoardStore", async () => {
    const world = createTestWorld({ initialTime: "2026-06-15T09:30:00.000Z" });
    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(55)
      .withTitle('Switch <script>alert("x")</script> cookies')
      .withShas("1111aaa", "2222bbb")
      .withFiles([
        {
          path: "src/auth/session.ts",
          status: "modified",
          additions: 24,
          deletions: 8,
          patch: "@@ -10,4 +10,12 @@\n+export const cookie = true;\n",
        },
        {
          path: "package-lock.json",
          status: "modified",
          additions: 150,
          deletions: 90,
        },
      ])
      .build();

    const facts = analyzePr(pr);
    const narrativeInput: Narrative = {
      schemaVersion: 2,
      summary: {
        headline: "Browser sessions switch from localStorage tokens to HttpOnly cookies.",
        why: 'Prevent <img src=x onerror="evil()"> XSS token theft',
        approach: "Issue HttpOnly cookies",
        what: "Replaces localStorage with cookie serialization",
        userImpact: { hasImpact: true, description: "Existing users re-login once" },
        evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
      },
      asIsToBe: [
        {
          topic: 'Token storage <script>alert("t")</script>',
          actor: "Browser users",
          asIs: "Stored raw tokens in localStorage (readable from JS).",
          toBe: "Issues HttpOnly cookies inaccessible to scripts.",
          evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
          verification: { status: "uncovered" },
        },
      ],
      discrepancies: {
        unexplainedChanges: [
          {
            description: "Lockfile updated without mention",
            evidence: [{ path: "package-lock.json" }],
          },
        ],
        unimplementedClaims: [{ description: "Mentioned docs update not found", evidence: [] }],
      },
      readingGuide: {
        startingPoints: [
          {
            path: "src/auth/session.ts",
            reason: "Core session cookie logic",
            evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
          },
        ],
        fileSummaries: [
          { path: "src/auth/session.ts", summary: "Switches storage to HttpOnly cookies" },
        ],
      },
      risks: [
        {
          kind: "breaking-change",
          severity: "medium",
          title: "Existing sessions reset",
          detail: "Users holding localStorage tokens must re-authenticate",
          evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
        },
      ],
      behaviorFlow: {
        kind: "flow",
        title: 'Auth flow <script>alert("svg")</script>',
        nodes: [
          { id: "browser", label: "Browser login", status: "unchanged" },
          {
            id: "cookie",
            label: "Issue HttpOnly Cookie",
            detail: "Writes Set-Cookie instead of localStorage",
            status: "added",
            evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
          },
        ],
        edges: [{ from: "browser", to: "cookie", label: "POST /login", status: "added" }],
      },
    };

    const validated = validateNarrative(narrativeInput, facts);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const saved = await renderAndSaveBoard({
      facts,
      narrative: validated.value,
      clock: world.clock,
      generation: { mode: "manual", generator: "claude-code", model: "claude-sonnet" },
      store: world.boardStore,
      language: "ja",
    });

    const key = { repo: "example/app", prNumber: 55, sha: "2222bbb" };
    const loadedBoard = await world.boardStore.loadBoard(key);
    const loadedHtml = await world.boardStore.loadBoardHtml(key);

    expect(loadedBoard).toEqual(saved.board);
    expect(loadedHtml).toBe(saved.html);
    expect(saved.html).toContain("<!DOCTYPE html>");
    // Untrusted script payloads must be escaped everywhere; only the single static client script exists.
    expect(saved.html.match(/<script>/g)).toHaveLength(1);
    expect(saved.html).not.toContain("<img src=x");
    // The client script is a string, so lint cannot see it (docs/adr/0003-untrusted-ai-output.md).
    const clientScript = saved.html.split("<script>")[1]?.split("</script>")[0] ?? "";
    expect(clientScript).toContain("classList");
    expect(clientScript).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|\bFunction\s*[(`]/,
    );
    expect(saved.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(saved.html).toContain("&lt;script&gt;alert(&quot;svg&quot;)&lt;/script&gt;");
    expect(saved.html).toContain('data-source="fact"');
    expect(saved.html).toContain('data-source="ai"');
    expect(saved.html).toContain("事実");
    expect(saved.html).toContain("AI 推定");
    expect(saved.html).toContain('aria-label="トリアージ要約"');
    expect(saved.html).toContain('id="tab-overview" role="tab"');
    expect(saved.html).toContain('aria-controls="panel-overview"');
    expect(saved.html).toContain(
      'id="panel-overview" data-view-panel="overview" role="tabpanel" aria-labelledby="tab-overview"',
    );
    expect(saved.html).toContain('data-view-tab="flow"');
    expect(saved.html).toContain(
      'id="panel-flow" data-view-panel="flow" role="tabpanel" aria-labelledby="tab-flow"',
    );
    expect(saved.html).toContain('data-view-tab="reading"');
    expect(saved.html).toContain('data-view-tab="risks"');
    expect(saved.html).toContain(
      'aria-pressed="false" aria-controls="panel-overview panel-flow panel-reading panel-risks" data-view-all',
    );
    expect(saved.html).not.toContain('role="tab" class="view-tab view-tab-all"');
    expect(saved.html).toContain(
      "Browser sessions switch from localStorage tokens to HttpOnly cookies.",
    );
    expect(saved.html).toContain('id="as-is-to-be"');
    expect(saved.html).toContain("対象: Browser users");
    expect(saved.html).toContain("変更前（As-Is）");
    expect(saved.html).toContain("変更後（To-Be）");
    expect(saved.html).toContain("Token storage &lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;");
    expect(saved.html).toContain("Stored raw tokens in localStorage");
    expect(saved.html).toContain("Issues HttpOnly cookies inaccessible to scripts.");
    expect(saved.html).toContain('class="board-svg behavior-flow-svg"');
    expect(saved.html).not.toContain('<pre class="mermaid">');
    expect(saved.html).toContain('data-jump-file="src/auth/session.ts"');
    expect(saved.html).toContain("package-lock.json");
    expect(saved.html).toContain("lockfile");
  });

  it("renders a degraded facts-only board and persists board.json + board.html via LocalFileBoardStore", async () => {
    const world = createTestWorld({ initialTime: "2026-06-15T09:30:00.000Z" });
    const baseDir = createTempDir();
    const store = new LocalFileBoardStore(baseDir);

    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(88)
      .withTitle("Massive refactor")
      .withShas("aaa0000", "bbb9999")
      .withFiles([{ path: "src/huge.ts", status: "modified", additions: 25_000, deletions: 500 }])
      .build();

    const facts = analyzePr(pr);
    expect(facts.stats.truncated).toBe(true);

    const saved = await renderAndSaveBoard({
      facts,
      narrative: null,
      clock: world.clock,
      generation: { mode: "auto", generator: "github-action", model: "claude-sonnet" },
      store,
      language: "en",
    });

    expect(saved.board.degraded).toBe(true);
    expect(saved.board.narrative).toBeNull();
    expect(saved.board.generation.mode).toBe("facts-only");
    expect(saved.boardPath).toBe(path.join(baseDir, "example", "app", "88-bbb9999", "board.json"));
    expect(saved.htmlPath).toBe(path.join(baseDir, "example", "app", "88-bbb9999", "board.html"));

    const diskBoard = BoardSchema.parse(JSON.parse(readFileSync(saved.boardPath, "utf8")));
    expect(diskBoard).toEqual(saved.board);
    expect(await store.loadBoard({ repo: "example/app", prNumber: 88, sha: "bbb9999" })).toEqual(
      saved.board,
    );
    expect(await store.loadBoard({ repo: "Example/App", prNumber: 88, sha: "bbb9999" })).toEqual(
      saved.board,
    );
    expect(await store.loadBoard({ repo: "other/repo", prNumber: 88, sha: "bbb9999" })).toBeNull();
    expect(await store.loadBoardHtml({ repo: "example/app", prNumber: 88, sha: "bbb9999" })).toBe(
      saved.html,
    );
    expect(saved.html).toContain("Facts-only");
    expect(saved.html).toContain("Fact");
  });

  it("omits unsafe javascript: PR URLs and renders plain escaped PR title instead", async () => {
    const world = createTestWorld({ initialTime: "2026-06-15T09:30:00.000Z" });
    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(77)
      .withTitle("Safe title check")
      .withShas("aaa", "bbb")
      .withFiles([
        {
          path: "src/app.ts",
          status: "modified",
          additions: 4,
          deletions: 1,
          patch: "@@ -1,2 +1,4 @@\n+export const ok = true;\n",
        },
      ])
      .build();

    const facts = analyzePr({ ...pr, url: "javascript:alert(1)" });
    const narrative: Narrative = {
      schemaVersion: 2,
      summary: {
        headline: "App exports an ok status flag for callers.",
        why: "Update app",
        approach: "Edit src/app.ts",
        what: "Exports ok flag",
        userImpact: { hasImpact: false, description: "None" },
        evidence: [{ path: "src/app.ts", startLine: 1, endLine: 4 }],
      },
      asIsToBe: [
        {
          topic: "App status flag",
          asIs: "src/app.ts did not export an ok status flag.",
          toBe: "src/app.ts exports ok = true.",
          evidence: [{ path: "src/app.ts", startLine: 1, endLine: 4 }],
          verification: { status: "uncovered" },
        },
      ],
      discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
      readingGuide: {
        startingPoints: [{ path: "src/app.ts", reason: "Main change" }],
        fileSummaries: [{ path: "src/app.ts", summary: "Adds ok constant" }],
      },
      risks: [],
    };

    const saved = await renderAndSaveBoard({
      facts,
      narrative,
      clock: world.clock,
      generation: { mode: "manual", generator: "test" },
      store: world.boardStore,
      language: "en",
    });

    expect(saved.html).not.toContain('href="javascript:');
    expect(saved.html).toContain("<h1>Safe title check</h1>");
    expect(saved.html).toContain('aria-label="Triage summary"');
  });

  it("matches Flow & Map tab badge count to rendered dependency graphs (ignoring empty graphs)", async () => {
    const world = createTestWorld({ initialTime: "2026-06-15T09:30:00.000Z" });
    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(79)
      .withTitle("Dependency graph badge check")
      .withShas("aaa", "bbb")
      .withFiles([
        {
          path: "src/app.ts",
          status: "modified",
          additions: 4,
          deletions: 1,
          patch: "@@ -1,2 +1,4 @@\n+export const ok = true;\n",
        },
      ])
      .build();

    const baseFacts = analyzePr(pr);

    const emptyGraphSaved = await renderAndSaveBoard({
      facts: { ...baseFacts, dependencyGraph: { modules: [], edges: [] } },
      narrative: null,
      clock: world.clock,
      generation: { mode: "manual", generator: "test" },
      store: world.boardStore,
      language: "en",
    });

    expect(emptyGraphSaved.html).toContain('data-view-tab="flow">Flow &amp; Map</button>');
    expect(emptyGraphSaved.html).not.toContain('class="dep-graph-block"');

    const populatedGraphSaved = await renderAndSaveBoard({
      facts: {
        ...baseFacts,
        dependencyGraph: {
          modules: [
            { id: "src", changed: true },
            { id: "src/util", changed: false },
          ],
          edges: [{ from: "src", to: "src/util" }],
        },
      },
      narrative: null,
      clock: world.clock,
      generation: { mode: "manual", generator: "test" },
      store: world.boardStore,
      language: "en",
    });

    expect(populatedGraphSaved.html).toContain(
      'data-view-tab="flow">Flow &amp; Map <span class="tab-count">1</span></button>',
    );
    expect(populatedGraphSaved.html).toContain('class="dep-graph-block"');
  });
});
