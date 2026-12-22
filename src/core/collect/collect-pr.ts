import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseRepoSlug, resolveArtifactDir, type ScmClient } from "../ports/index.js";
import { type PrData, PrDataSchema } from "../schemas/index.js";

export interface CollectPrOptions {
  scm: Pick<ScmClient, "getPullRequest">;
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

  const baseDir = options.outputBaseDir ?? path.resolve(".behavvy");
  const outputDir = resolveArtifactDir(baseDir, {
    repo: pr.repo,
    prNumber: pr.number,
    sha: pr.headSha,
  });
  const outputPath = path.join(outputDir, "pr.json");

  await mkdir(outputDir, { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(pr, null, 2)}\n`, "utf8");

  return { pr, outputDir, outputPath };
}
