/**
 * Test Suite: Canonical Nodes 3, 4 & 5 — Assumption Extraction, Conflict/Anti-Domino Gate & JEV Conformal Scorer (Wave 3.2)
 *
 * Verifies ADR-010, ADR-013, ADR-014 & SRS-01 §3.1, §4.3, §5 across real internal seams:
 * - Node 3 (`rawAssumptionExtractorNode`): `intentType`, 3-4 neutral options (`NeutralOptionSchema`, zero `rationaleAndPremises`),
 *   merging tool-discovered decision IDs with `retrieveCandidatePriorDecisions`, and offline fallback
 * - Node 4 (`conflictAndWeightGateNode`): Anti-Domino Gate verdicts (`CONSTRAINED_BY_PRIOR`, `ESCALATE_TO_HITL`, `LOCALIZED_OVERRIDE`),
 *   `question_queue` blast-radius escalation, `resolveATMSCascadeBFS`, and `computeMinimalSectionInvalidationMap`
 * - Node 5 (`rawJevConformalScorerNode` — `BUG-01` fix): filtering `constrainedByPrior`, RAM `vault_ref://` evidence grounding,
 *   post-adjudication rationale synthesis, `scored_decisions` + `unresolved_ledger` population, and conservative provenance invariant
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  rawAssumptionExtractorNode,
  rawConflictAndWeightGateNode,
  conflictAndWeightGateNode,
  evaluatePreCommitCycleGuard,
  type AnalyzedAssumptionItem,
} from "@/core/agent/nodes/assumption-and-linker-nodes";
import { rawJevConformalScorerNode } from "@/core/agent/nodes/jev-scoring-nodes";
import {
  applyStateDelta,
  createInitialAgentGraphState,
} from "@/core/agent/state";
import type { AgentRuntimeContext } from "@/core/agent/engine/runner";
import type { DecisionGraphNode } from "@/core/agent/atms/dag";
import type { IWorkspaceProvider } from "@/core/workspace/provider";
import { calibrationStore } from "@/lib/jev/calibration-store";
import {
  DEFAULT_ARABIC_PRIMARY_MODEL,
  type GroundedDecisionEvaluationRequestItem,
  type SystemOnePass1BatchResult,
  type SystemOnePass1RawItem,
  type SystemOnePass2BatchResult,
  type SystemOnePass2Target,
  type SystemOneSharedContextRequest,
  type SystemOneSharedContextResult,
} from "@/lib/jev/client";
import { MeteringServiceUnavailableError } from "@/lib/metering/lua-scripts";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
} from "@/lib/vault/ephemeral-memory-map";

const mockExecuteStructuredGeneration = vi.hoisted(() => vi.fn());
const mockGetApiKeys = vi.hoisted(() => vi.fn<() => string[]>());
const {
  mockEvaluateSharedContextPredicates,
  mockEvaluateDecisionsPass1,
  mockEvaluateComparativePass2,
} = vi.hoisted(() => ({
  mockEvaluateSharedContextPredicates: vi.fn<
    (
      request: SystemOneSharedContextRequest,
      options?: { readonly abortSignal?: AbortSignal },
    ) => Promise<SystemOneSharedContextResult>
  >(),
  mockEvaluateDecisionsPass1: vi.fn<
    (
      items: readonly GroundedDecisionEvaluationRequestItem[],
      options?: { readonly abortSignal?: AbortSignal },
    ) => Promise<SystemOnePass1BatchResult>
  >(),
  mockEvaluateComparativePass2: vi.fn<
    (
      targets: readonly SystemOnePass2Target[],
      options?: { readonly abortSignal?: AbortSignal },
    ) => Promise<SystemOnePass2BatchResult>
  >(),
}));

vi.mock("@/lib/ai/client", () => ({
  executeStructuredGeneration: mockExecuteStructuredGeneration,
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
        evaluateDecisionsPass1: (
          items: readonly GroundedDecisionEvaluationRequestItem[],
          options?: { readonly abortSignal?: AbortSignal },
        ) => {
          if (mockEvaluateDecisionsPass1.getMockImplementation()) {
            return mockEvaluateDecisionsPass1(items, options);
          }
          return realProvider.evaluateDecisionsPass1(items, options);
        },
        evaluateComparativePass2: (
          targets: readonly SystemOnePass2Target[],
          options?: { readonly abortSignal?: AbortSignal },
        ) => {
          if (mockEvaluateComparativePass2.getMockImplementation()) {
            return mockEvaluateComparativePass2(targets, options);
          }
          return realProvider.evaluateComparativePass2(targets, options);
        },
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
    questionPrompt: `Prior decision prompt for ${decisionId}`,
    conceptTags: ["data_modeling", "system_architecture"],
    selectedOptionKey: "postgres_neon",
    selectionRationale: "ACID relational store",
    runnerUpOptionKey: "sqlite_local",
    evaluatedAlternatives: [
      {
        optionKey: "postgres_neon",
        neutralSummary: "PostgreSQL on Neon",
        rationaleAndPremises: "Strong consistency",
      },
    ],
    status: "APPROVED_DIRECT",
    lifecycleStatus: "IN",
    impactTier: "CORE_ARCHITECTURAL",
    isLoadBearing: true,
    provenance: "USER_EXPLICIT_HITL",
    couplingLevel: 1.8,
    rollbackCost: 1.8,
    dependsOn: [],
    dependedBy: [],
    affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
    ...overrides,
  };
}

function createRuntimeContext(
  overrides: Partial<AgentRuntimeContext> = {},
): AgentRuntimeContext {
  return {
    userId: "user-n345",
    workspaceId: "ws-n345",
    threadId: "thread-n345",
    turnId: "turn-n345",
    permissionMode: "safe",
    selectedSystem2ModelId: "google/gemini-3.8-flash",
    workspaceProvider: {} as IWorkspaceProvider,
    ephemeralVaultPayloads: new Map(),
    liveDocumentSnapshots: new Map(),
    emitSseEvent: () => {},
    abortSignal: new AbortController().signal,
    ...overrides,
  };
}

describe("Node 3: assumption_extractor_node (assumption-and-linker-nodes.ts)", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetApiKeys.mockReturnValue([]);
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    if (originalGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
  });

  it("extracts neutral options with intentType via executeStructuredGeneration and merges tool-discovered & retrieved candidateDecisionIds", async () => {
    mockGetApiKeys.mockReturnValue(["test-gemini-key"]);
    mockExecuteStructuredGeneration.mockResolvedValueOnce({
      object: {
        assumptions: [
          {
            assumptionId: "asmp_cache_1",
            statement: "Introduce Redis read-through cache for workspace trees",
            intentType: "DIRECT_USER_INSTRUCTION",
            conceptTags: ["caching_strategy"],
            affectedSections: [{ fileId: "doc-cache", headingSlug: "redis" }],
            dependsOn: [],
            options: [
              {
                optionKey: "upstash_redis",
                neutralSummary: "Serverless Upstash Redis HTTP cache",
                technicalConstraints: ["Network hop per lookup"],
              },
              {
                optionKey: "local_lru",
                neutralSummary: "In-process LRU memory cache",
                technicalConstraints: ["Per-instance cache divergence"],
              },
              {
                optionKey: "no_cache",
                neutralSummary: "Direct database reads without cache tier",
                technicalConstraints: ["Higher Postgres read load"],
              },
            ],
          },
        ],
      },
      usage: { inputTokens: 210, outputTokens: 65, totalTokens: 275 },
      executedModelId: "google/gemini-4-argon",
    });

    const toolDiscoveredNode = createDecisionNode("dec_tool_found", {
      conceptTags: ["security_architecture"],
      affectedSections: [{ fileId: "doc-other", headingSlug: "other" }],
    });
    const tagMatchedNode = createDecisionNode("dec_cache_prior", {
      conceptTags: ["caching_strategy"],
      affectedSections: [{ fileId: "doc-cache", headingSlug: "redis" }],
    });

    const state = createInitialAgentGraphState({
      user_request: {
        prompt: "Add Redis read-through caching",
        workspaceId: "ws-n345",
        turnId: "turn-n3",
        targetFileIds: ["doc-cache"],
        permissionMode: "safe",
        selectedSystem2ModelId: "google/gemini-4-argon",
      },
      search_report: {
        evidenceItems: [
          {
            fileId: "doc-cache",
            headingSlug: "redis",
            breadcrumb: ["Cache", "Redis"],
            textExcerpt: "Related to prior decision dec_tool_found.",
          },
        ],
        inspectedPaths: ["doc-cache#redis"],
        summary: "Found reference to dec_tool_found",
      },
      master_ledger: {
        dec_tool_found: toolDiscoveredNode,
        dec_cache_prior: tagMatchedNode,
      },
    });

    const res = await rawAssumptionExtractorNode(
      state,
      createRuntimeContext({ selectedSystem2ModelId: "google/gemini-4-argon" }),
    );
    expect(res.status).toBe("COMPLETED");
    expect(mockExecuteStructuredGeneration).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: "google/gemini-4-argon" }),
    );

    const extracted = (res.stateDelta.assumptions ?? []) as AnalyzedAssumptionItem[];
    expect(extracted).toHaveLength(1);
    expect(extracted[0].assumptionId).toBe("asmp_cache_1");
    expect(extracted[0].intentType).toBe("DIRECT_USER_INSTRUCTION");
    expect(extracted[0].neutralOptions).toHaveLength(3);
    expect(extracted[0].neutralOptions?.[0].optionKey).toBe("upstash_redis");
    for (const opt of extracted[0].neutralOptions ?? []) {
      expect("rationaleAndPremises" in opt).toBe(false);
    }
    expect(res.usage).toEqual({
      inputTokens: 210,
      outputTokens: 65,
      executedModelId: "google/gemini-4-argon",
    });
    // Merged both tool-discovered (`dec_tool_found`) and retriever-matched (`dec_cache_prior`)
    expect(extracted[0].candidateDecisionIds).toContain("dec_tool_found");
    expect(extracted[0].candidateDecisionIds).toContain("dec_cache_prior");
  });

  it("falls back to deterministic DIRECT_USER_INSTRUCTION assumption with 3 neutral options when offline", async () => {
    const state = createInitialAgentGraphState({
      user_request: {
        prompt: "Add rate limiting middleware",
        workspaceId: "ws-n345",
        turnId: "turn-offline",
        targetFileIds: ["doc-api"],
        permissionMode: "safe",
        selectedSystem2ModelId: "google/gemini-3.8-flash",
      },
      search_report: {
        evidenceItems: [
          {
            fileId: "doc-api",
            headingSlug: "middleware",
            breadcrumb: ["API", "Middleware"],
            textExcerpt: "Hono request pipeline",
          },
        ],
        inspectedPaths: ["doc-api#middleware"],
        summary: "Found API middleware",
      },
    });

    const res = await rawAssumptionExtractorNode(state, createRuntimeContext());
    const extracted = (res.stateDelta.assumptions ?? []) as AnalyzedAssumptionItem[];
    expect(extracted).toHaveLength(1);
    expect(extracted[0].intentType).toBe("DIRECT_USER_INSTRUCTION");
    expect(extracted[0].neutralOptions).toHaveLength(3);
    expect(extracted[0].affectedSections).toEqual([
      { fileId: "doc-api", headingSlug: "middleware" },
    ]);
  });

  it("executes Bounded Regeneration Mode for stale_regeneration_queue, clears queue, sets bypassRelationalLinkingForStaleChild=true, redacts nogood principles, and fails closed outside NODE_ENV=test", async () => {
    const parentNode = createDecisionNode("dec_parent_new", {
      selectedOptionKey: "sqlite_local",
      selectionRationale: "Switched to embedded SQLite",
    });
    const staleChild = createDecisionNode("dec_stale_child", {
      lifecycleStatus: "STALE",
      questionPrompt: "Select connection pooling layer",
      dependsOn: ["dec_parent_new"],
      selectedOptionKey: "pgbouncer",
    });

    mockGetApiKeys.mockReturnValue(["test-gemini-key"]);
    let capturedPrompt = "";
    mockExecuteStructuredGeneration.mockImplementationOnce(
      async (params: { prompt: string }) => {
        capturedPrompt = params.prompt;
        return {
          object: {
            regenerated: [
              {
                decisionId: "dec_stale_child",
                options: [
                  {
                    optionKey: "single_writer_queue",
                    neutralSummary: "Serialized single-writer SQLite queue",
                    technicalConstraints: ["One write transaction at a time"],
                  },
                  {
                    optionKey: "wal_read_pool",
                    neutralSummary: "WAL mode with concurrent reader pool",
                    technicalConstraints: ["Local filesystem WAL checkpointing"],
                  },
                  {
                    optionKey: "in_process_direct",
                    neutralSummary: "Direct synchronous driver calls",
                    technicalConstraints: ["Zero pooling overhead"],
                  },
                ],
              },
            ],
          },
          usage: { inputTokens: 150, outputTokens: 55, totalTokens: 205 },
          executedModelId: "google/gemini-4-argon",
        };
      },
    );

    await runWithEphemeralVaultScope(async () => {
      storeEphemeralVaultSection("doc-sec", "secret", "VaultTopSecretAlpha");

      const state = createInitialAgentGraphState({
        stale_regeneration_queue: ["dec_stale_child"],
        master_ledger: {
          dec_parent_new: parentNode,
          dec_stale_child: staleChild,
        },
        nogoods: [
          {
            nogoodId: "ng_pool",
            conflictingAssignments: [
              { decisionId: "dec_stale_child", optionKey: "pgbouncer" },
              { decisionId: "dec_parent_new", optionKey: "sqlite_local" },
            ],
            conflictPrinciple: "PgBouncer incompatible with VaultTopSecretAlpha SQLite",
            conceptTags: ["data_modeling"],
            status: "ACTIVE",
            source: "VERIFIED_RELATIONAL_CONFLICT",
            confidence: 0.94,
            rationale: "Protocol mismatch",
            createdAt: "2026-11-20T00:00:00.000Z",
          },
        ],
      });

      const res = await rawAssumptionExtractorNode(
        state,
        createRuntimeContext({ selectedSystem2ModelId: "google/gemini-4-argon" }),
      );
      expect(res.status).toBe("COMPLETED");
      expect(res.stateDelta.stale_regeneration_queue).toEqual([]);
      expect(res.stateDelta.bypassRelationalLinkingForStaleChild).toBe(true);
      expect(res.stateDelta.assumptions).toHaveLength(1);
      expect(res.stateDelta.assumptions?.[0].revalidationOrigin).toBe("ATMS_STALE_RESCORE");
      expect(res.stateDelta.assumptions?.[0].neutralOptions?.map((o) => o.optionKey)).toEqual([
        "single_writer_queue",
        "wal_read_pool",
        "in_process_direct",
      ]);
      expect(res.usage).toEqual({
        inputTokens: 150,
        outputTokens: 55,
        executedModelId: "google/gemini-4-argon",
      });
      // Active nogood principle injected into prompt without leaking vault plaintext
      expect(capturedPrompt).toContain("PgBouncer incompatible");
      expect(capturedPrompt).not.toContain("VaultTopSecretAlpha");
    });

    // Fail-closed outside NODE_ENV === "test" when API keys are missing
    mockGetApiKeys.mockReturnValue([]);
    const originalNodeEnv = process.env.NODE_ENV;
    try {
      (process.env as { NODE_ENV?: string }).NODE_ENV = "production";
      await expect(
        rawAssumptionExtractorNode(
          createInitialAgentGraphState({
            user_request: {
              prompt: "Add rate limiting",
              workspaceId: "ws-n345",
              turnId: "turn-fc3",
              targetFileIds: [],
              permissionMode: "safe",
              selectedSystem2ModelId: "google/gemini-3.8-flash",
            },
          }),
          createRuntimeContext(),
        ),
      ).rejects.toThrow(/failed closed/i);
    } finally {
      (process.env as { NODE_ENV?: string }).NODE_ENV = originalNodeEnv;
    }
  });
});

describe("Node 4: conflict_and_weight_gate_node (Anti-Domino Gate & ATMS Cascade)", () => {
  const originalJevKey = process.env.JEV_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    mockEvaluateSharedContextPredicates.mockReset();
    delete process.env.JEV_API_KEY;
  });

  afterEach(() => {
    if (originalJevKey !== undefined) {
      process.env.JEV_API_KEY = originalJevKey;
    } else {
      delete process.env.JEV_API_KEY;
    }
  });

  it("shields CORE/HITL prior decision against INFERRED_COLLATERAL_ASSUMPTION via CONSTRAINED_BY_PRIOR", async () => {
    const corePrior = createDecisionNode("dec_core_db", {
      impactTier: "CORE_ARCHITECTURAL",
      provenance: "USER_EXPLICIT_HITL",
      conceptTags: ["data_modeling"],
      affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
    });

    // Statement includes "override" so offline JEV relational linker classifies REOPENS_OR_OVERRIDES
    const collateralOverride: AnalyzedAssumptionItem = {
      assumptionId: "asmp_collateral",
      statement: "Override storage engine to flat JSON files for convenience",
      intentType: "INFERRED_COLLATERAL_ASSUMPTION",
      conceptTags: ["data_modeling"],
      affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
      dependsOn: [],
    };

    const state = createInitialAgentGraphState({
      assumptions: [collateralOverride],
      master_ledger: { dec_core_db: corePrior },
    });

    const res = await rawConflictAndWeightGateNode(state, createRuntimeContext());
    const nextState = applyStateDelta(state, res.stateDelta);

    const updatedAsmp = nextState.assumptions.find(
      (a) => a.assumptionId === "asmp_collateral",
    ) as AnalyzedAssumptionItem | undefined;
    expect(updatedAsmp?.constrainedByPrior).toBe(true);
    expect(nextState.governing_constraints.map((n) => n.decisionId)).toEqual([
      "dec_core_db",
    ]);
    expect(nextState.master_ledger.dec_core_db).toBeDefined();
    expect(nextState.question_queue).toBeNull();
  });

  it("escalates DIRECT_USER_INSTRUCTION overriding a heavy/dependent decision to question_queue (ESCALATE_TO_HITL) with blast-radius count", async () => {
    const corePrior = createDecisionNode("dec_auth_root", {
      impactTier: "CORE_ARCHITECTURAL",
      provenance: "USER_EXPLICIT_HITL",
      conceptTags: ["authentication"],
      dependedBy: ["dec_session_child"],
      affectedSections: [{ fileId: "doc-auth", headingSlug: "tokens" }],
    });
    const childDep = createDecisionNode("dec_session_child", {
      dependsOn: ["dec_auth_root"],
      dependedBy: ["dec_ui_grandchild"],
      conceptTags: ["authentication"],
      affectedSections: [{ fileId: "doc-auth", headingSlug: "sessions" }],
    });
    const grandChildDep = createDecisionNode("dec_ui_grandchild", {
      dependsOn: ["dec_session_child"],
      conceptTags: ["ui_ux"],
      affectedSections: [{ fileId: "doc-ui", headingSlug: "login" }],
    });

    const directOverride: AnalyzedAssumptionItem = {
      assumptionId: "asmp_user_override",
      statement: "Override authentication tokens to opaque session IDs",
      intentType: "DIRECT_USER_INSTRUCTION",
      conceptTags: ["authentication"],
      affectedSections: [{ fileId: "doc-auth", headingSlug: "tokens" }],
      dependsOn: [],
    };

    const state = createInitialAgentGraphState({
      assumptions: [directOverride],
      master_ledger: {
        dec_auth_root: corePrior,
        dec_session_child: childDep,
        dec_ui_grandchild: grandChildDep,
      },
    });

    mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
      results: [
        {
          pairOrDecisionId: "asmp_user_override:dec_auth_root",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          relationType: "REOPENS_OR_OVERRIDES",
          relationConfidence: 0.94,
          justification: "Direct user override of auth token mechanism",
          isExplicitUserOverrideRequest: 0.92,
          isIrreconcilableContradiction: 0.93,
        },
      ],
      failedChunks: [],
      usage: [
        {
          modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          inputTokens: 250,
          cachedInputTokens: 0,
          outputTokens: 0,
          latencyMs: 5,
          questionCount: 5,
        },
      ],
    });

    const res = await rawConflictAndWeightGateNode(state, createRuntimeContext());
    const nextState = applyStateDelta(state, res.stateDelta);

    expect(nextState.question_queue).not.toBeNull();
    const q = nextState.question_queue!.questions.find(
      (item) => item.questionId === "antidomino_dec_auth_root",
    );
    expect(q).toBeDefined();
    expect(q?.options.map((o) => o.optionKey)).toEqual([
      "preserve_prior",
      "confirm_override",
    ]);
    expect(q?.conflictingAssumptionIds).toEqual(["asmp_user_override"]);
    expect(q?.isOverridePrompt).toBe(true);
    // Must report both direct + indirect dependents (2 transitive dependents)
    expect(q?.contextExplanation).toContain("2 dependent decision(s)");
    // Irreconcilable contradiction >= 0.90 admits VERIFIED_RELATIONAL_CONFLICT nogood
    expect(res.stateDelta.pending_nogood_mutations).toHaveLength(1);
    expect(res.stateDelta.pending_nogood_mutations?.[0].source).toBe(
      "VERIFIED_RELATIONAL_CONFLICT",
    );
  });

  it("admits non-overwriting VERIFIED_RELATIONAL_CONFLICT nogoods for ALL neutralOptions optionKeys on irreconcilable contradiction >= 0.90", async () => {
    const priorNode = createDecisionNode("dec_prior_db", {
      impactTier: "CORE_ARCHITECTURAL",
      isLoadBearing: true,
      selectedOptionKey: "postgres_primary",
      conceptTags: ["database"],
      affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
    });

    const multiOptionAssumption: AnalyzedAssumptionItem = {
      assumptionId: "asmp_multi_opt",
      statement: "Adopt a schema-less storage paradigm",
      intentType: "DIRECT_USER_INSTRUCTION",
      conceptTags: ["database"],
      affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
      dependsOn: [],
      neutralOptions: [
        { optionKey: "mongo_atlas", neutralSummary: "MongoDB Atlas", technicalConstraints: [] },
        { optionKey: "dynamodb", neutralSummary: "AWS DynamoDB", technicalConstraints: [] },
        { optionKey: "couchdb", neutralSummary: "Apache CouchDB", technicalConstraints: [] },
      ],
    };

    const state = createInitialAgentGraphState({
      assumptions: [multiOptionAssumption],
      master_ledger: { dec_prior_db: priorNode },
    });

    mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
      results: [
        {
          pairOrDecisionId: "asmp_multi_opt:dec_prior_db",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          relationType: "INDEPENDENT",
          relationConfidence: 0.72,
          justification: "Schema-less storage conflicts with relational PostgreSQL constraint",
          isIrreconcilableContradiction: 0.95,
        },
      ],
      failedChunks: [],
      usage: [
        {
          modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          inputTokens: 190,
          cachedInputTokens: 0,
          outputTokens: 0,
          latencyMs: 6,
          questionCount: 4,
        },
      ],
    });

    const res = await rawConflictAndWeightGateNode(state, createRuntimeContext());
    const nextState = applyStateDelta(state, res.stateDelta);

    const expectedOptionKeys = ["mongo_atlas", "dynamodb", "couchdb"];
    expect(res.stateDelta.pending_nogood_mutations).toHaveLength(3);
    for (const optKey of expectedOptionKeys) {
      const matching = nextState.nogoods.find(
        (ng) => ng.nogoodId === `nogood_asmp_multi_opt_${optKey}_dec_prior_db`,
      );
      expect(matching).toBeDefined();
      expect(matching?.status).toBe("ACTIVE");
      expect(matching?.source).toBe("VERIFIED_RELATIONAL_CONFLICT");
      expect(matching?.conflictingAssignments).toEqual([
        { decisionId: "asmp_multi_opt", optionKey: optKey },
        { decisionId: "dec_prior_db", optionKey: "postgres_primary" },
      ]);
    }
    expect(nextState.nogoods).toHaveLength(3);
  });

  it("permits LOCALIZED_OVERRIDE on low-weight isolated peripheral decision and populates minimal invalidation_map", async () => {
    const lowPeripheral = createDecisionNode("dec_periph_fmt", {
      impactTier: "PERIPHERAL",
      isLoadBearing: false,
      provenance: undefined,
      couplingLevel: 0.2,
      rollbackCost: 0.2, // W = 14 (< 25, 0 dependents)
      conceptTags: ["documentation"],
      affectedSections: [{ fileId: "doc-style", headingSlug: "formatting" }],
    });

    const localizedOverride: AnalyzedAssumptionItem = {
      assumptionId: "asmp_local_fmt",
      statement: "Override formatting style to 2-space indentation",
      intentType: "DIRECT_USER_INSTRUCTION",
      conceptTags: ["documentation"],
      affectedSections: [{ fileId: "doc-style", headingSlug: "formatting" }],
      dependsOn: [],
    };

    const state = createInitialAgentGraphState({
      assumptions: [localizedOverride],
      master_ledger: { dec_periph_fmt: lowPeripheral },
    });

    const res = await rawConflictAndWeightGateNode(state, createRuntimeContext());
    // Non-destructive Mark-Stale in Node 4's updatedLedger delta AND preserved across real applyStateDelta
    expect(res.stateDelta.master_ledger?.dec_periph_fmt?.lifecycleStatus).toBe("STALE");
    expect(res.stateDelta.replaceMasterLedger).toBe(true);
    const nextState = applyStateDelta(state, res.stateDelta);
    expect(nextState.master_ledger.dec_periph_fmt?.lifecycleStatus).toBe("STALE");
    expect(nextState.invalidation_map.dec_periph_fmt).toEqual([
      { fileId: "doc-style", headingSlug: "formatting" },
    ]);
    expect(nextState.question_queue).toBeNull();
    // Localized override stamps reopenedFromDecisionId onto matching assumption
    const stamped = nextState.assumptions.find((a) => a.assumptionId === "asmp_local_fmt");
    expect(stamped?.reopenedFromDecisionId).toBe("dec_periph_fmt");
  });

  it("enforces evaluatePreCommitCycleGuard (soft downgrade vs ESCALATE_CYCLE_HITL), AMBIGUITY_GUARD [0.45, 0.70), G04_EVIDENCE_GAP, and fail-closed metered wrapper", async () => {
    const nodeA = createDecisionNode("dec_a", {
      impactTier: "CORE_ARCHITECTURAL",
      dependsOn: ["dec_b"],
    });
    const nodeB = createDecisionNode("dec_b", {
      impactTier: "CORE_ARCHITECTURAL",
      dependsOn: [],
    });

    // 1. Direct evaluatePreCommitCycleGuard: soft downgrade for non-core or soft alignment cycle
    const softGuard = evaluatePreCommitCycleGuard({
      sourceId: "dec_b",
      targetId: "dec_a",
      relation: "DEPENDS_ON",
      proposedEdgeStrength: "SOFT_ALIGNMENT",
      confidence: 0.9,
      justification: "Soft cyclic link",
      isSourceCoreArchitectural: false,
      masterLedger: { dec_a: nodeA, dec_b: nodeB },
      pendingStructuralEdges: [],
      nowIso: "2026-11-20T00:00:00.000Z",
    });
    expect(softGuard.outcome).toBe("DOWNGRADED_TO_SOFT_ALIGNMENT");
    expect(softGuard.downgradedEdge?.cycleGuardDowngraded).toBe(true);
    expect(softGuard.downgradedEdge?.source).toBe("CYCLE_GUARD_DOWNGRADE");

    // 2. Irreconcilable HARD_PREREQUISITE CORE cycle >= 0.85 -> ESCALATE_CYCLE_HITL
    const hardGuard = evaluatePreCommitCycleGuard({
      sourceId: "dec_b",
      targetId: "dec_a",
      relation: "DEPENDS_ON",
      proposedEdgeStrength: "HARD_PREREQUISITE",
      confidence: 0.92,
      justification: "Hard core cycle",
      isSourceCoreArchitectural: true,
      masterLedger: { dec_a: nodeA, dec_b: nodeB },
      pendingStructuralEdges: [],
      nowIso: "2026-11-20T00:00:00.000Z",
    });
    expect(hardGuard.outcome).toBe("ESCALATE_CYCLE_HITL");
    expect(hardGuard.cyclePath).toEqual(["dec_b", "dec_a", "dec_b"]);

    // 3. Node 4 runtime: AMBIGUITY_GUARD ([0.45, 0.70) on heavy prior) + G04_EVIDENCE_GAP when unread file exists
    const heavyPrior = createDecisionNode("dec_heavy", {
      impactTier: "CORE_ARCHITECTURAL",
      isLoadBearing: true,
      conceptTags: ["security_architecture"],
    });
    mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
      results: [
        {
          pairOrDecisionId: "asmp_ambig:dec_heavy",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          relationType: "REOPENS_OR_OVERRIDES",
          relationConfidence: 0.58,
          justification: "Ambiguous overlap in [0.45, 0.70)",
        },
      ],
      failedChunks: [],
      usage: [],
    });

    const ambigRes = await rawConflictAndWeightGateNode(
      createInitialAgentGraphState({
        assumptions: [
          {
            assumptionId: "asmp_ambig",
            statement: "Adjust token expiration",
            intentType: "INFERRED_COLLATERAL_ASSUMPTION",
            conceptTags: ["security_architecture"],
            affectedSections: [{ fileId: "doc-unread", headingSlug: "tokens" }],
            dependsOn: [],
          },
        ],
        master_ledger: { dec_heavy: heavyPrior },
      }),
      createRuntimeContext(),
    );
    expect(ambigRes.stateDelta.question_queue?.questions[0]?.questionId).toBe(
      "antidomino_dec_heavy",
    );
    expect(ambigRes.stateDelta.governing_constraints?.map((g) => g.decisionId)).toContain(
      "dec_heavy",
    );

    // 4. G04_EVIDENCE_GAP when no escalations and affectedSection fileId is missing from evidenceItems
    mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
      results: [
        {
          pairOrDecisionId: "asmp_gap:dec_heavy",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          relationType: "INDEPENDENT",
          relationConfidence: 0.9,
        },
      ],
      failedChunks: [],
      usage: [],
    });
    const gapRes = await rawConflictAndWeightGateNode(
      createInitialAgentGraphState({
        search_loop_count: 1,
        search_report: {
          evidenceItems: [
            {
              fileId: "doc-read",
              headingSlug: "intro",
              breadcrumb: ["Intro"],
              textExcerpt: "Read content",
              evidenceKind: "section_body",
            },
          ],
          inspectedPaths: ["doc-read#intro"],
          summary: "Inspected doc-read",
        },
        assumptions: [
          {
            assumptionId: "asmp_gap",
            statement: "Touch unread section",
            intentType: "DIRECT_USER_INSTRUCTION",
            conceptTags: ["security_architecture"],
            affectedSections: [{ fileId: "doc-unread", headingSlug: "sec" }],
            dependsOn: [],
          },
        ],
        master_ledger: { dec_heavy: heavyPrior },
      }),
      createRuntimeContext(),
    );
    expect(gapRes.stateDelta.searchLoopOrigin).toBe("G04_EVIDENCE_GAP");

    // 5. Metered conflictAndWeightGateNode wrapper enforces fail-closed MeteringServiceUnavailableError without Redis
    await expect(
      conflictAndWeightGateNode(
        createInitialAgentGraphState({ assumptions: [] }),
        createRuntimeContext(),
      ),
    ).rejects.toBeInstanceOf(MeteringServiceUnavailableError);
  });
});

describe("Node 5: jev_conformal_scorer_node (jev-scoring-nodes.ts — BUG-01 & Epistemic Grounding)", () => {
  const originalJevKey = process.env.JEV_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    mockEvaluateDecisionsPass1.mockReset();
    mockEvaluateComparativePass2.mockReset();
    delete process.env.JEV_API_KEY;
    calibrationStore.resetWindow();
  });

  afterEach(() => {
    if (originalJevKey !== undefined) {
      process.env.JEV_API_KEY = originalJevKey;
    } else {
      delete process.env.JEV_API_KEY;
    }
  });

  it("skips constrainedByPrior assumptions, grounds evaluation in RAM-dereferenced vault evidence & governing constraints, and populates scored_decisions + unresolved_ledger (BUG-01)", async () => {
    await runWithEphemeralVaultScope(async () => {
      const vaultPtr = storeEphemeralVaultSection(
        "doc-secret",
        "compliance",
        "Strict zero-knowledge compliance rule",
      );

      const state = createInitialAgentGraphState({
        assumptions: [
          {
            assumptionId: "asmp_blocked",
            statement: "Blocked collateral assumption",
            intentType: "INFERRED_COLLATERAL_ASSUMPTION",
            conceptTags: ["system_architecture"],
            affectedSections: [],
            dependsOn: [],
            constrainedByPrior: true,
          } as AnalyzedAssumptionItem,
          {
            assumptionId: "asmp_clear_win",
            statement: "Select zero-knowledge checkpoint cipher",
            intentType: "DIRECT_USER_INSTRUCTION",
            conceptTags: ["security_cryptography"],
            affectedSections: [{ fileId: "doc-secret", headingSlug: "compliance" }],
            dependsOn: ["dec_prior_zk"],
          },
          {
            assumptionId: "asmp_abstain_low_grounding",
            statement: "Decision with insufficient_evidence requiring abstention",
            intentType: "DIRECT_USER_INSTRUCTION",
            conceptTags: ["system_architecture"],
            affectedSections: [{ fileId: "doc-secret", headingSlug: "compliance" }],
            dependsOn: [],
          },
        ],
        search_report: {
          evidenceItems: [
            {
              fileId: "doc-secret",
              headingSlug: "compliance",
              breadcrumb: ["Security", "Compliance"],
              textExcerpt: vaultPtr,
              vaultRef: vaultPtr,
            },
          ],
          inspectedPaths: ["doc-secret#compliance"],
          summary: "Compliance section inspected",
        },
        governing_constraints: [
          createDecisionNode("dec_prior_zk", {
            topicSlug: "zk_baseline",
            changeWeight: { total: 85, structural: 45, provenance: 25, topology: 12, surface: 3 },
          }),
        ],
      });

      const res = await rawJevConformalScorerNode(state, createRuntimeContext());
      const nextState = applyStateDelta(state, res.stateDelta);

      // Constrained assumption was skipped; 2 open assumptions scored
      expect(nextState.scored_decisions).toHaveLength(2);
      expect(
        nextState.scored_decisions.find((d) => d.decisionId === "asmp_blocked"),
      ).toBeUndefined();

      const clearWin = nextState.scored_decisions.find(
        (d) => d.decisionId === "asmp_clear_win",
      );
      expect(clearWin?.status).toBe("APPROVED_DIRECT");
      expect(String(clearWin?.selectionRationale)).toContain(
        "Evidence: [doc-secret#compliance].",
      );
      expect(String(clearWin?.selectionRationale)).toContain(
        "Prior governing decisions: [dec_prior_zk].",
      );

      // Unresolved item recorded in unresolved_ledger (BUG-01)
      expect(nextState.unresolved_ledger).toHaveLength(1);
      expect(nextState.unresolved_ledger[0].decisionId).toBe(
        "asmp_abstain_low_grounding",
      );
    });
  });

  it("ADR-014 / SRS-01 §5.1 invariant: APPROVED_CONSERVATIVE decision is stamped SYSTEM1_CONSERVATIVE and NEVER SYSTEM1_PRIMARY_DIRECT / legacy SYSTEM1_DIRECT_APS", async () => {
    // Use HTTP boundary stub returning calibrated SystemOneProvider Pass-1 marginals that
    // deterministically classify as APPROVED_CONSERVATIVE under google/gemini-decision-1 RELAXED_20
    // (tauOut = 0.86, tauIn = 0.88 in safe mode): opt_a = 0.87 (in C_out, below tauIn), margin = 0.37 >= 0.15
    process.env.JEV_API_KEY = "test-jev-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            decisions: [
              {
                decisionId: "asmp_peripheral_conservative",
                optionViabilityNoul: {
                  opt_a: 0.87,
                  opt_b: 0.5,
                  opt_c: 0.1,
                },
                comparativeChoice: {
                  opt_a: 0.78,
                  opt_b: 0.18,
                  opt_c: 0.04,
                },
                pAbstain: 0.02,
                requiresUserPreference: 0.05,
                hasConflictingWorkspaceEvidence: 0.02,
                couplingLevel: 0.4,
                couplingConfidence: 0.9,
                rollbackCost: 0.3,
                rollbackConfidence: 0.9,
                evidenceGrounding: 4,
                evidenceGroundingConfidence: 0.9,
              },
            ],
            usage: { inputTokens: 320, cachedInputTokens: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const state = createInitialAgentGraphState({
      search_report: {
        evidenceItems: [
          {
            fileId: "doc-fmt",
            headingSlug: "style",
            breadcrumb: ["Docs", "Style"],
            textExcerpt: "Standard markdown style conventions.",
            evidenceKind: "lexical_match",
          },
        ],
        inspectedPaths: ["doc-fmt#style"],
        summary: "Style section inspected",
      },
      assumptions: [
        {
          assumptionId: "asmp_peripheral_conservative",
          statement: "Choose peripheral conservative formatting option",
          intentType: "DIRECT_USER_INSTRUCTION",
          conceptTags: ["documentation"],
          affectedSections: [{ fileId: "doc-fmt", headingSlug: "style" }],
          dependsOn: [],
          neutralOptions: [
            {
              optionKey: "opt_a",
              neutralSummary: "Option A peripheral layout",
              technicalConstraints: ["Local formatting scope"],
            },
            {
              optionKey: "opt_b",
              neutralSummary: "Option B peripheral layout",
              technicalConstraints: ["Alternate spacing style"],
            },
            {
              optionKey: "opt_c",
              neutralSummary: "Option C peripheral layout",
              technicalConstraints: ["Minimalist style"],
            },
          ],
        } as AnalyzedAssumptionItem,
      ],
    });

    try {
      const res = await rawJevConformalScorerNode(state, createRuntimeContext());
      const scored = res.stateDelta.scored_decisions?.[0];
      expect(scored?.status).toBe("APPROVED_CONSERVATIVE");
      expect(scored?.provenance).toBe("SYSTEM1_CONSERVATIVE");
      // Per ADR-014 §2.1 & SRS-01 §5.1, conservative approvals carry 0 provenance weight
      // and MUST NOT be tagged SYSTEM1_PRIMARY_DIRECT or legacy SYSTEM1_DIRECT_APS.
      expect(scored?.provenance).not.toBe("SYSTEM1_PRIMARY_DIRECT");
      expect(scored?.provenance).not.toBe("SYSTEM1_DIRECT_APS");
      expect(res.usage?.inputTokens).toBe(320);
      expect(BigInt(res.actualTotalCostMicro ?? 0)).toBeGreaterThan(BigInt(0));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("executes Dual-Space Conformal Triage: conditional Pass 2, ScopedSemanticNogood hard veto, REGENERATE_OPTION_SPACE, G05_VACUUM, RESCORE rationaleAndPremises stripping, and NODE5_BATCH_OUTCOME telemetry", async () => {
    const telemetrySpy = vi.spyOn(calibrationStore, "recordAuxiliaryTelemetry");

    let capturedPass1Items: readonly GroundedDecisionEvaluationRequestItem[] = [];
    mockEvaluateDecisionsPass1.mockImplementationOnce(async (items) => {
      capturedPass1Items = items;
      const succeeded: SystemOnePass1RawItem[] = [
          // 1. Nogood-vetoed decision (even with high probability on opt_forbidden)
          {
            decisionId: "asmp_nogood",
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            locale: "en",
            optionViabilityNoul: { opt_forbidden: 0.96, opt_safe: 0.05, opt_alt: 0.02 },
            comparativeChoice: { opt_forbidden: 0.96, opt_safe: 0.03, opt_alt: 0.01 },
            pAbstain: 0.01,
            requiresUserPreference: 0.02,
            hasConflictingWorkspaceEvidence: 0.01,
            couplingLevel: 0.4,
            couplingConfidence: 0.9,
            rollbackCost: 0.3,
            rollbackConfidence: 0.9,
            evidenceGrounding: 0.95,
            evidenceGroundingConfidence: 0.95,
          },
          // 2. MODERATE_10 ambiguous -> triggers conditional Pass 2 comparative evaluation
          {
            decisionId: "asmp_pass2",
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            locale: "en",
            optionViabilityNoul: { opt_1: 0.72, opt_2: 0.65, opt_3: 0.1 },
            comparativeChoice: { opt_1: 0.55, opt_2: 0.4, opt_3: 0.05 },
            pAbstain: 0.02,
            requiresUserPreference: 0.05,
            hasConflictingWorkspaceEvidence: 0.02,
            couplingLevel: 1.2,
            couplingConfidence: 0.9,
            rollbackCost: 1.1,
            rollbackConfidence: 0.9,
            evidenceGrounding: 0.92,
            evidenceGroundingConfidence: 0.92,
          },
          // 3. ATMS_STALE_RESCORE with vacuum -> triggers REGENERATE_OPTION_SPACE
          {
            decisionId: "dec_stale_rescore",
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            locale: "en",
            optionViabilityNoul: { opt_a: 0.15, opt_b: 0.12, opt_c: 0.08 },
            comparativeChoice: { opt_a: 0.4, opt_b: 0.35, opt_c: 0.25 },
            pAbstain: 0.4,
            requiresUserPreference: 0.1,
            hasConflictingWorkspaceEvidence: 0.05,
            couplingLevel: 0.5,
            couplingConfidence: 0.9,
            rollbackCost: 0.5,
            rollbackConfidence: 0.9,
            evidenceGrounding: 0.3,
            evidenceGroundingConfidence: 0.85,
          },
          // 4. New assumption with vacuum -> triggers TRIGGER_SEARCH_LOOP (G05_VACUUM)
          {
            decisionId: "asmp_vacuum_new",
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            locale: "en",
            optionViabilityNoul: { opt_x: 0.2, opt_y: 0.15, opt_z: 0.1 },
            comparativeChoice: { opt_x: 0.4, opt_y: 0.35, opt_z: 0.25 },
            pAbstain: 0.35,
            requiresUserPreference: 0.1,
            hasConflictingWorkspaceEvidence: 0.05,
            couplingLevel: 0.6,
            couplingConfidence: 0.9,
            rollbackCost: 0.6,
            rollbackConfidence: 0.9,
            evidenceGrounding: 0.35,
            evidenceGroundingConfidence: 0.85,
          },
        ];
      return {
        succeeded,
        failedChunks: [],
        usage: [
          {
            modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            inputTokens: 1000,
            cachedInputTokens: 200,
            outputTokens: 0,
            latencyMs: 15,
            questionCount: 40,
          },
        ],
      };
    });

    mockEvaluateComparativePass2.mockResolvedValueOnce({
      succeeded: [
        {
          decisionId: "asmp_pass2",
          evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          rawChoiceProbabilities: {
            opt_1: 0.9,
            opt_2: 0.08,
            equally_viable_user_preference: 0.02,
          },
        },
      ],
      failedChunks: [],
      usage: [
        {
          modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          inputTokens: 300,
          cachedInputTokens: 0,
          outputTokens: 0,
          latencyMs: 10,
          questionCount: 1,
        },
      ],
    });

    const staleParent = createDecisionNode("dec_prior_active", {
      selectedOptionKey: "postgres_neon",
      lifecycleStatus: "IN",
    });
    const staleChild = createDecisionNode("dec_stale_rescore", {
      lifecycleStatus: "STALE",
      evaluatedAlternatives: [
        { optionKey: "opt_a", neutralSummary: "A", rationaleAndPremises: "OLD_PREMISE_MUST_BE_STRIPPED" },
        { optionKey: "opt_b", neutralSummary: "B", rationaleAndPremises: "OLD_PREMISE_B" },
        { optionKey: "opt_c", neutralSummary: "C", rationaleAndPremises: "OLD_PREMISE_C" },
      ],
    });

    const state = createInitialAgentGraphState({
      bypassRelationalLinkingForStaleChild: true,
      search_loop_count: 1,
      master_ledger: {
        dec_prior_active: staleParent,
        dec_stale_rescore: staleChild,
      },
      nogoods: [
        {
          nogoodId: "ng_veto_1",
          conflictingAssignments: [
            { decisionId: "asmp_nogood", optionKey: "opt_forbidden" },
            { decisionId: "dec_prior_active", optionKey: "postgres_neon" },
          ],
          conflictPrinciple: "opt_forbidden incompatible with postgres_neon",
          conceptTags: ["data_modeling"],
          status: "ACTIVE",
          source: "VERIFIED_RELATIONAL_CONFLICT",
          confidence: 0.95,
          rationale: "Incompatible",
          createdAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      search_report: {
        evidenceItems: [
          {
            fileId: "doc-db",
            headingSlug: "storage",
            breadcrumb: ["DB", "Storage"],
            textExcerpt: "Database storage constraints",
            evidenceKind: "section_body",
          },
        ],
        inspectedPaths: ["doc-db#storage"],
        summary: "Storage inspected",
      },
      assumptions: [
        {
          assumptionId: "asmp_nogood",
          statement: "Pick storage adapter",
          intentType: "DIRECT_USER_INSTRUCTION",
          conceptTags: ["data_modeling"],
          affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
          dependsOn: ["dec_prior_active"],
          neutralOptions: [
            { optionKey: "opt_forbidden", neutralSummary: "Forbidden", technicalConstraints: ["C1"] },
            { optionKey: "opt_safe", neutralSummary: "Safe", technicalConstraints: ["C2"] },
            { optionKey: "opt_alt", neutralSummary: "Alt", technicalConstraints: ["C3"] },
          ],
        },
        {
          assumptionId: "asmp_pass2",
          statement: "Pick protocol framing",
          intentType: "DIRECT_USER_INSTRUCTION",
          conceptTags: ["system_architecture"],
          affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
          dependsOn: [],
          reopenedFromDecisionId: "dec_prior_active",
          neutralOptions: [
            { optionKey: "opt_1", neutralSummary: "Opt 1", technicalConstraints: ["C1"] },
            { optionKey: "opt_2", neutralSummary: "Opt 2", technicalConstraints: ["C2"] },
            { optionKey: "opt_3", neutralSummary: "Opt 3", technicalConstraints: ["C3"] },
          ],
        },
        {
          assumptionId: "dec_stale_rescore",
          statement: "Rescore stale child",
          intentType: "INFERRED_COLLATERAL_ASSUMPTION",
          conceptTags: ["data_modeling"],
          affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
          dependsOn: ["dec_prior_active"],
          revalidationOrigin: "ATMS_STALE_RESCORE",
        },
        {
          assumptionId: "asmp_vacuum_new",
          statement: "Unresolved vacuum question",
          intentType: "DIRECT_USER_INSTRUCTION",
          conceptTags: ["data_modeling"],
          affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
          dependsOn: [],
          neutralOptions: [
            { optionKey: "opt_x", neutralSummary: "X", technicalConstraints: ["C1"] },
            { optionKey: "opt_y", neutralSummary: "Y", technicalConstraints: ["C2"] },
            { optionKey: "opt_z", neutralSummary: "Z", technicalConstraints: ["C3"] },
          ],
        },
      ],
    });

    const res = await rawJevConformalScorerNode(state, createRuntimeContext());
    expect(res.status).toBe("COMPLETED");
    expect(res.stateDelta.bypassRelationalLinkingForStaleChild).toBe(false);
    expect(res.stateDelta.searchLoopOrigin).toBe("G05_VACUUM");
    expect(res.stateDelta.stale_regeneration_queue).toEqual(["dec_stale_rescore"]);
    expect(res.stateDelta.regenerated_decision_ids).toEqual(["dec_stale_rescore"]);

    // RESCORE_EXISTING_OPTIONS stripped rationaleAndPremises pre-scoring
    const rescoreReq = capturedPass1Items.find((i) => i.decisionId === "dec_stale_rescore");
    expect(rescoreReq?.options).toHaveLength(3);
    for (const opt of rescoreReq?.options ?? []) {
      expect("rationaleAndPremises" in opt).toBe(false);
    }

    // Nogood hard veto blocked auto-approval and recorded vetoedByNogoodId
    const vetoed = res.stateDelta.scored_decisions?.find((d) => d.decisionId === "asmp_nogood") as
      | (NonNullable<typeof res.stateDelta.scored_decisions>[number] & { vetoedByNogoodId?: string })
      | undefined;
    expect(vetoed?.status).toBe("UNRESOLVED");
    expect(vetoed?.vetoedByNogoodId).toBe("ng_veto_1");

    // Pass 2 executed for asmp_pass2 and preserved reopenedFromDecisionId
    const pass2Scored = res.stateDelta.scored_decisions?.find((d) => d.decisionId === "asmp_pass2");
    expect(pass2Scored?.reopenedFromDecisionId).toBe("dec_prior_active");
    expect(mockEvaluateComparativePass2).toHaveBeenCalledTimes(1);

    // Summed multi-pass usage & cost + NODE5_BATCH_OUTCOME silent telemetry
    expect(res.usage?.inputTokens).toBe(1300);
    expect(res.usage?.cachedInputTokens).toBe(200);
    expect(BigInt(res.actualTotalCostMicro ?? 0)).toBeGreaterThan(BigInt(0));
    expect(telemetrySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "NODE5_BATCH_OUTCOME",
        evaluatedCount: 4,
      }),
    );
  });
});
