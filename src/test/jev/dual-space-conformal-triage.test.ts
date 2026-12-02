/**
 * Phase 7 Verification Suite: Dual-Space Conformal Triage, Safety Gates,
 * ScopedSemanticNogood Hard Veto, Risk-Tier Isolation & Guarded HITL Queueing (SRS-06 §5.2)
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DecisionGraphNode,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import { buildProvisionalLedgerProjection } from "@/core/agent/atms/invalidation";
import type { AgentRuntimeContext } from "@/core/agent/engine/runner";
import { hitlClarificationNode } from "@/core/agent/nodes/hitl-nodes";
import { rawJevConformalScorerNode } from "@/core/agent/nodes/jev-scoring-nodes";
import type { AgentPermissionMode } from "@/core/agent/reducers";
import type { IWorkspaceProvider } from "@/core/workspace/provider";
import {
  ClarificationQuestionItemSchema,
  QuestionQueueSchema,
  type NeutralDecisionOptionInput,
} from "@/core/agent/schemas/decision-schemas";
import { createInitialAgentGraphState } from "@/core/agent/state";
import { calibrationStore } from "@/lib/jev/calibration-store";
import {
  computeHitlPruningMetadata,
  EQUALLY_VIABLE_PREFERENCE_KEY,
  TAU_FLOOR,
  TAU_UPPER_CAP,
  triageComparativeChoice,
  triageIndependentNoul,
  type ComparativeChoiceTriageInput,
  type ConformalRiskTier,
  type NoulTriageInput,
  type Pass1QuantileConfig,
} from "@/lib/jev/conformal-classifier";

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeOptions(count: 3 | 4 = 3): NeutralDecisionOptionInput[] {
  const all: NeutralDecisionOptionInput[] = [
    {
      optionKey: "opt_a",
      neutralSummary: "Managed PostgreSQL with branch isolation",
      technicalConstraints: ["Requires SQL migrations"],
    },
    {
      optionKey: "opt_b",
      neutralSummary: "Embedded SQLite persistence engine",
      technicalConstraints: ["Single writer lock"],
    },
    {
      optionKey: "opt_c",
      neutralSummary: "Distributed key-value store",
      technicalConstraints: ["No relational joins"],
    },
    {
      optionKey: "opt_d",
      neutralSummary: "Append-only object ledger",
      technicalConstraints: ["Async secondary indexing"],
    },
  ];
  return all.slice(0, count);
}

const DEFAULT_QUANTILES: Readonly<Record<ConformalRiskTier, Pass1QuantileConfig>> = {
  STRICT_05: { qHatPlus: 0.3, qHatMinus: 0.36, tauInMin: 0.72 },
  MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
  RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.2, tauInMin: 0.86 },
};

function makeNoulInput(
  overrides: Partial<NoulTriageInput> = {},
): NoulTriageInput {
  return {
    decisionId: "dec_storage",
    options: makeOptions(3),
    optionViabilityNoul: { opt_a: 0.92, opt_b: 0.2, opt_c: 0.1 },
    comparativeChoice: { opt_a: 0.88, opt_b: 0.08, opt_c: 0.04 },
    pAbstain: 0.04,
    requiresUserPreference: 0.05,
    hasConflictingWorkspaceEvidence: 0.05,
    couplingLevel: 1.4,
    couplingConfidence: 0.92,
    rollbackCost: 1.4,
    rollbackConfidence: 0.9,
    normalizedEvidenceGrounding: 0.9,
    bodyEvidenceCount: 2,
    wContextBaseTotal: 0,
    isReopenedDecision: false,
    revalidationOrigin: "NEW_ASSUMPTION",
    alreadyRegeneratedInTurn: false,
    canTriggerSearchLoop: true,
    permissionMode: "semi_auto",
    activeNogoods: [],
    provisionalLedger: {},
    quantilesByTier: DEFAULT_QUANTILES,
    deltaEff: 0,
    crossPrimitiveJaggednessDowngraded: false,
    ...overrides,
  };
}

function makePass2Input(
  overrides: Partial<ComparativeChoiceTriageInput> = {},
): ComparativeChoiceTriageInput {
  return {
    decisionId: "dec_storage",
    evaluatedByModelId: "google/gemini-decision-1",
    wasEscalatedToTier2: false,
    conformalRiskTier: "MODERATE_10",
    candidateOptionKeys: ["opt_a", "opt_b"],
    rawChoiceProbabilities: {
      opt_a: 0.82,
      opt_b: 0.14,
      [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.04,
    },
    qHatApsCond: 0.26,
    deltaEff: 0,
    enablePass2StrictAutoApproval: false,
    activeNogoods: [],
    provisionalLedger: {},
    ...overrides,
  };
}

function makeLedgerNode(
  decisionId: string,
  selectedOptionKey: string,
  overrides: Partial<DecisionGraphNode> = {},
): DecisionGraphNode {
  return {
    decisionId,
    topicSlug: `topic_${decisionId}`,
    questionPrompt: `Decide ${decisionId}`,
    conceptTags: ["system_architecture"],
    selectedOptionKey,
    selectionRationale: `Selected ${selectedOptionKey}`,
    runnerUpOptionKey: null,
    evaluatedAlternatives: [
      {
        optionKey: selectedOptionKey,
        neutralSummary: `Summary for ${selectedOptionKey}`,
        rationaleAndPremises: `Rationale for ${selectedOptionKey}`,
      },
    ],
    status: "APPROVED_DIRECT",
    lifecycleStatus: "IN",
    impactTier: "CORE_ARCHITECTURAL",
    isLoadBearing: true,
    dependsOn: [],
    dependedBy: [],
    affectedSections: [{ fileId: "doc-arch", headingSlug: "architecture" }],
    provenance: "SYSTEM1_PRIMARY_DIRECT",
    couplingLevel: 1.6,
    rollbackCost: 1.5,
    dominanceMargin: 0.65,
    evidenceGrounding: 0.9,
    ...overrides,
  };
}

function makeActiveNogood(
  overrides: Partial<ScopedSemanticNogood> = {},
): ScopedSemanticNogood {
  return {
    nogoodId: "ng_conflict_1",
    conflictingAssignments: [
      { decisionId: "dec_replication", optionKey: "active_active" },
      { decisionId: "dec_storage", optionKey: "opt_a" },
    ],
    conflictPrinciple: "Active-active replication conflicts with opt_a",
    rationale: "Verified architectural mutual exclusion",
    conceptTags: ["system_architecture"],
    confidence: 0.95,
    source: "VERIFIED_RELATIONAL_CONFLICT",
    status: "ACTIVE",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRuntimeContext(
  userId = "user-1",
  currentStepIndex = 1,
): AgentRuntimeContext {
  return {
    userId,
    workspaceId: "ws-1",
    threadId: "thread-1",
    turnId: "turn-1",
    permissionMode: "semi_auto",
    selectedSystem2ModelId: "google/gemini-3.8-flash",
    workspaceProvider: {} as IWorkspaceProvider,
    ephemeralVaultPayloads: new Map(),
    liveDocumentSnapshots: new Map(),
    emitSseEvent: () => {},
    abortSignal: new AbortController().signal,
    currentStepIndex,
  };
}

function makeGraphState(prompt: string) {
  return createInitialAgentGraphState({
    user_request: {
      prompt,
      workspaceId: "ws-1",
      turnId: "turn-1",
      targetFileIds: [],
      permissionMode: "semi_auto",
      selectedSystem2ModelId: "google/gemini-3.8-flash",
    },
  });
}

describe("SRS-06 §5.2: Dual-Space Conformal Math, Safety Gates & Guarded HITL", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Algebraic Containment Invariance & Marginal Clamping (REQ-CONF-01)", () => {
    it("guarantees 0.30 <= tauOut <= tauIn <= 0.98 and C_in subseteq C_out across >= 10,000 PRNG + sharp-model cases", () => {
      const rand = createMulberry32(0x5eed2026);
      const modes: readonly AgentPermissionMode[] = [
        "safe",
        "semi_auto",
        "full_auto",
      ];
      const baseOptions = makeOptions(3);

      const sharpCases: Array<{
        qHatPlus: number;
        qHatMinus: number;
        tauInMin: number;
        deltaEff: number;
        mode: AgentPermissionMode;
      }> = [
        { qHatPlus: 0.01, qHatMinus: 0.99, tauInMin: 0.98, deltaEff: 0.0, mode: "full_auto" },
        { qHatPlus: 0.0, qHatMinus: 1.0, tauInMin: 0.995, deltaEff: 0.12, mode: "full_auto" },
        { qHatPlus: 0.01, qHatMinus: 0.1, tauInMin: 0.3, deltaEff: 0.0, mode: "full_auto" },
        { qHatPlus: 0.95, qHatMinus: 0.05, tauInMin: 0.3, deltaEff: 0.12, mode: "safe" },
      ];

      let checked = 0;
      const totalTarget = 10_500;

      for (let i = 0; i < totalTarget; i++) {
        const sc = i < sharpCases.length ? sharpCases[i]! : null;
        const qHatPlus = sc ? sc.qHatPlus : rand();
        const qHatMinus = sc ? sc.qHatMinus : rand();
        const tauInMin = sc ? sc.tauInMin : 0.3 + rand() * 0.7;
        const deltaEff = sc ? sc.deltaEff : rand() * 0.12;
        const permissionMode = sc
          ? sc.mode
          : modes[Math.floor(rand() * modes.length)]!;

        const tierCfg: Pass1QuantileConfig = { qHatPlus, qHatMinus, tauInMin };
        const res = triageIndependentNoul(
          makeNoulInput({
            options: baseOptions,
            optionViabilityNoul: {
              opt_a: 0.985,
              opt_b: 0.75,
              opt_c: 0.31,
            },
            quantilesByTier: {
              STRICT_05: tierCfg,
              MODERATE_10: tierCfg,
              RELAXED_20: tierCfg,
            },
            deltaEff,
            permissionMode,
          }),
        );

        expect(res.tauOut).toBeGreaterThanOrEqual(TAU_FLOOR);
        expect(res.tauOut).toBeLessThanOrEqual(TAU_UPPER_CAP);
        expect(res.tauIn).toBeGreaterThanOrEqual(res.tauOut);
        expect(res.tauIn).toBeLessThanOrEqual(TAU_UPPER_CAP);

        const outSet = new Set(res.predictionSetOut);
        for (const k of res.predictionSetIn) {
          expect(outSet.has(k)).toBe(true);
        }
        checked += 1;
      }

      expect(checked).toBeGreaterThanOrEqual(10_000);
    });

    it("clamps independent noul marginals summing > 1.0 without dividing by (1 - p_abstain)", () => {
      const res = triageIndependentNoul(
        makeNoulInput({
          optionViabilityNoul: { opt_a: 0.85, opt_b: 0.8, opt_c: 0.4 },
          pAbstain: 0.2,
        }),
      );

      expect(res.clampedProbabilities.opt_a).toBe(0.85);
      expect(res.clampedProbabilities.opt_b).toBe(0.8);
      expect(res.clampedProbabilities.opt_c).toBe(0.4);
      for (const val of Object.values(res.clampedProbabilities)) {
        expect(val).toBeLessThanOrEqual(1.0);
        expect(val).toBeGreaterThanOrEqual(0.0);
      }
    });
  });

  describe("2. Pass-2 Simplex Z Fail-Closed, Midpoint APS & Day-1 Safe Default (REQ-CONF-02)", () => {
    it.each([
      { label: "Z = 0", probs: { opt_a: 0, opt_b: 0, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0 } },
      { label: "Z = 1e-7", probs: { opt_a: 5e-8, opt_b: 5e-8, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0 } },
      { label: "Z = NaN", probs: { opt_a: Number.NaN, opt_b: 0.5, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.5 } },
      { label: "Z = 0.84", probs: { opt_a: 0.54, opt_b: 0.25, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.05 } },
      { label: "Z = 1.16", probs: { opt_a: 0.76, opt_b: 0.3, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.1 } },
    ])(
      "fails closed with SIMPLEX_NORMALIZATION_VIOLATION when $label",
      ({ probs }) => {
        const res = triageComparativeChoice(
          makePass2Input({ rawChoiceProbabilities: probs }),
        );
        expect(res.status).toBe("UNRESOLVED");
        expect(res.reason).toBe("SIMPLEX_NORMALIZATION_VIOLATION");
      },
    );

    it("preserves deterministic replay invariance for Midpoint APS (u=0.5, lambda=0, cap 1.0) and tie-breaking", () => {
      const input = makePass2Input({
        candidateOptionKeys: ["opt_b", "opt_a"],
        rawChoiceProbabilities: {
          opt_b: 0.48,
          opt_a: 0.48,
          [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.04,
        },
        qHatApsCond: 0.999,
      });

      const run1 = triageComparativeChoice(input);
      const run2 = triageComparativeChoice(input);

      expect(run1).toEqual(run2);
      // Lexicographical tie-break: opt_a < opt_b in predictionSetChoice; UNRESOLVED => selectedOptionKey === null
      expect(run1.status).toBe("UNRESOLVED");
      expect(run1.selectedOptionKey).toBeNull();
      expect(run1.predictionSetChoice).toEqual([
        "opt_a",
        "opt_b",
        EQUALLY_VIABLE_PREFERENCE_KEY,
      ]);
    });

    it("enforces Day-1 Safe Default for STRICT_05, blocks RELAXED_20 spillover, and unlocks STRICT_05 only when criteria pass", () => {
      const safeDefault = triageComparativeChoice(
        makePass2Input({
          conformalRiskTier: "STRICT_05",
          enablePass2StrictAutoApproval: false,
          rawChoiceProbabilities: {
            opt_a: 0.85,
            opt_b: 0.1,
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.05,
          },
          qHatApsCond: 0.45,
        }),
      );
      expect(safeDefault.status).toBe("UNRESOLVED");
      expect(safeDefault.reason).toBe("STRICT_05_DAY1_SAFE_DEFAULT");

      const relaxedSpillover = triageComparativeChoice(
        makePass2Input({
          conformalRiskTier: "RELAXED_20",
          enablePass2StrictAutoApproval: true,
        }),
      );
      expect(relaxedSpillover.status).toBe("UNRESOLVED");
      expect(relaxedSpillover.reason).toBe("PASS2_TIER_NOT_AUTO_APPROVABLE");

      const unlocked = triageComparativeChoice(
        makePass2Input({
          conformalRiskTier: "STRICT_05",
          enablePass2StrictAutoApproval: true,
          wasEscalatedToTier2: true,
          rawChoiceProbabilities: {
            opt_a: 0.72,
            opt_b: 0.2,
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.08,
          },
          qHatApsCond: 0.45, // E_APS(opt_a) = 0.36 <= 0.45, E_APS(opt_b) = 0.82 > 0.45 => |C_choice| = 1
          deltaEff: 0.05, // m_comp = 0.52 >= 0.35
        }),
      );
      expect(unlocked.status).toBe("APPROVED_DIRECT");
      expect(unlocked.provenance).toBe("SYSTEM1_ESCALATED_DIRECT");
      expect(unlocked.selectedOptionKey).toBe("opt_a");
    });
  });

  describe("3. Safety Gates, ScopedSemanticNogood Hard Veto & Risk-Tier Isolation (REQ-CONF-03 .. 05)", () => {
    it("caps g_eff = min(g, 0.45) when bodyEvidenceCount === 0 and triggers vacuum/joint grounding", () => {
      const res = triageIndependentNoul(
        makeNoulInput({
          bodyEvidenceCount: 0,
          normalizedEvidenceGrounding: 0.95,
          pAbstain: 0.02,
        }),
      );
      expect(res.effectiveGrounding).toBe(0.45);
      expect(res.status).toBe("UNRESOLVED");
      expect(res.action).toBe("TRIGGER_SEARCH_LOOP");
    });

    it("hard-vetoes Pass-1 APPROVE_DIRECT, RELAXED_20 APPROVE_CONSERVATIVE, and Pass-2 auto-approval when ACTIVE nogood matches", () => {
      const priorNode = makeLedgerNode("dec_replication", "active_active");
      const provisionalLedger = buildProvisionalLedgerProjection(
        { dec_replication: priorNode },
        [],
        [],
        new Set(),
      );
      const nogood = makeActiveNogood();

      const pass1Direct = triageIndependentNoul(
        makeNoulInput({
          activeNogoods: [nogood],
          provisionalLedger,
        }),
      );
      expect(pass1Direct.action).toBe("ESCALATE_HITL_NOGOOD");
      expect(pass1Direct.vetoedByNogoodId).toBe("ng_conflict_1");

      const pass1Conservative = triageIndependentNoul(
        makeNoulInput({
          couplingLevel: 0.2,
          rollbackCost: 0.2,
          optionViabilityNoul: { opt_a: 0.82, opt_b: 0.65, opt_c: 0.1 },
          activeNogoods: [nogood],
          provisionalLedger,
        }),
      );
      expect(pass1Conservative.conformalRiskTier).toBe("RELAXED_20");
      expect(pass1Conservative.action).toBe("ESCALATE_HITL_NOGOOD");
      expect(pass1Conservative.vetoedByNogoodId).toBe("ng_conflict_1");

      const pass2Veto = triageComparativeChoice(
        makePass2Input({
          conformalRiskTier: "MODERATE_10",
          activeNogoods: [nogood],
          provisionalLedger,
        }),
      );
      expect(pass2Veto.status).toBe("UNRESOLVED");
      expect(pass2Veto.reason).toBe("ESCALATE_HITL_NOGOOD");
      expect(pass2Veto.vetoedByNogoodId).toBe("ng_conflict_1");
    });

    it("escalates transient conformalRiskTier on low confidence or STALE reopen without mutating impactTier or isLoadBearingProvisional", () => {
      const lowConfRes = triageIndependentNoul(
        makeNoulInput({
          couplingLevel: 0.5,
          rollbackCost: 0.5, // R_struct = 0.55 < 1.0 -> PERIPHERAL / RELAXED_20
          couplingConfidence: 0.55, // < 0.65 -> +1 tier to MODERATE_10
        }),
      );
      expect(lowConfRes.impactTier).toBe("PERIPHERAL");
      expect(lowConfRes.isLoadBearingProvisional).toBe(false);
      expect(lowConfRes.conformalRiskTier).toBe("MODERATE_10");

      const staleReopenRes = triageIndependentNoul(
        makeNoulInput({
          couplingLevel: 0.4,
          rollbackCost: 0.4,
          isReopenedDecision: true,
        }),
      );
      expect(staleReopenRes.impactTier).toBe("PERIPHERAL");
      expect(staleReopenRes.isLoadBearingProvisional).toBe(false);
      expect(staleReopenRes.conformalRiskTier).toBe("STRICT_05");
    });

    it("reads W_context from projected[parentId].changeWeight.baseTotal and never effectiveTotal", async () => {
      const prevKey = process.env.JEV_API_KEY;
      const prevUrl = process.env.JEV_API_URL;
      process.env.JEV_API_KEY = "test-w-context-key";
      process.env.JEV_API_URL = "https://sys1.example.test/v1";
      try {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            decisions: [
              {
                decisionId: "a_child",
                optionViabilityNoul: { opt_a: 0.91, opt_b: 0.2, opt_c: 0.1 },
                comparativeChoice: { opt_a: 0.88, opt_b: 0.08, opt_c: 0.04 },
                pAbstain: 0.04,
                requiresUserPreference: 0.05,
                hasConflictingWorkspaceEvidence: 0.05,
                couplingLevel: 1.3,
                couplingConfidence: 0.92,
                rollbackCost: 1.2,
                rollbackConfidence: 0.9,
                evidenceGrounding: 4,
                evidenceGroundingLevels: 5,
                evidenceGroundingConfidence: 0.95,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      const baseState = makeGraphState("Evaluate child");
      const parentNode = makeLedgerNode("dec_parent", "opt_a", {
        changeWeight: {
          total: 20,
          baseTotal: 20, // R_struct = 1.389 + 0.25*(20/100) = 1.439 < 1.5 -> PERIPHERAL
          effectiveTotal: 95, // If read by mistake, 1.389 + 0.2375 = 1.626 >= 1.5 -> CORE_ARCHITECTURAL
          structural: 10,
          provenance: 5,
          topology: 3,
          surface: 2,
        },
      });

      const res = await rawJevConformalScorerNode(
        {
          ...baseState,
          master_ledger: { dec_parent: parentNode },
          assumptions: [
            {
              assumptionId: "a_child",
              statement: "Select child strategy",
              conceptTags: ["system_architecture"],
              affectedSections: [{ fileId: "f1", headingSlug: "h1" }],
              dependsOn: ["dec_parent"],
              neutralOptions: makeOptions(3),
            },
          ],
        },
        makeRuntimeContext("user-1", 1),
      );

      const scored = res.stateDelta?.scored_decisions?.[0];
      expect(scored?.impactTier).toBe("PERIPHERAL");
      } finally {
        if (prevKey === undefined) delete process.env.JEV_API_KEY;
        else process.env.JEV_API_KEY = prevKey;
        if (prevUrl === undefined) delete process.env.JEV_API_URL;
        else process.env.JEV_API_URL = prevUrl;
      }
    });
  });

  describe("4. Guarded HITL Queueing, matchingAssumptions & Show-All-Options Miss Capture (REQ-CONF-06 .. 07)", () => {
    it("merges pre-populated question_queue, unresolved_ledger, and unapprovedDeletions up to QuestionQueueSchema.max(12)", async () => {
      const baseState = makeGraphState("HITL merge");

      const res = await hitlClarificationNode(
        {
          ...baseState,
          question_queue: {
            questions: [
              {
                questionId: "antidomino_prior_1",
                topicSlug: "anti_domino",
                questionPrompt: "Confirm override?",
                options: [
                  { optionKey: "confirm_override", neutralSummary: "Override" },
                  { optionKey: "preserve_prior", neutralSummary: "Preserve" },
                ],
                conflictingAssumptionIds: ["a_conflict_1"],
              },
            ],
          },
          unresolved_ledger: Array.from({ length: 12 }, (_, i) => ({
            decisionId: `dec_${i + 1}`,
            topicSlug: `topic_${i + 1}`,
            questionPrompt: `Choose for ${i + 1}`,
            conceptTags: ["system_architecture"],
            reason: "PASS2_MULTI_OPTION_SET",
          })),
          pending_file_actions: [
            {
              actionId: "del_1",
              type: "DELETE_FILE",
              fileId: "file_1",
              relativePath: "docs/old.md",
              rationale: "Obsolete file",
            },
          ],
        },
        makeRuntimeContext("user-1", 1),
      );

      expect(res.status).toBe("INTERRUPTED");
      const queue = res.stateDelta?.question_queue;
      expect(queue?.questions).toHaveLength(12);
      expect(queue?.questions[0]?.questionId).toBe("antidomino_prior_1");
      expect(() => QuestionQueueSchema.parse(queue)).not.toThrow();
    });

    it("resolves matchingAssumptions via conflictingAssumptionIds on antidomino_<priorId> even when candidateDecisionIds omits priorId", async () => {
      const baseState = makeGraphState("Anti-domino preserve");

      const priorNode = makeLedgerNode("prior_1", "opt_a");
      const res = await hitlClarificationNode(
        {
          ...baseState,
          master_ledger: { prior_1: priorNode },
          assumptions: [
            {
              assumptionId: "a_hidden_conflict",
              statement: "Conflicts via Node 4",
              conceptTags: ["system_architecture"],
              affectedSections: [],
              dependsOn: [],
              // Note: candidateDecisionIds intentionally omits prior_1
            },
          ],
          question_queue: {
            questions: [
              {
                questionId: "antidomino_prior_1",
                topicSlug: "anti_domino",
                questionPrompt: "Preserve prior_1?",
                options: [
                  { optionKey: "confirm_override", neutralSummary: "Override" },
                  { optionKey: "preserve_prior", neutralSummary: "Preserve" },
                ],
                conflictingAssumptionIds: ["a_hidden_conflict"],
              },
            ],
          },
          clarification_answers: {
            answers: [
              {
                questionId: "antidomino_prior_1",
                selectedOptionKey: "preserve_prior",
                overrideReason: "REQUIREMENT_PIVOT",
              },
            ],
          },
        },
        makeRuntimeContext("user-1", 2),
      );

      const updatedAssumptions = res.stateDelta?.assumptions as Array<{
        assumptionId: string;
        constrainedByPrior?: boolean;
      }>;
      expect(updatedAssumptions[0]?.constrainedByPrior).toBe(true);
    });

    it("applies non-destructive pruning metadata (|C_out| >= 2 vs |C_out| <= 1) and records COUT_COVERAGE_MISS on collapsed selection", async () => {
      const pruningMulti = computeHitlPruningMetadata(
        ["opt_a", "opt_b", "opt_c", "opt_d"],
        ["opt_a", "opt_b"],
      );
      expect(pruningMulti).toEqual({
        primaryOptionKeys: ["opt_a", "opt_b"],
        collapsedOptionKeys: ["opt_c", "opt_d"],
      });

      const validMulti = ClarificationQuestionItemSchema.parse({
        questionId: "dec_multi",
        topicSlug: "storage",
        questionPrompt: "Pick storage",
        options: makeOptions(4),
        ...pruningMulti,
      });
      expect(validMulti.options).toHaveLength(4);

      const pruningSingle = computeHitlPruningMetadata(
        ["opt_a", "opt_b", "opt_c"],
        ["opt_a"],
      );
      expect(pruningSingle).toEqual({
        candidateBadgeOptionKeys: ["opt_a"],
      });

      const isolatedUserId = "user-show-all-isolated";
      const beforeDelta = await calibrationStore.getEffectiveDriftDelta(
        "google/gemini-decision-1",
        isolatedUserId,
      );
      const driftSpy = vi.spyOn(calibrationStore, "recordDriftObservation");
      const baseState = makeGraphState("Collapsed pick");

      await hitlClarificationNode(
        {
          ...baseState,
          scored_decisions: [
            {
              decisionId: "dec_multi",
              topicSlug: "storage",
              questionPrompt: "Pick storage",
              conceptTags: ["system_architecture"],
              status: "UNRESOLVED",
              evaluatedByModelId: "google/gemini-decision-1",
              predictionSetOut: ["opt_a", "opt_b"],
              evaluatedAlternatives: makeOptions(4).map((o) => ({
                ...o,
                rationaleAndPremises: "alt",
              })),
            },
          ],
          question_queue: {
            questions: [validMulti],
          },
          clarification_answers: {
            answers: [
              {
                questionId: "dec_multi",
                selectedOptionKey: "opt_d", // Collapsed option revealed via "Show all options"
                overrideReason: "REQUIREMENT_PIVOT",
              },
            ],
          },
        },
        makeRuntimeContext(isolatedUserId, 2),
      );

      expect(driftSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: "google/gemini-decision-1",
          userId: isolatedUserId,
          decisionId: "dec_multi",
          eventKind: "COUT_COVERAGE_MISS",
          isError: true,
        }),
      );

      const afterDelta = await calibrationStore.getEffectiveDriftDelta(
        "google/gemini-decision-1",
        isolatedUserId,
      );
      expect(afterDelta.userSampleCount).toBe(beforeDelta.userSampleCount + 1);
      expect(afterDelta.globalSampleCount).toBeGreaterThanOrEqual(
        beforeDelta.globalSampleCount + 1,
      );
    });
  });
});
