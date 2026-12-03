# Editor, Auto-Save & Sync Orchestration Architecture

**Phase ID:** Phase 9 / Gate G9
**Status:** CLOSED · Amended in v1.5.0 with the Local-First Reconciliation policy
(Section 6a) and the AI streaming programmatic-transaction guard (Section 6b);
amended post-Phase-11 with the Hydration Lifecycle, the closed cold-start
decision matrix and the offline-first contract (Sections 6a2 / 6c);
amended in Markdown Migration Phase 2 & 3 with the standalone MarkdownEditor
and engine-agnostic `EditorAdapter` contract;
amended in Vault Phase 3 with Zero-Knowledge Vault gating (`vault_locked`),
pre-save Web Worker envelope encryption, and offline-first dynamic file conversion (Section 6e);
amended in Phase 17 (v1.45.0) with decoupled standalone `useEditorAutosave` hook (`src/hooks/use-editor-autosave.ts`), AI write-lock suspension/resumption gate, and React 19 ref discipline;
amended in Phase 18 with decoupled standalone `useEditorConflict` hook (`src/hooks/use-editor-conflict.ts`), cross-tab lifecycle synchronization, 412 conflict isolation, and in-flight snapshot concurrent edit protection (Section 4);
amended in v0.20.5 (`ELIXENT-SRS-LOCAL-FIRST-SYNC-v2.0`) with Local-First Cookie Identity Verification (0ms cold start, Better Auth seam), `initialBaselinePersistedRef` baseline synchronization, and Conditional React State Flushing on Server Conflict (412) and Server Fetch (reconnection pull, page reload / Step 2 fetch) (Sections 3.3, 6c, 6d);
amended in Phase 5 (`v0.28.0`, `ADR-015` / `SRS-03`) with `WorkspaceTabsProvider` integration (`openTab`, `updateTabState`, `registerSaveFlushHandler`, `registerDiscardFlushHandler`), `hydrateGhostHunksForFile`, and `INV-UNDO-SYNC` turn/session rollback resync (`handleRevertTurn`, `handleRevertSession` cancelling pending autosave timers, pushing restored content via `adapter.setValue(..., "rollback")`, and clearing dirty/ghost state);
amended in `v0.36.1` with per-`fileId` `saveLocal` promise serialization (`saveLocalChainByFileIdRef` in `src/hooks/use-sync.ts`), `persistClean` dirty/file-switch guards + `hydration` dependency on the Initial Baseline Persistence effect and `!isBlockedByConflict()` suppression in `onBeforePullConflictCheck` (`src/hooks/use-editor-orchestrator.ts`), `isConflictHandlingRef` re-entrancy locking in `useEditorConflict` (`handleSyncConflict` / `isBlockedByConflict()`), and `data-sync-ready` + hydrating `pointer-events-none` readiness gating in `src/client/routes/editor-page.tsx`.
**Authoritative Modules:** `src/hooks/use-editor-orchestrator.ts`, `src/hooks/use-editor-autosave.ts`, `src/hooks/use-editor-conflict.ts`, `src/lib/auth/client-identity.ts`
**Consuming Page:** `src/client/routes/editor-page.tsx`

---

## 1. Executive Summary & Objective

In multi-channel editing environments (combining human typing, AI streaming generation, background offline/online synchronization, and cross-tab broadcasts), uncoordinated write operations cause race conditions, version overwrites, ghost preview corruptions, and invalid precondition states.

Phase 9 unifies all manual editing, AI streaming and atomic commit, auto-save debounce timers, IndexedDB caching, and conflict resolution into a single centralized **Editor Write & Sync Controller** (`useEditorOrchestrator`), establishing strict state isolation and write gating.

---

## 2. Seven Separated State Slices

The orchestrator decomposes page state into 7 isolated, deterministic state slices:

| State Slice | Responsibilities & Invariants |
| :--- | :--- |
| **1. Document State** | Document content (`MarkdownSource` - normalized UTF-8 Markdown text) and document title. Protected against silent race overwrites. |
| **2. Preview State** | Ephemeral AI streaming preview buffer, operation type, active tokens, and finite session status (`idle`, `reserving`, `reserved`, `streaming`, `preview_ready`, `committing`, `committed`, `aborted`, `failed`, `conflict`). |
| **3. Dirty State** | Boolean flag tracking unsaved local changes, timestamp of last successful save, and active saving indicators. Formally isolated in Phase 17 into the dedicated `useEditorAutosave` hook (`autosave.isDirty`, `autosave.markClean()`, `autosave.markDirty()`). |
| **4. Server Version** | Authoritative server version number and ETag precondition anchor received from PostgreSQL. |
| **5. Conflict State** | Active `SyncConflict` descriptor, modal visibility toggle, resolution strategy payload, and in-flight resolution locks. Formally isolated in Phase 18 into the dedicated `useEditorConflict` hook (`conflict.activeConflict`, `conflict.isConflictDialogOpen`, `conflict.isResolvingConflict`, `conflict.isBlockedByConflict()`). |
| **6. Write State** | Mutex controller tracking the active writing channel (`idle`, `saving`, `ai_committing`, `resolving_conflict`, `syncing`, `stopped`). Write gating is coordinated with `useEditorAutosave` (`isWriteLocked`) and `useEditorConflict` (`isBlockedByConflict()`). |
| **7. Hydration State** | Initial-load lifecycle for the mounted file (`hydrating`, `ready`, `vault_locked`, `fatal`). While not `ready` the editor surface is frozen (`adapter.setEditable(false)`) and every autosave/input gate short-circuits — writing before the load pipeline settles is structurally impossible. When encountering an encrypted file without the Master Key present in memory, hydration settles on `vault_locked` to suspend painting and prompt the user for vault authentication. |

---

## 3. Decoupled AutoSave Architecture (`useEditorAutosave`)

In Phase 17 (v1.45.0), the monolithic debounce timers, dirty tracking, and write-lock suspension logic were decomposed from `useEditorOrchestrator` into a dedicated, engine-agnostic hook: `useEditorAutosave` (`src/hooks/use-editor-autosave.ts`).

### 3.1 Hook Interface Contracts

```typescript
export interface UseEditorAutosaveOptions {
  fileId: string;
  debounceMs?: number;
  isWriteLocked: boolean;
  isBlocked: () => boolean;
  persist: (content: string, targetFileId: string) => Promise<void>;
  flushOnUnmount: (content: string, targetFileId: string) => void;
  getContent: () => string | null;
  onUserEdit?: (content: string) => void;
}

export interface UseEditorAutosaveReturn {
  isDirty: boolean;
  canAutoSave: () => boolean;
  handleEditorChange: (content: string) => void;
  cancelAutosave: () => void;
  markClean: () => void;
  markDirty: () => void;
}
```

### 3.2 Autosave Lifecycle, Coalescing & Suspension Gate

```mermaid
flowchart TD
    UserEdit["User Keystroke / handleEditorChange"] --> MarkDirty["Mark Dirty (isDirty = true)"]
    MarkDirty --> OnUserEdit["onUserEdit Callback (Ghost Range Check)"]
    OnUserEdit --> ResetTimer["Clear Active Timer & Set Debounce Timeout"]
    
    ResetTimer --> TimerFires{"Debounce Timeout Expires"}
    
    TimerFires --> TargetMatch{"targetFileId Matches fileId?"}
    TargetMatch -- No --> DropStale["Drop Stale Save Event"]
    TargetMatch -- Yes --> GateCheck{"canAutoSave() Check"}
    
    GateCheck -- "!isWriteLocked && !isBlocked()" --> Persist["Invoke persist(content, fileId)"]
    GateCheck -- "isWriteLocked || isBlocked()" --> Withhold["Withhold Persistence (Stay Dirty)"]
    
    Withhold --> LockRelease{"Write Lock Released?"}
    LockRelease -- "Yes (isDirty == true)" --> Requeue["Re-trigger Debounced Save"]
    LockRelease -- No --> Withhold
    
    UnmountTrigger["Component Unmount / fileId Change"] --> UnmountCancel["cancelAutosave()"]
    UnmountCancel --> DirtyCheck{"isDirtyRef.current == true?"}
    DirtyCheck -- Yes --> Flush["flushOnUnmount(content, fileId)"]
    DirtyCheck -- No --> ExitClean["Exit Cleanly"]
```

### 3.3 Core Autosave Invariants

1. **Debounce Coalescing:** Successive keystrokes reset `timerRef.current = setTimeout(..., debounceMs)` (default: `EDITOR_AUTOSAVE_DEBOUNCE_MS = 1000ms`), coalescing bursts of edits into a single persistence call with the latest document content.
2. **AI Write-Lock Suspension & Resumption:**
   - While `isWriteLocked` is active (`isLoading`, `isStreaming`, `isCommitting`, `reserved`, `preview_ready`), autosave timers are suppressed and writes are withheld.
   - When the write lock releases, a reactive effect checks `isDirtyRef.current`: if unsaved edits remain and the editor is unblocked, it schedules a debounced write to automatically sync pending changes.
3. **Cancellation & Identity Isolation:**
   - Switching `fileId` immediately clears pending timers (`cancelAutosave()`), preventing pending edits on file A from clobbering file B.
   - Inside timer callbacks, `targetFileId === currentFileId` is verified before invoking `persist()`.
4. **React 19 Ref Discipline:**
   - Options and callback references are mirrored into `optsRef.current` strictly inside `useLayoutEffect`, eliminating render-phase ref reads/writes.
5. **Fail-Closed Unmount Flush Protection (LUGX-004):**
   - On component unmount, `flushOnUnmount` is executed if `isDirtyRef.current` is true.
   - The orchestrator validates encryption state before writing: if the file is encrypted and the vault is locked (`!sessionKeyStore.hasMasterKey()`), unmount flush is skipped to guarantee that plaintext is never persisted with an encrypted tag to local storage.
   - If the vault is unlocked, the payload is symmetrically encrypted via `SyncCryptoGateway.encryptOutbound` before persisting to IndexedDB with `isDirty: true`.
6. **Page Reload & Tab Close Flush Protection (`pagehide` / `beforeunload`):**
   - Attached `pagehide` and `beforeunload` lifecycle listeners inside `useEditorAutosave` trigger `flushDirtyEdits()` whenever `isDirtyRef.current` is true.
   - User keystrokes buffered in the `1,000ms` debounce window are immediately flushed into `IndexedDB` before page refresh or browser close, eradicating in-flight data loss on hard reloads.

### 3.4 Architectural Decisions & Trade-offs

#### Decision: Injected Pure Callbacks vs Global Store Coupling for Autosave

- **Context:** Decoupling autosave from `useEditorOrchestrator` required deciding how the hook interacts with persistence, editor adapters, and lock states.
- **Chosen Architecture:** Pure callback injection (`persist`, `flushOnUnmount`, `getContent`, `isBlocked`, `onUserEdit`) via options object, keeping `useEditorAutosave` completely headless and zero-dependency.
- **Rejected Alternatives:**
  - Coupling to Zustand / Redux global store.
  - Passing raw `EditorAdapter` or `SyncManager` instances directly into the autosave hook.
- **Trade-off Analysis:**
  | Evaluation Criteria | Chosen Solution (Injected Callbacks) | Alternative (Global Store / Engine Coupling) |
  | :--- | :--- | :--- |
  | Implementation Complexity | Low / Deterministic | High |
  | Testability & Isolation | Complete: tests run with simple `vi.fn()` callbacks in pure jsdom | Low: requires mocking full store/sync engine |
  | Framework Agnosticism | High: hook only coordinates timers and boolean gates | Low: tightly coupled to state library |
  | Ref Synchronization | Requires `useLayoutEffect` to keep callback refs synchronized | Implicitly handled by reactive store subscriptions |

- **Migration Trigger (When to Switch):**
  Migrate to an event-driven store or worker-offloaded state queue only if editor state must be shared across multi-window popouts or if autosave state requires cross-tab distributed locking independent of the editor component tree.

---

## 4. Decoupled Cross-Tab Conflict & Reconciliation Architecture (`useEditorConflict`)

In Phase 18, conflict detection, three-way resolution submission, HTTP 412 precondition handling, and cross-tab lifecycle event synchronization were extracted from `useEditorOrchestrator` into a dedicated, engine-agnostic hook: `useEditorConflict` (`src/hooks/use-editor-conflict.ts`).

### 4.1 Interface Contracts

```typescript
export interface RemoteUpdatePayload {
    fileId: string;
    content: string;
    etag: string;
    version: number;
    title?: string;
    parentFolderId?: string | null;
    updatedAt: string;
    isEncrypted?: boolean;
    isVaultLocked?: boolean;
    encryptionMetadata?: FileEncryptionMetadata | null;
}

export interface ServerVersionPayload {
    version?: number | null;
    etag?: string | null;
    updatedAt?: string;
    content?: string | null;
    isEncrypted?: boolean | null;
    encryptionMetadata?: FileEncryptionMetadata | null;
}

export interface UseEditorConflictOptions {
    fileId: string;
    userId: string | null;

    // Document state
    getTitle: () => string;
    setTitle: (title: string) => void;

    // Version & ETag anchors
    getVersion: () => number;
    setVersion: (version: number) => void;
    getEtag: () => string | null;
    setEtag: (etag: string | null) => void;
    markServerPersisted?: (updatedAt?: string | Date | null) => void;

    // Content & Adapter
    getEditorContent: () => string;
    setEditorContent: (content: string) => void;
    getAdapter: () => EditorAdapter | null;
    isProgrammaticUpdate: () => boolean;
    setProgrammaticUpdate: (val: boolean) => void;
    incrementEditorGeneration: () => void;

    // Dirty & Autosave state
    isDirty: () => boolean;
    markClean: () => void;
    markDirty: () => void;
    cancelAutosave: () => void;

    // AI & Hydration gates
    isAIActive: () => boolean;
    isHydrated: () => boolean;
    setHydration?: (val: "hydrating" | "ready" | "fatal" | "vault_locked") => void;
    setPendingRemoteUpdate?: (payload: RemoteUpdatePayload | null) => void;
    setPendingEncryptedPayload?: (payload: {
        content: string;
        metadata: FileEncryptionMetadata | null;
        title: string;
        version: number;
        etag: string | null;
    } | null) => void;

    // Encryption & Vault
    isEncrypted: () => boolean;
    setIsEncrypted: (val: boolean) => void;
    getEncryptionMetadata: () => FileEncryptionMetadata | null;
    setEncryptionMetadata: (meta: FileEncryptionMetadata | null) => void;
    setIsVaultLocked: (val: boolean) => void;
    setIsUnlockModalOpen: (val: boolean) => void;
    handleVaultUnlocked?: () => Promise<void>;

    // Storage / Sync
    saveLocal: (payload: {
        id: string;
        content: string;
        title?: string;
        version: number;
        etag: string;
        isEncrypted: boolean;
        encryptionMetadata?: FileEncryptionMetadata | null;
        isDirty: boolean;
    }) => Promise<void>;
    loadLocal: (fileId: string) => Promise<IDBFile | null>;
    isSyncInitialized: () => boolean;

    // UI feedback & navigation
    setError: (error: string | null) => void;
    onNavigate?: (path: string) => void;

    // User derivation / AAD
    resolveEffectiveUserId?: () => Promise<string>;
}

export interface UseEditorConflictReturn {
    activeConflict: SyncConflict | null;
    isConflictDialogOpen: boolean;
    setIsConflictDialogOpen: (open: boolean) => void;
    isResolvingConflict: boolean;
    handleResolveConflict: (resolution: ConflictResolutionPayload) => Promise<void>;
    handleSyncConflict: (conflict: SyncConflict) => Promise<"local" | "server" | "merge">;
    handleRemoteUpdate: (event: RemoteUpdatePayload) => Promise<void>;
    handle412Conflict: (
        serverVersion: ServerVersionPayload,
        localContent: string,
        payloadToSend?: { contentToSend?: string; metaToSend?: FileEncryptionMetadata | null }
    ) => Promise<void>;
    isBlockedByConflict: () => boolean;
}
```

### 4.2 Cross-Tab & 412 Conflict Lifecycle Flow

```mermaid
flowchart TD
    Trigger["Server Response / Broadcast Event"] --> Branch{"Event / Response Type"}
    
    %% 412 Precondition Flow
    Branch -- "HTTP 412 Precondition Failed" --> H412["handle412Conflict()"]
    H412 --> DecryptCheck{"File Encrypted?"}
    DecryptCheck -- Yes --> DecryptServer["Decrypt Inbound Server Ciphertext<br/>SyncCryptoGateway.decryptInbound()"]
    DecryptCheck -- No --> CompareMarkdown
    DecryptServer --> CompareMarkdown{"False Conflict Check<br/>normalizeMarkdownSource() equality"}
    
    CompareMarkdown -- "Identical Content / ETag" --> AutoAdopt["Auto-Adopt Server Version & ETag<br/>Save Clean IDB & markClean()"]
    CompareMarkdown -- "Divergent Content" --> AutoMergeCheck{"Base Snapshot Present?<br/>attemptThreeWayMerge()"}
    
    AutoMergeCheck -- "Clean Merge (status === 'merged_clean')" --> AutoCommitMerged["Commit Merged to IDB & Server (LUGX-054)<br/>expectedVersion: serverVersion.version<br/>Update Adapter & Broadcast file_saved"]
    AutoMergeCheck -- "Overlapping Conflict / No Base" --> QuarantineConflict["Instantiate SyncConflict<br/>activeConflict = conflict<br/>isConflictDialogOpen = true"]
    QuarantineConflict --> BlockGate["isBlockedByConflict() = true<br/>Suspend Autosave & Server Writes"]
    
    %% Conflict Resolution Flow
    BlockGate --> UserResolves["User Submits Resolution Strategy<br/>handleResolveConflict(payload)"]
    UserResolves --> SnapshotCapture["Capture startSnapshot in Editor<br/>(Pre-flight baseline)"]
    SnapshotCapture --> EncryptOutbound{"Encrypted File?"}
    EncryptOutbound -- Yes --> ReEncrypt["Re-encrypt Outbound Plaintext<br/>SyncCryptoGateway.encryptOutbound()"]
    EncryptOutbound -- No --> ServerCommit
    ReEncrypt --> ServerCommit["Authoritative Save via Hono RPC<br/>expectedVersion: serverVersion.version"]
    
    ServerCommit --> CommitSuccess{"Save Succeeded?"}
    CommitSuccess -- "No / Repeat 412" --> RollbackSafe["Preserve Editor Live Edits (LUGX-013)<br/>Update SyncConflict & Surface Error"]
    CommitSuccess -- "Yes" --> ConcurrentCheck{"Live Content Changed?<br/>normalizeMarkdownSource(liveNow) == startSnapshot (LUGX-010)"}
    
    ConcurrentCheck -- "No (Clean Resolution)" --> ApplyClean["Set Editor Content to Resolved<br/>Save Local Clean IDB<br/>markClean() & cancelAutosave()"]
    ConcurrentCheck -- "Yes (Concurrent Typing)" --> PreserveEdits["Preserve Live Edits in Editor<br/>Save Local IDB with isDirty = true<br/>markDirty() for Subsequent Autosave"]
    
    ApplyClean --> BroadcastResolved["Broadcast conflict_resolved<br/>Close Dialog & Clear activeConflict"]
    PreserveEdits --> BroadcastResolved
    
    %% Cross-Tab Sync Branch
    Branch -- "Cross-Tab Event (BroadcastChannel)" --> TabEvent{"Event Type"}
    
    TabEvent -- "file_saved" --> SyncDirtyCheck{"Local Tab Dirty? (LUGX-020)<br/>isDirty() || localFile.isDirty"}
    SyncDirtyCheck -- "Clean" --> AdoptRemoteTab["Atomically Adopt Server Version & Content<br/>Update Adapter & markClean()"]
    SyncDirtyCheck -- "Dirty" --> RetainAnchors["Retain Local expectedVersion Anchors<br/>Enforce Optimistic Lock on Next Save"]
    
    TabEvent -- "vault_locked" --> PreLockFlush{"Local Tab Dirty? (LUGX-049)"}
    PreLockFlush -- "Yes & Master Key Present" --> FlushIDB["Flush Encrypted Content to IDB<br/>isDirty = true"]
    PreLockFlush -- "Yes & Master Key Missing" --> RefuseFlush["Skip Flush (LUGX-004)<br/>Retain Edits in Ephemeral Memory"]
    PreLockFlush -- "No" --> LockTeardown
    FlushIDB --> LockTeardown["cancelAutosave()<br/>sessionKeyStore.lock(false)<br/>Freeze Editor (setEditable: false)"]
    RefuseFlush --> LockTeardown
    
    TabEvent -- "file_encrypted / file_decrypted" --> EncryptToggle["Update Encryption Metadata & Anchors<br/>Preserve Dirty State if isDirty (LUGX-051)"]
```

### 4.3 Core Invariants

1. **LUGX-010 (In-Flight Snapshot Detection & Concurrent Edit Preservation):**
   - Before dispatching asynchronous network calls in `handleResolveConflict`, the hook records `startSnapshot` from the active editor adapter.
   - Upon network resolution settlement, the hook inspects live editor content (`liveNow`):
     ```typescript
     const noConcurrentEdits = normalizeMarkdownSource(liveNow) === normalizeMarkdownSource(startSnapshot);
     ```
   - If user edits occurred while the resolution request was in flight, the live edits are strictly preserved in the editor surface and memory reference, and the document is flagged `markDirty()`. The updated server version is adopted as the new base, enabling the next autosave debounce cycle to push concurrent edits smoothly without data loss.

2. **LUGX-013 (Non-Destructive CAS Preservation):**
   - On HTTP 412 conflict, repeated conflict, resolution failure, or network exceptions, `useEditorConflict` never overwrites editor content with stale remote snapshots or fallback states.
   - In-flight user edits remain active in CodeMirror 6, and errors are surfaced non-destructively through UI alerts.

3. **LUGX-020 (Synchronous Dirty Read on `file_saved`):**
   - When sibling tabs broadcast `file_saved`, the hook inspects dirty state via synchronous getters (`optsRef.current.isDirty()`, local IDB record, active conflict) rather than waiting for asynchronous React state flushes.
   - If clean, the tab atomically adopts the new version, ETag, and decrypted content.
   - If dirty, the tab retains its existing `expectedVersion` anchors, guaranteeing an optimistic concurrency conflict (HTTP 412) on subsequent local saves rather than silently overwriting sibling changes.

4. **LUGX-049 (Pre-Lock IDB Flush on `vault_locked`):**
   - Upon receiving a cross-tab `vault_locked` broadcast while the local tab is dirty, `useEditorConflict` flushes dirty content to IndexedDB *before* cancelling autosave and purging volatile RAM keys.
   - If the Master Key is missing from memory, the flush is skipped to prevent writing unencrypted plaintext under an encrypted flag (enforcing LUGX-004 fail-closed protection). Edits are safely retained in ephemeral editor memory until unlocked.

5. **LUGX-051 (Preserve Dirty Edits on Cross-Tab Toggle):**
   - Cross-tab `file_encrypted` and `file_decrypted` broadcasts synchronize metadata, version, and ETag anchors.
   - The hook invokes `markClean()` *only* if `!optsRef.current.isDirty()`. If unsaved edits exist, dirty state is preserved, ensuring local edits are not dropped.

6. **LUGX-053 (`normalizeMarkdownSource` Equality):**
   - False-conflict detection in `handleSyncConflict`, false-conflict suppression in `handle412Conflict`, and in-flight snapshot comparison in `handleResolveConflict` all use `normalizeMarkdownSource`.
   - Normalizes CRLF/LF line endings and trailing whitespace, preventing false conflicts caused by serialization artifacts.

7. **LUGX-054 (Silent Automated 3-Way Merge on Non-Overlapping 412):**
   - When encountering HTTP 412 and a valid `baseSnapshot` is present, `useEditorConflict` executes `conflictResolver.attemptThreeWayMerge()`.
   - If mutations between local and server do not overlap (`status === 'merged_clean'`), the merged content is automatically re-encrypted (if encrypted), saved to the server with `expectedVersion: serverVersion.version`, committed to IndexedDB, and applied to the editor without opening `ConflictDialog` or interrupting offline workflows.

8. **Storage-First Sequential Cross-Tab Broadcast Invariant:**
   - In `useEditorOrchestrator`, `await syncHook.saveLocal()` must settle in IndexedDB before emitting `broadcastCrossTabEvent('file_saved')`.
   - Guarantees that sibling tabs receiving the notification always read fully committed, up-to-date document state from disk, eliminating asynchronous race conditions where tabs read stale content.

9. **Re-Entrant Conflict Handling Lock (`isConflictHandlingRef` · `v0.36.1`):**
   - `isBlockedByConflict()` returns `true` whenever `activeConflictRef.current !== null`, `isResolvingConflictRef.current`, or `isConflictHandlingRef.current` is active.
   - `handleSyncConflict` exits immediately with `"local"` if `isBlockedByConflict()` is already true, acquires `isConflictHandlingRef.current = true` across async `SyncCryptoGateway.decryptInbound` calls (resetting in `finally`), re-checks `activeConflictRef.current !== null || isResolvingConflictRef.current` post-decryption, and pairs with `!isBlockedByConflict()` checks inside `useEditorOrchestrator`'s `onBeforePullConflictCheck` deferred write timer.

### 4.4 Architectural Decisions & Trade-offs

#### Decision: In-Flight Snapshot Detection vs Post-Resolution Comparison

- **Context:** Detecting whether the user typed new content during the asynchronous server round-trip of conflict resolution.
- **Chosen Architecture:** Capturing `startSnapshot` prior to network invocation and comparing it against `liveNow` using `normalizeMarkdownSource` (LUGX-010).
- **Rejected Alternatives:**
  - Comparing `liveNow` against `resolution.content`: Erroneously classifies clean resolutions as dirty whenever the user selected "mine" or when merged content coincidentally matched previous text.
  - Freezing the editor during resolution: Degrades typing experience and interrupts flow on mobile or high-latency connections.
- **Trade-off Analysis:**
  | Evaluation Criteria | Chosen Solution (Pre-Flight Snapshot) | Alternative #1 (Compare to Resolution) | Alternative #2 (Freeze Editor) |
  | :--- | :--- | :--- | :--- |
  | **Detection Accuracy** | Deterministic: captures exact pre-call state | Flawed: false dirty states on "mine" strategy | High: zero concurrent edits possible |
  | **Typing Latency** | Zero: editor remains fully interactive | Zero: editor remains interactive | High: user typing is blocked during network round-trip |
  | **State Complexity** | Low: requires single local string capture | Low | Moderate: requires lock state management |

- **Migration Trigger (When to Switch):**
  Migrate to an operational transform or transactional edit buffer only if conflict resolution is offloaded to a background web worker thread with concurrent live cursor presence.

#### Decision: Ambient Broadcast Parity vs Fragmented User Scoping (TD-18 Debt)

- **Context:** Decoupling cross-tab synchronization in `useEditorConflict` while sibling components (`VaultUnlockModal`, `FileContextMenu`, `SessionKeyStore`) continue broadcasting on the ambient channel (`textai_cross_tab_sync`).
- **Chosen Architecture:** Retaining ambient broadcast parity (`textai_cross_tab_sync`) in `useEditorConflict` (via `broadcastCrossTabEvent` / `subscribeCrossTabSync`) until a holistic multi-tenant overhaul is executed repository-wide (recorded in TD-18).
- **Rejected Alternative:** Enforcing strict user-scoped channel (`workspace_sync_${userId}`) in `useEditorConflict` alone. This creates a fragmented split-brain architecture where vault lock/unlock events broadcast by modals fail to be received by the editor hook.
- **Trade-off Analysis:**
  | Evaluation Criteria | Chosen Solution (Ambient Parity) | Alternative (Fragmented User Scoping) |
  | :--- | :--- | :--- |
  | **Cross-Component Reliability** | High: 100% of modals and editor tabs receive vault lock/unlock events | Broken: split channels cause dropped vault lock and unlock events |
  | **Multi-Tenant Isolation** | Accepted Debt (TD-18): single-machine multi-account tab isolation deferred | Isolated in editor hook only, but broken everywhere else |
  | **Refactoring Blast Radius** | Isolated to hook extraction without cascading regressions across 15+ UI files | High: requires touching every modal, context menu, and worker simultaneously |

- **Migration Trigger (When to Switch):**
  Migrate all broadcast channels across the entire application to unified `workspace_sync_${userId}` channels in a dedicated multi-tenant hardening milestone.

---

## 5. AI Streaming Interaction & Atomic Undo Policies

### 5.1 Manual Edit During AI Streaming Policy

When the user types or modifies text while an AI stream or generation is active:
1. **Instant Abort:** The orchestrator detects manual changes via `handleEditorChange` and immediately aborts the active stream via `aiStream.stopStream()`.
2. **Quota Settlement (Explicit Settlement Policy):** Stopping an active generation is a *user decision*, so the active lease is settled server-side for consumed tokens via `StreamGovernor.settle` / `executeSettleOperation` (`stopStream` aborts immediately without client settlement calls) — it is NOT refunded as an unused hold. See [`ai-quota-reservation-lifecycle.md`](../ai/ai-quota-reservation-lifecycle.md) §4-D.
3. **Editor Generation Advance:** `editorGenerationRef` increments immediately, preventing any stale in-flight AI chunks or delayed commit responses from applying to the altered document.
4. **Debounced AutoSave:** The user's manual modification proceeds cleanly without silent corrupt merges.

### 5.2 Single-Action Atomic Undo (Ctrl+Z)

Local application of committed AI results executes as a single, indivisible transaction via the editor adapter:

```typescript
adapter.replaceRange(selectionStart, selectionEnd, previewText);
```

- **Invariant:** Pressing `Ctrl+Z` reverses the entire AI change back to the pre-operation document snapshot in one history step, rather than undoing individual streamed chunks.

---

## 6. Sibling Tab & Navigation Invariants

- **Clean Tab Sync:** Sibling tab save broadcasts (`file_saved`) advance the local `serverVersion` reference if the local document is clean (`isDirty: false`).
- **Dirty Tab Optimistic Lock:** If the local tab is dirty or has an active conflict, external version advances are suppressed, ensuring that subsequent local saves condition against the local base version and trigger a 412 Conflict modal instead of silently overwriting sibling changes.
- **Navigation Guard:** `window.onbeforeunload` triggers if `isDirty`, `isSaving`, `isCommitting`, **or an undecided AI preview is parked (`preview_ready`)** — abandoning an undecided preview silently consumes quota (Explicit Settlement Policy), so navigation must be acknowledged. A TRANSPORT failure during the initial load never freezes the editor (offline-first, Section 6c); only a server-ANSWERED missing-file response with no local snapshot and no eager edits is fatal.

---

## 6a. Initial Load & Local-First Reconciliation (v1.5.0 Amendment)

### 6a.1 Problem Statement

The initial load pipeline previously re-executed on **every render**: the inline
`onNavigate: (path) => router.push(path)` arrow produced a fresh dependency identity per
render cycle, and the effect dependencies included it. Each re-execution performed a full
`getFile()` round-trip and force-applied the server payload via `setContent()` whenever it
differed from the live document. While background sync was running, this visibly wiped
in-progress typing; the text reappeared only after the next sync cycle restored it.
Beyond the lifecycle bug, the decision rule itself was wrong: a raw content inequality
between editor Markdown and server Markdown cannot distinguish a legitimate remote advance from a
divergent history or from unsaved local work.

### 6a.2 Deterministic Decision Matrix (`src/lib/sync/reconciliation.ts`)

`classifyRemoteUpdate(params)` is a pure function over a **closed five-action matrix**.
The caller passes the REAL captured baseline — `localBaseline: LocalBaseline | null`
(last-synced `version` / `etag` / sanitized `content`) or `null` when no IndexedDB
snapshot exists (cold start). Fabricating a baseline is forbidden: a lost local record
must never masquerade as `v1/null` and poison the comparison. Freshness is decided by
the per-file MONOTONIC server version counter corroborated by an effective ETag change
(normalized weak validators `W/` and quotes stripped) — wall-clock timestamps play no
role.

| # | Action | Reason Code | Preconditions & Effect |
|---|--------|-------------|------------------------|
| 0a | `bootstrap_server` | `no_local_baseline_clean` | **Cold start, clean editor.** No baseline exists to reconcile against — the server document is the ONLY truth. Painted verbatim under the programmatic guard and persisted as a clean local baseline so the next open has a real ancestor. This closes the owner-reported defect where a locally-lost file sitting at server v1 stayed empty with a red save dot forever. |
| 0b | `adopt_metadata_keep_edits` | `no_local_baseline_eager` | **Cold start with eager in-flight edits** typed while the fetch was in flight: ONLY the version/ETag anchors are adopted; the user's unsaved text is sacred and kept dirty (never wiped, never persisted over). |
| A | `apply` (Fast-Forward) | `fast_forward_clean` | Baseline present, local **clean**, remote verified-newer: `remoteVersion > localVersion` AND effective ETags differ. Because a clean snapshot *is* the last-synced ancestor, any strictly newer revision is by construction built on top of it. Editor receives `setContent(sanitizedRemote)` under the programmatic guard; IndexedDB + anchors advance; `markServerPersisted(updatedAt)` turns the save dot green. |
| B | `adopt_metadata` | `identical_content_metadata_drift` | Contents byte-identical; only `version`/`etag` drifted. Anchors adopted silently; document and user untouched; save dot green (the server already persists this payload). |
| C | `keep_local` | `dirty_local_divergent` \| `remote_not_newer` | Dirty divergence over a superseded base, or the remote is not ahead of local (equal/regressed version, or version bumped without an ETag change). Local truth keeps rendering; anchors intentionally NOT advanced so the next optimistic write surfaces a genuine `412 Precondition Failed` routing into the explicit three-way conflict flow (`ConflictDialog`) instead of silent loss. |

### 6a.3 Invariants

1. **No silent overwrite of unsaved work.** Dirty local state can never be replaced by a
   remote payload through this policy; divergence is escalated via optimistic locking.
2. **The baseline is never fabricated.** With no local snapshot the matrix routes to
   `bootstrap_server` / `adopt_metadata_keep_edits`; classification over invented anchors
   (v1/null) is structurally unreachable.
3. **ETag change is mandatory for advancement.** A version bump without an ETag mutation is
   treated as non-newer to guard against metadata-only churn.
4. **Programmatic containment.** Every `apply` writes through `isProgrammaticUpdateRef`,
   so the editor's `onChange` event never misclassifies the reconciliation write as a manual edit
   (no spurious autosave, no spurious generation bump).
5. **Single-flight per file identity.** The initial load pipeline is keyed on file identity
   via `loadedFileIdRef` with unmount cancellation guards (`cancelled = true`), ensuring
   seamless file switching without re-triggering redundant fetches or leaking post-unmount
   state updates.

### 6a.4 Reconciliation Flow

```mermaid
sequenceDiagram
    autonumber
    participant E as Editor (MarkdownEditor / EditorAdapter)
    participant O as Orchestrator
    participant R as classifyRemoteUpdate
    participant S as Server API
    participant I as IndexedDB

    O->>I: loadLocal(fileId) [instant paint; captures REAL baseline or null]
    O->>S: getFile(fileId) [background]
    S-->>O: { content, version, etag, updatedAt }
    O->>R: classify(baseline ?? null, isDirty, remoteState)
    alt baseline = null AND clean (cold start)
        R-->>O: no_local_baseline_clean
        O->>E: setValue(sanitizedRemote) [bootstrap_server]
        O->>I: saveLocal(isDirty: false) [clean ancestor persisted]
        Note over O: markServerPersisted -> save dot GREEN
    else baseline = null AND eager edits (cold start)
        R-->>O: no_local_baseline_eager
        Note over O: adopt anchors ONLY; eager text kept dirty
    else action = apply (clean + verified-newer)
        R-->>O: fast_forward_clean
        O->>E: setValue(sanitizedRemote) [programmatic guard]
        O->>I: saveLocal(isDirty: false)
        Note over O: anchors advanced; markServerPersisted
    else action = adopt_metadata (identical payload)
        R-->>O: identical_content_metadata_drift
        Note over O: adopt version/ETag anchors only; markServerPersisted
    else action = keep_local (dirty / not-newer)
        R-->>O: retain local truth
        Note over O: anchors unchanged; next write yields real 412 -> ConflictDialog
    end
```

### 6a.5 Verification

| Suite | Coverage |
|-------|----------|
| `src/test/sync/sync-reconciliation.test.ts` (10 tests) | Closed matrix incl. cold-start rows (`bootstrap_server`, `adopt_metadata_keep_edits`); fast-forward on clean+newer; metadata adoption on identical payloads (precedence over dirty); dirty-divergent retention; non-newer retention (equal version, regressed version, version-without-ETag); weak-validator normalization (`W/`, quotes) derived from the REAL baseline |
| `src/test/editor/editor-orchestration.integration.test.ts` (19 tests) | Orchestrator integration vs mocked `fileOps`: suspension gates, committing exclusivity, unload warnings (dirty / committing / parked preview), cold-start painting of a server-v1 file with a lost local snapshot, sync-before-write anchor ordering, atomic remote update reflection with post-update typing retention, sibling tab `vault_locked` propagation, and local auto-lock `debouncedAutoSave` cancellation |

---

## 6b. AI Streaming Programmatic Transaction Guard (v1.5.0 Amendment)

Every document mutation performed by `useAIStream` — the atomic AI commit transaction, the
conflict rollback (`setValue(originalMarkdown)`), and the exception rollback — is routed
through the new `UseAIStreamOptions.onProgrammaticTransaction` hook. The orchestrator
raises `isProgrammaticUpdateRef` around it, so the editor's update event can no longer
classify these writes as manual edits.

**Defect closed:** previously the post-commit transaction fired
`handleEditorChange`, marking the freshly committed document dirty and scheduling a
redundant debounced server write with a racing `expectedVersion` immediately after a
successful AI commit.

---

## 6c. Hydration Lifecycle & Offline-First Contract (Phase 11 amendment)

The mounted file goes through an explicit three-state lifecycle owned by the orchestrator:

```mermaid
stateDiagram-v2
    [*] --> hydrating : mount / fileId change
    hydrating --> ready : pipeline settled with usable content or anchors
    hydrating --> fatal : server ANSWERED missing-file AND no local snapshot AND no eager edits
    ready --> [*] : unmount
    fatal --> [*] : unmount (error surfaced; editor stays frozen)
```

Invariants:

1. **Sync-before-write is structural.** The editor surface starts frozen
   (`adapter.setEditable(false)`) and is released only on `ready`. Input events are
   additionally dropped in `handleEditorChange`, and `executeServerWrite` defers while
   `hydrating` — three layers, one source of truth (`hydration`).
2. **Transport failure is NEVER fatal.** If `getFile` cannot be reached, the pipeline still
   settles `ready`: offline-first lets the user compose locally, every autosave attempt
   honestly targets the server and, on failure, persists durable **dirty IndexedDB
   snapshots** for later reconciliation through the normal optimistic-locking path.
3. **Fatal requires a server ANSWER.** Only a responded missing-file result with no local
   snapshot and no eager edits freezes permanently, with an Arabic error banner.
4. **Green save dot = server truth.** `markServerPersisted(serverUpdatedAt)` fires on
   `bootstrap_server`, `apply`, and genuine `adopt_metadata`; eager-cold adoption leaves
   the dot red while user text remains dirty.
5. **Hard-reload & Orphaned Lease Recovery.** Pending Redis credit settlements are drained asynchronously via `flushPendingSettlementsToPostgres` (`src/server/services/ai-settlement-service.ts`) and `/api/cron/expire-reservations` (`src/server/routes/cron.routes.ts`), while ephemeral Redis leases (`credit:lease:${operationId}`) expire automatically via `LEASE_TTL_SECONDS`, superseding the legacy `src/lib/ai/pending-operation-store.ts`, `src/server/actions/ai-ops.ts`, and deleted word-quota functions. Abandoned previews are never applied to the document nor treated as committed. See [`phase-11-editor-orchestration-closure.md`](../../records/closures/phase-11-to-15-core-infrastructure/phase-11-editor-orchestration-closure.md).
6. **UI layer integration (`src/client/routes/editor-page.tsx`).** During `hydrating` on an empty document, an animated
   backdrop overlay (`Loader2`) informs the user of active synchronization, and the `<MarkdownEditor />` wrapper applies `pointer-events-none` while `hydration === "hydrating"`. The editor scroll container exposes both `data-hydration-status={hydration}` and `data-sync-ready={syncHook.isInitialized ? "true" : "false"}` so user journeys and E2E tests can assert both hydration and IndexedDB/SyncManager readiness. When `fatal`,
   a dedicated error recovery card is presented with a direct action to return to `/workspace`.
   The status bar reflects `Syncing...` while hydration is active.
7. **Local-First Identity Verification (`0ms` Cold Start & Better Auth Seam):** Initial `userId` is resolved synchronously via `resolveInitialClientUserIdSync()` from local browser cookies (`elixent_uid` and Supabase session cookies) without waiting for asynchronous network round-trips (`src/lib/auth/client-identity.ts`). When online, background session verification proceeds via `resolveLocalFirstAuthUser()` and triggers `onSessionExpired` only upon explicit server auth rejection (`401` / expired session), never on network failures. When offline, local cookie identity is trusted unconditionally, enabling immediate instantiation of per-user `IndexedDB` (`textai_db_${userId}`) and full offline editing continuity.
8. **Initial Baseline Persistence & Per-`fileId` Serialization Guards (`initialBaselinePersistedRef` / `saveLocalChainByFileIdRef`):** If `loadInitialFile()` finishes loading the baseline before `syncHook.isInitialized` transitions to `true`, the Initial Baseline Persistence effect (observing both `syncHook.isInitialized` and `hydration`) writes the clean baseline snapshot (`baseSnapshot`) to `IndexedDB` as soon as initialization settles. `persistClean` captures `targetFileId` and `targetLocalRevision` up front and aborts if `isDirtyRef.current || fileIdRef.current !== targetFileId` after async outbound encryption, ensuring dirty manual edits made prior to `syncManager.init` completion are never overwritten. In `src/hooks/use-sync.ts`, `saveLocal` chains writes per `file.id` via `saveLocalChainByFileIdRef` so an earlier clean baseline write cannot overtake and clobber a newer dirty write.

---

## 6d. Pure Markdown Sync, Diff3 Conflict Resolution & Syntax Integrity (Phase 4 Amendment)

In Phase 4 of the Markdown migration roadmap, all synchronization channels, conflict detection, three-way merge algorithms, and conflict dialogs were transitioned from legacy HTML parsing to pure, engine-agnostic Markdown.

### 6d.1 Inbound Remote Updates & Real-Time Reflection (Atomic Remote Update Pipeline)

In Phase 4 of the sync orchestration roadmap, remote changes pulled from the server are ingested through a strictly coordinated, multi-stage atomic pipeline implemented across `src/hooks/use-editor-orchestrator.ts` and `src/lib/sync/sync-pull-engine.ts`. This eliminates race conditions where typing immediately after an inbound remote update dropped server text or caused stale local overwrites.

#### Atomic Pipeline Architecture & Guarantees

1. **Immediate In-Flight Auto-Save Cancellation:**
   - Upon receiving an inbound remote update where `classifyRemoteUpdate` determines `decision.action === 'apply'`, the orchestrator immediately cancels pending debounced auto-save timers via `autosave.cancelAutosave()` (managed by `useEditorAutosave`).
   - Prevents queued stale local writes from executing milliseconds later and clobbering freshly arrived server content.

2. **Synchronous Dirty Flag Reset:**
   - Resets `isDirtyRef.current = false` and invokes `autosave.markClean()` synchronously in the same tick.
   - Guarantees that subsequent keystrokes, navigation checks, or concurrent hooks inspect an immediately authoritative clean baseline rather than waiting for an asynchronous React state flush.

3. **In-Memory Synchronous Content Bridge (`editorContentRef`):**
   - Synchronously bridges `editorContentRef.current = safeContent` alongside `adapter.setValue(safeContent)` under `isProgrammaticUpdateRef.current = true`.
   - When the user presses Enter or types immediately post-update, `handleEditorChange` reads and appends to this synchronous memory reference, preventing editor buffer drops and ensuring subsequent server writes contain both remote content and newly typed lines.

4. **Atomic IndexedDB Local Persistence (`baseSnapshot` + Clean Status):**
   - Dispatches `syncHook.saveLocal` to persist `content`, `version`, `etag`, and `isDirty: false` atomically in local storage.
   - Ensures local storage mirrors server state without leaving stale dirty flags or broken ancestor snapshots.

5. **Atomic `baseSnapshot` Instantiation in Ingestion Engine (`sync-pull-engine.ts`):**
   - In `SyncPullEngine.pullFile()`, both newly created files and updated records persist an atomic `baseSnapshot` (containing `content`, `etag`, `version`, `title`, `parentFolderId`, `isEncrypted`, and `encryptionMetadata`) with `isDirty: false` and `syncStatus: 'synced'`.
   - Guarantees an immutable, verifiable common ancestor is available for any subsequent Diff3 three-way conflict resolutions.

6. **Hydration Queuing Guard (`pendingRemoteUpdateRef`):**
   - When remote updates arrive while the editor is still hydrating (`hydratedRef.current !== true`), updates are queued in `pendingRemoteUpdateRef.current`.
   - As soon as the hydration lifecycle settles to `ready`, the queued update is dequeued and applied instantly, guaranteeing zero dropped updates during initial cold mount.

#### Atomic Remote Update Sequence Flow

```mermaid
sequenceDiagram
    autonumber
    participant Server as Cloud Server (/api/files/sync)
    participant Pull as SyncPullEngine
    participant IDB as IndexedDB (textai_db)
    participant Orch as useEditorOrchestrator
    participant Adapter as EditorAdapter (CodeMirror 6)
    participant User as User Typing

    Server-->>Pull: pullFile(serverFile)
    Note over Pull,IDB: Ingestion & Base Snapshot Persistence
    Pull->>IDB: saveFile({ ...serverFile, isDirty: false, syncStatus: 'synced', baseSnapshot })
    Pull->>Orch: onRemoteUpdate(RemoteUpdateEvent)

    alt Hydration Active (!hydratedRef.current)
        Note over Orch: Hydration Queuing Guard
        Orch->>Orch: pendingRemoteUpdateRef.current = event
        Note over Orch: Buffered until hydration settles 'ready'
    else Hydration Settled ('ready')
        Note over Orch: Atomic Remote Update Pipeline
        Orch->>Orch: autosave.cancelAutosave() [Drop in-flight timers via useEditorAutosave]
        Orch->>Orch: autosave.markClean() [Synchronous clean reset]
        Orch->>Orch: editorContentRef.current = safeContent [Sync memory bridge]
        Orch->>Adapter: setValue(safeContent) [Under programmatic guard]
        Orch->>IDB: saveLocal({ isDirty: false, baseSnapshot }) [Atomic clean write]

        opt Immediate User Keystrokes Post-Update
            User->>Adapter: Types new line / text
            Adapter->>Orch: handleEditorChange(newContent)
            Note over Orch: Synchronous editorContentRef bridges buffer
            Orch->>Orch: isDirtyRef.current = true & queue debounced save
            Note over Orch: Server save payload contains BOTH remote text & user edits
        end
    end
```


### 6d.2 Markdown Structural Syntax Integrity Guard
1. Automatic Diff3 merging can textually succeed on disjoint line ranges yet produce syntactically corrupt Markdown (e.g. unclosed code fences ``` or broken GFM table delimiter rows).
2. `validateMarkdownSyntaxIntegrity(content)` inspects the merged document to guarantee balanced fenced code blocks and valid GFM table column alignments.
3. If an automatic three-way merge results in corrupted Markdown syntax, the merge is automatically rejected (`status: 'conflict_overlaps'`, `hasOverlaps: true`) and routed to the visual `ConflictDialog` for explicit manual resolution.

### 6d.3 Native Markdown Conflict Dialog
- `ConflictDialog` (`src/components/sync/conflict-dialog.tsx`) operates exclusively on raw UTF-8 Markdown text with monospace diff highlighting, eliminating legacy HTML converters (`htmlToPlainText`, `convertTextToHTML`, `sanitizeHtml`).

---

## 6e. AI Launch Auto-Save Debounce Cancellation & Live Version Resolution (Phase 5 Amendment)

To prevent race conditions where a pending debounced auto-save executes in the background while an AI stream is starting (which would advance the server version and cause a 412 conflict on user commit):

1. **Auto-Save Debounce Cancellation (`startAIOperation`):** Starting an AI operation immediately invokes `autosave.cancelAutosave()`, clearing any queued timers before capturing the initial version.
2. **Live Version Resolution at Commit Time:** `useAIStream` accepts `getLatestVersion` and `getLatestETag` getters connecting directly to `fileVersionRef` and `fileEtagRef`, resolving the most up-to-date local orchestrator version at the moment of commit rather than relying on a stale start snapshot.
3. **Incremental Debounced Save Coalescing (Superseding `commitAIFileOperation`):** In Phases 11–12, the legacy `commitAIFileOperation` (`src/server/actions/ai-commit.ts`) was permanently removed; accepted ghost hunks update local IndexedDB immediately (`localRevision += 1`) and coalesce into a debounced `PUT /api/files/:id` via `useEditorAutosave` carrying the latest `expectedVersion` and `If-Match` ETag.

---

## 6f. Non-Colliding Manual Edit Stream Tolerance (Phase 6 Amendment)

To preserve uninterrupted user workflow when writing with AI assistance:
1. **Dynamic Shift on Non-Overlapping Edits:** When the user types or edits elsewhere in the document while an AI stream or ephemeral ghost preview is active, `codeMirrorStreamingGhostField` uses `tr.changes.mapPos(from, 1)` and `mapPos(to, -1)` to dynamically reposition the active target range `[from, to]` in CodeMirror 6.
2. **Orchestrator Manual Edit Policy (`handleEditorChange`):** When an active AI stream is running, `handleEditorChange` checks `adapter.getGhostRange()`. Because non-colliding edits dynamically preserve a valid shifted ghost range, the active stream is **not** aborted; the orchestrator flags `isDirty` without interrupting generation.
---

## 6g. Bidirectional & Text Direction Architecture (Bidi Engine Amendment)

To support multilingual and bidirectional authoring without performance regression or layout shifting:
1. **Line-Level Bidi Isolation (`bidiLinePlugin`):** CodeMirror 6 viewport virtualization creates DOM elements only for visible lines. Setting `dir="auto"` on `.cm-content` causes dynamic layout inversion when top Arabic lines are unmounted on scroll. `bidiLinePlugin` applies `Decoration.line({ attributes: { dir: "auto" } })` or `dir="rtl"` / `dir="ltr"` directly per visible line, making each line evaluate its direction independently from DOM virtualization.
2. **Explicit Direction Modes:** The orchestrator and editor support three modes:
   - `auto`: In-memory stable document base direction with per-line evaluation.
   - `rtl`: Globally enforced right-to-left layout.
   - `ltr`: Globally enforced left-to-right layout.
3. **Fenced Code Blocks LTR Locking:** When `lockCodeBlocksLTR` is enabled in `DirectionSettings`, `FencedCode` lines are locked to `dir="ltr"` and left alignment even in global RTL mode.
4. **State & Shortcut Synchronization:** `directionSettings` are synced through `directionSettingsState` (StateField), persisted in `localStorage` (`editor_direction_pref`), and wired to the global `Ctrl + Alt + D` keyboard shortcut and toolbar `DirectionMenu`.

---

## 6h. Tab Wakeup Auto-Healing & Local IndexedDB Durability Guarantee (v1.23.3 Amendment)

To prevent local data desynchronization and unhandled rejections when browser tabs are throttled or suspended during long-running background tasks (such as extended AI streaming operations):

1. **Deferred Local Persistence Flag (`pendingLocalSyncRef`):**
   - When an AI commit succeeds (`onCommitSuccess`) or an auto-save fails to persist to IndexedDB due to a temporary storage or cryptographic stall, `pendingLocalSyncRef.current` is flagged as `true`.
   - The document's dirty status is deliberately preserved (`setIsDirty(true)`), preventing silent offline divergence where the user believes changes are persisted.

2. **Tab Wakeup Auto-Healing (`visibilitychange` & `focus`):**
   - The orchestrator registers listeners for both `visibilitychange` (when document returns to `visible`) and `focus` (window gains user focus).
   - Upon wakeup, if `pendingLocalSyncRef.current` is active and the sync hook is initialized, the orchestrator triggers an automatic recovery write:
     ```typescript
     // Synchronously consume flag before await to eliminate dual-event burst race conditions
     pendingLocalSyncRef.current = false;
     try {
         let contentToSave = adapterRef.current.getValue();
         let encMeta = encryptionMetadataRef.current;
         if (isEncryptedRef.current) {
             if (!sessionKeyStore.hasMasterKey()) {
                 // Vault is locked: keep pendingLocalSyncRef and refuse to save unencrypted text (LUGX-004)
                 pendingLocalSyncRef.current = true;
                 return;
             }
             const uid = await resolveEffectiveUserId();
             const outbound = await SyncCryptoGateway.encryptOutbound(fileId, contentToSave, uid);
             contentToSave = outbound.ciphertextBase64;
             encMeta = outbound.encryptionMetadata;
         }
         await syncHookRef.current.saveLocal({
             id: fileId,
             content: contentToSave,
             title,
             version: fileVersionRef.current,
             etag: fileEtagRef.current || "",
             isDirty: isDirtyRef.current,
             isEncrypted: isEncryptedRef.current,
             encryptionMetadata: encMeta,
         });
     } catch (err) {
         pendingLocalSyncRef.current = true; // Revert flag on failure for subsequent retry
     }
     ```

3. **Dual-Event Burst Race Elimination (Anti-Overengineering):**
   - In Chromium engines, switching back to a suspended tab fires both `visibilitychange` and `focus` within 1–3ms.
   - By synchronously consuming `pendingLocalSyncRef.current = false` immediately before the asynchronous `await saveLocal(...)` call, the second event finds the flag already cleared and exits immediately. This eliminates redundant cryptographic operations without requiring complex mutex lock states.

4. **Preservation of Cloud Dirtiness (Zero UI Deception):**
   - The wakeup handler strictly persists the current dirty state (`isDirty: isDirtyRef.current`) without calling `setIsDirty(false)`. Local IndexedDB persistence guarantees offline crash resilience, but clearing `isDirty` is exclusively reserved for positive server responses in `executeServerWrite`. This ensures visual save indicators and `beforeunload` navigation guards remain truthful.

---

## 6e. Zero-Knowledge Vault Integration & Dynamic File Conversion Engine (Phase 3 & v1.46.2)

The editor write and sync pipeline transparently integrates client-side end-to-end encryption with Zero-Knowledge invariants:

1. **Vault Access Gating & CodeMirror 6 DOM Preservation (`vault_locked`):**
   - When mounting an encrypted file (`isEncrypted === true`), the orchestrator inspects `sessionKeyStore.hasMasterKey()`.
   - If the Master Key is absent from ephemeral RAM, `hydration` transitions to `vault_locked`. The CodeMirror editing surface remains non-editable (`adapter.setEditable(false)`).
   - In `src/client/routes/editor-page.tsx`, `<MarkdownEditor />` is retained in the DOM tree (`invisible pointer-events-none`) underneath an absolute modal overlay (`absolute inset-0 z-20 bg-zinc-950 flex items-center justify-center`). This completely preserves CodeMirror 6 `EditorView` state, focus, and adapter references without component unmount thrashing.
   - **In-Memory RAM Zeroization on Lock:** Upon vault lock events (`!isUnlocked && isEncrypted`), `useEditorOrchestrator` immediately wipes sensitive plaintext from RAM:
     ```typescript
     runProgrammaticUpdate(() => adapterRef.current?.setValue(""));
     adapterRef.current?.setEditable(false);
     ```
     Preventing plaintext from remaining resident in heap memory or CodeMirror document trees. Upon unlock, plaintext is safely reloaded into memory.

2. **Pre-Save Envelope Encryption (`executeServerWrite`):**
   - When saving an encrypted file (`isEncrypted === true`), `executeServerWrite` intercepts the plaintext from the editor adapter before network dispatch.
   - The plaintext is encrypted using AES-GCM-256 inside the Web Worker (`cryptoWorkerBridge.encryptAESGCM`).
   - The resulting `ciphertextBase64` is sent as `content` alongside the `encryptionMetadata` envelope in the PUT request to `/api/files/:id` or `toggleFileEncryption`.
   - In IndexedDB, `IDBFile` stores the `ciphertextBase64` in `content` with `encryptionMetadata`, ensuring that **zero plaintext** ever touches local storage or network pipelines (Zero Plaintext Invariant).
   - If the Master Key is absent during a write attempt, the orchestrator triggers a fail-closed circuit: the save is aborted immediately, preserving encrypted integrity without leaking plaintext.

3. **Offline-First Dynamic File Conversion Engine & Zero Plaintext Invariant:**
   - Files can be converted between plaintext and encrypted states directly via `<FileContextMenu />` or `toggleFileEncryption`.
   - If the device is offline, conversion executes locally against `IndexedDB`:
     - Plaintext is encrypted into ciphertext using the local Master Key.
     - `IDBFile` is saved with `content: ciphertextBase64`, `isEncrypted: true`, `encryptionMetadata: metadata`, and `isDirty: true`.
     - `syncManager` delegates to `SyncQueueWorker.pushDirtyFiles` to automatically push the encrypted payload to the cloud once network connectivity is restored.
   - If the device is online, `toggleFileEncryption` executes an atomic database update with optimistic concurrency (`expectedVersion`, `expectedETag`), returning the updated file metadata and ETag to the client, while local IDB is marked clean (`isDirty: false`).
   - Server-side guard: `updateFileContent` strictly rejects unencrypted plaintext writes to any file marked `is_encrypted: true`.

4. **Cross-File Save Race Condition Invariant & Unmount Flush (AUD-01 / LUGX-004):**
   - In fast workspace navigation across files, pending debounced autosaves for file A could inadvertently overwrite file B if `debouncedAutoSave` closures capture stale references.
   - The hook `useEditorAutosave` parameterizes the timer with `targetFileId` and verifies `targetFileId === currentFileId` before invoking `persist()`.
   - When switching routes or unmounting the component, `useEditorAutosave` immediately cancels pending debounce timers (`cancelAutosave()`) and flushes uncommitted dirty edits via `flushOnUnmount(content, fileId)`.
   - In `useEditorOrchestrator`, `flushOnUnmount` enforces fail-closed vault protection (LUGX-004): if the file is encrypted and the vault is locked (`!sessionKeyStore.hasMasterKey()`), unmount flush is skipped to guarantee that plaintext is never persisted with an encrypted tag to local storage. If unlocked, it encrypts the outbound payload via `SyncCryptoGateway.encryptOutbound` before persisting dirty state to IndexedDB (`saveLocal`).

5. **Client-Side Re-Encrypted Copy Engine (AUD-02):**
   - Copying an encrypted file cannot be performed blindly by the server because reusing the same ciphertext with a different file ID violates AAD integrity bindings (`vault:file:${userId}:${fileId}`).
   - The copy engine decrypts the source file locally in volatile RAM, prompts the user with an advisory dialog for large files, generates a new UUID (`newFileId`) and a fresh random 12-byte IV, and re-encrypts the payload with the target AAD (`vault:file:${userId}:${newFileId}`).
   - The resulting `encryptedOverride` is passed to `copyFile`, and server-side `copyFile` strictly rejects copying encrypted files without valid client-side re-encryption.

6. **Conflict 412 Server IV Ingestion & Plaintext Conflict Resolution (`SyncCryptoGateway`):**
   - When an auto-save or manual save encounters HTTP 412 Precondition Failed, the server returns `serverVersion` containing remote ciphertext and `encryptionMetadata` with the specific remote IV.
   - Rather than erroneously attempting decryption using the local client IV, the orchestrator invokes `SyncCryptoGateway.decryptInbound` using `saveRes.serverVersion.encryptionMetadata.iv` and the volatile Master Key with file AAD binding (`vault:file:${userId}:${fileId}`).
   - The orchestrator checks for false conflicts on the decrypted plaintext against local edits; if identical, it seamlessly adopts the remote version and ETag without UI disruption.
   - For true conflicts, `SyncConflict.serverVersion.content` is strictly populated with decrypted plaintext Markdown, ensuring Diff3 line merge and side-by-side diffing operate on human-readable text.
   - In `handleResolveConflict`, the chosen content (`"mine"`, `"server"`, or `"merge"`) is applied directly to CodeMirror as clean plaintext (`adapter.setValue(resolution.content)`).
   - If the file is encrypted, the chosen plaintext is symmetrically re-encrypted via `SyncCryptoGateway.encryptOutbound` with a fresh 12-byte CSPRNG IV before server dispatch (`toggleFileEncryption`) and IndexedDB persistence, guaranteeing clean editor buffers and eliminating double encryption loops.

7. **Inactivity Timer Local Activity Touch (AUD-04):**
   - To prevent unexpected vault auto-locks during active composition, editor keystroke events in CodeMirror trigger `sessionKeyStore.touch()`, extending the 1-hour inactivity timeout seamlessly without requiring background timers or intrusive prompts.

8. **Inbound Remote Update Decryption Interceptor (`handleRemoteUpdate`):**
   - Inbound background updates pulled by `SyncPullEngine` and dispatched via `SyncManager.onRemoteUpdate` are intercepted by `SyncCryptoGateway.decryptInbound`.
   - If the file is encrypted and the vault is unlocked, the payload is transparently decrypted into clean Markdown plaintext before updating the editor surface (`adapter.setValue(remote.content)`).
   - If the vault is locked, the update is safely isolated without mutating the editor, preserving the `vault_locked` barrier and preventing raw ciphertext leakage into CodeMirror or the DOM.

9. **Cross-Tab Volatile RAM Purge Synchronization & Local Auto-Lock Hardening (Phase 22):**
   - Direct integration between `SessionKeyStore` and `BroadcastChannel('textai_cross_tab_sync')` guarantees that when any tab locks the vault (manual lock or inactivity timeout), a `vault_locked` broadcast message purges volatile RAM (`Uint8Array.fill(0)`) across all sibling tabs without echo loops (`this.lock(false)`).
   - Sibling tabs immediately cancel pending auto-saves, set hydration state to `"vault_locked"`, and freeze the editor.
   - The originating tab binds directly to `sessionKeyStore.subscribe()`, eliminating local auto-lock blindness and canceling `autosave.cancelAutosave()` instantly upon local inactivity timeout.

---

## 6i. Architectural Agent Multi-Hunk Ghost Orchestration & Debounced Incremental Sync (Elixent Phase 11 Amendment)

Phase 11 completes the integration between the CodeMirror 6 `MultiHunkGhost` extension, the unified `/api/agent/stream` SSE route, and the editor write controller:

### 1. Architectural Agent State Slice & Dispatch
The orchestrator exposes rich agent session controls and state channels directly to the UI layer:
- **Lifecycle Methods:** `startAgentSession(prompt, targetFileIds)`, `resumeAgentInterrupt(response)`, `stopAIOperation()`, `resetAI()`.
- **Ghost Hunk Actions:** `acceptGhostHunk(hunkId)`, `rejectGhostHunk(hunkId)`, `acceptAllGhostHunks()`, `rejectAllGhostHunks()`.
- **Exposed Channels:** `agentGraphStage`, `activeQuestionQueue`, `masterDecisionLedger`, `activeGhostHunks`, `activeGhostHunksCount`.

### 2. Immediate Local Persistence + Debounced Server Save (412 Conflict Elimination)
When a user accepts an individual ghost hunk (or clicks "Accept All"):
1. The hunk replacement is applied in CodeMirror 6 with `Transaction.userEvent.of("ai.accept.hunk")` and `isolateHistory.of("full")`.
2. Local IndexedDB is immediately updated with the new text and `localRevision += 1`.
3. `useEditorAutosave` is notified (`onHunkAccepted` / `onAllHunksAccepted`), resetting the debounce timer (800ms–1000ms).
4. If multiple hunks are accepted in rapid succession, all local mutations coalesce into a **single sequential server PUT** carrying the latest `expectedVersion` and `serverEtag`.
5. This eliminates the race condition where concurrent save requests with identical version numbers collided on the server, permanently preventing self-inflicted `412 Precondition Failed` errors.

### 3. Complete Purge of Legacy 5-Operation Modules (Phases 11 & 12)
In Phase 11 (`v0.11.0`), all direct imports of `ai-ops.ts`, `ai-commit.ts`, `pending-operation-store.ts`, and legacy streaming calls were removed from UI routes, `src/components`, and `src/hooks` in favor of `/api/agent/stream`. In Phase 12 (`v0.12.0`), all 7 legacy 5-operation modules (including `src/lib/ai/pending-operation-store.ts`, `src/lib/ai/preview-buffer.ts`, `src/lib/ai/prompts.ts`, `src/lib/ai/quota-settlement-reducer.ts`, `src/server/actions/ai-commit.ts`, `src/server/actions/ai-ops.ts`, and the retired legacy stream route — with `src/app` itself subsequently purged under ADR-006 in favor of `src/client/routes/**` and `src/server/routes/**`) were permanently deleted from the repository, and all unit, live, and E2E test suites were migrated to `/api/agent/stream`, `src/server/services/ai-settlement-service.ts`, and `MultiHunkGhostState`.

---

## 6j. Local-First Identity Verification & Conditional React State Flushing (v0.20.5 / ELIXENT-SRS-LOCAL-FIRST-SYNC-v2.0 Amendment)

Release v0.20.5 (`ELIXENT-SRS-LOCAL-FIRST-SYNC-v2.0`) remediates the cold-start identity blocking defects and the `baseSnapshot` corruption vectors during debounced autosave:

### 1. Local-First Cookie Identity Verification & Provider-Agnostic Seam (`REQ-LF-AUTH`)
- **0ms Cold-Start Extraction:** Client route components (`workspace-layout.tsx`, `editor-page.tsx`, `workspace-page.tsx`, `dashboard-page.tsx`, `account-page.tsx`), navigation sidebars, and context menus extract `userId` synchronously (0ms) from local browser cookies (`elixent_uid` and Supabase auth token cookies including `.0` / `.1` chunking) or localStorage fallback via `resolveInitialClientUserIdSync()` (`src/lib/auth/client-identity.ts`).
- **Unblocking IndexedDB & Editor Hydration:** The editor surface paints and initializes the per-user IndexedDB database (`textai_db_${userId}`) on the initial render tick without awaiting network round-trips (`supabase.auth.getUser()`).
- **Offline Editing Continuity:** When offline (`navigator.onLine === false`), the local cookie identity is trusted unconditionally, enabling full local editing without blocking or redirecting to `/login`.
- **Background Online Session Verification & Reconnection Guard (Hardened in `v0.27.0` Wave 4.3):** When online, `resolveLocalFirstAuthUser({ onSessionExpired, signal })` verifies the session against the server in the background (with `AbortSignal` unmount cancellation) and triggers `onSessionExpired` only upon explicit server authentication revocation (`401`/`403`, `invalid_jwt`, `session_expired`, or cold-start `user: null`), never on `AbortError`, transient network errors, timeouts, or mid-flight offline drops. `WorkspaceLayoutRouteView` (`workspace-layout.tsx`) and `EditorPage` (`editor-page.tsx`) redirect exclusively inside `onSessionExpired` using `buildLoginRedirectPath()` (preserving safe `?redirectTo=` targets via `resolveSafeRedirectPath`), and `WorkspaceLayoutRouteView` attaches a `window` `"online"` listener to re-verify sessions automatically when connectivity returns.
- **Provider-Agnostic Seam (Better Auth Readiness):** All client identity logic is decoupled from direct Supabase primitives into `src/lib/auth/client-identity.ts`, persisting a first-party readable identity cookie (`elixent_uid`, `Path=/; SameSite=Lax; Max-Age=2592000`) and clearing it via `clearLocalClientUserId()` inside `signOut()` (`src/client/rpc-client.ts`).
- **Initial Baseline Persistence Guard:** In `useEditorOrchestrator`, `initialBaselinePersistedRef` ensures that if initial file loading completes before `syncHook.isInitialized` transitions to true, a dedicated effect commits the clean baseline snapshot to IndexedDB as soon as `syncHook.isInitialized` becomes true.

### 2. Conditional React State Flushing on Conflict and Server Fetch (`REQ-COND-FLUSH`)
React editor state is **never** flushed unconditionally during routine sync cycles, preserving `useEditorAutosave`'s `1,000ms` debounce without typing stutter. Mandatory flushing of dirty React state (`flushDirtyEditorStateToIDB`) and cancellation of autosave debounce (`cancelAutosave()`) are triggered strictly under two conditions:
1. **Case 1 — Server Responds with a Conflict (Push Conflict / 412):**
   - When a client write returns `status: "conflict"` / HTTP 412, `useEditorOrchestrator` immediately cancels pending debounce timers and persists dirty local edits along with the pristine `baseSnapshot` (`baseContentRef.current` at `fileVersionRef.current`) into IndexedDB before `handle412Conflict` evaluates three-way merge.
2. **Case 2 — A Copy of the File is Requested/Received from the Server (Server Copy Fetch / Pull):**
   - **a. Reconnection / Background Pull (`SyncPullEngine.pullFile`):** First checks `compareETags(localFile.etag, serverFile.etag)`; if matching, the pull is skipped without flushing. If divergent or unindexed, `pullFile` invokes `onBeforePullConflictCheck(serverFile.id)` to flush live dirty editor edits into IndexedDB before conflict quarantine or 3-way merge is evaluated.
   - **b. Page Reload & Initial Server Fetch (`loadInitialFile`):** `useEditorAutosave` listens for `pagehide` and `beforeunload` to flush in-flight edits before browser reload. On mount, Step 1 recovers `isDirtyRef.current = true` and `baseContentRef.current = localFile.baseSnapshot.content` when `localFile.isDirty === true`. In Step 2, fetching `getFile(fileId)` flushes pending dirty edits before remote update classification, escalating divergent local edits via `handleRemoteUpdate`.
3. **Explicit `baseSnapshot` Preservation (`saveLocal`):** In `src/hooks/use-sync.ts`, `saveLocal` preserves explicit `file.baseSnapshot ?? existingFile?.baseSnapshot` during dirty writes, ensuring that an explicit baseline passed by `flushDirtyEditorStateToIDB` is not dropped before the existing file record is committed.

---

## 7. Verification Proof

- **Automated Test Execution Evidence:**
  - `src/test/editor/use-editor-conflict.test.ts` (11/11 passing - Contract & behavior suite covering true 412 conflict dialog activation, false-conflict suppression, resolution strategies, in-flight snapshot concurrent edit preservation, non-destructive resolution failure handling, cross-tab encryption/decryption toggle dirty retention, and cross-tab vault_locked IDB flush)
  - `src/test/editor/use-editor-autosave.test.ts` (Contract suite covering debounced persistence, rapid edit coalescing, AI write-lock suspension & resumption, timer cancellation, and unmount flush)
  - `src/test/editor/editor-security-hardening.test.ts` (Regression & contract suite covering LUGX-056 AAD validation, LUGX-004 unmount flush leak prevention, LUGX-047 finally block reset prevention, and LUGX-048 fatal hydration on decrypt failure)
  - `src/test/editor/search-replace.stale-ranges.test.tsx` (LUGX-054 document slice validation preventing stale cache corruption)
  - `src/test/files/file-context-menu.encryption-conflict.test.tsx` (LUGX-055 optimistic concurrency preconditions on encryption/decryption toggle)
  - `src/test/layout/sidebar-import.vault.test.tsx` (LUGX-057 offline-first dirty persistence for vault imports)
  - `src/test/sync/sync-conflict-resolver.test.ts` (39/39 passing)
  - `src/test/sync/sync-manager.test.ts` (36/36 passing)
  - `src/test/editor/editor-orchestration.integration.test.ts` (19/19 passing)
  - `src/test/sync/use-sync.test.ts` (14/14 passing)
  - `src/test/editor/editor-recovery-reload.test.ts` (5/5 passing)
  - `src/test/editor/editor-atomic-commit.test.ts` (4/4 passing)
  - `src/test/sync/sync-reconciliation.test.ts` (10/10 passing)
  - `src/test/ai/ai-preview-decision.test.ts` (8/8 passing)
  - `src/test/ai/ai-server-atomic-commit.test.ts` (13/13 passing)
  - `src/test/parsers/markdown-exporters.test.ts` (6/6 passing)
  - `src/test/editor/markdown-editor.test.ts` (21/21 passing)
  - `src/test/editor/markdown-editor-e2e.test.ts` (9/9 passing)
  - **Vault Cryptographic & Orchestration Subsystem Suites:**
    - `src/test/vault/vault-crypto.test.ts` (40/40 passing - W3C chunking, timeout & circuit-breaker queue draining, cross-tab volatile RAM purge & auto-lock synchronization)
    - `src/test/vault/vault-storage.test.ts` (15/15 passing - transparent IndexedDB encryption & raw store inspection)
    - `src/test/vault/vault-orchestration.test.ts` (29/29 passing - dual wrapping, seed recovery, 6-digit PIN, AAD re-encryption, double-encryption guards)
    - `src/test/vault/vault-actions.unit.test.ts` (25/25 passing - Hono RPC CRUD actions, validation, 401/404/409 guards, device trust revocation, AI toggle settings)
    - `src/test/vault/file-ops-vault.unit.test.ts` (10/10 passing - encryption toggle, optimistic concurrency, copy with re-encrypted override in `src/server/actions/files.ts`)
    - `src/test/vault/vault-crypto-resilience.unit.test.ts` (17/17 passing - 6-digit PIN, tampering detection, RAM wipeBuffer, SessionKeyStore auto-lock & touch)
    - `src/test/vault/vault-cross-module.integration.test.ts` (5/5 passing - E2E zero-knowledge lifecycle, re-encrypted copy, AI commit, conflict 412, epoch invalidation)
    - `src/test/vault/vault-sync-ai-gate.test.ts` (28/28 passing - dual-layer AI safety barriers, non-blocking sync with CONFLICT_LOCKED quarantine, Markdown syntax validator)
    - `src/test/sync/sync-crypto-gateway.test.ts` (5/5 passing - transparent inbound decryption gateway, fresh outbound CSPRNG IV re-encryption, vault-lock quarantine)
    - `src/test/sync/encrypted-conflict-decryption.integration.test.ts` (4/4 passing - end-to-end integration: remote pull decryption, 412 server IV decryption, clean plaintext conflict resolution)
  - **Vault Subsystem Total:** 10/10 test files, 178/178 tests passing (100% success rate).

<!-- BEGIN:SSOT_TEST_METRICS_INLINE -->
**Active Verification Baseline:** 180 unit suites (3823 tests) · 22 live suites (101 tests) · 20 E2E specs (24 journeys) — 100% Passing.
<!-- END:SSOT_TEST_METRICS_INLINE -->

  - **TypeScript Typecheck:** `npx tsc --noEmit` exits with code 0 (zero errors).



