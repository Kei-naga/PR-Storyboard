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
  it("renders self-contained HTML distinguishing facts vs AI inferences, escapes XSS, sanitizes Mermaid, and saves via InMemoryBoardStore", async () => {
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
      schemaVersion: 1,
      summary: {
        why: 'Prevent <img src=x onerror="evil()"> XSS token theft',
        approach: "Issue HttpOnly cookies",
        what: "Replaces localStorage with cookie serialization",
        userImpact: { hasImpact: true, description: "Existing users re-login once" },
        evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
      },
      discrepancies: {
        undocumentedChanges: [
          {
            description: "Lockfile updated without mention",
            evidence: [{ path: "package-lock.json" }],
          },
        ],
        unimplementedClaims: [{ description: "Mentioned docs update not found", evidence: [] }],
      },
      readingGuide: {
        mustRead: [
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
      flowDiagram: "flowchart LR\n  Browser --> SessionModule",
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
    expect(saved.html).not.toContain("<script>");
    expect(saved.html).not.toContain("<img src=x");
    expect(saved.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(saved.html).toContain('data-source="fact"');
    expect(saved.html).toContain('data-source="ai"');
    expect(saved.html).toContain("事実");
    expect(saved.html).toContain("AI 推定");
    expect(saved.html).toContain('<pre class="mermaid">');
    expect(saved.html).not.toContain("data-security-level");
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
});
