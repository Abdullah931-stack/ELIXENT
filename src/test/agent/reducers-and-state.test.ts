/**
 * Test Suite: AgentGraphState Channels & Pure Reducers
 *
 * Verifies:
 * 1. Pure Reducer Contracts & Semantics (ELIXENT-ARCH-02 §2):
 *    - `reduceSearchReport`: Composite key deduplication (fileId:headingSlug), inspected paths union, summary fallback.
 *    - `reduceLocalInspectionState`: Deduplicated set union for visited paths.
 *    - `reduceAssumptions`: Upsert by assumptionId with deep field update.
 *    - `reduceMasterLedger`: ATMS DAG merge with strict sentinel filtering (__PROJECT_TAXONOMY__, __*).
 *    - `reduceProjectTaxonomy`: Null-coalescing last-write replacement.
 *    - `reduceInvalidationMap`: SectionTarget aggregation & deduplication by (fileId:headingSlug).
 *    - `reduceBudgetTracking`: Arbitrary-precision BigInt arithmetic serialized to JSON-safe decimal strings.
 *    - `reduceSearchLoopCount`: Monotonic loop counting with strict MAX_SEARCH_LOOPS (3) ceiling.
 * 2. Native 18-Channel AgentGraphState & applyStateDelta Lifecycle (ADR-009, SRS-01 §2.3):
 *    - createInitialAgentGraphState initializes all 18 canonical channels with isolated defaults.
 *    - applyStateDelta applies pure reducers across multi-step transitions, including
 *      reduceMessages upsert-by-id, clearInvalidationMap, and replaceMasterLedger.
 * 3. Architectural Invariants:
 *    - Zero I/O, zero async, zero input mutation (verified under Object.freeze).
 *    - Lossless JSON serializability at channel boundaries.
 */

import { describe, it, expect } from "vitest";

import {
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
  getEvidenceRank,
  MAX_SEARCH_LOOPS,
  MAX_REVALIDATION_WAVES,
  SEARCH_EVIDENCE_KIND_RANK,
  type AgentConversationMessage,
  type SearchReport,
  type SearchReportEvidence,
  type SearchLoopOrigin,
  type SectionInvalidationTarget,
  type PendingHashRefresh,
  type ScoredDecisionCandidate,
  type UserRequest,
  type BudgetTrackingState,
  type UnresolvedDecision,
  type ClarifyingQuestionBatch,
} from "@/core/agent/reducers";

import {
  createInitialAgentGraphState,
  applyStateDelta,
  type AssumptionItem,
} from "@/core/agent/state";

import {
  PROJECT_TAXONOMY_SENTINEL_ID,
  type ProjectTaxonomyState,
} from "@/core/agent/taxonomy/predefined-tags";

import type {
  ATMSDecisionNode,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import {
  QuestionQueueSchema,
  type QuestionQueue,
  type SearchEvidenceKind,
  type SectionTarget,
} from "@/core/agent/schemas/decision-schemas";

// ---------------------------------------------------------------------------
// Helper Fiactory Functions for Real Test Fixtures
// ---------------------------------------------------------------------------

function createTestDecisionNode(
  decisionId: string,
  overrides?: Partial<ATMSDecisionNode>,
): ATMSDecisionNode {
  return {
    decisionId,
    topicSlug: "topic_architecture",
    questionPrompt: `Decision prompt for ${decisionId}`,
    conceptTags: ["system_architecture_and_design"],
    selectedOptionKey: "opt_primary",
    selectionRationale: "Optimal architectural tradeoff",
    runnerUpOptionKey: "opt_fallback",
    evaluatedAlternatives: [
      {
        optionKey: "opt_primary",
        neutralSummary: "Primary option summary",
        rationaleAndPremises: "Approved based on simplicity",
      },
      {
        optionKey: "opt_fallback",
        neutralSummary: "Fallback option summary",
        rationaleAndPremises: "Rejected due to overhead",
      },
    ],
    status: "APPROVED_DIRECT",
    lifecycleStatus: "IN",
    impactTier: "CORE_ARCHITECTURAL",
    isLoadBearing: true,
    dependsOn: [],
    dependedBy: [],
    affectedSections: [],
    ...overrides,
  };
}

function createTestAssumptionItem(
  assumptionId: string,
  overrides?: Partial<AssumptionItem>,
): AssumptionItem {
  return {
    assumptionId,
    statement: `Assumption statement for ${assumptionId}`,
    conceptTags: ["data_modeling_storage_and_persistence"],
    affectedSections: [
      { fileId: "file-core.md", headingSlug: "architecture-overview" },
    ],
    dependsOn: [],
    ...overrides,
  };
}

function createTestNogood(
  nogoodId: string,
  overrides?: Partial<ScopedSemanticNogood>,
): ScopedSemanticNogood {
  return {
    nogoodId,
    conflictingAssignments: [
      { decisionId: "dec_auth", optionKey: "opt_stateless_jwt" },
      { decisionId: "dec_session", optionKey: "opt_server_revocation_only" },
    ],
    conflictPrinciple: `Incompatible architectural choices for ${nogoodId}`,
    conceptTags: ["security_cryptography_and_privacy"],
    status: "ACTIVE",
    source: "VERIFIED_RELATIONAL_CONFLICT",
    confidence: 0.95,
    rationale: "Verified relational conflict between auth and session options",
    createdAt: "2026-11-30T12:00:00.000Z",
    ...overrides,
  };
}

describe("AgentGraphState Channels & Pure Reducers (Wave 9.1)", () => {
  // =========================================================================
  // 1. reduceSearchReport: Evidence & Path Merging
  // =========================================================================
  describe("1. reduceSearchReport", () => {
    it("should return empty report when merging two empty search reports", () => {
      const current: SearchReport = {
        evidenceItems: [],
        inspectedPaths: [],
        summary: "",
      };
      const update: SearchReport = {
        evidenceItems: [],
        inspectedPaths: [],
        summary: "",
      };

      const result = reduceSearchReport(current, update);

      expect(result.evidenceItems).toEqual([]);
      expect(result.inspectedPaths).toEqual([]);
      expect(result.summary).toBe("");
    });

    it("should merge non-overlapping evidence items and retain both", () => {
      const current: SearchReport = {
        evidenceItems: [
          {
            fileId: "doc-1.md",
            headingSlug: "intro",
            breadcrumb: ["Root", "Intro"],
            textExcerpt: "Intro excerpt",
          },
        ],
        inspectedPaths: ["doc-1.md#intro"],
        summary: "Current summary",
      };

      const update: SearchReport = {
        evidenceItems: [
          {
            fileId: "doc-2.md",
            headingSlug: "methods",
            breadcrumb: ["Root", "Methods"],
            textExcerpt: "Methods excerpt",
          },
        ],
        inspectedPaths: ["doc-2.md#methods"],
        summary: "Update summary",
      };

      const result = reduceSearchReport(current, update);

      expect(result.evidenceItems).toHaveLength(2);
      expect(result.evidenceItems[0].fileId).toBe("doc-1.md");
      expect(result.evidenceItems[1].fileId).toBe("doc-2.md");
      expect(result.inspectedPaths).toEqual([
        "doc-1.md#intro",
        "doc-2.md#methods",
      ]);
      expect(result.summary).toBe("Update summary");
    });

    it("should overwrite older duplicate evidence with newer entry matching composite key (fileId:headingSlug)", () => {
      const current: SearchReport = {
        evidenceItems: [
          {
            fileId: "doc-1.md",
            headingSlug: "architecture",
            breadcrumb: ["System"],
            textExcerpt: "Old architecture text",
          },
        ],
        inspectedPaths: ["doc-1.md#architecture"],
        summary: "Old summary",
      };

      const update: SearchReport = {
        evidenceItems: [
          {
            fileId: "doc-1.md",
            headingSlug: "architecture",
            breadcrumb: ["System", "Updated"],
            textExcerpt: "New refined architecture text",
            vaultRef: "vault_ref://doc-1#architecture",
          },
        ],
        inspectedPaths: ["doc-1.md#architecture"],
        summary: "Refined summary",
      };

      const result = reduceSearchReport(current, update);

      expect(result.evidenceItems).toHaveLength(1);
      expect(result.evidenceItems[0]).toEqual({
        fileId: "doc-1.md",
        headingSlug: "architecture",
        breadcrumb: ["System", "Updated"],
        textExcerpt: "New refined architecture text",
        vaultRef: "vault_ref://doc-1#architecture",
      });
      expect(result.summary).toBe("Refined summary");
    });

    it("should differentiate composite keys when fileId matches but headingSlug differs, or vice versa", () => {
      const current: SearchReport = {
        evidenceItems: [
          {
            fileId: "doc-common.md",
            headingSlug: "heading-alpha",
            breadcrumb: ["A"],
            textExcerpt: "Text A",
          },
          {
            fileId: "doc-alpha.md",
            headingSlug: "common-heading",
            breadcrumb: ["Common"],
            textExcerpt: "Text Alpha Common",
          },
        ],
        inspectedPaths: ["doc-common.md#heading-alpha", "doc-alpha.md#common-heading"],
        summary: "Initial",
      };

      const update: SearchReport = {
        evidenceItems: [
          {
            fileId: "doc-common.md",
            headingSlug: "heading-beta",
            breadcrumb: ["B"],
            textExcerpt: "Text B",
          },
          {
            fileId: "doc-beta.md",
            headingSlug: "common-heading",
            breadcrumb: ["Common"],
            textExcerpt: "Text Beta Common",
          },
        ],
        inspectedPaths: ["doc-common.md#heading-beta", "doc-beta.md#common-heading"],
        summary: "Updated",
      };

      const result = reduceSearchReport(current, update);

      expect(result.evidenceItems).toHaveLength(4);
      const keys = result.evidenceItems.map(
        (item) => `${item.fileId}:${item.headingSlug}`,
      );
      expect(keys).toEqual([
        "doc-common.md:heading-alpha",
        "doc-alpha.md:common-heading",
        "doc-common.md:heading-beta",
        "doc-beta.md:common-heading",
      ]);
    });

    it("should fallback to current summary if update summary is empty string", () => {
      const current: SearchReport = {
        evidenceItems: [],
        inspectedPaths: [],
        summary: "Preserved current summary",
      };
      const update: SearchReport = {
        evidenceItems: [],
        inspectedPaths: [],
        summary: "",
      };

      const result = reduceSearchReport(current, update);
      expect(result.summary).toBe("Preserved current summary");
    });

    it("should deduplicate inspectedPaths via set union preserving encounter order", () => {
      const current: SearchReport = {
        evidenceItems: [],
        inspectedPaths: ["p1", "p2", "p3"],
        summary: "",
      };
      const update: SearchReport = {
        evidenceItems: [],
        inspectedPaths: ["p2", "p3", "p4", "p5"],
        summary: "",
      };

      const result = reduceSearchReport(current, update);
      expect(result.inspectedPaths).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    });

    it("should not mutate input arguments even when frozen with Object.freeze", () => {
      const current = Object.freeze({
        evidenceItems: Object.freeze([
          Object.freeze({
            fileId: "f1",
            headingSlug: "h1",
            breadcrumb: Object.freeze(["b1"]),
            textExcerpt: "t1",
          }),
        ]),
        inspectedPaths: Object.freeze(["p1"]),
        summary: "frozen current",
      });

      const update = Object.freeze({
        evidenceItems: Object.freeze([
          Object.freeze({
            fileId: "f1",
            headingSlug: "h1",
            breadcrumb: Object.freeze(["b1_updated"]),
            textExcerpt: "t1_updated",
          }),
        ]),
        inspectedPaths: Object.freeze(["p1", "p2"]),
        summary: "frozen update",
      });

      expect(() => reduceSearchReport(current as any, update as any)).not.toThrow();
      const result = reduceSearchReport(current as any, update as any);
      expect(result.evidenceItems[0].textExcerpt).toBe("t1_updated");
      expect(result.inspectedPaths).toEqual(["p1", "p2"]);
    });

    it.each<{
      evidenceKind: SearchEvidenceKind | undefined;
      expectedRank: number;
    }>([
      { evidenceKind: "section_body", expectedRank: 3 },
      { evidenceKind: "lexical_match", expectedRank: 2 },
      { evidenceKind: "heading_stub", expectedRank: 1 },
      { evidenceKind: undefined, expectedRank: 1 },
    ])(
      "ranks evidenceKind=$evidenceKind at precedence $expectedRank (defaulting omitted to heading_stub)",
      ({ evidenceKind, expectedRank }) => {
        expect(SEARCH_EVIDENCE_KIND_RANK).toEqual({
          section_body: 3,
          lexical_match: 2,
          heading_stub: 1,
        });
        const entry: SearchReportEvidence = {
          fileId: "doc.md",
          headingSlug: "intro",
          breadcrumb: ["Intro"],
          textExcerpt: "excerpt",
          ...(evidenceKind ? { evidenceKind } : {}),
        };
        expect(getEvidenceRank(entry)).toBe(expectedRank);
      },
    );

    it.each<{
      label: string;
      currentKind: SearchEvidenceKind | undefined;
      updateKind: SearchEvidenceKind | undefined;
      expectedWinner: "current" | "update";
    }>([
      {
        label: "lexical_match upgrades heading_stub",
        currentKind: "heading_stub",
        updateKind: "lexical_match",
        expectedWinner: "update",
      },
      {
        label: "section_body upgrades heading_stub",
        currentKind: "heading_stub",
        updateKind: "section_body",
        expectedWinner: "update",
      },
      {
        label: "section_body upgrades lexical_match",
        currentKind: "lexical_match",
        updateKind: "section_body",
        expectedWinner: "update",
      },
      {
        label: "heading_stub never overwrites section_body",
        currentKind: "section_body",
        updateKind: "heading_stub",
        expectedWinner: "current",
      },
      {
        label: "lexical_match never overwrites section_body",
        currentKind: "section_body",
        updateKind: "lexical_match",
        expectedWinner: "current",
      },
      {
        label: "heading_stub never overwrites lexical_match",
        currentKind: "lexical_match",
        updateKind: "heading_stub",
        expectedWinner: "current",
      },
      {
        label: "lexical_match upgrades omitted evidenceKind (default heading_stub)",
        currentKind: undefined,
        updateKind: "lexical_match",
        expectedWinner: "update",
      },
      {
        label: "omitted evidenceKind never overwrites lexical_match",
        currentKind: "lexical_match",
        updateKind: undefined,
        expectedWinner: "current",
      },
      {
        label: "equal rank section_body prefers fresher update",
        currentKind: "section_body",
        updateKind: "section_body",
        expectedWinner: "update",
      },
      {
        label: "equal rank lexical_match prefers fresher update",
        currentKind: "lexical_match",
        updateKind: "lexical_match",
        expectedWinner: "update",
      },
      {
        label: "equal rank heading_stub prefers fresher update",
        currentKind: "heading_stub",
        updateKind: "heading_stub",
        expectedWinner: "update",
      },
    ])(
      "enforces strict evidence precedence: $label",
      ({ currentKind, updateKind, expectedWinner }) => {
        const currentEntry: SearchReportEvidence = {
          fileId: "spec.md",
          headingSlug: "storage-layer",
          breadcrumb: ["Spec", "Storage"],
          textExcerpt: "current-excerpt",
          ...(currentKind ? { evidenceKind: currentKind } : {}),
        };
        const updateEntry: SearchReportEvidence = {
          fileId: "spec.md",
          headingSlug: "storage-layer",
          breadcrumb: ["Spec", "Storage"],
          textExcerpt: "update-excerpt",
          ...(updateKind ? { evidenceKind: updateKind } : {}),
        };

        const result = reduceSearchReport(
          { evidenceItems: [currentEntry], inspectedPaths: [], summary: "s1" },
          { evidenceItems: [updateEntry], inspectedPaths: [], summary: "s2" },
        );

        expect(result.evidenceItems).toHaveLength(1);
        expect(result.evidenceItems[0].textExcerpt).toBe(
          expectedWinner === "current" ? "current-excerpt" : "update-excerpt",
        );
      },
    );

    it("preserves winner ownBodyHash and backfills only when missing without mutating frozen entries", () => {
      const hashBody = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const hashStub = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

      // Case 1: Higher-rank current already has ownBodyHash -> loser stub hash must NOT overwrite it
      const preserved = reduceSearchReport(
        Object.freeze({
          evidenceItems: Object.freeze([
            Object.freeze({
              fileId: "doc.md",
              headingSlug: "s1",
              breadcrumb: Object.freeze(["S1"]),
              textExcerpt: "Full body text",
              evidenceKind: "section_body" as const,
              ownBodyHash: hashBody,
            }),
          ]),
          inspectedPaths: Object.freeze(["doc.md#s1"]),
          summary: "initial",
        }),
        Object.freeze({
          evidenceItems: Object.freeze([
            Object.freeze({
              fileId: "doc.md",
              headingSlug: "s1",
              breadcrumb: Object.freeze(["S1"]),
              textExcerpt: "[Heading Level 2] S1",
              evidenceKind: "heading_stub" as const,
              ownBodyHash: hashStub,
            }),
          ]),
          inspectedPaths: Object.freeze(["doc.md#s1"]),
          summary: "",
        }),
      );
      expect(preserved.evidenceItems[0].textExcerpt).toBe("Full body text");
      expect(preserved.evidenceItems[0].ownBodyHash).toBe(hashBody);
      expect(preserved.summary).toBe("initial");

      // Case 2: Higher-rank current lacks ownBodyHash -> backfills from lower-rank update immutably
      const backfilledOnDowngrade = reduceSearchReport(
        Object.freeze({
          evidenceItems: Object.freeze([
            Object.freeze({
              fileId: "doc.md",
              headingSlug: "s2",
              breadcrumb: Object.freeze(["S2"]),
              textExcerpt: "Body without hash",
              evidenceKind: "section_body" as const,
            }),
          ]),
          inspectedPaths: Object.freeze([]),
          summary: "c",
        }),
        Object.freeze({
          evidenceItems: Object.freeze([
            Object.freeze({
              fileId: "doc.md",
              headingSlug: "s2",
              breadcrumb: Object.freeze(["S2"]),
              textExcerpt: "[Heading Level 2] S2",
              evidenceKind: "heading_stub" as const,
              ownBodyHash: hashStub,
            }),
          ]),
          inspectedPaths: Object.freeze([]),
          summary: "u",
        }),
      );
      expect(backfilledOnDowngrade.evidenceItems[0].textExcerpt).toBe("Body without hash");
      expect(backfilledOnDowngrade.evidenceItems[0].ownBodyHash).toBe(hashStub);

      // Case 3: Higher-rank update lacks ownBodyHash -> backfills from lower-rank current
      const backfilledOnUpgrade = reduceSearchReport(
        {
          evidenceItems: [
            {
              fileId: "doc.md",
              headingSlug: "s3",
              breadcrumb: ["S3"],
              textExcerpt: "[Heading Level 2] S3",
              evidenceKind: "heading_stub",
              ownBodyHash: hashStub,
            },
          ],
          inspectedPaths: [],
          summary: "",
        },
        {
          evidenceItems: [
            {
              fileId: "doc.md",
              headingSlug: "s3",
              breadcrumb: ["S3"],
              textExcerpt: "Lexical match without hash",
              evidenceKind: "lexical_match",
            },
          ],
          inspectedPaths: [],
          summary: "upgraded",
        },
      );
      expect(backfilledOnUpgrade.evidenceItems[0].textExcerpt).toBe(
        "Lexical match without hash",
      );
      expect(backfilledOnUpgrade.evidenceItems[0].ownBodyHash).toBe(hashStub);

      // Case 4: Intra-array duplicate inside current still obeys strict rank precedence
      const intraCurrent = reduceSearchReport(
        {
          evidenceItems: [
            {
              fileId: "doc.md",
              headingSlug: "s4",
              breadcrumb: ["S4"],
              textExcerpt: "Full body in current",
              evidenceKind: "section_body",
              ownBodyHash: hashBody,
            },
            {
              fileId: "doc.md",
              headingSlug: "s4",
              breadcrumb: ["S4"],
              textExcerpt: "[Heading Level 2] S4",
              evidenceKind: "heading_stub",
            },
          ],
          inspectedPaths: [],
          summary: "intra",
        },
        { evidenceItems: [], inspectedPaths: [], summary: "" },
      );
      expect(intraCurrent.evidenceItems).toHaveLength(1);
      expect(intraCurrent.evidenceItems[0].textExcerpt).toBe("Full body in current");
      expect(intraCurrent.evidenceItems[0].ownBodyHash).toBe(hashBody);
    });
  });

  // =========================================================================
  // 2. reduceLocalInspectionState: Deduplicated Set Union
  // =========================================================================
  describe("2. reduceLocalInspectionState", () => {
    it("should produce a deduplicated union of paths preserving first encounter order", () => {
      const current = ["fileA#sec1", "fileB#sec2"];
      const update = ["fileB#sec2", "fileC#sec3", "fileA#sec1"];

      const result = reduceLocalInspectionState(current, update);
      expect(result).toEqual(["fileA#sec1", "fileB#sec2", "fileC#sec3"]);
    });

    it("should handle empty arrays on either or both sides", () => {
      expect(reduceLocalInspectionState([], [])).toEqual([]);
      expect(reduceLocalInspectionState(["a", "b"], [])).toEqual(["a", "b"]);
      expect(reduceLocalInspectionState([], ["x", "y"])).toEqual(["x", "y"]);
    });

    it("should eliminate internal duplicates present within either input array", () => {
      const current = ["dup1", "dup1", "uniqueA"];
      const update = ["dup2", "dup2", "uniqueB", "dup1"];

      const result = reduceLocalInspectionState(current, update);
      expect(result).toEqual(["dup1", "uniqueA", "dup2", "uniqueB"]);
    });

    it("should remain strictly pure without mutating inputs under Object.freeze", () => {
      const current = Object.freeze(["a", "b", "c"]);
      const update = Object.freeze(["c", "d", "e"]);

      expect(() => reduceLocalInspectionState(current as any, update as any)).not.toThrow();
      const result = reduceLocalInspectionState(current as any, update as any);
      expect(result).toEqual(["a", "b", "c", "d", "e"]);
      expect(current).toEqual(["a", "b", "c"]);
    });
  });

  // =========================================================================
  // 3. reduceAssumptions: Upsert by assumptionId
  // =========================================================================
  describe("3. reduceAssumptions", () => {
    it("should return empty array when both inputs are empty", () => {
      const result = reduceAssumptions([], []);
      expect(result).toEqual([]);
    });

    it("should append assumptions with distinct IDs", () => {
      const item1 = createTestAssumptionItem("asm_001");
      const item2 = createTestAssumptionItem("asm_002");

      const result = reduceAssumptions([item1], [item2]);
      expect(result).toHaveLength(2);
      expect(result.map((a) => a.assumptionId)).toEqual(["asm_001", "asm_002"]);
    });

    it("should replace existing assumption when update has matching assumptionId", () => {
      const original = createTestAssumptionItem("asm_001", {
        statement: "Original draft premise",
        dependsOn: ["prior_01"],
      });

      const updated = createTestAssumptionItem("asm_001", {
        statement: "Refined and validated premise",
        dependsOn: ["prior_01", "prior_02"],
        conceptTags: ["security_cryptography_and_privacy"],
      });

      const result = reduceAssumptions([original], [updated]);

      expect(result).toHaveLength(1);
      expect(result[0].statement).toBe("Refined and validated premise");
      expect(result[0].dependsOn).toEqual(["prior_01", "prior_02"]);
      expect(result[0].conceptTags).toEqual(["security_cryptography_and_privacy"]);
    });

    it("should resolve intra-batch duplicates in update by keeping the last occurrence", () => {
      const original = createTestAssumptionItem("asm_001", { statement: "v1" });
      const update1 = createTestAssumptionItem("asm_001", { statement: "v2" });
      const update2 = createTestAssumptionItem("asm_001", { statement: "v3_latest" });

      const result = reduceAssumptions([original], [update1, update2]);

      expect(result).toHaveLength(1);
      expect(result[0].statement).toBe("v3_latest");
    });

    it("should preserve input immutability when input arrays and objects are frozen", () => {
      const item1 = Object.freeze(createTestAssumptionItem("asm_f1"));
      const item2 = Object.freeze(createTestAssumptionItem("asm_f2"));
      const current = Object.freeze([item1]);
      const update = Object.freeze([item2]);

      expect(() => reduceAssumptions(current as any, update as any)).not.toThrow();
      const result = reduceAssumptions(current as any, update as any);
      expect(result).toHaveLength(2);
    });
  });

  // =========================================================================
  // 4. reduceMasterLedger: DAG Deep Merge & Sentinel Exclusion
  // =========================================================================
  describe("4. reduceMasterLedger", () => {
    it("should merge non-overlapping decisions from current and update", () => {
      const nodeA = createTestDecisionNode("dec_alpha");
      const nodeB = createTestDecisionNode("dec_beta");

      const current = { dec_alpha: nodeA };
      const update = { dec_beta: nodeB };

      const result = reduceMasterLedger(current, update);

      expect(Object.keys(result)).toEqual(["dec_alpha", "dec_beta"]);
      expect(result.dec_alpha).toEqual(nodeA);
      expect(result.dec_beta).toEqual(nodeB);
    });

    it("should overwrite existing decision with update node on matching decisionId", () => {
      const original = createTestDecisionNode("dec_alpha", {
        selectedOptionKey: "opt_v1",
        selectionRationale: "v1 rationale",
      });
      const updated = createTestDecisionNode("dec_alpha", {
        selectedOptionKey: "opt_v2",
        selectionRationale: "v2 rationale",
        isLoadBearing: false,
      });

      const result = reduceMasterLedger({ dec_alpha: original }, { dec_alpha: updated });

      expect(Object.keys(result)).toEqual(["dec_alpha"]);
      expect(result.dec_alpha.selectedOptionKey).toBe("opt_v2");
      expect(result.dec_alpha.selectionRationale).toBe("v2 rationale");
      expect(result.dec_alpha.isLoadBearing).toBe(false);
    });

    it("should strictly filter system-reserved sentinel __PROJECT_TAXONOMY__ from current", () => {
      const reservedNode = createTestDecisionNode(PROJECT_TAXONOMY_SENTINEL_ID);
      const validNode = createTestDecisionNode("dec_valid");

      const current = {
        [PROJECT_TAXONOMY_SENTINEL_ID]: reservedNode,
        dec_valid: validNode,
      };
      const update = {};

      const result = reduceMasterLedger(current, update);

      expect(result[PROJECT_TAXONOMY_SENTINEL_ID]).toBeUndefined();
      expect(result.dec_valid).toBeDefined();
      expect(Object.keys(result)).toEqual(["dec_valid"]);
    });

    it("should strictly filter system-reserved sentinel __PROJECT_TAXONOMY__ from update", () => {
      const reservedNode = createTestDecisionNode(PROJECT_TAXONOMY_SENTINEL_ID);
      const validNode = createTestDecisionNode("dec_valid");

      const current = { dec_valid: validNode };
      const update = { [PROJECT_TAXONOMY_SENTINEL_ID]: reservedNode };

      const result = reduceMasterLedger(current, update);

      expect(result[PROJECT_TAXONOMY_SENTINEL_ID]).toBeUndefined();
      expect(result.dec_valid).toBeDefined();
    });

    it("should filter out all system reserved IDs matching double underscore prefix (__*)", () => {
      const node1 = createTestDecisionNode("__INTERNAL_CHECKPOINT__");
      const node2 = createTestDecisionNode("__RESERVED_ROUTER__");
      const validNode = createTestDecisionNode("dec_valid_node");

      const current = { __INTERNAL_CHECKPOINT__: node1 };
      const update = { __RESERVED_ROUTER__: node2, dec_valid_node: validNode };

      const result = reduceMasterLedger(current, update);

      expect(Object.keys(result)).toEqual(["dec_valid_node"]);
      expect(result.dec_valid_node).toEqual(validNode);
    });

    it("should not mutate frozen record inputs", () => {
      const nodeA = Object.freeze(createTestDecisionNode("dec_a"));
      const nodeB = Object.freeze(createTestDecisionNode("dec_b"));
      const current = Object.freeze({ dec_a: nodeA });
      const update = Object.freeze({ dec_b: nodeB });

      expect(() => reduceMasterLedger(current as any, update as any)).not.toThrow();
      const result = reduceMasterLedger(current as any, update as any);
      expect(Object.keys(result)).toEqual(["dec_a", "dec_b"]);
    });
  });

  // =========================================================================
  // 5. reduceProjectTaxonomy: Null-Coalescing Replacement
  // =========================================================================
  describe("5. reduceProjectTaxonomy", () => {
    const sampleTaxonomyA: ProjectTaxonomyState = {
      projectId: "proj_123",
      addedTags: ["crypto_primitives"],
      removedTags: [],
      updatedAt: new Date(1700000000000).toISOString(),
    };

    const sampleTaxonomyB: ProjectTaxonomyState = {
      projectId: "proj_123",
      addedTags: ["crypto_primitives", "zero_knowledge_proofs"],
      removedTags: ["frontend_ui_ux_and_client_interaction"],
      updatedAt: new Date(1700000005000).toISOString(),
    };

    it("should return null when both current and update are null", () => {
      expect(reduceProjectTaxonomy(null, null)).toBeNull();
    });

    it("should set initial taxonomy when current is null and update is non-null", () => {
      const result = reduceProjectTaxonomy(null, sampleTaxonomyA);
      expect(result).toEqual(sampleTaxonomyA);
    });

    it("should replace current taxonomy when update is non-null", () => {
      const result = reduceProjectTaxonomy(sampleTaxonomyA, sampleTaxonomyB);
      expect(result).toEqual(sampleTaxonomyB);
    });

    it("should preserve current taxonomy when update is null (null-coalescing invariant)", () => {
      const result = reduceProjectTaxonomy(sampleTaxonomyA, null);
      expect(result).toBe(sampleTaxonomyA);
    });

    it("should preserve current taxonomy when update is undefined", () => {
      const result = reduceProjectTaxonomy(sampleTaxonomyA, undefined as any);
      expect(result).toBe(sampleTaxonomyA);
    });
  });

  // =========================================================================
  // 6. reduceInvalidationMap: SectionTarget Aggregation & Dedup
  // =========================================================================
  describe("6. reduceInvalidationMap", () => {
    it("should return empty record when both inputs are empty", () => {
      expect(reduceInvalidationMap({}, {})).toEqual({});
    });

    it("should merge disjoint decision IDs with their section targets intact", () => {
      const targetA: SectionTarget = {
        fileId: "fileA.md",
        headingSlug: "architecture",
      };
      const targetB: SectionTarget = {
        fileId: "fileB.md",
        headingSlug: "database",
      };

      const current = { dec_1: [targetA] };
      const update = { dec_2: [targetB] };

      const result = reduceInvalidationMap(current, update);

      expect(Object.keys(result)).toEqual(["dec_1", "dec_2"]);
      expect(result.dec_1).toEqual([targetA]);
      expect(result.dec_2).toEqual([targetB]);
    });

    it("should aggregate and deduplicate section targets within matching decisionId by composite key (fileId:headingSlug)", () => {
      const target1: SectionTarget = {
        fileId: "doc-1.md",
        headingSlug: "heading-alpha",
      };
      const targetDuplicate: SectionTarget = {
        fileId: "doc-1.md",
        headingSlug: "heading-alpha",
      };
      const target2: SectionTarget = {
        fileId: "doc-1.md",
        headingSlug: "heading-beta",
      };

      const current = { dec_001: [target1] };
      const update = { dec_001: [targetDuplicate, target2] };

      const result = reduceInvalidationMap(current, update);

      expect(result.dec_001).toHaveLength(2);
      expect(result.dec_001[0]).toEqual(target1);
      expect(result.dec_001[1]).toEqual(target2);
    });

    it("should deduplicate multiple matching section targets appearing inside update itself", () => {
      const target: SectionTarget = { fileId: "doc.md", headingSlug: "intro" };

      const current = {};
      const update = { dec_001: [target, { ...target }, { ...target }] };

      const result = reduceInvalidationMap(current, update);

      expect(result.dec_001).toHaveLength(1);
      expect(result.dec_001[0]).toEqual(target);
    });

    it("should treat sections with same fileId but different headingSlug as distinct targets", () => {
      const targetA: SectionTarget = { fileId: "shared.md", headingSlug: "section-1" };
      const targetB: SectionTarget = { fileId: "shared.md", headingSlug: "section-2" };

      const result = reduceInvalidationMap({ dec_1: [targetA] }, { dec_1: [targetB] });

      expect(result.dec_1).toHaveLength(2);
      expect(result.dec_1[0].headingSlug).toBe("section-1");
      expect(result.dec_1[1].headingSlug).toBe("section-2");
    });

    it("should treat sections with different fileId but same headingSlug as distinct targets", () => {
      const targetA: SectionTarget = { fileId: "fileA.md", headingSlug: "summary" };
      const targetB: SectionTarget = { fileId: "fileB.md", headingSlug: "summary" };

      const result = reduceInvalidationMap({ dec_1: [targetA] }, { dec_1: [targetB] });

      expect(result.dec_1).toHaveLength(2);
      expect(result.dec_1[0].fileId).toBe("fileA.md");
      expect(result.dec_1[1].fileId).toBe("fileB.md");
    });

    it("should not mutate frozen inputs", () => {
      const target = Object.freeze({ fileId: "f.md", headingSlug: "h" });
      const current = Object.freeze({ d1: Object.freeze([target]) });
      const update = Object.freeze({ d1: Object.freeze([target]) });

      expect(() => reduceInvalidationMap(current as any, update as any)).not.toThrow();
      const result = reduceInvalidationMap(current as any, update as any);
      expect(result.d1).toHaveLength(1);
    });

    it("preserves SectionInvalidationTarget proseRefSyncOnly flags during aggregation and deduplication", () => {
      const fullRewriteTarget: SectionInvalidationTarget = {
        fileId: "doc-arch.md",
        headingSlug: "storage",
      };
      const proseOnlyTarget: SectionInvalidationTarget = {
        fileId: "doc-arch.md",
        headingSlug: "downstream-summary",
        proseRefSyncOnly: true,
      };
      const duplicateWithDifferentFlag: SectionInvalidationTarget = {
        fileId: "doc-arch.md",
        headingSlug: "storage",
        proseRefSyncOnly: true,
      };

      const result = reduceInvalidationMap(
        { dec_parent: [fullRewriteTarget] },
        {
          dec_parent: [duplicateWithDifferentFlag, proseOnlyTarget],
          dec_cutoff: [proseOnlyTarget],
        },
      );

      expect(result.dec_parent).toEqual([fullRewriteTarget, proseOnlyTarget]);
      expect(result.dec_parent[0].proseRefSyncOnly).toBeUndefined();
      expect(result.dec_parent[1].proseRefSyncOnly).toBe(true);
      expect(result.dec_cutoff).toEqual([proseOnlyTarget]);
    });

    it.each<{
      label: string;
      incomingTarget: SectionInvalidationTarget;
      expectedFlag: false | undefined;
    }>([
      {
        label: "proseRefSyncOnly: undefined (omitted)",
        incomingTarget: { fileId: "doc-arch.md", headingSlug: "storage" },
        expectedFlag: undefined,
      },
      {
        label: "proseRefSyncOnly: false",
        incomingTarget: {
          fileId: "doc-arch.md",
          headingSlug: "storage",
          proseRefSyncOnly: false,
        },
        expectedFlag: false,
      },
    ])(
      "upgrades an existing proseRefSyncOnly: true target in place when incoming requests full synthesis ($label)",
      ({ incomingTarget, expectedFlag }) => {
        const proseOnlyInitial: SectionInvalidationTarget = Object.freeze({
          fileId: "doc-arch.md",
          headingSlug: "storage",
          proseRefSyncOnly: true,
        });
        const siblingTarget: SectionInvalidationTarget = Object.freeze({
          fileId: "doc-arch.md",
          headingSlug: "observability",
          proseRefSyncOnly: true,
        });
        const frozenIncoming: SectionInvalidationTarget = Object.freeze({
          ...incomingTarget,
        });

        const current = Object.freeze({
          dec_1: Object.freeze([proseOnlyInitial, siblingTarget]),
        }) as unknown as Record<string, SectionInvalidationTarget[]>;
        const update = Object.freeze({
          dec_1: Object.freeze([frozenIncoming]),
        }) as unknown as Record<string, SectionInvalidationTarget[]>;

        const result = reduceInvalidationMap(current, update);

        // Upgraded in place at index 0, preserving sibling order at index 1 and input immutability
        expect(result.dec_1).toEqual([frozenIncoming, siblingTarget]);
        expect(result.dec_1[0].proseRefSyncOnly).toBe(expectedFlag);
        expect(result.dec_1[1].proseRefSyncOnly).toBe(true);
        expect(proseOnlyInitial.proseRefSyncOnly).toBe(true);
      },
    );

    it.each<{
      label: string;
      existingTarget: SectionInvalidationTarget;
      expectedFlag: false | undefined;
    }>([
      {
        label: "proseRefSyncOnly: undefined (omitted)",
        existingTarget: { fileId: "doc-arch.md", headingSlug: "storage" },
        expectedFlag: undefined,
      },
      {
        label: "proseRefSyncOnly: false",
        existingTarget: {
          fileId: "doc-arch.md",
          headingSlug: "storage",
          proseRefSyncOnly: false,
        },
        expectedFlag: false,
      },
    ])(
      "never downgrades an existing full-synthesis target ($label) to proseRefSyncOnly: true",
      ({ existingTarget, expectedFlag }) => {
        const frozenExisting = Object.freeze({ ...existingTarget });
        const downgradeAttempt = Object.freeze({
          fileId: "doc-arch.md",
          headingSlug: "storage",
          proseRefSyncOnly: true,
        });

        const current = Object.freeze({
          dec_1: Object.freeze([frozenExisting]),
        }) as unknown as Record<string, SectionInvalidationTarget[]>;
        const update = Object.freeze({
          dec_1: Object.freeze([downgradeAttempt]),
        }) as unknown as Record<string, SectionInvalidationTarget[]>;

        const result = reduceInvalidationMap(current, update);

        expect(result.dec_1).toEqual([frozenExisting]);
        expect(result.dec_1[0].proseRefSyncOnly).toBe(expectedFlag);
      },
    );
  });

  // =========================================================================
  // 7. reduceBudgetTracking: Decimal String BigInt Arithmetic
  // =========================================================================
  describe("7. reduceBudgetTracking", () => {
    it("should compute exact sums with zero identity", () => {
      const current: BudgetTrackingState = { reservedMicro: "0", spentMicro: "0" };
      const update: BudgetTrackingState = { reservedMicro: "5000", spentMicro: "2500" };

      const result = reduceBudgetTracking(current, update);

      expect(result).toEqual({
        reservedMicro: "5000",
        spentMicro: "2500",
      });
    });

    it("should accumulate standard incremental usage across multiple steps", () => {
      let state: BudgetTrackingState = { reservedMicro: "10000", spentMicro: "0" };

      state = reduceBudgetTracking(state, { reservedMicro: "0", spentMicro: "3500" });
      state = reduceBudgetTracking(state, { reservedMicro: "5000", spentMicro: "2500" });

      expect(state).toEqual({
        reservedMicro: "15000",
        spentMicro: "6000",
      });
    });

    it("should preserve exact precision for values exceeding Number.MAX_SAFE_INTEGER without rounding", () => {
      // Number.MAX_SAFE_INTEGER is 9007199254740991 (16 digits)
      const current: BudgetTrackingState = {
        reservedMicro: "9007199254740991000",
        spentMicro: "9007199254740991000",
      };
      const update: BudgetTrackingState = {
        reservedMicro: "9007199254740991000",
        spentMicro: "1000000000000000000",
      };

      const result = reduceBudgetTracking(current, update);

      expect(result.reservedMicro).toBe("18014398509481982000");
      expect(result.spentMicro).toBe("10007199254740991000");
      expect(typeof result.reservedMicro).toBe("string");
      expect(typeof result.spentMicro).toBe("string");
    });

    it("should handle multi-gigabit extreme 30-digit large numbers with zero precision loss", () => {
      const valA = "999999999999999999999999999999";
      const valB = "1";

      const result = reduceBudgetTracking(
        { reservedMicro: valA, spentMicro: valA },
        { reservedMicro: valB, spentMicro: valB },
      );

      expect(result.reservedMicro).toBe("1000000000000000000000000000000");
      expect(result.spentMicro).toBe("1000000000000000000000000000000");
    });

    it("should be strictly commutative: reduce(a, b) === reduce(b, a)", () => {
      const a: BudgetTrackingState = { reservedMicro: "1234567890123456", spentMicro: "9876543210" };
      const b: BudgetTrackingState = { reservedMicro: "8765432109876544", spentMicro: "1234567890" };

      const resAB = reduceBudgetTracking(a, b);
      const resBA = reduceBudgetTracking(b, a);

      expect(resAB).toEqual(resBA);
    });

    it("should return serializable plain JSON strings with no BigInt primitives at the boundary", () => {
      const result = reduceBudgetTracking(
        { reservedMicro: "100", spentMicro: "200" },
        { reservedMicro: "50", spentMicro: "50" },
      );

      // JSON.stringify must succeed without throwing "Do not know how to serialize a BigInt"
      expect(() => JSON.stringify(result)).not.toThrow();
      const parsed = JSON.parse(JSON.stringify(result));
      expect(parsed).toEqual({ reservedMicro: "150", spentMicro: "250" });
    });

    it("should not mutate frozen input state", () => {
      const current = Object.freeze({ reservedMicro: "100", spentMicro: "200" });
      const update = Object.freeze({ reservedMicro: "300", spentMicro: "400" });

      expect(() => reduceBudgetTracking(current, update)).not.toThrow();
    });
  });

  // =========================================================================
  // 8. reduceSearchLoopCount: Monotonic Increment & MAX_SEARCH_LOOPS Clamping
  // =========================================================================
  describe("8. reduceSearchLoopCount & MAX_SEARCH_LOOPS", () => {
    it("should export MAX_SEARCH_LOOPS constant strictly equaling 3", () => {
      expect(MAX_SEARCH_LOOPS).toBe(3);
    });

    it.each([
      { current: 0, delta: 1, expected: 1 },
      { current: 1, delta: 1, expected: 2 },
      { current: 2, delta: 1, expected: 3 },
      { current: 3, delta: 1, expected: 3 }, // Clamped at ceiling
      { current: 3, delta: 2, expected: 3 }, // Clamped at ceiling
      { current: 0, delta: 5, expected: 3 }, // Overshoot clamped
      { current: 2, delta: 0, expected: 2 }, // Zero delta
      { current: 0, delta: 0, expected: 0 },
    ])(
      "should reduce current ($current) + delta ($delta) to $expected",
      ({ current, delta, expected }) => {
        expect(reduceSearchLoopCount(current, delta)).toBe(expected);
      },
    );

    it("should never exceed MAX_SEARCH_LOOPS even with extreme deltas", () => {
      expect(reduceSearchLoopCount(0, 999999)).toBe(MAX_SEARCH_LOOPS);
      expect(reduceSearchLoopCount(MAX_SEARCH_LOOPS, 100)).toBe(MAX_SEARCH_LOOPS);
    });
  });

  // =========================================================================
  // 9. Native 29-Channel AgentGraphState & applyStateDelta Lifecycle
  // =========================================================================
  describe("9. Native 29-Channel AgentGraphState & applyStateDelta Lifecycle", () => {
    const CANONICAL_CHANNELS = [
      "messages",
      "user_request",
      "classified_intent",
      "search_report",
      "local_inspection_state",
      "assumptions",
      "governing_constraints",
      "scored_decisions",
      "master_ledger",
      "ledger_edges",
      "project_taxonomy",
      "unresolved_ledger",
      "invalidation_map",
      "pending_file_actions",
      "question_queue",
      "clarification_answers",
      "budget_tracking",
      "search_loop_count",
      "cutoff_surviving_ids",
      "stale_regeneration_queue",
      "regenerated_decision_ids",
      "deferredStaleDecisionIds",
      "revalidation_wave_depth",
      "searchLoopOrigin",
      "bypassRelationalLinkingForStaleChild",
      "prose_ref_sync_targets",
      "nogoods",
      "pending_nogood_mutations",
      "pendingHashRefreshes",
    ] as const;

    it("initializes all 29 canonical state channels with deterministic defaults", () => {
      const state = createInitialAgentGraphState();
      const channelKeys = Object.keys(state);

      expect(channelKeys).toHaveLength(29);
      expect(channelKeys.sort()).toEqual([...CANONICAL_CHANNELS].sort());

      expect(state.messages).toEqual([]);
      expect(state.user_request).toEqual({
        prompt: "",
        workspaceId: "",
        turnId: "",
        targetFileIds: [],
        permissionMode: "safe",
        selectedSystem2ModelId: "google/gemini-3.8-flash",
      });
      expect(state.classified_intent).toBeNull();
      expect(state.search_report).toEqual({
        evidenceItems: [],
        inspectedPaths: [],
        summary: "",
      });
      expect(state.local_inspection_state).toEqual([]);
      expect(state.assumptions).toEqual([]);
      expect(state.governing_constraints).toEqual([]);
      expect(state.scored_decisions).toEqual([]);
      expect(state.master_ledger).toEqual({});
      expect(state.ledger_edges).toEqual([]);
      expect(state.project_taxonomy).toBeNull();
      expect(state.unresolved_ledger).toEqual([]);
      expect(state.invalidation_map).toEqual({});
      expect(state.pending_file_actions).toEqual([]);
      expect(state.question_queue).toBeNull();
      expect(state.clarification_answers).toBeNull();
      expect(state.budget_tracking).toEqual({
        reservedMicro: "0",
        spentMicro: "0",
      });
      expect(state.search_loop_count).toBe(0);
      expect(state.cutoff_surviving_ids).toEqual([]);
      expect(state.stale_regeneration_queue).toEqual([]);
      expect(state.regenerated_decision_ids).toEqual([]);
      expect(state.deferredStaleDecisionIds).toEqual([]);
      expect(state.revalidation_wave_depth).toBe(0);
      expect(state.searchLoopOrigin).toBeNull();
      expect(state.bypassRelationalLinkingForStaleChild).toBe(false);
      expect(state.prose_ref_sync_targets).toEqual([]);
      expect(state.nogoods).toEqual([]);
      expect(state.pending_nogood_mutations).toEqual([]);
      expect(state.pendingHashRefreshes).toEqual([]);
    });

    it("produces fresh isolated references across separate createInitialAgentGraphState calls", () => {
      const stateA = createInitialAgentGraphState();
      const stateB = createInitialAgentGraphState();

      expect(stateA.messages).not.toBe(stateB.messages);
      expect(stateA.master_ledger).not.toBe(stateB.master_ledger);
      expect(stateA.budget_tracking).not.toBe(stateB.budget_tracking);
      expect(stateA.invalidation_map).not.toBe(stateB.invalidation_map);
      expect(stateA.cutoff_surviving_ids).not.toBe(stateB.cutoff_surviving_ids);
      expect(stateA.stale_regeneration_queue).not.toBe(stateB.stale_regeneration_queue);
      expect(stateA.nogoods).not.toBe(stateB.nogoods);
      expect(stateA.pending_nogood_mutations).not.toBe(stateB.pending_nogood_mutations);
      expect(stateA.pendingHashRefreshes).not.toBe(stateB.pendingHashRefreshes);
      expect(stateA.prose_ref_sync_targets).not.toBe(stateB.prose_ref_sync_targets);
    });

    it("accumulates partial multi-step node deltas deterministically via applyStateDelta", () => {
      const initial = createInitialAgentGraphState();

      const afterStep1 = applyStateDelta(initial, {
        classified_intent: "ARCHITECTURAL_MODIFICATION",
        user_request: {
          prompt: "Design cryptographic sync protocol",
          workspaceId: "ws_crypto",
          projectId: "proj_crypto",
          turnId: "turn_1",
          targetFileIds: ["crypto.md"],
          permissionMode: "safe",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
        local_inspection_state: ["crypto.md#spec"],
        budget_tracking: { reservedMicro: "1000", spentMicro: "0" },
        search_loop_count: 1,
      });

      const finalState = applyStateDelta(afterStep1, {
        search_report: {
          evidenceItems: [
            {
              fileId: "crypto.md",
              headingSlug: "spec",
              breadcrumb: ["Root", "Crypto"],
              textExcerpt: "AES-256-GCM authenticated encryption",
            },
          ],
          inspectedPaths: ["crypto.md#spec"],
          summary: "Extracted crypto spec",
        },
        local_inspection_state: ["crypto.md#spec", "vault.md#keys"],
        budget_tracking: { reservedMicro: "2000", spentMicro: "800" },
        search_loop_count: 1,
      });

      expect(finalState.classified_intent).toBe("ARCHITECTURAL_MODIFICATION");
      expect(finalState.user_request.projectId).toBe("proj_crypto");
      expect(finalState.user_request.workspaceId).toBe("ws_crypto");
      expect(finalState.search_report.evidenceItems).toHaveLength(1);
      expect(finalState.search_report.evidenceItems[0].headingSlug).toBe("spec");
      expect(finalState.search_report.summary).toBe("Extracted crypto spec");
      expect(finalState.local_inspection_state).toEqual([
        "crypto.md#spec",
        "vault.md#keys",
      ]);
      expect(finalState.budget_tracking).toEqual({
        reservedMicro: "3000",
        spentMicro: "800",
      });
      expect(finalState.search_loop_count).toBe(2);
    });

    it("upserts conversation messages by id in insertion order via reduceMessages and applyStateDelta", () => {
      const msg1: AgentConversationMessage = {
        id: "msg-1",
        role: "user",
        content: "Initial query",
        createdAt: "2026-11-20T00:00:00.000Z",
      };
      const msg2: AgentConversationMessage = {
        id: "msg-2",
        role: "assistant",
        content: "AI response 1",
        createdAt: "2026-11-20T00:00:01.000Z",
      };
      const msg2Updated: AgentConversationMessage = {
        id: "msg-2",
        role: "assistant",
        content: "AI response 1 (edited)",
        createdAt: "2026-11-20T00:00:02.000Z",
      };
      const msg3: AgentConversationMessage = {
        id: "msg-3",
        role: "user",
        content: "Follow-up query",
        createdAt: "2026-11-20T00:00:03.000Z",
      };

      const directMerged = reduceMessages(
        Object.freeze([msg1, msg2]),
        Object.freeze([msg2Updated, msg3]),
      );
      expect(directMerged).toHaveLength(3);
      expect(directMerged[1].content).toBe("AI response 1 (edited)");

      const step1 = applyStateDelta(createInitialAgentGraphState(), {
        messages: [msg1, msg2],
      });
      const step2 = applyStateDelta(step1, {
        messages: [msg2Updated, msg3],
      });

      expect(step2.messages.map((m) => [m.id, m.content])).toEqual([
        ["msg-1", "Initial query"],
        ["msg-2", "AI response 1 (edited)"],
        ["msg-3", "Follow-up query"],
      ]);
    });

    it("supports last-write replacement channels and explicit clearInvalidationMap / replaceMasterLedger flags", () => {
      const req1: UserRequest = {
        prompt: "first",
        workspaceId: "ws-1",
        projectId: "p1",
        turnId: "t1",
        targetFileIds: ["f1"],
        permissionMode: "safe",
        selectedSystem2ModelId: "google/gemini-3.8-flash",
      };
      const req2: UserRequest = {
        prompt: "second",
        workspaceId: "ws-2",
        projectId: "p2",
        turnId: "t2",
        targetFileIds: ["f2"],
        permissionMode: "full_auto",
        selectedSystem2ModelId: "google/gemini-4-argon",
      };

      const unres1: UnresolvedDecision[] = [
        {
          decisionId: "d1",
          topicSlug: "topic1",
          questionPrompt: "q1",
          conceptTags: ["tag1"],
          reason: "low confidence",
        },
      ];

      const questions: ClarifyingQuestionBatch = {
        questions: [
          {
            questionId: "q_01",
            topicSlug: "topic_arch",
            questionPrompt: "Should we use sync mode?",
            options: [
              { optionKey: "opt_a", neutralSummary: "Mode A", rationaleAndPremises: "Fast" },
              { optionKey: "opt_b", neutralSummary: "Mode B", rationaleAndPremises: "Safe" },
            ],
          },
        ],
      };

      const afterA = applyStateDelta(createInitialAgentGraphState(), {
        user_request: req1,
        unresolved_ledger: unres1,
        question_queue: questions,
        master_ledger: {
          dec_a: createTestDecisionNode("dec_a"),
          dec_b: createTestDecisionNode("dec_b"),
        },
        invalidation_map: {
          dec_a: [{ fileId: "f1.md", headingSlug: "intro" }],
        },
      });

      const afterB = applyStateDelta(afterA, {
        user_request: req2,
        unresolved_ledger: [],
        question_queue: null,
        clarification_answers: { q_01: "opt_b" },
        clearInvalidationMap: true,
        replaceMasterLedger: true,
        master_ledger: { dec_a: createTestDecisionNode("dec_a") },
      });

      expect(afterB.user_request).toEqual(req2);
      expect(afterB.unresolved_ledger).toEqual([]);
      expect(afterB.question_queue).toBeNull();
      expect(afterB.clarification_answers).toEqual({ q_01: "opt_b" });
      expect(afterB.invalidation_map).toEqual({});
      expect(Object.keys(afterB.master_ledger)).toEqual(["dec_a"]);
    });
  });

  // =========================================================================
  // 10. Comprehensive Edge Cases & Stress Battery
  // =========================================================================
  describe("10. Stress & High-Volume Reducer Execution", () => {
    it("should handle large batches of 500 search evidence items with duplicate keys deterministically", () => {
      const currentItems: SearchReportEvidence[] = [];
      const updateItems: SearchReportEvidence[] = [];

      for (let i = 0; i < 500; i++) {
        currentItems.push({
          fileId: `file_${i % 50}.md`,
          headingSlug: `heading_${i % 20}`,
          breadcrumb: ["B", `H_${i % 20}`],
          textExcerpt: `Initial excerpt ${i}`,
        });

        updateItems.push({
          fileId: `file_${(i + 25) % 50}.md`,
          headingSlug: `heading_${i % 20}`,
          breadcrumb: ["B", `H_${i % 20}`],
          textExcerpt: `Refined excerpt ${i}`,
        });
      }

      const currentReport: SearchReport = {
        evidenceItems: currentItems,
        inspectedPaths: currentItems.map((c) => `${c.fileId}#${c.headingSlug}`),
        summary: "Current big batch",
      };

      const updateReport: SearchReport = {
        evidenceItems: updateItems,
        inspectedPaths: updateItems.map((u) => `${u.fileId}#${u.headingSlug}`),
        summary: "Update big batch",
      };

      const result = reduceSearchReport(currentReport, updateReport);

      // Max unique combinations: 50 files * 20 headings = 1000 max unique keys
      const uniqueKeys = new Set(
        result.evidenceItems.map((e) => `${e.fileId}:${e.headingSlug}`),
      );
      expect(result.evidenceItems.length).toBe(uniqueKeys.size);
      expect(result.inspectedPaths.length).toBe(
        new Set(result.inspectedPaths).size,
      );
    });

    it("should aggregate 100 invalidation section targets across 20 decisions without duplicate leaks", () => {
      const currentMap: Record<string, SectionTarget[]> = {};
      const updateMap: Record<string, SectionTarget[]> = {};

      for (let d = 0; d < 20; d++) {
        const decId = `dec_${d}`;
        currentMap[decId] = [
          { fileId: "doc.md", headingSlug: `sec_${d % 5}` },
          { fileId: "doc.md", headingSlug: `sec_${(d + 1) % 5}` },
        ];
        updateMap[decId] = [
          { fileId: "doc.md", headingSlug: `sec_${d % 5}` }, // Overlap
          { fileId: "doc.md", headingSlug: `sec_${(d + 2) % 5}` },
        ];
      }

      const result = reduceInvalidationMap(currentMap, updateMap);

      for (let d = 0; d < 20; d++) {
        const decId = `dec_${d}`;
        const sections = result[decId];
        const keys = sections.map((s) => `${s.fileId}:${s.headingSlug}`);
        expect(new Set(keys).size).toBe(sections.length);
      }
    });
  });

  // =========================================================================
  // 11. Wave 3.1 Pure Reducers, Cycle Boundaries & Schema Parity (SRS-01 §2.4)
  // =========================================================================
  describe("11. Wave 3.1 Pure Reducers, Cycle Boundaries & Schema Parity", () => {
    describe("ClarifyingQuestionBatch = QuestionQueue schema parity (SRS-06 §3.6)", () => {
      it("accepts full SRS-06 guarded pruning & override metadata identically across ClarifyingQuestionBatch and QuestionQueueSchema", () => {
        const batch: ClarifyingQuestionBatch = {
          questions: [
            {
              questionId: "q_override_1",
              topicSlug: "database_engine",
              questionPrompt: "Confirm database migration strategy?",
              options: [
                {
                  optionKey: "opt_pg",
                  neutralSummary: "Retain PostgreSQL",
                  rationaleAndPremises: "Preserves ACID transactions and Drizzle schema",
                },
                {
                  optionKey: "opt_sqlite",
                  neutralSummary: "Switch to SQLite",
                  rationaleAndPremises: "Reduces local runtime footprint",
                },
                {
                  optionKey: "opt_duckdb",
                  neutralSummary: "Adopt DuckDB",
                  rationaleAndPremises: "Columnar OLAP queries",
                },
              ],
              contextExplanation: "Conflicts with prior load-bearing persistence decision.",
              primaryOptionKeys: ["opt_pg", "opt_sqlite"],
              collapsedOptionKeys: ["opt_duckdb"],
              candidateBadgeOptionKeys: ["opt_pg"],
              conflictingAssumptionIds: ["asm_storage_01", "asm_sync_02"],
              isOverridePrompt: true,
            },
          ],
        };

        // Bidirectional assignability parity between ClarifyingQuestionBatch and QuestionQueue
        const asQuestionQueue: QuestionQueue = batch;
        const parsed: ClarifyingQuestionBatch = QuestionQueueSchema.parse(asQuestionQueue);
        expect(parsed).toEqual(batch);

        // Mutable push compatibility relied on by use-ai-stream.ts normalizeQuestionsList
        const mutableQuestions: ClarifyingQuestionBatch["questions"] = [];
        mutableQuestions.push(...parsed.questions);
        expect(mutableQuestions).toHaveLength(1);
      });

      it.each([
        {
          label: "candidateBadgeOptionKeys exceeding max(1)",
          patch: { candidateBadgeOptionKeys: ["opt_pg", "opt_sqlite"] },
        },
        {
          label: "collapsedOptionKeys exceeding max(2)",
          patch: { collapsedOptionKeys: ["a", "b", "c"] },
        },
        {
          label: "primaryOptionKeys below min(2)",
          patch: { primaryOptionKeys: ["opt_pg"] },
        },
      ])("rejects schema violation on $label", ({ patch }) => {
        const invalid = {
          questions: [
            {
              questionId: "q_invalid",
              topicSlug: "topic_x",
              questionPrompt: "Pick one?",
              options: [
                { optionKey: "opt_pg", neutralSummary: "PG", rationaleAndPremises: "R1" },
                { optionKey: "opt_sqlite", neutralSummary: "SQ", rationaleAndPremises: "R2" },
              ],
              ...patch,
            },
          ],
        };
        expect(QuestionQueueSchema.safeParse(invalid).success).toBe(false);
      });
    });

    describe("reduceScoredDecisions", () => {
      it("upserts candidates by decisionId preserving insertion order and V2 conformal fields", () => {
        const d1Initial: ScoredDecisionCandidate = {
          decisionId: "dec_1",
          topicSlug: "auth_mode",
          status: "UNRESOLVED",
          predictionSetOut: ["opt_a", "opt_b"],
          conformalRiskTier: "STRICT_05",
        };
        const d2: ScoredDecisionCandidate = {
          decisionId: "dec_2",
          topicSlug: "cache_layer",
          status: "APPROVED_DIRECT",
          selectedOptionKey: "opt_redis",
          evaluatedByModelId: "google/gemini-3.8-flash",
        };
        const d1Settled: ScoredDecisionCandidate = {
          decisionId: "dec_1",
          topicSlug: "auth_mode",
          status: "APPROVED_CONSERVATIVE",
          selectedOptionKey: "opt_a",
          reopenedFromDecisionId: "dec_0_legacy",
          predictionSetIn: ["opt_a"],
          evaluatedByModelId: "google/gemini-4-argon",
          conformalRiskTier: "MODERATE_10",
        };
        const d3: ScoredDecisionCandidate = {
          decisionId: "dec_3",
          topicSlug: "logging",
          status: "APPROVED_DIRECT",
          selectedOptionKey: "opt_json",
        };

        const current = Object.freeze([Object.freeze(d1Initial), Object.freeze(d2)]);
        const update = Object.freeze([Object.freeze(d1Settled), Object.freeze(d3)]);

        const merged = reduceScoredDecisions(current, update);
        expect(merged.map((c) => c.decisionId)).toEqual(["dec_1", "dec_2", "dec_3"]);
        expect(merged[0]).toEqual(d1Settled);
        expect(merged[1]).toEqual(d2);
        expect(merged[2]).toEqual(d3);
      });

      it("preserves current candidates on empty update and resolves intra-batch update duplicates in place", () => {
        const d1: ScoredDecisionCandidate = { decisionId: "dec_1", status: "APPROVED_DIRECT" };
        const d2v1: ScoredDecisionCandidate = { decisionId: "dec_2", status: "UNRESOLVED" };
        const d2v2: ScoredDecisionCandidate = { decisionId: "dec_2", status: "APPROVED_DIRECT" };

        expect(reduceScoredDecisions([d1], [])).toEqual([d1]);
        expect(reduceScoredDecisions([], [d2v1, d1, d2v2])).toEqual([d2v2, d1]);
      });
    });

    describe("reducePendingNogoodMutations", () => {
      it("upserts nogoods by nogoodId in insertion order and clears on explicit empty update []", () => {
        const ng1 = createTestNogood("ng_001", { status: "ACTIVE" });
        const ng2 = createTestNogood("ng_002", { status: "ACTIVE" });
        const ng1Lifted = createTestNogood("ng_001", {
          status: "RESOLVED_BY_BRIDGE",
          resolvedByDecisionId: "dec_bridge_1",
          updatedAt: "2026-11-30T13:00:00.000Z",
        });
        const ng3 = createTestNogood("ng_003", { status: "OVERRIDDEN_BY_HITL" });

        const current = Object.freeze([Object.freeze(ng1), Object.freeze(ng2)]);
        const update = Object.freeze([Object.freeze(ng1Lifted), Object.freeze(ng3)]);

        const merged = reducePendingNogoodMutations(current, update);
        expect(merged.map((n) => n.nogoodId)).toEqual(["ng_001", "ng_002", "ng_003"]);
        expect(merged[0].status).toBe("RESOLVED_BY_BRIDGE");
        expect(merged[0].resolvedByDecisionId).toBe("dec_bridge_1");

        // Explicit-clear cycle boundary (Node 1 turn start / Node 7 post-commit)
        expect(reducePendingNogoodMutations(merged, [])).toEqual([]);
      });
    });

    describe("reducePendingHashRefreshes", () => {
      it("upserts by composite key (decisionId:fileId:headingSlug), preserves distinct triples, and clears on []", () => {
        const r1: PendingHashRefresh = {
          decisionId: "dec_1",
          fileId: "doc.md",
          headingSlug: "intro",
          previousOwnBodyHash: "11111111111111111111111111111111",
          updatedOwnBodyHash: "22222222222222222222222222222222",
        };
        const r1Newer: PendingHashRefresh = {
          ...r1,
          updatedOwnBodyHash: "33333333333333333333333333333333",
        };
        const rSameFileDiffDecision: PendingHashRefresh = {
          ...r1,
          decisionId: "dec_2",
        };
        const rSameDecisionDiffHeading: PendingHashRefresh = {
          ...r1,
          headingSlug: "security",
        };

        const current = Object.freeze([Object.freeze(r1)]);
        const update = Object.freeze([
          Object.freeze(r1Newer),
          Object.freeze(rSameFileDiffDecision),
          Object.freeze(rSameDecisionDiffHeading),
        ]);

        const merged = reducePendingHashRefreshes(current, update);
        expect(merged).toEqual([
          r1Newer,
          rSameFileDiffDecision,
          rSameDecisionDiffHeading,
        ]);

        // Explicit-clear cycle boundary at Node 7 commit
        expect(reducePendingHashRefreshes(merged, [])).toEqual([]);
      });
    });

    describe("reduceNogoods", () => {
      it("replaces active cycle-scoped nogoods with an isolated shallow copy without mutating frozen inputs", () => {
        const ngOld = Object.freeze(createTestNogood("ng_old"));
        const ngNew = Object.freeze(createTestNogood("ng_new"));
        const current = Object.freeze([ngOld]);
        const update = Object.freeze([ngNew]);

        const replaced = reduceNogoods(current, update);
        expect(replaced).toEqual([ngNew]);
        expect(replaced).not.toBe(update);

        // Clearing via empty array replaces cleanly
        expect(reduceNogoods(replaced, [])).toEqual([]);
      });
    });

    describe("Explicit-clear deduplicated string-ID channel reducers", () => {
      it.each([
        {
          name: "reduceDeferredStaleDecisionIds",
          reducer: reduceDeferredStaleDecisionIds,
        },
        {
          name: "reduceCutoffSurvivingIds",
          reducer: reduceCutoffSurvivingIds,
        },
        {
          name: "reduceStaleRegenerationQueue",
          reducer: reduceStaleRegenerationQueue,
        },
        {
          name: "reduceRegeneratedDecisionIds",
          reducer: reduceRegeneratedDecisionIds,
        },
      ])(
        "$name merges unique IDs in encounter order, respects Object.freeze, and clears on []",
        ({ reducer }) => {
          const current = Object.freeze(["dec_1", "dec_2", "dec_1"]);
          const update = Object.freeze(["dec_2", "dec_3", "dec_3", "dec_4"]);

          const merged = reducer(current, update);
          expect(merged).toEqual(["dec_1", "dec_2", "dec_3", "dec_4"]);
          expect(current).toEqual(["dec_1", "dec_2", "dec_1"]);

          // Explicit-clear signal resets cycle channel to []
          expect(reducer(merged, [])).toEqual([]);
          expect(reducer([], ["dec_fresh"])).toEqual(["dec_fresh"]);
        },
      );
    });

    describe("reduceProseRefSyncTargets", () => {
      it("upserts SectionInvalidationTarget by (fileId:headingSlug) in insertion order and clears on []", () => {
        const t1: SectionInvalidationTarget = {
          fileId: "guide.md",
          headingSlug: "overview",
          proseRefSyncOnly: false,
        };
        const t2: SectionInvalidationTarget = {
          fileId: "guide.md",
          headingSlug: "api",
          proseRefSyncOnly: true,
        };
        const t1Updated: SectionInvalidationTarget = {
          fileId: "guide.md",
          headingSlug: "overview",
          proseRefSyncOnly: true,
        };

        const current = Object.freeze([Object.freeze(t1), Object.freeze(t2)]);
        const update = Object.freeze([Object.freeze(t1Updated)]);

        const merged = reduceProseRefSyncTargets(current, update);
        expect(merged).toEqual([t1Updated, t2]);

        // Explicit-clear cycle boundary
        expect(reduceProseRefSyncTargets(merged, [])).toEqual([]);
      });
    });

    describe("reduceRevalidationWaveDepth & MAX_REVALIDATION_WAVES", () => {
      it("exports MAX_REVALIDATION_WAVES strictly equaling 4", () => {
        expect(MAX_REVALIDATION_WAVES).toBe(4);
      });

      it.each([
        { current: 0, update: -5, expected: 0 },
        { current: 2, update: -1, expected: 0 },
        { current: 4, update: 0, expected: 0 },
        { current: 0, update: 1, expected: 1 },
        { current: 1, update: 3, expected: 3 },
        { current: 3, update: 4, expected: 4 },
        { current: 2, update: 5, expected: 4 },
        { current: 0, update: 99, expected: 4 },
      ])(
        "clamps update=$update (from current=$current) to [$expected] within [0, 4]",
        ({ current, update, expected }) => {
          expect(reduceRevalidationWaveDepth(current, update)).toBe(expected);
        },
      );
    });

    describe("reduceSearchLoopOrigin & reduceBypassRelationalLinkingForStaleChild", () => {
      it.each<{
        current: SearchLoopOrigin;
        update: SearchLoopOrigin;
      }>([
        { current: null, update: "G04_EVIDENCE_GAP" },
        { current: "G04_EVIDENCE_GAP", update: "G05_VACUUM" },
        { current: "G05_VACUUM", update: null },
        { current: null, update: null },
      ])(
        "reduceSearchLoopOrigin replaces $current with $update",
        ({ current, update }) => {
          expect(reduceSearchLoopOrigin(current, update)).toBe(update);
        },
      );

      it.each([
        { current: false, update: true },
        { current: true, update: false },
        { current: true, update: true },
        { current: false, update: false },
      ])(
        "reduceBypassRelationalLinkingForStaleChild replaces $current with $update",
        ({ current, update }) => {
          expect(reduceBypassRelationalLinkingForStaleChild(current, update)).toBe(
            update,
          );
        },
      );
    });
  });
});
