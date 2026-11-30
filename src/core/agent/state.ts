/**
 * Native 29-Channel AgentGraphState & State Transition Helpers
 *
 * Defines the canonical 29-channel state contract for the Elixent Native
 * Graph Engine (`ADR-009` & `SRS-01` §2.3), replacing LangGraph's
 * `Annotation.Root` with pure TypeScript interfaces and deterministic reducers.
 *
 * All channel updates are applied synchronously via `applyStateDelta` using the
 * pure reducer functions in `./reducers`.
 */

import type {
  ATMSDecisionNode,
  DirectedDecisionEdge,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import type { ProjectTaxonomyState } from "@/core/agent/taxonomy/predefined-tags";
import type { NeutralDecisionOptionInput } from "@/core/agent/schemas/decision-schemas";
import {
  MAX_REVALIDATION_WAVES,
  MAX_SEARCH_LOOPS,
  reduceMessages,
  reduceSearchReport,
  reduceLocalInspectionState,
  reduceAssumptions,
  reduceMasterLedger,
  reduceProjectTaxonomy,
  reduceInvalidationMap,
  reduceBudgetTracking,
  reduceSearchLoopCount,
  reduceScoredDecisions,
  reducePendingNogoodMutations,
  reducePendingHashRefreshes,
  reduceNogoods,
  reduceDeferredStaleDecisionIds,
  reduceCutoffSurvivingIds,
  reduceProseRefSyncTargets,
  reduceStaleRegenerationQueue,
  reduceRegeneratedDecisionIds,
  reduceRevalidationWaveDepth,
  reduceSearchLoopOrigin,
  reduceBypassRelationalLinkingForStaleChild,
  type AgentConversationMessage,
  type SearchReport,
  type SearchLoopOrigin,
  type SectionInvalidationTarget,
  type PendingHashRefresh,
  type ScoredDecisionCandidate,
  type UserRequest,
  type BudgetTrackingState,
  type UnresolvedDecision,
  type ClarifyingQuestionBatch,
} from "./reducers";

// Re-export reducer types & constants for consumers that import state.ts as the main entry point.
export { MAX_REVALIDATION_WAVES };
export type {
  AgentPermissionMode,
  AgentConversationMessage,
  SearchReport,
  SearchReportEvidence,
  SearchLoopOrigin,
  SectionInvalidationTarget,
  PendingHashRefresh,
  ScoredDecisionCandidate,
  ScoredDecisionCandidateV2Extensions,
  UserRequest,
  BudgetTrackingState,
  UnresolvedDecision,
  ClarifyingQuestionBatch,
} from "./reducers";

// ---------------------------------------------------------------------------
// Intent Classification & File Lifecycle Action Contracts
// ---------------------------------------------------------------------------

/**
 * 9-category input intent taxonomy classified by the Stage 0 Orchestrator.
 */
export type InputIntentCategory =
  | "CHAT_ONLY"
  | "WORKSPACE_READ_SEARCH"
  | "DECISION_LEDGER_QUERY"
  | "FAST_LOCAL_EDIT"
  | "NEW_DOC_DRAFTING"
  | "ARCHITECTURAL_MODIFICATION"
  | "CONFLICTING_OVERRIDE"
  | "FILE_STRUCTURE_MUTATION"
  | "COMPOUND_MULTI_INTENT";

/**
 * Pending workspace file creation or deletion action awaiting execution or HITL approval.
 */
export interface PendingFileLifecycleAction {
  readonly actionId: string;
  readonly type: "CREATE_FILE" | "DELETE_FILE";
  readonly relativePath: string;
  readonly fileId?: string;
  readonly initialContent?: string;
  readonly rationale: string;
  readonly approved?: boolean;
}

/**
 * Concrete assumption item shape used in the graph state `assumptions` channel.
 */
export interface AssumptionItem {
  readonly assumptionId: string;
  readonly statement: string;
  readonly intentType?: "DIRECT_USER_INSTRUCTION" | "INFERRED_COLLATERAL_ASSUMPTION";
  readonly conceptTags: readonly string[];
  readonly affectedSections: ReadonlyArray<{
    readonly fileId: string;
    readonly headingSlug: string;
  }>;
  readonly dependsOn: readonly string[];
  readonly candidateDecisionIds?: readonly string[];
  readonly neutralOptions?: readonly NeutralDecisionOptionInput[];
  readonly constrainedByPrior?: boolean;
  readonly revalidationOrigin?: "ATMS_STALE_RESCORE" | "NEW_ASSUMPTION";
  readonly reopenedFromDecisionId?: string;
}

// ---------------------------------------------------------------------------
// Canonical 29-Channel AgentGraphState
// ---------------------------------------------------------------------------

/**
 * Canonical 29-channel state interface for the Elixent Native Graph Engine.
 *
 * @see SRS-01 §2.3 for channel semantics and reducer contracts.
 */
export interface AgentGraphState {
  /** Conversation message history merged deterministically by `id`. */
  readonly messages: AgentConversationMessage[];

  /** Structured user request input. Last-write replacement semantics. */
  readonly user_request: UserRequest;

  /** Stage 0 classified input intent category. */
  readonly classified_intent: InputIntentCategory | null;

  /** Aggregated search evidence report deduplicated by `(fileId, headingSlug)`. */
  readonly search_report: SearchReport;

  /** Deduplicated set of locally inspected file/heading paths. */
  readonly local_inspection_state: string[];

  /** Active assumptions in the current cycle, upserted by `assumptionId`. */
  readonly assumptions: AssumptionItem[];

  /** Prior ATMS decisions governing the current architectural scope. */
  readonly governing_constraints: ATMSDecisionNode[];

  /** Conformal-scored decision outputs from Stage 3 JEV evaluation. */
  readonly scored_decisions: ScoredDecisionCandidate[];

  /** Justification-Driven ATMS DAG nodes, excluding system-reserved IDs. */
  readonly master_ledger: Record<string, ATMSDecisionNode>;

  /** Directed dependency edges (`fromDecisionId -> toDecisionId`) in the ATMS DAG. */
  readonly ledger_edges: DirectedDecisionEdge[];

  /** Project-scoped concept taxonomy state (null-coalescing last-write). */
  readonly project_taxonomy: ProjectTaxonomyState | null;

  /** Decisions that failed conformal prediction criteria in the current cycle. */
  readonly unresolved_ledger: UnresolvedDecision[];

  /** Section targets affected by ATMS DAG invalidation or override cascades. */
  readonly invalidation_map: Record<string, SectionInvalidationTarget[]>;

  /** Queued file creation or soft-deletion actions. */
  readonly pending_file_actions: PendingFileLifecycleAction[];

  /** Structured question batch for human-in-the-loop interrupts. */
  readonly question_queue: ClarifyingQuestionBatch | null;

  /** User responses collected upon HITL resumption. */
  readonly clarification_answers: Record<string, unknown> | null;

  /** Credit budget tracking using decimal string micro-units. */
  readonly budget_tracking: BudgetTrackingState;

  /** Monotonic search loop counter, bounded by `MAX_SEARCH_LOOPS` (3). */
  readonly search_loop_count: number;

  /** Surviving ATMS decision IDs after revalidation cutoff. */
  readonly cutoff_surviving_ids: string[];

  /** Queue of stale decision IDs awaiting regeneration. */
  readonly stale_regeneration_queue: string[];

  /** Decision IDs regenerated during the current revalidation cycle. */
  readonly regenerated_decision_ids: string[];

  /** Stale decision IDs deferred beyond `MAX_REVALIDATION_WAVES`. */
  readonly deferredStaleDecisionIds: string[];

  /** Current ATMS revalidation wave depth, clamped to `[0, MAX_REVALIDATION_WAVES]`. */
  readonly revalidation_wave_depth: number;

  /** Origin of the active supplementary search loop (`G04_EVIDENCE_GAP` | `G05_VACUUM` | null). */
  readonly searchLoopOrigin: SearchLoopOrigin;

  /** Bypass flag for relational linking when regenerating a stale child decision. */
  readonly bypassRelationalLinkingForStaleChild: boolean;

  /** Section targets requiring prose-reference synchronization without full re-synthesis. */
  readonly prose_ref_sync_targets: SectionInvalidationTarget[];

  /** Active scoped semantic nogoods governing the current cycle. */
  readonly nogoods: ScopedSemanticNogood[];

  /** Pending nogood mutations queued for persistence. */
  readonly pending_nogood_mutations: ScopedSemanticNogood[];

  /** Pending `ownBodyHash` refreshes queued after section re-anchoring. */
  readonly pendingHashRefreshes: PendingHashRefresh[];
}

/**
 * State delta emitted by graph nodes and applied via `applyStateDelta`.
 */
export type AgentGraphStateDelta = Partial<AgentGraphState> & {
  readonly clearInvalidationMap?: boolean;
  readonly replaceMasterLedger?: boolean;
  readonly resetSearchLoopCount?: boolean;
};

// ---------------------------------------------------------------------------
// State Factory & Pure Transition Application
// ---------------------------------------------------------------------------

const DEFAULT_USER_REQUEST: UserRequest = {
  prompt: "",
  workspaceId: "",
  turnId: "",
  targetFileIds: [],
  permissionMode: "safe",
  selectedSystem2ModelId: "google/gemini-3.8-flash",
};

/**
 * Constructs a complete, JSON-serializable 29-channel `AgentGraphState`
 * with deterministic defaults and optional overrides.
 */
export function createInitialAgentGraphState(
  overrides?: Partial<AgentGraphState>,
): AgentGraphState {
  return {
    messages: overrides?.messages ? [...overrides.messages] : [],
    user_request: overrides?.user_request ?? { ...DEFAULT_USER_REQUEST },
    classified_intent: overrides?.classified_intent ?? null,
    search_report: overrides?.search_report ?? {
      evidenceItems: [],
      inspectedPaths: [],
      summary: "",
    },
    local_inspection_state: overrides?.local_inspection_state
      ? [...overrides.local_inspection_state]
      : [],
    assumptions: overrides?.assumptions ? [...overrides.assumptions] : [],
    governing_constraints: overrides?.governing_constraints
      ? [...overrides.governing_constraints]
      : [],
    scored_decisions: overrides?.scored_decisions
      ? [...overrides.scored_decisions]
      : [],
    master_ledger: overrides?.master_ledger ? { ...overrides.master_ledger } : {},
    ledger_edges: overrides?.ledger_edges ? [...overrides.ledger_edges] : [],
    project_taxonomy: overrides?.project_taxonomy ?? null,
    unresolved_ledger: overrides?.unresolved_ledger
      ? [...overrides.unresolved_ledger]
      : [],
    invalidation_map: overrides?.invalidation_map
      ? { ...overrides.invalidation_map }
      : {},
    pending_file_actions: overrides?.pending_file_actions
      ? [...overrides.pending_file_actions]
      : [],
    question_queue: overrides?.question_queue ?? null,
    clarification_answers: overrides?.clarification_answers ?? null,
    budget_tracking: overrides?.budget_tracking ?? {
      reservedMicro: "0",
      spentMicro: "0",
    },
    search_loop_count: overrides?.search_loop_count ?? 0,
    cutoff_surviving_ids: overrides?.cutoff_surviving_ids
      ? [...overrides.cutoff_surviving_ids]
      : [],
    stale_regeneration_queue: overrides?.stale_regeneration_queue
      ? [...overrides.stale_regeneration_queue]
      : [],
    regenerated_decision_ids: overrides?.regenerated_decision_ids
      ? [...overrides.regenerated_decision_ids]
      : [],
    deferredStaleDecisionIds: overrides?.deferredStaleDecisionIds
      ? [...overrides.deferredStaleDecisionIds]
      : [],
    revalidation_wave_depth: overrides?.revalidation_wave_depth ?? 0,
    searchLoopOrigin: overrides?.searchLoopOrigin ?? null,
    bypassRelationalLinkingForStaleChild:
      overrides?.bypassRelationalLinkingForStaleChild ?? false,
    prose_ref_sync_targets: overrides?.prose_ref_sync_targets
      ? [...overrides.prose_ref_sync_targets]
      : [],
    nogoods: overrides?.nogoods ? [...overrides.nogoods] : [],
    pending_nogood_mutations: overrides?.pending_nogood_mutations
      ? [...overrides.pending_nogood_mutations]
      : [],
    pendingHashRefreshes: overrides?.pendingHashRefreshes
      ? [...overrides.pendingHashRefreshes]
      : [],
  };
}

/**
 * Applies a partial node state delta to the current `AgentGraphState` using
 * deterministic, side-effect-free channel reducers.
 */
export function applyStateDelta(
  current: AgentGraphState,
  delta: AgentGraphStateDelta,
): AgentGraphState {
  const nextInvalidationMap =
    delta.clearInvalidationMap === true
      ? delta.invalidation_map
        ? reduceInvalidationMap({}, delta.invalidation_map)
        : {}
      : delta.invalidation_map
        ? reduceInvalidationMap(current.invalidation_map, delta.invalidation_map)
        : current.invalidation_map;

  return {
    messages:
      delta.messages !== undefined
        ? reduceMessages(current.messages, delta.messages)
        : current.messages,
    user_request:
      delta.user_request !== undefined ? delta.user_request : current.user_request,
    classified_intent:
      delta.classified_intent !== undefined
        ? delta.classified_intent
        : current.classified_intent,
    search_report:
      delta.search_report !== undefined
        ? reduceSearchReport(current.search_report, delta.search_report)
        : current.search_report,
    local_inspection_state:
      delta.local_inspection_state !== undefined
        ? reduceLocalInspectionState(
            current.local_inspection_state,
            delta.local_inspection_state,
          )
        : current.local_inspection_state,
    assumptions:
      delta.assumptions !== undefined
        ? reduceAssumptions(current.assumptions, delta.assumptions)
        : current.assumptions,
    governing_constraints:
      delta.governing_constraints !== undefined
        ? delta.governing_constraints
        : current.governing_constraints,
    scored_decisions:
      delta.scored_decisions !== undefined
        ? reduceScoredDecisions(current.scored_decisions, delta.scored_decisions)
        : current.scored_decisions,
    master_ledger:
      delta.replaceMasterLedger === true
        ? reduceMasterLedger({}, delta.master_ledger ?? {})
        : delta.master_ledger !== undefined
          ? reduceMasterLedger(current.master_ledger, delta.master_ledger)
          : current.master_ledger,
    ledger_edges:
      delta.ledger_edges !== undefined ? delta.ledger_edges : current.ledger_edges,
    project_taxonomy:
      delta.project_taxonomy !== undefined
        ? reduceProjectTaxonomy(current.project_taxonomy, delta.project_taxonomy)
        : current.project_taxonomy,
    unresolved_ledger:
      delta.unresolved_ledger !== undefined
        ? delta.unresolved_ledger
        : current.unresolved_ledger,
    invalidation_map: nextInvalidationMap,
    pending_file_actions:
      delta.pending_file_actions !== undefined
        ? delta.pending_file_actions
        : current.pending_file_actions,
    question_queue:
      delta.question_queue !== undefined
        ? delta.question_queue
        : current.question_queue,
    clarification_answers:
      delta.clarification_answers !== undefined
        ? delta.clarification_answers
        : current.clarification_answers,
    budget_tracking:
      delta.budget_tracking !== undefined
        ? reduceBudgetTracking(current.budget_tracking, delta.budget_tracking)
        : current.budget_tracking,
    search_loop_count:
      delta.resetSearchLoopCount === true
        ? Math.max(0, Math.min(MAX_SEARCH_LOOPS, delta.search_loop_count ?? 0))
        : delta.search_loop_count !== undefined
          ? reduceSearchLoopCount(current.search_loop_count, delta.search_loop_count)
          : current.search_loop_count,
    cutoff_surviving_ids:
      delta.cutoff_surviving_ids !== undefined
        ? reduceCutoffSurvivingIds(
            current.cutoff_surviving_ids,
            delta.cutoff_surviving_ids,
          )
        : current.cutoff_surviving_ids,
    stale_regeneration_queue:
      delta.stale_regeneration_queue !== undefined
        ? reduceStaleRegenerationQueue(
            current.stale_regeneration_queue,
            delta.stale_regeneration_queue,
          )
        : current.stale_regeneration_queue,
    regenerated_decision_ids:
      delta.regenerated_decision_ids !== undefined
        ? reduceRegeneratedDecisionIds(
            current.regenerated_decision_ids,
            delta.regenerated_decision_ids,
          )
        : current.regenerated_decision_ids,
    deferredStaleDecisionIds:
      delta.deferredStaleDecisionIds !== undefined
        ? reduceDeferredStaleDecisionIds(
            current.deferredStaleDecisionIds,
            delta.deferredStaleDecisionIds,
          )
        : current.deferredStaleDecisionIds,
    revalidation_wave_depth:
      delta.revalidation_wave_depth !== undefined
        ? reduceRevalidationWaveDepth(
            current.revalidation_wave_depth,
            delta.revalidation_wave_depth,
          )
        : current.revalidation_wave_depth,
    searchLoopOrigin:
      delta.searchLoopOrigin !== undefined
        ? reduceSearchLoopOrigin(current.searchLoopOrigin, delta.searchLoopOrigin)
        : current.searchLoopOrigin,
    bypassRelationalLinkingForStaleChild:
      delta.bypassRelationalLinkingForStaleChild !== undefined
        ? reduceBypassRelationalLinkingForStaleChild(
            current.bypassRelationalLinkingForStaleChild,
            delta.bypassRelationalLinkingForStaleChild,
          )
        : current.bypassRelationalLinkingForStaleChild,
    prose_ref_sync_targets:
      delta.prose_ref_sync_targets !== undefined
        ? reduceProseRefSyncTargets(
            current.prose_ref_sync_targets,
            delta.prose_ref_sync_targets,
          )
        : current.prose_ref_sync_targets,
    nogoods:
      delta.nogoods !== undefined
        ? reduceNogoods(current.nogoods, delta.nogoods)
        : current.nogoods,
    pending_nogood_mutations:
      delta.pending_nogood_mutations !== undefined
        ? reducePendingNogoodMutations(
            current.pending_nogood_mutations,
            delta.pending_nogood_mutations,
          )
        : current.pending_nogood_mutations,
    pendingHashRefreshes:
      delta.pendingHashRefreshes !== undefined
        ? reducePendingHashRefreshes(
            current.pendingHashRefreshes,
            delta.pendingHashRefreshes,
          )
        : current.pendingHashRefreshes,
  };
}
