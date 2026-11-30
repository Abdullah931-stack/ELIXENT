/**
 * ATMS Invalidation, Six-Component Change Weight Engine, HTMS Mark-Stale,
 * Provisional Projection, Anti-Domino Gate & ScopedSemanticNogood Registry
 *
 * Implements:
 * - `SRS-01` §5 (`ADR-014`): `WEIGHT_HYPERPARAMS`, 6-component locally monotonic
 *   `computeDecisionChangeWeight`, reverse-topological `recomputeEffectiveWeightsPostOrder`,
 *   `computePermanentImpactTier`, `routeRelationalLinkConfidence`, `evaluateAntiDominoGate`.
 * - `SRS-05` §2.4–2.5 (`ADR-017`): Non-mutating `Mark-Stale` `resolveATMSCascadeBFS`
 *   and pure in-memory `buildProvisionalLedgerProjection`.
 * - `SRS-05` §3.2–3.4 (`ADR-018`): `ScopedSemanticNogood` validation, minimal-set
 *   subsumption, deterministic 500-cap eviction, cycle-scoped filtering, and hard veto.
 *
 * Architectural Invariants:
 * - 100% Pure Isomorphic TS: Zero `@/server/*`, `node:*`, or `drizzle-orm` imports.
 * - Deterministic & Side-Effect Free: Never mutates caller `masterLedger`, `edges`,
 *   `linkedAssumptions`, or `existingNogoods` references.
 */

import {
  type ATMSDecisionNode,
  type AnchoredSectionTarget,
  type ChangeWeightBreakdown,
  type DecisionEdgeStrength,
  type DecisionGraphNode,
  type DecisionProvenance,
  type DirectedDecisionEdge,
  type EvaluatedAlternativeRecord,
  type ScopedSemanticNogood,
  cloneATMSDecisionNode,
  cloneMasterLedger,
  isActiveStructuralEdge,
  isDecisionNodeActive,
  isSystemReservedDecisionId,
} from "./dag";
export type { ChangeWeightBreakdown };
import type { CandidateRetrievalInput } from "./candidate-retriever";
import type { RelationalLinkType, SectionTarget } from "@/core/agent/schemas/decision-schemas";

// ============================================================================
// 1. Calibration Hyperparameters (SRS-01 §5.1)
// ============================================================================

export const WEIGHT_HYPERPARAMS = {
  totalMin: 10,
  totalMax: 100,
  // 1. Structural [8, 36]
  structuralBase: 8,
  structuralScale: 14.0,
  structuralMeanBlend: 0.55,
  structuralMaxBlend: 0.45,
  structuralCouplingWeight: 0.45,
  structuralRollbackWeight: 0.55,
  // 2. Provenance [0, 22]
  provenanceHitl: 22,
  provenanceEscalatedBase: 15,
  provenanceEscalatedMarginScale: 4,
  provenancePrimaryBase: 11,
  provenancePrimaryMarginScale: 5,
  provenanceConservativeScale: 3,
  // 3. Topology [0, 20] (local exponential saturation, no global N_V denominator)
  topologyMax: 20,
  topologyDecayK: 0.18,
  edgeWeightHardPrerequisite: 1.0,
  edgeWeightSoftAlignment: 0.45,
  indirectDependentFactor: 0.5,
  // 4. Surface [0, 10] (local exponential saturation, no global F_ws denominator)
  surfaceMax: 10,
  surfaceDecayK: 0.35,
  surfaceArchitecturalPathWeight: 1.5,
  surfaceDefaultPathWeight: 1.0,
  surfaceCrossFilePenalty: 1.5,
  // 5. Grounding [0, 7] & 6. Empirical [0, 5]
  groundingNormalMax: 7.0,
  groundingDriftedMax: 2.5,
  empiricalMax: 5,
  empiricalPerConfirmation: 2,
  empiricalDriftPenalty: 4,
  // EE2, Gate & Retrieval Thresholds
  ee2MinEdgeConfidence: 0.85,
  loadBearingWeightThreshold: 50,
  relationalConfidenceIndependentMax: 0.45,
  relationalConfidenceFullGateMin: 0.70,
  peripheralAmbiguityBypassMaxWeight: 40,
  maxCandidatesPerAssumption: 6,
  maxActiveNogoods: 500,
  nogoodMinConfidence: 0.90,
  ledgerShardTriggerNodes: 1500,
} as const;

export const MAX_ACTIVE_NOGOODS = WEIGHT_HYPERPARAMS.maxActiveNogoods;
export const NOGOOD_MIN_CONFIDENCE = WEIGHT_HYPERPARAMS.nogoodMinConfidence;

const ARCHITECTURAL_PATH_REGEX = /(arch|adrs?|specs?|srs|security|schema)/i;

// ============================================================================
// 2. Exported Types & Contracts
// ============================================================================

export interface LinkedAssumptionRelationInput {
  targetDecisionId: string;
  relationType: RelationalLinkType;
  confidence?: number;
  justification?: string;
  edgeStrength?: DecisionEdgeStrength;
  isExplicitUserOverrideRequest?: boolean;
}

export interface LinkedAssumptionInput<
  TAssumption extends CandidateRetrievalInput = CandidateRetrievalInput,
> {
  assumption: TAssumption;
  relations: ReadonlyArray<LinkedAssumptionRelationInput>;
}

export interface ATMSCascadeResult {
  readonly reopenedOrPromotedNodes: ATMSDecisionNode[];
  readonly cascadedDependentNodes: ATMSDecisionNode[];
  readonly updatedLedger: Record<string, ATMSDecisionNode>;
  /** Pure per-assumption dependency additions (replaces in-place `assumption.dependsOn.push`). */
  readonly linkedAssumptionDependsOn: Record<string, string[]>;
}

export interface ProvisionalDecisionCandidate {
  readonly decisionId: string;
  readonly topicSlug?: string;
  readonly questionPrompt?: string;
  readonly conceptTags?: readonly string[];
  readonly status?: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE" | "UNRESOLVED";
  readonly provenance?: DecisionProvenance | string;
  readonly impactTier?: "CORE_ARCHITECTURAL" | "PERIPHERAL";
  readonly isLoadBearing?: boolean;
  readonly selectedOptionKey?: string | null;
  readonly selectionRationale?: string;
  readonly runnerUpOptionKey?: string | null;
  readonly evaluatedAlternatives?: readonly EvaluatedAlternativeRecord[];
  readonly dominanceMargin?: number;
  readonly evidenceGrounding?: number;
  readonly couplingLevel?: number;
  readonly rollbackCost?: number;
  readonly dependsOnDecisionIds?: readonly string[];
  readonly affectedSections?: ReadonlyArray<AnchoredSectionTarget>;
  readonly reopenedFromDecisionId?: string;
}

export type AntiDominoGateVerdict =
  | "CONSTRAINED_BY_PRIOR"
  | "ESCALATE_TO_HITL"
  | "LOCALIZED_OVERRIDE";

export type RelationalConfidenceRoute =
  | "INDEPENDENT"
  | "AMBIGUITY_GUARD"
  | "FULL_GATE";

// ============================================================================
// 3. Pure Deterministic Helper Functions
// ============================================================================

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function deduplicateAnchoredSections(
  sections: ReadonlyArray<AnchoredSectionTarget>,
): AnchoredSectionTarget[] {
  if (!Array.isArray(sections) || sections.length === 0) {
    return [];
  }

  const seenKeys = new Map<string, number>();
  const deduplicated: AnchoredSectionTarget[] = [];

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

    const sectionKey = `${fileId}\u0000${headingSlug}`;
    const existingIdx = seenKeys.get(sectionKey);
    if (existingIdx === undefined) {
      seenKeys.set(sectionKey, deduplicated.length);
      deduplicated.push({
        fileId,
        headingSlug,
        ...(relativePath !== undefined ? { relativePath } : {}),
        ...(ownBodyHash !== undefined ? { ownBodyHash } : {}),
      });
    } else {
      const existing = deduplicated[existingIdx]!;
      if (existing.relativePath === undefined && relativePath !== undefined) {
        existing.relativePath = relativePath;
      }
      if (existing.ownBodyHash === undefined && ownBodyHash !== undefined) {
        existing.ownBodyHash = ownBodyHash;
      }
    }
  }

  return deduplicated;
}

function deduplicateSectionTargets(
  sections: ReadonlyArray<{ fileId: string; headingSlug: string }>,
): SectionTarget[] {
  return deduplicateAnchoredSections(sections).map(({ fileId, headingSlug }) => ({
    fileId,
    headingSlug,
  }));
}

interface StructuralChildEdgeInfo {
  readonly childId: string;
  readonly weight: number;
}

function buildActiveChildAdjacency(
  allNodes: Readonly<Record<string, DecisionGraphNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge>,
): Map<string, StructuralChildEdgeInfo[]> {
  // Track explicit edge status per (childId -> parentId) pair so non-structural
  // edges (OVERRIDES, cycleGuardDowngraded) are excluded even if listed in dependedBy.
  const activeEdgeWeightByPair = new Map<string, number>();
  const hasAnyExplicitEdgeForPair = new Set<string>();
  const childrenByParent = new Map<string, Map<string, number>>();

  const registerChild = (parentId: string, childId: string, weight: number): void => {
    let childMap = childrenByParent.get(parentId);
    if (!childMap) {
      childMap = new Map<string, number>();
      childrenByParent.set(parentId, childMap);
    }
    const existing = childMap.get(childId);
    if (existing === undefined || weight > existing) {
      childMap.set(childId, weight);
    }
  };

  for (const edge of edges) {
    if (!edge || typeof edge !== "object") continue;
    const childId = edge.sourceDecisionId.trim();
    const parentId = edge.targetDecisionId.trim();
    if (
      !childId ||
      !parentId ||
      childId === parentId ||
      isSystemReservedDecisionId(childId) ||
      isSystemReservedDecisionId(parentId)
    ) {
      continue;
    }

    const pairKey = `${childId}\u0000${parentId}`;
    hasAnyExplicitEdgeForPair.add(pairKey);

    if (!isActiveStructuralEdge(edge)) continue;

    const edgeWeight =
      edge.edgeStrength === "SOFT_ALIGNMENT"
        ? WEIGHT_HYPERPARAMS.edgeWeightSoftAlignment
        : WEIGHT_HYPERPARAMS.edgeWeightHardPrerequisite;

    const prevWeight = activeEdgeWeightByPair.get(pairKey);
    if (prevWeight === undefined || edgeWeight > prevWeight) {
      activeEdgeWeightByPair.set(pairKey, edgeWeight);
    }

    const childNode = allNodes[childId];
    if (childNode && isDecisionNodeActive(childNode)) {
      registerChild(parentId, childId, Math.max(prevWeight ?? 0, edgeWeight));
    }
  }

  for (const [rawId, node] of Object.entries(allNodes)) {
    if (!node || isSystemReservedDecisionId(rawId)) continue;
    const parentId = node.decisionId.trim() || rawId.trim();
    if (!parentId || isSystemReservedDecisionId(parentId)) continue;

    for (const rawChildId of node.dependedBy ?? []) {
      if (typeof rawChildId !== "string") continue;
      const childId = rawChildId.trim();
      if (
        !childId ||
        childId === parentId ||
        isSystemReservedDecisionId(childId)
      ) {
        continue;
      }
      const childNode = allNodes[childId];
      if (!childNode || !isDecisionNodeActive(childNode)) continue;

      const pairKey = `${childId}\u0000${parentId}`;
      if (hasAnyExplicitEdgeForPair.has(pairKey)) {
        const activeWeight = activeEdgeWeightByPair.get(pairKey);
        if (activeWeight !== undefined) {
          registerChild(parentId, childId, activeWeight);
        }
      } else {
        registerChild(parentId, childId, WEIGHT_HYPERPARAMS.edgeWeightHardPrerequisite);
      }
    }
  }

  const result = new Map<string, StructuralChildEdgeInfo[]>();
  for (const [parentId, childMap] of childrenByParent.entries()) {
    result.set(
      parentId,
      Array.from(childMap.entries()).map(([childId, weight]) => ({ childId, weight })),
    );
  }
  return result;
}

function collectTransitiveDependents(
  rootDecisionId: string,
  allNodes: Readonly<Record<string, DecisionGraphNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge> = [],
): {
  directCount: number;
  indirectCount: number;
  totalCount: number;
  directWeightSum: number;
  indirectWeightSum: number;
} {
  const normalizedRootId = rootDecisionId.trim();
  if (!normalizedRootId) {
    return {
      directCount: 0,
      indirectCount: 0,
      totalCount: 0,
      directWeightSum: 0,
      indirectWeightSum: 0,
    };
  }

  const childAdjacency = buildActiveChildAdjacency(allNodes, edges);
  const visited = new Set<string>([normalizedRootId]);
  const queue: string[] = [];

  let directCount = 0;
  let indirectCount = 0;
  let directWeightSum = 0;
  let indirectWeightSum = 0;

  for (const { childId, weight } of childAdjacency.get(normalizedRootId) ?? []) {
    if (visited.has(childId)) continue;
    visited.add(childId);
    directCount += 1;
    directWeightSum += weight;
    queue.push(childId);
  }

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const { childId: grandChildId, weight } of childAdjacency.get(currentId) ?? []) {
      if (visited.has(grandChildId)) continue;
      visited.add(grandChildId);
      indirectCount += 1;
      indirectWeightSum += weight;
      queue.push(grandChildId);
    }
  }

  return {
    directCount,
    indirectCount,
    totalCount: directCount + indirectCount,
    directWeightSum,
    indirectWeightSum,
  };
}

function collectTransitiveAncestors(
  targetRootIds: readonly string[],
  allNodes: Readonly<Record<string, DecisionGraphNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge>,
): Set<string> {
  const parentAdjacency = new Map<string, Set<string>>();

  const addParent = (childId: string, parentId: string): void => {
    if (
      !childId ||
      !parentId ||
      childId === parentId ||
      isSystemReservedDecisionId(childId) ||
      isSystemReservedDecisionId(parentId)
    ) {
      return;
    }
    let parents = parentAdjacency.get(childId);
    if (!parents) {
      parents = new Set<string>();
      parentAdjacency.set(childId, parents);
    }
    parents.add(parentId);
  };

  for (const [rawId, node] of Object.entries(allNodes)) {
    if (!node || isSystemReservedDecisionId(rawId)) continue;
    const nodeId = node.decisionId.trim() || rawId.trim();
    for (const depId of node.dependsOn ?? []) {
      addParent(nodeId, depId.trim());
    }
  }

  for (const edge of edges) {
    if (!edge || !isActiveStructuralEdge(edge)) continue;
    addParent(edge.sourceDecisionId.trim(), edge.targetDecisionId.trim());
  }

  const impacted = new Set<string>();
  const queue: string[] = [];

  for (const rawId of targetRootIds) {
    if (typeof rawId !== "string") continue;
    const id = rawId.trim();
    if (id && allNodes[id] && !impacted.has(id)) {
      impacted.add(id);
      queue.push(id);
    }
  }

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const parentId of parentAdjacency.get(currentId) ?? []) {
      if (allNodes[parentId] && !impacted.has(parentId)) {
        impacted.add(parentId);
        queue.push(parentId);
      }
    }
  }

  return impacted;
}

// ============================================================================
// 4. Non-Destructive Mark-Stale: resolveATMSCascadeBFS (SRS-05 §2.4)
// ============================================================================

/**
 * Resolves bidirectional cascades across the HTMS DAG using non-destructive
 * `Mark-Stale` semantics (`SRS-05` §2.4):
 * - Zero input mutation: clones `masterLedger` and records new `DEPENDS_ON` / `REFINES`
 *   parent IDs in `linkedAssumptionDependsOn[assumptionId]`.
 * - `INDEPENDENT`: explicit zero-op.
 * - `DEPENDS_ON` / `REFINES`: marks reached `IN` `APPROVED_CONSERVATIVE` ancestors as
 *   `STALE` in `reopenedOrPromotedNodes` without deleting from `updatedLedger`.
 * - `REOPENS_OR_OVERRIDES`: marks target `P` and all direct active (`IN`) structural
 *   dependents `C` as `lifecycleStatus: "STALE"` in `updatedLedger`, preserving all
 *   node fields and edges.
 */
export function resolveATMSCascadeBFS(
  linkedAssumptions: ReadonlyArray<LinkedAssumptionInput>,
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge> = [],
): ATMSCascadeResult {
  const workingLedger = cloneMasterLedger(
    masterLedger as Record<string, ATMSDecisionNode>,
  );
  const reopenedOrPromotedMap = new Map<string, ATMSDecisionNode>();
  const cascadedDependentMap = new Map<string, ATMSDecisionNode>();
  const linkedAssumptionDependsOn: Record<string, string[]> = {};

  const childAdjacency = buildActiveChildAdjacency(workingLedger, edges);
  const upwardQueue: string[] = [];
  const upwardVisited = new Set<string>();
  const directDownwardRoots = new Set<string>();

  const enqueueUpward = (decisionId: string): void => {
    const trimmed = decisionId.trim();
    if (trimmed.length > 0 && !upwardVisited.has(trimmed)) {
      upwardVisited.add(trimmed);
      upwardQueue.push(trimmed);
    }
  };

  // Step 1: Direct Link Evaluation
  if (Array.isArray(linkedAssumptions)) {
    for (const linked of linkedAssumptions) {
      if (!linked || !Array.isArray(linked.relations)) {
        continue;
      }

      const assumptionId =
        typeof linked.assumption?.assumptionId === "string"
          ? linked.assumption.assumptionId.trim()
          : "";
      const existingDeps = Array.isArray(linked.assumption?.dependsOn)
        ? linked.assumption.dependsOn
            .map((d: unknown) => (typeof d === "string" ? d.trim() : ""))
            .filter((d: string) => d.length > 0)
        : [];
      const depSet = new Set<string>(existingDeps);
      let addedDep = false;

      for (const rel of linked.relations) {
        if (!rel || typeof rel.targetDecisionId !== "string") {
          continue;
        }

        const targetId = rel.targetDecisionId.trim();
        if (targetId.length === 0) {
          continue;
        }

        // INDEPENDENT: Explicit zero-op. Sibling sub-decisions remain intact.
        if (rel.relationType === "INDEPENDENT") {
          continue;
        }

        if (rel.relationType === "DEPENDS_ON" || rel.relationType === "REFINES") {
          if (!depSet.has(targetId)) {
            depSet.add(targetId);
            addedDep = true;
          }
          enqueueUpward(targetId);
        } else if (rel.relationType === "REOPENS_OR_OVERRIDES") {
          const targetNode = workingLedger[targetId];
          if (targetNode) {
            workingLedger[targetId] = {
              ...targetNode,
              lifecycleStatus: "STALE",
            };

            const reopenedClone = cloneATMSDecisionNode(workingLedger[targetId]!);
            reopenedClone.lifecycleStatus = "STALE";
            reopenedClone.impactTier = "CORE_ARCHITECTURAL";
            reopenedClone.isLoadBearing = true;

            cascadedDependentMap.delete(targetId);
            reopenedOrPromotedMap.set(targetId, reopenedClone);

            for (const { childId } of childAdjacency.get(targetId) ?? []) {
              directDownwardRoots.add(childId);
            }
          }
        }
      }

      if (assumptionId.length > 0 && (addedDep || depSet.size > 0)) {
        linkedAssumptionDependsOn[assumptionId] = Array.from(depSet);
      }
    }
  }

  // Step 2: Upward Promotion Path (BFS over dependsOn)
  while (upwardQueue.length > 0) {
    const currentId = upwardQueue.shift()!;
    const currentNode = workingLedger[currentId];
    if (!currentNode) {
      continue;
    }

    if (
      isDecisionNodeActive(currentNode) &&
      currentNode.status === "APPROVED_CONSERVATIVE"
    ) {
      workingLedger[currentId] = {
        ...currentNode,
        lifecycleStatus: "STALE",
      };

      const promotedNode = cloneATMSDecisionNode(workingLedger[currentId]!);
      promotedNode.lifecycleStatus = "STALE";
      promotedNode.impactTier = "CORE_ARCHITECTURAL";
      promotedNode.isLoadBearing = true;

      cascadedDependentMap.delete(currentId);
      reopenedOrPromotedMap.set(currentId, promotedNode);
    }

    for (const parentDepId of currentNode.dependsOn ?? []) {
      enqueueUpward(parentDepId);
    }
  }

  // Step 3: Direct Active (IN) Structural Dependents Mark-Stale
  for (const depId of directDownwardRoots) {
    const depNode = workingLedger[depId];
    if (!depNode || !isDecisionNodeActive(depNode)) {
      continue;
    }

    workingLedger[depId] = {
      ...depNode,
      lifecycleStatus: "STALE",
    };

    if (!reopenedOrPromotedMap.has(depId)) {
      const clonedDep = cloneATMSDecisionNode(workingLedger[depId]!);
      clonedDep.lifecycleStatus = "STALE";
      cascadedDependentMap.set(depId, clonedDep);
    }
  }

  return {
    reopenedOrPromotedNodes: Array.from(reopenedOrPromotedMap.values()),
    cascadedDependentNodes: Array.from(cascadedDependentMap.values()),
    updatedLedger: workingLedger,
    linkedAssumptionDependsOn,
  };
}

// ============================================================================
// 5. Differential Section Invalidation (ELIXENT-ARCH-02 §5.3)
// ============================================================================

/**
 * Computes a minimal differential section invalidation map for a set of modified
 * or overridden root decision IDs.
 */
export function computeMinimalSectionInvalidationMap(
  rootDecisionIds: readonly string[],
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>,
): Record<string, SectionTarget[]> {
  if (
    !Array.isArray(rootDecisionIds) ||
    rootDecisionIds.length === 0 ||
    !masterLedger ||
    typeof masterLedger !== "object"
  ) {
    return {};
  }

  const invalidationMap: Record<string, SectionTarget[]> = {};
  const queue: string[] = [];
  const visited = new Set<string>();

  for (const rawId of rootDecisionIds) {
    if (typeof rawId !== "string") continue;
    const trimmed = rawId.trim();
    if (trimmed.length > 0 && !visited.has(trimmed)) {
      visited.add(trimmed);
      queue.push(trimmed);
    }
  }

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const node = masterLedger[currentId];

    if (!node) {
      continue;
    }

    if (Array.isArray(node.affectedSections) && node.affectedSections.length > 0) {
      const canonicalSections = deduplicateSectionTargets(node.affectedSections);
      if (canonicalSections.length > 0) {
        invalidationMap[currentId] = canonicalSections;
      }
    }

    for (const rawChildId of node.dependedBy ?? []) {
      if (typeof rawChildId !== "string") continue;
      const childId = rawChildId.trim();
      if (childId.length > 0 && !visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }

  return invalidationMap;
}

// ============================================================================
// 6. Six-Component Change Weight & Reverse-Topo EE2 (SRS-01 §5.1–5.2)
// ============================================================================

/**
 * Computes the locally monotonic 6-component Decision Change Weight `W_base(d) in [10, 100]`
 * (`SRS-01` §5.1):
 * - `structural` [8, 36]
 * - `provenance` [0, 22]
 * - `topology` [0, 20]
 * - `surface` [0, 10]
 * - `grounding` [0, 7]
 * - `empirical` [0, 5]
 */
export function computeDecisionChangeWeight(
  node: DecisionGraphNode,
  allNodes: Readonly<Record<string, DecisionGraphNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge> = [],
): ChangeWeightBreakdown {
  const defaultCoupling = node.impactTier === "CORE_ARCHITECTURAL" ? 1.5 : 0.5;
  const defaultRollback = node.impactTier === "CORE_ARCHITECTURAL" ? 1.5 : 0.5;

  const coupling = clampNumber(node.couplingLevel ?? defaultCoupling, 0, 2);
  const rollback = clampNumber(node.rollbackCost ?? defaultRollback, 0, 2);
  const structural = Math.round(
    WEIGHT_HYPERPARAMS.structuralBase +
      WEIGHT_HYPERPARAMS.structuralScale *
        (WEIGHT_HYPERPARAMS.structuralMeanBlend *
          (WEIGHT_HYPERPARAMS.structuralCouplingWeight * coupling +
            WEIGHT_HYPERPARAMS.structuralRollbackWeight * rollback) +
          WEIGHT_HYPERPARAMS.structuralMaxBlend * Math.max(coupling, rollback)),
  );

  const margin = clampNumber(node.dominanceMargin ?? 0, 0, 1);
  const groundingNorm = clampNumber(node.evidenceGrounding ?? 0, 0, 1);
  let provenance = 0;
  switch (node.provenance) {
    case "USER_EXPLICIT_HITL":
      provenance = WEIGHT_HYPERPARAMS.provenanceHitl;
      break;
    case "SYSTEM1_ESCALATED_DIRECT":
    case "SYSTEM2_ESCALATED_APS":
      provenance =
        WEIGHT_HYPERPARAMS.provenanceEscalatedBase +
        Math.round(WEIGHT_HYPERPARAMS.provenanceEscalatedMarginScale * margin);
      break;
    case "SYSTEM1_PRIMARY_DIRECT":
    case "SYSTEM1_DIRECT_APS":
      provenance =
        WEIGHT_HYPERPARAMS.provenancePrimaryBase +
        Math.round(WEIGHT_HYPERPARAMS.provenancePrimaryMarginScale * margin);
      break;
    case "SYSTEM1_CONSERVATIVE":
      provenance = Math.round(
        WEIGHT_HYPERPARAMS.provenanceConservativeScale * margin * groundingNorm,
      );
      break;
    default:
      provenance = 0;
      break;
  }

  const { directWeightSum, indirectWeightSum } = collectTransitiveDependents(
    node.decisionId,
    allNodes,
    edges,
  );
  const effectiveDependents =
    directWeightSum + WEIGHT_HYPERPARAMS.indirectDependentFactor * indirectWeightSum;
  const topology =
    effectiveDependents === 0
      ? 0
      : Math.round(
          WEIGHT_HYPERPARAMS.topologyMax *
            (1 - Math.exp(-WEIGHT_HYPERPARAMS.topologyDecayK * effectiveDependents)),
        );

  const uniqueSections = deduplicateAnchoredSections(node.affectedSections ?? []);
  let surface = 0;
  if (uniqueSections.length > 0) {
    const uniqueFiles = new Set(uniqueSections.map((s) => s.fileId));
    let sectionWeightSum = 0;
    for (const section of uniqueSections) {
      const pathWeight = ARCHITECTURAL_PATH_REGEX.test(section.relativePath ?? "")
        ? WEIGHT_HYPERPARAMS.surfaceArchitecturalPathWeight
        : WEIGHT_HYPERPARAMS.surfaceDefaultPathWeight;
      sectionWeightSum += pathWeight;
    }
    const surfaceEff =
      sectionWeightSum +
      WEIGHT_HYPERPARAMS.surfaceCrossFilePenalty * Math.max(0, uniqueFiles.size - 1);
    surface = Math.round(
      WEIGHT_HYPERPARAMS.surfaceMax *
        (1 - Math.exp(-WEIGHT_HYPERPARAMS.surfaceDecayK * surfaceEff)),
    );
  }

  const groundingMax = node.semanticDrift
    ? WEIGHT_HYPERPARAMS.groundingDriftedMax
    : WEIGHT_HYPERPARAMS.groundingNormalMax;
  const grounding = Math.round(groundingMax * groundingNorm);

  const confirmations = Math.max(0, node.confirmationCount ?? 0);
  const driftPenalty = node.semanticDrift
    ? WEIGHT_HYPERPARAMS.empiricalDriftPenalty
    : 0;
  const empirical = Math.max(
    0,
    Math.min(
      WEIGHT_HYPERPARAMS.empiricalMax,
      WEIGHT_HYPERPARAMS.empiricalPerConfirmation * confirmations - driftPenalty,
    ),
  );

  const baseTotal = clampNumber(
    structural + provenance + topology + surface + grounding + empirical,
    WEIGHT_HYPERPARAMS.totalMin,
    WEIGHT_HYPERPARAMS.totalMax,
  );

  return {
    total: baseTotal,
    baseTotal,
    effectiveTotal: baseTotal,
    structural,
    provenance,
    topology,
    surface,
    grounding,
    empirical,
  };
}

/**
 * Reverse-Topological (`Post-Order DFS`, leaves-to-roots) Gated Hard-Edge AGM `EE2`
 * (`SRS-01` §5.2). Never mutates `allNodes` or `edges`.
 */
export function recomputeEffectiveWeightsPostOrder(
  targetRootIds: readonly string[],
  allNodes: Readonly<Record<string, DecisionGraphNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge> = [],
): Record<string, DecisionGraphNode> {
  const cloned = cloneMasterLedger(allNodes as Record<string, DecisionGraphNode>);
  const impactedIds = collectTransitiveAncestors(targetRootIds, cloned, edges);

  const baseBreakdowns = new Map<string, ChangeWeightBreakdown>();
  for (const id of impactedIds) {
    const node = cloned[id];
    if (!node) continue;
    baseBreakdowns.set(id, computeDecisionChangeWeight(node, cloned, edges));
  }

  // Hard-gated child adjacency: parentId -> eligible IN childIds
  const hardChildren = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge || !isActiveStructuralEdge(edge)) continue;
    if (edge.edgeStrength !== "HARD_PREREQUISITE") continue;
    const isEligibleConfidence =
      (edge.confidence ?? 0) >= WEIGHT_HYPERPARAMS.ee2MinEdgeConfidence ||
      edge.source === "USER_EXPLICIT_HITL";
    if (!isEligibleConfidence) continue;

    const childId = edge.sourceDecisionId.trim();
    const parentId = edge.targetDecisionId.trim();
    const childNode = cloned[childId];
    const parentNode = cloned[parentId];
    if (!childNode || !parentNode || !isDecisionNodeActive(childNode)) continue;

    let list = hardChildren.get(parentId);
    if (!list) {
      list = [];
      hardChildren.set(parentId, list);
    }
    if (!list.includes(childId)) {
      list.push(childId);
    }
  }

  const memo = new Map<string, number>();
  const visiting = new Set<string>();

  const computeWeff = (id: string): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;

    const node = cloned[id];
    if (!node) return WEIGHT_HYPERPARAMS.totalMin;

    let breakdown = baseBreakdowns.get(id);
    if (!breakdown) {
      breakdown = computeDecisionChangeWeight(node, cloned, edges);
      baseBreakdowns.set(id, breakdown);
    }
    const baseTotal = breakdown.baseTotal ?? breakdown.total;

    if (visiting.has(id)) {
      return baseTotal;
    }

    visiting.add(id);
    let maxWeight = baseTotal;
    for (const childId of hardChildren.get(id) ?? []) {
      const childWeff = computeWeff(childId);
      if (childWeff > maxWeight) {
        maxWeight = childWeff;
      }
    }
    visiting.delete(id);

    memo.set(id, maxWeight);
    return maxWeight;
  };

  for (const id of impactedIds) {
    const node = cloned[id];
    const baseBreakdown = baseBreakdowns.get(id);
    if (!node || !baseBreakdown) continue;

    const wBase = baseBreakdown.baseTotal ?? baseBreakdown.total;
    const wEff = computeWeff(id);
    cloned[id] = {
      ...node,
      changeWeight: {
        ...baseBreakdown,
        baseTotal: wBase,
        effectiveTotal: wEff,
        total: wEff,
      },
      isLoadBearing:
        wEff >= WEIGHT_HYPERPARAMS.loadBearingWeightThreshold ||
        node.impactTier === "CORE_ARCHITECTURAL",
    };
  }

  return cloned;
}

/**
 * Computes permanent intrinsic `impactTier` from structural coupling, rollback cost,
 * and parent context weight (`SRS-01` §5.2).
 */
export function computePermanentImpactTier(
  couplingLevel: number,
  rollbackCost: number,
  parentContextWeight: number = 0,
): "CORE_ARCHITECTURAL" | "PERIPHERAL" {
  const coupling = clampNumber(couplingLevel, 0, 2);
  const rollback = clampNumber(rollbackCost, 0, 2);
  const contextWeight = clampNumber(parentContextWeight, 0, 100);
  const rStruct = Math.min(
    2,
    Math.max(coupling, rollback, (coupling + rollback) / 1.8) +
      0.25 * (contextWeight / 100),
  );
  return rStruct >= 1.5 ? "CORE_ARCHITECTURAL" : "PERIPHERAL";
}

// ============================================================================
// 7. Pure In-Memory Provisional Projection (SRS-05 §2.5)
// ============================================================================

/**
 * Builds a side-effect-free in-memory provisional projection of `masterLedger`
 * incorporating `cutoffSurvivingIds` (`STALE -> IN`), newly settled decisions,
 * `SUPERSEDED` lineage transitions, multi-wave `STALE` child marking, and
 * recomputed `changeWeight.baseTotal` (`SRS-05` §2.5).
 */
export function buildProvisionalLedgerProjection(
  masterLedger: Readonly<Record<string, DecisionGraphNode>>,
  scoredDecisions: ReadonlyArray<ProvisionalDecisionCandidate>,
  ledgerEdges: ReadonlyArray<DirectedDecisionEdge> = [],
  cutoffSurvivingIds: ReadonlySet<string> = new Set(),
): Record<string, DecisionGraphNode> {
  const projected: Record<string, DecisionGraphNode> = cloneMasterLedger(
    masterLedger as Record<string, DecisionGraphNode>,
  );

  for (const survivorId of cutoffSurvivingIds) {
    const survivor = projected[survivorId];
    if (survivor && survivor.lifecycleStatus === "STALE") {
      projected[survivorId] = {
        ...survivor,
        lifecycleStatus: "IN",
      };
    }
  }

  const settledIds = new Set<string>();
  for (const item of scoredDecisions) {
    if (
      item &&
      (item.status === "APPROVED_DIRECT" || item.status === "APPROVED_CONSERVATIVE") &&
      item.decisionId.trim().length > 0
    ) {
      settledIds.add(item.decisionId.trim());
    }
  }

  const newlySettledIds: string[] = [];
  const childrenToMarkStale = new Set<string>();

  for (const item of scoredDecisions) {
    if (
      !item ||
      (item.status !== "APPROVED_DIRECT" && item.status !== "APPROVED_CONSERVATIVE")
    ) {
      continue;
    }
    const decId = item.decisionId.trim();
    if (!decId || isSystemReservedDecisionId(decId)) continue;

    const prior = projected[decId];
    const supersededTargetId = item.reopenedFromDecisionId?.trim();
    const supersededNode =
      supersededTargetId && supersededTargetId !== decId
        ? projected[supersededTargetId]
        : undefined;

    const inheritedDependedBy = new Set<string>(prior?.dependedBy ?? []);
    if (supersededNode) {
      projected[supersededTargetId!] = {
        ...supersededNode,
        lifecycleStatus: "SUPERSEDED",
        supersededByDecisionId: decId,
      };
      for (const childId of supersededNode.dependedBy ?? []) {
        inheritedDependedBy.add(childId);
        const childNode = projected[childId];
        if (childNode) {
          projected[childId] = {
            ...childNode,
            dependsOn: Array.from(
              new Set(
                childNode.dependsOn.map((depId) =>
                  depId === supersededTargetId ? decId : depId,
                ),
              ),
            ),
          };
        }
      }
    }

    const resolvedImpactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL" =
      item.impactTier ?? prior?.impactTier ?? "PERIPHERAL";
    const resolvedSelectedOptionKey =
      item.selectedOptionKey ?? prior?.selectedOptionKey ?? "default_choice";
    const optionChangedOrSuperseded =
      Boolean(supersededNode) ||
      (prior !== undefined && prior.selectedOptionKey !== resolvedSelectedOptionKey);

    const projectedNode: DecisionGraphNode = {
      ...(prior ?? {}),
      decisionId: decId,
      topicSlug: item.topicSlug ?? prior?.topicSlug ?? decId,
      questionPrompt: item.questionPrompt ?? prior?.questionPrompt ?? decId,
      conceptTags: item.conceptTags
        ? [...item.conceptTags]
        : [...(prior?.conceptTags ?? [])],
      selectedOptionKey: resolvedSelectedOptionKey,
      selectionRationale: item.selectionRationale ?? prior?.selectionRationale ?? "",
      runnerUpOptionKey: item.runnerUpOptionKey ?? prior?.runnerUpOptionKey ?? null,
      evaluatedAlternatives: item.evaluatedAlternatives
        ? [...item.evaluatedAlternatives]
        : [...(prior?.evaluatedAlternatives ?? [])],
      status: item.status,
      lifecycleStatus: "IN",
      impactTier: resolvedImpactTier,
      isLoadBearing: item.isLoadBearing ?? resolvedImpactTier === "CORE_ARCHITECTURAL",
      dependsOn: item.dependsOnDecisionIds
        ? [...item.dependsOnDecisionIds]
        : [...(prior?.dependsOn ?? [])],
      dependedBy: Array.from(inheritedDependedBy),
      affectedSections: item.affectedSections
        ? [...item.affectedSections]
        : [...(prior?.affectedSections ?? [])],
      provenance:
        (item.provenance as DecisionProvenance | undefined) ?? prior?.provenance,
      couplingLevel: item.couplingLevel ?? prior?.couplingLevel,
      rollbackCost: item.rollbackCost ?? prior?.rollbackCost,
      dominanceMargin: item.dominanceMargin ?? prior?.dominanceMargin,
      evidenceGrounding: item.evidenceGrounding ?? prior?.evidenceGrounding,
      semanticDrift: false,
    };

    projected[decId] = projectedNode;
    newlySettledIds.push(decId);

    if (optionChangedOrSuperseded) {
      for (const childId of projectedNode.dependedBy) {
        if (!settledIds.has(childId) && !cutoffSurvivingIds.has(childId)) {
          childrenToMarkStale.add(childId);
        }
      }
    }
  }

  for (const childId of childrenToMarkStale) {
    const child = projected[childId];
    if (child && isDecisionNodeActive(child)) {
      projected[childId] = {
        ...child,
        lifecycleStatus: "STALE",
      };
    }
  }

  for (const decId of newlySettledIds) {
    const node = projected[decId];
    if (!node) continue;
    const baseWeight = computeDecisionChangeWeight(node, projected, ledgerEdges);
    projected[decId] = {
      ...node,
      changeWeight: {
        ...baseWeight,
        baseTotal: baseWeight.baseTotal ?? baseWeight.total,
      },
    };
  }

  return projected;
}

// ============================================================================
// 8. ScopedSemanticNogood Engine (SRS-05 §3.2–3.4)
// ============================================================================

function toCanonicalAssignmentKeys(nogood: ScopedSemanticNogood): string[] {
  return nogood.conflictingAssignments
    .map((p) => `${p.decisionId.trim()}\u0000${p.optionKey.trim()}`)
    .sort();
}

function isSubsetKeys(
  subset: readonly string[],
  superset: readonly string[],
): boolean {
  if (subset.length > superset.length) return false;
  for (const key of subset) {
    if (!superset.includes(key)) return false;
  }
  return true;
}

export function isValidNogoodCandidate(candidate: ScopedSemanticNogood): boolean {
  if (!candidate || !Array.isArray(candidate.conflictingAssignments)) {
    return false;
  }
  const r = candidate.conflictingAssignments.length;
  if (r < 2 || r > 3) return false;

  const distinctDecisions = new Set(
    candidate.conflictingAssignments.map((p) => p.decisionId.trim()),
  );
  if (distinctDecisions.size !== r) return false;

  if (
    candidate.conflictingAssignments.some(
      (p) => p.decisionId.trim().length === 0 || p.optionKey.trim().length === 0,
    )
  ) {
    return false;
  }

  if (
    candidate.source !== "USER_EXPLICIT_HITL" &&
    (!Number.isFinite(candidate.confidence) ||
      candidate.confidence < NOGOOD_MIN_CONFIDENCE)
  ) {
    return false;
  }

  if (
    candidate.status === "RESOLVED_BY_BRIDGE" &&
    (typeof candidate.resolvedByDecisionId !== "string" ||
      candidate.resolvedByDecisionId.trim().length === 0)
  ) {
    return false;
  }

  return true;
}

/**
 * Deterministically inserts a sanitized `ScopedSemanticNogood` with minimal-set
 * subsumption and enforces `maxActiveNogoods` (500) in `O(|N|)` per insertion.
 */
export function upsertScopedSemanticNogood(
  existingNogoods: readonly ScopedSemanticNogood[],
  candidate: ScopedSemanticNogood,
  maxActiveNogoods: number = MAX_ACTIVE_NOGOODS,
): ScopedSemanticNogood[] {
  if (!isValidNogoodCandidate(candidate)) {
    return [...existingNogoods];
  }

  const candidateKeys = toCanonicalAssignmentKeys(candidate);
  const active: ScopedSemanticNogood[] = [];
  const inactive: ScopedSemanticNogood[] = [];

  for (const item of existingNogoods) {
    if (item.status === "ACTIVE") {
      active.push(item);
    } else {
      inactive.push(item);
    }
  }

  if (candidate.status !== "ACTIVE") {
    const remainingActive = active.filter((n) => n.nogoodId !== candidate.nogoodId);
    const updatedInactive = [
      ...inactive.filter((n) => n.nogoodId !== candidate.nogoodId),
      candidate,
    ];
    return [...remainingActive, ...updatedInactive];
  }

  // 1. Reject candidate if already subsumed by an existing minimal ACTIVE nogood
  for (const existing of active) {
    const existingKeys = toCanonicalAssignmentKeys(existing);
    if (isSubsetKeys(existingKeys, candidateKeys)) {
      return [...existingNogoods];
    }
  }

  // 2. Prune any existing ACTIVE nogood strictly subsumed by candidate
  const keptActive = active.filter((existing) => {
    const existingKeys = toCanonicalAssignmentKeys(existing);
    return !isSubsetKeys(candidateKeys, existingKeys);
  });
  keptActive.push(candidate);

  // 3. Deterministic 5-priority cap enforcement when active count > maxActiveNogoods
  if (keptActive.length > maxActiveNogoods) {
    keptActive.sort((a, b) => {
      const aHitl = a.source === "USER_EXPLICIT_HITL" ? 1 : 0;
      const bHitl = b.source === "USER_EXPLICIT_HITL" ? 1 : 0;
      if (bHitl !== aHitl) return bHitl - aHitl;

      if (a.conflictingAssignments.length !== b.conflictingAssignments.length) {
        return a.conflictingAssignments.length - b.conflictingAssignments.length;
      }

      if (b.confidence !== a.confidence) return b.confidence - a.confidence;

      const timeDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;

      return a.nogoodId.localeCompare(b.nogoodId);
    });
    keptActive.length = maxActiveNogoods;
  }

  return [...keptActive, ...inactive];
}

export function selectCycleScopedNogoods(
  allNogoods: readonly ScopedSemanticNogood[],
  activeDecisionIds: ReadonlySet<string>,
  activeConceptTags: ReadonlySet<string>,
): ScopedSemanticNogood[] {
  const normalizedActiveTags = new Set(
    Array.from(activeConceptTags, (tag) => tag.trim().toLowerCase()).filter(Boolean),
  );
  return allNogoods.filter((nogood) => {
    if (nogood.status !== "ACTIVE") return false;
    const matchesDecision = nogood.conflictingAssignments.some((p) =>
      activeDecisionIds.has(p.decisionId),
    );
    if (matchesDecision) return true;
    return nogood.conceptTags.some((tag) =>
      normalizedActiveTags.has(tag.trim().toLowerCase()),
    );
  });
}

export function findViolatedActiveNogood(
  decisionId: string,
  candidateOptionKey: string,
  activeNogoods: readonly ScopedSemanticNogood[],
  provisionalLedger: Readonly<Record<string, DecisionGraphNode>>,
): ScopedSemanticNogood | null {
  for (const nogood of activeNogoods) {
    if (nogood.status !== "ACTIVE") continue;
    const matchesCandidate = nogood.conflictingAssignments.some(
      (p) => p.decisionId === decisionId && p.optionKey === candidateOptionKey,
    );
    if (!matchesCandidate) continue;

    const allOtherParticipantsIn = nogood.conflictingAssignments.every((p) => {
      if (p.decisionId === decisionId) return true;
      const node = provisionalLedger[p.decisionId];
      return (
        node !== undefined &&
        isDecisionNodeActive(node) &&
        node.selectedOptionKey === p.optionKey
      );
    });

    if (allOtherParticipantsIn) {
      return nogood;
    }
  }
  return null;
}

// ============================================================================
// 9. Three-Zone Relational Confidence Routing & Anti-Domino Gate (SRS-01 §5.3)
// ============================================================================

/**
 * Routes a `REOPENS_OR_OVERRIDES` link by confidence (`SRS-01` §5.3):
 * - `< 0.45`: `INDEPENDENT`
 * - `[0.45, 0.70)`: `INDEPENDENT` for peripheral `W_eff < 40`, else `AMBIGUITY_GUARD`
 * - `>= 0.70`: `FULL_GATE`
 */
export function routeRelationalLinkConfidence(
  rel: Pick<LinkedAssumptionRelationInput, "confidence">,
  priorNode: DecisionGraphNode,
  allNodes: Readonly<Record<string, DecisionGraphNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge> = [],
): RelationalConfidenceRoute {
  const confidence =
    typeof rel.confidence === "number" && Number.isFinite(rel.confidence)
      ? rel.confidence
      : 1.0;

  if (confidence < WEIGHT_HYPERPARAMS.relationalConfidenceIndependentMax) {
    return "INDEPENDENT";
  }

  if (confidence < WEIGHT_HYPERPARAMS.relationalConfidenceFullGateMin) {
    const computedWeight = computeDecisionChangeWeight(priorNode, allNodes, edges);
    const wEff =
      priorNode.changeWeight?.effectiveTotal ??
      computedWeight.effectiveTotal ??
      computedWeight.total;

    if (
      wEff < WEIGHT_HYPERPARAMS.peripheralAmbiguityBypassMaxWeight &&
      priorNode.impactTier !== "CORE_ARCHITECTURAL" &&
      priorNode.provenance !== "USER_EXPLICIT_HITL"
    ) {
      return "INDEPENDENT";
    }
    return "AMBIGUITY_GUARD";
  }

  return "FULL_GATE";
}

/**
 * Evaluates the Anti-Domino Gate (`ADR-014` / `SRS-01` §5.3) using `W_eff`,
 * active `IN` structural transitive dependents `D^+`, and the dual safety check
 * (`intentType === "DIRECT_USER_INSTRUCTION" && isExplicitUserOverrideRequest === true`).
 */
export function evaluateAntiDominoGate(
  assumption: {
    intentType: "DIRECT_USER_INSTRUCTION" | "INFERRED_COLLATERAL_ASSUMPTION";
    isExplicitUserOverrideRequest?: boolean;
  },
  priorNode: ATMSDecisionNode,
  allNodes: Readonly<Record<string, ATMSDecisionNode>>,
  edges: ReadonlyArray<DirectedDecisionEdge> = [],
): AntiDominoGateVerdict {
  const weight = computeDecisionChangeWeight(priorNode, allNodes, edges);
  const wEff =
    priorNode.changeWeight?.effectiveTotal ?? weight.effectiveTotal ?? weight.total;
  const { totalCount: transitiveDependents } = collectTransitiveDependents(
    priorNode.decisionId,
    allNodes,
    edges,
  );

  const isConfirmedDirectOverride =
    assumption.intentType === "DIRECT_USER_INSTRUCTION" &&
    assumption.isExplicitUserOverrideRequest === true;

  if (!isConfirmedDirectOverride) {
    if (
      wEff >= WEIGHT_HYPERPARAMS.peripheralAmbiguityBypassMaxWeight ||
      priorNode.provenance === "USER_EXPLICIT_HITL" ||
      priorNode.impactTier === "CORE_ARCHITECTURAL"
    ) {
      return "CONSTRAINED_BY_PRIOR";
    }
    if (wEff >= 25 || transitiveDependents >= 1) {
      return "ESCALATE_TO_HITL";
    }
    return "LOCALIZED_OVERRIDE";
  }

  if (
    wEff >= WEIGHT_HYPERPARAMS.loadBearingWeightThreshold ||
    priorNode.impactTier === "CORE_ARCHITECTURAL" ||
    transitiveDependents >= 1
  ) {
    return "ESCALATE_TO_HITL";
  }
  return "LOCALIZED_OVERRIDE";
}
