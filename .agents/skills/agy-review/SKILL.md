---
name: agy-review
description: Review the current branch with agy (a model of another family) before opening a pull request, fix or dismiss each finding, and repeat until no finding calls for another round (critical/high/medium in rounds 1-2 of a change, critical/high from round 3), at most five rounds for each change. Use before every `gh pr create`, and when asked for a pre-PR or cross-model review.
---

# Pre-PR review with agy

Why and when: `docs/adr/0014-pre-pr-cross-model-review.md`. The author model (you) does not
review its own change; agy does, and you act on what it finds.

## Before the first round

- Commit everything: only committed HEAD is reviewed.
- `npm run check` passes.
- A new review cycle starts on a fresh branch. To start over on the same branch, pass `--reset`.

## One round

1. Run `npm run review:agy` (add `-- --base <ref>` if the branch is not based on `origin/main`).
   It can take several minutes; run it in the background and wait for it to finish.
   It prints each finding and writes `round-<n>.json` under
   `$(git rev-parse --git-path agy-review)/<branch slug>/`, where each run of characters other
   than ASCII letters, digits, `_`, `.` and `-` in the branch name becomes `_` (`chore/x` →
   `chore_x`). Its last line names the `dispositions.json` to write.
2. Decide every finding, then append one entry per finding to that `dispositions.json`
   (a JSON array). `disposition` is exactly `"fixed"` or `"dismissed"`; `reason` is required for
   both. The script reads the rest of the finding from `round-<n>.json`:

   ```json
   [
     { "round": 1, "id": 3, "disposition": "fixed", "reason": "Validate the value before use." },
     { "round": 1, "id": 4, "disposition": "dismissed", "reason": "ADR-0010 requires this." }
   ]
   ```

   - `critical` / `high` / `medium`: fix it, or dismiss it with a concrete reason (a wrong
     premise, a law or ADR that allows it, a test that shows otherwise). "Out of scope" is a
     reason only when you name the issue that tracks it.
   - `low`: fix it only when the fix is small and clearly right; otherwise dismiss with a reason.
   - Verify before you act: read the code agy points at. agy is often wrong on low findings.
3. Commit the fixes (`npm run check` must still pass).

The script refuses the next round until every finding of every earlier round has a disposition.

## The push gate

The safety-gate hook blocks `git push` and `gh pr create` on a branch whose code changes agy has
not seen; its message says what is missing. Changes to `docs/` and `.md` files alone pass.

- After the last round, every commit that changes code needs another round, or the trailer
  `Agy-Review-Skip: <reason>`. Use the trailer only for a fix to a low finding, or for a
  reviewer's small, exact fix (a wording change, a one-line guard). New logic gets a round.
- After you fix a finding that calls for another round, the next round is required; the trailer does not
  replace it.

## When to stop

Rounds come in cycles; each cycle reviews one change:

- The first cycle reviews the whole branch. The next run after a cycle ends starts a new cycle that
  reviews only the commits since the last reviewed one (the whole branch again after a rebase, or
  after merging a base its start does not contain). So a fix for a Copilot comment, or any later
  change, gets its own cycle.
- A cycle ends with a round that has no new finding calling for another round: critical/high/medium
  in rounds 1 and 2 of the cycle, critical/high from round 3 on.
- From round 3 of a cycle, the script runs agy at `--effort medium` instead of `high`. Medium
  findings there are still fixed or dismissed; they just do not call for another round, so a medium
  fix there may carry the skip trailer.

A finding that repeats a dismissed one without new evidence is not new. Stop and open the pull
request when the cycle ends.

## The five-round valve

A cycle gets at most five rounds. If its fifth round still has a critical/high finding, the cycle is
exhausted: the script refuses to go on, and the push gate asks you to bring what is left to the
user. Show them what is unreviewed and the open critical/high findings. If they accept it as it is,
add `Agy-Review-Skip: <their reason>` to those commits; if they want it reviewed, run
`npm run review:agy -- --next-cycle`. Do neither on your own.

## In the pull request

Under "Notes for reviewers", add a short summary: rounds run, findings per round by severity,
what was fixed, and each dismissal with its reason.
