# ADR-021: Dual-Space Conformal Triage, Pass-2 Midpoint APS, Epistemic Safety Gates, and Guarded HITL Pruning

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-021` (`ELIXENT-ADR-021`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — Phase 4 Core Implemented (v0.33.0: triageIndependentNoul, triageComparativeChoice, Risk-Tier Isolation, Safety/Nogood Gates & computeHitlPruningMetadata in src/lib/jev/conformal-classifier.ts); Phase 5 Node 5/6 Wiring & @deprecated Facade Purge Implemented (v0.34.0); Phase 6 HITLQuestionCard Guarded Pruning & Pagination UI Implemented (v0.35.0)` |
| **Supersedes / Amends** | Supersedes the single-space `LAC` classifier in [`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2), [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§4.2), and `../../src/lib/jev/conformal-classifier.ts`; extends `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, and `../../src/components/agent/hitl-question-card.tsx` |
| **Governing Execution Plan** | `ELIXENT-EXECUTION-PLAN` |
| **Companion ADRs** | [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md) · [`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md) · [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) · [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)* · [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) *(Planned / New)* · [`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)* · [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) *(Planned / New)* |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/lib/jev/conformal-classifier.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/components/agent/hitl-question-card.tsx` |

## 1. Context & Problem Diagnosis

In `Node 5` (`jev_conformal_scorer_node` in `../../src/core/agent/nodes/jev-scoring-nodes.ts`), pure deterministic conformal mathematics adjudicates `System 1` decision-model probabilities before dispatching to `gateG05` ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)). Evaluating the existing `classifyDecisionConformalAPS` baseline (`../../src/lib/jev/conformal-classifier.ts`) against multi-provider `SystemOneProvider` primitives ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)*) and multi-wave truth maintenance ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)*) identifies six structural requirements:

1. **Dual-Space Probability Geometry (`[0, 1]^M` vs. Simplex $\Delta^{M-1}$):**
   - `System 1` models emit two mathematically distinct primitives: independent marginal viability scores (`noul` $\in [0, 1]^M$, where $\sum_k p_k \in [0, M]$) and comparative forced-choice distributions (`choice` on the probability simplex $\Delta^{M-1}$, where $\sum_k p_k \approx 1$).
   - The current `classifyDecisionConformalAPS` baseline divides all option probabilities by `1 - pAbstain` and applies `1 - normProb` (`LAC`), which pushes independent `noul` marginals above `1.0` (producing negative nonconformity scores) and lacks normalization validation for `choice` distributions.
2. **Containment Preservation Under Sharp Models and Permission Offsets:**
   - Coupled-nested dual-score conformal prediction ($\mathcal{C}_{\text{in}}(x) \subseteq \mathcal{C}_{\text{out}}(x)$) can suffer algebraic containment inversions when a sharp-probability model yields $\tau_{\text{out}}^{\text{base}} > 0.98$ or when `full_auto` mode applies a negative threshold offset ($\delta_{\text{mode}} = -0.02$) without an upper cap on $\tau_{\text{out}}$.
3. **Pass-2 Replay Determinism and Coverage Preservation:**
   - Standard Adaptive Prediction Sets (`APS`, Romano et al., 2020) uses randomized uniform tie-breaking $u \sim \text{Uniform}(0, 1)$, which violates `ADR-010` replay determinism. Meanwhile, Regularized APS (`RAPS`, Angelopoulos et al., 2021) targets large label spaces ($K \approx 1{,}000$) and, when paired with an artificial `0.995` quantile cap, truncates $\hat{q}_{\text{RAPS}} > 1.0$ and breaks empirical coverage. Furthermore, enabling Pass-2 auto-approval for `STRICT_05` decisions before collecting conditional calibration on escalated sets risks elevated core error rates.
4. **Isolation of Permanent `impactTier` from Transient Conformal Risk:**
   - Escalating a decision's conformal risk tier due to transient scoring uncertainty (`score.confidence < 0.65`) or reopening (`isReopenedDecision`) must not permanently inflate `impactTier` (`CORE_ARCHITECTURAL`) or `isLoadBearing` in `decisions.ledger.json` ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)). Additionally, reading parent context weight $W_{\text{context}}$ from `state.governing_constraints` or `effectiveTotal` causes Wave-2 zeroing prior to `Node 7` commit and sibling contamination across parallel branches.
5. **Epistemic Grounding, Document Conflict, and `ScopedSemanticNogood` Enforcement:**
   - Heading-only search stubs (`listHeadingsTree`) can populate `workspaceEvidence` without body text, allowing high-probability predictions to bypass grounding checks. Direct and conservative approvals also require deterministic enforcement against workspace document conflicts, active `ScopedSemanticNogood` records ([`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) *(Planned / New)*), and `Cross-Primitive Agreement` (`Noul` vs. `Choice`).
6. **Schema-Safe `HITL` Option Pruning and Queue Aggregation:**
   - Presenting all `3–4` options on `HITL` clarification cards adds cognitive overhead when conformal triage narrows viable candidates to $\mathcal{C}_{\text{out}}$, yet unconditional pruning violates `ClarificationQuestionItemSchema` (`options.min(2)` in `../../src/core/agent/schemas/decision-schemas.ts`) whenever $|\mathcal{C}_{\text{out}}| \le 1$. Moreover, `buildQuestionQueue` (`../../src/core/agent/nodes/hitl-nodes.ts`) must merge `question_queue`, `unresolved_ledger`, and `unapprovedDeletions` without early-return truncation under a bounded queue capacity.

## 2. Decision

We adopt **Dual-Space Conformal Risk Triage, Pass-2 Midpoint APS, Epistemic Safety Gates, and Guarded HITL Pruning** *(Planned / New)* inside `../../src/lib/jev/conformal-classifier.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, and `../../src/components/agent/hitl-question-card.tsx`.

```mermaid
flowchart TD
    IN["Decision Evaluation Item + ProvisionalLedgerProjection + state.nogoods"] --> RISK["Compute W_context (baseTotal) & R_struct<br/>Permanent impactTier vs. Transient conformalRiskTier"]
    RISK --> P1["Pass 1: triageIndependentNoul ([0,1]^M)<br/>Clamp p_k in [0,1]; Double-Capped tau_out <= tau_in <= 0.98"]
    P1 --> GATES{"Pass-1 Epistemic Safety & Nogood Gates"}

    GATES -- "bodyEvidenceCount === 0 => g_eff = min(g, 0.45)<br/>Vacuum / Joint Grounding < 0.50" --> VAC{"revalidationOrigin ==<br/>ATMS_STALE_RESCORE?"}
    VAC -- "Yes & not regenerated" --> REGEN["REGENERATE_OPTION_SPACE (Node 3, <= 1/dec)"]
    VAC -- "No & searchLoop < 3" --> SEARCH["TRIGGER_SEARCH_LOOP (Node 2, G05_VACUUM)"]
    VAC -- "Otherwise" --> HITL_V["ESCALATE_HITL_VACUUM (Node 6)"]

    GATES -- "Active ScopedSemanticNogood Hard Veto" --> HITL_N["ESCALATE_HITL_NOGOOD (Node 6)<br/>(Blocks APPROVE_DIRECT & APPROVE_CONSERVATIVE)"]
    GATES -- "Overconfidence (p_1 > 0.90 & g_eff < 0.65)<br/>OR Workspace Conflict >= 0.65" --> HITL_C["Escalate to Node 6 (HITL)<br/>(Block APPROVE_DIRECT)"]

    GATES -- "All Safety Gates Pass" --> RULE1{"|C_in| == |C_out| == 1 AND<br/>m >= 0.20 AND Noul == Choice?"}
    RULE1 -- "Yes" --> DIR1["APPROVE_DIRECT<br/>(SYSTEM1_PRIMARY_DIRECT)"]
    RULE1 -- "No: RELAXED_20 & !isReopened &<br/>1 <= |C_out| <= 2 & m >= 0.15" --> CONS["APPROVE_CONSERVATIVE<br/>(SYSTEM1_CONSERVATIVE)"]
    RULE1 -- "No: p_1 >= tau_floor (0.30)" --> P2["Pass 2: triageComparativeChoice (Simplex)<br/>Strict Z Check + Midpoint APS (u=0.5, lambda=0, cap 1.0)"]

    P2 -- "Z <= 1e-6 | NaN | |Z-1| > 0.15" --> HITL_F["Fail-Closed to HITL (Node 6)"]
    P2 -- "Valid Z: Check Safe Default & Margin" --> P2_DEC{"STRICT_05 Day-1 Safe Default<br/>(enablePass2StrictAutoApproval?)"}
    P2_DEC -- "Day-1 (false) or Margin Unmet" --> PRUNE{"Guarded HITL Pruning:<br/>|C_out| >= 2?"}
    P2_DEC -- "MODERATE_10 (m >= 0.18 + 0.5*delta_eff)<br/>OR STRICT_05 Unlocked (m >= 0.30 + delta_eff)" --> DIR2["APPROVE_DIRECT<br/>(Pass-2 Provenance)"]

    PRUNE -- "Yes (|C_out| >= 2)" --> HITL_P["HITL Card: C_out Primary<br/>(+ Collapsed 'Show all options' Toggle)"]
    PRUNE -- "No (|C_out| <= 1)" --> HITL_ALL["HITL Card Displays All 3-4 Options<br/>(+ Candidate Badge)"]
```

### 2.1. Dual-Space Primitive Separation *(Planned / New)*

`../../src/lib/jev/conformal-classifier.ts` separates `noul` and `choice` evaluation into two type-distinct pure functions (`0` LLM calls, `< 1 ms`):

1. **`triageIndependentNoul` ($[0, 1]^M$):**
   - Clamps each independent marginal probability without any division by $1 - p_{\text{abstain}}$:
     $$p_k = \text{clamp}_{[0, 1]}\!\big(p_{\text{noul}}(a_k \mid x)\big)$$
   - Eliminates probability overflow ($> 1.0$) and negative nonconformity scores when $\sum_k p_k > 1 - p_{\text{abstain}}$.
2. **`triageComparativeChoice` (Simplex $\Delta^{M-1}$):**
   - Evaluates comparative probabilities over $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$ on `targetModelId = config.tier2ModelId ?? config.primaryModelId` ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)*).
   - Enforces the **Strict Simplex $Z$ Check**:
     $$Z = \sum_{k} \max(0, p_k)$$
     If $Z \le 10^{-6}$, `Number.isNaN(Z)`, or $|Z - 1| > 0.15$, the decision **fails closed** immediately to `HITL`; otherwise probabilities are normalized via $\tilde{p}_k = p_k / Z$.

### 2.2. Pass-1 Double-Capped Post-Offset Coupled-Nested `Noul` *(Planned / New)*

Using offline-calibrated dual nonconformity scores ([`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) *(Planned / New)*, $N_0 \ge 200$):

$$s^+(x, a_k) = 1 - p_k \quad (y_k = 1), \qquad s^-(x, a_k) = p_k \quad (y_k = 0)$$

Base acceptance and exclusion thresholds are computed from the calibrated $(1 - \alpha_{\text{out}})$ and $(1 - \alpha_{\text{in}})$ quantiles:

$$\tau_{\text{out}}^{\text{base}} = \max\!\left(\tau_{\text{floor}},\; 1 - \hat{q}^+_{1-\alpha_{\text{out}}}\right), \qquad \tau_{\text{in}}^{\text{base}} = \max\!\left(\tau_{\text{out}}^{\text{base}},\; \hat{q}^-_{1-\alpha_{\text{in}}},\; \tau_{\text{in,min}}\right)$$

- **Concrete Parameter Defaults & Bounds:**
  - $\tau_{\text{abstain}}$ (`TAU_ABSTAIN` in `../../src/lib/jev/conformal-classifier.ts`): **`0.25`** (paired with `MIN_EVIDENCE_GROUNDING = 0.50`).
  - $\tau_{\text{floor}}$: **`0.30`** default lower bound on Pass-1 viability, bounding $\tau_{\text{out}} \in [0.30, 0.98]$.
  - $\tau_{\text{in,min}}$: Model- and tier-calibrated lower floor bounded within $[\tau_{\text{out}}^{\text{base}}, 0.98] \subseteq [0.30, 0.98]$, guaranteeing $\tau_{\text{in}}^{\text{base}} \ge \tau_{\text{out}}^{\text{base}}$.

To prevent algebraic containment inversion when $\tau_{\text{out}}^{\text{base}} > 0.98$ (e.g., sharp models with $p_{\text{noul}} \in [0.01, 0.99]$) or under `full_auto` negative offsets, both $\tau_{\text{out}}$ and $\tau_{\text{in}}$ are **double-capped at `0.98`** after applying the dual-layer drift tightening $\delta_{\text{eff}} = \max(\delta_{\text{global}}, \delta_{\text{user}}) \in [0, 0.12]$ and permission-mode offset $\delta_{\text{mode}} \in \{\text{safe}: +0.02,\; \text{semi\_auto}: 0,\; \text{full\_auto}: -0.02\}$:

$$\tau_{\text{out}} = \min\!\left(0.98,\; \max\!\left(0.30,\; \tau_{\text{out}}^{\text{base}} - \delta_{\text{eff}}\right)\right)$$

$$\tau_{\text{in}} = \min\!\left(0.98,\; \max\!\left(\tau_{\text{out}},\; \tau_{\text{in}}^{\text{base}} + \delta_{\text{eff}} + \delta_{\text{mode}}\right)\right)$$

$$\mathcal{C}_{\text{out}}(x) = \{a_k : p_k \ge \tau_{\text{out}}\}, \qquad \mathcal{C}_{\text{in}}(x) = \{a_k : p_k > \tau_{\text{in}}\}$$

- **Algebraic Containment Invariant:** Because $\tau_{\text{out}} \le \tau_{\text{in}} \le 0.98$ holds by construction across all $\tau_{\text{out}}^{\text{base}}, \tau_{\text{in}}^{\text{base}}, \delta_{\text{eff}}$, and $\delta_{\text{mode}}$, $\mathcal{C}_{\text{in}}(x) \subseteq \mathcal{C}_{\text{out}}(x)$ holds deterministically with **`0` containment violations**.

### 2.3. Pass-2 Uncapped `Deterministic Midpoint APS (u=0.5, λ=0)` & `Day-1 Safe Default` *(Planned / New)*

For decisions unresolved in Pass 1 with $p_{(1)} \ge \tau_{\text{floor}}$ (`0.30`) and satisfied grounding gates, `triageComparativeChoice` orders normalized options $\tilde{p}_{(1)} \ge \tilde{p}_{(2)} \ge \dots$ and evaluates **Deterministic Midpoint APS ($u = 0.5, \lambda = 0$)** without an artificial `0.995` cap (natural cap `1.0`):

$$E_{\text{APS}}(x, a_{(r)}) = \sum_{j=1}^{r-1} \tilde{p}_{(j)} + 0.5 \cdot \tilde{p}_{(r)} \in [0, 1]$$

$$\mathcal{C}_{\text{choice}}(x) = \{a_{(1)}\} \cup \left\{a_{(r)} : E_{\text{APS}}(x, a_{(r)}) \le \min\!\left(1.0,\; \hat{q}_{\text{APS}}^{\text{cond}} + 0.8 \cdot \delta_{\text{eff}}\right)\right\}$$

- **Replay Safety & Rationale for `u = 0.5, λ = 0`:** Fixing $u = 0.5$ eliminates stochastic tie-breaking (`ADR-010` replay safety). Setting $\lambda = 0$ avoids `RAPS` size regularization designed for $K \approx 1{,}000$ classes ($M \in \{3, 4\}$ here), while removing the `0.995` cap preserves full coverage up to `1.0`. *(If comparative benchmarks later evaluate $\lambda > 0$, the upper cap must expand to $1 + \lambda(M - k_{\text{reg}})$ to avoid quantile truncation.)*
- **Conditional Calibration & `Day-1 Safe Default`:**
  - $\hat{q}_{\text{APS}}^{\text{cond}}$ is calibrated conditionally on escalated Pass-1 decisions (`N_0,pass2 >= 200`) using the exact candidate set $\mathcal{C}_{\text{out}} \cup \{\text{"equally\_viable\_user\_preference"}\}$ to preserve conditional exchangeability.
  - **Day-1 Policy (`enablePass2StrictAutoApproval = false`):** `STRICT_05` auto-approval is restricted exclusively to Pass 1. In Pass 2, `STRICT_05` decisions are only ranked and pruned for `HITL` cards.
  - **Pass-2 Auto-Approval Criteria:** Requires winner $\ne \text{"equally\_viable\_user\_preference"}$, $p(\text{"equally\_viable\_user\_preference"}) < 0.15$, $|\mathcal{C}_{\text{choice}}| = 1$, and comparative margin $m_{\text{comp}} = \tilde{p}_{(1)} - \tilde{p}_{(2)}$ satisfying:
    $$m_{\text{comp}} \ge \begin{cases} 0.30 + \delta_{\text{eff}} & \text{if } \text{STRICT\_05} \;\land\; \text{enablePass2StrictAutoApproval} = \text{true} \\ 0.18 + 0.5\,\delta_{\text{eff}} & \text{if } \text{MODERATE\_10} \end{cases}$$
  - **Unlock Gate (`enablePass2StrictAutoApproval = true`):** Permitted only after `N_0,pass2 >= 200` escalated decisions on $\mathcal{C}_{\text{out}} \cup \{\text{"equally\_viable\_user\_preference"}\}$ achieve `CoreErr <= 2.0%`.
  - **Provenance Assignment:** Pass-2 auto-approvals record `provenance = "SYSTEM1_ESCALATED_DIRECT"` when executed on `tier2ModelId`, or `"SYSTEM1_PRIMARY_DIRECT"` when executed on `primaryModelId`.

### 2.4. Transient `conformalRiskTier` Isolation & `ProvisionalLedgerProjection` Context *(Planned / New)*

To eliminate Wave-2 zeroing before `Node 7` atomic commit and prevent sibling contamination across parallel branches ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)*):

1. **Parent Context Weight ($W_{\text{context}}$):** `Node 5` constructs `projected = buildProvisionalLedgerProjection(state.master_ledger, state.scored_decisions)` and reads `baseTotal` ($W_{\text{base}}$, never `effectiveTotal`):
   $$W_{\text{context}} = \max\!\Big(\{0\} \cup \big\{\text{projected}[p].\text{changeWeight?.baseTotal} : p \in \text{dependsOnDecisionIds} \;\land\; \text{projected}[p].\text{lifecycleStatus} = \text{IN}\big\}\Big)$$
2. **Intrinsic Structural Risk ($R_{\text{struct}}$) & Permanent `impactTier`:**
   $$R_{\text{struct}}(C, R, W_{\text{context}}) = \min\!\left(2,\; \max\!\left(C,\; R,\; \frac{C + R}{1.8}\right) + 0.25 \cdot \frac{W_{\text{context}}}{100}\right)$$
   $$\text{impactTier} = (R_{\text{struct}} \ge 1.5) \;?\; \text{"CORE\_ARCHITECTURAL"} : \text{"PERIPHERAL"}$$
   `Node 5` sets provisional `isLoadBearing = (impactTier === "CORE_ARCHITECTURAL")`; `Node 7` (`ledger_commit_node`) persists the authoritative SSOT value `isLoadBearing = (W_eff >= 50 || impactTier === "CORE_ARCHITECTURAL")` ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)).
3. **Transient `conformalRiskTier` (Local to `Node 5` Only):**
   - `STRICT_05`: $R_{\text{struct}} \ge 1.5 \lor \text{isReopenedDecision}$, where `isReopenedDecision = (state.master_ledger[id]?.lifecycleStatus === "STALE")` (`APPROVE_CONSERVATIVE` is strictly prohibited). **Intentional `Day-1` Conservative Scope:** Defining `isReopenedDecision` via `lifecycleStatus === "STALE"` intentionally applies transient `STRICT_05` to both directly reopened parent decisions and cutoff-failed `STALE` dependent children re-queued via `ATMS_STALE_RESCORE` (while `SEMANTIC_EARLY_CUTOFF` filters unaffected children before `Node 5`, and permanent `impactTier` remains isolated). Distinguishing `isDirectReopenedParent` vs. `isCascadeStaleChild` is designated as the Gate #7 fallback lever in [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) if `Joint HITL Rate` exceeds `30%–35%`.
   - `MODERATE_10`: $1.0 \le R_{\text{struct}} < 1.5$.
   - `RELAXED_20`: $R_{\text{struct}} < 1.0$.
   - **Uncertainty Escalation:** If `score.confidence < 0.65` on `coupling_level` or `rollback_cost`, `conformalRiskTier` escalates by `+1` tier (`RELAXED_20 -> MODERATE_10`, `MODERATE_10 -> STRICT_05`). Transient escalations **never** mutate permanent `impactTier`.

### 2.5. Pass-1 Epistemic Safety, `ScopedSemanticNogood`, & Cross-Primitive Gates *(Planned / New)*

Pass 1 enforces four epistemic safety gates plus `Cross-Primitive Agreement` before any automated approval:

1. **Body-Level Evidence Guard & Normalized Grounding Input:** Each `SearchReportEvidence` item carries `evidenceKind: "section_body" | "lexical_match" | "heading_stub"` with deterministic merge priority `section_body(3) > lexical_match(2) > heading_stub(1)` in `reduceSearchReport`. Let `bodyEvidenceCount` denote the count of items with `evidenceKind !== "heading_stub"`. Base grounding $g(x) \in [0, 1]$ is obtained from `SystemOneProvider`'s `evidence_grounding` (`score`) normalized as $\text{clamp}_{[0, 1]}(\text{raw\_score} / (K - 1))$ ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)), and $p_{\text{abstain}} \in [0, 1]$ is obtained from the independent `insufficient_evidence` (`noul`) predicate ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)). If `bodyEvidenceCount === 0`, effective grounding is capped:
   $$g_{\text{eff}} = \min\!\big(g(x),\; 0.45\big)$$
2. **Vacuum / Joint Grounding Gate:** If any condition holds:
   $$p_{(1)} < \tau_{\text{floor}} \;\lor\; p_{\text{abstain}} \ge \tau_{\text{abstain}} \;\lor\; g_{\text{eff}} < 0.50 \;\lor\; (1 - p_{\text{abstain}}) \cdot g_{\text{eff}} < 0.50$$
   (with $\tau_{\text{floor}} = 0.30$ and $\tau_{\text{abstain}} = 0.25$), Pass 2 (`Choice`) is bypassed programmatically:
   - If `revalidationOrigin === "ATMS_STALE_RESCORE"` and the decision is not in `state.regenerated_decision_ids`, route via `gateG05` to `REGENERATE_OPTION_SPACE` (`Node 3`, `<= 1` per decision); if already regenerated, `ESCALATE_HITL_VACUUM`.
   - Otherwise, if deterministic search criteria hold (`search_loop_count < 3` and `hitStepCeiling || hasUnreadAffectedSection || deltaEvidenceCount > 0`), dispatch `TRIGGER_SEARCH_LOOP` (`searchLoopOrigin = "G05_VACUUM"`); else `ESCALATE_HITL_VACUUM`.
3. **Overconfidence Alarm:** If $p_{(1)} > 0.90 \land g_{\text{eff}} < 0.65$, block `APPROVE_DIRECT` and escalate to `Node 6` (`HITL`).
4. **Workspace Conflict & `ScopedSemanticNogood` Hard Veto:**
   - **Workspace Conflict:** `has_conflicting_workspace_evidence >= 0.65` blocks `APPROVE_DIRECT` and escalates to resolve contradictory documents (with vault-redacted `activeNogoodPrinciples` injected into context).
   - **`ScopedSemanticNogood` Hard Veto ([`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) *(Planned / New)*):** `triageIndependentNoul` deterministically checks candidate options against `state.nogoods` (`status === "ACTIVE"` where all co-occurring participant decisions are `IN` in `projected`), **blocking both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`** and routing directly to `ESCALATE_HITL_NOGOOD` unless `RESOLVED_BY_BRIDGE` or `OVERRIDDEN_BY_HITL`.
5. **Cross-Primitive Agreement & Pass-1 Approval Rules:**
   - **`APPROVE_DIRECT`:** $|\mathcal{C}_{\text{in}}| = |\mathcal{C}_{\text{out}}| = 1 \land (p_{(1)} - p_{(2)} \ge 0.20) \land$ `Noul` winner == `Choice` winner in the same shared-state pass $\land$ all safety gates pass (`provenance = "SYSTEM1_PRIMARY_DIRECT"`). Including the auxiliary `Choice` question in the shared-state pass adds `~0.5%` marginal token cost.
   - **Cross-Primitive `Jaggedness` Downgrade:** If empirical disagreement between `Noul` and `Choice` winners on clear decisions exceeds `25%` on a model due to `Cross-Primitive Jaggedness`, the hard `AND` agreement requirement is downgraded to a `tier2ModelId` escalation trigger (when configured) or comparative-only evaluation.
   - **`APPROVE_CONSERVATIVE`:** Permitted only under `RELAXED_20` $\land \neg\text{isReopenedDecision} \land 1 \le |\mathcal{C}_{\text{out}}| \le 2 \land (p_{(1)} - p_{(2)} \ge 0.15) \land$ all safety and nogood gates pass (`provenance = "SYSTEM1_CONSERVATIVE"`, `isLoadBearing = false`).

### 2.6. Guarded `HITL` Option Pruning, Non-Destructive Disclosure & Queue Pagination *(Planned / New)*

In `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/schemas/decision-schemas.ts`, and `../../src/components/agent/hitl-question-card.tsx`:
- **Schema-Guarded Pruning with Collapsed `"Show all options"` Disclosure (`ClarificationQuestionItemSchema.min(2)`):**
  - When $|\mathcal{C}_{\text{out}}| \ge 2$, `hitl-question-card.tsx` displays $\mathcal{C}_{\text{out}}$ members as the primary visible choices (preserving the default cognitive-load reduction) **and** retains outside-$\mathcal{C}_{\text{out}}$ alternatives behind an optional collapsed disclosure control (`"Show all options"`) whenever `allOptions.length > C_out.length`. Selecting any expanded outside-$\mathcal{C}_{\text{out}}$ option records a confirmed $\mathcal{C}_{\text{out}}$ coverage miss for [`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) (§2.2 purified drift monitor and §2.3 silent auxiliary telemetry), ensuring $\mathcal{C}_{\text{out}}$ failures remain structurally observable across all escalated decisions.
  - When $|\mathcal{C}_{\text{out}}| \le 1$ (e.g., vacuum, overconfidence, nogood, or conflict escalations), all `3–4` original options are displayed directly with a `Candidate` badge on any $\mathcal{C}_{\text{out}}$ member, guaranteeing zero violations of `ClarificationQuestionItemSchema` (`options: z.array(CanonicalOptionSchema).min(2).max(4)` in `../../src/core/agent/schemas/decision-schemas.ts`).
- **Queue Aggregation & Pagination:** `buildQuestionQueue` merges `question_queue`, `unresolved_ledger`, and `unapprovedDeletions` without early return, bounded by `QuestionQueueSchema.max(12)` (aligned with `createCanonicalDecisionBatchSchema.max(12)` in [`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)) with paginated UI rendering (`5` questions per page in `../../src/components/agent/hitl-question-card.tsx`).

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the conformal scoring, risk-tier isolation, and HITL pruning mechanism (`Ceteris Paribus`), all alternatives are evaluated while holding `SystemOneProvider` batching ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)), offline calibration & drift monitoring ([`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md)), and `Elixent HTMS` graph topology ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)) constant:

1. **Alternative 1: Single-Space `LAC` Baseline with `1 - pAbstain` Division (`classifyDecisionConformalAPS`)**
   - *Rejection Rationale:* Assumes a normalized simplex and breaks on independent `noul` marginals ($\sum_k p_k > 1 - p_{\text{abstain}}$ yields $p_k > 1.0$ and negative nonconformity scores). In modeled synthetic regime simulations (`T = 0.45` confidence shift), single-space `LAC` suffered `11.57%` `CoreErr` and lacked `Cross-Primitive Agreement`, `bodyEvidenceCount` grounding caps, and `ScopedSemanticNogood` hard vetoes.
2. **Alternative 2: Pure Deterministic `APS` ($u = 1$, Romano et al., 2020)**
   - *Rejection Rationale:* Evaluating only on `Simplex` misses independent `noul` viability signals; additionally, fixing $u = 1$ without midpoint smoothing produces over-conservative prediction sets (`~97%` modeled coverage) that suppress Pass-1/Pass-2 automation (`48.3%` modeled `Auto%`) without improving safety over Pass-1 gated `Noul`.
3. **Alternative 3: Online `RAPS-ACI` (Gibbs & Candès, 2021)**
   - *Rejection Rationale:* Requires live ground-truth label feedback $y_t$ after every automated decision to update adaptive quantiles. In Elixent, auto-approved architectural decisions have no immediate ground-truth oracle, and `GhostHunk` / `Ctrl+Z` signals are noisy prose/UI events rather than decision-level labels.
4. **Alternative 4: Coupled `Noul` + `0.995`-Capped `RAPS` without `0.98` $\tau_{\text{out}}$ Cap**
   - *Rejection Rationale:* Without an upper `0.98` cap on $\tau_{\text{out}}$, sharp models ($\tau_{\text{out}}^{\text{base}} > 0.98$) or `full_auto` negative offsets ($\delta_{\text{mode}} = -0.02$) invert $\tau_{\text{out}} > \tau_{\text{in}}$ and break $\mathcal{C}_{\text{in}} \subseteq \mathcal{C}_{\text{out}}$. Meanwhile, capping `RAPS` at `0.995` truncates $\hat{q}_{\text{RAPS}} > 1.0$ and dropped modeled coverage to `83.42%–89.89%`, while unguarded Pass-2 `STRICT_05` auto-approval raised modeled `CoreErr` under `T = 0.45` shift to `3.56%–4.14%`.
5. **Alternative 5 (Accepted): Dual-Space Double-Capped `Noul` + Uncapped `Midpoint APS (u=0.5, λ=0)` + `Day-1 Safe Default` + Guarded `HITL` Pruning**
   - *Selection Rationale:* Guarantees $\mathcal{C}_{\text{in}}(x) \subseteq \mathcal{C}_{\text{out}}(x)$ algebraically across all models and permission modes (`0` violations), preserves `ADR-010` replay determinism (`u = 0.5`), retains full `94.93%–95.03%` modeled coverage with natural `1.0` cap, isolates permanent `impactTier` from transient `conformalRiskTier`, enforces `ScopedSemanticNogood` hard vetoes (`ESCALATE_HITL_NOGOOD`), protects `STRICT_05` via `Day-1 Safe Default` until `N_0,pass2 >= 200` conditional calibration, and prunes `HITL` cards safely under `min(2)`.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion | Accepted (`Dual-Space Coupled Noul + Uncapped Midpoint APS + Day-1 Safe Default`) | Alternative 1 (`LAC` with `1 - p_abstain` Division) | Alternative 2 (`Pure Det. APS`, $u=1$) | Alternative 3 (`Online RAPS-ACI`) | Alternative 4 (`Coupled Noul + 0.995-Capped RAPS`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Dual-Space Compatibility (`Noul` $[0,1]^M$ + `Choice` $\Delta^{M-1}$)** | Full; algebraic containment $\mathcal{C}_{\text{in}} \subseteq \mathcal{C}_{\text{out}}$ (`0` violations under $\tau_{\text{out}} \le \tau_{\text{in}} \le 0.98$) | `Simplex` only (overflows on `Noul`) | `Simplex` only | `Simplex` only | Breaks containment in `full_auto` / $\tau_{\text{out}}^{\text{base}} > 0.98$ |
| **Replay Determinism (`ADR-010`)** | $100\%$ deterministic (`u = 0.5`) | $100\%$ deterministic | $100\%$ deterministic | Requires live $y_t$ feedback | $100\%$ deterministic |
| **Modeled Coverage (`N_cal=2,000, N_test=10,000, α=0.05`)** | **`94.93%–95.03%`** *(synthetic Monte Carlo regime, natural cap `1.0`)* | `~95%` *(synthetic Monte Carlo, Simplex only)* | `~97%` *(over-conservative)* | Variable under shift | **`83.42%–89.89%`** *(synthetic Monte Carlo; broken by `0.995` cap truncating $\hat{q} > 1.0$)* |
| **Modeled Automation Rate (`Auto%`, Ideal Regime)** | **`63.3%`** *(synthetic Monte Carlo, `N_test=9,000`, Pass-1 `STRICT_05`)* | `68.5%` *(synthetic Monte Carlo)* | `48.3%` *(synthetic Monte Carlo)* | `67.3%` *(synthetic Monte Carlo)* | `68.7%` *(synthetic Monte Carlo)* |
| **Modeled Core Error Under Shift (`T = 0.45`, `CoreErr%`)** | **`0.37%`** *(synthetic Monte Carlo Pass-1 ablation)* / `<= 2.0%` Gate | `11.57%` *(synthetic Monte Carlo)* | `0.00%` *(synthetic Monte Carlo, low `Auto%`)* | `1.00%` *(synthetic Monte Carlo)* | `3.56%–4.14%` *(synthetic Monte Carlo)* |
| **Guarded `HITL` Option Pruning** | **`3.67 -> 2.49`** (`-32%` options in synthetic Monte Carlo; `min(2)` preserved via $\|\mathcal{C}_{\text{out}}\| \ge 2$) | `3.67` (unpruned) | `3.67` (unpruned) | `3.67` (unpruned) | `2.49` (risks `min(2)` violation) |

> [!NOTE]
> **External-Validity Disclaimer:** All quantitative figures above (`94.93%–95.03%`, `63.3%`, `0.37%`, `3.67 -> 2.49 / -32%`, and comparator baselines) derive from modeled synthetic Monte Carlo regimes (`N_cal = 200`, `N_test = 9,000` across 6 regimes; `N_cal = 2,000`, `N_test = 10,000` coverage validation). They establish internal algebraic and simulation validity only and do not establish external production validity prior to conditional calibration (`N_0,pass2 >= 200` with `CoreErr <= 2.0%`).

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Guarantees $\mathcal{C}_{\text{in}}(x) \subseteq \mathcal{C}_{\text{out}}(x)$ algebraically across all models and permission modes, preserves `ADR-010` replay determinism, isolates permanent `impactTier` from transient risk escalations, prevents Wave-2 $W_{\text{context}}$ zeroing via `ProvisionalLedgerProjection`, enforces `ScopedSemanticNogood` hard vetoes against both direct and conservative approvals, and reduces `HITL` card clutter (`-32%` modeled options) while preserving `ClarificationQuestionItemSchema.min(2)` and `QuestionQueueSchema.max(12)`.
- **Negative / Operational Trade-off:** Restricting `STRICT_05` auto-approval to Pass 1 on Day-1 trades initial automation volume for core safety until `N_0,pass2 >= 200` conditional calibration samples are collected; `Node 5` must also carry `couplingLevel`, `rollbackCost`, `predictionSetOut`, `evaluatedByModelId`, and `conformalRiskTier` into downstream results.

### 5.2. Prior-ADR Conflict Reconciliation
- **[`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2) & [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§4.2):** Replace single-space `LAC` (`1 - p_tilde`) with dual-space `triageIndependentNoul` + `triageComparativeChoice` (`Midpoint APS u=0.5, λ=0`).
- **[`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md):** Aligns `gateG05` deterministic mixed-batch priority (`Node 2 -> Node 3 -> Node 6 -> Post-Settlement Gate`) with Pass-1 vacuum (`TRIGGER_SEARCH_LOOP` vs. `REGENERATE_OPTION_SPACE`) and Pass-2 `HITL` escalations.
- **[`ADR-013`](./adr_013_epistemic_framing_decoupling_system2_system1.md):** Preserves neutral pre-scoring options and post-adjudication rationale synthesis while adding `bodyEvidenceCount === 0` grounding caps.
- **[`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md):** Enforces strict separation between permanent `impactTier` ($R_{\text{struct}} \ge 1.5$), `Node 7` SSOT `isLoadBearing`, and transient `conformalRiskTier`, reading $W_{\text{context}}$ from `baseTotal`.
- **[`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)*:** Reads $W_{\text{context}}$ from `buildProvisionalLedgerProjection` and routes `ATMS_STALE_RESCORE` vacuum items to `REGENERATE_OPTION_SPACE` (`<= 1`/decision).
- **[`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) *(Planned / New)*:** Executes deterministic `Hard Veto -> ESCALATE_HITL_NOGOOD` inside `triageIndependentNoul` over `state.nogoods`, blocking both `APPROVE_DIRECT` and `APPROVE_CONSERVATIVE`.
- **[`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)*:** Consumes `SystemOneProvider` single-pass primitives (`noul`, `insufficient_evidence` for $p_{\text{abstain}}$, `choice`, $[0,1]$-normalized `evidence_grounding` `score / (K - 1)`, `requires_user_preference`, `has_conflicting_workspace_evidence`), aligns `QuestionQueueSchema.max(12)` with `createCanonicalDecisionBatchSchema.max(12)`, and resolves `targetModelId = tier2ModelId ?? primaryModelId`.
- **[`ADR-022`](./adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) *(Planned / New)*:** Consumes offline calibrated quantiles ($\hat{q}^+$, $\hat{q}^-$, $\hat{q}_{\text{APS}}^{\text{cond}}$) and $\delta_{\text{eff}} \in [0, 0.12]$, preserves $\mathcal{C}_{\text{out}}$ coverage-miss observability via the collapsed `"Show all options"` control, and designates `isDirectReopenedParent` vs. `isCascadeStaleChild` splitting as a Gate #7 fallback lever.

### 5.3. Migration Trigger (When to Revisit)
Revisit Pass-2 scoring or `enablePass2StrictAutoApproval` thresholds if:
1. `N_0,pass2 >= 200` conditional calibration on $\mathcal{C}_{\text{out}} \cup \{\text{"equally\_viable\_user\_preference"}\}$ fails `CoreErr <= 2.0%` (permanently locking Pass 2 to `HITL` ranking/pruning for `STRICT_05`);
2. Cross-primitive disagreement on clear decisions exceeds `25%` on a production model (triggering `tier2ModelId` escalation fallback); or
3. Combined `Joint HITL Rate` exceeds `30%–35%` across normal sessions ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)).
