# Phase 6 Closure Dossier — Client UX & Dev Server Hardening: Real-Time Transcript, `9+1` Stages, Guarded HITL, Decision Graph UI, Decimal Balance & Vite Abort

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-RECORD-STABILIZATION-06` |
| **Classification** | `PERMANENT PHASE CLOSURE DOSSIER` |
| **Execution Plan** | [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) (`Phase 6 / Tasks 6.A1–6.D3`) |
| **Release Version** | `Elixent v0.35.0` |
| **Closure Date** | `2026-12-01` |
| **Authoritative Specs** | [`ADR-006`](../../../architecture/adrs/adr_006_unified_vite_tanstack_hono_rpc_architecture.md), [`ADR-010`](../../../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-012`](../../../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md), [`ADR-014`](../../../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](../../../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-021`](../../../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../../../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md), [`SRS-02`](../../../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md), [`SRS-03`](../../../specs/srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md), [`SRS-04`](../../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`SRS-06`](../../../specs/srs_06_system_one_provider_conformal_triage_and_calibration.md) |
| **Plan Archival Status** | `ACTIVE MULTI-PHASE ROADMAP` — `docs/Plans/ELIXENT_EXECUTION_PLAN.md` remains active in `docs/Plans/` for Phase 7 and is archived only at Phase 7. |

---

## 1. Executive Summary

Phase 6 executes **Tasks `6.A1`–`6.D3`** of [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) across **Wave 6.1** (Vite dev server `AbortSignal` propagation, exact decimal credit balance views, `DecisionGraphExplorer` HTMS/dual-weight/modal context upgrade, and guarded `HITLQuestionCard`), **Wave 6.2** (`stream-handler.ts` OCC token parsing and `use-ai-stream.ts` transcript/stage/metadata/error hardening), and **Wave 6.3** (`use-editor-orchestrator.ts` / `editor-page.tsx` wiring and `chat-panel.tsx` BiDi transcript, `9+1` stage progression, `IN`-only ledger, and deferred-stale disclosure):

1. **Task 6.A1 (`vite.config.ts`):**
   - Extended `nodeRequestToWebRequest(req, fullUrl, res?)` with a request-scoped `AbortController` bound to `req` (`"aborted"`, `"close"` when `!req.complete`) and `res` (`"close"` when `!res.writableEnded`), passed `signal: abortController.signal` to `new Request(...)`, detached listeners via `requestAbortCleanupMap` inside `finally` blocks in `elixentHonoDevServerPlugin`, and hardened `pipeWebResponseToNodeResponse` to cancel the `ReadableStream` reader (`"CLIENT_DISCONNECTED"`) whenever `res.writableEnded || res.destroyed`.
2. **Task 6.A2 (`dashboard-page.tsx`, `account-page.tsx`):**
   - Replaced integer `BigInt` truncation (`Number(balanceMicro / MICRO_PER_CREDIT)`) with `formatMicroCredits(balanceMicro ?? BigInt(0), { minFractionDigits: 2, maxFractionDigits: 4 })`, attached an exact 6-decimal `title` tooltip (`minFractionDigits: 6, maxFractionDigits: 6`), and computed `percentageRemaining` from `microCreditsToDecimal(balanceMicro)`.
3. **Task 6.B (`decision-graph-explorer.tsx`, `workspace-tab-bar.tsx`, `sidebar.tsx`):**
   - Extended `WorkspaceTabsContextValue` in `workspace-tab-bar.tsx` with `isDecisionGraphOpen`, `decisionGraphInitialIncludeInactive`, `openDecisionGraph(options?)`, and `closeDecisionGraph` for cross-sibling modal control between `EditorPage` (`AgentChatPanel`) and `Sidebar`.
   - Wired `Sidebar` via `useOptionalWorkspaceTabs()` (falling back to local `showDecisionGraph` state when `workspaceTabs === null`), refreshed `decisions.ledger.json` via `fetchAndDecryptLedger` whenever `isDecisionGraphOpen` transitions to `true`, and filtered the Sidebar `Decision Graph` node-count badge to active `IN` nodes (`isDecisionNodeActive(node)`).
   - Upgraded `DecisionGraphExplorer` to default to `lifecycleStatus === "IN"` (`isDecisionNodeActive`) and active structural edges (`isActiveStructuralEdge`), synchronized `includeInactive` from `initialIncludeInactive` whenever `isOpen` becomes `true`, added the `"Show History / Inactive"` toggle (`data-testid="decision-graph-include-inactive-toggle"`), rendered distinct `IN`/`STALE`/`SUPERSEDED`/`OUT` badges, dashed `OVERRIDES` edges and dotted `cycleGuardDowngraded` soft edges, dual `W_eff` (`effectiveTotal`) / `W_base` (`baseTotal`) weight indicators alongside the 6-component grid (`Structural`, `Provenance`, `Topology`, `Surface`, plus optional `Grounding` and `Empirical`), `impactTier`, `isLoadBearing`, `semanticDrift`, clickable `supersededByDecisionId`, `evaluatedByModelId`, and `activeNogoods` inspection in the Native SVG Inspector Drawer.
4. **Task 6.C (`hitl-question-card.tsx`):**
   - Imported `QuestionQueue`, `ClarificationResponseSchema`, and `OverrideReasonEnum` directly from `@/core/agent/schemas/decision-schemas`.
   - Implemented deterministic pagination (`HITL_PAGE_SIZE = 5` across up to 12 questions) preserving answers, `customNotes`, `overrideReason`, and expanded-option state across pages, jumping automatically to the first errored page on submit, and resetting `pageIndex`/errors when `batchKey` changes.
   - Implemented non-destructive guarded option pruning (`partitionQuestionOptions`): when `primaryOptionKeys.length >= 2`, renders primary options plus a collapsed `"Show all options (N more)"` toggle revealing `collapsedOptionKeys` marked `data-outside-conformal="true"` (`"Outside conformal set"`) so $\mathcal{C}_{\text{out}}$ misses remain selectable and observable; otherwise renders all options with a `"Candidate"` badge on `candidateBadgeOptionKeys`.
   - Rendered the optional `overrideReason` radio selector (`"REQUIREMENT_PIVOT"` default vs. `"MODEL_ASSESSMENT_ERROR"`) on override prompts (`isOverridePrompt === true` or `antidomino_*` unless `isOverridePrompt === false`) and forwarded it in `ClarificationResponseSchema`.
5. **Task 6.D1 (`stream-handler.ts`, `use-ai-stream.ts`):**
   - Extended `AgentStreamVaultFileCommitRequiredEvent` and `normalizeParsedFrame` (`resolvedType === 'vault_file_commit_required'`) in `stream-handler.ts` to decode optional `expectedVersion?: number` and `expectedEtag?: string`.
   - Enforced `collectCandidatePayloads(chunk)` returning `[chunk.stateDelta]` exclusively when `chunk.stateDelta` is a non-null plain object (adding `'state'` to `KNOWN_STATE_CHANNELS` in the legacy fallback), prioritized `chunk.nodeId` first in `inferStageFromUpdateChunk` (removing the arbitrary object-key fallback), preserved guarded HITL metadata (`primaryOptionKeys`, `collapsedOptionKeys`, `candidateBadgeOptionKeys`, `conflictingAssumptionIds`, `isOverridePrompt`, option `technicalConstraints`) in `normalizeQuestionsList`, maintained `messages` (`reduceMessages`, with ISO `createdAt` fallback in `extractMessagesFromPayloads`), `executedNodeIds`, and `deferredStaleDecisionIds`, guarded `onDone` with `streamErrored` so failed/aborted streams never transition to `"completed"`, and enforced coherent server-authoritative OCC token pairing with explicit `!rpcRes || !rpcRes.success` conflict/failure isolation on `vault_file_commit_required` re-encryption pushes.
6. **Task 6.D2 & 6.D3 (`use-editor-orchestrator.ts`, `editor-page.tsx`, `chat-panel.tsx`):**
   - Forwarded `agentMessages`, `executedNodeIds`, `deferredStaleDecisionIds`, and `workspaceTabs?.openDecisionGraph` from `useEditorOrchestrator` and `EditorPage` into `AgentChatPanel`.
   - Added the BiDi (`detectTextDirection`), XSS-safe (`SafeMarkdownContent`, `0` `dangerouslySetInnerHTML`) conversation transcript (`<section aria-label="Agent Conversation Transcript" data-testid="agent-transcript">`) with streaming cursor and manual scroll-up preservation.
   - Replaced forced all-green completion in `computeStageStates` with the canonical `9+1` `AGENT_GRAPH_STAGES` (`intent_and_scope_router_node` through `direct_response_node`, including `post_settlement_viability_gate_node`) and accurate `"skipped"`, `"active"`, `"completed"`, `"upcoming"`, `"failed"`, and `"aborted"` states.
   - Filtered `normalizeDecisionLedger` strictly via `isDecisionNodeActive(node)` (`IN`-only) and added the non-blocking `deferredStaleDecisionIds` advisory banner (`data-testid="agent-deferred-stale-disclosure"`) linking to `onOpenDecisionGraph?.({ includeInactive: true })`.

---

## 2. Phase 6 Wave Topology

```mermaid
flowchart LR
    subgraph W61 ["Wave 6.1 — Vite Abort, Decimal Balance, Graph UI & Guarded HITL (4 Parallel Tasks)"]
        T6A1["Task 6.A1<br/>vite.config.ts<br/>(AbortSignal)"]
        T6A2["Task 6.A2<br/>dashboard-page.tsx &<br/>account-page.tsx"]
        T6B["Task 6.B<br/>decision-graph-explorer.tsx,<br/>workspace-tab-bar.tsx & sidebar.tsx"]
        T6C["Task 6.C<br/>hitl-question-card.tsx<br/>(Paginated Guarded HITL)"]
    end
    subgraph W62 ["Wave 6.2 — Stream Parser & Hook State (Sequential)"]
        T6D1["Task 6.D1<br/>stream-handler.ts &<br/>use-ai-stream.ts"]
    end
    subgraph W63 ["Wave 6.3 — Editor Wiring & Chat Panel UI (2 Parallel Tasks)"]
        T6D2["Task 6.D2<br/>use-editor-orchestrator.ts &<br/>editor-page.tsx"]
        T6D3["Task 6.D3<br/>chat-panel.tsx<br/>(Transcript, 9+1 Stages, Advisory)"]
    end
    T6A1 & T6A2 & T6B & T6C --> T6D1 --> T6D2 & T6D3
```

---

## 3. Verified Implementation Deliverables (`file:line` Inventory)

| Task | Module & Lines | Verified Delivered Behavior |
| :--- | :--- | :--- |
| **`6.A1`** | [`vite.config.ts`](../../../../vite.config.ts#L24-L363) | Request-scoped `AbortController` bound to `req` (`aborted`/`close`) and `res` (`close`) in `nodeRequestToWebRequest(req, fullUrl, res?)`; `requestAbortCleanupMap` listener cleanup in `finally`; reader cancellation (`"CLIENT_DISCONNECTED"`) in `pipeWebResponseToNodeResponse` on closed sockets. |
| **`6.A2`** | [`src/client/routes/dashboard-page.tsx`](../../../../src/client/routes/dashboard-page.tsx#L102-L115), [`src/client/routes/account-page.tsx`](../../../../src/client/routes/account-page.tsx#L110-L123) | Replaces `BigInt` integer truncation with `formatMicroCredits(..., { minFractionDigits: 2, maxFractionDigits: 4 })`, exact 6-decimal `title` tooltip (`minFractionDigits: 6, maxFractionDigits: 6`), and `microCreditsToDecimal` progress percentage. |
| **`6.B`** | [`src/components/editor/workspace-tab-bar.tsx`](../../../../src/components/editor/workspace-tab-bar.tsx#L54-L57), [`src/components/layout/sidebar.tsx`](../../../../src/components/layout/sidebar.tsx#L110-L248) | Adds `isDecisionGraphOpen`, `decisionGraphInitialIncludeInactive`, `openDecisionGraph`, and `closeDecisionGraph` to `WorkspaceTabsContextValue`; wires `Sidebar` via `useOptionalWorkspaceTabs()` with standalone local-state fallback, refreshes `decisions.ledger.json` via `fetchAndDecryptLedger` whenever `isDecisionGraphOpen` transitions to `true`, and restricts the badge count to `isDecisionNodeActive` (`IN`-only) nodes. |
| **`6.B`** | [`src/components/agent/decision-graph-explorer.tsx`](../../../../src/components/agent/decision-graph-explorer.tsx#L245-L1112) | Default `IN`-only filtering (`isDecisionNodeActive` & `isActiveStructuralEdge`), `initialIncludeInactive` sync on `isOpen`, `"Show History / Inactive"` toggle, `IN`/`STALE`/`SUPERSEDED`/`OUT` badges, dashed `OVERRIDES` & dotted `cycleGuardDowngraded` soft edges, `W_eff`/`W_base` dual weight labels alongside the 6-component grid (`Structural`, `Provenance`, `Topology`, `Surface`, plus optional `Grounding` and `Empirical`), `impactTier`, `isLoadBearing`, `semanticDrift`, clickable `supersededByDecisionId`, `evaluatedByModelId`, and `activeNogoods` inspection. |
| **`6.C`** | [`src/components/agent/hitl-question-card.tsx`](../../../../src/components/agent/hitl-question-card.tsx#L11-L721) | Direct `QuestionQueue` import from `decision-schemas.ts`; `HITL_PAGE_SIZE = 5` pagination across up to 12 questions with cross-page answer/note/reason preservation, `batchKey` reset, and error-page jump; non-destructive `partitionQuestionOptions` (`primaryOptionKeys`/`collapsedOptionKeys` + `"Show all options"` toggle with `data-outside-conformal="true"`, or `Candidate` badges on `candidateBadgeOptionKeys`); optional `overrideReason` selector (`REQUIREMENT_PIVOT` default vs. `MODEL_ASSESSMENT_ERROR`). |
| **`6.D1`** | [`src/lib/ai/stream-handler.ts`](../../../../src/lib/ai/stream-handler.ts#L61-L68), [`src/hooks/use-ai-stream.ts`](../../../../src/hooks/use-ai-stream.ts#L108-L300) | Decodes `expectedVersion`/`expectedEtag` on `vault_file_commit_required`; enforces `[chunk.stateDelta]`-only `collectCandidatePayloads` and `chunk.nodeId`-first `inferStageFromUpdateChunk`; preserves guarded HITL fields in `normalizeQuestionsList`; tracks `messages` (`reduceMessages`, with ISO `createdAt` fallback), `executedNodeIds`, and `deferredStaleDecisionIds`; blocks false `"completed"` via `streamErrored`; enforces coherent server-authoritative OCC token pairing and explicit `!rpcRes || !rpcRes.success` conflict/failure isolation on `vault_file_commit_required` (`use-ai-stream.ts:1754-1810`). |
| **`6.D2`** | [`src/hooks/use-editor-orchestrator.ts`](../../../../src/hooks/use-editor-orchestrator.ts#L84-L86), [`src/client/routes/editor-page.tsx`](../../../../src/client/routes/editor-page.tsx#L529-L532) | Exposes and forwards `agentMessages`, `executedNodeIds`, `deferredStaleDecisionIds`, and `workspaceTabs?.openDecisionGraph` into `AgentChatPanel`. |
| **`6.D3`** | [`src/components/agent/chat-panel.tsx`](../../../../src/components/agent/chat-panel.tsx#L161-L1441) | Renders BiDi (`detectTextDirection`), XSS-safe (`SafeMarkdownContent`, `0` `dangerouslySetInnerHTML`) `agent-transcript`; canonical `9+1` `AGENT_GRAPH_STAGES` and `computeStageStates` with accurate `"skipped"` states; `IN`-only `normalizeDecisionLedger`; non-blocking `agent-deferred-stale-disclosure` banner invoking `onOpenDecisionGraph?.({ includeInactive: true })`. |
| **Tests** | `src/test/agent/*.test.tsx`, `src/test/ai/ai-stream-parser.test.ts`, `src/test/config/vite-dev-proxy.test.ts`, `src/test/editor/inv-undo-sync-and-revert-ui.test.tsx` | Updated and expanded 8 unit/contract test suites (`+30` net tests vs. `v0.34.0`, including `+2` post-audit regression tests) covering Vite `AbortSignal` teardown, `vault_file_commit_required` OCC parsing & coherent conflict isolation, `collectCandidatePayloads` isolation, `streamErrored`, `extractMessagesFromPayloads` `createdAt` fallback, BiDi transcript, `9+1` stage states, paginated guarded `HITLQuestionCard`, `DecisionGraphExplorer` HTMS/nogoods/6-component weights, `Sidebar` open-triggered ledger refresh, and `DashboardPage`/`AccountPage` decimal credit formatting. |

---

## 4. Verification Gate Results & Post-Remediation Audit Verification

| Gate / Command | Execution Outcome | Observed Coverage & Notes |
| :--- | :---: | :--- |
| **`npm run test`** | **PASS** (Exit `0`) | `171` unit suites / `3,662` tests passing (`0` failures, `+30` net tests vs. `v0.34.0` including `+2` post-audit regression tests; executed via hermetic Vitest config with `envDir: false` in sandbox while loading `.env.test` / `.env.test.local` identically via `vitest.setup.ts`). |
| **`npx tsc --noEmit`** | **PASS** (Exit `0`) | Zero TypeScript compilation errors across full repository. |
| **`npm run lint`** | **PASS** (Exit `0`) | `0` errors; `1` pre-existing warning (`WorkspacePermissionMode` unused in [`src/client/rpc-client.ts:18`](../../../../src/client/rpc-client.ts#L18)); `0` Phase 6 warnings. |
| **`npm run audit:ci`** | **PASS** (Exit `0`) | `0` production runtime vulnerabilities; `0` full-tree vulnerabilities. |
| **`npm run test:ci-gate`** | **PASS** (Exit `0`) | `30 / 30` CI gating & `$GITHUB_STEP_SUMMARY` contract checks passed. |
| **`npm run test:live` / `npm run test:e2e`** | **Retained Baseline** | Phase 6 introduces zero DB schema migrations; retains verified `22` live suites / `101` tests and `18` E2E specs / `20` journeys in [`docs/METRICS.json`](../../../METRICS.json) ahead of Phase 7 comprehensive verification & Playwright E2E expansion. |
| **`npm run docs:sync` & `npm run docs:check`** | **PASS** (Exit `0`) | Synchronized `171` unit suites / `3,662` tests across `docs/METRICS.json` and all 7 monitored living documents. |
| **`npm run lint:links`** | **PASS** (Exit `0`) | `0` broken internal markdown links across tracked documentation and closure dossier. |

### Post-Remediation Audit Verification (`0` Remaining Anomalies)

All 4 Phase 6 audit observations were remediated in source code, verified with `+2` net regression tests (`3,660 -> 3,662`), and confirmed resolved against current source:
1. **Coherent Server-Authoritative OCC Token Pairing & Conflict/Failure Isolation (`src/hooks/use-ai-stream.ts:1754-1810`):** `onVaultFileCommitRequired` derives `expectedVersion` and `expectedETag` coherently from server SSE tokens (only borrowing a complementary local token when the paired server token matches `existingFile`), explicitly checks `if (!rpcRes || !rpcRes.success)`, flags `setIsConflict(true)` on `status === 'conflict'`, persists `baseOp` as `status: 'failed', synced: false`, invokes `optsRef.current.onError`, and returns early without marking IDB synced or overwriting the active editor buffer.
2. **Fresh Ledger Reload on Modal Open (`src/components/layout/sidebar.tsx:189-248`):** `Sidebar` runs a cancellation-guarded `useEffect` whenever `isDecisionGraphOpen` transitions to `true`, re-fetching and decrypting `decisions.ledger.json` via `fetchAndDecryptLedger` so both the active `IN` badge and `<DecisionGraphExplorer />` reflect post-turn mutations immediately.
3. **Full 6-Component `ChangeWeightBreakdown` Grid (`src/components/agent/decision-graph-explorer.tsx:959-983`):** Inspector Drawer renders `W_eff`, `W_base`, the 4 base cells (`Structural`, `Provenance`, `Topology`, `Surface`), and optional `Grounding` (`7%`) and `Empirical` (`5%`) cells whenever numeric.
4. **Resilient `createdAt` Fallback in `extractMessagesFromPayloads` (`src/hooks/use-ai-stream.ts:262-282`):** Falls back to `new Date().toISOString()` whenever `rec.createdAt` is missing or whitespace-only, aligning 1:1 with `SRS-03 §4.1`.

---

## 5. Synchronized Living Documentation

- Prepended `[0.35.0] - 2026-12-01` release entry in [`docs/CHANGELOG.md`](../../../CHANGELOG.md).
- Updated [`docs/METRICS.json`](../../../METRICS.json) (`171` unit suites / `3,662` tests passing) and synchronized all monitored living documents via `npm run docs:sync`.
- Synchronized [`docs/architecture/03_workspace_ast_editor_and_vault_integration.md`](../../../architecture/03_workspace_ast_editor_and_vault_integration.md), [`docs/architecture/04_credit_metering_and_settlement_architecture.md`](../../../architecture/04_credit_metering_and_settlement_architecture.md), [`ADR-006`](../../../architecture/adrs/adr_006_unified_vite_tanstack_hono_rpc_architecture.md), [`ADR-012`](../../../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md), [`ADR-017`](../../../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-021`](../../../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../../../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md), [`docs/reference/ui-streaming-readiness.md`](../../../reference/ui-streaming-readiness.md), [`SRS-01`](../../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-02`](../../../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md), [`SRS-03`](../../../specs/srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md), [`SRS-04`](../../../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md), [`SRS-06`](../../../specs/srs_06_system_one_provider_conformal_triage_and_calibration.md), [`docs/TECHNICAL_DEBT_REGISTER.md`](../../../TECHNICAL_DEBT_REGISTER.md), [`docs/README.md`](../../../README.md), and root [`README.md`](../../../../README.md).
