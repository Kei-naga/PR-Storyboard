import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vitest";
import { createTestWorld, type TestWorld } from "../../support/world.js";

const feature = await loadFeature("features/harness/deterministic-execution.feature");

describeFeature(feature, ({ Rule }) => {
  Rule(
    "Each scenario starts with a deterministic clock and identifier sequence",
    ({ RuleScenario }) => {
      RuleScenario(
        "Time and identifiers are reproducible within a scenario",
        ({ Given, When, Then, And }) => {
          let world: TestWorld;
          let generatedIds: string[] = [];

          Given('a fresh test environment fixed at "2026-06-01T09:00:00.000Z"', () => {
            world = createTestWorld({ now: "2026-06-01T09:00:00.000Z" });
            generatedIds = [];
          });

          When("two identifiers are generated and one minute elapses", () => {
            generatedIds = [world.idGenerator.next(), world.idGenerator.next()];
            world.clock.advanceMs(60_000);
          });

          Then('the generated identifiers are "id-1" and "id-2"', () => {
            expect(generatedIds).toEqual(["id-1", "id-2"]);
          });

          And('the current timestamp is "2026-06-01T09:01:00.000Z"', () => {
            expect(world.clock.now().toISOString()).toBe("2026-06-01T09:01:00.000Z");
          });
        },
      );

      RuleScenario("State does not leak between scenarios", ({ Given, When, Then }) => {
        let world: TestWorld;
        let generatedId = "";

        Given('a fresh test environment fixed at "2026-06-01T09:00:00.000Z"', () => {
          world = createTestWorld({ now: "2026-06-01T09:00:00.000Z" });
        });

        When("one identifier is generated", () => {
          generatedId = world.idGenerator.next();
        });

        Then('the generated identifier is "id-1"', () => {
          expect(generatedId).toBe("id-1");
        });
      });
    },
  );
});
