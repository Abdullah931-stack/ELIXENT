/**
 * Elixent Native Graph Engine Assembly (ADR-009, ADR-010 & SRS-01 §3.1–§3.2)
 *
 * Assembles the 9+1 replay-safe canonical nodes and deterministic
 * state-predicate routing gates (`G-01..G-06` + `G-PSVG`) on `ElixentNativeGraphRunner`.
 *
 * Topology:
 * - Entry: `intent_and_scope_router_node` (Node 1)
 * - Gates: `G-01..G-06`, `gateAfterHitlClarification`, `G-PSVG`
 * - Terminal (`null` / END): `workspace_mutator_node` (Node 8) & `direct_response_node` (Node 9)
 * - Max super-steps: 35 (`DEFAULT_MAX_SUPER_STEPS`)
 */

import {
  DEFAULT_MAX_SUPER_STEPS,
  ElixentNativeGraphRunner,
  type AgentGraphGateFn,
  type AgentGraphNodeFn,
} from "@/core/agent/engine/runner";
import {
  isActiveStructuralEdge,
  isDecisionNodeActive,
  isSystemReservedDecisionId,
} from "@/core/agent/atms/dag";
import { buildProvisionalLedgerProjection } from "@/core/agent/atms/invalidation";
import {
  MAX_REVALIDATION_WAVES,
  type AgentGraphState,
} from "@/core/agent/state";

// 9+1 Replay-Safe Canonical Nodes (7 metered nodes are already wrapped once inside their modules)
import { intentAndScopeRouterNode } from "./nodes/orchestrator-node";
import { searchDiscoveryNode } from "./nodes/search-nodes";
import {
  assumptionExtractorNode,
  conflictAndWeightGateNode,
} from "./nodes/assumption-and-linker-nodes";
import { jevConformalScorerNode } from "./nodes/jev-scoring-nodes";
import { hitlClarificationNode } from "./nodes/hitl-nodes";
import {
  ledgerCommitNode,
  postSettlementViabilityGateNode,
} from "./nodes/resolution-and-ledger-nodes";
import { workspaceMutatorNode } from "./nodes/document-writer-node";
import { directResponseNode } from "./nodes/direct-response-node";

// ---------------------------------------------------------------------------
// Canonical 9+1 Node Identifiers (SRS-01 §3.1)
// ---------------------------------------------------------------------------

/** Node 1: Stage 0 Intent & Scope Router */
export const INTENT_AND_SCOPE_ROUTER_NODE = "intent_and_scope_router_node";

/** Node 2: Stage 1 Search Discovery */
export const SEARCH_DISCOVERY_NODE = "search_discovery_node";

/** Node 3: Stage 2 Assumption Extractor */
export const ASSUMPTION_EXTRACTOR_NODE = "assumption_extractor_node";

/** Node 4: Stage 2 Conflict & Weight Gate (ATMS + Anti-Domino) */
export const CONFLICT_AND_WEIGHT_GATE_NODE = "conflict_and_weight_gate_node";

/** Node 5: Stage 3–4 JEV Conformal Scorer */
export const JEV_CONFORMAL_SCORER_NODE = "jev_conformal_scorer_node";

/** Node 6: Stage 6 HITL Clarification & Deletion Approval */
export const HITL_CLARIFICATION_NODE = "hitl_clarification_node";

/** Node 6b: Stage 5b Post-Settlement Viability Gate */
export const POST_SETTLEMENT_VIABILITY_GATE_NODE =
  "post_settlement_viability_gate_node";

/** Node 7: Stage 5 ATMS Ledger Commit */
export const LEDGER_COMMIT_NODE = "ledger_commit_node";

/** Node 8: Stage 7 Workspace Mutator (Diff3 / Ghost / File Lifecycle) */
export const WORKSPACE_MUTATOR_NODE = "workspace_mutator_node";

/** Node 9: Stage 7 Direct Conversational / Query Response */
export const DIRECT_RESPONSE_NODE = "direct_response_node";

// ---------------------------------------------------------------------------
// Deterministic State-Predicate Routing Gates (SRS-01 §3.2)
// ---------------------------------------------------------------------------

/**
 * Gate G-01 (from Node 1 `intent_and_scope_router_node`):
 * - `CHAT_ONLY` -> `direct_response_node` (Node 9)
 * - All other intents -> `search_discovery_node` (Node 2)
 */
export const gateG01: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  if (state.classified_intent === "CHAT_ONLY") {
    return DIRECT_RESPONSE_NODE;
  }
  return SEARCH_DISCOVERY_NODE;
};

/**
 * Checks whether confirmed semantic drift exists on any governing decision
 * anchored to a target or inspected section.
 */
function hasConfirmedSemanticDriftOnTargetScope(
  state: Readonly<AgentGraphState>,
): boolean {
  if (state.stale_regeneration_queue.length > 0) {
    return true;
  }

  const targetFileIds = new Set(state.user_request.targetFileIds);
  const inspectedFileIds = new Set(
    state.search_report.evidenceItems.map((item) => item.fileId),
  );
  const hasScopedFiles = targetFileIds.size > 0 || inspectedFileIds.size > 0;

  const isAnchoredToScope = (
    affectedSections: ReadonlyArray<{ readonly fileId: string }>,
  ): boolean => {
    if (!hasScopedFiles || affectedSections.length === 0) {
      return true;
    }
    return affectedSections.some(
      (sec) => targetFileIds.has(sec.fileId) || inspectedFileIds.has(sec.fileId),
    );
  };

  for (const node of state.governing_constraints) {
    if (
      node.semanticDrift === true &&
      node.lifecycleStatus === "STALE" &&
      isAnchoredToScope(node.affectedSections ?? [])
    ) {
      return true;
    }
  }

  if (hasScopedFiles) {
    for (const node of Object.values(state.master_ledger)) {
      if (
        node &&
        !isSystemReservedDecisionId(node.decisionId) &&
        node.semanticDrift === true &&
        node.lifecycleStatus === "STALE" &&
        (node.affectedSections ?? []).some(
          (sec) =>
            targetFileIds.has(sec.fileId) || inspectedFileIds.has(sec.fileId),
        )
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Gate G-02 (from Node 2 `search_discovery_node`):
 * 1. `WORKSPACE_READ_SEARCH` | `DECISION_LEDGER_QUERY` -> `direct_response_node` (Node 9;
 *    confirmed drift is forwarded as non-blocking advisory).
 * 2. `FAST_LOCAL_EDIT` with confirmed semantic drift -> `assumption_extractor_node` (Node 3).
 * 3. `FAST_LOCAL_EDIT` without confirmed drift -> `workspace_mutator_node` (Node 8).
 * 4. `searchLoopOrigin === "G05_VACUUM"` -> `jev_conformal_scorer_node` (Node 5).
 * 5. All other intents -> `assumption_extractor_node` (Node 3).
 */
export const gateG02: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  if (
    state.classified_intent === "WORKSPACE_READ_SEARCH" ||
    state.classified_intent === "DECISION_LEDGER_QUERY"
  ) {
    return DIRECT_RESPONSE_NODE;
  }
  if (state.classified_intent === "FAST_LOCAL_EDIT") {
    if (hasConfirmedSemanticDriftOnTargetScope(state)) {
      return ASSUMPTION_EXTRACTOR_NODE;
    }
    return WORKSPACE_MUTATOR_NODE;
  }
  if (state.searchLoopOrigin === "G05_VACUUM") {
    return JEV_CONFORMAL_SCORER_NODE;
  }
  return ASSUMPTION_EXTRACTOR_NODE;
};

/**
 * Gate G-03 (from Node 3 `assumption_extractor_node`):
 * 1. Zero assumptions AND empty invalidation map -> `workspace_mutator_node` (Node 8).
 * 2. `bypassRelationalLinkingForStaleChild === true` -> `jev_conformal_scorer_node` (Node 5).
 * 3. Otherwise -> `conflict_and_weight_gate_node` (Node 4).
 */
export const gateG03: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  if (
    state.assumptions.length === 0 &&
    Object.keys(state.invalidation_map).length === 0
  ) {
    return WORKSPACE_MUTATOR_NODE;
  }
  if (state.bypassRelationalLinkingForStaleChild === true) {
    return JEV_CONFORMAL_SCORER_NODE;
  }
  return CONFLICT_AND_WEIGHT_GATE_NODE;
};

/**
 * Gate G-04 (from Node 4 `conflict_and_weight_gate_node`):
 * 1. `state.question_queue !== null` -> `hitl_clarification_node` (Node 6).
 * 2. `state.searchLoopOrigin === "G04_EVIDENCE_GAP" && state.search_loop_count < 3` -> `search_discovery_node` (Node 2).
 * 3. All assumptions have `constrainedByPrior === true` with zero unconstrained assumptions
 *    and zero pending mutations -> `direct_response_node` (Node 9).
 * 4. Otherwise -> `jev_conformal_scorer_node` (Node 5).
 */
export const gateG04: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  if (state.question_queue !== null) {
    return HITL_CLARIFICATION_NODE;
  }

  if (
    state.searchLoopOrigin === "G04_EVIDENCE_GAP" &&
    state.search_loop_count < 3
  ) {
    return SEARCH_DISCOVERY_NODE;
  }

  const allAssumptionsConstrained =
    state.assumptions.length > 0 &&
    state.assumptions.every((assumption) => assumption.constrainedByPrior === true);
  const hasZeroPendingMutations =
    Object.keys(state.invalidation_map).length === 0 &&
    state.pending_file_actions.length === 0 &&
    state.prose_ref_sync_targets.length === 0;

  if (allAssumptionsConstrained && hasZeroPendingMutations) {
    return DIRECT_RESPONSE_NODE;
  }

  return JEV_CONFORMAL_SCORER_NODE;
};

/**
 * Gate G-05 (from Node 5 `jev_conformal_scorer_node`):
 * 1. `state.searchLoopOrigin === "G05_VACUUM"` -> `search_discovery_node` (Node 2).
 * 2. `state.stale_regeneration_queue.length > 0` -> `assumption_extractor_node` (Node 3).
 * 3. `state.unresolved_ledger.length > 0` OR unapproved `DELETE_FILE` in `safe`/`semi_auto` -> `hitl_clarification_node` (Node 6).
 * 4. Otherwise -> `post_settlement_viability_gate_node` (Node 6b).
 */
export const gateG05: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  if (state.searchLoopOrigin === "G05_VACUUM") {
    return SEARCH_DISCOVERY_NODE;
  }

  if (state.stale_regeneration_queue.length > 0) {
    return ASSUMPTION_EXTRACTOR_NODE;
  }

  const hasUnapprovedDeletion = state.pending_file_actions.some(
    (action) =>
      action.type === "DELETE_FILE" &&
      action.approved !== true &&
      state.user_request.permissionMode !== "full_auto",
  );

  if (state.unresolved_ledger.length > 0 || hasUnapprovedDeletion) {
    return HITL_CLARIFICATION_NODE;
  }

  return POST_SETTLEMENT_VIABILITY_GATE_NODE;
};

/**
 * Outgoing gate from Node 6 (`hitl_clarification_node`) upon HITL resumption:
 * 1. Any unconstrained assumption (`!a.constrainedByPrior`) lacks a matching entry by
 *    decision ID in `state.scored_decisions` -> `jev_conformal_scorer_node` (Node 5).
 * 2. Wave-4 Post-HITL Guard: `state.revalidation_wave_depth >= MAX_REVALIDATION_WAVES` -> `ledger_commit_node` (Node 7).
 * 3. Otherwise -> `post_settlement_viability_gate_node` (Node 6b).
 */
export const gateAfterHitlClarification: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  const scoredIds = new Set<string>();
  for (const scored of state.scored_decisions) {
    scoredIds.add(scored.decisionId);
    if (scored.reopenedFromDecisionId) {
      scoredIds.add(scored.reopenedFromDecisionId);
    }
  }

  const hasUnscoredUnconstrainedAssumption = state.assumptions.some((assumption) => {
    if (assumption.constrainedByPrior === true) {
      return false;
    }
    if (scoredIds.has(assumption.assumptionId)) {
      return false;
    }
    if (
      assumption.reopenedFromDecisionId &&
      scoredIds.has(assumption.reopenedFromDecisionId)
    ) {
      return false;
    }
    return true;
  });

  if (hasUnscoredUnconstrainedAssumption) {
    return JEV_CONFORMAL_SCORER_NODE;
  }

  if (state.revalidation_wave_depth >= MAX_REVALIDATION_WAVES) {
    return LEDGER_COMMIT_NODE;
  }

  return POST_SETTLEMENT_VIABILITY_GATE_NODE;
};

/**
 * Gate G-PSVG (from Node 6b `post_settlement_viability_gate_node`):
 * 1. `state.question_queue !== null` -> `hitl_clarification_node` (Node 6).
 * 2. `state.stale_regeneration_queue.length > 0` -> `assumption_extractor_node` (Node 3).
 * 3. `state.assumptions` has an item with `revalidationOrigin === "ATMS_STALE_RESCORE"`
 *    lacking `APPROVED_DIRECT | APPROVED_CONSERVATIVE` in `scored_decisions` and absent
 *    from `cutoff_surviving_ids` -> `jev_conformal_scorer_node` (Node 5).
 * 4. `state.revalidation_wave_depth < MAX_REVALIDATION_WAVES` AND provisional ledger
 *    projection has at least one ready `STALE` child whose direct `DEPENDS_ON`/`REFINES`
 *    parents are all `IN` -> `post_settlement_viability_gate_node` (Node 6b).
 * 5. Otherwise -> `ledger_commit_node` (Node 7).
 */
export const gateGPSVG: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  if (state.question_queue !== null) {
    return HITL_CLARIFICATION_NODE;
  }

  if (state.stale_regeneration_queue.length > 0) {
    return ASSUMPTION_EXTRACTOR_NODE;
  }

  const cutoffSurvivingSet = new Set(state.cutoff_surviving_ids);
  const approvedScoredIds = new Set<string>();
  for (const scored of state.scored_decisions) {
    if (
      scored.status === "APPROVED_DIRECT" ||
      scored.status === "APPROVED_CONSERVATIVE"
    ) {
      approvedScoredIds.add(scored.decisionId);
      if (scored.reopenedFromDecisionId) {
        approvedScoredIds.add(scored.reopenedFromDecisionId);
      }
    }
  }

  const hasPendingAtmsStaleRescore = state.assumptions.some((assumption) => {
    if (assumption.revalidationOrigin !== "ATMS_STALE_RESCORE") {
      return false;
    }
    const candidateIds = [
      assumption.assumptionId,
      ...(assumption.reopenedFromDecisionId
        ? [assumption.reopenedFromDecisionId]
        : []),
    ];
    const isApproved = candidateIds.some((id) => approvedScoredIds.has(id));
    const isCutoffSurvivor = candidateIds.some((id) =>
      cutoffSurvivingSet.has(id),
    );
    return !isApproved && !isCutoffSurvivor;
  });

  if (hasPendingAtmsStaleRescore) {
    return JEV_CONFORMAL_SCORER_NODE;
  }

  if (state.revalidation_wave_depth < MAX_REVALIDATION_WAVES) {
    const projectedLedger = buildProvisionalLedgerProjection(
      state.master_ledger,
      state.scored_decisions,
      state.ledger_edges,
      cutoffSurvivingSet,
    );

    const hasReadyStaleChild = Object.values(projectedLedger).some((node) => {
      if (
        !node ||
        isSystemReservedDecisionId(node.decisionId) ||
        node.lifecycleStatus !== "STALE" ||
        cutoffSurvivingSet.has(node.decisionId)
      ) {
        return false;
      }

      const directEdgeParents = state.ledger_edges
        .filter(
          (edge) =>
            isActiveStructuralEdge(edge) &&
            edge.sourceDecisionId === node.decisionId,
        )
        .map((edge) => edge.targetDecisionId);

      const parentIds = new Set<string>([
        ...(node.dependsOn ?? []),
        ...directEdgeParents,
      ]);

      return Array.from(parentIds).every((parentId) => {
        const parent = projectedLedger[parentId];
        return !parent || isDecisionNodeActive(parent);
      });
    });

    if (hasReadyStaleChild) {
      return POST_SETTLEMENT_VIABILITY_GATE_NODE;
    }
  }

  return LEDGER_COMMIT_NODE;
};

/**
 * Gate G-06 (from Node 7 `ledger_commit_node`):
 * - Non-empty mutation guard: no `invalidation_map`, `prose_ref_sync_targets`, or
 *   `pending_file_actions` pending -> `direct_response_node` (Node 9).
 * - Otherwise -> `workspace_mutator_node` (Node 8).
 */
export const gateG06: AgentGraphGateFn = (
  state: Readonly<AgentGraphState>,
): string => {
  if (
    Object.keys(state.invalidation_map).length === 0 &&
    state.prose_ref_sync_targets.length === 0 &&
    state.pending_file_actions.length === 0
  ) {
    return DIRECT_RESPONSE_NODE;
  }
  return WORKSPACE_MUTATOR_NODE;
};

// ---------------------------------------------------------------------------
// Native Graph Runner Factory & Production Singleton
// ---------------------------------------------------------------------------

/**
 * Options for constructing an `ElixentNativeGraphRunner` instance.
 */
export interface ElixentAgentGraphOptions {
  readonly maxSuperSteps?: number;
}

/**
 * Factory function assembling all 9+1 canonical nodes and deterministic
 * routing gates (`G-01..G-06`, `gateAfterHitlClarification`, `G-PSVG`) onto
 * `ElixentNativeGraphRunner`.
 */
export function createElixentAgentGraph(
  options?: ElixentAgentGraphOptions,
): ElixentNativeGraphRunner {
  const nodes: Record<string, AgentGraphNodeFn> = {
    [INTENT_AND_SCOPE_ROUTER_NODE]: intentAndScopeRouterNode,
    [SEARCH_DISCOVERY_NODE]: searchDiscoveryNode,
    [ASSUMPTION_EXTRACTOR_NODE]: assumptionExtractorNode,
    [CONFLICT_AND_WEIGHT_GATE_NODE]: conflictAndWeightGateNode,
    [JEV_CONFORMAL_SCORER_NODE]: jevConformalScorerNode,
    [HITL_CLARIFICATION_NODE]: hitlClarificationNode,
    [POST_SETTLEMENT_VIABILITY_GATE_NODE]: postSettlementViabilityGateNode,
    [LEDGER_COMMIT_NODE]: ledgerCommitNode,
    [WORKSPACE_MUTATOR_NODE]: workspaceMutatorNode,
    [DIRECT_RESPONSE_NODE]: directResponseNode,
  };

  const edges: Record<string, string | AgentGraphGateFn | null> = {
    [INTENT_AND_SCOPE_ROUTER_NODE]: gateG01,
    [SEARCH_DISCOVERY_NODE]: gateG02,
    [ASSUMPTION_EXTRACTOR_NODE]: gateG03,
    [CONFLICT_AND_WEIGHT_GATE_NODE]: gateG04,
    [JEV_CONFORMAL_SCORER_NODE]: gateG05,
    [HITL_CLARIFICATION_NODE]: gateAfterHitlClarification,
    [POST_SETTLEMENT_VIABILITY_GATE_NODE]: gateGPSVG,
    [LEDGER_COMMIT_NODE]: gateG06,
    [WORKSPACE_MUTATOR_NODE]: null,
    [DIRECT_RESPONSE_NODE]: null,
  };

  return new ElixentNativeGraphRunner({
    entryNodeId: INTENT_AND_SCOPE_ROUTER_NODE,
    nodes,
    edges,
    maxSuperSteps: options?.maxSuperSteps ?? DEFAULT_MAX_SUPER_STEPS,
  });
}

/**
 * Type alias for the Elixent Native Graph Engine runner.
 */
export type ElixentAgentGraph = ElixentNativeGraphRunner;

/**
 * Production singleton instance of the Elixent Native Graph Engine.
 */
export const elixentAgentGraph: ElixentNativeGraphRunner =
  createElixentAgentGraph();
