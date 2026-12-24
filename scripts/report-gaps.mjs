// Keeps one GitHub issue open while oracle-gaps fails on main, and closes it when the check passes.
//   node scripts/report-gaps.mjs <job result> <log file>
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TITLE = "oracle-gaps fails on main";
const AUTHOR = "github-actions[bot]";
const PAGE_SIZE = 100;
const LOG_LINES = 50;
// GitHub refuses an issue body over 65,536 characters.
const LOG_CHARS = 20_000;

function client(env, fetch) {
  return async (method, route, body) => {
    const response = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}${route}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "content-type": "application/json",
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`${method} ${route}: ${response.status} ${await response.text()}`);
    }
    return response.json();
  };
}

async function openReports(api) {
  const reports = [];
  for (let page = 1; ; page++) {
    const issues = await api("GET", `/issues?state=open&per_page=${PAGE_SIZE}&page=${page}`);
    reports.push(
      ...issues.filter((i) => i.title === TITLE && i.user?.login === AUTHOR && !i.pull_request),
    );
    if (issues.length < PAGE_SIZE) return reports;
  }
}

async function lastPassingCommit(api) {
  const { workflow_runs: runs } = await api(
    "GET",
    `/actions/workflows/oracle-gaps.yml/runs?branch=main&status=success&per_page=${PAGE_SIZE}`,
  );
  // A pull request from a fork's own main branch also counts as branch "main".
  return runs.find((run) => run.event !== "pull_request")?.head_sha;
}

function excerpt(logPath) {
  if (!existsSync(logPath)) return "The run left no log of the check. See the run.";
  const lines = readFileSync(logPath, "utf8").trimEnd().split(/\r?\n/);
  const gaps = lines.filter((line) => line.startsWith("oracle-gaps: gap "));
  const [heading, shown] =
    gaps.length > 0
      ? [`Gaps (at most ${LOG_LINES} lines shown):`, gaps.slice(0, LOG_LINES)]
      : ["No gap was named. The end of the log:", lines.slice(-LOG_LINES)];
  return `${heading}\n\n~~~~text\n${shown.join("\n").slice(0, LOG_CHARS)}\n~~~~`;
}

function failureText({ repoUrl, runUrl, commit, passing, logPath }) {
  return [
    `The full \`oracle-gaps\` run failed: ${runUrl}`,
    [
      `- Commit: ${commit}`,
      passing
        ? `- Changes since the last passing full run: ${repoUrl}/compare/${passing}...${commit}`
        : "- No earlier full run passed.",
    ].join("\n"),
    excerpt(logPath),
    "This issue closes by itself when a full run on main passes.",
  ].join("\n\n");
}

export async function reportGaps({ result, logPath, env, fetch }) {
  const api = client(env, fetch);
  const commit = env.GITHUB_SHA;
  const repoUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`;
  const runUrl = `${repoUrl}/actions/runs/${env.GITHUB_RUN_ID}`;
  if (result === "failure") {
    const passing = await lastPassingCommit(api);
    const body = failureText({ repoUrl, runUrl, commit, passing, logPath });
    const [report] = await openReports(api);
    if (report) await api("POST", `/issues/${report.number}/comments`, { body });
    else await api("POST", "/issues", { title: TITLE, body });
  } else if (result === "success") {
    for (const { number } of await openReports(api)) {
      await api("POST", `/issues/${number}/comments`, {
        body: `The full \`oracle-gaps\` run passes again on ${commit}: ${runUrl}`,
      });
      await api("PATCH", `/issues/${number}`, { state: "closed" });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [result, logPath] = process.argv.slice(2);
  await reportGaps({ result, logPath, env: process.env, fetch });
}
