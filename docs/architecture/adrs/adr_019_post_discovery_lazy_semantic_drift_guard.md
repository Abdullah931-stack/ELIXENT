# ADR-019: Post-Discovery Lazy Semantic Drift Guard via Body-Only AST Hashing

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-019` (`ELIXENT-ADR-019`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — AST ownBodyHash, SectionReadResult & getSectionGoverningDecisions Implemented in Phase 2 (v0.31.0); reduceSearchReport Precedence & pendingHashRefreshes Channel/Reducer Implemented in Phase 3 (v0.32.0); Node 2 Lazy Drift Guard, G-02 Drift Routing & Node 7 pendingHashRefreshes/driftResolvedAt Resolution Implemented in Phase 5 (v0.34.0)` |
| **Supersedes / Amends** | Amends [`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md) (`Node 2` exit boundary), [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md) (`AnchoredSectionTarget` and `decisions.ledger.json` `v2.1.0`), and [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) (`W_grounding*` and `W_empirical*` drift attenuation) |
| **Governing Execution Plan** | `ELIXENT-EXECUTION-PLAN` |
| **Companion SRS** | [`SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Weight Gate`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) |
| **Affected Repository Scope** | `../../src/core/ast/heading-slicer.ts`, `../../src/core/workspace/provider.ts`, `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/reducers.ts`, `../../src/core/agent/atms/dag.ts`, `../../src/core/agent/atms/invalidation.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`, `../../src/lib/jev/client.ts`, `../../src/lib/metering/node-gate.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`, `../../src/core/agent/checkpoint-serializer.ts` |

## 1. Context & Problem Diagnosis

When workspace Markdown documents are edited manually between agent turns, previously settled architectural decisions persisted in `decisions.ledger.json` ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)) can drift out of alignment with the sections they govern. Designing a deterministic, low-cost drift guard within the 9-node replay-safe graph ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)) exposes four architectural constraints:

1. **Subtree Coupling in Full-Section Hashing (`HeadingNode.contentHash`):**
   - In `../../src/core/ast/heading-slicer.ts`, `HeadingNode.contentHash` computes a 64-character SHA-256 digest over the entire section span up to the next heading of equal or higher level ($L_{\text{next}} \le L$), encompassing all nested child-heading subtrees.
   - Because parent `H1`/`H2` architectural decisions govern the parent section's own prose rather than independent `H3`/`H4` child sub-decisions, subtree-inclusive hashing propagates child-section edits upward and triggers false drift signals on parent decisions.
2. **Evidence Grounding Parity, Vault Isolation, and Reducer Precedence:**
   - Downstream conformal grounding (`Node 5`) and semantic drift adjudication require `SearchReportEvidence` (`../../src/core/agent/reducers.ts`) to preserve sufficient section body context (`2,400`-character excerpt budget) and prevent metadata-only heading stubs (`listHeadingsTree`) from overwriting full section reads (`readSectionByHeading`) during state reduction.
   - Simultaneously, Zero-Knowledge vault invariants (`../../src/core/agent/checkpoint-serializer.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`) prohibit storing decrypted vault plaintext inside `AgentGraphState`, requiring `SearchReportEvidence` to retain opaque `vault_ref://` pointers in state while dereferencing plaintext transiently in `EphemeralVaultMemoryMap` only during prompt compilation.
3. **Post-Discovery Placement (`Node 2` Exit) vs. Pre-Discovery Blindness (`Node 1`):**
   - `Node 1` (`intent_and_scope_router_node`) loads only workspace file-tree metadata and the ledger summary index without parsing heading ASTs or reading section bodies.
   - `Node 2` (`search_discovery_node` in `../../src/core/agent/nodes/search-nodes.ts`) is the earliest boundary where heading trees (`listHeadingsTree`), lexical matches (`searchLexicalWithASTBreadcrumb`), and section bodies (`readSectionByHeading`) are materialized, making `Node 2` exit the exact point for local $O(N)$ hash comparison.
4. **Distinguishing Cosmetic Edits from Semantic Drift:**
   - Byte-level hash mismatches caused by typo corrections, whitespace normalization, or Markdown formatting adjustments must not penalize decision weights or trigger unnecessary `STALE` revalidation cascades ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md), [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)).

## 2. Decision

We adopt a **Post-Discovery Lazy Semantic Drift Guard** *(Planned / New)* consisting of: (1) direct body-only AST hashing (`HeadingNode.ownBodyHash`), (2) `SectionReadResult.ownBodyHash` contract propagation with `2,400`-character excerpt parity (`vault_ref://`-safe) and strict `reduceSearchReport` precedence, (3) $O(N)$ local closure comparison at `Node 2` exit via `getSectionGoverningDecisions`, and (4) selective `SystemOneProvider` adjudication (`section_edit_invalidates_decision`) with bounded weight attenuation and `driftResolvedAt` lifecycle tracking.

```mermaid
flowchart TD
    N2["Node 2: search_discovery_node<br/>(listHeadingsTree, readSectionByHeading, searchLexicalWithASTBreadcrumb)"] --> SYNTH["synthesizeSearchReportFromSteps<br/>Propagates SectionReadResult.ownBodyHash (32-hex)<br/>Plaintext textExcerpt <= 2,400 chars | Vault uses vault_ref://"]
    SYNTH --> RED["reduceSearchReport (reducers.ts)<br/>Key: fileId:headingSlug<br/>Precedence: section_body(3) > lexical_match(2) > heading_stub(1)"]
    RED --> GOV["Local O(N) Closure Lookup (0 LLM)<br/>getSectionGoverningDecisions(ledger, fileId, headingSlug)<br/>Filter: lifecycleStatus == IN (ADR-017)"]
    GOV --> CMP{"Compare stored<br/>AnchoredSectionTarget.ownBodyHash<br/>vs. current HeadingNode.ownBodyHash"}
    CMP -- "Match (or uninspected)" --> SKIP["0 SystemOneProvider Calls<br/>Decision remains IN, weights unchanged"]
    CMP -- "Mismatch (Hash Changed)" --> S1["Lazy readSectionByHeading if heading_stub<br/>Selective SystemOneProvider Call (deref vault_ref://, <= 2,400 chars)<br/>section_edit_invalidates_decision (noul) via withMeteredNodeGate"]
    S1 -- "Cosmetic / Formatting Edit" --> COSM["Silent Hash Refresh Staged in State<br/>(Committed atomically at next Node 7; 0 penalty; Remain IN)"]
    S1 -- "Confirmed Semantic Drift" --> DRIFT["Mark semanticDrift = true<br/>Transition IN -> STALE (ADR-017)<br/>W_grounding*: 7.0 -> 2.5 | W_empirical*: -4 (ADR-014)"]
    DRIFT --> SETTLE["Node 7: ledger_commit_node<br/>Upon re-grounding / settlement:<br/>semanticDrift = false, set driftResolvedAt,<br/>refresh ownBodyHash, restore W_grounding* & W_empirical*"]
```

1. **Direct Body-Only AST Hashing (`HeadingNode.ownBodyHash`) *(Planned / New)*:**
   - In `../../src/core/ast/heading-slicer.ts`, `HeadingNode` retains `contentHash` (full-subtree 64-char SHA-256 for `Diff3` merging) and adds `ownBodyHash: string` (`32`-char / `128-bit` lowercase hex prefix).
   - For a heading $H_k$ at line index $i_k$ and level $L_k$, the direct-body span runs from the line immediately following $H_k$'s heading line up to (excluding) the **first subsequent heading $H_{k+1}$ of any level** ($L_{k+1} > L_k$, $L_{k+1} = L_k$, or $L_{k+1} < L_k$), or to `endOffset` if $H_k$ is the final heading in the document.
   - The direct-body slice is normalized via `computeSectionHash` (removing `\0`, normalizing CRLF/CR to LF, applying Unicode `NFC`, and computing pure TypeScript FIPS 180-4 SHA-256) and truncated to its `32`-character (`128-bit`) hex prefix.
   - In `decisions.ledger.json` (`v2.1.0`, [`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)), each `AnchoredSectionTarget` entry in `DecisionGraphNode.affectedSections` persists `ownBodyHash?: string` using the same `32`-char hex prefix, bounding ledger storage growth within the `5.0 MB` (`<= 3.75 MB` pre-Base64) E2EE ceiling.
   - Edits inside a nested `H3`/`H4` subsection mutate only that subsection's `ownBodyHash` and `contentHash` (plus the parent's `contentHash` for `Diff3`), leaving the parent `H1`/`H2` `ownBodyHash` invariant.

2. **`SectionReadResult.ownBodyHash` Propagation, `2,400`-Char Excerpt Parity, and `reduceSearchReport` Precedence *(Planned / New)*:**
   - `SectionReadResult` (`../../src/core/workspace/provider.ts`) exposes `ownBodyHash: string` (`32`-char `128-bit` hex prefix) alongside `sectionHash` (`64`-char full-subtree SHA-256).
   - In `../../src/core/agent/nodes/search-nodes.ts`, `synthesizeSearchReportFromSteps` propagates `SectionReadResult.ownBodyHash` (for `readSectionByHeading`) and `HeadingNode.ownBodyHash` (for `listHeadingsTree`) into `SearchReportEvidence.ownBodyHash` alongside `evidenceKind: SearchEvidenceKind` (`"section_body" | "lexical_match" | "heading_stub"`). Likewise, `runDeterministicFallbackDiscovery` (`../../src/core/agent/nodes/search-nodes.ts`) populates `evidenceKind` (`"heading_stub"` / `"lexical_match"`), `HeadingNode.ownBodyHash` (for `listHeadingsTree`), and `vault_ref://` pointers consistently with `synthesizeSearchReportFromSteps`.
   - **Plaintext vs. `vault_ref://` Excerpt Boundary:** The `2,400`-character truncation budget applies to plaintext `SearchReportEvidence.textExcerpt` (for unencrypted sections, replacing the prior `500`-character limit) and to prompt-dereferenced vault excerpts compiled just-in-time for LLM inspection. For encrypted vault sections, `AgentGraphState` (`SearchReportEvidence.textExcerpt` and `SearchReportEvidence.vaultRef`) stores only the opaque `vault_ref://${fileId}#${headingSlug}` pointer, while `EphemeralVaultMemoryMap` (`../../src/lib/vault/ephemeral-memory-map.ts`) holds the transient decrypted `Uint8Array` buffer in request-scoped `AsyncLocalStorage` so `CheckpointVaultLeakError` (`../../src/core/agent/checkpoint-serializer.ts`) is never triggered during Elixent Native Graph Engine checkpoint serialization.
   - **Deterministic `reduceSearchReport` Precedence:** In `../../src/core/agent/reducers.ts`, deduplication keyed by `${entry.fileId}:${entry.headingSlug}` enforces strict rank precedence:
     $$\text{section\_body }(3) > \text{lexical\_match }(2) > \text{heading\_stub }(1)$$
     A lower-precedence `heading_stub` entry emitted by `listHeadingsTree` never overwrites an existing `section_body` or `lexical_match` entry for the same `${fileId}:${headingSlug}` key, preserving both the higher-rank `textExcerpt` / `vaultRef` and `ownBodyHash`. Downstream grounding ([`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md)) derives `bodyEvidenceCount` exclusively from entries with `evidenceKind !== "heading_stub"`.

3. **Local $O(N)$ Closure Lookup & Selective `SystemOneProvider` Drift Adjudication *(Planned / New)*:**
   - Immediately upon `Node 2` exit (`0` LLM calls), a deterministic pass iterates over inspected `(fileId, headingSlug)` pairs in `search_report`, queries `getSectionGoverningDecisions` (`../../src/core/agent/atms/dag.ts`, returning `directNodes`, `loadBearingAncestors`, and `allGoverningNodes` filtered to `lifecycleStatus === "IN"` per [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), and compares each node's stored `AnchoredSectionTarget.ownBodyHash` against the current `ownBodyHash`.
   - Only governing decisions with an `ownBodyHash` mismatch on at least one inspected section invoke `SystemOneProvider` (`../../src/lib/jev/client.ts`, metered via `withMeteredNodeGate` in `../../src/lib/metering/node-gate.ts`, per [`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md)) using `section_edit_invalidates_decision` (`noul`), dereferencing any `vault_ref://` via `EphemeralVaultMemoryMap` up to the `2,400`-character prompt excerpt budget. If an `ownBodyHash` mismatch is detected on a section whose best `search_report` entry is `"heading_stub"` (no body text materialized in `Node 2`), the drift guard lazily invokes `readSectionByHeading` (with `EphemeralVaultMemoryMap` dereference if encrypted) **for that mismatched section only** prior to calling `section_edit_invalidates_decision`:

| Drift Adjudication Outcome | Lifecycle & Hash State Transition | Weight Impact ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) §2.1) | Downstream Routing |
| :--- | :--- | :--- | :--- |
| **Hash Match** (`ownBodyHash` equal) | `0` `SystemOneProvider` calls; `lifecycleStatus` remains `"IN"` | None | Normal pipeline continuation |
| **Cosmetic / Formatting Edit** (`section_edit_invalidates_decision` negative) | `lifecycleStatus` remains `"IN"`; `semanticDrift` remains `false`; `AnchoredSectionTarget.ownBodyHash` refresh staged transiently in `AgentGraphState` (`state.pendingHashRefreshes`) and persisted atomically at the next `Node 7` (`ledger_commit_node`) traversal (`0` direct DB writes from `Node 2`) | `0` penalty (`W_grounding*` `7.0`, `W_empirical*` unchanged) | Normal pipeline continuation |
| **Confirmed Semantic Drift** (`section_edit_invalidates_decision` positive) | `semanticDrift = true`; `lifecycleStatus` transitions `"IN"` $\rightarrow$ `"STALE"` ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)) | `W_grounding*` multiplier decays `7.0 -> 2.5`; `W_empirical*` incurs `-4` penalty (clamped $\ge 0$) | Enqueued for revalidation before `Node 7` |
| **Drift Resolved (`Node 7` Settlement)** | `semanticDrift = false`; `driftResolvedAt` set to ISO-8601 timestamp; `ownBodyHash` updated; `lifecycleStatus` $\rightarrow$ `"IN"` | Restores `W_grounding*` (`7.0`) and `W_empirical*` (removes `-4` penalty) | Atomic commit in `Node 7` (`ledger_commit_node`) |

   - Active drift attenuates the grounding and empirical weight terms per [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) (§2.1):
     $$W_{\text{grounding}}^*(d) = \text{round}\!\big((\text{semanticDrift} \;?\; 2.5 : 7.0) \cdot \text{clamp}_{[0, 1]}(g)\big)$$
     $$W_{\text{empirical}}^*(d) = \max\!\big(0,\; \min(5,\; 2 \cdot \text{confirmationCount} - (\text{semanticDrift} \;?\; 4 : 0))\big)$$

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the drift-detection trigger and hashing scope (`Ceteris Paribus`), all alternatives are evaluated while holding the 9-node replay-safe topology ([`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md)), `decisions.ledger.json` `v2.1.0` storage ([`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md)), Zero-Knowledge `vault_ref://` checkpoint redaction (`../../src/core/agent/checkpoint-serializer.ts`), and `Elixent HTMS` 4-state lifecycle ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)) strictly constant:

1. **Alternative 1: Full-Subtree `HeadingNode.contentHash` Invalidation**
   - *Rejection Rationale:* Because `contentHash` includes all nested child-heading subtrees, any edit to an `H3` or `H4` subsection mutates the parent `H1`/`H2` `contentHash` and falsely triggers drift invalidation on load-bearing parent decisions. Furthermore, treating every hash mismatch as immediate invalidation without semantic adjudication penalizes benign typo and formatting edits.
2. **Alternative 2: Eager Pre-Discovery LLM Drift Scan at `Node 1`**
   - *Rejection Rationale:* `Node 1` (`intent_and_scope_router_node`) operates solely on workspace file-tree metadata and the ledger summary index without loading heading ASTs or section bodies. Scanning all workspace sections with `SystemOneProvider` at `Node 1` would require loading and decrypting every document upfront, incurring $O(|V|)$ LLM calls per turn even when no governed section has changed.
3. **Alternative 3: Storing Plaintext `2,400`-Char Vault Excerpts Directly in `SearchReportEvidence`**
   - *Rejection Rationale:* Writing decrypted vault section excerpts into `AgentGraphState` (`SearchReportEvidence.textExcerpt`) violates Zero-Knowledge checkpoint isolation and triggers `CheckpointVaultLeakError` during state serialization.
4. **Alternative 4 (Accepted): Post-`Node 2` Lazy `ownBodyHash` Comparison + `vault_ref://`-Safe `2,400`-Char Excerpt Parity + Selective `SystemOneProvider`**
   - *Selection Rationale:* Isolates parent sections from child-heading edits via `ownBodyHash`, performs `0` LLM calls when governed sections are hash-unchanged via $O(N)$ `getSectionGoverningDecisions` comparison at `Node 2` exit, preserves `section_body` evidence and `ownBodyHash` across `reduceSearchReport`, upholds Zero-Knowledge `vault_ref://` boundaries, and restricts `SystemOneProvider` calls strictly to hash-mismatched sections.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Drift Guard & Evidence Precedence) | Accepted Solution (`Post-Node-2 Lazy ownBodyHash + Selective SystemOneProvider`) | Alternative 1 (`Full-Subtree contentHash Invalidation`) | Alternative 2 (`Eager Node 1 LLM Drift Scan`) |
| :--- | :--- | :--- | :--- |
| **Child-Edit Isolation (`H3/H4` $\rightarrow$ `H1/H2`)** | $100\%$ isolated (`ownBodyHash` stops at first subsequent heading of any level) | Fails (False invalidation of parent `H1/H2` decisions on any child edit) | Depends on prompt heuristics |
| **LLM Cost on Unchanged Sections** | `0` calls ($O(N)$ local hex comparison) | `0` calls, but over-triggers on child edits | $O(|V|)$ LLM calls on every turn regardless of edits |
| **Cosmetic vs. Semantic Precision** | High (`section_edit_invalidates_decision` adjudicates only mismatched hashes) | None (treats whitespace/typos as full invalidation) | High cost per turn |
| **Zero-Knowledge Checkpoint Safety** | $100\%$ preserved (`vault_ref://` in `AgentGraphState`; `2,400`-char dereference in `EphemeralVaultMemoryMap` only) | $100\%$ preserved | Requires eager decryption of all vault files at `Node 1` |
| **State Reduction Integrity (`reduceSearchReport`)** | Preserves `section_body(3) > lexical_match(2) > heading_stub(1)` | Subject to `heading_stub` overwrites without precedence | N/A |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Eliminates false drift alerts from nested `H3`/`H4` edits and cosmetic `H1`/`H2` formatting edits, incurs zero `SystemOneProvider` cost when governed sections are hash-unchanged, guarantees `SectionReadResult.ownBodyHash` propagation and `section_body > lexical_match > heading_stub` precedence in `reduceSearchReport`, and maintains strict `CheckpointVaultLeakError` compliance via `vault_ref://` pointers in `AgentGraphState`.
- **Negative / Operational Trade-off:** `HeadingNode` (`../../src/core/ast/heading-slicer.ts`) and `SectionReadResult` (`../../src/core/workspace/provider.ts`) must compute and propagate both `contentHash` (`sectionHash`) and `ownBodyHash`, and `DecisionGraphNode` (`../../src/core/agent/atms/dag.ts`) adds `semanticDrift?: boolean` and `driftResolvedAt?: string` *(Planned / New)*.

### 5.2. Prior-ADR Conflict Reconciliation
- **[`ADR-010`](./adr_010_replay_safe_node_boundary_topology.md):** Places the $O(N)$ lazy drift check and selective `SystemOneProvider` call at `Node 2` (`search_discovery_node`) exit prior to `G-02`.
- **[`ADR-012`](./adr_012_json_decision_ledger_and_graph_traversal.md):** Standardizes `AnchoredSectionTarget.ownBodyHash` as a `32`-char (`128-bit`) hex prefix in `decisions.ledger.json` `v2.1.0` and keeps `getSectionGoverningDecisions` filtered to `lifecycleStatus === "IN"` by default.
- **[`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md):** Supplies the `semanticDrift` trigger for `W_grounding*` (`7.0 -> 2.5`) and `W_empirical*` (`-4`), and clears both via `driftResolvedAt` on settlement in `Node 7`.
- **[`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md):** Aligns the `"IN" -> "STALE" -> "IN"` lifecycle transitions on confirmed drift and settlement, and keeps `getSectionGoverningDecisions` filtered to `lifecycleStatus === "IN"` by default.
- **[`ADR-020`](./adr_020_unified_system_one_provider_batching_and_locale_routing.md):** Routes `section_edit_invalidates_decision` (`noul`) through `SystemOneProvider` batching and `withMeteredNodeGate` metering (`../../src/lib/metering/node-gate.ts`).
- **[`ADR-021`](./adr_021_dual_space_conformal_triage_and_hitl_pruning.md):** Aligns `SearchEvidenceKind` (`section_body > lexical_match > heading_stub`) and the `2,400`-character excerpt budget so `bodyEvidenceCount` in `Node 5` reflects true body evidence.

### 5.3. Migration Trigger
Revisit the post-`Node 2` lazy drift guard if workspace sizes grow such that $O(N)$ per-turn `ownBodyHash` comparison across `getSectionGoverningDecisions` exceeds `10 ms` per turn, or if incremental AST caching in `IndexedDB` enables pre-`Node 2` hash indexing at `Node 1` without loading full Markdown bodies.
