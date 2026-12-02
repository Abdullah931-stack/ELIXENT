/**
 * @vitest-environment jsdom
 *
 * Phase 7 — Task 7.A5 (SRS-03 §10):
 * Client Transcript, 9+1 Canonical Stages, Guarded HITL v2,
 * DecisionGraphExplorer IN-Only & W_eff/W_base, Sidebar Fallback & Decimal Billing.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    act,
    cleanup,
    fireEvent,
    render,
    renderHook,
    screen,
    waitFor,
} from "@testing-library/react";
import type {
    DecisionGraphNode,
    DecisionLedgerDocument,
} from "@/core/agent/atms/dag";
import type { AgentConversationMessage } from "@/core/agent/reducers";
import type { StreamHandlerOptions } from "@/lib/ai/stream-handler";
import {
    formatMicroCredits,
    microCreditsToDecimal,
} from "@/lib/metering/constants";
import { clearLocalClientUserId } from "@/lib/auth/client-identity";

// ============================================================================
// System-Boundary Mocks (Network / RPC / Auth / Router)
// ============================================================================

const {
    mockConsumeAgentStream,
    mockNavigateTo,
    mockGetServerUser,
    mockGetUserProfile,
    mockGetCreditBalanceResult,
    mockGetUserFiles,
    mockGetDeletedFiles,
    mockGetFile,
    mockListWorkspacesRpc,
    mockSignOut,
    mockToast,
} = vi.hoisted(() => ({
    mockConsumeAgentStream: vi.fn(),
    mockNavigateTo: vi.fn(),
    mockGetServerUser: vi.fn(),
    mockGetUserProfile: vi.fn(),
    mockGetCreditBalanceResult: vi.fn(),
    mockGetUserFiles: vi.fn(),
    mockGetDeletedFiles: vi.fn(),
    mockGetFile: vi.fn(),
    mockListWorkspacesRpc: vi.fn(),
    mockSignOut: vi.fn(),
    mockToast: vi.fn(),
}));

vi.mock("@/lib/ai/stream-handler", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/ai/stream-handler")>();
    return {
        ...actual,
        consumeAgentStream: (...args: unknown[]) => mockConsumeAgentStream(...args),
        consumeAIStream: (...args: unknown[]) => mockConsumeAgentStream(...args),
    };
});

vi.mock("@tanstack/react-router", () => ({
    Outlet: () => <div data-testid="mock-outlet" />,
    useRouter: () => null,
    useSearch: () => ({}),
    Link: ({
        children,
        to,
        href,
        ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: string }) => (
        <a href={to || href || "#"} {...props}>
            {children}
        </a>
    ),
}));

vi.mock("@/client/navigation", () => ({
    useAppParams: () => ({}),
    useAppNavigate: () => mockNavigateTo,
    navigateTo: (path: string) => mockNavigateTo(path),
}));

vi.mock("@/lib/supabase/client", () => ({
    createClient: () => ({
        auth: {
            getUser: async () => ({ data: { user: await mockGetServerUser() } }),
        },
    }),
}));

vi.mock("@/client/rpc-client", () => ({
    getUserProfile: () => mockGetUserProfile(),
    signOut: () => mockSignOut(),
    getCreditBalanceResult: () => mockGetCreditBalanceResult(),
    getUserFiles: (...args: unknown[]) => mockGetUserFiles(...args),
    getDeletedFiles: (...args: unknown[]) => mockGetDeletedFiles(...args),
    getFile: (...args: unknown[]) => mockGetFile(...args),
    listWorkspacesRpc: (...args: unknown[]) => mockListWorkspacesRpc(...args),
    createFile: vi.fn(),
    moveFile: vi.fn(),
    importFile: vi.fn(),
    createWorkspaceRpc: vi.fn(),
    deleteFile: vi.fn(),
    restoreWorkspaceFileRpc: vi.fn(),
    renameFile: vi.fn(),
    copyFile: vi.fn(),
    toggleFileEncryption: vi.fn().mockResolvedValue({ success: true }),
    updateFileContent: vi.fn().mockResolvedValue({ success: true }),
    getUserVaultProfile: vi.fn().mockResolvedValue({ success: false, data: null }),
    decryptEntireWorkspaceRpc: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({
    useToast: () => ({ toast: mockToast }),
}));

vi.mock("@/lib/parsers/pdf-ocr-engine", () => ({
    isOcrPackageInstalled: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/components/subscription/upgrade-button", () => ({
    UpgradeButton: ({ tier, currentTier }: { tier: string; currentTier: string }) => (
        <button data-testid={`upgrade-btn-${tier}`} data-current-tier={currentTier}>
            Upgrade to {tier}
        </button>
    ),
}));

vi.mock("@/components/vault", () => ({
    VaultSecurityCard: ({ userId }: { userId: string }) => (
        <div data-testid="vault-security-card" data-userid={userId} />
    ),
    VaultUnlockModal: () => null,
}));

vi.mock("@/components/layout/ocr-settings-card", () => ({
    OcrSettingsCard: () => <div data-testid="ocr-settings-card" />,
}));

import { useAIStream } from "@/hooks/use-ai-stream";
import {
    AGENT_GRAPH_STAGES,
    AgentChatPanel,
} from "@/components/agent/chat-panel";
import {
    HITL_PAGE_SIZE,
    HITLQuestionCard,
    type HITLQuestionItem,
} from "@/components/agent/hitl-question-card";
import { DecisionGraphExplorer } from "@/components/agent/decision-graph-explorer";
import { Sidebar } from "@/components/layout/sidebar";
import DashboardPage from "@/client/routes/dashboard-page";
import AccountPage from "@/client/routes/account-page";

// ============================================================================
// Test Data Factories
// ============================================================================

function makeQuestion(
    index: number,
    overrides: Partial<HITLQuestionItem> = {},
): HITLQuestionItem {
    const qId = overrides.questionId ?? `q_${index}`;
    return {
        questionId: qId,
        topicSlug: `topic-${index}`,
        questionPrompt: `Clarify architectural constraint #${index}?`,
        options: [
            {
                optionKey: "opt_a",
                neutralSummary: `Option A for Q${index}`,
                rationaleAndPremises: "Primary rationale A",
            },
            {
                optionKey: "opt_b",
                neutralSummary: `Option B for Q${index}`,
                rationaleAndPremises: "Primary rationale B",
            },
        ],
        ...overrides,
    };
}

function makeDecisionNode(
    overrides: Partial<DecisionGraphNode> & { decisionId: string },
): DecisionGraphNode {
    return {
        topicSlug: overrides.topicSlug ?? `topic-${overrides.decisionId}`,
        questionPrompt: overrides.questionPrompt ?? `Question ${overrides.decisionId}?`,
        conceptTags: overrides.conceptTags ?? ["architecture"],
        selectedOptionKey: overrides.selectedOptionKey ?? "opt_a",
        selectionRationale: overrides.selectionRationale ?? "Verified rationale.",
        runnerUpOptionKey: overrides.runnerUpOptionKey ?? "opt_b",
        evaluatedAlternatives: overrides.evaluatedAlternatives ?? [
            {
                optionKey: "opt_a",
                neutralSummary: "Primary",
                rationaleAndPremises: "Strong fit",
            },
            {
                optionKey: "opt_b",
                neutralSummary: "Fallback",
                rationaleAndPremises: "Higher coupling",
            },
        ],
        status: overrides.status ?? "APPROVED_DIRECT",
        lifecycleStatus: overrides.lifecycleStatus ?? "IN",
        impactTier: overrides.impactTier ?? "CORE_ARCHITECTURAL",
        isLoadBearing: overrides.isLoadBearing ?? true,
        dependsOn: overrides.dependsOn ?? [],
        dependedBy: overrides.dependedBy ?? [],
        affectedSections: overrides.affectedSections ?? [],
        ...overrides,
    };
}

const VALID_WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

// ============================================================================
// Suite
// ============================================================================

describe("SRS-03 §10 — Client Transcript, 9+1 Stages, Guarded HITL v2, Graph & Billing", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearLocalClientUserId();
        mockGetServerUser.mockResolvedValue({
            id: "user-test-7a5",
            email: "engineer@elixent.dev",
        });
        mockGetUserProfile.mockResolvedValue({
            success: true,
            data: {
                id: "user-test-7a5",
                email: "engineer@elixent.dev",
                fullName: "Elixent Engineer",
                tier: "pro",
                avatarUrl: null,
            },
        });
        mockGetCreditBalanceResult.mockResolvedValue({
            success: true,
            balanceMicro: "48556400",
            balance: BigInt(48_556_400),
        });
        mockGetUserFiles.mockResolvedValue({ success: true, data: [] });
        mockGetDeletedFiles.mockResolvedValue({ success: true, data: [] });
        mockGetFile.mockResolvedValue({ success: false, data: null });
        mockListWorkspacesRpc.mockResolvedValue({
            success: true,
            data: [{ id: VALID_WORKSPACE_ID, name: "Main Workspace", isDefault: true }],
        });
    });

    afterEach(() => {
        cleanup();
        clearLocalClientUserId();
    });

    // ------------------------------------------------------------------------
    // 1. useAIStream: [chunk.stateDelta]-only extraction, nodeId-first, BiDi & fail-closed
    // ------------------------------------------------------------------------

    describe("1. useAIStream Transcript, [chunk.stateDelta]-Only Isolation & Fail-Closed Error", () => {
        it("appends optimistic user turn, extracts exclusively from chunk.stateDelta (ignoring stale chunk.state), and merges streaming messages by id", async () => {
            mockConsumeAgentStream.mockImplementationOnce(
                async (handlers: StreamHandlerOptions) => {
                    handlers.onStart?.({
                        type: "start",
                        sessionId: "sess-1",
                        threadId: "thread-1",
                        operationId: "op-1",
                    });

                    // Frame 1: nodeId-first stage + incremental assistant message in stateDelta
                    // Stale chunk.state contains an old deferredStaleDecisionIds & old message that MUST be ignored
                    handlers.onUpdate?.({
                        type: "update",
                        chunk: {
                            type: "update",
                            nodeId: "intent_and_scope_router_node",
                            stateDelta: {
                                messages: [
                                    {
                                        id: "assistant_turn-1",
                                        role: "assistant",
                                        content: "Initial draft",
                                        createdAt: "2026-12-01T10:00:01Z",
                                    },
                                ],
                            },
                            state: {
                                deferredStaleDecisionIds: ["stale_from_full_state_should_ignore"],
                                question_queue: [makeQuestion(99)],
                                messages: [
                                    {
                                        id: "stale_msg_from_state",
                                        role: "assistant",
                                        content: "Stale snapshot",
                                        createdAt: "2026-12-01T09:00:00Z",
                                    },
                                ],
                            },
                        },
                    });

                    // Frame 2: direct_response_node replaces assistant_turn-1 in place + emits deferredStaleDecisionIds in stateDelta
                    handlers.onUpdate?.({
                        type: "update",
                        chunk: {
                            type: "update",
                            nodeId: "direct_response_node",
                            stateDelta: {
                                messages: [
                                    {
                                        id: "assistant_turn-1",
                                        role: "assistant",
                                        content: "Initial draft — finalized response.",
                                        createdAt: "2026-12-01T10:00:02Z",
                                    },
                                ],
                                deferredStaleDecisionIds: ["dec_leaf_1"],
                            },
                        },
                    });

                    handlers.onDone?.({
                        type: "done",
                        threadId: "thread-1",
                        operationId: "op-1",
                    });
                },
            );

            const { result } = renderHook(() =>
                useAIStream({ workspaceId: VALID_WORKSPACE_ID }),
            );

            await act(async () => {
                await result.current.startAgentSession("Explain the architecture");
            });

            expect(result.current.status).toBe("completed");
            expect(result.current.agentGraphStage).toBe("direct_response_node");
            expect(result.current.executedNodeIds).toEqual([
                "intent_and_scope_router_node",
                "direct_response_node",
            ]);
            expect(result.current.deferredStaleDecisionIds).toEqual(["dec_leaf_1"]);
            expect(result.current.activeQuestionQueue).toEqual([]);

            // Optimistic user message + single merged assistant message (no stale snapshot leak)
            expect(result.current.messages).toHaveLength(2);
            expect(result.current.messages[0]?.role).toBe("user");
            expect(result.current.messages[0]?.content).toBe("Explain the architecture");
            expect(result.current.messages[1]?.id).toBe("assistant_turn-1");
            expect(result.current.messages[1]?.content).toBe(
                "Initial draft — finalized response.",
            );

            // reset clears transcript, executedNodeIds, and deferredStaleDecisionIds
            act(() => {
                result.current.reset();
            });
            expect(result.current.messages).toEqual([]);
            expect(result.current.executedNodeIds).toEqual([]);
            expect(result.current.deferredStaleDecisionIds).toEqual([]);
        });

        it("fails closed on SSE error event: sets status='failed', preserves prior transcript, and blocks subsequent onDone from setting 'completed'", async () => {
            mockConsumeAgentStream.mockImplementationOnce(
                async (handlers: StreamHandlerOptions) => {
                    handlers.onStart?.({
                        type: "start",
                        sessionId: "sess-err",
                        threadId: "thread-err",
                        operationId: "op-err",
                    });
                    handlers.onUpdate?.({
                        type: "update",
                        chunk: {
                            type: "update",
                            nodeId: "intent_and_scope_router_node",
                            stateDelta: {
                                messages: [
                                    {
                                        id: "assistant_partial",
                                        role: "assistant",
                                        content: "Partial analysis before failure",
                                        createdAt: "2026-12-01T10:00:01Z",
                                    },
                                ],
                            },
                        },
                    });
                    handlers.onError?.(new Error("CIRCUIT_BREAKER_OPEN: provider unavailable"));
                    // Even if stream transport fires onDone after error, status MUST remain "failed"
                    handlers.onDone?.({
                        type: "done",
                        threadId: "thread-err",
                        operationId: "op-err",
                    });
                },
            );

            const { result } = renderHook(() =>
                useAIStream({ workspaceId: VALID_WORKSPACE_ID }),
            );

            await act(async () => {
                await result.current.startAgentSession("Run analysis");
            });

            expect(result.current.status).toBe("failed");
            expect(result.current.error).toContain("CIRCUIT_BREAKER_OPEN");
            expect(result.current.messages).toHaveLength(2);
            expect(result.current.messages[1]?.content).toBe(
                "Partial analysis before failure",
            );
        });
    });

    // ------------------------------------------------------------------------
    // 2. AgentChatPanel: BiDi Transcript, XSS Safety, 9+1 Stages & Deferred Stale
    // ------------------------------------------------------------------------

    describe("2. AgentChatPanel Transcript, BiDi, 9+1 Canonical Stages & Deferred Stale Disclosure", () => {
        const baseChatPanelProps = {
            selectedSystem2ModelId: "google/gemini-3.8-flash",
            onSelectSystem2Model: vi.fn(),
            permissionMode: "safe" as const,
            onSelectPermissionMode: vi.fn(),
            onStartSession: vi.fn(),
            onResumeInterrupt: vi.fn(),
            onResumeInsufficientCredits: vi.fn(),
        };

        it.each([
            {
                id: "msg_ar",
                content: "مرحباً، تم تحليل المعمارية بنجاح.",
                expectedDir: "rtl",
            },
            {
                id: "msg_en",
                content: "Architecture verified with **zero** conflicts.",
                expectedDir: "ltr",
            },
        ])(
            "renders $expectedDir directionality for $id and escapes raw HTML tags safely",
            ({ id, content, expectedDir }) => {
                const messages: AgentConversationMessage[] = [
                    {
                        id,
                        role: "assistant",
                        content: `${content}\n<script>window.__xss=1</script>`,
                        createdAt: "2026-12-01T10:00:00Z",
                    },
                ];

                render(
                    <AgentChatPanel
                        {...baseChatPanelProps}
                        status="completed"
                        messages={messages}
                        executedNodeIds={[
                            "intent_and_scope_router_node",
                            "direct_response_node",
                        ]}
                        deferredStaleDecisionIds={[]}
                    />,
                );

                const transcript = screen.getByTestId("agent-transcript");
                expect(transcript.getAttribute("aria-label")).toBe(
                    "Agent Conversation Transcript",
                );

                const msgEl = screen.getByTestId(`agent-message-${id}`);
                expect(msgEl.getAttribute("dir")).toBe(expectedDir);
                expect(msgEl.getAttribute("data-message-role")).toBe("assistant");
                expect(msgEl.querySelector("script")).toBeNull();
                expect(
                    (window as unknown as { __xss?: number }).__xss,
                ).toBeUndefined();
            },
        );

        it("renders all 10 (9+1) canonical stages: CHAT_ONLY marks 2 completed and 8 skipped (no forced all-green)", () => {
            expect(AGENT_GRAPH_STAGES).toHaveLength(10);

            render(
                <AgentChatPanel
                    {...baseChatPanelProps}
                    status="completed"
                    currentStage="direct_response_node"
                    messages={[]}
                    executedNodeIds={[
                        "intent_and_scope_router_node",
                        "direct_response_node",
                    ]}
                    deferredStaleDecisionIds={[]}
                />,
            );

            const completedIds = new Set([
                "intent_and_scope_router_node",
                "direct_response_node",
            ]);

            for (const stage of AGENT_GRAPH_STAGES) {
                const el = screen.getByTestId(`agent-stage-${stage.id}`);
                expect(el.getAttribute("data-stage-state")).toBe(
                    completedIds.has(stage.id) ? "completed" : "skipped",
                );
            }
        });

        it("transitions post_settlement_viability_gate_node from active to completed during multi-wave revalidation", () => {
            const { rerender } = render(
                <AgentChatPanel
                    {...baseChatPanelProps}
                    status="running_graph"
                    currentStage="post_settlement_viability_gate_node"
                    messages={[]}
                    executedNodeIds={[
                        "intent_and_scope_router_node",
                        "search_discovery_node",
                        "assumption_extractor_node",
                        "conflict_and_weight_gate_node",
                        "jev_conformal_scorer_node",
                        "hitl_clarification_node",
                    ]}
                    deferredStaleDecisionIds={[]}
                />,
            );

            expect(
                screen
                    .getByTestId("agent-stage-post_settlement_viability_gate_node")
                    .getAttribute("data-stage-state"),
            ).toBe("active");

            rerender(
                <AgentChatPanel
                    {...baseChatPanelProps}
                    status="completed"
                    currentStage="direct_response_node"
                    messages={[]}
                    executedNodeIds={[
                        "intent_and_scope_router_node",
                        "search_discovery_node",
                        "assumption_extractor_node",
                        "conflict_and_weight_gate_node",
                        "jev_conformal_scorer_node",
                        "hitl_clarification_node",
                        "post_settlement_viability_gate_node",
                        "ledger_commit_node",
                        "direct_response_node",
                    ]}
                    deferredStaleDecisionIds={[]}
                />,
            );

            expect(
                screen
                    .getByTestId("agent-stage-post_settlement_viability_gate_node")
                    .getAttribute("data-stage-state"),
            ).toBe("completed");
        });

        it("renders agent-error-alert while preserving transcript on failed status, and renders non-blocking deferred stale disclosure", () => {
            const onOpenDecisionGraph = vi.fn();

            render(
                <AgentChatPanel
                    {...baseChatPanelProps}
                    status="failed"
                    error="SERVICE_UNAVAILABLE: upstream timeout"
                    messages={[
                        {
                            id: "user_1",
                            role: "user",
                            content: "Update auth spec",
                            createdAt: "2026-12-01T10:00:00Z",
                        },
                    ]}
                    executedNodeIds={[]}
                    deferredStaleDecisionIds={["dec_leaf_1"]}
                    onOpenDecisionGraph={onOpenDecisionGraph}
                />,
            );

            expect(screen.getByTestId("agent-error-alert").textContent).toContain(
                "SERVICE_UNAVAILABLE: upstream timeout",
            );
            expect(screen.getByTestId("agent-message-user_1").textContent).toContain(
                "Update auth spec",
            );

            const disclosure = screen.getByTestId("agent-deferred-stale-disclosure");
            expect(disclosure.textContent).toContain("dec_leaf_1");

            fireEvent.click(
                screen.getByTestId("agent-inspect-deferred-stale-button"),
            );
            expect(onOpenDecisionGraph).toHaveBeenCalledWith({
                includeInactive: true,
            });
        });
    });

    // ------------------------------------------------------------------------
    // 3. HITLQuestionCard & useAIStream.resumeAgentInterrupt (Guarded HITL v2)
    // ------------------------------------------------------------------------

    describe("3. Guarded HITL v2 (Pagination 5/5/2, Conformal Pruning, Candidate Badges & overrideReason)", () => {
        it("paginates 12 questions (5/5/2), preserves answers/notes across pages, jumps to errored page on submit, and resets to page 0 on new batchKey", () => {
            expect(HITL_PAGE_SIZE).toBe(5);
            const questions = Array.from({ length: 12 }, (_, idx) =>
                makeQuestion(idx + 1),
            );
            const onSubmit = vi.fn();

            const { rerender } = render(
                <HITLQuestionCard questions={questions} onSubmit={onSubmit} />,
            );

            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe(
                "Page 1 of 3",
            );
            expect(screen.getByTestId("hitl-option-q_1-opt_a").textContent).toContain(
                "Option A for Q1",
            );
            expect(screen.queryByTestId("hitl-option-q_6-opt_a")).toBeNull();

            // Answer page 1 (Q1..Q5)
            for (let i = 1; i <= 5; i++) {
                fireEvent.click(screen.getByTestId(`hitl-option-q_${i}-opt_a`));
            }

            // Advance to page 2 (Q6..Q10)
            fireEvent.click(screen.getByTestId("hitl-pagination-next"));
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe(
                "Page 2 of 3",
            );
            expect(screen.getByTestId("hitl-option-q_6-opt_a").textContent).toContain(
                "Option A for Q6",
            );
            expect(screen.queryByTestId("hitl-option-q_11-opt_a")).toBeNull();

            for (let i = 6; i <= 10; i++) {
                fireEvent.click(screen.getByTestId(`hitl-option-q_${i}-opt_b`));
            }

            // Navigate to page 3 (Q11..Q12) and answer only Q11 (leave Q12 unanswered)
            fireEvent.click(screen.getByTestId("hitl-pagination-next"));
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe(
                "Page 3 of 3",
            );
            expect(screen.getByTestId("hitl-option-q_11-opt_a").textContent).toContain(
                "Option A for Q11",
            );
            expect(screen.getByTestId("hitl-option-q_12-opt_a").textContent).toContain(
                "Option A for Q12",
            );
            fireEvent.click(screen.getByTestId("hitl-option-q_11-opt_a"));

            // Navigate back to page 1 and attempt submit -> must jump to page 3 and block
            fireEvent.click(screen.getByTestId("hitl-pagination-prev"));
            fireEvent.click(screen.getByTestId("hitl-pagination-prev"));
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe(
                "Page 1 of 3",
            );

            fireEvent.click(screen.getByTestId("hitl-submit-button"));
            expect(onSubmit).not.toHaveBeenCalled();
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe(
                "Page 3 of 3",
            );
            expect(screen.getByTestId("hitl-validation-error").getAttribute("role")).toBe(
                "alert",
            );

            // Answer Q12 and submit -> all 12 answers preserved
            fireEvent.click(screen.getByTestId("hitl-option-q_12-opt_b"));
            fireEvent.click(screen.getByTestId("hitl-submit-button"));

            expect(onSubmit).toHaveBeenCalledTimes(1);
            const payload = onSubmit.mock.calls[0]?.[0];
            expect(payload.answers).toHaveLength(12);
            expect(payload.answers[0]?.selectedOptionKey).toBe("opt_a");
            expect(payload.answers[5]?.selectedOptionKey).toBe("opt_b");
            expect(payload.answers[11]?.selectedOptionKey).toBe("opt_b");

            // Multi-wave batchKey change resets pageIndex back to 0
            const nextWaveQuestions = Array.from({ length: 6 }, (_, idx) =>
                makeQuestion(idx + 100),
            );
            rerender(
                <HITLQuestionCard
                    questions={nextWaveQuestions}
                    onSubmit={onSubmit}
                />,
            );
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe(
                "Page 1 of 2",
            );
        });

        it("enforces non-destructive guarded pruning (|C_out| >= 2): collapses outside-conformal options until 'Show all options' is clicked and submits C_out-miss cleanly", () => {
            const onSubmit = vi.fn();
            const prunedQuestion = makeQuestion(1, {
                questionId: "q_pruned",
                primaryOptionKeys: ["opt_a", "opt_b"],
                collapsedOptionKeys: ["opt_c", "opt_d"],
                options: [
                    { optionKey: "opt_a", neutralSummary: "Primary A", rationaleAndPremises: "A" },
                    { optionKey: "opt_b", neutralSummary: "Primary B", rationaleAndPremises: "B" },
                    { optionKey: "opt_c", neutralSummary: "Outside C", rationaleAndPremises: "C" },
                    { optionKey: "opt_d", neutralSummary: "Outside D", rationaleAndPremises: "D" },
                ],
            });

            render(<HITLQuestionCard question={prunedQuestion} onSubmit={onSubmit} />);

            expect(screen.getByTestId("hitl-option-q_pruned-opt_a").textContent).toContain(
                "Primary A",
            );
            expect(screen.getByTestId("hitl-option-q_pruned-opt_b").textContent).toContain(
                "Primary B",
            );
            expect(screen.queryByTestId("hitl-option-q_pruned-opt_c")).toBeNull();
            expect(screen.queryByTestId("hitl-option-q_pruned-opt_d")).toBeNull();

            fireEvent.click(screen.getByTestId("hitl-show-all-options-q_pruned"));

            const optC = screen.getByTestId("hitl-option-q_pruned-opt_c");
            const optD = screen.getByTestId("hitl-option-q_pruned-opt_d");
            expect(optC.getAttribute("data-outside-conformal")).toBe("true");
            expect(optD.getAttribute("data-outside-conformal")).toBe("true");

            fireEvent.click(optC);
            fireEvent.click(screen.getByTestId("hitl-submit-button"));

            expect(onSubmit).toHaveBeenCalledWith({
                answers: [
                    expect.objectContaining({
                        questionId: "q_pruned",
                        selectedOptionKey: "opt_c",
                    }),
                ],
            });
        });

        it("renders all options directly with Candidate badge when |C_out| <= 1 (primaryOptionKeys absent)", () => {
            const onSubmit = vi.fn();
            const candidateQuestion = makeQuestion(2, {
                questionId: "q_cand",
                candidateBadgeOptionKeys: ["opt_a"],
                options: [
                    { optionKey: "opt_a", neutralSummary: "Candidate A", rationaleAndPremises: "A" },
                    { optionKey: "opt_b", neutralSummary: "Option B", rationaleAndPremises: "B" },
                    { optionKey: "opt_c", neutralSummary: "Option C", rationaleAndPremises: "C" },
                    { optionKey: "opt_d", neutralSummary: "Option D", rationaleAndPremises: "D" },
                ],
            });

            render(<HITLQuestionCard question={candidateQuestion} onSubmit={onSubmit} />);

            expect(screen.queryByTestId("hitl-show-all-options-q_cand")).toBeNull();
            expect(screen.getByTestId("hitl-candidate-badge-q_cand-opt_a").textContent).toBe(
                "Candidate",
            );
            expect(screen.getByTestId("hitl-option-q_cand-opt_d").textContent).toContain(
                "Option D",
            );
        });

        it("defaults overrideReason to REQUIREMENT_PIVOT, allows MODEL_ASSESSMENT_ERROR, and preserves it through useAIStream.resumeAgentInterrupt", async () => {
            const onSubmit = vi.fn();
            const overrideQuestion = makeQuestion(3, {
                questionId: "antidomino_dec_1",
                isOverridePrompt: true,
            });

            const { rerender } = render(
                <HITLQuestionCard question={overrideQuestion} onSubmit={onSubmit} />,
            );

            // Default overrideReason = REQUIREMENT_PIVOT
            expect(
                screen
                    .getByTestId("hitl-override-reason-antidomino_dec_1")
                    .getAttribute("role"),
            ).toBe("radiogroup");
            fireEvent.click(screen.getByTestId("hitl-option-antidomino_dec_1-opt_a"));
            fireEvent.click(screen.getByTestId("hitl-submit-button"));
            expect(onSubmit).toHaveBeenLastCalledWith({
                answers: [
                    expect.objectContaining({
                        questionId: "antidomino_dec_1",
                        overrideReason: "REQUIREMENT_PIVOT",
                    }),
                ],
            });

            // Explicit MODEL_ASSESSMENT_ERROR
            rerender(
                <HITLQuestionCard
                    question={makeQuestion(4, {
                        questionId: "antidomino_dec_2",
                        isOverridePrompt: true,
                    })}
                    onSubmit={onSubmit}
                />,
            );
            fireEvent.click(screen.getByTestId("hitl-option-antidomino_dec_2-opt_b"));
            fireEvent.click(
                screen.getByTestId(
                    "hitl-override-reason-antidomino_dec_2-MODEL_ASSESSMENT_ERROR",
                ),
            );
            fireEvent.click(screen.getByTestId("hitl-submit-button"));
            expect(onSubmit).toHaveBeenLastCalledWith({
                answers: [
                    expect.objectContaining({
                        questionId: "antidomino_dec_2",
                        selectedOptionKey: "opt_b",
                        overrideReason: "MODEL_ASSESSMENT_ERROR",
                    }),
                ],
            });

            // Verify useAIStream preserves guarded HITL fields on interrupt + overrideReason on resumeAgentInterrupt
            mockConsumeAgentStream
                .mockImplementationOnce(
                    async (handlers: StreamHandlerOptions) => {
                        handlers.onStart?.({
                            type: "start",
                            sessionId: "sess-hitl",
                            threadId: "thread-hitl",
                            operationId: "op-hitl",
                        });
                        handlers.onInterrupt?.({
                            type: "interrupt",
                            threadId: "thread-hitl",
                            operationId: "op-hitl",
                            nodeId: "hitl_clarification_node",
                            interrupts: [
                                {
                                    value: {
                                        questions: [
                                            {
                                                questionId: "antidomino_dec_2",
                                                topicSlug: "topic-override",
                                                questionPrompt: "Override?",
                                                primaryOptionKeys: ["opt_a", "opt_b"],
                                                collapsedOptionKeys: ["opt_c"],
                                                isOverridePrompt: true,
                                                options: [
                                                    { optionKey: "opt_a", neutralSummary: "A", rationaleAndPremises: "A" },
                                                    { optionKey: "opt_b", neutralSummary: "B", rationaleAndPremises: "B" },
                                                    { optionKey: "opt_c", neutralSummary: "C", rationaleAndPremises: "C" },
                                                ],
                                            },
                                        ],
                                    },
                                },
                            ],
                        });
                    },
                )
                .mockImplementationOnce(
                    async (handlers: StreamHandlerOptions) => {
                        const reqBody = handlers.payload as {
                            resumePayload?: {
                                answers?: Array<{ overrideReason?: string }>;
                            };
                        };
                        expect(reqBody.resumePayload?.answers?.[0]?.overrideReason).toBe(
                            "MODEL_ASSESSMENT_ERROR",
                        );
                        handlers.onDone?.({
                            type: "done",
                            threadId: "thread-hitl",
                            operationId: "op-hitl",
                        });
                    },
                );

            const { result } = renderHook(() =>
                useAIStream({ workspaceId: VALID_WORKSPACE_ID }),
            );

            await act(async () => {
                await result.current.startAgentSession("Trigger override");
            });

            expect(result.current.status).toBe("awaiting_hitl");
            expect(result.current.agentGraphStage).toBe("hitl_clarification_node");
            expect(result.current.executedNodeIds).toContain("hitl_clarification_node");
            expect(result.current.activeQuestionQueue[0]?.primaryOptionKeys).toEqual([
                "opt_a",
                "opt_b",
            ]);
            expect(result.current.activeQuestionQueue[0]?.collapsedOptionKeys).toEqual([
                "opt_c",
            ]);

            await act(async () => {
                await result.current.resumeAgentInterrupt({
                    answers: [
                        {
                            questionId: "antidomino_dec_2",
                            selectedOptionKey: "opt_b",
                            overrideReason: "MODEL_ASSESSMENT_ERROR",
                        },
                    ],
                });
            });

            expect(result.current.status).toBe("completed");
        });
    });

    // ------------------------------------------------------------------------
    // 4. DecisionGraphExplorer (IN-only default, toggle, W_eff/W_base) & Sidebar Fallback
    // ------------------------------------------------------------------------

    describe("4. DecisionGraphExplorer IN-Only Default, W_eff/W_base & Sidebar Fallback", () => {
        const ledgerDoc: DecisionLedgerDocument = {
            schemaVersion: "2.1.0",
            workspaceId: VALID_WORKSPACE_ID,
            updatedAt: "2026-12-01T10:00:00Z",
            taxonomy: null,
            nodes: {
                dec_in: makeDecisionNode({
                    decisionId: "dec_in",
                    topicSlug: "active-api",
                    lifecycleStatus: "IN",
                    dependsOn: ["dec_in_root"],
                    changeWeight: {
                        structural: 20,
                        provenance: 10,
                        topology: 8,
                        surface: 4,
                        total: 42,
                        baseTotal: 42,
                        effectiveTotal: 78,
                    },
                }),
                dec_in_root: makeDecisionNode({
                    decisionId: "dec_in_root",
                    topicSlug: "core-db",
                    lifecycleStatus: "IN",
                    dependedBy: ["dec_in"],
                    changeWeight: {
                        structural: 36,
                        provenance: 22,
                        topology: 20,
                        surface: 0,
                        total: 78,
                        baseTotal: 78,
                        effectiveTotal: 78,
                    },
                }),
                dec_stale: makeDecisionNode({
                    decisionId: "dec_stale",
                    topicSlug: "stale-cache",
                    lifecycleStatus: "STALE",
                }),
                dec_superseded: makeDecisionNode({
                    decisionId: "dec_superseded",
                    topicSlug: "old-auth",
                    lifecycleStatus: "SUPERSEDED",
                    supersededByDecisionId: "dec_in",
                }),
            },
            edges: [
                {
                    edgeId: "edge_1",
                    sourceDecisionId: "dec_in",
                    targetDecisionId: "dec_in_root",
                    relation: "DEPENDS_ON",
                    edgeStrength: "HARD_PREREQUISITE",
                    confidence: 0.95,
                    justification: "API depends on DB",
                },
                {
                    edgeId: "edge_2",
                    sourceDecisionId: "dec_in",
                    targetDecisionId: "dec_superseded",
                    relation: "OVERRIDES",
                    edgeStrength: "SOFT_ALIGNMENT",
                    confidence: 0.9,
                    justification: "Replaced legacy auth",
                },
            ],
            nogoods: [],
        };

        it("shows only IN nodes and DEPENDS_ON/REFINES edges by default, reveals STALE/SUPERSEDED & OVERRIDES on toggle, and displays W_eff & W_base", () => {
            render(
                <DecisionGraphExplorer
                    isOpen={true}
                    onClose={vi.fn()}
                    ledgerDocument={ledgerDoc}
                />,
            );

            const svg = screen.getByTestId("decision-graph-svg");
            expect(svg.textContent).toContain("active-api");
            expect(svg.textContent).toContain("core-db");
            expect(svg.textContent).not.toContain("stale-cache");
            expect(svg.textContent).not.toContain("old-auth");
            expect(svg.textContent).toContain("W_eff:78 (B:42)");

            // Toggle "Show History / Inactive"
            const toggle = screen.getByTestId("decision-graph-include-inactive-toggle");
            expect(toggle.getAttribute("aria-pressed")).toBe("false");
            fireEvent.click(toggle);
            expect(toggle.getAttribute("aria-pressed")).toBe("true");

            expect(svg.textContent).toContain("stale-cache");
            expect(svg.textContent).toContain("old-auth");
            expect(svg.querySelector('path[stroke-dasharray="5 4"]')).not.toBeNull();

            // Click active-api node to inspect W_eff & W_base in Inspector Drawer
            fireEvent.click(screen.getByText("active-api"));
            const drawer = screen.getByLabelText("Decision Inspector Drawer");
            expect(drawer.textContent).toContain("W_eff: 78");
            expect(drawer.textContent).toContain("W_base: 42");
        });

        it("renders <Sidebar /> cleanly without WorkspaceTabsProvider via useOptionalWorkspaceTabs() local fallback", async () => {
            render(<Sidebar userId="user-test-7a5" />);

            const graphBtn = await screen.findByRole("button", {
                name: /Decision Graph/i,
            });
            fireEvent.click(graphBtn);

            const dialog = await screen.findByRole("dialog", {
                name: "Decision Graph Explorer",
            });
            expect(dialog.getAttribute("aria-modal")).toBe("true");
        });
    });

    // ------------------------------------------------------------------------
    // 5. Decimal Credit Balance Display (formatMicroCredits, DashboardPage, AccountPage)
    // ------------------------------------------------------------------------

    describe("5. Decimal Credit Balance Formatting & Billing UI", () => {
        it.each([
            { micro: BigInt(49_999_999), formatted: "49.9999", decimal: 49.999999 },
            { micro: BigInt(48_556_400), formatted: "48.5564", decimal: 48.5564 },
            { micro: BigInt(0), formatted: "0.00", decimal: 0 },
        ])(
            "formats $micro micro-credits as '$formatted' without integer truncation",
            ({ micro, formatted, decimal }) => {
                expect(formatMicroCredits(micro)).toBe(formatted);
                expect(microCreditsToDecimal(micro)).toBeCloseTo(decimal, 6);
            },
        );

        it("renders decimal credit balance (48.5564) and 6-decimal tooltip on DashboardPage and AccountPage", async () => {
            render(<DashboardPage />);

            await waitFor(() => {
                const el = screen.getByTitle("48.556400");
                expect(el.textContent).toContain("48.5564");
            });

            cleanup();
            render(<AccountPage />);

            await waitFor(() => {
                const el = screen.getByTitle("48.556400");
                expect(el.textContent).toContain("48.5564");
            });
        });
    });
});
