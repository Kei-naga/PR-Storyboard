## Summary

<!-- What does this pull request change, and why? Link the issue. -->

Closes #

## Behavior & Laws

<!-- Which laws (oracles/) or acceptance flows (tests/acceptance/) does this cover? -->

- Oracles / Laws:
- Acceptance tests:
- `oracle-gaps` result (source, seed, remaining gaps):

- [ ] This pull request changes `oracles/laws.lock.json` (law/behavior change — needs spec approval)
- [ ] This pull request does not change behavior (refactoring, docs, chore)

## Design decisions

<!-- A new dependency, a new area under src/, or a harness policy change needs an ADR (docs/adr/0013-require-adr-for-design-decisions.md). -->

- [ ] This pull request makes no design decision
- [ ] ADRs added or superseded:

## Definition of Done

- [ ] The behavior and laws are approved and covered by oracles and/or acceptance tests
- [ ] `oracle-gaps` completed with 0 unresolved gaps on owned modules and passes `oracles-review` checks (or N/A)
- [ ] `npm run check` passes (including `lint:oracles` and `typecheck`)
- [ ] No `skip` / `only` / `test.fails` or disabled oracle lint rules remain
- [ ] Related documentation is updated

## Notes for reviewers

<!-- Anything reviewers should look at first. Mention if an AI agent wrote a substantial part. -->
