# Elixent Documentation — Master Structural Index

This index maps every document under `docs/`. It is a **structural map only**:
operational documentation rules live outside this file — see
[DOCUMENTATION_GUIDELINES.md](./DOCUMENTATION_GUIDELINES.md) for repository-visible
authoring standards (enforced locally via `.agents/rules/`). Source code and
automated tests remain the single source of truth for all technical claims.

---

## 1. Directory Tree Map

```
docs/
├── README.md                          ← you are here (structural master index)
├── DOCUMENTATION_GUIDELINES.md        ← repository-visible authoring standards & planning governance
├── CHANGELOG.md                       ← release history (Elixent v0.1.0 to v0.36.1; archived LUGX v1.0.0–v1.46.3)
├── TECHNICAL_DEBT_REGISTER.md         ← living technical debt & architectural decisions (TD-01 to TD-22)
├── METRICS.json                       ← automated single source of truth for test & suite metrics
│
├── architecture/                      ← subsystem designs, protocols, state machines
│   ├── 01_architecture_vision_and_adrs.md
│   ├── 02_agent_orchestration_and_decision_engine.md
│   ├── 03_workspace_ast_editor_and_vault_integration.md
│   ├── 04_credit_metering_and_settlement_architecture.md
│   ├── 05_data_contracts_and_lugx_migration_plan.md
│   ├── adrs/                          ← standalone Architectural Decision Records (ADR-006, 007, 009..022)
│   │   ├── adr_006_unified_vite_tanstack_hono_rpc_architecture.md
│   │   ├── adr_007_dual_plane_separation_and_als_request_context.md
│   │   ├── adr_009_native_graph_orchestration_engine.md
│   │   ├── adr_010_replay_safe_node_boundary_topology.md
│   │   ├── adr_011_multi_workspace_data_isolation_model.md
│   │   ├── adr_012_json_decision_ledger_and_graph_traversal.md
│   │   ├── adr_013_epistemic_framing_decoupling_system2_system1.md
│   │   ├── adr_014_deterministic_change_weight_and_anti_domino_gate.md
│   │   ├── adr_015_two_tier_workspace_undo_and_turn_rollback.md
│   │   ├── adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md
│   │   ├── adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md
│   │   ├── adr_018_scoped_semantic_nogood_registry_and_hard_veto.md
│   │   ├── adr_019_post_discovery_lazy_semantic_drift_guard.md
│   │   ├── adr_020_unified_system_one_provider_batching_and_locale_routing.md
│   │   ├── adr_021_dual_space_conformal_triage_and_hitl_pruning.md
│   │   └── adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md
│   ├── sync/                          ← offline-first sync engine, concurrency & storage
│   ├── ai/                            ← Gemini LLM streaming, atomic commit & quota lifecycle
│   └── security/                      ← rate limiting, Hono session middleware, crypto workers & ZK log masking
│
├── reference/                         ← living API contracts, hooks & testing runner specifications
│   ├── sync-api.md                    ← REST contracts for /api/files/sync & client hook contracts
│   ├── ui-streaming-readiness.md      ← G1–G13 readiness-gate compliance matrix
│   ├── test-database-isolation.md     ← isolated Neon test runner & fail-closed guard specification
│   └── ci-pipeline.md                 ← 7-stage CI workflow, progressive fail-closed release gate & summary contract
│
├── guides/                            ← operational how-to guides & feature walkthroughs
│   ├── billing/                       ← Stripe products, webhooks & checkout lifecycle
│   ├── editor/                        ← CodeMirror 6 UI enhancements, search/replace & export guide
│   └── ai/                            ← decoupled Gemini model configuration via models.config.json
│
├── specs/                             ← living technical specifications & design blueprints
│   ├── elixent_sync_and_execution_srs.md  ← SRS: Local-First identity verification & conditional state flushing
│   ├── ai-key-rotation-and-resilience.md
│   ├── offline-sync-blueprint.md      ← foundational blueprint for IndexedDB offline synchronization
│   ├── ui-streaming-requirements.md
│   ├── srs_01_agent_orchestration_decision_graph_and_weight_engine.md
│   ├── srs_02_multi_workspace_isolation_and_zk_vault_governance.md
│   ├── srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md
│   ├── srs_04_multi_provider_ai_gateway_and_wallet_metering.md
│   ├── srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md
│   └── srs_06_system_one_provider_conformal_triage_and_calibration.md
│
├── Plans/                             ← active official technical execution roadmaps (no active plans; stabilization plan archived in records/plans/)
│
├── records/                           ← engineering records, incidents, audits, closures & plans archive
│   ├── incidents/                     ← root-cause post-mortems (test-database-safety.md, codemirror-syntax-tree-parse-budget-race.md)
│   ├── audits/                        ← verification audit records (comprehensive-test-suite-audit-and-refactor-baseline.md, unified-security-and-engineering-audit.md)
│   ├── closures/                      ← official milestone & phase closure dossiers (Phases 1–20, Core Hardening)
│   │   ├── phase-01-to-06-markdown-editor/
│   │   ├── phase-11-to-15-core-infrastructure/
│   │   ├── phase-16-vault-encryption/
│   │   ├── phase-17-to-20-production-readiness/
│   │   ├── extensions/                ← pdf worker extraction, vault import, sub-line diff3 & v1.46.1 offline auto-merge closure
│   │   ├── core-hardening/            ← core hardening dossiers (Phase 1–18: metrics, links, skipped tests, Redis, contracts, reducers, schema, identity, crypto hierarchy, encrypted content governance, AI settlement, Stripe 1:N, Redis fail-closed & cron overlap, local sync queue CAS, durable IDB conflict quarantine, CI dependency audit gate, thin coordinator sync-manager decomposition, use-editor-conflict extraction)
│   │   ├── elixent-execution/         ← Elixent 12-phase execution plan closures (Phases 1–12: core hardening, dependencies & schema migration, lean models registry, flush-first settlement, AST slicer & BM25, ZK vault & encrypted checkpoints, concept taxonomy & conformal APS, ATMS DAG & cascade BFS, AgentGraphState channels, pure reducers, 7-stage nodes & compiled LangGraph StateGraph, CodeMirror 6 multi-hunk ghost & unified agent SSE stream route, agent chat panel, HITL cards, credit balance views & incremental editor sync, and final legacy 5-operation purge, test suite migration & living documentation sync dossiers)
│   │   ├── framework-migration/       ← Framework migration plan closures (Phase 1: archive prior plan, packages & session middleware; Phase 2: migrate all 8 API routes & auth callback to Hono; Phase 3: decouple server actions & mount typed Hono RPC; Phase 4: wire client hooks & UI to Hono RPC client & strip directives; Phase 5: Vite 6 SPA entry, TanStack Router views & unified Hono Node server; Phase 6: final Next.js purge, test suite alignment to standard Request & CI/E2E closure)
│   │   ├── nextjs-decoupling/         ← Next.js decoupling & Clean Architecture closures (Phase 1: archive framework plan, compiler/env cleanup & boundary guard; Phase 2: purge middleware relics, file-ops facade & unify Hono RPC contracts; Phase 2.5: purge Vitest bridge, fix boundary leaks & harden RPC/auth security DEF-A01..A08; Phase 2.6: post-audit remediation phase-02-6-remediation-of-p1-p2-p25-audit-findings.md; Phase 3: native TanStack Router validateSearch, 404 boundary & pure SPA idioms phase-03-tanstack-router-validate-search-and-pure-spa-idioms.md; Phase 4: align living architecture specs, subsystem docs, guides & technical debt register + plan archival phase-04-living-architecture-docs-sync-and-final-closure.md)
│   │   ├── architectural-evolution/   ← Architectural Evolution execution plan closures (Phase 0..6: ADR reconciliation, baseline clean-cut & prefix standardization, multi-workspace isolation & ZK governance, Elixent Native Graph Engine, 9 Canonical Nodes, Weight Gate & @langchain/* purge, Hono SSE/RPC wiring, ephemeral ZK bridge & AgentChatPanel controls, multi-tab editor, persistent ghost review, Decision Graph UI & Two-Tier Undo, and Phase 6 comprehensive verification, Playwright E2E expansion & release gate closure)
│   │   └── architectural-stabilization/ ← Architectural Stabilization execution plan closures (`elixent-architectural-stabilization-plan.md`; Phase 1: Multi-Provider Model Registry, AI Gateway Resilience & Metering Hardening; Phase 3: Native Graph Runtime, v: 2 Gzip Checkpoints, Reducers & State Channels; Phase 4: Unified SystemOneProvider, Dual-Space Conformal Triage & Offline Calibration / Drift Monitor; Phase 5: 9+1 Canonical Nodes, Post-Settlement Viability Gate, Lazy Drift Guard, Node 7 Atomic OCC Rebase, Fail-Closed Boundaries & Hono SSE Route; Phase 6: Client UX & Dev Server Hardening — Real-Time Transcript, 9+1 Stages, Guarded HITL, Decision Graph UI, Decimal Balance & Vite Abort; Phase 7: Comprehensive Verification, Popperian 7-Gate Calibration Harness, Playwright E2E Journeys & Plan Archival)
│   ├── plans/                         ← completed historical execution plans (elixent-architectural-stabilization, elixent-architectural-evolution, nextjs-decoupling, framework-migration, agentic-architecture, comprehensive-technical-remediation-plan-lugx-v1, technical-execution, hybrid-vault, markdown-editor, M6)
│   └── archive/                       ← superseded, halted, or abandoned specs & LUGX v1 historical baseline (lugx-v1/foundation/, CHANGELOG-LUGX-v1.md)
│
└── .Plans/                            ← internal candidate planning incubator (Arabic, untracked via .gitignore)
```

---

## 2. Document Index

### 2.1. Central Registers (`docs/`)

| Document | Scope & Purpose |
| :--- | :--- |
| [README.md](./README.md) | Structural master index mapping every document in the repository |
| [DOCUMENTATION_GUIDELINES.md](./DOCUMENTATION_GUIDELINES.md) | Policy on create/update/merge, nested directories, evidence discipline, and dual-track planning governance |
| [CHANGELOG.md](./CHANGELOG.md) | Append-only chronological release notes starting at Elixent v0.0.1 (with LUGX v1.0.0–v1.46.3 archived) |
| [TECHNICAL_DEBT_REGISTER.md](./TECHNICAL_DEBT_REGISTER.md) | Living register of accepted debts, mitigations, and resolution status (TD-01 to TD-22) |
| [METRICS.json](./METRICS.json) | Centralized single source of truth for test suite counts and verification numbers |

---

### 2.2. Architecture (`architecture/`) — Living Subsystem Documentation

#### Elixent Platform Architecture Suite (`architecture/01`–`05`)

| Document | Scope |
| :--- | :--- |
| [01_architecture_vision_and_adrs.md](./architecture/01_architecture_vision_and_adrs.md) | Authoritative system vision, high-level topology, and Architectural Decision Records (ADR-001 to ADR-005, ADR-008) |
| [02_agent_orchestration_and_decision_engine.md](./architecture/02_agent_orchestration_and_decision_engine.md) | Multi-agent orchestration pipeline, router-critic loop, and deterministic decision engine |
| [03_workspace_ast_editor_and_vault_integration.md](./architecture/03_workspace_ast_editor_and_vault_integration.md) | CodeMirror 6 AST surgical patching, bidirectional isolation, and Zero-Knowledge vault boundary |
| [04_credit_metering_and_settlement_architecture.md](./architecture/04_credit_metering_and_settlement_architecture.md) | Token-to-credit metering, dual-phase atomic reservation leases, and financial settlement ledger |
| [05_data_contracts_and_lugx_migration_plan.md](./architecture/05_data_contracts_and_lugx_migration_plan.md) | Canonical data contracts, Drizzle PostgreSQL schema evolution, and LUGX v1 to Elixent migration blueprint |

#### Architectural Decision Records Registry (`architecture/adrs/`)

| Document | Scope |
| :--- | :--- |
| [adr_006_unified_vite_tanstack_hono_rpc_architecture.md](./architecture/adrs/adr_006_unified_vite_tanstack_hono_rpc_architecture.md) | ADR-006: Replacing Next.js 16 with Unified Web-Standard Architecture (Vite 6 SPA + TanStack Router + Hono RPC) |
| [adr_007_dual_plane_separation_and_als_request_context.md](./architecture/adrs/adr_007_dual_plane_separation_and_als_request_context.md) | ADR-007: Dual-Plane Separation (`ICloudControlPlane` vs. `IWorkspaceProvider`) & Request-Scoped `AsyncLocalStorage` Context |
| [adr_009_native_graph_orchestration_engine.md](./architecture/adrs/adr_009_native_graph_orchestration_engine.md) | ADR-009: Replacing `@langchain/langgraph` with Zero-Dependency Native Graph Engine & Single-Table Encrypted Checkpoints |
| [adr_010_replay_safe_node_boundary_topology.md](./architecture/adrs/adr_010_replay_safe_node_boundary_topology.md) | ADR-010: Replay-Safe Node Boundaries, Deterministic State-Predicate Routing Gates (G-01..G-06) & Workspace Mutator |
| [adr_011_multi_workspace_data_isolation_model.md](./architecture/adrs/adr_011_multi_workspace_data_isolation_model.md) | ADR-011: Multi-Workspace Structural Isolation Model, Default Workspace Resolution & Unified `workspaceId` Scoping |
| [adr_012_json_decision_ledger_and_graph_traversal.md](./architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) | ADR-012: JSON Decision Ledger (`decisions.ledger.json`) SSOT & Deterministic Graph Traversal Tools |
| [adr_013_epistemic_framing_decoupling_system2_system1.md](./architecture/adrs/adr_013_epistemic_framing_decoupling_system2_system1.md) | ADR-013: Epistemic Framing Decoupling System 2 Intent from System 1 Scoring & Workspace Grounding |
| [adr_014_deterministic_change_weight_and_anti_domino_gate.md](./architecture/adrs/adr_014_deterministic_change_weight_and_anti_domino_gate.md) | ADR-014: Deterministic Six-Component Change Weight ($W_{\text{base}} / W_{\text{eff}}$), Three-Zone Confidence Routing & Anti-Domino Gate |
| [adr_015_two_tier_workspace_undo_and_turn_rollback.md](./architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md) | ADR-015: Two-Tier Workspace Undo & Turn Rollback Across Open/Closed Files & Invalidation DAG |
| [adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md](./architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) | ADR-016: Zero-Knowledge Encryption Granularity, Mandatory Workspace Governance & Ephemeral AI Bridge |
| [adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md](./architecture/adrs/adr_017_elixent_htms_paradigm_lifecycle_and_atomic_projection.md) | ADR-017: Elixent HTMS Four-State Lifecycle (`IN \| STALE \| OUT \| SUPERSEDED`), Positive Justifications & Single Atomic Projection Commit |
| [adr_018_scoped_semantic_nogood_registry_and_hard_veto.md](./architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md) | ADR-018: Scoped Semantic Nogood Registry (`decisions.ledger.json`) & Deterministic `Node 5` `ESCALATE_HITL_NOGOOD` Hard Veto |
| [adr_019_post_discovery_lazy_semantic_drift_guard.md](./architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md) | ADR-019: Post-Discovery $O(N)$ `ownBodyHash` Lazy Semantic Drift Guard & Selective `SystemOneProvider` Escalation |
| [adr_020_unified_system_one_provider_batching_and_locale_routing.md](./architecture/adrs/adr_020_unified_system_one_provider_batching_and_locale_routing.md) | ADR-020: Unified `SystemOneProvider` Abstraction, Shared-State Batching, 7-Predicate `Lazy Consumption` & Arabic/RTL Routing |
| [adr_021_dual_space_conformal_triage_and_hitl_pruning.md](./architecture/adrs/adr_021_dual_space_conformal_triage_and_hitl_pruning.md) | ADR-021: Dual-Space Conformal Risk Triage (`triageIndependentNoul` + Midpoint APS), Epistemic Safety Gates & Guarded HITL Pruning |
| [adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md](./architecture/adrs/adr_022_offline_conformal_calibration_and_dual_layer_drift_monitoring.md) | ADR-022: Offline Paired Conformal Calibration ($N_0 \ge 200$), `userId`-Bound Dual-Layer Drift Monitoring, Anti-Ratchet & Popperian Gates |

#### Sync & Storage Engine (`architecture/sync/`)

| Document | Scope |
| :--- | :--- |
| [sync-lifecycle-architecture.md](./architecture/sync/sync-lifecycle-architecture.md) | Offline sync lifecycle, user-scoped partitioning, explicit `SyncStatus` state machine, cryptographic gateway (`SyncCryptoGateway`) |
| [queue-gc-rollback-architecture.md](./architecture/sync/queue-gc-rollback-architecture.md) | Operations queue, exponential backoff/dead-letter, state-safe GC, rollback isolation |
| [three-way-conflict-resolution.md](./architecture/sync/three-way-conflict-resolution.md) | 3-way merge engine, base snapshots, false-conflict elimination, encrypted inbound gateway, conflict dialog, and centralized syntax validation |
| [editor-sync-orchestration.md](./architecture/sync/editor-sync-orchestration.md) | Unified editor write controller: autosave gates, reconciliation, AI transaction guard, inbound remote decryption |
| [file-ownership-and-versioning.md](./architecture/sync/file-ownership-and-versioning.md) | Server-side ownership enforcement, hierarchy safety, optimistic locking (412/428) |
| [sync-architecture-overview.md](./architecture/sync/sync-architecture-overview.md) | Layered sync system overview with Mermaid architecture & sequence flows, actual `useSync` hook contract, Phase 23 quarantine backpressure & diagnostics governance |

#### AI LLM Subsystem (`architecture/ai/`)

| Document | Scope |
| :--- | :--- |
| [ai-streaming-protocol.md](./architecture/ai/ai-streaming-protocol.md) | NDJSON wire protocol, session FSM, adversarial hardening |
| [ai-quota-reservation-lifecycle.md](./architecture/ai/ai-quota-reservation-lifecycle.md) | AI quota reservations, deduplication, 24h key rotation, settlement matrix (§4-D) |
| [ai-atomic-commit-architecture.md](./architecture/ai/ai-atomic-commit-architecture.md) | Transactional AI commit binding file update + quota settlement + version guard |

#### Security & Rate Limiting (`architecture/security/`)

| Document | Scope |
| :--- | :--- |
| [security-and-rate-limiting.md](./architecture/security/security-and-rate-limiting.md) | Hono Session Middleware auth gating, rate limiter tiers, Markdown normalization & XSS sanitization, Dual-Tier Hybrid Encryption (AES-GCM-256 + PBKDF2 600K worker, BIP-39 recovery, WebAuthn PRF Hardware Biometrics & 6-digit PIN, AAD integrity, RAM sanitization, device trust revocation via migration 0009, AI opt-in via migration 0010, Zero-Knowledge log hygiene & volatile RAM zeroing), cron purge |

---

### 2.3. Reference (`reference/`) — Living Technical Contracts

| Document | Scope |
| :--- | :--- |
| [sync-api.md](./reference/sync-api.md) | REST contract for `/api/files/sync` and `/api/files/:id`, client-side sync events, cryptographic interfaces, `LogSanitizer`, `SyncErrorHandler` & `SyncPerformanceMonitor` contracts |
| [ui-streaming-readiness.md](./reference/ui-streaming-readiness.md) | G1–G13 readiness-gate compliance matrix, dual atomicity model, feature flags |
| [test-database-isolation.md](./reference/test-database-isolation.md) | Phase 10: isolated Neon test branch — fail-closed guard, `test` vs `test:live` split, CI multi-stage pipeline, closure evidence |
| [ci-pipeline.md](./reference/ci-pipeline.md) | 7-stage CI workflow, progressive fail-closed release gate, and `$GITHUB_STEP_SUMMARY` reporting specification |

---

### 2.4. Guides (`guides/`) — Operational How-To Guides

#### Billing & Monetization (`guides/billing/`)

| Document | Scope |
| :--- | :--- |
| [stripe-setup.md](./guides/billing/stripe-setup.md) | Stripe products, webhooks, env vars, test cards, go-live checklist |
| [stripe-integration.md](./guides/billing/stripe-integration.md) | Payment flow, library functions, API routes, troubleshooting |

#### Markdown Editor & Ingestion (`guides/editor/`)

| Document | Scope |
| :--- | :--- |
| [editor-ui-enhancements.md](./guides/editor/editor-ui-enhancements.md) | UI restructuring, copy/move file ops, dynamic statistics, text direction management menu, code block LTR locking, unified typography |
| [search-replace-feature.md](./guides/editor/search-replace-feature.md) | Editor search/replace behavior, debounce logic, shortcuts |
| [data-export-guide.md](./guides/editor/data-export-guide.md) | Data export subsystem architecture, Zero-Knowledge plaintext governance barrier, Markdown & Plain Text strategies, factory patterns, and validation rules |

#### AI Configuration (`guides/ai/`)

| Document | Scope |
| :--- | :--- |
| [ai-models-config.md](./guides/ai/ai-models-config.md) | Decoupled Gemini model/hyperparameter configuration via `models.config.json` |

---

### 2.5. Specifications (`specs/`)

| Document | Scope |
| :--- | :--- |
| [elixent_sync_and_execution_srs.md](./specs/elixent_sync_and_execution_srs.md) | Software Requirements Specification: Local-First identity verification & conditional React state flushing (v0.20.5) |
| [offline-sync-blueprint.md](./specs/offline-sync-blueprint.md) | Original offline-first blueprint: storage engine, background sync, roadmap M1–M8 |
| [ai-key-rotation-and-resilience.md](./specs/ai-key-rotation-and-resilience.md) | Circuit breaker states, key lifecycle, streaming watchdogs & terminality contract |
| [ui-streaming-requirements.md](./specs/ui-streaming-requirements.md) | Requirements/invariants for ephemeral ghost preview & atomic undo |
| [srs_01_agent_orchestration_decision_graph_and_weight_engine.md](./specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md) | SRS-01: Agent Orchestration Engine, Canonical Decision Graph & Deterministic Change Weight Gate |
| [srs_02_multi_workspace_isolation_and_zk_vault_governance.md](./specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md) | SRS-02: Multi-Workspace Isolation, File Lifecycle Management & Zero-Knowledge Vault Governance |
| [srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md](./specs/srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md) | SRS-03: Multi-File Editor Tabs, Ghost Review Lifecycle, Interactive Decision Graph UI & Two-Tier Undo |
| [srs_04_multi_provider_ai_gateway_and_wallet_metering.md](./specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md) | SRS-04: Multi-Provider AI Gateway Routing & Open-Ceiling Wallet-Bounded Credit Metering |
| [srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md](./specs/srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) | SRS-05: Elixent HTMS Four-State Lifecycle, Scoped Semantic Nogoods & Lazy `ownBodyHash` Semantic Drift Guard |
| [srs_06_system_one_provider_conformal_triage_and_calibration.md](./specs/srs_06_system_one_provider_conformal_triage_and_calibration.md) | SRS-06: Unified `SystemOneProvider`, Dual-Space Conformal Triage, Guarded HITL Pruning & Offline/Drift Calibration |

---

### 2.6. Plans (`Plans/`) — Active Execution Plans (English)

| Document | Scope & Status |
| :--- | :--- |
| *(No active plans)* | All phases (`Phases 1–7`) of the Elixent Architectural Stabilization roadmap completed in `v0.36.0`; [`elixent-architectural-stabilization-plan.md`](./records/plans/elixent-architectural-stabilization-plan.md) is archived under [`docs/records/plans/`](./records/plans/) |

> **Dual-Track Planning Policy:** The `.Plans/` directory in the repository root is an **internal candidate planning incubator** (written in Arabic, untracked in Git via `.gitignore`). It serves as a scratchpad for drafting, evaluating, and incubating future ideas. Once an engineering plan is approved and executed, its authoritative English edition is published and tracked here under `docs/Plans/`.

---

### 2.7. Records (`records/`) — Engineering Records, Audits & Milestone Closures

#### Incidents (`records/incidents/`)

| Document | Scope / Date |
| :--- | :--- |
| [test-database-safety.md](./records/incidents/test-database-safety.md) | Unscoped test delete incident record, root cause, placeholder UUID architecture & cleanup guards — closed 2026-08-23 |
| [codemirror-syntax-tree-parse-budget-race.md](./records/incidents/codemirror-syntax-tree-parse-budget-race.md) | Lezer parser incremental parse-budget race under test concurrency, ensureSyntaxTree AST synchronization — closed 2026-10-02 |

#### Audits (`records/audits/`)

| Document | Scope / Date |
| :--- | :--- |
| [nextjs-decoupling-phases-1-and-2-forensic-audit.md](./records/audits/nextjs-decoupling-phases-1-and-2-forensic-audit.md) | Forensic architectural and code review of Next.js decoupling Phases 1 & 2 (8 verified findings, dual-plane RPC analysis) — 2026-11-11 |
| [comprehensive-test-suite-audit-and-refactor-baseline.md](./records/audits/comprehensive-test-suite-audit-and-refactor-baseline.md) | Exhaustive test suite audit and refactoring baseline (134 files, 1,364 tests, 5 anti-pattern clusters, 89 sacred regressions) — 2026-10-28 |
| [unified-security-and-engineering-audit.md](./records/audits/unified-security-and-engineering-audit.md) | Comprehensive 7-module security, reliability & architectural audit (183 consolidated findings, v1.32.4 / commit `d2d60a7`) |
| [W10-Final-Closure-Round.md](./records/audits/W10-Final-Closure-Round.md) | Concurrency-window closure F1 (SQL optimistic locking on `PUT /api/files/:id`) & Vitest `singleFork` serialization — 2026-08-16 |

#### Milestone Closures (`records/closures/`)

| Directory | Scope |
| :--- | :--- |
| [phase-01-to-06-markdown-editor/](./records/closures/phase-01-to-06-markdown-editor/) | Phase 1 to Phase 6 closure dossiers: standalone CodeMirror 6 editor, adapter, Diff3 merge, streaming export, and TipTap purge |
| [phase-11-to-15-core-infrastructure/](./records/closures/phase-11-to-15-core-infrastructure/) | Phase 11 to Phase 15 closure dossiers: editor orchestration, auth ownership, Stripe webhooks, Supabase storage purge, and file sanitization |
| [phase-16-vault-encryption/](./records/closures/phase-16-vault-encryption/) | Phase 16 closure dossiers: isolated Crypto Worker, schemas, UI conversion engine, AI safety gates, and 10-point test matrix |
| [phase-17-to-20-production-readiness/](./records/closures/phase-17-to-20-production-readiness/) | Phase 17 to Phase 20 closure dossiers: dual-mode rate limiting, live multi-system integration, Playwright E2E testing, and production readiness dossier |
| [extensions/](./records/closures/extensions/) | PDF Worker extraction, spatial table reconstruction, Arabic normalizer, and vault import closure report; [ad-hoc automated test & CI ecosystem harmonization closure](./records/closures/extensions/ad-hoc-test-and-ci-ecosystem-alignment-closure.md); [Intra-Line Word-Level Diff & Sub-Line 3-Way Merge Upgrade closure](./records/closures/extensions/intra-line-word-diff-and-sub-line-3way-merge-closure.md); [Release v1.46.1 Offline Auto-Merge & Cross-Tab Sync closure](./records/closures/extensions/release-1-46-1-offline-automerge-and-crosstab-sync-closure.md); [Release v1.46.2 Architectural Remediation & Complete Lifecycle Hardening closure](./records/closures/extensions/release-1-46-2-architectural-remediation-and-lifecycle-hardening-closure.md); [Comprehensive Test Engineering Refactor & Playwright E2E Hardening closure](./records/closures/extensions/comprehensive-test-engineering-refactor-and-e2e-hardening-closure.md); [Release v0.20.5 Local-First Cookie Identity & Conditional React State Flushing closure](./records/closures/extensions/release-0-20-5-local-first-cookie-identity-and-conditional-state-flushing-closure.md) |
| [core-hardening/](./records/closures/core-hardening/) | Core Hardening dossiers: Phase 1 (metrics & SSOT sync), Phase 2 (internal link audit & CI link checker), Phase 3 (skipped tests & release gate), Phase 4 (Redis REST emulator, lock contention & fail-open), Phase 5 (contracts dictionary & discriminated storage), Phase 6 (pure state reducers & contractual safety nets), Phase 7 (PostgreSQL schema hardening, migrations & atomic interactive transactions), Phase 8 (server-authoritative identity, resource ownership guards, cycle detection & optimistic concurrency on deletions: [phase-08 closure dossier](./records/closures/core-hardening/phase-08-identity-ownership-and-cycle-detection-closure.md)), Phase 9 (cryptographic key hierarchy, standard AAD contexts & adaptive dual-try recovery migration: [phase-09 closure dossier](./records/closures/core-hardening/phase-09-crypto-hierarchy-and-adaptive-migration-closure.md)), Phase 10 (encrypted content governance, mandatory fileId & export warning modal: [phase-10 closure dossier](./records/closures/core-hardening/phase-10-encrypted-content-governance-closure.md)), Phase 11 (AI service, server-authoritative settlement, replay defense & decoupled commit: [phase-11 closure dossier](./records/closures/core-hardening/phase-11-ai-service-and-server-settlement-closure.md)), Phase 13 (Redis fail-closed policies, conditional ZADD, Upstash REST CI proxy, distributed cron locking & hermetic test isolation: [phase-13 closure dossier](./records/closures/core-hardening/phase-13-redis-fail-closed-and-cron-overlap-closure.md)), Phase 14 (local sync queue, monotonic localRevision, Lean CAS & pure queued-only coalescing: [phase-14 closure dossier](./records/closures/core-hardening/phase-14-local-sync-queue-and-atomic-cas-closure.md)), Phase 15 (durable IDB conflict quarantine, pull protection, deterministic Hunt-McIlroy Diff3 engine & user-scoped cross-tab isolation: [phase-15 closure dossier](./records/closures/core-hardening/phase-15-durable-idb-conflict-quarantine-diff3-and-tab-isolation-closure.md)), Phase 15.1 (deterministic dependency security audit gate with production fail-closed policy & TD-15 dev allowlist: [phase-15.1 closure dossier](./records/closures/core-hardening/phase-15-1-ci-dependency-security-audit-gate-closure.md)), Phase 16 (thin coordinator sync-manager decomposition, sub-engine extraction & SyncRollback preservation: [phase-16 closure dossier](./records/closures/core-hardening/phase-16-sync-manager-decomposition-and-thin-coordinator-closure.md)), and Phase 17 (standalone useEditorAutosave hook extraction, React 19 ref discipline, fail-closed vault unmount flush & security hardening: [phase-17 closure dossier](./records/closures/core-hardening/phase17-editor-autosave-react19.md)) |
| [elixent-execution/](./records/closures/elixent-execution/) | Elixent 12-phase execution plan closure dossiers: [Phase 1 Core Hardening closure dossier](./records/closures/elixent-execution/phase-01-core-hardening.md), [Phase 2 Dependencies, Pool & Schema Migration closure dossier](./records/closures/elixent-execution/phase-02-dependencies-pool-and-schema-migration.md), [Phase 3 Lean Model Registry & Lua Scripts closure dossier](./records/closures/elixent-execution/phase-03-lean-model-registry-derivation-and-lua.md), [Phase 4 Flush-First Cold Start & Settlement closure dossier](./records/closures/elixent-execution/phase-04-flush-first-cold-start-and-settlement.md), [Phase 5 Fence-Aware AST Heading Slicer, Section-Scoped Diff3 & Hybrid BM25 closure dossier](./records/closures/elixent-execution/phase-05-ast-slicer-diff3-and-bm25.md), [Phase 6 Zero-Knowledge Vault Boundary, Encrypted Checkpoints & Cloud Workspace Provider closure dossier](./records/closures/elixent-execution/phase-06-vault-boundary-checkpoints-and-provider.md), [Phase 7 Comprehensive Concept Taxonomy, Unified Decisions Client & Conformal APS closure dossier](./records/closures/elixent-execution/phase-07-concept-taxonomy-unified-decisions-and-conformal-aps.md), [Phase 8 Justification-Driven ATMS DAG, Candidate Retriever & Relational Linker closure dossier](./records/closures/elixent-execution/phase-08-justification-driven-atms-dag-candidate-retriever-and-relational-linker.md), [Phase 9 AgentGraphState Channels, Pure Reducers, 7-Stage Nodes & Compiled LangGraph StateGraph closure dossier](./records/closures/elixent-execution/phase-09-agent-graph-state-channels-pure-reducers-7-stage-nodes-and-compiled-langgraph-stategraph.md), [Phase 10 CodeMirror 6 Multi-Hunk Ghost Upgrade & Unified Agent SSE Stream Route closure dossier](./records/closures/elixent-execution/phase-10-codemirror-6-multi-hunk-ghost-upgrade-and-unified-agent-sse-stream-route.md), [Phase 11 Agent Chat Panel, HITL Question Cards, Credit Balance Views & Incremental Editor Sync closure dossier](./records/closures/elixent-execution/phase-11-agent-chat-panel-hitl-question-cards-credit-balance-views-and-incremental-editor-sync.md), and [Phase 12 Final Purge of Legacy 5-Operation Modules, Test Suite Migration & Living Documentation Sync closure dossier](./records/closures/elixent-execution/phase-12-final-legacy-purge-test-suite-migration-and-living-docs-sync.md) |
| [framework-migration/](./records/closures/framework-migration/) | Framework migration plan closure dossiers: [Phase 1 Archive Prior Plan, Packages & Session Middleware closure dossier](./records/closures/framework-migration/phase-01-archive-prior-plan-target-packages-and-session-middleware.md), [Phase 2 Migrate All 8 API Routes & OAuth Callback to Web-Standard Hono Routers closure dossier](./records/closures/framework-migration/phase-02-migrate-all-8-api-routes-and-oauth-callback-to-web-standard-hono-routers.md), [Phase 3 Decouple Server Actions & Mount Typed Hono RPC closure dossier](./records/closures/framework-migration/phase-03-decouple-server-actions-and-mount-typed-hono-rpc.md), [Phase 4 Wire Client Hooks & UI to Hono RPC Client & Strip Directives closure dossier](./records/closures/framework-migration/phase-04-wire-client-hooks-and-ui-to-hono-rpc-and-strip-directives.md), [Phase 5 Vite 6 SPA + TanStack Router & Unified Hono Server Entrypoint closure dossier](./records/closures/framework-migration/phase-05-vite-spa-tanstack-router-and-unified-hono-server.md), and [Phase 6 Final Next.js Purge, Test Suite Alignment & CI/E2E Closure dossier](./records/closures/framework-migration/phase-06-final-nextjs-purge-test-suite-alignment-and-ci-e2e-closure.md) |
| [nextjs-decoupling/](./records/closures/nextjs-decoupling/) | Next.js decoupling and Clean Architecture plan closure dossiers: [Phase 1 closure dossier](./records/closures/nextjs-decoupling/phase-01-archive-plan-clean-compiler-env-and-vite-boundary-guard.md) · [Phase 2 closure dossier](./records/closures/nextjs-decoupling/phase-02-purge-middleware-relics-turbopack-facade-and-unify-rpc-contracts.md) · [Phase 2.5 closure dossier](./records/closures/nextjs-decoupling/phase-02-5-purge-vitest-bridge-fix-boundary-leaks-and-harden-rpc.md) · [Phase 2.6 closure dossier](./records/closures/nextjs-decoupling/phase-02-6-remediation-of-p1-p2-p25-audit-findings.md) · [Phase 3 closure dossier](./records/closures/nextjs-decoupling/phase-03-tanstack-router-validate-search-and-pure-spa-idioms.md) · [Phase 4 closure dossier](./records/closures/nextjs-decoupling/phase-04-living-architecture-docs-sync-and-final-closure.md) |
| [architectural-evolution/](./records/closures/architectural-evolution/) | Architectural evolution & stabilization closure dossiers: [Phase 0 prior-ADR conflict resolution & living documentation reconciliation dossier](./records/closures/architectural-evolution/phase-00-prior-adr-conflict-resolution-and-living-docs-reconciliation.md) · [Phase 1 baseline pre-flight clean cut, prefix standardization & seam fixes dossier](./records/closures/architectural-evolution/phase-01-baseline-pre-flight-clean-cut-prefix-standardization-and-seam-fixes.md) · [Phase 2 multi-workspace isolation, decisions.ledger.json storage & ZK governance dossier](./records/closures/architectural-evolution/phase-02-multi-workspace-isolation-decision-ledger-storage-and-zk-governance.md) · [Phase 3 Elixent Native Graph Engine, 9 Canonical Nodes, Weight Gate & @langchain/* purge dossier](./records/closures/architectural-evolution/phase-03-elixent-native-graph-engine-9-canonical-nodes-weight-gate-and-langgraph-purge.md) · [Phase 4 Hono SSE/RPC wiring, ephemeral ZK bridge & AgentChatPanel controls dossier](./records/closures/architectural-evolution/phase-04-hono-sse-rpc-wiring-ephemeral-zk-bridge-and-agent-chat-panel-controls.md) · [Phase 5 multi-tab editor, persistent ghost review, Decision Graph UI & Two-Tier Undo dossier](./records/closures/architectural-evolution/phase-05-multi-tab-editor-persistent-ghost-review-decision-graph-ui-and-two-tier-undo.md) · [Phase 6 comprehensive verification, Playwright E2E journeys & release gate closure dossier](./records/closures/architectural-evolution/phase-06-comprehensive-verification-playwright-e2e-journeys-and-release-gate-closure.md) · [Stabilization Phase 2 AST ownBodyHash, Workspace Ledger OCC v2.1.0, Elixent HTMS Core, ScopedSemanticNogood & 6-Component Weight dossier](./records/closures/architectural-evolution/phase-02-stabilization-ast-ownbodyhash-occ-htms-nogoods-weight-and-schemas.md) |
| [architectural-stabilization/](./records/closures/architectural-stabilization/) | Architectural stabilization execution plan closure dossiers (`elixent-architectural-stabilization-plan.md`): [Phase 1 Multi-Provider Model Registry, AI Gateway Resilience, Metering Lua Hardening & Credit Balance Reconciliation](./records/closures/architectural-stabilization/phase-01-multi-provider-model-registry-ai-gateway-resilience-and-metering-hardening.md) · [Phase 3 Native Graph Runtime, v: 2 Gzip Checkpoints, Reducers & State Channels](./records/closures/architectural-stabilization/phase-03-native-graph-runtime-gzip-checkpoints-reducers-and-state-channels.md) · [Phase 4 Unified SystemOneProvider, Dual-Space Conformal Triage & Offline Calibration / Drift Monitor](./records/closures/architectural-stabilization/phase-04-unified-system-one-provider-dual-space-conformal-triage-and-calibration.md) · [Phase 5 9+1 Canonical Nodes, Post-Settlement Viability Gate, Lazy Drift Guard, Node 7 Atomic OCC Rebase, Fail-Closed Boundaries & Hono SSE Route](./records/closures/architectural-stabilization/phase-05-9-plus-1-canonical-nodes-psvg-drift-guard-occ-rebase-and-sse.md) · [Phase 6 Client UX & Dev Server Hardening — Real-Time Transcript, 9+1 Stages, Guarded HITL, Decision Graph UI, Decimal Balance & Vite Abort](./records/closures/architectural-stabilization/phase-06-client-ux-transcript-9-plus-1-stages-hitl-decision-graph-decimal-balance-vite-abort.md) · [Phase 7 Comprehensive Verification, Popperian 7-Gate Calibration Harness, Playwright E2E Journeys & Plan Archival](./records/closures/architectural-stabilization/phase-07-comprehensive-verification-popperian-7-gate-harness-e2e-and-plan-archival.md) |

#### Completed Plans (`records/plans/`)

| Document | Scope | Status |
| :--- | :--- | :--- |
| [elixent-architectural-stabilization-plan.md](./records/plans/elixent-architectural-stabilization-plan.md) | Elixent Architectural Stabilization Execution Plan: Multi-Provider Registry & Metering Lua Hardening, AST `ownBodyHash` & HTMS/Nogoods/Weight, Native Graph `v: 2` Checkpoints & 29 Channels, `SystemOneProvider` & Dual-Space Conformal Triage, `9+1` Canonical Nodes & SSE Route, Client UX & Vite Abort, Popperian 7-Gate Verification & Playwright E2E Journeys (Phases 1–7 — 100% Completed in `v0.36.0`) | ✅ Completed |
| [elixent-architectural-evolution-execution-plan.md](./records/plans/elixent-architectural-evolution-execution-plan.md) | Architectural evolution execution plan: Native Graph Engine, Decision Graph, Multi-Workspace Isolation, Epistemic Framing, Change Weight Gate, Multi-Tab Ghost Review, Two-Tier Undo & Full E2E Release Closure (Phases 0–6 — 100% Completed) | ✅ Completed |
| [elixent-nextjs-decoupling-and-clean-architecture-plan.md](./records/plans/elixent-nextjs-decoupling-and-clean-architecture-plan.md) | Next.js decoupling, boundary enforcement & Clean Architecture execution plan (Phases 1, 2, 2.5, 2.6, 3 & 4 — 100% Completed) | ✅ Completed |
| [elixent-framework-migration-execution-plan.md](./records/plans/elixent-framework-migration-execution-plan.md) | Web-Standard framework migration (`Next.js` to `Hono` + `Vite` + `TanStack Router`, 6 Commit-Sized SRP Phases) | ✅ Completed |
| [elixent-agentic-architecture-execution-plan.md](./records/plans/elixent-agentic-architecture-execution-plan.md) | Master architectural transition & multi-agent engineering execution plan (12 Commit-Sized SRP Phases) | ✅ Completed |
| [comprehensive-technical-remediation-plan-lugx-v1.md](./records/plans/comprehensive-technical-remediation-plan-lugx-v1.md) | Unified technical remediation & core hardening plan for LUGX v1 (23 isolated SRP phases) | ✅ Completed |
| [technical-execution-plan.md](./records/plans/technical-execution-plan.md) | Code-based technical execution plan covering all 20 phases | ✅ Completed |
| [hybrid-encryption-and-vault-plan.md](./records/plans/hybrid-encryption-and-vault-plan.md) | Dual-tier hybrid encryption & zero-knowledge vault execution plan | ✅ Completed |
| [markdown-editor-migration-plan.md](./records/plans/markdown-editor-migration-plan.md) | Native CodeMirror 6 Markdown editor migration plan (Phases 1–6) | ✅ Completed |
| [production-hardening-and-remediation-plan-m6.md](./records/plans/production-hardening-and-remediation-plan-m6.md) | Concurrency hardening, distributed webhook locks, RAM purge & conflict quarantine | ✅ Completed |

#### Deprecated & Abandoned Archive (`records/archive/`)

| Document | Scope |
| :--- | :--- |
| [production-readiness-roadmap-m0-m5.md](./records/archive/production-readiness-roadmap-m0-m5.md) | Early milestone M0–M5 execution record (branch `production-readiness`, 2026-08-16) |
| [technical-fix-documentation-security-hardening.md](./records/archive/technical-fix-documentation-security-hardening.md) | Early W1–W8 hardening record (branch `merge`, 2026-08-16) |
| [sync-unit-tests-fixes.md](./records/archive/sync-unit-tests-fixes.md) | Early sync unit test fixes snapshot (February 2026) |
| [sync-system-legacy-snapshot.md](./records/archive/sync-system-legacy-snapshot.md) | Legacy initial sync delivery snapshot with historical deprecation banner |
| [core-hardening-pre-stage-2-plan.md](./records/archive/core-hardening-pre-stage-2-plan.md) | Pre-Stage 2 core hardening plan (Phases 1–4 closed; superseded & absorbed into comprehensive-technical-remediation-plan-lugx-v1.md) |
| [CHANGELOG-LUGX-v1.md](./records/archive/lugx-v1/CHANGELOG-LUGX-v1.md) | Historical LUGX v1 release notes archive (v1.0.0 through v1.46.3) |
| [DESIGN_VS_REALITY.md](./records/archive/lugx-v1/foundation/DESIGN_VS_REALITY.md) | Historical LUGX v1 divergence tracker between Day-0 design and implemented reality |
| [Product Requirements Document (PRD).md](<./records/archive/lugx-v1/foundation/Product Requirements Document (PRD).md>) | Founding LUGX v1 product requirements |
| [System Architecture Design.md](<./records/archive/lugx-v1/foundation/System Architecture Design.md>) | Original LUGX v1 architecture: IAM, data layer, key rotation, risk analysis |
| [Project_Structure.md](./records/archive/lugx-v1/foundation/Project_Structure.md) | Planned LUGX v1 directory tree and component responsibilities |
| [Implementation_Master_Plan.md](./records/archive/lugx-v1/foundation/Implementation_Master_Plan.md) | Founding LUGX v1 master implementation plan |
| [LUGX platform subscription plans.md](<./records/archive/lugx-v1/foundation/LUGX platform subscription plans.md>) | Original LUGX v1 tier definitions, quotas, pricing |
| [UI_UX Guidelines.md](<./records/archive/lugx-v1/foundation/UI_UX Guidelines.md>) | Original LUGX v1 visual direction, design system, components |
| [Using AI/AI Key Document.md](<./records/archive/lugx-v1/foundation/Using AI/AI Key Document.md>) | Original LUGX v1 AI model matrix & generation parameters per operation |
| [Using AI/correct.md](<./records/archive/lugx-v1/foundation/Using AI/correct.md>) · `improve` · `summarize` · `toPrompt` · `translate` | Original LUGX v1 system prompts (historical source material) |

---

## 3. Suggested Reading Paths

- **Onboarding:** repo-root `README.md` → this index → [sync-architecture-overview.md](./architecture/sync/sync-architecture-overview.md) → [stripe-setup.md](./guides/billing/stripe-setup.md)
- **Sync deep-dive:** `sync-lifecycle-architecture` → `queue-gc-rollback-architecture` → `three-way-conflict-resolution` → [sync-api.md](./reference/sync-api.md) → `editor-sync-orchestration`
- **AI deep-dive:** `ai-streaming-protocol` → `ai-quota-reservation-lifecycle` → `ai-atomic-commit-architecture` → [ai-key-rotation-and-resilience.md](./specs/ai-key-rotation-and-resilience.md)
- **Security review:** [security-and-rate-limiting.md](./architecture/security/security-and-rate-limiting.md) → `file-ownership-and-versioning` → [test-database-safety.md](./records/incidents/test-database-safety.md)

---

## 4. Verification Commands

<!-- BEGIN:SSOT_TEST_METRICS_INLINE -->
**Active Verification Baseline:** 180 unit suites (3823 tests) · 22 live suites (101 tests) · 20 E2E specs (24 journeys) — 100% Passing.
<!-- END:SSOT_TEST_METRICS_INLINE -->

```bash
npm run lint            # static analysis & ESLint 9 code quality gate
npm run lint:links      # deterministic markdown internal link verification (zero broken links)
npm run test:ci-gate    # deterministic CI gating simulation matrix (30 assertions, zero broken contracts)
npx tsc --noEmit        # strict TypeScript type-checking (0 errors)
npm run audit:ci        # dependency security gate: production fail-closed (0 vulnerabilities) + dev allowlist (TD-15)
npm run test            # pure unit, contract, and vault cryptographic test suites (180 files, 3823 tests via vitest.config.mts)
npm run test:live       # live database integration suites against isolated test PostgreSQL/Neon (22 files, 101 tests via vitest.live.config.mts)
npm run test:e2e        # browser-driven E2E user journeys (20 specs, 24 scenarios via Playwright / Chromium)
npm run test:all        # full suite execution (unit + live)
npm run build           # Vite 6 SPA + Hono Node server production bundle compilation
act push --pull=false   # local containerized execution of the 7-stage CI workflow
node scripts/verify-migrations.mjs     # test database migration & schema verification
```

When citing results anywhere under `docs/`, follow the Evidence Discipline rules
in [DOCUMENTATION_GUIDELINES.md §4](./DOCUMENTATION_GUIDELINES.md#4-evidence-discipline-mandatory).
