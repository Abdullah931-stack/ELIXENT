# Phase 4 Closure Dossier — Unified `SystemOneProvider`, Dual-Space Conformal Triage & Offline Calibration / Drift Monitor

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-RECORD-STABILIZATION-04` |
| **Classification** | `PERMANENT PHASE CLOSURE DOSSIER` |
| **Execution Plan** | [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) (`Phase 4 / Tasks 4.A–4.C`) |
| **Release Version** | `Elixent v0.33.0` |
| **Closure Date** | `2026-11-30` |
| **Authoritative Specs** | [`ADR-020`](../../../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-021`](../../../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../../../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md), [`SRS-04`](../../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`SRS-06`](../../../specs/srs_06_system_one_provider_conformal_triage_and_calibration.md) |
| **Plan Archival Status** | `ACTIVE MULTI-PHASE ROADMAP` — `docs/Plans/ELIXENT_EXECUTION_PLAN.md` remains active in `docs/Plans/` for Phases 5–7 and is archived only at Phase 7. |

---

## 1. Executive Summary

Phase 4 executes **Tasks `4.A`–`4.C`** of the Comprehensive Elixent Architectural Stabilization & Requirements Execution Plan across **Wave 4.1** (`4.A` unified `SystemOneProvider` & `models.config.json` `calibrationPriors` retirement + `4.B` `CalibrationStore` v2 offline calibration governance, dual-layer `userId` drift monitor & `derivation.ts` `calibrationPriors` retirement) and **Wave 4.2** (`4.C` Dual-Space Conformal Triage engine):

1. **Task 4.A (`src/lib/jev/client.ts`, `src/config/models.config.json`):**
   - Implemented the `SystemOneProvider` contract and `createSystemOneProvider` factory (`evaluateDecisionsPass1`, `evaluateComparativePass2`, `evaluateSharedContextPredicates`, `resolveEffectiveLocale`, `getActiveMaxQuestionsPerRequest`, `setEmpiricalEceDegraded`).
   - Added runtime Arabic/RTL locale detection (`/[\u0600-\u06FF]/` across prompts, options, `activeNogoodPrinciples`, `governingPriorDecisions`, and `workspaceEvidence`) with default routing to `google/gemini-decision-1` (unless a model is Gate #6 verified via `offlineCalibration.localePartitions`), plus cold-start Tier-2 fallback (`targetModelId = tier2ModelId ?? primaryModelId`).
   - Implemented provider context-window evidence trimming (`getProviderContextWindowTokens`: `262_144` / `40_000` / `32_000`; `trimEvidenceToProviderBudget` prioritizing `section_body(3) > lexical_match(2) > heading_stub(1)`), production fail-closed credential guards (`SYSTEM1_CREDENTIALS_UNCONFIGURED` whenever `NODE_ENV !== "test"` and `JEV_API_KEY` is unset), strict malformed-response fail-closed rejection (`SYSTEM1_MALFORMED_RESPONSE`, zero optimistic defaults in `SystemOneProvider`), and secret/vault-redacted `JevApiError.responseBody` (`sanitizeProviderErrorBody`, `<= 1,024` chars).
   - Implemented deterministic batch chunking (`NOMINAL_MAX_QUESTIONS_PER_REQUEST = 80`, `NOMINAL_MAX_DECISIONS_PER_CHUNK = 7`; Gate #3 rolling `P95 > 500ms` or `setEmpiricalEceDegraded(true)` degradation to `DEGRADED_MAX_QUESTIONS_PER_REQUEST = 25`, `DEGRADED_MAX_DECISIONS_PER_CHUNK = 2`; `HARD_MAX_CONCURRENCY = 3`) with `Promise.allSettled` partial-failure isolation (`SYSTEM1_CHUNK_TRANSPORT_FAILURE`), `$0`-output `Lazy Consumption` packers (`Node 5` `M + 7` questions/decision; `NODE4_RELATIONAL` 5 predicates/pair, `POST_SETTLEMENT_VIABILITY` 3 predicates incl. `pAbstain`, `DRIFT_CHECK` 1 predicate), `normalizeScoreToUnitInterval(rawScore, rubricLevelsK)` (returning `NaN` on invalid `K < 2` or non-finite inputs), `computeSystemOneMultiModelCostMicro` (safe against `creditsPer1kCacheRead: null`), and vault-redacted `synthesizePostAdjudicationRationales`.
   - Retired all `calibrationPriors` entries from `src/config/models.config.json`.
2. **Task 4.B (`src/lib/jev/calibration-store.ts`, `src/lib/metering/derivation.ts`):**
   - Removed the deprecated `CalibrationPriors` interface and `calibrationPriors` field from `ModelRegistryEntry` in `src/lib/metering/derivation.ts` (preserving unidirectional dependency: `calibration-store.ts` re-exports `OfflineTierQuantileEntry`, `LocaleCalibrationPartition`, and `ModelOfflineCalibrationTable` from `derivation.ts`).
   - Implemented `ICalibrationStoreV2` and fail-closed module-load `validateOfflineCalibrationTable` asserting finite values, monotonic `STRICT_05 >= MODERATE_10 >= RELAXED_20` ordering on both `qHatPlus` and `qHatMinus`, and `0 <= qHatApsCond <= 1.0`, plus Gate #6 locale partition lookup in `getOfflineQuantiles(modelId, locale)`.
   - Implemented dual-layer `userId`-bound purified drift monitoring (`recordDriftObservation`, `getEffectiveDriftDelta`, `computeLayerDelta`, `computeEffectiveDelta`) over Redis-backed (`REDIS_KEYS.calibrationDriftGlobal` / `REDIS_KEYS.calibrationDriftUser`) sliding windows with in-memory fallback and cold-start hydration: Global layer (`N = 100`, `minActivation = 20`, Sybil cap `<= 5` events per `userId`), Local user layer (`N = 50`, `minActivation = 20`, zero cross-user contagion), bounded `deltaEff = min(0.12, max(0, deltaGlobal, deltaUser))`, and monotonic `Anti-Ratchet` decay via `CLEAN_IN_COUT_HITL` (`isError: false`).
   - Implemented silent auxiliary telemetry (`recordAuxiliaryTelemetry`, `getEmittedAlerts`) with non-blocking Redis hydration trigger on cold instances in `isModelAtDriftCeiling`, emitting `AUXILIARY_COUT_MISS_SPIKE` (`> 0.15`, `>= 20` samples), `UNRESOLVED_RATE_SPIKE` (`> 0.35`, `>= 20` evaluated decisions floor), and `GATE4_DRIFT_CEILING_PERSISTED` (evaluating disjoint 20-event `gate4EpochOutcomes` windows and requiring `>= 3` consecutive completed breaching windows / `60` events at drift ceiling `0.12`, resetting on any non-breaching window) with zero auto-tightening interference.
3. **Task 4.C (`src/lib/jev/conformal-classifier.ts`):**
   - Implemented Pass-1 `triageIndependentNoul` (`[0, 1]^M` independent marginal clamping without `1 - pAbstain` division, double-capped thresholds `0.30 <= tauOut <= tauIn <= 0.98` across `PERMISSION_MODE_OFFSETS` and `deltaEff in [0, 0.12]`, transient `conformalRiskTier` isolation from permanent `impactTier`/`isLoadBearingProvisional`, body-level grounding cap `0.45`, joint grounding/vacuum routing, `ScopedSemanticNogood` hard veto via `findViolatedActiveNogood` blocking both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`, overconfidence/conflict gates, and `Cross-Primitive Agreement` — with Gate #2 `crossPrimitiveJaggednessDowngraded: true` escalating disagreeing winners to `ESCALATE_PASS2_COMPARATIVE` with `requiresTier2Escalation: true` and `reason: "CROSS_PRIMITIVE_JAGGEDNESS_ESCALATION"` while still permitting `APPROVE_DIRECT` when winners agree).
   - Implemented Pass-2 `triageComparativeChoice` (strict Simplex `Z in [0.85, 1.15]` fail-closed validation, deterministic Midpoint APS `u = 0.5, lambda = 0`, cap `1.0`, `EQUALLY_VIABLE_USER_PREFERENCE` guards, defense-in-depth `ScopedSemanticNogood` veto, `Day-1 Safe Default` `STRICT_05_DAY1_SAFE_DEFAULT`, `RELAXED_20` block `PASS2_TIER_NOT_AUTO_APPROVABLE`, and tier margin gates) and non-destructive `computeHitlPruningMetadata` (`|C_out| >= 2` vs `|C_out| <= 1`).
4. **Standalone Phase 4 Compatibility Continuity:**
   - Because Phase 4 shipped ahead of Phase 5 calling-node migrations (`Nodes 1..9`, `relational-linker.ts`), temporary `@deprecated` Phase 4->5 compatibility facades were retained in `src/lib/jev/{client,calibration-store,conformal-classifier}.ts` and scheduled for clean-cut removal in Phase 5 (see Section 4 below and [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) Phase 5).

---

## 2. Phase 4 Wave Topology

```mermaid
flowchart LR
    subgraph W41 ["Wave 4.1 — SystemOneProvider, Registry Cleanup & CalibrationStore v2"]
        T4A["Task 4.A<br/>lib/jev/client.ts & models.config.json<br/>(SystemOneProvider, Locale Routing, Chunker,<br/>Lazy Consumption, retire calibrationPriors)"]
        T4B["Task 4.B<br/>lib/jev/calibration-store.ts & lib/metering/derivation.ts<br/>(Offline Validation, Dual-Layer userId Drift,<br/>Sybil Cap, Anti-Ratchet, Silent Telemetry)"]
    end
    subgraph W42 ["Wave 4.2 — Dual-Space Conformal Triage Engine"]
        T4C["Task 4.C<br/>lib/jev/conformal-classifier.ts<br/>(triageIndependentNoul, triageComparativeChoice,<br/>Simplex Z, Midpoint APS, Nogood Hard Veto, HITL Pruning)"]
    end
    T4A & T4B --> T4C
```

---

## 3. Verified Implementation Deliverables (`file:line` Inventory)

| Task | Module & Lines | Verified Delivered Behavior |
| :--- | :--- | :--- |
| **`4.A`** | [`src/config/models.config.json`](../../../../src/config/models.config.json#L1-L154) | Removed all legacy `calibrationPriors` entries across all 8 models; all 5 `SINGLE_PASS_DECISION` models carry verified monotonic `offlineCalibration` tables (`sampleSizePass1 >= 220`, `arabicShareRatio >= 0.32`, `sampleSizePass2 >= 200`, `enablePass2StrictAutoApproval: false`), and all 3 `STREAMING_GENERATIVE` models carry `offlineCalibration: null`. |
| **`4.A`** | [`src/lib/jev/client.ts`](../../../../src/lib/jev/client.ts#L39-L1968) | Exports `SystemOneProvider` (including public `setEmpiricalEceDegraded(degraded: boolean)` at `L295`) & `createSystemOneProvider`, constants (`DEFAULT_ARABIC_PRIMARY_MODEL`, `NOMINAL_MAX_QUESTIONS_PER_REQUEST = 80`, `DEGRADED_MAX_QUESTIONS_PER_REQUEST = 25`, `NOMINAL_MAX_DECISIONS_PER_CHUNK = 7`, `DEGRADED_MAX_DECISIONS_PER_CHUNK = 2`, `HARD_MAX_CONCURRENCY = 3`, `GATE3_LATENCY_P95_THRESHOLD_MS = 500`, `ERROR_BODY_MAX_CHARS = 1024`), `sanitizeProviderErrorBody`, sanitized `JevApiError`, `normalizeScoreToUnitInterval`, `computeSystemOneMultiModelCostMicro`, `getProviderContextWindowTokens`, `trimEvidenceToProviderBudget`, `activeNogoodPrinciples` propagation, Pass-1/Pass-2/Shared-Context HTTP executors with `Promise.allSettled` isolation, and vault-redacted `synthesizePostAdjudicationRationales`. |
| **`4.B`** | [`src/lib/metering/derivation.ts`](../../../../src/lib/metering/derivation.ts#L14-L57) | Removed deprecated `CalibrationPriors` interface and `ModelRegistryEntry.calibrationPriors`; preserved `OfflineTierQuantileEntry`, `LocaleCalibrationPartition`, `ModelOfflineCalibrationTable`, and `offlineCalibration` with zero reverse import on `calibration-store.ts`. |
| **`4.B`** | [`src/lib/jev/calibration-store.ts`](../../../../src/lib/jev/calibration-store.ts#L25-L759) | Re-exports offline calibration types from `derivation.ts`; exports `ICalibrationStoreV2`, `validateOfflineCalibrationTable` (also invoked fail-closed at module load `L271-L280`), `computeLayerDelta`, `computeEffectiveDelta`, drift & telemetry constants (`DRIFT_MAX_DELTA = 0.12`, `GLOBAL_DRIFT_WINDOW_SIZE = 100`, `GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20`, `GLOBAL_SYBIL_MAX_EVENTS_PER_USER = 5`, `USER_DRIFT_WINDOW_SIZE = 50`, `USER_DRIFT_MIN_ACTIVATION_COUNT = 20`, `AUXILIARY_COUT_MISS_THRESHOLD = 0.15`, `AUXILIARY_UNRESOLVED_RATE_THRESHOLD = 0.35`, `GATE4_CONSECUTIVE_WINDOWS_THRESHOLD = 2`), and `CalibrationStore` v2 methods (`getOfflineQuantiles`, `recordDriftObservation`, `getEffectiveDriftDelta`, `recordAuxiliaryTelemetry` enforcing `>= 20` evaluated decisions floor on `UNRESOLVED_RATE_SPIKE`, disjoint 20-event `gate4EpochOutcomes` windows for Gate #4, and non-blocking cold-start Redis hydration in `isModelAtDriftCeiling`, `getEmittedAlerts`, unified `resetWindow`). |
| **`4.C`** | [`src/lib/jev/conformal-classifier.ts`](../../../../src/lib/jev/conformal-classifier.ts#L36-L718) | Exports `TAU_FLOOR = 0.30`, `TAU_ABSTAIN = 0.25`, `MIN_EVIDENCE_GROUNDING = 0.50`, `TAU_UPPER_CAP = 0.98`, `PERMISSION_MODE_OFFSETS`, `EQUALLY_VIABLE_PREFERENCE_KEY`, `computeHitlPruningMetadata`, `triageIndependentNoul` (independent `[0, 1]^M` clamping, double-capped `tauOut <= tauIn <= 0.98`, transient `conformalRiskTier` isolation, 4 safety gates + `findViolatedActiveNogood` hard veto + `Cross-Primitive Agreement` + Gate #2 `requiresTier2Escalation: true` / `CROSS_PRIMITIVE_JAGGEDNESS_ESCALATION` on disagreeing winners), and `triageComparativeChoice` (strict Simplex `Z in [0.85, 1.15]`, deterministic Midpoint APS `u = 0.5, lambda = 0, cap 1.0`, `Day-1 Safe Default`, `RELAXED_20` block, and defense-in-depth nogood veto). |
| **Tests** | [`src/test/jev/system-one-provider.unit.test.ts`](../../../../src/test/jev/system-one-provider.unit.test.ts), [`src/test/jev/dual-space-conformal.unit.test.ts`](../../../../src/test/jev/dual-space-conformal.unit.test.ts), [`src/test/jev/calibration-store-v2.unit.test.ts`](../../../../src/test/jev/calibration-store-v2.unit.test.ts) | Adds 3 new unit/contract test suites covering `REQ-SYS1-01..06`, `REQ-CONF-01..07` (including `10,890`-case algebraic containment fuzzing and `ProvisionalLedgerProjection` cross-contract seam), and `REQ-CAL-01..06`, plus removes obsolete `calibrationPriors: null` fixtures in `src/test/ai/ai-quota-idempotency.test.ts`, `src/test/metering/derivation-and-lua.unit.test.ts`, and `src/test/metering/wave1-contracts.unit.test.ts`. |

---

## 4. Temporary `@deprecated` Phase 4->5 Compatibility Facades (Remove in Phase 5)

To keep existing callers (`jev-scoring-nodes.ts`, `relational-linker.ts`, `hitl-nodes.ts`, `assumption-and-linker-nodes.ts`, `graph.ts`) compiling between Phase 4 and Phase 5, the following temporary `@deprecated` facades remain in `src/lib/jev/` and MUST be purged during Phase 5 real wiring:

- **`src/lib/jev/client.ts`:** `TIER1_DEFAULT_MODEL` (`L84`), `TIER2_THINKING_MODEL` (`L89`), `evaluateDecisionBatch` (`L2231`), `evaluateRelationalLinksBatch` (`L2331`), and internal `queryJevDecisionsApi` (`L1974`) / `generateMockEvaluation` (`L2095`). Also migrate `synthesizePostAdjudicationRationales` (`L1861`) off `@deprecated ConformalClassificationResult` to dual-space triage output.
- **`src/lib/jev/calibration-store.ts`:** `CalibrationPriors` (`L290`), `CALIBRATION_WINDOW_CAPACITY` (`L298`), `MIN_EMPIRICAL_WINDOW_SIZE` (`L303`), `DEFAULT_FALLBACK_PRIORS` (`L308`), `LEGACY_STATIC_PRIORS` (`L313`), `getStaticPriors` (`L324`), `CalibrationStore.recordFeedbackScore` (`L765`), `CalibrationStore.getQuantilePriors` (`L803`), `CalibrationStore.getWindowSize` (`L886`), and legacy `inMemoryWindows` / `calibration:window:${modelId}` Redis key (`L351`, `L367`).
- **`src/lib/jev/conformal-classifier.ts`:** `DecisionItemEvaluationInput` (`L735`), `ConformalClassificationResult` (`L757`), and `classifyDecisionConformalAPS` (`L786`).

---

## 5. Verification Gate Results, Resolved Audit Findings & Phase 5 Advisory Notes

| Gate / Command | Execution Outcome | Observed Coverage & Notes |
| :--- | :---: | :--- |
| **`npx tsc --noEmit`** | **PASS** (Exit `0`) | Zero TypeScript compilation errors across full repository (re-verified post-remediation). |
| **`npm run lint`** | **PASS** (Exit `0`) | `0` errors; `1` pre-existing warning (`WorkspacePermissionMode` unused in [`src/client/rpc-client.ts:18`](../../../../src/client/rpc-client.ts#L18)); **`0` Phase 4 warnings** (re-verified post-remediation). |
| **`npm run audit:ci`** | **PASS** (Exit `0`) | `0` production runtime vulnerabilities; `0` full-tree vulnerabilities. |
| **`npm run test:ci-gate`** | **PASS** (Exit `0`) | `30 / 30` CI gating & `$GITHUB_STEP_SUMMARY` contract checks passed. |
| **`npm run test`** | **NON-RUNNABLE IN SANDBOX** | Blocked at Vite `loadEnv` startup inside `doc_governor` sandbox: `Error: EPERM: operation not permitted, open 'D:\Projects\ELIXENT\.env.local'`. On-disk unit test suites increased from `168` to `171` (`+3` new files under `src/test/jev/`). Coordinator must run `npx vitest run --reporter=json --outputFile=vitest-report.json && node scripts/sync-doc-metrics.mjs --report=vitest-report.json` outside the `.env.local` sandbox boundary to record observed Phase 4 passing totals in [`docs/METRICS.json`](../../../METRICS.json). |
| **`npm run test:live` / `npm run test:e2e`** | **Retained Baseline** | Phase 4 modifies pure in-memory `src/lib/jev/*`, `src/lib/metering/derivation.ts`, and `src/config/models.config.json` with zero DB schema or E2E contract mutations; retains verified `22` live suites / `101` tests and `18` E2E specs / `20` journeys in [`docs/METRICS.json`](../../../METRICS.json) ahead of Phase 7 release gate. |
| **`npm run lint:links`** | **PASS** (Exit `0`) | Executed after final documentation edits; `0` broken internal markdown links across tracked files and closure dossier. |
| **`npm run docs:check`** | **Pending Coordinator Vitest Sync** | [`docs/METRICS.json`](../../../METRICS.json) intentionally retains verified Phase 3 counts (`168` suites / `3,541` tests) rather than fabricating an unexecuted `unitTests` total for the `171` on-disk unit suites; coordinator runs `--report=` sync after `npm run test` alongside the `package.json` bump to `0.33.0`. |

### Resolved Phase 4 Audit & Anomaly Findings (Verified in Source)
1. **Alert #1 — Public Gate #3 `setEmpiricalEceDegraded` Method (`src/lib/jev/client.ts:295,608-610`):** Exposed `setEmpiricalEceDegraded(degraded: boolean): void` directly on the exported `SystemOneProvider` interface (`L295`), making both rolling `P95 > 500ms` latency and empirical `ECE` degradation (`80 -> 25` Qs) reachable via the public contract returned by `createSystemOneProvider(...)`.
2. **Alert #2 — Gate #2 `crossPrimitiveJaggednessDowngraded` Escalation Semantics (`src/lib/jev/conformal-classifier.ts:134,247-265,463-515`):** Removed the direct-approval bypass in `hasCrossPrimitiveAgreement`; when `crossPrimitiveJaggednessDowngraded === true` and `Noul` / `Choice` winners disagree, `triageIndependentNoul` now routes to `ESCALATE_PASS2_COMPARATIVE` with `requiresTier2Escalation: true` and `reason: "CROSS_PRIMITIVE_JAGGEDNESS_ESCALATION"` (aligned with `ADR-021 §2.5` and `SRS-06 §3.4`), while agreeing winners still permit `APPROVE_DIRECT`.
3. **Alert #3 — Auxiliary Telemetry Floor, Disjoint Gate #4 Epochs & Cold-Start Redis Hydration (`src/lib/jev/calibration-store.ts:117-123,575-603,619-749`):** Enforced `totals.evaluated >= AUXILIARY_TELEMETRY_MIN_SAMPLES` (`>= 20` evaluated decisions) before emitting `UNRESOLVED_RATE_SPIKE`; replaced event-level Gate #4 counting with disjoint 20-event `gate4EpochOutcomes` windows requiring `>= 3` consecutive completed breaching windows (`60` events) and resetting on any non-breaching window; and added a non-blocking background `getOrHydrateGlobalWindow(modelId)` trigger inside `isModelAtDriftCeiling` on cold uninitialized instances while preserving the synchronous `recordAuxiliaryTelemetry` contract.

### Deferred to Phase 5 Wiring (Intentional Option B Continuity)
4. **Alert #4 — Legacy Optimistic Defaults Inside `@deprecated` `queryJevDecisionsApi` & `synthesizePostAdjudicationRationales` Typing (`src/lib/jev/client.ts:1861-1968,2070-2073`):** While `SystemOneProvider` enforces zero optimistic defaults, the temporary `@deprecated evaluateDecisionBatch` path still retains `0.8 / 0.5 / 0.5` fallbacks, and `synthesizePostAdjudicationRationales` still types its input as `@deprecated ConformalClassificationResult`; both are tracked for clean-cut removal/migration when deleting the temporary Phase 4->5 facades in Phase 5.

> **Governance Boundary Note:** `package.json` version remains at `0.32.0` per the documentation governance write boundary (`docs/**` + `README.md`); coordinator scope owns bumping `package.json` to `0.33.0` and syncing verified Vitest totals into `docs/METRICS.json` alongside commit creation.

---

## 6. Synchronized Living Documentation

- Prepended `[0.33.0] - 2026-11-30` release entry in [`docs/CHANGELOG.md`](../../../CHANGELOG.md).
- Added explicit Phase 5 `@deprecated` facade removal reminder in [`docs/Plans/ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) (retained active in `docs/Plans/`).
- Synchronized [`ADR-020`](../../../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-021`](../../../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../../../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md), [`SRS-04`](../../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`SRS-06`](../../../specs/srs_06_system_one_provider_conformal_triage_and_calibration.md), [`docs/architecture/02_agent_orchestration_and_decision_engine.md`](../../../architecture/02_agent_orchestration_and_decision_engine.md), [`docs/architecture/04_credit_metering_and_settlement_architecture.md`](../../../architecture/04_credit_metering_and_settlement_architecture.md), [`docs/guides/ai/ai-models-config.md`](../../../guides/ai/ai-models-config.md), [`docs/TECHNICAL_DEBT_REGISTER.md`](../../../TECHNICAL_DEBT_REGISTER.md), [`docs/README.md`](../../../README.md), and root [`README.md`](../../../../README.md).
