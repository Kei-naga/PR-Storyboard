import { FixedClock, FixedIdGenerator, InMemoryScmClient } from "./fakes/index.js";

export interface TestWorldOptions {
  initialTime?: Date | string;
  idPrefix?: string;
}

export interface TestWorld {
  clock: FixedClock;
  idGenerator: FixedIdGenerator;
  scm: InMemoryScmClient;
}

export function createTestWorld(options: TestWorldOptions = {}): TestWorld {
  return {
    clock: new FixedClock(options.initialTime),
    idGenerator: new FixedIdGenerator(options.idPrefix),
    scm: new InMemoryScmClient(),
  };
}
