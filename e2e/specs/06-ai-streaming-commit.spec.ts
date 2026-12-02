import type { Route } from "@playwright/test";
import { test, expect } from "../fixtures/auth-fixture";
import { e2eDb, getDbFile } from "../fixtures/test-db";
import * as schema from "../../src/server/db/schema";

test.describe("Scenario 6: AI Streaming, Dynamic Ghost Preview & Atomic Commit", () => {
    test("AI streaming response should display ghost preview and persist upon atomic commit", async ({
        page,
        authSession,
    }) => {
        // 1. Seed document
        const [doc] = await e2eDb
            .insert(schema.files)
            .values({
                userId: authSession.userId,
                workspaceId: schema.deriveDefaultWorkspaceId(authSession.userId),
                title: "AI Streaming Document",
                isFolder: false,
                content: "# Original Document Text\nNeeds AI improvement.",
                version: 1,
            })
            .returning();

        // 2. Open editor
        await page.goto(`/workspace/editor/${doc.id}`);
        await page.waitForLoadState("domcontentloaded");

        const cmContent = page.locator(".cm-content");
        await expect(cmContent).toBeVisible({ timeout: 15000 });
        await expect(cmContent).toContainText("Original Document Text", { timeout: 20000 });

        // 3. Prepare credit ledger reservation and mock stream endpoint (SSE /api/agent/stream)
        let reqOpId = `op-e2e-stream-${Date.now()}`;
        const handleMockStream = async (route: Route) => {
            try {
                const postData = JSON.parse(route.request().postData() || "{}");
                if (postData.operationId) {
                    reqOpId = postData.operationId;
                    await e2eDb
                        .insert(schema.creditLedgerTransactions)
                        .values({
                            operationId: reqOpId,
                            userId: authSession.userId,
                            threadId: doc.id,
                            modelId: "google/gemini-3.8-flash",
                            executionMode: "STREAMING_GENERATIVE",
                            inputTokens: 50,
                            outputTokens: 25,
                            deltaMicro: BigInt(-250000),
                            status: "SETTLED",
                        })
                        .onConflictDoNothing();
                }
            } catch {
                // ignore
            }

            const sseBody = [
                `event: start\ndata: ${JSON.stringify({ type: "start", sessionId: `sess_${Date.now()}`, threadId: doc.id, operationId: reqOpId })}\n\n`,
                `event: update\ndata: ${JSON.stringify({
                    type: "update",
                    nodeId: "intent_and_scope_router_node",
                    stateDelta: {
                        messages: [
                            {
                                id: "msg-user-1",
                                role: "user",
                                content: "Improve document with AI",
                                createdAt: new Date().toISOString(),
                            },
                            {
                                id: "msg-assistant-1",
                                role: "assistant",
                                content: "Analyzed document scope and prepared surgical improvement.",
                                createdAt: new Date().toISOString(),
                            },
                        ],
                    },
                })}\n\n`,
                `event: update\ndata: ${JSON.stringify({
                    type: "update",
                    nodeId: "workspace_mutator_node",
                    stateDelta: {},
                })}\n\n`,
                `event: ghost_hunk_proposed\ndata: ${JSON.stringify({
                    type: "ghost_hunk_proposed",
                    fileId: doc.id,
                    headingSlug: "original-document-text",
                    hunks: [
                        {
                            hunkId: "hunk_1",
                            headingSlug: "original-document-text",
                            replacementText: "# Original Document Text\nImproved with state-of-the-art AI.",
                            status: "preview_ready",
                        },
                    ],
                })}\n\n`,
                `event: done\ndata: ${JSON.stringify({ type: "done", threadId: doc.id, operationId: reqOpId })}\n\n`,
            ].join("");

            await route.fulfill({
                status: 200,
                contentType: "text/event-stream",
                headers: {
                    "Cache-Control": "no-cache",
                    "Connection": "keep-alive",
                },
                body: sseBody,
            });
        };

        await page.route("**/api/agent/stream", handleMockStream);

        // 4. Drive AI prompt submission from the UI (Phase 11 Architectural Agent panel)
        const agentToggle = page.getByTestId("ai-toolbar-agent-toggle");
        await expect(agentToggle).toBeVisible({ timeout: 10000 });
        await agentToggle.click();

        const promptInput = page.getByTestId("agent-prompt-input");
        await expect(promptInput).toBeVisible({ timeout: 10000 });
        await promptInput.fill("Improve document with AI");

        const startButton = page.getByTestId("agent-start-button");
        await expect(startButton).toBeVisible();
        await startButton.click();

        // 5. Assert transcript, 9+1 stage progress, and dynamic ghost preview rendering
        const transcript = page.getByTestId("agent-transcript");
        await expect(transcript).toBeVisible({ timeout: 15000 });
        await expect(page.getByTestId("agent-message-msg-assistant-1")).toContainText(
            "Analyzed document scope and prepared surgical improvement."
        );

        const stageProgress = page.getByTestId("agent-stage-progress");
        await expect(stageProgress).toBeVisible();
        await expect(
            page.getByTestId("agent-stage-intent_and_scope_router_node")
        ).toHaveAttribute("data-stage-state", "completed");
        await expect(
            page.getByTestId("agent-stage-workspace_mutator_node")
        ).toHaveAttribute("data-stage-state", "completed");
        await expect(
            page.getByTestId("agent-stage-direct_response_node")
        ).toHaveAttribute("data-stage-state", "skipped");

        const ghostPreview = page.locator(".cm-ai-ghost-text").or(page.getByTestId("agent-ghost-review-bar"));
        await expect(ghostPreview.first()).toBeVisible({ timeout: 15000 });

        // 6. Execute atomic commit via UI action (AIToolbar or AgentChatPanel)
        const applyCommitButton = page.getByTestId("ai-toolbar-accept-all").or(page.getByTestId("agent-accept-all-hunks"));
        await expect(applyCommitButton.first()).toBeVisible({ timeout: 10000 });
        await applyCommitButton.first().click();

        // 7. Assert ghost preview closes and editor contains committed text
        await expect(page.locator(".cm-ai-ghost-text")).toBeHidden({ timeout: 10000 });
        await expect(cmContent).toContainText("Improved with state-of-the-art AI");

        // 8. Assert DB persistence matches atomic commit
        await expect.poll(async () => {
            const updated = await getDbFile(doc.id);
            return updated?.version;
        }, { timeout: 10000 }).toBeGreaterThan(1);

        const updatedDoc = await getDbFile(doc.id);
        expect(updatedDoc?.content).toContain("Improved with state-of-the-art AI");
    });
});
