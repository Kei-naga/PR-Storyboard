// Prints whether the changes since a base commit can change the result of oracle-gaps, as a GitHub
// Actions output. Any failure exits non-zero, so an undecided pull request never skips the check.
//   node scripts/gaps-affected.mjs <base>
import { execFileSync } from "node:child_process";
import path from "node:path";
import { discoverOwnedSources } from "./owned-sources.mjs";

const DIRECTORIES = ["oracles/", "tests/support/"];
const FILES = [
  "scripts/run-gaps.mjs",
  "scripts/owned-sources.mjs",
  "vitest.oracle.config.ts",
  "tsconfig.json",
  "package.json",
  "package-lock.json",
  ".github/workflows/oracle-gaps.yml",
];

const base = process.argv[2];
if (!base) throw new Error("usage: node scripts/gaps-affected.mjs <base>");

const relevant = new Set([...FILES, ...discoverOwnedSources(path.resolve("oracles"))]);
const affecting = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, "HEAD"], {
  encoding: "utf8",
})
  .split("\0")
  .filter((file) => relevant.has(file) || DIRECTORIES.some((dir) => file.startsWith(dir)));

console.error(
  affecting.length === 0
    ? "oracle-gaps is not needed: no oracle, owned source, or gap check setting changed."
    : `oracle-gaps is needed for:\n  ${affecting.join("\n  ")}`,
);
console.log(`affected=${affecting.length > 0}`);
