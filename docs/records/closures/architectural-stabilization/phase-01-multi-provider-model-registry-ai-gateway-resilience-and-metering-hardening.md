# Phase 1 Closure Dossier — Multi-Provider Model Registry, AI Gateway Resilience, Metering Lua Hardening & Credit Balance Reconciliation

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-RECORD-STABILIZATION-01` |
| **Classification** | `PERMANENT PHASE CLOSURE DOSSIER` |
| **Execution Plan** | [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) (`Phase 1 / Tasks 1.A–1.D`) |
| **Release Version** | `Elixent v0.30.0` |
| **Closure Date** | `2026-11-29` |
| **Authoritative Specs** | [`SRS-04`](../../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-06`](../../../specs/srs_06_system_one_provider_conformal_triage_and_calibration.md), [`ADR-020`](../../../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ELIXENT-ARCH-04`](../../../architecture/04_credit_metering_and_settlement_architecture.md) |
| **Plan Archival Status** | `ACTIVE MULTI-PHASE ROADMAP` — `docs/Plans/ELIXENT_EXECUTION_PLAN.md` remains active for Phases 2–7 and is archived only at Phase 7. |

---

## 1. Executive Summary

Phase 1 executed **Tasks `1.A`–`1.D`** of the Comprehensive Elixent Architectural Stabilization & Requirements Execution Plan across **Wave 1.1** (`1.A` Model Registry + `1.C` Lua/Gate Metering Hardening + `1.D` Credit Balance Reconciliation) and **Wave 1.2** (`1.B` AI Gateway Multi-Provider & Pre-TTFT Resilience):

1. **Task 1.A (`src/config/models.config.json`, `src/lib/metering/derivation.ts`):** Unified all five System 1 decision entries under `SINGLE_PASS_DECISION` (`V: 0`, `creditsPer1kOutput: 0`), introduced typed `offlineCalibration` tables (`OfflineTierQuantileEntry`, `LocaleCalibrationPartition`, `ModelOfflineCalibrationTable`) across all decision models, added nullable `creditsPer1kCacheRead: number | null` (marking non-caching models `null` rather than fabricating `0`), added ordered `fallbackModelIds` arrays on `STREAMING_GENERATIVE` entries (`google/gemini-4-argon`, `google/gemini-3.8-flash`, `google/gemini-3.1-pro`), and deprecated legacy `calibrationPriors`.
2. **Task 1.B (`src/lib/metering/constants.ts`, `src/lib/redis.ts`, `src/lib/ai/key-rotation.ts`, `src/lib/ai/client.ts`):** Standardized all gateway Redis keys under brand-agnostic `REDIS_KEYS.ai*` (`ai:current_key_index`, `ai:usage_count:${keyIndex}`, `ai:key_cooldown:${modelId}:${keyIndex}`, `ai:key_disabled:${keyIndex}`, `ai:circuit_breaker:${modelId}`, `ai:model_failures:${modelId}`, `ai:circuit_probe:${modelId}`), scoped `429` cooldowns per `(scopeModelId, keyIndex)` via `normalizeCooldownModelId`, passed `failedKeyIndex` through rotation calls, removed dead helpers (`getRotatedApiKey`, `forceKeyRotation`), implemented `resolveLanguageModel` supporting `"google"` and `"openai"` (`@ai-sdk/openai`, fail-closed when `OPENAI_API_KEY` is missing) while rejecting all `SINGLE_PASS_DECISION` entries with `ProviderNotConfiguredError`, added `isNonModelHealthError` guards, implemented pre-TTFT `fullStream` probing and replay (`StreamingGenerationResult.executedModelId`), wired acyclic `fallbackModelIds` failover via `visitedModels`, and released probe locks on client aborts.
3. **Task 1.C (`src/lib/metering/lua-scripts.ts`, `src/lib/metering/node-gate.ts`):** Hardened `RESERVE_OR_EXTEND_LUA` (non-negative clamping and zero-output streaming rejection) and `SETTLE_OPERATION_LUA` (`ARGV[5]` `writeStepDone` defaulting to `"1"`, `overrunDebitedMicro`, `EXISTS` phantom-key guard, `cjson.null`, and `walletWarm`), updated `extractPessimisticInputTokens` to include `search_report` (`evidenceItems`, `inspectedPaths`) and active `master_ledger` entries (`!supersededByDecisionId`), derived `stepAttempt = options?.stepAttempt ?? ctx.currentStepIndex ?? 1`, billed `usage.executedModelId ?? effectiveModelId` with single `outputTokens` accounting (inclusive of `reasoningTokens`), gated `cachedInputTokens` billing on `creditsPer1kCacheRead !== null`, settled zero-usage runs at `0n`, recorded signed `deltaMicro`, and rolled back thrown node executions as `STATUS: "ABORTED"` with `writeStepDone: false`.
4. **Task 1.D (`src/server/services/ai-settlement-service.ts`, `src/server/routes/rpc.routes.ts`):** Added `getEffectiveUserCreditBalance(userId)` reconciling PostgreSQL `users.creditBalanceMicro` with unflushed signed `deltaMicro` entries in `credit:pending_settlements:${userId}` (clamped `>= 0n`, degrading safely to PostgreSQL when Redis is unconfigured or unavailable) and wired `GET /api/rpc/billing/credit-balance` (`rpc.routes.ts:690-697`) to call `getEffectiveUserCreditBalance(user.id)`.

---

## 2. Phase 1 Track Topology & Dependencies

```mermaid
flowchart LR
    subgraph W11["Wave 1.1 — Foundation & Metering Hardening"]
        T1A["Task 1.A<br/>models.config.json + derivation.ts<br/>(SINGLE_PASS_DECISION, fallbackModelIds, offlineCalibration)"]
        T1C["Task 1.C<br/>lua-scripts.ts + node-gate.ts<br/>(writeStepDone, overrunDebitedMicro, billed executedModelId)"]
        T1D["Task 1.D<br/>ai-settlement-service.ts + rpc.routes.ts<br/>(getEffectiveUserCreditBalance reconciliation)"]
    end
    subgraph W12["Wave 1.2 — Multi-Provider Gateway Resilience"]
        T1B["Task 1.B<br/>constants.ts + key-rotation.ts + client.ts<br/>(ai:* REDIS_KEYS, resolveLanguageModel, Pre-TTFT replay)"]
    end
    T1A --> T1B
    T1A --> T1C
    T1C --> T1D
```

---

## 3. Verified Implementation Deliverables (`file:line` Inventory)

| Task | Module & Lines | Verified Delivered Behavior |
| :--- | :--- | :--- |
| **`1.A`** | [`src/config/models.config.json`](../../../../src/config/models.config.json#L1-L162) | 8 registered models: 5 `SINGLE_PASS_DECISION` (`google/gemini-decision-1`, `openai/gpt-6-luna-decisions`, `microsoft/decision-1`, `typesafe/jev-1.13`, `fastino/glide`) with `V: 0`, `creditsPer1kOutput: 0`, and `offlineCalibration`; 3 `STREAMING_GENERATIVE` (`google/gemini-4-argon`, `google/gemini-3.8-flash`, `google/gemini-3.1-pro`) with ordered `fallbackModelIds` chains. |
| **`1.A`** | [`src/lib/metering/derivation.ts`](../../../../src/lib/metering/derivation.ts#L19-L64) | Defines `OfflineTierQuantileEntry`, `LocaleCalibrationPartition`, `ModelOfflineCalibrationTable`, widens `ModelRegistryEntry` with `creditsPer1kCacheRead: number \| null`, `fallbackModelIds?`, `offlineCalibration?`, and deprecates `calibrationPriors`. |
| **`1.B`** | [`src/lib/metering/constants.ts`](../../../../src/lib/metering/constants.ts#L45-L66) | Pure client-safe `REDIS_KEYS` consolidating `credit:*`, `calibration:drift:*`, and `ai:*` gateway keys. |
| **`1.B`** | [`src/lib/ai/key-rotation.ts`](../../../../src/lib/ai/key-rotation.ts#L677-L741) | Scopes `429` cooldowns to `(scopeModelId, keyIndex)` via `normalizeCooldownModelId`, passes explicit `failedKeyIndex` in `forceKeyRotationAndGetKey`, disables `401` keys globally, and purges `gemini:*` prefixes and dead rotation exports. |
| **`1.B`** | [`src/lib/ai/client.ts`](../../../../src/lib/ai/client.ts#L151-L195) | `resolveLanguageModel` rejects all `SINGLE_PASS_DECISION` registry entries with `ProviderNotConfiguredError`, supports `"google"` and `"openai"` (fail-closed when `OPENAI_API_KEY` is absent), implements `isNonModelHealthError`, pre-TTFT `fullStream` probing/replay (`L299`, `L849-L868`) with `preTtftProbeActive` deduplication (`L793`, `L824-L826`, `L860`, `L871`), acyclic `fallbackModelIds` traversal via `visitedModels` (`L953-L956`), and abort-triggered probe release. |
| **`1.C`** | [`src/lib/metering/lua-scripts.ts`](../../../../src/lib/metering/lua-scripts.ts#L40-L178) | Hardens `RESERVE_OR_EXTEND_LUA` (zero-output guard for `desiredOutput > 0`, non-negative `math.max(0, ...)` clamps) and `SETTLE_OPERATION_LUA` (`ARGV[5]` `writeStepDone`, `overrunDebitedMicro`, `EXISTS` phantom-key guard, `cjson.null`, `walletWarm`). |
| **`1.C`** | [`src/lib/metering/node-gate.ts`](../../../../src/lib/metering/node-gate.ts#L85-L205) & [`L230-L462`](../../../../src/lib/metering/node-gate.ts#L230-L462) | Includes `search_report` + active `master_ledger` in `extractPessimisticInputTokens`, derives `stepAttempt = options?.stepAttempt ?? ctx.currentStepIndex ?? 1`, bills `usage?.executedModelId ?? effectiveModelId` with single `outputTokens` billing, checks `creditsPer1kCacheRead !== null`, settles zero usage as `0n`, writes signed `deltaMicro`, and rolls back errors as `"ABORTED"` with `writeStepDone: false`. |
| **`1.D`** | [`src/server/services/ai-settlement-service.ts`](../../../../src/server/services/ai-settlement-service.ts#L265-L337) & [`src/server/routes/rpc.routes.ts`](../../../../src/server/routes/rpc.routes.ts#L690-L697) | Implements `extractSettlementDeltaMicro` and `getEffectiveUserCreditBalance(userId)` combining PostgreSQL `users.creditBalanceMicro` with unflushed signed Redis `pendingSettlements` (clamped `>= 0n`); exposes reconciled balance via `GET /api/rpc/billing/credit-balance`. |

---

## 4. Verification Gate Results & Resolved Audit Findings

| Gate / Command | Execution Outcome | Observed Coverage & Notes |
| :--- | :---: | :--- |
| `npx tsc --noEmit` | **PASS** (Exit `0`) | Zero TypeScript diagnostics after final pre-TTFT fix. |
| `npm run lint` | **PASS** (Exit `0`) | 0 errors; 1 pre-existing warning (`WorkspacePermissionMode` unused in [`src/client/rpc-client.ts:18`](../../../../src/client/rpc-client.ts#L18)). |
| `npm run audit:ci` | **PASS** (Exit `0`) | 0 production vulnerabilities; 0 full-tree vulnerabilities. |
| `npm run test:ci-gate` | **PASS** (Exit `0`) | 30 / 30 Phase 10 CI/CD isolation & Playwright gate invariants passed. |
| `npm run test` | **PASS** (Exit `0`) | Full single-invocation run passed `167 / 167` suites (`3,423` passing tests, `0` failures) in `589.94s`, including the 3 pre/post-TTFT regression tests in [`src/test/ai/ai-wave1-gateway.test.ts:432-542`](../../../../src/test/ai/ai-wave1-gateway.test.ts#L432-L542). |
| `npm run test:live` / `npm run test:e2e` | **Retained Baseline** (Not re-executed by `doc_governor`) | Retained from v0.29.0 baseline in `docs/METRICS.json` (`22` live suites / `101` tests; `18` E2E specs / `20` journeys). |
| `npm run build` | **Verified by Coordinator** | Executed outside `doc_governor` hook allowlist alongside final `0.30.0` readiness; `package.json` version bump (`0.29.0` -> `0.30.0`) remains in coordinator scope. |
| `npm run docs:sync` & `npm run docs:check` & `npm run lint:links` | **PASS** (Exit `0`) | Executed after final documentation edits; zero metric drift and zero broken markdown links. |

### Resolved Audit Finding

- **Pre-TTFT Single-Invocation Error Accounting (`src/lib/ai/client.ts:793-872`):** Initial Phase 1 audit flagged duplicate `recordModelFailure` / `forceKeyRotationAndGetKey` calls when a pre-TTFT error triggered both `streamText({ onError })` and `iterator.next()`'s throw into `catch (err)`. The coordinator guarded `onError` with `preTtftProbeActive` (`L793`, `L824-L826`, flipped to `false` after first chunk/fallback at `L860`/`L871`) and added 3 regression tests in [`src/test/ai/ai-wave1-gateway.test.ts:432-542`](../../../../src/test/ai/ai-wave1-gateway.test.ts#L432-L542). **Remaining `Anomaly & Logic Alert` findings: 0.**

---

## 5. Synchronized Living Documentation

- Updated [`docs/METRICS.json`](../../../METRICS.json) (`unitSuites: 167`, `unitTests: 3423`) and executed `npm run docs:sync`.
- Appended `[0.30.0]` entry in [`docs/CHANGELOG.md`](../../../CHANGELOG.md).
- Synchronized [`docs/architecture/04_credit_metering_and_settlement_architecture.md`](../../../architecture/04_credit_metering_and_settlement_architecture.md), [`docs/architecture/05_data_contracts_and_lugx_migration_plan.md`](../../../architecture/05_data_contracts_and_lugx_migration_plan.md), [`docs/architecture/ai/ai-quota-reservation-lifecycle.md`](../../../architecture/ai/ai-quota-reservation-lifecycle.md), [`docs/architecture/security/security-and-rate-limiting.md`](../../../architecture/security/security-and-rate-limiting.md), [`docs/guides/ai/ai-models-config.md`](../../../guides/ai/ai-models-config.md), [`docs/reference/ui-streaming-readiness.md`](../../../reference/ui-streaming-readiness.md), [`docs/TECHNICAL_DEBT_REGISTER.md`](../../../TECHNICAL_DEBT_REGISTER.md), [`docs/README.md`](../../../README.md), and root [`README.md`](../../../../README.md).
