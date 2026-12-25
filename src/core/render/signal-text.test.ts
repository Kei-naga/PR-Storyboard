import { describe, expect, it } from "vitest";
import { buildPr } from "../../../tests/support/builders/index.js";
import {
  analyzePrDeep,
  createRegexCodeParser,
  DEFAULT_STORYBOARD_CONFIG,
} from "../analyze/index.js";
import { DeterministicRiskKindSchema, type FactRiskSignal } from "../schemas/index.js";
import type { BoardLanguage } from "./render-html.js";
import { describeSignal } from "./signal-text.js";

const modified = (path: string, patch: string, additions = 1, deletions = 1) => ({
  path,
  status: "modified" as const,
  additions,
  deletions,
  patch: `@@ -1,9 +1,9 @@\n${patch}\n`,
});

const deleted = (path: string) => ({
  path,
  status: "deleted" as const,
  additions: 0,
  deletions: 3,
});

// Assembled here so that no secret scanner takes this file for a leak.
const awsKey = `AKIA${"A".repeat(16)}`;
const githubToken = `ghp_${"a".repeat(36)}`;
const privateKeyHeader = `-----BEGIN ${"RSA PRIVATE KEY"}-----`;
const literal = `api${"Key"} = "${"a".repeat(20)}"`;

/** Pull requests that together make the analysis raise every signal it has wording for. */
async function raiseEverySignal(): Promise<Array<FactRiskSignal>> {
  const apiBase = "export function gone() {}\nexport function kept(a: string) {}\n";
  const apiHead = "export function kept(a: number) {}\nexport function fresh() {}\n";
  const port = "export interface Port { run(): void }\n";
  const adapter = 'import { Port } from "../a/port";\nexport class Adapter implements Port {}\n';
  const deep = await analyzePrDeep(
    buildPr()
      .withFiles([
        {
          path: "src/api/index.ts",
          previousPath: "src/api/old.ts",
          status: "renamed",
          additions: 2,
          deletions: 2,
        },
        { path: "src/a/port.ts", status: "added", additions: 1, deletions: 0 },
        { path: "src/b/adapter.ts", status: "added", additions: 2, deletions: 0 },
      ])
      .build(),
    {
      parser: createRegexCodeParser(),
      config: {
        ...DEFAULT_STORYBOARD_CONFIG,
        risk: { authPaths: [], publicApiPaths: ["src/api/**"], moduleDependencies: true },
      },
      repoSnapshot: {
        trackedFiles: ["src/api/index.ts", "src/a/port.ts", "src/b/adapter.ts"],
        repoFiles: [
          { path: "src/api/index.ts", content: apiHead },
          { path: "src/a/port.ts", content: port },
          { path: "src/b/adapter.ts", content: adapter },
        ],
        changedFilePairs: [
          {
            path: "src/api/index.ts",
            previousPath: "src/api/old.ts",
            status: "renamed",
            baseContent: apiBase,
            headContent: apiHead,
          },
          { path: "src/a/port.ts", status: "added", headContent: port },
          { path: "src/b/adapter.ts", status: "added", headContent: adapter },
        ],
        baseFiles: [{ path: "src/api/old.ts", content: apiBase }],
      },
    },
  );
  const withTests = await analyzePrDeep(
    buildPr()
      .withFiles([
        modified(
          "package.json",
          ' {\n   "dependencies": {\n-    "zod": "^3.0.0"\n+    "zod": "^4.0.0",\n+    "yaml": "^2.0.0"\n   }\n }',
          2,
        ),
        modified("db/migrations/001.sql", "+SELECT 1;"),
        modified(".env", "+MODE=1"),
        modified(".behavvy.yml", "+language: ja"),
        modified(".github/workflows/ci.yml", "+name: ci"),
        modified("src/auth/login.ts", "+const a = 1;"),
        modified("proto/user.proto", "-  string name = 1;\n+  int32 name = 1;"),
        deleted("src/gone.ts"),
        deleted("src/gone.test.ts"),
        modified("src/aws.ts", `+const k = "${awsKey}";`),
        modified("src/github.ts", `+const k = "${githubToken}";`),
        modified("src/pem.ts", `+${privateKeyHeader}`),
        modified("src/literal.ts", `+const ${literal};`),
        modified("src/skip.test.ts", "-it('a', run);\n+it.skip('a', run);"),
        modified("src/fewer.test.ts", "-expect(a).toBe(1);"),
        modified("src/other.test.ts", "-expect(a).toBe(1);\n+expect(a).toBe(2);"),
        modified("src/quiet.ts", "+// @ts-ignore"),
        { path: "src/__snapshots__/a.snap", status: "modified", additions: 0, deletions: 900 },
      ])
      .build(),
    { parser: createRegexCodeParser() },
  );
  const withoutTests = await analyzePrDeep(
    buildPr()
      .withFiles([
        { path: "src/big.ts", status: "modified", additions: 400, deletions: 0 },
        modified("Dockerfile", "+FROM node"),
        modified("infra/main.tf", "+a = 1"),
      ])
      .build(),
    { parser: createRegexCodeParser() },
  );
  return [deep, withTests, withoutTests].flatMap((facts) => facts.risks);
}

const EXPECTED: Readonly<Record<BoardLanguage, ReadonlyArray<string>>> = {
  en: [
    "Assertions removed in src/fewer.test.ts | Assertions: +0 -1",
    "Authentication or permission path changed: src/auth/login.ts",
    "Behavvy settings changed: .behavvy.yml | They decide which files boards leave out and which risks boards report.",
    "CI or deployment configuration changed (1 file)",
    "CI or deployment configuration changed (2 files)",
    "Checks suppressed in src/quiet.ts | Suppressions: +1 -0",
    "Database migration or schema changed: db/migrations/001.sql",
    "Environment or configuration changed: .env",
    "Expectations changed in src/other.test.ts | Assertions: +1 -1",
    "Large code change (404 lines) without test updates",
    "Major dependency upgrade in package.json | Upgraded: zod",
    "New dependency added in package.json | Added: yaml",
    "New module dependency: src/b -> src/a",
    "Possible AWS access key detected in src/aws.ts | Possible AWS access key detected",
    "Possible GitHub token detected in src/github.ts | Possible GitHub token detected",
    "Possible hardcoded secret literal detected in src/literal.ts | Possible hardcoded secret literal detected",
    "Private key header detected in src/pem.ts | Private key header detected",
    "Public API changed in src/api/index.ts | Renamed from src/api/old.ts; Removed: gone; Changed: kept; Added: fresh",
    "Schema definition changed: proto/user.proto",
    'Single-implementation abstraction "Port" in src/a/port.ts | New interface "Port" has only 1 implementation (src/b/adapter.ts:Adapter).',
    "Snapshots updated in bulk (900 lines removed)",
    "Test disabled in src/skip.test.ts | Disabling markers: +1 -0",
    "Test file deleted: src/gone.test.ts | Implementation also deleted: src/gone.ts",
  ],
  ja: [
    "AWS アクセスキーの疑い: src/aws.ts | AWS アクセスキーの疑い",
    "Behavvy の設定を変更: .behavvy.yml | ボードから外すファイルと、ボードに出すリスクが、この設定で決まります。",
    "CI またはデプロイの設定を変更（1 ファイル）",
    "CI またはデプロイの設定を変更（2 ファイル）",
    "DB マイグレーションまたはスキーマを変更: db/migrations/001.sql",
    "GitHub トークンの疑い: src/github.ts | GitHub トークンの疑い",
    "アサーションを削除: src/fewer.test.ts | アサーション: +0 -1",
    "スキーマ定義を変更: proto/user.proto",
    "スナップショットを一括更新（900 行を削除）",
    "チェックを抑制: src/quiet.ts | 抑制の指定: +1 -0",
    "テストの更新がない大きなコード変更（404 行）",
    "テストを無効化: src/skip.test.ts | 無効化の指定: +1 -0",
    "テストファイルを削除: src/gone.test.ts | 実装も削除: src/gone.ts",
    "モジュール間の依存を追加: src/b -> src/a",
    "依存パッケージをメジャー更新: package.json | 更新: zod",
    "依存パッケージを追加: package.json | 追加: yaml",
    "公開 API を変更: src/api/index.ts | 改名元: src/api/old.ts; 削除: gone; 変更: kept; 追加: fresh",
    "実装が 1 つしかない抽象「Port」を追加: src/a/port.ts | 新しい抽象「Port」の実装は 1 つだけ（src/b/adapter.ts:Adapter）",
    "期待値を変更: src/other.test.ts | アサーション: +1 -1",
    "環境変数または設定を変更: .env",
    "直書きされたシークレットの疑い: src/literal.ts | 直書きされたシークレットの疑い",
    "秘密鍵のヘッダを検出: src/pem.ts | 秘密鍵のヘッダを検出",
    "認証または権限に関わるファイルを変更: src/auth/login.ts",
  ],
};

describe("describeSignal", () => {
  it.each(["en", "ja"] as const)(
    "words every signal the analysis raises in %s",
    async (language) => {
      const signals = await raiseEverySignal();
      expect([...new Set(signals.map((signal) => signal.kind))].sort()).toEqual(
        [...DeterministicRiskKindSchema.options].sort(),
      );
      expect(
        signals
          .map((signal) => describeSignal(signal, language))
          .map(({ title, detail }) => (detail === undefined ? title : `${title} | ${detail}`))
          .sort(),
      ).toEqual([...EXPECTED[language]].sort());
    },
  );

  it("names only the changes a public API signal has", () => {
    const signal: FactRiskSignal = {
      kind: "public-api",
      severity: "high",
      path: "src/index.ts",
      removed: [],
      changed: [],
      added: ["a", "b"],
      evidence: [{ path: "src/index.ts" }],
      hardToReverse: true,
    };
    expect(describeSignal(signal, "en").detail).toBe("Added: a, b");
    expect(describeSignal(signal, "ja").detail).toBe("追加: a, b");
  });

  it("has no detail for a test deleted without its implementation", () => {
    const signal: FactRiskSignal = {
      kind: "test-deletion",
      severity: "high",
      path: "test/a.ts",
      deletedImplementations: [],
      evidence: [{ path: "test/a.ts" }],
      hardToReverse: false,
    };
    expect(describeSignal(signal, "en")).toEqual({ title: "Test file deleted: test/a.ts" });
    expect(describeSignal(signal, "ja")).toEqual({ title: "テストファイルを削除: test/a.ts" });
  });
});
