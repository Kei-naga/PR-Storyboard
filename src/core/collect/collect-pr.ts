import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseRepoSlug, type ScmClient } from "../ports/index.js";
import { type PrData, PrDataSchema } from "../schemas/index.js";

const SAFE_SHA_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface CollectPrOptions {
  scm: ScmClient;
  repo: string;
  prNumber: number;
  outputBaseDir?: string;
}

export interface CollectPrResult {
  pr: PrData;
  outputDir: string;
  outputPath: string;
}

export async function collectPr(options: CollectPrOptions): Promise<CollectPrResult> {
  parseRepoSlug(options.repo);
  if (!Number.isInteger(options.prNumber) || options.prNumber < 1) {
    throw new RangeError(`Invalid pull request number: ${String(options.prNumber)}`);
  }

  const rawPr = await options.scm.getPullRequest({
    repo: options.repo,
    prNumber: options.prNumber,
  });
  const pr = PrDataSchema.parse(rawPr);

  if (pr.repo.toLowerCase() !== options.repo.toLowerCase() || pr.number !== options.prNumber) {
    throw new Error(
      `SCM response mismatch: requested ${options.repo}#${options.prNumber}, received ${pr.repo}#${pr.number}.`,
    );
  }

  if (!SAFE_SHA_PATTERN.test(pr.headSha)) {
    throw new RangeError(`Unsafe headSha "${pr.headSha}" cannot be used in output directory name.`);
  }

  const baseDir = options.outputBaseDir ?? path.resolve(".storyboard");
  const outputDir = path.join(baseDir, `${pr.number}-${pr.headSha}`);
  const outputPath = path.join(outputDir, "pr.json");

  await mkdir(outputDir, { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(pr, null, 2)}\n`, "utf8");

  return { pr, outputDir, outputPath };
}
