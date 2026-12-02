# Phase 3 Closure Dossier — Native Graph Runtime, `v: 2` Gzip Checkpoints, Reducers & State Channels

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-RECORD-STABILIZATION-03` |
| **Classification** | `PERMANENT PHASE CLOSURE DOSSIER` |
| **Execution Plan** | [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) (`Phase 3 / Tasks 3.A–3.C`) |
| **Release Version** | `Elixent v0.32.0` |
| **Closure Date** | `2026-11-30` |
| **Authoritative Specs** | [`ADR-009`](../../../architecture/adrs/adr_009_native_graph_orchestration_engine.md), [`ADR-010`](../../../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-018`](../../../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../../../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`SRS-01`](../../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-02`](../../../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md), [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) |
| **Plan Archival Status** | `ACTIVE MULTI-PHASE ROADMAP` — `docs/Plans/ELIXENT_EXECUTION_PLAN.md` remains active for Phases 4–7 and is archived only at Phase 7. |

---

## 1. Executive Summary

Phase 3 executes **Tasks `3.A`–`3.C`** of the Comprehensive Elixent Architectural Stabilization & Requirements Execution Plan across **Wave 3.1** (`3.A` `v: 2` gzip checkpoint compression + `3.B` precedence, scoring & cycle-boundary pure reducers) and **Wave 3.2** (`3.C` 29-channel `AgentGraphState` & `ElixentNativeGraphRunner` runtime upgrade):

1. **Task 3.A (`src/core/agent/checkpoint-serializer.ts`):** Upgraded `EncryptedCheckpointEnvelope` into a discriminated union of `EncryptedCheckpointEnvelopeV1` (`v: 1`, uncompressed UTF-8 JSON, `encoding === undefined`) and `EncryptedCheckpointEnvelopeV2` (`v: 2`, `encoding: "gzip"`). `encryptAgentGraphState` now serializes to UTF-8 JSON, enforces fail-closed `assertNoVaultPlaintextLeak` (`>= 4` chars against active ephemeral vault plaintexts while allowing `vault_ref://`), compresses via `zlib.gzipSync` strictly prior to `AES-256-GCM` encryption (`HKDF-SHA-256`, 12-byte IV, 16-byte GCM tag, AAD `elixent:v1:checkpoint:agent_graph_state`), and emits `v: 2` envelopes. `isEncryptedCheckpointEnvelope` and `decryptAgentGraphState` support seamless backward-compatible `v: 1` reads alongside `v: 2` `zlib.gunzipSync` decompression with explicit corrupt-stream error diagnostics.
2. **Task 3.B (`src/core/agent/reducers.ts`):** Aliased `ClarifyingQuestionBatch = QuestionQueue` (from `decision-schemas.ts`), exported `MAX_REVALIDATION_WAVES = 4`, `SEARCH_EVIDENCE_KIND_RANK` (`section_body: 3`, `lexical_match: 2`, `heading_stub: 1`), and `getEvidenceRank`, upgraded `reduceSearchReport` to enforce strict rank precedence (`section_body > lexical_match > heading_stub`) while preserving `ownBodyHash`, upgraded `reduceInvalidationMap` with an upgrade-only / non-downgrading `proseRefSyncOnly` invariant (`proseRefSyncOnly: true` upgrades to full-synthesis on `${fileId}:${headingSlug}` collision and never downgrades full-synthesis back to `proseRefSyncOnly: true`), added canonical `ScoredDecisionCandidate` / `ScoredDecisionCandidateV2Extensions` / `SearchLoopOrigin` / `SectionInvalidationTarget` / `PendingHashRefresh` types, and implemented deterministic pure reducers `reduceScoredDecisions` and all 11 cycle-boundary HTMS/Nogood/Drift/Revalidation reducers (`reducePendingNogoodMutations`, `reducePendingHashRefreshes`, `reduceNogoods`, `reduceDeferredStaleDecisionIds`, `reduceCutoffSurvivingIds`, `reduceProseRefSyncTargets`, `reduceStaleRegenerationQueue`, `reduceRegeneratedDecisionIds`, `reduceRevalidationWaveDepth`, `reduceSearchLoopOrigin`, `reduceBypassRelationalLinkingForStaleChild`).
3. **Task 3.C (`src/core/agent/state.ts`, `src/core/agent/engine/runner.ts`, `src/core/agent/graph.ts`, & caller type alignments):** Expanded `AgentGraphState` and `createInitialAgentGraphState` from 18 to **29 canonical channels** (adding all 11 `SRS-01 §2.4` channels), added `resetSearchLoopCount?: boolean` on `AgentGraphStateDelta`, extended `AssumptionItem` with `candidateDecisionIds`, `neutralOptions`, `constrainedByPrior`, `revalidationOrigin`, and `reopenedFromDecisionId`, wired `applyStateDelta` to all new reducers, exported `DEFAULT_MAX_SUPER_STEPS = 35`, re-exported `MAX_REVALIDATION_WAVES = 4`, exported `NodeTokenUsage`, extended `NodeExecutionResult` with optional `usage` and `actualTotalCostMicro` on both `COMPLETED` and `INTERRUPTED` outcomes, added optional `expectedVersion` and `expectedEtag` OCC tokens to the `vault_file_commit_required` branch of `AgentStreamEvent`, raised `createElixentAgentGraph` default `maxSuperSteps` to `DEFAULT_MAX_SUPER_STEPS` (`35`), and aligned downstream `ScoredDecisionCandidate` / `ClarifyingQuestionBatch` consumer types across `hitl-nodes.ts`, `jev-scoring-nodes.ts`, `resolution-and-ledger-nodes.ts`, and `use-ai-stream.ts`.

---

## 2. Phase 3 Wave Topology

```mermaid
flowchart LR
    subgraph W31 ["Wave 3.1 — Checkpoint Compression & Pure Reducers"]
        T3A["Task 3.A<br/>checkpoint-serializer.ts<br/>(v: 2 gzip before AES-256-GCM + v: 1 compat + vault guard)"]
        T3B["Task 3.B<br/>reducers.ts<br/>(reduceSearchReport precedence, reduceScoredDecisions, 11 cycle reducers)"]
    end
    subgraph W32 ["Wave 3.2 — 29-Channel State & Native Graph Runner"]
        T3C["Task 3.C<br/>state.ts, engine/runner.ts, graph.ts & caller type alignment<br/>(29 channels, maxSuperSteps=35, NodeTokenUsage, vault OCC tokens)"]
    end
    T3A & T3B --> T3C
```

---

## 3. Verified Implementation Deliverables (`file:line` Inventory)

| Task | Module & Lines | Verified Delivered Behavior |
| :--- | :--- | :--- |
| **`3.A`** | [`src/core/agent/checkpoint-serializer.ts`](../../../../src/core/agent/checkpoint-serializer.ts#L39-L303) | Defines `EncryptedCheckpointEnvelopeV1`, `EncryptedCheckpointEnvelopeV2` (`v: 2`, `encoding: "gzip"`), and union `EncryptedCheckpointEnvelope`; validates both versions in `isEncryptedCheckpointEnvelope`; enforces `assertNoVaultPlaintextLeak` -> `zlib.gzipSync` -> `AES-256-GCM` (`AAD = elixent:v1:checkpoint:agent_graph_state`) in `encryptAgentGraphState`; decrypts `v: 1` raw JSON and `v: 2` `zlib.gunzipSync` payloads in `decryptAgentGraphState`. |
| **`3.B`** | [`src/core/agent/reducers.ts`](../../../../src/core/agent/reducers.ts#L54-L642) | Exports `SearchLoopOrigin`, `SectionInvalidationTarget`, `PendingHashRefresh`, `ScoredDecisionCandidateV2Extensions`, `ScoredDecisionCandidate`, `ClarifyingQuestionBatch = QuestionQueue`, `MAX_REVALIDATION_WAVES = 4`, `SEARCH_EVIDENCE_KIND_RANK`, `getEvidenceRank`, rank-precedence `reduceSearchReport`, upgrade-only / non-downgrading `proseRefSyncOnly` `reduceInvalidationMap` (`L430-L465`), `reduceScoredDecisions` (`upsertByKey` by `decisionId`), and all 11 HTMS/Nogood/Drift/Revalidation pure reducers. |
| **`3.C`** | [`src/core/agent/state.ts`](../../../../src/core/agent/state.ts#L56-L480) | Re-exports `MAX_REVALIDATION_WAVES` and updated reducer types; extends `AssumptionItem` with 5 optional fields; expands `AgentGraphState`, `createInitialAgentGraphState`, and `applyStateDelta` to all **29** canonical channels plus `resetSearchLoopCount?: boolean` on `AgentGraphStateDelta`. |
| **`3.C`** | [`src/core/agent/engine/runner.ts`](../../../../src/core/agent/engine/runner.ts#L26-L250) & [`src/core/agent/graph.ts`](../../../../src/core/agent/graph.ts#L14-L264) | Exports `DEFAULT_MAX_SUPER_STEPS = 35`, re-exports `MAX_REVALIDATION_WAVES = 4`, exports `NodeTokenUsage`, extends `NodeExecutionResult` (`usage`, `actualTotalCostMicro`) on `COMPLETED`/`INTERRUPTED`, adds `expectedVersion?` and `expectedEtag?` to `AgentStreamEvent` (`vault_file_commit_required`), preserves `currentStepIndex: stepIndex` injection into `nodeCtx`, and wires `DEFAULT_MAX_SUPER_STEPS` in `createElixentAgentGraph`. |
| **`3.C`** | [`src/core/agent/nodes/hitl-nodes.ts`](../../../../src/core/agent/nodes/hitl-nodes.ts#L24-L300), [`jev-scoring-nodes.ts`](../../../../src/core/agent/nodes/jev-scoring-nodes.ts#L23-L176), [`resolution-and-ledger-nodes.ts`](../../../../src/core/agent/nodes/resolution-and-ledger-nodes.ts#L20-L105), [`src/hooks/use-ai-stream.ts`](../../../../src/hooks/use-ai-stream.ts#L180-L195) | Aligns `ScoredDecisionCandidate` imports/re-exports (retiring duplicate local declaration in `resolution-and-ledger-nodes.ts`), checks `evaluatedByModelId` before legacy `modelId` in `hitl-nodes.ts`, and aligns mutable array typing in `normalizeQuestionsList` with `ClarifyingQuestionBatch = QuestionQueue`. |
| **Tests** | [`src/test/agent/{checkpoint-serializer,reducers-and-state,native-state-and-payload,native-graph-runner,langgraph-orchestration}.test.ts`](../../../../src/test/agent/checkpoint-serializer.test.ts) | Expands unit & cross-contract coverage across all 5 suites (`+64` net tests vs. `v0.31.0`, including `+4` `reduceInvalidationMap` upgrade-only / non-downgrading tests in `reducers-and-state.test.ts`, bringing `npm run test` to `168` suites / `3,541` tests passing). |

---

## 4. Verification Gate Results, Resolved Audit Findings & Advisory Phase 5 Notes

| Gate / Command | Execution Outcome | Observed Coverage & Notes |
| :--- | :---: | :--- |
| **`npx tsc --noEmit`** | **PASS** (Exit `0`) | Zero TypeScript compilation errors across full repository. |
| **`npm run lint`** | **PASS** (Exit `0`) | `0` errors; `1` pre-existing warning (`WorkspacePermissionMode` unused in [`src/client/rpc-client.ts:18`](../../../../src/client/rpc-client.ts#L18)); **`0` Phase 3 warnings**. |
| **`npm run audit:ci`** | **PASS** (Exit `0`) | `0` production runtime vulnerabilities; `0` full-tree vulnerabilities. |
| **`npm run test:ci-gate`** | **PASS** (Exit `0`) | `30 / 30` CI gating & `$GITHUB_STEP_SUMMARY` contract checks passed. |
| **`npm run test`** | **PASS** (Exit `0`) | `168 / 168` unit & contract test files, **`3,541 / 3,541` tests passed** (`0` failures, `417.86s`). |
| **`npm run test:live` / `npm run test:e2e`** | **Retained Baseline** | Phase 3 modifies pure in-memory agent runtime modules with zero schema or E2E contract mutations; retains verified `22` live suites / `101` tests and `18` E2E specs / `20` journeys in [`docs/METRICS.json`](../../../METRICS.json) ahead of Phase 7 full release gate. |
| **`npm run docs:sync` · `docs:check` · `lint:links`** | **PASS** (Exit `0`) | Executed after final documentation edits; `100%` SSOT metrics sync and `0` broken markdown links. |

### Resolved Phase 3 Audit Findings
- **ESLint Unused Import (`src/core/agent/state.ts`):** Removed unused local `type ScoredDecisionCandidateV2Extensions` import while preserving the re-export from `./reducers` (`npm run lint` reduced to `0` Phase 3 warnings).
- **`reduceInvalidationMap` Upgrade-Only Invariant (`src/core/agent/reducers.ts:430-465`):** Upgraded `${fileId}:${headingSlug}` deduplication so `proseRefSyncOnly: true` upgrades to a full-synthesis target when collided (`!section.proseRefSyncOnly`) and never downgrades an existing full-synthesis target back to `proseRefSyncOnly: true`, verified by `+4` unit tests in `src/test/agent/reducers-and-state.test.ts`.
- **Stale `18-Channel` JSDoc (`src/core/agent/state.ts`):** Synchronized module, interface, and factory comments to accurately reflect the `29-Channel` `AgentGraphState`.

### Advisory Notes Deferred to Phase 5 Wiring
- **`clarification_answers` Union Widening (`src/core/agent/state.ts:180`):** Currently typed as `Record<string, unknown> | null` (runtime `hitl-nodes.ts:203` already handles `Array.isArray(raw)`); widen to `ClarificationResponse["answers"] | Record<string, unknown> | null` per `SRS-01 §2.4` when migrating `hitl-nodes.ts` in Phase 5.
- **`scored_decisions` Explicit-Clear Path (`src/core/agent/reducers.ts:507-512`, `src/core/agent/state.ts:225-229`):** `reduceScoredDecisions` intentionally treats `[]` as a no-op to preserve settled items across `G-05 -> Node 2` loops; if Phase 5 `Node 1` ever resets turn state on a resumed checkpoint, add an explicit `clearScoredDecisions?: boolean` flag on `AgentGraphStateDelta`.

> **Governance Boundary Note:** `package.json` version remains at `0.31.0` per the documentation governance write boundary (`docs/**` + `README.md`); coordinator scope owns bumping `package.json` to `0.32.0` alongside commit creation.

---

## 5. Synchronized Living Documentation

- Updated [`docs/METRICS.json`](../../../METRICS.json) (`unitSuites: 168`, `unitTests: 3541`) and ran `npm run docs:sync` across all 7 monitored SSOT documentation targets.
- Prepended `[0.32.0] - 2026-11-30` release entry in [`docs/CHANGELOG.md`](../../../CHANGELOG.md).
- Synchronized [`docs/architecture/02_agent_orchestration_and_decision_engine.md`](../../../architecture/02_agent_orchestration_and_decision_engine.md), [`docs/architecture/03_workspace_ast_editor_and_vault_integration.md`](../../../architecture/03_workspace_ast_editor_and_vault_integration.md), [`ADR-009`](../../../architecture/adrs/adr_009_native_graph_orchestration_engine.md), [`ADR-010`](../../../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-018`](../../../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../../../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`SRS-01`](../../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-02`](../../../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md), [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`docs/TECHNICAL_DEBT_REGISTER.md`](../../../TECHNICAL_DEBT_REGISTER.md), [`docs/README.md`](../../../README.md), and root [`README.md`](../../../../README.md).
