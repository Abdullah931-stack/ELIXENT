// @vitest-environment jsdom
/**
 * Phase 5 (Wave 5.1) — Native SVG DecisionGraphExplorer, Sidebar Controls
 * (`decision_ledger` filtering, Graph button, Workspace Switcher, ZIP Export)
 * & Wave 5.1 Architectural Boundary Contracts (`DEF-13`, `clientServerBoundaryGuardPlugin`)
 *
 * Covers:
 * - `src/components/agent/decision-graph-explorer.tsx` (SRS-03 §4 `REQ-GRAPH-UI-01..04`)
 * - `src/components/layout/sidebar.tsx` (Plan Wave 5.1 Task 5.B)
 * - Static & Vite boundary plugin verification across all 11 Wave 5.1 target modules
 */

import React, { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  DecisionGraphNode,
  DecisionLedgerDocument,
} from "@/core/agent/atms/dag";
import type { FileRecord, WorkspaceRecord } from "@/types/rpc-contracts";
import { sessionKeyStore } from "@/lib/sync/session-key-store";
import { SyncCryptoGateway } from "@/lib/sync/sync-crypto-gateway";
import { WorkspaceZipExportError } from "@/lib/export/workspace-zip-exporter";

const {
  mockNavigateTo,
  mockGetUserFiles,
  mockGetDeletedFiles,
  mockGetFile,
  mockCreateFile,
  mockMoveFile,
  mockImportFile,
  mockListWorkspacesRpc,
  mockCreateWorkspaceRpc,
  mockExportWorkspaceAsZip,
  mockToast,
} = vi.hoisted(() => ({
  mockNavigateTo: vi.fn(),
  mockGetUserFiles: vi.fn(),
  mockGetDeletedFiles: vi.fn(),
  mockGetFile: vi.fn(),
  mockCreateFile: vi.fn(),
  mockMoveFile: vi.fn(),
  mockImportFile: vi.fn(),
  mockListWorkspacesRpc: vi.fn(),
  mockCreateWorkspaceRpc: vi.fn(),
  mockExportWorkspaceAsZip: vi.fn(),
  mockToast: vi.fn(),
}));

// Mock only external HTTP/RPC, navigation, auth, toast, and ZIP download boundaries.
vi.mock("@/client/navigation", () => ({
  navigateTo: (...args: unknown[]) => mockNavigateTo(...args),
}));

vi.mock("@/client/rpc-client", () => ({
  getUserFiles: (...args: unknown[]) => mockGetUserFiles(...args),
  getDeletedFiles: (...args: unknown[]) => mockGetDeletedFiles(...args),
  getFile: (...args: unknown[]) => mockGetFile(...args),
  createFile: (...args: unknown[]) => mockCreateFile(...args),
  moveFile: (...args: unknown[]) => mockMoveFile(...args),
  importFile: (...args: unknown[]) => mockImportFile(...args),
  listWorkspacesRpc: (...args: unknown[]) => mockListWorkspacesRpc(...args),
  createWorkspaceRpc: (...args: unknown[]) => mockCreateWorkspaceRpc(...args),
  deleteFile: vi.fn(),
  restoreWorkspaceFileRpc: vi.fn(),
  renameFile: vi.fn(),
  copyFile: vi.fn(),
  toggleFileEncryption: vi.fn(),
  updateFileContent: vi.fn(),
  getUserVaultProfile: vi.fn().mockResolvedValue({ success: false, data: null }),
  decryptEntireWorkspaceRpc: vi.fn(),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue({ data: { user: { id: "user-graph-1" } } }),
    },
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock("@/lib/parsers/pdf-ocr-engine", () => ({
  isOcrPackageInstalled: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/export/workspace-zip-exporter", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/export/workspace-zip-exporter")>();
  return {
    ...actual,
    exportWorkspaceAsZip: (...args: unknown[]) =>
      mockExportWorkspaceAsZip(...args),
  };
});

import { DecisionGraphExplorer } from "@/components/agent/decision-graph-explorer";
import { Sidebar } from "@/components/layout/sidebar";
import {
  WorkspaceTabsProvider,
  useWorkspaceTabs,
  type WorkspaceTabsContextValue,
} from "@/components/editor/workspace-tab-bar";

function buildNode(
  overrides: Partial<DecisionGraphNode> & { decisionId: string },
): DecisionGraphNode {
  return {
    ...overrides,
    decisionId: overrides.decisionId,
    topicSlug: overrides.topicSlug ?? `topic-${overrides.decisionId}`,
    questionPrompt:
      overrides.questionPrompt ?? `Question for ${overrides.decisionId}?`,
    conceptTags: overrides.conceptTags ?? ["architecture"],
    selectedOptionKey: overrides.selectedOptionKey ?? "option-a",
    selectionRationale:
      overrides.selectionRationale ?? `Rationale for ${overrides.decisionId}`,
    runnerUpOptionKey: overrides.runnerUpOptionKey ?? "option-b",
    evaluatedAlternatives: overrides.evaluatedAlternatives ?? [
      {
        optionKey: overrides.selectedOptionKey ?? "option-a",
        neutralSummary: "Primary winning architecture option",
        rationaleAndPremises: "Lowest operational coupling",
      },
      {
        optionKey: "option-b",
        neutralSummary: "Secondary fallback option",
        rationaleAndPremises: "Higher migration cost",
      },
    ],
    status: overrides.status ?? "APPROVED_DIRECT",
    lifecycleStatus: overrides.lifecycleStatus ?? "IN",
    impactTier: overrides.impactTier ?? "CORE_ARCHITECTURAL",
    isLoadBearing: overrides.isLoadBearing ?? true,
    dependsOn: overrides.dependsOn ?? [],
    dependedBy: overrides.dependedBy ?? [],
    affectedSections: overrides.affectedSections ?? [],
    changeWeight: overrides.changeWeight ?? {
      total: 65,
      structural: 25,
      provenance: 15,
      topology: 15,
      surface: 10,
    },
  };
}

/**
 * Builds a 4-node chain: d1 <- d2 <- d3 <- d4
 * (d4 depends on d3, d3 refines d2, d2 depends on d1).
 * Supplied out of topological order to verify deterministic layout sorting.
 */
function buildChainLedger(): DecisionLedgerDocument {
  const d1 = buildNode({
    decisionId: "dec-1",
    topicSlug: "database-engine",
    selectedOptionKey: "postgresql",
    dependedBy: ["dec-2"],
    changeWeight: {
      total: 85,
      structural: 30,
      provenance: 20,
      topology: 20,
      surface: 15,
    },
    affectedSections: [
      { fileId: "file-arch", headingSlug: "storage-layer" },
    ],
  });
  const d2 = buildNode({
    decisionId: "dec-2",
    topicSlug: "orm-layer",
    selectedOptionKey: "drizzle-orm",
    status: "APPROVED_CONSERVATIVE",
    dependsOn: ["dec-1"],
    dependedBy: ["dec-3"],
    changeWeight: {
      total: 55,
      structural: 20,
      provenance: 15,
      topology: 10,
      surface: 10,
    },
    affectedSections: [
      { fileId: "file-arch", headingSlug: "orm-contracts" },
    ],
  });
  const d3 = buildNode({
    decisionId: "dec-3",
    topicSlug: "query-isolation",
    selectedOptionKey: "workspace-scoped-indexes",
    dependsOn: ["dec-2"],
    dependedBy: ["dec-4"],
    changeWeight: {
      total: 40,
      structural: 15,
      provenance: 10,
      topology: 10,
      surface: 5,
    },
  });
  const d4 = buildNode({
    decisionId: "dec-4",
    topicSlug: "cache-strategy",
    selectedOptionKey: "redis-write-through",
    dependsOn: ["dec-3"],
    changeWeight: {
      total: 30,
      structural: 10,
      provenance: 10,
      topology: 5,
      surface: 5,
    },
  });

  return {
    schemaVersion: "2.0.0",
    workspaceId: "ws-graph",
    updatedAt: "2026-02-01T00:00:00.000Z",
    taxonomy: null,
    // Intentionally out of order to verify deterministic topological column assignment
    nodes: {
      "dec-4": d4,
      "dec-2": d2,
      "dec-1": d1,
      "dec-3": d3,
    },
    edges: [
      {
        edgeId: "edge-2-1",
        sourceDecisionId: "dec-2",
        targetDecisionId: "dec-1",
        relation: "DEPENDS_ON",
        confidence: 0.92,
        justification: "Drizzle schema dialect requires PostgreSQL engine.",
      },
      {
        edgeId: "edge-3-2",
        sourceDecisionId: "dec-3",
        targetDecisionId: "dec-2",
        relation: "REFINES",
        confidence: 0.85,
        justification: "Adds composite unique indexes on Drizzle tables.",
      },
      {
        edgeId: "edge-4-3",
        sourceDecisionId: "dec-4",
        targetDecisionId: "dec-3",
        relation: "DEPENDS_ON",
        confidence: 0.78,
        justification: "Cache keys mirror workspace-scoped isolation rules.",
      },
    ],
  };
}

function buildFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  return {
    id: overrides.id ?? "file-doc-1",
    userId: overrides.userId ?? "user-graph-1",
    workspaceId: overrides.workspaceId ?? "ws-1",
    title: overrides.title ?? "architecture.md",
    content: overrides.content ?? "# Architecture",
    parentFolderId: overrides.parentFolderId ?? null,
    isFolder: overrides.isFolder ?? false,
    isAiExcluded: overrides.isAiExcluded ?? false,
    artifactRole: overrides.artifactRole ?? "document",
    isEncrypted: overrides.isEncrypted ?? false,
    encryptionMetadata: overrides.encryptionMetadata ?? null,
    etag: overrides.etag ?? "etag-1",
    version: overrides.version ?? 1,
    deletedAt: overrides.deletedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
  };
}

function buildWorkspaceRecord(
  overrides: Partial<WorkspaceRecord> = {},
): WorkspaceRecord {
  return {
    id: overrides.id ?? "ws-1",
    userId: overrides.userId ?? "user-graph-1",
    name: overrides.name ?? "Primary Workspace",
    description: overrides.description ?? null,
    isEncrypted: overrides.isEncrypted ?? false,
    defaultPermissionMode: overrides.defaultPermissionMode ?? "safe",
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
  };
}

function TabsBridge({
  onReady,
}: {
  onReady: (ctx: WorkspaceTabsContextValue) => void;
}) {
  const ctx = useWorkspaceTabs();
  useEffect(() => {
    onReady(ctx);
  }, [ctx, onReady]);
  return null;
}

describe("DecisionGraphExplorer — Native SVG Topological Graph & Inspector (REQ-GRAPH-UI-01..04)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionKeyStore.purgeKeys(false);
  });

  afterEach(() => {
    cleanup();
    sessionKeyStore.purgeKeys(false);
  });

  it("lays out nodes in deterministic left-to-right topological columns with Bézier edges and supports Node/Edge inspection, Depth Filtering (1 Hop / 2 Hops / Full Chain), and section jumps", () => {
    const ledger = buildChainLedger();
    const onJumpToSection = vi.fn();

    render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={vi.fn()}
        workspaceId="ws-graph"
        ledgerDocument={ledger}
        onJumpToSection={onJumpToSection}
      />,
    );

    const svg = screen.getByTestId("decision-graph-svg");
    expect(svg.tagName.toLowerCase()).toBe("svg");

    // Verify deterministic left-to-right topological x positions: dec-1 < dec-2 < dec-3 < dec-4
    const getNodeGroupByTopic = (topic: string): SVGGElement => {
      const textEl = screen.getByText(topic);
      const group = textEl.closest("g");
      if (!group) throw new Error(`Missing <g> for ${topic}`);
      return group;
    };
    const parseTranslateX = (g: SVGGElement): number => {
      const match = /translate\(([-\d.]+),/.exec(g.getAttribute("transform") ?? "");
      return match ? Number(match[1]) : NaN;
    };

    const g1 = getNodeGroupByTopic("database-engine");
    const g2 = getNodeGroupByTopic("orm-layer");
    const g3 = getNodeGroupByTopic("query-isolation");
    const g4 = getNodeGroupByTopic("cache-strategy");

    expect(parseTranslateX(g1)).toBeLessThan(parseTranslateX(g2));
    expect(parseTranslateX(g2)).toBeLessThan(parseTranslateX(g3));
    expect(parseTranslateX(g3)).toBeLessThan(parseTranslateX(g4));

    // Verify Bézier edge paths (C control points) and edge labels exist
    const bezierPaths = Array.from(svg.querySelectorAll("path")).filter((p) =>
      /^M .+ C .+/.test(p.getAttribute("d") ?? ""),
    );
    expect(bezierPaths.length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText("DEPENDS_ON").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("REFINES")).toBeDefined();

    // Click node dec-1 -> opens Decision Inspector Drawer with full details
    fireEvent.click(g1);
    const drawer = screen.getByLabelText("Decision Inspector Drawer");
    expect(drawer.textContent).toContain("dec-1");
    expect(drawer.textContent).toContain("Rationale for dec-1");
    expect(drawer.textContent).toContain("W_eff: 85");
    expect(drawer.textContent).toContain("W_base: 85");
    expect(drawer.textContent).toContain("Evaluated Alternatives (2)");
    expect(drawer.textContent).toContain("Selected");

    // Depth Filter: with dec-1 selected, "1 Hop" highlights dec-1 & dec-2, dims dec-3 & dec-4
    fireEvent.click(screen.getByRole("button", { name: "1 Hop" }));
    expect(g1.getAttribute("opacity")).toBe("1");
    expect(g2.getAttribute("opacity")).toBe("1");
    expect(g3.getAttribute("opacity")).toBe("0.25");
    expect(g4.getAttribute("opacity")).toBe("0.25");

    // "2 Hops" includes dec-3 while still dimming dec-4
    fireEvent.click(screen.getByRole("button", { name: "2 Hops" }));
    expect(g3.getAttribute("opacity")).toBe("1");
    expect(g4.getAttribute("opacity")).toBe("0.25");

    // "Full Chain" highlights all 4 nodes
    fireEvent.click(screen.getByRole("button", { name: "Full Chain" }));
    expect(g4.getAttribute("opacity")).toBe("1");

    // Click affected section link -> invokes onJumpToSection(fileId, headingSlug)
    fireEvent.click(
      screen.getByRole("button", { name: /file-arch#storage-layer/i }),
    );
    expect(onJumpToSection).toHaveBeenCalledWith("file-arch", "storage-layer");

    // Click downstream linked decision button in Inspector -> navigates to dec-2
    fireEvent.click(screen.getByRole("button", { name: "dec-2" }));
    expect(drawer.textContent).toContain("Rationale for dec-2");
    expect(drawer.textContent).toContain("W_eff: 55");
    expect(drawer.textContent).toContain("W_base: 55");

    // Click directed edge (REFINES) -> switches drawer to Edge Inspector
    const refinesEdgeGroup = screen.getByText("REFINES").closest("g")!;
    fireEvent.click(refinesEdgeGroup);
    expect(drawer.textContent).toContain("Edge Inspector");
    expect(drawer.textContent).toContain("85%");
    expect(drawer.textContent).toContain(
      "Adds composite unique indexes on Drizzle tables.",
    );
  });

  it("handles cyclic decision dependencies deterministically without infinite loops and supports Download JSON", () => {
    const cycleLedger: DecisionLedgerDocument = {
      schemaVersion: "2.0.0",
      workspaceId: "ws-cycle",
      updatedAt: "2026-02-01T00:00:00.000Z",
      taxonomy: null,
      nodes: {
        "c-a": buildNode({
          decisionId: "c-a",
          topicSlug: "cycle-alpha",
          dependsOn: ["c-b"],
          dependedBy: ["c-b"],
        }),
        "c-b": buildNode({
          decisionId: "c-b",
          topicSlug: "cycle-beta",
          dependsOn: ["c-a"],
          dependedBy: ["c-a"],
        }),
      },
      edges: [
        {
          edgeId: "e-ab",
          sourceDecisionId: "c-a",
          targetDecisionId: "c-b",
          relation: "DEPENDS_ON",
        },
        {
          edgeId: "e-ba",
          sourceDecisionId: "c-b",
          targetDecisionId: "c-a",
          relation: "OVERRIDES",
        },
      ],
    };

    const createObjectURL = vi.fn(() => "blob:ledger-json");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={vi.fn()}
        ledgerDocument={cycleLedger}
      />,
    );

    expect(screen.getByText("cycle-alpha")).toBeDefined();
    expect(screen.getByText("cycle-beta")).toBeDefined();
    expect(screen.getByText("2 nodes")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /Download JSON/i }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:ledger-json");

    anchorClickSpy.mockRestore();
  });

  it("loads and decrypts an encrypted decision_ledger from workspace RPC when ledgerDocument is omitted, and reports vault-locked error when locked", async () => {
    const ledger = buildChainLedger();
    const masterKey = new Uint8Array(32);
    crypto.getRandomValues(masterKey);
    sessionKeyStore.setMasterKey(masterKey);

    const enc = await SyncCryptoGateway.encryptOutbound(
      "ledger-file-1",
      JSON.stringify(ledger),
      "user-graph-1",
    );

    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "ledger-file-1",
          workspaceId: "ws-graph",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
          isEncrypted: true,
        }),
      ],
    });
    mockGetFile.mockResolvedValue({
      success: true,
      data: buildFileRecord({
        id: "ledger-file-1",
        workspaceId: "ws-graph",
        userId: "user-graph-1",
        title: "decisions.ledger.json",
        artifactRole: "decision_ledger",
        isEncrypted: true,
        content: enc.ciphertextBase64,
        encryptionMetadata: enc.encryptionMetadata,
      }),
    });

    const { unmount } = render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={vi.fn()}
        workspaceId="ws-graph"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("database-engine")).toBeDefined();
    });

    unmount();

    // Now lock the vault and verify fail-closed message
    sessionKeyStore.purgeKeys(false);
    const lockedRender = render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={vi.fn()}
        workspaceId="ws-graph"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Vault is locked\. Unlock your vault/i),
      ).toBeDefined();
    });
    lockedRender.unmount();

    // Now unlock with a mismatched key -> real AES-GCM fails with status === "error"
    // and DecisionGraphExplorer surfaces decryption error cleanly instead of JSON.parse crash
    const wrongKey = new Uint8Array(32);
    crypto.getRandomValues(wrongKey);
    sessionKeyStore.setMasterKey(wrongKey);
    render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={vi.fn()}
        workspaceId="ws-graph"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/decrypt/i)).toBeDefined();
    });
  });

  it("defaults to IN-only HTMS isolation, reveals STALE/SUPERSEDED/OUT badges and dashed OVERRIDES edges on opt-in, syncs initialIncludeInactive on reopen, and inspects W_eff/W_base, impactTier, evaluatedByModelId, and activeNogoods", () => {
    const htmsLedger: DecisionLedgerDocument = {
      schemaVersion: "2.1.0",
      workspaceId: "ws-htms",
      updatedAt: "2026-03-01T00:00:00.000Z",
      taxonomy: null,
      nodes: {
        "dec-in": buildNode({
          decisionId: "dec-in",
          topicSlug: "active-storage",
          selectedOptionKey: "postgres-cluster",
          lifecycleStatus: "IN",
          impactTier: "CORE_ARCHITECTURAL",
          isLoadBearing: true,
          evaluatedByModelId: "google/gemini-decision-1",
          changeWeight: {
            total: 78,
            baseTotal: 42,
            effectiveTotal: 78,
            structural: 25,
            provenance: 10,
            topology: 4,
            surface: 3,
            grounding: 6,
            empirical: 4,
          },
        }),
        "dec-stale": buildNode({
          decisionId: "dec-stale",
          topicSlug: "drifted-cache",
          selectedOptionKey: "redis-lru",
          lifecycleStatus: "STALE",
          semanticDrift: true,
          impactTier: "PERIPHERAL",
          isLoadBearing: false,
        }),
        "dec-sup": buildNode({
          decisionId: "dec-sup",
          topicSlug: "legacy-storage",
          selectedOptionKey: "sqlite-single",
          lifecycleStatus: "SUPERSEDED",
          supersededByDecisionId: "dec-in",
          impactTier: "CORE_ARCHITECTURAL",
          isLoadBearing: true,
        }),
        "dec-out": buildNode({
          decisionId: "dec-out",
          topicSlug: "retired-queue",
          selectedOptionKey: "in-memory-q",
          lifecycleStatus: "OUT",
          impactTier: "PERIPHERAL",
          isLoadBearing: false,
        }),
      },
      edges: [
        {
          edgeId: "edge-override-1",
          sourceDecisionId: "dec-in",
          targetDecisionId: "dec-sup",
          relation: "OVERRIDES",
          confidence: 0.96,
          justification: "Upgraded from single-node SQLite to clustered PostgreSQL.",
        },
        {
          edgeId: "edge-stale-dep",
          sourceDecisionId: "dec-stale",
          targetDecisionId: "dec-in",
          relation: "DEPENDS_ON",
          edgeStrength: "HARD_PREREQUISITE",
          confidence: 0.91,
        },
      ],
      nogoods: [
        {
          nogoodId: "ng-active-1",
          conflictingAssignments: [
            { decisionId: "dec-in", optionKey: "postgres-cluster" },
            { decisionId: "dec-out", optionKey: "in-memory-q" },
          ],
          conflictPrinciple: "Clustered storage forbids single-process in-memory queue",
          conceptTags: ["storage", "queue"],
          status: "ACTIVE",
          source: "VERIFIED_RELATIONAL_CONFLICT",
          confidence: 0.95,
          rationale: "Distributed writers lose jobs queued in process RAM.",
          createdAt: "2026-03-01T00:00:00.000Z",
        },
        {
          nogoodId: "ng-resolved-1",
          conflictingAssignments: [
            { decisionId: "dec-in", optionKey: "postgres-cluster" },
            { decisionId: "dec-stale", optionKey: "redis-lru" },
          ],
          conflictPrinciple: "Resolved legacy cache conflict should remain hidden",
          conceptTags: ["cache"],
          status: "RESOLVED_BY_BRIDGE",
          resolvedByDecisionId: "dec-bridge",
          source: "USER_EXPLICIT_HITL",
          confidence: 1,
          rationale: "Resolved by bridge decision.",
          createdAt: "2026-03-01T00:00:00.000Z",
        },
      ],
    };

    const onClose = vi.fn();
    const { rerender } = render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={onClose}
        workspaceId="ws-htms"
        ledgerDocument={htmsLedger}
      />,
    );

    // Default includeInactive === false -> strictly IN-only
    const toggleBtn = screen.getByTestId("decision-graph-include-inactive-toggle");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("1 node")).toBeDefined();
    expect(screen.getByText("active-storage")).toBeDefined();
    expect(screen.queryByText("drifted-cache")).toBeNull();
    expect(screen.queryByText("legacy-storage")).toBeNull();
    expect(screen.queryByText("retired-queue")).toBeNull();
    expect(screen.queryByText("OVERRIDES")).toBeNull();

    // SVG card displays dual W_eff & W_base when inherited effectiveTotal !== baseTotal
    expect(screen.getByText("W_eff:78 (B:42)")).toBeDefined();

    // Click active node -> Inspector Drawer shows W_eff, W_base, impactTier, isLoadBearing, evaluatedByModelId, and ACTIVE nogoods only
    fireEvent.click(screen.getByText("active-storage").closest("g")!);
    const drawer = screen.getByLabelText("Decision Inspector Drawer");
    expect(drawer.textContent).toContain("W_eff: 78");
    expect(drawer.textContent).toContain("W_base: 42");
    expect(drawer.textContent).toContain("Grounding6");
    expect(drawer.textContent).toContain("Empirical4");
    expect(drawer.textContent).toContain("CORE_ARCHITECTURAL");
    expect(drawer.textContent).toContain("Load-Bearing");
    expect(drawer.textContent).toContain("google/gemini-decision-1");
    expect(drawer.textContent).toContain("Active Nogoods (1)");
    expect(drawer.textContent).toContain(
      "Clustered storage forbids single-process in-memory queue",
    );
    expect(drawer.textContent).not.toContain(
      "Resolved legacy cache conflict should remain hidden",
    );

    // Opt-in toggle reveals STALE, SUPERSEDED, OUT nodes & dashed OVERRIDES edge
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("4 nodes")).toBeDefined();
    expect(screen.getByText("drifted-cache")).toBeDefined();
    expect(screen.getByText("legacy-storage")).toBeDefined();
    expect(screen.getByText("retired-queue")).toBeDefined();
    expect(screen.getByText("STALE")).toBeDefined();
    expect(screen.getByText("SUPERSEDED")).toBeDefined();
    expect(screen.getByText("OUT")).toBeDefined();

    const overridesEdgeGroup = screen.getByText("OVERRIDES").closest("g")!;
    const dashedPath = overridesEdgeGroup.querySelector("path[stroke-dasharray='5 4']");
    expect(dashedPath).not.toBeNull();

    // Inspect STALE (semanticDrift, without optional grounding/empirical) and SUPERSEDED (supersededByDecisionId jump) nodes
    fireEvent.click(screen.getByText("drifted-cache").closest("g")!);
    const staleDrawer = screen.getByLabelText("Decision Inspector Drawer");
    expect(staleDrawer.textContent).toContain("Semantic Drift");
    expect(staleDrawer.textContent).not.toContain("Grounding");
    expect(staleDrawer.textContent).not.toContain("Empirical");
    fireEvent.click(screen.getByText("legacy-storage").closest("g")!);
    expect(screen.getByLabelText("Decision Inspector Drawer").textContent).toContain("Superseded by:");
    fireEvent.click(screen.getByRole("button", { name: "dec-in" }));
    expect(screen.getByLabelText("Decision Inspector Drawer").textContent).toContain("active-storage");

    // Reopen synchronization: closing and reopening with initialIncludeInactive={true} vs {false}
    rerender(
      <DecisionGraphExplorer
        isOpen={false}
        onClose={onClose}
        workspaceId="ws-htms"
        ledgerDocument={htmsLedger}
        initialIncludeInactive={false}
      />,
    );
    rerender(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={onClose}
        workspaceId="ws-htms"
        ledgerDocument={htmsLedger}
        initialIncludeInactive={true}
      />,
    );
    expect(
      screen
        .getByTestId("decision-graph-include-inactive-toggle")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("4 nodes")).toBeDefined();

    rerender(
      <DecisionGraphExplorer
        isOpen={false}
        onClose={onClose}
        workspaceId="ws-htms"
        ledgerDocument={htmsLedger}
        initialIncludeInactive={true}
      />,
    );
    rerender(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={onClose}
        workspaceId="ws-htms"
        ledgerDocument={htmsLedger}
        initialIncludeInactive={false}
      />,
    );
    expect(
      screen
        .getByTestId("decision-graph-include-inactive-toggle")
        .getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.getByText("1 node")).toBeDefined();
  });

  it("renders decision-graph-svg immediately when ledgerDocument prop arrives mid-fetch while getUserFiles is still pending", async () => {
    let resolveFiles!: (value: { success: boolean; data: FileRecord[] }) => void;
    mockGetUserFiles.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFiles = resolve;
        }),
    );

    const onClose = vi.fn();
    const { rerender } = render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={onClose}
        workspaceId="ws-graph"
        ledgerDocument={null}
      />,
    );

    expect(screen.getByText("Loading decision ledger...").tagName).toBe("SPAN");

    const ledger = buildChainLedger();
    rerender(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={onClose}
        workspaceId="ws-graph"
        ledgerDocument={ledger}
      />,
    );

    const svg = screen.getByTestId("decision-graph-svg");
    expect(svg.textContent).toContain("database-engine");
    expect(screen.queryByText("Loading decision ledger...")).toBeNull();

    await act(async () => {
      resolveFiles({ success: true, data: [] });
      await Promise.resolve();
    });

    expect(screen.getByTestId("decision-graph-svg").textContent).toContain(
      "database-engine",
    );
  });

  it("clears an active loadError when a non-null ledgerDocument prop subsequently arrives", async () => {
    mockGetUserFiles.mockResolvedValueOnce({
      success: false,
      error: "Network ledger error",
    });

    const onClose = vi.fn();
    const { rerender } = render(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={onClose}
        workspaceId="ws-graph"
        ledgerDocument={null}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Network ledger error").tagName).toBe("P");
    });

    rerender(
      <DecisionGraphExplorer
        isOpen={true}
        onClose={onClose}
        workspaceId="ws-graph"
        ledgerDocument={buildChainLedger()}
      />,
    );

    expect(screen.getByTestId("decision-graph-svg").textContent).toContain(
      "database-engine",
    );
    expect(screen.queryByText("Network ledger error")).toBeNull();
  });
});

describe("Sidebar — Decision Ledger Filtering, Graph Action, Workspace Switcher & ZIP Export (Wave 5.1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    sessionKeyStore.purgeKeys(false);

    mockListWorkspacesRpc.mockResolvedValue({
      success: true,
      data: [
        buildWorkspaceRecord({ id: "ws-1", name: "Workspace Alpha" }),
        buildWorkspaceRecord({ id: "ws-2", name: "Workspace Beta" }),
      ],
    });
    mockGetDeletedFiles.mockResolvedValue({ success: true, data: [] });
  });

  afterEach(() => {
    cleanup();
  });

  it("hides artifactRole='decision_ledger' from the Markdown file tree, shows active node count on Decision Graph button, renders compact UnresolvedEditsTracker, and switches workspaces", async () => {
    const ledger = buildChainLedger();

    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "doc-ws1",
          workspaceId: "ws-1",
          title: "design-spec.md",
          artifactRole: "document",
        }),
        buildFileRecord({
          id: "ledger-ws1",
          workspaceId: "ws-1",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
        }),
        buildFileRecord({
          id: "doc-ws2",
          workspaceId: "ws-2",
          title: "beta-notes.md",
          artifactRole: "document",
        }),
      ],
    });
    mockGetFile.mockResolvedValue({
      success: true,
      data: buildFileRecord({
        id: "ledger-ws1",
        workspaceId: "ws-1",
        title: "decisions.ledger.json",
        artifactRole: "decision_ledger",
        content: JSON.stringify(ledger),
      }),
    });

    let ctx!: WorkspaceTabsContextValue;
    render(
      <WorkspaceTabsProvider>
        <TabsBridge onReady={(c) => (ctx = c)} />
        <Sidebar userId="user-graph-1" />
      </WorkspaceTabsProvider>,
    );

    // Wait for ws-1 files and ledger preload
    await waitFor(() => {
      expect(screen.getByText("design-spec.md")).toBeDefined();
      expect(screen.queryByText("beta-notes.md")).toBeNull();
    });

    // decisions.ledger.json MUST be filtered out of raw Markdown tree
    expect(screen.queryByText("decisions.ledger.json")).toBeNull();
    // ws-2 file MUST be isolated away while ws-1 is active
    expect(screen.queryByText("beta-notes.md")).toBeNull();

    // Decision Graph header button shows preloaded active node count (4) and opens explorer
    const graphBtn = await screen.findByRole("button", {
      name: /Decision Graph/i,
    });
    await waitFor(() => {
      expect(graphBtn.textContent).toContain("4");
    });

    fireEvent.click(graphBtn);
    expect(
      screen.getByRole("dialog", { name: "Decision Graph Explorer" }),
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Close Decision Graph Explorer" }),
    );

    // Compact UnresolvedEditsTracker appears in Files header when pending hunks exist
    act(() => {
      ctx.setGhostHunksForFile("doc-ws1", [
        {
          hunkId: "h-sb-1",
          decisionIds: ["dec-1"],
          headingSlug: "intro",
          from: 0,
          to: 3,
          originalSlice: "Old",
          replacementText: "New",
          status: "preview_ready",
        },
      ]);
    });
    expect(screen.getByText("1 Unresolved")).toBeDefined();

    // Switching workspace updates file tree to ws-2
    const switcher = screen.getByLabelText("Active Workspace");
    fireEvent.change(switcher, { target: { value: "ws-2" } });

    await waitFor(() => {
      expect(screen.getByText("beta-notes.md")).toBeDefined();
    });
    expect(screen.queryByText("design-spec.md")).toBeNull();
  });

  it("Export Workspace (.zip) handles ENCRYPTED_EXPORT_UNCONFIRMED by prompting confirmation and retrying with confirmedPlaintextExport: true", async () => {
    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "enc-doc-1",
          workspaceId: "ws-1",
          title: "vault-doc.md",
          isEncrypted: true,
        }),
      ],
    });
    mockGetFile.mockResolvedValue({
      success: true,
      data: buildFileRecord({
        id: "enc-doc-1",
        workspaceId: "ws-1",
        title: "vault-doc.md",
        isEncrypted: true,
        content: "ciphertext",
      }),
    });

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const createObjectURL = vi.fn(() => "blob:ws-zip");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    mockExportWorkspaceAsZip
      .mockRejectedValueOnce(
        new WorkspaceZipExportError(
          "ENCRYPTED_EXPORT_UNCONFIRMED",
          "Confirm plaintext export",
        ),
      )
      .mockResolvedValueOnce(new Blob(["PK\x03\x04"], { type: "application/zip" }));

    render(
      <WorkspaceTabsProvider>
        <Sidebar userId="user-graph-1" />
      </WorkspaceTabsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("vault-doc.md")).toBeDefined();
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Export Workspace \(\.zip\)/i }),
    );

    await waitFor(() => {
      expect(mockExportWorkspaceAsZip).toHaveBeenCalledTimes(2);
    });

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(mockExportWorkspaceAsZip).toHaveBeenNthCalledWith(
      1,
      "ws-1",
      expect.objectContaining({ confirmedPlaintextExport: false }),
    );
    expect(mockExportWorkspaceAsZip).toHaveBeenNthCalledWith(
      2,
      "ws-1",
      expect.objectContaining({ confirmedPlaintextExport: true }),
    );
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:ws-zip");

    confirmSpy.mockRestore();
    anchorClickSpy.mockRestore();
  });

  it("counts strictly IN-only active nodes in the Decision Graph badge, opens via WorkspaceTabsContext with initialIncludeInactive, and falls back to local modal state without WorkspaceTabsProvider", async () => {
    const mixedLedger: DecisionLedgerDocument = {
      schemaVersion: "2.1.0",
      workspaceId: "ws-1",
      updatedAt: "2026-03-01T00:00:00.000Z",
      taxonomy: null,
      nodes: {
        "in-1": buildNode({ decisionId: "in-1", topicSlug: "active-one", lifecycleStatus: "IN" }),
        "in-2": buildNode({ decisionId: "in-2", topicSlug: "active-two", lifecycleStatus: "IN" }),
        "st-1": buildNode({ decisionId: "st-1", topicSlug: "stale-one", lifecycleStatus: "STALE" }),
        "sp-1": buildNode({ decisionId: "sp-1", topicSlug: "sup-one", lifecycleStatus: "SUPERSEDED" }),
        "ot-1": buildNode({ decisionId: "ot-1", topicSlug: "out-one", lifecycleStatus: "OUT" }),
      },
      edges: [],
      nogoods: [],
    };

    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "doc-ws1",
          workspaceId: "ws-1",
          title: "spec.md",
          artifactRole: "document",
        }),
        buildFileRecord({
          id: "ledger-ws1",
          workspaceId: "ws-1",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
        }),
      ],
    });
    mockGetFile.mockResolvedValue({
      success: true,
      data: buildFileRecord({
        id: "ledger-ws1",
        workspaceId: "ws-1",
        title: "decisions.ledger.json",
        artifactRole: "decision_ledger",
        content: JSON.stringify(mixedLedger),
      }),
    });

    let ctx!: WorkspaceTabsContextValue;
    const providerRender = render(
      <WorkspaceTabsProvider>
        <TabsBridge onReady={(c) => (ctx = c)} />
        <Sidebar userId="user-graph-1" />
      </WorkspaceTabsProvider>,
    );

    const graphBtn = await screen.findByRole("button", { name: /Decision Graph/i });
    await waitFor(() => {
      // Must count strictly 2 IN nodes (excluding STALE, SUPERSEDED, OUT)
      expect(graphBtn.textContent).toContain("2");
      expect(graphBtn.textContent).not.toContain("5");
    });

    // Cross-sibling openDecisionGraph({ includeInactive: true }) opens modal with history active
    act(() => {
      ctx.openDecisionGraph({ includeInactive: true });
    });
    expect(
      screen.getByRole("dialog", { name: "Decision Graph Explorer" }),
    ).toBeDefined();
    expect(
      screen
        .getByTestId("decision-graph-include-inactive-toggle")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("5 nodes")).toBeDefined();

    act(() => {
      ctx.closeDecisionGraph();
    });
    expect(
      screen.queryByRole("dialog", { name: "Decision Graph Explorer" }),
    ).toBeNull();
    providerRender.unmount();

    // Standalone Sidebar without WorkspaceTabsProvider falls back cleanly to local modal state
    render(<Sidebar userId="user-graph-1" />);
    const standaloneBtn = await screen.findByRole("button", {
      name: /Decision Graph/i,
    });
    await waitFor(() => {
      expect(standaloneBtn.textContent).toContain("2");
    });

    fireEvent.click(standaloneBtn);
    expect(
      screen.getByRole("dialog", { name: "Decision Graph Explorer" }),
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Close Decision Graph Explorer" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Decision Graph Explorer" }),
    ).toBeNull();
  });

  it("re-fetches decisions.ledger.json whenever isDecisionGraphOpen transitions to true (cross-sibling openDecisionGraph and Sidebar button), refreshing badge count and modal nodes", async () => {
    const initialLedger: DecisionLedgerDocument = {
      schemaVersion: "2.1.0",
      workspaceId: "ws-1",
      updatedAt: "2026-03-01T00:00:00.000Z",
      taxonomy: null,
      nodes: {
        "dec-init": buildNode({
          decisionId: "dec-init",
          topicSlug: "initial-node",
          lifecycleStatus: "IN",
        }),
      },
      edges: [],
      nogoods: [],
    };

    const refreshedLedgerV2: DecisionLedgerDocument = {
      schemaVersion: "2.1.0",
      workspaceId: "ws-1",
      updatedAt: "2026-03-01T00:05:00.000Z",
      taxonomy: null,
      nodes: {
        "dec-init": buildNode({
          decisionId: "dec-init",
          topicSlug: "initial-node",
          lifecycleStatus: "IN",
        }),
        "dec-fresh-in": buildNode({
          decisionId: "dec-fresh-in",
          topicSlug: "fresh-active-node",
          lifecycleStatus: "IN",
        }),
        "dec-fresh-stale": buildNode({
          decisionId: "dec-fresh-stale",
          topicSlug: "fresh-stale-node",
          lifecycleStatus: "STALE",
        }),
      },
      edges: [],
      nogoods: [],
    };

    const refreshedLedgerV3: DecisionLedgerDocument = {
      schemaVersion: "2.1.0",
      workspaceId: "ws-1",
      updatedAt: "2026-03-01T00:10:00.000Z",
      taxonomy: null,
      nodes: {
        ...refreshedLedgerV2.nodes,
        "dec-third-in": buildNode({
          decisionId: "dec-third-in",
          topicSlug: "third-active-node",
          lifecycleStatus: "IN",
        }),
      },
      edges: [],
      nogoods: [],
    };

    let currentLedger = initialLedger;
    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "doc-ws1",
          workspaceId: "ws-1",
          title: "spec.md",
          artifactRole: "document",
        }),
        buildFileRecord({
          id: "ledger-ws1",
          workspaceId: "ws-1",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
        }),
      ],
    });
    mockGetFile.mockImplementation(async () => ({
      success: true,
      data: buildFileRecord({
        id: "ledger-ws1",
        workspaceId: "ws-1",
        title: "decisions.ledger.json",
        artifactRole: "decision_ledger",
        content: JSON.stringify(currentLedger),
      }),
    }));

    let ctx!: WorkspaceTabsContextValue;
    render(
      <WorkspaceTabsProvider>
        <TabsBridge onReady={(c) => (ctx = c)} />
        <Sidebar userId="user-graph-1" />
      </WorkspaceTabsProvider>,
    );

    const graphBtn = await screen.findByRole("button", { name: /Decision Graph/i });
    await waitFor(() => {
      expect(graphBtn.textContent).toContain("1");
    });

    // Mutate backend ledger post-mount, then open via cross-sibling WorkspaceTabsContext with includeInactive: true
    currentLedger = refreshedLedgerV2;
    act(() => {
      ctx.openDecisionGraph({ includeInactive: true });
    });

    await waitFor(() => {
      expect(screen.getByText("fresh-active-node")).toBeDefined();
      expect(screen.getByText("fresh-stale-node")).toBeDefined();
      expect(screen.getByText("3 nodes")).toBeDefined();
      // Sidebar badge MUST reflect strictly 2 IN-only nodes
      expect(graphBtn.textContent).toContain("2");
    });

    act(() => {
      ctx.closeDecisionGraph();
    });

    // Mutate backend ledger again, then open via Sidebar button (defaults to IN-only)
    currentLedger = refreshedLedgerV3;
    fireEvent.click(graphBtn);

    await waitFor(() => {
      expect(screen.getByText("third-active-node")).toBeDefined();
      expect(screen.getByText("3 nodes")).toBeDefined();
      expect(screen.queryByText("fresh-stale-node")).toBeNull();
      expect(graphBtn.textContent).toContain("3");
    });
  });

  it("shows 'Loading...' instead of 'No files yet' while workspaces are loading, then isolates ws-1 without leaking ws-2", async () => {
    let resolveWorkspaces!: (value: {
      success: boolean;
      data: WorkspaceRecord[];
    }) => void;
    mockListWorkspacesRpc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWorkspaces = resolve;
        }),
    );

    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "doc-ws1",
          workspaceId: "ws-1",
          title: "design-spec.md",
          artifactRole: "document",
        }),
        buildFileRecord({
          id: "doc-ws2",
          workspaceId: "ws-2",
          title: "beta-notes.md",
          artifactRole: "document",
        }),
      ],
    });

    render(
      <WorkspaceTabsProvider>
        <Sidebar userId="user-graph-1" />
      </WorkspaceTabsProvider>,
    );

    expect(screen.getByText("Loading...").tagName).toBe("DIV");
    expect(screen.queryByText("No files yet")).toBeNull();
    expect(screen.queryByText("beta-notes.md")).toBeNull();

    await act(async () => {
      resolveWorkspaces({
        success: true,
        data: [
          buildWorkspaceRecord({ id: "ws-1", name: "Workspace Alpha" }),
          buildWorkspaceRecord({ id: "ws-2", name: "Workspace Beta" }),
        ],
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen.getByText("design-spec.md").closest("a")?.getAttribute("href"),
      ).toBe("/workspace/editor/doc-ws1");
      expect(screen.queryByText("beta-notes.md")).toBeNull();
    });
  });

  it("falls back to loading available files when listWorkspacesRpc resolves with an empty workspace list", async () => {
    mockListWorkspacesRpc.mockResolvedValueOnce({
      success: true,
      data: [],
    });
    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "doc-fallback",
          workspaceId: "ws-fallback",
          title: "fallback-doc.md",
          artifactRole: "document",
        }),
      ],
    });

    render(
      <WorkspaceTabsProvider>
        <Sidebar userId="user-graph-1" />
      </WorkspaceTabsProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText("fallback-doc.md").closest("a")?.getAttribute("href"),
      ).toBe("/workspace/editor/doc-fallback");
    });
    expect(screen.queryByText("Loading...")).toBeNull();
  });

  it("prevents a slow stale workspace ledger fetch from overwriting the active workspace decisionLedgerDoc during rapid workspace switching", async () => {
    const ws1Ledger: DecisionLedgerDocument = {
      schemaVersion: "2.1.0",
      workspaceId: "ws-1",
      updatedAt: "2026-03-01T00:00:00.000Z",
      taxonomy: null,
      nodes: {
        "dec-ws1-a": buildNode({
          decisionId: "dec-ws1-a",
          topicSlug: "stale-ws1-node-a",
          lifecycleStatus: "IN",
        }),
        "dec-ws1-b": buildNode({
          decisionId: "dec-ws1-b",
          topicSlug: "stale-ws1-node-b",
          lifecycleStatus: "IN",
        }),
      },
      edges: [],
      nogoods: [],
    };
    const ws2Ledger: DecisionLedgerDocument = {
      schemaVersion: "2.1.0",
      workspaceId: "ws-2",
      updatedAt: "2026-03-01T00:05:00.000Z",
      taxonomy: null,
      nodes: {
        "dec-ws2-only": buildNode({
          decisionId: "dec-ws2-only",
          topicSlug: "active-ws2-node",
          lifecycleStatus: "IN",
        }),
      },
      edges: [],
      nogoods: [],
    };

    mockGetUserFiles.mockResolvedValue({
      success: true,
      data: [
        buildFileRecord({
          id: "doc-ws1",
          workspaceId: "ws-1",
          title: "alpha.md",
          artifactRole: "document",
        }),
        buildFileRecord({
          id: "ledger-ws1",
          workspaceId: "ws-1",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
        }),
        buildFileRecord({
          id: "doc-ws2",
          workspaceId: "ws-2",
          title: "beta.md",
          artifactRole: "document",
        }),
        buildFileRecord({
          id: "ledger-ws2",
          workspaceId: "ws-2",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
        }),
      ],
    });

    let resolveWs1Ledger!: (value: { success: boolean; data: FileRecord }) => void;
    mockGetFile.mockImplementation(async (fileId: string) => {
      if (fileId === "ledger-ws1") {
        return new Promise((resolve) => {
          resolveWs1Ledger = resolve;
        });
      }
      return {
        success: true,
        data: buildFileRecord({
          id: "ledger-ws2",
          workspaceId: "ws-2",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
          content: JSON.stringify(ws2Ledger),
        }),
      };
    });

    render(
      <WorkspaceTabsProvider>
        <Sidebar userId="user-graph-1" />
      </WorkspaceTabsProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText("alpha.md").closest("a")?.getAttribute("href"),
      ).toBe("/workspace/editor/doc-ws1");
    });

    // Switch rapidly to ws-2 while ws-1's ledger fetch is still pending
    const switcher = screen.getByLabelText("Active Workspace");
    fireEvent.change(switcher, { target: { value: "ws-2" } });

    const graphBtn = await screen.findByRole("button", { name: /Decision Graph/i });
    await waitFor(() => {
      expect(
        screen.getByText("beta.md").closest("a")?.getAttribute("href"),
      ).toBe("/workspace/editor/doc-ws2");
      expect(graphBtn.textContent).toContain("1");
    });

    // Now resolve the stale ws-1 ledger fetch -> MUST be ignored by isStale
    await act(async () => {
      resolveWs1Ledger({
        success: true,
        data: buildFileRecord({
          id: "ledger-ws1",
          workspaceId: "ws-1",
          title: "decisions.ledger.json",
          artifactRole: "decision_ledger",
          content: JSON.stringify(ws1Ledger),
        }),
      });
      await Promise.resolve();
    });

    expect(graphBtn.textContent).toContain("1");
    expect(graphBtn.textContent).not.toContain("2");
  });
});
