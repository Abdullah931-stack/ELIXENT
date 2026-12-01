# ADR-010: Replay-Safe Node Boundary Topology, Dual-Toolset Discovery Consolidation, and Bounded Multi-Wave Post-Settlement Revalidation

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-010` (`ELIXENT-ADR-010`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — 9+1 Canonical Nodes (incl. Metered post_settlement_viability_gate_node), G-01..G-06 / gateAfterHitlClarification / gateGPSVG, maxSuperSteps = 35, MAX_REVALIDATION_WAVES = 4 & Fail-Closed Node Boundaries Implemented (v0.34.0)` |
| **Supersedes / Amends** | Supersedes the 14-node stage topology and `workspace_tool_node` / `confidence_classifier_node` separation in [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§1 & §3); amends `v1.1` of `ADR-010` and `../../src/core/agent/graph.ts` |
| **Governing Execution Plan** | [`ELIXENT-EXECUTION-PLAN`](../../records/plans/elixent-architectural-evolution-execution-plan.md) |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/core/agent/graph.ts`, `../../src/core/agent/state.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/nodes/orchestrator-node.ts`, `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/nodes/document-writer-node.ts`, `../../src/core/agent/nodes/direct-response-node.ts` |

## 1. Context & Problem Diagnosis

In [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§1 & §3), the legacy agent workflow was partitioned into **14 graph nodes** (`ORCHESTRATOR_NODE` through `DOCUMENT_WRITER_NODE`) across 7 linear stages. Evaluating node boundaries against the unified `Vercel AI SDK v7` gateway (`../../src/lib/ai/client.ts`), the `Elixent Native Graph Engine` ([`ADR-009`](./adr_009_native_graph_orchestration_engine.md)), and multi-wave truth maintenance ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)) reveals three structural hazards in node granularity and gate routing:

1. **Over-Fragmentation Hazard (Legacy `14` Fine-Grained Nodes):**
   - **Externalized Tool Loop (`search_agent_node` $\leftrightarrow$ `workspace_tool_node` $\rightarrow$ `search_synthesizer_node`):** `executeToolAgentGeneration` (`../../src/lib/ai/client.ts`) already executes bounded multi-step tool calls (`stopWhen: stepCountIs(6)`) with integrated key rotation and circuit-breaking, returning the complete array of `steps`, `toolCalls`, and `toolResults` in a single invocation. Maintaining a separate graph-level `workspace_tool_node` and `search_synthesizer_node` introduces redundant checkpoint writes on every tool call without adding fault isolation.
   - **Artificial Separation of Pure Math from API Scoring (`decision_scorer_node` $\rightarrow$ `confidence_classifier_node`):** `classifyDecisionConformalAPS` (`../../src/lib/jev/conformal-classifier.ts`) is a pure, deterministic `< 1ms` mathematical function with zero I/O that is already invoked inside `evaluateDecisionBatch` (`../../src/lib/jev/client.ts`). Isolating it as a standalone graph node adds an unnecessary state transition boundary.
   - **Rigid Single-Track Routing:** Requests that require only conversational answers, workspace search, or localized formatting edits should bypass assumption extraction and `System 1` scoring nodes.
2. **Under-Fragmentation Hazard (`6–7` Coarse Nodes Mixing Distinct Cost or Side-Effect Phases):**
   - Merging `assumption_extractor_node` (which invokes a metered `System 2` generative LLM) with `conflict_and_weight_gate_node` (which invokes `System 1` relational linking and enforces the `Anti-Domino Gate`) violates **Replay-Safety**: if the graph pauses at the `Anti-Domino Gate` or retries a transient `System 1` network error, the user would be billed twice for re-running `System 2` assumption extraction.
   - Similarly, merging `ledger_commit_node` (which atomically updates `decisions.ledger.json`) with `workspace_mutator_node` (which streams multi-file `System 2` Markdown edits and `Diff3` merges) violates **Side-Effect Isolation**:
     1. In `Safe Mode` ([`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md)), architectural decisions approved by the user must be committed to `decisions.ledger.json`, whereas document text edits must remain uncommitted as pending `GhostHunks`.
     2. In `Ledger-Only` or architectural Q&A turns, decisions are recorded in `decisions.ledger.json` without mutating any `.md` document.
     3. If a `System 2` streaming call fails on the third file of a five-file mutation, keeping `ledger_commit_node` as a preceding checkpoint boundary ensures the resolved decisions in `decisions.ledger.json` are already durably saved and are never recomputed upon retry.
3. **Multi-Wave Dependent Revalidation & Premature Settlement Hazard (baseline Single-Pass Routing):**
   - In the baseline 9-node topology (`../../src/core/agent/graph.ts`), `Node 5` (`jev_conformal_scorer_node`) and `Node 6` (`hitl_clarification_node`) route directly to `Node 7` (`ledger_commit_node`).
   - When an existing parent decision $P$ is updated or superseded ($P_{\text{old}} \rightarrow P_{\text{new}}$), dependent child decisions ($C_1, C_2, \dots$) marked `STALE` under [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) (`Elixent HTMS`) must be evaluated against the settled $P_{\text{new}}$ *before* `Node 7` executes its single atomic commit to `decisions.ledger.json` (preserving optimistic concurrency control, zero-knowledge vault commit semantics per [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), and turn-level undo per [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md)).
   - Routing every `STALE` dependent unconditionally back through `Node 3` (`System 2`) and `Node 5` (`System 1`) wastes model calls when the child decision remains semantically valid under $P_{\text{new}}$, whereas allowing unrestricted `REGENERATE_OPTION_SPACE` transitions without a per-decision turn cap risks unbounded `Node 3` $\leftrightarrow$ `Node 5` cycles. Furthermore, mixed-batch outputs from `Node 5` require a strict deterministic priority order in `G-05` so evidence-gap searches, option-space regenerations, HITL interrupts, and post-settlement revalidation compose cleanly.

## 2. Accepted Decision & Architectural Contract

We establish the **Replay-Safe Boundary Principle**: *A graph node boundary is placed if and only if a stage transitions across (a) an independent metered model tier (`System 2` vs. `System 1`), (b) a human/financial interrupt boundary (`HITL`), (c) a bounded post-settlement dependent revalidation gate, or (d) an irreversible storage mutation boundary (`decisions.ledger.json` commit vs. multi-file `.md` mutation).*

Building on the implemented **9 Replay-Safe Canonical Nodes** in `../../src/core/agent/graph.ts` (`maxSuperSteps = 25`), introduces a metered **`post_settlement_viability_gate_node` `(Planned / New)`** placed after `Node 5 / Node 6` and before `Node 7`'s single atomic commit, governed by **6 Deterministic State-Predicate Routing Gates (`G-01` .. `G-06`)** plus the post-settlement routing gate and coordinated with [`ADR-009`](./adr_009_native_graph_orchestration_engine.md) (`maxSuperSteps = 35` `(Planned / New)`).

```mermaid
flowchart TD
    START(["User Request + RuntimeContext"]) --> N1["1. intent_and_scope_router_node<br/>(Classify Intent, Load Tree & Ledger Index)"]
    N1 --> G1{"G-01: Intent & Scope Gate"}

    G1 -- "CHAT_ONLY" --> N9["9. direct_response_node<br/>(Conversational / Analytical Response)"]
    G1 -- "WORKSPACE_EXPLORE | LEDGER_QUERY | FAST_EDIT | ARCH_MOD | FILE_MUTATION" --> N2["2. search_discovery_node<br/>(executeToolAgentGeneration: 4 Doc Tools + 4 Ledger Graph Tools<br/>+ Deterministic SearchReport + Post-Node-2 Lazy Drift Check [ADR-019])"]

    N2 --> G2{"G-02: Post-Discovery Gate"}
    G2 -- "Read-Only / Ledger Query" --> N9
    G2 -- "Fast Local Edit (0 Architectural Impact)" --> N8["8. workspace_mutator_node<br/>(System 2 Generative Edit + 3-Way AST Merge + File Create/Delete)"]
    G2 -- "searchLoopOrigin == G05_VACUUM (Planned / New)" --> N5["5. jev_conformal_scorer_node<br/>(SystemOneProvider + Conformal APS Triage + Post-Hoc Rationale)"]
    G2 -- "Architectural / Multi-Section Impact" --> N3["3. assumption_extractor_node<br/>(System 2 Structured Extraction: Assumptions + Neutral Options)"]

    N3 --> G3{"G-03: Extraction Gate"}
    G3 -- "0 Assumptions & 0 Invalidations" --> N8
    G3 -- "bypassRelationalLinkingForStaleChild (Planned / New)" --> N5
    G3 -- "Assumptions Extracted" --> N4["4. conflict_and_weight_gate_node<br/>(System 1 Relational Linker + W(d) + Anti-Domino Mark-Stale)"]

    N4 --> G4{"G-04: Anti-Domino & Gap Gate"}
    G4 -- "Missing Context & search_loop_count < 3" --> N2
    G4 -- "All CONSTRAINED_BY_PRIOR (Planned / New)" --> N9
    G4 -- "High-Weight Override Conflict (ESCALATE_TO_HITL)" --> N6["6. hitl_clarification_node<br/>(Stateless Interrupt & Calibration Feedback)"]
    G4 -- "Ready for Probabilistic Scoring" --> N5

    N5 --> G5{"G-05: Deterministic Mixed-Batch Priority Gate"}
    G5 -- "1. Evidence Gap (TRIGGER_SEARCH_LOOP, loop < 3) (Planned / New)" --> N2
    G5 -- "2. Stale Option-Space Invalid (REGENERATE_OPTION_SPACE, <= 1/decision) (Planned / New)" --> N3
    G5 -- "3. Unresolved / Nogood Veto / Delete Approval" --> N6
    G5 -- "4. Batch Settled (Planned / New)" --> PSVG["post_settlement_viability_gate_node (Planned / New)<br/>(Provisional Projection + Metered SystemOneProvider Cutoff Gate,<br/>MAX_REVALIDATION_WAVES = 4)"]

    N6 -- "Resumed: Unscored Assumptions Remain" --> N5
    N6 -- "Resumed: All Decisions Settled (Planned / New)" --> PSVG

    PSVG --> GPSVG{"Post-Settlement Routing Gate (Planned / New)"}
    GPSVG -- "RESCORE_EXISTING_OPTIONS (selected < 0.85, space >= 0.80)" --> N5
    GPSVG -- "REGENERATE_OPTION_SPACE (space < 0.80 or p_abstain >= 0.25, cap <= 1)" --> N3
    GPSVG -- "Regeneration Cap Exceeded (> 1/decision)" --> N6
    GPSVG -- "SEMANTIC_EARLY_CUTOFF (selected >= 0.85, space >= 0.80)" --> PSVG
    GPSVG -- "No Ready STALE Children or wave >= 4" --> N7["7. ledger_commit_node<br/>(Single Atomic Commit to decisions.ledger.json + DAG Cycle Check)"]

    N7 --> G6{"G-06: Mutation Dispatch Gate"}
    G6 -- "Ledger-Only / Empty Mutation Plan" --> N9
    G6 -- "Non-Empty Mutation Plan (invalidation_map or pending_file_actions)" --> N8

    N8 --> END(["SSE Stream Complete + Settlement Flush"])
    N9 --> END
```

### 2.1. Canonical Node Inventory & Boundary Justifications

| Node ID | Metered Model / Engine Tier | Core Architectural Responsibility & Boundary Justification |
| :--- | :--- | :--- |
| **`1. intent_and_scope_router_node`** | Fast Router (`0 LLM` heuristic + lightweight classification) | Loads workspace file-tree metadata and `decisions.ledger.json` summary index into `RuntimeContext`, classifying the request across the 9 canonical input patterns (`InputIntentCategory`). |
| **`2. search_discovery_node`** | `System 2` Tool Loop (`executeToolAgentGeneration`, `maxSteps = 6`) | Executes autonomous exploration using a **Dual Toolset** (4 document inspection tools + 4 decision graph tools per [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)) and synthesizes `search_report` deterministically (`0` extra LLM calls) by pairing `toolCallId` entries in `result.steps`. Hosts the post-Node-2 lazy semantic drift check (`O(N)` `ownBodyHash` comparison per [`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md)). |
| **`3. assumption_extractor_node`** | `System 2` Structured (`executeStructuredGeneration`) | Extracts architectural assumptions, classifies `intentType`, enumerates 3–4 rhetorically neutral options (`NeutralOptionSchema`), and attaches candidate prior decisions. Enforces Fail-Closed framing (`buildFallbackNeutralOptions` restricted strictly to `NODE_ENV === "test"`, prohibiting silent `DIRECT_USER_INSTRUCTION` synthesis in production). Also serves as the bounded target for `REGENERATE_OPTION_SPACE` with $P_{\text{new}}$ injected from the provisional projection. Isolated from Node 4 so `System 2` generation is checkpointed before `System 1` network calls. |
| **`4. conflict_and_weight_gate_node`** | `System 1` Relational API + Pure `ATMS` Math | Adjudicates logical relationships, enforces the `Anti-Domino Gate` ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)), and runs `resolveATMSCascadeBFS` and `computeMinimalSectionInvalidationMap` (extended under [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) to mark parents and direct dependents `STALE` rather than evicting destructively). Routes `CONSTRAINED_BY_PRIOR` outcomes with `governing_constraints` to Node 9 for explicit user explanation. |
| **`5. jev_conformal_scorer_node`** | `System 1` Cascade (`SystemOneProvider`) + Dual-Space Conformal Triage | Evaluates open and re-queued `RESCORE_EXISTING_OPTIONS` decisions grounded in `search_report.evidenceItems` and provisional parent context, executes `triageIndependentNoul` & `triageComparativeChoice` inline in `< 1ms`, and constructs vault-redacted post-adjudication rationales ([`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md), [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)). |
| **`6. hitl_clarification_node`** | Stateless Interrupt Boundary (`0 LLM`) | Freezes execution on `unresolved_ledger`, `ESCALATE_TO_HITL` conflicts (`antidomino_*`, `cycle_*`), regeneration-cap or Wave-4 load-bearing pre-commit escalations, or file deletion approvals; handles `defer_and_reassess`, `antidomino_*`, and `cycle_*` resumptions and records purified drift observations (`calibrationStore.recordDriftObservation` & `recordAuxiliaryTelemetry`) upon resumption. |
| **`post_settlement_viability_gate_node`** | Metered `SystemOneProvider` (`withMeteredNodeGate`) + Pure Provisional Projection | Placed after `Node 5 / Node 6` and before `Node 7`. Constructs an in-memory `buildProvisionalLedgerProjection(master_ledger, scored_decisions, ledger_edges, cutoffSurvivingIds)` ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), collects ready `STALE` dependents whose direct parents are `IN` (`revalidation_wave_depth < MAX_REVALIDATION_WAVES = 4`), evaluates `selected_option_remains_valid`, `option_space_remains_viable`, and `insufficient_evidence` (`pAbstain`) in a single shared-context pass, and dispatches `SEMANTIC_EARLY_CUTOFF`, `RESCORE_EXISTING_OPTIONS`, `REGENERATE_OPTION_SPACE`, or Wave-4 `COMPLETED` + `question_queue` pre-commit `HITL` before `Node 7` executes its single atomic commit. |
| **`7. ledger_commit_node`** | Atomic Ledger Persistence (`0 LLM`) | Validates DAG acyclicity, recomputes Change Weights $W(d)$, excludes `cutoff_surviving_ids` from destructive section invalidation, and executes the **single atomic commit** (`1-shot OCC Rebase`) to `decisions.ledger.json`. Isolated from Node 8 so approved decisions persist even if multi-file `.md` streaming fails or is staged as `GhostHunks`. |
| **`8. workspace_mutator_node`** | `System 2` Streaming (`executeStreamingGeneration`) + `Diff3` AST Merge | Executes full generative Markdown authoring, section rewriting, `proseRefSyncOnly` prose alignment, `STALE`-filtered `deferredStaleDecisionIds` disclosure, or file creation/deletion across open and closed workspace files according to `permissionMode`. |
| **`9. direct_response_node`** | `System 2` Streaming (`executeStreamingGeneration`) | Consumes `streamResult.fullStream` (propagating `part.type === "error"` rather than suppressing stream errors) with guaranteed terminal SSE frame delivery and complete `usage` forwarding (`cachedInputTokens`, `reasoningTokens`, `executedModelId`) to stream analytical answers, search summaries, decision graph explanations, `STALE`-filtered `deferredStaleDecisionIds` advisories, or `CONSTRAINED_BY_PRIOR` constraint explanations when no `.md` mutation is required. |

### 2.2. Semantic Early-Cutoff & Multi-Wave Routing Contract `(Planned / New)`

Before `Node 7` (`ledger_commit_node`) persists any state to `decisions.ledger.json`, `post_settlement_viability_gate_node` executes bounded wave-by-wave revalidation (`revalidation_wave_depth < MAX_REVALIDATION_WAVES = 4`) over `projected = buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions)` ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), where settled parent decisions $P_{\text{new}}$ appear as `IN` with updated base weights $W_{\text{base}}(P_{\text{new}})$ in memory only.

1. **Ready-Child Selection:** Collect all `STALE` nodes $C$ in `projected` whose direct `DEPENDS_ON` / `REFINES` parents are all `IN` and that have not yet been evaluated in the current wave. If none exist, route immediately to `Node 7` (`ledger_commit_node`). If `revalidation_wave_depth >= MAX_REVALIDATION_WAVES` while unvisited `STALE` descendants remain in `projected`, record their IDs in `state.deferredStaleDecisionIds` `(Planned / New)` and route to `Node 7`, which forwards `deferredStaleDecisionIds` to `Node 8` / `Node 9` (for explicit user disclosure) or `HITL` per [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md).
2. **Single-Pass Viability Evaluation:** Evaluate ready `STALE` children against $P_{\text{new}}$ in `projected` using two `SystemOneProvider` primitives (`selected_option_remains_valid`, `option_space_remains_viable`) and route each child deterministically:
   - **Path A — `SEMANTIC_EARLY_CUTOFF` (`selected_option_remains_valid >= 0.85` AND `option_space_remains_viable >= 0.80`):**
     - Restore $C$ from `STALE` to `IN` in the provisional projection, append $C.\text{decisionId}$ to `state.cutoff_surviving_ids` `(Planned / New)`, and halt downward propagation to $C$'s descendants (`0` `System 2` calls, `0` `Node 5` rescoring calls).
     - `Node 7` passes `cutoff_surviving_ids` to `computeMinimalSectionInvalidationMap` so $C$'s sections are not invalidated in `Node 8`.
     - If $C.\text{affectedSections}$ prose references abstract identifiers of $P_{\text{old}}$ (`topicSlug` or `optionKey` only — never vault plaintext), mark the transient `SectionInvalidationTarget` with `proseRefSyncOnly: true` `(Planned / New)` so `Node 8` performs localized prose alignment only.
   - **Path B — `RESCORE_EXISTING_OPTIONS` (`selected_option_remains_valid < 0.85` AND `option_space_remains_viable >= 0.80`):**
     - Re-enqueue $C$ into `assumptions` while **preserving `neutralOptions` copied from `C.evaluatedAlternatives`** (strictly omitting `rationaleAndPremises` per [`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md)) and tagging `revalidationOrigin: "ATMS_STALE_RESCORE"` `(Planned / New)`.
     - Route to `Node 5` (`jev_conformal_scorer_node`) under `projected` ($W_{\text{context}}$ read from $W_{\text{base}}(P_{\text{new}})$).
   - **Path C — `REGENERATE_OPTION_SPACE` (`option_space_remains_viable < 0.80` OR `p("insufficient_evidence") >= 0.25`):**
     - Check `state.regenerated_decision_ids` `(Planned / New)` to enforce a strict cap of **`<= 1` regeneration per decision per turn**.
     - If $C.\text{decisionId}$ is already present in `regenerated_decision_ids`, escalate immediately to `Node 6` (`hitl_clarification_node`) to prevent `Node 3` $\leftrightarrow$ `Node 5` cycles.
     - Otherwise, append $C.\text{decisionId}$ to both `state.stale_regeneration_queue` `(Planned / New)` and `state.regenerated_decision_ids`, and route to `Node 3` (`assumption_extractor_node`) with $P_{\text{new}}$ from `projected` injected into the prompt context.
     - On exit from `Node 3`, `gateG03` bypasses `Node 4` via `bypassRelationalLinkingForStaleChild` `(Planned / New)` directly to `Node 5`, which scores the regenerated options and returns to `post_settlement_viability_gate_node` to evaluate deeper waves (`depth = 2..4`) prior to `Node 7`'s single atomic commit.

### 2.3. Deterministic State-Predicate Routing Gates (`G-01` .. `G-06` & `G-05` Mixed-Batch Priority)

- **`G-01` (`gateG01` in `../../src/core/agent/graph.ts`):** Routes `CHAT_ONLY` to `Node 9`; all other intents to `Node 2`.
- **`G-02` (`gateG02` in `../../src/core/agent/graph.ts`):** Routes `WORKSPACE_READ_SEARCH` and `DECISION_LEDGER_QUERY` to `Node 9`; `FAST_LOCAL_EDIT` to `Node 8`; when `searchLoopOrigin === "G05_VACUUM"` `(Planned / New)`, returns directly to `Node 5` to re-evaluate `unresolved_ledger` without re-running `Node 3` or `Node 4`; otherwise routes to `Node 3`. Post-Node-2 lazy semantic drift checks ([`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md), `(Planned / New)`) execute `O(N)` `ownBodyHash` comparison before `G-02` dispatches.
- **`G-03` (`gateG03` in `../../src/core/agent/graph.ts`):** Routes zero-assumption / empty-invalidation turns to `Node 8`; when `bypassRelationalLinkingForStaleChild` `(Planned / New)` is set for `stale_regeneration_queue` children, bypasses `Node 4` directly to `Node 5`; otherwise routes to `Node 4`.
- **`G-04` (`gateG04` in `../../src/core/agent/graph.ts`):** Routes `question_queue !== null` (`ESCALATE_TO_HITL`) to `Node 6`; evidence gaps with `search_loop_count < 3` to `Node 2`; when all extracted assumptions evaluate to `CONSTRAINED_BY_PRIOR` with no remaining permitted assumptions or pending mutations `(Planned / New)`, routes to `Node 9` (`direct_response_node`) carrying `governing_constraints` for explicit user explanation; otherwise to `Node 5`.
- **`G-05` (`gateG05` in `../../src/core/agent/graph.ts` — Deterministic Mixed-Batch Priority `(Planned / New)`):** When a single `Node 5` batch produces heterogeneous triage outcomes ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)), `gateG05` evaluates predicates in strict deterministic order:
  1. **`Node 2` (`search_discovery_node`):** `TRIGGER_SEARCH_LOOP` when evidence gaps remain and `search_loop_count < 3` (preserving already-settled batch items via `reduceScoredDecisions` `(Planned / New)`).
  2. **`Node 3` (`assumption_extractor_node`):** `REGENERATE_OPTION_SPACE` when `stale_regeneration_queue.length > 0` (for `ATMS_STALE_RESCORE` items hitting option-space invalidity or vacuum, capped at `<= 1` per decision via `regenerated_decision_ids`).
  3. **`Node 6` (`hitl_clarification_node`):** `unresolved_ledger.length > 0`, active `ScopedSemanticNogood` ([`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), `(Planned / New)`) veto, or unapproved `DELETE_FILE` in `safe`/`semi_auto` modes.
  4. **`post_settlement_viability_gate_node` `(Planned / New)`:** All batch items settled; enter bounded multi-wave dependent revalidation before `Node 7`. *(In the implemented baseline baseline, `gateG05` routes directly to `Node 7`.)*
- **`gateAfterHitlClarification` (`../../src/core/agent/graph.ts`):** Upon HITL resumption, if unconstrained assumptions remain without corresponding entries in `scored_decisions` (compared by decision ID `(Planned / New)` rather than `scored_decisions.length === 0`), routes to `Node 5`; otherwise routes to `post_settlement_viability_gate_node` `(Planned / New)` (or `Node 7` in the baseline).
- **`G-06` (`gateG06` in `../../src/core/agent/graph.ts`):** Routes ledger-only or zero-mutation turns (`Object.keys(invalidation_map).length === 0 && pending_file_actions.length === 0`) to `Node 9`; otherwise to `Node 8` `(Planned / New)`. This conditional edge guard invariant guarantees `Node 8` receives only non-empty mutation plans (`invalidation_map` or `pending_file_actions` non-empty) along the `Node 7 -> G-06 -> Node 8` path, regardless of `user_request.targetFileIds` (whereas `G-02 -> Node 8` for `FAST_LOCAL_EDIT` and `G-03 -> Node 8` for zero-assumption turns bypass `Node 7`).

Detailed state-predicate schemas and channel reducers are specified in [`SRS-01`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) (§3).

### 2.4. Fail-Closed Node Error-Boundary & Framing Contracts `(Planned / New)`

To preserve metering integrity, epistemic neutrality, and deterministic SSE error delivery across all node boundaries:

1. **Operational Error-Boundary Fail-Closed Contract (`Nodes 1, 2, 3, 9`):**
   - `Nodes 1, 2, 3, 9` must propagate operational provider errors (`HTTP 503`, `HTTP 429`, `CircuitBreakerOpenError`, `AllKeysExhaustedError`) and `AbortError` upward rather than swallowing them into static strings, regex heuristics, or fallback discovery payloads.
   - Deterministic or offline fallback paths are restricted strictly to isolated test execution (`NODE_ENV === "test"`).
   - Propagating operational errors ensures metered nodes wrapped in `withMeteredNodeGate` (`Nodes 2, 3, 5, 8, 9`, and `post_settlement_viability_gate_node`) abort metering settlement and issue an automatic credit refund, while the SSE stream route (`POST /api/agent/stream`) surfaces a terminal `event: error` SSE frame to the client.
2. **`Node 9` (`direct_response_node`) Stream & Terminal SSE Contract:**
   - `Node 9` consumes `streamResult.fullStream` (handling `part.type === "text-delta"` and rethrowing on `part.type === "error"`) rather than `textStream`, ensuring asynchronous stream errors are never suppressed.
   - `Node 9` guarantees terminal SSE frame delivery for the finalized assistant message when no preceding incremental chunks were emitted.
3. **`Node 3` Fail-Closed Framing & `Node 4 -> Node 9` `CONSTRAINED_BY_PRIOR` Routing:**
   - `Node 3` (`assumption_extractor_node`) restricts `buildFallbackNeutralOptions` strictly to `NODE_ENV === "test"` and prohibits silent synthesis of `DIRECT_USER_INSTRUCTION` assumptions in production when `System 2` structured extraction fails or returns empty.
   - When `Node 4` (`conflict_and_weight_gate_node`) evaluates all extracted user assumptions as `CONSTRAINED_BY_PRIOR` (with no `ESCALATE_TO_HITL` questions or permitted mutations), `G-04` routes the turn to `Node 9` (`direct_response_node`) with `governing_constraints` populated so the user receives an explicit explanation of the governing prior architectural constraints.

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the node granularity and post-settlement gate topology (`Ceteris Paribus`), all alternatives are evaluated while holding the orchestration runtime engine ([`ADR-009`](./adr_009_native_graph_orchestration_engine.md)), workspace inspection and ledger tools ([`ADR-011`](./adr_011_multi_workspace_data_isolation_model.md), [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)), and mathematical scoring/weight algorithms ([`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md), [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)) strictly constant:

1. **Alternative 1: Retaining the Legacy 14-Node Fine-Grained Topology (`workspace_tool_node` + `search_synthesizer_node` + `confidence_classifier_node` as Separate Graph Nodes)**
   - *Rejection Rationale:* Creates redundant checkpoint writes on every tool hop and synchronous math step. Because `executeToolAgentGeneration` (`../../src/lib/ai/client.ts`) natively encapsulates the tool loop and `classifyDecisionConformalAPS` (`../../src/lib/jev/conformal-classifier.ts`) is a synchronous in-memory classifier already invoked inside `evaluateDecisionBatch`, separating them into standalone graph nodes adds serialization latency without providing replay-safety benefits.
2. **Alternative 2: Over-Consolidated 6-to-7 Node Topology (Merging `assumption_extractor_node` with `conflict_and_weight_gate_node`, or Merging `ledger_commit_node` with `workspace_mutator_node`)**
   - *Rejection Rationale:* Directly violates **Replay-Safety** and **Side-Effect Isolation**. Merging `ledger_commit_node` with `workspace_mutator_node` means a streaming failure during multi-file `.md` generation loses or re-runs `decisions.ledger.json` commits, and conflates committed decision state with uncommitted `Safe Mode` document `GhostHunks`.
3. **Alternative 3: Unconditional Post-Settlement Re-Scoring Without Semantic Early-Cutoff or Wave/Regeneration Bounds**
   - *Rejection Rationale:* Re-running `Node 3` and `Node 5` for every transitively dependent `STALE` child incurs `100%` re-evaluation cost even when the child's selected option remains valid under $P_{\text{new}}$, triggers unnecessary Markdown section rewrites, and lacks a per-decision regeneration cap (`regenerated_decision_ids <= 1`) or wave bound (`MAX_REVALIDATION_WAVES = 4`) to prevent cyclic `Node 3` $\leftrightarrow$ `Node 5` loops.
4. **Alternative 4 (Accepted): 9 Replay-Safe Canonical Nodes + Metered `post_settlement_viability_gate_node` **
   - *Selection Rationale:* Preserves strict checkpoint boundaries across model tiers, HITL interrupts, and `Node 7`'s single atomic commit while introducing a bounded (`MAX_REVALIDATION_WAVES = 4`, `maxSuperSteps = 35`), metered pre-commit viability gate that achieves `SEMANTIC_EARLY_CUTOFF` without `System 2` overhead, protects `Node 5` from `Node 3` framing bias ([`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md)), and enforces deterministic `G-05` mixed-batch routing.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Node Granularity & Gate Topology) | Accepted Solution (`9 Canonical Nodes + Post-Settlement Gate`) | Previous Baseline (`9 Canonical Nodes, Single-Pass`) | Alternative 1 (`14 Fine-Grained Nodes`) | Alternative 2 (`6–7 Coarse Phase-Mixing Nodes`) | Alternative 3 (`Unbounded Re-Scoring Without Cutoff`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Replay-Safety on Partial Failure / Interrupt** | $100\%$ (Every LLM/API tier, cutoff gate, and storage side-effect has an isolated checkpoint) | $100\%$ | $100\%$ | Compromised | $100\%$ |
| **Single Atomic Commit Integrity (`Node 7`)** | Preserved across multi-wave dependent revalidation (`OCC`, [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md)) | Preserved (single wave only) | Preserved (single wave only) | Compromised | Preserved |
| **Simulated Revalidation Call Savings (15-Node Depth-4 Graph)** | **`40.0%–93.3%`** *(simulated benchmark results: `40.0%` when one branch changes and sibling holds; `93.3%` when root holds semantically)* | N/A (single pass) | N/A (single pass) | N/A | `0.0%` (`15/15` nodes re-evaluated) |
| **Loop & Step-Budget Safety** | Bounded (`MAX_REVALIDATION_WAVES = 4`, `<= 1` regen/decision, `maxSuperSteps = 35`) | Bounded (`maxSuperSteps = 25`) | Bounded | Bounded | Unbounded (`Node 3 <-> Node 5` cycle risk) |
| **Fast-Path Latency for Non-Architectural Prompts** | $2$ nodes (`Node 1 -> Node 9` or `Node 1 -> Node 2 -> Node 8`) | $2$ nodes | Forced through linear stages | $2\text{–}3$ nodes | $2$ nodes |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Cuts per-turn checkpoint overhead relative to the legacy 14-node topology, preserves `Node 7` as the sole atomic persistence boundary across multi-wave revalidation, enables `40.0%–93.3%` simulated evaluation-call savings on 15-node depth-4 dependency graphs via `SEMANTIC_EARLY_CUTOFF`, and prevents `Node 3` $\leftrightarrow$ `Node 5` oscillation via `regenerated_decision_ids <= 1`.
- **Negative / Operational Trade-off:** Requires raising `maxSuperSteps` from `25` to `35` `(Planned / New)` in `../../src/core/agent/graph.ts`, adding cycle-scoped state channels (`cutoff_surviving_ids`, `stale_regeneration_queue`, `regenerated_decision_ids`, `deferredStaleDecisionIds`, `revalidation_wave_depth`, `searchLoopOrigin` `(Planned / New)`) in `../../src/core/agent/state.ts` and `../../src/core/agent/reducers.ts`, and coordinating provisional in-memory ledger projection before `Node 7`.

### 5.2. Prior-ADR Conflict Reconciliation
- **[`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§1 & §3):** Replace the 14-node diagram and stage definitions with the 9 Replay-Safe Canonical Nodes, `post_settlement_viability_gate_node` `(Planned / New)`, and deterministic `G-01..G-06` + post-settlement routing gates.
- **[`ADR-003`](../01_architecture_vision_and_adrs.md) (§3.3):** Extended so the `search_discovery_node` inspection contract includes both the 4 `IWorkspaceProvider` document tools and the 4 `decisions.ledger.json` graph traversal tools defined in [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md).
- **[`ADR-009`](./adr_009_native_graph_orchestration_engine.md) (§2):** Coordinate `maxSuperSteps` from `25` to `35` `(Planned / New)` to accommodate `MAX_REVALIDATION_WAVES = 4` and `G-05` mixed-batch routing without premature super-step exhaustion.
- **[`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md) (§2):** `RESCORE_EXISTING_OPTIONS` preserves `neutralOptions` from `C.evaluatedAlternatives` without `rationaleAndPremises`, maintaining strict epistemic neutrality on re-evaluated dependents.
- **[`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) (`Elixent HTMS`), [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) (`ScopedSemanticNogood`), [`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md), and [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md):** `post_settlement_viability_gate_node` consumes [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)'s `buildProvisionalLedgerProjection` and `IN|STALE|OUT|SUPERSEDED` lifecycle before `Node 7`'s atomic commit; `Node 2` integrates [`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md)'s post-discovery `O(N)` lazy semantic drift check ahead of `G-02`; and `G-05` enforces [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)'s deterministic mixed-batch priority (`Node 2 -> Node 3 -> Node 6 -> Post-Settlement Gate`) including [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)'s `ScopedSemanticNogood` Hard Veto escalation.

### 5.3. Migration Trigger (When to Revisit)
- Split `workspace_mutator_node` (Node 8) into a coordinator node and parallel per-file worker sub-nodes if and only if average single-turn architectural mutations routinely exceed $10$ distinct `.md` files in a single turn, warranting parallel per-file checkpointing.
- Revisit `MAX_REVALIDATION_WAVES = 4` and `maxSuperSteps = 35` if empirical production traces across $\ge 200$ multi-wave turns show $> 5\%$ of turns reaching wave depth $4$ with unresolved `STALE` descendants remaining.
