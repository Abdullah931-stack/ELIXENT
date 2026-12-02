# 03. Workspace, AST, Editor & Zero-Knowledge Vault Integration Architecture

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-ARCH-03` |
| **Classification** | `LIVING SUBSYSTEM SPEC` (`src/core/workspace/*`, `src/core/ast/*`, `src/components/editor/markdown/*`, `src/lib/vault/*`) |
| **Version & Status** | `v3.6 — Updated in Stabilization Phase 2 (v0.31.0), Phase 6 (v0.35.0 — BiDi Transcript, 9+1 Stages, Guarded HITL, IN-Only Decision Graph UI, Decimal Balance & Vite Abort) & Phase 7 (v0.36.0 — ownBodyHash, Unit/Live SQL OCC, Transcript/HITL/Billing Suites & Playwright E2E Journeys Verified)` |
| **SSOT Scope** | Unified Workspace Provider contract (`IWorkspaceProvider`), Hybrid AST and Lexical Search Engine (`Hybrid AST + Lexical/BM25 Search`), Fence-Aware Heading Slicer (`Fence-Aware Slicer`), Multi-Hunk Ghost Preview protocol (`Multi-Hunk Ghost`) and Incremental Sync with `Diff3` and `ETag`, and Zero-Knowledge Vault boundaries (`vault_ref://` and `EphemeralVaultMemoryMap`). |
| **Suite Index** | • [01_architecture_vision_and_adrs](./01_architecture_vision_and_adrs.md)<br>• [02_agent_orchestration_and_decision_engine](./02_agent_orchestration_and_decision_engine.md)<br>• [04_credit_metering_and_settlement_architecture](./04_credit_metering_and_settlement_architecture.md)<br>• [05_data_contracts_and_lugx_migration_plan](./05_data_contracts_and_lugx_migration_plan.md) |

## 1. Unified Workspace Provider Contract (`IWorkspaceProvider Contract`)

> **Amended by [ADR-011](./adrs/adr_011_multi_workspace_data_isolation_model.md) and [SRS-02](../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md):** All `IWorkspaceProvider` operations are strictly scoped by `workspaceId`, extending the contract with `listWorkspaceTree`, `createWorkspaceFile`, and `deleteWorkspaceFile` across both open and closed workspace files.

To decouple the architectural agent core (`src/core/agent/*`) from underlying storage medium details and enable executing the exact same state graph on the **Cloud Hono Server** (backed by PostgreSQL) and on **Electron Desktop** (backed by the local filesystem), agent nodes communicate exclusively through the standardized `IWorkspaceProvider` interface (`src/core/workspace/provider.ts`):

```typescript
export interface HeadingNode {
  headingSlug: string;
  title: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  breadcrumb: string; // Example: "1. General Architecture > 1.2. Data Layer"
  startLine: number;
  endLine: number;
  startOffset: number;
  endOffset: number;
  contentHash: string; // 64-char full-subtree SHA-256 (retained for Diff3)
  readonly ownBodyHash: string; // 32-char direct-body-only SHA-256 prefix (ADR-019)
}

export interface LexicalMatchResult {
  fileId: string;
  fileName: string;
  headingSlug: string;
  headingBreadcrumb: string;
  matchedExcerpt: string; // Paragraph text, table content, or vault_ref:// pointer for encrypted files
  lineRange: [number, number];
  bm25Score: number;
}

export interface SectionMergeOutcome {
  status: "clean" | "conflict_quarantined" | "syntax_invalid";
  mergedDocumentContent: string;
  hunkRange: { from: number; to: number; replacementText: string };
  diagnostics?: string[];
}

export interface WorkspaceTreeEntry {
  readonly fileId: string;
  readonly parentFolderId: string | null;
  readonly title: string;
  readonly relativePath: string;
  readonly isFolder: boolean;
  readonly isEncrypted: boolean;
  readonly isAiExcluded: boolean;
  readonly artifactRole: "document" | "decision_ledger";
  readonly etag: string;
  readonly version: number;
  readonly updatedAt: string;
}

export type { DecisionLedgerDocument } from "@/core/agent/atms/dag";

export interface DecisionLedgerReadResult {
  readonly document: DecisionLedgerDocument;
  readonly version: number;
  readonly etag: string;
}

export interface SectionReadResult {
  readonly fileId: string;
  readonly headingSlug: string;
  breadcrumb: string;
  contentOrVaultRef: string;
  isVaultRef: boolean;
  readonly sectionHash: string;
  readonly ownBodyHash: string;
  readonly fileEtag: string;
  readonly fileVersion: number;
}

export interface AgentStreamRequestPayload {
  threadId: string;
  workspaceId?: string;
  projectId?: string;
  turnId?: string;
  prompt?: string;
  targetFileIds: string[];
  permissionMode?: "safe" | "semi_auto" | "full_auto";
  selectedSystem2ModelId?: string;
  resumePayload?: unknown;
  ephemeralVaultPayloads?: Record<string, string>;
  liveDocumentSnapshots?: Record<string, string>;
}

export interface IWorkspaceProvider {
  readonly workspaceId: string;
  readonly userId: string;

  /** Lists all non-deleted, non-AI-excluded files and folders in the active workspace */
  listWorkspaceTree(): Promise<WorkspaceTreeEntry[]>;

  /** Return the complete heading tree for target files (or all non-excluded workspace files if omitted) */
  listHeadingsTree(fileIds?: string[]): Promise<Record<string, HeadingNode[]>>;

  /** Read the body of a specific section via file ID and heading slug (respecting vault isolation and returning SHA-256 sectionHash + file ETag/version) */
  readSectionByHeading(
    fileId: string,
    headingSlug: string,
  ): Promise<SectionReadResult>;

  /** Hybrid search (lexical BM25 / Regex) within paragraphs and tables with parent heading breadcrumb attached */
  searchLexicalWithASTBreadcrumb(params: {
    fileIds?: string[];
    query: string;
    maxResults?: number;
  }): Promise<LexicalMatchResult[]>;

  /** 3-way merge (Diff3) of a specific section modification with structural syntax integrity validation */
  mergeSectionThreeWay(params: {
    fileId: string;
    headingSlug: string;
    baseSectionContent: string;
    agentProposedSectionContent: string;
    liveDocumentContent: string;
  }): Promise<SectionMergeOutcome>;

  /** Creates a new Markdown file (and any missing parent folders) inside the active workspaceId */
  createWorkspaceFile(params: {
    relativePath: string;
    initialContent: string;
  }): Promise<WorkspaceTreeEntry>;

  /** Soft-deletes a document file inside workspaceId; blocks deleting decisions.ledger.json */
  deleteWorkspaceFile(params: {
    fileId: string;
  }): Promise<{ fileId: string; deletedAt: string }>;

  /** Reads the workspace's canonical decisions.ledger.json document alongside OCC tokens (initializing v2.1.0 if absent) */
  readDecisionLedger(): Promise<DecisionLedgerReadResult>;

  /** Atomically writes the updated decisions.ledger.json document with optional OCC checks */
  writeDecisionLedger(
    document: DecisionLedgerDocument,
    options?: { expectedVersion?: number; expectedEtag?: string },
  ): Promise<{ etag: string; version: number }>;
}

// Custom Workspace Domain Errors
export class VaultAIAccessDeniedError extends Error {
  readonly status = 403;
  readonly code = "VAULT_AI_ACCESS_DENIED";
}

export class WorkspaceFileAccessDeniedError extends Error {
  readonly status = 404;
  readonly code = "WORKSPACE_FILE_ACCESS_DENIED";
}

export class WorkspaceSectionNotFoundError extends Error {
  readonly status = 404;
  readonly code = "WORKSPACE_SECTION_NOT_FOUND";
}

export class EncryptedPayloadMissingError extends Error {
  readonly status = 400;
  readonly code = "ENCRYPTED_PAYLOAD_MISSING";
}

export class CrossWorkspaceAccessForbiddenError extends Error {
  readonly status = 403;
  readonly code = "CROSS_WORKSPACE_ACCESS_FORBIDDEN";
}

export class DecisionLedgerConflictError extends Error {
  readonly status = 409;
  readonly code = "DECISION_LEDGER_CONFLICT";
}
```

### 1.1. Interface Implementations (`Cloud vs. Desktop Implementations`)

| Operational Dimension | Cloud Implementation (`CloudPostgresWorkspaceProvider`) | Desktop Implementation (`DesktopLocalFsWorkspaceProvider`) |
| :--- | :--- | :--- |
| **File Source** | PostgreSQL `files` table (`src/server/db/schema/files.ts`) scoped strictly to `(userId, workspaceId)`, excluding `deletedAt IS NOT NULL` and `isAiExcluded = true`, plus transient `EphemeralVaultMemoryMap` and `liveDocumentSnapshots` (for open editor tabs). Closed unencrypted clean merges persist directly to `schema.files` with `eq(schema.files.version, file.version)` OCC (`409 FILE_VERSION_CONFLICT`). | Local filesystem (`node:fs/promises`) + local `SQLite` index in Electron. |
| **Permission & Workspace Verification** | Verifies `files.userId === userId` (`404 WorkspaceFileAccessDeniedError` on missing/excluded), enforces `files.workspaceId === this.workspaceId` (`403 CrossWorkspaceAccessForbiddenError` on cross-workspace access), blocks `decision_ledger` deletion (`403 DECISION_LEDGER_DELETE_FORBIDDEN`), enforces atomic SQL `OCC` (`WHERE ... eq(schema.files.version, expectedVersion)` + `.returning({ id })`) and compact `v2.1.0` JSON serialization on `writeDecisionLedger` (`409 DecisionLedgerConflictError`), blocks plaintext `writeDecisionLedger` in encrypted workspaces/ledgers (`403 VaultAIAccessDeniedError`), and checks `userVaultProfiles.allowAIOnEncryptedFiles` (`403 VaultAIAccessDeniedError`). | Local OS permissions for the open workspace directory. |
| **Lexical Search Engine** | Fast in-memory `BM25 / Regex` scanner over `fileIds` (or all non-excluded workspace documents when `fileIds` is omitted). | `SQLite FTS5` index + `Tree-sitter` AST for large code repositories. |

## 2. Hybrid AST and Lexical Search Engine (`Hybrid AST + Lexical/BM25 Engine`)

> **Amended by [ADR-011](./adrs/adr_011_multi_workspace_data_isolation_model.md) and [SRS-02](../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md):** Discovery and lexical/AST indexing operate strictly within the active `workspaceId` boundary across all open and closed files in the workspace tree (`listWorkspaceTree`, `createWorkspaceFile`, `deleteWorkspaceFile`).

### 2.1. Fence-Aware Heading Slicer (`Fence-Aware Heading Slicer`)

Naive Regex slicing (`/^#{1,6}\s+/m`) suffers from a critical vulnerability: it captures `# comment` lines inside code blocks (` ```python ` or ` ```bash `) as section headings, corrupting section boundaries during merge operations.
Therefore, `src/core/ast/heading-slicer.ts` implements a CommonMark §4.2 and §4.5 compliant ATX heading and code fence tracking state machine:

1. **Ignoring Lines Inside Closed Fences:** While scanning document lines, the slicer tracks the opening and closing state of code fences (```` ``` ```` or `~~~`) and `YAML Frontmatter` at the beginning of the file, registering a line starting with `#` as a heading only when the code fence state is closed (`inCodeFence === false`).
2. **Section Span Calculation (`Section Span Calculation`):** The span of each heading $H_k$ (at level $L \in [1, 6]$) extends from its starting line up to the line immediately preceding the next heading with a level **less than or equal to $L$** ($L_{\text{next}} \le L$), guaranteeing that the section encapsulates all of its paragraphs and sub-headings (`Sub-headings`) as a cohesive structural unit.
3. **Parent Heading Breadcrumb Generation (`Heading Breadcrumb`):** The slicer maintains a hierarchical stack (`Heading Stack`) during scanning to generate the full structural path for every section and sub-heading (e.g., `"3. Economic Model > 3.4. Derivation Equations"`).
4. **Unicode Heading Slug Generation (`generateHeadingSlug`):** Produces URL-friendly slugs preserving Arabic, Latin, and numeric characters while resolving duplicate collisions within the document via numeric suffixing (`base-1`, `base-2`).
5. **Pure TypeScript FIPS 180-4 SHA-256 Hashing (`computeSectionHash` & `ownBodyHash`):** Computes a deterministic 64-character lowercase hex SHA-256 digest of normalized section content (`\0` removed, CRLF/CR to LF, Unicode NFC) for `HeadingNode.contentHash` (retained intact for `Diff3`), alongside `OWN_BODY_HASH_HEX_LENGTH = 32` (`HeadingNode.ownBodyHash`, 128-bit prefix over normalized direct-body lines stopping before the first subsequent heading of any level per [`ADR-019`](./adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md)). Uses a pure bitwise implementation with zero `node:crypto` imports, guaranteeing 100% browser client bundle safety.
6. **Section Extraction (`extractSectionBySlug`):** Extracts targeted section metadata, full `sectionContent`, and subordinate `sectionBody` excluding the heading line.

### 2.2. Hybrid Search Coupled with Structural Breadcrumb (`Lexical BM25 + AST Breadcrumb`)

When the agent searches for a technical term, variable name, or value inside a table via `searchLexicalWithASTBreadcrumb` (`src/core/workspace/lexical-bm25.ts`):

1. **Semantic Chunk Partitioning (`partitionDocumentIntoChunks`):** The engine partitions each target document into atomic chunks (GFM tables, fenced code blocks, and contiguous paragraphs/lists) categorized under their nearest enclosing parent heading node (`Nearest Enclosing HeadingNode`), decorated with `headingSlug`, `headingBreadcrumb`, and 1-based `lineRange`.
2. **Multilingual Normalization (`normalizeLexicalText`):**
   - Strips BiDi control characters (`\u200E\u200F\u202A-\u202E\u2066-\u2069`), Tashkeel diacritics, and Tatweel/Kashida (`\u0640`).
   - Unifies Arabic character variants: Alef (`[إأآٱ] -> ا`), Teh Marbuta (`ة -> ه`), Yeh/Alef Maksura (`[ىئ] -> ي`), and Waw with Hamza (`ؤ -> و`).
   - Maps Persian and Arabic-Indic digits (`[٠-٩۰-۹]`) to ASCII `0-9`.
   - Normalizes punctuation and applies Latin case-folding.
3. **Compound Identifier Subword Tokenization (`tokenizeLexicalText`):** Decomposes compound code identifiers (`camelCase`, `snake_case`, `kebab-case`) into both the unified token and individual subwords, enabling discovery of identifiers in technical prose.
4. **Okapi BM25 Scoring (`LexicalBM25SearchEngine`):**
   - Standard parameters: $k_1 = 1.5, b = 0.75$.
   - Robertson-Spärck Jones non-negative IDF:
     $$\text{IDF}(q_i) = \ln\left(1 + \frac{N - n(q_i) + 0.5}{n(q_i) + 0.5}\right)$$
   - Guarded against division by zero on empty indices or documents.
5. **ReDoS-Protected Exact / Regex Token Boosting:**
   - Applies an exact match boost (default $2.0\times$) when queries match content or heading breadcrumbs.
   - Protected against catastrophic backtracking via a 100-character length cap, static analysis rejection of dangerous nested quantifiers, and execution inside try/catch with literal substring fallback.
6. **Deterministic Tie-Breaking:** Results are ordered by `bm25Score` descending, with secondary tie-breakers on `fileId` ascending and `lineRange[0]` ascending.

## 3. Section-Scoped 3-Way Merge and Syntax Integrity Validation (`Section-Scoped Diff3 & Syntax Validation`)

The `document_writer_node` relies on `src/lib/sync/diff3.ts` and `src/lib/sync/syntax-validator.ts` to update sections listed in `state.invalidation_map`:

1. **Identifying Base Ancestor Reference (`baseSectionContent`) and Live Version (`liveSectionContent`):**
   - When any section is read via `readSectionByHeading` during the exploration phase, the original section text at read time is recorded as the base ancestor reference (`Base Snapshot`) — either in a contextual map for standard files or retrieved from `EphemeralVaultMemoryMap` for encrypted files — while `liveSectionContent` is extracted from the latest live editor snapshot (`liveDocumentSnapshots[fileId]`) via `extractSectionBySlug` to determine its exact coordinates `(startOffset, endOffset)`.
2. **Section-Level and Sub-Line 3-Way Merge (`diff3MergeSection`):**
   - The exported function `diff3MergeSection` in `src/lib/sync/diff3.ts` is invoked with the exact parameter order `(liveDocumentContent, baseSectionContent, agentProposedSectionContent, headingSlug, options)` or via options object `Diff3MergeSectionParams`.
   - The middle argument (`baseSectionContent`) represents the common ancestor (`o`):
     `diff3MergeText(liveSection.sectionContent, baseSectionContent, agentProposedSectionContent, options)`
     (which applies the `Hunt-McIlroy LCS` algorithm and intra-line partial merge `trySubLineMerge` to resolve adjacent edits without false-positive conflicts).
3. **Conflict Containment & Quarantine:**
   - If conflicts occur, `diff3MergeSection` halts without corrupting the document, returning `status: "conflict_quarantined"` with the replacement text containing conflict markers bounded to `hunkRange`.
4. **Algebraic Replacement Invariant:**
   - Guarantees that applying the replacement text to the live document preserves structural integrity:
     $$\text{liveDocumentContent.slice}(0, \text{hunkRange.from}) + \text{hunkRange.replacementText} + \text{liveDocumentContent.slice}(\text{hunkRange.to}) \equiv \text{mergedDocumentContent}$$
5. **Pre-Stream Syntax Integrity Gate (`validateMarkdownSyntaxIntegrity`):**
   - The merged text is passed through `validateMarkdownSyntaxIntegrity` in `src/lib/sync/syntax-validator.ts` to verify that there are no unclosed code fences, broken Markdown tables, or truncated math delimiters. If validation fails, `diff3MergeSection` returns `status: "syntax_invalid"` with diagnostics.

## 4. Multi-Hunk Ghost Preview Architecture and Incremental Sync Contract (`Multi-Hunk Ghost & Incremental Sync Contract`)

> **Amended by [ADR-015](./adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md) and [SRS-03](../specs/srs_03_editor_tabs_multi_ghost_review_and_two_tier_undo.md):** Multi-file ghost review and undo semantics are extended with `WorkspaceTabBar`, per-file `ghostHunksByFileId` state, `PendingEditsExitModal` navigation guards, and Two-Tier Workspace Undo (per-hunk CodeMirror undo + turn-linked workspace rollback).

### 4.1. CodeMirror 6 Multi-Hunk Ghost Extension & StateField (`Multi-Hunk Ghost Decorations`)

The editor extension in `src/components/editor/markdown/streaming-ghost.ts` and `src/components/editor/markdown/types.ts` provides multi-hunk preview capabilities (`MultiHunkGhostState`), allowing the architectural agent to stream and render multiple non-contiguous section modifications across a document concurrently:

```typescript
export interface GhostHunk {
  hunkId: string;
  decisionIds: string[];
  headingSlug: string;
  from: number;
  to: number;
  originalSlice: string;
  replacementText: string;
  status: "streaming" | "preview_ready";
  operation?: string;
  onApply?: () => void;
  onReject?: () => void;
  onRetry?: () => void;
  onStop?: () => void;
}

export interface MultiHunkGhostState {
  sessionId: string | null;
  hunks: GhostHunk[];
  readonly active?: boolean;
  readonly from?: number;
  readonly to?: number;
  readonly text?: string;
  readonly operation?: string;
  readonly isStreaming?: boolean;
  readonly onApply?: () => void;
  readonly onReject?: () => void;
  readonly onRetry?: () => void;
  readonly onStop?: () => void;
}
```

- **Dynamic StateEffects & Session Lifecycle:** State transitions are driven by typed `StateEffect` definitions:
  - `startGhostSessionEffect`: Initializes a multi-hunk session with an array of `GhostHunk` instances.
  - `upsertGhostHunkEffect`: Adds a new hunk or updates an existing hunk's replacement text or status in place.
  - `removeGhostHunkEffect`: Removes a specific hunk by `hunkId` upon acceptance or rejection.
  - `clearGhostSessionEffect`: Dismantles the entire ghost session.
- **Automatic Coordinate Mapping via `tr.changes.mapPos`:** Whenever document edits occur outside or between ghost hunks, `codeMirrorStreamingGhostField.update` dynamically maps the coordinates of all remaining hunks:
  ```typescript
  hunk.from = tr.changes.mapPos(hunk.from, 1);
  hunk.to = tr.changes.mapPos(hunk.to, -1);
  ```
  preserving precise positioning without cumulative offset drift.
- **Granular Collision Invalidation:** If concurrent user edits intersect with an active ghost hunk's span (`fromA < hunk.to && toA > hunk.from`), only the directly colliding hunk is evicted (triggering its `onStop` callback), while all non-intersecting ghost hunks remain intact.
- **Glassmorphism Preview Widget (`CMStreamingGhostWidget`):** Renders interactive dark glassmorphism cards above/below target ranges featuring operation/heading badges, streaming pulsing indicators, and inline action triggers ("إيقاف التوليد", "رفض", "إعادة المحاولة", "تطبيق") with dynamic text direction evaluation (`detectTextDirection`).
- **Editor Adapter Integration (`EditorAdapter`):** Exposed through engine-agnostic adapter methods in `src/components/editor/markdown/editor-adapter.ts` and `markdown-editor.tsx`:
  - `startGhostSession(sessionId, hunks)`
  - `upsertGhostHunk(hunk)`
  - `acceptGhostHunk(hunkId): boolean` (single transaction tagged `Transaction.userEvent.of("ai.accept.hunk")` + `isolateHistory.of("full")`)
  - `rejectGhostHunk(hunkId): boolean`
  - `acceptAllGhostHunks(): boolean` (single coalesced transaction tagged `Transaction.userEvent.of("ai.accept.all")` + `isolateHistory.of("full")`)
  - `replaceRanges(changes)` (single coalesced transaction tagged `Transaction.userEvent.of("agent.mutation")` + `isolateHistory.of("full")`)
  - `scrollToHeading(headingSlug: string): boolean` (locates heading via `extractSectionBySlug` and scrolls viewport via `EditorView.scrollIntoView(targetOffset, { y: "start" })`)
  - `getGhostHunks(): GhostHunk[]`
  - `clearGhostSession(): void`

### 4.2. Incremental Hunk Sync Contract for Partial Acceptance and `412` Conflict Prevention (`Incremental Hunk Sync Contract`)

In the legacy architecture (`src/server/actions/ai-commit.ts`), accepting an AI result triggered an immediate, direct server save request. If that pattern were applied literally with `Multi-Hunk Ghost` and a user clicked "Accept" on three consecutive hunks within one second, 3 concurrent save requests carrying the same stale `expectedVersion` would be dispatched in parallel, triggering self-inflicted `412 Precondition Failed` errors.

Therefore, the system adopts the **Immediate Local Transaction + Debounced Sequential Server Sync (`Immediate Local Transaction + Debounced Sequential Server Sync`)** contract:

```mermaid
sequenceDiagram
    autonumber
    actor User as User
    participant CM6 as CodeMirror 6 Editor (MultiHunkGhost)
    participant IDB as Local Store (IndexedDB Queue)
    participant Autosave as Sync Coordinator (useEditorAutosave)
    participant Server as Server (PUT /api/files/:id)

    User->>CM6: Clicks "Accept" on Hunk #1
    CM6->>CM6: Apply range replacement [h1.from, h1.to] in a single transaction (Undoable)<br/>Remove Hunk #1 and shift coordinates of Hunk #2 & #3 via mapPos
    CM6->>IDB: Write updated local content immediately (localRevision += 1)
    CM6->>Autosave: Schedule sync request (Debounce 800ms)

    User->>CM6: Clicks "Accept" on Hunk #2 after 300ms
    CM6->>CM6: Apply updated range replacement [h2.from', h2.to'] and remove Hunk #2
    CM6->>IDB: Update merged local content (localRevision += 1)
    CM6->>Autosave: Reset debounce timer (Debounce Reset)

    Note over Autosave,Server: After acceptance stabilizes (800ms) or "Accept All" is clicked
    Autosave->>Server: Dispatch single save request with merged content + expectedVersion + expectedETag
    Server-->>Autosave: 200 OK (newVersion = v+1, newETag)
    Autosave->>IDB: Commit newVersion and newETag in IndexedDB
```

1. **Independence of Financial Settlement from Editor Acceptance:** As established in `Phase 11` of `LUGX v1.46.3`, token costs are settled server-side upon generation; consequently, user acceptance or rejection of a ghost hunk is a **pure file editing and synchronization operation** that never re-invokes the billing engine.
2. **Per-Hunk Atomic Undo (`Per-Hunk Atomic Undo`):** Accepting each `GhostHunk` is recorded as an independent CodeMirror transaction tagged with `Transaction.userEvent.of("ai.accept.hunk")`, so pressing `Ctrl+Z` cleanly reverts the last accepted hunk, whereas clicking **"Accept All Hunks (`Accept All Hunks`)"** applies all hunks in a single atomic CodeMirror transaction (`changes: hunks.map(...)`) that can be reverted all at once with a single `Ctrl+Z`.

### 4.3. Client Presentation, Multi-Tab Ghost Review, Decision Graph UI & Two-Tier Undo (Phases 11, 4, 5 & Stabilization Phase 6)

In Phases 11, 4, 5 (`v0.28.0`) and Stabilization Phase 6 (`v0.35.0`), the multi-hunk ghost extension, multi-tab workspace shell, real-time transcript, canonical `9+1` stage indicator, guarded HITL UI, interactive `IN`-only decision graph, and two-tier rollback protocol are wired across the client workspace:

1. **`WorkspaceTabsProvider` & `WorkspaceTabBar` (`src/components/editor/workspace-tab-bar.tsx`, mounted in `src/client/routes/workspace-layout.tsx`):**
   - Renders `openTabs: WorkspaceOpenTab[]` directly above `<Outlet />` with active tab highlighting, encrypted lock badge, dirty dot indicator, `pendingGhostCount` badge, and `(X)` close control (closing a tab retains its unresolved entries in `ghostHunksByFileId` and deterministically activates the adjacent open tab or navigates to `/workspace`).
   - Persists `ghostHunksByFileId` and `turnIdByHunkId` encrypted at rest in IndexedDB `sync_metadata` (`pending_ghost_hunks_${workspaceId}` via `savePendingGhostHunks`, `loadPendingGhostHunks`, and `clearPendingGhostHunks`).
   - Exposes `registerSaveFlushHandler` (`Save & Leave`), `registerDiscardFlushHandler` (`Discard & Leave`, cancelling autosave timers and marking the editor clean before unmount), and shared Decision Graph modal controls (`isDecisionGraphOpen`, `decisionGraphInitialIncludeInactive`, `openDecisionGraph(options?)`, `closeDecisionGraph`) consumed by sibling `<Sidebar />` and `<EditorPage />` via `useOptionalWorkspaceTabs()`.
2. **`UnresolvedEditsTracker` (`src/components/editor/unresolved-edits-tracker.tsx`):**
   - Rendered both in `WorkspaceTabBar` and compactly in the `Sidebar` Files header whenever `totalPendingGhostCount > 0`.
   - Lists every file (open or closed) with unresolved `GhostHunk` entries and exposes `Open & Review`, `Accept All in Workspace`, and `Reject All in Workspace`.
3. **`PendingEditsExitModal` (`src/components/editor/pending-edits-exit-modal.tsx`):**
   - Uses TanStack Router's `useBlocker` (strictly without importing `src/client/router.tsx` per `DEF-13`) and a `beforeunload` guard whenever `totalPendingGhostCount > 0 || hasUnsavedDirtyBuffer`.
   - Presents three explicit actions: **`Save & Leave`** (`acceptAllPendingInWorkspace` + save flush), **`Discard & Leave`** (`discardAllDirtyAndPending` invoking the registered discard flush handler before rejecting hunks), and **`Stay`** (`blocker.reset()`).
4. **`DecisionGraphExplorer` & `Sidebar` Controls (`src/components/agent/decision-graph-explorer.tsx`, `src/components/layout/sidebar.tsx`):**
   - Pure Native SVG directed graph (zero external graph libraries) using deterministic Kahn topological layering (`computeTopologicalLayers`) and clickable cubic Bézier edges (`DEPENDS_ON`, `REFINES`, dashed `OVERRIDES`, and dotted `cycleGuardDowngraded` soft edges).
   - Defaults to active `lifecycleStatus === "IN"` nodes (`isDecisionNodeActive`) and active structural edges (`isActiveStructuralEdge`), synchronizing `includeInactive` from `initialIncludeInactive` whenever `isOpen` becomes `true` and exposing the `"Show History / Inactive"` toggle (`decision-graph-include-inactive-toggle`) to reveal `STALE`/`OUT`/`SUPERSEDED` nodes and historical `OVERRIDES` edges.
   - Inspector Drawer renders lifecycle/impact/load-bearing/drift badges, clickable `supersededByDecisionId`, `evaluatedByModelId`, `selectionRationale`, dual `W_eff` (`effectiveTotal`) & `W_base` (`baseTotal`) badges alongside the 6-component grid (`Structural`, `Provenance`, `Topology`, `Surface`, plus optional `Grounding` and `Empirical` whenever numeric), upstream/downstream links, `evaluatedAlternatives`, `activeNogoods` inspection, depth filtering (`1 Hop`, `2 Hops`, `Full Chain` via `traverseDecisionDependencies`), `Download JSON`, and clickable `affectedSections` (`fileId#headingSlug`) opening the target tab and scrolling via `adapter.scrollToHeading`.
   - `Sidebar` hides `artifactRole === "decision_ledger"` from the Markdown tree, wires modal state via `useOptionalWorkspaceTabs()` (falling back to local `showDecisionGraph` state when standalone), re-fetches and decrypts `decisions.ledger.json` via `fetchAndDecryptLedger` whenever `isDecisionGraphOpen` transitions to `true` (keeping both the badge and modal synchronized after agent turns), counts strictly active `isDecisionNodeActive(node)` nodes in the `Decision Graph` badge, mounts `UnresolvedEditsTracker`, and provides `Export Workspace (.zip)` via `exportWorkspaceAsZip` (handling `ENCRYPTED_EXPORT_UNCONFIRMED`).
5. **`WorkspaceDecryptionWarningModal` & `FileContextMenu` (`src/components/vault/workspace-decryption-warning-modal.tsx`, `src/components/files/file-context-menu.tsx`):**
   - Intercepts single-file decryption inside encrypted workspaces (`workspace.isEncrypted === true`), displays the mandatory all-or-nothing warning, decrypts all non-deleted encrypted workspace files locally via `SyncCryptoGateway`, and invokes `decryptEntireWorkspaceRpc` transactionally upon confirmation.
6. **`AIToolbar`, `AgentChatPanel`, `HITLQuestionCard` & Two-Tier Undo (`src/components/editor/ai-toolbar.tsx`, `src/components/agent/chat-panel.tsx`, `src/components/agent/hitl-question-card.tsx`, `src/hooks/use-editor-orchestrator.ts`, `src/hooks/use-ai-stream.ts`, `src/lib/ai/stream-handler.ts`, `src/lib/sync/rollback.ts`):**
   - `AgentChatPanel` renders the BiDi (`detectTextDirection`), XSS-safe (`SafeMarkdownContent`, `0` `dangerouslySetInnerHTML`) conversation transcript (`agent-transcript`), the canonical `9+1` `AGENT_GRAPH_STAGES` pipeline with accurate `"skipped"` / `"active"` / `"completed"` / `"failed"` / `"aborted"` states (`computeStageStates`), `IN`-only `normalizeDecisionLedger` cards, non-blocking `deferredStaleDecisionIds` advisory disclosure (`agent-deferred-stale-disclosure`) linking to `onOpenDecisionGraph({ includeInactive: true })`, manual `System 2` model selection (`models.config.json` `STREAMING_GENERATIVE` entries), 3-mode permission controls (`safe`, `semi_auto`, `full_auto`), `paused_insufficient_credits` recovery (`Resume Task`), one-time `zkAiNotice` (`elixent_zk_ai_notice_shown`), and **`Revert Turn`** / **`Revert Session`** controls (`mutatedTurns`).
   - `HITLQuestionCard` paginates up to 12 queued questions (`HITL_PAGE_SIZE = 5`) with cross-page input preservation and `batchKey` reset, implements non-destructive guarded option pruning (`primaryOptionKeys`/`collapsedOptionKeys` + collapsed `"Show all options"` toggle marking outside-conformal choices `data-outside-conformal="true"`, or `Candidate` badges on `candidateBadgeOptionKeys`), and captures optional `overrideReason` (`"REQUIREMENT_PIVOT"` default vs. `"MODEL_ASSESSMENT_ERROR"`) on override prompts.
   - `useAIStream` enforces `[chunk.stateDelta]`-only `collectCandidatePayloads`, `chunk.nodeId`-first `inferStageFromUpdateChunk`, `messages` (`reduceMessages`, with ISO `createdAt` fallback in `extractMessagesFromPayloads`), `executedNodeIds`, `deferredStaleDecisionIds`, `streamErrored` fail-closed completion guard, preserved guarded HITL metadata in `normalizeQuestionsList`, and coherent server-authoritative `expectedVersion`/`expectedEtag` pairing with explicit `!rpcRes || !rpcRes.success` conflict/failure isolation on `vault_file_commit_required` (preserving `status: "failed"`, `synced: false` and avoiding editor overwrite on rejected encrypted commits).
   - Enforces **`INV-UNDO-SYNC`** via `handleRevertTurn` and `handleRevertSession` in `useEditorOrchestrator`: validates `postTurnEtag` staleness, runs `syncRollback.rollbackAgentTurn(workspaceId, turnId)` (reverting modified files in IDB and pushing to server via `updateFileContent`/`toggleFileEncryption`, soft-deleting created files via `deleteFile`, and restoring deleted files via `restoreWorkspaceFileRpc`), cancels pending autosave timers, writes the restored content into CodeMirror via `adapter.setValue(restoredContent, "rollback")`, and clears dirty/ghost state.

## 5. Zero-Knowledge Vault Boundary and Isolated Ephemeral References (`Zero-Knowledge Vault Boundary & Ephemeral References`)

> **Amended by [ADR-016](./adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md) and [SRS-02](../specs/srs_02_multi_workspace_isolation_and_zk_vault_governance.md):** Zero-Knowledge encryption is governed at the mandatory workspace-wide level with `allow_ai_on_encrypted_files = true` by default (superseding `allowAIOnEncryptedFiles === false` as the default posture below) and introduces the `vault_file_commit_required` gate for encrypted workspace mutations.

To preserve the end-to-end encryption (`Zero-Knowledge`) guarantees implemented in `src/lib/crypto/*`, `src/lib/vault/*`, and `src/server/db/schema/vault.ts`:

### 5.1. Server-Side Vault Consent Gate, Contract Payload & Unified Stream Route (`Server-Side Vault Consent Gate & Transient Transport Contract`)

1. **Framework-Agnostic Payload Contract (`src/core/agent/stream-payload.ts`):** Every request to `/api/agent/stream` (whether initiating a session or resuming via `Command({ resume })`) adheres to `AgentStreamRequestPayloadSchema` separating persistent state data from transient in-memory payloads:
   ```typescript
   export const MAX_PROMPT_CHARS = 100_000;
   export const MAX_TARGET_FILES = 100;
   export const MAX_IDENTIFIER_LENGTH = 256;
   export const MAX_DOCUMENT_SNAPSHOT_CHARS = 2_000_000;
   export const MAX_RECORD_KEYS = 100;

   export interface AgentStreamRequestPayload {
     threadId: string;
     workspaceId?: string;
     projectId?: string;
     turnId?: string;
     prompt?: string;
     targetFileIds: string[];
     permissionMode?: "safe" | "semi_auto" | "full_auto";
     selectedSystem2ModelId?: string;
     resumePayload?: unknown; // Validated user responses when resuming after an INTERRUPTED checkpoint
     /**
      * Plaintext of encrypted files decrypted locally in the browser (when the vault is unlocked and allowAIOnEncryptedFiles === true).
      * Used exclusively to populate EphemeralVaultMemoryMap within the scope of the current HTTP request and never enters AgentGraphState.
      */
     ephemeralVaultPayloads?: Record<string, string>;
     /**
      * Latest live snapshots of open editor documents to ensure accurate computation of baseSectionContent and liveDocumentContent in Diff3.
      */
     liveDocumentSnapshots?: Record<string, string>;
   }
   ```
   Validated via pure discriminated parsing helper `parseAgentStreamPayload(input)`.

2. **Server-Authoritative SSE Stream Route (`src/server/routes/agent.routes.ts`, mounted via `src/server/app.ts`):**
   - **Hono SSE Stream Endpoint Configuration:** Standard Web `ReadableStream` with non-blocking `scheduleAfterResponse()` settlement flush.
   - **Authentication Guard:** Strictly validates active session via `requireAuthenticatedUser()`, returning RFC 7807 `401 Unauthorized` problem details on failure before parsing the body.
   - **Fail-Closed Rate Limiting:** Enforces `aiStreamRateLimiter.limit(user.id)`, returning RFC 7807 `429 Too Many Requests` problem details on rate limit breach or Redis unavailability.
   - **Contract Validation:** Rejects malformed JSON with `400 Bad Request` and maps Zod schema issues into RFC 7807 `invalidParams`.
   - **Ephemeral Vault Scope & Workspace Provider:** Executes `elixentAgentGraph.stream(graphInput, runtimeContext)` within `runWithEphemeralVaultScope`, hydrating `EphemeralVaultMemoryMap` by heading slugs via AST slicer (`loadEphemeralVaultPayloads`) and injecting a request-scoped `CloudPostgresWorkspaceProvider` (`userId`, `workspaceId`, `ephemeralVaultPayloads`, `liveDocumentSnapshots`) into `AgentRuntimeContext`.
   - **Single-Layer Open-Ceiling Credit Metering (Phase 4 / `SRS-04 §3.2 REQ-METER-02`):** Route-level `StreamGovernor` framing was removed from `agent.routes.ts` and `AgentRuntimeContext` (`BUG-04` resolved) so SSE JSON frames are never double-billed; credit reservations and settlements execute strictly inside graph nodes via `withMeteredNodeGate`.
   - **Background Settlement Flush:** Defers asynchronous ledger persistence to PostgreSQL via `scheduleAfterResponse(async () => { await flushPendingSettlementsToPostgres(user.id); })` from `@/server/context/request-context`.
   - **Deterministic Memory Zeroing:** Unconditionally invokes `zeroOutEphemeralVaultMemory()` (`Buffer.fill(0)`) in `finally` and `cancel` handlers.
   - **Server-Sent Events Framing:** Emits framed events `start`, `update`, `ghost_hunk_proposed`, `file_mutated`, `vault_file_commit_required`, `interrupt`, `error`, and `done` over `text/event-stream; charset=utf-8` with `X-Accel-Buffering: no`, decoded client-side by `consumeAgentStream` (`src/lib/ai/stream-handler.ts`).

3. **Vault Permission Consent Gate:** Prior to starting or resuming `LangGraph`, the security guard layer and `orchestrator_node` query the target file attributes in the `files` table and the user's vault settings in the `user_vault_profiles` table (`schema.userVaultProfiles` in `src/server/db/schema/vault.ts`):
   - If any file in `targetFileIds` (or in `ephemeralVaultPayloads`) has `isEncrypted === true` while the user's setting in `user_vault_profiles` is `allowAIOnEncryptedFiles === false`, the request is immediately rejected with status `403 VAULT_AI_ACCESS_DENIED` without processing or consuming any credits.

### 5.2. Ephemeral Memory Map and `vault_ref://` Pointers (`EphemeralVaultMemoryMap`)

Because the `files.content` column in PostgreSQL stores `AES-256-GCM` ciphertext for which the server holds no decryption key, processing encrypted files (when `allowAIOnEncryptedFiles === true`) follows this strict protocol implemented in `src/lib/vault/ephemeral-memory-map.ts`:

1. **Transient Per-Request Hydration via `AsyncLocalStorage` (`runWithEphemeralVaultScope`) & Client Bridge (`hydrateWorkspaceVaultPayloads`):**
   - Prior to opening `POST /api/agent/stream` (on initial turns, HITL resumptions, and credit resumptions), `useAIStream` (`src/hooks/use-ai-stream.ts`) executes `hydrateWorkspaceVaultPayloads` when `allowAIOnEncryptedFiles` is enabled and the vault is unlocked: it queries `getUserFiles()` to enforce workspace scoping (`workspaceId`) and exclusion (`!isAiExcluded`, `!deletedAt`, `!isFolder`), decrypts eligible encrypted files from IndexedDB and remote workspace records via `SyncCryptoGateway` (capped at `MAX_RECORD_KEYS`), caches pre-turn encrypted snapshots in `preTurnSnapshotsRef` for Tier 2 rollback, attaches plaintext in transient `ephemeralVaultPayloads`, and emits a one-time `zkAiNotice` persisted under `localStorage` key `elixent_zk_ai_notice_shown`.
   - Upon receiving the request on the server, `CloudPostgresWorkspaceProvider` slices the texts in `ephemeralVaultPayloads` in memory via the `Fence-Aware Heading Slicer` and stores each section as a `Uint8Array` inside the `EphemeralVaultMemoryMap` (`Map<string, Uint8Array>`) scoped strictly to the active request context using Node.js `AsyncLocalStorage`:
     ```typescript
     export async function runWithEphemeralVaultScope<T>(
       callback: () => Promise<T> | T
     ): Promise<T>;
     ```
   - When the agent mutates an encrypted document or encrypted `decisions.ledger.json`, the server emits `event: vault_file_commit_required` with `mergedContent`; `useAIStream` (`onVaultFileCommitRequired`) records the pre-turn `IDBOperation` (`workspaceId`, `threadId`, `turnId`, `snapshot`), encrypts `mergedContent` locally via `SyncCryptoGateway.encryptOutbound`, commits the ciphertext envelope via `toggleFileEncryption`, and updates IndexedDB and the active editor buffer.
2. **Prohibition of Storage in `AgentGraphState` & Canonical Pointer Format:**
   - Inserting decrypted plaintext into `state.search_report` or any other channel in `AgentGraphState` is strictly prohibited, because `ElixentNativeGraphRunner` persists an encrypted checkpoint row into `agent_checkpoints` after every super-step.
   - Sliced sections are stored transiently via `storeEphemeralVaultSection(fileId, headingSlug, plaintext)`, which returns an opaque pointer formatted as:
     $$\text{vault\_ref://}\{fileId\}\#\{headingSlug\}$$
   - Pointer formatting and inspection are validated by `formatVaultRef(fileId, headingSlug)` and `isVaultRef(value)`.
3. **Just-In-Time Prompt Resolution & Pre-Checkpoint Redaction (`resolveVaultRefJustInTime`, `redactVaultPlaintextsForState`):**
   - When prompt compilers or `document_writer_node` need to pass evidence to an LLM or retrieve `baseSectionContent` for 3-way merge, the caller dereferences the `vault_ref://` pointer from `EphemeralVaultMemoryMap` in transient memory at the exact moment of dispatch without mutating the `state` object:
     ```typescript
     export function resolveVaultRefJustInTime(
       text: string,
       options?: { maxChars?: number }
     ): string;
     export function redactVaultPlaintextsForState(input: string): string;
     ```
   - `options.maxChars` allows LLM prompt callers to truncate dereferenced excerpts (e.g. `2,400` chars) while `mergeSectionThreeWay` dereferences full un-truncated `Diff3` content. `redactVaultPlaintextsForState` scrubs active vault plaintexts (`>= 4` chars, raw/trimmed/JSON-escaped) with `"[REDACTED_VAULT_CONTEXT]"` prior to `AgentGraphState` / ledger persistence.
   - Invariant 1 (Fast-Path): If `text` contains no `vault_ref://` prefix, returns immediately without allocating maps.
   - Invariant 2 (Scope Check): If text contains pointers but executes outside an active scope, throws `EphemeralVaultResolutionError`.
   - Invariant 3 (Zeroed Memory Rejection): Throws `EphemeralVaultResolutionError` if the target buffer has been wiped.
4. **Deterministic Buffer Zeroization (`zeroOutEphemeralVaultMemory`):**
   - In the `finally` block of `runWithEphemeralVaultScope` (whether completing normally, pausing at an `interrupt`, or throwing an unhandled exception), deterministic zeroization (`buffer.fill(0)`) is executed across all `Uint8Array` buffers in memory and the map is cleared:
     ```typescript
     export function zeroOutEphemeralVaultMemory(): void;
     ```
5. **Leak Assertions & Scope Introspection:**
   - Exposes `getActiveEphemeralVaultPlaintexts(): string[]` and `hasActiveVaultPlaintextInMemory(): boolean` to allow downstream serializers to inspect and guarantee zero-knowledge boundaries.

### 5.3. Authenticated Checkpoint Encryption, `v: 2` Gzip Compression & Zero-Knowledge Leak Assertion (`checkpoint-serializer.ts`)

To prevent state persistence from storing unencrypted scratchpad data or leaked plaintexts in PostgreSQL while bounding multi-step checkpoint write volume (`ADR-009`, `SRS-01 §2.2`), `src/core/agent/checkpoint-serializer.ts` implements pure native checkpoint serialization (`encryptAgentGraphState` and `decryptAgentGraphState`) with zero `@langchain/*` dependencies for the single-table `agent_checkpoints` store (`src/server/db/schema/agent-checkpoints.ts`):

```mermaid
flowchart LR
    State["AgentGraphState Snapshot (29 Channels)"] --> JSONSer["UTF-8 JSON Serialization"]
    JSONSer --> LeakAssert{"assertNoVaultPlaintextLeak()<br/>Inspect for active plaintexts >= 4 chars"}
    LeakAssert -->|Leak Detected| LeakErr["throw CheckpointVaultLeakError<br/>(VAULT_PLAINTEXT_LEAK_DETECTED)"]
    LeakAssert -->|Clean (pointers only)| Gzip["zlib.gzipSync()<br/>Pre-Encryption Compression"]
    Gzip --> HKDF["HKDF-SHA-256 Key Derivation<br/>256-bit Key from secretKey + salt + info"]
    HKDF --> AES["AES-256-GCM Cipher<br/>12-byte IV · 16-byte Tag · AAD: agent_graph_state"]
    AES --> Envelope["EncryptedCheckpointEnvelopeV2<br/>(v: 2, encoding: gzip) UTF-8 JSON Buffer"]
    Envelope --> Postgres["agent_checkpoints.encrypted_state_blob (BYTEA)"]
```

1. **Authenticated AES-256-GCM Encryption with Pre-Encryption `gzip` & HKDF Key Derivation (`encryptAgentGraphState` / `decryptAgentGraphState`):**
   - Derives a 32-byte (256-bit) encryption key using `crypto.hkdfSync("sha256", keyMaterial, salt, info, 32)` (default `info = "elixent:v1:checkpoint-encryption"`, 32-byte zero salt) from `CHECKPOINT_ENCRYPTION_KEY`, `AUTH_SECRET`, or the legacy fallback alias `NEXTAUTH_SECRET` (throwing in `NODE_ENV === "production"` if absent).
   - Compresses the serialized UTF-8 JSON payload via `zlib.gzipSync` strictly prior to `AES-256-GCM` encryption using a 12-byte CSPRNG IV and a 16-byte authentication tag.
   - Binds Additional Authenticated Data (AAD) to the inner serialization type: `elixent:v1:checkpoint:${innerType}` (`DEFAULT_INNER_TYPE = "agent_graph_state"`).
2. **`agent_checkpoints` BYTEA Column Compatibility (`EncryptedCheckpointEnvelopeV1 | EncryptedCheckpointEnvelopeV2`):**
   - Serialized envelopes conform to the discriminated union contract (`v: 2` written by `encryptAgentGraphState`; both `v: 1` and `v: 2` validated by `isEncryptedCheckpointEnvelope` and decoded by `decryptAgentGraphState`):
     ```typescript
     export interface EncryptedCheckpointEnvelopeV1 {
       __elixentEncrypted: true;
       v: 1;
       alg: "AES-256-GCM";
       innerType: string;
       iv: string;  // Base64 12-byte IV
       tag: string; // Base64 16-byte Tag
       ct: string;  // Base64 ciphertext of uncompressed UTF-8 JSON
     }

     export interface EncryptedCheckpointEnvelopeV2 {
       __elixentEncrypted: true;
       v: 2;
       alg: "AES-256-GCM";
       encoding: "gzip";
       innerType: string;
       iv: string;  // Base64 12-byte IV
       tag: string; // Base64 16-byte Tag
       ct: string;  // Base64 ciphertext of gzip-compressed UTF-8 JSON
     }

     export type EncryptedCheckpointEnvelope =
       | EncryptedCheckpointEnvelopeV1
       | EncryptedCheckpointEnvelopeV2;
     ```
   - `encryptAgentGraphState` returns `Buffer.from(JSON.stringify(envelope), "utf-8")` stored directly in `agent_checkpoints.encrypted_state_blob`.
3. **Backward-Compatible Dual-Version Decoding (`isEncryptedCheckpointEnvelope` & `decryptAgentGraphState`):**
   - `isEncryptedCheckpointEnvelope` enforces `encoding === undefined` for `v: 1` and `encoding === "gzip"` for `v: 2`.
   - `decryptAgentGraphState` verifies the GCM tag and AAD, runs `zlib.gunzipSync` for `v: 2` (throwing a descriptive corrupt-stream error on invalid gzip bytes) or decodes UTF-8 JSON directly for legacy `v: 1` rows.
4. **Active Plaintext Leak Assertion (`assertNoVaultPlaintextLeak`):**
   - Prior to `gzip` compression and encryption, `encryptAgentGraphState` queries `getActiveEphemeralVaultPlaintexts()`.
   - If any active vault plaintext ($\ge 4$ characters, non-pointer) is detected anywhere within the serialized state string (raw, trimmed, or JSON-escaped), the serializer halts execution and throws `CheckpointVaultLeakError` with code `VAULT_PLAINTEXT_LEAK_DETECTED`.
