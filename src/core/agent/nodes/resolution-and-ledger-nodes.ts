/**
 * Stage 4-5 Post-Settlement Viability Gate (Node 6b) & ATMS Ledger Commit (Node 7)
 *
 * Implements:
 * 1. `postSettlementViabilityGateNode` (Node 6b, metered once via `withMeteredNodeGate`):
 *    - Evaluates ready `STALE` children against 4-arg `buildProvisionalLedgerProjection`.
 *    - Enforces `0.85 / 0.80` viability cutoff and `pAbstain >= 0.25` (`insufficient_evidence`).
 *    - Emits `cutoff_surviving_ids`, `prose_ref_sync_targets` (`proseRefSyncOnly: true`),
 *      `RESCORE_EXISTING_OPTIONS` assumptions (stripping `rationaleAndPremises`), and
 *      `<= 1` `REGENERATE_OPTION_SPACE` cap per decision via `regenerated_decision_ids`.
 *    - Enforces Wave-4 (`MAX_REVALIDATION_WAVES = 4`) `deferredStaleDecisionIds` and
 *      `CORE_ARCHITECTURAL`/`isLoadBearing` pre-commit `HITL` check even on `SEMANTIC_EARLY_CUTOFF`.
 * 2. `ledgerCommitNode` (Node 7, unmetered):
 *    - Performs single atomic `v2.1.0` ledger commit (`normalizeProviderLedgerToV2`,
 *      `compactSupersededNodes`, `OVERRIDES` edges, `isLoadBearing` SSOT recomputation,
 *      full-ledger `nogoods` merge with `<= 500` cap + subsumption).
 *    - Clean-cuts legacy `SYSTEM1_DIRECT_APS` / `SYSTEM2_ESCALATED_APS` provenance values.
 *    - Executes database SQL OCC with 1-shot Rebase on `DecisionLedgerConflictError`,
 *      or emits compact `v2.1.0` JSON via `vault_file_commit_required` with
 *      `expectedVersion` / `expectedEtag` for encrypted ledgers.
 */

import type {
  AgentGraphNodeFn,
  AgentRuntimeContext,
  NodeExecutionResult,
  NodeTokenUsage,
} from "@/core/agent/engine/runner";
import {
  MAX_REVALIDATION_WAVES,
  type AgentGraphState,
  type AgentGraphStateDelta,
  type AssumptionItem,
  type ClarifyingQuestionBatch,
  type ScoredDecisionCandidate,
  type SectionInvalidationTarget,
  type UnresolvedDecision,
} from "@/core/agent/state";
import {
  assertAcyclicDecisionGraph,
  compactSupersededNodes,
  isDecisionNodeActive,
  isSystemReservedDecisionId,
  normalizeLedgerGraphIntegrity,
  normalizeProviderLedgerToV2,
  type ATMSDecisionNode,
  type DecisionLedgerDocument,
  type DecisionProvenance,
  type DirectedDecisionEdge,
  type PositiveJustification,
  type ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import {
  buildProvisionalLedgerProjection,
  computeMinimalSectionInvalidationMap,
  MAX_ACTIVE_NOGOODS,
  recomputeEffectiveWeightsPostOrder,
  selectCycleScopedNogoods,
  upsertScopedSemanticNogood,
} from "@/core/agent/atms/invalidation";
import { resolveProjectConceptTags } from "@/core/agent/taxonomy/predefined-tags";
import type { EvaluatedAlternativeRecord } from "@/lib/jev/conformal-classifier";
import type {
  NeutralDecisionOptionInput,
  SectionTarget,
} from "@/core/agent/schemas/decision-schemas";
import { DecisionLedgerConflictError } from "@/core/workspace/provider";
import {
  computeSystemOneMultiModelCostMicro,
  createSystemOneProvider,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  JevApiError,
  type GroundedWorkspaceEvidence,
  type SystemOneModelUsage,
  type SystemOnePredicateEvaluationResult,
  type SystemOneSharedContextViabilityTarget,
} from "@/lib/jev/client";
import { withMeteredNodeGate } from "@/lib/metering/node-gate";
import {
  redactVaultPlaintextsForState,
  resolveVaultRefJustInTime,
} from "@/lib/vault/ephemeral-memory-map";

export type { ScoredDecisionCandidate };

const VIABILITY_SELECTED_OPTION_CUTOFF = 0.85;
const VIABILITY_OPTION_SPACE_CUTOFF = 0.8;
const VIABILITY_ABSTAIN_CUTOFF = 0.25;

// ============================================================================
// Shared Pure Helpers
// ============================================================================

function resolveDecisionProvenance(
  rawProvenance: unknown,
  status: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE",
): DecisionProvenance {
  if (rawProvenance === "USER_EXPLICIT_HITL") {
    return "USER_EXPLICIT_HITL";
  }
  if (
    rawProvenance === "SYSTEM1_PRIMARY_DIRECT" ||
    rawProvenance === "SYSTEM1_DIRECT_APS"
  ) {
    return "SYSTEM1_PRIMARY_DIRECT";
  }
  if (
    rawProvenance === "SYSTEM1_ESCALATED_DIRECT" ||
    rawProvenance === "SYSTEM2_ESCALATED_APS"
  ) {
    return "SYSTEM1_ESCALATED_DIRECT";
  }
  if (
    rawProvenance === "SYSTEM1_CONSERVATIVE" ||
    rawProvenance === "SYSTEM1_CONSERVATIVE_APS"
  ) {
    return "SYSTEM1_CONSERVATIVE";
  }
  return status === "APPROVED_CONSERVATIVE"
    ? "SYSTEM1_CONSERVATIVE"
    : "SYSTEM1_PRIMARY_DIRECT";
}

function extractAffectedSections(
  rawAffected: unknown,
  fallbackSections: ReadonlyArray<{ fileId: string; headingSlug: string }>,
): Array<{ fileId: string; headingSlug: string }> {
  const source = Array.isArray(rawAffected) ? rawAffected : fallbackSections;
  const sections: Array<{ fileId: string; headingSlug: string }> = [];

  for (const sec of source) {
    if (
      sec &&
      typeof sec === "object" &&
      typeof (sec as { fileId?: unknown }).fileId === "string" &&
      typeof (sec as { headingSlug?: unknown }).headingSlug === "string"
    ) {
      const fileId = (sec as { fileId: string }).fileId.trim();
      const headingSlug = (sec as { headingSlug: string }).headingSlug.trim();
      if (fileId.length > 0 && headingSlug.length > 0) {
        sections.push({ fileId, headingSlug });
      }
    }
  }

  return sections;
}

function extractDependsOn(
  item: ScoredDecisionCandidate,
  fallbackDependsOn: readonly string[],
): string[] {
  const rawDependsOn =
    ("dependsOn" in item && Array.isArray(item.dependsOn)
      ? item.dependsOn
      : null) ??
    (Array.isArray(item.dependsOnDecisionIds)
      ? item.dependsOnDecisionIds
      : null) ??
    fallbackDependsOn;

  return Array.from(
    new Set(
      rawDependsOn.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      ),
    ),
  );
}

function aggregateSystemOneUsage(
  usages: readonly SystemOneModelUsage[],
): NodeTokenUsage {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let executedModelId: string | undefined;

  for (const u of usages) {
    inputTokens += Math.max(0, u.inputTokens);
    cachedInputTokens += Math.max(0, u.cachedInputTokens);
    if (!executedModelId && u.modelId) {
      executedModelId = u.modelId;
    }
  }

  return {
    inputTokens,
    outputTokens: 0,
    cachedInputTokens,
    ...(executedModelId ? { executedModelId } : {}),
  };
}

function buildUpdatedParentContext(
  staleNode: ATMSDecisionNode,
  projectedLedger: Readonly<Record<string, ATMSDecisionNode>>,
): string {
  const parentSummaries: string[] = [];
  for (const parentId of staleNode.dependsOn ?? []) {
    const parent = projectedLedger[parentId];
    if (!parent) continue;
    const rationale = redactVaultPlaintextsForState(parent.selectionRationale || "");
    parentSummaries.push(
      `${parent.decisionId}=${parent.selectedOptionKey} (${rationale.slice(0, 180)})`,
    );
  }
  return redactVaultPlaintextsForState(
    parentSummaries.length > 0
      ? parentSummaries.join("; ")
      : `Revalidating ${staleNode.decisionId} (${staleNode.selectedOptionKey})`,
  );
}

function buildNeutralOptionsWithoutPremises(
  node: ATMSDecisionNode,
): NeutralDecisionOptionInput[] {
  const alts = Array.isArray(node.evaluatedAlternatives)
    ? node.evaluatedAlternatives
    : [];
  return alts
    .filter((alt) => typeof alt?.optionKey === "string" && alt.optionKey.trim().length > 0)
    .map((alt) => ({
      optionKey: alt.optionKey.trim(),
      neutralSummary: redactVaultPlaintextsForState(alt.neutralSummary ?? ""),
      technicalConstraints: Array.isArray(alt.technicalConstraints)
        ? alt.technicalConstraints.map((c) => redactVaultPlaintextsForState(String(c)))
        : [],
    }));
}

function buildWave4PreCommitHitlPayload(
  loadBearingNodes: readonly ATMSDecisionNode[],
): {
  questionQueue: ClarifyingQuestionBatch;
  unresolvedItems: UnresolvedDecision[];
} {
  const boundedNodes = loadBearingNodes.slice(0, 12);
  const questions: ClarifyingQuestionBatch["questions"] = boundedNodes.map((node) => {
    const alts = Array.isArray(node.evaluatedAlternatives)
      ? node.evaluatedAlternatives.slice(0, 4)
      : [];
    const options =
      alts.length >= 2
        ? alts.map((alt) => ({
            optionKey: alt.optionKey,
            neutralSummary: redactVaultPlaintextsForState(alt.neutralSummary),
            rationaleAndPremises: redactVaultPlaintextsForState(alt.rationaleAndPremises ?? ""),
          }))
        : [
            {
              optionKey: node.selectedOptionKey || "keep_current_selection",
              neutralSummary: `Keep existing selection (${node.selectedOptionKey || "current"})`,
              rationaleAndPremises: redactVaultPlaintextsForState(
                node.selectionRationale || "Preserve prior load-bearing commitment.",
              ),
            },
            {
              optionKey: "defer_and_reassess",
              neutralSummary: "Defer commitment for manual architectural review",
              rationaleAndPremises:
                "Reached MAX_REVALIDATION_WAVES (4) on a load-bearing decision.",
            },
          ];

    return {
      questionId: node.decisionId,
      topicSlug: node.topicSlug,
      questionPrompt: redactVaultPlaintextsForState(node.questionPrompt),
      options,
      contextExplanation:
        "Wave-4 revalidation boundary reached for load-bearing / CORE_ARCHITECTURAL decision; confirm before ledger commit.",
    };
  });

  const unresolvedItems: UnresolvedDecision[] = boundedNodes.map((node) => ({
    decisionId: node.decisionId,
    topicSlug: node.topicSlug,
    questionPrompt: redactVaultPlaintextsForState(node.questionPrompt),
    conceptTags: [...(node.conceptTags ?? [])],
    reason: "WAVE4_LOAD_BEARING_PRE_COMMIT_HITL",
  }));

  return {
    questionQueue: { questions },
    unresolvedItems,
  };
}

// ============================================================================
// Node 6b: Post-Settlement Viability Gate (Metered Once)
// ============================================================================

/**
 * Unwrapped implementation of Node 6b (`post_settlement_viability_gate_node`).
 */
export async function rawPostSettlementViabilityGateNode(
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> {
  const cutoffSurvivingSet = new Set(state.cutoff_surviving_ids ?? []);
  const projectedLedger = buildProvisionalLedgerProjection(
    state.master_ledger ?? {},
    state.scored_decisions ?? [],
    state.ledger_edges ?? [],
    cutoffSurvivingSet,
  );

  const allStaleNodes = Object.values(projectedLedger)
    .filter(
      (node) =>
        node &&
        !isSystemReservedDecisionId(node.decisionId) &&
        node.lifecycleStatus === "STALE" &&
        !cutoffSurvivingSet.has(node.decisionId),
    )
    .sort((a, b) => a.decisionId.localeCompare(b.decisionId));

  const readyStaleNodes = allStaleNodes.filter((node) =>
    (node.dependsOn ?? []).every((parentId) => {
      const parent = projectedLedger[parentId];
      return !parent || isDecisionNodeActive(parent);
    }),
  );

  const currentWaveDepth = state.revalidation_wave_depth ?? 0;

  // Already at or beyond Wave 4: defer remaining STALE children and enforce load-bearing HITL
  if (currentWaveDepth >= MAX_REVALIDATION_WAVES) {
    const deferredIds = allStaleNodes.map((n) => n.decisionId);
    const loadBearingWave4 = allStaleNodes.filter(
      (n) => n.impactTier === "CORE_ARCHITECTURAL" || n.isLoadBearing,
    );

    if (loadBearingWave4.length > 0) {
      const { questionQueue, unresolvedItems } =
        buildWave4PreCommitHitlPayload(loadBearingWave4);
      return {
        status: "COMPLETED",
        stateDelta: {
          deferredStaleDecisionIds: deferredIds,
          revalidation_wave_depth: MAX_REVALIDATION_WAVES,
          question_queue: questionQueue,
          unresolved_ledger: unresolvedItems,
        },
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
        actualTotalCostMicro: BigInt(0),
      };
    }

    return {
      status: "COMPLETED",
      stateDelta:
        deferredIds.length > 0
          ? {
              deferredStaleDecisionIds: deferredIds,
              revalidation_wave_depth: MAX_REVALIDATION_WAVES,
            }
          : {},
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
      actualTotalCostMicro: BigInt(0),
    };
  }

  if (readyStaleNodes.length === 0) {
    return {
      status: "COMPLETED",
      stateDelta: {},
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
      actualTotalCostMicro: BigInt(0),
    };
  }

  const sharedWorkspaceEvidence: GroundedWorkspaceEvidence[] = (
    state.search_report?.evidenceItems ?? []
  ).map((ev) => ({
    fileId: ev.fileId,
    headingSlug: ev.headingSlug,
    excerpt: resolveVaultRefJustInTime(ev.textExcerpt),
    ...(ev.evidenceKind ? { evidenceKind: ev.evidenceKind } : {}),
  }));

  const viabilityTargets: SystemOneSharedContextViabilityTarget[] =
    readyStaleNodes.map((node) => {
      const optionKeys = (node.evaluatedAlternatives ?? [])
        .map((alt) => alt.optionKey)
        .filter((k) => typeof k === "string" && k.trim().length > 0);
      return {
        decisionId: node.decisionId,
        selectedOptionKey: node.selectedOptionKey,
        optionKeys: optionKeys.length > 0 ? optionKeys : [node.selectedOptionKey],
        updatedParentContext: buildUpdatedParentContext(node, projectedLedger),
      };
    });

  const provider = createSystemOneProvider({
    primaryModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
  });

  const predicateResult = await provider.evaluateSharedContextPredicates(
    {
      mode: "POST_SETTLEMENT_VIABILITY",
      viabilityTargets,
      sharedWorkspaceEvidence,
    },
    { abortSignal: ctx.abortSignal },
  );

  if (predicateResult.failedChunks.length > 0) {
    const firstFailure = predicateResult.failedChunks[0]!;
    throw new JevApiError(
      `Post-settlement viability evaluation failed (${firstFailure.reason}): ${firstFailure.sanitizedMessage}`,
      firstFailure.statusCode,
    );
  }

  const resultByDecisionId = new Map<string, SystemOnePredicateEvaluationResult>();
  for (const res of predicateResult.results) {
    resultByDecisionId.set(res.pairOrDecisionId, res);
  }

  const nextWaveDepth = Math.min(MAX_REVALIDATION_WAVES, currentWaveDepth + 1);
  const existingRegenerated = new Set(state.regenerated_decision_ids ?? []);

  const newCutoffSurvivingIds: string[] = [];
  const proseRefSyncTargets: SectionInvalidationTarget[] = [];
  const cutoffInvalidationMap: Record<string, SectionInvalidationTarget[]> = {};
  const rescoreAssumptions: AssumptionItem[] = [];
  const newRegeneratedIds: string[] = [];
  const newStaleRegenQueue: string[] = [];
  const newDeferredIds: string[] = [];

  for (const node of readyStaleNodes) {
    const evalRes = resultByDecisionId.get(node.decisionId);
    const selectedValid =
      typeof evalRes?.selectedOptionRemainsValid === "number" &&
      Number.isFinite(evalRes.selectedOptionRemainsValid)
        ? evalRes.selectedOptionRemainsValid
        : 0;
    const spaceViable =
      typeof evalRes?.optionSpaceRemainsViable === "number" &&
      Number.isFinite(evalRes.optionSpaceRemainsViable)
        ? evalRes.optionSpaceRemainsViable
        : 0;
    const pAbstain =
      typeof evalRes?.pAbstain === "number" && Number.isFinite(evalRes.pAbstain)
        ? evalRes.pAbstain
        : 1;

    // 1. SEMANTIC_EARLY_CUTOFF
    if (
      selectedValid >= VIABILITY_SELECTED_OPTION_CUTOFF &&
      spaceViable >= VIABILITY_OPTION_SPACE_CUTOFF &&
      pAbstain < VIABILITY_ABSTAIN_CUTOFF
    ) {
      newCutoffSurvivingIds.push(node.decisionId);

      const syncTargets: SectionInvalidationTarget[] = (node.affectedSections ?? []).map(
        (sec) => ({
          fileId: sec.fileId,
          headingSlug: sec.headingSlug,
          proseRefSyncOnly: true,
        }),
      );
      if (syncTargets.length > 0) {
        proseRefSyncTargets.push(...syncTargets);
        cutoffInvalidationMap[node.decisionId] = syncTargets;
      }
      continue;
    }

    // Wave-4 boundary: do not schedule wave 5; defer non-cutoff stale children
    if (nextWaveDepth >= MAX_REVALIDATION_WAVES) {
      newDeferredIds.push(node.decisionId);
      continue;
    }

    // 2. RESCORE_EXISTING_OPTIONS (strip rationaleAndPremises per ADR-013)
    if (
      selectedValid < VIABILITY_SELECTED_OPTION_CUTOFF &&
      spaceViable >= VIABILITY_OPTION_SPACE_CUTOFF &&
      pAbstain < VIABILITY_ABSTAIN_CUTOFF
    ) {
      rescoreAssumptions.push({
        assumptionId: node.decisionId,
        statement: redactVaultPlaintextsForState(node.questionPrompt),
        intentType: "INFERRED_COLLATERAL_ASSUMPTION",
        conceptTags: [...(node.conceptTags ?? [])],
        affectedSections: (node.affectedSections ?? []).map((s) => ({
          fileId: s.fileId,
          headingSlug: s.headingSlug,
        })),
        dependsOn: [...(node.dependsOn ?? [])],
        neutralOptions: buildNeutralOptionsWithoutPremises(node),
        constrainedByPrior: false,
        revalidationOrigin: "ATMS_STALE_RESCORE",
      });
      continue;
    }

    // 3. REGENERATE_OPTION_SPACE (space < 0.80 or insufficient_evidence pAbstain >= 0.25)
    if (!existingRegenerated.has(node.decisionId)) {
      existingRegenerated.add(node.decisionId);
      newRegeneratedIds.push(node.decisionId);
      newStaleRegenQueue.push(node.decisionId);
    } else {
      newDeferredIds.push(node.decisionId);
    }
  }

  // At Wave 4, collect any other non-cutoff stale nodes and enforce load-bearing HITL
  // even when all readyStaleNodes exited via SEMANTIC_EARLY_CUTOFF.
  if (nextWaveDepth >= MAX_REVALIDATION_WAVES) {
    const newCutoffSet = new Set(newCutoffSurvivingIds);
    for (const stale of allStaleNodes) {
      if (!newCutoffSet.has(stale.decisionId) && !newDeferredIds.includes(stale.decisionId)) {
        newDeferredIds.push(stale.decisionId);
      }
    }

    const deferredSet = new Set(newDeferredIds);
    const wave4LoadBearing = allStaleNodes.filter(
      (n) =>
        deferredSet.has(n.decisionId) &&
        (n.impactTier === "CORE_ARCHITECTURAL" || n.isLoadBearing),
    );
    if (wave4LoadBearing.length > 0) {
      const { questionQueue, unresolvedItems } =
        buildWave4PreCommitHitlPayload(wave4LoadBearing);
      const usage = aggregateSystemOneUsage(predicateResult.usage);
      const actualTotalCostMicro = computeSystemOneMultiModelCostMicro(
        predicateResult.usage,
      );

      const interruptedDelta: AgentGraphStateDelta = {
        revalidation_wave_depth: MAX_REVALIDATION_WAVES,
        ...(newCutoffSurvivingIds.length > 0
          ? { cutoff_surviving_ids: newCutoffSurvivingIds }
          : {}),
        ...(proseRefSyncTargets.length > 0
          ? { prose_ref_sync_targets: proseRefSyncTargets }
          : {}),
        ...(Object.keys(cutoffInvalidationMap).length > 0
          ? { invalidation_map: cutoffInvalidationMap }
          : {}),
        ...(newDeferredIds.length > 0
          ? { deferredStaleDecisionIds: newDeferredIds }
          : {}),
        question_queue: questionQueue,
        unresolved_ledger: unresolvedItems,
      };

      return {
        status: "COMPLETED",
        stateDelta: interruptedDelta,
        usage,
        actualTotalCostMicro,
      };
    }
  }

  const stateDelta: AgentGraphStateDelta = {
    revalidation_wave_depth: nextWaveDepth,
    ...(newCutoffSurvivingIds.length > 0
      ? { cutoff_surviving_ids: newCutoffSurvivingIds }
      : {}),
    ...(proseRefSyncTargets.length > 0
      ? { prose_ref_sync_targets: proseRefSyncTargets }
      : {}),
    ...(Object.keys(cutoffInvalidationMap).length > 0
      ? { invalidation_map: cutoffInvalidationMap }
      : {}),
    ...(rescoreAssumptions.length > 0 ? { assumptions: rescoreAssumptions } : {}),
    ...(newRegeneratedIds.length > 0
      ? { regenerated_decision_ids: newRegeneratedIds }
      : {}),
    ...(newStaleRegenQueue.length > 0
      ? { stale_regeneration_queue: newStaleRegenQueue }
      : {}),
    ...(newDeferredIds.length > 0
      ? { deferredStaleDecisionIds: newDeferredIds }
      : {}),
  };

  return {
    status: "COMPLETED",
    stateDelta,
    usage: aggregateSystemOneUsage(predicateResult.usage),
    actualTotalCostMicro: computeSystemOneMultiModelCostMicro(predicateResult.usage),
  };
}

/**
 * Metered Node 6b (`post_settlement_viability_gate_node`) wrapped ONCE with `withMeteredNodeGate`.
 */
export const postSettlementViabilityGateNode: AgentGraphNodeFn = withMeteredNodeGate(
  "post_settlement_viability_gate_node",
  DEFAULT_ARABIC_PRIMARY_MODEL,
  rawPostSettlementViabilityGateNode,
);

// ============================================================================
// Node 7: Atomic ATMS Ledger Commit (`ledger_commit_node`)
// ============================================================================

interface BuiltLedgerCommitArtifacts {
  readonly finalLedgerDoc: DecisionLedgerDocument;
  readonly finalNodes: Record<string, ATMSDecisionNode>;
  readonly finalEdges: DirectedDecisionEdge[];
  readonly finalNogoods: ScopedSemanticNogood[];
  readonly invalidationMap: Record<string, SectionInvalidationTarget[]>;
}

function buildCommittedLedgerFromBase(
  baseDoc: DecisionLedgerDocument,
  state: Readonly<AgentGraphState>,
  workspaceId: string,
  nowIso: string,
  preferBaseOverStateMaster: boolean,
): BuiltLedgerCommitArtifacts {
  const normalizedBase = normalizeProviderLedgerToV2(baseDoc, workspaceId);
  const updatedMasterLedger: Record<string, ATMSDecisionNode> = preferBaseOverStateMaster
    ? { ...(state.master_ledger ?? {}), ...(normalizedBase.nodes ?? {}) }
    : { ...(normalizedBase.nodes ?? {}), ...(state.master_ledger ?? {}) };

  const edgeMap = new Map<string, DirectedDecisionEdge>();
  for (const edge of [...(normalizedBase.edges ?? []), ...(state.ledger_edges ?? [])]) {
    if (!edge || typeof edge !== "object" || !edge.edgeId) continue;
    edgeMap.set(edge.edgeId, edge);
  }
  const updatedEdges: DirectedDecisionEdge[] = Array.from(edgeMap.values());

  const unresolvedIds = new Set(
    (state.unresolved_ledger ?? []).map((u) => u.decisionId),
  );
  const cutoffSurvivingSet = new Set(state.cutoff_surviving_ids ?? []);

  // 1. Apply cutoff_surviving_ids (STALE -> IN)
  for (const survivorId of cutoffSurvivingSet) {
    const existing = updatedMasterLedger[survivorId];
    if (existing && existing.lifecycleStatus === "STALE") {
      updatedMasterLedger[survivorId] = {
        ...existing,
        lifecycleStatus: "IN",
        confirmationCount: (existing.confirmationCount ?? 0) + 1,
        semanticDrift: false,
        driftResolvedAt: nowIso,
        updatedAt: nowIso,
      };
    }
  }

  // 2. Apply scored_decisions
  const committedIds: string[] = [];
  for (const rawItem of state.scored_decisions ?? []) {
    if (!rawItem || typeof rawItem !== "object" || !("decisionId" in rawItem)) {
      continue;
    }

    const decId = String(rawItem.decisionId).trim();
    if (!decId || isSystemReservedDecisionId(decId) || unresolvedIds.has(decId)) {
      continue;
    }

    const rawStatus = rawItem.status;
    if (
      rawStatus !== "APPROVED_DIRECT" &&
      rawStatus !== "APPROVED_CONSERVATIVE"
    ) {
      continue;
    }

    const status: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE" = rawStatus;
    const impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL" =
      rawItem.impactTier === "PERIPHERAL"
        ? "PERIPHERAL"
        : "CORE_ARCHITECTURAL";
    const isLoadBearing =
      typeof rawItem.isLoadBearing === "boolean"
        ? rawItem.isLoadBearing
        : impactTier === "CORE_ARCHITECTURAL";

    const matchingAssumption = state.assumptions?.find(
      (a) => a.assumptionId === decId,
    );

    const affectedSections = extractAffectedSections(
      rawItem.affectedSections,
      matchingAssumption?.affectedSections ?? [],
    );
    const dependsOn = extractDependsOn(
      rawItem,
      matchingAssumption?.dependsOn ?? [],
    );

    const existingNode = updatedMasterLedger[decId];
    const inheritedDependedBy = new Set<string>(existingNode?.dependedBy ?? []);

    // Handle SUPERSEDED lineage transition & OVERRIDES edge
    const reopenedFromId = rawItem.reopenedFromDecisionId?.trim();
    if (reopenedFromId && reopenedFromId !== decId) {
      const priorNode = updatedMasterLedger[reopenedFromId];
      if (priorNode) {
        updatedMasterLedger[reopenedFromId] = {
          ...priorNode,
          lifecycleStatus: "SUPERSEDED",
          supersededByDecisionId: decId,
          updatedAt: nowIso,
        };
        for (const childId of priorNode.dependedBy ?? []) {
          inheritedDependedBy.add(childId);
          const childNode = updatedMasterLedger[childId];
          if (childNode) {
            updatedMasterLedger[childId] = {
              ...childNode,
              dependsOn: Array.from(
                new Set(
                  childNode.dependsOn.map((depId) =>
                    depId === reopenedFromId ? decId : depId,
                  ),
                ),
              ),
            };
          }
        }
      }

      const overrideEdgeId = `${decId}--OVERRIDES--${reopenedFromId}`;
      if (!edgeMap.has(overrideEdgeId)) {
        const overrideEdge: DirectedDecisionEdge = {
          edgeId: overrideEdgeId,
          sourceDecisionId: decId,
          targetDecisionId: reopenedFromId,
          relation: "OVERRIDES",
          createdAt: nowIso,
        };
        edgeMap.set(overrideEdgeId, overrideEdge);
        updatedEdges.push(overrideEdge);
      }
    }

    const provenance = resolveDecisionProvenance(rawItem.provenance, status);

    const evaluatedAlternatives: EvaluatedAlternativeRecord[] = Array.isArray(
      rawItem.evaluatedAlternatives,
    )
      ? rawItem.evaluatedAlternatives.map((alt) => {
          const record = alt as Record<string, unknown>;
          return {
            optionKey: String(record.optionKey ?? ""),
            neutralSummary: redactVaultPlaintextsForState(
              String(record.neutralSummary ?? ""),
            ),
            rationaleAndPremises: redactVaultPlaintextsForState(
              String(record.rationaleAndPremises ?? ""),
            ),
            ...(Array.isArray(record.technicalConstraints)
              ? {
                  technicalConstraints: record.technicalConstraints.map((c) =>
                    redactVaultPlaintextsForState(String(c)),
                  ),
                }
              : {}),
            normalizedProbability:
              typeof record.normalizedProbability === "number"
                ? record.normalizedProbability
                : undefined,
          };
        })
      : [];

    const evaluatedByModelId =
      typeof rawItem.evaluatedByModelId === "string" &&
      rawItem.evaluatedByModelId.trim().length > 0
        ? rawItem.evaluatedByModelId.trim()
        : existingNode?.evaluatedByModelId;

    const evidenceRefs = affectedSections.map(
      (sec) => `${sec.fileId}#${sec.headingSlug}`,
    );
    const justification: PositiveJustification = {
      justificationId:
        existingNode?.justification?.justificationId ?? `just_${decId}`,
      inList: [...dependsOn],
      evidenceRefs,
      createdAt: existingNode?.justification?.createdAt ?? nowIso,
    };

    const committedNode: ATMSDecisionNode = {
      ...(existingNode ?? {}),
      decisionId: decId,
      topicSlug: String(rawItem.topicSlug ?? decId),
      questionPrompt: redactVaultPlaintextsForState(
        String(rawItem.questionPrompt ?? decId),
      ),
      conceptTags: Array.isArray(rawItem.conceptTags)
        ? rawItem.conceptTags.map(String)
        : [],
      selectedOptionKey: String(
        rawItem.selectedOptionKey ??
          rawItem.runnerUpOptionKey ??
          "default_choice",
      ),
      selectionRationale: redactVaultPlaintextsForState(
        String(rawItem.selectionRationale ?? "Adopted during resolution commit."),
      ),
      runnerUpOptionKey: rawItem.runnerUpOptionKey
        ? String(rawItem.runnerUpOptionKey)
        : null,
      evaluatedAlternatives,
      status,
      lifecycleStatus: "IN",
      impactTier,
      isLoadBearing,
      dependsOn,
      dependedBy: Array.from(inheritedDependedBy),
      affectedSections,
      justification,
      provenance,
      ...(evaluatedByModelId ? { evaluatedByModelId } : {}),
      semanticDrift: false,
      ...(existingNode?.semanticDrift ? { driftResolvedAt: nowIso } : {}),
      couplingLevel:
        typeof rawItem.couplingLevel === "number"
          ? rawItem.couplingLevel
          : existingNode?.couplingLevel,
      rollbackCost:
        typeof rawItem.rollbackCost === "number"
          ? rawItem.rollbackCost
          : existingNode?.rollbackCost,
      dominanceMargin:
        typeof rawItem.dominanceMargin === "number"
          ? rawItem.dominanceMargin
          : existingNode?.dominanceMargin,
      evidenceGrounding:
        typeof rawItem.evidenceGrounding === "number"
          ? rawItem.evidenceGrounding
          : existingNode?.evidenceGrounding,
      createdAt: existingNode?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    updatedMasterLedger[decId] = committedNode;
    committedIds.push(decId);

    for (const parentId of dependsOn) {
      const parentNode = updatedMasterLedger[parentId];
      if (parentNode && !parentNode.dependedBy.includes(decId)) {
        updatedMasterLedger[parentId] = {
          ...parentNode,
          dependedBy: [...parentNode.dependedBy, decId],
        };
      }

      const depEdgeId = `${decId}--DEPENDS_ON--${parentId}`;
      if (!edgeMap.has(depEdgeId)) {
        const depEdge: DirectedDecisionEdge = {
          edgeId: depEdgeId,
          sourceDecisionId: decId,
          targetDecisionId: parentId,
          relation: "DEPENDS_ON",
          createdAt: nowIso,
        };
        edgeMap.set(depEdgeId, depEdge);
        updatedEdges.push(depEdge);
      }
    }
  }

  // 3. Apply pendingHashRefreshes (ownBodyHash + driftResolvedAt)
  for (const refresh of state.pendingHashRefreshes ?? []) {
    const node = updatedMasterLedger[refresh.decisionId];
    if (!node) continue;
    const updatedSections = (node.affectedSections ?? []).map((sec) =>
      sec.fileId === refresh.fileId && sec.headingSlug === refresh.headingSlug
        ? { ...sec, ownBodyHash: refresh.updatedOwnBodyHash }
        : sec,
    );
    updatedMasterLedger[refresh.decisionId] = {
      ...node,
      affectedSections: updatedSections,
      semanticDrift: false,
      driftResolvedAt: nowIso,
      updatedAt: nowIso,
    };
  }

  // 4. Validate acyclicity and normalize graph integrity
  assertAcyclicDecisionGraph(updatedMasterLedger, updatedEdges);

  const normalizedDoc = normalizeLedgerGraphIntegrity({
    schemaVersion: "2.1.0",
    workspaceId,
    updatedAt: nowIso,
    taxonomy: state.project_taxonomy ?? normalizedBase.taxonomy ?? null,
    nodes: updatedMasterLedger,
    edges: updatedEdges,
    nogoods: normalizedBase.nogoods ?? [],
  });

  // 5. Recompute 6-component changeWeight & isLoadBearing SSOT via reverse-topological EE2
  const nodesToReweight = new Set<string>([
    ...committedIds,
    ...cutoffSurvivingSet,
    ...(state.pendingHashRefreshes ?? []).map((r) => r.decisionId),
  ]);
  for (const [id, node] of Object.entries(normalizedDoc.nodes)) {
    const baseCount = normalizedBase.nodes[id]?.confirmationCount ?? 0;
    const currentCount = node.confirmationCount ?? 0;
    if (currentCount !== baseCount) {
      nodesToReweight.add(id);
    }
  }
  for (const id of Array.from(nodesToReweight)) {
    const node = normalizedDoc.nodes[id];
    if (!node) continue;
    for (const parentId of node.dependsOn) {
      nodesToReweight.add(parentId);
    }
    for (const childId of node.dependedBy) {
      nodesToReweight.add(childId);
    }
  }

  const reweightedNodes =
    nodesToReweight.size > 0
      ? recomputeEffectiveWeightsPostOrder(
          Array.from(nodesToReweight),
          normalizedDoc.nodes,
          normalizedDoc.edges,
        )
      : normalizedDoc.nodes;

  // 6. Compact SUPERSEDED nodes
  const compactedDoc = compactSupersededNodes({
    ...normalizedDoc,
    schemaVersion: "2.1.0",
    nodes: reweightedNodes,
  });

  // 7. Merge pending_nogood_mutations into full-ledger nogoods (<= 500 cap + subsumption)
  let mergedNogoods: ScopedSemanticNogood[] = [...(normalizedBase.nogoods ?? [])];
  for (const mutation of state.pending_nogood_mutations ?? []) {
    const redactedMutation: ScopedSemanticNogood = {
      ...mutation,
      conflictPrinciple: redactVaultPlaintextsForState(mutation.conflictPrinciple),
      rationale: redactVaultPlaintextsForState(mutation.rationale),
    };
    mergedNogoods = upsertScopedSemanticNogood(
      mergedNogoods,
      redactedMutation,
      MAX_ACTIVE_NOGOODS,
    );
  }

  const finalLedgerDoc = normalizeProviderLedgerToV2(
    {
      ...compactedDoc,
      schemaVersion: "2.1.0",
      workspaceId,
      updatedAt: nowIso,
      nogoods: mergedNogoods,
    },
    workspaceId,
  );

  // 8. Compute cutoff-aware invalidation_map (halt downstream traversal at cutoffSurvivingSet nodes)
  const nodesForInvalidationTraversal: Record<string, ATMSDecisionNode> = {
    ...finalLedgerDoc.nodes,
  };
  for (const survivorId of cutoffSurvivingSet) {
    const survivor = nodesForInvalidationTraversal[survivorId];
    if (survivor) {
      nodesForInvalidationTraversal[survivorId] = {
        ...survivor,
        dependedBy: [],
      };
    }
  }
  const rawInvalidationMap: Record<string, SectionTarget[]> =
    computeMinimalSectionInvalidationMap(committedIds, nodesForInvalidationTraversal);
  const cutoffAwareInvalidationMap: Record<string, SectionInvalidationTarget[]> = {};

  for (const [decId, targets] of Object.entries(rawInvalidationMap)) {
    if (cutoffSurvivingSet.has(decId)) {
      continue;
    }
    cutoffAwareInvalidationMap[decId] = targets.map((t) => ({
      fileId: t.fileId,
      headingSlug: t.headingSlug,
    }));
  }

  // Preserve proseRefSyncOnly targets for cutoff survivors
  const syncByFileHeading = new Set(
    (state.prose_ref_sync_targets ?? []).map((t) => `${t.fileId}:${t.headingSlug}`),
  );
  for (const survivorId of cutoffSurvivingSet) {
    const survivorNode = finalLedgerDoc.nodes[survivorId];
    if (!survivorNode || (survivorNode.affectedSections ?? []).length === 0) {
      continue;
    }
    const syncTargets: SectionInvalidationTarget[] = survivorNode.affectedSections
      .filter(
        (sec) =>
          syncByFileHeading.size === 0 ||
          syncByFileHeading.has(`${sec.fileId}:${sec.headingSlug}`),
      )
      .map((sec) => ({
        fileId: sec.fileId,
        headingSlug: sec.headingSlug,
        proseRefSyncOnly: true,
      }));
    if (syncTargets.length > 0) {
      cutoffAwareInvalidationMap[survivorId] = syncTargets;
    }
  }

  return {
    finalLedgerDoc,
    finalNodes: finalLedgerDoc.nodes,
    finalEdges: finalLedgerDoc.edges,
    finalNogoods: mergedNogoods,
    invalidationMap: cutoffAwareInvalidationMap,
  };
}

function isLedgerConflictError(err: unknown): boolean {
  if (err instanceof DecisionLedgerConflictError) {
    return true;
  }
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "DECISION_LEDGER_CONFLICT"
  );
}

/**
 * Canonical Node 7 (`ledger_commit_node`, unmetered).
 *
 * Performs atomic `v2.1.0` ATMS DAG commit with SQL OCC 1-shot Rebase (or
 * encrypted vault commit event emission) and resets transient turn queues.
 */
export const ledgerCommitNode: AgentGraphNodeFn = async (
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> => {
  const nowIso = new Date().toISOString();
  const [workspaceTree, initialRead] = await Promise.all([
    ctx.workspaceProvider.listWorkspaceTree(),
    ctx.workspaceProvider.readDecisionLedger(),
  ]);

  const ledgerEntry = workspaceTree.find(
    (entry) => entry.artifactRole === "decision_ledger",
  );

  let committed = buildCommittedLedgerFromBase(
    initialRead.document,
    state,
    ctx.workspaceId,
    nowIso,
    false,
  );

  if (ledgerEntry?.isEncrypted) {
    // Zero-Knowledge Vault Isolation: emit compact v2.1.0 JSON with OCC tokens, never write plaintext to SQL
    ctx.emitSseEvent({
      type: "vault_file_commit_required",
      fileId: ledgerEntry.fileId,
      relativePath: ledgerEntry.relativePath,
      mergedContent: JSON.stringify(committed.finalLedgerDoc),
      expectedVersion: initialRead.version,
      expectedEtag: initialRead.etag,
    });
  } else {
    try {
      await ctx.workspaceProvider.writeDecisionLedger(committed.finalLedgerDoc, {
        expectedVersion: initialRead.version,
        expectedEtag: initialRead.etag,
      });
    } catch (err) {
      if (!isLedgerConflictError(err)) {
        throw err;
      }

      // 1-shot Rebase on DecisionLedgerConflictError
      const rebasedRead = await ctx.workspaceProvider.readDecisionLedger();
      committed = buildCommittedLedgerFromBase(
        rebasedRead.document,
        state,
        ctx.workspaceId,
        new Date().toISOString(),
        true,
      );

      await ctx.workspaceProvider.writeDecisionLedger(committed.finalLedgerDoc, {
        expectedVersion: rebasedRead.version,
        expectedEtag: rebasedRead.etag,
      });
    }
  }

  const activeDecisionIds = new Set<string>([
    ...Object.keys(committed.finalNodes),
    ...(state.cutoff_surviving_ids ?? []),
    ...(state.assumptions ?? []).map((a) => a.assumptionId),
  ]);
  const activeConceptTags = new Set<string>(
    resolveProjectConceptTags(state.project_taxonomy),
  );
  const cycleScopedNogoods = selectCycleScopedNogoods(
    committed.finalNogoods,
    activeDecisionIds,
    activeConceptTags,
  );

  return {
    status: "COMPLETED",
    stateDelta: {
      master_ledger: committed.finalNodes,
      ledger_edges: committed.finalEdges,
      nogoods: cycleScopedNogoods,
      pending_nogood_mutations: [],
      pendingHashRefreshes: [],
      clearInvalidationMap: true,
      invalidation_map: committed.invalidationMap,
      question_queue: null,
    },
  };
};
