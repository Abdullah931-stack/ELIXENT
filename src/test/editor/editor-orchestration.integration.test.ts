/**
 * @vitest-environment jsdom
 *
 * Editor Orchestration, AutoSave & Sync Integration Tests (Phase 3 Markdown Model)
 *
 * Validates:
 * 1. Centralized state management with pure Markdown text.
 * 2. AutoSave suspension invariants (never autosaves during streaming, reserving, committing, conflict, or stopped).
 * 3. Manual edit during streaming policy: aborts AI stream on overlapping edit and preserves user edits.
 * 4. Authoritative write controller: handles manual saves, 412 conflicts, conflict resolution with conditioned writes.
 * 5. Cross-tab synchronization invariants.
 * 6. Hydration lifecycle and offline-first recovery.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { EditorAdapter } from "@/components/editor/markdown/types";
import { useEditorOrchestrator } from "@/hooks/use-editor-orchestrator";
import { sessionKeyStore } from "@/lib/sync/session-key-store";
import { SyncCryptoGateway } from "@/lib/sync/sync-crypto-gateway";
import * as fileOps from "@/client/rpc-client";
import * as syncLib from "@/lib/sync";

// Mock typed RPC client directly at module boundary
vi.mock("@/client/rpc-client", () => ({
    getFile: vi.fn(),
    updateFileContent: vi.fn(),
    toggleFileEncryption: vi.fn(),
    renameFile: vi.fn(),
    deleteFile: vi.fn(),
    getUserVaultProfile: vi.fn().mockResolvedValue({ success: false, data: null }),
}));

// Manual-callback Agent SSE consumer mock
import type { StreamHandlerOptions } from "@/lib/ai/stream-handler";
const mockConsumeAgentStream = vi.fn();
vi.mock("@/lib/ai/stream-handler", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/ai/stream-handler")>();
    return {
        ...actual,
        consumeAgentStream: (...args: unknown[]) => mockConsumeAgentStream(...args),
        consumeAIStream: (...args: unknown[]) => mockConsumeAgentStream(...args),
    };
});
let capturedCallbacks: StreamHandlerOptions;

const mockLocalDb: Record<string, Record<string, unknown>> = {};
let capturedRemoteUpdateCallback: ((event: any) => void) | null = null;

vi.mock("@/lib/sync", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/sync")>();
    return {
        ...actual,
        createIndexedDBManager: vi.fn(() => ({
            init: vi.fn().mockResolvedValue({}),
            getFile: vi.fn().mockImplementation(async (id: string) => mockLocalDb[id] || null),
            saveFile: vi.fn().mockImplementation(async (file: { id: string } & Record<string, unknown>) => {
                mockLocalDb[file.id] = { ...mockLocalDb[file.id], ...file };
            }),
            markFileDirty: vi.fn().mockResolvedValue(undefined),
            coalesceOperation: vi.fn().mockResolvedValue(undefined),
            getOperations: vi.fn().mockResolvedValue([]),
            saveOperations: vi.fn().mockResolvedValue(undefined),
            getDirtyFiles: vi.fn().mockResolvedValue([]),
            close: vi.fn(),
        })),
        createSyncManager: vi.fn(() => ({
            init: vi.fn().mockResolvedValue(undefined),
            destroy: vi.fn(),
            sync: vi.fn().mockResolvedValue({ success: true, filesProcessed: 0 }),
            syncFile: vi.fn().mockResolvedValue(undefined),
            getStatus: vi.fn().mockReturnValue("idle"),
            onStatusChange: vi.fn().mockReturnValue(() => undefined),
            onRemoteUpdate: vi.fn().mockImplementation((cb) => {
                capturedRemoteUpdateCallback = cb;
                return () => { capturedRemoteUpdateCallback = null; };
            }),
            setConflictCallback: vi.fn(),
        })),
        connectionDetector: {
            init: vi.fn(),
            destroy: vi.fn(),
            getState: vi.fn().mockReturnValue("online"),
            onChange: vi.fn().mockReturnValue(() => undefined),
        },
        createOperationsGC: vi.fn(() => ({
            cleanup: vi.fn().mockResolvedValue(undefined),
            schedule: vi.fn().mockReturnValue(() => undefined),
        })),
    };
});

function createMockAdapter(initialContent = ""): EditorAdapter {
    let content = initialContent;
    let sel = { from: 0, to: 0 };
    let ghostRange: { from: number; to: number } | null = null;
    return {
        getValue: () => content,
        setValue: (newContent: string) => {
            content = newContent;
            ghostRange = null;
        },
        getSelection: () => sel,
        setSelection: (from: number, to = from) => {
            sel = { from, to };
        },
        replaceRange: (from: number, to: number, insert: string) => {
            if (ghostRange) {
                if (ghostRange.from === ghostRange.to) {
                    if (from <= ghostRange.from && to >= ghostRange.from) ghostRange = null;
                } else {
                    if (from < ghostRange.to && to > ghostRange.from) ghostRange = null;
                }
            }
            content = content.slice(0, from) + insert + content.slice(to);
        },
        replaceRanges: (changes) => {
            ghostRange = null;
            const sorted = [...changes].sort((a, b) => b.from - a.from);
            for (const c of sorted) {
                content = content.slice(0, c.from) + c.insert + content.slice(c.to);
            }
        },
        getSelectedText: () => content.slice(sel.from, sel.to),
        insertMarkdown: vi.fn(),
        setEditable: vi.fn(),
        focus: vi.fn(),
        blur: vi.fn(),
        hasFocus: vi.fn().mockReturnValue(true),
        undo: vi.fn().mockReturnValue(true),
        redo: vi.fn().mockReturnValue(true),
        canUndo: vi.fn().mockReturnValue(true),
        canRedo: vi.fn().mockReturnValue(false),
        getWordCount: () => content.split(/\s+/).filter(Boolean).length,
        getCharCount: () => content.length,
        getLineCount: () => content.split("\n").length,
        getHeadingCount: () => (content.match(/^#{1,6}\s/gm) || []).length,
        getMode: () => "live",
        setMode: vi.fn(),
        getDirectionSettings: () => ({ mode: "auto", lockCodeBlocksLTR: true }),
        setDirectionSettings: vi.fn(),
        startStreamingGhost: (opts) => {
            ghostRange = { from: opts.from, to: opts.to };
        },
        updateStreamingGhost: vi.fn(),
        clearStreamingGhost: () => {
            ghostRange = null;
        },
        getGhostRange: () => ghostRange,
        destroy: vi.fn(),
    };
}

describe("Editor Orchestration & Centralized Write Controller (Phase 3 Markdown Model)", () => {
    let adapter: EditorAdapter;
    const fileId = "test-file-99";
    const userId = "user-test-123";

    beforeEach(() => {
        vi.clearAllMocks();

        mockLocalDb[fileId] = {
            id: fileId,
            title: "Test Note",
            content: "Original document content",
            version: 1,
            etag: "etag-v1",
            isDirty: false,
        };

        vi.mocked(fileOps.getFile).mockResolvedValue({
            success: true,
            data: {
                id: fileId,
                title: "Test Note",
                content: "Original document content",
                version: 1,
                etag: "etag-v1",
                createdAt: new Date(),
                updatedAt: new Date(),
                userId,
                workspaceId: "ws-test",
                parentFolderId: null,
                isFolder: false,
                isAiExcluded: false,
                artifactRole: "document",
                isEncrypted: false,
                encryptionMetadata: null,
                deletedAt: null,
            },
        });

        vi.mocked(fileOps.updateFileContent).mockResolvedValue({
            success: true,
            version: 2,
            etag: "etag-v2",
        });

        adapter = createMockAdapter("Original document content");

        capturedCallbacks = {} as StreamHandlerOptions;
        mockConsumeAgentStream.mockImplementation(async (options: StreamHandlerOptions) => {
            capturedCallbacks = options;
            options.onStart?.({
                type: "start",
                sessionId: "s1",
                threadId: "thread-1",
                operationId: "op1",
            });
            options.onUpdate?.({
                type: "update",
                chunk: {
                    stage: "document_writer_node",
                    hunks: [
                        {
                            hunkId: "hunk-1",
                            headingSlug: "overview",
                            from: 0,
                            to: 8,
                            replacementText: "Partial ",
                        },
                    ],
                },
            });
            // Stream intentionally left open; individual tests complete it explicitly via capturedCallbacks.onDone.
        });
    });

    afterEach(() => {
        adapter.destroy();
    });

    it("should initialize with clean state from offline storage and background server fetch", async () => {
        const { result } = renderHook(() =>
            useEditorOrchestrator({
                fileId,
                userId,
                adapter,
            })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));
        expect(result.current.serverVersion).toBe(1);
        expect(result.current.serverEtag).toBe("etag-v1");
        expect(result.current.isDirty).toBe(false);
        expect(result.current.isSaving).toBe(false);
        expect(result.current.writeState).toBe("idle");
    });

    it("should trigger debounced auto-save on manual edit and advance version", async () => {
        const { result } = renderHook(() =>
            useEditorOrchestrator({
                fileId,
                userId,
                adapter,
            })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        // Simulate manual user typing
        act(() => {
            result.current.handleEditorChange("Modified content by user");
        });

        expect(result.current.isDirty).toBe(true);

        // Wait for debounce timer (1000ms) and server write execution
        await waitFor(
            () => {
                expect(fileOps.updateFileContent).toHaveBeenCalledWith(
                    fileId,
                    "Modified content by user",
                    { expectedVersion: 1, expectedETag: "etag-v1" }
                );
            },
            { timeout: 3000 }
        );

        await waitFor(() => {
            expect(result.current.serverVersion).toBe(2);
            expect(result.current.serverEtag).toBe("etag-v2");
            expect(result.current.isDirty).toBe(false);
        });
    });

    it("should suspend auto-save when active conflict is unresolved", async () => {
        vi.mocked(fileOps.updateFileContent).mockResolvedValueOnce({
            success: false,
            status: "conflict",
            error: "412 Precondition Failed",
            serverVersion: {
                version: 5,
                content: "Concurrent remote update",
                etag: "etag-v5",
                updatedAt: new Date().toISOString(),
            },
        });

        const { result } = renderHook(() =>
            useEditorOrchestrator({
                fileId,
                userId,
                adapter,
            })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        // Trigger manual change that results in 412 Conflict
        act(() => {
            result.current.handleEditorChange("Local conflicting change");
        });

        await waitFor(
            () => {
                expect(result.current.activeConflict).not.toBeNull();
            },
            { timeout: 3000 }
        );

        expect(result.current.isConflictDialogOpen).toBe(true);
        expect(result.current.activeConflict?.serverVersion.version).toBe(5);

        // Try to trigger another edit while conflict is unresolved
        vi.mocked(fileOps.updateFileContent).mockClear();

        vi.useFakeTimers();
        try {
            act(() => {
                result.current.handleEditorChange("Further edit during unresolved conflict");
            });

            act(() => {
                vi.advanceTimersByTime(1300);
            });

            // Auto-save MUST be suspended; updateFileContent must not be called
            expect(fileOps.updateFileContent).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("should execute conflict resolution via authoritative conditioned write", async () => {
        vi.mocked(fileOps.updateFileContent).mockResolvedValueOnce({
            success: false,
            status: "conflict",
            error: "412 Conflict",
            serverVersion: {
                version: 3,
                content: "Server version 3",
                etag: "etag-v3",
                updatedAt: new Date().toISOString(),
            },
        });

        const { result } = renderHook(() =>
            useEditorOrchestrator({
                fileId,
                userId,
                adapter,
            })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        act(() => {
            result.current.handleEditorChange("Local version 2");
        });

        await waitFor(
            () => {
                expect(result.current.activeConflict).not.toBeNull();
            },
            { timeout: 3000 }
        );

        // Now resolve conflict with merged content
        vi.mocked(fileOps.updateFileContent).mockResolvedValueOnce({
            success: true,
            version: 4,
            etag: "etag-v4",
        });

        await act(async () => {
            await result.current.handleResolveConflict({
                strategy: "merge",
                content: "Authoritative merged content",
                title: "Test Note",
            });
        });

        expect(fileOps.updateFileContent).toHaveBeenCalledWith(
            fileId,
            "Authoritative merged content",
            { expectedVersion: 3, expectedETag: "etag-v3" }
        );

        expect(result.current.activeConflict).toBeNull();
        expect(result.current.isConflictDialogOpen).toBe(false);
        expect(result.current.serverVersion).toBe(4);
        expect(result.current.serverEtag).toBe("etag-v4");
        expect(result.current.isDirty).toBe(false);
    });

    it("should abort active AI stream when user manually edits during active generation", async () => {
        const { result } = renderHook(() =>
            useEditorOrchestrator({
                fileId,
                userId,
                adapter,
            })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        await act(async () => {
            await result.current.startAIOperation("improve");
        });
        await waitFor(() => expect(result.current.isStreaming).toBe(true));

        // Trigger manual edit while stream is running (replaces document -> clears ghost)
        act(() => {
            adapter.setValue("User interrupts AI generation");
            result.current.handleEditorChange("User interrupts AI generation");
        });

        // Stream should be stopped
        await waitFor(() => expect(result.current.isStreaming).toBe(false));
    });

    it("should synchronize server version from sibling tab when clean, but retain local expectedVersion when dirty", async () => {
        const { result } = renderHook(() =>
            useEditorOrchestrator({
                fileId,
                userId,
                adapter,
            })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));
        expect(result.current.serverVersion).toBe(1);

        // Broadcast save event from a simulated sibling tab
        act(() => {
            const channel = new BroadcastChannel("textai_cross_tab_sync");
            channel.postMessage({
                type: "file_saved",
                fileId,
                version: 7,
                etag: "etag-v7",
                senderTabId: "sibling_tab_999",
                timestamp: Date.now(),
            });
            channel.close();
        });

        // Clean tab should advance its server version reference
        await waitFor(
            () => {
                expect(result.current.serverVersion).toBe(7);
                expect(result.current.serverEtag).toBe("etag-v7");
            },
            { timeout: 2000 }
        );

        // Dirty branch: user makes a local edit
        act(() => {
            adapter.setValue("Local dirty content in tab");
            result.current.handleEditorChange("Local dirty content in tab");
        });
        expect(result.current.isDirty).toBe(true);

        // Broadcast save event from sibling tab with newer version (version 8) while dirty
        act(() => {
            const channel = new BroadcastChannel("textai_cross_tab_sync");
            channel.postMessage({
                type: "file_saved",
                fileId,
                version: 8,
                etag: "etag-v8",
                senderTabId: "sibling_tab_999",
                timestamp: Date.now(),
            });
            channel.close();
        });

        // When dirty, local expectedVersion / serverVersion must be retained to avoid overwriting baseline (LUGX-020)
        await new Promise((r) => setTimeout(r, 100));
        expect(result.current.serverVersion).toBe(7);
        expect(result.current.serverEtag).toBe("etag-v7");
        expect(result.current.isDirty).toBe(true);
    });

    it("suspends autosave during active streaming and unlocks autosave in preview_ready for incremental hunk sync", async () => {
        const { result } = renderHook(() =>
            useEditorOrchestrator({ fileId, userId, adapter })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        await act(async () => {
            await result.current.startAIOperation("Improve document overview");
        });
        await waitFor(() => expect(result.current.aiStatus).toBe("streaming_hunks"));
        // Write lock MUST suspend autosave while streaming hunks
        expect(result.current.canAutoSave()).toBe(false);

        act(() => {
            capturedCallbacks.onDone?.({
                type: "done",
                threadId: "thread-1",
                operationId: "op1",
            });
        });
        await waitFor(() => expect(result.current.aiStatus).toBe("preview_ready"));
        // In Wave 11.1, preview_ready unlocks autosave so incremental hunk acceptances coalesce cleanly
        expect(result.current.canAutoSave()).toBe(true);

        // Explicit rejection settles the session back to idle and clears ghost hunks
        act(() => {
            result.current.rejectAIPreview();
        });
        await waitFor(() => expect(result.current.aiStatus).toBe("idle"));
    });

    it("coalesces rapid multi-hunk acceptances into local IDB revisions and a single debounced updateFileContent call (412-free sync)", async () => {
        mockConsumeAgentStream.mockImplementationOnce(async (options: StreamHandlerOptions) => {
            capturedCallbacks = options;
            options.onStart?.({
                type: "start",
                sessionId: "s-multi",
                threadId: "thread-multi",
                operationId: "op-multi",
            });
            options.onUpdate?.({
                type: "update",
                chunk: {
                    stage: "document_writer_node",
                    hunks: [
                        {
                            hunkId: "hunk-a",
                            headingSlug: "part-a",
                            from: 0,
                            to: 8,
                            replacementText: "Enhanced",
                        },
                        {
                            hunkId: "hunk-b",
                            headingSlug: "part-b",
                            from: 18,
                            to: 25,
                            replacementText: "payload",
                        },
                    ],
                },
            });
            options.onDone?.({
                type: "done",
                threadId: "thread-multi",
                operationId: "op-multi",
            });
        });

        const { result } = renderHook(() =>
            useEditorOrchestrator({ fileId, userId, adapter })
        );

        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        await act(async () => {
            await result.current.startAIOperation("Refine two sections");
        });
        await waitFor(() => expect(result.current.aiStatus).toBe("preview_ready"));
        expect(result.current.activeGhostHunks).toHaveLength(2);

        vi.mocked(fileOps.updateFileContent).mockClear();
        const baselineRevision = Number(mockLocalDb[fileId]?.localRevision ?? 0);

        // Rapidly accept both hunks back-to-back within the same debounce window
        act(() => {
            result.current.acceptGhostHunk("hunk-a");
            result.current.acceptGhostHunk("hunk-b");
        });

        expect(result.current.aiStatus).toBe("completed");
        expect(result.current.isDirty).toBe(true);

        // Local IndexedDB must immediately reflect the dirty state and monotonically incremented localRevision
        await waitFor(() => {
            expect(mockLocalDb[fileId]?.isDirty).toBe(true);
            expect(Number(mockLocalDb[fileId]?.localRevision)).toBeGreaterThanOrEqual(baselineRevision + 2);
        });

        // Server write must NOT have fired yet before the debounce window elapses
        expect(fileOps.updateFileContent).not.toHaveBeenCalled();

        // Wait for coalesced debounced auto-save (1000ms) -> single authoritative server call
        await waitFor(
            () => {
                expect(fileOps.updateFileContent).toHaveBeenCalledTimes(1);
                expect(fileOps.updateFileContent).toHaveBeenCalledWith(
                    fileId,
                    "Enhanced document payload",
                    { expectedVersion: 1, expectedETag: "etag-v1" }
                );
            },
            { timeout: 3000 }
        );

        await waitFor(() => {
            expect(result.current.serverVersion).toBe(2);
            expect(result.current.serverEtag).toBe("etag-v2");
            expect(result.current.isDirty).toBe(false);
        });
    });

    it("warns on unload while the document is dirty", async () => {
        const { result } = renderHook(() =>
            useEditorOrchestrator({ fileId, userId, adapter })
        );
        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        vi.useFakeTimers();
        try {
            act(() => {
                result.current.handleEditorChange("Unsaved user edit");
            });
            expect(result.current.isDirty).toBe(true);

            const preventDefaultSpy = vi.spyOn(Event.prototype, "preventDefault");
            act(() => {
                window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
            });
            expect(preventDefaultSpy).toHaveBeenCalled();
            preventDefaultSpy.mockRestore();

            // Allow debounce timer to settle
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1300);
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it("warns on unload while an undecided preview waits (preview_ready) even when clean", async () => {
        const { result } = renderHook(() =>
            useEditorOrchestrator({ fileId, userId, adapter })
        );
        await waitFor(() => expect(result.current.title).toBe("Test Note"));

        await act(async () => {
            await result.current.startAIOperation("Improve document overview");
        });
        act(() => {
            capturedCallbacks.onDone?.({
                type: "done",
                threadId: "thread-1",
                operationId: "op1",
            });
        });
        await waitFor(() => expect(result.current.aiStatus).toBe("preview_ready"));
        expect(result.current.isDirty).toBe(false);

        const preventDefaultSpy = vi.spyOn(Event.prototype, "preventDefault");
        act(() => {
            window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
        });
        expect(preventDefaultSpy).toHaveBeenCalled();
        preventDefaultSpy.mockRestore();

        // After an explicit decision the guard releases navigation
        act(() => {
            result.current.rejectAIPreview();
        });
        const afterDecisionSpy = vi.spyOn(Event.prototype, "preventDefault");
        act(() => {
            window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
        });
        expect(afterDecisionSpy).not.toHaveBeenCalled();
        afterDecisionSpy.mockRestore();
    });

    it("cold start: lost local snapshot still paints the server file (even server v1) and turns save green", async () => {
        const seedSnapshot = { ...(mockLocalDb[fileId] as Record<string, unknown>) };
        delete mockLocalDb[fileId]; // simulate the lost/corrupted local record

        vi.mocked(fileOps.getFile).mockImplementation(async () =>
            ({
                success: true,
                data: {
                    id: fileId,
                    title: "Test Note",
                    content: "Server authoritative content",
                    version: 1,
                    etag: "etag-server-v1",
                    updatedAt: "2026-08-25T00:00:00.000Z",
                },
            }) as never
        );

        const { result } = renderHook(() =>
            useEditorOrchestrator({ fileId, userId, adapter })
        );

        await waitFor(() => expect(result.current.hydration).toBe("ready"));
        expect(adapter.getValue()).toContain("Server authoritative content");
        expect(result.current.serverVersion).toBe(1);
        expect(result.current.lastSaved).not.toBeNull(); // green save dot
        expect(result.current.isDirty).toBe(false);

        mockLocalDb[fileId] = seedSnapshot; // restore suite state
    });

    it("defers autosave until hydration completes, then writes with hydrated anchors", async () => {
        vi.mocked(fileOps.updateFileContent).mockClear();
        let releaseGet!: (value: unknown) => void;
        const getGate = new Promise((resolve) => {
            releaseGet = resolve;
        });
        vi.mocked(fileOps.getFile).mockImplementation(() => getGate as never);

        const { result } = renderHook(() =>
            useEditorOrchestrator({ fileId, userId, adapter })
        );
        await waitFor(() => expect(result.current.title).toBe("")); // pre-hydration mount
        expect(result.current.hydration).toBe("hydrating");

        // Eager edit BEFORE the fetch resolves: must never reach the server.
        vi.useFakeTimers();
        try {
            act(() => {
                result.current.handleEditorChange("Eager pre-hydration edit");
            });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1300);
            });
            expect(fileOps.updateFileContent).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }

        // Resolve with content IDENTICAL to the seeded local snapshot
        releaseGet({
            success: true,
            data: {
                id: fileId,
                title: "Test Note",
                content: "Original document content",
                version: 2,
                etag: "etag-v2",
            },
        });
        await waitFor(() => expect(result.current.hydration).toBe("ready"));

        vi.useFakeTimers();
        try {
            act(() => {
                result.current.handleEditorChange("Post-hydration edit");
            });
            // Debounce (1s) must fully elapse before the anchored write lands.
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1300);
            });
            expect(vi.mocked(fileOps.updateFileContent)).toHaveBeenCalledWith(
                fileId,
                "Post-hydration edit",
                { expectedVersion: 2, expectedETag: "etag-v2" }
            );
        } finally {
            vi.useRealTimers();
        }
    });

    it("OFFLINE-FIRST: unreachable server with no local snapshot unlocks local composition", async () => {
        vi.mocked(fileOps.getFile).mockImplementation(
            (() => Promise.reject(new Error("network unreachable"))) as never
        );
        vi.mocked(fileOps.updateFileContent).mockRejectedValue(
            new Error("network unreachable")
        );

        const { result } = renderHook(() =>
            useEditorOrchestrator({ fileId, userId, adapter })
        );

        // NOT fatal: hydration settles ready and releases the keyboard.
        await waitFor(() => expect(result.current.hydration).toBe("ready"));

        vi.useFakeTimers();
        try {
            act(() => {
                result.current.handleEditorChange("Offline composition");
            });

            // The sync attempt is produced against the unreachable server...
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1300);
            });
            expect(vi.mocked(fileOps.updateFileContent)).toHaveBeenCalledTimes(1);
            expect(vi.mocked(fileOps.updateFileContent)).toHaveBeenCalledWith(
                fileId,
                "Offline composition",
                { expectedVersion: 1, expectedETag: undefined }
            );
        } finally {
            vi.useRealTimers();
        }

        // ...and COMPLETES LOCALLY: durable dirty snapshot in IndexedDB.
        const localRecord = mockLocalDb[fileId] as
            | { content?: string; isDirty?: boolean }
            | undefined;
        expect(localRecord).toBeDefined();
        expect(localRecord?.isDirty).toBe(true);
        expect(String(localRecord?.content)).toContain("Offline composition");
    });

    describe("Remote Update Event Propagation & Guards (Phase 4)", () => {
        it("should apply safe fast-forward remote update cleanly to editor when document is clean", async () => {
            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId, userId, adapter })
            );

            await waitFor(() => expect(result.current.hydration).toBe("ready"));
            expect(result.current.isDirty).toBe(false);
            expect(capturedRemoteUpdateCallback).toBeDefined();

            // Simulate incoming clean remote update
            act(() => {
                capturedRemoteUpdateCallback!({
                    fileId,
                    content: "# Remote Updated Title\n\nFresh remote body",
                    etag: "etag-remote-v2",
                    version: 2,
                    title: "Remote Title",
                    updatedAt: new Date().toISOString(),
                });
            });

            expect(adapter.getValue()).toBe("# Remote Updated Title\n\nFresh remote body");
            expect(result.current.serverVersion).toBe(2);
            expect(result.current.serverEtag).toBe("etag-remote-v2");
            expect(result.current.title).toBe("Remote Title");
            expect(result.current.isDirty).toBe(false);
        });

        it("receives remote update, user types a new line, verify save payload contains BOTH the remote text and the newly typed line", async () => {
            vi.mocked(fileOps.updateFileContent).mockClear();

            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId, userId, adapter })
            );

            await waitFor(() => expect(result.current.hydration).toBe("ready"));
            expect(result.current.isDirty).toBe(false);
            expect(capturedRemoteUpdateCallback).toBeDefined();

            // 1. Client receives remote update from server (e.g. Line 1)
            await act(async () => {
                capturedRemoteUpdateCallback!({
                    fileId,
                    content: "Line 1 from server",
                    etag: "etag-remote-v2",
                    version: 2,
                    title: "Remote Title",
                    updatedAt: new Date().toISOString(),
                });
            });

            // Verify document and internal synchronized state
            expect(adapter.getValue()).toBe("Line 1 from server");
            expect(result.current.serverVersion).toBe(2);
            expect(result.current.serverEtag).toBe("etag-remote-v2");
            expect(result.current.isDirty).toBe(false);

            // Verify local IndexedDB representation was atomically persisted
            expect(mockLocalDb[fileId]).toBeDefined();
            expect(mockLocalDb[fileId]?.content).toBe("Line 1 from server");
            expect(mockLocalDb[fileId]?.version).toBe(2);
            expect(mockLocalDb[fileId]?.isDirty).toBe(false);

            // 2. User presses Enter and types Line 2 (in CodeMirror, new line is appended to current doc)
            act(() => {
                const currentDoc = adapter.getValue();
                const updatedDoc = currentDoc + "\nLine 2 by user";
                adapter.setValue(updatedDoc);
                result.current.handleEditorChange(updatedDoc);
            });

            expect(result.current.isDirty).toBe(true);
            expect(adapter.getValue()).toBe("Line 1 from server\nLine 2 by user");

            // 3. Settle debounced auto-save (1000ms) and verify save payload contains BOTH lines
            await waitFor(
                () => {
                    expect(fileOps.updateFileContent).toHaveBeenCalledWith(
                        fileId,
                        "Line 1 from server\nLine 2 by user",
                        { expectedVersion: 2, expectedETag: "etag-remote-v2" }
                    );
                },
                { timeout: 3000 }
            );

            const lastCallArgs = vi.mocked(fileOps.updateFileContent).mock.calls[0];
            expect(lastCallArgs[1]).toContain("Line 1 from server");
            expect(lastCallArgs[1]).toContain("Line 2 by user");
        });

        it("should NOT overwrite editor when remote update arrives while local document is dirty", async () => {
            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId, userId, adapter })
            );

            await waitFor(() => expect(result.current.hydration).toBe("ready"));

            // User types local changes -> becomes dirty
            act(() => {
                adapter.setValue("# My In-Progress Local Edits");
                result.current.handleEditorChange("# My In-Progress Local Edits");
            });
            expect(result.current.isDirty).toBe(true);

            // Simulate remote update arriving concurrently
            act(() => {
                capturedRemoteUpdateCallback!({
                    fileId,
                    content: "# Competing Server Version",
                    etag: "etag-remote-competing",
                    version: 3,
                    title: "Server Title",
                    updatedAt: new Date().toISOString(),
                });
            });

            // Local uncommitted user typing must remain completely untouched!
            expect(adapter.getValue()).toBe("# My In-Progress Local Edits");
            expect(result.current.isDirty).toBe(true);
        });

        it("should preserve and clamp cursor selection when safe fast-forward remote update arrives and editor has focus", async () => {
            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId, userId, adapter })
            );

            await waitFor(() => expect(result.current.hydration).toBe("ready"));

            // Set focused selection in clean editor
            adapter.setSelection(12, 12);
            expect(adapter.getSelection()).toEqual({ from: 12, to: 12 });

            act(() => {
                capturedRemoteUpdateCallback!({
                    fileId,
                    content: "# Brand New Server Content",
                    etag: "etag-remote-cursor-v2",
                    version: 2,
                    title: "Remote Title",
                    updatedAt: new Date().toISOString(),
                });
            });

            expect(adapter.getValue()).toBe("# Brand New Server Content");
            // Selection should be preserved at 12 without jumping to 0
            expect(adapter.getSelection()).toEqual({ from: 12, to: 12 });
        });

        it("should lock editor UI, disable editing, and transition hydration when sibling tab broadcasts vault_locked", async () => {
            const mockEncryptionMetadata = {
                version: 1,
                algorithm: "AES-GCM-256",
                keyId: "vault-key-1",
                salt: "0123456789abcdef0123456789abcdef",
                iv: "0123456789ab",
            };
            mockLocalDb[fileId] = {
                id: fileId,
                title: "Encrypted Note",
                content: "U2VjcmV0IGNvbnRlbnQ=",
                version: 1,
                etag: "etag-v1",
                isDirty: false,
                isEncrypted: true,
                encryptionMetadata: mockEncryptionMetadata,
            };
            vi.mocked(fileOps.getFile).mockResolvedValue({
                success: true,
                data: {
                    id: fileId,
                    title: "Encrypted Note",
                    content: "U2VjcmV0IGNvbnRlbnQ=",
                    version: 1,
                    etag: "etag-v1",
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    userId,
                    workspaceId: "ws-test",
                    parentFolderId: null,
                    isFolder: false,
                    isAiExcluded: false,
                    artifactRole: "document",
                    isEncrypted: true,
                    encryptionMetadata: mockEncryptionMetadata,
                    deletedAt: null,
                },
            });

            const dummyKey = new Uint8Array(32).fill(7);
            sessionKeyStore.setMasterKey(dummyKey);

            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId, userId, adapter })
            );

            await waitFor(() => expect(result.current.title).toBe("Encrypted Note"));

            // Broadcast vault_locked from sibling tab
            act(() => {
                const channel = new BroadcastChannel("textai_cross_tab_sync");
                channel.postMessage({
                    type: "vault_locked",
                    senderTabId: "sibling_tab_999",
                    timestamp: Date.now(),
                });
                channel.close();
            });

            await waitFor(() => {
                expect(result.current.isVaultLocked).toBe(true);
                expect(result.current.hydration).toBe("vault_locked");
                expect(adapter.setEditable).toHaveBeenCalledWith(false);
            });
            sessionKeyStore.purgeKeys(false);
        });

        it("should lock editor UI, disable editing, and cancel pending auto-save when local SessionKeyStore locks", async () => {
            const mockEncryptionMetadata = {
                version: 1,
                algorithm: "AES-GCM-256",
                keyId: "vault-key-1",
                salt: "0123456789abcdef0123456789abcdef",
                iv: "0123456789ab",
            };
            mockLocalDb[fileId] = {
                id: fileId,
                title: "Encrypted Note Local Lock",
                content: "U2VjcmV0IGNvbnRlbnQ=",
                version: 1,
                etag: "etag-v1",
                isDirty: false,
                isEncrypted: true,
                encryptionMetadata: mockEncryptionMetadata,
            };
            vi.mocked(fileOps.getFile).mockResolvedValue({
                success: true,
                data: {
                    id: fileId,
                    title: "Encrypted Note Local Lock",
                    content: "U2VjcmV0IGNvbnRlbnQ=",
                    version: 1,
                    etag: "etag-v1",
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    userId,
                    workspaceId: "ws-test",
                    parentFolderId: null,
                    isFolder: false,
                    isAiExcluded: false,
                    artifactRole: "document",
                    isEncrypted: true,
                    encryptionMetadata: mockEncryptionMetadata,
                    deletedAt: null,
                },
            });

            const dummyKey = new Uint8Array(32).fill(8);
            sessionKeyStore.setMasterKey(dummyKey);

            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId, userId, adapter })
            );

            await waitFor(() => expect(result.current.title).toBe("Encrypted Note Local Lock"));

            // User types to trigger debounced auto-save schedule
            act(() => {
                adapter.setValue("Unsaved encrypted edits");
                result.current.handleEditorChange("Unsaved encrypted edits");
            });
            expect(result.current.isDirty).toBe(true);

            // Local SessionKeyStore lock fires (e.g. idle timeout in current tab)
            act(() => {
                sessionKeyStore.lock(false);
            });

            await waitFor(() => {
                expect(result.current.isVaultLocked).toBe(true);
                expect(result.current.hydration).toBe("vault_locked");
                expect(adapter.setEditable).toHaveBeenCalledWith(false);
            });

            // Wait past autosave debounce to confirm no server write was triggered
            vi.useFakeTimers();
            try {
                act(() => {
                    vi.advanceTimersByTime(1200);
                });
                expect(fileOps.updateFileContent).not.toHaveBeenCalled();
            } finally {
                vi.useRealTimers();
            }

            sessionKeyStore.purgeKeys(false);
        });
    });

    describe("7. Wave 4.2 System 2 Model, Permission Mode & Credit Resume Wiring", () => {
        it("exposes System 2 model/permission state and forwards updates into startAgentSession and resumeInsufficientCreditsTask", async () => {
            const fileId = "file-wave42-orch";
            const userId = "user-wave42-orch";
            const adapter = createMockAdapter("# Initial Spec\n\nBody.");

            vi.mocked(fileOps.getFile).mockResolvedValue({
                success: true,
                data: {
                    id: fileId,
                    title: "Spec.md",
                    content: "# Initial Spec\n\nBody.",
                    version: 1,
                    etag: "etag-v1",
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    userId,
                    workspaceId: "550e8400-e29b-41d4-a716-446655440001",
                    parentFolderId: null,
                    isFolder: false,
                    isAiExcluded: false,
                    artifactRole: "document",
                    isEncrypted: false,
                    encryptionMetadata: null,
                    deletedAt: null,
                },
            });

            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId, userId, adapter })
            );

            await waitFor(() => expect(result.current.title).toBe("Spec.md"));
            expect(result.current.selectedSystem2ModelId).toBe("google/gemini-3.8-flash");
            expect(result.current.permissionMode).toBe("safe");

            act(() => {
                result.current.setSelectedSystem2ModelId("google/gemini-3.1-pro");
                result.current.setPermissionMode("full_auto");
            });

            expect(result.current.selectedSystem2ModelId).toBe("google/gemini-3.1-pro");
            expect(result.current.permissionMode).toBe("full_auto");

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                expect(opts.payload?.selectedSystem2ModelId).toBe("google/gemini-3.1-pro");
                expect(opts.payload?.permissionMode).toBe("full_auto");
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-orch-402",
                    threadId: "t-orch-402",
                    operationId: "op-orch-402",
                });
                opts.onInterrupt?.({
                    type: "interrupt",
                    threadId: "t-orch-402",
                    operationId: "op-orch-402",
                    interruptReason: "INSUFFICIENT_CREDITS",
                    interrupts: [{ value: { code: "INSUFFICIENT_CREDITS" }, resumable: false }],
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-orch-402",
                    operationId: "op-orch-402",
                });
            });

            await act(async () => {
                await result.current.startAgentSession("Draft architecture", [fileId]);
            });

            expect(result.current.aiStatus).toBe("paused_insufficient_credits");

            act(() => {
                result.current.setSelectedSystem2ModelId("google/gemini-3.8-flash");
                result.current.setPermissionMode("semi_auto");
            });

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                expect(opts.payload?.selectedSystem2ModelId).toBe("google/gemini-3.8-flash");
                expect(opts.payload?.permissionMode).toBe("semi_auto");
                expect(opts.payload?.resumePayload).toEqual({
                    resumeReason: "INSUFFICIENT_CREDITS",
                });
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-orch-resumed",
                    threadId: "t-orch-402",
                    operationId: "op-orch-resumed",
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-orch-402",
                    operationId: "op-orch-resumed",
                });
            });

            await act(async () => {
                await result.current.resumeInsufficientCreditsTask();
            });

            expect(result.current.aiStatus).toBe("completed");
        });
    });

    describe("Wave 1 Race Remediation Regression Tests", () => {
        it.each([
            {
                name: "getFile resolves before syncManager.init completes",
                syncFirst: false,
                content: "# Delayed Sync Baseline",
                version: 2,
                etag: "etag-delayed-sync",
            },
            {
                name: "syncManager.init completes before getFile resolves",
                syncFirst: true,
                content: "# Delayed GetFile Baseline",
                version: 3,
                etag: "etag-delayed-getfile",
            },
        ])(
            "persists clean baseline to IDB once both hydration and syncHook.isInitialized are ready ($name)",
            async ({ syncFirst, content, version, etag }) => {
                const targetId = `file-baseline-${version}`;
                delete mockLocalDb[targetId];

                let resolveSyncInit!: () => void;
                const syncInitPromise = new Promise<void>((res) => {
                    resolveSyncInit = res;
                });

                let resolveGetFile!: (val: Awaited<ReturnType<typeof fileOps.getFile>>) => void;
                const getFilePromise = new Promise<Awaited<ReturnType<typeof fileOps.getFile>>>((res) => {
                    resolveGetFile = res;
                });

                vi.mocked(syncLib.createSyncManager).mockImplementationOnce(() => ({
                    init: vi.fn().mockReturnValue(syncInitPromise),
                    destroy: vi.fn(),
                    sync: vi.fn().mockResolvedValue({ success: true, filesProcessed: 0 }),
                    syncFile: vi.fn().mockResolvedValue(undefined),
                    getStatus: vi.fn().mockReturnValue("idle"),
                    onStatusChange: vi.fn().mockReturnValue(() => undefined),
                    onRemoteUpdate: vi.fn().mockReturnValue(() => undefined),
                    setConflictCallback: vi.fn(),
                }) as unknown as ReturnType<typeof syncLib.createSyncManager>);

                vi.mocked(fileOps.getFile).mockReturnValueOnce(getFilePromise);

                const localAdapter = createMockAdapter("");
                const { result } = renderHook(() =>
                    useEditorOrchestrator({ fileId: targetId, userId, adapter: localAdapter })
                );

                const filePayload: Awaited<ReturnType<typeof fileOps.getFile>> = {
                    success: true,
                    data: {
                        id: targetId,
                        title: "Baseline.md",
                        content,
                        version,
                        etag,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        userId,
                        workspaceId: "ws-test",
                        parentFolderId: null,
                        isFolder: false,
                        isAiExcluded: false,
                        artifactRole: "document",
                        isEncrypted: false,
                        encryptionMetadata: null,
                        deletedAt: null,
                    },
                };

                if (syncFirst) {
                    await act(async () => {
                        resolveSyncInit();
                    });
                    await waitFor(() => expect(result.current.syncHook.isInitialized).toBe(true));
                    expect(mockLocalDb[targetId]).toBeUndefined();

                    await act(async () => {
                        resolveGetFile(filePayload);
                    });
                } else {
                    await act(async () => {
                        resolveGetFile(filePayload);
                    });
                    await waitFor(() => expect(result.current.hydration).toBe("ready"));
                    expect(mockLocalDb[targetId]).toBeUndefined();

                    await act(async () => {
                        resolveSyncInit();
                    });
                }

                await waitFor(() => {
                    expect(mockLocalDb[targetId]).toMatchObject({
                        id: targetId,
                        content,
                        version,
                        etag,
                        isDirty: false,
                    });
                });
            }
        );

        it("does not let persistClean overwrite a manual dirty edit made before syncManager.init resolves", async () => {
            const targetId = "file-dirty-before-sync-init";
            delete mockLocalDb[targetId];

            let resolveSyncInit!: () => void;
            const syncInitPromise = new Promise<void>((res) => {
                resolveSyncInit = res;
            });

            vi.mocked(syncLib.createSyncManager).mockImplementationOnce(() => ({
                init: vi.fn().mockReturnValue(syncInitPromise),
                destroy: vi.fn(),
                sync: vi.fn().mockResolvedValue({ success: true, filesProcessed: 0 }),
                syncFile: vi.fn().mockResolvedValue(undefined),
                getStatus: vi.fn().mockReturnValue("idle"),
                onStatusChange: vi.fn().mockReturnValue(() => undefined),
                onRemoteUpdate: vi.fn().mockReturnValue(() => undefined),
                setConflictCallback: vi.fn(),
            }) as unknown as ReturnType<typeof syncLib.createSyncManager>);

            vi.mocked(fileOps.getFile).mockResolvedValueOnce({
                success: true,
                data: {
                    id: targetId,
                    title: "OfflineDirty.md",
                    content: "# Initial Server",
                    version: 1,
                    etag: "etag-1",
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    userId,
                    workspaceId: "ws-test",
                    parentFolderId: null,
                    isFolder: false,
                    isAiExcluded: false,
                    artifactRole: "document",
                    isEncrypted: false,
                    encryptionMetadata: null,
                    deletedAt: null,
                },
            });

            const localAdapter = createMockAdapter("");
            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId: targetId, userId, adapter: localAdapter })
            );

            await waitFor(() => expect(result.current.hydration).toBe("ready"));

            act(() => {
                result.current.handleEditorChange("# User Typed Offline");
            });
            expect(result.current.isDirty).toBe(true);

            await act(async () => {
                resolveSyncInit();
            });
            await waitFor(() => expect(result.current.syncHook.isInitialized).toBe(true));

            expect(result.current.isDirty).toBe(true);
            expect(mockLocalDb[targetId]?.isDirty).not.toBe(false);
        });

        it("serializes concurrent saveLocal writes per fileId so an earlier clean write never overwrites a newer dirty edit", async () => {
            const targetId = "file-sequential-save";
            delete mockLocalDb[targetId];

            let releaseFirstSave!: () => void;
            const firstSaveGate = new Promise<void>((res) => {
                releaseFirstSave = res;
            });
            let gateArmed = false;
            let gatedFirstCall = false;
            const saveFilePayloads: Array<{ content: unknown; isDirty: unknown }> = [];

            vi.mocked(syncLib.createIndexedDBManager).mockImplementationOnce(() => ({
                init: vi.fn().mockResolvedValue({}),
                getFile: vi.fn().mockImplementation(async (id: string) => mockLocalDb[id] || null),
                saveFile: vi.fn().mockImplementation(async (file: { id: string } & Record<string, unknown>) => {
                    if (gateArmed && !gatedFirstCall) {
                        gatedFirstCall = true;
                        await firstSaveGate;
                    }
                    if (gateArmed) {
                        saveFilePayloads.push({ content: file.content, isDirty: file.isDirty });
                    }
                    mockLocalDb[file.id] = { ...mockLocalDb[file.id], ...file };
                }),
                markFileDirty: vi.fn().mockResolvedValue(undefined),
                coalesceOperation: vi.fn().mockResolvedValue(undefined),
                getOperations: vi.fn().mockResolvedValue([]),
                saveOperations: vi.fn().mockResolvedValue(undefined),
                updateOperationStatus: vi.fn().mockResolvedValue(undefined),
                getDirtyFiles: vi.fn().mockResolvedValue([]),
                close: vi.fn(),
            }) as unknown as ReturnType<typeof syncLib.createIndexedDBManager>);

            const localAdapter = createMockAdapter("# Clean");
            const { result } = renderHook(() =>
                useEditorOrchestrator({ fileId: targetId, userId, adapter: localAdapter })
            );

            await waitFor(() => expect(result.current.syncHook.isInitialized).toBe(true));
            await waitFor(() => expect(mockLocalDb[targetId]?.isDirty).toBe(false));

            gateArmed = true;

            let cleanPromise!: Promise<void>;
            let dirtyPromise!: Promise<void>;
            act(() => {
                cleanPromise = result.current.syncHook.saveLocal({
                    id: targetId,
                    content: "# Clean Stale Baseline",
                    version: 1,
                    etag: "etag-1",
                    isDirty: false,
                });
                dirtyPromise = result.current.syncHook.saveLocal({
                    id: targetId,
                    content: "# Newer Dirty Edit",
                    version: 1,
                    etag: "etag-1",
                    isDirty: true,
                });
            });

            releaseFirstSave();
            await act(async () => {
                await Promise.all([cleanPromise, dirtyPromise]);
            });

            expect(saveFilePayloads).toEqual([
                { content: "# Clean Stale Baseline", isDirty: false },
                { content: "# Newer Dirty Edit", isDirty: true },
            ]);
            expect(mockLocalDb[targetId]).toMatchObject({
                id: targetId,
                content: "# Newer Dirty Edit",
                isDirty: true,
            });
        });

        it("blocks re-entrant handleSyncConflict calls, suppresses deferred pull writes while blocked, and resets lock in finally", async () => {
            const targetId = "file-reentrant-conflict";
            let capturedConflictCb: ((conflict: unknown) => Promise<"local" | "server" | "merge">) | null = null;
            let capturedBeforePullCheck: ((fileId: string) => Promise<boolean>) | null = null;

            vi.mocked(syncLib.createSyncManager).mockImplementationOnce(() => ({
                init: vi.fn().mockImplementation(async (opts?: { onBeforePullConflictCheck?: (fid: string) => Promise<boolean> }) => {
                    capturedBeforePullCheck = opts?.onBeforePullConflictCheck ?? null;
                }),
                destroy: vi.fn(),
                sync: vi.fn().mockResolvedValue({ success: true, filesProcessed: 0 }),
                syncFile: vi.fn().mockResolvedValue(undefined),
                getStatus: vi.fn().mockReturnValue("idle"),
                onStatusChange: vi.fn().mockReturnValue(() => undefined),
                onRemoteUpdate: vi.fn().mockReturnValue(() => undefined),
                setConflictCallback: vi.fn().mockImplementation((cb) => {
                    capturedConflictCb = cb;
                }),
            }) as unknown as ReturnType<typeof syncLib.createSyncManager>);

            let releaseDecrypt!: (val: Awaited<ReturnType<typeof SyncCryptoGateway.decryptInbound>>) => void;
            const decryptSpy = vi
                .spyOn(SyncCryptoGateway, "decryptInbound")
                .mockImplementationOnce(
                    () =>
                        new Promise((res) => {
                            releaseDecrypt = res;
                        })
                );

            const localAdapter = createMockAdapter("# Local Edit");
            const { result } = renderHook(() =>
                useEditorOrchestrator({
                    fileId: targetId,
                    userId,
                    adapter: localAdapter,
                })
            );

            await waitFor(() => expect(capturedConflictCb).not.toBeNull());
            await waitFor(() => expect(capturedBeforePullCheck).not.toBeNull());

            const conflict1 = {
                fileId: targetId,
                localContent: "# Local Edit",
                localEtag: "etag-local",
                serverContent: "ciphertext-c1",
                serverEtag: "etag-c1",
                serverVersion: 2,
                isEncrypted: true,
            };
            const conflict2 = {
                fileId: targetId,
                localContent: "# Local Edit",
                localEtag: "etag-local",
                serverContent: "# Server C2",
                serverEtag: "etag-c2",
                serverVersion: 3,
                isEncrypted: false,
            };
            const conflict3 = {
                fileId: targetId,
                localContent: "# Local Edit",
                localEtag: "etag-local",
                serverContent: "# Server C3",
                serverEtag: "etag-c3",
                serverVersion: 4,
                isEncrypted: false,
            };

            let p1!: Promise<"local" | "server" | "merge">;
            let p2!: Promise<"local" | "server" | "merge">;
            act(() => {
                p1 = capturedConflictCb!(conflict1);
                p2 = capturedConflictCb!(conflict2);
            });

            await waitFor(() => expect(decryptSpy).toHaveBeenCalledTimes(1));

            let res1!: "local" | "server" | "merge";
            let res2!: "local" | "server" | "merge";
            await act(async () => {
                releaseDecrypt({
                    status: "decrypted",
                    content: "# Server C1",
                    fileId: targetId,
                    isEncrypted: true,
                    isVaultLocked: false,
                    encryptionMetadata: null,
                });
                [res1, res2] = await Promise.all([p1, p2]);
            });

            decryptSpy.mockRestore();

            expect(res1).toBe("local");
            expect(res2).toBe("local");
            expect(result.current.activeConflict?.serverVersion.etag).toBe("etag-c1");
            expect(result.current.isConflictDialogOpen).toBe(true);
            expect(fileOps.updateFileContent).not.toHaveBeenCalled();

            // onBeforePullConflictCheck must suppress deferred executeServerWrite when blocked by active conflict
            act(() => {
                result.current.handleEditorChange("# Dirty While Blocked");
            });
            await act(async () => {
                await capturedBeforePullCheck!(targetId);
                await new Promise((r) => setTimeout(r, 20));
            });
            expect(fileOps.updateFileContent).not.toHaveBeenCalled();

            // Resolving conflict1 clears activeConflict and confirms finally reset isConflictHandlingRef for conflict3
            await act(async () => {
                await result.current.handleResolveConflict({
                    strategy: "local",
                    content: "# Local Edit",
                    title: "Test Note",
                });
            });
            expect(result.current.activeConflict).toBeNull();

            await act(async () => {
                await capturedConflictCb!(conflict3);
            });
            expect(result.current.activeConflict?.serverVersion.etag).toBe("etag-c3");
            expect(result.current.isConflictDialogOpen).toBe(true);
        });
    });
});
