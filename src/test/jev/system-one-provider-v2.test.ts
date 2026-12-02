/**
 * Phase 7 Verification Suite: SystemOneProvider v2 Transport, Locale Routing,
 * Chunk Fault Isolation, Normalization & Multi-Model Metering (SRS-06 §5.1)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntimeContext } from "@/core/agent/engine/runner";
import { createInitialAgentGraphState } from "@/core/agent/state";
import { rawJevConformalScorerNode } from "@/core/agent/nodes/jev-scoring-nodes";
import type { IWorkspaceProvider } from "@/core/workspace/provider";
import {
  createCanonicalDecisionBatchSchema,
  type NeutralDecisionOptionInput,
} from "@/core/agent/schemas/decision-schemas";
import {
  computeSystemOneMultiModelCostMicro,
  createSystemOneProvider,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  DEGRADED_MAX_QUESTIONS_PER_REQUEST,
  ERROR_BODY_MAX_CHARS,
  HARD_MAX_CONCURRENCY,
  JevApiError,
  NOMINAL_MAX_QUESTIONS_PER_REQUEST,
  normalizeScoreToUnitInterval,
  synthesizePostAdjudicationRationales,
  trimEvidenceToProviderBudget,
  type GroundedDecisionEvaluationRequestItem,
  type GroundedWorkspaceEvidence,
} from "@/lib/jev/client";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
} from "@/lib/vault/ephemeral-memory-map";

function makeOptions(count: 3 | 4 = 4): NeutralDecisionOptionInput[] {
  const pool: NeutralDecisionOptionInput[] = [
    {
      optionKey: "opt_a",
      neutralSummary: "Primary relational cluster with serializable isolation",
      technicalConstraints: ["Requires schema migrations"],
    },
    {
      optionKey: "opt_b",
      neutralSummary: "Embedded single-writer SQLite engine",
      technicalConstraints: ["Single writer throughput ceiling"],
    },
    {
      optionKey: "opt_c",
      neutralSummary: "Distributed key-value store with eventual consistency",
      technicalConstraints: ["No relational joins"],
    },
    {
      optionKey: "opt_d",
      neutralSummary: "Append-only ledger with periodic compaction",
      technicalConstraints: ["Higher point-lookup latency"],
    },
  ];
  return pool.slice(0, count);
}

function makeDecisionItem(
  index: number,
  overrides: Partial<GroundedDecisionEvaluationRequestItem> = {},
): GroundedDecisionEvaluationRequestItem {
  return {
    decisionId: `dec_${String(index).padStart(2, "0")}`,
    topicSlug: `topic_${index}`,
    questionPrompt: `Select architectural option for subsystem ${index}`,
    conceptTags: ["system_architecture", "data_modeling"],
    options: makeOptions(4),
    dependsOnDecisionIds: [],
    affectedSections: [{ fileId: "doc-arch", headingSlug: `sec-${index}` }],
    ...overrides,
  };
}

function makePass1ResponseItem(
  decisionId: string,
  options: readonly NeutralDecisionOptionInput[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const optionViabilityNoul: Record<string, number> = {};
  const comparativeChoice: Record<string, number> = {};
  options.forEach((opt, i) => {
    optionViabilityNoul[opt.optionKey] = i === 0 ? 0.91 : 0.12;
    comparativeChoice[opt.optionKey] =
      i === 0 ? 0.85 : 0.15 / Math.max(1, options.length - 1);
  });

  return {
    decisionId,
    optionViabilityNoul,
    comparativeChoice,
    pAbstain: 0.04,
    requiresUserPreference: 0.08,
    hasConflictingWorkspaceEvidence: 0.05,
    couplingLevel: 1.4,
    couplingConfidence: 0.9,
    rollbackCost: 1.2,
    rollbackConfidence: 0.9,
    evidenceGrounding: 3,
    evidenceGroundingLevels: 5,
    evidenceGroundingConfidence: 0.92,
    ...overrides,
  };
}

function makeRuntimeContext(userId = "user-1", currentStepIndex = 1): AgentRuntimeContext {
  return {
    userId,
    workspaceId: "ws-1",
    threadId: "thread-1",
    turnId: "turn-1",
    permissionMode: "semi_auto",
    selectedSystem2ModelId: "google/gemini-3.8-flash",
    workspaceProvider: {} as IWorkspaceProvider,
    ephemeralVaultPayloads: new Map(),
    liveDocumentSnapshots: new Map(),
    emitSseEvent: () => {},
    abortSignal: new AbortController().signal,
    currentStepIndex,
  };
}

describe("SRS-06 §5.1: SystemOneProvider Transport, Locale Routing & Chunk Isolation", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.JEV_API_KEY = "test-sys1-key";
    process.env.JEV_API_URL = "https://sys1.example.test/v1";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("1. Schema Preservation, Deterministic Chunking & Fault Isolation (REQ-SYS1-04)", () => {
    it("accepts a 12-decision batch in createCanonicalDecisionBatchSchema", () => {
      const items = Array.from({ length: 12 }, (_, i) => makeDecisionItem(i + 1));
      const parsed = createCanonicalDecisionBatchSchema().parse({ items });
      expect(parsed.items).toHaveLength(12);
    });

    it("partitions 12 decisions into [7, 5] nominally and [2, 2, 2, 2, 2, 2] under Gate #3 degradation", async () => {
      const observedNominalSizes: number[] = [];
      const observedNominalQs: number[] = [];
      const observedDegradedSizes: number[] = [];
      const observedDegradedQs: number[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string; questions: unknown[] }>;
        };
        const isDegradedPhase = provider.getActiveMaxQuestionsPerRequest() === DEGRADED_MAX_QUESTIONS_PER_REQUEST;
        const qCount = body.items.reduce((sum, item) => sum + item.questions.length, 0);

        if (isDegradedPhase) {
          observedDegradedSizes.push(body.items.length);
          observedDegradedQs.push(qCount);
        } else {
          observedNominalSizes.push(body.items.length);
          observedNominalQs.push(qCount);
        }

        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              makePass1ResponseItem(item.decisionId, makeOptions(4)),
            ),
            usage: { inputTokens: body.items.length * 400, cachedInputTokens: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "typesafe/jev-1.13",
      });
      const batch = Array.from({ length: 12 }, (_, i) => makeDecisionItem(i + 1));

      const nominalRes = await provider.evaluateDecisionsPass1(batch);
      expect(observedNominalSizes).toEqual([7, 5]);
      expect(observedNominalQs).toEqual([77, 55]);
      expect(
        observedNominalQs.every((q) => q <= NOMINAL_MAX_QUESTIONS_PER_REQUEST),
      ).toBe(true);
      expect(nominalRes.succeeded).toHaveLength(12);
      expect(nominalRes.failedChunks).toEqual([]);

      provider.setEmpiricalEceDegraded(true);
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(
        DEGRADED_MAX_QUESTIONS_PER_REQUEST,
      );

      const degradedRes = await provider.evaluateDecisionsPass1(batch);
      expect(observedDegradedSizes).toEqual([2, 2, 2, 2, 2, 2]);
      expect(observedDegradedQs).toEqual([22, 22, 22, 22, 22, 22]);
      expect(
        observedDegradedQs.every((q) => q <= DEGRADED_MAX_QUESTIONS_PER_REQUEST),
      ).toBe(true);
      expect(degradedRes.succeeded).toHaveLength(12);
      expect(degradedRes.failedChunks).toEqual([]);
    });

    it("caps in-flight concurrent chunk requests at HARD_MAX_CONCURRENCY <= 3", async () => {
      let activeRequests = 0;
      let peakConcurrency = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        activeRequests += 1;
        peakConcurrency = Math.max(peakConcurrency, activeRequests);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeRequests -= 1;

        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string }>;
        };
        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              makePass1ResponseItem(item.decisionId, makeOptions(4)),
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
        maxConcurrency: 10,
      });
      provider.setEmpiricalEceDegraded(true); // 12 items -> 6 chunks

      const batch = Array.from({ length: 12 }, (_, i) => makeDecisionItem(i + 1));
      const res = await provider.evaluateDecisionsPass1(batch);

      expect(res.succeeded).toHaveLength(12);
      expect(peakConcurrency).toBeLessThanOrEqual(HARD_MAX_CONCURRENCY);
      expect(peakConcurrency).toBeGreaterThan(1);
    });

    it("isolates HTTP 503 on chunk 2 of [7, 5] via Promise.allSettled so chunk 1 succeeds and only chunk 2 fails closed", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ decisionId: string }>;
        };
        if (body.items.length === 5) {
          return new Response("upstream service unavailable", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              makePass1ResponseItem(item.decisionId, makeOptions(4)),
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "typesafe/jev-1.13",
      });
      const batch = Array.from({ length: 12 }, (_, i) => makeDecisionItem(i + 1));
      const res = await provider.evaluateDecisionsPass1(batch);

      expect(res.succeeded).toHaveLength(7);
      expect(res.succeeded.map((s) => s.decisionId)).toEqual(
        batch.slice(0, 7).map((d) => d.decisionId),
      );
      expect(res.failedChunks).toHaveLength(1);
      expect(res.failedChunks[0]?.reason).toBe("SYSTEM1_CHUNK_TRANSPORT_FAILURE");
      expect(res.failedChunks[0]?.affectedIds).toEqual(
        batch.slice(7, 12).map((d) => d.decisionId),
      );
    });
  });

  describe("2. Normalization, Zero Optimistic Defaults, NODE_ENV Guard & Redaction (REQ-SYS1-03, REQ-SYS1-05)", () => {
    it.each([
      { raw: 0, k: 5, expected: 0 },
      { raw: 1, k: 5, expected: 0.25 },
      { raw: 2, k: 5, expected: 0.5 },
      { raw: 3, k: 5, expected: 0.75 },
      { raw: 4, k: 5, expected: 1.0 },
      { raw: -0.5, k: 5, expected: 0 },
      { raw: 6, k: 5, expected: 1.0 },
    ])(
      "normalizeScoreToUnitInterval($raw, $k) returns $expected",
      ({ raw, k, expected }) => {
        expect(normalizeScoreToUnitInterval(raw, k)).toBe(expected);
      },
    );

    it.each([
      { raw: Number.NaN, k: 5 },
      { raw: Number.POSITIVE_INFINITY, k: 5 },
      { raw: 2, k: 1 },
      { raw: 2, k: 0 },
    ])(
      "normalizeScoreToUnitInterval($raw, $k) returns NaN on invalid input or K < 2",
      ({ raw, k }) => {
        expect(Number.isNaN(normalizeScoreToUnitInterval(raw, k))).toBe(true);
      },
    );

    it.each([
      "evidenceGrounding",
      "couplingLevel",
      "rollbackCost",
      "pAbstain",
    ] as const)(
      "fails closed with SYSTEM1_MALFORMED_RESPONSE when required field '%s' is missing (zero optimistic defaults)",
      async (missingField) => {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              decisions: [
                (() => {
                  const item = makePass1ResponseItem("dec_01", makeOptions(4));
                  delete item[missingField];
                  return item;
                })(),
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );

        const provider = createSystemOneProvider({
          primaryModelId: "google/gemini-decision-1",
        });
        const res = await provider.evaluateDecisionsPass1([makeDecisionItem(1)]);

        expect(res.succeeded).toEqual([]);
        expect(res.failedChunks).toHaveLength(1);
        expect(res.failedChunks[0]?.reason).toBe("SYSTEM1_MALFORMED_RESPONSE");
        expect(res.failedChunks[0]?.affectedIds).toEqual(["dec_01"]);
      },
    );

    it("fails closed with SYSTEM1_CREDENTIALS_UNCONFIGURED when NODE_ENV !== 'test' and credentials are unset", async () => {
      process.env.NODE_ENV = "production";
      delete process.env.JEV_API_KEY;
      delete process.env.GOOGLE_AI_API_KEY;
      delete process.env.GEMINI_API_KEY;

      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });

      const res = await provider.evaluateDecisionsPass1([makeDecisionItem(1)]);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res.succeeded).toEqual([]);
      expect(res.failedChunks).toHaveLength(1);
      expect(res.failedChunks[0]?.reason).toBe("SYSTEM1_CREDENTIALS_UNCONFIGURED");
    });

    it("redacts Bearer tokens, x-api-key, and ephemeral vault plaintexts and truncates JevApiError.responseBody to <= 1,024 chars", async () => {
      const vaultSecret = "SECRET_VAULT_TOKEN_9911";
      const longNoise = "x".repeat(1500);

      await runWithEphemeralVaultScope(() => {
        storeEphemeralVaultSection("f-sec", "sec-1", vaultSecret);
        const rawBody = `Authorization: Bearer super-secret-jwt-123 x-api-key: key-999 ${vaultSecret} ${longNoise}`;
        const err = new JevApiError("Upstream error", 502, rawBody);
        const bodyStr = String(err.responseBody ?? "");

        expect(bodyStr.length).toBeLessThanOrEqual(ERROR_BODY_MAX_CHARS);
        expect(bodyStr).not.toContain("super-secret-jwt-123");
        expect(bodyStr).not.toContain("key-999");
        expect(bodyStr).not.toContain(vaultSecret);
      });
    });
  });

  describe("3. Arabic/RTL Routing, Tier-2 Fallback, Multi-Model Cost & Rescore Neutrality (REQ-SYS1-02, REQ-SYS1-05..06)", () => {
    it("routes Arabic/RTL prompts or workspace excerpts to google/gemini-decision-1 by default", async () => {
      let capturedModelId = "";
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          model: string;
          items: Array<{ decisionId: string }>;
        };
        capturedModelId = body.model;
        return new Response(
          JSON.stringify({
            decisions: body.items.map((item) =>
              makePass1ResponseItem(item.decisionId, makeOptions(4)),
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const provider = createSystemOneProvider({
        primaryModelId: "typesafe/jev-1.13",
      });

      const arabicItem = makeDecisionItem(1, {
        questionPrompt: "اختيار قاعدة البيانات المناسبة للنظام",
      });
      const locale = provider.resolveEffectiveLocale([arabicItem]);
      expect(locale === "ar" || locale === "mixed").toBe(true);

      const res = await provider.evaluateDecisionsPass1([arabicItem]);
      expect(capturedModelId).toBe(DEFAULT_ARABIC_PRIMARY_MODEL);
      expect(res.succeeded[0]?.evaluatedByModelId).toBe(
        DEFAULT_ARABIC_PRIMARY_MODEL,
      );
    });

    it.each<null | undefined>([null, undefined])(
      "executes evaluateComparativePass2 on primaryModelId when tier2ModelId is %s",
      async (tier2ModelId) => {
        const requestedModels: string[] = [];
        vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            model: string;
            items: Array<{ decisionId: string }>;
          };
          requestedModels.push(body.model);
          return new Response(
            JSON.stringify({
              items: body.items.map((item) => ({
                decisionId: item.decisionId,
                rawChoiceProbabilities: {
                  opt_a: 0.72,
                  opt_b: 0.24,
                  equally_viable_user_preference: 0.04,
                },
              })),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        });

        const provider = createSystemOneProvider({
          primaryModelId: "google/gemini-decision-1",
          tier2ModelId,
        });

        const pass2Res = await provider.evaluateComparativePass2([
          {
            item: makeDecisionItem(1),
            candidateOptionKeys: ["opt_a", "opt_b"],
          },
        ]);

        expect(requestedModels).toEqual(["google/gemini-decision-1"]);
        expect(pass2Res.succeeded).toHaveLength(1);
        expect(pass2Res.succeeded[0]?.evaluatedByModelId).toBe(
          "google/gemini-decision-1",
        );
        expect(pass2Res.failedChunks).toEqual([]);
      },
    );

    it("sums multi-model input costs with $0 output cost and creditsPer1kCacheRead === null safety", () => {
      const costMicro = computeSystemOneMultiModelCostMicro([
        {
          modelId: "google/gemini-decision-1", // creditsPer1kInput: 0.1, creditsPer1kCacheRead: null
          inputTokens: 2000,
          cachedInputTokens: 1000, // ignored safely because creditsPer1kCacheRead === null
          outputTokens: 0,
          latencyMs: 120,
          questionCount: 11,
        },
        {
          modelId: "fastino/glide", // creditsPer1kInput: 0.15
          inputTokens: 1000,
          cachedInputTokens: 0,
          outputTokens: 0,
          latencyMs: 95,
          questionCount: 3,
        },
      ]);

      // 2000 * (0.1 / 1000) * 1_000_000 = 200_000 micro + 1000 * (0.15 / 1000) * 1_000_000 = 150_000 micro
      expect(costMicro).toBe(BigInt(350_000));
    });

    it("trims workspaceEvidence by evidenceKind priority without dropping governingPriorDecisions", () => {
      const evidence: GroundedWorkspaceEvidence[] = [
        {
          fileId: "f1",
          headingSlug: "stub",
          excerpt: "S".repeat(5000),
          evidenceKind: "heading_stub",
        },
        {
          fileId: "f2",
          headingSlug: "body",
          excerpt: "B".repeat(400),
          evidenceKind: "section_body",
        },
      ];

      const trimmed = trimEvidenceToProviderBudget(evidence, 4000, 3500);
      const bodyItem = trimmed.find((e) => e.fileId === "f2");
      const stubItem = trimmed.find((e) => e.fileId === "f1");
      expect(bodyItem?.excerpt).toBe("B".repeat(400));
      expect((stubItem?.excerpt.length ?? 0) < 5000).toBe(true);
    });

    it("strips rationaleAndPremises during RESCORE_EXISTING_OPTIONS and redacts vault plaintexts in synthesized rationales", async () => {
      const capturedBodies: unknown[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        capturedBodies.push(parsed);
        return new Response(
          JSON.stringify({
            decisions: [makePass1ResponseItem("dec_stale", makeOptions(3))],
            usage: { inputTokens: 800, cachedInputTokens: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const baseState = createInitialAgentGraphState({
        user_request: {
          prompt: "Rescore stale decision",
          workspaceId: "ws-1",
          turnId: "turn-1",
          targetFileIds: [],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
      });

      const state = {
        ...baseState,
        master_ledger: {
          dec_stale: {
            decisionId: "dec_stale",
            topicSlug: "storage_engine",
            questionPrompt: "Select storage engine",
            conceptTags: ["data_modeling"],
            selectedOptionKey: "opt_a",
            selectionRationale: "Prior rationale",
            runnerUpOptionKey: "opt_b",
            evaluatedAlternatives: [
              {
                optionKey: "opt_a",
                neutralSummary: "Primary SQL",
                technicalConstraints: ["ACID"],
                rationaleAndPremises: "OLD_SECRET_PREMISE_MUST_BE_STRIPPED",
              },
              {
                optionKey: "opt_b",
                neutralSummary: "SQLite",
                technicalConstraints: ["Single writer"],
                rationaleAndPremises: "OLD_PREMISE_B",
              },
              {
                optionKey: "opt_c",
                neutralSummary: "KV Store",
                technicalConstraints: ["Eventual"],
                rationaleAndPremises: "OLD_PREMISE_C",
              },
            ],
            status: "APPROVED_DIRECT" as const,
            lifecycleStatus: "STALE" as const,
            impactTier: "PERIPHERAL" as const,
            isLoadBearing: false,
            dependsOn: [],
            dependedBy: [],
            affectedSections: [{ fileId: "f1", headingSlug: "s1" }],
            provenance: "SYSTEM1_PRIMARY_DIRECT" as const,
          },
        },
        assumptions: [
          {
            assumptionId: "dec_stale",
            topicSlug: "storage_engine",
            statement: "Rescore storage engine",
            conceptTags: ["data_modeling"],
            affectedSections: [{ fileId: "f1", headingSlug: "s1" }],
            dependsOn: [],
            revalidationOrigin: "ATMS_STALE_RESCORE" as const,
            rescoreMode: "RESCORE_EXISTING_OPTIONS" as const,
          },
        ],
      };

      await rawJevConformalScorerNode(state, makeRuntimeContext("user-1", 1));

      expect(JSON.stringify(capturedBodies)).not.toContain(
        "OLD_SECRET_PREMISE_MUST_BE_STRIPPED",
      );

      await runWithEphemeralVaultScope(() => {
        storeEphemeralVaultSection("f-rat", "v1", "VAULT_PLAINTEXT_XYZ");
        const reqItem = makeDecisionItem(1, {
          options: [
            {
              optionKey: "opt_a",
              neutralSummary: "Use SQL with VAULT_PLAINTEXT_XYZ",
              technicalConstraints: ["ACID"],
            },
            ...makeOptions(3).slice(1),
          ],
        });
        const synthesized = synthesizePostAdjudicationRationales(
          {
            decisionId: "dec_01",
            status: "APPROVED_DIRECT",
            selectedOptionKey: "opt_a",
            runnerUpOptionKey: "opt_b",
            selectionRationale: "Initial",
            evaluatedAlternatives: [
              {
                optionKey: "opt_a",
                neutralSummary: "Use SQL with VAULT_PLAINTEXT_XYZ",
                technicalConstraints: ["ACID"],
                rationaleAndPremises: "Selected primary",
              },
            ],
            conformalRiskTier: "MODERATE_10",
            dominanceMargin: 0.45,
            evidenceGrounding: 0.9,
            provenance: "SYSTEM1_PRIMARY_DIRECT",
          },
          reqItem,
        );
        expect(synthesized.selectionRationale).not.toContain(
          "VAULT_PLAINTEXT_XYZ",
        );
      });
    });
  });
});
