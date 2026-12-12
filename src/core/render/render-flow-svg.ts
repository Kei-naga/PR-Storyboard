import type {
  BehaviorFlow,
  BehaviorFlowChangeStatus,
  BehaviorFlowNode,
  DependencyGraph,
} from "../schemas/index.js";
import { escapeHtml } from "./sanitize.js";

export interface BehaviorFlowSvgLabels {
  ariaLabel: string;
  statusLabels: Record<BehaviorFlowChangeStatus, string>;
}

export interface DependencyGraphSvgLabels {
  ariaLabel: string;
}

const DEFAULT_FLOW_SVG_LABELS: BehaviorFlowSvgLabels = {
  ariaLabel: "Behavior flow diagram",
  statusLabels: {
    unchanged: "Unchanged",
    added: "Added",
    changed: "Changed",
    removed: "Removed",
  },
};

const DEFAULT_DEP_SVG_LABELS: DependencyGraphSvgLabels = {
  ariaLabel: "Module dependency graph",
};

function estimateCharUnits(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  // Wide CJK/fullwidth glyphs take roughly twice the horizontal width of ASCII glyphs.
  return code > 0x2e7f ? 1.85 : 1;
}

function wrapLabel(text: string, maxUnitsPerLine: number, maxLines: number): Array<string> {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) {
    return [""];
  }

  const chars = [...normalized];
  const totalUnits = chars.reduce((sum, ch) => sum + estimateCharUnits(ch), 0);
  if (totalUnits <= maxUnitsPerLine || maxLines === 1) {
    if (totalUnits <= maxUnitsPerLine) {
      return [normalized];
    }
    let out = "";
    let units = 0;
    for (const ch of chars) {
      const nextUnits = estimateCharUnits(ch);
      if (units + nextUnits > maxUnitsPerLine - 1.5 && out.length > 0) {
        return [`${out.trimEnd()}…`];
      }
      out += ch;
      units += nextUnits;
    }
    return [out.trimEnd()];
  }

  // For labels that fit comfortably in 2 lines, target a balanced split so a single
  // trailing character is never stranded on line 2.
  const lineBudget =
    maxLines === 2 && totalUnits <= maxUnitsPerLine * 1.9
      ? Math.max(Math.ceil(totalUnits / 2) + 1.5, Math.min(maxUnitsPerLine, totalUnits * 0.6))
      : maxUnitsPerLine;

  const lines: Array<string> = [];
  let current = "";
  let currentUnits = 0;

  for (const ch of chars) {
    const units = estimateCharUnits(ch);
    if (currentUnits + units > lineBudget && current.length > 0) {
      const lastSpace = current.lastIndexOf(" ");
      if (lastSpace > Math.floor(current.length * 0.4)) {
        const head = current.slice(0, lastSpace).trimEnd();
        const tail = current.slice(lastSpace + 1);
        lines.push(head);
        current = tail + ch;
        currentUnits = [...current].reduce((sum, c) => sum + estimateCharUnits(c), 0);
      } else {
        lines.push(current.trimEnd());
        current = ch === " " ? "" : ch;
        currentUnits = current.length === 0 ? 0 : units;
      }
      if (lines.length === maxLines) {
        const lastIdx = maxLines - 1;
        const lastLine = lines[lastIdx] ?? "";
        lines[lastIdx] = `${lastLine.slice(0, Math.max(1, lastLine.length - 1))}…`;
        return lines;
      }
    } else {
      current += ch;
      currentUnits += units;
    }
  }

  if (current.length > 0) {
    lines.push(current.trimEnd());
  }

  return lines.slice(0, maxLines);
}

function assignTopologicalLayers(
  nodeIds: ReadonlyArray<string>,
  edges: ReadonlyArray<{ from: string; to: string }>,
): Map<string, number> {
  const idSet = new Set(nodeIds);
  const outgoing = new Map<string, Array<string>>();
  const inDegree = new Map<string, number>();

  for (const id of nodeIds) {
    outgoing.set(id, []);
    inDegree.set(id, 0);
  }

  for (const edge of edges) {
    if (!idSet.has(edge.from) || !idSet.has(edge.to) || edge.from === edge.to) {
      continue;
    }
    outgoing.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const layers = new Map<string, number>();
  const maxLayer = Math.max(0, nodeIds.length - 1);
  const remainingIn = new Map(inDegree);
  const queue: Array<string> = [];

  let queueHead = 0;

  for (const id of nodeIds) {
    if ((remainingIn.get(id) ?? 0) === 0) {
      layers.set(id, 0);
      queue.push(id);
    }
  }

  while (queueHead < queue.length) {
    const current = queue[queueHead] as string;
    queueHead += 1;
    const currentLayer = layers.get(current) ?? 0;
    for (const next of outgoing.get(current) ?? []) {
      const candidateLayer = Math.min(maxLayer, currentLayer + 1);
      const existingLayer = layers.get(next);
      if (existingLayer === undefined || candidateLayer > existingLayer) {
        layers.set(next, candidateLayer);
      }
      const nextRemaining = (remainingIn.get(next) ?? 1) - 1;
      remainingIn.set(next, nextRemaining);
      if (nextRemaining === 0) {
        queue.push(next);
      }
    }
  }

  // Break any remaining cycles deterministically in node declaration order.
  for (const id of nodeIds) {
    if (layers.has(id)) continue;
    layers.set(id, 0);
    const cycleQueue: Array<string> = [id];
    let cycleHead = 0;
    const visited = new Set<string>([id]);
    while (cycleHead < cycleQueue.length) {
      const current = cycleQueue[cycleHead] as string;
      cycleHead += 1;
      const currentLayer = layers.get(current) ?? 0;
      for (const next of outgoing.get(current) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        if (!layers.has(next)) {
          layers.set(next, Math.min(maxLayer, currentLayer + 1));
          cycleQueue.push(next);
        }
      }
    }
  }

  return layers;
}

function renderMarkerDefs(prefix: string): string {
  const statuses: ReadonlyArray<BehaviorFlowChangeStatus> = [
    "unchanged",
    "added",
    "changed",
    "removed",
  ];
  const markers = statuses
    .map(
      (status) =>
        `<marker id="${prefix}-arrow-${status}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" class="flow-arrow flow-arrow-${status}"/></marker>`,
    )
    .join("");
  return `<defs>${markers}</defs>`;
}

function renderSequenceSvg(flow: BehaviorFlow, labels: BehaviorFlowSvgLabels): string {
  const partW = 168;
  const partH = 56;
  const partGap = 36;
  const padX = 28;
  const padY = 24;
  const rowHeight = 56;

  const nodes = flow.nodes;
  const nodeIndex = new Map<string, number>();
  nodes.forEach((node, idx) => {
    nodeIndex.set(node.id, idx);
  });

  const validEdges = flow.edges.filter(
    (edge) => nodeIndex.has(edge.from) && nodeIndex.has(edge.to),
  );

  const svgW = Math.max(
    420,
    padX * 2 + nodes.length * partW + Math.max(0, nodes.length - 1) * partGap,
  );
  const lifelineTop = padY + partH;
  const lifelineBottom = lifelineTop + 28 + Math.max(1, validEdges.length) * rowHeight + 16;
  const svgH = lifelineBottom + padY;

  const centerX = (idx: number) => padX + idx * (partW + partGap) + partW / 2;

  const lifelinesSvg = nodes
    .map((node, idx) => {
      const cx = centerX(idx);
      return `<line x1="${cx}" y1="${lifelineTop}" x2="${cx}" y2="${lifelineBottom}" class="seq-lifeline" data-node-id="${escapeHtml(node.id)}"/>`;
    })
    .join("");

  const participantsSvg = nodes
    .map((node, idx) => {
      const x = padX + idx * (partW + partGap);
      const y = padY;
      const lines = wrapLabel(node.label, 18, 2);
      const textStartY = lines.length === 1 ? y + 34 : y + 26;
      const tspans = lines
        .map(
          (line, lineIdx) =>
            `<tspan x="${x + partW / 2}" dy="${lineIdx === 0 ? 0 : 15}">${escapeHtml(line)}</tspan>`,
        )
        .join("");
      const statusText = labels.statusLabels[node.status];
      const badgeEl =
        node.status === "unchanged"
          ? ""
          : `<text x="${x + partW / 2}" y="${y + 13}" text-anchor="middle" class="flow-node-status flow-status-${node.status}">${escapeHtml(statusText)}</text>`;
      return `<g class="flow-node" data-node-id="${escapeHtml(node.id)}" data-status="${node.status}" tabindex="0" role="button" aria-label="${escapeHtml(`${node.label} (${statusText})`)}">
        <rect x="${x}" y="${y}" width="${partW}" height="${partH}" rx="10" class="flow-node-rect flow-status-${node.status}"/>
        ${badgeEl}
        <text x="${x + partW / 2}" y="${textStartY}" text-anchor="middle" class="flow-node-label">${tspans}</text>
      </g>`;
    })
    .join("");

  const messagesSvg = validEdges
    .map((edge, idx) => {
      const fromIdx = nodeIndex.get(edge.from) as number;
      const toIdx = nodeIndex.get(edge.to) as number;
      const status: BehaviorFlowChangeStatus = edge.status ?? "unchanged";
      const y = lifelineTop + 34 + idx * rowHeight;
      const x1 = centerX(fromIdx);
      const x2 = centerX(toIdx);

      let pathD: string;
      let labelX: number;
      let labelY: number;

      if (fromIdx === toIdx) {
        const loopW = 46;
        const loopH = 26;
        pathD = `M ${x1} ${y - 6} C ${x1 + loopW} ${y - 6}, ${x1 + loopW} ${y + loopH}, ${x1 + 4} ${y + loopH}`;
        labelX = x1 + loopW + 6;
        labelY = y + 10;
      } else {
        const dir = x2 > x1 ? 1 : -1;
        pathD = `M ${x1} ${y} L ${x2 - dir * 6} ${y}`;
        labelX = (x1 + x2) / 2;
        labelY = y - 8;
      }

      const labelLines = edge.label !== undefined ? wrapLabel(edge.label, 24, 1) : [];
      const labelText = labelLines[0];
      const labelSvg =
        labelText !== undefined && labelText.length > 0
          ? `<text x="${labelX}" y="${labelY}" text-anchor="${fromIdx === toIdx ? "start" : "middle"}" class="flow-edge-label">${escapeHtml(labelText)}</text>`
          : "";

      return `<g class="flow-edge" data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}" data-status="${status}">
        <path d="${pathD}" class="flow-edge-path flow-edge-${status}" marker-end="url(#bf-arrow-${status})"/>
        ${labelSvg}
      </g>`;
    })
    .join("");

  return `<svg class="board-svg behavior-flow-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="${escapeHtml(labels.ariaLabel)}">
    ${renderMarkerDefs("bf")}
    ${lifelinesSvg}
    ${messagesSvg}
    ${participantsSvg}
  </svg>`;
}

function renderLayeredFlowSvg(flow: BehaviorFlow, labels: BehaviorFlowSvgLabels): string {
  const nodeW = 224;
  const nodeH = 78;
  const hasEdgeLabels = flow.edges.some((edge) => edge.label !== undefined);
  const colGap = hasEdgeLabels ? 140 : 76;
  const rowGap = 28;
  const nodeIds = flow.nodes.map((n) => n.id);
  const nodeMap = new Map<string, BehaviorFlowNode>(flow.nodes.map((n) => [n.id, n]));
  const validEdges = flow.edges.filter((edge) => nodeMap.has(edge.from) && nodeMap.has(edge.to));
  const hasSelfLoop = validEdges.some((edge) => edge.from === edge.to);
  const padX = 28;
  const padY = hasSelfLoop ? 44 : 30;
  const layers = assignTopologicalLayers(nodeIds, validEdges);

  const columns = new Map<number, Array<BehaviorFlowNode>>();
  for (const node of flow.nodes) {
    const col = layers.get(node.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(node);
    columns.set(col, list);
  }

  const sortedCols = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...sortedCols.map((c) => (columns.get(c) ?? []).length));

  const contentH = maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap;
  const positions = new Map<string, { x: number; y: number; col: number; row: number }>();

  sortedCols.forEach((colKey, colIdx) => {
    const colNodes = columns.get(colKey) ?? [];
    const colH = colNodes.length * nodeH + Math.max(0, colNodes.length - 1) * rowGap;
    const startY = padY + (contentH - colH) / 2;
    const x = padX + colIdx * (nodeW + colGap);
    colNodes.forEach((node, rowIdx) => {
      positions.set(node.id, {
        x,
        y: startY + rowIdx * (nodeH + rowGap),
        col: colIdx,
        row: rowIdx,
      });
    });
  });

  const backEdgeCount = validEdges.filter((edge) => {
    const fromPos = positions.get(edge.from);
    const toPos = positions.get(edge.to);
    return fromPos !== undefined && toPos !== undefined && fromPos.col > toPos.col;
  }).length;

  const svgW = Math.max(
    460,
    padX * 2 + sortedCols.length * nodeW + Math.max(0, sortedCols.length - 1) * colGap,
  );
  const extraBottom = backEdgeCount > 0 ? 14 + backEdgeCount * 20 + 16 : 0;
  const svgH = padY + contentH + Math.max(padY, extraBottom);

  let backEdgeIndex = 0;
  const edgesSvg = validEdges
    .map((edge) => {
      const fromPos = positions.get(edge.from);
      const toPos = positions.get(edge.to);
      if (!fromPos || !toPos) return "";
      const status: BehaviorFlowChangeStatus = edge.status ?? "unchanged";

      let pathD: string;
      let midX: number;
      let midY: number;

      if (edge.from === edge.to) {
        const cx = fromPos.x + nodeW / 2;
        const topY = fromPos.y;
        pathD = `M ${cx - 18} ${topY} C ${cx - 26} ${topY - 34}, ${cx + 26} ${topY - 34}, ${cx + 18} ${topY - 4}`;
        midX = cx;
        midY = topY - 28;
      } else if (fromPos.col < toPos.col) {
        const x1 = fromPos.x + nodeW;
        const y1 = fromPos.y + nodeH / 2;
        const x2 = toPos.x - 4;
        const y2 = toPos.y + nodeH / 2;
        const dx = Math.max(32, (x2 - x1) * 0.5);
        pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        midX = (x1 + x2) / 2;
        midY = (y1 + y2) / 2 - 14;
      } else if (fromPos.col === toPos.col) {
        const x1 = fromPos.x + nodeW;
        const y1 = fromPos.y + nodeH / 2;
        const x2 = toPos.x + nodeW;
        const y2 = toPos.y + nodeH / 2;
        const arcX = x1 + 36;
        pathD = `M ${x1} ${y1} C ${arcX} ${y1}, ${arcX} ${y2}, ${x2 + 4} ${y2}`;
        midX = arcX + 6;
        midY = (y1 + y2) / 2;
      } else {
        backEdgeIndex += 1;
        const x1 = fromPos.x + nodeW / 2;
        const y1 = fromPos.y + nodeH;
        const x2 = toPos.x + nodeW / 2;
        const y2 = toPos.y + nodeH + 4;
        const dropY = padY + contentH + 14 + backEdgeIndex * 20;
        pathD = `M ${x1} ${y1} C ${x1} ${dropY}, ${x2} ${dropY}, ${x2} ${y2}`;
        midX = (x1 + x2) / 2;
        midY = dropY - 6;
      }

      const labelLines = edge.label !== undefined ? wrapLabel(edge.label, 16, 1) : [];
      const labelText = labelLines[0];
      let labelSvg = "";
      if (labelText !== undefined && labelText.length > 0) {
        const textUnits = [...labelText].reduce((s, c) => s + estimateCharUnits(c), 0);
        const pillW = Math.min(colGap - 12, Math.max(44, Math.round(textUnits * 7.2) + 14));
        labelSvg = `<rect x="${midX - pillW / 2}" y="${midY - 11}" width="${pillW}" height="18" rx="9" class="flow-edge-pill"/>
          <text x="${midX}" y="${midY + 2}" text-anchor="middle" class="flow-edge-label">${escapeHtml(labelText)}</text>`;
      }

      return `<g class="flow-edge" data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}" data-status="${status}">
        <path d="${pathD}" class="flow-edge-path flow-edge-${status}" marker-end="url(#bf-arrow-${status})"/>
        ${labelSvg}
      </g>`;
    })
    .join("");

  const rx = flow.kind === "state" ? 20 : 10;
  const nodesSvg = flow.nodes
    .map((node) => {
      const pos = positions.get(node.id);
      if (!pos) return "";
      const statusText = labels.statusLabels[node.status];
      const lines = wrapLabel(node.label, 25, 2);
      const hasEvidence = (node.evidence?.length ?? 0) > 0;
      const labelStartY = lines.length === 1 ? pos.y + 46 : pos.y + 38;
      const tspans = lines
        .map(
          (line, lineIdx) =>
            `<tspan x="${pos.x + nodeW / 2}" dy="${lineIdx === 0 ? 0 : 16}">${escapeHtml(line)}</tspan>`,
        )
        .join("");

      const evidenceBadge = hasEvidence
        ? `<text x="${pos.x + nodeW - 12}" y="${pos.y + 18}" text-anchor="end" class="flow-node-evidence-count">${node.evidence?.length} ref</text>`
        : "";

      return `<g class="flow-node" data-node-id="${escapeHtml(node.id)}" data-status="${node.status}" tabindex="0" role="button" aria-label="${escapeHtml(`${node.label} (${statusText})`)}">
        <rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="${rx}" class="flow-node-rect flow-status-${node.status}"/>
        <text x="${pos.x + 12}" y="${pos.y + 18}" class="flow-node-status flow-status-${node.status}">${escapeHtml(statusText)}</text>
        ${evidenceBadge}
        <text x="${pos.x + nodeW / 2}" y="${labelStartY}" text-anchor="middle" class="flow-node-label">${tspans}</text>
      </g>`;
    })
    .join("");

  return `<svg class="board-svg behavior-flow-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="${escapeHtml(labels.ariaLabel)}">
    ${renderMarkerDefs("bf")}
    ${edgesSvg}
    ${nodesSvg}
  </svg>`;
}

export function renderBehaviorFlowSvg(
  flow: BehaviorFlow,
  labels: BehaviorFlowSvgLabels = DEFAULT_FLOW_SVG_LABELS,
): string {
  if (flow.kind === "sequence") {
    return renderSequenceSvg(flow, labels);
  }
  return renderLayeredFlowSvg(flow, labels);
}

export function renderDependencyGraphSvg(
  graph: DependencyGraph,
  labels: DependencyGraphSvgLabels = DEFAULT_DEP_SVG_LABELS,
): string {
  if (graph.modules.length === 0) {
    return "";
  }

  const nodeW = 190;
  const nodeH = 44;
  const colGap = 64;
  const rowGap = 20;
  const padX = 24;
  const padY = 24;

  const moduleIds = graph.modules.map((m) => m.id);
  const layers = assignTopologicalLayers(moduleIds, graph.edges);
  const columns = new Map<number, Array<(typeof graph.modules)[number]>>();

  for (const mod of graph.modules) {
    const col = layers.get(mod.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(mod);
    columns.set(col, list);
  }

  const sortedCols = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...sortedCols.map((c) => (columns.get(c) ?? []).length));
  const contentH = maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap;

  const positions = new Map<string, { x: number; y: number; col: number }>();
  sortedCols.forEach((colKey, colIdx) => {
    const colMods = columns.get(colKey) ?? [];
    const colH = colMods.length * nodeH + Math.max(0, colMods.length - 1) * rowGap;
    const startY = padY + (contentH - colH) / 2;
    const x = padX + colIdx * (nodeW + colGap);
    colMods.forEach((mod, rowIdx) => {
      positions.set(mod.id, { x, y: startY + rowIdx * (nodeH + rowGap), col: colIdx });
    });
  });

  const svgW = Math.max(
    420,
    padX * 2 + sortedCols.length * nodeW + Math.max(0, sortedCols.length - 1) * colGap,
  );
  const svgH = padY * 2 + contentH + 24;

  const edgesSvg = graph.edges
    .map((edge) => {
      const fromPos = positions.get(edge.from);
      const toPos = positions.get(edge.to);
      if (!fromPos || !toPos || edge.from === edge.to) return "";
      const x1 = fromPos.x + nodeW;
      const y1 = fromPos.y + nodeH / 2;
      const x2 = toPos.x - 4;
      const y2 = toPos.y + nodeH / 2;
      const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
      const pathD =
        fromPos.col < toPos.col
          ? `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
          : `M ${fromPos.x + nodeW / 2} ${fromPos.y + nodeH} C ${fromPos.x + nodeW / 2} ${svgH - 10}, ${toPos.x + nodeW / 2} ${svgH - 10}, ${toPos.x + nodeW / 2} ${toPos.y + nodeH + 4}`;
      return `<path d="${pathD}" class="dep-edge-path" marker-end="url(#dep-arrow-unchanged)"/>`;
    })
    .join("");

  const nodesSvg = graph.modules
    .map((mod) => {
      const pos = positions.get(mod.id);
      if (!pos) return "";
      const label = wrapLabel(mod.id, 22, 1)[0] ?? mod.id;
      const cls = mod.changed ? "dep-node-changed" : "dep-node-unchanged";
      return `<g class="dep-node ${cls}" data-filter-dir="${escapeHtml(mod.id)}" tabindex="0" role="button" aria-label="${escapeHtml(mod.id)}">
        <rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="8" class="dep-node-rect"/>
        <text x="${pos.x + nodeW / 2}" y="${pos.y + 26}" text-anchor="middle" class="dep-node-label">${escapeHtml(label)}</text>
      </g>`;
    })
    .join("");

  return `<svg class="board-svg dep-graph-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="${escapeHtml(labels.ariaLabel)}">
    ${renderMarkerDefs("dep")}
    ${edgesSvg}
    ${nodesSvg}
  </svg>`;
}
