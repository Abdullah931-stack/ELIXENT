import type { Route } from "@playwright/test";
import { test, expect } from "../fixtures/auth-fixture";
import { e2eDb } from "../fixtures/test-db";
import * as schema from "../../src/server/db/schema";

function buildQuestionBatch(count: number) {
    return Array.from({ length: count }, (_, idx) => {
        const num = idx + 1;
        const questionId = `q-${num}`;
        if (num === 1) {
            return {
                questionId,
                topicSlug: `topic-${num}`,
                questionPrompt: `Clarification question ${num}: choose primary strategy?`,
                primaryOptionKeys: ["opt-a", "opt-b"],
                collapsedOptionKeys: ["opt-c"],
                isOverridePrompt: true,
                options: [
                    {
                        optionKey: "opt-a",
                        neutralSummary: "Primary Option A",
                        rationaleAndPremises: "Conformal primary choice A.",
                    },
                    {
                        optionKey: "opt-b",
                        neutralSummary: "Primary Option B",
                        rationaleAndPremises: "Conformal primary choice B.",
                    },
                    {
                        optionKey: "opt-c",
                        neutralSummary: "Outside-Conformal Option C",
                        rationaleAndPremises: "Low-probability alternative outside C_out.",
                    },
                ],
            };
        }
        return {
            questionId,
            topicSlug: `topic-${num}`,
            questionPrompt: `Clarification question ${num}: select configuration?`,
            options: [
                {
                    optionKey: "opt-a",
                    neutralSummary: `Option A for Q${num}`,
                    rationaleAndPremises: "Standard option A.",
                },
                {
                    optionKey: "opt-b",
                    neutralSummary: `Option B for Q${num}`,
                    rationaleAndPremises: "Alternative option B.",
                },
            ],
        };
    });
}

test.describe("Agent Transcript, 9+1 Stages, Deferred Stale Disclosure & Guarded HITL v2", () => {
    test("renders BiDi transcript, 9+1 CHAT_ONLY skipped stages, and deferred stale disclosure linking to Decision Graph", async ({
        page,
        authSession,
    }) => {
        const workspaceId = schema.deriveDefaultWorkspaceId(authSession.userId);

        const [doc] = await e2eDb
            .insert(schema.files)
            .values({
                userId: authSession.userId,
                workspaceId,
                title: "Architecture Spec",
                isFolder: false,
                content: "# Overview\nInitial architecture specification.",
                version: 1,
            })
            .returning();

        const ledgerDoc = {
            schemaVersion: "2.1.0",
            workspaceId,
            updatedAt: new Date().toISOString(),
            taxonomy: null,
            nogoods: [],
            nodes: {
                "dec-stale-cache": {
                    decisionId: "dec-stale-cache",
                    topicSlug: "stale-cache-layer",
                    questionPrompt: "Which cache layer?",
                    conceptTags: ["cache"],
                    selectedOptionKey: "redis",
                    selectionRationale: "Low-latency shared cache.",
                    runnerUpOptionKey: null,
                    evaluatedAlternatives: [],
                    status: "APPROVED_DIRECT",
                    lifecycleStatus: "STALE",
                    impactTier: "PERIPHERAL",
                    isLoadBearing: false,
                    dependsOn: [],
                    dependedBy: [],
                    affectedSections: [{ fileId: doc.id, headingSlug: "overview" }],
                    changeWeight: {
                        total: 28,
                        baseTotal: 28,
                        effectiveTotal: 28,
                        structural: 8,
                        provenance: 8,
                        topology: 6,
                        surface: 6,
                    },
                },
            },
            edges: [],
        };

        await e2eDb.insert(schema.files).values({
            userId: authSession.userId,
            workspaceId,
            title: "decisions.ledger.json",
            artifactRole: "decision_ledger",
            isFolder: false,
            content: JSON.stringify(ledgerDoc),
            version: 1,
        });

        await page.goto(`/workspace/editor/${doc.id}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator(".cm-content")).toContainText("Initial architecture specification.", {
            timeout: 15000,
        });

        await page.route("**/api/agent/stream", async (route: Route) => {
            let reqOpId = `op-bidi-${Date.now()}`;
            try {
                const postData = JSON.parse(route.request().postData() || "{}");
                if (postData.operationId) {
                    reqOpId = postData.operationId;
                }
            } catch {
                // ignore
            }

            const sseBody = [
                `event: start\ndata: ${JSON.stringify({
                    type: "start",
                    sessionId: `sess_${Date.now()}`,
                    threadId: doc.id,
                    operationId: reqOpId,
                })}\n\n`,
                `event: update\ndata: ${JSON.stringify({
                    type: "update",
                    nodeId: "intent_and_scope_router_node",
                    stateDelta: {
                        messages: [
                            {
                                id: "msg-user-ltr",
                                role: "user",
                                content: "Summarize architectural decisions",
                                createdAt: new Date().toISOString(),
                            },
                            {
                                id: "msg-assistant-rtl",
                                role: "assistant",
                                content: "تم تحليل المتطلبات المعمارية بنجاح.",
                                createdAt: new Date().toISOString(),
                            },
                        ],
                        deferredStaleDecisionIds: ["dec-stale-cache"],
                    },
                })}\n\n`,
                `event: update\ndata: ${JSON.stringify({
                    type: "update",
                    nodeId: "direct_response_node",
                    stateDelta: {},
                })}\n\n`,
                `event: done\ndata: ${JSON.stringify({
                    type: "done",
                    threadId: doc.id,
                    operationId: reqOpId,
                })}\n\n`,
            ].join("");

            await route.fulfill({
                status: 200,
                contentType: "text/event-stream",
                body: sseBody,
            });
        });

        await page.getByTestId("ai-toolbar-agent-toggle").click();
        await page.getByTestId("agent-prompt-input").fill("Summarize architectural decisions");
        await page.getByTestId("agent-start-button").click();

        const transcript = page.getByTestId("agent-transcript");
        await expect(transcript).toBeVisible({ timeout: 15000 });
        await expect(page.getByTestId("agent-message-msg-user-ltr")).toHaveAttribute("dir", "ltr");
        await expect(page.getByTestId("agent-message-msg-assistant-rtl")).toHaveAttribute("dir", "rtl");
        await expect(page.getByTestId("agent-message-msg-assistant-rtl")).toContainText(
            "تم تحليل المتطلبات المعمارية بنجاح."
        );

        await expect(
            page.getByTestId("agent-stage-intent_and_scope_router_node")
        ).toHaveAttribute("data-stage-state", "completed");
        await expect(
            page.getByTestId("agent-stage-direct_response_node")
        ).toHaveAttribute("data-stage-state", "completed");
        await expect(
            page.getByTestId("agent-stage-post_settlement_viability_gate_node")
        ).toHaveAttribute("data-stage-state", "skipped");
        await expect(
            page.getByTestId("agent-stage-workspace_mutator_node")
        ).toHaveAttribute("data-stage-state", "skipped");

        const staleDisclosure = page.getByTestId("agent-deferred-stale-disclosure");
        await expect(staleDisclosure).toBeVisible();
        await expect(staleDisclosure).toContainText("dec-stale-cache");

        await page.getByTestId("agent-inspect-deferred-stale-button").click();
        const explorerDialog = page.getByRole("dialog", { name: "Decision Graph Explorer" });
        await expect(explorerDialog).toBeVisible({ timeout: 10000 });
        await expect(page.getByTestId("decision-graph-include-inactive-toggle")).toHaveAttribute(
            "aria-pressed",
            "true"
        );
        await expect(page.getByTestId("decision-graph-svg")).toContainText("stale-cache-layer");
    });

    test("handles 12-question HITL pagination, conformal Show all options, outside-conformal capture, and overrideReason resume", async ({
        page,
        authSession,
    }) => {
        const workspaceId = schema.deriveDefaultWorkspaceId(authSession.userId);

        const [doc] = await e2eDb
            .insert(schema.files)
            .values({
                userId: authSession.userId,
                workspaceId,
                title: "HITL Spec",
                isFolder: false,
                content: "# Decisions\nPending clarification.",
                version: 1,
            })
            .returning();

        await page.goto(`/workspace/editor/${doc.id}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator(".cm-content")).toContainText("Pending clarification.", {
            timeout: 15000,
        });

        let streamCallCount = 0;
        interface CapturedResumeAnswer {
            questionId: string;
            selectedOptionKey: string;
            overrideReason?: string;
        }
        const capturedResume: { payload: { answers?: CapturedResumeAnswer[] } | null } = {
            payload: null,
        };
        const questions = buildQuestionBatch(12);

        await page.route("**/api/agent/stream", async (route: Route) => {
            streamCallCount += 1;
            const postData = JSON.parse(route.request().postData() || "{}") as Record<
                string,
                unknown
            >;
            const reqOpId =
                typeof postData.operationId === "string"
                    ? postData.operationId
                    : `op-hitl-${Date.now()}`;

            if (streamCallCount === 1) {
                const sseBody = [
                    `event: start\ndata: ${JSON.stringify({
                        type: "start",
                        sessionId: `sess_${Date.now()}`,
                        threadId: doc.id,
                        operationId: reqOpId,
                    })}\n\n`,
                    `event: update\ndata: ${JSON.stringify({
                        type: "update",
                        nodeId: "intent_and_scope_router_node",
                        stateDelta: {},
                    })}\n\n`,
                    `event: interrupt\ndata: ${JSON.stringify({
                        type: "interrupt",
                        nodeId: "hitl_clarification_node",
                        interrupts: [{ value: { questions } }],
                    })}\n\n`,
                    `event: done\ndata: ${JSON.stringify({
                        type: "done",
                        threadId: doc.id,
                        operationId: reqOpId,
                    })}\n\n`,
                ].join("");

                await route.fulfill({
                    status: 200,
                    contentType: "text/event-stream",
                    body: sseBody,
                });
                return;
            }

            capturedResume.payload =
                (postData.resumePayload as { answers?: CapturedResumeAnswer[] } | undefined) ?? null;

            const sseBody = [
                `event: start\ndata: ${JSON.stringify({
                    type: "start",
                    sessionId: `sess_${Date.now()}`,
                    threadId: doc.id,
                    operationId: reqOpId,
                })}\n\n`,
                `event: update\ndata: ${JSON.stringify({
                    type: "update",
                    nodeId: "post_settlement_viability_gate_node",
                    stateDelta: {},
                })}\n\n`,
                `event: update\ndata: ${JSON.stringify({
                    type: "update",
                    nodeId: "direct_response_node",
                    stateDelta: {
                        messages: [
                            {
                                id: "msg-hitl-resumed",
                                role: "assistant",
                                content: "Clarification answers committed after viability gate.",
                                createdAt: new Date().toISOString(),
                            },
                        ],
                    },
                })}\n\n`,
                `event: done\ndata: ${JSON.stringify({
                    type: "done",
                    threadId: doc.id,
                    operationId: reqOpId,
                })}\n\n`,
            ].join("");

            await route.fulfill({
                status: 200,
                contentType: "text/event-stream",
                body: sseBody,
            });
        });

        await page.getByTestId("ai-toolbar-agent-toggle").click();
        await page.getByTestId("agent-prompt-input").fill("Resolve 12 architectural questions");
        await page.getByTestId("agent-start-button").click();

        const hitlCard = page.getByTestId("hitl-question-card");
        await expect(hitlCard).toBeVisible({ timeout: 15000 });
        await expect(page.getByTestId("hitl-pagination-indicator")).toHaveText("Page 1 of 3");

        // Page 1 (Q1-Q5): expand conformal collapsed option on q-1 and pick overrideReason
        await page.getByTestId("hitl-show-all-options-q-1").click();
        const outsideOption = page.getByTestId("hitl-option-q-1-opt-c");
        await expect(outsideOption).toHaveAttribute("data-outside-conformal", "true");
        await outsideOption.click();
        await page.getByTestId("hitl-override-reason-q-1-MODEL_ASSESSMENT_ERROR").click();

        for (let i = 2; i <= 5; i++) {
            await page.getByTestId(`hitl-option-q-${i}-opt-a`).click();
        }

        // Page 2 (Q6-Q10)
        await page.getByTestId("hitl-pagination-next").click();
        await expect(page.getByTestId("hitl-pagination-indicator")).toHaveText("Page 2 of 3");
        for (let i = 6; i <= 10; i++) {
            await page.getByTestId(`hitl-option-q-${i}-opt-a`).click();
        }

        // Page 3 (Q11-Q12)
        await page.getByTestId("hitl-pagination-next").click();
        await expect(page.getByTestId("hitl-pagination-indicator")).toHaveText("Page 3 of 3");
        for (let i = 11; i <= 12; i++) {
            await page.getByTestId(`hitl-option-q-${i}-opt-b`).click();
        }

        await page.getByTestId("hitl-submit-button").click();

        await expect(page.getByTestId("agent-message-msg-hitl-resumed")).toBeVisible({
            timeout: 15000,
        });
        await expect(
            page.getByTestId("agent-stage-post_settlement_viability_gate_node")
        ).toHaveAttribute("data-stage-state", "completed");

        expect(capturedResume.payload).not.toBeNull();
        const answers = capturedResume.payload?.answers;
        expect(answers).toHaveLength(12);
        const q1Answer = answers?.find((a) => a.questionId === "q-1");
        expect(q1Answer).toMatchObject({
            questionId: "q-1",
            selectedOptionKey: "opt-c",
            overrideReason: "MODEL_ASSESSMENT_ERROR",
        });
    });
});
