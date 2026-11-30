# AI Models Configuration Guide (`models.config.json`)

This guide explains how to configure, calibrate, and update AI models in the Elixent platform without modifying core orchestration or billing code.

## File Location

```text
src/config/models.config.json
```

---

## 1. Lean Dynamic Model Registry Architecture

All AI models in Elixent are governed by the **Lean Dynamic Model Registry** under the root `"models"` object in `src/config/models.config.json` and typed via `ModelRegistryEntry` in `src/lib/metering/derivation.ts`.

Each model entry defines:
- **`modelId`**: Provider-qualified identifier (`provider/model`, e.g., `google/gemini-3.8-flash` or `openai/gpt-6-luna-decisions`).
- **`executionMode`**: Metering and execution paradigm (`"SINGLE_PASS_DECISION" | "DISCRETE_THINKING" | "STREAMING_GENERATIVE"`).
- **`V`**: Reference output velocity in tokens/second for streaming chunk derivation (`0` for `SINGLE_PASS_DECISION`).
- **`creditsPer1kInput`**: Credit rate per 1,000 uncached input tokens (`tokensToMicroCredits(tokens, rate)` where `1 Credit = 1,000,000 Micro-Credits`).
- **`creditsPer1kCacheRead`**: Credit rate per 1,000 cached input tokens (`number | null`). `null` indicates the model does not support prompt context caching (so cached tokens bill at `creditsPer1kInput`).
- **`creditsPer1kOutput`**: Credit rate per 1,000 generated output tokens, inclusive of reasoning tokens (`0` for all `SINGLE_PASS_DECISION` entries).
- **`fallbackModelIds`** *(optional, generative models)*: Ordered array of failover candidates traversed by `executeStreamingGeneration` in `src/lib/ai/client.ts` on `503` overload or `CircuitBreakerOpenError` (`visitedModels` enforces acyclicity).
- **`offlineCalibration`** *(System 1 models)*: Paired offline conformal calibration table (`ModelOfflineCalibrationTable` with `unified` + optional `en`/`ar` `LocaleCalibrationPartition` quantiles across `STRICT_05`, `MODERATE_10`, and `RELAXED_20`, validated fail-closed at startup by `validateOfflineCalibrationTable` in `src/lib/jev/calibration-store.ts`, or `null` for System 2 streaming models). Legacy `calibrationPriors` entries were permanently retired in `v0.33.0` (Phase 4).

---

## 2. Registered Models in `src/config/models.config.json`

| Model ID | Execution Mode | `V` | Input / 1k | Cache Read / 1k | Output / 1k | `fallbackModelIds` / Calibration |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `google/gemini-decision-1` | `SINGLE_PASS_DECISION` | `0` | `0.10` | `null` | `0` | `offlineCalibration` (`STRICT_05` / `MODERATE_10` / `RELAXED_20`) |
| `openai/gpt-6-luna-decisions` | `SINGLE_PASS_DECISION` | `0` | `0.20` | `0.05` | `0` | `offlineCalibration` (`STRICT_05` / `MODERATE_10` / `RELAXED_20`) |
| `microsoft/decision-1` | `SINGLE_PASS_DECISION` | `0` | `0.10` | `0.02` | `0` | `offlineCalibration` (`STRICT_05` / `MODERATE_10` / `RELAXED_20`) |
| `typesafe/jev-1.13` | `SINGLE_PASS_DECISION` | `0` | `0.042` | `null` | `0` | `offlineCalibration` (`STRICT_05` / `MODERATE_10` / `RELAXED_20`) |
| `fastino/glide` | `SINGLE_PASS_DECISION` | `0` | `0.15` | `null` | `0` | `offlineCalibration` (`STRICT_05` / `MODERATE_10` / `RELAXED_20`) |
| `google/gemini-4-argon` | `STREAMING_GENERATIVE` | `100` | `1.25` | `0.3125` | `5.00` | `["google/gemini-3.1-pro", "google/gemini-3.8-flash"]` |
| `google/gemini-3.8-flash` | `STREAMING_GENERATIVE` | `120` | `0.15` | `0.0375` | `0.60` | `["google/gemini-3.1-pro"]` |
| `google/gemini-3.1-pro` | `STREAMING_GENERATIVE` | `95` | `1.25` | `0.3125` | `5.00` | `["google/gemini-3.8-flash"]` |

---

## 3. Multi-Provider AI Gateway Integration (`src/lib/ai/client.ts`)

Generative model invocations pass through `resolveLanguageModel(qualifiedModelId)` in `src/lib/ai/client.ts`, backed by the Redis rotation pool and 3-state circuit breaker in `src/lib/ai/key-rotation.ts` (`REDIS_KEYS.ai*`):

- **`parseQualifiedModelId(modelId)`**: Parses `provider/modelName` identifiers and enforces qualified names.
- **`resolveLanguageModel(qualifiedModelId)`**:
  - Checks `getModelRegistryEntry(qualifiedModelId)` and throws `ProviderNotConfiguredError` for all `SINGLE_PASS_DECISION` models (which must execute via single-pass triage rather than the generative AI SDK gateway).
  - Resolves `"google"` models via `@ai-sdk/google` + Redis-rotated `GEMINI_KEY_1..20` (`getGoogleModel`) and `"openai"` models via `@ai-sdk/openai` (failing closed with `ProviderNotConfiguredError` when `OPENAI_API_KEY` is missing).
- **`executeStructuredGeneration<T>`**, **`executeToolAgentGeneration`**, and **`executeStreamingGeneration`**:
  - Execute `generateObject`, `generateText`, and `streamText` with `isNonModelHealthError` protection, model-scoped `429` cooldowns (`ai:key_cooldown:${modelId}:${keyIndex}`), global `401` key disablement (`ai:key_disabled:${keyIndex}`), pre-TTFT `fullStream` error probing and replay (`StreamingGenerationResult.executedModelId`) guarded by `preTtftProbeActive` for single-invocation error accounting, and acyclic `fallbackModelIds` circuit-breaker failover.

---

## 4. How to Add or Update a Model

1. **Add or update the entry in `src/config/models.config.json`** under `"models"`:
   - Set `creditsPer1kCacheRead` to `null` (never `0`) if the provider/model does not support context caching.
   - Set `V: 0`, `creditsPer1kOutput: 0`, and populate `offlineCalibration` for `SINGLE_PASS_DECISION` models; configure `fallbackModelIds` for `STREAMING_GENERATIVE` models.
2. **Verify against derivation, gateway, calibration, and contract suites:**
   ```bash
   npx vitest run src/test/metering/derivation-and-lua.unit.test.ts src/test/metering/wave1-contracts.unit.test.ts src/test/ai/ai-wave1-gateway.test.ts src/test/ai/ai-client.test.ts src/test/jev/calibration-store-v2.unit.test.ts src/test/jev/system-one-provider.unit.test.ts
   ```
