/**
 * Phase 7 Task 7.A2: Workspace `ownBodyHash`, Decision Ledger `v2.1.0` SQL OCC,
 * and Vault `vault_ref://` / Redaction Contract Suite (`SRS-02 §6`).
 */

import { describe, it, expect } from "vitest";
import {
  CloudPostgresWorkspaceProvider,
  type CloudPostgresWorkspaceProviderOptions,
} from "@/core/workspace/cloud-provider";
import {
  DecisionLedgerConflictError,
  VaultAIAccessDeniedError,
} from "@/core/workspace/provider";
import { OWN_BODY_HASH_HEX_LENGTH } from "@/core/ast/heading-slicer";
import type { DecisionLedgerDocument } from "@/core/agent/atms/dag";
import {
  EphemeralVaultResolutionError,
  redactVaultPlaintextsForState,
  resolveVaultRefJustInTime,
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
} from "@/lib/vault/ephemeral-memory-map";
import { schema } from "@/server/db";

interface InMemoryFileRow {
  id: string;
  userId: string;
  workspaceId: string;
  parentFolderId: string | null;
  title: string;
  content: string | null;
  isFolder: boolean;
  isEncrypted: boolean;
  isAiExcluded: boolean;
  artifactRole: string;
  etag: string;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface InMemoryWorkspaceRow {
  id: string;
  userId: string;
  isEncrypted: boolean;
}

interface InMemoryProfileRow {
  userId: string;
  allowAIOnEncryptedFiles: boolean;
}

function extractSqlStrings(node: unknown, out: string[] = []): string[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) extractSqlStrings(item, out);
    return out;
  }
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if ("value" in obj) {
      if (typeof obj.value === "string") {
        out.push(obj.value);
      } else if (Array.isArray(obj.value)) {
        for (const v of obj.value) {
          if (typeof v === "string") out.push(v);
        }
      }
    }
    if ("queryChunks" in obj) {
      extractSqlStrings(obj.queryChunks, out);
    }
  }
  return out;
}

function extractSqlNumbers(node: unknown, out: number[] = []): number[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) extractSqlNumbers(item, out);
    return out;
  }
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if ("value" in obj && typeof obj.value === "number") {
      out.push(obj.value);
    }
    if ("queryChunks" in obj) {
      extractSqlNumbers(obj.queryChunks, out);
    }
  }
  return out;
}

function createInMemoryWorkspaceDb(seed?: {
  files?: InMemoryFileRow[];
  workspaces?: InMemoryWorkspaceRow[];
  profiles?: InMemoryProfileRow[];
  simulateInsertUniqueViolation?: boolean;
}) {
  const files: InMemoryFileRow[] = [...(seed?.files ?? [])];
  const workspaces: InMemoryWorkspaceRow[] = [...(seed?.workspaces ?? [])];
  const profiles: InMemoryProfileRow[] = [...(seed?.profiles ?? [])];

  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: unknown) => {
          const strs = extractSqlStrings(condition);
          let rows: unknown[] = [];

          if (table === schema.userVaultProfiles) {
            rows = profiles.filter((p) => strs.includes(p.userId));
          } else if (table === schema.workspaces) {
            rows = workspaces.filter(
              (w) => strs.includes(w.id) && strs.includes(w.userId)
            );
          } else if (table === schema.files) {
            rows = files.filter((f) => {
              if (f.deletedAt !== null) return false;
              if (!strs.includes(f.userId)) {
                return false;
              }
              const wsCandidates = strs.filter(
                (s) =>
                  files.some((candidate) => candidate.workspaceId === s) ||
                  workspaces.some((candidate) => candidate.id === s)
              );
              if (wsCandidates.length > 0 && !wsCandidates.includes(f.workspaceId)) {
                return false;
              }
              if (strs.includes("decision_ledger")) {
                return f.artifactRole === "decision_ledger";
              }
              const idCandidates = strs.filter((s) =>
                files.some((candidate) => candidate.id === s)
              );
              if (idCandidates.length > 0) {
                return idCandidates.includes(f.id);
              }
              return true;
            });
          }

          const result = Object.assign(Promise.resolve(rows), {
            limit: async (n: number) => rows.slice(0, n),
          });
          return result;
        },
      }),
    }),

    update: (table: unknown) => ({
      set: (patch: Partial<InMemoryFileRow>) => ({
        where: (condition: unknown) => ({
          returning: async () => {
            if (table !== schema.files) return [];
            const strs = extractSqlStrings(condition);
            const nums = extractSqlNumbers(condition);
            const target = files.find(
              (f) =>
                f.deletedAt === null &&
                strs.includes(f.id) &&
                strs.includes(f.workspaceId) &&
                strs.includes(f.userId) &&
                (nums.length === 0 || nums.includes(f.version))
            );
            if (!target) return [];
            Object.assign(target, patch);
            return [{ id: target.id }];
          },
        }),
      }),
    }),

    insert: (table: unknown) => ({
      values: async (row: InMemoryFileRow) => {
        if (table !== schema.files) return;
        if (seed?.simulateInsertUniqueViolation) {
          throw Object.assign(new Error("duplicate key value violates unique constraint"), {
            code: "23505",
          });
        }
        const duplicate = files.find(
          (f) =>
            f.deletedAt === null &&
            f.workspaceId === row.workspaceId &&
            f.parentFolderId === row.parentFolderId &&
            f.title === row.title
        );
        if (duplicate) {
          throw Object.assign(new Error("duplicate key value violates unique constraint"), {
            code: "23505",
          });
        }
        files.push({ ...row, deletedAt: row.deletedAt ?? null });
      },
    }),
  };

  return { db, files };
}

function makeProvider(
  db: unknown,
  overrides?: Partial<CloudPostgresWorkspaceProviderOptions>
): CloudPostgresWorkspaceProvider {
  return new CloudPostgresWorkspaceProvider({
    userId: "user-7a2",
    workspaceId: "ws-7a2",
    db: db as CloudPostgresWorkspaceProviderOptions["db"],
    ...overrides,
  });
}

function makeBaseLedger(workspaceId = "ws-7a2"): DecisionLedgerDocument {
  return {
    schemaVersion: "2.1.0",
    workspaceId,
    updatedAt: "2026-12-01T00:00:00.000Z",
    taxonomy: null,
    nodes: {
      "DEC-1": {
        decisionId: "DEC-1",
        topicSlug: "storage_engine",
        questionPrompt: "Which storage engine?",
        conceptTags: ["storage"],
        selectedOptionKey: "postgres",
        selectionRationale: "Use PostgreSQL with SQL OCC.",
        runnerUpOptionKey: null,
        evaluatedAlternatives: [],
        status: "APPROVED_DIRECT",
        lifecycleStatus: "IN",
        impactTier: "CORE_ARCHITECTURAL",
        isLoadBearing: true,
        dependsOn: [],
        dependedBy: [],
        affectedSections: [],
      },
    },
    edges: [],
    nogoods: [],
  };
}

describe("SRS-02 §6.1: CloudPostgresWorkspaceProvider ownBodyHash vs sectionHash", () => {
  it("keeps parent H1/H2 ownBodyHash invariant across nested H3/H4 edits while mutating sectionHash", async () => {
    const fileId = "file-arch-1";
    const baseDoc = [
      "# Architecture",
      "Direct H1 body.",
      "",
      "## Storage",
      "Direct H2 storage contract.",
      "",
      "### Details",
      "Nested H3 detail v1.",
      "",
      "#### Sub-detail",
      "Nested H4 detail v1.",
    ].join("\n");

    const editedDoc = baseDoc
      .replace("Nested H3 detail v1.", "Nested H3 detail v2 with more text.")
      .replace("Nested H4 detail v1.", "Nested H4 detail v2.");

    const { db, files } = createInMemoryWorkspaceDb({
      files: [
        {
          id: fileId,
          userId: "user-7a2",
          workspaceId: "ws-7a2",
          parentFolderId: null,
          title: "architecture.md",
          content: baseDoc,
          isFolder: false,
          isEncrypted: false,
          isAiExcluded: false,
          artifactRole: "document",
          etag: "etag-1",
          version: 1,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const provider = makeProvider(db);
    const h1Before = await provider.readSectionByHeading(fileId, "architecture");
    const h2Before = await provider.readSectionByHeading(fileId, "storage");

    expect(h1Before.ownBodyHash).toHaveLength(OWN_BODY_HASH_HEX_LENGTH);
    expect(h1Before.ownBodyHash).toMatch(/^[a-f0-9]{32}$/);
    expect(h1Before.sectionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(h2Before.ownBodyHash).toMatch(/^[a-f0-9]{32}$/);

    files[0].content = editedDoc;
    files[0].version = 2;

    const h1After = await provider.readSectionByHeading(fileId, "architecture");
    const h2After = await provider.readSectionByHeading(fileId, "storage");

    expect(h1After.ownBodyHash).toBe(h1Before.ownBodyHash);
    expect(h2After.ownBodyHash).toBe(h2Before.ownBodyHash);
    expect(h1After.sectionHash).not.toBe(h1Before.sectionHash);
    expect(h2After.sectionHash).not.toBe(h2Before.sectionHash);
  });

  it.each([
    [
      "CRLF line endings",
      "# Title\r\nCafé direct body.\r\n\r\n### Child\r\nChild body.",
    ],
    [
      "NFD decomposed Unicode",
      `# Title\n${"Cafe\u0301"} direct body.\n\n### Child\nChild body.`,
    ],
    [
      "fenced code block containing # comment",
      "# Title\nCafé direct body.\n\n### Child\n```bash\n# not a heading\n```\nChild body.",
    ],
  ])("computes equivalent ownBodyHash across %s via readSectionByHeading", async (_label, variantContent) => {
    const canonical = "# Title\nCafé direct body.\n\n### Child\nChild body.";
    const { db } = createInMemoryWorkspaceDb({
      files: [
        {
          id: "file-canon",
          userId: "user-7a2",
          workspaceId: "ws-7a2",
          parentFolderId: null,
          title: "canon.md",
          content: canonical,
          isFolder: false,
          isEncrypted: false,
          isAiExcluded: false,
          artifactRole: "document",
          etag: "etag-c",
          version: 1,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: "file-var",
          userId: "user-7a2",
          workspaceId: "ws-7a2",
          parentFolderId: null,
          title: "var.md",
          content: variantContent,
          isFolder: false,
          isEncrypted: false,
          isAiExcluded: false,
          artifactRole: "document",
          etag: "etag-v",
          version: 1,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const provider = makeProvider(db);
    const canonRes = await provider.readSectionByHeading("file-canon", "title");
    const varRes = await provider.readSectionByHeading("file-var", "title");

    expect(varRes.ownBodyHash).toBe(canonRes.ownBodyHash);
    expect(varRes.ownBodyHash).toMatch(/^[a-f0-9]{32}$/);
  });
});

describe("SRS-02 §6.2: Decision Ledger v2.1.0 Compaction & Atomic SQL OCC", () => {
  it("returns empty v2.1.0 ledger with version 0 and empty etag when absent", async () => {
    const { db } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: false }],
    });
    const provider = makeProvider(db);

    const res = await provider.readDecisionLedger();
    expect(res.version).toBe(0);
    expect(res.etag).toBe("");
    expect(res.document.schemaVersion).toBe("2.1.0");
    expect(res.document.workspaceId).toBe("ws-7a2");
    expect(res.document.nodes).toEqual({});
    expect("decisions" in res.document).toBe(false);
  });

  it("normalizes legacy v2.0.0 ledger containing decisions map to canonical v2.1.0 on read", async () => {
    const legacyPayload = JSON.stringify({
      schemaVersion: "2.0.0",
      workspaceId: "ws-7a2",
      updatedAt: "2026-10-01T00:00:00.000Z",
      decisions: {
        "DEC-LEGACY": {
          decisionId: "DEC-LEGACY",
          topicSlug: "legacy_topic",
          questionPrompt: "Keep legacy?",
          conceptTags: ["migration"],
          selectedOptionKey: "upgrade",
          selectionRationale: "Upgrade cleanly",
          runnerUpOptionKey: null,
          evaluatedAlternatives: [],
          status: "APPROVED_DIRECT",
          lifecycleStatus: "IN",
          impactTier: "CORE_ARCHITECTURAL",
          isLoadBearing: true,
          dependsOn: [],
          dependedBy: [],
          affectedSections: [],
        },
      },
      edges: [],
      nogoods: [],
    });

    const { db } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: false }],
      files: [
        {
          id: "ledger-1",
          userId: "user-7a2",
          workspaceId: "ws-7a2",
          parentFolderId: null,
          title: "decisions.ledger.json",
          content: legacyPayload,
          isFolder: false,
          isEncrypted: false,
          isAiExcluded: false,
          artifactRole: "decision_ledger",
          etag: "etag-v200",
          version: 3,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const provider = makeProvider(db);
    const res = await provider.readDecisionLedger();

    expect(res.version).toBe(3);
    expect(res.etag).toBe("etag-v200");
    expect(res.document.schemaVersion).toBe("2.1.0");
    expect("decisions" in res.document).toBe(false);
    expect(res.document.nodes["DEC-LEGACY"]?.selectedOptionKey).toBe("upgrade");
  });

  it("serializes compact single-line v2.1.0 JSON without decisions mirror on writeDecisionLedger", async () => {
    const { db, files } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: false }],
    });
    const provider = makeProvider(db);

    const docWithMirror = {
      ...makeBaseLedger(),
      decisions: { "DEC-1": makeBaseLedger().nodes["DEC-1"] },
    } as unknown as DecisionLedgerDocument;

    const result = await provider.writeDecisionLedger(docWithMirror);
    expect(result.version).toBe(1);
    expect(result.etag).toBeTruthy();

    const stored = files.find((f) => f.artifactRole === "decision_ledger");
    expect(stored?.content).toBeDefined();
    expect(stored!.content!).not.toContain("\n  ");

    const parsed = JSON.parse(stored!.content!) as Record<string, unknown>;
    expect(parsed.schemaVersion).toBe("2.1.0");
    expect("decisions" in parsed).toBe(false);
  });

  it("allows exactly one writer to succeed and throws DecisionLedgerConflictError for the second in a concurrent OCC race", async () => {
    const { db } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: false }],
    });
    const seedProvider = makeProvider(db);
    const initial = await seedProvider.writeDecisionLedger(makeBaseLedger());

    const writerA = makeProvider(db);
    const writerB = makeProvider(db);

    const docA = makeBaseLedger();
    docA.nodes["DEC-1"].selectionRationale = "Writer A update";
    const docB = makeBaseLedger();
    docB.nodes["DEC-1"].selectionRationale = "Writer B update";

    const settled = await Promise.allSettled([
      writerA.writeDecisionLedger(docA, {
        expectedVersion: initial.version,
        expectedEtag: initial.etag,
      }),
      writerB.writeDecisionLedger(docB, {
        expectedVersion: initial.version,
        expectedEtag: initial.etag,
      }),
    ]);

    const fulfilled = settled.filter(
      (r): r is PromiseFulfilledResult<{ etag: string; version: number }> => r.status === "fulfilled"
    );
    const rejected = settled.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected"
    );

    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0].value.version).toBe(2);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(DecisionLedgerConflictError);
    expect(rejected[0].reason).toMatchObject({
      status: 409,
      code: "DECISION_LEDGER_CONFLICT",
    });
  });

  it("fails closed with VaultAIAccessDeniedError when writing plaintext ledger in an encrypted workspace", async () => {
    const { db, files } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: true }],
    });
    const provider = makeProvider(db);

    await expect(provider.writeDecisionLedger(makeBaseLedger())).rejects.toThrow(
      VaultAIAccessDeniedError
    );
    expect(files).toHaveLength(0);
  });

  it("throws DecisionLedgerConflictError when expectedVersion/expectedEtag are non-empty for absent ledger or on 23505 collision", async () => {
    const { db } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: false }],
    });
    const provider = makeProvider(db);

    await expect(
      provider.writeDecisionLedger(makeBaseLedger(), { expectedVersion: 2 })
    ).rejects.toThrow(DecisionLedgerConflictError);

    await expect(
      provider.writeDecisionLedger(makeBaseLedger(), { expectedEtag: "stale-etag" })
    ).rejects.toThrow(DecisionLedgerConflictError);

    const { db: collidingDb } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: false }],
      simulateInsertUniqueViolation: true,
    });
    await expect(
      makeProvider(collidingDb).writeDecisionLedger(makeBaseLedger())
    ).rejects.toThrow(DecisionLedgerConflictError);
  });
});

describe("SRS-02 §6.3: vault_ref:// 2,400-Char Dereference, Buffer Zeroing & Redaction", () => {
  it("stores encrypted section in EphemeralVaultMemoryMap, dereferences <= 2400 chars for prompts, and zeroes buffers on scope exit", async () => {
    const longBody = "S".repeat(3100);
    const encryptedDoc = `# Secret Spec\n${longBody}`;
    const fileId = "enc-file-1";

    const { db } = createInMemoryWorkspaceDb({
      workspaces: [{ id: "ws-7a2", userId: "user-7a2", isEncrypted: true }],
      profiles: [{ userId: "user-7a2", allowAIOnEncryptedFiles: true }],
      files: [
        {
          id: fileId,
          userId: "user-7a2",
          workspaceId: "ws-7a2",
          parentFolderId: null,
          title: "secret.md",
          content: "ciphertext-blob",
          isFolder: false,
          isEncrypted: true,
          isAiExcluded: false,
          artifactRole: "document",
          etag: "etag-enc",
          version: 1,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const provider = makeProvider(db, {
      ephemeralVaultPayloads: { [fileId]: encryptedDoc },
    });

    let capturedRef = "";
    await runWithEphemeralVaultScope(async () => {
      const section = await provider.readSectionByHeading(
        fileId,
        "secret-spec"
      );
      expect(section.isVaultRef).toBe(true);
      expect(section.contentOrVaultRef).toBe(`vault_ref://${fileId}#secret-spec`);
      expect(section.ownBodyHash).toMatch(/^[a-f0-9]{32}$/);
      capturedRef = section.contentOrVaultRef;

      const promptSlice = resolveVaultRefJustInTime(capturedRef, { maxChars: 2400 });
      expect(promptSlice.length).toBe(2400);

      const fullMergeContent = resolveVaultRefJustInTime(capturedRef);
      expect(fullMergeContent).toBe(encryptedDoc);
    });

    // Outside scope, memory is zeroed and pointer cannot be resolved
    expect(() => resolveVaultRefJustInTime(capturedRef)).toThrow(
      EphemeralVaultResolutionError
    );
  });

  it("redacts active ephemeral vault plaintexts (>= 4 chars, raw & JSON-escaped) while preserving vault_ref:// pointers", async () => {
    await runWithEphemeralVaultScope(async () => {
      const ref = storeEphemeralVaultSection(
        "enc-2",
        "keys",
        'TopSecretVaultToken\nLine2 "quoted"'
      );
      storeEphemeralVaultSection("enc-3", "tiny", "abc"); // < 4 chars: ignored

      const rawInput = `Decision uses ${ref} because TopSecretVaultToken\\nLine2 \\"quoted\\" and abc.`;
      const redacted = redactVaultPlaintextsForState(rawInput);

      expect(redacted).toContain(ref);
      expect(redacted).not.toContain("TopSecretVaultToken");
      expect(redacted).toContain("[REDACTED_VAULT_CONTEXT]");
      expect(redacted).toContain("abc");
    });
  });
});
