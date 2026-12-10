# Contributing to PR-Storyboard

Thank you for your interest in PR-Storyboard. This guide explains how we work and how to propose changes.

> **Project status:** PR-Storyboard is in the design stage. There is no code yet, so the commands below are planned and will be confirmed when the repository is scaffolded. The design documents are written in Japanese; code, comments, oracles/tests and commit messages are in English. Feel free to open issues and pull requests in English or Japanese.

## What PR-Storyboard is

PR-Storyboard turns every pull request into a one-page board that explains why the change was made, how it approaches the problem, what changed, what it affects and what looks risky, so reviewers understand a pull request before they read the code.

- Concept (what we want to achieve): [`docs/CONCEPT.md`](docs/CONCEPT.md)
- Development plan and schedule: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)
- Development process (TanStack Oracles + Vitest cycle, branches, Definition of Done): [`docs/PROCESS.md`](docs/PROCESS.md)
- Test and AI development harness: [`docs/HARNESS.md`](docs/HARNESS.md)

## How we work: Law-driven verification with TanStack Oracles and Vitest

Every change in behavior starts by agreeing on the behavioral laws and acceptance criteria before writing code:

- **Core invariants, state transitions and validation logic** (`analyze`, `validate`, `publish` idempotency, server authorization and staleness) are verified with **TanStack Oracles** (`@tanstack/oracles`) under `oracles/` and hardened with `oracle-gaps` mutation checks.
- **End-to-end user flows, contracts and HTML rendering** are verified with plain **Vitest** under `tests/acceptance/`, `tests/contract/` and snapshots.

### Workflow

1. **Discovery** – In an issue or discussion, clarify the story, behavioral laws/rules, concrete examples and open questions. Decide which parts belong in TanStack Oracles and which belong in Vitest acceptance, contract or snapshot tests.
2. **Spec / Law approval** – A maintainer approves the laws and acceptance criteria before implementation starts.
3. **Implementation (outside-in)** – Write the oracle (`oracles/**/*.oracle.test.ts`) and/or acceptance tests (`tests/acceptance/**/*.test.ts`), watch them fail, then build the implementation test-first with unit tests (`src/**/*.test.ts`) until they pass.
4. **Gap check & finish** – Run `npm run test:gaps` (`oracle-gaps`) against owned modules to catch surviving mutants, make `npm run check` pass, and open a pull request.

Bug fixes start with a failing oracle (law or counterexample history), acceptance test or unit test that reproduces the bug.

### Writing oracles and tests

- Write in English.
- Keep each oracle focused on a clear behavioral law (`law.statement`) and declare the production files it judges in `owns`.
- Keep the independent `model` simple (pure functions, `Map`/`Set`) and never reuse production optimizations or helpers inside the model.
- Use fakes and recorded fixtures for external services (GitHub, AI, clock, IDs). Never call external services from the default checks.

See [`docs/PROCESS.md` §5](docs/PROCESS.md#5-オラクルと受け入れテストの書き方) for details and examples.

## Getting started (planned)

Prerequisites: Node.js (current LTS) and npm.

```sh
npm install
npm run check            # lint, typecheck, unit, oracle, acceptance, contract and snapshot tests
npm run test:unit        # unit tests only
npm run test:oracle      # TanStack Oracles only (oracles/**/*.oracle.test.ts)
npm run test:gaps        # oracle-gaps mutation check against owned modules
npm run test:acceptance  # acceptance tests only (tests/acceptance/)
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
- Fill in the pull request template.
- Reviewers read `oracles/` and `tests/acceptance/` diffs first to confirm the behavior before reading the implementation.
- Pull requests are merged with a merge commit after CI passes and a maintainer approves.

### Definition of Done

- [ ] The behavior and laws are agreed on and covered by oracles and/or acceptance tests
- [ ] `npm run test:gaps` passes on owned modules with no unintended surviving mutants
- [ ] `npm run check` passes
- [ ] No `skip` / `only` remains in tests
- [ ] Related documentation is updated
- [ ] CI passes and a maintainer approves

## Code, tests, comments and commit messages

Keep each kind of information in its own place:

- **Code (`How`)**: Express how the logic works through clear naming and structure instead of restating it in comments.
- **Tests (`What`)**: Describe what behavior is guaranteed through test names, laws and assertions rather than implementation details.
- **Commit messages (`Why`)**: Write in English, in the imperative mood ("Add ...", "Fix ..."), with a short summary line and a body that explains *why* the change was needed.
- **Code comments (`Why not`)**: Explain only why a more obvious alternative was rejected or why a constraint/workaround exists.

## AI-assisted contributions

You may use AI coding agents. The repository ships a harness for them (`CLAUDE.md`, `AGENTS.md`, skills and hooks) that keeps them on the same verification cycle. Whatever tool you use:

- You are responsible for every line you submit.
- Do not let an agent change or weaken approved `oracles/**` files, skip or delete tests, or loosen the harness without asking a maintainer.
- Mention in the pull request if a substantial part was written by an AI agent.

## Security

- Never commit secrets, tokens or API keys, including in fixtures.
- Fixtures must not contain private code. Use public repositories or hand-written data.
- Report vulnerabilities privately to the maintainers instead of opening a public issue. A dedicated security policy will be added before the first release.

## License

The license has not been chosen yet. It will be added before the first release, and contributions will be made under it.
