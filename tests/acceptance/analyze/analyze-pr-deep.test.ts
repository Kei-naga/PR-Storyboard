import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzePrDeep,
  buildBoard,
  FactsSchema,
  parseStoryboardConfig,
  renderBoardHtml,
} from "../../../src/core/index.js";
import { createMcpHandler } from "../../../src/mcp/index.js";
import { buildPr } from "../../support/builders/index.js";
import { FixedClock, InMemoryBoardStore, InMemoryScmClient } from "../../support/fakes/index.js";

const execFileAsync = promisify(execFile);

// A repository that names src/api as its published contract.
const API_SURFACE_CONFIG = parseStoryboardConfig('risk:\n  public_api_paths: ["src/api/**"]\n');

async function git(args: ReadonlyArray<string>, cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd, encoding: "utf8" });
  return stdout.trim();
}

describe("analyzePrDeep acceptance flow (dependency graph, public API, over-engineering, worktree)", () => {
  const tempDirs: Array<string> = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop() as string;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("analyzes a local git repository via read-only worktree without touching user edits and renders dependency graph SVG", async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-deep-accept-"));
    tempDirs.push(repoDir);

    await git(["init", "-b", "main"], repoDir);
    await git(["config", "user.email", "test@example.com"], repoDir);
    await git(["config", "user.name", "Test User"], repoDir);

    await mkdir(path.join(repoDir, "src", "api"), { recursive: true });
    await mkdir(path.join(repoDir, "src", "auth"), { recursive: true });
    await mkdir(path.join(repoDir, "src", "db"), { recursive: true });
    await mkdir(path.join(repoDir, "src", "unrelated"), { recursive: true });

    await writeFile(
      path.join(repoDir, "src", "db", "store.ts"),
      "export function loadUser(id: string): string { return id; }\n",
      "utf8",
    );
    await writeFile(
      path.join(repoDir, "src", "auth", "token.ts"),
      'import { loadUser } from "../db/store.js";\nexport function verify(token: string): string { return loadUser(token); }\n',
      "utf8",
    );
    await writeFile(
      path.join(repoDir, "src", "api", "handler.ts"),
      'import { verify } from "../auth/token.js";\nexport function handle(req: string): string { return verify(req); }\n',
      "utf8",
    );
    await writeFile(
      path.join(repoDir, "src", "unrelated", "other.ts"),
      "export const unrelated = 1;\n",
      "utf8",
    );

    await git(["add", "."], repoDir);
    await git(["commit", "-m", "base"], repoDir);
    const baseSha = await git(["rev-parse", "HEAD"], repoDir);

    await git(["checkout", "-b", "feat/auth-refactor"], repoDir);
    await writeFile(
      path.join(repoDir, "src", "auth", "token.ts"),
      [
        'import { loadUser } from "../db/store.js";',
        "export interface TokenCache { get(k: string): string; }",
        "export class MemTokenCache implements TokenCache { get(k: string) { return k; } }",
        "export function verify(token: string, strict: boolean): string { return strict ? loadUser(token) : ''; }",
        "export function orphanHelper(): number { return 42; }",
      ].join("\n"),
      "utf8",
    );

    await git(["add", "."], repoDir);
    await git(["commit", "-m", "head"], repoDir);
    const headSha = await git(["rev-parse", "HEAD"], repoDir);

    // Return to main with dirty local edit
    await git(["checkout", "main"], repoDir);
    await writeFile(
      path.join(repoDir, "src", "auth", "token.ts"),
      "// DIRTY WORKTREE CONTENT\n",
      "utf8",
    );

    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(13)
      .withTitle("Refactor auth token verification")
      .withShas(baseSha, headSha)
      .withFiles([
        {
          path: "src/auth/token.ts",
          status: "modified",
          additions: 4,
          deletions: 1,
          patch:
            "@@ -1,2 +1,5 @@\n import { loadUser } from \"../db/store.js\";\n-export function verify(token: string): string { return loadUser(token); }\n+export interface TokenCache { get(k: string): string; }\n+export class MemTokenCache implements TokenCache { get(k: string) { return k; } }\n+export function verify(token: string, strict: boolean): string { return strict ? loadUser(token) : ''; }\n+export function orphanHelper(): number { return 42; }\n",
        },
      ])
      .build();

    const facts = FactsSchema.parse(await analyzePrDeep(pr, { repoDir }));

    // User's dirty local file stays untouched
    expect(await readFile(path.join(repoDir, "src", "auth", "token.ts"), "utf8")).toBe(
      "// DIRTY WORKTREE CONTENT\n",
    );

    // 1-hop dependency graph includes src/api (importer), src/auth (changed), src/db (dependency), excluding src/unrelated
    expect(facts.dependencyGraph).toEqual({
      modules: [
        { id: "src/api", changed: false },
        { id: "src/auth", changed: true },
        { id: "src/db", changed: false },
      ],
      edges: [
        { from: "src/api", to: "src/auth" },
        { from: "src/auth", to: "src/db" },
      ],
    });

    // With no public API paths configured, the export change is internal; over-engineering still
    // fires for the abstraction, but not for the export that nothing references
    expect(facts.risks.some((r) => r.kind === "public-api")).toBe(false);
    const exportChange = facts.risks.find((r) => r.kind === "export-change");
    expect(exportChange?.severity).toBe("low");
    expect(exportChange?.hardToReverse).toBe(false);
    expect(exportChange?.constraint).toBeUndefined();
    expect(exportChange?.detail).toContain("Changed: verify");
    expect(exportChange?.detail).toContain("risk.public_api_paths is not set");

    const overEng = facts.risks.filter((r) => r.kind === "over-engineering");
    expect(overEng.map((r) => r.title)).toEqual([
      'Single-implementation abstraction "TokenCache" in src/auth/token.ts',
    ]);

    // Board HTML renders the dependency graph SVG cleanly
    const board = buildBoard({
      facts,
      narrative: null,
      clock: new FixedClock("2026-12-12T00:00:00Z"),
      generation: { mode: "facts-only", generator: "test" },
    });
    const html = renderBoardHtml(board, { language: "en" });
    expect(html).toContain('class="board-svg dep-graph-svg"');
    expect(html).toContain("src/auth");
    expect(html).toContain("src/api");
    expect(html).toContain("src/db");
  });

  it("falls back gracefully to patch-only analysis when local git commit is unavailable", async () => {
    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(14)
      .withTitle("Patch-only fallback")
      .withShas("1111111", "2222222")
      .withFiles([
        {
          path: "src/api/handler.ts",
          status: "modified",
          additions: 2,
          deletions: 1,
          patch: [
            "@@ -1,2 +1,3 @@",
            '+import { check } from "../auth/check.js";',
            "-export function oldApi(a: string): void {}",
            "+export function newApi(a: string): void { check(); }",
          ].join("\n"),
        },
        {
          path: "src/auth/check.ts",
          status: "added",
          additions: 1,
          deletions: 0,
          patch: "@@ -0,0 +1,1 @@\n+export function check(): boolean { return true; }\n",
        },
      ])
      .build();

    const facts = FactsSchema.parse(
      await analyzePrDeep(pr, { repoDir: os.tmpdir(), config: API_SURFACE_CONFIG }),
    );
    expect(facts.dependencyGraph).toEqual({
      modules: [
        { id: "src/api", changed: true },
        { id: "src/auth", changed: true },
      ],
      edges: [{ from: "src/api", to: "src/auth" }],
    });
    // src/api is on the configured surface, src/auth is not
    const publicApi = facts.risks.find((r) => r.kind === "public-api");
    expect(publicApi).toMatchObject({
      severity: "high",
      hardToReverse: true,
      constraint: "public-api",
      evidence: [{ path: "src/api/handler.ts" }],
    });
    expect(facts.risks.find((r) => r.kind === "export-change")?.evidence).toEqual([
      { path: "src/auth/check.ts" },
    ]);
    expect(facts.risks.some((r) => r.kind === "over-engineering")).toBe(false);
  });

  it("exposes dependencyGraph and code risks via MCP get_pr_facts", async () => {
    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(15)
      .withTitle("MCP deep facts")
      .withFiles([
        {
          path: "src/api/route.ts",
          status: "modified",
          additions: 2,
          deletions: 0,
        },
      ])
      .build();

    const scm = new InMemoryScmClient();
    scm.register(pr);
    const handler = createMcpHandler({
      scm,
      boardStore: new InMemoryBoardStore(),
      clock: new FixedClock("2026-12-12T00:00:00Z"),
      defaultRepo: "example/app",
      config: API_SURFACE_CONFIG,
      repoSnapshot: {
        repoFiles: [
          {
            path: "src/api/route.ts",
            content:
              'import { auth } from "../auth/index.js";\nexport function route() { return auth(); }\n',
          },
          { path: "src/auth/index.ts", content: "export function auth() { return true; }\n" },
        ],
        changedFilePairs: [
          {
            path: "src/api/route.ts",
            status: "modified",
            baseContent: "export function route(id: string) { return id; }\n",
            headContent:
              'import { auth } from "../auth/index.js";\nexport function route() { return auth(); }\n',
          },
        ],
      },
    });

    const client = new Client({ name: "test-client", version: "0.0.1" });
    const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1/mcp"), {
      fetch: (input, init) => handler.fetch(new Request(input, init)),
    });
    await client.connect(transport);
    try {
      const res = await client.callTool({ name: "get_pr_facts", arguments: { pr: 15 } });
      const text = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      const jsonText = text
        .replace(/^<untrusted_pr_data>\n/, "")
        .replace(/\n<\/untrusted_pr_data>$/, "");
      const payload = JSON.parse(jsonText) as {
        dependencyGraph?: {
          modules: Array<{ id: string; changed: boolean }>;
          edges: Array<{ from: string; to: string }>;
        };
        risks: Array<{ kind: string; severity: string }>;
      };
      expect(payload.dependencyGraph).toEqual({
        modules: [
          { id: "src/api", changed: true },
          { id: "src/auth", changed: false },
        ],
        edges: [{ from: "src/api", to: "src/auth" }],
      });
      expect(payload.risks.some((r) => r.kind === "public-api" && r.severity === "high")).toBe(
        true,
      );
    } finally {
      await client.close();
    }
  });

  it("avoids false over-engineering and public-api misclassification when headSha exists locally but baseSha is missing", async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-shallow-accept-"));
    tempDirs.push(repoDir);

    await git(["init", "-b", "main"], repoDir);
    await git(["config", "user.email", "test@example.com"], repoDir);
    await git(["config", "user.name", "Test User"], repoDir);

    await mkdir(path.join(repoDir, "src", "api"), { recursive: true });
    await mkdir(path.join(repoDir, "src", "auth"), { recursive: true });
    await writeFile(
      path.join(repoDir, "src", "auth", "token.ts"),
      [
        "export interface PreExistingPort { check(): boolean; }",
        "export class OnlyImpl implements PreExistingPort { check() { return true; } }",
        "export function preExistingUnused(): number { return 1; }",
        "export function keep(): boolean { return true; }",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(repoDir, "src", "api", "handler.ts"),
      'import { keep } from "../auth/token.js";\nexport const run = () => keep();\n',
      "utf8",
    );
    await git(["add", "."], repoDir);
    await git(["commit", "-m", "head only commit"], repoDir);
    const headSha = await git(["rev-parse", "HEAD"], repoDir);

    const pr = buildPr()
      .withRepo("example/app")
      .withNumber(16)
      .withTitle("Shallow clone with missing baseSha")
      .withShas("0000000deadbeef", headSha)
      .withFiles([
        {
          path: "src/auth/token.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          patch: [
            "@@ -3,2 +3,2 @@",
            "-export function removedApi(): void {}",
            "+export function keep(): boolean { return true; }",
          ].join("\n"),
        },
      ])
      .build();

    const facts = FactsSchema.parse(await analyzePrDeep(pr, { repoDir }));

    expect(facts.dependencyGraph).toEqual({
      modules: [
        { id: "src/api", changed: false },
        { id: "src/auth", changed: true },
      ],
      edges: [{ from: "src/api", to: "src/auth" }],
    });

    const exportChange = facts.risks.find((r) => r.kind === "export-change");
    expect(exportChange?.severity).toBe("low");
    expect(exportChange?.detail).toContain("Removed: removedApi");
    expect(facts.risks.some((r) => r.kind === "over-engineering")).toBe(false);
  });
});
