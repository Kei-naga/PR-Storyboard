---
name: agy-review
description: Review the current branch with agy (a model of another family) before opening a pull request, fix or dismiss each finding, and repeat until no finding calls for another round (critical/high/medium in rounds 1-2, critical/high from round 3), at most three rounds for each change. Use before every `gh pr create`, and when asked for a pre-PR or cross-model review.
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

Stop and open the pull request when a round returns no new finding that calls for another round:
critical/high/medium in rounds 1 and 2 of the branch, critical/high from round 3 on. From round 3
the script also runs agy at `--effort medium` instead of `high` to save tokens. Medium findings
in those rounds are still fixed or dismissed; they just do not start another round, so a medium
fix there may carry the skip trailer.
A finding that repeats a dismissed one without new evidence is not new.

Otherwise run the next round. Rounds come in cycles of at most three:

- The first cycle reviews the whole branch.
- A cycle ends after three rounds, or after a round with no finding that calls for another round.
- The next run after a cycle ends starts a new cycle that reviews only the commits made since the
  last reviewed one (the whole branch again after a rebase). So a fix made after round 3, or any
  later change such as a fix for a Copilot comment, gets its own three rounds.

If a cycle's third round raises critical/high findings you dismiss, the cycle stops there:
open the pull request and list those dismissals for a human to decide. Fixing one instead means
the fix is reviewed in the next cycle.

## The five-round valve

A branch gets at most five rounds in all, whatever the cycles. The script refuses a sixth, and the
push gate then asks you to bring the rest to the user. Show the user what is unreviewed and any open
critical/high finding. If they accept, add `Agy-Review-Skip: <their reason>` to those commits;
if they want a fresh review, `--reset` starts the branch over. Do not add that trailer, or reset,
on your own.

## In the pull request

Under "Notes for reviewers", add a short summary: rounds run, findings per round by severity,
what was fixed, and each dismissal with its reason.
