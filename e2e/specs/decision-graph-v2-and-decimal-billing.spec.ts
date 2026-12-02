import { eq } from "drizzle-orm";
import { test, expect } from "../fixtures/auth-fixture";
import { e2eDb } from "../fixtures/test-db";
import * as schema from "../../src/server/db/schema";

test.describe("Decision Graph v2.1.0 Filtering & Decimal Micro-Credit Billing", () => {
    test("DecisionGraphExplorer defaults to IN-only nodes, toggles inactive history, and inspects W_eff/W_base + nogoods", async ({
        page,
        authSession,
    }) => {
        const workspaceId = schema.deriveDefaultWorkspaceId(authSession.userId);

        const [doc] = await e2eDb
            .insert(schema.files)
            .values({
                userId: authSession.userId,
                workspaceId,
                title: "Ledger v2.1.0 Spec",
                isFolder: false,
                content: "# Storage\nArchitectural storage decision.",
                version: 1,
            })
            .returning();

        const ledgerDoc = {
            schemaVersion: "2.1.0",
            workspaceId,
            updatedAt: new Date().toISOString(),
            taxonomy: null,
            nogoods: [
                {
                    nogoodId: "ng-storage-conflict",
                    conflictingAssignments: [
                        { decisionId: "dec-active", optionKey: "postgresql" },
                        { decisionId: "dec-stale", optionKey: "ephemeral-mem" },
                    ],
                    conflictPrinciple: "Durable ACID storage cannot rely on ephemeral cache",
                    conceptTags: ["storage", "durability"],
                    status: "ACTIVE",
                    source: "VERIFIED_RELATIONAL_CONFLICT",
                    confidence: 0.94,
                    rationale: "Ephemeral memory loses committed write-ahead state.",
                    createdAt: new Date().toISOString(),
                },
            ],
            nodes: {
                "dec-active": {
                    decisionId: "dec-active",
                    topicSlug: "active-storage",
                    questionPrompt: "Which primary database engine?",
                    conceptTags: ["storage"],
                    selectedOptionKey: "postgresql",
                    selectionRationale: "Strong ACID durability.",
                    runnerUpOptionKey: "sqlite",
                    evaluatedAlternatives: [
                        {
                            optionKey: "postgresql",
                            neutralSummary: "PostgreSQL",
                            rationaleAndPremises: "Full transactional isolation.",
                        },
                    ],
                    status: "APPROVED_DIRECT",
                    lifecycleStatus: "IN",
                    impactTier: "CORE_ARCHITECTURAL",
                    isLoadBearing: true,
                    dependsOn: [],
                    dependedBy: [],
                    affectedSections: [{ fileId: doc.id, headingSlug: "storage" }],
                    changeWeight: {
                        total: 80,
                        baseTotal: 80,
                        effectiveTotal: 64,
                        structural: 25,
                        provenance: 20,
                        topology: 17,
                        surface: 18,
                    },
                },
                "dec-stale": {
                    decisionId: "dec-stale",
                    topicSlug: "stale-cache",
                    questionPrompt: "Which cache backend?",
                    conceptTags: ["cache"],
                    selectedOptionKey: "ephemeral-mem",
                    selectionRationale: "Legacy cache.",
                    runnerUpOptionKey: null,
                    evaluatedAlternatives: [],
                    status: "APPROVED_CONSERVATIVE",
                    lifecycleStatus: "STALE",
                    impactTier: "PERIPHERAL",
                    isLoadBearing: false,
                    dependsOn: [],
                    dependedBy: [],
                    affectedSections: [{ fileId: doc.id, headingSlug: "storage" }],
                    changeWeight: {
                        total: 30,
                        baseTotal: 30,
                        effectiveTotal: 30,
                        structural: 10,
                        provenance: 8,
                        topology: 6,
                        surface: 6,
                    },
                },
                "dec-superseded": {
                    decisionId: "dec-superseded",
                    topicSlug: "legacy-auth",
                    questionPrompt: "Legacy auth token store?",
                    conceptTags: ["auth"],
                    selectedOptionKey: "cookie-legacy",
                    selectionRationale: "Superseded by newer auth decision.",
                    runnerUpOptionKey: null,
                    evaluatedAlternatives: [],
                    status: "APPROVED_CONSERVATIVE",
                    lifecycleStatus: "SUPERSEDED",
                    supersededByDecisionId: "dec-active",
                    impactTier: "PERIPHERAL",
                    isLoadBearing: false,
                    dependsOn: [],
                    dependedBy: [],
                    affectedSections: [{ fileId: doc.id, headingSlug: "storage" }],
                    changeWeight: {
                        total: 20,
                        baseTotal: 20,
                        effectiveTotal: 20,
                        structural: 5,
                        provenance: 5,
                        topology: 5,
                        surface: 5,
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
        await expect(page.locator(".cm-content")).toContainText("Architectural storage decision.", {
            timeout: 15000,
        });

        await page.getByRole("button", { name: /Decision Graph/ }).click();
        await expect(page.getByRole("dialog", { name: "Decision Graph Explorer" })).toBeVisible({
            timeout: 10000,
        });

        const includeInactiveToggle = page.getByTestId("decision-graph-include-inactive-toggle");
        await expect(includeInactiveToggle).toHaveAttribute("aria-pressed", "false");

        const graphSvg = page.getByTestId("decision-graph-svg");
        await expect(graphSvg).toContainText("active-storage");
        await expect(graphSvg).not.toContainText("stale-cache");
        await expect(graphSvg).not.toContainText("legacy-auth");

        await includeInactiveToggle.click();
        await expect(includeInactiveToggle).toHaveAttribute("aria-pressed", "true");
        await expect(graphSvg).toContainText("stale-cache");
        await expect(graphSvg).toContainText("legacy-auth");

        await graphSvg.locator("g", { hasText: "active-storage" }).first().click();
        const inspectorDrawer = page.getByLabel("Decision Inspector Drawer");
        await expect(inspectorDrawer).toBeVisible();
        await expect(inspectorDrawer).toContainText("W_eff: 64");
        await expect(inspectorDrawer).toContainText("W_base: 80");
        await expect(inspectorDrawer).toContainText("Active Nogoods (1)");
        await expect(inspectorDrawer).toContainText("Durable ACID storage cannot rely on ephemeral cache");
    });

    test("renders fractional decimal micro-credit balance and 6-decimal tooltip on /dashboard and /account", async ({
        page,
        authSession,
    }) => {
        await e2eDb
            .update(schema.users)
            .set({
                creditBalanceMicro: BigInt(48556400),
                updatedAt: new Date(),
            })
            .where(eq(schema.users.id, authSession.userId));

        await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
        const dashboardBalance = page.locator('[title="48.556400"]');
        await expect(dashboardBalance).toBeVisible({ timeout: 15000 });
        await expect(dashboardBalance).toContainText("48.5564");

        await page.goto("/account", { waitUntil: "domcontentloaded" });
        const accountBalance = page.locator('[title="48.556400"]');
        await expect(accountBalance).toBeVisible({ timeout: 15000 });
        await expect(accountBalance).toContainText("48.5564");
    });
});
