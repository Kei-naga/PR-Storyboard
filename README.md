# Behavvy

**English** | [日本語](README.ja.md)

Behavvy makes a one-page board that shows whether the behavior a pull request changes serves its purpose, so you can judge the change before you read the diff.

Your own AI coding agent writes the board through an MCP server. Behavvy collects the facts, checks what the agent wrote against a schema, and renders one HTML file. There is no Behavvy server and no extra AI API key.

![A board for a pull request: a headline, counts of what needs attention, a summary of why and what changed, and a before/after comparison with the evidence for it](docs/images/sample-board.png)

This is the top of the board for [#144](https://github.com/Kei-naga/behavvy/pull/144) in this repository, translated into English. You can [open the published board](https://kei-naga.github.io/behavvy/pr-144/) and click through it; the text there is in Japanese.

## What a board tells you

- **Purpose and behavior, side by side.** Why the change was made, and what each behavior was before and is after.
- **What is backed by a test, and what is not.** Each behavior change names the tests the agent found for it, or says that it cites none.
- **Where a person should look.** Risk signals, and differences between the description and the code.
- **Facts apart from inference.** What was computed from the pull request is labeled `Fact`; what the AI wrote is labeled `AI Inference`, with the files and lines it relies on.

A board does not approve a pull request or give it a score. The thinking behind it is in [docs/CONCEPT.md](docs/CONCEPT.md) (Japanese).

## Getting started

You need:

- Node.js 22.13 or later in the 22 line, 24, or 26 and later
- A repository on GitHub
- A GitHub token in `GITHUB_TOKEN` or `GH_TOKEN`, or the [GitHub CLI](https://cli.github.com/) signed in with `gh auth login`

Only Claude Code has been tested. The board tools are plain MCP, so other MCP clients should work too, but nobody has confirmed it yet ([#39](https://github.com/Kei-naga/behavvy/issues/39)).

### 1. Make a board on your machine

Add the server to `.mcp.json` at the root of your repository:

```json
{
  "mcpServers": {
    "behavvy": {
      "command": "npx",
      "args": ["-y", "behavvy@0.1.0-beta.0", "mcp"]
    }
  }
}
```

Boards are saved in `.behavvy/`, so ignore it:

```gitignore
.behavvy/
```

Restart Claude Code, approve the server, and ask for a board:

> Make a Behavvy board for PR 123.

The agent replies with the path of an HTML file. Open it in a browser. Nothing has been written to GitHub at this point.

### 2. Share it on the pull request

Ask the agent to publish the board:

> Publish the board for PR 123.

This pushes the board to the `gh-pages` branch of `origin` and adds a comment with a link to the pull request. Publishing again updates the same page and the same comment.

The first publish creates the `gh-pages` branch. After it, turn on GitHub Pages once: in **Settings → Pages**, choose **Deploy from a branch**, then `gh-pages` and `/ (root)`.

Before you publish, know that:

- **Pages can be public even when the repository is private.** Behavvy therefore refuses to publish unless GitHub says the repository is public. To publish anyway, set `publish.allow_private_pages` ([Configuration](#configuration)).
- **Already using GitHub Pages?** Boards appear only if your site is served from `gh-pages`. Behavvy adds `pr-<number>/` directories and a `.nojekyll` file there, and `.nojekyll` turns off Jekyll for the whole site.

### 3. Optional: make a board whenever Claude Code opens a pull request

Add a hook to `.claude/settings.json`. After Claude Code runs `gh pr create`, the hook asks it to make **and publish** the board, so finish step 2 first. The hook needs the GitHub CLI.

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "if": "Bash(gh pr create *)",
            "command": "npx -y behavvy@0.1.0-beta.0 hook pr-create",
            "timeout": 60
          }
        ]
      },
      {
        "matcher": "PowerShell",
        "hooks": [
          {
            "type": "command",
            "if": "PowerShell(gh pr create *)",
            "command": "npx -y behavvy@0.1.0-beta.0 hook pr-create",
            "timeout": 60
          }
        ]
      }
    ]
  }
}
```

This works only in Claude Code.

## Configuration

Behavvy works without configuration. To change something, put a `.behavvy.yml` at the root of your repository, with only the settings you need, and restart the MCP server. Paths are glob patterns.

```yaml
# Language of the board's labels: en (default) or ja.
language: en

noise:
  # Files to leave out, on top of the lockfiles and generated files Behavvy already skips.
  extra:
    - "examples/**"

risk:
  # Files that always raise an authentication or permission signal when they change.
  auth_paths:
    - "src/accounts/**"
  # Files whose exports are your public API. A changed export here raises a signal.
  public_api_paths:
    - "src/index.ts"
  # Raise a signal when one directory starts to import from another. Off by default.
  module_dependencies: true

limits:
  # Above this many changed lines, the board shows only facts, without the AI's text.
  max_changed_lines: 20000

publish:
  # Publish to GitHub Pages even if the repository is not public. Off by default.
  allow_private_pages: false
```

## What it does not do yet

- **Boards for pull requests opened by people.** The hook covers only pull requests that Claude Code opens. For the others, ask your agent for a board.
- **Updates on every push.** A board describes one commit. After you push more, ask for a new one.
- **Publishing from private repositories by default.** See [step 2](#2-share-it-on-the-pull-request).
- **Hosts other than GitHub.**

Plans and known problems are in [Issues](https://github.com/Kei-naga/behavvy/issues).

## Learn more

- Command line: `npx behavvy@0.1.0-beta.0 --help`
- Design decisions: [docs/adr/](docs/adr/) (Japanese)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)
- Reporting a vulnerability: [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE)
