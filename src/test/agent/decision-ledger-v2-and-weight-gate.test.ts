/**
 * Test Suite: DecisionLedgerDocument v2.0, Graph Traversal Tools, 4-Source W(d) & Anti-Domino Gate (Wave 3.1)
 *
 * Verifies ADR-012, ADR-014 & SRS-01 §4–§5 contracts:
 * 1. `assertAcyclicDecisionGraph` (3-color DFS cycle detection + diamond DAG acceptance)
 * 2. `normalizeLedgerGraphIntegrity`, `normalizeProviderLedgerToV2`, `toProviderLedgerDocument`
 * 3. 4 pure graph exploration functions: `searchDecisionLedger`, `getDecisionNodeDetails`,
 *    `traverseDecisionDependencies`, `getSectionGoverningDecisions`
 * 4. 4 Vercel AI SDK `tool()` wrappers in `createDecisionGraphTools`
 * 5. `computeDecisionChangeWeight` deterministic 4-source formula W(d) in [10, 100]
 * 6. `evaluateAntiDominoGate` intent-aware threshold matrix
 */

import { describe, it, expect } from "vitest";
import {
  assertAcyclicDecisionGraph,
  normalizeLedgerGraphIntegrity,
  normalizeProviderLedgerToV2,
  toProviderLedgerDocument,
  searchDecisionLedger,
  getDecisionNodeDetails,
  traverseDecisionDependencies,
  getSectionGoverningDecisions,
  type DecisionGraphNode,
  type DecisionLedgerDocument,
  type DirectedDecisionEdge,
} from "@/core/agent/atms/dag";
import { createDecisionGraphTools } from "@/core/agent/tools/decision-graph-tools";
import {
  computeDecisionChangeWeight,
  recomputeEffectiveWeightsPostOrder,
  computePermanentImpactTier,
  buildProvisionalLedgerProjection,
  isValidNogoodCandidate,
  upsertScopedSemanticNogood,
  selectCycleScopedNogoods,
  findViolatedActiveNogood,
  routeRelationalLinkConfidence,
  evaluateAntiDominoGate,
} from "@/core/agent/atms/invalidation";
import type { ScopedSemanticNogood } from "@/core/agent/atms/dag";
import { PROJECT_TAXONOMY_SENTINEL_ID } from "@/core/agent/taxonomy/predefined-tags";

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
        neutralSummary: "Primary architectural option",
        rationaleAndPremises: "Meets latency target",
      },
    ],
    status: "APPROVED_DIRECT",
    lifecycleStatus: "IN",
    impactTier: "PERIPHERAL",
    isLoadBearing: false,
    dependsOn: [],
    dependedBy: [],
    affectedSections: [],
    ...overrides,
  };
}

function createLedgerDoc(
  nodes: DecisionGraphNode[],
  edges: DirectedDecisionEdge[] = [],
  overrides: Partial<DecisionLedgerDocument> = {},
): DecisionLedgerDocument {
  const nodeMap: Record<string, DecisionGraphNode> = {};
  for (const n of nodes) {
    nodeMap[n.decisionId] = n;
  }
  return {
    schemaVersion: "2.0.0",
    workspaceId: "ws-ledger-test",
    updatedAt: "2026-11-20T00:00:00.000Z",
    taxonomy: null,
    nodes: nodeMap,
    edges,
    ...overrides,
  };
}

describe("1. DecisionLedgerDocument v2.0 Acyclicity & Graph Integrity (atms/dag.ts)", () => {
  describe("assertAcyclicDecisionGraph", () => {
    it("accepts a complex diamond DAG without false-positive cycle errors", () => {
      // Diamond: D -> B, D -> C, B -> A, C -> A
      const nodes: Record<string, DecisionGraphNode> = {
        A: createDecisionNode("A"),
        B: createDecisionNode("B", { dependsOn: ["A"] }),
        C: createDecisionNode("C", { dependsOn: ["A"] }),
        D: createDecisionNode("D", { dependsOn: ["B", "C"] }),
      };
      const edges: DirectedDecisionEdge[] = [
        { edgeId: "e1", sourceDecisionId: "B", targetDecisionId: "A", relation: "DEPENDS_ON" },
        { edgeId: "e2", sourceDecisionId: "C", targetDecisionId: "A", relation: "REFINES" },
        { edgeId: "e3", sourceDecisionId: "D", targetDecisionId: "B", relation: "DEPENDS_ON" },
        { edgeId: "e4", sourceDecisionId: "D", targetDecisionId: "C", relation: "DEPENDS_ON" },
      ];

      expect(() => assertAcyclicDecisionGraph(nodes, edges)).not.toThrow();
    });

    it.each<{
      name: string;
      nodes: Record<string, DecisionGraphNode>;
      edges: DirectedDecisionEdge[];
      expectedPathFragment: string;
    }>([
      {
        name: "self-loop in dependsOn",
        nodes: { A: createDecisionNode("A", { dependsOn: ["A"] }) },
        edges: [],
        expectedPathFragment: "A -> A",
      },
      {
        name: "2-node mutual cycle via dependsOn",
        nodes: {
          A: createDecisionNode("A", { dependsOn: ["B"] }),
          B: createDecisionNode("B", { dependsOn: ["A"] }),
        },
        edges: [],
        expectedPathFragment: "A -> B -> A",
      },
      {
        name: "3-node cycle introduced exclusively via edges[]",
        nodes: {
          A: createDecisionNode("A"),
          B: createDecisionNode("B"),
          C: createDecisionNode("C"),
        },
        edges: [
          { edgeId: "e1", sourceDecisionId: "A", targetDecisionId: "B", relation: "DEPENDS_ON" },
          { edgeId: "e2", sourceDecisionId: "B", targetDecisionId: "C", relation: "REFINES" },
          { edgeId: "e3", sourceDecisionId: "C", targetDecisionId: "A", relation: "DEPENDS_ON" },
        ],
        expectedPathFragment: "A -> B -> C -> A",
      },
    ])("throws cycle error naming path on $name", ({ nodes, edges, expectedPathFragment }) => {
      expect(() => assertAcyclicDecisionGraph(nodes, edges)).toThrow(
        new RegExp(`ATMS Decision Graph cycle detected:.*${expectedPathFragment}`),
      );
    });
  });

  describe("normalizeLedgerGraphIntegrity & Legacy Provider Bridge", () => {
    it("synchronizes edges[], dependsOn[], dependedBy[], mirrors decisions, preserves explicit REFINES, and strips sentinels/self-loops", () => {
      const rawDoc = createLedgerDoc(
        [
          createDecisionNode("dec_root", {
            dependedBy: ["dec_child", "dec_root", PROJECT_TAXONOMY_SENTINEL_ID],
          }),
          createDecisionNode("dec_child", {
            dependsOn: ["dec_root", "dec_child"],
          }),
          createDecisionNode("dec_leaf"),
          createDecisionNode(PROJECT_TAXONOMY_SENTINEL_ID),
        ],
        [
          {
            edgeId: "explicit-refines",
            sourceDecisionId: "dec_child",
            targetDecisionId: "dec_root",
            relation: "REFINES",
            justification: "Refines root policy",
          },
          {
            edgeId: "edge-leaf-to-child",
            sourceDecisionId: "dec_leaf",
            targetDecisionId: "dec_child",
            relation: "DEPENDS_ON",
          },
          {
            edgeId: "self-loop-edge",
            sourceDecisionId: "dec_leaf",
            targetDecisionId: "dec_leaf",
            relation: "DEPENDS_ON",
          },
          {
            edgeId: "sentinel-edge",
            sourceDecisionId: "dec_leaf",
            targetDecisionId: PROJECT_TAXONOMY_SENTINEL_ID,
            relation: "DEPENDS_ON",
          },
        ],
      );

      const normalized = normalizeLedgerGraphIntegrity(rawDoc);

      expect(normalized.schemaVersion).toBe("2.1.0");
      expect(Object.keys(normalized.nodes).sort()).toEqual([
        "dec_child",
        "dec_leaf",
        "dec_root",
      ]);
      expect("decisions" in normalized).toBe(false);
      expect(normalized.nogoods).toEqual([]);

      // Bidirectional adjacency reconciled cleanly
      expect(normalized.nodes.dec_root.dependedBy).toEqual(["dec_child"]);
      expect(normalized.nodes.dec_child.dependsOn).toEqual(["dec_root"]);
      expect(normalized.nodes.dec_child.dependedBy).toEqual(["dec_leaf"]);
      expect(normalized.nodes.dec_leaf.dependsOn).toEqual(["dec_child"]);

      // Explicit REFINES edge preserved without duplicate synthesized DEPENDS_ON
      expect(normalized.edges).toHaveLength(2);
      expect(
        normalized.edges.find((e) => e.sourceDecisionId === "dec_child")
          ?.relation,
      ).toBe("REFINES");
    });

    it("upgrades legacy Phase 2 { decisions } payloads to validated v2.1.0 documents and serializes back via toProviderLedgerDocument", () => {
      const legacyPayload = {
        decisions: {
          dec_a: createDecisionNode("dec_a"),
          dec_b: createDecisionNode("dec_b", { dependsOn: ["dec_a"] }),
        },
      };

      const v2 = normalizeProviderLedgerToV2(legacyPayload, "ws-upgraded");
      expect(v2.schemaVersion).toBe("2.1.0");
      expect(v2.workspaceId).toBe("ws-upgraded");
      expect("decisions" in v2).toBe(false);
      expect(v2.nodes.dec_a.dependedBy).toEqual(["dec_b"]);
      expect(v2.edges).toHaveLength(1);
      expect(v2.edges[0]).toMatchObject({
        sourceDecisionId: "dec_b",
        targetDecisionId: "dec_a",
        relation: "DEPENDS_ON",
      });

      const serialized = toProviderLedgerDocument(v2);
      expect(serialized.decisions).toEqual(serialized.nodes);
    });
  });
});

describe("2. Four Pure Graph Exploration Functions & Vercel AI SDK tool() Wrappers", () => {
  // Graph topology:
  // dec_crypto (CORE, loadBearing, W=85) <-- dec_auth (PERIPHERAL, not loadBearing, W=42) <-- dec_ui (PERIPHERAL, W=20)
  //                                     <-- dec_sync (CORE, loadBearing, W=70)
  const doc = normalizeLedgerGraphIntegrity(
    createLedgerDoc(
      [
        createDecisionNode("dec_crypto", {
          topicSlug: "vault_encryption",
          questionPrompt: "Select symmetric cipher for zero-knowledge vault",
          conceptTags: ["cryptography", "security"],
          selectedOptionKey: "aes_256_gcm",
          impactTier: "CORE_ARCHITECTURAL",
          isLoadBearing: true,
          changeWeight: { total: 85, structural: 45, provenance: 25, topology: 12, surface: 3 },
          affectedSections: [{ fileId: "doc-sec", headingSlug: "encryption" }],
        }),
        createDecisionNode("dec_auth", {
          topicSlug: "session_tokens",
          questionPrompt: "How should auth sessions bind to vault keys?",
          conceptTags: ["authentication", "security"],
          dependsOn: ["dec_crypto"],
          impactTier: "PERIPHERAL",
          isLoadBearing: false,
          changeWeight: { total: 42, structural: 20, provenance: 12, topology: 6, surface: 4 },
          affectedSections: [{ fileId: "doc-auth", headingSlug: "sessions" }],
        }),
        createDecisionNode("dec_sync", {
          topicSlug: "offline_sync",
          questionPrompt: "How to merge encrypted offline diffs?",
          conceptTags: ["sync", "cryptography"],
          dependsOn: ["dec_crypto"],
          impactTier: "CORE_ARCHITECTURAL",
          isLoadBearing: true,
          changeWeight: { total: 70, structural: 36, provenance: 25, topology: 0, surface: 9 },
          affectedSections: [
            { fileId: "doc-sync", headingSlug: "diff3-merge" },
            { fileId: "doc-sec", headingSlug: "sync-envelope" },
          ],
        }),
        createDecisionNode("dec_ui", {
          topicSlug: "login_banner",
          questionPrompt: "Display session status badge in sidebar",
          conceptTags: ["ui_ux"],
          dependsOn: ["dec_auth"],
          impactTier: "PERIPHERAL",
          isLoadBearing: false,
          changeWeight: { total: 20, structural: 14, provenance: 0, topology: 0, surface: 6 },
          affectedSections: [{ fileId: "doc-ui", headingSlug: "sidebar" }],
        }),
      ],
      [
        {
          edgeId: "e-auth-crypto",
          sourceDecisionId: "dec_auth",
          targetDecisionId: "dec_crypto",
          relation: "DEPENDS_ON",
        },
        {
          edgeId: "e-sync-crypto",
          sourceDecisionId: "dec_sync",
          targetDecisionId: "dec_crypto",
          relation: "REFINES",
        },
        {
          edgeId: "e-ui-auth",
          sourceDecisionId: "dec_ui",
          targetDecisionId: "dec_auth",
          relation: "DEPENDS_ON",
        },
      ],
    ),
  );

  it("searchDecisionLedger filters by query, case-insensitive conceptTags, and fileId, sorting by changeWeight.total descending", () => {
    const allSorted = searchDecisionLedger(doc, {});
    expect(allSorted.map((n) => n.decisionId)).toEqual([
      "dec_crypto",
      "dec_sync",
      "dec_auth",
      "dec_ui",
    ]);

    const byTag = searchDecisionLedger(doc, { conceptTags: ["CRYPTOGRAPHY"] });
    expect(byTag.map((n) => n.decisionId)).toEqual(["dec_crypto", "dec_sync"]);

    const byFileAndQuery = searchDecisionLedger(doc, {
      fileId: "doc-sec",
      query: "diff",
    });
    expect(byFileAndQuery.map((n) => n.decisionId)).toEqual(["dec_sync"]);

    // Deep-clone isolation
    allSorted[0].conceptTags.push("mutated");
    expect(doc.nodes.dec_crypto.conceptTags).not.toContain("mutated");
  });

  it("getDecisionNodeDetails returns cloned node with all incoming and outgoing incident edges, or null for unknown/sentinel IDs", () => {
    const details = getDecisionNodeDetails(doc, { decisionId: "dec_auth" });
    expect(details.node?.decisionId).toBe("dec_auth");
    expect(details.incidentEdges.map((e) => e.edgeId).sort()).toEqual([
      "e-auth-crypto",
      "e-ui-auth",
    ]);

    expect(
      getDecisionNodeDetails(doc, { decisionId: "nonexistent" }),
    ).toEqual({ node: null, incidentEdges: [] });
    expect(
      getDecisionNodeDetails(doc, { decisionId: PROJECT_TAXONOMY_SENTINEL_ID }),
    ).toEqual({ node: null, incidentEdges: [] });
  });

  it("traverseDecisionDependencies respects upstream, downstream, and both directions across maxDepth 1, 2, and 'all' with valid topological order", () => {
    const up1 = traverseDecisionDependencies(doc, {
      decisionId: "dec_ui",
      direction: "upstream",
      maxDepth: 1,
    });
    expect(up1.visitedNodes.map((n) => n.decisionId).sort()).toEqual([
      "dec_auth",
      "dec_ui",
    ]);

    const upAll = traverseDecisionDependencies(doc, {
      decisionId: "dec_ui",
      direction: "upstream",
      maxDepth: "all",
    });
    expect(upAll.visitedNodes.map((n) => n.decisionId).sort()).toEqual([
      "dec_auth",
      "dec_crypto",
      "dec_ui",
    ]);
    // Dependencies must appear before dependents in topologicalOrder
    expect(upAll.topologicalOrder.indexOf("dec_crypto")).toBeLessThan(
      upAll.topologicalOrder.indexOf("dec_auth"),
    );
    expect(upAll.topologicalOrder.indexOf("dec_auth")).toBeLessThan(
      upAll.topologicalOrder.indexOf("dec_ui"),
    );

    const down1 = traverseDecisionDependencies(doc, {
      decisionId: "dec_crypto",
      direction: "downstream",
      maxDepth: 1,
    });
    expect(down1.visitedNodes.map((n) => n.decisionId).sort()).toEqual([
      "dec_auth",
      "dec_crypto",
      "dec_sync",
    ]);

    const down2 = traverseDecisionDependencies(doc, {
      decisionId: "dec_crypto",
      direction: "downstream",
      maxDepth: 2,
    });
    expect(down2.visitedNodes.map((n) => n.decisionId).sort()).toEqual([
      "dec_auth",
      "dec_crypto",
      "dec_sync",
      "dec_ui",
    ]);

    const both1 = traverseDecisionDependencies(doc, {
      decisionId: "dec_auth",
      direction: "both",
      maxDepth: 1,
    });
    expect(both1.visitedNodes.map((n) => n.decisionId).sort()).toEqual([
      "dec_auth",
      "dec_crypto",
      "dec_ui",
    ]);
  });

  it("traverseDecisionDependencies terminates safely even on an unnormalized cyclic graph", () => {
    const cyclicDoc = createLedgerDoc([
      createDecisionNode("c1", { dependsOn: ["c2"], dependedBy: ["c2"] }),
      createDecisionNode("c2", { dependsOn: ["c1"], dependedBy: ["c1"] }),
    ]);

    const res = traverseDecisionDependencies(cyclicDoc, {
      decisionId: "c1",
      direction: "both",
      maxDepth: "all",
    });
    expect(res.visitedNodes.map((n) => n.decisionId).sort()).toEqual(["c1", "c2"]);
  });

  it("getSectionGoverningDecisions traverses through non-load-bearing intermediates to collect load-bearing ancestors", () => {
    // doc-ui#sidebar -> direct: dec_ui -> parent dec_auth (isLoadBearing: false) -> grandparent dec_crypto (isLoadBearing: true)
    const governing = getSectionGoverningDecisions(doc, {
      fileId: "doc-ui",
      headingSlug: "sidebar",
    });

    expect(governing.directNodes.map((n) => n.decisionId)).toEqual(["dec_ui"]);
    expect(governing.loadBearingAncestors.map((n) => n.decisionId)).toEqual([
      "dec_crypto",
    ]);
    expect(governing.allGoverningNodes.map((n) => n.decisionId)).toEqual([
      "dec_crypto",
      "dec_ui",
    ]);

    // File-level query without headingSlug matches all sections in doc-sec
    const fileLevel = getSectionGoverningDecisions(doc, { fileId: "doc-sec" });
    expect(fileLevel.directNodes.map((n) => n.decisionId)).toEqual([
      "dec_crypto",
      "dec_sync",
    ]);
  });

  it("createDecisionGraphTools wires all 4 Vercel AI SDK tool() wrappers with includeInactive defaulting to false", async () => {
    const docWithStale: DecisionLedgerDocument = {
      ...doc,
      nodes: {
        ...doc.nodes,
        dec_stale_sec: createDecisionNode("dec_stale_sec", {
          topicSlug: "stale_security_note",
          conceptTags: ["security"],
          lifecycleStatus: "STALE",
          dependsOn: ["dec_crypto"],
          affectedSections: [{ fileId: "doc-ui", headingSlug: "sidebar" }],
        }),
      },
      edges: [
        ...doc.edges,
        {
          edgeId: "e-stale-crypto",
          sourceDecisionId: "dec_stale_sec",
          targetDecisionId: "dec_crypto",
          relation: "DEPENDS_ON",
        },
      ],
    };
    const tools = createDecisionGraphTools(async () => docWithStale);
    expect(Object.keys(tools).sort()).toEqual([
      "getDecisionNodeDetails",
      "getSectionGoverningDecisions",
      "searchDecisionLedger",
      "traverseDecisionDependencies",
    ]);

    const execCtx: Parameters<
      NonNullable<typeof tools.searchDecisionLedger.execute>
    >[1] = { toolCallId: "tc-1", messages: [], context: {} };

    const parseToolInput = <TInput>(schema: unknown, raw: unknown): TInput =>
      (schema as { parse: (v: unknown) => TInput }).parse(raw);

    const searchInput = parseToolInput<
      Parameters<NonNullable<typeof tools.searchDecisionLedger.execute>>[0]
    >(tools.searchDecisionLedger.inputSchema, {
      conceptTags: ["security"],
    });
    expect(searchInput.includeInactive).toBe(false);
    const searchOut = await tools.searchDecisionLedger.execute!(searchInput, execCtx);
    expect((searchOut as DecisionGraphNode[]).map((n) => n.decisionId)).toEqual(
      ["dec_crypto", "dec_auth"],
    );
    const searchAllOut = await tools.searchDecisionLedger.execute!(
      { conceptTags: ["security"], includeInactive: true },
      execCtx,
    );
    expect((searchAllOut as DecisionGraphNode[]).map((n) => n.decisionId)).toContain(
      "dec_stale_sec",
    );

    const detailsInput = parseToolInput<
      Parameters<NonNullable<typeof tools.getDecisionNodeDetails.execute>>[0]
    >(tools.getDecisionNodeDetails.inputSchema, {
      decisionId: "dec_stale_sec",
    });
    expect(detailsInput.includeInactive).toBe(false);
    expect(
      (await tools.getDecisionNodeDetails.execute!(detailsInput, execCtx) as {
        node: DecisionGraphNode | null;
      }).node,
    ).toBeNull();
    const detailsOut = await tools.getDecisionNodeDetails.execute!(
      { decisionId: "dec_sync", includeInactive: false },
      execCtx,
    );
    expect((detailsOut as { node: DecisionGraphNode | null }).node?.decisionId).toBe(
      "dec_sync",
    );

    const traverseInput = parseToolInput<
      Parameters<NonNullable<typeof tools.traverseDecisionDependencies.execute>>[0]
    >(tools.traverseDecisionDependencies.inputSchema, {
      decisionId: "dec_ui",
      direction: "upstream",
      maxDepth: "all",
    });
    expect(traverseInput.includeInactive).toBe(false);
    const traverseOut = await tools.traverseDecisionDependencies.execute!(
      traverseInput,
      execCtx,
    );
    expect(
      (traverseOut as { topologicalOrder: string[] }).topologicalOrder,
    ).toEqual(["dec_crypto", "dec_auth", "dec_ui"]);

    const govInput = parseToolInput<
      Parameters<NonNullable<typeof tools.getSectionGoverningDecisions.execute>>[0]
    >(tools.getSectionGoverningDecisions.inputSchema, {
      fileId: "doc-ui",
      headingSlug: "sidebar",
    });
    expect(govInput.includeInactive).toBe(false);
    const govOut = await tools.getSectionGoverningDecisions.execute!(
      govInput,
      execCtx,
    );
    expect(
      (govOut as { directNodes: DecisionGraphNode[] }).directNodes.map(
        (n) => n.decisionId,
      ),
    ).toEqual(["dec_ui"]);
    expect(
      (govOut as { loadBearingAncestors: DecisionGraphNode[] })
        .loadBearingAncestors.map((n) => n.decisionId),
    ).toEqual(["dec_crypto"]);
  });
});

describe("3. 6-Component Change Weight W(d), Post-Order EE2, Nogoods & Anti-Domino Gate (atms/invalidation.ts)", () => {
  describe("computeDecisionChangeWeight (SRS-01 §5.1 — 36/22/20/10/7/5)", () => {
    it.each([
      {
        name: "minimum floor bounds (0 coupling, 0 rollback, no provenance, 0 deps, 0 sections)",
        node: createDecisionNode("d_min", {
          couplingLevel: 0,
          rollbackCost: 0,
          provenance: undefined,
          affectedSections: [],
        }),
        extraNodes: [] as DecisionGraphNode[],
        expected: {
          total: 10,
          baseTotal: 10,
          effectiveTotal: 10,
          structural: 8,
          provenance: 0,
          topology: 0,
          surface: 0,
          grounding: 0,
          empirical: 0,
        },
      },
      {
        name: "6-component ceiling components (2 coupling, 2 rollback, USER_EXPLICIT_HITL, 4 direct deps, 3 files, grounding=1, 3 confirmations)",
        node: createDecisionNode("d_max", {
          couplingLevel: 2,
          rollbackCost: 2,
          provenance: "USER_EXPLICIT_HITL",
          evidenceGrounding: 1,
          confirmationCount: 3,
          dependedBy: ["c1", "c2", "c3", "c4"],
          affectedSections: [
            { fileId: "f1", headingSlug: "s1" },
            { fileId: "f2", headingSlug: "s2" },
            { fileId: "f3", headingSlug: "s3" },
          ],
        }),
        extraNodes: [
          createDecisionNode("c1"),
          createDecisionNode("c2"),
          createDecisionNode("c3"),
          createDecisionNode("c4"),
        ],
        expected: {
          total: 89,
          baseTotal: 89,
          effectiveTotal: 89,
          structural: 36,
          provenance: 22,
          topology: 10,
          surface: 9,
          grounding: 7,
          empirical: 5,
        },
      },
      {
        name: "SYSTEM1_DIRECT_APS margin scaling + diamond topology + 2 files/2 sections",
        node: createDecisionNode("d_mid", {
          couplingLevel: 1.0,
          rollbackCost: 1.0,
          provenance: "SYSTEM1_DIRECT_APS",
          dominanceMargin: 0.6, // 11 + round(5 * 0.6) = 14
          dependedBy: ["b1", "b2"],
          affectedSections: [
            { fileId: "f1", headingSlug: "h1" },
            { fileId: "f1", headingSlug: "h1" }, // duplicate ignored
            { fileId: "f2", headingSlug: "h2" },
          ],
        }),
        extraNodes: [
          createDecisionNode("b1", { dependedBy: ["grandchild"] }),
          createDecisionNode("b2", { dependedBy: ["grandchild"] }),
          createDecisionNode("grandchild"),
        ],
        expected: {
          total: 50,
          baseTotal: 50,
          effectiveTotal: 50,
          structural: 22,
          provenance: 14,
          topology: 7,
          surface: 7,
          grounding: 0,
          empirical: 0,
        },
      },
      {
        name: "defaults when couplingLevel/rollbackCost omitted (CORE -> 1.5 -> 29; out-of-range margin clamped)",
        node: createDecisionNode("d_core_default", {
          impactTier: "CORE_ARCHITECTURAL",
          provenance: "SYSTEM1_DIRECT_APS",
          dominanceMargin: 1.8, // clamped to 1 -> 16
          affectedSections: [{ fileId: "f1", headingSlug: "h1" }], // round(10*(1-exp(-0.35))) = 3
        }),
        extraNodes: [],
        expected: {
          total: 48,
          baseTotal: 48,
          effectiveTotal: 48,
          structural: 29,
          provenance: 16,
          topology: 0,
          surface: 3,
          grounding: 0,
          empirical: 0,
        },
      },
      {
        name: "clamps NaN and negative/oversized structural inputs safely",
        node: createDecisionNode("d_clamp", {
          couplingLevel: Number.NaN, // clamped to 0
          rollbackCost: 99, // clamped to 2 -> round(8 + 14*(0.55*1.1 + 0.45*2)) = 29
        }),
        extraNodes: [],
        expected: {
          total: 29,
          baseTotal: 29,
          effectiveTotal: 29,
          structural: 29,
          provenance: 0,
          topology: 0,
          surface: 0,
          grounding: 0,
          empirical: 0,
        },
      },
      {
        name: "clamps Infinity/-Infinity to min bounds and saturates topology/surface across cyclic depth-3+ dependents",
        node: createDecisionNode("d_inf_depth", {
          couplingLevel: Number.POSITIVE_INFINITY,
          rollbackCost: Number.NEGATIVE_INFINITY,
          provenance: "SYSTEM1_DIRECT_APS",
          dominanceMargin: Number.POSITIVE_INFINITY,
          dependedBy: ["d1", "d2", "d3", "d4"],
          affectedSections: [
            { fileId: "f1", headingSlug: "s1" },
            { fileId: "f2", headingSlug: "s2" },
            { fileId: "f3", headingSlug: "s3" },
            { fileId: "f4", headingSlug: "s4" },
          ],
        }),
        extraNodes: [
          createDecisionNode("d1", { dependedBy: ["d1_child"] }),
          createDecisionNode("d1_child", { dependedBy: ["d1_grandchild"] }),
          createDecisionNode("d1_grandchild", { dependedBy: ["d_inf_depth"] }),
          createDecisionNode("d2", { dependedBy: ["d2_child"] }),
          createDecisionNode("d2_child"),
          createDecisionNode("d3"),
          createDecisionNode("d4"),
        ],
        expected: {
          total: 41,
          baseTotal: 41,
          effectiveTotal: 41,
          structural: 8,
          provenance: 11,
          topology: 13,
          surface: 9,
          grounding: 0,
          empirical: 0,
        },
      },
      {
        name: "applies semantic drift attenuation to grounding (<= 2.5) and empirical (-4 penalty)",
        node: createDecisionNode("d_drift", {
          couplingLevel: 0,
          rollbackCost: 0,
          evidenceGrounding: 1.0,
          confirmationCount: 3,
          semanticDrift: true,
        }),
        extraNodes: [],
        expected: {
          total: 13,
          baseTotal: 13,
          effectiveTotal: 13,
          structural: 8,
          provenance: 0,
          topology: 0,
          surface: 0,
          grounding: 3,
          empirical: 2,
        },
      },
    ])("computes exact 6-component breakdown for $name", ({ node, extraNodes, expected }) => {
      const allNodes: Record<string, DecisionGraphNode> = {
        [node.decisionId]: node,
      };
      for (const extra of extraNodes) {
        allNodes[extra.decisionId] = extra;
      }

      expect(computeDecisionChangeWeight(node, allNodes)).toEqual(expected);
    });
  });

  describe("recomputeEffectiveWeightsPostOrder (EE2), computePermanentImpactTier & buildProvisionalLedgerProjection", () => {
    it("inherits child W_eff onto light parent across eligible HARD_PREREQUISITE edge while gating out SOFT_ALIGNMENT and low-confidence edges", () => {
      const parentLight = createDecisionNode("dec_parent", {
        couplingLevel: 0,
        rollbackCost: 0,
        impactTier: "PERIPHERAL",
        isLoadBearing: false,
        dependedBy: ["dec_hard_child", "dec_soft_child", "dec_lowconf_child"],
      });
      const hardChild = createDecisionNode("dec_hard_child", {
        couplingLevel: 2,
        rollbackCost: 2,
        provenance: "USER_EXPLICIT_HITL",
        evidenceGrounding: 1,
        confirmationCount: 2, // structural=36, prov=22, grounding=7, emp=4 => 69
        impactTier: "CORE_ARCHITECTURAL",
        isLoadBearing: true,
        dependsOn: ["dec_parent"],
      });
      const softChild = createDecisionNode("dec_soft_child", {
        couplingLevel: 2,
        rollbackCost: 2,
        provenance: "USER_EXPLICIT_HITL",
        evidenceGrounding: 1,
        confirmationCount: 3, // base=70, but SOFT_ALIGNMENT edge must NOT propagate EE2
        dependsOn: ["dec_parent"],
      });
      const lowConfChild = createDecisionNode("dec_lowconf_child", {
        couplingLevel: 2,
        rollbackCost: 2,
        provenance: "USER_EXPLICIT_HITL",
        evidenceGrounding: 1,
        confirmationCount: 3,
        dependsOn: ["dec_parent"],
      });

      const edges: DirectedDecisionEdge[] = [
        {
          edgeId: "e-hard",
          sourceDecisionId: "dec_hard_child",
          targetDecisionId: "dec_parent",
          relation: "DEPENDS_ON",
          edgeStrength: "HARD_PREREQUISITE",
          confidence: 0.85,
        },
        {
          edgeId: "e-soft",
          sourceDecisionId: "dec_soft_child",
          targetDecisionId: "dec_parent",
          relation: "DEPENDS_ON",
          edgeStrength: "SOFT_ALIGNMENT",
          confidence: 0.99,
        },
        {
          edgeId: "e-lowconf",
          sourceDecisionId: "dec_lowconf_child",
          targetDecisionId: "dec_parent",
          relation: "DEPENDS_ON",
          edgeStrength: "HARD_PREREQUISITE",
          confidence: 0.84,
          source: "SYSTEM1_RELATIONAL_LINKER",
        },
      ];

      const nodes = {
        dec_parent: parentLight,
        dec_hard_child: hardChild,
        dec_soft_child: softChild,
        dec_lowconf_child: lowConfChild,
      };

      const recomputed = recomputeEffectiveWeightsPostOrder(
        ["dec_hard_child", "dec_soft_child", "dec_lowconf_child"],
        nodes,
        edges,
      );

      // Original nodes untouched
      expect(parentLight.isLoadBearing).toBe(false);

      const updatedParent = recomputed.dec_parent;
      expect(updatedParent.changeWeight?.baseTotal).toBeLessThan(50);
      expect(updatedParent.changeWeight?.effectiveTotal).toBe(
        recomputed.dec_hard_child.changeWeight?.effectiveTotal,
      );
      expect(updatedParent.changeWeight?.total).toBe(
        updatedParent.changeWeight?.effectiveTotal,
      );
      expect(updatedParent.isLoadBearing).toBe(true);
    });

    it("computePermanentImpactTier enforces rStruct >= 1.5 threshold with parent context weight", () => {
      expect(computePermanentImpactTier(1.5, 0.2)).toBe("CORE_ARCHITECTURAL");
      expect(computePermanentImpactTier(1.3, 1.25, 0)).toBe("PERIPHERAL");
      expect(computePermanentImpactTier(1.3, 1.25, 100)).toBe("CORE_ARCHITECTURAL");
    });

    it("buildProvisionalLedgerProjection restores cutoffSurvivingIds STALE -> IN, supersedes reopened prior, and marks non-cutoff children STALE in RAM", () => {
      const priorOld = createDecisionNode("dec_old", {
        selectedOptionKey: "opt_legacy",
        dependedBy: ["dec_child_stale", "dec_child_cutoff"],
      });
      const childStale = createDecisionNode("dec_child_stale", {
        lifecycleStatus: "IN",
        dependsOn: ["dec_old"],
      });
      const childCutoff = createDecisionNode("dec_child_cutoff", {
        lifecycleStatus: "STALE",
        dependsOn: ["dec_old"],
      });

      const masterLedger = {
        dec_old: priorOld,
        dec_child_stale: childStale,
        dec_child_cutoff: childCutoff,
      };

      const projected = buildProvisionalLedgerProjection(
        masterLedger,
        [
          {
            decisionId: "dec_new",
            reopenedFromDecisionId: "dec_old",
            selectedOptionKey: "opt_modern",
            status: "APPROVED_DIRECT",
            impactTier: "CORE_ARCHITECTURAL",
            provenance: "USER_EXPLICIT_HITL",
            couplingLevel: 1.5,
            rollbackCost: 1.5,
          },
        ],
        [],
        new Set(["dec_child_cutoff"]),
      );

      // Master ledger remains untouched
      expect(masterLedger.dec_old.lifecycleStatus).toBe("IN");
      expect(masterLedger.dec_child_cutoff.lifecycleStatus).toBe("STALE");

      expect(projected.dec_old.lifecycleStatus).toBe("SUPERSEDED");
      expect(projected.dec_old.supersededByDecisionId).toBe("dec_new");
      expect(projected.dec_new.lifecycleStatus).toBe("IN");
      expect(projected.dec_new.changeWeight?.baseTotal).toBeGreaterThanOrEqual(50);
      expect(projected.dec_child_stale.lifecycleStatus).toBe("STALE");
      expect(projected.dec_child_cutoff.lifecycleStatus).toBe("IN");
      expect(projected.dec_child_cutoff.dependsOn).toEqual(["dec_new"]);
    });
  });

  describe("ScopedSemanticNogood Engine (admission, subsumption, 500-cap, scoping & hard veto)", () => {
    const makeNogood = (
      nogoodId: string,
      assignments: Array<{ decisionId: string; optionKey: string }>,
      overrides: Partial<ScopedSemanticNogood> = {},
    ): ScopedSemanticNogood => ({
      nogoodId,
      conflictingAssignments: assignments,
      conflictPrinciple: `Conflict ${nogoodId}`,
      conceptTags: ["security"],
      status: "ACTIVE",
      source: "VERIFIED_RELATIONAL_CONFLICT",
      confidence: 0.95,
      rationale: "Incompatible combination",
      createdAt: "2026-11-29T00:00:00.000Z",
      ...overrides,
    });

    it("validates arity 2..3, distinctness, >= 0.90 floor, and BRIDGE resolution requirements", () => {
      expect(
        isValidNogoodCandidate(
          makeNogood("ng_ok", [
            { decisionId: "d1", optionKey: "a" },
            { decisionId: "d2", optionKey: "b" },
          ]),
        ),
      ).toBe(true);
      expect(
        isValidNogoodCandidate(
          makeNogood("ng_too_few", [{ decisionId: "d1", optionKey: "a" }]),
        ),
      ).toBe(false);
      expect(
        isValidNogoodCandidate(
          makeNogood(
            "ng_low_conf",
            [
              { decisionId: "d1", optionKey: "a" },
              { decisionId: "d2", optionKey: "b" },
            ],
            { confidence: 0.89 },
          ),
        ),
      ).toBe(false);
      expect(
        isValidNogoodCandidate(
          makeNogood(
            "ng_hitl_low_conf",
            [
              { decisionId: "d1", optionKey: "a" },
              { decisionId: "d2", optionKey: "b" },
            ],
            { source: "USER_EXPLICIT_HITL", confidence: 0.6 },
          ),
        ),
      ).toBe(true);
      expect(
        isValidNogoodCandidate(
          makeNogood(
            "ng_bad_bridge",
            [
              { decisionId: "d1", optionKey: "a" },
              { decisionId: "d2", optionKey: "b" },
            ],
            { status: "RESOLVED_BY_BRIDGE" },
          ),
        ),
      ).toBe(false);
    });

    it("performs minimal-set subsumption, 5-priority cap eviction (up to 500), cycle scoping, and hard veto", () => {
      const superset = makeNogood("ng_superset", [
        { decisionId: "d1", optionKey: "a" },
        { decisionId: "d2", optionKey: "b" },
        { decisionId: "d3", optionKey: "c" },
      ]);
      const subset = makeNogood("ng_subset", [
        { decisionId: "d1", optionKey: "a" },
        { decisionId: "d2", optionKey: "b" },
      ]);

      // Inserting minimal subset prunes existing superset
      const afterSubset = upsertScopedSemanticNogood([superset], subset);
      expect(afterSubset.map((n) => n.nogoodId)).toEqual(["ng_subset"]);

      // Inserting superset when subset is already active is rejected (no-op)
      const afterSuperset = upsertScopedSemanticNogood(afterSubset, superset);
      expect(afterSuperset.map((n) => n.nogoodId)).toEqual(["ng_subset"]);

      // Cap enforcement prioritizes HITL over automated nogoods
      const autoLow = makeNogood(
        "ng_auto",
        [
          { decisionId: "d4", optionKey: "x" },
          { decisionId: "d5", optionKey: "y" },
        ],
        { source: "VERIFIED_RELATIONAL_CONFLICT", confidence: 0.99 },
      );
      const hitl = makeNogood(
        "ng_hitl",
        [
          { decisionId: "d6", optionKey: "m" },
          { decisionId: "d7", optionKey: "n" },
        ],
        { source: "USER_EXPLICIT_HITL", confidence: 0.8 },
      );
      const capped = upsertScopedSemanticNogood([autoLow], hitl, 1);
      expect(capped.map((n) => n.nogoodId)).toEqual(["ng_hitl"]);

      // Cycle-scoping + hard veto lookup
      const scoped = selectCycleScopedNogoods(
        [subset],
        new Set(["d2"]),
        new Set(["unrelated"]),
      );
      expect(scoped).toHaveLength(1);

      const provisionalLedger = {
        d1: createDecisionNode("d1", { selectedOptionKey: "a", lifecycleStatus: "IN" }),
      };
      expect(
        findViolatedActiveNogood("d2", "b", scoped, provisionalLedger)?.nogoodId,
      ).toBe("ng_subset");
      expect(
        findViolatedActiveNogood("d2", "other_opt", scoped, provisionalLedger),
      ).toBeNull();
      expect(
        findViolatedActiveNogood("d2", "b", scoped, {
          d1: createDecisionNode("d1", { selectedOptionKey: "a", lifecycleStatus: "STALE" }),
        }),
      ).toBeNull();
    });
  });

  describe("Three-Zone Confidence Routing & evaluateAntiDominoGate (ADR-014 & SRS-01 §5.3)", () => {
    it("routes < 0.45 to INDEPENDENT, [0.45, 0.70) by peripheral W_eff < 40 vs heavy/CORE/HITL, and >= 0.70 to FULL_GATE", () => {
      const lightPeriph = createDecisionNode("p_light", {
        impactTier: "PERIPHERAL",
        couplingLevel: 0,
        rollbackCost: 0,
      });
      const heavyPeriph = createDecisionNode("p_heavy", {
        impactTier: "PERIPHERAL",
        couplingLevel: 2,
        rollbackCost: 2,
        provenance: "SYSTEM1_PRIMARY_DIRECT",
        dominanceMargin: 1, // 36 + 16 = 52 >= 40
      });

      expect(
        routeRelationalLinkConfidence({ confidence: 0.44 }, heavyPeriph, { p_heavy: heavyPeriph }),
      ).toBe("INDEPENDENT");
      expect(
        routeRelationalLinkConfidence({ confidence: 0.55 }, lightPeriph, { p_light: lightPeriph }),
      ).toBe("INDEPENDENT");
      expect(
        routeRelationalLinkConfidence({ confidence: 0.55 }, heavyPeriph, { p_heavy: heavyPeriph }),
      ).toBe("AMBIGUITY_GUARD");
      expect(
        routeRelationalLinkConfidence({ confidence: 0.70 }, lightPeriph, { p_light: lightPeriph }),
      ).toBe("FULL_GATE");
    });

    it.each([
      // --- INFERRED_COLLATERAL_ASSUMPTION / unconfirmed direct override ---
      {
        name: "collateral vs W=40 peripheral node -> CONSTRAINED_BY_PRIOR (exact threshold >= 40)",
        intentType: "INFERRED_COLLATERAL_ASSUMPTION" as const,
        isExplicitUserOverrideRequest: false,
        priorNode: createDecisionNode("p_w40", {
          impactTier: "PERIPHERAL",
          couplingLevel: 1.5,
          rollbackCost: 1.5, // structural = 29
          provenance: "SYSTEM1_PRIMARY_DIRECT",
          dominanceMargin: 0.0, // provenance = 11 -> total = 40
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "CONSTRAINED_BY_PRIOR",
      },
      {
        name: "collateral vs USER_EXPLICIT_HITL low-weight node -> CONSTRAINED_BY_PRIOR",
        intentType: "INFERRED_COLLATERAL_ASSUMPTION" as const,
        isExplicitUserOverrideRequest: false,
        priorNode: createDecisionNode("p_hitl", {
          impactTier: "PERIPHERAL",
          couplingLevel: 0,
          rollbackCost: 0,
          provenance: "USER_EXPLICIT_HITL", // total = 30 < 40, still shielded by HITL
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "CONSTRAINED_BY_PRIOR",
      },
      {
        name: "collateral vs CORE_ARCHITECTURAL low-weight node -> CONSTRAINED_BY_PRIOR",
        intentType: "INFERRED_COLLATERAL_ASSUMPTION" as const,
        isExplicitUserOverrideRequest: false,
        priorNode: createDecisionNode("p_core", {
          impactTier: "CORE_ARCHITECTURAL",
          couplingLevel: 0,
          rollbackCost: 0, // total = 10, still shielded by CORE_ARCHITECTURAL
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "CONSTRAINED_BY_PRIOR",
      },
      {
        name: "DIRECT_USER_INSTRUCTION without isExplicitUserOverrideRequest=true vs CORE node -> CONSTRAINED_BY_PRIOR (dual safety check)",
        intentType: "DIRECT_USER_INSTRUCTION" as const,
        isExplicitUserOverrideRequest: false,
        priorNode: createDecisionNode("p_unconfirmed_dir", {
          impactTier: "CORE_ARCHITECTURAL",
          couplingLevel: 1.5,
          rollbackCost: 1.5,
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "CONSTRAINED_BY_PRIOR",
      },
      {
        name: "collateral vs W=25 peripheral node with 0 dependents -> ESCALATE_TO_HITL (exact threshold >= 25)",
        intentType: "INFERRED_COLLATERAL_ASSUMPTION" as const,
        isExplicitUserOverrideRequest: false,
        priorNode: createDecisionNode("p_w25", {
          impactTier: "PERIPHERAL",
          couplingLevel: 0.5,
          rollbackCost: 0.5, // structural = 15
          provenance: "SYSTEM1_PRIMARY_DIRECT", // 11 -> total = 26 >= 25 (< 40)
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "ESCALATE_TO_HITL",
      },
      {
        name: "collateral vs W=13 peripheral node with 1 dependent -> ESCALATE_TO_HITL (D+ >= 1)",
        intentType: "INFERRED_COLLATERAL_ASSUMPTION" as const,
        isExplicitUserOverrideRequest: false,
        priorNode: createDecisionNode("p_dep1", {
          impactTier: "PERIPHERAL",
          couplingLevel: 0,
          rollbackCost: 0, // structural = 8
          dependedBy: ["child_1"], // topology = 3 -> total = 11 < 25, D+ = 1
        }),
        dependents: [createDecisionNode("child_1")],
        expected: "ESCALATE_TO_HITL",
      },
      {
        name: "collateral vs W=19 peripheral node with 0 dependents -> LOCALIZED_OVERRIDE",
        intentType: "INFERRED_COLLATERAL_ASSUMPTION" as const,
        isExplicitUserOverrideRequest: false,
        priorNode: createDecisionNode("p_w19", {
          impactTier: "PERIPHERAL",
          couplingLevel: 0.8,
          rollbackCost: 0.8, // structural = 19 < 25
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "LOCALIZED_OVERRIDE",
      },
      // --- Confirmed DIRECT_USER_INSTRUCTION + isExplicitUserOverrideRequest === true ---
      {
        name: "confirmed direct user override vs W=51 node with 0 dependents -> ESCALATE_TO_HITL (exact threshold >= 50)",
        intentType: "DIRECT_USER_INSTRUCTION" as const,
        isExplicitUserOverrideRequest: true,
        priorNode: createDecisionNode("p_w51", {
          impactTier: "PERIPHERAL",
          couplingLevel: 1.5,
          rollbackCost: 1.5, // structural = 29
          provenance: "USER_EXPLICIT_HITL", // 22 -> total = 51 >= 50
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "ESCALATE_TO_HITL",
      },
      {
        name: "confirmed direct user override vs W=11 node with 1 dependent -> ESCALATE_TO_HITL (D+ >= 1)",
        intentType: "DIRECT_USER_INSTRUCTION" as const,
        isExplicitUserOverrideRequest: true,
        priorNode: createDecisionNode("p_dir_dep", {
          impactTier: "PERIPHERAL",
          couplingLevel: 0,
          rollbackCost: 0,
          dependedBy: ["child_2"],
        }),
        dependents: [createDecisionNode("child_2")],
        expected: "ESCALATE_TO_HITL",
      },
      {
        name: "confirmed direct user override vs W=45 isolated PERIPHERAL node (0 dependents) -> LOCALIZED_OVERRIDE",
        intentType: "DIRECT_USER_INSTRUCTION" as const,
        isExplicitUserOverrideRequest: true,
        priorNode: createDecisionNode("p_w45", {
          impactTier: "PERIPHERAL",
          couplingLevel: 1.5,
          rollbackCost: 1.5, // structural = 29
          provenance: "SYSTEM1_PRIMARY_DIRECT",
          dominanceMargin: 1.0, // 16 -> total = 45 < 50, 0 dependents
        }),
        dependents: [] as DecisionGraphNode[],
        expected: "LOCALIZED_OVERRIDE",
      },
    ])("$name", ({ intentType, isExplicitUserOverrideRequest, priorNode, dependents, expected }) => {
      const allNodes: Record<string, DecisionGraphNode> = {
        [priorNode.decisionId]: priorNode,
      };
      for (const dep of dependents) {
        allNodes[dep.decisionId] = dep;
      }

      expect(
        evaluateAntiDominoGate(
          { intentType, isExplicitUserOverrideRequest },
          priorNode,
          allNodes,
        ),
      ).toBe(expected);
    });
  });
});
