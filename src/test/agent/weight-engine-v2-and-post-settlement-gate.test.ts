/**
 * Test Suite: Weight Engine v2, Post-Settlement Viability Gate, v2 Checkpoints & 9+1 Topology (SRS-01 §6)
 *
 * Covers 100% of SRS-01 §6 verification criteria:
 * 1. Runtime Engine, v: 2 Gzip Checkpoints & Reducers (maxSuperSteps=35, v1/v2 roundtrip, ZK leak guard)
 * 2. 9+1 Topology, Routing Gates & Fail-Closed Boundaries (PSVG 4-wave cap, G-04/G-05/G-06/AfterHitl, Node 1/2/3/9)
 * 3. v2.1.0 Ledger, OCC 1-shot Rebase & 4 Graph Tools (encrypted vault_file_commit_required, IN-only)
 * 4. 6-Component Change Weight (36/22/20/10/7/5), Post-Order DFS EE2, Three-Zone Gate & O(N) Retriever
 */

import crypto from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DEFAULT_MAX_SUPER_STEPS,
  ElixentNativeGraphRunner,
  MaxSuperStepsExceededError,
  type AgentRuntimeContext,
  type AgentGraphNodeFn,
} from "@/core/agent/engine/runner";
import {
  createInitialAgentGraphState,
  applyStateDelta,
  type AgentGraphState,
} from "@/core/agent/state";
import {
  MAX_REVALIDATION_WAVES,
  reduceScoredDecisions,
} from "@/core/agent/reducers";
import {
  encryptAgentGraphState,
  decryptAgentGraphState,
  assertNoVaultPlaintextLeak,
  CheckpointVaultLeakError,
  type EncryptedCheckpointEnvelopeV1,
} from "@/core/agent/checkpoint-serializer";
import {
  gateG04,
  gateG05,
  gateG06,
  gateAfterHitlClarification,
  SEARCH_DISCOVERY_NODE,
  ASSUMPTION_EXTRACTOR_NODE,
  JEV_CONFORMAL_SCORER_NODE,
  HITL_CLARIFICATION_NODE,
  POST_SETTLEMENT_VIABILITY_GATE_NODE,
  LEDGER_COMMIT_NODE,
  WORKSPACE_MUTATOR_NODE,
  DIRECT_RESPONSE_NODE,
} from "@/core/agent/graph";
import { intentAndScopeRouterNode } from "@/core/agent/nodes/orchestrator-node";
import { rawSearchDiscoveryNode } from "@/core/agent/nodes/search-nodes";
import { rawAssumptionExtractorNode } from "@/core/agent/nodes/assumption-and-linker-nodes";
import { rawDirectResponseNode } from "@/core/agent/nodes/direct-response-node";
import {
  rawPostSettlementViabilityGateNode,
  ledgerCommitNode,
} from "@/core/agent/nodes/resolution-and-ledger-nodes";
import {
  DecisionLedgerConflictError,
  type IWorkspaceProvider,
} from "@/core/workspace/provider";
import { createDecisionGraphTools } from "@/core/agent/tools/decision-graph-tools";
import {
  type ATMSDecisionNode,
  type DecisionLedgerDocument,
  type DirectedDecisionEdge,
} from "@/core/agent/atms/dag";
import {
  computeDecisionChangeWeight,
  recomputeEffectiveWeightsPostOrder,
  routeRelationalLinkConfidence,
  evaluateAntiDominoGate,
} from "@/core/agent/atms/invalidation";
import {
  DEFAULT_MAX_CANDIDATE_DECISIONS,
  retrieveCandidatePriorDecisionsBatch,
} from "@/core/agent/atms/candidate-retriever";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
  redactVaultPlaintextsForState,
} from "@/lib/vault/ephemeral-memory-map";
import {
  AllKeysExhaustedError,
  CircuitBreakerOpenError,
  RedisUnavailableError,
} from "@/lib/ai/key-rotation";
import {
  DEFAULT_ARABIC_PRIMARY_MODEL,
  type SystemOneSharedContextRequest,
  type SystemOneSharedContextResult,
} from "@/lib/jev/client";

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

const mockCheckpointStore = vi.hoisted(() => new Map<string, Buffer>());

vi.mock("@/lib/ai/client", () => ({
  executeStreamingGeneration: mockExecuteStreamingGeneration,
  executeStructuredGeneration: mockExecuteStructuredGeneration,
  executeToolAgentGeneration: mockExecuteToolAgentGeneration,
}));

vi.mock("@/lib/ai/key-rotation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/key-rotation")>();
  return {
    ...actual,
    getApiKeys: mockGetApiKeys,
  };
});

vi.mock("@/lib/jev/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jev/client")>();
  return {
    ...actual,
    createSystemOneProvider: () => ({
      evaluateSharedContextPredicates: mockEvaluateSharedContextPredicates,
    }),
  };
});

vi.mock("@/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/db")>();
  return {
    ...actual,
    db: {
      insert: () => ({
        values: (row: { threadId: string; stepIndex: number; encryptedStateBlob: Buffer }) => ({
          onConflictDoUpdate: async () => {
            mockCheckpointStore.set(`${row.threadId}::${row.stepIndex}`, row.encryptedStateBlob);
          },
        }),
      }),
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => [],
            }),
          }),
        }),
      }),
    },
  };
});

function makeNode(
  decisionId: string,
  overrides: Partial<ATMSDecisionNode> = {},
): ATMSDecisionNode {
  return {
    decisionId,
    topicSlug: `topic_${decisionId}`,
    questionPrompt: `Decision prompt for ${decisionId}`,
    conceptTags: ["architecture"],
    selectedOptionKey: "opt_a",
    selectionRationale: `Rationale for ${decisionId}`,
    runnerUpOptionKey: "opt_b",
    evaluatedAlternatives: [
      {
        optionKey: "opt_a",
        neutralSummary: "Primary option A",
        rationaleAndPremises: "Premise A",
      },
      {
        optionKey: "opt_b",
        neutralSummary: "Secondary option B",
        rationaleAndPremises: "Premise B",
      },
    ],
    status: "APPROVED_DIRECT",
    lifecycleStatus: "IN",
    impactTier: "PERIPHERAL",
    isLoadBearing: false,
    dependsOn: [],
    dependedBy: [],
    affectedSections: [{ fileId: "doc.md", headingSlug: "architecture" }],
    evidenceRefs: [{ fileId: "doc.md", headingSlug: "architecture" }],
    confirmationCount: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeLedger(
  nodes: ATMSDecisionNode[],
  edges: DirectedDecisionEdge[] = [],
): DecisionLedgerDocument {
  const map: Record<string, ATMSDecisionNode> = {};
  for (const n of nodes) {
    map[n.decisionId] = n;
  }
  return {
    schemaVersion: "2.1.0",
    workspaceId: "ws-s1",
    updatedAt: "2026-12-01T00:00:00.000Z",
    taxonomy: null,
    nodes: map,
    edges,
    nogoods: [],
  };
}

function makeAgentState(overrides: Partial<AgentGraphState> = {}): AgentGraphState {
  return createInitialAgentGraphState({
    ...overrides,
    user_request: {
      prompt: "Default SRS-01 test prompt",
      workspaceId: "ws-s1",
      turnId: "turn-srs01",
      targetFileIds: [],
      permissionMode: "semi_auto",
      selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
      ...(overrides.user_request ?? {}),
    },
  });
}

function makeMockWorkspaceProvider(
  overrides: Partial<IWorkspaceProvider> = {},
): IWorkspaceProvider {
  return {
    workspaceId: "ws-s1",
    getTree: vi.fn().mockResolvedValue([]),
    listWorkspaceTree: vi.fn().mockResolvedValue([]),
    readFile: vi.fn().mockResolvedValue({ fileId: "doc.md", content: "", isEncrypted: false }),
    listHeadingsTree: vi.fn().mockResolvedValue({}),
    readSectionByHeading: vi.fn().mockResolvedValue({
      fileId: "doc.md",
      headingSlug: "architecture",
      headingText: "Architecture",
      headingLevel: 2,
      content: "## Architecture\nDefault body",
      contentHash: "a".repeat(64),
      ownBodyHash: "b".repeat(32),
      isEncrypted: false,
    }),
    searchLexicalWithASTBreadcrumb: vi.fn().mockResolvedValue([]),
    writeFile: vi.fn().mockResolvedValue({ fileId: "doc.md", version: 1 }),
    createFile: vi.fn().mockResolvedValue({ fileId: "doc.md", version: 1 }),
    deleteFile: vi.fn().mockResolvedValue(undefined),
    mergeSectionThreeWay: vi.fn().mockResolvedValue({ status: "MERGED", updatedContent: "" }),
    readDecisionLedger: vi.fn().mockResolvedValue({
      version: 1,
      document: makeLedger([]),
    }),
    writeDecisionLedger: vi.fn().mockResolvedValue({ version: 2 }),
    ...overrides,
  } as unknown as IWorkspaceProvider;
}

function makeRuntimeContext(
  workspaceProvider: IWorkspaceProvider,
  overrides: Partial<AgentRuntimeContext> = {},
): AgentRuntimeContext {
  return {
    threadId: "thread-srs01",
    turnId: "turn-srs01",
    workspaceId: "ws-s1",
    userId: "user-srs01",
    permissionMode: "semi_auto",
    selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
    workspaceProvider,
    ephemeralVaultPayloads: new Map(),
    liveDocumentSnapshots: new Map(),
    emitSseEvent: vi.fn(),
    currentStepIndex: 1,
    abortSignal: new AbortController().signal,
    ...overrides,
  };
}

describe("SRS-01 §6: Weight Engine v2, PSVG, v2 Checkpoints & 9+1 Topology", () => {
  const prevCheckpointKey = process.env.CHECKPOINT_ENCRYPTION_KEY;
  const prevNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckpointStore.clear();
    mockGetApiKeys.mockReturnValue([]);
    process.env.CHECKPOINT_ENCRYPTION_KEY = "srs01-test-checkpoint-secret-key-32b!";
  });

  afterEach(() => {
    if (prevCheckpointKey === undefined) {
      delete process.env.CHECKPOINT_ENCRYPTION_KEY;
    } else {
      process.env.CHECKPOINT_ENCRYPTION_KEY = prevCheckpointKey;
    }
    process.env.NODE_ENV = prevNodeEnv;
  });

  // --------------------------------------------------------------------------
  // §6.1 Runtime Engine, v: 2 Checkpoints & Reducers
  // --------------------------------------------------------------------------
  describe("6.1 Runtime Engine, v: 2 Gzip Checkpoints & Reducers", () => {
    it("emits v:2 gzip checkpoints, round-trips v:2 and legacy v:1, and enforces vault plaintext redaction", async () => {
      const state = makeAgentState({
        user_request: {
          prompt: "Repetitive prompt ".repeat(20),
          workspaceId: "ws-s1",
          turnId: "turn-ckpt",
          targetFileIds: [],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        },
      });

      const v2Buf = encryptAgentGraphState(state);
      const v2 = JSON.parse(v2Buf.toString("utf-8")) as {
        v: number;
        encoding: string;
        ct: string;
      };
      expect(v2.v).toBe(2);
      expect(v2.encoding).toBe("gzip");
      expect(Buffer.from(v2.ct, "base64").byteLength).toBeLessThan(
        Buffer.byteLength(JSON.stringify(state), "utf-8"),
      );
      expect(decryptAgentGraphState(v2Buf).user_request.prompt).toBe(
        state.user_request.prompt,
      );

      const derivedKey = Buffer.from(
        crypto.hkdfSync(
          "sha256",
          Buffer.from(process.env.CHECKPOINT_ENCRYPTION_KEY!, "utf-8"),
          Buffer.alloc(32, 0),
          "elixent:v1:checkpoint-encryption",
          32,
        ),
      );
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", derivedKey, iv);
      cipher.setAAD(Buffer.from("elixent:v1:checkpoint:agent_graph_state", "utf-8"));
      const ct = Buffer.concat([
        cipher.update(Buffer.from(JSON.stringify(state), "utf-8")),
        cipher.final(),
      ]);
      const v1: EncryptedCheckpointEnvelopeV1 = {
        __elixentEncrypted: true,
        v: 1,
        alg: "AES-256-GCM",
        innerType: "agent_graph_state",
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ct: ct.toString("base64"),
      };
      expect(
        decryptAgentGraphState(Buffer.from(JSON.stringify(v1), "utf-8"))
          .user_request.prompt,
      ).toBe(state.user_request.prompt);

      await runWithEphemeralVaultScope(async () => {
        const secret = "SECRET_PLAINTEXT_VALUE_99";
        storeEphemeralVaultSection("sec.md", "top", secret);
        const leakyState: AgentGraphState = {
          ...state,
          user_request: { ...state.user_request, prompt: `Leak ${secret}` },
        };
        expect(() =>
          assertNoVaultPlaintextLeak(JSON.stringify(leakyState)),
        ).toThrow(CheckpointVaultLeakError);

        const cleanState: AgentGraphState = {
          ...state,
          user_request: {
            ...state.user_request,
            prompt: redactVaultPlaintextsForState(`Leak ${secret}`),
          },
        };
        expect(() =>
          assertNoVaultPlaintextLeak(JSON.stringify(cleanState)),
        ).not.toThrow();
      });
    });

    it("enforces maxSuperSteps=35, monotonic stepIndex, search_loop_count reset, and reduceScoredDecisions merge", async () => {
      const observedSteps: number[] = [];
      const loopNode: AgentGraphNodeFn = async (_state, ctx) => {
        observedSteps.push(ctx.currentStepIndex ?? 0);
        return {
          status: "COMPLETED",
          stateDelta: {},
        };
      };

      const runner = new ElixentNativeGraphRunner({
        entryNodeId: "loop",
        nodes: { loop: loopNode },
        edges: { loop: () => "loop" },
        maxSuperSteps: DEFAULT_MAX_SUPER_STEPS,
      });

      const initialState = makeAgentState();

      await expect(
        runner.invoke(initialState, makeRuntimeContext(makeMockWorkspaceProvider())),
      ).rejects.toThrow(MaxSuperStepsExceededError);
      expect(observedSteps).toHaveLength(35);
      expect(observedSteps[0]).toBe(0);
      expect(observedSteps[34]).toBe(34);

      const afterSearch = applyStateDelta(initialState, { search_loop_count: 2 });
      expect(afterSearch.search_loop_count).toBe(2);
      const afterReset = applyStateDelta(afterSearch, { resetSearchLoopCount: true });
      expect(afterReset.search_loop_count).toBe(0);

      const mergedScores = reduceScoredDecisions(
        [
          {
            decisionId: "d1",
            topicSlug: "t1",
            questionPrompt: "Q1",
            conceptTags: [],
            selectedOptionKey: "a",
            selectionRationale: "old",
            runnerUpOptionKey: "b",
            evaluatedAlternatives: [],
            status: "APPROVED_DIRECT",
            impactTier: "PERIPHERAL",
            isLoadBearing: false,
          },
        ],
        [
          {
            decisionId: "d1",
            topicSlug: "t1",
            questionPrompt: "Q1",
            conceptTags: [],
            selectedOptionKey: "b",
            selectionRationale: "updated",
            runnerUpOptionKey: "a",
            evaluatedAlternatives: [],
            status: "APPROVED_CONSERVATIVE",
            impactTier: "CORE_ARCHITECTURAL",
            isLoadBearing: true,
          },
        ],
      );
      expect(mergedScores).toHaveLength(1);
      expect(mergedScores[0]?.selectedOptionKey).toBe("b");
    });
  });

  // --------------------------------------------------------------------------
  // §6.2 9+1 Topology, Routing Gates & Fail-Closed Boundaries
  // --------------------------------------------------------------------------
  describe("6.2 9+1 Topology, Routing Gates & Fail-Closed Boundaries", () => {
    it("PSVG executes SEMANTIC_EARLY_CUTOFF (>=0.85/0.80), RESCORE_EXISTING_OPTIONS (strips premises), REGENERATE_OPTION_SPACE (<=1 cap), and Wave-4 deferral", async () => {
      const parent = makeNode("p1", { lifecycleStatus: "IN" });
      const childCutoff = makeNode("c_cutoff", {
        lifecycleStatus: "STALE",
        dependsOn: ["p1"],
        affectedSections: [{ fileId: "doc.md", headingSlug: "cutoff" }],
      });
      const childRescore = makeNode("c_rescore", {
        lifecycleStatus: "STALE",
        dependsOn: ["p1"],
        affectedSections: [{ fileId: "doc.md", headingSlug: "rescore" }],
      });
      const childRegen = makeNode("c_regen", {
        lifecycleStatus: "STALE",
        dependsOn: ["p1"],
        affectedSections: [{ fileId: "doc.md", headingSlug: "regen" }],
      });

      mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
        results: [
          {
            pairOrDecisionId: "c_cutoff",
            selectedOptionRemainsValid: 0.85,
            optionSpaceRemainsViable: 0.8,
            pAbstain: 0.1,
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          },
          {
            pairOrDecisionId: "c_rescore",
            selectedOptionRemainsValid: 0.5,
            optionSpaceRemainsViable: 0.82,
            pAbstain: 0.1,
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          },
          {
            pairOrDecisionId: "c_regen",
            selectedOptionRemainsValid: 0.2,
            optionSpaceRemainsViable: 0.4,
            pAbstain: 0.1,
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          },
        ],
        failedChunks: [],
        usage: [
          {
            modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            inputTokens: 30,
            outputTokens: 0,
            cachedInputTokens: 0,
            latencyMs: 10,
            questionCount: 1,
          },
        ],
      });

      const state: AgentGraphState = makeAgentState({
        master_ledger: {
          p1: parent,
          c_cutoff: childCutoff,
          c_rescore: childRescore,
          c_regen: childRegen,
        },
        revalidation_wave_depth: 0,
      });

      const res = await rawPostSettlementViabilityGateNode(
        state,
        makeRuntimeContext(makeMockWorkspaceProvider()),
      );

      expect(res.stateDelta.cutoff_surviving_ids).toEqual(["c_cutoff"]);
      expect(res.stateDelta.prose_ref_sync_targets).toEqual([
        { fileId: "doc.md", headingSlug: "cutoff", proseRefSyncOnly: true },
      ]);
      expect(res.stateDelta.assumptions?.[0]?.assumptionId).toBe("c_rescore");
      expect(
        res.stateDelta.assumptions?.[0]?.neutralOptions?.every(
          (o) => !("rationaleAndPremises" in o),
        ),
      ).toBe(true);
      expect(res.stateDelta.regenerated_decision_ids).toEqual(["c_regen"]);
      expect(res.stateDelta.stale_regeneration_queue).toEqual(["c_regen"]);

      // REGENERATE_OPTION_SPACE <= 1/decision cap: already regenerated decision is deferred instead of re-queued
      mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
        results: [
          {
            pairOrDecisionId: "c_regen",
            selectedOptionRemainsValid: 0.2,
            optionSpaceRemainsViable: 0.4,
            pAbstain: 0.1,
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          },
        ],
        failedChunks: [],
        usage: [
          {
            modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            inputTokens: 10,
            outputTokens: 0,
            cachedInputTokens: 0,
            latencyMs: 5,
            questionCount: 1,
          },
        ],
      });
      const cappedRes = await rawPostSettlementViabilityGateNode(
        {
          ...state,
          master_ledger: { p1: parent, c_regen: childRegen },
          regenerated_decision_ids: ["c_regen"],
          revalidation_wave_depth: 1,
        },
        makeRuntimeContext(makeMockWorkspaceProvider()),
      );
      expect(cappedRes.stateDelta.stale_regeneration_queue).toBeUndefined();
      expect(cappedRes.stateDelta.deferredStaleDecisionIds).toEqual(["c_regen"]);

      mockEvaluateSharedContextPredicates.mockClear();
      const wave4State: AgentGraphState = {
        ...state,
        revalidation_wave_depth: MAX_REVALIDATION_WAVES,
      };
      const wave4Res = await rawPostSettlementViabilityGateNode(
        wave4State,
        makeRuntimeContext(makeMockWorkspaceProvider()),
      );
      expect(mockEvaluateSharedContextPredicates).not.toHaveBeenCalled();
      expect(wave4Res.stateDelta.deferredStaleDecisionIds).toEqual([
        "c_cutoff",
        "c_regen",
        "c_rescore",
      ]);
    });

    it("gates G-04, G-05, G-06, and gateAfterHitlClarification enforce exact priority and routing contracts", () => {
      const base = makeAgentState({
        user_request: {
          prompt: "Gates",
          workspaceId: "ws-s1",
          turnId: "turn-gates",
          targetFileIds: ["doc.md"],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        },
      });

      expect(gateG05({ ...base, searchLoopOrigin: "G05_VACUUM" })).toBe(
        SEARCH_DISCOVERY_NODE,
      );
      expect(
        gateG05({ ...base, stale_regeneration_queue: ["d1"] }),
      ).toBe(ASSUMPTION_EXTRACTOR_NODE);
      expect(
        gateG05({
          ...base,
          unresolved_ledger: [
            {
              decisionId: "d1",
              topicSlug: "t",
              questionPrompt: "q",
              conceptTags: [],
              reason: "CONFORMAL_ABSTENTION",
            },
          ],
        }),
      ).toBe(HITL_CLARIFICATION_NODE);
      expect(gateG05(base)).toBe(POST_SETTLEMENT_VIABILITY_GATE_NODE);

      expect(
        gateAfterHitlClarification({
          ...base,
          assumptions: [
            {
              assumptionId: "a_unscored",
              statement: "S",
              intentType: "DIRECT_USER_INSTRUCTION",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
              neutralOptions: [],
              constrainedByPrior: false,
            },
          ],
        }),
      ).toBe(JEV_CONFORMAL_SCORER_NODE);

      expect(
        gateAfterHitlClarification({
          ...base,
          revalidation_wave_depth: MAX_REVALIDATION_WAVES,
        }),
      ).toBe(LEDGER_COMMIT_NODE);

      expect(
        gateG04({
          ...base,
          assumptions: [
            {
              assumptionId: "a1",
              statement: "S",
              intentType: "DIRECT_USER_INSTRUCTION",
              conceptTags: [],
              affectedSections: [],
              dependsOn: [],
              neutralOptions: [],
              constrainedByPrior: true,
            },
          ],
        }),
      ).toBe(DIRECT_RESPONSE_NODE);

      expect(gateG06(base)).toBe(DIRECT_RESPONSE_NODE);
      expect(
        gateG06({
          ...base,
          invalidation_map: { d1: [{ fileId: "doc.md", headingSlug: "h" }] },
        }),
      ).toBe(WORKSPACE_MUTATOR_NODE);
    });

    it("Nodes 1, 2, 3, 9 fail closed on 503/429/CircuitBreakerOpen/AllKeysExhausted/RedisUnavailable/AbortError in non-test env, and Node 9 throws on fullStream error", async () => {
      process.env.NODE_ENV = "production";
      mockGetApiKeys.mockReturnValue(["prod-key"]);
      const provider = makeMockWorkspaceProvider();
      const ctx = makeRuntimeContext(provider);
      const base = makeAgentState({
        user_request: {
          prompt: "Test fail closed with architectural details",
          workspaceId: "ws-s1",
          turnId: "turn-fc",
          targetFileIds: [],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        },
      });

      const errors = [
        Object.assign(new Error("Service Unavailable"), { status: 503 }),
        Object.assign(new Error("Rate Limited"), { status: 429 }),
        new CircuitBreakerOpenError("google/gemini-2.5-pro", 30),
        new AllKeysExhaustedError(30),
        new RedisUnavailableError("Redis down"),
        Object.assign(new Error("Aborted"), { name: "AbortError" }),
      ];

      for (const err of errors) {
        mockExecuteStructuredGeneration.mockImplementationOnce(async () => {
          throw err;
        });
        await expect(intentAndScopeRouterNode(base, ctx)).rejects.toThrow(err);

        mockExecuteToolAgentGeneration.mockImplementationOnce(async () => {
          throw err;
        });
        await expect(rawSearchDiscoveryNode(base, ctx)).rejects.toThrow(err);

        mockExecuteStructuredGeneration.mockImplementationOnce(async () => {
          throw err;
        });
        await expect(rawAssumptionExtractorNode(base, ctx)).rejects.toThrow(err);
      }

      mockExecuteStreamingGeneration.mockResolvedValueOnce({
        fullStream: (async function* () {
          yield { type: "text-delta", textDelta: "partial" };
          yield { type: "error", error: new Error("Mid-stream failure") };
        })(),
        text: Promise.resolve("partial"),
        usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
      });

      await expect(rawDirectResponseNode(base, ctx)).rejects.toThrow(
        /Mid-stream failure/i,
      );

      const skippedRes = await rawPostSettlementViabilityGateNode(
        {
          ...base,
          revalidation_wave_depth: MAX_REVALIDATION_WAVES,
        },
        ctx,
      );
      expect(skippedRes.usage).toEqual(
        expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
      );
    });
  });

  // --------------------------------------------------------------------------
  // §6.3 v2.1.0 Ledger, OCC 1-shot Rebase & Graph Tools
  // --------------------------------------------------------------------------
  describe("6.3 v2.1.0 Ledger, OCC 1-shot Rebase & 4 Graph Tools", () => {
    it("Node 7 emits vault_file_commit_required for encrypted workspaces, performs 1-shot Rebase on OCC conflict, and fails closed on second conflict", async () => {
      const emitSseEvent = vi.fn();
      const encryptedProvider = makeMockWorkspaceProvider({
        listWorkspaceTree: vi.fn().mockResolvedValue([
          {
            fileId: "decisions.ledger.json",
            relativePath: "decisions.ledger.json",
            artifactRole: "decision_ledger",
            isEncrypted: true,
          },
        ]),
        readDecisionLedger: vi.fn().mockResolvedValue({
          version: 1,
          document: makeLedger([]),
        }),
      });

      const encState: AgentGraphState = makeAgentState({
        scored_decisions: [
          {
            decisionId: "dec_enc",
            topicSlug: "enc",
            questionPrompt: "Encrypted decision",
            conceptTags: ["security"],
            selectedOptionKey: "a",
            selectionRationale: "Secure",
            runnerUpOptionKey: "b",
            evaluatedAlternatives: [
              { optionKey: "a", neutralSummary: "A", rationaleAndPremises: "" },
            ],
            status: "APPROVED_DIRECT",
            impactTier: "CORE_ARCHITECTURAL",
            isLoadBearing: true,
          },
        ],
      });

      await ledgerCommitNode(
        encState,
        makeRuntimeContext(encryptedProvider, { emitSseEvent }),
      );
      expect(encryptedProvider.writeDecisionLedger).not.toHaveBeenCalled();
      expect(emitSseEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "vault_file_commit_required",
          fileId: "decisions.ledger.json",
        }),
      );

      const writeMock = vi
        .fn()
        .mockRejectedValueOnce(new DecisionLedgerConflictError("OCC conflict"))
        .mockResolvedValueOnce({ version: 3 });

      const rebaseProvider = makeMockWorkspaceProvider({
        readDecisionLedger: vi.fn().mockResolvedValue({
          version: 2,
          document: makeLedger([makeNode("dec_existing")]),
        }),
        writeDecisionLedger: writeMock,
      });

      const rebaseRes = await ledgerCommitNode(
        encState,
        makeRuntimeContext(rebaseProvider),
      );
      expect(rebaseRes.status).toBe("COMPLETED");
      expect(writeMock).toHaveBeenCalledTimes(2);

      const doubleConflictProvider = makeMockWorkspaceProvider({
        writeDecisionLedger: vi
          .fn()
          .mockRejectedValue(new DecisionLedgerConflictError("OCC conflict")),
      });
      await expect(
        ledgerCommitNode(encState, makeRuntimeContext(doubleConflictProvider)),
      ).rejects.toThrow(DecisionLedgerConflictError);
    });

    it("4 graph tools default to IN-only and exclude OVERRIDES/cycleGuardDowngraded edges from traversal", async () => {
      const ledger = makeLedger(
        [
          makeNode("n_in", { lifecycleStatus: "IN", questionPrompt: "Active cache" }),
          makeNode("n_stale", { lifecycleStatus: "STALE", questionPrompt: "Stale cache" }),
        ],
        [
          {
            edgeId: "n_in->n_stale:OVERRIDES",
            sourceDecisionId: "n_in",
            targetDecisionId: "n_stale",
            relation: "OVERRIDES",
            edgeStrength: "HARD_PREREQUISITE",
            confidence: 0.95,
            justification: "Override",
            source: "SYSTEM1_RELATIONAL_LINKER",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
          {
            edgeId: "n_in->n_stale:DEPENDS_ON",
            sourceDecisionId: "n_in",
            targetDecisionId: "n_stale",
            relation: "DEPENDS_ON",
            edgeStrength: "SOFT_ALIGNMENT",
            confidence: 0.7,
            justification: "Downgraded",
            source: "CYCLE_GUARD_DOWNGRADE",
            cycleGuardDowngraded: true,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      );

      const tools = createDecisionGraphTools(() => ledger);
      const toolOpts = { toolCallId: "tc1", messages: [], context: {} };
      const searchOut = (await tools.searchDecisionLedger.execute!(
        { query: "cache", includeInactive: false },
        toolOpts,
      )) as Array<{ decisionId: string }>;
      expect(searchOut.map((n) => n.decisionId)).toEqual(["n_in"]);

      const detailsOut = (await tools.getDecisionNodeDetails.execute!(
        { decisionId: "n_stale", includeInactive: false },
        toolOpts,
      )) as { node: ATMSDecisionNode | null };
      expect(detailsOut.node).toBeNull();

      const travOut = (await tools.traverseDecisionDependencies.execute!(
        { decisionId: "n_in", direction: "both", maxDepth: "all", includeInactive: false },
        toolOpts,
      )) as { visitedNodes: Array<{ decisionId: string }>; traversedEdges: unknown[] };
      expect(travOut.visitedNodes.map((n) => n.decisionId)).toEqual(["n_in"]);
      expect(travOut.traversedEdges).toHaveLength(0);

      const secOut = (await tools.getSectionGoverningDecisions.execute!(
        { fileId: "doc.md", headingSlug: "architecture", includeInactive: false },
        toolOpts,
      )) as { directNodes: Array<{ decisionId: string }> };
      expect(secOut.directNodes.map((n) => n.decisionId)).toEqual(["n_in"]);
    });
  });

  // --------------------------------------------------------------------------
  // §6.4 6-Component Change Weight, Post-Order DFS EE2, Three-Zone Gate & Retriever
  // --------------------------------------------------------------------------
  describe("6.4 6-Component Change Weight, Post-Order DFS EE2, Three-Zone Gate & O(N) Retriever", () => {
    it("computes exact 36/22/20/10/7/5 formula components, preserves local monotonicity, and promotes effectiveTotal via Post-Order DFS EE2", async () => {
      const leaf = makeNode("leaf", {
        impactTier: "CORE_ARCHITECTURAL",
        isLoadBearing: true,
        couplingLevel: 2,
        rollbackCost: 2,
        provenance: "USER_EXPLICIT_HITL",
        dominanceMargin: 1,
        evidenceGrounding: 1,
        confirmationCount: 5,
        dependsOn: ["mid"],
        affectedSections: [
          { fileId: "arch.md", headingSlug: "core", relativePath: "docs/architecture/core.md" },
          { fileId: "sec.md", headingSlug: "auth", relativePath: "docs/security/auth.md" },
        ],
      });
      const mid = makeNode("mid", {
        impactTier: "PERIPHERAL",
        couplingLevel: 0,
        rollbackCost: 0,
        provenance: "SYSTEM1_CONSERVATIVE",
        dependsOn: ["root"],
      });
      const root = makeNode("root", {
        impactTier: "PERIPHERAL",
        couplingLevel: 0,
        rollbackCost: 0,
        provenance: "SYSTEM1_CONSERVATIVE",
      });

      const edges: DirectedDecisionEdge[] = [
        {
          edgeId: "leaf->mid:DEPENDS_ON",
          sourceDecisionId: "leaf",
          targetDecisionId: "mid",
          relation: "DEPENDS_ON",
          edgeStrength: "HARD_PREREQUISITE",
          confidence: 0.95,
          justification: "Hard req",
          source: "SYSTEM1_RELATIONAL_LINKER",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        {
          edgeId: "mid->root:DEPENDS_ON",
          sourceDecisionId: "mid",
          targetDecisionId: "root",
          relation: "DEPENDS_ON",
          edgeStrength: "HARD_PREREQUISITE",
          confidence: 0.95,
          justification: "Hard req",
          source: "SYSTEM1_RELATIONAL_LINKER",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      ];

      const nodesRecord = { leaf, mid, root };
      const leafW = computeDecisionChangeWeight(leaf, nodesRecord, edges);
      const midW = computeDecisionChangeWeight(mid, nodesRecord, edges);
      expect(leafW.structural).toBe(36);
      expect(leafW.provenance).toBe(22);
      expect(leafW.topology).toBe(0);
      expect(midW.topology).toBeGreaterThan(0);
      expect(leafW.surface).toBeGreaterThan(midW.surface);
      expect(leafW.grounding).toBe(7);
      expect(leafW.empirical).toBe(5);

      const withUnrelated = {
        ...nodesRecord,
        unrelated_1: makeNode("unrelated_1"),
        unrelated_2: makeNode("unrelated_2"),
      };
      expect(computeDecisionChangeWeight(leaf, withUnrelated, edges).baseTotal).toBe(
        leafW.baseTotal,
      );

      const snapshotBefore = JSON.stringify(nodesRecord);
      const promoted = recomputeEffectiveWeightsPostOrder(
        ["leaf"],
        nodesRecord,
        edges,
      );
      expect(JSON.stringify(nodesRecord)).toBe(snapshotBefore);
      expect(promoted.root?.changeWeight?.effectiveTotal).toBeGreaterThan(
        promoted.root?.changeWeight?.baseTotal ?? 0,
      );
      expect(promoted.root?.impactTier).toBe("PERIPHERAL");

      // Node 7 SSOT: isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")
      let committedDoc: DecisionLedgerDocument | null = null;
      const ssotProvider = makeMockWorkspaceProvider({
        writeDecisionLedger: vi.fn().mockImplementation(async (doc: DecisionLedgerDocument) => {
          committedDoc = doc;
          return { version: 2 };
        }),
      });
      const ssotState = makeAgentState({
        scored_decisions: [
          {
            decisionId: "dec_periph_heavy",
            topicSlug: "heavy",
            questionPrompt: "Heavy peripheral decision",
            conceptTags: ["architecture"],
            selectedOptionKey: "a",
            selectionRationale: "Heavy",
            runnerUpOptionKey: "b",
            evaluatedAlternatives: [{ optionKey: "a", neutralSummary: "A", rationaleAndPremises: "" }],
            status: "APPROVED_DIRECT",
            impactTier: "PERIPHERAL",
            isLoadBearing: false,
            couplingLevel: 2,
            rollbackCost: 2,
            provenance: "USER_EXPLICIT_HITL",
            evidenceGrounding: 1,
          },
          {
            decisionId: "dec_periph_light",
            topicSlug: "light",
            questionPrompt: "Light peripheral decision",
            conceptTags: ["architecture"],
            selectedOptionKey: "a",
            selectionRationale: "Light",
            runnerUpOptionKey: "b",
            evaluatedAlternatives: [{ optionKey: "a", neutralSummary: "A", rationaleAndPremises: "" }],
            status: "APPROVED_CONSERVATIVE",
            impactTier: "PERIPHERAL",
            isLoadBearing: false,
            couplingLevel: 0,
            rollbackCost: 0,
          },
        ],
      });
      await ledgerCommitNode(ssotState, makeRuntimeContext(ssotProvider));
      expect(committedDoc!.nodes.dec_periph_heavy?.changeWeight?.effectiveTotal).toBeGreaterThanOrEqual(50);
      expect(committedDoc!.nodes.dec_periph_heavy?.isLoadBearing).toBe(true);
      expect(committedDoc!.nodes.dec_periph_light?.changeWeight?.effectiveTotal).toBeLessThan(50);
      expect(committedDoc!.nodes.dec_periph_light?.isLoadBearing).toBe(false);
    });

    it("enforces three-zone confidence routing, Anti-Domino dual safety check, and O(N) K=6 hybrid retriever", () => {
      const peripheralLow = makeNode("p_low", {
        impactTier: "PERIPHERAL",
        changeWeight: {
          total: 25,
          baseTotal: 25,
          effectiveTotal: 25,
          structural: 10,
          provenance: 10,
          topology: 0,
          surface: 2,
          grounding: 3,
          empirical: 0,
        },
      });
      const peripheralHigh = makeNode("p_high", {
        impactTier: "PERIPHERAL",
        changeWeight: {
          total: 42,
          baseTotal: 42,
          effectiveTotal: 42,
          structural: 18,
          provenance: 14,
          topology: 5,
          surface: 2,
          grounding: 3,
          empirical: 0,
        },
      });
      const allNodes = { p_low: peripheralLow, p_high: peripheralHigh };

      expect(routeRelationalLinkConfidence({ confidence: 0.44 }, peripheralHigh, allNodes)).toBe(
        "INDEPENDENT",
      );
      expect(routeRelationalLinkConfidence({ confidence: 0.55 }, peripheralLow, allNodes)).toBe(
        "INDEPENDENT",
      );
      expect(routeRelationalLinkConfidence({ confidence: 0.55 }, peripheralHigh, allNodes)).toBe(
        "AMBIGUITY_GUARD",
      );
      expect(routeRelationalLinkConfidence({ confidence: 0.7 }, peripheralLow, allNodes)).toBe(
        "FULL_GATE",
      );

      expect(
        evaluateAntiDominoGate(
          { intentType: "DIRECT_USER_INSTRUCTION", isExplicitUserOverrideRequest: false },
          peripheralHigh,
          allNodes,
        ),
      ).toBe("CONSTRAINED_BY_PRIOR");

      expect(
        evaluateAntiDominoGate(
          { intentType: "DIRECT_USER_INSTRUCTION", isExplicitUserOverrideRequest: true },
          peripheralLow,
          allNodes,
        ),
      ).toBe("LOCALIZED_OVERRIDE");

      const manyNodes: Record<string, ATMSDecisionNode> = {};
      for (let i = 0; i < 12; i += 1) {
        manyNodes[`dec_${i}`] = makeNode(`dec_${i}`, {
          questionPrompt: `Caching Redis strategy ${i}`,
          conceptTags: ["caching", "redis"],
          affectedSections: [{ fileId: "doc.md", headingSlug: "caching" }],
        });
      }

      const retrieved = retrieveCandidatePriorDecisionsBatch(
        [
          {
            assumptionId: "a_cache",
            statement: "Use Redis caching strategy",
            conceptTags: ["caching", "redis"],
            affectedSections: [{ fileId: "doc.md", headingSlug: "caching" }],
          },
        ],
        manyNodes,
      );

      expect(retrieved.get("a_cache")).toHaveLength(DEFAULT_MAX_CANDIDATE_DECISIONS);
    });
  });
});
