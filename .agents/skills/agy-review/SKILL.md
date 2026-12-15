---
name: agy-review
description: Review the current branch with agy (a model of another family) before opening a pull request, fix or dismiss each finding, and repeat until no new critical/high/medium finding remains or three rounds have run. Use before every `gh pr create`, and when asked for a pre-PR or cross-model review.
---

# Pre-PR review with agy

Why and when: `docs/adr/0013-pre-pr-cross-model-review.md`. The author model (you) does not
review its own change; agy does, and you act on what it finds.

## Before the first round

- Commit everything: only committed HEAD is reviewed.
- `npm run check` passes.
- A new review cycle starts on a fresh branch. To start over on the same branch, pass `--reset`.

## One round

1. Run `npm run review:agy` (add `-- --base <ref>` if the branch is not based on `origin/main`).
   It can take several minutes; run it in the background and wait for it to finish.
   It prints each finding and writes `round-<n>.json` under
   `$(git rev-parse --git-path agy-review)/<branch>/`.
2. Decide every finding, then append one entry per finding to `dispositions.json` in the same
   folder (a JSON array):

   ```json
   { "round": 1, "id": 3, "file": "src/x.ts", "start_line": 10, "severity": "medium",
     "message": "<agy's message>", "disposition": "fixed", "reason": "<what you changed, or why it is wrong>" }
   ```

   - `critical` / `high` / `medium`: fix it, or dismiss it with a concrete reason (a wrong
     premise, a law or ADR that allows it, a test that shows otherwise). "Out of scope" is a
     reason only when you name the issue that tracks it.
   - `low`: fix it only when the fix is small and clearly right; otherwise dismiss with a reason.
   - Verify before you act: read the code agy points at. agy is often wrong on low findings.
3. Commit the fixes (`npm run check` must still pass).

The script refuses the next round until every finding of the last round has a disposition.

## When to stop

Stop and open the pull request when a round returns no new critical/high/medium finding.
A finding that repeats a dismissed one without new evidence is not new.

Otherwise run the next round. The script allows three rounds per branch. If round 3 still has
open critical/high/medium findings, do not start over: open the pull request (or stop, if the
user asked you to), and list those findings for a human to decide.

## In the pull request

Under "Notes for reviewers", add a short summary: rounds run, findings per round by severity,
what was fixed, and each dismissal with its reason.
