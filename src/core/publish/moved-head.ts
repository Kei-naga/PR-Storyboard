import type { ScmClient } from "../ports/index.js";
import type { PublishableBoard } from "./targets.js";

export interface MovedHeadRefusal {
  code: "CHANGE_MOVED";
  message: string;
}

/**
 * Why `board` must not be written to GitHub, or undefined while its pull request still has the
 * head it describes (ADR-0047). Call it right before the first write; it rejects when the head
 * cannot be read.
 */
export async function refuseMovedHead(
  scm: Pick<ScmClient, "getHeadSha">,
  board: PublishableBoard,
): Promise<MovedHeadRefusal | undefined> {
  const { repo, headSha, pullRequest } = board.facts.change;
  const current = await scm.getHeadSha({ repo, prNumber: pullRequest.number });
  if (current === headSha) return undefined;
  return {
    code: "CHANGE_MOVED",
    message: `The head of ${repo}#${pullRequest.number} is now ${current}, but the board describes ${headSha}. Nothing was written to GitHub. Make the board again from the current pull request.`,
  };
}
