/**
 * Justification-Driven ATMS DAG Structures & Project Decision Ledger Store
 *
 * Defines the canonical JSON-serializable node structures for the Assumption-based
 * Truth Maintenance System (`ELIXENT-ARCH-02` §2 & §5), deep-clone normalization
 * utilities, and pure in-memory ledger adapter stubs.
 *
 * Architectural Invariants:
 * 1. JSON-Serializable State: Uses plain records and arrays (no `Map`, `Set`, or `BigInt`)
 *    for lossless serialization across LangGraph checkpointers.
 * 2. Sentinel Isolation: System-reserved rows (`isSystemReservedDecisionId`, such as
 *    `__PROJECT_TAXONOMY__`) are strictly excluded from `masterLedger` DAG operations.
 * 3. Client/Server Boundary Isolation: Contains zero `@/server/*` or `drizzle-orm` imports
 *    so ATMS DAG structures remain safe across client and shared runtimes.
 */

import {
  isSystemReservedDecisionId,
  type ProjectTaxonomyState,
} from "@/core/agent/taxonomy/predefined-tags";

export { isSystemReservedDecisionId, type ProjectTaxonomyState };

export interface EvaluatedAlternativeRecord {
  optionKey: string;
  neutralSummary: string;
  rationaleAndPremises: string;
  technicalConstraints?: string[];
  normalizedProbability?: number;
}

export type ATMSDecisionStatus = "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE";

export type ATMSImpactTier = "CORE_ARCHITECTURAL" | "PERIPHERAL";

export type DecisionLifecycleStatus = "IN" | "STALE" | "OUT" | "SUPERSEDED";

export type DecisionEdgeStrength = "HARD_PREREQUISITE" | "SOFT_ALIGNMENT";

export type DecisionEdgeSource =
  | "USER_EXPLICIT_HITL"
  | "SYSTEM1_RELATIONAL_LINKER"
  | "CYCLE_GUARD_DOWNGRADE";

export interface AnchoredSectionTarget {
  fileId: string;
  headingSlug: string;
  relativePath?: string;
  ownBodyHash?: string;
}

export type ATMSSectionTarget = AnchoredSectionTarget;

export type DecisionProvenance =
  | "USER_EXPLICIT_HITL"
  | "SYSTEM1_PRIMARY_DIRECT"
  | "SYSTEM1_ESCALATED_DIRECT"
  | "SYSTEM1_CONSERVATIVE"
  | "SYSTEM1_DIRECT_APS"
  | "SYSTEM2_ESCALATED_APS";

/**
 * Positive-only Horn justification (inList only; strictly no outList).
 */
export interface PositiveJustification {
  readonly justificationId: string;
  readonly inList: readonly string[];
  readonly evidenceRefs: readonly string[];
  readonly createdAt: string;
}

export interface NogoodParticipant {
  readonly decisionId: string;
  readonly optionKey: string;
}

export type ScopedSemanticNogoodStatus =
  | "ACTIVE"
  | "RESOLVED_BY_BRIDGE"
  | "OVERRIDDEN_BY_HITL";

export type ScopedSemanticNogoodSource =
  | "USER_EXPLICIT_HITL"
  | "VERIFIED_RELATIONAL_CONFLICT";

export interface ScopedSemanticNogood {
  readonly nogoodId: string;
  readonly conflictingAssignments: readonly NogoodParticipant[];
  readonly conflictPrinciple: string;
  readonly conceptTags: readonly string[];
  readonly status: ScopedSemanticNogoodStatus;
  readonly resolvedByDecisionId?: string;
  readonly source: ScopedSemanticNogoodSource;
  readonly confidence: number;
  readonly rationale: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
}

export interface ChangeWeightBreakdown {
  total: number;
  baseTotal?: number;
  effectiveTotal?: number;
  structural: number;
  provenance: number;
  topology: number;
  surface: number;
  grounding?: number;
  empirical?: number;
}

export type DecisionEdgeRelation = "DEPENDS_ON" | "REFINES" | "OVERRIDES";

export interface DirectedDecisionEdge {
  edgeId: string;
  sourceDecisionId: string;
  targetDecisionId: string;
  relation: DecisionEdgeRelation;
  edgeStrength?: DecisionEdgeStrength;
  confidence?: number;
  justification?: string;
  source?: DecisionEdgeSource;
  cycleGuardDowngraded?: boolean;
  createdAt?: string;
}

export interface DecisionGraphNode {
  decisionId: string;
  topicSlug: string;
  questionPrompt: string;
  conceptTags: string[];
  selectedOptionKey: string;
  selectionRationale: string;
  runnerUpOptionKey: string | null;
  evaluatedAlternatives: EvaluatedAlternativeRecord[];
  status: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE";
  lifecycleStatus: DecisionLifecycleStatus;
  impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL";
  isLoadBearing: boolean;
  dependsOn: string[];
  dependedBy: string[];
  affectedSections: AnchoredSectionTarget[];
  justification?: PositiveJustification;
  alternativeJustifications?: PositiveJustification[];
  supersededByDecisionId?: string | null;
  updatedAt?: Date | string;
  provenance?: DecisionProvenance;
  evaluatedByModelId?: string;
  couplingLevel?: number;
  rollbackCost?: number;
  dominanceMargin?: number;
  evidenceGrounding?: number;
  changeWeight?: ChangeWeightBreakdown;
  confirmationCount?: number;
  semanticDrift?: boolean;
  driftResolvedAt?: string;
  evidenceRefs?: Array<{ fileId: string; headingSlug: string; excerpt?: string }>;
  createdAt?: string;
}

export type ATMSDecisionNode = DecisionGraphNode;

export interface DecisionLedgerDocument {
  schemaVersion: "2.1.0" | "2.0.0";
  workspaceId: string;
  updatedAt: string;
  taxonomy: ProjectTaxonomyState | null;
  nodes: Record<string, DecisionGraphNode>;
  edges: DirectedDecisionEdge[];
  nogoods?: ScopedSemanticNogood[];
  decisions?: Record<string, DecisionGraphNode>;
}

export const LEDGER_MAX_PRE_BASE64_BYTES = 3.75 * 1024 * 1024;
export const LEDGER_SHARD_TRIGGER_MIN_NODES = 1200;
export const LEDGER_SHARD_TRIGGER_MAX_NODES = 1500;

const VALID_LIFECYCLE_STATUSES = new Set<DecisionLifecycleStatus>([
  "IN",
  "STALE",
  "OUT",
  "SUPERSEDED",
]);

export function isDecisionNodeActive(
  node: Pick<DecisionGraphNode, "lifecycleStatus"> | null | undefined,
): boolean {
  if (!node) return false;
  return (node.lifecycleStatus ?? "IN") === "IN";
}

export function isActiveStructuralEdge(
  edge: DirectedDecisionEdge | null | undefined,
): boolean {
  if (!edge) return false;
  if (edge.relation !== "DEPENDS_ON" && edge.relation !== "REFINES") {
    return false;
  }
  if (edge.cycleGuardDowngraded === true || edge.source === "CYCLE_GUARD_DOWNGRADE") {
    return false;
  }
  return true;
}

function normalizeUniqueStrings(entries: readonly string[]): string[] {
  // Cases: empty array / whitespace-only strings / duplicate values / valid entries
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const entry of entries) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }

  return normalized;
}

function normalizeDecisionReferences(decisionIds: readonly string[]): string[] {
  // Filters out system-reserved sentinels so infrastructure metadata never enters DAG edges.
  return normalizeUniqueStrings(decisionIds).filter(
    (id) => !isSystemReservedDecisionId(id),
  );
}

function normalizeSectionTargets(
  sections: ReadonlyArray<AnchoredSectionTarget>,
): AnchoredSectionTarget[] {
  // Cases: empty array / blank fileId or headingSlug / duplicate (fileId, headingSlug) pairs
  if (!Array.isArray(sections) || sections.length === 0) {
    return [];
  }

  const seenPairs = new Map<string, number>();
  const normalized: AnchoredSectionTarget[] = [];

  for (const section of sections) {
    if (!section || typeof section !== "object") continue;
    const fileId = typeof section.fileId === "string" ? section.fileId.trim() : "";
    const headingSlug =
      typeof section.headingSlug === "string" ? section.headingSlug.trim() : "";
    if (fileId.length === 0 || headingSlug.length === 0) continue;

    const relativePath =
      typeof section.relativePath === "string" && section.relativePath.trim().length > 0
        ? section.relativePath.trim()
        : undefined;
    const ownBodyHash =
      typeof section.ownBodyHash === "string" && section.ownBodyHash.trim().length > 0
        ? section.ownBodyHash.trim()
        : undefined;

    // NUL delimiter prevents ambiguity when fileId or headingSlug contains '#' or ':'.
    const compositeKey = `${fileId}\u0000${headingSlug}`;
    const existingIndex = seenPairs.get(compositeKey);
    if (existingIndex === undefined) {
      seenPairs.set(compositeKey, normalized.length);
      normalized.push({
        fileId,
        headingSlug,
        ...(relativePath !== undefined ? { relativePath } : {}),
        ...(ownBodyHash !== undefined ? { ownBodyHash } : {}),
      });
    } else {
      const existing = normalized[existingIndex]!;
      if (existing.relativePath === undefined && relativePath !== undefined) {
        existing.relativePath = relativePath;
      }
      if (existing.ownBodyHash === undefined && ownBodyHash !== undefined) {
        existing.ownBodyHash = ownBodyHash;
      }
    }
  }

  return normalized;
}

function cloneEvaluatedAlternatives(
  alternatives: readonly EvaluatedAlternativeRecord[],
): EvaluatedAlternativeRecord[] {
  if (!Array.isArray(alternatives) || alternatives.length === 0) {
    return [];
  }

  return alternatives.map((alternative) => ({
    optionKey: alternative.optionKey,
    neutralSummary: alternative.neutralSummary,
    rationaleAndPremises:
      typeof alternative.rationaleAndPremises === "string"
        ? alternative.rationaleAndPremises
        : "",
    ...(Array.isArray(alternative.technicalConstraints)
      ? { technicalConstraints: normalizeUniqueStrings(alternative.technicalConstraints) }
      : {}),
    ...(typeof alternative.normalizedProbability === "number"
      ? { normalizedProbability: alternative.normalizedProbability }
      : {}),
  }));
}

function cloneOptionalTimestamp(
  timestamp: Date | string | undefined,
): Date | string | undefined {
  if (timestamp instanceof Date) {
    return new Date(timestamp.getTime());
  }
  return typeof timestamp === "string" ? timestamp : undefined;
}

function normalizeRunnerUpKey(runnerUpOptionKey: string | null | undefined): string | null {
  if (typeof runnerUpOptionKey !== "string") {
    return null;
  }
  const trimmed = runnerUpOptionKey.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeLifecycleStatus(
  status: DecisionLifecycleStatus | undefined,
): DecisionLifecycleStatus {
  return status && VALID_LIFECYCLE_STATUSES.has(status) ? status : "IN";
}

function normalizeDecisionProvenance(
  provenance: DecisionProvenance | undefined,
): DecisionProvenance | undefined {
  if (provenance === "SYSTEM1_DIRECT_APS") {
    return "SYSTEM1_PRIMARY_DIRECT";
  }
  if (provenance === "SYSTEM2_ESCALATED_APS") {
    return "SYSTEM1_ESCALATED_DIRECT";
  }
  return provenance;
}

function clonePositiveJustification(
  justification: PositiveJustification | undefined,
): PositiveJustification | undefined {
  if (!justification || typeof justification !== "object") return undefined;
  const justificationId =
    typeof justification.justificationId === "string"
      ? justification.justificationId.trim()
      : "";
  const createdAt =
    typeof justification.createdAt === "string" ? justification.createdAt : "";
  return {
    justificationId,
    inList: normalizeDecisionReferences(justification.inList ?? []),
    evidenceRefs: normalizeUniqueStrings(justification.evidenceRefs ?? []),
    createdAt,
  };
}

function cloneChangeWeight(
  weight: ChangeWeightBreakdown | undefined,
): ChangeWeightBreakdown | undefined {
  if (!weight || typeof weight !== "object") return undefined;
  return {
    total: weight.total,
    ...(typeof weight.baseTotal === "number" ? { baseTotal: weight.baseTotal } : {}),
    ...(typeof weight.effectiveTotal === "number"
      ? { effectiveTotal: weight.effectiveTotal }
      : {}),
    structural: weight.structural,
    provenance: weight.provenance,
    topology: weight.topology,
    surface: weight.surface,
    ...(typeof weight.grounding === "number" ? { grounding: weight.grounding } : {}),
    ...(typeof weight.empirical === "number" ? { empirical: weight.empirical } : {}),
  };
}

function cloneEvidenceRefs(
  refs: ReadonlyArray<{ fileId: string; headingSlug: string; excerpt?: string }> | undefined,
): Array<{ fileId: string; headingSlug: string; excerpt?: string }> | undefined {
  if (!Array.isArray(refs)) return undefined;
  return refs
    .filter((ref) => ref && typeof ref.fileId === "string" && typeof ref.headingSlug === "string")
    .map((ref) => ({
      fileId: ref.fileId.trim(),
      headingSlug: ref.headingSlug.trim(),
      ...(typeof ref.excerpt === "string" ? { excerpt: ref.excerpt } : {}),
    }))
    .filter((ref) => ref.fileId.length > 0 && ref.headingSlug.length > 0);
}

/**
 * Deep-clones an `ATMSDecisionNode` and normalizes/deduplicates its array fields
 * so callers never share mutable array or nested record references.
 */
export function cloneATMSDecisionNode(node: ATMSDecisionNode): ATMSDecisionNode {
  const clonedTimestamp = cloneOptionalTimestamp(node.updatedAt);
  const clonedWeight = cloneChangeWeight(node.changeWeight);
  const clonedEvidenceRefs = cloneEvidenceRefs(node.evidenceRefs);
  const clonedJustification = clonePositiveJustification(node.justification);
  const clonedAlternativeJustifications = Array.isArray(node.alternativeJustifications)
    ? node.alternativeJustifications
        .map(clonePositiveJustification)
        .filter((j): j is PositiveJustification => j !== undefined)
    : [];

  return {
    decisionId: node.decisionId.trim(),
    topicSlug: node.topicSlug.trim(),
    questionPrompt: node.questionPrompt,
    conceptTags: normalizeUniqueStrings(node.conceptTags),
    selectedOptionKey: node.selectedOptionKey.trim(),
    selectionRationale: node.selectionRationale,
    runnerUpOptionKey: normalizeRunnerUpKey(node.runnerUpOptionKey),
    evaluatedAlternatives: cloneEvaluatedAlternatives(node.evaluatedAlternatives),
    status: node.status,
    lifecycleStatus: normalizeLifecycleStatus(node.lifecycleStatus),
    impactTier: node.impactTier,
    isLoadBearing: Boolean(node.isLoadBearing),
    dependsOn: normalizeDecisionReferences(node.dependsOn),
    dependedBy: normalizeDecisionReferences(node.dependedBy),
    affectedSections: normalizeSectionTargets(node.affectedSections),
    ...(clonedJustification !== undefined ? { justification: clonedJustification } : {}),
    ...(clonedAlternativeJustifications.length > 0
      ? { alternativeJustifications: clonedAlternativeJustifications }
      : {}),
    ...(node.supersededByDecisionId !== undefined
      ? { supersededByDecisionId: node.supersededByDecisionId }
      : {}),
    ...(clonedTimestamp !== undefined ? { updatedAt: clonedTimestamp } : {}),
    ...(node.provenance !== undefined ? { provenance: node.provenance } : {}),
    ...(typeof node.evaluatedByModelId === "string" &&
    node.evaluatedByModelId.trim().length > 0
      ? { evaluatedByModelId: node.evaluatedByModelId.trim() }
      : {}),
    ...(typeof node.couplingLevel === "number" ? { couplingLevel: node.couplingLevel } : {}),
    ...(typeof node.rollbackCost === "number" ? { rollbackCost: node.rollbackCost } : {}),
    ...(typeof node.dominanceMargin === "number" ? { dominanceMargin: node.dominanceMargin } : {}),
    ...(typeof node.evidenceGrounding === "number"
      ? { evidenceGrounding: node.evidenceGrounding }
      : {}),
    ...(clonedWeight !== undefined ? { changeWeight: clonedWeight } : {}),
    ...(typeof node.confirmationCount === "number"
      ? { confirmationCount: node.confirmationCount }
      : {}),
    ...(typeof node.semanticDrift === "boolean"
      ? { semanticDrift: node.semanticDrift }
      : {}),
    ...(typeof node.driftResolvedAt === "string"
      ? { driftResolvedAt: node.driftResolvedAt }
      : {}),
    ...(clonedEvidenceRefs !== undefined ? { evidenceRefs: clonedEvidenceRefs } : {}),
    ...(typeof node.createdAt === "string" ? { createdAt: node.createdAt } : {}),
  };
}

/**
 * Deep-clones all active decision nodes in `masterLedger` while strictly excluding
 * any key or `node.decisionId` matching `isSystemReservedDecisionId`.
 */
export function cloneMasterLedger(
  masterLedger: Record<string, ATMSDecisionNode>,
): Record<string, ATMSDecisionNode> {
  if (!masterLedger || typeof masterLedger !== "object" || Array.isArray(masterLedger)) {
    return {};
  }

  const clonedLedger: Record<string, ATMSDecisionNode> = {};

  for (const [rawKey, node] of Object.entries(masterLedger)) {
    if (!node || typeof node !== "object") continue;

    const trimmedKey = rawKey.trim();
    const trimmedNodeId =
      typeof node.decisionId === "string" ? node.decisionId.trim() : "";

    if (
      isSystemReservedDecisionId(trimmedKey) ||
      isSystemReservedDecisionId(trimmedNodeId)
    ) {
      continue;
    }

    const effectiveDecisionId = trimmedNodeId || trimmedKey;
    if (effectiveDecisionId.length === 0) continue;

    clonedLedger[effectiveDecisionId] = cloneATMSDecisionNode({
      ...node,
      decisionId: effectiveDecisionId,
    });
  }

  return clonedLedger;
}

// ============================================================================
// DecisionLedgerDocument v2.1 Integrity, Provider Bridge & Graph Queries
// ============================================================================

function cloneDirectedEdge(edge: DirectedDecisionEdge): DirectedDecisionEdge {
  return {
    edgeId: edge.edgeId.trim(),
    sourceDecisionId: edge.sourceDecisionId.trim(),
    targetDecisionId: edge.targetDecisionId.trim(),
    relation: edge.relation,
    ...(edge.edgeStrength !== undefined ? { edgeStrength: edge.edgeStrength } : {}),
    ...(typeof edge.confidence === "number" ? { confidence: edge.confidence } : {}),
    ...(typeof edge.justification === "string" ? { justification: edge.justification } : {}),
    ...(edge.source !== undefined ? { source: edge.source } : {}),
    ...(typeof edge.cycleGuardDowngraded === "boolean"
      ? { cycleGuardDowngraded: edge.cycleGuardDowngraded }
      : {}),
    ...(typeof edge.createdAt === "string" ? { createdAt: edge.createdAt } : {}),
  };
}

function normalizeNogoods(
  nogoods: readonly ScopedSemanticNogood[] | undefined,
): ScopedSemanticNogood[] {
  if (!Array.isArray(nogoods) || nogoods.length === 0) {
    return [];
  }

  const normalized: ScopedSemanticNogood[] = [];
  const seenIds = new Set<string>();

  for (const nogood of nogoods) {
    if (!nogood || typeof nogood !== "object") continue;
    const nogoodId = typeof nogood.nogoodId === "string" ? nogood.nogoodId.trim() : "";
    if (!nogoodId || seenIds.has(nogoodId)) continue;

    const participantsRaw = Array.isArray(nogood.conflictingAssignments)
      ? nogood.conflictingAssignments
      : [];
    const participants: NogoodParticipant[] = [];
    const distinctDecisionIds = new Set<string>();
    for (const participant of participantsRaw) {
      if (!participant || typeof participant !== "object") continue;
      const decisionId =
        typeof participant.decisionId === "string" ? participant.decisionId.trim() : "";
      const optionKey =
        typeof participant.optionKey === "string" ? participant.optionKey.trim() : "";
      if (!decisionId || !optionKey || isSystemReservedDecisionId(decisionId)) continue;
      if (distinctDecisionIds.has(decisionId)) continue;
      distinctDecisionIds.add(decisionId);
      participants.push({ decisionId, optionKey });
    }

    if (participants.length < 2 || participants.length > 3) continue;
    if (
      nogood.source === "VERIFIED_RELATIONAL_CONFLICT" &&
      (typeof nogood.confidence !== "number" || nogood.confidence < 0.9)
    ) {
      continue;
    }
    if (
      nogood.status === "RESOLVED_BY_BRIDGE" &&
      (typeof nogood.resolvedByDecisionId !== "string" ||
        nogood.resolvedByDecisionId.trim().length === 0)
    ) {
      continue;
    }

    seenIds.add(nogoodId);
    normalized.push({
      nogoodId,
      conflictingAssignments: participants,
      conflictPrinciple:
        typeof nogood.conflictPrinciple === "string" ? nogood.conflictPrinciple : "",
      conceptTags: normalizeUniqueStrings(nogood.conceptTags ?? []),
      status: nogood.status,
      ...(typeof nogood.resolvedByDecisionId === "string" &&
      nogood.resolvedByDecisionId.trim().length > 0
        ? { resolvedByDecisionId: nogood.resolvedByDecisionId.trim() }
        : {}),
      source: nogood.source,
      confidence: typeof nogood.confidence === "number" ? nogood.confidence : 1,
      rationale: typeof nogood.rationale === "string" ? nogood.rationale : "",
      createdAt: typeof nogood.createdAt === "string" ? nogood.createdAt : "",
      ...(typeof nogood.updatedAt === "string" ? { updatedAt: nogood.updatedAt } : {}),
    });
  }

  return normalized;
}

function buildEdgeKey(sourceId: string, targetId: string, relation: DecisionEdgeRelation): string {
  return `${sourceId}\u0000${targetId}\u0000${relation}`;
}

/**
 * Verifies that the directed dependency graph defined by `nodes` and `edges`
 * contains no cycles using 3-color DFS (`0 = unvisited`, `1 = visiting`, `2 = visited`).
 * Throws an Error naming the cycle path if a cycle is detected.
 */
export function assertAcyclicDecisionGraph(
  nodes: Record<string, DecisionGraphNode>,
  edges: ReadonlyArray<DirectedDecisionEdge> = [],
): void {
  const adjacency = new Map<string, Set<string>>();

  const addNeighbor = (from: string, to: string): void => {
    if (!from || !to || isSystemReservedDecisionId(from) || isSystemReservedDecisionId(to)) {
      return;
    }
    let neighbors = adjacency.get(from);
    if (!neighbors) {
      neighbors = new Set<string>();
      adjacency.set(from, neighbors);
    }
    neighbors.add(to);
  };

  for (const [rawId, node] of Object.entries(nodes)) {
    if (!node || isSystemReservedDecisionId(rawId)) continue;
    const nodeId = node.decisionId.trim() || rawId.trim();
    if (isSystemReservedDecisionId(nodeId)) continue;
    if (!adjacency.has(nodeId)) {
      adjacency.set(nodeId, new Set<string>());
    }
    for (const depId of node.dependsOn ?? []) {
      addNeighbor(nodeId, depId.trim());
    }
  }

  for (const edge of edges) {
    if (!edge || !isActiveStructuralEdge(edge)) continue;
    addNeighbor(edge.sourceDecisionId.trim(), edge.targetDecisionId.trim());
  }

  // 0 = unvisited, 1 = visiting, 2 = visited
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const dfs = (current: string): void => {
    color.set(current, 1);
    stack.push(current);

    const neighbors = adjacency.get(current);
    if (neighbors) {
      for (const next of neighbors) {
        const nextColor = color.get(next) ?? 0;
        if (nextColor === 1) {
          const cycleStart = stack.indexOf(next);
          const cyclePath = [...stack.slice(cycleStart), next].join(" -> ");
          throw new Error(`ATMS Decision Graph cycle detected: ${cyclePath}`);
        }
        if (nextColor === 0) {
          dfs(next);
        }
      }
    }

    stack.pop();
    color.set(current, 2);
  };

  for (const nodeId of adjacency.keys()) {
    if ((color.get(nodeId) ?? 0) === 0) {
      dfs(nodeId);
    }
  }
}

/**
 * Synchronizes `nodes`, `edges`, `dependsOn`, `dependedBy`, and `justification.inList`,
 * excludes system-reserved sentinels, asserts acyclicity over active structural edges,
 * defaults `nogoods` to `[]`, and emits canonical `v2.1.0` without `decisions` mirror.
 */
export function normalizeLedgerGraphIntegrity(
  doc: DecisionLedgerDocument,
): DecisionLedgerDocument {
  const normalizedNodes = cloneMasterLedger(doc.nodes ?? {});
  const edgeMap = new Map<string, DirectedDecisionEdge>();

  const registerEdge = (edge: DirectedDecisionEdge): void => {
    const source = edge.sourceDecisionId.trim();
    const target = edge.targetDecisionId.trim();
    if (
      !source ||
      !target ||
      source === target ||
      isSystemReservedDecisionId(source) ||
      isSystemReservedDecisionId(target)
    ) {
      return;
    }

    const key = buildEdgeKey(source, target, edge.relation);
    if (!edgeMap.has(key)) {
      edgeMap.set(key, {
        ...cloneDirectedEdge(edge),
        edgeId: edge.edgeId.trim() || `${source}->${target}:${edge.relation}`,
        sourceDecisionId: source,
        targetDecisionId: target,
      });
    }
  };

  for (const rawEdge of doc.edges ?? []) {
    if (!rawEdge || typeof rawEdge !== "object") continue;
    registerEdge(rawEdge);
  }

  for (const node of Object.values(normalizedNodes)) {
    for (const depId of node.dependsOn) {
      if (depId === node.decisionId) continue;
      const hasExplicitEdge =
        edgeMap.has(buildEdgeKey(node.decisionId, depId, "DEPENDS_ON")) ||
        edgeMap.has(buildEdgeKey(node.decisionId, depId, "REFINES")) ||
        edgeMap.has(buildEdgeKey(node.decisionId, depId, "OVERRIDES"));

      if (!hasExplicitEdge) {
        registerEdge({
          edgeId: `${node.decisionId}->${depId}:DEPENDS_ON`,
          sourceDecisionId: node.decisionId,
          targetDecisionId: depId,
          relation: "DEPENDS_ON",
        });
      }
    }

    for (const childId of node.dependedBy) {
      if (childId === node.decisionId) continue;
      const hasExplicitEdge =
        edgeMap.has(buildEdgeKey(childId, node.decisionId, "DEPENDS_ON")) ||
        edgeMap.has(buildEdgeKey(childId, node.decisionId, "REFINES")) ||
        edgeMap.has(buildEdgeKey(childId, node.decisionId, "OVERRIDES"));

      if (!hasExplicitEdge) {
        registerEdge({
          edgeId: `${childId}->${node.decisionId}:DEPENDS_ON`,
          sourceDecisionId: childId,
          targetDecisionId: node.decisionId,
          relation: "DEPENDS_ON",
        });
      }
    }
  }

  const normalizedEdges = Array.from(edgeMap.values());

  // Re-derive dependsOn / dependedBy strictly from active structural edges
  for (const node of Object.values(normalizedNodes)) {
    node.dependsOn = [];
    node.dependedBy = [];
  }

  for (const edge of normalizedEdges) {
    if (!isActiveStructuralEdge(edge)) continue;
    const sourceNode = normalizedNodes[edge.sourceDecisionId];
    if (sourceNode && !sourceNode.dependsOn.includes(edge.targetDecisionId)) {
      sourceNode.dependsOn.push(edge.targetDecisionId);
    }
    const targetNode = normalizedNodes[edge.targetDecisionId];
    if (targetNode && !targetNode.dependedBy.includes(edge.sourceDecisionId)) {
      targetNode.dependedBy.push(edge.sourceDecisionId);
    }
  }

  for (const node of Object.values(normalizedNodes)) {
    node.dependsOn = normalizeDecisionReferences(node.dependsOn).filter(
      (id) => id !== node.decisionId,
    );
    node.dependedBy = normalizeDecisionReferences(node.dependedBy).filter(
      (id) => id !== node.decisionId,
    );

    if (node.justification) {
      const activeDeps = new Set(node.dependsOn);
      node.justification = {
        ...node.justification,
        inList: normalizeDecisionReferences(node.justification.inList).filter((id) =>
          activeDeps.has(id),
        ),
      };
    }
  }

  assertAcyclicDecisionGraph(normalizedNodes, normalizedEdges);

  return {
    schemaVersion: "2.1.0",
    workspaceId: doc.workspaceId,
    updatedAt: doc.updatedAt || new Date().toISOString(),
    taxonomy: doc.taxonomy ?? null,
    nodes: normalizedNodes,
    edges: normalizedEdges,
    nogoods: normalizeNogoods(doc.nogoods),
  };
}

function hydrateLegacyNodeToV21(
  rawNode: DecisionGraphNode,
  fallbackTimestamp: string,
): DecisionGraphNode {
  const normalizedProvenance = normalizeDecisionProvenance(rawNode.provenance);
  const legacyEvidenceRefs = Array.isArray(rawNode.evidenceRefs)
    ? normalizeUniqueStrings(
        rawNode.evidenceRefs
          .filter((ref) => ref && typeof ref.fileId === "string" && typeof ref.headingSlug === "string")
          .map((ref) => `${ref.fileId.trim()}#${ref.headingSlug.trim()}`),
      )
    : [];

  let justification = rawNode.justification;
  if (legacyEvidenceRefs.length > 0) {
    if (justification) {
      justification = {
        ...justification,
        evidenceRefs: normalizeUniqueStrings([
          ...justification.evidenceRefs,
          ...legacyEvidenceRefs,
        ]),
      };
    } else {
      justification = {
        justificationId: `just_${rawNode.decisionId}`,
        inList: normalizeDecisionReferences(rawNode.dependsOn ?? []),
        evidenceRefs: legacyEvidenceRefs,
        createdAt: rawNode.createdAt ?? fallbackTimestamp,
      };
    }
  }

  const hydrated: DecisionGraphNode = {
    ...rawNode,
    lifecycleStatus: normalizeLifecycleStatus(rawNode.lifecycleStatus),
    ...(normalizedProvenance !== undefined ? { provenance: normalizedProvenance } : {}),
    ...(justification !== undefined ? { justification } : {}),
  };
  delete hydrated.evidenceRefs;
  return hydrated;
}

/**
 * Normalizes a `v2.0.0` (including legacy `decisions` map) or `v2.1.0` ledger payload
 * into a validated `v2.1.0` `DecisionLedgerDocument`.
 */
export function normalizeProviderLedgerToV2(
  raw: unknown,
  workspaceId: string,
): DecisionLedgerDocument {
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const rawNodesCandidate =
    record.nodes && typeof record.nodes === "object" && !Array.isArray(record.nodes)
      ? record.nodes
      : record.decisions && typeof record.decisions === "object" && !Array.isArray(record.decisions)
      ? record.decisions
      : {};

  const rawEdges = Array.isArray(record.edges)
    ? (record.edges as DirectedDecisionEdge[])
    : [];

  const rawNogoods = Array.isArray(record.nogoods)
    ? (record.nogoods as ScopedSemanticNogood[])
    : [];

  const rawTaxonomy =
    record.taxonomy && typeof record.taxonomy === "object" && !Array.isArray(record.taxonomy)
      ? (record.taxonomy as ProjectTaxonomyState)
      : null;

  const updatedAt =
    typeof record.updatedAt === "string" && record.updatedAt.trim().length > 0
      ? record.updatedAt
      : new Date().toISOString();

  const resolvedWorkspaceId =
    typeof record.workspaceId === "string" && record.workspaceId.trim().length > 0
      ? record.workspaceId.trim()
      : workspaceId;

  const hydratedNodes: Record<string, DecisionGraphNode> = {};
  for (const [key, value] of Object.entries(
    rawNodesCandidate as Record<string, DecisionGraphNode>,
  )) {
    if (!value || typeof value !== "object") continue;
    hydratedNodes[key] = hydrateLegacyNodeToV21(value, updatedAt);
  }

  return normalizeLedgerGraphIntegrity({
    schemaVersion: "2.1.0",
    workspaceId: resolvedWorkspaceId,
    updatedAt,
    taxonomy: rawTaxonomy,
    nodes: hydratedNodes,
    edges: rawEdges,
    nogoods: rawNogoods,
  });
}

/**
 * Compacts `SUPERSEDED` nodes to minimal audit stubs (retaining only the winning
 * `evaluatedAlternatives` entry matching `selectedOptionKey` while preserving
 * `decisionId`, `topicSlug`, `questionPrompt`, `conceptTags`, `selectionRationale`,
 * `lifecycleStatus`, and `supersededByDecisionId`).
 */
export function compactSupersededNodes(
  doc: DecisionLedgerDocument,
): DecisionLedgerDocument {
  const normalized = normalizeLedgerGraphIntegrity(doc);
  const compactedNodes: Record<string, DecisionGraphNode> = {};

  for (const [nodeId, node] of Object.entries(normalized.nodes)) {
    if (node.lifecycleStatus !== "SUPERSEDED") {
      compactedNodes[nodeId] = node;
      continue;
    }

    const winningAlternative = node.evaluatedAlternatives.find(
      (alt) => alt.optionKey === node.selectedOptionKey,
    );

    compactedNodes[nodeId] = {
      decisionId: node.decisionId,
      topicSlug: node.topicSlug,
      questionPrompt: node.questionPrompt,
      conceptTags: [...node.conceptTags],
      selectedOptionKey: node.selectedOptionKey,
      selectionRationale: node.selectionRationale,
      runnerUpOptionKey: null,
      evaluatedAlternatives: winningAlternative ? [winningAlternative] : [],
      status: node.status,
      lifecycleStatus: "SUPERSEDED",
      impactTier: node.impactTier,
      isLoadBearing: node.isLoadBearing,
      dependsOn: [...node.dependsOn],
      dependedBy: [...node.dependedBy],
      affectedSections: [...node.affectedSections],
      ...(node.supersededByDecisionId !== undefined
        ? { supersededByDecisionId: node.supersededByDecisionId }
        : {}),
      ...(node.provenance !== undefined ? { provenance: node.provenance } : {}),
      ...(node.createdAt !== undefined ? { createdAt: node.createdAt } : {}),
      ...(node.updatedAt !== undefined ? { updatedAt: node.updatedAt } : {}),
    };
  }

  return {
    ...normalized,
    nodes: compactedNodes,
  };
}

/**
 * Thin compatibility bridge for `IWorkspaceProvider.writeDecisionLedger` until Gate 4/5,
 * populating `decisions` alongside `nodes`.
 */
export function toProviderLedgerDocument(
  doc: DecisionLedgerDocument,
): DecisionLedgerDocument & { decisions: Record<string, DecisionGraphNode> } {
  const normalized = normalizeLedgerGraphIntegrity(doc);
  return {
    ...normalized,
    decisions: normalized.nodes,
  };
}

// ============================================================================
// Pure Graph Exploration Functions (ADR-012 / SRS-01 §4.2)
// ============================================================================

export function searchDecisionLedger(
  doc: DecisionLedgerDocument,
  params: {
    query?: string;
    conceptTags?: string[];
    fileId?: string;
    includeInactive?: boolean;
  },
): DecisionGraphNode[] {
  const includeInactive = params.includeInactive === true;
  const queryLower =
    typeof params.query === "string" ? params.query.trim().toLowerCase() : "";
  const filterTags = new Set(
    (params.conceptTags ?? [])
      .filter((t) => typeof t === "string" && t.trim().length > 0)
      .map((t) => t.trim().toLowerCase()),
  );
  const filterFileId =
    typeof params.fileId === "string" ? params.fileId.trim() : "";

  const matches: DecisionGraphNode[] = [];

  for (const node of Object.values(doc.nodes ?? {})) {
    if (!node || isSystemReservedDecisionId(node.decisionId)) continue;
    if (!includeInactive && !isDecisionNodeActive(node)) continue;

    if (filterFileId.length > 0) {
      const touchesFile = (node.affectedSections ?? []).some(
        (s) => s.fileId === filterFileId,
      );
      if (!touchesFile) continue;
    }

    if (filterTags.size > 0) {
      const sharesTag = (node.conceptTags ?? []).some((t) =>
        filterTags.has(t.trim().toLowerCase()),
      );
      if (!sharesTag) continue;
    }

    if (queryLower.length > 0) {
      const haystack = [
        node.decisionId,
        node.topicSlug,
        node.questionPrompt,
        node.selectedOptionKey,
        node.selectionRationale,
        ...(node.conceptTags ?? []),
      ]
        .join(" ")
        .toLowerCase();

      if (!haystack.includes(queryLower)) continue;
    }

    matches.push(cloneATMSDecisionNode(node));
  }

  return matches.sort((a, b) => {
    const weightDiff = (b.changeWeight?.total ?? 0) - (a.changeWeight?.total ?? 0);
    if (weightDiff !== 0) return weightDiff;
    return a.decisionId.localeCompare(b.decisionId);
  });
}

export function getDecisionNodeDetails(
  doc: DecisionLedgerDocument,
  params: { decisionId: string; includeInactive?: boolean },
): { node: DecisionGraphNode | null; incidentEdges: DirectedDecisionEdge[] } {
  const includeInactive = params.includeInactive === true;
  const targetId = params.decisionId.trim();
  if (!targetId || isSystemReservedDecisionId(targetId)) {
    return { node: null, incidentEdges: [] };
  }

  const rawNode = doc.nodes?.[targetId];
  if (!rawNode || (!includeInactive && !isDecisionNodeActive(rawNode))) {
    return { node: null, incidentEdges: [] };
  }

  const node = cloneATMSDecisionNode(rawNode);
  const incidentEdges = (doc.edges ?? [])
    .filter((edge) => {
      if (edge.sourceDecisionId !== targetId && edge.targetDecisionId !== targetId) {
        return false;
      }
      if (!includeInactive) {
        if (!isActiveStructuralEdge(edge)) {
          return false;
        }
        const otherId =
          edge.sourceDecisionId === targetId
            ? edge.targetDecisionId
            : edge.sourceDecisionId;
        const otherNode = doc.nodes?.[otherId];
        if (!otherNode || !isDecisionNodeActive(otherNode)) {
          return false;
        }
      }
      return true;
    })
    .map(cloneDirectedEdge);

  return { node, incidentEdges };
}

function resolveTraversalEdge(
  edges: ReadonlyArray<DirectedDecisionEdge>,
  sourceId: string,
  targetId: string,
  includeInactive: boolean,
): DirectedDecisionEdge | null {
  const matchingEdges = edges.filter(
    (e) => e.sourceDecisionId === sourceId && e.targetDecisionId === targetId,
  );
  if (matchingEdges.length === 0) {
    return {
      edgeId: `${sourceId}->${targetId}:DEPENDS_ON`,
      sourceDecisionId: sourceId,
      targetDecisionId: targetId,
      relation: "DEPENDS_ON",
    };
  }
  const candidate = includeInactive
    ? matchingEdges[0]
    : matchingEdges.find(isActiveStructuralEdge);
  return candidate ? cloneDirectedEdge(candidate) : null;
}

export function traverseDecisionDependencies(
  doc: DecisionLedgerDocument,
  params: {
    decisionId: string;
    direction: "upstream" | "downstream" | "both";
    maxDepth: 1 | 2 | "all";
    includeInactive?: boolean;
  },
): {
  rootDecisionId: string;
  visitedNodes: DecisionGraphNode[];
  traversedEdges: DirectedDecisionEdge[];
  topologicalOrder: string[];
} {
  const includeInactive = params.includeInactive === true;
  const rootId = params.decisionId.trim();
  const maxDepthNumeric = params.maxDepth === "all" ? Infinity : params.maxDepth;
  const nodesMap = doc.nodes ?? {};
  const rootNode = nodesMap[rootId];

  if (
    !rootId ||
    isSystemReservedDecisionId(rootId) ||
    !rootNode ||
    (!includeInactive && !isDecisionNodeActive(rootNode))
  ) {
    return {
      rootDecisionId: rootId,
      visitedNodes: [],
      traversedEdges: [],
      topologicalOrder: [],
    };
  }

  const allEdges = doc.edges ?? [];
  const visitedIds = new Set<string>([rootId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
  const traversedEdgeMap = new Map<string, DirectedDecisionEdge>();

  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    if (depth >= maxDepthNumeric) continue;

    const currentNode = nodesMap[id];
    if (!currentNode) continue;

    if (params.direction === "upstream" || params.direction === "both") {
      for (const parentId of currentNode.dependsOn ?? []) {
        if (!parentId || isSystemReservedDecisionId(parentId)) continue;
        const parentNode = nodesMap[parentId];
        if (!includeInactive && (!parentNode || !isDecisionNodeActive(parentNode))) {
          continue;
        }
        const edge = resolveTraversalEdge(allEdges, id, parentId, includeInactive);
        if (!edge) continue;

        traversedEdgeMap.set(
          buildEdgeKey(edge.sourceDecisionId, edge.targetDecisionId, edge.relation),
          edge,
        );

        if (parentNode && !visitedIds.has(parentId)) {
          visitedIds.add(parentId);
          queue.push({ id: parentId, depth: depth + 1 });
        }
      }
    }

    if (params.direction === "downstream" || params.direction === "both") {
      for (const childId of currentNode.dependedBy ?? []) {
        if (!childId || isSystemReservedDecisionId(childId)) continue;
        const childNode = nodesMap[childId];
        if (!includeInactive && (!childNode || !isDecisionNodeActive(childNode))) {
          continue;
        }
        const edge = resolveTraversalEdge(allEdges, childId, id, includeInactive);
        if (!edge) continue;

        traversedEdgeMap.set(
          buildEdgeKey(edge.sourceDecisionId, edge.targetDecisionId, edge.relation),
          edge,
        );

        if (childNode && !visitedIds.has(childId)) {
          visitedIds.add(childId);
          queue.push({ id: childId, depth: depth + 1 });
        }
      }
    }
  }

  const visitedNodes = Array.from(visitedIds)
    .map((id) => nodesMap[id])
    .filter((n): n is DecisionGraphNode => Boolean(n))
    .map(cloneATMSDecisionNode);

  const traversedEdges = Array.from(traversedEdgeMap.values());

  // Cycle-safe topological sort over the visited subgraph (dependencies first)
  const inDegree = new Map<string, number>();
  const dependentsAdj = new Map<string, string[]>();
  for (const id of visitedIds) {
    inDegree.set(id, 0);
    dependentsAdj.set(id, []);
  }
  for (const edge of traversedEdges) {
    if (visitedIds.has(edge.sourceDecisionId) && visitedIds.has(edge.targetDecisionId)) {
      // edge: source depends on target => target comes before source
      dependentsAdj.get(edge.targetDecisionId)!.push(edge.sourceDecisionId);
      inDegree.set(edge.sourceDecisionId, (inDegree.get(edge.sourceDecisionId) ?? 0) + 1);
    }
  }

  const topoQueue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) topoQueue.push(id);
  }

  const topologicalOrder: string[] = [];
  while (topoQueue.length > 0) {
    const id = topoQueue.shift()!;
    topologicalOrder.push(id);
    for (const dependentId of dependentsAdj.get(id) ?? []) {
      const nextDeg = (inDegree.get(dependentId) ?? 0) - 1;
      inDegree.set(dependentId, nextDeg);
      if (nextDeg === 0) {
        topoQueue.push(dependentId);
      }
    }
  }

  return {
    rootDecisionId: rootId,
    visitedNodes,
    traversedEdges,
    topologicalOrder,
  };
}

export function getSectionGoverningDecisions(
  doc: DecisionLedgerDocument,
  params: { fileId: string; headingSlug?: string; includeInactive?: boolean },
): {
  directNodes: DecisionGraphNode[];
  loadBearingAncestors: DecisionGraphNode[];
  allGoverningNodes: DecisionGraphNode[];
} {
  const includeInactive = params.includeInactive === true;
  const targetFileId = params.fileId.trim();
  const targetHeadingSlug =
    typeof params.headingSlug === "string" ? params.headingSlug.trim() : "";

  const nodesMap = doc.nodes ?? {};
  const directNodes: DecisionGraphNode[] = [];
  const directIds = new Set<string>();

  for (const node of Object.values(nodesMap)) {
    if (!node || isSystemReservedDecisionId(node.decisionId)) continue;
    if (!includeInactive && !isDecisionNodeActive(node)) continue;

    const matchesSection = (node.affectedSections ?? []).some((section) => {
      if (section.fileId !== targetFileId) return false;
      if (targetHeadingSlug.length > 0) {
        return section.headingSlug === targetHeadingSlug;
      }
      return true;
    });

    if (matchesSection) {
      directIds.add(node.decisionId);
      directNodes.push(cloneATMSDecisionNode(node));
    }
  }

  // Upstream BFS from directNodes to gather load-bearing ancestors
  const visited = new Set<string>(directIds);
  const queue: string[] = Array.from(directIds);
  const loadBearingAncestors: DecisionGraphNode[] = [];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const currentNode = nodesMap[currentId];
    if (!currentNode) continue;

    for (const parentId of currentNode.dependsOn ?? []) {
      if (!parentId || isSystemReservedDecisionId(parentId) || visited.has(parentId)) {
        continue;
      }
      const parentNode = nodesMap[parentId];
      if (!includeInactive && (!parentNode || !isDecisionNodeActive(parentNode))) {
        continue;
      }
      visited.add(parentId);
      queue.push(parentId);
      if (parentNode && parentNode.isLoadBearing) {
        loadBearingAncestors.push(cloneATMSDecisionNode(parentNode));
      }
    }
  }

  const sortByWeight = (a: DecisionGraphNode, b: DecisionGraphNode): number => {
    const diff = (b.changeWeight?.total ?? 0) - (a.changeWeight?.total ?? 0);
    return diff !== 0 ? diff : a.decisionId.localeCompare(b.decisionId);
  };

  directNodes.sort(sortByWeight);
  loadBearingAncestors.sort(sortByWeight);
  const allGoverningNodes = [...directNodes, ...loadBearingAncestors].sort(sortByWeight);

  return {
    directNodes,
    loadBearingAncestors,
    allGoverningNodes,
  };
}
