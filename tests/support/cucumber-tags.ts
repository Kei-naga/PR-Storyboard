export interface CucumberTagConfig {
  includeTags: string[];
  excludeTags: string[];
}

export function resolveCucumberTagConfig(mode: string | undefined): CucumberTagConfig {
  switch (mode) {
    case "wip":
      return {
        includeTags: ["wip"],
        excludeTags: ["e2e", "ignore"],
      };
    case "e2e":
      return {
        includeTags: ["e2e"],
        excludeTags: ["wip", "ignore"],
      };
    default:
      return {
        includeTags: [],
        excludeTags: ["wip", "e2e", "ignore"],
      };
  }
}
