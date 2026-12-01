/**
 * Test Suite: Cross-Contract JEV Pipeline — Closed-World Schema Validation,
 * Offline Calibration Store, Dual-Space Conformal Triage & SystemOneProvider (Clean-Cut Phase 5)
 *
 * Replaces legacy Phase 1-3 `@deprecated` facade tests (`classifyDecisionConformalAPS`,
 * `getStaticPriors`, `recordFeedbackScore`, `evaluateDecisionBatch`, `evaluateRelationalLinksBatch`)
 * purged in Phase 5 Wave 5.2 (`ELIXENT_EXECUTION_PLAN.md:579,700`).
 *
 * Complements `dual-space-conformal.unit.test.ts`, `calibration-store-v2.unit.test.ts`,
 * and `system-one-provider.unit.test.ts` by verifying cross-module schema and pipeline contracts:
 * 1. Closed-world concept tag validation & option count bounds (3–4 options) in `createCanonicalDecisionBatchSchema`
 *    and malformed pair rejection in `RelationalLinkPairInputSchema` (Commit Gate 7 mandate).
 * 2. End-to-end cross-contract pipeline: `SystemOneProvider` (Pass 1 + Pass 2 + Shared Context)
 *    <-> `CalibrationStore` (offline monotonic quantiles + dual-layer drift delta)
 *    <-> `triageIndependentNoul` / `triageComparativeChoice`
 *    <-> `synthesizePostAdjudicationRationales`.
 * 3. Remote HTTP headers, `JevApiError` sanitization, and pre-aborted `AbortSignal` isolation.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ZodError } from "zod";
import {
  createCanonicalDecisionBatchSchema,
  RelationalLinkPairInputSchema,
  type NeutralDecisionOptionInput,
  type RelationalLinkPairInput,
} from "@/core/agent/schemas/decision-schemas";
import {
  triageComparativeChoice,
  triageIndependentNoul,
} from "@/lib/jev/conformal-classifier";
import { calibrationStore } from "@/lib/jev/calibration-store";
import {
  createSystemOneProvider,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  JevApiError,
  synthesizePostAdjudicationRationales,
  type GroundedDecisionEvaluationRequestItem,
} from "@/lib/jev/client";

function createOptions(): NeutralDecisionOptionInput[] {
  return [
    {
      optionKey: "opt_postgres",
      neutralSummary: "PostgreSQL on Neon with transactional ACID guarantees",
      technicalConstraints: ["Requires SQL migrations"],
    },
    {
      optionKey: "opt_sqlite",
      neutralSummary: "Embedded local SQLite persistence store",
      technicalConstraints: ["Single-writer concurrency limit"],
    },
    {
      optionKey: "opt_kv",
      neutralSummary: "Distributed key-value store for fast lookup",
      technicalConstraints: ["No relational joins"],
    },
  ];
}

function createGroundedDecision(
  overrides: Partial<GroundedDecisionEvaluationRequestItem> = {},
): GroundedDecisionEvaluationRequestItem {
  return {
    decisionId: "dec_1",
    topicSlug: "sys_arch",
    questionPrompt: "Select persistence engine",
    conceptTags: ["data_modeling", "schema_evolution"],
    options: createOptions(),
    workspaceEvidence: [
      {
        fileId: "doc-db",
        headingSlug: "storage",
        excerpt: "Transactional workspace checkpoints require strict ACID semantics.",
        evidenceKind: "section_body",
      },
    ],
    affectedSections: [{ fileId: "doc-db", headingSlug: "storage" }],
    ...overrides,
  };
}

describe("1. Closed-World Concept Tag & Schema Bounds Validation (Commit Gate 7 Mandate)", () => {
  it("accepts valid default-taxonomy batches and rejects hallucinated concept tags with ZodError", () => {
    const defaultSchema = createCanonicalDecisionBatchSchema();
    const valid = defaultSchema.parse({
      items: [createGroundedDecision()],
    });
    expect(valid.items).toHaveLength(1);
    expect(valid.items[0].decisionId).toBe("dec_1");

    expect(() =>
      defaultSchema.parse({
        items: [
          createGroundedDecision({
            decisionId: "dec_hallucinated",
            conceptTags: ["unauthorized_invented_tag_12345"],
          }),
        ],
      }),
    ).toThrow(ZodError);
  });

  it("enforces project-scoped custom concept tags when activeConceptTags is provided", () => {
    const customSchema = createCanonicalDecisionBatchSchema([
      "custom_cloud_infra",
      "custom_event_bus",
    ]);

    const accepted = customSchema.parse({
      items: [
        createGroundedDecision({
          decisionId: "dec_custom",
          conceptTags: ["custom_cloud_infra"],
        }),
      ],
    });
    expect(accepted.items[0].conceptTags).toEqual(["custom_cloud_infra"]);

    expect(() =>
      customSchema.parse({
        items: [
          createGroundedDecision({
            decisionId: "dec_std_rejected",
            conceptTags: ["system_architecture"],
          }),
        ],
      }),
    ).toThrow(ZodError);
  });

  it("enforces options array bounds (min 3, max 4) and rejects malformed relational link pairs", () => {
    const schema = createCanonicalDecisionBatchSchema();

    expect(() =>
      schema.parse({
        items: [
          createGroundedDecision({
            options: createOptions().slice(0, 2),
          }),
        ],
      }),
    ).toThrow(ZodError);

    expect(() =>
      schema.parse({
        items: [
          createGroundedDecision({
            options: [
              ...createOptions(),
              { optionKey: "opt_4", neutralSummary: "Fourth option", technicalConstraints: ["C4"] },
              { optionKey: "opt_5", neutralSummary: "Fifth option", technicalConstraints: ["C5"] },
            ],
          }),
        ],
      }),
    ).toThrow(ZodError);

    expect(() =>
      RelationalLinkPairInputSchema.parse({ assumptionId: "asmp_bad" }),
    ).toThrow(ZodError);
  });
});

describe("2. Cross-Contract SystemOneProvider <-> CalibrationStore <-> Dual-Space Triage", () => {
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

  it("executes Pass-1 -> Pass-2 comparative escalation on MODERATE_10 ambiguity using CalibrationStore quantiles & drift delta", async () => {
    process.env.JEV_API_KEY = "test-fastino-api-key";
    process.env.JEV_API_URL = "https://mock.fastino.ai/v1";

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/decisions/comparative")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                decisionId: "dec_mod_1",
                rawChoiceProbabilities: {
                  opt_postgres: 0.9,
                  opt_sqlite: 0.08,
                  equally_viable_user_preference: 0.02,
                },
              },
            ],
            usage: { inputTokens: 180, cachedInputTokens: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          decisions: [
            {
              decisionId: "dec_mod_1",
              optionViabilityNoul: {
                opt_postgres: 0.8,
                opt_sqlite: 0.79,
                opt_kv: 0.1,
              },
              comparativeChoice: {
                opt_postgres: 0.55,
                opt_sqlite: 0.4,
                opt_kv: 0.05,
              },
              pAbstain: 0.02,
              requiresUserPreference: 0.05,
              hasConflictingWorkspaceEvidence: 0.02,
              couplingLevel: 1.2,
              couplingConfidence: 0.92,
              rollbackCost: 1.1,
              rollbackConfidence: 0.9,
              evidenceGrounding: 4,
              evidenceGroundingConfidence: 0.94,
            },
          ],
          usage: { inputTokens: 320, cachedInputTokens: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const item = createGroundedDecision({ decisionId: "dec_mod_1" });
    const provider = createSystemOneProvider({
      primaryModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
      tier2ModelId: "fastino/glide",
    });

    const pass1 = await provider.evaluateDecisionsPass1([item]);
    expect(pass1.succeeded).toHaveLength(1);
    const p1 = pass1.succeeded[0];

    const quantiles = calibrationStore.getOfflineQuantiles(p1.evaluatedByModelId, p1.locale);
    const drift = await calibrationStore.getEffectiveDriftDelta(p1.evaluatedByModelId, "user-1");

    const noul = triageIndependentNoul({
      decisionId: item.decisionId,
      options: item.options as NeutralDecisionOptionInput[],
      optionViabilityNoul: p1.optionViabilityNoul,
      comparativeChoice: p1.comparativeChoice,
      pAbstain: p1.pAbstain,
      requiresUserPreference: p1.requiresUserPreference,
      hasConflictingWorkspaceEvidence: p1.hasConflictingWorkspaceEvidence,
      couplingLevel: p1.couplingLevel,
      couplingConfidence: p1.couplingConfidence,
      rollbackCost: p1.rollbackCost,
      rollbackConfidence: p1.rollbackConfidence,
      normalizedEvidenceGrounding: p1.evidenceGrounding,
      bodyEvidenceCount: 1,
      wContextBaseTotal: 0,
      isReopenedDecision: false,
      alreadyRegeneratedInTurn: false,
      canTriggerSearchLoop: false,
      permissionMode: "safe",
      activeNogoods: [],
      provisionalLedger: {},
      quantilesByTier: quantiles.tiers,
      deltaEff: drift.deltaEff,
    });

    expect(noul.action).toBe("ESCALATE_PASS2_COMPARATIVE");
    expect(noul.conformalRiskTier).toBe("MODERATE_10");
    expect(noul.predictionSetOut).toEqual(["opt_postgres", "opt_sqlite"]);

    const pass2 = await provider.evaluateComparativePass2([
      { item, candidateOptionKeys: [...noul.predictionSetOut] },
    ]);
    expect(pass2.succeeded).toHaveLength(1);
    const p2 = pass2.succeeded[0];
    const p2Quantiles = calibrationStore.getOfflineQuantiles(p2.evaluatedByModelId, "en");

    const comp = triageComparativeChoice({
      decisionId: item.decisionId,
      evaluatedByModelId: p2.evaluatedByModelId,
      wasEscalatedToTier2: p2.evaluatedByModelId !== p1.evaluatedByModelId,
      conformalRiskTier: noul.conformalRiskTier,
      candidateOptionKeys: noul.predictionSetOut,
      rawChoiceProbabilities: p2.rawChoiceProbabilities,
      qHatApsCond: p2Quantiles.qHatApsCond,
      deltaEff: drift.deltaEff,
      enablePass2StrictAutoApproval: p2Quantiles.enablePass2StrictAutoApproval,
      activeNogoods: [],
      provisionalLedger: {},
    });

    expect(comp.status).toBe("APPROVED_DIRECT");
    expect(comp.provenance).toBe("SYSTEM1_ESCALATED_DIRECT");
    expect(comp.selectedOptionKey).toBe("opt_postgres");

    const synthesized = synthesizePostAdjudicationRationales(
      {
        status: comp.status,
        selectedOptionKey: comp.selectedOptionKey,
        selectionRationale: "",
        evaluatedAlternatives: item.options.map((opt) => ({
          optionKey: opt.optionKey,
          neutralSummary: opt.neutralSummary,
          rationaleAndPremises: "",
          normalizedProbability: comp.normalizedProbabilities[opt.optionKey] ?? 0,
        })),
        dominanceMargin: comp.comparativeMargin,
        evidenceGrounding: noul.effectiveGrounding,
      },
      item,
    );
    expect(synthesized.selectionRationale).toContain('Selected "opt_postgres"');
    expect(synthesized.selectionRationale).toContain("Evidence: [doc-db#storage].");

    // Verify Bearer authorization header on remote calls
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((fetchSpy.mock.calls[0][1]?.headers as Record<string, string>)?.Authorization).toBe(
      "Bearer test-fastino-api-key",
    );
  });

  it("adjudicates all 4 relational link types via NODE4_RELATIONAL test mode and isolates HTTP errors & pre-aborted AbortSignal into failedChunks", async () => {
    const provider = createSystemOneProvider({
      primaryModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
    });

    const pairs: RelationalLinkPairInput[] = [
      {
        assumptionId: "asmp_1",
        candidateDecisionId: "dec_1",
        assumptionStatement: "We depend on the confirmed PostgreSQL transaction isolation level",
        candidatePrompt: "Select database engine",
        candidateSelectedOption: "PostgreSQL on Neon",
        sharedConceptTags: ["data_modeling"],
      },
      {
        assumptionId: "asmp_2",
        candidateDecisionId: "dec_2",
        assumptionStatement: "This requirement will override and supersede previous caching baseline",
        candidatePrompt: "Select caching tier",
        candidateSelectedOption: "In-memory LRU",
        sharedConceptTags: ["caching_strategy"],
      },
      {
        assumptionId: "asmp_3",
        candidateDecisionId: "dec_3",
        assumptionStatement: "A refine sub-spec elaborating detailed column encryption parameters",
        candidatePrompt: "Encryption scheme",
        candidateSelectedOption: "AES-256-GCM envelope",
        sharedConceptTags: ["security_cryptography"],
      },
      {
        assumptionId: "asmp_4",
        candidateDecisionId: "dec_4",
        assumptionStatement: "Separate UI styling tokens unrelated to persistence layer",
        candidatePrompt: "Select database engine",
        candidateSelectedOption: "PostgreSQL on Neon",
        sharedConceptTags: [],
      },
    ];

    const shared = await provider.evaluateSharedContextPredicates({
      mode: "NODE4_RELATIONAL",
      pairs,
    });
    expect(shared.results.map((r) => r.relationType)).toEqual([
      "DEPENDS_ON",
      "REOPENS_OR_OVERRIDES",
      "REFINES",
      "INDEPENDENT",
    ]);

    // HTTP 401 and pre-aborted AbortSignal fail closed into failedChunks (zero silent success)
    process.env.JEV_API_KEY = "test-fastino-api-key";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Unauthorized Bearer sk_secret_12345678" }), {
        status: 401,
        statusText: "Unauthorized",
      }),
    );

    const unauth = await provider.evaluateDecisionsPass1([createGroundedDecision()]);
    expect(unauth.succeeded).toEqual([]);
    expect(unauth.failedChunks[0]).toMatchObject({
      reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE",
      statusCode: 401,
    });

    const controller = new AbortController();
    controller.abort(new Error("Caller cancelled"));
    const aborted = await provider.evaluateDecisionsPass1([createGroundedDecision()], {
      abortSignal: controller.signal,
    });
    expect(aborted.succeeded).toEqual([]);
    expect(aborted.failedChunks[0].reason).toBe("SYSTEM1_CHUNK_TRANSPORT_FAILURE");

    // JevApiError preserves statusCode and redacts bearer tokens in responseBody
    const apiErr = new JevApiError("Auth failure", 401, "Authorization: Bearer secret-token-999");
    expect(apiErr.statusCode).toBe(401);
    expect(String(apiErr.responseBody)).not.toContain("secret-token-999");
  });
});
