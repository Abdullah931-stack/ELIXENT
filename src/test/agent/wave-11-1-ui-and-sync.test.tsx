/**
 * @vitest-environment jsdom
 *
 * Phase 11 — Wave 11.1 Comprehensive Unit & Integration Test Suite:
 * 1. HITLQuestionCard (`src/components/agent/hitl-question-card.tsx`)
 * 2. AgentChatPanel (`src/components/agent/chat-panel.tsx`)
 * 3. AIToolbar (`src/components/editor/ai-toolbar.tsx`)
 * 4. useAIStream Vault Gates, HITL Interrupts & Section Synthesis (`src/hooks/use-ai-stream.ts`)
 */

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, renderHook, act } from "@testing-library/react";
import { HITLQuestionCard, HITL_PAGE_SIZE, type HITLQuestionItem } from "@/components/agent/hitl-question-card";
import { AgentChatPanel } from "@/components/agent/chat-panel";
import { AIToolbar } from "@/components/editor/ai-toolbar";
import type { ATMSDecisionNode } from "@/core/agent/atms/dag";
import { PROJECT_TAXONOMY_SENTINEL_ID } from "@/core/agent/taxonomy/predefined-tags";
import type { GhostHunk, EditorAdapter } from "@/components/editor/markdown/types";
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

// Hermetic HTTP boundary stub so pre-stream workspace vault hydration does not boot @/server/app
vi.mock("@/client/rpc-client", () => ({
    getUserFiles: vi.fn().mockResolvedValue({ success: true, data: [] }),
    getFile: vi.fn().mockResolvedValue({ success: false, data: null }),
    toggleFileEncryption: vi.fn().mockResolvedValue({ success: true }),
    listWorkspacesRpc: vi.fn().mockResolvedValue({ success: true, data: [] }),
    updateFileContent: vi.fn().mockResolvedValue({ success: true }),
}));

import modelsConfig from "@/config/models.config.json";
import { AgentStreamRequestPayloadSchema } from "@/core/agent/stream-payload";
import { useAIStream } from "@/hooks/use-ai-stream";

const SAMPLE_QUESTIONS: HITLQuestionItem[] = [
    {
        questionId: "q_storage_engine",
        topicSlug: "storage-architecture",
        questionPrompt: "Which primary persistence engine should store the ATMS ledger?",
        contextExplanation: "High concurrency requires deterministic ACID isolation.",
        options: [
            {
                optionKey: "opt_postgres",
                neutralSummary: "Neon Serverless PostgreSQL",
                rationaleAndPremises: "Strict serializable transactions and native JSONB indexing.",
            },
            {
                optionKey: "opt_sqlite",
                neutralSummary: "Embedded SQLite Replica",
                rationaleAndPremises: "Zero network hop latency for single-node deployments.",
            },
        ],
    },
    {
        questionId: "q_sync_protocol",
        topicSlug: "offline-sync-protocol",
        questionPrompt: "How should concurrent section edits be reconciled?",
        options: [
            {
                optionKey: "opt_diff3",
                neutralSummary: "Section-Level 3-Way Diff3 Merge",
                rationaleAndPremises: "Preserves non-overlapping user edits with deterministic conflict markers.",
            },
            {
                optionKey: "opt_lww",
                neutralSummary: "Last-Writer-Wins Overwrite",
                rationaleAndPremises: "Simpler implementation at the risk of overwriting concurrent paragraphs.",
            },
        ],
    },
];

const SAMPLE_DECISION_NODE: ATMSDecisionNode = {
    decisionId: "dec_storage_01",
    topicSlug: "storage-architecture",
    questionPrompt: "Which primary persistence engine should store the ATMS ledger?",
    selectedOptionKey: "opt_postgres",
    runnerUpOptionKey: "opt_sqlite",
    selectionRationale: "Selected Neon PostgreSQL for multi-device ACID guarantees.",
    evaluatedAlternatives: [
        {
            optionKey: "opt_postgres",
            neutralSummary: "Neon Serverless PostgreSQL",
            rationaleAndPremises: "ACID compliance across serverless functions.",
            normalizedProbability: 0.82,
        },
        {
            optionKey: "opt_sqlite",
            neutralSummary: "Embedded SQLite Replica",
            rationaleAndPremises: "Local-only write lock constraints.",
            normalizedProbability: 0.18,
        },
    ],
    dependsOn: ["dec_auth_00"],
    dependedBy: ["dec_sync_02"],
    affectedSections: [
        { fileId: "file-arch-1", headingSlug: "storage-layer" },
    ],
    status: "APPROVED_DIRECT",
    lifecycleStatus: "IN",
    impactTier: "CORE_ARCHITECTURAL",
    isLoadBearing: true,
    conceptTags: ["database", "consistency"],
};

describe("Phase 11 — Wave 11.1 UI Components & Orchestration Suite", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe("1. HITLQuestionCard Component", () => {
        it("returns null when questions array is empty and no single question prop is provided", () => {
            const { container } = render(
                <HITLQuestionCard questions={[]} onSubmit={vi.fn()} />
            );
            expect(container.firstChild).toBeNull();
        });

        it("normalizes a single question prop into a 1-item batch and renders all metadata", () => {
            render(
                <HITLQuestionCard
                    question={SAMPLE_QUESTIONS[0]}
                    onSubmit={vi.fn()}
                />
            );

            expect(screen.getByTestId("hitl-question-card")).toBeDefined();
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("0/1 answered");
            expect(screen.getByTestId("hitl-topic-slug-q_storage_engine").textContent).toBe(
                "storage-architecture"
            );
            expect(screen.getByTestId("hitl-context-q_storage_engine").textContent).toContain(
                "High concurrency requires deterministic ACID isolation."
            );
        });

        it("blocks submission with validation errors when any question is unanswered, then clears error upon selection", async () => {
            const onSubmit = vi.fn();
            render(
                <HITLQuestionCard
                    questions={SAMPLE_QUESTIONS}
                    onSubmit={onSubmit}
                />
            );

            // Answer only the first question
            fireEvent.click(screen.getByTestId("hitl-option-q_storage_engine-opt_postgres"));
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("1/2 answered");

            // Attempt submit with second question unanswered
            fireEvent.submit(screen.getByTestId("hitl-question-card"));

            expect(onSubmit).not.toHaveBeenCalled();
            expect(screen.getByTestId("hitl-question-error-q_sync_protocol").textContent).toContain(
                "Please select an architectural option"
            );
            expect(screen.getByTestId("hitl-validation-error")).toBeDefined();

            // Selecting an option on the second question immediately clears the error
            fireEvent.click(screen.getByTestId("hitl-option-q_sync_protocol-opt_diff3"));
            expect(screen.queryByTestId("hitl-question-error-q_sync_protocol")).toBeNull();
            expect(screen.queryByTestId("hitl-validation-error")).toBeNull();
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("2/2 answered");

            // Now submit succeeds and passes ClarificationResponseSchema-validated payload
            fireEvent.submit(screen.getByTestId("hitl-question-card"));
            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledTimes(1);
                expect(onSubmit).toHaveBeenCalledWith({
                    answers: [
                        {
                            questionId: "q_storage_engine",
                            selectedOptionKey: "opt_postgres",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                        {
                            questionId: "q_sync_protocol",
                            selectedOptionKey: "opt_diff3",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });
        });

        it("enforces MAX_CUSTOM_NOTES_LENGTH (500 chars) and trims valid custom notes", async () => {
            const onSubmit = vi.fn();
            render(
                <HITLQuestionCard
                    question={SAMPLE_QUESTIONS[0]}
                    onSubmit={onSubmit}
                />
            );

            fireEvent.click(screen.getByTestId("hitl-option-q_storage_engine-opt_postgres"));
            const notesInput = screen.getByTestId("hitl-custom-notes-q_storage_engine");

            // Exceed 500 characters
            const overLimitNotes = "x".repeat(505);
            fireEvent.change(notesInput, { target: { value: overLimitNotes } });
            expect(screen.getByTestId("hitl-char-count-q_storage_engine").textContent).toBe("505/500");

            fireEvent.submit(screen.getByTestId("hitl-question-card"));
            expect(onSubmit).not.toHaveBeenCalled();
            expect(screen.getByTestId("hitl-question-error-q_storage_engine").textContent).toContain(
                "Custom notes cannot exceed 500 characters"
            );

            // Update to valid notes with surrounding whitespace
            fireEvent.change(notesInput, {
                target: { value: "  Must support connection pooling via PgBouncer.  " },
            });
            fireEvent.submit(screen.getByTestId("hitl-question-card"));

            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledWith({
                    answers: [
                        {
                            questionId: "q_storage_engine",
                            selectedOptionKey: "opt_postgres",
                            customNotes: "Must support connection pooling via PgBouncer.",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });
        });

        it("disables controls and displays Resuming Agent state when isSubmitting is true", () => {
            const onSubmit = vi.fn();
            render(
                <HITLQuestionCard
                    question={SAMPLE_QUESTIONS[0]}
                    onSubmit={onSubmit}
                    isSubmitting={true}
                />
            );

            const submitBtn = screen.getByTestId("hitl-submit-button") as HTMLButtonElement;
            expect(submitBtn.disabled).toBe(true);
            expect(submitBtn.textContent).toContain("Resuming Agent...");
        });

        it("allows switching options back and forth and clears previous question error upon new selection", async () => {
            const onSubmit = vi.fn();
            render(
                <HITLQuestionCard
                    question={SAMPLE_QUESTIONS[0]}
                    onSubmit={onSubmit}
                />
            );

            fireEvent.click(screen.getByTestId("hitl-option-q_storage_engine-opt_postgres"));
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("1/1 answered");

            fireEvent.click(screen.getByTestId("hitl-option-q_storage_engine-opt_sqlite"));
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("1/1 answered");

            fireEvent.submit(screen.getByTestId("hitl-question-card"));
            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledWith({
                    answers: [
                        {
                            questionId: "q_storage_engine",
                            selectedOptionKey: "opt_sqlite",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });
        });

        it("omits customNotes key from submission payload when input consists only of whitespace", async () => {
            const onSubmit = vi.fn();
            render(
                <HITLQuestionCard
                    question={SAMPLE_QUESTIONS[0]}
                    onSubmit={onSubmit}
                />
            );

            fireEvent.click(screen.getByTestId("hitl-option-q_storage_engine-opt_postgres"));
            const notesInput = screen.getByTestId("hitl-custom-notes-q_storage_engine");
            fireEvent.change(notesInput, { target: { value: "     \n   \t  " } });

            fireEvent.submit(screen.getByTestId("hitl-question-card"));
            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledTimes(1);
                const submittedAnswer = onSubmit.mock.calls[0][0].answers[0];
                expect(submittedAnswer.customNotes).toBeUndefined();
            });
        });

        it("accepts customNotes at the exact boundary of 500 characters", async () => {
            const onSubmit = vi.fn();
            render(
                <HITLQuestionCard
                    question={SAMPLE_QUESTIONS[0]}
                    onSubmit={onSubmit}
                />
            );

            fireEvent.click(screen.getByTestId("hitl-option-q_storage_engine-opt_postgres"));
            const notesInput = screen.getByTestId("hitl-custom-notes-q_storage_engine");
            const exactly500 = "x".repeat(500);
            fireEvent.change(notesInput, { target: { value: exactly500 } });

            expect(screen.getByTestId("hitl-char-count-q_storage_engine").textContent).toBe("500/500");
            fireEvent.submit(screen.getByTestId("hitl-question-card"));

            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledTimes(1);
                expect(onSubmit.mock.calls[0][0].answers[0].customNotes).toBe(exactly500);
            });
        });

        it("disables all interactions when disabled={true}", () => {
            const onSubmit = vi.fn();
            render(
                <HITLQuestionCard
                    question={SAMPLE_QUESTIONS[0]}
                    onSubmit={onSubmit}
                    disabled={true}
                />
            );

            const optLabel = screen.getByTestId("hitl-option-q_storage_engine-opt_postgres");
            const radioInput = optLabel.querySelector("input[type='radio']") as HTMLInputElement;
            expect(radioInput.disabled).toBe(true);

            fireEvent.click(optLabel);
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("0/1 answered");

            const submitBtn = screen.getByTestId("hitl-submit-button");
            expect(submitBtn.hasAttribute("disabled")).toBe(true);
        });

        it("paginates up to 12 queued questions at 5/page, preserves answers & notes across pages, auto-jumps to the first errored page, and resets pageIndex when batchKey changes", async () => {
            expect(HITL_PAGE_SIZE).toBe(5);
            const twelveQuestions: HITLQuestionItem[] = Array.from({ length: 12 }, (_, idx) => ({
                questionId: `q_batch_${idx + 1}`,
                topicSlug: `topic_${idx + 1}`,
                questionPrompt: `Clarification question ${idx + 1}?`,
                options: [
                    { optionKey: "opt_a", neutralSummary: `Option A for Q${idx + 1}` },
                    { optionKey: "opt_b", neutralSummary: `Option B for Q${idx + 1}` },
                ],
            }));

            const onSubmit = vi.fn();
            const { rerender } = render(
                <HITLQuestionCard questions={twelveQuestions} onSubmit={onSubmit} />
            );

            // Page 1 renders items 1..5
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe("Page 1 of 3");
            expect(screen.getByTestId("hitl-question-item-q_batch_1")).toBeDefined();
            expect(screen.getByTestId("hitl-question-item-q_batch_5")).toBeDefined();
            expect(screen.queryByTestId("hitl-question-item-q_batch_6")).toBeNull();

            // Answer all 5 questions on Page 1 and enter custom notes on Q1
            for (let i = 1; i <= 5; i++) {
                fireEvent.click(screen.getByTestId(`hitl-option-q_batch_${i}-opt_a`));
            }
            fireEvent.change(screen.getByTestId("hitl-custom-notes-q_batch_1"), {
                target: { value: "Keep Q1 notes across pages" },
            });
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("5/12 answered");

            // Navigate to Page 2 (items 6..10) and answer all 5
            fireEvent.click(screen.getByTestId("hitl-pagination-next"));
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe("Page 2 of 3");
            expect(screen.getByTestId("hitl-question-item-q_batch_6")).toBeDefined();
            expect(screen.getByTestId("hitl-question-item-q_batch_10")).toBeDefined();
            for (let i = 6; i <= 10; i++) {
                fireEvent.click(screen.getByTestId(`hitl-option-q_batch_${i}-opt_b`));
            }
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("10/12 answered");

            // Navigate back to Page 1 -> verify Q1 selection and notes persisted
            fireEvent.click(screen.getByTestId("hitl-pagination-prev"));
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe("Page 1 of 3");
            expect(
                (screen.getByTestId("hitl-custom-notes-q_batch_1") as HTMLTextAreaElement).value
            ).toBe("Keep Q1 notes across pages");
            expect(
                (
                    screen
                        .getByTestId("hitl-option-q_batch_1-opt_a")
                        .querySelector("input[type='radio']") as HTMLInputElement
                ).checked
            ).toBe(true);

            // Submitting while Page 3 (Q11, Q12) is unanswered blocks submit and auto-jumps to Page 3
            fireEvent.submit(screen.getByTestId("hitl-question-card"));
            expect(onSubmit).not.toHaveBeenCalled();
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe("Page 3 of 3");
            expect(screen.getByTestId("hitl-question-error-q_batch_11")).toBeDefined();
            expect(screen.getByTestId("hitl-question-item-q_batch_12")).toBeDefined();

            // Answer Q11 & Q12 and submit -> all 12 answers validated and submitted
            fireEvent.click(screen.getByTestId("hitl-option-q_batch_11-opt_a"));
            fireEvent.click(screen.getByTestId("hitl-option-q_batch_12-opt_b"));
            expect(screen.getByTestId("hitl-progress-badge").textContent).toBe("12/12 answered");

            fireEvent.submit(screen.getByTestId("hitl-question-card"));
            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledTimes(1);
            });
            const submittedAnswers = onSubmit.mock.calls[0][0].answers;
            expect(submittedAnswers).toHaveLength(12);
            expect(submittedAnswers[0]).toMatchObject({
                questionId: "q_batch_1",
                selectedOptionKey: "opt_a",
                customNotes: "Keep Q1 notes across pages",
            });
            expect(submittedAnswers[5]).toMatchObject({
                questionId: "q_batch_6",
                selectedOptionKey: "opt_b",
            });
            expect(submittedAnswers[11]).toMatchObject({
                questionId: "q_batch_12",
                selectedOptionKey: "opt_b",
            });

            // Multi-wave batchKey change resets pageIndex from Page 3 back to Page 1
            const nextWaveBatch: HITLQuestionItem[] = Array.from({ length: 6 }, (_, idx) => ({
                questionId: `q_wave2_${idx + 1}`,
                topicSlug: `wave2_topic_${idx + 1}`,
                questionPrompt: `Wave 2 question ${idx + 1}?`,
                options: [
                    { optionKey: "opt_x", neutralSummary: "Option X" },
                    { optionKey: "opt_y", neutralSummary: "Option Y" },
                ],
            }));
            rerender(<HITLQuestionCard questions={nextWaveBatch} onSubmit={onSubmit} />);
            expect(screen.getByTestId("hitl-pagination-indicator").textContent).toBe("Page 1 of 2");
            expect(screen.getByTestId("hitl-question-item-q_wave2_1")).toBeDefined();
        });

        it("supports non-destructive guarded option pruning ('Show all options' for |C_out|>=2) and direct Candidate badge display (|C_out|<=1)", async () => {
            const onSubmit = vi.fn();
            const guardedQuestions: HITLQuestionItem[] = [
                {
                    questionId: "q_pruned",
                    topicSlug: "conformal-pruned",
                    questionPrompt: "Select cache topology:",
                    options: [
                        {
                            optionKey: "opt_redis",
                            neutralSummary: "Redis Cluster",
                            technicalConstraints: ["Requires managed Redis endpoint"],
                        },
                        { optionKey: "opt_memcached", neutralSummary: "Memcached Pool" },
                        { optionKey: "opt_inmem", neutralSummary: "Process Memory LRU" },
                        { optionKey: "opt_disk", neutralSummary: "Local Disk Cache" },
                    ],
                    primaryOptionKeys: ["opt_redis", "opt_memcached"],
                    collapsedOptionKeys: ["opt_inmem", "opt_disk"],
                },
                {
                    questionId: "q_candidate_unpruned",
                    topicSlug: "candidate-badge",
                    questionPrompt: "Select serialization format:",
                    options: [
                        { optionKey: "opt_json", neutralSummary: "JSON" },
                        { optionKey: "opt_cbor", neutralSummary: "CBOR" },
                        { optionKey: "opt_proto", neutralSummary: "Protobuf" },
                    ],
                    candidateBadgeOptionKeys: ["opt_cbor"],
                },
            ];

            render(<HITLQuestionCard questions={guardedQuestions} onSubmit={onSubmit} />);

            // |C_out| >= 2: primary options + technicalConstraints visible; collapsed options hidden behind toggle
            expect(screen.getByTestId("hitl-option-q_pruned-opt_redis")).toBeDefined();
            expect(screen.getByTestId("hitl-option-constraints-q_pruned-opt_redis").textContent).toContain(
                "Requires managed Redis endpoint"
            );
            expect(screen.getByTestId("hitl-option-q_pruned-opt_memcached")).toBeDefined();
            expect(screen.queryByTestId("hitl-option-q_pruned-opt_inmem")).toBeNull();
            expect(screen.queryByTestId("hitl-option-q_pruned-opt_disk")).toBeNull();

            const toggleBtn = screen.getByTestId("hitl-show-all-options-q_pruned");
            expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
            expect(toggleBtn.textContent).toContain("Show all options (2 more)");

            // Expanding reveals collapsed options marked outside-conformal and selectable
            fireEvent.click(toggleBtn);
            expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
            const outsideOpt = screen.getByTestId("hitl-option-q_pruned-opt_inmem");
            expect(outsideOpt.getAttribute("data-outside-conformal")).toBe("true");
            expect(outsideOpt.textContent).toContain("Outside conformal set");

            // |C_out| <= 1: all options rendered directly with Candidate badge on candidateBadgeOptionKeys
            expect(screen.queryByTestId("hitl-show-all-options-q_candidate_unpruned")).toBeNull();
            expect(screen.getByTestId("hitl-option-q_candidate_unpruned-opt_json")).toBeDefined();
            expect(screen.getByTestId("hitl-option-q_candidate_unpruned-opt_cbor")).toBeDefined();
            expect(screen.getByTestId("hitl-option-q_candidate_unpruned-opt_proto")).toBeDefined();
            expect(screen.getByTestId("hitl-candidate-badge-q_candidate_unpruned-opt_cbor").textContent).toBe(
                "Candidate"
            );
            expect(screen.queryByTestId("hitl-candidate-badge-q_candidate_unpruned-opt_json")).toBeNull();

            // Select an outside-conformal option on q_pruned and submit -> preserves exact optionKey
            fireEvent.click(outsideOpt);
            fireEvent.click(screen.getByTestId("hitl-option-q_candidate_unpruned-opt_cbor"));
            fireEvent.submit(screen.getByTestId("hitl-question-card"));

            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledWith({
                    answers: [
                        {
                            questionId: "q_pruned",
                            selectedOptionKey: "opt_inmem",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                        {
                            questionId: "q_candidate_unpruned",
                            selectedOptionKey: "opt_cbor",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });
        });

        it("renders overrideReason selector on override prompts with REQUIREMENT_PIVOT default and forwards MODEL_ASSESSMENT_ERROR when chosen", async () => {
            const onSubmit = vi.fn();
            const overrideQuestions: HITLQuestionItem[] = [
                {
                    questionId: "q_override_explicit",
                    topicSlug: "auth-strategy",
                    questionPrompt: "Override prior JWT session strategy?",
                    isOverridePrompt: true,
                    options: [
                        { optionKey: "confirm_override", neutralSummary: "Override with opaque cookies" },
                        { optionKey: "preserve_prior", neutralSummary: "Keep prior JWT sessions" },
                    ],
                },
                {
                    questionId: "antidomino_dec_prior_99",
                    topicSlug: "db-engine",
                    questionPrompt: "Override prior database decision?",
                    options: [
                        { optionKey: "confirm_override", neutralSummary: "Switch to PostgreSQL" },
                        { optionKey: "preserve_prior", neutralSummary: "Keep SQLite" },
                    ],
                },
                {
                    questionId: "q_regular_non_override",
                    topicSlug: "logging-level",
                    questionPrompt: "Choose default log verbosity:",
                    isOverridePrompt: false,
                    options: [
                        { optionKey: "opt_info", neutralSummary: "INFO" },
                        { optionKey: "opt_debug", neutralSummary: "DEBUG" },
                    ],
                },
            ];

            render(<HITLQuestionCard questions={overrideQuestions} onSubmit={onSubmit} />);

            // Both override questions render overrideReason radiogroup; regular question does not
            expect(screen.getByTestId("hitl-override-reason-q_override_explicit")).toBeDefined();
            expect(screen.getByTestId("hitl-override-reason-antidomino_dec_prior_99")).toBeDefined();
            expect(screen.queryByTestId("hitl-override-reason-q_regular_non_override")).toBeNull();

            // Default selection on override prompts is REQUIREMENT_PIVOT
            const defaultPivotRadio = screen
                .getByTestId("hitl-override-reason-q_override_explicit-REQUIREMENT_PIVOT")
                .querySelector("input[type='radio']") as HTMLInputElement;
            expect(defaultPivotRadio.checked).toBe(true);

            // Switch second override prompt to MODEL_ASSESSMENT_ERROR
            fireEvent.click(
                screen.getByTestId("hitl-override-reason-antidomino_dec_prior_99-MODEL_ASSESSMENT_ERROR")
            );

            fireEvent.click(screen.getByTestId("hitl-option-q_override_explicit-confirm_override"));
            fireEvent.click(screen.getByTestId("hitl-option-antidomino_dec_prior_99-confirm_override"));
            fireEvent.click(screen.getByTestId("hitl-option-q_regular_non_override-opt_info"));

            fireEvent.submit(screen.getByTestId("hitl-question-card"));
            await waitFor(() => {
                expect(onSubmit).toHaveBeenCalledWith({
                    answers: [
                        {
                            questionId: "q_override_explicit",
                            selectedOptionKey: "confirm_override",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                        {
                            questionId: "antidomino_dec_prior_99",
                            selectedOptionKey: "confirm_override",
                            overrideReason: "MODEL_ASSESSMENT_ERROR",
                        },
                        {
                            questionId: "q_regular_non_override",
                            selectedOptionKey: "opt_info",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });
        });
    });

    describe("2. AgentChatPanel Component", () => {
        const makeRequiredPanelProps = () => ({
            messages: [] as ReadonlyArray<import("@/core/agent/reducers").AgentConversationMessage>,
            executedNodeIds: [] as ReadonlyArray<string>,
            deferredStaleDecisionIds: [] as ReadonlyArray<string>,
            selectedSystem2ModelId: "google/gemini-3.8-flash",
            onSelectSystem2Model: vi.fn(),
            permissionMode: "safe" as const,
            onSelectPermissionMode: vi.fn(),
            onResumeInsufficientCredits: vi.fn(),
        });

        it("returns null when isOpen is false", () => {
            const { container } = render(
                <AgentChatPanel
                    isOpen={false}
                    status="idle"
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(container.firstChild).toBeNull();
        });

        it("computes canonical 9+1 stage pipeline states accurately across status, node aliases, skipped paths, PSVG, and failed/aborted states", () => {
            const { rerender } = render(
                <AgentChatPanel
                    status="running_graph"
                    currentStage="confidence_classifier_node"
                    {...makeRequiredPanelProps()}
                    executedNodeIds={[
                        "intent_and_scope_router_node",
                        "search_discovery_node",
                        "assumption_extractor_node",
                    ]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            // Stage 5 (jev_conformal_scorer_node via alias confidence_classifier_node):
            // executed stages 1-3 completed, unexecuted earlier stage 4 skipped, stage 5 active, later stages upcoming
            expect(
                screen.getByTestId("agent-stage-intent_and_scope_router_node").getAttribute("data-stage-state")
            ).toBe("completed");
            expect(
                screen.getByTestId("agent-stage-search_discovery_node").getAttribute("data-stage-state")
            ).toBe("completed");
            expect(
                screen.getByTestId("agent-stage-assumption_extractor_node").getAttribute("data-stage-state")
            ).toBe("completed");
            expect(
                screen.getByTestId("agent-stage-conflict_and_weight_gate_node").getAttribute("data-stage-state")
            ).toBe("skipped");
            expect(
                screen.getByTestId("agent-stage-jev_conformal_scorer_node").getAttribute("data-stage-state")
            ).toBe("active");
            expect(
                screen.getByTestId("agent-stage-ledger_commit_node").getAttribute("data-stage-state")
            ).toBe("upcoming");

            // awaiting_hitl -> hitl_clarification_node is active
            rerender(
                <AgentChatPanel
                    status="awaiting_hitl"
                    {...makeRequiredPanelProps()}
                    executedNodeIds={["intent_and_scope_router_node", "jev_conformal_scorer_node"]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(
                screen.getByTestId("agent-stage-hitl_clarification_node").getAttribute("data-stage-state")
            ).toBe("active");
            expect(
                screen.getByTestId("agent-stage-workspace_mutator_node").getAttribute("data-stage-state")
            ).toBe("upcoming");

            // post_settlement_viability_gate_node active transition
            rerender(
                <AgentChatPanel
                    status="running_graph"
                    currentStage="post_settlement_viability_gate_node"
                    {...makeRequiredPanelProps()}
                    executedNodeIds={["intent_and_scope_router_node", "hitl_clarification_node"]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(
                screen
                    .getByTestId("agent-stage-post_settlement_viability_gate_node")
                    .getAttribute("data-stage-state")
            ).toBe("active");

            // streaming_hunks -> workspace_mutator_node is active
            rerender(
                <AgentChatPanel
                    status="streaming_hunks"
                    {...makeRequiredPanelProps()}
                    executedNodeIds={[
                        "intent_and_scope_router_node",
                        "post_settlement_viability_gate_node",
                        "ledger_commit_node",
                    ]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(
                screen.getByTestId("agent-stage-workspace_mutator_node").getAttribute("data-stage-state")
            ).toBe("active");
            expect(
                screen
                    .getByTestId("agent-stage-post_settlement_viability_gate_node")
                    .getAttribute("data-stage-state")
            ).toBe("completed");

            // CHAT_ONLY completed -> ONLY executed stages completed, remaining 8 stages skipped (no forced all-green)
            rerender(
                <AgentChatPanel
                    status="completed"
                    {...makeRequiredPanelProps()}
                    executedNodeIds={["intent_and_scope_router_node", "direct_response_node"]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(
                screen.getByTestId("agent-stage-intent_and_scope_router_node").getAttribute("data-stage-state")
            ).toBe("completed");
            expect(
                screen.getByTestId("agent-stage-direct_response_node").getAttribute("data-stage-state")
            ).toBe("completed");
            for (const skippedStageId of [
                "search_discovery_node",
                "assumption_extractor_node",
                "conflict_and_weight_gate_node",
                "jev_conformal_scorer_node",
                "hitl_clarification_node",
                "post_settlement_viability_gate_node",
                "ledger_commit_node",
                "workspace_mutator_node",
            ]) {
                expect(
                    screen.getByTestId(`agent-stage-${skippedStageId}`).getAttribute("data-stage-state")
                ).toBe("skipped");
            }

            // failed & aborted terminal states mark stop stage without turning upcoming stages completed
            rerender(
                <AgentChatPanel
                    status="failed"
                    currentStage="jev_conformal_scorer_node"
                    {...makeRequiredPanelProps()}
                    executedNodeIds={["intent_and_scope_router_node", "search_discovery_node"]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(
                screen.getByTestId("agent-stage-jev_conformal_scorer_node").getAttribute("data-stage-state")
            ).toBe("failed");
            expect(
                screen.getByTestId("agent-stage-ledger_commit_node").getAttribute("data-stage-state")
            ).toBe("upcoming");

            rerender(
                <AgentChatPanel
                    status="aborted"
                    currentStage="search_discovery_node"
                    {...makeRequiredPanelProps()}
                    executedNodeIds={["intent_and_scope_router_node"]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(
                screen.getByTestId("agent-stage-search_discovery_node").getAttribute("data-stage-state")
            ).toBe("aborted");
        });

        it("renders ATMS Decision Ledger nodes while filtering out reserved __PROJECT_TAXONOMY__ entries", () => {
            const ledgerWithReservedRecord = {
                [PROJECT_TAXONOMY_SENTINEL_ID]: {
                    decisionId: PROJECT_TAXONOMY_SENTINEL_ID,
                    topicSlug: "system-taxonomy",
                } as unknown as ATMSDecisionNode,
                dec_storage_01: SAMPLE_DECISION_NODE,
            };

            render(
                <AgentChatPanel
                    status="preview_ready"
                    masterDecisionLedger={ledgerWithReservedRecord}
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            expect(screen.queryByTestId(`decision-node-${PROJECT_TAXONOMY_SENTINEL_ID}`)).toBeNull();
            expect(screen.getByTestId("decision-node-dec_storage_01")).toBeDefined();
            expect(screen.getByTestId("decision-topic-dec_storage_01").textContent).toBe("storage-architecture");
            expect(screen.getByTestId("decision-status-dec_storage_01").textContent).toBe("APPROVED_DIRECT");
            expect(screen.getByTestId("decision-impact-dec_storage_01").textContent).toBe("CORE_ARCHITECTURAL");
            expect(screen.getByTestId("decision-load-bearing-dec_storage_01").textContent).toBe("Load-Bearing");
            expect(screen.getByTestId("decision-selected-option-dec_storage_01").textContent).toContain("opt_postgres");
            expect(screen.getByTestId("decision-runner-up-dec_storage_01").textContent).toContain("opt_sqlite");
            expect(screen.getByTestId("decision-rationale-dec_storage_01").textContent).toContain(
                "Selected Neon PostgreSQL"
            );
            expect(screen.getByTestId("decision-tags-dec_storage_01").textContent).toContain("#database");
            expect(screen.getByTestId("decision-alternative-dec_storage_01-opt_postgres").textContent).toContain("82%");
            expect(screen.getByTestId("decision-depends-on-dec_storage_01").textContent).toContain("dec_auth_00");
            expect(screen.getByTestId("decision-depended-by-dec_storage_01").textContent).toContain("dec_sync_02");
            expect(screen.getByTestId("decision-sections-dec_storage_01").textContent).toContain(
                "file-arch-1#storage-layer"
            );
        });

        it("renders Multi-Hunk Ghost Review Bar and triggers batch and individual hunk callbacks", () => {
            const onAcceptGhostHunk = vi.fn();
            const onRejectGhostHunk = vi.fn();
            const onAcceptAllGhostHunks = vi.fn();
            const onRejectAllGhostHunks = vi.fn();

            const hunks: GhostHunk[] = [
                {
                    hunkId: "hunk_arch_1",
                    decisionIds: ["dec_storage_01"],
                    headingSlug: "storage-layer",
                    from: 0,
                    to: 25,
                    originalSlice: "Old storage section",
                    replacementText: "New storage section",
                    status: "preview_ready",
                },
                {
                    hunkId: "hunk_arch_2",
                    decisionIds: ["dec_sync_02"],
                    headingSlug: "sync-engine",
                    from: 30,
                    to: 55,
                    originalSlice: "Old sync section",
                    replacementText: "New sync section",
                    status: "preview_ready",
                },
            ];

            render(
                <AgentChatPanel
                    status="preview_ready"
                    activeGhostHunks={hunks}
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                    onAcceptGhostHunk={onAcceptGhostHunk}
                    onRejectGhostHunk={onRejectGhostHunk}
                    onAcceptAllGhostHunks={onAcceptAllGhostHunks}
                    onRejectAllGhostHunks={onRejectAllGhostHunks}
                />
            );

            expect(screen.getByTestId("agent-ghost-review-bar")).toBeDefined();
            expect(screen.getByTestId("agent-ghost-hunks-count").textContent).toBe("2 hunks");

            fireEvent.click(screen.getByTestId("agent-accept-hunk-hunk_arch_1"));
            expect(onAcceptGhostHunk).toHaveBeenCalledWith("hunk_arch_1");

            fireEvent.click(screen.getByTestId("agent-reject-hunk-hunk_arch_2"));
            expect(onRejectGhostHunk).toHaveBeenCalledWith("hunk_arch_2");

            fireEvent.click(screen.getByTestId("agent-accept-all-hunks"));
            expect(onAcceptAllGhostHunks).toHaveBeenCalledTimes(1);

            fireEvent.click(screen.getByTestId("agent-reject-all-hunks"));
            expect(onRejectAllGhostHunks).toHaveBeenCalledTimes(1);
        });

        it("submits prompt via onStartSession, clears input, and enforces offline/vault guards", async () => {
            const onStartSession = vi.fn();
            const onStopSession = vi.fn();
            const onResetSession = vi.fn();

            const { rerender } = render(
                <AgentChatPanel
                    status="idle"
                    targetFileIds={["file-1"]}
                    {...makeRequiredPanelProps()}
                    onStartSession={onStartSession}
                    onResumeInterrupt={vi.fn()}
                    onStopSession={onStopSession}
                    onResetSession={onResetSession}
                />
            );

            const promptInput = screen.getByTestId("agent-prompt-input") as HTMLTextAreaElement;
            fireEvent.change(promptInput, {
                target: { value: "  Synthesize zero-knowledge sync architecture  " },
            });
            fireEvent.submit(screen.getByTestId("agent-prompt-form"));

            await waitFor(() => {
                expect(onStartSession).toHaveBeenCalledWith(
                    "Synthesize zero-knowledge sync architecture",
                    ["file-1"]
                );
                expect(promptInput.value).toBe("");
            });

            // Verify Vault Shield Notice & execution block when encrypted without opt-in
            rerender(
                <AgentChatPanel
                    status="completed"
                    isEncrypted={true}
                    allowAIOnEncryptedFiles={false}
                    error="VAULT_AI_ACCESS_DENIED"
                    {...makeRequiredPanelProps()}
                    onStartSession={onStartSession}
                    onResumeInterrupt={vi.fn()}
                    onResetSession={onResetSession}
                />
            );
            expect(screen.getByTestId("agent-vault-shield-notice")).toBeDefined();
            expect(screen.getByTestId("agent-error-alert").textContent).toContain("VAULT_AI_ACCESS_DENIED");

            fireEvent.click(screen.getByTestId("agent-reset-button"));
            expect(onResetSession).toHaveBeenCalledTimes(1);
        });

        it("renders ATMS Decision Ledger nodes when masterDecisionLedger is provided as an array", () => {
            render(
                <AgentChatPanel
                    status="preview_ready"
                    masterDecisionLedger={[SAMPLE_DECISION_NODE]}
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            expect(screen.getByTestId("decision-node-dec_storage_01")).toBeDefined();
            expect(screen.getByTestId("decision-topic-dec_storage_01").textContent).toBe("storage-architecture");
        });

        it("renders HITLQuestionCard inside ChatPanel when status is awaiting_hitl and activeQuestionQueue has items", async () => {
            const onResumeInterrupt = vi.fn();
            render(
                <AgentChatPanel
                    status="awaiting_hitl"
                    activeQuestionQueue={[SAMPLE_QUESTIONS[0]]}
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={onResumeInterrupt}
                />
            );

            expect(screen.getByTestId("hitl-question-card")).toBeDefined();
            fireEvent.click(screen.getByTestId("hitl-option-q_storage_engine-opt_postgres"));
            fireEvent.submit(screen.getByTestId("hitl-question-card"));

            await waitFor(() => {
                expect(onResumeInterrupt).toHaveBeenCalledTimes(1);
            });
        });

        it("disables prompt textarea, submit button, and displays offline badge when isOffline={true}", () => {
            const onStartSession = vi.fn();
            render(
                <AgentChatPanel
                    status="idle"
                    isOffline={true}
                    {...makeRequiredPanelProps()}
                    onStartSession={onStartSession}
                    onResumeInterrupt={vi.fn()}
                />
            );

            expect(screen.getByTestId("agent-offline-notice")).toBeDefined();
            const textarea = screen.getByTestId("agent-prompt-input");
            expect(textarea.hasAttribute("disabled")).toBe(true);
            const startBtn = screen.getByTestId("agent-start-button");
            expect(startBtn.hasAttribute("disabled")).toBe(true);
        });

        it("displays stop button in running_graph or streaming_hunks status and invokes onStopSession", () => {
            const onStopSession = vi.fn();
            const { rerender } = render(
                <AgentChatPanel
                    status="running_graph"
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                    onStopSession={onStopSession}
                />
            );

            const stopBtn = screen.getByTestId("agent-stop-button");
            fireEvent.click(stopBtn);
            expect(onStopSession).toHaveBeenCalledTimes(1);

            rerender(
                <AgentChatPanel
                    status="streaming_hunks"
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                    onStopSession={onStopSession}
                />
            );
            fireEvent.click(screen.getByTestId("agent-stop-button"));
            expect(onStopSession).toHaveBeenCalledTimes(2);
        });

        it("renders empty state message when masterDecisionLedger is empty", () => {
            render(
                <AgentChatPanel
                    status="idle"
                    masterDecisionLedger={{}}
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            expect(screen.getByTestId("agent-decision-ledger-empty")).toBeDefined();
            expect(screen.getByTestId("agent-decision-ledger-empty").textContent).toContain(
                "No architectural decisions recorded"
            );
        });

        it("renders System 2 model selector and 3-mode permission selector and invokes callbacks", () => {
            const onSelectSystem2Model = vi.fn();
            const onSelectPermissionMode = vi.fn();
            render(
                <AgentChatPanel
                    status="idle"
                    {...makeRequiredPanelProps()}
                    onSelectSystem2Model={onSelectSystem2Model}
                    onSelectPermissionMode={onSelectPermissionMode}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            const modelSelect = screen.getByTestId("agent-system2-model-select") as HTMLSelectElement;
            expect(modelSelect.options.length).toBe(3);
            expect(modelSelect.textContent).toContain("Gemini 4 Argon");
            expect(modelSelect.textContent).toContain("Gemini 3.8 Flash");
            expect(modelSelect.textContent).toContain("Gemini 3.1 Pro");
            expect(modelSelect.textContent).toContain("0.15 in / 0.60 out");

            fireEvent.change(modelSelect, { target: { value: "google/gemini-4-argon" } });
            expect(onSelectSystem2Model).toHaveBeenCalledWith("google/gemini-4-argon");

            expect(screen.getByTestId("agent-permission-mode-selector")).toBeDefined();
            fireEvent.click(screen.getByTestId("agent-permission-mode-semi_auto"));
            expect(onSelectPermissionMode).toHaveBeenCalledWith("semi_auto");

            fireEvent.click(screen.getByTestId("agent-permission-mode-full_auto"));
            expect(onSelectPermissionMode).toHaveBeenCalledWith("full_auto");
        });

        it("renders INSUFFICIENT_CREDITS paused card and invokes onResumeInsufficientCredits on Resume Task click", async () => {
            const onResumeInsufficientCredits = vi.fn();
            render(
                <AgentChatPanel
                    status="paused_insufficient_credits"
                    error="INSUFFICIENT_CREDITS: Credit balance exhausted."
                    {...makeRequiredPanelProps()}
                    onResumeInsufficientCredits={onResumeInsufficientCredits}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            const card = screen.getByTestId("agent-insufficient-credits-card");
            expect(card).toBeDefined();
            expect(card.textContent).toContain("INSUFFICIENT_CREDITS");
            expect(screen.queryByTestId("agent-error-alert")).toBeNull();

            fireEvent.click(screen.getByTestId("agent-resume-task-button"));
            await waitFor(() => {
                expect(onResumeInsufficientCredits).toHaveBeenCalledTimes(1);
            });
        });

        it("strictly lists ONLY STREAMING_GENERATIVE models from models.config.json with exact credit rates and locks controls only while running", () => {
            const onSelectSystem2Model = vi.fn();
            const onSelectPermissionMode = vi.fn();

            const expectedGenerative = Object.values(modelsConfig.models).filter(
                (m) => m.executionMode === "STREAMING_GENERATIVE"
            );
            const nonGenerativeIds = Object.values(modelsConfig.models)
                .filter((m) => m.executionMode !== "STREAMING_GENERATIVE")
                .map((m) => m.modelId);

            const { rerender } = render(
                <AgentChatPanel
                    status="paused_insufficient_credits"
                    currentStage="decision_scorer_node"
                    error={null}
                    {...makeRequiredPanelProps()}
                    permissionMode="semi_auto"
                    onSelectSystem2Model={onSelectSystem2Model}
                    onSelectPermissionMode={onSelectPermissionMode}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                    onResetSession={vi.fn()}
                />
            );

            const modelSelect = screen.getByTestId("agent-system2-model-select") as HTMLSelectElement;
            const optionValues = Array.from(modelSelect.options).map((o) => o.value);
            expect(optionValues).toEqual(expectedGenerative.map((m) => m.modelId));
            for (const forbiddenId of nonGenerativeIds) {
                expect(optionValues).not.toContain(forbiddenId);
            }
            for (const model of expectedGenerative) {
                const opt = Array.from(modelSelect.options).find((o) => o.value === model.modelId);
                expect(opt?.textContent).toContain(
                    `${model.creditsPer1kInput.toFixed(2)} in / ${model.creditsPer1kOutput.toFixed(2)} out per 1K`
                );
            }

            // Permission mode aria-pressed state & controls remain enabled during paused_insufficient_credits
            expect(screen.getByTestId("agent-permission-mode-safe").getAttribute("aria-pressed")).toBe("false");
            expect(screen.getByTestId("agent-permission-mode-semi_auto").getAttribute("aria-pressed")).toBe("true");
            expect(screen.getByTestId("agent-permission-mode-full_auto").getAttribute("aria-pressed")).toBe("false");
            expect(modelSelect.disabled).toBe(false);
            expect((screen.getByTestId("agent-permission-mode-safe") as HTMLButtonElement).disabled).toBe(false);

            fireEvent.click(screen.getByTestId("agent-permission-mode-safe"));
            expect(onSelectPermissionMode).toHaveBeenCalledWith("safe");

            // Paused fallback guidance, Reset button availability, and non-failed active stage
            expect(screen.getByTestId("agent-insufficient-credits-card").textContent).toContain(
                "select a lower-cost System 2 model"
            );
            expect(screen.getByTestId("agent-reset-button")).toBeDefined();
            expect(
                screen
                    .getByTestId("agent-stage-jev_conformal_scorer_node")
                    .getAttribute("data-stage-state")
            ).toBe("active");

            // While running_graph, model & permission selectors MUST be disabled
            rerender(
                <AgentChatPanel
                    status="running_graph"
                    {...makeRequiredPanelProps()}
                    onSelectSystem2Model={onSelectSystem2Model}
                    onSelectPermissionMode={onSelectPermissionMode}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect((screen.getByTestId("agent-system2-model-select") as HTMLSelectElement).disabled).toBe(true);
            expect((screen.getByTestId("agent-permission-mode-safe") as HTMLButtonElement).disabled).toBe(true);
            expect((screen.getByTestId("agent-permission-mode-semi_auto") as HTMLButtonElement).disabled).toBe(true);
            expect((screen.getByTestId("agent-permission-mode-full_auto") as HTMLButtonElement).disabled).toBe(true);

            // Offline blocks Resume Task button in paused_insufficient_credits state
            rerender(
                <AgentChatPanel
                    status="paused_insufficient_credits"
                    isOffline={true}
                    {...makeRequiredPanelProps()}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect((screen.getByTestId("agent-resume-task-button") as HTMLButtonElement).disabled).toBe(true);
        });

        it("renders BiDi XSS-safe conversation transcript with streaming cursor while running and inert text for HTML/script payloads", () => {
            const transcriptMessages = [
                {
                    id: "msg_user_en",
                    role: "user" as const,
                    content: "Explain the **storage** layer",
                    createdAt: "2026-03-01T00:00:00.000Z",
                },
                {
                    id: "msg_sys_ignored",
                    role: "system" as const,
                    content: "Internal system prompt must not render",
                    createdAt: "2026-03-01T00:00:01.000Z",
                },
                {
                    id: "msg_asst_ar_xss",
                    role: "assistant" as const,
                    content:
                        "## ملخص القرار\n\n- استخدام `PostgreSQL` مع <script>window.__xss=1</script>\n- <img src=x onerror=alert(1)>",
                    createdAt: "2026-03-01T00:00:02.000Z",
                },
            ];

            const { container, rerender } = render(
                <AgentChatPanel
                    status="running_graph"
                    {...makeRequiredPanelProps()}
                    messages={transcriptMessages}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            const transcript = screen.getByTestId("agent-transcript");
            expect(transcript.getAttribute("aria-label")).toBe("Agent Conversation Transcript");
            expect(screen.queryByTestId("agent-message-msg_sys_ignored")).toBeNull();

            const userBubble = screen.getByTestId("agent-message-msg_user_en");
            expect(userBubble.getAttribute("data-message-role")).toBe("user");
            expect(userBubble.getAttribute("dir")).toBe("ltr");

            const assistantBubble = screen.getByTestId("agent-message-msg_asst_ar_xss");
            expect(assistantBubble.getAttribute("data-message-role")).toBe("assistant");
            expect(assistantBubble.getAttribute("dir")).toBe("rtl");
            expect(assistantBubble.textContent).toContain("ملخص القرار");
            expect(assistantBubble.textContent).toContain("<script>window.__xss=1</script>");
            expect(assistantBubble.textContent).toContain("<img src=x onerror=alert(1)>");
            expect(container.querySelector("script")).toBeNull();
            expect(container.querySelector("img")).toBeNull();

            // Streaming cursor visible on active assistant turn while running, removed when completed
            expect(screen.getByTestId("agent-streaming-cursor")).toBeDefined();
            rerender(
                <AgentChatPanel
                    status="completed"
                    {...makeRequiredPanelProps()}
                    messages={transcriptMessages}
                    executedNodeIds={["intent_and_scope_router_node", "direct_response_node"]}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );
            expect(screen.queryByTestId("agent-streaming-cursor")).toBeNull();
        });

        it("filters ATMS Decision Ledger strictly to IN-only nodes while resolving STALE topicSlugs in the non-blocking deferredStaleDecisionIds advisory banner", () => {
            const onOpenDecisionGraph = vi.fn();
            const mixedLedger: Record<string, ATMSDecisionNode> = {
                dec_active_in: {
                    ...SAMPLE_DECISION_NODE,
                    decisionId: "dec_active_in",
                    topicSlug: "active-storage",
                    lifecycleStatus: "IN",
                },
                dec_stale_1: {
                    ...SAMPLE_DECISION_NODE,
                    decisionId: "dec_stale_1",
                    topicSlug: "stale-cache-policy",
                    lifecycleStatus: "STALE",
                },
                dec_superseded_1: {
                    ...SAMPLE_DECISION_NODE,
                    decisionId: "dec_superseded_1",
                    topicSlug: "old-storage",
                    lifecycleStatus: "SUPERSEDED",
                },
                dec_out_1: {
                    ...SAMPLE_DECISION_NODE,
                    decisionId: "dec_out_1",
                    topicSlug: "retired-queue",
                    lifecycleStatus: "OUT",
                },
            };

            render(
                <AgentChatPanel
                    status="completed"
                    {...makeRequiredPanelProps()}
                    masterDecisionLedger={mixedLedger}
                    executedNodeIds={["intent_and_scope_router_node", "direct_response_node"]}
                    deferredStaleDecisionIds={["dec_stale_1", "dec_stale_unlisted"]}
                    onOpenDecisionGraph={onOpenDecisionGraph}
                    onStartSession={vi.fn()}
                    onResumeInterrupt={vi.fn()}
                />
            );

            // Inline ATMS Decision Ledger renders ONLY IN node
            expect(screen.getByTestId("decision-node-dec_active_in")).toBeDefined();
            expect(screen.queryByTestId("decision-node-dec_stale_1")).toBeNull();
            expect(screen.queryByTestId("decision-node-dec_superseded_1")).toBeNull();
            expect(screen.queryByTestId("decision-node-dec_out_1")).toBeNull();
            expect(screen.getByTestId("agent-decision-ledger").textContent).toContain(
                "ATMS Decision Ledger (1)"
            );

            // Non-blocking deferred stale advisory banner displays MAX_REVALIDATION_WAVES, count, IDs + topicSlug
            const banner = screen.getByTestId("agent-deferred-stale-disclosure");
            expect(banner.getAttribute("role")).toBe("status");
            expect(banner.textContent).toContain("2 remaining STALE");
            expect(banner.textContent).toContain("MAX_REVALIDATION_WAVES = 4");
            expect(banner.textContent).toContain("dec_stale_1");
            expect(banner.textContent).toContain("stale-cache-policy");
            expect(banner.textContent).toContain("dec_stale_unlisted");

            fireEvent.click(screen.getByTestId("agent-inspect-deferred-stale-button"));
            expect(onOpenDecisionGraph).toHaveBeenCalledWith({ includeInactive: true });
        });
    });

    describe("3. AIToolbar Component", () => {
        it("renders Architectural Agent toggle, Multi-Hunk Ghost batch bar, and Vault/Write-Lock/Offline badges", () => {
            const onToggleAgentPanel = vi.fn();
            const onAcceptAllGhostHunks = vi.fn();
            const onRejectAllGhostHunks = vi.fn();
            const onToggleAllowAI = vi.fn();

            const { rerender } = render(
                <AIToolbar
                    isAgentPanelOpen={true}
                    onToggleAgentPanel={onToggleAgentPanel}
                    activeGhostHunksCount={1}
                    onAcceptAllGhostHunks={onAcceptAllGhostHunks}
                    onRejectAllGhostHunks={onRejectAllGhostHunks}
                    isEncrypted={true}
                    allowAIOnEncryptedFiles={false}
                    onToggleAllowAI={onToggleAllowAI}
                    isWriteLocked={true}
                    isOffline={true}
                />
            );

            const toggleBtn = screen.getByTestId("ai-toolbar-agent-toggle");
            expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
            fireEvent.click(toggleBtn);
            expect(onToggleAgentPanel).toHaveBeenCalledTimes(1);

            expect(screen.getByTestId("ai-toolbar-ghost-count").textContent).toBe("1 hunk");
            fireEvent.click(screen.getByTestId("ai-toolbar-accept-all"));
            expect(onAcceptAllGhostHunks).toHaveBeenCalledTimes(1);
            fireEvent.click(screen.getByTestId("ai-toolbar-reject-all"));
            expect(onRejectAllGhostHunks).toHaveBeenCalledTimes(1);

            expect(screen.getByTestId("ai-encrypted-badge")).toBeDefined();
            expect(screen.getByTestId("ai-toolbar-write-lock-badge")).toBeDefined();
            expect(screen.getByTestId("ai-toolbar-offline-badge")).toBeDefined();

            fireEvent.click(screen.getByTestId("ai-vault-shield-toggle"));
            expect(onToggleAllowAI).toHaveBeenCalledWith(true);

            // Rerender with opted-in unlocked vault and 3 hunks
            rerender(
                <AIToolbar
                    isAgentPanelOpen={false}
                    activeGhostHunksCount={3}
                    isEncrypted={true}
                    allowAIOnEncryptedFiles={true}
                    isVaultUnlocked={true}
                    onToggleAllowAI={onToggleAllowAI}
                />
            );
            expect(screen.getByTestId("ai-toolbar-ghost-count").textContent).toBe("3 hunks");
            expect(screen.getByTestId("ai-vault-opted-in-badge")).toBeDefined();

            // Rerender with locked vault
            rerender(
                <AIToolbar
                    isEncrypted={true}
                    allowAIOnEncryptedFiles={true}
                    isVaultUnlocked={false}
                />
            );
            expect(screen.getByTestId("ai-vault-locked-badge")).toBeDefined();
        });

        it("omits ghost batch review buttons when activeGhostHunksCount is 0 or undefined", () => {
            render(
                <AIToolbar
                    activeGhostHunksCount={0}
                    onAcceptAllGhostHunks={vi.fn()}
                    onRejectAllGhostHunks={vi.fn()}
                />
            );

            expect(screen.queryByTestId("ai-toolbar-ghost-actions")).toBeNull();
            expect(screen.queryByTestId("ai-toolbar-accept-all")).toBeNull();
            expect(screen.queryByTestId("ai-toolbar-reject-all")).toBeNull();
        });

        it("toggles allowAI from true to false when shield button is clicked in opted-in state", () => {
            const onToggleAllowAI = vi.fn();
            render(
                <AIToolbar
                    isEncrypted={true}
                    allowAIOnEncryptedFiles={true}
                    isVaultUnlocked={true}
                    onToggleAllowAI={onToggleAllowAI}
                />
            );

            expect(screen.getByTestId("ai-vault-opted-in-badge")).toBeDefined();
            const shieldBtn = screen.getByTestId("ai-vault-shield-toggle");
            fireEvent.click(shieldBtn);
            expect(onToggleAllowAI).toHaveBeenCalledWith(false);
        });

        it("renders write-lock badge with aria attributes when isWriteLocked is true", () => {
            render(<AIToolbar isWriteLocked={true} />);
            const badge = screen.getByTestId("ai-toolbar-write-lock-badge");
            expect(badge).toBeDefined();
            expect(badge.textContent).toContain("Locked");
        });
    });

    describe("4. useAIStream Vault Gates, HITL Interrupts & Section Synthesis", () => {
        function createSimpleEditor(initialDoc: string): EditorAdapter {
            let doc = initialDoc;
            return {
                getValue: () => doc,
                setValue: (val: string) => {
                    doc = val;
                },
                getSelection: () => ({ from: 0, to: 0 }),
                setSelection: vi.fn(),
                replaceRange: (from: number, to: number, insert: string) => {
                    doc = doc.slice(0, from) + insert + doc.slice(to);
                },
                replaceRanges: vi.fn(),
                getSelectedText: () => "",
                insertMarkdown: vi.fn(),
                setEditable: vi.fn(),
                focus: vi.fn(),
                blur: vi.fn(),
                hasFocus: () => true,
                undo: () => true,
                redo: () => true,
                canUndo: () => true,
                canRedo: () => false,
                getWordCount: () => 5,
                getCharCount: () => doc.length,
                getLineCount: () => 2,
                getHeadingCount: () => 1,
                getMode: () => "live",
                setMode: vi.fn(),
                getDirectionSettings: () => ({ mode: "auto", lockCodeBlocksLTR: true }),
                setDirectionSettings: vi.fn(),
                destroy: vi.fn(),
            };
        }

        it("enforces VAULT_AI_ACCESS_DENIED and VAULT_LOCKED gates before dispatching network stream", async () => {
            const onVaultLocked = vi.fn();
            const editor = createSimpleEditor("# Secret Architecture\n\nConfidential details.");

            // Case A: Encrypted file with allowAIOnEncryptedFiles = false
            const { result: deniedResult } = renderHook(() =>
                useAIStream({
                    fileId: "file-enc-1",
                    editor,
                    isEncrypted: true,
                    allowAIOnEncryptedFiles: false,
                })
            );

            await act(async () => {
                await deniedResult.current.startAgentSession("Analyze secret architecture");
            });

            expect(mockConsumeAgentStream).not.toHaveBeenCalled();
            expect(deniedResult.current.status).toBe("failed");
            expect(deniedResult.current.error).toContain("VAULT_AI_ACCESS_DENIED");

            // Case B: Encrypted file with allowAIOnEncryptedFiles = true, but vault is locked
            const { result: lockedResult } = renderHook(() =>
                useAIStream({
                    fileId: "file-enc-1",
                    editor,
                    isEncrypted: true,
                    allowAIOnEncryptedFiles: true,
                    isVaultUnlocked: () => false,
                    onVaultLocked,
                })
            );

            await act(async () => {
                await lockedResult.current.startAgentSession("Analyze secret architecture");
            });

            expect(mockConsumeAgentStream).not.toHaveBeenCalled();
            expect(lockedResult.current.status).toBe("failed");
            expect(lockedResult.current.error).toContain("VAULT_LOCKED");
            expect(onVaultLocked).toHaveBeenCalledTimes(1);

            // Case C: Encrypted file with allowAIOnEncryptedFiles = true and unlocked vault -> populates ephemeralVaultPayloads
            let capturedPayload: unknown = null;
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                capturedPayload = opts.payload;
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-enc",
                    threadId: "t-enc",
                    operationId: "op-enc",
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-enc",
                    operationId: "op-enc",
                });
            });

            const { result: unlockedResult } = renderHook(() =>
                useAIStream({
                    fileId: "file-enc-1",
                    editor,
                    isEncrypted: true,
                    allowAIOnEncryptedFiles: true,
                    isVaultUnlocked: () => true,
                })
            );

            await act(async () => {
                await unlockedResult.current.startAgentSession("Analyze secret architecture");
            });

            expect(mockConsumeAgentStream).toHaveBeenCalledTimes(1);
            expect(capturedPayload).toMatchObject({
                ephemeralVaultPayloads: {
                    "file-enc-1": "# Secret Architecture\n\nConfidential details.",
                },
                liveDocumentSnapshots: {
                    "file-enc-1": "# Secret Architecture\n\nConfidential details.",
                },
            });
        });

        it("handles HITL interrupt suspension, validates ClarificationResponse, and resumes execution", async () => {
            const editor = createSimpleEditor("# System Spec\n\nInitial draft.");

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-hitl",
                    threadId: "thread-hitl-1",
                    operationId: "op-hitl-1",
                });
                opts.onInterrupt?.({
                    type: "interrupt",
                    threadId: "thread-hitl-1",
                    operationId: "op-hitl-1",
                    interrupts: [
                        {
                            value: {
                                questions: [SAMPLE_QUESTIONS[0]],
                            },
                            resumable: true,
                        },
                    ],
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-hitl-1",
                    threadId: "thread-hitl-1",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Refine storage specification");
            });

            expect(result.current.status).toBe("awaiting_hitl");
            expect(result.current.activeQuestionQueue).toHaveLength(1);
            expect(result.current.activeQuestionQueue[0].questionId).toBe("q_storage_engine");

            // Invalid clarification response (customNotes > 500 chars) fails ClarificationResponseSchema validation
            await act(async () => {
                await result.current.resumeAgentInterrupt({
                    answers: [
                        {
                            questionId: "q_storage_engine",
                            selectedOptionKey: "opt_postgres",
                            customNotes: "x".repeat(505),
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });
            expect(result.current.status).toBe("failed");
            expect(result.current.error).toContain("INVALID_CLARIFICATION_RESPONSE");

            // Valid clarification response dispatches resumePayload to consumeAgentStream
            let resumedPayload: unknown = null;
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                resumedPayload = opts.payload;
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-hitl-2",
                    threadId: "thread-hitl-1",
                    operationId: "op-hitl-2",
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "thread-hitl-1",
                    operationId: "op-hitl-2",
                });
            });

            await act(async () => {
                await result.current.resumeAgentInterrupt({
                    answers: [
                        {
                            questionId: "q_storage_engine",
                            selectedOptionKey: "opt_postgres",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });

            expect(resumedPayload).toMatchObject({
                threadId: "thread-hitl-1",
                resumePayload: {
                    answers: [
                        {
                            questionId: "q_storage_engine",
                            selectedOptionKey: "opt_postgres",
                        },
                    ],
                },
            });
            expect(result.current.status).toBe("completed");
        });

        it("pauses on INSUFFICIENT_CREDITS interrupt, resumes cleanly, and never fabricates client-side section hunks when document_writer_node emits only ledger + invalidation_map (BUG-03)", async () => {
            const editor = createSimpleEditor(
                "# Storage Layer\n\nLegacy storage description.\n\n# Network Layer\n\nTCP transport."
            );

            // 1. INSUFFICIENT_CREDITS interrupt -> paused_insufficient_credits + resume
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                expect(opts.payload?.selectedSystem2ModelId).toBe("google/gemini-3.8-flash");
                expect(opts.payload?.permissionMode).toBe("safe");
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-402",
                    threadId: "t-402",
                    operationId: "op-402",
                });
                opts.onInterrupt?.({
                    type: "interrupt",
                    threadId: "t-402",
                    operationId: "op-402",
                    interruptReason: "INSUFFICIENT_CREDITS",
                    interrupts: [
                        {
                            value: {
                                code: "INSUFFICIENT_CREDITS",
                                message: "Token quota exceeded during Stage 4",
                            },
                        },
                    ],
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-arch-1",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Run deep synthesis");
            });

            expect(result.current.status).toBe("paused_insufficient_credits");
            expect(result.current.error).toContain("INSUFFICIENT_CREDITS: Token quota exceeded");

            act(() => {
                result.current.setSelectedSystem2ModelId("google/gemini-4-argon");
                result.current.setPermissionMode("semi_auto");
            });

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                expect(opts.payload?.selectedSystem2ModelId).toBe("google/gemini-4-argon");
                expect(opts.payload?.permissionMode).toBe("semi_auto");
                expect(opts.payload?.resumePayload).toEqual({
                    resumeReason: "INSUFFICIENT_CREDITS",
                });
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-402-resume",
                    threadId: "t-402",
                    operationId: "op-402-resume",
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-402",
                    operationId: "op-402-resume",
                });
            });

            await act(async () => {
                await result.current.resumeInsufficientCreditsTask();
            });

            expect(result.current.status).toBe("completed");
            expect(result.current.error).toBeNull();

            // 2. BUG-03 removal: when document_writer_node emits only master_ledger + invalidation_map
            //    without server-authored hunks or ghost_hunk_proposed, useAIStream MUST merge the ledger
            //    and complete cleanly without fabricating placeholder client-side ghost hunks.
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-no-client-synth",
                    threadId: "t-no-client-synth",
                    operationId: "op-no-client-synth",
                });
                opts.onUpdate?.({
                    type: "update",
                    chunk: {
                        stage: "document_writer_node",
                        master_ledger: {
                            dec_storage_01: SAMPLE_DECISION_NODE,
                        },
                        invalidation_map: {
                            dec_storage_01: [
                                { fileId: "file-arch-1", headingSlug: "storage-layer" },
                            ],
                        },
                    },
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-no-client-synth",
                    operationId: "op-no-client-synth",
                });
            });

            await act(async () => {
                await result.current.startAgentSession("Synthesize storage layer");
            });

            expect(result.current.status).toBe("completed");
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(result.current.masterDecisionLedger.dec_storage_01).toMatchObject({
                decisionId: "dec_storage_01",
                selectedOptionKey: "opt_postgres",
            });
        });

        it("rejects empty prompt and sets error without dispatching stream", async () => {
            const editor = createSimpleEditor("# Title\n\nContent.");
            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-empty-1",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("   ");
            });

            expect(mockConsumeAgentStream).not.toHaveBeenCalled();
            expect(result.current.error).toBe("Please enter a prompt to start the agent session");
        });

        it("rejects concurrent startAgentSession calls when session is already running", async () => {
            const editor = createSimpleEditor("# Title\n\nContent.");

            let triggerDone: (() => void) | null = null;
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-concurrent",
                    threadId: "t-concurrent",
                    operationId: "op-concurrent",
                });
                triggerDone = () => {
                    opts.onDone?.({
                        type: "done",
                        threadId: "t-concurrent",
                        operationId: "op-concurrent",
                    });
                };
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-concurrent-1",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("First prompt");
            });

            expect(result.current.status).toBe("running_graph");
            expect(mockConsumeAgentStream).toHaveBeenCalledTimes(1);

            await act(async () => {
                await result.current.startAgentSession("Second prompt");
            });

            expect(mockConsumeAgentStream).toHaveBeenCalledTimes(1);

            await act(async () => {
                triggerDone?.();
            });
            expect(result.current.status).toBe("completed");
        });

        it("manages granular hunk acceptance and rejection, notifying lifecycle callbacks", async () => {
            const editor = createSimpleEditor("Hello World");
            const onHunkAccepted = vi.fn();
            const onHunkRejected = vi.fn();
            const onAllHunksAccepted = vi.fn();
            const onAllHunksRejected = vi.fn();

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-hunks",
                    threadId: "t-hunks",
                    operationId: "op-hunks",
                });
                opts.onUpdate?.({
                    type: "update",
                    chunk: {
                        stage: "document_writer_node",
                        hunks: [
                            {
                                hunkId: "hunk-1",
                                headingSlug: "intro",
                                from: 0,
                                to: 5,
                                replacementText: "Hi",
                            },
                            {
                                hunkId: "hunk-2",
                                headingSlug: "world",
                                from: 6,
                                to: 11,
                                replacementText: "Universe",
                            },
                        ],
                    },
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-hunks",
                    operationId: "op-hunks",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-hunks-1",
                    editor,
                    onHunkAccepted,
                    onHunkRejected,
                    onAllHunksAccepted,
                    onAllHunksRejected,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Translate greetings");
            });

            expect(result.current.status).toBe("preview_ready");
            expect(result.current.activeGhostHunks).toHaveLength(2);

            let updatedText: string | null = null;
            act(() => {
                updatedText = result.current.acceptGhostHunk("hunk-1");
            });

            expect(updatedText).toBe("Hi World");
            expect(result.current.activeGhostHunks).toHaveLength(1);
            expect(onHunkAccepted).toHaveBeenCalledWith("Hi World", "hunk-1", 1);
            expect(result.current.status).toBe("preview_ready");

            act(() => {
                result.current.rejectGhostHunk("hunk-2");
            });

            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(onHunkRejected).toHaveBeenCalledWith("hunk-2", 0);
            expect(result.current.status).toBe("completed");
        });

        it("acceptAllGhostHunks applies all replacements atomically and invokes onAllHunksAccepted", async () => {
            const editor = createSimpleEditor("foo and bar");
            const onAllHunksAccepted = vi.fn();

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-all",
                    threadId: "t-all",
                    operationId: "op-all",
                });
                opts.onUpdate?.({
                    type: "update",
                    chunk: {
                        stage: "document_writer_node",
                        hunks: [
                            {
                                hunkId: "h-foo",
                                headingSlug: "foo-part",
                                from: 0,
                                to: 3,
                                replacementText: "baz",
                            },
                            {
                                hunkId: "h-bar",
                                headingSlug: "bar-part",
                                from: 8,
                                to: 11,
                                replacementText: "qux",
                            },
                        ],
                    },
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-all",
                    operationId: "op-all",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-all-1",
                    editor,
                    onAllHunksAccepted,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Replace foo and bar");
            });

            expect(result.current.status).toBe("preview_ready");
            expect(result.current.activeGhostHunks).toHaveLength(2);

            let allUpdated: string | null = null;
            act(() => {
                allUpdated = result.current.acceptAllGhostHunks();
            });

            expect(allUpdated).toBe("baz and qux");
            expect(editor.getValue()).toBe("baz and qux");
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(onAllHunksAccepted).toHaveBeenCalledWith("baz and qux");
            expect(result.current.status).toBe("completed");
        });

        it("rejectAllGhostHunks clears all hunks without modifying document and invokes onAllHunksRejected", async () => {
            const editor = createSimpleEditor("pristine doc");
            const onAllHunksRejected = vi.fn();

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-reject-all",
                    threadId: "t-reject-all",
                    operationId: "op-reject-all",
                });
                opts.onUpdate?.({
                    type: "update",
                    chunk: {
                        stage: "document_writer_node",
                        hunks: [
                            {
                                hunkId: "h-1",
                                headingSlug: "doc",
                                from: 0,
                                to: 8,
                                replacementText: "modified",
                            },
                        ],
                    },
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-reject-all",
                    operationId: "op-reject-all",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-reject-all",
                    editor,
                    onAllHunksRejected,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Propose edit");
            });

            expect(result.current.status).toBe("preview_ready");
            expect(result.current.activeGhostHunks).toHaveLength(1);

            act(() => {
                result.current.rejectAllGhostHunks();
            });

            expect(editor.getValue()).toBe("pristine doc");
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(onAllHunksRejected).toHaveBeenCalledTimes(1);
            expect(result.current.status).toBe("idle");
        });

        it("aborts active stream via stopStream, transitioning session to aborted", async () => {
            const editor = createSimpleEditor("content");
            const abortSpy = vi.fn();

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.signal?.addEventListener("abort", abortSpy);
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-stop",
                    threadId: "t-stop",
                    operationId: "op-stop",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-stop-1",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Long running prompt");
            });

            expect(result.current.status).toBe("running_graph");

            act(() => {
                result.current.stopStream();
            });

            expect(result.current.status).toBe("aborted");
            expect(abortSpy).toHaveBeenCalled();
        });

        it("forwards selectedSystem2ModelId & permissionMode on startAgentSession and resumeAgentInterrupt, and preserves paused_insufficient_credits across EOF onDone", async () => {
            const editor = createSimpleEditor("# Spec\n\nBody.");
            const onError = vi.fn();

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-w42-hook",
                    projectId: "proj-w42-hook",
                    editor,
                    onError,
                })
            );

            // Defaults
            expect(result.current.selectedSystem2ModelId).toBe("google/gemini-3.8-flash");
            expect(result.current.permissionMode).toBe("safe");

            // Update state + verify HITL interrupt -> resumeAgentInterrupt carries selected model & permission mode
            act(() => {
                result.current.setSelectedSystem2ModelId("google/gemini-3.1-pro");
                result.current.setPermissionMode("full_auto");
            });

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                expect(opts.payload?.selectedSystem2ModelId).toBe("google/gemini-3.1-pro");
                expect(opts.payload?.permissionMode).toBe("full_auto");
                expect(AgentStreamRequestPayloadSchema.safeParse(opts.payload).success).toBe(true);
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-hitl-w42",
                    threadId: "t-hitl-w42",
                    operationId: "op-hitl-w42",
                });
                opts.onInterrupt?.({
                    type: "interrupt",
                    threadId: "t-hitl-w42",
                    operationId: "op-hitl-w42",
                    interruptReason: "HITL_CLARIFICATION_REQUIRED",
                    interrupts: [{ value: { questions: [SAMPLE_QUESTIONS[0]] }, resumable: true }],
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-hitl-w42",
                    operationId: "op-hitl-w42",
                });
            });

            await act(async () => {
                await result.current.startAgentSession("Analyze storage");
            });
            expect(result.current.status).toBe("awaiting_hitl");

            // Resume HITL with top-level interruptReason=INSUFFICIENT_CREDITS (no value.code) + EOF onDone
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                expect(opts.payload?.selectedSystem2ModelId).toBe("google/gemini-3.1-pro");
                expect(opts.payload?.permissionMode).toBe("full_auto");
                expect(AgentStreamRequestPayloadSchema.safeParse(opts.payload).success).toBe(true);
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-credit-top",
                    threadId: "t-hitl-w42",
                    operationId: "op-credit-top",
                });
                opts.onInterrupt?.({
                    type: "interrupt",
                    threadId: "t-hitl-w42",
                    operationId: "op-credit-top",
                    interruptReason: "INSUFFICIENT_CREDITS",
                    interrupts: [{ value: { availableMicro: 0 }, resumable: false }],
                });
                // stream-handler emits onDone on clean EOF after interrupt; status MUST remain paused
                opts.onDone?.({
                    type: "done",
                    threadId: "t-hitl-w42",
                    operationId: "op-credit-top",
                });
            });

            await act(async () => {
                await result.current.resumeAgentInterrupt({
                    answers: [
                        {
                            questionId: "q_storage_engine",
                            selectedOptionKey: "opt_postgres",
                            overrideReason: "REQUIREMENT_PIVOT",
                        },
                    ],
                });
            });

            expect(result.current.status).toBe("paused_insufficient_credits");
            expect(result.current.error).toBe("INSUFFICIENT_CREDITS: Credit balance exhausted.");
            expect(onError).toHaveBeenCalledWith(
                expect.objectContaining({ code: "INSUFFICIENT_CREDITS", status: 402 })
            );

            // Resume after credit pause must satisfy AgentStreamRequestPayloadSchema
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                expect(AgentStreamRequestPayloadSchema.safeParse(opts.payload).success).toBe(true);
                expect(opts.payload?.resumePayload).toEqual({
                    resumeReason: "INSUFFICIENT_CREDITS",
                });
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-credit-ok",
                    threadId: "t-hitl-w42",
                    operationId: "op-credit-ok",
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-hitl-w42",
                    operationId: "op-credit-ok",
                });
            });

            await act(async () => {
                await result.current.resumeInsufficientCreditsTask();
            });
            expect(result.current.status).toBe("completed");
        });

        it("wires onGhostHunkProposed through streaming_hunks -> preview_ready -> acceptAllGhostHunks", async () => {
            const editor = createSimpleEditor("# Original Document Text\nNeeds AI improvement.");
            const onAllHunksAccepted = vi.fn();

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-ghost-proposed",
                    threadId: "t-ghost-proposed",
                    operationId: "op-ghost-proposed",
                });
                opts.onGhostHunkProposed?.({
                    type: "ghost_hunk_proposed",
                    fileId: "file-ghost-proposed",
                    headingSlug: "original-document-text",
                    hunks: [
                        {
                            hunkId: "hunk_1",
                            headingSlug: "original-document-text",
                            replacementText: "# Original Document Text\nImproved with state-of-the-art AI.",
                            status: "preview_ready",
                        },
                    ],
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-ghost-proposed",
                    operationId: "op-ghost-proposed",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-ghost-proposed",
                    editor,
                    onAllHunksAccepted,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Improve document with AI");
            });

            expect(result.current.status).toBe("preview_ready");
            expect(result.current.activeGhostHunks).toHaveLength(1);
            expect(result.current.activeGhostHunks[0]?.hunkId).toBe("hunk_1");
            expect(result.current.activeGhostHunks[0]?.headingSlug).toBe("original-document-text");
            expect(result.current.activeGhostHunks[0]?.replacementText).toContain(
                "Improved with state-of-the-art AI."
            );

            act(() => {
                result.current.acceptAllGhostHunks();
            });

            expect(editor.getValue()).toContain("Improved with state-of-the-art AI.");
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(onAllHunksAccepted).toHaveBeenCalledTimes(1);
            expect(result.current.status).toBe("completed");
        });

        it("enforces fileId mismatch, empty hunks, headingSlug inheritance, streaming_hunks -> preview_ready transition, and stale session guards in onGhostHunkProposed", async () => {
            const editor = createSimpleEditor("# Intro\nOld intro body.");

            let capturedOpts: StreamHandlerOptions | null = null;
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                capturedOpts = opts;
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-ghost-guards",
                    threadId: "t-ghost-guards",
                    operationId: "op-ghost-guards",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-active-1",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Refine intro");
            });
            expect(result.current.status).toBe("running_graph");

            // 1. Mismatched fileId MUST be ignored
            act(() => {
                capturedOpts?.onGhostHunkProposed?.({
                    type: "ghost_hunk_proposed",
                    fileId: "file-other-999",
                    headingSlug: "intro",
                    hunks: [{ hunkId: "wrong-file-hunk", replacementText: "Should not apply" }],
                });
            });
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(result.current.status).toBe("running_graph");

            // 2. Empty hunks array MUST be a safe no-op
            act(() => {
                capturedOpts?.onGhostHunkProposed?.({
                    type: "ghost_hunk_proposed",
                    fileId: "file-active-1",
                    headingSlug: "intro",
                    hunks: [],
                });
            });
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(result.current.status).toBe("running_graph");

            // 3. Matching fileId with omitted hunk-level headingSlug inherits top-level headingSlug
            //    and transitions running_graph -> streaming_hunks -> preview_ready on done
            act(() => {
                capturedOpts?.onGhostHunkProposed?.({
                    type: "ghost_hunk_proposed",
                    fileId: "file-active-1",
                    headingSlug: "intro",
                    hunks: [
                        {
                            hunkId: "inherited-hunk-1",
                            replacementText: "# Intro\nRefined intro body.",
                        },
                    ],
                });
            });
            expect(result.current.status).toBe("streaming_hunks");
            expect(result.current.activeGhostHunks).toHaveLength(1);
            expect(result.current.activeGhostHunks[0]?.headingSlug).toBe("intro");

            act(() => {
                capturedOpts?.onDone?.({
                    type: "done",
                    threadId: "t-ghost-guards",
                    operationId: "op-ghost-guards",
                });
            });
            expect(result.current.status).toBe("preview_ready");

            // 4. Stale / aborted session MUST discard late onGhostHunkProposed callbacks
            act(() => {
                result.current.stopStream();
            });
            expect(result.current.status).toBe("aborted");

            act(() => {
                capturedOpts?.onGhostHunkProposed?.({
                    type: "ghost_hunk_proposed",
                    fileId: "file-active-1",
                    headingSlug: "intro",
                    hunks: [{ hunkId: "late-stale-hunk", replacementText: "Stale write" }],
                });
            });
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(result.current.status).toBe("aborted");
        });

        it("reads stateDelta exclusively (ignoring full chunk.state), tracks chunk.nodeId-first executedNodeIds, merges transcript messages in place, deduplicates deferredStaleDecisionIds, and clears all on reset", async () => {
            const editor = createSimpleEditor("# System Spec\n\nBody.");
            let capturedOpts: StreamHandlerOptions | null = null;

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                capturedOpts = opts;
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-delta-iso",
                    threadId: "t-delta-iso",
                    operationId: "op-delta-iso",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-delta-1",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Explain storage decisions");
            });

            // Optimistic user turn recorded immediately on startAgentSession
            expect(result.current.messages).toHaveLength(1);
            expect(result.current.messages[0]).toMatchObject({
                role: "user",
                content: "Explain storage decisions",
            });

            // Chunk carries both stateDelta AND full chunk.state snapshot -> MUST read stateDelta ONLY
            act(() => {
                capturedOpts?.onUpdate?.({
                    type: "update",
                    chunk: {
                        nodeId: "intent_and_scope_router_node",
                        stateDelta: {
                            messages: [
                                {
                                    id: "assistant_turn_1",
                                    role: "assistant",
                                    content: "Streaming partial reply...",
                                    createdAt: "2026-03-01T00:00:01.000Z",
                                },
                            ],
                        },
                        state: {
                            messages: [
                                {
                                    id: "leaked_state_msg",
                                    role: "assistant",
                                    content: "MUST NOT BE READ FROM FULL STATE",
                                    createdAt: "2026-03-01T00:00:00.000Z",
                                },
                            ],
                            question_queue: { questions: [SAMPLE_QUESTIONS[0]] },
                            deferredStaleDecisionIds: ["dec_leaked_from_state"],
                        },
                    },
                });
            });

            expect(result.current.agentGraphStage).toBe("intent_and_scope_router_node");
            expect(result.current.executedNodeIds).toEqual(["intent_and_scope_router_node"]);
            expect(result.current.messages).toHaveLength(2);
            expect(result.current.messages[1]).toMatchObject({
                id: "assistant_turn_1",
                role: "assistant",
                content: "Streaming partial reply...",
            });
            expect(result.current.activeQuestionQueue).toHaveLength(0);
            expect(result.current.deferredStaleDecisionIds).toEqual([]);

            // Subsequent update merges assistant message in place by id and deduplicates deferredStaleDecisionIds
            act(() => {
                capturedOpts?.onUpdate?.({
                    type: "update",
                    chunk: {
                        nodeId: "direct_response_node",
                        stateDelta: {
                            messages: [
                                {
                                    id: "assistant_turn_1",
                                    role: "assistant",
                                    content: "Final reconciled answer.",
                                    createdAt: "2026-03-01T00:00:02.000Z",
                                },
                            ],
                            deferredStaleDecisionIds: ["dec_leaf_1", "dec_leaf_1", "dec_leaf_2"],
                        },
                    },
                });
            });

            expect(result.current.agentGraphStage).toBe("direct_response_node");
            expect(result.current.executedNodeIds).toEqual([
                "intent_and_scope_router_node",
                "direct_response_node",
            ]);
            expect(result.current.messages).toHaveLength(2);
            expect(result.current.messages[1]?.content).toBe("Final reconciled answer.");
            expect(result.current.deferredStaleDecisionIds).toEqual(["dec_leaf_1", "dec_leaf_2"]);

            // Messages with missing or whitespace-only createdAt MUST be retained with an ISO timestamp fallback (SRS-03 §4.1)
            act(() => {
                capturedOpts?.onUpdate?.({
                    type: "update",
                    chunk: {
                        nodeId: "direct_response_node",
                        stateDelta: {
                            messages: [
                                {
                                    id: "assistant_no_ts",
                                    role: "assistant",
                                    content: "Reply without createdAt",
                                },
                                {
                                    id: "assistant_blank_ts",
                                    role: "assistant",
                                    content: "Reply with blank createdAt",
                                    createdAt: "   ",
                                },
                            ],
                        },
                    },
                });
            });
            expect(result.current.messages).toHaveLength(4);
            const noTsMsg = result.current.messages.find((m) => m.id === "assistant_no_ts");
            const blankTsMsg = result.current.messages.find((m) => m.id === "assistant_blank_ts");
            expect(noTsMsg?.content).toBe("Reply without createdAt");
            expect(Number.isNaN(Date.parse(noTsMsg?.createdAt ?? ""))).toBe(false);
            expect(blankTsMsg?.content).toBe("Reply with blank createdAt");
            expect(Number.isNaN(Date.parse(blankTsMsg?.createdAt ?? ""))).toBe(false);

            // Arbitrary non-node object keys (e.g. stateDelta without nodeId) MUST NOT overwrite agentGraphStage
            act(() => {
                capturedOpts?.onUpdate?.({
                    type: "update",
                    chunk: {
                        stateDelta: { nestedMetadata: { ok: true } },
                    },
                });
            });
            expect(result.current.agentGraphStage).toBe("direct_response_node");
            expect(result.current.executedNodeIds).toEqual([
                "intent_and_scope_router_node",
                "direct_response_node",
            ]);

            // reset() clears messages, executedNodeIds, and deferredStaleDecisionIds
            act(() => {
                result.current.reset();
            });
            expect(result.current.messages).toEqual([]);
            expect(result.current.executedNodeIds).toEqual([]);
            expect(result.current.deferredStaleDecisionIds).toEqual([]);
        });

        it("preserves guarded HITL metadata in normalizeQuestionsList, records hitl_clarification_node on interrupt, and forwards overrideReason in resumeAgentInterrupt", async () => {
            const editor = createSimpleEditor("# Architecture\n\nBody.");

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-guarded-hitl",
                    threadId: "t-guarded-hitl",
                    operationId: "op-guarded-hitl",
                });
                opts.onInterrupt?.({
                    type: "interrupt",
                    threadId: "t-guarded-hitl",
                    operationId: "op-guarded-hitl",
                    interruptReason: "HITL_CLARIFICATION_REQUIRED",
                    interrupts: [
                        {
                            value: {
                                questions: [
                                    {
                                        questionId: "antidomino_dec_1",
                                        topicSlug: "storage-override",
                                        questionPrompt: "Override prior storage decision?",
                                        options: [
                                            {
                                                optionKey: "confirm_override",
                                                neutralSummary: "Switch to PostgreSQL",
                                                technicalConstraints: [
                                                    "Requires Neon branch migration",
                                                ],
                                            },
                                            {
                                                optionKey: "preserve_prior",
                                                neutralSummary: "Keep SQLite",
                                            },
                                            {
                                                optionKey: "opt_hybrid",
                                                neutralSummary: "Dual-write hybrid",
                                            },
                                        ],
                                        primaryOptionKeys: ["confirm_override", "preserve_prior"],
                                        collapsedOptionKeys: ["opt_hybrid"],
                                        candidateBadgeOptionKeys: ["confirm_override"],
                                        conflictingAssumptionIds: ["assump_1", "assump_2"],
                                        isOverridePrompt: true,
                                    },
                                ],
                            },
                            resumable: true,
                        },
                    ],
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-guarded-hitl",
                    threadId: "t-guarded-hitl",
                    editor,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Reconsider storage engine");
            });

            expect(result.current.status).toBe("awaiting_hitl");
            expect(result.current.agentGraphStage).toBe("hitl_clarification_node");
            expect(result.current.executedNodeIds).toContain("hitl_clarification_node");
            expect(result.current.activeQuestionQueue).toHaveLength(1);
            expect(result.current.activeQuestionQueue[0]).toMatchObject({
                questionId: "antidomino_dec_1",
                primaryOptionKeys: ["confirm_override", "preserve_prior"],
                collapsedOptionKeys: ["opt_hybrid"],
                candidateBadgeOptionKeys: ["confirm_override"],
                conflictingAssumptionIds: ["assump_1", "assump_2"],
                isOverridePrompt: true,
            });
            expect(result.current.activeQuestionQueue[0]?.options[0]?.technicalConstraints).toEqual([
                "Requires Neon branch migration",
            ]);

            let resumedPayload: unknown = null;
            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                resumedPayload = opts.payload;
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-guarded-hitl-2",
                    threadId: "t-guarded-hitl",
                    operationId: "op-guarded-hitl-2",
                });
                opts.onDone?.({
                    type: "done",
                    threadId: "t-guarded-hitl",
                    operationId: "op-guarded-hitl-2",
                });
            });

            await act(async () => {
                await result.current.resumeAgentInterrupt({
                    answers: [
                        {
                            questionId: "antidomino_dec_1",
                            selectedOptionKey: "confirm_override",
                            overrideReason: "MODEL_ASSESSMENT_ERROR",
                        },
                    ],
                });
            });

            expect(resumedPayload).toMatchObject({
                resumePayload: {
                    answers: [
                        {
                            questionId: "antidomino_dec_1",
                            selectedOptionKey: "confirm_override",
                            overrideReason: "MODEL_ASSESSMENT_ERROR",
                        },
                    ],
                },
            });
            expect(result.current.status).toBe("completed");
        });

        it("blocks false completed/preview_ready transitions on trailing onDone after event: error while preserving conversation messages", async () => {
            const editor = createSimpleEditor("# Spec\n\nBody.");
            const onError = vi.fn();

            mockConsumeAgentStream.mockImplementationOnce(async (opts: StreamHandlerOptions) => {
                opts.onStart?.({
                    type: "start",
                    sessionId: "s-err-guard",
                    threadId: "t-err-guard",
                    operationId: "op-err-guard",
                });
                opts.onGhostHunkProposed?.({
                    type: "ghost_hunk_proposed",
                    fileId: "file-err-guard",
                    headingSlug: "spec",
                    hunks: [{ hunkId: "h-err-1", replacementText: "# Spec\n\nPartial" }],
                });
                opts.onError?.(new Error("CIRCUIT_BREAKER_OPEN: Upstream gateway unavailable"));
                // Even if a transport emits trailing onDone after onError, status MUST stay failed
                opts.onDone?.({
                    type: "done",
                    threadId: "t-err-guard",
                    operationId: "op-err-guard",
                });
            });

            const { result } = renderHook(() =>
                useAIStream({
                    fileId: "file-err-guard",
                    editor,
                    onError,
                })
            );

            await act(async () => {
                await result.current.startAgentSession("Run guarded synthesis");
            });

            expect(result.current.status).toBe("failed");
            expect(result.current.error).toContain("CIRCUIT_BREAKER_OPEN");
            expect(result.current.activeGhostHunks).toHaveLength(0);
            expect(result.current.messages).toHaveLength(1);
            expect(result.current.messages[0]).toMatchObject({
                role: "user",
                content: "Run guarded synthesis",
            });
            expect(onError).toHaveBeenCalledTimes(1);
        });
    });
});
