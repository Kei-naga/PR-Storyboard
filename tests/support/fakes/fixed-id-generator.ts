import type { IdGenerator } from "../../../src/core/ports/id-generator.js";

export class FixedIdGenerator implements IdGenerator {
  private sequence = 0;

  constructor(private readonly prefix = "id") {}

  next(): string {
    this.sequence += 1;
    return `${this.prefix}-${this.sequence}`;
  }
}
