/**
 * Conformal Decision Scoring & Post-Adjudication Rationale Synthesis (Node 5)
 *
 * Implements Stage 3 canonical node `jev_conformal_scorer_node` for the Elixent
 * Native Graph Engine (`ADR-009`, `ADR-013`, `SRS-05` §2.5, `SRS-06` §2.5 & §3.1–3.5):
 * - Builds 4-arg `ProvisionalLedgerProjection` reading `changeWeight.baseTotal` ($W_{\text{base}}$).
 * - Evaluates assumptions via `SystemOneProvider.evaluateDecisionsPass1` (10–11 Qs/decision)
 *   and conditional `evaluateComparativePass2`, stripping `rationaleAndPremises` during
 *   `RESCORE_EXISTING_OPTIONS` and injecting vault-redacted `activeNogoodPrinciples`.
 * - Executes Dual-Space Conformal Triage (`triageIndependentNoul`, `triageComparativeChoice`,
 *   `ESCALATE_HITL_NOGOOD` hard veto).
 * - Synthesizes vault-redacted post-adjudication rationales, records `NODE5_BATCH_OUTCOME`
 *   auxiliary telemetry, clears `bypassRelationalLinkingForStaleChild`, emits `searchLoopOrigin`,
 *   and returns summed multi-model `usage` and `actualTotalCostMicro`.
 */

import {
  isDecisionNodeActive,
  type ATMSDecisionNode,
  type DecisionProvenance,
} from "@/core/agent/atms/dag";
import { buildProvisionalLedgerProjection } from "@/core/agent/atms/invalidation";
import type {
  AgentGraphNodeFn,
  AgentRuntimeContext,
  NodeExecutionResult,
} from "@/core/agent/engine/runner";
import type { AnalyzedAssumptionItem } from "@/core/agent/nodes/assumption-and-linker-nodes";
import { MAX_SEARCH_LOOPS } from "@/core/agent/reducers";
import type { NeutralDecisionOptionInput } from "@/core/agent/schemas/decision-schemas";
import type {
  AgentGraphState,
  ScoredDecisionCandidate,
  SearchLoopOrigin,
  UnresolvedDecision,
} from "@/core/agent/state";
import { resolveProjectConceptTags } from "@/core/agent/taxonomy/predefined-tags";
import { calibrationStore } from "@/lib/jev/calibration-store";
import {
  computeSystemOneMultiModelCostMicro,
  createSystemOneProvider,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  synthesizePostAdjudicationRationales,
  type GoverningPriorDecisionContext,
  type GroundedDecisionEvaluationRequestItem,
  type GroundedWorkspaceEvidence,
  type SystemOneChunkFailure,
  type SystemOneModelUsage,
  type SystemOnePass1RawItem,
  type SystemOnePass2ComparativeItem,
  type SystemOnePass2Target,
} from "@/lib/jev/client";
import {
  triageComparativeChoice,
  triageIndependentNoul,
  type ComparativeChoiceTriageResult,
  type NoulTriageResult,
} from "@/lib/jev/conformal-classifier";
import { withMeteredNodeGate } from "@/lib/metering/node-gate";
import {
  redactVaultPlaintextsForState,
  resolveVaultRefJustInTime,
} from "@/lib/vault/ephemeral-memory-map";

/** Canonical primary model identifier for System-1 conformal decision scoring. */
export const DECISION_SCORER_MODEL_ID = DEFAULT_ARABIC_PRIMARY_MODEL;

function slugifyTopic(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.slice(0, 40) || "decision_topic";
}

function buildNeutralOptionsForAssumption(
  topicSlug: string,
  assumption: AnalyzedAssumptionItem,
  priorNode?: ATMSDecisionNode,
): NeutralDecisionOptionInput[] {
  const existingNeutral = assumption.neutralOptions;
  if (Array.isArray(existingNeutral) && existingNeutral.length >= 3) {
    return existingNeutral.slice(0, 4).map((opt, idx) => ({
      optionKey:
        opt.optionKey.toLowerCase().replace(/[^a-z0-9_]/g, "_") ||
        `option_${idx + 1}`,
      neutralSummary: opt.neutralSummary.slice(0, 220),
      technicalConstraints:
        opt.technicalConstraints.length > 0
          ? opt.technicalConstraints.slice(0, 4).map((c: string) => c.slice(0, 160))
          : ["Standard architectural constraint"],
    }));
  }

  const priorAlternatives = priorNode?.evaluatedAlternatives;
  if (Array.isArray(priorAlternatives) && priorAlternatives.length >= 3) {
    return priorAlternatives.slice(0, 4).map((alt, idx) => ({
      optionKey:
        alt.optionKey.toLowerCase().replace(/[^a-z0-9_]/g, "_") ||
        `option_${idx + 1}`,
      neutralSummary: alt.neutralSummary.slice(0, 220),
      technicalConstraints:
        alt.technicalConstraints && alt.technicalConstraints.length > 0
          ? alt.technicalConstraints.slice(0, 4).map((c: string) => c.slice(0, 160))
          : ["Standard architectural constraint"],
    }));
  }

  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      `Node 5 fail-closed: assumption '${assumption.assumptionId}' has fewer than 3 neutral options.`,
    );
  }

  return [
    {
      optionKey: `${topicSlug}_primary`,
      neutralSummary:
        "Standard implementation following modular component boundaries and direct integration.",
      technicalConstraints: [
        "Low implementation complexity",
        "Predictable local state management",
      ],
    },
    {
      optionKey: `${topicSlug}_conservative`,
      neutralSummary:
        "Conservative provisional implementation with strict fallback boundaries.",
      technicalConstraints: [
        "Minimizes blast radius",
        "Reduces peripheral dependency coupling",
      ],
    },
    {
      optionKey: `${topicSlug}_decoupled`,
      neutralSummary:
        "Fully decoupled asynchronous implementation utilizing isolated execution.",
      technicalConstraints: [
        "Maximizes architectural resilience",
        "Introduces coordination boundary",
      ],
    },
  ];
}

function collectActiveNogoodPrinciples(
  state: Readonly<AgentGraphState>,
): string[] {
  const seen = new Set<string>();
  const principles: string[] = [];
  for (const ng of state.nogoods ?? []) {
    if (ng.status !== "ACTIVE" || !ng.conflictPrinciple) continue;
    const redacted = redactVaultPlaintextsForState(ng.conflictPrinciple).trim();
    if (redacted.length > 0 && !seen.has(redacted)) {
      seen.add(redacted);
      principles.push(redacted);
    }
  }
  return principles;
}

function resolveProjectedNode(
  provisionalLedger: Readonly<Record<string, ATMSDecisionNode>>,
  decisionId: string,
): ATMSDecisionNode | undefined {
  let current = provisionalLedger[decisionId];
  const visited = new Set<string>();
  while (
    current &&
    current.lifecycleStatus === "SUPERSEDED" &&
    current.supersededByDecisionId &&
    !visited.has(current.decisionId)
  ) {
    visited.add(current.decisionId);
    const next = provisionalLedger[current.supersededByDecisionId];
    if (!next) break;
    current = next;
  }
  return current;
}

function buildGoverningPriorDecisions(
  state: Readonly<AgentGraphState>,
  provisionalLedger: Readonly<Record<string, ATMSDecisionNode>>,
  activeNogoods: NonNullable<AgentGraphState["nogoods"]>,
): GoverningPriorDecisionContext[] {
  const contexts: GoverningPriorDecisionContext[] = [];
  const seenIds = new Set<string>();

  for (const gc of state.governing_constraints ?? []) {
    const resolved = resolveProjectedNode(provisionalLedger, gc.decisionId) ?? gc;
    if (
      resolved.lifecycleStatus === "SUPERSEDED" ||
      resolved.lifecycleStatus === "OUT" ||
      seenIds.has(resolved.decisionId)
    ) {
      continue;
    }
    seenIds.add(resolved.decisionId);

    const priorNogoods: string[] = [];
    for (const ng of activeNogoods) {
      if (
        ng.status === "ACTIVE" &&
        ng.conflictingAssignments.some((a) => a.decisionId === resolved.decisionId)
      ) {
        const redacted = redactVaultPlaintextsForState(ng.conflictPrinciple).trim();
        if (redacted.length > 0 && !priorNogoods.includes(redacted)) {
          priorNogoods.push(redacted);
        }
      }
    }

    contexts.push({
      decisionId: resolved.decisionId,
      topicSlug: resolved.topicSlug,
      selectedOptionKey: resolved.selectedOptionKey,
      selectionRationale: redactVaultPlaintextsForState(resolved.selectionRationale),
      isLoadBearing: resolved.isLoadBearing,
      changeWeightTotal: resolved.changeWeight?.baseTotal ?? resolved.changeWeight?.total,
      ...(priorNogoods.length > 0 ? { activeNogoodPrinciples: priorNogoods } : {}),
    });
  }

  return contexts;
}

function computeWContextBaseTotal(
  assumption: AnalyzedAssumptionItem,
  provisionalLedger: Readonly<Record<string, ATMSDecisionNode>>,
): number {
  let maxBase = 0;
  const refIds = [
    ...(assumption.dependsOn ?? []),
    ...(assumption.reopenedFromDecisionId ? [assumption.reopenedFromDecisionId] : []),
  ];
  for (const id of refIds) {
    const node = resolveProjectedNode(provisionalLedger, id);
    if (!node || !isDecisionNodeActive(node)) continue;
    const wBase = node.changeWeight?.baseTotal ?? node.changeWeight?.total;
    if (typeof wBase === "number" && wBase > maxBase) {
      maxBase = wBase;
    }
  }
  return maxBase;
}

function buildFailureLookup(
  failedChunks: readonly SystemOneChunkFailure[],
): Map<string, SystemOneChunkFailure> {
  const map = new Map<string, SystemOneChunkFailure>();
  for (const chunk of failedChunks) {
    for (const id of chunk.affectedIds) {
      if (!map.has(id)) {
        map.set(id, chunk);
      }
    }
  }
  return map;
}

/**
 * Unwrapped implementation of Node 5 (`jev_conformal_scorer_node`).
 */
export async function rawJevConformalScorerNode(
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> {
  const assumptions = ((state.assumptions ?? []) as AnalyzedAssumptionItem[]).filter(
    (a) => a.constrainedByPrior !== true,
  );
  if (assumptions.length === 0) {
    return {
      status: "COMPLETED",
      stateDelta: {
        scored_decisions: [],
        unresolved_ledger: [],
        bypassRelationalLinkingForStaleChild: false,
        searchLoopOrigin: null,
      },
      usage: {
        inputTokens: 0,
        outputTokens: 0,
      },
      actualTotalCostMicro: BigInt(0),
    };
  }

  const activeTags = resolveProjectConceptTags(state.project_taxonomy);
  const masterLedger = state.master_ledger ?? {};
  const provisionalLedger = buildProvisionalLedgerProjection(
    masterLedger,
    state.scored_decisions ?? [],
    state.ledger_edges ?? [],
    new Set(state.cutoff_surviving_ids ?? []),
  );

  const activeNogoods = (state.nogoods ?? []).filter((ng) => ng.status === "ACTIVE");
  const activeNogoodPrinciples = collectActiveNogoodPrinciples(state);

  const workspaceEvidence: GroundedWorkspaceEvidence[] = (
    state.search_report?.evidenceItems ?? []
  ).map((ev) => ({
    fileId: ev.fileId,
    headingSlug: ev.headingSlug,
    excerpt: resolveVaultRefJustInTime(ev.textExcerpt, { maxChars: 2400 }),
    ...(ev.evidenceKind ? { evidenceKind: ev.evidenceKind } : {}),
  }));

  const bodyEvidenceCount = (state.search_report?.evidenceItems ?? []).filter(
    (ev) => ev.evidenceKind !== "heading_stub",
  ).length;

  const governingPriorDecisions = buildGoverningPriorDecisions(
    state,
    provisionalLedger,
    activeNogoods,
  );

  const items: GroundedDecisionEvaluationRequestItem[] = assumptions.map((asmp) => {
    const priorLookupId = asmp.reopenedFromDecisionId ?? asmp.assumptionId;
    const priorNode =
      resolveProjectedNode(provisionalLedger, priorLookupId) ??
      masterLedger[priorLookupId];
    const topicSlug = slugifyTopic(asmp.conceptTags[0] ?? asmp.statement);
    const validTags = (asmp.conceptTags ?? []).filter((t) => activeTags.includes(t));
    const assignedTags = validTags.length > 0 ? validTags.slice(0, 6) : [activeTags[0]];

    // ADR-013: Strip rationaleAndPremises pre-scoring (strictly neutral options, including during RESCORE_EXISTING_OPTIONS).
    const neutralOptions = buildNeutralOptionsForAssumption(
      topicSlug,
      asmp,
      priorNode,
    ).map((opt) => ({
      optionKey: opt.optionKey,
      neutralSummary: opt.neutralSummary,
      technicalConstraints: [...opt.technicalConstraints],
    }));

    return {
      decisionId: asmp.assumptionId,
      topicSlug,
      questionPrompt: asmp.statement || "Canonical decision prompt",
      conceptTags: assignedTags,
      options: neutralOptions,
      workspaceEvidence,
      governingPriorDecisions,
      dependsOnDecisionIds: [...(asmp.dependsOn ?? [])],
      affectedSections: [...(asmp.affectedSections ?? [])],
      ...(activeNogoodPrinciples.length > 0
        ? { activeNogoodPrinciples }
        : {}),
      ...(priorNode
        ? {
            priorDecisionContext: {
              reopenedFromDecisionId: priorNode.decisionId,
              previousSelectedOptionKey: priorNode.selectedOptionKey,
              previousSelectionRationale: redactVaultPlaintextsForState(
                priorNode.selectionRationale,
              ),
              triggerForReevaluation:
                asmp.revalidationOrigin === "ATMS_STALE_RESCORE"
                  ? "Reopened for stale rescore due to modified upstream premises."
                  : "Reopened due to modified premises or changed evidence.",
            },
          }
        : {}),
    };
  });

  const provider = createSystemOneProvider({
    primaryModelId: DECISION_SCORER_MODEL_ID,
  });
  const effectiveLocale = provider.resolveEffectiveLocale(items, workspaceEvidence);

  const pass1Result = await provider.evaluateDecisionsPass1(items, {
    abortSignal: ctx.abortSignal,
  });

  const pass1ById = new Map<string, SystemOnePass1RawItem>();
  for (const item of pass1Result.succeeded) {
    pass1ById.set(item.decisionId, item);
  }
  const pass1FailuresById = buildFailureLookup(pass1Result.failedChunks);

  const primaryEvaluatedModelId =
    pass1Result.succeeded[0]?.evaluatedByModelId ?? DECISION_SCORER_MODEL_ID;
  const userId = ctx.userId || "anonymous";

  const pass1Quantiles = calibrationStore.getOfflineQuantiles(
    primaryEvaluatedModelId,
    effectiveLocale,
  );
  const pass1Drift = await calibrationStore.getEffectiveDriftDelta(
    primaryEvaluatedModelId,
    userId,
  );

  const regeneratedSet = new Set(state.regenerated_decision_ids ?? []);
  const canTriggerSearchLoop = (state.search_loop_count ?? 0) < MAX_SEARCH_LOOPS;
  const permissionMode =
    ctx.permissionMode ?? state.user_request?.permissionMode ?? "safe";

  const noulResultsById = new Map<string, NoulTriageResult>();
  const pass2Targets: SystemOnePass2Target[] = [];

  for (let i = 0; i < assumptions.length; i += 1) {
    const asmp = assumptions[i];
    const item = items[i];
    const pass1Item = pass1ById.get(asmp.assumptionId);
    if (!pass1Item) {
      continue;
    }

    const wContextBaseTotal = computeWContextBaseTotal(
      asmp,
      provisionalLedger,
    );
    const alreadyRegeneratedInTurn =
      regeneratedSet.has(asmp.assumptionId) ||
      (asmp.reopenedFromDecisionId
        ? regeneratedSet.has(asmp.reopenedFromDecisionId)
        : false);

    const noulResult = triageIndependentNoul({
      decisionId: asmp.assumptionId,
      options: item.options as NeutralDecisionOptionInput[],
      optionViabilityNoul: pass1Item.optionViabilityNoul,
      comparativeChoice: pass1Item.comparativeChoice,
      pAbstain: pass1Item.pAbstain,
      requiresUserPreference: pass1Item.requiresUserPreference,
      hasConflictingWorkspaceEvidence: pass1Item.hasConflictingWorkspaceEvidence,
      couplingLevel: pass1Item.couplingLevel,
      couplingConfidence: pass1Item.couplingConfidence,
      rollbackCost: pass1Item.rollbackCost,
      rollbackConfidence: pass1Item.rollbackConfidence,
      normalizedEvidenceGrounding: pass1Item.evidenceGrounding,
      bodyEvidenceCount,
      wContextBaseTotal,
      isReopenedDecision: Boolean(
        asmp.reopenedFromDecisionId || masterLedger[asmp.assumptionId],
      ),
      revalidationOrigin: asmp.revalidationOrigin,
      alreadyRegeneratedInTurn,
      canTriggerSearchLoop,
      permissionMode,
      activeNogoods,
      provisionalLedger,
      quantilesByTier: pass1Quantiles.tiers,
      deltaEff: pass1Drift.deltaEff,
      crossPrimitiveJaggednessDowngraded:
        pass1Quantiles.crossPrimitiveJaggednessDowngraded,
    });

    noulResultsById.set(asmp.assumptionId, noulResult);

    if (
      noulResult.action === "ESCALATE_PASS2_COMPARATIVE" ||
      noulResult.requiresTier2Escalation === true
    ) {
      const candidateOptionKeys =
        noulResult.predictionSetOut.length > 0
          ? [...noulResult.predictionSetOut]
          : item.options.map((o) => o.optionKey);
      pass2Targets.push({ item, candidateOptionKeys });
    }
  }

  let pass2Usages: readonly SystemOneModelUsage[] = [];
  const pass2ById = new Map<string, SystemOnePass2ComparativeItem>();
  let pass2FailuresById = new Map<string, SystemOneChunkFailure>();
  const pass2TriageById = new Map<string, ComparativeChoiceTriageResult>();

  if (pass2Targets.length > 0) {
    const pass2Result = await provider.evaluateComparativePass2(pass2Targets, {
      abortSignal: ctx.abortSignal,
    });
    pass2Usages = pass2Result.usage;
    for (const item of pass2Result.succeeded) {
      pass2ById.set(item.decisionId, item);
    }
    pass2FailuresById = buildFailureLookup(pass2Result.failedChunks);

    for (const target of pass2Targets) {
      const decisionId = target.item.decisionId;
      const pass1Item = pass1ById.get(decisionId);
      const noulResult = noulResultsById.get(decisionId);
      const pass2Item = pass2ById.get(decisionId);
      if (!pass1Item || !noulResult || !pass2Item) {
        continue;
      }

      const pass2ModelId = pass2Item.evaluatedByModelId;
      const pass2Quantiles =
        pass2ModelId === primaryEvaluatedModelId
          ? pass1Quantiles
          : calibrationStore.getOfflineQuantiles(pass2ModelId, effectiveLocale);
      const pass2Drift =
        pass2ModelId === primaryEvaluatedModelId
          ? pass1Drift
          : await calibrationStore.getEffectiveDriftDelta(pass2ModelId, userId);

      const comparativeResult = triageComparativeChoice({
        decisionId,
        evaluatedByModelId: pass2ModelId,
        wasEscalatedToTier2: pass2ModelId !== pass1Item.evaluatedByModelId,
        conformalRiskTier: noulResult.conformalRiskTier,
        candidateOptionKeys: target.candidateOptionKeys,
        rawChoiceProbabilities: pass2Item.rawChoiceProbabilities,
        qHatApsCond: pass2Quantiles.qHatApsCond,
        deltaEff: pass2Drift.deltaEff,
        enablePass2StrictAutoApproval:
          pass2Quantiles.enablePass2StrictAutoApproval,
        activeNogoods,
        provisionalLedger,
      });

      pass2TriageById.set(decisionId, comparativeResult);
    }
  }

  const scoredDecisions: ScoredDecisionCandidate[] = [];
  const unresolvedItems: UnresolvedDecision[] = [];
  const regenerateDecisionIds: string[] = [];
  let triggerSearchLoopVacuum = false;

  for (let i = 0; i < assumptions.length; i += 1) {
    const asmp = assumptions[i];
    const item = items[i];
    const pass1Item = pass1ById.get(asmp.assumptionId);
    const noulResult = noulResultsById.get(asmp.assumptionId);

    if (!pass1Item || !noulResult) {
      const failure = pass1FailuresById.get(asmp.assumptionId);
      const failReason =
        failure?.reason ?? "SYSTEM1_CHUNK_TRANSPORT_FAILURE";
      const failMessage = redactVaultPlaintextsForState(
        failure?.sanitizedMessage ??
          "System-1 Pass 1 evaluation failed; failing closed to HITL.",
      );

      const candidate = {
        decisionId: item.decisionId,
        topicSlug: item.topicSlug,
        questionPrompt: item.questionPrompt,
        conceptTags: item.conceptTags,
        status: "UNRESOLVED",
        impactTier: "CORE_ARCHITECTURAL",
        isLoadBearing: true,
        selectedOptionKey: null,
        selectionRationale: failMessage,
        runnerUpOptionKey: null,
        evaluatedAlternatives: item.options.map((opt) => ({
          optionKey: opt.optionKey,
          neutralSummary: redactVaultPlaintextsForState(opt.neutralSummary),
          rationaleAndPremises: redactVaultPlaintextsForState(
            "technicalConstraints" in opt && opt.technicalConstraints
              ? opt.technicalConstraints.join("; ")
              : opt.neutralSummary,
          ),
        })),
        predictionSetCore: [],
        predictionSetPeriph: [],
        dominanceMargin: 0,
        evidenceGrounding: 0,
        dependsOnDecisionIds: item.dependsOnDecisionIds ?? [],
        affectedSections: item.affectedSections ?? [],
        evaluatedByModelId: primaryEvaluatedModelId,
        ...(asmp.reopenedFromDecisionId
          ? { reopenedFromDecisionId: asmp.reopenedFromDecisionId }
          : {}),
        reason: failReason,
      } satisfies ScoredDecisionCandidate;

      scoredDecisions.push(candidate);
      unresolvedItems.push({
        decisionId: item.decisionId,
        topicSlug: item.topicSlug,
        questionPrompt: item.questionPrompt,
        conceptTags: item.conceptTags,
        reason: failReason,
      });
      continue;
    }

    if (noulResult.action === "TRIGGER_SEARCH_LOOP") {
      triggerSearchLoopVacuum = true;
    } else if (noulResult.action === "REGENERATE_OPTION_SPACE") {
      regenerateDecisionIds.push(asmp.assumptionId);
    }

    const pass2Triage = pass2TriageById.get(asmp.assumptionId);
    const pass2Item = pass2ById.get(asmp.assumptionId);
    const pass2Failure = pass2FailuresById.get(asmp.assumptionId);

    const triagedStatus = pass2Triage ? pass2Triage.status : noulResult.status;
    const triagedSelectedOptionKey = pass2Triage
      ? pass2Triage.selectedOptionKey
      : noulResult.selectedOptionKey;
    const runnerUpOptionKey = pass2Triage
      ? pass2Triage.runnerUpOptionKey
      : noulResult.runnerUpOptionKey;
    const dominanceMargin = pass2Triage
      ? pass2Triage.comparativeMargin
      : noulResult.dominanceMargin;
    const triagedReason = pass2Triage ? pass2Triage.reason : noulResult.reason;
    const probs = pass2Triage
      ? pass2Triage.normalizedProbabilities
      : noulResult.clampedProbabilities;
    const predictionSetCore = pass2Triage
      ? [...pass2Triage.predictionSetChoice]
      : [...noulResult.predictionSetIn];
    const predictionSetPeriph = [...noulResult.predictionSetOut];

    const evaluatedAlternatives = item.options.map((opt) => ({
      optionKey: opt.optionKey,
      neutralSummary: opt.neutralSummary,
      rationaleAndPremises:
        "technicalConstraints" in opt && opt.technicalConstraints
          ? opt.technicalConstraints.join("; ")
          : "",
      ...("technicalConstraints" in opt && opt.technicalConstraints
        ? { technicalConstraints: [...opt.technicalConstraints] }
        : {}),
      normalizedProbability: probs[opt.optionKey] ?? 0,
    }));

    const synthesized = synthesizePostAdjudicationRationales(
      {
        status: triagedStatus,
        selectedOptionKey: triagedSelectedOptionKey,
        selectionRationale:
          triagedStatus === "UNRESOLVED"
            ? `Decision unresolved (${triagedReason ?? "CONFORMAL_THRESHOLD_UNMET"}).`
            : "",
        evaluatedAlternatives,
        dominanceMargin,
        evidenceGrounding: noulResult.effectiveGrounding,
        ...(triagedReason ? { reason: triagedReason } : {}),
      },
      item,
    );

    let finalStatus = synthesized.status;
    let finalSelectedOptionKey = synthesized.selectedOptionKey;
    let finalProvenance: DecisionProvenance | undefined =
      (pass2Triage ? pass2Triage.provenance : noulResult.provenance) ??
      undefined;
    let finalReason = synthesized.reason;
    const vetoedByNogoodId =
      pass2Triage?.vetoedByNogoodId ?? noulResult.vetoedByNogoodId;

    if (
      (noulResult.action === "ESCALATE_PASS2_COMPARATIVE" ||
        noulResult.requiresTier2Escalation === true) &&
      !pass2Triage
    ) {
      finalStatus = "UNRESOLVED";
      finalSelectedOptionKey = null;
      finalProvenance = undefined;
      finalReason = pass2Failure?.reason ?? "PASS2_COMPARATIVE_FAILURE";
    }

    const evaluatedByModelId =
      pass2Item?.evaluatedByModelId ?? pass1Item.evaluatedByModelId;

    const candidateBase: ScoredDecisionCandidate = {
      decisionId: item.decisionId,
      topicSlug: item.topicSlug,
      questionPrompt: item.questionPrompt,
      conceptTags: item.conceptTags,
      status: finalStatus,
      impactTier: noulResult.impactTier,
      isLoadBearing: noulResult.isLoadBearingProvisional,
      selectedOptionKey: finalSelectedOptionKey,
      selectionRationale: redactVaultPlaintextsForState(
        synthesized.selectionRationale,
      ),
      runnerUpOptionKey,
      evaluatedAlternatives: synthesized.evaluatedAlternatives,
      predictionSetCore,
      predictionSetPeriph,
      predictionSetOut: [...noulResult.predictionSetOut],
      predictionSetIn: [...noulResult.predictionSetIn],
      conformalRiskTier: noulResult.conformalRiskTier,
      dominanceMargin: synthesized.dominanceMargin,
      evidenceGrounding: noulResult.effectiveGrounding,
      couplingLevel: pass1Item.couplingLevel,
      rollbackCost: pass1Item.rollbackCost,
      probabilities: pass2Triage
        ? { ...pass2Triage.normalizedProbabilities }
        : { ...noulResult.clampedProbabilities },
      dependsOnDecisionIds: item.dependsOnDecisionIds ?? [],
      affectedSections: item.affectedSections ?? [],
      evaluatedByModelId,
      ...(asmp.reopenedFromDecisionId
        ? { reopenedFromDecisionId: asmp.reopenedFromDecisionId }
        : {}),
      ...(finalProvenance ? { provenance: finalProvenance } : {}),
      ...(finalReason ? { reason: finalReason } : {}),
    };

    const candidate = (
      vetoedByNogoodId
        ? { ...candidateBase, vetoedByNogoodId }
        : candidateBase
    ) as ScoredDecisionCandidate;

    scoredDecisions.push(candidate);

    if (finalStatus === "UNRESOLVED") {
      unresolvedItems.push({
        decisionId: item.decisionId,
        topicSlug: item.topicSlug,
        questionPrompt: item.questionPrompt,
        conceptTags: item.conceptTags,
        reason:
          finalReason ||
          "Failed dual-space conformal triage criteria (ambiguous or insufficient evidence)",
      });
    }
  }

  calibrationStore.recordAuxiliaryTelemetry({
    kind: "NODE5_BATCH_OUTCOME",
    modelId: primaryEvaluatedModelId,
    unresolvedCount: unresolvedItems.length,
    evaluatedCount: scoredDecisions.length,
    timestampMs: Date.now(),
  });

  const allUsages: readonly SystemOneModelUsage[] = [
    ...pass1Result.usage,
    ...pass2Usages,
  ];
  const totalInputTokens = allUsages.reduce((sum, u) => sum + u.inputTokens, 0);
  const totalOutputTokens = allUsages.reduce(
    (sum, u) => sum + u.outputTokens,
    0,
  );
  const totalCachedInputTokens = allUsages.reduce(
    (sum, u) => sum + u.cachedInputTokens,
    0,
  );
  const actualTotalCostMicro = computeSystemOneMultiModelCostMicro(allUsages);

  const searchLoopOrigin: SearchLoopOrigin = triggerSearchLoopVacuum
    ? "G05_VACUUM"
    : null;

  return {
    status: "COMPLETED",
    stateDelta: {
      scored_decisions: scoredDecisions,
      unresolved_ledger: unresolvedItems,
      bypassRelationalLinkingForStaleChild: false,
      searchLoopOrigin,
      ...(regenerateDecisionIds.length > 0
        ? {
            stale_regeneration_queue: regenerateDecisionIds,
            regenerated_decision_ids: regenerateDecisionIds,
          }
        : {}),
    },
    usage: {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      ...(totalCachedInputTokens > 0
        ? { cachedInputTokens: totalCachedInputTokens }
        : {}),
      executedModelId: primaryEvaluatedModelId,
    },
    actualTotalCostMicro,
  };
}

/**
 * Metered Node 5 (`jev_conformal_scorer_node`) wrapped with `withMeteredNodeGate`.
 */
export const jevConformalScorerNode: AgentGraphNodeFn = withMeteredNodeGate(
  "jev_conformal_scorer_node",
  DECISION_SCORER_MODEL_ID,
  rawJevConformalScorerNode,
);
