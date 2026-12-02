# Comprehensive Elixent Architectural Stabilization & Requirements Execution Plan

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-EXECUTION-PLAN` |
| **Classification** | `COMPLETED HISTORICAL EXECUTION PLAN` (per `docs/DOCUMENTATION_GUIDELINES.md` §2 & §3 and `.agents/rules/docs-governance.md` Rule 4) |
| **Status** | `✅ CLOSED / EXECUTED (Phases 1–7 CLOSED & VERIFIED [v0.36.0] · 180 Unit Suites / 3,813 Tests · 22 Live Suites / 101 Tests · 20 E2E Specs / 24 Journeys)` |
| **Baseline Repository** | `Elixent v0.29.0` (`165 Unit Suites · 3,348 Unit Tests` + `22 Live Suites · 101 Live Tests` + `18 Playwright E2E Specs · 20 Journeys` per [`docs/METRICS.json`](../../METRICS.json)) |
| **Target Release** | `Elixent v0.36.0` (Zero Regression Tolerance across `npm run lint`, `npm run audit:ci`, `npm run test:ci-gate`, `tsc`, `vite build`, `npm run test:all`, `npx playwright test`, `verify-migrations.mjs`, and `check-markdown-links.mjs`) |
| **SSOT Architecture Suite** | • **Amended ADRs:** [`ADR-002 / ADR-003`](../../architecture/01_architecture_vision_and_adrs.md), [`ADR-009`](../../architecture/adrs/adr_009_native_graph_orchestration_engine.md) , [`ADR-010`](../../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) , [`ADR-012`](../../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) , [`ADR-013`](../../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md), [`ADR-014`](../../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) <br>• **New ADRs:** [`ADR-017`](../../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-018`](../../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`ADR-020`](../../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-021`](../../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md)<br>• **SRS Suite (`6 of 6`):** [`SRS-01`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-02`](../../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md), [`SRS-03`](../../specs/srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md), [`SRS-04`](../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-05`](../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`SRS-06`](../../specs/srs_06_system_one_provider_conformal_triage_and_calibration.md) |

---

## 1. Executive Purpose, Scope Boundaries & Hard Execution Invariants

This document is the **Authoritative, Zero-Ambiguity Execution Blueprint** for delivering **Elixent** on top of the verified **`Elixent v0.29.0` (`Vite 6 SPA + TanStack Router + Hono RPC`)** repository. It operationalizes every `(Planned / New)` contract across **`SRS-01` through `SRS-06`** and **`ADR-002/003`, `ADR-009`, `ADR-010`, `ADR-012..014`, and `ADR-017..022`** with explicit inter-phase dependencies that unlock **non-linear parallel phase tracks** wherever modules are file- and contract-disjoint.

### 1.1. Strict Scope Boundaries (`In-Scope` vs. `Out-of-Scope`)

1. **Strictly In-Scope:**
   - **Pre-Condition Assumed:** `ADR-017..022` (`docs/architecture/adrs/`) and `SRS-05..06` (`docs/specs/`) are merged prior to executing `Phase 1`; no `Phase 0` pre-flight remediation is required because `v0.29.0` builds and passes cleanly with zero structural blockers.
   - **AI Gateway & Financial Metering Hardening (`Phase 1`):** Multi-provider `SINGLE_PASS_DECISION` model profiles & canonical `ModelOfflineCalibrationTable` schema (`models.config.json`, `derivation.ts`, retaining `@deprecated calibrationPriors` until `Phase 4`), `resolveLanguageModel` + `@ai-sdk/openai` + `ProviderNotConfiguredError` dispatch, brand-agnostic `REDIS_KEYS` & strict `bigint` `formatMicroCredits` helpers (`constants.ts`), atomic Redis Lua hardening (`RESERVE_OR_EXTEND_LUA` non-negative/zero-output guards; `SETTLE_OPERATION_LUA` `writeStepDone`, overrun debit, evicted wallet phantom-key guard), per-`(modelId, keyIndex)` `429` cooldowns & circuit-breaker hygiene (`key-rotation.ts`, `client.ts`), pre-TTFT streaming retry & `503` fallback chain (`StreamingGenerationResult` consuming `fullStream`), exact `NodeExecutionResult.usage` / `stepAttempt` / `100%` refund metering (`node-gate.ts`), and signed `deltaMicro` balance reconciliation (`ai-settlement-service.ts`, `rpc.routes.ts`).
   - **Symbolic Truth Maintenance, Weight Engine, Workspace OCC & Schemas (`Phase 2`):** Direct body-only `HeadingNode.ownBodyHash` (`32`-hex) (`heading-slicer.ts`), `SectionReadResult.ownBodyHash` & `DecisionLedgerReadResult` + canonical `DecisionLedgerDocument` re-export (`provider.ts`), vault plaintext redaction (`ephemeral-memory-map.ts`), updated Zod contracts (`decision-schemas.ts` incl. `ScopedSemanticNogoodSchema`), `DecisionLedgerDocument` `v2.1.0` compact JSON + `Elixent HTMS` 4-state lifecycle (`IN | STALE | OUT | SUPERSEDED`) + `PositiveJustification` + `OVERRIDES` exclusion + 5-consumer `IN`-only helpers (`dag.ts`), atomic SQL `OCC` + `allowAIOnEncryptedFiles` & encrypted write fail-closed guards (`cloud-provider.ts`), 6-component locally monotonic Change Weight (`36/22/20/10/7/5`) + `Post-Order DFS` Gated Hard-Edge AGM `EE2` + permanent `impactTier` + non-destructive `Mark-Stale` + `buildProvisionalLedgerProjection` (`cutoffSurvivingIds` `STALE -> IN`) + `ScopedSemanticNogood` registry (`<= 500`, subsumption, hard veto) + 3-zone relational routing (`0.45/0.70`, `W_eff >= 40` ambiguity guard) & `Anti-Domino` (`invalidation.ts`, `candidate-retriever.ts`, `relational-linker.ts`, `decision-graph-tools.ts`), plus `orchestrator-node.ts:230-231` caller unwrap and `resolution-and-ledger-nodes.ts` literal alignment.
   - **Native Graph Runtime (`Phase 3`):** `v: 2` pre-encryption `gzip` checkpoint envelopes with `v: 1` read compatibility (`checkpoint-serializer.ts`), cycle-boundary reducers & `reduceSearchReport` precedence (`reducers.ts`), extended `AgentGraphState` channels (`state.ts`), and `maxSuperSteps = 35` / `MAX_REVALIDATION_WAVES = 4` / typed `NodeExecutionResult.usage` forwarding & `AgentExecutionEvent` OCC tokens (`engine/runner.ts`).
   - **`SystemOneProvider`, Dual-Space Conformal Triage, Calibration & Calling-Node Convergence (`Phase 4` + `Phase 5` Clean-Cut Gate):** Retiring `calibrationPriors` from `models.config.json` and merging `Phase 4` breaking signature removals (`lib/jev/{client,calibration-store,conformal-classifier}.ts`) with `Phase 5` calling-node migrations (`Nodes 1..9` + `post_settlement_viability_gate_node`, `graph.ts`, `stream-payload.ts`, `agent.routes.ts`) under one strict Clean-Cut Commit Gate (zero temporary compatibility facades).
   - **Client UX & Dev Server Hardening (`Phase 6`):** Vite dev `AbortSignal` propagation (`vite.config.ts`), fractional credit display (`dashboard-page.tsx`, `account-page.tsx`), `DecisionGraphExplorer` (`IN`/`STALE`/`SUPERSEDED`, `OVERRIDES`, `W_base`/`W_eff`, `activeNogoods`) with shared modal context (`workspace-tab-bar.tsx`, `sidebar.tsx` + `useOptionalWorkspaceTabs()` fallback), Guarded `HITLQuestionCard` (`max(12)` paginated `5`/page, collapsed `"Show all options"` preserving $\mathcal{C}_{\text{out}}$-miss observability, `overrideReason` selector), real-time BiDi assistant transcript, true `9+1` canonical stage indicator with accurate `skipped` states, `normalizeQuestionsList` guarded metadata preservation, and `expectedVersion`/`expectedEtag` vault commit forwarding (`stream-handler.ts`, `use-ai-stream.ts`, `use-editor-orchestrator.ts`, `chat-panel.tsx`, `editor-page.tsx`).
   - **Verification, Popperian 7-Gate Calibration Harness & Plan Archival (`Phase 7`):** Deterministic unit/contract/live suites across `src/test/**` (5 sharded domain tasks incl. `multi-workspace-isolation.live.test.ts` and `vite-dev-proxy.test.ts`), Playwright E2E journeys in `e2e/specs/` (`workers: 1`), full CI release gate verification, and archival of this plan into `docs/records/plans/` with `docs/README.md` §2.6–2.7 index update.
2. **Strictly Out-of-Scope:**
   - **Live Operational `Day-1 -> Day-60` Field Data Collection:** Production benchmark collection ($N_0 \ge 200$ real labeled decisions per vendor model and $N_{0,\text{pass2}} \ge 200$ escalated production decisions for Gate #1 unlock) is an operational post-build calibration workflow governed by `ADR-022`. This plan implements and deterministically verifies 100% of the calibration, drift-monitoring, and Popperian gate engines against synthetic paired fixtures while shipping `enablePass2StrictAutoApproval = false` (`Day-1 Safe Default`).
   - **Unrelated Codebase Refactoring:** Broad directory restructuring, renaming unrelated modules, or adding new database migrations outside the active SRS suite are strictly excluded (all ledger and checkpoint contracts operate on existing `schema.files` and `schema.agentCheckpoints`).

### 1.2. Eight Hard Execution Invariants & Boundary Guardrails

1. **Strict Dependency-Scoped Cumulative Progression & Clean-Cut Phase 4+5 Convergence:**
   - Every Phase $P$ assumes **only** that its explicitly declared upstream `Prerequisites` have been completed, verified, and committed. `Phase 1` $\parallel$ `Phase 2` have zero mutual runtime or file dependencies and may execute concurrently. `Phase 4` (`lib/jev/*` breaking signature removals + removing `calibrationPriors` from `models.config.json`) converges directly with `Phase 5` (migrating all calling nodes and `relational-linker.ts`) under a **single merged Clean-Cut Commit Gate (`Gate 4/5`)** with zero temporary compatibility facades.
2. **Zero File-Write Contention Across Parallel Phases & Waves:**
   - No two parallel phases and no two tasks inside any `[PARALLEL]` wave ever touch the same file. Every file path inside a parallel slice is exclusively owned by a single task; convergence modules execute strictly in `[SEQUENTIAL]` waves.
3. **Client/Server AST Boundary Guard (`vite.config.ts` `clientServerBoundaryGuardPlugin`):**
   - Browser-reachable modules (`src/client/**`, `src/components/**`, `src/hooks/**`, `src/lib/metering/constants.ts`, and `src/core/agent/atms/{dag,invalidation}.ts`) MUST NEVER import `@/server/**`, `node:*`, `drizzle-orm`, or `*.server.*`.
4. **Zero-Knowledge Plaintext Isolation (`ADR-016`, `ADR-018`, `ADR-019`):**
   - All state-persisted narrative, rationale, nogood `conflictPrinciple`, and error-body strings MUST pass through `redactVaultPlaintextsForState` (`src/lib/vault/ephemeral-memory-map.ts`) prior to returning in `stateDelta` or throwing `JevApiError`. `encryptAgentGraphState` enforces fail-closed `assertNoVaultPlaintextLeak` (`>= 4` chars) prior to `gzip` and `AES-256-GCM`. Plaintext `v2.1.0` ledger JSON is never persisted directly to `schema.files.content` for encrypted workspaces.
5. **Single-Layer Metering & Signed `deltaMicro` Accounting (`ADR-004`, `SRS-04`):**
   - `withMeteredNodeGate` is the sole active production metering gate (`Nodes 2, 3, 4, 5, 8, 9` and `post_settlement_viability_gate_node`). `agent.routes.ts` never wraps SSE frames in an outer `StreamGovernor`. Every pending debit entry in `credit:pending_settlements:${userId}` uses signed negative `deltaMicro = -BigInt(actualTotalCostMicro)` so `effectiveBalance = max(0n, pgBalance + sum(deltaMicro))`.
6. **Epistemic Neutrality & No Optimistic Production Fallbacks (`ADR-013`, `ADR-020`, `ADR-021`):**
   - `NeutralOptionSchema` prohibits pre-scoring `rationaleAndPremises`; `RESCORE_EXISTING_OPTIONS` strips prior rationales before rescoring; `SystemOneProvider` never substitutes `0.8` / `0.5` defaults or mock evaluators when `NODE_ENV !== "test"`; `ScopedSemanticNogood` hard vetoes block both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE` as well as Pass-2 auto-approval.
7. **Zero Broken Intermediate Commits & Clean-Cut Production Code (`Phases 1–6`):**
   - Implementation tasks across `Phases 1–6` execute Clean Cut strictly on production code (no compatibility shims or dead parallel paths), while each phase specifies the affected existing test files whose assertions/mocks must align with the changed contracts before its Commit Gate closes (`npx tsc --noEmit`, `npm run build`, and targeted Vitest suites). Dedicated new test-suite authoring belongs exclusively in `Phase 7`.
8. **Deterministic Verification Discipline:**
   - Unit and contract tests execute with zero live external vendor network calls (`vitest run`). Integration and E2E suites exercise real in-process/database contracts without artificial stubs (`npm run test:all`, `npx playwright test` with `workers: 1`).

---

## 2. Master 7-Phase Non-Linear Execution DAG

```mermaid
flowchart TB
    classDef parTrackA fill:#e3fafc,stroke:#0c8599,stroke-width:1.5px,color:#0b7285
    classDef parTrackB fill:#fff4e6,stroke:#d9480f,stroke-width:1.5px,color:#9c3605
    classDef seqTask fill:#f3f0ff,stroke:#5f3dc4,stroke-width:1.5px,color:#3b267d
    classDef gateNode fill:#d3f9d8,stroke:#2b8a3e,stroke-width:2px,color:#1b4332

    BASE(["Baseline: Elixent v0.29.0<br/>(ADRs 017-022 & SRS 05-06 Merged)"]):::gateNode

    subgraph STAGE_1 ["Parallel Stage 1 — Independent Tracks (Zero File Overlap)"]
        direction LR
        subgraph P1 ["Phase 1 [Track A]: AI Gateway, Metering Lua & Credit Balance (SRS-04)"]
            direction TB
            T1A["1.A [PAR]: models.config.json & derivation.ts"]:::parTrackA
            T1B["1.B [PAR]: constants.ts (REDIS_KEYS + formatMicroCredits) & lua-scripts.ts"]:::parTrackA
            T1C["1.C [PAR | 1.A,1.B]: redis.ts, key-rotation.ts & ai/client.ts"]:::parTrackA
            T1D["1.D [PAR | 1.A,1.B]: node-gate.ts, ai-settlement-service.ts & rpc.routes.ts"]:::parTrackA
            G1(["Commit Gate 1"]):::gateNode
            T1A & T1B --> T1C & T1D --> G1
        end

        subgraph P2 ["Phase 2 [Track B]: AST ownBodyHash, OCC, HTMS, Nogoods, Weight & Schemas (SRS-01/02/05)"]
            direction TB
            T2A1["2.A1 [PAR]: heading-slicer.ts & provider.ts"]:::parTrackB
            T2A2["2.A2 [PAR]: ephemeral-memory-map.ts"]:::parTrackB
            T2B["2.B [PAR]: decision-schemas.ts (Planned Zod + Nogood)"]:::parTrackB
            T2C["2.C [SEQ | 2.A1,2.A2,2.B]: atms/dag.ts (v2.1.0 HTMS, IN-only, OVERRIDES, Nogoods)"]:::seqTask
            T2D["2.D [PAR | 2.C]: cloud-provider.ts (+ orchestrator-node & ledger literals)"]:::parTrackB
            T2E1["2.E1 [PAR | 2.C]: atms/invalidation.ts (Weight, EE2, Mark-Stale, Projection, Nogoods)"]:::parTrackB
            T2E2["2.E2 [PAR | 2.C]: candidate-retriever.ts, relational-linker.ts & tools"]:::parTrackB
            G2(["Commit Gate 2"]):::gateNode
            T2A1 & T2A2 & T2B --> T2C --> T2D & T2E1 & T2E2 --> G2
        end
    end

    BASE --> P1
    BASE --> P2

    subgraph STAGE_2 ["Stage 2 — Native Graph Runtime (Phase 3), followed by Clean-Cut Convergence (Phase 4 + Phase 5)"]
        direction LR
        subgraph P3 ["Phase 3: Native Graph Runtime, Gzip Checkpoints & Reducers (SRS-01/05)"]
            direction TB
            T3A["3.A [PAR]: checkpoint-serializer.ts (v:2 gzip + vault guard)"]:::parTrackA
            T3B["3.B [PAR]: reducers.ts (precedence + cycle reducers)"]:::parTrackA
            T3C["3.C [SEQ | 3.A,3.B]: state.ts & engine/runner.ts"]:::seqTask
            G3(["Commit Gate 3"]):::gateNode
            T3A & T3B --> T3C --> G3
        end

        subgraph P4_P5 ["Phase 4 + Phase 5 [Clean-Cut Backend Convergence]: SystemOneProvider, Conformal Triage, Calibration & 9+1 Nodes"]
            direction TB
            subgraph P4 ["Phase 4 [Track D]: models.config.json (retire calibrationPriors), SystemOneProvider & Calibration"]
                direction TB
                T4A["4.A [PAR]: lib/jev/client.ts & models.config.json"]:::parTrackB
                T4B["4.B [PAR]: lib/jev/calibration-store.ts"]:::parTrackB
                T4C["4.C [SEQ | 4.A,4.B]: lib/jev/conformal-classifier.ts"]:::seqTask
                T4A & T4B --> T4C
            end
            subgraph P5 ["Phase 5: 9+1 Canonical Nodes, Drift Guard, OCC Rebase & SSE"]
                direction TB
                T5A1["5.A1 [PAR]: orchestrator-node.ts & direct-response-node.ts"]:::parTrackA
                T5A2["5.A2 [PAR]: search-nodes.ts (Lazy Drift Guard)"]:::parTrackA
                T5B1["5.B1 [PAR]: assumption-and-linker-nodes.ts & relational-linker.ts"]:::parTrackA
                T5B2["5.B2 [PAR]: jev-scoring-nodes.ts"]:::parTrackA
                T5C1["5.C1 [PAR]: hitl-nodes.ts"]:::parTrackA
                T5C2["5.C2 [PAR]: resolution-and-ledger-nodes.ts (PSVG + Node 7 OCC)"]:::parTrackA
                T5C3["5.C3 [PAR]: document-writer-node.ts"]:::parTrackA
                T5D["5.D [SEQ | 5.A1..5.C3]: graph.ts, stream-payload.ts & agent.routes.ts"]:::seqTask
                T5A1 & T5A2 & T5B1 & T5B2 & T5C1 & T5C2 & T5C3 --> T5D
            end
            G45(["Merged Clean-Cut Commit Gate 4/5"]):::gateNode
            T4C --> T5A1 & T5A2 & T5B1 & T5B2 & T5C1 & T5C2 & T5C3
            T5D --> G45
        end
    end

    G1 & G2 --> P3
    G3 --> P4_P5

    subgraph P6 ["Phase 6 [Client & Dev UX]: Transcript, 9+1 Stages, Guarded HITL v2, Graph UI & Decimal Balance"]
        direction TB
        T6A1["6.A1 [PAR | P1]: vite.config.ts (AbortSignal)"]:::parTrackB
        T6A2["6.A2 [PAR | P1]: dashboard-page.tsx & account-page.tsx"]:::parTrackB
        T6B["6.B [PAR | P2]: decision-graph-explorer.tsx, workspace-tab-bar.tsx & sidebar.tsx"]:::parTrackB
        T6C["6.C [PAR | P2]: hitl-question-card.tsx (QuestionQueue from decision-schemas)"]:::parTrackB
        T6D1["6.D1 [SEQ | P5,6.A1..6.C]: stream-handler.ts & use-ai-stream.ts"]:::seqTask
        T6D2["6.D2 [PAR | 6.D1]: use-editor-orchestrator.ts & editor-page.tsx"]:::parTrackB
        T6D3["6.D3 [PAR | 6.D1]: chat-panel.tsx"]:::parTrackB
        G6(["Commit Gate 6"]):::gateNode
        T6A1 & T6A2 & T6B & T6C --> T6D1 --> T6D2 & T6D3 --> G6
    end

    G45 --> P6

    subgraph P7 ["Phase 7 [Release Closure]: Sharded Unit/Live/E2E Suites, Popperian 7-Gate Verification & Plan Archival"]
        direction TB
        T7A["7.A1..7.A5 [PAR]: 5 sharded Vitest suites + live SQL OCC & Vite abort tests"]:::parTrackA
        T7B["7.B [PAR]: Playwright E2E journeys in e2e/specs/ (workers: 1)"]:::parTrackA
        T7C["7.C [SEQ | 7.A,7.B]: Full CI release gate + archive plan to docs/records/plans/ & update docs/README"]:::seqTask
        G7(["Final Release Gate 7 (v0.36.0)"]):::gateNode
        T7A & T7B --> T7C --> G7
    end

    G6 --> P7
```

---

## 3. Seven-Phase Dependency & Commit Register

| Phase | Target Semver | Prerequisites (`Depends On`) | Can Run In Parallel With | Single Responsibility Scope (`SRP`) | Waves & Tasks | Target Git Commit |
| :--- | :---: | :--- | :--- | :--- | :---: | :--- |
| **`Phase 1`** | `v0.30.0` | None (`v0.29.0`) | **`Phase 2`** | Multi-provider model registry & `ModelOfflineCalibrationTable` types (retaining `calibrationPriors` until `Phase 4`), `resolveLanguageModel` (`@ai-sdk/openai` + `ProviderNotConfiguredError`), brand-agnostic `REDIS_KEYS` & strict `bigint` `formatMicroCredits`, hardened Redis Lua scripts, gateway key-rotation/circuit-breaker/`503` fallback/pre-TTFT streaming retry, exact `NodeGate` metering, and signed `deltaMicro` balance reconciliation (`SRS-04`, `SRS-03 §8`). | `2` Waves (`4` Tasks: `1.A–1.D`) | `feat(gateway-metering): harden multi-provider gateway, Lua scripts, exact node metering, and credit balance reconciliation` |
| **`Phase 2`** | `v0.31.0` | None (`v0.29.0`) | **`Phase 1`** | Direct body-only `HeadingNode.ownBodyHash`, `IWorkspaceProvider` / `CloudPostgresWorkspaceProvider` SQL `OCC`, `allowAIOnEncryptedFiles` & encrypted write guards + compact `v2.1.0` ledger, vault plaintext redaction, updated Zod schemas (`ScopedSemanticNogoodSchema`, `RelationalLinkPairInputSchema`), `Elixent HTMS` 4-state DAG (`IN`-only / `OVERRIDES`), `ScopedSemanticNogood` registry (`<= 500`), 6-component Change Weight (`36/22/20/10/7/5`) + `Post-Order DFS EE2` + `Anti-Domino` (`W_eff >= 40` ambiguity guard), hybrid candidate retrieval, graph tools, and caller literal alignment (`SRS-01 §4–5`, `SRS-02`, `SRS-05`). | `3` Waves (`7` Tasks: `2.A1, 2.A2, 2.B, 2.C, 2.D, 2.E1, 2.E2`) | `feat(htms-weight): implement ownBodyHash, ledger OCC v2.1.0, HTMS lifecycle, nogood registry, and 6-component weight engine` |
| **`Phase 3`** | `v0.32.0` | `Phase 1`, `Phase 2` | *(Pre-Convergence Runtime)* | `v: 2` pre-encryption `gzip` checkpoint envelopes (`v: 1` read compat), cycle-boundary reducers & `reduceSearchReport` precedence (`section_body > lexical_match > heading_stub`), extended `AgentGraphState` channels, and `ElixentNativeGraphRunner` (`maxSuperSteps = 35`, `MAX_REVALIDATION_WAVES = 4`, typed `usage` & `expectedVersion`/`expectedEtag` forwarding) (`SRS-01 §2`, `SRS-02 §4.3`, `SRS-05 §3.3,4.3`). | `2` Waves (`3` Tasks: `3.A–3.C`) | `feat(runtime): upgrade native graph runner with gzip checkpoints, drift/HTMS state channels, and precedence reducers` |
| **`Phase 4`** | `v0.33.0` | `Phase 1`, `Phase 2`, `Phase 3` | *(Merged Clean-Cut Gate `4/5` with `Phase 5`)* | Unified `SystemOneProvider` transport, retiring `calibrationPriors` from `models.config.json`, Arabic/RTL locale routing, deterministic chunking (`<= 80`/`<= 25` Qs) with `Promise.allSettled` isolation, `$0`-output `Lazy Consumption` packers, offline paired calibration validation, dual-layer `userId`-bound drift monitor (`Sybil <= 5%`, `n_global >= 20`, `n_user >= 20`, `Anti-Ratchet`, Silent Telemetry), and Dual-Space Conformal Triage (`Pass-1`/`Pass-2`, Simplex $Z$, `Day-1 Safe Default`, `Nogood` hard veto) (`SRS-06`, `SRS-05 §3.4`). | `2` Waves (`3` Tasks: `4.A–4.C`) | *(Committed with `Phase 5` at Clean-Cut Convergence Gate `4/5` — zero temporary facades)* |
| **`Phase 5`** | `v0.34.0` | `Phase 3`, `Phase 4` | *(Backend Convergence Gate `4/5`)* | All 9 replay-safe canonical nodes + metered `post_settlement_viability_gate_node` (`0.85/0.80` cutoff, `proseRefSyncOnly`, Wave-4 `deferredStaleDecisionIds`), Fail-Closed error boundaries (`Nodes 1, 2, 3, 9`), Post-`Node 2` lazy drift guard (`pendingHashRefreshes -> Node 7` + drift re-queueing), `Node 7` single atomic commit (`1-shot OCC Rebase`, `clearInvalidationMap: true`, `isLoadBearing` SSOT), `G-01..G-06` + `G-PSVG` wiring (`graph.ts`), `stream-payload.ts`, `agent.routes.ts` terminal SSE + post-stream settlement flush, and Clean-Cut purge of `orchestratorNode`/`__interrupt__`/legacy provenance (`SRS-01 §3`, `SRS-04 §3.7`, `SRS-05`, `SRS-06`). | `2` Waves (`8` Tasks: `5.A1, 5.A2, 5.B1, 5.B2, 5.C1, 5.C2, 5.C3, 5.D`) | `feat(agent-conformal): implement SystemOneProvider, conformal triage, 9+1 nodes, drift guard, OCC rebase, and SSE flush` |
| **`Phase 6`** | `v0.35.0` | `Phase 1`, `Phase 2`, `Phase 5` *(Wave 6.1 depends only on `Phase 1` + `Phase 2`)* | *(Wave 6.1 can overlap `Phase 3–5` once `P1+P2` close)* | Vite dev `AbortSignal` propagation, fractional credit balance display (`formatMicroCredits`), `DecisionGraphExplorer` + shared sidebar/tab modal context (`useOptionalWorkspaceTabs()` fallback + `IN`-only badge), Guarded `HITLQuestionCard` (`QuestionQueue` from `decision-schemas.ts`, pagination `5`/page, `"Show all options"` $\mathcal{C}_{\text{out}}$-miss preservation, `overrideReason`), `normalizeQuestionsList` guarded metadata preservation, `expectedVersion`/`expectedEtag` vault commit forwarding (`stream-handler.ts`, `use-ai-stream.ts`), real-time BiDi assistant transcript, true `9+1` stage indicator with accurate `skipped` states, and non-blocking `deferredStaleDecisionIds` disclosure (`SRS-03 §4–8`). | `3` Waves (`7` Tasks: `6.A1, 6.A2, 6.B, 6.C, 6.D1, 6.D2, 6.D3`) | `feat(ui): add real-time transcript, 9+1 stage indicator, guarded HITL v2, decision graph v2, decimal balance, and Vite abort` |
| **`Phase 7`** | `v0.36.0` | `Phase 6` | *(Final Closure Gate)* | Net-new comprehensive deterministic unit/contract/live suites (`5` sharded domain tasks incl. `>= 10,000`-case Algebraic Containment, synthetic paired calibration / Popperian 7-gate verification, live SQL `OCC`, and Vite `AbortSignal`), Playwright E2E journeys (`e2e/specs/`, `workers: 1`), full CI release gate execution (`lint`, `audit:ci`, `test:ci-gate`, `tsc`, `build`, `test:all`, `playwright`, `verify-migrations`, `check-markdown-links`), and archival of this plan into `docs/records/plans/` + `docs/README.md` §2.6–2.7 update. | `2` Waves (`7` Tasks: `7.A1–7.A5, 7.B, 7.C`) | `test(release): complete Elixent verification suites, Playwright E2E journeys, full release gate, and plan archival` |

---

## 4. Detailed Phase-by-Phase Specifications

---

### [Phase 1: Multi-Provider Model Registry, AI Gateway Resilience, Metering Lua Hardening & Credit Balance Reconciliation]

> **Phase Identifier:** `Phase 1 — Multi-Provider Model Registry, AI Gateway Resilience, Metering Lua Hardening & Credit Balance Reconciliation`  
> **Target Semver:** `v0.30.0`  
> **Prerequisites:** None (`Elixent v0.29.0` baseline; parallel-safe with `Phase 2`).  
> **Single Responsibility Principle (`SRP`):** Upgrade the model registry and rate-derivation types for `SINGLE_PASS_DECISION` and `offlineCalibration`, centralize brand-agnostic `REDIS_KEYS` and client-safe micro-credit formatters, harden `RESERVE_OR_EXTEND_LUA` and `SETTLE_OPERATION_LUA` against negative balances / phantom keys / aborted `step_done` poisoning, harden AI key rotation and streaming failover (`fullStream` error propagation, pre-TTFT retry, `503` fallback chain), upgrade `withMeteredNodeGate` for exact usage / loop-safe `stepAttempt` / `100%` refund, and reconcile `/api/rpc/billing/credit-balance` with signed Redis pending settlements.  
> **Pre-Phase 1 Baseline State:** `models.config.json` contains legacy static `calibrationPriors` (`qHatCore05 < qHatPeriph20`), `key-rotation.ts` uses global `gemini:key_cooldown:<idx>`, `executeStreamingGeneration` consumes `textStream` without pre-TTFT retry or `503` fallback, `SETTLE_OPERATION_LUA` writes `credit:step_done` unconditionally, and `rpc.routes.ts` reads raw `users.creditBalanceMicro`.  
> **Post-Phase 1 Output Contract (Handed Off to Phases 3, 4, 5 & 6):** `models.config.json` & `derivation.ts` expose `ModelRegistryEntry` with `creditsPer1kCacheRead: number | null`, `fallbackModelIds`, and `ModelOfflineCalibrationTable` / `offlineCalibration` (retaining `@deprecated calibrationPriors` in `models.config.json` until `Phase 4`); `constants.ts` exports `REDIS_KEYS` + `formatMicroCredits` / `microCreditsToDecimal`; `lua-scripts.ts` enforces non-negative reservations, `writeStepDone`, overrun debit, and `cjson.null` evicted-wallet safety; `client.ts` exposes `resolveLanguageModel` (`@ai-sdk/openai` + `ProviderNotConfiguredError`) and returns typed `StreamingGenerationResult` (`fullStream`, `textStream`, `text`, `usage`, `executedModelId`); `node-gate.ts` settles exact usage / `actualTotalCostMicro` with `stepAttempt` bound to `ctx.currentStepIndex`; `ai-settlement-service.ts` exports `getEffectiveUserCreditBalance(userId)` wired into `GET /api/rpc/billing/credit-balance`.

#### Phase 1 Wave Topology

```mermaid
flowchart LR
    subgraph Wave_1_1 ["Wave 1.1: Registry, Constants & Atomic Lua Scripts (2 Parallel Tasks)"]
        SA_1A["Task 1.A [PARALLEL]<br/>Update models.config.json &<br/>lib/metering/derivation.ts"]
        SA_1B["Task 1.B [PARALLEL]<br/>Update lib/metering/constants.ts &<br/>lib/metering/lua-scripts.ts"]
    end
    subgraph Wave_1_2 ["Wave 1.2: Gateway Resilience, NodeGate & Settlement Reconciliation (2 Parallel Tasks)"]
        SA_1C["Task 1.C [PARALLEL | 1.A, 1.B]<br/>Update lib/redis.ts, lib/ai/key-rotation.ts &<br/>lib/ai/client.ts"]
        SA_1D["Task 1.D [PARALLEL | 1.A, 1.B]<br/>Update lib/metering/node-gate.ts,<br/>ai-settlement-service.ts & rpc.routes.ts"]
    end
    Gate_1(["Phase 1 Commit Gate (tsc + build + ai/metering tests)"])
    SA_1A & SA_1B --> SA_1C & SA_1D --> Gate_1
```

#### Detailed Tasks in Phase 1

##### 1. Task `1.A`: Upgrade Model Registry & `ModelRegistryEntry` Schema

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 1.1]`.
- **Exclusively Targeted Files:**
  - `src/config/models.config.json` (modify)
  - `src/lib/metering/derivation.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/lib/metering/derivation.ts` (`SRS-04` §2.1, `REQ-MODEL-01`):
     - Define `OfflineTierQuantileEntry`, `LocaleCalibrationPartition`, and `ModelOfflineCalibrationTable` directly in `derivation.ts` (re-exported by `calibration-store.ts` in `Phase 4` so `Phase 1` compiles with zero inverted dependency on `Phase 4`).
     - Widen `ModelRegistryEntry` to support `creditsPer1kCacheRead: number | null`, `fallbackModelIds?: readonly string[]`, and `offlineCalibration?: ModelOfflineCalibrationTable | null` (preserving `@deprecated calibrationPriors: CalibrationPriors | null` in both `derivation.ts` and `models.config.json` until retired cleanly in `Phase 4`).
     - Keep `deriveSinglePassReservation` and `deriveStreamingGenerativeReservation` aligned with `creditsPer1kCacheRead === null` registry entries (with actual token-level non-caching cost billing executed in `node-gate.ts` `calculateCost` under Task `1.D`).
  2. In `src/config/models.config.json` (`SRS-04` §2.1, `SRS-06` §2.1 & §4.1):
     - Register canonical `SINGLE_PASS_DECISION` profiles (`google/gemini-decision-1` with `creditsPer1kInput: 0.10`, `creditsPer1kOutput: 0`, `creditsPer1kCacheRead: null`, `V: 0`; `fastino/glide` updated from `DISCRETE_THINKING` to `SINGLE_PASS_DECISION` with `creditsPer1kInput: 0.15`, `creditsPer1kOutput: 0`, `V: 0`; `typesafe/jev-1.13` with `creditsPer1kInput: 0.042`, `creditsPer1kOutput: 0`, `V: 0`).
     - Attach verified monotonic `offlineCalibration` tables (`STRICT_05.qHatPlus >= MODERATE_10.qHatPlus >= RELAXED_20.qHatPlus`, `STRICT_05.qHatMinus >= MODERATE_10.qHatMinus >= RELAXED_20.qHatMinus`, `enablePass2StrictAutoApproval: false` per `Day-1 Safe Default`), while retaining existing `calibrationPriors` entries temporarily until `Phase 4` removes `getStaticPriors` and `calibrationPriors` cleanly.
     - Add declared `fallbackModelIds` chains on `STREAMING_GENERATIVE` models (`google/gemini-4-argon -> ["google/gemini-3.1-pro", "google/gemini-3.8-flash"]`, `google/gemini-3.1-pro -> ["google/gemini-3.8-flash"]`, `google/gemini-3.8-flash -> ["google/gemini-3.1-pro"]`).

##### 2. Task `1.B`: Standardize `REDIS_KEYS`, Add Client-Safe Micro-Credit Formatters & Harden Atomic Lua Scripts

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 1.1]`.
- **Exclusively Targeted Files:**
  - `src/lib/metering/constants.ts` (modify)
  - `src/lib/metering/lua-scripts.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/lib/metering/constants.ts` (`SRS-04` §4 `REQ-REDIS-PREFIX-01`, `SRS-03` §8 `REQ-BILLING-UI-01`):
     - Keep module 100% pure and client-safe (zero `@/server/*` or `node:*` imports).
     - Add canonical `REDIS_KEYS` builders: `calibrationDriftGlobal(modelId)`, `calibrationDriftUser(modelId, userId)`, `aiCurrentKeyIndex()`, `aiKeyUsageCount(keyIndex)`, `aiKeyCooldown(modelId, keyIndex)`, `aiKeyDisabled(keyIndex)`, `aiCircuitBreaker(modelId)`, `aiModelFailures(modelId)`, and `aiCircuitProbe(modelId)` *(legacy inline `calibration:window:${modelId}` in `calibration-store.ts` is retired in `Task 4.B`)*.
     - Export strict `bigint` pure helpers `formatMicroCredits(balanceMicro: bigint, options?: { minFractionDigits?: number; maxFractionDigits?: number }): string` and `microCreditsToDecimal(balanceMicro: bigint): number` (`SRS-03` §8) with zero integer `BigInt` truncation (`49_999_999n -> "49.9999"`, `48_556_400n -> "48.5564"`, `0n -> "0.00"`).
  2. In `src/lib/metering/lua-scripts.ts` (`SRS-04` §3.6 `REQ-METER-06`):
     - Harden `RESERVE_OR_EXTEND_LUA` with non-negative balance clamping (`affordableOutput = math.max(0, bal - reqInput)`), rejecting `zeroDust == 1 && desOutput > 0 && affordableOutput <= 0` and `totalRes > bal` with `INSUFFICIENT_CREDITS` so `credit:wallet:${userId}` never drops below `0` and streaming leases never reserve `0` output tokens.
     - Harden `SETTLE_OPERATION_LUA` to accept `ARGV[5]` (`writeStepDone`, `"1"` default, `"0"` on `ABORTED` so `credit:step_done` is never poisoned), deduct `overrunDebited = math.min(math.max(0, currentBal), overrunNeeded)` when `actualCost > totalReserved`, guard `KEYS[1]` mutations with `redis.call('EXISTS', KEYS[1]) == 1` (preventing phantom wallet keys on eviction), and encode `newBalanceMicro = cjson.null` alongside `walletWarm: boolean` when `walletExists == 0`.
     - Update `SettleOperationParams` (`writeStepDone?: boolean`) and `SettleOperationResult` (`overrunDebitedMicro`, `newBalanceMicro: number | null`, `walletWarm`).

##### 3. Task `1.C`: Harden AI Gateway Key Rotation, Multi-Provider Dispatch, Circuit-Breaker Hygiene, Pre-TTFT Streaming Retry & `503` Fallback

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 1.2 | Depends on: Task 1.A, Task 1.B]`.
- **Exclusively Targeted Files:**
  - `src/lib/redis.ts` (modify)
  - `src/lib/ai/key-rotation.ts` (modify)
  - `src/lib/ai/client.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/lib/redis.ts` & `src/lib/ai/key-rotation.ts` (`SRS-04` §2.4 & §4 `REQ-MODEL-05`, `REQ-REDIS-PREFIX-01`):
     - Import all `ai:*` key builders from `REDIS_KEYS` (`src/lib/metering/constants.ts`), eliminating legacy `gemini:*` prefixes.
     - Scope `429` cooldowns per `(scopeModelId, keyIndex)` via `REDIS_KEYS.aiKeyCooldown(scopeModelId, keyIndex)` (normalizing `const scopeModelId = modelId?.trim() || "default"` so `undefined` is never serialized), while keeping `401` revocation key-global under `REDIS_KEYS.aiKeyDisabled(keyIndex)`.
     - Preserve positional signatures on `getKeyState`, `markKeyCooldown(keyIndex, ttlSeconds, reason, modelId?)`, `getApiKeyForRequest(modelId?)`, and `forceKeyRotationAndGetKey(lastError?, modelId?, failedKeyIndex?)`, and clean-cut dead `getRotatedApiKey` / `forceKeyRotation` wrappers (`key-rotation.ts:915-923`).
  2. In `src/lib/ai/client.ts` (`SRS-04` §2.2 & §2.4 `REQ-MODEL-02`, `REQ-MODEL-05`):
     - Implement `resolveLanguageModel(qualifiedModelId, existingKeyInfo?)` supporting `"google"` (`@ai-sdk/google`), `"openai"` (`@ai-sdk/openai` + fail-closed `ProviderNotConfiguredError("openai")` when `OPENAI_API_KEY` is missing), and explicit configuration throw on `SINGLE_PASS_DECISION` providers (`"microsoft" | "typesafe" | "fastino"`).
     - Pass `currentKeyInfo?.index` as `failedKeyIndex` to `forceKeyRotationAndGetKey` on every rotation.
     - Exclude non-model-health errors (`AllKeysExhaustedError`, `ProviderNotConfiguredError`, `RedisUnavailableError`, `CircuitBreakerOpenError`, `AbortError`/`cancelled`, `invalid_request` `400`/`404`, and exhausted `429`/`401` retry loops) from `recordModelFailure(qualifiedModelId)`.
     - Release any acquired half-open `ai:circuit_probe:${modelId}` lock via an `abortSignal` listener on mid-stream disconnect (cleaned up on normal finish/error).
     - Return concrete `StreamingGenerationResult` (`fullStream`, `textStream`, `text`, `usage`, `executedModelId`) from `executeStreamingGeneration`: probe `fullStream` in a pre-TTFT bounded retry/key-rotation loop, buffer and seamlessly replay the initial non-error part across `fullStream`/`textStream`/`text`, and explicitly `throw part.error` on `part.type === "error"`.
     - Implement active `503` / `CircuitBreakerOpenError` fallback chain walking `entry.fallbackModelIds ?? []` guarded by `visitedModels = new Set<string>([initialQualifiedModelId])` and returning the executed fallback model ID for exact downstream billing.

##### 4. Task `1.D`: Upgrade `withMeteredNodeGate` Exact Accounting & Reconcile Credit Balance Endpoint

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 1.2 | Depends on: Task 1.A, Task 1.B]`.
- **Exclusively Targeted Files:**
  - `src/lib/metering/node-gate.ts` (modify)
  - `src/server/services/ai-settlement-service.ts` (modify)
  - `src/server/routes/rpc.routes.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/lib/metering/node-gate.ts` (`SRS-04` §2.1 & §3.2–3.4 `REQ-METER-02 .. 04`):
     - Expand default `extractPessimisticInputTokens(state)` to incorporate serialized `state.search_report` (`evidenceItems`, `inspectedPaths`) and active `state.master_ledger` entries alongside prompt/messages.
     - Bind `const stepAttempt = options?.stepAttempt ?? ctx.currentStepIndex ?? 1;` so `G-04`/`G-05` and multi-wave re-entries compute distinct `stepKey` hashes while crash replays remain idempotent.
     - Resolve `billingModelId = usage?.executedModelId ?? effectiveModelId`, bill `usage.outputTokens` once (inclusive of `reasoningTokens` per `ADR-004` / Vercel AI SDK v7), bill `cachedInputTokens` at `creditsPer1kCacheRead` only when `creditsPer1kCacheRead !== null` (otherwise billing full `inputTokens` at `creditsPer1kInput`), settle `result.actualTotalCostMicro` directly for multi-model nodes, settle `0` micro-credits when `{ inputTokens: 0, outputTokens: 0 }`, and persist exact `settlementPayload.modelId`, `inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`, and signed negative `deltaMicro = -BigInt(actualTotalCostMicro)`.
     - On thrown operational error in `catch`, invoke `executeSettleOperation` with `actualTotalCostMicro: 0`, `status: "ABORTED"`, and `writeStepDone: false` (`100%` refund, no `step_done` poisoning) before rethrowing.
  2. In `src/server/services/ai-settlement-service.ts` & `src/server/routes/rpc.routes.ts` (`SRS-04` §3.7 `REQ-METER-07`):
     - Export `getEffectiveUserCreditBalance(userId: string): Promise<bigint>` reading PostgreSQL `users.creditBalanceMicro` and summing unflushed signed negative `deltaMicro` entries from `REDIS_KEYS.pendingSettlements(userId)` (normalizing legacy unsigned `actualTotalCostMicro`/`actualCostMicro` entries as `-BigInt(...)`), returning `max(0n, pgBalance + sum(deltaMicro))` and degrading safely to `pgBalance` when Redis is unconfigured in unit tests.
     - Update `GET /api/rpc/billing/credit-balance` in `src/server/routes/rpc.routes.ts` to call `getEffectiveUserCreditBalance(user.id)`.

#### Phase 1 Verification Scope & Commit Gate

- **Verification Constraints:** Verify `ModelRegistryEntry` nullable cache rates and monotonic `offlineCalibration`, `resolveLanguageModel` multi-provider dispatch & `ProviderNotConfiguredError` exclusion, per-model `429` cooldown isolation, zero false circuit-breaker trips, pre-TTFT streaming retry and `fullStream` error throw, `503` acyclic fallback billing, non-negative `RESERVE_OR_EXTEND_LUA`, `writeStepDone: false` / overrun debit / phantom-key prevention in `SETTLE_OPERATION_LUA`, loop-safe `stepAttempt`, signed `deltaMicro` balance reconciliation, and `formatMicroCredits` decimal accuracy.
- **Affected Existing Test Files to Update:** `src/test/ai/{ai-client,ai-key-rotation,ai-quota-idempotency,ai-sdk-v7-gateway}.test.ts` (`REDIS_KEYS.ai*` prefixes, `fullStream` mocks, and `fastino/glide` `SINGLE_PASS_DECISION` / rate expectations), `src/test/metering/derivation-and-lua.unit.test.ts` (`fastino/glide` & `typesafe/jev-1.13` rates/modes), and `src/test/server/rpc-routes.test.ts` (`getEffectiveUserCreditBalance` mock).

```bash
npx tsc --noEmit
npm run build
npx vitest run src/test/ai/ src/test/metering/ src/test/server/rpc-routes.test.ts
```

---

### [Phase 2: AST `ownBodyHash`, Workspace Ledger `OCC`, `Elixent HTMS` Core, `ScopedSemanticNogood`, 6-Component Change Weight & Zod Schemas]

> **Phase Identifier:** `Phase 2 — AST ownBodyHash, Workspace Ledger OCC, Elixent HTMS Core, ScopedSemanticNogood, 6-Component Change Weight & Zod Schemas`  
> **Target Semver:** `v0.31.0`  
> **Prerequisites:** None (`Elixent v0.29.0` baseline; parallel-safe with `Phase 1`).  
> **Single Responsibility Principle (`SRP`):** Implement direct body-only AST hashing (`HeadingNode.ownBodyHash`), expand `IWorkspaceProvider` and `CloudPostgresWorkspaceProvider` for `v2.1.0` compact decision ledgers with database-level SQL `OCC` and zero-knowledge write guards, add vault plaintext redaction, upgrade Zod schemas (`max(12)`, guarded HITL pruning metadata, `overrideReason`, `RelationalLinkPairInputSchema`), extend `atms/dag.ts` in place for `Elixent HTMS` (`IN | STALE | OUT | SUPERSEDED`, `PositiveJustification`, `OVERRIDES` exclusion, 5-consumer `IN`-only helpers, `ScopedSemanticNogood`), and implement the 6-component Change Weight (`36/22/20/10/7/5`), `Post-Order DFS` Gated Hard-Edge AGM `EE2`, `buildProvisionalLedgerProjection`, `ScopedSemanticNogood` subsumption/veto engine, hybrid $O(N)$ candidate retrieval, and `IN`-only graph tools.  
> **Pre-Phase 2 Baseline State:** `heading-slicer.ts` emits only full-subtree `contentHash`, `cloud-provider.ts` writes pretty-printed `v2.0.0` ledgers with a duplicate `decisions` mirror and read-only version checks, `dag.ts` lacks `lifecycleStatus`/`PositiveJustification`/`nogoods`, and `invalidation.ts` implements the legacy 4-source weight model and destructive cascade deletion.  
> **Post-Phase 2 Output Contract (Handed Off to Phases 3, 4, 5 & 6):** Pure isomorphic `dag.ts` and `invalidation.ts` expose the full `v2.1.0` HTMS, Nogood, and 6-component weight engines with zero `@/server/*` imports; `heading-slicer.ts` and `cloud-provider.ts` propagate `ownBodyHash` and enforce atomic SQL `OCC`; `decision-schemas.ts` exposes all updated Zod contracts; `ephemeral-memory-map.ts` exports `redactVaultPlaintextsForState`.

#### Phase 2 Wave Topology

```mermaid
flowchart LR
    subgraph Wave_2_1 ["Wave 2.1: AST Hashing, Provider Contracts, Vault Redaction & Zod Schemas (3 Parallel Tasks)"]
        SA_2A1["Task 2.A1 [PARALLEL]<br/>Update ast/heading-slicer.ts &<br/>workspace/provider.ts"]
        SA_2A2["Task 2.A2 [PARALLEL]<br/>Update lib/vault/ephemeral-memory-map.ts"]
        SA_2B["Task 2.B [PARALLEL]<br/>Update agent/schemas/decision-schemas.ts"]
    end
    subgraph Wave_2_2 ["Wave 2.2: Canonical v2.1.0 HTMS & Nogood DAG (Sequential)"]
        SA_2C["Task 2.C [SEQUENTIAL | 2.A1, 2.A2, 2.B]<br/>Update agent/atms/dag.ts (Isomorphic SSOT)"]
    end
    subgraph Wave_2_3 ["Wave 2.3: SQL OCC Provider, Weight/Nogood Engine & Retrieval (3 Parallel Tasks)"]
        SA_2D["Task 2.D [PARALLEL | 2.C]<br/>Update workspace/cloud-provider.ts,<br/>orchestrator-node.ts:230-231 & ledger literals"]
        SA_2E1["Task 2.E1 [PARALLEL | 2.C]<br/>Update atms/invalidation.ts"]
        SA_2E2["Task 2.E2 [PARALLEL | 2.C]<br/>Update candidate-retriever.ts,<br/>relational-linker.ts & decision-graph-tools.ts"]
    end
    Gate_2(["Phase 2 Commit Gate (tsc + build + workspace/agent tests)"])
    SA_2A1 & SA_2A2 & SA_2B --> SA_2C --> SA_2D & SA_2E1 & SA_2E2 --> Gate_2
```

#### Detailed Tasks in Phase 2

##### 1. Task `2.A1`: Implement `HeadingNode.ownBodyHash` & Expand `IWorkspaceProvider` Contracts

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 2.1]`.
- **Exclusively Targeted Files:**
  - `src/core/ast/heading-slicer.ts` (modify)
  - `src/core/workspace/provider.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/core/ast/heading-slicer.ts` (`SRS-05` §4.1 `REQ-DRIFT-01`):
     - Add `readonly ownBodyHash: string` (`32`-char / `128-bit` lowercase hex SHA-256 prefix over the heading's normalized direct-body lines stopping before the first subsequent heading of **any** level, respecting fenced code blocks) on `HeadingNode`, while preserving full-subtree `64`-hex `contentHash` unchanged for `Diff3`.
  2. In `src/core/workspace/provider.ts` (`SRS-02` §3.1 `REQ-WS-03`, `REQ-WS-05`):
     - Extend `SectionReadResult` with `readonly ownBodyHash: string` and clarify `sectionHash` is sourced from `HeadingNode.contentHash`.
     - Add `DecisionLedgerReadResult` (`{ document: DecisionLedgerDocument; version: number; etag: string }`), re-export canonical `DecisionLedgerDocument` (`v2.1.0`) from `@/core/agent/atms/dag` (single SSOT, zero duplicate `unknown[]` interface), and update `IWorkspaceProvider.readDecisionLedger(): Promise<DecisionLedgerReadResult>` and `writeDecisionLedger(document, options?: { expectedVersion?: number; expectedEtag?: string })`.

##### 2. Task `2.A2`: Add `redactVaultPlaintextsForState` & Prompt-Only Vault Truncation Scope

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 2.1]`.
- **Exclusively Targeted Files:**
  - `src/lib/vault/ephemeral-memory-map.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/lib/vault/ephemeral-memory-map.ts` (`SRS-02` §4.3 `REQ-ZK-05`, `SRS-05` §3.3 `REQ-NOGOOD-03`):
     - Export `redactVaultPlaintextsForState(input: string): string` scrubbing any active decrypted vault plaintext (`>= 4` chars from `getActiveEphemeralVaultPlaintexts()`, raw/trimmed/JSON-escaped, sorted by descending length) with opaque `"[REDACTED_VAULT_CONTEXT]"` markers so persisted state (`selectionRationale`, `conflictPrinciple`, `rationale`, `activeNogoodPrinciples`, `JevApiError.responseBody`) always passes `assertNoVaultPlaintextLeak`.
     - Support optional `{ maxChars?: number }` on `resolveVaultRefJustInTime` so LLM prompt callers truncate to `<= 2,400` chars while `mergeSectionThreeWay` dereferences full un-truncated Diff3 content.

##### 3. Task `2.B`: Upgrade `decision-schemas.ts` to Updated Contracts

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 2.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/schemas/decision-schemas.ts` (modify)
- **Exact Implementation Actions:**
  1. Preserve `createCanonicalDecisionBatchSchema.max(12)` and strict pre-adjudication `NeutralOptionSchema` (`SRS-01` §4.4, `SRS-06` §2.4).
  2. Widen `QuestionQueueSchema` from `.max(5)` to `.max(12)` (`SRS-06` §3.6 `REQ-CONF-06`).
  3. Add `OverrideReasonEnum = z.enum(["MODEL_ASSESSMENT_ERROR", "REQUIREMENT_PIVOT"])`, extend `ClarificationQuestionItemSchema` with optional `primaryOptionKeys`, `collapsedOptionKeys`, `candidateBadgeOptionKeys`, `conflictingAssumptionIds`, and `isOverridePrompt`, and extend `ClarificationResponseSchema` answers with `overrideReason: OverrideReasonEnum.optional().default("REQUIREMENT_PIVOT")` (`SRS-06` §3.6 `REQ-CONF-07`).
  4. Extend `RelationalLinkPairInputSchema` with `candidateSelectionRationale`, `candidateEvaluatedAlternatives`, and `candidateAffectedSections` (`SRS-01` §5.4 `REQ-WEIGHT-04`), extend `RelationalAdjudicationItemSchema` with `edgeStrength` and `is_explicit_user_override_request`, add `ScopedSemanticNogoodSchema` (`2 <= r <= 3`, distinct `decisionId`s, `confidence >= 0.90` for `VERIFIED_RELATIONAL_CONFLICT`, `SRS-05` §3.1), and add typed evidence fields (`ownBodyHash`, `evidenceKind: "section_body" | "lexical_match" | "heading_stub"`) (`SRS-05` §4.2 `REQ-DRIFT-02`).

##### 4. Task `2.C`: Extend `atms/dag.ts` In Place for `Elixent HTMS` `v2.1.0` & `ScopedSemanticNogood`

- **Execution Mode & Dependencies:** `[SEQUENTIAL — Wave 2.2 | Depends on: Task 2.A1, Task 2.A2, Task 2.B]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/atms/dag.ts` (modify)
- **Exact Implementation Actions:**
  1. Keep `src/core/agent/atms/dag.ts` 100% pure isomorphic TypeScript (zero `@/server/*`, `node:*`, or `drizzle-orm` imports).
  2. Extend `DecisionGraphNode`, `DirectedDecisionEdge`, `ChangeWeightBreakdown`, and `DecisionLedgerDocument` in place (`SRS-01` §4.1, `SRS-05` §2.1 & §3.1 `REQ-LEDGER-01`, `REQ-HTMS-01`, `REQ-NOGOOD-01`):
     - Add `DecisionLifecycleStatus = "IN" | "STALE" | "OUT" | "SUPERSEDED"`, `DecisionEdgeRelation = "DEPENDS_ON" | "REFINES" | "OVERRIDES"`, `DecisionEdgeStrength = "HARD_PREREQUISITE" | "SOFT_ALIGNMENT"`, `DecisionEdgeSource`, provider-agnostic `DecisionProvenance` union, `PositiveJustification` (`inList` only — zero `outList`), sparse `alternativeJustifications`, `AnchoredSectionTarget` (`ownBodyHash`), `supersededByDecisionId`, `driftResolvedAt`, `evaluatedByModelId`, `impactTier`, `isLoadBearing`, `ChangeWeightBreakdown` (`baseTotal` & `effectiveTotal` + 6 components), and `ScopedSemanticNogood` (`2 <= r <= 3`, distinct `decisionId`s, 3-state resolution lifecycle). *(Note: `vetoedByNogoodId` lives on conformal triage output / `ScoredDecisionCandidate`, not on `DecisionGraphNode`; keep `DecisionLedgerDocument.nogoods?: ScopedSemanticNogood[]` optional and `schemaVersion: "2.0.0" | "2.1.0"` in TypeScript types—defaulting omitted `nogoods` to `[]` in `normalizeLedgerGraphIntegrity`/`normalizeProviderLedgerToV2`—and retain the thin `toProviderLedgerDocument` helper until Clean-Cut Gate `4/5` so pre-Phase 5 callers compile cleanly at Gate 2.)*
  3. Implement `normalizeProviderLedgerToV2` (`v2.0.0 -> v2.1.0` hydration, legacy `DecisionProvenance` migration, stripping `decisions` mirror on write) and `compactSupersededNodes` (`SUPERSEDED` compaction retaining minimal audit stub while bounding payload `<= 3.75 MB` pre-Base64 / `1,200–1,500` active nodes sharding threshold metadata).
  4. Implement `isActiveStructuralEdge(edge)` (explicitly excluding `OVERRIDES` and `CYCLE_GUARD_DOWNGRADE`), update `assertAcyclicDecisionGraph` to validate structural edges only (`REQ-HTMS-03`), expose `IN`-only default query helpers (`includeInactive = false`) for all 5 consumers (`REQ-HTMS-02`), expose `getSectionGoverningDecisions(ledger, options)` for $O(N)$ post-`Node 2` drift checks (`REQ-DRIFT-04`), and retire legacy `loadProjectDecisionLedger` / `syncMasterLedgerToProjectStore` stubs (`REQ-LEDGER-01`).

##### 5. Task `2.D`: Upgrade `CloudPostgresWorkspaceProvider` & Align Phase 2 Callers

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 2.3 | Depends on: Task 2.C]`.
- **Exclusively Targeted Files:**
  - `src/core/workspace/cloud-provider.ts` (modify)
  - `src/core/agent/nodes/orchestrator-node.ts` (modify `:230-231` `{ document }` unwrap only)
  - `src/core/agent/nodes/resolution-and-ledger-nodes.ts` (modify — `DecisionGraphNode` literal `lifecycleStatus: "IN"` alignment for Gate 2 `tsc`)
- **Exact Implementation Actions:**
  1. Propagate `section.heading.contentHash` into `SectionReadResult.sectionHash` and `section.heading.ownBodyHash` into `SectionReadResult.ownBodyHash` inside `readSectionByHeading` (`SRS-02` §3.1 `REQ-WS-03`).
  2. Update `readDecisionLedger()` to enforce `userVaultProfiles.allowAIOnEncryptedFiles === true` (`VaultAIAccessDeniedError`) when `record.isEncrypted === true` and return `{ document, version, etag }` (`{ version: 0, etag: "" }` when absent) normalized via `normalizeProviderLedgerToV2` (`SRS-02` §3.3 `REQ-WS-05`).
  3. Update `writeDecisionLedger(document, options)` to fail closed if `existing?.isEncrypted || workspaceEncrypted` (throwing `VaultAIAccessDeniedError`, never writing plaintext JSON into `schema.files.content`), strip any legacy `decisions` key, set `schemaVersion: "2.1.0"`, serialize compactly via `JSON.stringify(normalizedDoc)` (no pretty-print indentation), and enforce database-level atomic SQL `OCC` (`WHERE ... AND eq(schema.files.version, expectedVersion)` + `.returning({ id: schema.files.id })`, throwing `DecisionLedgerConflictError` on zero updated rows).
  4. Update `orchestrator-node.ts:230-231` (`const { document: rawLedger } = await ...readDecisionLedger()`) and `resolution-and-ledger-nodes.ts` `DecisionGraphNode` literals (`lifecycleStatus: "IN"`) if needed for strict `tsc`.

##### 6. Task `2.E1`: Implement 6-Component Change Weight, `Post-Order DFS EE2`, `Mark-Stale`, Provisional Projection & `ScopedSemanticNogood` Engine

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 2.3 | Depends on: Task 2.C]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/atms/invalidation.ts` (modify)
- **Exact Implementation Actions (`SRS-01` §5, `SRS-05` §2.4–2.5 & §3.2–3.4 `REQ-WEIGHT-01..03`, `REQ-HTMS-04..05`, `REQ-NOGOOD-02,05`):**
  1. Implement `WEIGHT_HYPERPARAMS` (`36 / 22 / 20 / 10 / 7 / 5`), locally monotonic 6-component weight calculation (`baseTotal` $W_{\text{base}}$), `Post-Order DFS` Gated Hard-Edge AGM `EE2` depth inheritance (`effectiveTotal` $W_{\text{eff}}$), permanent `impactTier` ($R_{\text{struct}} \ge 1.5$), and semantic drift weight attenuation.
  2. Replace destructive cascade deletion in `resolveATMSCascadeBFS` with pure, non-mutating `Mark-Stale` (`IN -> STALE`) on parent $P$ and direct structural dependents $C$, returning `ATMSCascadeResult.linkedAssumptionDependsOn`.
  3. Implement pure side-effect-free `buildProvisionalLedgerProjection(masterLedger, scoredDecisions, ledgerEdges = [], cutoffSurvivingIds = new Set())` explicitly restoring `cutoffSurvivingIds` from `STALE -> IN` in RAM, exposing settled `P_new` as `IN` with updated `changeWeight.baseTotal` ($W_{\text{base}}$), and performing zero DB writes (hosted in `invalidation.ts` to prevent circular imports with `dag.ts`).
  4. Implement `ScopedSemanticNogood` admission (`confidence >= 0.90` automated floor, `2 <= r <= 3` distinct decisions), minimal-set subsumption pruning, deterministic `maxActiveNogoods = 500` capacity enforcement, and `findViolatedActiveNogood(decisionId, candidateOptionKey, activeNogoods, provisionalLedger)` hard-veto lookup.
  5. Implement three-zone relational confidence routing (`< 0.45` `INDEPENDENT`; `0.45..0.70` Ambiguity Zone guarding `W_eff >= 40 || CORE_ARCHITECTURAL || USER_EXPLICIT_HITL` and bypassing peripheral `W_eff < 40` as `INDEPENDENT`; `>= 0.70` full `Anti-Domino` gate evaluation) and `is_explicit_user_override_request` dual safety check.

##### 7. Task `2.E2`: Implement Hybrid $O(N)$ Candidate Retrieval, Relational Linker Expansion & `IN`-Only Graph Tools

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 2.3 | Depends on: Task 2.C]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/atms/candidate-retriever.ts` (modify)
  - `src/core/agent/atms/relational-linker.ts` (modify)
  - `src/core/agent/tools/decision-graph-tools.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/core/agent/atms/candidate-retriever.ts` (`SRS-01` §5.4 `REQ-WEIGHT-04`, `SRS-05` §2.2 `REQ-HTMS-02`):
     - Implement single-pass $O(N)$ hybrid lexical + structural section-anchor (`LCA depth`) + concept-tag (`IDF Jaccard`) candidate retrieval (`K <= 6`), defaulting strictly to `lifecycleStatus === "IN"`.
  2. In `src/core/agent/atms/relational-linker.ts` (`SRS-01` §5.3–5.4 `REQ-WEIGHT-03..04`):
     - Populate expanded `RelationalLinkPairInput` fields (`candidateSelectionRationale`, `candidateEvaluatedAlternatives`, `candidateAffectedSections`), apply 3-zone routing thresholds (`0.45 / 0.70`), and propagate optional `is_explicit_user_override_request` (completing `SystemOneProvider` predicate wiring in `Phase 4` / `Phase 5`).
  3. In `src/core/agent/tools/decision-graph-tools.ts` (`SRS-01` §4.3 `REQ-LEDGER-03`, `SRS-05` §2.2 `REQ-HTMS-02`):
     - Enforce default `includeInactive?: boolean = false` (`IN`-only filtering) across all 4 deterministic graph tools and exclude `OVERRIDES` and `CYCLE_GUARD_DOWNGRADE` edges via `isActiveStructuralEdge` unless explicitly inspected.

#### Phase 2 Verification Scope & Commit Gate

- **Verification Constraints:** Verify `HeadingNode.ownBodyHash` invariance under nested `H3`/`H4` edits while `contentHash` changes, SQL `OCC` `DecisionLedgerConflictError` on concurrent version mismatch and compact `v2.1.0` serialization (no `decisions` mirror), `IN`-only isolation across all consumers, `OVERRIDES` exclusion from cycle detection, 6-component weight formula (`36/22/20/10/7/5`) & `Post-Order DFS EE2` (`W_base` vs `W_eff`), non-destructive `Mark-Stale`, `buildProvisionalLedgerProjection`, `ScopedSemanticNogood` subsumption / `500`-cap / hard veto, and zero `@/server/*` imports in `dag.ts` / `invalidation.ts`.
- **Affected Existing Test Files to Update:** `src/test/workspace/multi-workspace-isolation.test.ts`, `src/test/workspace/multi-workspace-isolation.live.test.ts`, and `src/test/agent/{atms-dag-and-cascade,canonical-nodes-discovery-and-response,canonical-nodes-hitl-ledger-mutator,decision-ledger-v2-and-weight-gate,langgraph-orchestration,native-graph-engine-gaps,stage-nodes-wave9-2,taxonomy-and-schemas}.test.ts` (`DecisionLedgerReadResult` + `ownBodyHash` stubs, retired `loadProjectDecisionLedger` assertions, `QuestionQueueSchema.max(12)`, `Mark-Stale`, and 6-component weight assertions).

```bash
npx tsc --noEmit
npm run build
npx vitest run src/test/workspace/ src/test/agent/
```

---

### [Phase 3: Native Graph Runtime, `v: 2` Gzip Checkpoints, Reducers & State Channels]

> **Phase Identifier:** `Phase 3 — Native Graph Runtime, v: 2 Gzip Checkpoints, Reducers & State Channels`  
> **Target Semver:** `v0.32.0`  
> **Prerequisites:** `Phase 1` AND `Phase 2`.  
> **Single Responsibility Principle (`SRP`):** Upgrade the zero-LangGraph `Elixent Native Graph Engine` : pre-encryption `gzip` checkpoint envelopes (`v: 2`) with backward-compatible `v: 1` reads and fail-closed vault plaintext leak assertion, cycle-boundary reducers and `reduceSearchReport` deterministic precedence, all 11 new `AgentGraphState` channels (`pendingHashRefreshes`, `pending_nogood_mutations`, `nogoods`, `deferredStaleDecisionIds`, `cutoff_surviving_ids`, `prose_ref_sync_targets`, `stale_regeneration_queue`, `regenerated_decision_ids`, `revalidation_wave_depth`, `searchLoopOrigin`, `bypassRelationalLinkingForStaleChild`) + `resetSearchLoopCount`, and `ElixentNativeGraphRunner` with `maxSuperSteps = 35` / `AgentExecutionEvent` OCC tokens (`expectedVersion`, `expectedEtag`) / typed `NodeTokenUsage`.  
> **Pre-Phase 3 Baseline State (Inherited from Phases 1 & 2):** `node-gate.ts` expects typed `usage`/`actualTotalCostMicro` and `ctx.currentStepIndex`; `dag.ts`, `invalidation.ts`, `ephemeral-memory-map.ts`, and `decision-schemas.ts` expose all HTMS, Nogood, Drift, and `QuestionQueue` types.  
> **Post-Phase 3 Output Contract (Handed Off to Phases 4 & 5):** `checkpoint-serializer.ts`, `reducers.ts`, `state.ts`, and `engine/runner.ts` fully implement `SRS-01 §2` and `SRS-05 §3.3, 4.3` with zero type or runtime regressions.

#### Phase 3 Wave Topology

```mermaid
flowchart LR
    subgraph Wave_3_1 ["Wave 3.1: Checkpoint Compression & Pure Reducers (2 Parallel Tasks)"]
        SA_3A["Task 3.A [PARALLEL]<br/>Update agent/checkpoint-serializer.ts<br/>(v:2 gzip + v:1 compat + vault guard)"]
        SA_3B["Task 3.B [PARALLEL]<br/>Update agent/reducers.ts<br/>(reduceSearchReport, reduceScoredDecisions, cycle reducers)"]
    end
    subgraph Wave_3_2 ["Wave 3.2: State Channels & Native Graph Runner (Sequential)"]
        SA_3C["Task 3.C [SEQUENTIAL | 3.A, 3.B]<br/>Update agent/state.ts & agent/engine/runner.ts"]
    end
    Gate_3(["Phase 3 Commit Gate (tsc + build + agent runtime tests)"])
    SA_3A & SA_3B --> SA_3C --> Gate_3
```

#### Detailed Tasks in Phase 3

##### 1. Task `3.A`: Upgrade `checkpoint-serializer.ts` to `v: 2` `gzip` Before `AES-256-GCM`

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 3.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/checkpoint-serializer.ts` (modify)
- **Exact Implementation Actions:**
  1. Implement `EncryptedCheckpointEnvelopeV1` and `EncryptedCheckpointEnvelopeV2` (`v: 2`, `encoding: "gzip"`) (`SRS-01` §2.2 `REQ-ORCH-02`).
  2. In `encryptAgentGraphState`: serialize to UTF-8 JSON, run fail-closed `assertNoVaultPlaintextLeak(serializedStr)` (`>= 4` chars against `getActiveEphemeralVaultPlaintexts()`, ignoring `vault_ref://`), compress via `zlib.gzipSync` **strictly prior to `AES-256-GCM`**, and encrypt with HKDF-SHA-256 key (`info = "elixent:v1:checkpoint-encryption"`), 12-byte IV, 16-byte GCM tag, and AAD (`elixent:v1:checkpoint:${innerType}`).
  3. In `isEncryptedCheckpointEnvelope` and `decryptAgentGraphState`: accept both `v: 1` (raw JSON) and `v: 2` (`zlib.gunzipSync` post-decryption) seamlessly.

##### 2. Task `3.B`: Implement Precedence, Scoring & Cycle-Boundary Reducers in `reducers.ts`

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 3.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/reducers.ts` (modify)
- **Exact Implementation Actions (`SRS-01` §2.4 `REQ-ORCH-04..06`, `SRS-05` §3.3 & §4.3 `REQ-DRIFT-03`, `SRS-06` §3.6):**
  1. Alias `export type ClarifyingQuestionBatch = QuestionQueue;` (from `decision-schemas.ts`) so `primaryOptionKeys`, `collapsedOptionKeys`, `candidateBadgeOptionKeys`, `conflictingAssumptionIds`, and `isOverridePrompt` type-check identically across server and client.
  2. Export **`MAX_REVALIDATION_WAVES = 4`** (`SRS-01` §2.4 L306) and keep `SearchReportEvidence.evidenceKind?: SearchEvidenceKind` optional (defaulting via `?? "heading_stub"` in `getEvidenceRank`) so pre-`Phase 5` `search-nodes.ts` and existing test fixtures compile cleanly.
  3. Implement deterministic `reduceSearchReport` deduplicating `evidenceItems` by `${fileId}:${headingSlug}` using strict rank precedence `section_body (3) > lexical_match (2) > heading_stub (1)` (never overwriting a body-backed excerpt with a stub).
  4. Implement `reduceScoredDecisions` and cycle-boundary reducers for `pending_nogood_mutations`, `pendingHashRefreshes`, `nogoods`, `deferredStaleDecisionIds`, `cutoff_surviving_ids`, `prose_ref_sync_targets`, `stale_regeneration_queue`, `regenerated_decision_ids`, `revalidation_wave_depth`, `searchLoopOrigin`, and `bypassRelationalLinkingForStaleChild`.

##### 3. Task `3.C`: Extend `AgentGraphState` Channels & Upgrade `ElixentNativeGraphRunner`

- **Execution Mode & Dependencies:** `[SEQUENTIAL — Wave 3.2 | Depends on: Task 3.A, Task 3.B]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/state.ts` (modify)
  - `src/core/agent/engine/runner.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/core/agent/state.ts` (`SRS-01` §2.4 `REQ-ORCH-04..06`, `SRS-05` §2.6, §3.3, §4.5):
     - Add all 11 canonical `SRS-01 §2.4` channels to `AgentGraphState`, `INITIAL_AGENT_GRAPH_STATE`, and `applyStateDelta`: `pendingHashRefreshes`, `pending_nogood_mutations`, `nogoods`, `deferredStaleDecisionIds`, `cutoff_surviving_ids`, `prose_ref_sync_targets: SectionInvalidationTarget[]`, `stale_regeneration_queue: string[]`, `regenerated_decision_ids: string[]`, `revalidation_wave_depth: number`, `searchLoopOrigin: SearchLoopOrigin`, and `bypassRelationalLinkingForStaleChild: boolean`, plus `resetSearchLoopCount?: boolean` on `AgentGraphStateDelta`.
     - Extend `AssumptionItem` with `candidateDecisionIds`, `neutralOptions`, `constrainedByPrior`, `revalidationOrigin`, and `reopenedFromDecisionId`, and extend `ScoredDecisionCandidate` typing with optional (`?:`) `ScoredDecisionCandidateV2Extensions` fields (keeping partial existing candidate literals compiling cleanly through Phases 3–4).
     - Re-export `ClarifyingQuestionBatch` (`QuestionQueue`) and `MAX_REVALIDATION_WAVES`.
  2. In `src/core/agent/engine/runner.ts` (`SRS-01` §2.3 `REQ-ORCH-03`, `SRS-02` §4.3, `SRS-04` §3.3 `REQ-METER-03`):
     - Export `NodeTokenUsage` and updated `NodeExecutionResult` carrying optional `usage?: NodeTokenUsage` and `actualTotalCostMicro?: bigint | number` on both `COMPLETED` and `INTERRUPTED` outcomes.
     - Add optional `expectedVersion?: number` and `expectedEtag?: string` to the `vault_file_commit_required` branch of `AgentExecutionEvent` (`SRS-02` §4.3(3)).
     - Raise `DEFAULT_MAX_SUPER_STEPS` to **`35`** (`maxSuperSteps = 35`) and re-export `MAX_REVALIDATION_WAVES = 4` from `reducers.ts`.
     - Preserve `currentStepIndex: stepIndex` injection into `nodeCtx` on every step for `withMeteredNodeGate` loop-safe `stepAttempt` keying.

#### Phase 3 Verification Scope & Commit Gate

- **Verification Constraints:** Verify `v: 2` gzip round-trip encryption/decryption and compression gain, `v: 1` backward read compatibility, `CheckpointVaultLeakError` on active vault plaintexts (`>= 4` chars) while allowing `vault_ref://`, `reduceSearchReport` precedence (`section_body > lexical_match > heading_stub`), `ClarifyingQuestionBatch` schema parity, all 11 new state channels, and `maxSuperSteps = 35` / `MAX_REVALIDATION_WAVES = 4` enforcement.
- **Affected Existing Test Files to Update:** `src/test/agent/native-state-and-payload.test.ts` (`createInitialAgentGraphState()` channel list), `src/test/agent/reducers-and-state.test.ts` (`CANONICAL_CHANNELS` / `channelKeys` length `18 -> 29`), and `src/test/agent/native-graph-runner.test.ts` (`maxSuperSteps` `25 -> 35`).

```bash
npx tsc --noEmit
npm run build
npx vitest run src/test/agent/
```

---

### [Phase 4: Unified `SystemOneProvider`, Dual-Space Conformal Triage & Offline Calibration / Drift Monitor]

> **Phase Identifier:** `Phase 4 — Unified SystemOneProvider, Dual-Space Conformal Triage & Offline Calibration / Drift Monitor`  
> **Target Semver:** `v0.33.0`  
> **Prerequisites:** `Phase 1`, `Phase 2`, AND `Phase 3` *(Converges with `Phase 5` under a single Clean-Cut Commit Gate `4/5` — zero temporary compatibility facades)*.  
> **Single Responsibility Principle (`SRP`):** Implement the entire `SRS-06` probabilistic decision layer and retire legacy `calibrationPriors` / `v1` `lib/jev/*` signatures cleanly: unified `SystemOneProvider` with Arabic/RTL runtime locale routing, deterministic batch chunking (`<= 80` / `<= 25` Qs) with `Promise.allSettled` partial failure isolation, `$0`-output `Lazy Consumption` packers, and fail-closed production guards; `CalibrationStore` retiring online `HITL`-only quantile learning and static `calibrationPriors` in favor of monotonic offline paired calibration tables, purified dual-layer `userId`-bound drift monitoring (`Global N=100` `userId <= 5%` Sybil cap + `GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20`; `Local N=50` `n_user >= 20`), `Anti-Ratchet` decay, and Silent Auxiliary Telemetry; and Dual-Space Conformal Triage (`triageIndependentNoul`, `triageComparativeChoice`, Simplex $Z$ fail-closed guard, `Day-1 Safe Default`, `ScopedSemanticNogood` hard veto, `Cross-Primitive Agreement`, and non-destructive HITL pruning metadata).  
> **Pre-Phase 4 Baseline State (Inherited from Phases 1, 2 & 3):** `derivation.ts` defines `ModelOfflineCalibrationTable` and `models.config.json` contains `offlineCalibration` tables alongside temporary `calibrationPriors`; `constants.ts` exports `REDIS_KEYS.calibrationDriftGlobal` and `calibrationDriftUser`; `dag.ts` & `invalidation.ts` expose `DecisionProvenance`, `findViolatedActiveNogood`, and `buildProvisionalLedgerProjection`; `ephemeral-memory-map.ts` exports `redactVaultPlaintextsForState`.  
> **Post-Phase 4 Output Contract (Converging Immediately Into Phase 5 Prior to Commit Gate `4/5`):** `models.config.json` retires `calibrationPriors` cleanly; `src/lib/jev/{client,calibration-store,conformal-classifier}.ts` implement 100% of `REQ-SYS1-01..06`, `REQ-CONF-01..07`, and `REQ-CAL-01..06` with zero temporary legacy shims and zero live network requirements in tests.

#### Phase 4 Wave Topology

```mermaid
flowchart LR
    subgraph Wave_4_1 ["Wave 4.1: Unified SystemOneProvider & CalibrationStore (2 Parallel Tasks)"]
        SA_4A["Task 4.A [PARALLEL]<br/>Update lib/jev/client.ts &<br/>models.config.json (retire calibrationPriors)"]
        SA_4B["Task 4.B [PARALLEL]<br/>Update lib/jev/calibration-store.ts<br/>(Re-export Offline Types, Dual-Layer Drift, Sybil Cap)"]
    end
    subgraph Wave_4_2 ["Wave 4.2: Dual-Space Conformal Triage Engine (Sequential)"]
        SA_4C["Task 4.C [SEQUENTIAL | 4.A, 4.B]<br/>Update lib/jev/conformal-classifier.ts<br/>(Pass-1 Noul, Pass-2 Choice, Simplex Z, Nogood Hard Veto)"]
    end
    To_P5(["Converge Into Phase 5 Wave 5.1 -> Merged Commit Gate 4/5"])
    SA_4A & SA_4B --> SA_4C --> To_P5
```

#### Detailed Tasks in Phase 4

##### 1. Task `4.A`: Implement Unified `SystemOneProvider`, Locale Routing, Deterministic Chunker & `$0`-Output `Lazy Consumption` Packers

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 4.1]`.
- **Exclusively Targeted Files:**
  - `src/lib/jev/client.ts` (modify)
  - `src/config/models.config.json` (modify — remove retired `calibrationPriors` entries)
- **Exact Implementation Actions:**
  1. Implement `SystemOneProvider` interfaces (`SystemOneLocale`, `SystemOneProviderConfig`, `SystemOneModelUsage`, `SystemOnePass1RawItem`, `SystemOneChunkFailure`, `SystemOnePass1BatchResult`, `SystemOnePass2ComparativeItem`, `SystemOnePass2BatchResult`, `SystemOnePredicateEvaluationResult` including `readonly pAbstain?: number;`) and extend `GoverningPriorDecisionContext` & `GroundedDecisionEvaluationRequestItem` with `readonly activeNogoodPrinciples?: readonly string[]` (`SRS-06` §2.1 `REQ-SYS1-01`, `SRS-05` §3.4:827).
  2. Implement runtime Arabic/RTL detection (`/[\u0600-\u06FF]/` over prompts and `workspaceEvidence`), defaulting `primaryModelId` to `"google/gemini-decision-1"` for Arabic/mixed workspaces and executing `evaluateComparativePass2` on `primaryModelId` whenever `tier2ModelId` is null/omitted (zero cold-start deadlock) (`REQ-SYS1-02`).
  3. Implement token-budget trimming to provider windows (`32K` / `40K` / `262K`), fail-closed production guards (`NODE_ENV !== "test"` with unset credentials throws `SYSTEM1_CREDENTIALS_UNCONFIGURED` — zero mock fallbacks), and `JevApiError` sanitization via `sanitizeProviderErrorBody` (redacting `Authorization`, `Bearer <token>`, `x-api-key`, and API key patterns + `redactVaultPlaintextsForState` + `<= 1,024`-char truncation, `SRS-06` §2.3:224) (`REQ-SYS1-03`).
  4. Implement deterministic batch chunker (`<= 80` Qs / `<= 7` decisions nominal `[7, 5]` for `12` decisions; `<= 25` Qs / `<= 2` decisions `[2, 2, 2, 2, 2, 2]` automatically reduced by Gate #3 runtime monitor when rolling `P95 > 500 ms` or empirical `ECE` degrades past `40` Qs/request; `maxConcurrency <= 3`, `SRS-06` §2.4:237) using `Promise.allSettled` so a failed chunk isolates failures strictly to its member decisions (`SYSTEM1_CHUNK_TRANSPORT_FAILURE`) (`REQ-SYS1-04`).
  5. Implement single-pass `$0`-output `Lazy Consumption` packers (`Node 5` `10–11` questions/decision including `noul`, `choice`, `insufficient_evidence`, `evidence_grounding`, `coupling_level`, `rollback_cost`; `Node 4` & `post_settlement_viability_gate_node` `8` shared-context evaluators including `section_edit_invalidates_decision` and `POST_SETTLEMENT_VIABILITY` `insufficient_evidence` `$pAbstain$`), `normalizeScoreToUnitInterval(raw, K)` (`score / (K - 1)` returning `NaN` on invalid `K < 2` — zero optimistic `0.8`/`0.5` defaults), `computeSystemOneMultiModelCostMicro` (guarding `uncachedInput` subtraction with `entry.creditsPer1kCacheRead !== null && u.cachedInputTokens > 0` so non-caching models never bill cached tokens at `$0`), and vault-redacted `synthesizePostAdjudicationRationales` (`REQ-SYS1-05 .. 06`, `REQ-CONF-05`).
  6. Remove legacy `calibrationPriors` blocks from `src/config/models.config.json` and retire legacy `evaluateDecisionBatch` / `evaluateRelationalLinksBatch` / `TIER1_DEFAULT_MODEL` / `TIER2_THINKING_MODEL` exports cleanly (with all callers migrated in Phase 5 before Commit Gate `4/5`).

##### 2. Task `4.B`: Implement Offline Paired Calibration Governance, Dual-Layer `userId` Drift Monitor & Silent Auxiliary Telemetry

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 4.1]`.
- **Exclusively Targeted Files:**
  - `src/lib/jev/calibration-store.ts` (modify)
  - `src/lib/metering/derivation.ts` (modify — remove `@deprecated calibrationPriors` field from `ModelRegistryEntry`)
- **Exact Implementation Actions:**
  1. Retire legacy `MIN_EMPIRICAL_WINDOW_SIZE = 20`, `getStaticPriors`, `recordFeedbackScore`, and `calibration:window:<modelId>` keys (`SRS-06` §4.1 `REQ-CAL-01`).
  2. Re-export `OfflineTierQuantileEntry`, `LocaleCalibrationPartition`, and `ModelOfflineCalibrationTable` from `@/lib/metering/derivation` (`Phase 1`), implement `ICalibrationStoreV2` and fail-closed startup `validateOfflineCalibrationTable(table)` asserting monotonic ordering (`STRICT_05 >= MODERATE_10 >= RELAXED_20` on both `qHatPlus` and `qHatMinus`, and `0 <= qHatApsCond <= 1.0`), plus Gate #6 locale partition lookup (`en` / `ar` / `unified`).
  3. Implement `PurifiedDriftObservation` ingestion (`COUT_COVERAGE_MISS`, `MODEL_ASSESSMENT_ERROR`, `CLEAN_IN_COUT_HITL`) over Redis-backed (with identical in-memory fallback) bounded sliding windows (`SRS-06` §4.2–4.3 `REQ-CAL-02 .. 03`):
     - **Global Layer (`REDIS_KEYS.calibrationDriftGlobal(modelId)`):** `GLOBAL_DRIFT_WINDOW_SIZE = 100`, `GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20` (closing cold-start `5/5` Sybil saturation), and `GLOBAL_SYBIL_MAX_EVENTS_PER_USER = 5` (`<= 5%` per `userId`, evicting only that user's oldest entry when at cap).
     - **Local User Layer (`REDIS_KEYS.calibrationDriftUser(modelId, userId)`):** `USER_DRIFT_WINDOW_SIZE = 50`, `USER_DRIFT_MIN_ACTIVATION_COUNT = 20`, zero cross-user contagion.
     - **Effective Tightening & `Anti-Ratchet`:** `computeLayerDelta` (`NOMINAL_TARGET_ERROR_RATE = 0.05`, `DRIFT_LCB_Z_SCORE = 1.28`, `DRIFT_TIGHTENING_GAIN = 0.5`) and `deltaEff = min(0.12, max(0, deltaGlobal, deltaUser))`, decaying monotonically back to `0` as `CLEAN_IN_COUT_HITL` (`isError: false`) events evict stale failures.
  4. Implement `recordAuxiliaryTelemetry` tracking rolling out-of-$\mathcal{C}_{\text{out}}$ `HITL` selection rates, `UNRESOLVED` spikes, and Gate #4 (`e_hat > 0.15` for `> 2` consecutive windows at `deltaEff = 0.12`), emitting structured `ModelRecalibrationAlert` with strict zero auto-tightening interference (`SRS-06` §4.4–4.5 `REQ-CAL-04 .. 06`).

##### 3. Task `4.C`: Implement Dual-Space Conformal Classifier (`Pass-1 Noul`, `Pass-2 Choice`, Safety Gates & `Nogood` Hard Veto)

- **Execution Mode & Dependencies:** `[SEQUENTIAL — Wave 4.2 | Depends on: Task 4.A, Task 4.B]`.
- **Exclusively Targeted Files:**
  - `src/lib/jev/conformal-classifier.ts` (modify)
- **Exact Implementation Actions:**
  1. Retire legacy `classifyDecisionConformalAPS` cleanly and implement Pass-1 `triageIndependentNoul` (`SRS-06` §3.1 `REQ-CONF-01`):
     - Clamp independent `noul` marginals $p_k \in [0, 1]$ without dividing by $(1 - p_{\text{abstain}})$.
     - Enforce double-capped thresholds $0.30 \le \tau_{\text{out}} \le \tau_{\text{in}} \le 0.98$ (`TAU_ABSTAIN = 0.25`, `tau_floor = 0.30`) across all $\delta_{\text{eff}} \in [0, 0.12]$ and `permissionMode` offsets ($\delta_{\text{mode}} = -0.02$ in `full_auto`), guaranteeing $\mathcal{C}_{\text{in}}(x) \subseteq \mathcal{C}_{\text{out}}(x)$ algebraically.
  2. Implement Pass-2 `triageComparativeChoice` (`SRS-06` §3.2 `REQ-CONF-02`):
     - Enforce strict Simplex normalization check ($Z \in [0.85, 1.15]$, failing closed with `SIMPLEX_NORMALIZATION_VIOLATION` on $Z = 0$, `NaN`, $< 0.85$, or $> 1.15$).
     - Execute deterministic `Midpoint APS` ($u = 0.5, \lambda = 0$, natural cap `1.0`) over $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$.
     - Enforce `Day-1 Safe Default` (`STRICT_05_DAY1_SAFE_DEFAULT` when `enablePass2StrictAutoApproval === false`), block `RELAXED_20` Pass-2 auto-approval (`PASS2_TIER_NOT_AUTO_APPROVABLE`), and unlock `STRICT_05` auto-approval only when enabled, $|\mathcal{C}_{\text{choice}}| = 1$, $\tilde{p}(\text{pref}) < 0.15$, `findViolatedActiveNogood === null`, and $m_{\text{comp}} \ge 0.30 + \delta_{\text{eff}}$.
  3. Implement risk-tier isolation (`conformalRiskTier` escalated transiently on `couplingConfidence < 0.65` or `isReopenedDecision` without mutating permanent `impactTier`/`isLoadBearing`; `W_context` reads `projected[parentId].changeWeight.baseTotal`), Pass-1 epistemic safety gates (`bodyEvidenceCount === 0` caps $g_{\text{eff}} = \min(g(x), 0.45)$ + joint gate $(1 - p_{\text{abstain}}) \cdot g_{\text{eff}} < 0.50$), `ScopedSemanticNogood` hard veto calling `findViolatedActiveNogood(decisionId, candidateOptionKey, activeNogoods, provisionalLedger)` to block both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE` (emitting `ESCALATE_HITL_NOGOOD` with `vetoedByNogoodId`), `Cross-Primitive Agreement` (respecting Gate #2 `crossPrimitiveJaggednessDowngraded`), and non-destructive HITL pruning metadata computation (`primaryOptionKeys`/`collapsedOptionKeys` when $|\mathcal{C}_{\text{out}}| \ge 2$; `candidateBadgeOptionKeys` when $|\mathcal{C}_{\text{out}}| \le 1$) (`SRS-06` §3.3–3.6 `REQ-CONF-03 .. 07`, `SRS-05` §3.4 `REQ-NOGOOD-05`).

> **Phase 4 -> Phase 5 Convergence Invariant:** Because `Phase 4` removes legacy `calibrationPriors`, `MIN_EMPIRICAL_WINDOW_SIZE`, `recordFeedbackScore`, `classifyDecisionConformalAPS`, `evaluateDecisionBatch`, `evaluateRelationalLinksBatch`, and `TIER1_DEFAULT_MODEL` cleanly with **zero compatibility facades**, `Phase 4` flows directly into `Phase 5` calling-node migrations before executing the unified **Clean-Cut Commit Gate `4/5`** (`npx tsc --noEmit`, `npm run build`, `npx vitest run src/test/jev/ src/test/agent/ src/test/server/ src/test/metering/`).

---

### [Phase 5: `9+1` Canonical Nodes, Post-Settlement Viability Gate, Lazy Drift Guard, `Node 7` Atomic `OCC` Rebase, Fail-Closed Boundaries & Hono SSE Route]

> **Phase Identifier:** `Phase 5 — 9+1 Canonical Nodes, Post-Settlement Viability Gate, Lazy Drift Guard, Node 7 Atomic OCC Rebase, Fail-Closed Boundaries & Hono SSE Route`  
> **Target Semver:** `v0.34.0` *(Converges with `Phase 4` under Clean-Cut Commit Gate `4/5`)*  
> **Prerequisites:** `Phase 3` AND `Phase 4`.  
> **Single Responsibility Principle (`SRP`):** Wire all 9 canonical nodes plus the metered `post_settlement_viability_gate_node` (and Phase 2 `relational-linker.ts` `SystemOneProvider` predicates) to the `Elixent HTMS`, `ScopedSemanticNogood`, Lazy Semantic Drift Guard, `SystemOneProvider`, Dual-Space Conformal Triage, and `CalibrationStore` engines; enforce Fail-Closed error boundaries (`Nodes 1, 2, 3, 9`) and `100%` failure refunds; enforce `Node 7` single atomic commit with `1-shot OCC Rebase`, `clearInvalidationMap: true`, and `isLoadBearing` SSOT; assemble the `9+1` topology (`maxSuperSteps = 35`) and `G-01..G-06` + `G-PSVG` routing predicates in `graph.ts`; harden `stream-payload.ts` (`ClarificationResponseSchema | INSUFFICIENT_CREDITS`) and `agent.routes.ts`; and purge legacy `orchestratorNode`/`__interrupt__`/provenance strings cleanly.  
> **Pre-Phase 5 Baseline State (Inherited from Phases 3 & 4):** `runner.ts`, `state.ts`, `reducers.ts`, `checkpoint-serializer.ts`, `lib/jev/{client,calibration-store,conformal-classifier}.ts`, `atms/{dag,invalidation,candidate-retriever,relational-linker}.ts`, `cloud-provider.ts`, `ai/client.ts`, and `node-gate.ts` are all implemented.  
> **Phase 5 Cleanup Reminder (Temporary Phase 4->5 `@deprecated` Facades):** Phase 4 (`v0.33.0`) shipped standalone ahead of Phase 5 node migrations and retained temporary `@deprecated` compatibility facades across `src/lib/jev/{client,calibration-store,conformal-classifier}.ts` (`TIER1_DEFAULT_MODEL`, `TIER2_THINKING_MODEL`, `evaluateDecisionBatch`, `evaluateRelationalLinksBatch`, `queryJevDecisionsApi`, `generateMockEvaluation`; `CalibrationPriors`, `CALIBRATION_WINDOW_CAPACITY`, `MIN_EMPIRICAL_WINDOW_SIZE`, `DEFAULT_FALLBACK_PRIORS`, `getStaticPriors`, `recordFeedbackScore`, `getQuantilePriors`, `getWindowSize`, legacy `calibration:window:*`; `DecisionItemEvaluationInput`, `ConformalClassificationResult`, `classifyDecisionConformalAPS`). During Phase 5 real wiring of `Nodes 1..9`, `post_settlement_viability_gate_node`, and `relational-linker.ts`, remove all of these temporary `@deprecated` facades cleanly and migrate `synthesizePostAdjudicationRationales` off `ConformalClassificationResult`.  
> **Post-Phase 5 Output Contract (Handed Off to Phase 6):** The complete server-side agent execution graph, SSE stream frames, and metering settlement pipeline compile and pass 100% of `jev`/`agent`/`server`/`metering` verification under all updated contracts.

#### Phase 5 Wave Topology

```mermaid
flowchart LR
    subgraph Wave_5_1 ["Wave 5.1: Sharded 9+1 Canonical Nodes Upgrade (7 Focused Parallel Tasks)"]
        SA_5A1["Task 5.A1 [PARALLEL]<br/>Nodes 1 & 9:<br/>orchestrator-node.ts &<br/>direct-response-node.ts"]
        SA_5A2["Task 5.A2 [PARALLEL]<br/>Node 2 (Lazy Drift Guard):<br/>search-nodes.ts"]
        SA_5B1["Task 5.B1 [PARALLEL]<br/>Nodes 3 & 4:<br/>assumption-and-linker-nodes.ts &<br/>relational-linker.ts"]
        SA_5B2["Task 5.B2 [PARALLEL]<br/>Node 5:<br/>jev-scoring-nodes.ts"]
        SA_5C1["Task 5.C1 [PARALLEL]<br/>Node 6 (HITL):<br/>hitl-nodes.ts"]
        SA_5C2["Task 5.C2 [PARALLEL]<br/>Node 6b (PSVG) & Node 7 (OCC):<br/>resolution-and-ledger-nodes.ts"]
        SA_5C3["Task 5.C3 [PARALLEL]<br/>Node 8 (Writer):<br/>document-writer-node.ts"]
    end
    subgraph Wave_5_2 ["Wave 5.2: Graph Topology, Payload Schema & SSE Route (Sequential)"]
        SA_5D["Task 5.D [SEQUENTIAL | 5.A1..5.C3]<br/>Update graph.ts, stream-payload.ts & agent.routes.ts"]
    end
    Gate_45(["Merged Clean-Cut Commit Gate 4/5 (tsc + build + jev/agent/server/metering tests)"])
    SA_5A1 & SA_5A2 & SA_5B1 & SA_5B2 & SA_5C1 & SA_5C2 & SA_5C3 --> SA_5D --> Gate_45
```

#### Detailed Tasks in Phase 5

##### 1. Task `5.A1`: Upgrade `Node 1` & `Node 9` (`Fail-Closed` + Clean Cut)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 5.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/nodes/orchestrator-node.ts` (modify)
  - `src/core/agent/nodes/direct-response-node.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/core/agent/nodes/orchestrator-node.ts` (`Node 1`, `SRS-01` §3.1, §3.3, `SRS-05` §3.3 & §4.5):
     - Enforce Fail-Closed error boundary on malformed/failed classification (`NODE_ENV === "test"` heuristic fallback only).
     - Unwrap `const { document } = await ctx.workspaceProvider.readDecisionLedger()` into `normalizeProviderLedgerToV2`, emit `replaceMasterLedger: true` and `resetSearchLoopCount: true`, hydrate initial cycle-scoped `state.nogoods`, reset all turn-scoped channels (`revalidation_wave_depth: 0`, `cutoff_surviving_ids: []`, `stale_regeneration_queue: []`, `regenerated_decision_ids: []`, `deferredStaleDecisionIds: []`, `prose_ref_sync_targets: []`, `pending_nogood_mutations: []`, `searchLoopOrigin: null`, `bypassRelationalLinkingForStaleChild: false`), and **preserve** `state.pendingHashRefreshes` across turns until flushed atomically by `Node 7`.
     - Clean-cut purge the deprecated `export const orchestratorNode = intentAndScopeRouterNode;` alias (`orchestrator-node.ts:300-301`).
  2. In `src/core/agent/nodes/direct-response-node.ts` (`Node 9`, `SRS-01` §3.3, `SRS-05` §2.2 & §2.6):
     - Consume `StreamingGenerationResult.fullStream` (propagating `part.type === "error"` fail-closed into `withMeteredNodeGate` for `100%` refund), read `IN`-only ledger context, include `CONSTRAINED_BY_PRIOR` explanations and non-blocking `deferredStaleDecisionIds` advisory when present, and return exact `usage`.

##### 2. Task `5.A2`: Upgrade `Node 2` (Post-Discovery Lazy Semantic Drift Guard)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 5.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/nodes/search-nodes.ts` (modify)
- **Exact Implementation Actions (`Node 2`, `SRS-01` §3.1, §3.3, `SRS-05` §4.2, §4.4–4.5 `REQ-DRIFT-02,04,05`):**
  1. Fix `readSectionByHeading` tool vault-pointer assignment (`search-nodes.ts:108-121`) and propagate `ownBodyHash`, `evidenceKind`, `2,400`-char plaintext `textExcerpt`, and opaque `vault_ref://` pointers across `synthesizeSearchReportFromSteps` and `runDeterministicFallbackDiscovery`.
  2. Implement Post-`Node 2` $O(N)$ local closure check via `getSectionGoverningDecisions`: lazily invoke `readSectionByHeading` for mismatched `"heading_stub"` entries, invoke selective metered `SystemOneProvider` (`section_edit_invalidates_decision`), stage cosmetic hash refreshes transiently in `state.pendingHashRefreshes` (`0` DB writes in `Node 2`), transition confirmed semantic drift `IN -> STALE` (`semanticDrift = true`), and when `G-02` routes a drifted turn to `Node 3`, enqueue the confirmed drifted `STALE` governing decision IDs into `stale_regeneration_queue` (or `assumptions` with `revalidationOrigin: "ATMS_STALE_RESCORE"`).
  3. Enforce Fail-Closed operational error propagation (never swallowing 503/429/timeout), replace `toProviderLedgerDocument` in `search-nodes.ts` with `v2.1.0` normalization, and return summed `usage` alongside `actualTotalCostMicro`.

##### 3. Task `5.B1`: Upgrade `Node 3`, `Node 4` (`Mark-Stale` + Pre-Commit Cycle Guard) & `relational-linker.ts`

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 5.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/nodes/assumption-and-linker-nodes.ts` (modify)
  - `src/core/agent/atms/relational-linker.ts` (modify — complete `SystemOneProvider` `NODE4_RELATIONAL` wiring)
- **Exact Implementation Actions (`Nodes 3 & 4`, `SRS-01` §3.1, §3.3, §4.4, §5.3, `SRS-05` §2.3–2.4 & §3.4):**
  1. **`Node 3` (`assumption_extractor_node` in `assumption-and-linker-nodes.ts`):**
     - Enforce Fail-Closed error boundary (restricting `buildFallbackNeutralOptions` and synthetic prompt fallback strictly to `NODE_ENV === "test"`, `REQ-TOPO-08`).
     - Implement Bounded Regeneration Mode (`stale_regeneration_queue`, 4-arg `buildProvisionalLedgerProjection`, clearing `stale_regeneration_queue`, setting `bypassRelationalLinkingForStaleChild: true`), inject vault-redacted `activeNogoodPrinciples` into `GoverningPriorDecisionContext`, and return exact `usage`. *(Note: `RESCORE_EXISTING_OPTIONS` belongs to `PSVG` in Task `5.C2`, not `Node 3`.)*
  2. **`Node 4` (`conflict_and_weight_gate_node` in `assumption-and-linker-nodes.ts` & `relational-linker.ts`):**
     - Wrap `rawConflictAndWeightGateNode` in `withMeteredNodeGate` (returning `usage: { inputTokens: 0, outputTokens: 0 }` on zero pairs, and summed `usage` + `actualTotalCostMicro` when multi-model escalation runs), execute via `SystemOneProvider` (`NODE4_RELATIONAL` predicates in `relational-linker.ts`), run `evaluatePreCommitCycleGuard`, apply pure non-destructive `Mark-Stale` (`resolveATMSCascadeBFS`), merge `cascadeResult.linkedAssumptionDependsOn` into `stateDelta.assumptions` (excluding downgraded edges), merge existing `state.ledger_edges` with newly admitted `DEPENDS_ON`/`REFINES` and `cycleGuardDowngraded` `DirectedDecisionEdge` records (deduplicated) into `stateDelta.ledger_edges`, stamp `reopenedFromDecisionId: priorId` on `LOCALIZED_OVERRIDE` assumptions, emit `searchLoopOrigin: "G04_EVIDENCE_GAP" | null`, merge `conflictingAssumptionIds` onto `antidomino_*` queue items, and update cycle-scoped `state.nogoods` (`selectCycleScopedNogoods` + `upsertScopedSemanticNogood` for newly admitted turn nogoods).

##### 4. Task `5.B2`: Upgrade `Node 5` (`Dual-Space Conformal Triage` & `ProvisionalLedgerProjection`)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 5.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/nodes/jev-scoring-nodes.ts` (modify)
- **Exact Implementation Actions (`Node 5`, `SRS-01` §3.1, `SRS-05` §2.5 & §3.4, `SRS-06` §2.5 & §3.1–3.5):**
  1. Construct `ProvisionalLedgerProjection` via 4-arg `buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` reading parent `changeWeight.baseTotal` ($W_{\text{base}}$).
  2. Call `SystemOneProvider.evaluateDecisionsPass1` (`10–11` Qs/decision) + conditional `evaluateComparativePass2`, strip `rationaleAndPremises` during `RESCORE_EXISTING_OPTIONS`, copy `assumption.reopenedFromDecisionId` onto `ScoredDecisionCandidate.reopenedFromDecisionId`, inject redacted `activeNogoodPrinciples`, execute Dual-Space Conformal Triage (`triageIndependentNoul`, `triageComparativeChoice`, `ESCALATE_HITL_NOGOOD` hard veto), synthesize vault-redacted post-adjudication rationales, clear `bypassRelationalLinkingForStaleChild: false` and emit `searchLoopOrigin: "G05_VACUUM" | null`, record `evaluatedByModelId` and `vetoedByNogoodId`, record `NODE5_BATCH_OUTCOME` silent auxiliary telemetry, and return summed `usage` alongside `actualTotalCostMicro` (`computeSystemOneMultiModelCostMicro`).

##### 5. Task `5.C1`: Upgrade `Node 6` (`hitl-nodes.ts`)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 5.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/nodes/hitl-nodes.ts` (modify)
- **Exact Implementation Actions (`SRS-06` §3.6 & §4.2 `REQ-CONF-06..07`, `REQ-CAL-02`, `SRS-05` §3.4 `REQ-NOGOOD-05`):**
  1. Remove early return in `buildQuestionQueue` and deterministically merge + deduplicate across `state.question_queue`, `state.unresolved_ledger`, and `unapprovedDeletions` up to `QuestionQueueSchema.max(12)` with non-destructive `primaryOptionKeys` / `collapsedOptionKeys` / `candidateBadgeOptionKeys` and `isOverridePrompt`.
  2. Fix `matchingAssumptions` on `antidomino_<priorId>` resumptions to resolve via `queueItem?.conflictingAssumptionIds` unioned with `candidateDecisionIds` and `dependsOn`, stamp `reopenedFromDecisionId: priorId` on `confirm_override` matching assumptions, and increment `confirmationCount: (priorNode.confirmationCount ?? 0) + 1` on `updatedMasterLedger[priorId]` in the `preserve_prior` branch (`SRS-01` §3.1(6), `SRS-05` §2.1).
  3. Replace legacy `calibrationStore.recordFeedbackScore` with server-side `COUT_COVERAGE_MISS` detection (capturing expanded `"Show all options"` picks), `overrideReason`-filtered `calibrationStore.recordDriftObservation` (strictly excluding `REQUIREMENT_PIVOT` and `DELETE_FILE`), and `calibrationStore.recordAuxiliaryTelemetry`.
  4. Stage `RESOLVED_BY_BRIDGE` / `OVERRIDDEN_BY_HITL` updates into both `state.pending_nogood_mutations` and cycle-scoped `state.nogoods` (via `upsertScopedSemanticNogood` + `redactVaultPlaintextsForState`).

##### 6. Task `5.C2`: Upgrade `post_settlement_viability_gate_node` & `Node 7` (`resolution-and-ledger-nodes.ts`)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 5.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/nodes/resolution-and-ledger-nodes.ts` (modify)
- **Exact Implementation Actions (`Node 6b` & `Node 7`, `SRS-01` §3.1, §4.2, §5.2, `SRS-05` §2.6, §3.4, §4.5):**
  1. Export `postSettlementViabilityGateNode` wrapped once with `withMeteredNodeGate` in `resolution-and-ledger-nodes.ts`, evaluating `STALE` children against 4-arg `ProvisionalLedgerProjection` (`0.85/0.80` viability cutoff + `insufficient_evidence` `$pAbstain$ >= 0.25`, `cutoff_surviving_ids`, `proseRefSyncOnly`, `RESCORE_EXISTING_OPTIONS` stripping `rationaleAndPremises`, `<= 1` `REGENERATE_OPTION_SPACE` cap per decision via `regenerated_decision_ids`, Wave-4 `deferredStaleDecisionIds` + `CORE_ARCHITECTURAL`/`isLoadBearing` pre-commit `HITL` check executed even when Wave 4 exits via `SEMANTIC_EARLY_CUTOFF`), returning summed `usage` alongside `actualTotalCostMicro`.
  2. Upgrade `ledger_commit_node` (`Node 7`) to perform the single atomic ledger commit (retiring direct `toProviderLedgerDocument` calls in `resolution-and-ledger-nodes.ts` in favor of `v2.1.0` compact serialization): update `resolveDecisionProvenance` (`resolution-and-ledger-nodes.ts:74-93`) to emit provider-agnostic `SYSTEM1_PRIMARY_DIRECT` / `SYSTEM1_ESCALATED_DIRECT` / `SYSTEM1_CONSERVATIVE` (clean-cutting legacy `SYSTEM1_DIRECT_APS` / `SYSTEM2_ESCALATED_APS`), apply `cutoff_surviving_ids`, `pendingHashRefreshes`, `driftResolvedAt`, `evaluatedByModelId`, `isLoadBearing` SSOT recomputation, `SUPERSEDED` compaction (`supersededByDecisionId` + `OVERRIDES` edge), full-ledger `pending_nogood_mutations` merge (`<= 500` cap + subsumption), emit `clearInvalidationMap: true` alongside cutoff-aware `invalidation_map`, ensure `question_queue: null` on exit, and execute database SQL `OCC` with **`1-shot Rebase`** retry on `DecisionLedgerConflictError` (or emit compact `v2.1.0` JSON via `vault_file_commit_required` with `expectedVersion`/`expectedEtag` for encrypted ledgers).

##### 7. Task `5.C3`: Upgrade `Node 8` (`document-writer-node.ts`)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 5.1]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/nodes/document-writer-node.ts` (modify)
- **Exact Implementation Actions (`Node 8`, `SRS-01` §3.1, `SRS-04` §3.3, `SRS-05` §2.2 & §2.6):**
  1. Read `IN`-only ledger view, support `proseRefSyncOnly` targeted synchronization, surface `deferredStaleDecisionIds` advisory, populate `expectedVersion`/`expectedEtag` on `vault_file_commit_required` for closed encrypted files, consume `StreamingGenerationResult.text` + summed `usage` across all merged targets, and return `usage: { inputTokens: 0, outputTokens: 0 }` when `targetsToMerge.length === 0`.

##### 8. Task `5.D`: Assemble `9+1` Graph Topology (`G-01..G-06` + `G-PSVG`), Extend Stream Payload & Harden `agent.routes.ts`

- **Execution Mode & Dependencies:** `[SEQUENTIAL — Wave 5.2 | Depends on: Tasks 5.A1..5.C3]`.
- **Exclusively Targeted Files:**
  - `src/core/agent/graph.ts` (modify)
  - `src/core/agent/stream-payload.ts` (modify)
  - `src/server/routes/agent.routes.ts` (modify)
- **Exact Implementation Actions:**
  1. In `src/core/agent/graph.ts` (`SRS-01` §2.3, §3.1–3.2 `REQ-TOPO-01..07`, `SRS-04` §3.2 `REQ-METER-02`):
     - Raise `createElixentAgentGraph` default `maxSuperSteps` from `25` to **`35`**.
     - Register all 9 canonical nodes plus `postSettlementViabilityGateNode` (`searchDiscoveryNode`, `assumptionExtractorNode`, `conflictAndWeightGateNode`, `jevConformalScorerNode`, `postSettlementViabilityGateNode`, `workspaceMutatorNode`, `directResponseNode`, plus unmetered `intentAndScopeRouterNode`, `hitlClarificationNode`, and `ledgerCommitNode`). Because those 7 metered nodes are already wrapped once with `withMeteredNodeGate` inside their respective node modules (`Tasks 5.A1–5.C3`), `graph.ts` MUST NOT wrap them in `withMeteredNodeGate` again (zero double-wrapping).
     - Wire all deterministic routing gates: `G-01..G-06`, `G-PSVG`, `G-02` confirmed-drift escalation for `FAST_LOCAL_EDIT` and non-blocking advisory for read queries, `G-05` mixed-batch priority, `gateAfterHitlClarification` ID comparison + Wave-4 Post-HITL Guard (`revalidation_wave_depth >= 4 -> Node 7`), and `G-06` non-empty mutation guard.
  2. In `src/core/agent/stream-payload.ts`:
     - Validate `resumePayload` with a discriminated union permitting `ClarificationResponseSchema` (including optional `overrideReason`) OR `{ resumeReason: z.literal("INSUFFICIENT_CREDITS") }` so `INSUFFICIENT_CREDITS` checkpoint resumption never fails validation.
  3. In `src/server/routes/agent.routes.ts` (`SRS-03` §4.3 `REQ-CHAT-03`, `SRS-04` §3.7 `REQ-METER-07`):
     - Replace unconditional `direct_response_node` skip with `let didEmitDirectResponseChunk = false;` set strictly when a non-empty assistant message frame was emitted via `emitSseEvent`, guaranteeing terminal `direct_response_node` SSE delivery whenever `didEmitDirectResponseChunk === false` or extra metadata (e.g., `deferredStaleDecisionIds`) is present.
     - Relocate `scheduleAfterResponse(() => flushPendingSettlementsToPostgres(user.id))` out of the pre-stream prologue into a single-flight `scheduleSettlementFlushOnce` invoked strictly inside the `ReadableStream` `start()` `finally` block and `cancel()` callback.
     - Clean-cut purge the legacy LangGraph `__interrupt__` compatibility branch (`agent.routes.ts:512-522`).

#### Merged Clean-Cut Verification Scope & Commit Gate `4/5`

- **Verification Constraints:** Verify `[7, 5]` and Gate #3 `[2,2,2,2,2,2]` chunking with `Promise.allSettled`, Arabic/RTL routing, `>= 10,000`-case Algebraic Containment, Simplex $Z$, `Day-1 Safe Default`, `ScopedSemanticNogood` hard veto, `validateOfflineCalibrationTable`, Sybil caps, `Anti-Ratchet`, Silent Telemetry, all `9+1` transitions across `G-01..G-06` & `G-PSVG`, `G-02` drift routing, `MAX_REVALIDATION_WAVES = 4` `deferredStaleDecisionIds`, `Node 7` `1-shot OCC Rebase` + `clearInvalidationMap: true`, Fail-Closed `Nodes 1, 2, 3, 9`, terminal `direct_response_node` SSE, and single-flight post-stream `flushPendingSettlementsToPostgres`.
- **Affected Existing Test Files to Update:** `src/test/jev/{conformal-classifier,epistemic-decoupling}.test.ts` and `src/test/agent/atms-dag-and-cascade.test.ts` (`evaluateRelationalLinksBatch` spy/mock -> `SystemOneProvider`), `src/test/agent/{canonical-nodes-assumptions-and-scoring,canonical-nodes-hitl-ledger-mutator,langgraph-orchestration,native-graph-engine-gaps,stage-nodes-wave9-2}.test.ts` (`35` steps, `PSVG`, `v2.1.0`, `intentAndScopeRouterNode`, `CalibrationStore`), `src/test/agent/agent-stream-route.test.ts:789-801`, and `src/test/server/agent-routes.test.ts:693` (`resumePayload`).

```bash
npx tsc --noEmit
npm run build
npx vitest run src/test/jev/ src/test/agent/ src/test/server/ src/test/metering/
```

---

### [Phase 6: Client UX & Dev Server Hardening — Real-Time Transcript, `9+1` Stages, Guarded HITL, Decision Graph UI, Decimal Balance & Vite Abort]

> **Phase Identifier:** `Phase 6 — Client UX & Dev Server Hardening (Transcript, 9+1 Stages, Guarded HITL, Decision Graph UI, Decimal Balance & Vite Abort)`  
> **Target Semver:** `v0.35.0`  
> **Prerequisites:** `Phase 1`, `Phase 2`, and `Phase 5` *(Note: `Wave 6.1` depends exclusively on `Phase 1` and `Phase 2` and may optionally begin early; `Wave 6.2` requires `Phase 5`)*.  
> **Single Responsibility Principle (`SRP`):** Implement all `SRS-03 §4–8` user-facing and dev-proxy requirements: Vite dev server `AbortSignal` propagation, exact decimal credit balance display, `DecisionGraphExplorer` (`IN`/`STALE`/`SUPERSEDED`/`OUT`, `OVERRIDES`, `W_base`/`W_eff`, `activeNogoods`) with cross-sibling modal controls, Guarded `HITLQuestionCard` (paginated `max(12)` `5`/page, non-destructive collapsed `"Show all options"` preserving $\mathcal{C}_{\text{out}}$-miss observability, `overrideReason` selector), real-time BiDi XSS-safe assistant conversation transcript, true `9+1` canonical stage indicator with accurate `skipped` states, and non-blocking `deferredStaleDecisionIds` disclosure.  
> **Pre-Phase 6 Baseline State (Inherited from Phases 1, 2 & 5):** `constants.ts` exports `formatMicroCredits`/`microCreditsToDecimal`; `rpc.routes.ts` returns reconciled `creditBalanceMicro`; `dag.ts` is client-safe v2.1.0; `agent.routes.ts` emits complete SSE frames with `chunk.nodeId`, `stateDelta.messages`, `deferredStaleDecisionIds`, and guarded HITL metadata.  
> **Post-Phase 6 Output Contract (Handed Off to Phase 7):** Every client route, hook, and component specified in `SRS-03` is wired, accessible, BiDi-safe, and passes `tsc`, `vite build` (including `clientServerBoundaryGuardPlugin`), and component/hook Vitest suites.

#### Phase 6 Wave Topology

```mermaid
flowchart LR
    subgraph Wave_6_1 ["Wave 6.1: Vite Abort, Decimal Balance, Graph UI & Guarded HITL Card (4 Parallel Tasks)"]
        SA_6A1["Task 6.A1 [PARALLEL | P1]<br/>Update vite.config.ts (AbortSignal)"]
        SA_6A2["Task 6.A2 [PARALLEL | P1]<br/>Update dashboard-page.tsx & account-page.tsx"]
        SA_6B["Task 6.B [PARALLEL | P2]<br/>Update decision-graph-explorer.tsx,<br/>workspace-tab-bar.tsx & sidebar.tsx"]
        SA_6C["Task 6.C [PARALLEL | P2]<br/>Update hitl-question-card.tsx<br/>(QuestionQueue from decision-schemas)"]
    end
    subgraph Wave_6_2 ["Wave 6.2: Stream State & Transcript Extraction (Sequential)"]
        SA_6D1["Task 6.D1 [SEQUENTIAL | P5, 6.A1..6.C]<br/>Update hooks/use-ai-stream.ts"]
    end
    subgraph Wave_6_3 ["Wave 6.3: Editor Wiring & Chat Panel UI (2 Parallel Tasks)"]
        SA_6D2["Task 6.D2 [PARALLEL | 6.D1]<br/>Update use-editor-orchestrator.ts & editor-page.tsx"]
        SA_6D3["Task 6.D3 [PARALLEL | 6.D1]<br/>Update chat-panel.tsx"]
    end
    Gate_6(["Phase 6 Commit Gate (tsc + build + editor/agent UI tests)"])
    SA_6A1 & SA_6A2 & SA_6B & SA_6C --> SA_6D1 --> SA_6D2 & SA_6D3 --> Gate_6
```

#### Detailed Tasks in Phase 6

##### 1. Task `6.A1`: Propagate `AbortSignal` in Vite Dev Server

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 6.1 | Depends on: Phase 1]`.
- **Exclusively Targeted Files:**
  - `vite.config.ts` (modify)
- **Exact Implementation Actions (`SRS-03` §4.3 `REQ-CHAT-03`):**
  1. Extend `nodeRequestToWebRequest(req, fullUrl, res?)` with a request-scoped `AbortController` bound to `req` (`"aborted"`, `"close"` when `!req.complete`) and `res` (`"close"` when `!res.writableEnded`), passing `signal: abortController.signal` into `new Request(...)`, detaching listeners in `finally`, and cancelling the stream reader in `pipeWebResponseToNodeResponse` if `res.writableEnded || res.destroyed`.

##### 2. Task `6.A2`: Render Exact Decimal Credit Balances (`DashboardPage` & `AccountPage`)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 6.1 | Depends on: Phase 1]`.
- **Exclusively Targeted Files:**
  - `src/client/routes/dashboard-page.tsx` (modify)
  - `src/client/routes/account-page.tsx` (modify)
- **Exact Implementation Actions (`SRS-03` §8 `REQ-BILLING-UI-01`):**
  1. Replace `Number(balanceMicro / MICRO_PER_CREDIT)` with `formatMicroCredits(balanceMicro, { minFractionDigits: 2, maxFractionDigits: 4 })`, attach an exact 6-decimal `title` tooltip (`minFractionDigits: 6, maxFractionDigits: 6`), and compute `percentageRemaining` via `microCreditsToDecimal(balanceMicro)`.

##### 3. Task `6.B`: Upgrade `DecisionGraphExplorer` for `IN`-Only HTMS & Dual Weights & Add Shared Modal Context

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 6.1 | Depends on: Phase 2]`.
- **Exclusively Targeted Files:**
  - `src/components/agent/decision-graph-explorer.tsx` (modify)
  - `src/components/editor/workspace-tab-bar.tsx` (modify)
  - `src/components/layout/sidebar.tsx` (modify)
- **Exact Implementation Actions:**
  1. In `src/components/agent/decision-graph-explorer.tsx` (`SRS-03` §7 `REQ-GRAPH-UI-01..04`, `SRS-05` §2.2):
     - Default to `lifecycleStatus === "IN"` (`includeInactive` toggle synchronized from `initialIncludeInactive` whenever `isOpen` becomes `true`), showing `IN` / `STALE` / `SUPERSEDED` / `OUT` status badges and `OVERRIDES` edges distinctly from structural `DEPENDS_ON`/`REFINES` edges.
     - Display `W_base` (`baseTotal`), `W_eff` (`effectiveTotal`), permanent `impactTier`, `isLoadBearing`, `evaluatedByModelId`, and `activeNogoods` inspection details in the Native SVG Inspector Drawer.
  2. In `src/components/editor/workspace-tab-bar.tsx` & `src/components/layout/sidebar.tsx` (`SRS-03` §4.2 & §7.1 `REQ-CHAT-02`, `REQ-GRAPH-UI-01`):
     - Extend `WorkspaceTabsContextValue` with `isDecisionGraphOpen`, `decisionGraphInitialIncludeInactive`, `openDecisionGraph(options?)`, and `closeDecisionGraph`.
     - Wire `<Sidebar />` via `useOptionalWorkspaceTabs()` (falling back cleanly to local `showDecisionGraph` state when `workspaceTabs === null` for standalone/test renders) and count strictly active `isDecisionNodeActive(node)` (`IN`-only) nodes in the Sidebar badge (`sidebar.tsx:799`).

##### 4. Task `6.C`: Upgrade `HITLQuestionCard` for Guarded Option Pruning (`max(12)` Paginated, `"Show all options"` & `overrideReason`)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 6.1 | Depends on: Phase 2]`.
- **Exclusively Targeted Files:**
  - `src/components/agent/hitl-question-card.tsx` (modify)
- **Exact Implementation Actions:**
  1. Import `QuestionQueue` directly from `@/core/agent/schemas/decision-schemas` (`Phase 2` `Task 2.B`) so `Wave 6.1` compiles independently without waiting for `Phase 3` `reducers.ts` alias.
  2. Implement deterministic client-side pagination (`5` questions/page across up to `12` queued questions) preserving unsent answers across page switches (`SRS-03` §6.1 `REQ-HITL-UI-01`).
  3. Implement non-destructive guarded option pruning (`SRS-03` §6.2 `REQ-HITL-UI-02`, `SRS-06` §3.6 `REQ-CONF-07`):
     - When `primaryOptionKeys` & `collapsedOptionKeys` are present (`|C_out| >= 2`), render `primaryOptionKeys` directly and render a collapsed `"Show all options"` toggle revealing `collapsedOptionKeys` so $\mathcal{C}_{\text{out}}$ misses remain observable without hiding options permanently.
     - When `candidateBadgeOptionKeys` is present (`|C_out| <= 1`), render all `3–4` options directly with a `Candidate` badge on members of `candidateBadgeOptionKeys`.
  4. On `isOverridePrompt === true` cards, render the optional `overrideReason` selector (`"REQUIREMENT_PIVOT"` default vs `"MODEL_ASSESSMENT_ERROR"`) and forward it in the submitted `ClarificationResponseSchema` payload.

##### 5. Task `6.D1`: Upgrade `stream-handler.ts` & `use-ai-stream.ts` (`collectCandidatePayloads`, `normalizeQuestionsList`, Transcript, `9+1` Stages & OCC Vault Commits)

- **Execution Mode & Dependencies:** `[SEQUENTIAL — Wave 6.2 | Depends on: Phase 5, Task 6.A1, Task 6.A2, Task 6.B, Task 6.C]`.
- **Exclusively Targeted Files:**
  - `src/lib/ai/stream-handler.ts` (modify — extend `AgentStreamVaultFileCommitRequiredEvent` & `parseAgentStreamSseEvent` with optional `expectedVersion?: number` and `expectedEtag?: string`)
  - `src/hooks/use-ai-stream.ts` (modify)
- **Exact Implementation Actions (`SRS-03` §4.1 & §5.1, `SRS-02` §4.3, `SRS-06` §3.6):**
  1. In `src/lib/ai/stream-handler.ts`: add optional `expectedVersion?: number` and `expectedEtag?: string` to `AgentStreamVaultFileCommitRequiredEvent` and forward valid typed values inside `parseAgentStreamSseEvent` (`normalizedType === "vault_file_commit_required"`).
  2. Enforce `collectCandidatePayloads(chunk)` returning `[chunk.stateDelta]` exclusively when `chunk.stateDelta` is a non-null plain object (never descending into full `chunk.state` snapshots).
  3. Update `normalizeQuestionsList` (`use-ai-stream.ts:175-232`) to preserve `primaryOptionKeys`, `collapsedOptionKeys`, `candidateBadgeOptionKeys`, `conflictingAssumptionIds`, `isOverridePrompt`, and option `technicalConstraints`.
  4. Maintain `messages` (`reduceMessages`), `executedNodeIds`, and `deferredStaleDecisionIds` in `useAIStream`, recording optimistic user turns, merging streamed `stateDelta.messages`, resolving stage via `chunk.nodeId`-first `inferStageFromUpdateChunk`, and setting `streamErrored = true` on `event: error` so failed/aborted streams never transition to `"completed"`.
  5. Forward `baseVersion ?? frame.expectedVersion` and `expectedEtag` in the `vault_file_commit_required` re-encryption push for closed encrypted files and encrypted `decisions.ledger.json`.

##### 6. Task `6.D2`: Wire `use-editor-orchestrator.ts` & `editor-page.tsx`

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 6.3 | Depends on: Task 6.D1]`.
- **Exclusively Targeted Files:**
  - `src/hooks/use-editor-orchestrator.ts` (modify)
  - `src/client/routes/editor-page.tsx` (modify)
- **Exact Implementation Actions (`SRS-03` §4.2 `REQ-CHAT-02`):**
  1. Forward `agentMessages`, `executedNodeIds`, `deferredStaleDecisionIds`, and `workspaceTabs?.openDecisionGraph` into `<AgentChatPanel />`.

##### 7. Task `6.D3`: Upgrade `chat-panel.tsx`

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 6.3 | Depends on: Task 6.D1]`.
- **Exclusively Targeted Files:**
  - `src/components/agent/chat-panel.tsx` (modify)
- **Exact Implementation Actions (`SRS-03` §4.2, §5.2, §6.3, §7.2 `REQ-CHAT-02`, `REQ-STAGE-02`, `REQ-HITL-UI-03`):**
  1. Render the BiDi (`detectTextDirection`), XSS-safe (`0` `dangerouslySetInnerHTML`) `<section aria-label="Agent Conversation Transcript" data-testid="agent-transcript">`.
  2. Replace forced all-green completion in `computeStageStates` with the canonical `9+1` `AGENT_GRAPH_STAGES` (`intent_and_scope_router_node` through `direct_response_node` including `post_settlement_viability_gate_node`) and accurate `"skipped"` state for unexecuted nodes.
  3. Filter `normalizeDecisionLedger` (`chat-panel.tsx:323-344`) strictly via `isDecisionNodeActive(node)` (`IN`-only), and render a non-blocking advisory banner when `deferredStaleDecisionIds.length > 0` linking directly to `onOpenDecisionGraph({ includeInactive: true })`.

#### Phase 6 Verification Scope & Commit Gate

- **Verification Constraints:** Verify `collectCandidatePayloads` ignores `chunk.state` when `chunk.stateDelta` exists, `streamErrored` blocks false `"completed"`, real-time BiDi transcript rendering without XSS, canonical `9+1` stage states (`skipped` vs `completed` vs `failed`), paginated `HITLQuestionCard` (`5`/page) + `"Show all options"` reveal + `overrideReason` default, `DecisionGraphExplorer` `IN`/`STALE`/`OVERRIDES`/`activeNogoods`, `formatMicroCredits` UI output, Vite `AbortSignal` teardown, and `clientServerBoundaryGuardPlugin` build cleanliness.
- **Affected Existing Test Files to Update:** `src/test/agent/{wave-11-1-ui-and-sync,wave-11-2-ui-and-pages,decision-graph-and-sidebar}.test.tsx` (`formatMicroCredits`, `9+1` stage IDs/`skipped` states, and `W_eff`/`W_base` labels).

```bash
npx tsc --noEmit
npm run build
npx vitest run src/test/editor/ src/test/agent/
```

---

### [Phase 7: Comprehensive Verification, Popperian 7-Gate Calibration Harness, Playwright E2E Journeys & Plan Archival]

> **Phase Identifier:** `Phase 7 — Comprehensive Verification, Popperian 7-Gate Calibration Harness, Playwright E2E Journeys & Plan Archival`  
> **Target Semver:** `v0.36.0`  
> **Prerequisites:** `Phase 6` (final release verification & plan archival).  
> **Single Responsibility Principle (`SRP`):** Author net-new deterministic unit, contract, live SQL `OCC`, Vite proxy, Popperian 7-gate calibration, and Playwright E2E test suites across every verification matrix in `SRS-01..06`, execute the complete CI release gate (`lint`, `audit:ci`, `test:ci-gate`, `tsc`, `vite build`, `test:all`, `playwright`, `verify-migrations`, `check-markdown-links`), and archive the completed execution plan into `docs/records/plans/` with `docs/README.md` §2.6–2.7 updated. *(Per-phase living documentation sync, test-count updates, and phase closures run automatically after each phase within the project workflow.)*  
> **Pre-Phase 7 Baseline State (Inherited from Phase 6):** All backend engines, `9+1` canonical nodes, SSE/RPC routes, and updated client UI components are implemented and passing module-level test gates.  
> **Post-Phase 7 Output Contract (Final `v0.36.0` Release State):** $100\%$ green verification across `npm run lint`, `npm run audit:ci`, `npm run test:ci-gate`, `npx tsc --noEmit`, `npm run build`, `npm run test:all` (unit + live suites), `npx playwright test` (`workers: 1`), `node scripts/verify-migrations.mjs`, and `node scripts/check-markdown-links.mjs`, with this plan archived under `docs/records/plans/`.

#### Phase 7 Wave Topology

```mermaid
flowchart LR
    subgraph Wave_7_1 ["Wave 7.1: Sharded Vitest, Live OCC & Playwright E2E Authoring (6 Parallel Tasks)"]
        SA_7A1["Task 7.A1 [PARALLEL]<br/>ai + metering suites"]
        SA_7A2["Task 7.A2 [PARALLEL]<br/>workspace + live SQL OCC + config/vite"]
        SA_7A3["Task 7.A3 [PARALLEL]<br/>jev (SystemOne + Conformal + Popperian 7-Gate)"]
        SA_7A4["Task 7.A4 [PARALLEL]<br/>agent (HTMS + Nogoods + Weight + PSVG)"]
        SA_7A5["Task 7.A5 [PARALLEL]<br/>editor (Transcript + 9+1 + HITL v2 + Billing)"]
        SA_7B["Task 7.B [PARALLEL]<br/>Playwright E2E specs (workers: 1)"]
    end
    subgraph Wave_7_2 ["Wave 7.2: Full CI Release Gate & Plan Archival (Sequential)"]
        SA_7C["Task 7.C [SEQUENTIAL | 7.A1..7.B]<br/>Run full CI Gate & archive plan to<br/>docs/records/plans/ + update docs/README.md"]
    end
    Gate_7(["Final Release Gate 7 (v0.36.0)"])
    SA_7A1 & SA_7A2 & SA_7A3 & SA_7A4 & SA_7A5 & SA_7B --> SA_7C --> Gate_7
```

#### Detailed Tasks in Phase 7

##### 1. Tasks `7.A1–7.A5`: Author Net-New Domain-Sharded Deterministic & Live Test Suites

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 7.1]` (5 domain-isolated agents to prevent context pollution).
- **Exclusively Targeted Files:**
  - **Task `7.A1` (AI & Metering — `SRS-04`):** `src/test/ai/gateway-resilience-v2.test.ts` (new), `src/test/metering/lua-hardening-and-balance-reconciliation.test.ts` (new)
  - **Task `7.A2` (Workspace, Live OCC & Vite Proxy — `SRS-02`, `SRS-03 §10.2`):** `src/test/workspace/own-body-hash-and-ledger-occ.test.ts` (new), `src/test/workspace/multi-workspace-isolation.live.test.ts` (modify — verify DB-level atomic SQL `OCC` `DecisionLedgerConflictError` per `SRS-02 §6.2`), `src/test/config/vite-dev-proxy.test.ts` (modify — add `AbortSignal` teardown tests per `SRS-03 §10.2`)
  - **Task `7.A3` (`SystemOneProvider`, Dual-Space Conformal & Popperian 7-Gate — `SRS-06`):** `src/test/jev/system-one-provider-v2.test.ts` (new), `src/test/jev/dual-space-conformal-triage.test.ts` (new), `src/test/jev/offline-calibration-drift-and-popperian-gates.test.ts` (new)
  - **Task `7.A4` (`HTMS`, `Nogoods`, `Drift Guard`, `Weight` & `9+1` Topology — `SRS-01`, `SRS-05`):** `src/test/agent/htms-nogood-and-drift-guard.test.ts` (new), `src/test/agent/weight-engine-v2-and-post-settlement-gate.test.ts` (new)
  - **Task `7.A5` (Client UX — `SRS-03`):** `src/test/editor/transcript-stages-hitl-v2-and-billing.test.tsx` (new)
- **Exact Implementation Actions:**
  1. Cover 100% of `SRS-01 §6`, `SRS-02 §6`, `SRS-03 §10`, `SRS-04 §5`, `SRS-05 §5`, and `SRS-06 §5` verification matrices deterministically (with zero live vendor network calls):
     - **`7.A1`:** Per-`(modelId, keyIndex)` `429` isolation, `ProviderNotConfiguredError` & circuit-breaker exclusion, pre-TTFT streaming retry & `fullStream` error throw, acyclic `503` fallback billing, `RESERVE_OR_EXTEND_LUA` non-negative / zero-output guards, `SETTLE_OPERATION_LUA` `writeStepDone: false` / overrun debit / evicted-wallet `cjson.null`, loop-safe `stepAttempt`, post-stream single-flight flush, and signed `deltaMicro` reconciliation.
     - **`7.A2`:** `ownBodyHash` subtree isolation, SQL `OCC` `1-shot Rebase` (unit + live PostgreSQL in `multi-workspace-isolation.live.test.ts`), compact `v2.1.0` serialization, `allowAIOnEncryptedFiles` & encrypted write fail-closed guards, and Vite dev `AbortSignal` cancellation (`vite-dev-proxy.test.ts`).
     - **`7.A3`:** `[7, 5]` / Gate #3 `[2,2,2,2,2,2]` chunking with `Promise.allSettled` isolation, Arabic/RTL routing, `>= 10,000`-case Algebraic Containment property test, Simplex $Z$ fail-closed bounds, `Midpoint APS` replay determinism, `Day-1 Safe Default`, `ScopedSemanticNogood` hard veto, synthetic paired calibration fixture ($N_0 \ge 200$, `>= 30%` Arabic/RTL) validating monotonic quantiles & Popperian Gates #1–#7, Sybil `userId <= 5%` + `GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20`, `n_user = 19` vs `20` isolation, `REQUIREMENT_PIVOT` & `GhostHunk`/`Ctrl+Z` exclusion, `Anti-Ratchet` decay, and Silent Auxiliary Telemetry non-interference.
     - **`7.A4`:** 5-consumer `IN`-only filtering, `OVERRIDES` exclusion & pre-commit cycle guard, `Mark-Stale` & `buildProvisionalLedgerProjection` (`cutoffSurvivingIds` restoration), `ScopedSemanticNogood` subsumption / `500`-cap / vault redaction / hard veto, `reduceSearchReport` precedence, Post-`Node 2` lazy drift guard (`pendingHashRefreshes -> Node 7`, `G-02` drift routing), `36/22/20/10/7/5` formula, `Post-Order DFS EE2`, `W_base` vs `W_eff`, `0.45/0.70` (`W_eff >= 40` ambiguity guard), `v: 2` gzip checkpoints + `v: 1` compat, `maxSuperSteps = 35`, `MAX_REVALIDATION_WAVES = 4` `deferredStaleDecisionIds`, `post_settlement_viability_gate_node` (`0.85/0.80`, `proseRefSyncOnly`), and Fail-Closed `Nodes 1, 2, 3, 9`.
     - **`7.A5`:** `collectCandidatePayloads` `[chunk.stateDelta]` isolation, `streamErrored` fail-closed state, BiDi transcript, `9+1` stage `skipped` states, paginated `HITLQuestionCard` + `"Show all options"` $\mathcal{C}_{\text{out}}$-miss capture + `overrideReason`, `DecisionGraphExplorer`, `<Sidebar />` `useOptionalWorkspaceTabs()` fallback, and `formatMicroCredits` decimal accuracy.

##### 2. Task `7.B`: Author & Align Playwright E2E Journeys (`e2e/specs/`)

- **Execution Mode & Dependencies:** `[PARALLEL — Wave 7.1]`.
- **Exclusively Targeted Files:**
  - `e2e/specs/agent-transcript-stages-and-hitl-v2.spec.ts` (new)
  - `e2e/specs/decision-graph-v2-and-decimal-billing.spec.ts` (new)
  - `e2e/specs/06-ai-streaming-commit.spec.ts` (modify — align assertions with `9+1` stages and transcript surface if affected)
  - `e2e/specs/decision-graph-and-two-tier-undo.spec.ts` (modify — align assertions with `IN`-only default toggle & `v2.1.0` ledger format)
- **Exact Implementation Actions:**
  1. Exercise real browser flows under `playwright.config.ts` (`workers: 1`): live assistant transcript streaming and BiDi rendering, canonical `9+1` stage progression with `skipped` nodes on direct-response vs full-decision paths, Guarded `HITLQuestionCard` pagination + `"Show all options"` reveal + `overrideReason` submission, `DecisionGraphExplorer` (`IN`/`STALE`/`OVERRIDES`/`activeNogoods`) opened from both sidebar and `deferredStaleDecisionIds` disclosure, and fractional credit balance rendering on Dashboard & Account pages.

##### 3. Task `7.C`: Execute Full Release Gate & Archive Completed Execution Plan

- **Execution Mode & Dependencies:** `[SEQUENTIAL — Wave 7.2 | Depends on: Tasks 7.A1–7.A5, Task 7.B]`.
- **Exclusively Targeted Files:**
  - `docs/Plans/ELIXENT_EXECUTION_PLAN.md` -> move/archive to `docs/records/plans/elixent-architectural-stabilization-plan.md`
  - `docs/README.md` (modify — §1 tree, §2.6 `*(No active plans)*`, §2.7 Completed Plans entry)
- **Exact Implementation Actions:**
  1. Execute the full CI release verification matrix (`npm run lint`, `npm run audit:ci`, `npm run test:ci-gate`, `npx tsc --noEmit`, `npm run build`, `npm run test:all`, `npx playwright test`, `node scripts/verify-migrations.mjs`, and `node scripts/check-markdown-links.mjs`).
  2. Archive the completed `ELIXENT_EXECUTION_PLAN.md` under `docs/records/plans/elixent-architectural-stabilization-plan.md`, rewrite its internal relative links (`../` -> `../../`) for the deeper `docs/records/plans/` directory depth, and update inbound links plus `docs/README.md` (§1, §2.6, §2.7) before running `node scripts/check-markdown-links.mjs`.

#### Final Release Gate 7

```bash
npm run lint
npm run audit:ci
npm run test:ci-gate
npx tsc --noEmit
npm run build
npm run test:all
npx playwright test
node scripts/verify-migrations.mjs
node scripts/check-markdown-links.mjs
```
