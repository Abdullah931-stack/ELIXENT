/**
 * Test Suite: Canonical Nodes 6, 7 & 8 — HITL Clarification, Ledger Commit & Workspace Mutator (Wave 3.2)
 *
 * Verifies ADR-009, ADR-010, ADR-012, ADR-014, ADR-016 & SRS-01 §3.1 across real internal seams:
 * - Node 6 (`hitlClarificationNode`): `INTERRUPTED` reasons (`HITL_CLARIFICATION_REQUIRED`,
 *   `ANTI_DOMINO_CONFIRMATION_REQUIRED`, `FILE_DELETION_APPROVAL_REQUIRED`), `BUG-02` conformal
 *   calibration feedback `1 - p_tilde(a_user)`, `USER_EXPLICIT_HITL` provenance stamping,
 *   Anti-Domino `confirm_override` / `preserve_prior` resumptions, and `DELETE_FILE` approval mapping
 * - Node 7 (`ledgerCommitNode`): DAG cycle validation, `normalizeLedgerGraphIntegrity`,
 *   4-source `changeWeight` recomputation on modified + connected nodes, `writeDecisionLedger`,
 *   and encrypted `vault_file_commit_required` emission
 * - Node 8 (`rawWorkspaceMutatorNode`): `BUG-03` purge of `<!-- BEGIN:AGENT_DECISION_ALIGNMENT -->`,
 *   file lifecycle (`CREATE_FILE` / `DELETE_FILE`) gating by `permissionMode`, `mergeSectionThreeWay`,
 *   SSE branching (`safe` -> `ghost_hunk_proposed`, `semi_auto`/`full_auto` -> `file_mutated` or
 *   `vault_file_commit_required`), `FAST_LOCAL_EDIT` heading fallback, and `clearInvalidationMap: true`
 * - End-to-end cross-contract Node 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 -> 8 handoff via real `applyStateDelta`
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { gateGPSVG } from "@/core/agent/graph";
import { intentAndScopeRouterNode } from "@/core/agent/nodes/orchestrator-node";
import { rawSearchDiscoveryNode } from "@/core/agent/nodes/search-nodes";
import {
  rawAssumptionExtractorNode,
  rawConflictAndWeightGateNode,
  type AnalyzedAssumptionItem,
} from "@/core/agent/nodes/assumption-and-linker-nodes";
import { rawJevConformalScorerNode } from "@/core/agent/nodes/jev-scoring-nodes";
import { hitlClarificationNode } from "@/core/agent/nodes/hitl-nodes";
import {
  ledgerCommitNode,
  postSettlementViabilityGateNode,
  rawPostSettlementViabilityGateNode,
} from "@/core/agent/nodes/resolution-and-ledger-nodes";
import { rawWorkspaceMutatorNode } from "@/core/agent/nodes/document-writer-node";
import {
  applyStateDelta,
  createInitialAgentGraphState,
  type AgentPermissionMode,
  type PendingFileLifecycleAction,
  type ScoredDecisionCandidate,
} from "@/core/agent/state";
import type {
  AgentRuntimeContext,
  AgentStreamEvent,
} from "@/core/agent/engine/runner";
import type { DecisionGraphNode } from "@/core/agent/atms/dag";
import { calibrationStore } from "@/lib/jev/calibration-store";
import {
  DEFAULT_ARABIC_PRIMARY_MODEL,
  type SystemOneSharedContextRequest,
  type SystemOneSharedContextResult,
} from "@/lib/jev/client";
import { MeteringServiceUnavailableError } from "@/lib/metering/lua-scripts";
import {
  DecisionLedgerConflictError,
  type DecisionLedgerDocument as ProviderDecisionLedgerDocument,
  type HeadingNode,
  type IWorkspaceProvider,
  type SectionMergeOutcome,
  type SectionReadResult,
  type WorkspaceTreeEntry,
} from "@/core/workspace/provider";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
} from "@/lib/vault/ephemeral-memory-map";

const mockExecuteStreamingGeneration = vi.hoisted(() => vi.fn());
const mockExecuteStructuredGeneration = vi.hoisted(() => vi.fn());
const mockExecuteToolAgentGeneration = vi.hoisted(() => vi.fn());
const mockGetApiKeys = vi.hoisted(() => vi.fn<() => string[]>());
const mockEvaluateSharedContextPredicates = vi.hoisted(() =>
  vi.fn<
    (
      request: SystemOneSharedContextRequest,
      options?: { readonly abortSignal?: AbortSignal },
    ) => Promise<SystemOneSharedContextResult>
  >(),
);

vi.mock("@/lib/ai/client", () => ({
  executeStreamingGeneration: mockExecuteStreamingGeneration,
  executeStructuredGeneration: mockExecuteStructuredGeneration,
  executeToolAgentGeneration: mockExecuteToolAgentGeneration,
}));

vi.mock("@/lib/ai/key-rotation", () => ({
  getApiKeys: mockGetApiKeys,
}));

vi.mock("@/lib/jev/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jev/client")>();
  return {
    ...actual,
    createSystemOneProvider: vi.fn((config) => {
      const realProvider = actual.createSystemOneProvider(config);
      return {
        ...realProvider,
        resolveEffectiveLocale:
          realProvider.resolveEffectiveLocale.bind(realProvider),
        getActiveMaxQuestionsPerRequest:
          realProvider.getActiveMaxQuestionsPerRequest.bind(realProvider),
        setEmpiricalEceDegraded:
          realProvider.setEmpiricalEceDegraded.bind(realProvider),
        evaluateDecisionsPass1:
          realProvider.evaluateDecisionsPass1.bind(realProvider),
        evaluateComparativePass2:
          realProvider.evaluateComparativePass2.bind(realProvider),
        evaluateSharedContextPredicates: (
          request: SystemOneSharedContextRequest,
          options?: { readonly abortSignal?: AbortSignal },
        ) => {
          if (mockEvaluateSharedContextPredicates.getMockImplementation()) {
            return mockEvaluateSharedContextPredicates(request, options);
          }
          return realProvider.evaluateSharedContextPredicates(request, options);
        },
      };
    }),
  };
});

function createDecisionNode(
  decisionId: string,
  overrides: Partial<DecisionGraphNode> = {},
): DecisionGraphNode {
  return {
    decisionId,
    topicSlug: `topic_${decisionId}`,
    questionPrompt: `Question for ${decisionId}`,
    conceptTags: ["system_architecture"],
    selectedOptionKey: "opt_a",
    selectionRationale: `Rationale for ${decisionId}`,
    runnerUpOptionKey: "opt_b",
    evaluatedAlternatives: [
      {
        optionKey: "opt_a",
        neutralSummary: "Primary option",
        rationaleAndPremises: "Selected rationale",
      },
    ],
    status: "APPROVED_DIRECT",
    lifecycleStatus: "IN",
    impactTier: "CORE_ARCHITECTURAL",
    isLoadBearing: true,
    provenance: "USER_EXPLICIT_HITL",
    couplingLevel: 1.8,
    rollbackCost: 1.7,
    dependsOn: [],
    dependedBy: [],
    affectedSections: [{ fileId: "doc-arch", headingSlug: "architecture" }],
    ...overrides,
  };
}

function createMockWorkspaceProvider(
  overrides: Partial<IWorkspaceProvider> = {},
): IWorkspaceProvider {
  const defaultTree: WorkspaceTreeEntry[] = [
    {
      fileId: "doc-arch",
      parentFolderId: null,
      title: "Architecture",
      relativePath: "docs/architecture.md",
      isFolder: false,
      isEncrypted: false,
      isAiExcluded: false,
      artifactRole: "document",
      etag: "etag-arch",
      version: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
    },
    {
      fileId: "ledger-file",
      parentFolderId: null,
      title: "decisions.ledger.json",
      relativePath: "decisions.ledger.json",
      isFolder: false,
      isEncrypted: false,
      isAiExcluded: false,
      artifactRole: "decision_ledger",
      etag: "etag-ledger",
      version: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
    },
  ];

  return {
    workspaceId: "ws-n678",
    userId: "user-n678",
    listWorkspaceTree: vi.fn(async () => defaultTree),
    listHeadingsTree: vi.fn(
      async (): Promise<Record<string, HeadingNode[]>> => ({
        "doc-arch": [
          {
            headingSlug: "architecture",
            title: "Architecture",
            level: 2,
            breadcrumb: "Architecture",
            startLine: 1,
            endLine: 8,
            startOffset: 0,
            endOffset: 80,
            contentHash: "c".repeat(64),
            ownBodyHash: "d".repeat(32),
          },
        ],
      }),
    ),
    readSectionByHeading: vi.fn(
      async (fileId: string, headingSlug: string): Promise<SectionReadResult> => ({
        fileId,
        headingSlug,
        breadcrumb: `${fileId} > ${headingSlug}`,
        contentOrVaultRef: `## ${headingSlug}\nOriginal section body.`,
        isVaultRef: false,
        sectionHash: "hash-sec",
        ownBodyHash: "e".repeat(32),
        fileEtag: "etag-arch",
        fileVersion: 1,
      }),
    ),
    searchLexicalWithASTBreadcrumb: vi.fn(async () => []),
    mergeSectionThreeWay: vi.fn(
      async (params): Promise<SectionMergeOutcome> => ({
        status: "clean",
        mergedDocumentContent: params.agentProposedSectionContent,
        hunkRange: {
          from: 0,
          to: params.agentProposedSectionContent.length,
          replacementText: params.agentProposedSectionContent,
        },
        diagnostics: [],
      }),
    ),
    createWorkspaceFile: vi.fn(async ({ relativePath }) => ({
      fileId: "file-created-1",
      parentFolderId: null,
      title: relativePath,
      relativePath,
      isFolder: false,
      isEncrypted: false,
      isAiExcluded: false,
      artifactRole: "document" as const,
      etag: "etag-new",
      version: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
    })),
    deleteWorkspaceFile: vi.fn(async ({ fileId }) => ({
      fileId,
      deletedAt: "2026-11-20T00:00:00.000Z",
    })),
    readDecisionLedger: vi.fn(
      async () => ({
        document: {
          schemaVersion: "2.0.0",
          workspaceId: "ws-n678",
          updatedAt: "2026-11-20T00:00:00.000Z",
          decisions: {},
          nodes: {},
          edges: [],
          taxonomy: null,
        } satisfies ProviderDecisionLedgerDocument,
        version: 1,
        etag: "etag-ledger-1",
      }),
    ),
    writeDecisionLedger: vi.fn(async () => ({ etag: "etag-w", version: 2 })),
    ...overrides,
  };
}

function createRuntimeContext(
  workspaceProvider: IWorkspaceProvider,
  overrides: Partial<AgentRuntimeContext> = {},
): { ctx: AgentRuntimeContext; events: AgentStreamEvent[] } {
  const events: AgentStreamEvent[] = [];
  const ctx: AgentRuntimeContext = {
    userId: "user-n678",
    workspaceId: "ws-n678",
    threadId: "thread-n678",
    turnId: "turn-n678",
    permissionMode: "safe",
    selectedSystem2ModelId: "google/gemini-3.8-flash",
    workspaceProvider,
    ephemeralVaultPayloads: new Map(),
    liveDocumentSnapshots: new Map(),
    emitSseEvent: (e) => events.push(e),
    abortSignal: new AbortController().signal,
    ...overrides,
  };
  return { ctx, events };
}

describe("Node 6: hitl_clarification_node (hitl-nodes.ts — BUG-02, Anti-Domino & File Deletion)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calibrationStore.resetWindow();
  });

  it.each<{
    name: string;
    permissionMode: AgentPermissionMode;
    stateOverrides: Parameters<typeof createInitialAgentGraphState>[0];
    expectedReason:
      | "HITL_CLARIFICATION_REQUIRED"
      | "ANTI_DOMINO_CONFIRMATION_REQUIRED"
      | "FILE_DELETION_APPROVAL_REQUIRED";
    expectedQuestionIds: string[];
  }>([
    {
      name: "unresolved_ledger triggers HITL_CLARIFICATION_REQUIRED",
      permissionMode: "safe",
      stateOverrides: {
        unresolved_ledger: [
          {
            decisionId: "dec_u1",
            topicSlug: "queue_backend",
            questionPrompt: "Select queue backend?",
            conceptTags: ["system_architecture"],
            reason: "MULTI_OPTION_CORE_PREDICTION_SET",
          },
        ],
      },
      expectedReason: "HITL_CLARIFICATION_REQUIRED",
      expectedQuestionIds: ["dec_u1"],
    },
    {
      name: "pre-populated Anti-Domino question_queue triggers ANTI_DOMINO_CONFIRMATION_REQUIRED",
      permissionMode: "safe",
      stateOverrides: {
        question_queue: {
          questions: [
            {
              questionId: "antidomino_dec_root",
              topicSlug: "auth_strategy",
              questionPrompt: "Confirm override?",
              options: [
                { optionKey: "preserve_prior", neutralSummary: "Keep prior" },
                { optionKey: "confirm_override", neutralSummary: "Override" },
              ],
            },
          ],
        },
      },
      expectedReason: "ANTI_DOMINO_CONFIRMATION_REQUIRED",
      expectedQuestionIds: ["antidomino_dec_root"],
    },
    {
      name: "unapproved DELETE_FILE in semi_auto mode triggers FILE_DELETION_APPROVAL_REQUIRED",
      permissionMode: "semi_auto",
      stateOverrides: {
        pending_file_actions: [
          {
            actionId: "del-1",
            type: "DELETE_FILE",
            relativePath: "docs/obsolete.md",
            fileId: "file-obs",
            rationale: "Superseded design",
          },
        ],
      },
      expectedReason: "FILE_DELETION_APPROVAL_REQUIRED",
      expectedQuestionIds: ["del-1"],
    },
  ])(
    "interrupts on entry when $name",
    async ({ permissionMode, stateOverrides, expectedReason, expectedQuestionIds }) => {
      const provider = createMockWorkspaceProvider();
      const { ctx } = createRuntimeContext(provider, { permissionMode });
      const state = createInitialAgentGraphState(stateOverrides);

      const res = await hitlClarificationNode(state, ctx);
      expect(res.status).toBe("INTERRUPTED");
      if (res.status === "INTERRUPTED") {
        expect(res.interruptReason).toBe(expectedReason);
        const qIds =
          res.stateDelta.question_queue?.questions.map((q) => q.questionId) ?? [];
        expect(qIds).toEqual(expectedQuestionIds);
      }
    },
  );

  it("resumes with user answers: stamps USER_EXPLICIT_HITL, records purified COUT_COVERAGE_MISS / CLEAN_IN_COUT_HITL drift telemetry excluding DELETE_FILE & empty C_out (BUG-02 / SRS-06 §4.2), and updates DELETE_FILE approvals", async () => {
    const driftSpy = vi.spyOn(calibrationStore, "recordDriftObservation");
    const auxSpy = vi.spyOn(calibrationStore, "recordAuxiliaryTelemetry");

    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    const state = createInitialAgentGraphState({
      question_queue: {
        questions: [
          {
            questionId: "dec_u1",
            topicSlug: "queue_backend",
            questionPrompt: "Select queue backend?",
            options: [
              { optionKey: "upstash_qstash", neutralSummary: "Upstash QStash" },
              { optionKey: "pg_boss", neutralSummary: "PostgreSQL pg-boss" },
              { optionKey: "bullmq", neutralSummary: "BullMQ" },
            ],
            primaryOptionKeys: ["upstash_qstash", "bullmq"],
            collapsedOptionKeys: ["pg_boss"],
          },
        ],
      },
      scored_decisions: [
        {
          decisionId: "dec_u1",
          topicSlug: "queue_backend",
          questionPrompt: "Select queue backend?",
          status: "UNRESOLVED",
          selectionRationale: "Ambiguous core set",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          predictionSetOut: ["upstash_qstash", "bullmq"],
          evaluatedAlternatives: [
            {
              optionKey: "upstash_qstash",
              neutralSummary: "Upstash QStash",
              rationaleAndPremises: "HTTP serverless queue",
              normalizedProbability: 0.65,
            },
            {
              optionKey: "pg_boss",
              neutralSummary: "PostgreSQL pg-boss",
              rationaleAndPremises: "Shared DB queue",
              normalizedProbability: 0.35,
            },
          ],
        },
        {
          decisionId: "dec_empty_cout",
          topicSlug: "retry_backoff",
          questionPrompt: "Select backoff?",
          status: "UNRESOLVED",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          predictionSetOut: [],
        },
      ],
      unresolved_ledger: [
        {
          decisionId: "dec_u1",
          topicSlug: "queue_backend",
          questionPrompt: "Select queue backend?",
          conceptTags: ["system_architecture"],
          reason: "MULTI_OPTION_CORE_PREDICTION_SET",
        },
        {
          decisionId: "dec_empty_cout",
          topicSlug: "retry_backoff",
          questionPrompt: "Select backoff?",
          conceptTags: ["reliability"],
          reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE",
        },
      ],
      pending_file_actions: [
        {
          actionId: "del-approve",
          type: "DELETE_FILE",
          relativePath: "docs/old.md",
          fileId: "f-old",
          rationale: "Deprecated",
        },
        {
          actionId: "del-reject",
          type: "DELETE_FILE",
          relativePath: "docs/keep.md",
          fileId: "f-keep",
          rationale: "Requested removal",
        },
      ],
      clarification_answers: {
        answers: [
          {
            questionId: "dec_u1",
            selectedOptionKey: "pg_boss",
            customNotes: "Avoid extra infrastructure dependency",
          },
          {
            questionId: "dec_empty_cout",
            selectedOptionKey: "exponential_jitter",
          },
          { questionId: "del-approve", selectedOptionKey: "approve_delete" },
          { questionId: "del-reject", selectedOptionKey: "reject_delete" },
        ],
      },
    });

    const res = await hitlClarificationNode(state, ctx);
    expect(res.status).toBe("COMPLETED");

    // BUG-02 / SRS-06 §4.2: Expanded "Show all options" pick outside C_out records COUT_COVERAGE_MISS;
    // empty predictionSetOut: [] records CLEAN_IN_COUT_HITL (never false-positive COUT_COVERAGE_MISS);
    // DELETE_FILE actions are strictly excluded from drift observation.
    expect(driftSpy).toHaveBeenCalledTimes(2);
    expect(driftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        userId: ctx.userId,
        decisionId: "dec_u1",
        eventKind: "COUT_COVERAGE_MISS",
        isError: true,
      }),
    );
    expect(driftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        userId: ctx.userId,
        decisionId: "dec_empty_cout",
        eventKind: "CLEAN_IN_COUT_HITL",
        isError: false,
      }),
    );
    expect(auxSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        kind: "HITL_RESOLUTION",
        isOutsideCout: true,
      }),
    );

    const nextState = applyStateDelta(state, res.stateDelta);
    expect(nextState.unresolved_ledger).toEqual([]);
    expect(nextState.question_queue).toBeNull();
    expect(nextState.clarification_answers).toBeNull();

    const resolvedDecision = nextState.scored_decisions[0];
    expect(resolvedDecision.status).toBe("APPROVED_DIRECT");
    expect(resolvedDecision.provenance).toBe("USER_EXPLICIT_HITL");
    expect(resolvedDecision.selectedOptionKey).toBe("pg_boss");
    expect(String(resolvedDecision.selectionRationale)).toContain(
      "Avoid extra infrastructure dependency",
    );

    expect(nextState.pending_file_actions).toEqual([
      expect.objectContaining({ actionId: "del-approve", approved: true }),
      expect.objectContaining({ actionId: "del-reject", approved: false }),
    ]);
  });

  it("merges multi-source question_queue up to 12 with non-destructive pruning metadata, resolves antidomino via conflictingAssumptionIds, filters REQUIREMENT_PIVOT vs MODEL_ASSESSMENT_ERROR, increments confirmationCount, and stages redacted nogood resolutions", async () => {
    const driftSpy = vi.spyOn(calibrationStore, "recordDriftObservation");
    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider, { permissionMode: "semi_auto" });

    // 1. Multi-source buildQuestionQueue merge without early return + non-destructive pruning metadata
    const mergeState = createInitialAgentGraphState({
      question_queue: {
        questions: [
          {
            questionId: "antidomino_dec_root",
            topicSlug: "db_engine",
            questionPrompt: "Override root?",
            options: [
              { optionKey: "preserve_prior", neutralSummary: "Keep prior" },
              { optionKey: "confirm_override", neutralSummary: "Override" },
            ],
            conflictingAssumptionIds: ["asmp_conflict_1"],
          },
        ],
      },
      scored_decisions: [
        {
          decisionId: "dec_pruned_2",
          topicSlug: "cache",
          questionPrompt: "Pick cache?",
          status: "UNRESOLVED",
          predictionSetOut: ["redis", "memcached"],
          evaluatedAlternatives: [
            { optionKey: "redis", neutralSummary: "Redis", rationaleAndPremises: "" },
            { optionKey: "memcached", neutralSummary: "Memcached", rationaleAndPremises: "" },
            { optionKey: "sqlite_cache", neutralSummary: "SQLite", rationaleAndPremises: "" },
          ],
        },
        {
          decisionId: "dec_badge_1",
          topicSlug: "log_fmt",
          questionPrompt: "Pick log format?",
          status: "UNRESOLVED",
          predictionSetOut: ["json"],
          evaluatedAlternatives: [
            { optionKey: "json", neutralSummary: "JSON", rationaleAndPremises: "" },
            { optionKey: "logfmt", neutralSummary: "Logfmt", rationaleAndPremises: "" },
            { optionKey: "plain", neutralSummary: "Plain", rationaleAndPremises: "" },
          ],
        },
      ],
      unresolved_ledger: [
        { decisionId: "dec_pruned_2", topicSlug: "cache", questionPrompt: "Pick cache?", conceptTags: [], reason: "AMBIGUOUS" },
        { decisionId: "dec_badge_1", topicSlug: "log_fmt", questionPrompt: "Pick log format?", conceptTags: [], reason: "AMBIGUOUS" },
      ],
      pending_file_actions: [
        {
          actionId: "del_extra",
          type: "DELETE_FILE",
          relativePath: "docs/old.md",
          fileId: "f-old",
          rationale: "Cleanup",
        },
      ],
    });

    const mergeInterrupt = await hitlClarificationNode(mergeState, ctx);
    expect(mergeInterrupt.status).toBe("INTERRUPTED");
    const mergedQs = mergeInterrupt.stateDelta.question_queue?.questions ?? [];
    expect(mergedQs.map((q) => q.questionId)).toEqual([
      "antidomino_dec_root",
      "dec_pruned_2",
      "dec_badge_1",
      "del_extra",
    ]);
    const prunedQ = mergedQs.find((q) => q.questionId === "dec_pruned_2");
    expect(prunedQ?.options).toHaveLength(3);
    expect(prunedQ?.primaryOptionKeys).toEqual(["redis", "memcached"]);
    expect(prunedQ?.collapsedOptionKeys).toEqual(["sqlite_cache"]);
    const badgeQ = mergedQs.find((q) => q.questionId === "dec_badge_1");
    expect(badgeQ?.primaryOptionKeys).toBeUndefined();
    expect(badgeQ?.candidateBadgeOptionKeys).toEqual(["json"]);

    // 2. Resumption via conflictingAssumptionIds (when candidateDecisionIds omits priorId):
    //    - preserve_prior increments confirmationCount on priorNode
    //    - confirm_override with REQUIREMENT_PIVOT records 0 drift, while MODEL_ASSESSMENT_ERROR records drift
    //    - stages RESOLVED_BY_BRIDGE / OVERRIDDEN_BY_HITL into nogoods + pending_nogood_mutations with redaction
    await runWithEphemeralVaultScope(async () => {
      storeEphemeralVaultSection("doc-s", "sec", "VaultSecretNogoodPhrase");

      const priorKeep = createDecisionNode("dec_keep", { confirmationCount: 2 });
      const priorPivot = createDecisionNode("dec_pivot");
      const priorModelErr = createDecisionNode("dec_model_err", {
        evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
      });

      const resumeState = createInitialAgentGraphState({
        master_ledger: {
          dec_keep: priorKeep,
          dec_pivot: priorPivot,
          dec_model_err: priorModelErr,
        },
        question_queue: {
          questions: [
            {
              questionId: "antidomino_dec_keep",
              topicSlug: "keep",
              questionPrompt: "Keep?",
              options: [
                { optionKey: "preserve_prior", neutralSummary: "Keep" },
                { optionKey: "confirm_override", neutralSummary: "Override" },
              ],
              conflictingAssumptionIds: ["asmp_keep_target"],
              isOverridePrompt: true,
            },
            {
              questionId: "antidomino_dec_pivot",
              topicSlug: "pivot",
              questionPrompt: "Pivot?",
              options: [
                { optionKey: "preserve_prior", neutralSummary: "Keep" },
                { optionKey: "confirm_override", neutralSummary: "Override" },
              ],
              conflictingAssumptionIds: ["asmp_pivot_target"],
              isOverridePrompt: true,
            },
            {
              questionId: "antidomino_dec_model_err",
              topicSlug: "err",
              questionPrompt: "Err?",
              options: [
                { optionKey: "preserve_prior", neutralSummary: "Keep" },
                { optionKey: "confirm_override", neutralSummary: "Override" },
              ],
              conflictingAssumptionIds: ["asmp_err_target"],
              isOverridePrompt: true,
            },
          ],
        },
        assumptions: [
          { assumptionId: "asmp_keep_target", statement: "S1", intentType: "DIRECT_USER_INSTRUCTION", conceptTags: [], affectedSections: [], dependsOn: [] },
          { assumptionId: "asmp_pivot_target", statement: "S2", intentType: "DIRECT_USER_INSTRUCTION", conceptTags: [], affectedSections: [], dependsOn: [] },
          { assumptionId: "asmp_err_target", statement: "S3", intentType: "DIRECT_USER_INSTRUCTION", conceptTags: [], affectedSections: [], dependsOn: [] },
        ],
        scored_decisions: [
          {
            decisionId: "dec_bridged",
            topicSlug: "bridge_topic",
            questionPrompt: "Resolve conflict?",
            status: "UNRESOLVED",
            vetoedByNogoodId: "ng_bridge",
          } as ScoredDecisionCandidate & { vetoedByNogoodId?: string },
        ],
        nogoods: [
          {
            nogoodId: "ng_bridge",
            conflictingAssignments: [
              { decisionId: "dec_bridged", optionKey: "direct_write" },
              { decisionId: "dec_keep", optionKey: "opt_a" },
            ],
            conflictPrinciple: "Conflict with VaultSecretNogoodPhrase",
            conceptTags: ["system_architecture"],
            status: "ACTIVE",
            source: "VERIFIED_RELATIONAL_CONFLICT",
            confidence: 0.94,
            rationale: "Contains VaultSecretNogoodPhrase",
            createdAt: "2026-11-20T00:00:00.000Z",
          },
          {
            nogoodId: "ng_pivot_override",
            conflictingAssignments: [
              { decisionId: "dec_pivot", optionKey: "opt_a" },
              { decisionId: "dec_keep", optionKey: "opt_a" },
            ],
            conflictPrinciple: "Pivot conflict",
            conceptTags: ["system_architecture"],
            status: "ACTIVE",
            source: "VERIFIED_RELATIONAL_CONFLICT",
            confidence: 0.93,
            rationale: "Pivot rationale",
            createdAt: "2026-11-20T00:00:00.000Z",
          },
        ],
        clarification_answers: {
          answers: [
            { questionId: "antidomino_dec_keep", selectedOptionKey: "preserve_prior" },
            { questionId: "antidomino_dec_pivot", selectedOptionKey: "confirm_override", overrideReason: "REQUIREMENT_PIVOT" },
            { questionId: "antidomino_dec_model_err", selectedOptionKey: "confirm_override", overrideReason: "MODEL_ASSESSMENT_ERROR" },
            { questionId: "dec_bridged", selectedOptionKey: "cqrs_bridge_adapter", customNotes: "Bridge via CQRS adapter" },
          ],
        },
      });

      const resumeRes = await hitlClarificationNode(resumeState, ctx);
      const next = applyStateDelta(resumeState, resumeRes.stateDelta);

      // preserve_prior incremented confirmationCount (2 -> 3) and constrained matching assumption
      expect(next.master_ledger.dec_keep?.confirmationCount).toBe(3);
      expect(
        (next.assumptions.find((a) => a.assumptionId === "asmp_keep_target") as AnalyzedAssumptionItem)?.constrainedByPrior,
      ).toBe(true);
      // confirm_override stamped reopenedFromDecisionId via conflictingAssumptionIds
      expect(
        next.assumptions.find((a) => a.assumptionId === "asmp_pivot_target")?.reopenedFromDecisionId,
      ).toBe("dec_pivot");
      expect(
        next.assumptions.find((a) => a.assumptionId === "asmp_err_target")?.reopenedFromDecisionId,
      ).toBe("dec_model_err");

      // REQUIREMENT_PIVOT excluded from drift; MODEL_ASSESSMENT_ERROR recorded
      expect(driftSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          decisionId: "dec_model_err",
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
        }),
      );
      expect(driftSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ decisionId: "dec_pivot" }),
      );

      // Redacted nogood status transitions staged in both state.nogoods and pending_nogood_mutations
      const bridgedNg = next.pending_nogood_mutations.find((n) => n.nogoodId === "ng_bridge");
      expect(bridgedNg?.status).toBe("RESOLVED_BY_BRIDGE");
      expect(bridgedNg?.resolvedByDecisionId).toBe("dec_bridged");
      expect(bridgedNg?.conflictPrinciple).not.toContain("VaultSecretNogoodPhrase");
      const overriddenNg = next.pending_nogood_mutations.find((n) => n.nogoodId === "ng_pivot_override");
      expect(overriddenNg?.status).toBe("OVERRIDDEN_BY_HITL");
    });
  });

  it("handles Anti-Domino preserve_prior resumption by adding priorNode to governing_constraints and flagging matching assumptions constrainedByPrior", async () => {
    const priorNode = createDecisionNode("dec_root");
    const matchingAssumption: AnalyzedAssumptionItem = {
      assumptionId: "asmp_override",
      statement: "Override root decision",
      intentType: "DIRECT_USER_INSTRUCTION",
      conceptTags: ["system_architecture"],
      affectedSections: [],
      dependsOn: [],
      candidateDecisionIds: ["dec_root"],
    };

    const state = createInitialAgentGraphState({
      master_ledger: { dec_root: priorNode },
      assumptions: [matchingAssumption],
      clarification_answers: {
        answers: [
          {
            questionId: "antidomino_dec_root",
            selectedOptionKey: "preserve_prior",
          },
        ],
      },
    });

    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    const res = await hitlClarificationNode(state, ctx);
    const nextState = applyStateDelta(state, res.stateDelta);

    expect(nextState.governing_constraints.map((n) => n.decisionId)).toEqual([
      "dec_root",
    ]);
    const updatedAsmp = nextState.assumptions[0] as AnalyzedAssumptionItem;
    expect(updatedAsmp.constrainedByPrior).toBe(true);
    expect(nextState.master_ledger.dec_root).toBeDefined();
  });

  it("handles Anti-Domino confirm_override resumption by cascading invalidations and evicting overridden node + dependents through applyStateDelta", async () => {
    const priorRoot = createDecisionNode("dec_root", {
      dependedBy: ["dec_child"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "root" }],
    });
    const dependentChild = createDecisionNode("dec_child", {
      dependsOn: ["dec_root"],
      affectedSections: [{ fileId: "doc-child", headingSlug: "child" }],
    });

    const state = createInitialAgentGraphState({
      master_ledger: {
        dec_root: priorRoot,
        dec_child: dependentChild,
      },
      clarification_answers: {
        answers: [
          {
            questionId: "antidomino_dec_root",
            selectedOptionKey: "confirm_override",
          },
        ],
      },
    });

    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    const res = await hitlClarificationNode(state, ctx);
    expect(res.status).toBe("COMPLETED");
    // Invalidation map captures both root and cascaded child sections
    expect(res.stateDelta.invalidation_map).toEqual({
      dec_root: [{ fileId: "doc-arch", headingSlug: "root" }],
      dec_child: [{ fileId: "doc-child", headingSlug: "child" }],
    });
    // Node 6's delta marked both nodes STALE via non-destructive Mark-Stale resolveATMSCascadeBFS
    expect(res.stateDelta.master_ledger?.dec_root?.lifecycleStatus).toBe("STALE");
    expect(res.stateDelta.master_ledger?.dec_child?.lifecycleStatus).toBe("STALE");

    // Cross-contract invariant: applying Node 6's stateDelta via real applyStateDelta
    // MUST preserve the STALE transition cleanly without reverting to IN!
    const nextState = applyStateDelta(state, res.stateDelta);
    expect(nextState.master_ledger.dec_root?.lifecycleStatus).toBe("STALE");
    expect(nextState.master_ledger.dec_child?.lifecycleStatus).toBe("STALE");
  });

  it("frames neutral System 2 options (both evaluatedAlternatives and default fallback) and synthesizes post-adjudication selectionRationale", async () => {
    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    // 1. Neutral framing on interrupt: dec_eval keeps neutralSummary/rationaleAndPremises without probabilities;
    //    dec_default falls back to 3 neutral default options when < 2 alternatives exist.
    const interruptState = createInitialAgentGraphState({
      scored_decisions: [
        {
          decisionId: "dec_eval",
          topicSlug: "cache_tier",
          questionPrompt: "Choose cache tier?",
          status: "UNRESOLVED",
          evaluatedAlternatives: [
            {
              optionKey: "redis",
              neutralSummary: "Managed Redis",
              rationaleAndPremises: "Low-latency shared cache.",
              normalizedProbability: 0.55,
            },
            {
              optionKey: "in_memory",
              neutralSummary: "In-memory LRU",
              rationaleAndPremises: "Zero external dependencies.",
              normalizedProbability: 0.45,
            },
          ],
        },
        {
          decisionId: "dec_default",
          topicSlug: "retry_policy",
          questionPrompt: "Choose retry policy?",
          status: "UNRESOLVED",
        },
      ],
      unresolved_ledger: [
        {
          decisionId: "dec_eval",
          topicSlug: "cache_tier",
          questionPrompt: "Choose cache tier?",
          conceptTags: ["performance"],
          reason: "MULTI_OPTION_CORE_PREDICTION_SET",
        },
        {
          decisionId: "dec_default",
          topicSlug: "retry_policy",
          questionPrompt: "Choose retry policy?",
          conceptTags: ["reliability"],
          reason: "EMPTY_CORE_PREDICTION_SET",
        },
      ],
    });

    const interruptRes = await hitlClarificationNode(interruptState, ctx);
    expect(interruptRes.status).toBe("INTERRUPTED");
    if (interruptRes.status === "INTERRUPTED") {
      const questions = interruptRes.stateDelta.question_queue?.questions ?? [];
      expect(questions).toHaveLength(2);
      expect(questions[0].options).toEqual([
        {
          optionKey: "redis",
          neutralSummary: "Managed Redis",
          rationaleAndPremises: "Low-latency shared cache.",
        },
        {
          optionKey: "in_memory",
          neutralSummary: "In-memory LRU",
          rationaleAndPremises: "Zero external dependencies.",
        },
      ]);
      expect(questions[1].options.map((o) => o.optionKey)).toEqual([
        "approve_conservative",
        "adopt_direct_solution",
        "defer_implementation",
      ]);
      for (const opt of questions[1].options) {
        expect(opt.neutralSummary.length).toBeGreaterThan(10);
        expect(opt.rationaleAndPremises?.length).toBeGreaterThan(10);
      }
    }

    // 2. Post-adjudication rationale synthesis across all 3 branches
    const resumeState = createInitialAgentGraphState({
      scored_decisions: [
        {
          decisionId: "dec_base_plus_note",
          topicSlug: "t1",
          questionPrompt: "Q1?",
          status: "UNRESOLVED",
          selectionRationale: "Base System 2 premise",
        },
        {
          decisionId: "dec_note_only",
          topicSlug: "t2",
          questionPrompt: "Q2?",
          status: "UNRESOLVED",
          selectionRationale: "",
        },
        {
          decisionId: "dec_empty_both",
          topicSlug: "t3",
          questionPrompt: "Q3?",
          status: "UNRESOLVED",
        },
      ],
      unresolved_ledger: [
        { decisionId: "dec_base_plus_note", topicSlug: "t1", questionPrompt: "Q1?", conceptTags: [], reason: "AMBIGUOUS" },
        { decisionId: "dec_note_only", topicSlug: "t2", questionPrompt: "Q2?", conceptTags: [], reason: "AMBIGUOUS" },
        { decisionId: "dec_empty_both", topicSlug: "t3", questionPrompt: "Q3?", conceptTags: [], reason: "AMBIGUOUS" },
      ],
      clarification_answers: {
        answers: [
          { questionId: "dec_base_plus_note", selectedOptionKey: "opt_1", customNotes: "Team preference" },
          { questionId: "dec_note_only", selectedOptionKey: "opt_2", customNotes: "Compliance mandate" },
          { questionId: "dec_empty_both", selectedOptionKey: "opt_3" },
        ],
      },
    });

    const resumeRes = await hitlClarificationNode(resumeState, ctx);
    expect(resumeRes.status).toBe("COMPLETED");
    const resolved = resumeRes.stateDelta.scored_decisions ?? [];
    expect(resolved.find((d) => d.decisionId === "dec_base_plus_note")?.selectionRationale).toBe(
      "Base System 2 premise (User note: Team preference)",
    );
    expect(resolved.find((d) => d.decisionId === "dec_note_only")?.selectionRationale).toBe(
      "Compliance mandate",
    );
    expect(resolved.find((d) => d.decisionId === "dec_empty_both")?.selectionRationale).toBe(
      "Explicitly selected by user during HITL clarification.",
    );

    // 3. Node 7 ledgerCommitNode default rationale fallback when selectionRationale is omitted
    const commitRes = await ledgerCommitNode(
      createInitialAgentGraphState({
        scored_decisions: [
          {
            decisionId: "dec_commit_default",
            topicSlug: "commit_topic",
            questionPrompt: "Commit?",
            status: "APPROVED_DIRECT",
            selectedOptionKey: "opt_x",
          },
        ],
      }),
      ctx,
    );
    expect(commitRes.status).toBe("COMPLETED");
    expect(
      commitRes.stateDelta.master_ledger?.["dec_commit_default"]?.selectionRationale,
    ).toBe("Adopted during resolution commit.");
  });

  it("resumes cycle_* HITL prompts: break_cycle_soft_alignment appends deduplicated CYCLE_GUARD_DOWNGRADE edge and override_prior_cycle_target stamps reopenedFromDecisionId + invalidates + runs BFS cascade", async () => {
    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    const priorTarget = createDecisionNode("dec_prior_cycle", {
      lifecycleStatus: "IN",
      impactTier: "CORE_ARCHITECTURAL",
      dependedBy: ["dec_cycle_child"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "cycle-root" }],
    });
    const downstreamChild = createDecisionNode("dec_cycle_child", {
      lifecycleStatus: "IN",
      dependsOn: ["dec_prior_cycle"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "cycle-child" }],
    });

    // 1. break_cycle_soft_alignment appends SOFT_ALIGNMENT / CYCLE_GUARD_DOWNGRADE edge & deduplicates existing edgeId
    const softAlignState = createInitialAgentGraphState({
      question_queue: {
        questions: [
          {
            questionId: "cycle_asmp_new_dec_prior_cycle",
            topicSlug: "cycle-guard-resolution",
            questionPrompt: "Break cycle or override prior?",
            options: [
              { optionKey: "break_cycle_soft_alignment", neutralSummary: "Soft alignment" },
              { optionKey: "override_prior_cycle_target", neutralSummary: "Override prior" },
            ],
            conflictingAssumptionIds: ["asmp_new"],
          },
          {
            questionId: "cycle_asmp_dup_dec_existing",
            topicSlug: "cycle-guard-resolution",
            questionPrompt: "Duplicate edge guard?",
            options: [
              { optionKey: "break_cycle_soft_alignment", neutralSummary: "Soft alignment" },
              { optionKey: "override_prior_cycle_target", neutralSummary: "Override prior" },
            ],
            conflictingAssumptionIds: ["asmp_dup"],
          },
        ],
      },
      ledger_edges: [
        {
          edgeId: "asmp_dup->dec_existing:DEPENDS_ON",
          sourceDecisionId: "asmp_dup",
          targetDecisionId: "dec_existing",
          relation: "DEPENDS_ON",
          edgeStrength: "SOFT_ALIGNMENT",
          source: "CYCLE_GUARD_DOWNGRADE",
          cycleGuardDowngraded: true,
          confidence: 1,
          justification: "Pre-existing soft alignment edge",
          createdAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      clarification_answers: {
        answers: [
          {
            questionId: "cycle_asmp_new_dec_prior_cycle",
            selectedOptionKey: "break_cycle_soft_alignment",
            customNotes: "Keep as advisory alignment",
          },
          {
            questionId: "cycle_asmp_dup_dec_existing",
            selectedOptionKey: "break_cycle_soft_alignment",
          },
        ],
      },
    });

    const softRes = await hitlClarificationNode(softAlignState, ctx);
    expect(softRes.status).toBe("COMPLETED");
    const softNext = applyStateDelta(softAlignState, softRes.stateDelta);
    expect(softNext.ledger_edges).toHaveLength(2);
    const addedEdge = softNext.ledger_edges.find(
      (e) => e.edgeId === "asmp_new->dec_prior_cycle:DEPENDS_ON",
    );
    expect(addedEdge).toMatchObject({
      sourceDecisionId: "asmp_new",
      targetDecisionId: "dec_prior_cycle",
      relation: "DEPENDS_ON",
      edgeStrength: "SOFT_ALIGNMENT",
      source: "CYCLE_GUARD_DOWNGRADE",
      cycleGuardDowngraded: true,
    });

    // 2. override_prior_cycle_target stamps reopenedFromDecisionId, computes invalidation_map, and runs resolveATMSCascadeBFS
    const overrideState = createInitialAgentGraphState({
      assumptions: [
        {
          assumptionId: "asmp_override_cycle",
          statement: "Replace legacy cycle root",
          intentType: "DIRECT_USER_INSTRUCTION",
          conceptTags: ["architecture"],
          affectedSections: [{ fileId: "doc-arch", headingSlug: "cycle-root" }],
          dependsOn: [],
        },
      ],
      master_ledger: {
        dec_prior_cycle: priorTarget,
        dec_cycle_child: downstreamChild,
      },
      question_queue: {
        questions: [
          {
            questionId: "cycle_asmp_override_cycle_dec_prior_cycle",
            topicSlug: "cycle-guard-resolution",
            questionPrompt: "Break cycle or override prior?",
            options: [
              { optionKey: "break_cycle_soft_alignment", neutralSummary: "Soft alignment" },
              { optionKey: "override_prior_cycle_target", neutralSummary: "Override prior" },
            ],
            conflictingAssumptionIds: ["asmp_override_cycle"],
          },
        ],
      },
      clarification_answers: {
        answers: [
          {
            questionId: "cycle_asmp_override_cycle_dec_prior_cycle",
            selectedOptionKey: "override_prior_cycle_target",
          },
        ],
      },
    });

    const overrideRes = await hitlClarificationNode(overrideState, ctx);
    expect(overrideRes.status).toBe("COMPLETED");
    const overrideNext = applyStateDelta(overrideState, overrideRes.stateDelta);
    expect(overrideNext.assumptions[0]?.reopenedFromDecisionId).toBe("dec_prior_cycle");
    expect(overrideNext.invalidation_map.dec_prior_cycle).toEqual([
      { fileId: "doc-arch", headingSlug: "cycle-root" },
    ]);
    expect(overrideNext.master_ledger.dec_prior_cycle?.lifecycleStatus).toBe("STALE");
    expect(overrideNext.master_ledger.dec_cycle_child?.lifecycleStatus).toBe("STALE");
  });

  it("enforces COUT_COVERAGE_MISS and CLEAN_IN_COUT_HITL precedence on reopened isOverridePrompt=true decisions while honoring explicit REQUIREMENT_PIVOT exclusion", async () => {
    const driftSpy = vi.spyOn(calibrationStore, "recordDriftObservation");
    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    const state = createInitialAgentGraphState({
      question_queue: {
        questions: [
          {
            questionId: "dec_reopen_miss",
            topicSlug: "reopened_cache",
            questionPrompt: "Select cache backend?",
            options: [
              { optionKey: "redis", neutralSummary: "Redis" },
              { optionKey: "memcached", neutralSummary: "Memcached" },
              { optionKey: "in_memory", neutralSummary: "In-memory" },
            ],
            primaryOptionKeys: ["redis", "memcached"],
            collapsedOptionKeys: ["in_memory"],
            isOverridePrompt: true,
          },
          {
            questionId: "dec_reopen_clean",
            topicSlug: "reopened_transport",
            questionPrompt: "Select transport?",
            options: [
              { optionKey: "http2", neutralSummary: "HTTP/2" },
              { optionKey: "grpc", neutralSummary: "gRPC" },
            ],
            primaryOptionKeys: ["http2", "grpc"],
            isOverridePrompt: true,
          },
          {
            questionId: "dec_reopen_pivot",
            topicSlug: "reopened_storage",
            questionPrompt: "Select storage?",
            options: [
              { optionKey: "s3", neutralSummary: "S3" },
              { optionKey: "gcs", neutralSummary: "GCS" },
            ],
            primaryOptionKeys: ["s3", "gcs"],
            isOverridePrompt: true,
          },
        ],
      },
      scored_decisions: [
        {
          decisionId: "dec_reopen_miss",
          topicSlug: "reopened_cache",
          questionPrompt: "Select cache backend?",
          status: "UNRESOLVED",
          reopenedFromDecisionId: "dec_old_1",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          predictionSetOut: ["redis", "memcached"],
        },
        {
          decisionId: "dec_reopen_clean",
          topicSlug: "reopened_transport",
          questionPrompt: "Select transport?",
          status: "UNRESOLVED",
          reopenedFromDecisionId: "dec_old_2",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          predictionSetOut: ["http2", "grpc"],
        },
        {
          decisionId: "dec_reopen_pivot",
          topicSlug: "reopened_storage",
          questionPrompt: "Select storage?",
          status: "UNRESOLVED",
          reopenedFromDecisionId: "dec_old_3",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          predictionSetOut: ["s3", "gcs"],
        },
      ],
      unresolved_ledger: [
        {
          decisionId: "dec_reopen_miss",
          topicSlug: "reopened_cache",
          questionPrompt: "Select cache backend?",
          conceptTags: ["caching"],
          reason: "OVERRIDE_REOPENS",
        },
        {
          decisionId: "dec_reopen_clean",
          topicSlug: "reopened_transport",
          questionPrompt: "Select transport?",
          conceptTags: ["transport"],
          reason: "OVERRIDE_REOPENS",
        },
        {
          decisionId: "dec_reopen_pivot",
          topicSlug: "reopened_storage",
          questionPrompt: "Select storage?",
          conceptTags: ["storage"],
          reason: "OVERRIDE_REOPENS",
        },
      ],
      clarification_answers: {
        answers: [
          // Out-of-C_out pick with omitted overrideReason (Zod-defaulted REQUIREMENT_PIVOT) -> COUT_COVERAGE_MISS
          { questionId: "dec_reopen_miss", selectedOptionKey: "in_memory" },
          // In-C_out pick without explicit REQUIREMENT_PIVOT/DELETE_FILE -> CLEAN_IN_COUT_HITL
          { questionId: "dec_reopen_clean", selectedOptionKey: "http2" },
          // In-C_out pick with EXPLICIT REQUIREMENT_PIVOT -> excluded from drift observation
          {
            questionId: "dec_reopen_pivot",
            selectedOptionKey: "s3",
            overrideReason: "REQUIREMENT_PIVOT",
          },
        ],
      },
    });

    const res = await hitlClarificationNode(state, ctx);
    expect(res.status).toBe("COMPLETED");
    expect(driftSpy).toHaveBeenCalledTimes(2);
    expect(driftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        decisionId: "dec_reopen_miss",
        eventKind: "COUT_COVERAGE_MISS",
        isError: true,
      }),
    );
    expect(driftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        decisionId: "dec_reopen_clean",
        eventKind: "CLEAN_IN_COUT_HITL",
        isError: false,
      }),
    );
    expect(driftSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ decisionId: "dec_reopen_pivot" }),
    );
  });
});

describe("Node 6b: post_settlement_viability_gate_node (resolution-and-ledger-nodes.ts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEvaluateSharedContextPredicates.mockReset();
  });

  it("applies 0.85/0.80 viability cutoff, RESCORE_EXISTING_OPTIONS (stripping rationaleAndPremises), REGENERATE_OPTION_SPACE (<= 1 cap + pAbstain >= 0.25), and fails closed on failedChunks + missing Redis", async () => {
    const parentIn = createDecisionNode("dec_parent", { lifecycleStatus: "IN" });
    const childCutoff = createDecisionNode("dec_child_cutoff", {
      lifecycleStatus: "STALE",
      dependsOn: ["dec_parent"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "cutoff-sec" }],
    });
    const childRescore = createDecisionNode("dec_child_rescore", {
      lifecycleStatus: "STALE",
      dependsOn: ["dec_parent"],
      evaluatedAlternatives: [
        { optionKey: "a", neutralSummary: "Opt A", rationaleAndPremises: "OLD_SECRET_PREMISE", technicalConstraints: ["C1"] },
        { optionKey: "b", neutralSummary: "Opt B", rationaleAndPremises: "OLD_B", technicalConstraints: ["C2"] },
        { optionKey: "c", neutralSummary: "Opt C", rationaleAndPremises: "OLD_C", technicalConstraints: ["C3"] },
      ],
    });
    const childRegenFirst = createDecisionNode("dec_child_regen", {
      lifecycleStatus: "STALE",
      dependsOn: ["dec_parent"],
    });
    const childRegenCapped = createDecisionNode("dec_child_regen_capped", {
      lifecycleStatus: "STALE",
      dependsOn: ["dec_parent"],
    });

    mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
      results: [
        {
          pairOrDecisionId: "dec_child_cutoff",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          selectedOptionRemainsValid: 0.9,
          optionSpaceRemainsViable: 0.88,
          pAbstain: 0.05,
        },
        {
          pairOrDecisionId: "dec_child_rescore",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          selectedOptionRemainsValid: 0.4,
          optionSpaceRemainsViable: 0.85,
          pAbstain: 0.1,
        },
        {
          pairOrDecisionId: "dec_child_regen",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          selectedOptionRemainsValid: 0.9,
          optionSpaceRemainsViable: 0.9,
          pAbstain: 0.3, // >= 0.25 abstention triggers REGENERATE_OPTION_SPACE
        },
        {
          pairOrDecisionId: "dec_child_regen_capped",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          selectedOptionRemainsValid: 0.2,
          optionSpaceRemainsViable: 0.4,
          pAbstain: 0.1,
        },
      ],
      failedChunks: [],
      usage: [
        {
          modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          inputTokens: 600,
          cachedInputTokens: 100,
          outputTokens: 0,
          latencyMs: 12,
          questionCount: 12,
        },
      ],
    });

    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    const state = createInitialAgentGraphState({
      revalidation_wave_depth: 1,
      regenerated_decision_ids: ["dec_child_regen_capped"],
      master_ledger: {
        dec_parent: parentIn,
        dec_child_cutoff: childCutoff,
        dec_child_rescore: childRescore,
        dec_child_regen: childRegenFirst,
        dec_child_regen_capped: childRegenCapped,
      },
    });

    const res = await rawPostSettlementViabilityGateNode(state, ctx);
    expect(res.status).toBe("COMPLETED");
    expect(res.stateDelta.revalidation_wave_depth).toBe(2);
    expect(res.stateDelta.cutoff_surviving_ids).toEqual(["dec_child_cutoff"]);
    expect(res.stateDelta.prose_ref_sync_targets).toEqual([
      { fileId: "doc-arch", headingSlug: "cutoff-sec", proseRefSyncOnly: true },
    ]);
    // RESCORE_EXISTING_OPTIONS strips rationaleAndPremises
    const rescoreAsmp = res.stateDelta.assumptions?.find(
      (a) => a.assumptionId === "dec_child_rescore",
    );
    expect(rescoreAsmp?.revalidationOrigin).toBe("ATMS_STALE_RESCORE");
    for (const opt of rescoreAsmp?.neutralOptions ?? []) {
      expect("rationaleAndPremises" in opt).toBe(false);
    }
    // <= 1 REGENERATE_OPTION_SPACE cap: dec_child_regen queued, already-regenerated dec_child_regen_capped deferred
    expect(res.stateDelta.stale_regeneration_queue).toEqual(["dec_child_regen"]);
    expect(res.stateDelta.regenerated_decision_ids).toEqual(["dec_child_regen"]);
    expect(res.stateDelta.deferredStaleDecisionIds).toEqual(["dec_child_regen_capped"]);
    expect(res.usage?.inputTokens).toBe(600);
    expect(BigInt(res.actualTotalCostMicro ?? 0)).toBeGreaterThan(BigInt(0));

    // Fail-closed error propagation on failedChunks
    mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
      results: [],
      failedChunks: [
        {
          chunkIndex: 0,
          affectedIds: ["dec_child_cutoff"],
          reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE",
          statusCode: 503,
          sanitizedMessage: "Upstream 503",
        },
      ],
      usage: [],
    });
    await expect(rawPostSettlementViabilityGateNode(state, ctx)).rejects.toThrow(
      /Post-settlement viability evaluation failed/,
    );

    // Metered wrapper enforces fail-closed MeteringServiceUnavailableError when Redis absent
    await expect(postSettlementViabilityGateNode(state, ctx)).rejects.toBeInstanceOf(
      MeteringServiceUnavailableError,
    );
  });

  it("enforces Wave-4 deferredStaleDecisionIds and CORE_ARCHITECTURAL/isLoadBearing pre-commit HITL even when Wave 4 ready nodes exit via SEMANTIC_EARLY_CUTOFF", async () => {
    const parentIn = createDecisionNode("dec_p", { lifecycleStatus: "IN" });
    const readyCutoff = createDecisionNode("dec_ready_w4", {
      lifecycleStatus: "STALE",
      impactTier: "PERIPHERAL",
      isLoadBearing: false,
      dependsOn: ["dec_p"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "ready" }],
    });
    const unreadyCoreGrandchild = createDecisionNode("dec_core_grandchild", {
      lifecycleStatus: "STALE",
      impactTier: "CORE_ARCHITECTURAL",
      isLoadBearing: true,
      dependsOn: ["dec_ready_w4"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "core-gc" }],
    });

    mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
      results: [
        {
          pairOrDecisionId: "dec_ready_w4",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          selectedOptionRemainsValid: 0.92,
          optionSpaceRemainsViable: 0.91,
          pAbstain: 0.02,
        },
      ],
      failedChunks: [],
      usage: [
        {
          modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          inputTokens: 150,
          cachedInputTokens: 0,
          outputTokens: 0,
          latencyMs: 5,
          questionCount: 3,
        },
      ],
    });

    const provider = createMockWorkspaceProvider();
    const { ctx } = createRuntimeContext(provider);

    const wave3State = createInitialAgentGraphState({
      revalidation_wave_depth: 3,
      master_ledger: {
        dec_p: parentIn,
        dec_ready_w4: readyCutoff,
        dec_core_grandchild: unreadyCoreGrandchild,
      },
    });

    const res = await rawPostSettlementViabilityGateNode(wave3State, ctx);
    expect(res.status).toBe("COMPLETED");
    expect(res.stateDelta.revalidation_wave_depth).toBe(4);
    expect(res.stateDelta.cutoff_surviving_ids).toEqual(["dec_ready_w4"]);
    expect(res.stateDelta.deferredStaleDecisionIds).toEqual(["dec_core_grandchild"]);
    expect(res.stateDelta.question_queue?.questions[0]?.questionId).toBe(
      "dec_core_grandchild",
    );
    expect(res.stateDelta.unresolved_ledger?.[0]?.decisionId).toBe(
      "dec_core_grandchild",
    );
    expect(gateGPSVG(applyStateDelta(wave3State, res.stateDelta))).toBe(
      "hitl_clarification_node",
    );
  });
});

describe("Node 7: ledger_commit_node (resolution-and-ledger-nodes.ts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("commits approved decisions, recomputes W(d) for committed + connected parent nodes, and emits vault_file_commit_required with OCC tokens without writing plaintext SQL when ledger is encrypted", async () => {
    const parentNode = createDecisionNode("dec_parent", {
      couplingLevel: 1.5,
      rollbackCost: 1.5,
      provenance: "USER_EXPLICIT_HITL",
      affectedSections: [{ fileId: "doc-arch", headingSlug: "base" }],
    });

    const encryptedTree: WorkspaceTreeEntry[] = [
      {
        fileId: "ledger-enc-id",
        parentFolderId: null,
        title: "decisions.ledger.json",
        relativePath: "decisions.ledger.json",
        isFolder: false,
        isEncrypted: true,
        isAiExcluded: false,
        artifactRole: "decision_ledger",
        etag: "etag-l",
        version: 1,
        updatedAt: "2026-11-20T00:00:00.000Z",
      },
    ];

    const writeSpy = vi.fn(async () => ({ etag: "etag-2", version: 2 }));
    const provider = createMockWorkspaceProvider({
      listWorkspaceTree: vi.fn(async () => encryptedTree),
      writeDecisionLedger: writeSpy,
    });

    const { ctx, events } = createRuntimeContext(provider);

    const state = createInitialAgentGraphState({
      master_ledger: { dec_parent: parentNode },
      scored_decisions: [
        {
          decisionId: "dec_child_new",
          topicSlug: "child_feature",
          questionPrompt: "Select child feature pattern",
          conceptTags: ["system_architecture"],
          status: "APPROVED_DIRECT",
          provenance: "USER_EXPLICIT_HITL",
          impactTier: "CORE_ARCHITECTURAL",
          isLoadBearing: true,
          selectedOptionKey: "opt_fast",
          selectionRationale: "User selected fast path",
          dependsOnDecisionIds: ["dec_parent"],
          affectedSections: [{ fileId: "doc-arch", headingSlug: "child" }],
          couplingLevel: 1.2,
          rollbackCost: 1.0,
        },
        {
          decisionId: "dec_still_unresolved",
          status: "UNRESOLVED",
        },
      ],
    });

    const res = await ledgerCommitNode(state, ctx);
    expect(res.status).toBe("COMPLETED");
    // Zero-Knowledge Vault Isolation: encrypted ledger MUST emit vault_file_commit_required and NEVER write plaintext to SQL
    expect(writeSpy).not.toHaveBeenCalled();
    expect(res.stateDelta.clearInvalidationMap).toBe(true);
    expect(res.stateDelta.question_queue).toBeNull();

    const nextState = applyStateDelta(state, res.stateDelta);
    expect(nextState.master_ledger.dec_child_new).toBeDefined();
    expect(nextState.master_ledger.dec_still_unresolved).toBeUndefined();

    // Parent node's dependedBy and 6-component changeWeight.topology must be recomputed
    // (1 direct dependent: round(20 * (1 - exp(-0.18 * 1))) = 3)
    expect(nextState.master_ledger.dec_parent.dependedBy).toEqual([
      "dec_child_new",
    ]);
    expect(nextState.master_ledger.dec_parent.changeWeight?.topology).toBe(3);
    expect(nextState.master_ledger.dec_child_new.changeWeight?.total).toBeGreaterThanOrEqual(
      10,
    );

    expect(nextState.ledger_edges).toContainEqual(
      expect.objectContaining({
        sourceDecisionId: "dec_child_new",
        targetDecisionId: "dec_parent",
        relation: "DEPENDS_ON",
      }),
    );
    expect(nextState.invalidation_map.dec_child_new).toEqual([
      { fileId: "doc-arch", headingSlug: "child" },
    ]);

    // Encrypted decision ledger emits vault_file_commit_required SSE event with OCC expectedVersion & expectedEtag
    const vaultEvent = events.find((e) => e.type === "vault_file_commit_required");
    expect(vaultEvent).toBeDefined();
    if (vaultEvent?.type === "vault_file_commit_required") {
      expect(vaultEvent.fileId).toBe("ledger-enc-id");
      expect(vaultEvent.relativePath).toBe("decisions.ledger.json");
      expect(vaultEvent.expectedVersion).toBe(1);
      expect(vaultEvent.expectedEtag).toBe("etag-ledger-1");
      const parsed = JSON.parse(vaultEvent.mergedContent) as {
        schemaVersion: string;
        nodes: Record<string, unknown>;
      };
      expect(parsed.schemaVersion).toBe("2.1.0");
      expect(parsed.nodes.dec_child_new).toBeDefined();
    }
  });

  it("executes SQL OCC 1-shot Rebase on DecisionLedgerConflictError, compacts SUPERSEDED nodes, halts cutoff-aware invalidation traversal past cutoff survivors, and merges pendingHashRefreshes & full-ledger nogoods", async () => {
    const priorOld = createDecisionNode("dec_old_root", {
      lifecycleStatus: "STALE",
      dependedBy: ["dec_survivor"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "old-sec" }],
    });
    const cutoffSurvivor = createDecisionNode("dec_survivor", {
      lifecycleStatus: "STALE",
      dependsOn: ["dec_old_root"],
      dependedBy: ["dec_grandchild_in"],
      confirmationCount: 1,
      affectedSections: [{ fileId: "doc-arch", headingSlug: "survivor-sec" }],
    });
    const untouchedGrandchild = createDecisionNode("dec_grandchild_in", {
      lifecycleStatus: "IN",
      dependsOn: ["dec_survivor"],
      affectedSections: [{ fileId: "doc-arch", headingSlug: "grandchild-sec" }],
    });
    const concurrentRemoteNode = createDecisionNode("dec_remote_concurrent", {
      lifecycleStatus: "IN",
      affectedSections: [{ fileId: "doc-other", headingSlug: "remote" }],
    });
    const cosmeticNode = createDecisionNode("dec_cosmetic", {
      lifecycleStatus: "IN",
      affectedSections: [{ fileId: "doc-arch", headingSlug: "cosmetic", ownBodyHash: "1".repeat(32) }],
    });

    const readSpy = vi
      .fn()
      .mockResolvedValueOnce({
        document: {
          schemaVersion: "2.1.0" as const,
          workspaceId: "ws-n678",
          updatedAt: "2026-11-20T00:00:00.000Z",
          nodes: {
            dec_old_root: priorOld,
            dec_survivor: cutoffSurvivor,
            dec_grandchild_in: untouchedGrandchild,
            dec_cosmetic: cosmeticNode,
          },
          edges: [],
          nogoods: [],
          taxonomy: null,
        },
        version: 3,
        etag: "etag-v3",
      })
      .mockResolvedValueOnce({
        document: {
          schemaVersion: "2.1.0" as const,
          workspaceId: "ws-n678",
          updatedAt: "2026-11-20T00:01:00.000Z",
          nodes: {
            dec_old_root: priorOld,
            dec_survivor: cutoffSurvivor,
            dec_grandchild_in: untouchedGrandchild,
            dec_cosmetic: cosmeticNode,
            dec_remote_concurrent: concurrentRemoteNode,
          },
          edges: [],
          nogoods: [],
          taxonomy: null,
        },
        version: 4,
        etag: "etag-v4",
      });

    const writeSpy = vi
      .fn()
      .mockRejectedValueOnce(new DecisionLedgerConflictError("OCC conflict at v3"))
      .mockResolvedValueOnce({ etag: "etag-v5", version: 5 });

    const provider = createMockWorkspaceProvider({
      readDecisionLedger: readSpy,
      writeDecisionLedger: writeSpy,
    });
    const { ctx } = createRuntimeContext(provider);

    const state = createInitialAgentGraphState({
      master_ledger: {
        dec_old_root: priorOld,
        dec_survivor: cutoffSurvivor,
        dec_grandchild_in: untouchedGrandchild,
        dec_cosmetic: cosmeticNode,
      },
      cutoff_surviving_ids: ["dec_survivor"],
      prose_ref_sync_targets: [
        { fileId: "doc-arch", headingSlug: "survivor-sec", proseRefSyncOnly: true },
      ],
      pendingHashRefreshes: [
        {
          decisionId: "dec_cosmetic",
          fileId: "doc-arch",
          headingSlug: "cosmetic",
          previousOwnBodyHash: "1".repeat(32),
          updatedOwnBodyHash: "9".repeat(32),
        },
      ],
      pending_nogood_mutations: [
        {
          nogoodId: "ng_persisted",
          conflictingAssignments: [
            { decisionId: "dec_new_root", optionKey: "opt_new" },
            { decisionId: "dec_cosmetic", optionKey: "opt_a" },
          ],
          conflictPrinciple: "Persisted nogood principle",
          conceptTags: ["system_architecture"],
          status: "ACTIVE",
          source: "VERIFIED_RELATIONAL_CONFLICT",
          confidence: 0.94,
          rationale: "Verified conflict",
          createdAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      scored_decisions: [
        {
          decisionId: "dec_new_root",
          topicSlug: "new_root",
          questionPrompt: "Select new root",
          conceptTags: ["system_architecture"],
          status: "APPROVED_DIRECT",
          provenance: "SYSTEM1_DIRECT_APS" as never, // legacy provenance normalized to provider-agnostic SYSTEM1_PRIMARY_DIRECT
          selectedOptionKey: "opt_new",
          reopenedFromDecisionId: "dec_old_root",
          affectedSections: [{ fileId: "doc-arch", headingSlug: "new-sec" }],
        },
      ],
    });

    const res = await ledgerCommitNode(state, ctx);
    expect(res.status).toBe("COMPLETED");
    expect(readSpy).toHaveBeenCalledTimes(2);
    expect(writeSpy).toHaveBeenCalledTimes(2);
    expect(writeSpy).toHaveBeenNthCalledWith(1, expect.anything(), {
      expectedVersion: 3,
      expectedEtag: "etag-v3",
    });
    expect(writeSpy).toHaveBeenNthCalledWith(2, expect.anything(), {
      expectedVersion: 4,
      expectedEtag: "etag-v4",
    });

    const committedDoc = writeSpy.mock.calls[1][0] as ProviderDecisionLedgerDocument;
    expect(committedDoc.schemaVersion).toBe("2.1.0");
    // Rebase preserved concurrent remote commit
    expect(committedDoc.nodes?.dec_remote_concurrent).toBeDefined();
    // Provider-agnostic provenance emitted
    expect(committedDoc.nodes?.dec_new_root?.provenance).toBe("SYSTEM1_PRIMARY_DIRECT");
    // SUPERSEDED compaction + OVERRIDES edge
    expect(committedDoc.nodes?.dec_old_root?.lifecycleStatus).toBe("SUPERSEDED");
    expect(committedDoc.nodes?.dec_old_root?.supersededByDecisionId).toBe("dec_new_root");
    expect(committedDoc.edges).toContainEqual(
      expect.objectContaining({
        sourceDecisionId: "dec_new_root",
        targetDecisionId: "dec_old_root",
        relation: "OVERRIDES",
      }),
    );
    // Cutoff survivor restored STALE -> IN with confirmationCount incremented (1 -> 2)
    expect(committedDoc.nodes?.dec_survivor?.lifecycleStatus).toBe("IN");
    expect(committedDoc.nodes?.dec_survivor?.confirmationCount).toBe(2);
    // Cosmetic hash refresh applied and queue cleared
    expect(committedDoc.nodes?.dec_cosmetic?.affectedSections[0]?.ownBodyHash).toBe("9".repeat(32));
    expect(res.stateDelta.pendingHashRefreshes).toEqual([]);
    expect(res.stateDelta.pending_nogood_mutations).toEqual([]);
    expect(committedDoc.nogoods?.some((n) => n.nogoodId === "ng_persisted")).toBe(true);

    // Cutoff-aware invalidation_map: dec_survivor gets proseRefSyncOnly=true, and downstream dec_grandchild_in is NOT invalidated!
    expect(res.stateDelta.invalidation_map?.dec_survivor).toEqual([
      { fileId: "doc-arch", headingSlug: "survivor-sec", proseRefSyncOnly: true },
    ]);
    expect(res.stateDelta.invalidation_map?.dec_grandchild_in).toBeUndefined();
  });

  it("rejects committing a decision that introduces a dependency cycle before writing decisions.ledger.json", async () => {
    const writeSpy = vi.fn();
    const provider = createMockWorkspaceProvider({
      writeDecisionLedger: writeSpy,
    });
    const { ctx } = createRuntimeContext(provider);

    const state = createInitialAgentGraphState({
      master_ledger: {
        dec_a: createDecisionNode("dec_a", { dependsOn: ["dec_b"] }),
      },
      scored_decisions: [
        {
          decisionId: "dec_b",
          topicSlug: "cycle_b",
          questionPrompt: "Cycle node",
          status: "APPROVED_DIRECT",
          selectedOptionKey: "opt_a",
          dependsOnDecisionIds: ["dec_a"],
        },
      ],
    });

    await expect(ledgerCommitNode(state, ctx)).rejects.toThrow(
      /ATMS Decision Graph cycle detected/,
    );
    expect(writeSpy).not.toHaveBeenCalled();
  });
});

describe("Node 8: workspace_mutator_node (document-writer-node.ts — BUG-03, Permission Modes & Diff3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each<{
    name: string;
    permissionMode: AgentPermissionMode;
    isEncrypted: boolean;
    expectedSseType:
      | "ghost_hunk_proposed"
      | "file_mutated"
      | "vault_file_commit_required";
  }>([
    {
      name: "safe mode proposes ghost hunk without mutating persisted file",
      permissionMode: "safe",
      isEncrypted: false,
      expectedSseType: "ghost_hunk_proposed",
    },
    {
      name: "semi_auto on unencrypted file emits file_mutated",
      permissionMode: "semi_auto",
      isEncrypted: false,
      expectedSseType: "file_mutated",
    },
    {
      name: "full_auto on encrypted file emits vault_file_commit_required",
      permissionMode: "full_auto",
      isEncrypted: true,
      expectedSseType: "vault_file_commit_required",
    },
  ])(
    "streams clean markdown without HTML decision comments (BUG-03), merges via mergeSectionThreeWay, clears invalidation_map, and $name",
    async ({ permissionMode, isEncrypted, expectedSseType }) => {
      mockExecuteStreamingGeneration.mockResolvedValueOnce({
        text: Promise.resolve("## architecture\nUpdated clean architectural prose."),
      });

      const tree: WorkspaceTreeEntry[] = [
        {
          fileId: "doc-arch",
          parentFolderId: null,
          title: "Architecture",
          relativePath: "docs/architecture.md",
          isFolder: false,
          isEncrypted,
          isAiExcluded: false,
          artifactRole: "document",
          etag: "etag-1",
          version: 1,
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      ];

      await runWithEphemeralVaultScope(async () => {
        const ptr = isEncrypted
          ? storeEphemeralVaultSection(
              "doc-arch",
              "architecture",
              "## architecture\nDecrypted base vault prose.",
            )
          : "## architecture\nOriginal plain base prose.";

        const mergeSpy = vi.fn(
          async (params): Promise<SectionMergeOutcome> => ({
            status: "clean",
            mergedDocumentContent: params.agentProposedSectionContent,
            hunkRange: {
              from: 0,
              to: params.agentProposedSectionContent.length,
              replacementText: params.agentProposedSectionContent,
            },
            diagnostics: [],
          }),
        );

        const provider = createMockWorkspaceProvider({
          listWorkspaceTree: vi.fn(async () => tree),
          readSectionByHeading: vi.fn(async () => ({
            fileId: "doc-arch",
            headingSlug: "architecture",
            breadcrumb: "Architecture",
            contentOrVaultRef: ptr,
            isVaultRef: isEncrypted,
            sectionHash: "h1",
            ownBodyHash: "f".repeat(32),
            fileEtag: "etag-1",
            fileVersion: 1,
          })),
          mergeSectionThreeWay: mergeSpy,
        });

        const { ctx, events } = createRuntimeContext(provider, {
          permissionMode,
          selectedSystem2ModelId: "google/gemini-4-argon",
        });

        const state = createInitialAgentGraphState({
          user_request: {
            prompt: "Update architecture section",
            workspaceId: "ws-n678",
            turnId: "turn-mut",
            targetFileIds: ["doc-arch"],
            permissionMode,
            selectedSystem2ModelId: "google/gemini-4-argon",
          },
          invalidation_map: {
            dec_1: [{ fileId: "doc-arch", headingSlug: "architecture" }],
          },
        });

        const res = await rawWorkspaceMutatorNode(state, ctx);
        expect(res.status).toBe("COMPLETED");
        expect(res.stateDelta.clearInvalidationMap).toBe(true);

        // BUG-03: Zero HTML alignment comment injection in proposed content
        expect(mergeSpy).toHaveBeenCalledTimes(1);
        const proposedArg = mergeSpy.mock.calls[0][0].agentProposedSectionContent;
        expect(proposedArg).toBe("## architecture\nUpdated clean architectural prose.");
        expect(proposedArg).not.toContain("<!-- BEGIN:AGENT_DECISION_ALIGNMENT -->");

        expect(events.map((e) => e.type)).toEqual([expectedSseType]);

        // Real applyStateDelta clears invalidation_map completely
        const nextState = applyStateDelta(state, res.stateDelta);
        expect(nextState.invalidation_map).toEqual({});
      });
    },
  );

  it("enforces permissionMode gating on CREATE_FILE and DELETE_FILE lifecycle actions", async () => {
    const createSpy = vi.fn(async ({ relativePath }) => ({
      fileId: "new-f",
      parentFolderId: null,
      title: relativePath,
      relativePath,
      isFolder: false,
      isEncrypted: false,
      isAiExcluded: false,
      artifactRole: "document" as const,
      etag: "e-new",
      version: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
    }));
    const deleteSpy = vi.fn(async ({ fileId }) => ({
      fileId,
      deletedAt: "2026-11-20T00:00:00.000Z",
    }));

    const provider = createMockWorkspaceProvider({
      createWorkspaceFile: createSpy,
      deleteWorkspaceFile: deleteSpy,
    });

    const actions: PendingFileLifecycleAction[] = [
      {
        actionId: "create-unapproved",
        type: "CREATE_FILE",
        relativePath: "docs/new-spec.md",
        initialContent: "# Spec",
        rationale: "New doc",
      },
      {
        actionId: "delete-unapproved",
        type: "DELETE_FILE",
        relativePath: "docs/legacy.md",
        fileId: "file-leg",
        rationale: "Cleanup",
      },
      {
        actionId: "delete-approved",
        type: "DELETE_FILE",
        relativePath: "docs/approved-del.md",
        fileId: "file-del-ok",
        rationale: "User approved deletion",
        approved: true,
      },
      {
        actionId: "create-rejected",
        type: "CREATE_FILE",
        relativePath: "docs/rejected.md",
        rationale: "Denied",
        approved: false,
      },
    ];

    // In semi_auto: unapproved CREATE_FILE executes, unapproved DELETE_FILE is held back,
    // approved DELETE_FILE executes, explicitly rejected CREATE_FILE is held back.
    const { ctx, events } = createRuntimeContext(provider, {
      permissionMode: "semi_auto",
    });

    const res = await rawWorkspaceMutatorNode(
      createInitialAgentGraphState({ pending_file_actions: actions }),
      ctx,
    );

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith({
      relativePath: "docs/new-spec.md",
      initialContent: "# Spec",
    });
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith({ fileId: "file-del-ok" });

    expect(
      res.stateDelta.pending_file_actions?.map((a) => a.actionId).sort(),
    ).toEqual(["create-rejected", "delete-unapproved"]);
    expect(events).toEqual([
      {
        type: "file_mutated",
        fileId: "new-f",
        relativePath: "docs/new-spec.md",
        action: "created",
      },
      {
        type: "file_mutated",
        fileId: "file-del-ok",
        relativePath: "docs/approved-del.md",
        action: "deleted",
      },
    ]);
  });

  it("targets first heading from listHeadingsTree for FAST_LOCAL_EDIT when invalidation_map is empty", async () => {
    mockExecuteStreamingGeneration.mockResolvedValueOnce({
      text: Promise.resolve("## architecture\nPolished typo-free section."),
    });

    const provider = createMockWorkspaceProvider();
    const { ctx, events } = createRuntimeContext(provider, {
      permissionMode: "semi_auto",
    });

    const state = createInitialAgentGraphState({
      classified_intent: "FAST_LOCAL_EDIT",
      user_request: {
        prompt: "Fix typo in architecture heading",
        workspaceId: "ws-n678",
        turnId: "turn-fast",
        targetFileIds: ["doc-arch"],
        permissionMode: "semi_auto",
        selectedSystem2ModelId: "google/gemini-3.8-flash",
      },
    });

    const res = await rawWorkspaceMutatorNode(state, ctx);
    expect(res.status).toBe("COMPLETED");
    expect(provider.listHeadingsTree).toHaveBeenCalledWith(["doc-arch"]);
    expect(provider.mergeSectionThreeWay).toHaveBeenCalledTimes(1);
    expect(events[0]).toMatchObject({
      type: "file_mutated",
      fileId: "doc-arch",
      action: "updated",
    });
  });

  it("filters IN-only ledger governance, runs proseRefSyncOnly mode, surfaces deferredStaleDecisionIds details, populates expectedVersion/expectedEtag on encrypted commits, and returns exact/zero usage", async () => {
    let capturedSystem = "";
    let capturedPrompt = "";
    mockExecuteStreamingGeneration.mockImplementationOnce(
      async (params: { system: string; prompt: string }) => {
        capturedSystem = params.system;
        capturedPrompt = params.prompt;
        return {
          text: Promise.resolve("## architecture\nSynchronized prose references."),
          usage: Promise.resolve({ inputTokens: 140, outputTokens: 50, totalTokens: 190 }),
          executedModelId: "google/gemini-4-argon",
        };
      },
    );

    const encTree: WorkspaceTreeEntry[] = [
      {
        fileId: "doc-arch",
        parentFolderId: null,
        title: "Architecture",
        relativePath: "docs/architecture.md",
        isFolder: false,
        isEncrypted: true,
        isAiExcluded: false,
        artifactRole: "document",
        etag: "etag-enc-7",
        version: 7,
        updatedAt: "2026-11-20T00:00:00.000Z",
      },
    ];
    const provider = createMockWorkspaceProvider({
      listWorkspaceTree: vi.fn(async () => encTree),
    });
    const { ctx, events } = createRuntimeContext(provider, {
      permissionMode: "full_auto",
    });

    const state = createInitialAgentGraphState({
      master_ledger: {
        dec_active: createDecisionNode("dec_active", {
          lifecycleStatus: "IN",
          topicSlug: "active_protocol",
          affectedSections: [{ fileId: "doc-arch", headingSlug: "architecture" }],
        }),
        dec_superseded: createDecisionNode("dec_superseded", {
          lifecycleStatus: "SUPERSEDED",
          topicSlug: "obsolete_protocol",
          affectedSections: [{ fileId: "doc-arch", headingSlug: "architecture" }],
        }),
        dec_deferred: createDecisionNode("dec_deferred", {
          lifecycleStatus: "STALE",
          topicSlug: "deferred_cache_sync",
          affectedSections: [{ fileId: "doc-cache", headingSlug: "ttl" }],
        }),
      },
      prose_ref_sync_targets: [
        { fileId: "doc-arch", headingSlug: "architecture", proseRefSyncOnly: true },
      ],
      deferredStaleDecisionIds: ["dec_active", "dec_deferred"],
    });

    const res = await rawWorkspaceMutatorNode(state, ctx);
    expect(res.status).toBe("COMPLETED");
    expect(capturedSystem).toContain("prose-reference synchronization");
    expect(capturedPrompt).toContain("proseRefSyncOnly");
    expect(capturedPrompt).toContain("dec_active");
    expect(capturedPrompt).not.toContain("dec_superseded");
    expect(res.usage).toEqual({
      inputTokens: 140,
      outputTokens: 50,
      executedModelId: "google/gemini-4-argon",
    });
    expect(res.stateDelta.messages?.[0].content).toContain("1 deferred STALE decision(s)");
    expect(res.stateDelta.messages?.[0].content).toContain("deferred_cache_sync");
    expect(res.stateDelta.messages?.[0].content).toContain("(doc-cache, ttl)");
    expect(res.stateDelta.messages?.[0].content).not.toContain("active_protocol");
    expect(events[0]).toMatchObject({
      type: "vault_file_commit_required",
      fileId: "doc-arch",
      expectedVersion: 7,
      expectedEtag: "etag-enc-7",
    });

    // Zero targets -> zero token usage and zero LLM calls
    const zeroRes = await rawWorkspaceMutatorNode(createInitialAgentGraphState(), ctx);
    expect(zeroRes.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });
});

describe("Cross-Contract Pipeline Handoff: Node 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 -> 8 (Real applyStateDelta)", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalJevKey = process.env.JEV_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetApiKeys.mockReturnValue([]);
    delete process.env.GEMINI_API_KEY;
    delete process.env.JEV_API_KEY;
    calibrationStore.resetWindow();
  });

  afterEach(() => {
    if (originalGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
    if (originalJevKey !== undefined) {
      process.env.JEV_API_KEY = originalJevKey;
    } else {
      delete process.env.JEV_API_KEY;
    }
  });

  it("propagates state cleanly across all 8 mutation-track canonical nodes including HITL suspend/resume, ledger commit, and section merge", async () => {
    mockExecuteStreamingGeneration.mockResolvedValueOnce({
      text: Promise.resolve("## architecture\nFinalized consensus specification."),
    });

    const provider = createMockWorkspaceProvider();
    const { ctx, events } = createRuntimeContext(provider, {
      permissionMode: "semi_auto",
    });

    // Prompt triggers insufficient_evidence in offline JEV mock so Node 5 produces UNRESOLVED -> Node 6 interrupts & resumes -> Node 7 -> Node 8!
    let state = createInitialAgentGraphState({
      user_request: {
        prompt: "Update architecture spec with low_grounding protocol choice",
        workspaceId: "ws-n678",
        turnId: "turn-e2e-32",
        targetFileIds: ["doc-arch"],
        permissionMode: "semi_auto",
        selectedSystem2ModelId: "google/gemini-3.8-flash",
      },
    });

    // Node 1: Intent & Scope Router
    const n1 = await intentAndScopeRouterNode(state, ctx);
    state = applyStateDelta(state, n1.stateDelta);
    expect(state.classified_intent).toBe("ARCHITECTURAL_MODIFICATION");

    // Node 2: Search Discovery (offline fallback inspects doc-arch#architecture)
    const n2 = await rawSearchDiscoveryNode(state, ctx);
    state = applyStateDelta(state, n2.stateDelta);
    expect(state.search_loop_count).toBe(1);
    expect(state.search_report.evidenceItems[0]).toMatchObject({
      fileId: "doc-arch",
      headingSlug: "architecture",
    });

    // Node 3: Assumption Extractor (offline fallback extracts assumption touching doc-arch#architecture)
    const n3 = await rawAssumptionExtractorNode(state, ctx);
    state = applyStateDelta(state, n3.stateDelta);
    expect(state.assumptions).toHaveLength(1);
    const extractedId = state.assumptions[0].assumptionId;

    // Node 4: Conflict & Weight Gate
    const n4 = await rawConflictAndWeightGateNode(state, ctx);
    state = applyStateDelta(state, n4.stateDelta);
    expect(state.question_queue).toBeNull();

    // Node 5: JEV Conformal Scorer -> classifies UNRESOLVED (low_grounding)
    const n5 = await rawJevConformalScorerNode(state, ctx);
    state = applyStateDelta(state, n5.stateDelta);
    expect(state.scored_decisions).toHaveLength(1);
    expect(state.unresolved_ledger).toHaveLength(1);

    // Node 6 (Entry): Interrupts for HITL clarification
    const n6Interrupt = await hitlClarificationNode(state, ctx);
    expect(n6Interrupt.status).toBe("INTERRUPTED");
    state = applyStateDelta(state, n6Interrupt.stateDelta);
    const offeredOptionKey =
      state.question_queue!.questions[0].options[0].optionKey;

    // Node 6 (Resume): User selects offered option
    state = applyStateDelta(state, {
      clarification_answers: {
        answers: [
          {
            questionId: extractedId,
            selectedOptionKey: offeredOptionKey,
          },
        ],
      },
    });
    const n6Resume = await hitlClarificationNode(state, ctx);
    expect(n6Resume.status).toBe("COMPLETED");
    state = applyStateDelta(state, n6Resume.stateDelta);
    expect(state.unresolved_ledger).toEqual([]);
    expect(state.scored_decisions[0].provenance).toBe("USER_EXPLICIT_HITL");

    // Node 7: Ledger Commit -> persists to decisions.ledger.json & populates invalidation_map
    const n7 = await ledgerCommitNode(state, ctx);
    state = applyStateDelta(state, n7.stateDelta);
    expect(provider.writeDecisionLedger).toHaveBeenCalledTimes(1);
    expect(state.master_ledger[extractedId]?.provenance).toBe(
      "USER_EXPLICIT_HITL",
    );
    expect(state.invalidation_map[extractedId]).toEqual([
      { fileId: "doc-arch", headingSlug: "architecture" },
    ]);

    // Node 8: Workspace Mutator -> merges section, emits file_mutated, clears invalidation_map
    const n8 = await rawWorkspaceMutatorNode(state, ctx);
    state = applyStateDelta(state, n8.stateDelta);
    expect(provider.mergeSectionThreeWay).toHaveBeenCalledTimes(1);
    expect(state.invalidation_map).toEqual({});
    expect(events).toContainEqual({
      type: "file_mutated",
      fileId: "doc-arch",
      relativePath: "docs/architecture.md",
      action: "updated",
    });
  });
});
