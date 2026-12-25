import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getNarrativeJsonSchema } from "../../../src/core/index.js";

const REPO_ROOT = process.cwd();

let outDir = "";
let distDir = "";

beforeAll(() => {
  const distBase = path.join(REPO_ROOT, "dist");
  mkdirSync(distBase, { recursive: true });
  distDir = mkdtempSync(path.join(distBase, ".stdio-test-"));
  outDir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-stdio-out-"));
  const tscBin = path.join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
  execFileSync(process.execPath, [tscBin, "-p", "tsconfig.build.json", "--outDir", distDir], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
}, 30_000);

afterAll(() => {
  if (distDir !== "") {
    rmSync(distDir, { recursive: true, force: true });
  }
  if (outDir !== "") {
    rmSync(outDir, { recursive: true, force: true });
  }
});

describe("Behavvy MCP server over stdio", () => {
  it("starts via compiled CLI binary and responds to listTools, listPrompts, getPrompt, and get_board_schema without network calls", async () => {
    const binPath = path.join(distDir, "cli", "bin.js");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "mcp", "--transport", "stdio", "--repo", "example/app", "--out", outDir],
      stderr: "pipe",
    });
    const client = new Client({ name: "stdio-smoke-client", version: "1.0.0" });

    try {
      await client.connect(transport);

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
