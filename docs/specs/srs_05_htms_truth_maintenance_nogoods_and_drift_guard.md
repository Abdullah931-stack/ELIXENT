# Software Requirements Specification (SRS-05): Symbolic Truth Maintenance (`Elixent HTMS`), Scoped Semantic Nogood Registry, and Post-Discovery Lazy Semantic Drift Guard

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-SRS-05-HTMS-NOGOOD-DRIFT` |
| **Classification** | `SOFTWARE REQUIREMENTS SPECIFICATION (SUBSYSTEM 5 OF 6)` |
| **Governing ADRs** | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md) |
| **Companion ADRs** | [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md), [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md), [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md) |
| **Companion SRS** | [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md), [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md), [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) |
| **Reference Baseline** | `Elixent v0.29.0` (`Vite 6 SPA + TanStack Router + Hono RPC`) |
| **Target Repository Scope** | `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/atms/candidate-retriever.ts`, `../../src/core/agent/tools/decision-graph-tools.ts`, `../../src/core/agent/state.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`, `../../src/core/agent/nodes/document-writer-node.ts`, `../../src/core/agent/nodes/direct-response-node.ts`, `../../src/core/ast/heading-slicer.ts`, `../../src/core/workspace/provider.ts`, `../../src/core/workspace/cloud-provider.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`, `../../src/lib/jev/client.ts`, `../../src/lib/jev/conformal-classifier.ts`, `../../src/components/agent/decision-graph-explorer.tsx` |
| **Status** | `Phase 2 Core Implemented (v0.31.0 — HTMS DAG, Mark-Stale, Provisional Projection, Nogood Registry, ownBodyHash, redactVaultPlaintextsForState); Phase 3 reduceSearchReport Precedence & 11 HTMS/Nogood/Drift State Channels/Reducers Implemented (v0.32.0); Phase 4 activeNogoodPrinciples Propagation & findViolatedActiveNogood Hard Veto Implemented (v0.33.0); Phase 5 9+1 Canonical Nodes, Lazy Drift Guard, PSVG & Node 7 Atomic OCC Commit Implemented (v0.34.0); Phase 6 DecisionGraphExplorer IN-Only UI, Active Nogoods & Deferred-Stale Advisory Implemented (v0.35.0); Phase 7 HTMS, ScopedSemanticNogood, ownBodyHash & Lazy Drift Guard Verification Verified (v0.36.0)` |

## 1. Purpose, Scope & Architectural Traceability

This Software Requirements Specification (**SRS-05**) defines the implementation-grade TypeScript interfaces, graph invariants, deterministic algorithms, and zero-knowledge boundary contracts for ELIXENT's **Symbolic Truth Maintenance Subsystem**:

1. **`Elixent HTMS` (Single-Context Monotone Horn-JTMS):** Non-destructive 4-state decision lifecycle (`IN | STALE | OUT | SUPERSEDED`), positive-only Horn justification polarity, graceful pre-commit cycle resolution, 5-consumer `IN`-only isolation, pure in-memory provisional projection, and single atomic `Node 7` persistence ([`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)).
2. **Scoped Semantic Nogood Registry (`ScopedSemanticNogood`):** Bounded (`2 <= r <= 3`, `maxActiveNogoods = 500`), subsumption-pruned, vault-redacted conflict memory with cycle-scoped checkpoint persistence and dual enforcement across semantic prompt context and deterministic `Node 5` hard vetoes ([`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)).
3. **Post-Discovery Lazy Semantic Drift Guard:** Direct body-only AST hashing (`HeadingNode.ownBodyHash`), `2,400`-character plaintext vs. `vault_ref://` evidence parity, deterministic `reduceSearchReport` precedence, $O(N)$ post-`Node 2` local closure checks, lazy body reads for `"heading_stub"` mismatches, transient cosmetic hash-refresh staging (`state.pendingHashRefreshes`), and confirmed drift lifecycle/weight transitions ([`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md)).

> **Boundary Non-Duplication Invariant:** Canonical routing gate tables (`G-01..G-06`, `post_settlement_viability_gate_node` threshold mechanics) and the 6-component Change Weight ($W_{\text{base}} / W_{\text{eff}}$) formula are governed by [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md) ([`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)). `SystemOneProvider` shared-state batching, dual-space conformal mathematics (`triageIndependentNoul`, `triageComparativeChoice`), and offline calibration are governed by [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) ([`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md)). `SRS-05` specifies exclusively the truth-maintenance data structures, conflict registry, drift guard, and integration hooks bridging those subsystems.

### 1.1. Requirements Traceability Matrix

| Requirement ID | Governing ADR | Target Source Modules | Core Engineering Contract |
| :--- | :--- | :--- | :--- |
| **`REQ-HTMS-01`** | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) | `../../src/core/agent/atms/dag.ts` | Extend existing `DecisionGraphNode`, `DirectedDecisionEdge`, and `DecisionLedgerDocument` (`v2.1.0`) in place with `DecisionLifecycleStatus`, `PositiveJustification`, sparse `alternativeJustifications`, `edgeStrength`, and `SUPERSEDED` compaction (zero parallel classes). |
| **`REQ-HTMS-02`** | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) | `../../src/core/agent/nodes/document-writer-node.ts`, `../../src/core/agent/nodes/direct-response-node.ts`, `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/tools/decision-graph-tools.ts`, `../../src/core/agent/atms/candidate-retriever.ts`, `../../src/components/agent/decision-graph-explorer.tsx` | Enforce uniform `lifecycleStatus === "IN"` default filtering (`includeInactive?: boolean = false`) across all 5 ledger consumers. |
| **`REQ-HTMS-03`** | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) | `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts` | Enforce `inList`-only positive justification (`Zero Odd Loops`), exclude `OVERRIDES` edges from `dependsOn`/`dependedBy`/`assertAcyclicDecisionGraph`, and run the graceful pre-commit cycle guard in `Node 4`. |
| **`REQ-HTMS-04`** | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) | `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts` | Replace destructive cascade deletion in `resolveATMSCascadeBFS` with pure, non-mutating `Mark-Stale` (`IN -> STALE`) on parent $P$ and direct dependents $C$. |
| **`REQ-HTMS-05`** | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md) | `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts` | Implement pure side-effect-free `buildProvisionalLedgerProjection(masterLedger, scoredDecisions, ledgerEdges, cutoffSurvivingIds)` restoring `cutoffSurvivingIds` `STALE -> IN` and exposing settled `P_new` as `IN` with updated `changeWeight.baseTotal` ($W_{\text{base}}$) and zero DB writes. |
| **`REQ-HTMS-06`** | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md), [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) | `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`, `../../src/core/agent/state.ts`, `../../src/core/agent/nodes/document-writer-node.ts`, `../../src/core/agent/nodes/direct-response-node.ts` | Execute single atomic `Node 7` persistence (`cutoff_surviving_ids`, `proseRefSyncOnly`, full edge metadata, `supersededByDecisionId`, `OCC` + `1-shot Rebase`) and propagate Wave-4 `state.deferredStaleDecisionIds` disclosure to `Node 8`/`Node 9`/`HITL`. |
| **`REQ-NOGOOD-01`** | [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) | `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/schemas/decision-schemas.ts` | Define `ScopedSemanticNogood` (`2 <= r <= 3`, distinct `decisionId`s, `confidence >= 0.90` for automated admission, 3-state resolution lifecycle) persisted in `DecisionLedgerDocument.nogoods`. |
| **`REQ-NOGOOD-02`** | [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) | `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/atms/dag.ts` | Implement minimal-set subsumption pruning and deterministic `maxActiveNogoods = 500` capacity enforcement in $O(k|\mathcal{N}|)$ time. |
| **`REQ-NOGOOD-03`** | [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md), [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) | `../../src/lib/vault/ephemeral-memory-map.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/core/agent/state.ts` | Sanitize `conflictPrinciple` and `rationale` via `redactVaultPlaintextsForState` (`assertNoVaultPlaintextLeak` >= 4 chars compliance) and bound checkpoint payloads via cycle-scoped `state.nogoods` filtering. |
| **`REQ-NOGOOD-04`** | [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) | `../../src/lib/jev/client.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts` | Inject vault-redacted `activeNogoodPrinciples` into `GoverningPriorDecisionContext` for `Node 3` / `Node 5` semantic reasoning. |
| **`REQ-NOGOOD-05`** | [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md) | `../../src/core/agent/atms/invalidation.ts`, `../../src/lib/jev/conformal-classifier.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts` | Enforce deterministic `Node 5` `ESCALATE_HITL_NOGOOD` hard veto (blocking `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE` against `ProvisionalLedgerProjection`) and support `RESOLVED_BY_BRIDGE` / `OVERRIDDEN_BY_HITL` transitions. |
| **`REQ-DRIFT-01`** | [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) | `../../src/core/ast/heading-slicer.ts`, `../../src/core/workspace/provider.ts`, `../../src/core/workspace/cloud-provider.ts` | Compute direct body-only `HeadingNode.ownBodyHash` (`32`-hex / `128-bit` normalized SHA-256 prefix stopping at first subsequent heading of any level) while leaving `contentHash` (`64`-hex) intact for `Diff3`. |
| **`REQ-DRIFT-02`** | [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) | `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/schemas/decision-schemas.ts` | Propagate `ownBodyHash`, `evidenceKind`, `2,400`-char plaintext `textExcerpt`, and opaque `vault_ref://` pointers across `synthesizeSearchReportFromSteps` and `runDeterministicFallbackDiscovery`. |
| **`REQ-DRIFT-03`** | [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md) | `../../src/core/agent/reducers.ts` | Enforce deterministic `reduceSearchReport` deduplication keyed by `${fileId}:${headingSlug}` with rank precedence `section_body(3) > lexical_match(2) > heading_stub(1)`. |
| **`REQ-DRIFT-04`** | [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md) | `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/atms/dag.ts`, `../../src/lib/jev/client.ts` | Execute post-`Node 2` $O(N)$ local closure check via `getSectionGoverningDecisions`, lazy `readSectionByHeading` fetch for mismatched `"heading_stub"` entries, and selective metered `SystemOneProvider` (`section_edit_invalidates_decision`). |
| **`REQ-DRIFT-05`** | [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) | `../../src/core/agent/state.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts` | Stage cosmetic hash refreshes transiently in `state.pendingHashRefreshes` (`0` DB writes in `Node 2`) for atomic `Node 7` commit; transition confirmed drift `IN -> STALE` (`semanticDrift = true`, weight attenuation) and resolve via `driftResolvedAt` in `Node 7`. |

### 1.2. Subsystem Integration Flow

```mermaid
flowchart LR
    N2["Node 2: search_discovery_node<br/>ownBodyHash + reduceSearchReport Precedence<br/>Post-Node-2 O(N) Lazy Drift Guard (ADR-019)"] -->|"pendingHashRefreshes (cosmetic)<br/>OR IN -> STALE (confirmed drift)"| N4["Node 4: conflict_and_weight_gate_node<br/>Non-Destructive Mark-Stale (ADR-017)<br/>Pre-Commit Cycle Guard + Cycle-Scoped Nogoods"]
    N4 --> N5["Node 5: jev_conformal_scorer_node<br/>Read W_base from ProvisionalLedgerProjection<br/>Inject activeNogoodPrinciples + Hard Veto (ADR-018)"]
    N5 -->|"ESCALATE_HITL_NOGOOD / Unresolved"| N6["Node 6: hitl_clarification_node<br/>Resolve / Bridge / Override Nogoods"]
    N5 -->|"Batch Settled"| PSVG["post_settlement_viability_gate_node<br/>Provisional Projection (ADR-010 / ADR-017)<br/>cutoff_surviving_ids | deferredStaleDecisionIds"]
    N6 --> PSVG
    PSVG --> N7["Node 7: ledger_commit_node<br/>Single Atomic Commit (OCC + 1-shot Rebase + E2EE)<br/>Apply pendingHashRefreshes, driftResolvedAt,<br/>SUPERSEDED Compaction, Nogoods (<=500)"]
    N7 -->|"IN-only active view +<br/>deferredStaleDecisionIds"| N89["Node 8 (workspace_mutator_node) /<br/>Node 9 (direct_response_node)"]
```

## 2. `Elixent HTMS` Lifecycle, Positive Justification, Soft Cycle Guard & Provisional Projection (`ADR-017`)

### 2.1. In-Place TypeScript Schema Extensions (`REQ-HTMS-01`)

File: `../../src/core/agent/atms/dag.ts` (100% pure isomorphic TypeScript; zero `@/server/*` or `drizzle-orm` imports; zero parallel node/edge classes).

Existing `DecisionGraphNode` (`ATMSDecisionNode`), `DirectedDecisionEdge`, `ChangeWeightBreakdown`, and `DecisionLedgerDocument` in `../../src/core/agent/atms/dag.ts` MUST be extended in place as follows:

```typescript
export type DecisionLifecycleStatus = "IN" | "STALE" | "OUT" | "SUPERSEDED";

export type DecisionEdgeRelation = "DEPENDS_ON" | "REFINES" | "OVERRIDES";

export type DecisionEdgeStrength = "HARD_PREREQUISITE" | "SOFT_ALIGNMENT";

export type DecisionEdgeSource =
  | "USER_EXPLICIT_HITL"
  | "SYSTEM1_RELATIONAL_LINKER"
  | "CYCLE_GUARD_DOWNGRADE";

/**
 * Provider-agnostic provider-agnostic DecisionProvenance union (ADR-014 §2.1, SRS-06).
 * Legacy v1.x values (`SYSTEM1_DIRECT_APS` -> `SYSTEM1_PRIMARY_DIRECT`,
 * `SYSTEM2_ESCALATED_APS` -> `SYSTEM1_ESCALATED_DIRECT`) are normalized on hydration
 * in `normalizeProviderLedgerToV2` and never emitted on `v2.1.0` writes.
 */
export type DecisionProvenance =
  | "USER_EXPLICIT_HITL"
  | "SYSTEM1_PRIMARY_DIRECT"
  | "SYSTEM1_ESCALATED_DIRECT"
  | "SYSTEM1_CONSERVATIVE"
  | "SYSTEM1_DIRECT_APS"
  | "SYSTEM2_ESCALATED_APS";

/**
 * Positive-only Horn justification (inList only; strictly no outList negation-as-failure).
 * Guarantees Zero Odd Loops across support verification and O(|V| + |E|) cycle detection.
 */
export interface PositiveJustification {
  readonly justificationId: string;
  /** Positive prerequisite decisionIds (DEPENDS_ON / REFINES only; never OVERRIDES or cycle-downgraded edges). */
  readonly inList: readonly string[];
  /** Deduplicated section references formatted as "${fileId}#${headingSlug}" (no duplicate hash stored here). */
  readonly evidenceRefs: readonly string[];
  readonly createdAt: string;
}

/**
 * Anchored section reference persisted on DecisionGraphNode.affectedSections (ADR-012 v2.1.0, ADR-014, ADR-019).
 */
export interface AnchoredSectionTarget {
  readonly fileId: string;
  readonly headingSlug: string;
  readonly relativePath?: string;
  /** 32-character (128-bit) lowercase hex prefix of HeadingNode.ownBodyHash. */
  readonly ownBodyHash?: string;
}

export interface DirectedDecisionEdge {
  readonly edgeId: string;
  readonly sourceDecisionId: string;
  readonly targetDecisionId: string;
  /** Canonical edge relation in dag.ts (maps from LinkedAssumptionRelationInput.relationType). */
  readonly relation: DecisionEdgeRelation;
  /** Structural coupling strength (ADR-014 EE2 inherits exclusively over HARD_PREREQUISITE). */
  readonly edgeStrength?: DecisionEdgeStrength;
  readonly confidence?: number;
  readonly justification?: string;
  readonly source?: DecisionEdgeSource;
  /** True when Node 4 pre-commit cycle guard downgraded a cycle-closing edge to SOFT_ALIGNMENT. */
  readonly cycleGuardDowngraded?: boolean;
  readonly createdAt?: string;
}

export interface ChangeWeightBreakdown {
  /** Effective weight alias (= effectiveTotal) retained for backward compatibility. */
  readonly total: number;
  /** Intrinsic local 6-component base weight W_base(d) in [10, 100] (ADR-014; read by Node 5 W_context). */
  readonly baseTotal?: number;
  /** Post-Order DFS hard-edge inherited effective weight W_eff(d) in [10, 100] (read by Anti-Domino Gate). */
  readonly effectiveTotal?: number;
  readonly structural: number;
  readonly provenance: number;
  readonly topology: number;
  readonly surface: number;
  readonly grounding?: number;
  readonly empirical?: number;
}

export interface DecisionGraphNode {
  readonly decisionId: string;
  readonly topicSlug: string;
  readonly questionPrompt: string;
  readonly conceptTags: string[];
  readonly selectedOptionKey: string;
  readonly selectionRationale: string;
  readonly runnerUpOptionKey: string | null;
  readonly evaluatedAlternatives: EvaluatedAlternativeRecord[];
  readonly status: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE";
  /** Non-destructive 4-state HTMS lifecycle; defaults to "IN" on v2.0.0 hydration. */
  readonly lifecycleStatus: DecisionLifecycleStatus;
  readonly impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL";
  readonly isLoadBearing: boolean;
  readonly dependsOn: string[];
  readonly dependedBy: string[];
  readonly affectedSections: AnchoredSectionTarget[];
  /** Primary positive-only Horn justification (inList only). */
  readonly justification?: PositiveJustification;
  /** Sparse/optional: omitted unless an independent alternative justification is explicitly recorded. */
  readonly alternativeJustifications?: PositiveJustification[];
  readonly supersededByDecisionId?: string | null;
  readonly provenance?: DecisionProvenance;
  /** Qualified System 1 model ID that evaluated the decision (propagated from Node 5 for SRS-06 §4.2 drift attribution). */
  readonly evaluatedByModelId?: string;
  readonly couplingLevel?: number;
  readonly rollbackCost?: number;
  readonly dominanceMargin?: number;
  readonly evidenceGrounding?: number;
  readonly changeWeight?: ChangeWeightBreakdown;
  /** Non-gamable verification counter (HITL preserve_prior or SEMANTIC_EARLY_CUTOFF; ADR-014). */
  readonly confirmationCount?: number;
  /** True when post-Node 2 lazy drift guard confirms semantic drift on an anchored section (ADR-019). */
  readonly semanticDrift?: boolean;
  /** ISO-8601 timestamp recorded by Node 7 when confirmed drift is re-grounded and resolved (ADR-019). */
  readonly driftResolvedAt?: string;
  /**
   * Legacy v2.0.0 read-only compatibility field; migrated to `PositiveJustification.evidenceRefs`
   * (`"${fileId}#${headingSlug}"` strings) by `normalizeProviderLedgerToV2` and omitted on `v2.1.0` writes.
   */
  readonly evidenceRefs?: Array<{ fileId: string; headingSlug: string; excerpt?: string }>;
  readonly createdAt?: string;
  readonly updatedAt?: Date | string;
}

export interface DecisionLedgerDocument {
  readonly schemaVersion: "2.1.0" | "2.0.0";
  readonly workspaceId: string;
  readonly updatedAt: string;
  readonly taxonomy: ProjectTaxonomyState | null;
  readonly nodes: Record<string, DecisionGraphNode>;
  readonly edges: DirectedDecisionEdge[];
  /** Bounded workspace nogood registry (ADR-018; maxActiveNogoods = 500). */
  readonly nogoods: ScopedSemanticNogood[];
  /** Legacy v2.0.0 read-only compatibility field; omitted on all v2.1.0 writes (ADR-012 compaction). */
  readonly decisions?: Record<string, DecisionGraphNode>;
}
```

- **State Transition Invariants:**
  ```mermaid
  stateDiagram-v2
      [*] --> IN : Settled in Node 7 (ledger_commit_node)
      IN --> STALE : Mark-Stale in Node 4 (REOPENS_OR_OVERRIDES on P & direct children C)
      IN --> STALE : Confirmed semantic drift at Node 2 exit (ADR-019)
      IN --> SUPERSEDED : Overridden by P_new in Node 7 (supersededByDecisionId set + compacted)
      STALE --> IN : SEMANTIC_EARLY_CUTOFF in post_settlement_viability_gate_node (ADR-010)
      STALE --> IN : Drift resolved & re-grounded in Node 7 (driftResolvedAt set)
      STALE --> SUPERSEDED : Rescored or regenerated & replaced in Node 7
      STALE --> OUT : Explicitly invalidated without replacement in Node 7
      OUT --> IN : Re-grounded and approved in Node 7
  ```
- **Legacy `v2.0.0` Hydration & `v2.1.0` Compaction Rules (`normalizeProviderLedgerToV2` in `../../src/core/agent/atms/dag.ts`):**
  1. Nodes hydrated from legacy `v2.0.0` payloads lacking `lifecycleStatus` MUST default to `lifecycleStatus: "IN"`.
  2. When writing `DecisionLedgerDocument` (`schemaVersion: "2.1.0"`), the redundant `decisions` mirror MUST be omitted, `JSON.stringify(doc)` MUST be compact (no `null, 2` indentation), and any node with `lifecycleStatus === "SUPERSEDED"` MUST be compacted by retaining only its winning `evaluatedAlternatives` entry (matching `selectedOptionKey`) while preserving `decisionId`, `topicSlug`, `questionPrompt`, `conceptTags`, concise `selectionRationale`, `lifecycleStatus`, and `supersededByDecisionId`.
  3. `cloneATMSDecisionNode` MUST preserve `lifecycleStatus`, `justification`, sparse `alternativeJustifications` (omitted when empty), `supersededByDecisionId`, `confirmationCount`, `semanticDrift`, `driftResolvedAt`, and `AnchoredSectionTarget` (`relativePath`, `ownBodyHash`).

### 2.2. Strict 5-Consumer `IN`-Only Isolation Contract (`REQ-HTMS-02`)

Every ledger reader MUST evaluate an explicit active predicate:

```typescript
export function isDecisionNodeActive(
  node: Pick<DecisionGraphNode, "lifecycleStatus"> | null | undefined,
): boolean {
  if (!node) return false;
  return (node.lifecycleStatus ?? "IN") === "IN";
}
```

Unless `includeInactive: true` is explicitly passed for audit or historical inspection, all five consumers MUST exclude `STALE`, `OUT`, and `SUPERSEDED` nodes by default:

| # | Consumer Module & Symbol | Default Behavior (`includeInactive = false`) | Explicit Opt-In (`includeInactive = true`) |
| :--- | :--- | :--- | :--- |
| **1** | `../../src/core/agent/nodes/document-writer-node.ts` (`buildGovernanceContextText`, `rawWorkspaceMutatorNode`) | Iterates `state.master_ledger` and `state.governing_constraints` filtering strictly with `isDecisionNodeActive(node)`. Inactive decisions never constrain generated Markdown prose. | Not applicable during authoring (prose must reflect the active `IN` world only). |
| **2** | `../../src/core/agent/nodes/direct-response-node.ts` (`buildGroundedPrompt`, `buildOfflineFallbackResponse`) | Counts and formats only `isDecisionNodeActive(node)` records when answering analytical or ledger queries; appends a dedicated disclosure block if `state.deferredStaleDecisionIds.length > 0`. | When answering an explicit historical/lineage query where `Node 2` called graph tools with `includeInactive: true`, cites those tool results explicitly labeled with their `lifecycleStatus`. |
| **3** | `../../src/core/agent/atms/dag.ts` & `../../src/core/agent/tools/decision-graph-tools.ts` (`searchDecisionLedger`, `getDecisionNodeDetails`, `traverseDecisionDependencies`, `getSectionGoverningDecisions`) | All 4 pure functions and their Zod tool wrappers accept `includeInactive?: boolean` (default `false`). Filters nodes to `isDecisionNodeActive(node)`, returns `{ node: null, incidentEdges: [] }` from `getDecisionNodeDetails` for an inactive `decisionId`, returns an empty traversal (`visitedNodes: []`, `traversedEdges: []`, `topologicalOrder: []`) from `traverseDecisionDependencies` when the root node is inactive, skips inactive neighbors, omits incident edges to inactive endpoints, and filters `traverseDecisionDependencies` matched edges through `isActiveStructuralEdge` (excluding `OVERRIDES` and `cycleGuardDowngraded` edges). | Returns `STALE`, `OUT`, and `SUPERSEDED` nodes alongside historical `OVERRIDES` edges in `getDecisionNodeDetails` and `searchDecisionLedger`. |
| **4** | `../../src/core/agent/atms/candidate-retriever.ts` (`collectEligibleLedgerNodes`) | `collectEligibleLedgerNodes(masterLedger, includeInactive = false)` excludes both `isSystemReservedDecisionId` and `!isDecisionNodeActive(node)` prior to single-pass $O(N)$ BM25 indexing. | Available strictly for diagnostic/audit tests; `Node 3` / `Node 4` relational linking always passes `includeInactive = false`. |
| **5** | `../../src/components/agent/decision-graph-explorer.tsx` (`DecisionGraphExplorer`) | Maintains `const [includeInactive, setIncludeInactive] = useState(false);`. Filters `nodes` to `isDecisionNodeActive(node)` and `edges` to edges whose both endpoints are visible before calling `computeTopologicalLayers`. | Exposes a toolbar toggle (`Show History / Inactive`) rendering `STALE`, `OUT`, and `SUPERSEDED` nodes with distinct visual status badges and historical `OVERRIDES` edges. |

### 2.3. `OVERRIDES` Exclusion & Graceful Pre-Commit Cycle Guard (`REQ-HTMS-03`)

#### 2.3.1. Structural Dependency Predicate (`../../src/core/agent/atms/dag.ts`)

Both `normalizeLedgerGraphIntegrity` and `assertAcyclicDecisionGraph` MUST filter directed edges through a single pure helper:

```typescript
export function isActiveStructuralEdge(edge: DirectedDecisionEdge): boolean {
  if (!edge) return false;
  if (edge.relation !== "DEPENDS_ON" && edge.relation !== "REFINES") {
    return false; // OVERRIDES edges are historical lineage only
  }
  if (edge.cycleGuardDowngraded === true || edge.source === "CYCLE_GUARD_DOWNGRADE") {
    return false; // Soft-downgraded cycle-closing edges never enter inList/dependsOn/EE2
  }
  return true;
}
```

- **Integrity Normalization (`normalizeLedgerGraphIntegrity`):**
  1. Preserves all valid `DEPENDS_ON`, `REFINES`, and `OVERRIDES` edges (including `cycleGuardDowngraded` edges) inside `doc.edges` with full metadata (`edgeStrength`, `confidence`, `justification`, `source`, `createdAt`).
  2. Re-derives `node.dependsOn` and `node.dependedBy` **strictly from `edges.filter(isActiveStructuralEdge)`** (never projecting `OVERRIDES` or `cycleGuardDowngraded` edges into `dependsOn`/`dependedBy`).
  3. Synchronizes `node.justification.inList` so every entry in `inList` is a subset of `node.dependsOn` (positive-only; zero `outList`, zero `OVERRIDES`, zero `cycleGuardDowngraded` targets).
  4. Invokes `assertAcyclicDecisionGraph(normalizedNodes, normalizedEdges)` checking **only `isActiveStructuralEdge` edges** and derived `dependsOn` lists in $O(|V| + |E|)$ time via 3-color DFS.
- **Corrupted-Storage Boundary:** `assertAcyclicDecisionGraph` throwing `ATMS Decision Graph cycle detected: <path>` is reserved strictly as a fail-closed assertion against externally corrupted ledger files—never as a normal runtime control path during `Node 7`.

#### 2.3.2. Graceful Pre-Commit Cycle Guard in `Node 4` (`../../src/core/agent/nodes/assumption-and-linker-nodes.ts`)

Before `Node 4` (`conflictAndWeightGateNode`) admits a newly proposed `DEPENDS_ON` or `REFINES` relation from `sourceId` to `targetId` (where `sourceId` depends on `targetId`), it runs a bounded reachability check over the active structural graph (existing `dependsOn` + previously accepted structural relations in the current turn):

```typescript
export interface PreCommitCycleGuardResult {
  readonly outcome: "ACYCLIC_ADMITTED" | "DOWNGRADED_TO_SOFT_ALIGNMENT" | "ESCALATE_CYCLE_HITL";
  readonly cyclePath?: readonly string[];
  readonly downgradedEdge?: DirectedDecisionEdge;
}

/**
 * Checks whether adding directed structural edge (sourceId -> targetId) creates a cycle
 * by testing whether `sourceId` is already reachable upstream from `targetId` via active
 * DEPENDS_ON / REFINES edges (O(|V| + |E|) BFS).
 */
export function evaluatePreCommitCycleGuard(params: {
  readonly sourceId: string;
  readonly targetId: string;
  readonly relation: "DEPENDS_ON" | "REFINES";
  readonly proposedEdgeStrength: DecisionEdgeStrength;
  readonly confidence: number;
  readonly justification: string;
  readonly isSourceCoreArchitectural: boolean;
  readonly masterLedger: Readonly<Record<string, DecisionGraphNode>>;
  readonly pendingStructuralEdges: ReadonlyArray<{ sourceId: string; targetId: string }>;
  readonly nowIso: string;
}): PreCommitCycleGuardResult {
  if (params.sourceId === params.targetId) {
    return { outcome: "DOWNGRADED_TO_SOFT_ALIGNMENT", cyclePath: [params.sourceId, params.targetId] };
  }

  // BFS upstream from targetId to see if sourceId is already an ancestor of targetId
  const parentTrace = new Map<string, string | null>([[params.targetId, null]]);
  const queue: string[] = [params.targetId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const upstreamIds = new Set<string>(params.masterLedger[current]?.dependsOn ?? []);
    for (const pending of params.pendingStructuralEdges) {
      if (pending.sourceId === current) upstreamIds.add(pending.targetId);
    }

    for (const next of upstreamIds) {
      if (next === params.sourceId) {
        const hopsFromTarget: string[] = [];
        let cursor: string | null = current;
        while (cursor !== null) {
          hopsFromTarget.push(cursor);
          cursor = parentTrace.get(cursor) ?? null;
        }
        hopsFromTarget.reverse();
        const path: string[] = [params.sourceId, ...hopsFromTarget, params.sourceId];

        const targetNode = params.masterLedger[params.targetId];
        const isIrreconcilableHardCoreCycle =
          params.proposedEdgeStrength === "HARD_PREREQUISITE" &&
          params.confidence >= 0.85 &&
          params.isSourceCoreArchitectural &&
          targetNode?.impactTier === "CORE_ARCHITECTURAL";

        if (isIrreconcilableHardCoreCycle) {
          return { outcome: "ESCALATE_CYCLE_HITL", cyclePath: path };
        }

        return {
          outcome: "DOWNGRADED_TO_SOFT_ALIGNMENT",
          cyclePath: path,
          downgradedEdge: {
            edgeId: `${params.sourceId}->${params.targetId}:${params.relation}`,
            sourceDecisionId: params.sourceId,
            targetDecisionId: params.targetId,
            relation: params.relation,
            edgeStrength: "SOFT_ALIGNMENT",
            confidence: params.confidence,
            justification: `${params.justification} [Cycle-Guard Soft Downgrade: ${path.join(" -> ")}]`,
            source: "CYCLE_GUARD_DOWNGRADE",
            cycleGuardDowngraded: true,
            createdAt: params.nowIso,
          },
        };
      }
      if (!parentTrace.has(next)) {
        parentTrace.set(next, current);
        queue.push(next);
      }
    }
  }

  return { outcome: "ACYCLIC_ADMITTED" };
}
```

- **Downgrade Consequence:** A `DOWNGRADED_TO_SOFT_ALIGNMENT` edge is persisted in `stateDelta.ledger_edges` (merged by `Node 4` alongside newly admitted `DEPENDS_ON` / `REFINES` edges and persisted at `Node 7`, while `cascadeResult.linkedAssumptionDependsOn` is merged into `stateDelta.assumptions` excluding downgraded edges) for traceability and UI rendering, and is **strictly excluded** from `PositiveJustification.inList`, `dependsOn`/`dependedBy`, `assertAcyclicDecisionGraph`, and `ADR-014` `EE2` upward weight inheritance.
- **Irreconcilable Cycle Consequence:** When both endpoints are `CORE_ARCHITECTURAL` with a high-confidence (`>= 0.85`) `HARD_PREREQUISITE` cycle, `Node 4` emits a clarifying question card into `state.question_queue` naming `cyclePath` and routes via `G-04` to `Node 6` (`hitl_clarification_node`).

### 2.4. Non-Destructive `Mark-Stale` in `Node 4` (`REQ-HTMS-04`)

In `../../src/core/agent/atms/invalidation.ts`, `resolveATMSCascadeBFS` MUST replace destructive `delete workingLedger[id]` eviction with pure, non-mutating `Mark-Stale` semantics returning an updated `ATMSCascadeResult`:

```typescript
export interface ATMSCascadeResult {
  readonly reopenedOrPromotedNodes: ATMSDecisionNode[];
  readonly cascadedDependentNodes: ATMSDecisionNode[];
  readonly updatedLedger: Record<string, ATMSDecisionNode>;
  /** Pure per-assumption dependency additions (replaces in-place `assumption.dependsOn.push`). */
  readonly linkedAssumptionDependsOn: Record<string, string[]>;
}
```

1. **Zero Input Mutation:** `resolveATMSCascadeBFS` clones `masterLedger` via `cloneMasterLedger` and records newly admitted `DEPENDS_ON` / `REFINES` parent IDs in `linkedAssumptionDependsOn[assumptionId]` rather than mutating `linked.assumption.dependsOn` in place.
2. **Direct `REOPENS_OR_OVERRIDES` Marking:** Marks the target prior node $P$ as `lifecycleStatus: "STALE"` inside `updatedLedger` (preserving its `dependsOn`, `dependedBy`, `affectedSections`, and `evaluatedAlternatives`) and marks all direct active (`lifecycleStatus === "IN"`) dependents $C \in P.\text{dependedBy}$ as `lifecycleStatus: "STALE"` for post-settlement revalidation.
3. **Upward Promotion of Provisional Ancestors:** When a new assumption has an active `DEPENDS_ON` / `REFINES` edge onto an `IN` ancestor with `status === "APPROVED_CONSERVATIVE"`, that ancestor is marked `lifecycleStatus: "STALE"` and included in `reopenedOrPromotedNodes` without deleting it from `updatedLedger`.
4. **`INDEPENDENT` Zero-Op Invariant:** `INDEPENDENT` links leave prior nodes and sibling sub-decisions under the same `(fileId, headingSlug)` completely untouched.

### 2.5. Pure In-Memory Provisional Projection (`REQ-HTMS-05`)

Files: `../../src/core/agent/atms/invalidation.ts` (co-located with `computeDecisionChangeWeight` to keep `dag.ts` strictly acyclic in module imports; consumed by `post_settlement_viability_gate_node`, `Node 5`, and `Node 3`) & `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`.

- **`ScoredDecisionCandidate` Extension (`../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`):** Extend the existing `ScoredDecisionCandidate` interface in place with `readonly reopenedFromDecisionId?: string;` so superseded parent lineage (`P_old -> P_new`) is carried explicitly from `Node 5` / `Node 6` into provisional projection and `Node 7`.

```typescript
export function buildProvisionalLedgerProjection(
  masterLedger: Readonly<Record<string, DecisionGraphNode>>,
  scoredDecisions: ReadonlyArray<ScoredDecisionCandidate>,
  ledgerEdges: ReadonlyArray<DirectedDecisionEdge> = [],
  cutoffSurvivingIds: ReadonlySet<string> = new Set(),
): Record<string, DecisionGraphNode> {
  // 1. Deep-clone masterLedger (strictly zero mutations to input or persistent DB)
  const projected: Record<string, DecisionGraphNode> = cloneMasterLedger(
    masterLedger as Record<string, DecisionGraphNode>,
  );

  // 1b. Restore SEMANTIC_EARLY_CUTOFF survivors (already marked STALE in masterLedger
  //     by Node 4 or prior waves) back to IN in RAM before Wave 2..4 & Node 5 checks.
  for (const survivorId of cutoffSurvivingIds) {
    const survivor = projected[survivorId];
    if (survivor && survivor.lifecycleStatus === "STALE") {
      projected[survivorId] = {
        ...survivor,
        lifecycleStatus: "IN",
      };
    }
  }

  const settledIds = new Set<string>();
  for (const item of scoredDecisions) {
    if (
      item &&
      (item.status === "APPROVED_DIRECT" || item.status === "APPROVED_CONSERVATIVE") &&
      item.decisionId.trim().length > 0
    ) {
      settledIds.add(item.decisionId.trim());
    }
  }

  // 2. Apply settled decisions in memory as lifecycleStatus = "IN"
  const newlySettledIds: string[] = [];
  const childrenToMarkStale = new Set<string>();

  for (const item of scoredDecisions) {
    if (
      !item ||
      (item.status !== "APPROVED_DIRECT" && item.status !== "APPROVED_CONSERVATIVE")
    ) {
      continue;
    }
    const decId = item.decisionId.trim();
    if (!decId || isSystemReservedDecisionId(decId)) continue;

    const prior = projected[decId];
    const supersededTargetId = item.reopenedFromDecisionId?.trim();
    const supersededNode =
      supersededTargetId && supersededTargetId !== decId
        ? projected[supersededTargetId]
        : undefined;

    // Preserve active dependedBy linkage when P_new supersedes P_old under a new decisionId
    const inheritedDependedBy = new Set<string>(prior?.dependedBy ?? []);
    if (supersededNode) {
      projected[supersededTargetId!] = {
        ...supersededNode,
        lifecycleStatus: "SUPERSEDED",
        supersededByDecisionId: decId,
      };
      for (const childId of supersededNode.dependedBy ?? []) {
        inheritedDependedBy.add(childId);
        const childNode = projected[childId];
        if (childNode) {
          projected[childId] = {
            ...childNode,
            dependsOn: Array.from(
              new Set(
                childNode.dependsOn.map((depId) =>
                  depId === supersededTargetId ? decId : depId,
                ),
              ),
            ),
          };
        }
      }
    }

    const resolvedImpactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL" =
      item.impactTier ?? prior?.impactTier ?? "PERIPHERAL";
    const resolvedSelectedOptionKey =
      item.selectedOptionKey ?? prior?.selectedOptionKey ?? "default_choice";
    const optionChangedOrSuperseded =
      Boolean(supersededNode) ||
      (prior !== undefined && prior.selectedOptionKey !== resolvedSelectedOptionKey);

    const projectedNode: DecisionGraphNode = {
      ...(prior ?? {}),
      decisionId: decId,
      topicSlug: item.topicSlug ?? prior?.topicSlug ?? decId,
      questionPrompt: item.questionPrompt ?? prior?.questionPrompt ?? decId,
      conceptTags: item.conceptTags ? [...item.conceptTags] : [...(prior?.conceptTags ?? [])],
      selectedOptionKey: resolvedSelectedOptionKey,
      selectionRationale: item.selectionRationale ?? prior?.selectionRationale ?? "",
      runnerUpOptionKey: item.runnerUpOptionKey ?? prior?.runnerUpOptionKey ?? null,
      evaluatedAlternatives: item.evaluatedAlternatives
        ? [...item.evaluatedAlternatives]
        : [...(prior?.evaluatedAlternatives ?? [])],
      status: item.status,
      lifecycleStatus: "IN",
      impactTier: resolvedImpactTier,
      isLoadBearing: item.isLoadBearing ?? (resolvedImpactTier === "CORE_ARCHITECTURAL"),
      dependsOn: item.dependsOnDecisionIds
        ? [...item.dependsOnDecisionIds]
        : [...(prior?.dependsOn ?? [])],
      dependedBy: Array.from(inheritedDependedBy),
      affectedSections: item.affectedSections
        ? [...item.affectedSections]
        : [...(prior?.affectedSections ?? [])],
      provenance: item.provenance ?? prior?.provenance,
      couplingLevel: item.couplingLevel ?? prior?.couplingLevel,
      rollbackCost: item.rollbackCost ?? prior?.rollbackCost,
      dominanceMargin: item.dominanceMargin ?? prior?.dominanceMargin,
      evidenceGrounding: item.evidenceGrounding ?? prior?.evidenceGrounding,
      semanticDrift: false,
    };

    projected[decId] = projectedNode;
    newlySettledIds.push(decId);

    // Multi-wave STALE propagation: when a settled decision supersedes a prior node or changes
    // selectedOptionKey, mark its direct active (IN) dependedBy children STALE in RAM so
    // post_settlement_viability_gate_node can traverse Waves 2..4 (and detect deferredStaleDecisionIds).
    if (optionChangedOrSuperseded) {
      for (const childId of projectedNode.dependedBy) {
        if (!settledIds.has(childId) && !cutoffSurvivingIds.has(childId)) {
          childrenToMarkStale.add(childId);
        }
      }
    }
  }

  for (const childId of childrenToMarkStale) {
    const child = projected[childId];
    if (child && isDecisionNodeActive(child)) {
      projected[childId] = {
        ...child,
        lifecycleStatus: "STALE",
      };
    }
  }

  // 3. Recompute intrinsic W_base (changeWeight.baseTotal) in RAM for newly settled nodes
  //    so Node 5 reads W_context exclusively from baseTotal (never effectiveTotal).
  for (const decId of newlySettledIds) {
    const node = projected[decId];
    if (!node) continue;
    const baseWeight = computeDecisionChangeWeight(node, projected, ledgerEdges);
    projected[decId] = {
      ...node,
      changeWeight: {
        ...baseWeight,
        baseTotal: baseWeight.baseTotal ?? baseWeight.total,
      },
    };
  }

  return projected;
}
```

- **Consumer Contracts over `projected`:**
  1. **`Node 5` (`../../src/core/agent/nodes/jev-scoring-nodes.ts`):** Invokes `buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` and reads parent context weight $W_{\text{context}}$ exclusively from `projected[parentId].changeWeight?.baseTotal` (never `effectiveTotal`, preventing sibling contamination across parallel branches; see [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)).
  2. **`Node 3` (`../../src/core/agent/nodes/assumption-and-linker-nodes.ts`):** Invokes `buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` and receives the settled parent `P_new` explicitly from `projected` when regenerating option spaces for `state.stale_regeneration_queue` children.
  3. **`post_settlement_viability_gate_node` ([`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) §2.2):**
     - Under `RESCORE_EXISTING_OPTIONS`: preserves `neutralOptions` copied from `C.evaluatedAlternatives` (strictly omitting `rationaleAndPremises` per [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md)) and tags `revalidationOrigin: "ATMS_STALE_RESCORE"`.
     - Under `SEMANTIC_EARLY_CUTOFF`: restores `C` from `STALE -> IN` in `projected`, appends `C.decisionId` to `state.cutoff_surviving_ids`, and—if `C.affectedSections` references abstract `topicSlug`/`optionKey` identifiers of `P_old` (never vault plaintext)—emits a transient `SectionInvalidationTarget` with `{ fileId, headingSlug, proseRefSyncOnly: true }`.

### 2.6. `Node 7` Single Atomic Commit & Wave-4 `deferredStaleDecisionIds` Disclosure (`REQ-HTMS-06`)

File: `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts` (`ledgerCommitNode`) & `../../src/core/agent/state.ts`.

All persistent writes to `decisions.ledger.json` remain strictly deferred to `Node 7` (`ledger_commit_node`), executing in the following deterministic order:

1. **Apply Settled Decisions & Lifecycle Transitions:**
   - Upsert every settled decision (`APPROVED_DIRECT` | `APPROVED_CONSERVATIVE`) as `lifecycleStatus: "IN"`, preserving `technicalConstraints` in `evaluatedAlternatives`, `evaluatedByModelId` (propagated from `Node 5` for [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §4.2 drift attribution), and constructing deduplicated `PositiveJustification` (`inList`, `evidenceRefs: ["fileId#headingSlug"]`).
   - Transition every directly superseded prior decision `P_old` to `lifecycleStatus: "SUPERSEDED"`, set `supersededByDecisionId = P_new.decisionId`, record an explicit `OVERRIDES` edge (`P_new -> P_old`), and compact `P_old.evaluatedAlternatives` to retain only its winning alternative (`v2.1.0` compaction per [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md)).
   - For every `decisionId` in `state.cutoff_surviving_ids`: restore `lifecycleStatus: "IN"` and increment `confirmationCount = (node.confirmationCount ?? 0) + 1`.
   - For any explicitly retired unreplaced `STALE` decision: transition `lifecycleStatus: "OUT"`.
   - For any re-grounded drifted decision (`node.semanticDrift === true` and re-settled in this turn): set `semanticDrift = false`, `driftResolvedAt = nowIso`, refresh `AnchoredSectionTarget.ownBodyHash`, and restore `lifecycleStatus: "IN"` ([`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md)).
2. **Apply Staged Cosmetic Hash Refreshes (`state.pendingHashRefreshes`):**
   - Apply every `PendingHashRefresh` entry staged at `Node 2` exit (`Section 4.5`) to the corresponding `AnchoredSectionTarget.ownBodyHash` on active `IN` nodes, then emit `pendingHashRefreshes: []` in `stateDelta` to clear the transient queue.
3. **Apply Nogood Mutations (Full-Ledger Merge) & Full Edge Metadata:**
   - **Zero-Data-Loss Nogood Merge Invariant:** Because `state.nogoods` holds only the cycle-scoped `ACTIVE` subset (`Section 3.3`), `Node 7` MUST read the full workspace `document.nogoods` array from `ctx.workspaceProvider.readDecisionLedger()` and fold turn-local nogood admissions and status transitions (`state.pending_nogood_mutations`) into that full array via `upsertScopedSemanticNogood` (`Section 3.2`) — **NEVER overwriting `document.nogoods` with the cycle-scoped `state.nogoods` subset**. Clear `pending_nogood_mutations: []` in `stateDelta` after commit.
   - Persist complete `DirectedDecisionEdge` metadata (`relation: "DEPENDS_ON" | "REFINES" | "OVERRIDES"`, `edgeStrength`, `confidence`, `justification`, `source`, `cycleGuardDowngraded`, `createdAt`).
4. **Graph Integrity & Weight Recompute:**
   - Run `normalizeLedgerGraphIntegrity` (excluding `OVERRIDES` and `cycleGuardDowngraded` edges from `dependsOn`/`dependedBy` and `assertAcyclicDecisionGraph`).
   - Recompute 6-component `W_base`, Post-Order DFS hard-edge `W_eff` across `collectTransitiveAncestors`, and authoritative `isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")` ([`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)).
5. **Cutoff-Aware Section Invalidation Map (`SectionInvalidationTarget`):**
   - Extend `SectionTarget` (`../../src/core/agent/schemas/decision-schemas.ts`) and `computeMinimalSectionInvalidationMap` (`../../src/core/agent/atms/invalidation.ts`) with:
     ```typescript
     export interface SectionInvalidationTarget extends SectionTarget {
       /** When true, Node 8 synchronizes abstract topicSlug/optionKey references only (never vault plaintext). */
       readonly proseRefSyncOnly?: boolean;
     }

     export interface ComputeMinimalSectionInvalidationOptions {
       readonly excludeDecisionIds?: readonly string[];
       readonly proseRefSyncTargets?: readonly SectionInvalidationTarget[];
     }
     ```
   - Invoke `computeMinimalSectionInvalidationMap(committedIds, finalNodes, { excludeDecisionIds: state.cutoff_surviving_ids, proseRefSyncTargets: state.prose_ref_sync_targets })` and emit `clearInvalidationMap: true` alongside `invalidation_map` in `Node 7`'s `stateDelta` (so `reduceInvalidationMap` replaces `Node 4`'s pre-cutoff entries cleanly), ensuring early-cutoff survivors are excluded from destructive section rewrites in `Node 8`, while `proseRefSyncOnly: true` targets instruct `Node 8` to align only abstract identifier references (`topicSlug` / `optionKey`).
6. **Single Atomic Commit (`OCC` + `1-shot Rebase` + `E2EE`):**
   - Persist compact `DecisionLedgerDocument` (`schemaVersion: "2.1.0"`, no `decisions` mirror, compact `JSON.stringify(doc)`) via `ctx.workspaceProvider.writeDecisionLedger(finalLedgerDoc, { expectedVersion, expectedEtag })` with deterministic `1-shot Rebase` on `DecisionLedgerConflictError` ([`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) §2.3).
   - For encrypted ledgers (`ledgerEntry.isEncrypted === true`), emit a single compact `vault_file_commit_required` SSE frame ([`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md) §4.3, [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md)), preserving turn-level rollback atomicity ([`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md)).
7. **Wave-4 Residual `STALE` Disclosure (`state.deferredStaleDecisionIds`):**
   - When `post_settlement_viability_gate_node` exits at `revalidation_wave_depth >= MAX_REVALIDATION_WAVES` (`4`) with unvisited `STALE` descendants remaining in `projected`, their IDs are recorded in `state.deferredStaleDecisionIds: readonly string[]`.
   - **Pre-Commit vs. Post-Commit Routing Boundary (`../../src/core/agent/graph.ts`):** Because `Node 7` routes via `gateG06` strictly to `Node 8` or `Node 9` (never `Node 6`), while `gateG04` checks `state.question_queue !== null`, **`Node 7` MUST NOT populate or leave a non-null `state.question_queue` on exit**.
   - Any `HITL` escalation for `CORE_ARCHITECTURAL` or `isLoadBearing === true` deferred `STALE` descendants MUST occur **pre-commit** along `post_settlement_viability_gate_node` (`status: "COMPLETED"` with `question_queue`) $\rightarrow$ `G-PSVG` $\rightarrow$ `Node 6` before entering `Node 7` (`hitlClarificationNode` handles `defer_and_reassess` vs. `APPROVED_DIRECT` preserving `evaluatedAlternatives`).
   - Once `Node 7` commits, it preserves remaining `deferredStaleDecisionIds` nodes with `lifecycleStatus: "STALE"` in `decisions.ledger.json` and forwards `state.deferredStaleDecisionIds` (plus optional SSE advisory metadata) to `Node 8` / `Node 9`. Both `workspaceMutatorNode` and `directResponseNode` filter `deferredStaleDecisionIds` to active `STALE` nodes (`!node || node.lifecycleStatus === "STALE"`) and append an explicit, user-visible disclosure listing each deferred `decisionId`, `topicSlug`, and affected `(fileId, headingSlug)` targets so deep `STALE` descendants never vanish silently behind the 5-consumer `IN`-only filter.

## 3. `ScopedSemanticNogood` Registry, Subsumption & Dual Enforcement (`ADR-018`)

### 3.1. Canonical `ScopedSemanticNogood` Schema & Admission Guard (`REQ-NOGOOD-01`)

Files: `../../src/core/agent/atms/dag.ts` & `../../src/core/agent/schemas/decision-schemas.ts`.

Each nogood encodes a minimal incompatible combination of $r$ distinct decision assignments $\mathcal{N}_i = \{(d_1 = o_1), \dots, (d_r = o_r)\} \implies \bot$ with $2 \le r \le 3$:

```typescript
export interface NogoodParticipant {
  readonly decisionId: string;
  readonly optionKey: string;
}

export type ScopedSemanticNogoodStatus =
  | "ACTIVE"
  | "RESOLVED_BY_BRIDGE"
  | "OVERRIDDEN_BY_HITL";

export type ScopedSemanticNogoodSource =
  | "USER_EXPLICIT_HITL"
  | "VERIFIED_RELATIONAL_CONFLICT";

export interface ScopedSemanticNogood {
  readonly nogoodId: string;
  /** Participant assignments (2 <= r <= 3, strictly distinct decisionIds: d_a != d_b). */
  readonly conflictingAssignments: readonly NogoodParticipant[];
  /** Abstract, vault-redacted architectural incompatibility principle for Node 3 / Node 5 context. */
  readonly conflictPrinciple: string;
  readonly conceptTags: readonly string[];
  readonly status: ScopedSemanticNogoodStatus;
  /** Mandatory when status === "RESOLVED_BY_BRIDGE". */
  readonly resolvedByDecisionId?: string;
  readonly source: ScopedSemanticNogoodSource;
  /** Enforced >= 0.90 when source === "VERIFIED_RELATIONAL_CONFLICT". */
  readonly confidence: number;
  /** Vault-redacted summary of the contradiction justification. */
  readonly rationale: string;
  readonly createdAt: string;
  /** Updated ISO-8601 timestamp on status transitions (RESOLVED_BY_BRIDGE / OVERRIDDEN_BY_HITL). */
  readonly updatedAt?: string;
}
```

- **Zod Admission Contract (`ScopedSemanticNogoodSchema` in `../../src/core/agent/schemas/decision-schemas.ts`):**
  1. `conflictingAssignments`: `z.array(z.object({ decisionId: z.string().min(1), optionKey: z.string().min(1) })).min(2).max(3)` with `.refine(...)` asserting `new Set(arr.map((p) => p.decisionId)).size === arr.length` ($d_a \neq d_b$). Single-decision exclusions ($r = 1$) and high-arity clauses ($r > 3$) are rejected.
  2. **Anti-False-Nogood Gate:** When `source === "VERIFIED_RELATIONAL_CONFLICT"`, admission requires `confidence >= 0.90` (`WEIGHT_HYPERPARAMS.nogoodMinConfidence = 0.90`) sourced from `SystemOneProvider`'s `is_irreconcilable_contradiction` (`noul`) primitive ([`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md)). Ordinary user preference pivots or `REOPENS_OR_OVERRIDES` events with `confidence < 0.90` MUST NOT create nogoods.
  3. **Human Admission (`USER_EXPLICIT_HITL`):** Exclusions explicitly confirmed by the user in `Node 6` (`hitl_clarification_node`) are admitted with `confidence = 1.0`.
  4. **Resolution Integrity:** If `status === "RESOLVED_BY_BRIDGE"`, `resolvedByDecisionId` MUST be a non-empty string referencing the bridging decision.

### 3.2. Subsumption & Deterministic `maxActiveNogoods = 500` Pruning (`REQ-NOGOOD-02`)

File: `../../src/core/agent/atms/invalidation.ts` (`WEIGHT_HYPERPARAMS.maxActiveNogoods = 500`, `WEIGHT_HYPERPARAMS.nogoodMinConfidence = 0.90`).

Let $A(\mathcal{N}) = \{ \text{`${p.decisionId}\u0000${p.optionKey}`} \mid p \in \mathcal{N}.\text{conflictingAssignments} \}$. Because $|A(\mathcal{N})| = r \in \{2, 3\}$ is bounded by a small constant ($r \le 3$), subset verification $A(\mathcal{N}_a) \subseteq A(\mathcal{N}_b)$ runs in $O(1)$ time per pair and inserting/checking $k$ nogoods against $|\mathcal{N}|$ active records runs in exact **$O(k|\mathcal{N}|)$** time and $O(|\mathcal{N}|)$ space:

```typescript
export const MAX_ACTIVE_NOGOODS = 500;
export const NOGOOD_MIN_CONFIDENCE = 0.90;

function toCanonicalAssignmentKeys(nogood: ScopedSemanticNogood): string[] {
  return nogood.conflictingAssignments
    .map((p) => `${p.decisionId.trim()}\u0000${p.optionKey.trim()}`)
    .sort();
}

function isSubsetKeys(subset: readonly string[], superset: readonly string[]): boolean {
  if (subset.length > superset.length) return false;
  for (const key of subset) {
    if (!superset.includes(key)) return false;
  }
  return true;
}

export function isValidNogoodCandidate(candidate: ScopedSemanticNogood): boolean {
  const r = candidate.conflictingAssignments.length;
  if (r < 2 || r > 3) return false;
  const distinctDecisions = new Set(
    candidate.conflictingAssignments.map((p) => p.decisionId.trim()),
  );
  if (distinctDecisions.size !== r) return false;
  if (
    candidate.conflictingAssignments.some(
      (p) => p.decisionId.trim().length === 0 || p.optionKey.trim().length === 0,
    )
  ) {
    return false;
  }
  if (
    candidate.source !== "USER_EXPLICIT_HITL" &&
    (!Number.isFinite(candidate.confidence) || candidate.confidence < NOGOOD_MIN_CONFIDENCE)
  ) {
    return false;
  }
  return true;
}

/**
 * Deterministically inserts a sanitized ScopedSemanticNogood with minimal-set subsumption
 * and enforces the maxActiveNogoods = 500 cap in O(|N|) per insertion (O(k|N|) for k items).
 */
export function upsertScopedSemanticNogood(
  existingNogoods: readonly ScopedSemanticNogood[],
  candidate: ScopedSemanticNogood,
  maxActiveNogoods: number = MAX_ACTIVE_NOGOODS,
): ScopedSemanticNogood[] {
  if (!isValidNogoodCandidate(candidate)) {
    return [...existingNogoods];
  }

  const candidateKeys = toCanonicalAssignmentKeys(candidate);
  const active: ScopedSemanticNogood[] = [];
  const inactive: ScopedSemanticNogood[] = [];

  for (const item of existingNogoods) {
    if (item.status === "ACTIVE") {
      active.push(item);
    } else {
      inactive.push(item);
    }
  }

  if (candidate.status !== "ACTIVE") {
    // Lifecycle status update (RESOLVED_BY_BRIDGE | OVERRIDDEN_BY_HITL)
    const remainingActive = active.filter((n) => n.nogoodId !== candidate.nogoodId);
    const updatedInactive = [
      ...inactive.filter((n) => n.nogoodId !== candidate.nogoodId),
      candidate,
    ];
    return [...remainingActive, ...updatedInactive];
  }

  // 1. Reject candidate if already subsumed by an existing minimal ACTIVE nogood (old <= new)
  for (const existing of active) {
    const existingKeys = toCanonicalAssignmentKeys(existing);
    if (isSubsetKeys(existingKeys, candidateKeys)) {
      return [...existingNogoods];
    }
  }

  // 2. Prune any existing ACTIVE nogood strictly subsumed by candidate (new < old)
  const keptActive = active.filter((existing) => {
    const existingKeys = toCanonicalAssignmentKeys(existing);
    return !isSubsetKeys(candidateKeys, existingKeys);
  });
  keptActive.push(candidate);

  // 3. Deterministic cap enforcement when active count > maxActiveNogoods (500)
  if (keptActive.length > maxActiveNogoods) {
    keptActive.sort((a, b) => {
      // Priority 1: USER_EXPLICIT_HITL retained over automated detections
      const aHitl = a.source === "USER_EXPLICIT_HITL" ? 1 : 0;
      const bHitl = b.source === "USER_EXPLICIT_HITL" ? 1 : 0;
      if (bHitl !== aHitl) return bHitl - aHitl;

      // Priority 2: Smaller arity r (more general minimal nogood) retained first
      if (a.conflictingAssignments.length !== b.conflictingAssignments.length) {
        return a.conflictingAssignments.length - b.conflictingAssignments.length;
      }

      // Priority 3: Higher confidence descending
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;

      // Priority 4: Newer createdAt descending
      const timeDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;

      // Priority 5: Deterministic tie-breaker by nogoodId ascending
      return a.nogoodId.localeCompare(b.nogoodId);
    });
    keptActive.length = maxActiveNogoods;
  }

  return [...keptActive, ...inactive];
}
```

### 3.3. Vault Plaintext Redaction & Cycle-Scoped `state.nogoods` Filtering (`REQ-NOGOOD-03`)

1. **Zero-Knowledge Redaction (`redactVaultPlaintextsForState` in `../../src/lib/vault/ephemeral-memory-map.ts`):**
   - Before any `ScopedSemanticNogood` (`conflictPrinciple`, `rationale`) or derived `activeNogoodPrinciples` entry enters `AgentGraphState` or `decisions.ledger.json`, it MUST pass through `redactVaultPlaintextsForState(input: string): string`:
     1. Calls `getActiveEphemeralVaultPlaintexts()`.
     2. Collects every non-pointer (`!s.startsWith("vault_ref://")`) raw and trimmed plaintext string with `length >= 4` (matching the exact `>= 4` character threshold of `assertNoVaultPlaintextLeak` in `../../src/core/agent/checkpoint-serializer.ts:155-179`).
     3. Sorts candidate needles by descending character length to prevent partial-match remnants.
     4. Replaces all literal and JSON-escaped occurrences in `input` with `"[REDACTED_VAULT_CONTEXT]"`.
   - **Invariant Verification:** `encryptAgentGraphState` (`../../src/core/agent/checkpoint-serializer.ts`) invokes `assertNoVaultPlaintextLeak(JSON.stringify(state))` prior to `AES-256-GCM` encryption, guaranteeing `CheckpointVaultLeakError` is never triggered by redacted nogood fields.
2. **Cycle-Scoped `state.nogoods` Hydration & Persistence Boundary (`../../src/core/agent/state.ts`):**
   - `AgentGraphState` adds `readonly nogoods: ScopedSemanticNogood[]` (default `[]`) and `readonly pending_nogood_mutations: ScopedSemanticNogood[]` (default `[]`, holding turn-local admissions and `RESOLVED_BY_BRIDGE`/`OVERRIDDEN_BY_HITL` updates). Whenever `Node 4` admits a turn-local `VERIFIED_RELATIONAL_CONFLICT` nogood (iterating all deduplicated `neutralOptions` `optionKey`s on the conflicting assumption, or `["proposed_option"]` when empty) or `Node 6` records `RESOLVED_BY_BRIDGE`/`OVERRIDDEN_BY_HITL`, it MUST also update cycle-scoped `state.nogoods` via `upsertScopedSemanticNogood` alongside `pending_nogood_mutations` so same-turn `Node 6 -> Node 5` resumption sees the lifted status immediately.
   - **Hydration Point:** `Node 1` (`intent_and_scope_router_node`) hydrates initial `state.nogoods` from `ctx.workspaceProvider.readDecisionLedger().document.nogoods`, and `Node 4` (`conflict_and_weight_gate_node`) refreshes `state.nogoods` against the newly extracted `assumptions`, `candidateDecisionIds`, and `governing_constraints` via `selectCycleScopedNogoods(...)` prior to `Node 5`.
   - Rather than replicating up to `500` workspace nogoods into every `agent_checkpoints` row, `selectCycleScopedNogoods(allNogoods, activeDecisionIds, activeConceptTags)` loads **only the `ACTIVE` subset** intersecting the active turn (normalizing all tags via `.trim().toLowerCase()`):
     ```typescript
     export function selectCycleScopedNogoods(
       allNogoods: readonly ScopedSemanticNogood[],
       activeDecisionIds: ReadonlySet<string>,
       activeConceptTags: ReadonlySet<string>,
     ): ScopedSemanticNogood[] {
       const normalizedActiveTags = new Set(
         Array.from(activeConceptTags, (tag) => tag.trim().toLowerCase()).filter(Boolean),
       );
       return allNogoods.filter((nogood) => {
         if (nogood.status !== "ACTIVE") return false;
         const matchesDecision = nogood.conflictingAssignments.some((p) =>
           activeDecisionIds.has(p.decisionId),
         );
         if (matchesDecision) return true;
         return nogood.conceptTags.some((tag) =>
           normalizedActiveTags.has(tag.trim().toLowerCase()),
         );
       });
     }
     ```
   - `activeDecisionIds` comprises the union of `state.assumptions[].assumptionId`, `candidateDecisionIds`, `state.governing_constraints[].decisionId`, and `state.scored_decisions[].decisionId`.
   - **Full-Ledger Merge at `Node 7`:** `ledgerCommitNode` MUST merge `state.pending_nogood_mutations` into the full workspace `document.nogoods` read from `ctx.workspaceProvider.readDecisionLedger()` via `upsertScopedSemanticNogood` (`Section 2.6` step 3) and MUST NEVER overwrite `document.nogoods` with the cycle-scoped `state.nogoods` subset.

### 3.4. Dual Enforcement: Redacted Semantic Context & Deterministic `Node 5` Hard Veto (`REQ-NOGOOD-04 .. 05`)

```mermaid
flowchart TD
    SCOPED["Cycle-Scoped state.nogoods<br/>(ACTIVE subset, vault-redacted)"] --> L1["Layer 1: Semantic Context Injection<br/>Extract deduplicated conflictPrinciple[] -> activeNogoodPrinciples<br/>Attach to GoverningPriorDecisionContext (Node 3 / Node 5)"]
    SCOPED --> L2["Layer 2: Deterministic Node 5 Hard Veto<br/>findViolatedActiveNogood(decisionId, candidateOptionKey,<br/>state.nogoods, ProvisionalLedgerProjection)"]
    L2 --> CHK{"All r participants satisfied<br/>(candidate + r-1 IN nodes in Projection)?"}
    CHK -- "Yes" --> VETO["Emit ESCALATE_HITL_NOGOOD<br/>Block APPROVE_DIRECT AND APPROVE_CONSERVATIVE<br/>Route via gateG05 -> Node 6 (HITL)"]
    CHK -- "No" --> PASS["Continue Conformal Triage (SRS-06)"]
    VETO --> N6{"Node 6 User Resolution"}
    N6 -- "Bridge Pattern Adopted" --> BR["status = RESOLVED_BY_BRIDGE<br/>resolvedByDecisionId = bridgeId<br/>updatedAt = nowIso (Lifts Veto)"]
    N6 -- "Explicit User Override" --> OV["status = OVERRIDDEN_BY_HITL<br/>updatedAt = nowIso (Lifts Veto)"]
    N6 -- "Preserve Prior" --> KP["Remain ACTIVE; Reject Conflicting Option"]
```

1. **Layer 1 — Redacted Semantic Context (`REQ-NOGOOD-04`):**
   - `GoverningPriorDecisionContext` (`../../src/lib/jev/client.ts`) and `GroundedDecisionEvaluationRequestItem` are extended with `readonly activeNogoodPrinciples?: readonly string[]`.
   - `Node 3` (`rawAssumptionExtractorNode`) and `Node 5` (`rawJevConformalScorerNode`) populate `activeNogoodPrinciples` with deduplicated, `redactVaultPlaintextsForState`-sanitized `conflictPrinciple` strings from `state.nogoods`, allowing `System 2` and `SystemOneProvider` to detect semantic contradictions even when `optionKey` names are rephrased.
2. **Layer 2 — Deterministic `Node 5` Hard Veto (`REQ-NOGOOD-05`):**
   - Pure helper in `../../src/core/agent/atms/invalidation.ts` (invoked by `triageIndependentNoul` in `../../src/lib/jev/conformal-classifier.ts`; see [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) for Pass-1 safety gate ordering):
     ```typescript
     export function findViolatedActiveNogood(
       decisionId: string,
       candidateOptionKey: string,
       activeNogoods: readonly ScopedSemanticNogood[],
       provisionalLedger: Readonly<Record<string, DecisionGraphNode>>,
     ): ScopedSemanticNogood | null {
       for (const nogood of activeNogoods) {
         if (nogood.status !== "ACTIVE") continue;
         const matchesCandidate = nogood.conflictingAssignments.some(
           (p) => p.decisionId === decisionId && p.optionKey === candidateOptionKey,
         );
         if (!matchesCandidate) continue;

         const allOtherParticipantsIn = nogood.conflictingAssignments.every((p) => {
           if (p.decisionId === decisionId) return true;
           const node = provisionalLedger[p.decisionId];
           return (
             node !== undefined &&
             isDecisionNodeActive(node) &&
             node.selectedOptionKey === p.optionKey
           );
         });

         if (allOtherParticipantsIn) {
           return nogood;
         }
       }
       return null;
     }
     ```
   - **Hard Veto Invariant:** Whenever `findViolatedActiveNogood` returns a non-null `ScopedSemanticNogood` for a candidate option in $\{a_{(1)}\} \cup \mathcal{C}_{\text{out}}$ (or a Pass-2 winner per [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md)), `triageIndependentNoul` MUST **block both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`**, returning `action: "ESCALATE_HITL_NOGOOD"`, `status: "UNRESOLVED"`, `reason: "ESCALATE_HITL_NOGOOD"`, and `vetoedByNogoodId: nogood.nogoodId` (matching `NoulTriageResult` in [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md)), and route to `Node 6` (`hitl_clarification_node`) via `gateG05`.
   - **Provisional Projection Synergy:** Because `provisionalLedger` is built via `buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` (`Section 2.5`), newly settled parent decisions $P_{\text{new}}$ and `SEMANTIC_EARLY_CUTOFF` survivors participate accurately in hard-veto checks during the same turn prior to `Node 7`.

## 4. Post-Discovery Lazy Semantic Drift Guard & Evidence Precedence (`ADR-019`)

### 4.1. Direct Body-Only AST Hashing (`HeadingNode.ownBodyHash`) (`REQ-DRIFT-01`)

Files: `../../src/core/ast/heading-slicer.ts`, `../../src/core/workspace/provider.ts`, `../../src/core/workspace/cloud-provider.ts`.

1. **Dual-Hash Contract on `HeadingNode` (`../../src/core/ast/heading-slicer.ts`):**
   - `contentHash: string` (**unchanged `64`-char lowercase hex SHA-256**): covers the full section span from heading $H_k$ up to the next heading of equal or higher level ($L_{\text{next}} \le L_k$), including all nested child subtrees. Retained strictly for `Diff3` 3-way section merging (`../../src/lib/sync/diff3.ts`).
   - `ownBodyHash: string` (**new `32`-char / `128-bit` lowercase hex prefix**): covers exclusively the direct body prose belonging to $H_k$ itself, stopping before the **first subsequent heading $H_{k+1}$ of any level** ($L_{k+1} > L_k$, $L_{k+1} = L_k$, or $L_{k+1} < L_k$).
2. **Exact Span & Normalization Algorithm in `parseMarkdownHeadingTree` (`../../src/core/ast/heading-slicer.ts`):**
   ```typescript
   export const OWN_BODY_HASH_HEX_LENGTH = 32; // 128-bit lowercase hex prefix

   export interface HeadingNode {
     headingSlug: string;
     title: string;
     level: 1 | 2 | 3 | 4 | 5 | 6;
     breadcrumb: string;
     startLine: number;
     endLine: number;
     startOffset: number;
     endOffset: number;
     contentHash: string; // 64-char full-subtree SHA-256 (retained intact for Diff3)
     ownBodyHash: string; // 32-char (128-bit) direct-body-only SHA-256 prefix (ADR-019)
   }
   ```
   Inside the `for (let k = 0; k < rawHeadings.length; k++)` loop in `parseMarkdownHeadingTree`:
   ```typescript
   const bodyStartLineIndex = current.lineIndex + 1;
   const nextAnyHeading = k + 1 < rawHeadings.length ? rawHeadings[k + 1] : null;
   const bodyEndLineIndex = nextAnyHeading
     ? nextAnyHeading.lineIndex - 1
     : lines.length - 1;

   let ownBodyContent = "";
   if (bodyStartLineIndex <= bodyEndLineIndex && bodyStartLineIndex < lines.length) {
     ownBodyContent = content.slice(
       lines[bodyStartLineIndex].startOffset,
       lines[bodyEndLineIndex].endOffset,
     );
   }

   // Normalizes via existing computeSectionHash (strips \0, CRLF/CR -> LF, Unicode NFC,
   // pure browser-safe FIPS 180-4 SHA-256) and truncates to 32-hex (128-bit) prefix.
   const ownBodyHash = computeSectionHash(ownBodyContent).slice(
     0,
     OWN_BODY_HASH_HEX_LENGTH,
   );
   ```
3. **Invariants & Edge Cases:**
   - **Child-Edit Isolation:** Editing prose inside a nested `### H3` or `#### H4` subsection mutates that subsection's `ownBodyHash` and `contentHash` (and its parent `H1`/`H2` `contentHash` for `Diff3`), while leaving the parent `H1`/`H2` `ownBodyHash` bit-identical.
   - **Empty Direct Body:** When `# H1` is immediately followed on the next line by `## H2` (`bodyStartLineIndex > bodyEndLineIndex`), `ownBodyContent = ""` and `ownBodyHash = computeSectionHash("").slice(0, 32)`.
   - **Fence & Frontmatter Safety:** Because `rawHeadings` already skips YAML frontmatter (`---`/`...`) and CommonMark §4.5 fenced code blocks (```` ``` ```` / `~~~`), `#` lines inside code blocks never prematurely terminate the direct body span.
   - **Provider Contract Parity (`../../src/core/workspace/provider.ts` & `cloud-provider.ts`):**
     - `SectionReadResult` adds `readonly ownBodyHash: string` alongside `readonly sectionHash: string`.
     - `CloudPostgresWorkspaceProvider.readSectionByHeading` propagates `ownBodyHash: section.heading.ownBodyHash` directly from `extractSectionBySlug(file.content, headingSlug)` so `listHeadingsTree` and `readSectionByHeading` always emit bit-identical `32`-hex digests.

### 4.2. Evidence Propagation & `2,400`-Char vs. `vault_ref://` Boundary (`REQ-DRIFT-02`)

Files: `../../src/core/agent/reducers.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/core/agent/nodes/search-nodes.ts`.

```typescript
export type SearchEvidenceKind = "section_body" | "lexical_match" | "heading_stub";

export const SEARCH_EVIDENCE_EXCERPT_MAX_CHARS = 2400;

export interface SearchReportEvidence {
  readonly fileId: string;
  readonly headingSlug: string;
  readonly breadcrumb: readonly string[];
  readonly textExcerpt: string;
  readonly vaultRef?: string;
  readonly evidenceKind: SearchEvidenceKind;
  /** 32-character (128-bit) direct-body-only SHA-256 prefix from HeadingNode / SectionReadResult. */
  readonly ownBodyHash?: string;
}
```

- **`readSectionByHeading` Tool Vault-Pointer Assignment Fix (`../../src/core/agent/nodes/search-nodes.ts:108-121`):**
  - When `section.isVaultRef && !isVaultRef(section.contentOrVaultRef)`, the `readSectionByHeading` tool handler MUST capture `const vaultRef = storeEphemeralVaultSection(fileId, headingSlug, section.contentOrVaultRef)` and return `{ ...section, contentOrVaultRef: vaultRef, isVaultRef: true }` so decrypted vault plaintext is never returned verbatim into `result.steps` or `synthesizeSearchReportFromSteps`.
- **`synthesizeSearchReportFromSteps` (`../../src/core/agent/nodes/search-nodes.ts`):**
  1. **`readSectionByHeading`:** Sets `evidenceKind: "section_body"` and `ownBodyHash: section.ownBodyHash`. If `section.isVaultRef || isVaultRef(rawContent)`, stores the opaque pointer (`vault_ref://${fileId}#${headingSlug}`) in both `textExcerpt` and `vaultRef` (zero plaintext stored in `AgentGraphState`); otherwise sets `textExcerpt: rawContent.slice(0, SEARCH_EVIDENCE_EXCERPT_MAX_CHARS)` (raising the prior `500`-char ceiling to `2,400` chars).
  2. **`searchLexicalWithASTBreadcrumb`:** Sets `evidenceKind: "lexical_match"`, propagates `ownBodyHash` if present on `LexicalMatchResult`, retains opaque `vault_ref://` pointers for encrypted matches, and caps unencrypted `textExcerpt` at `2,400` chars.
  3. **`listHeadingsTree`:** Sets `evidenceKind: "heading_stub"`, propagates `ownBodyHash: h.ownBodyHash`, and sets `textExcerpt: "[Heading Level ${h.level}] ${h.title}"`.
- **`runDeterministicFallbackDiscovery` (`../../src/core/agent/nodes/search-nodes.ts` — test-only per [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) §2.4):**
  - Emits identical `evidenceKind` (`"heading_stub"` for `listHeadingsTree`, `"lexical_match"` for `searchLexicalWithASTBreadcrumb`), `ownBodyHash: h.ownBodyHash`, `2,400`-char plaintext excerpts, and opaque `vault_ref://` pointers.
- **Just-in-Time Vault Prompt Budget:** Whenever an encrypted `SearchReportEvidence` entry is dereferenced via `resolveVaultRefJustInTime(..., { maxChars: 2400 })` (`../../src/lib/vault/ephemeral-memory-map.ts`) inside `Node 2` drift adjudication, `Node 3`, or `Node 5`, the transient RAM plaintext string is truncated to `<= 2,400` characters exclusively for LLM prompt assembly (never truncating `mergeSectionThreeWay` Diff3 inputs in [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md) §4.3) and wiped upon request scope exit (`zeroOutEphemeralVaultMemory`).

### 4.3. Deterministic `reduceSearchReport` Precedence (`REQ-DRIFT-03`)

File: `../../src/core/agent/reducers.ts`.

Deduplication keyed by `${entry.fileId}:${entry.headingSlug}` MUST enforce strict rank precedence:

$$\text{section\_body }(3) > \text{lexical\_match }(2) > \text{heading\_stub }(1)$$

```typescript
export const SEARCH_EVIDENCE_KIND_RANK: Readonly<Record<SearchEvidenceKind, number>> = {
  section_body: 3,
  lexical_match: 2,
  heading_stub: 1,
};

function getEvidenceRank(entry: SearchReportEvidence): number {
  return SEARCH_EVIDENCE_KIND_RANK[entry.evidenceKind ?? "heading_stub"] ?? 1;
}

function mergeEvidenceEntry(
  existing: SearchReportEvidence | undefined,
  incoming: SearchReportEvidence,
): SearchReportEvidence {
  if (!existing) return incoming;

  const existingRank = getEvidenceRank(existing);
  const incomingRank = getEvidenceRank(incoming);

  if (incomingRank > existingRank) {
    return {
      ...incoming,
      ownBodyHash: incoming.ownBodyHash ?? existing.ownBodyHash,
    };
  }
  if (incomingRank < existingRank) {
    // Preserve higher-rank body/lexical excerpt and vaultRef; backfill missing ownBodyHash only.
    return existing.ownBodyHash
      ? existing
      : { ...existing, ownBodyHash: incoming.ownBodyHash };
  }
  // Equal rank: prefer fresher read while preserving ownBodyHash if incoming omitted it.
  return {
    ...incoming,
    ownBodyHash: incoming.ownBodyHash ?? existing.ownBodyHash,
  };
}
```

- **Downstream Grounding Contract ([`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md)):** `bodyEvidenceCount` in `Node 5` counts exclusively `search_report.evidenceItems` where `entry.evidenceKind !== "heading_stub"`, ensuring metadata-only heading stubs never satisfy body-grounding gates.

### 4.4. Post-`Node 2` $O(N)$ Local Closure Check, Lazy Fetch & Selective `SystemOneProvider` (`REQ-DRIFT-04`)

File: `../../src/core/agent/nodes/search-nodes.ts` (executed at `rawSearchDiscoveryNode` exit immediately before returning `stateDelta` to `gateG02`).

```mermaid
sequenceDiagram
    participant N2 as Node 2 (search_discovery_node)
    participant DAG as dag.ts (getSectionGoverningDecisions)
    participant WS as IWorkspaceProvider (readSectionByHeading)
    participant S1 as SystemOneProvider (withMeteredNodeGate)
    participant ST as AgentGraphState
    participant N7 as Node 7 (ledger_commit_node)

    N2->>DAG: For each inspected (fileId, headingSlug) with ownBodyHash:<br/>getSectionGoverningDecisions(ledger, { fileId, headingSlug, includeInactive: false })
    DAG-->>N2: Active IN directNodes + loadBearingAncestors (0 LLM calls, O(N))
    N2->>N2: Compare stored AnchoredSectionTarget.ownBodyHash vs. current ownBodyHash
    alt All hashes match (or no stored hash)
        N2->>ST: 0 SystemOneProvider calls; 0 drift mutations
    else Hash mismatch detected on >= 1 section
        opt Best search_report entry is "heading_stub"
            N2->>WS: Lazy readSectionByHeading(fileId, headingSlug) for mismatched section ONLY
            WS-->>N2: SectionReadResult (plaintext or vault_ref:// + ownBodyHash)
        end
        N2->>S1: Batched section_edit_invalidates_decision (noul)<br/>(deref vault_ref:// in RAM, <= 2,400 chars)
        S1-->>N2: Per-(decision, section) drift verdict
        alt Cosmetic / formatting edit (negative)
            N2->>ST: Stage PendingHashRefresh in state.pendingHashRefreshes<br/>(0 DB writes; remain IN; 0 weight penalty)
            ST->>N7: Atomic commit at next Node 7 traversal
        else Confirmed semantic drift (positive)
            N2->>ST: Mark node semanticDrift = true, lifecycleStatus = STALE<br/>(W_grounding* 7.0->2.5, W_empirical* -4; enqueue revalidation)
            ST->>N7: On settlement: semanticDrift = false, set driftResolvedAt,<br/>refresh ownBodyHash, restore IN & full weights
        end
    end
```

1. **Step 1 — $O(N)$ Local Closure Lookup (`0` LLM Calls):**
   - Merge `state.search_report` with the newly synthesized `searchReport` via `reduceSearchReport`.
   - For each unique `(fileId, headingSlug)` in `mergedReport.evidenceItems` carrying a `32`-hex `ownBodyHash`:
     - Call `getSectionGoverningDecisions(ledgerDoc, { fileId, headingSlug, includeInactive: false })` (`IN`-only per `REQ-HTMS-02`).
     - For each returned governing `DecisionGraphNode` (`allGoverningNodes`), inspect its `affectedSections` entry matching `(fileId, headingSlug)`.
     - If `storedTarget.ownBodyHash` is defined and `storedTarget.ownBodyHash !== inspectedEntry.ownBodyHash`, enqueue `{ decision, targetSection: storedTarget, currentHash: inspectedEntry.ownBodyHash, evidence: inspectedEntry }` into `mismatchedCandidates`.
   - If `mismatchedCandidates.length === 0`, return immediately with `0` `SystemOneProvider` calls and `0` drift mutations.
2. **Step 2 — Lazy `readSectionByHeading` Fetch for `"heading_stub"` Mismatches:**
   - For each distinct `(fileId, headingSlug)` present in `mismatchedCandidates` whose best `mergedReport` entry has `evidenceKind === "heading_stub"`:
     - Invoke `ctx.workspaceProvider.readSectionByHeading(fileId, headingSlug)` **exclusively for that mismatched section** (never reading hash-matched or unrelated sections).
     - Upgrade the section's evidence item in `searchReport` to `evidenceKind: "section_body"`, preserving opaque `vault_ref://` pointers for encrypted files (storing plaintext only inside `EphemeralVaultMemoryMap` via `storeEphemeralVaultSection`).
3. **Step 3 — Selective Metered `SystemOneProvider` Adjudication:**
   - Compile a single batched `SystemOneProvider` request (`../../src/lib/jev/client.ts`; batching/chunking rules per [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md) / [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md)) evaluating `section_edit_invalidates_decision` (`noul`) for every item in `mismatchedCandidates`.
   - **Single-Layer Node Metering:** Because `searchDiscoveryNode` (`Node 2`) is already wrapped in `withMeteredNodeGate("search_discovery_node", "system2", ...)` (`../../src/lib/metering/node-gate.ts`), token usage from selective `SystemOneProvider` drift adjudication aggregates directly into `Node 2`'s outer `withMeteredNodeGate` `actualTotalCostMicro` settlement (no nested double-gating; aligned with [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md)).
   - Dereference any `vault_ref://` pointer transiently via `resolveVaultRefJustInTime` truncated to `2,400` chars exclusively inside the transient prompt payload.

### 4.5. Transient Staging (`state.pendingHashRefreshes`) & Confirmed Drift Transitions (`REQ-DRIFT-05`)

Files: `../../src/core/agent/state.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`.

```typescript
export interface PendingHashRefresh {
  readonly decisionId: string;
  readonly fileId: string;
  readonly headingSlug: string;
  readonly previousOwnBodyHash: string;
  readonly updatedOwnBodyHash: string;
}
```

- **`AgentGraphState` Extensions (`../../src/core/agent/state.ts`):**
  - `readonly pendingHashRefreshes: PendingHashRefresh[]` — deduplicated by `${decisionId}:${fileId}:${headingSlug}` via `reducePendingHashRefreshes` (last-write wins; **preserved across turns by `Node 1`** so cosmetic refreshes staged on read-only/fast-edit turns survive until committed and cleared to `[]` by `Node 7`).
  - `readonly cutoff_surviving_ids: string[]` — deduplicated IDs of `STALE` children restored by `SEMANTIC_EARLY_CUTOFF`.
  - `readonly prose_ref_sync_targets: SectionInvalidationTarget[]` — deduplicated `proseRefSyncOnly: true` section targets emitted alongside `SEMANTIC_EARLY_CUTOFF` (abstract `topicSlug`/`optionKey` sync only; cleared by `Node 7` after building `invalidation_map`).
  - `readonly deferredStaleDecisionIds: string[]` — deduplicated IDs of unvisited `STALE` descendants remaining after `MAX_REVALIDATION_WAVES = 4`.
  - `readonly nogoods: ScopedSemanticNogood[]` — cycle-scoped `ACTIVE` nogood subset (`Section 3.3`).
  - `readonly pending_nogood_mutations: ScopedSemanticNogood[]` — turn-local nogood admissions and status transitions (`RESOLVED_BY_BRIDGE` / `OVERRIDDEN_BY_HITL`) folded into full persisted `document.nogoods` at `Node 7` (cleared on turn start in `Node 1` and on commit in `Node 7`).
- **Strict Zero-DB-Write Rule at `Node 2` & Intent-Aware Drift Routing (`SRS-01` §3.2 `G-02`):**
  - **Cosmetic / Formatting Edit (`section_edit_invalidates_decision` negative):** `Node 2` performs **zero database or ledger writes**. It leaves `lifecycleStatus === "IN"`, leaves `semanticDrift = false`, applies `0` weight penalty, and emits `{ decisionId, fileId, headingSlug, previousOwnBodyHash, updatedOwnBodyHash }` into `stateDelta.pendingHashRefreshes`. `Node 1` preserves `pendingHashRefreshes` across turns, and the next `Node 7` (`ledger_commit_node`) traversal applies all `pendingHashRefreshes` atomically inside `decisions.ledger.json` under `OCC` + `E2EE` (`Section 2.6`) and clears the queue.
  - **Confirmed Semantic Drift (`section_edit_invalidates_decision` positive):** `Node 2` emits an updated copy of the affected node in `stateDelta.master_ledger` with `semanticDrift: true` and `lifecycleStatus: "STALE"`, causing `W_grounding*` to attenuate (`7.0 -> 2.5`) and `W_empirical*` to incur the `-4` drift penalty (clamped $\ge 0$) per [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) §2.1, with deterministic downstream routing coordinated with [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md) §3.2 (`G-02`):
    - **Architectural / Mutation Intents (`G-02 -> Node 3`):** Enqueues the drifted `STALE` governing decision IDs into `stale_regeneration_queue` (or `assumptions` with `revalidationOrigin: "ATMS_STALE_RESCORE"`) so `Node 5` re-evaluates them and `Node 7` clears `semanticDrift` and records `driftResolvedAt` prior to commit.
    - **`FAST_LOCAL_EDIT` Targeting a Drifted Section (`G-02 -> Node 3`):** If confirmed semantic drift affects a governing decision anchored to a target/inspected section, `G-02` escalates the turn from `Node 8` to `Node 3` and enqueues the drifted `STALE` governing decision IDs into `stale_regeneration_queue` (or `assumptions` with `revalidationOrigin: "ATMS_STALE_RESCORE"`) so the drifted governing decision is revalidated in `Node 5` and settled in `Node 7` before `Node 8` mutates the document.
    - **Read-Only Queries (`WORKSPACE_READ_SEARCH` / `DECISION_LEDGER_QUERY`, `G-02 -> Node 9`):** Does not trigger a mutating pipeline or `Node 7` write; instead, `Node 9` surfaces the confirmed drifted decision(s) to the user as a **non-blocking advisory warning** in the analytical response.
  - **Drift Resolution in `Node 7`:** Upon re-grounding/settlement of a drifted decision in `ledgerCommitNode`, `Node 7` sets `semanticDrift: false`, records `driftResolvedAt: nowIso`, updates `AnchoredSectionTarget.ownBodyHash` to the current `32`-hex digest, transitions `lifecycleStatus: "IN"`, and recomputes restored `W_grounding*` (`7.0`) and `W_empirical*` weights atomically.

## 5. Verification & Acceptance Criteria

All new and extended suites MUST pass deterministically under `npm run test` (`vitest.config.mts`, pure in-memory, zero network calls) with `0` artificial mocks in integration boundaries.

### 5.1. `Elixent HTMS` Verification Matrix (`../../src/test/agent/`)

Target suites: `../../src/test/agent/htms-nogood-and-drift-guard.test.ts` and `../../src/test/agent/weight-engine-v2-and-post-settlement-gate.test.ts`, extending `../../src/test/agent/atms-dag-and-cascade.test.ts` and `../../src/test/agent/decision-ledger-v2-and-weight-gate.test.ts`.

| Case ID | Requirement | Verification Scenario & Mandatory Assertion |
| :--- | :--- | :--- |
| **`HTMS-T01`** | `REQ-HTMS-01`, `REQ-HTMS-03` | **Odd-Loop Impossibility & Positive Justification:** Verify `PositiveJustification` accepts `inList` only (no `outList`), `normalizeLedgerGraphIntegrity` strips `OVERRIDES` edges from `dependsOn`/`dependedBy`/`inList`, and `assertAcyclicDecisionGraph` completes in $O(\|V\|+\|E\|)$ while ignoring `OVERRIDES` back-edges between `P_new` and `P_old`. |
| **`HTMS-T02`** | `REQ-HTMS-03` | **Graceful Pre-Commit Cycle Guard (`Node 4` vs. Corrupted Storage):** Proposing a cycle-closing `DEPENDS_ON` / `REFINES` edge in `Node 4` downgrades the edge to `{ edgeStrength: "SOFT_ALIGNMENT", cycleGuardDowngraded: true, source: "CYCLE_GUARD_DOWNGRADE" }` excluded from `inList`/`dependsOn`/`dependedBy`/`EE2` without throwing in `Node 7`; proposing an irreconcilable `CORE_ARCHITECTURAL` `HARD_PREREQUISITE` cycle (`confidence >= 0.85`) emits an `HITL` question card; feeding a manually corrupted cyclic ledger JSON directly to `assertAcyclicDecisionGraph` still throws `ATMS Decision Graph cycle detected`. |
| **`HTMS-T03`** | `REQ-HTMS-02` | **5-Consumer `IN`-Only Isolation:** Seed a ledger containing `IN`, `STALE`, `OUT`, and `SUPERSEDED` nodes; assert `document-writer-node.ts`, `direct-response-node.ts`, all 4 `dag.ts` tools (`searchDecisionLedger`, `getDecisionNodeDetails`, `traverseDecisionDependencies`, `getSectionGoverningDecisions`), `candidate-retriever.ts` (`collectEligibleLedgerNodes`), and `DecisionGraphExplorer` return exclusively `IN` nodes by default (`includeInactive = false`) and expose inactive history when `includeInactive = true`. |
| **`HTMS-T04`** | `REQ-HTMS-04`, `REQ-HTMS-05` | **Non-Destructive `Mark-Stale` & Pure Provisional Projection:** Verify `resolveATMSCascadeBFS` marks parent $P$ and direct children $C$ `STALE` without deleting them or mutating input `linkedAssumptions`/`masterLedger`; verify `buildProvisionalLedgerProjection(masterLedger, scoredDecisions, ledgerEdges, cutoffSurvivingIds)` exposes settled `P_new` as `IN` with updated `changeWeight.baseTotal` ($W_{\text{base}}$), performs `0` DB writes, and leaves input `masterLedger` bit-identical. |
| **`HTMS-T05`** | `REQ-HTMS-06` | **`Node 7` Atomic Commit & Wave-4 `deferredStaleDecisionIds`:** Verify `ledgerCommitNode` excludes `cutoff_surviving_ids` from `invalidation_map`, preserves `proseRefSyncOnly: true` targets, persists full `DirectedDecisionEdge` metadata (`edgeStrength`, `confidence`, `justification`, `OVERRIDES`) and compacted `SUPERSEDED` nodes (`v2.1.0`, no `decisions` mirror), and forwards Wave-4 `state.deferredStaleDecisionIds` to `Node 8`/`Node 9`/`HITL` so residual `STALE` descendants are explicitly disclosed. |

### 5.2. `ScopedSemanticNogood` Verification Matrix (`../../src/test/agent/`)

Target suites: `../../src/test/agent/htms-nogood-and-drift-guard.test.ts`, extending `../../src/test/agent/checkpoint-serializer.test.ts`.

| Case ID | Requirement | Verification Scenario & Mandatory Assertion |
| :--- | :--- | :--- |
| **`NOGOOD-T01`** | `REQ-NOGOOD-01` | **Arity, Distinctness & Confidence Admission Guard:** Verify `ScopedSemanticNogoodSchema` / `isValidNogoodCandidate` rejects $r = 1$, $r = 4$, duplicate `decisionId` (`d_1 === d_2`), and `VERIFIED_RELATIONAL_CONFLICT` with `confidence = 0.89`; accepts $r \in \{2, 3\}$ with distinct `decisionId`s and `confidence >= 0.90` (or `USER_EXPLICIT_HITL`). |
| **`NOGOOD-T02`** | `REQ-NOGOOD-02` | **Subsumption & `500`-Record Deterministic Cap:** Insert 2-element nogood `{(d1, a), (d2, b)}` after 3-element superset `{(d1, a), (d2, b), (d3, c)}` and assert the 3-element superset is pruned; re-inserting the 3-element superset is rejected as subsumed; inserting `520` minimal `ACTIVE` nogoods caps `ACTIVE` count at exactly `500` in deterministic priority order (`USER_EXPLICIT_HITL` > smaller arity > higher confidence > newer `createdAt`). |
| **`NOGOOD-T03`** | `REQ-NOGOOD-03` | **`conflictPrinciple` Vault Plaintext Leak Guard & Cycle Scoping:** Within `runWithEphemeralVaultScope`, store a secret plaintext (`>= 4` chars), pass a `conflictPrinciple` and `rationale` containing that secret through `redactVaultPlaintextsForState`, store the resulting nogood in `state.nogoods`, and assert `encryptAgentGraphState(state)` passes `assertNoVaultPlaintextLeak` without throwing `CheckpointVaultLeakError`; assert `selectCycleScopedNogoods` excludes unrelated workspace nogoods from checkpointed `state.nogoods`. |
| **`NOGOOD-T04`** | `REQ-NOGOOD-04`, `REQ-NOGOOD-05` | **Dual Enforcement (`activeNogoodPrinciples` + `ESCALATE_HITL_NOGOOD` Hard Veto):** Assert `GoverningPriorDecisionContext` carries vault-redacted `activeNogoodPrinciples`; assert `findViolatedActiveNogood` / `triageIndependentNoul` deterministically blocks **both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`** with `ESCALATE_HITL_NOGOOD` when a candidate option completes an `ACTIVE` nogood against an `IN` decision in `buildProvisionalLedgerProjection`; assert transitioning the nogood to `RESOLVED_BY_BRIDGE` (with `resolvedByDecisionId`) or `OVERRIDDEN_BY_HITL` lifts the veto cleanly. |

### 5.3. Lazy Semantic Drift Guard Verification Matrix (`../../src/test/workspace/` & `../../src/test/agent/`)

Target suites: `../../src/test/workspace/own-body-hash-and-ledger-occ.test.ts` alongside existing `../../src/test/workspace/ast-heading-slicer.test.ts`, plus `../../src/test/agent/htms-nogood-and-drift-guard.test.ts` and `../../src/test/agent/reducers-and-state.test.ts`.

| Case ID | Requirement | Verification Scenario & Mandatory Assertion |
| :--- | :--- | :--- |
| **`DRIFT-T01`** | `REQ-DRIFT-01` | **`H3` Edit Isolation & `ownBodyHash` Invariants:** Mutate prose inside an `### H3` subsection beneath `# H1` / `## H2`; assert `H3.ownBodyHash`, `H3.contentHash`, `H2.contentHash`, and `H1.contentHash` all change (preserving `Diff3`), while `H1.ownBodyHash` and `H2.ownBodyHash` remain bit-identical (`32`-hex lowercase); verify CRLF vs. LF and NFC equivalence, empty-body adjacent headings, and `#` inside fenced code blocks ignored. |
| **`DRIFT-T02`** | `REQ-DRIFT-02`, `REQ-DRIFT-03` | **`2,400`-Char Parity, `vault_ref://` Safety & `reduceSearchReport` Precedence:** Assert `synthesizeSearchReportFromSteps` and `runDeterministicFallbackDiscovery` propagate `ownBodyHash`, `evidenceKind`, `2,400`-char plaintext excerpts, and opaque `vault_ref://` pointers (zero plaintext in `AgentGraphState`); assert `reduceSearchReport` enforces `section_body(3) > lexical_match(2) > heading_stub(1)` so a subsequent `heading_stub` never overwrites an existing `section_body` or `lexical_match` while retaining `ownBodyHash`. |
| **`DRIFT-T03`** | `REQ-DRIFT-04` | **Zero-LLM Fast Path & `"heading_stub"` Lazy Body Read:** When all inspected sections match stored `AnchoredSectionTarget.ownBodyHash`, assert `SystemOneProvider` invocation count is `0`; when a hash mismatch is detected on a section whose best `search_report` entry is `"heading_stub"`, assert `ctx.workspaceProvider.readSectionByHeading` is invoked lazily **for that mismatched section only** prior to `section_edit_invalidates_decision`. |
| **`DRIFT-T04`** | `REQ-DRIFT-05` | **Cosmetic `pendingHashRefreshes` -> `Node 7` vs. Confirmed Drift Attenuation & Resolution:** On a negative `section_edit_invalidates_decision` verdict (cosmetic edit), assert `writeDecisionLedger` call count in `Node 2` is `0`, `lifecycleStatus` remains `"IN"`, weight penalty is `0`, `state.pendingHashRefreshes` holds the new `32`-hex hash, and `Node 7` persists the refreshed hash atomically; on a positive drift verdict, assert `IN -> STALE`, `semanticDrift = true`, `W_grounding*` decays (`7.0 -> 2.5`) and `W_empirical*` incurs `-4`, and subsequent `Node 7` settlement sets `semanticDrift = false`, stamps `driftResolvedAt`, refreshes `ownBodyHash`, and restores full weights. |
