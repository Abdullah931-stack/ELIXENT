/**
 * useEditorOrchestrator
 *
 * Centralized State, Write & Architectural Agent Controller for Standalone Markdown Editor (Phase 11)
 *
 * Enforces:
 * 1. Single authoritative write path (manual save, debounced hunk sync, conflict resolution, sync replay).
 * 2. 412-Free Incremental Synchronization on Multi-Hunk Ghost acceptance:
 *    immediate local IndexedDB persistence (localRevision += 1, isDirty: true) + coalesced
 *    debounced server write via useEditorAutosave (800ms–1000ms).
 * 3. Zero-Knowledge Vault boundary for AI operations: verifies vault unlock & allowAIOnEncryptedFiles
 *    before populating transient ephemeralVaultPayloads.
 * 4. Offline-first loading and optimistic concurrency synchronization with ETag and version precondition guards.
 * 5. Navigation & unload protection when dirty or in-flight saving.
 */

import { useState, useEffect, useCallback, useRef, useLayoutEffect } from "react";
import type { EditorAdapter, GhostHunk } from "@/components/editor/markdown/types";
import {
    getFile,
    updateFileContent,
    toggleFileEncryption,
    renameFile,
    deleteFile,
    getUserVaultProfile,
} from "@/client/rpc-client";
import type { FileEncryptionMetadata } from "@/types/storage-payload";
import { useSync, type UseSyncReturn } from "@/hooks/use-sync";
import { useEditorAutosave, type UseEditorAutosaveReturn } from "@/hooks/use-editor-autosave";
import { useEditorConflict, type RemoteUpdatePayload } from "@/hooks/use-editor-conflict";
import { useAIStream, type AgentMutatedTurn } from "@/hooks/use-ai-stream";
import { useOptionalWorkspaceTabs } from "@/components/editor/workspace-tab-bar";
import { indexedDBManager } from "@/lib/sync/indexeddb";
import { syncRollback } from "@/lib/sync/rollback";
import { sessionKeyStore } from "@/lib/sync/session-key-store";
import { createClient } from "@/lib/supabase/client";
import type { SyncConflict, IDBFile } from "@/lib/sync/idb-types";
import type { ConflictResolutionPayload } from "@/components/sync/conflict-dialog";
import { broadcastCrossTabEvent } from "@/lib/sync/cross-tab-sync";
import {
    classifyRemoteUpdate,
    type LocalBaseline,
} from "@/lib/sync/reconciliation";
import type { AIStreamStatus } from "@/lib/ai/stream-session";
import { SyncCryptoGateway } from "@/lib/sync/sync-crypto-gateway";
import type { ClarificationResponse } from "@/core/agent/schemas/decision-schemas";
import type { AgentConversationMessage, ClarifyingQuestionBatch } from "@/core/agent/reducers";
import type { ATMSDecisionNode } from "@/core/agent/atms/dag";

export type { RemoteUpdatePayload } from "@/hooks/use-editor-conflict";

export type WriteStateType =
    | "idle"
    | "saving"
    | "ai_committing"
    | "resolving_conflict"
    | "syncing"
    | "stopped";

export interface UseEditorOrchestratorOptions {
    fileId: string;
    userId: string | null;
    projectId?: string;
    /** EditorAdapter instance for standalone Markdown editor */
    editor?: EditorAdapter | null;
    /** Alias for editor */
    adapter?: EditorAdapter | null;
    onNavigate?: (path: string) => void;
}

export interface UseEditorOrchestratorReturn {
    // 1. Document State
    title: string;
    content: string;
    setTitle: (title: string) => void;
    handleTitleChange: (newTitle: string) => Promise<void>;
    handleDeleteFile: () => Promise<void>;

    // 2. Architectural Agent & Multi-Hunk Ghost State (Phase 11)
    aiStatus: AIStreamStatus;
    aiStreamStatus: AIStreamStatus;
    aiError: string | null;
    agentGraphStage: string | null;
    agentMessages: readonly AgentConversationMessage[];
    executedNodeIds: readonly string[];
    deferredStaleDecisionIds: readonly string[];
    activeQuestionQueue: ClarifyingQuestionBatch["questions"];
    masterDecisionLedger: Record<string, ATMSDecisionNode>;
    activeGhostHunks: GhostHunk[];
    activeGhostHunksCount: number;
    selectedSystem2ModelId: string;
    setSelectedSystem2ModelId: (modelId: string) => void;
    permissionMode: "safe" | "semi_auto" | "full_auto";
    setPermissionMode: (mode: "safe" | "semi_auto" | "full_auto") => void;
    startAgentSession: (prompt: string, targetFileIds?: string[]) => Promise<void>;
    resumeAgentInterrupt: (response: ClarificationResponse) => Promise<void>;
    resumeInsufficientCreditsTask: () => Promise<void>;
    stopAIOperation: () => void;
    resetAI: () => void;
    acceptGhostHunk: (hunkId: string) => void;
    rejectGhostHunk: (hunkId: string) => void;
    acceptAllGhostHunks: () => void;
    rejectAllGhostHunks: () => void;
    mutatedTurns: AgentMutatedTurn[];
    revertingTurnId: string | null;
    isRevertingSession: boolean;
    handleRevertTurn: (turnId: string, skipStaleConfirm?: boolean) => Promise<boolean>;
    handleRevertSession: () => Promise<void>;
    zkAiNotice: string | null;

    // Legacy / Transitional Preview & AI Accessors
    previewText: string;
    isStreaming: boolean;
    isCommitting: boolean;
    isAIActive: boolean;
    isAIConflict: boolean;
    startAIOperation: (promptOrOperation: string) => Promise<void>;
    commitAIPreview: () => Promise<void>;
    rejectAIPreview: () => void;
    retryAIPreview: () => Promise<void>;

    // 3. Dirty & Save State
    isDirty: boolean;
    isSaving: boolean;
    lastSaved: Date | null;
    error: string | null;
    setError: (error: string | null) => void;

    // 4. Server Version State
    serverVersion: number;
    serverEtag: string | null;

    // 5. Conflict State
    activeConflict: SyncConflict | null;
    isConflictDialogOpen: boolean;
    setIsConflictDialogOpen: (open: boolean) => void;
    isResolvingConflict: boolean;
    handleResolveConflict: (resolution: ConflictResolutionPayload) => Promise<void>;

    // 6. Write Controller & Sync State
    writeState: WriteStateType;
    /** Exposed for tests and UI gating: whether an auto-save may fire right now. */
    canAutoSave: () => boolean;
    /** Hydration lifecycle of the initial load pipeline for this file. */
    hydration: "hydrating" | "ready" | "fatal" | "vault_locked";
    syncHook: ReturnType<typeof useSync>;
    handleEditorChange: (newContent: string) => void;

    // 7. Vault State
    isEncrypted: boolean;
    allowAIOnEncryptedFiles: boolean;
    isVaultLocked: boolean;
    isUnlockModalOpen: boolean;
    setIsUnlockModalOpen: (open: boolean) => void;
    handleVaultUnlocked: () => Promise<void>;
}

export function useEditorOrchestrator({
    fileId,
    userId,
    projectId,
    editor,
    adapter,
    onNavigate,
}: UseEditorOrchestratorOptions): UseEditorOrchestratorReturn {
    const currentAdapter = adapter || editor || null;
    const adapterRef = useRef<EditorAdapter | null>(currentAdapter);
    useLayoutEffect(() => {
        adapterRef.current = currentAdapter;
    }, [currentAdapter]);

    const workspaceTabs = useOptionalWorkspaceTabs();
    const workspaceTabsRef = useRef(workspaceTabs);
    workspaceTabsRef.current = workspaceTabs;
    const [revertingTurnId, setRevertingTurnId] = useState<string | null>(null);
    const [isRevertingSession, setIsRevertingSession] = useState<boolean>(false);

    // --- 1. Document State ---
    const [title, setTitle] = useState<string>("");
    const [content, setContent] = useState<string>("");

    // --- 2. Save & Error State ---
    const [isSaving, setIsSaving] = useState<boolean>(false);
    const [lastSaved, setLastSaved] = useState<Date | null>(null);
    const [error, setError] = useState<string | null>(null);

    // --- 3. Server Version & Local Revision State ---
    const [serverVersion, setServerVersion] = useState<number>(1);
    const [serverEtag, setServerEtag] = useState<string | null>(null);

    const fileVersionRef = useRef<number>(1);
    const fileEtagRef = useRef<string | null>(null);
    const localRevisionRef = useRef<number>(0);
    const editorGenerationRef = useRef<number>(1);
    const editorContentRef = useRef<string>("");
    const baseContentRef = useRef<string>("");
    const baseEncryptedContentRef = useRef<string | null>(null);
    const executeServerWriteRef = useRef<((contentArg?: string, targetFileId?: string) => Promise<void>) | null>(null);
    const initialBaselinePersistedRef = useRef<boolean>(false);
    const parentFolderIdRef = useRef<string | null>(null);
    const titleRef = useRef<string>(title);
    useEffect(() => {
        titleRef.current = title;
    }, [title]);
    const isProgrammaticUpdateRef = useRef<boolean>(false);
    const isAcceptingHunkRef = useRef<boolean>(false);
    const pendingRemoteUpdateRef = useRef<RemoteUpdatePayload | null>(null);
    const isDirtyRef = useRef<boolean>(false);
    const autosaveRef = useRef<UseEditorAutosaveReturn | null>(null);

    const markClean = useCallback(() => {
        isDirtyRef.current = false;
        autosaveRef.current?.markClean();
    }, []);

    const markDirty = useCallback(() => {
        isDirtyRef.current = true;
        autosaveRef.current?.markDirty();
    }, []);

    const cancelAutosave = useCallback(() => {
        autosaveRef.current?.cancelAutosave();
    }, []);

    const runProgrammaticUpdate = useCallback((fn: () => void) => {
        isProgrammaticUpdateRef.current = true;
        try {
            fn();
        } finally {
            isProgrammaticUpdateRef.current = false;
        }
    }, []);

    const fileIdRef = useRef<string>(fileId);
    useEffect(() => {
        fileIdRef.current = fileId;
        initialBaselinePersistedRef.current = false;
        baseContentRef.current = "";
        baseEncryptedContentRef.current = null;
        parentFolderIdRef.current = null;
    }, [fileId]);

    // Keep editor adapter synchronized with editorContentRef if adapter mounts post-hydration
    useEffect(() => {
        if (currentAdapter && editorContentRef.current) {
            const currentDoc = currentAdapter.getValue();
            if (!currentDoc && editorContentRef.current) {
                isProgrammaticUpdateRef.current = true;
                try {
                    currentAdapter.setValue(editorContentRef.current);
                } finally {
                    isProgrammaticUpdateRef.current = false;
                }
            }
        }
    }, [currentAdapter]);

    const loadedFileIdRef = useRef<string | null>(null);
    const hydratedRef = useRef(false);
    const loadFailureRef = useRef(false);
    const [hydration, setHydration] = useState<"hydrating" | "ready" | "fatal" | "vault_locked">("hydrating");

    // --- 5. Vault Encryption State ---
    const [isEncrypted, setIsEncrypted] = useState<boolean>(false);
    const [allowAIOnEncryptedFiles, setAllowAIOnEncryptedFiles] = useState<boolean>(false);
    const [isVaultLocked, setIsVaultLocked] = useState<boolean>(false);
    const [isUnlockModalOpen, setIsUnlockModalOpen] = useState<boolean>(false);
    const isEncryptedRef = useRef<boolean>(false);
    const allowAIOnEncryptedFilesRef = useRef<boolean>(false);
    const fileEncryptionMetadataRef = useRef<FileEncryptionMetadata | null>(null);

    useEffect(() => {
        allowAIOnEncryptedFilesRef.current = allowAIOnEncryptedFiles;
    }, [allowAIOnEncryptedFiles]);

    useEffect(() => {
        async function fetchVaultProfile() {
            try {
                const res = await getUserVaultProfile();
                if (res.success && res.data) {
                    const allowed = !!res.data.allowAIOnEncryptedFiles;
                    setAllowAIOnEncryptedFiles(allowed);
                    allowAIOnEncryptedFilesRef.current = allowed;
                }
            } catch {
                // Ignore profile load errors in offline mode
            }
        }
        fetchVaultProfile();
    }, [userId]);

    const pendingEncryptedPayloadRef = useRef<{
        content: string;
        metadata: FileEncryptionMetadata | null;
        title: string;
        version: number;
        etag: string | null;
    } | null>(null);

    const pipelineRef = useRef<Promise<void> | null>(null);
    const markServerPersisted = useCallback((updatedAt?: string | Date | null) => {
        setLastSaved(updatedAt ? new Date(updatedAt) : new Date());
    }, []);

    const resolveEffectiveUserId = useCallback(async (): Promise<string> => {
        let resolved = userId;
        if (!resolved || resolved.trim() === "") {
            try {
                const supabase = createClient();
                const { data: { user } } = await supabase.auth.getUser();
                resolved = user?.id || "";
            } catch {
                resolved = "";
            }
        }
        if (!resolved || resolved.trim() === "") {
            throw new Error("[Orchestrator] User ID is missing or empty; cannot derive file AAD for encrypted operations.");
        }
        return resolved.trim();
    }, [userId]);

    // --- Sync Hook Integration ---
    const syncHookRef = useRef<UseSyncReturn | null>(null);
    const pendingLocalSyncRef = useRef<boolean>(false);

    /**
     * Persists accepted ghost hunk content immediately to local IndexedDB (localRevision += 1)
     * and schedules coalesced server synchronization via useEditorAutosave (800ms–1000ms debounce).
     */
    const persistAcceptedHunkIncrementally = useCallback(
        (updatedContent: string) => {
            editorContentRef.current = updatedContent;
            setContent(updatedContent);
            editorGenerationRef.current += 1;
            localRevisionRef.current += 1;
            const nextLocalRevision = localRevisionRef.current;
            isDirtyRef.current = true;

            const persistToLocalIDB = async () => {
                const sh = syncHookRef.current;
                if (!sh || typeof sh.saveLocal !== "function") return;

                let contentToStore = updatedContent;
                let metaToStore = fileEncryptionMetadataRef.current;

                if (isEncryptedRef.current) {
                    if (!sessionKeyStore.hasMasterKey()) {
                        pendingLocalSyncRef.current = true;
                        return;
                    }
                    try {
                        const effectiveUid = await resolveEffectiveUserId();
                        const encrypted = await SyncCryptoGateway.encryptOutbound(
                            fileIdRef.current,
                            updatedContent,
                            effectiveUid
                        );
                        contentToStore = encrypted.ciphertextBase64;
                        metaToStore = encrypted.encryptionMetadata;
                        fileEncryptionMetadataRef.current = metaToStore;
                    } catch (encErr) {
                        console.error("[Orchestrator] Failed to encrypt accepted hunk for local IDB:", encErr);
                        pendingLocalSyncRef.current = true;
                        return;
                    }
                }

                try {
                    await sh.saveLocal({
                        id: fileIdRef.current,
                        content: contentToStore,
                        title,
                        version: fileVersionRef.current,
                        etag: fileEtagRef.current || "",
                        isEncrypted: isEncryptedRef.current,
                        encryptionMetadata: metaToStore,
                        isDirty: true,
                        localRevision: nextLocalRevision,
                    });
                    pendingLocalSyncRef.current = false;
                } catch (idbErr) {
                    console.error("[Orchestrator] Local IDB persistence failed on hunk acceptance:", idbErr);
                    pendingLocalSyncRef.current = true;
                }
            };

            void persistToLocalIDB();

            // Schedule coalesced server save via debounced autosave (800ms–1000ms)
            isAcceptingHunkRef.current = true;
            try {
                autosaveRef.current?.handleEditorChange(updatedContent);
            } finally {
                isAcceptingHunkRef.current = false;
            }
        },
        [resolveEffectiveUserId, title]
    );

    // --- Architectural Agent Stream Hook Integration ---
    const aiStream = useAIStream({
        fileId,
        workspaceId: workspaceTabs?.activeWorkspaceId || undefined,
        projectId: projectId || fileId,
        userId,
        getEditor: () => adapterRef.current,
        getLiveContent: () => {
            const anyAdapter = adapterRef.current as (EditorAdapter & { getContent?: () => string }) | null;
            if (typeof anyAdapter?.getContent === "function") {
                return anyAdapter.getContent();
            }
            if (typeof adapterRef.current?.getValue === "function") {
                return adapterRef.current.getValue();
            }
            return editorContentRef.current;
        },
        isEncrypted: () => isEncryptedRef.current,
        allowAIOnEncryptedFiles: () => allowAIOnEncryptedFilesRef.current,
        isVaultUnlocked: () => sessionKeyStore.isVaultUnlocked(),
        onVaultLocked: () => {
            setIsVaultLocked(true);
            setIsUnlockModalOpen(true);
        },
        onHunkAccepted: (updatedContent) => {
            persistAcceptedHunkIncrementally(updatedContent);
        },
        onAllHunksAccepted: (updatedContent) => {
            persistAcceptedHunkIncrementally(updatedContent);
        },
        onError: (err) => {
            setError(err.message);
        },
        getLatestVersion: () => fileVersionRef.current,
        getLatestETag: () => fileEtagRef.current,
        onProgrammaticTransaction: (fn) => {
            isProgrammaticUpdateRef.current = true;
            try {
                fn();
            } finally {
                isProgrammaticUpdateRef.current = false;
            }
        },
    });

    // Vault Unlock Handler: Decrypts pending payload and hydrates editor
    const handleVaultUnlocked = useCallback(async () => {
        setIsVaultLocked(false);
        setIsUnlockModalOpen(false);

        let pending = pendingEncryptedPayloadRef.current;
        if (!pending && isEncryptedRef.current) {
            const localFile = syncHookRef.current?.isInitialized
                ? await syncHookRef.current.loadLocal(fileId)
                : null;
            if (localFile && localFile.content) {
                pending = {
                    content: localFile.content,
                    metadata: localFile.encryptionMetadata || fileEncryptionMetadataRef.current,
                    title: localFile.title || title,
                    version: localFile.version || fileVersionRef.current,
                    etag: localFile.etag || fileEtagRef.current,
                };
            } else {
                try {
                    const remoteRes = await getFile(fileId);
                    if (remoteRes && remoteRes.success && remoteRes.data) {
                        pending = {
                            content: remoteRes.data.content || "",
                            metadata: remoteRes.data.encryptionMetadata || fileEncryptionMetadataRef.current,
                            title: remoteRes.data.title || title,
                            version: remoteRes.data.version || fileVersionRef.current,
                            etag: remoteRes.data.etag || fileEtagRef.current,
                        };
                    }
                } catch (fetchErr) {
                    console.error("[Orchestrator] Failed to fetch remote file in handleVaultUnlocked:", fetchErr);
                }
            }
        }

        if (!pending) {
            hydratedRef.current = true;
            setHydration("ready");
            if (adapterRef.current) adapterRef.current.setEditable(true);
            return;
        }

        const masterKey = sessionKeyStore.getMasterKeyRaw();
        let contentToDisplay = pending.content;

        if (masterKey && pending.content) {
            try {
                const effectiveUid = await resolveEffectiveUserId();
                const inbound = await SyncCryptoGateway.decryptInbound({
                    fileId,
                    content: pending.content,
                    isEncrypted: true,
                    encryptionMetadata: pending.metadata,
                    userId: effectiveUid,
                });

                if (inbound.status === "decrypted") {
                    contentToDisplay = inbound.content;
                } else {
                    console.error("[Orchestrator] Decryption failed upon vault unlock (LUGX-048):", inbound.error);
                    setError("تعذّر فك تشفير محتوى الملف (بيانات تالفة أو مفتاح غير صالح).");
                    setHydration("fatal");
                    hydratedRef.current = false;
                    if (adapterRef.current) adapterRef.current.setEditable(false);
                    return;
                }
            } catch (err) {
                console.error("[Orchestrator] Decryption error upon vault unlock (LUGX-048):", err);
                setError("تعذّر فك تشفير محتوى الملف (بيانات تالفة أو مفتاح غير صالح).");
                setHydration("fatal");
                hydratedRef.current = false;
                if (adapterRef.current) adapterRef.current.setEditable(false);
                return;
            }
        }

        setTitle(pending.title);
        fileVersionRef.current = pending.version;
        setServerVersion(pending.version);
        fileEtagRef.current = pending.etag;
        setServerEtag(pending.etag);
        editorGenerationRef.current += 1;
        editorContentRef.current = contentToDisplay;
        setContent(contentToDisplay);

        isProgrammaticUpdateRef.current = true;
        try {
            adapterRef.current?.setValue(contentToDisplay);
        } finally {
            isProgrammaticUpdateRef.current = false;
        }

        hydratedRef.current = true;
        setHydration("ready");
        if (adapterRef.current) adapterRef.current.setEditable(true);
        pendingEncryptedPayloadRef.current = null;
    }, [fileId, resolveEffectiveUserId, title]);

    const conflictHook = useEditorConflict({
        fileId,
        userId,
        getTitle: () => title,
        setTitle,
        getBaseContent: () => baseContentRef.current,
        getVersion: () => fileVersionRef.current,
        setVersion: (v) => {
            fileVersionRef.current = v;
            setServerVersion(v);
        },
        getEtag: () => fileEtagRef.current,
        setEtag: (e) => {
            fileEtagRef.current = e;
            setServerEtag(e);
        },
        markServerPersisted,
        getEditorContent: () => editorContentRef.current,
        setEditorContent: (c) => {
            editorContentRef.current = c;
            setContent(c);
        },
        getAdapter: () => adapterRef.current,
        isProgrammaticUpdate: () => isProgrammaticUpdateRef.current,
        setProgrammaticUpdate: (val) => {
            isProgrammaticUpdateRef.current = val;
        },
        incrementEditorGeneration: () => {
            editorGenerationRef.current += 1;
        },
        isDirty: () => isDirtyRef.current,
        markClean,
        markDirty,
        cancelAutosave,
        isAIActive: () =>
            aiStream.status === "running_graph" ||
            aiStream.status === "streaming_hunks" ||
            aiStream.status === "awaiting_hitl",
        isHydrated: () => hydratedRef.current,
        setHydration,
        setPendingRemoteUpdate: (p) => {
            pendingRemoteUpdateRef.current = p;
        },
        setPendingEncryptedPayload: (p) => {
            pendingEncryptedPayloadRef.current = p;
        },
        isEncrypted: () => isEncryptedRef.current,
        setIsEncrypted: (val) => {
            isEncryptedRef.current = val;
            setIsEncrypted(val);
        },
        getEncryptionMetadata: () => fileEncryptionMetadataRef.current,
        setEncryptionMetadata: (meta) => {
            fileEncryptionMetadataRef.current = meta;
        },
        setIsVaultLocked,
        setIsUnlockModalOpen,
        handleVaultUnlocked,
        saveLocal: async (payload) => {
            if (syncHookRef.current?.isInitialized) {
                await syncHookRef.current.saveLocal(payload);
            }
        },
        loadLocal: async (id) => {
            return syncHookRef.current?.isInitialized ? await syncHookRef.current.loadLocal(id) : null;
        },
        isSyncInitialized: () => syncHookRef.current?.isInitialized ?? false,
        setError,
        onNavigate,
        resolveEffectiveUserId,
    });
    const { isBlockedByConflict, handle412Conflict } = conflictHook;

    /**
     * Persists a clean baseline document state to IndexedDB as an authoritative baseSnapshot (REQ-LF-AUTH 3.3.4).
     */
    const persistClean = useCallback(
        async (
            cleanPlaintextContent: string,
            version: number,
            etag: string | null,
            docTitle: string,
            parentFolderId?: string | null,
            encrypted?: boolean,
            encryptionMeta?: FileEncryptionMetadata | null,
            rawEncryptedContent?: string | null
        ) => {
            const targetFileId = fileIdRef.current;
            const targetLocalRevision = localRevisionRef.current;

            baseContentRef.current = cleanPlaintextContent;
            const isEnc = encrypted ?? isEncryptedRef.current;
            if (rawEncryptedContent) {
                baseEncryptedContentRef.current = rawEncryptedContent;
            } else if (!isEnc) {
                baseEncryptedContentRef.current = null;
            }

            const sh = syncHookRef.current;
            if (!sh?.isInitialized) {
                return;
            }

            let storageContent = cleanPlaintextContent;
            let metaToStore = encryptionMeta ?? fileEncryptionMetadataRef.current;

            if (isEnc) {
                if (rawEncryptedContent) {
                    storageContent = rawEncryptedContent;
                    baseEncryptedContentRef.current = rawEncryptedContent;
                } else if (sessionKeyStore.hasMasterKey()) {
                    try {
                        const effectiveUid = await resolveEffectiveUserId();
                        const encResult = await SyncCryptoGateway.encryptOutbound(
                            targetFileId,
                            cleanPlaintextContent,
                            effectiveUid
                        );
                        storageContent = encResult.ciphertextBase64;
                        metaToStore = encResult.encryptionMetadata;
                        fileEncryptionMetadataRef.current = metaToStore;
                        baseEncryptedContentRef.current = storageContent;
                    } catch (encErr) {
                        console.error("[Orchestrator] Failed to encrypt clean baseline for IDB:", encErr);
                        return;
                    }
                } else {
                    return;
                }
            }

            if (isDirtyRef.current || fileIdRef.current !== targetFileId) {
                return;
            }

            try {
                await sh.saveLocal({
                    id: targetFileId,
                    content: storageContent,
                    title: docTitle,
                    parentFolderId: parentFolderId ?? parentFolderIdRef.current,
                    version,
                    etag: etag || "",
                    isEncrypted: isEnc,
                    encryptionMetadata: metaToStore,
                    isDirty: false,
                    localRevision: targetLocalRevision,
                });
                if (!isDirtyRef.current && fileIdRef.current === targetFileId) {
                    initialBaselinePersistedRef.current = true;
                }
            } catch (err) {
                console.error("[Orchestrator] Failed to persist clean baseline:", err);
            }
        },
        [resolveEffectiveUserId]
    );

    /**
     * Conditional state flush from React memory to IndexedDB on conflict or server fetch (REQ-COND-FLUSH 4.2.1).
     * Stops the 1,000ms debounce timer and guarantees baseSnapshot preservation without duplicate encryption calls.
     */
    const flushDirtyEditorStateToIDB = useCallback(
        async (targetFileId?: string): Promise<boolean> => {
            if (
                !isDirtyRef.current ||
                !hydratedRef.current ||
                !fileIdRef.current ||
                (targetFileId && targetFileId !== fileIdRef.current)
            ) {
                return false;
            }

            // Cancel active debounce timer immediately
            autosaveRef.current?.cancelAutosave();

            // Read live plaintext content
            const liveContent = adapterRef.current
                ? adapterRef.current.getValue()
                : editorContentRef.current || content;
            editorContentRef.current = liveContent;
            setContent(liveContent);

            const sh = syncHookRef.current;
            if (!sh?.isInitialized) {
                return false;
            }

            let storageContent = liveContent;
            let metaToStore = fileEncryptionMetadataRef.current;

            if (isEncryptedRef.current) {
                if (!sessionKeyStore.hasMasterKey()) {
                    console.warn(
                        `[Orchestrator] Conditional flush skipped for encrypted file ${fileIdRef.current}: vault is locked (LUGX-004).`
                    );
                    return false;
                }

                try {
                    const effectiveUid = await resolveEffectiveUserId();
                    const encLive = await SyncCryptoGateway.encryptOutbound(
                        fileIdRef.current,
                        liveContent,
                        effectiveUid
                    );
                    storageContent = encLive.ciphertextBase64;
                    metaToStore = encLive.encryptionMetadata;
                    fileEncryptionMetadataRef.current = metaToStore;
                } catch (err) {
                    console.error("[Orchestrator] Failed to encrypt outbound payload during conditional flush:", err);
                    return false;
                }
            }

            const baseSnapshotPayload = isEncryptedRef.current
                ? baseEncryptedContentRef.current
                    ? {
                          content: baseEncryptedContentRef.current,
                          version: fileVersionRef.current,
                          etag: fileEtagRef.current || "",
                          title: titleRef.current || title,
                          parentFolderId: parentFolderIdRef.current,
                          isEncrypted: true,
                          encryptionMetadata: metaToStore,
                      }
                    : undefined
                : {
                      content: baseContentRef.current || liveContent,
                      version: fileVersionRef.current,
                      etag: fileEtagRef.current || "",
                      title: titleRef.current || title,
                      parentFolderId: parentFolderIdRef.current,
                      isEncrypted: false,
                      encryptionMetadata: null,
                  };

            try {
                await sh.saveLocal({
                    id: fileIdRef.current,
                    title: titleRef.current || title,
                    content: storageContent,
                    parentFolderId: parentFolderIdRef.current,
                    version: fileVersionRef.current,
                    etag: fileEtagRef.current || "",
                    isEncrypted: isEncryptedRef.current,
                    encryptionMetadata: metaToStore,
                    isDirty: true,
                    localRevision: localRevisionRef.current,
                    baseSnapshot: baseSnapshotPayload,
                });
                return true;
            } catch (err) {
                console.error("[Orchestrator] Conditional flush to IDB failed:", err);
                return false;
            }
        },
        [content, title, resolveEffectiveUserId]
    );

    const syncHook = useSync({
        userId: userId || "",
        autoSyncInterval: 30000,
        onConflict: conflictHook.handleSyncConflict,
        onRemoteUpdate: conflictHook.handleRemoteUpdate,
        onBeforePullConflictCheck: async (targetFileId: string) => {
            const flushed = await flushDirtyEditorStateToIDB(targetFileId);
            if (flushed && !isBlockedByConflict()) {
                setTimeout(() => {
                    if (
                        !isBlockedByConflict() &&
                        isDirtyRef.current &&
                        fileIdRef.current === targetFileId
                    ) {
                        const live = adapterRef.current ? adapterRef.current.getValue() : editorContentRef.current || content;
                        void executeServerWriteRef.current?.(live, targetFileId);
                    }
                }, 0);
            }
            return flushed;
        },
    });
    useLayoutEffect(() => {
        syncHookRef.current = syncHook;
    }, [syncHook]);

    // Initial Baseline Persistence Effect (REQ-LF-AUTH Section 3.3.4)
    useEffect(() => {
        if (
            syncHook.isInitialized &&
            fileId &&
            hydratedRef.current &&
            !isDirtyRef.current &&
            !initialBaselinePersistedRef.current &&
            fileVersionRef.current > 0
        ) {
            void persistClean(
                baseContentRef.current || editorContentRef.current || content,
                fileVersionRef.current,
                fileEtagRef.current,
                titleRef.current || title,
                parentFolderIdRef.current,
                isEncryptedRef.current,
                fileEncryptionMetadataRef.current
            );
        }
    }, [
        syncHook.isInitialized,
        hydration,
        fileId,
        content,
        title,
        persistClean,
    ]);

    // Write State Computation
    const writeState: WriteStateType = conflictHook.isResolvingConflict
        ? "resolving_conflict"
        : isSaving
          ? "saving"
          : syncHook.status === "syncing"
            ? "syncing"
            : syncHook.status === "stopped"
              ? "stopped"
              : "idle";

    /**
     * AutoSave Suspension Invariants Gate & Callbacks
     */
    const isBlocked = useCallback((): boolean => {
        if (isProgrammaticUpdateRef.current) return true;
        if (hydratedRef.current !== true) return true;
        if (isBlockedByConflict()) return true;
        if (syncHook.status === "stopped") return true;
        return false;
    }, [isBlockedByConflict, syncHook.status]);

    /**
     * Write lock is active only while the agent graph or hunk stream is actively running.
     * During `preview_ready`, `isWriteLocked` MUST be false so incremental hunk acceptances
     * can coalesce and persist via `useEditorAutosave`.
     */
    const isWriteLocked =
        aiStream.status === "running_graph" ||
        aiStream.status === "streaming_hunks";

    const flushOnUnmount = useCallback(
        (contentToFlush: string, targetFileId: string) => {
            if (!syncHookRef.current?.isInitialized) return;

            const performFlush = async () => {
                let contentToSave = contentToFlush;
                let metaToSave = fileEncryptionMetadataRef.current;

                if (isEncryptedRef.current) {
                    if (!sessionKeyStore.hasMasterKey()) {
                        console.warn(
                            `[Orchestrator] Unmount flush skipped for encrypted file ${targetFileId}: vault is locked, refusing to persist plaintext tagged as encrypted (LUGX-004).`
                        );
                        return;
                    }

                    try {
                        const effectiveUid = await resolveEffectiveUserId();
                        const encrypted = await SyncCryptoGateway.encryptOutbound(
                            targetFileId,
                            contentToFlush,
                            effectiveUid
                        );
                        contentToSave = encrypted.ciphertextBase64;
                        metaToSave = encrypted.encryptionMetadata;
                    } catch (err) {
                        console.error("[Orchestrator] Failed to encrypt outbound payload during unmount flush:", err);
                        return;
                    }
                }

                const baseSnapshotPayload = isEncryptedRef.current
                    ? baseEncryptedContentRef.current
                        ? {
                              content: baseEncryptedContentRef.current,
                              version: fileVersionRef.current,
                              etag: fileEtagRef.current || "",
                              title: titleRef.current || title,
                              parentFolderId: parentFolderIdRef.current,
                              isEncrypted: true,
                              encryptionMetadata: metaToSave,
                          }
                        : undefined
                    : {
                          content: baseContentRef.current || contentToFlush,
                          version: fileVersionRef.current,
                          etag: fileEtagRef.current || "",
                          title: titleRef.current || title,
                          parentFolderId: parentFolderIdRef.current,
                          isEncrypted: false,
                          encryptionMetadata: null,
                      };

                try {
                    await syncHookRef.current?.saveLocal({
                        id: targetFileId,
                        content: contentToSave,
                        title: titleRef.current || title,
                        parentFolderId: parentFolderIdRef.current,
                        version: fileVersionRef.current,
                        etag: fileEtagRef.current || "",
                        isEncrypted: isEncryptedRef.current,
                        encryptionMetadata: metaToSave,
                        isDirty: true,
                        localRevision: localRevisionRef.current,
                        baseSnapshot: baseSnapshotPayload,
                    });
                } catch (err) {
                    console.warn("[Orchestrator] Unmount flush error:", err);
                }
            };

            void performFlush();
        },
        [title, resolveEffectiveUserId]
    );

    const onUserEdit = useCallback(
        (editedContent: string) => {
            const isActivelyStreaming =
                aiStream.status === "running_graph" ||
                aiStream.status === "streaming_hunks";

            if (isActivelyStreaming && !isAcceptingHunkRef.current) {
                const ghostHunks =
                    typeof adapterRef.current?.getGhostHunks === "function"
                        ? adapterRef.current.getGhostHunks()
                        : [];
                const ghostRange =
                    typeof adapterRef.current?.getGhostRange === "function"
                        ? adapterRef.current.getGhostRange()
                        : null;

                if (
                    ghostHunks.length === 0 &&
                    !ghostRange &&
                    aiStream.activeGhostHunksCount > 0
                ) {
                    aiStream.stopStream();
                }
            }

            sessionKeyStore.touch();
            editorContentRef.current = editedContent;
            setContent(editedContent);
            editorGenerationRef.current += 1;
        },
        [aiStream]
    );

    /**
     * Centralized Server Write with ETag & Version Precondition Guard
     */
    const executeServerWrite = useCallback(
        async (contentArg?: string, targetFileId?: string) => {
            const activeTargetId = targetFileId || fileId;
            if (activeTargetId !== fileIdRef.current) {
                return;
            }
            if (!hydratedRef.current) {
                return;
            }
            if (isBlocked() || isWriteLocked) {
                return;
            }

            setIsSaving(true);

            const plaintextToSave = contentArg ?? editorContentRef.current ?? "";
            let contentToSend = plaintextToSave;
            let metaToSend = fileEncryptionMetadataRef.current;

            try {
                if (isEncryptedRef.current) {
                    const masterKey = sessionKeyStore.getMasterKeyRaw();
                    if (!masterKey) {
                        setIsSaving(false);
                        setError("الخزنة مقفلة. يرجى فتح الخزنة لحفظ التعديلات المشفرة بأمان.");
                        setIsVaultLocked(true);
                        setIsUnlockModalOpen(true);
                        return;
                    }

                    const effectiveUid = await resolveEffectiveUserId();
                    const encResult = await SyncCryptoGateway.encryptOutbound(
                        fileId,
                        contentToSend,
                        effectiveUid
                    );
                    contentToSend = encResult.ciphertextBase64;
                    metaToSend = encResult.encryptionMetadata;
                    fileEncryptionMetadataRef.current = metaToSend;
                }

                const saveRes = isEncryptedRef.current
                    ? await toggleFileEncryption(fileId, true, contentToSend, metaToSend, {
                          expectedVersion: fileVersionRef.current,
                          expectedETag: fileEtagRef.current || undefined,
                      })
                    : await updateFileContent(fileId, contentToSend, {
                          expectedVersion: fileVersionRef.current,
                          expectedETag: fileEtagRef.current || undefined,
                      });

                if (saveRes.success && saveRes.version) {
                    fileVersionRef.current = saveRes.version;
                    setServerVersion(saveRes.version);
                    fileEtagRef.current = saveRes.etag || null;
                    setServerEtag(saveRes.etag || null);
                    editorGenerationRef.current += 1;
                    setLastSaved(new Date());
                    markClean();
                    baseContentRef.current = plaintextToSave;
                    baseEncryptedContentRef.current = isEncryptedRef.current ? contentToSend : null;
                    initialBaselinePersistedRef.current = true;

                    if (syncHook.isInitialized) {
                        await syncHook.saveLocal({
                            id: fileId,
                            content: isEncryptedRef.current ? contentToSend : plaintextToSave,
                            title,
                            parentFolderId: parentFolderIdRef.current,
                            version: saveRes.version,
                            etag: saveRes.etag || fileEtagRef.current || "",
                            isEncrypted: isEncryptedRef.current,
                            encryptionMetadata: metaToSend,
                            isDirty: false,
                            localRevision: localRevisionRef.current,
                        });
                    }

                    broadcastCrossTabEvent({
                        type: "file_saved",
                        fileId,
                        version: saveRes.version,
                        etag: saveRes.etag || undefined,
                    });
                } else if (saveRes.status === "conflict" && saveRes.serverVersion) {
                    autosaveRef.current?.cancelAutosave();
                    await flushDirtyEditorStateToIDB(fileIdRef.current);
                    await handle412Conflict(
                        saveRes.serverVersion,
                        plaintextToSave,
                        {
                            contentToSend,
                            metaToSend,
                        }
                    );
                } else {
                    if (syncHook.isInitialized) {
                        await syncHook.saveLocal({
                            id: fileId,
                            content: isEncryptedRef.current ? contentToSend : plaintextToSave,
                            title,
                            version: fileVersionRef.current,
                            etag: fileEtagRef.current || "",
                            isEncrypted: isEncryptedRef.current,
                            encryptionMetadata: metaToSend,
                            isDirty: true,
                            localRevision: localRevisionRef.current,
                        });
                    }
                }
            } catch (saveErr) {
                console.warn("[Orchestrator] Save failed, saving dirty to IndexedDB:", saveErr);
                if (syncHook.isInitialized) {
                    if (isEncryptedRef.current && (!metaToSend?.iv || contentToSend === plaintextToSave)) {
                        return;
                    }
                    try {
                        await syncHook.saveLocal({
                            id: fileId,
                            content: isEncryptedRef.current ? contentToSend : plaintextToSave,
                            title,
                            version: fileVersionRef.current,
                            etag: fileEtagRef.current || "",
                            isEncrypted: isEncryptedRef.current,
                            encryptionMetadata: metaToSend,
                            isDirty: true,
                            localRevision: localRevisionRef.current,
                        });
                    } catch (dirtySaveErr) {
                        console.error("[Orchestrator] Fallback dirty save to IndexedDB failed:", dirtySaveErr);
                    }
                }
            } finally {
                setIsSaving(false);
            }
        },
        [fileId, title, isBlocked, isWriteLocked, syncHook, resolveEffectiveUserId, markClean, handle412Conflict]
    );

    useLayoutEffect(() => {
        executeServerWriteRef.current = executeServerWrite;
    }, [executeServerWrite]);

    const autosave = useEditorAutosave({
        fileId,
        isWriteLocked,
        isBlocked,
        persist: executeServerWrite,
        flushOnUnmount,
        getContent: () => {
            if (typeof editorContentRef.current === "string" && editorContentRef.current.length > 0) {
                return editorContentRef.current;
            }
            const adapterVal = adapterRef.current?.getValue();
            if (typeof adapterVal === "string" && adapterVal.length > 0) {
                return adapterVal;
            }
            return editorContentRef.current ?? adapterVal ?? null;
        },
        onUserEdit,
    });

    useLayoutEffect(() => {
        autosaveRef.current = autosave;
    });

    useEffect(() => {
        isDirtyRef.current = autosave.isDirty;
    }, [autosave.isDirty]);

    const handleEditorChange = useCallback(
        (newContent: string) => {
            if (isProgrammaticUpdateRef.current) return;
            autosave.handleEditorChange(newContent);
        },
        [autosave]
    );

    // Initial Load - Offline-First with Background Server Sync
    useEffect(() => {
        let cancelled = false;

        async function loadInitialFile() {
            if (loadedFileIdRef.current === fileId) return;

            hydratedRef.current = false;
            loadFailureRef.current = false;
            setHydration("hydrating");
            if (adapterRef.current) {
                adapterRef.current.setEditable(false);
            }

            const sh = syncHookRef.current;
            let localBaseline: LocalBaseline | null = null;
            let localFile: IDBFile | null = null;
            let isVaultLockedExit = false;
            let isFatalExit = false;

            try {
                // Step 1: instant paint from IndexedDB (offline-first).
                if (sh?.isInitialized) {
                    localFile = await sh.loadLocal(fileId);
                    if (!cancelled && localFile) {
                        parentFolderIdRef.current = localFile.parentFolderId ?? null;
                        const fileIsEncrypted = !!localFile.isEncrypted;
                        isEncryptedRef.current = fileIsEncrypted;
                        setIsEncrypted(fileIsEncrypted);
                        fileEncryptionMetadataRef.current = localFile.encryptionMetadata || null;
                        if (typeof localFile.localRevision === "number") {
                            localRevisionRef.current = localFile.localRevision;
                        }

                        if (fileIsEncrypted && !sessionKeyStore.hasMasterKey()) {
                            isVaultLockedExit = true;
                            pendingEncryptedPayloadRef.current = {
                                content: localFile.content || "",
                                metadata: localFile.encryptionMetadata || null,
                                title: localFile.title,
                                version: localFile.version || 1,
                                etag: localFile.etag || null,
                            };
                            setTitle(localFile.title);
                            setIsVaultLocked(true);
                            setIsUnlockModalOpen(true);
                            setHydration("vault_locked");
                            if (adapterRef.current) adapterRef.current.setEditable(false);
                            return;
                        }

                        let initialContent = localFile.content || "";
                        if (fileIsEncrypted && initialContent) {
                            try {
                                const effectiveUid = await resolveEffectiveUserId();
                                const inbound = await SyncCryptoGateway.decryptInbound({
                                    fileId,
                                    content: initialContent,
                                    isEncrypted: true,
                                    encryptionMetadata: localFile.encryptionMetadata || null,
                                    userId: effectiveUid,
                                });

                                if (inbound.status === "decrypted") {
                                    initialContent = inbound.content;
                                    if (inbound.encryptionMetadata) {
                                        fileEncryptionMetadataRef.current = inbound.encryptionMetadata;
                                    }
                                } else if (inbound.status === "locked") {
                                    isVaultLockedExit = true;
                                    pendingEncryptedPayloadRef.current = {
                                        content: localFile.content || "",
                                        metadata: localFile.encryptionMetadata || null,
                                        title: localFile.title,
                                        version: localFile.version || 1,
                                        etag: localFile.etag || null,
                                    };
                                    setTitle(localFile.title);
                                    setIsVaultLocked(true);
                                    setIsUnlockModalOpen(true);
                                    setHydration("vault_locked");
                                    if (adapterRef.current) adapterRef.current.setEditable(false);
                                    return;
                                } else {
                                    setError("تعذّر فك تشفير محتوى الملف المحلي (بيانات تالفة أو مفتاح غير صالح).");
                                    isFatalExit = true;
                                    setHydration("fatal");
                                    hydratedRef.current = false;
                                    if (adapterRef.current) adapterRef.current.setEditable(false);
                                    return;
                                }
                            } catch {
                                setError("تعذّر فك تشفير محتوى الملف المحلي (بيانات تالفة أو مفتاح غير صالح).");
                                isFatalExit = true;
                                setHydration("fatal");
                                hydratedRef.current = false;
                                if (adapterRef.current) adapterRef.current.setEditable(false);
                                return;
                            }
                        }

                        if (localFile.isDirty) {
                            isDirtyRef.current = true;
                            autosaveRef.current?.markDirty();

                            let basePlaintext = initialContent;
                            if (localFile.baseSnapshot?.content) {
                                baseEncryptedContentRef.current = fileIsEncrypted ? localFile.baseSnapshot.content : null;
                                if (fileIsEncrypted && sessionKeyStore.hasMasterKey()) {
                                    try {
                                        const effectiveUid = await resolveEffectiveUserId();
                                        const baseInbound = await SyncCryptoGateway.decryptInbound({
                                            fileId,
                                            content: localFile.baseSnapshot.content,
                                            isEncrypted: true,
                                            encryptionMetadata: localFile.baseSnapshot.encryptionMetadata || localFile.encryptionMetadata || null,
                                            userId: effectiveUid,
                                        });
                                        if (baseInbound.status === "decrypted") {
                                            basePlaintext = baseInbound.content;
                                        }
                                    } catch {
                                        basePlaintext = initialContent;
                                    }
                                } else {
                                    basePlaintext = localFile.baseSnapshot.content;
                                }
                            } else {
                                baseEncryptedContentRef.current = fileIsEncrypted ? (localFile.content || null) : null;
                            }
                            baseContentRef.current = basePlaintext;
                            initialBaselinePersistedRef.current = true;
                        } else {
                            baseContentRef.current = initialContent;
                            baseEncryptedContentRef.current = fileIsEncrypted ? (localFile.content || null) : null;
                            initialBaselinePersistedRef.current = true;
                        }

                        localBaseline = {
                            version: localFile.baseSnapshot?.version ?? localFile.version ?? 1,
                            etag: localFile.baseSnapshot?.etag ?? localFile.etag ?? null,
                            content: baseContentRef.current || initialContent,
                        };
                        setTitle(localFile.title);
                        fileVersionRef.current = localFile.version || 1;
                        setServerVersion(localFile.version || 1);
                        fileEtagRef.current = localFile.etag || null;
                        setServerEtag(localFile.etag || null);
                        editorGenerationRef.current += 1;
                        editorContentRef.current = initialContent;
                        setContent(initialContent);

                        isProgrammaticUpdateRef.current = true;
                        try {
                            adapterRef.current?.setValue(initialContent);
                        } finally {
                            isProgrammaticUpdateRef.current = false;
                        }
                    }
                }

                // Step 2: background authoritative fetch + reconciliation.
                let result: Awaited<ReturnType<typeof getFile>> | null = null;
                try {
                    result = await getFile(fileId);
                } catch (fetchErr) {
                    console.warn("[Orchestrator] Authoritative getFile failed with network error:", fetchErr);
                }
                if (cancelled) return;

                if (!result || !(result.success && result.data)) {
                    const localNow = await sh?.loadLocal(fileId);
                    if (!localNow && !isDirtyRef.current) {
                        loadFailureRef.current = true;
                    }
                } else {
                    const data = result.data;
                    parentFolderIdRef.current = data.parentFolderId ?? null;
                    const remoteIsEncrypted = !!data.isEncrypted;
                    isEncryptedRef.current = remoteIsEncrypted;
                    setIsEncrypted(remoteIsEncrypted);
                    fileEncryptionMetadataRef.current = data.encryptionMetadata || null;

                    setTitle(data.title);
                    const remoteVersion = data.version ?? 1;
                    const remoteEtag = data.etag ?? null;
                    let safeContent = data.content || "";

                    if (remoteIsEncrypted) {
                        if (!sessionKeyStore.hasMasterKey()) {
                            isVaultLockedExit = true;
                            pendingEncryptedPayloadRef.current = {
                                content: safeContent,
                                metadata: data.encryptionMetadata,
                                title: data.title,
                                version: remoteVersion,
                                etag: remoteEtag,
                            };
                            setIsVaultLocked(true);
                            setIsUnlockModalOpen(true);
                            setHydration("vault_locked");
                            if (adapterRef.current) adapterRef.current.setEditable(false);
                            return;
                        }

                        if (safeContent) {
                            try {
                                const effectiveUid = await resolveEffectiveUserId();
                                const inbound = await SyncCryptoGateway.decryptInbound({
                                    fileId,
                                    content: safeContent,
                                    isEncrypted: true,
                                    encryptionMetadata: data.encryptionMetadata || null,
                                    userId: effectiveUid,
                                });

                                if (inbound.status === "decrypted") {
                                    safeContent = inbound.content;
                                    if (inbound.encryptionMetadata) {
                                        fileEncryptionMetadataRef.current = inbound.encryptionMetadata;
                                    }
                                } else if (inbound.status === "locked") {
                                    isVaultLockedExit = true;
                                    pendingEncryptedPayloadRef.current = {
                                        content: data.content || "",
                                        metadata: data.encryptionMetadata,
                                        title: data.title,
                                        version: remoteVersion,
                                        etag: remoteEtag,
                                    };
                                    setIsVaultLocked(true);
                                    setIsUnlockModalOpen(true);
                                    setHydration("vault_locked");
                                    if (adapterRef.current) adapterRef.current.setEditable(false);
                                    return;
                                } else {
                                    setError("تعذّر فك تشفير محتوى الملف من الخادم (بيانات تالفة أو مفتاح غير صالح).");
                                    isFatalExit = true;
                                    setHydration("fatal");
                                    hydratedRef.current = false;
                                    if (adapterRef.current) adapterRef.current.setEditable(false);
                                    return;
                                }
                            } catch {
                                setError("تعذّر فك تشفير محتوى الملف من الخادم (بيانات تالفة أو مفتاح غير صالح).");
                                isFatalExit = true;
                                setHydration("fatal");
                                hydratedRef.current = false;
                                if (adapterRef.current) adapterRef.current.setEditable(false);
                                return;
                            }
                        }
                    }

                    if (isDirtyRef.current) {
                        await flushDirtyEditorStateToIDB(fileId);
                        if (sh?.isInitialized) {
                            const refreshedLocal = await sh.loadLocal(fileId);
                            if (refreshedLocal) {
                                localFile = refreshedLocal;
                            }
                        }
                    }

                    const effectiveIsDirty = isDirtyRef.current || Boolean(localFile?.isDirty);

                    const decision = classifyRemoteUpdate({
                        localBaseline,
                        isDirty: effectiveIsDirty,
                        remoteVersion,
                        remoteEtag,
                        remoteContent: safeContent,
                    });

                    const adoptAnchors = () => {
                        fileVersionRef.current = remoteVersion;
                        setServerVersion(remoteVersion);
                        fileEtagRef.current = remoteEtag;
                        setServerEtag(remoteEtag);
                    };
                    const paintServer = () => {
                        editorGenerationRef.current += 1;
                        editorContentRef.current = safeContent;
                        setContent(safeContent);
                        isProgrammaticUpdateRef.current = true;
                        try {
                            adapterRef.current?.setValue(safeContent);
                        } finally {
                            isProgrammaticUpdateRef.current = false;
                        }
                    };

                    switch (decision.action) {
                        case "bootstrap_server": {
                            adoptAnchors();
                            paintServer();
                            markServerPersisted(data.updatedAt);
                            markClean();
                            await persistClean(
                                safeContent,
                                remoteVersion,
                                remoteEtag,
                                data.title,
                                data.parentFolderId,
                                remoteIsEncrypted,
                                fileEncryptionMetadataRef.current,
                                data.content ?? undefined
                            );
                            break;
                        }
                        case "apply": {
                            adoptAnchors();
                            if (adapterRef.current?.getValue() !== safeContent) paintServer();
                            markServerPersisted(data.updatedAt);
                            await persistClean(
                                safeContent,
                                remoteVersion,
                                remoteEtag,
                                data.title,
                                data.parentFolderId,
                                remoteIsEncrypted,
                                fileEncryptionMetadataRef.current,
                                data.content ?? undefined
                            );
                            break;
                        }
                        case "adopt_metadata": {
                            adoptAnchors();
                            markServerPersisted(data.updatedAt);
                            await persistClean(
                                safeContent,
                                remoteVersion,
                                remoteEtag,
                                data.title,
                                data.parentFolderId,
                                remoteIsEncrypted,
                                fileEncryptionMetadataRef.current,
                                data.content ?? undefined
                            );
                            break;
                        }
                        case "adopt_metadata_keep_edits": {
                            const baseVersion = localFile?.baseSnapshot?.version ?? fileVersionRef.current;
                            const baseEtag = localFile?.baseSnapshot?.etag ?? fileEtagRef.current;
                            if (effectiveIsDirty && (remoteVersion !== baseVersion || (remoteEtag && remoteEtag !== baseEtag))) {
                                await conflictHook.handleRemoteUpdate({
                                    fileId,
                                    content: safeContent,
                                    etag: remoteEtag || "",
                                    version: remoteVersion,
                                    title: data.title,
                                    parentFolderId: data.parentFolderId,
                                    updatedAt: data.updatedAt ? new Date(data.updatedAt).toISOString() : new Date().toISOString(),
                                    isEncrypted: remoteIsEncrypted,
                                    encryptionMetadata: fileEncryptionMetadataRef.current,
                                });
                            } else {
                                adoptAnchors();
                            }
                            break;
                        }
                        case "keep_local": {
                            if (effectiveIsDirty && decision.reason === "dirty_local_divergent") {
                                await conflictHook.handleRemoteUpdate({
                                    fileId,
                                    content: safeContent,
                                    etag: remoteEtag || "",
                                    version: remoteVersion,
                                    title: data.title,
                                    parentFolderId: data.parentFolderId,
                                    updatedAt: data.updatedAt ? new Date(data.updatedAt).toISOString() : new Date().toISOString(),
                                    isEncrypted: remoteIsEncrypted,
                                    encryptionMetadata: fileEncryptionMetadataRef.current,
                                });
                            }
                            break;
                        }
                        default:
                            break;
                    }
                }
            } catch (fetchErr) {
                console.warn("[Orchestrator] Server fetch offline / failed:", fetchErr);
            } finally {
                if (cancelled) return;

                if (isVaultLockedExit) {
                    hydratedRef.current = false;
                    setHydration("vault_locked");
                    if (adapterRef.current) adapterRef.current.setEditable(false);
                    return;
                }

                if (isFatalExit) {
                    hydratedRef.current = false;
                    setHydration("fatal");
                    if (adapterRef.current) adapterRef.current.setEditable(false);
                    return;
                }

                loadedFileIdRef.current = fileId;

                const nothingUsable =
                    !localBaseline && !isDirtyRef.current && loadFailureRef.current;
                if (nothingUsable) {
                    setHydration("fatal");
                    setError(
                        "تعذّر تحميل الملف من الخادم ولا توجد نسخة محلية. تحقق من الاتصال ثم أعد المحاولة."
                    );
                    hydratedRef.current = false;
                    return;
                }

                hydratedRef.current = true;
                setHydration("ready");
                if (adapterRef.current) adapterRef.current.setEditable(true);

                if (pendingRemoteUpdateRef.current) {
                    const pending = pendingRemoteUpdateRef.current;
                    pendingRemoteUpdateRef.current = null;
                    void conflictHook.handleRemoteUpdate(pending);
                }
            }
        }

        if (!fileId || !currentAdapter) return;
        if (loadedFileIdRef.current === fileId || pipelineRef.current) return;
        const run = loadInitialFile();
        pipelineRef.current = run.finally(() => {
            pipelineRef.current = null;
        });

        return () => {
            cancelled = true;
        };
    }, [fileId, currentAdapter]);

    // Local SessionKeyStore lock/unlock lifecycle listener
    useEffect(() => {
        const unsubscribe = sessionKeyStore.subscribe((isUnlocked) => {
            if (!isUnlocked && isEncryptedRef.current) {
                autosaveRef.current?.cancelAutosave();
                setIsVaultLocked(true);
                setIsUnlockModalOpen(true);
                setHydration("vault_locked");
                editorContentRef.current = "";
                setContent("");
                if (adapterRef.current) {
                    runProgrammaticUpdate(() => adapterRef.current?.setValue(""));
                    adapterRef.current.setEditable(false);
                }
            }
        });
        return () => {
            unsubscribe();
        };
    }, [runProgrammaticUpdate]);

    // Navigation & Unload Guard
    useEffect(() => {
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            if (
                autosave.isDirty ||
                isSaving ||
                aiStream.status === "running_graph" ||
                aiStream.status === "streaming_hunks" ||
                aiStream.status === "preview_ready"
            ) {
                e.preventDefault();
                e.returnValue = "لديك تعديلات غير محفوظة، هل أنت متأكد من مغادرة الصفحة؟";
                return e.returnValue;
            }
        };

        window.addEventListener("beforeunload", handleBeforeUnload);
        return () => {
            window.removeEventListener("beforeunload", handleBeforeUnload);
        };
    }, [autosave.isDirty, isSaving, aiStream.status]);

    // Tab visibility & focus auto-healing for local IndexedDB durability
    useEffect(() => {
        const handleWakeup = async () => {
            if (
                typeof document !== "undefined" &&
                document.visibilityState === "visible" &&
                pendingLocalSyncRef.current &&
                syncHookRef.current?.isInitialized &&
                adapterRef.current
            ) {
                pendingLocalSyncRef.current = false;
                try {
                    if (isEncryptedRef.current) {
                        if (!sessionKeyStore.isVaultUnlocked()) {
                            pendingLocalSyncRef.current = true;
                            return;
                        }
                        const uid = await resolveEffectiveUserId();
                        const outbound = await SyncCryptoGateway.encryptOutbound(
                            fileId,
                            adapterRef.current.getValue(),
                            uid
                        );
                        await syncHookRef.current.saveLocal({
                            id: fileId,
                            content: outbound.ciphertextBase64,
                            title,
                            version: fileVersionRef.current,
                            etag: fileEtagRef.current || "",
                            isDirty: isDirtyRef.current,
                            isEncrypted: true,
                            encryptionMetadata: outbound.encryptionMetadata,
                            localRevision: localRevisionRef.current,
                        });
                    } else {
                        await syncHookRef.current.saveLocal({
                            id: fileId,
                            content: adapterRef.current.getValue(),
                            title,
                            version: fileVersionRef.current,
                            etag: fileEtagRef.current || "",
                            isDirty: isDirtyRef.current,
                            localRevision: localRevisionRef.current,
                        });
                    }
                } catch {
                    pendingLocalSyncRef.current = true;
                }
            }
        };

        window.addEventListener("visibilitychange", handleWakeup);
        window.addEventListener("focus", handleWakeup);
        return () => {
            window.removeEventListener("visibilitychange", handleWakeup);
            window.removeEventListener("focus", handleWakeup);
        };
    }, [fileId, title, resolveEffectiveUserId]);

    /**
     * Initiates an autonomous architectural agent session (`POST /api/agent/stream`).
     */
    const startAgentSession = useCallback(
        async (prompt: string, targetFileIds?: string[]) => {
            if (isEncryptedRef.current && !allowAIOnEncryptedFilesRef.current) {
                console.warn("[Orchestrator] AI operations are prohibited on encrypted files by vault privacy policy");
                setError("VAULT_AI_ACCESS_DENIED: AI operations are disabled on encrypted files by vault privacy policy.");
                return;
            }

            if (isEncryptedRef.current && !sessionKeyStore.isVaultUnlocked()) {
                setIsVaultLocked(true);
                setIsUnlockModalOpen(true);
                setError("VAULT_LOCKED: Unlock the vault before running AI operations on encrypted files.");
                return;
            }

            autosave.cancelAutosave();

            await aiStream.startAgentSession({
                prompt,
                targetFileIds: targetFileIds && targetFileIds.length > 0 ? targetFileIds : [fileId],
                fileId,
                projectId: projectId || fileId,
                editor: adapterRef.current,
                expectedVersion: fileVersionRef.current,
                originalEtag: fileEtagRef.current,
                editorGeneration: editorGenerationRef.current,
                isEncrypted: isEncryptedRef.current,
                allowAIOnEncryptedFiles: allowAIOnEncryptedFilesRef.current,
            });
        },
        [aiStream, autosave, fileId, projectId]
    );

    /**
     * Resumes a suspended HITL agent session (`awaiting_hitl`) with user clarification answers.
     */
    const resumeAgentInterrupt = useCallback(
        async (response: ClarificationResponse) => {
            await aiStream.resumeAgentInterrupt(response);
        },
        [aiStream]
    );

    const startAIOperation = useCallback(
        async (promptOrOperation: string) => {
            await startAgentSession(promptOrOperation, [fileId]);
        },
        [fileId, startAgentSession]
    );

    const acceptGhostHunk = useCallback(
        (hunkId: string) => {
            aiStream.acceptGhostHunk(hunkId);
        },
        [aiStream]
    );

    const rejectGhostHunk = useCallback(
        (hunkId: string) => {
            aiStream.rejectGhostHunk(hunkId);
        },
        [aiStream]
    );

    const acceptAllGhostHunks = useCallback(() => {
        aiStream.acceptAllGhostHunks();
    }, [aiStream]);

    const rejectAllGhostHunks = useCallback(() => {
        aiStream.rejectAllGhostHunks();
    }, [aiStream]);

    // Register active file tab, sync dirty state, hydrate pending hunks, and register Save & Leave flush handler
    useEffect(() => {
        const tabs = workspaceTabsRef.current;
        if (!tabs || !fileId || hydration !== "ready") return;
        tabs.openTab({
            fileId,
            title: title || "Untitled",
            relativePath: title || fileId,
            isDirty: autosave.isDirty,
            isEncrypted: isEncryptedRef.current,
        });
        tabs.setActiveFileId(fileId);
    }, [fileId, hydration, title, autosave.isDirty]);

    useEffect(() => {
        const tabs = workspaceTabsRef.current;
        if (!tabs || !fileId) return;
        tabs.updateTabState(fileId, { isDirty: autosave.isDirty });
    }, [autosave.isDirty, fileId]);

    useEffect(() => {
        const tabs = workspaceTabsRef.current as
            | (NonNullable<typeof workspaceTabs> & {
                  registerDiscardFlushHandler?: (
                      fn: (() => void | Promise<void>) | null
                  ) => void;
              })
            | null;
        if (!tabs) return;
        tabs.registerSaveFlushHandler?.(async () => {
            if (autosaveRef.current?.isDirty && executeServerWriteRef.current) {
                autosaveRef.current.cancelAutosave();
                await executeServerWriteRef.current(editorContentRef.current, fileId);
            }
        });
        tabs.registerDiscardFlushHandler?.(() => {
            autosaveRef.current?.cancelAutosave();
            autosaveRef.current?.markClean();
        });
        return () => {
            const currentTabs = workspaceTabsRef.current as typeof tabs;
            currentTabs?.registerSaveFlushHandler?.(null);
            currentTabs?.registerDiscardFlushHandler?.(null);
        };
    }, [fileId]);

    useEffect(() => {
        if (hydration === "ready" && fileId && currentAdapter) {
            aiStream.hydrateGhostHunksForFile?.(fileId, currentAdapter);
        }
    }, [hydration, fileId, currentAdapter, aiStream.hydrateGhostHunksForFile]);

    // INV-UNDO-SYNC: Turn-scoped & session-scoped rollback with stale-etag guard and editor/autosave resync
    const handleRevertTurn = useCallback(
        async (turnId: string, skipStaleConfirm = false): Promise<boolean> => {
            const effectiveWorkspaceId = workspaceTabs?.activeWorkspaceId || projectId || fileId;
            if (!effectiveWorkspaceId || !turnId) return false;

            if (!skipStaleConfirm) {
                try {
                    const ops = await indexedDBManager.getOperationsByWorkspaceTurn(
                        effectiveWorkspaceId,
                        turnId
                    );
                    let hasStale = false;
                    for (const op of ops) {
                        if (!op.postTurnEtag) continue;
                        const currentFile = await indexedDBManager.getFile(op.fileId);
                        if (currentFile && currentFile.etag !== op.postTurnEtag) {
                            hasStale = true;
                            break;
                        }
                    }
                    if (
                        hasStale &&
                        typeof window !== "undefined" &&
                        typeof window.confirm === "function"
                    ) {
                        const confirmed = window.confirm(
                            "One or more files modified in this turn have been edited since the agent ran. Reverting will overwrite those newer changes. Continue?"
                        );
                        if (!confirmed) return false;
                    }
                } catch {
                    // Proceed if stale check fails in constrained environments
                }
            }

            setRevertingTurnId(turnId);
            try {
                const rollbackResult = await syncRollback.rollbackAgentTurn(
                    effectiveWorkspaceId,
                    turnId
                );

                const activeAffected =
                    rollbackResult.rolledBackFiles.includes(fileId) ||
                    rollbackResult.restoredFiles.includes(fileId) ||
                    rollbackResult.deletedCreatedFiles.includes(fileId);

                if (rollbackResult.deletedCreatedFiles.includes(fileId)) {
                    autosave.cancelAutosave();
                    markClean();
                    workspaceTabs?.updateTabState(fileId, { isDirty: false });
                    aiStream.rejectAllGhostHunks();
                    aiStream.markTurnReverted?.(turnId);
                    if (onNavigate) onNavigate("/workspace");
                    return true;
                }

                if (activeAffected) {
                    autosave.cancelAutosave();

                    let restoredContent: string | null = null;
                    const idbFile = await indexedDBManager.getFile(fileId).catch(() => undefined);
                    if (idbFile) {
                        if (idbFile.isEncrypted && idbFile.content && sessionKeyStore.isVaultUnlocked()) {
                            const effectiveUid = await resolveEffectiveUserId();
                            const inbound = await SyncCryptoGateway.decryptInbound({
                                fileId,
                                content: idbFile.content,
                                isEncrypted: true,
                                encryptionMetadata: idbFile.encryptionMetadata ?? null,
                                userId: effectiveUid,
                            });
                            restoredContent =
                                inbound.status === "decrypted" ? inbound.content : idbFile.content;
                        } else {
                            restoredContent = idbFile.content;
                        }
                    } else {
                        const remoteRes = await getFile(fileId).catch(() => null);
                        if (remoteRes?.success && remoteRes.data) {
                            restoredContent = remoteRes.data.content || "";
                        }
                    }

                    if (restoredContent !== null) {
                        isProgrammaticUpdateRef.current = true;
                        try {
                            adapterRef.current?.setValue(restoredContent, "rollback");
                        } finally {
                            isProgrammaticUpdateRef.current = false;
                        }
                        editorContentRef.current = restoredContent;
                        baseContentRef.current = restoredContent;
                        setContent(restoredContent);
                    }

                    markClean();
                    workspaceTabs?.updateTabState(fileId, { isDirty: false });
                    aiStream.rejectAllGhostHunks();
                }

                aiStream.markTurnReverted?.(turnId);
                return true;
            } catch (err) {
                setError(err instanceof Error ? err.message : "Failed to revert agent turn");
                return false;
            } finally {
                setRevertingTurnId(null);
            }
        },
        [aiStream, autosave, fileId, markClean, onNavigate, projectId, resolveEffectiveUserId, workspaceTabs]
    );

    const handleRevertSession = useCallback(async (): Promise<void> => {
        const activeTurns = aiStream.mutatedTurns.filter((t) => !t.isReverted);
        if (activeTurns.length === 0) return;

        const effectiveWorkspaceId = workspaceTabs?.activeWorkspaceId || projectId || fileId;
        try {
            let hasStale = false;
            for (const turn of activeTurns) {
                const ops = await indexedDBManager.getOperationsByWorkspaceTurn(
                    effectiveWorkspaceId,
                    turn.turnId
                );
                for (const op of ops) {
                    if (!op.postTurnEtag) continue;
                    const currentFile = await indexedDBManager.getFile(op.fileId);
                    if (currentFile && currentFile.etag !== op.postTurnEtag) {
                        hasStale = true;
                        break;
                    }
                }
                if (hasStale) break;
            }
            if (
                hasStale &&
                typeof window !== "undefined" &&
                typeof window.confirm === "function"
            ) {
                const confirmed = window.confirm(
                    "One or more files modified in this session have newer edits. Reverting the session will overwrite those changes. Continue?"
                );
                if (!confirmed) return;
            }
        } catch {
            // Proceed if stale check fails
        }

        setIsRevertingSession(true);
        try {
            const reversed = [...activeTurns].reverse();
            for (const turn of reversed) {
                await handleRevertTurn(turn.turnId, true);
            }
            aiStream.markSessionReverted?.();
        } finally {
            setIsRevertingSession(false);
        }
    }, [aiStream, fileId, handleRevertTurn, projectId, workspaceTabs]);

    // Title Change
    const handleTitleChange = useCallback(
        async (newTitle: string) => {
            setTitle(newTitle);
            try {
                const res = await renameFile(fileId, newTitle);
                if (res && !res.success) {
                    console.error("[Orchestrator] Failed to rename file:", res.error);
                    setError(res.error || "Failed to rename file");
                }
            } catch (err) {
                console.error("[Orchestrator] Network error renaming file:", err);
                setError(err instanceof Error ? err.message : "Network error renaming file");
            }
        },
        [fileId]
    );

    // Delete File
    const handleDeleteFile = useCallback(async () => {
        if (confirm("Are you sure you want to delete this document?")) {
            try {
                const res = await deleteFile(fileId);
                if (res && res.success) {
                    if (onNavigate) onNavigate("/workspace");
                } else {
                    console.error("[Orchestrator] Failed to delete file:", res?.error);
                    setError(res?.error || "Failed to delete file");
                }
            } catch (err) {
                console.error("[Orchestrator] Network error deleting file:", err);
                setError(err instanceof Error ? err.message : "Network error deleting file");
            }
        }
    }, [fileId, onNavigate]);

    return {
        title,
        content,
        setTitle,
        handleTitleChange,
        handleDeleteFile,

        aiStatus: aiStream.status,
        aiStreamStatus: aiStream.status,
        aiError: aiStream.error,
        agentGraphStage: aiStream.agentGraphStage,
        agentMessages: aiStream.messages,
        executedNodeIds: aiStream.executedNodeIds,
        deferredStaleDecisionIds: aiStream.deferredStaleDecisionIds,
        activeQuestionQueue: aiStream.activeQuestionQueue,
        masterDecisionLedger: aiStream.masterDecisionLedger,
        activeGhostHunks: aiStream.activeGhostHunks,
        activeGhostHunksCount: aiStream.activeGhostHunksCount,
        selectedSystem2ModelId: aiStream.selectedSystem2ModelId,
        setSelectedSystem2ModelId: aiStream.setSelectedSystem2ModelId,
        permissionMode: aiStream.permissionMode,
        setPermissionMode: aiStream.setPermissionMode,
        startAgentSession,
        resumeAgentInterrupt,
        resumeInsufficientCreditsTask: aiStream.resumeInsufficientCreditsTask,
        stopAIOperation: aiStream.stopStream,
        resetAI: aiStream.reset,
        acceptGhostHunk,
        rejectGhostHunk,
        acceptAllGhostHunks,
        rejectAllGhostHunks,
        mutatedTurns: aiStream.mutatedTurns,
        revertingTurnId,
        isRevertingSession,
        handleRevertTurn,
        handleRevertSession,
        zkAiNotice: aiStream.zkAiNotice,

        previewText: aiStream.previewText,
        isStreaming: aiStream.isStreaming,
        isCommitting: aiStream.isCommitting,
        isAIActive:
            aiStream.status === "running_graph" ||
            aiStream.status === "streaming_hunks" ||
            aiStream.status === "awaiting_hitl",
        isAIConflict: aiStream.isConflict,
        startAIOperation,
        commitAIPreview: aiStream.commitPreview,
        rejectAIPreview: aiStream.rejectPreview,
        retryAIPreview: aiStream.retryPreview,

        isDirty: autosave.isDirty,
        isSaving,
        lastSaved,
        error,
        setError,

        serverVersion,
        serverEtag,

        activeConflict: conflictHook.activeConflict,
        isConflictDialogOpen: conflictHook.isConflictDialogOpen,
        setIsConflictDialogOpen: conflictHook.setIsConflictDialogOpen,
        isResolvingConflict: conflictHook.isResolvingConflict,
        handleResolveConflict: conflictHook.handleResolveConflict,

        writeState,
        canAutoSave: autosave.canAutoSave,
        hydration,
        syncHook,
        handleEditorChange,

        // 7. Vault State
        isEncrypted,
        allowAIOnEncryptedFiles,
        isVaultLocked,
        isUnlockModalOpen,
        setIsUnlockModalOpen,
        handleVaultUnlocked,
    };
}
