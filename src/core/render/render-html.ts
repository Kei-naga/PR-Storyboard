import { DEFAULT_STORYBOARD_CONFIG } from "../analyze/index.js";
import { type BoardStore, boardKeyOf, type SavedBoardPaths } from "../ports/index.js";
import type {
  BehaviorFlowChangeStatus,
  BehaviorFlowKind,
  Board,
  ConstraintArea,
  EvidenceRef,
  FactFile,
  FactRiskSignal,
  RiskSeverity,
} from "../schemas/index.js";
import {
  assessVerification,
  type BehaviorVerification,
  groupSignals,
  type VerificationStatus,
} from "./board-checks.js";
import { type BuildBoardOptions, buildBoard } from "./build-board.js";
import { type CoverageLabels, isFullyJudged, renderCoverage } from "./coverage.js";
import { type ExclusionLabels, renderExclusion } from "./exclusion.js";
import { type ExportChangeLabels, renderExportChanges } from "./export-changes.js";
import { renderBehaviorFlowSvg, renderDependencyGraphSvg } from "./render-flow-svg.js";
import { escapeHtml, isSafeHttpUrl, isSafeLink, renderInlineCode } from "./sanitize.js";
import { describeSignal } from "./signal-text.js";

export type BoardLanguage = "ja" | "en";

export interface RenderBoardHtmlOptions {
  language?: BoardLanguage;
  /** Where readers of a published board find the newest one; a board on disk has no such place. */
  latestUrl?: string;
}

export interface RenderAndSaveBoardOptions
  extends BuildBoardOptions,
    Omit<RenderBoardHtmlOptions, "latestUrl"> {
  store: BoardStore;
}

export interface RenderAndSaveBoardResult extends SavedBoardPaths {
  board: Board;
  html: string;
}

interface Labels {
  factBadge: string;
  aiBadge: string;
  degradedBannerTitle: string;
  generatedAt: string;
  latestBoard: string;
  generation: string;
  commitsRange: string;
  themeToggle: string;
  triageAriaLabel: string;
  navAriaLabel: string;
  tabOverview: string;
  tabFlow: string;
  tabReading: string;
  tabChecks: string;
  tabRisks: string;
  tabAll: string;
  kpiUserImpact: string;
  kpiDiscrepancies: string;
  kpiUncovered: string;
  kpiWeakened: string;
  kpiConstraints: string;
  kpiHardToReverse: string;
  kpiRisks: string;
  kpiStartingPoints: string;
  impactYes: string;
  impactNo: string;
  notAvailable: string;
  attentionHeading: string;
  attentionAllClear: string;
  attentionOpenItems: string;
  attentionFactsOnly: string;
  attentionNotAllJudged: string;
  notAllJudged: string;
  openMediumSignals: string;
  openWeakened: string;
  attentionViewDetails: string;
  summaryHeading: string;
  why: string;
  approach: string;
  what: string;
  userImpact: string;
  asIsToBeHeading: string;
  asIsLabel: string;
  toBeLabel: string;
  actorPrefix: string;
  startingPointsHint: string;
  openReadingGuide: string;
  behaviorFlowHeading: string;
  behaviorFlowInspectorHint: string;
  behaviorFlowAllNodes: string;
  flowKindLabels: Record<BehaviorFlowKind, string>;
  flowStatusLabels: Record<BehaviorFlowChangeStatus, string>;
  changeMapHeading: string;
  dependencyGraphHeading: string;
  changedModules: string;
  moduleClickHint: string;
  moduleFilesUnit: string;
  readingGuideHeading: string;
  startingPoints: string;
  includedFiles: string;
  excludedFiles: string;
  exclusionLabels: ExclusionLabels;
  fileSearchPlaceholder: string;
  filterAll: string;
  filterStartingPoints: string;
  filterWithRisks: string;
  filterDirPrefix: string;
  clearFilter: string;
  colFile: string;
  colStatus: string;
  colDiff: string;
  colSummary: string;
  risksHeading: string;
  riskFilterSeverity: string;
  riskFilterSource: string;
  noRisks: string;
  noMatchingItems: string;
  discrepanciesHeading: string;
  unexplainedChanges: string;
  unimplementedClaims: string;
  noneFound: string;
  evidence: string;
  startingPointBadge: string;
  riskBadgeLabel: string;
  verificationHeading: string;
  verificationHintName: string;
  verificationHint: string;
  verificationStatusLabels: Record<VerificationStatus, string>;
  citedTests: string;
  changedTestBadge: string;
  existingTestBadge: string;
  weakenedBy: string;
  verificationChangesHeading: string;
  noVerificationChanges: string;
  constraintChangesHeading: string;
  noConstraintChanges: string;
  hardToReverseBadge: string;
  constraintAreaLabels: Record<ConstraintArea, string>;
  exportChangeLabels: ExportChangeLabels;
  coverageLabels: CoverageLabels;
}

const SHORT_SHA_LENGTH = 7;

const LABELS: Record<BoardLanguage, Labels> = {
  ja: {
    factBadge: "事実",
    aiBadge: "AI 推定",
    degradedBannerTitle: "縮退版（事実のみ）",
    generatedAt: "生成日時",
    latestBoard: "最新のボードを開く",
    generation: "生成手段",
    commitsRange: "対象範囲",
    themeToggle: "テーマ切替",
    triageAriaLabel: "トリアージ要約",
    navAriaLabel: "ボードビュー切替",
    tabOverview: "概要",
    tabFlow: "流れと影響",
    tabReading: "変更ファイル",
    tabChecks: "検証と制約",
    tabRisks: "リスクと乖離",
    tabAll: "すべて表示",
    kpiUserImpact: "利用者・呼び出し元影響",
    kpiDiscrepancies: "PR 説明との乖離",
    kpiUncovered: "対応する検証のない振る舞い変化",
    kpiWeakened: "弱まった",
    kpiConstraints: "仕様・制約の変化",
    kpiHardToReverse: "戻しにくい",
    kpiRisks: "リスクシグナル",
    kpiStartingPoints: "最初にたどる根拠",
    impactYes: "あり",
    impactNo: "なし",
    notAvailable: "—",
    attentionHeading: "最初に確認したいシグナル",
    attentionAllClear:
      "高・中リスクのシグナル、PR 説明との乖離、対応する検証がない・弱まった振る舞いの変化は検出されませんでした。",
    attentionOpenItems:
      "高リスクのシグナルと PR 説明との乖離は検出されませんでしたが、次の項目が残っています。",
    attentionFactsOnly:
      "高リスクのシグナルは検出されませんでした。PR 説明との乖離と、振る舞いに対応する検証は、事実のみのボードでは判定していません。",
    attentionNotAllJudged:
      "判定した範囲では、高・中リスクのシグナル、PR 説明との乖離、対応する検証がない・弱まった振る舞いの変化は検出されませんでした。判定していないものがあります。「判定の範囲」を確認してください。",
    notAllJudged: "判定していないものがあります",
    openMediumSignals: "中リスクのシグナル",
    openWeakened: "対応する検証が弱まった振る舞い変化",
    attentionViewDetails: "詳細を見る",
    summaryHeading: "サマリ",
    why: "Why（背景・課題）",
    approach: "Approach（方針）",
    what: "What（振る舞いの変化）",
    userImpact: "利用者・呼び出し元への影響",
    asIsToBeHeading: "変更前後（As-Is → To-Be）",
    asIsLabel: "変更前（As-Is）",
    toBeLabel: "変更後（To-Be）",
    actorPrefix: "対象",
    startingPointsHint:
      "振る舞いの根拠として最初に開くファイルです。読む順番の指示ではありません。",
    openReadingGuide: "全ファイルを見る →",
    behaviorFlowHeading: "振る舞い・状態遷移フロー",
    behaviorFlowInspectorHint: "ノードにホバーまたはクリックすると詳細と根拠を表示します。",
    behaviorFlowAllNodes: "全ノードの補足と根拠を開く",
    flowKindLabels: {
      flow: "処理フロー",
      state: "状態遷移",
      sequence: "シーケンス",
    },
    flowStatusLabels: {
      unchanged: "変更なし",
      added: "追加",
      changed: "変更",
      removed: "削除",
    },
    changeMapHeading: "変更マップ",
    dependencyGraphHeading: "モジュール依存グラフ",
    changedModules: "変更モジュール（ディレクトリ別）",
    moduleClickHint: "タイルをクリックすると「変更ファイル」をそのディレクトリで絞り込みます。",
    moduleFilesUnit: "ファイル",
    readingGuideHeading: "変更ファイル",
    startingPoints: "最初にたどる根拠ファイル",
    includedFiles: "対象ファイル一覧",
    excludedFiles: "除外ファイル",
    exclusionLabels: {
      sources: {
        "built-in": "組み込みの規則",
        gitattributes: ".gitattributes",
        config: ".behavvy.yml",
      },
      marker: "生成コードの印",
    },
    fileSearchPlaceholder: "ファイルパスや要約で絞り込み…",
    filterAll: "すべて",
    filterStartingPoints: "起点のみ",
    filterWithRisks: "リスク関連",
    filterDirPrefix: "ディレクトリ",
    clearFilter: "解除",
    colFile: "ファイル",
    colStatus: "種別",
    colDiff: "差分",
    colSummary: "振る舞い・役割の要約",
    risksHeading: "リスク・副作用シグナル",
    riskFilterSeverity: "深刻度",
    riskFilterSource: "出所",
    noRisks: "検出されたリスクシグナルはありません。",
    noMatchingItems: "条件に一致する項目はありません。",
    discrepanciesHeading: "PR 説明との乖離",
    unexplainedChanges: "説明のつかない変更",
    unimplementedClaims: "本文にあるが未実装の主張",
    noneFound: "該当なし",
    evidence: "根拠",
    startingPointBadge: "起点",
    riskBadgeLabel: "リスクあり",
    verificationHeading: "振る舞いごとに対応する検証",
    verificationHintName: "振る舞いの変化と検証の対応付けについて",
    verificationHint:
      "振る舞いの変化と検証の対応付けは AI の判断です。機械で確かめたのは、挙げられたファイルが head に実在する検証ファイルであることと、行の指定があれば PR の変更範囲と重なることだけです。その検証が振る舞いを確かめているかは見ていません。",
    verificationStatusLabels: {
      covered: "AI が対応付けた検証あり",
      uncovered: "対応する検証なし",
      weakened: "対応する検証が弱まった",
    },
    citedTests: "AI が対応付けた検証",
    changedTestBadge: "PR で変更",
    existingTestBadge: "既存の検証（PR で未変更・推定）",
    weakenedBy: "弱体化のシグナル",
    verificationChangesHeading: "検証の変化",
    noVerificationChanges: "検証の変化は検出されませんでした。",
    constraintChangesHeading: "仕様・制約の変化",
    noConstraintChanges: "仕様・制約の変化は検出されませんでした。",
    hardToReverseBadge: "戻しにくい",
    constraintAreaLabels: {
      "public-api": "公開 API",
      "data-structure": "データ構造",
      config: "設定",
      permission: "権限",
      dependency: "依存",
      "ci-deploy": "CI／デプロイ",
      architecture: "アーキテクチャの境界",
    },
    exportChangeLabels: {
      removed: "削除した export",
      changed: "変わった export",
      added: "増えた export",
    },
    coverageLabels: {
      heading: "判定の範囲",
      depths: {
        "patch-only":
          "PR の差分だけを解析しました。変更したファイルの全体と、リポジトリのほかのファイルは読んでいません。",
        "head-only":
          "変更後のリポジトリを解析しました。変更前のコードを読めなかったので、前後の全体は比べていません。",
        "head-and-base": "変更前と変更後のリポジトリを解析しました。",
      },
      sourcesRead: "読んだソースファイル",
      unjudged: {
        syntax: "未判定: 構文から分かる変化（export、公開 API など）",
        disabling: "未判定: テストの無効化",
        assertions: "未判定: アサーションの減少",
        dependency: "未判定: 新しい依存",
      },
    },
  },
  en: {
    factBadge: "Fact",
    aiBadge: "AI Inference",
    degradedBannerTitle: "Facts-only (Degraded)",
    generatedAt: "Generated",
    latestBoard: "Open the latest board",
    generation: "Generator",
    commitsRange: "Range",
    themeToggle: "Toggle theme",
    triageAriaLabel: "Triage summary",
    navAriaLabel: "Board view navigation",
    tabOverview: "Overview",
    tabFlow: "Flow & Map",
    tabReading: "Changed Files",
    tabChecks: "Checks & Constraints",
    tabRisks: "Risks & Discrepancies",
    tabAll: "All Views",
    kpiUserImpact: "User / Caller Impact",
    kpiDiscrepancies: "Description Discrepancies",
    kpiUncovered: "Behavior Changes without a Cited Test",
    kpiWeakened: "weakened",
    kpiConstraints: "Spec & Constraint Changes",
    kpiHardToReverse: "hard to reverse",
    kpiRisks: "Risk Signals",
    kpiStartingPoints: "Evidence Starting Points",
    impactYes: "Yes",
    impactNo: "No",
    notAvailable: "—",
    attentionHeading: "Signals to Check First",
    attentionAllClear:
      "Detected no high- or medium-severity signals, PR description discrepancies, or behavior changes whose cited test is missing or weakened.",
    attentionOpenItems:
      "No high-severity signals or PR description discrepancies detected, but these items remain.",
    attentionFactsOnly:
      "No high-severity signals detected. Discrepancies with the PR description and the tests for behavior changes are not judged on a facts-only board.",
    attentionNotAllJudged:
      "In what was judged, no high- or medium-severity signals, PR description discrepancies, or behavior changes whose cited test is missing or weakened were detected. Not everything was judged: see What Was Judged.",
    notAllJudged: "Not everything was judged",
    openMediumSignals: "Medium-severity signals",
    openWeakened: "Behavior Changes Whose Cited Test Weakened",
    attentionViewDetails: "View details",
    summaryHeading: "Summary",
    why: "Why",
    approach: "Approach",
    what: "What Changed (Behavior)",
    userImpact: "User / Caller Impact",
    asIsToBeHeading: "Before & After (As-Is → To-Be)",
    asIsLabel: "Before (As-Is)",
    toBeLabel: "After (To-Be)",
    actorPrefix: "Scope",
    startingPointsHint:
      "Files to open first as evidence of the behavior changes; not a reading order.",
    openReadingGuide: "View all files →",
    behaviorFlowHeading: "Behavior & State Flow",
    behaviorFlowInspectorHint: "Hover or click a node to inspect its detail and grounded evidence.",
    behaviorFlowAllNodes: "Show all node details & evidence",
    flowKindLabels: {
      flow: "Flow",
      state: "State Transition",
      sequence: "Sequence",
    },
    flowStatusLabels: {
      unchanged: "Unchanged",
      added: "Added",
      changed: "Changed",
      removed: "Removed",
    },
    changeMapHeading: "Change Map",
    dependencyGraphHeading: "Module Dependency Graph",
    changedModules: "Changed Modules (by directory)",
    moduleClickHint: "Click a module tile to filter Changed Files to that directory.",
    moduleFilesUnit: "files",
    readingGuideHeading: "Changed Files",
    startingPoints: "Evidence Starting Points",
    includedFiles: "Included Files",
    excludedFiles: "Excluded Files",
    exclusionLabels: {
      sources: {
        "built-in": "Built-in rule",
        gitattributes: ".gitattributes",
        config: ".behavvy.yml",
      },
      marker: "generated-code marker",
    },
    fileSearchPlaceholder: "Filter by file path or summary…",
    filterAll: "All",
    filterStartingPoints: "Starting points",
    filterWithRisks: "Has Risks",
    filterDirPrefix: "Directory",
    clearFilter: "Clear",
    colFile: "File",
    colStatus: "Status",
    colDiff: "Diff",
    colSummary: "Behavior & Role Summary",
    risksHeading: "Risk & Side-Effect Signals",
    riskFilterSeverity: "Severity",
    riskFilterSource: "Source",
    noRisks: "No risk signals detected.",
    noMatchingItems: "No items match the active filter.",
    discrepanciesHeading: "Discrepancies with PR Description",
    unexplainedChanges: "Unexplained Changes",
    unimplementedClaims: "Unimplemented Claims",
    noneFound: "None",
    evidence: "Evidence",
    startingPointBadge: "Starting point",
    riskBadgeLabel: "Has risk",
    verificationHeading: "Tests Cited per Behavior Change",
    verificationHintName: "About how tests are matched to behavior changes",
    verificationHint:
      "The match between a behavior change and a test is the AI's judgment. What was checked mechanically is only that each cited file is a test file present at head, and that cited lines, if any, overlap the PR's changes; not that the test checks the behavior.",
    verificationStatusLabels: {
      covered: "Related test cited by AI",
      uncovered: "No related test cited",
      weakened: "Cited test weakened",
    },
    citedTests: "Tests cited by AI",
    changedTestBadge: "Changed in PR",
    existingTestBadge: "Existing test (unchanged in PR, inferred)",
    weakenedBy: "Weakening signals",
    verificationChangesHeading: "Changes to Verification",
    noVerificationChanges: "No changes to verification detected.",
    constraintChangesHeading: "Specification & Constraint Changes",
    noConstraintChanges: "No specification or constraint changes detected.",
    hardToReverseBadge: "Hard to reverse",
    constraintAreaLabels: {
      "public-api": "Public API",
      "data-structure": "Data structure",
      config: "Configuration",
      permission: "Permission",
      dependency: "Dependency",
      "ci-deploy": "CI / Deploy",
      architecture: "Architecture boundary",
    },
    exportChangeLabels: {
      removed: "Exports removed",
      changed: "Exports changed",
      added: "Exports added",
    },
    coverageLabels: {
      heading: "What Was Judged",
      depths: {
        "patch-only":
          "Only the PR's patch was analyzed. The changed files in full and the rest of the repository were not read.",
        "head-only":
          "The repository after the change was analyzed. The code before it could not be read, so the two were not compared in full.",
        "head-and-base": "The repository before and after the change was analyzed.",
      },
      sourcesRead: "Source files read",
      unjudged: {
        syntax: "Not judged: changes seen in the syntax (exports, public API)",
        disabling: "Not judged: disabled tests",
        assertions: "Not judged: removed assertions",
        dependency: "Not judged: new dependencies",
      },
    },
  },
};

interface ModuleTile {
  dir: string;
  fileCount: number;
  additions: number;
  deletions: number;
  hasRisk: boolean;
  startingPointCount: number;
}

interface UnifiedRiskItem {
  source: "fact" | "ai";
  severity: RiskSeverity;
  kind: string;
  title: string;
  detail?: string;
  evidence: ReadonlyArray<EvidenceRef>;
  /** The view that lists the item with its evidence. */
  view: "checks" | "risks";
}

const SEVERITY_ORDER: Record<RiskSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function getDirectory(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? "." : filePath.slice(0, slash);
}

function badge(source: "fact" | "ai", labels: Labels): string {
  const text = source === "fact" ? labels.factBadge : labels.aiBadge;
  return `<span class="badge badge-${source}" data-source="${source}">${escapeHtml(text)}</span>`;
}

function formatEvidenceRef(ref: EvidenceRef): string {
  if (ref.startLine !== undefined) {
    const lineLabel =
      ref.endLine !== undefined && ref.endLine !== ref.startLine
        ? `L${ref.startLine}-L${ref.endLine}`
        : `L${ref.startLine}`;
    return `${ref.path}:${lineLabel}`;
  }
  return ref.path;
}

function renderEvidenceList(refs: ReadonlyArray<EvidenceRef>, labels: Labels): string {
  if (refs.length === 0) {
    return "";
  }
  const items = refs
    .map(
      (ref) =>
        `<button type="button" class="evidence-chip" data-jump-file="${escapeHtml(ref.path)}"><code>${escapeHtml(formatEvidenceRef(ref))}</code></button>`,
    )
    .join(" ");
  return `<div class="evidence"><span class="evidence-label">${escapeHtml(labels.evidence)}:</span> ${items}</div>`;
}

// A test the PR left unchanged has no row among the changed files, so its chip does not jump.
function renderCitedVerification(behavior: BehaviorVerification, labels: Labels): string {
  if (behavior.cited.length === 0) {
    return "";
  }
  const chips = behavior.cited
    .map(({ ref, changedInPr }) =>
      changedInPr
        ? `<button type="button" class="evidence-chip" data-jump-file="${escapeHtml(ref.path)}" data-test-origin="changed"><code>${escapeHtml(formatEvidenceRef(ref))}</code> <span class="origin-tag">${escapeHtml(labels.changedTestBadge)}</span></button>`
        : `<span class="evidence-chip evidence-chip-static" data-test-origin="existing" data-source="ai"><code>${escapeHtml(formatEvidenceRef(ref))}</code> <span class="origin-tag">${escapeHtml(labels.existingTestBadge)}</span></span>`,
    )
    .join(" ");
  return `<div class="evidence"><span class="evidence-label">${escapeHtml(labels.citedTests)}:</span> ${chips}</div>`;
}

// "Weakened" is a fact the board lays over the AI's claim (ADR-0016); the other statuses are claims.
function renderVerification(
  behavior: BehaviorVerification,
  labels: Labels,
  lang: BoardLanguage,
): string {
  const source = behavior.status === "weakened" ? "fact" : "ai";
  const weakenedBy =
    behavior.weakenedBy.length === 0
      ? ""
      : `<div class="weakened-by" data-source="fact"><span class="evidence-label">${escapeHtml(labels.weakenedBy)}:</span> ${behavior.weakenedBy
          .map(
            (signal) =>
              `<span class="weakened-signal"><span class="kind-pill">${escapeHtml(signal.kind)}</span> ${escapeHtml(describeSignal(signal, lang).title)}</span>`,
          )
          .join(" ")}</div>`;
  return `<div class="verification verification-${behavior.status}" data-verification-status="${behavior.status}">
        <span class="verification-pill verification-pill-${behavior.status}" data-source="${source}">${badge(source, labels)} ${escapeHtml(labels.verificationStatusLabels[behavior.status])}</span>
        ${renderCitedVerification(behavior, labels)}
        ${weakenedBy}
      </div>`;
}

function renderFactSignal(signal: FactRiskSignal, labels: Labels, lang: BoardLanguage): string {
  const { title, detail } = describeSignal(signal, lang);
  const area =
    signal.constraint === undefined
      ? ""
      : `<span class="area-pill">${escapeHtml(labels.constraintAreaLabels[signal.constraint])}</span>`;
  const hard = signal.hardToReverse
    ? `<span class="hard-pill">${escapeHtml(labels.hardToReverseBadge)}</span>`
    : "";
  return `<li class="risk risk-${escapeHtml(signal.severity)}${signal.hardToReverse ? " risk-hard" : ""}" data-source="fact">
          <div class="risk-head">
            ${badge("fact", labels)}
            <span class="sev-pill sev-${escapeHtml(signal.severity)}">${escapeHtml(signal.severity.toUpperCase())}</span>
            ${hard}${area}
            <span class="kind-pill">${escapeHtml(signal.kind)}</span>
            <strong>${escapeHtml(title)}</strong>
          </div>
          ${detail !== undefined ? `<p class="risk-detail">${escapeHtml(detail)}</p>` : ""}
          ${renderEvidenceList(signal.evidence, labels)}
        </li>`;
}

function renderDiffBar(additions: number, deletions: number): string {
  const total = additions + deletions;
  if (total === 0) {
    return `<span class="diff-stat"><span class="diff-zero">0</span></span>`;
  }
  const addPct = Math.round((additions / total) * 100);
  const delPct = 100 - addPct;
  return `<span class="diff-stat"><span class="diff-add">+${additions}</span><span class="diff-del">-${deletions}</span><span class="diff-bar" aria-hidden="true"><span class="diff-bar-add" style="width:${addPct}%"></span><span class="diff-bar-del" style="width:${delPct}%"></span></span></span>`;
}

function buildModuleTiles(
  included: ReadonlyArray<FactFile>,
  startingPointPaths: ReadonlySet<string>,
  riskPaths: ReadonlySet<string>,
): Array<ModuleTile> {
  const byDir = new Map<string, ModuleTile>();
  for (const file of included) {
    const dir = getDirectory(file.path);
    const existing = byDir.get(dir) ?? {
      dir,
      fileCount: 0,
      additions: 0,
      deletions: 0,
      hasRisk: false,
      startingPointCount: 0,
    };
    existing.fileCount += 1;
    existing.additions += file.additions;
    existing.deletions += file.deletions;
    if (riskPaths.has(file.path)) existing.hasRisk = true;
    if (startingPointPaths.has(file.path)) existing.startingPointCount += 1;
    byDir.set(dir, existing);
  }
  return [...byDir.values()].sort(
    (a, b) =>
      b.additions + b.deletions - (a.additions + a.deletions) ||
      (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0),
  );
}

// Static, zero-interpolation client script: manipulates only DOM attributes and classLists.
// Never uses innerHTML/outerHTML/insertAdjacentHTML/eval so untrusted board text cannot execute.
const CLIENT_SCRIPT = `(function () {
  var root = document.documentElement;
  root.classList.add("js-ready");

  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"][data-view-tab]'));
  var allBtn = document.querySelector("[data-view-all]");
  var panels = Array.prototype.slice.call(document.querySelectorAll("[data-view-panel]"));
  var currentView = "overview";
  var lastTabView = "overview";

  function activateView(viewId) {
    var isAll = viewId === "all";
    currentView = viewId;
    if (!isAll) lastTabView = viewId;
    tabs.forEach(function (tab, idx) {
      var active = !isAll && tab.getAttribute("data-view-tab") === viewId;
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.setAttribute("tabindex", active || (isAll && idx === 0) ? "0" : "-1");
      tab.classList.toggle("is-active", active);
    });
    if (allBtn) {
      allBtn.setAttribute("aria-pressed", isAll ? "true" : "false");
      allBtn.classList.toggle("is-active", isAll);
    }
    panels.forEach(function (panel) {
      var panelId = panel.getAttribute("data-view-panel");
      var show = isAll || panelId === viewId;
      panel.hidden = !show;
    });
  }

  tabs.forEach(function (tab, idx) {
    tab.addEventListener("click", function () {
      var target = tab.getAttribute("data-view-tab");
      if (target) activateView(target);
    });
    tab.addEventListener("keydown", function (ev) {
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      ev.preventDefault();
      var nextIdx = (idx + (ev.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      var nextTab = tabs[nextIdx];
      if (nextTab) {
        nextTab.focus();
        var target = nextTab.getAttribute("data-view-tab");
        if (target) activateView(target);
      }
    });
  });

  if (allBtn) {
    allBtn.addEventListener("click", function () {
      activateView(currentView === "all" ? lastTabView : "all");
    });
  }

  // Theme toggle
  var themeBtn = document.querySelector("[data-theme-toggle]");
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var current = root.getAttribute("data-theme");
      var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      var next = current === "dark" ? "light" : current === "light" ? "dark" : prefersDark ? "light" : "dark";
      root.setAttribute("data-theme", next);
    });
  }

  // File search & filters
  var fileRows = Array.prototype.slice.call(document.querySelectorAll("[data-file-row]"));
  var fileSearch = document.querySelector("[data-file-search]");
  var fileFilterBtns = Array.prototype.slice.call(document.querySelectorAll("[data-file-filter]"));
  var fileEmptyNotice = document.querySelector("[data-file-empty]");
  var activeDirBanner = document.querySelector("[data-active-dir-banner]");
  var activeDirLabel = document.querySelector("[data-active-dir-label]");
  var clearDirBtn = document.querySelector("[data-clear-dir]");
  var fileFilterState = { mode: "all", query: "", dir: "" };

  function applyFileFilters() {
    var visible = 0;
    var q = fileFilterState.query.trim().toLowerCase();
    fileRows.forEach(function (row) {
      var path = (row.getAttribute("data-file-path") || "").toLowerCase();
      var dir = row.getAttribute("data-file-dir") || "";
      var summary = (row.getAttribute("data-file-summary") || "").toLowerCase();
      var isStartingPoint = row.getAttribute("data-starting-point") === "true";
      var hasRisk = row.getAttribute("data-has-risk") === "true";
      var ok = true;
      if (fileFilterState.mode === "starting-point" && !isStartingPoint) ok = false;
      if (fileFilterState.mode === "risk" && !hasRisk) ok = false;
      if (fileFilterState.dir && dir !== fileFilterState.dir) ok = false;
      if (q && path.indexOf(q) === -1 && summary.indexOf(q) === -1) ok = false;
      row.hidden = !ok;
      if (ok) visible += 1;
    });
    if (fileEmptyNotice) fileEmptyNotice.hidden = visible > 0 || fileRows.length === 0;
    if (activeDirBanner && activeDirLabel) {
      activeDirBanner.hidden = !fileFilterState.dir;
      activeDirLabel.textContent = fileFilterState.dir;
    }
    fileFilterBtns.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-file-filter") === fileFilterState.mode);
    });
  }

  fileFilterBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      fileFilterState.mode = btn.getAttribute("data-file-filter") || "all";
      applyFileFilters();
    });
  });

  if (fileSearch) {
    fileSearch.addEventListener("input", function () {
      fileFilterState.query = fileSearch.value || "";
      applyFileFilters();
    });
  }

  if (clearDirBtn) {
    clearDirBtn.addEventListener("click", function () {
      fileFilterState.dir = "";
      applyFileFilters();
    });
  }

  // Risk filters
  var riskItems = Array.prototype.slice.call(document.querySelectorAll("[data-risk-item]"));
  var sevBtns = Array.prototype.slice.call(document.querySelectorAll("[data-risk-severity-filter]"));
  var srcBtns = Array.prototype.slice.call(document.querySelectorAll("[data-risk-source-filter]"));
  var riskEmptyNotice = document.querySelector("[data-risk-empty]");
  var riskState = { severity: "all", source: "all" };

  function applyRiskFilters() {
    var visible = 0;
    riskItems.forEach(function (item) {
      var sev = item.getAttribute("data-severity");
      var src = item.getAttribute("data-source");
      var ok = (riskState.severity === "all" || sev === riskState.severity) &&
               (riskState.source === "all" || src === riskState.source);
      item.hidden = !ok;
      if (ok) visible += 1;
    });
    if (riskEmptyNotice) riskEmptyNotice.hidden = visible > 0 || riskItems.length === 0;
    sevBtns.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-risk-severity-filter") === riskState.severity);
    });
    srcBtns.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-risk-source-filter") === riskState.source);
    });
  }

  sevBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      riskState.severity = btn.getAttribute("data-risk-severity-filter") || "all";
      applyRiskFilters();
    });
  });

  srcBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      riskState.source = btn.getAttribute("data-risk-source-filter") || "all";
      applyRiskFilters();
    });
  });

  // Jump helpers (view jump, file jump with pulse highlight, directory filter jump)
  function jumpToFile(targetPath) {
    activateView("reading");
    fileFilterState.mode = "all";
    fileFilterState.dir = "";
    fileFilterState.query = "";
    if (fileSearch) fileSearch.value = "";
    applyFileFilters();
    var matched = fileRows.find(function (row) {
      return row.getAttribute("data-file-path") === targetPath;
    });
    if (matched) {
      matched.classList.remove("is-highlighted");
      void matched.offsetWidth;
      matched.classList.add("is-highlighted");
      matched.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  document.addEventListener("click", function (ev) {
    var el = ev.target;
    if (!(el instanceof Element)) return;
    var jumpFileBtn = el.closest("[data-jump-file]");
    if (jumpFileBtn) {
      var targetPath = jumpFileBtn.getAttribute("data-jump-file");
      if (targetPath) jumpToFile(targetPath);
      return;
    }
    var dirBtn = el.closest("[data-filter-dir]");
    if (dirBtn) {
      var dir = dirBtn.getAttribute("data-filter-dir");
      if (dir) {
        activateView("reading");
        fileFilterState.mode = "all";
        fileFilterState.dir = dir;
        applyFileFilters();
      }
      return;
    }
    var jumpViewBtn = el.closest("[data-jump-view]");
    if (jumpViewBtn) {
      var targetView = jumpViewBtn.getAttribute("data-jump-view");
      if (targetView) activateView(targetView);
    }
  });

  // SVG behaviorFlow node hover/focus/click inspector
  var flowNodes = Array.prototype.slice.call(document.querySelectorAll(".behavior-flow-svg .flow-node"));
  var flowEdges = Array.prototype.slice.call(document.querySelectorAll(".behavior-flow-svg .flow-edge"));
  var nodeCards = Array.prototype.slice.call(document.querySelectorAll("[data-node-detail-card]"));
  var flowHint = document.querySelector("[data-flow-inspector-hint]");

  function focusFlowNode(nodeId) {
    flowNodes.forEach(function (node) {
      var id = node.getAttribute("data-node-id");
      node.classList.toggle("is-active", id === nodeId);
      node.classList.toggle("is-dimmed", Boolean(nodeId) && id !== nodeId);
    });
    flowEdges.forEach(function (edge) {
      var linked = Boolean(nodeId) && (edge.getAttribute("data-from") === nodeId || edge.getAttribute("data-to") === nodeId);
      edge.classList.toggle("is-active", linked);
      edge.classList.toggle("is-dimmed", Boolean(nodeId) && !linked);
    });
    nodeCards.forEach(function (card) {
      card.hidden = card.getAttribute("data-node-detail-card") !== nodeId;
    });
    if (flowHint) flowHint.hidden = Boolean(nodeId);
  }

  flowNodes.forEach(function (node) {
    var id = node.getAttribute("data-node-id");
    if (!id) return;
    node.addEventListener("mouseenter", function () { focusFlowNode(id); });
    node.addEventListener("focus", function () { focusFlowNode(id); });
    node.addEventListener("click", function () { focusFlowNode(id); });
    node.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        focusFlowNode(id);
      }
    });
  });

  // Initialize default view
  activateView("overview");
  applyFileFilters();
  applyRiskFilters();
})();`;

export function renderBoardHtml(board: Board, options: RenderBoardHtmlOptions = {}): string {
  const lang: BoardLanguage = options.language ?? DEFAULT_STORYBOARD_CONFIG.language;
  const labels = LABELS[lang];
  const { facts, narrative } = board;
  const included = facts.files.filter((file) => file.classification === "included");
  const excluded = facts.files.flatMap(({ exclusion, ...file }) =>
    exclusion === undefined ? [] : [{ ...file, exclusion }],
  );
  const fileByPath = new Map(facts.files.map((file) => [file.path, file]));

  // Specification and constraint changes and changes of verification have views of their own
  // (ADR-0002); the risk list keeps the rest, while the attention callout reads every signal.
  const groups = groupSignals(facts.risks);
  const verification = narrative === null ? null : assessVerification(narrative, facts);
  const hardToReverseCount = groups.constraint.filter((risk) => risk.hardToReverse).length;
  const onChecksView = new Set([...groups.constraint, ...groups.verification]);
  const fromFact = (risk: FactRiskSignal): UnifiedRiskItem => ({
    source: "fact",
    severity: risk.severity,
    kind: risk.kind,
    ...describeSignal(risk, lang),
    evidence: risk.evidence,
    view: onChecksView.has(risk) ? "checks" : "risks",
  });
  const aiRisks: Array<UnifiedRiskItem> = (narrative?.risks ?? []).map((risk) => ({
    source: "ai",
    severity: risk.severity,
    kind: risk.kind,
    title: risk.title,
    detail: risk.detail,
    evidence: risk.evidence,
    view: "risks",
  }));
  // A fact quotes paths and names from the pull request, where a backtick is not Markdown.
  const riskText = (risk: UnifiedRiskItem, text: string): string =>
    risk.source === "ai" ? renderInlineCode(text) : escapeHtml(text);
  const bySeverity = (a: UnifiedRiskItem, b: UnifiedRiskItem) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
  const unifiedRisks = [...groups.risk.map(fromFact), ...aiRisks].sort(bySeverity);
  const everySignal = [...facts.risks.map(fromFact), ...aiRisks];

  const highRisks = unifiedRisks.filter((r) => r.severity === "high");
  const mediumRisks = unifiedRisks.filter((r) => r.severity === "medium");
  const lowRisks = unifiedRisks.filter((r) => r.severity === "low");
  const attentionRisks = everySignal.filter((r) => r.severity === "high");

  const riskPaths = new Set<string>();
  for (const risk of everySignal) {
    for (const ref of risk.evidence) {
      riskPaths.add(ref.path);
    }
  }

  const startingPointPaths = new Set(
    (narrative?.readingGuide.startingPoints ?? []).map((item) => item.path),
  );
  const moduleTiles = buildModuleTiles(included, startingPointPaths, riskPaths);
  const maxModuleChurn = Math.max(1, ...moduleTiles.map((tile) => tile.additions + tile.deletions));

  const discrepancyCount =
    narrative === null
      ? 0
      : narrative.discrepancies.unexplainedChanges.length +
        narrative.discrepancies.unimplementedClaims.length;

  const generationText =
    board.generation.model !== undefined
      ? `${board.generation.mode} / ${board.generation.generator} (${board.generation.model})`
      : `${board.generation.mode} / ${board.generation.generator}`;

  const { change } = facts;
  const { pullRequest } = change;
  const changeRef =
    pullRequest === undefined ? change.repo : `${change.repo}#${pullRequest.number}`;
  const changeTitle =
    pullRequest?.title ??
    `${change.baseSha.slice(0, SHORT_SHA_LENGTH)}…${change.headSha.slice(0, SHORT_SHA_LENGTH)}`;
  const pullRequestUrl = pullRequest?.url;
  const { latestUrl } = options;
  const latestHtml =
    latestUrl !== undefined && isSafeLink(latestUrl)
      ? `
        <a href="${escapeHtml(latestUrl)}">${escapeHtml(labels.latestBoard)}</a>`
      : "";
  const titleHtml = isSafeHttpUrl(pullRequestUrl)
    ? `<a href="${escapeHtml(pullRequestUrl)}" rel="noopener noreferrer">${escapeHtml(changeTitle)}</a>`
    : escapeHtml(changeTitle);

  const headlineHtml =
    narrative !== null
      ? `<p class="board-headline" data-source="ai">${badge("ai", labels)} <span>${renderInlineCode(narrative.summary.headline)}</span></p>`
      : "";

  const degradedBanner = board.degraded
    ? `<div class="banner-degraded" role="status" data-source="fact"><strong>${escapeHtml(labels.degradedBannerTitle)}</strong>: ${escapeHtml(board.degradedReason ?? "")}</div>`
    : "";

  // Triage KPI bar (always visible above tabs)
  const impactValueHtml =
    narrative === null
      ? `<span class="kpi-value kpi-muted">${escapeHtml(labels.notAvailable)}</span>`
      : narrative.summary.userImpact.hasImpact
        ? `<span class="kpi-value kpi-warn">${escapeHtml(labels.impactYes)}</span>`
        : `<span class="kpi-value kpi-ok">${escapeHtml(labels.impactNo)}</span>`;

  const discrepancyValueHtml =
    narrative === null
      ? `<span class="kpi-value kpi-muted">${escapeHtml(labels.notAvailable)}</span>`
      : discrepancyCount > 0
        ? `<span class="kpi-value kpi-warn">${discrepancyCount}</span>`
        : `<span class="kpi-value kpi-ok">0</span>`;

  const fullyJudged = isFullyJudged(facts.coverage);
  const noneDetectedKpi = `<span class="kpi-value ${fullyJudged ? "kpi-ok" : "kpi-muted"}">0</span>`;

  const riskPillsHtml =
    unifiedRisks.length === 0
      ? noneDetectedKpi
      : `<span class="kpi-pills">
          ${highRisks.length > 0 ? `<span class="sev-pill sev-high">H ${highRisks.length}</span>` : ""}
          ${mediumRisks.length > 0 ? `<span class="sev-pill sev-medium">M ${mediumRisks.length}</span>` : ""}
          ${lowRisks.length > 0 ? `<span class="sev-pill sev-low">L ${lowRisks.length}</span>` : ""}
        </span>`;

  const uncoveredValueHtml =
    verification === null
      ? `<span class="kpi-value kpi-muted">${escapeHtml(labels.notAvailable)}</span>`
      : `<span class="kpi-value ${verification.uncovered + verification.weakened > 0 ? "kpi-warn" : "kpi-ok"}">${verification.uncovered} <span class="kpi-sub">/ ${verification.behaviors.length}</span>${verification.weakened > 0 ? ` <span class="kpi-sub">· ${escapeHtml(labels.kpiWeakened)} ${verification.weakened}</span>` : ""}</span>`;

  const constraintValueHtml =
    groups.constraint.length === 0
      ? noneDetectedKpi
      : `<span class="kpi-value${hardToReverseCount > 0 ? " kpi-warn" : ""}">${groups.constraint.length}${hardToReverseCount > 0 ? ` <span class="kpi-sub">· ${escapeHtml(labels.kpiHardToReverse)} ${hardToReverseCount}</span>` : ""}</span>`;

  const startingPointsValueHtml =
    narrative === null
      ? `<span class="kpi-value kpi-muted">${included.length}</span>`
      : `<span class="kpi-value">${narrative.readingGuide.startingPoints.length} <span class="kpi-sub">/ ${included.length}</span></span>`;

  const triageBarHtml = `<div class="triage-grid" aria-label="${escapeHtml(labels.triageAriaLabel)}">
    <button type="button" class="kpi-card" data-jump-view="overview">
      <span class="kpi-label">${escapeHtml(labels.kpiUserImpact)}</span>
      ${impactValueHtml}
    </button>
    <button type="button" class="kpi-card" data-jump-view="risks">
      <span class="kpi-label">${escapeHtml(labels.kpiDiscrepancies)}</span>
      ${discrepancyValueHtml}
    </button>
    <button type="button" class="kpi-card" data-jump-view="checks">
      <span class="kpi-label">${escapeHtml(labels.kpiUncovered)}</span>
      ${uncoveredValueHtml}
    </button>
    <button type="button" class="kpi-card" data-jump-view="checks">
      <span class="kpi-label">${escapeHtml(labels.kpiConstraints)}</span>
      ${constraintValueHtml}
    </button>
    <button type="button" class="kpi-card" data-jump-view="risks">
      <span class="kpi-label">${escapeHtml(labels.kpiRisks)}</span>
      ${riskPillsHtml}
    </button>
    <button type="button" class="kpi-card" data-jump-view="reading">
      <span class="kpi-label">${escapeHtml(labels.kpiStartingPoints)}</span>
      ${startingPointsValueHtml}
    </button>
  </div>`;

  // View navigation tabs
  const hasDependencyGraph =
    facts.dependencyGraph !== undefined && facts.dependencyGraph.modules.length > 0;
  const flowBadgeCount =
    (narrative?.behaviorFlow !== undefined ? 1 : 0) + (hasDependencyGraph ? 1 : 0);
  const checksCount =
    (verification === null ? 0 : verification.uncovered + verification.weakened) +
    groups.verification.length +
    groups.constraint.length;
  const viewTabsHtml = `<nav class="view-nav" aria-label="${escapeHtml(labels.navAriaLabel)}">
    <div class="view-tablist" role="tablist" aria-label="${escapeHtml(labels.navAriaLabel)}">
      <button type="button" id="tab-overview" role="tab" class="view-tab is-active" aria-selected="true" aria-controls="panel-overview" tabindex="0" data-view-tab="overview">${escapeHtml(labels.tabOverview)}</button>
      <button type="button" id="tab-flow" role="tab" class="view-tab" aria-selected="false" aria-controls="panel-flow" tabindex="-1" data-view-tab="flow">${escapeHtml(labels.tabFlow)}${flowBadgeCount > 0 ? ` <span class="tab-count">${flowBadgeCount}</span>` : ""}</button>
      <button type="button" id="tab-checks" role="tab" class="view-tab" aria-selected="false" aria-controls="panel-checks" tabindex="-1" data-view-tab="checks">${escapeHtml(labels.tabChecks)}${checksCount > 0 ? ` <span class="tab-count">${checksCount}</span>` : ""}</button>
      <button type="button" id="tab-reading" role="tab" class="view-tab" aria-selected="false" aria-controls="panel-reading" tabindex="-1" data-view-tab="reading">${escapeHtml(labels.tabReading)} <span class="tab-count">${included.length}</span></button>
      <button type="button" id="tab-risks" role="tab" class="view-tab" aria-selected="false" aria-controls="panel-risks" tabindex="-1" data-view-tab="risks">${escapeHtml(labels.tabRisks)} <span class="tab-count">${unifiedRisks.length + discrepancyCount}</span></button>
    </div>
    <button type="button" class="view-tab view-tab-all" aria-pressed="false" aria-controls="panel-overview panel-flow panel-checks panel-reading panel-risks" data-view-all>${escapeHtml(labels.tabAll)}</button>
  </nav>`;

  // Overview: Attention Callout (high risks + discrepancies), else what is left to check
  // Where the analysis did not look, "none detected" alone would read as "there is none".
  const noneDetected = (message: string) =>
    `<p class="muted">${escapeHtml(message)}${
      fullyJudged
        ? ""
        : ` <button type="button" class="link-btn" data-jump-view="overview">${escapeHtml(labels.notAllJudged)} →</button>`
    }</p>`;

  let attentionHtml = "";
  if (attentionRisks.length > 0 || discrepancyCount > 0) {
    // The callout gathers signals from two views, so each item links to the one that lists it.
    const viewDetails = (view: "checks" | "risks") =>
      `<button type="button" class="link-btn" data-jump-view="${view}">${escapeHtml(labels.attentionViewDetails)} →</button>`;
    const highList = attentionRisks
      .map(
        (risk) =>
          `<li class="attention-item attention-high" data-source="${risk.source}">${badge(risk.source, labels)} <strong>${riskText(risk, risk.title)}</strong>${risk.detail !== undefined ? ` — ${riskText(risk, risk.detail)}` : ""} ${viewDetails(risk.view)}</li>`,
      )
      .join("");
    const discList =
      narrative === null
        ? ""
        : [
            ...narrative.discrepancies.unexplainedChanges.map(
              (c) =>
                `<li class="attention-item attention-discrepancy" data-source="ai">${badge("ai", labels)} <strong>${escapeHtml(labels.unexplainedChanges)}:</strong> ${renderInlineCode(c.description)} ${viewDetails("risks")}</li>`,
            ),
            ...narrative.discrepancies.unimplementedClaims.map(
              (c) =>
                `<li class="attention-item attention-discrepancy" data-source="ai">${badge("ai", labels)} <strong>${escapeHtml(labels.unimplementedClaims)}:</strong> ${renderInlineCode(c.description)} ${viewDetails("risks")}</li>`,
            ),
          ].join("");
    attentionHtml = `<section class="card card-attention" id="attention-signals">
      <div class="section-head">
        <h2>${escapeHtml(labels.attentionHeading)}</h2>
      </div>
      <ul class="attention-list">${highList}${discList}</ul>
    </section>`;
  } else {
    const mediumOn = (view: "checks" | "risks") =>
      everySignal.filter((risk) => risk.severity === "medium" && risk.view === view).length;
    const openItems = [
      { label: labels.kpiUncovered, count: verification?.uncovered ?? 0, view: "checks" },
      { label: labels.openWeakened, count: verification?.weakened ?? 0, view: "checks" },
      {
        label: `${labels.openMediumSignals} (${labels.tabChecks})`,
        count: mediumOn("checks"),
        view: "checks",
      },
      {
        label: `${labels.openMediumSignals} (${labels.tabRisks})`,
        count: mediumOn("risks"),
        view: "risks",
      },
    ].filter((item) => item.count > 0);
    if (narrative !== null && openItems.length === 0 && fullyJudged) {
      attentionHtml = `<div class="calm-strip" role="status">${escapeHtml(labels.attentionAllClear)}</div>`;
    } else {
      // Without a narrative nothing judged the behavior, so silence there is not an all-clear.
      const lead =
        narrative === null
          ? labels.attentionFactsOnly
          : openItems.length === 0
            ? labels.attentionNotAllJudged
            : labels.attentionOpenItems;
      const items = openItems
        .map(
          (item) =>
            `<li><button type="button" class="link-btn" data-jump-view="${item.view}" data-open-count="${item.count}">${escapeHtml(item.label)}: ${item.count} →</button></li>`,
        )
        .join("");
      attentionHtml = `<section class="open-strip" id="open-items">
      <p>${escapeHtml(lead)}</p>
      ${items === "" ? "" : `<ul>${items}</ul>`}
    </section>`;
    }
  }

  // Overview: Behavior Summary
  const summarySection =
    narrative === null
      ? ""
      : `<section class="card" id="summary" data-source="ai">
  <div class="section-head">
    <h2>${escapeHtml(labels.summaryHeading)} ${badge("ai", labels)}</h2>
  </div>
  <div class="summary-cards">
    <div class="summary-block">
      <div class="summary-label">${escapeHtml(labels.why)}</div>
      <p>${renderInlineCode(narrative.summary.why)}</p>
    </div>
    <div class="summary-block">
      <div class="summary-label">${escapeHtml(labels.approach)}</div>
      <p>${renderInlineCode(narrative.summary.approach)}</p>
    </div>
    <div class="summary-block summary-block-emphasis">
      <div class="summary-label">${escapeHtml(labels.what)}</div>
      <p>${renderInlineCode(narrative.summary.what)}</p>
    </div>
    <div class="summary-block">
      <div class="summary-label">${escapeHtml(labels.userImpact)}</div>
      <p><strong class="impact-tag ${narrative.summary.userImpact.hasImpact ? "impact-yes" : "impact-no"}">${escapeHtml(narrative.summary.userImpact.hasImpact ? labels.impactYes : labels.impactNo)}</strong> ${renderInlineCode(narrative.summary.userImpact.description)}</p>
    </div>
  </div>
  ${renderEvidenceList(narrative.summary.evidence, labels)}
</section>`;

  // Overview: As-Is -> To-Be Behavior Contrasts
  const asIsToBeSection =
    narrative === null
      ? ""
      : `<section class="card" id="as-is-to-be" data-source="ai">
  <div class="section-head">
    <h2>${escapeHtml(labels.asIsToBeHeading)} ${badge("ai", labels)}</h2>
  </div>
  <div class="comparison-list">
    ${narrative.asIsToBe
      .map(
        (item, idx) => `<article class="comparison-card" data-source="ai">
      <div class="comparison-head">
        <h3 class="comparison-topic"><span>${renderInlineCode(item.topic)}</span></h3>
        ${item.actor !== undefined ? `<span class="actor-pill">${escapeHtml(labels.actorPrefix)}: ${renderInlineCode(item.actor)}</span>` : ""}
      </div>
      <div class="comparison-grid">
        <div class="comparison-pane comparison-as-is">
          <div class="comparison-pane-label">${escapeHtml(labels.asIsLabel)}</div>
          <p>${renderInlineCode(item.asIs)}</p>
        </div>
        <div class="comparison-arrow" aria-hidden="true">→</div>
        <div class="comparison-pane comparison-to-be">
          <div class="comparison-pane-label">${escapeHtml(labels.toBeLabel)}</div>
          <p>${renderInlineCode(item.toBe)}</p>
        </div>
      </div>
      ${renderEvidenceList(item.evidence, labels)}
      ${verification?.behaviors[idx] !== undefined ? renderVerification(verification.behaviors[idx], labels, lang) : ""}
    </article>`,
      )
      .join("\n    ")}
  </div>
</section>`;

  // Overview: Must-Read Quick Preview
  const startingPointsPreviewSection =
    narrative === null || narrative.readingGuide.startingPoints.length === 0
      ? ""
      : `<section class="card" id="starting-points-preview" data-source="ai">
  <div class="section-head">
    <h2>${escapeHtml(labels.startingPoints)} ${badge("ai", labels)}</h2>
    <button type="button" class="link-btn" data-jump-view="reading">${escapeHtml(labels.openReadingGuide)}</button>
  </div>
  <p class="muted hint-text">${escapeHtml(labels.startingPointsHint)}</p>
  <ul class="starting-point-preview-list">
    ${narrative.readingGuide.startingPoints
      .map((item) => {
        const meta = fileByPath.get(item.path);
        const diffHtml = meta ? renderDiffBar(meta.additions, meta.deletions) : "";
        return `<li class="starting-point-preview-item">
      <div class="starting-point-body">
        <div class="starting-point-top">
          <button type="button" class="file-link-btn" data-jump-file="${escapeHtml(item.path)}"><code>${escapeHtml(item.path)}</code></button>
          ${diffHtml}
        </div>
        <p class="starting-point-reason">${renderInlineCode(item.reason)}</p>
      </div>
    </li>`;
      })
      .join("")}
  </ul>
</section>`;

  // Flow & Map View: Structured BehaviorFlow SVG + Interactive Inspector
  let behaviorFlowSection = "";
  if (narrative?.behaviorFlow !== undefined) {
    const flow = narrative.behaviorFlow;
    const svgHtml = renderBehaviorFlowSvg(flow, {
      ariaLabel: `${labels.behaviorFlowHeading}: ${flow.title}`,
      statusLabels: labels.flowStatusLabels,
    });
    const legendHtml = (["unchanged", "added", "changed", "removed"] as const)
      .map(
        (status) =>
          `<span class="legend-item"><span class="legend-swatch swatch-${status}"></span>${escapeHtml(labels.flowStatusLabels[status])}</span>`,
      )
      .join("");
    const inspectorCards = flow.nodes
      .map(
        (
          node,
        ) => `<div class="flow-detail-card" data-node-detail-card="${escapeHtml(node.id)}" hidden>
        <div class="flow-detail-head">
          <strong>${renderInlineCode(node.label)}</strong>
          <span class="status-pill status-pill-${node.status}">${escapeHtml(labels.flowStatusLabels[node.status])}</span>
        </div>
        ${node.detail !== undefined ? `<p>${renderInlineCode(node.detail)}</p>` : ""}
        ${renderEvidenceList(node.evidence ?? [], labels)}
      </div>`,
      )
      .join("");
    const fallbackList = `<details class="flow-fallback-list">
      <summary>${escapeHtml(labels.behaviorFlowAllNodes)} (${flow.nodes.length})</summary>
      <ul>${flow.nodes
        .map(
          (node) =>
            `<li><strong>${renderInlineCode(node.label)}</strong> <span class="status-pill status-pill-${node.status}">${escapeHtml(labels.flowStatusLabels[node.status])}</span>${node.detail !== undefined ? ` — ${renderInlineCode(node.detail)}` : ""}${renderEvidenceList(node.evidence ?? [], labels)}</li>`,
        )
        .join("")}</ul>
    </details>`;

    behaviorFlowSection = `<section class="card" id="behavior-flow" data-source="ai">
  <div class="section-head">
    <h2>${escapeHtml(labels.behaviorFlowHeading)} ${badge("ai", labels)} <span class="kind-pill">${escapeHtml(labels.flowKindLabels[flow.kind])}</span></h2>
  </div>
  <h3 class="flow-title"><span>${renderInlineCode(flow.title)}</span></h3>
  <div class="flow-legend">${legendHtml}</div>
  <div class="svg-viewport">${svgHtml}</div>
  <div class="flow-inspector">
    <p class="muted" data-flow-inspector-hint>${escapeHtml(labels.behaviorFlowInspectorHint)}</p>
    ${inspectorCards}
  </div>
  ${fallbackList}
</section>`;
  }

  // Flow & Map View: Dependency Graph SVG (when available) + Directory Module Heatmap
  const depGraphHtml =
    hasDependencyGraph && facts.dependencyGraph !== undefined
      ? `<div class="dep-graph-block" data-source="fact">
      <h3>${escapeHtml(labels.dependencyGraphHeading)} ${badge("fact", labels)}</h3>
      <div class="svg-viewport">${renderDependencyGraphSvg(facts.dependencyGraph, { ariaLabel: labels.dependencyGraphHeading })}</div>
    </div>`
      : "";

  const moduleGridHtml =
    moduleTiles.length === 0
      ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
      : `<p class="muted hint-text">${escapeHtml(labels.moduleClickHint)}</p>
      <div class="module-grid">
        ${moduleTiles
          .map((tile) => {
            const churn = tile.additions + tile.deletions;
            const pct = Math.max(8, Math.round((churn / maxModuleChurn) * 100));
            return `<button type="button" class="module-tile${tile.hasRisk ? " module-tile-risk" : ""}" data-filter-dir="${escapeHtml(tile.dir)}">
          <div class="module-tile-top">
            <code>${escapeHtml(tile.dir)}</code>
            ${tile.hasRisk ? `<span class="mini-pill mini-pill-risk">${escapeHtml(labels.riskBadgeLabel)}</span>` : ""}
          </div>
          <div class="module-tile-meta">
            <span>${tile.fileCount} ${escapeHtml(labels.moduleFilesUnit)}</span>
            <span>+${tile.additions} / -${tile.deletions}</span>
          </div>
          <div class="module-churn-track" aria-hidden="true"><div class="module-churn-fill" style="width:${pct}%"></div></div>
        </button>`;
          })
          .join("")}
      </div>`;

  const changeMapSection = `<section class="card" id="change-map" data-source="fact">
  <div class="section-head">
    <h2>${escapeHtml(labels.changeMapHeading)} ${badge("fact", labels)}</h2>
  </div>
  ${depGraphHtml}
  <h3>${escapeHtml(labels.changedModules)}</h3>
  ${moduleGridHtml}
</section>`;

  // Reading Guide View
  const summaryByPath = new Map(
    (narrative?.readingGuide.fileSummaries ?? []).map((entry) => [entry.path, entry.summary]),
  );

  const startingPointsFullHtml =
    narrative === null
      ? ""
      : `<div class="subsection" id="starting-point" data-source="ai">
  <h3>${escapeHtml(labels.startingPoints)} ${badge("ai", labels)}</h3>
  <p class="muted hint-text">${escapeHtml(labels.startingPointsHint)}</p>
  ${
    narrative.readingGuide.startingPoints.length === 0
      ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
      : `<ul class="starting-point-cards">${narrative.readingGuide.startingPoints
          .map((item) => {
            const meta = fileByPath.get(item.path);
            const diffHtml = meta ? renderDiffBar(meta.additions, meta.deletions) : "";
            return `<li class="starting-point-card" data-source="ai">
              <div class="starting-point-card-head">
                <button type="button" class="file-link-btn" data-jump-file="${escapeHtml(item.path)}"><code>${escapeHtml(item.path)}</code></button>
                ${diffHtml}
              </div>
              <p class="starting-point-reason">${renderInlineCode(item.reason)}</p>
              ${renderEvidenceList(item.evidence ?? [], labels)}
            </li>`;
          })
          .join("")}</ul>`
  }
</div>`;

  const includedRows = included
    .map((file) => {
      const aiSummary = summaryByPath.get(file.path);
      const isStartingPoint = startingPointPaths.has(file.path);
      const hasRisk = riskPaths.has(file.path);
      const dir = getDirectory(file.path);
      const summaryCell =
        aiSummary !== undefined
          ? `<span data-source="ai">${renderInlineCode(aiSummary)}</span>`
          : `<span class="muted">—</span>`;
      return `<tr data-file-row data-file-path="${escapeHtml(file.path)}" data-file-dir="${escapeHtml(dir)}" data-file-summary="${escapeHtml(aiSummary ?? "")}" data-starting-point="${isStartingPoint ? "true" : "false"}" data-has-risk="${hasRisk ? "true" : "false"}">
        <td>
          <code>${escapeHtml(file.path)}</code>
          ${isStartingPoint ? `<span class="mini-pill mini-pill-priority">${escapeHtml(labels.startingPointBadge)}</span>` : ""}
          ${hasRisk ? `<span class="mini-pill mini-pill-risk">${escapeHtml(labels.riskBadgeLabel)}</span>` : ""}${renderExportChanges(file.exportChanges, labels.exportChangeLabels)}
        </td>
        <td><span class="file-status file-status-${escapeHtml(file.status)}">${escapeHtml(file.status)}</span></td>
        <td>${renderDiffBar(file.additions, file.deletions)}</td>
        <td>${summaryCell}</td>
      </tr>`;
    })
    .join("");

  const excludedHtml =
    excluded.length === 0
      ? `<p class="muted">${escapeHtml(labels.excludedFiles)}: 0</p>`
      : `<details class="excluded-drawer" id="excluded-files" data-source="fact">
    <summary>${escapeHtml(labels.excludedFiles)} (${excluded.length}) ${badge("fact", labels)}</summary>
    <ul class="excluded-list">${excluded
      .map(
        (file) =>
          `<li><code>${escapeHtml(file.path)}</code>${renderExclusion(file.exclusion, labels.exclusionLabels)} <span class="muted">(+${file.additions}/-${file.deletions})</span></li>`,
      )
      .join("")}</ul>
  </details>`;

  const readingGuideSection = `<section class="card" id="reading-guide">
  <div class="section-head">
    <h2>${escapeHtml(labels.readingGuideHeading)} ${badge("fact", labels)}</h2>
  </div>
  ${startingPointsFullHtml}
  <div class="subsection" id="included-files">
    <h3>${escapeHtml(labels.includedFiles)} (${included.length})</h3>
    ${
      included.length === 0
        ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
        : `<div class="toolbar">
      <input type="search" class="search-input" data-file-search placeholder="${escapeHtml(labels.fileSearchPlaceholder)}" aria-label="${escapeHtml(labels.fileSearchPlaceholder)}">
      <div class="filter-group" role="group">
        <button type="button" class="filter-btn is-active" data-file-filter="all">${escapeHtml(labels.filterAll)}</button>
        <button type="button" class="filter-btn" data-file-filter="starting-point">${escapeHtml(labels.filterStartingPoints)}</button>
        <button type="button" class="filter-btn" data-file-filter="risk">${escapeHtml(labels.filterWithRisks)}</button>
      </div>
      <div class="active-dir-chip" data-active-dir-banner hidden>
        <span>${escapeHtml(labels.filterDirPrefix)}: <code data-active-dir-label></code></span>
        <button type="button" class="chip-clear" data-clear-dir>${escapeHtml(labels.clearFilter)} ×</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="file-table">
        <thead>
          <tr>
            <th>${escapeHtml(labels.colFile)}</th>
            <th>${escapeHtml(labels.colStatus)}</th>
            <th>${escapeHtml(labels.colDiff)}</th>
            <th>${escapeHtml(labels.colSummary)}</th>
          </tr>
        </thead>
        <tbody>${includedRows}</tbody>
      </table>
      <p class="muted empty-notice" data-file-empty hidden>${escapeHtml(labels.noMatchingItems)}</p>
    </div>`
    }
  </div>
  ${excludedHtml}
</section>`;

  // Risks & Discrepancies View
  const riskListItems = unifiedRisks
    .map(
      (risk) =>
        `<li class="risk risk-${escapeHtml(risk.severity)}" data-risk-item data-severity="${escapeHtml(risk.severity)}" data-source="${risk.source}">
          <div class="risk-head">
            ${badge(risk.source, labels)}
            <span class="sev-pill sev-${escapeHtml(risk.severity)}">${escapeHtml(risk.severity.toUpperCase())}</span>
            <span class="kind-pill">${escapeHtml(risk.kind)}</span>
            <strong>${riskText(risk, risk.title)}</strong>
          </div>
          ${risk.detail !== undefined ? `<p class="risk-detail">${riskText(risk, risk.detail)}</p>` : ""}
          ${renderEvidenceList(risk.evidence, labels)}
        </li>`,
    )
    .join("");

  const risksSection = `<section class="card" id="risks">
  <div class="section-head">
    <h2>${escapeHtml(labels.risksHeading)} (${unifiedRisks.length})</h2>
  </div>
  ${
    unifiedRisks.length === 0
      ? noneDetected(labels.noRisks)
      : `<div class="toolbar">
    <div class="filter-group" role="group" aria-label="${escapeHtml(labels.riskFilterSeverity)}">
      <span class="filter-label">${escapeHtml(labels.riskFilterSeverity)}:</span>
      <button type="button" class="filter-btn is-active" data-risk-severity-filter="all">${escapeHtml(labels.filterAll)}</button>
      <button type="button" class="filter-btn" data-risk-severity-filter="high">High (${highRisks.length})</button>
      <button type="button" class="filter-btn" data-risk-severity-filter="medium">Medium (${mediumRisks.length})</button>
      <button type="button" class="filter-btn" data-risk-severity-filter="low">Low (${lowRisks.length})</button>
    </div>
    <div class="filter-group" role="group" aria-label="${escapeHtml(labels.riskFilterSource)}">
      <span class="filter-label">${escapeHtml(labels.riskFilterSource)}:</span>
      <button type="button" class="filter-btn is-active" data-risk-source-filter="all">${escapeHtml(labels.filterAll)}</button>
      <button type="button" class="filter-btn" data-risk-source-filter="fact">${escapeHtml(labels.factBadge)} (${groups.risk.length})</button>
      <button type="button" class="filter-btn" data-risk-source-filter="ai">${escapeHtml(labels.aiBadge)} (${narrative?.risks.length ?? 0})</button>
    </div>
  </div>
  <ul class="risk-list">${riskListItems}</ul>
  <p class="muted empty-notice" data-risk-empty hidden>${escapeHtml(labels.noMatchingItems)}</p>`
  }
</section>`;

  const discrepanciesSection =
    narrative === null
      ? ""
      : `<section class="card" id="discrepancies" data-source="ai">
  <div class="section-head">
    <h2>${escapeHtml(labels.discrepanciesHeading)} ${badge("ai", labels)}</h2>
  </div>
  <div class="two-col">
    <div class="discrepancy-col">
      <h3>${escapeHtml(labels.unexplainedChanges)} (${narrative.discrepancies.unexplainedChanges.length})</h3>
      ${
        narrative.discrepancies.unexplainedChanges.length === 0
          ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
          : `<ul class="discrepancy-list">${narrative.discrepancies.unexplainedChanges
              .map(
                (item) =>
                  `<li>${renderInlineCode(item.description)}${renderEvidenceList(item.evidence, labels)}</li>`,
              )
              .join("")}</ul>`
      }
    </div>
    <div class="discrepancy-col">
      <h3>${escapeHtml(labels.unimplementedClaims)} (${narrative.discrepancies.unimplementedClaims.length})</h3>
      ${
        narrative.discrepancies.unimplementedClaims.length === 0
          ? `<p class="muted">${escapeHtml(labels.noneFound)}</p>`
          : `<ul class="discrepancy-list">${narrative.discrepancies.unimplementedClaims
              .map(
                (item) =>
                  `<li>${renderInlineCode(item.description)}${renderEvidenceList(item.evidence, labels)}</li>`,
              )
              .join("")}</ul>`
      }
    </div>
  </div>
</section>`;

  // Checks & Constraints View
  const verificationSection =
    narrative === null || verification === null
      ? ""
      : `<section class="card" id="verification" data-source="ai">
  <div class="section-head-hinted">
    <h2>${escapeHtml(labels.verificationHeading)} ${badge("ai", labels)}</h2>
    <details class="heading-hint">
      <summary aria-label="${escapeHtml(labels.verificationHintName)}"><span class="hint-icon" aria-hidden="true">i</span></summary>
      <p class="muted hint-text">${escapeHtml(labels.verificationHint)}</p>
    </details>
  </div>
  <ul class="verification-list">${narrative.asIsToBe
    .map((item, idx) => {
      const behavior = verification.behaviors[idx];
      return `<li class="verification-item">
      <strong class="comparison-topic">${renderInlineCode(item.topic)}</strong>
      ${behavior !== undefined ? renderVerification(behavior, labels, lang) : ""}
    </li>`;
    })
    .join("")}</ul>
</section>`;

  const renderSignalSection = (
    id: string,
    heading: string,
    empty: string,
    signals: ReadonlyArray<FactRiskSignal>,
  ) => `<section class="card" id="${id}" data-source="fact">
  <div class="section-head">
    <h2>${escapeHtml(heading)} (${signals.length}) ${badge("fact", labels)}</h2>
  </div>
  ${
    signals.length === 0
      ? noneDetected(empty)
      : `<ul class="risk-list">${signals.map((signal) => renderFactSignal(signal, labels, lang)).join("")}</ul>`
  }
</section>`;
  const constraintSection = renderSignalSection(
    "constraint-changes",
    labels.constraintChangesHeading,
    labels.noConstraintChanges,
    groups.constraint,
  );
  const verificationChangesSection = renderSignalSection(
    "verification-changes",
    labels.verificationChangesHeading,
    labels.noVerificationChanges,
    groups.verification,
  );

  const pageTitle = `Behavvy: ${changeRef} — ${changeTitle}`;

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(pageTitle)}</title>
  <style>
    :root {
      --bg: #f4f6fa;
      --card: #ffffff;
      --surface: #f8fafc;
      --fg: #0f172a;
      --muted: #475569;
      --border: #e2e8f0;
      --border-strong: #cbd5e1;
      --accent: #2563eb;
      --accent-soft: #eff6ff;
      --fact-bg: #dbeafe;
      --fact-fg: #1e40af;
      --ai-bg: #ede9fe;
      --ai-fg: #5b21b6;
      --high: #dc2626;
      --high-bg: #fef2f2;
      --med: #d97706;
      --med-bg: #fffbeb;
      --low: #0284c7;
      --low-bg: #f0f9ff;
      --ok: #059669;
      --ok-bg: #ecfdf5;
      --as-is-bg: #fff5f5;
      --as-is-border: #fecaca;
      --as-is-fg: #991b1b;
      --to-be-bg: #f0fdf4;
      --to-be-border: #bbf7d0;
      --to-be-fg: #166534;
      --flow-unchanged-fill: #f8fafc;
      --flow-unchanged-stroke: #94a3b8;
      --flow-added-fill: #ecfdf5;
      --flow-added-stroke: #10b981;
      --flow-changed-fill: #fffbeb;
      --flow-changed-stroke: #f59e0b;
      --flow-removed-fill: #fef2f2;
      --flow-removed-stroke: #ef4444;
      --shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 4px 12px rgba(15, 23, 42, 0.03);
    }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --bg: #0b1120;
        --card: #111827;
        --surface: #1e293b;
        --fg: #f1f5f9;
        --muted: #94a3b8;
        --border: #263247;
        --border-strong: #3b4b66;
        --accent: #60a5fa;
        --accent-soft: #172554;
        --fact-bg: #1e3a8a;
        --fact-fg: #bfdbfe;
        --ai-bg: #3b0764;
        --ai-fg: #e9d5ff;
        --high: #f87171;
        --high-bg: #450a0a;
        --med: #fbbf24;
        --med-bg: #451a03;
        --low: #38bdf8;
        --low-bg: #082f49;
        --ok: #34d399;
        --ok-bg: #022c22;
        --as-is-bg: #2a1215;
        --as-is-border: #7f1d1d;
        --as-is-fg: #fca5a5;
        --to-be-bg: #0c261c;
        --to-be-border: #14532d;
        --to-be-fg: #86efac;
        --flow-unchanged-fill: #1e293b;
        --flow-unchanged-stroke: #64748b;
        --flow-added-fill: #052e16;
        --flow-added-stroke: #34d399;
        --flow-changed-fill: #422006;
        --flow-changed-stroke: #fbbf24;
        --flow-removed-fill: #450a0a;
        --flow-removed-stroke: #f87171;
        --shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
      }
    }
    :root[data-theme="dark"] {
      --bg: #0b1120;
      --card: #111827;
      --surface: #1e293b;
      --fg: #f1f5f9;
      --muted: #94a3b8;
      --border: #263247;
      --border-strong: #3b4b66;
      --accent: #60a5fa;
      --accent-soft: #172554;
      --fact-bg: #1e3a8a;
      --fact-fg: #bfdbfe;
      --ai-bg: #3b0764;
      --ai-fg: #e9d5ff;
      --high: #f87171;
      --high-bg: #450a0a;
      --med: #fbbf24;
      --med-bg: #451a03;
      --low: #38bdf8;
      --low-bg: #082f49;
      --ok: #34d399;
      --ok-bg: #022c22;
      --as-is-bg: #2a1215;
      --as-is-border: #7f1d1d;
      --as-is-fg: #fca5a5;
      --to-be-bg: #0c261c;
      --to-be-border: #14532d;
      --to-be-fg: #86efac;
      --flow-unchanged-fill: #1e293b;
      --flow-unchanged-stroke: #64748b;
      --flow-added-fill: #052e16;
      --flow-added-stroke: #34d399;
      --flow-changed-fill: #422006;
      --flow-changed-stroke: #fbbf24;
      --flow-removed-fill: #450a0a;
      --flow-removed-stroke: #f87171;
      --shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif; background: var(--bg); color: var(--fg); line-height: 1.55; }
    main { max-width: 1120px; margin: 0 auto; padding: 20px 16px 56px; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.87em; }
    button { font: inherit; color: inherit; }

    /* Header & Triage */
    header.board-header { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 20px 22px; margin-bottom: 14px; box-shadow: var(--shadow); }
    .header-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .repo-ref { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .theme-btn { border: 1px solid var(--border); background: var(--surface); border-radius: 8px; padding: 4px 10px; font-size: 0.8rem; cursor: pointer; }
    .theme-btn:hover { border-color: var(--border-strong); }
    header.board-header h1 { margin: 8px 0 6px; font-size: 1.45rem; letter-spacing: -0.01em; line-height: 1.3; }
    .board-headline { margin: 6px 0 12px; font-size: 1rem; color: var(--fg); display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; background: var(--surface); border-left: 3px solid var(--ai-fg); padding: 8px 12px; border-radius: 6px; }
    .meta { display: flex; flex-wrap: wrap; gap: 8px 16px; font-size: 0.83rem; color: var(--muted); }
    .triage-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 14px; }
    .kpi-card { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; cursor: pointer; text-align: left; transition: border-color 0.15s ease, transform 0.15s ease; }
    .kpi-card:hover { border-color: var(--accent); transform: translateY(-1px); }
    .kpi-label { font-size: 0.74rem; color: var(--muted); font-weight: 600; }
    .kpi-value { font-size: 1.15rem; font-weight: 700; }
    .kpi-sub { font-size: 0.85rem; color: var(--muted); font-weight: 500; }
    .kpi-ok { color: var(--ok); }
    .kpi-warn { color: var(--med); }
    .kpi-muted { color: var(--muted); }
    .kpi-pills { display: flex; gap: 6px; flex-wrap: wrap; }

    /* Navigation Tabs */
    .view-nav { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin: 0 0 16px; padding: 4px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); }
    .view-tablist { display: flex; gap: 6px; flex-wrap: wrap; }
    .view-tab { border: 1px solid transparent; background: transparent; padding: 8px 14px; border-radius: 8px; font-size: 0.88rem; font-weight: 600; color: var(--muted); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; transition: background 0.15s ease, color 0.15s ease; }
    .view-tab:hover { color: var(--fg); background: var(--surface); }
    .view-tab.is-active { background: var(--accent); color: #ffffff; }
    .view-tab.is-active .tab-count { background: rgba(255, 255, 255, 0.22); color: #ffffff; }
    .view-tab-all { margin-left: auto; }
    .tab-count { font-size: 0.75rem; padding: 1px 6px; border-radius: 999px; background: var(--surface); color: var(--muted); }
    .view-panel { display: grid; gap: 14px; animation: fadeIn 0.16s ease; }
    html.js-ready .view-panel[hidden] { display: none; }
    @keyframes fadeIn { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
    @media (prefers-reduced-motion: reduce) { .view-panel { animation: none; } .kpi-card { transition: none; } }

    /* Cards & Badges */
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; box-shadow: var(--shadow); }
    .card-attention { border-color: var(--med); background: linear-gradient(180deg, var(--med-bg), var(--card) 90px); }
    .section-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
    .section-head h2, .section-head-hinted h2 { margin: 0; font-size: 1.08rem; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    /* Floated, not flex: the opened text takes the full width below without moving the icon. */
    .section-head-hinted { display: flow-root; margin-bottom: 12px; }
    .section-head-hinted h2 { float: left; max-width: calc(100% - 36px); min-height: 28px; margin-right: 8px; }
    .heading-hint summary { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 50%; list-style: none; cursor: pointer; }
    .heading-hint summary::-webkit-details-marker { display: none; }
    .heading-hint .hint-text { clear: both; margin: 0; padding-top: 8px; }
    .hint-icon { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border: 1.5px solid currentColor; border-radius: 50%; font-size: 0.72rem; font-weight: 700; line-height: 1; color: var(--muted); }
    .heading-hint summary:hover .hint-icon, .heading-hint[open] .hint-icon { color: var(--accent); }
    .card h3 { margin: 14px 0 8px; font-size: 0.96rem; display: flex; align-items: center; gap: 6px; }
    .badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.01em; }
    .badge-fact { background: var(--fact-bg); color: var(--fact-fg); }
    .badge-ai { background: var(--ai-bg); color: var(--ai-fg); }
    .sev-pill { display: inline-block; padding: 2px 7px; border-radius: 6px; font-size: 0.73rem; font-weight: 700; }
    .sev-high { background: var(--high-bg); color: var(--high); border: 1px solid var(--high); }
    .sev-medium { background: var(--med-bg); color: var(--med); border: 1px solid var(--med); }
    .sev-low { background: var(--low-bg); color: var(--low); border: 1px solid var(--low); }
    .kind-pill, .actor-pill, .status-pill, .reason-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.74rem; font-weight: 600; background: var(--surface); border: 1px solid var(--border); color: var(--muted); }
    .actor-pill { background: var(--accent-soft); border-color: var(--border-strong); color: var(--accent); }
    .mini-pill { display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: 999px; font-size: 0.69rem; font-weight: 700; }
    .mini-pill-priority { background: var(--accent-soft); color: var(--accent); }
    .mini-pill-risk { background: var(--high-bg); color: var(--high); }
    .banner-degraded { background: var(--med-bg); border: 1px solid var(--med); color: var(--fg); border-radius: 10px; padding: 12px 16px; margin-bottom: 14px; }
    .calm-strip { background: var(--ok-bg); border: 1px solid var(--ok); color: var(--ok); border-radius: 10px; padding: 9px 14px; font-size: 0.88rem; font-weight: 600; }
    .open-strip { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 9px 14px; font-size: 0.88rem; }
    .open-strip p { margin: 0; }
    .open-strip ul { list-style: none; display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 4px 0 0; padding: 0; }
    #coverage p { margin: 0 0 4px; font-size: 0.9rem; }
    .unjudged-list { list-style: none; margin: 4px 0 0; padding: 0; font-size: 0.88rem; overflow-wrap: anywhere; }
    .unjudged-list ul { margin: 4px 0 0; padding-left: 28px; }
    .link-btn { border: none; background: transparent; color: var(--accent); font-size: 0.85rem; font-weight: 600; cursor: pointer; padding: 2px 4px; }
    .link-btn:hover { text-decoration: underline; }
    .file-link-btn { border: none; background: transparent; color: var(--accent); cursor: pointer; padding: 0; text-align: left; }
    .file-link-btn:hover { text-decoration: underline; }

    /* Attention List */
    .attention-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
    .attention-item { padding: 8px 10px; border-radius: 8px; background: var(--card); border: 1px solid var(--border); font-size: 0.9rem; }
    .attention-high { border-left: 4px solid var(--high); }
    .attention-discrepancy { border-left: 4px solid var(--med); }

    /* Summary Grid */
    .summary-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .summary-block { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
    .summary-block-emphasis { border-color: var(--accent); background: var(--accent-soft); }
    .summary-label { font-size: 0.78rem; font-weight: 700; color: var(--muted); margin-bottom: 4px; }
    .summary-block p { margin: 0; font-size: 0.93rem; }
    .impact-tag { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 0.78rem; margin-right: 6px; }
    .impact-yes { background: var(--med-bg); color: var(--med); }
    .impact-no { background: var(--ok-bg); color: var(--ok); }

    /* As-Is -> To-Be */
    .comparison-list { display: grid; gap: 12px; }
    .comparison-card { border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; background: var(--surface); }
    .comparison-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    .comparison-topic { margin: 0; font-size: 0.98rem; color: var(--fg); }
    .comparison-grid { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 10px; align-items: stretch; }
    .comparison-pane { border-radius: 8px; padding: 10px 12px; border: 1px solid var(--border); border-left-width: 4px; }
    .comparison-pane p { margin: 4px 0 0; font-size: 0.92rem; }
    .comparison-pane-label { font-size: 0.74rem; font-weight: 700; letter-spacing: 0.02em; }
    .comparison-as-is { background: var(--as-is-bg); border-color: var(--as-is-border); }
    .comparison-as-is .comparison-pane-label { color: var(--as-is-fg); }
    .comparison-to-be { background: var(--to-be-bg); border-color: var(--to-be-border); }
    .comparison-to-be .comparison-pane-label { color: var(--to-be-fg); }
    .comparison-arrow { display: flex; align-items: center; justify-content: center; font-size: 1.2rem; font-weight: 700; color: var(--muted); padding: 0 2px; }

    /* Evidence Chips */
    .evidence { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 0.8rem; color: var(--muted); margin-top: 8px; }
    .evidence-label { font-weight: 600; }
    .evidence-chip { border: 1px solid var(--border); background: var(--card); border-radius: 6px; padding: 2px 7px; cursor: pointer; font-size: 0.78rem; color: var(--accent); transition: border-color 0.12s ease, background 0.12s ease; }
    .evidence-chip:hover { border-color: var(--accent); background: var(--accent-soft); }

    /* Must-Read */
    .starting-point-preview-list, .starting-point-cards { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
    .starting-point-preview-item { display: flex; gap: 12px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
    .starting-point-body { flex: 1; min-width: 0; }
    .starting-point-top, .starting-point-card-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .starting-point-reason { margin: 4px 0 0; font-size: 0.91rem; }
    .starting-point-card { padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }

    /* Verification & Constraints */
    .verification { display: grid; gap: 6px; margin-top: 10px; padding: 8px 10px; border: 1px solid var(--border); border-left: 4px solid var(--border); border-radius: 8px; background: var(--card); }
    .verification-uncovered { border-left-color: var(--med); }
    .verification-weakened { border-left-color: var(--high); }
    .verification .evidence { margin-top: 0; }
    .verification-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 0.84rem; font-weight: 700; }
    .verification-pill-uncovered { color: var(--med); }
    .verification-pill-weakened { color: var(--high); }
    .verification-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
    .verification-item { padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
    .weakened-by { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 0.8rem; color: var(--muted); }
    .weakened-signal { display: inline-flex; align-items: center; gap: 4px; color: var(--high); }
    .evidence-chip-static { cursor: default; color: var(--muted); border-style: dashed; }
    .origin-tag { font-size: 0.7rem; font-weight: 600; color: var(--muted); }
    .area-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.74rem; font-weight: 600; background: var(--accent-soft); color: var(--accent); border: 1px solid var(--border-strong); }
    .hard-pill { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 0.74rem; font-weight: 700; background: var(--high); color: #ffffff; }
    .risk.risk-hard { border-color: var(--high); background: var(--high-bg); }

    /* SVG Flow & Dependency Graph */
    .flow-title { margin: 0 0 8px; font-size: 0.98rem; }
    .flow-legend { display: flex; flex-wrap: wrap; gap: 12px; font-size: 0.78rem; color: var(--muted); margin-bottom: 10px; }
    .legend-item { display: inline-flex; align-items: center; gap: 5px; }
    .legend-swatch { width: 12px; height: 12px; border-radius: 3px; border: 2px solid; display: inline-block; }
    .swatch-unchanged { background: var(--flow-unchanged-fill); border-color: var(--flow-unchanged-stroke); }
    .swatch-added { background: var(--flow-added-fill); border-color: var(--flow-added-stroke); }
    .swatch-changed { background: var(--flow-changed-fill); border-color: var(--flow-changed-stroke); }
    .swatch-removed { background: var(--flow-removed-fill); border-color: var(--flow-removed-stroke); }
    .svg-viewport { width: 100%; overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); padding: 8px; }
    .board-svg { display: block; width: 100%; height: auto; max-height: 460px; }
    .flow-node { cursor: pointer; transition: opacity 0.15s ease; }
    .flow-node.is-dimmed, .flow-edge.is-dimmed { opacity: 0.28; }
    .flow-node.is-active .flow-node-rect { stroke-width: 3px; }
    .flow-node-rect { stroke-width: 1.8px; }
    .flow-status-unchanged { fill: var(--flow-unchanged-fill); stroke: var(--flow-unchanged-stroke); }
    .flow-status-added { fill: var(--flow-added-fill); stroke: var(--flow-added-stroke); }
    .flow-status-changed { fill: var(--flow-changed-fill); stroke: var(--flow-changed-stroke); }
    .flow-status-removed { fill: var(--flow-removed-fill); stroke: var(--flow-removed-stroke); }
    .flow-node-status { font-size: 10px; font-weight: 700; stroke: none; fill: var(--muted); }
    .flow-node-status.flow-status-added { fill: var(--ok); }
    .flow-node-status.flow-status-changed { fill: var(--med); }
    .flow-node-status.flow-status-removed { fill: var(--high); }
    .flow-node-evidence-count { font-size: 10px; fill: var(--accent); font-weight: 600; }
    .flow-node-label { font-size: 12.5px; font-weight: 600; fill: var(--fg); }
    .flow-edge-path { fill: none; stroke-width: 2px; transition: opacity 0.15s ease, stroke-width 0.15s ease; }
    .flow-edge.is-active .flow-edge-path { stroke-width: 3px; }
    .flow-edge-unchanged { stroke: var(--flow-unchanged-stroke); }
    .flow-edge-added { stroke: var(--flow-added-stroke); }
    .flow-edge-changed { stroke: var(--flow-changed-stroke); }
    .flow-edge-removed { stroke: var(--flow-removed-stroke); stroke-dasharray: 5 3; }
    .flow-arrow-unchanged { fill: var(--flow-unchanged-stroke); }
    .flow-arrow-added { fill: var(--flow-added-stroke); }
    .flow-arrow-changed { fill: var(--flow-changed-stroke); }
    .flow-arrow-removed { fill: var(--flow-removed-stroke); }
    .flow-edge-pill { fill: var(--card); stroke: var(--border); stroke-width: 1px; }
    .flow-edge-label { font-size: 11px; fill: var(--muted); font-weight: 600; }
    .seq-lifeline { stroke: var(--border-strong); stroke-width: 1.5px; stroke-dasharray: 5 4; }
    .flow-inspector { margin-top: 10px; padding: 10px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
    .flow-detail-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .flow-detail-card p { margin: 6px 0 0; font-size: 0.9rem; }
    .status-pill-added { color: var(--ok); border-color: var(--ok); background: var(--ok-bg); }
    .status-pill-changed { color: var(--med); border-color: var(--med); background: var(--med-bg); }
    .status-pill-removed { color: var(--high); border-color: var(--high); background: var(--high-bg); }
    .flow-fallback-list { margin-top: 10px; font-size: 0.86rem; }
    .dep-node { cursor: pointer; }
    .dep-node-rect { stroke-width: 1.6px; }
    .dep-node-changed .dep-node-rect { fill: var(--accent-soft); stroke: var(--accent); }
    .dep-node-unchanged .dep-node-rect { fill: var(--surface); stroke: var(--border-strong); }
    .dep-node-label { font-size: 12px; fill: var(--fg); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .dep-edge-path { fill: none; stroke: var(--border-strong); stroke-width: 1.6px; }

    /* Module Impact Grid */
    .hint-text { font-size: 0.83rem; margin: 0 0 10px; }
    .module-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
    .module-tile { display: flex; flex-direction: column; gap: 6px; padding: 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); cursor: pointer; text-align: left; transition: border-color 0.15s ease; }
    .module-tile:hover { border-color: var(--accent); }
    .module-tile-risk { border-left: 4px solid var(--high); }
    .module-tile-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; width: 100%; }
    .module-tile-meta { display: flex; justify-content: space-between; font-size: 0.8rem; color: var(--muted); width: 100%; }
    .module-churn-track { width: 100%; height: 6px; border-radius: 999px; background: var(--border); overflow: hidden; }
    .module-churn-fill { height: 100%; background: var(--accent); border-radius: 999px; }

    /* Filters, Tables & Diff Bars */
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 12px; }
    .search-input { flex: 1 1 220px; padding: 7px 11px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--fg); font-size: 0.88rem; }
    .filter-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    .filter-label { font-size: 0.8rem; color: var(--muted); font-weight: 600; margin-right: 2px; }
    .filter-btn { border: 1px solid var(--border); background: var(--surface); padding: 4px 10px; border-radius: 999px; font-size: 0.8rem; cursor: pointer; color: var(--muted); }
    .filter-btn.is-active { background: var(--accent); border-color: var(--accent); color: #ffffff; font-weight: 600; }
    .active-dir-chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; background: var(--accent-soft); border: 1px solid var(--accent); font-size: 0.8rem; }
    .chip-clear { border: none; background: transparent; color: var(--accent); cursor: pointer; font-weight: 700; padding: 0; }
    .table-wrap { overflow-x: auto; }
    .file-table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    .file-table th { text-align: left; font-size: 0.76rem; color: var(--muted); padding: 6px 8px; border-bottom: 1px solid var(--border-strong); }
    .file-table td { border-top: 1px solid var(--border); padding: 8px; vertical-align: top; }
    .file-table tr.is-highlighted { animation: rowPulse 1.8s ease; }
    @keyframes rowPulse { 0% { background: var(--accent-soft); } 70% { background: var(--accent-soft); } 100% { background: transparent; } }
    .export-changes { list-style: none; margin: 4px 0 0; padding: 0; font-size: 0.8rem; color: var(--muted); overflow-wrap: anywhere; }
    .file-status { display: inline-block; padding: 1px 7px; border-radius: 6px; font-size: 0.74rem; font-weight: 600; background: var(--surface); border: 1px solid var(--border); }
    .file-status-added { color: var(--ok); border-color: var(--ok); }
    .file-status-deleted { color: var(--high); border-color: var(--high); }
    .diff-stat { display: inline-flex; align-items: center; gap: 5px; font-size: 0.8rem; white-space: nowrap; }
    .diff-add { color: var(--ok); font-weight: 600; }
    .diff-del { color: var(--high); font-weight: 600; }
    .diff-zero { color: var(--muted); }
    .diff-bar { display: inline-flex; width: 42px; height: 6px; border-radius: 999px; overflow: hidden; background: var(--border); }
    .diff-bar-add { background: var(--ok); height: 100%; }
    .diff-bar-del { background: var(--high); height: 100%; }
    .excluded-drawer { margin-top: 14px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
    .excluded-drawer summary { cursor: pointer; font-weight: 600; font-size: 0.88rem; }
    .excluded-list { margin: 8px 0 0; padding-left: 18px; display: grid; gap: 4px; font-size: 0.85rem; }

    /* Risks & Discrepancies */
    .risk-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
    .risk { padding: 12px 14px; border: 1px solid var(--border); border-left: 4px solid var(--border); background: var(--surface); border-radius: 8px; }
    .risk-high { border-left-color: var(--high); }
    .risk-medium { border-left-color: var(--med); }
    .risk-low { border-left-color: var(--low); }
    .risk-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .risk-detail { margin: 6px 0 0; font-size: 0.9rem; }
    .two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
    .discrepancy-col { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
    .discrepancy-col h3 { margin-top: 0; }
    .discrepancy-list { margin: 0; padding-left: 18px; display: grid; gap: 8px; font-size: 0.9rem; }
    .muted { color: var(--muted); }
    .empty-notice { padding: 12px; text-align: center; }

    @media (max-width: 760px) {
      .triage-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .summary-cards { grid-template-columns: 1fr; }
      .comparison-grid { grid-template-columns: 1fr; }
      .comparison-arrow { transform: rotate(90deg); padding: 2px 0; }
      .view-tab-all { margin-left: 0; }
    }
    @media print {
      .view-nav, .toolbar, .theme-btn { display: none !important; }
      html.js-ready .view-panel[hidden] { display: grid !important; }
      .card { box-shadow: none; break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header class="board-header" data-source="fact">
      <div class="header-top">
        <div class="repo-ref">${badge("fact", labels)} <code>${escapeHtml(changeRef)}</code></div>
        <button type="button" class="theme-btn" data-theme-toggle>${escapeHtml(labels.themeToggle)}</button>
      </div>
      <h1>${titleHtml}</h1>
      ${headlineHtml}
      <div class="meta">
        <span>${escapeHtml(labels.commitsRange)}: <code>${escapeHtml(change.baseSha)}…${escapeHtml(change.headSha)}</code></span>
        <span>${escapeHtml(labels.generatedAt)}: <code>${escapeHtml(board.generatedAt)}</code></span>
        <span>${escapeHtml(labels.generation)}: <code>${escapeHtml(generationText)}</code></span>
        <span>+${facts.stats.totalAdditions} / -${facts.stats.totalDeletions} (${facts.stats.includedFiles}/${facts.stats.totalFiles})</span>${latestHtml}
      </div>
      ${triageBarHtml}
    </header>
    ${degradedBanner}
    ${viewTabsHtml}
    <div class="view-panel" id="panel-overview" data-view-panel="overview" role="tabpanel" aria-labelledby="tab-overview">
      ${attentionHtml}
      ${renderCoverage(facts.coverage, labels.coverageLabels, badge("fact", labels))}
      ${summarySection}
      ${asIsToBeSection}
      ${startingPointsPreviewSection}
    </div>
    <div class="view-panel" id="panel-flow" data-view-panel="flow" role="tabpanel" aria-labelledby="tab-flow">
      ${behaviorFlowSection}
      ${changeMapSection}
    </div>
    <div class="view-panel" id="panel-checks" data-view-panel="checks" role="tabpanel" aria-labelledby="tab-checks">
      ${verificationSection}
      ${verificationChangesSection}
      ${constraintSection}
    </div>
    <div class="view-panel" id="panel-reading" data-view-panel="reading" role="tabpanel" aria-labelledby="tab-reading">
      ${readingGuideSection}
    </div>
    <div class="view-panel" id="panel-risks" data-view-panel="risks" role="tabpanel" aria-labelledby="tab-risks">
      ${risksSection}
      ${discrepanciesSection}
    </div>
  </main>
  <script>${CLIENT_SCRIPT}</script>
</body>
</html>
`;
}

export async function renderAndSaveBoard(
  options: RenderAndSaveBoardOptions,
): Promise<RenderAndSaveBoardResult> {
  const board = buildBoard(options);
  const html = renderBoardHtml(board, {
    ...(options.language !== undefined ? { language: options.language } : {}),
  });
  const paths = await options.store.saveBoard(boardKeyOf(board.facts.change), board, html);
  return { board, html, ...paths };
}
