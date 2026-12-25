#!/usr/bin/env node
// Builds the CLI from this checkout and runs it with the given arguments, so the MCP server and
// the hook of a session come from the code under work (ADR-0023, ADR-0034). Build output goes to
// stderr: stdout carries the MCP protocol and the hook's answer.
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
process.argv = [process.argv[0] ?? process.execPath, bin, ...process.argv.slice(2)];
await import(pathToFileURL(bin).href);
