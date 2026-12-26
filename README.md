# Behavvy

**English** | [日本語](README.ja.md)

Behavvy shows you at a glance how a pull request changes the way your software behaves.

AI now writes code faster than people can read it. Tests and other checks can catch mistakes in the code, but only a person can judge whether the behavior has drifted from what the change was meant to do. Behavvy puts the purpose, the behavior changes, and the tests behind them on a one-page board, so that you notice that drift right away.

![A board for a pull request: a headline, counts of what needs attention, a summary of why and what changed, and a before/after comparison with the evidence for it](docs/images/sample-board.png)

The AI agent you already use makes the board, so you need no extra AI subscription or API key.

## What a board tells you

- **Does the behavior serve the purpose?** Why the change was made, next to what each behavior was before and is after.
- **What is tested, and what is not?** Each behavior change shows the tests that cover it, or that there are none.
- **Where should you look closely?** Risky changes, and places where the description and the code disagree.
- **What is fact, and what is the AI's reading?** The two are labeled apart, and the AI's text points to the code it is based on.

## Getting started

You need:

- Node.js 22 (22.13 or later), 24, or 26 and later
- A repository on GitHub, and the [GitHub CLI](https://cli.github.com/) signed in with `gh auth login`
- A clone of that repository, where `git fetch origin` works. Behavvy reads the diffs from it

You use Behavvy from an AI agent that supports MCP. So far it is confirmed to work only with Claude Code, and the settings below are for Claude Code.

### 1. Make a board

Add Behavvy to `.mcp.json` at the root of your repository:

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

Boards are saved in `.behavvy/`, so add it to `.gitignore`:

```gitignore
.behavvy/
```

Restart your agent, approve the server, and ask:

> Make a Behavvy board for PR 123.

You get an HTML file to open in your browser. Nothing is posted to GitHub.

### 2. Share it on the pull request

> Publish the board for PR 123.

The board goes to GitHub Pages, and the pull request gets a comment with a link to it. After you push more commits, ask your agent to make and publish the board again. The comment then links to the new board, and earlier boards stay at their own URLs.

After the first time you publish, turn on GitHub Pages: in **Settings → Pages**, choose **Deploy from a branch**, then `gh-pages` and `/ (root)`.

- **Private repositories:** the published page may be visible to anyone, so Behavvy does not publish unless you [allow it](#configuration).
- **Repositories that already use GitHub Pages:** boards appear only if the site is served from `gh-pages`. Publishing turns off Jekyll for the whole site.
- **To remove a published board:** delete its directory, `changes/<base SHA>..<head SHA>/`, from the `gh-pages` branch and push. If `pr-<number>/` opens that board, delete it too. The board stays in the branch's Git history.

### 3. Make boards automatically (optional)

In Claude Code, a hook can have a board made and published each time the agent opens a pull request. Add it to `.claude/settings.json`:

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

## Supported languages

Behavvy explains changes in any language. The language decides how much it can also detect on its own, without relying on the AI:

| Support | Languages | What is detected |
| --- | --- | --- |
| Full | TypeScript / JavaScript, Python, Go | Changes to exports, disabled tests, removed assertions, new dependencies |
| Partial | Rust, Java, Kotlin, C#, Ruby, PHP, Swift, Scala, Groovy, Elixir, Dart, C / C++, Haskell | Changed tests, and some of the above |
| Basic | Any other | What file names show, such as changes to CI or database migrations |

The board lists what it could not check as "Not judged", so you never mistake it for "no problems".

## Configuration

Behavvy works without configuration. To change a default, add a `.behavvy.yml` with only the settings you need to the root of your repository.

Settings under `ignore`, `tests`, `risk`, and `limits` come from the base branch of the pull request, so they take effect once merged, and a pull request cannot change how its own board is made. A pull request that is already open gets them when you merge the base branch into it. `language` and `publish` come from your local copy: restart your agent after changing them.

```yaml
# Language of the board's labels: en (default) or ja.
language: en

# Files to leave out, on top of the lockfiles and generated files Behavvy already skips.
# A line that starts with ! brings files back. The last line that matches a file decides.
ignore:
  - "**/generated/**"
  - "**/vendor/**"
  - "**/dist/**"
  - "examples/**"
  - "!examples/auth/**"

# Files to treat as tests, on top of the usual test names and directories. ! works here too.
tests:
  - "**/e2e/**"
  - "qa/**"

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

Behavvy does not guess from the directory names `generated/`, `vendor/`, `dist/`, and `e2e/`, since some repositories keep production code there. If yours does not, copy those lines from the example above.

Behavvy raises no signals for files in `ignore`, except for suspected secrets and changes to its own settings. The board still lists each changed file it left out, with the rule that decided.

## Roadmap

- More places to publish than GitHub Pages, such as cloud storage like Amazon S3
- A team server for sharing boards within your team, including those from private repositories

## License

[MIT](LICENSE)
