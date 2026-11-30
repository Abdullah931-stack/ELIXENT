/**
 * Test Suite: Unified SystemOneProvider, Locale Routing, Deterministic Chunker,
 * Lazy Consumption Packers & Multi-Model Metering (Phase 4 Wave 4.1 — SRS-06 §2 & SRS-05 §3.4)
 *
 * Verifies:
 * - REQ-SYS1-01: Unified SystemOneProvider contract & cold-start Tier-2 deadlock prevention
 * - REQ-SYS1-02: Runtime Arabic/RTL locale detection & google/gemini-decision-1 routing
 * - REQ-SYS1-03: Provider context-window trimming, NODE_ENV !== "test" fail-closed guards,
 *                zero optimistic defaults, and vault/secret-redacted JevApiError & rationales
 * - REQ-SYS1-04: Schema max(12) preservation, deterministic chunker ([7,5] nominal / [2x6] Gate #3),
 *                concurrency <= 3 hard cap, and Promise.allSettled partial-failure isolation
 * - REQ-SYS1-05: $0-output Lazy Consumption packers (Pass-1, Pass-2, 3 shared-context modes)
 *                & normalizeScoreToUnitInterval(raw, K)
 * - REQ-SYS1-06: Multi-model micro-credit aggregation with non-caching model safety
 * - SRS-05 §3.4: activeNogoodPrinciples propagation & locale scanning
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createCanonicalDecisionBatchSchema,
  type NeutralDecisionOptionInput,
  type RelationalLinkPairInput,
} from "@/core/agent/schemas/decision-schemas";
import {
  createSystemOneProvider,
  computeSystemOneMultiModelCostMicro,
  evaluateDecisionBatch,
  evaluateRelationalLinksBatch,
  getProviderContextWindowTokens,
  normalizeScoreToUnitInterval,
  sanitizeProviderErrorBody,
  synthesizePostAdjudicationRationales,
  trimEvidenceToProviderBudget,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  DEGRADED_MAX_QUESTIONS_PER_REQUEST,
  ERROR_BODY_MAX_CHARS,
  HARD_MAX_CONCURRENCY,
  JevApiError,
  NOMINAL_MAX_QUESTIONS_PER_REQUEST,
  type GroundedDecisionEvaluationRequestItem,
  type GroundedWorkspaceEvidence,
  type SystemOneLocale,
  type SystemOneModelUsage,
  type SystemOnePass2Target,
} from "@/lib/jev/client";
import { classifyDecisionConformalAPS } from "@/lib/jev/conformal-classifier";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
} from "@/lib/vault/ephemeral-memory-map";

function buildNeutralOptions(count: 3 | 4 = 4): NeutralDecisionOptionInput[] {
  const base: NeutralDecisionOptionInput[] = [
    {
      optionKey: "opt_alpha",
      neutralSummary: "Primary managed SQL cluster with strict serializable isolation",
      technicalConstraints: ["Requires schema migrations", "ACID transactions"],
    },
    {
      optionKey: "opt_beta",
      neutralSummary: "Embedded single-writer SQLite persistence engine",
      technicalConstraints: ["Single writer throughput ceiling"],
    },
    {
      optionKey: "opt_gamma",
      neutralSummary: "Distributed key-value store with eventual consistency",
      technicalConstraints: ["No relational joins"],
    },
    {
      optionKey: "opt_delta",
      neutralSummary: "Append-only object storage ledger with periodic compaction",
      technicalConstraints: ["Higher point-lookup latency"],
    },
  ];
  return base.slice(0, count);
}

function buildDecisionItem(
  index: number,
  overrides: Partial<GroundedDecisionEvaluationRequestItem> = {}
): GroundedDecisionEvaluationRequestItem {
  return {
    decisionId: `dec_${String(index).padStart(2, "0")}`,
    topicSlug: `topic_${index}`,
    questionPrompt: `Select architectural strategy for subsystem ${index}`,
    conceptTags: ["system_architecture", "data_modeling"],
    options: buildNeutralOptions(4),
    dependsOnDecisionIds: [],
    affectedSections: [{ fileId: "doc-arch", headingSlug: `sec-${index}` }],
    ...overrides,
  };
}

function buildValidPass1ResponseItem(
  decisionId: string,
  options: readonly NeutralDecisionOptionInput[],
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const optionViabilityNoul: Record<string, number> = {};
  const comparativeChoice: Record<string, number> = {};
  options.forEach((opt, i) => {
    optionViabilityNoul[opt.optionKey] = i === 0 ? 0.91 : 0.12;
    comparativeChoice[opt.optionKey] = i === 0 ? 0.85 : 0.15 / Math.max(1, options.length - 1);
  });

  return {
    decisionId,
    optionViabilityNoul,
    comparativeChoice,
    pAbstain: 0.04,
    requiresUserPreference: 0.08,
    hasConflictingWorkspaceEvidence: 0.05,
    couplingLevel: 1.5,
    couplingConfidence: 0.88,
    rollbackCost: 1.2,
    rollbackConfidence: 0.9,
    evidenceGrounding: 3,
    evidenceGroundingLevels: 5,
    evidenceGroundingConfidence: 0.92,
    ...overrides,
  };
}

describe("SystemOneProvider Transport, Locale Routing, Chunking & Metering (SRS-06 §2)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.JEV_API_KEY;
    delete process.env.JEV_API_URL;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("REQ-SYS1-04: Schema Capacity, Deterministic Chunker, Gate #3 & Promise.allSettled Isolation", () => {
    it("accepts a 12-decision batch in createCanonicalDecisionBatchSchema without truncation", () => {
      const items = Array.from({ length: 12 }, (_, i) => buildDecisionItem(i + 1));
      const parsed = createCanonicalDecisionBatchSchema().parse({ items });
      expect(parsed.items).toHaveLength(12);
    });

    it("partitions 12 decisions into nominal chunks [7, 5] (<= 80 Qs) and preserves deterministic order under out-of-order HTTP resolution", async () => {
      process.env.JEV_API_KEY = "test-key-nominal";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      const items = Array.from({ length: 12 }, (_, i) => buildDecisionItem(i + 1));
      const observedChunkSizes: number[] = [];
      const observedQuestionCounts: number[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string; questions: unknown[] }>;
        };
        const chunkLen = body.items.length;
        observedChunkSizes.push(chunkLen);
        observedQuestionCounts.push(
          body.items.reduce((sum, item) => sum + item.questions.length, 0)
        );

        // Delay chunk 0 (7 items) so chunk 1 (5 items) resolves first
        if (chunkLen === 7) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }

        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              buildValidPass1ResponseItem(item.decisionId, buildNeutralOptions(4))
            ),
            usage: { inputTokens: chunkLen * 500, cachedInputTokens: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "typesafe/jev-1.13",
      });
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(NOMINAL_MAX_QUESTIONS_PER_REQUEST);

      const result = await provider.evaluateDecisionsPass1(items);

      expect(observedChunkSizes).toEqual([7, 5]);
      expect(observedQuestionCounts).toEqual([77, 55]);
      for (const qCount of observedQuestionCounts) {
        expect(qCount).toBeLessThanOrEqual(NOMINAL_MAX_QUESTIONS_PER_REQUEST);
      }
      expect(result.failedChunks).toEqual([]);
      expect(result.succeeded.map((s) => s.decisionId)).toEqual(
        items.map((item) => item.decisionId)
      );
      expect(result.usage).toHaveLength(2);
      expect(result.usage.every((u) => u.outputTokens === 0)).toBe(true);
    });

    it("automatically degrades chunk cap from 80 to 25 Qs ([2,2,2,2,2,2]) when Gate #3 rolling P95 latency exceeds 500ms", async () => {
      process.env.JEV_API_KEY = "test-key-gate3";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      let fakeNowMs = 1_000_000;
      let nextRequestLatencyMs = 620;
      vi.spyOn(Date, "now").mockImplementation(() => fakeNowMs);

      const chunkSizesAfterDegradation: number[] = [];
      const questionCountsAfterDegradation: number[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string; questions: unknown[] }>;
        };
        fakeNowMs += nextRequestLatencyMs;

        if (body.items.length > 1) {
          chunkSizesAfterDegradation.push(body.items.length);
          questionCountsAfterDegradation.push(
            body.items.reduce((sum, item) => sum + item.questions.length, 0)
          );
        }

        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              buildValidPass1ResponseItem(item.decisionId, buildNeutralOptions(4))
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(NOMINAL_MAX_QUESTIONS_PER_REQUEST);

      // Single warm-up call observing 620ms latency (> 500ms P95 threshold) triggers Gate #3
      await provider.evaluateDecisionsPass1([buildDecisionItem(0)]);
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(DEGRADED_MAX_QUESTIONS_PER_REQUEST);

      // Subsequent 12-decision batch must partition into [2, 2, 2, 2, 2, 2] (22 Qs <= 25)
      nextRequestLatencyMs = 120;
      const items = Array.from({ length: 12 }, (_, i) => buildDecisionItem(i + 1));
      const result = await provider.evaluateDecisionsPass1(items);

      expect(chunkSizesAfterDegradation).toEqual([2, 2, 2, 2, 2, 2]);
      expect(questionCountsAfterDegradation).toEqual([22, 22, 22, 22, 22, 22]);
      expect(result.succeeded).toHaveLength(12);
      expect(result.failedChunks).toEqual([]);
    });

    it("transitions chunk cap 80 -> 25 ([2,2,2,2,2,2]) and restores 80 ([7,5]) via public setEmpiricalEceDegraded (Gate #3)", async () => {
      process.env.JEV_API_KEY = "test-key-gate3-ece";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      const observedChunkSizes: number[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string }>;
        };
        observedChunkSizes.push(body.items.length);
        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              buildValidPass1ResponseItem(item.decisionId, buildNeutralOptions(4))
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });
      const items = Array.from({ length: 12 }, (_, i) => buildDecisionItem(i + 1));

      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(NOMINAL_MAX_QUESTIONS_PER_REQUEST);

      // Gate #3 empirical ECE degradation reduces active cap 80 -> 25 and chunks 12 decisions as [2 x 6]
      provider.setEmpiricalEceDegraded(true);
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(DEGRADED_MAX_QUESTIONS_PER_REQUEST);
      const degradedRes = await provider.evaluateDecisionsPass1(items);
      expect(degradedRes.succeeded).toHaveLength(12);
      expect(degradedRes.failedChunks).toEqual([]);
      expect(observedChunkSizes).toEqual([2, 2, 2, 2, 2, 2]);

      // Clearing empirical ECE degradation restores active cap 25 -> 80 and nominal [7, 5] chunking
      observedChunkSizes.length = 0;
      provider.setEmpiricalEceDegraded(false);
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(NOMINAL_MAX_QUESTIONS_PER_REQUEST);
      const restoredRes = await provider.evaluateDecisionsPass1(items);
      expect(restoredRes.succeeded).toHaveLength(12);
      expect(restoredRes.failedChunks).toEqual([]);
      expect(observedChunkSizes).toEqual([7, 5]);
    });

    it("hard-caps concurrent in-flight chunk requests at <= 3 even when caller configures higher maxConcurrency", async () => {
      process.env.JEV_API_KEY = "test-key-concurrency";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      let inFlight = 0;
      let peakInFlight = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string }>;
        };
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;

        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              buildValidPass1ResponseItem(item.decisionId, buildNeutralOptions(4))
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
        maxQuestionsPerRequest: DEGRADED_MAX_QUESTIONS_PER_REQUEST,
        maxConcurrency: 10,
      });
      expect(provider.config.maxConcurrency).toBe(HARD_MAX_CONCURRENCY);

      const items = Array.from({ length: 12 }, (_, i) => buildDecisionItem(i + 1));
      const result = await provider.evaluateDecisionsPass1(items);

      expect(result.succeeded).toHaveLength(12);
      expect(peakInFlight).toBeLessThanOrEqual(HARD_MAX_CONCURRENCY);
      expect(peakInFlight).toBe(HARD_MAX_CONCURRENCY);
    });

    it("isolates HTTP 503 failure on chunk 2 of [7, 5] via Promise.allSettled so chunk 1 succeeds and only chunk 2 fails closed", async () => {
      process.env.JEV_API_KEY = "test-key-isolation";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string }>;
        };
        if (body.items.length === 5) {
          return new Response(
            JSON.stringify({
              error: "Upstream unavailable with Bearer super-secret-token-xyz",
            }),
            { status: 503, statusText: "Service Unavailable" }
          );
        }

        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              buildValidPass1ResponseItem(item.decisionId, buildNeutralOptions(4))
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "typesafe/jev-1.13",
      });
      const items = Array.from({ length: 12 }, (_, i) => buildDecisionItem(i + 1));
      const result = await provider.evaluateDecisionsPass1(items);

      expect(result.succeeded.map((s) => s.decisionId)).toEqual(
        items.slice(0, 7).map((item) => item.decisionId)
      );
      expect(result.failedChunks).toHaveLength(1);
      expect(result.failedChunks[0]).toMatchObject({
        chunkIndex: 1,
        affectedIds: items.slice(7).map((item) => item.decisionId),
        reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE",
        statusCode: 503,
      });
      expect(result.failedChunks[0].sanitizedMessage).not.toContain("super-secret-token-xyz");
      expect(result.usage).toHaveLength(1);
    });
  });

  describe("REQ-SYS1-01 & REQ-SYS1-02: Arabic/RTL Locale Routing & Cold-Start Tier-2 Resolution", () => {
    it.each<{
      scenario: string;
      configLocale?: SystemOneLocale;
      items: GroundedDecisionEvaluationRequestItem[];
      evidence?: GroundedWorkspaceEvidence[];
      expected: SystemOneLocale;
    }>([
      {
        scenario: "pure English prompt and options",
        items: [buildDecisionItem(1)],
        expected: "en",
      },
      {
        scenario: "pure Arabic prompt and options",
        items: [
          buildDecisionItem(1, {
            questionPrompt: "ما هي قاعدة البيانات المناسبة؟",
            options: [
              {
                optionKey: "opt_a",
                neutralSummary: "قاعدة بيانات علائقية موزعة",
                technicalConstraints: ["دعم المعاملات"],
              },
              {
                optionKey: "opt_b",
                neutralSummary: "قاعدة بيانات محلية خفيفة",
                technicalConstraints: ["كاتب واحد فقط"],
              },
              {
                optionKey: "opt_c",
                neutralSummary: "مخزن مفاتيح وقيم سريع",
                technicalConstraints: ["بدون علاقات"],
              },
            ],
          }),
        ],
        expected: "ar",
      },
      {
        scenario: "Arabic prompt mixed with English option summaries",
        items: [
          buildDecisionItem(1, {
            questionPrompt: "اختر محرك التخزين المناسب للنظام",
          }),
        ],
        expected: "mixed",
      },
      {
        scenario: "English prompt with Arabic workspaceEvidence excerpt",
        items: [buildDecisionItem(1)],
        evidence: [
          {
            fileId: "doc-ar",
            headingSlug: "req-1",
            excerpt: "يجب أن يدعم النظام تشفير البيانات محلياً",
            evidenceKind: "section_body",
          },
        ],
        expected: "mixed",
      },
      {
        scenario: "English prompt with Arabic activeNogoodPrinciples (SRS-05 §3.4)",
        items: [
          buildDecisionItem(1, {
            activeNogoodPrinciples: ["يمنع الجمع بين التخزين المؤقت المحلي والتكرار المتزامن"],
          }),
        ],
        expected: "mixed",
      },
      {
        scenario: "explicit config.locale='ar' with Latin text resolves to mixed",
        configLocale: "ar",
        items: [buildDecisionItem(1)],
        expected: "mixed",
      },
      {
        scenario: "explicit config.locale='mixed' forces mixed",
        configLocale: "mixed",
        items: [buildDecisionItem(1)],
        expected: "mixed",
      },
    ])(
      "resolves effective locale for $scenario -> $expected",
      ({ configLocale, items, evidence, expected }) => {
        const provider = createSystemOneProvider({
          primaryModelId: "typesafe/jev-1.13",
          ...(configLocale ? { locale: configLocale } : {}),
        });
        expect(provider.resolveEffectiveLocale(items, evidence)).toBe(expected);
      }
    );

    it("routes Arabic/mixed workspaces to google/gemini-decision-1 by default across Pass 1 and Shared Context", async () => {
      const provider = createSystemOneProvider({
        primaryModelId: "typesafe/jev-1.13",
      });

      const arabicItem = buildDecisionItem(1, {
        workspaceEvidence: [
          {
            fileId: "doc-1",
            headingSlug: "overview",
            excerpt: "مواصفات المعمارية للنظام العربي",
            evidenceKind: "section_body",
          },
        ],
      });

      const pass1 = await provider.evaluateDecisionsPass1([arabicItem]);
      expect(pass1.succeeded).toHaveLength(1);
      expect(pass1.succeeded[0].locale).toBe("mixed");
      expect(pass1.succeeded[0].evaluatedByModelId).toBe(DEFAULT_ARABIC_PRIMARY_MODEL);
      expect(pass1.usage[0].modelId).toBe(DEFAULT_ARABIC_PRIMARY_MODEL);

      const shared = await provider.evaluateSharedContextPredicates({
        mode: "DRIFT_CHECK",
        driftTargets: [
          {
            decisionId: "dec_ar_drift",
            previousExcerptHash: "0123456789abcdef0123456789abcdef",
            currentExcerpt: "تم تعديل سياسة التخزين في القسم",
          },
        ],
      });
      expect(shared.results).toHaveLength(1);
      expect(shared.results[0].evaluatedByModelId).toBe(DEFAULT_ARABIC_PRIMARY_MODEL);
    });

    it("prevents cold-start Tier-2 deadlock by falling back to primaryModelId when tier2ModelId is null or omitted, and routes English Pass 2 to configured tier2ModelId", async () => {
      process.env.JEV_API_KEY = "test-key-pass2";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      const capturedPayloads: Array<{
        model: string;
        items: Array<{ candidateOptionKeys: string[]; activeNogoodPrinciples?: string[] }>;
      }> = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          model: string;
          items: Array<{
            decisionId: string;
            candidateOptionKeys: string[];
            activeNogoodPrinciples?: string[];
          }>;
        };
        capturedPayloads.push(body);
        return new Response(
          JSON.stringify({
            items: body.items.map((item) => ({
              decisionId: item.decisionId,
              rawChoiceProbabilities: {
                opt_alpha: 0.78,
                opt_beta: 0.18,
                equally_viable_user_preference: 0.04,
              },
            })),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const target: SystemOnePass2Target = {
        item: buildDecisionItem(1, {
          activeNogoodPrinciples: ["Never pair SQLite with multi-region active-active writes"],
        }),
        candidateOptionKeys: ["opt_alpha", "opt_beta"],
      };

      // Case 1: tier2ModelId === null -> executes on primaryModelId
      const noTier2Provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
        tier2ModelId: null,
      });
      const resNull = await noTier2Provider.evaluateComparativePass2([target]);
      expect(resNull.succeeded).toHaveLength(1);
      expect(resNull.succeeded[0].evaluatedByModelId).toBe("google/gemini-decision-1");
      expect(capturedPayloads[0].model).toBe("google/gemini-decision-1");
      expect(capturedPayloads[0].items[0].candidateOptionKeys).toEqual([
        "opt_alpha",
        "opt_beta",
        "equally_viable_user_preference",
      ]);
      expect(capturedPayloads[0].items[0].activeNogoodPrinciples).toEqual([
        "Never pair SQLite with multi-region active-active writes",
      ]);

      // Case 2: tier2ModelId configured for English -> uses fastino/glide
      const withTier2Provider = createSystemOneProvider({
        primaryModelId: "typesafe/jev-1.13",
        tier2ModelId: "fastino/glide",
      });
      const resEn = await withTier2Provider.evaluateComparativePass2([target]);
      expect(resEn.succeeded[0].evaluatedByModelId).toBe("fastino/glide");
      expect(capturedPayloads[1].model).toBe("fastino/glide");

      // Case 3: Arabic target with unverified tier2ModelId -> stays on google/gemini-decision-1
      const arTarget: SystemOnePass2Target = {
        item: buildDecisionItem(2, { questionPrompt: "اختر معمارية قاعدة البيانات" }),
        candidateOptionKeys: ["opt_alpha", "opt_beta"],
      };
      const resAr = await withTier2Provider.evaluateComparativePass2([arTarget]);
      expect(resAr.succeeded[0].evaluatedByModelId).toBe(DEFAULT_ARABIC_PRIMARY_MODEL);
      expect(capturedPayloads[2].model).toBe(DEFAULT_ARABIC_PRIMARY_MODEL);
    });
  });

  describe("REQ-SYS1-03: Context-Window Trimming, Production Fail-Closed Guards, Zero Optimistic Defaults & Sanitization", () => {
    it.each([
      ["google/gemini-decision-1", 262_144],
      ["fastino/glide", 40_000],
      ["typesafe/jev-1.13", 32_000],
      ["typesafe/jev-1.14", 32_000],
      ["custom/unknown-provider", 32_000],
    ])("resolves context window ceiling for %s -> %d tokens", (modelId, expectedTokens) => {
      expect(getProviderContextWindowTokens(modelId)).toBe(expectedTokens);
    });

    it("trims workspaceEvidence by priority section_body(3) > lexical_match(2) > heading_stub(1) and drops lowest-priority longest excerpts first", () => {
      const evidence: GroundedWorkspaceEvidence[] = [
        {
          fileId: "f1",
          headingSlug: "stub-long",
          excerpt: "S".repeat(200),
          evidenceKind: "heading_stub",
        },
        {
          fileId: "f2",
          headingSlug: "body-primary",
          excerpt: "B".repeat(120),
          evidenceKind: "section_body",
        },
        {
          fileId: "f3",
          headingSlug: "lexical-mid",
          excerpt: "L".repeat(100),
          evidenceKind: "lexical_match",
        },
      ];

      // Available tokens = 50 => charBudget = 200 chars (total input = 420 chars)
      // Must eliminate heading_stub (200 chars -> 220 remaining), then trim 20 chars from lexical_match -> 80 chars,
      // keeping section_body (120 chars) 100% intact.
      const trimmed = trimEvidenceToProviderBudget(evidence, 150, 100);

      expect(trimmed).toHaveLength(2);
      expect(trimmed[0]).toEqual({
        fileId: "f2",
        headingSlug: "body-primary",
        excerpt: "B".repeat(120),
        evidenceKind: "section_body",
      });
      expect(trimmed[1]).toEqual({
        fileId: "f3",
        headingSlug: "lexical-mid",
        excerpt: "L".repeat(80),
        evidenceKind: "lexical_match",
      });

      // Zero remaining budget drops all evidence safely
      expect(trimEvidenceToProviderBudget(evidence, 100, 100)).toEqual([]);
    });

    it("fails closed with SYSTEM1_CREDENTIALS_UNCONFIGURED in non-test environments when JEV_API_KEY is unset (zero mock fallback)", async () => {
      process.env.NODE_ENV = "production";
      delete process.env.JEV_API_KEY;
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });
      const item = buildDecisionItem(1);

      const pass1 = await provider.evaluateDecisionsPass1([item]);
      expect(pass1.succeeded).toEqual([]);
      expect(pass1.usage).toEqual([]);
      expect(pass1.failedChunks).toHaveLength(1);
      expect(pass1.failedChunks[0]).toMatchObject({
        chunkIndex: 0,
        affectedIds: ["dec_01"],
        reason: "SYSTEM1_CREDENTIALS_UNCONFIGURED",
      });

      const pass2 = await provider.evaluateComparativePass2([
        { item, candidateOptionKeys: ["opt_alpha", "opt_beta"] },
      ]);
      expect(pass2.succeeded).toEqual([]);
      expect(pass2.failedChunks[0].reason).toBe("SYSTEM1_CREDENTIALS_UNCONFIGURED");

      const shared = await provider.evaluateSharedContextPredicates({
        mode: "POST_SETTLEMENT_VIABILITY",
        viabilityTargets: [
          {
            decisionId: "dec_child_1",
            selectedOptionKey: "opt_alpha",
            optionKeys: ["opt_alpha", "opt_beta"],
            updatedParentContext: "Parent changed to PostgreSQL",
          },
        ],
      });
      expect(shared.results).toEqual([]);
      expect(shared.failedChunks[0].reason).toBe("SYSTEM1_CREDENTIALS_UNCONFIGURED");

      // Retained @deprecated facades must also fail closed when NODE_ENV !== "test"
      await expect(evaluateDecisionBatch({ items: [item] })).rejects.toThrow(JevApiError);
      const pair: RelationalLinkPairInput = {
        assumptionId: "asm-1",
        candidateDecisionId: "dec-1",
        assumptionStatement: "Depends on primary persistence",
        candidatePrompt: "Choose database",
        candidateSelectedOption: "PostgreSQL",
        sharedConceptTags: [],
      };
      await expect(evaluateRelationalLinksBatch([pair])).rejects.toThrow(JevApiError);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it.each<{
      scenario: string;
      corruptField: Record<string, unknown>;
    }>([
      { scenario: "missing evidenceGrounding", corruptField: { evidenceGrounding: undefined } },
      { scenario: "missing couplingLevel", corruptField: { couplingLevel: undefined } },
      { scenario: "missing rollbackCost", corruptField: { rollbackCost: undefined } },
      { scenario: "missing pAbstain", corruptField: { pAbstain: undefined } },
      { scenario: "out-of-domain couplingLevel (> 2)", corruptField: { couplingLevel: 2.4 } },
      { scenario: "out-of-domain rollbackCost (< 0)", corruptField: { rollbackCost: -0.1 } },
      {
        scenario: "out-of-domain noul probability (> 1)",
        corruptField: {
          optionViabilityNoul: {
            opt_alpha: 1.2,
            opt_beta: 0.1,
            opt_gamma: 0.1,
            opt_delta: 0.1,
          },
        },
      },
      {
        scenario: "invalid rubricLevelsK (< 2)",
        corruptField: { evidenceGrounding: 0, evidenceGroundingLevels: 1 },
      },
    ])(
      "fails closed with SYSTEM1_MALFORMED_RESPONSE on Pass 1 $scenario while keeping valid sibling decisions",
      async ({ corruptField }) => {
        process.env.JEV_API_KEY = "test-key-malformed";
        process.env.JEV_API_URL = "https://sys1.example.test/v1";

        const goodItem = buildDecisionItem(1);
        const badItem = buildDecisionItem(2);

        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              decisions: [
                buildValidPass1ResponseItem(goodItem.decisionId, buildNeutralOptions(4)),
                buildValidPass1ResponseItem(
                  badItem.decisionId,
                  buildNeutralOptions(4),
                  corruptField
                ),
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );

        const provider = createSystemOneProvider({
          primaryModelId: "google/gemini-decision-1",
        });
        const result = await provider.evaluateDecisionsPass1([goodItem, badItem]);

        expect(result.succeeded.map((s) => s.decisionId)).toEqual(["dec_01"]);
        expect(result.failedChunks).toHaveLength(1);
        expect(result.failedChunks[0]).toMatchObject({
          chunkIndex: 0,
          affectedIds: ["dec_02"],
          reason: "SYSTEM1_MALFORMED_RESPONSE",
        });
      }
    );

    it("fails closed with SYSTEM1_MALFORMED_RESPONSE on Pass 2 when equally_viable_user_preference probability is missing", async () => {
      process.env.JEV_API_KEY = "test-key-pass2-bad";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                decisionId: "dec_01",
                rawChoiceProbabilities: {
                  opt_alpha: 0.7,
                  opt_beta: 0.3,
                  // Missing equally_viable_user_preference
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });
      const res = await provider.evaluateComparativePass2([
        { item: buildDecisionItem(1), candidateOptionKeys: ["opt_alpha", "opt_beta"] },
      ]);

      expect(res.succeeded).toEqual([]);
      expect(res.failedChunks).toHaveLength(1);
      expect(res.failedChunks[0]).toMatchObject({
        affectedIds: ["dec_01"],
        reason: "SYSTEM1_MALFORMED_RESPONSE",
      });
    });

    it("sanitizes secrets, API keys, active vault plaintexts, and truncates JevApiError.responseBody to <= 1024 chars", async () => {
      await runWithEphemeralVaultScope(async () => {
        const vaultSecret = "ULTRA_CONFIDENTIAL_CLIENT_STRATEGY_9981";
        storeEphemeralVaultSection("doc-vault", "secret-sec", vaultSecret);

        const rawErrorPayload = {
          message: `Auth failed for Bearer eyJhbGciOiJIUzI1NiJ9.secretPayload.sig`,
          headers: `x-api-key: live_header_secret_42, Authorization: Basic dXNlcjpwYXNz`,
          leakedKey: `sk-liveprod9876543210abcdef`,
          providerKey: `jev_secret_9876543210`,
          context: `Upstream echoed ${vaultSecret}`,
          padding: "X".repeat(2000),
        };

        const err = new JevApiError("Upstream failure", 502, rawErrorPayload);
        const body = String(err.responseBody);

        expect(body.length).toBeLessThanOrEqual(ERROR_BODY_MAX_CHARS);
        expect(body.endsWith("...")).toBe(true);
        expect(body).toContain("Bearer [REDACTED]");
        expect(body).not.toContain("eyJhbGciOiJIUzI1NiJ9");
        expect(body).not.toContain("live_header_secret_42");
        expect(body).not.toContain("sk-liveprod9876543210abcdef");
        expect(body).not.toContain("jev_secret_9876543210");
        expect(body).not.toContain(vaultSecret);
        expect(body).toContain("[REDACTED_VAULT_CONTEXT]");

        // Direct sanitizeProviderErrorBody preserves short non-secret messages cleanly
        expect(sanitizeProviderErrorBody("Clean timeout message")).toBe("Clean timeout message");
      });
    });

    it("redacts active ephemeral vault plaintexts inside synthesizePostAdjudicationRationales", async () => {
      await runWithEphemeralVaultScope(async () => {
        const vaultPlaintext = "PROJECT_TITAN_SECRET_FORMULA";
        storeEphemeralVaultSection("doc-zk", "sec-1", vaultPlaintext);

        const item = buildDecisionItem(1, {
          options: [
            {
              optionKey: "opt_alpha",
              neutralSummary: `Deploy architecture protecting ${vaultPlaintext}`,
              technicalConstraints: [`Must isolate ${vaultPlaintext}`],
            },
            {
              optionKey: "opt_beta",
              neutralSummary: "Standard public tier",
              technicalConstraints: ["No enclave isolation"],
            },
            {
              optionKey: "opt_gamma",
              neutralSummary: "Hybrid tier",
              technicalConstraints: ["Partial isolation"],
            },
          ],
        });

        const rawClassification = classifyDecisionConformalAPS(
          {
            decisionId: item.decisionId,
            topicSlug: item.topicSlug,
            questionPrompt: item.questionPrompt,
            conceptTags: item.conceptTags,
            evidenceGrounding: 0.92,
            couplingLevel: 1.6,
            rollbackCost: 1.5,
            probabilities: {
              opt_alpha: 0.93,
              opt_beta: 0.04,
              opt_gamma: 0.02,
              insufficient_evidence: 0.01,
            },
            options: item.options,
          },
          { qHatCore05: 0.12, qHatPeriph20: 0.25 }
        );

        const synthesized = synthesizePostAdjudicationRationales(rawClassification, item);
        expect(synthesized.selectionRationale).not.toContain(vaultPlaintext);
        expect(synthesized.selectionRationale).toContain("[REDACTED_VAULT_CONTEXT]");
        for (const alt of synthesized.evaluatedAlternatives) {
          expect(alt.neutralSummary).not.toContain(vaultPlaintext);
          expect(alt.rationaleAndPremises).not.toContain(vaultPlaintext);
        }
      });
    });
  });

  describe("REQ-SYS1-05 & SRS-05 §3.4: Lazy Consumption Packers, Score Normalization & Shared Context Predicates", () => {
    it.each([
      [0, 5, 0],
      [1, 5, 0.25],
      [2, 5, 0.5],
      [3, 5, 0.75],
      [4, 5, 1.0],
      [0, 3, 0],
      [1, 3, 0.5],
      [2, 3, 1.0],
      [-0.25, 5, 0],
      [4.5, 5, 1.0],
    ])("normalizeScoreToUnitInterval(%d, K=%d) -> %d", (raw, k, expected) => {
      expect(normalizeScoreToUnitInterval(raw, k)).toBeCloseTo(expected, 10);
    });

    it.each([
      [2, 1],
      [2, 0],
      [2, -3],
      [2, 2.5],
      [Number.NaN, 5],
      [Number.POSITIVE_INFINITY, 5],
      [Number.NEGATIVE_INFINITY, 5],
    ])("normalizeScoreToUnitInterval(%s, K=%s) returns NaN fail-closed", (raw, k) => {
      expect(Number.isNaN(normalizeScoreToUnitInterval(raw, k))).toBe(true);
    });

    it("packs 11 Lazy Consumption questions, forwards activeNogoodPrinciples, and normalizes raw evidence_grounding score / (K - 1)", async () => {
      process.env.JEV_API_KEY = "test-key-pack";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      let capturedBody: {
        items: Array<{
          questions: Array<{ key: string; primitive: string; rubricLevelsK?: number }>;
          activeNogoodPrinciples?: string[];
          governingPriorDecisions?: Array<{ activeNogoodPrinciples?: string[] }>;
        }>;
      } | null = null;

      vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            decisions: [
              buildValidPass1ResponseItem("dec_01", buildNeutralOptions(4), {
                evidenceGrounding: 3,
                evidenceGroundingLevels: 5,
              }),
            ],
            usage: { inputTokens: 1200, cachedInputTokens: 200 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const item = buildDecisionItem(1, {
        activeNogoodPrinciples: ["SQLite forbidden under multi-region active-active replication"],
        governingPriorDecisions: [
          {
            decisionId: "dec_parent_01",
            topicSlug: "replication",
            selectedOptionKey: "active_active",
            selectionRationale: "Global multi-region write availability",
            isLoadBearing: true,
            activeNogoodPrinciples: ["Active-active requires distributed consensus"],
          },
        ],
      });

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });
      const result = await provider.evaluateDecisionsPass1([item]);

      expect(capturedBody).not.toBeNull();
      const sentItem = capturedBody!.items[0];
      expect(sentItem.questions).toHaveLength(11);
      expect(sentItem.questions.map((q) => q.key)).toEqual([
        "option_k_viable:opt_alpha",
        "option_k_viable:opt_beta",
        "option_k_viable:opt_gamma",
        "option_k_viable:opt_delta",
        "comparative_winner",
        "insufficient_evidence",
        "requires_user_preference",
        "has_conflicting_workspace_evidence",
        "coupling_level",
        "rollback_cost",
        "evidence_grounding",
      ]);
      expect(sentItem.activeNogoodPrinciples).toEqual([
        "SQLite forbidden under multi-region active-active replication",
      ]);
      expect(sentItem.governingPriorDecisions?.[0].activeNogoodPrinciples).toEqual([
        "Active-active requires distributed consensus",
      ]);

      expect(result.succeeded).toHaveLength(1);
      expect(result.succeeded[0].evidenceGrounding).toBeCloseTo(0.75, 10);
      expect(result.usage[0]).toMatchObject({
        modelId: "google/gemini-decision-1",
        inputTokens: 1200,
        cachedInputTokens: 200,
        outputTokens: 0,
        questionCount: 11,
      });
    });

    it("evaluates NODE4_RELATIONAL (chunked at 5 Qs/pair), POST_SETTLEMENT_VIABILITY (with pAbstain), and DRIFT_CHECK predicates over HTTP and fails closed on malformed fields", async () => {
      process.env.JEV_API_KEY = "test-key-shared";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";

      const observedModesAndCounts: Array<{ mode: string; targetCount: number }> = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          mode: string;
          targets: Array<{ id: string }>;
        };
        observedModesAndCounts.push({
          mode: body.mode,
          targetCount: body.targets.length,
        });

        if (body.mode === "NODE4_RELATIONAL") {
          return new Response(
            JSON.stringify({
              results: body.targets.map((t) => ({
                pairOrDecisionId: t.id,
                relationType: "DEPENDS_ON",
                relationConfidence: 0.92,
                justification: "Hard prerequisite verified",
                isIrreconcilableContradiction: 0.04,
                isHardPrerequisite: 0.91,
                isExplicitUserOverrideRequest: 0.01,
              })),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        if (body.mode === "POST_SETTLEMENT_VIABILITY") {
          return new Response(
            JSON.stringify({
              results: [
                {
                  pairOrDecisionId: "dec_valid",
                  selectedOptionRemainsValid: 0.9,
                  optionSpaceRemainsViable: 0.95,
                  pAbstain: 0.08,
                },
                {
                  pairOrDecisionId: "dec_missing_pabstain",
                  selectedOptionRemainsValid: 0.9,
                  optionSpaceRemainsViable: 0.95,
                  // Missing pAbstain -> must fail closed as SYSTEM1_MALFORMED_RESPONSE
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify({
            results: body.targets.map((t) => ({
              pairOrDecisionId: t.id,
              sectionEditInvalidatesDecision: 0.87,
            })),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });

      // 17 pairs * 5 predicates = 85 Qs > 80 -> deterministically splits into [16, 1]
      const pairs: RelationalLinkPairInput[] = Array.from({ length: 17 }, (_, i) => ({
        assumptionId: `asm_${i}`,
        candidateDecisionId: `dec_${i}`,
        assumptionStatement: `Requires baseline ${i}`,
        candidatePrompt: `Select engine ${i}`,
        candidateSelectedOption: "opt_alpha",
        sharedConceptTags: ["system_architecture"],
      }));
      const node4Res = await provider.evaluateSharedContextPredicates({
        mode: "NODE4_RELATIONAL",
        pairs,
      });
      expect(node4Res.results).toHaveLength(17);
      expect(node4Res.failedChunks).toEqual([]);
      expect(node4Res.usage.map((u) => u.questionCount)).toEqual([80, 5]);
      expect(node4Res.results[0].isHardPrerequisite).toBe(0.91);

      // POST_SETTLEMENT_VIABILITY validates pAbstain fail-closed
      const psvgRes = await provider.evaluateSharedContextPredicates({
        mode: "POST_SETTLEMENT_VIABILITY",
        viabilityTargets: [
          {
            decisionId: "dec_valid",
            selectedOptionKey: "opt_alpha",
            optionKeys: ["opt_alpha", "opt_beta"],
            updatedParentContext: "Parent migrated to PostgreSQL 17",
          },
          {
            decisionId: "dec_missing_pabstain",
            selectedOptionKey: "opt_alpha",
            optionKeys: ["opt_alpha", "opt_beta"],
            updatedParentContext: "Parent migrated to PostgreSQL 17",
          },
        ],
      });
      expect(psvgRes.results).toHaveLength(1);
      expect(psvgRes.results[0]).toMatchObject({
        pairOrDecisionId: "dec_valid",
        selectedOptionRemainsValid: 0.9,
        optionSpaceRemainsViable: 0.95,
        pAbstain: 0.08,
      });
      expect(psvgRes.failedChunks).toHaveLength(1);
      expect(psvgRes.failedChunks[0]).toMatchObject({
        affectedIds: ["dec_missing_pabstain"],
        reason: "SYSTEM1_MALFORMED_RESPONSE",
      });

      // DRIFT_CHECK packs 1 predicate per target
      const driftRes = await provider.evaluateSharedContextPredicates({
        mode: "DRIFT_CHECK",
        driftTargets: [
          {
            decisionId: "dec_drift_1",
            previousExcerptHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            currentExcerpt: "Updated storage architecture requirements",
          },
        ],
      });
      expect(driftRes.results).toHaveLength(1);
      expect(driftRes.results[0].sectionEditInvalidatesDecision).toBe(0.87);
      expect(driftRes.usage[0]).toMatchObject({ outputTokens: 0, questionCount: 1 });
      expect(observedModesAndCounts).toEqual([
        { mode: "NODE4_RELATIONAL", targetCount: 16 },
        { mode: "NODE4_RELATIONAL", targetCount: 1 },
        { mode: "POST_SETTLEMENT_VIABILITY", targetCount: 2 },
        { mode: "DRIFT_CHECK", targetCount: 1 },
      ]);
    });
  });

  describe("REQ-SYS1-06: Multi-Model Micro-Credit Aggregation", () => {
    it("sums multi-model input costs at $0 output and bills non-caching models (creditsPer1kCacheRead: null) on full inputTokens", () => {
      const usages: SystemOneModelUsage[] = [
        // google/gemini-decision-1: creditsPer1kInput = 0.10, creditsPer1kCacheRead = null
        // Even with cachedInputTokens = 400, must bill all 1000 inputTokens at 0.10 => 100,000 micro
        {
          modelId: "google/gemini-decision-1",
          inputTokens: 1000,
          cachedInputTokens: 400,
          outputTokens: 0,
          latencyMs: 180,
          questionCount: 11,
        },
        // fastino/glide: creditsPer1kInput = 0.15, creditsPer1kCacheRead = null => 2000 * 0.15 * 1000 = 300,000 micro
        {
          modelId: "fastino/glide",
          inputTokens: 2000,
          cachedInputTokens: 0,
          outputTokens: 0,
          latencyMs: 110,
          questionCount: 2,
        },
        // openai/gpt-6-luna-decisions: creditsPer1kInput = 0.20, creditsPer1kCacheRead = 0.05
        // uncached = 600 * 0.20 * 1000 = 120,000; cached = 400 * 0.05 * 1000 = 20,000 => 140,000 micro
        {
          modelId: "openai/gpt-6-luna-decisions",
          inputTokens: 1000,
          cachedInputTokens: 400,
          outputTokens: 0,
          latencyMs: 140,
          questionCount: 10,
        },
      ];

      expect(computeSystemOneMultiModelCostMicro(usages)).toBe(BigInt(540_000));
    });

    it("clamps uncachedInput at 0 when cachedInputTokens exceeds inputTokens on a cache-capable model and returns 0n for empty usage", () => {
      expect(computeSystemOneMultiModelCostMicro([])).toBe(BigInt(0));

      // microsoft/decision-1: input=0.10, cacheRead=0.02
      // cachedInputTokens(500) > inputTokens(300) => uncached=0, cached=500 * 0.02 * 1000 = 10,000 micro
      const cost = computeSystemOneMultiModelCostMicro([
        {
          modelId: "microsoft/decision-1",
          inputTokens: 300,
          cachedInputTokens: 500,
          outputTokens: 0,
          latencyMs: 90,
          questionCount: 5,
        },
      ]);
      expect(cost).toBe(BigInt(10_000));
    });
  });
});
