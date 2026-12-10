import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          environment: "node",
          include: ["src/**/*.test.ts", "tests/support/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "acceptance",
          environment: "node",
          include: ["tests/acceptance/**/*.steps.ts"],
          setupFiles: ["tests/support/vitest-cucumber.setup.ts"],
        },
      },
      {
        test: {
          name: "e2e",
          environment: "node",
          include: ["tests/e2e/**/*.steps.ts"],
          setupFiles: ["tests/support/vitest-cucumber.setup.ts"],
        },
      },
    ],
  },
});
