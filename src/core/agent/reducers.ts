/**
 * Pure State Channel Reducers for AgentGraphState
 *
 * Implements the deterministic, side-effect-free reducer functions specified in
 * ELIXENT-ARCH-02 §2 (State Channel Contracts & Pure Reducer Semantics).
 *
 * Architectural Invariants:
 * 1. Pure & Synchronous: Every reducer is `(current, update) => next` with zero I/O,
 *    zero async, and zero mutation of input arguments.
 * 2. JSON-Serializable Output: All returned values use plain objects, arrays, and
 *    strings — never `Map`, `Set`, or `BigInt` at the boundary.
 * 3. Idempotent Deduplication: Composite keys prevent duplicate entries across
 *    search evidence, assumptions, inspection paths, and section targets.
 */

import type {
  ATMSDecisionNode,
  DecisionProvenance,
  EvaluatedAlternativeRecord,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import { isSystemReservedDecisionId } from "@/core/agent/taxonomy/predefined-tags";
import type { ProjectTaxonomyState } from "@/core/agent/taxonomy/predefined-tags";
import type {
  QuestionQueue,
  SearchEvidenceKind,
  SectionTarget,
} from "@/core/agent/schemas/decision-schemas";

// ---------------------------------------------------------------------------
// 1. Locally Defined Types
// ---------------------------------------------------------------------------

/**
 * Execution permission mode controlling auto-approval of file mutations and overrides.
 */
export type AgentPermissionMode = "safe" | "semi_auto" | "full_auto";

/**
 * Conversation message entry stored in `AgentGraphState.messages`.
 */
export interface AgentConversationMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly content: string;
  readonly createdAt: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
}

/**
 * Single evidence entry within a search report, keyed by `(fileId, headingSlug)`.
 */
export interface SearchReportEvidence {
  readonly fileId: string;
  readonly headingSlug: string;
  readonly breadcrumb: readonly string[];
  readonly textExcerpt: string;
  readonly vaultRef?: string;
  readonly ownBodyHash?: string;
  readonly evidenceKind?: SearchEvidenceKind;
}

/**
 * Aggregated search report produced by `search_synthesizer_node`.
 */
export interface SearchReport {
  readonly evidenceItems: readonly SearchReportEvidence[];
  readonly inspectedPaths: readonly string[];
  readonly summary: string;
}

/**
 * Origin of a supplementary search loop (`G04_EVIDENCE_GAP` or `G05_VACUUM`).
 */
export type SearchLoopOrigin = "G04_EVIDENCE_GAP" | "G05_VACUUM" | null;

/**
 * Section invalidation target supporting prose-ref-only synchronization flags.
 */
export interface SectionInvalidationTarget extends SectionTarget {
  readonly proseRefSyncOnly?: boolean;
}

/**
 * Pending ownBodyHash refresh entry queued after section re-anchoring.
 */
export interface PendingHashRefresh {
  readonly decisionId: string;
  readonly fileId: string;
  readonly headingSlug: string;
  readonly previousOwnBodyHash: string;
  readonly updatedOwnBodyHash: string;
}

/**
 * V2 conformal & re-evaluation extensions for scored decision candidates.
 */
export interface ScoredDecisionCandidateV2Extensions {
  readonly reopenedFromDecisionId?: string;
  readonly predictionSetOut?: readonly string[];
  readonly predictionSetIn?: readonly string[];
  readonly evaluatedByModelId?: string;
  readonly conformalRiskTier?: "STRICT_05" | "MODERATE_10" | "RELAXED_20";
}

/**
 * Normalized intermediate representation of a scored decision candidate.
 */
export interface ScoredDecisionCandidate
  extends ScoredDecisionCandidateV2Extensions {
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
  readonly predictionSetCore?: readonly string[];
  readonly predictionSetPeriph?: readonly string[];
  readonly dominanceMargin?: number;
  readonly evidenceGrounding?: number;
  readonly probabilities?: Record<string, number>;
  readonly options?: ReadonlyArray<{
    readonly optionKey: string;
    readonly neutralSummary: string;
    readonly rationaleAndPremises: string;
  }>;
  readonly couplingLevel?: number;
  readonly rollbackCost?: number;
  readonly dependsOnDecisionIds?: readonly string[];
  readonly affectedSections?: ReadonlyArray<{
    readonly fileId: string;
    readonly headingSlug: string;
  }>;
  readonly reason?: string;
}

/**
 * Structured user request input for the agent graph.
 */
export interface UserRequest {
  readonly prompt: string;
  readonly workspaceId: string;
  readonly projectId?: string;
  readonly turnId: string;
  readonly targetFileIds: readonly string[];
  readonly permissionMode: AgentPermissionMode;
  readonly selectedSystem2ModelId: string;
}

/**
 * Budget tracking state using decimal string representation for JSON-safe BigInt arithmetic.
 */
export interface BudgetTrackingState {
  readonly reservedMicro: string;
  readonly spentMicro: string;
}

/**
 * A decision that failed the conformal prediction criteria and awaits
 * supplementary search or user escalation.
 */
export interface UnresolvedDecision {
  readonly decisionId: string;
  readonly topicSlug: string;
  readonly questionPrompt: string;
  readonly conceptTags: readonly string[];
  readonly reason: string;
}

/**
 * Structured clarifying question batch for human-in-the-loop interrupts.
 */
export type ClarifyingQuestionBatch = QuestionQueue;

// ---------------------------------------------------------------------------
// 2. Constants
// ---------------------------------------------------------------------------

/** Maximum number of supplementary search loops before escalation to user. */
export const MAX_SEARCH_LOOPS = 3;

/** Maximum number of ATMS revalidation waves before deferring stale children. */
export const MAX_REVALIDATION_WAVES = 4;

/** Precedence ranking for search report evidence kinds (higher wins). */
export const SEARCH_EVIDENCE_KIND_RANK: Readonly<
  Record<SearchEvidenceKind, number>
> = {
  section_body: 3,
  lexical_match: 2,
  heading_stub: 1,
};

/**
 * Returns the precedence rank for a search evidence entry, defaulting
 * omitted `evidenceKind` to `heading_stub` (rank 1).
 */
export function getEvidenceRank(entry: SearchReportEvidence): number {
  return SEARCH_EVIDENCE_KIND_RANK[entry.evidenceKind ?? "heading_stub"] ?? 1;
}

// ---------------------------------------------------------------------------
// 3. Internal Helpers
// ---------------------------------------------------------------------------

/**
 * Deterministically upserts items by a computed key while preserving insertion
 * order: existing keys are replaced in place and new keys are appended.
 */
function upsertByKey<T>(
  current: readonly T[],
  update: readonly T[],
  getKey: (item: T) => string,
): T[] {
  const indexByKey = new Map<string, number>();
  const merged: T[] = [];

  for (const item of current) {
    indexByKey.set(getKey(item), merged.length);
    merged.push(item);
  }

  for (const item of update) {
    const key = getKey(item);
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      merged[existingIdx] = item;
    } else {
      indexByKey.set(key, merged.length);
      merged.push(item);
    }
  }

  return merged;
}

/**
 * Merges string ID arrays via deduplicated set union, treating an empty
 * `update` array (`[]`) as an explicit-clear signal.
 */
function mergeUniqueIdsWithExplicitClear(
  current: readonly string[],
  update: readonly string[],
): string[] {
  if (update.length === 0) {
    return [];
  }
  return Array.from(new Set([...current, ...update]));
}

/**
 * Merges two search evidence entries for the same `(fileId, headingSlug)` key,
 * enforcing strict rank precedence (`section_body > lexical_match > heading_stub`)
 * and preserving `ownBodyHash` across rank transitions.
 */
function mergeEvidenceEntry(
  existing: SearchReportEvidence | undefined,
  incoming: SearchReportEvidence,
): SearchReportEvidence {
  if (!existing) {
    return incoming;
  }

  const existingRank = getEvidenceRank(existing);
  const incomingRank = getEvidenceRank(incoming);
  const winner = incomingRank < existingRank ? existing : incoming;
  const loser = incomingRank < existingRank ? incoming : existing;
  const resolvedHash = winner.ownBodyHash ?? loser.ownBodyHash;

  if (resolvedHash !== undefined && winner.ownBodyHash !== resolvedHash) {
    return { ...winner, ownBodyHash: resolvedHash };
  }
  return winner;
}

// ---------------------------------------------------------------------------
// 4. Pure Reducer Functions
// ---------------------------------------------------------------------------

/**
 * Merges conversation messages by `id` while preserving insertion order.
 * Newer messages with an existing `id` replace older ones in place.
 *
 * @param current - Existing conversation messages.
 * @param update - Incoming messages to merge.
 * @returns A new array of deduplicated conversation messages.
 */
export function reduceMessages(
  current: readonly AgentConversationMessage[],
  update: readonly AgentConversationMessage[],
): AgentConversationMessage[] {
  return upsertByKey(current, update, (msg) => msg.id);
}

/**
 * Deep-merges search report evidence entries, deduplicating by composite key
 * `${fileId}:${headingSlug}` with strict rank precedence
 * (`section_body > lexical_match > heading_stub`) so stubs never overwrite
 * body-backed excerpts, while preserving `ownBodyHash`.
 * Inspected paths are merged via set union. Summary is replaced by the update.
 *
 * @param current - The existing search report state.
 * @param update - The incoming search report to merge.
 * @returns A new merged SearchReport with deduplicated evidence and paths.
 */
export function reduceSearchReport(
  current: SearchReport,
  update: SearchReport,
): SearchReport {
  const evidenceMap = new Map<string, SearchReportEvidence>();

  for (const entry of current.evidenceItems) {
    const key = `${entry.fileId}:${entry.headingSlug}`;
    evidenceMap.set(key, mergeEvidenceEntry(evidenceMap.get(key), entry));
  }

  for (const entry of update.evidenceItems) {
    const key = `${entry.fileId}:${entry.headingSlug}`;
    evidenceMap.set(key, mergeEvidenceEntry(evidenceMap.get(key), entry));
  }

  const mergedPaths = Array.from(
    new Set([...current.inspectedPaths, ...update.inspectedPaths]),
  );

  return {
    evidenceItems: Array.from(evidenceMap.values()),
    inspectedPaths: mergedPaths,
    summary: update.summary || current.summary,
  };
}

/**
 * Produces a deduplicated set union of locally inspected file/heading paths.
 *
 * @param current - The existing set of inspected paths.
 * @param update - New paths to merge into the set.
 * @returns A new array containing the deduplicated union of both sets.
 */
export function reduceLocalInspectionState(
  current: string[],
  update: string[],
): string[] {
  return Array.from(new Set([...current, ...update]));
}

/**
 * Upserts assumption items by `assumptionId`. Newer entries with a matching ID
 * replace existing ones; entries with new IDs are appended.
 *
 * @param current - The existing array of assumption items.
 * @param update - Incoming assumption items to upsert.
 * @returns A new array with assumptions merged by `assumptionId`.
 */
export function reduceAssumptions<
  T extends { readonly assumptionId: string },
>(current: readonly T[], update: readonly T[]): T[] {
  const map = new Map<string, T>();

  for (const item of current) {
    map.set(item.assumptionId, item);
  }

  for (const item of update) {
    map.set(item.assumptionId, item);
  }

  return Array.from(map.values());
}

/**
 * Deep-merges ATMS decision node records, filtering out entries whose
 * `decisionId` key matches system-reserved sentinel IDs (e.g. `__PROJECT_TAXONOMY__`).
 *
 * @param current - The existing master ledger record.
 * @param update - Incoming decision nodes to merge into the ledger.
 * @returns A new record with merged decision nodes, excluding system-reserved IDs.
 */
export function reduceMasterLedger(
  current: Record<string, ATMSDecisionNode>,
  update: Record<string, ATMSDecisionNode>,
): Record<string, ATMSDecisionNode> {
  const merged: Record<string, ATMSDecisionNode> = {};

  for (const [key, node] of Object.entries(current)) {
    if (!isSystemReservedDecisionId(key)) {
      merged[key] = node;
    }
  }

  for (const [key, node] of Object.entries(update)) {
    if (!isSystemReservedDecisionId(key)) {
      merged[key] = node;
    }
  }

  return merged;
}

/**
 * Last-write replacement with null-coalescing fallback: returns the update
 * value if non-null, otherwise preserves the current value.
 *
 * @param current - The existing project taxonomy state.
 * @param update - The incoming project taxonomy state (may be null).
 * @returns The update value if non-null, otherwise the current value.
 */
export function reduceProjectTaxonomy(
  current: ProjectTaxonomyState | null,
  update: ProjectTaxonomyState | null,
): ProjectTaxonomyState | null {
  return update ?? current;
}

/**
 * Aggregates section targets across ATMS DAG invalidation entries,
 * deduplicating within each decision ID by composite key `${fileId}:${headingSlug}`.
 *
 * @param current - The existing invalidation map.
 * @param update - Incoming invalidation entries to aggregate.
 * @returns A new record with merged and deduplicated section targets per decision ID.
 */
export function reduceInvalidationMap(
  current: Record<string, SectionInvalidationTarget[]>,
  update: Record<string, SectionInvalidationTarget[]>,
): Record<string, SectionInvalidationTarget[]> {
  const merged: Record<string, SectionInvalidationTarget[]> = {};

  // Copy current entries
  for (const [decisionId, sections] of Object.entries(current)) {
    merged[decisionId] = [...sections];
  }

  // Merge update entries with deduplication and proseRefSyncOnly -> full-synthesis upgrade
  for (const [decisionId, sections] of Object.entries(update)) {
    const existing = merged[decisionId] ?? [];
    const indexByKey = new Map<string, number>();
    const deduped: SectionInvalidationTarget[] = [];

    for (const section of [...existing, ...sections]) {
      const key = `${section.fileId}:${section.headingSlug}`;
      const existingIdx = indexByKey.get(key);
      if (existingIdx === undefined) {
        indexByKey.set(key, deduped.length);
        deduped.push(section);
      } else if (
        deduped[existingIdx]?.proseRefSyncOnly === true &&
        !section.proseRefSyncOnly
      ) {
        deduped[existingIdx] = section;
      }
    }

    merged[decisionId] = deduped;
  }

  return merged;
}

/**
 * Adds decimal string micro-credit amounts via BigInt arithmetic,
 * returning the result as decimal strings for JSON serialization.
 *
 * @param current - The existing budget tracking state with decimal string values.
 * @param update - The incoming budget delta with decimal string values.
 * @returns A new BudgetTrackingState with summed values as decimal strings.
 */
export function reduceBudgetTracking(
  current: BudgetTrackingState,
  update: BudgetTrackingState,
): BudgetTrackingState {
  const reserved = BigInt(current.reservedMicro) + BigInt(update.reservedMicro);
  const spent = BigInt(current.spentMicro) + BigInt(update.spentMicro);

  return {
    reservedMicro: reserved.toString(),
    spentMicro: spent.toString(),
  };
}

/**
 * Monotonically increments the search loop counter by the given delta,
 * clamping at `MAX_SEARCH_LOOPS` (3) to prevent unbounded search cycles.
 *
 * @param current - The existing loop count.
 * @param delta - The increment value (typically 1).
 * @returns The new loop count, capped at MAX_SEARCH_LOOPS.
 */
export function reduceSearchLoopCount(
  current: number,
  delta: number,
): number {
  return Math.min(current + delta, MAX_SEARCH_LOOPS);
}

/**
 * Deterministic immutable upsert-merge for `scored_decisions`, keyed by
 * `decisionId` while preserving insertion order.
 */
export function reduceScoredDecisions(
  current: readonly ScoredDecisionCandidate[],
  update: readonly ScoredDecisionCandidate[],
): ScoredDecisionCandidate[] {
  return upsertByKey(current, update, (candidate) => candidate.decisionId);
}

/**
 * Upserts pending nogood mutations by `nogoodId` while preserving insertion order,
 * treating an empty `update` array (`[]`) as an explicit-clear signal.
 */
export function reducePendingNogoodMutations(
  current: readonly ScopedSemanticNogood[],
  update: readonly ScopedSemanticNogood[],
): ScopedSemanticNogood[] {
  if (update.length === 0) {
    return [];
  }
  return upsertByKey(current, update, (nogood) => nogood.nogoodId);
}

/**
 * Upserts pending `ownBodyHash` refresh requests by `${decisionId}:${fileId}:${headingSlug}`,
 * treating an empty `update` array (`[]`) as an explicit-clear signal.
 */
export function reducePendingHashRefreshes(
  current: readonly PendingHashRefresh[],
  update: readonly PendingHashRefresh[],
): PendingHashRefresh[] {
  if (update.length === 0) {
    return [];
  }
  return upsertByKey(
    current,
    update,
    (refresh) => `${refresh.decisionId}:${refresh.fileId}:${refresh.headingSlug}`,
  );
}

/**
 * Last-write replacement for the active `nogoods` channel.
 */
export function reduceNogoods(
  _current: readonly ScopedSemanticNogood[],
  update: readonly ScopedSemanticNogood[],
): ScopedSemanticNogood[] {
  return [...update];
}

/**
 * Deduplicated set-union for `deferredStaleDecisionIds` with explicit-clear (`[]`).
 */
export function reduceDeferredStaleDecisionIds(
  current: readonly string[],
  update: readonly string[],
): string[] {
  return mergeUniqueIdsWithExplicitClear(current, update);
}

/**
 * Deduplicated set-union for `cutoff_surviving_ids` with explicit-clear (`[]`).
 */
export function reduceCutoffSurvivingIds(
  current: readonly string[],
  update: readonly string[],
): string[] {
  return mergeUniqueIdsWithExplicitClear(current, update);
}

/**
 * Upserts prose-reference sync targets by `${fileId}:${headingSlug}`,
 * treating an empty `update` array (`[]`) as an explicit-clear signal.
 */
export function reduceProseRefSyncTargets(
  current: readonly SectionInvalidationTarget[],
  update: readonly SectionInvalidationTarget[],
): SectionInvalidationTarget[] {
  if (update.length === 0) {
    return [];
  }
  return upsertByKey(
    current,
    update,
    (target) => `${target.fileId}:${target.headingSlug}`,
  );
}

/**
 * Deduplicated set-union for `stale_regeneration_queue` with explicit-clear (`[]`).
 */
export function reduceStaleRegenerationQueue(
  current: readonly string[],
  update: readonly string[],
): string[] {
  return mergeUniqueIdsWithExplicitClear(current, update);
}

/**
 * Deduplicated set-union for `regenerated_decision_ids` with explicit-clear (`[]`).
 */
export function reduceRegeneratedDecisionIds(
  current: readonly string[],
  update: readonly string[],
): string[] {
  return mergeUniqueIdsWithExplicitClear(current, update);
}

/**
 * Clamps `revalidation_wave_depth` within `[0, MAX_REVALIDATION_WAVES]`.
 */
export function reduceRevalidationWaveDepth(
  _current: number,
  update: number,
): number {
  return Math.max(0, Math.min(MAX_REVALIDATION_WAVES, update));
}

/**
 * Last-write replacement for `searchLoopOrigin`.
 */
export function reduceSearchLoopOrigin(
  _current: SearchLoopOrigin,
  update: SearchLoopOrigin,
): SearchLoopOrigin {
  return update;
}

/**
 * Last-write replacement for `bypassRelationalLinkingForStaleChild`.
 */
export function reduceBypassRelationalLinkingForStaleChild(
  _current: boolean,
  update: boolean,
): boolean {
  return update;
}
