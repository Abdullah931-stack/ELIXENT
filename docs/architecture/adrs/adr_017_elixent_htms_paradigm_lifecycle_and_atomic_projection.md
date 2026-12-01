# ADR-017: Adopting `Elixent HTMS` (Monotone Horn-JTMS), Non-Destructive 4-State Lifecycle, Positive Justification Polarity, and Single Atomic Commit with In-Memory Provisional Projection

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-017` (`ELIXENT-ADR-017`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — Core Types, Mark-Stale, Provisional Projection & IN-Only Helpers Implemented in Phase 2 (v0.31.0); 29-Channel State & Reducers Implemented in Phase 3 (v0.32.0); 9+1 Canonical Nodes, PSVG & Node 7 Atomic Commit Implemented in Phase 5 (v0.34.0); DecisionGraphExplorer UI Consumer #5 & Deferred-Stale Advisory Implemented in Phase 6 (v0.35.0)` |
| **Supersedes / Amends** | Amends [`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2), destructive cascade eviction and eager ledger mutation in [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§5.2), [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md), and [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) |
| **Companion ADRs** | [`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md) · [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md) · [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) · [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) *(Planned / New)* · [`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md) *(Planned / New)* · [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)* |
| **Governing Execution Plan** | `ELIXENT-EXECUTION-PLAN` |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/atms/candidate-retriever.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`, `../../src/core/agent/nodes/document-writer-node.ts`, `../../src/core/agent/nodes/direct-response-node.ts`, `../../src/core/agent/graph.ts`, `../../src/core/agent/state.ts`, `../../src/components/agent/decision-graph-explorer.tsx` |

## 1. Context & Problem Diagnosis

Under [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) and [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md), workspace architectural decisions are persisted in `decisions.ledger.json` and traversed via `../../src/core/agent/atms/dag.ts` and `../../src/core/agent/atms/invalidation.ts`. Scaling truth maintenance for multi-turn, end-to-end encrypted (`E2EE`) Markdown authoring exposes four structural requirements:

1. **Single-Context Markdown Authoring vs. Multi-Context ATMS Label Explosion:**
   - Classical Assumption-based Truth Maintenance Systems (de Kleer, 1986) maintain exponential label environments $O(2^n)$ across simultaneous contradictory worlds. Because Markdown workspaces represent a single coherent document state and `decisions.ledger.json` is constrained by a `5 MB` (`5,120 KB`) encrypted payload ceiling ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) §5.3, `<= 3.75 MB` pre-Base64), exponential multi-environment labeling is incompatible with the storage budget—by analytical complexity projection from $O(2^n)$ label-environment growth (Provan, 1988), multi-context label expansion breaches the `5 MB` ceiling at small workspace scales ($N \approx 200$).
2. **Non-Destructive Lineage & Uniform Consumer Isolation:**
   - Destructive deletion of overridden or invalidated nodes erases historical lineage (`OVERRIDES`), prevents non-destructive `STALE` revalidation and semantic early cutoff, and leaves downstream ledger readers (`document-writer-node.ts`, `direct-response-node.ts`, `dag.ts` graph tools, `candidate-retriever.ts`, and `DecisionGraphExplorer`) without a uniform active-state isolation invariant (`lifecycleStatus === "IN"`).
3. **Monotonic Justification Polarity & Edge-Type Separation:**
   - Negative `outList` clauses in justifications permit odd-length dependency cycles (oscillating `IN`/`OUT` states), while projecting `OVERRIDES` edges into `dependsOn` / `dependedBy` conflates historical supersession with active structural dependency and invalidates superseding decisions.
4. **Atomic `Node 7` Persistence vs. Multi-Wave Child Revalidation:**
   - When a parent decision $P$ is reopened or overridden ($P_{\text{old}} \rightarrow P_{\text{new}}$), dependent children $C$ evaluated prior to final commit ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)) must observe $P_{\text{new}}$ as `IN` with its updated `changeWeight.baseTotal` ($W_{\text{base}}$). Writing intermediate settlements to PostgreSQL mid-turn would violate Optimistic Concurrency Control (`OCC`), [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md) Two-Tier Undo turn atomicity, and [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) `vault_file_commit_required` guarantees upon mid-turn abort or interruption.

## 2. Accepted Decision & Architectural Contract

We adopt **`Elixent HTMS`** *(Planned / New)* — formally a **Single-Context Monotone Horn-JTMS** paired with a **Non-Destructive 4-State Lifecycle**, **Positive-Only Justification Polarity**, and **Single Atomic Commit (`Node 7`) via In-Memory Provisional Projection**.

> **Terminological Precision (`Elixent HTMS` vs. de Kleer 1994 HTMS):** Standard Hybrid Truth Maintenance Systems (de Kleer, 1994) compute minimal label environments via Boolean Constraint Propagation (`BCP`) under a focus environment. `Elixent HTMS` intentionally omits multi-environment labels and `BCP`; its formal algorithmic identity is a **Single-Context Monotone Horn-JTMS** with transient in-memory provisional projection, bounded post-settlement revalidation ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)), scoped semantic nogoods ([`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)), and reverse-topological `AGM` weight inheritance ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)).

### 2.1. Non-Destructive 4-State Lifecycle & 5-Consumer Isolation

Every `DecisionGraphNode` (`../../src/core/agent/atms/dag.ts`) carries an explicit `lifecycleStatus: DecisionLifecycleStatus` *(Planned / New)*:

```typescript
export type DecisionLifecycleStatus = "IN" | "STALE" | "OUT" | "SUPERSEDED";
```

```mermaid
stateDiagram-v2
    [*] --> IN : Settled in Node 7 (ledger_commit_node)
    IN --> STALE : Parent P (on REOPENS_OR_OVERRIDES) & direct children C marked STALE in Node 4
    IN --> STALE : Confirmed semantic drift on ownBodyHash at Node 2 exit (ADR-019)
    IN --> SUPERSEDED : Directly overridden by P_new in Node 7
    STALE --> IN : SEMANTIC_EARLY_CUTOFF in post_settlement_viability_gate_node (ADR-010)
    STALE --> IN : Drift resolved & re-grounded in Node 7 (ADR-019)
    STALE --> SUPERSEDED : Rescored or regenerated and replaced in Node 7
    STALE --> OUT : Invalidated without replacement in Node 7
    OUT --> IN : Re-grounded and approved in Node 7
```

- **Strict 5-Consumer `IN`-Only Isolation (`includeInactive?: boolean = false` — Planned / New):**
  All five ledger consumers MUST filter for `lifecycleStatus === "IN"` by default unless `includeInactive: true` is explicitly supplied for historical or audit inspection:
  1. **Document Writer (`../../src/core/agent/nodes/document-writer-node.ts`):** Filters `state.master_ledger` to active `IN` governing decisions before authoring Markdown sections (`workspaceMutatorNode`).
  2. **Direct Response (`../../src/core/agent/nodes/direct-response-node.ts`):** Counts and formats only `IN` decisions when answering analytical or ledger queries.
  3. **Four Deterministic Graph Tools (`../../src/core/agent/atms/dag.ts`):** `searchDecisionLedger`, `getDecisionNodeDetails`, `traverseDecisionDependencies`, and `getSectionGoverningDecisions` accept `includeInactive?: boolean = false` and exclude `STALE`, `OUT`, and `SUPERSEDED` nodes by default.
  4. **Candidate Retriever (`../../src/core/agent/atms/candidate-retriever.ts`):** `collectEligibleLedgerNodes` restricts relational-linking candidates to `lifecycleStatus === "IN"`.
  5. **Interactive Graph UI (`../../src/components/agent/decision-graph-explorer.tsx`):** `DecisionGraphExplorer` defaults to rendering active `IN` nodes and edges, exposing an explicit opt-in toggle (`includeInactive`) for `SUPERSEDED` / `OUT` history.
- **Residual `STALE` Descendants Beyond `MAX_REVALIDATION_WAVES = 4` (`state.deferredStaleDecisionIds` — Planned / New):**
  When `post_settlement_viability_gate_node` exits at `revalidation_wave_depth >= MAX_REVALIDATION_WAVES` (`4`, [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)) with unvisited `STALE` descendants remaining in `projected`, their IDs MUST be recorded in `state.deferredStaleDecisionIds` and forwarded through `Node 7` to `Node 8` / `Node 9` (for explicit user disclosure of deferred downstream impacts) or escalated to `HITL`, preventing deep `STALE` descendants from disappearing silently behind the 5-consumer `lifecycleStatus === "IN"` filter.

### 2.2. Monotonic Positive Justification Polarity & `OVERRIDES` Exclusion

- **Positive-Only Horn Justification (`PositiveJustification` — Planned / New):**
  Each decision node's justification is strictly monotonic and positive (`inList` only; no `outList` negation-as-failure):
  $$J(d) = \bigvee_{m=1}^{k} \left( \bigwedge_{u \in \text{in}_m(d)} \text{IN}(u) \right)$$
  ```typescript
  export interface PositiveJustification {
    readonly justificationId: string;
    readonly inList: readonly string[]; // Positive-only (DEPENDS_ON/REFINES only, never OVERRIDES)
    readonly evidenceRefs: readonly string[]; // "fileId#headingSlug"
    readonly createdAt: string;
  }
  ```
  Omitting `outList` mathematically guarantees **Zero Odd Loops** (zero oscillating `IN`/`OUT` cycles), enabling deterministic support verification and cycle detection (`assertAcyclicDecisionGraph` in `../../src/core/agent/atms/dag.ts`) in linear $O(|V| + |E|)$ time.
- **Graceful Pre-Commit Cycle Guard (`Node 4` vs. `assertAcyclicDecisionGraph` — Planned / New):**
  When `Node 4` (or pre-commit integrity normalization) detects a newly proposed `DEPENDS_ON` or `REFINES` edge that would close a directed cycle, the cycle-closing edge MUST be resolved softly — downgraded to `SOFT_ALIGNMENT` excluded from `inList`, `dependsOn`/`dependedBy`, and `EE2` inheritance (or escalated to `HITL` when irreconcilable) — rather than allowing `assertAcyclicDecisionGraph` (`../../src/core/agent/atms/dag.ts`) to throw an uncaught fatal exception during `Node 7` settlement. `assertAcyclicDecisionGraph` exceptions are reserved strictly as a last-resort invariant guard against corrupted ledger storage.
- **Sparse `alternativeJustifications` *(Planned / New)*:** `alternativeJustifications` remains optional and sparse on `DecisionGraphNode`, populated only when an independent alternative justification is explicitly recorded.
- **Strict Edge Exclusion (`DEPENDS_ON` & `REFINES` vs. `OVERRIDES` — Planned / New):**
  In both `normalizeLedgerGraphIntegrity` and `assertAcyclicDecisionGraph` (`../../src/core/agent/atms/dag.ts`), `dependsOn` / `dependedBy` adjacency lists, acyclicity checks, and topological inertia ($W_{\text{topology}}$) are derived **exclusively from `DEPENDS_ON` and `REFINES` edges**. `OVERRIDES` edges are retained solely for historical lineage and are never projected into `dependsOn` or `dependedBy`.

### 2.3. Single Atomic `Node 7` Persistence via In-Memory Provisional Projection

To preserve `OCC`, [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md) Two-Tier Undo, and [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) `vault_file_commit_required` while allowing post-settlement revalidation ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)) to observe newly settled parent decisions:

```mermaid
flowchart LR
    N4["Node 4: Mark-Stale<br/>P & direct children C -> STALE<br/>(no destructive eviction)"] --> N56["Node 5 / Node 6<br/>Settle P_new in state.scored_decisions"]
    N56 --> PROJ["buildProvisionalLedgerProjection<br/>(Pure In-Memory RAM View:<br/>P_new = IN with W_base)"]
    PROJ --> PSVG["post_settlement_viability_gate_node<br/>(Routing topology & thresholds per ADR-010)"]
    PSVG -- "RESCORE_EXISTING_OPTIONS" --> RESCORE["Re-enqueue C with neutralOptions<br/>from C.evaluatedAlternatives (ADR-013)<br/>Read W_base(P_new) from Projection"]
    RESCORE --> PSVG
    PSVG -- "REGENERATE_OPTION_SPACE" --> N3["Node 3 (injects P_new from Projection)<br/>-> Node 5 -> Projection"]
    N3 --> PSVG
    PSVG -- "SEMANTIC_EARLY_CUTOFF" --> CUT["C -> IN; record cutoff_surviving_ids<br/>(optional proseRefSyncOnly)"]
    CUT --> PSVG
    PSVG -- "Ready for Commit" --> N7["Node 7: ledger_commit_node<br/>Single Atomic Commit (OCC + E2EE + Undo)<br/>Persist DEPENDS_ON|REFINES|OVERRIDES,<br/>edgeStrength, confidence, justification,<br/>supersededByDecisionId"]
```

1. **Transient In-Memory Provisional Projection (`buildProvisionalLedgerProjection` — Planned / New):**
   `buildProvisionalLedgerProjection(master_ledger, scored_decisions)` constructs a pure, side-effect-free in-memory ledger view in which every settled parent `P_new` in `state.scored_decisions` appears as `lifecycleStatus: "IN"` with its freshly computed `changeWeight.baseTotal` ($W_{\text{base}}$).
   - **`Node 5` (`../../src/core/agent/nodes/jev-scoring-nodes.ts`):** Reads $W_{\text{context}}$ from `projected[parentId].changeWeight?.baseTotal` (never `effectiveTotal`, preventing sibling contamination across parallel branches).
   - **`Node 3` (`../../src/core/agent/nodes/assumption-and-linker-nodes.ts`):** Receives `P_new` explicitly from `projected` when regenerating option spaces for invalidated dependents.
   - **Pre-Commit Revalidation Boundary ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)):** Routing topology, `post_settlement_viability_gate_node` threshold mechanics, wave bounds, and per-decision regeneration caps are governed by [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md) (§2.2). Under `RESCORE_EXISTING_OPTIONS`, `Elixent HTMS` preserves `neutralOptions` copied from `C.evaluatedAlternatives` (strictly omitting `rationaleAndPremises` per [`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md)) and tags `revalidationOrigin: "ATMS_STALE_RESCORE"`. Under `SEMANTIC_EARLY_CUTOFF`, `C` transitions `STALE --> IN`, appends `C.decisionId` to `state.cutoff_surviving_ids`, and (if `C.affectedSections` prose references abstract `topicSlug`/`optionKey` identifiers of `P_old`) emits a transient `SectionInvalidationTarget` with `proseRefSyncOnly: true` (never vault plaintext).
2. **Single Atomic Commit (`Node 7` — `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`):**
   All PostgreSQL and encrypted `decisions.ledger.json` writes remain deferred to `ledger_commit_node` (`Node 7`). `Node 7` passes `cutoff_surviving_ids` to `computeMinimalSectionInvalidationMap` so early-cutoff survivors are excluded from downstream section invalidation in `Node 8`, forwards any `state.deferredStaleDecisionIds` to `Node 8` / `Node 9` (or `HITL`) for explicit disclosure, persists full edge metadata (`relation: "DEPENDS_ON" | "REFINES" | "OVERRIDES"`, `edgeStrength`, `confidence`, `justification`, and `supersededByDecisionId` on overridden nodes), resolves any `STALE` drift timestamps (`ADR-019`), and commits the complete turn state atomically under `OCC`, [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md), and [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md).

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the truth maintenance and persistence paradigm (`Ceteris Paribus`), all alternatives are evaluated while holding `decisions.ledger.json` as the canonical workspace artifact ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)), the replay-safe node topology ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)), and deterministic change-weight scoring ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)) constant:

1. **Alternative 1: Classical Multi-Context ATMS (de Kleer, 1986 / Minimal Label Environments per de Kleer, 1994)**
   - *Rejection Rationale:* Computing and storing minimal label environments across concurrent contradictory contexts incurs worst-case exponential complexity $O(2^n)$ (Provan, 1988). By analytical complexity projection from $O(2^n)$ label-environment growth, multi-context label expansion breaches the `5 MB` E2EE ceiling at $N \approx 200$ decisions, and Markdown files represent a single coherent document context rather than simultaneous parallel worlds.
2. **Alternative 2: Weighted Non-Monotonic JTMS (Doyle, 1979 + AGM Belief Revision)**
   - *Rejection Rationale:* Supporting negative `outList` justifications permits odd-length cycles (`IN` $\leftrightarrow$ `OUT` oscillation) requiring non-trivial cycle-breaking heuristics, and lacks a provisional in-memory projection for pre-commit dependent revalidation.
3. **Alternative 3: Incremental MaxSAT / Assumption-Based Argumentation (`ABA+`, Toni, 2014)**
   - *Rejection Rationale:* Solving incremental MaxSAT or `ABA+` grounded/preferred extensions is `NP-Hard` in the general case, introducing unbounded latency and solver complexity inside serverless request timeouts without improving single-context Markdown decision tracking.
4. **Alternative 4 (Accepted): `Elixent HTMS` (Single-Context Monotone Horn-JTMS + 4-State Lifecycle + Positive Justification + Atomic `Node 7` Commit via Provisional Projection)**
   - *Selection Rationale:* Achieves $O(|V_{\text{dirty}}| + |E_{\text{dirty}}| + k|\mathcal{N}|)$ complexity (where $k|\mathcal{N}|$ is the bounded scoped-nogood check per [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)), guarantees `Zero Odd Loops` in $O(|V| + |E|)$, stays within the `5 MB` E2EE ceiling up to a projected `1,200–1,500` active nodes (`~3.75 MB` pre-Base64, `~5.0 MB` after `+33%` `AES-256-GCM` Base64 overhead, extrapolated from a `DecisionLedgerDocument v2.1.0` serialization benchmark measuring `~3.3–4.1 MB` post-Base64 at $N = 1,000$), and preserves `OCC` and Two-Tier Undo atomicity via `Node 7`.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Truth Maintenance Paradigm) | Accepted Solution (`Elixent HTMS`: Monotone Horn-JTMS) | Alternative 1 (`Classical ATMS`: de Kleer 1986/1994) | Alternative 2 (`Weighted Non-Monotonic JTMS`: Doyle 1979) | Alternative 3 (`Incremental MaxSAT / ABA+`: Toni 2014) |
| :--- | :--- | :--- | :--- | :--- |
| **Theoretical Time / Space Complexity** | $O(\|V_{\text{dirty}}\| + \|E_{\text{dirty}}\| + k\|\mathcal{N}\|)$ | $O(2^n)$ exponential label environments (Provan, 1988) | $O(\|V\| + \|E\|)$ per propagation | `NP-Hard` |
| **5 MB E2EE Payload Scalability (`ADR-012 §5.3`)** | Projected safe up to `1,200–1,500` active nodes (`~3.75 MB` pre-Base64; `~5.0 MB` post-Base64, extrapolated from $N = 1,000$ `DecisionLedgerDocument v2.1.0` benchmark) | Analytical $O(2^n)$ projection breaches `5 MB` ceiling at $N \approx 200$ | Safe (single-context) | Solver state overhead |
| **Single-Context Markdown Fit** | High (one active `IN` world + `STALE`/`OUT`/`SUPERSEDED` history) | Low (maintains simultaneous contradictory worlds) | High | Moderate |
| **Cycle Safety (`Zero Odd Loops`)** | Guaranteed mathematically (`inList`-only, `OVERRIDES` excluded) | Guaranteed | Vulnerable (`outList` odd loops) | Guaranteed |
| **Atomic Persistence (`OCC`, `ADR-015`, `ADR-016`)** | 100% preserved (in-memory projection + single commit in `Node 7`) | N/A | N/A | N/A |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Eliminates destructive decision deletion, enforces uniform `lifecycleStatus === "IN"` isolation across all 5 consumers, guarantees `Zero Odd Loops` in linear time, enables bounded post-settlement early cutoff (`40.0%–93.3%` node-evaluation savings observed in a simulated 15-node, depth-4, branching-2 decision graph), and keeps `Node 7` as the sole atomic persistence boundary with full edge-type lineage (`DEPENDS_ON | REFINES | OVERRIDES`).
- **Negative / Operational Trade-off:** Retaining `SUPERSEDED` and `OUT` nodes inside `decisions.ledger.json` requires historical node compaction (dropping non-winning alternative payloads on `SUPERSEDED` transitions) and lowers the [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) (§5.3) sharding trigger to `1,200–1,500` active nodes (`<= 3.75 MB` pre-Base64).

### 5.2. Prior-ADR Conflict Reconciliation
- **[`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2):** Clarify that `Elixent HTMS` (`Monotone Horn-JTMS`), the 4-state lifecycle, and `PositiveJustification` replace classical multi-context `ATMS` terminology.
- **[`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§5.2):** Replace unconditional destructive cascade eviction with `Mark-Stale` in `Node 4` and bounded post-settlement wave revalidation prior to `Node 7`.
- **[`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md):** Owns the `post_settlement_viability_gate_node` *(Planned / New)* routing topology, wave bounds, and regeneration caps; `ADR-017` supplies `buildProvisionalLedgerProjection`, `Mark-Stale` semantics, `cutoff_surviving_ids`, `deferredStaleDecisionIds` disclosure, and `Node 7` atomic persistence.
- **[`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md):** Aligns `dag.ts` four query tools with `includeInactive?: boolean = false` *(Planned / New)*, restricts `dependsOn`/`dependedBy` derivation in `normalizeLedgerGraphIntegrity` and `assertAcyclicDecisionGraph` to `DEPENDS_ON` and `REFINES` *(Planned / New)*, persists full edge attributes (`edgeStrength`, `confidence`, `justification`, `supersededByDecisionId`), and aligns `§5.3` sharding trigger to `1,200–1,500` active nodes.
- **[`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md):** Reconciles `RESCORE_EXISTING_OPTIONS` preserving `neutralOptions` from `C.evaluatedAlternatives` (omitting `rationaleAndPremises`) and reading $W_{\text{base}}(P_{\text{new}})$ from `buildProvisionalLedgerProjection`.
- **[`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md):** Replaces destructive cascade eviction with `Mark-Stale` in `Node 4` and post-settlement wave revalidation before `Node 7`.
- **[`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md):** Deferring all ledger mutations across revalidation waves to `Node 7`'s single atomic commit preserves `(threadId, turnId)` `IDBOperation` turn rollback atomicity.
- **[`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md):** Preserves `Node 7` as the sole `vault_file_commit_required` emitter, maintains `5 MB` E2EE payload compatibility, and restricts `proseRefSyncOnly` to abstract `topicSlug`/`optionKey` keys only to prevent checkpoint vault leaks.
- **[`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md):** Integrates bounded `ScopedSemanticNogood` (`2 <= r <= 3`, distinct decisions, `500`-record ceiling) into the `O(|V_dirty| + |E_dirty| + k|N|)` HTMS cycle without introducing `outList` non-monotonicity.
- **[`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md):** Aligns `IN --> STALE` drift transitions at `Node 2` exit and `STALE --> IN` drift resolution (`driftResolvedAt`) in `Node 7`.

### 5.3. Migration Trigger (When to Revisit)
Revisit the single-context `Monotone Horn-JTMS` paradigm in favor of a full multi-context `ATMS` or `SAT/SMT` constraint solver only if ELIXENT evolves into a multi-branch simultaneous architectural simulator with deterministic formal constraints requiring parallel evaluation of mutually inconsistent worlds.
