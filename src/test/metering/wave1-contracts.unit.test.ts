import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import modelsConfig from "@/config/models.config.json";
import {
  formatMicroCredits,
  microCreditsToDecimal,
  REDIS_KEYS,
} from "@/lib/metering/constants";
import {
  deriveSinglePassReservation,
  deriveStreamingGenerativeReservation,
  getModelRegistryEntry,
  type LocaleCalibrationPartition,
  type ModelRegistryEntry,
} from "@/lib/metering/derivation";
import {
  executeSettleOperation,
  RESERVE_OR_EXTEND_LUA,
  SETTLE_OPERATION_LUA,
  type RedisEvalClient,
  type SettleOperationResult,
} from "@/lib/metering/lua-scripts";

function assertMonotonicPartition(
  partition: LocaleCalibrationPartition,
  label: string
): void {
  expect(partition.sampleSizePass1, `${label} sampleSizePass1`).toBeGreaterThan(0);
  expect(partition.sampleSizePass2, `${label} sampleSizePass2`).toBeGreaterThan(0);
  expect(partition.arabicShareRatio, `${label} arabicShareRatio`).toBeGreaterThan(0);
  expect(partition.arabicShareRatio, `${label} arabicShareRatio`).toBeLessThan(1);
  expect(
    partition.enablePass2StrictAutoApproval,
    `${label} Day-1 safe default`
  ).toBe(false);

  const { STRICT_05, MODERATE_10, RELAXED_20 } = partition.tiers;
  expect(STRICT_05.qHatPlus).toBeGreaterThanOrEqual(MODERATE_10.qHatPlus);
  expect(MODERATE_10.qHatPlus).toBeGreaterThanOrEqual(RELAXED_20.qHatPlus);
  expect(STRICT_05.qHatMinus).toBeGreaterThanOrEqual(MODERATE_10.qHatMinus);
  expect(MODERATE_10.qHatMinus).toBeGreaterThanOrEqual(RELAXED_20.qHatMinus);
  expect(STRICT_05.tauInMin).toBeLessThanOrEqual(MODERATE_10.tauInMin);
  expect(MODERATE_10.tauInMin).toBeLessThanOrEqual(RELAXED_20.tauInMin);
}

describe("Wave 1.1 Model Registry & Derivation Contracts", () => {
  const singlePassModels = [
    "google/gemini-decision-1",
    "openai/gpt-6-luna-decisions",
    "microsoft/decision-1",
    "typesafe/jev-1.13",
    "fastino/glide",
  ] as const;

  const streamingModels = [
    "google/gemini-4-argon",
    "google/gemini-3.8-flash",
    "google/gemini-3.1-pro",
  ] as const;

  it.each(singlePassModels)(
    "enforces monotonic offlineCalibration and Day-1 safe defaults for %s",
    (modelId) => {
      const entry = getModelRegistryEntry(modelId);
      expect(entry.executionMode).toBe("SINGLE_PASS_DECISION");
      expect(entry.offlineCalibration).toBeTruthy();
      expect(entry.offlineCalibration?.modelId).toBe(modelId);

      assertMonotonicPartition(entry.offlineCalibration!.unified, `${modelId}:unified`);
      if (entry.offlineCalibration?.localePartitions) {
        assertMonotonicPartition(entry.offlineCalibration.localePartitions.en, `${modelId}:en`);
        assertMonotonicPartition(entry.offlineCalibration.localePartitions.ar, `${modelId}:ar`);
      }
    }
  );

  it.each(streamingModels)(
    "configures valid non-self fallback chains and null offlineCalibration for %s",
    (modelId) => {
      const entry = getModelRegistryEntry(modelId);
      expect(entry.executionMode).toBe("STREAMING_GENERATIVE");
      expect(entry.offlineCalibration).toBeNull();
      expect(entry.creditsPer1kCacheRead).toBeTypeOf("number");
      expect(Array.isArray(entry.fallbackModelIds)).toBe(true);
      expect(entry.fallbackModelIds!.length).toBeGreaterThan(0);
      expect(entry.fallbackModelIds).not.toContain(modelId);

      for (const fallbackId of entry.fallbackModelIds!) {
        const fallbackEntry = getModelRegistryEntry(fallbackId);
        expect(fallbackEntry.executionMode).toBe("STREAMING_GENERATIVE");
      }
    }
  );

  it("matches expected canonical fallback chains across streaming models", () => {
    expect(getModelRegistryEntry("google/gemini-4-argon").fallbackModelIds).toEqual([
      "google/gemini-3.1-pro",
      "google/gemini-3.8-flash",
    ]);
    expect(getModelRegistryEntry("google/gemini-3.1-pro").fallbackModelIds).toEqual([
      "google/gemini-3.8-flash",
    ]);
    expect(getModelRegistryEntry("google/gemini-3.8-flash").fallbackModelIds).toEqual([
      "google/gemini-3.1-pro",
    ]);
    expect(Object.keys(modelsConfig.models)).toHaveLength(
      singlePassModels.length + streamingModels.length
    );
  });

  it("handles creditsPer1kCacheRead: null cleanly in single-pass and streaming reservations", () => {
    const decisionEntry = getModelRegistryEntry("google/gemini-decision-1");
    expect(decisionEntry.creditsPer1kCacheRead).toBeNull();
    const decisionRes = deriveSinglePassReservation(1000, decisionEntry, BigInt(100_000));
    expect(decisionRes.requiredInputMicro).toBe(BigInt(100_000));
    expect(decisionRes.canAfford).toBe(true);

    const nonCachingStreaming: ModelRegistryEntry = {
      modelId: "test/streaming-no-cache",
      executionMode: "STREAMING_GENERATIVE",
      V: 100,
      creditsPer1kInput: 0.5,
      creditsPer1kCacheRead: null,
      creditsPer1kOutput: 2.0,
      calibrationPriors: null,
    };
    const streamRes = deriveStreamingGenerativeReservation(
      1000,
      nonCachingStreaming,
      BigInt(10_000_000)
    );
    expect(streamRes.canAfford).toBe(true);
    expect(streamRes.requiredInputMicro).toBe(BigInt(500_000));
    expect(streamRes.allocatedOutputTokens).toBe(1000);
  });

  it("preserves client-safe and Phase-1 dependency boundaries on constants.ts and derivation.ts", () => {
    const rootDir = process.cwd();
    const constantsSrc = fs.readFileSync(
      path.join(rootDir, "src/lib/metering/constants.ts"),
      "utf8"
    );
    const derivationSrc = fs.readFileSync(
      path.join(rootDir, "src/lib/metering/derivation.ts"),
      "utf8"
    );

    expect(constantsSrc).not.toMatch(/from\s+["'](?:@\/server\/|node:)/);
    expect(derivationSrc).not.toMatch(/from\s+["'](?:@\/server\/|node:|.*calibration-store)/);
  });
});

describe("Wave 1.1 Constants: REDIS_KEYS & Strict BigInt Credit Formatting", () => {
  it.each([
    [
      "calibrationDriftGlobal",
      REDIS_KEYS.calibrationDriftGlobal("google/gemini-decision-1"),
      "calibration:drift:global:google/gemini-decision-1",
    ],
    [
      "calibrationDriftUser",
      REDIS_KEYS.calibrationDriftUser("fastino/glide", "user-42"),
      "calibration:drift:user:fastino/glide:user-42",
    ],
    ["aiCurrentKeyIndex", REDIS_KEYS.aiCurrentKeyIndex(), "ai:current_key_index"],
    ["aiKeyUsageCount", REDIS_KEYS.aiKeyUsageCount(2), "ai:usage_count:2"],
    [
      "aiKeyCooldown",
      REDIS_KEYS.aiKeyCooldown("google/gemini-3.8-flash", 1),
      "ai:key_cooldown:google/gemini-3.8-flash:1",
    ],
    ["aiKeyDisabled", REDIS_KEYS.aiKeyDisabled(3), "ai:key_disabled:3"],
    [
      "aiCircuitBreaker",
      REDIS_KEYS.aiCircuitBreaker("google/gemini-4-argon"),
      "ai:circuit_breaker:google/gemini-4-argon",
    ],
    [
      "aiModelFailures",
      REDIS_KEYS.aiModelFailures("google/gemini-4-argon"),
      "ai:model_failures:google/gemini-4-argon",
    ],
    [
      "aiCircuitProbe",
      REDIS_KEYS.aiCircuitProbe("google/gemini-4-argon"),
      "ai:circuit_probe:google/gemini-4-argon",
    ],
  ])("builds canonical Redis key for %s", (_name, actual, expected) => {
    expect(actual).toBe(expected);
  });

  it.each([
    [BigInt(49_999_999), undefined, "49.9999"],
    [BigInt(48_556_400), undefined, "48.5564"],
    [BigInt(0), undefined, "0.00"],
    [BigInt(1_999_999), undefined, "1.9999"],
    [BigInt(99), undefined, "0.00"],
    [BigInt(-50), undefined, "0.00"],
    [BigInt(-1_234_599), undefined, "-1.2345"],
    [BigInt(1_234_567_890), undefined, "1,234.5678"],
    [BigInt("10000000000000123400"), undefined, "10,000,000,000,000.1234"],
    [
      BigInt(49_999_999),
      { minFractionDigits: 0, maxFractionDigits: 6 },
      "49.999999",
    ],
    [BigInt(5_000_000), { minFractionDigits: 0, maxFractionDigits: 6 }, "5"],
    [
      BigInt(12_345_678),
      { minFractionDigits: 4, maxFractionDigits: 2 },
      "12.3456",
    ],
    [
      BigInt(12_345_678),
      { minFractionDigits: -2, maxFractionDigits: 10 },
      "12.345678",
    ],
  ])(
    "formatMicroCredits(%s, %o) floor-truncates to %s",
    (balanceMicro, options, expected) => {
      expect(formatMicroCredits(balanceMicro, options)).toBe(expected);
    }
  );

  it.each([
    [BigInt(49_999_999), 49.999999],
    [BigInt(48_556_400), 48.5564],
    [BigInt(0), 0],
    [BigInt(-1_500_000), -1.5],
    [BigInt(-1), -0.000001],
  ])("microCreditsToDecimal(%s) converts to %d", (balanceMicro, expected) => {
    expect(microCreditsToDecimal(balanceMicro)).toBe(expected);
  });
});

describe("Wave 1.1 Lua Wrapper Serialization & Script Guard Contracts", () => {
  it.each([
    [undefined, "1"],
    [true, "1"],
    [false, "0"],
  ])(
    "executeSettleOperation forwards ARGV[5] as %s when writeStepDone=%s",
    async (writeStepDone, expectedArg) => {
      const captured: {
        script?: string;
        keys?: string[];
        args?: (string | number)[];
      } = {};

      const recordingClient: RedisEvalClient = {
        eval: async <T = unknown>(
          script: string,
          keys: string[],
          args: (string | number)[]
        ): Promise<T> => {
          captured.script = script;
          captured.keys = keys;
          captured.args = args;
          const result: SettleOperationResult = {
            status: "SETTLED",
            refundMicro: 0,
            overrunDebitedMicro: 0,
            totalReservedMicro: 100_000,
            actualCostMicro: 100_000,
            newBalanceMicro: null,
            walletWarm: false,
          };
          return JSON.stringify(result) as unknown as T;
        },
      };

      const res = await executeSettleOperation(
        {
          userId: "u-wire",
          operationId: "op-wire",
          stepKey: "step-wire",
          actualTotalCostMicro: 100_000,
          settlementPayload: { status: "SETTLED" },
          writeStepDone,
        },
        recordingClient
      );

      expect(captured.script).toBe(SETTLE_OPERATION_LUA);
      expect(captured.keys).toEqual([
        REDIS_KEYS.wallet("u-wire"),
        REDIS_KEYS.lease("op-wire"),
        REDIS_KEYS.pendingSettlements("u-wire"),
        REDIS_KEYS.dirtyWallets(),
        REDIS_KEYS.stepDone("step-wire"),
      ]);
      expect(captured.args?.[4]).toBe(expectedArg);
      expect(res.walletWarm).toBe(false);
      expect(res.newBalanceMicro).toBeNull();
    }
  );

  it("retains mandatory non-negative clamping, overrun debit, and eviction guards in exported Lua scripts", () => {
    expect(RESERVE_OR_EXTEND_LUA).toContain("math.max(0, bal - reqInput)");
    expect(RESERVE_OR_EXTEND_LUA).toContain("affordableOutput <= 0");
    expect(RESERVE_OR_EXTEND_LUA).toContain("totalRes > bal");

    expect(SETTLE_OPERATION_LUA).toContain("ARGV[5]");
    expect(SETTLE_OPERATION_LUA).toContain("redis.call('EXISTS', KEYS[1])");
    expect(SETTLE_OPERATION_LUA).toContain("cjson.null");
    expect(SETTLE_OPERATION_LUA).toContain("overrunDebited");
    expect(SETTLE_OPERATION_LUA).toContain("walletWarm");
  });
});
