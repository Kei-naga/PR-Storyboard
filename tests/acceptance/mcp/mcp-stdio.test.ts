import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getNarrativeJsonSchema } from "../../../src/core/index.js";

const REPO_ROOT = process.cwd();

let outDir = "";
let stageDir = "";
let packageDir = "";

// Runs what npm would ship. The stage is inside the checkout so that the unpacked package finds
// its dependencies in node_modules without a network install.
beforeAll(() => {
  const distBase = path.join(REPO_ROOT, "dist");
  mkdirSync(distBase, { recursive: true });
  stageDir = mkdtempSync(path.join(distBase, ".stdio-test-"));
  outDir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-stdio-out-"));
  const tscBin = path.join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
  execFileSync(
    process.execPath,
    [tscBin, "-p", "tsconfig.build.json", "--outDir", path.join(stageDir, "dist")],
    { cwd: REPO_ROOT, stdio: "pipe" },
  );
  for (const file of ["package.json", "LICENSE"]) {
    copyFileSync(path.join(REPO_ROOT, file), path.join(stageDir, file));
  }
  mkdirSync(path.join(stageDir, "src"));
  copyFileSync(path.join(REPO_ROOT, "src", "cli", "bin.ts"), path.join(stageDir, "src", "bin.ts"));
  // Through a shell, because npm is a .cmd file on Windows. Without the scripts, because prepack
  // would build into the stage from sources that are not there.
  execSync("npm pack --ignore-scripts --offline", { cwd: stageDir, stdio: "pipe" });
  const tarball = readdirSync(stageDir).find((name) => name.endsWith(".tgz"));
  if (tarball === undefined) {
    throw new Error("npm pack wrote no tarball");
  }
  execFileSync("tar", ["-xzf", tarball], { cwd: stageDir, stdio: "pipe" });
  packageDir = path.join(stageDir, "package");
}, 60_000);

afterAll(() => {
  if (stageDir !== "") {
    rmSync(stageDir, { recursive: true, force: true });
  }
  if (outDir !== "") {
    rmSync(outDir, { recursive: true, force: true });
  }
});

describe("Behavvy MCP server over stdio", () => {
  it("ships only the compiled JavaScript, the manifest and the license", () => {
    const shipped = readdirSync(packageDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(packageDir, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
      );
    expect(shipped).toContain("dist/cli/bin.js");
    expect(shipped.filter((file) => !/^dist\/.+\.js$/.test(file)).sort()).toEqual([
      "LICENSE",
      "package.json",
    ]);
  });

  it("starts from the packed package and responds to listTools, listPrompts, getPrompt, and get_board_schema without network calls", async () => {
    const binPath = path.join(packageDir, "dist", "cli", "bin.js");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "mcp", "--transport", "stdio", "--repo", "example/app", "--out", outDir],
      stderr: "pipe",
    });
    const client = new Client({ name: "stdio-smoke-client", version: "1.0.0" });

    try {
      await client.connect(transport);

      const manifest = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
      expect(client.getServerVersion()).toMatchObject({
        name: manifest.name,
        version: manifest.version,
      });
      expect(client.getInstructions()).toContain("publish_board");

      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual([
        "get_board_schema",
        "get_pr_facts",
        "publish_board",
        "render_board",
      ]);
      expect(Object.fromEntries(tools.tools.map((t) => [t.name, t.annotations]))).toEqual({
        get_pr_facts: { readOnlyHint: true, openWorldHint: true },
        get_board_schema: { readOnlyHint: true, openWorldHint: false },
        render_board: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        publish_board: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      });

      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((p) => p.name)).toEqual(["board"]);

      const prompt = await client.getPrompt({
        name: "board",
        arguments: { pr: "7" },
      });
      const firstMsg = prompt.messages[0]?.content;
      expect(firstMsg?.type).toBe("text");
      if (firstMsg?.type === "text") {
        expect(firstMsg.text).toContain("pr=7");
      }

      const schemaResult = await client.callTool({
        name: "get_board_schema",
        arguments: {},
      });
      expect(schemaResult.isError).not.toBe(true);
      const items = schemaResult.content as Array<{ type: string; text?: string }>;
      const payload = JSON.parse(items[0]?.text ?? "{}");
      expect(payload.schema).toEqual(getNarrativeJsonSchema());
    } finally {
      await client.close();
    }
  });
});
