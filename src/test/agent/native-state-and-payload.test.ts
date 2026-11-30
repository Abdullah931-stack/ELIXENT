/**
 * Test Suite: Native 29-Channel AgentGraphState, Stream Payload Contract & AES-256-GCM Checkpoint Serializer (Phase 3)
 *
 * Verifies:
 * 1. `createInitialAgentGraphState` (all 29 canonical channels & defensive copy isolation),
 *    `applyStateDelta` (`resetSearchLoopCount`, `reduceScoredDecisions`, `clearInvalidationMap`,
 *    `replaceMasterLedger`, `reduceMessages`, and all 11 Wave 3.1/3.2 channels), and `state.ts` re-exports
 * 2. `AgentStreamRequestPayloadSchema` & `parseAgentStreamPayload` (`workspaceId`/`projectId` normalization,
 *    defaults, strict mode rejection, and bounded record key guards)
 * 3. `encryptAgentGraphState` / `decryptAgentGraphState` / `assertNoVaultPlaintextLeak` /
 *    `isEncryptedCheckpointEnvelope` (AES-256-GCM, HKDF, tampering, active ephemeral vault leak guard, prod key enforcement)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createInitialAgentGraphState,
  applyStateDelta,
  MAX_REVALIDATION_WAVES,
  type AgentGraphState,
  type AssumptionItem,
  type ClarifyingQuestionBatch,
  type PendingHashRefresh,
  type ScoredDecisionCandidate,
  type ScoredDecisionCandidateV2Extensions,
  type SearchLoopOrigin,
  type SectionInvalidationTarget,
} from "@/core/agent/state";
import type { ScopedSemanticNogood } from "@/core/agent/atms/dag";
import {
  reduceMessages,
  type AgentConversationMessage,
} from "@/core/agent/reducers";
import {
  parseAgentStreamPayload,
  MAX_RECORD_KEYS,
} from "@/core/agent/stream-payload";
import {
  encryptAgentGraphState,
  decryptAgentGraphState,
  assertNoVaultPlaintextLeak,
  isEncryptedCheckpointEnvelope,
  CheckpointVaultLeakError,
  type EncryptedCheckpointEnvelope,
} from "@/core/agent/checkpoint-serializer";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
  zeroOutEphemeralVaultMemory,
} from "@/lib/vault/ephemeral-memory-map";

describe("1. Native 29-Channel AgentGraphState & applyStateDelta (state.ts / reducers.ts)", () => {
  it("constructs all 29 canonical channels with isolated, JSON-serializable defaults and defensive override copies", () => {
    const stateA = createInitialAgentGraphState();
    const stateB = createInitialAgentGraphState();

    const expectedChannels = [
      "messages",
      "user_request",
      "classified_intent",
      "search_report",
      "local_inspection_state",
      "assumptions",
      "governing_constraints",
      "scored_decisions",
      "master_ledger",
      "ledger_edges",
      "project_taxonomy",
      "unresolved_ledger",
      "invalidation_map",
      "pending_file_actions",
      "question_queue",
      "clarification_answers",
      "budget_tracking",
      "search_loop_count",
      "cutoff_surviving_ids",
      "stale_regeneration_queue",
      "regenerated_decision_ids",
      "deferredStaleDecisionIds",
      "revalidation_wave_depth",
      "searchLoopOrigin",
      "bypassRelationalLinkingForStaleChild",
      "prose_ref_sync_targets",
      "nogoods",
      "pending_nogood_mutations",
      "pendingHashRefreshes",
    ].sort();

    expect(Object.keys(stateA).sort()).toEqual(expectedChannels);
    expect(stateA.user_request.permissionMode).toBe("safe");
    expect(stateA.user_request.selectedSystem2ModelId).toBe(
      "google/gemini-3.8-flash",
    );
    expect(stateA.cutoff_surviving_ids).toEqual([]);
    expect(stateA.stale_regeneration_queue).toEqual([]);
    expect(stateA.regenerated_decision_ids).toEqual([]);
    expect(stateA.deferredStaleDecisionIds).toEqual([]);
    expect(stateA.revalidation_wave_depth).toBe(0);
    expect(stateA.searchLoopOrigin).toBeNull();
    expect(stateA.bypassRelationalLinkingForStaleChild).toBe(false);
    expect(stateA.prose_ref_sync_targets).toEqual([]);
    expect(stateA.nogoods).toEqual([]);
    expect(stateA.pending_nogood_mutations).toEqual([]);
    expect(stateA.pendingHashRefreshes).toEqual([]);

    // Mutating instance A must not bleed into instance B
    stateA.messages.push({
      id: "m1",
      role: "user",
      content: "hello",
      createdAt: "2026-11-20T00:00:00.000Z",
    });
    stateA.cutoff_surviving_ids.push("dec_surv");
    expect(stateB.messages).toEqual([]);
    expect(stateB.cutoff_surviving_ids).toEqual([]);
    expect(JSON.parse(JSON.stringify(stateA))).toEqual(stateA);

    // Defensive shallow copies isolate caller-provided override arrays
    const inputSurviving = ["dec_1"];
    const inputQueue = ["dec_stale_1"];
    const overridden = createInitialAgentGraphState({
      cutoff_surviving_ids: inputSurviving,
      stale_regeneration_queue: inputQueue,
    });
    inputSurviving.push("mutated_external");
    inputQueue.push("mutated_external");
    expect(overridden.cutoff_surviving_ids).toEqual(["dec_1"]);
    expect(overridden.stale_regeneration_queue).toEqual(["dec_stale_1"]);
  });

  it("merges messages by id in insertion order and replaces existing ids in place without mutating inputs", () => {
    const m1: AgentConversationMessage = {
      id: "msg-1",
      role: "user",
      content: "Original prompt",
      createdAt: "2026-11-20T00:00:00.000Z",
    };
    const m2: AgentConversationMessage = {
      id: "msg-2",
      role: "assistant",
      content: "Draft reply",
      createdAt: "2026-11-20T00:00:01.000Z",
    };
    const m1Updated: AgentConversationMessage = {
      id: "msg-1",
      role: "user",
      content: "Updated prompt",
      createdAt: "2026-11-20T00:00:02.000Z",
    };
    const m3: AgentConversationMessage = {
      id: "msg-3",
      role: "tool",
      content: "{}",
      toolCallId: "tc-1",
      toolName: "searchDecisionLedger",
      createdAt: "2026-11-20T00:00:03.000Z",
    };

    const current = Object.freeze([m1, m2]);
    const update = Object.freeze([m1Updated, m3]);

    const merged = reduceMessages(current, update);
    expect(merged.map((m) => [m.id, m.content])).toEqual([
      ["msg-1", "Updated prompt"],
      ["msg-2", "Draft reply"],
      ["msg-3", "{}"],
    ]);
    expect(current[0].content).toBe("Original prompt");
  });

  it("preserves first-class channels (scored_decisions, clarification_answers, ledger_edges, pending_file_actions) across deltas", () => {
    const base = createInitialAgentGraphState();
    const next = applyStateDelta(base, {
      classified_intent: "ARCHITECTURAL_MODIFICATION",
      scored_decisions: [{ decisionId: "dec-1", status: "APPROVED_DIRECT" }],
      clarification_answers: { q1: "opt_a" },
      ledger_edges: [
        {
          edgeId: "e1",
          sourceDecisionId: "dec-2",
          targetDecisionId: "dec-1",
          relation: "DEPENDS_ON",
        },
      ],
      pending_file_actions: [
        {
          actionId: "act-1",
          type: "DELETE_FILE",
          relativePath: "docs/legacy.md",
          fileId: "file-9",
          rationale: "Superseded specification",
          approved: false,
        },
      ],
      budget_tracking: { reservedMicro: "5000", spentMicro: "1200" },
      search_loop_count: 1,
    });

    expect(next.classified_intent).toBe("ARCHITECTURAL_MODIFICATION");
    expect(next.scored_decisions).toEqual([
      { decisionId: "dec-1", status: "APPROVED_DIRECT" },
    ]);
    expect(next.clarification_answers).toEqual({ q1: "opt_a" });
    expect(next.ledger_edges).toHaveLength(1);
    expect(next.pending_file_actions).toHaveLength(1);
    expect(next.budget_tracking).toEqual({
      reservedMicro: "5000",
      spentMicro: "1200",
    });
    expect(next.search_loop_count).toBe(1);
  });

  it("supports merging, explicit clearing, and clear-and-replace semantics on invalidation_map", () => {
    const seeded = createInitialAgentGraphState({
      invalidation_map: {
        "dec-1": [{ fileId: "f1", headingSlug: "h1" }],
      },
    });

    // Normal delta merges new entries with existing
    const merged = applyStateDelta(seeded, {
      invalidation_map: {
        "dec-1": [
          { fileId: "f1", headingSlug: "h1" }, // duplicate
          { fileId: "f1", headingSlug: "h2" },
        ],
        "dec-2": [{ fileId: "f2", headingSlug: "intro" }],
      },
    });
    expect(merged.invalidation_map).toEqual({
      "dec-1": [
        { fileId: "f1", headingSlug: "h1" },
        { fileId: "f1", headingSlug: "h2" },
      ],
      "dec-2": [{ fileId: "f2", headingSlug: "intro" }],
    });

    // clearInvalidationMap: true without new map clears completely
    const cleared = applyStateDelta(merged, { clearInvalidationMap: true });
    expect(cleared.invalidation_map).toEqual({});

    // clearInvalidationMap: true WITH new map discards prior entries and deduplicates replacement
    const replaced = applyStateDelta(merged, {
      clearInvalidationMap: true,
      invalidation_map: {
        "dec-fresh": [
          { fileId: "f9", headingSlug: "sec" },
          { fileId: "f9", headingSlug: "sec" },
        ],
      },
    });
    expect(replaced.invalidation_map).toEqual({
      "dec-fresh": [{ fileId: "f9", headingSlug: "sec" }],
    });
  });

  it("evicts omitted master_ledger keys when replaceMasterLedger is true while still stripping system-reserved sentinels", () => {
    const makeNode = (decisionId: string) => ({
      decisionId,
      topicSlug: `topic_${decisionId}`,
      questionPrompt: `Prompt ${decisionId}`,
      conceptTags: ["system_architecture"],
      selectedOptionKey: "opt_a",
      selectionRationale: "Rationale",
      runnerUpOptionKey: null,
      evaluatedAlternatives: [],
      status: "APPROVED_DIRECT" as const,
      lifecycleStatus: "IN" as const,
      impactTier: "CORE_ARCHITECTURAL" as const,
      isLoadBearing: true,
      dependsOn: [],
      dependedBy: [],
      affectedSections: [],
    });

    const seeded = createInitialAgentGraphState({
      master_ledger: {
        dec_keep: makeNode("dec_keep"),
        dec_evict: makeNode("dec_evict"),
      },
    });

    // Without replaceMasterLedger, additive merge preserves existing entries
    const merged = applyStateDelta(seeded, {
      master_ledger: { dec_new: makeNode("dec_new") },
    });
    expect(Object.keys(merged.master_ledger).sort()).toEqual([
      "dec_evict",
      "dec_keep",
      "dec_new",
    ]);

    // With replaceMasterLedger: true, evicted entries are removed and sentinels remain filtered
    const replaced = applyStateDelta(merged, {
      master_ledger: {
        dec_keep: makeNode("dec_keep"),
        __PROJECT_TAXONOMY__: makeNode("__PROJECT_TAXONOMY__"),
      },
      replaceMasterLedger: true,
    });
    expect(Object.keys(replaced.master_ledger)).toEqual(["dec_keep"]);

    // With replaceMasterLedger: true and omitted master_ledger, resets to empty {}
    const emptied = applyStateDelta(replaced, { replaceMasterLedger: true });
    expect(emptied.master_ledger).toEqual({});
  });

  it("resets search_loop_count when resetSearchLoopCount is true (clamped [0, 3]) instead of accumulating", () => {
    const seeded = createInitialAgentGraphState({ search_loop_count: 3 });

    // Omitting resetSearchLoopCount stays additive (and clamped at MAX_SEARCH_LOOPS)
    expect(applyStateDelta(seeded, { search_loop_count: 1 }).search_loop_count).toBe(3);

    // resetSearchLoopCount: true with omitted search_loop_count resets to 0
    expect(
      applyStateDelta(seeded, { resetSearchLoopCount: true }).search_loop_count,
    ).toBe(0);

    // resetSearchLoopCount: true with explicit value sets & clamps within [0, 3]
    expect(
      applyStateDelta(seeded, {
        resetSearchLoopCount: true,
        search_loop_count: 2,
      }).search_loop_count,
    ).toBe(2);
    expect(
      applyStateDelta(seeded, {
        resetSearchLoopCount: true,
        search_loop_count: -4,
      }).search_loop_count,
    ).toBe(0);
    expect(
      applyStateDelta(seeded, {
        resetSearchLoopCount: true,
        search_loop_count: 9,
      }).search_loop_count,
    ).toBe(3);
  });

  it("upserts scored_decisions via reduceScoredDecisions and reduces all 11 Wave 3.2 channels with explicit-clear boundaries", () => {
    const nogoodA: ScopedSemanticNogood = {
      nogoodId: "ng-a",
      conflictingAssignments: [
        { decisionId: "dec-1", optionKey: "opt-a" },
        { decisionId: "dec-2", optionKey: "opt-b" },
      ],
      conflictPrinciple: "Mutually exclusive storage policies",
      conceptTags: ["data_modeling_storage_and_persistence"],
      status: "ACTIVE",
      source: "VERIFIED_RELATIONAL_CONFLICT",
      confidence: 0.94,
      rationale: "Conflict verified",
      createdAt: "2026-11-30T12:00:00.000Z",
    };

    const hashRefresh: PendingHashRefresh = {
      decisionId: "dec-1",
      fileId: "arch.md",
      headingSlug: "storage",
      previousOwnBodyHash: "11111111111111111111111111111111",
      updatedOwnBodyHash: "22222222222222222222222222222222",
    };

    const proseTarget: SectionInvalidationTarget = {
      fileId: "arch.md",
      headingSlug: "summary",
      proseRefSyncOnly: true,
    };

    const v2Extension: ScoredDecisionCandidateV2Extensions = {
      reopenedFromDecisionId: "dec-legacy",
      predictionSetOut: ["opt-a", "opt-b"],
      predictionSetIn: ["opt-a"],
      evaluatedByModelId: "google/gemini-3.8-flash",
      conformalRiskTier: "STRICT_05",
    };

    const candidate1: ScoredDecisionCandidate = {
      decisionId: "dec-1",
      status: "UNRESOLVED",
      selectedOptionKey: null,
      ...v2Extension,
    };

    const assumptionV2: AssumptionItem = {
      assumptionId: "asm-v2",
      statement: "Revalidate stale child under updated parent",
      conceptTags: ["system_architecture_and_design"],
      affectedSections: [{ fileId: "arch.md", headingSlug: "storage" }],
      dependsOn: ["dec-parent"],
      candidateDecisionIds: ["dec-1"],
      neutralOptions: [
        { optionKey: "opt-a", neutralSummary: "Option A", technicalConstraints: ["ACID"] },
        { optionKey: "opt-b", neutralSummary: "Option B", technicalConstraints: ["Eventual"] },
      ],
      constrainedByPrior: false,
      revalidationOrigin: "ATMS_STALE_RESCORE",
      reopenedFromDecisionId: "dec-legacy",
    };

    const loopOrigin: SearchLoopOrigin = "G05_VACUUM";
    const questionBatch: ClarifyingQuestionBatch = {
      questions: [
        {
          questionId: "q-1",
          topicSlug: "storage",
          questionPrompt: "Confirm storage option?",
          options: [
            { optionKey: "opt-a", neutralSummary: "A", rationaleAndPremises: "RA" },
            { optionKey: "opt-b", neutralSummary: "B", rationaleAndPremises: "RB" },
          ],
          primaryOptionKeys: ["opt-a", "opt-b"],
          isOverridePrompt: true,
        },
      ],
    };

    expect(MAX_REVALIDATION_WAVES).toBe(4);

    // Step 1: Populate all 11 new channels + scored_decisions + V2 AssumptionItem + proseRefSyncOnly invalidation_map
    const step1 = applyStateDelta(createInitialAgentGraphState(), {
      assumptions: [assumptionV2],
      scored_decisions: [candidate1, { decisionId: "dec-2", status: "APPROVED_DIRECT" }],
      invalidation_map: { "dec-1": [proseTarget] },
      question_queue: questionBatch,
      cutoff_surviving_ids: ["dec-surv-1"],
      stale_regeneration_queue: ["dec-stale-1"],
      regenerated_decision_ids: ["dec-regen-1"],
      deferredStaleDecisionIds: ["dec-def-1"],
      revalidation_wave_depth: 7, // clamped to MAX_REVALIDATION_WAVES (4)
      searchLoopOrigin: loopOrigin,
      bypassRelationalLinkingForStaleChild: true,
      prose_ref_sync_targets: [proseTarget],
      nogoods: [nogoodA],
      pending_nogood_mutations: [nogoodA],
      pendingHashRefreshes: [hashRefresh],
    });

    expect(step1.revalidation_wave_depth).toBe(4);
    expect(step1.searchLoopOrigin).toBe("G05_VACUUM");
    expect(step1.bypassRelationalLinkingForStaleChild).toBe(true);
    expect(step1.assumptions[0].revalidationOrigin).toBe("ATMS_STALE_RESCORE");
    expect(step1.invalidation_map["dec-1"][0].proseRefSyncOnly).toBe(true);
    expect(step1.question_queue).toEqual(questionBatch);

    // Step 2: Upsert dec-1 in place without wiping dec-2, and merge new set IDs
    const step2 = applyStateDelta(step1, {
      scored_decisions: [
        {
          decisionId: "dec-1",
          status: "APPROVED_DIRECT",
          selectedOptionKey: "opt-a",
          evaluatedByModelId: "google/gemini-4-argon",
        },
        { decisionId: "dec-3", status: "APPROVED_CONSERVATIVE" },
      ],
      cutoff_surviving_ids: ["dec-surv-1", "dec-surv-2"],
      revalidation_wave_depth: -2, // clamped to 0
    });

    expect(step2.scored_decisions.map((c) => c.decisionId)).toEqual([
      "dec-1",
      "dec-2",
      "dec-3",
    ]);
    expect(step2.scored_decisions[0].status).toBe("APPROVED_DIRECT");
    expect(step2.cutoff_surviving_ids).toEqual(["dec-surv-1", "dec-surv-2"]);
    expect(step2.revalidation_wave_depth).toBe(0);
    // Omitted channels retain prior state intact
    expect(step2.pendingHashRefreshes).toEqual([hashRefresh]);
    expect(step2.nogoods).toEqual([nogoodA]);

    // Step 3: Explicit-clear [] resets cycle-boundary queues & sets
    const step3 = applyStateDelta(step2, {
      cutoff_surviving_ids: [],
      stale_regeneration_queue: [],
      regenerated_decision_ids: [],
      deferredStaleDecisionIds: [],
      prose_ref_sync_targets: [],
      nogoods: [],
      pending_nogood_mutations: [],
      pendingHashRefreshes: [],
      searchLoopOrigin: null,
      bypassRelationalLinkingForStaleChild: false,
    });

    expect(step3.cutoff_surviving_ids).toEqual([]);
    expect(step3.stale_regeneration_queue).toEqual([]);
    expect(step3.regenerated_decision_ids).toEqual([]);
    expect(step3.deferredStaleDecisionIds).toEqual([]);
    expect(step3.prose_ref_sync_targets).toEqual([]);
    expect(step3.nogoods).toEqual([]);
    expect(step3.pending_nogood_mutations).toEqual([]);
    expect(step3.pendingHashRefreshes).toEqual([]);
    expect(step3.searchLoopOrigin).toBeNull();
    expect(step3.bypassRelationalLinkingForStaleChild).toBe(false);
  });
});

describe("2. AgentStreamRequestPayload Contract & Normalization (stream-payload.ts)", () => {
  it.each([
    {
      name: "workspaceId provided directly",
      input: { threadId: "th-1", workspaceId: "ws-primary", targetFileIds: [] },
      expectedWorkspaceId: "ws-primary",
    },
    {
      name: "legacy projectId alias normalized to workspaceId",
      input: { threadId: "th-1", projectId: "proj-legacy", targetFileIds: [] },
      expectedWorkspaceId: "proj-legacy",
    },
    {
      name: "both workspaceId and projectId provided prefers workspaceId",
      input: {
        threadId: "th-1",
        workspaceId: "ws-canonical",
        projectId: "proj-legacy",
        targetFileIds: ["f-1"],
      },
      expectedWorkspaceId: "ws-canonical",
    },
  ])(
    "normalizes workspaceId when $name and applies defaults",
    ({ input, expectedWorkspaceId }) => {
      const parsed = parseAgentStreamPayload(input);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.workspaceId).toBe(expectedWorkspaceId);
        expect(parsed.data.permissionMode).toBe("safe");
        expect(parsed.data.selectedSystem2ModelId).toBe(
          "google/gemini-3.8-flash",
        );
      }
    },
  );

  it("preserves explicit turnId, permissionMode, and selectedSystem2ModelId", () => {
    const parsed = parseAgentStreamPayload({
      threadId: "th-2",
      workspaceId: "ws-2",
      turnId: "turn-abc",
      permissionMode: "full_auto",
      selectedSystem2ModelId: "google/gemini-4-argon",
      targetFileIds: ["doc-1"],
      prompt: "Refactor architecture",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.turnId).toBe("turn-abc");
      expect(parsed.data.permissionMode).toBe("full_auto");
      expect(parsed.data.selectedSystem2ModelId).toBe("google/gemini-4-argon");
    }
  });

  it.each([
    {
      name: "neither workspaceId nor projectId is provided",
      payload: { threadId: "th-1", targetFileIds: [] },
      expectedIssueMessage: /Either workspaceId or projectId must be provided/,
    },
    {
      name: "unknown extra property violates .strict() contract",
      payload: {
        threadId: "th-1",
        workspaceId: "ws-1",
        targetFileIds: [],
        injectedAdminFlag: true,
      },
      expectedIssueMessage: /Unrecognized key/i,
    },
    {
      name: "invalid permissionMode enum value",
      payload: {
        threadId: "th-1",
        workspaceId: "ws-1",
        targetFileIds: [],
        permissionMode: "yolo_mode",
      },
      expectedIssueMessage: /safe|semi_auto|full_auto/i,
    },
    {
      name: "ephemeralVaultPayloads exceeds MAX_RECORD_KEYS",
      payload: {
        threadId: "th-1",
        workspaceId: "ws-1",
        targetFileIds: [],
        ephemeralVaultPayloads: Object.fromEntries(
          Array.from({ length: MAX_RECORD_KEYS + 1 }, (_, i) => [
            `file-${i}`,
            "content",
          ]),
        ),
      },
      expectedIssueMessage: /ephemeralVaultPayloads cannot exceed/,
    },
    {
      name: "liveDocumentSnapshots exceeds MAX_RECORD_KEYS",
      payload: {
        threadId: "th-1",
        workspaceId: "ws-1",
        targetFileIds: [],
        liveDocumentSnapshots: Object.fromEntries(
          Array.from({ length: MAX_RECORD_KEYS + 1 }, (_, i) => [
            `doc-${i}`,
            "snapshot",
          ]),
        ),
      },
      expectedIssueMessage: /liveDocumentSnapshots cannot exceed/,
    },
  ])("rejects payload when $name", ({ payload, expectedIssueMessage }) => {
    const result = parseAgentStreamPayload(payload);
    expect(result.success).toBe(false);
    if (!result.success) {
      const combinedMessages = result.error.issues
        .map((i) => i.message)
        .join(" | ");
      expect(combinedMessages).toMatch(expectedIssueMessage);
    }
  });
});

describe("3. AES-256-GCM Checkpoint Serializer & Zero-Knowledge Vault Guard (checkpoint-serializer.ts)", () => {
  const TEST_SECRET = "wave3-1-native-checkpoint-secret-key!!";

  it("encrypts and decrypts a full 18-channel AgentGraphState with unique random IVs and zero plaintext exposure", () => {
    const state: AgentGraphState = createInitialAgentGraphState({
      classified_intent: "NEW_DOC_DRAFTING",
      messages: [
        {
          id: "msg-1",
          role: "user",
          content: "Draft zero-knowledge vault protocol specification",
          createdAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      budget_tracking: { reservedMicro: "9007199254740993", spentMicro: "420" },
    });

    const blob1 = encryptAgentGraphState(state, { secretKey: TEST_SECRET });
    const blob2 = encryptAgentGraphState(state, { secretKey: TEST_SECRET });

    expect(Buffer.isBuffer(blob1)).toBe(true);
    expect(blob1.toString("utf-8")).not.toContain(
      "Draft zero-knowledge vault protocol specification",
    );

    const env1 = JSON.parse(blob1.toString("utf-8")) as EncryptedCheckpointEnvelope;
    const env2 = JSON.parse(blob2.toString("utf-8")) as EncryptedCheckpointEnvelope;

    expect(isEncryptedCheckpointEnvelope(env1)).toBe(true);
    expect(env1.alg).toBe("AES-256-GCM");
    expect(env1.innerType).toBe("agent_graph_state");
    expect(Buffer.from(env1.iv, "base64")).toHaveLength(12);
    expect(Buffer.from(env1.tag, "base64")).toHaveLength(16);
    expect(env1.iv).not.toBe(env2.iv);
    expect(env1.ct).not.toBe(env2.ct);

    const restored = decryptAgentGraphState(blob1, { secretKey: TEST_SECRET });
    expect(restored).toEqual(state);
  });

  it.each([
    {
      name: "ciphertext bit-flip",
      tamper: (env: EncryptedCheckpointEnvelope) => {
        const buf = Buffer.from(env.ct, "base64");
        buf[0] ^= 0xff;
        return { ...env, ct: buf.toString("base64") };
      },
      decryptOptions: { secretKey: TEST_SECRET },
    },
    {
      name: "GCM authentication tag bit-flip",
      tamper: (env: EncryptedCheckpointEnvelope) => {
        const buf = Buffer.from(env.tag, "base64");
        buf[0] ^= 0xff;
        return { ...env, tag: buf.toString("base64") };
      },
      decryptOptions: { secretKey: TEST_SECRET },
    },
    {
      name: "IV bit-flip",
      tamper: (env: EncryptedCheckpointEnvelope) => {
        const buf = Buffer.from(env.iv, "base64");
        buf[0] ^= 0xff;
        return { ...env, iv: buf.toString("base64") };
      },
      decryptOptions: { secretKey: TEST_SECRET },
    },
    {
      name: "AAD innerType modification",
      tamper: (env: EncryptedCheckpointEnvelope) => ({
        ...env,
        innerType: "forged_inner_type",
      }),
      decryptOptions: { secretKey: TEST_SECRET },
    },
    {
      name: "mismatched master secretKey",
      tamper: (env: EncryptedCheckpointEnvelope) => env,
      decryptOptions: { secretKey: "different-master-secret-key-32bytes!!" },
    },
    {
      name: "mismatched HKDF info string",
      tamper: (env: EncryptedCheckpointEnvelope) => env,
      decryptOptions: {
        secretKey: TEST_SECRET,
        hkdfInfo: "elixent:v2:different-info",
      },
    },
  ])("rejects decryption on $name", ({ tamper, decryptOptions }) => {
    const blob = encryptAgentGraphState(createInitialAgentGraphState(), {
      secretKey: TEST_SECRET,
    });
    const env = JSON.parse(blob.toString("utf-8")) as EncryptedCheckpointEnvelope;
    const tamperedBlob = Buffer.from(JSON.stringify(tamper(env)), "utf-8");

    expect(() =>
      decryptAgentGraphState(tamperedBlob, decryptOptions),
    ).toThrow();
  });

  it("rejects non-envelope JSON blobs in decryptAgentGraphState", () => {
    const plainBlob = Buffer.from(JSON.stringify({ plain: true }), "utf-8");
    expect(() =>
      decryptAgentGraphState(plainBlob, { secretKey: TEST_SECRET }),
    ).toThrow(/Invalid encrypted checkpoint envelope format/);
  });

  describe("Zero-Knowledge Active Ephemeral Vault Plaintext Leak Guard", () => {
    it("blocks raw, whitespace-trimmed, and JSON-escaped active vault plaintexts while permitting vault_ref:// pointers and short strings", async () => {
      await runWithEphemeralVaultScope(async () => {
        const ptr = storeEphemeralVaultSection(
          "doc-zk",
          "sec-1",
          "CONFIDENTIAL_MERGER_VALUATION_8842",
        );
        storeEphemeralVaultSection("doc-ws", "sec-2", "   TRIMMED_SECRET_TOKEN   ");
        storeEphemeralVaultSection(
          "doc-esc",
          "sec-3",
          'ESCAPED_"QUOTED"_\\PATH_SECRET',
        );
        storeEphemeralVaultSection("doc-short", "sec-4", "xyz");

        // Safe pointer-only + short string state encrypts cleanly
        const safeState = createInitialAgentGraphState({
          messages: [
            {
              id: "m-safe",
              role: "user",
              content: `Analyze ${ptr} with xyz prefix`,
              createdAt: "2026-11-20T00:00:00.000Z",
            },
          ],
        });
        const safeBlob = encryptAgentGraphState(safeState, {
          secretKey: TEST_SECRET,
        });
        expect(
          decryptAgentGraphState(safeBlob, { secretKey: TEST_SECRET }).messages[0]
            .content,
        ).toContain(ptr);

        // Raw secret leak throws CheckpointVaultLeakError with canonical error code
        const leakyRaw = createInitialAgentGraphState({
          messages: [
            {
              id: "m-raw",
              role: "assistant",
              content: "Summary: CONFIDENTIAL_MERGER_VALUATION_8842",
              createdAt: "2026-11-20T00:00:00.000Z",
            },
          ],
        });
        try {
          encryptAgentGraphState(leakyRaw, { secretKey: TEST_SECRET });
          expect.fail("Expected CheckpointVaultLeakError");
        } catch (err) {
          expect(err).toBeInstanceOf(CheckpointVaultLeakError);
          expect((err as CheckpointVaultLeakError).code).toBe(
            "VAULT_PLAINTEXT_LEAK_DETECTED",
          );
        }

        // Trimmed leak throws
        expect(() =>
          assertNoVaultPlaintextLeak('{"note":"TRIMMED_SECRET_TOKEN"}'),
        ).toThrow(CheckpointVaultLeakError);

        // JSON-escaped leak throws
        const leakyEscaped = createInitialAgentGraphState({
          messages: [
            {
              id: "m-esc",
              role: "assistant",
              content: 'ESCAPED_"QUOTED"_\\PATH_SECRET',
              createdAt: "2026-11-20T00:00:00.000Z",
            },
          ],
        });
        expect(() =>
          encryptAgentGraphState(leakyEscaped, { secretKey: TEST_SECRET }),
        ).toThrow(CheckpointVaultLeakError);

        // After explicit zero-out, encryption succeeds cleanly
        zeroOutEphemeralVaultMemory();
        expect(() =>
          encryptAgentGraphState(leakyRaw, { secretKey: TEST_SECRET }),
        ).not.toThrow();
      });
    });
  });

  describe("Production Key Configuration Enforcement", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
      process.env = { ...originalEnv };
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it("throws a security violation in production when no checkpoint secret is configured", () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.CHECKPOINT_ENCRYPTION_KEY;
      delete process.env.AUTH_SECRET;
      delete process.env.NEXTAUTH_SECRET;

      expect(() =>
        encryptAgentGraphState(createInitialAgentGraphState()),
      ).toThrow(/Missing checkpoint encryption key in production environment/);
    });

    it("derives key from CHECKPOINT_ENCRYPTION_KEY environment variable when options.secretKey is omitted", () => {
      process.env.CHECKPOINT_ENCRYPTION_KEY = "env-derived-wave3-secret-key!";
      const state = createInitialAgentGraphState({ classified_intent: "CHAT_ONLY" });

      const blob = encryptAgentGraphState(state);
      expect(decryptAgentGraphState(blob)).toEqual(state);
    });
  });
});
