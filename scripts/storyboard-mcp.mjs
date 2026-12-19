#!/usr/bin/env node
// Builds the CLI from this checkout and serves its MCP server over stdio, so the board a
// session writes comes from the code under work (ADR-0023). Build output goes to stderr:
// stdout carries the MCP protocol.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: ["ignore", process.stderr, process.stderr],
});
const bin = path.join(root, "dist", "cli", "bin.js");
process.argv = [process.argv[0] ?? process.execPath, bin, "mcp", ...process.argv.slice(2)];
await import(pathToFileURL(bin).href);
