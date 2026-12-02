# Phase 2 Closure Dossier — AST `ownBodyHash`, Workspace Ledger `OCC` `v2.1.0`, `Elixent HTMS` Core, `ScopedSemanticNogood`, 6-Component Change Weight & Zod Schemas

| Standard Field | Value |
| :--- | :--- |
| **Phase** | Phase 2 of 7 (`ELIXENT-EXECUTION-PLAN`) |
| **Title** | AST `ownBodyHash`, Workspace Ledger `OCC`, `Elixent HTMS` Core, `ScopedSemanticNogood`, 6-Component Change Weight & Zod Schemas |
| **Target Semver** | `v0.31.0` *(Parallel with Phase 1 `v0.30.0` on the `v0.29.0` baseline)* |
| **Closure Date** | `2026-11-29` |
| **Governing Plan** | [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) (`ELIXENT-EXECUTION-PLAN` — **Active** across Phases 1–7; Phase 2 Closed, Phases 1 & 3–7 Active) |
| **Governing ADRs & SRS** | [`ADR-012`](../../../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) · [`ADR-013`](../../../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md) · [`ADR-014`](../../../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) · [`ADR-017`](../../../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) · [`ADR-018`](../../../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) · [`ADR-019`](../../../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md) · [`SRS-01`](../../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) · [`SRS-02`](../../../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md) · [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) · [`SRS-06`](../../../specs/srs_06_system_one_provider_conformal_triage_and_calibration.md) |
| **Status** | `CLOSED & VERIFIED` |

---

## 1. Executive Summary

Phase 2 delivers the foundational symbolic truth-maintenance, AST drift-hashing, database optimistic concurrency (`OCC`), Zero-Knowledge redaction, `ScopedSemanticNogood`, 6-component Change Weight, hybrid $O(N)$ candidate retrieval, and Zod schema contracts across `src/core/ast/`, `src/core/workspace/`, `src/lib/vault/`, and `src/core/agent/`:

1. **Direct Body-Only AST Hashing & `IWorkspaceProvider` Contracts (`Wave 2.1`):** Added `OWN_BODY_HASH_HEX_LENGTH = 32` (`HeadingNode.ownBodyHash`, stopping before the first subsequent heading of any level) in [`heading-slicer.ts`](../../../../src/core/ast/heading-slicer.ts) while keeping full-subtree `64`-char `contentHash` unchanged for `Diff3`; re-exported canonical `DecisionLedgerDocument` (`v2.1.0`) from `@/core/agent/atms/dag` in [`provider.ts`](../../../../src/core/workspace/provider.ts); added `SectionReadResult.ownBodyHash` and `DecisionLedgerReadResult` (`{ document, version, etag }`).
2. **Pre-Checkpoint Vault Redaction & Prompt Dereference Truncation (`Wave 2.1`):** Exported `redactVaultPlaintextsForState(input)` and optional `{ maxChars?: number }` truncation on `resolveVaultRefJustInTime` in [`ephemeral-memory-map.ts`](../../../../src/lib/vault/ephemeral-memory-map.ts).
3. **Updated Zod Contracts (`Wave 2.1`):** Upgraded [`decision-schemas.ts`](../../../../src/core/agent/schemas/decision-schemas.ts) with `QuestionQueueSchema.max(12)`, `OverrideReasonEnum`, guarded HITL pruning metadata on `ClarificationQuestionItemSchema`, `SearchEvidenceItemSchema` (`ownBodyHash`, `evidenceKind`), `RelationalLinkPairInputSchema` candidate context fields, `RelationalAdjudicationItemSchema` (`edgeStrength`, `is_explicit_user_override_request`), and `ScopedSemanticNogoodSchema`.
4. **Isomorphic `Elixent HTMS` `v2.1.0` & `ScopedSemanticNogood` DAG (`Wave 2.2`):** Extended [`dag.ts`](../../../../src/core/agent/atms/dag.ts) in place (zero `@/server/*` imports) with `DecisionLifecycleStatus` (`IN | STALE | OUT | SUPERSEDED`), `PositiveJustification` (`inList` only), `isActiveStructuralEdge` (`OVERRIDES` & `CYCLE_GUARD_DOWNGRADE` exclusion), `normalizeProviderLedgerToV2`, `compactSupersededNodes`, `IN`-only default filtering across all query helpers, and retired `loadProjectDecisionLedger` / `syncMasterLedgerToProjectStore`.
5. **SQL `OCC`, 6-Component Change Weight, `ScopedSemanticNogood` & Hybrid Retrieval (`Wave 2.3`):** Updated [`cloud-provider.ts`](../../../../src/core/workspace/cloud-provider.ts) for `ownBodyHash` propagation, fail-closed encrypted ledger write blocking (`VaultAIAccessDeniedError`), compact `v2.1.0` JSON serialization (no `decisions` mirror), and atomic SQL `OCC` (`WHERE ... eq(schema.files.version, expectedVersion)` + `.returning({ id })`, throwing `DecisionLedgerConflictError`); implemented the 6-component Change Weight (`36 / 22 / 20 / 10 / 7 / 5`), `recomputeEffectiveWeightsPostOrder`, `computePermanentImpactTier`, non-destructive `Mark-Stale` `resolveATMSCascadeBFS`, `buildProvisionalLedgerProjection`, `ScopedSemanticNogood` subsumption/`500`-cap/hard-veto, and 3-zone relational routing (`0.45 / 0.70`) in [`invalidation.ts`](../../../../src/core/agent/atms/invalidation.ts); implemented $O(N)$ hybrid batch retrieval (`DEFAULT_MAX_CANDIDATE_DECISIONS = 6`, LCA depth, IDF Jaccard, `IN`-only default) in [`candidate-retriever.ts`](../../../../src/core/agent/atms/candidate-retriever.ts), [`relational-linker.ts`](../../../../src/core/agent/atms/relational-linker.ts), and `includeInactive = false` defaults in [`decision-graph-tools.ts`](../../../../src/core/agent/tools/decision-graph-tools.ts).

Because Phases 1 and 3–7 of [`ELIXENT_EXECUTION_PLAN.md`](../../plans/elixent-architectural-stabilization-plan.md) remain open, the multi-phase execution plan stays active in `docs/Plans/`.

```mermaid
flowchart LR
    subgraph W21 ["Wave 2.1: Hashing, Provider SSOT, Vault Redaction & Schemas"]
        AST["heading-slicer.ts<br/>HeadingNode.ownBodyHash (32-hex)"]
        PROV["provider.ts<br/>DecisionLedgerReadResult + ownBodyHash"]
        VAULT["ephemeral-memory-map.ts<br/>redactVaultPlaintextsForState + maxChars"]
        ZOD["decision-schemas.ts<br/>max(12), OverrideReasonEnum, ScopedSemanticNogoodSchema"]
    end

    subgraph W22 ["Wave 2.2: Isomorphic HTMS DAG"]
        DAG["atms/dag.ts (v2.1.0, 0 @/server/*)<br/>IN|STALE|OUT|SUPERSEDED, PositiveJustification,<br/>isActiveStructuralEdge, compactSupersededNodes"]
    end

    subgraph W23 ["Wave 2.3: SQL OCC, Weight/Nogood Engine & Retrieval"]
        CLOUD["cloud-provider.ts (+node callers)<br/>Atomic SQL OCC, compact JSON, encrypted fail-closed"]
        WEIGHT["atms/invalidation.ts<br/>6-Component (36/22/20/10/7/5), Post-Order EE2,<br/>Mark-Stale, Provisional Projection, Nogoods (<=500)"]
        RET["candidate-retriever.ts, relational-linker.ts,<br/>decision-graph-tools.ts (O(N), IN-only)"]
    end

    AST & PROV & VAULT & ZOD --> DAG --> CLOUD & WEIGHT & RET
```

---

## 2. Source & Test Deliverables

| Wave / Task | File Path | Action | Verified Engineering Deliverable |
| :--- | :--- | :--- | :--- |
| **Wave 2.1 / 2.A1** | [`src/core/ast/heading-slicer.ts`](../../../../src/core/ast/heading-slicer.ts) | Modified | Exports `OWN_BODY_HASH_HEX_LENGTH = 32` and computes `HeadingNode.ownBodyHash` over normalized direct-body lines stopping before the first subsequent heading of any level while keeping `64`-char `contentHash` intact for `Diff3`. |
| **Wave 2.1 / 2.A1** | [`src/core/workspace/provider.ts`](../../../../src/core/workspace/provider.ts) | Modified | Re-exports canonical `DecisionLedgerDocument` (`v2.1.0`) from `@/core/agent/atms/dag`, adds `SectionReadResult.ownBodyHash`, adds `DecisionLedgerReadResult`, and updates `readDecisionLedger()` / `writeDecisionLedger()` signatures. |
| **Wave 2.1 / 2.A2** | [`src/lib/vault/ephemeral-memory-map.ts`](../../../../src/lib/vault/ephemeral-memory-map.ts) | Modified | Exports `redactVaultPlaintextsForState` (`"[REDACTED_VAULT_CONTEXT]"` across raw, trimmed, and JSON-escaped plaintexts `>= 4` chars) and adds `{ maxChars?: number }` truncation option to `resolveVaultRefJustInTime`. |
| **Wave 2.1 / 2.B** | [`src/core/agent/schemas/decision-schemas.ts`](../../../../src/core/agent/schemas/decision-schemas.ts) | Modified | Widens `QuestionQueueSchema` to `.max(12)`, adds `OverrideReasonEnum`, extends `ClarificationQuestionItemSchema` / `ClarificationResponseSchema` / `SearchEvidenceItemSchema` / `RelationalLinkPairInputSchema` / `RelationalAdjudicationItemSchema`, and adds `ScopedSemanticNogoodSchema`. |
| **Wave 2.2 / 2.C** | [`src/core/agent/atms/dag.ts`](../../../../src/core/agent/atms/dag.ts) | Modified | Implements `v2.1.0` `Elixent HTMS` types (`DecisionLifecycleStatus`, `PositiveJustification`, `AnchoredSectionTarget`, `ScopedSemanticNogood`, `ChangeWeightBreakdown`), `isDecisionNodeActive`, `isActiveStructuralEdge`, `normalizeProviderLedgerToV2`, `compactSupersededNodes`, `IN`-only default query helpers, and retires `loadProjectDecisionLedger` / `syncMasterLedgerToProjectStore` with zero `@/server/*` imports. |
| **Wave 2.3 / 2.D** | [`src/core/workspace/cloud-provider.ts`](../../../../src/core/workspace/cloud-provider.ts), [`src/core/agent/nodes/orchestrator-node.ts`](../../../../src/core/agent/nodes/orchestrator-node.ts), [`src/core/agent/nodes/resolution-and-ledger-nodes.ts`](../../../../src/core/agent/nodes/resolution-and-ledger-nodes.ts), [`src/core/agent/nodes/assumption-and-linker-nodes.ts`](../../../../src/core/agent/nodes/assumption-and-linker-nodes.ts) | Modified | Propagates `ownBodyHash` in `readSectionByHeading`; enforces `allowAIOnEncryptedFiles` on encrypted `readDecisionLedger`; enforces fail-closed `VaultAIAccessDeniedError`, compact `v2.1.0` JSON (`decisions` mirror stripped), and atomic SQL `OCC` (`WHERE ... eq(schema.files.version, expectedVersion)` + `.returning({ id })`, `DecisionLedgerConflictError`) in `writeDecisionLedger`; aligns `{ document: rawLedger }` unwrap, `lifecycleStatus: "IN"`, and `isExplicitUserOverrideRequest` pass-through. |
| **Wave 2.3 / 2.E1** | [`src/core/agent/atms/invalidation.ts`](../../../../src/core/agent/atms/invalidation.ts) | Modified | Implements `WEIGHT_HYPERPARAMS` (`36/22/20/10/7/5`), `computeDecisionChangeWeight`, `recomputeEffectiveWeightsPostOrder`, `computePermanentImpactTier`, non-destructive `Mark-Stale` `resolveATMSCascadeBFS`, `buildProvisionalLedgerProjection`, `ScopedSemanticNogood` (`isValidNogoodCandidate`, `upsertScopedSemanticNogood`, `selectCycleScopedNogoods`, `findViolatedActiveNogood`), `routeRelationalLinkConfidence` (`0.45 / 0.70`), and `evaluateAntiDominoGate` dual safety check. |
| **Wave 2.3 / 2.E2** | [`src/core/agent/atms/candidate-retriever.ts`](../../../../src/core/agent/atms/candidate-retriever.ts), [`src/core/agent/atms/relational-linker.ts`](../../../../src/core/agent/atms/relational-linker.ts), [`src/core/agent/tools/decision-graph-tools.ts`](../../../../src/core/agent/tools/decision-graph-tools.ts) | Modified | Implements single-pass $O(N)$ `retrieveCandidatePriorDecisionsBatch` (`DEFAULT_MAX_CANDIDATE_DECISIONS = 6`, `HeadingNode.breadcrumb` LCA depth, IDF Jaccard, `IN`-only default); populates candidate rationale/alternatives/sections and preserves `[0.45, 0.70)` / `>= 0.70` links in `relational-linker.ts`; defaults `includeInactive = false` in all 4 tools in `decision-graph-tools.ts`. |
| **Tests (1 New + 17 Updated)** | [`src/test/workspace/provider-contracts.test.ts`](../../../../src/test/workspace/provider-contracts.test.ts) (new), [`src/test/workspace/{ast-heading-slicer,multi-workspace-isolation}.test.ts`](../../../../src/test/workspace/ast-heading-slicer.test.ts), [`src/test/vault/ephemeral-memory-map.test.ts`](../../../../src/test/vault/ephemeral-memory-map.test.ts), [`src/test/agent/*`](../../../../src/test/agent/atms-dag-and-cascade.test.ts), [`src/test/workspace/multi-workspace-isolation.live.test.ts`](../../../../src/test/workspace/multi-workspace-isolation.live.test.ts) | Created / Modified | Adds 9 type/contract assertions in `provider-contracts.test.ts` and expands/aligns 16 unit suites + 1 live test definition (`166` unit suites / `3,402` unit tests passing; `+1` suite, `+54` net tests vs. `v0.29.0`). |

---

## 3. Living Documentation Synchronized

1. **[`docs/METRICS.json`](../../../METRICS.json) & `npm run docs:sync` Targets:** Updated `unitSuites` to `166` and `unitTests` to `3402` (retaining verified baselines `22` live suites / `101` live tests and `18` E2E specs / `20` E2E journeys), synchronizing [`README.md`](../../../../README.md), [`docs/README.md`](../../../README.md), [`docs/TECHNICAL_DEBT_REGISTER.md`](../../../TECHNICAL_DEBT_REGISTER.md), [`docs/reference/test-database-isolation.md`](../../../reference/test-database-isolation.md), [`docs/reference/ci-pipeline.md`](../../../reference/ci-pipeline.md), [`docs/architecture/sync/editor-sync-orchestration.md`](../../../architecture/sync/editor-sync-orchestration.md), and [`docs/architecture/sync/file-ownership-and-versioning.md`](../../../architecture/sync/file-ownership-and-versioning.md).
2. **[`docs/CHANGELOG.md`](../../../CHANGELOG.md):** Added `[0.31.0] - 2026-11-29` Phase 2 release notes.
3. **[`README.md`](../../../../README.md) & [`docs/README.md`](../../../README.md):** Updated Subsystems 12–15 (`ownBodyHash`, `redactVaultPlaintextsForState`, `writeDecisionLedger` SQL `OCC` `v2.1.0`, `Elixent HTMS`, `ScopedSemanticNogood`, 6-component Change Weight, and $O(N)$ retrieval), active plan index link to `ELIXENT_EXECUTION_PLAN.md`, `CHANGELOG.md` version range (`v0.31.0`), and Phase 2 closure link.
4. **[`docs/TECHNICAL_DEBT_REGISTER.md`](../../../TECHNICAL_DEBT_REGISTER.md):** Updated review header to `2026-11-29 (v0.31.0)`.
5. **[`docs/architecture/02_agent_orchestration_and_decision_engine.md`](../../../architecture/02_agent_orchestration_and_decision_engine.md) & [`03_workspace_ast_editor_and_vault_integration.md`](../../../architecture/03_workspace_ast_editor_and_vault_integration.md):** Synchronized `HeadingNode.ownBodyHash`, `SectionReadResult.ownBodyHash`, `DecisionLedgerReadResult`, `DecisionLedgerDocument v2.1.0`, `redactVaultPlaintextsForState`, `resolveVaultRefJustInTime({ maxChars })`, `Elixent HTMS`, `ScopedSemanticNogood`, 6-component Change Weight, and $O(N)$ retrieval contracts.
6. **[`ADR-012`](../../../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md), [`ADR-014`](../../../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](../../../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-018`](../../../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../../../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`SRS-01`](../../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-02`](../../../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md), & [`SRS-05`](../../../specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md):** Updated implementation statuses to reflect Phase 2 (`v0.31.0`) core completion while accurately retaining `(Planned / New)` scope markers for Phases 3–6 runtime wiring (`Runner v:2`, `SystemOneProvider`, `post_settlement_viability_gate_node`, `Node 7 1-shot Rebase`, `Node 2` lazy drift loop, and UI).

---

## 4. Verification Gate Evidence

| Gate / Command | Execution Scope | Observed Result |
| :--- | :--- | :--- |
| **`npx tsc --noEmit`** | Strict TypeScript compilation check | **PASS** (Exit `0` — `0` errors) |
| **`npm run build`** | Vite 6 SPA + Hono Node server bundle (`clientServerBoundaryGuardPlugin` active) | **PASS** (Exit `0` — clean production bundle) |
| **`npm run lint`** | ESLint 9 static analysis | **PASS** (Exit `0` — `0` errors, `1` pre-existing warning at `src/client/rpc-client.ts:18`) |
| **`npm run audit:ci`** | Production & full dependency vulnerability gate (`scripts/ci-audit.mjs`) | **PASS** (Exit `0` — `0` production vulnerabilities, `0` full-tree vulnerabilities) |
| **`npm run test:ci-gate`** | Deterministic CI gating matrix (`scripts/test-ci-gating.mjs`) | **PASS** (Exit `0` — `30/30` checks passed) |
| **`npm run test`** | Full Vitest unit & contract test suite (`vitest.config.mts`) | **PASS** (Exit `0` — `166` test files / `3,402` tests passing) |
| **`npm run docs:sync` & `npm run docs:check`** | Documentation test metrics SSOT synchronization (`scripts/sync-doc-metrics.mjs`) | **PASS** (Exit `0` — `166`/`3,402`, `22`/`101`, `18`/`20` 100% synced) |
| **`npm run lint:links`** | Repository-wide Markdown internal link integrity (`scripts/check-markdown-links.mjs`) | **PASS** (Exit `0` — `0` broken links) |

> **Live DB & E2E Baseline Note:** `npm run test:live` requires `.env.test.local` (`TEST_DATABASE_URL`, absent in the isolated worktree environment) and `npm run test:e2e` executes full-stack browser release verification in Phase 7 (`ELIXENT_EXECUTION_PLAN.md`); both retain their verified `v0.29.0` baselines (`22` live suites / `101` tests; `18` E2E specs / `20` journeys) in [`docs/METRICS.json`](../../../METRICS.json). `package.json` version remains at `0.29.0` per the documentation governance write boundary (`docs/**` + `README.md`).
