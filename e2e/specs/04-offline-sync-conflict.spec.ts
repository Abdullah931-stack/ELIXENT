import { test, expect } from "../fixtures/auth-fixture";
import { e2eDb, getDbFile, simulateRemoteFileUpdate } from "../fixtures/test-db";
import * as schema from "../../src/server/db/schema";

test.describe("Scenario 4: Offline-First Sync & Interactive Conflict Resolution", () => {
    test("offline concurrent edit should trigger conflict dialog and persist local resolution", async ({
        page,
        context,
        authSession,
    }) => {
        test.setTimeout(90000);

        // 1. Seed document
        const [doc] = await e2eDb
            .insert(schema.files)
            .values({
                userId: authSession.userId,
                workspaceId: schema.deriveDefaultWorkspaceId(authSession.userId),
                title: "Sync Conflict Document",
                isFolder: false,
                content: "# Line 1: Original Title\nLine 2: Base content\nLine 3: Tail",
                version: 1,
            })
            .returning();

        await page.goto(`/workspace/editor/${doc.id}`);
        await page.waitForLoadState("domcontentloaded");

        const cmContent = page.locator(".cm-content");
        await expect(cmContent).toBeVisible({ timeout: 15000 });
        await expect(cmContent).toContainText("Original Title");
        await expect(cmContent).toHaveAttribute("contenteditable", "true", { timeout: 15000 });
        await expect(
            page.locator('[data-hydration-status="ready"][data-sync-ready="true"]')
        ).toBeVisible({ timeout: 15000 });

        // 2. Go offline
        await context.setOffline(true);

        // 3. Concurrently update document on server directly with version 2
        await simulateRemoteFileUpdate(
            doc.id,
            "# Server Remote Rewrite Beta\nLine 2: Base content\nLine 3: Tail",
            2
        );

        // 4. In the UI, deterministically replace the full document offline (immune to CM6 heading
        //    decorations) so Line 1 genuinely overlaps with the remote rewrite and triggers ConflictDialog
        await cmContent.click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.press("Backspace");
        await page.keyboard.insertText("# Client Local Rewrite Alpha\nLine 2: Base content\nLine 3: Tail");

        // 5. Restore online state and trigger save only if conflict UI has not already opened
        await context.setOffline(false);

        const conflictHeading = page.getByText("تعارض في التزامن");
        const reviewBtn = page.getByRole("button", { name: /مراجعة وحل التعارض|Review & Resolve Conflict/ });
        const conflictOrReview = conflictHeading.or(reviewBtn);

        if (!(await conflictOrReview.isVisible().catch(() => false))) {
            await cmContent.click();
            await page.keyboard.type(" ");
        }

        // 6. Assert Conflict Dialog / Resolution UI path
        await expect(conflictOrReview).toBeVisible({ timeout: 25000 });

        if (await reviewBtn.isVisible()) {
            await reviewBtn.click();
        }
        await expect(conflictHeading).toBeVisible({ timeout: 10000 });

        // 7. Select resolution strategy and confirm resolution
        const keepLocalBtn = page.getByRole("button", { name: "اعتماد النسخة المحلية" });
        await expect(keepLocalBtn).toBeVisible();
        await keepLocalBtn.click({ force: true });

        const confirmBtn = page.getByRole("button", { name: "تأكيد وحفظ الحل في الخادم" });
        await expect(confirmBtn).toBeVisible();
        await confirmBtn.click({ force: true });

        // 8. Assert dialog closed and DB state reflects resolved merge
        await expect(conflictHeading).toBeHidden({ timeout: 10000 });

        const resolvedDoc = await getDbFile(doc.id);
        expect(resolvedDoc?.version).toBeGreaterThan(2);
        expect(resolvedDoc?.content).toContain("Client Local Rewrite Alpha");
    });
});
