import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzePr,
  BoardSchema,
  boardKeyOf,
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

    const key = { repo: "example/app", baseSha: "1111aaa", sha: "2222bbb" };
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
    expect(saved.html).toContain(
      'id="panel-checks" data-view-panel="checks" role="tabpanel" aria-labelledby="tab-checks"',
    );
    expect(saved.html).toContain('data-view-tab="reading"');
    expect(saved.html).toContain('data-view-tab="risks"');
    expect(saved.html).toContain(
      'aria-pressed="false" aria-controls="panel-overview panel-flow panel-checks panel-reading panel-risks" data-view-all',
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
    expect(saved.html).toContain("組み込みの規則: <code>package-lock.json</code>");
  });

  it("shows each behavior's verification, the changes to verification, and the specification and constraint changes apart from risks", async () => {
    const world = createTestWorld({ initialTime: "2026-06-15T09:30:00.000Z" });
    const pr = {
      ...buildPr()
        .withRepo("example/app")
        .withNumber(48)
        .withTitle("Cache session lookups")
        .withShas("aaa", "bbb")
        .withFiles([
          {
            path: "src/cache.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: "@@ -1,1 +1,3 @@\n export const a = 1;\n+export const ttl = 5;\n",
          },
          {
            path: "src/cache.test.ts",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: "@@ -1,1 +1,1 @@\n-it('expires', run);\n+it.skip('expires', run);\n",
          },
          {
            path: "migrations/001_add_ttl.sql",
            status: "added",
            additions: 1,
            deletions: 0,
            patch: "@@ -0,0 +1,1 @@\n+alter table t add ttl int;\n",
          },
        ])
        .build(),
      headFiles: [
        "src/cache.ts",
        "src/cache.test.ts",
        "src/store.test.ts",
        "migrations/001_add_ttl.sql",
      ],
    };
    const facts = analyzePr(pr);
    const narrative: Narrative = {
      schemaVersion: 2,
      summary: {
        headline: "Session lookups are cached for five seconds.",
        why: "Lookups are slow",
        approach: "Add a TTL cache",
        what: "Caches lookups",
        userImpact: { hasImpact: false, description: "None" },
        evidence: [{ path: "src/cache.ts", startLine: 2, endLine: 2 }],
      },
      asIsToBe: [
        {
          topic: 'Cache expiry <script>alert("v")</script>',
          asIs: "No expiry",
          toBe: "Expires after 5s",
          evidence: [{ path: "src/cache.ts", startLine: 2, endLine: 2 }],
          verification: { status: "covered", evidence: [{ path: "src/cache.test.ts" }] },
        },
        {
          topic: "Store fallback",
          asIs: "Reads the store",
          toBe: "Reads the store on a miss",
          evidence: [{ path: "src/cache.ts", startLine: 2, endLine: 2 }],
          verification: { status: "covered", evidence: [{ path: "src/store.test.ts" }] },
        },
        {
          topic: "TTL column",
          asIs: "No column",
          toBe: "ttl column",
          evidence: [{ path: "migrations/001_add_ttl.sql" }],
          verification: { status: "uncovered" },
        },
      ],
      discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
      readingGuide: {
        startingPoints: [{ path: "src/cache.ts", reason: "The TTL" }],
        fileSummaries: facts.files.map((file) => ({ path: file.path, summary: "Changed" })),
      },
      risks: [],
    };
    const validated = validateNarrative(narrative, facts);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const { html } = await renderAndSaveBoard({
      facts,
      narrative: validated.value,
      clock: world.clock,
      generation: { mode: "manual", generator: "test" },
      store: world.boardStore,
      language: "ja",
    });
    const section = (id: string) => html.split(`id="${id}"`)[1]?.split("</section>")[0] ?? "";

    // Triage: one of three behavior changes is unverified, one weakened; one hard-to-reverse change.
    expect(html).toContain(
      '<span class="kpi-label">対応する検証のない振る舞い変化</span>\n      <span class="kpi-value kpi-warn">1 <span class="kpi-sub">/ 3</span> <span class="kpi-sub">· 弱まった 1</span></span>',
    );
    expect(html).toContain(
      '<span class="kpi-label">仕様・制約の変化</span>\n      <span class="kpi-value kpi-warn">1 <span class="kpi-sub">· 戻しにくい 1</span></span>',
    );
    // As-Is → To-Be cards carry the status; the disabled test is weakened, as a fact.
    expect(section("as-is-to-be").match(/data-verification-status="(\w+)"/g)).toEqual([
      'data-verification-status="weakened"',
      'data-verification-status="covered"',
      'data-verification-status="uncovered"',
    ]);
    expect(section("verification")).toContain("Cache expiry &lt;script&gt;");
    expect(section("verification")).toContain('data-source="fact"><span class="badge badge-fact"');
    expect(section("verification")).toContain("テストを無効化: src/cache.test.ts");
    // A changed test jumps to its row; an existing one is marked inferred and does not jump.
    expect(html).toContain('data-jump-file="src/cache.test.ts" data-test-origin="changed"');
    expect(html).not.toContain('data-jump-file="src/store.test.ts"');
    expect(html).toContain("既存の検証（PR で未変更・推定）");
    // The attention callout links each signal to the view that lists it.
    expect(section("attention-signals")).toContain(
      'テストを無効化: src/cache.test.ts</strong> — 無効化の指定: +1 -0 <button type="button" class="link-btn" data-jump-view="checks">',
    );
    expect(section("attention-signals")).not.toContain('data-jump-view="risks"');
    // Each fact signal is listed in exactly one group.
    expect(section("verification-changes")).toContain("test-disabled");
    expect(section("constraint-changes")).toContain("db-migration");
    expect(section("constraint-changes")).toContain('<span class="hard-pill">戻しにくい</span>');
    expect(section("risks")).not.toContain("db-migration");
    expect(section("risks")).not.toContain("test-disabled");
    // Starting points are evidence to trace first, not a reading order.
    expect(html).not.toContain("主要ファイル");
    expect(html).not.toContain("starting-point-rank");
    expect(html).toContain("最初にたどる根拠ファイル");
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
    expect(saved.boardPath).toBe(
      path.join(baseDir, "example", "app", "aaa0000..bbb9999", "board.json"),
    );
    expect(saved.htmlPath).toBe(
      path.join(baseDir, "example", "app", "aaa0000..bbb9999", "board.html"),
    );

    const diskBoard = BoardSchema.parse(JSON.parse(readFileSync(saved.boardPath, "utf8")));
    expect(diskBoard).toEqual(saved.board);
    expect(
      await store.loadBoard({ repo: "example/app", baseSha: "aaa0000", sha: "bbb9999" }),
    ).toEqual(saved.board);
    expect(
      await store.loadBoard({ repo: "Example/App", baseSha: "aaa0000", sha: "bbb9999" }),
    ).toEqual(saved.board);
    expect(
      await store.loadBoard({ repo: "other/repo", baseSha: "aaa0000", sha: "bbb9999" }),
    ).toBeNull();
    expect(
      await store.loadBoardHtml({ repo: "example/app", baseSha: "aaa0000", sha: "bbb9999" }),
    ).toBe(saved.html);
    expect(saved.html).toContain("Facts-only");
    expect(saved.html).toContain("Fact");
  });

  it("renders and saves the board of a change without a pull request under its two commits", async () => {
    const world = createTestWorld({ initialTime: "2026-06-15T09:30:00.000Z" });
    const store = new LocalFileBoardStore(createTempDir());
    const { pullRequest: _, ...change } = buildPr()
      .withRepo("example/app")
      .withShas("aaaa111122223333", "bbbb444455556666")
      .build();
    const facts = analyzePr(change);

    const saved = await renderAndSaveBoard({
      facts,
      narrative: null,
      clock: world.clock,
      generation: { mode: "manual", generator: "test" },
      store,
      language: "en",
    });

    expect(saved.html).toContain("<h1>aaaa111…bbbb444</h1>");
    expect(saved.html).toContain("<title>Behavvy: example/app — aaaa111…bbbb444");
    expect(saved.html).not.toMatch(/undefined|example\/app#/);
    expect(path.basename(path.dirname(saved.boardPath))).toBe("aaaa111122223333..bbbb444455556666");
    expect(await store.loadBoard(boardKeyOf(facts.change))).toEqual(saved.board);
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

    const facts = analyzePr({
      ...pr,
      pullRequest: { ...pr.pullRequest, url: "javascript:alert(1)" },
    });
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
