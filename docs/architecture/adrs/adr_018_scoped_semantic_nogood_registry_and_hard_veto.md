# ADR-018: Scoped Semantic Nogood Registry (`ScopedSemanticNogood`), Vault-Redacted Cycle Scoping, and Deterministic `Node 5` Hard Veto

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-018` (`ELIXENT-ADR-018`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — Schema, Subsumption/500-Cap, Hard Veto Lookup & Vault Redaction Implemented in Phase 2 (v0.31.0); State Channels & v: 2 Gzip Checkpoints Implemented in Phase 3 (v0.32.0); Hard Veto Implemented in Phase 4 (v0.33.0); Node 1/3/4/5/6/7 Cycle-Scoping, Admission, Veto & Full-Ledger Merge Implemented in Phase 5 (v0.34.0)` |
| **Supersedes / Amends** | Extends [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) (`decisions.ledger.json` `v2.1.0`), [`ADR-009`](./adr_009_native_graph_orchestration_engine.md) (updated checkpoint redaction), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) (`Elixent HTMS`), and [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) (`triageIndependentNoul` safety gates) |
| **Governing Execution Plan** | `ELIXENT-EXECUTION-PLAN` |
| **Companion ADRs** | [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md) · [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) · [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) · [`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/state.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`, `../../src/lib/jev/conformal-classifier.ts`, `../../src/lib/jev/client.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts` |

## 1. Context & Problem Diagnosis

Under [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) (`Elixent HTMS`), architectural decisions follow a single-context `Monotone Horn-JTMS` lifecycle (`IN | STALE | OUT | SUPERSEDED`) persisted atomically in `decisions.ledger.json` ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)). While positive-only `inList` justifications eliminate odd-length oscillation loops, relying solely on ephemeral turn-local conflict detection introduces four structural gaps across multi-turn architectural evolution:

1. **Ephemeral Conflict Memory Across Turns:**
   - Without a persistent conflict registry, an incompatibility between two or more architectural choices discovered in an earlier turn is forgotten once that turn completes. Subsequent turns can repeatedly propose and auto-approve the same mutually exclusive option combination (`(d_1 = o_1) ∧ (d_2 = o_2) => ⊥`) whenever the wording of `optionKey` or surrounding prose shifts.
2. **Unbounded Combinatorial Growth vs. `5.0 MB` E2EE Payload Ceiling:**
   - Classical ATMS nogood databases allow arbitrary-arity conflict clauses and unbounded retention. Under [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) (`v2.1.0`) and [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), `decisions.ledger.json` must remain within a `5.0 MB` (`5,120 KB`) encrypted payload ceiling (`<= 3.75 MB` pre-Base64), while `agent_checkpoints` ([`ADR-009`](./adr_009_native_graph_orchestration_engine.md)) persists serialized `AgentGraphState` at every graph step. Persisting unbounded nogoods or loading the entire workspace nogood table into every checkpoint would amplify write volume and risk breaching payload budgets.
3. **False Nogood Pollution & Irreversibility:**
   - Treating every user preference pivot or `REOPENS_OR_OVERRIDES` event as a permanent logical contradiction pollutes the registry with false nogoods. Moreover, architectural incompatibilities can later be bridged by introducing an intermediary pattern (e.g., an adapter or `CQRS` boundary) or explicitly overridden by a user decision; a static nogood store without resolution states would permanently block valid evolutions.
4. **Zero-Knowledge Vault Plaintext Boundary:**
   - Under [`ADR-009`](./adr_009_native_graph_orchestration_engine.md) and [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), `assertNoVaultPlaintextLeak` (`../../src/core/agent/checkpoint-serializer.ts`) aborts checkpoint serialization with `CheckpointVaultLeakError` if any active ephemeral vault plaintext (`>= 4` characters) appears in `AgentGraphState` outside `vault_ref://` pointers. Unredacted conflict principles or rationales copied from encrypted workspace sections would trigger `CheckpointVaultLeakError` during encrypted turns.

## 2. Accepted Decision & Architectural Contract

We adopt a **Bounded, Scoped, Vault-Redacted Semantic Nogood Registry (`ScopedSemanticNogood`)** persisted in `decisions.ledger.json` (`v2.1.0`) and enforced through **Dual Enforcement**: (1) cycle-scoped, vault-redacted `activeNogoodPrinciples` context injection for semantic reasoning (`Node 5` / `SystemOneProvider`), and (2) a deterministic **`Node 5` `ESCALATE_HITL_NOGOOD` Hard Veto** inside `triageIndependentNoul` (`../../src/lib/jev/conformal-classifier.ts`) that blocks both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`.

```mermaid
flowchart TD
    DISCOVER["Turn Discovery: Conflict Detected<br/>(USER_EXPLICIT_HITL OR VERIFIED_RELATIONAL_CONFLICT)"] --> GUARD{"Nogood Admission Guard:<br/>2 <= r <= 3, d_a != d_b,<br/>is_irreconcilable_contradiction (conf >= 0.90)?"}
    GUARD -- "No (Preference Pivot / r outside [2,3] / conf < 0.90)" --> SKIP["Do Not Record Nogood<br/>(Standard Anti-Domino / HITL Only)"]
    GUARD -- "Yes" --> REDACT["Sanitize conflictPrinciple & rationale<br/>via redactVaultPlaintextsForState()"]
    REDACT --> SUBSUME["Insert into decisions.ledger.json.nogoods<br/>Apply Minimal-Set Subsumption & 500-Record Cap<br/>(status = ACTIVE)"]

    SUBSUME --> TURN_LOAD["Subsequent Turn Start (Cycle Scoping):<br/>Load ACTIVE Nogoods Intersecting<br/>Turn conceptTags / decisionIds -> state.nogoods"]
    TURN_LOAD --> DUAL["Dual Enforcement in Node 5 (jev_conformal_scorer_node)"]

    subgraph ENFORCE ["Dual Enforcement Boundary"]
        direction TB
        CTX["1. Semantic Context Enforcement:<br/>Inject Vault-Redacted activeNogoodPrinciples<br/>into GoverningPriorDecisionContext (SystemOneProvider)"]
        VETO["2. Deterministic Hard Veto (triageIndependentNoul):<br/>Option a_k Matches ACTIVE Nogood Against<br/>Existing IN Decision in ProvisionalLedgerProjection?"]
    end

    DUAL --> CTX & VETO
    VETO -- "Match Found" --> BLOCK["Block APPROVE_DIRECT & APPROVE_CONSERVATIVE<br/>Emit ESCALATE_HITL_NOGOOD -> Node 6 (HITL)"]
    VETO -- "No Match" --> PASS["Proceed to Conformal Triage & Gate Checks"]

    BLOCK --> HITL_RES{"User Resolution in Node 6"}
    HITL_RES -- "Bridge Decision Introduced (e.g. Adapter / CQRS)" --> RES_BRIDGE["Transition Nogood Status -> RESOLVED_BY_BRIDGE<br/>Record resolvedByDecisionId"]
    HITL_RES -- "Explicit User Override Confirmed" --> RES_HITL["Transition Nogood Status -> OVERRIDDEN_BY_HITL"]
    HITL_RES -- "Preserve Prior & Reject Conflicting Option" --> KEEP_ACT["Remain ACTIVE in decisions.ledger.json"]
```

### 2.1. Bounded `ScopedSemanticNogood` Schema, Arity, and Subsumption Contract

`DecisionLedgerDocument` (`v2.1.0` in `../../src/core/agent/atms/dag.ts`) persists a top-level `nogoods: ScopedSemanticNogood[]` array governed by the following invariants (`WEIGHT_HYPERPARAMS` in `../../src/core/agent/atms/invalidation.ts`):

```typescript
export interface ScopedSemanticNogood {
  readonly nogoodId: string;
  readonly conflictingAssignments: ReadonlyArray<{
    readonly decisionId: string;
    readonly optionKey: string;
  }>; // Enforced: 2 <= length <= 3 AND all decisionIds distinct (d_a != d_b)
  readonly conflictPrinciple: string; // Abstract Vault-redacted principle for System 2 / System 1 context
  readonly conceptTags: readonly string[];
  readonly status: "ACTIVE" | "RESOLVED_BY_BRIDGE" | "OVERRIDDEN_BY_HITL";
  readonly resolvedByDecisionId?: string;
  readonly source: "USER_EXPLICIT_HITL" | "VERIFIED_RELATIONAL_CONFLICT";
  readonly confidence: number; // Enforced >= 0.90 when source !== "USER_EXPLICIT_HITL"
  readonly rationale: string; // Vault-redacted summary
  readonly createdAt: string;
}
```

1. **Arity & Distinct-Decision Invariant (`2 <= r <= 3`, `d_a != d_b`):**
   - Every nogood represents a minimal incompatible assignment $\mathcal{N}_i = \{(d_1 = o_1), \dots, (d_r = o_r)\} \implies \bot$ with arity $2 \le r \le 3$ and strictly distinct decision identifiers ($d_a \neq d_b$ for all $a \neq b$). Single-decision exclusions ($r = 1$) and high-arity clauses ($r > 3$) are rejected at admission.
2. **Anti-False-Nogood Admission Gate (`confidence >= 0.90` & `is_irreconcilable_contradiction`):**
   - Automated nogood creation (`source: "VERIFIED_RELATIONAL_CONFLICT"`) requires `confidence >= 0.90` (`WEIGHT_HYPERPARAMS.nogoodMinConfidence = 0.90`) derived from the `SystemOneProvider` `is_irreconcilable_contradiction` (`noul`) primitive ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)), distinguishing true logical mutual exclusion from ordinary preference changes.
   - Human-confirmed exclusions (`source: "USER_EXPLICIT_HITL"`) are admitted directly from `Node 6` (`hitl_clarification_node`).
3. **Minimal-Set Subsumption & `500`-Record Cap (`maxActiveNogoods = 500`):**
   - When inserting a new `ACTIVE` nogood $\mathcal{N}_{\text{new}}$, any existing `ACTIVE` nogood $\mathcal{N}_{\text{old}}$ whose `conflictingAssignments` is a strict superset ($\mathcal{N}_{\text{new}} \subset \mathcal{N}_{\text{old}}$) is subsumed and pruned, and $\mathcal{N}_{\text{new}}$ is rejected if already subsumed by a smaller `ACTIVE` nogood ($\mathcal{N}_{\text{old}} \subseteq \mathcal{N}_{\text{new}}$).
   - Total `ACTIVE` nogoods in `decisions.ledger.json` are bounded at `maxActiveNogoods = 500` to keep the workspace ledger safely within the `5.0 MB` E2EE payload budget ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)).
4. **Resolvable 3-State Lifecycle (`ACTIVE | RESOLVED_BY_BRIDGE | OVERRIDDEN_BY_HITL`):**
   - `ACTIVE`: Enforced by both prompt context injection and the `Node 5` Hard Veto.
   - `RESOLVED_BY_BRIDGE`: Entered when a subsequent architectural decision (e.g., introducing an adapter, facade, or `CQRS` separation) resolves the incompatibility; records `resolvedByDecisionId` and lifts the Hard Veto.
   - `OVERRIDDEN_BY_HITL`: Entered when the user explicitly overrides the conflict in `Node 6` (`hitl_clarification_node`), lifting the Hard Veto while preserving audit lineage.

### 2.2. Vault-Redacted & Cycle-Scoped State Persistence

1. **Zero-Knowledge Vault Redaction (`redactVaultPlaintextsForState`):**
   - Before any `ScopedSemanticNogood` is written to `AgentGraphState` or persisted in `decisions.ledger.json`, `conflictPrinciple` and `rationale` are sanitized through `redactVaultPlaintextsForState` (`../../src/lib/vault/ephemeral-memory-map.ts`, coordinated with [`ADR-009`](./adr_009_native_graph_orchestration_engine.md)), stripping or replacing any active ephemeral vault plaintext substrings (`>= 4` characters) with abstract architectural terminology so `assertNoVaultPlaintextLeak` (`../../src/core/agent/checkpoint-serializer.ts`) never triggers `CheckpointVaultLeakError`.
2. **Cycle-Scoped `state.nogoods` Channel (`../../src/core/agent/state.ts`):**
   - Rather than copying all `<= 500` workspace nogoods into every `agent_checkpoints` row, `AgentGraphState` exposes a cycle-scoped `nogoods: ScopedSemanticNogood[]` channel containing **only the `ACTIVE` subset** whose `conceptTags` or `conflictingAssignments[].decisionId` intersect the active turn's decisions and candidate priors.

### 2.3. Dual Enforcement: Redacted Prompt Context & Deterministic `Node 5` Hard Veto

1. **Layer 1 — Redacted Semantic Context (`activeNogoodPrinciples`):**
   - `Node 5` (`../../src/core/agent/nodes/jev-scoring-nodes.ts`) and `SystemOneProvider` (`../../src/lib/jev/client.ts`) inject vault-redacted `activeNogoodPrinciples: string[]` extracted from `state.nogoods` into `GoverningPriorDecisionContext`. This allows `System 1` / `System 2` evaluation to detect semantic equivalents of a recorded incompatibility even when candidate `optionKey` identifiers are phrased differently.
2. **Layer 2 — Deterministic `Node 5` Hard Veto (`ESCALATE_HITL_NOGOOD`):**
   - Inside `triageIndependentNoul` (`../../src/lib/jev/conformal-classifier.ts`, [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)), every candidate option $a_k$ for decision $d$ is checked deterministically against `state.nogoods` (`status === "ACTIVE"`) and the settled `IN` decisions in `buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions)` ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)).
   - If assigning $(d = a_k)$ completes all assignments of any `ACTIVE` nogood $\mathcal{N}_i$ where the remaining `(decisionId, optionKey)` pairs are currently `IN` in the provisional projection, `triageIndependentNoul` **deterministically vetoes both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`** and escalates the decision as **`ESCALATE_HITL_NOGOOD`** to `Node 6` (`hitl_clarification_node`) via `gateG05`.

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the conflict-memory and contradiction-enforcement mechanism (`Ceteris Paribus`), all alternatives are evaluated while holding `Elixent HTMS` 4-state node lifecycles ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), `decisions.ledger.json` `v2.1.0` storage ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)), and `Node 5` conformal calibration ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)) constant:

1. **Alternative 1: Unbounded Classical ATMS Nogood Database (`r >= 1`, Full Workspace Checkpoint Replication)**
   - *Rejection Rationale:* Unbounded nogood clauses without arity caps (`2 <= r <= 3`), subsumption, or a `500`-record ceiling risk combinatorial growth that threatens the `5.0 MB` E2EE ceiling of `decisions.ledger.json` ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)). Replicating the full workspace nogood list into every `agent_checkpoints` row also amplifies PostgreSQL checkpoint writes without improving per-turn evaluation.
2. **Alternative 2: Prompt-Only Conflict Warnings (No Deterministic `Node 5` Hard Veto)**
   - *Rejection Rationale:* Injecting `activeNogoodPrinciples` into model prompts alone is probabilistic; a high-confidence `System 1` prediction (`p_1 > 0.90`) or `RELAXED_20` conservative approval could still auto-commit a known incompatible combination without human review.
3. **Alternative 3: Immutable Binary Nogoods (No `RESOLVED_BY_BRIDGE` or `OVERRIDDEN_BY_HITL` Transitions)**
   - *Rejection Rationale:* Permanent nogoods cannot represent architectural evolution where a newly introduced bridge pattern (`RESOLVED_BY_BRIDGE`) or explicit user override (`OVERRIDDEN_BY_HITL`) legitimately reconciles a previously incompatible pair.
4. **Alternative 4 (Accepted): Bounded, Scoped, Vault-Redacted `ScopedSemanticNogood` Registry with Dual Enforcement**
   - *Selection Rationale:* Bounds storage and checkpoint overhead (`2 <= r <= 3`, `500`-record cap with subsumption, cycle-scoped `state.nogoods`), prevents `CheckpointVaultLeakError` via `redactVaultPlaintextsForState`, prevents false nogoods via `confidence >= 0.90` on `is_irreconcilable_contradiction`, supports architectural resolution (`RESOLVED_BY_BRIDGE` / `OVERRIDDEN_BY_HITL`), and guarantees zero silent auto-approval of known conflicts via the deterministic `Node 5` `ESCALATE_HITL_NOGOOD` Hard Veto.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Conflict Registry & Enforcement) | Accepted Solution (`ScopedSemanticNogood` + Dual Enforcement) | Alternative 1 (`Unbounded Classical Nogoods`) | Alternative 2 (`Prompt-Only Warnings`) | Alternative 3 (`Immutable Binary Nogoods`) |
| :--- | :--- | :--- | :--- | :--- |
| **Deterministic Protection Against Known Conflicts** | $100\%$ (`Node 5` `ESCALATE_HITL_NOGOOD` blocks `APPROVE_DIRECT` & `APPROVE_CONSERVATIVE`) | $100\%$ | Probabilistic only (can still auto-approve) | $100\%$ |
| **Semantic Generalization Across Rephrased Options** | High (`activeNogoodPrinciples` injected into `GoverningPriorDecisionContext`) | Low (Exact ID/key match only) | High | Low |
| **E2EE `5.0 MB` & Checkpoint Write Budget** | Bounded (`2 <= r <= 3`, `500`-record cap, cycle-scoped `state.nogoods`) | Unbounded growth risk | Minimal | Bounded if capped |
| **Zero-Knowledge Vault Safety (`CheckpointVaultLeakError`)** | $100\%$ (`redactVaultPlaintextsForState` on `conflictPrinciple` & `rationale`) | Unsafe if raw excerpts stored | Unsafe if unredacted | Unsafe if unredacted |
| **Support for Architectural Bridging & User Override** | Full (`ACTIVE \| RESOLVED_BY_BRIDGE \| OVERRIDDEN_BY_HITL`) | None without manual deletion | N/A | None |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Prevents recurring auto-approval of previously identified architectural contradictions, protects `agent_checkpoints` from `CheckpointVaultLeakError` and payload bloat via cycle-scoped vault-redacted `state.nogoods`, and allows legitimate resolution via `RESOLVED_BY_BRIDGE` or `OVERRIDDEN_BY_HITL`.
- **Negative / Operational Trade-off:** Exact deterministic Hard Veto matching relies on `(decisionId, optionKey)` pairs against `IN` nodes in `ProvisionalLedgerProjection`, while rephrased option keys rely on `activeNogoodPrinciples` semantic evaluation; additionally, `ESCALATE_HITL_NOGOOD` contributes to the combined `Joint HITL Rate` monitored against the `30%–35%` operational ceiling ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)).

### 5.2. Prior-ADR Conflict Reconciliation
- **[`ADR-009`](./adr_009_native_graph_orchestration_engine.md) :** Coordinates `redactVaultPlaintextsForState` across `conflictPrinciple`, `rationale`, and `activeNogoodPrinciples`, and ensures `state.nogoods` persists only the cycle-scoped `ACTIVE` subset in `agent_checkpoints`.
- **[`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) (`v2.1.0`):** Persists `nogoods: ScopedSemanticNogood[]` (`maxActiveNogoods = 500`) as a first-class top-level field in `decisions.ledger.json` alongside `nodes`, `edges`, and `taxonomy`.
- **[`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) (`Elixent HTMS`):** Evaluates the `Node 5` Hard Veto against `IN` decisions in `buildProvisionalLedgerProjection` so newly settled parent decisions participate immediately in nogood checks before `Node 7` atomic commit.
- **[`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) (`Dual-Space Conformal Triage`):** Integrates the deterministic `ESCALATE_HITL_NOGOOD` Hard Veto into `triageIndependentNoul`'s safety gates, blocking both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`.

### 5.3. Migration Trigger (When to Revisit)
Revisit the bounded `ScopedSemanticNogood` design (`2 <= r <= 3`, `500`-record cap) if any of the following conditions occur:
1. Active workspaces routinely exceed `500` minimal `ACTIVE` nogoods after subsumption, causing eviction of still-relevant architectural constraints; in that case, partition historical resolved nogoods (`RESOLVED_BY_BRIDGE` / `OVERRIDDEN_BY_HITL`) into an archived audit shard alongside the [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) (§5.3) `1,200–1,500`-node ledger sharding trigger.
2. Future multi-context architectural simulation requires simultaneous parallel world exploration (`SAT`/`SMT` constraint solving) with $r > 3$ multi-way conflict clauses, triggering the classical ATMS/solver migration path noted in [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md).
