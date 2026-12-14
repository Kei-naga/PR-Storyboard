# Contributing to PR-Storyboard

Thank you for your interest in PR-Storyboard. This guide explains how we work and how to propose changes.

> **Project status:** PR-Storyboard is in early Phase 1 development. The design documents are written in Japanese; code, comments, oracles/tests and commit messages are in English. Feel free to open issues and pull requests in English or Japanese.

## What PR-Storyboard is

PR-Storyboard turns every pull request into a one-page board for quickly checking whether the behavior it introduces serves its purpose. The board pairs what the change is for with how observable behavior changed, shows which of those changes automated checks back and which they do not, and points out spec and constraint changes and hard-to-revert changes as the places that need human judgment. Correctness rests on mechanical verification, not on reading summarized diffs.

- Concept (what we want to achieve): [`docs/CONCEPT.md`](docs/CONCEPT.md)
- Development plan and schedule: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)
- Development process (TanStack Oracles + Vitest cycle, branches, Definition of Done): [`docs/PROCESS.md`](docs/PROCESS.md)
- Test and AI development harness: [`docs/HARNESS.md`](docs/HARNESS.md)

## How we work: TanStack Oracles and Vitest

Every change in behavior starts by agreeing on the behavioral laws and acceptance criteria before writing code:

- **Core invariants, state transitions and validation logic** (`analyze`, `validate`, `publish` idempotency, server authorization and staleness) are verified with **TanStack Oracles** (`@tanstack/oracles`) under `oracles/`, following the official `@tanstack/oracles` workflow (`oracles-explore`, `oracles-design`, `oracles-review`, `oracles-evaluate-review`) and `oracle-gaps`.
- **End-to-end user flows, contracts and HTML rendering** are verified with plain **Vitest** under `tests/acceptance/`, `tests/contract/` and snapshots.

### Workflow

1. **Discovery / Explore** – Clarify the story, potential laws (`"For every ..."` with explicit authority and limits), concrete examples and open questions. When code exists, probe it first with small scripts.
2. **Law approval** – A maintainer approves the potential laws and acceptance criteria before implementation starts.
3. **Design & Implementation (oracle first)** – Write the literate oracle file (`oracles/**/*oracle*.test.ts`: law block + `oracleProperty` + independent model + histories + driver + check + calibration) and/or acceptance tests (`tests/acceptance/**/*.test.ts`), watch them go RED, then implement production code (with unit tests in `src/**/*.test.ts`) until GREEN.
4. **Gap check & Review** – Run `oracle-gaps` against owned modules and close every gap (no equivalent-mutant exits or limit waivers), check with `oracles-review`, make `npm run check` pass, and open a pull request.

Bug fixes start with a failing oracle (law + history for the bug class), acceptance test or unit test on unchanged production code.

### Writing oracles and tests

- Write in English.
- Keep oracle files strictly to `oracleProperty` (no ordinary unit tests inside oracle files; enforced by `@tanstack/eslint-plugin-oracles`) and include them in TypeScript typechecking.
- Keep each independent `model` free of production algorithms and helpers, and include a calibration that proves each check rejects a wrong answer.
- Use fakes and recorded fixtures for external services (GitHub, AI, clock, IDs). Never call external services from the default checks.

See [`docs/PROCESS.md` §5](docs/PROCESS.md#5-オラクルと受け入れテストの書き方) and the official `@tanstack/oracles` skills for full details.

## Getting started

Prerequisites: Node.js (`^22.13.0 || ^24.0.0 || >=26.0.0`) and npm.

```sh
npm install
npm run check            # Biome lint, lint:oracles, typecheck, unit, oracles baseline, acceptance and contract tests
npm run test:unit        # unit tests only
npm run test:oracles     # TanStack Oracles baseline (vitest.oracle.config.ts)
npm run test:gaps        # oracle-gaps mutation check against owned modules
npm run test:acceptance  # acceptance tests only (tests/acceptance/)
npm run test:contract    # contract tests only (tests/contract/)
npm run lint:oracles     # @tanstack/eslint-plugin-oracles
```

The default checks never call GitHub or any AI service. They use fakes, recorded fixtures and deterministic generators, so they run offline and give reproducible results.

## Branches and pull requests

- Create a short-lived branch from `main`:
  - `feat/...` new behavior
  - `fix/...` bug fix
  - `spec/...` specification or law changes
  - `docs/...` documentation
  - `chore/...` everything else
- Keep a pull request focused on one feature or one group of laws. Split large changes into smaller PRs.
- Fill in the pull request template, including `oracle-gaps` results (owned sources, seed, remaining gaps) when touching oracles or owned code.
- Reviewers read `oracles/` (law blocks and independent models) and `tests/acceptance/` diffs first to confirm the behavior before reading the implementation.
- Pull requests are merged with a merge commit after CI passes and a maintainer approves.

### Definition of Done

- [ ] The behavior and laws are approved and covered by oracles and/or acceptance tests
- [ ] `oracle-gaps` completed with no unresolved gaps on owned modules and passes `oracles-review` checks
- [ ] `npm run check` passes (including `lint:oracles` and `typecheck`)
- [ ] No `skip` / `only` / `test.fails` or disabled oracle lint rules remain
- [ ] Related documentation is updated
- [ ] CI passes and a maintainer approves

## Code, tests, comments and commit messages

Keep each kind of information in its own place:

- **Code (`How`)**: Express how the logic works through clear naming and structure instead of restating it in comments.
- **Tests & Oracles (`What`)**: Describe what behavior is guaranteed through law blocks, `oracleProperty`, test names and assertions rather than implementation details.
- **Commit messages (`Why`)**: Write in English, in the imperative mood ("Add ...", "Fix ..."), with a short summary line and a body that explains *why* the change was needed.
- **Code comments (`Why not`)**: Explain only why a more obvious alternative was rejected or why a constraint/workaround exists (aside from literate law blocks in oracle files).

## AI-assisted contributions

You may use AI coding agents. The repository ships a harness for them (`CLAUDE.md`, `AGENTS.md`, official `@tanstack/oracles` skill pointers and hooks) that keeps them on the same verification cycle. Whatever tool you use:

- You are responsible for every line you submit.
- Do not let an agent adopt or weaken `oracles/**` laws, disable oracle lint rules, skip or delete tests, or loosen the harness without asking a maintainer.
- Mention in the pull request if a substantial part was written by an AI agent.

## Security

- Never commit secrets, tokens or API keys, including in fixtures.
- Fixtures must not contain private code. Use public repositories or hand-written data.
- Report vulnerabilities privately to the maintainers instead of opening a public issue. A dedicated security policy will be added before the first release.

## License

The license has not been chosen yet. It will be added before the first release, and contributions will be made under it.
