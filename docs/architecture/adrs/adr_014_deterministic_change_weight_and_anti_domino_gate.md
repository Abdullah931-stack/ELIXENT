# ADR-014: Deterministic Six-Component Change Weight ($W_{\text{base}} / W_{\text{eff}}$) and Anti-Domino Governance

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-014` (`ELIXENT-ADR-014`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — 6-Component Weight, Post-Order DFS EE2, 3-Zone Routing & Hybrid Retrieval Implemented in Phase 2 (v0.31.0); Node 4/5/7 Runtime Wiring & isLoadBearing SSOT Implemented in Phase 5 (v0.34.0)` |
| **Supersedes / Amends** | Supersedes prior `ADR-014` (`[45, 25, 20, 10]` 4-source formula); amends `REOPENS_OR_OVERRIDES` eviction in [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§5.2), `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/atms/candidate-retriever.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, and `../../src/core/agent/schemas/decision-schemas.ts` |
| **Governing Execution Plan** | `ELIXENT-EXECUTION-PLAN` |
| **Companion ADRs** | [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)*, [`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md) *(Planned / New)*, [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*, [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) *(Planned / New)* |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/atms/candidate-retriever.ts`, `../../src/core/agent/atms/relational-linker.ts`, `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`, `../../src/lib/jev/conformal-classifier.ts` |

## 1. Context & Problem Diagnosis

In `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/atms/candidate-retriever.ts`, and `Node 4` (`conflictAndWeightGateNode` in `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`), relational conflicts classified as `REOPENS_OR_OVERRIDES` require a deterministic candidate-retrieval pipeline and inertia weight model to govern whether a new assumption constrains, escalates, or overrides a prior decision node $d_{\text{old}}$:

1. **Protecting Foundational Architecture from Collateral Assumptions:**
   - Secondary assumptions (`INFERRED_COLLATERAL_ASSUMPTION`) extracted during localized edits must not silently evict core or user-approved architectural decisions and cascade across downstream `dependedBy` edges.
   - Conversely, when all assumptions for a user request are constrained by prior decisions (`CONSTRAINED_BY_PRIOR`), the system must route an explicit explanation to `Node 9` (`direct_response_node`) rather than dropping the constraint silently, and `DIRECT_USER_INSTRUCTION` overrides must be guarded by a dual safety check (`is_explicit_user_override_request`).
2. **Eliminating Cold-Start Blindness, Asymmetric Under-Weighting, and Non-Local Dilution:**
   - Pure topological in-degree (`|dependedBy(d)|`) assigns zero weight to newly minted foundational decisions with no dependents yet, while LLM-assigned subjective weights introduce non-determinism and framing bias.
   - Normalizing topology or surface terms by global workspace node count $N_V$ or file count $F_{\text{ws}}$ causes unrelated workspace growth to erode the inertia of existing core decisions.
3. **Limits of the Superseded Four-Source `[45, 25, 20, 10]` Model and Candidate Retrieval:**
   - Symmetric averaging of `couplingLevel` ($C$) and `rollbackCost` ($R$) under-weights single-axis core decisions (high coupling with low rollback cost, or vice versa).
   - Linear topology capping (`6 * direct + 3 * indirect`, capped at `20`) saturates prematurely on large hubs and treats `HARD_PREREQUISITE`, `SOFT_ALIGNMENT`, and `OVERRIDES` edges identically.
   - Omission of `evidenceGrounding` and empirical confirmation history leaves verified decisions indistinguishable from ungrounded or drifted ones, while flat local scoring fails to protect a light foundational ancestor supporting a high-weight `HARD_PREREQUISITE` child.
   - Candidate retrieval in `candidate-retriever.ts` requires single-pass $O(N)$ BM25 indexing with `technicalConstraints`, `HeadingNode.breadcrumb` `LCA depth` proximity, `IDF-weighted Jaccard`, `graphNeighborhoodScore`, and `weightPriorBoost`, while preserving `Node 3` `candidateDecisionIds` and passing full rationale/alternatives/sections in `RelationalLinkPairInputSchema`.

## 2. Accepted Decision & Architectural Contract

ADR-014 establishes a **Six-Component Locally Monotonic Inertia Weight Formula ($W_{\text{base}}(d) \in [10, 100]$)**, **Reverse-Topological Gated Hard-Edge Upward Inheritance ($W_{\text{eff}}(d)$)**, **Permanent `impactTier` / `Node 7` `isLoadBearing` SSOT**, **Provider-Agnostic Three-Zone Relational Confidence Routing (`0.45 / 0.70`)**, and **Hybrid $O(N)$ Candidate Retrieval & `Node 4` Execution Contracts** *(Planned / New)*.

```mermaid
flowchart TD
    RET["Candidate Retrieval (candidate-retriever.ts)<br/>Node 3 candidateDecisionIds priority + O(N) BM25 + LCA depth + IDF Jaccard (K <= 6)"] --> LINK["Relational Link Adjudication (Node 4, withMeteredNodeGate)<br/>RelationalLinkPairInputSchema (+selectionRationale, evaluatedAlternatives, affectedSections)"]
    LINK --> ZONE{"Relational Confidence Routing<br/>(rel.confidence)"}

    ZONE -- "< 0.45" --> IND["Treat as INDEPENDENT"]
    ZONE -- "0.45 <= conf < 0.70<br/>(Ambiguity Zone)" --> AMB{"Is d_old CORE_ARCHITECTURAL,<br/>W_eff >= 40, or USER_EXPLICIT_HITL?"}
    AMB -- "No (Peripheral & W_eff < 40)" --> IND
    AMB -- "Yes" --> TIER2{"config.tier2ModelId<br/>configured?"}
    TIER2 -- "Yes" --> ESC_T2["Escalate Pair to tier2ModelId<br/>(metered into actualTotalCostMicro)"]
    TIER2 -- "No" --> GOV_HITL["Inject into governing_constraints<br/>+ Emit HITL Alert"]

    ZONE -- ">= 0.70<br/>(Full Anti-Domino Gate)" --> INTENT{"Dual Safety Check:<br/>a_new.intentType & is_explicit_user_override_request"}
    INTENT -- "INFERRED_COLLATERAL_ASSUMPTION<br/>(or override_request == false)" --> COLL{"W_eff(d_old) >= 40 OR<br/>USER_EXPLICIT_HITL OR<br/>impactTier == CORE_ARCHITECTURAL?"}
    COLL -- "Yes" --> BLOCK["1. CONSTRAINED_BY_PRIOR<br/>Inject d_old into governing_constraints<br/>Route explanation to Node 9 if all constrained"]
    COLL -- "No: 25 <= W_eff(d_old) < 40<br/>OR transitiveDependents >= 1" --> ESCALATE["2. ESCALATE_TO_HITL<br/>Merge conflictingAssumptionIds[] on Node 4 Card"]
    COLL -- "No: W_eff(d_old) < 25<br/>AND transitiveDependents == 0" --> OVERRIDE["3. LOCALIZED_OVERRIDE<br/>Proceed to Localized Update"]

    INTENT -- "DIRECT_USER_INSTRUCTION<br/>AND is_explicit_user_override_request == true" --> DIR{"W_eff(d_old) >= 50 OR<br/>impactTier == CORE_ARCHITECTURAL OR<br/>transitiveDependents >= 1?"}
    DIR -- "Yes" --> ESCALATE
    DIR -- "No" --> OVERRIDE
```

### 2.1. Six-Component Locally Monotonic Base Formula (`36 / 22 / 20 / 10 / 7 / 5`) *(Planned / New)*

All calibration constants are isolated in `WEIGHT_HYPERPARAMS` within `../../src/core/agent/atms/invalidation.ts`. Every component is **locally monotonic**: expanding unrelated workspace domains or files never dilutes existing decision weights:

$$W_{\text{base}}(d) = \text{clamp}_{[10, 100]}\!\Big( W_{\text{structural}}^* + W_{\text{provenance}}^* + W_{\text{topology}}^* + W_{\text{surface}}^* + W_{\text{grounding}}^* + W_{\text{empirical}}^* \Big)$$

| Component | Mathematical Bounds | Calibrated Formula (`WEIGHT_HYPERPARAMS`) | Architectural & Operational Rationale |
| :--- | :---: | :--- | :--- |
| **$W_{\text{structural}}^*$** | $[8, 36]$ | $\text{round}\!\Big(8 + 14.0 \cdot \big(0.55\,(0.45 C + 0.55 R) + 0.45\,\max(C, R)\big)\Big)$ for $C, R \in [0, 2]$ | Asymmetric mean-max blend (`0.55 mean + 0.45 max` over `0.45 C + 0.55 R`) protects single-axis core decisions (e.g., high coupling with low rollback cost) while preserving low baseline (`8`) for trivial peripheral items. |
| **$W_{\text{provenance}}^*$** | $[0, 22]$ | `USER_EXPLICIT_HITL`: `22`; `SYSTEM1_ESCALATED_DIRECT`: `15 + round(4 * m)`; `SYSTEM1_PRIMARY_DIRECT`: `11 + round(5 * m)`; `SYSTEM1_CONSERVATIVE`: `round(3 * m * g)` | Provider-agnostic `DecisionProvenance` scaling using dominance margin $m \in [0, 1]$ and grounding $g \in [0, 1]$. Backward-compatible normalization maps legacy `SYSTEM1_DIRECT_APS` / `SYSTEM2_ESCALATED_APS` in `normalizeProviderLedgerToV2`. |
| **$W_{\text{topology}}^*$** | $[0, 20]$ | $0$ if $D_{\text{eff}} = 0$, else $\text{round}\!\Big(20 \cdot \big(1 - e^{-0.18\, D_{\text{eff}}}\big)\Big)$, where $D_{\text{eff}} = \sum_{\text{dir}} w_e + 0.5 \sum_{\text{ind}} w_e$ | Local exponential saturation without global $N_V$ normalization. Restricts edges to `DEPENDS_ON` and `REFINES` (excluding `OVERRIDES`), distinguishes `HARD_PREREQUISITE` ($w_e = 1.0$) from `SOFT_ALIGNMENT` ($w_e = 0.45$), and recomputes across transitive ancestors (`collectTransitiveAncestors`). |
| **$W_{\text{surface}}^*$** | $[0, 10]$ | $0$ if no sections, else $\text{round}\!\Big(10 \cdot \big(1 - e^{-0.35\, S_{\text{eff}}}\big)\Big)$, where $S_{\text{eff}} = \sum_{s} \omega_{\text{path}}(s.\text{relativePath}) + 1.5 \cdot \max(0, F_{\text{aff}} - 1)$ | Local exponential saturation over affected sections without global $F_{\text{ws}}$ normalization. $\omega_{\text{path}} = 1.5$ for architectural paths (`arch/adrs/specs/srs/security/schema`) and `1.0` by default (from `AnchoredSectionTarget.relativePath`), plus cross-file span penalty for unique affected files $F_{\text{aff}}$. |
| **$W_{\text{grounding}}^*$** | $[0, 7]$ | $\text{round}\!\big((\text{semanticDrift} \;?\; 2.5 : 7.0) \cdot \text{clamp}_{[0, 1]}(g)\big)$ | Rewards verified `evidenceGrounding` $g \in [0, 1]$; attenuates multiplier from `7.0` to `2.5` only upon confirmed semantic drift via `ownBodyHash` ([`ADR-019`](./adr_019_post_discovery_lazy_semantic_drift_guard.md) *(Planned / New)*) and restores upon `driftResolvedAt`. |
| **$W_{\text{empirical}}^*$** | $[0, 5]$ | $\max\!\big(0,\; \min(5,\; 2 \cdot \text{confirmationCount} - (\text{semanticDrift} \;?\; 4 : 0))\big)$ | Increments `confirmationCount` strictly on non-gamable verification events (`HITL preserve_prior` or passing `SEMANTIC_EARLY_CUTOFF`), penalized by `4` under active semantic drift. |

### 2.2. Reverse-Topological Gated Hard-Edge AGM EE2 & `W_base` / `W_eff` Split *(Planned / New)*

To protect foundational ancestors whose direct structural score is moderate when a high-weight child depends on them via a verified hard prerequisite, `Node 7` (`ledgerCommitNode`) computes effective weight $W_{\text{eff}}(d)$ via **Reverse-Topological (`Post-Order DFS`, leaves-to-roots) Gated Hard-Edge AGM EE2**:

$$W_{\text{eff}}(d) = \max\!\Big(W_{\text{base}}(d),\; \max_{\substack{c \in \text{dependedBy}(d),\; \text{lifecycleStatus}(c) = \text{IN} \\ \text{edgeStrength}(c \to d) = \text{HARD\_PREREQUISITE} \\ (\text{edge.confidence} \ge 0.85 \;\lor\; \text{edge.source} = \text{USER\_EXPLICIT\_HITL})}} W_{\text{eff}}(c)\Big)$$

- **Post-Order DFS Execution:** Traversing `dependedBy` from leaves to roots across `collectTransitiveAncestors` guarantees that chains of depth $\ge 2$ never read stale `W_eff` values.
- **Strict `baseTotal` vs. `effectiveTotal` Separation:** `ChangeWeightBreakdown` in `../../src/core/agent/atms/dag.ts` stores `baseTotal` ($W_{\text{base}}$), `effectiveTotal` ($W_{\text{eff}}$), and `total` (alias of `effectiveTotal` for backward compatibility).
  - `evaluateAntiDominoGate` reads `effectiveTotal` ($W_{\text{eff}}$).
  - `Node 5` (`jev_conformal_scorer_node`) reads `baseTotal` ($W_{\text{base}}$) via `ProvisionalLedgerProjection[parentId].changeWeight.baseTotal` for $W_{\text{context}}$ ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)*, [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*), preventing sibling contamination across shared ancestors.

### 2.3. Permanent `impactTier` Isolation, `Node 7` `isLoadBearing` SSOT & Escalation Card Contract *(Planned / New)*

- **Permanent `impactTier`:** Persisted ledger `impactTier` (`"CORE_ARCHITECTURAL" | "PERIPHERAL"`) is derived exclusively from intrinsic structural risk:

  $$R_{\text{struct}}(C, R, W_{\text{context}}) = \min\!\left(2,\; \max\!\left(C,\; R,\; \frac{C + R}{1.8}\right) + 0.25 \cdot \frac{W_{\text{context}}}{100}\right)$$

  $$\text{impactTier} = \big(R_{\text{struct}} \ge 1.5\big) \;?\; \text{"CORE\_ARCHITECTURAL"} : \text{"PERIPHERAL"}$$

  Transient `conformalRiskTier` escalations (`STRICT_05` / `MODERATE_10` / `RELAXED_20` triggered by `score.confidence < 0.65` or `isReopenedDecision` in [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*) never mutate the persisted `impactTier`.
- **`Node 7` SSOT Ownership of `isLoadBearing`:** `Node 5` (`../../src/core/agent/nodes/jev-scoring-nodes.ts`) assigns a provisional `isLoadBearing = (impactTier === "CORE_ARCHITECTURAL")`. `Node 7` (`../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`) owns and persists the authoritative SSOT value after Post-Order DFS:
  `isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")`.
- **Direct Instruction Core Guard & Escalation Card Grouping:** In `evaluateAntiDominoGate` under `DIRECT_USER_INSTRUCTION`, the gate escalates whenever `weight.effectiveTotal >= 50 || priorNode.impactTier === "CORE_ARCHITECTURAL" || transitiveDependents >= 1`. In `../../src/core/agent/nodes/assumption-and-linker-nodes.ts`, multiple assumptions conflicting with the same `priorNode.decisionId` are merged into a single HITL escalation card carrying `conflictingAssumptionIds: string[]`. Separately, `overrideReason` (`"MODEL_ASSESSMENT_ERROR" | "REQUIREMENT_PIVOT"`) is captured on `ClarificationResponseSchema` (`../../src/core/agent/schemas/decision-schemas.ts`) during HITL response submission per [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) *(Planned / New)*, not emitted on the `Node 4` escalation card.

### 2.4. Three-Zone Confidence Routing, `Node 4` Execution & `invalidation.ts` Invariants *(Planned / New)*

- **Provider-Agnostic Three-Zone Relational Confidence Routing (`0.45 / 0.70`):** In `conflictAndWeightGateNode` / `evaluateAntiDominoGate`, `REOPENS_OR_OVERRIDES` links are routed by `rel.confidence`:
  - **`rel.confidence >= 0.70`:** Full `Anti-Domino` gate evaluation (`25 / 40 / 50` thresholds).
  - **`0.45 <= rel.confidence < 0.70` (Ambiguity Zone):** If `priorNode.impactTier === "CORE_ARCHITECTURAL" || W_eff >= 40 || priorNode.provenance === "USER_EXPLICIT_HITL"`, silent drop is prohibited: if `config.tier2ModelId` is configured, escalate the pair to `tier2ModelId` (metered into `actualTotalCostMicro` via `withMeteredNodeGate`); otherwise inject `priorNode` as an advisory constraint in `governing_constraints` with an `HITL` alert. If peripheral (`W_eff < 40` and not `CORE_ARCHITECTURAL` or `USER_EXPLICIT_HITL`), treat as `INDEPENDENT`.
  - **`rel.confidence < 0.45`:** Treat as `INDEPENDENT`.
- **Dual Safety Check (`is_explicit_user_override_request`):** On `REOPENS_OR_OVERRIDES` links, `SystemOneProvider` evaluates the `noul` primitive `is_explicit_user_override_request` (lazily read only for `REOPENS_OR_OVERRIDES`). `Node 4` enforces `is_explicit_user_override_request` alongside `a_new.intentType` before permitting `DIRECT_USER_INSTRUCTION` override routing.
- **`CONSTRAINED_BY_PRIOR` Explanation Routing (`Node 4 -> Node 9`) & Metering:** When all user assumptions are resolved as `CONSTRAINED_BY_PRIOR`, `Node 4` injects the governing priors into `governing_constraints`, marks the assumptions with `constrainedByPrior: true`, and routes the constraint summary to `Node 9` (`direct_response_node`) so the user receives an explicit explanation of the active architectural constraint. `conflictAndWeightGateNode` (`Node 4`) is wrapped with `withMeteredNodeGate` (`../../src/lib/metering/node-gate.ts`) for all `System 1` and `tier2ModelId` invocations.
- **Non-Mutating Input Invariant (`../../src/core/agent/atms/invalidation.ts`):** `resolveATMSCascadeBFS`, `computeDecisionChangeWeight`, and `computeMinimalSectionInvalidationMap` are strictly pure and side-effect free: they clone working structures and never mutate input `linkedAssumptions`, `assumption.dependsOn`, or `masterLedger` references in place.

### 2.5. Hybrid $O(N)$ Candidate Retrieval & Relational Linker Contracts (`candidate-retriever.ts`) *(Planned / New)*

- **`candidateDecisionIds` Priority & Active Filtering:** `Node 4` preserves `candidateDecisionIds` discovered by `Node 3` (`mergeCandidateDecisionIds`) as high-priority candidates rather than discarding them. `collectEligibleLedgerNodes` in `../../src/core/agent/atms/candidate-retriever.ts` filters for `lifecycleStatus === "IN"` by default (`includeInactive = false`) and excludes system-reserved sentinels.
- **Single-Pass $O(N)$ BM25 Index with `technicalConstraints`:** `computeLexicalBm25Scores` constructs `DocumentChunk[]` and `LexicalBM25SearchEngine` once per batch ($O(N)$ across `eligibleCandidates`) instead of per assumption, indexing `technicalConstraints` alongside `topicSlug`, `questionPrompt`, `selectedOptionKey`, `selectionRationale`, and `evaluatedAlternatives`.
- **Hierarchical `LCA depth`, Hybrid Scoring & `maxCandidatesPerAssumption = 6`:**
  - Structural proximity computes Lowest Common Ancestor (`LCA`) depth over `HeadingNode.breadcrumb` rather than slug-prefix string matching.
  - Composite ranking combines `astSectionProximity` (`LCA depth`), **IDF-weighted Jaccard** over `conceptTags`, `lexicalBm25`, **`graphNeighborhoodScore`**, and **`weightPriorBoost`**, capped at **`maxCandidatesPerAssumption = 6`** (`WEIGHT_HYPERPARAMS`) to stay within the shared `<= 80` questions/request batch budget.
- **Full-Context `RelationalLinkPairInputSchema`:** `RelationalLinkPairInputSchema` (`../../src/core/agent/schemas/decision-schemas.ts`) and `buildComparisonPair` (`../../src/core/agent/atms/relational-linker.ts`) include `selectionRationale` ($\le 300$ chars), `evaluatedAlternatives`, and `affectedSections` so relational adjudication evaluates full decision rationale and section scope.

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the deterministic change-weight model, anti-domino gating, and candidate-retrieval contract (`Ceteris Paribus`), all alternatives are evaluated while holding the four relational link classifications (`INDEPENDENT`, `DEPENDS_ON`, `REOPENS_OR_OVERRIDES`, `REFINES`) and the `Node 4` / `Node 7` graph boundaries strictly constant:

1. **Alternative 1: Superseded Four-Source Linear Model (`[45, 25, 20, 10]`)**
   - *Rejection Rationale:* Symmetric `(C + R) / 2` averaging under-weights single-axis core decisions; linear topology capping (`6 * direct + 3 * indirect`, max `20`) saturates early on hubs and fails to distinguish `HARD_PREREQUISITE` from `SOFT_ALIGNMENT`; omission of `evidenceGrounding` and empirical confirmation leaves drifted decisions unpenalized; and flat local scoring cannot protect a light foundational ancestor supporting a high-weight hard child.
2. **Alternative 2: Unconditional Eviction or Pure Topological In-Degree (`|dependedBy|`)**
   - *Rejection Rationale:* Unconditional eviction allows collateral assumptions to cascade across core architectural decisions without HITL oversight, while pure in-degree assigns `0` weight to newly created foundational decisions (cold-start blindness) and ignores structural coupling and rollback cost.
3. **Alternative 3: Global Workspace-Normalized Saturation (`N_V` / `F_ws` Denominators) or LLM-Assigned Weights**
   - *Rejection Rationale:* Dividing topology or surface scores by global workspace node count $N_V$ or file count $F_{\text{ws}}$ violates local monotonicity by eroding existing core weights as unrelated project files grow; delegating inertia weights to an LLM violates determinism and introduces framing bias.
4. **Alternative 4 (Accepted): Six-Component Locally Monotonic Formula (`36 / 22 / 20 / 10 / 7 / 5`) + Reverse-Topological Gated `EE2` + Three-Zone Gate + $O(N)$ Hybrid Retriever**
   - *Selection Rationale:* Guarantees $100\%$ determinism and local monotonicity via exponential saturation (`0.18`, `0.35`), protects single-axis core decisions and hard-edge ancestors (`Post-Order DFS`), isolates permanent `impactTier` from transient conformal risk escalations, prevents sibling contamination via `baseTotal` vs. `effectiveTotal`, enforces dual-check `Anti-Domino` safety and `Node 9` constraint explanations, and bounds candidate retrieval to $O(N)$ with `maxCandidatesPerAssumption = 6`.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Weight, Anti-Domino & Retrieval) | Accepted Solution (`6-Component W_base/W_eff + Three-Zone Gate + O(N) Retriever`) | Alternative 1 (`Previous 4-Source [45, 25, 20, 10] Linear Model`) | Alternative 2 (`Unconditional Eviction or Pure In-Degree`) |
| :--- | :--- | :--- | :--- |
| **Determinism & Local Monotonicity** | $100\%$ deterministic; strictly locally monotonic via exponential saturation (`0.18`, `0.35`) without global $N_V / F_{\text{ws}}$ | $100\%$ deterministic; linear topology cap at `20` saturates early; no path weighting | Deterministic (eviction) / $0$ cold-start protection (in-degree) |
| **Single-Axis Core & Ancestor Protection** | Asymmetric `0.55/0.45` structural blend + `impactTier` guard + `Post-Order DFS` Gated `EE2` | Symmetric `(C+R)/2` averaging; no upward `EE2` inheritance | None |
| **Grounding & Drift Sensitivity** | Explicit `W_grounding*` (`[0, 7]`) and `W_empirical*` (`[0, 5]`) with `ownBodyHash` drift attenuation | Omitted | Omitted |
| **Ambiguous Link & Override Safety** | Three-zone `0.45 / 0.70` routing + `tier2ModelId` escalation + `is_explicit_user_override_request` dual check + `Node 9` `CONSTRAINED_BY_PRIOR` routing | Binary threshold without confidence zoning or dual override check | None |
| **Candidate Retrieval Complexity & Signal Fidelity** | Single-pass $O(N)$ BM25 + `technicalConstraints` + `breadcrumb LCA` + `IDF Jaccard` + `K = 6` | $O(A \cdot N)$ per-assumption BM25; slug-prefix heuristic; `K = 8` | None |

### 4.1. Analytical Formula Verification Checks *(Not Executed Vitest Test Suites)*

The following **analytical formula verification checks** validate numerical bounds and threshold behavior of `WEIGHT_HYPERPARAMS` (`36 / 22 / 20 / 10 / 7 / 5`) by direct algebraic evaluation *(not executed Vitest test suites)*:

| Scenario | $W_{\text{base}}$ | $W_{\text{eff}}$ | Component Breakdown (`struct + prov + topo + surf + ground + emp`) | Analytical Gate Outcome |
| :--- | :---: | :---: | :--- | :--- |
| **S1:** Cold-start core (`HITL`, 0 deps) | `66` | `66` | `34 + 22 + 0 + 3 + 7 + 0` | Protected at cold start (`>= 50 -> ESCALATE_TO_HITL`) |
| **S2:** Escalated core (`SYSTEM1_ESCALATED_DIRECT`) | `60` | `60` | `31 + 18 + 0 + 5 + 6 + 0` | Protected (`>= 50 -> ESCALATE_TO_HITL`) |
| **S2b:** Symmetric boundary core (`C=1.5, R=1.5, m=0.30`) | `51` | `51` | `29 + 13 + 0 + 3 + 6 + 0` | Clears `50` threshold (`ESCALATE_TO_HITL`) |
| **S2c:** Asymmetric boundary core (`C=1.5, R=0.2, m=0.30`) | `45` | `45` | `23 + 13 + 0 + 3 + 6 + 0` | Protected by `impactTier === "CORE_ARCHITECTURAL"` (`ESCALATE_TO_HITL`) |
| **S3:** Low coupling / high rollback (`C=0.4, R=1.9`) | `55` | `55` | `29 + 14 + 3 + 3 + 6 + 0` | Asymmetric `0.55/0.45` blend keeps weight `>= 50` |
| **S4:** Conservative peripheral (`C=0.4, R=0.3, 0 deps`) | `23` | `23` | `13 + 1 + 0 + 3 + 6 + 0` | Below `25` (`LOCALIZED_OVERRIDE`) |
| **S5:** Medium hub (`3d, 2i` $\implies D_{\text{eff}}=4.0$) | `67` | `67` | `27 + 14 + 10 + 8 + 6 + 2` | Locally monotonic under workspace growth |
| **S6:** Large hub (`8d, 10i` $\implies D_{\text{eff}}=13.0$) | `79` | `79` | `27 + 14 + 18 + 10 + 6 + 4` | `+12` separation above `S5` without early saturation |
| **S7:** Refinement-only parent (`4 SOFT, 0 HARD` $\implies D_{\text{eff}}=1.8$) | `49` | `49` | `19 + 13 + 6 + 5 + 6 + 0` | `W_topo = 6` reflects soft-alignment coupling |
| **S8a:** Cosmetic section edit (`ownBodyHash` verified) | `57` | `57` | `30 + 13 + 3 + 3 + 6 + 2` | Zero false grounding attenuation |
| **S8b:** Confirmed semantic drift (`ownBodyHash` mismatch) | `51` | `51` | `30 + 13 + 3 + 3 + 2 + 0` | Controlled `-6` attenuation; restored on `driftResolvedAt` |
| **S9:** Light foundational ancestor (`Hard EE2=72, conf>=0.85`) | `40` | `72` | `15 + 13 + 3 + 3 + 6 + 0` (`W_eff` promoted via `Post-Order DFS`) | Ancestor protected at `72`; `W_base = 40` preserved for `W_context` |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Eliminates single-axis core under-weighting, prevents stale `W_eff` reads on multi-hop `HARD_PREREQUISITE` chains, isolates permanent `impactTier` from transient conformal risk escalations, prevents sibling contamination via `baseTotal` vs. `effectiveTotal` separation, enforces metered `Node 4` execution and non-mutating `invalidation.ts` purity, and reduces candidate-retrieval complexity to $O(N)$ per batch.
- **Negative / Operational Trade-off:** `decisions.ledger.json` (`DecisionLedgerDocument`) must persist `baseTotal`, `effectiveTotal`, `grounding`, `empirical`, `confirmationCount`, `semanticDrift`, and `AnchoredSectionTarget.relativePath` *(Planned / New)*, and `RelationalLinkPairInputSchema` expands prompt payload size slightly to include `selectionRationale`, `evaluatedAlternatives`, and `affectedSections`.

### 5.2. Prior-ADR Conflict Reconciliation
- **[`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§5.2) & prior `ADR-014`:** Superseded by the six-component `W_base` / `W_eff` formula, `Post-Order DFS` Gated Hard-Edge `EE2`, three-zone `0.45 / 0.70` confidence routing, and `is_explicit_user_override_request` dual safety check.
- **[`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)* & [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*:** `Node 5` reads `baseTotal` ($W_{\text{base}}$) from `ProvisionalLedgerProjection` for $W_{\text{context}}$ while `Node 7` owns the authoritative `isLoadBearing` SSOT after `Post-Order DFS` and `Node 4` merges `conflictingAssumptionIds: string[]` per `priorNode.decisionId` (leaving `overrideReason` on `ClarificationResponseSchema` per [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) *(Planned / New)*).

### 5.3. Migration Trigger (When to Revisit)
Revisit the `WEIGHT_HYPERPARAMS` coefficients (`36 / 22 / 20 / 10 / 7 / 5`), `0.45 / 0.70` confidence zone boundaries, `maxCandidatesPerAssumption = 6`, or `25 / 40 / 50` gate thresholds if operational telemetry indicates that the combined `Joint HITL Rate` exceeds the **`<= 30%–35%`** monitoring target across normal workspace sessions.
