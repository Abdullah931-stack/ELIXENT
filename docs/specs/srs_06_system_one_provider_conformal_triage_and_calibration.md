# Software Requirements Specification (SRS-06): Unified `SystemOneProvider`, Dual-Space Conformal Risk Triage, Guarded HITL Queueing, and Offline Calibration Governance

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-SRS-06-SYSTEM1-CONFORMAL-CALIBRATION` |
| **Classification** | `SOFTWARE REQUIREMENTS SPECIFICATION (SUBSYSTEM 6 OF 6)` |
| **Governing ADRs** | [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md), [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) |
| **Companion ADRs & SRS** | [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md), [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md) · [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md), [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md), [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md), [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) |
| **Reference Baseline** | `Elixent v0.29.0` (`Vite 6 SPA + TanStack Router + Hono RPC`) |
| **Target Repository Scope** | `../../src/lib/jev/client.ts`, `../../src/lib/jev/conformal-classifier.ts`, `../../src/lib/jev/calibration-store.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/config/models.config.json`, `../../src/components/agent/hitl-question-card.tsx` |
| **Status** | `Phase 4 Core Implemented (v0.33.0 — SystemOneProvider, Dual-Space Conformal Triage & CalibrationStore v2 in src/lib/jev/{client,conformal-classifier,calibration-store}.ts; calibrationPriors Retired from models.config.json & derivation.ts); Phase 5 Node 2/4/5/6/6b Wiring & Clean-Cut Purge of @deprecated Facades Implemented (v0.34.0); Phase 6 Guarded HITLQuestionCard Pagination, Pruning & overrideReason UI Implemented (v0.35.0); Phase 7 SystemOneProvider, Dual-Space Conformal & Popperian 7-Gate Verification Harness Verified (v0.36.0)` |

---

## 1. Purpose, Scope & Architectural Traceability

This Software Requirements Specification (**SRS-06**) defines the implementation-grade TypeScript interfaces, Zod schemas, transport chunking protocols, conformal decision mathematics, guarded Human-in-the-Loop (`HITL`) queue contracts, offline calibration governance, and dual-layer drift monitoring for **Subsystem 6: `System 1` Provider Transport, Dual-Space Conformal Risk Triage, and Calibration Governance**. All planned extensions are explicitly tagged `*(Planned / New)*` and extend existing codebase modules in place without introducing parallel transport or classification pipelines.

### 1.1. Requirement Traceability Matrix

| Requirement Group | Governing ADR(s) | Target Source Modules | Core Engineering Objective |
| :--- | :--- | :--- | :--- |
| **`REQ-SYS1-01 .. 06`** | [`ADR-020`](../architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md), [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md) | `../../src/lib/jev/client.ts`, `../../src/config/models.config.json`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts` | Unify `System 1` transport under `SystemOneProvider` (optional `tier2ModelId?: string \| null`), add runtime Arabic/RTL routing (`google/gemini-decision-1`), enforce deterministic chunked batching (`<= 80` Qs nominal / `<= 25` Qs degraded via `Promise.allSettled`, `concurrency <= 3`), pack `$0`-output `Lazy Consumption` predicates (`10–11` Qs/decision in `Node 5`; `8` shared predicates in `Node 4` & `post_settlement_viability_gate_node`), normalize `evidence_grounding` `score / (K - 1)`, isolate mocks to `NODE_ENV === "test"`, and report multi-model usage to `withMeteredNodeGate`. |
| **`REQ-CONF-01 .. 07`** | [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md), [`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md), [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) | `../../src/lib/jev/conformal-classifier.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/components/agent/hitl-question-card.tsx` | Separate `[0, 1]^M` `triageIndependentNoul` (double-capped $\tau_{\text{out}} \le \tau_{\text{in}} \le 0.98$) from Simplex $\Delta^{M-1}$ `triageComparativeChoice` (Strict $Z$ check, uncapped Midpoint APS $u = 0.5, \lambda = 0$, `Day-1 Safe Default`), isolate permanent `impactTier` from transient `conformalRiskTier`, enforce all 4 Pass-1 epistemic safety gates + `ScopedSemanticNogood` hard veto + `Cross-Primitive Agreement`, synthesize post-adjudication rationales, fix `buildQuestionQueue` / `matchingAssumptions`, and emit non-destructive guarded HITL pruning metadata (`primaryOptionKeys` / `collapsedOptionKeys` with `"Show all options"`). |
| **`REQ-CAL-01 .. 06`** | [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md), [`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md) | `../../src/lib/jev/calibration-store.ts`, `../../src/config/models.config.json`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/components/agent/hitl-question-card.tsx` | Replace online `HITL`-only quantile learning (`n >= 20`) with offline paired calibration tables ($N_0 \ge 200$, $N_{0,\text{pass2}} \ge 200$, `>= 30%` Arabic/RTL, monotonic quantile ordering), enforce purified dual-layer `userId`-bound drift monitoring (`Global N=100` with `userId <= 5%` Sybil cap + `Local N=50` active at `n_user >= 20`), exclude `REQUIREMENT_PIVOT` and `GhostHunk`/`Ctrl+Z`, maintain `Anti-Ratchet` sliding-window decay, emit Silent Auxiliary Drift Telemetry alerts, and govern `Day-1 -> Day-60` rollout via 7 Popperian Falsification Gates. |

### 1.2. Inter-Subsystem Ownership Boundaries

To maintain strict Single Source of Truth (`SSOT`) boundaries across `SRS-01` through `SRS-06`, this specification consumes — and does not duplicate — the following contracts owned by sibling specifications:

- **[`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md):** Owns the 9 canonical nodes + `post_settlement_viability_gate_node` topology, `G-01..G-06` and `G-05` mixed-batch routing predicates ([`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md)), `Node 7` SSOT `isLoadBearing` persistence, and the 6-component Change Weight $W_{\text{base}}/W_{\text{eff}}$ & Anti-Domino Gate formulas ([`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)).
- **[`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md):** Owns client-side UI rendering of `HITLQuestionCard` (`../../src/components/agent/hitl-question-card.tsx`), pagination (`5` questions/page), the collapsed `"Show all options"` disclosure control, and `Two-Tier Undo` / `GhostHunk` mechanics ([`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md)).
- **[`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md):** Owns Redis Lua credit reservation/settlement scripts, `REDIS_KEYS` constant definitions (`../../src/lib/metering/constants.ts`), `ModelRegistryEntry` derivation math (`../../src/lib/metering/derivation.ts`), API key rotation, and `withMeteredNodeGate` internal settlement (`../../src/lib/metering/node-gate.ts`).
- **[`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md):** Owns `Elixent HTMS` 4-state lifecycles (`IN | STALE | OUT | SUPERSEDED`), `buildProvisionalLedgerProjection` (`../../src/core/agent/atms/invalidation.ts`), `ScopedSemanticNogood` schema/subsumption/vault redaction ([`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)), `SearchReportEvidence.evidenceKind` precedence (`section_body(3) > lexical_match(2) > heading_stub(1)`), and `HeadingNode.ownBodyHash` semantic drift detection ([`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md)).

---

## 2. Unified `SystemOneProvider`, Locale Routing, Chunked Batching & `Lazy Consumption` (`ADR-020`)

```mermaid
flowchart TD
    CALLERS["Callers: Node 4 (Relational Links) · Node 5 (Decision Scoring) · Post-Settlement Viability Gate"] --> LOCALE["Runtime Locale Detector (REQ-SYS1-02)<br/>Scan workspaceEvidence + prompts for /[\\u0600-\\u06FF]/<br/>Arabic/RTL -> default google/gemini-decision-1"]
    LOCALE --> GUARD["Token Budget Trimmer & Fail-Closed Guard (REQ-SYS1-03)<br/>Trim evidence to provider window (32K / 40K / 262K)<br/>Mock fallback ONLY if NODE_ENV === 'test'"]
    GUARD --> CHUNKER["Deterministic Batch Chunker (REQ-SYS1-04)<br/>Schema remains max(12) | Chunker cap: <= 80 Qs (<= 7 dec)<br/>Degraded cap (P95 > 500ms or ECE drift): <= 25 Qs (<= 2 dec)"]
    CHUNKER --> PACK["Lazy Consumption Predicate Packer (REQ-SYS1-05)<br/>Node 5: 10-11 Qs/dec (noul, choice, insufficient_evidence, scores)<br/>Node 4 / Post-Settlement: 8 shared-context predicates"]
    PACK --> POOL["Promise.allSettled Pool (concurrency <= 3)<br/>Pass-2 targetModelId = tier2ModelId ?? primaryModelId"]
    POOL -- "Fulfilled Chunk" --> NORM["Normalize evidence_grounding: clamp(raw / (K-1), 0, 1)<br/>Zero optimistic defaults (missing/NaN -> HITL)<br/>Aggregate primaryModelId + tier2ModelId usage"]
    POOL -- "Rejected / Malformed Chunk" --> FAIL["Chunk-Level Fail-Closed -> HITL<br/>(Sanitize JevApiError.responseBody;<br/>preserve fulfilled chunks)"]
    NORM --> GATE["withMeteredNodeGate (SRS-04)<br/>Record actualTotalCostMicro ($0 output classification)"]
```

### 2.1. `SystemOneProvider` Interfaces & Provider Registry Alignment (`REQ-SYS1-01`)

File: `../../src/lib/jev/client.ts` (supersedes legacy `TIER1_DEFAULT_MODEL`, `TIER2_THINKING_MODEL`, `evaluateDecisionBatch`, `evaluateRelationalLinksBatch`, `queryJevDecisionsApi`, and `generateMockEvaluation`, all of which were permanently purged in `v0.34.0`).

```typescript
export type SystemOneLocale = "ar" | "en" | "mixed";

export interface SystemOneProviderConfig {
  readonly primaryModelId: string;
  /** Optional Tier-2 model; Pass 2 resolves `targetModelId = tier2ModelId ?? primaryModelId`. */
  readonly tier2ModelId?: string | null;
  readonly locale?: SystemOneLocale;
  /** Nominal cap: 80 questions/request; auto-reducible to 25 under Gate #3 degradation. */
  readonly maxQuestionsPerRequest?: number;
  /** Maximum concurrent chunk requests; hard-capped at <= 3. */
  readonly maxConcurrency?: number;
  readonly requestTimeoutMs?: number; // Default 30_000
}

export interface SystemOneModelUsage {
  readonly modelId: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: 0; // Single-pass classification emits $0 output tokens
  readonly latencyMs: number;
  readonly questionCount: number;
}

export interface SystemOnePass1RawItem {
  readonly decisionId: string;
  readonly evaluatedByModelId: string;
  readonly locale: SystemOneLocale;
  readonly optionViabilityNoul: Readonly<Record<string, number>>; // Raw noul in [0, 1]
  readonly comparativeChoice: Readonly<Record<string, number>>; // Same-pass auxiliary choice
  readonly pAbstain: number; // From insufficient_evidence (noul) in [0, 1]
  readonly requiresUserPreference: number; // noul in [0, 1] (lazy-read on UNRESOLVED)
  readonly hasConflictingWorkspaceEvidence: number; // noul in [0, 1]
  readonly couplingLevel: number; // score on [0, 2] (K = 3)
  readonly couplingConfidence: number; // score.confidence in [0, 1]
  readonly rollbackCost: number; // score on [0, 2] (K = 3)
  readonly rollbackConfidence: number; // score.confidence in [0, 1]
  /** Normalized via clamp([0, 1], raw_score / (K - 1)) inside SystemOneProvider. */
  readonly evidenceGrounding: number;
  readonly evidenceGroundingConfidence: number; // score.confidence in [0, 1]
}

export interface SystemOneChunkFailure {
  readonly chunkIndex: number;
  readonly affectedIds: readonly string[];
  readonly reason:
    | "SYSTEM1_CHUNK_TRANSPORT_FAILURE"
    | "SYSTEM1_MALFORMED_RESPONSE"
    | "SYSTEM1_CREDENTIALS_UNCONFIGURED";
  readonly statusCode?: number;
  readonly sanitizedMessage: string;
}

export interface SystemOnePass1BatchResult {
  readonly succeeded: readonly SystemOnePass1RawItem[];
  readonly failedChunks: readonly SystemOneChunkFailure[];
  readonly usage: readonly SystemOneModelUsage[];
}

export interface SystemOnePass2ComparativeItem {
  readonly decisionId: string;
  readonly evaluatedByModelId: string;
  /** Raw choice probabilities over C_out U {"equally_viable_user_preference"}. */
  readonly rawChoiceProbabilities: Readonly<Record<string, number>>;
}

export interface SystemOnePass2BatchResult {
  readonly succeeded: readonly SystemOnePass2ComparativeItem[];
  readonly failedChunks: readonly SystemOneChunkFailure[];
  readonly usage: readonly SystemOneModelUsage[];
}

export interface SystemOnePredicateEvaluationResult {
  readonly pairOrDecisionId: string;
  readonly evaluatedByModelId: string;
  readonly relationType?: "INDEPENDENT" | "DEPENDS_ON" | "REOPENS_OR_OVERRIDES" | "REFINES";
  readonly relationConfidence?: number;
  readonly justification?: string;
  readonly isIrreconcilableContradiction?: number; // noul in [0, 1]
  readonly isHardPrerequisite?: number; // noul in [0, 1]
  readonly sectionEditInvalidatesDecision?: number; // noul in [0, 1]
  readonly isExplicitUserOverrideRequest?: number; // noul in [0, 1]
  readonly selectedOptionRemainsValid?: number; // noul in [0, 1]
  readonly optionSpaceRemainsViable?: number; // noul in [0, 1]
  /** Packed in `POST_SETTLEMENT_VIABILITY` (`insufficient_evidence` noul) for Path C abstention. */
  readonly pAbstain?: number; // noul in [0, 1]
}

export interface SystemOneProvider {
  readonly config: Readonly<SystemOneProviderConfig>;
  resolveEffectiveLocale(
    items: readonly GroundedDecisionEvaluationRequestItem[],
    workspaceEvidence?: readonly GroundedWorkspaceEvidence[],
  ): SystemOneLocale;
  getActiveMaxQuestionsPerRequest(): number;
  setEmpiricalEceDegraded(degraded: boolean): void;
  evaluateDecisionsPass1(
    items: readonly GroundedDecisionEvaluationRequestItem[],
    options?: { readonly abortSignal?: AbortSignal },
  ): Promise<SystemOnePass1BatchResult>;
  evaluateComparativePass2(
    items: ReadonlyArray<{
      readonly item: GroundedDecisionEvaluationRequestItem;
      readonly candidateOptionKeys: readonly string[]; // C_out (before appending equally_viable_user_preference)
    }>,
    options?: { readonly abortSignal?: AbortSignal },
  ): Promise<SystemOnePass2BatchResult>;
  evaluateSharedContextPredicates(
    request: {
      readonly mode: "NODE4_RELATIONAL" | "POST_SETTLEMENT_VIABILITY" | "DRIFT_CHECK";
      readonly pairs?: readonly RelationalLinkPairInput[];
      readonly viabilityTargets?: ReadonlyArray<{
        readonly decisionId: string;
        readonly selectedOptionKey: string;
        readonly optionKeys: readonly string[];
        readonly updatedParentContext: string;
      }>;
      readonly driftTargets?: ReadonlyArray<{
        readonly decisionId: string;
        readonly previousExcerptHash: string;
        readonly currentExcerpt: string;
      }>;
      readonly sharedWorkspaceEvidence?: readonly GroundedWorkspaceEvidence[];
    },
    options?: { readonly abortSignal?: AbortSignal },
  ): Promise<{
    readonly results: readonly SystemOnePredicateEvaluationResult[];
    readonly failedChunks: readonly SystemOneChunkFailure[];
    readonly usage: readonly SystemOneModelUsage[];
  }>;
}
```

#### Provider Profile & `../../src/config/models.config.json` Alignment Contract

The registry entries consumed by `SystemOneProvider` (and billed via [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md), which widens `ModelRegistryEntry.creditsPer1kCacheRead` to `number | null`) MUST align to the following profiles:

| Model ID (`models.config.json`) | Context Window | Registry Execution Mode & Rate Alignment | Role & Operational Constraints |
| :--- | :---: | :--- | :--- |
| **`google/gemini-decision-1`** *(Planned / New)* | `262,144` tokens (`256K`) | `SINGLE_PASS_DECISION`, `V: 0`, `$0.10/1M` input, `creditsPer1kCacheRead: null`, `creditsPer1kOutput: 0` | Primary near-term default and mandatory default for Arabic/RTL workspaces (`noul` $\in [0.01, 0.99]$). Published vendor benchmark: `150–250 ms` typical latency, `ECE = 0.0250` up to `100` questions. Lacks `Context Caching`, `Batch API`, and EU data residency. |
| **`fastino/glide`** (`GLiDE-27B v1.2`) | `40,000` tokens (`40K`) | Update from `DISCRETE_THINKING` (`V: 85`, `creditsPer1kInput: 0.25`, `creditsPer1kOutput: 0.80`) to `SINGLE_PASS_DECISION`, `V: 0`, `$0.15/1M`-aligned `creditsPer1kInput`, `creditsPer1kOutput: 0` | Optional `tier2ModelId` for English comparative escalation. Published evaluation benchmark: `92.9–112 ms` typical latency, `ECE = 2.0–2.1%`. |
| **`typesafe/jev-1.13` / `1.14`** | `32,000` state (`64K` total) | `SINGLE_PASS_DECISION`, `V: 0`, align `creditsPer1kInput` from `0.15` to match `$0.042/1M` vendor rate, `creditsPer1kOutput: 0` | Interim `English-first` provider (`70–500 ms` published vendor benchmark). Omits `confidence` on `noul` and exhibits `Cross-Primitive Jaggedness` vs. `choice`. |
| **Fine-Tuned Open Models** *(Planned / New)* | Host-dependent | `SINGLE_PASS_DECISION`, `V: 0`, fixed hosting cost, `creditsPer1kOutput: 0` | Long-term strategic target (`< 150 ms` projected latency target) behind the identical `SystemOneProvider` interface. |

- **Cold-Start Tier-2 Deadlock Prevention:** Whenever `config.tier2ModelId` is omitted or `null`, `evaluateComparativePass2` MUST execute on `targetModelId = config.primaryModelId` over $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$. No caller may throw or stall awaiting a separate Tier-2 model.

### 2.2. Runtime Arabic / RTL Locale-Aware Default Routing (`REQ-SYS1-02`) *(Planned / New)*

File: `../../src/lib/jev/client.ts`

1. **Detection Rule:** Before constructing chunk payloads, `SystemOneProvider.resolveEffectiveLocale` scans `questionPrompt`, option `neutralSummary` / `technicalConstraints`, `governingPriorDecisions`, and dereferenced `workspaceEvidence[].excerpt` (in RAM after `resolveVaultRefJustInTime`) against the Arabic Unicode block regex `/[\u0600-\u06FF]/`.
2. **Routing Precedence:**
   - If `config.locale` is explicitly `"ar"` or `"mixed"`, OR `/[\u0600-\u06FF]/` matches any inspected text, `effectiveLocale` resolves to `"ar"` (or `"mixed"` if Latin technical text co-occurs with Arabic script).
   - When `effectiveLocale === "ar" || effectiveLocale === "mixed"`, `SystemOneProvider` MUST route by default to `"google/gemini-decision-1"` instead of `English-first` models (`typesafe/jev-1.13` / `1.14`), unless an explicit caller override specifies a model verified under [`ADR-022`](../architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) Gate #6 (`|\Delta \hat{q}| \le 0.05` or dedicated `Per-Model, Per-Locale` calibration tables).
3. **Calibration Table Coordination:** `effectiveLocale` is passed to `calibrationStore.getOfflineQuantiles(modelId, effectiveLocale)` (`§4.1`) so models partitioned under Gate #6 select the exact `ar` vs. `en` quantile partition (carrying all three `tiers` plus `qHatApsCond` and `enablePass2StrictAutoApproval`).

### 2.3. Token-Budget Trimming, Production Fail-Closed Guards & Error Sanitization (`REQ-SYS1-03`) *(Planned / New)*

File: `../../src/lib/jev/client.ts`

1. **Provider Context-Window Trimming:**
   - Before serializing a chunk payload, `trimEvidenceToProviderBudget(evidence, providerContextTokens, reservedPromptTokens)` deterministically truncates `workspaceEvidence` excerpts to stay within the active provider's context ceiling (`32K` for `typesafe/jev-*`, `40K` for `fastino/glide`, `262K` for `google/gemini-decision-1`).
   - Trimming sorts evidence items by `evidenceKind` priority (`section_body(3) > lexical_match(2) > heading_stub(1)`, [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md)) and trims lowest-priority / longest excerpts first, never dropping `governingPriorDecisions` or candidate `NeutralDecisionOptionInput` descriptors.
2. **Strict `NODE_ENV === "test"` Mock Isolation:**
   - Deterministic offline mock/fallback paths inside `SystemOneProvider` (and retired legacy helpers `generateMockEvaluation` / `evaluateRelationalLinksBatch`, purged in `v0.34.0`) MUST NEVER run outside `process.env.NODE_ENV === "test"`.
   - When provider credentials (`JEV_API_KEY` / provider-specific API key) are missing in any non-test environment (`NODE_ENV !== "test"`), `SystemOneProvider` MUST NOT synthesize mock probabilities or `0.95` relational links; instead, every affected chunk returns `reason: "SYSTEM1_CREDENTIALS_UNCONFIGURED"` and fails closed to `HITL`.
3. **Zero Optimistic Defaults Invariant:**
   - The legacy default fallbacks in `queryJevDecisionsApi` (`../../src/lib/jev/client.ts:202–205`: `evidenceGrounding ?? 0.8`, `couplingLevel ?? 0.5`, `rollbackCost ?? 0.5`) are permanently removed.
   - Any response item missing a required numeric field (`optionViabilityNoul[k]`, `pAbstain`, `couplingLevel`, `rollbackCost`, `evidenceGrounding`), containing `NaN` / non-finite values, or emitting out-of-domain values (e.g., `couplingLevel` outside `[0, 2]` or `noul` outside `[0, 1]`) MUST be excluded from `succeeded` and recorded in `failedChunks` (`reason: "SYSTEM1_MALFORMED_RESPONSE"`), forcing that decision to fail closed to `HITL`.
4. **Sanitized `JevApiError.responseBody`:**
   - `JevApiError` (`../../src/lib/jev/client.ts:68–77`) MUST pass raw HTTP error bodies through `sanitizeProviderErrorBody(rawBody)` prior to assignment or logging:
     - Redact `Authorization`, `Bearer <token>`, `x-api-key`, and API key patterns;
     - Pass stringified error bodies through `redactVaultPlaintextsForState` (`../../src/lib/vault/ephemeral-memory-map.ts`, [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md));
     - Truncate to `<= 1,024` characters so upstream error dumps never leak secrets or bloat logs.

### 2.4. Batch Schema Preservation & Deterministic Chunker Contract (`REQ-SYS1-04`) *(Planned / New)*

Files: `../../src/core/agent/schemas/decision-schemas.ts` & `../../src/lib/jev/client.ts`

1. **Batch Schema Capacity Preserved at `max(12)`:**
   - `createCanonicalDecisionBatchSchema` (`../../src/core/agent/schemas/decision-schemas.ts:194–199`) MUST remain `items: z.array(itemSchema).min(1).max(12)`, matching `QuestionQueueSchema.max(12)` (`§3.5`). Turns extracting `8–12` assumptions pass Zod validation cleanly without upstream truncation.
2. **Deterministic Chunker Caps (`<= 80` Nominal / `<= 25` Degraded):**
   - `SystemOneProvider` computes `questionsPerDecision = item.options.length + 7` (`10` for $M = 3$, `11` for $M = 4$):
     - **Nominal Cap (`maxQuestionsPerRequest = 80`):** Enforces **`<= 7` decisions per request** in `Node 5` (`7 × 11 = 77 <= 80`; an `8..12`-decision batch deterministically partitions into ordered chunks such as `[7, 5]`).
     - **Degraded Cap (`maxQuestionsPerRequest = 25`):** Automatically activated via `SystemOneProvider`'s Gate #3 runtime monitor whenever rolling request latency exceeds **`P95 > 500 ms`** or empirical **`ECE`** degrades past `40` questions/request. Enforces **`<= 2` decisions per request** in `Node 5` (`2 × 11 = 22 <= 25`).
     - **`Node 4` Relational Batching:** `RelationalLinkPairInputSchema` pairs (bounded by `maxCandidatesPerAssumption = 6` per [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)) pack up to `5` relational/gate predicates per pair and are chunked under the identical `<= 80` nominal / `<= 25` degraded question budget.
3. **Bounded `Promise.allSettled` Concurrency & Chunk-Level Fault Isolation:**
   - Chunks execute via a bounded worker pool wrapping **`Promise.allSettled`** with **`maxConcurrency = Math.min(3, config.maxConcurrency ?? 3)`**.
   - If chunk $j$ rejects (timeout, HTTP `5xx`, abort, or malformed schema), ONLY the decisions/pairs belonging to chunk $j$ are recorded in `failedChunks` and fail closed to `HITL` (`status: "UNRESOLVED"`, `reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE"`). All fulfilled chunks retain their evaluated results in original deterministic order. In `Node 4` (`linkAssumptionsToPriorDecisionsWithUsage` in `../../src/core/agent/atms/relational-linker.ts`), any non-empty `failedChunks` array throws `JevApiError` fail-closed so partial relational-chunk failures cannot omit dependency or cycle-guard edges.

### 2.5. Single-Pass `$0`-Output `Lazy Consumption` Predicate Contracts (`REQ-SYS1-05`) *(Planned / New)*

#### A. `Node 5` (`jev_conformal_scorer_node`) — `10–11` Questions per Decision

Every decision item packed into `evaluateDecisionsPass1` emits the following single-pass `$0`-output questions over one shared tokenization of `workspaceEvidence` and `governingPriorDecisions`:

| # | Question Key / Template | Primitive | Output Domain | Read / `Lazy Consumption` Semantics |
| :---: | :--- | :---: | :---: | :--- |
| **1..M** | `option_k_viable` ($M \in \{3, 4\}$) | `noul` $\times M$ | $[0, 1]^M$ | Always read by `triageIndependentNoul`; shared context tokenized `1x` instead of $M\times$. |
| **M+1** | `comparative_winner` | `choice` $\times 1$ | $\Delta^{M-1}$ | Always packed (`~0.5%` marginal input tokens); read for `Cross-Primitive Agreement` (`Noul` winner == `Choice` winner), ignored programmatically on epistemic vacuum. |
| **M+2** | `insufficient_evidence` | `noul` $\times 1$ | $p_{\text{abstain}} \in [0, 1]$ | Always read; feeds `ADR-021` Pass-1 vacuum (`p_abstain >= 0.25`) & joint grounding (`(1 - p_abstain) * g_eff < 0.50`) and `ADR-010` (`p("insufficient_evidence") >= 0.25`). |
| **M+3** | `requires_user_preference` | `noul` $\times 1$ | $[0, 1]$ | **Lazy-read ONLY on `UNRESOLVED`** to distinguish `TRIGGER_SEARCH_LOOP` (missing facts) from `ESCALATE_HITL_PREFERENCE` (subjective architectural preference). |
| **M+4** | `has_conflicting_workspace_evidence` | `noul` $\times 1$ | $[0, 1]$ | Read in Pass-1 safety gates; blocks `APPROVE_DIRECT` when `>= 0.65`. |
| **M+5** | `coupling_level` | `score` ($K = 3$) | $[0, 2]$ + `confidence` | Always read; drives $R_{\text{struct}}$, `impactTier`, $W_{\text{structural}}^*$, and `< 0.65` uncertainty escalation. |
| **M+6** | `rollback_cost` | `score` ($K = 3$) | $[0, 2]$ + `confidence` | Always read; drives $R_{\text{struct}}$, `impactTier`, $W_{\text{structural}}^*$, and `< 0.65` uncertainty escalation. |
| **M+7** | `evidence_grounding` | `score` ($K$-level, e.g., $K = 5$ on `[0, 4]`) | Normalized $g(x) \in [0, 1]$ + `confidence` | **Adapter Normalization Invariant:** Because `google/gemini-decision-1` `score` primitives emit `[0, K - 1]`, `SystemOneProvider` MUST normalize `evidence_grounding` via $g(x) = \text{clamp}_{[0, 1]}(\text{raw\_score} / (K - 1))$ before returning `SystemOnePass1RawItem`. |

```typescript
export function normalizeScoreToUnitInterval(
  rawScore: number,
  rubricLevelsK: number,
): number {
  if (!Number.isFinite(rawScore) || !Number.isInteger(rubricLevelsK) || rubricLevelsK < 2) {
    return Number.NaN; // Triggers fail-closed SYSTEM1_MALFORMED_RESPONSE (zero optimistic defaults)
  }
  const normalized = rawScore / (rubricLevelsK - 1);
  return Math.max(0, Math.min(1, normalized));
}
```

#### B. `Node 4` & `post_settlement_viability_gate_node` — `8` Shared-Context Predicate Evaluators

| # | Predicate Key | Primitive | Caller Node | `Lazy Consumption` Read Condition |
| :---: | :--- | :---: | :--- | :--- |
| **1** | `relation_type` | `choice` | `Node 4` | Always read for every `RelationalLinkPairInputSchema` pair (`INDEPENDENT \| DEPENDS_ON \| REOPENS_OR_OVERRIDES \| REFINES` + `confidence`). |
| **2** | `is_irreconcilable_contradiction` | `noul` | `Node 4` | Read ONLY on conflicting decisions or `REOPENS_OR_OVERRIDES` (feeds [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) `confidence >= 0.90` nogood admission in [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md)); ignored on `INDEPENDENT`. |
| **3** | `is_hard_prerequisite` | `noul` | `Node 4` | Read ONLY on `DEPENDS_ON` or `REFINES` to classify `edgeStrength` (`HARD_PREREQUISITE` vs. `SOFT_ALIGNMENT` for [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) `EE2`); ignored on `INDEPENDENT`. |
| **4** | `section_edit_invalidates_decision` | `noul` | Post-`Node 2` Drift Guard (`Node 2` exit) | Appended and read ONLY at `Node 2` exit for any inspected governed section (open or closed file) whose `HeadingNode.ownBodyHash` changed ([`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md), [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §4.4). |
| **5** | `is_explicit_user_override_request` | `noul` | `Node 4` | Read ONLY on `REOPENS_OR_OVERRIDES` as the dual safety check alongside `a_new.intentType` in the Anti-Domino Gate ([`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)). |
| **6** | `selected_option_remains_valid` | `noul` | `post_settlement_viability_gate_node` | Appended ONLY for ready `STALE` children (`revalidation_wave_depth < 4`); `>= 0.85` satisfies first `SEMANTIC_EARLY_CUTOFF` condition ([`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md), [`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)). |
| **7** | `option_space_remains_viable` | `noul` | `post_settlement_viability_gate_node` | Appended alongside #6 in `post_settlement_viability_gate_node`; `>= 0.80` preserves options, `< 0.80` triggers `REGENERATE_OPTION_SPACE` (`<= 1`/decision). |
| **8** | `insufficient_evidence` | `noul` | `post_settlement_viability_gate_node` | Appended alongside #6–#7 in `POST_SETTLEMENT_VIABILITY` mode (`pAbstain`); `>= 0.25` triggers `REGENERATE_OPTION_SPACE` (`SRS-01` §3.1(7)). |

### 2.6. Metering Hookup to `withMeteredNodeGate` (`REQ-SYS1-06`) *(Planned / New)*

Files: `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/lib/metering/node-gate.ts` (consuming Lua reservation/settlement from [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md)).

1. **Metered Node Coverage:** All three `SystemOneProvider` callers — `conflictAndWeightGateNode` (`Node 4`), `jevConformalScorerNode` (`Node 5`), and `post_settlement_viability_gate_node` — MUST be wrapped in `withMeteredNodeGate`.
2. **Pessimistic Input & Step-Attempt Binding:**
   - `pessimisticInputTokens` callback passed to `withMeteredNodeGate` MUST include serialized `state.search_report` and active `state.master_ledger` context tokens in addition to `user_request.prompt` and `messages`.
   - `stepAttempt` MUST bind to `ctx.currentStepIndex` (`../../src/core/agent/engine/runner.ts`) so multi-wave re-entries into `Node 5` or `post_settlement_viability_gate_node` within a single turn generate distinct idempotency `stepKey` receipts (`SRS-04`).
3. **Multi-Model `actualTotalCostMicro` Aggregation:**
   - When a single node invocation executes Pass 1 on `primaryModelId` and Pass 2 (or `Node 4` `0.45..0.70` ambiguity escalation) on `tier2ModelId`, the node aggregates `usage: SystemOneModelUsage[]` across all chunks and models and computes:
     ```typescript
     export function computeSystemOneMultiModelCostMicro(
       usages: readonly SystemOneModelUsage[],
     ): bigint {
       let totalMicro = BigInt(0);
       for (const u of usages) {
         const entry = getModelRegistryEntry(u.modelId);
         const hasCacheRead = u.cachedInputTokens > 0 && entry.creditsPer1kCacheRead !== null;
         const uncachedInput = hasCacheRead
           ? Math.max(0, u.inputTokens - u.cachedInputTokens)
           : u.inputTokens;
         totalMicro += tokensToMicroCredits(uncachedInput, entry.creditsPer1kInput);
         if (hasCacheRead) {
           totalMicro += tokensToMicroCredits(u.cachedInputTokens, entry.creditsPer1kCacheRead!);
         }
         // creditsPer1kOutput === 0 for SINGLE_PASS_DECISION
       }
       return totalMicro;
     }
     ```
   - The node returns both `actualTotalCostMicro` and summed `usage` (`inputTokens`, `cachedInputTokens`, `outputTokens: 0`, `reasoningTokens: 0`) on `NodeExecutionResult` so `withMeteredNodeGate` settles `actualTotalCostMicro` directly and persists accurate token counters in `settlementPayload` (`SRS-04` §3.3–3.4).

---

## 3. Dual-Space Conformal Triage, Risk-Tier Isolation, Safety Gates & Guarded HITL Queueing (`ADR-021` & `ADR-013`)

```mermaid
flowchart TD
    IN["Pass-1 Raw Item + ProvisionalLedgerProjection + state.nogoods + CalibrationTable + delta_eff"] --> RISK["Compute W_context (baseTotal) & R_struct<br/>Permanent impactTier vs. Transient conformalRiskTier<br/>(+1 tier if score.confidence < 0.65; STRICT_05 if isReopened)"]
    RISK --> P1["Pass 1: triageIndependentNoul ([0, 1]^M)<br/>Clamp p_k in [0, 1] (NO 1 - p_abstain division)<br/>Double-Capped tau_out <= tau_in <= 0.98"]
    P1 --> GATES{"Pass-1 Safety & Nogood Gates"}

    GATES -- "bodyEvidenceCount === 0 => g_eff = min(g, 0.45)<br/>Vacuum / Joint Grounding < 0.50" --> VAC{"ATMS_STALE_RESCORE<br/>& not regenerated?"}
    VAC -- "Yes" --> REGEN["REGENERATE_OPTION_SPACE (Node 3, <= 1/dec)"]
    VAC -- "No & searchLoop < 3" --> SEARCH["TRIGGER_SEARCH_LOOP (Node 2, G05_VACUUM)"]
    VAC -- "Otherwise" --> HITL_V["ESCALATE_HITL_VACUUM (Node 6)"]

    GATES -- "ACTIVE ScopedSemanticNogood Match" --> HITL_N["ESCALATE_HITL_NOGOOD (Node 6)<br/>Blocks APPROVE_DIRECT & APPROVE_CONSERVATIVE"]
    GATES -- "Overconfidence (p_1 > 0.90 & g_eff < 0.65)<br/>OR Workspace Conflict >= 0.65" --> HITL_C["Escalate to Node 6 (HITL)<br/>(Block APPROVE_DIRECT)"]

    GATES -- "All Safety Gates Pass" --> R1{"|C_in| == |C_out| == 1 AND<br/>m >= 0.20 AND Noul == Choice?"}
    R1 -- "Yes" --> DIR1["APPROVED_DIRECT<br/>(SYSTEM1_PRIMARY_DIRECT)"]
    R1 -- "No: RELAXED_20 & !isReopened &<br/>1 <= |C_out| <= 2 & m >= 0.15" --> CONS["APPROVED_CONSERVATIVE<br/>(SYSTEM1_CONSERVATIVE, isLoadBearing=false)"]
    R1 -- "No: p_1 >= 0.30" --> P2["Pass 2: triageComparativeChoice (Simplex)<br/>Strict Z Check + Midpoint APS (u=0.5, lambda=0, cap 1.0)"]

    P2 -- "Z <= 1e-6 | NaN | |Z - 1| > 0.15" --> HITL_Z["Fail-Closed -> HITL (SIMPLEX_NORMALIZATION_VIOLATION)"]
    P2 -- "Valid Z" --> P2_GATE{"STRICT_05 Day-1 Safe Default<br/>(enablePass2StrictAutoApproval?)"}
    P2_GATE -- "Unlocked STRICT_05 (m_comp >= 0.30 + delta_eff)<br/>OR MODERATE_10 (m_comp >= 0.18 + 0.5*delta_eff)<br/>& |C_choice| == 1 & p_pref < 0.15" --> DIR2["APPROVED_DIRECT<br/>(SYSTEM1_ESCALATED_DIRECT or SYSTEM1_PRIMARY_DIRECT)"]
    P2_GATE -- "Day-1 false OR Criteria Unmet" --> PRUNE{"Guarded HITL Pruning Metadata:<br/>|C_out| >= 2?"}

    PRUNE -- "Yes (|C_out| >= 2)" --> HITL_P["primaryOptionKeys = C_out<br/>collapsedOptionKeys = rest ('Show all options' in SRS-03)"]
    PRUNE -- "No (|C_out| <= 1)" --> HITL_ALL["Display All 3-4 Options Directly<br/>(candidateBadgeOptionKeys = C_out)"]
```

### 3.1. Dual-Space Conformal Classifier Interfaces & Pass-1 `triageIndependentNoul` (`REQ-CONF-01`) *(Planned / New)*

File: `../../src/lib/jev/conformal-classifier.ts` (supersedes single-space `LAC` `classifyDecisionConformalAPS` with two type-distinct pure `< 1 ms` functions).

```typescript
import type {
  DecisionGraphNode,
  DecisionProvenance,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import { findViolatedActiveNogood } from "@/core/agent/atms/invalidation";

export type { DecisionProvenance }; // Canonical SSOT in src/core/agent/atms/dag.ts (ADR-014 §2.1):
// "SYSTEM1_PRIMARY_DIRECT" | "SYSTEM1_ESCALATED_DIRECT" | "SYSTEM1_CONSERVATIVE" | "USER_EXPLICIT_HITL"
// (legacy "SYSTEM1_DIRECT_APS" / "SYSTEM2_ESCALATED_APS" normalized in normalizeProviderLedgerToV2)

export type ConformalRiskTier = "STRICT_05" | "MODERATE_10" | "RELAXED_20";

export type TriageAction =
  | "APPROVE_DIRECT"
  | "APPROVE_CONSERVATIVE"
  | "ESCALATE_PASS2_COMPARATIVE"
  | "TRIGGER_SEARCH_LOOP"
  | "REGENERATE_OPTION_SPACE"
  | "ESCALATE_HITL_VACUUM"
  | "ESCALATE_HITL_NOGOOD"
  | "ESCALATE_HITL_CONFLICT"
  | "ESCALATE_HITL_OVERCONFIDENCE"
  | "ESCALATE_HITL_PREFERENCE"
  | "ESCALATE_HITL_AMBIGUOUS";

export interface Pass1QuantileConfig {
  readonly qHatPlus: number; // Offline (1 - alpha_out) quantile of s+ = 1 - p_k (y_k = 1)
  readonly qHatMinus: number; // Offline (1 - alpha_in) quantile of s- = p_k (y_k = 0)
  readonly tauInMin: number; // Calibrated floor in [tau_out_base, 0.98]
}

export interface NoulTriageInput {
  readonly decisionId: string;
  readonly options: readonly NeutralDecisionOptionInput[];
  readonly optionViabilityNoul: Readonly<Record<string, number>>; // [0, 1]^M
  readonly comparativeChoice?: Readonly<Record<string, number>>; // Same-pass auxiliary choice
  readonly pAbstain: number; // From insufficient_evidence (noul)
  readonly requiresUserPreference: number;
  readonly hasConflictingWorkspaceEvidence: number;
  readonly couplingLevel: number; // [0, 2]
  readonly couplingConfidence: number; // [0, 1]
  readonly rollbackCost: number; // [0, 2]
  readonly rollbackConfidence: number; // [0, 1]
  readonly normalizedEvidenceGrounding: number; // g(x) in [0, 1]
  readonly bodyEvidenceCount: number; // Count of evidenceItems with evidenceKind !== "heading_stub"
  readonly wContextBaseTotal: number; // From ProvisionalLedgerProjection[p].changeWeight.baseTotal
  readonly isReopenedDecision: boolean; // Day-1: master_ledger[id]?.lifecycleStatus === "STALE"
  readonly revalidationOrigin?: "ATMS_STALE_RESCORE" | "NEW_ASSUMPTION";
  readonly alreadyRegeneratedInTurn: boolean;
  readonly canTriggerSearchLoop: boolean; // search_loop_count < 3 && deterministic search criteria
  readonly permissionMode: AgentPermissionMode;
  readonly activeNogoods: readonly ScopedSemanticNogood[];
  /** Pure RAM projection from buildProvisionalLedgerProjection (SRS-05 §2.5); passed to findViolatedActiveNogood. */
  readonly provisionalLedger: Readonly<Record<string, DecisionGraphNode>>;
  readonly quantilesByTier: Readonly<Record<ConformalRiskTier, Pass1QuantileConfig>>;
  readonly deltaEff: number; // Clamped in [0, 0.12] from CalibrationStore
  readonly crossPrimitiveJaggednessDowngraded?: boolean; // True when Gate #2 (> 25%) triggered
}

export interface NoulTriageResult {
  readonly decisionId: string;
  readonly action: TriageAction;
  readonly status: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE" | "UNRESOLVED";
  readonly provenance: DecisionProvenance | null;
  readonly impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL";
  readonly isLoadBearingProvisional: boolean; // Node 7 persists authoritative SSOT
  readonly conformalRiskTier: ConformalRiskTier;
  readonly structuralRiskIndex: number; // R_struct in [0, 2]
  readonly effectiveGrounding: number; // g_eff in [0, 1]
  readonly tauOut: number; // Double-capped in [0.30, 0.98]
  readonly tauIn: number; // Double-capped in [tauOut, 0.98]
  readonly predictionSetOut: readonly string[]; // C_out
  readonly predictionSetIn: readonly string[]; // C_in (guaranteed subset of C_out)
  readonly selectedOptionKey: string | null;
  readonly runnerUpOptionKey: string | null;
  readonly dominanceMargin: number; // p_(1) - p_(2)
  readonly clampedProbabilities: Readonly<Record<string, number>>;
  readonly requiresTier2Escalation?: boolean; // Set true when Gate #2 jaggedness escalates disagreeing winners to Pass 2 / Tier 2
  readonly vetoedByNogoodId?: string; // Matches SRS-05 §3.4 findViolatedActiveNogood contract
  readonly reason?: string;
}
```

#### Pass-1 Mathematical Invariants (`triageIndependentNoul`)

1. **Independent Marginal Clamping (Zero `1 - p_abstain` Division):**
   $$p_k = \text{clamp}_{[0, 1]}\!\big(p_{\text{noul}}(a_k \mid x)\big)$$
   Dividing independent `noul` marginals by $1 - p_{\text{abstain}}$ is strictly prohibited (prevents $p_k > 1.0$ overflow and negative nonconformity scores).
2. **Constants & Bounds:**
   - `TAU_FLOOR = 0.30`
   - `TAU_ABSTAIN = 0.25`
   - `MIN_EVIDENCE_GROUNDING = 0.50`
   - `TAU_UPPER_CAP = 0.98`
   - `PERMISSION_MODE_OFFSETS = { safe: +0.02, semi_auto: 0.0, full_auto: -0.02 }`
3. **Double-Capped Post-Offset Thresholds:**
   $$\tau_{\text{out}}^{\text{base}} = \max\!\left(0.30,\; 1 - \hat{q}^+_{1-\alpha_{\text{out}}}\right), \qquad \tau_{\text{in}}^{\text{base}} = \max\!\left(\tau_{\text{out}}^{\text{base}},\; \hat{q}^-_{1-\alpha_{\text{in}}},\; \tau_{\text{in,min}}\right)$$
   $$\tau_{\text{out}} = \min\!\left(0.98,\; \max\!\left(0.30,\; \tau_{\text{out}}^{\text{base}} - \delta_{\text{eff}}\right)\right)$$
   $$\tau_{\text{in}} = \min\!\left(0.98,\; \max\!\left(\tau_{\text{out}},\; \tau_{\text{in}}^{\text{base}} + \delta_{\text{eff}} + \delta_{\text{mode}}\right)\right)$$
   $$\mathcal{C}_{\text{out}}(x) = \{a_k : p_k \ge \tau_{\text{out}}\}, \qquad \mathcal{C}_{\text{in}}(x) = \{a_k : p_k > \tau_{\text{in}}\}$$
4. **Algebraic Containment Guarantee:** Because $0.30 \le \tau_{\text{out}} \le \tau_{\text{in}} \le 0.98$ holds unconditionally across all $\tau_{\text{out}}^{\text{base}}, \tau_{\text{in}}^{\text{base}}, \delta_{\text{eff}} \in [0, 0.12]$, and $\delta_{\text{mode}} \in \{-0.02, 0, +0.02\}$, the inclusion $\mathcal{C}_{\text{in}}(x) \subseteq \mathcal{C}_{\text{out}}(x)$ holds with **`0` violations** even for sharp models ($\tau_{\text{out}}^{\text{base}} = 0.99$) operating in `full_auto` mode.

### 3.2. Pass-2 Comparative Triage (`triageComparativeChoice`), Strict Simplex $Z$ Check & `Day-1 Safe Default` (`REQ-CONF-02`) *(Planned / New)*

File: `../../src/lib/jev/conformal-classifier.ts`

```typescript
export const EQUALLY_VIABLE_PREFERENCE_KEY = "equally_viable_user_preference" as const;

export interface ComparativeChoiceTriageInput {
  readonly decisionId: string;
  readonly evaluatedByModelId: string;
  readonly wasEscalatedToTier2: boolean;
  readonly conformalRiskTier: ConformalRiskTier;
  readonly candidateOptionKeys: readonly string[]; // C_out
  readonly rawChoiceProbabilities: Readonly<Record<string, number>>; // Over C_out U {EQUALLY_VIABLE_PREFERENCE_KEY}
  readonly qHatApsCond: number; // Conditional Pass-2 quantile calibrated on N_0,pass2 >= 200
  readonly deltaEff: number; // Clamped in [0, 0.12]
  readonly enablePass2StrictAutoApproval: boolean; // Day-1 Safe Default: false
  readonly activeNogoods: readonly ScopedSemanticNogood[];
  readonly provisionalLedger: Readonly<Record<string, DecisionGraphNode>>;
}

export interface ComparativeChoiceTriageResult {
  readonly decisionId: string;
  readonly status: "APPROVED_DIRECT" | "UNRESOLVED";
  readonly provenance: "SYSTEM1_PRIMARY_DIRECT" | "SYSTEM1_ESCALATED_DIRECT" | null;
  readonly selectedOptionKey: string | null;
  readonly runnerUpOptionKey: string | null;
  readonly comparativeMargin: number; // p_tilde_(1) - p_tilde_(2)
  readonly simplexSumZ: number;
  readonly predictionSetChoice: readonly string[]; // C_choice
  readonly normalizedProbabilities: Readonly<Record<string, number>>;
  readonly vetoedByNogoodId?: string;
  readonly reason?:
    | "SIMPLEX_NORMALIZATION_VIOLATION"
    | "ESCALATE_HITL_NOGOOD"
    | "STRICT_05_DAY1_SAFE_DEFAULT"
    | "PASS2_TIER_NOT_AUTO_APPROVABLE"
    | "EQUALLY_VIABLE_USER_PREFERENCE"
    | "PASS2_MULTI_OPTION_SET"
    | "PASS2_MARGIN_UNMET";
}
```

#### Pass-2 Execution Rules (`triageComparativeChoice`)

1. **Eligibility:** Executed ONLY for Pass-1 unresolved items with $p_{(1)} \ge 0.30$, $|\mathcal{C}_{\text{out}}| \ge 1$, and all Pass-1 epistemic safety & nogood gates satisfied. Evaluates $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$ on `targetModelId = config.tier2ModelId ?? config.primaryModelId`.
2. **Strict Simplex $Z$ Validation (Fail-Closed):**
   $$Z = \sum_{k \in \mathcal{C}_{\text{out}} \cup \{\text{pref}\}} \max(0, p_k)$$
   If `Number.isNaN(Z) || Z <= 1e-6 || Math.abs(Z - 1) > 0.15`, return `status: "UNRESOLVED"`, `reason: "SIMPLEX_NORMALIZATION_VIOLATION"`, immediately failing closed to `HITL`. Otherwise normalize $\tilde{p}_k = \max(0, p_k) / Z$.
3. **Uncapped Deterministic Midpoint APS ($u = 0.5, \lambda = 0$, natural cap `1.0`):**
   Sort candidates descending by $\tilde{p}_{(1)} \ge \tilde{p}_{(2)} \ge \dots$ (breaking exact ties deterministically by lexicographical `optionKey` order for [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) replay safety):
   $$E_{\text{APS}}(x, a_{(r)}) = \sum_{j=1}^{r-1} \tilde{p}_{(j)} + 0.5 \cdot \tilde{p}_{(r)} \in [0, 1]$$
   $$\mathcal{C}_{\text{choice}}(x) = \{a_{(1)}\} \cup \left\{a_{(r)} : E_{\text{APS}}(x, a_{(r)}) \le \min\!\left(1.0,\; \hat{q}_{\text{APS}}^{\text{cond}} + 0.8 \cdot \delta_{\text{eff}}\right)\right\}$$
   - No artificial `0.995` quantile cap is applied (natural upper cap `1.0` preserves empirical coverage; in modeled synthetic Monte Carlo validation at `N_cal = 2,000, N_test = 10,000, α = 0.05`, natural cap `1.0` preserved `94.93%–95.03%` modeled coverage vs. `83.42%–89.89%` under `0.995`-capped `RAPS`).
4. **`Day-1 Safe Default`, `RELAXED_20` Fail-Closed, Nogood Guard & Auto-Approval Margin Criteria:**
   - **Defense-in-Depth Nogood Guard:** Before permitting any Pass-2 auto-approval, invoke `findViolatedActiveNogood(decisionId, a_(1), activeNogoods, provisionalLedger)` (`../../src/core/agent/atms/invalidation.ts`, [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §3.4). If non-null, fail closed immediately with `status: "UNRESOLVED"`, `reason: "ESCALATE_HITL_NOGOOD"`, `vetoedByNogoodId: nogood.nogoodId`.
   - **`Day-1 Safe Default` (`STRICT_05`):** Default configuration sets `enablePass2StrictAutoApproval = false`. When `conformalRiskTier === "STRICT_05"` and `enablePass2StrictAutoApproval === false`, Pass 2 returns `status: "UNRESOLVED"` (`reason: "STRICT_05_DAY1_SAFE_DEFAULT"`) and uses the Pass-2 ordering solely to rank/prune `HITL` cards.
   - **`RELAXED_20` Spillover Branch:** If a `RELAXED_20` decision spills into Pass 2 (e.g., $|\mathcal{C}_{\text{out}}| > 2$ or Pass-1 margin $m < 0.15$), `triageComparativeChoice` MUST fail closed to `status: "UNRESOLVED"` (`reason: "PASS2_TIER_NOT_AUTO_APPROVABLE"`) and use Pass-2 ordering strictly for `HITL` card ranking/pruning, matching [`ADR-021`](../architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md) §2.3 (Pass-2 auto-approval is restricted strictly to `MODERATE_10` and Gate-#1-unlocked `STRICT_05`).
   - **Auto-Approval (`status: "APPROVED_DIRECT"`):** Permitted if and only if:
     - `findViolatedActiveNogood` returns `null`,
     - $a_{(1)} \ne \text{"equally\_viable\_user\_preference"}$,
     - $\tilde{p}(\text{"equally\_viable\_user\_preference"}) < 0.15$,
     - $|\mathcal{C}_{\text{choice}}(x)| = 1$, and
     - $m_{\text{comp}} = \tilde{p}_{(1)} - \tilde{p}_{(2)}$ satisfies:
       $$m_{\text{comp}} \ge \begin{cases} 0.30 + \delta_{\text{eff}} & \text{if } \text{conformalRiskTier} = \text{STRICT\_05} \;\land\; \text{enablePass2StrictAutoApproval} = \text{true} \\ 0.18 + 0.5 \cdot \delta_{\text{eff}} & \text{if } \text{conformalRiskTier} = \text{MODERATE\_10} \end{cases}$$
   - **Provenance Assignment:** `wasEscalatedToTier2 ? "SYSTEM1_ESCALATED_DIRECT" : "SYSTEM1_PRIMARY_DIRECT"`.

### 3.3. Risk-Tier Isolation & `ProvisionalLedgerProjection` Context (`REQ-CONF-03`) *(Planned / New)*

Files: `../../src/core/agent/nodes/jev-scoring-nodes.ts` & `../../src/lib/jev/conformal-classifier.ts`

1. **Parent Context Weight ($W_{\text{context}}$) from `ProvisionalLedgerProjection`:**
   - `rawJevConformalScorerNode` constructs `projected = buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions, state.ledger_edges, new Set(state.cutoff_surviving_ids))` ([`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md)) and reads **`baseTotal`** ($W_{\text{base}}$, strictly never `effectiveTotal` and never `state.governing_constraints`):
     $$W_{\text{context}} = \max\!\Big(\{0\} \cup \big\{\text{projected}[p].\text{changeWeight?.baseTotal} : p \in \text{dependsOnDecisionIds} \;\land\; \text{projected}[p].\text{lifecycleStatus} = \text{"IN"}\big\}\Big)$$
2. **Intrinsic Structural Risk ($R_{\text{struct}}$) & Permanent `impactTier`:**
   $$R_{\text{struct}}(C, R, W_{\text{context}}) = \min\!\left(2,\; \max\!\left(C,\; R,\; \frac{C + R}{1.8}\right) + 0.25 \cdot \frac{W_{\text{context}}}{100}\right)$$
   $$\text{impactTier} = (R_{\text{struct}} \ge 1.5) \;?\; \text{"CORE\_ARCHITECTURAL"} : \text{"PERIPHERAL"}$$
   - `Node 5` sets provisional `isLoadBearing = (impactTier === "CORE_ARCHITECTURAL")`.
   - `Node 7` (`ledger_commit_node`) persists the authoritative SSOT value `isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")` ([`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md)).
3. **Transient `conformalRiskTier` (Scoped Strictly to `Node 5`):**
   - Base tier assignment:
     - `STRICT_05`: $R_{\text{struct}} \ge 1.5 \lor \text{isReopenedDecision}$ (`APPROVE_CONSERVATIVE` is strictly prohibited).
     - `MODERATE_10`: $1.0 \le R_{\text{struct}} < 1.5$.
     - `RELAXED_20`: $R_{\text{struct}} < 1.0$.
   - **Score Uncertainty Escalation (`+1` Tier):** If `couplingConfidence < 0.65 || rollbackConfidence < 0.65`, escalate `conformalRiskTier` by `+1` (`RELAXED_20 -> MODERATE_10`, `MODERATE_10 -> STRICT_05`). Transient escalations **MUST NEVER** mutate permanent `impactTier` or `isLoadBearing`.
   - **Intentional `Day-1` `isReopenedDecision` Scope & Gate #7 Lever:**
     - On `Day-1`, `isReopenedDecision = (state.master_ledger[decisionId]?.lifecycleStatus === "STALE")` intentionally applies transient `STRICT_05` to both directly reopened parent decisions and cutoff-failed `STALE` dependent children re-queued via `ATMS_STALE_RESCORE` (unaffected children are filtered beforehand by `SEMANTIC_EARLY_CUTOFF`, and permanent `impactTier` remains unaffected).
     - Splitting `isDirectReopenedParent` vs. `isCascadeStaleChild` is designated as an explicit fallback lever under Gate #7 (`§4.5`) if `Joint HITL Rate` exceeds `30%–35%`.
4. **Scored Decision Telemetry Propagation:** Each entry written to `state.scored_decisions` by `Node 5` MUST persist `couplingLevel`, `rollbackCost`, `evidenceGrounding`, `predictionSetOut`, `predictionSetIn`, `evaluatedByModelId`, `conformalRiskTier`, `impactTier`, `isLoadBearing`, `provenance`, and `dominanceMargin` for downstream `Node 6` (`hitl-nodes.ts`) and `Node 7` (`resolution-and-ledger-nodes.ts`).

### 3.4. Pass-1 Epistemic Safety Gates, `ScopedSemanticNogood` Hard Veto & `Cross-Primitive Agreement` (`REQ-CONF-04`) *(Planned / New)*

Before evaluating Pass-1 approval rules, `triageIndependentNoul` enforces four epistemic safety gates plus `Cross-Primitive Agreement` in deterministic order:

1. **Body-Level Evidence Grounding Cap:**
   - Compute `bodyEvidenceCount` as the count of `state.search_report.evidenceItems` where `evidenceKind !== "heading_stub"` (`section_body` or `lexical_match`, [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md)).
   - If `bodyEvidenceCount === 0`, cap effective grounding:
     $$g_{\text{eff}} = \min\!\big(g(x),\; 0.45\big)$$
     Otherwise $g_{\text{eff}} = g(x)$.
2. **Vacuum / Joint Grounding Gate:**
   - Triggered if ANY holds:
     $$p_{(1)} < 0.30 \;\lor\; p_{\text{abstain}} \ge 0.25 \;\lor\; g_{\text{eff}} < 0.50 \;\lor\; (1 - p_{\text{abstain}}) \cdot g_{\text{eff}} < 0.50$$
   - Pass 2 (`Choice`) is bypassed programmatically:
     - If `revalidationOrigin === "ATMS_STALE_RESCORE"` and `!alreadyRegeneratedInTurn` $\rightarrow$ `REGENERATE_OPTION_SPACE` (`Node 3`, `<= 1`/decision); if already regenerated $\rightarrow$ `ESCALATE_HITL_VACUUM`.
     - Else lazy-read `requiresUserPreference`: if `requiresUserPreference >= 0.65` $\rightarrow$ **`ESCALATE_HITL_PREFERENCE`** (`Node 6`, skipping unnecessary search loops when the gap is subjective architectural preference rather than missing workspace facts).
     - Else if `canTriggerSearchLoop` (`search_loop_count < 3` and `hitStepCeiling || hasUnreadAffectedSection || deltaEvidenceCount > 0`) $\rightarrow$ `TRIGGER_SEARCH_LOOP` (`Node 2`, `searchLoopOrigin = "G05_VACUUM"`); else $\rightarrow$ `ESCALATE_HITL_VACUUM`.
3. **`ScopedSemanticNogood` Deterministic Hard Veto ([`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) §3.4):**
   - Delegate directly to the canonical pure helper `findViolatedActiveNogood(decisionId, candidateOptionKey, activeNogoods, provisionalLedger)` in `../../src/core/agent/atms/invalidation.ts` (zero parallel nogood matching logic).
   - Check $a_{(1)}$ **and every option $a_k \in \mathcal{C}_{\text{out}}$** in deterministic descending probability order. If **any** candidate in $\{a_{(1)}\} \cup \mathcal{C}_{\text{out}}$ returns a non-null `ACTIVE` nogood, **block BOTH `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE` (and block Pass-2 auto-approval escalation)** and emit **`ESCALATE_HITL_NOGOOD`** (`Node 6`, setting `vetoedByNogoodId: nogood.nogoodId`) unless the nogood has transitioned to `RESOLVED_BY_BRIDGE` or `OVERRIDDEN_BY_HITL`. (As defense-in-depth, `triageComparativeChoice` also invokes `findViolatedActiveNogood` on the Pass-2 winner per `§3.2`.)
4. **Overconfidence Alarm & Workspace Conflict Gate:**
   - **Overconfidence Alarm:** If $p_{(1)} > 0.90 \land g_{\text{eff}} < 0.65$ $\rightarrow$ block `APPROVE_DIRECT`, emit `ESCALATE_HITL_OVERCONFIDENCE` (`Node 6`).
   - **Workspace Conflict:** If `hasConflictingWorkspaceEvidence >= 0.65` $\rightarrow$ block `APPROVE_DIRECT`, emit `ESCALATE_HITL_CONFLICT` (`Node 6`), with vault-redacted `activeNogoodPrinciples` injected into `GoverningPriorDecisionContext` ([`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md)).
5. **Pass-1 Approval Rules, `Cross-Primitive Agreement`, & `UNRESOLVED` Routing:**
   - **`APPROVE_DIRECT` (`provenance = "SYSTEM1_PRIMARY_DIRECT"`):** Requires all safety/nogood gates passed, $|\mathcal{C}_{\text{in}}| = |\mathcal{C}_{\text{out}}| = 1$, $(p_{(1)} - p_{(2)} \ge 0.20)$, AND `Noul` top winner == same-pass auxiliary `Choice` top winner.
     - **`Jaggedness > 25%` Downgrade (Gate #2):** If empirical `Noul` vs. `Choice` disagreement on clear decisions exceeds `25%` for a model, `crossPrimitiveJaggednessDowngraded = true` downgrades the hard `AND` agreement requirement to a `tier2ModelId` escalation trigger (when `tier2ModelId` is configured) or Pass-2 comparative-only evaluation.
   - **`APPROVE_CONSERVATIVE` (`provenance = "SYSTEM1_CONSERVATIVE"`, `isLoadBearing = false`):** Permitted ONLY when `conformalRiskTier === "RELAXED_20"` $\land \neg\text{isReopenedDecision} \land 1 \le |\mathcal{C}_{\text{out}}| \le 2 \land (p_{(1)} - p_{(2)} \ge 0.15) \land$ all safety and nogood gates pass.
   - **Pass-2 Escalation vs. Direct `HITL` Escalation (`ESCALATE_HITL_PREFERENCE` / `ESCALATE_HITL_AMBIGUOUS`):**
     - If all safety gates pass, $p_{(1)} \ge 0.30$, and $|\mathcal{C}_{\text{out}}| \ge 1$ $\rightarrow$ emit `ESCALATE_PASS2_COMPARATIVE` into `triageComparativeChoice`. When `triageComparativeChoice` returns `UNRESOLVED`: map `EQUALLY_VIABLE_USER_PREFERENCE` $\rightarrow$ `ESCALATE_HITL_PREFERENCE`, `ESCALATE_HITL_NOGOOD` $\rightarrow$ `ESCALATE_HITL_NOGOOD`, and all other Pass-2 unresolved reasons (`STRICT_05_DAY1_SAFE_DEFAULT`, `PASS2_TIER_NOT_AUTO_APPROVABLE`, `PASS2_MULTI_OPTION_SET`, `PASS2_MARGIN_UNMET`, `SIMPLEX_NORMALIZATION_VIOLATION`) $\rightarrow$ **`ESCALATE_HITL_AMBIGUOUS`** (routing to `Node 6` with guarded pruning metadata).
     - If all safety gates pass and $p_{(1)} \ge 0.30$ yet $|\mathcal{C}_{\text{out}}| = 0$ (i.e., $0.30 \le p_{(1)} < \tau_{\text{out}}$): lazy-read `requiresUserPreference` (`>= 0.65` $\rightarrow$ `ESCALATE_HITL_PREFERENCE`), else emit **`ESCALATE_HITL_AMBIGUOUS`** directly to `Node 6` (bypassing Pass 2 over an empty $\mathcal{C}_{\text{out}}$).

### 3.5. Post-Adjudication Rationale Synthesis & Epistemic Neutrality (`REQ-CONF-05`)

Files: `../../src/lib/jev/client.ts` & `../../src/core/agent/nodes/jev-scoring-nodes.ts` ([`ADR-013`](../architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md))

1. **Strict Pre-Scoring Neutrality (`RESCORE_EXISTING_OPTIONS` Included):**
   - Options submitted to `SystemOneProvider` MUST strictly conform to `NeutralOptionSchema` (`optionKey`, `neutralSummary <= 220`, `technicalConstraints`) with zero `rationaleAndPremises`.
   - When `post_settlement_viability_gate_node` re-enqueues a `STALE` child via `RESCORE_EXISTING_OPTIONS` ([`ADR-017`](../architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), `Node 5` MUST copy `neutralOptions` from `C.evaluatedAlternatives` while stripping `rationaleAndPremises` prior to rescoring.
   - The fallback option synthesis branch in `buildNeutralOptionsForAssumption` (`../../src/core/agent/nodes/jev-scoring-nodes.ts:64–80`) MUST be restricted strictly to `process.env.NODE_ENV === "test"` (aligned with `Node 3` Fail-Closed framing in [`ADR-010`](../architecture/adrs/adr_010_replay_safe_node_boundary_topology.md)).
2. **Post-Adjudication Synthesis & Vault Redaction:**
   - `synthesizePostAdjudicationRationales` (`../../src/lib/jev/client.ts:484–584`) runs strictly *after* Pass-1 / Pass-2 triage concludes, citing winning `neutralSummary`, `technicalConstraints`, `(fileId, headingSlug)` evidence locations, `governingPriorDecisions`, and dual-space conformal metrics (`conformalRiskTier`, `dominanceMargin`, `effectiveGrounding`, `provenance`).
   - Synthesized `selectionRationale` MUST pass `redactVaultPlaintextsForState` (`../../src/lib/vault/ephemeral-memory-map.ts`, [`SRS-02`](./srs_02_multi_workspace_isolation_and_zk_vault_governance.md)) before returning in `stateDelta` to prevent `CheckpointVaultLeakError`.

### 3.6. Guarded HITL Queue Aggregation, `matchingAssumptions` Fix & Non-Destructive Pruning Metadata (`REQ-CONF-06 .. 07`) *(Planned / New)*

Files: `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/core/agent/reducers.ts`, and `../../src/components/agent/hitl-question-card.tsx` (UI rendering delegated to [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md)).

1. **`buildQuestionQueue` Multi-Source Merge Without Early Return (`REQ-CONF-06`):**
   - `buildQuestionQueue` (`../../src/core/agent/nodes/hitl-nodes.ts:113–175`) MUST remove the early return `if (state.question_queue && state.question_queue.questions.length > 0) return state.question_queue;`.
   - Instead, it MUST deterministically merge and deduplicate by `questionId` across all three sources in priority order:
     1. Pre-populated Anti-Domino / Node 4 escalation questions from `state.question_queue?.questions ?? []` (each carrying merged `conflictingAssumptionIds: string[]` per [`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)),
     2. Unresolved decisions from `state.unresolved_ledger ?? []`, and
     3. Unapproved `DELETE_FILE` entries from `unapprovedDeletions` (`safe`/`semi_auto` modes).
   - Output queue length is bounded by **`QuestionQueueSchema.max(12)`** (widened from `.max(5)` in `../../src/core/agent/schemas/decision-schemas.ts:134` to match `createCanonicalDecisionBatchSchema.max(12)`), with client pagination (`5` questions/page) handled by `HITLQuestionCard` ([`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md)).
2. **`matchingAssumptions` Resolution Fix (`REQ-CONF-06`):**
   - In `hitlClarificationNode` (`../../src/core/agent/nodes/hitl-nodes.ts:348–354`), when handling `antidomino_<priorId>` resumptions (`confirm_override` or `preserve_prior`), `matchingAssumptions` MUST NOT rely solely on `a.candidateDecisionIds?.includes(priorId)`:
     ```typescript
     const queueItem = state.question_queue?.questions.find(
       (q) => q.questionId === answer.questionId,
     );
     const explicitConflictIds = new Set(queueItem?.conflictingAssumptionIds ?? []);
     const matchingAssumptions = updatedAssumptions.filter(
       (a) =>
         explicitConflictIds.has(a.assumptionId) ||
         (Array.isArray(a.candidateDecisionIds) &&
           a.candidateDecisionIds.includes(priorId)) ||
         a.dependsOn?.includes(priorId),
     );
     ```
3. **Non-Destructive Guarded HITL Option Pruning & `ClarificationResponseSchema` Extensions (`REQ-CONF-07`):**
   - In `../../src/core/agent/schemas/decision-schemas.ts`:
     ```typescript
     export const OverrideReasonEnum = z.enum([
       "MODEL_ASSESSMENT_ERROR",
       "REQUIREMENT_PIVOT",
     ]);
     export type OverrideReason = z.infer<typeof OverrideReasonEnum>;

     export const ClarificationQuestionItemSchema = z.object({
       questionId: z.string(),
       topicSlug: z.string(),
       questionPrompt: z.string(),
       /** Always preserves all 3-4 options (or 2 for binary Anti-Domino/Delete), satisfying min(2). */
       options: z.array(CanonicalOptionSchema).min(2).max(4),
       contextExplanation: z.string().max(400).optional(),
       /** Guarded pruning metadata (ADR-021 §2.6): populated with C_out when |C_out| >= 2. */
       primaryOptionKeys: z.array(z.string()).min(2).max(4).optional(),
       /** Outside-C_out options retained behind collapsed "Show all options" disclosure in SRS-03. */
       collapsedOptionKeys: z.array(z.string()).max(2).optional(),
       /** Highlights C_out member(s) with a Candidate badge when |C_out| <= 1 (all 3-4 shown). */
       candidateBadgeOptionKeys: z.array(z.string()).max(1).optional(),
       /** Merged Node 4 assumption IDs conflicting with priorId on antidomino_* cards. */
       conflictingAssumptionIds: z.array(z.string()).optional(),
       /** Signals UI to render the optional overrideReason selector (default REQUIREMENT_PIVOT). */
       isOverridePrompt: z.boolean().optional(),
     });

     export const QuestionQueueSchema = z.object({
       questions: z.array(ClarificationQuestionItemSchema).min(1).max(12),
     });

     export const ClarificationResponseSchema = z.object({
       answers: z.array(
         z.object({
           questionId: z.string(),
           selectedOptionKey: z.string(),
           customNotes: z.string().max(500).optional(),
           /** Defaults to "REQUIREMENT_PIVOT" so untagged overrides never pollute drift windows. */
           overrideReason: OverrideReasonEnum.optional().default("REQUIREMENT_PIVOT"),
         }),
       ),
     });
     ```
   - **Type Synchronization in `../../src/core/agent/reducers.ts` (`ClarifyingQuestionBatch`):**
     - `ClarifyingQuestionBatch` (`../../src/core/agent/reducers.ts:98–111`, re-exported by `../../src/core/agent/state.ts:45` and imported by `hitl-nodes.ts` and `hitl-question-card.tsx`) MUST either directly alias `QuestionQueue` from `../../src/core/agent/schemas/decision-schemas.ts` (`export type ClarifyingQuestionBatch = QuestionQueue;`) or mirror all five new optional fields (`primaryOptionKeys`, `collapsedOptionKeys`, `candidateBadgeOptionKeys`, `conflictingAssumptionIds`, `isOverridePrompt`) so `queueItem?.conflictingAssumptionIds` and guarded pruning props type-check cleanly across server and client code.
   - **Non-Destructive Pruning Rules (`buildQuestionQueue`):**
     - **When $|\mathcal{C}_{\text{out}}| \ge 2$:** Set `primaryOptionKeys = [...C_out]` and `collapsedOptionKeys = allKeys.filter((k) => !C_out.includes(k))`, while keeping all original options inside `options` (`min(2).max(4)`). `HITLQuestionCard` ([`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md)) renders `primaryOptionKeys` directly (achieving a modeled `3.67 -> 2.49` / `-32%` primary option reduction in synthetic Monte Carlo evaluation) and exposes `collapsedOptionKeys` behind a collapsed `"Show all options"` control so $\mathcal{C}_{\text{out}}$ misses remain observable across all escalated decisions.
     - **When $|\mathcal{C}_{\text{out}}| \le 1$:** Omit `primaryOptionKeys` / `collapsedOptionKeys` and set `candidateBadgeOptionKeys = [...C_out]`, rendering all `3–4` options directly with a `Candidate` badge on any $\mathcal{C}_{\text{out}}$ member (`0` violations of `ClarificationQuestionItemSchema.min(2)`).

---

## 4. Offline Paired Calibration, Dual-Layer `userId` Drift Monitoring, Silent Telemetry & 7 Popperian Gates (`ADR-022`)

```mermaid
flowchart TD
    OFF["Offline Paired Calibration Pipeline (REQ-CAL-01)<br/>Pass 1: N_0 >= 200 (>= 30% Arabic/RTL; N_0=400 if Gate #5)<br/>Pass 2 Conditional: N_0,pass2 >= 200 on C_out U {equally_viable}"] --> MONO["Startup Monotonicity & Gate #6 Parity Check<br/>Assert qHat(STRICT_05) >= qHat(MODERATE_10) >= qHat(RELAXED_20)<br/>|Delta q_hat| > 0.05 -> Per-Model, Per-Locale Split"]
    MONO --> STORE["CalibrationStore (src/lib/jev/calibration-store.ts)"]

    HITL["Node 6 HITL Resumption (REQ-CAL-02)<br/>ClarificationResponseSchema (overrideReason default: REQUIREMENT_PIVOT)<br/>Server-side C_out miss check (incl. 'Show all options' selections)<br/>GhostHunk / Ctrl+Z strictly excluded"] --> PURIFY{"Purified Signal Filter"}

    PURIFY -- "Confirmed C_out Miss OR<br/>overrideReason === MODEL_ASSESSMENT_ERROR" --> GLOBAL["Global Drift Layer (N = 100)<br/>calibration:drift:global:modelId<br/>Sybil Cap: max 5 events per userId (<= 5%)"]
    PURIFY -- "Confirmed C_out Miss OR<br/>overrideReason === MODEL_ASSESSMENT_ERROR" --> LOCAL["Local User Drift Layer (N = 50)<br/>calibration:drift:user:modelId:userId<br/>Activates at n_user >= 20; 0 cross-user contagion"]
    PURIFY -- "Clean In-C_out HITL Resolution" --> DECAY["Record isError: false -> Anti-Ratchet Decay<br/>Evicts stale failures from N=100 & N=50 windows"]
    PURIFY -- "REQUIREMENT_PIVOT" --> AUX["Silent Auxiliary Drift Telemetry (REQ-CAL-04)<br/>Rolling out-of-C_out rate + UNRESOLVED spike<br/>Emit ModelRecalibrationAlert ONLY (0 auto-tightening)"]

    GLOBAL --> DELTA["delta_eff = min(0.12, max(delta_global, delta_user))"]
    LOCAL --> DELTA
    DECAY --> GLOBAL & LOCAL
    DELTA --> STORE
    STORE --> NODE5["Node 5 Conformal Triage (Section 3)<br/>Governed by Popperian Gates #1..#7 (Day-1 -> Day-60)"]
```

### 4.1. Offline Paired Calibration Tables & Monotonic Quantile Ordering (`REQ-CAL-01`) *(Planned / New)*

Files: `../../src/config/models.config.json` & `../../src/lib/jev/calibration-store.ts`

1. **Retirement of Online `HITL`-Only Quantile Estimation:**
   - The legacy `MIN_EMPIRICAL_WINDOW_SIZE = 20` online empirical quantile computation (`calibration:window:<modelId>` in `../../src/lib/jev/calibration-store.ts:24,137–154`) is **retired** because conditioning quantile estimation solely on `HITL`-escalated items violates exchangeability (producing `12.41%–18.02%` modeled core error in synthetic Monte Carlo simulations, and `7.77%` modeled core error at `N_cal = 25`).
2. **Offline Calibration Schema (`models.config.json`, `derivation.ts` & `calibration-store.ts`):**
   ```typescript
   // Canonical type definitions live in `src/lib/metering/derivation.ts` (`SRS-04` §2.1)
   // and are re-exported by `src/lib/jev/calibration-store.ts` so Phase 1 -> Phase 4
   // compiles cleanly without circular/inverted dependencies:
   export type {
     OfflineTierQuantileEntry,
     LocaleCalibrationPartition,
     ModelOfflineCalibrationTable,
   } from "@/lib/metering/derivation";

   // Exact shape in `src/lib/metering/derivation.ts`:
   export interface OfflineTierQuantileEntry {
     readonly qHatPlus: number; // (1 - alpha_out) quantile of s+ = 1 - p_k (y_k = 1)
     readonly qHatMinus: number; // (1 - alpha_in) quantile of s- = p_k (y_k = 0)
     readonly tauInMin: number; // Calibrated floor in [max(0.30, 1 - qHatPlus), 0.98]
   }

   export interface LocaleCalibrationPartition {
     readonly sampleSizePass1: number; // >= 200 (or >= 400 if Gate #5 triggered)
     readonly arabicShareRatio: number; // >= 0.30 on unified tables
     readonly sampleSizePass2: number; // >= 200 required before Gate #1 unlock
     readonly tiers: Readonly<Record<ConformalRiskTier, OfflineTierQuantileEntry>>;
     readonly qHatApsCond: number; // Conditional Pass-2 Midpoint APS quantile in [0, 1]
     readonly enablePass2StrictAutoApproval: boolean; // Day-1 Safe Default: false
     readonly calibratedAt: string; // ISO-8601
   }

   export interface ModelOfflineCalibrationTable {
     readonly modelId: string;
     readonly unified: LocaleCalibrationPartition;
     /** Populated when Gate #6 detects |Delta q_hat+| > 0.05 or |Delta q_hat-| > 0.05. */
     readonly localePartitions?: {
       readonly en: LocaleCalibrationPartition;
       readonly ar: LocaleCalibrationPartition;
     };
     readonly crossPrimitiveJaggednessDowngraded?: boolean; // Gate #2 flag
   }
   ```
3. **Mandatory Calibration Floor & Stratification:**
   - Every registered `SINGLE_PASS_DECISION` model MUST ship an offline paired calibration table built on **$N_0 \ge 200$** exchangeable labeled decisions with **`>= 30%` Arabic/RTL workspace stratification** (`arabicShareRatio >= 0.30`), raised to **$N_0 = 400$** if bootstrap variance exceeds `±0.05` (Gate #5).
   - Conditional Pass-2 quantile $\hat{q}_{\text{APS}}^{\text{cond}}$ MUST be calibrated on **$N_{0,\text{pass2}} \ge 200$** real Pass-1 escalated decisions evaluated over $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$ (`>= 30%` Arabic/RTL).
4. **Monotonic Quantile Ordering Validation & `models.config.json` / `ModelRegistryEntry` Mapping (Fixes Legacy `qHatCore05 < qHatPeriph20` Inversion):**
   - In `../../src/config/models.config.json` and `ModelRegistryEntry` (`../../src/lib/metering/derivation.ts`, coordinated with [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md)), `readonly offlineCalibration?: ModelOfflineCalibrationTable | null;` is the sole calibration schema on all `SINGLE_PASS_DECISION` models (`calibrationPriors` was retired cleanly in Phase 4 `v0.33.0`).
   - `validateOfflineCalibrationTable(table)` MUST execute at module initialization / load time and throw a fail-closed configuration error if monotonic ordering is violated:
     - `tiers.STRICT_05.qHatPlus >= tiers.MODERATE_10.qHatPlus >= tiers.RELAXED_20.qHatPlus`
     - `tiers.STRICT_05.qHatMinus >= tiers.MODERATE_10.qHatMinus >= tiers.RELAXED_20.qHatMinus`
     - `0 <= qHatApsCond <= 1.0`
   - Any legacy static prior entry exhibiting `qHatCore05 < qHatPeriph20` (e.g., `0.08 < 0.22` in `../../src/config/models.config.json:28`) MUST be replaced with verified monotonic offline quantiles before enabling automated triage.
5. **`CalibrationStore` Public Interface (`../../src/lib/jev/calibration-store.ts`):**
   ```typescript
   export interface EffectiveDriftDeltaResult {
     readonly deltaGlobal: number;
     readonly deltaUser: number;
     readonly deltaEff: number; // min(0.12, max(deltaGlobal, deltaUser))
     readonly globalSampleCount: number;
     readonly userSampleCount: number;
   }

   export interface ICalibrationStoreV2 {
     validateOfflineCalibrationTable(table: ModelOfflineCalibrationTable): void;
     getOfflineQuantiles(
       modelId: string,
       locale: SystemOneLocale,
     ): LocaleCalibrationPartition & {
       readonly crossPrimitiveJaggednessDowngraded: boolean;
     };
     recordDriftObservation(event: PurifiedDriftObservation): Promise<void>;
     getEffectiveDriftDelta(
       modelId: string,
       userId: string,
     ): Promise<EffectiveDriftDeltaResult>;
     recordAuxiliaryTelemetry(event: {
       readonly modelId: string;
       readonly kind: "HITL_RESOLUTION" | "NODE5_BATCH_OUTCOME";
       readonly isOutsideCout?: boolean;
       readonly unresolvedCount?: number;
       readonly evaluatedCount?: number;
       readonly timestampMs: number;
     }): ModelRecalibrationAlert | null;
   }
   ```

### 4.2. Purified Signal Ingestion Contract (`REQ-CAL-02`) *(Planned / New)*

Files: `../../src/core/agent/nodes/hitl-nodes.ts` & `../../src/lib/jev/calibration-store.ts`

```typescript
export interface PurifiedDriftObservation {
  readonly modelId: string;
  readonly userId: string; // Bound directly to ctx.userId (workspaces.userId)
  readonly decisionId: string;
  readonly eventKind:
    | "COUT_COVERAGE_MISS" // User selected valid option outside predictionSetOut (incl. "Show all options")
    | "MODEL_ASSESSMENT_ERROR" // Explicit override with overrideReason === "MODEL_ASSESSMENT_ERROR"
    | "CLEAN_IN_COUT_HITL"; // User selected option inside predictionSetOut (advances Anti-Ratchet decay)
  readonly isError: boolean; // true for COUT_COVERAGE_MISS | MODEL_ASSESSMENT_ERROR; false for CLEAN_IN_COUT_HITL
  readonly timestampMs: number;
}
```

- **Strict Ingestion & Exclusion Rules in `hitlClarificationNode` (`../../src/core/agent/nodes/hitl-nodes.ts:474–514`):**
  - `hitlClarificationNode` replaces the retired `calibrationStore.recordFeedbackScore` call with `calibrationStore.recordDriftObservation(...)` and `calibrationStore.recordAuxiliaryTelemetry(...)`.
  1. For each answered `scored_decisions` item (using `modelId = decision.evaluatedByModelId ?? primaryModelId` and `userId = ctx.userId`):
     - Compute `isOutsideCout = isCollapsedPick || (coutKeys !== null && coutKeys.length > 0 && !coutKeys.includes(answer.selectedOptionKey))`. This check runs server-side against persisted `predictionSetOut` (or queue pruning keys), capturing selections made after expanding `"Show all options"` on $|\mathcal{C}_{\text{out}}| \ge 2$ cards as well as unpruned $|\mathcal{C}_{\text{out}}| \le 1$ cards.
     - Always invoke `calibrationStore.recordAuxiliaryTelemetry({ modelId, kind: "HITL_RESOLUTION", isOutsideCout, timestampMs })` (`§4.4`).
     - If `isOutsideCout` (evaluated with top precedence, even on reopened decisions): invoke `calibrationStore.recordDriftObservation({ modelId, userId, decisionId, eventKind: "COUT_COVERAGE_MISS", isError: true, timestampMs })`.
     - Else if `answer.overrideReason === "MODEL_ASSESSMENT_ERROR"`: invoke `calibrationStore.recordDriftObservation({ modelId, userId, decisionId, eventKind: "MODEL_ASSESSMENT_ERROR", isError: true, timestampMs })`.
     - Else if raw `extractExplicitOverrideReasons` shows `explicitOverrideReason !== "REQUIREMENT_PIVOT" && explicitOverrideReason !== "DELETE_FILE"` (preserving `CLEAN_IN_COUT_HITL` when `overrideReason` was omitted on a normal in-$\mathcal{C}_{\text{out}}$ `HITL` answer rather than explicitly tagged as a pivot): invoke `calibrationStore.recordDriftObservation({ modelId, userId, decisionId, eventKind: "CLEAN_IN_COUT_HITL", isError: false, timestampMs })` to advance the sliding windows for `Anti-Ratchet` decay.
  2. For `antidomino_<priorId>` override prompts (resolving `modelId = state.master_ledger[priorId]?.evaluatedByModelId ?? primaryModelId`, where `Node 7` persists `evaluatedByModelId` propagated from `Node 5` per `§3.3`):
     - If `answer.selectedOptionKey === "confirm_override"` AND `answer.overrideReason === "MODEL_ASSESSMENT_ERROR"`: invoke `calibrationStore.recordDriftObservation({ modelId, userId: ctx.userId, decisionId: priorId, eventKind: "MODEL_ASSESSMENT_ERROR", isError: true, timestampMs })`.
     - If `answer.overrideReason === "REQUIREMENT_PIVOT"` (or omitted, defaulting to `"REQUIREMENT_PIVOT"`): **strictly excluded** from purified drift tightening (zero write to $\delta_{\text{global}}$ or $\delta_{\text{user}}$; logged only to Silent Auxiliary Telemetry if applicable).
  3. **UI Rollback & Deletion Exclusions:** `GhostHunk` rejections, `Ctrl + Z` workspace rollbacks ([`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md), [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md)), and `DELETE_FILE` approval answers MUST NEVER invoke `recordDriftObservation`.

### 4.3. Dual-Layer `userId`-Bound Drift Monitor, Sybil Cap & `Anti-Ratchet` Decay (`REQ-CAL-03`) *(Planned / New)*

File: `../../src/lib/jev/calibration-store.ts` (consuming canonical Redis key patterns registered in [`SRS-04`](./srs_04_multi_provider_ai_gateway_and_wallet_metering.md), `../../src/lib/metering/constants.ts`)

1. **Redis Keys & Window Capacities:**
   - **Global Layer:** `REDIS_KEYS.calibrationDriftGlobal(modelId)` (`calibration:drift:global:${modelId}`) — sliding window capacity **`N_GLOBAL = 100`**, cold-start activation floor **`GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20`**, with non-blocking Redis persistence (`LPUSH`/`LTRIM` or JSON entry list) and identical in-memory fallback.
   - **Local User Layer:** `REDIS_KEYS.calibrationDriftUser(modelId, userId)` (`calibration:drift:user:${modelId}:${userId}`) — sliding window capacity **`N_USER = 50`**, scoped directly to `userId` (`../../src/server/db/schema/workspaces.ts` has no `tenantId` entity). Activates strictly once **`n_user >= 20`**.
2. **Global `userId <= 5%` Sybil Cap (`GLOBAL_SYBIL_MAX_EVENTS_PER_USER = 5`) & Cold-Start Floor:**
   - Before appending an observation `(userId, isError, timestampMs)` to the `N = 100` global window for `modelId`:
     - Count existing entries in the global window belonging to `userId`.
     - If `count(userId) >= 5`: remove the **oldest entry belonging to that same `userId`** before appending the new entry, ensuring no single `userId` ever occupies more than `5` of `100` slots (`<= 5%`) and preventing a Sybil user from evicting honest users' observations.
     - Otherwise append and trim from the head to maintain `length <= 100`.
   - Passing `GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20` into `computeLayerDelta` guarantees that on a cold-start / empty global window, a single Sybil user capped at `5` slots cannot satisfy `sampleCount >= 20` (`deltaGlobal === 0`), closing the cold-start `5/5 = 1.0 -> 0.12` Sybil hole.
   - In modeled synthetic Sybil attack simulations over populated global windows, the `userId <= 5%` cap bounds adversarial global tightening to **$\delta_{\text{global}} \le 0.008$** *(modeled)*.
3. **Effective Tightening Calculation & `Anti-Ratchet` Sliding-Window Decay:**
   ```typescript
   export const DRIFT_MAX_DELTA = 0.12;
   export const GLOBAL_DRIFT_WINDOW_SIZE = 100;
   export const GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20; // Prevents 5/5 cold-start Sybil saturation
   export const GLOBAL_SYBIL_MAX_EVENTS_PER_USER = 5; // 5% of 100
   export const USER_DRIFT_WINDOW_SIZE = 50;
   export const USER_DRIFT_MIN_ACTIVATION_COUNT = 20;
   export const NOMINAL_TARGET_ERROR_RATE = 0.05; // alpha_strict baseline
   export const DRIFT_LCB_Z_SCORE = 1.28; // One-sided 90% confidence bound against finite-sample noise
   export const DRIFT_TIGHTENING_GAIN = 0.5; // Maps excess lower-bound error rate into [0, 0.12]

   export function computeLayerDelta(
     entries: ReadonlyArray<{ readonly isError: boolean }>,
     minActivationCount: number,
   ): {
     readonly delta: number;
     readonly errorRate: number;
     readonly lowerConfidenceBound: number;
     readonly sampleCount: number;
   } {
     const sampleCount = entries.length;
     if (sampleCount < minActivationCount) {
       return { delta: 0, errorRate: 0, lowerConfidenceBound: 0, sampleCount };
     }
     const errors = entries.reduce((acc, e) => acc + (e.isError ? 1 : 0), 0);
     const errorRate = errors / sampleCount;
     const se = Math.sqrt((errorRate * (1 - errorRate)) / sampleCount);
     const lowerConfidenceBound = Math.max(0, errorRate - DRIFT_LCB_Z_SCORE * se);
     const excess = Math.max(0, lowerConfidenceBound - NOMINAL_TARGET_ERROR_RATE);
     const delta = Math.min(DRIFT_MAX_DELTA, excess * DRIFT_TIGHTENING_GAIN);
     return { delta, errorRate, lowerConfidenceBound, sampleCount };
   }

   export function computeEffectiveDelta(
     deltaGlobal: number,
     deltaUser: number,
   ): number {
     return Math.min(DRIFT_MAX_DELTA, Math.max(0, deltaGlobal, deltaUser));
   }

   // Inside CalibrationStore.getEffectiveDriftDelta(modelId, userId):
   // const globalResult = computeLayerDelta(globalEntries, GLOBAL_DRIFT_MIN_ACTIVATION_COUNT);
   // const userResult = computeLayerDelta(userEntries, USER_DRIFT_MIN_ACTIVATION_COUNT);
   // const deltaEff = computeEffectiveDelta(globalResult.delta, userResult.delta);
   ```
   - **Effective Tightening Formula:**
     $$\delta_{\text{eff}} = \min\!\Big(0.12,\; \max\!\big(\delta_{\text{global}},\; \delta_{\text{user}}\big)\Big) \in [0, 0.12]$$
   - **Zero Cross-User Contagion:** When a single client workspace experiences genuine domain drift, its local `N = 50` window (`n_user >= 20`) tightens up to $\delta_{\text{user}} \le 0.12$ (`0.120` in modeled enterprise drift simulations) while other users' `delta_user` remains `0` and global impact is capped by the `<= 5%` Sybil filter.
   - **`Anti-Ratchet` Recovery Invariant:** Because both layers compute `errorRate` strictly over bounded sliding windows (`N = 100` and `N = 50`), incoming `CLEAN_IN_COUT_HITL` (`isError: false`) events naturally evict older `isError: true` entries, decaying $\delta_{\text{eff}}$ monotonically back toward `0` once transient distribution shift resolves.

### 4.4. Silent Auxiliary Drift Telemetry (`REQ-CAL-04`) *(Planned / New)*

File: `../../src/lib/jev/calibration-store.ts`

To counter human under-reporting when users leave `overrideReason` on its `"REQUIREMENT_PIVOT"` default:

```typescript
export interface ModelRecalibrationAlert {
  readonly alertCode:
    | "AUXILIARY_COUT_MISS_SPIKE"
    | "UNRESOLVED_RATE_SPIKE"
    | "GATE4_DRIFT_CEILING_PERSISTED";
  readonly modelId: string;
  readonly observedRate: number;
  readonly threshold: number;
  readonly windowSize: number;
  readonly consecutiveWindows?: number;
  readonly emittedAt: string;
}
```

1. **Tracked Signals (Per `modelId`, Read-Only to Runtime Triage):**
   - **(a) Rolling Outside-$\mathcal{C}_{\text{out}}$ `HITL` Selection Rate:** Counts every `HITL` selection outside `predictionSetOut` (including expanded `"Show all options"` choices on $|\mathcal{C}_{\text{out}}| \ge 2$ cards and `REQUIREMENT_PIVOT`-tagged overrides) over a rolling telemetry window.
   - **(b) Rolling `UNRESOLVED` Escalation Rate Spike:** Tracks `unresolvedCount / evaluatedCount` emitted per `Node 5` batch for each `modelId`.
2. **Strict Non-Interference Invariant:** Crossing Silent Auxiliary Telemetry thresholds emits a structured `ModelRecalibrationAlert` for offline engineering review and recalibration ONLY. It MUST **NEVER** modify $\delta_{\text{eff}}$, $\tau_{\text{out}}$, $\tau_{\text{in}}$, or auto-throttle automation.

### 4.5. `Day-1 -> Day-60` Rollout & 7 Popperian Falsification Gates (`REQ-CAL-05 .. 06`) *(Planned / New)*

Production rollout follows two empirical validation phases governed by 7 deterministic Popperian Falsification Gates:

- **Phase 1 — `Day-1` (`Safe Default`):** Deploy Pass-1 triage (`triageIndependentNoul`) with offline-calibrated monotonic quantiles ($N_0 \ge 200$, `>= 30%` Arabic/RTL on `google/gemini-decision-1` and `fastino/glide`) and `enablePass2StrictAutoApproval = false`. Pass 2 ranks and prunes `HITL` cards while logging escalated resolutions.
- **Phase 2 — `Day-30..60` (Conditional Pass-2 Gate Evaluation):** After accumulating $N_{0,\text{pass2}} \ge 200$ real Pass-1 escalated decisions evaluated over $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$, evaluate Gate #1 before enabling `enablePass2StrictAutoApproval = true`.

| Gate ID | Falsification / Unlock Criterion | Mandatory Deterministic Fallback Action |
| :--- | :--- | :--- |
| **Gate #1: Pass-2 `STRICT_05` Unlock** | On $N_{0,\text{pass2}} \ge 200$ real escalated decisions over $\mathcal{C}_{\text{out}} \cup \{\text{"equally\_viable\_user\_preference"}\}$, requires `CoreErr <= 2.0%` at $m_{\text{comp}} \ge 0.30$. | If `CoreErr > 2.0%`, lock `enablePass2StrictAutoApproval = false` permanently (Pass 2 remains `HITL` ranking/pruning only for `STRICT_05`). |
| **Gate #2: `Cross-Primitive Agreement`** | Empirical disagreement between `Noul` and `Choice` winners on clear decisions exceeds **`25%`** on a model (`Cross-Primitive Jaggedness`). | Set `crossPrimitiveJaggednessDowngraded = true`: downgrade hard `AND` agreement to a `tier2ModelId` escalation trigger (when configured) or Pass-2 comparative-only evaluation (`§3.4`). |
| **Gate #3: `Shared-State Batching`** | Batched request latency exceeds **`P95 > 500 ms`** or empirical **`ECE`** degrades past **`40` questions/request**. | Automatically reduce `SystemOneProvider` chunk cap from **`80 -> 25` questions/request** (`<= 2` decisions/request in `Node 5`, `§2.4`). |
| **Gate #4: Drift Ceiling ($\delta_{\max} = 0.12$)** | Production error estimator $\hat{e} > 0.15$ persists for **`> 2` consecutive windows** despite $\delta_{\text{eff}} = 0.12$. | Emit immediate `ModelRecalibrationAlert` (`GATE4_DRIFT_CEILING_PERSISTED`) for offline model recalibration; **never** raise $\delta_{\max}$ above `0.12` automatically. |
| **Gate #5: Offline Sample Floor ($N_0 = 200$)** | Bootstrap resampling variance on $\hat{q}^+$ or $\hat{q}^-$ at $N_0 = 200$ exceeds **`±0.05`**. | Raise mandatory offline calibration sample floor to **`N_0 = 400`** prior to enabling core automation. |
| **Gate #6: Arabic / Multilingual Parity** | Cross-locale quantile gap $|\Delta \hat{q}^+|$ or $|\Delta \hat{q}^-|$ between Arabic/RTL and English exceeds **`0.05`**. | Partition offline calibration into **`Per-Model, Per-Locale`** (`localePartitions.en` / `localePartitions.ar`) tables OR restrict Arabic/RTL routing exclusively to `google/gemini-decision-1`. |
| **Gate #7: `Joint HITL Rate` Ceiling** | Combined `HITL` interrupt rate (`Node 5` `Safe Default` + `Node 4` `0.45..0.70` ambiguity zone + `Nogood` vetoes) exceeds **`30%–35%`** across normal sessions. | Re-evaluate the `0.45` `Node 4` ambiguity threshold ([`ADR-014`](../architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md)), split `isReopenedDecision` into `isDirectReopenedParent` vs. `isCascadeStaleChild` (`§3.3`), or unlock `enablePass2StrictAutoApproval` once Gate #1 passes, paired with `HITL` pagination (`5`/page in [`SRS-03`](./srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md)). |

> [!NOTE]
> **External-Validity Qualification:** All quantitative figures cited in this specification (`94.93%–95.03%` coverage, `63.3%` ideal `Auto%`, `0.37%` Pass-1 `CoreErr` under `T = 0.45` shift, `3.67 -> 2.49 / -32%` HITL option reduction, `12.41%–18.02%` online selection-bias collapse, `7.77%` `N_cal = 25` error, `δ_global <= 0.008` Sybil bound, and `δ_user = 0.120` client drift bound) are **modeled / simulated synthetic Monte Carlo regime results**. They establish algebraic and simulation validity only; external production validity is governed exclusively by the `Day-1 -> Day-60` rollout and Popperian Gates #1–#7.

---

## 5. Verification & Acceptance Criteria

All verification suites reside in `../../src/test/jev/` and `../../src/test/agent/` and execute deterministically in Vitest with zero live vendor network calls.

### 5.1. `SystemOneProvider` Transport, Locale Routing & Chunk Isolation (`../../src/test/jev/system-one-provider-v2.test.ts`)

1. **Schema Preservation & Deterministic Chunking (`REQ-SYS1-04`):**
   - Assert `createCanonicalDecisionBatchSchema().parse` accepts a `12`-decision batch (`max(12)`).
   - Assert `SystemOneProvider.evaluateDecisionsPass1` partitions `12` `Node 5` decisions (`10–11` Qs/decision) into ordered chunks `[7, 5]` (`<= 77 <= 80` Qs/request) under nominal operation and into `[2, 2, 2, 2, 2, 2]` (`<= 22 <= 25` Qs/request) when Gate #3 degraded mode is active.
   - Assert concurrent in-flight chunk requests never exceed `maxConcurrency <= 3`.
   - Inject a transport error / HTTP `503` on chunk `2` of `[7, 5]` and verify via `Promise.allSettled` that all `7` decisions in chunk `1` succeed while ONLY the `5` decisions in chunk `2` fail closed to `HITL` (`reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE"`).
2. **`evidence_grounding` Normalization & Zero Optimistic Defaults (`REQ-SYS1-03`, `REQ-SYS1-05`):**
   - Verify `normalizeScoreToUnitInterval(raw, 5)` maps `[0, 1, 2, 3, 4]` to `[0, 0.25, 0.5, 0.75, 1.0]`, clamps boundary noise cleanly, and returns `NaN` on invalid `K < 2` or non-finite input.
   - Verify missing `evidenceGrounding`, `couplingLevel`, `rollbackCost`, or `pAbstain` fails closed to `HITL` (`SYSTEM1_MALFORMED_RESPONSE`) rather than substituting legacy `0.8` / `0.5` defaults.
   - Verify `NODE_ENV !== "test"` with unset API credentials fails closed (`SYSTEM1_CREDENTIALS_UNCONFIGURED`) without synthesizing mock evaluations or heuristic relational links.
   - Verify `JevApiError.responseBody` redacts bearer tokens and active ephemeral vault plaintexts (`redactVaultPlaintextsForState`) and truncates to `<= 1,024` chars.
3. **Arabic / RTL Routing & Multi-Model Metering (`REQ-SYS1-02`, `REQ-SYS1-06`):**
   - Verify any workspace excerpt or prompt matching `/[\u0600-\u06FF]/` defaults `primaryModelId` to `"google/gemini-decision-1"`.
   - Verify `evaluateComparativePass2` executes on `primaryModelId` when `tier2ModelId` is `null` or `undefined` (zero cold-start deadlock).
   - Verify `computeSystemOneMultiModelCostMicro` sums input token costs across both `primaryModelId` and `tier2ModelId` with `$0` output cost and `creditsPer1kCacheRead === null` safety.

### 5.2. Dual-Space Conformal Math, Safety Gates & HITL Queueing (`../../src/test/jev/dual-space-conformal-triage.test.ts` & `../../src/test/agent/`)

1. **Algebraic Containment Invariance Property Test (`REQ-CONF-01`):**
   - Exhaustively fuzz across `>= 10,000` combinations of $\tau_{\text{out}}^{\text{base}} \in [0.0, 1.0]$ (explicitly including sharp models at $\tau_{\text{out}}^{\text{base}} = 0.99$), $\tau_{\text{in}}^{\text{base}} \in [0.0, 1.0]$, $\delta_{\text{eff}} \in [0, 0.12]$, and `permissionMode` $\in \{\text{"safe"}, \text{"semi\_auto"}, \text{"full\_auto"}\}$ ($\delta_{\text{mode}} = -0.02$): assert `0` violations of $0.30 \le \tau_{\text{out}} \le \tau_{\text{in}} \le 0.98$ and $\mathcal{C}_{\text{in}}(x) \subseteq \mathcal{C}_{\text{out}}(x)$.
   - Verify independent `noul` marginals summing to `> 1.0` (e.g., `[0.85, 0.80, 0.40]` with `pAbstain = 0.20`) never divide by `1 - pAbstain`, never exceed `1.0`, and never yield negative nonconformity scores.
2. **Pass-2 Simplex $Z$ Fail-Closed, Midpoint APS & `Day-1 Safe Default` (`REQ-CONF-02`):**
   - Assert `triageComparativeChoice` fails closed (`SIMPLEX_NORMALIZATION_VIOLATION`) when $Z = 0$, $Z = 10^{-7}$, `Number.isNaN(Z)`, $Z = 0.84$, or $Z = 1.16$.
   - Assert deterministic replay invariance for Midpoint APS ($u = 0.5, \lambda = 0$, natural cap `1.0`) across repeated identical runs and tie-broken equal probabilities.
   - Assert `STRICT_05` returns `STRICT_05_DAY1_SAFE_DEFAULT` (`UNRESOLVED`) whenever `enablePass2StrictAutoApproval === false`, `RELAXED_20` spillover returns `PASS2_TIER_NOT_AUTO_APPROVABLE` (`UNRESOLVED`), and `STRICT_05` auto-approves only when unlocked (`true`), $|\mathcal{C}_{\text{choice}}| = 1$, $\tilde{p}(\text{pref}) < 0.15$, `findViolatedActiveNogood === null`, and $m_{\text{comp}} \ge 0.30 + \delta_{\text{eff}}$.
3. **Safety Gates, `ScopedSemanticNogood` Hard Veto & Risk-Tier Isolation (`REQ-CONF-03 .. 05`):**
   - Assert `bodyEvidenceCount === 0` caps $g_{\text{eff}} = \min(g(x), 0.45)$ and triggers the vacuum/joint grounding gate (`(1 - p_abstain) * g_eff < 0.50`).
   - Assert `findViolatedActiveNogood` blocks **BOTH** `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE` (even under `RELAXED_20` with high margin) AND blocks Pass-2 auto-approval when any candidate in $\{a_{(1)}\} \cup \mathcal{C}_{\text{out}}$ (or a Pass-2 winner) violates an `ACTIVE` nogood, emitting `ESCALATE_HITL_NOGOOD` with `vetoedByNogoodId`.
   - Assert `couplingConfidence < 0.65` and `isReopenedDecision === true` (`lifecycleStatus === "STALE"`) escalate transient `conformalRiskTier` without mutating permanent `impactTier` or `isLoadBearing`.
   - Assert `W_context` reads `projected[parentId].changeWeight.baseTotal` (never `effectiveTotal`) and `RESCORE_EXISTING_OPTIONS` strips `rationaleAndPremises` prior to rescoring.
4. **Guarded HITL Queueing & `"Show all options"` Miss Capture (`REQ-CONF-06 .. 07`):**
   - Assert `buildQuestionQueue` merges `state.question_queue`, `state.unresolved_ledger`, and `unapprovedDeletions` without early return up to `QuestionQueueSchema.max(12)`.
   - Assert `matchingAssumptions` on `antidomino_<priorId>` resolves all conflicting assumptions via `conflictingAssumptionIds` even when `candidateDecisionIds` omits `priorId`.
   - Assert $|\mathcal{C}_{\text{out}}| \ge 2$ emits `primaryOptionKeys = C_out` + `collapsedOptionKeys` while retaining all `3–4` options in `options` (`ClarificationQuestionItemSchema.min(2)` passes), and $|\mathcal{C}_{\text{out}}| \le 1$ omits pruning and emits `candidateBadgeOptionKeys`.
   - Assert selecting a collapsed option revealed via `"Show all options"` triggers server-side `COUT_COVERAGE_MISS` ingestion in `hitlClarificationNode`.

### 5.3. Offline Calibration, Dual-Layer Drift, Sybil Isolation & Popperian Gates (`../../src/test/jev/offline-calibration-drift-and-popperian-gates.test.ts`)

1. **Monotonicity & Locale Partitioning (`REQ-CAL-01`, `REQ-CAL-06`):**
   - Assert `validateOfflineCalibrationTable` rejects inverted quantiles (`qHatCore05 < qHatPeriph20` / `STRICT_05 < RELAXED_20`).
   - Assert Gate #6 selects `localePartitions.ar` vs. `localePartitions.en` when $|\Delta \hat{q}| > 0.05$ is configured.
2. **Sybil Cap (`userId <= 5%`), Cold-Start Global Floor (`n_global >= 20`), Local Isolation (`n_user >= 20`), Pivot Exclusion & `Anti-Ratchet` Decay (`REQ-CAL-02 .. 04`):**
   - Inject `50` consecutive `MODEL_ASSESSMENT_ERROR` events from a single adversarial `userId` into an empty global window: assert `globalSampleCount === 5 < GLOBAL_DRIFT_MIN_ACTIVATION_COUNT (20)` yields `deltaGlobal === 0` (cold-start Sybil containment). Then inject into a populated `N = 100` honest global window: assert that user holds at most `5` slots (`<= 5%`), cannot evict other users' observations, and global tightening remains bounded (`deltaGlobal <= 0.008` in mixed honest-traffic simulation).
   - Inject `19` vs. `20` error events for `userA`: assert `deltaUser === 0` at `n_user = 19`, activates at `n_user = 20` up to `0.12`, and `userB`'s `deltaUser` remains `0` (zero cross-user contagion).
   - Submit `50` `confirm_override` responses with `overrideReason: "REQUIREMENT_PIVOT"` (or omitted default) and `50` `GhostHunk` / `Ctrl+Z` events: assert `deltaGlobal === 0` and `deltaUser === 0`.
   - After elevating `deltaUser` to `0.12`, stream `50` `CLEAN_IN_COUT_HITL` (`isError: false`) events and assert `deltaUser` decays monotonically back to `0` (`Anti-Ratchet`).
   - Trigger Silent Auxiliary Telemetry threshold breach (`AUXILIARY_COUT_MISS_SPIKE` / `UNRESOLVED_RATE_SPIKE`) and Gate #4 (`e_hat > 0.15` for `3` consecutive windows at `deltaEff = 0.12`): assert `ModelRecalibrationAlert` is emitted while `deltaEff` remains capped at `0.12` with zero auto-tightening from auxiliary telemetry.
