import { FixedClock, FixedIdGenerator } from "./fakes/index.js";

export interface TestWorldOptions {
  now?: Date | string;
  idPrefix?: string;
}

export interface TestWorld {
  clock: FixedClock;
  idGenerator: FixedIdGenerator;
}

export function createTestWorld(options: TestWorldOptions = {}): TestWorld {
  return {
    clock: new FixedClock(options.now),
    idGenerator: new FixedIdGenerator(options.idPrefix),
  };
}
