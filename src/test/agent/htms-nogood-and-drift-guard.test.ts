/**
 * Test Suite: Elixent HTMS, ScopedSemanticNogoods & Lazy Semantic Drift Guard (SRS-05 §5)
 *
 * Covers 100% of SRS-05 §5 verification matrices:
 * - §5.1 HTMS-T01 .. HTMS-T05 (Positive Justification, Pre-Commit Cycle Guard, 5-Consumer IN-Only,
 *   Non-Destructive Mark-Stale & Provisional Projection, Node 7 Atomic Commit & Wave-4 Disclosure)
 * - §5.2 NOGOOD-T01 .. NOGOOD-T04 (Arity/Distinctness/Confidence Admission, Subsumption & 500-Cap,
 *   Vault Plaintext Leak Guard & Cycle Scoping, Dual Enforcement & Veto Lift)
 * - §5.3 DRIFT-T01 .. DRIFT-T04 (ownBodyHash H3 Isolation & Normalization, 2,400-Char/vault_ref:// &
 *   reduceSearchReport Precedence, Zero-LLM Fast Path & heading_stub Lazy Read, Cosmetic vs Confirmed Drift)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  assertAcyclicDecisionGraph,
  normalizeLedgerGraphIntegrity,
  searchDecisionLedger,
  getDecisionNodeDetails,
  traverseDecisionDependencies,
  getSectionGoverningDecisions,
  isDecisionNodeActive,
  type ATMSDecisionNode,
  type DecisionLedgerDocument,
  type DirectedDecisionEdge,
  type ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import {
  MAX_ACTIVE_NOGOODS,
  resolveATMSCascadeBFS,
  computeDecisionChangeWeight,
  buildProvisionalLedgerProjection,
  isValidNogoodCandidate,
  upsertScopedSemanticNogood,
  selectCycleScopedNogoods,
  findViolatedActiveNogood,
} from "@/core/agent/atms/invalidation";
import { retrieveCandidatePriorDecisionsBatch } from "@/core/agent/atms/candidate-retriever";
import { ScopedSemanticNogoodSchema } from "@/core/agent/schemas/decision-schemas";
import { evaluatePreCommitCycleGuard } from "@/core/agent/nodes/assumption-and-linker-nodes";
import { rawSearchDiscoveryNode } from "@/core/agent/nodes/search-nodes";
import { ledgerCommitNode } from "@/core/agent/nodes/resolution-and-ledger-nodes";
import { rawDirectResponseNode } from "@/core/agent/nodes/direct-response-node";
import { rawWorkspaceMutatorNode } from "@/core/agent/nodes/document-writer-node";
import { rawJevConformalScorerNode } from "@/core/agent/nodes/jev-scoring-nodes";
import {
  createInitialAgentGraphState,
  applyStateDelta,
  type AgentGraphState,
} from "@/core/agent/state";
import { reduceSearchReport } from "@/core/agent/reducers";
import {
  encryptAgentGraphState,
  assertNoVaultPlaintextLeak,
} from "@/core/agent/checkpoint-serializer";
import type { AgentRuntimeContext } from "@/core/agent/engine/runner";
import type { IWorkspaceProvider, SectionReadResult } from "@/core/workspace/provider";
import {
  parseMarkdownHeadingTree,
  extractSectionBySlug,
} from "@/core/ast/heading-slicer";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
  redactVaultPlaintextsForState,
  VAULT_REF_PREFIX,
} from "@/lib/vault/ephemeral-memory-map";
import { triageIndependentNoul } from "@/lib/jev/conformal-classifier";
import {
  DEFAULT_ARABIC_PRIMARY_MODEL,
  type SystemOneSharedContextRequest,
  type SystemOneSharedContextResult,
} from "@/lib/jev/client";

const mockExecuteToolAgentGeneration = vi.hoisted(() => vi.fn());
const mockExecuteStreamingGeneration = vi.hoisted(() => vi.fn());
const mockGetApiKeys = vi.hoisted(() => vi.fn<() => string[]>());
const mockEvaluateSharedContextPredicates = vi.hoisted(() =>
  vi.fn<
    (
      request: SystemOneSharedContextRequest,
      options?: { readonly abortSignal?: AbortSignal },
    ) => Promise<SystemOneSharedContextResult>
  >(),
);
const mockEvaluateDecisionsPass1 = vi.hoisted(() => vi.fn());

vi.mock("@/lib/ai/client", () => ({
  executeToolAgentGeneration: mockExecuteToolAgentGeneration,
  executeStreamingGeneration: mockExecuteStreamingGeneration,
}));

vi.mock("@/lib/ai/key-rotation", () => ({
  getApiKeys: mockGetApiKeys,
}));

vi.mock("@/lib/jev/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jev/client")>();
  return {
    ...actual,
    createSystemOneProvider: () => ({
      resolveEffectiveLocale: () => "en",
      evaluateSharedContextPredicates: mockEvaluateSharedContextPredicates,
      evaluateDecisionsPass1: mockEvaluateDecisionsPass1,
    }),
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
        rationaleAndPremises: "Meets constraints",
      },
      {
        optionKey: "opt_b",
        neutralSummary: "Secondary option B",
        rationaleAndPremises: "Fallback",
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
  nogoods: ScopedSemanticNogood[] = [],
): DecisionLedgerDocument {
  const map: Record<string, ATMSDecisionNode> = {};
  for (const n of nodes) {
    map[n.decisionId] = n;
  }
  return {
    schemaVersion: "2.1.0",
    workspaceId: "ws-htms",
    updatedAt: "2026-12-01T00:00:00.000Z",
    taxonomy: null,
    nodes: map,
    edges,
    nogoods,
  };
}

function makeEdge(
  sourceDecisionId: string,
  targetDecisionId: string,
  relation: DirectedDecisionEdge["relation"] = "DEPENDS_ON",
  overrides: Partial<DirectedDecisionEdge> = {},
): DirectedDecisionEdge {
  return {
    edgeId: `${sourceDecisionId}->${targetDecisionId}:${relation}`,
    sourceDecisionId,
    targetDecisionId,
    relation,
    edgeStrength: "HARD_PREREQUISITE",
    confidence: 0.9,
    justification: "Structural dependency",
    source: "SYSTEM1_RELATIONAL_LINKER",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeNogood(
  id: string,
  conflictingAssignments: ScopedSemanticNogood["conflictingAssignments"],
  overrides: Partial<ScopedSemanticNogood> = {},
): ScopedSemanticNogood {
  return {
    nogoodId: id,
    conflictingAssignments,
    conflictPrinciple: `Incompatible choices: ${id}`,
    conceptTags: ["architecture"],
    rationale: "Verified incompatibility",
    source: "VERIFIED_RELATIONAL_CONFLICT",
    confidence: 0.95,
    status: "ACTIVE",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeMockWorkspaceProvider(
  overrides: Partial<IWorkspaceProvider> = {},
): IWorkspaceProvider {
  return {
    workspaceId: "ws-htms",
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
    isWorkspaceEncrypted: vi.fn().mockResolvedValue(false),
    readDecisionLedger: vi.fn().mockResolvedValue({
      version: 1,
      document: makeLedger([]),
    }),
    writeDecisionLedger: vi.fn().mockResolvedValue({ version: 2 }),
    ...overrides,
  } as unknown as IWorkspaceProvider;
}

function makeAgentState(overrides: Partial<AgentGraphState> = {}): AgentGraphState {
  return createInitialAgentGraphState({
    ...overrides,
    user_request: {
      prompt: "Default HTMS test prompt",
      workspaceId: "ws-htms",
      turnId: "turn-htms-1",
      targetFileIds: [],
      permissionMode: "semi_auto",
      selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
      ...(overrides.user_request ?? {}),
    },
  });
}

function makeRuntimeContext(
  workspaceProvider: IWorkspaceProvider,
  overrides: Partial<AgentRuntimeContext> = {},
): AgentRuntimeContext {
  return {
    threadId: "thread-htms-1",
    turnId: "turn-htms-1",
    workspaceId: "ws-htms",
    userId: "user-htms-1",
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

describe("SRS-05 §5: Elixent HTMS, ScopedSemanticNogoods & Lazy Semantic Drift Guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetApiKeys.mockReturnValue([]);
  });

  // --------------------------------------------------------------------------
  // §5.1 HTMS Verification Matrix
  // --------------------------------------------------------------------------
  describe("5.1 Elixent HTMS (HTMS-T01 .. HTMS-T05)", () => {
    it("HTMS-T01: PositiveJustification uses inList only, OVERRIDES edges are stripped from structural lists and ignored by cycle detection", () => {
      const pOld = makeNode("dec_old", {
        lifecycleStatus: "SUPERSEDED",
        supersededByDecisionId: "dec_new",
      });
      const pNew = makeNode("dec_new", {
        lifecycleStatus: "IN",
        dependsOn: ["dec_old"],
        justification: {
          justificationId: "just_dec_new",
          inList: ["dec_base", "dec_old"],
          evidenceRefs: ["doc.md#architecture"],
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      });
      const pBase = makeNode("dec_base", {
        lifecycleStatus: "IN",
        dependedBy: ["dec_new"],
      });

      const overridesEdge = makeEdge("dec_new", "dec_old", "OVERRIDES");
      const backOverridesEdge = makeEdge("dec_old", "dec_new", "OVERRIDES");
      const validDepEdge = makeEdge("dec_new", "dec_base", "DEPENDS_ON");

      const ledger = makeLedger(
        [pOld, pNew, pBase],
        [overridesEdge, backOverridesEdge, validDepEdge],
      );

      expect(() =>
        assertAcyclicDecisionGraph(ledger.nodes, ledger.edges),
      ).not.toThrow();

      const normalized = normalizeLedgerGraphIntegrity(ledger);
      const normNew = normalized.nodes.dec_new!;
      expect(normNew.dependsOn).toEqual(["dec_base"]);
      expect(normNew.dependsOn).not.toContain("dec_old");
      expect(normNew.justification?.inList).toEqual(["dec_base"]);
      expect("outList" in (normNew.justification ?? {})).toBe(false);
    });

    it("HTMS-T02: Pre-commit cycle guard downgrades non-core cycles to SOFT_ALIGNMENT, escalates CORE_ARCHITECTURAL HARD_PREREQUISITE cycles to HITL, and corrupted cyclic ledgers fail closed", () => {
      const nA = makeNode("dec_a", {
        impactTier: "CORE_ARCHITECTURAL",
        dependsOn: ["dec_b"],
      });
      const nB = makeNode("dec_b", {
        impactTier: "CORE_ARCHITECTURAL",
        dependsOn: [],
      });
      const masterLedger = { dec_a: nA, dec_b: nB };

      const downgraded = evaluatePreCommitCycleGuard({
        sourceId: "dec_b",
        targetId: "dec_a",
        relation: "DEPENDS_ON",
        proposedEdgeStrength: "SOFT_ALIGNMENT",
        confidence: 0.78,
        justification: "Soft alignment link",
        isSourceCoreArchitectural: false,
        masterLedger,
        pendingStructuralEdges: [],
        nowIso: "2026-12-01T00:00:00.000Z",
      });

      expect(downgraded.outcome).toBe("DOWNGRADED_TO_SOFT_ALIGNMENT");
      expect(downgraded.downgradedEdge).toMatchObject({
        edgeStrength: "SOFT_ALIGNMENT",
        cycleGuardDowngraded: true,
        source: "CYCLE_GUARD_DOWNGRADE",
      });

      const ledgerWithDowngraded = makeLedger(
        [nA, nB],
        [makeEdge("dec_a", "dec_b", "DEPENDS_ON"), downgraded.downgradedEdge!],
      );
      expect(() =>
        assertAcyclicDecisionGraph(
          ledgerWithDowngraded.nodes,
          ledgerWithDowngraded.edges,
        ),
      ).not.toThrow();
      const norm = normalizeLedgerGraphIntegrity(ledgerWithDowngraded);
      expect(norm.nodes.dec_b?.dependsOn).not.toContain("dec_a");

      const escalated = evaluatePreCommitCycleGuard({
        sourceId: "dec_b",
        targetId: "dec_a",
        relation: "DEPENDS_ON",
        proposedEdgeStrength: "HARD_PREREQUISITE",
        confidence: 0.9,
        justification: "Hard core cycle",
        isSourceCoreArchitectural: true,
        masterLedger,
        pendingStructuralEdges: [],
        nowIso: "2026-12-01T00:00:00.000Z",
      });
      expect(escalated.outcome).toBe("ESCALATE_CYCLE_HITL");
      expect(escalated.cyclePath).toEqual(["dec_b", "dec_a", "dec_b"]);

      const corrupted = makeLedger(
        [
          makeNode("c1", { dependsOn: ["c2"] }),
          makeNode("c2", { dependsOn: ["c1"] }),
        ],
        [makeEdge("c1", "c2", "DEPENDS_ON"), makeEdge("c2", "c1", "DEPENDS_ON")],
      );
      expect(() =>
        assertAcyclicDecisionGraph(corrupted.nodes, corrupted.edges),
      ).toThrow(/ATMS Decision Graph cycle detected/i);
    });

    it("HTMS-T03: 5-consumer IN-only isolation excludes STALE/OUT/SUPERSEDED by default and exposes them when includeInactive=true", async () => {
      const inNode = makeNode("dec_in", {
        lifecycleStatus: "IN",
        questionPrompt: "Authentication JWT strategy",
        conceptTags: ["auth"],
        dependsOn: ["dec_stale", "dec_out"],
      });
      const staleNode = makeNode("dec_stale", {
        lifecycleStatus: "STALE",
        questionPrompt: "Authentication JWT legacy",
        conceptTags: ["auth"],
      });
      const outNode = makeNode("dec_out", {
        lifecycleStatus: "OUT",
        questionPrompt: "Authentication JWT retracted",
        conceptTags: ["auth"],
      });
      const supNode = makeNode("dec_sup", {
        lifecycleStatus: "SUPERSEDED",
        questionPrompt: "Authentication JWT superseded",
        conceptTags: ["auth"],
      });

      const ledger = makeLedger(
        [inNode, staleNode, outNode, supNode],
        [
          makeEdge("dec_in", "dec_stale", "DEPENDS_ON"),
          makeEdge("dec_in", "dec_out", "REFINES"),
        ],
      );

      // 1. searchDecisionLedger
      const defaultSearch = searchDecisionLedger(ledger, { query: "Authentication" });
      expect(defaultSearch.map((n) => n.decisionId)).toEqual(["dec_in"]);
      const fullSearch = searchDecisionLedger(ledger, {
        query: "Authentication",
        includeInactive: true,
      });
      expect(fullSearch).toHaveLength(4);

      // 2. getDecisionNodeDetails
      expect(
        getDecisionNodeDetails(ledger, { decisionId: "dec_stale" }).node,
      ).toBeNull();
      expect(
        getDecisionNodeDetails(ledger, {
          decisionId: "dec_stale",
          includeInactive: true,
        }).node?.decisionId,
      ).toBe("dec_stale");

      // 3. traverseDecisionDependencies
      const defaultTrav = traverseDecisionDependencies(ledger, {
        decisionId: "dec_in",
        direction: "both",
        maxDepth: "all",
      });
      expect(defaultTrav.visitedNodes.map((n) => n.decisionId)).toEqual(["dec_in"]);
      const fullTrav = traverseDecisionDependencies(ledger, {
        decisionId: "dec_in",
        direction: "both",
        maxDepth: "all",
        includeInactive: true,
      });
      expect(fullTrav.visitedNodes.map((n) => n.decisionId).sort()).toEqual([
        "dec_in",
        "dec_out",
        "dec_stale",
      ]);

      // 4. getSectionGoverningDecisions
      const defaultGov = getSectionGoverningDecisions(ledger, {
        fileId: "doc.md",
        headingSlug: "architecture",
      });
      expect(defaultGov.directNodes.map((n) => n.decisionId)).toEqual(["dec_in"]);
      const fullGov = getSectionGoverningDecisions(ledger, {
        fileId: "doc.md",
        headingSlug: "architecture",
        includeInactive: true,
      });
      expect(fullGov.directNodes).toHaveLength(4);

      // 5. candidate-retriever (IN-only)
      const candidates = retrieveCandidatePriorDecisionsBatch(
        [
          {
            assumptionId: "a1",
            statement: "Authentication JWT strategy",
            conceptTags: ["auth"],
            affectedSections: [{ fileId: "doc.md", headingSlug: "architecture" }],
          },
        ],
        ledger.nodes,
      );
      expect(candidates.get("a1")?.map((c) => c.decisionId)).toEqual(["dec_in"]);

      // 6 & 7. direct-response-node.ts & document-writer-node.ts IN-only filtering
      mockGetApiKeys.mockReturnValue(["test-key"]);
      mockExecuteStreamingGeneration.mockImplementation(async () => ({
        fullStream: (async function* () {
          yield { type: "text-delta", textDelta: "ok" };
        })(),
        text: Promise.resolve("ok"),
        usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
      }));

      const nodeState = makeAgentState({
        master_ledger: ledger.nodes,
        governing_constraints: [inNode, staleNode, outNode, supNode],
        invalidation_map: {
          dec_in: [{ fileId: "doc.md", headingSlug: "architecture" }],
        },
      });
      const nodeProvider = makeMockWorkspaceProvider();
      await rawDirectResponseNode(nodeState, makeRuntimeContext(nodeProvider));
      const directCallArgs = mockExecuteStreamingGeneration.mock.calls[0]?.[0] as {
        prompt?: string;
        system?: string;
      };
      const directCombined = `${directCallArgs?.system ?? ""}\n${directCallArgs?.prompt ?? ""}`;
      expect(directCombined).toContain("dec_in");
      expect(directCombined).not.toContain("dec_stale");
      expect(directCombined).not.toContain("dec_out");
      expect(directCombined).not.toContain("dec_sup");

      await rawWorkspaceMutatorNode(nodeState, makeRuntimeContext(nodeProvider));
      const writerCallArgs = mockExecuteStreamingGeneration.mock.calls[1]?.[0] as {
        prompt?: string;
        system?: string;
      };
      const writerCombined = `${writerCallArgs?.system ?? ""}\n${writerCallArgs?.prompt ?? ""}`;
      expect(writerCombined).toContain("dec_in");
      expect(writerCombined).not.toContain("dec_stale");
      expect(writerCombined).not.toContain("dec_out");
      expect(writerCombined).not.toContain("dec_sup");
    });

    it("HTMS-T04: Non-destructive Mark-Stale and pure buildProvisionalLedgerProjection leave inputs bit-identical with 0 DB writes", () => {
      const parent = makeNode("dec_parent", {
        lifecycleStatus: "IN",
        dependedBy: ["dec_child"],
        affectedSections: [{ fileId: "doc.md", headingSlug: "core" }],
      });
      const child = makeNode("dec_child", {
        lifecycleStatus: "IN",
        dependsOn: ["dec_parent"],
        affectedSections: [{ fileId: "doc.md", headingSlug: "api" }],
      });

      const masterLedger = { dec_parent: parent, dec_child: child };
      const snapshotBefore = JSON.stringify(masterLedger);

      const cascade = resolveATMSCascadeBFS(
        [
          {
            assumption: {
              assumptionId: "a_override",
              statement: "Override parent",
              conceptTags: ["architecture"],
              affectedSections: [{ fileId: "doc.md", headingSlug: "core" }],
              dependsOn: [],
            },
            relations: [
              {
                targetDecisionId: "dec_parent",
                relationType: "REOPENS_OR_OVERRIDES",
                confidence: 0.95,
                justification: "Override parent",
              },
            ],
          },
        ],
        masterLedger,
        [makeEdge("dec_child", "dec_parent", "DEPENDS_ON")],
      );

      expect(
        cascade.cascadedDependentNodes.some((n) => n.decisionId === "dec_child"),
      ).toBe(true);
      expect(cascade.updatedLedger.dec_child?.lifecycleStatus).toBe("STALE");
      expect(JSON.stringify(masterLedger)).toBe(snapshotBefore);

      const projected = buildProvisionalLedgerProjection(
        cascade.updatedLedger,
        [
          {
            decisionId: "dec_parent_new",
            reopenedFromDecisionId: "dec_parent",
            topicSlug: "topic_dec_parent",
            questionPrompt: "Updated parent prompt",
            conceptTags: ["architecture"],
            selectedOptionKey: "opt_b",
            selectionRationale: "Updated rationale",
            runnerUpOptionKey: "opt_a",
            evaluatedAlternatives: parent.evaluatedAlternatives,
            status: "APPROVED_DIRECT",
            impactTier: "CORE_ARCHITECTURAL",
            isLoadBearing: true,
            affectedSections: [{ fileId: "doc.md", headingSlug: "core" }],
          },
        ],
        [makeEdge("dec_child", "dec_parent", "DEPENDS_ON")],
        new Set<string>(),
      );

      expect(isDecisionNodeActive(projected.dec_parent_new)).toBe(true);
      expect(projected.dec_parent_new?.changeWeight?.baseTotal).toBeGreaterThan(0);
      expect(JSON.stringify(masterLedger)).toBe(snapshotBefore);
    });

    it("HTMS-T05: Node 7 atomic commit excludes cutoff survivors from invalidation_map, preserves proseRefSyncOnly, writes compact v2.1.0, and forwards Wave-4 deferredStaleDecisionIds", async () => {
      let persistedLedgerJson = "";
      const provider = makeMockWorkspaceProvider({
        readDecisionLedger: vi.fn().mockResolvedValue({
          version: 3,
          document: makeLedger([
            makeNode("dec_old", {
              lifecycleStatus: "IN",
              affectedSections: [{ fileId: "doc.md", headingSlug: "old-sec" }],
            }),
            makeNode("dec_cutoff", {
              lifecycleStatus: "STALE",
              affectedSections: [{ fileId: "doc.md", headingSlug: "cutoff-sec" }],
            }),
            makeNode("dec_wave4_stale", {
              lifecycleStatus: "STALE",
              affectedSections: [{ fileId: "doc.md", headingSlug: "stale-sec" }],
            }),
          ]),
        }),
        writeDecisionLedger: vi.fn().mockImplementation(async (doc) => {
          persistedLedgerJson = JSON.stringify(doc);
          return { version: 4 };
        }),
      });

      const initialState = makeAgentState({
        user_request: {
          prompt: "Commit ledger",
          workspaceId: "ws-htms",
          turnId: "turn-htms-5",
          targetFileIds: [],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        },
      });

      const state: AgentGraphState = {
        ...initialState,
        cutoff_surviving_ids: ["dec_cutoff"],
        prose_ref_sync_targets: [
          {
            fileId: "doc.md",
            headingSlug: "cutoff-sec",
            proseRefSyncOnly: true,
          },
        ],
        invalidation_map: {
          dec_cutoff: [
            { fileId: "doc.md", headingSlug: "cutoff-sec", proseRefSyncOnly: true },
            { fileId: "doc.md", headingSlug: "other-sec" },
          ],
          dec_new: [{ fileId: "doc.md", headingSlug: "old-sec" }],
        },
        deferredStaleDecisionIds: ["dec_wave4_stale"],
        scored_decisions: [
          {
            decisionId: "dec_new",
            reopenedFromDecisionId: "dec_old",
            topicSlug: "topic_dec_old",
            questionPrompt: "New decision replacing dec_old",
            conceptTags: ["architecture"],
            selectedOptionKey: "opt_b",
            selectionRationale: "New rationale",
            runnerUpOptionKey: "opt_a",
            evaluatedAlternatives: [
              { optionKey: "opt_a", neutralSummary: "A", rationaleAndPremises: "" },
              { optionKey: "opt_b", neutralSummary: "B", rationaleAndPremises: "" },
            ],
            status: "APPROVED_DIRECT",
            impactTier: "CORE_ARCHITECTURAL",
            isLoadBearing: true,
            affectedSections: [{ fileId: "doc.md", headingSlug: "old-sec" }],
          },
        ],
        ledger_edges: [makeEdge("dec_new", "dec_old", "OVERRIDES")],
      };

      const res = await ledgerCommitNode(state, makeRuntimeContext(provider));
      expect(res.status).toBe("COMPLETED");

      const parsed = JSON.parse(persistedLedgerJson) as DecisionLedgerDocument & {
        decisions?: unknown;
      };
      expect(parsed.schemaVersion).toBe("2.1.0");
      expect("decisions" in parsed).toBe(false);
      expect(parsed.nodes.dec_cutoff?.lifecycleStatus).toBe("IN");
      expect(parsed.nodes.dec_old?.lifecycleStatus).toBe("SUPERSEDED");
      expect(parsed.nodes.dec_old?.supersededByDecisionId).toBe("dec_new");
      expect(parsed.nodes.dec_old?.evaluatedAlternatives).toHaveLength(1);
      expect(parsed.nodes.dec_old?.evaluatedAlternatives[0]?.optionKey).toBe(
        "opt_a",
      );
      expect(parsed.edges.some((e) => e.relation === "OVERRIDES")).toBe(true);

      expect(res.stateDelta.invalidation_map?.dec_cutoff).toEqual([
        { fileId: "doc.md", headingSlug: "cutoff-sec", proseRefSyncOnly: true },
      ]);
      const postCommitState = applyStateDelta(state, res.stateDelta);
      expect(postCommitState.deferredStaleDecisionIds).toEqual(["dec_wave4_stale"]);
    });
  });

  // --------------------------------------------------------------------------
  // §5.2 ScopedSemanticNogood Verification Matrix
  // --------------------------------------------------------------------------
  describe("5.2 ScopedSemanticNogood Registry & Dual Enforcement (NOGOOD-T01 .. NOGOOD-T04)", () => {
    const admissionCases: Array<[string, ScopedSemanticNogood, boolean]> = [
      [
        "arity r=1 rejected",
        makeNogood("ng_r1", [{ decisionId: "d1", optionKey: "a" }]),
        false,
      ],
      [
        "arity r=4 rejected",
        makeNogood("ng_r4", [
          { decisionId: "d1", optionKey: "a" },
          { decisionId: "d2", optionKey: "b" },
          { decisionId: "d3", optionKey: "c" },
          { decisionId: "d4", optionKey: "d" },
        ]),
        false,
      ],
      [
        "duplicate decisionId rejected",
        makeNogood("ng_dup", [
          { decisionId: "d1", optionKey: "a" },
          { decisionId: "d1", optionKey: "b" },
        ]),
        false,
      ],
      [
        "VERIFIED_RELATIONAL_CONFLICT confidence=0.89 rejected",
        makeNogood(
          "ng_low_conf",
          [
            { decisionId: "d1", optionKey: "a" },
            { decisionId: "d2", optionKey: "b" },
          ],
          { source: "VERIFIED_RELATIONAL_CONFLICT", confidence: 0.89 },
        ),
        false,
      ],
      [
        "VERIFIED_RELATIONAL_CONFLICT confidence=0.90 r=2 accepted",
        makeNogood(
          "ng_valid_r2",
          [
            { decisionId: "d1", optionKey: "a" },
            { decisionId: "d2", optionKey: "b" },
          ],
          { source: "VERIFIED_RELATIONAL_CONFLICT", confidence: 0.9 },
        ),
        true,
      ],
      [
        "USER_EXPLICIT_HITL r=3 accepted",
        makeNogood(
          "ng_valid_hitl",
          [
            { decisionId: "d1", optionKey: "a" },
            { decisionId: "d2", optionKey: "b" },
            { decisionId: "d3", optionKey: "c" },
          ],
          { source: "USER_EXPLICIT_HITL", confidence: 0.5 },
        ),
        true,
      ],
    ];

    it.each(admissionCases)(
      "NOGOOD-T01: %s",
      (_label, candidate, expectedValid) => {
        const schemaValid = ScopedSemanticNogoodSchema.safeParse(candidate).success;
        const guardValid = isValidNogoodCandidate(candidate);
        expect(schemaValid && guardValid).toBe(expectedValid);
      },
    );

    it("NOGOOD-T02: Subsumption prunes 3-element superset, rejects re-insertion, and caps ACTIVE nogoods at 500 deterministically", () => {
      const superset = makeNogood("ng_super", [
        { decisionId: "d1", optionKey: "a" },
        { decisionId: "d2", optionKey: "b" },
        { decisionId: "d3", optionKey: "c" },
      ]);
      const minimal = makeNogood("ng_min", [
        { decisionId: "d1", optionKey: "a" },
        { decisionId: "d2", optionKey: "b" },
      ]);

      let list = upsertScopedSemanticNogood([], superset);
      expect(list.map((n) => n.nogoodId)).toEqual(["ng_super"]);
      list = upsertScopedSemanticNogood(list, minimal);
      expect(list.map((n) => n.nogoodId)).toEqual(["ng_min"]);

      list = upsertScopedSemanticNogood(list, superset);
      expect(list.map((n) => n.nogoodId)).toEqual(["ng_min"]);

      let capped: ScopedSemanticNogood[] = [];
      for (let i = 0; i < 520; i += 1) {
        const isHitl = i === 519;
        capped = upsertScopedSemanticNogood(
          capped,
          makeNogood(
            `ng_${i}`,
            [
              { decisionId: `x_${i}`, optionKey: "a" },
              { decisionId: `y_${i}`, optionKey: "b" },
            ],
            {
              source: isHitl ? "USER_EXPLICIT_HITL" : "VERIFIED_RELATIONAL_CONFLICT",
              confidence: isHitl ? 0.8 : 0.9 + (i % 10) * 0.005,
              createdAt: `2026-12-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
            },
          ),
        );
      }

      const active = capped.filter((n) => n.status === "ACTIVE");
      expect(active).toHaveLength(MAX_ACTIVE_NOGOODS);
      expect(active[0]?.nogoodId).toBe("ng_519");
    });

    it("NOGOOD-T03: Vault plaintext in conflictPrinciple/rationale is redacted before checkpoint encryption and selectCycleScopedNogoods scopes to active workspace", async () => {
      const prevKey = process.env.CHECKPOINT_ENCRYPTION_KEY;
      process.env.CHECKPOINT_ENCRYPTION_KEY = "test-nogood-checkpoint-secret-key-32b";

      try {
        const secret = "TOP_SECRET_VAULT_TOKEN_991";
        await runWithEphemeralVaultScope(async () => {
          storeEphemeralVaultSection("sec.md", "top", secret);

          const rawNogood = makeNogood(
            "ng_zk",
            [
              { decisionId: "d1", optionKey: "a" },
              { decisionId: "d2", optionKey: "b" },
            ],
            {
              conflictPrinciple: `Conflict involving ${secret}`,
              rationale: `Because ${secret} forbids option b`,
            },
          );

          const redactedNogood: ScopedSemanticNogood = {
            ...rawNogood,
            conflictPrinciple: redactVaultPlaintextsForState(rawNogood.conflictPrinciple),
            rationale: redactVaultPlaintextsForState(rawNogood.rationale),
          };

          const unrelatedNogood = makeNogood(
            "ng_unrelated",
            [
              { decisionId: "other_1", optionKey: "x" },
              { decisionId: "other_2", optionKey: "y" },
            ],
            { conceptTags: ["other_tag"] },
          );

          const scoped = selectCycleScopedNogoods(
            [redactedNogood, unrelatedNogood],
            new Set(["d1", "d2"]),
            new Set(["architecture"]),
          );
          expect(scoped.map((n) => n.nogoodId)).toEqual(["ng_zk"]);

          const state: AgentGraphState = makeAgentState({
            nogoods: scoped,
          });

          expect(() => assertNoVaultPlaintextLeak(JSON.stringify(state))).not.toThrow();
          const envelopeBuf = encryptAgentGraphState(state);
          const parsed = JSON.parse(envelopeBuf.toString("utf-8")) as { v: number };
          expect(parsed.v).toBe(2);
        });
      } finally {
        if (prevKey === undefined) {
          delete process.env.CHECKPOINT_ENCRYPTION_KEY;
        } else {
          process.env.CHECKPOINT_ENCRYPTION_KEY = prevKey;
        }
      }
    });

    it("NOGOOD-T04: Dual enforcement blocks APPROVE_DIRECT and APPROVE_CONSERVATIVE with ESCALATE_HITL_NOGOOD and lifts veto on RESOLVED_BY_BRIDGE / OVERRIDDEN_BY_HITL", async () => {
      const priorIn = makeNode("dec_prior", {
        lifecycleStatus: "IN",
        selectedOptionKey: "postgres",
      });
      const projected = buildProvisionalLedgerProjection(
        { dec_prior: priorIn },
        [],
        [],
      );
      const activeNg = makeNogood("ng_pg_serverless", [
        { decisionId: "dec_prior", optionKey: "postgres" },
        { decisionId: "dec_cand", optionKey: "sqlite_edge" },
      ]);

      const violated = findViolatedActiveNogood(
        "dec_cand",
        "sqlite_edge",
        [activeNg],
        projected,
      );
      expect(violated?.nogoodId).toBe("ng_pg_serverless");

      const baseTriageInput = {
        decisionId: "dec_cand",
        options: [
          { optionKey: "sqlite_edge", neutralSummary: "SQLite Edge", technicalConstraints: [] },
          { optionKey: "pg_pool", neutralSummary: "PG Pool", technicalConstraints: [] },
        ],
        optionViabilityNoul: {
          sqlite_edge: 0.99,
          pg_pool: 0.01,
        },
        pAbstain: 0.01,
        requiresUserPreference: 0,
        hasConflictingWorkspaceEvidence: 0,
        couplingLevel: 0,
        couplingConfidence: 0.9,
        rollbackCost: 0,
        rollbackConfidence: 0.9,
        normalizedEvidenceGrounding: 0.95,
        bodyEvidenceCount: 3,
        wContextBaseTotal: 15,
        isReopenedDecision: false,
        alreadyRegeneratedInTurn: false,
        canTriggerSearchLoop: false,
        permissionMode: "semi_auto" as const,
        activeNogoods: [activeNg],
        provisionalLedger: projected,
        quantilesByTier: {
          STRICT_05: {
            qHatPlus: 0.05,
            qHatMinus: 0.85,
            tauInMin: 0.85,
          },
          MODERATE_10: {
            qHatPlus: 0.05,
            qHatMinus: 0.85,
            tauInMin: 0.85,
          },
          RELAXED_20: {
            qHatPlus: 0.05,
            qHatMinus: 0.85,
            tauInMin: 0.85,
          },
        },
        deltaEff: 0,
      };

      const triage = triageIndependentNoul(baseTriageInput);
      expect(triage.action).toBe("ESCALATE_HITL_NOGOOD");
      expect(triage.vetoedByNogoodId).toBe("ng_pg_serverless");

      const resolvedTriage = triageIndependentNoul({
        ...baseTriageInput,
        activeNogoods: [
          {
            ...activeNg,
            status: "RESOLVED_BY_BRIDGE",
            resolvedByDecisionId: "dec_bridge",
          },
        ],
      });
      expect(["APPROVE_DIRECT", "APPROVE_CONSERVATIVE"]).toContain(
        resolvedTriage.action,
      );
      expect(resolvedTriage.vetoedByNogoodId).toBeUndefined();

      const overriddenTriage = triageIndependentNoul({
        ...baseTriageInput,
        activeNogoods: [{ ...activeNg, status: "OVERRIDDEN_BY_HITL" }],
      });
      expect(["APPROVE_DIRECT", "APPROVE_CONSERVATIVE"]).toContain(
        overriddenTriage.action,
      );
      expect(overriddenTriage.vetoedByNogoodId).toBeUndefined();

      // GoverningPriorDecisionContext carries vault-redacted activeNogoodPrinciples
      await runWithEphemeralVaultScope(async () => {
        const secret = "VAULT_SECRET_NOGOOD_CTX_42";
        storeEphemeralVaultSection("sec.md", "top", secret);
        const secretNg = makeNogood(
          "ng_ctx_secret",
          [
            { decisionId: "dec_prior", optionKey: "postgres" },
            { decisionId: "dec_cand", optionKey: "sqlite_edge" },
          ],
          {
            conflictPrinciple: `Never pair ${secret} with sqlite_edge`,
          },
        );
        mockEvaluateDecisionsPass1.mockResolvedValueOnce({
          succeeded: [
            {
              decisionId: "dec_cand",
              optionViabilityNoul: { sqlite_edge: 0.9, pg_pool: 0.1 },
              pAbstain: 0.05,
              requiresUserPreference: 0.1,
              hasConflictingWorkspaceEvidence: 0.1,
              couplingLevel: 1,
              couplingConfidence: 0.9,
              rollbackCost: 1,
              rollbackConfidence: 0.9,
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

        const scorerState = makeAgentState({
          master_ledger: { dec_prior: priorIn },
          governing_constraints: [priorIn],
          nogoods: [secretNg],
          assumptions: [
            {
              assumptionId: "dec_cand",
              statement: "Pick storage engine",
              intentType: "DIRECT_USER_INSTRUCTION",
              conceptTags: ["architecture"],
              affectedSections: [{ fileId: "doc.md", headingSlug: "architecture" }],
              dependsOn: ["dec_prior"],
              neutralOptions: [
                { optionKey: "sqlite_edge", neutralSummary: "SQLite", technicalConstraints: [] },
                { optionKey: "pg_pool", neutralSummary: "PG", technicalConstraints: [] },
              ],
              constrainedByPrior: false,
            },
          ],
        });

        await rawJevConformalScorerNode(
          scorerState,
          makeRuntimeContext(makeMockWorkspaceProvider()),
        );
        const pass1Items = mockEvaluateDecisionsPass1.mock.calls[0]?.[0] as
          | Array<{
              governingPriorDecisions?: Array<{ activeNogoodPrinciples?: string[] }>;
            }>
          | undefined;
        const principles =
          pass1Items?.[0]?.governingPriorDecisions?.[0]?.activeNogoodPrinciples ?? [];
        expect(principles.length).toBeGreaterThan(0);
        expect(principles[0]).not.toContain(secret);
      });
    });
  });

  // --------------------------------------------------------------------------
  // §5.3 Lazy Semantic Drift Guard Verification Matrix
  // --------------------------------------------------------------------------
  describe("5.3 Lazy Semantic Drift Guard (DRIFT-T01 .. DRIFT-T04)", () => {
    it("DRIFT-T01: H3 edit isolates ownBodyHash to H3 while H1/H2 ownBodyHash remain bit-identical, and normalizes CRLF/NFC/fenced code", () => {
      const mdBase = [
        "# Top H1",
        "Intro H1 prose.",
        "",
        "## Section H2",
        "Intro H2 prose.",
        "```md",
        "# Not a heading inside fence",
        "```",
        "",
        "### Subsection H3",
        "Original H3 prose.",
      ].join("\n");

      const mdEditedH3 = mdBase.replace(
        "Original H3 prose.",
        "Mutated H3 prose with extra details.",
      );

      const treeBase = parseMarkdownHeadingTree(mdBase);
      const treeEdit = parseMarkdownHeadingTree(mdEditedH3);

      const findSlug = (
        nodes: ReturnType<typeof parseMarkdownHeadingTree>,
        slug: string,
      ) => nodes.find((n) => n.headingSlug === slug)!;

      const h1Base = findSlug(treeBase, "top-h1");
      const h2Base = findSlug(treeBase, "section-h2");
      const h3Base = findSlug(treeBase, "subsection-h3");

      const h1Edit = findSlug(treeEdit, "top-h1");
      const h2Edit = findSlug(treeEdit, "section-h2");
      const h3Edit = findSlug(treeEdit, "subsection-h3");

      expect(h1Base.ownBodyHash).toMatch(/^[0-9a-f]{32}$/);
      expect(h1Edit.ownBodyHash).toBe(h1Base.ownBodyHash);
      expect(h2Edit.ownBodyHash).toBe(h2Base.ownBodyHash);
      expect(h3Edit.ownBodyHash).not.toBe(h3Base.ownBodyHash);

      expect(h3Edit.contentHash).not.toBe(h3Base.contentHash);
      expect(h2Edit.contentHash).not.toBe(h2Base.contentHash);
      expect(h1Edit.contentHash).not.toBe(h1Base.contentHash);

      expect(treeBase.some((n) => n.headingSlug.includes("not-a-heading"))).toBe(false);

      const crlf = mdBase.replace(/\n/g, "\r\n");
      const nfd = mdBase.normalize("NFD");
      expect(extractSectionBySlug(crlf, "section-h2")?.heading.ownBodyHash).toBe(
        h2Base.ownBodyHash,
      );
      expect(extractSectionBySlug(nfd, "section-h2")?.heading.ownBodyHash).toBe(
        h2Base.ownBodyHash,
      );

      const emptyAdj = parseMarkdownHeadingTree("## EmptyOne\n## NonEmpty\nBody");
      expect(emptyAdj[0]?.ownBodyHash).toMatch(/^[0-9a-f]{32}$/);
      expect(emptyAdj[1]?.ownBodyHash).not.toBe(emptyAdj[0]?.ownBodyHash);
    });

    it("DRIFT-T02: Search discovery preserves 2,400-char/vault_ref:// safety and reduceSearchReport enforces section_body(3) > lexical_match(2) > heading_stub(1)", async () => {
      const longBody = "x".repeat(2400);
      const secHash = "c".repeat(32);

      const initialReport = reduceSearchReport(
        {
          inspectedPaths: ["doc.md#arch"],
          evidenceItems: [
            {
              fileId: "doc.md",
              headingSlug: "arch",
              breadcrumb: ["doc.md", "arch"],
              textExcerpt: longBody,
              evidenceKind: "section_body",
              ownBodyHash: secHash,
            },
          ],
          summary: "Body read",
        },
        {
          inspectedPaths: ["doc.md#arch"],
          evidenceItems: [
            {
              fileId: "doc.md",
              headingSlug: "arch",
              breadcrumb: ["doc.md", "arch"],
              textExcerpt: "Short stub",
              evidenceKind: "heading_stub",
              ownBodyHash: "d".repeat(32),
            },
          ],
          summary: "Stub",
        },
      );

      expect(initialReport.evidenceItems).toHaveLength(1);
      expect(initialReport.evidenceItems[0]?.evidenceKind).toBe("section_body");
      expect(initialReport.evidenceItems[0]?.ownBodyHash).toBe(secHash);
      expect(initialReport.evidenceItems[0]?.textExcerpt).toHaveLength(2400);

      await runWithEphemeralVaultScope(async () => {
        const secretBody = "VAULT_SECRET_CONTENT_XYZ_1234";
        const provider = makeMockWorkspaceProvider({
          listHeadingsTree: vi.fn().mockResolvedValue({
            "vault.md": [
              {
                headingSlug: "arch",
                title: "Arch",
                level: 2,
                breadcrumb: "Arch",
                startLine: 1,
                endLine: 5,
                startOffset: 0,
                endOffset: 30,
                contentHash: "e".repeat(64),
                ownBodyHash: secHash,
              },
            ],
          }),
          searchLexicalWithASTBreadcrumb: vi.fn().mockResolvedValue([
            {
              fileId: "vault.md",
              headingSlug: "arch",
              headingBreadcrumb: "Arch",
              matchedExcerpt: `${VAULT_REF_PREFIX}vault.md#arch`,
            },
          ]),
          readSectionByHeading: vi.fn().mockResolvedValue({
            fileId: "vault.md",
            headingSlug: "arch",
            breadcrumb: "Arch",
            contentOrVaultRef: `${VAULT_REF_PREFIX}vault.md#arch`,
            isVaultRef: true,
            sectionHash: "e".repeat(64),
            ownBodyHash: secHash,
            fileEtag: "etag-1",
            fileVersion: 1,
          } satisfies SectionReadResult),
        });

        const state = makeAgentState({
          user_request: {
            prompt: "Inspect vault.md",
            workspaceId: "ws-htms",
            turnId: "turn-drift-2",
            targetFileIds: ["vault.md"],
            permissionMode: "semi_auto",
            selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          },
        });

        const res = await rawSearchDiscoveryNode(state, makeRuntimeContext(provider));
        const items = res.stateDelta.search_report?.evidenceItems ?? [];
        expect(items.some((i) => i.textExcerpt.startsWith(VAULT_REF_PREFIX))).toBe(true);
        expect(items.every((i) => !i.textExcerpt.includes(secretBody))).toBe(true);
        expect(items[0]?.ownBodyHash).toBe(secHash);
      });
    });

    it("DRIFT-T03: Zero-LLM fast path skips SystemOneProvider when ownBodyHash matches, and lazily reads heading_stub on mismatch", async () => {
      const matchingHash = "f".repeat(32);
      const changedHash = "1".repeat(32);

      const govMatching = makeNode("dec_match", {
        lifecycleStatus: "IN",
        affectedSections: [
          {
            fileId: "doc.md",
            headingSlug: "arch",
            ownBodyHash: matchingHash,
          },
        ],
      });

      const providerMatch = makeMockWorkspaceProvider({
        listHeadingsTree: vi.fn().mockResolvedValue({
          "doc.md": [
            {
              headingSlug: "arch",
              title: "Arch",
              level: 2,
              breadcrumb: "Arch",
              startLine: 1,
              endLine: 3,
              startOffset: 0,
              endOffset: 20,
              contentHash: "a".repeat(64),
              ownBodyHash: matchingHash,
            },
          ],
        }),
      });

      const baseState = makeAgentState({
        user_request: {
          prompt: "Check doc.md",
          workspaceId: "ws-htms",
          turnId: "turn-drift-3",
          targetFileIds: ["doc.md"],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        },
        master_ledger: { dec_match: govMatching },
      });

      await rawSearchDiscoveryNode(baseState, makeRuntimeContext(providerMatch));
      expect(mockEvaluateSharedContextPredicates).not.toHaveBeenCalled();

      // Mismatched heading_stub -> lazy readSectionByHeading for mismatched section only
      mockGetApiKeys.mockReturnValue(["test-key"]);
      const readSectionMock = vi.fn().mockResolvedValue({
        fileId: "doc.md",
        headingSlug: "arch",
        headingText: "Arch",
        headingLevel: 2,
        content: "Updated arch body",
        contentHash: "c".repeat(64),
        ownBodyHash: changedHash,
        isEncrypted: false,
      });

      mockExecuteToolAgentGeneration.mockResolvedValue({
        text: "Inspected heading stub",
        usage: { inputTokens: 10, outputTokens: 5 },
        executedModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        steps: [
          {
            toolCalls: [
              {
                toolCallId: "tc_tree",
                toolName: "listHeadingsTree",
                args: { fileIds: ["doc.md"] },
              },
            ],
            toolResults: [
              {
                toolCallId: "tc_tree",
                toolName: "listHeadingsTree",
                result: {
                  "doc.md": [
                    {
                      headingSlug: "arch",
                      title: "Arch",
                      level: 2,
                      ownBodyHash: changedHash,
                    },
                  ],
                },
              },
            ],
          },
        ],
      });

      mockEvaluateSharedContextPredicates.mockResolvedValue({
        results: [
          {
            pairOrDecisionId: "dec_match",
            sectionEditInvalidatesDecision: 0.1,
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          },
        ],
        failedChunks: [],
        usage: [
          {
            modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            inputTokens: 15,
            outputTokens: 0,
            cachedInputTokens: 0,
            latencyMs: 10,
            questionCount: 1,
          },
        ],
      });

      const providerStub = makeMockWorkspaceProvider({
        readSectionByHeading: readSectionMock,
      });

      await rawSearchDiscoveryNode(baseState, makeRuntimeContext(providerStub));
      expect(readSectionMock).toHaveBeenCalledTimes(1);
      expect(readSectionMock).toHaveBeenCalledWith("doc.md", "arch");
      expect(mockEvaluateSharedContextPredicates).toHaveBeenCalledTimes(1);
    });

    it("DRIFT-T04: Cosmetic edit stages pendingHashRefreshes -> Node 7, while confirmed drift sets STALE + weight decay and Node 7 restores weights", async () => {
      const oldHash = "a".repeat(32);
      const newHash = "b".repeat(32);

      const govNode = makeNode("dec_gov", {
        lifecycleStatus: "IN",
        impactTier: "CORE_ARCHITECTURAL",
        isLoadBearing: true,
        evidenceGrounding: 1,
        confirmationCount: 2,
        affectedSections: [
          { fileId: "doc.md", headingSlug: "arch", ownBodyHash: oldHash },
        ],
        evidenceRefs: [{ fileId: "doc.md", headingSlug: "arch" }],
      });

      const writeLedgerMock = vi.fn().mockResolvedValue({ version: 2 });
      const provider = makeMockWorkspaceProvider({
        listHeadingsTree: vi.fn().mockResolvedValue({
          "doc.md": [
            {
              headingSlug: "arch",
              title: "Arch",
              level: 2,
              breadcrumb: "Arch",
              startLine: 1,
              endLine: 5,
              startOffset: 0,
              endOffset: 30,
              contentHash: "e".repeat(64),
              ownBodyHash: newHash,
            },
          ],
        }),
        readSectionByHeading: vi.fn().mockResolvedValue({
          fileId: "doc.md",
          headingSlug: "arch",
          headingText: "Arch",
          headingLevel: 2,
          content: "Cosmetically reformatted prose",
          contentHash: "e".repeat(64),
          ownBodyHash: newHash,
          isEncrypted: false,
        }),
        readDecisionLedger: vi.fn().mockResolvedValue({
          version: 1,
          document: makeLedger([govNode]),
        }),
        writeDecisionLedger: writeLedgerMock,
      });

      const baseState = makeAgentState({
        user_request: {
          prompt: "Edit doc.md",
          workspaceId: "ws-htms",
          turnId: "turn-drift-4",
          targetFileIds: ["doc.md"],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
        },
        master_ledger: { dec_gov: govNode },
      });

      mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
        results: [
          {
            pairOrDecisionId: "dec_gov",
            sectionEditInvalidatesDecision: 0.12,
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
            latencyMs: 10,
            questionCount: 1,
          },
        ],
      });

      const cosmeticRes = await rawSearchDiscoveryNode(
        baseState,
        makeRuntimeContext(provider),
      );
      expect(writeLedgerMock).not.toHaveBeenCalled();
      expect(cosmeticRes.stateDelta.master_ledger).toBeUndefined();
      expect(cosmeticRes.stateDelta.pendingHashRefreshes).toEqual([
        {
          decisionId: "dec_gov",
          fileId: "doc.md",
          headingSlug: "arch",
          previousOwnBodyHash: oldHash,
          updatedOwnBodyHash: newHash,
        },
      ]);

      const afterCosmeticState = applyStateDelta(baseState, cosmeticRes.stateDelta);
      await ledgerCommitNode(afterCosmeticState, makeRuntimeContext(provider));
      expect(writeLedgerMock).toHaveBeenCalledTimes(1);
      const writtenCosmeticDoc = writeLedgerMock.mock.calls[0]![0] as DecisionLedgerDocument;
      expect(writtenCosmeticDoc.nodes.dec_gov?.affectedSections?.[0]?.ownBodyHash).toBe(
        newHash,
      );

      mockEvaluateSharedContextPredicates.mockResolvedValueOnce({
        results: [
          {
            pairOrDecisionId: "dec_gov",
            sectionEditInvalidatesDecision: 0.88,
            evaluatedByModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
          },
        ],
        failedChunks: [],
        usage: [
          {
            modelId: DEFAULT_ARABIC_PRIMARY_MODEL,
            inputTokens: 12,
            outputTokens: 0,
            cachedInputTokens: 0,
            latencyMs: 10,
            questionCount: 1,
          },
        ],
      });

      const driftRes = await rawSearchDiscoveryNode(
        baseState,
        makeRuntimeContext(provider),
      );
      const driftedNode = driftRes.stateDelta.master_ledger?.dec_gov;
      expect(driftedNode).toBeDefined();
      if (!driftedNode) throw new Error("Expected driftedNode");
      expect(driftedNode.lifecycleStatus).toBe("STALE");
      expect(driftedNode.semanticDrift).toBe(true);

      const fullWeight = computeDecisionChangeWeight(
        govNode,
        { dec_gov: govNode },
        [],
      );
      const driftedWeight = computeDecisionChangeWeight(
        driftedNode,
        { dec_gov: driftedNode },
        [],
      );
      expect(fullWeight.grounding).toBe(7);
      expect(driftedWeight.grounding).toBe(3);
      expect(fullWeight.empirical! - driftedWeight.empirical!).toBe(4);

      // Subsequent Node 7 settlement clears semanticDrift, stamps driftResolvedAt, refreshes ownBodyHash, and restores full weights
      const settledState = applyStateDelta(
        applyStateDelta(baseState, driftRes.stateDelta),
        {
          cutoff_surviving_ids: ["dec_gov"],
          pendingHashRefreshes: [
            {
              decisionId: "dec_gov",
              fileId: "doc.md",
              headingSlug: "arch",
              previousOwnBodyHash: oldHash,
              updatedOwnBodyHash: newHash,
            },
          ],
        },
      );
      writeLedgerMock.mockClear();
      await ledgerCommitNode(settledState, makeRuntimeContext(provider));
      expect(writeLedgerMock).toHaveBeenCalledTimes(1);
      const settledDoc = writeLedgerMock.mock.calls[0]![0] as DecisionLedgerDocument;
      const settledNode = settledDoc.nodes.dec_gov!;
      expect(settledNode.semanticDrift).toBe(false);
      expect(settledNode.driftResolvedAt).toBeTruthy();
      expect(settledNode.affectedSections[0]?.ownBodyHash).toBe(newHash);
      const restoredWeight = computeDecisionChangeWeight(
        settledNode,
        { dec_gov: settledNode },
        [],
      );
      expect(restoredWeight.grounding).toBe(7);
      expect(restoredWeight.empirical).toBe(5);
    });
  });
});
