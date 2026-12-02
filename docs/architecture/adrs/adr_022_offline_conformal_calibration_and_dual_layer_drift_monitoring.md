# ADR-022: Offline Paired Conformal Calibration Governance, Dual-Layer Drift Monitoring, and Popperian Falsification Gates

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-022` (`ELIXENT-ADR-022`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — Phase 4 Core Implemented (v0.33.0: CalibrationStore v2, Offline Table Validation, Dual-Layer userId Drift Monitor, Sybil Cap, Anti-Ratchet & Silent Auxiliary Telemetry in src/lib/jev/calibration-store.ts; calibrationPriors Retired from models.config.json & derivation.ts); Phase 5 Node 5/6 Drift & Telemetry Wiring & @deprecated Facade Purge Implemented (v0.34.0); Phase 6 HITLQuestionCard overrideReason Selector & Outside-Conformal Observability Implemented (v0.35.0); Phase 7 SystemOneProvider, Dual-Space Conformal & Popperian 7-Gate Verification Harness Verified (v0.36.0)` |
| **Supersedes / Amends** | Supersedes the online `HITL`-only empirical calibration loop (`MIN_EMPIRICAL_WINDOW_SIZE = 20` on `calibration:window:<modelId>`) and static `qHatCore05` / `qHatPeriph20` priors in `../../src/lib/jev/calibration-store.ts`, `../../src/config/models.config.json`, and `../../src/core/agent/nodes/hitl-nodes.ts`; extends `../../src/core/agent/schemas/decision-schemas.ts` (`ClarificationResponseSchema`) and `../../src/components/agent/hitl-question-card.tsx` |
| **Governing Execution Plan** | `ELIXENT-EXECUTION-PLAN` |
| **Companion ADRs** | [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md) · [`ADR-011`](./adr_011_multi_workspace_data_isolation_model.md) · [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) · [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md) · [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) *(Planned / New)* · [`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)* · [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)* |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/lib/jev/calibration-store.ts`, `../../src/config/models.config.json`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/components/agent/hitl-question-card.tsx`, `../../src/core/agent/nodes/hitl-nodes.ts`, `../../src/core/agent/nodes/jev-scoring-nodes.ts`, `../../src/server/db/schema/workspaces.ts` |

## 1. Context & Problem Diagnosis

Dual-space conformal triage ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*) and multi-provider `SystemOneProvider` routing ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)*) rely on calibrated nonconformity quantiles ($\hat{q}^+_{1-\alpha_{\text{out}}}$, $\hat{q}^-_{1-\alpha_{\text{in}}}$, $\hat{q}_{\text{APS}}^{\text{cond}}$) and runtime drift tightening ($\delta_{\text{eff}}$) to bound decision error rates. Governing conformal calibration and drift monitoring exclusively through the existing `CalibrationStore` (`../../src/lib/jev/calibration-store.ts`) introduces five structural vulnerabilities:

1. **Selection Bias and Calibration Collapse in Online `HITL`-Only Windows:**
   - The current `CalibrationStore` records nonconformity scores $s = 1 - p_{\text{user}}$ exclusively from escalated `HITL` resolutions (`../../src/core/agent/nodes/hitl-nodes.ts`) into a single `N = 200` window (`calibration:window:<modelId>`) and switches from static priors to empirical quantiles once `n >= 20`.
   - Because auto-approved decisions are excluded from `HITL`, the online window is conditioned on hard or ambiguous decisions rather than an exchangeable sample of the decision distribution. In modeled Monte Carlo simulations, this selection bias produces calibration collapse (`12.41%–18.02%` modeled core error), while `N_cal = 25` cold-start windows yield `7.77%` modeled core error.
   - Furthermore, static priors in `../../src/config/models.config.json` invert the conformal quantile ordering (`qHatCore05 < qHatPeriph20`, e.g., `0.08 < 0.22`), whereas `CalibrationStore.getQuantilePriors` computes `qHatCore05 >= qHatPeriph20` (`kCore` at `0.95` vs. `kPeriph` at `0.80`), creating an abrupt threshold jump when transitioning from static priors to `n = 20`.
2. **Absence of Conditional Pass-2 Calibration and Cold-Start Gating:**
   - Pass-2 comparative triage (`triageComparativeChoice` in [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*) evaluates escalated Pass-1 subsets $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$. Applying uncalibrated Pass-1 quantiles or enabling `STRICT_05` Pass-2 auto-approval prior to accumulating an exchangeable conditional calibration sample ($N_{0,\text{pass2}} \ge 200$) breaks conditional exchangeability.
3. **Arabic / RTL Locale Parity Blindness:**
   - ELIXENT supports Arabic/RTL workspace documents, yet unstratified calibration tables can mask cross-locale quantile divergence between English and Arabic/RTL evaluations—especially on `English-first` models (`typesafe/jev-1.13` / `1.14`).
4. **Unscoped Global Drift Windows Vulnerable to Sybil Attacks and Requirement Pivots:**
   - A global Redis window keyed solely by `modelId` (`calibration:window:<modelId>`) without per-user contribution caps allows a single adversarial or misbehaving `userId` to flood the shared window (`Sybil` poisoning).
   - Conversely, legitimate user requirement changes (`confirm_override` / `REQUIREMENT_PIVOT`) and noisy prose-level `GhostHunk` / `Ctrl + Z` rejections ([`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md)) are indistinguishable from genuine `MODEL_ASSESSMENT_ERROR` events unless explicitly classified, causing false-positive drift tightening.
   - Moreover, ELIXENT's workspace schema (`../../src/server/db/schema/workspaces.ts`) scopes workspaces by `userId` without a `tenantId` entity, so local drift isolation must bind directly to `userId`.
5. **Under-Reporting Bias in Explicit Override Telemetry and Ratchet Lock-Up:**
   - In production environments, users frequently leave optional override-reason selectors on their default value (`REQUIREMENT_PIVOT`), hiding real model drift from filtered error counters. At the same time, any drift tightening $\delta_{\text{eff}}$ that persists indefinitely after transient distribution shifts resolve (`Ratchet` effect) permanently suppresses automation.

## 2. Accepted Decision & Architectural Contract

We adopt **Offline Paired Conformal Calibration Governance, Purified Dual-Layer `userId`-Bound Drift Monitoring, Silent Auxiliary Drift Telemetry, `Anti-Ratchet` Decay, and 7 Popperian Falsification Gates (`Day-1 -> Day-60`)** *(Planned / New)* in `../../src/lib/jev/calibration-store.ts`, `../../src/config/models.config.json`, `../../src/core/agent/schemas/decision-schemas.ts`, `../../src/components/agent/hitl-question-card.tsx`, and `../../src/core/agent/nodes/hitl-nodes.ts`.

```mermaid
flowchart TD
    OFF["Offline Paired Calibration Set<br/>Pass 1: N_0 >= 200 (>= 30% Arabic/RTL)<br/>Pass 2 Conditional: N_0,pass2 >= 200 on C_out U {equally_viable}"] --> STRAT{"Gate #5 & Gate #6 Checks<br/>Bootstrap Var > +/-0.05 -> N_0 = 400<br/>Locale |Delta q_hat| > 0.05 -> Locale Split / gemini-decision-1"}
    STRAT --> TABLES["Calibrated Model Tables (q_hat+, q_hat-, q_hat_APS_cond)<br/>Per-Model (or Per-Model, Per-Locale if split)"]

    HITL["HITL Resolution & ClarificationResponseSchema<br/>overrideReason: MODEL_ASSESSMENT_ERROR | REQUIREMENT_PIVOT<br/>(Default: REQUIREMENT_PIVOT; GhostHunk/Ctrl+Z Excluded)"] --> FILTER{"Purified Drift Filter<br/>C_out Miss OR MODEL_ASSESSMENT_ERROR?"}

    FILTER -- "REQUIREMENT_PIVOT" --> TELEM["Silent Auxiliary Drift Telemetry<br/>Track out-of-C_out HITL rate & UNRESOLVED spike<br/>Emit Model Recalibration Alert (No Auto-Tightening)"]
    FILTER -- "Confirmed Miss / Error" --> GLOBAL["Global Drift Layer (N = 100)<br/>calibration:drift:global:modelId<br/>Sybil Cap: userId <= 5% (delta_global <= 0.008 under Sybil)"]
    FILTER -- "Confirmed Miss / Error" --> LOCAL["Local Client Drift Layer (N = 50, active at n_user >= 20)<br/>calibration:drift:user:modelId:userId<br/>Zero Cross-User Contagion (delta_user <= 0.12)"]

    GLOBAL --> EFF["Effective Tightening & Anti-Ratchet<br/>delta_eff = max(delta_global, delta_user) <= 0.12<br/>Sliding Window Decay as Old Failures Age Out"]
    LOCAL --> EFF

    TABLES --> NODE5["Node 5 Conformal Triage (ADR-021)<br/>Day-1 Safe Default -> Day-30..60 Gate #1..#7"]
    EFF --> NODE5
    NODE5 --> GATES{"7 Popperian Falsification Gates<br/>Gate #1..#7 Field Validation"}
    GATES -- "Gate #4: e_hat > 0.15 for > 2 windows at delta = 0.12" --> TELEM
```

### 2.1. Offline Paired Conformal Calibration & Arabic/RTL Stratification *(Planned / New)*

`../../src/lib/jev/calibration-store.ts` replaces online `HITL`-only quantile estimation (`MIN_EMPIRICAL_WINDOW_SIZE = 20`) with immutable offline-calibrated quantile tables registered per model in `../../src/config/models.config.json`:

1. **Mandatory Pass-1 Offline Sample Size ($N_0 \ge 200$):**
   - Each supported `SystemOneProvider` model (`google/gemini-decision-1`, `fastino/glide`, `typesafe/jev-1.13` / `1.14`, and future fine-tuned open models) is calibrated offline on an exchangeable paired dataset of $N_0 \ge 200$ labeled architectural decisions before enabling automated triage.
   - Dual nonconformity quantiles ($\hat{q}^+_{1-\alpha_{\text{out}}}$ for $s^+ = 1 - p_k$ on $y_k = 1$, and $\hat{q}^-_{1-\alpha_{\text{in}}}$ for $s^- = p_k$ on $y_k = 0$) are computed per risk tier (`STRICT_05`, `MODERATE_10`, `RELAXED_20`) with corrected monotonic ordering, eliminating the prior `qHatCore05 < qHatPeriph20` inversion in `../../src/config/models.config.json`.
   - Under **Popperian Gate #5**, if bootstrap resampling on the real calibration dataset exhibits quantile variance exceeding `±0.05` on $\hat{q}^+$ or $\hat{q}^-$ at $N_0 = 200$, the minimum offline calibration size MUST increase to **$N_0 = 400$** before enabling core automation.
2. **Conditional Pass-2 Offline Calibration ($N_{0,\text{pass2}} \ge 200$):**
   - Under `Day-1 Safe Default` ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*), `STRICT_05` auto-approval is disabled in Pass 2 (`enablePass2StrictAutoApproval = false`).
   - Pass-2 quantile $\hat{q}_{\text{APS}}^{\text{cond}}$ is calibrated conditionally on $N_{0,\text{pass2}} \ge 200$ real Pass-1 escalated decisions evaluated using the exact runtime option space $\mathcal{C}_{\text{out}}(x) \cup \{\text{"equally\_viable\_user\_preference"}\}$.
3. **Arabic / RTL Stratification (`>= 30%`) & Locale Partitioning (`|\Delta \hat{q}| > 0.05`):**
   - Both $N_0 \ge 200$ and $N_{0,\text{pass2}} \ge 200$ calibration sets MUST include **`>= 30%` Arabic/RTL workspace decisions**.
   - Under **Popperian Gate #6 (Arabic / Multilingual Parity)**, if the cross-locale quantile divergence $|\Delta \hat{q}^+|$ or $|\Delta \hat{q}^-|$ between Arabic/RTL and English evaluations exceeds **`0.05`** (`|\Delta \hat{q}| > 0.05`) on a model, calibration tables MUST be split into `Per-Model, Per-Locale` tables (`en` vs. `ar`), or Arabic/RTL traffic MUST be routed exclusively to multilingual `google/gemini-decision-1` ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)*).

### 2.2. Purified Dual-Layer Drift Monitoring, Sybil Isolation & `Anti-Ratchet` Decay *(Planned / New)*

Rather than mutating base quantiles online, `CalibrationStore` (`../../src/lib/jev/calibration-store.ts`) maintains a **Dual-Layer Purified Drift Monitor** bound to `userId` (`../../src/server/db/schema/workspaces.ts`) that outputs a bounded tightening offset $\delta_{\text{eff}} \in [0, 0.12]$:

1. **Purified Signal Ingestion (`overrideReason` Schema & Exclusion Rules):**
   - `ClarificationResponseSchema` (`../../src/core/agent/schemas/decision-schemas.ts`) and `../../src/components/agent/hitl-question-card.tsx` add an optional `overrideReason` field (`"MODEL_ASSESSMENT_ERROR" | "REQUIREMENT_PIVOT"`) for decision override / `antidomino_*` prompts, defaulting safely to **`"REQUIREMENT_PIVOT"`**.
   - Drift windows ingest **only**:
     - **(a)** Confirmed $\mathcal{C}_{\text{out}}$ coverage misses observed during `HITL` resolution (user selects a valid option outside $\mathcal{C}_{\text{out}}$ under normal `HITL` clarification, preserved structurally when $|\mathcal{C}_{\text{out}}| \ge 2$ via the collapsed `"Show all options"` disclosure in `hitl-question-card.tsx` per [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) §2.6), and
     - **(b)** Explicit overrides tagged `overrideReason === "MODEL_ASSESSMENT_ERROR"`.
   - Overrides tagged `"REQUIREMENT_PIVOT"` and UI-level `GhostHunk` / `Ctrl + Z` rejections ([`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md)) are **strictly excluded** from automated drift tightening.
2. **Global Drift Layer (`calibration:drift:global:${modelId}`, `N = 100`, `userId <= 5%` Sybil Filter):**
   - Maintains a sliding window of capacity `N = 100` qualified drift events per `modelId` in Redis (`calibration:drift:global:${modelId}`) with in-memory fallback.
   - Enforces a deterministic **`userId <= 5%` Sybil filter**: at most **`5` events per `userId`** may reside in the `N = 100` global window at any time. In modeled Sybil attack simulations, this cap bounds adversarial global tightening to **$\delta_{\text{global}} \le 0.008$** (`modeled`), preventing single-user poisoning from degrading platform-wide automation.
3. **Local Client Drift Layer (`calibration:drift:user:${modelId}:${userId}`, `N = 50`, `n_user >= 20`):**
   - Aligned with ELIXENT's `userId`-scoped workspace model (`../../src/server/db/schema/workspaces.ts`), maintains an isolated per-user sliding window of capacity `N = 50` per `(modelId, userId)`.
   - Activates automatically once `n_user >= 20`, capturing real client-specific distribution shifts up to **$\delta_{\text{user}} \le 0.12$** (`0.120` in modeled enterprise drift simulations) with zero cross-user contagion and zero false alarms from `REQUIREMENT_PIVOT`.
4. **Effective Tightening & `Anti-Ratchet` Window Decay:**
   - Effective runtime tightening is computed as:
     $$\delta_{\text{eff}} = \min\!\Big(0.12,\; \max\!\big(\delta_{\text{global}},\; \delta_{\text{user}}\big)\Big) \in [0, 0.12]$$
   - Because both $\delta_{\text{global}}$ and $\delta_{\text{user}}$ are computed over bounded sliding windows (`N = 100` and `N = 50`), older miss/error events naturally evict as new clean evaluations arrive, providing automatic **`Anti-Ratchet` decay** back toward `0` without manual intervention.

### 2.3. Silent Auxiliary Drift Telemetry *(Planned / New)*

To compensate for human under-reporting when users leave `overrideReason` on its `"REQUIREMENT_PIVOT"` default, `CalibrationStore` records **Silent Auxiliary Drift Telemetry** alongside the purified drift windows:
- Silently tracks **(a)** the rolling rate of `HITL` user selections falling outside $\mathcal{C}_{\text{out}}$ (observable across all `HITL` cards including $|\mathcal{C}_{\text{out}}| \ge 2$ via the optional collapsed `"Show all options"` reveal in [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) §2.6) and **(b)** sudden spikes in `UNRESOLVED` escalation rates per `modelId`.
- When auxiliary telemetry crosses alert thresholds, it emits an offline **`Model Recalibration Alert`** for engineering review and offline recalibration—**never** automatically tightening $\tau_{\text{out}}$ or $\tau_{\text{in}}$ or throttling automation directly.

### 2.4. `Day-1 -> Day-60` Rollout & 7 Popperian Falsification Gates *(Planned / New)*

Production rollout follows a two-stage empirical validation schedule governed by **7 Popperian Falsification Gates** (any triggered gate invalidates the corresponding hypothesis and enforces its deterministic fallback):

- **Rollout Schedule (`Day-1 -> Day-60`):**
  - **`Day-1` (Launch — `Safe Default`):** Deploy Pass-1 triage (`triageIndependentNoul`) for `STRICT_05` with offline-calibrated quantiles ($N_0 \ge 200$, `>= 30%` Arabic/RTL stratification on `google/gemini-decision-1` and `fastino/glide`) and `enablePass2StrictAutoApproval = false`. Pass 2 ranks and prunes `HITL` cards while silently logging real `HITL` resolutions.
  - **`Day-30..60` (Conditional Pass-2 Gate Evaluation):** Once $N_{0,\text{pass2}} \ge 200$ real Pass-1 escalated decisions accumulate, evaluate **Gate #1** before unlocking `enablePass2StrictAutoApproval = true`.

| Gate | Falsification / Unlock Criterion | Mandatory Deterministic Fallback Action |
| :--- | :--- | :--- |
| **Gate #1: Pass-2 `STRICT_05` Unlock** | Collect $N_{0,\text{pass2}} \ge 200$ escalated decisions on $\mathcal{C}_{\text{out}} \cup \{\text{"equally\_viable\_user\_preference"}\}$; requires `CoreErr <= 2.0%` at $m_{\text{comp}} \ge 0.30$. | If `CoreErr > 2.0%`, keep `enablePass2StrictAutoApproval = false` permanently (Pass 2 remains `HITL` ranking/pruning only for `STRICT_05`). |
| **Gate #2: `Cross-Primitive Agreement`** | Disagreement between `Noul` and `Choice` winners on clear decisions exceeds **`25%`** on a model (`Jaggedness`). | Downgrade hard `AND` agreement gate to a `tier2ModelId` escalation trigger (when configured) or comparative-only evaluation ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)). |
| **Gate #3: `Shared-State Batching`** | Batched request latency exceeds **`P95 > 500 ms`** or empirical **`ECE`** degrades past **`40` questions/request**. | Reduce `SystemOneProvider` batch cap from **`80 -> 25` questions/request** (`<= 2` decisions/request in `Node 5`) ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)). |
| **Gate #4: Drift Ceiling (`δ_max = 0.12`)** | Production error estimator $\hat{e} > 0.15$ persists for **`> 2` consecutive windows** despite $\delta_{\text{eff}} = 0.12$. | Trigger immediate offline **`Model Recalibration Alert`** rather than raising $\delta_{\max}$ automatically. |
| **Gate #5: Offline Sample Floor (`N_0 = 200`)** | Bootstrap variance on $\hat{q}^+$ or $\hat{q}^-$ at $N_0 = 200$ exceeds **`±0.05`**. | Raise minimum offline calibration sample requirement to **`N_0 = 400`** prior to core automation. |
| **Gate #6: Arabic / Multilingual Parity** | Cross-locale quantile gap $|\Delta \hat{q}^+|$ or $|\Delta \hat{q}^-|$ between Arabic/RTL and English exceeds **`0.05`**. | Partition offline calibration tables into **`Per-Model, Per-Locale`** tables or restrict Arabic/RTL routing to `google/gemini-decision-1`. |
| **Gate #7: `Joint HITL Rate` Ceiling** | Combined `HITL` interrupt rate (`Node 5` `Safe Default` + `Node 4` `0.45..0.70` middle zone + `Nogood` vetoes) exceeds **`30%–35%`** in normal sessions. | Re-evaluate the `0.45` `Node 4` middle-zone threshold ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)), distinguish `isDirectReopenedParent` vs. `isCascadeStaleChild` in `isReopenedDecision` ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) §2.4), or unlock `enablePass2StrictAutoApproval` once Gate #1 passes, paired with `HITL` pagination (`5`/page). |

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the calibration governance and drift-monitoring architecture (`Ceteris Paribus`), all alternatives are evaluated while holding `SystemOneProvider` batching ([`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)), dual-space conformal math ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)), and `Elixent HTMS` graph topology ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)) constant:

1. **Alternative 1: Online `HITL`-Only Empirical Window (`CalibrationStore` v0.29.0, `n >= 20`)**
   - *Rejection Rationale:* Conditioning quantile updates solely on `HITL`-escalated decisions violates exchangeability, collapsing modeled core error to **`12.41%–18.02%`** *(modeled Monte Carlo simulation)*. The `n = 20` transition also triggers an abrupt threshold inversion against `models.config.json`, while the single global Redis key (`calibration:window:<modelId>`) lacks Sybil protection and `REQUIREMENT_PIVOT` filtering.
2. **Alternative 2: Pure Online `RAPS-ACI` Adaptive Quantile Updates**
   - *Rejection Rationale:* Requires live ground-truth feedback $y_t$ after every automated decision to maintain valid coverage guarantees. Because auto-approved architectural decisions lack an immediate ground-truth oracle, and `GhostHunk` / `Ctrl + Z` edits are noisy prose signals, online `ACI` cannot replace offline paired calibration.
3. **Alternative 3: Unfiltered Global Drift Window Without `userId` Sybil Cap or `Local userId` Layer**
   - *Rejection Rationale:* Allows a single adversarial or anomalous `userId` to inflate global $\delta$ across all platform users, while mixing `REQUIREMENT_PIVOT` overrides into drift counters triggers chronic false-positive tightening and automation lock-up.
4. **Alternative 4 (Accepted): Offline Paired Calibration ($N_0 \ge 200$, `>= 30%` Arabic/RTL) + Purified Dual-Layer `userId` Drift + Silent Telemetry + 7 Popperian Gates**
   - *Selection Rationale:* Guarantees exchangeable offline quantiles (`0.37%` modeled Pass-1 `CoreErr` under `T = 0.45` shift), enforces Arabic/RTL parity (`|\Delta \hat{q}| \le 0.05` or locale split), bounds Sybil attacks to `δ <= 0.008` *(modeled)* while isolating enterprise client drift (`δ_user = 0.120` *(modeled)*) with zero cross-user contagion, prevents `REQUIREMENT_PIVOT` false alarms, detects under-reported drift silently without auto-throttling, decays via `Anti-Ratchet` sliding windows, and subjects every rollout assumption to explicit Popperian falsification.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Calibration & Drift Governance) | Accepted (`Offline N_0>=200 + Purified Dual-Layer Drift + Silent Telemetry + 7 Gates`) | Alternative 1 (`Online HITL-Only Window, n>=20`) | Alternative 2 (`Pure Online RAPS-ACI`) | Alternative 3 (`Unfiltered Global Drift Only`) |
| :--- | :--- | :--- | :--- | :--- |
| **Calibration Exchangeability & Core Safety (`Modeled`)** | High (**`0.37%`** Pass-1 `CoreErr` under `T = 0.45` shift in modeled Monte Carlo simulation; `<= 2.0%` Gate #1) | Fails (**`12.41%–18.02%`** modeled `CoreErr` under selection-bias collapse; **`7.77%`** at `N_cal=25`) | Requires live $y_t$ oracle on all decisions | Depends on offline base |
| **Arabic / RTL Locale Parity** | **`>= 30%`** Arabic/RTL stratification + Gate #6 locale split at `\|Δq̂\| > 0.05` | Unstratified (silent parity drift) | Unstratified | Unstratified |
| **Sybil Attack Resilience (`Modeled`)** | Capped at **`δ <= 0.008`** *(modeled)* via `userId <= 5%` in `N = 100` global window | Vulnerable (unbounded per-user writes to `calibration:window:<modelId>`) | Vulnerable | Vulnerable (single user poisons all tenants) |
| **Enterprise Client Drift Isolation (`Modeled`)** | **`δ_user = 0.120`** *(modeled)* via `N = 50` (`n_user >= 20`) with `0` global contagion | Global contagion | Global contagion | Global contagion |
| **Pivot Immunity & Under-Reporting Resilience** | Excludes `REQUIREMENT_PIVOT` + `GhostHunk`; Silent Auxiliary Telemetry alerts without auto-tightening | Mixes pivots into quantiles | Mixes pivots into $y_t$ | False-positive tightening on pivots |
| **`Anti-Ratchet` Recovery** | Automatic via bounded `N = 100` / `N = 50` sliding windows | None (persists biased window) | Step-size dependent | Vulnerable to ratchet lock-up |

> [!NOTE]
> **External-Validity Disclaimer:** Modeled metrics cited above (`0.37%`, `12.41%–18.02%`, `7.77%`, `δ <= 0.008`, `δ_user = 0.120`) derive from synthetic Monte Carlo regime simulations (`N_cal = 200` / `25`, `N_test = 9,000`) and establish internal simulation validity only. External production validity is governed by the `Day-1 -> Day-60` rollout and Popperian Gates #1–#7.

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Eliminates `HITL` selection-bias calibration collapse, enforces Arabic/RTL calibration parity, isolates Sybil poisoning (`δ <= 0.008` modeled) and per-user drift (`δ_user <= 0.12`) cleanly on ELIXENT's `userId` schema, prevents `REQUIREMENT_PIVOT` false alarms, provides silent under-reporting detection, and establishes objective `Day-1 -> Day-60` falsification gates.
- **Negative / Operational Trade-off:** Requires curating and maintaining an offline paired calibration benchmark ($N_0 \ge 200$, `>= 30%` Arabic/RTL) per registered `SystemOneProvider` model before deployment, and adds an optional `overrideReason` control to `HITL` override cards (`../../src/components/agent/hitl-question-card.tsx`).

### 5.2. Prior-ADR Conflict Reconciliation
- **[`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2) & `../../src/lib/jev/calibration-store.ts`:** Replace online `HITL`-only quantile computation (`MIN_EMPIRICAL_WINDOW_SIZE = 20` on `calibration:window:<modelId>`) with offline-calibrated quantile tables ($N_0 \ge 200$) and the purified dual-layer drift monitor (`calibration:drift:global:${modelId}` + `calibration:drift:user:${modelId}:${userId}`).
- **[`ADR-011`](./adr_011_multi_workspace_data_isolation_model.md) & `../../src/server/db/schema/workspaces.ts`:** Binds local drift isolation to `userId` rather than an unimplemented `tenantId`, preserving strict per-user isolation.
- **[`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md):** Explicitly excludes `GhostHunk` and `Ctrl + Z` workspace rollbacks from automated drift tightening.
- **[`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md) *(Planned / New)* & [`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md) *(Planned / New)*:** Supplies calibrated quantiles ($\hat{q}^+$, $\hat{q}^-$, $\hat{q}_{\text{APS}}^{\text{cond}}$), $\delta_{\text{eff}} \in [0, 0.12]$, and Gates #1–#7 governing locale routing, batch caps, and Pass-2 `STRICT_05` unlock.

### 5.3. Migration Trigger (When to Revisit)
Revisit this calibration and drift governance contract if:
1. ELIXENT introduces multi-tenant organization entities (`tenantId` on `../../src/server/db/schema/workspaces.ts`), enabling an organization-level drift tier (`calibration:drift:tenant:${modelId}:${tenantId}`) between global and per-user layers;
2. Gate #5 triggers (`bootstrap variance > ±0.05` at $N_0 = 200$), requiring permanent elevation of the offline calibration floor to $N_0 = 400$; or
3. Gate #4 triggers (`e_hat > 0.15` for `> 2` consecutive windows at $\delta_{\text{eff}} = 0.12$), requiring offline model recalibration or provider replacement.
