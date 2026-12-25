import { describe, expect, it } from "vitest";
import type { RiskDraft } from "./constraint-signals.js";
import { orderRisks } from "./risk-order.js";

const common = { severity: "medium" as const, evidence: [] };
const schema = (path: string): RiskDraft => ({ ...common, kind: "schema-definition", path });
const config = (subject: "environment" | "behavvy-settings"): RiskDraft => ({
  ...common,
  kind: "config-env",
  path: ".env",
  subject,
});
const dependency = (from: string, to: string): RiskDraft => ({
  ...common,
  kind: "module-dependency-new",
  from,
  to,
});
const abstraction = (name: string): RiskDraft => ({
  ...common,
  kind: "over-engineering",
  path: "src/a.ts",
  name,
  abstraction: "interface",
  implementation: { path: "src/b.ts", name: "B" },
});

describe("orderRisks", () => {
  it("orders by kind, then target, in code units", () => {
    expect(orderRisks([schema("a"), schema("Z"), config("environment"), schema("é")])).toEqual([
      config("environment"),
      schema("Z"),
      schema("a"),
      schema("é"),
    ]);
  });

  it("keeps signals of one kind that are about different things", () => {
    const risks = [
      config("behavvy-settings"),
      config("environment"),
      dependency("a", "b"),
      dependency("a", "c"),
      dependency("b", "a"),
      abstraction("A"),
      abstraction("B"),
    ];
    expect(orderRisks(risks)).toEqual(risks);
  });

  it("keeps the last of the signals that are about the same thing", () => {
    const later: RiskDraft = { ...schema("a"), severity: "high" };
    expect(orderRisks([schema("a"), later])).toEqual([later]);
    const lines = (removedLines: number): RiskDraft => ({
      ...common,
      kind: "snapshot-bulk-update",
      removedLines,
    });
    expect(orderRisks([lines(20), lines(30)])).toEqual([lines(30)]);
  });
});
