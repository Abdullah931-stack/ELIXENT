/**
 * Test Suite: Offline Paired Calibration Governance, Dual-Layer userId Drift Monitor,
 * Sybil Isolation, Anti-Ratchet Decay & Silent Auxiliary Telemetry (Phase 4 Wave 4.1 — SRS-06 §4)
 *
 * Verifies:
 * - REQ-CAL-01: Retired calibrationPriors in models.config.json & derivation.ts, unidirectional
 *               dependency invariant, and fail-closed monotonic validateOfflineCalibrationTable
 * - REQ-CAL-02: Purified drift observation ingestion (COUT_COVERAGE_MISS, MODEL_ASSESSMENT_ERROR,
 *               CLEAN_IN_COUT_HITL)
 * - REQ-CAL-03: Dual-layer userId-bound drift monitor (Global N=100, min=20, Sybil cap <= 5/user;
 *               Local N=50, min=20, zero cross-user contagion), Anti-Ratchet decay, Redis hydration/fallback
 * - REQ-CAL-04: Silent Auxiliary Drift Telemetry (HITL_RESOLUTION & NODE5_BATCH_OUTCOME) with
 *               strict zero auto-tightening interference
 * - REQ-CAL-05..06: Gate #4 persistence alerts (ceiling cap at 0.12) & Gate #6 locale partitions
 */

import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import modelsConfig from "@/config/models.config.json";
import { REDIS_KEYS } from "@/lib/metering/constants";
import { getModelRegistryEntry } from "@/lib/metering/derivation";
import {
  CalibrationStore,
  computeEffectiveDelta,
  computeLayerDelta,
  validateOfflineCalibrationTable,
  AUXILIARY_COUT_MISS_THRESHOLD,
  AUXILIARY_TELEMETRY_MIN_SAMPLES,
  AUXILIARY_UNRESOLVED_RATE_THRESHOLD,
  DRIFT_LCB_Z_SCORE,
  DRIFT_MAX_DELTA,
  DRIFT_TIGHTENING_GAIN,
  GATE4_ERROR_RATE_THRESHOLD,
  GLOBAL_DRIFT_MIN_ACTIVATION_COUNT,
  GLOBAL_DRIFT_WINDOW_SIZE,
  GLOBAL_SYBIL_MAX_EVENTS_PER_USER,
  NOMINAL_TARGET_ERROR_RATE,
  USER_DRIFT_MIN_ACTIVATION_COUNT,
  USER_DRIFT_WINDOW_SIZE,
  type LocaleCalibrationPartition,
  type ModelOfflineCalibrationTable,
  type PurifiedDriftObservation,
} from "@/lib/jev/calibration-store";

function createPartition(
  overrides: Partial<LocaleCalibrationPartition> = {}
): LocaleCalibrationPartition {
  return {
    sampleSizePass1: 250,
    arabicShareRatio: 0.36,
    sampleSizePass2: 220,
    tiers: {
      STRICT_05: { qHatPlus: 0.30, qHatMinus: 0.36, tauInMin: 0.72 },
      MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
      RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.20, tauInMin: 0.86 },
    },
    qHatApsCond: 0.26,
    enablePass2StrictAutoApproval: false,
    calibratedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

function createValidTable(
  overrides: Partial<ModelOfflineCalibrationTable> = {}
): ModelOfflineCalibrationTable {
  return {
    modelId: "test/calibrated-model",
    unified: createPartition(),
    ...overrides,
  };
}

function makeDriftObservation(
  overrides: Partial<PurifiedDriftObservation> = {}
): PurifiedDriftObservation {
  return {
    modelId: "google/gemini-decision-1",
    userId: "user-alpha",
    decisionId: "dec-1",
    eventKind: "MODEL_ASSESSMENT_ERROR",
    isError: true,
    timestampMs: 1_760_000_000_000,
    ...overrides,
  };
}

describe("CalibrationStore v2: Offline Governance, Dual-Layer Drift & Auxiliary Telemetry (SRS-06 §4)", () => {
  const originalEnv = { ...process.env };
  let store: CalibrationStore;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.UPSTASH_REDIS_REST_URL = "https://placeholder-redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "placeholder-token";
    store = new CalibrationStore();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("REQ-CAL-01: Registry Retirement of calibrationPriors & Monotonic Offline Calibration Validation", () => {
    it("confirms zero calibrationPriors entries remain in models.config.json and derivation.ts keeps unidirectional dependency", () => {
      const models = modelsConfig.models as Record<string, Record<string, unknown>>;
      const singlePassIds = [
        "google/gemini-decision-1",
        "openai/gpt-6-luna-decisions",
        "microsoft/decision-1",
        "typesafe/jev-1.13",
        "fastino/glide",
      ];

      for (const [modelId, rawEntry] of Object.entries(models)) {
        expect(
          "calibrationPriors" in rawEntry,
          `legacy calibrationPriors must be removed from ${modelId}`
        ).toBe(false);
      }

      for (const modelId of singlePassIds) {
        const entry = getModelRegistryEntry(modelId);
        expect(entry.offlineCalibration).toBeTruthy();
        expect(() =>
          validateOfflineCalibrationTable(entry.offlineCalibration!)
        ).not.toThrow();
        expect(entry.offlineCalibration!.unified.sampleSizePass1).toBeGreaterThanOrEqual(200);
        expect(entry.offlineCalibration!.unified.sampleSizePass2).toBeGreaterThanOrEqual(200);
        expect(entry.offlineCalibration!.unified.arabicShareRatio).toBeGreaterThanOrEqual(0.3);
        expect(entry.offlineCalibration!.unified.enablePass2StrictAutoApproval).toBe(false);
      }

      const derivationSrc = fs.readFileSync(
        path.join(process.cwd(), "src/lib/metering/derivation.ts"),
        "utf8"
      );
      expect(derivationSrc).not.toContain("calibrationPriors");
      expect(derivationSrc).not.toMatch(/from\s+["'].*calibration-store/);
    });

    it.each<{ scenario: string; table: ModelOfflineCalibrationTable; expectedError: RegExp }>([
      {
        scenario: "inverted qHatPlus (STRICT_05 < MODERATE_10)",
        table: createValidTable({
          unified: createPartition({
            tiers: {
              STRICT_05: { qHatPlus: 0.18, qHatMinus: 0.36, tauInMin: 0.72 },
              MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
              RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.20, tauInMin: 0.86 },
            },
          }),
        }),
        expectedError: /qHatPlus must satisfy STRICT_05 >= MODERATE_10 >= RELAXED_20/,
      },
      {
        scenario: "inverted qHatPlus (MODERATE_10 < RELAXED_20, legacy inversion pattern)",
        table: createValidTable({
          unified: createPartition({
            tiers: {
              STRICT_05: { qHatPlus: 0.30, qHatMinus: 0.36, tauInMin: 0.72 },
              MODERATE_10: { qHatPlus: 0.08, qHatMinus: 0.28, tauInMin: 0.78 },
              RELAXED_20: { qHatPlus: 0.22, qHatMinus: 0.20, tauInMin: 0.86 },
            },
          }),
        }),
        expectedError: /qHatPlus must satisfy STRICT_05 >= MODERATE_10 >= RELAXED_20/,
      },
      {
        scenario: "inverted qHatMinus (STRICT_05 < MODERATE_10)",
        table: createValidTable({
          unified: createPartition({
            tiers: {
              STRICT_05: { qHatPlus: 0.30, qHatMinus: 0.20, tauInMin: 0.72 },
              MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
              RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.18, tauInMin: 0.86 },
            },
          }),
        }),
        expectedError: /qHatMinus must satisfy STRICT_05 >= MODERATE_10 >= RELAXED_20/,
      },
      {
        scenario: "qHatApsCond below 0",
        table: createValidTable({
          unified: createPartition({ qHatApsCond: -0.01 }),
        }),
        expectedError: /qHatApsCond.*must be within \[0, 1\.0\]/,
      },
      {
        scenario: "qHatApsCond above 1.0",
        table: createValidTable({
          unified: createPartition({ qHatApsCond: 1.05 }),
        }),
        expectedError: /qHatApsCond.*must be within \[0, 1\.0\]/,
      },
      {
        scenario: "non-finite quantile value (NaN)",
        table: createValidTable({
          unified: createPartition({
            tiers: {
              STRICT_05: { qHatPlus: Number.NaN, qHatMinus: 0.36, tauInMin: 0.72 },
              MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
              RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.20, tauInMin: 0.86 },
            },
          }),
        }),
        expectedError: /expected finite number/,
      },
      {
        scenario: "monotonicity violation inside localePartitions.ar",
        table: createValidTable({
          localePartitions: {
            en: createPartition(),
            ar: createPartition({
              tiers: {
                STRICT_05: { qHatPlus: 0.10, qHatMinus: 0.36, tauInMin: 0.72 },
                MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
                RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.20, tauInMin: 0.86 },
              },
            }),
          },
        }),
        expectedError: /localePartitions\.ar.*qHatPlus/,
      },
    ])(
      "validateOfflineCalibrationTable rejects $scenario fail-closed",
      ({ table, expectedError }) => {
        expect(() => store.validateOfflineCalibrationTable(table)).toThrow(expectedError);
      }
    );
  });

  describe("REQ-CAL-01 & Gate #6: Offline Quantiles & Per-Locale Partition Lookup", () => {
    it("falls back to unified partition when localePartitions is absent and throws fail-closed for streaming or unregistered models", () => {
      const en = store.getOfflineQuantiles("google/gemini-decision-1", "en");
      const ar = store.getOfflineQuantiles("google/gemini-decision-1", "ar");
      const mixed = store.getOfflineQuantiles("google/gemini-decision-1", "mixed");

      expect(en.tiers.STRICT_05.qHatPlus).toBe(0.30);
      expect(ar.tiers.STRICT_05.qHatPlus).toBe(0.30);
      expect(mixed.tiers.STRICT_05.qHatPlus).toBe(0.30);
      expect(en.crossPrimitiveJaggednessDowngraded).toBe(false);

      expect(() => store.getOfflineQuantiles("google/gemini-4-argon", "en")).toThrow(
        /Offline calibration table not found/
      );
      expect(() => store.getOfflineQuantiles("nonexistent/model", "ar")).toThrow(
        /Offline calibration table not found/
      );
    });

    it("selects localePartitions.ar for ar/mixed and localePartitions.en for en when Gate #6 partition is configured", () => {
      const modelsMap = modelsConfig.models as Record<string, unknown>;
      const syntheticId = "test/gate6-partitioned-model";
      const enPartition = createPartition({
        tiers: {
          STRICT_05: { qHatPlus: 0.26, qHatMinus: 0.32, tauInMin: 0.75 },
          MODERATE_10: { qHatPlus: 0.20, qHatMinus: 0.25, tauInMin: 0.80 },
          RELAXED_20: { qHatPlus: 0.12, qHatMinus: 0.18, tauInMin: 0.88 },
        },
        qHatApsCond: 0.22,
      });
      const arPartition = createPartition({
        tiers: {
          STRICT_05: { qHatPlus: 0.34, qHatMinus: 0.40, tauInMin: 0.68 },
          MODERATE_10: { qHatPlus: 0.27, qHatMinus: 0.33, tauInMin: 0.74 },
          RELAXED_20: { qHatPlus: 0.19, qHatMinus: 0.25, tauInMin: 0.82 },
        },
        qHatApsCond: 0.31,
      });

      modelsMap[syntheticId] = {
        modelId: syntheticId,
        executionMode: "SINGLE_PASS_DECISION",
        V: 0,
        creditsPer1kInput: 0.1,
        creditsPer1kCacheRead: null,
        creditsPer1kOutput: 0,
        offlineCalibration: {
          modelId: syntheticId,
          unified: createPartition(),
          localePartitions: { en: enPartition, ar: arPartition },
          crossPrimitiveJaggednessDowngraded: true,
        },
      };

      try {
        const resEn = store.getOfflineQuantiles(syntheticId, "en");
        const resAr = store.getOfflineQuantiles(syntheticId, "ar");
        const resMixed = store.getOfflineQuantiles(syntheticId, "mixed");

        expect(resEn.tiers.STRICT_05.qHatPlus).toBe(0.26);
        expect(resEn.qHatApsCond).toBe(0.22);
        expect(resEn.crossPrimitiveJaggednessDowngraded).toBe(true);

        expect(resAr.tiers.STRICT_05.qHatPlus).toBe(0.34);
        expect(resAr.qHatApsCond).toBe(0.31);
        expect(resAr.crossPrimitiveJaggednessDowngraded).toBe(true);

        expect(resMixed.tiers.STRICT_05.qHatPlus).toBe(0.34);
        expect(resMixed.qHatApsCond).toBe(0.31);
      } finally {
        delete modelsMap[syntheticId];
      }
    });
  });

  describe("REQ-CAL-02 & REQ-CAL-03: Dual-Layer userId Drift Monitor, Sybil Cap & Anti-Ratchet Decay", () => {
    it("computes exact one-sided 90% LCB tightening delta and caps deltaEff at DRIFT_MAX_DELTA (0.12)", () => {
      const belowFloor = Array.from({ length: 19 }, () => ({ isError: true }));
      expect(computeLayerDelta(belowFloor, 20)).toEqual({
        delta: 0,
        errorRate: 0,
        lowerConfidenceBound: 0,
        sampleCount: 19,
      });

      // 4 errors out of 20 => e=0.20, se=sqrt(0.2*0.8/20), lcb=e - 1.28*se
      const mixed20 = [
        ...Array.from({ length: 4 }, () => ({ isError: true })),
        ...Array.from({ length: 16 }, () => ({ isError: false })),
      ];
      const expectedSe = Math.sqrt((0.2 * 0.8) / 20);
      const expectedLcb = Math.max(0, 0.2 - DRIFT_LCB_Z_SCORE * expectedSe);
      const expectedDelta = Math.min(
        DRIFT_MAX_DELTA,
        Math.max(0, expectedLcb - NOMINAL_TARGET_ERROR_RATE) * DRIFT_TIGHTENING_GAIN
      );

      const res = computeLayerDelta(mixed20, 20);
      expect(res.sampleCount).toBe(20);
      expect(res.errorRate).toBeCloseTo(0.2, 10);
      expect(res.lowerConfidenceBound).toBeCloseTo(expectedLcb, 10);
      expect(res.delta).toBeCloseTo(expectedDelta, 10);

      expect(computeEffectiveDelta(0.04, 0.09)).toBe(0.09);
      expect(computeEffectiveDelta(0.25, 0.05)).toBe(DRIFT_MAX_DELTA);
      expect(computeEffectiveDelta(-0.1, -0.2)).toBe(0);
    });

    it("closes cold-start 5/5 Sybil saturation: 50 consecutive errors from 1 attacker yields globalSampleCount=5 (<20) and deltaGlobal=0", async () => {
      const modelId = "google/gemini-decision-1";
      for (let i = 0; i < 50; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId: "sybil-attacker",
            decisionId: `dec-sybil-${i}`,
            eventKind: "MODEL_ASSESSMENT_ERROR",
            isError: true,
            timestampMs: 1_760_000_000_000 + i * 1000,
          })
        );
      }

      const attackerDelta = await store.getEffectiveDriftDelta(modelId, "sybil-attacker");
      expect(attackerDelta.globalSampleCount).toBe(GLOBAL_SYBIL_MAX_EVENTS_PER_USER);
      expect(attackerDelta.globalSampleCount).toBeLessThan(GLOBAL_DRIFT_MIN_ACTIVATION_COUNT);
      expect(attackerDelta.deltaGlobal).toBe(0);
      expect(attackerDelta.userSampleCount).toBe(USER_DRIFT_WINDOW_SIZE);
      expect(attackerDelta.deltaUser).toBe(DRIFT_MAX_DELTA);
      expect(attackerDelta.deltaEff).toBe(DRIFT_MAX_DELTA);

      const honestDelta = await store.getEffectiveDriftDelta(modelId, "honest-user");
      expect(honestDelta.globalSampleCount).toBe(GLOBAL_SYBIL_MAX_EVENTS_PER_USER);
      expect(honestDelta.deltaGlobal).toBe(0);
      expect(honestDelta.deltaUser).toBe(0);
      expect(honestDelta.deltaEff).toBe(0);
    });

    it("caps single-user global influence at <= 5% of N=100 without evicting other honest users' observations", async () => {
      const modelId = "google/gemini-decision-1";

      // Seed N=100 global observations across 20 honest users (5 each, 4% baseline error rate = 4 errors)
      for (let u = 0; u < 20; u++) {
        for (let e = 0; e < 5; e++) {
          const isBaselineError = u < 4 && e === 0;
          await store.recordDriftObservation(
            makeDriftObservation({
              modelId,
              userId: `honest-${u}`,
              decisionId: `dec-h-${u}-${e}`,
              eventKind: isBaselineError ? "COUT_COVERAGE_MISS" : "CLEAN_IN_COUT_HITL",
              isError: isBaselineError,
              timestampMs: 1_760_000_000_000 + (u * 5 + e) * 1000,
            })
          );
        }
      }

      // Attacker floods 50 consecutive errors: only first 5 can enter global window;
      // the remaining 45 replace only the attacker's own oldest slot, protecting the 95 honest slots.
      for (let i = 0; i < 50; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId: "sybil-flood",
            decisionId: `dec-flood-${i}`,
            eventKind: "MODEL_ASSESSMENT_ERROR",
            isError: true,
            timestampMs: 1_760_100_000_000 + i * 1000,
          })
        );
      }

      const honestView = await store.getEffectiveDriftDelta(modelId, "honest-19");
      expect(honestView.globalSampleCount).toBe(GLOBAL_DRIFT_WINDOW_SIZE);
      // At most 5 sybil errors + <= 4 baseline errors = <= 9/100 => deltaGlobal <= 0.008
      expect(honestView.deltaGlobal).toBeLessThanOrEqual(0.008);
      expect(honestView.deltaUser).toBe(0);
    });

    it("activates local user layer strictly at n_user=20 (0 at n_user=19) with zero cross-user contagion", async () => {
      const modelId = "google/gemini-decision-1";

      for (let i = 0; i < USER_DRIFT_MIN_ACTIVATION_COUNT - 1; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId: "user-A",
            decisionId: `dec-a-${i}`,
            eventKind: "COUT_COVERAGE_MISS",
            isError: true,
            timestampMs: 1_760_000_000_000 + i * 1000,
          })
        );
      }

      const at19 = await store.getEffectiveDriftDelta(modelId, "user-A");
      expect(at19.userSampleCount).toBe(19);
      expect(at19.deltaUser).toBe(0);
      expect(at19.deltaEff).toBe(0);

      // 20th observation activates userA local layer
      await store.recordDriftObservation(
        makeDriftObservation({
          modelId,
          userId: "user-A",
          decisionId: "dec-a-19",
          eventKind: "COUT_COVERAGE_MISS",
          isError: true,
          timestampMs: 1_760_000_020_000,
        })
      );

      const at20 = await store.getEffectiveDriftDelta(modelId, "user-A");
      expect(at20.userSampleCount).toBe(20);
      expect(at20.deltaUser).toBe(DRIFT_MAX_DELTA);
      expect(at20.deltaEff).toBe(DRIFT_MAX_DELTA);

      // Zero cross-user contagion on user-B
      const userB = await store.getEffectiveDriftDelta(modelId, "user-B");
      expect(userB.userSampleCount).toBe(0);
      expect(userB.deltaUser).toBe(0);
      expect(userB.deltaGlobal).toBe(0);
      expect(userB.deltaEff).toBe(0);
    });

    it("activates global layer across >= 4 distinct users (>= 20 total global events) to protect new arrivals", async () => {
      const modelId = "fastino/glide";
      for (let u = 0; u < 5; u++) {
        for (let e = 0; e < 5; e++) {
          await store.recordDriftObservation(
            makeDriftObservation({
              modelId,
              userId: `org-user-${u}`,
              decisionId: `dec-g-${u}-${e}`,
              eventKind: "COUT_COVERAGE_MISS",
              isError: true,
              timestampMs: 1_760_000_000_000 + (u * 5 + e) * 1000,
            })
          );
        }
      }

      const newUserDelta = await store.getEffectiveDriftDelta(modelId, "brand-new-user");
      expect(newUserDelta.globalSampleCount).toBe(25);
      expect(newUserDelta.deltaGlobal).toBe(DRIFT_MAX_DELTA);
      expect(newUserDelta.userSampleCount).toBe(0);
      expect(newUserDelta.deltaUser).toBe(0);
      expect(newUserDelta.deltaEff).toBe(DRIFT_MAX_DELTA);
    });

    it("decays deltaUser monotonically back to 0 as CLEAN_IN_COUT_HITL observations evict stale errors (Anti-Ratchet)", async () => {
      const modelId = "google/gemini-decision-1";
      const userId = "user-recovery";

      // Elevate deltaUser to DRIFT_MAX_DELTA (0.12)
      for (let i = 0; i < 20; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId,
            decisionId: `err-${i}`,
            eventKind: "COUT_COVERAGE_MISS",
            isError: true,
            timestampMs: 1_760_000_000_000 + i * 1000,
          })
        );
      }

      let previousDelta = (await store.getEffectiveDriftDelta(modelId, userId)).deltaUser;
      expect(previousDelta).toBe(DRIFT_MAX_DELTA);

      // Stream 50 CLEAN_IN_COUT_HITL events (full USER_DRIFT_WINDOW_SIZE eviction)
      for (let i = 0; i < USER_DRIFT_WINDOW_SIZE; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId,
            decisionId: `clean-${i}`,
            eventKind: "CLEAN_IN_COUT_HITL",
            isError: false,
            timestampMs: 1_760_100_000_000 + i * 1000,
          })
        );
        const currentDelta = (await store.getEffectiveDriftDelta(modelId, userId)).deltaUser;
        expect(currentDelta).toBeLessThanOrEqual(previousDelta + 1e-12);
        previousDelta = currentDelta;
      }

      expect(previousDelta).toBe(0);
    });

    it("ignores malformed drift observations without corrupting windows", async () => {
      const modelId = "google/gemini-decision-1";
      await store.recordDriftObservation(makeDriftObservation({ modelId: "" }));
      await store.recordDriftObservation(makeDriftObservation({ userId: "" }));
      await store.recordDriftObservation(
        makeDriftObservation({ timestampMs: Number.NaN })
      );

      const res = await store.getEffectiveDriftDelta(modelId, "user-alpha");
      expect(res.globalSampleCount).toBe(0);
      expect(res.userSampleCount).toBe(0);
      expect(res.deltaEff).toBe(0);
    });

    it("persists to canonical REDIS_KEYS, hydrates cold-start windows from Redis, and falls back to in-memory on Redis failure", async () => {
      process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock-token";

      const remoteKv = new Map<string, string>();
      let failRedisNetwork = false;

      const executeCommand = (cmd: unknown[]): { result: unknown } => {
        const op = String(cmd[0]).toLowerCase();
        const key = String(cmd[1]);
        if (op === "get") {
          return { result: remoteKv.get(key) ?? null };
        }
        if (op === "set") {
          remoteKv.set(key, String(cmd[2]));
          return { result: "OK" };
        }
        if (op === "del") {
          remoteKv.delete(key);
          return { result: 1 };
        }
        return { result: null };
      };

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        if (failRedisNetwork) {
          throw new Error("Redis ETIMEDOUT");
        }
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = JSON.parse(String(init?.body ?? "[]")) as unknown[];
        const payload = url.endsWith("/pipeline")
          ? (parsed as unknown[][]).map((cmd) => executeCommand(cmd))
          : executeCommand(parsed);
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });

      const modelId = "google/gemini-decision-1";
      const userId = "user-redis-1";

      for (let i = 0; i < 20; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId,
            decisionId: `redis-dec-${i}`,
            isError: true,
            timestampMs: 1_760_000_000_000 + i * 1000,
          })
        );
      }

      expect(remoteKv.has(REDIS_KEYS.calibrationDriftGlobal(modelId))).toBe(true);
      expect(remoteKv.has(REDIS_KEYS.calibrationDriftUser(modelId, userId))).toBe(true);

      // Fresh CalibrationStore instance cold-starts from Redis
      const coldStore = new CalibrationStore();
      const hydrated = await coldStore.getEffectiveDriftDelta(modelId, userId);
      expect(hydrated.globalSampleCount).toBe(GLOBAL_SYBIL_MAX_EVENTS_PER_USER);
      expect(hydrated.userSampleCount).toBe(20);
      expect(hydrated.deltaUser).toBe(DRIFT_MAX_DELTA);
      expect(hydrated.deltaEff).toBe(DRIFT_MAX_DELTA);

      // Resilient fallback when Redis network throws during write/read
      failRedisNetwork = true;
      const resilientStore = new CalibrationStore();
      await expect(
        resilientStore.recordDriftObservation(
          makeDriftObservation({ modelId, userId: "user-offline" })
        )
      ).resolves.not.toThrow();
      const offlineDelta = await resilientStore.getEffectiveDriftDelta(modelId, "user-offline");
      expect(offlineDelta.userSampleCount).toBe(1);
    });
  });

  describe("REQ-CAL-04 & Gate #4: Silent Auxiliary Telemetry & Strict Zero Auto-Tightening", () => {
    it("emits AUXILIARY_COUT_MISS_SPIKE when rolling outside-Cout HITL rate exceeds 0.15 (>= 20 samples) with zero auto-tightening", async () => {
      const modelId = "google/gemini-decision-1";

      // First 19 samples stay silent (below AUXILIARY_TELEMETRY_MIN_SAMPLES = 20)
      for (let i = 0; i < AUXILIARY_TELEMETRY_MIN_SAMPLES - 1; i++) {
        const alert = store.recordAuxiliaryTelemetry({
          modelId,
          kind: "HITL_RESOLUTION",
          isOutsideCout: true,
          timestampMs: 1_760_000_000_000 + i * 1000,
        });
        expect(alert).toBeNull();
      }

      // 20th sample crosses > 0.15 -> emits AUXILIARY_COUT_MISS_SPIKE
      const spikeAlert = store.recordAuxiliaryTelemetry({
        modelId,
        kind: "HITL_RESOLUTION",
        isOutsideCout: true,
        timestampMs: 1_760_000_020_000,
      });

      expect(spikeAlert).not.toBeNull();
      expect(spikeAlert).toMatchObject({
        alertCode: "AUXILIARY_COUT_MISS_SPIKE",
        modelId,
        observedRate: 1.0,
        threshold: AUXILIARY_COUT_MISS_THRESHOLD,
        windowSize: 20,
      });

      // Strict zero auto-tightening interference invariant
      const drift = await store.getEffectiveDriftDelta(modelId, "any-user");
      expect(drift.deltaGlobal).toBe(0);
      expect(drift.deltaUser).toBe(0);
      expect(drift.deltaEff).toBe(0);
    });

    it("suppresses UNRESOLVED_RATE_SPIKE below 20 evaluated decisions and emits once >= 20 evaluated decisions exceed 0.35 without mutating deltaEff", async () => {
      const modelId = "typesafe/jev-1.13";

      // evaluatedCount === 0 is ignored safely
      expect(
        store.recordAuxiliaryTelemetry({
          modelId,
          kind: "NODE5_BATCH_OUTCOME",
          unresolvedCount: 0,
          evaluatedCount: 0,
          timestampMs: 1_760_000_000_000,
        })
      ).toBeNull();

      // 15/19 = 78.9% > 0.35, but total evaluated (19) < AUXILIARY_TELEMETRY_MIN_SAMPLES (20) -> suppressed
      expect(
        store.recordAuxiliaryTelemetry({
          modelId,
          kind: "NODE5_BATCH_OUTCOME",
          unresolvedCount: 8,
          evaluatedCount: 10,
          timestampMs: 1_760_000_001_000,
        })
      ).toBeNull();
      expect(
        store.recordAuxiliaryTelemetry({
          modelId,
          kind: "NODE5_BATCH_OUTCOME",
          unresolvedCount: 7,
          evaluatedCount: 9,
          timestampMs: 1_760_000_002_000,
        })
      ).toBeNull();
      expect(store.getEmittedAlerts(modelId)).toEqual([]);

      // Adding 1 evaluated decision (total = 20, unresolved = 15 -> 0.75 > 0.35) emits UNRESOLVED_RATE_SPIKE
      const alert = store.recordAuxiliaryTelemetry({
        modelId,
        kind: "NODE5_BATCH_OUTCOME",
        unresolvedCount: 0,
        evaluatedCount: 1,
        timestampMs: 1_760_000_003_000,
      });

      expect(alert).toMatchObject({
        alertCode: "UNRESOLVED_RATE_SPIKE",
        modelId,
        observedRate: 0.75,
        threshold: AUXILIARY_UNRESOLVED_RATE_THRESHOLD,
        windowSize: 3,
      });

      const drift = await store.getEffectiveDriftDelta(modelId, "any-user");
      expect(drift.deltaEff).toBe(0);
    });

    it("emits GATE4_DRIFT_CEILING_PERSISTED only after 3 consecutive disjoint 20-event breaching epochs (60 events) at deltaEff = 0.12 while keeping deltaEff capped at 0.12", async () => {
      const modelId = "google/gemini-decision-1";
      const userId = "user-gate4";

      // Drive model to drift ceiling (deltaEff = 0.12)
      for (let i = 0; i < 20; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId,
            decisionId: `g4-err-${i}`,
            isError: true,
            timestampMs: 1_760_000_000_000 + i * 1000,
          })
        );
      }

      // First 59 HITL events: 2 completed disjoint 20-event epochs (events 20 & 40) + 19 partial events of epoch 3.
      // None may emit GATE4_DRIFT_CEILING_PERSISTED yet.
      for (let i = 0; i < AUXILIARY_TELEMETRY_MIN_SAMPLES * 3 - 1; i++) {
        const alert = store.recordAuxiliaryTelemetry({
          modelId,
          kind: "HITL_RESOLUTION",
          isOutsideCout: true,
          timestampMs: 1_760_100_000_000 + i * 1000,
        });
        if (i < AUXILIARY_TELEMETRY_MIN_SAMPLES - 1) {
          expect(alert).toBeNull();
        } else {
          expect(alert?.alertCode).toBe("AUXILIARY_COUT_MISS_SPIKE");
        }
      }

      // 60th event completes 3rd consecutive disjoint 20-event breaching epoch -> emits GATE4_DRIFT_CEILING_PERSISTED
      const epoch3Alert = store.recordAuxiliaryTelemetry({
        modelId,
        kind: "HITL_RESOLUTION",
        isOutsideCout: true,
        timestampMs: 1_760_100_060_000,
      });
      expect(epoch3Alert).toMatchObject({
        alertCode: "GATE4_DRIFT_CEILING_PERSISTED",
        modelId,
        observedRate: 1.0,
        threshold: GATE4_ERROR_RATE_THRESHOLD,
        windowSize: AUXILIARY_TELEMETRY_MIN_SAMPLES,
        consecutiveWindows: 3,
      });

      // Drift ceiling MUST NEVER exceed DRIFT_MAX_DELTA (0.12)
      const drift = await store.getEffectiveDriftDelta(modelId, userId);
      expect(drift.deltaEff).toBe(DRIFT_MAX_DELTA);

      // resetWindow(modelId) clears v2 drift windows, telemetry, and alerts for that model only
      await store.recordDriftObservation(
        makeDriftObservation({ modelId: "fastino/glide", userId: "other-user" })
      );
      store.resetWindow(modelId);

      expect(store.getEmittedAlerts(modelId)).toEqual([]);
      const postReset = await store.getEffectiveDriftDelta(modelId, userId);
      expect(postReset.globalSampleCount).toBe(0);
      expect(postReset.userSampleCount).toBe(0);
      expect(postReset.deltaEff).toBe(0);

      const unaffected = await store.getEffectiveDriftDelta("fastino/glide", "other-user");
      expect(unaffected.userSampleCount).toBe(1);
    });

    it("resets Gate #4 consecutive epoch counter to 0 on a non-breaching completed 20-event window before requiring 3 fresh consecutive breaching epochs", async () => {
      const modelId = "google/gemini-decision-1";
      const userId = "user-gate4-reset";

      // Drive model to drift ceiling (deltaEff = 0.12)
      for (let i = 0; i < 20; i++) {
        await store.recordDriftObservation(
          makeDriftObservation({
            modelId,
            userId,
            decisionId: `g4-reset-err-${i}`,
            isError: true,
            timestampMs: 1_760_000_000_000 + i * 1000,
          })
        );
      }

      let ts = 1_760_200_000_000;
      const pushEpoch = (outsideCount: number): Array<string | null> => {
        const codes: Array<string | null> = [];
        for (let i = 0; i < AUXILIARY_TELEMETRY_MIN_SAMPLES; i++) {
          const alert = store.recordAuxiliaryTelemetry({
            modelId,
            kind: "HITL_RESOLUTION",
            isOutsideCout: i < outsideCount,
            timestampMs: ts,
          });
          ts += 1000;
          codes.push(alert?.alertCode ?? null);
        }
        return codes;
      };

      // 2 consecutive breaching epochs (4/20 = 0.20 > 0.15) -> streak = 2 (no Gate #4 alert)
      expect(pushEpoch(4)).not.toContain("GATE4_DRIFT_CEILING_PERSISTED");
      expect(pushEpoch(4)).not.toContain("GATE4_DRIFT_CEILING_PERSISTED");

      // 1 non-breaching epoch (3/20 = 0.15 <= 0.15) -> resets streak to 0
      expect(pushEpoch(3)).not.toContain("GATE4_DRIFT_CEILING_PERSISTED");

      // 2 fresh breaching epochs -> streak reaches 2 only (must NOT fire Gate #4)
      expect(pushEpoch(5)).not.toContain("GATE4_DRIFT_CEILING_PERSISTED");
      expect(pushEpoch(5)).not.toContain("GATE4_DRIFT_CEILING_PERSISTED");

      // 3rd fresh consecutive breaching epoch -> emits GATE4_DRIFT_CEILING_PERSISTED on final event
      const thirdBreachCodes = pushEpoch(5);
      expect(thirdBreachCodes.slice(0, -1)).not.toContain("GATE4_DRIFT_CEILING_PERSISTED");
      expect(thirdBreachCodes[thirdBreachCodes.length - 1]).toBe("GATE4_DRIFT_CEILING_PERSISTED");
    });
  });
});
