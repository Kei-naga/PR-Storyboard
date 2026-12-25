import type { GitRunner } from "./git-pages.js";

const GITHUB_REMOTE =
  /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i;

export interface PushRepositoryInput {
  git: GitRunner;
  repoDir: string;
  remote: string;
  /** The only repository, as `owner/name`, that `remote` may push to. */
  repo: string;
}

export interface PushRepositoryRefusal {
  code: "REPOSITORY_MISMATCH";
  message: string;
}

async function configValues(git: GitRunner, repoDir: string, key: string): Promise<Array<string>> {
  // `git config` exits 1 when the key is unset.
  const out = await git(["config", "--get-all", key], repoDir).catch(() => "");
  return out.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()]));
}

/**
 * The repositories that `git push <remote>` in `repoDir` pushes to, as `owner/name` on GitHub, or
 * undefined for a URL outside GitHub. Configured URLs, not `git remote get-url`: an insteadOf
 * rewrite says where git connects, while the configured URL says which repository it is.
 */
async function pushRepositories(
  git: GitRunner,
  repoDir: string,
  remote: string,
): Promise<Array<string | undefined>> {
  const pushUrls = await configValues(git, repoDir, `remote.${remote}.pushurl`);
  const urls =
    pushUrls.length > 0 ? pushUrls : await configValues(git, repoDir, `remote.${remote}.url`);
  return urls.map((url) => GITHUB_REMOTE.exec(url)?.[1]);
}

/**
 * Why a board of `repo` must not be pushed to `remote`, or undefined when every push URL is `repo`
 * (ADR-0024, ADR-0038). Call it before the first write.
 */
export async function refuseOtherRepository(
  input: PushRepositoryInput,
): Promise<PushRepositoryRefusal | undefined> {
  const { git, repoDir, remote, repo } = input;
  const targets = await pushRepositories(git, repoDir, remote);
  if (
    targets.length > 0 &&
    targets.every((target) => target?.toLowerCase() === repo.toLowerCase())
  ) {
    return undefined;
  }
  const named = targets.map((target) => target ?? "a remote outside GitHub").join(", ");
  return {
    code: "REPOSITORY_MISMATCH",
    message: `${remote} of ${repoDir} pushes to ${named || "nowhere"}, not only ${repo}. Publish from a clone of ${repo}.`,
  };
}
