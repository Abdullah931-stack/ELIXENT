# Software Requirements Specification (SRS-02): Multi-Workspace Isolation, File Lifecycle Management, and Zero-Knowledge Vault Governance

| Standard Field              | Approved Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| :-------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Document ID** | `ELIXENT-SRS-02-WORKSPACE-VAULT` |
| **Classification**          | `SOFTWARE REQUIREMENTS SPECIFICATION (SUBSYSTEM 2 OF 6)`                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Governing ADRs**          | [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md) , [`ADR-011`](../architecture/adrs/adr_011_multi_workspace_data_isolation_model.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) , [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md) |
| **Companion SRS**           | [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md) (Decision Graph Tools & `Node 7` `1-shot Rebase`) · [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md) (`Elixent HTMS`, `ScopedSemanticNogood`, & Post-Discovery Lazy Semantic Drift Guard)                                                                                                                                                                                                                     |
| **Reference Baseline**      | `Elixent v0.29.0` (`Vite 6 SPA + TanStack Router + Hono RPC`)                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Target Repository Scope** | `../../src/server/db/schema/workspaces.ts`, `../../src/server/db/schema/files.ts`, `../../src/server/db/schema/vault.ts`, `../../src/core/workspace/**`, `../../src/core/ast/heading-slicer.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/lib/vault/**`, `../../src/lib/crypto/aad.ts`, `../../src/lib/export/workspace-zip-exporter.ts`, `../../src/lib/sync/**`, `../../src/server/routes/rpc.routes.ts`                                                                                       |
| **Status**                  | `Baseline Implemented (v0.29.0); Phase 2 ownBodyHash, SQL OCC v2.1.0 & Vault Redaction Implemented (v0.31.0); Phase 3 v: 2 Gzip Checkpoints & vault_file_commit_required OCC Tokens Implemented (v0.32.0); Phase 5 Node 7/8 Encrypted OCC Emission Implemented (v0.34.0); Phase 6 Client stream-handler & useAIStream OCC Token Decoding/Forwarding Implemented (v0.35.0); Phase 7 ownBodyHash, Unit/Live SQL OCC & Final Verification Verified (v0.36.0)` |

## 1. Purpose, Scope & Architectural Traceability

This Software Requirements Specification (**SRS-02**) defines the database schemas, `IWorkspaceProvider` contracts (including `ownBodyHash` propagation, compact `v2.1.0` decision-ledger persistence, and atomic SQL Optimistic Concurrency Control), file lifecycle tools (`createWorkspaceFile`, `deleteWorkspaceFile`, full-workspace `.zip` export), hierarchical Zero-Knowledge (`ZK`) encryption invariants, ephemeral client-server decryption and pre-checkpoint redaction boundaries, and brand-agnostic domain prefix standards.

| Requirement Group         | Governing ADRs                                                                                                                                                                                                                                                                                    | Target Source Modules                                                                                                                                                                                                                                                                     | Core Engineering Objective                                                                                                                                                                                                                                                                                         |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`REQ-WS-01 .. 06`**     | [`ADR-011`](../architecture/adrs/adr_011_multi_workspace_data_isolation_model.md), [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) , [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md)                          | `../../src/server/db/schema/workspaces.ts`, `../../src/server/db/schema/files.ts`, `../../src/core/workspace/provider.ts`, `../../src/core/workspace/cloud-provider.ts`, `../../src/core/ast/heading-slicer.ts`, `../../src/lib/export/workspace-zip-exporter.ts`                             | Enforce multi-workspace isolation, workspace-scoped filename uniqueness, full-workspace agent access (open + closed files), `SectionReadResult.ownBodyHash` propagation `(Planned / New)`, atomic SQL `OCC` + compact `v2.1.0` ledger persistence `(Planned / New)`, and hierarchical `.zip` archive export.       |
| **`REQ-ZK-01 .. 05`**     | [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md), [`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md) , [`ADR-018`](../architecture/adrs/adr_018_scoped_semantic_nogood_registry_and_hard_veto.md), [`ADR-019`](../architecture/adrs/adr_019_post_discovery_lazy_semantic_drift_guard.md) | `../../src/server/db/schema/vault.ts`, `../../src/lib/sync/sync-crypto-gateway.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`, `../../src/core/agent/checkpoint-serializer.ts`, `../../src/server/routes/agent.routes.ts`                                                            | Enforce mandatory total encryption inside encrypted workspaces with all-or-nothing decryption confirmation, enable AI on encrypted files by default (`allowAIOnEncryptedFiles = true`), maintain `vault_ref://` vs. `2,400`-char prompt-only dereference `(Planned / New)`, and enforce pre-checkpoint redaction. |
| **`REQ-PREFIX-01 .. 03`** | Direct Engineering Requirement                                                                                                                                                                                                                                                                    | `../../src/lib/crypto/aad.ts`, `../../src/lib/sync/session-key-store.ts`, `../../src/lib/sync/cross-tab-sync.ts`, `../../src/lib/sync/idb-types.ts`                                                                                                                                      | Replace legacy project-named prefixes (`lugx:v1:*`, `lugx_vault_session_v1`, `lugx_sync_*`) with permanent, brand-agnostic functional prefixes (`zk:v1:*`, `vault_session_v1`, `workspace_sync_*`).                                                                                                                |

**Subsystem Boundary Delegation:**
- Decision-graph schemas (`DecisionGraphNode`, `DirectedDecisionEdge`), deterministic graph-exploration tools (`searchDecisionLedger`, `getDecisionNodeDetails`, `traverseDecisionDependencies`, `getSectionGoverningDecisions`), and `Node 7` (`ledgerCommitNode`) `1-shot Rebase` conflict recovery are governed by [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md).
- `Elixent HTMS` lifecycle transitions, `ScopedSemanticNogood` admission and `Node 5` Hard Veto rules, and the Post-Discovery Lazy Semantic Drift Guard algorithm (including `HeadingNode.ownBodyHash` AST slicing and `reduceSearchReport` precedence) are governed by [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md).

## 2. Multi-Workspace Database Schema & Tenancy Isolation (`ADR-011`)

### 2.1. Sovereign `workspaces` Table Schema (`REQ-WS-01`)

File: `../../src/server/db/schema/workspaces.ts`

```typescript
import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  timestamp,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { users } from "./users";

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    isEncrypted: boolean("is_encrypted").notNull().default(false),
    defaultPermissionMode: varchar("default_permission_mode", { length: 32 })
      .$type<"safe" | "semi_auto" | "full_auto">()
      .notNull()
      .default("safe"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_workspaces_user_name").on(table.userId, table.name),
    index("idx_workspaces_user_updated").on(table.userId, table.updatedAt),
  ],
);

export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;
```

### 2.2. Workspace-Scoped `files` Schema & Uniqueness Invariant (`REQ-WS-02`)

File: `../../src/server/db/schema/files.ts`

1. Add mandatory column `workspaceId`:
   ```typescript
   workspaceId: uuid("workspace_id")
     .notNull()
     .references(() => workspaces.id, { onDelete: "cascade" }),
   ```
2. Add architectural exclusion column `isAiExcluded`:
   ```typescript
   isAiExcluded: boolean("is_ai_excluded").notNull().default(false),
   ```
3. Add system artifact classification column `artifactRole`:
   ```typescript
   artifactRole: varchar("artifact_role", { length: 32 })
     .$type<"document" | "decision_ledger">()
     .notNull()
     .default("document"),
   ```
4. Replace `idx_files_user_parent_title_live` with the workspace-scoped partial unique index:
   ```sql
   CREATE UNIQUE INDEX idx_files_workspace_parent_title_live
   ON files (workspace_id, COALESCE(parent_folder_id, '00000000-0000-0000-0000-000000000000'::uuid), title)
   WHERE deleted_at IS NULL;
   ```
   ```typescript
   uniqueIndex("idx_files_workspace_parent_title_live")
     .on(
       table.workspaceId,
       sql`COALESCE(parent_folder_id, '00000000-0000-0000-0000-000000000000'::uuid)`,
       table.title,
     )
     .where(sql`deleted_at IS NULL`),
   index("idx_files_workspace_deleted").on(table.workspaceId, table.deletedAt),
   ```

## 3. Expanded `IWorkspaceProvider`, Ledger OCC & Full-Workspace Operations (`REQ-WS-03 .. 06`)

### 3.1. Expanded `IWorkspaceProvider` & `SectionReadResult` Contract (`REQ-WS-03`)

File: `../../src/core/workspace/provider.ts`

```typescript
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

/**
 * Canonical workspace decision ledger envelope (`v2.1.0` — Planned / New).
 * Canonical `DecisionLedgerDocument` (`v2.1.0`) is defined once in `../../src/core/agent/atms/dag.ts`
 * (`SRS-01` §4.1 & `SRS-05` §2.1) and re-exported from `../../src/core/workspace/provider.ts`
 * as the sole SSOT (legacy `v2.0.0` `decisions` mirrors are upgraded on read via
 * `normalizeProviderLedgerToV2` and omitted on `v2.1.0` writes).
 */
export type { DecisionLedgerDocument } from "../agent/atms/dag";

/**
 * Authoritative decision ledger read result pairing the normalized document with
 * database OCC concurrency tokens (`version`, `etag`). (Planned / New — ADR-012)
 */
export interface DecisionLedgerReadResult {
  readonly document: DecisionLedgerDocument;
  readonly version: number; // 0 when decisions.ledger.json has not yet been persisted
  readonly etag: string;    // "" when decisions.ledger.json has not yet been persisted
}

export interface SectionReadResult {
  readonly fileId: string;
  readonly headingSlug: string;
  breadcrumb: string;
  contentOrVaultRef: string;
  isVaultRef: boolean;
  /** 64-char lowercase hex full-subtree SHA-256 (supports Diff3 3-way section merging) */
  readonly sectionHash: string;
  /**
   * 32-char (128-bit) lowercase hex SHA-256 prefix over the heading's normalized
   * direct-body lines up to (excluding) the first subsequent heading of any level.
   * Sourced from `HeadingNode.ownBodyHash` (`ADR-019`). (Planned / New)
   */
  readonly ownBodyHash: string;
  readonly fileEtag: string;
  readonly fileVersion: number;
}

export interface IWorkspaceProvider {
  readonly workspaceId: string;
  readonly userId: string;

  /** Lists all non-deleted, non-AI-excluded files and folders in the active workspace */
  listWorkspaceTree(): Promise<WorkspaceTreeEntry[]>;

  /** Extracts AST heading hierarchies; if fileIds is omitted/empty, inspects all markdown files in workspaceId */
  listHeadingsTree(fileIds?: string[]): Promise<Record<string, HeadingNode[]>>;

  /** Reads a specific heading section and returns fileId, headingSlug, breadcrumb, content/vault_ref, sectionHash, and ownBodyHash (Planned / New) */
  readSectionByHeading(
    fileId: string,
    headingSlug: string,
  ): Promise<SectionReadResult>;

  /** Runs path-coupled BM25 lexical search across specified fileIds or all markdown files in workspaceId */
  searchLexicalWithASTBreadcrumb(params: {
    fileIds?: string[];
    query: string;
    maxResults?: number;
  }): Promise<LexicalMatchResult[]>;

  /** Executes 3-way AST section merge and persists to open/closed file targets according to permissionMode */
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

  /** Soft-deletes a document file (deletedAt = now()) inside workspaceId; blocks deleting decisions.ledger.json */
  deleteWorkspaceFile(params: {
    fileId: string;
  }): Promise<{ fileId: string; deletedAt: string }>;

  /**
   * Reads the workspace's canonical decisions.ledger.json document alongside its
   * OCC concurrency tokens (`version`, `etag`), normalizing legacy `v2.0.0` payloads
   * to `v2.1.0` via `normalizeProviderLedgerToV2` (or initializing an empty `v2.1.0`
   * ledger with `{ version: 0, etag: "" }` if absent). (Planned / New — ADR-012)
   */
  readDecisionLedger(): Promise<DecisionLedgerReadResult>;

  /**
   * Atomically writes the compact `v2.1.0` decisions.ledger.json document using
   * database-level SQL OCC (`WHERE ... AND version = expectedVersion`) and
   * `.returning({ id: schema.files.id })`, throwing `DecisionLedgerConflictError`
   * on concurrent write mismatch. (Planned / New — ADR-012)
   */
  writeDecisionLedger(
    document: DecisionLedgerDocument,
    options?: { expectedVersion?: number; expectedEtag?: string },
  ): Promise<{ etag: string; version: number }>;
}
```

**Canonical Workspace Domain Errors (`../../src/core/workspace/provider.ts`):**
- `VaultAIAccessDeniedError` (`status = 403`, `code = "VAULT_AI_ACCESS_DENIED"`)
- `WorkspaceFileAccessDeniedError` (`status = 404`, `code = "WORKSPACE_FILE_ACCESS_DENIED"`)
- `WorkspaceSectionNotFoundError` (`status = 404`, `code = "WORKSPACE_SECTION_NOT_FOUND"`)
- `EncryptedPayloadMissingError` (`status = 400`, `code = "ENCRYPTED_PAYLOAD_MISSING"`)
- `CrossWorkspaceAccessForbiddenError` (`status = 403`, `code = "CROSS_WORKSPACE_ACCESS_FORBIDDEN"`)
- `DecisionLedgerConflictError` (`status = 409`, `code = "DECISION_LEDGER_CONFLICT"`)

**`sectionHash` vs. `ownBodyHash` Invariant (`ADR-019`, Planned / New):**
- `SectionReadResult.sectionHash` is sourced directly from `section.heading.contentHash` (`../../src/core/ast/heading-slicer.ts`)—the canonical normalized `64`-character lowercase hex SHA-256 over the full heading subtree (up to the next heading of equal or higher level) for `Diff3` merge integrity.
- `SectionReadResult.ownBodyHash` propagates `HeadingNode.ownBodyHash` (`../../src/core/ast/heading-slicer.ts`) as a `32`-character (`128-bit`) lowercase hex prefix over the heading's direct body up to (excluding) the first subsequent heading of any level. Edits inside nested `H3`/`H4` subsections mutate the parent's `sectionHash` while leaving the parent's `ownBodyHash` invariant; drift evaluation semantics are delegated to [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md).

### 3.2. Open & Closed File Visibility and Hermetic Workspace Guard (`REQ-WS-04`)

In `CloudPostgresWorkspaceProvider` (`../../src/core/workspace/cloud-provider.ts`):

1. Every workspace-scoped database query filters by `and(eq(schema.files.workspaceId, this.workspaceId), eq(schema.files.userId, this.userId), isNull(schema.files.deletedAt), eq(schema.files.isAiExcluded, false))`.
2. If a caller supplies a `fileId` that belongs to another `workspaceId` (even if owned by the same `userId`), `loadAndValidateFiles` (and `deleteWorkspaceFile`) MUST throw `CrossWorkspaceAccessForbiddenError` (`status = 403`, `code = "CROSS_WORKSPACE_ACCESS_FORBIDDEN"`).
3. `deleteWorkspaceFile` soft-deletes target document files (`deletedAt = now()`) inside `this.workspaceId` and rejects deletion of any row with `artifactRole === "decision_ledger"` (`status = 403`, `code = "DECISION_LEDGER_DELETE_FORBIDDEN"`).
4. When reading or mutating a file:
   - If `this.liveDocumentSnapshots[fileId]` is present (an open editor tab with unsaved changes), use it as `liveDocumentContent`.
   - If the file is **closed** in the editor (`liveDocumentSnapshots[fileId]` is undefined):
     - If `r.isEncrypted === false`: read `r.content` directly from PostgreSQL and persist merged modifications atomically to PostgreSQL (`version = version + 1`, recomputed SHA-256 `etag`, guarded by `eq(schema.files.version, file.version)` + `.returning({ id: schema.files.id })`).
     - If `r.isEncrypted === true`: resolve plaintext from `this.ephemeralVaultPayloads[fileId]` (throwing `EncryptedPayloadMissingError` if absent or `VaultAIAccessDeniedError` if `userVaultProfiles.allowAIOnEncryptedFiles !== true`) and emit `vault_file_commit_required` for client-side re-encryption (Section 4.3).

### 3.3. Canonical Decision Ledger Persistence, `v2.1.0` Compaction & Atomic SQL `OCC` (`REQ-WS-05`) *(Planned / New)*

File: `../../src/core/workspace/cloud-provider.ts` (coordinating with `normalizeProviderLedgerToV2` in `../../src/core/agent/atms/dag.ts` and [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md))

1. **Read & Backward-Compatible `v2.0.0 -> v2.1.0` Normalization *(Planned / New)*:**
   - `readDecisionLedger()` queries `schema.files` with `and(eq(schema.files.workspaceId, this.workspaceId), eq(schema.files.userId, this.userId), isNull(schema.files.deletedAt), eq(schema.files.artifactRole, "decision_ledger"))`.
   - If no active ledger row exists, `readDecisionLedger()` returns `{ document, version: 0, etag: "" }` where `document` is an empty initialized `v2.1.0` ledger (`schemaVersion: "2.1.0"`, `workspaceId: this.workspaceId`, `taxonomy: null`, `nodes: {}`, `edges: []`, `nogoods: []`, without a `decisions` mirror).
   - If a row exists, when `record.isEncrypted === true`, `readDecisionLedger()` MUST enforce `userVaultProfiles.allowAIOnEncryptedFiles === true` (throwing `VaultAIAccessDeniedError` otherwise) before resolving plaintext from `liveDocumentSnapshots[record.id] ?? ephemeralVaultPayloads[record.id]` (throwing `EncryptedPayloadMissingError` if missing); it then parses the raw JSON and delegates to `normalizeProviderLedgerToV2` (`../../src/core/agent/atms/dag.ts`), transparently upgrading legacy `v2.0.0` payloads (including legacy `decisions` maps) into canonical `v2.1.0` and returning `{ document, version: record.version ?? 1, etag: record.etag ?? "" }`.
2. **Compact `v2.1.0` Wire Serialization *(Planned / New)*:**
   - To keep encrypted ledger payloads within the `5.0 MB` (`5,120 KB`) `AES-256-GCM` E2EE ceiling after `+33%` Base64 encoding (`<= 3.75 MB` pre-Base64 per [`ADR-012`](../architecture/adrs/adr_012_json_decision_ledger_and_graph_traversal.md) and [`ADR-016`](../architecture/adrs/adr_016_zk_encryption_granularity_and_ephemeral_ai_bridge.md)), `writeDecisionLedger` MUST:
     - Explicitly strip any legacy `decisions` key from the incoming payload (`const { decisions: _legacyDecisions, ...rest } = document`) before constructing `normalizedDoc`, preventing callers from re-introducing the `~48%` `decisions` mirror.
     - Normalize `schemaVersion: "2.1.0"`, `workspaceId: this.workspaceId`, and `updatedAt: now.toISOString()`.
     - **Serialize compactly via `JSON.stringify(normalizedDoc)`** without pretty-print indentation (`null, 2`), matching compact serialization emitted in `vault_file_commit_required` for encrypted ledgers (`§4.3 (3)`).
3. **Atomic Database-Level SQL `OCC` Enforcement & Encrypted-Workspace Write Boundary *(Planned / New)*:**
   - **Zero-Knowledge Write Boundary (`ADR-016` §2):** Direct PostgreSQL persistence of compact plaintext `v2.1.0` JSON via `writeDecisionLedger` applies strictly to **unencrypted workspaces** (`!existing.isEncrypted` / `!workspaceEncrypted`). If `writeDecisionLedger` is invoked when `existing?.isEncrypted === true` or `workspaceEncrypted === true`, it MUST fail closed by throwing `VaultAIAccessDeniedError` (raw plaintext JSON MUST NEVER be written unencrypted into `schema.files.content`). Instead, `ledger_commit_node` emits the compact `v2.1.0` JSON via `vault_file_commit_required` (`§4.3 (3)`)—provisioning an encrypted placeholder row (`fileId`, `version: 0`, `isEncrypted: true`) or client-created `fileId` if `existing === undefined`—so the browser client re-encrypts `mergedContent` with `AES-256-GCM` via `SyncCryptoGateway` and executes the CAS push over Hono RPC.
   - When updating an existing unencrypted ledger row, `writeDecisionLedger(document, options)` validates `options?.expectedVersion` against `currentVersion = existing.version ?? 1` and `options?.expectedEtag` against `currentEtag = existing.etag ?? ""`, throwing `DecisionLedgerConflictError` (`409 DECISION_LEDGER_CONFLICT`) on mismatch.
   - To prevent lost updates from concurrent writes racing between `SELECT` and `UPDATE`, the SQL `UPDATE` MUST include `eq(schema.files.version, expectedVersion)` (where `expectedVersion = options?.expectedVersion ?? currentVersion`) in its `WHERE` clause and inspect `.returning({ id: schema.files.id })`:
     ```typescript
     const expectedVersion = options?.expectedVersion ?? currentVersion;
     const updatedRows = await this.db
       .update(schema.files)
       .set({
         content: serialized,
         version: nextVersion,
         etag: nextEtag,
         updatedAt: now,
       })
       .where(
         and(
           eq(schema.files.id, existing.id),
           eq(schema.files.workspaceId, this.workspaceId),
           eq(schema.files.userId, this.userId),
           eq(schema.files.version, expectedVersion),
           isNull(schema.files.deletedAt),
         ),
       )
       .returning({ id: schema.files.id });

     if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
       throw new DecisionLedgerConflictError(
         `Decision ledger concurrent write conflict: expected version ${expectedVersion}`,
       );
     }
     ```
   - When no ledger row exists yet (`existing === undefined`), if `(options?.expectedVersion !== undefined && options.expectedVersion !== 0)` OR `(options?.expectedEtag !== undefined && options.expectedEtag !== "")`, `writeDecisionLedger` MUST throw `DecisionLedgerConflictError`. Otherwise (for unencrypted workspaces) it inserts `decisions.ledger.json` (`artifactRole: "decision_ledger"`, `version: 1`, `isEncrypted: false`) with compact `v2.1.0` JSON; a unique-index collision (`idx_files_workspace_parent_title_live`) on concurrent creation MUST be surfaced as `DecisionLedgerConflictError`.
   - Bounded `Node 7` (`ledgerCommitNode`) `1-shot Rebase` recovery upon catching `DecisionLedgerConflictError` is specified in [`SRS-01`](./srs_01_agent_orchestration_decision_graph_and_weight_engine.md).

### 3.4. Full-Workspace `.zip` Archive Export (`REQ-WS-06`)

File: `../../src/lib/export/workspace-zip-exporter.ts`

- Exposes `exportWorkspaceAsZip(workspaceId: string, options?: WorkspaceZipExportOptions): Promise<Blob>`:
  1. Reconstructs the full folder hierarchy (`parentFolderId` tree) inside the `.zip` archive using each file's `relativePath`.
  2. Fails closed with `WorkspaceZipExportError('ENCRYPTED_EXPORT_UNCONFIRMED')` if any active file has `isEncrypted === true` and `options.confirmedPlaintextExport !== true`, then decrypts content locally via `SyncCryptoGateway` (`../../src/lib/sync/sync-crypto-gateway.ts`) when the vault is unlocked (after displaying `ExportWarningModal` in `../../src/components/export/export-warning-modal.tsx`, extended with `"zip"` in `ExportWarningModalProps.format`).
  3. Includes `decisions.ledger.json` at the root of the `.zip` archive—updating `WorkspaceDecisionLedgerInput` in `../../src/lib/export/workspace-zip-exporter.ts` to carry `v2.1.0` `nodes`, `edges`, and `nogoods` alongside `affectedSections` `{ fileId, relativePath, headingSlug }` (preserving `ownBodyHash` when present in `v2.1.0`).

## 4. Zero-Knowledge Encryption Governance & Ephemeral AI Bridge (`ADR-016`, `ADR-009`, `ADR-018`, `ADR-019`)

### 4.1. Hierarchical Workspace-Wide vs. Per-File Encryption Invariants (`REQ-ZK-01 .. 02`)

1. **Enforcing Total Encryption Inside Encrypted Workspaces (`workspace.isEncrypted === true`):**
   - When a user enables encryption on a workspace (or creates an encrypted workspace):
     - All existing unencrypted files in `workspaceId` (including `decisions.ledger.json`) are encrypted client-side via `SyncCryptoGateway` in a single batch and pushed with `isEncrypted = true` and `encryptionMetadata`.
     - Any new file subsequently created in `workspaceId` (by user UI or by agent `createWorkspaceFile`) inherits `isEncrypted = true` automatically.
     - Server RPC/REST file write handlers reject any request setting `isEncrypted = false` or omitting `encryptionMetadata` when `workspace.isEncrypted === true` (`HTTP 400 WORKSPACE_ENCRYPTION_REQUIRED`).
2. **All-or-Nothing Workspace Decryption Confirmation Guard:**
   - If `workspace.isEncrypted === true` and the user triggers "Decrypt File" on any file inside the workspace, the action MUST be intercepted by `WorkspaceDecryptionWarningModal` (`../../src/components/vault/workspace-decryption-warning-modal.tsx`):
     - Displays the mandatory warning copy: _"Decrypting any file inside an encrypted workspace requires decrypting the entire workspace and all of its files. Do you want to proceed?"_
     - Only if the user explicitly confirms ("Decrypt Entire Workspace") does `SyncCryptoGateway` decrypt all files in `workspaceId`, push their plaintext envelopes, and set `workspace.isEncrypted = false`.
3. **Selective Per-File Encryption in Unencrypted Workspaces (`workspace.isEncrypted === false`):**
   - When `workspace.isEncrypted === false`, users may encrypt or decrypt individual files (`file.isEncrypted = true/false`) freely without modifying sibling files.

### 4.2. Default-Enabled AI (`allowAIOnEncryptedFiles = true`) & One-Time Notice (`REQ-ZK-03`)

File: `../../src/server/db/schema/vault.ts`

- `userVaultProfiles.allowAIOnEncryptedFiles` column default:
  ```typescript
  allowAIOnEncryptedFiles: boolean("allow_ai_on_encrypted_files").default(true).notNull(),
  ```
- When a user encrypts their first file or workspace, display a one-time non-blocking informational banner noting that AI analysis is enabled by default via ephemeral in-memory processing and can be toggled in Vault Settings (`../../src/components/vault/vault-security-card.tsx`).

### 4.3. Ephemeral Client-Decrypted AI Bridge, `vault_ref://` Boundary & Pre-Checkpoint Redaction (`REQ-ZK-04 .. 05`)

Files: `../../src/server/routes/agent.routes.ts`, `../../src/hooks/use-ai-stream.ts`, `../../src/lib/ai/stream-handler.ts`, `../../src/core/agent/engine/runner.ts`, `../../src/lib/vault/ephemeral-memory-map.ts`, `../../src/core/agent/checkpoint-serializer.ts`

```mermaid
flowchart LR
    CLIENT["Browser Client<br/>SyncCryptoGateway"] -->|"POST /api/agent/stream<br/>ephemeralVaultPayloads"| ALS["Request-Scoped ALS<br/>EphemeralVaultMemoryMap<br/>(Uint8Array RAM Only)"]
    ALS -->|"storeEphemeralVaultSection"| REF["AgentGraphState & SearchReportEvidence<br/>Opaque vault_ref://fileId#headingSlug ONLY<br/>(Zero Raw Plaintext)"]
    ALS -->|"resolveVaultRefJustInTime<br/>(<= 2,400 chars per section)"| PROMPT["Transient LLM Prompt Compiler"]
    ALS -->|"resolveVaultRefJustInTime<br/>(untruncated)"| DIFF3["Diff3 Section Merge"]
    REF -->|"selectionRationale, conflictPrinciple,<br/>rationale, activeNogoodPrinciples"| REDACT["redactVaultPlaintextsForState<br/>(Planned / New)"]
    REDACT -->|"Fail-Closed Barrier"| ASSERT["assertNoVaultPlaintextLeak<br/>(Throws CheckpointVaultLeakError)"]
    ASSERT -->|"v: 2 gzip (Planned / New) + AES-256-GCM"| CKPT["PostgreSQL agent_checkpoints"]
    DIFF3 -->|"SSE: vault_file_commit_required"| CLIENT
    ALS -.->|"finally { zeroOutEphemeralVaultMemory() }"| WIPE["buffer.fill(0) & map.clear()"]
```

1. **Pre-Stream Client Decryption:** Before opening `POST /api/agent/stream`, if the vault is unlocked and `allowAIOnEncryptedFiles === true`, `useAIStream` loads all non-excluded encrypted files (`isEncrypted && !isAiExcluded`) in the active `workspaceId` (both open and closed in editor, plus encrypted `decisions.ledger.json`), decrypts them locally via `SyncCryptoGateway`, and attaches `ephemeralVaultPayloads: Record<fileId, string>`.
2. **Request-Scoped ALS & RuntimeContext Wiring:** `POST /api/agent/stream` wraps execution in `runWithEphemeralVaultScope` (`../../src/lib/vault/ephemeral-memory-map.ts`) and passes the shared `CloudPostgresWorkspaceProvider` instance (initialized with `workspaceId`, `ephemeralVaultPayloads`, and `liveDocumentSnapshots`) into `AgentRuntimeContext`. Upon normal completion or error unwinding, `runWithEphemeralVaultScope`'s `finally` block invokes `zeroOutEphemeralVaultMemory()` (`buffer.fill(0)` + `map.clear()`).
3. **Client Re-Encryption Commit Handshake (`vault_file_commit_required`):** Whenever `ledger_commit_node` or `workspace_mutator_node` produces an updated payload for an encrypted file in `semi_auto` or `full_auto` mode, the server emits the `AgentStreamVaultFileCommitRequiredEvent` SSE frame (`../../src/lib/ai/stream-handler.ts` and `AgentStreamEvent` union in `../../src/core/agent/engine/runner.ts`):
   ```typescript
   export interface AgentStreamVaultFileCommitRequiredEvent {
     readonly type: "vault_file_commit_required";
     readonly fileId: string;
     readonly relativePath: string;
     /**
      * Full merged document text, or compact `v2.1.0` `JSON.stringify(doc)`
      * (without `null, 2` indentation or legacy `decisions` mirror) when
      * committing encrypted `decisions.ledger.json` (Planned / New).
      */
     readonly mergedContent: string;
     /** Server-observed OCC tokens for closed encrypted files & encrypted ledger commits (Planned / New). */
     readonly expectedVersion?: number;
     readonly expectedEtag?: string;
   }
   ```
   `useAIStream` receives the frame, binds the active stream `turnId` and local `baseVersion ?? frame.expectedVersion` (falling back to server-supplied OCC tokens for closed encrypted files or encrypted `decisions.ledger.json` uncached in IndexedDB), records the pre-mutation `IDBOperation` snapshot ([`ADR-015`](../architecture/adrs/adr_015_two_tier_workspace_undo_and_turn_rollback.md)), encrypts `mergedContent` via `SyncCryptoGateway`, and pushes the encrypted envelope via Hono RPC.
4. **Opaque `vault_ref://` State Boundary vs. `2,400`-Char Just-in-Time Prompt Dereference *(Planned / New — `ADR-019`)*:**
   - For encrypted files, `readSectionByHeading` and `searchLexicalWithASTBreadcrumb` store decoded section text as `Uint8Array` buffers in `EphemeralVaultMemoryMap` (`storeEphemeralVaultSection`) and emit only the canonical pointer `vault_ref://${fileId}#${headingSlug}`.
   - **Zero-Plaintext State Invariant:** Decrypted vault plaintext MUST NEVER be written into `AgentGraphState` or `SearchReportEvidence.textExcerpt` (`../../src/core/agent/reducers.ts`). For encrypted sections, `SearchReportEvidence.textExcerpt` and `SearchReportEvidence.vaultRef` retain only the opaque `vault_ref://${fileId}#${headingSlug}` pointer, while unencrypted plaintext sections apply the `2,400`-character truncation budget directly to `SearchReportEvidence.textExcerpt`.
   - **Just-in-Time Prompt-Only Dereference vs. Full-Document Merge:** Downstream prompt compilers (including `Node 5` grounding and `Node 2` lazy drift adjudication in [`SRS-05`](./srs_05_htms_truth_maintenance_nogoods_and_drift_guard.md)) dereference `vault_ref://` pointers transiently in RAM via `resolveVaultRefJustInTime(..., { maxChars: 2400 })` (`../../src/lib/vault/ephemeral-memory-map.ts`), truncating prompt-dereferenced vault section text to at most **`2,400` characters** per section without writing the dereferenced string back into `AgentGraphState`. By contrast, `mergeSectionThreeWay` dereferences full un-truncated `baseSectionContent` and `liveDocumentContent` in RAM (`maxChars` omitted) so encrypted files $> 2,400$ chars are never truncated during Diff3 merges.
5. **Pre-Checkpoint Vault Plaintext Redaction & Fail-Closed Leak Barrier (`REQ-ZK-05`) *(Planned / New — ADR-009, `ADR-018`)*:**
   - `redactVaultPlaintextsForState` (`../../src/lib/vault/ephemeral-memory-map.ts`) *(Planned / New)* deterministically strips or replaces any active ephemeral vault plaintext substrings (`>= 4` characters retrieved via `getActiveEphemeralVaultPlaintexts()`) from state-persisted narrative and constraint fields—specifically `selectionRationale` (`DecisionGraphNode`), `conflictPrinciple` and `rationale` (`ScopedSemanticNogood`), and `activeNogoodPrinciples`—before those values are merged into `AgentGraphState` or persisted into `decisions.ledger.json`.
   - `assertNoVaultPlaintextLeak` (`../../src/core/agent/checkpoint-serializer.ts`) remains the fail-closed final barrier executed inside `encryptAgentGraphState` prior to `v: 2` `gzip` compression *(Planned / New)* and `AES-256-GCM` encryption ([`ADR-009`](../architecture/adrs/adr_009_native_graph_orchestration_engine.md)), throwing `CheckpointVaultLeakError` (`code = "VAULT_PLAINTEXT_LEAK_DETECTED"`) if any active vault plaintext (`>= 4` characters, raw, trimmed, or JSON-escaped) appears outside `vault_ref://` pointers.

## 5. Brand-Agnostic Domain Prefix Standardization (`REQ-PREFIX-01 .. 03`)

To decouple cryptographic, storage, and cross-tab channels permanently from legacy or changing product names:

| Module Path                                            | Legacy Prefix / Key                                   | Canonical Brand-Agnostic Value                                                                                                                 | Backward-Compatibility Rule                                                                                                                                        |
| :----------------------------------------------------- | :---------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `../../src/lib/crypto/aad.ts`                          | `AAD_VERSION_V1 = 'lugx:v1'`                          | `AAD_VERSION_V1 = 'zk:v1'` (`zk:v1:pass:<userId>`, `zk:v1:recovery:<userId>`, `zk:v1:device:<userId>:<epoch>`, `zk:v1:file:<userId>:<fileId>`) | **Clean-Cut Purge (Pre-Production):** `AAD.legacy` is removed completely; `zk:v1:*` is enforced exclusively with zero legacy `lugx:v1:*` decryption fallback.                                       |
| `../../src/lib/sync/session-key-store.ts`              | `SESSION_STORAGE_VAULT_KEY = 'lugx_vault_session_v1'` | `SESSION_STORAGE_VAULT_KEY = 'vault_session_v1'`                                                                                               | **Clean-Cut Purge (Pre-Production):** Uses `'vault_session_v1'` exclusively without legacy key probes.                                                            |
| `../../src/lib/sync/cross-tab-sync.ts` & `tab-sync.ts` | `lugx_sync_${userId}`                                 | `workspace_sync_${userId}`                                                                                                                     | All active tabs within the SPA build share `workspace_sync_${userId}` (noting accepted debt [`TD-18`](../TECHNICAL_DEBT_REGISTER.md) `'textai_cross_tab_sync'` ambient fallback for vault modals and `useEditorConflict` when `activeSyncUserId` is unset). |

## 6. Verification & Acceptance Criteria

1. **Isolation, Lifecycle & `ownBodyHash` Tests (`../../src/test/workspace/`):**
   - Verify creating two workspaces with identical root filenames (`architecture.md`) succeeds without index collision, while duplicate filenames in the same `(workspaceId, parentFolderId)` fail with `409 Conflict` (`multi-workspace-isolation.test.ts` / `multi-workspace-isolation.live.test.ts`).
   - Verify `CloudPostgresWorkspaceProvider` reads and updates closed files in `workspaceId` and throws `CrossWorkspaceAccessForbiddenError (403)` when queried with a `fileId` from another workspace (`cloud-provider-and-vault.test.ts`).
   - **`SectionReadResult.ownBodyHash` Assertions (`ast-heading-slicer.test.ts`, `cloud-provider-and-vault.test.ts`, `own-body-hash-and-ledger-occ.test.ts`):**
     - Assert `readSectionByHeading` returns `sectionHash` (`64`-char lowercase hex full-subtree SHA-256) alongside `ownBodyHash` (`32`-char / `128-bit` lowercase hex prefix computed strictly up to the first subsequent heading of any level).
     - Assert editing a nested `H3`/`H4` child subsection mutates the parent `H1`/`H2` `sectionHash` while keeping the parent `H1`/`H2` `ownBodyHash` strictly unchanged.
2. **Decision Ledger `v2.1.0` Compaction & Atomic SQL `OCC` Tests (`../../src/test/workspace/own-body-hash-and-ledger-occ.test.ts`, `multi-workspace-isolation.live.test.ts`):**
   - **Read & `v2.0.0 -> v2.1.0` Normalization (`cloud-provider-and-vault.test.ts`):** Assert `readDecisionLedger()` returns `{ document, version, etag }` (`{ version: 0, etag: "" }` when absent) and normalizes legacy `v2.0.0` payloads containing `decisions` maps via `normalizeProviderLedgerToV2` without data loss.
   - **Compact `v2.1.0` Serialization (`cloud-provider-and-vault.test.ts`):** Assert `writeDecisionLedger` persists `schemaVersion === "2.1.0"` as compact single-line JSON (`JSON.stringify(doc)` without `null, 2` indentation) and omits the legacy `decisions` mirror key (`!("decisions" in parsed)`).
   - **Atomic SQL `OCC` Race Safety (`cloud-provider-and-vault.test.ts`, `multi-workspace-isolation.live.test.ts`):** Assert `writeDecisionLedger` executes conditional `WHERE id = ... AND workspace_id = ... AND user_id = ... AND version = expectedVersion AND deleted_at IS NULL` with `.returning({ id: schema.files.id })`; simulate two concurrent writers holding the same `(version, etag)` token and verify exactly one write succeeds (`version + 1`) while the second observes `0` returned rows and throws `DecisionLedgerConflictError` (`409 DECISION_LEDGER_CONFLICT`).
3. **Encryption Invariant & `vault_ref://` Leak Prevention Tests (`../../src/test/vault/`):**
   - Verify that inside an encrypted workspace (`workspace.isEncrypted === true`), `createWorkspaceFile` and `decisions.ledger.json` are strictly encrypted, plaintext writes fail with `400 WORKSPACE_ENCRYPTION_REQUIRED`, and decrypting a single file requires confirming full-workspace decryption (`workspace-decryption-warning.test.tsx`, `vault-sync-ai-gate.test.ts`).
   - Verify `AAD` enforces `zk:v1:*` exclusively across all encryption/decryption paths and that `AAD.legacy` (`lugx:v1:*` fallback) is completely purged (`vault-crypto.test.ts`).
   - **`vault_ref://` Boundary, `2,400`-Char Prompt Dereference & Pre-Checkpoint Redaction *(Planned / New)* (`ephemeral-memory-map.test.ts`, `cloud-provider-and-vault.test.ts`, `../../src/test/agent/checkpoint-serializer.test.ts`):**
     - Assert encrypted `readSectionByHeading` and `searchLexicalWithASTBreadcrumb` populate only `vault_ref://${fileId}#${headingSlug}` in `SectionReadResult.contentOrVaultRef` and `SearchReportEvidence.textExcerpt` (zero decrypted plaintext in `AgentGraphState`), while just-in-time prompt dereference via `resolveVaultRefJustInTime` resolves up to `2,400` characters transiently in RAM and zeroes all `Uint8Array` buffers (`buffer.fill(0)`) on `runWithEphemeralVaultScope` exit.
     - Assert `redactVaultPlaintextsForState` strips active ephemeral vault plaintexts (`>= 4` chars) from `selectionRationale`, `conflictPrinciple`, `rationale`, and `activeNogoodPrinciples` so `encryptAgentGraphState` succeeds cleanly, while any unredacted active vault plaintext (`>= 4` chars, raw or JSON-escaped) reaching `assertNoVaultPlaintextLeak` throws `CheckpointVaultLeakError` (`VAULT_PLAINTEXT_LEAK_DETECTED`).
