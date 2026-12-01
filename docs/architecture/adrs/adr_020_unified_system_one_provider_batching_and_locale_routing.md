# ADR-020: Unified `SystemOneProvider` Abstraction, Shared-State Batching, and Locale-Aware Model Routing

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-020` (`ELIXENT-ADR-020`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — Phase 4 Core Implemented (v0.33.0: SystemOneProvider, Locale Routing, Chunker, Lazy Consumption Packers & Multi-Model Cost in src/lib/jev/client.ts; calibrationPriors Retired in models.config.json); Phase 5 Node 2/4/5/PSVG Wiring & Clean-Cut Removal of @deprecated Facades Implemented (v0.34.0)` |
| **Supersedes / Amends** | Amends [`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2 Two-Tier Cascade), [`ADR-004`](../01_architecture_vision_and_adrs.md) (§3.4 single-model node metering), [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md), and [`SRS-04`](../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md) (`System 1` registry & `derivation.ts`) |
| **Companion ADRs** | [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) · [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) · [`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md) · [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) · [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) |
| **Governing Execution Plan** | `ELIXENT-EXECUTION-PLAN` |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) · [`SRS-04: Multi-Provider AI Gateway, Cost Estimation & Credit Wallet Metering`](../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md) |
| **Affected Repository Scope** | `../../src/lib/jev/client.ts`, `../../src/config/models.config.json`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/lib/metering/node-gate.ts`, `../../src/lib/metering/derivation.ts`, `../../src/core/agent/engine/runner.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts` |

## 1. Context & Problem Diagnosis

In [`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2), `System 1` decision scoring was coupled to a fixed Two-Tier Cascade in `../../src/lib/jev/client.ts` (`TIER1_DEFAULT_MODEL = "typesafe/jev-1.13"` paired with mandatory `TIER2_THINKING_MODEL = "fastino/glide"`), while relational adjudication (`evaluateRelationalLinksBatch`) targeted a separate `/relational-adjudication` endpoint. Extending the agent across multi-wave truth maintenance ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), post-discovery semantic drift checks ([`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md)), Arabic/RTL workspaces, and modern single-pass `$0`-output decision models (`google/gemini-decision-1`, `fastino/glide` `GLiDE-27B v1.2`, and fine-tuned open models) exposes four architectural limitations:

1. **Hardcoded Two-Tier Coupling & Cold-Start Escalation Deadlock:**
   - Requiring a distinct `TIER2_THINKING_MODEL` (`fastino/glide`) prevents single-provider deployments (such as `google/gemini-decision-1` or a self-hosted open model) from serving both Pass 1 and Pass 2 without an external Tier-2 dependency. Conversely, when `tier2ModelId` is absent or uncalibrated, mandatory Tier-2 escalation creates a cold-start deadlock.
2. **Locale Blindness in Default `System 1` Routing:**
   - ELIXENT supports Arabic/RTL workspace documents and extracted evidence, yet default `System 1` routing directs all workspaces to `English-first` decision models (`typesafe/jev-1.13` / `1.14`). Without runtime locale-aware routing to a multilingual decision model and locale-stratified calibration ([`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md)), Arabic/RTL workspaces risk calibration parity degradation and elevated abstention rates.
3. **Unbounded Batch Sizing & Lack of Chunk-Level Fault Isolation:**
   - `createCanonicalDecisionBatchSchema` (`../../src/core/agent/schemas/decision-schemas.ts`) permits up to `12` decisions per batch (`max(12)`; `QuestionQueueSchema` is expanded from `.max(5)` to `.max(12)` as `(Planned / New)` in [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) §2.6). Because each decision packs `10–11` auxiliary and scoring questions, `12` decisions can generate `120–132` questions in a single request, exceeding a deterministic `<= 80` questions/request budget and risking latency spikes (`P95 > 500 ms`) or calibration degradation (`ECE` drift). Furthermore, issuing a single monolithic batch without chunk-level isolation causes a transient transport error on one chunk to fail the entire batch rather than isolating only the affected chunk to `HITL`.
4. **Registry & Metering Misalignment for Single-Pass `$0`-Output Models:**
   - `../../src/config/models.config.json` does not yet register `google/gemini-decision-1`, classifies `fastino/glide` as `DISCRETE_THINKING` (`V: 85`, `creditsPer1kInput: 0.25`, `creditsPer1kOutput: 0.80`) rather than `SINGLE_PASS_DECISION` (`V: 0`, `$0` output, `$0.15/1M` input vendor rate), and lists `typesafe/jev-1.13` at `creditsPer1kInput: 0.15` rather than its `$0.042/1M` input vendor rate. Additionally, `ModelRegistryEntry.creditsPer1kCacheRead` (`../../src/lib/metering/derivation.ts`) is typed as `number` rather than `number | null` for providers without `Context Caching` (`google/gemini-decision-1`), and `withMeteredNodeGate` (`../../src/lib/metering/node-gate.ts`) must account for `search_report + master_ledger` input tokens, `ctx.currentStepIndex`-bound `stepAttempt`, and multi-model `actualTotalCostMicro` when both `primaryModelId` and `tier2ModelId` execute within a single node.

## 2. Accepted Decision & Architectural Contract

We adopt a unified, model-agnostic **`SystemOneProvider` `(Planned / New)`** abstraction in `../../src/lib/jev/client.ts` shared across `Node 4` (`conflict_and_weight_gate_node`), `Node 5` (`jev_conformal_scorer_node`), and `post_settlement_viability_gate_node` ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), paired with **runtime locale-aware default routing**, **deterministic shared-state batching and chunk isolation**, and **7-predicate `$0`-output `Lazy Consumption`**.

```mermaid
flowchart TD
    CALLERS["Callers: Node 4 (Relational) · Node 5 (Decision Scoring) · Post-Settlement Gate (Viability)"] --> ROUTER["Locale-Aware Model Router (Planned / New)<br/>Arabic/RTL Workspace/Evidence Content -> google/gemini-decision-1<br/>Default -> primaryModelId (optional tier2ModelId?: string | null)"]
    ROUTER --> TRIM["Token Budget Trimmer & Production Guard<br/>Trim workspaceEvidence to provider window (32K / 40K / 262K)<br/>Isolate mock fallback strictly to NODE_ENV === 'test'"]
    TRIM --> CHUNK["Deterministic Batch Chunker (Planned / New)<br/>Cap: <= 80 Qs/req (<= 7 decisions) | Degraded: <= 25 Qs (<= 2 decisions)<br/>Pack single-pass $0-output predicates (Lazy Consumption)"]
    CHUNK --> EXEC["Promise.allSettled (concurrency <= 3)<br/>Pass 2 targetModelId = tier2ModelId ?? primaryModelId"]
    EXEC -- "Chunk Succeeded" --> METER["withMeteredNodeGate (ADR-004)<br/>Aggregate primaryModelId + tier2ModelId -> actualTotalCostMicro"]
    EXEC -- "Chunk Failed / Malformed" --> FAIL["Chunk-Level Fail-Closed -> HITL<br/>(Successful chunks preserved; zero optimistic defaults)"]
```

### 2.1. Model-Agnostic `SystemOneProvider` & Optional `tier2ModelId` `(Planned / New)`

`SystemOneProvider` (`../../src/lib/jev/client.ts`) decouples `System 1` primitives (`noul`, `choice`, `score`) from hardcoded vendor endpoints and mandatory Tier-2 escalation:

```typescript
export interface SystemOneProviderConfig {
  readonly primaryModelId: string;
  readonly tier2ModelId?: string | null; // Optional; Pass 2 resolves targetModelId = tier2ModelId ?? primaryModelId
  readonly locale?: "ar" | "en" | "mixed";
  readonly maxQuestionsPerRequest?: number; // Default 80; reducible to 25 under P95 > 500 ms or ECE drift
  readonly maxConcurrency?: number; // Capped at <= 3
}
```

- **Elimination of Cold-Start Tier-2 Deadlocks:** Comparative Pass-2 evaluation (`triageComparativeChoice`, [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)) targets `targetModelId = config.tier2ModelId ?? config.primaryModelId`. When `tier2ModelId` is omitted or `null`, Pass 2 executes directly on `primaryModelId` with the constrained candidate set $\mathcal{C}_{\text{out}} \cup \{\text{"equally\_viable\_user\_preference"}\}$.
- **Supported Provider Profiles & `models.config.json` Alignment `(Planned / New)`:**

| Provider / Model | Context Window | Vendor Rate & `models.config.json` Alignment | Typical Latency / Calibration Profile (Qualified Benchmark) | Role & Operational Constraints in ELIXENT |
| :--- | :--- | :--- | :--- | :--- |
| **`google/gemini-decision-1`** `(Planned / New)` | `262,144` tokens (`256K`) | `$0.10 / 1M` input, **`$0`** output; register as `SINGLE_PASS_DECISION`, `V: 0`, `creditsPer1kCacheRead: null`, `creditsPer1kOutput: 0` | `150–250 ms` typical latency, `ECE = 0.0250` (published vendor benchmark up to `100` questions; up to `1,000` independent questions/pass) | **Primary near-term default**, mandatory default for Arabic/RTL workspaces (`noul ∈ [0.01, 0.99]`, multilingual/multimodal). Lacks `Context Caching`, `Batch API`, and EU data residency. |
| **Fine-Tuned Open Models** `(Planned / New)` | Host-dependent | Fixed hosting cost (`$0` per-token output) | `< 150 ms` projected latency target (self-hosted/cloud target) | **Long-term strategic target** behind the same `SystemOneProvider` interface. |
| **`typesafe/jev-1.13` / `1.14`** | `32K` state (`64K` total) | `$0.042 / 1M` input, **`$0`** output; align `creditsPer1kInput` in `models.config.json` from `0.15` to match `$0.042/1M` vendor rate (`SINGLE_PASS_DECISION`, `creditsPer1kOutput: 0`) | `70–500 ms` typical latency (published vendor benchmark) | Interim `English-first` provider; `noul` omits `confidence` and exhibits cross-primitive `Jaggedness` against `choice`. |
| **`fastino/glide` (`GLiDE-27B v1.2`)** | `40K` tokens | `$0.15 / 1M` input, **`$0`** output; update `models.config.json` from `DISCRETE_THINKING` (`V: 85`, `creditsPer1kInput: 0.25`, `creditsPer1kOutput: 0.80`) to `SINGLE_PASS_DECISION`, `V: 0`, `$0.15/1M`-aligned `creditsPer1kInput`, `creditsPer1kOutput: 0` | `92.9–112 ms` typical latency, `ECE = 2.0–2.1%` (published evaluation benchmark) | Optional `tier2ModelId` for English comparative escalation. |

- **Token Budget Trimming & Production Fail-Closed Invariants `(Planned / New)`:**
  - `workspaceEvidence` excerpts are trimmed to fit the active provider's context budget (`32K` for `Jev`, `40K` for `GLiDE-27B`, `262K` for `google/gemini-decision-1`).
  - Deterministic mock generators (`generateMockEvaluation` and the `evaluateRelationalLinksBatch` offline fallback in `../../src/lib/jev/client.ts`) are restricted strictly to `process.env.NODE_ENV === "test"`; missing API credentials in non-test environments fail closed to `HITL`.
  - Missing or malformed per-item fields in provider responses never fall back to optimistic defaults (`evidenceGrounding = 0.8`, `couplingLevel = 0.5`, `rollbackCost = 0.5`) — any affected decision fails closed to `HITL`, and `JevApiError.responseBody` is sanitized before logging.

### 2.2. Locale-Aware Default Routing (`Arabic / RTL` Workspaces) `(Planned / New)`

- **Runtime Workspace/Evidence Locale Detection:** When runtime inspection of workspace content or extracted `workspaceEvidence` detects Arabic/RTL script (`[\u0600-\u06FF]` range), `SystemOneProvider` routes by default to multilingual `google/gemini-decision-1` rather than `English-first` models (`typesafe/jev-1.13` / `1.14`).
- **Coordination with `ADR-022` Calibration & Gate #6:**
  - Offline calibration sets ($N_0 \ge 200$ and conditional Pass-2 $N_{0,\text{pass2}} \ge 200$) MUST include **`>= 30%` Arabic/RTL workspaces** ([`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md)).
  - Under **Gate #6 (Multilingual Parity)** in [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md), if cross-locale quantile divergence $|\Delta \hat{q}^+|$ or $|\Delta \hat{q}^-|$ between Arabic and English workspaces exceeds **`0.05`** (`|Δq̂| > 0.05`) on a given model, offline calibration tables MUST be partitioned into `Per-Model, Per-Locale` tables or Arabic/RTL routing MUST be restricted exclusively to `google/gemini-decision-1`.

### 2.3. Shared-State Batching, Deterministic Chunking & 7-Predicate `Lazy Consumption` `(Planned / New)`

Because single-pass `System 1` models classify each question at `$0` output-token cost and amortize shared workspace context across questions in a single forward pass, `SystemOneProvider` packs auxiliary predicates alongside primary scoring and relational questions:

1. **Deterministic Batch Cap & Adaptive Degraded Cap:**
   - **Nominal Cap:** **`<= 80` questions per request**, enforced exclusively inside `SystemOneProvider`'s deterministic chunker as **`<= 7` decisions per request** in `Node 5` (`7 × 11 = 77 <= 80` at `10–11` questions/decision). `createCanonicalDecisionBatchSchema` (`../../src/core/agent/schemas/decision-schemas.ts`) **remains `max(12)`** (matching the `(Planned / New)` `QuestionQueueSchema.max(12)` expansion in [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)) so `8–12`-decision turns pass Zod validation and are split automatically into `<= 7`-decision chunks by `SystemOneProvider`. In `Node 4`, relational candidate pairs (`RelationalLinkPairInputSchema`, bounded per assumption by `maxCandidatesPerAssumption = 6` per [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)) are batched under the same `<= 80` questions/request cap.
   - **Degraded Cap (Runtime Latency / Calibration Trigger):** Automatically reducible inside `SystemOneProvider` to **`<= 25` questions per request** (`<= 2` decisions per request in `Node 5`, `2 × 11 = 22 <= 25`) if observed runtime latency exceeds **`P95 > 500 ms`** or empirical **`ECE` degrades past `40` questions/request**.
2. **Deterministic Chunking & Chunk-Level Isolation (`Promise.allSettled`, `concurrency <= 3`):**
   - Batches exceeding the active per-request cap are deterministically partitioned into ordered chunks and executed via **`Promise.allSettled`** with **`concurrency <= 3`**.
   - If a chunk rejects or returns malformed output, only the decisions or pairs in that failed chunk fail closed to **`HITL`**; all fulfilled chunks are preserved without discarding valid evaluations.
3. **Single-Pass `$0`-Output Auxiliary Predicate Packing (`Lazy Consumption`):**
   - **In `Node 5` (`10–11` questions/decision):**
     - `option_k_viable` (`noul` $\times M$, $M \in \{3, 4\}$) — always read; shared context is tokenized once rather than $M$ times.
     - `comparative_winner` (`choice` $\times 1$) — enforces `Cross-Primitive Agreement` ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)); ignored programmatically on epistemic vacuum.
     - `insufficient_evidence` (`noul` $\times 1$) — emits $p_{\text{abstain}} \in [0, 1]$ for `ADR-021` Pass-1 vacuum & joint grounding gates (`p_abstain >= 0.25` and `(1 - p_abstain) * g_eff < 0.50`) and `ADR-010` (`p("insufficient_evidence") >= 0.25`) at `$0` output cost (`~0.5%` marginal input tokens).
     - `requires_user_preference` (`noul` $\times 1$) — lazy-read only on `UNRESOLVED` to distinguish `TRIGGER_SEARCH_LOOP` from `ESCALATE_HITL_PREFERENCE`.
     - `has_conflicting_workspace_evidence` (`noul` $\times 1$) — blocks blind `APPROVE_DIRECT` when `>= 0.65`.
     - `coupling_level`, `rollback_cost`, `evidence_grounding` (`score` $\times 3$) — supplies continuous structural/grounding scores plus `score.confidence` at `$0` additional output cost. Because `google/gemini-decision-1` `score` primitives return values on `[0, K - 1]`, `coupling_level` and `rollback_cost` use `[0, 2]` ($K = 3$), while the `SystemOneProvider` adapter explicitly normalizes `evidence_grounding` over its $K$-level rubric (e.g., $K = 5$ on `[0, 4]`) via $g(x) = \text{clamp}_{[0, 1]}(\text{raw\_score} / (K - 1))$ so downstream [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) and [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) always receive $g(x) \in [0, 1]$.
   - **Across `Node 4` & `post_settlement_viability_gate_node` (`7` shared-context predicates via `Lazy Consumption`):**

| Predicate | Primitive | Purpose | `Lazy Consumption` Read Condition |
| :--- | :---: | :--- | :--- |
| **1. `relation_type`** | `choice` | Classifies `INDEPENDENT \| DEPENDS_ON \| REOPENS_OR_OVERRIDES \| REFINES` + `confidence`. | Always read for every `RelationalLinkPairInputSchema` pair in `Node 4`. |
| **2. `is_irreconcilable_contradiction`** | `noul` | Distinguishes preference shift from logical incompatibility (`ScopedSemanticNogood` guard). | Read only on conflicting decisions or `REOPENS_OR_OVERRIDES`; ignored on `INDEPENDENT`. |
| **3. `is_hard_prerequisite`** | `noul` | Sets `edgeStrength` (`HARD_PREREQUISITE` vs. `SOFT_ALIGNMENT`) for `ADR-014` `EE2`. | Read only on `DEPENDS_ON` or `REFINES`; ignored on `INDEPENDENT`. |
| **4. `section_edit_invalidates_decision`** | `noul` | Semantic drift check ([`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md)) distinguishing cosmetic edits from semantic drift. | Appended and read only for closed-file decisions whose `ownBodyHash` changed. |
| **5. `is_explicit_user_override_request`** | `noul` | Dual safety check on `intentType` in the `Anti-Domino Gate` ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)). | Read only on `REOPENS_OR_OVERRIDES`. |
| **6. `selected_option_remains_valid`** | `noul` | First `SEMANTIC_EARLY_CUTOFF` condition (`>= 0.85`) against $P_{\text{new}}$ ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)). | Appended in `post_settlement_viability_gate_node` only for ready `STALE` children (`depth <= 4`). |
| **7. `option_space_remains_viable`** | `noul` | Frame-shift guard (`>= 0.80`) triggering `REGENERATE_OPTION_SPACE` if invalid. | Appended alongside predicate #6 in `post_settlement_viability_gate_node`. |

4. **System-1 `$0`-Output Billing & Cache-Read Metering (`withMeteredNodeGate` & `derivation.ts`) `(Planned / New)`:**
   - Every `SystemOneProvider` node (`Node 4`, `Node 5`, `post_settlement_viability_gate_node`) executes inside `withMeteredNodeGate` (`../../src/lib/metering/node-gate.ts`).
   - `pessimisticInputTokens` accounts for `search_report + master_ledger` context; `stepAttempt` binds to `ctx.currentStepIndex` (`../../src/core/agent/engine/runner.ts`); and `calculateCost` / `actualTotalCostMicro` aggregates actual token costs across both `primaryModelId` and optional `tier2ModelId` invocations within the same node execution (`$0` output-token classification).
   - `ModelRegistryEntry.creditsPer1kCacheRead` (`../../src/lib/metering/derivation.ts`) is widened to `number | null` to represent models without context caching (`google/gemini-decision-1`) without fabricating `0` cache-read rates.

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the `System 1` provider abstraction, batching, and locale-routing contract (`Ceteris Paribus`), all alternatives are evaluated while holding the `9`-node + post-settlement topology ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)), `Elixent HTMS` ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), and `Conformal APS` math ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)) constant:

1. **Alternative 1: Hardcoded `Jev 1.13` + Mandatory `GLiDE` Two-Tier Cascade (baseline Baseline)**
   - *Rejection Rationale:* Blocks single-provider deployments (`google/gemini-decision-1` or fine-tuned open models), causes cold-start Tier-2 deadlocks when `GLiDE` is unconfigured, routes Arabic/RTL workspaces to an `English-first` model, and treats `Node 4` relational adjudication as a separate, unbatched endpoint.
2. **Alternative 2: Unbounded Single-Request Batching (`max(12)` Decisions / `120–132` Questions) Without Chunk Isolation**
   - *Rejection Rationale:* Exceeds the `80`-question/request budget, risks `P95 > 500 ms` latency spikes and `ECE` degradation past `40` questions, and fails the entire decision batch on a single transient transport error.
3. **Alternative 3: Separate Sequential Requests Per Auxiliary Predicate (No `Lazy Consumption`)**
   - *Rejection Rationale:* Re-tokenizes and bills the shared `workspaceEvidence` and `governingPriorDecisions` context $7\text{–}11\times$ redundantly, multiplying input token costs (especially on providers without `Context Caching` such as `google/gemini-decision-1`) and increasing end-to-end node latency.
4. **Alternative 4 (Accepted): Model-Agnostic `SystemOneProvider` + Locale-Aware Routing + Bounded `Promise.allSettled` Chunking (`<= 80` Qs / `<= 25` Degraded) + 7-Predicate `Lazy Consumption`**
   - *Selection Rationale:* Decouples `System 1` from vendor lock-in via optional `tier2ModelId`, enforces Arabic/RTL multilingual routing aligned with `ADR-022` Gate #6, bounds latency and calibration risk via deterministic chunking (`concurrency <= 3`) with chunk-level fail-closed isolation, and amortizes shared context in a single `$0`-output pass metered accurately under `withMeteredNodeGate`.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to `System 1` Transport & Routing) | Accepted Solution (`SystemOneProvider` + Chunked `Lazy Consumption`) | Alternative 1 (Hardcoded `Jev` + Mandatory `GLiDE`) | Alternative 2 (Unbounded Batch Without Chunk Isolation) | Alternative 3 (Separate Calls Per Predicate) |
| :--- | :--- | :--- | :--- | :--- |
| **Provider & Tier Flexibility** | High (optional `tier2ModelId?: string \| null`) | Low (hardcoded `Jev` + `GLiDE`) | Moderate | Moderate |
| **Arabic / RTL Calibration Parity** | High (`google/gemini-decision-1` default + `ADR-022` Gate #6) | Low (`English-first` default) | Moderate | Moderate |
| **Latency & `ECE` Stability Under Load** | Bounded (`<= 80` Qs; adaptive `<= 25` Qs if `P95 > 500 ms`) | Unbounded | Vulnerable (`> 100` Qs/request) | High latency (serial round-trips) |
| **Fault Isolation on Partial API Failure** | Chunk-level fail-closed to `HITL` (`Promise.allSettled`) | All-or-nothing batch failure | All-or-nothing batch failure | Per-predicate failure |
| **Shared-Context Input Token Efficiency** | `1x` shared context per chunk (`$0` output) | Separate `/decisions` & `/relational-adjudication` | `1x` (but unchunked) | `7–10x` repeated context |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Enables seamless adoption of `google/gemini-decision-1` and future fine-tuned open models (`< 150 ms` projected target) without altering `Node 4`, `Node 5`, or `post_settlement_viability_gate_node` logic; protects Arabic/RTL workspaces from `English-first` miscalibration; and isolates partial transport failures at the chunk boundary.
- **Negative / Operational Trade-off:** Requires strict maintenance of `models.config.json` metadata (`SINGLE_PASS_DECISION`, `creditsPer1kOutput: 0`, `creditsPer1kCacheRead: number | null`), multi-model cost aggregation in `withMeteredNodeGate`, and runtime telemetry for `P95` latency and `ECE` past `40` questions/request to trigger the `80 -> 25` cap reduction.

### 5.2. Prior-ADR Conflict Reconciliation
- **[`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2) & [`SRS-04`](../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md):** Supersedes hardcoded `Jev` + mandatory `GLiDE` coupling with `SystemOneProvider` (`tier2ModelId?: string | null`), registers `google/gemini-decision-1`, aligns `typesafe/jev-1.13` (`$0.042/1M` input, `$0` output) and `fastino/glide` (`SINGLE_PASS_DECISION`, `$0.15/1M` input, `$0` output) in `models.config.json`, and widens `creditsPer1kCacheRead` to `number | null` `(Planned / New)`.
- **[`ADR-004`](../01_architecture_vision_and_adrs.md) (§3.4):** Extends `withMeteredNodeGate` to include `search_report + master_ledger` in `pessimisticInputTokens`, bind `stepAttempt` to `ctx.currentStepIndex`, and aggregate multi-model `actualTotalCostMicro` `(Planned / New)`.
- **[`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md):** Unifies `Node 4` (`RelationalLinkPairInputSchema` pairs bounded by `maxCandidatesPerAssumption = 6` + `5` relational/gate predicates), `Node 5` (`10–11` questions/decision, chunked `<= 7` decisions/request while keeping `createCanonicalDecisionBatchSchema.max(12)`), and `post_settlement_viability_gate_node` (`2` viability predicates) over `SystemOneProvider`.
- **[`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) & [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md):** Coordinates Pass-2 `targetModelId` resolution, `>= 30%` Arabic calibration stratification, and Gate #6 (`|Δq̂| > 0.05`) locale partitioning.

### 5.3. Migration Trigger (When to Revisit)
Revisit this batching and provider-routing contract if: (a) `google/gemini-decision-1` or an equivalent multilingual decision provider introduces native `Context Caching` or `Batch API` with EU data residency (allowing `creditsPer1kCacheRead` to be populated and relaxing single-pass context-packing constraints), or (b) self-hosted fine-tuned open models achieve `< 150 ms` `P95` latency with verified `|Δq̂| <= 0.05` Arabic/English parity in production, enabling migration away from external hosted `System 1` APIs.
