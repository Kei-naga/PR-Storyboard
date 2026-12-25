// Installs a packed tarball into an empty project, as a user would, and starts its MCP server
// through npx. It downloads the dependencies, so it is not part of `npm run check` (ADR-0010).
//   node scripts/verify-package.mjs <package.tgz>
import { execSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const tarball = process.argv[2];
if (tarball === undefined) {
  throw new Error("Usage: node scripts/verify-package.mjs <package.tgz>");
}

// Outside the checkout, so that a dependency the package does not declare cannot be found here.
const project = mkdtempSync(path.join(os.tmpdir(), "behavvy-package-"));
try {
  copyFileSync(tarball, path.join(project, "package.tgz"));
  writeFileSync(path.join(project, "package.json"), '{ "private": true }\n');
  // Through a shell, because npm is a .cmd file on Windows.
  execSync("npm install --no-audit --no-fund ./package.tgz", { cwd: project, stdio: "inherit" });

  const client = new Client({ name: "verify-package", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: "npx",
        args: ["--no-install", "behavvy", "mcp", "--repo", "example/app"],
        cwd: project,
        stderr: "inherit",
      }),
    );
    const { tools } = await client.listTools();
    if (tools.length === 0) {
      throw new Error("The MCP server lists no tools");
    }
    const { version } = JSON.parse(
      readFileSync(path.join(project, "node_modules", "behavvy", "package.json"), "utf8"),
    );
    console.log(`behavvy@${version} serves ${tools.map((tool) => tool.name).join(", ")}`);
  } finally {
    await client.close();
  }
} finally {
  // The server can hold its working directory for a moment after it is closed on Windows.
  rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
