import {
    generateText,
    streamText,
    Output,
    stepCountIs,
    type LanguageModel,
    type ToolSet,
    type TypedToolCall,
    type TypedToolResult,
    type StepResult,
} from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { z } from "zod";
import { getModelRegistryEntry } from "@/lib/metering/derivation";
import {
    getApiKeyForRequest,
    getApiKeys,
    confirmApiKeyUsage,
    forceKeyRotationAndGetKey,
    shouldRotateOnError,
    is503OrOverloadError,
    getModelCircuitState,
    tryAcquireHalfOpenProbe,
    releaseProbeLock,
    recordModelSuccess,
    recordModelFailure,
    classifyGeminiError,
    ROTATION_ERROR_CODES,
    KeyInfo,
    AllKeysExhaustedError,
    CircuitBreakerOpenError,
    RedisUnavailableError,
} from "./key-rotation";

const SINGLE_PASS_DECISION_PROVIDERS = new Set(["microsoft", "typesafe", "fastino"]);

/**
 * Error thrown when an AI provider is missing configuration (e.g. missing OPENAI_API_KEY)
 * or is a SINGLE_PASS_DECISION provider invoked through the generative AI SDK gateway.
 */
export class ProviderNotConfiguredError extends Error {
    public readonly provider: string;

    constructor(provider: string, message?: string) {
        super(
            message ??
                `AI provider '${provider}' is not configured or not supported for generative execution.`
        );
        this.name = "ProviderNotConfiguredError";
        this.provider = provider;
    }
}

export interface StreamingGenerationUsage {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cachedInputTokens?: number;
    reasoningTokens?: number;
}

export interface StreamingGenerationResult {
    fullStream: AsyncIterable<unknown>;
    textStream: AsyncIterable<string>;
    text: Promise<string>;
    usage: Promise<StreamingGenerationUsage>;
    executedModelId: string;
}

export interface ResolvedLanguageModel {
    provider: string;
    qualifiedModelId: string;
    modelInstance: LanguageModel;
    keyIndex: number;
    keyInfo?: KeyInfo;
}

/**
 * Dynamically resolve maximum retry attempts based on the configured key pool size.
 * Allows larger key pools (e.g. 10-20 keys) to rotate through healthy keys without early abortion.
 */
function getMaxRetryAttempts(): number {
    const keyCount = getApiKeys().length;
    return Math.min(Math.max(6, keyCount), 10);
}

// =========================================================================
// Modern Vercel AI SDK v7 Gateway Implementations
// =========================================================================

export interface ParsedQualifiedModelId {
    provider: string;
    providerModelName: string;
    qualifiedModelId: string;
}

/**
 * Parses a provider-qualified model identifier (e.g. `"google/gemini-3.8-flash"`)
 * into its provider namespace, provider-native model name, and canonical qualified ID.
 * Unprefixed model IDs default to the `"google"` provider.
 */
export function parseQualifiedModelId(qualifiedModelId: string): ParsedQualifiedModelId {
    const trimmed = qualifiedModelId.trim();
    const slashIndex = trimmed.indexOf("/");
    if (slashIndex > 0 && slashIndex < trimmed.length - 1) {
        return {
            provider: trimmed.slice(0, slashIndex),
            providerModelName: trimmed.slice(slashIndex + 1),
            qualifiedModelId: trimmed,
        };
    }

    return {
        provider: "google",
        providerModelName: trimmed,
        qualifiedModelId: trimmed,
    };
}

/**
 * Helper to obtain an initialized Google model instance with a rotated key.
 * Preserved for existing callers and unit tests.
 */
export async function getGoogleModel(
    modelId: string,
    existingKeyInfo?: KeyInfo
): Promise<{
    provider: ReturnType<typeof createGoogleGenerativeAI>;
    modelInstance: ReturnType<ReturnType<typeof createGoogleGenerativeAI>>;
    keyIndex: number;
    keyInfo: KeyInfo;
}> {
    const parsed = parseQualifiedModelId(modelId);
    const keyInfo = existingKeyInfo || (await getApiKeyForRequest(parsed.qualifiedModelId));
    const provider = createGoogleGenerativeAI({ apiKey: keyInfo.key });
    const modelInstance = provider(parsed.providerModelName);
    return {
        provider,
        modelInstance,
        keyIndex: keyInfo.index,
        keyInfo,
    };
}

/**
 * Resolves a provider-qualified model ID into a concrete AI SDK v7 `LanguageModel` instance.
 * Supports `"google"`, `"openai"` (fail-closed when `OPENAI_API_KEY` is missing),
 * and rejects `SINGLE_PASS_DECISION` providers with `ProviderNotConfiguredError`.
 */
export async function resolveLanguageModel(
    qualifiedModelId: string,
    existingKeyInfo?: KeyInfo
): Promise<ResolvedLanguageModel> {
    const parsed = parseQualifiedModelId(qualifiedModelId);

    let registryEntry: ReturnType<typeof getModelRegistryEntry> | undefined;
    try {
        registryEntry = getModelRegistryEntry(parsed.qualifiedModelId);
    } catch {
        // Ignore unregistered model IDs (e.g. unit test fixtures or dynamic model names)
    }

    if (registryEntry?.executionMode === "SINGLE_PASS_DECISION") {
        throw new ProviderNotConfiguredError(
            parsed.provider,
            `Model '${parsed.qualifiedModelId}' has executionMode 'SINGLE_PASS_DECISION' and must be invoked via SystemOneProvider / single-pass conformal triage rather than the generative AI SDK gateway.`
        );
    }

    switch (parsed.provider) {
        case "google": {
            const { modelInstance, keyIndex, keyInfo } = await getGoogleModel(
                parsed.qualifiedModelId,
                existingKeyInfo
            );
            return {
                provider: "google",
                qualifiedModelId: parsed.qualifiedModelId,
                modelInstance: modelInstance as unknown as LanguageModel,
                keyIndex,
                keyInfo,
            };
        }
        case "openai": {
            const apiKey = process.env.OPENAI_API_KEY?.trim();
            if (!apiKey) {
                throw new ProviderNotConfiguredError(
                    "openai",
                    "OPENAI_API_KEY is not configured."
                );
            }
            const openai = createOpenAI({ apiKey });
            return {
                provider: "openai",
                qualifiedModelId: parsed.qualifiedModelId,
                modelInstance: openai(parsed.providerModelName) as unknown as LanguageModel,
                keyIndex: -1,
            };
        }
        default: {
            if (SINGLE_PASS_DECISION_PROVIDERS.has(parsed.provider)) {
                throw new ProviderNotConfiguredError(
                    parsed.provider,
                    `Provider '${parsed.provider}' is a SINGLE_PASS_DECISION provider and cannot be invoked as a generative language model.`
                );
            }
            throw new ProviderNotConfiguredError(
                parsed.provider,
                `Unsupported AI provider '${parsed.provider}' for model '${parsed.qualifiedModelId}'.`
            );
        }
    }
}

/**
 * Returns true if the error reflects configuration, client input, cancellation,
 * key-pool exhaustion, or circuit state rather than upstream model health.
 */
function isNonModelHealthError(error: unknown): boolean {
    if (
        error instanceof AllKeysExhaustedError ||
        error instanceof ProviderNotConfiguredError ||
        error instanceof RedisUnavailableError ||
        error instanceof CircuitBreakerOpenError
    ) {
        return true;
    }
    if (error instanceof Error && error.name === "AbortError") {
        return true;
    }
    const classification = classifyGeminiError(error);
    return (
        classification.category === "cancelled" ||
        classification.category === "invalid_request" ||
        classification.category === "quota" ||
        classification.category === "authentication"
    );
}

function createAbortError(message = "The operation was aborted"): Error {
    const abortErr = new Error(message);
    abortErr.name = "AbortError";
    return abortErr;
}

function enqueueFallbackModels(
    modelId: string,
    queue: string[],
    visitedModels: Set<string>
): void {
    try {
        const entry = getModelRegistryEntry(modelId);
        for (const fallbackId of entry.fallbackModelIds ?? []) {
            const normalized = parseQualifiedModelId(fallbackId).qualifiedModelId;
            if (!visitedModels.has(normalized)) {
                visitedModels.add(normalized);
                queue.push(normalized);
            }
        }
    } catch {
        // Model may be an unregistered test identifier; no fallback chain available.
    }
}

async function acquireModelCircuitAccess(modelId: string): Promise<{ isProbe: boolean }> {
    const circuitState = await getModelCircuitState(modelId);
    if (circuitState === "open") {
        throw new CircuitBreakerOpenError(modelId);
    }

    if (circuitState === "half-open") {
        const wonProbe = await tryAcquireHalfOpenProbe(modelId);
        if (!wonProbe) {
            throw new CircuitBreakerOpenError(modelId);
        }
        return { isProbe: true };
    }

    return { isProbe: false };
}

function extractTextDeltaFromPart(part: unknown): string | null {
    if (!part || typeof part !== "object") return null;
    const p = part as { type?: string; text?: string; textDelta?: string; delta?: string };
    if (p.type !== "text-delta") return null;
    return p.text ?? p.textDelta ?? p.delta ?? null;
}

function extractErrorFromPart(part: unknown): Error | null {
    if (!part || typeof part !== "object") return null;
    const p = part as { type?: string; error?: unknown };
    if (p.type !== "error") return null;
    return p.error instanceof Error
        ? p.error
        : new Error(String(p.error ?? "AI stream emitted an error part"));
}

function buildReplayableStreamingResult(
    first: IteratorResult<unknown>,
    iterator: AsyncIterator<unknown>,
    rawResult: {
        usage?: Promise<StreamingGenerationUsage>;
    },
    executedModelId: string
): StreamingGenerationResult {
    const bufferedParts: unknown[] = !first.done ? [first.value] : [];
    let streamDone = first.done === true;
    let streamError: unknown = null;
    let pendingPull: Promise<void> | null = null;

    const pullNext = async (): Promise<void> => {
        if (streamDone || streamError) return;
        if (!pendingPull) {
            pendingPull = (async () => {
                try {
                    const next = await iterator.next();
                    if (next.done) {
                        streamDone = true;
                        return;
                    }
                    const partError = extractErrorFromPart(next.value);
                    if (partError) {
                        streamError = partError;
                        return;
                    }
                    bufferedParts.push(next.value);
                } catch (err) {
                    streamError = err;
                } finally {
                    pendingPull = null;
                }
            })();
        }
        await pendingPull;
    };

    const fullStream: AsyncIterable<unknown> = {
        async *[Symbol.asyncIterator]() {
            let idx = 0;
            while (true) {
                while (idx < bufferedParts.length) {
                    yield bufferedParts[idx++];
                }
                if (streamError) {
                    throw streamError;
                }
                if (streamDone) {
                    return;
                }
                await pullNext();
            }
        },
    };

    const textStream: AsyncIterable<string> = {
        async *[Symbol.asyncIterator]() {
            for await (const part of fullStream) {
                const delta = extractTextDeltaFromPart(part);
                if (delta) {
                    yield delta;
                }
            }
        },
    };

    const defaultUsage: Promise<StreamingGenerationUsage> = rawResult.usage ??
        Promise.resolve({
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
        });

    return {
        fullStream,
        textStream,
        get text(): Promise<string> {
            return (async () => {
                let collected = "";
                for await (const chunk of textStream) {
                    collected += chunk;
                }
                return collected;
            })();
        },
        usage: defaultUsage,
        executedModelId,
    };
}

/**
 * Execute structured generation using Vercel AI SDK v7 `generateText` with `Output.object`.
 * Adheres to AI SDK v7 deprecation policy (using generateText + Output.object instead of deprecated generateObject).
 * Integrated with distributed Redis key rotation, circuit breaker protection, and 503/open fallback chain.
 */
export async function executeStructuredGeneration<T>(options: {
    modelId: string;
    schema: z.ZodType<T>;
    prompt: string;
    system?: string;
    maxRetries?: number;
    abortSignal?: AbortSignal;
}): Promise<{
    object: T;
    usage: { inputTokens: number; outputTokens: number; totalTokens: number };
    finishReason: string;
    modelId: string;
    executedModelId: string;
}> {
    if (options.abortSignal?.aborted) {
        throw createAbortError();
    }

    const initialQualifiedModelId = parseQualifiedModelId(options.modelId).qualifiedModelId;
    const visitedModels = new Set<string>([initialQualifiedModelId]);
    const candidateQueue: string[] = [initialQualifiedModelId];
    let lastError: Error | null = null;

    for (let qIdx = 0; qIdx < candidateQueue.length; qIdx++) {
        const activeModelId = candidateQueue[qIdx];
        let isProbe = false;

        try {
            const access = await acquireModelCircuitAccess(activeModelId);
            isProbe = access.isProbe;
        } catch (err) {
            if (err instanceof CircuitBreakerOpenError) {
                lastError = err;
                enqueueFallbackModels(activeModelId, candidateQueue, visitedModels);
                continue;
            }
            throw err;
        }

        let retries = options.maxRetries ?? getMaxRetryAttempts();
        let currentKeyInfo: KeyInfo | null = null;
        let shouldFallback = false;

        while (retries > 0) {
            if (options.abortSignal?.aborted) {
                if (isProbe) releaseProbeLock(activeModelId).catch(() => {});
                throw createAbortError();
            }

            try {
                const resolved = await resolveLanguageModel(
                    activeModelId,
                    currentKeyInfo ?? undefined
                );
                currentKeyInfo = resolved.keyInfo ?? null;

                const result = await generateText({
                    model: resolved.modelInstance,
                    system: options.system,
                    prompt: options.prompt,
                    output: Output.object({ schema: options.schema }),
                    maxRetries: 0,
                    abortSignal: options.abortSignal,
                });

                if (resolved.provider === "google" && resolved.keyIndex >= 0) {
                    await confirmApiKeyUsage(resolved.keyIndex);
                }
                await recordModelSuccess(activeModelId);

                return {
                    object: result.output as T,
                    usage: {
                        inputTokens: result.usage?.inputTokens ?? 0,
                        outputTokens: result.usage?.outputTokens ?? 0,
                        totalTokens: result.usage?.totalTokens ?? 0,
                    },
                    finishReason: String(result.finishReason ?? "stop"),
                    modelId: activeModelId,
                    executedModelId: activeModelId,
                };
            } catch (error: unknown) {
                lastError = error as Error;
                const classification = classifyGeminiError(error);

                if (options.abortSignal?.aborted || classification.category === "cancelled") {
                    if (isProbe) releaseProbeLock(activeModelId).catch(() => {});
                    throw createAbortError();
                }

                if (isProbe) {
                    releaseProbeLock(activeModelId).catch(() => {});
                    isProbe = false;
                }

                if (
                    error instanceof ProviderNotConfiguredError ||
                    error instanceof AllKeysExhaustedError ||
                    error instanceof RedisUnavailableError ||
                    classification.category === "invalid_request"
                ) {
                    throw error;
                }

                if (classification.category === "overload" || is503OrOverloadError(error)) {
                    await recordModelFailure(activeModelId).catch(() => {});
                    shouldFallback = true;
                    break;
                }

                const provider = parseQualifiedModelId(activeModelId).provider;
                if (
                    provider === "google" &&
                    (classification.retryableWithKey || shouldRotateOnError(error))
                ) {
                    console.warn(
                        `[AI Gateway] Structured generation failed on key index ${currentKeyInfo?.index ?? "unknown"}: ${classification.reason}. Rotating key and retrying...`
                    );
                    currentKeyInfo = await forceKeyRotationAndGetKey(
                        error,
                        activeModelId,
                        currentKeyInfo?.index
                    );
                    retries--;
                    continue;
                }

                if (!isNonModelHealthError(error)) {
                    await recordModelFailure(activeModelId).catch(() => {});
                }
                throw error;
            }
        }

        if (isProbe) {
            releaseProbeLock(activeModelId).catch(() => {});
        }

        if (shouldFallback) {
            enqueueFallbackModels(activeModelId, candidateQueue, visitedModels);
            continue;
        }

        if (lastError && !isNonModelHealthError(lastError)) {
            await recordModelFailure(activeModelId).catch(() => {});
        }
        throw (
            lastError ||
            new Error("Failed to execute structured generation after maximum retries")
        );
    }

    throw (
        lastError ||
        new Error("Failed to execute structured generation across primary and fallback models")
    );
}

/**
 * Execute multi-step agent tool-calling generation using Vercel AI SDK v7 `generateText` with `stopWhen: stepCountIs(...)`.
 * Integrated with distributed Redis key rotation, circuit breaker protection, and 503/open fallback chain.
 */
export async function executeToolAgentGeneration(options: {
    modelId: string;
    tools: ToolSet;
    prompt: string;
    system?: string;
    maxSteps?: number;
    abortSignal?: AbortSignal;
}): Promise<{
    text: string;
    toolCalls: TypedToolCall<ToolSet>[];
    toolResults: TypedToolResult<ToolSet>[];
    steps: StepResult<ToolSet>[];
    usage: { inputTokens: number; outputTokens: number; totalTokens: number };
    finishReason: string;
    modelId: string;
    executedModelId: string;
}> {
    if (options.abortSignal?.aborted) {
        throw createAbortError();
    }

    const initialQualifiedModelId = parseQualifiedModelId(options.modelId).qualifiedModelId;
    const visitedModels = new Set<string>([initialQualifiedModelId]);
    const candidateQueue: string[] = [initialQualifiedModelId];
    let lastError: Error | null = null;

    for (let qIdx = 0; qIdx < candidateQueue.length; qIdx++) {
        const activeModelId = candidateQueue[qIdx];
        let isProbe = false;

        try {
            const access = await acquireModelCircuitAccess(activeModelId);
            isProbe = access.isProbe;
        } catch (err) {
            if (err instanceof CircuitBreakerOpenError) {
                lastError = err;
                enqueueFallbackModels(activeModelId, candidateQueue, visitedModels);
                continue;
            }
            throw err;
        }

        let retries = getMaxRetryAttempts();
        let currentKeyInfo: KeyInfo | null = null;
        let shouldFallback = false;

        while (retries > 0) {
            if (options.abortSignal?.aborted) {
                if (isProbe) releaseProbeLock(activeModelId).catch(() => {});
                throw createAbortError();
            }

            try {
                const resolved = await resolveLanguageModel(
                    activeModelId,
                    currentKeyInfo ?? undefined
                );
                currentKeyInfo = resolved.keyInfo ?? null;

                const result = await generateText({
                    model: resolved.modelInstance,
                    system: options.system,
                    prompt: options.prompt,
                    tools: options.tools,
                    stopWhen: stepCountIs(options.maxSteps ?? 6),
                    maxRetries: 0,
                    abortSignal: options.abortSignal,
                });

                if (resolved.provider === "google" && resolved.keyIndex >= 0) {
                    await confirmApiKeyUsage(resolved.keyIndex);
                }
                await recordModelSuccess(activeModelId);

                return {
                    text: result.text,
                    toolCalls: result.toolCalls ?? [],
                    toolResults: result.toolResults ?? [],
                    steps: result.steps ?? [],
                    usage: {
                        inputTokens: result.usage?.inputTokens ?? 0,
                        outputTokens: result.usage?.outputTokens ?? 0,
                        totalTokens: result.usage?.totalTokens ?? 0,
                    },
                    finishReason: String(result.finishReason ?? "stop"),
                    modelId: activeModelId,
                    executedModelId: activeModelId,
                };
            } catch (error: unknown) {
                lastError = error as Error;
                const classification = classifyGeminiError(error);

                if (options.abortSignal?.aborted || classification.category === "cancelled") {
                    if (isProbe) releaseProbeLock(activeModelId).catch(() => {});
                    throw createAbortError();
                }

                if (isProbe) {
                    releaseProbeLock(activeModelId).catch(() => {});
                    isProbe = false;
                }

                if (
                    error instanceof ProviderNotConfiguredError ||
                    error instanceof AllKeysExhaustedError ||
                    error instanceof RedisUnavailableError ||
                    classification.category === "invalid_request"
                ) {
                    throw error;
                }

                if (classification.category === "overload" || is503OrOverloadError(error)) {
                    await recordModelFailure(activeModelId).catch(() => {});
                    shouldFallback = true;
                    break;
                }

                const provider = parseQualifiedModelId(activeModelId).provider;
                if (
                    provider === "google" &&
                    (classification.retryableWithKey || shouldRotateOnError(error))
                ) {
                    console.warn(
                        `[AI Gateway] Tool agent generation failed on key index ${currentKeyInfo?.index ?? "unknown"}: ${classification.reason}. Rotating key and retrying...`
                    );
                    currentKeyInfo = await forceKeyRotationAndGetKey(
                        error,
                        activeModelId,
                        currentKeyInfo?.index
                    );
                    retries--;
                    continue;
                }

                if (!isNonModelHealthError(error)) {
                    await recordModelFailure(activeModelId).catch(() => {});
                }
                throw error;
            }
        }

        if (isProbe) {
            releaseProbeLock(activeModelId).catch(() => {});
        }

        if (shouldFallback) {
            enqueueFallbackModels(activeModelId, candidateQueue, visitedModels);
            continue;
        }

        if (lastError && !isNonModelHealthError(lastError)) {
            await recordModelFailure(activeModelId).catch(() => {});
        }
        throw (
            lastError ||
            new Error("Failed to execute tool agent generation after maximum retries")
        );
    }

    throw (
        lastError ||
        new Error("Failed to execute tool agent generation across primary and fallback models")
    );
}

/**
 * Execute streaming text generation using Vercel AI SDK v7 `streamText`.
 * Probes `fullStream` in a pre-TTFT bounded retry/key-rotation loop, replays the initial
 * non-error part across `fullStream`, `textStream`, and `text`, walks `fallbackModelIds`
 * on 503 / `CircuitBreakerOpenError`, and releases half-open probe locks on abort.
 */
export async function executeStreamingGeneration(options: {
    modelId: string;
    prompt: string;
    system?: string;
    abortSignal?: AbortSignal;
}): Promise<StreamingGenerationResult> {
    if (options.abortSignal?.aborted) {
        throw createAbortError("Stream aborted before initialization");
    }

    const initialQualifiedModelId = parseQualifiedModelId(options.modelId).qualifiedModelId;
    const visitedModels = new Set<string>([initialQualifiedModelId]);
    const candidateQueue: string[] = [initialQualifiedModelId];
    let lastError: Error | null = null;

    for (let qIdx = 0; qIdx < candidateQueue.length; qIdx++) {
        const activeModelId = candidateQueue[qIdx];
        let isProbe = false;

        try {
            const access = await acquireModelCircuitAccess(activeModelId);
            isProbe = access.isProbe;
        } catch (err) {
            if (err instanceof CircuitBreakerOpenError) {
                lastError = err;
                enqueueFallbackModels(activeModelId, candidateQueue, visitedModels);
                continue;
            }
            throw err;
        }

        let retries = getMaxRetryAttempts();
        let currentKeyInfo: KeyInfo | null = null;
        let shouldFallback = false;

        while (retries > 0) {
            if (options.abortSignal?.aborted) {
                if (isProbe) releaseProbeLock(activeModelId).catch(() => {});
                throw createAbortError("Stream aborted before initialization");
            }

            let probeReleased = false;
            const releaseProbeOnce = () => {
                if (isProbe && !probeReleased) {
                    probeReleased = true;
                    isProbe = false;
                    releaseProbeLock(activeModelId).catch(() => {});
                }
            };

            const onAbort = () => {
                releaseProbeOnce();
            };

            if (isProbe && options.abortSignal) {
                options.abortSignal.addEventListener("abort", onAbort, { once: true });
            }

            const cleanupAbortListener = () => {
                if (options.abortSignal) {
                    options.abortSignal.removeEventListener("abort", onAbort);
                }
            };

            let preTtftProbeActive = true;

            try {
                const resolved = await resolveLanguageModel(
                    activeModelId,
                    currentKeyInfo ?? undefined
                );
                currentKeyInfo = resolved.keyInfo ?? null;

                const streamResult = streamText({
                    model: resolved.modelInstance,
                    system: options.system,
                    prompt: options.prompt,
                    maxRetries: 0,
                    abortSignal: options.abortSignal,
                    onFinish: async () => {
                        cleanupAbortListener();
                        probeReleased = true;
                        isProbe = false;
                        try {
                            if (resolved.provider === "google" && resolved.keyIndex >= 0) {
                                await confirmApiKeyUsage(resolved.keyIndex);
                            }
                            await recordModelSuccess(activeModelId);
                        } catch {
                            // Suppress confirmation errors
                        }
                    },
                    onError: async ({ error }) => {
                        cleanupAbortListener();
                        releaseProbeOnce();
                        if (preTtftProbeActive) {
                            return;
                        }
                        if (is503OrOverloadError(error)) {
                            recordModelFailure(activeModelId).catch(() => {});
                        } else if (
                            resolved.provider === "google" &&
                            shouldRotateOnError(error)
                        ) {
                            forceKeyRotationAndGetKey(
                                error,
                                activeModelId,
                                resolved.keyIndex >= 0 ? resolved.keyIndex : undefined
                            ).catch(() => {});
                        }
                    },
                });

                const rawAny = streamResult as unknown as {
                    fullStream?: AsyncIterable<unknown>;
                    textStream?: AsyncIterable<string>;
                    text?: Promise<string>;
                    usage?: Promise<StreamingGenerationUsage>;
                };

                if (rawAny.fullStream) {
                    const iterator = rawAny.fullStream[Symbol.asyncIterator]();
                    const first = await iterator.next();

                    if (!first.done) {
                        const partError = extractErrorFromPart(first.value);
                        if (partError) {
                            throw partError;
                        }
                    }

                    preTtftProbeActive = false;

                    return buildReplayableStreamingResult(
                        first,
                        iterator,
                        { usage: rawAny.usage },
                        activeModelId
                    );
                }

                // Fallback shape for unit test mocks that omit `fullStream`
                preTtftProbeActive = false;
                const fallbackTextStream: AsyncIterable<string> =
                    rawAny.textStream ??
                    (async function* () {
                        // Empty stream
                    })();
                const fallbackFullStream: AsyncIterable<unknown> = (async function* () {
                    for await (const chunk of fallbackTextStream) {
                        yield { type: "text-delta", text: chunk };
                    }
                })();

                return {
                    fullStream: fallbackFullStream,
                    textStream: fallbackTextStream,
                    text:
                        rawAny.text ??
                        (async () => {
                            let collected = "";
                            for await (const chunk of fallbackTextStream) {
                                collected += chunk;
                            }
                            return collected;
                        })(),
                    usage:
                        rawAny.usage ??
                        Promise.resolve({
                            inputTokens: 0,
                            outputTokens: 0,
                            totalTokens: 0,
                        }),
                    executedModelId: activeModelId,
                };
            } catch (err: unknown) {
                cleanupAbortListener();
                releaseProbeOnce();
                lastError = err as Error;
                const classification = classifyGeminiError(err);

                if (options.abortSignal?.aborted || classification.category === "cancelled") {
                    throw createAbortError("Stream aborted");
                }

                if (
                    err instanceof ProviderNotConfiguredError ||
                    err instanceof AllKeysExhaustedError ||
                    err instanceof RedisUnavailableError ||
                    classification.category === "invalid_request"
                ) {
                    throw err;
                }

                if (classification.category === "overload" || is503OrOverloadError(err)) {
                    await recordModelFailure(activeModelId).catch(() => {});
                    shouldFallback = true;
                    break;
                }

                const provider = parseQualifiedModelId(activeModelId).provider;
                if (
                    provider === "google" &&
                    (classification.retryableWithKey || shouldRotateOnError(err))
                ) {
                    console.warn(
                        `[AI Gateway] Streaming generation failed pre-TTFT on key index ${currentKeyInfo?.index ?? "unknown"}: ${classification.reason}. Rotating key and retrying...`
                    );
                    currentKeyInfo = await forceKeyRotationAndGetKey(
                        err,
                        activeModelId,
                        currentKeyInfo?.index
                    );
                    retries--;
                    continue;
                }

                if (!isNonModelHealthError(err)) {
                    await recordModelFailure(activeModelId).catch(() => {});
                }
                throw err;
            }
        }

        if (shouldFallback) {
            enqueueFallbackModels(activeModelId, candidateQueue, visitedModels);
            continue;
        }

        if (lastError && !isNonModelHealthError(lastError)) {
            await recordModelFailure(activeModelId).catch(() => {});
        }
        throw (
            lastError ||
            new Error("Failed to execute streaming generation after maximum retries")
        );
    }

    throw (
        lastError ||
        new Error("Failed to execute streaming generation across primary and fallback models")
    );
}

// Re-export ROTATION_ERROR_CODES & CircuitBreakerOpenError for external use
export { ROTATION_ERROR_CODES, CircuitBreakerOpenError };
