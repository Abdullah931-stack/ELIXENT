/**
 * Justification-Driven ATMS Relational Linker (ATMS Stage 2 — Step 2)
 *
 * Implements `ELIXENT-ARCH-02` §5.1 & §5.2 batched relational link evaluation between
 * newly extracted assumptions and deterministically retrieved prior candidate decisions.
 *
 * Key Architectural Invariants:
 * 1. Waterfall Prevention: Collects all assumption-candidate comparison pairs across all
 *    assumptions into a single flattened array for one unified `evaluateRelationalLinksBatch`
 *    call, avoiding N+1 serial network roundtrips.
 * 2. Deterministic Reconstruction: Reconstitutes adjudication results keyed by
 *    `(assumptionId, targetDecisionId)` while preserving:
 *      a) The exact ordering of the input `assumptions` array.
 *      b) The candidate ranking order produced by `retrieveCandidatePriorDecisions`.
 * 3. Boundary Defense: Safely short-circuits on empty assumptions, empty/uninitialized
 *    `masterLedger`, or empty candidate sets, returning empty relation groups without
 *    invoking the external evaluation service.
 * 4. Closed-World Concept Intersection: Computes `sharedConceptTags` via normalized
 *    taxonomic comparison (`normalizeConceptTag`), filtering invalid or empty strings.
 */

import type { ATMSDecisionNode, DecisionEdgeStrength } from "./dag";
import type { CandidateRetrievalInput } from "./candidate-retriever";
import {
  retrieveCandidatePriorDecisionsBatch,
  DEFAULT_MAX_CANDIDATE_DECISIONS,
} from "./candidate-retriever";
import { normalizeConceptTag } from "@/core/agent/taxonomy/predefined-tags";
import type {
  RelationalLinkType,
  RelationalLinkPairInput,
  RelationalAdjudicationItem,
} from "@/core/agent/schemas/decision-schemas";
import {
  createSystemOneProvider,
  computeSystemOneMultiModelCostMicro,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  JevApiError,
  type SystemOneModelUsage,
  type SystemOnePredicateEvaluationResult,
  type SystemOneRelationType,
} from "@/lib/jev/client";

// ============================================================================
// 1. Exported Types & Constants
// ============================================================================

export const RELATIONAL_CONFIDENCE_INDEPENDENT_THRESHOLD = 0.45;
export const RELATIONAL_CONFIDENCE_FULL_GATE_THRESHOLD = 0.7;

export interface LinkedAssumptionRelation {
  targetDecisionId: string;
  relationType: RelationalLinkType;
  confidence: number;
  justification: string;
  edgeStrength?: DecisionEdgeStrength;
  isExplicitUserOverrideRequest?: boolean;
  isIrreconcilableContradiction?: number;
}

export interface LinkedAssumptionGroup<
  TAssumption extends CandidateRetrievalInput = CandidateRetrievalInput,
> {
  assumption: TAssumption;
  relations: LinkedAssumptionRelation[];
}

export interface RelationalLinkerOptions {
  maxCandidates?: number;
  includeInactive?: boolean;
  breadcrumbLookup?: ReadonlyMap<string, readonly string[]>;
  abortSignal?: AbortSignal;
  primaryModelId?: string;
  tier2ModelId?: string | null;
}

export interface LinkedAssumptionsWithUsageResult<
  TAssumption extends CandidateRetrievalInput = CandidateRetrievalInput,
> {
  readonly groups: Array<LinkedAssumptionGroup<TAssumption>>;
  readonly usage: readonly SystemOneModelUsage[];
  readonly actualTotalCostMicro: bigint;
}

// ============================================================================
// 2. Internal Context & Helper Functions
// ============================================================================

interface AssumptionRetrievalContext<TAssumption extends CandidateRetrievalInput> {
  readonly assumption: TAssumption;
  readonly candidates: readonly ATMSDecisionNode[];
}

function computeSharedConceptTags(
  assumptionTags: readonly string[] | undefined,
  candidateTags: readonly string[] | undefined
): string[] {
  if (
    !Array.isArray(assumptionTags) ||
    !Array.isArray(candidateTags) ||
    assumptionTags.length === 0 ||
    candidateTags.length === 0
  ) {
    return [];
  }

  const normalizedAssumptionTags = new Set<string>();
  for (const rawTag of assumptionTags) {
    if (typeof rawTag !== "string") continue;
    const normalized = normalizeConceptTag(rawTag);
    if (normalized.length > 0) {
      normalizedAssumptionTags.add(normalized);
    }
  }

  if (normalizedAssumptionTags.size === 0) {
    return [];
  }

  const sharedTags: string[] = [];
  const seenCandidateTags = new Set<string>();

  for (const rawTag of candidateTags) {
    if (typeof rawTag !== "string") continue;
    const normalized = normalizeConceptTag(rawTag);
    if (
      normalized.length > 0 &&
      normalizedAssumptionTags.has(normalized) &&
      !seenCandidateTags.has(normalized)
    ) {
      seenCandidateTags.add(normalized);
      sharedTags.push(normalized);
    }
  }

  return sharedTags;
}

function extractAssumptionStatement(assumption: CandidateRetrievalInput): string {
  const statement =
    typeof assumption.assumptionStatement === "string"
      ? assumption.assumptionStatement
      : typeof assumption.statement === "string"
        ? assumption.statement
        : "";
  return statement.trim();
}

function buildComparisonPair(
  assumption: CandidateRetrievalInput,
  candidate: ATMSDecisionNode
): RelationalLinkPairInput {
  const candidateSelectionRationale =
    typeof candidate.selectionRationale === "string"
      ? candidate.selectionRationale.slice(0, 300)
      : undefined;

  const candidateEvaluatedAlternatives = Array.isArray(candidate.evaluatedAlternatives)
    ? candidate.evaluatedAlternatives
    : undefined;

  const candidateAffectedSections = Array.isArray(candidate.affectedSections)
    ? candidate.affectedSections
        .filter(
          (s) =>
            s &&
            typeof s.fileId === "string" &&
            s.fileId.length > 0 &&
            typeof s.headingSlug === "string" &&
            s.headingSlug.length > 0
        )
        .map((s) => ({ fileId: s.fileId, headingSlug: s.headingSlug }))
    : undefined;

  return {
    assumptionId: assumption.assumptionId,
    candidateDecisionId: candidate.decisionId,
    assumptionStatement: extractAssumptionStatement(assumption),
    candidatePrompt: candidate.questionPrompt,
    candidateSelectedOption: candidate.selectedOptionKey,
    candidateSelectionRationale,
    candidateEvaluatedAlternatives,
    candidateAffectedSections,
    sharedConceptTags: computeSharedConceptTags(
      assumption.conceptTags,
      candidate.conceptTags
    ),
  };
}

function createCompositeKey(assumptionId: string, targetDecisionId: string): string {
  return `${assumptionId}::${targetDecisionId}`;
}

function normalizeRelationByConfidence(
  relationType: RelationalLinkType,
  confidence: number
): RelationalLinkType {
  // 3-zone confidence thresholds (SRS-01 §5.3):
  // - < 0.45: force INDEPENDENT
  // - [0.45, 0.70) & >= 0.70: preserve adjudicated relation & confidence for Node 4
  if (!Number.isFinite(confidence) || confidence < RELATIONAL_CONFIDENCE_INDEPENDENT_THRESHOLD) {
    return "INDEPENDENT";
  }
  return relationType;
}

interface EnrichedRelationalAdjudicationItem extends RelationalAdjudicationItem {
  isIrreconcilableContradiction?: number;
}

function indexAdjudications(
  adjudications: readonly EnrichedRelationalAdjudicationItem[]
): Map<string, LinkedAssumptionRelation> {
  const lookup = new Map<string, LinkedAssumptionRelation>();
  for (const item of adjudications) {
    const key = createCompositeKey(item.assumptionId, item.targetDecisionId);
    const relation: LinkedAssumptionRelation = {
      targetDecisionId: item.targetDecisionId,
      relationType: normalizeRelationByConfidence(item.relationType, item.confidence),
      confidence: item.confidence,
      justification: item.justification,
      ...(item.edgeStrength !== undefined ? { edgeStrength: item.edgeStrength } : {}),
      ...(item.is_explicit_user_override_request !== undefined
        ? { isExplicitUserOverrideRequest: item.is_explicit_user_override_request }
        : {}),
      ...(item.isIrreconcilableContradiction !== undefined
        ? { isIrreconcilableContradiction: item.isIrreconcilableContradiction }
        : {}),
    };
    lookup.set(key, relation);
  }
  return lookup;
}

function mapPredicateResultsToAdjudications(
  results: readonly SystemOnePredicateEvaluationResult[],
  pairKeyLookup: ReadonlyMap<string, { readonly assumptionId: string; readonly targetDecisionId: string }>
): EnrichedRelationalAdjudicationItem[] {
  const items: EnrichedRelationalAdjudicationItem[] = [];
  for (const res of results) {
    const mappedPair = pairKeyLookup.get(res.pairOrDecisionId);
    if (!mappedPair) continue;

    const relationType: SystemOneRelationType = res.relationType ?? "INDEPENDENT";
    const confidence =
      typeof res.relationConfidence === "number" && Number.isFinite(res.relationConfidence)
        ? res.relationConfidence
        : 0;
    const edgeStrength: DecisionEdgeStrength | undefined =
      relationType === "DEPENDS_ON" || relationType === "REFINES"
        ? typeof res.isHardPrerequisite === "number" && res.isHardPrerequisite >= 0.7
          ? "HARD_PREREQUISITE"
          : "SOFT_ALIGNMENT"
        : undefined;
    const isExplicitUserOverrideRequest =
      typeof res.isExplicitUserOverrideRequest === "number"
        ? res.isExplicitUserOverrideRequest >= 0.7
        : undefined;

    items.push({
      assumptionId: mappedPair.assumptionId,
      targetDecisionId: mappedPair.targetDecisionId,
      relationType,
      confidence,
      justification:
        res.justification && res.justification.trim().length > 0
          ? res.justification
          : `Evaluated ${relationType} via SystemOneProvider NODE4_RELATIONAL.`,
      ...(edgeStrength !== undefined ? { edgeStrength } : {}),
      ...(isExplicitUserOverrideRequest !== undefined
        ? { is_explicit_user_override_request: isExplicitUserOverrideRequest }
        : {}),
      ...(typeof res.isIrreconcilableContradiction === "number" &&
      Number.isFinite(res.isIrreconcilableContradiction)
        ? { isIrreconcilableContradiction: res.isIrreconcilableContradiction }
        : {}),
    });
  }
  return items;
}

function assembleLinkedGroups<TAssumption extends CandidateRetrievalInput>(
  contexts: readonly AssumptionRetrievalContext<TAssumption>[],
  lookup: ReadonlyMap<string, LinkedAssumptionRelation>
): Array<LinkedAssumptionGroup<TAssumption>> {
  return contexts.map(({ assumption, candidates }) => {
    const relations: LinkedAssumptionRelation[] = [];
    for (const candidate of candidates) {
      const key = createCompositeKey(assumption.assumptionId, candidate.decisionId);
      const matched = lookup.get(key);
      if (matched) {
        relations.push(matched);
      }
    }
    return { assumption, relations };
  });
}

// ============================================================================
// 3. Exported Orchestrator Implementation
// ============================================================================

/**
 * Links newly extracted assumptions to prior decisions in `masterLedger` via deterministic
 * single-pass O(N) top-K candidate retrieval followed by a single batched relational adjudication call.
 *
 * Adheres to `ELIXENT-ARCH-02` §5.1 & §5.2 (`SRS-01` §5.3-5.4):
 * - Retrieves candidates once per batch via `retrieveCandidatePriorDecisionsBatch`.
 * - Flattens all comparison pairs across assumptions to prevent N+1 waterfall calls.
 * - Normalizes sub-0.45 confidence links to `INDEPENDENT` while preserving `[0.45, 0.70)` and `>= 0.70`
 *   for downstream `Node 4` Ambiguity/Anti-Domino routing.
 * - Restores deterministic grouping preserving input assumption and candidate ranking order.
 */
/**
 * Metered variant of `linkAssumptionsToPriorDecisions` returning both grouped
 * relations and exact `SystemOneProvider` multi-model usage + micro-credit cost.
 */
export async function linkAssumptionsToPriorDecisionsWithUsage<
  TAssumption extends CandidateRetrievalInput = CandidateRetrievalInput,
>(
  assumptions: readonly TAssumption[],
  masterLedger: Record<string, ATMSDecisionNode>,
  options?: RelationalLinkerOptions
): Promise<LinkedAssumptionsWithUsageResult<TAssumption>> {
  if (!assumptions || !Array.isArray(assumptions) || assumptions.length === 0) {
    return {
      groups: [],
      usage: [],
      actualTotalCostMicro: BigInt(0),
    };
  }

  if (
    !masterLedger ||
    typeof masterLedger !== "object" ||
    Object.keys(masterLedger).length === 0
  ) {
    return {
      groups: assumptions.map((assumption) => ({
        assumption,
        relations: [],
      })),
      usage: [],
      actualTotalCostMicro: BigInt(0),
    };
  }

  const maxCandidates = options?.maxCandidates ?? DEFAULT_MAX_CANDIDATE_DECISIONS;
  const candidatesByAssumption = retrieveCandidatePriorDecisionsBatch(
    assumptions,
    masterLedger,
    {
      maxCandidates,
      includeInactive: options?.includeInactive,
      breadcrumbLookup: options?.breadcrumbLookup,
    }
  );

  const contexts: Array<AssumptionRetrievalContext<TAssumption>> = [];
  const allPairs: RelationalLinkPairInput[] = [];
  const pairKeyLookup = new Map<
    string,
    { readonly assumptionId: string; readonly targetDecisionId: string }
  >();

  for (const assumption of assumptions) {
    const candidates = candidatesByAssumption.get(assumption.assumptionId) ?? [];
    contexts.push({ assumption, candidates });

    for (const candidate of candidates) {
      const pair = buildComparisonPair(assumption, candidate);
      allPairs.push(pair);
      pairKeyLookup.set(`${pair.assumptionId}:${pair.candidateDecisionId}`, {
        assumptionId: pair.assumptionId,
        targetDecisionId: pair.candidateDecisionId,
      });
    }
  }

  if (allPairs.length === 0) {
    return {
      groups: assumptions.map((assumption) => ({
        assumption,
        relations: [],
      })),
      usage: [],
      actualTotalCostMicro: BigInt(0),
    };
  }

  const provider = createSystemOneProvider({
    primaryModelId: options?.primaryModelId ?? DEFAULT_ARABIC_PRIMARY_MODEL,
    tier2ModelId: options?.tier2ModelId ?? "fastino/glide",
  });

  const sharedResult = await provider.evaluateSharedContextPredicates(
    {
      mode: "NODE4_RELATIONAL",
      pairs: allPairs,
    },
    { abortSignal: options?.abortSignal }
  );

  if (sharedResult.failedChunks.length > 0) {
    const firstFailure = sharedResult.failedChunks[0]!;
    throw new JevApiError(
      `SystemOneProvider NODE4_RELATIONAL failed (${firstFailure.reason}): ${firstFailure.sanitizedMessage}`,
      firstFailure.statusCode
    );
  }

  const adjudications = mapPredicateResultsToAdjudications(
    sharedResult.results,
    pairKeyLookup
  );
  const adjudicationLookup = indexAdjudications(adjudications);
  const groups = assembleLinkedGroups(contexts, adjudicationLookup);
  const actualTotalCostMicro = computeSystemOneMultiModelCostMicro(sharedResult.usage);

  return {
    groups,
    usage: sharedResult.usage,
    actualTotalCostMicro,
  };
}

export async function linkAssumptionsToPriorDecisions<
  TAssumption extends CandidateRetrievalInput = CandidateRetrievalInput,
>(
  assumptions: readonly TAssumption[],
  masterLedger: Record<string, ATMSDecisionNode>,
  options?: RelationalLinkerOptions
): Promise<Array<LinkedAssumptionGroup<TAssumption>>> {
  const result = await linkAssumptionsToPriorDecisionsWithUsage(
    assumptions,
    masterLedger,
    options
  );
  return result.groups;
}
