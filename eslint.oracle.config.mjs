import oracles from "@tanstack/eslint-plugin-oracles";
import tsParser from "@typescript-eslint/parser";

export default [
  {
    ignores: ["dist/**", "coverage/**", "node_modules/**", ".oracle-gaps-*/**"],
  },
  {
    files: ["**/*oracle*.ts", "**/*oracle*.tsx", "src/**/*.ts", "src/**/*.tsx"],
    languageOptions: {
      parser: tsParser,
    },
  },
  oracles.configs.recommended,
  oracles.configs.production,
];
