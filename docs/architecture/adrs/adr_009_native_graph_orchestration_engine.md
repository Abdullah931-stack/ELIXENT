# ADR-009: Replacing `@langchain/langgraph` with a Zero-Dependency Native Graph Orchestration Engine (`Elixent Native Graph Engine`)

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-009` (`ELIXENT-ADR-009`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — Core Implemented + Phase 3 v: 2 Gzip Checkpoints, Reducers, 29-Channel State, NodeTokenUsage & maxSuperSteps = 35 Implemented (v0.32.0) + Phase 5 9+1 Node Wiring, Vault Redaction & Single-Flight SSE Flush Implemented (v0.34.0)` |
| **Supersedes / Amends** | Supersedes the `@langchain/langgraph` runtime and `PostgresSaver` 3-table checkpointer mandate in [`ADR-001`](../01_architecture_vision_and_adrs.md) (§3.1) and [`ADR-005`](../01_architecture_vision_and_adrs.md) (§3.5); amends [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§2 & §3.1); coordinates with [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), and [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) |
| **Governing Execution Plan** | [`ELIXENT-EXECUTION-PLAN`](../../records/plans/elixent-architectural-evolution-execution-plan.md) |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/core/agent/engine/runner.ts`, `../../src/core/agent/state.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/graph.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`, `../../src/server/routes/agent.routes.ts`, `../../src/server/db/schema/langgraph-checkpoints.ts` (retired & deleted), `../../src/server/db/schema/agent-checkpoints.ts`, `../../package.json` |

## 1. Context & Problem Diagnosis

In [`ADR-001`](../01_architecture_vision_and_adrs.md) (§3.1), `@langchain/langgraph` was adopted as the cyclic state machine runtime while `Vercel AI SDK` handled model invocations. Following the Web-standard migration to **`Vite 6 SPA + TanStack Router + Hono RPC`** under [`ADR-006`](./adr_006_unified_vite_tanstack_hono_rpc_architecture.md) and [`ADR-007`](./adr_007_dual_plane_separation_and_als_request_context.md), an architectural evaluation of the agent orchestration layer (`../../src/core/agent/**` and `../../src/server/routes/agent.routes.ts`) identified four structural mismatches caused specifically by the `@langchain/langgraph` runtime engine:

1. **Conflation of Serializable State Deltas with Request-Scoped Runtime Context:**
   - `@langchain/langgraph` forces every node function to conform to `(state: AgentGraphState, config?: RunnableConfig) => Promise<Partial<AgentGraphState>>` (`../../src/core/agent/state.ts`).
   - Because `RunnableConfig.configurable` is an untyped `Record<string, unknown>` dictionary inspected by `PostgresSaver` metadata serializers, passing live request-scoped dependency instances—such as `IWorkspaceProvider` (`../../src/core/workspace/provider.ts`), `StreamGovernor` (`../../src/lib/metering/stream-governor.ts`), `AbortSignal`, and client-decrypted `ephemeralVaultPayloads`—requires untyped casts and risks leaking non-serializable references into checkpoint metadata.
2. **Three-Table Binary Checkpoint Fragmentation (`checkpoints`, `checkpoint_blobs`, `checkpoint_writes`):**
   - `PostgresSaver` (`@langchain/langgraph-checkpoint-postgres`) splits every super-step state snapshot across three PostgreSQL tables defined in `../../src/server/db/schema/langgraph-checkpoints.ts` (`checkpoints`, `checkpoint_blobs`, `checkpoint_writes`), serializing each state channel into an individual `bytea` row wrapped by `encryptAgentGraphState` / `decryptAgentGraphState` (`../../src/core/agent/checkpoint-serializer.ts`).
   - A single multi-node turn executes dozens of multi-row binary `INSERT`/`UPSERT` statements, whereas the entire `AgentGraphState` is already a pure JSON-serializable object that can be persisted atomically as a single `AES-256-GCM` encrypted envelope per `(thread_id, step_index)`.
3. **Dual Message Type Hierarchy (`@langchain/core/messages` vs. `Vercel AI SDK CoreMessage`):**
   - Retaining `@langchain/langgraph` requires importing `BaseMessage`, `HumanMessage`, `AIMessage`, and `ToolMessage` from `@langchain/core/messages` (`../../src/core/agent/state.ts`, `../../src/core/agent/nodes/search-nodes.ts`) while all model invocations execute through `Vercel AI SDK v7` (`../../src/lib/ai/client.ts`), forcing continuous message translation between the two SDKs.
4. **Silent Channel Dropping in `Annotation.Root`:**
   - `LangGraph`'s runtime channel registry (`Annotation.Root` in `../../src/core/agent/state.ts`) silently strips any property returned by a node if its key is not explicitly registered in `AgentGraphAnnotation`, bypassing TypeScript compile-time completeness checks whenever partial state shapes evolve.

### 1.1. Scaling, Write-Amplification & Security-Boundary Drivers

Operational scaling of the `Elixent Native Graph Engine` across larger decision ledgers, encrypted workspaces, and multi-wave truth-maintenance topologies introduces three additional architectural requirements:

5. **Checkpoint Payload Write Amplification (`v: 1` Uncompressed JSON):**
   - Under `v: 1` (`../../src/core/agent/checkpoint-serializer.ts`), `encryptAgentGraphState` serializes the full `AgentGraphState` as uncompressed UTF-8 JSON on every completed or interrupted node step (`ElixentNativeGraphRunner.persistCheckpoint` in `../../src/core/agent/engine/runner.ts`).
   - As `master_ledger` and cycle-scoped state grow across multi-step turns, uncompressed per-step persistence produces projected write amplification of `~60 MB/turn` into `agent_checkpoints.encrypted_state_blob`, motivating pre-encryption compression while preserving backward-compatible `v: 1` decryption for existing persisted rows.
6. **Zero-Knowledge Vault Plaintext Boundary on State-Persisted Fields:**
   - `assertNoVaultPlaintextLeak` (`../../src/core/agent/checkpoint-serializer.ts`) enforces zero-knowledge isolation by throwing `CheckpointVaultLeakError` (`VAULT_PLAINTEXT_LEAK_DETECTED`) whenever any active decrypted ephemeral vault plaintext ($\ge 4$ characters from `getActiveEphemeralVaultPlaintexts` in `../../src/lib/vault/ephemeral-memory-map.ts`) appears outside `vault_ref://` pointers in serialized checkpoint state.
   - Without deterministic pre-persistence redaction on state-persisted narrative and constraint fields (such as `selectionRationale` or cycle-scoped `conflictPrinciple` / `activeNogoodPrinciples`), transient vault excerpts referenced during reasoning can trip `CheckpointVaultLeakError` and terminate encrypted workspace turns.
7. **Super-Step Ceiling Saturation Under Multi-Wave Dependent Revalidation:**
   - The baseline super-step ceiling (`maxSuperSteps = 25` in `../../src/core/agent/engine/runner.ts` and `../../src/core/agent/graph.ts`) bounds single-pass and discovery-loop execution (`search_loop_count < 3`), but leaves insufficient step headroom when coordinated with [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md) for bounded multi-wave dependent revalidation (`MAX_REVALIDATION_WAVES = 4`), risking premature `MaxSuperStepsExceededError` termination on deep dependency cascades.

## 2. Accepted Decision & Architectural Contract

We supersede [`ADR-001`](../01_architecture_vision_and_adrs.md) (§3.1) by removing `@langchain/langgraph`, `@langchain/core`, and `@langchain/langgraph-checkpoint-postgres` from the codebase and replacing them with the **`Elixent Native Graph Engine`** (`../../src/core/agent/engine/runner.ts`), a deterministic, zero-dependency TypeScript state-machine runtime built directly on top of `Vercel AI SDK v7` and `Hono RPC`. In this extension, we extend this contract with `v: 2` `gzip`-compressed checkpoint envelopes, `redactVaultPlaintextsForState` sanitization, and an expanded `maxSuperSteps` ceiling (`25 -> 35`).

```mermaid
flowchart TB
    subgraph REQUEST ["1. Hono SSE Request Boundary (src/server/routes/agent.routes.ts)"]
        CTX["Typed AgentRuntimeContext<br/>(workspaceProvider, ephemeralVaultPayloads, liveDocumentSnapshots, emitSseEvent, abortSignal)"]
        CHECKPOINTER["Single-Table Encrypted Checkpointer<br/>(agent_checkpoints · v: 2 gzip + AES-256-GCM / v: 1 Read Compat)"]
    end

    subgraph ENGINE ["2. Elixent Native Graph Engine (src/core/agent/engine/)"]
        LOOP["Deterministic Step Loop<br/>(maxSuperSteps: 25 -> 35, MAX_REVALIDATION_WAVES = 4 [Planned / New])"]
        NODE_EXEC["Typed Node Executor:<br/>(state: Readonly&lt;AgentGraphState&gt;, ctx: AgentRuntimeContext) =&gt; Promise&lt;NodeExecutionResult&gt;"]
        REDUCER["Pure Deterministic State Reducers<br/>(src/core/agent/reducers.ts)"]
        EDGE_ROUTER["State-Predicate Edge Router<br/>(Pure TypeScript Discriminated Union)"]
        INTERRUPT_GATE["First-Class Interrupt Signal Handler<br/>(HITL_CLARIFICATION_REQUIRED | FILE_DELETION_APPROVAL_REQUIRED |<br/>ANTI_DOMINO_CONFIRMATION_REQUIRED | INSUFFICIENT_CREDITS)"]
        VAULT_GUARD["Pre-Checkpoint Vault Guard:<br/>redactVaultPlaintextsForState (Planned / New)<br/>-> assertNoVaultPlaintextLeak -> gzip (v: 2) -> AES-256-GCM"]

        LOOP --> NODE_EXEC --> INTERRUPT_GATE
        INTERRUPT_GATE -- "Continue" --> REDUCER --> EDGE_ROUTER --> LOOP
        REDUCER --> VAULT_GUARD
    end

    CTX --> ENGINE
    VAULT_GUARD ==>|"1 Atomic Upsert per Completed Node"| CHECKPOINTER
    INTERRUPT_GATE ==>|"Freeze State & Emit SSE Interrupt Frame"| CHECKPOINTER
```

1. **Strict Separation of `AgentGraphState` and `AgentRuntimeContext`, Metering Return Contract, and Cycle-Boundary State Invariants:**
   - Every graph node receives `(state: Readonly<AgentGraphState>, ctx: AgentRuntimeContext)` and returns a discriminated `NodeExecutionResult` (`"COMPLETED"` with `stateDelta`, or `"INTERRUPTED"` with `interruptReason`, `stateDelta`, and `interruptPayload`).
   - Persistent serializable graph state never mixes with live request dependencies (`workspaceProvider`, `ephemeralVaultPayloads`, `liveDocumentSnapshots`, `emitSseEvent`, `abortSignal`).
   - **Typed Node Metering Return Contract (`NodeExecutionResult.usage` & `actualTotalCostMicro`) `(Planned / New)`:** `NodeExecutionResult` (`../../src/core/agent/engine/runner.ts`) includes optional `usage?: { inputTokens: number; outputTokens: number; cachedInputTokens?: number; reasoningTokens?: number }` and `actualTotalCostMicro?: bigint | number` fields returned by executed nodes and consumed by `withMeteredNodeGate` (`../../src/lib/metering/node-gate.ts`). Nodes that complete without invoking a model return zero-token usage (`{ inputTokens: 0, outputTokens: 0 }`), while nodes invoking multiple models return the summed `actualTotalCostMicro`. `AgentRuntimeContext.currentStepIndex` supplies the per-step execution index so metered step-idempotency keys distinguish repeated node invocations within a single turn.
   - **Cycle-Boundary State Reset & Merge Invariants (`../../src/core/agent/state.ts` & `../../src/core/agent/reducers.ts`):**
     - `replaceMasterLedger: true` on `AgentGraphStateDelta` instructs `applyStateDelta` to replace `current.master_ledger` from an empty `{}` base via `reduceMasterLedger({}, delta.master_ledger ?? {})` rather than merging over prior checkpoint entries, preserving single-source-of-truth ledger authority at cycle entry.
     - `resetSearchLoopCount: true` `(Planned / New)` on `AgentGraphStateDelta` instructs `applyStateDelta` to reset `search_loop_count` to `0` at cycle boundaries, overriding the monotonically additive `reduceSearchLoopCount` accumulator (`Math.min(current + delta, MAX_SEARCH_LOOPS)`).
     - `reduceScoredDecisions` `(Planned / New)` replaces last-write array replacement on `scored_decisions` with deterministic upsert-merge keyed by `decisionId`, preserving settled cycle decisions across subsequent search-loop or revalidation-wave passes.
   - Exact TypeScript interfaces and state channel contracts are specified in [`SRS-01`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) (§2.3).
2. **Single-Table Encrypted Checkpoint Persistence (`agent_checkpoints`) with `v: 2` `gzip` Envelope `(Planned / New)`:**
   - Retire the three `PostgresSaver` tables (`checkpoints`, `checkpoint_blobs`, `checkpoint_writes` in `../../src/server/db/schema/langgraph-checkpoints.ts`) in favor of a single `agent_checkpoints` table (`../../src/server/db/schema/agent-checkpoints.ts`) keyed by `(thread_id, step_index)` storing one `AES-256-GCM` encrypted state blob per completed or interrupted node via `../../src/core/agent/checkpoint-serializer.ts`.
   - **`v: 2` Envelope Upgrade `(Planned / New)`:** `encryptAgentGraphState` upgrades `EncryptedCheckpointEnvelope` from `v: 1` (uncompressed UTF-8 JSON) to `v: 2` (`encoding: "gzip"`), applying `gzip` compression to the serialized JSON payload prior to `AES-256-GCM` encryption (preserving `HKDF-SHA-256` key derivation, 12-byte random IV, 16-byte GCM auth tag, and AAD binding). Based on projected benchmark estimates over multi-step architectural turns, pre-encryption `gzip` compression reduces `agent_checkpoints` write volume by `~75%–85%` (from `~60 MB/turn` to `~9–12 MB/turn`), while cycle-scoped persistence of active `state.nogoods` `(Planned / New)` per [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) avoids duplicating full-workspace registries in every step snapshot.
   - **Backward-Compatible `v: 1` Read Support `(Planned / New)`:** `isEncryptedCheckpointEnvelope` and `decryptAgentGraphState` must accept both `v: 1` (uncompressed JSON) and `v: 2` (`gzip`-compressed prior to `AES-256-GCM` encryption, decompressed post-decryption) so existing persisted checkpoints remain readable without a destructive table rewrite.
   - Exact Drizzle schema and zero-knowledge leak assertions are specified in [`SRS-01`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) (§2.2).
3. **Vault-Plaintext Redaction Enforcement (`redactVaultPlaintextsForState`) `(Planned / New)`:**
   - `redactVaultPlaintextsForState` (`../../src/lib/vault/ephemeral-memory-map.ts`) `(Planned / New)` enforces deterministic redaction of any active ephemeral vault plaintexts from state-persisted fields (e.g., `selectionRationale`, `conflictPrinciple`, and `activeNogoodPrinciples` per [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)) before `AgentGraphState` reaches `assertNoVaultPlaintextLeak` (`../../src/core/agent/checkpoint-serializer.ts`).
   - `assertNoVaultPlaintextLeak` remains the fail-closed final barrier prior to `gzip` compression and encryption, guaranteeing that `CheckpointVaultLeakError` (`VAULT_PLAINTEXT_LEAK_DETECTED`) still aborts any unexpected plaintext escape outside `vault_ref://` pointers.
4. **Bounded Multi-Wave Super-Step Ceiling (`maxSuperSteps: 25 -> 35`) `(Planned / New)`:**
   - `ElixentNativeGraphRunner` (`../../src/core/agent/engine/runner.ts`) and `createElixentAgentGraph` (`../../src/core/agent/graph.ts`) expand the default `maxSuperSteps` ceiling from `25` to `35` `(Planned / New)` while preserving `MaxSuperStepsExceededError` (`MAX_SUPER_STEPS_EXCEEDED`) as a hard termination guard.
   - This expansion is coordinated with [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md) to accommodate bounded multi-wave dependent revalidation (`MAX_REVALIDATION_WAVES = 4` `(Planned / New)`, tracked via `revalidation_wave_depth` in `AgentGraphState` `(Planned / New)`) alongside `search_loop_count < 3` discovery iterations and `HITL` resumption hops.

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the orchestration runtime variable (`Ceteris Paribus`), all alternatives are evaluated while holding the graph node topology (`ADR-010`), `Vercel AI SDK v7` model gateway (`../../src/lib/ai/client.ts`), `POST /v1/decisions` conformal cascade (`../../src/lib/jev/client.ts`), and pure reducers (`../../src/core/agent/reducers.ts`) strictly constant:

1. **Alternative 1: Retaining `@langchain/langgraph` (`StateGraph` + `PostgresSaver`)**
   - *Rejection Rationale:* Imposes a 3-table binary checkpoint schema (`checkpoint_blobs` per channel), requires dual message representations (`@langchain/core/messages` alongside `Vercel AI SDK`), silently drops undeclared state keys at runtime, and forces request-scoped objects through untyped `RunnableConfig.configurable` maps. Core domain modules (`atms/*`, `ast/*`, `workspace/*`, `jev/*`, `reducers.ts`, `schemas/*`, `taxonomy/*`) have zero LangGraph coupling.
2. **Alternative 2: Adopting an External Workflow Framework (`Mastra` or `LlamaIndex Workflows`)**
   - *Rejection Rationale:* Introduces a new external framework dependency tree whose internal model-routing and telemetry abstractions duplicate and conflict with our Redis-backed multi-key rotation (`../../src/lib/ai/key-rotation.ts`) and `StreamGovernor` credit pre-authorization pipeline (`../../src/lib/metering/stream-governor.ts`).
3. **Alternative 3 (Accepted): Custom TypeScript `Elixent Native Graph Engine` (`v: 2` `gzip` Envelope + Vault Redaction + `maxSuperSteps = 35`)**
   - *Selection Rationale:* Provides compile-time exhaustive checking over `AgentGraphState` and node transitions in pure TypeScript, unifies all messages on native JSON structures compatible with `Vercel AI SDK v7`, separates `AgentRuntimeContext` from `AgentGraphState` by construction, and reduces checkpoint persistence to a single atomic `UPSERT` per node.

### 3.1. Checkpoint Compression & Step-Ceiling Sub-Alternatives

- **Checkpoint Payload Reduction — Delta-Only Checkpoints vs. `v: 2` `gzip`-Before-Encryption (Accepted):**
  - *Delta-Only Checkpoints Rejected:* Storing only `stateDelta` per step requires replaying and decrypting the full chain `step_index = 0..k` on every `loadLatestCheckpoint` call, increasing resume latency and coupling step recovery to chain integrity. Compressing the full serialized `AgentGraphState` with `gzip` (`v: 2`) prior to `AES-256-GCM` encryption preserves $O(1)$ single-row resume (`ORDER BY step_index DESC LIMIT 1`) while achieving a projected `~75%–85%` payload reduction (`~60 MB/turn -> ~9–12 MB/turn` estimated). Note that `gzip` is strictly applied *before* `AES-256-GCM` encryption (never on ciphertext, which is incompressible, and with state-persisted vault plaintexts redacted prior to serialization).
- **Step Ceiling — Unbounded Loop vs. `maxSuperSteps = 35` with `MAX_REVALIDATION_WAVES = 4` (Accepted):**
  - *Unbounded Execution Rejected:* Removing `maxSuperSteps` risks runaway cycles if a gate predicate oscillates. Expanding `maxSuperSteps` from `25` to `35` `(Planned / New)` provides deterministic headroom for up to `4` revalidation waves (`MAX_REVALIDATION_WAVES = 4`) while retaining `MaxSuperStepsExceededError` as a hard upper bound.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Runtime Engine) | Accepted Solution (`Elixent Native Graph Engine`) | Alternative 1 (`@langchain/langgraph` + `PostgresSaver`) | Alternative 2 (External Workflow Framework) |
| :--- | :--- | :--- | :--- |
| **Type Safety of State Deltas & Routing** | $100\%$ compile-time checked (`Partial<AgentGraphState>` with explicit discriminated unions) | Partial (Untyped `configurable` + silent runtime stripping of unregistered keys) | Moderate (Framework-specific generic wrappers) |
| **Checkpoint Database Write Amplification** | $1$ atomic row write per completed node (`agent_checkpoints`); `v: 2` `gzip` `(Planned / New)` projected `~75%–85%` reduction (`~60 MB/turn -> ~9–12 MB/turn` est.) | $3$ tables $\times$ $N$ channels per super-step (`checkpoints`, `checkpoint_blobs`, `checkpoint_writes`) | Varies; requires custom storage adapter |
| **Vault-Plaintext Checkpoint Boundary** | `redactVaultPlaintextsForState` `(Planned / New)` + fail-closed `assertNoVaultPlaintextLeak` (`CheckpointVaultLeakError`) | Manual serializer inspection only | Not natively enforced |
| **Multi-Wave Bounded Termination** | `maxSuperSteps = 35` `(Planned / New)` supporting `MAX_REVALIDATION_WAVES = 4` with $O(1)$ single-row resume | `recursionLimit` across 3-table checkpoint chains | Framework-specific step limits |
| **Separation of `RuntimeContext` vs. `State`** | Enforced by function signature `(state, ctx)` | Conflated inside `RunnableConfig.configurable` | Conflated inside step context objects |
| **External Orchestration Dependencies** | $0$ external packages (Pure TypeScript over `Vercel AI SDK v7`) | `@langchain/langgraph`, `@langchain/core`, `@langchain/langgraph-checkpoint-postgres` | Heavy external framework dependency tree |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Eliminates `@langchain/*` dependency bloat, stops silent runtime key stripping, reduces database checkpoint I/O to 1 atomic row per node with projected `~75%–85%` payload reduction under `v: 2` `gzip` compression `(Planned / New)`, prevents `CheckpointVaultLeakError` on state-persisted fields via `redactVaultPlaintextsForState` `(Planned / New)` while preserving fail-closed leak detection, and provides bounded headroom (`maxSuperSteps = 35` `(Planned / New)`) for `MAX_REVALIDATION_WAVES = 4`.
- **Negative / Operational Trade-off:** Internalizes loop-guard (`maxSuperSteps = 35`) and checkpoint resumption tests within `src/core/agent/engine/` rather than relying on an upstream library's test suite; adds modest per-step CPU overhead for `gzip` compression/decompression; requires maintaining dual `v: 1` / `v: 2` envelope decoding in `decryptAgentGraphState`; and increases worst-case single-turn step latency ceiling from `25` to `35` super-steps.

### 5.2. Prior-ADR Conflict Reconciliation
- **[`ADR-001`](../01_architecture_vision_and_adrs.md) (§3.1):** Directly superseded. The Migration Trigger in `ADR-001` is formally activated and satisfied by `Elixent Native Graph Engine`.
- **[`ADR-005`](../01_architecture_vision_and_adrs.md) (§3.5):** Amended to replace `PostgresSaver` (`checkpoints`, `checkpoint_blobs`, `checkpoint_writes`) with the single-table `agent_checkpoints` store while upgrading `EncryptedCheckpointEnvelope` (`encryptAgentGraphState` / `decryptAgentGraphState` in `../../src/core/agent/checkpoint-serializer.ts`) to `v: 2` (`gzip` + `AES-256-GCM`) with `v: 1` backward-compatible read support `(Planned / New)`.
- **[`ADR-006`](./adr_006_unified_vite_tanstack_hono_rpc_architecture.md) (§1.1):** Update the `Agent Brain Execution Host` label from `LangGraph` to `Elixent Native Graph Engine`.
- **[`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) & [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md):** Coordinated so that `maxSuperSteps = 35` `(Planned / New)` supports bounded `MAX_REVALIDATION_WAVES = 4` (`ADR-010`), `redactVaultPlaintextsForState` `(Planned / New)` preserves `Zero-Knowledge Vault` isolation across `agent_checkpoints` (`ADR-016`), and `AgentGraphState` persists cycle-scoped `state.nogoods` `(Planned / New)` with sanitized `conflictPrinciple` and `activeNogoodPrinciples` (`ADR-018`).

### 5.3. Migration Trigger (When to Revisit)
Revisit the custom `Elixent Native Graph Engine` or its `v: 2` full-snapshot persistence model if any of the following thresholds are crossed:
1. Future multi-agent distributed orchestration requires cross-machine workflow sharding across independent worker clusters with durable external message-queue brokers (e.g., `Temporal.io` or `Upstash Workflow`).
2. Even with `v: 2` `gzip` compression, single-row `agent_checkpoints.encrypted_state_blob` payloads routinely approach PostgreSQL row/toast efficiency limits or exceed `~15 MB/turn` sustained write throughput, warranting external object-store offloading or structural delta-plus-keyframe checkpointing.
3. Bounded multi-wave revalidation or discovery loops routinely approach `maxSuperSteps = 35`, indicating a need to split heavy multi-wave sweeps into asynchronous background jobs rather than raising the synchronous SSE turn ceiling further.
