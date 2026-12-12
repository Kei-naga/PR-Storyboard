import { describe, expect, it } from "vitest";
import type { BehaviorFlow, DependencyGraph } from "../schemas/index.js";
import { renderBehaviorFlowSvg, renderDependencyGraphSvg } from "./render-flow-svg.js";

describe("renderBehaviorFlowSvg", () => {
  it("renders a deterministic layered SVG for flow and state kinds with status classes and evidence count", () => {
    const flow: BehaviorFlow = {
      kind: "state",
      title: "Session lifecycle transition",
      nodes: [
        { id: "anon", label: "Unauthenticated", status: "unchanged" },
        {
          id: "cookie",
          label: "HttpOnly Cookie Issued",
          detail: "Sets SameSite=Lax cookie header",
          status: "added",
          evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 25 }],
        },
        { id: "local", label: "localStorage Token", status: "removed" },
      ],
      edges: [
        { from: "anon", to: "cookie", label: "POST /login", status: "added" },
        { from: "anon", to: "local", label: "legacy login", status: "removed" },
      ],
    };

    const first = renderBehaviorFlowSvg(flow);
    const second = renderBehaviorFlowSvg(flow);

    expect(first).toBe(second);
    expect(first).toContain("<svg");
    expect(first).toContain('data-node-id="cookie"');
    expect(first).toContain('data-status="added"');
    expect(first).toContain('data-from="anon"');
    expect(first).toContain('data-to="cookie"');
    expect(first).toContain("1 ref");
    expect(first).toContain("POST /login");
  });

  it("renders a sequence SVG with lifelines, directional arrows, and self-call loops", () => {
    const sequence: BehaviorFlow = {
      kind: "sequence",
      title: "MCP board generation sequence",
      nodes: [
        { id: "client", label: "AI Client", status: "unchanged" },
        { id: "mcp", label: "MCP Server", status: "changed" },
      ],
      edges: [
        { from: "client", to: "mcp", label: "get_pr_facts", status: "unchanged" },
        { from: "mcp", to: "mcp", label: "validateNarrative", status: "changed" },
        { from: "mcp", to: "client", label: "board.html path", status: "added" },
      ],
    };

    const svg = renderBehaviorFlowSvg(sequence);
    expect(svg).toContain('class="seq-lifeline"');
    expect(svg).toContain("get_pr_facts");
    expect(svg).toContain("validateNarrative");
    expect(svg).toContain("board.html path");
  });

  it("handles cyclic graphs, self-loops, and dangling edge endpoints without throwing", () => {
    const cyclic: BehaviorFlow = {
      kind: "flow",
      title: "Retry cycle",
      nodes: [
        { id: "a", label: "Draft", status: "unchanged" },
        { id: "b", label: "Validate", status: "changed" },
      ],
      edges: [
        { from: "a", to: "b", label: "submit" },
        { from: "b", to: "a", label: "retry on issues", status: "changed" },
        { from: "b", to: "b", label: "self-check" },
        { from: "b", to: "nonexistent", label: "ignored" },
      ],
    };

    const svg = renderBehaviorFlowSvg(cyclic);
    expect(svg).toContain('data-from="b" data-to="a"');
    expect(svg).toContain('data-from="b" data-to="b"');
    expect(svg).not.toContain("nonexistent");
  });

  it("strictly escapes untrusted HTML/SVG payloads in titles, labels, and edge labels", () => {
    const hostile: BehaviorFlow = {
      kind: "flow",
      title: 'Flow </svg><script>alert("x")</script>',
      nodes: [
        { id: "n1", label: '<img src=x onerror="evil()">', status: "added" },
        { id: "n2", label: "Safe & <clean>", status: "changed" },
      ],
      edges: [{ from: "n1", to: "n2", label: '<script>alert("edge")</script>' }],
    };

    const svg = renderBehaviorFlowSvg(hostile, {
      ariaLabel: hostile.title,
      statusLabels: { unchanged: "U", added: "A", changed: "C", removed: "R" },
    });

    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("<img ");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("&lt;img src=x");
    expect(svg).toContain("Safe &amp; &lt;clean&gt;");
  });
});

describe("renderDependencyGraphSvg", () => {
  it("renders changed and unchanged modules with clickable directory filter hooks", () => {
    const graph: DependencyGraph = {
      modules: [
        { id: "src/mcp", changed: true },
        { id: "src/core/render", changed: true },
        { id: "src/core/schemas", changed: false },
      ],
      edges: [
        { from: "src/mcp", to: "src/core/render" },
        { from: "src/core/render", to: "src/core/schemas" },
      ],
    };

    const svg = renderDependencyGraphSvg(graph);
    expect(svg).toContain('class="dep-node dep-node-changed"');
    expect(svg).toContain('class="dep-node dep-node-unchanged"');
    expect(svg).toContain('data-filter-dir="src/core/render"');
    expect(svg).toContain('class="dep-edge-path"');
  });

  it("returns empty string for an empty dependency graph", () => {
    expect(renderDependencyGraphSvg({ modules: [], edges: [] })).toBe("");
  });
});
