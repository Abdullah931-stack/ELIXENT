# Software Requirements Specification (SRS-04): Multi-Provider AI Gateway Routing and Open-Ceiling Wallet-Bounded Credit Metering

| Standard Field              | Approved Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Document ID** | `ELIXENT-SRS-04-AI-GATEWAY-METERING` |
| **Classification**          | `SOFTWARE REQUIREMENTS SPECIFICATION (SUBSYSTEM 4 OF 6)`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Governing ADRs**          | [`ADR-004`](../architecture/01_architecture_vision_and_adrs.md), [`ADR-007`](../architecture/adrs/adr_007_dual_plane_separation_and_als_request_context.md), [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md), [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md)                                      |
| **Companion ADRs & SRS**    | [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md) · [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md), [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md)     |
| **Reference Baseline**      | `Elixent v0.29.0` (`Vite 6 SPA + TanStack Router + Hono RPC`)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Target Repository Scope** | `../../src/config/models.config.json`, `../../src/lib/ai/client.ts`, `../../src/lib/ai/key-rotation.ts`, `../../src/lib/redis.ts`, `../../src/lib/metering/constants.ts`, `../../src/lib/metering/derivation.ts`, `../../src/lib/metering/node-gate.ts`, `../../src/lib/metering/lua-scripts.ts`, `../../src/lib/metering/stream-governor.ts`, `../../src/core/agent/engine/runner.ts`, `../../src/server/routes/agent.routes.ts`, `../../src/server/routes/rpc.routes.ts`, `../../src/server/services/ai-settlement-service.ts`, `../../src/components/agent/chat-panel.tsx`, `../../src/client/routes/dashboard-page.tsx`, `../../src/client/routes/account-page.tsx` |
| **Status**                  | `PLANNED / ACCEPTED — Architectural Stabilization` *(Baseline Core Implemented & Verified in v0.29.0; Extensions Tagged `(Planned / New)`)*                                                                                                                                                                                                                                                                                                                                    |

---

## 1. Purpose, Scope & Architectural Traceability

This Software Requirements Specification (**SRS-04**) defines the multi-provider model registry and prefix-routing contract (`google/`, `openai/`, `microsoft/`, `typesafe/`, `fastino/`), gateway resilience hardening (per-model key cooldowns, circuit-breaker hygiene, pre-TTFT streaming retries, `fullStream` error propagation, and `503` fallback chains), manual `System 2` model selection, open-ceiling wallet-bounded credit metering (`Zero Per-Task Credit Ceiling`), single-layer node accounting via `withMeteredNodeGate`, atomic Redis Lua script safety guards, post-stream settlement flushing, and brand-agnostic Redis key prefix standardization (`credit:*`, `calibration:*`, `ai:*`).

### 1.1. Requirement Traceability Matrix

| Requirement Group         | Governing ADR(s)                                                                                                                                                                                                                   | Target Source Modules                                                                                                                                                                                                                  | Core Engineering Objective                                                                                                                                                                                                                                                                                                                        |
| :------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`REQ-MODEL-01 .. 05`**  | [`ADR-004`](../architecture/01_architecture_vision_and_adrs.md), [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) | `../../src/config/models.config.json`, `../../src/lib/metering/derivation.ts`, `../../src/lib/ai/client.ts`, `../../src/lib/ai/key-rotation.ts`, `../../src/components/agent/chat-panel.tsx`                                          | Register `google/gemini-decision-1` and align `fastino/glide` & `typesafe/jev-1.13` rates/modes (`SINGLE_PASS_DECISION`, `V: 0`, `$0` output); widen `creditsPer1kCacheRead` to `number \| null`; dispatch multi-provider SDK resolution (`google/*`, `openai/*`); harden per-`(modelId, keyIndex)` `429` cooldowns, circuit-breaker exclusions, pre-TTFT streaming retries, `fullStream` error consumption, and `503` model fallback chains. |
| **`REQ-METER-01 .. 07`**  | [`ADR-004`](../architecture/01_architecture_vision_and_adrs.md), [`ADR-007`](../architecture/adrs/adr_007_dual_plane_separation_and_als_request_context.md), [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md), [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md) | `../../src/lib/metering/derivation.ts`, `../../src/lib/metering/node-gate.ts`, `../../src/lib/metering/lua-scripts.ts`, `../../src/lib/metering/stream-governor.ts`, `../../src/core/agent/engine/runner.ts`, `../../src/server/routes/agent.routes.ts`, `../../src/server/routes/rpc.routes.ts`, `../../src/server/services/ai-settlement-service.ts`, `../../src/client/routes/dashboard-page.tsx`, `../../src/client/routes/account-page.tsx` | Enforce zero per-task credit ceiling and single-layer production metering via `withMeteredNodeGate` (`Nodes 2, 3, 4, 5, 8, 9` + `post_settlement_viability_gate_node`); bill exact `NodeExecutionResult.usage` / `actualTotalCostMicro` with `100%` abort refund and accurate `settlementPayload` (`modelId`, `inputTokens`, `reasoningTokens`); bind `stepAttempt` to `ctx.currentStepIndex`; harden `RESERVE_OR_EXTEND_LUA` and `SETTLE_OPERATION_LUA` (non-negative guard, `ABORTED` `step_done` guard, overrun debit, `cjson.null` evicted-wallet guard); relocate `scheduleAfterResponse` settlement flush into single-flight post-stream `finally`/`cancel`; reconcile `/api/rpc/billing/credit-balance` with pending Redis settlements and preserve fractional credit display. |
| **`REQ-REDIS-PREFIX-01`** | [`ADR-004`](../architecture/01_architecture_vision_and_adrs.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md)                                                      | `../../src/lib/metering/constants.ts`, `../../src/lib/redis.ts`, `../../src/lib/ai/key-rotation.ts`, `../../src/lib/jev/calibration-store.ts`                                                                                         | Standardize all Redis key prefixes to domain-neutral `credit:*`, `calibration:drift:global:*`, `calibration:drift:user:*:*`, and `ai:*` (retiring legacy `gemini:*` and `calibration:window:*` keys).                                                                                                                                               |

### 1.2. Inter-Subsystem Ownership Boundaries

To enforce Single Source of Truth (`SSOT`) boundaries across `SRS-01` through `SRS-06`:

- **[`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md):** Owns the 9 canonical graph nodes, `post_settlement_viability_gate_node` topology, `G-01..G-06` routing predicates, `ElixentNativeGraphRunner` loop execution, and `agent_checkpoints` encryption/compression.
- **[`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md):** Owns `SystemOneProvider` transport batching/chunking, locale detection, dual-space conformal triage equations, `ModelOfflineCalibrationTable` validation semantics, dual-layer drift math, and Popperian Gates #1–#7.
- **`SRS-04` (This Document):** Owns `models.config.json` registry entries and rate derivations, `ModelRegistryEntry` TypeScript types, `src/lib/ai/client.ts` & `src/lib/ai/key-rotation.ts` multi-provider gateway resilience, `withMeteredNodeGate` & `NodeExecutionResult` metering contracts, atomic Redis Lua scripts, post-stream PostgreSQL settlement flushing, balance RPC reconciliation, and canonical `REDIS_KEYS` definitions.

---

## 2. Multi-Provider Model Registry, Prefix Routing & Gateway Resilience (`REQ-MODEL-01 .. 05`)

### 2.1. Canonical Provider-Prefixed Model Registry & `ModelRegistryEntry` Alignment (`REQ-MODEL-01`)

Files: `../../src/config/models.config.json` & `../../src/lib/metering/derivation.ts`

All registered model identifiers MUST retain their canonical `<provider>/<model-slug>` format verbatim. Under the ELIXENT credit rate scale (`1.0` credit per `1,000` tokens corresponds to `$1.00 / 1M` tokens, converted via `tokensToMicroCredits(tokens, creditsPer1k) = ceil(tokens * creditsPer1k * 1000)`):

#### A. Registered Model Profiles (`../../src/config/models.config.json`)

| Model ID | Status | `executionMode` | `V` | `creditsPer1kInput` | `creditsPer1kCacheRead` | `creditsPer1kOutput` | Calibration & Routing Role |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :--- |
| **`google/gemini-decision-1`** | *(Planned / New)* | `SINGLE_PASS_DECISION` | `0` | `0.10` (`$0.10/1M`) | `null` *(no Context Caching)* | `0` | Primary near-term `System 1` default & mandatory Arabic/RTL default ([`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md)); carries `offlineCalibration` aligned with [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §4.1. |
| **`fastino/glide`** | *(Updated — Planned / New)* | `SINGLE_PASS_DECISION` *(from `DISCRETE_THINKING`)* | `0` *(from `85`)* | `0.15` (`$0.15/1M`, *from `0.25`*) | `0.05` *(or `null` if caching disabled)* | `0` *(from `0.80`)* | Optional English comparative `tier2ModelId` (`GLiDE-27B v1.2`); carries monotonic `offlineCalibration`. |
| **`typesafe/jev-1.13`** | *(Updated — Planned / New)* | `SINGLE_PASS_DECISION` | `0` | `0.042` (`$0.042/1M`, *from `0.15`*) | `0.03` | `0` | Interim English-first `System 1` provider; replaces legacy inverted `calibrationPriors` (`0.08 < 0.22`) with monotonic `offlineCalibration`. |
| **`openai/gpt-6-luna-decisions`** | *Implemented Baseline* | `SINGLE_PASS_DECISION` | `0` | `0.20` | `0.05` | `0` | Secondary `System 1` decision registry entry; migrates from `calibrationPriors` to `offlineCalibration`. |
| **`microsoft/decision-1`** | *Implemented Baseline* | `SINGLE_PASS_DECISION` | `0` | `0.10` | `0.02` | `0` | Secondary `System 1` decision registry entry; migrates from `calibrationPriors` to `offlineCalibration`. |
| **`google/gemini-3.8-flash`** | *Implemented Baseline* | `STREAMING_GENERATIVE` | `120` | `0.15` | `0.0375` | `0.60` | Default UI-selectable `System 2` model; default `fallbackModelIds: ["google/gemini-3.1-pro"]` *(Planned / New)*. |
| **`google/gemini-3.1-pro`** | *Implemented Baseline* | `STREAMING_GENERATIVE` | `95` | `1.25` | `0.3125` | `5.00` | High-reasoning UI-selectable `System 2` model; default `fallbackModelIds: ["google/gemini-3.8-flash"]` *(Planned / New)*. |
| **`google/gemini-4-argon`** | *Implemented Baseline* | `STREAMING_GENERATIVE` | `100` | `1.25` | `0.3125` | `5.00` | Flagship UI-selectable `System 2` model; default `fallbackModelIds: ["google/gemini-3.1-pro", "google/gemini-3.8-flash"]` *(Planned / New)*. |

#### B. `ModelRegistryEntry` Type Widening (`../../src/lib/metering/derivation.ts`) *(Planned / New)*

```typescript
export interface OfflineTierQuantileEntry {
  readonly qHatPlus: number;
  readonly qHatMinus: number;
  readonly tauInMin: number;
}

export interface LocaleCalibrationPartition {
  readonly sampleSizePass1: number;
  readonly arabicShareRatio: number;
  readonly sampleSizePass2: number;
  readonly tiers: Readonly<Record<"STRICT_05" | "MODERATE_10" | "RELAXED_20", OfflineTierQuantileEntry>>;
  readonly qHatApsCond: number;
  readonly enablePass2StrictAutoApproval: boolean;
  readonly calibratedAt: string;
}

export interface ModelOfflineCalibrationTable {
  readonly modelId: string;
  readonly unified: LocaleCalibrationPartition;
  readonly localePartitions?: {
    readonly en: LocaleCalibrationPartition;
    readonly ar: LocaleCalibrationPartition;
  };
  readonly crossPrimitiveJaggednessDowngraded?: boolean;
}

export interface ModelRegistryEntry {
  readonly modelId: string;
  readonly executionMode: ModelExecutionMode;
  readonly V: number;
  readonly creditsPer1kInput: number;
  /**
   * Explicit `null` indicates the provider/model does not support Context Caching
   * (e.g. `google/gemini-decision-1`). Never fabricate `0` for non-caching models.
   */
  readonly creditsPer1kCacheRead: number | null;
  readonly creditsPer1kOutput: number;
  /** Ordered fallback candidates for 503 / CircuitBreakerOpenError failover (REQ-MODEL-05). */
  readonly fallbackModelIds?: readonly string[];
  /** Authoritative offline paired calibration table (SRS-06 §4.1; null for System 2). */
  readonly offlineCalibration?: ModelOfflineCalibrationTable | null;
  /** @deprecated Retained nullable during migration; superseded by `offlineCalibration`. */
  readonly calibrationPriors: CalibrationPriors | null;
}
```

- **Non-Caching Cost Guard:** When computing cost from token usage, if `entry.creditsPer1kCacheRead === null`, `cachedInputTokens` MUST NOT be billed at a fabricated `0` discount rate; all input tokens are billed at `entry.creditsPer1kInput`. When `entry.creditsPer1kCacheRead !== null` and `cachedInputTokens > 0`, uncached input tokens `Math.max(0, inputTokens - cachedInputTokens)` are billed at `entry.creditsPer1kInput` and `cachedInputTokens` are billed at `entry.creditsPer1kCacheRead`.

### 2.2. Provider-Prefix Parsing & Multi-Provider SDK Resolution (`REQ-MODEL-02 .. 03`)

Files: `../../src/lib/ai/client.ts` & `../../package.json`

1. **Canonical Prefix Parsing (`parseQualifiedModelId`, *Implemented Baseline*):**
   - `parseQualifiedModelId(qualifiedModelId)` (`../../src/lib/ai/client.ts`) splits `<provider>/<providerModelName>` into `{ provider, providerModelName, qualifiedModelId }`. Unprefixed inputs default `provider` to `"google"`.
   - Metering (`getModelRegistryEntry`), circuit-breaker state (`getModelCircuitState`), and key-rotation quota/cooldown keys (`getApiKeyForRequest`) MUST always index by the full canonical `qualifiedModelId` (e.g., `"google/gemini-3.8-flash"`).
2. **Multi-Provider Language Model Dispatch (`resolveLanguageModel`) *(Planned / New)*:**
   - Supersedes routing every generative call unconditionally through `getGoogleModel` (`createGoogleGenerativeAI`), wiring `@ai-sdk/openai` (already installed in `../../package.json`) cleanly alongside `@ai-sdk/google`:
     ```typescript
     export async function resolveLanguageModel(
       qualifiedModelId: string,
       existingKeyInfo?: KeyInfo,
     ): Promise<{
       readonly provider: "google" | "openai";
       readonly modelInstance: LanguageModel;
       readonly keyIndex: number | null;
       readonly keyInfo: KeyInfo | null;
       readonly qualifiedModelId: string;
     }>;
     ```
   - `switch (parsed.provider)`:
     - **`"google"`:** Obtains a healthy rotated key via `getApiKeyForRequest(parsed.qualifiedModelId)` (or `existingKeyInfo`), instantiates `createGoogleGenerativeAI({ apiKey: keyInfo.key })(parsed.providerModelName)`, and returns `{ provider: "google", modelInstance, keyIndex: keyInfo.index, keyInfo, qualifiedModelId }`.
     - **`"openai"`:** Reads `process.env.OPENAI_API_KEY`; if absent or placeholder, fails closed by throwing a typed `ProviderNotConfiguredError("openai")` (never silently falling back to Google). Otherwise instantiates `createOpenAI({ apiKey })(parsed.providerModelName)` from `@ai-sdk/openai` and returns `{ provider: "openai", modelInstance, keyIndex: null, keyInfo: null, qualifiedModelId }`.
     - **`"microsoft" | "typesafe" | "fastino"` (or any `SINGLE_PASS_DECISION` model):** Throws an explicit configuration error directing callers to `SystemOneProvider` (`../../src/lib/jev/client.ts`, [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md)).
3. **Removal of Legacy `@google/generative-ai` Dependency (`REQ-MODEL-03`, *Implemented Baseline*):**
   - Legacy `@google/generative-ai` is removed from `../../package.json`; `@ai-sdk/google`, `@ai-sdk/openai`, and `ai` (`Vercel AI SDK v7`) remain the sole generative SDK packages.

### 2.3. Manual `System 2` Model Selector in `AgentChatPanel` (`REQ-MODEL-04`, *Implemented Baseline*)

File: `../../src/components/agent/chat-panel.tsx`

- Populates the model selector dropdown dynamically from all entries in `../../src/config/models.config.json` where `executionMode === "STREAMING_GENERATIVE"` (`google/gemini-3.8-flash` default, `google/gemini-3.1-pro`, `google/gemini-4-argon`), displaying each model's formatted name and credit rates (`creditsPer1kInput` / `creditsPer1kOutput`).
- Sends the selected `qualifiedModelId` in `POST /api/agent/stream` as `selectedSystem2ModelId` within `AgentStreamRequestPayload`, binding `AgentRuntimeContext.selectedSystem2ModelId` for all `System 2` graph nodes (`search_discovery_node`, `assumption_extractor_node`, `workspace_mutator_node`, `direct_response_node`) and their credit reservations.

### 2.4. Gateway Resilience Hardening (`REQ-MODEL-05`) *(Planned / New)*

Files: `../../src/lib/ai/key-rotation.ts`, `../../src/lib/ai/client.ts`, `../../src/config/models.config.json`

```mermaid
flowchart TD
    REQ["Gateway Request (qualifiedModelId)<br/>Structured · ToolAgent · Streaming"] --> CB{"getModelCircuitState(modelId)"}
    CB -- "OPEN" --> FB_CHECK{"Healthy fallbackModelId<br/>in models.config.json?"}
    CB -- "CLOSED / HALF-OPEN (Probe Acquired)" --> KEY["getApiKeyForRequest(modelId)<br/>Check ai:key_cooldown:modelId:idx & ai:key_disabled:idx"]

    KEY -- "AllKeysExhaustedError /<br/>RedisUnavailableError" --> NO_TRIP["DO NOT call recordModelFailure<br/>Rethrow Operational Error -> 100% Refund"]
    KEY -- "Healthy Key" --> EXEC["Invoke resolveLanguageModel(modelId)<br/>Streaming: consume fullStream (throw on part.type === 'error')"]

    EXEC -- "Success" --> OK["confirmApiKeyUsage(keyIndex)<br/>recordModelSuccess(modelId)<br/>Return exact usage + executedModelId"]
    EXEC -- "429 / 401 / 500 / 502 / 504<br/>(Pre-TTFT for Streaming)" --> ROT{"Attempts Remaining?"}
    ROT -- "Yes" --> MARK["429 -> ai:key_cooldown:modelId:idx (model-scoped)<br/>401 -> ai:key_disabled:idx (key-global)<br/>Rotate to next healthy key"] --> EXEC
    ROT -- "No" --> NO_TRIP

    EXEC -- "503 / Overload" --> REC["recordModelFailure(modelId)"] --> FB_CHECK
    FB_CHECK -- "Yes (Pre-TTFT / Discrete)" --> SWITCH["Switch modelId = nextFallbackModelId"] --> CB
    FB_CHECK -- "No" --> FAIL["Rethrow CircuitBreakerOpenError / 503<br/>withMeteredNodeGate -> 100% Refund (ABORTED)"]
```

1. **Per-`(modelId, keyIndex)` `429` Cooldown Isolation & Concurrent Rotation Safety (`../../src/lib/ai/key-rotation.ts`):**
   - Replace the global `gemini:key_cooldown:<idx>` key with the model-scoped key `REDIS_KEYS.aiKeyCooldown(scopeModelId, keyIndex)` (`ai:key_cooldown:${scopeModelId}:${keyIndex}`), normalizing `const scopeModelId = modelId?.trim() || "default"` so `ai:key_cooldown:undefined:<idx>` can never be written.
   - Preserve backward-compatible positional signatures for existing callers and unit suites while adding optional model/index scoping:
     - `getKeyState(keyIndex: number, modelId?: string): Promise<KeyStateInfo>`
     - `markKeyCooldown(keyIndex: number, ttlSeconds = DEFAULT_KEY_COOLDOWN_SECONDS, reason = "Rate limited", modelId?: string): Promise<void>` *(preserves `ttlSeconds` at argument 2 and `reason` at argument 3)*
     - `getApiKeyForRequest(modelId?: string): Promise<KeyInfo>`
     - `forceKeyRotationAndGetKey(lastError?: unknown, modelId?: string, failedKeyIndex?: number): Promise<KeyInfo>`
   - Callers in `../../src/lib/ai/client.ts` MUST pass `currentKeyInfo?.index` as `failedKeyIndex` to `forceKeyRotationAndGetKey` so concurrent requests always cool down or disable the exact key that failed rather than reading a raced shared `ai:current_key_index` pointer.
   - A `429` rate limit on `google/gemini-4-argon` MUST cool down `keyIndex` only for `google/gemini-4-argon` (`300s`), leaving the identical `keyIndex` immediately usable for healthy models such as `google/gemini-3.8-flash`.
   - `401` authentication revocation remains key-global under `REDIS_KEYS.aiKeyDisabled(keyIndex)` (`ai:key_disabled:${keyIndex}`).
2. **Circuit-Breaker False-Trip Exclusion & Probe-Lock Cleanup (`../../src/lib/ai/client.ts`):**
   - `executeStructuredGeneration`, `executeToolAgentGeneration`, and `executeStreamingGeneration` MUST immediately rethrow non-model-health errors *before* `recordModelFailure(qualifiedModelId)` (including when thrown inside `try` by `resolveLanguageModel` / `getApiKeyForRequest`):
     - `AllKeysExhaustedError` (local key pool saturation, not upstream model failure),
     - `ProviderNotConfiguredError` (missing provider credential such as `OPENAI_API_KEY`, not upstream model failure),
     - `RedisUnavailableError` (local infrastructure outage),
     - `CircuitBreakerOpenError` (already open),
     - `AbortError` / `classification.category === "cancelled"` (client disconnect or cancellation), and
     - `classification.category === "invalid_request"` (`400` / `404` caller defects).
   - Exiting the `while (retries > 0)` retry loop after exhausting key-rotatable `429` / `401` retries MUST NOT call `recordModelFailure(qualifiedModelId)`; only upstream overload (`HTTP 503`, `classification.category === "overload"`) or genuine upstream model errors may increment `ai:model_failures:${modelId}` and trip `ai:circuit_breaker:${modelId}`.
   - In `executeStreamingGeneration`, when a half-open probe lock (`ai:circuit_probe:${modelId}`) was acquired, register an `abortSignal` listener (cleaned up on normal finish or error) that calls `releaseProbeLock(qualifiedModelId)` if the client disconnects mid-stream so the half-open lock is never leaked for `300s`.
3. **Pre-TTFT Streaming Retry, Key Rotation, `fullStream` Error Consumption & Typed Return Contract (`../../src/lib/ai/client.ts`):**
   - Define and return a concrete `StreamingGenerationResult` contract consumed by both `direct_response_node` (`fullStream` / `textStream`) and `workspace_mutator_node` (`await streamResult.text`):
     ```typescript
     export interface StreamingGenerationResult {
       /** Replays the buffered first pre-TTFT part seamlessly and throws on `part.type === "error"`. */
       readonly fullStream: AsyncIterable<TextStreamPart<ToolSet>>;
       /** Derived from `fullStream` so errors throw instead of resolving silently with 0 chunks. */
       readonly textStream: AsyncIterable<string>;
       /** Resolves full accumulated text (or rejects on stream error); consumed by `workspace_mutator_node`. */
       readonly text: Promise<string>;
       /** Resolves exact token usage upon stream completion for `withMeteredNodeGate`. */
       readonly usage: Promise<NodeTokenUsage>;
       /** Actual qualifiedModelId executed (reflects `503` fallback when triggered). */
       readonly executedModelId: string;
     }
     ```
   - `executeStreamingGeneration` MUST wrap `streamText(...)` initialization and pre-first-token (`pre-TTFT`) probing of `streamResult.fullStream` in a bounded retry and key-rotation loop (`maxRetries` bounded by `getMaxRetryAttempts()`), rotating keys via `forceKeyRotationAndGetKey(error, activeModelId, currentKeyInfo?.index)` on rotatable errors (`401`, `403`, `429`, `500`, `502`, `504`, transient network faults) before the first `text-delta` chunk is emitted.
   - Once the first non-error part (`text-delta`) is buffered from `fullStream`, `executeStreamingGeneration` returns `StreamingGenerationResult` wrapping `fullStream`, `textStream`, `text`, and `usage` so the buffered initial part is replayed seamlessly without loss or duplication. Mid-stream retries after `TTFT` are strictly prohibited; mid-stream errors abort cleanly and rethrow.
   - **Mandatory `fullStream` Error Propagation:** Because Vercel AI SDK v7 `textStream` silently drops `part.type === "error"` events and resolves with zero chunks, the wrapper MUST consume `streamResult.fullStream` internally and explicitly `throw part.error` on `part.type === "error"`, guaranteeing error propagation across `fullStream`, `textStream`, and `text` alike.
4. **Active `503` / `CircuitBreakerOpenError` Model Fallback Chain with Cycle Guard (`../../src/lib/ai/client.ts` & `../../src/config/models.config.json`):**
   - When the primary `STREAMING_GENERATIVE` model's circuit breaker is `"open"` or fails with `503` / `overload` (on discrete calls or pre-TTFT streaming), the gateway walks `getModelRegistryEntry(activeModelId).fallbackModelIds ?? []` in declared order (`§2.1`: `google/gemini-4-argon -> ["google/gemini-3.1-pro", "google/gemini-3.8-flash"]`, `google/gemini-3.1-pro -> ["google/gemini-3.8-flash"]`, `google/gemini-3.8-flash -> ["google/gemini-3.1-pro"]`).
   - Maintain a per-request `visitedModels = new Set<string>([initialQualifiedModelId])` guard so any candidate already in `visitedModels` or whose circuit state is `"open"` is skipped, making cyclic failover impossible.
   - If a healthy fallback candidate succeeds, the gateway returns `{ ..., modelId: executedFallbackModelId }` (or `executedModelId` on `StreamingGenerationResult`) so `withMeteredNodeGate` settles exact token cost and `settlementPayload.modelId` at the fallback model's actual registry rate (`REQ-METER-03`).
   - If all unvisited candidates in the fallback chain are open or fail with `503`, the gateway rethrows `CircuitBreakerOpenError` (or the upstream `503` error) to trigger automatic `100%` credit refund (`REQ-METER-03`).

---

## 3. Open-Ceiling Wallet-Bounded Metering, Single-Layer Accounting & Lua Hardening (`REQ-METER-01 .. 07`)

### 3.1. Zero Per-Task Credit Ceiling (`REQ-METER-01`, *Implemented Baseline*)

1. No node, metering wrapper, or graph runner may impose a synthetic per-task or per-turn credit ceiling.
2. Multi-file searches, assumption extraction, `System 1` decision scoring, multi-wave revalidation, and `System 2` document streaming continue for as many steps as required, bounded strictly by the user's real-time available wallet balance (`creditBalanceMicro` in Redis / PostgreSQL).
3. Execution halts cleanly with `INSUFFICIENT_CREDITS` if and only if the wallet cannot cover the next required reservation after applying the **Zero-Dust Drain** rule in `deriveStreamingGenerativeReservation` (`../../src/lib/metering/derivation.ts`) when $0 < \text{capacity} < L_{\min}$.

### 3.2. Single-Layer Production Node Metering (`REQ-METER-02`)

Files: `../../src/lib/metering/node-gate.ts`, `../../src/lib/metering/stream-governor.ts`, `../../src/server/routes/agent.routes.ts`

```mermaid
sequenceDiagram
    autonumber
    participant ROUTE as agent.routes.ts (SSE Boundary)
    participant GATE as withMeteredNodeGate (Sole Active Gate)
    participant NODE as Graph Node (Nodes 2, 3, 4, 5, 8, 9 + Post-Settlement)
    participant REDIS as Upstash Redis Lua (credit:wallet & credit:lease)
    participant DB as Neon PostgreSQL (credit_ledger_transactions & users)

    ROUTE->>GATE: Invoke metered graph node (ctx.currentStepIndex, ctx.selectedSystem2ModelId)
    GATE->>REDIS: 1. GET credit:step_done:{sha256(thread:turn:node:currentStepIndex)}
    alt Receipt Exists (Crash Replay of Same Step)
        GATE->>NODE: Execute idempotently without re-billing
    else Fresh Execution (Including G-04 / G-05 Loop Re-Entry)
        GATE->>REDIS: 2. ensureWalletLoadedFlushFirst + RESERVE_OR_EXTEND_LUA (Non-negative guard)
        alt INSUFFICIENT_CREDITS
            GATE-->>ROUTE: NodeExecutionResult { status: "INTERRUPTED", interruptReason: "INSUFFICIENT_CREDITS" }
        else Reserved
            GATE->>NODE: 3. Execute nodeFn(state, ctx)
            alt Operational Error Thrown (503 / 429 / CircuitBreaker / AllKeys / Abort)
                NODE--xGATE: Throw error (never swallowed)
                GATE->>REDIS: 4a. SETTLE_OPERATION_LUA (actualTotalCostMicro: 0, status: "ABORTED", writeStepDone: false -> 100% Refund)
                GATE--xROUTE: Rethrow error -> SSE event: error
            else Completed with Exact Usage / actualTotalCostMicro
                NODE-->>GATE: NodeExecutionResult { status: "COMPLETED", usage | actualTotalCostMicro }
                GATE->>REDIS: 4b. SETTLE_OPERATION_LUA (Exact cost; EXISTS + overrun guard; writeStepDone: true; append pending_settlements)
                GATE-->>ROUTE: Return NodeExecutionResult
            end
        end
    end
    Note over ROUTE,DB: In ReadableStream finally / cancel (single-flight AFTER stream ends):<br/>scheduleAfterResponse(() => flushPendingSettlementsToPostgres(user.id)) -> Atomic PG Ledger + Wallet Update
```

1. **Sole Active Production Metering Gate:**
   - `withMeteredNodeGate` (`../../src/lib/metering/node-gate.ts`) is the **sole active production metering gate** across all model-invoking graph nodes:
     - **Implemented Baseline (v0.29.0):** `search_discovery_node` (`Node 2`), `assumption_extractor_node` (`Node 3`), `jev_conformal_scorer_node` (`Node 5`), `workspace_mutator_node` (`Node 8`), and `direct_response_node` (`Node 9`).
     - **Node Metering Expansion *(Planned / New)*:** `conflict_and_weight_gate_node` (`Node 4`) and `post_settlement_viability_gate_node` (aligned with [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md) and [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §2.6).
2. **Prohibition of Double Metering & `StreamGovernor` Disposition:**
   - `../../src/server/routes/agent.routes.ts` MUST NOT wrap SSE frames in an outer `StreamGovernor` or count `JSON.stringify(stateDelta)` characters as AI tokens.
   - `StreamGovernor` (`../../src/lib/metering/stream-governor.ts`, including its `initializeLease()` Redis pre-authorization contract implemented in v0.29.0) is retained strictly as an **optional streaming helper / standalone test utility** and is **not** double-layered on top of `withMeteredNodeGate` in `agent.routes.ts` or in production graph nodes.

### 3.3. Exact `NodeExecutionResult.usage` Accounting & Automatic `100%` Failure Refund (`REQ-METER-03`) *(Planned / New)*

Files: `../../src/core/agent/engine/runner.ts`, `../../src/lib/metering/node-gate.ts`, and all metered nodes (`Nodes 2, 3, 4, 5, 8, 9`, `post_settlement_viability_gate_node`)

1. **Typed Metering Fields on `NodeExecutionResult` (`../../src/core/agent/engine/runner.ts`):**
   Aligned with [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md) §2.1:
   ```typescript
   export interface NodeTokenUsage {
     readonly inputTokens: number;
     readonly outputTokens: number;
     readonly cachedInputTokens?: number;
     readonly reasoningTokens?: number;
     /** Actual qualifiedModelId executed (populated on 503 fallback failover). */
     readonly executedModelId?: string;
   }

   export type NodeExecutionResult =
     | {
         readonly status: "COMPLETED";
         readonly stateDelta: AgentGraphStateDelta;
         readonly usage?: NodeTokenUsage;
         readonly actualTotalCostMicro?: bigint | number;
       }
     | {
         readonly status: "INTERRUPTED";
         readonly interruptReason: AgentInterruptReason;
         readonly stateDelta: AgentGraphStateDelta;
         readonly interruptPayload: Record<string, unknown>;
         readonly usage?: NodeTokenUsage;
         readonly actualTotalCostMicro?: bigint | number;
       };
   ```
2. **Mandatory Usage Reporting, `reasoningTokens` Semantics & `settlementPayload` Accuracy:**
   - Every metered node MUST return exact `usage` from the underlying SDK or provider response (`executeStructuredGeneration`, `executeToolAgentGeneration`, `await streamResult.usage`, or `SystemOneProvider`). Multi-model nodes (`Nodes 2, 4, 5, 8`, and `post_settlement_viability_gate_node`) returning `actualTotalCostMicro` MUST also return summed `usage` (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`) alongside `actualTotalCostMicro` (`REQ-METER-04`).
   - Whenever a metered node completes legitimately without invoking any remote AI model (for example, `workspace_mutator_node` / `Node 8` when `targetsToMerge.length === 0`, or a test-only deterministic path), it MUST return `usage: { inputTokens: 0, outputTokens: 0 }` so `calculateCost` settles `0` micro-credits (`100%` refund of the pessimistic reservation) instead of defaulting to `fallbackReservedMicro`.
   - **`reasoningTokens` Billing Semantics (Aligned with `ADR-004` "Output + Reasoning" & Vercel AI SDK v7):** Under `NodeTokenUsage`, `usage.outputTokens` MUST represent total billable completion tokens **inclusive** of `reasoningTokens` (matching Vercel AI SDK v7 `@ai-sdk/google` and `@ai-sdk/openai` reporting where `reasoningTokens` is a telemetry subset `0 <= reasoningTokens <= outputTokens`). Any provider adapter that receives disjoint `completionTokens` and `reasoningTokens` MUST normalize `outputTokens = completionTokens + reasoningTokens` prior to returning `NodeTokenUsage` so `calculateCost` bills `outputTokens` once at `creditsPer1kOutput` (neither double-billing nor dropping reasoning tokens).
   - **`calculateCost` & `settlementPayload` Accuracy (`../../src/lib/metering/node-gate.ts`):**
     - Resolve `billingModelId = usage?.executedModelId ?? effectiveModelId` and `actualInputTokens = usage?.inputTokens ?? usage?.prompt_tokens ?? inputTokens`.
     - Bill uncached input tokens, `cachedInputTokens` (only when `entry.creditsPer1kCacheRead !== null`, otherwise at `entry.creditsPer1kInput`), and `outputTokens` (inclusive of `reasoningTokens`) against `getModelRegistryEntry(billingModelId)`.
     - Persist **`settlementPayload.modelId = billingModelId`** (reflecting any `503` fallback model actually used) and **`settlementPayload.inputTokens = actualInputTokens`** (so `{ inputTokens: 0, outputTokens: 0 }` records `0` input tokens rather than the pessimistic pre-flight estimate) alongside `cachedInputTokens`, `outputTokens`, and `reasoningTokens`.
3. **Fail-Safe Rethrow & Automatic `100%` Refund on Operational Failure:**
   - Metered nodes MUST NOT silently swallow operational AI errors (`HTTP 503`, `HTTP 429`, `CircuitBreakerOpenError`, `AllKeysExhaustedError`, `RedisUnavailableError`, `AbortError`) and return `status: "COMPLETED"`.
   - Operational errors MUST propagate out of `nodeFn` into `withMeteredNodeGate`'s `catch` handler, which immediately executes `executeSettleOperation` with `actualTotalCostMicro: 0`, `status: "ABORTED"`, and `writeStepDone: false` (`REQ-METER-06`), refunding `100%` of `totalReservedMicro` without writing `credit:step_done:${stepKey}` before rethrowing to the SSE stream handler.

### 3.4. Context-Aware Reservations, Loop-Safe `stepAttempt` & Multi-Model Aggregation (`REQ-METER-04`) *(Planned / New)*

File: `../../src/lib/metering/node-gate.ts` (coordinated with [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md) §2.3 & [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §2.6)

1. **Context-Aware `extractPessimisticInputTokens`:**
   - Default `extractPessimisticInputTokens(state)` in `../../src/lib/metering/node-gate.ts` MUST include serialized `state.search_report` (`evidenceItems`, `inspectedPaths`) and active `state.master_ledger` entries alongside `state.user_request.prompt` and `state.messages` when computing `estimatePessimisticInputTokens(...)`, ensuring reservations cover actual multi-file context payloads.
2. **Loop-Safe `stepAttempt` Bound to `ctx.currentStepIndex`:**
   - Replace `const stepAttempt = options?.stepAttempt ?? 1;` with:
     ```typescript
     const stepAttempt = options?.stepAttempt ?? ctx.currentStepIndex ?? 1;
     ```
   - Because `ElixentNativeGraphRunner` injects `currentStepIndex: stepIndex` into `nodeCtx` on every step (`../../src/core/agent/engine/runner.ts`), repeated entries into `search_discovery_node` (via `G-04` / `G-05` search loops), `jev_conformal_scorer_node`, or `post_settlement_viability_gate_node` (across multi-wave revalidation) hash to distinct `stepKey = sha256(threadId:checkpointId:nodeName:stepAttempt)` values, preventing `credit:step_done` from bypassing metering on loop re-entries while retaining exact crash-replay idempotency for a given step index.
3. **Multi-Model `actualTotalCostMicro` & Summed `usage` Aggregation:**
   - When a single node invocation executes multiple models (such as `primaryModelId` in Pass 1 and optional `tier2ModelId` in Pass 2 or `Node 4` ambiguity escalation), the node aggregates all per-model token costs into `actualTotalCostMicro` (using `computeSystemOneMultiModelCostMicro` from [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §2.6) **and** returns the summed `usage` (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`).
   - `withMeteredNodeGate` settles `actualTotalCostMicro` directly and persists accurate `inputTokens`, `cachedInputTokens`, `outputTokens`, and `reasoningTokens` from `nodeResult.usage` in `settlementPayload`.

### 3.5. First-Class `INSUFFICIENT_CREDITS` Interrupt Signal (`REQ-METER-05`, *Implemented Baseline*)

- When `executeReserveOrExtend` returns `status === "INSUFFICIENT_CREDITS"`, `withMeteredNodeGate` returns `{ status: "INTERRUPTED", interruptReason: "INSUFFICIENT_CREDITS", stateDelta: {}, interruptPayload: { availableMicro, requiredMicro } }`.
- `ElixentNativeGraphRunner` checkpoints this interrupt in `agent_checkpoints` with `nextNodeId = currentNodeId` so the user can top up their wallet and resume execution from the exact interrupted node without re-executing prior settled nodes.

### 3.6. Atomic Redis Lua Script Hardening (`REQ-METER-06`) *(Planned / New)*

File: `../../src/lib/metering/lua-scripts.ts`

1. **`RESERVE_OR_EXTEND_LUA` — Non-Negative Wallet Balance & Zero-Output Lease Guards:**
   - Eliminate the negative-balance defect where `zeroDust == 0` and `minOutput <= bal - reqInput < desOutput` previously set `resOutput = desOutput` and executed `DECRBY KEYS[1] (reqInput + desOutput)` below `0` (causing PostgreSQL `CHECK (credit_balance_micro >= 0)` flush failures).
   - Also reject the `zeroDust == 1 && desOutput > 0 && bal == reqInput` edge case (`affordableOutput <= 0`) with `INSUFFICIENT_CREDITS` so `reqInput` is never decremented into an unusable zero-output lease.
   - **Mandatory Lua Logic:**
     ```lua
     local resOutput = 0
     if desOutput > 0 then
       if bal >= (reqInput + desOutput) then
         resOutput = desOutput
       elseif zeroDust == 1 then
         local affordableOutput = math.max(0, bal - reqInput)
         if affordableOutput <= 0 then
           return cjson.encode({
             status = 'INSUFFICIENT_CREDITS',
             available = bal,
             required = (reqInput + math.max(1, minOutput))
           })
         end
         resOutput = affordableOutput
       else
         local affordableOutput = math.max(0, bal - reqInput)
         if affordableOutput < minOutput then
           return cjson.encode({
             status = 'INSUFFICIENT_CREDITS',
             available = bal,
             required = (reqInput + minOutput)
           })
         end
         resOutput = affordableOutput
       end
     end

     local totalRes = reqInput + resOutput
     if totalRes > bal then
       return cjson.encode({
         status = 'INSUFFICIENT_CREDITS',
         available = bal,
         required = totalRes
       })
     end
     ```
   - **Invariant:** `credit:wallet:${userId}` MUST NEVER become negative under any combination of `(bal, reqInput, desOutput, minOutput, zeroDust)`, and a streaming lease with `desOutput > 0` MUST NEVER reserve `0` output tokens.
2. **`SETTLE_OPERATION_LUA` — `ABORTED` `step_done` Guard, Overrun Debit, Evicted Wallet Phantom-Key Guard & `cjson.null` Contract:**
   - **No `credit:step_done` Poisoning on `ABORTED`:** Accept `ARGV[5]` (`writeStepDone`: `"1"` for `"SETTLED"`, `"0"` for `"ABORTED"`). Execute `redis.call('SET', KEYS[5], ARGV[3], 'EX', 3600)` **only** when `writeStepDone == 1`, preventing crashed/aborted node executions from poisoning `credit:step_done:${stepKey}` for `3600s` and causing retries to bypass billing via `ALREADY_DONE`.
   - **Overrun Settlement Debit (`actualCost > totalReserved`):** When `walletExists == 1` and `actualCost > totalReserved`, deduct `extraDebit = math.min(currentBal, actualCost - totalReserved)` from `KEYS[1]` via `DECRBY` so warm Redis `credit:wallet:${userId}` stays `>= 0` and does not drift upward against PostgreSQL `credit:pending_settlements`.
   - **Evicted Wallet Phantom-Key Guard & `cjson.null` Encoding:** Guard `INCRBY`/`DECRBY`/`EXPIRE` on `KEYS[1]` with `redis.call('EXISTS', KEYS[1]) == 1` so an evicted wallet key is never recreated holding only `refund`. Return `cjson.null` (never Lua `nil`, which `cjson.encode` strips) for `newBalanceMicro` when `walletExists == 0`.
   - **Mandatory Lua Logic:**
     ```lua
     local totalReserved = tonumber(redis.call('HGET', KEYS[2], 'totalReservedMicro') or '0')
     local actualCost = tonumber(ARGV[2])
     local writeStepDone = tonumber(ARGV[5] or '1')
     local refund = math.max(0, totalReserved - actualCost)
     local overrunNeeded = math.max(0, actualCost - totalReserved)
     local overrunDebited = 0

     local walletExists = redis.call('EXISTS', KEYS[1])
     local newBal = cjson.null
     if walletExists == 1 then
       if refund > 0 then
         redis.call('INCRBY', KEYS[1], refund)
       elseif overrunNeeded > 0 then
         local currentBal = tonumber(redis.call('GET', KEYS[1]) or '0')
         overrunDebited = math.min(math.max(0, currentBal), overrunNeeded)
         if overrunDebited > 0 then
           redis.call('DECRBY', KEYS[1], overrunDebited)
         end
       end
       redis.call('EXPIRE', KEYS[1], 86400)
       newBal = tonumber(redis.call('GET', KEYS[1]) or '0')
     end

     redis.call('DEL', KEYS[2])
     redis.call('HSET', KEYS[3], ARGV[1], ARGV[3])
     redis.call('SADD', KEYS[4], ARGV[4])
     if writeStepDone == 1 then
       redis.call('SET', KEYS[5], ARGV[3], 'EX', 3600)
     end

     return cjson.encode({
       status = 'SETTLED',
       refundMicro = refund,
       overrunDebitedMicro = overrunDebited,
       totalReservedMicro = totalReserved,
       actualCostMicro = actualCost,
       newBalanceMicro = newBal,
       walletWarm = (walletExists == 1)
     })
     ```
   - **Updated TypeScript Contracts (`../../src/lib/metering/lua-scripts.ts`):**
     ```typescript
     export interface SettleOperationParams {
       readonly userId: string;
       readonly operationId: string;
       readonly stepKey: string;
       readonly actualTotalCostMicro: bigint | number;
       readonly settlementPayload: Record<string, unknown> | string;
       /** Set `false` on `ABORTED` rollbacks to avoid poisoning `credit:step_done`. Defaults to `true`. */
       readonly writeStepDone?: boolean;
     }

     export interface SettleOperationResult {
       readonly status: "SETTLED";
       readonly refundMicro: number;
       readonly overrunDebitedMicro: number;
       readonly totalReservedMicro: number;
       readonly actualCostMicro: number;
       readonly newBalanceMicro: number | null;
       readonly walletWarm: boolean;
     }
     ```
   - **Invariant:** When `credit:wallet:${userId}` has been evicted prior to settlement, `SETTLE_OPERATION_LUA` MUST NOT create `KEYS[1]` and returns `{ newBalanceMicro: null, walletWarm: false }`; durability is guaranteed via `credit:pending_settlements:${userId}` (`KEYS[3]`) and `credit:dirty_wallets` (`KEYS[4]`), and the subsequent cold-start load (`ensureWalletLoadedFlushFirst`) flushes pending settlements to PostgreSQL before reloading the authoritative balance.

### 3.7. Post-Stream Settlement Flush Placement & Balance Reconciliation (`REQ-METER-07`) *(Planned / New)*

Files: `../../src/server/routes/agent.routes.ts`, `../../src/server/routes/rpc.routes.ts`, `../../src/server/services/ai-settlement-service.ts`, `../../src/client/routes/dashboard-page.tsx`, `../../src/client/routes/account-page.tsx`

1. **Single-Flight Post-Stream `scheduleAfterResponse` Placement (`../../src/server/routes/agent.routes.ts`):**
   - Preserve [`ADR-004`](../architecture/01_architecture_vision_and_adrs.md) (§3.4) and [`ADR-007`](../architecture/adrs/adr_007_dual_plane_separation_and_als_request_context.md) (§2.1) `scheduleAfterResponse(...)` semantics and `setScheduleAfterResponseListener` test hook compatibility while fixing premature flush ordering:
   - Relocate `scheduleAfterResponse(() => flushPendingSettlementsToPostgres(user.id))` out of the pre-stream handler prologue (`agent.routes.ts:358–364`, where immediate microtask execution flushes only *prior* turns) into a single-flight helper invoked inside the `ReadableStream` `start()` **`finally`** block and **`cancel()`** callback strictly *after* `elixentAgentGraph.stream()` finishes, interrupts, errors, or aborts:
     ```typescript
     let flushScheduled = false;
     const scheduleSettlementFlushOnce = () => {
       if (flushScheduled) return;
       flushScheduled = true;
       scheduleAfterResponse(async () => {
         try {
           await flushPendingSettlementsToPostgres(user.id);
         } catch (settlementErr) {
           console.error("[AgentStream] Settlement flush error:", settlementErr);
         }
       });
     };
     ```
   - Guarding with `flushScheduled` guarantees that invoking cleanup in both `finally` and `cancel()` never triggers duplicate flushes, while `getEffectiveUserCreditBalance(userId)` covers any brief asynchronous post-stream flush window.
2. **Pending-Aware Balance Reconciliation (`/api/rpc/billing/credit-balance`):**
   - Update `GET /api/rpc/billing/credit-balance` (`../../src/server/routes/rpc.routes.ts`) to query a pending-aware helper `getEffectiveUserCreditBalance(userId)` in `../../src/server/services/ai-settlement-service.ts` instead of reading raw `users.creditBalanceMicro` directly from PostgreSQL without accounting for Redis.
   - **Signed `deltaMicro` Convention (`node-gate.ts` & `ai-settlement-service.ts`):** Every debit entry in `REDIS_KEYS.pendingSettlements(userId)` encodes a **signed negative delta** (`deltaMicro = -BigInt(actualTotalCostMicro) <= 0n`; if an entry omits `deltaMicro` and supplies unsigned `actualTotalCostMicro` / `actualCostMicro`, normalize it as `-BigInt(actualTotalCostMicro)` matching `flushPendingSettlementsToPostgres`). `getEffectiveUserCreditBalance(userId)` computes:
     $$\text{effectiveBalanceMicro} = \max\!\left(0\text{n},\; \text{pgCreditBalanceMicro} + \sum_{e \in \text{pendingSettlements}} e.\text{deltaMicro}\right)$$
     degrading gracefully to `pgCreditBalanceMicro` if Redis is unconfigured in unit tests, so balance queries reflect real-time debits without ever reversing signs or adding costs to the balance.
3. **Fractional Credit Display Precision (`SRS-03` §8 Delegation):**
   - Client-side fractional micro-credit rendering (`formatMicroCredits` / `microCreditsToDecimal` in `../../src/client/routes/dashboard-page.tsx` and `../../src/client/routes/account-page.tsx`) is owned exclusively by [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md) §8 (`REQ-BILLING-UI-01`) consuming the pending-aware `creditBalanceMicro` returned by `GET /api/rpc/billing/credit-balance`.

---

## 4. Brand-Agnostic Redis Key Prefix Standardization (`REQ-REDIS-PREFIX-01`)

Files: `../../src/lib/metering/constants.ts`, `../../src/lib/redis.ts`, `../../src/lib/ai/key-rotation.ts`, `../../src/lib/jev/calibration-store.ts`

All metering, calibration drift, and AI gateway Redis keys MUST be centralized in `REDIS_KEYS` (`../../src/lib/metering/constants.ts`) using brand-agnostic `credit:*`, `calibration:*`, and `ai:*` namespaces. Legacy `lugx:*`, `gemini:*`, and `calibration:window:*` keys are retired *(new keys tagged `(Planned / New)`)*.

```typescript
export const REDIS_KEYS = {
  // Credit Wallet & Metering (Implemented Baseline)
  wallet: (userId: string) => `credit:wallet:${userId}`,
  lease: (operationId: string) => `credit:lease:${operationId}`,
  stepDone: (stepKey: string) => `credit:step_done:${stepKey}`,
  pendingSettlements: (userId: string) =>
    `credit:pending_settlements:${userId}`,
  dirtyWallets: () => `credit:dirty_wallets`,

  // Dual-Layer Conformal Drift Monitoring — Aligned with ADR-022 & SRS-06 (Planned / New)
  calibrationDriftGlobal: (modelId: string) =>
    `calibration:drift:global:${modelId}`,
  calibrationDriftUser: (modelId: string, userId: string) =>
    `calibration:drift:user:${modelId}:${userId}`,

  // AI Gateway Key Rotation & Circuit Breaker — Replaces legacy gemini:* (Planned / New)
  aiCurrentKeyIndex: () => `ai:current_key_index`,
  aiKeyUsageCount: (keyIndex: number) => `ai:usage_count:${keyIndex}`,
  aiKeyCooldown: (modelId: string, keyIndex: number) =>
    `ai:key_cooldown:${modelId}:${keyIndex}`,
  aiKeyDisabled: (keyIndex: number) => `ai:key_disabled:${keyIndex}`,
  aiCircuitBreaker: (modelId: string) => `ai:circuit_breaker:${modelId}`,
  aiModelFailures: (modelId: string) => `ai:model_failures:${modelId}`,
  aiCircuitProbe: (modelId: string) => `ai:circuit_probe:${modelId}`,
} as const;
```

- `calibrationWindow: (modelId) => "calibration:window:${modelId}"` is permanently retired per [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) §2.2 and replaced 1:1 by `calibrationDriftGlobal` and `calibrationDriftUser` (consumed by `CalibrationStore` in [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §4.3).
- `../../src/lib/redis.ts` and `../../src/lib/ai/key-rotation.ts` MUST import their key builders from `REDIS_KEYS` in `../../src/lib/metering/constants.ts` rather than maintaining duplicate `gemini:*` string prefixes.

---

## 5. Verification & Acceptance Criteria

All verification suites reside in `../../src/test/ai/` and `../../src/test/metering/` and execute deterministically in Vitest with zero live vendor network calls.

### 5.1. Multi-Provider Registry, Prefix Routing & Gateway Resilience Tests (`../../src/test/ai/`)

1. **Registry Alignment & `creditsPer1kCacheRead: number | null` (`REQ-MODEL-01`):**
   - Assert `getModelRegistryEntry("google/gemini-decision-1")` returns `executionMode: "SINGLE_PASS_DECISION"`, `V: 0`, `creditsPer1kInput: 0.10`, `creditsPer1kOutput: 0`, `creditsPer1kCacheRead: null`, and a valid monotonic `offlineCalibration` table.
   - Assert `getModelRegistryEntry("fastino/glide")` returns `executionMode: "SINGLE_PASS_DECISION"`, `V: 0`, `creditsPer1kInput: 0.15`, `creditsPer1kOutput: 0`, and `getModelRegistryEntry("typesafe/jev-1.13")` returns `creditsPer1kInput: 0.042`, `creditsPer1kOutput: 0`.
2. **Multi-Provider Prefix Dispatch & Manual Selection (`REQ-MODEL-02 .. 04`):**
   - Verify `parseQualifiedModelId("google/gemini-3.8-flash")` passes `"gemini-3.8-flash"` to `createGoogleGenerativeAI` while indexing circuit breakers, key cooldowns, and `getModelRegistryEntry` by `"google/gemini-3.8-flash"`.
   - Verify `resolveLanguageModel("openai/<slug>")` routes to `createOpenAI` (`@ai-sdk/openai`) and throws a typed configuration error when `OPENAI_API_KEY` is unset, rather than calling `createGoogleGenerativeAI`.
   - Verify selecting `"google/gemini-4-argon"` or `"google/gemini-3.1-pro"` in `AgentChatPanel` bills at `1.25 / 5.00` credits per 1k tokens rather than the flash rate.
3. **Per-Model Cooldowns, Circuit-Breaker Hygiene, Streaming Retry & `503` Fallback (`REQ-MODEL-05`):**
   - Trigger `429` via `markKeyCooldown(0, 300, "Rate limited", "google/gemini-4-argon")`: assert `ai:key_cooldown:google/gemini-4-argon:0` is set while `getApiKeyForRequest("google/gemini-3.8-flash")` still selects `keyIndex = 0` as `"healthy"`; also verify legacy 3-arg `markKeyCooldown(0, 300, "Rate limited")` scopes cleanly to `ai:key_cooldown:default:0` (never `undefined`), and verify `forceKeyRotationAndGetKey(err, modelId, failedKeyIndex)` cools down `failedKeyIndex` even when `ai:current_key_index` has concurrently advanced.
   - Throw `AllKeysExhaustedError`, `RedisUnavailableError`, `AbortError`, and HTTP `400`/`404` across `executeStructuredGeneration`, `executeToolAgentGeneration`, and `executeStreamingGeneration` (including exhaustion of `while (retries > 0)` on `429`/`401`): assert `recordModelFailure` is **never** called and `ai:model_failures:<modelId>` remains `0`. Verify mid-stream `abortSignal` releases any acquired half-open `ai:circuit_probe:<modelId>` lock.
   - Simulate pre-TTFT `429` on key `#0` in `executeStreamingGeneration`: assert automatic rotation to healthy key `#1`, seamless replay of the buffered first `text-delta` across both `fullStream`/`textStream` (`direct_response_node`) and `await result.text` (`workspace_mutator_node`), and exact `usage` + `executedModelId` resolution; simulate a `part.type === "error"` frame on `fullStream` and assert the error is **thrown** across `fullStream`, `textStream`, and `text`.
   - Trip `google/gemini-3.8-flash` to `"open"` (or return `HTTP 503`): assert automatic failover to `"google/gemini-3.1-pro"` with `executedModelId === "google/gemini-3.1-pro"`, and when both `google/gemini-3.8-flash` and `google/gemini-3.1-pro` are open/503, assert `visitedModels` terminates without cyclic failover and rethrows `CircuitBreakerOpenError` / `503`.

### 5.2. Single-Layer Metering, Exact Usage, Lua Hardening & Settlement Flush Tests (`../../src/test/metering/`)

1. **Single-Layer Node Metering & Optional `StreamGovernor` Isolation (`REQ-METER-01 .. 02`):**
   - Verify `withMeteredNodeGate` wraps `Nodes 2, 3, 4, 5, 8, 9` and `post_settlement_viability_gate_node`, that `agent.routes.ts` emits SSE frames with zero outer `StreamGovernor` double charges, and that multi-step runs execute with zero fixed per-task ceiling until `credit:wallet:<userId>` is exhausted (returning `INSUFFICIENT_CREDITS` interrupt).
   - Preserve standalone `StreamGovernor.initializeLease` unit verification confirming `executeReserveOrExtend` runs under `credit:lease:<opId>` prior to chunk consumption.
2. **Exact Usage Accounting, `settlementPayload`, `reasoningTokens`, Multi-Model Cost & `100%` Failure Refund (`REQ-METER-03 .. 04`):**
   - Return `usage: { inputTokens: 120, outputTokens: 45, reasoningTokens: 15, executedModelId: "google/gemini-3.1-pro" }` from a metered node and assert `executeSettleOperation` bills exact token cost at `google/gemini-3.1-pro` rates without double-billing `reasoningTokens`, and writes `settlementPayload.modelId === "google/gemini-3.1-pro"` and `settlementPayload.inputTokens === 120`.
   - Return `usage: { inputTokens: 0, outputTokens: 0 }` (e.g., `Node 8` skipped call) and assert `actualTotalCostMicro === 0` (`100%` refund) and `settlementPayload.inputTokens === 0` (not the pessimistic estimate).
   - Verify `calculateCost` bills `cachedInputTokens` at `creditsPer1kInput` when `creditsPer1kCacheRead === null` (`google/gemini-decision-1`) and at `creditsPer1kCacheRead` when non-null.
   - Verify `actualTotalCostMicro` returned by a multi-model node (`primaryModelId + tier2ModelId`) settles the exact combined cost.
   - Throw `HTTP 503`, `429`, `CircuitBreakerOpenError`, `AllKeysExhaustedError`, and `AbortError` from a metered node: assert `executeSettleOperation` is called with `actualTotalCostMicro: 0`, `status: "ABORTED"`, and `writeStepDone: false` (verifying `100%` refund and that `credit:step_done:<stepKey>` is **not** written so retries are metered normally).
   - Re-enter `search_discovery_node` within the same `turnId` at `currentStepIndex = 1` and `currentStepIndex = 5` (`G-04`/`G-05` loop): assert distinct `stepKey` hashes meter both executions, while replaying `currentStepIndex = 1` hits `credit:step_done` idempotently.
   - Verify default `extractPessimisticInputTokens` increases monotonically when `state.search_report.evidenceItems` and `state.master_ledger` are populated.
3. **Atomic Lua Hardening (`REQ-METER-06`):**
   - Invoke `RESERVE_OR_EXTEND_LUA` with `bal = 500`, `reqInput = 100`, `desOutput = 600`, `minOutput = 200`, `zeroDust = 0`: assert `resOutput = 400`, `newBalanceMicro = 0` (never negative); invoke with `bal = 250`, `reqInput = 100`, `desOutput = 600`, `minOutput = 200`, `zeroDust = 0`: assert `status: "INSUFFICIENT_CREDITS"` and `credit:wallet:<userId>` remains unchanged (`250`); invoke with `bal = 100`, `reqInput = 100`, `desOutput = 600`, `minOutput = 200`, `zeroDust = 1`: assert `status: "INSUFFICIENT_CREDITS"` and `credit:wallet:<userId>` remains unchanged (`100`).
   - Invoke `SETTLE_OPERATION_LUA` with `writeStepDone = "0"` (`ABORTED`): assert `EXISTS credit:step_done:<stepKey> === 0` while `refundMicro === totalReserved`.
   - Invoke `SETTLE_OPERATION_LUA` on a warm wallet (`bal = 500`, `totalReserved = 300`, `actualCost = 450`): assert `overrunDebitedMicro === 150`, `newBalanceMicro === 350` (and clamped at `0` when `actualCost - totalReserved > currentBal`).
   - Evict `credit:wallet:<userId>` before invoking `SETTLE_OPERATION_LUA` with `totalReserved = 1000`, `actualCost = 200` (`refund = 800`): assert `EXISTS credit:wallet:<userId> === 0` (zero phantom wallet key created), `walletWarm === false`, and `newBalanceMicro === null` (JSON `null`, not omitted), while `credit:pending_settlements:<userId>` and `credit:dirty_wallets` are populated atomically.
4. **Post-Stream Flush, Balance Reconciliation & Prefix Standardization (`REQ-METER-07`, `REQ-REDIS-PREFIX-01`):**
   - Execute an end-to-end `handleAgentStreamPost` test hooking `setScheduleAfterResponseListener`: verify `scheduleAfterResponse(() => flushPendingSettlementsToPostgres(userId))` is scheduled strictly *after* `elixentAgentGraph.stream()` completes/aborts (never prior to stream start) and executes exactly once even when both `finally` and `cancel()` fire.
   - Verify `GET /api/rpc/billing/credit-balance` applies signed negative `credit:pending_settlements:<userId>` `deltaMicro` entries (`effectiveBalance = max(0n, pgBalance + sum(deltaMicro))`, with `deltaMicro = -actualTotalCostMicro`) against PostgreSQL `users.creditBalanceMicro` (UI fractional display verified under [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md) `REQ-BILLING-UI-01`).
   - Verify `REDIS_KEYS` exports `calibrationDriftGlobal` (`calibration:drift:global:${modelId}`), `calibrationDriftUser` (`calibration:drift:user:${modelId}:${userId}`), and `aiKeyCooldown` (`ai:key_cooldown:${modelId}:${keyIndex}`), with zero remaining `lugx:*`, `gemini:*`, or `calibration:window:*` references.
