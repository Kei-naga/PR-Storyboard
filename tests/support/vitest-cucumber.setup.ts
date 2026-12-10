import {
  getVitestCucumberConfiguration,
  setVitestCucumberConfiguration,
} from "@amiceli/vitest-cucumber";
import { resolveCucumberTagConfig } from "./cucumber-tags.js";

setVitestCucumberConfiguration({
  ...getVitestCucumberConfiguration(),
  ...resolveCucumberTagConfig(process.env.VITEST_CUCUMBER_MODE),
});
