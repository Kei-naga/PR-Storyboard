// Setup file for scripts/oracle-laws.mjs: records each oracle's law instead of running its histories.
import { appendFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

vi.mock("@tanstack/oracles", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    oracleProperty: ({ id, law }) => {
      const file = expect.getState().testPath ?? "<oracle file>";
      appendFileSync(process.env.ORACLE_LAWS_OUT, `${JSON.stringify({ id, file, law })}\n`);
      // A file that registers no test fails as "no test suite found", which would hide its laws.
      it(id, () => {});
    },
  };
});
