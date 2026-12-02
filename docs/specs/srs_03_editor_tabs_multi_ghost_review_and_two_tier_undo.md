# Software Requirements Specification (SRS-03): Multi-File Editor Tabs, Real-Time Agent Transcript, Canonical Pipeline Telemetry, Guarded HITL UI, Interactive Decision Graph, and Two-Tier Undo

| Standard Field              | Approved Value                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Document ID** | `ELIXENT-SRS-03-EDITOR-UX-UNDO` |
| **Classification**          | `SOFTWARE REQUIREMENTS SPECIFICATION (SUBSYSTEM 3 OF 6)`                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Governing ADRs**          | [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md), [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) |
| **Companion ADRs & SRS**    | [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) · [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md), [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) |
| **Reference Baseline**      | `Elixent v0.29.0` (`Vite 6 SPA + TanStack Router + Hono RPC`)                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Target Repository Scope** | `../../src/client/routes/workspace-layout.tsx`, `../../src/client/routes/editor-page.tsx`, `../../src/client/routes/dashboard-page.tsx`, `../../src/client/routes/account-page.tsx`, `../../src/components/editor/**`, `../../src/components/agent/**`, `../../src/components/layout/sidebar.tsx`, `../../src/hooks/use-editor-orchestrator.ts`, `../../src/hooks/use-ai-stream.ts`, `../../src/lib/sync/idb-types.ts`, `../../src/lib/sync/rollback.ts`, `../../src/server/routes/agent.routes.ts`, `../../vite.config.ts` |
| **Status**                  | `Baseline Implemented & Verified (v0.29.0); Phase 6 Client UX & Dev Server Hardening Implemented (v0.35.0 — REQ-CHAT, REQ-STAGE, REQ-HITL-UI, REQ-GRAPH-UI, REQ-BILLING-UI); Phase 7 Unit/Component Verification & Playwright E2E Expansion Verified (v0.36.0)`                                                                                                                                                                                                                  |

---

## 1. Purpose, Scope & Architectural Traceability

This Software Requirements Specification (**SRS-03**) defines the client-side state models, UI component contracts, SSE presentation/transport boundaries, and rollback protocols for **Subsystem 3 of 6: Editor Workspace UX, Agent Conversation & Pipeline UI, Guarded HITL Interaction, Interactive Decision Graph Visualization, Decimal Billing Display, and Two-Tier Undo**.

All baseline capabilities (implemented and verified in `v0.29.0`) remain authoritative unless explicitly extended by a contract marked **`(Planned / New)`**.

### 1.1. Requirements Traceability Matrix

| Requirement Group           | Status | Governing ADR / Source | Target Source Modules | Core Engineering Objective |
| :-------------------------- | :----- | :--------------------- | :-------------------- | :------------------------- |
| **`REQ-PERM-01 .. 03`**     | Implemented Baseline | [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md) | `../../src/components/agent/chat-panel.tsx`, `../../src/hooks/use-ai-stream.ts` | Implement `safe`, `semi_auto`, and `full_auto` permission modes governing content edits, file creation, and file deletion approval gates. |
| **`REQ-TABS-01 .. 04`**     | Implemented Baseline | Direct Product Requirement | `../../src/client/routes/workspace-layout.tsx`, `../../src/components/editor/workspace-tab-bar.tsx`, `../../src/components/editor/markdown/types.ts`, `../../src/hooks/use-editor-orchestrator.ts`, `../../src/components/editor/unresolved-edits-tracker.tsx` | Provide a top `WorkspaceTabBar` supporting multi-file open tabs, simultaneous multi-file `GhostHunk` state (`ghostHunksByFileId`), persistence across tab closure, and `UnresolvedEditsTracker`. |
| **`REQ-EXIT-01 .. 03`**     | Implemented Baseline | Direct Product Requirement | `../../src/components/editor/pending-edits-exit-modal.tsx` | Intercept workspace exit when pending `GhostHunk` items or dirty buffers exist via a 3-choice guard (`Save & Leave`, `Discard & Leave`, `Stay`). |
| **`REQ-CHAT-01 .. 03`**     | Implemented (`v0.35.0`) | [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) | `../../src/hooks/use-ai-stream.ts`, `../../src/hooks/use-editor-orchestrator.ts`, `../../src/client/routes/editor-page.tsx`, `../../src/components/agent/chat-panel.tsx`, `../../src/server/routes/agent.routes.ts`, `../../vite.config.ts` | Maintain real-time `messages: AgentConversationMessage[]` state in `useAIStream`, render a dedicated User + Assistant Markdown/Text transcript in `AgentChatPanel`, guarantee terminal `direct_response_node` SSE delivery, surface `event: error` cleanly without falsely entering `"completed"`, and wire `AbortSignal` on Vite dev disconnects. |
| **`REQ-STAGE-01 .. 02`**    | Implemented (`v0.35.0`) | [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) | `../../src/hooks/use-ai-stream.ts`, `../../src/components/agent/chat-panel.tsx`, `../../src/core/agent/graph.ts` | Read `chunk.nodeId` first in `inferStageFromUpdateChunk`, accumulate `executedNodeIds`, align `AGENT_GRAPH_STAGES` 1:1 with the `9 + 1` canonical node IDs, remove forced all-green completion, and render bypassed stages as `"skipped"`. |
| **`REQ-HITL-UI-01 .. 03`**  | Implemented (`v0.35.0`) | [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) | `../../src/components/agent/hitl-question-card.tsx`, `../../src/components/agent/chat-panel.tsx`, `../../src/components/editor/workspace-tab-bar.tsx`, `../../src/hooks/use-ai-stream.ts` | Paginate `ClarifyingQuestionBatch` (`max(12)`) at `5` questions/page, render non-destructive guarded option pruning (`primaryOptionKeys` + collapsed `"Show all options"` for `collapsedOptionKeys`; `candidateBadgeOptionKeys` when `|C_out| <= 1`), capture optional `overrideReason` (default `"REQUIREMENT_PIVOT"`), and render a non-blocking advisory disclosure for `deferredStaleDecisionIds`. |
| **`REQ-GRAPH-UI-01 .. 04`** | Implemented (`v0.35.0`) | [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) | `../../src/components/layout/sidebar.tsx`, `../../src/components/agent/decision-graph-explorer.tsx`, `../../src/components/editor/workspace-tab-bar.tsx` | Launch `DecisionGraphExplorer` from the Sidebar Files panel or `WorkspaceTabsContext`, filter active `lifecycleStatus === "IN"` nodes and structural `DEPENDS_ON`/`REFINES` edges by default (`includeInactive = false`), provide an opt-in `includeInactive` toggle for `STALE`/`OUT`/`SUPERSEDED` nodes and `OVERRIDES` edges, and display both `W_eff` (`effectiveTotal`) and `W_base` (`baseTotal`). |
| **`REQ-BILLING-UI-01`**     | Implemented (`v0.35.0`) | [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md) | `../../src/client/routes/dashboard-page.tsx`, `../../src/client/routes/account-page.tsx`, `../../src/lib/metering/constants.ts` | Replace integer `BigInt` truncation (`balanceMicro / MICRO_PER_CREDIT`) with exact decimal credit formatting reconciled with `GET /api/rpc/billing/credit-balance`. |
| **`REQ-UNDO-01 .. 04`**     | Implemented Baseline | [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) | `../../src/lib/sync/idb-types.ts`, `../../src/lib/sync/rollback.ts`, `../../src/hooks/use-editor-orchestrator.ts`, `../../src/components/editor/markdown/streaming-ghost.ts` | Coalesced single-transaction `CodeMirror` `Ctrl + Z` undo for open files and Turn-Linked differential `IDBOperation` + `files.deletedAt` rollback per message/session (strictly excluded from conformal drift tightening). |

### 1.2. Inter-Subsystem Ownership Boundaries

To enforce Single Source of Truth (`SSOT`) separation across `SRS-01` through `SRS-06`, this specification consumes — and does not duplicate — contracts owned by sibling subsystems:

- **[`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md):** Owns the server-side `9 + 1` canonical node implementations, `G-01..G-06` and post-settlement routing predicates ([`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md)), `streamResult.fullStream` error propagation inside `direct_response_node`, and 6-component Change Weight $W_{\text{base}} / W_{\text{eff}}$ computation ([`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)).
- **[`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md):** Owns multi-workspace isolation, Zero-Knowledge `AES-256-GCM` encryption, and `vault_file_commit_required` cryptographic envelopes ([`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md)).
- **[`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md):** Owns Redis Lua credit reservation/settlement scripts, `withMeteredNodeGate` accounting, `flushPendingSettlementsToPostgres` scheduling, and server-side `/api/rpc/billing/credit-balance` reconciliation.
- **[`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md):** Owns `Elixent HTMS` 4-state lifecycle transitions (`IN | STALE | OUT | SUPERSEDED`), `buildProvisionalLedgerProjection`, `isDecisionNodeActive`, `isActiveStructuralEdge`, `MAX_REVALIDATION_WAVES = 4` `deferredStaleDecisionIds` generation, `ScopedSemanticNogood`, and lazy semantic drift checks ([`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)).
- **[`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md):** Owns `SystemOneProvider` batching, dual-space conformal triage mathematics (`triageIndependentNoul`, `triageComparativeChoice`), `ClarificationQuestionItemSchema` / `QuestionQueueSchema` / `ClarificationResponseSchema` definitions, server-side `buildQuestionQueue` metadata population, and `CalibrationStore` dual-layer drift ingestion ([`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md)).

---

## 2. Three Agent Permission Modes (`REQ-PERM-01 .. 03` — Implemented Baseline)

Files: `../../src/components/agent/chat-panel.tsx` & `../../src/hooks/use-ai-stream.ts`

```typescript
export type AgentPermissionMode = "safe" | "semi_auto" | "full_auto";
```

| Permission Mode      | Content Edits (`.md` Sections)                                                                                                                         | File Creation (`createWorkspaceFile`)                    | File Deletion (`deleteWorkspaceFile`)                                                                    | `decisions.ledger.json` Commit                                     |
| :------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------- |
| **`safe` (Default)** | Staged as pending `GhostHunk` overlays across affected files; requires explicit user `Accept Hunk` / `Accept All in File` / `Accept All in Workspace`. | Requires explicit user confirmation before writing file. | Pauses at `hitl_clarification_node` for explicit user approval.                                          | Committed upon decision approval; rolled back if turn is reverted. |
| **`semi_auto`**      | Applied and persisted automatically across open and closed files (recorded in `Ctrl+Z` and Turn-Linked `IDBOperation`).                                | Executed automatically across workspace.                 | **Pauses at `hitl_clarification_node` for explicit user approval.**                                      | Committed automatically; reversible via `Revert Turn`.             |
| **`full_auto`**      | Applied and persisted automatically across open and closed files.                                                                                      | Executed automatically.                                  | Executed automatically (soft-deleted via `files.deletedAt = now()`, fully reversible via `Revert Turn`). | Committed automatically; reversible via `Revert Turn`.             |

---

## 3. Multi-File Editor Tabs, Persistent Pending Ghost Edits & 3-Way Exit Governance (`REQ-TABS-01 .. 04` & `REQ-EXIT-01 .. 03` — Implemented Baseline)

### 3.1. Top File Tab Bar & Multi-File Ghost State Contract (`REQ-TABS-01 .. 04`)

Files: `../../src/client/routes/workspace-layout.tsx`, `../../src/components/editor/workspace-tab-bar.tsx`, `../../src/hooks/use-editor-orchestrator.ts`, `../../src/components/editor/unresolved-edits-tracker.tsx`

```typescript
export interface WorkspaceOpenTab {
  readonly fileId: string;
  readonly title: string;
  readonly relativePath: string;
  readonly isDirty: boolean;
  readonly isEncrypted: boolean;
  readonly pendingGhostCount: number;
  readonly cursorSelection?: EditorSelection;
  readonly scrollTop?: number;
}

export interface WorkspacePendingGhostState {
  /** Keyed by fileId -> array of unresolved GhostHunk items */
  readonly ghostHunksByFileId: Readonly<Record<string, readonly GhostHunk[]>>;
  /** Turn ID that proposed each hunk for traceability */
  readonly turnIdByHunkId: Readonly<Record<string, string>>;
}
```

1. **Top `WorkspaceTabBar` Rendering (`REQ-TABS-01`):**
   - Rendered in `WorkspaceLayoutRouteView` (`../../src/client/routes/workspace-layout.tsx`) directly above the editor `<Outlet />`.
   - Clicking a file in `<Sidebar />` opens or activates its tab in `openTabs: WorkspaceOpenTab[]` without unmounting the workspace shell, preserving per-tab cursor selection (`EditorSelection`) and scroll position.
   - When the agent proposes edits in `safe` mode across multiple files (`file_1`, `file_2`, `file_3`), affected files are automatically added to `openTabs` (or updated if already open) displaying a badge with `pendingGhostCount`.
2. **Persistence of Pending Edits Across Tab Closure (`REQ-TABS-02` .. `03`):**
   - Closing an individual file tab via its `(X)` button removes the tab from `openTabs` view **without** discarding or rejecting its pending entries in `ghostHunksByFileId`.
   - `ghostHunksByFileId` is mirrored into `IndexedDB` (`textai_db_${userId}`) under store key `pending_ghost_hunks_${workspaceId}` so unresolved hunks survive accidental page reloads.
3. **Unresolved Edits Tracker UI (`REQ-TABS-04`):**
   - Component: `../../src/components/editor/unresolved-edits-tracker.tsx`.
   - Whenever `totalPendingGhostCount > 0` across `ghostHunksByFileId`, a persistent indicator pill (`"N Unresolved Edits in M Files"`) is displayed in both the `Sidebar` Files header and the right side of `WorkspaceTabBar`.
   - Clicking the indicator opens a popover listing every file with unresolved `GhostHunk` items (indicating whether its tab is currently open or closed), with per-file and workspace-wide controls:
     - **`Open & Review`**: Opens/focuses the file's tab and scrolls `CodeMirror` to the first pending hunk.
     - **`Accept All in Workspace`** / **`Reject All in Workspace`**.

### 3.2. Three-Choice Exit & Navigation Guard (`REQ-EXIT-01 .. 03`)

Component: `../../src/components/editor/pending-edits-exit-modal.tsx`

Whenever `totalPendingGhostCount > 0` (or `hasUnsavedDirtyBuffer === true`) and the user initiates an action that leaves the active workspace (switching workspaces, navigating to `/dashboard`, `/account`, logging out via `TanStack Router` navigation blocker, or triggering browser `beforeunload` return-to-app flow):

1. Intercept navigation and open `PendingEditsExitModal` presenting **three explicit actions**:
   - **Option 1: `Save & Leave`:** Atomically accepts and commits all pending `GhostHunk` items across all files in `ghostHunksByFileId` (and flushes any dirty editor buffer to `IndexedDB`/server), clears `ghostHunksByFileId`, and completes navigation.
   - **Option 2: `Discard & Leave`:** Rejects and purges all pending `GhostHunk` items in `ghostHunksByFileId` (leaving original file contents untouched), discards uncommitted buffer edits, and completes navigation.
   - **Option 3: `Stay`:** Dismisses the modal, cancels the navigation transition, and leaves all pending `GhostHunk` items and editor buffers intact for continued review.

---

## 4. Real-Time Assistant Transcript & SSE Frame Delivery (`REQ-CHAT-01 .. 03` — `(Planned / New)`)

```mermaid
sequenceDiagram
    autonumber
    participant UI as AgentChatPanel (chat-panel.tsx)
    participant ORCH as useEditorOrchestrator (editor-page.tsx)
    participant HOOK as useAIStream (use-ai-stream.ts)
    participant VITE as Vite Dev Middleware (vite.config.ts)
    participant API as POST /api/agent/stream (agent.routes.ts)
    participant GRAPH as ElixentNativeGraphRunner

    UI->>ORCH: onStartSession(prompt, targetFileIds)
    ORCH->>HOOK: startAgentSession(prompt, targetFileIds)
    Note over HOOK: Append user AgentConversationMessage (id: user_<turnId>)<br/>Reset executedNodeIds = [], deferredStaleDecisionIds = []
    HOOK->>VITE: POST /api/agent/stream (fetch signal)
    VITE->>API: Web Request with AbortController.signal bound to req/res close
    API->>GRAPH: elixentAgentGraph.stream(graphInput, runtimeContext)
    alt Streaming Direct Response (Node 9)
        GRAPH-->>API: emitSseEvent(update, nodeId="direct_response_node", stateDelta.messages)
        Note over API: didEmitDirectResponseChunk = true
        API-->>HOOK: event: update (incremental assistant message by id)
        HOOK->>HOOK: reduceMessages(prev, incoming) -> merge in place by id
        HOOK-->>UI: Re-render live Markdown/Text transcript
    else Non-Streamed / Single-Frame Terminal Response
        GRAPH-->>API: GraphStreamYield (nodeId="direct_response_node", stateDelta.messages)
        Note over API: didEmitDirectResponseChunk === false -> MUST emit update frame
        API-->>HOOK: event: update (final assistant message)
        HOOK->>HOOK: reduceMessages(prev, incoming)
    else Upstream Error (503 / 429 / CircuitBreaker / Abort)
        GRAPH-->>API: Rethrown error (ADR-010 fail-closed)
        API-->>HOOK: event: error { code, message }
        Note over HOOK: status = "failed", streamErrored = true<br/>(NEVER transitions to "completed")
        HOOK-->>UI: Render Agent Execution Error alert + preserve prior transcript
    end
    opt Client Tab Close / Stop in Vite Dev
        VITE->>API: res/req close -> AbortController.abort()
        API->>GRAPH: runtimeContext.abortSignal aborted
    end
```

### 4.1. `useAIStream` Conversation State, `stateDelta.messages` Merging & Error Isolation (`REQ-CHAT-01`) *(Planned / New)*

File: `../../src/hooks/use-ai-stream.ts` (reusing `AgentConversationMessage` and `reduceMessages` from `../../src/core/agent/reducers.ts`)

1. **Transcript State & Optimistic User Turn Recording:**
   - Add `messages` state (`const [messages, setMessages] = useState<AgentConversationMessage[]>([]);`) paired with a synchronous `messagesRef` inside `useAIStream`, exposed on the hook return object as `messages`.
   - Upon validating a non-empty prompt and passing Vault/offline guards in `startAgentSession`, immediately upsert the user message into `messages` via `reduceMessages`:
     ```typescript
     const userMessage: AgentConversationMessage = {
       id: `user_${turnId}`,
       role: "user",
       content: prompt,
       createdAt: new Date().toISOString(),
     };
     ```
   - `reset` (`resetAI`) MUST clear `messages` back to `[]` (alongside `executedNodeIds`, `deferredStaleDecisionIds`, `activeQuestionQueue`, and `error`).
2. **Extracting & Merging `stateDelta.messages` on `event: update`:**
   - Extend `onUpdate` inside `executeStreamCycle` (`../../src/hooks/use-ai-stream.ts`) to extract conversation messages from `candidatePayloads` returned by `collectCandidatePayloads(chunk)` (which returns `[chunk.stateDelta]` exclusively whenever `chunk.stateDelta` is a non-null plain object, never descending into full `chunk.state` snapshots — see `§5.1`):
     ```typescript
     function extractMessagesFromPayloads(
       payloads: readonly Record<string, unknown>[],
     ): AgentConversationMessage[] {
       const extracted: AgentConversationMessage[] = [];
       for (const payload of payloads) {
         const rawMessages = payload.messages;
         if (!Array.isArray(rawMessages)) continue;
         for (const item of rawMessages) {
           if (!item || typeof item !== "object" || Array.isArray(item)) continue;
           const rec = item as Record<string, unknown>;
           const id = typeof rec.id === "string" ? rec.id.trim() : "";
           const role = rec.role;
           const content = typeof rec.content === "string" ? rec.content : "";
           if (
             !id ||
             (role !== "user" &&
               role !== "assistant" &&
               role !== "system" &&
               role !== "tool")
           ) {
             continue;
           }
           extracted.push({
             id,
             role,
             content,
             createdAt:
               typeof rec.createdAt === "string" && rec.createdAt.trim()
                 ? rec.createdAt
                 : new Date().toISOString(),
             ...(typeof rec.toolCallId === "string"
               ? { toolCallId: rec.toolCallId }
               : {}),
             ...(typeof rec.toolName === "string"
               ? { toolName: rec.toolName }
               : {}),
           });
         }
       }
       return extracted;
     }
     ```
   - When `incomingMessages.length > 0`, merge via `reduceMessages(messagesRef.current, incomingMessages)` and update both `messagesRef.current` and `setMessages(merged)`. Because `reduceMessages` replaces existing entries in place by `id`, incremental `direct_response_node` updates (`id: "assistant_<turnId>"`) stream smoothly in place and settle cleanly upon the final message frame.
3. **Fail-Closed `event: error` Handling (Zero False `"completed"` Transition):**
   - Maintain a per-cycle `let streamErrored = false;` guard alongside `hitlInterrupted` inside `executeStreamCycle`.
   - When `consumeAgentStream` dispatches `onError` (from an SSE `event: error` frame, HTTP non-2xx error, malformed JSON, or watchdog timeout):
     - Set `streamErrored = true`.
     - Surface `err.message` via `setError(message)`, transition the session strictly to `"failed"` (or `"aborted"` when `err.name === "AbortError"`), clear transient ghost decorations, and retain existing transcript `messages` so the user does not lose conversation context.
   - Inside `onDone`, add `streamErrored || session.status === "failed" || session.status === "aborted"` to the early-return guard so a stream that emitted `event: error` can **never** falsely transition to `"completed"` or `"preview_ready"`.

### 4.2. `EditorPage` & `AgentChatPanel` Conversation Transcript Surface (`REQ-CHAT-02`) *(Planned / New)*

Files: `../../src/hooks/use-editor-orchestrator.ts`, `../../src/client/routes/editor-page.tsx`, `../../src/components/editor/workspace-tab-bar.tsx`, `../../src/components/layout/sidebar.tsx`, `../../src/components/agent/chat-panel.tsx`

1. **Prop & Hook Plumbing (Including Cross-Sibling Decision Graph Context):**
   - Extend `UseEditorOrchestratorReturn` (`../../src/hooks/use-editor-orchestrator.ts`) with:
     ```typescript
     readonly agentMessages: readonly AgentConversationMessage[];
     readonly executedNodeIds: readonly string[];
     readonly deferredStaleDecisionIds: readonly string[];
     ```
     forwarding `aiStream.messages`, `aiStream.executedNodeIds`, and `aiStream.deferredStaleDecisionIds`.
   - Because `<DecisionGraphExplorer />` is mounted inside sibling `<Sidebar />` (`../../src/components/layout/sidebar.tsx`) rather than inside `<EditorPage />` (`<Outlet />`), extend `WorkspaceTabsContextValue` (`../../src/components/editor/workspace-tab-bar.tsx`) with shared Decision Graph modal controls:
     ```typescript
     readonly isDecisionGraphOpen: boolean;
     readonly decisionGraphInitialIncludeInactive: boolean;
     readonly openDecisionGraph: (options?: { readonly includeInactive?: boolean }) => void;
     readonly closeDecisionGraph: () => void;
     ```
     consumed by both `<Sidebar />` (via `useOptionalWorkspaceTabs()`, passing `isOpen={workspaceTabs?.isDecisionGraphOpen ?? showDecisionGraph}`, `onClose={workspaceTabs?.closeDecisionGraph ?? (() => setShowDecisionGraph(false))}`, and `initialIncludeInactive={workspaceTabs?.decisionGraphInitialIncludeInactive ?? false}` to `<DecisionGraphExplorer />` so standalone `<Sidebar />` renders and unit tests remain backward-compatible) and `<EditorPage />` (via `useOptionalWorkspaceTabs()`).
   - Extend `AgentChatPanelProps` (`../../src/components/agent/chat-panel.tsx`) with:
     ```typescript
     messages?: ReadonlyArray<AgentConversationMessage>;
     executedNodeIds?: ReadonlyArray<string>;
     deferredStaleDecisionIds?: ReadonlyArray<string>;
     onOpenDecisionGraph?: (options?: { readonly includeInactive?: boolean }) => void;
     ```
   - `EditorPage` (`../../src/client/routes/editor-page.tsx`) passes `messages={agentMessages}`, `executedNodeIds={executedNodeIds}`, `deferredStaleDecisionIds={deferredStaleDecisionIds}`, and `onOpenDecisionGraph={workspaceTabs?.openDecisionGraph}` directly to `<AgentChatPanel />`.
2. **Dedicated Transcript Component Area in `AgentChatPanel`:**
   - Render a dedicated **Conversation Transcript** section (`<section aria-label="Agent Conversation Transcript" data-testid="agent-transcript">`) above the pipeline/review widgets (or in the primary scrollable body) displaying all `role === "user"` and `role === "assistant"` messages in chronological order (`data-testid="agent-message-${msg.id}"`, `data-message-role={msg.role}`).
   - **Markdown/Text Rendering & Bi-Directional Support:** Render assistant responses with structured Markdown/text presentation (paragraphs, bullet/numbered lists, inline code, fenced code blocks, headings, and escaped HTML — strictly zero raw `dangerouslySetInnerHTML` XSS injection) and apply automatic `dir={detectTextDirection(msg.content)}` per message block for Arabic/RTL and English parity.
   - Display a subtle streaming cursor/indicator on the active assistant bubble while `isRunning` is true, and auto-scroll the transcript container when the user has not scrolled upward manually.

### 4.3. Terminal `direct_response_node` SSE Guarantee & Vite Dev `AbortSignal` Propagation (`REQ-CHAT-03`) *(Planned / New)*

Files: `../../src/server/routes/agent.routes.ts` & `../../vite.config.ts`

1. **Conditional Duplicate-Suppression in `handleAgentStreamPost` (`../../src/server/routes/agent.routes.ts`):**
   - Replace the unconditional skip of `chunk.nodeId === "direct_response_node"` (currently lines `524–532`) with an explicit per-stream boolean tracker:
     ```typescript
     let didEmitDirectResponseChunk = false;
     ```
   - Inside `runtimeContext.emitSseEvent(event)`: whenever `event.type === "update" && event.nodeId === "direct_response_node"`, enqueue the SSE `update` frame and set `didEmitDirectResponseChunk = true` **only when** `event.stateDelta?.messages` contains at least one message with `msg.role === "assistant"` and non-empty trimmed `content` (`typeof msg.content === "string" && msg.content.trim().length > 0`). An empty or metadata-only `emitSseEvent` update for `direct_response_node` MUST NOT set `didEmitDirectResponseChunk = true` or suppress the terminal yield.
   - Inside `for await (const chunk of eventStream)`:
     - When `chunk` has `nodeId === "direct_response_node"`, skip re-emitting the yielded terminal update frame **if and only if** `didEmitDirectResponseChunk === true` AND the terminal yield carries no additional unemitted metadata (such as `deferredStaleDecisionIds`).
     - Whenever `didEmitDirectResponseChunk === false` (e.g., single-frame final reply, `CONSTRAINED_BY_PRIOR` explanation, or isolated test fallback), `handleAgentStreamPost` **MUST** emit the terminal `event: update` SSE frame carrying `chunk` so the client receives both `chunk.nodeId` and `stateDelta.messages`.
2. **Vite Dev Server `AbortSignal` Propagation (`../../vite.config.ts`):**
   - Extend `nodeRequestToWebRequest(req: IncomingMessage, fullUrl: string, res?: ServerResponse)` in `../../vite.config.ts` to instantiate a request-scoped `AbortController`:
     - Bind disconnect listeners on `req` (`"aborted"` and `"close"` when `!req.complete`) and on `res` (`"close"` when `!res.writableEnded`) to invoke `abortController.abort()`.
     - Pass `signal: abortController.signal` into `new Request(fullUrl, { ..., signal: abortController.signal })`.
     - In `elixentHonoDevServerPlugin` (`configureServer`), pass `res` into `nodeRequestToWebRequest(req, fullUrl, res)` and detach listeners cleanly in a `finally` block once `pipeWebResponseToNodeResponse(response, res)` completes.
     - In `pipeWebResponseToNodeResponse(webRes, res)`: if `res.writableEnded || res.destroyed`, call `await reader.cancel("CLIENT_DISCONNECTED")` and exit cleanly without writing to a closed socket.
   - **Invariant:** Closing a browser tab or clicking `Stop` during `POST /api/agent/stream` in Vite dev mode propagates `req.signal.aborted === true` into `handleAgentStreamPost` and `runtimeContext.abortSignal`, cancelling upstream LLM streams promptly.

---

## 5. True `9 + 1` Canonical Node Stage Indicator (`REQ-STAGE-01 .. 02` — `(Planned / New)`)

### 5.1. `chunk.nodeId` Extraction & `executedNodeIds` Tracking (`REQ-STAGE-01`) *(Planned / New)*

File: `../../src/hooks/use-ai-stream.ts`

1. **`chunk.nodeId`-First Stage Resolution (`inferStageFromUpdateChunk`) & Safe Envelope Unwrapping:**
   - Remove the unguarded arbitrary-object-key fallback from `inferStageFromUpdateChunk(chunk)` (which previously matched `"stateDelta"`) and inspect `chunk.nodeId` **first**:
     ```typescript
     function inferStageFromUpdateChunk(chunk: Record<string, unknown>): string | null {
       if (typeof chunk.nodeId === "string" && chunk.nodeId.trim()) {
         return chunk.nodeId.trim();
       }
       if (typeof chunk.stage === "string" && chunk.stage.trim()) {
         return chunk.stage.trim();
       }
       if (typeof chunk.node === "string" && chunk.node.trim()) {
         return chunk.node.trim();
       }
       for (const key of Object.keys(chunk)) {
         if (key.endsWith("_node")) {
           return key;
         }
       }
       return null;
     }
     ```
   - In `collectCandidatePayloads(chunk)`: because `GraphStreamYield` (`../../src/core/agent/engine/runner.ts`) carries **both** `stateDelta` (the incremental node delta) and `state` (the full accumulated `AgentGraphState`), whenever `chunk.stateDelta` is a non-null plain object, `collectCandidatePayloads(chunk)` **MUST return `[chunk.stateDelta]` exclusively** — strictly never descending into `chunk.state` (which would otherwise re-read stale or cleared `question_queue`, `messages`, and `deferredStaleDecisionIds` on subsequent node steps). In the legacy fallback scan (when `chunk.stateDelta` is absent), `"state"` MUST be explicitly excluded alongside `KNOWN_STATE_CHANNELS`.
2. **Accumulating `executedNodeIds: readonly string[]`:**
   - Maintain `const [executedNodeIds, setExecutedNodeIds] = useState<string[]>([]);` and `executedNodeIdsRef` in `useAIStream`.
   - Reset `executedNodeIds` to `[]` at the start of `startAgentSession` and inside `reset` (while preserving prior executed nodes across `resumeAgentInterrupt` / `resumeInsufficientCreditsTask` within the same turn).
   - On every `onUpdate`, when `inferStageFromUpdateChunk(chunk)` returns a non-null `nodeId`, update `setAgentGraphStage(nodeId)` and append `nodeId` to `executedNodeIds` if not already present.
   - On `onInterrupt`: set `agentGraphStage` to `interruptEvt.nodeId?.trim() || "hitl_clarification_node"` (replacing the retired `"pure_interrupt_node"` literal) and append `"hitl_clarification_node"` to `executedNodeIds` when `interruptEvt.interruptReason !== "INSUFFICIENT_CREDITS"`.

### 5.2. `9 + 1` Canonical Stage Definitions & Accurate `skipped` Semantics (`REQ-STAGE-02`) *(Planned / New)*

Files: `../../src/components/agent/chat-panel.tsx` & `../../src/core/agent/graph.ts` ([`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md))

1. **Canonical `9 + 1` Stage Registry (`AGENT_GRAPH_STAGES`):**
   `AgentGraphStageDefinition.id` MUST match the exact canonical node IDs registered in `../../src/core/agent/graph.ts` plus `post_settlement_viability_gate_node` ([`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md)):

   ```typescript
   export type CanonicalAgentStageId =
     | "intent_and_scope_router_node"
     | "search_discovery_node"
     | "assumption_extractor_node"
     | "conflict_and_weight_gate_node"
     | "jev_conformal_scorer_node"
     | "hitl_clarification_node"
     | "post_settlement_viability_gate_node"
     | "ledger_commit_node"
     | "workspace_mutator_node"
     | "direct_response_node";

   export type StageVisualState =
     | "completed"
     | "active"
     | "upcoming"
     | "skipped"
     | "failed"
     | "aborted";
   ```

   | Order | Canonical `stage.id` (`graph.ts` / `ADR-010`) | Display Label | Execution Path Role |
   | :---: | :--- | :--- | :--- |
   | **1** | `intent_and_scope_router_node` | `1. Intent & Scope Router` | Entry node (`G-01`) |
   | **2** | `search_discovery_node` | `2. Search & Discovery` | Dual-toolset exploration + lazy drift check (`G-02`) |
   | **3** | `assumption_extractor_node` | `3. Assumption Extraction` | `System 2` neutral options extraction / regeneration (`G-03`) |
   | **4** | `conflict_and_weight_gate_node` | `4. Conflict & Weight Gate` | `System 1` relational linker + `W(d)` + Anti-Domino (`G-04`) |
   | **5** | `jev_conformal_scorer_node` | `5. Conformal Risk Triage` | Dual-space `Noul` / `Choice` conformal scoring (`G-05`) |
   | **6** | `hitl_clarification_node` | `6. HITL Clarification Gate` | Stateless interrupt for clarification / override / deletion |
   | **7** | `post_settlement_viability_gate_node` | `6b. Post-Settlement Viability Gate` | Bounded multi-wave `STALE` cutoff / revalidation (`MAX_REVALIDATION_WAVES = 4`) |
   | **8** | `ledger_commit_node` | `7. Decision Ledger Commit` | Single atomic commit to `decisions.ledger.json` (`G-06`) |
   | **9** | `workspace_mutator_node` | `8. Workspace Mutator & Diff3` | Streaming Markdown synthesis, `GhostHunk`s, file lifecycle |
   | **10** | `direct_response_node` | `9. Direct Response` | Analytical / conversational / `CONSTRAINED_BY_PRIOR` reply |

2. **Elimination of Forced All-Green Completion (`computeStageStates`):**
   - `computeStageStates(status, currentStage, executedNodeIds)` MUST permanently remove `if (status === "completed" || status === "preview_ready") return AGENT_GRAPH_STAGES.map(() => "completed")`.
   - Deterministic state mapping rules:
     - **`status === "completed"` or `"preview_ready"`:**
       - `executedSet.has(stage.id)` $\rightarrow$ **`"completed"`**
       - `!executedSet.has(stage.id)` $\rightarrow$ **`"skipped"`** (visually distinct muted/dashed styling with `data-stage-state="skipped"`).
       - *Example (`CHAT_ONLY` path):* `intent_and_scope_router_node` = `"completed"`, `direct_response_node` = `"completed"`, and the remaining `8` nodes = `"skipped"`.
     - **`status === "running_graph"` | `"streaming_hunks"` | `"awaiting_hitl"` | `"paused_insufficient_credits"`:**
       - Active node (`resolvedCurrentStageId`, defaulting to `"hitl_clarification_node"` on `awaiting_hitl` or `"workspace_mutator_node"` on `streaming_hunks`) $\rightarrow$ **`"active"`**.
       - Any other node in `executedSet` $\rightarrow$ **`"completed"`**.
       - Any node strictly preceding the active stage index that is NOT in `executedSet` $\rightarrow$ **`"skipped"`**.
       - Any node strictly following the active stage index that is NOT in `executedSet` $\rightarrow$ **`"upcoming"`**.
     - **`status === "failed"` | `"aborted"`:**
       - Active node (or last executed node, or `intent_and_scope_router_node` if `executedSet` is empty) $\rightarrow$ **`"failed"`** / **`"aborted"`**.
       - Previously executed nodes $\rightarrow$ **`"completed"`**; unexecuted earlier nodes $\rightarrow$ **`"skipped"`**; unreached later nodes $\rightarrow$ **`"upcoming"`**.
     - **`status === "idle"`:** All stages $\rightarrow$ **`"upcoming"`** (unless explicit `executedNodeIds` or `currentStage` is supplied for static preview).

---

## 6. Guarded HITL Clarification Card & Deferred Stale Disclosure (`REQ-HITL-UI-01 .. 03` — `(Planned / New)`)

```mermaid
flowchart TD
    BATCH["ClarifyingQuestionBatch (QuestionQueueSchema.max(12))<br/>from useAIStream activeQuestionQueue"] --> PAGE["Pagination Controller (REQ-HITL-UI-01)<br/>HITL_PAGE_SIZE = 5 questions/page (up to 3 pages)<br/>Preserve answers/notes/overrideReason across pages"]
    PAGE --> PRUNE{"Check item.primaryOptionKeys<br/>(ADR-021 §2.6 / SRS-06 §3.6)"}
    PRUNE -- "|C_out| >= 2 (primaryOptionKeys present)" --> PRIMARY["Render primaryOptionKeys Directly<br/>+ Collapsed 'Show all options' Control<br/>for collapsedOptionKeys (outside-conformal badge)"]
    PRUNE -- "|C_out| <= 1 (primaryOptionKeys absent)" --> ALL["Render All 3-4 Options Directly<br/>+ 'Candidate' Badge on candidateBadgeOptionKeys"]
    PRIMARY & ALL --> OVR{"item.isOverridePrompt === true<br/>(or antidomino_* prompt)?"}
    OVR -- "Yes" --> REASON["Render Optional overrideReason Selector (REQ-HITL-UI-02)<br/>Default: REQUIREMENT_PIVOT | Alt: MODEL_ASSESSMENT_ERROR"]
    OVR -- "No" --> SUBMIT["Validate Full Batch via ClarificationResponseSchema<br/>Submit { questionId, selectedOptionKey, customNotes?, overrideReason }"]
    REASON --> SUBMIT
```

### 6.1. Paginated `ClarifyingQuestionBatch` (`max(12)`, `5`/Page) & Hook Metadata Preservation (`REQ-HITL-UI-01`) *(Planned / New)*

Files: `../../src/components/agent/hitl-question-card.tsx` & `../../src/hooks/use-ai-stream.ts`

1. **Schema & Hook Synchronization (`SRS-06 §3.6` 1:1 Alignment):**
   - `HITLQuestionCard` consumes `ClarifyingQuestionBatch` (`QuestionQueueSchema.max(12)` from `../../src/core/agent/schemas/decision-schemas.ts`, synchronized with `../../src/core/agent/reducers.ts`).
   - `normalizeQuestionsList` (`../../src/hooks/use-ai-stream.ts`) MUST preserve all five guarded HITL optional fields on each normalized `HITLQuestionItem` without stripping them:
     - `primaryOptionKeys?: readonly string[]`
     - `collapsedOptionKeys?: readonly string[]`
     - `candidateBadgeOptionKeys?: readonly string[]`
     - `conflictingAssumptionIds?: readonly string[]`
     - `isOverridePrompt?: boolean`
     as well as optional `technicalConstraints?: readonly string[]` on each option.
2. **Client Pagination (`HITL_PAGE_SIZE = 5`) & Multi-Wave Page-Reset Guard:**
   - Define `export const HITL_PAGE_SIZE = 5;` in `../../src/components/agent/hitl-question-card.tsx`.
   - When `normalizedQuestions.length > HITL_PAGE_SIZE`, slice the visible page `[pageIndex * 5, (pageIndex + 1) * 5)` and render pagination controls (`data-testid="hitl-pagination-prev"`, `data-testid="hitl-pagination-next"`, `data-testid="hitl-pagination-indicator"` displaying `Page {pageIndex + 1} of {totalPages}`).
   - **Multi-Wave Interrupt Reset:** Derive a stable batch key from the incoming question IDs (`const batchKey = normalizedQuestions.map((q) => q.questionId).join("|");`). Whenever `batchKey` changes (e.g., a second HITL interrupt arriving in a subsequent revalidation wave on the same mounted `AgentChatPanel`), reset `pageIndex` back to `0` and clear stale per-question validation state (`questionErrors`, `validationError`) so the card never strands on an out-of-range page.
   - All user input maps (`selectedOptions`, `customNotesByQuestion`, `overrideReasonByQuestion`, `expandedCollapsedOptionsByQuestion`) MUST be keyed by `questionId` so state persists losslessly when navigating across pages within the active batch.
   - The header progress badge (`data-testid="hitl-progress-badge"`) counts answered questions across the **entire** batch (`{answeredCount}/{normalizedQuestions.length} answered`).
   - On form submission, validate all questions across all pages via `ClarificationResponseSchema.safeParse`; if any question on another page has a missing selection or invalid `customNotes`, jump automatically to the first page containing an error and display the inline and summary error alerts.

### 6.2. Non-Destructive Guarded Option Pruning & `overrideReason` Selector (`REQ-HITL-UI-02`) *(Planned / New)*

File: `../../src/components/agent/hitl-question-card.tsx` (aligned 1:1 with [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md) §2.6, [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) §2.2, and [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §3.6)

1. **Guarded Option Pruning When `|C_out| >= 2` (`primaryOptionKeys` Present):**
   - When `Array.isArray(item.primaryOptionKeys) && item.primaryOptionKeys.length >= 2`:
     - Partition `item.options` into:
       - **Primary Options:** options whose `optionKey` is in `item.primaryOptionKeys` (rendered immediately inside `role="radiogroup"`).
       - **Collapsed Options:** options whose `optionKey` is in `item.collapsedOptionKeys` (or any remaining option in `item.options` not in `primaryOptionKeys`).
     - Whenever `collapsedOptions.length > 0`, render a collapsed disclosure button directly beneath the primary options:
       - `data-testid={`hitl-show-all-options-${item.questionId}`}`
       - `aria-expanded={isExpanded}`
       - Label: `"Show all options (${collapsedOptions.length} more)"` when collapsed; `"Hide outside-conformal options"` when expanded.
     - When expanded, render each collapsed option as a fully selectable radio choice inside the same `radiogroup`, visually distinguished with a dashed muted border, `data-outside-conformal="true"`, and a badge (`"Outside conformal set"`).
     - **Drift Observability Invariant (`ADR-022`):** Selecting an expanded outside-conformal option submits its exact `optionKey` as `selectedOptionKey` in `ClarificationResponseSchema`, ensuring server-side `hitlClarificationNode` (`SRS-06 §4.2`) observes every $\mathcal{C}_{\text{out}}$ coverage miss for both purified drift monitoring and Silent Auxiliary Drift Telemetry.
2. **Direct Unpruned Display When `|C_out| <= 1` (`primaryOptionKeys` Absent):**
   - When `item.primaryOptionKeys` is absent or has length `< 2`, render **all `3–4` options** in `item.options` directly (zero collapsed disclosure control, zero violations of `ClarificationQuestionItemSchema.min(2)`).
   - For any option whose `optionKey` appears in `item.candidateBadgeOptionKeys`, render a **`Candidate`** badge (`data-testid={`hitl-candidate-badge-${item.questionId}-${option.optionKey}`}`).
3. **Optional `overrideReason` Selector on Override Prompts (`ADR-022 §2.2`):**
   - Determine `const showOverrideReason = item.isOverridePrompt === true || (item.isOverridePrompt !== false && item.questionId.startsWith("antidomino_"));`.
   - When `showOverrideReason` is true, render a compact secondary control (`data-testid={`hitl-override-reason-${item.questionId}`}`, `role="radiogroup"`, `aria-label="Reason for overriding prior decision"`) with two values matching `OverrideReasonEnum` (`../../src/core/agent/schemas/decision-schemas.ts`):
     - **`"REQUIREMENT_PIVOT"` (Default — pre-selected):** `"Requirement pivot (goals or constraints changed)"`
     - **`"MODEL_ASSESSMENT_ERROR"`:** `"Model assessment error (prior AI decision was wrong)"`
   - When submitting `ClarificationResponseSchema`:
     - Include `overrideReason: overrideReasonByQuestion[item.questionId] ?? "REQUIREMENT_PIVOT"` on override prompt answers (and let non-override answers omit or default to `"REQUIREMENT_PIVOT"` per `ClarificationResponseSchema` in [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §3.6).
     - `useAIStream.resumeAgentInterrupt` MUST forward `validation.data.answers` verbatim inside `resumePayload: { answers: validation.data.answers }` without stripping `overrideReason`.

### 6.3. Non-Blocking Deferred Stale Advisory Disclosure (`REQ-HITL-UI-03`) *(Planned / New)*

Files: `../../src/hooks/use-ai-stream.ts`, `../../src/components/editor/workspace-tab-bar.tsx`, `../../src/components/agent/chat-panel.tsx` ([`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §2.6)

1. **Extraction in `useAIStream`:**
   - Maintain `deferredStaleDecisionIds: readonly string[]` state (reset on `startAgentSession` and `reset`).
   - On `onUpdate`, extract `payload.deferredStaleDecisionIds` (deduplicated string array) whenever present in `candidatePayloads` (`[chunk.stateDelta]` exclusively when `stateDelta` is present, never reading stale `chunk.state` snapshots).
2. **Non-Blocking Advisory Banner in `AgentChatPanel`:**
   - Whenever `deferredStaleDecisionIds && deferredStaleDecisionIds.length > 0`, render a non-blocking advisory disclosure banner (`role="status"`, `data-testid="agent-deferred-stale-disclosure"`):
     - States that bounded revalidation reached `MAX_REVALIDATION_WAVES = 4` with `{count}` remaining `STALE` downstream decision(s) preserved for review.
     - Lists each deferred `decisionId` (paired with `topicSlug` when resolved from `masterDecisionLedger`).
     - Exposes an action button (`data-testid="agent-inspect-deferred-stale-button"`, label `"Inspect in Decision Graph"`) invoking `onOpenDecisionGraph?.({ includeInactive: true })` (wired from `WorkspaceTabsContextValue.openDecisionGraph` in `../../src/components/editor/workspace-tab-bar.tsx` through `EditorPage` to sibling `Sidebar` -> `<DecisionGraphExplorer />`, see `§4.2` & `§7`) so residual `STALE` descendants are immediately inspectable and never disappear silently behind the default `lifecycleStatus === "IN"` filter.

---

## 7. Interactive Visual Decision Graph UI (`ADR-012` & `ADR-017` — `REQ-GRAPH-UI-01 .. 04`)

Components: `../../src/components/agent/decision-graph-explorer.tsx` & `../../src/components/layout/sidebar.tsx`

```mermaid
flowchart LR
    SIDEBAR["Sidebar Files Panel<br/>(src/components/layout/sidebar.tsx)"] --> BTN["Dedicated Header Button:<br/>'Decision Graph' (Badge: Active IN Node Count)"]
    BTN --> EXPLORER["DecisionGraphExplorer Modal / Split View<br/>Default: includeInactive = false (IN nodes + DEPENDS_ON/REFINES)"]
    EXPLORER --> TOGGLE["Opt-In Toggle: 'Show History / Inactive' (Planned / New)<br/>Reveals STALE / OUT / SUPERSEDED nodes & dashed OVERRIDES edges"]
    EXPLORER --> NODE_CLICK["Select Decision Node:<br/>Inspect lifecycleStatus, W_eff & W_base Breakdown,<br/>Options, Provenance & Linked Sections"]
    EXPLORER --> EDGE_CLICK["Select Directed Edge (DEPENDS_ON / REFINES / OVERRIDES):<br/>Inspect Source, Target, edgeStrength, Confidence & Justification"]
    NODE_CLICK & EDGE_CLICK --> JUMP["Click Affected Section (fileId#headingSlug):<br/>Open File Tab & Scroll Editor to Heading"]
```

1. **Dedicated Files-Panel Entry Button (`REQ-GRAPH-UI-01` — Implemented Baseline + Active Badge `(Planned / New)`):**
   - `Sidebar` (`../../src/components/layout/sidebar.tsx`) renders a dedicated **`Decision Graph`** action button at the top of the Files section (alongside `Download JSON`). `decisions.ledger.json` is never opened as raw editable text inside the Markdown editor.
   - *(Planned / New)* The active node count badge reflects active `lifecycleStatus === "IN"` nodes (`isDecisionNodeActive(node)`) rather than counting `STALE`/`OUT`/`SUPERSEDED` history.
2. **Interactive Network Graph Rendering & Default `IN`-Only Isolation (`REQ-GRAPH-UI-02` — Updated `(Planned / New)`):**
   - Extend `DecisionGraphExplorerProps` (`../../src/components/agent/decision-graph-explorer.tsx`) with `readonly initialIncludeInactive?: boolean;` and maintain internal state `const [includeInactive, setIncludeInactive] = useState<boolean>(initialIncludeInactive ?? false);`.
   - **Mounted-Modal State Synchronization:** Because `<DecisionGraphExplorer />` stays mounted inside `<Sidebar />` while closed (`if (!isOpen) return null;`), synchronize `includeInactive` whenever `isOpen` transitions to `true`:
     ```typescript
     useEffect(() => {
       if (isOpen) {
         setIncludeInactive(initialIncludeInactive ?? false);
       }
     }, [isOpen, initialIncludeInactive]);
     ```
     ensuring re-opening via the deferred-stale advisory (`openDecisionGraph({ includeInactive: true })`) always activates history mode, while standard Sidebar opens (`openDecisionGraph()` / `{ includeInactive: false }`) reset cleanly to `IN`-only mode.
   - **Default Active View (`includeInactive === false` — Consumer #5 of [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) & [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §2.2):**
     - Filter `nodes` strictly via `isDecisionNodeActive(node)` (`(node.lifecycleStatus ?? "IN") === "IN"`).
     - Filter `edges` strictly via `isActiveStructuralEdge(edge)` (`DEPENDS_ON` and `REFINES` only; excluding `OVERRIDES` and `cycleGuardDowngraded` edges) AND require both `sourceDecisionId` and `targetDecisionId` to exist in the filtered active node set.
     - Pass `{ includeInactive }` to `traverseDecisionDependencies` and `getDecisionNodeDetails` (`../../src/core/agent/atms/dag.ts`).
   - **Explicit `includeInactive` Opt-In Toggle:**
     - Render a toolbar toggle control (`data-testid="decision-graph-include-inactive-toggle"`, `aria-pressed={includeInactive}`, label `"Show History / Inactive"`).
     - When `includeInactive === true`, display `STALE`, `OUT`, and `SUPERSEDED` nodes alongside `IN` nodes with distinct lifecycle badges (`IN`, `STALE`, `OUT`, `SUPERSEDED`) and distinct SVG card borders, and render historical dashed `OVERRIDES` edges (and any `cycleGuardDowngraded` soft edges clearly labeled).
   - **Sidebar Decision Ledger Consistency (`chat-panel.tsx`):** `normalizeDecisionLedger` in `../../src/components/agent/chat-panel.tsx` MUST also default to `isDecisionNodeActive(node)` so inactive nodes never clutter the inline panel ledger.
   - **Topological Layer Ordering:** Position nodes by left-to-right topological dependency rank (roots on the left, dependents flowing right), sorting within columns descending by `node.changeWeight?.effectiveTotal ?? node.changeWeight?.total ?? 0`.
3. **Edge Inspection & Dual `W_eff` / `W_base` Change Weight Display (`REQ-GRAPH-UI-03` — Updated `(Planned / New)`):**
   - **SVG Node Cards:** Display `topicSlug`, `selectedOptionKey`, `impactTier` / status indicator, `lifecycleStatus` badge (when `!= "IN"`), and effective change weight `W_eff` (`node.changeWeight?.effectiveTotal ?? node.changeWeight?.total ?? 0`). Whenever `baseTotal !== undefined && baseTotal !== effectiveTotal`, also display `W_base` (e.g., `W_eff: 78 · W_base: 42`) so upward `EE2` inheritance ([`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)) is visually transparent.
   - **Node Inspector Drawer:** Display:
     - `lifecycleStatus` badge (plus clickable `supersededByDecisionId` jump link when `SUPERSEDED`, and a semantic drift badge when `semanticDrift === true`),
     - Both **`Effective Weight (W_eff)`** (`changeWeight.effectiveTotal ?? changeWeight.total`) and **`Base Weight (W_base)`** (`changeWeight.baseTotal ?? changeWeight.total`) alongside the component grid (`structural`, `provenance`, `topology`, `surface`, and optional `grounding`, `empirical`),
     - Upstream (`dependsOn`), downstream (`dependedBy`), evaluated alternatives, and clickable affected sections.
   - **Edge Inspector Drawer & Depth Selector:** Clicking any directed edge highlights `(sourceDecisionId, targetDecisionId)` and opens the Edge Inspector showing `relation` (`DEPENDS_ON` | `REFINES` | `OVERRIDES`), `edgeStrength` (`HARD_PREREQUISITE` | `SOFT_ALIGNMENT`), `confidence`, and `justification`. Retains the depth selector (`1 Hop`, `2 Hops`, `Full Chain`).
4. **Click-to-Jump Section Navigation (`REQ-GRAPH-UI-04` — Implemented Baseline):**
   - Clicking any affected section (`fileId#headingSlug`) opens or activates the file tab in `WorkspaceTabBar` and navigates to `/workspace/editor/${fileId}#${headingSlug}`, triggering `adapter.scrollToHeading(slug)` in `../../src/client/routes/editor-page.tsx`.

---

## 8. Decimal Credit Balance Display (`REQ-BILLING-UI-01` — `(Planned / New)`)

Files: `../../src/client/routes/dashboard-page.tsx`, `../../src/client/routes/account-page.tsx`, `../../src/lib/metering/constants.ts` (reconciled with [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md) `GET /api/rpc/billing/credit-balance`)

1. **Elimination of Integer `BigInt` Truncation:**
   - Both `DashboardPage` (`../../src/client/routes/dashboard-page.tsx:102`) and `AccountPage` (`../../src/client/routes/account-page.tsx:110`) currently compute `Number(balanceMicro / MICRO_PER_CREDIT)`, truncating all fractional credits below `1.0` (e.g., `49_999_999n` renders as `49` instead of `49.9999`).
   - Add two pure, client-safe formatting helpers in `../../src/lib/metering/constants.ts` (already imported by both route views):
     ```typescript
     export function microCreditsToDecimal(balanceMicro: bigint): number {
       const sign = balanceMicro < BigInt(0) ? -1 : 1;
       const abs = balanceMicro < BigInt(0) ? -balanceMicro : balanceMicro;
       const whole = abs / MICRO_PER_CREDIT;
       const frac = abs % MICRO_PER_CREDIT;
       return sign * (Number(whole) + Number(frac) / 1_000_000);
     }

     export function formatMicroCredits(
       balanceMicro: bigint,
       options?: {
         readonly minFractionDigits?: number;
         readonly maxFractionDigits?: number;
       },
     ): string {
       const minFrac = Math.max(0, Math.min(6, options?.minFractionDigits ?? 2));
       const maxFrac = Math.max(minFrac, Math.min(6, options?.maxFractionDigits ?? 4));
       const isNegative = balanceMicro < BigInt(0);
       const abs = isNegative ? -balanceMicro : balanceMicro;

       // Floor-truncate at maxFrac decimal places using exact BigInt arithmetic so
       // displayed credit balance never overstates spendable wallet funds.
       const scaleDivisor = BigInt(10 ** (6 - maxFrac));
       const scaledUnits = abs / scaleDivisor;
       const fracScale = BigInt(10 ** maxFrac);
       const displayWhole = scaledUnits / fracScale;
       const rawFrac = (scaledUnits % fracScale).toString().padStart(maxFrac, "0");
       const trimmedFrac = rawFrac.replace(/0+$/, "").padEnd(minFrac, "0");
       const formattedWhole = displayWhole.toLocaleString("en-US");
       const prefix = isNegative && scaledUnits > BigInt(0) ? "-" : "";

       return trimmedFrac.length > 0
         ? `${prefix}${formattedWhole}.${trimmedFrac}`
         : `${prefix}${formattedWhole}`;
     }
     ```
2. **UI Rendering & Progress Calculation Contract:**
   - Replace `Number(balanceMicro / MICRO_PER_CREDIT)` in both `dashboard-page.tsx` and `account-page.tsx` with `formatMicroCredits(balanceMicro, { minFractionDigits: 2, maxFractionDigits: 4 })` for displayed text (with exact 6-decimal `title` tooltip via `formatMicroCredits(balanceMicro, { minFractionDigits: 6, maxFractionDigits: 6 })`) and `microCreditsToDecimal(balanceMicro)` for computing `percentageRemaining` (`Math.min(Math.max(0, Math.round((decimalCredits / tierCredits) * 100)), 100)`).
   - Both pages consume `getCreditBalanceResult()` (`../../src/client/rpc-client.ts`) backed by `GET /api/rpc/billing/credit-balance` (`../../src/server/routes/rpc.routes.ts`), whose Redis-reconciled pending settlement balance is governed by [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md).
   - Preserve existing fail-safe UI error handling: on non-401 RPC error, render the retryable warning state without redirecting or falsifying `0` credits; on `401 unauthorized`, redirect to `/login`.

---

## 9. Two-Tier Native Undo & Turn-Linked Rollback (`ADR-015` — `REQ-UNDO-01 .. 04` — Implemented Baseline)

### 9.1. Tier 1: Coalesced Single-Transaction `CodeMirror` Undo (`Ctrl + Z`) (`REQ-UNDO-01`)

Files: `../../src/components/editor/markdown/streaming-ghost.ts` & `../../src/hooks/use-editor-orchestrator.ts`

- When `acceptAllGhostHunks()` is invoked in `safe` mode, or when `semi_auto` / `full_auto` applies multiple section edits to an open editor buffer via `adapter.replaceRanges(changes)`, all range replacements for that file in that turn MUST be dispatched inside a single `EditorView.dispatch({ changes, annotations: [Transaction.userEvent.of("agent.mutation"), isolateHistory.of("full")] })`.
- Pressing `Ctrl + Z` (`Cmd + Z`) in the editor undoes the entire turn's modifications on the active file in a single step.

### 9.2. Tier 2: Turn-Linked `IDBOperation` & Soft-Delete Rollback (`REQ-UNDO-02 .. 04`)

Files: `../../src/lib/sync/idb-types.ts` & `../../src/lib/sync/rollback.ts`

1. **`IDBOperation` Schema Extension (`../../src/lib/sync/idb-types.ts`):**
   ```typescript
   export interface IDBOperation {
     id: string;
     operationId?: string;
     userId?: string;
     workspaceId?: string;
     /** Conversation thread ID when triggered by an agent turn */
     threadId?: string;
     /** Specific chat turn/message ID when triggered by an agent turn */
     turnId?: string;
     fileId: string;
     operationType:
       | "insert"
       | "delete"
       | "update"
       | "create"
       | "rename"
       | "move";
     position: number;
     content: MarkdownSource;
     timestamp: number;
     synced: boolean;
     previousContent?: MarkdownSource;
     isEncrypted?: boolean;
     baseVersion?: number;
     localRevision?: number;
     sentRevision?: number;
     status?: OperationStatus;
     attempts?: number;
     nextRetryAt?: number;
     lastError?: string;
     snapshot?: {
       content: MarkdownSource;
       etag: string;
       version: number;
       encryptionMetadata?: IDBFile["encryptionMetadata"];
     };
     postTurnEtag?: string;
   }
   ```
2. **`SyncRollback.rollbackAgentTurn(workspaceId, turnId)` (`../../src/lib/sync/rollback.ts`):**
   - Queries `IndexedDB` `OPERATIONS` store for all records matching `(workspaceId, turnId)` sorted in reverse chronological order:
     - For `operationType === "update"` (covering modified open/closed `.md` files and `decisions.ledger.json`): invokes `this.rollbackOperation(op)` to restore `op.snapshot.content`, `op.snapshot.etag`, and `op.snapshot.version`, updating open editor tabs immediately and queueing server sync.
     - For `operationType === "create"`: soft-deletes the created file (`deletedAt = now()`) and closes its editor tab if open.
     - For `operationType === "delete"`: calls Hono RPC `POST /api/rpc/files/restore` (`deletedAt = null`) to restore the soft-deleted file into the workspace tree and `IndexedDB`.
3. **Conformal Drift Isolation Invariant ([`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md), [`SRS-06`](./srs_06_system_one_provider_conformal_triage_and_calibration.md) §4.2):**
   - Rejecting `GhostHunk` items, executing `Ctrl + Z`, or invoking `Revert Turn` / `Revert Session` MUST NEVER emit drift observations to `CalibrationStore.recordDriftObservation`, preventing prose-level editing preferences from causing false-positive conformal tightening.

---

## 10. Verification & Acceptance Criteria

All verification suites reside in `../../src/test/editor/`, `../../src/test/agent/`, and `../../src/test/sync/` and execute deterministically in Vitest without live external LLM calls.

### 10.1. Editor Tabs, Exit Guard & Real-Time Transcript Suites (`../../src/test/editor/`)

1. **Multi-Tab & Exit Modal Baseline (`workspace-tabs-and-exit-guard.test.tsx`, `multi-hunk-ghost.test.ts`):**
   - Verify opening 3 files in tabs preserves independent cursor selections and pending `GhostHunk` counts, closing a tab with pending hunks retains its hunks in `ghostHunksByFileId` and displays them in `UnresolvedEditsTracker`, and leaving the workspace opens `PendingEditsExitModal` with working `Save & Leave`, `Discard & Leave`, and `Stay` actions.
2. **Real-Time Assistant Transcript & Error Surface (`REQ-CHAT-01 .. 02`, `transcript-stages-hitl-v2-and-billing.test.tsx`, `e2e/specs/agent-transcript-stages-and-hitl-v2.spec.ts`):**
   - Verify `useAIStream` appends the optimistic user message on `startAgentSession`, merges incremental and final `stateDelta.messages` frames in place by `id` via `reduceMessages`, and propagates `messages` through `useEditorOrchestrator` and `EditorPage` into `AgentChatPanel` (`data-testid="agent-transcript"`).
   - Verify Arabic/RTL and English Markdown/text replies render with correct `dir` detection and zero raw HTML execution.
   - Inject an SSE `event: error` frame (e.g., `SERVICE_UNAVAILABLE` / `CIRCUIT_BREAKER_OPEN`) followed by stream closure and assert `status === "failed"`, `data-testid="agent-error-alert"` displays the sanitized error message, prior transcript messages remain visible, and `status` never transitions to `"completed"`.

### 10.2. Agent Pipeline Stages, Guarded HITL UI, Decision Graph, SSE/Abort & Billing Suites (`../../src/test/agent/`)

1. **True `9 + 1` Canonical Stage Indicator (`REQ-STAGE-01 .. 02`, `transcript-stages-hitl-v2-and-billing.test.tsx`, `e2e/specs/agent-transcript-stages-and-hitl-v2.spec.ts`):**
   - Verify `inferStageFromUpdateChunk` reads `chunk.nodeId` first (never returning `"stateDelta"`), accumulates `executedNodeIds`, and emits `"hitl_clarification_node"` on HITL interrupts.
   - Verify `AgentChatPanel` renders all `10` (`9 + 1`) canonical stage IDs from `../../src/core/agent/graph.ts` and `ADR-010`:
     - On a `CHAT_ONLY` completion (`executedNodeIds = ["intent_and_scope_router_node", "direct_response_node"]`), assert ONLY those `2` stages have `data-stage-state="completed"` and the remaining `8` stages have `data-stage-state="skipped"` (zero forced all-green completion).
     - On a multi-wave revalidation run executing `post_settlement_viability_gate_node`, assert `agent-stage-post_settlement_viability_gate_node` transitions through `"active"` to `"completed"`.
2. **Terminal `direct_response_node` SSE Frame & Vite Dev `AbortSignal` (`REQ-CHAT-03`, `agent-stream-route.test.ts` + `../../src/test/config/vite-dev-proxy.test.ts`):**
   - Verify `handleAgentStreamPost` emits a terminal `event: update` frame for `direct_response_node` whenever no incremental streaming chunks were emitted via `emitSseEvent`, and suppresses duplicate emission only when incremental chunks were previously sent.
   - Verify `nodeRequestToWebRequest` in `../../vite.config.ts` aborts `webRequest.signal` when the Node `req`/`res` emits `"close"` before `res.writableEnded`, propagating cancellation to the downstream stream handler.
3. **Guarded HITL Clarification Card & Deferred Stale Disclosure (`REQ-HITL-UI-01 .. 03`, `transcript-stages-hitl-v2-and-billing.test.tsx`, `e2e/specs/agent-transcript-stages-and-hitl-v2.spec.ts`):**
   - **Pagination (`max(12)`, `5`/page):** Pass a `12`-question `ClarifyingQuestionBatch` into `HITLQuestionCard`; verify page 1 renders `5` items, page 2 renders `5`, page 3 renders `2`; verify answers, `customNotes`, and `overrideReason` persist across page switches; verify submitting with an unanswered question on page 3 jumps to page 3 and blocks submission until all `12` answers pass `ClarificationResponseSchema`.
   - **Non-Destructive Guarded Pruning (`|C_out| >= 2`):** Pass a 4-option question with `primaryOptionKeys: ["opt_a", "opt_b"]` and `collapsedOptionKeys: ["opt_c", "opt_d"]`; verify only `opt_a` and `opt_b` are visible initially, clicking `hitl-show-all-options-<id>` reveals `opt_c` and `opt_d` with `data-outside-conformal="true"`, and selecting `opt_c` submits `selectedOptionKey: "opt_c"` cleanly.
   - **Unpruned Candidate Display (`|C_out| <= 1`):** Pass a 4-option question without `primaryOptionKeys` and with `candidateBadgeOptionKeys: ["opt_a"]`; verify all `4` options render directly with a `Candidate` badge on `opt_a` and zero `"Show all options"` toggle.
   - **`overrideReason` Control:** Pass an `isOverridePrompt: true` question; verify `overrideReason` defaults to `"REQUIREMENT_PIVOT"` on submission when untouched, and submits `"MODEL_ASSESSMENT_ERROR"` when explicitly selected; verify `useAIStream.resumeAgentInterrupt` preserves `overrideReason` in `resumePayload.answers`.
   - **Deferred Stale Advisory:** Emit `stateDelta.deferredStaleDecisionIds: ["dec_leaf_1"]` in an SSE `update` event; verify `AgentChatPanel` renders `data-testid="agent-deferred-stale-disclosure"` without blocking completion and clicking `agent-inspect-deferred-stale-button` triggers `onOpenDecisionGraph({ includeInactive: true })`.
4. **Interactive Decision Graph UI (`REQ-GRAPH-UI-01 .. 04` — `decision-graph-and-sidebar.test.tsx`, `transcript-stages-hitl-v2-and-billing.test.tsx`, `e2e/specs/decision-graph-v2-and-decimal-billing.spec.ts`):**
   - Provide a `DecisionLedgerDocument` containing `IN`, `STALE`, `OUT`, and `SUPERSEDED` nodes plus `DEPENDS_ON`, `REFINES`, and `OVERRIDES` edges and distinct `changeWeight.baseTotal` vs. `changeWeight.effectiveTotal` values.
   - Assert that by default (`includeInactive = false`), ONLY `IN` nodes and active `DEPENDS_ON`/`REFINES` edges are rendered; toggling `decision-graph-include-inactive-toggle` (`includeInactive = true`) reveals `STALE`/`OUT`/`SUPERSEDED` nodes with lifecycle badges and dashed `OVERRIDES` edges.
   - Assert node cards and the Inspector Drawer display both `W_eff` (`effectiveTotal`) and `W_base` (`baseTotal`) accurately.
5. **Decimal Credit Balance Display (`REQ-BILLING-UI-01` — `wave-11-2-ui-and-pages.test.tsx`, `transcript-stages-hitl-v2-and-billing.test.tsx`, `e2e/specs/decision-graph-v2-and-decimal-billing.spec.ts`):**
   - Verify `formatMicroCredits` and `microCreditsToDecimal` format `49_999_999n`, `48_556_400n`, and `0n` accurately without integer truncation (`49.9999`, `48.5564`, `0.00`).
   - Render both `DashboardPage` and `AccountPage` with mocked `getCreditBalanceResult` returning `48_556_400n` (`balanceMicro: "48556400"`) and verify decimal display (`48.5564`) and fractional progress bar percentage.

### 10.3. Two-Tier Undo & Turn Rollback Suites (`../../src/test/sync/` & `../../src/test/editor/`)

1. **Tier 1 & Tier 2 Undo (`../../src/test/editor/two-tier-undo-and-heading-scroll.test.ts`, `../../src/test/sync/sync-turn-rollback.test.ts` — Implemented Baseline):**
   - Verify a single `Ctrl + Z` reverses multi-section agent edits in the active editor tab, and clicking `Revert Turn` on an earlier chat message restores modified closed files, un-deletes soft-deleted files (`deletedAt = null` via `POST /api/rpc/files/restore`), removes agent-created files, and restores `decisions.ledger.json` to its pre-turn state.
   - Verify `GhostHunk` rejection, `Ctrl + Z`, and `Revert Turn` trigger zero calls to conformal drift recording (`ADR-022` exclusion).
