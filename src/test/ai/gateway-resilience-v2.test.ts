import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import type { ToolSet } from "ai";
import { REDIS_KEYS } from "@/lib/metering/constants";
import {
  getModelRegistryEntry,
  tokensToMicroCredits,
  deriveModelReservationParameters,
} from "@/lib/metering/derivation";

const { mockStore, mockRedis, resetRedisMocks, sdkMocks } = vi.hoisted(() => {
  const mockStore = new Map<string, unknown>();
  const mockExpires = new Map<string, number>();

  const defaultGet = async (key: string) => mockStore.get(key) ?? null;
  const defaultTtl = async (key: string) => mockExpires.get(key) ?? -1;
  const defaultSet = async (
    key: string,
    value: unknown,
    options?: { nx?: boolean; ex?: number },
  ) => {
    if (options?.nx && mockStore.has(key)) return null;
    mockStore.set(key, value);
    if (options?.ex) mockExpires.set(key, options.ex);
    return "OK";
  };
  const defaultDel = async (key: string) => {
    mockStore.delete(key);
    mockExpires.delete(key);
    return 1;
  };
  const defaultIncr = async (key: string) => {
    const next = ((mockStore.get(key) as number) ?? 0) + 1;
    mockStore.set(key, next);
    return next;
  };
  const defaultExpire = async (key: string, seconds: number) => {
    mockExpires.set(key, seconds);
    return 1;
  };

  const mockRedis = {
    get: vi.fn(defaultGet),
    set: vi.fn(defaultSet),
    del: vi.fn(defaultDel),
    incr: vi.fn(defaultIncr),
    expire: vi.fn(defaultExpire),
    ttl: vi.fn(defaultTtl),
  };

  const generateTextMock = vi.fn();
  const streamTextMock = vi.fn();
  const createGoogleGenerativeAIMock = vi.fn(({ apiKey }: { apiKey: string }) =>
    vi.fn((modelId: string) => ({ provider: "google", modelId, apiKey })),
  );
  const createOpenAIMock = vi.fn(({ apiKey }: { apiKey: string }) =>
    vi.fn((modelId: string) => ({ provider: "openai", modelId, apiKey })),
  );

  const resetRedisMocks = () => {
    mockStore.clear();
    mockExpires.clear();
    vi.clearAllMocks();
    mockRedis.get.mockImplementation(defaultGet);
    mockRedis.set.mockImplementation(defaultSet);
    mockRedis.del.mockImplementation(defaultDel);
    mockRedis.incr.mockImplementation(defaultIncr);
    mockRedis.expire.mockImplementation(defaultExpire);
    mockRedis.ttl.mockImplementation(defaultTtl);
  };

  return {
    mockStore,
    mockRedis,
    resetRedisMocks,
    sdkMocks: {
      generateTextMock,
      streamTextMock,
      createGoogleGenerativeAIMock,
      createOpenAIMock,
    },
  };
});

vi.mock("@/lib/redis", () => ({
  redis: mockRedis,
  isRedisConfigured: () => true,
}));

vi.mock("ai", () => ({
  generateText: sdkMocks.generateTextMock,
  streamText: sdkMocks.streamTextMock,
  Output: { object: vi.fn((opts: unknown) => ({ type: "object", ...(opts as object) })) },
  stepCountIs: vi.fn((count: number) => ({ type: "stepCount", count })),
}));

vi.mock("@ai-sdk/google", () => ({
  createGoogleGenerativeAI: sdkMocks.createGoogleGenerativeAIMock,
}));

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: sdkMocks.createOpenAIMock,
}));

import {
  parseQualifiedModelId,
  resolveLanguageModel,
  executeStructuredGeneration,
  executeToolAgentGeneration,
  executeStreamingGeneration,
  ProviderNotConfiguredError,
} from "@/lib/ai/client";
import {
  markKeyCooldown,
  getApiKeyForRequest,
  forceKeyRotationAndGetKey,
  tripModelCircuit,
  AllKeysExhaustedError,
  CircuitBreakerOpenError,
  RedisUnavailableError,
} from "@/lib/ai/key-rotation";

describe("SRS-04 §5.1 AI Gateway Resilience v2", () => {
  beforeEach(() => {
    resetRedisMocks();
    for (let i = 1; i <= 20; i++) {
      vi.stubEnv(`GEMINI_KEY_${i}`, i <= 3 ? `key-${i}` : "");
    }
    vi.stubEnv("GEMINI_REQUESTS_PER_KEY", "20");
    vi.stubEnv("OPENAI_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("Registry Alignment & Model Pricing (REQ-MODEL-01 .. 04)", () => {
    it.each([
      {
        modelId: "google/gemini-decision-1",
        creditsPer1kInput: 0.1,
        creditsPer1kOutput: 0,
        creditsPer1kCacheRead: null as number | null,
      },
      {
        modelId: "fastino/glide",
        creditsPer1kInput: 0.15,
        creditsPer1kOutput: 0,
        creditsPer1kCacheRead: null as number | null,
      },
      {
        modelId: "typesafe/jev-1.13",
        creditsPer1kInput: 0.042,
        creditsPer1kOutput: 0,
        creditsPer1kCacheRead: null as number | null,
      },
    ])(
      "exposes SINGLE_PASS_DECISION rates and monotonic offlineCalibration for $modelId",
      ({ modelId, creditsPer1kInput, creditsPer1kOutput, creditsPer1kCacheRead }) => {
        const entry = getModelRegistryEntry(modelId);
        expect(entry.executionMode).toBe("SINGLE_PASS_DECISION");
        expect(entry.V).toBe(0);
        expect(entry.creditsPer1kInput).toBe(creditsPer1kInput);
        expect(entry.creditsPer1kOutput).toBe(creditsPer1kOutput);
        expect(entry.creditsPer1kCacheRead).toBe(creditsPer1kCacheRead);

        const tiers = entry.offlineCalibration?.unified.tiers;
        expect(tiers).toBeDefined();
        expect(tiers!.STRICT_05.qHatPlus).toBeGreaterThan(tiers!.MODERATE_10.qHatPlus);
        expect(tiers!.MODERATE_10.qHatPlus).toBeGreaterThan(tiers!.RELAXED_20.qHatPlus);
        expect(tiers!.STRICT_05.tauInMin).toBeLessThan(tiers!.MODERATE_10.tauInMin);
        expect(tiers!.MODERATE_10.tauInMin).toBeLessThan(tiers!.RELAXED_20.tauInMin);
      },
    );

    it.each(["google/gemini-4-argon", "google/gemini-3.1-pro"])(
      "bills %s at 1.25 input / 5.00 output credits per 1k tokens rather than flash rate",
      (modelId) => {
        const entry = getModelRegistryEntry(modelId);
        expect(entry.creditsPer1kInput).toBe(1.25);
        expect(entry.creditsPer1kOutput).toBe(5.0);

        const derived = deriveModelReservationParameters(modelId, 1000, BigInt(100_000_000));
        expect(derived.requiredInputMicro).toBe(tokensToMicroCredits(1000, 1.25));
        expect(derived.requiredInputMicro).toBe(BigInt(1_250_000));
      },
    );
  });

  describe("Multi-Provider Prefix Parsing & Dispatch (REQ-MODEL-02)", () => {
    it("parses qualified and unprefixed model IDs and passes providerModelName to Google SDK", async () => {
      expect(parseQualifiedModelId("google/gemini-3.8-flash")).toEqual({
        provider: "google",
        providerModelName: "gemini-3.8-flash",
        qualifiedModelId: "google/gemini-3.8-flash",
      });
      expect(parseQualifiedModelId("gemini-3.8-flash")).toEqual({
        provider: "google",
        providerModelName: "gemini-3.8-flash",
        qualifiedModelId: "gemini-3.8-flash",
      });

      const resolved = await resolveLanguageModel("google/gemini-3.8-flash");
      expect(resolved.qualifiedModelId).toBe("google/gemini-3.8-flash");
      expect(resolved.modelInstance).toEqual(
        expect.objectContaining({ provider: "google", modelId: "gemini-3.8-flash" }),
      );
    });

    it("dispatches openai/<slug> to createOpenAI without calling Google and fails closed when unconfigured", async () => {
      vi.stubEnv("OPENAI_API_KEY", "");
      await expect(resolveLanguageModel("openai/gpt-4o-mini")).rejects.toThrow(
        ProviderNotConfiguredError,
      );
      expect(sdkMocks.createGoogleGenerativeAIMock).not.toHaveBeenCalled();

      vi.stubEnv("OPENAI_API_KEY", "sk-openai-valid");
      const resolved = await resolveLanguageModel("openai/gpt-4o-mini");
      expect(resolved.provider).toBe("openai");
      expect(resolved.modelInstance).toEqual(
        expect.objectContaining({
          provider: "openai",
          modelId: "gpt-4o-mini",
          apiKey: "sk-openai-valid",
        }),
      );
      expect(sdkMocks.createGoogleGenerativeAIMock).not.toHaveBeenCalled();
    });
  });

  describe("Per-Model Cooldown Isolation & Concurrent Rotation (REQ-MODEL-05)", () => {
    it("isolates 429 cooldowns per (modelId, keyIndex) and defaults 3-arg markKeyCooldown to 'default'", async () => {
      await markKeyCooldown(0, 300, "Rate limited", "google/gemini-4-argon");
      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("google/gemini-4-argon", 0))).toBe(
        "Rate limited",
      );

      // Healthy key #0 remains available for google/gemini-3.8-flash
      const flashKey = await getApiKeyForRequest("google/gemini-3.8-flash");
      expect(flashKey.index).toBe(0);

      // Legacy 3-arg call scopes to "default" (never "undefined")
      await markKeyCooldown(1, 300, "Rate limited");
      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("default", 1))).toBe("Rate limited");
      expect(mockStore.has("ai:key_cooldown:undefined:1")).toBe(false);
    });

    it("cools down failedKeyIndex via forceKeyRotationAndGetKey even when ai:current_key_index concurrently advanced", async () => {
      mockStore.set(REDIS_KEYS.aiCurrentKeyIndex(), 2);

      const nextKey = await forceKeyRotationAndGetKey(
        Object.assign(new Error("429 Quota exceeded"), { status: 429 }),
        "google/gemini-4-argon",
        0,
      );

      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("google/gemini-4-argon", 0))).toBeDefined();
      expect(nextKey.index).not.toBe(0);
    });
  });

  describe("Non-Model-Health Error Exclusion on Structured, Tool & Streaming Gateways (REQ-MODEL-05)", () => {
    const structuredSchema = z.object({ ok: z.boolean() });

    it.each([
      {
        label: "400 Bad Request",
        setup: () => sdkMocks.generateTextMock.mockRejectedValueOnce(new Error("400 Bad Request")),
        expectedError: "400 Bad Request",
      },
      {
        label: "404 Not Found",
        setup: () => sdkMocks.generateTextMock.mockRejectedValueOnce(new Error("404 Not Found")),
        expectedError: "404 Not Found",
      },
      {
        label: "AbortError",
        setup: () =>
          sdkMocks.generateTextMock.mockRejectedValueOnce(
            Object.assign(new Error("Aborted"), { name: "AbortError" }),
          ),
        expectedError: /aborted/i,
      },
      {
        label: "AllKeysExhaustedError on 401 retry exhaustion",
        setup: () => sdkMocks.generateTextMock.mockRejectedValue(new Error("401 Unauthorized")),
        expectedError: AllKeysExhaustedError,
      },
      {
        label: "RedisUnavailableError",
        setup: () => mockRedis.get.mockRejectedValue(new Error("ECONNREFUSED")),
        expectedError: RedisUnavailableError,
      },
    ])(
      "never calls recordModelFailure for $label in executeStructuredGeneration",
      async ({ setup, expectedError }) => {
        setup();
        await expect(
          executeStructuredGeneration({
            modelId: "google/gemini-3.8-flash",
            schema: structuredSchema,
            prompt: "Structured run",
          }),
        ).rejects.toThrow(expectedError as string | RegExp | typeof Error);

        expect(
          mockStore.get(REDIS_KEYS.aiModelFailures("google/gemini-3.8-flash")),
        ).toBeUndefined();
      },
    );

    it.each([
      {
        label: "400 Bad Request",
        setup: () => sdkMocks.generateTextMock.mockRejectedValueOnce(new Error("400 Bad Request")),
        expectedError: "400 Bad Request",
      },
      {
        label: "404 Not Found",
        setup: () => sdkMocks.generateTextMock.mockRejectedValueOnce(new Error("404 Not Found")),
        expectedError: "404 Not Found",
      },
      {
        label: "AbortError",
        setup: () =>
          sdkMocks.generateTextMock.mockRejectedValueOnce(
            Object.assign(new Error("Aborted"), { name: "AbortError" }),
          ),
        expectedError: /aborted/i,
      },
      {
        label: "AllKeysExhaustedError on 401 retry exhaustion",
        setup: () => sdkMocks.generateTextMock.mockRejectedValue(new Error("401 Unauthorized")),
        expectedError: AllKeysExhaustedError,
      },
      {
        label: "RedisUnavailableError",
        setup: () => mockRedis.get.mockRejectedValue(new Error("ECONNREFUSED")),
        expectedError: RedisUnavailableError,
      },
    ])(
      "never calls recordModelFailure for $label in executeToolAgentGeneration",
      async ({ setup, expectedError }) => {
        setup();
        await expect(
          executeToolAgentGeneration({
            modelId: "google/gemini-3.8-flash",
            tools: {} as ToolSet,
            prompt: "Tool run",
          }),
        ).rejects.toThrow(expectedError as string | RegExp | typeof Error);

        expect(
          mockStore.get(REDIS_KEYS.aiModelFailures("google/gemini-3.8-flash")),
        ).toBeUndefined();
      },
    );

    it("never records model failures in executeStreamingGeneration for 400/AbortError/AllKeysExhausted/RedisUnavailable and releases probe lock on abort", async () => {
      const model = "google/gemini-3.8-flash";

      // 1. 400 Bad Request pre-TTFT
      sdkMocks.streamTextMock.mockImplementationOnce(() => ({
        fullStream: (async function* () {
          yield { type: "error", error: Object.assign(new Error("400 Bad Request"), { status: 400 }) };
        })(),
      }));
      await expect(
        executeStreamingGeneration({ modelId: model, prompt: "Bad stream" }),
      ).rejects.toThrow("400 Bad Request");
      expect(mockStore.get(REDIS_KEYS.aiModelFailures(model))).toBeUndefined();

      // 2. Exhausted 429 retries -> AllKeysExhaustedError
      sdkMocks.streamTextMock.mockImplementation(() => ({
        fullStream: (async function* () {
          yield { type: "error", error: Object.assign(new Error("429 Rate limit"), { status: 429 }) };
        })(),
      }));
      await expect(
        executeStreamingGeneration({ modelId: model, prompt: "All keys 429" }),
      ).rejects.toThrow(AllKeysExhaustedError);
      expect(mockStore.get(REDIS_KEYS.aiModelFailures(model))).toBeUndefined();

      // 3. RedisUnavailableError
      resetRedisMocks();
      mockRedis.get.mockRejectedValue(new Error("ECONNREFUSED"));
      await expect(
        executeStreamingGeneration({ modelId: model, prompt: "Redis down" }),
      ).rejects.toThrow(RedisUnavailableError);
      expect(mockStore.get(REDIS_KEYS.aiModelFailures(model))).toBeUndefined();

      // 4. Mid-stream abort releases half-open probe lock without recording failure
      resetRedisMocks();
      mockStore.set(REDIS_KEYS.aiModelFailures(model), 2);
      const controller = new AbortController();
      sdkMocks.streamTextMock.mockImplementationOnce(() => ({
        fullStream: (async function* () {
          yield { type: "text-delta", text: "Chunk 1" };
          await new Promise((resolve) => setTimeout(resolve, 40));
        })(),
      }));

      await executeStreamingGeneration({
        modelId: model,
        prompt: "Abort probe",
        abortSignal: controller.signal,
      });
      expect(mockStore.has(REDIS_KEYS.aiCircuitProbe(model))).toBe(true);
      controller.abort();
      await Promise.resolve();
      expect(mockStore.has(REDIS_KEYS.aiCircuitProbe(model))).toBe(false);
    });
  });

  describe("Streaming Error Propagation, Pre-TTFT 429 Rotation & Acyclic Circuit Failover (REQ-MODEL-05)", () => {
    it("rotates pre-TTFT 429 from key #0 to key #1 and replays buffered first text-delta across fullStream, textStream, and text", async () => {
      const err429 = Object.assign(new Error("429 Quota exceeded"), { status: 429 });

      sdkMocks.streamTextMock
        .mockImplementationOnce(() => ({
          fullStream: (async function* () {
            yield { type: "error", error: err429 };
          })(),
        }))
        .mockImplementationOnce(() => ({
          fullStream: (async function* () {
            yield { type: "text-delta", text: "Hello " };
            yield { type: "text-delta", text: "Elixent" };
          })(),
          usage: Promise.resolve({ inputTokens: 20, outputTokens: 10, totalTokens: 30 }),
        }));

      const res = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "Pre-TTFT 429 replay",
      });

      expect(res.executedModelId).toBe("google/gemini-3.8-flash");
      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("google/gemini-3.8-flash", 0))).toBeDefined();
      expect(mockStore.get(REDIS_KEYS.aiCurrentKeyIndex())).toBe(1);

      const fullParts: unknown[] = [];
      for await (const part of res.fullStream) {
        fullParts.push(part);
      }
      expect(fullParts).toHaveLength(2);

      const textChunks: string[] = [];
      for await (const chunk of res.textStream) {
        textChunks.push(chunk);
      }
      expect(textChunks).toEqual(["Hello ", "Elixent"]);
      expect(await res.text).toBe("Hello Elixent");
      expect(await res.usage).toEqual({ inputTokens: 20, outputTokens: 10, totalTokens: 30 });
    });

    it("throws part.error across fullStream, textStream, and text when fullStream emits an error frame", async () => {
      const makeStream = () => ({
        fullStream: (async function* () {
          yield { type: "text-delta", text: "Hello " };
          yield { type: "error", error: new Error("Stream frame error") };
        })(),
      });

      // fullStream
      sdkMocks.streamTextMock.mockImplementationOnce(makeStream);
      const resFull = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "fullStream error",
      });
      await expect(
        (async () => {
          for await (const _ of resFull.fullStream) {
            // consume
          }
        })(),
      ).rejects.toThrow("Stream frame error");

      // textStream
      sdkMocks.streamTextMock.mockImplementationOnce(makeStream);
      const resTextStream = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "textStream error",
      });
      await expect(
        (async () => {
          for await (const _ of resTextStream.textStream) {
            // consume
          }
        })(),
      ).rejects.toThrow("Stream frame error");

      // text promise
      sdkMocks.streamTextMock.mockImplementationOnce(makeStream);
      const resText = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "text error",
      });
      await expect(resText.text).rejects.toThrow("Stream frame error");
    });

    it("fails over from open google/gemini-3.8-flash to google/gemini-3.1-pro and terminates without cycle when both are open", async () => {
      await tripModelCircuit("google/gemini-3.8-flash");

      sdkMocks.streamTextMock.mockImplementationOnce(() => ({
        fullStream: (async function* () {
          yield { type: "text-delta", text: "Pro failover" };
        })(),
        usage: Promise.resolve({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
      }));

      const res = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "Circuit failover",
      });
      expect(res.executedModelId).toBe("google/gemini-3.1-pro");
      expect(await res.text).toBe("Pro failover");

      // Trip Pro as well -> terminates cleanly with CircuitBreakerOpenError without cycling
      await tripModelCircuit("google/gemini-3.1-pro");
      await expect(
        executeStreamingGeneration({
          modelId: "google/gemini-3.8-flash",
          prompt: "Both open",
        }),
      ).rejects.toThrow(CircuitBreakerOpenError);
    });
  });
});
