/**
 * Test Suite: Epistemic Framing Decoupling — NeutralOptionSchema, Dual-Space Triage & Post-Adjudication Rationales
 *
 * Verifies ADR-013, SRS-01 §4.3 & SRS-06 §3.5 contracts across:
 * - `src/core/agent/schemas/decision-schemas.ts` (`NeutralOptionSchema`, `AssumptionIntentTypeEnum`, optional `rationaleAndPremises`)
 * - `src/lib/jev/conformal-classifier.ts` (`triageIndependentNoul` with neutral options, zero pre-scoring `rationaleAndPremises`)
 * - `src/lib/jev/client.ts` (`SystemOneProvider.evaluateDecisionsPass1` with `workspaceEvidence`, `governingPriorDecisions`,
 *   `activeNogoodPrinciples`, HTTP payload transmission, and `synthesizePostAdjudicationRationales`)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ZodError } from "zod";
import {
  NeutralOptionSchema,
  AssumptionItemSchema,
  CanonicalDecisionBatchSchema,
  type NeutralDecisionOptionInput,
} from "@/core/agent/schemas/decision-schemas";
import { triageIndependentNoul } from "@/lib/jev/conformal-classifier";
import {
  createSystemOneProvider,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  synthesizePostAdjudicationRationales,
  type GroundedDecisionEvaluationRequestItem,
  type PostAdjudicationRationaleInput,
} from "@/lib/jev/client";
import { calibrationStore } from "@/lib/jev/calibration-store";

function createNeutralOptions(): NeutralDecisionOptionInput[] {
  return [
    {
      optionKey: "postgres_neon",
      neutralSummary: "Serverless PostgreSQL hosted on Neon with branch isolation",
      technicalConstraints: ["Requires SQL schema migrations", "ACID transactions"],
    },
    {
      optionKey: "sqlite_local",
      neutralSummary: "Single-file embedded SQLite database stored on disk",
      technicalConstraints: ["Single-writer concurrency limit"],
    },
    {
      optionKey: "upstash_kv",
      neutralSummary: "HTTP key-value store backed by Redis protocol",
      technicalConstraints: ["No relational joins", "Eventual multi-region consistency"],
    },
  ];
}

function createGroundedItem(
  overrides: Partial<GroundedDecisionEvaluationRequestItem> = {},
): GroundedDecisionEvaluationRequestItem {
  return {
    decisionId: "dec_storage_01",
    topicSlug: "primary_storage_engine",
    questionPrompt: "Select primary persistence store for workspace checkpoints",
    conceptTags: ["data_modeling", "system_architecture"],
    options: createNeutralOptions(),
    workspaceEvidence: [
      {
        fileId: "doc-arch",
        headingSlug: "storage-layer",
        excerpt: "System requires atomic multi-row transactions and JSONB indexing.",
        evidenceKind: "section_body",
      },
      {
        fileId: "doc-arch",
        headingSlug: "storage-layer",
        excerpt: "Duplicate section pointer should be deduplicated in citations.",
        evidenceKind: "section_body",
      },
    ],
    governingPriorDecisions: [
      {
        decisionId: "dec_zk_01",
        topicSlug: "zk_encryption",
        selectedOptionKey: "aes_256_gcm",
        selectionRationale: "Client-side AES-256-GCM encryption",
        isLoadBearing: true,
        changeWeightTotal: 85,
      },
    ],
    dependsOnDecisionIds: ["dec_zk_01"],
    affectedSections: [{ fileId: "doc-arch", headingSlug: "storage-layer" }],
    ...overrides,
  };
}

function toRationaleInput(
  item: GroundedDecisionEvaluationRequestItem,
  noul: ReturnType<typeof triageIndependentNoul>,
): PostAdjudicationRationaleInput {
  return {
    status: noul.status,
    selectedOptionKey: noul.selectedOptionKey,
    selectionRationale:
      noul.status === "UNRESOLVED"
        ? `Decision unresolved (${noul.reason ?? "CONFORMAL_THRESHOLD_UNMET"}).`
        : "",
    evaluatedAlternatives: item.options.map((opt) => ({
      optionKey: opt.optionKey,
      neutralSummary: opt.neutralSummary,
      rationaleAndPremises: "",
      ...("technicalConstraints" in opt && opt.technicalConstraints
        ? { technicalConstraints: [...opt.technicalConstraints] }
        : {}),
      normalizedProbability: noul.clampedProbabilities[opt.optionKey] ?? 0,
    })),
    dominanceMargin: noul.dominanceMargin,
    evidenceGrounding: noul.effectiveGrounding,
    ...(noul.reason ? { reason: noul.reason } : {}),
  };
}

describe("1. NeutralOptionSchema & AssumptionIntentTypeEnum (decision-schemas.ts)", () => {
  it("validates neutral options with zero rationaleAndPremises and accepts them in CanonicalDecisionBatchSchema", () => {
    const neutralOpts = createNeutralOptions();
    for (const opt of neutralOpts) {
      const parsed = NeutralOptionSchema.parse(opt);
      expect(parsed).toEqual(opt);
      expect("rationaleAndPremises" in parsed).toBe(false);
    }

    const batch = CanonicalDecisionBatchSchema.parse({
      items: [
        {
          decisionId: "dec_neutral_1",
          topicSlug: "storage_engine",
          questionPrompt: "Choose storage engine",
          conceptTags: ["data_modeling"],
          options: neutralOpts,
        },
      ],
    });
    expect(batch.items[0].options[0].rationaleAndPremises).toBeUndefined();
    expect(batch.items[0].options[0].technicalConstraints).toEqual([
      "Requires SQL schema migrations",
      "ACID transactions",
    ]);
  });

  it.each([
    {
      name: "uppercase optionKey",
      candidate: {
        optionKey: "Postgres_Neon",
        neutralSummary: "Valid summary length",
        technicalConstraints: ["One constraint"],
      },
    },
    {
      name: "neutralSummary shorter than 5 chars",
      candidate: {
        optionKey: "opt_a",
        neutralSummary: "tiny",
        technicalConstraints: ["One constraint"],
      },
    },
    {
      name: "neutralSummary exceeding 220 chars",
      candidate: {
        optionKey: "opt_a",
        neutralSummary: "x".repeat(221),
        technicalConstraints: ["One constraint"],
      },
    },
    {
      name: "empty technicalConstraints array (min 1)",
      candidate: {
        optionKey: "opt_a",
        neutralSummary: "Valid neutral summary",
        technicalConstraints: [],
      },
    },
    {
      name: "more than 4 technicalConstraints (max 4)",
      candidate: {
        optionKey: "opt_a",
        neutralSummary: "Valid neutral summary",
        technicalConstraints: ["c1", "c2", "c3", "c4", "c5"],
      },
    },
  ])("rejects invalid NeutralOptionSchema candidate with $name", ({ candidate }) => {
    expect(() => NeutralOptionSchema.parse(candidate)).toThrow(ZodError);
  });

  it("defaults AssumptionItemSchema.intentType to INFERRED_COLLATERAL_ASSUMPTION and accepts DIRECT_USER_INSTRUCTION", () => {
    const defaulted = AssumptionItemSchema.parse({
      assumptionId: "asm-1",
      statement: "Adopt serverless Postgres",
      conceptTags: ["data_modeling"],
    });
    expect(defaulted.intentType).toBe("INFERRED_COLLATERAL_ASSUMPTION");

    const explicit = AssumptionItemSchema.parse({
      assumptionId: "asm-2",
      statement: "User explicitly requested switching to SQLite",
      intentType: "DIRECT_USER_INSTRUCTION",
      conceptTags: ["data_modeling"],
    });
    expect(explicit.intentType).toBe("DIRECT_USER_INSTRUCTION");
  });
});

describe("2. Dual-Space Conformal Triage with Neutral Options (conformal-classifier.ts)", () => {
  it("triages neutral options without pre-scoring rationaleAndPremises and assigns SYSTEM1_PRIMARY_DIRECT", () => {
    const quantiles = calibrationStore.getOfflineQuantiles(
      DEFAULT_ARABIC_PRIMARY_MODEL,
      "en",
    );
    const result = triageIndependentNoul({
      decisionId: "dec_neutral_noul",
      options: createNeutralOptions(),
      optionViabilityNoul: {
        postgres_neon: 0.94,
        sqlite_local: 0.08,
        upstash_kv: 0.03,
      },
      comparativeChoice: {
        postgres_neon: 0.92,
        sqlite_local: 0.06,
        upstash_kv: 0.02,
      },
      pAbstain: 0.02,
      requiresUserPreference: 0.04,
      hasConflictingWorkspaceEvidence: 0.02,
      couplingLevel: 1.7,
      couplingConfidence: 0.92,
      rollbackCost: 1.6,
      rollbackConfidence: 0.9,
      normalizedEvidenceGrounding: 0.92,
      bodyEvidenceCount: 1,
      wContextBaseTotal: 0,
      isReopenedDecision: false,
      alreadyRegeneratedInTurn: false,
      canTriggerSearchLoop: false,
      permissionMode: "safe",
      activeNogoods: [],
      provisionalLedger: {},
      quantilesByTier: quantiles.tiers,
      deltaEff: 0,
    });

    expect(result.status).toBe("APPROVED_DIRECT");
    expect(result.provenance).toBe("SYSTEM1_PRIMARY_DIRECT");
    expect(result.selectedOptionKey).toBe("postgres_neon");
    expect(result.impactTier).toBe("CORE_ARCHITECTURAL");
  });
});

describe("3. Post-Adjudication Rationale Synthesis & Grounded SystemOneProvider Pass 1 (jev/client.ts)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.JEV_API_KEY;
    delete process.env.JEV_API_URL;
    calibrationStore.resetWindow();
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("synthesizePostAdjudicationRationales cites winning option, technicalConstraints, deduplicated workspaceEvidence, prior decisions, and conformal metrics", () => {
    const item = createGroundedItem();
    const quantiles = calibrationStore.getOfflineQuantiles(
      DEFAULT_ARABIC_PRIMARY_MODEL,
      "en",
    );
    const noul = triageIndependentNoul({
      decisionId: item.decisionId,
      options: item.options as NeutralDecisionOptionInput[],
      optionViabilityNoul: {
        postgres_neon: 0.94,
        sqlite_local: 0.07,
        upstash_kv: 0.03,
      },
      comparativeChoice: {
        postgres_neon: 0.92,
        sqlite_local: 0.05,
        upstash_kv: 0.03,
      },
      pAbstain: 0.01,
      requiresUserPreference: 0.05,
      hasConflictingWorkspaceEvidence: 0.02,
      couplingLevel: 1.6,
      couplingConfidence: 0.92,
      rollbackCost: 1.6,
      rollbackConfidence: 0.9,
      normalizedEvidenceGrounding: 0.94,
      bodyEvidenceCount: 2,
      wContextBaseTotal: 85,
      isReopenedDecision: false,
      alreadyRegeneratedInTurn: false,
      canTriggerSearchLoop: false,
      permissionMode: "safe",
      activeNogoods: [],
      provisionalLedger: {},
      quantilesByTier: quantiles.tiers,
      deltaEff: 0,
    });

    const synthesized = synthesizePostAdjudicationRationales(
      toRationaleInput(item, noul),
      item,
    );

    expect(synthesized.selectionRationale).toContain('Selected "postgres_neon"');
    expect(synthesized.selectionRationale).toContain(
      "Serverless PostgreSQL hosted on Neon",
    );
    expect(synthesized.selectionRationale).toContain(
      "Technical constraints: Requires SQL schema migrations; ACID transactions.",
    );
    // Duplicate evidence section must appear exactly once
    expect(synthesized.selectionRationale).toContain(
      "Evidence: [doc-arch#storage-layer].",
    );
    expect(synthesized.selectionRationale).toContain(
      "Prior governing decisions: [dec_zk_01].",
    );
    expect(synthesized.selectionRationale).toContain(
      "Conformal APS (APPROVED_DIRECT, margin=",
    );

    const winnerAlt = synthesized.evaluatedAlternatives.find(
      (a) => a.optionKey === "postgres_neon",
    );
    const loserAlt = synthesized.evaluatedAlternatives.find(
      (a) => a.optionKey === "sqlite_local",
    );
    expect(winnerAlt?.rationaleAndPremises).toContain("(selected)");
    expect(loserAlt?.rationaleAndPremises).toContain("(alternative)");
  });

  it("synthesizePostAdjudicationRationales falls back to affectedSections and preserves UNRESOLVED state without fabricating a winner", () => {
    const item = createGroundedItem({
      workspaceEvidence: [],
      governingPriorDecisions: [],
      affectedSections: [{ fileId: "doc-fallback", headingSlug: "db-section" }],
    });
    const quantiles = calibrationStore.getOfflineQuantiles(
      DEFAULT_ARABIC_PRIMARY_MODEL,
      "en",
    );

    const unresolved = triageIndependentNoul({
      decisionId: item.decisionId,
      options: item.options as NeutralDecisionOptionInput[],
      optionViabilityNoul: {
        postgres_neon: 0.35,
        sqlite_local: 0.25,
        upstash_kv: 0.1,
      },
      comparativeChoice: {
        postgres_neon: 0.5,
        sqlite_local: 0.35,
        upstash_kv: 0.15,
      },
      pAbstain: 0.3,
      requiresUserPreference: 0.1,
      hasConflictingWorkspaceEvidence: 0.05,
      couplingLevel: 1.6,
      couplingConfidence: 0.9,
      rollbackCost: 1.6,
      rollbackConfidence: 0.9,
      normalizedEvidenceGrounding: 0.3,
      bodyEvidenceCount: 0,
      wContextBaseTotal: 0,
      isReopenedDecision: false,
      alreadyRegeneratedInTurn: false,
      canTriggerSearchLoop: false,
      permissionMode: "safe",
      activeNogoods: [],
      provisionalLedger: {},
      quantilesByTier: quantiles.tiers,
      deltaEff: 0,
    });

    const synthesized = synthesizePostAdjudicationRationales(
      toRationaleInput(item, unresolved),
      item,
    );
    expect(synthesized.status).toBe("UNRESOLVED");
    expect(synthesized.selectedOptionKey).toBeNull();
    expect(synthesized.selectionRationale).not.toContain("Selected ");
    expect(synthesized.selectionRationale).toContain(
      "Evidence: [doc-fallback#db-section].",
    );
    expect(synthesized.selectionRationale).toContain("Conformal APS (UNRESOLVED");
  });

  it("SystemOneProvider.evaluateDecisionsPass1 preserves item-level workspaceEvidence & governingPriorDecisions through test-mode Pass 1 -> triage -> post-adjudication rationale synthesis", async () => {
    const item = createGroundedItem({
      decisionId: "dec_batch_neutral",
      workspaceEvidence: [
        {
          fileId: "doc-batch",
          headingSlug: "persistence",
          excerpt: "Must support atomic ACID updates",
          evidenceKind: "section_body",
        },
      ],
      governingPriorDecisions: [
        {
          decisionId: "dec_parent_99",
          topicSlug: "acid_guarantees",
          selectedOptionKey: "strict_serializable",
          selectionRationale: "Atomic ledger writes",
          isLoadBearing: true,
          changeWeightTotal: 75,
        },
      ],
    });

    const provider = createSystemOneProvider({
      primaryModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
    });
    const pass1 = await provider.evaluateDecisionsPass1([item]);
    expect(pass1.succeeded).toHaveLength(1);
    expect(pass1.failedChunks).toEqual([]);

    const raw = pass1.succeeded[0];
    const quantiles = calibrationStore.getOfflineQuantiles(
      raw.evaluatedByModelId,
      raw.locale,
    );
    const noul = triageIndependentNoul({
      decisionId: item.decisionId,
      options: item.options as NeutralDecisionOptionInput[],
      optionViabilityNoul: raw.optionViabilityNoul,
      comparativeChoice: raw.comparativeChoice,
      pAbstain: raw.pAbstain,
      requiresUserPreference: raw.requiresUserPreference,
      hasConflictingWorkspaceEvidence: raw.hasConflictingWorkspaceEvidence,
      couplingLevel: raw.couplingLevel,
      couplingConfidence: raw.couplingConfidence,
      rollbackCost: raw.rollbackCost,
      rollbackConfidence: raw.rollbackConfidence,
      normalizedEvidenceGrounding: raw.evidenceGrounding,
      bodyEvidenceCount: 1,
      wContextBaseTotal: 75,
      isReopenedDecision: false,
      alreadyRegeneratedInTurn: false,
      canTriggerSearchLoop: false,
      permissionMode: "safe",
      activeNogoods: [],
      provisionalLedger: {},
      quantilesByTier: quantiles.tiers,
      deltaEff: 0,
    });

    const synthesized = synthesizePostAdjudicationRationales(
      toRationaleInput(item, noul),
      item,
    );
    expect(synthesized.status).toBe("APPROVED_DIRECT");
    expect(synthesized.selectionRationale).toContain(
      "Evidence: [doc-batch#persistence].",
    );
    expect(synthesized.selectionRationale).toContain(
      "Prior governing decisions: [dec_parent_99].",
    );
  });

  it("SystemOneProvider.evaluateDecisionsPass1 transmits neutral options, workspaceEvidence, governingPriorDecisions & activeNogoodPrinciples over POST /v1/decisions when JEV_API_KEY is set", async () => {
    process.env.JEV_API_KEY = "test-jev-api-key";
    process.env.JEV_API_URL = "https://jev.example.test/v1";

    const capturedBodies: Array<{ items: Array<Record<string, unknown>> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBodies.push(
          JSON.parse(String(init?.body ?? "{}")) as {
            items: Array<Record<string, unknown>>;
          },
        );
        return new Response(
          JSON.stringify({
            decisions: [
              {
                decisionId: "dec_storage_01",
                optionViabilityNoul: {
                  postgres_neon: 0.94,
                  sqlite_local: 0.07,
                  upstash_kv: 0.03,
                },
                comparativeChoice: {
                  postgres_neon: 0.93,
                  sqlite_local: 0.05,
                  upstash_kv: 0.02,
                },
                pAbstain: 0.01,
                requiresUserPreference: 0.04,
                hasConflictingWorkspaceEvidence: 0.02,
                couplingLevel: 1.7,
                couplingConfidence: 0.9,
                rollbackCost: 1.6,
                rollbackConfidence: 0.9,
                evidenceGrounding: 4,
                evidenceGroundingConfidence: 0.95,
              },
            ],
            usage: { inputTokens: 450, cachedInputTokens: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const item = createGroundedItem({
      activeNogoodPrinciples: ["Never combine client-side ZK keys with plaintext SQL triggers"],
    });
    const provider = createSystemOneProvider({
      primaryModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
    });
    const pass1 = await provider.evaluateDecisionsPass1([item]);

    expect(capturedBodies).toHaveLength(1);
    const sentItems = capturedBodies[0].items;
    expect(sentItems).toHaveLength(1);
    expect(sentItems[0].workspaceEvidence).toEqual(item.workspaceEvidence);
    expect(sentItems[0].governingPriorDecisions).toEqual(
      item.governingPriorDecisions,
    );
    expect(sentItems[0].activeNogoodPrinciples).toEqual(
      item.activeNogoodPrinciples,
    );
    // Neutral options sent with zero rationaleAndPremises; lazy-packed questions include insufficient_evidence noul
    const sentOptions = sentItems[0].options as Array<Record<string, unknown>>;
    for (const opt of sentOptions) {
      expect("rationaleAndPremises" in opt).toBe(false);
    }
    const sentQuestions = sentItems[0].questions as Array<{ key: string }>;
    expect(sentQuestions.map((q) => q.key)).toContain("insufficient_evidence");

    expect(pass1.succeeded).toHaveLength(1);
    expect(pass1.succeeded[0].evidenceGrounding).toBe(1);
    expect(pass1.usage[0].outputTokens).toBe(0);
  });
});
