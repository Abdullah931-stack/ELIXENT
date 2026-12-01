/**
 * Cross-Contract Integration Test Suite: Elixent Native Graph Engine Assembly (`src/core/agent/graph.ts`)
 *
 * Verifies ADR-009, ADR-010, ADR-012, ADR-013, ADR-014 & SRS-01 §3.1–§3.2 across real internal seams:
 * 1. Canonical 9+1 Node Registry, `elixentAgentGraph` singleton, `maxSuperSteps: 35`, and zero double-wrapping in `withMeteredNodeGate`.
 * 2. All Deterministic State-Predicate Routing Gates (`gateG01..gateG06`, `gateAfterHitlClarification`, `gateGPSVG`).
 * 3. End-to-End Native Graph Execution Paths through real `createElixentAgentGraph()`:
 *    - `CHAT_ONLY`: Node 1 -> G-01 -> Node 9 -> END
 *    - `WORKSPACE_READ_SEARCH` / `DECISION_LEDGER_QUERY`: Node 1 -> G-01 -> Node 2 -> G-02 -> Node 9 -> END
 *    - `FAST_LOCAL_EDIT`: Node 1 -> G-01 -> Node 2 -> G-02 -> Node 8 -> END
 *    - Full Architectural Flow: Node 1 -> Node 2 -> Node 3 -> Node 4 -> Node 5 -> G-05 -> Node 6b -> G-PSVG -> Node 7 -> G-06 -> Node 8 -> END
 * 4. Native HITL Clarification Interrupt & Encrypted Checkpoint Resumption (`resumeFromCheckpoint: true`).
 * 5. Financial Gate (`INSUFFICIENT_CREDITS`) Native Interruption (`BUG-06` regression).
 * 6. Multi-Thread Encrypted Checkpoint Isolation & `loadLatestCheckpoint` Decryption.
 *
 * Only true external I/O boundaries (`@/server/db`, `@/lib/ai/client`, `@/lib/ai/key-rotation`,
 * `@/lib/jev/client`, and Redis metering via `@/lib/metering/node-gate`) are stubbed.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createElixentAgentGraph,
  elixentAgentGraph,
  INTENT_AND_SCOPE_ROUTER_NODE,
  SEARCH_DISCOVERY_NODE,
  ASSUMPTION_EXTRACTOR_NODE,
  CONFLICT_AND_WEIGHT_GATE_NODE,
  JEV_CONFORMAL_SCORER_NODE,
  HITL_CLARIFICATION_NODE,
  POST_SETTLEMENT_VIABILITY_GATE_NODE,
  LEDGER_COMMIT_NODE,
  WORKSPACE_MUTATOR_NODE,
  DIRECT_RESPONSE_NODE,
  gateG01,
  gateG02,
  gateG03,
  gateG04,
  gateG05,
  gateAfterHitlClarification,
  gateGPSVG,
  gateG06,
} from "@/core/agent/graph";
import {
  ElixentNativeGraphRunner,
  type AgentGraphNodeFn,
  type AgentRuntimeContext,
  type AgentStreamEvent,
  type GraphStreamYield,
} from "@/core/agent/engine/runner";
import {
  createInitialAgentGraphState,
  type AgentGraphState,
  type InputIntentCategory,
  type PendingFileLifecycleAction,
} from "@/core/agent/state";
import { isEncryptedCheckpointEnvelope } from "@/core/agent/checkpoint-serializer";
import type {
  DecisionLedgerDocument,
  HeadingNode,
  IWorkspaceProvider,
  LexicalMatchResult,
  SectionMergeOutcome,
  SectionReadResult,
  WorkspaceTreeEntry,
} from "@/core/workspace/provider";

// ---------------------------------------------------------------------------
// Hoisted In-Memory External Boundary Stubs (Postgres Checkpoints, AI, JEV, Credit Gate)
// ---------------------------------------------------------------------------

interface PersistedCheckpointRow {
  threadId: string;
  stepIndex: number;
  workspaceId: string;
  userId: string;
  nodeId: string;
  status: "RUNNING" | "INTERRUPTED" | "COMPLETED" | "FAILED";
  nextNodeId: string | null;
  interruptReason:
    | "HITL_CLARIFICATION_REQUIRED"
    | "FILE_DELETION_APPROVAL_REQUIRED"
    | "ANTI_DOMINO_CONFIRMATION_REQUIRED"
    | "INSUFFICIENT_CREDITS"
    | null;
  encryptedStateBlob: Buffer;
}

const {
  checkpointRows,
  creditGateControl,
  wrappedMeteredNodeNames,
  mockExecuteStreamingGeneration,
  mockExecuteStructuredGeneration,
  mockExecuteToolAgentGeneration,
  mockGetApiKeys,
  mockEvaluateDecisionsPass1,
  mockEvaluateDecisionsPass2,
} = vi.hoisted(() => {
  const checkpointRows = new Map<string, PersistedCheckpointRow>();
  const creditGateControl = {
    failOnNodeId: null as string | null,
    availableMicro: 0,
    requiredMicro: 500_000,
  };
  return {
    checkpointRows,
    creditGateControl,
    wrappedMeteredNodeNames: [] as string[],
    mockExecuteStreamingGeneration: vi.fn(),
    mockExecuteStructuredGeneration: vi.fn(),
    mockExecuteToolAgentGeneration: vi.fn(),
    mockGetApiKeys: vi.fn<() => string[]>(),
    mockEvaluateDecisionsPass1: vi.fn(),
    mockEvaluateDecisionsPass2: vi.fn(),
  };
});

/**
 * Extracts string parameter values from a Drizzle SQL predicate tree (`and(eq(...), eq(...))`)
 * so the in-memory `agentCheckpoints` table filters by the real `(workspaceId, threadId)` arguments.
 */
function extractSqlStringParams(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== "object") return out;
  const record = node as Record<string, unknown>;
  if ("value" in record && typeof record.value === "string") {
    out.push(record.value);
    return out;
  }
  if (Array.isArray(record.queryChunks)) {
    for (const chunk of record.queryChunks) {
      extractSqlStringParams(chunk, out);
    }
  }
  return out;
}

vi.mock("@/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/db")>();
  const mockDb = {
    insert: vi.fn(() => ({
      values: (row: PersistedCheckpointRow) => ({
        onConflictDoUpdate: async (opts: { set: Partial<PersistedCheckpointRow> }) => {
          const key = `${row.threadId}::${row.stepIndex}`;
          const existing = checkpointRows.get(key);
          checkpointRows.set(key, existing ? { ...existing, ...opts.set } : { ...row });
        },
      }),
    })),
    select: vi.fn(() => ({
      from: () => ({
        where: (predicate: unknown) => {
          const params = extractSqlStringParams(predicate);
          const [workspaceId, threadId] = params;
          return {
            orderBy: () => ({
              limit: async (limitCount: number) => {
                const matching = Array.from(checkpointRows.values())
                  .filter(
                    (row) =>
                      (!workspaceId || row.workspaceId === workspaceId) &&
                      (!threadId || row.threadId === threadId),
                  )
                  .sort((a, b) => b.stepIndex - a.stepIndex);
                return matching.slice(0, limitCount);
              },
            }),
          };
        },
      }),
    })),
  };

  return {
    ...actual,
    db: mockDb,
  };
});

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
    createSystemOneProvider: (
      ...args: Parameters<typeof actual.createSystemOneProvider>
    ) => {
      const realProvider = actual.createSystemOneProvider(...args);
      return new Proxy(realProvider, {
        get(target, prop, receiver) {
          if (
            prop === "evaluateDecisionsPass1" &&
            mockEvaluateDecisionsPass1.getMockImplementation()
          ) {
            return mockEvaluateDecisionsPass1;
          }
          if (
            prop === "evaluateComparativePass2" &&
            mockEvaluateDecisionsPass2.getMockImplementation()
          ) {
            return mockEvaluateDecisionsPass2;
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});

vi.mock("@/lib/metering/node-gate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/metering/node-gate")>();
  return {
    ...actual,
    withMeteredNodeGate: (
      nodeName: string,
      _modelId: string,
      nodeFn: AgentGraphNodeFn,
    ): AgentGraphNodeFn => {
      wrappedMeteredNodeNames.push(nodeName);
      return async (state, ctx) => {
        if (creditGateControl.failOnNodeId === nodeName) {
          return {
            status: "INTERRUPTED",
            interruptReason: "INSUFFICIENT_CREDITS",
            stateDelta: {},
            interruptPayload: {
              availableMicro: creditGateControl.availableMicro,
              requiredMicro: creditGateControl.requiredMicro,
            },
          };
        }
        return nodeFn(state, ctx);
      };
    },
  };
});

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

function createMockWorkspaceProvider(
  workspaceId = "ws-graph-test",
  overrides: Partial<IWorkspaceProvider> = {},
): IWorkspaceProvider {
  const tree: WorkspaceTreeEntry[] = [
    {
      fileId: "cache.md",
      parentFolderId: null,
      title: "Caching Architecture",
      relativePath: "docs/cache.md",
      isFolder: false,
      isEncrypted: false,
      isAiExcluded: false,
      artifactRole: "document",
      etag: "etag-cache-1",
      version: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
    },
    {
      fileId: "sync.md",
      parentFolderId: null,
      title: "Sync Protocol",
      relativePath: "docs/sync.md",
      isFolder: false,
      isEncrypted: false,
      isAiExcluded: false,
      artifactRole: "document",
      etag: "etag-sync-1",
      version: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
    },
  ];

  const ledgerDoc: DecisionLedgerDocument = {
    schemaVersion: "2.0.0",
    workspaceId,
    updatedAt: "2026-11-20T00:00:00.000Z",
    decisions: {},
    nodes: {},
    edges: [],
    taxonomy: null,
  };

  return {
    workspaceId,
    userId: "user-graph-test",
    listWorkspaceTree: vi.fn(async () => tree),
    listHeadingsTree: vi.fn(async (fileIds: string[] = []) => {
      const res: Record<string, HeadingNode[]> = {};
      for (const fileId of fileIds) {
        res[fileId] = [
          {
            headingSlug: "architecture-overview",
            title: "Architecture Overview",
            level: 2,
            breadcrumb: "Architecture Overview",
            startLine: 1,
            endLine: 15,
            startOffset: 0,
            endOffset: 300,
            contentHash: "a".repeat(64),
            ownBodyHash: "b".repeat(32),
          },
        ];
      }
      return res;
    }),
    readSectionByHeading: vi.fn(
      async (fileId: string, headingSlug: string): Promise<SectionReadResult> => ({
        fileId,
        headingSlug,
        breadcrumb: `${fileId} > ${headingSlug}`,
        contentOrVaultRef: `## Architecture Overview\nBaseline content for ${fileId}#${headingSlug}.`,
        isVaultRef: false,
        sectionHash: `hash_${fileId}_${headingSlug}`,
        ownBodyHash: "c".repeat(32),
        fileEtag: "etag-1",
        fileVersion: 1,
      }),
    ),
    searchLexicalWithASTBreadcrumb: vi.fn(
      async (params: { fileIds?: string[]; query: string }): Promise<LexicalMatchResult[]> =>
        (params.fileIds ?? []).map((fileId) => ({
          fileId,
          fileName: fileId,
          headingSlug: "architecture-overview",
          headingBreadcrumb: "Architecture Overview",
          matchedExcerpt: `Excerpt for ${params.query} in ${fileId}`,
          lineRange: [1, 5],
          bm25Score: 1.8,
        })),
    ),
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
      fileId: `created-${relativePath}`,
      parentFolderId: null,
      title: relativePath,
      relativePath,
      isFolder: false,
      isEncrypted: false,
      isAiExcluded: false,
      artifactRole: "document" as const,
      etag: "etag-created",
      version: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
    })),
    deleteWorkspaceFile: vi.fn(async ({ fileId }) => ({
      fileId,
      deletedAt: "2026-11-20T00:00:00.000Z",
    })),
    readDecisionLedger: vi.fn(async () => ({
      document: ledgerDoc,
      version: 1,
      etag: "etag-ledger-1",
    })),
    writeDecisionLedger: vi.fn(async () => ({ etag: "etag-ledger-2", version: 2 })),
    ...overrides,
  };
}

function createRuntimeContext(
  workspaceProvider: IWorkspaceProvider,
  overrides: Partial<AgentRuntimeContext> = {},
): { ctx: AgentRuntimeContext; events: AgentStreamEvent[] } {
  const events: AgentStreamEvent[] = [];
  const ctx: AgentRuntimeContext = {
    userId: "user-graph-test",
    workspaceId: workspaceProvider.workspaceId,
    threadId: "thread-native-default",
    turnId: "turn-native-1",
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

async function collectGraphStream(
  runner: ElixentNativeGraphRunner,
  input: Parameters<ElixentNativeGraphRunner["stream"]>[0],
  ctx: AgentRuntimeContext,
): Promise<{ yields: GraphStreamYield[]; finalState: AgentGraphState }> {
  const yields: GraphStreamYield[] = [];
  const gen = runner.stream(input, ctx);
  let next = await gen.next();
  while (!next.done) {
    yields.push(next.value);
    next = await gen.next();
  }
  return { yields, finalState: next.value };
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe("Elixent Native Graph Engine Assembly & Orchestration (src/core/agent/graph.ts)", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalJevKey = process.env.JEV_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    checkpointRows.clear();
    creditGateControl.failOnNodeId = null;
    creditGateControl.availableMicro = 0;
    creditGateControl.requiredMicro = 500_000;
    mockGetApiKeys.mockReturnValue([]);
    mockEvaluateDecisionsPass1.mockReset();
    mockEvaluateDecisionsPass2.mockReset();
    delete process.env.GEMINI_API_KEY;
    delete process.env.JEV_API_KEY;

    mockExecuteStreamingGeneration.mockResolvedValue({
      text: Promise.resolve("## Architecture Overview\nUpdated architectural specification section."),
      textStream: (async function* () {
        yield "## Architecture Overview\nUpdated architectural specification section.";
      })(),
    });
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

  // =========================================================================
  // Suite 1: Canonical 9+1 Node Registry, maxSuperSteps & Zero Double-Wrapping
  // =========================================================================
  describe("1. Canonical 9+1 Node Assembly, maxSuperSteps & Single-Wrap Contract", () => {
    it("exports all 10 (9+1) canonical node identifiers, default maxSuperSteps: 35, custom override, and zero double-wrapping in withMeteredNodeGate", () => {
      const canonicalIds = [
        INTENT_AND_SCOPE_ROUTER_NODE,
        SEARCH_DISCOVERY_NODE,
        ASSUMPTION_EXTRACTOR_NODE,
        CONFLICT_AND_WEIGHT_GATE_NODE,
        JEV_CONFORMAL_SCORER_NODE,
        HITL_CLARIFICATION_NODE,
        POST_SETTLEMENT_VIABILITY_GATE_NODE,
        LEDGER_COMMIT_NODE,
        WORKSPACE_MUTATOR_NODE,
        DIRECT_RESPONSE_NODE,
      ];

      expect(new Set(canonicalIds).size).toBe(10);
      expect(elixentAgentGraph).toBeInstanceOf(ElixentNativeGraphRunner);
      expect(elixentAgentGraph.maxSuperSteps).toBe(35);
      expect(createElixentAgentGraph().maxSuperSteps).toBe(35);

      const customRunner = createElixentAgentGraph({ maxSuperSteps: 12 });
      expect(customRunner).toBeInstanceOf(ElixentNativeGraphRunner);
      expect(customRunner.maxSuperSteps).toBe(12);

      // Zero double-wrapping: every metered node is wrapped at most once at module import,
      // and repeated createElixentAgentGraph() factory calls add 0 extra withMeteredNodeGate wrappers.
      const countBeforeFactory = wrappedMeteredNodeNames.length;
      createElixentAgentGraph();
      expect(wrappedMeteredNodeNames.length).toBe(countBeforeFactory);
      expect(new Set(wrappedMeteredNodeNames).size).toBe(wrappedMeteredNodeNames.length);
      expect(wrappedMeteredNodeNames).toContain(CONFLICT_AND_WEIGHT_GATE_NODE);
      expect(wrappedMeteredNodeNames).toContain(POST_SETTLEMENT_VIABILITY_GATE_NODE);
    });
  });

  // =========================================================================
  // Suite 2: Deterministic State-Predicate Routing Gates (G-01..G-06, HITL, G-PSVG)
  // =========================================================================
  describe("2. Deterministic State-Predicate Routing Gates (SRS-01 §3.2)", () => {
    it.each<{ intent: InputIntentCategory | null; expected: string }>([
      { intent: "CHAT_ONLY", expected: DIRECT_RESPONSE_NODE },
      { intent: "WORKSPACE_READ_SEARCH", expected: SEARCH_DISCOVERY_NODE },
      { intent: "DECISION_LEDGER_QUERY", expected: SEARCH_DISCOVERY_NODE },
      { intent: "FAST_LOCAL_EDIT", expected: SEARCH_DISCOVERY_NODE },
      { intent: "NEW_DOC_DRAFTING", expected: SEARCH_DISCOVERY_NODE },
      { intent: "ARCHITECTURAL_MODIFICATION", expected: SEARCH_DISCOVERY_NODE },
      { intent: "CONFLICTING_OVERRIDE", expected: SEARCH_DISCOVERY_NODE },
      { intent: "FILE_STRUCTURE_MUTATION", expected: SEARCH_DISCOVERY_NODE },
      { intent: "COMPOUND_MULTI_INTENT", expected: SEARCH_DISCOVERY_NODE },
      { intent: null, expected: SEARCH_DISCOVERY_NODE },
    ])("gateG01 routes classified_intent=$intent -> $expected", ({ intent, expected }) => {
      const state = createInitialAgentGraphState({ classified_intent: intent });
      expect(gateG01(state)).toBe(expected);
    });

    it.each<{ label: string; overrides: Partial<AgentGraphState>; expected: string }>([
      {
        label: "WORKSPACE_READ_SEARCH -> direct_response_node",
        overrides: { classified_intent: "WORKSPACE_READ_SEARCH" },
        expected: DIRECT_RESPONSE_NODE,
      },
      {
        label: "WORKSPACE_READ_SEARCH with confirmed drift still non-blocking -> direct_response_node",
        overrides: {
          classified_intent: "WORKSPACE_READ_SEARCH",
          stale_regeneration_queue: ["dec_drifted"],
        },
        expected: DIRECT_RESPONSE_NODE,
      },
      {
        label: "DECISION_LEDGER_QUERY -> direct_response_node",
        overrides: { classified_intent: "DECISION_LEDGER_QUERY" },
        expected: DIRECT_RESPONSE_NODE,
      },
      {
        label: "DECISION_LEDGER_QUERY with confirmed drift still non-blocking -> direct_response_node",
        overrides: {
          classified_intent: "DECISION_LEDGER_QUERY",
          stale_regeneration_queue: ["dec_drifted"],
        },
        expected: DIRECT_RESPONSE_NODE,
      },
      {
        label: "FAST_LOCAL_EDIT without drift -> workspace_mutator_node",
        overrides: { classified_intent: "FAST_LOCAL_EDIT" },
        expected: WORKSPACE_MUTATOR_NODE,
      },
      {
        label: "FAST_LOCAL_EDIT with stale_regeneration_queue escalates -> assumption_extractor_node",
        overrides: {
          classified_intent: "FAST_LOCAL_EDIT",
          stale_regeneration_queue: ["dec_drifted"],
        },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "FAST_LOCAL_EDIT with STALE semanticDrift node on target scope escalates -> assumption_extractor_node",
        overrides: {
          classified_intent: "FAST_LOCAL_EDIT",
          user_request: {
            prompt: "Polish paragraph",
            workspaceId: "ws-1",
            turnId: "t-1",
            targetFileIds: ["cache.md"],
            permissionMode: "safe",
            selectedSystem2ModelId: "google/gemini-3.8-flash",
          },
          master_ledger: {
            dec_drifted: {
              decisionId: "dec_drifted",
              topicSlug: "cache",
              questionPrompt: "Cache backend?",
              conceptTags: ["caching"],
              selectedOptionKey: "redis",
              selectionRationale: "Fast",
              runnerUpOptionKey: null,
              evaluatedAlternatives: [],
              status: "APPROVED_DIRECT",
              lifecycleStatus: "STALE",
              semanticDrift: true,
              impactTier: "CORE_ARCHITECTURAL",
              isLoadBearing: true,
              provenance: "USER_EXPLICIT_HITL",
              couplingLevel: 1.5,
              rollbackCost: 1.5,
              dependsOn: [],
              dependedBy: [],
              affectedSections: [{ fileId: "cache.md", headingSlug: "overview" }],
            },
          },
        },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "searchLoopOrigin === G05_VACUUM returns directly -> jev_conformal_scorer_node",
        overrides: {
          classified_intent: "ARCHITECTURAL_MODIFICATION",
          searchLoopOrigin: "G05_VACUUM",
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
      {
        label: "NEW_DOC_DRAFTING -> assumption_extractor_node",
        overrides: { classified_intent: "NEW_DOC_DRAFTING" },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "ARCHITECTURAL_MODIFICATION -> assumption_extractor_node",
        overrides: { classified_intent: "ARCHITECTURAL_MODIFICATION" },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "CONFLICTING_OVERRIDE -> assumption_extractor_node",
        overrides: { classified_intent: "CONFLICTING_OVERRIDE" },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "FILE_STRUCTURE_MUTATION -> assumption_extractor_node",
        overrides: { classified_intent: "FILE_STRUCTURE_MUTATION" },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "COMPOUND_MULTI_INTENT -> assumption_extractor_node",
        overrides: { classified_intent: "COMPOUND_MULTI_INTENT" },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "null intent -> assumption_extractor_node",
        overrides: { classified_intent: null },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
    ])("gateG02: $label", ({ overrides, expected }) => {
      expect(gateG02(createInitialAgentGraphState(overrides))).toBe(expected);
    });

    it.each<{ label: string; overrides: Partial<AgentGraphState>; expected: string }>([
      {
        label: "zero assumptions and empty invalidation_map -> workspace_mutator_node",
        overrides: { assumptions: [], invalidation_map: {} },
        expected: WORKSPACE_MUTATOR_NODE,
      },
      {
        label: "bypassRelationalLinkingForStaleChild === true skips Node 4 -> jev_conformal_scorer_node",
        overrides: {
          bypassRelationalLinkingForStaleChild: true,
          assumptions: [
            {
              assumptionId: "a_regen",
              statement: "Regenerated stale child options",
              conceptTags: ["data_modeling"],
              affectedSections: [],
              dependsOn: [],
            },
          ],
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
      {
        label: "non-empty assumptions -> conflict_and_weight_gate_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Use Postgres",
              conceptTags: ["data_modeling"],
              affectedSections: [],
              dependsOn: [],
            },
          ],
        },
        expected: CONFLICT_AND_WEIGHT_GATE_NODE,
      },
      {
        label: "empty assumptions with non-empty invalidation_map -> conflict_and_weight_gate_node",
        overrides: {
          assumptions: [],
          invalidation_map: { dec_1: [{ fileId: "doc.md", headingSlug: "db" }] },
        },
        expected: CONFLICT_AND_WEIGHT_GATE_NODE,
      },
    ])("gateG03: $label", ({ overrides, expected }) => {
      expect(gateG03(createInitialAgentGraphState(overrides))).toBe(expected);
    });

    it.each<{ label: string; overrides: Partial<AgentGraphState>; expected: string }>([
      {
        label: "Anti-Domino question_queue populated takes priority over evidence gap -> hitl_clarification_node",
        overrides: {
          question_queue: {
            questions: [
              {
                questionId: "antidomino_1",
                topicSlug: "auth",
                questionPrompt: "Confirm override?",
                options: [
                  { optionKey: "preserve_prior", neutralSummary: "Keep" },
                  { optionKey: "confirm_override", neutralSummary: "Override" },
                ],
              },
            ],
          },
          searchLoopOrigin: "G04_EVIDENCE_GAP" as const,
          search_loop_count: 1,
        },
        expected: HITL_CLARIFICATION_NODE,
      },
      {
        label: "searchLoopOrigin === G04_EVIDENCE_GAP with search_loop_count < 3 -> search_discovery_node",
        overrides: {
          searchLoopOrigin: "G04_EVIDENCE_GAP" as const,
          search_loop_count: 2,
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Touches doc-b",
              conceptTags: [],
              affectedSections: [{ fileId: "doc-b.md", headingSlug: "h2" }],
              dependsOn: [],
            },
          ],
        },
        expected: SEARCH_DISCOVERY_NODE,
      },
      {
        label: "G04_EVIDENCE_GAP at MAX_SEARCH_LOOPS ceiling (3) -> jev_conformal_scorer_node",
        overrides: {
          searchLoopOrigin: "G04_EVIDENCE_GAP" as const,
          search_loop_count: 3,
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Touches doc-b",
              conceptTags: [],
              affectedSections: [{ fileId: "doc-b.md", headingSlug: "h2" }],
              dependsOn: [],
            },
          ],
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
      {
        label: "all assumptions constrainedByPrior with zero pending mutations -> direct_response_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "a_constrained",
              statement: "Collateral conflict suppressed by prior",
              conceptTags: ["caching"],
              affectedSections: [{ fileId: "doc-a.md", headingSlug: "h1" }],
              dependsOn: [],
              constrainedByPrior: true,
            },
          ],
          invalidation_map: {},
          pending_file_actions: [],
          prose_ref_sync_targets: [],
        },
        expected: DIRECT_RESPONSE_NODE,
      },
      {
        label: "all assumptions constrainedByPrior WITH pending invalidation -> jev_conformal_scorer_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "a_constrained",
              statement: "Collateral conflict",
              conceptTags: ["caching"],
              affectedSections: [{ fileId: "doc-a.md", headingSlug: "h1" }],
              dependsOn: [],
              constrainedByPrior: true,
            },
          ],
          invalidation_map: { dec_1: [{ fileId: "doc-a.md", headingSlug: "h1" }] },
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
      {
        label: "all affected sections covered by evidence -> jev_conformal_scorer_node",
        overrides: {
          search_loop_count: 1,
          search_report: {
            evidenceItems: [
              { fileId: "doc-a.md", headingSlug: "h1", breadcrumb: ["H1"], textExcerpt: "x" },
            ],
            inspectedPaths: ["doc-a.md#h1"],
            summary: "Complete",
          },
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Covered",
              conceptTags: [],
              affectedSections: [{ fileId: "doc-a.md", headingSlug: "h1" }],
              dependsOn: [],
            },
          ],
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
    ])("gateG04: $label", ({ overrides, expected }) => {
      expect(gateG04(createInitialAgentGraphState(overrides))).toBe(expected);
    });

    it.each<{
      label: string;
      permissionMode: "safe" | "semi_auto" | "full_auto";
      unresolvedCount: number;
      actions: PendingFileLifecycleAction[];
      searchLoopOrigin?: "G04_EVIDENCE_GAP" | "G05_VACUUM" | null;
      staleRegenerationQueue?: string[];
      expected: string;
    }>([
      {
        label: "mixed-batch priority 1: G05_VACUUM takes precedence over stale queue & unresolved -> search_discovery_node",
        permissionMode: "safe",
        unresolvedCount: 1,
        actions: [],
        searchLoopOrigin: "G05_VACUUM",
        staleRegenerationQueue: ["dec_stale_1"],
        expected: SEARCH_DISCOVERY_NODE,
      },
      {
        label: "mixed-batch priority 2: stale_regeneration_queue takes precedence over unresolved -> assumption_extractor_node",
        permissionMode: "safe",
        unresolvedCount: 1,
        actions: [],
        staleRegenerationQueue: ["dec_stale_1"],
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "unresolved decisions -> hitl_clarification_node",
        permissionMode: "full_auto",
        unresolvedCount: 1,
        actions: [],
        expected: HITL_CLARIFICATION_NODE,
      },
      {
        label: "unapproved DELETE_FILE in safe mode -> hitl_clarification_node",
        permissionMode: "safe",
        unresolvedCount: 0,
        actions: [
          { actionId: "d1", type: "DELETE_FILE", relativePath: "old.md", fileId: "f1", rationale: "obsolete" },
        ],
        expected: HITL_CLARIFICATION_NODE,
      },
      {
        label: "unapproved DELETE_FILE in semi_auto mode -> hitl_clarification_node",
        permissionMode: "semi_auto",
        unresolvedCount: 0,
        actions: [
          { actionId: "d1", type: "DELETE_FILE", relativePath: "old.md", fileId: "f1", rationale: "obsolete" },
        ],
        expected: HITL_CLARIFICATION_NODE,
      },
      {
        label: "unapproved DELETE_FILE in full_auto mode -> post_settlement_viability_gate_node",
        permissionMode: "full_auto",
        unresolvedCount: 0,
        actions: [
          { actionId: "d1", type: "DELETE_FILE", relativePath: "old.md", fileId: "f1", rationale: "obsolete" },
        ],
        expected: POST_SETTLEMENT_VIABILITY_GATE_NODE,
      },
      {
        label: "approved DELETE_FILE in safe mode -> post_settlement_viability_gate_node",
        permissionMode: "safe",
        unresolvedCount: 0,
        actions: [
          {
            actionId: "d1",
            type: "DELETE_FILE",
            relativePath: "old.md",
            fileId: "f1",
            rationale: "obsolete",
            approved: true,
          },
        ],
        expected: POST_SETTLEMENT_VIABILITY_GATE_NODE,
      },
      {
        label: "all decisions resolved and no deletions -> post_settlement_viability_gate_node",
        permissionMode: "safe",
        unresolvedCount: 0,
        actions: [
          { actionId: "c1", type: "CREATE_FILE", relativePath: "new.md", rationale: "new spec" },
        ],
        expected: POST_SETTLEMENT_VIABILITY_GATE_NODE,
      },
    ])(
      "gateG05: $label",
      ({
        permissionMode,
        unresolvedCount,
        actions,
        searchLoopOrigin,
        staleRegenerationQueue,
        expected,
      }) => {
        const state = createInitialAgentGraphState({
          user_request: {
            prompt: "test",
            workspaceId: "ws-1",
            turnId: "t-1",
            targetFileIds: [],
            permissionMode,
            selectedSystem2ModelId: "google/gemini-3.8-flash",
          },
          searchLoopOrigin: searchLoopOrigin ?? null,
          stale_regeneration_queue: staleRegenerationQueue ?? [],
          unresolved_ledger:
            unresolvedCount > 0
              ? [
                  {
                    decisionId: "dec-u1",
                    topicSlug: "t",
                    questionPrompt: "q",
                    conceptTags: [],
                    reason: "ambiguous",
                  },
                ]
              : [],
          pending_file_actions: actions,
        });
        expect(gateG05(state)).toBe(expected);
      },
    );

    it.each<{
      label: string;
      overrides: Partial<AgentGraphState>;
      expected: string;
    }>([
      {
        label: "unconstrained assumptions with empty scored_decisions (Anti-Domino bypass) -> jev_conformal_scorer_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Confirmed override assumption",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
            },
          ],
          scored_decisions: [],
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
      {
        label: "partial scored_decisions missing one unconstrained assumption ID -> jev_conformal_scorer_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Already scored",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
            },
            {
              assumptionId: "a2",
              statement: "Not yet scored",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
            },
          ],
          scored_decisions: [{ decisionId: "a1", status: "APPROVED_DIRECT" }],
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
      {
        label: "all unconstrained assumptions matched by decisionId -> post_settlement_viability_gate_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Resolved via HITL",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
            },
          ],
          scored_decisions: [{ decisionId: "a1", status: "APPROVED_DIRECT" }],
        },
        expected: POST_SETTLEMENT_VIABILITY_GATE_NODE,
      },
      {
        label: "Wave-4 Post-HITL Guard (revalidation_wave_depth >= 4) skips Node 6b -> ledger_commit_node",
        overrides: {
          revalidation_wave_depth: 4,
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Settled at Wave-4 cutoff",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
            },
          ],
          scored_decisions: [{ decisionId: "a1", status: "APPROVED_DIRECT" }],
        },
        expected: LEDGER_COMMIT_NODE,
      },
      {
        label: "all assumptions constrainedByPrior -> post_settlement_viability_gate_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "a1",
              statement: "Preserved prior",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
              constrainedByPrior: true,
            },
          ],
          scored_decisions: [],
        },
        expected: POST_SETTLEMENT_VIABILITY_GATE_NODE,
      },
    ])("gateAfterHitlClarification: $label", ({ overrides, expected }) => {
      expect(gateAfterHitlClarification(createInitialAgentGraphState(overrides))).toBe(expected);
    });

    it.each<{
      label: string;
      overrides: Partial<AgentGraphState>;
      expected: string;
    }>([
      {
        label: "priority 1: question_queue populated (Wave-4 pre-commit HITL / Path C) -> hitl_clarification_node",
        overrides: {
          question_queue: {
            questions: [
              {
                questionId: "psvg_q1",
                topicSlug: "storage",
                questionPrompt: "Confirm stale child?",
                options: [
                  { optionKey: "keep", neutralSummary: "Keep" },
                  { optionKey: "reopen", neutralSummary: "Reopen" },
                ],
              },
            ],
          },
          stale_regeneration_queue: ["dec_stale"],
        },
        expected: HITL_CLARIFICATION_NODE,
      },
      {
        label: "priority 2: stale_regeneration_queue non-empty -> assumption_extractor_node",
        overrides: {
          stale_regeneration_queue: ["dec_stale_regen"],
        },
        expected: ASSUMPTION_EXTRACTOR_NODE,
      },
      {
        label: "priority 3: pending ATMS_STALE_RESCORE assumption not yet approved -> jev_conformal_scorer_node",
        overrides: {
          assumptions: [
            {
              assumptionId: "dec_child_rescore",
              reopenedFromDecisionId: "dec_child_1",
              revalidationOrigin: "ATMS_STALE_RESCORE",
              statement: "Rescore child after parent pivot",
              conceptTags: ["caching"],
              affectedSections: [],
              dependsOn: [],
            },
          ],
          scored_decisions: [],
        },
        expected: JEV_CONFORMAL_SCORER_NODE,
      },
      {
        label: "priority 4: revalidation_wave_depth < 4 with ready STALE child -> post_settlement_viability_gate_node",
        overrides: {
          revalidation_wave_depth: 1,
          master_ledger: {
            dec_parent: {
              decisionId: "dec_parent",
              topicSlug: "db",
              questionPrompt: "DB?",
              conceptTags: ["data_modeling"],
              selectedOptionKey: "postgres",
              selectionRationale: "ACID",
              runnerUpOptionKey: null,
              evaluatedAlternatives: [],
              status: "APPROVED_DIRECT",
              lifecycleStatus: "IN",
              impactTier: "CORE_ARCHITECTURAL",
              isLoadBearing: true,
              provenance: "USER_EXPLICIT_HITL",
              couplingLevel: 1.5,
              rollbackCost: 1.5,
              dependsOn: [],
              dependedBy: ["dec_child"],
              affectedSections: [],
            },
            dec_child: {
              decisionId: "dec_child",
              topicSlug: "orm",
              questionPrompt: "ORM?",
              conceptTags: ["data_modeling"],
              selectedOptionKey: "drizzle",
              selectionRationale: "Type-safe",
              runnerUpOptionKey: null,
              evaluatedAlternatives: [],
              status: "APPROVED_DIRECT",
              lifecycleStatus: "STALE",
              impactTier: "PERIPHERAL",
              isLoadBearing: false,
              provenance: "SYSTEM1_PRIMARY_DIRECT",
              couplingLevel: 0.5,
              rollbackCost: 0.5,
              dependsOn: ["dec_parent"],
              dependedBy: [],
              affectedSections: [],
            },
          },
          ledger_edges: [
            {
              edgeId: "e_child_parent",
              sourceDecisionId: "dec_child",
              targetDecisionId: "dec_parent",
              relation: "DEPENDS_ON",
            },
          ],
        },
        expected: POST_SETTLEMENT_VIABILITY_GATE_NODE,
      },
      {
        label: "priority 5: settled ledger with no ready STALE child -> ledger_commit_node",
        overrides: {
          revalidation_wave_depth: 1,
        },
        expected: LEDGER_COMMIT_NODE,
      },
      {
        label: "priority 5: revalidation_wave_depth >= 4 terminates wave loop -> ledger_commit_node",
        overrides: {
          revalidation_wave_depth: 4,
          master_ledger: {
            dec_child: {
              decisionId: "dec_child",
              topicSlug: "orm",
              questionPrompt: "ORM?",
              conceptTags: ["data_modeling"],
              selectedOptionKey: "drizzle",
              selectionRationale: "Type-safe",
              runnerUpOptionKey: null,
              evaluatedAlternatives: [],
              status: "APPROVED_DIRECT",
              lifecycleStatus: "STALE",
              impactTier: "PERIPHERAL",
              isLoadBearing: false,
              provenance: "SYSTEM1_PRIMARY_DIRECT",
              couplingLevel: 0.5,
              rollbackCost: 0.5,
              dependsOn: [],
              dependedBy: [],
              affectedSections: [],
            },
          },
        },
        expected: LEDGER_COMMIT_NODE,
      },
    ])("gateGPSVG: $label", ({ overrides, expected }) => {
      expect(gateGPSVG(createInitialAgentGraphState(overrides))).toBe(expected);
    });

    it.each<{ label: string; overrides: Partial<AgentGraphState>; expected: string }>([
      {
        label: "no invalidations, no prose syncs, no file actions -> direct_response_node",
        overrides: {},
        expected: DIRECT_RESPONSE_NODE,
      },
      {
        label: "targetFileIds alone with zero mutations -> direct_response_node (Wave 5.2 non-empty mutation guard)",
        overrides: {
          user_request: {
            prompt: "edit",
            workspaceId: "ws-1",
            turnId: "t-1",
            targetFileIds: ["doc.md"],
            permissionMode: "safe" as const,
            selectedSystem2ModelId: "google/gemini-3.8-flash",
          },
        },
        expected: DIRECT_RESPONSE_NODE,
      },
      {
        label: "invalidation_map non-empty -> workspace_mutator_node",
        overrides: { invalidation_map: { d1: [{ fileId: "doc.md", headingSlug: "intro" }] } },
        expected: WORKSPACE_MUTATOR_NODE,
      },
      {
        label: "prose_ref_sync_targets non-empty -> workspace_mutator_node",
        overrides: {
          prose_ref_sync_targets: [{ fileId: "doc.md", headingSlug: "intro" }],
        },
        expected: WORKSPACE_MUTATOR_NODE,
      },
      {
        label: "pending_file_actions non-empty -> workspace_mutator_node",
        overrides: {
          pending_file_actions: [
            { actionId: "c1", type: "CREATE_FILE" as const, relativePath: "docs/new.md", rationale: "draft" },
          ],
        },
        expected: WORKSPACE_MUTATOR_NODE,
      },
    ])("gateG06: $label", ({ overrides, expected }) => {
      expect(gateG06(createInitialAgentGraphState(overrides))).toBe(expected);
    });
  });

  // =========================================================================
  // Suite 3: End-to-End Native Graph Execution Paths
  // =========================================================================
  describe("3. End-to-End Native Graph Execution Paths", () => {
    it("executes CHAT_ONLY fast path: Node 1 -> G-01 -> Node 9 -> END", async () => {
      const provider = createMockWorkspaceProvider();
      const { ctx } = createRuntimeContext(provider, { threadId: "th-chat-only" });
      const runner = createElixentAgentGraph();

      const initialState = createInitialAgentGraphState({
        user_request: {
          prompt: "Hello there, how are you?",
          workspaceId: provider.workspaceId,
          turnId: "turn-chat-1",
          targetFileIds: [],
          permissionMode: "safe",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
      });

      const { yields, finalState } = await collectGraphStream(runner, initialState, ctx);

      expect(yields.map((y) => y.nodeId)).toEqual([
        INTENT_AND_SCOPE_ROUTER_NODE,
        DIRECT_RESPONSE_NODE,
      ]);
      expect(finalState.classified_intent).toBe("CHAT_ONLY");
      expect(finalState.messages.some((m) => m.role === "assistant")).toBe(true);
      expect(provider.writeDecisionLedger).not.toHaveBeenCalled();
      expect(provider.mergeSectionThreeWay).not.toHaveBeenCalled();
    });

    it("executes WORKSPACE_READ_SEARCH path: Node 1 -> G-01 -> Node 2 -> G-02 -> Node 9 -> END", async () => {
      const provider = createMockWorkspaceProvider();
      const { ctx } = createRuntimeContext(provider, { threadId: "th-read-search" });
      const runner = createElixentAgentGraph();

      const initialState = createInitialAgentGraphState({
        user_request: {
          prompt: "Summarize the caching architecture documentation",
          workspaceId: provider.workspaceId,
          turnId: "turn-search-1",
          targetFileIds: ["cache.md"],
          permissionMode: "safe",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
      });

      const { yields, finalState } = await collectGraphStream(runner, initialState, ctx);

      expect(yields.map((y) => y.nodeId)).toEqual([
        INTENT_AND_SCOPE_ROUTER_NODE,
        SEARCH_DISCOVERY_NODE,
        DIRECT_RESPONSE_NODE,
      ]);
      expect(finalState.classified_intent).toBe("WORKSPACE_READ_SEARCH");
      expect(finalState.search_report.evidenceItems.length).toBeGreaterThan(0);
      expect(finalState.messages.some((m) => m.role === "assistant")).toBe(true);
    });

    it("executes FAST_LOCAL_EDIT path: Node 1 -> G-01 -> Node 2 -> G-02 -> Node 8 -> END with ghost_hunk_proposed", async () => {
      const provider = createMockWorkspaceProvider();
      const { ctx, events } = createRuntimeContext(provider, {
        threadId: "th-fast-edit",
        permissionMode: "safe",
      });
      const runner = createElixentAgentGraph();

      const initialState = createInitialAgentGraphState({
        user_request: {
          prompt: "Fix typo and polish the caching paragraph",
          workspaceId: provider.workspaceId,
          turnId: "turn-fast-1",
          targetFileIds: ["cache.md"],
          permissionMode: "safe",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
      });

      const { yields, finalState } = await collectGraphStream(runner, initialState, ctx);

      expect(yields.map((y) => y.nodeId)).toEqual([
        INTENT_AND_SCOPE_ROUTER_NODE,
        SEARCH_DISCOVERY_NODE,
        WORKSPACE_MUTATOR_NODE,
      ]);
      expect(finalState.classified_intent).toBe("FAST_LOCAL_EDIT");
      expect(finalState.invalidation_map).toEqual({});
      expect(provider.mergeSectionThreeWay).toHaveBeenCalledTimes(1);
      expect(events.some((e) => e.type === "ghost_hunk_proposed")).toBe(true);
    });

    it("executes full 8-node architectural modification pipeline (with Node 6b viability gate) with encrypted checkpoints and ledger commit", async () => {
      const provider = createMockWorkspaceProvider();
      const { ctx } = createRuntimeContext(provider, { threadId: "th-arch-full" });
      const runner = createElixentAgentGraph();

      const initialState = createInitialAgentGraphState({
        user_request: {
          prompt: "Update database architecture design for modular caching",
          workspaceId: provider.workspaceId,
          turnId: "turn-arch-1",
          targetFileIds: ["cache.md"],
          permissionMode: "safe",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
      });

      const { yields, finalState } = await collectGraphStream(runner, initialState, ctx);

      expect(yields.map((y) => y.nodeId)).toEqual([
        INTENT_AND_SCOPE_ROUTER_NODE,
        SEARCH_DISCOVERY_NODE,
        ASSUMPTION_EXTRACTOR_NODE,
        CONFLICT_AND_WEIGHT_GATE_NODE,
        JEV_CONFORMAL_SCORER_NODE,
        POST_SETTLEMENT_VIABILITY_GATE_NODE,
        LEDGER_COMMIT_NODE,
        WORKSPACE_MUTATOR_NODE,
      ]);

      expect(finalState.classified_intent).toBe("ARCHITECTURAL_MODIFICATION");
      expect(Object.keys(finalState.master_ledger).length).toBeGreaterThan(0);
      expect(finalState.unresolved_ledger).toEqual([]);
      expect(finalState.invalidation_map).toEqual({});
      expect(provider.writeDecisionLedger).toHaveBeenCalledTimes(1);
      expect(provider.mergeSectionThreeWay).toHaveBeenCalledTimes(1);

      // Every completed node persisted 1 encrypted AES-256-GCM checkpoint row
      const persisted = Array.from(checkpointRows.values()).filter(
        (r) => r.threadId === "th-arch-full",
      );
      expect(persisted).toHaveLength(8);
      for (const row of persisted) {
        const parsed = JSON.parse(row.encryptedStateBlob.toString("utf-8"));
        expect(isEncryptedCheckpointEnvelope(parsed)).toBe(true);
      }
    });
  });

  // =========================================================================
  // Suite 4: Native HITL Interrupt & Checkpoint Resumption Lifecycle
  // =========================================================================
  describe("4. Native HITL Clarification Interrupt & Checkpoint Resumption", () => {
    it("suspends at hitl_clarification_node on unresolved JEV output and resumes cleanly into post_settlement_viability_gate_node -> ledger_commit_node -> workspace_mutator_node", async () => {
      mockEvaluateDecisionsPass1.mockImplementationOnce(async (items) => ({
        succeeded: items.map((item: { decisionId: string; options: Array<{ optionKey: string }> }) => {
          const optionViabilityNoul: Record<string, number> = {};
          const comparativeChoice: Record<string, number> = {};
          const equalProb = Number((1 / Math.max(1, item.options.length)).toFixed(4));
          for (const opt of item.options) {
            optionViabilityNoul[opt.optionKey] = 0.85;
            comparativeChoice[opt.optionKey] = equalProb;
          }
          return {
            decisionId: item.decisionId,
            evaluatedByModelId: "google/gemini-decision-1",
            locale: "en" as const,
            optionViabilityNoul,
            comparativeChoice,
            pAbstain: 0.05,
            requiresUserPreference: 0.92,
            hasConflictingWorkspaceEvidence: 0.05,
            couplingLevel: 1.8,
            couplingConfidence: 0.9,
            rollbackCost: 1.8,
            rollbackConfidence: 0.9,
            evidenceGrounding: 0.85,
            evidenceGroundingConfidence: 0.9,
          };
        }),
        failedChunks: [],
        usage: [],
      }));

      mockEvaluateDecisionsPass2.mockImplementationOnce(async (targets) => ({
        succeeded: targets.map(
          (target: {
            item: { decisionId: string };
            candidateOptionKeys: readonly string[];
          }) => {
            const rawChoiceProbabilities: Record<string, number> = {
              equally_viable_user_preference: 0.4,
            };
            const perOpt = Number(
              (0.6 / Math.max(1, target.candidateOptionKeys.length)).toFixed(4),
            );
            for (const key of target.candidateOptionKeys) {
              rawChoiceProbabilities[key] = perOpt;
            }
            return {
              decisionId: target.item.decisionId,
              evaluatedByModelId: "google/gemini-decision-1",
              rawChoiceProbabilities,
            };
          },
        ),
        failedChunks: [],
        usage: [],
      }));

      const provider = createMockWorkspaceProvider();
      const runner = createElixentAgentGraph();
      const threadId = "th-hitl-e2e-1";

      // Pass 1: Runs Node 1 -> 2 -> 3 -> 4 -> 5 -> G-05 -> Node 6 (INTERRUPTED)
      const pass1 = createRuntimeContext(provider, { threadId, turnId: "turn-hitl-1" });
      const initialState = createInitialAgentGraphState({
        user_request: {
          prompt: "Modify sync system architecture protocol",
          workspaceId: provider.workspaceId,
          turnId: "turn-hitl-1",
          targetFileIds: ["sync.md"],
          permissionMode: "safe",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
      });

      const { yields: yields1, finalState: suspendedState } = await collectGraphStream(
        runner,
        initialState,
        pass1.ctx,
      );

      const lastYield1 = yields1[yields1.length - 1];
      expect(lastYield1.nodeId).toBe(HITL_CLARIFICATION_NODE);
      expect(lastYield1.status).toBe("INTERRUPTED");
      expect(lastYield1.interruptReason).toBe("HITL_CLARIFICATION_REQUIRED");
      expect(suspendedState.question_queue?.questions).toHaveLength(1);
      const pendingQuestion = suspendedState.question_queue!.questions[0];
      const chosenOptionKey = pendingQuestion.options[0].optionKey;

      const checkpoint1 = await runner.loadLatestCheckpoint(provider.workspaceId, threadId);
      expect(checkpoint1?.status).toBe("INTERRUPTED");
      expect(checkpoint1?.nodeId).toBe(HITL_CLARIFICATION_NODE);

      // Pass 2: Resume from encrypted checkpoint with user's choice -> Node 6 -> Node 6b -> Node 7 -> Node 8 -> END
      const pass2 = createRuntimeContext(provider, { threadId, turnId: "turn-hitl-2" });
      const { yields: yields2, finalState: resumedState } = await collectGraphStream(
        runner,
        {
          resumeFromCheckpoint: true,
          stateOverrides: {
            clarification_answers: {
              answers: [
                {
                  questionId: pendingQuestion.questionId,
                  selectedOptionKey: chosenOptionKey,
                  customNotes: "Selected option fits offline architecture.",
                },
              ],
            },
          },
        },
        pass2.ctx,
      );

      expect(yields2.map((y) => y.nodeId)).toEqual([
        HITL_CLARIFICATION_NODE,
        POST_SETTLEMENT_VIABILITY_GATE_NODE,
        LEDGER_COMMIT_NODE,
        WORKSPACE_MUTATOR_NODE,
      ]);
      expect(resumedState.question_queue).toBeNull();
      expect(resumedState.unresolved_ledger).toEqual([]);
      expect(
        resumedState.master_ledger[pendingQuestion.questionId]?.selectedOptionKey,
      ).toBe(chosenOptionKey);
      expect(
        resumedState.master_ledger[pendingQuestion.questionId]?.provenance,
      ).toBe("USER_EXPLICIT_HITL");
      expect(resumedState.invalidation_map).toEqual({});
      expect(provider.writeDecisionLedger).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // Suite 5: Financial Gate Native Interrupt & Multi-Thread Isolation
  // =========================================================================
  describe("5. Financial Gate Interrupt & Multi-Thread Checkpoint Isolation", () => {
    it("freezes graph immediately with INSUFFICIENT_CREDITS when a metered node cannot afford reservation", async () => {
      creditGateControl.failOnNodeId = SEARCH_DISCOVERY_NODE;
      creditGateControl.availableMicro = 150;
      creditGateControl.requiredMicro = 420_000;

      const provider = createMockWorkspaceProvider();
      const { ctx, events } = createRuntimeContext(provider, {
        threadId: "th-credit-stop",
      });
      const runner = createElixentAgentGraph();

      const initialState = createInitialAgentGraphState({
        user_request: {
          prompt: "Update security architecture spec",
          workspaceId: provider.workspaceId,
          turnId: "turn-broke",
          targetFileIds: ["cache.md"],
          permissionMode: "safe",
          selectedSystem2ModelId: "google/gemini-4-argon",
        },
      });

      const { yields } = await collectGraphStream(runner, initialState, ctx);

      expect(yields.map((y) => [y.nodeId, y.status])).toEqual([
        [INTENT_AND_SCOPE_ROUTER_NODE, "COMPLETED"],
        [SEARCH_DISCOVERY_NODE, "INTERRUPTED"],
      ]);
      expect(yields[1].interruptReason).toBe("INSUFFICIENT_CREDITS");
      expect(yields[1].interruptPayload).toEqual({
        availableMicro: 150,
        requiredMicro: 420_000,
      });
      expect(events.some((e) => e.type === "interrupt")).toBe(true);
      expect(events.some((e) => e.type === "done")).toBe(false);

      const saved = await runner.loadLatestCheckpoint(provider.workspaceId, "th-credit-stop");
      expect(saved?.status).toBe("INTERRUPTED");
      expect(saved?.nodeId).toBe(SEARCH_DISCOVERY_NODE);
    });

    it("isolates encrypted checkpoints cleanly across concurrent thread IDs", async () => {
      const providerA = createMockWorkspaceProvider("ws-iso-a");
      const providerB = createMockWorkspaceProvider("ws-iso-b");
      const runner = createElixentAgentGraph();

      const ctxA = createRuntimeContext(providerA, { threadId: "thread-isolated-A" }).ctx;
      const ctxB = createRuntimeContext(providerB, { threadId: "thread-isolated-B" }).ctx;

      await runner.invoke(
        createInitialAgentGraphState({
          user_request: {
            prompt: "Hello from Thread A",
            workspaceId: "ws-iso-a",
            turnId: "turn-a",
            targetFileIds: [],
            permissionMode: "safe",
            selectedSystem2ModelId: "google/gemini-3.8-flash",
          },
        }),
        ctxA,
      );

      await runner.invoke(
        createInitialAgentGraphState({
          user_request: {
            prompt: "Hello from Thread B",
            workspaceId: "ws-iso-b",
            turnId: "turn-b",
            targetFileIds: [],
            permissionMode: "full_auto",
            selectedSystem2ModelId: "google/gemini-4-argon",
          },
        }),
        ctxB,
      );

      const snapA = await runner.loadLatestCheckpoint("ws-iso-a", "thread-isolated-A");
      const snapB = await runner.loadLatestCheckpoint("ws-iso-b", "thread-isolated-B");

      expect(snapA?.state.user_request.prompt).toBe("Hello from Thread A");
      expect(snapB?.state.user_request.prompt).toBe("Hello from Thread B");
      expect(snapA?.state.user_request.permissionMode).toBe("safe");
      expect(snapB?.state.user_request.permissionMode).toBe("full_auto");
    });
  });
});
