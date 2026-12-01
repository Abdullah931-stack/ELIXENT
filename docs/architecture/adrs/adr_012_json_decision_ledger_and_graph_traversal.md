# ADR-012: Adopting `decisions.ledger.json` as the Canonical Single Source of Truth for Architectural Decisions, Deterministic Graph Traversal Tools, and Interactive Network Visualization

| Standard Field | Approved Value |
| :--- | :--- |
| **ADR Identifier** | `ADR-012` (`ELIXENT-ADR-012`) |
| **Classification** | `STANDALONE ARCHITECTURAL DECISION RECORD (ADR)` |
| **Status** | `Accepted — Wire Format v2.1.0, SQL OCC & IN-Only Tools Implemented in Phase 2 (v0.31.0); Node 7 Atomic Commit, 1-Shot OCC Rebase & Encrypted OCC Vault Events Implemented in Phase 5 (v0.34.0); DecisionGraphExplorer IN-Only Filtering & Shared Modal Context Implemented in Phase 6 (v0.35.0)` |
| **Supersedes / Amends** | Supersedes the `project_decision_ledger` PostgreSQL table mandate in [`ADR-005`](../01_architecture_vision_and_adrs.md) (§3.5), [`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§5), and [`05_data_contracts_and_lugx_migration_plan.md`](../05_data_contracts_and_lugx_migration_plan.md) (§1.3) |
| **Related ADRs** | [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) (Change Weight & `Anti-Domino`) · [`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md) (Turn Rollback) · [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) (ZK Encryption & `5 MB` Payload Ceiling) · [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) (`Elixent HTMS` Lifecycle) · [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) (`ScopedSemanticNogood` Registry) |
| **Governing Execution Plan** | [`ELIXENT-EXECUTION-PLAN`](../../records/plans/elixent-architectural-evolution-execution-plan.md) |
| **Companion SRS** | [`SRS-01`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) (Graph Schema & Agent Tools) · [`SRS-03`](../../specs/srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md) (Interactive Graph UI) |
| **Affected Repository Scope** | `../../src/server/db/schema/project-decision-ledger.ts` (retired), `../../src/core/agent/atms/dag.ts` (`v2.1.0` compaction, `IN`-only filtering, & retirement of `loadProjectDecisionLedger` / `syncMasterLedgerToProjectStore`: Planned / New), `../../src/core/agent/nodes/search-nodes.ts`, `../../src/core/agent/nodes/resolution-and-ledger-nodes.ts` (compact E2EE commit, `1-shot Rebase`, & `Node 7` persistence completeness: Planned / New), `../../src/core/workspace/provider.ts` (`v2.1.0` & `{ document, version, etag }` OCC contract: Planned / New), `../../src/core/workspace/cloud-provider.ts` (compact `JSON.stringify`, `v2.1.0` write, & atomic SQL `OCC`: Planned / New), `../../src/components/agent/decision-graph-explorer.tsx` (`IN`-only default filter: Planned / New) |

## 1. Context & Problem Diagnosis

Under [`ADR-005`](../01_architecture_vision_and_adrs.md) (§3.5), cross-thread architectural decisions were persisted in a dedicated relational PostgreSQL table `project_decision_ledger` (`../../src/server/db/schema/project-decision-ledger.ts`), while `documentWriterNode` (`../../src/core/agent/nodes/document-writer-node.ts`) appended `<!-- BEGIN:AGENT_DECISION_ALIGNMENT -->` blocks into Markdown files. An architectural review of this storage and discovery model identified six structural constraints:

1. **Zero-Knowledge Encryption Gap via Plaintext SQL Columns:**
   - Even when a workspace was encrypted (`isEncrypted = true`), `project_decision_ledger` stored `topic_slug`, `question_prompt`, `selection_rationale`, and `evaluated_alternatives` as unencrypted plaintext columns in PostgreSQL (`../../src/server/db/schema/project-decision-ledger.ts`), exposing architectural reasoning on the database server.
2. **Client/Server Boundary Violation in `src/core/agent/atms/dag.ts`:**
   - Importing `@/server/db` inside `../../src/core/agent/atms/dag.ts` prevented client-side UI components from importing pure graph utilities without triggering build failures under `clientServerBoundaryGuardPlugin` (`../../vite.config.ts`).
3. **Fragile Reliance on Markdown Prose or Tag Overlap During Agent Exploration:**
   - Without deterministic graph-inspection tools, Stage 1 exploration relied on reading `.md` prose or tag-overlap heuristics (`retrieveCandidatePriorDecisions` in `../../src/core/agent/atms/candidate-retriever.ts`) without $k$-hop dependency traversal (`dependsOn` / `dependedBy`) on demand.
4. **Sentinel Row Pollution & Dual-Storage Sync Drift:**
   - Storing project taxonomy customizations (`addedTags`, `removedTags`) inside `project_decision_ledger` as a sentinel row (`__PROJECT_TAXONOMY__` in `../../src/core/agent/atms/dag.ts`) required filter guards (`!isSystemReservedDecisionId(id)`) across graph algorithms and introduced synchronization drift during offline export or restore.
5. **E2EE `5 MB` (`5,120 KB`) Payload Ceiling Under Wire Format `v2.0.0`:**
   - Under [`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), `decisions.ledger.json` is encrypted client-side with `AES-256-GCM` and Base64-encoded (`+33%` size overhead), imposing an effective pre-Base64 plaintext ceiling of `<= 3.75 MB` (`3.75 * 1.33 ≈ 4.99 MB <= 5.0 MB`). Under `v2.0.0`, duplicating `nodes` into a legacy `decisions` mirror, formatting JSON with `JSON.stringify(..., null, 2)`, storing full-length hashes inside `evidenceRefs`, and retaining full alternative payloads on `SUPERSEDED` nodes exceed `5.0 MB` well before `5,000` nodes (`9,433.0 KB` / `9.21 MB` benchmarked at `N = 1,000` nodes).
6. **Concurrent Write Safety & Commit Completeness Under Long-Lived `HITL` Turns:**
   - Because `decisions.ledger.json` is a single workspace-level graph artifact subject to concurrent client syncs and long-lived `HITL` pauses, persistence requires atomic database-level optimistic concurrency control (`OCC` on `version`/`etag`), bounded deterministic conflict rebase in `Node 7` (`ledgerCommitNode`), full fidelity for `technicalConstraints`, deduplicated `evidenceRefs`, and typed relational edges (`DEPENDS_ON | REFINES | OVERRIDES`), and retirement of legacy in-memory `project_decision_ledger` mirror helpers (`loadProjectDecisionLedger`, `syncMasterLedgerToProjectStore`).

## 2. Accepted Decision & Architectural Contract

We retire the `project_decision_ledger` PostgreSQL table completely, establish **`decisions.ledger.json`** as the **Canonical Single Source of Truth (`SSOT`)** for all architectural decisions, explicit relational edges, bounded semantic nogoods ([`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)), and project taxonomy state within a workspace, and upgrade the wire format from **`v2.0.0`** to **`v2.1.0`** *(Planned / New)* with mandatory payload compaction and a calibrated `1,200–1,500` active-node sharding trigger.

```mermaid
flowchart LR
    subgraph STORAGE ["1. Canonical Workspace Artifact (decisions.ledger.json — v2.1.0 Planned / New)"]
        JSON_FILE["Compact JSON Graph Document (No indent=2, No decisions mirror)<br/>Stored in Workspace Files (Sync + ZK Vault + ZIP Export, <= 3.75 MB pre-Base64)"]
        NODES["nodes: Record&lt;DecisionId, DecisionGraphNode&gt;<br/>(32-hex ownBodyHash, sparse alternativeJustifications, compacted SUPERSEDED)"]
        EDGES["edges: DirectedDecisionEdge[]<br/>(DEPENDS_ON | REFINES | OVERRIDES)"]
        NOGOODS["nogoods: ScopedSemanticNogood[] (max 500)<br/>taxonomy: ProjectTaxonomyState"]
        JSON_FILE --> NODES & EDGES & NOGOODS
    end

    subgraph AGENT_TOOLS ["2. Deterministic Agent Graph Exploration Tools (Node 2)"]
        T1["searchDecisionLedger(query, conceptTags, fileId)"]
        T2["getDecisionNodeDetails(decisionId)"]
        T3["traverseDecisionDependencies(decisionId, direction, maxDepth: 1 | 2 | 'all')"]
        T4["getSectionGoverningDecisions(fileId, headingSlug)"]
    end

    subgraph UI_VIEWER ["3. Dedicated File-Panel Graph Button & Interactive Viewer"]
        BTN["Dedicated Sidebar Action Button:<br/>'Decision Graph' (Not Raw Text Editor)"]
        GRAPH_UI["Interactive Directed Network Graph (IN-only default)<br/>(Click Node or Edge -> Inspect Linked Decisions, Rationale & Sections)"]
        BTN --> GRAPH_UI
    end

    STORAGE ==>|"readDecisionLedger() -> { document, version, etag }"| AGENT_TOOLS
    AGENT_TOOLS -.->|"Node 7: Atomic SQL OCC + 1-shot Rebase"| STORAGE
    STORAGE <==>|"Visual Inspection & Manual Graph Review"| UI_VIEWER
```

### 2.1. Canonical Workspace Artifact & `v2.1.0` Wire Format Compaction

1. **Lifecycle & Persistence (`decisions.ledger.json`):**
   - `decisions.ledger.json` is persisted as a system-managed workspace artifact (`artifactRole: "decision_ledger"`, protected against raw text-editor corruption and accidental `deleteWorkspaceFile` deletion) storing `taxonomy`, `nodes`, `edges` (`DirectedDecisionEdge[]`), and `nogoods` (`ScopedSemanticNogood[]` — *Planned / New*, [`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md)) in one versioned JSON graph.
   - Because it resides inside the workspace's `files` lifecycle, it automatically participates in `IndexedDB` offline sync, `Zero-Knowledge AES-256-GCM` encryption ([`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md)), Turn-Linked rollback ([`ADR-015`](./adr_015_two_tier_workspace_undo_and_turn_rollback.md)), and `.zip` export.
   - *(Planned / New)* All five ledger consumers (`../../src/core/agent/nodes/document-writer-node.ts`, `../../src/core/agent/nodes/direct-response-node.ts`, `../../src/core/agent/atms/dag.ts` exploration tools, `../../src/core/agent/atms/candidate-retriever.ts`, and `../../src/components/agent/decision-graph-explorer.tsx`) will filter to active nodes (`lifecycleStatus === "IN"`) by default (`includeInactive?: boolean = false`) per [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md).
2. **`DecisionLedgerDocument` `v2.1.0` Wire Format Optimizations *(Planned / New)*:**
   To keep serialized payloads safely within the `5.0 MB` (`5,120 KB`) `AES-256-GCM` E2EE ceiling after `+33%` Base64 overhead (`<= 3.75 MB` pre-Base64), `v2.1.0` enforces five structural compaction rules (while `normalizeProviderLedgerToV2` in `../../src/core/agent/atms/dag.ts` retains backward-compatible read support for legacy `v2.0.0` `decisions` payloads during migration):

| Compaction Control | Target Modules & Fields | Empirical Byte Reduction (Benchmark on `DecisionLedgerDocument` Schema) |
| :--- | :--- | :--- |
| **1. Remove `decisions` Mirror** | Omit redundant `decisions` property in `DecisionLedgerDocument` (`dag.ts`, `provider.ts`, `cloud-provider.ts`) and discontinue `toProviderLedgerDocument` mirror duplication on write | **`~48%`** reduction of total `v2.0.0` document size |
| **2. Compact JSON Serialization** | Serialize with `JSON.stringify(doc)` without pretty-print indentation (`null, 2`) in `cloud-provider.ts` (`writeDecisionLedger`) and `resolution-and-ledger-nodes.ts` (`vault_file_commit_required` payload) | **`~20%`** immediate reduction on serialized JSON |
| **3. `128-bit` Hash Prefix & Deduplicated `evidenceRefs`** | Trim `ownBodyHash` on `AnchoredSectionTarget` (`affectedSections`) to a `32`-hex-character (`128-bit`) prefix (`hashPrefixHexLength = 32`); store `PositiveJustification.evidenceRefs` as `"fileId#headingSlug"` strings without duplicating the hash | **`~15%`** reduction (combined with sparse `alternativeJustifications`) |
| **4. Sparse/Optional `alternativeJustifications`** | Omit `alternativeJustifications` unless an independent alternative justification is explicitly documented ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)) | Contributes to the **`~15%`** field-pruning reduction above |
| **5. `SUPERSEDED` Historical Node Compaction** | When a node transitions to `lifecycleStatus === "SUPERSEDED"` ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), drop non-winning `evaluatedAlternatives` details while retaining node identity, winning `selectedOptionKey`, concise `selectionRationale`, and `supersededByDecisionId` | **`~65%`** reduction of individual historical node size |

### 2.2. Deterministic Agent Graph-Exploration Tools & Visual Explorer

1. **Four Deterministic Agent Graph-Exploration Tools (`search_discovery_node`):**
   - `searchDecisionLedger`, `getDecisionNodeDetails`, `traverseDecisionDependencies` (deterministic BFS supporting `maxDepth: 1 | 2 | "all"` over `dependsOn` / `dependedBy`, with `OVERRIDES` edge exclusion from dependency traversal *(Planned / New)* per [`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md) and [`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), and `getSectionGoverningDecisions` allow the agent to inspect decision chains with zero reliance on Markdown prose.
2. **Dedicated Interactive Network Graph UI (`DecisionGraphExplorer`):**
   - Accessed via a dedicated **`Decision Graph`** button in the Workspace Files panel (`../../src/components/agent/decision-graph-explorer.tsx`) rather than opening raw JSON in the Markdown editor, rendering an interactive directed network where users can click any node or relationship edge to inspect linked decisions, rationales, and jump to affected sections (default `lifecycleStatus === "IN"` filtering *(Planned / New)*).
   - Exact JSON schemas, BFS tool contracts, and UI specifications are defined in [`SRS-01`](../../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) (§4.1) and [`SRS-03`](../../specs/srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md) (§4).

### 2.3. Atomic SQL Optimistic Concurrency Control (`OCC`), `1-shot Rebase` & `Node 7` Persistence Completeness *(Planned / New)*

1. **Atomic SQL `OCC` Contract (`../../src/core/workspace/provider.ts`, `../../src/core/workspace/cloud-provider.ts`):**
   - `IWorkspaceProvider.readDecisionLedger()` returns `{ document: DecisionLedgerDocument; version: number; etag: string }` so every consumer receives the authoritative concurrency token alongside the ledger payload.
   - `CloudPostgresWorkspaceProvider.writeDecisionLedger(document, options)` enforces atomic conditional SQL updates via `WHERE ... AND eq(schema.files.version, currentVersion)` (paired with `expectedEtag` validation) and `.returning({ id: schema.files.id })`. An empty `.returning(...)` result indicates a concurrent write race and immediately raises `DecisionLedgerConflictError` (`409 DECISION_LEDGER_CONFLICT`).
2. **`Node 7` Deterministic `1-shot Rebase` (`../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`):**
   - `ledgerCommitNode` (`Node 7`) wraps `ctx.workspaceProvider.writeDecisionLedger(...)` with a deterministic `1-shot Rebase` recovery path when `DecisionLedgerConflictError` is thrown: it re-reads the latest `{ document, version, etag }` via `readDecisionLedger()`, merges non-conflicting newly committed nodes and edges onto the refreshed ledger state, and executes exactly one bounded retry using the updated `expectedVersion` and `expectedEtag`. If the retry still encounters `DecisionLedgerConflictError`, the node fails closed and surfaces the conflict error.
3. **`Node 7` Persistence Completeness & Legacy Helper Retirement (`../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`, `../../src/core/agent/atms/dag.ts`):**
   - `ledgerCommitNode` preserves `technicalConstraints` within `evaluatedAlternatives`, populates deduplicated `evidenceRefs` (`"fileId#headingSlug"` strings in `v2.1.0`), and persists typed `DirectedDecisionEdge` records (`DEPENDS_ON | REFINES | OVERRIDES`) carrying `edgeStrength`, `confidence`, `justification`, and `supersededByDecisionId` on `DecisionGraphNode`.
   - Legacy `project_decision_ledger` mirror/stub helpers (`loadProjectDecisionLedger` and `syncMasterLedgerToProjectStore` in `../../src/core/agent/atms/dag.ts`) are deprecated and retired in favor of `IWorkspaceProvider.readDecisionLedger()` and `IWorkspaceProvider.writeDecisionLedger()`.

## 3. Evaluated Alternatives & Single-Variable Rejection Rationales

To isolate the decision ledger storage, wire format, and query medium (`Ceteris Paribus`), all alternatives are evaluated while holding `Elixent HTMS` node semantics ([`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md)), `ChangeWeightBreakdown` ([`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md)), and the universal concept taxonomy (`../../src/core/agent/taxonomy/predefined-tags.ts`) constant:

1. **Alternative 1: Dedicated PostgreSQL Table (`project_decision_ledger` in `src/server/db/schema/project-decision-ledger.ts`)**
   - *Rejection Rationale:* Stores decision text outside the `files` sync and Zero-Knowledge encryption pipeline (exposing plaintext rationales in SQL even for encrypted workspaces), couples `../../src/core/agent/atms/dag.ts` to server database imports (`@/server/db`), and requires dual-storage translation whenever exporting or syncing a workspace offline.
2. **Alternative 2: Representing Decisions Exclusively in Markdown Tables or Hidden HTML Comments (`<!-- BEGIN:AGENT_DECISION_ALIGNMENT -->`)**
   - *Rejection Rationale:* Pollutes authored Markdown documents with synthetic agent metadata, lacks machine-verifiable referential integrity (`edges`), and forces the LLM to parse unstructured prose to infer transitive dependencies.
3. **Alternative 3: Uncompacted `v2.0.0` `DecisionLedgerDocument` (`decisions` Mirror + `indent=2` + Full Historical Nodes)**
   - *Rejection Rationale:* Empirical serialization measurements on the `DecisionLedgerDocument` schema (`3` alternatives with `technicalConstraints`, rationales, edges, hashes, and `nogoods`) show that uncompacted `v2.0.0` reaches `9,433.0 KB` (`9.21 MB`) at `N = 1,000` nodes (`5,077.9 KB` / `4.96 MB` even without the `decisions` mirror before `+33%` Base64 overhead), violating the `5.0 MB` E2EE payload limit ([`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md)).
4. **Alternative 4 (Accepted): Compacted `decisions.ledger.json` (`v2.1.0` Planned / New) with Deterministic Graph Tools & Interactive Visual Graph Explorer**
   - *Selection Rationale:* Unifies storage, offline `IndexedDB` caching, Zero-Knowledge encryption (`AES-256-GCM`), Turn-Linked rollback, and `.zip` export under a single compact JSON graph artifact, makes `../../src/core/agent/atms/dag.ts` $100\%$ isomorphic and client-safe, enables deterministic $k$-hop dependency traversal, and keeps `1,200–1,500` active nodes (`<= 3.75 MB` pre-Base64) safely under the `5.0 MB` (`5,120 KB`) E2EE ceiling.

## 4. Controlled Trade-off Matrix

| Evaluation Criterion (Isolated to Decision Ledger Medium & Wire Format) | Accepted Solution (`decisions.ledger.json` `v2.1.0` Compacted) | Rejected `v2.0.0` Uncompacted (`decisions` Mirror + `indent=2`) | Alternative 1 (SQL `project_decision_ledger` Table) | Alternative 2 (Markdown Prose / HTML Comments) |
| :--- | :--- | :--- | :--- | :--- |
| **Zero-Knowledge Workspace Encryption Compatibility** | $100\%$ (`AES-256-GCM` within `5.0 MB` ceiling up to `1,200–1,500` nodes) | $100\%$ encrypted, but breaches `5.0 MB` at `< 1,000` nodes (`9.21 MB` pre-Base64) | $0\%$ (Plaintext SQL columns `topic_slug`, `selection_rationale`) | $100\%$ (Inside `.md` files, but pollutes user prose) |
| **Empirical Payload Size at `N = 1,000` Nodes (`500` `nogoods`)** | **`~2.5–3.1 MB`** pre-Base64 (**`~3.3–4.1 MB`** post-`+33%` Base64) | `9,433.0 KB` (`9.21 MB`) with `decisions` mirror; `5,077.9 KB` (`4.96 MB`) without mirror | N/A (Row-based SQL) | Scales with document prose |
| **Deterministic $k$-Hop Dependency Traversal for Agent** | $O(V + E)$ exact BFS via `traverseDecisionDependencies` (`maxDepth: 1 \| 2 \| 'all'`) | $O(V + E)$ exact BFS | Requires custom SQL recursive queries; no agent exploration tool | Unreliable (Relies on LLM reading prose faithfully) |
| **Isomorphic Client/Server Safety (`dag.ts`)** | $100\%$ pure TypeScript (`0` `@/server/db` imports) | $100\%$ pure TypeScript | Violates client boundary (`imports @/server/db`) | Pure text |
| **Concurrent Write Safety (`HITL` Resume / Multi-Tab)** | Atomic SQL `OCC` (`{ document, version, etag }`, `WHERE version = currentVersion` + `.returning({ id })`) + `Node 7` `1-shot Rebase` *(Planned / New)* | Unconditional overwrite risk without atomic SQL `WHERE version` predicate | Row-level SQL locks, but plaintext & server-coupled | Unstructured text merge conflicts |
| **User Inspection Experience** | Interactive visual network graph (`Nodes + Clickable Edges`, `IN`-only default) | Interactive visual network graph | Hidden database table | Raw text clutter inside `.md` documents |

## 5. Consequences, Conflict Reconciliation & Migration Trigger

### 5.1. Architectural Consequences
- **Positive:** Eliminates SQL plaintext leaks for encrypted workspaces, removes `@/server/db` imports from `../../src/core/agent/atms/dag.ts`, eliminates the `__PROJECT_TAXONOMY__` sentinel row, gives both the agent and user deterministic graph traversal capabilities, and reduces serialized payload size so `N = 1,000` active nodes (`~3.3–4.1 MB` post-Base64) and up to `1,200–1,500` active nodes (`~3.75 MB` pre-Base64 / `~5.0 MB` post-Base64) remain within the E2EE ceiling.
- **Negative / Operational Trade-off:** Cross-decision queries operate on the parsed JSON graph in memory rather than SQL `WHERE` predicates, requiring `decisions.ledger.json` to be loaded per active workspace turn; compact JSON (`JSON.stringify(doc)`) is not human-formatted, requiring `DecisionGraphExplorer` (or JSON formatting on demand) for manual inspection.
- **Backward Compatibility & Concurrency Contract *(Planned / New)*:** `normalizeProviderLedgerToV2` (`../../src/core/agent/atms/dag.ts`) and `readDecisionLedger` (`../../src/core/workspace/cloud-provider.ts`) will read legacy `v2.0.0` documents (including `decisions` maps), return `{ document, version, etag }`, and normalize to `v2.1.0` on write. `Node 7` (`ledgerCommitNode`) bounds concurrent-conflict recovery to one deterministic `1-shot Rebase` pass before surfacing `DecisionLedgerConflictError`.

### 5.2. Prior-ADR Conflict Reconciliation & Cross-ADR Alignment
- **[`ADR-005`](../01_architecture_vision_and_adrs.md) (§3.5):** Supersede the `project_decision_ledger` SQL table specification, replacing it with `decisions.ledger.json`.
- **[`ADR-002`](../01_architecture_vision_and_adrs.md) (§3.2 Migration Trigger):** Reference `decisions.ledger.json` instead of `project_decision_ledger`.
- **[`02_agent_orchestration_and_decision_engine.md`](../02_agent_orchestration_and_decision_engine.md) (§5) & [`05_data_contracts_and_lugx_migration_plan.md`](../05_data_contracts_and_lugx_migration_plan.md) (§1.3):** Retire `../../src/server/db/schema/project-decision-ledger.ts`, deprecate and remove legacy mirror helpers (`loadProjectDecisionLedger`, `syncMasterLedgerToProjectStore` in `../../src/core/agent/atms/dag.ts`), and ensure zero `@/server/db` imports in `../../src/core/agent/atms/dag.ts`.
- **[`ADR-014`](./adr_014_deterministic_change_weight_and_anti_domino_gate.md):** *(Planned / New)* Persist `ChangeWeightBreakdown` (`baseTotal` and `effectiveTotal`), `AnchoredSectionTarget.relativePath` (for deterministic path weighting), and `ownBodyHash` (`32`-hex-char prefix) inside `DecisionGraphNode`, while excluding `OVERRIDES` edges from `dependsOn` / `dependedBy`.
- **[`ADR-016`](./adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md):** *(Planned / New)* Enforce compact `JSON.stringify` in `writeDecisionLedger` (`../../src/core/workspace/cloud-provider.ts`) and `vault_file_commit_required` (`../../src/core/agent/nodes/resolution-and-ledger-nodes.ts`) to stay within the `5.0 MB` (`5,120 KB`) encrypted payload limit.
- **[`ADR-017`](./adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md):** *(Planned / New)* Persist `lifecycleStatus` (`IN | STALE | OUT | SUPERSEDED`), sparse `alternativeJustifications`, and `SUPERSEDED` historical node compaction in `v2.1.0`.
- **[`ADR-018`](./adr_018_scoped_semantic_nogood_registry_and_hard_veto.md):** *(Planned / New)* Store the workspace `nogoods` registry (`maxActiveNogoods = 500`) inside `DecisionLedgerDocument` (`v2.1.0`).

### 5.3. Migration Trigger (When to Revisit — Sharding Threshold)

| Empirical Benchmark Tier (`DecisionLedgerDocument` Schema) | `v2.0.0` (`decisions` Mirror + `indent=2`) | `v2.0.0` (No Mirror + `indent=2`) | `v2.1.0` Compacted (Pre-Base64) | `v2.1.0` Compacted (Post-`+33%` Base64) |
| :--- | :---: | :---: | :---: | :---: |
| **`N = 50`** (`20` `nogoods`) | `468.1 KB` (`0.46 MB`) | `250.6 KB` (`0.24 MB`) | `~155 KB` | `~206 KB` |
| **`N = 200`** (`100` `nogoods`) | `1,885.8 KB` (`1.84 MB`) | `1,015.1 KB` (`0.99 MB`) | `~620 KB` | `~825 KB` |
| **`N = 1,000`** (`500` `nogoods`) | `9,433.0 KB` (`9.21 MB`) | `5,077.9 KB` (`4.96 MB`) | `~2.5–3.1 MB` | `~3.3–4.1 MB` (within `5.0 MB` ceiling) |
| **`N = 1,500`** (`500` `nogoods`, projected) | `~14.1 MB` | `~7.6 MB` | **`~3.75 MB`** | **`~5.0 MB`** (**Sharding Trigger**) |

*Note: Byte sizes above are empirical measurements (and `N = 1,500` projections) from a `DecisionLedgerDocument` serialization benchmark (`3` alternatives with `technicalConstraints`, rationales, edges, hashes, and `nogoods`).*

**Trigger Condition:** If a single workspace's `decisions.ledger.json` grows to **`1,200–1,500` active decision nodes** (`ledgerShardTriggerNodes = 1500`, Planned / New) or its unencrypted compact JSON payload approaches **`3.75 MB`** (`<= 5.0 MB` / `5,120 KB` after `+33%` `AES-256-GCM` Base64 encoding overhead), partition `decisions.ledger.json` into a root graph index (`decisions.index.json` holding `edges`, `taxonomy`, `nogoods`, and lightweight node headers) and domain-sharded node files while keeping the four agent traversal tool signatures identical.
