import { describe, expect, it } from "vitest";
import { buildPr } from "./pr-builder.js";

describe("PrBuilder", () => {
  it("builds a valid default PrData document", () => {
    const pr = buildPr().build();
    expect(pr.schemaVersion).toBe(3);
    expect(pr.repo).toBe("example/app");
    expect(pr.files).toHaveLength(1);
  });

  it("supports fluent overrides for repo, number, shas, and files", () => {
    const pr = buildPr()
      .withRepo("acme/service")
      .withNumber(99)
      .withTitle("Lockfile only")
      .withShas("1111111", "2222222")
      .withFiles([{ path: "package-lock.json", status: "modified", additions: 50, deletions: 20 }])
      .build();

    expect(pr.repo).toBe("acme/service");
    expect(pr.pullRequest.number).toBe(99);
    expect(pr.pullRequest.url).toBe("https://github.com/acme/service/pull/99");
    expect(pr.headSha).toBe("2222222");
    expect(pr.files).toEqual([
      { path: "package-lock.json", status: "modified", additions: 50, deletions: 20 },
    ]);
  });

  it("returns an immutable snapshot so later builder mutations do not affect earlier builds", () => {
    const builder = buildPr();
    const first = builder.build();
    builder.addFile({ path: "src/extra.ts", status: "added", additions: 3, deletions: 0 });
    const second = builder.build();

    expect(first.files).toHaveLength(1);
    expect(second.files).toHaveLength(2);
    expect(first.commits).not.toBe(second.commits);
    expect(first.files).not.toBe(second.files);
  });
});
