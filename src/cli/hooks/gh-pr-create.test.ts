import { describe, expect, it } from "vitest";
import { runsGhPrCreate } from "./gh-pr-create.js";

const HEREDOC_BODY = "$(cat <<'EOF'\nDon't stop.\n\ngh pr create\nEOF\n)";

describe("runsGhPrCreate", () => {
  it.each([
    'gh pr create --title "Publish boards" --body x',
    'gh pr create --title "Fix gh-pages links"',
    "gh pr create",
    "git push -u origin feat/x && gh pr create --fill",
    "git push; gh pr create --fill",
    "git push\ngh pr create --fill",
    "git push\r\ngh pr create --fill",
    "gh pr create --fill | tail -1",
    "gh.exe pr create --fill",
    "gh pr \\\n  create --fill",
    "gh pr \\\r\n  create --fill",
    "(cd app && gh pr create --fill)",
    "if git push; then gh pr create --fill; fi",
    "GH_TOKEN=x gh pr create --fill",
    'GH_TOKEN="$(gh auth token)" gh pr create --fill',
    "GH_TOKEN=$(gh auth token) gh pr create --fill",
    "url=$(gh pr create --fill)",
    'url="$(gh pr create --title "Two words")"',
    "$url = gh pr create --fill",
    `gh pr create --title x --body "${HEREDOC_BODY}"`,
    "cat > body.md <<'EOF'\nDon't stop.\nEOF\ngh pr create --body-file body.md",
    "cat <<EOF | gh pr create --body-file -\ntext\nEOF",
    "$body = @'\nDon't stop.\n'@\ngh pr create --body $body",
    "# Don't wait for CI\ngh pr create --title 'x'",
    'echo "a << b"\ngh pr create --fill',
  ])("is true for %j", (commandLine) => {
    expect(runsGhPrCreate(commandLine)).toBe(true);
  });

  it.each([
    "",
    "git push -u origin feat/x",
    "gh pr view",
    "gh pr edit --body x",
    "gh pr create-draft",
    "echo gh-pr-create",
    "echo gh pr create",
    'gh issue create --body "run gh pr create later"',
    "gh issue create --body 'first\ngh pr create\nlast'",
    'gh issue create --body "first\ngh pr create; \\"quoted\\"\nlast"',
    `gh issue create --title x --body "${HEREDOC_BODY}"`,
    "cat > notes.md <<-EOF\n\tgh pr create\n\tEOF",
    "$body = @'\nIt's this:\ngh pr create\n'@\ngh issue create --body $body",
    'git commit -m "Ask after (gh pr create)"',
    "git push # then; gh pr create",
    'gh issue create --body "\\$(gh pr create)"',
  ])("is false for %j", (commandLine) => {
    expect(runsGhPrCreate(commandLine)).toBe(false);
  });
});
