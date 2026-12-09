# Contributing to PR-Storyboard

Thank you for your interest in PR-Storyboard. This guide explains how we work and how to propose changes.

> **Project status:** PR-Storyboard is in the design stage. There is no code yet, so the commands below are planned and will be confirmed when the repository is scaffolded. The design documents are written in Japanese; behavior specifications (`.feature` files), code, comments and commit messages are in English. Feel free to open issues and pull requests in English or Japanese.

## What PR-Storyboard is

PR-Storyboard turns every pull request into a one-page board that explains why the change was made, how it approaches the problem, what changed, what it affects and what looks risky, so reviewers understand a pull request before they read the code.

- Concept (what we want to achieve): [`docs/CONCEPT.md`](docs/CONCEPT.md)
- Development plan and schedule: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)
- Development process (BDD cycle, branches, Definition of Done): [`docs/PROCESS.md`](docs/PROCESS.md)
- Test and AI development harness: [`docs/HARNESS.md`](docs/HARNESS.md)

## How we work: behavior-driven development

Every change in behavior starts as a scenario. The `.feature` files under `features/` are the single source of truth for what PR-Storyboard does.

1. **Discovery** – In an issue, describe the user story and work through examples with Example Mapping: rules, concrete examples for each rule, and open questions.
2. **Formulation** – Write the examples as Gherkin scenarios in a `.feature` file, tagged `@wip`.
3. **Spec review** – A maintainer approves the scenarios before implementation starts.
4. **Automation** – Write step definitions and watch the scenario fail, then build the implementation test-first with unit tests until the scenario passes.
5. **Finish** – Remove `@wip`, make `npm run check` pass, and open a pull request.

Bug fixes start with a failing scenario or unit test that reproduces the bug.

### Writing scenarios

- Write in English, using `Feature`, `Rule`, `Scenario`, `Given`, `When`, `Then`.
- Be declarative: describe what happens, not how to operate the tool.
- One behavior per scenario. Name the scenario after that behavior.
- Use the user's language, not function names or file formats, unless the user sees them.
- Keep `Background` minimal. Use `Scenario Outline` for rows of examples of a rule.

See [`docs/PROCESS.md` §5](docs/PROCESS.md#5-gherkin-の書き方) for examples and tags.

## Getting started (planned)

Prerequisites: Node.js (current LTS) and npm.

```sh
npm install
npm run check          # lint, typecheck, unit, acceptance, contract and snapshot tests
npm run test:unit      # unit tests only
npm run test:acceptance
npm run test:wip       # scenarios tagged @wip
```

The default checks never call GitHub or any AI service. They use fakes and recorded fixtures, so they run offline and give the same result every time.

## Branches and pull requests

- Create a short-lived branch from `main`:
  - `feat/...` new behavior
  - `fix/...` bug fix
  - `spec/...` `.feature` changes only
  - `docs/...` documentation
  - `chore/...` everything else
- Keep a pull request to one feature or part of one. Split large changes by scenario.
- For a small feature, make the first commit the `.feature` change only, so reviewers can approve the behavior before reading the implementation. For a larger feature, open a spec-only pull request first.
- Fill in the pull request template.
- Pull requests are merged with a merge commit after CI passes and a maintainer approves.

### Definition of Done

- [ ] The behavior is written as approved scenarios
- [ ] `@wip` is removed and the scenarios pass
- [ ] `npm run check` passes
- [ ] No `skip` / `only` remains in tests
- [ ] Related documentation is updated
- [ ] CI passes and a maintainer approves

## Code, tests, comments and commit messages

Keep each kind of information in its own place:

- **Code (`How`)**: Express how the logic works through clear naming and structure instead of restating it in comments.
- **Tests (`What`)**: Describe what behavior is guaranteed through test names and assertions rather than implementation details.
- **Commit messages (`Why`)**: Write in English, in the imperative mood ("Add ...", "Fix ..."), with a short summary line and a body that explains *why* the change was needed.
- **Code comments (`Why not`)**: Explain only why a more obvious alternative was rejected or why a constraint/workaround exists.

## AI-assisted contributions

You may use AI coding agents. The repository ships a harness for them (`CLAUDE.md`, `AGENTS.md`, skills and hooks) that keeps them on the same BDD cycle. Whatever tool you use:

- You are responsible for every line you submit.
- Do not let an agent change approved `.feature` files, skip or delete tests, or loosen the harness without asking a maintainer.
- Mention in the pull request if a substantial part was written by an AI agent.

## Security

- Never commit secrets, tokens or API keys, including in fixtures.
- Fixtures must not contain private code. Use public repositories or hand-written data.
- Report vulnerabilities privately to the maintainers instead of opening a public issue. A dedicated security policy will be added before the first release.

## License

The license has not been chosen yet. It will be added before the first release, and contributions will be made under it.
