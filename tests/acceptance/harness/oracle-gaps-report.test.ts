import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = pathToFileURL(path.join(process.cwd(), "scripts", "report-gaps.mjs")).href;
const TITLE = "oracle-gaps fails on main";
const BOT = "github-actions[bot]";

type Issue = {
  number: number;
  title: string;
  state: string;
  body: string;
  user: { login: string };
  pull_request?: object;
};

let issues: Issue[];
let comments: { issue: number; body: string }[];
let runs: { event: string; head_sha: string }[];
let broken: boolean;
let dir: string;

function open(number: number, overrides: Partial<Issue> = {}): Issue {
  return { number, title: TITLE, state: "open", body: "", user: { login: BOT }, ...overrides };
}

// Stands in for the GitHub endpoints the script uses.
function answer(method: string, url: URL, body: Record<string, string>): unknown {
  const route = url.pathname.replace("/repos/o/r", "");
  if (method === "GET" && route === "/issues") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const size = Number(url.searchParams.get("per_page") ?? 30);
    return issues.filter((i) => i.state === "open").slice((page - 1) * size, page * size);
  }
  if (
    method === "GET" &&
    route === "/actions/workflows/oracle-gaps.yml/runs" &&
    url.searchParams.get("branch") === "main" &&
    url.searchParams.get("status") === "success"
  ) {
    return { workflow_runs: runs };
  }
  if (method === "POST" && route === "/issues") {
    const issue = { ...open(issues.length + 1), ...body };
    issues.push(issue);
    return issue;
  }
  const [, id, comment] = route.match(/^\/issues\/(\d+)(\/comments)?$/) ?? [];
  const issue = issues.find((i) => i.number === Number(id));
  if (issue && method === "POST" && comment) {
    comments.push({ issue: issue.number, body: body.body ?? "" });
    return {};
  }
  if (issue && method === "PATCH" && !comment) return Object.assign(issue, body);
  return undefined;
}

async function fakeFetch(url: string, init: { method: string; body?: string }): Promise<Response> {
  const result = broken
    ? undefined
    : answer(init.method, new URL(url), init.body === undefined ? {} : JSON.parse(init.body));
  return result === undefined
    ? new Response("broken", { status: 500 })
    : new Response(JSON.stringify(result));
}

beforeEach(() => {
  issues = [];
  comments = [];
  runs = [];
  broken = false;
  dir = mkdtempSync(path.join(os.tmpdir(), "behavvy-report-gaps-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function report(result: string, log?: string): Promise<void> {
  const logPath = path.join(dir, "gaps.log");
  if (log !== undefined) writeFileSync(logPath, log);
  const { reportGaps } = await import(SCRIPT);
  await reportGaps({
    result,
    logPath,
    fetch: fakeFetch,
    env: {
      GITHUB_API_URL: "https://api.github.test",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "77",
      GITHUB_SHA: "bad1234",
      GITHUB_TOKEN: "fake",
    },
  });
}

const openIssues = () => issues.filter((i) => i.state === "open").map((i) => i.number);

describe("the report of a full oracle-gaps run on main", () => {
  it("opens an issue with the run, the commits, and the gaps when the run fails", async () => {
    runs = [
      { event: "pull_request", head_sha: "fork999" },
      { event: "schedule", head_sha: "good123" },
    ];
    await report(
      "failure",
      "oracle-gaps: progress judged 25\noracle-gaps: gap src/a.ts:M1 survived\nnoise\n",
    );
    expect(issues).toHaveLength(1);
    const { title, body } = issues[0] as Issue;
    expect(title).toBe(TITLE);
    expect(body).toContain("https://github.com/o/r/actions/runs/77");
    expect(body).toContain("https://github.com/o/r/compare/good123...bad1234");
    expect(body).toContain("oracle-gaps: gap src/a.ts:M1 survived");
    expect(body).not.toContain("noise");
    expect(body).not.toContain("fork999");
  });

  it("shows the end of the log when the run failed without naming a gap", async () => {
    await report("failure", Array.from({ length: 200 }, (_, i) => `line ${i};`).join("\n"));
    expect(issues[0]?.body).toContain("line 199;");
    expect(issues[0]?.body).not.toContain("line 0;");
  });

  it("still opens an issue when the run left no log and never succeeded before", async () => {
    await report("failure");
    expect(issues[0]?.body).toContain("bad1234");
  });

  it("keeps the issue within GitHub's size limit however many gaps there are", async () => {
    await report("failure", `oracle-gaps: gap ${"x".repeat(4000)}\n`.repeat(1000));
    expect(issues[0]?.body.length).toBeLessThan(65_536);
    expect(issues[0]?.body).toContain("https://github.com/o/r/actions/runs/77");
  });

  it("comments on the open issue instead of opening another", async () => {
    // More than one page of other issues sits in front of it.
    issues = Array.from({ length: 120 }, (_, i) => open(i + 1, { title: `other ${i}` }));
    issues.push(open(121));
    await report("failure", "oracle-gaps: gap src/a.ts:M2\n");
    expect(issues).toHaveLength(121);
    expect(comments).toEqual([{ issue: 121, body: expect.stringContaining("src/a.ts:M2") }]);
  });

  it("closes the open issue with a comment when a later run succeeds", async () => {
    issues = [open(1), open(2, { title: "other" })];
    await report("success");
    expect(openIssues()).toEqual([2]);
    expect(comments).toEqual([
      { issue: 1, body: expect.stringContaining("https://github.com/o/r/actions/runs/77") },
    ]);
  });

  it("does nothing when a run succeeds and no issue is open", async () => {
    await report("success");
    expect({ issues, comments }).toEqual({ issues: [], comments: [] });
  });

  it.each(["success", "failure"])(
    "never touches a person's issue or a pull request on %s",
    async (result) => {
      issues = [open(1, { user: { login: "someone" } }), open(2, { pull_request: {} })];
      await report(result);
      expect(openIssues().slice(0, 2)).toEqual([1, 2]);
      expect(comments).toEqual([]);
    },
  );

  it.each(["cancelled", "skipped"])("reports nothing when the run was %s", async (result) => {
    issues = [open(1)];
    await report(result);
    expect(openIssues()).toEqual([1]);
    expect(comments).toEqual([]);
  });

  it("fails when GitHub refuses, so the run itself shows the problem", async () => {
    broken = true;
    await expect(report("failure")).rejects.toThrow("500");
  });
});
