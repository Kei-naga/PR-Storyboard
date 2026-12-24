import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

function collectOracleFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      found.push(...collectOracleFiles(full));
    } else if (entry.includes("oracle") && entry.endsWith(".test.ts")) {
      found.push(full);
    }
  }
  return found;
}

export function discoverOwnedSources(oraclesDir) {
  const sources = new Set();
  const ownsPattern = /owns\s*:\s*\[([^\]]*)\]/g;
  const stringPattern = /["']([^"']+)["']/g;
  const files = collectOracleFiles(oraclesDir);

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const fileSources = new Set();
    for (const match of content.matchAll(ownsPattern)) {
      const list = match[1] ?? "";
      for (const entry of list.matchAll(stringPattern)) {
        const raw = entry[1];
        if (!raw) continue;
        const filePath = raw.split("#")[0];
        if (filePath) fileSources.add(filePath);
      }
    }
    if (fileSources.size === 0) {
      console.error(
        `Oracle file declares no literal owns entries (check for indirection or missing owns): ${path.relative(process.cwd(), file)}`,
      );
      process.exit(1);
    }
    for (const source of fileSources) {
      sources.add(source);
    }
  }
  return [...sources].sort();
}
