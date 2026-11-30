import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import type { ToolSet } from "ai";
import { REDIS_KEYS } from "@/lib/metering/constants";

const { mockStore, mockRedis, resetRedisMocks, sdkMocks } = vi.hoisted(() => {
  const mockStore = new Map<string, unknown>();
  const mockExpires = new Map<string, number>();

  const defaultGet = async (key: string) => mockStore.get(key) ?? null;
  const defaultTtl = async (key: string) => mockExpires.get(key) ?? -1;
  const defaultSet = async (
    key: string,
    value: unknown,
    options?: { nx?: boolean; ex?: number }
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
    vi.fn((modelId: string) => ({ provider: "google", modelId, apiKey }))
  );
  const createOpenAIMock = vi.fn(({ apiKey }: { apiKey: string }) =>
    vi.fn((modelId: string) => ({ provider: "openai", modelId, apiKey }))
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
  resolveLanguageModel,
  executeStructuredGeneration,
  executeToolAgentGeneration,
  executeStreamingGeneration,
  ProviderNotConfiguredError,
} from "@/lib/ai/client";
import { AllKeysExhaustedError, RedisUnavailableError } from "@/lib/ai/key-rotation";

describe("Wave 1.2 AI Gateway Hardening (Multi-Provider, Exclusions, Pre-TTFT Replay, Fallbacks & Probe Release)", () => {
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

  describe("resolveLanguageModel Multi-Provider Dispatch", () => {
    it("resolves google models via rotated Gemini key pool and openai models when OPENAI_API_KEY is set", async () => {
      const googleResolved = await resolveLanguageModel("google/gemini-3.8-flash");
      expect(googleResolved.provider).toBe("google");
      expect(googleResolved.qualifiedModelId).toBe("google/gemini-3.8-flash");
      expect(googleResolved.keyIndex).toBe(0);
      expect(googleResolved.modelInstance).toEqual(
        expect.objectContaining({ provider: "google", modelId: "gemini-3.8-flash", apiKey: "key-1" })
      );

      vi.stubEnv("OPENAI_API_KEY", "sk-openai-test");
      const openaiResolved = await resolveLanguageModel("openai/gpt-4o");
      expect(openaiResolved.provider).toBe("openai");
      expect(openaiResolved.keyIndex).toBe(-1);
      expect(openaiResolved.modelInstance).toEqual(
        expect.objectContaining({
          provider: "openai",
          modelId: "gpt-4o",
          apiKey: "sk-openai-test",
        })
      );
    });

    it("fails closed with ProviderNotConfiguredError when OPENAI_API_KEY is missing", async () => {
      vi.stubEnv("OPENAI_API_KEY", "   ");
      await expect(resolveLanguageModel("openai/gpt-4o")).rejects.toThrow(
        ProviderNotConfiguredError
      );
    });

    it.each([
      "google/gemini-decision-1",
      "openai/gpt-6-luna-decisions",
      "microsoft/decision-1",
      "typesafe/jev-1.13",
      "fastino/glide",
      "anthropic/claude-unknown",
    ])("rejects SINGLE_PASS_DECISION or unsupported provider model %s with ProviderNotConfiguredError", async (modelId) => {
      vi.stubEnv("OPENAI_API_KEY", "sk-openai-test");
      await expect(resolveLanguageModel(modelId)).rejects.toThrow(ProviderNotConfiguredError);
    });
  });

  describe("Non-Model-Health Error Exclusion (Zero False Circuit-Breaker Trips)", () => {
    const schema = z.object({ ok: z.boolean() });

    it("excludes ProviderNotConfiguredError, invalid_request (400/404), AbortError, AllKeysExhaustedError, and RedisUnavailableError from recordModelFailure", async () => {
      // 1. ProviderNotConfiguredError (microsoft/decision-1)
      await expect(
        executeStructuredGeneration({
          modelId: "microsoft/decision-1",
          schema,
          prompt: "Non-generative",
        })
      ).rejects.toThrow(ProviderNotConfiguredError);
      expect(mockStore.get(REDIS_KEYS.aiModelFailures("microsoft/decision-1"))).toBeUndefined();

      // 2. 400 Bad Request
      sdkMocks.generateTextMock.mockRejectedValueOnce(new Error("400 Bad Request"));
      await expect(
        executeStructuredGeneration({
          modelId: "google/gemini-3.8-flash",
          schema,
          prompt: "Bad arg",
        })
      ).rejects.toThrow("400 Bad Request");

      // 3. AbortError
      const abortErr = Object.assign(new Error("Aborted"), { name: "AbortError" });
      sdkMocks.generateTextMock.mockRejectedValueOnce(abortErr);
      await expect(
        executeStructuredGeneration({
          modelId: "google/gemini-3.8-flash",
          schema,
          prompt: "Aborted",
        })
      ).rejects.toThrow(/aborted/i);

      // 4. Exhausted 401 rotation loop -> AllKeysExhaustedError
      sdkMocks.generateTextMock.mockRejectedValue(new Error("401 Unauthorized"));
      await expect(
        executeStructuredGeneration({
          modelId: "google/gemini-3.8-flash",
          schema,
          prompt: "Bad keys",
        })
      ).rejects.toThrow(AllKeysExhaustedError);

      // 5. RedisUnavailableError
      mockRedis.get.mockRejectedValue(new Error("ECONNREFUSED"));
      await expect(
        executeStructuredGeneration({
          modelId: "google/gemini-3.8-flash",
          schema,
          prompt: "Redis down",
        })
      ).rejects.toThrow(RedisUnavailableError);

      expect(mockStore.get(REDIS_KEYS.aiModelFailures("google/gemini-3.8-flash"))).toBeUndefined();
    });
  });

  describe("executeStreamingGeneration Pre-TTFT Retry, Part Replay & Error Throwing", () => {
    it("retries pre-TTFT 429 fullStream error with failedKeyIndex rotation and replays initial part across fullStream, textStream, and text", async () => {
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
        prompt: "Greet",
      });

      expect(res.executedModelId).toBe("google/gemini-3.8-flash");
      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("google/gemini-3.8-flash", 0))).toBeDefined();
      expect(mockStore.get(REDIS_KEYS.aiCurrentKeyIndex())).toBe(1);

      // Replayable across fullStream, textStream, and text without losing the probed first part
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

    it("throws part.error when fullStream emits an error part after TTFT", async () => {
      sdkMocks.streamTextMock.mockImplementationOnce(() => ({
        fullStream: (async function* () {
          yield { type: "text-delta", text: "Partial " };
          yield { type: "error", error: new Error("Mid-stream provider reset") };
        })(),
      }));

      const res = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "Stream fail",
      });

      const collected: string[] = [];
      await expect(
        (async () => {
          for await (const chunk of res.textStream) {
            collected.push(chunk);
          }
        })()
      ).rejects.toThrow("Mid-stream provider reset");
      expect(collected).toEqual(["Partial "]);
    });
  });

  describe("Acyclic 503 & CircuitBreakerOpenError Fallback Chains", () => {
    it("falls back from open/503 google/gemini-4-argon -> google/gemini-3.1-pro -> google/gemini-3.8-flash and reports executedModelId", async () => {
      // Argon circuit is OPEN -> skipped immediately; Pro returns 503 -> falls back to Flash
      mockStore.set(REDIS_KEYS.aiCircuitBreaker("google/gemini-4-argon"), "open");
      sdkMocks.generateTextMock
        .mockRejectedValueOnce(Object.assign(new Error("503 Overloaded"), { status: 503 }))
        .mockResolvedValueOnce({
          output: { ok: true },
          usage: { inputTokens: 30, outputTokens: 12, totalTokens: 42 },
          finishReason: "stop",
        });

      const structRes = await executeStructuredGeneration({
        modelId: "google/gemini-4-argon",
        schema: z.object({ ok: z.boolean() }),
        prompt: "Fallback test",
      });

      expect(structRes.executedModelId).toBe("google/gemini-3.8-flash");
      expect(structRes.modelId).toBe("google/gemini-3.8-flash");
      expect(mockStore.get(REDIS_KEYS.aiModelFailures("google/gemini-3.1-pro"))).toBe(1);

      // Tool agent fallback on 503 (reset circuit failure counter so 3.1-pro executes and triggers 503 fallback)
      resetRedisMocks();
      sdkMocks.generateTextMock
        .mockRejectedValueOnce(Object.assign(new Error("503 Overloaded"), { status: 503 }))
        .mockResolvedValueOnce({
          text: "Fallback tool output",
          toolCalls: [],
          toolResults: [],
          steps: [],
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          finishReason: "stop",
        });
      const toolRes = await executeToolAgentGeneration({
        modelId: "google/gemini-3.1-pro",
        tools: {} as ToolSet,
        prompt: "Tool fallback",
      });
      expect(toolRes.executedModelId).toBe("google/gemini-3.8-flash");

      // Streaming fallback on 503
      resetRedisMocks();
      sdkMocks.streamTextMock
        .mockImplementationOnce(() => ({
          fullStream: (async function* () {
            yield { type: "error", error: Object.assign(new Error("503 Overloaded"), { status: 503 }) };
          })(),
        }))
        .mockImplementationOnce(() => ({
          fullStream: (async function* () {
            yield { type: "text-delta", text: "Stream fallback ok" };
          })(),
        }));
      const streamRes = await executeStreamingGeneration({
        modelId: "google/gemini-3.1-pro",
        prompt: "Stream fallback",
      });
      expect(streamRes.executedModelId).toBe("google/gemini-3.8-flash");
      expect(await streamRes.text).toBe("Stream fallback ok");
    });

    it("guards cyclic fallback chains (3.8-flash <-> 3.1-pro) with visitedModels so each candidate runs at most once", async () => {
      sdkMocks.generateTextMock.mockRejectedValue(
        Object.assign(new Error("503 All overloaded"), { status: 503 })
      );

      await expect(
        executeStructuredGeneration({
          modelId: "google/gemini-3.8-flash",
          schema: z.object({ ok: z.boolean() }),
          prompt: "Cyclic 503",
        })
      ).rejects.toThrow("503 All overloaded");

      // Exactly 2 calls: google/gemini-3.8-flash and google/gemini-3.1-pro (never re-visits 3.8-flash)
      expect(sdkMocks.generateTextMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("Half-Open Probe Lock Release on Mid-Stream Disconnect", () => {
    it("releases ai:circuit_probe lock when abortSignal triggers mid-stream and cleans up listener on normal finish", async () => {
      const model = "google/gemini-3.8-flash";
      mockStore.set(REDIS_KEYS.aiModelFailures(model), 2); // half-open

      const controller = new AbortController();

      sdkMocks.streamTextMock.mockImplementationOnce(() => ({
        fullStream: (async function* () {
          yield { type: "text-delta", text: "First chunk" };
          // Keep stream open until aborted
          await new Promise((resolve) => setTimeout(resolve, 50));
          yield { type: "text-delta", text: "Second chunk" };
        })(),
      }));

      await executeStreamingGeneration({
        modelId: model,
        prompt: "Half-open disconnect",
        abortSignal: controller.signal,
      });

      const probeKey = REDIS_KEYS.aiCircuitProbe(model);
      expect(mockStore.has(probeKey)).toBe(true);

      controller.abort();
      await Promise.resolve();
      expect(mockStore.has(probeKey)).toBe(false);

      // Normal finish path cleans up abort listener (re-arming a new probe lock is NOT spuriously deleted on subsequent abort)
      mockStore.set(REDIS_KEYS.aiModelFailures(model), 2);
      const cleanController = new AbortController();
      let capturedOnFinish: (() => Promise<void>) | undefined;

      sdkMocks.streamTextMock.mockImplementationOnce((opts: { onFinish?: () => Promise<void> }) => {
        capturedOnFinish = opts.onFinish;
        return {
          fullStream: (async function* () {
            yield { type: "text-delta", text: "Healthy probe" };
          })(),
        };
      });

      await executeStreamingGeneration({
        modelId: model,
        prompt: "Half-open finish",
        abortSignal: cleanController.signal,
      });
      await capturedOnFinish?.();
      expect(mockStore.has(probeKey)).toBe(false);

      // Subsequent request acquires probe lock; aborting the finished cleanController must NOT release the new probe lock
      mockStore.set(probeKey, "probing");
      cleanController.abort();
      await Promise.resolve();
      expect(mockStore.get(probeKey)).toBe("probing");
    });
  });

  describe("Pre-TTFT vs Post-TTFT Single-Invocation Error Accounting Regression", () => {
    it("records exactly one failure (no premature circuit open) when pre-TTFT 503 triggers both onError and fullStream error part", async () => {
      const err503 = Object.assign(new Error("503 Service Unavailable"), { status: 503 });

      sdkMocks.streamTextMock
        .mockImplementationOnce((opts: { onError?: (ev: { error: unknown }) => Promise<void> }) => ({
          fullStream: (async function* () {
            await opts.onError?.({ error: err503 });
            yield { type: "error", error: err503 };
          })(),
        }))
        .mockImplementationOnce(() => ({
          fullStream: (async function* () {
            yield { type: "text-delta", text: "Recovered on Pro" };
          })(),
        }));

      const res = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "Pre-TTFT 503 deduplication",
      });
      await Promise.resolve();

      expect(res.executedModelId).toBe("google/gemini-3.1-pro");
      expect(await res.text).toBe("Recovered on Pro");
      expect(mockStore.get(REDIS_KEYS.aiModelFailures("google/gemini-3.8-flash"))).toBe(1);
      expect(mockStore.get(REDIS_KEYS.aiCircuitBreaker("google/gemini-3.8-flash"))).toBeUndefined();
    });

    it("rotates API key exactly once when pre-TTFT 429 triggers both onError and fullStream error part", async () => {
      const err429 = Object.assign(new Error("429 Quota Exceeded"), { status: 429 });

      sdkMocks.streamTextMock
        .mockImplementationOnce((opts: { onError?: (ev: { error: unknown }) => Promise<void> }) => ({
          fullStream: (async function* () {
            await opts.onError?.({ error: err429 });
            yield { type: "error", error: err429 };
          })(),
        }))
        .mockImplementationOnce(() => ({
          fullStream: (async function* () {
            yield { type: "text-delta", text: "Recovered on key 2" };
          })(),
        }));

      const res = await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "Pre-TTFT 429 deduplication",
      });
      await Promise.resolve();

      expect(res.executedModelId).toBe("google/gemini-3.8-flash");
      expect(await res.text).toBe("Recovered on key 2");
      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("google/gemini-3.8-flash", 0))).toBeDefined();
      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("google/gemini-3.8-flash", 1))).toBeUndefined();
      expect(mockStore.get(REDIS_KEYS.aiCurrentKeyIndex())).toBe(1);
      expect(sdkMocks.createGoogleGenerativeAIMock).toHaveBeenNthCalledWith(1, { apiKey: "key-1" });
      expect(sdkMocks.createGoogleGenerativeAIMock).toHaveBeenNthCalledWith(2, { apiKey: "key-2" });
    });

    it("retains single-call failure recording and key rotation for post-TTFT mid-stream onError", async () => {
      // 1. Post-TTFT 503 records failure once
      let capturedOnError503: ((ev: { error: unknown }) => Promise<void>) | undefined;
      sdkMocks.streamTextMock.mockImplementationOnce(
        (opts: { onError?: (ev: { error: unknown }) => Promise<void> }) => {
          capturedOnError503 = opts.onError;
          return {
            fullStream: (async function* () {
              yield { type: "text-delta", text: "First chunk" };
            })(),
          };
        }
      );

      await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "Post-TTFT 503",
      });
      await capturedOnError503?.({
        error: Object.assign(new Error("503 Mid-stream overload"), { status: 503 }),
      });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(mockStore.get(REDIS_KEYS.aiModelFailures("google/gemini-3.8-flash"))).toBe(1);

      // 2. Post-TTFT 429 rotates key once
      resetRedisMocks();
      let capturedOnError429: ((ev: { error: unknown }) => Promise<void>) | undefined;
      sdkMocks.streamTextMock.mockImplementationOnce(
        (opts: { onError?: (ev: { error: unknown }) => Promise<void> }) => {
          capturedOnError429 = opts.onError;
          return {
            fullStream: (async function* () {
              yield { type: "text-delta", text: "First chunk" };
            })(),
          };
        }
      );

      await executeStreamingGeneration({
        modelId: "google/gemini-3.8-flash",
        prompt: "Post-TTFT 429",
      });
      await capturedOnError429?.({
        error: Object.assign(new Error("429 Mid-stream rate limit"), { status: 429 }),
      });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(mockStore.get(REDIS_KEYS.aiKeyCooldown("google/gemini-3.8-flash", 0))).toBeDefined();
      expect(mockStore.get(REDIS_KEYS.aiCurrentKeyIndex())).toBe(1);
    });
  });
});
