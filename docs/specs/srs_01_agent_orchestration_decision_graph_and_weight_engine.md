# Software Requirements Specification (SRS-01): Agent Orchestration Engine, Canonical Decision Graph (`decisions.ledger.json`), and Deterministic Change Weight Gate

| Standard Field              | Approved Value                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Document ID** | `ELIXENT-SRS-01-ORCHESTRATION` |
| **Classification**          | `SOFTWARE REQUIREMENTS SPECIFICATION (SUBSYSTEM 1 OF 6)`                                                                                                                                                                                                                                                                                                                                                                                                |
| **Governing ADRs**          | [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md) , [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) , [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) , [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)  |
| **Companion ADRs**          | [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) |
| **Companion SRS**           | [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md) · [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md) · [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md) · [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) · [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) |
| **Reference Baseline**      | `Elixent v0.29.0` (`Vite 6 SPA + TanStack Router + Hono RPC`)                                                                                                                                                                                                                                                                                                                                                                                   |
| **Target Repository Scope** | `../../src/core/agent/engine/runner.ts`, `../../src/core/agent/state.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/graph.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/core/agent/nodes/**`, `../../src/core/agent/atms/**`, `../../src/core/agent/tools/decision-graph-tools.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/server/db/schema/agent-checkpoints.ts`, `../../src/server/routes/agent.routes.ts` |
| **Status**                  | `Baseline Implemented (v0.29.0); Phase 2 HTMS/Weight/Schemas Implemented (v0.31.0); Phase 3 v: 2 Gzip Checkpoints, 29-Channel State, Precedence/Cycle Reducers, NodeTokenUsage & maxSuperSteps = 35 Implemented (v0.32.0); Phase 5 9+1 Canonical Nodes, PSVG, Lazy Drift Guard, Node 7 Atomic OCC Rebase, Fail-Closed Boundaries & Hono SSE Route Implemented (v0.34.0); Phase 6 Client UX & Dev Server Hardening Implemented (v0.35.0); Phase 7 Verification Suites & Playwright E2E Journeys Verified (v0.36.0)` |

## 1. Purpose, Scope & Architectural Traceability

This Software Requirements Specification (**SRS-01**) defines the exact functional contracts, TypeScript/Zod interfaces, state-machine execution rules, routing predicates, ledger wire-format rules, and mathematical formulas for the **Elixent Agent Orchestration Engine, Canonical Decision Graph, and Deterministic Change Weight Gate**. Contracts introduced for the stabilization milestone are explicitly tagged **`(Planned / New)`** to distinguish them from the verified `v1.1` baseline (`Elixent v0.29.0`).

| Requirement Group | Governing ADR(s) | Target Source Modules | Core Engineering Objective |
| :--- | :--- | :--- | :--- |
| **`REQ-ORCH-01 .. 06`** | [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md) , [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) | `../../src/core/agent/engine/runner.ts`, `../../src/core/agent/state.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/server/db/schema/agent-checkpoints.ts` | Run the zero-LangGraph `Elixent Native Graph Engine` with single-table encrypted checkpoints, `v: 2` `gzip` pre-encryption compression `(Planned / New)`, vault plaintext redaction `(Planned / New)`, typed node metering returns (`usage` / `actualTotalCostMicro`) `(Planned / New)`, expanded `maxSuperSteps = 35` `(Planned / New)`, and master state-channel reducers synced with `SRS-05` and `SRS-06`. |
| **`REQ-TOPO-01 .. 08`** | [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) , [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) | `../../src/core/agent/graph.ts`, `../../src/core/agent/nodes/**`, `../../src/server/routes/agent.routes.ts` | Enforce the 9 Replay-Safe Canonical Nodes plus metered `post_settlement_viability_gate_node` (`MAX_REVALIDATION_WAVES = 4`) `(Planned / New)`, deterministic routing gates (`G-01..G-06`, `G-05` mixed-batch priority, `gateAfterHitlClarification` ID comparison, `G-06` non-empty mutation guard), and Fail-Closed node error boundaries (`Nodes 1, 2, 3, 9`) `(Planned / New)`. |
| **`REQ-LEDGER-01 .. 03`** | [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) , [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) | `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/tools/decision-graph-tools.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts` | Upgrade `decisions.ledger.json` to compact `v2.1.0` (`<= 3.75 MB` pre-Base64 / `1,200–1,500` active nodes sharding trigger) `(Planned / New)`, enforce `Node 7` atomic `OCC` `1-shot Rebase` & persistence completeness `(Planned / New)`, retire legacy `project_decision_ledger` stubs, and expose `IN`-only default filtering on the 4 deterministic graph tools (`DecisionGraphExplorer` UI is owned by `SRS-03` `REQ-GRAPH-UI-01..04`). |
| **`REQ-EPIST-01 .. 03`** | [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md) | `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts` | Enforce strict pre-adjudication epistemic neutrality (`NeutralOptionSchema` with zero pre-scoring `rationaleAndPremises`), evidence-grounded evaluation payloads, and redacted post-adjudication rationale synthesis while delegating `SystemOneProvider` transport and Dual-Space Conformal Triage to `SRS-06`. |
| **`REQ-WEIGHT-01 .. 04`** | [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)  | `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/atms/candidate-retriever.ts`, `../../src/core/agent/atms/relational-linker.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts` | Implement the 6-component locally monotonic weight model (`36 / 22 / 20 / 10 / 7 / 5`), `Post-Order DFS` Gated Hard-Edge AGM `EE2` (`baseTotal` vs. `effectiveTotal`), permanent `impactTier` / `Node 7` `isLoadBearing` SSOT, three-zone relational confidence routing (`0.45 / 0.70`), `is_explicit_user_override_request` dual safety check, and single-pass $O(N)$ hybrid candidate retrieval (`K <= 6`) `(Planned / New)`. |

### 1.1. Inter-Subsystem Ownership & Delegation Boundaries

To preserve Single Source of Truth (`SSOT`) boundaries across all six specifications without duplication:

- **[`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md):** Owns `workspaces` / `files` database schemas, `IWorkspaceProvider` / `CloudPostgresWorkspaceProvider` SQL `OCC` implementation (`readDecisionLedger(): Promise<DecisionLedgerReadResult>`, `writeDecisionLedger`), `SectionReadResult.ownBodyHash` propagation, and the `vault_ref://` ephemeral memory bridge (`redactVaultPlaintextsForState`).
- **[`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md):** Owns browser SSE stream rendering (`useAIStream`, `AgentChatPanel`), `HITLQuestionCard` UI pagination (`5`/page) and `"Show all options"` disclosure, `DecisionGraphExplorer` UI, and `Two-Tier Undo` / `GhostHunk` lifecycle.
- **[`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md):** Owns `withMeteredNodeGate` Redis Lua reservation/settlement scripts, `ModelRegistryEntry` rate derivation, multi-key rotation, and circuit-breaker policies.
- **[`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md):** Owns `Elixent HTMS` 4-state lifecycle transitions (`IN | STALE | OUT | SUPERSEDED`), `PositiveJustification`, graceful pre-commit cycle guard (`evaluatePreCommitCycleGuard`), non-destructive `Mark-Stale` (`resolveATMSCascadeBFS`), `buildProvisionalLedgerProjection`, `ScopedSemanticNogood` schema/subsumption/Hard Veto, and the Post-Discovery Lazy Semantic Drift Guard (`HeadingNode.ownBodyHash`, `reduceSearchReport` precedence, `pendingHashRefreshes`).
- **[`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md):** Owns `SystemOneProvider` transport, Arabic/RTL locale routing, chunked batching (`<= 80` / `<= 25` Qs), `$0`-output `Lazy Consumption` predicates, Dual-Space Conformal Triage (`triageIndependentNoul`, `triageComparativeChoice`), `ClarificationQuestionItemSchema` guarded HITL pruning metadata, `CalibrationStore` offline calibration & dual-layer `userId` drift monitoring, and Popperian Gates #1–#7.

---

## 2. Native Graph Runtime & Checkpoint Specification (`ADR-009`)

### 2.1. Removal of `@langchain/*` Dependencies (`REQ-ORCH-01`) *(Implemented)*

1. `../../package.json` MUST remain free of `@langchain/langgraph`, `@langchain/core`, and `@langchain/langgraph-checkpoint-postgres`.
2. `../../src/server/db/schema/agent-checkpoints.ts` is the sole persisted checkpoint schema, permanently superseding the retired 3-table `PostgresSaver` layout.

### 2.2. Consolidated Encrypted Checkpoint Schema, `v: 2` `gzip` Envelope & Vault Guard (`REQ-ORCH-02`)

Files: `../../src/server/db/schema/agent-checkpoints.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`.

1. **Table Schema (`agent_checkpoints`, Implemented):**
   ```typescript
   export const agentCheckpoints = pgTable(
     "agent_checkpoints",
     {
       threadId: text("thread_id").notNull(),
       stepIndex: integer("step_index").notNull(),
       workspaceId: uuid("workspace_id")
         .notNull()
         .references(() => workspaces.id, { onDelete: "cascade" }),
       userId: uuid("user_id")
         .notNull()
         .references(() => users.id, { onDelete: "cascade" }),
       nodeId: text("node_id").notNull(),
       status: text("status")
         .$type<"RUNNING" | "INTERRUPTED" | "COMPLETED" | "FAILED">()
         .notNull(),
       nextNodeId: text("next_node_id"),
       interruptReason: text("interrupt_reason").$type<
         | "HITL_CLARIFICATION_REQUIRED"
         | "FILE_DELETION_APPROVAL_REQUIRED"
         | "ANTI_DOMINO_CONFIRMATION_REQUIRED"
         | "INSUFFICIENT_CREDITS"
         | null
       >(),
       encryptedStateBlob: bytea("encrypted_state_blob").notNull(),
       createdAt: timestamp("created_at").defaultNow().notNull(),
     },
     (table) => [
       primaryKey({ columns: [table.threadId, table.stepIndex] }),
       index("idx_agent_checkpoints_workspace_thread").on(
         table.workspaceId,
         table.threadId,
       ),
     ],
   );
   ```

2. **`EncryptedCheckpointEnvelope` `v: 2` (`gzip` Before `AES-256-GCM`) & `v: 1` Read Compat *(Planned / New)*:**
   ```typescript
   export interface EncryptedCheckpointEnvelopeV1 {
     readonly __elixentEncrypted: true;
     readonly v: 1;
     readonly alg: "AES-256-GCM";
     readonly innerType: string;
     readonly iv: string;  // Base64 12-byte IV
     readonly tag: string; // Base64 16-byte GCM auth tag
     readonly ct: string;  // Base64 ciphertext of uncompressed UTF-8 JSON
   }

   export interface EncryptedCheckpointEnvelopeV2 {
     readonly __elixentEncrypted: true;
     readonly v: 2;
     readonly alg: "AES-256-GCM";
     readonly encoding: "gzip";
     readonly innerType: string;
     readonly iv: string;  // Base64 12-byte IV
     readonly tag: string; // Base64 16-byte GCM auth tag
     readonly ct: string;  // Base64 ciphertext of gzip-compressed UTF-8 JSON
   }

   export type EncryptedCheckpointEnvelope =
     | EncryptedCheckpointEnvelopeV1
     | EncryptedCheckpointEnvelopeV2;
   ```
   - **Write Pipeline (`encryptAgentGraphState`):**
     1. Serialize `AgentGraphState` to UTF-8 JSON (`const serializedStr = JSON.stringify(state)`).
     2. Run fail-closed `assertNoVaultPlaintextLeak(serializedStr)` (see rule 3 below).
     3. Apply `zlib.gzipSync(Buffer.from(serializedStr, "utf-8"))` **strictly prior to `AES-256-GCM` encryption** (never compress ciphertext).
     4. Encrypt compressed bytes using `HKDF-SHA-256` derived 256-bit key (`info = "elixent:v1:checkpoint-encryption"`), 12-byte random IV, 16-byte GCM auth tag, and AAD binding (`elixent:v1:checkpoint:${innerType}`), emitting an `EncryptedCheckpointEnvelopeV2` (`v: 2, encoding: "gzip"`). Based on projected multi-step turn benchmarks, pre-encryption `gzip` reduces write volume by `~75%–85%` (`~60 MB/turn -> ~9–12 MB/turn` estimated) while keeping $O(1)$ single-row resume.
   - **Backward-Compatible Read Pipeline (`isEncryptedCheckpointEnvelope` & `decryptAgentGraphState`):**
     - `isEncryptedCheckpointEnvelope` MUST accept both `v: 1` (without `encoding`) and `v: 2` (requiring `encoding === "gzip"`).
     - `decryptAgentGraphState` decrypts via `AES-256-GCM` with identical AAD verification; when `parsed.v === 2`, it executes `zlib.gunzipSync(decryptedBuffer)` prior to `JSON.parse`, while `parsed.v === 1` parses `decryptedBuffer.toString("utf-8")` directly.

3. **Two-Stage Zero-Knowledge Vault Plaintext Boundary *(Baseline Assert Implemented; Redaction Planned / New)*:**
   - **Stage 1 — Pre-State Redaction *(Planned / New)*:** Any node emitting narrative or constraint text into state-persisted fields (`selectionRationale`, `conflictPrinciple`, `rationale`, `activeNogoodPrinciples`) MUST pass those strings through `redactVaultPlaintextsForState` (`../../src/lib/vault/ephemeral-memory-map.ts`, [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md) §4.3, [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §3.3) before returning `stateDelta`.
   - **Stage 2 — Fail-Closed Leak Assertion (`assertNoVaultPlaintextLeak`, Implemented):** Executed inside `encryptAgentGraphState` prior to `gzip` and encryption. Retrieves all active decrypted ephemeral vault strings via `getActiveEphemeralVaultPlaintexts()` (`../../src/lib/vault/ephemeral-memory-map.ts`); ignores opaque `vault_ref://` pointers and throws `CheckpointVaultLeakError` (`code = "VAULT_PLAINTEXT_LEAK_DETECTED"`) if any active vault plaintext of length **`>= 4` characters** (raw, trimmed, or JSON-escaped) appears anywhere in the serialized state JSON.

### 2.3. Separation of `AgentRuntimeContext`, Metering Returns & `ElixentNativeGraphRunner` (`REQ-ORCH-03`)

File: `../../src/core/agent/engine/runner.ts`

```typescript
export interface AgentRuntimeContext {
  readonly userId: string;
  readonly workspaceId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly permissionMode: AgentPermissionMode;
  readonly selectedSystem2ModelId: string;
  readonly workspaceProvider: IWorkspaceProvider;
  readonly ephemeralVaultPayloads: ReadonlyMap<string, string>;
  readonly liveDocumentSnapshots: ReadonlyMap<string, string>;
  readonly emitSseEvent: (event: AgentStreamEvent) => void;
  readonly abortSignal: AbortSignal;
  /**
   * Optional on initial caller construction (`agent.routes.ts`); injected by
   * `ElixentNativeGraphRunner.stream` (`currentStepIndex: stepIndex`, Implemented)
   * prior to each node invocation so `withMeteredNodeGate` (`SRS-04` §3.4, Planned / New)
   * binds `stepAttempt = options?.stepAttempt ?? ctx.currentStepIndex ?? 1` for
   * loop/wave-safe step-idempotency keys.
   */
  readonly currentStepIndex?: number;
}

/**
 * Exact model token usage reported by metered nodes to `withMeteredNodeGate` (`SRS-04` §3.3).
 * (Planned / New — ADR-009)
 */
export interface NodeTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly reasoningTokens?: number;
  /** Actual model ID executed when a `503` fallback model served the step (for accurate billing in `SRS-04`). */
  readonly executedModelId?: string;
}

export type NodeExecutionResult =
  | {
      readonly status: "COMPLETED";
      readonly stateDelta: AgentGraphStateDelta;
      /** Exact token usage from single-model invocation; `{ inputTokens: 0, outputTokens: 0 }` when model call is skipped. (Planned / New) */
      readonly usage?: NodeTokenUsage;
      /** Aggregated micro-credit cost for multi-model nodes (`Node 2` drift check, `Node 4` Tier-2 escalation, `Node 5` Pass 1+2). (Planned / New) */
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

export type AgentGraphNodeFn = (
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
) => Promise<NodeExecutionResult>;
```

- **Metered Step-Boundary Contracts *(Planned / New)*:**
  1. `ElixentNativeGraphRunner.stream` injects `currentStepIndex: stepIndex` on the `nodeCtx` passed to every node invocation (already implemented in `runner.ts`); `withMeteredNodeGate` ([`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md) §3.4) binds `stepAttempt = options?.stepAttempt ?? ctx.currentStepIndex ?? 1` *(Planned / New)* so `G-04` / `G-05` search loops and multi-wave revalidation re-entries generate distinct step-idempotency keys.
  2. Every metered node (`Nodes 2, 3, 4, 5, 8, 9`, and `post_settlement_viability_gate_node`) MUST return exact `usage` (from `executeToolAgentGeneration`, `executeStructuredGeneration`, or `await streamResult.usage`). Multi-model nodes returning summed `actualTotalCostMicro` (`Nodes 2, 4, 5, 8`, and `post_settlement_viability_gate_node`) MUST also return summed `usage` (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`) alongside `actualTotalCostMicro` so `withMeteredNodeGate` persists accurate `settlementPayload` token counters instead of falling back to pessimistic estimates. If a metered node completes legitimately without invoking an LLM (e.g., `Node 8` with zero text targets), it MUST return `usage: { inputTokens: 0, outputTokens: 0 }` so `withMeteredNodeGate` settles `0` micro-credits instead of charging `fallbackReservedMicro`.
  3. **Super-Step Ceiling Expansion (`maxSuperSteps: 25 -> 35`) *(Planned / New)*:** `ElixentNativeGraphRunner` and `createElixentAgentGraph` (`../../src/core/agent/graph.ts`) raise the default `maxSuperSteps` from `25` (baseline) to **`35`**  to support `MAX_REVALIDATION_WAVES = 4`, `MAX_SEARCH_LOOPS = 3`, and HITL resumption hops while preserving `MaxSuperStepsExceededError` (`MAX_SUPER_STEPS_EXCEEDED`) as the hard upper bound.

### 2.4. Master `AgentGraphState` Channel Registry & `reducers.ts` Contracts (`REQ-ORCH-04 .. 06`)

Files: `../../src/core/agent/state.ts` & `../../src/core/agent/reducers.ts`

```typescript
export type InputIntentCategory =
  | "CHAT_ONLY"
  | "WORKSPACE_READ_SEARCH"
  | "DECISION_LEDGER_QUERY"
  | "FAST_LOCAL_EDIT"
  | "NEW_DOC_DRAFTING"
  | "ARCHITECTURAL_MODIFICATION"
  | "CONFLICTING_OVERRIDE"
  | "FILE_STRUCTURE_MUTATION"
  | "COMPOUND_MULTI_INTENT";

export type AgentPermissionMode = "safe" | "semi_auto" | "full_auto";

export type SearchLoopOrigin = "G04_EVIDENCE_GAP" | "G05_VACUUM" | null;

export interface AssumptionItem {
  readonly assumptionId: string;
  readonly statement: string;
  readonly intentType?: "DIRECT_USER_INSTRUCTION" | "INFERRED_COLLATERAL_ASSUMPTION";
  readonly conceptTags: readonly string[];
  readonly affectedSections: ReadonlyArray<{
    readonly fileId: string;
    readonly headingSlug: string;
  }>;
  readonly dependsOn: readonly string[];
  /** Promoted from `AnalyzedAssumptionItem` (`assumption-and-linker-nodes.ts`) into `state.ts` (Planned / New). */
  readonly candidateDecisionIds?: readonly string[];
  /** Promoted from `AnalyzedAssumptionItem` (`assumption-and-linker-nodes.ts`) into `state.ts` (Planned / New). */
  readonly neutralOptions?: readonly NeutralDecisionOptionInput[];
  /** Promoted from `AnalyzedAssumptionItem` (`assumption-and-linker-nodes.ts`) into `state.ts` (Planned / New). */
  readonly constrainedByPrior?: boolean;
  /** Distinguishes fresh extraction from post-settlement stale rescore (Planned / New — ADR-010). */
  readonly revalidationOrigin?: "ATMS_STALE_RESCORE" | "NEW_ASSUMPTION";
  /** Prior decision ID superseded by this overriding assumption (`LOCALIZED_OVERRIDE` / HITL `confirm_override`). */
  readonly reopenedFromDecisionId?: string;
}

/**
 * planned extensions applied in place to `ScoredDecisionCandidate` (`resolution-and-ledger-nodes.ts`),
 * synced 1:1 with `SRS-05` §2.5 & `SRS-06` §3.3 (Planned / New).
 */
export interface ScoredDecisionCandidateV2Extensions {
  readonly reopenedFromDecisionId?: string;
  readonly predictionSetOut?: readonly string[];
  readonly predictionSetIn?: readonly string[];
  readonly evaluatedByModelId?: string;
  readonly conformalRiskTier?: "STRICT_05" | "MODERATE_10" | "RELAXED_20";
}

export interface AgentGraphState {
  // --- Baseline 18 Channels (Baseline Implemented, Type-Tightened) ---
  readonly messages: AgentConversationMessage[];
  readonly user_request: UserRequest;
  readonly classified_intent: InputIntentCategory | null;
  readonly search_report: SearchReport; // Extended with evidenceKind & ownBodyHash in SRS-05 §4.2
  readonly local_inspection_state: string[];
  readonly assumptions: AssumptionItem[];
  readonly governing_constraints: DecisionGraphNode[];
  readonly scored_decisions: ScoredDecisionCandidate[];
  readonly master_ledger: Record<string, DecisionGraphNode>;
  readonly ledger_edges: DirectedDecisionEdge[];
  readonly project_taxonomy: ProjectTaxonomyState | null;
  readonly unresolved_ledger: UnresolvedDecision[];
  readonly invalidation_map: Record<string, SectionInvalidationTarget[]>; // proseRefSyncOnly? per SRS-05 §2.6
  readonly pending_file_actions: PendingFileLifecycleAction[];
  /** Synced 1:1 with `QuestionQueue` (`max(12)` + guarded pruning metadata) in SRS-06 §3.6. */
  readonly question_queue: ClarifyingQuestionBatch | null;
  readonly clarification_answers: ClarificationResponse["answers"] | Record<string, unknown> | null;
  readonly budget_tracking: BudgetTrackingState;
  readonly search_loop_count: number;

  // --- Multi-Wave Revalidation, HTMS, Nogood & Drift Channels (Planned / New) ---
  /** Decision IDs restored STALE -> IN by SEMANTIC_EARLY_CUTOFF (SRS-01 §3.1, SRS-05 §2.6). */
  readonly cutoff_surviving_ids: string[];
  /** Decision IDs queued for Node 3 REGENERATE_OPTION_SPACE (ADR-010). */
  readonly stale_regeneration_queue: string[];
  /** Turn-scoped set enforcing <= 1 REGENERATE_OPTION_SPACE per decision (ADR-010). */
  readonly regenerated_decision_ids: string[];
  /** Unvisited STALE descendant IDs remaining after MAX_REVALIDATION_WAVES = 4 (SRS-05 §2.6). */
  readonly deferredStaleDecisionIds: string[];
  /** Monotonic post-settlement revalidation wave counter bounded by MAX_REVALIDATION_WAVES = 4. */
  readonly revalidation_wave_depth: number;
  /** Disambiguates G-04 evidence-gap loops vs. G-05 vacuum loops on Node 2 exit (ADR-010). */
  readonly searchLoopOrigin: SearchLoopOrigin;
  /** Set true by Node 3 when servicing `stale_regeneration_queue` so G-03 bypasses Node 4 directly to Node 5; cleared by Node 5 (ADR-010). */
  readonly bypassRelationalLinkingForStaleChild: boolean;
  /** Transient `proseRefSyncOnly: true` section targets emitted alongside SEMANTIC_EARLY_CUTOFF (SRS-05 §2.6). */
  readonly prose_ref_sync_targets: SectionInvalidationTarget[];
  /** Cycle-scoped ACTIVE ScopedSemanticNogood subset (never full 500-item workspace dump; SRS-05 §3.3). */
  readonly nogoods: ScopedSemanticNogood[];
  /** Turn-local nogood admissions & status transitions folded into full ledger at Node 7 (SRS-05 §2.6). */
  readonly pending_nogood_mutations: ScopedSemanticNogood[];
  /** Transient cosmetic ownBodyHash refreshes staged at Node 2 exit for atomic Node 7 commit (SRS-05 §4.5). */
  readonly pendingHashRefreshes: PendingHashRefresh[];
}

export type AgentGraphStateDelta = Partial<AgentGraphState> & {
  /** Replaces `invalidation_map` from `{}` base (Implemented). */
  readonly clearInvalidationMap?: boolean;
  /** Replaces `master_ledger` from `{}` base via `reduceMasterLedger({}, ...)` (Implemented). */
  readonly replaceMasterLedger?: boolean;
  /** Resets `search_loop_count` to `0` at cycle entry, overriding additive `reduceSearchLoopCount` (Planned / New). */
  readonly resetSearchLoopCount?: boolean;
};
```

- **Pure Reducer Invariants (`../../src/core/agent/reducers.ts`):**
  1. **`MAX_SEARCH_LOOPS = 3` (Implemented) & `MAX_REVALIDATION_WAVES = 4` *(Planned / New)*:** Exported as canonical constants consumed by `reducers.ts`, `graph.ts`, and `post_settlement_viability_gate_node`.
  2. **`resetSearchLoopCount: true` *(Planned / New)*:** When `delta.resetSearchLoopCount === true`, `applyStateDelta` resets `search_loop_count` to `delta.search_loop_count ?? 0` instead of adding via `reduceSearchLoopCount(current, delta)`. `Node 1` (`intent_and_scope_router_node`) MUST emit `resetSearchLoopCount: true, search_loop_count: 0` at every new turn entry so prior checkpoint counts do not leak across turns.
  3. **`reduceScoredDecisions(current, update)` *(Planned / New)*:** Replaces last-write array overwriting with deterministic upsert-merge keyed by `decisionId` (preserving order; newer entry for an existing `decisionId` updates in place; new IDs append), ensuring settled decisions in a mixed `Node 5` batch survive `G-05 -> Node 2` vacuum loops and multi-wave revalidation passes.
  4. **Deduplicated Set, Queue & Scalar Channel Reducers *(Planned / New)*:**
     - `cutoff_surviving_ids`, `regenerated_decision_ids`, `deferredStaleDecisionIds`: **explicit-clear set-union** (`update.length === 0 ? [] : Array.from(new Set([...current, ...update]))`) so `Node 1` emitting `[]` cleanly resets prior-turn checkpoint entries without leaving stale IDs.
     - `stale_regeneration_queue`, `prose_ref_sync_targets`, `pending_nogood_mutations`: explicit-clear on `update.length === 0 ? []` (after `Node 3` / `Node 7` consumption) and composite-key deduplicated append otherwise (`decisionId` for queue, `${fileId}:${headingSlug}` for `prose_ref_sync_targets`, `nogoodId` for `pending_nogood_mutations`).
     - `pendingHashRefreshes`: `reducePendingHashRefreshes` deduplicated by `${decisionId}:${fileId}:${headingSlug}` (explicit-clear on `[]` at `Node 7` commit; last-write wins otherwise; see [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §4.5).
     - `revalidation_wave_depth`: last-write numeric replacement clamped to `[0, MAX_REVALIDATION_WAVES]` (`Math.max(0, Math.min(MAX_REVALIDATION_WAVES, update))`).
     - `searchLoopOrigin`, `bypassRelationalLinkingForStaleChild`: last-write replacement.
     - `nogoods`: last-write cycle-scoped replacement (hydrated by `Node 1` and refreshed by `Node 4` via `selectCycleScopedNogoods`, `SRS-05` §3.3).
     - `search_report`: `reduceSearchReport` enforces rank precedence `section_body(3) > lexical_match(2) > heading_stub(1)` keyed by `${fileId}:${headingSlug}` ([`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §4.3).
  5. **`createInitialAgentGraphState` Defaults for All 11 Channels *(Planned / New)*:** `cutoff_surviving_ids: []`, `stale_regeneration_queue: []`, `regenerated_decision_ids: []`, `deferredStaleDecisionIds: []`, `revalidation_wave_depth: 0`, `searchLoopOrigin: null`, `bypassRelationalLinkingForStaleChild: false`, `prose_ref_sync_targets: []`, `nogoods: []`, `pending_nogood_mutations: []`, `pendingHashRefreshes: []`.
  6. **`ClarifyingQuestionBatch` Synchronization *(Planned / New)*:** `ClarifyingQuestionBatch` in `../../src/core/agent/reducers.ts` MUST alias `QuestionQueue` from `../../src/core/agent/schemas/decision-schemas.ts` (`max(12)` plus `primaryOptionKeys`, `collapsedOptionKeys`, `candidateBadgeOptionKeys`, `conflictingAssumptionIds`, `isOverridePrompt` per [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §3.6).

---

## 3. 9+1 Replay-Safe Canonical Nodes, Routing Gates & Fail-Closed Contracts (`ADR-010`)

```mermaid
flowchart TD
    START(["User Request + AgentRuntimeContext"]) --> N1["1. intent_and_scope_router_node<br/>Tree + Ledger + Cycle-Scoped Nogoods + resetSearchLoopCount"]
    N1 --> G1{"G-01"}

    G1 -- "CHAT_ONLY" --> N9["9. direct_response_node<br/>(fullStream + Terminal SSE Delivery)"]
    G1 -- "Other Intents" --> N2["2. search_discovery_node<br/>(8-Tool Dual Toolset + Post-Node-2 Lazy Drift Guard [SRS-05])"]

    N2 --> G2{"G-02"}
    G2 -- "WORKSPACE_READ_SEARCH | DECISION_LEDGER_QUERY" --> N9
    G2 -- "FAST_LOCAL_EDIT" --> N8["8. workspace_mutator_node<br/>(System 2 Diff3 + proseRefSyncOnly + File Lifecycle)"]
    G2 -- "searchLoopOrigin == G05_VACUUM (Planned / New)" --> N5["5. jev_conformal_scorer_node<br/>(SystemOneProvider + Dual-Space Conformal Triage [SRS-06])"]
    G2 -- "Architectural / Multi-File / Structure" --> N3["3. assumption_extractor_node<br/>(System 2 Neutral Options + Bounded Regen Target)"]

    N3 --> G3{"G-03"}
    G3 -- "0 Assumptions & 0 Invalidations" --> N8
    G3 -- "bypassRelationalLinkingForStaleChild (Planned / New)" --> N5
    G3 -- "Assumptions Extracted" --> N4["4. conflict_and_weight_gate_node<br/>(Metered Linker + 3-Zone Gate + Mark-Stale + Cycle Guard)"]

    N4 --> G4{"G-04"}
    G4 -- "question_queue != null (ESCALATE_TO_HITL)" --> N6["6. hitl_clarification_node<br/>(Stateless Interrupt + Purified Drift Recording [SRS-06])"]
    G4 -- "Evidence Gap & search_loop_count < 3" --> N2
    G4 -- "All CONSTRAINED_BY_PRIOR (Planned / New)" --> N9
    G4 -- "Ready for Scoring" --> N5

    N5 --> G5{"G-05 (Mixed-Batch Priority)"}
    G5 -- "1. TRIGGER_SEARCH_LOOP (loop < 3) (Planned / New)" --> N2
    G5 -- "2. REGENERATE_OPTION_SPACE (<= 1/dec) (Planned / New)" --> N3
    G5 -- "3. Unresolved / Nogood Veto / Delete Approval" --> N6
    G5 -- "4. Batch Settled (Planned / New)" --> PSVG["post_settlement_viability_gate_node (Planned / New)<br/>(Provisional Projection + Metered Cutoff Gate, Waves <= 4)"]

    N6 -- "Unscored Unconstrained Assumption IDs Remain" --> N5
    N6 -- "All Decisions Settled (Planned / New)" --> PSVG

    PSVG --> GPSVG{"Post-Settlement Gate (Planned / New)"}
    GPSVG -- "RESCORE_EXISTING_OPTIONS (< 0.85, >= 0.80)" --> N5
    GPSVG -- "REGENERATE_OPTION_SPACE (< 0.80 or p_abstain >= 0.25, <= 1/dec)" --> N3
    GPSVG -- "Cap Exceeded (> 1/dec) or Pre-Commit Core Wave-4 Deferral" --> N6
    GPSVG -- "SEMANTIC_EARLY_CUTOFF (>= 0.85, >= 0.80) & Deeper Ready Wave" --> PSVG
    GPSVG -- "No Ready STALE Children or wave >= 4" --> N7["7. ledger_commit_node<br/>(Single Atomic OCC + 1-shot Rebase + E2EE Commit)"]

    N7 --> G6{"G-06 (Non-Empty Mutation Guard)"}
    G6 -- "invalidation_map empty AND pending_file_actions empty" --> N9
    G6 -- "Non-Empty invalidation_map OR pending_file_actions" --> N8

    N8 --> END(["SSE Complete + Settlement Flush"])
    N9 --> END
```

### 3.1. Canonical 9+1 Node Specifications (`REQ-TOPO-01 .. 06`)

1. **Node 1: `intent_and_scope_router_node` (`../../src/core/agent/nodes/orchestrator-node.ts`)**
   - Loads workspace tree via `ctx.workspaceProvider.listWorkspaceTree()` and canonical ledger via `const { document } = await ctx.workspaceProvider.readDecisionLedger()` (`{ document, version, etag }`, `SRS-02` §3.1), passing `document` into `normalizeProviderLedgerToV2(document, ctx.workspaceId)` and emitting `replaceMasterLedger: true` (`ADR-009` §2.1) so stale prior-turn `state.master_ledger` entries are never merged back over authoritative storage; hydrates `ledger_edges`, `project_taxonomy`, and initial cycle-scoped `state.nogoods` (`SRS-05` §3.3).
   - Emits `resetSearchLoopCount: true, search_loop_count: 0` *(Planned / New)*, resets turn-scoped revalidation and mutation channels (`revalidation_wave_depth: 0`, `cutoff_surviving_ids: []`, `stale_regeneration_queue: []`, `regenerated_decision_ids: []`, `deferredStaleDecisionIds: []`, `prose_ref_sync_targets: []`, `pending_nogood_mutations: []`, `searchLoopOrigin: null`, `bypassRelationalLinkingForStaleChild: false`), **preserves `state.pendingHashRefreshes` across turns** (without clearing it in `Node 1`, so cosmetic hash updates staged at `Node 2` on read-only or fast-edit turns survive until applied and cleared atomically at the next `Node 7` commit per `SRS-05` §2.6 / §4.5), and classifies `classified_intent` across the 9 `InputIntentCategory` values.
2. **Node 2: `search_discovery_node` (`../../src/core/agent/nodes/search-nodes.ts`)**
   - Wrapped with `withMeteredNodeGate`. Invokes `executeToolAgentGeneration` (`maxSteps = 6`) with the **8-tool Dual Toolset** (4 `IWorkspaceProvider` document tools + 4 `ADR-012` decision graph tools) and synthesizes `SearchReport` deterministically (`0` extra LLM calls) by pairing `toolCallId` entries in `result.steps`, enforcing the `2,400`-char plaintext vs. opaque `vault_ref://` boundary (`SRS-02` §4.3, `SRS-05` §4.2).
   - Executes the Post-Node-2 $O(N)$ Lazy Semantic Drift Check prior to `G-02` (`SRS-05` §4.4–§4.5), staging cosmetic `ownBodyHash` updates into `state.pendingHashRefreshes` (`0` DB writes in `Node 2`) or marking confirmed drift `semanticDrift = true, lifecycleStatus = "STALE"`, aggregating any selective `SystemOneProvider` drift tokens into `Node 2`'s outer `withMeteredNodeGate` `actualTotalCostMicro` + summed `usage`. When `G-02` routes a drifted turn to `Node 3`, `Node 2` (or `Node 3` entry) enqueues the confirmed drifted `STALE` governing decision IDs into `stale_regeneration_queue` (or `assumptions` with `revalidationOrigin: "ATMS_STALE_RESCORE"`) so `Node 5` re-evaluates them and `Node 7` clears `semanticDrift` and records `driftResolvedAt`.
3. **Node 3: `assumption_extractor_node` (`../../src/core/agent/nodes/assumption-and-linker-nodes.ts`)**
   - Wrapped with `withMeteredNodeGate`. Invokes `executeStructuredGeneration` (`ctx.selectedSystem2ModelId`) bounded by `createAssumptionItemSchema(activeTags).extend({ options: z.array(NeutralOptionSchema).min(3).max(4).optional() })` (or `createAssumptionExtractionBatchSchema(activeTags)` extended with `NeutralOptionSchema` in `../../src/core/agent/schemas/decision-schemas.ts` *(Planned / New)*) to emit `AssumptionItem` records with `intentType` and 3–4 rhetorically neutral options (`NeutralOptionSchema` — **zero** `rationaleAndPremises`).
   - Merges Node 2 tool-discovered prior decision IDs with `retrieveCandidatePriorDecisions` (`mergeCandidateDecisionIds`) and attaches `candidateDecisionIds` to each assumption.
   - **Bounded Regeneration Mode *(Planned / New)*:** When entered with `state.stale_regeneration_queue.length > 0`, constructs `projected = buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` (`SRS-05` §2.5), injects the settled parent $P_{\text{new}}$ context explicitly into the prompt to regenerate 3–4 fresh neutral options for the queued `STALE` child decision(s), clears `stale_regeneration_queue`, and flags `bypassRelationalLinkingForStaleChild: true` so `G-03` routes directly to `Node 5`.
4. **Node 4: `conflict_and_weight_gate_node` (`../../src/core/agent/nodes/assumption-and-linker-nodes.ts`)**
   - Implements `rawConflictAndWeightGateNode` wrapped by `conflictAndWeightGateNode = withMeteredNodeGate(...)` *(Planned / New)* covering all `SystemOneProvider` relational calls and `[0.45, 0.70)` `tier2ModelId` ambiguity escalations, returning `usage: { inputTokens: 0, outputTokens: 0 }` whenever zero comparison pairs execute (and summed `usage` alongside `actualTotalCostMicro` when multi-model escalation runs).
   - Invokes `linkAssumptionsToPriorDecisions` (`../../src/core/agent/atms/relational-linker.ts`), enforces the three-zone confidence router (`§5.3`), `is_explicit_user_override_request` dual check, Anti-Domino Gate (`§5.3`), and graceful pre-commit cycle guard (`evaluatePreCommitCycleGuard`, `SRS-05` §2.3). Emits `searchLoopOrigin: "G04_EVIDENCE_GAP"` (or `null`) in `stateDelta` when an evidence gap is flagged (so `gateG04` stays strictly pure).
   - Executes pure, non-mutating `Mark-Stale` via `resolveATMSCascadeBFS` (`ATMSCascadeResult.linkedAssumptionDependsOn`, `SRS-05` §2.4), merges `cascadeResult.linkedAssumptionDependsOn` into `stateDelta.assumptions` (excluding `cycleGuardDowngraded` edges), merges existing `state.ledger_edges` with all newly admitted `DEPENDS_ON` / `REFINES` and `cycleGuardDowngraded` `DirectedDecisionEdge` records (deduplicated) into `stateDelta.ledger_edges` (because `applyStateDelta` overwrites `ledger_edges`), stamps `reopenedFromDecisionId: priorId` on `LOCALIZED_OVERRIDE` assumptions, merges multiple conflicting assumptions targeting the same `priorNode.decisionId` into a single `antidomino_<priorId>` escalation card carrying `conflictingAssumptionIds: string[]`, and refreshes cycle-scoped `state.nogoods` (`selectCycleScopedNogoods` + `upsertScopedSemanticNogood` for newly admitted turn nogoods, `SRS-05` §3.3).
5. **Node 5: `jev_conformal_scorer_node` (`../../src/core/agent/nodes/jev-scoring-nodes.ts`)**
   - Wrapped with `withMeteredNodeGate`. Constructs `projected = buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` (`SRS-05` §2.5) and executes `SystemOneProvider` single-pass `$0`-output batching + Dual-Space Conformal Triage (`triageIndependentNoul` / `triageComparativeChoice`) per [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) (§2–§3), returning summed `usage` alongside `actualTotalCostMicro`.
   - Reads parent $W_{\text{context}}$ exclusively from `projected[p].changeWeight?.baseTotal` (never `effectiveTotal`), copies `assumption.reopenedFromDecisionId` onto `ScoredDecisionCandidate.reopenedFromDecisionId`, enforces `ScopedSemanticNogood` Hard Veto (`ESCALATE_HITL_NOGOOD`, `SRS-05` §3.4), sets provisional `isLoadBearing = (impactTier === "CORE_ARCHITECTURAL")`, synthesizes vault-redacted post-adjudication rationales (`§4.4`), and upserts results via `reduceScoredDecisions`.
6. **Node 6: `hitl_clarification_node` (`../../src/core/agent/nodes/hitl-nodes.ts`)**
   - Stateless interrupt boundary (`0 LLM`). On entry without `clarification_answers`: merges `state.question_queue`, `state.unresolved_ledger`, and unapproved `DELETE_FILE` actions (`safe`/`semi_auto`) without early return (`max(12)` + guarded pruning metadata per `SRS-06` §3.6) and returns `{ status: "INTERRUPTED", interruptReason, stateDelta, interruptPayload }`.
   - On resumption: resolves `antidomino_<priorId>` `matchingAssumptions` via `queueItem?.conflictingAssumptionIds` (`SRS-06` §3.6), stamps `reopenedFromDecisionId: priorId` on `confirm_override` matching assumptions, stamps `APPROVED_DIRECT` / `USER_EXPLICIT_HITL`, increments `confirmationCount` on `preserve_prior`, records nogood status transitions (`RESOLVED_BY_BRIDGE` / `OVERRIDDEN_BY_HITL`) into both `pending_nogood_mutations` and cycle-scoped `state.nogoods` (via `upsertScopedSemanticNogood`, `SRS-05` §3.4), and invokes `calibrationStore.recordDriftObservation` & `recordAuxiliaryTelemetry` (`SRS-06` §4.2, retiring legacy `recordFeedbackScore`).
7. **Post-Settlement Gate Node: `post_settlement_viability_gate_node` *(Planned / New — ADR-010)***
   - Placed after `Node 5` and `Node 6` and strictly before `Node 7` (`ledger_commit_node`), wrapped with `withMeteredNodeGate` (`SystemOneProvider`, returning summed `usage` alongside `actualTotalCostMicro`).
   - **Algorithm (Per-Wave Execution, `revalidation_wave_depth < MAX_REVALIDATION_WAVES = 4`):**
     1. Build `projected = buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` (`SRS-05` §2.5; `0` DB writes).
     2. Collect all ready `STALE` nodes $C$ in `projected` whose direct `DEPENDS_ON` / `REFINES` parents are all `lifecycleStatus === "IN"` and that have not yet settled in `scored_decisions` or `cutoff_surviving_ids`.
     3. **Base Termination:** If no ready `STALE` children exist, return `{ status: "COMPLETED", usage: { inputTokens: 0, outputTokens: 0 }, stateDelta: {} }` and route to `Node 7`.
     4. **Wave-4 Ceiling Termination:** If `state.revalidation_wave_depth >= MAX_REVALIDATION_WAVES` (`4`) while unvisited `STALE` descendants remain in `projected`:
        - Record all remaining unvisited `STALE` IDs into `stateDelta.deferredStaleDecisionIds`.
        - If any deferred node is `CORE_ARCHITECTURAL` or `isLoadBearing === true` requiring explicit human review before commit, return `status: "COMPLETED"` with `question_queue` and `unresolved_ledger` so `G-PSVG` routes cleanly to `Node 6` (`hitl_clarification_node`, which handles `defer_and_reassess` vs. `APPROVED_DIRECT` preserving `evaluatedAlternatives` before `gateAfterHitlClarification` routes to `Node 7`); otherwise route directly to `Node 7`, which persists remaining deferred nodes as `STALE` and forwards `deferredStaleDecisionIds` to `Node 8` / `Node 9` for mandatory `STALE`-filtered user disclosure (`SRS-05` §2.6).
     5. **Single-Pass Shared-Context Evaluation:** Invoke `SystemOneProvider.evaluateSharedContextPredicates({ mode: "POST_SETTLEMENT_VIABILITY", ... })` (`SRS-06` §2.5) to evaluate `selected_option_remains_valid`, `option_space_remains_viable`, and `insufficient_evidence` ($p_{\text{abstain}}$) for each ready child $C$ against $P_{\text{new}}$ in `projected`, dispatching deterministically:
        - **Path A — `SEMANTIC_EARLY_CUTOFF` (`selected_option_remains_valid >= 0.85 && option_space_remains_viable >= 0.80`):** Restore $C$ `STALE -> IN` in `projected`, append $C.\text{decisionId}$ to `cutoff_surviving_ids`, and halt downward propagation to $C$'s descendants (`0` `System 2` calls, `0` `Node 5` calls). If $C$'s anchored section prose references abstract identifiers of $P_{\text{old}}$ (`topicSlug` or `optionKey` only — never vault plaintext), emit `{ fileId, headingSlug, proseRefSyncOnly: true }` (`SectionInvalidationTarget`) into `state.prose_ref_sync_targets`.
        - **Path B — `RESCORE_EXISTING_OPTIONS` (`selected_option_remains_valid < 0.85 && option_space_remains_viable >= 0.80`):** Re-enqueue $C$ into `state.assumptions` while **preserving `neutralOptions` copied from `C.evaluatedAlternatives`** (strictly stripping `rationaleAndPremises` per `ADR-013`) and tagging `revalidationOrigin: "ATMS_STALE_RESCORE"`, routing to `Node 5`.
        - **Path C — `REGENERATE_OPTION_SPACE` (`option_space_remains_viable < 0.80 || p("insufficient_evidence") >= 0.25`):** Check `state.regenerated_decision_ids` (`<= 1` regeneration per decision per turn). If $C.\text{decisionId}$ is already present, escalate immediately to `Node 6` (`HITL`) to prevent `Node 3 <-> Node 5` oscillation; otherwise append $C.\text{decisionId}$ to both `state.stale_regeneration_queue` and `state.regenerated_decision_ids` and route to `Node 3`.
     6. Increment `revalidation_wave_depth` by `1` whenever advancing to the next ready wave. If incrementing `revalidation_wave_depth` reaches `MAX_REVALIDATION_WAVES` (`4`) after Path A (`SEMANTIC_EARLY_CUTOFF`) and unvisited `STALE` descendants remain in `projected`, execute Step 4's `deferredStaleDecisionIds` collection and `CORE_ARCHITECTURAL` / `isLoadBearing` pre-commit `HITL` check immediately inside `PSVG` before exiting to `G-PSVG`.
8. **Node 7: `ledger_commit_node` (`../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`)**
   - Sole atomic persistence boundary (`0 LLM`). Executes the deterministic commit sequence (`§4.2` & `SRS-05` §2.6): upserts settled `IN` decisions, compacts `SUPERSEDED` priors (`supersededByDecisionId` + `OVERRIDES` edge), restores `cutoff_surviving_ids` (`confirmationCount + 1`), applies `pendingHashRefreshes` and `driftResolvedAt`, folds `pending_nogood_mutations` into full persisted `document.nogoods`, runs `normalizeLedgerGraphIntegrity`, computes 6-component `W_base` and `Post-Order DFS` `W_eff` across `collectTransitiveAncestors`, persists SSOT `isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")`, computes cutoff-aware `invalidation_map` (`excludeDecisionIds: state.cutoff_surviving_ids`, `proseRefSyncTargets: state.prose_ref_sync_targets`) emitted alongside `clearInvalidationMap: true` so `reduceInvalidationMap` replaces `Node 4`'s pre-cutoff entries cleanly, and commits compact `v2.1.0` JSON via `OCC` + `1-shot Rebase` (or compact `vault_file_commit_required` with `expectedVersion` / `expectedEtag` for encrypted ledgers). MUST NOT emit or leave a non-null `question_queue`.
9. **Node 8: `workspace_mutator_node` (`../../src/core/agent/nodes/document-writer-node.ts`)**
   - Wrapped with `withMeteredNodeGate`. Executes approved `CREATE_FILE` / `DELETE_FILE` actions, filters governance context strictly to `isDecisionNodeActive(node)` (`SRS-05` §2.2), supports `proseRefSyncOnly: true` localized abstract-ID alignment *(Planned / New)*, streams full generative Markdown edits via `executeStreamingGeneration` (**`REQ-TOPO-06`:** zero silent `<!-- BEGIN:AGENT_DECISION_ALIGNMENT -->` HTML comments), merges via `mergeSectionThreeWay`, dispatches `ghost_hunk_proposed` (`safe`), `file_mutated`, or `vault_file_commit_required` (`semi_auto`/`full_auto`), clears `invalidation_map` (`clearInvalidationMap: true`), appends any `deferredStaleDecisionIds` disclosure, and sums exact `usage` / `actualTotalCostMicro` across all `targetsToMerge` streaming calls (`{ inputTokens: 0, outputTokens: 0 }` if zero LLM calls ran).
10. **Node 9: `direct_response_node` (`../../src/core/agent/nodes/direct-response-node.ts`)**
    - Wrapped with `withMeteredNodeGate`. Streams analytical answers, workspace/ledger explanations (`IN`-only default per `SRS-05` §2.2), `CONSTRAINED_BY_PRIOR` architectural constraint explanations *(Planned / New)*, and `deferredStaleDecisionIds` disclosures using `streamResult.fullStream` with guaranteed terminal SSE delivery (`§3.3`).

### 3.2. Deterministic Routing Gates (`G-01 .. G-06`, `gateAfterHitlClarification` & Post-Settlement Gate) (`REQ-TOPO-07`)

File: `../../src/core/agent/graph.ts`

All routing gates are **strictly pure functions** `(state: Readonly<AgentGraphState>) => string | null` with zero state mutation or side effects; any routing flag (`searchLoopOrigin`, `bypassRelationalLinkingForStaleChild`, `revalidation_wave_depth`) is emitted in `stateDelta` by the preceding node.

| Gate ID | Source Node | Deterministic Routing Predicate (Evaluated Top-to-Bottom) | Target Node |
| :--- | :--- | :--- | :--- |
| **`G-01`** | `Node 1` | `state.classified_intent === "CHAT_ONLY"` | `Node 9` |
| **`G-01`** | `Node 1` | All other `InputIntentCategory` values | `Node 2` |
| **`G-02`** | `Node 2` | `state.classified_intent in ["WORKSPACE_READ_SEARCH", "DECISION_LEDGER_QUERY"]` *(any confirmed `Node 2` semantic drift is forwarded to `Node 9` as a non-blocking advisory disclosure without entering a mutating commit path; `SRS-05` §4.5)* | `Node 9` |
| **`G-02`** | `Node 2` | `state.classified_intent === "FAST_LOCAL_EDIT"` AND confirmed semantic drift (`node.semanticDrift === true && node.lifecycleStatus === "STALE"`) affects a governing decision anchored to a target/inspected section *(Planned / New — escalates to architectural revalidation before `Node 7`/`Node 8`; `SRS-05` §4.5)* | `Node 3` |
| **`G-02`** | `Node 2` | `state.classified_intent === "FAST_LOCAL_EDIT"` *(no confirmed semantic drift on target-section governing decisions)* | `Node 8` |
| **`G-02`** | `Node 2` | `state.searchLoopOrigin === "G05_VACUUM"` *(Planned / New)* | `Node 5` |
| **`G-02`** | `Node 2` | Architectural / multi-file / structure mutation intents | `Node 3` |
| **`G-03`** | `Node 3` | `state.assumptions.length === 0 && Object.keys(state.invalidation_map).length === 0` | `Node 8` |
| **`G-03`** | `Node 3` | `state.bypassRelationalLinkingForStaleChild === true` (`state.stale_regeneration_queue` just serviced; cleared by `Node 5` on exit) *(Planned / New)* | `Node 5` |
| **`G-03`** | `Node 3` | Otherwise (`state.assumptions.length > 0`) | `Node 4` |
| **`G-04`** | `Node 4` | `state.question_queue !== null` (`ESCALATE_TO_HITL` / irreconcilable cycle / ambiguity alert) | `Node 6` |
| **`G-04`** | `Node 4` | Evidence gap flagged (`state.searchLoopOrigin === "G04_EVIDENCE_GAP"` emitted by `Node 4` in `stateDelta`) AND `state.search_loop_count < 3` | `Node 2` |
| **`G-04`** | `Node 4` | All extracted assumptions marked `constrainedByPrior === true` with zero unconstrained assumptions and zero pending mutations *(Planned / New)* | `Node 9` |
| **`G-04`** | `Node 4` | Otherwise | `Node 5` |
| **`G-05`** | `Node 5` | **Priority 1 *(Planned / New)*:** `state.searchLoopOrigin === "G05_VACUUM"` (emitted by `Node 5` when any batch item resolved to `TRIGGER_SEARCH_LOOP` and `state.search_loop_count < 3`; cleared to `null` by `Node 5` once resolved; settled batch items preserved via `reduceScoredDecisions`) | `Node 2` |
| **`G-05`** | `Node 5` | **Priority 2 *(Planned / New)*:** `state.stale_regeneration_queue.length > 0` (`REGENERATE_OPTION_SPACE`, `<= 1`/decision via `regenerated_decision_ids`) | `Node 3` |
| **`G-05`** | `Node 5` | **Priority 3:** `state.unresolved_ledger.length > 0` (including `ESCALATE_HITL_NOGOOD` or cap-exceeded escalations) OR unapproved `DELETE_FILE` in `safe`/`semi_auto` | `Node 6` |
| **`G-05`** | `Node 5` | **Priority 4 *(Planned / New)*:** All batch items settled *(was `Node 7` in the baseline)* | `post_settlement_viability_gate_node` |
| **`gateAfterHitl`** | `Node 6` | Any unconstrained assumption (`!a.constrainedByPrior`) lacks a matching entry by decision ID in `state.scored_decisions` *(Planned / New — replaces `scored_decisions.length === 0`)* | `Node 5` |
| **`gateAfterHitl`** | `Node 6` | **Wave-4 Post-HITL Guard *(Planned / New)*:** `state.revalidation_wave_depth >= MAX_REVALIDATION_WAVES` (`4`) (prevents re-entering `post_settlement_viability_gate_node` and re-emitting the same Wave-4 deferral card in a loop) | `Node 7` |
| **`gateAfterHitl`** | `Node 6` | Otherwise *(was `Node 7` in the baseline)* | `post_settlement_viability_gate_node` |
| **`G-PSVG`** *(Planned / New)* | `post_settlement_viability_gate_node` | `state.question_queue !== null` (regeneration cap `> 1` exceeded OR pre-commit core Wave-4 deferral escalation) | `Node 6` |
| **`G-PSVG`** *(Planned / New)* | `post_settlement_viability_gate_node` | `state.stale_regeneration_queue.length > 0` (`REGENERATE_OPTION_SPACE`, `<= 1`/decision) | `Node 3` |
| **`G-PSVG`** *(Planned / New)* | `post_settlement_viability_gate_node` | `state.assumptions` contains an item with `revalidationOrigin === "ATMS_STALE_RESCORE"` lacking an `APPROVED_DIRECT \| APPROVED_CONSERVATIVE` entry in `state.scored_decisions` and absent from `state.cutoff_surviving_ids` (`RESCORE_EXISTING_OPTIONS`) | `Node 5` |
| **`G-PSVG`** *(Planned / New)* | `post_settlement_viability_gate_node` | `state.revalidation_wave_depth < MAX_REVALIDATION_WAVES` (`4`) AND `buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` contains at least one ready `STALE` child whose direct `DEPENDS_ON`/`REFINES` parents are all `IN` (advancing wave after `SEMANTIC_EARLY_CUTOFF`) | `post_settlement_viability_gate_node` |
| **`G-PSVG`** *(Planned / New)* | `post_settlement_viability_gate_node` | No ready `STALE` children remain OR `state.revalidation_wave_depth >= MAX_REVALIDATION_WAVES` (`4`) *(with `PSVG` Step 4/6 having already recorded `deferredStaleDecisionIds` and escalated any `CORE_ARCHITECTURAL`/`isLoadBearing` node to `Node 6`)* | `Node 7` |
| **`G-06`** | `Node 7` | **Non-Empty Mutation Guard *(Planned / New)*:** `Object.keys(state.invalidation_map).length === 0 && state.pending_file_actions.length === 0` (independent of `user_request.targetFileIds`) | `Node 9` |
| **`G-06`** | `Node 7` | `Object.keys(state.invalidation_map).length > 0 || state.pending_file_actions.length > 0` | `Node 8` |

### 3.3. Fail-Closed Node Error-Boundary & Streaming Contracts (`REQ-TOPO-08`) *(Planned / New)*

Files: `../../src/core/agent/nodes/orchestrator-node.ts`, `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/direct-response-node.ts`, `../../src/server/routes/agent.routes.ts`.

1. **Operational Error Propagation (`Nodes 1, 2, 3, 9`):**
   - `Nodes 1, 2, 3, 9` MUST rethrow operational provider and infrastructure errors (`HTTP 503`, `HTTP 429`, `CircuitBreakerOpenError`, `AllKeysExhaustedError`, `RedisUnavailableError` per `SRS-04` §3.3) and `AbortError` upward without swallowing them into static strings, English-only regex heuristics, or fallback discovery payloads.
   - Deterministic offline fallbacks (`classifyIntentHeuristically`, `runDeterministicFallbackDiscovery`, `buildFallbackNeutralOptions`, `buildOfflineFallbackResponse`) MUST execute **strictly when `process.env.NODE_ENV === "test"`** (and zero API keys are configured in test harnesses).
   - **Metering & SSE Synergy:** Rethrowing operational errors guarantees `withMeteredNodeGate` (`SRS-04`) settles `actualTotalCostMicro = 0` (`status: "ABORTED"`) with `100%` credit refund, while `POST /api/agent/stream` emits a terminal `event: error` SSE frame to the browser client (`SRS-03`).
2. **`Node 3` Fail-Closed Framing Invariant:**
   - `rawAssumptionExtractorNode` MUST restrict `buildFallbackNeutralOptions` strictly to `process.env.NODE_ENV === "test"` and MUST NOT silently synthesize a synthetic `DIRECT_USER_INSTRUCTION` assumption from the raw user prompt when `System 2` structured extraction fails or returns empty in production.
3. **`Node 9` (`direct_response_node`) `fullStream` & Terminal SSE Delivery Contract:**
   - `rawDirectResponseNode` MUST iterate over `streamResult.fullStream` rather than `streamResult.textStream`:
     - Handle `part.type === "text-delta"` by appending `part.text` (or `part.textDelta`) and emitting incremental `update` SSE frames via `ctx.emitSseEvent(...)`.
     - Handle `part.type === "error"` by immediately throwing `part.error` (preventing silent `0`-chunk completion on asynchronous provider failures).
   - **Guaranteed Terminal SSE Delivery:** If `rawDirectResponseNode` finalizes a response without having emitted incremental chunks (e.g., isolated test fallback), it MUST emit a terminal `update` SSE event containing the finalized `AgentConversationMessage` via `ctx.emitSseEvent(...)`. In `../../src/server/routes/agent.routes.ts`, skipping `direct_response_node`'s final yield is permitted **only when** incremental assistant message chunks were already emitted **AND** no unemitted metadata (such as `deferredStaleDecisionIds`) is present on the final `stateDelta` (`SRS-03`).

---

## 4. `decisions.ledger.json` `v2.1.0`, OCC Rebase, Graph Tools & Epistemic Decoupling (`ADR-012` & `ADR-013`)

### 4.1. Canonical `DecisionLedgerDocument` `v2.1.0` Wire Format & Compaction (`REQ-LEDGER-01`) *(Planned / New)*

File: `../../src/core/agent/atms/dag.ts` (100% pure isomorphic TypeScript; zero `@/server/*` or `drizzle-orm` imports).

The canonical schema extends `v2.0.0` in place and aligns 1:1 with [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md) (§3.1, §3.3) and [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) (§2.1):

```typescript
export interface AnchoredSectionTarget {
  readonly fileId: string;
  readonly headingSlug: string;
  /** Workspace-relative path for ADR-014 W_surface* architectural path weighting. */
  readonly relativePath?: string;
  /** 32-char (128-bit) lowercase hex prefix of HeadingNode.ownBodyHash (ADR-019). */
  readonly ownBodyHash?: string;
}

export interface DirectedDecisionEdge {
  readonly edgeId: string;
  readonly sourceDecisionId: string;
  readonly targetDecisionId: string;
  readonly relation: "DEPENDS_ON" | "REFINES" | "OVERRIDES";
  readonly edgeStrength?: "HARD_PREREQUISITE" | "SOFT_ALIGNMENT";
  readonly confidence?: number;
  readonly justification?: string;
  readonly source?:
    | "USER_EXPLICIT_HITL"
    | "SYSTEM1_RELATIONAL_LINKER"
    | "CYCLE_GUARD_DOWNGRADE";
  readonly cycleGuardDowngraded?: boolean;
  readonly createdAt?: string;
}

export interface DecisionLedgerDocument {
  readonly schemaVersion: "2.1.0" | "2.0.0"; // Always "2.1.0" on write (Planned / New)
  readonly workspaceId: string;
  readonly updatedAt: string;
  readonly taxonomy: ProjectTaxonomyState | null;
  readonly nodes: Record<string, DecisionGraphNode>;
  readonly edges: DirectedDecisionEdge[];
  readonly nogoods: ScopedSemanticNogood[]; // Bounded maxActiveNogoods = 500 (SRS-05 §3)
  /** @deprecated Legacy v2.0.0 read-only mirror; strictly omitted on all v2.1.0 writes. */
  readonly decisions?: Record<string, DecisionGraphNode>;
}
```

- **Mandatory `v2.1.0` Compaction & E2EE Ceiling Controls *(Planned / New)*:**
  1. **Omit `decisions` Mirror on Write:** Discontinue `toProviderLedgerDocument` duplication of `nodes` into `decisions` (`~48%` byte reduction). `normalizeProviderLedgerToV2` MUST retain backward-compatible read hydration for legacy `v2.0.0` documents carrying `decisions` maps, defaulting missing `lifecycleStatus` to `"IN"` and normalizing legacy `DecisionProvenance` strings (`§5.1`).
  2. **Compact JSON Serialization:** Serialize via `JSON.stringify(doc)` without pretty-print indentation (`null, 2`) in both `CloudPostgresWorkspaceProvider.writeDecisionLedger` (`SRS-02` §3.3) and `Node 7` `vault_file_commit_required` SSE emission (`~20%` byte reduction).
  3. **32-Hex `ownBodyHash` & Deduplicated `evidenceRefs`:** Persist `AnchoredSectionTarget.ownBodyHash` as a `32`-hex (`128-bit`) prefix (`SRS-05` §4.1) and store `PositiveJustification.evidenceRefs` as deduplicated `"fileId#headingSlug"` strings without repeating hashes; omit `alternativeJustifications` unless explicitly populated.
  4. **`SUPERSEDED` Historical Node Compaction:** When transitioning a node to `lifecycleStatus === "SUPERSEDED"`, retain node identity, winning `selectedOptionKey` alternative entry, concise `selectionRationale`, `lifecycleStatus`, and `supersededByDecisionId` while pruning rejected `evaluatedAlternatives` payloads (`~65%` reduction per superseded node).
  5. **Sharding Threshold & E2EE Ceiling:** Single-file `decisions.ledger.json` supports **`1,200–1,500` active nodes** (`ledgerShardTriggerNodes = 1500`) within **`<= 3.75 MB` pre-Base64 / `<= 5.0 MB` (`5,120 KB`) post-`+33%` Base64** (`ADR-012` §5.3 & `ADR-016`). Crossing `1,500` active nodes or `3.75 MB` pre-Base64 triggers migration to `decisions.index.json` + domain-sharded node files with identical graph-tool signatures.
  6. **Retirement of Legacy SQL Mirror Helpers:** Deprecate and remove `loadProjectDecisionLedger` and `syncMasterLedgerToProjectStore` from `../../src/core/agent/atms/dag.ts`; all ledger reads and writes route exclusively through `IWorkspaceProvider.readDecisionLedger()` and `IWorkspaceProvider.writeDecisionLedger(...)`.

### 4.2. `Node 7` Atomic `OCC` `1-shot Rebase` & Persistence Completeness (`REQ-LEDGER-02`) *(Planned / New)*

File: `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`

1. **Read Concurrency Token & Pre-Write Encryption Check:** `ledgerCommitNode` (`Node 7`) reads `{ document: baseDoc, version: expectedVersion, etag: expectedEtag } = await ctx.workspaceProvider.readDecisionLedger()` (`SRS-02` §3.1) and inspects `ctx.workspaceProvider.listWorkspaceTree()` (and workspace encryption status per `SRS-02` §3.3) **strictly BEFORE any write attempt** (fixing the `v1.1` write-before-check sequence in `resolution-and-ledger-nodes.ts`):
   - **Encrypted Workspace / Ledger Pre-Write Guard (`ledgerEntry?.isEncrypted === true` or encrypted workspace):** `Node 7` MUST bypass `ctx.workspaceProvider.writeDecisionLedger(...)` entirely (never attempting a plaintext SQL write into `schema.files.content`) and emit one compact `v2.1.0` `JSON.stringify(finalLedgerDoc)` payload via `vault_file_commit_required` SSE (`SRS-02` §3.3 & §4.3).
2. **Deterministic `1-shot Rebase` on `DecisionLedgerConflictError` (Unencrypted Workspaces):**
   - For unencrypted workspaces, `Node 7` calls `ctx.workspaceProvider.writeDecisionLedger(finalLedgerDoc, { expectedVersion, expectedEtag })` (`SRS-02` §3.3 atomic SQL `WHERE version = expectedVersion` + `.returning({ id })`).
   - If `DecisionLedgerConflictError` (`409 DECISION_LEDGER_CONFLICT`) is thrown:
     1. Re-read authoritative `{ document: latestDoc, version: latestVersion, etag: latestEtag } = await ctx.workspaceProvider.readDecisionLedger()`.
     2. Deterministically rebase this turn's committed nodes, typed edges, `pendingHashRefreshes`, and `pending_nogood_mutations` onto `latestDoc` (preserving non-conflicting concurrent nodes/edges), re-run `normalizeLedgerGraphIntegrity`, and recompute 6-component `W_base` and `Post-Order DFS` `W_eff` weights.
     3. Retry `writeDecisionLedger(rebasedDoc, { expectedVersion: latestVersion, expectedEtag: latestEtag })` **at most once (`1` bounded retry)**.
     4. If the single retry throws `DecisionLedgerConflictError`, fail closed and propagate the error upward.
3. **Persistence Completeness Contract:**
   - Every committed `DecisionGraphNode` preserves `evaluatedAlternatives[].technicalConstraints`, deduplicated `PositiveJustification.evidenceRefs` (`"fileId#headingSlug"`), `evaluatedByModelId` (for `SRS-06` §4.2 drift attribution), `supersededByDecisionId`, `confirmationCount`, `semanticDrift`, `driftResolvedAt`, `AnchoredSectionTarget` (`relativePath`, `ownBodyHash`), and authoritative `isLoadBearing`.
   - Every persisted `DirectedDecisionEdge` preserves `relation` (`DEPENDS_ON | REFINES | OVERRIDES`), `edgeStrength`, `confidence`, `justification`, `source`, `cycleGuardDowngraded`, and `createdAt`.

### 4.3. Four Deterministic Decision Graph Tools (`REQ-LEDGER-03`)

Files: `../../src/core/agent/tools/decision-graph-tools.ts` & `../../src/core/agent/atms/dag.ts` (exposed to `search_discovery_node`).

All four pure functions and their Vercel AI SDK `tool()` wrappers are extended *(Planned / New)* with `includeInactive?: boolean` (default `false`, filtering strictly to `lifecycleStatus === "IN"` per [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §2.2):

1. **`searchDecisionLedger`:** `z.object({ query: z.string().optional(), conceptTags: z.array(z.string()).optional(), fileId: z.string().optional(), includeInactive: z.boolean().optional() })` — deterministic filter over `nodes`, sorted by `changeWeight.total` (`effectiveTotal`) descending, tie-broken by `decisionId` ascending.
2. **`getDecisionNodeDetails`:** `z.object({ decisionId: z.string().min(1), includeInactive: z.boolean().optional() })` — returns `{ node, incidentEdges }` (`{ node: null, incidentEdges: [] }` if node is inactive and `includeInactive !== true`).
3. **`traverseDecisionDependencies`:** `z.object({ decisionId: z.string().min(1), direction: z.enum(["upstream", "downstream", "both"]), maxDepth: z.union([z.literal(1), z.literal(2), z.literal("all")]), includeInactive: z.boolean().optional() })` — cycle-safe BFS returning `{ rootDecisionId, visitedNodes, traversedEdges, topologicalOrder }`, filtering structural traversal through `isActiveStructuralEdge` (excluding `OVERRIDES` and `cycleGuardDowngraded` edges per `SRS-05` §2.3).
4. **`getSectionGoverningDecisions`:** `z.object({ fileId: z.string().min(1), headingSlug: z.string().optional(), includeInactive: z.boolean().optional() })` — returns `{ directNodes, loadBearingAncestors, allGoverningNodes }` matching `(fileId, headingSlug)` plus upstream `isLoadBearing === true` ancestors; also consumed by the Post-Node-2 Lazy Drift Guard (`SRS-05` §4.4).

### 4.4. Epistemic Decoupling Contract (`REQ-EPIST-01 .. 03` — `ADR-013`)

Files: `../../src/core/agent/schemas/decision-schemas.ts` & `../../src/core/agent/nodes/jev-scoring-nodes.ts`.

1. **`NeutralOptionSchema` (Mandatory Pre-Scoring Contract):**
   ```typescript
   export const NeutralOptionSchema = z.object({
     optionKey: z.string().regex(/^[a-z0-9_]+$/),
     neutralSummary: z.string().min(5).max(220),
     technicalConstraints: z.array(z.string().max(160)).min(1).max(4),
   });
   export type NeutralDecisionOptionInput = z.infer<typeof NeutralOptionSchema>;
   ```
   - `System 2` (`Node 3`) MUST NEVER generate `rationaleAndPremises` prior to `System 1` evaluation, and `RESCORE_EXISTING_OPTIONS` (`post_settlement_viability_gate_node -> Node 5`) MUST strip `rationaleAndPremises` when copying `neutralOptions` from `C.evaluatedAlternatives`.
2. **Evidence-Grounded Evaluation Payload & Post-Adjudication Synthesis:**
   - `Node 5` constructs `GroundedDecisionEvaluationRequestItem` combining `options: readonly NeutralDecisionOptionInput[]`, verbatim `workspaceEvidence` (with `vault_ref://` dereferenced transiently in RAM to `<= 2,400` chars per `SRS-02` §4.3), `governingPriorDecisions` (active `IN` priors + vault-redacted `activeNogoodPrinciples` per `SRS-05` §3.4), and optional `priorDecisionContext`.
   - `synthesizePostAdjudicationRationales` executes strictly *after* conformal triage concludes and passes the resulting `selectionRationale` through `redactVaultPlaintextsForState` (`SRS-02` §4.3) before persisting into `stateDelta`.
3. **Delegation to [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md):**
   - Model-agnostic `SystemOneProvider` transport (replacing direct `POST /v1/decisions` / hardcoded `typesafe/jev-1.13` -> `fastino/glide` coupling), Dual-Space Conformal Triage (`triageIndependentNoul` & `triageComparativeChoice`, superseding single-space `LAC` `classifyDecisionConformalAPS`), guarded HITL option pruning, and `CalibrationStore` offline calibration + dual-layer `userId` drift monitoring (retiring online `recordFeedbackScore`) are specified authoritatively in [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md).

---

## 5. Six-Component Change Weight ($W_{\text{base}} / W_{\text{eff}}$), Reverse-Topo Gated `EE2`, Anti-Domino Gate & Hybrid Retrieval (`ADR-014`)

### 5.1. `WEIGHT_HYPERPARAMS`, provider-agnostic `DecisionProvenance` & 6-Component Locally Monotonic Formula (`REQ-WEIGHT-01`) *(Planned / New)*

File: `../../src/core/agent/atms/invalidation.ts` (superseding the previous `[45, 25, 20, 10]` 4-source linear formula).

All calibration coefficients are centralized in `WEIGHT_HYPERPARAMS` and guarantee **local monotonicity** (growing unrelated workspace domains or files never dilutes existing decision weights):

```typescript
export const WEIGHT_HYPERPARAMS = {
  totalMin: 10,
  totalMax: 100,
  // 1. Structural [8, 36]
  structuralBase: 8,
  structuralScale: 14.0,
  structuralMeanBlend: 0.55,
  structuralMaxBlend: 0.45,
  structuralCouplingWeight: 0.45,
  structuralRollbackWeight: 0.55,
  // 2. Provenance [0, 22]
  provenanceHitl: 22,
  provenanceEscalatedBase: 15,
  provenanceEscalatedMarginScale: 4,
  provenancePrimaryBase: 11,
  provenancePrimaryMarginScale: 5,
  provenanceConservativeScale: 3,
  // 3. Topology [0, 20] (local exponential saturation, no global N_V denominator)
  topologyMax: 20,
  topologyDecayK: 0.18,
  edgeWeightHardPrerequisite: 1.0,
  edgeWeightSoftAlignment: 0.45,
  indirectDependentFactor: 0.5,
  // 4. Surface [0, 10] (local exponential saturation, no global F_ws denominator)
  surfaceMax: 10,
  surfaceDecayK: 0.35,
  surfaceArchitecturalPathWeight: 1.5,
  surfaceDefaultPathWeight: 1.0,
  surfaceCrossFilePenalty: 1.5,
  // 5. Grounding [0, 7] & 6. Empirical [0, 5]
  groundingNormalMax: 7.0,
  groundingDriftedMax: 2.5,
  empiricalMax: 5,
  empiricalPerConfirmation: 2,
  empiricalDriftPenalty: 4,
  // EE2, Gate & Retrieval Thresholds
  ee2MinEdgeConfidence: 0.85,
  loadBearingWeightThreshold: 50,
  relationalConfidenceIndependentMax: 0.45,
  relationalConfidenceFullGateMin: 0.70,
  peripheralAmbiguityBypassMaxWeight: 40,
  maxCandidatesPerAssumption: 6,
  maxActiveNogoods: 500,
  nogoodMinConfidence: 0.90,
  ledgerShardTriggerNodes: 1500,
} as const;
```

#### Component Equations (`36 / 22 / 20 / 10 / 7 / 5`)

$$W_{\text{base}}(d) = \text{clamp}_{[10, 100]}\!\Big( W_{\text{structural}}^* + W_{\text{provenance}}^* + W_{\text{topology}}^* + W_{\text{surface}}^* + W_{\text{grounding}}^* + W_{\text{empirical}}^* \Big)$$

| Component | Range | Exact Deterministic Formula | Normalization & Edge Rules |
| :--- | :---: | :--- | :--- |
| **$W_{\text{structural}}^*$** | $[8, 36]$ | $\text{round}\!\Big(8 + 14.0 \cdot \big(0.55\,(0.45 C + 0.55 R) + 0.45\,\max(C, R)\big)\Big)$ | $C, R \in [0, 2]$ clamped (`default = 1.5` for `CORE_ARCHITECTURAL`, `0.5` for `PERIPHERAL`). |
| **$W_{\text{provenance}}^*$** | $[0, 22]$ | `USER_EXPLICIT_HITL`: `22`; `SYSTEM1_ESCALATED_DIRECT`: `15 + round(4 * m)`; `SYSTEM1_PRIMARY_DIRECT`: `11 + round(5 * m)`; `SYSTEM1_CONSERVATIVE`: `round(3 * m * g)` | $m = \text{clamp}_{[0, 1]}(\text{dominanceMargin})$, $g = \text{clamp}_{[0, 1]}(\text{evidenceGrounding})$. `normalizeProviderLedgerToV2` maps legacy `SYSTEM1_DIRECT_APS -> SYSTEM1_PRIMARY_DIRECT` and `SYSTEM2_ESCALATED_APS -> SYSTEM1_ESCALATED_DIRECT`. |
| **$W_{\text{topology}}^*$** | $[0, 20]$ | $0$ if $D_{\text{eff}} = 0$, else $\text{round}\!\Big(20 \cdot \big(1 - e^{-0.18\, D_{\text{eff}}}\big)\Big)$, where $D_{\text{eff}} = \sum_{\text{dir}} w_e + 0.5 \sum_{\text{ind}} w_e$ | Traverses `dependedBy` over active `IN` dependents linked by `isActiveStructuralEdge` (`DEPENDS_ON` / `REFINES` only; excludes `OVERRIDES` and `cycleGuardDowngraded`). $w_e = 1.0$ for `HARD_PREREQUISITE`, $w_e = 0.45$ for `SOFT_ALIGNMENT`. |
| **$W_{\text{surface}}^*$** | $[0, 10]$ | $0$ if no sections, else $\text{round}\!\Big(10 \cdot \big(1 - e^{-0.35\, S_{\text{eff}}}\big)\Big)$, where $S_{\text{eff}} = \sum_{s} \omega_{\text{path}}(s.\text{relativePath}) + 1.5 \cdot \max(0, F_{\text{aff}} - 1)$ | $\omega_{\text{path}} = 1.5$ when `relativePath` matches `/(arch|adrs?|specs?|srs|security|schema)/i`, else `1.0`. $F_{\text{aff}}$ = unique `fileId` count across deduplicated `affectedSections`. |
| **$W_{\text{grounding}}^*$** | $[0, 7]$ | $\text{round}\!\big((\text{semanticDrift} \;?\; 2.5 : 7.0) \cdot \text{clamp}_{[0, 1]}(g)\big)$ | Attenuates from `7.0` to `2.5` only upon confirmed `ownBodyHash` semantic drift (`SRS-05` §4.5); restores when `driftResolvedAt` clears `semanticDrift = false`. |
| **$W_{\text{empirical}}^*$** | $[0, 5]$ | $\max\!\big(0,\; \min(5,\; 2 \cdot \text{confirmationCount} - (\text{semanticDrift} \;?\; 4 : 0))\big)$ | `confirmationCount` increments strictly on non-gamable verification (`HITL preserve_prior` or `SEMANTIC_EARLY_CUTOFF`). |

- **Backward-Compatible Updated Signature & Non-Mutating Input Invariant:**
  ```typescript
  export function computeDecisionChangeWeight(
    node: DecisionGraphNode,
    allNodes: Readonly<Record<string, DecisionGraphNode>>,
    edges: ReadonlyArray<DirectedDecisionEdge> = [],
  ): ChangeWeightBreakdown;
  ```
  - Accepting optional `edges: ReadonlyArray<DirectedDecisionEdge> = []` maintains backward compatibility with existing 2-argument callers while matching `SRS-05` §2.5 (`computeDecisionChangeWeight(node, projected, ledgerEdges)`) so $W_{\text{topology}}^*$ inspects `edgeStrength` (`HARD_PREREQUISITE` vs. `SOFT_ALIGNMENT`) and `isActiveStructuralEdge` directly.
  - `computeDecisionChangeWeight`, `recomputeEffectiveWeightsPostOrder`, `resolveATMSCascadeBFS`, and `computeMinimalSectionInvalidationMap` MUST clone working structures and NEVER mutate input `masterLedger`, `edges`, or `linkedAssumptions` references in place.

### 5.2. Reverse-Topological (`Post-Order DFS`) Gated Hard-Edge AGM `EE2`, Permanent `impactTier` & `Node 7` SSOT (`REQ-WEIGHT-02`) *(Planned / New)*

Files: `../../src/core/agent/atms/invalidation.ts` & `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`.

1. **Reverse-Topological (`Post-Order DFS`, Leaves-to-Roots) Gated Hard-Edge `EE2`:**
   $$W_{\text{eff}}(d) = \max\!\Big(W_{\text{base}}(d),\; \max_{\substack{c \in \text{dependedBy}(d),\; \text{lifecycleStatus}(c) = \text{IN} \\ \text{edgeStrength}(c \to d) = \text{HARD\_PREREQUISITE} \\ (\text{edge.confidence} \ge 0.85 \;\lor\; \text{edge.source} = \text{USER\_EXPLICIT\_HITL})}} W_{\text{eff}}(c)\Big)$$
   ```typescript
   export function recomputeEffectiveWeightsPostOrder(
     targetRootIds: readonly string[],
     allNodes: Readonly<Record<string, DecisionGraphNode>>,
     edges: ReadonlyArray<DirectedDecisionEdge>,
   ): Record<string, DecisionGraphNode> {
     // 1. Clone allNodes and collect target nodes + all transitive ancestors via collectTransitiveAncestors
     // 2. Compute fresh 6-component W_base(d) for every node in the impacted closure
     // 3. Build hard-gated child adjacency map: parentId -> eligible IN childIds where
     //    isActiveStructuralEdge(edge) && edge.edgeStrength === "HARD_PREREQUISITE" &&
     //    ((edge.confidence ?? 0) >= WEIGHT_HYPERPARAMS.ee2MinEdgeConfidence ||
     //     edge.source === "USER_EXPLICIT_HITL")
     // 4. Run memoized Post-Order DFS (cycle-guarded via visiting set):
     //    computeWeff(d) = max(W_base(d), ...eligibleChildren.map(computeWeff))
     // 5. Persist { ...baseBreakdown, baseTotal: W_base, effectiveTotal: W_eff, total: W_eff }
     //    and authoritative Node 7 SSOT: isLoadBearing = (W_eff >= 50 || node.impactTier === "CORE_ARCHITECTURAL")
   }
   ```
   - Traversing leaves-to-roots guarantees multi-hop chains (depth $\ge 2$) never read stale `effectiveTotal` values.
2. **Strict `baseTotal` vs. `effectiveTotal` Consumer Separation:**
   - `evaluateAntiDominoGate` reads `effectiveTotal` ($W_{\text{eff}}$).
   - `Node 5` (`jev_conformal_scorer_node`) reads `baseTotal` ($W_{\text{base}}$) exclusively from `buildProvisionalLedgerProjection` for parent context weight $W_{\text{context}}$ (`SRS-06` §3.3), preventing sibling contamination across shared ancestors.
3. **Permanent `impactTier` Isolation & `Node 7` `isLoadBearing` SSOT:**
   - Permanent `impactTier` (`"CORE_ARCHITECTURAL" | "PERIPHERAL"`) is computed exclusively from intrinsic structural risk:
     $$R_{\text{struct}}(C, R, W_{\text{context}}) = \min\!\left(2,\; \max\!\left(C,\; R,\; \frac{C + R}{1.8}\right) + 0.25 \cdot \frac{W_{\text{context}}}{100}\right), \qquad \text{impactTier} = (R_{\text{struct}} \ge 1.5) \;?\; \text{"CORE\_ARCHITECTURAL"} : \text{"PERIPHERAL"}$$
   - Transient `conformalRiskTier` escalations in `Node 5` (`SRS-06` §3.3) MUST NEVER mutate persisted `impactTier`.
   - `Node 5` writes provisional `isLoadBearing = (impactTier === "CORE_ARCHITECTURAL")`; **`Node 7` owns and persists the authoritative SSOT** `isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")` after `recomputeEffectiveWeightsPostOrder`.

### 5.3. Three-Zone Relational Confidence Routing, Dual Safety Check & Anti-Domino Gate (`REQ-WEIGHT-03`) *(Planned / New)*

Files: `../../src/core/agent/atms/invalidation.ts` & `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`.

```mermaid
flowchart TD
    REL["REOPENS_OR_OVERRIDES Link<br/>(rel.confidence, Node 4 withMeteredNodeGate)"] --> Z{"rel.confidence Zone"}
    Z -- "< 0.45" --> IND["Treat as INDEPENDENT"]
    Z -- "0.45 <= conf < 0.70<br/>(Ambiguity Zone)" --> PER{"Peripheral & W_eff < 40?<br/>(Not CORE_ARCHITECTURAL / HITL)"}
    PER -- "Yes" --> IND
    PER -- "No (W_eff >= 40 / Core / HITL)" --> T2{"config.tier2ModelId<br/>configured?"}
    T2 -- "Yes" --> ESC2["Escalate Pair to tier2ModelId<br/>(Metered -> actualTotalCostMicro)"]
    T2 -- "No" --> ADV["Inject governing_constraints<br/>+ Emit HITL Alert"]
    Z -- ">= 0.70<br/>(Full Anti-Domino Gate)" --> DUAL{"Dual Safety Check:<br/>intentType == DIRECT_USER_INSTRUCTION<br/>AND is_explicit_user_override_request?"}
    DUAL -- "No (Collateral / Unconfirmed)" --> COLL{"W_eff >= 40 OR HITL<br/>OR CORE_ARCHITECTURAL?"}
    COLL -- "Yes" --> CON["CONSTRAINED_BY_PRIOR<br/>(Route to Node 9 if all constrained)"]
    COLL -- "No: W_eff >= 25 OR D+ >= 1" --> HITL["ESCALATE_TO_HITL<br/>(Merge conflictingAssumptionIds[])"]
    COLL -- "No: W_eff < 25 AND D+ == 0" --> LOC["LOCALIZED_OVERRIDE"]
    DUAL -- "Yes (Confirmed Direct Override)" --> DIR{"W_eff >= 50 OR CORE_ARCHITECTURAL<br/>OR D+ >= 1?"}
    DIR -- "Yes" --> HITL
    DIR -- "No" --> LOC
```

1. **Three-Zone Relational Confidence Routing (`0.45 / 0.70`):**
   - **`rel.confidence < 0.45`:** Treat as `INDEPENDENT`.
   - **`0.45 <= rel.confidence < 0.70` (Ambiguity Zone — Exhaustive Partition):**
     - **Peripheral Bypass:** If `W_eff < 40 && priorNode.impactTier !== "CORE_ARCHITECTURAL" && priorNode.provenance !== "USER_EXPLICIT_HITL"`: bypass safely as `INDEPENDENT`.
     - **Non-Peripheral Guard (`W_eff >= 40 || priorNode.impactTier === "CORE_ARCHITECTURAL" || priorNode.provenance === "USER_EXPLICIT_HITL"` — covering all `40 <= W_eff < 50`, `W_eff >= 50`, core, and HITL nodes with zero unhandled gap):** Silent drop is strictly prohibited. If `config.tier2ModelId` is configured (`SRS-06` §2.1), re-evaluate the pair on `tier2ModelId` (metered into `Node 4`'s `actualTotalCostMicro` via `withMeteredNodeGate`); otherwise inject `priorNode` into `governing_constraints` and emit an `HITL` alert into `question_queue`.
   - **`rel.confidence >= 0.70`:** Proceed to full `evaluateAntiDominoGate`.
2. **Dual Safety Check (`is_explicit_user_override_request`):**
   - For `REOPENS_OR_OVERRIDES` links, `Node 4` lazily reads the `SystemOneProvider` `noul` primitive `is_explicit_user_override_request` (`SRS-06` §2.5).
   - The `DIRECT_USER_INSTRUCTION` branch in `evaluateAntiDominoGate` is entered **if and only if** `assumption.intentType === "DIRECT_USER_INSTRUCTION"` **AND** `is_explicit_user_override_request` is confirmed; otherwise the assumption is evaluated under the stricter `INFERRED_COLLATERAL_ASSUMPTION` branch.
3. **Anti-Domino Gate Verdict Rules (`evaluateAntiDominoGate`):**
   - Let $W_{\text{eff}} = \text{weight.effectiveTotal}$ and $D^+(d_{\text{old}})$ = count of active `IN` transitive dependents over structural edges (`DEPENDS_ON` / `REFINES`).
   - **Collateral / Unconfirmed Branch:**
     - `W_eff >= 40 || priorNode.provenance === "USER_EXPLICIT_HITL" || priorNode.impactTier === "CORE_ARCHITECTURAL"` $\rightarrow$ `"CONSTRAINED_BY_PRIOR"`.
     - Else if `W_eff >= 25 || D^+(d_old) >= 1` $\rightarrow$ `"ESCALATE_TO_HITL"`.
     - Else $\rightarrow$ `"LOCALIZED_OVERRIDE"`.
   - **Confirmed `DIRECT_USER_INSTRUCTION` Branch:**
     - `W_eff >= 50 || priorNode.impactTier === "CORE_ARCHITECTURAL" || D^+(d_old) >= 1` $\rightarrow$ `"ESCALATE_TO_HITL"`.
     - Else $\rightarrow$ `"LOCALIZED_OVERRIDE"`.
4. **Escalation Card Grouping & `CONSTRAINED_BY_PRIOR -> Node 9` Routing:**
   - Multiple assumptions conflicting with the same `priorNode.decisionId` MUST be merged into a single `antidomino_<priorNode.decisionId>` card carrying `conflictingAssumptionIds: string[]` (consumed by `Node 6` `matchingAssumptions` per `SRS-06` §3.6; `overrideReason` lives exclusively on `ClarificationResponseSchema`).
   - If every extracted assumption evaluates to `CONSTRAINED_BY_PRIOR` (with zero `ESCALATE_TO_HITL` cards and zero unconstrained assumptions), `Node 4` populates `state.governing_constraints` and `G-04` routes directly to `Node 9` (`direct_response_node`) so the user receives an explicit constraint explanation.

### 5.4. Hybrid $O(N)$ Candidate Retrieval & `RelationalLinkPairInputSchema` (`REQ-WEIGHT-04`) *(Planned / New)*

Files: `../../src/core/agent/atms/candidate-retriever.ts`, `../../src/core/agent/atms/relational-linker.ts`, `../../src/core/agent/schemas/decision-schemas.ts`.

1. **Batch-Capable Retriever API, `candidateDecisionIds` Priority & Active Filtering:**
   - Extend `CandidateRetrievalInput` (`../../src/core/agent/atms/candidate-retriever.ts`) with `readonly candidateDecisionIds?: readonly string[];` so `linkAssumptionsToPriorDecisions` preserves `Node 2` / `Node 3` discovered prior decision IDs (`mergeCandidateDecisionIds`) as high-priority candidates rather than discarding them.
   - Introduce a batch-capable entry point while preserving single-assumption backward compatibility:
     ```typescript
     export interface CandidateRetrievalBatchOptions {
       readonly maxCandidates?: number; // Default WEIGHT_HYPERPARAMS.maxCandidatesPerAssumption = 6
       readonly includeInactive?: boolean; // Default false (IN-only per SRS-05 §2.2)
       /**
        * Optional breadcrumb map keyed by `${fileId}#${headingSlug}` -> breadcrumb path segments,
        * hydrated from `state.search_report.evidenceItems` / `listHeadingsTree`.
        * Falls back to exact `(fileId, headingSlug)` match when absent.
        */
       readonly breadcrumbLookup?: ReadonlyMap<string, readonly string[]>;
     }

     export function retrieveCandidatePriorDecisionsBatch(
       assumptions: readonly CandidateRetrievalInput[],
       masterLedger: Readonly<Record<string, DecisionGraphNode>>,
       options?: CandidateRetrievalBatchOptions,
     ): ReadonlyMap<string, DecisionGraphNode[]>;
     ```
     - `linkAssumptionsToPriorDecisions` invokes `retrieveCandidatePriorDecisionsBatch(...)` once per batch, while single-assumption `retrieveCandidatePriorDecisions(assumption, masterLedger, maxCandidates)` delegates to it so existing callers and unit suites remain unbroken.
   - `collectEligibleLedgerNodes(masterLedger, includeInactive = false)` filters strictly to `isDecisionNodeActive(node)` (`lifecycleStatus === "IN"`, `SRS-05` §2.2) and excludes system-reserved sentinels.
2. **Single-Pass $O(N)$ BM25 Indexing with `technicalConstraints`:**
   - `buildDecisionDocumentChunk` indexes `alternative.technicalConstraints` alongside `topicSlug`, `questionPrompt`, `selectedOptionKey`, `selectionRationale`, and `evaluatedAlternatives`.
   - Inside `retrieveCandidatePriorDecisionsBatch`, `LexicalBM25SearchEngine` is constructed **once per assumption batch** ($O(N)$ over `eligibleCandidates`) rather than rebuilt per assumption ($O(A \cdot N)$).
3. **Hierarchical `HeadingNode.breadcrumb` `LCA depth` & Composite Ranking (`maxCandidatesPerAssumption = 6`):**
   - `computeAstSectionProximityScore` computes normalized Lowest Common Ancestor (`LCA`) depth over `HeadingNode.breadcrumb` segment arrays resolved via `options.breadcrumbLookup` (`${fileId}#${headingSlug}`, hydrated from `search_report.evidenceItems` / `listHeadingsTree`), falling back cleanly to exact `(fileId, headingSlug)` equality when breadcrumb metadata is unavailable (replacing delimiter-based slug-prefix string heuristics while retaining the invariant that shared sections are strictly a retrieval signal, never an automatic dependency edge).
   - Composite candidate ranking combines:
     1. `astSectionProximity` (`HeadingNode.breadcrumb` `LCA depth`),
     2. **IDF-weighted Jaccard** similarity over normalized `conceptTags`,
     3. `lexicalBm25` (`bm25 / (1 + bm25)` from the single-pass batch index),
     4. `graphNeighborhoodScore` (1-hop `dependsOn` / `dependedBy` proximity to `candidateDecisionIds` / governing constraints), and
     5. `weightPriorBoost` (bounded tie-breaking / salience prior from `changeWeight.effectiveTotal`).
   - Output is capped at **`DEFAULT_MAX_CANDIDATE_DECISIONS = 6`** (`WEIGHT_HYPERPARAMS.maxCandidatesPerAssumption = 6`, reduced from `8`) to remain safely within `SystemOneProvider`'s shared `<= 80` questions/request chunk budget (`SRS-06` §2.4).
4. **Full-Context `RelationalLinkPairInputSchema` (`../../src/core/agent/schemas/decision-schemas.ts`):**
   ```typescript
   export const RelationalLinkPairInputSchema = z.object({
     assumptionId: z.string(),
     candidateDecisionId: z.string(),
     assumptionStatement: z.string(),
     candidatePrompt: z.string(),
     candidateSelectedOption: z.string(),
     /** Concise winning rationale (<= 300 chars) for accurate relational adjudication (Planned / New). */
     candidateSelectionRationale: z.string().max(300).optional(),
     /** Evaluated alternative summaries & technicalConstraints (Planned / New). */
     candidateEvaluatedAlternatives: z.array(EvaluatedAlternativeSchema).optional(),
     /** Anchored affected sections for scope comparison (Planned / New). */
     candidateAffectedSections: z.array(SectionTargetSchema).optional(),
     sharedConceptTags: z.array(z.string()).default([]),
   });
   ```
   `buildComparisonPair` (`../../src/core/agent/atms/relational-linker.ts`) MUST populate `candidateSelectionRationale` (truncated to `<= 300` chars), `candidateEvaluatedAlternatives`, and `candidateAffectedSections` on every emitted pair.

---

## 6. Verification & Acceptance Criteria (`../../src/test/agent/`)

All verification suites MUST pass deterministically under `npm run test` (`vitest.config.mts`) with zero external network calls and zero artificial mocks across internal integration boundaries.

1. **Runtime Engine, `v: 2` Checkpoints & Reducers (`checkpoint-serializer.test.ts`, `native-graph-runner.test.ts`, `reducers-and-state.test.ts`):**
   - Assert `encryptAgentGraphState` emits `EncryptedCheckpointEnvelopeV2` (`v: 2, encoding: "gzip"`), compresses serialized JSON prior to `AES-256-GCM`, and `decryptAgentGraphState` round-trips both `v: 2` and legacy `v: 1` envelopes losslessly.
   - Assert `redactVaultPlaintextsForState` strips active vault plaintexts (`>= 4` chars) before checkpointing while any unredacted `>= 4`-char plaintext reaching `assertNoVaultPlaintextLeak` throws `CheckpointVaultLeakError`.
   - Assert `ElixentNativeGraphRunner` injects monotonic `ctx.currentStepIndex`, enforces `maxSuperSteps = 35` (`MaxSuperStepsExceededError`), resets `search_loop_count` to `0` on `resetSearchLoopCount: true`, and merges `scored_decisions` by `decisionId` via `reduceScoredDecisions`.
2. **9+1 Topology, Routing Gates & Fail-Closed Boundaries (`canonical-nodes-discovery-and-response.test.ts`, `canonical-nodes-assumptions-and-scoring.test.ts`, `canonical-nodes-hitl-ledger-mutator.test.ts`, `agent-stream-route.test.ts`):**
   - Assert `post_settlement_viability_gate_node` enforces `MAX_REVALIDATION_WAVES = 4`, executes `SEMANTIC_EARLY_CUTOFF` (`>= 0.85` & `>= 0.80`, populating `cutoff_surviving_ids` and `proseRefSyncOnly: true`), `RESCORE_EXISTING_OPTIONS` (stripping `rationaleAndPremises`), `REGENERATE_OPTION_SPACE` (`<= 1`/decision cap via `regenerated_decision_ids` + `G-03` `bypassRelationalLinkingForStaleChild`), and forwards Wave-4 `deferredStaleDecisionIds` to `Node 7 -> Node 8 / Node 9`.
   - Assert `gateG05` evaluates mixed batches in exact priority order (`Node 2 -> Node 3 -> Node 6 -> post_settlement_viability_gate_node`), `gateAfterHitlClarification` compares unconstrained assumption IDs against `scored_decisions` IDs and routes directly to `Node 7` on Wave-4 post-HITL resumption (`revalidation_wave_depth >= 4`), `gateG04` routes all-`CONSTRAINED_BY_PRIOR` turns to `Node 9`, and `gateG06` routes empty `invalidation_map` + empty `pending_file_actions` turns to `Node 9` regardless of `targetFileIds`.
   - Assert `Nodes 1, 2, 3, 9` rethrow `503`, `429`, `CircuitBreakerOpenError`, `AllKeysExhaustedError`, `RedisUnavailableError`, and `AbortError` in non-test environments (triggering `withMeteredNodeGate` `100%` refund), `Node 3` restricts `buildFallbackNeutralOptions` to `NODE_ENV === "test"`, `Node 9` throws on `fullStream` `part.type === "error"` and guarantees terminal SSE delivery, and metered nodes report exact `NodeTokenUsage` / `actualTotalCostMicro` (`{ inputTokens: 0, outputTokens: 0 }` when skipping LLM calls).
3. **`v2.1.0` Ledger, `OCC` `1-shot Rebase` & Graph Tools (`decision-ledger-v2-and-weight-gate.test.ts`, `atms-dag-and-cascade.test.ts`):**
   - Assert `Node 7` checks workspace/ledger encryption prior to writing (emitting compact `v2.1.0` `vault_file_commit_required` without plaintext SQL writes for encrypted workspaces), writes compact `v2.1.0` JSON (`!("decisions" in parsed)`, no `null, 2` indentation, compacted `SUPERSEDED` alternatives, full `technicalConstraints`, deduplicated `evidenceRefs`, typed edges, `supersededByDecisionId`), executes deterministic `1-shot Rebase` on `DecisionLedgerConflictError` (failing closed on second conflict), and that legacy `loadProjectDecisionLedger` / `syncMasterLedgerToProjectStore` helpers are retired.
   - Assert all 4 graph tools default to `includeInactive = false` (`IN`-only) and exclude `OVERRIDES` / `cycleGuardDowngraded` edges from `traverseDecisionDependencies`.
4. **6-Component Change Weight, `Post-Order DFS` `EE2`, Three-Zone Gate & $O(N)$ Hybrid Retriever (`decision-ledger-v2-and-weight-gate.test.ts`, `atms-dag-and-cascade.test.ts`):**
   - Assert exact numerical outcomes of the 6-component formula (`36 / 22 / 20 / 10 / 7 / 5` via `computeDecisionChangeWeight(node, allNodes, edges)`), local monotonicity under unrelated workspace growth, `ownBodyHash` drift attenuation (`7.0 -> 2.5` and `-4` empirical penalty), `Post-Order DFS` multi-hop hard-edge `EE2` promotion (`baseTotal` preserved vs. `effectiveTotal` promoted), permanent `impactTier` isolation, and `Node 7` SSOT `isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")`.
   - Assert three-zone confidence routing (`< 0.45` independent, `[0.45, 0.70)` peripheral `W_eff < 40` bypass vs. non-peripheral `W_eff >= 40` / core / HITL `tier2ModelId` or `HITL` guard, `>= 0.70` full gate), `is_explicit_user_override_request` dual safety check, merged `conflictingAssumptionIds[]` escalation cards, non-mutating input purity in `invalidation.ts`, and `retrieveCandidatePriorDecisionsBatch` single-pass $O(N)$ BM25 + `breadcrumbLookup` `LCA` + `IDF-weighted Jaccard` retrieval capped at `K = 6` with full `RelationalLinkPairInputSchema` fields.
