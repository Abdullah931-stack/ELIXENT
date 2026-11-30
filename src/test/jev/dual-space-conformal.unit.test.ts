/**
 * Test Suite: Dual-Space Conformal Triage Engine — Pass-1 Independent Noul,
 * Pass-2 Comparative Choice, Risk-Tier Isolation, Safety Gates, ScopedSemanticNogood
 * Hard Veto & Guarded HITL Pruning (Phase 4 Wave 4.2 — SRS-06 §3 & SRS-05 §3.4)
 *
 * Verifies:
 * - REQ-CONF-01: Pass-1 triageIndependentNoul independent [0,1]^M marginal clamping (no 1-p_abstain
 *                division) & double-capped 0.30 <= tau_out <= tau_in <= 0.98 algebraic containment
 *                (C_in subseteq C_out across >= 10,000 fuzzed combinations)
 * - REQ-CONF-02: Pass-2 triageComparativeChoice strict Simplex Z in [0.85, 1.15] fail-closed check,
 *                deterministic Midpoint APS (u=0.5, lambda=0, natural cap 1.0), Day-1 Safe Default,
 *                RELAXED_20 block, EQUALLY_VIABLE_USER_PREFERENCE guard, and STRICT/MODERATE margins
 * - REQ-CONF-03: Risk-tier isolation (transient conformalRiskTier escalation never mutates permanent
 *                impactTier / isLoadBearingProvisional; W_context reads baseTotal)
 * - REQ-CONF-04 & SRS-05 §3.4 (REQ-NOGOOD-05): Body-level grounding cap, joint grounding vacuum
 *                routing, ScopedSemanticNogood hard veto (Pass-1 Direct/Conservative + Pass-2),
 *                overconfidence, conflict, and Cross-Primitive Agreement / Gate #2 downgrade
 * - REQ-CONF-07: Non-destructive computeHitlPruningMetadata (|C_out| >= 2 vs |C_out| <= 1)
 * - Cross-contract seam: calibrationStore.getOfflineQuantiles + models.config.json +
 *                buildProvisionalLedgerProjection + findViolatedActiveNogood
 */

import { describe, it, expect } from "vitest";
import type {
  DecisionGraphNode,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import { buildProvisionalLedgerProjection } from "@/core/agent/atms/invalidation";
import type { AgentPermissionMode } from "@/core/agent/reducers";
import type { NeutralDecisionOptionInput } from "@/core/agent/schemas/decision-schemas";
import { calibrationStore } from "@/lib/jev/calibration-store";
import {
  computeHitlPruningMetadata,
  triageComparativeChoice,
  triageIndependentNoul,
  EQUALLY_VIABLE_PREFERENCE_KEY,
  TAU_FLOOR,
  TAU_UPPER_CAP,
  type ComparativeChoiceTriageInput,
  type ConformalRiskTier,
  type NoulTriageInput,
  type Pass1QuantileConfig,
} from "@/lib/jev/conformal-classifier";

function createNeutralOptions(count: 3 | 4 = 3): NeutralDecisionOptionInput[] {
  const all: NeutralDecisionOptionInput[] = [
    {
      optionKey: "opt_a",
      neutralSummary: "Managed serverless PostgreSQL with branch isolation",
      technicalConstraints: ["Requires SQL schema migrations"],
    },
    {
      optionKey: "opt_b",
      neutralSummary: "Embedded single-file SQLite database engine",
      technicalConstraints: ["Single-writer concurrency limit"],
    },
    {
      optionKey: "opt_c",
      neutralSummary: "Distributed key-value store with eventual consistency",
      technicalConstraints: ["No relational joins"],
    },
    {
      optionKey: "opt_d",
      neutralSummary: "Append-only object store ledger with async indexing",
      technicalConstraints: ["Eventual point-query freshness"],
    },
  ];
  return all.slice(0, count);
}

const DEFAULT_QUANTILES: Readonly<Record<ConformalRiskTier, Pass1QuantileConfig>> = {
  STRICT_05: { qHatPlus: 0.30, qHatMinus: 0.36, tauInMin: 0.72 },
  MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
  RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.20, tauInMin: 0.86 },
};

function createNoulInput(overrides: Partial<NoulTriageInput> = {}): NoulTriageInput {
  return {
    decisionId: "dec_storage",
    options: createNeutralOptions(3),
    optionViabilityNoul: {
      opt_a: 0.92,
      opt_b: 0.20,
      opt_c: 0.10,
    },
    comparativeChoice: {
      opt_a: 0.88,
      opt_b: 0.08,
      opt_c: 0.04,
    },
    pAbstain: 0.04,
    requiresUserPreference: 0.05,
    hasConflictingWorkspaceEvidence: 0.05,
    couplingLevel: 1.6,
    couplingConfidence: 0.92,
    rollbackCost: 1.6,
    rollbackConfidence: 0.90,
    normalizedEvidenceGrounding: 0.90,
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

function createPass2Input(
  overrides: Partial<ComparativeChoiceTriageInput> = {}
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

function createLedgerNode(
  decisionId: string,
  selectedOptionKey: string,
  overrides: Partial<DecisionGraphNode> = {}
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

function createActiveNogood(
  overrides: Partial<ScopedSemanticNogood> = {}
): ScopedSemanticNogood {
  return {
    nogoodId: "ng_sqlite_multiregion",
    conflictingAssignments: [
      { decisionId: "dec_replication", optionKey: "active_active" },
      { decisionId: "dec_storage", optionKey: "opt_a" },
    ],
    conflictPrinciple: "Active-active multi-region writes conflict with opt_a",
    rationale: "Verified architectural mutual exclusion",
    conceptTags: ["system_architecture", "data_modeling"],
    confidence: 0.95,
    source: "VERIFIED_RELATIONAL_CONFLICT",
    status: "ACTIVE",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Dual-Space Conformal Triage Engine (SRS-06 §3 & SRS-05 §3.4)", () => {
  describe("REQ-CONF-01: Pass-1 Algebraic Containment Invariance & Independent Marginal Clamping", () => {
    it("guarantees 0.30 <= tauOut <= tauIn <= 0.98 and C_in subseteq C_out across > 10,000 fuzzed parameter combinations including sharp models and full_auto", () => {
      // 11 qHatPlus (incl. 0.01 -> tauOutBase=0.99, 0.0 -> 1.0) x 11 qHatMinus x 6 tauInMin x 5 deltaEff x 3 modes = 10,890 cases
      const qPlusGrid = [0.0, 0.01, 0.02, 0.05, 0.12, 0.22, 0.30, 0.45, 0.65, 0.75, 0.95];
      const qMinusGrid = [0.0, 0.15, 0.25, 0.35, 0.50, 0.65, 0.78, 0.88, 0.95, 0.98, 1.0];
      const tauInMinGrid = [0.30, 0.55, 0.72, 0.86, 0.96, 0.995];
      const deltaEffGrid = [0.0, 0.02, 0.06, 0.10, 0.12];
      const permissionModes: readonly AgentPermissionMode[] = ["safe", "semi_auto", "full_auto"];
      const baseOptions = createNeutralOptions(3);

      let totalChecked = 0;

      for (const qHatPlus of qPlusGrid) {
        for (const qHatMinus of qMinusGrid) {
          for (const tauInMin of tauInMinGrid) {
            const tierCfg: Pass1QuantileConfig = { qHatPlus, qHatMinus, tauInMin };
            const quantilesByTier: Record<ConformalRiskTier, Pass1QuantileConfig> = {
              STRICT_05: tierCfg,
              MODERATE_10: tierCfg,
              RELAXED_20: tierCfg,
            };

            for (const deltaEff of deltaEffGrid) {
              for (const permissionMode of permissionModes) {
                const res = triageIndependentNoul(
                  createNoulInput({
                    options: baseOptions,
                    optionViabilityNoul: {
                      opt_a: 0.985,
                      opt_b: 0.75,
                      opt_c: 0.30,
                    },
                    quantilesByTier,
                    deltaEff,
                    permissionMode,
                  })
                );

                expect(res.tauOut).toBeGreaterThanOrEqual(TAU_FLOOR);
                expect(res.tauOut).toBeLessThanOrEqual(TAU_UPPER_CAP);
                expect(res.tauIn).toBeGreaterThanOrEqual(res.tauOut);
                expect(res.tauIn).toBeLessThanOrEqual(TAU_UPPER_CAP);

                const outSet = new Set(res.predictionSetOut);
                for (const key of res.predictionSetIn) {
                  expect(outSet.has(key)).toBe(true);
                }

                totalChecked += 1;
              }
            }
          }
        }
      }

      expect(totalChecked).toBe(10_890);
    });

    it("clamps independent noul marginals into [0, 1] without dividing by (1 - pAbstain) even when sum(p_k) > 1.0", () => {
      const res = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: {
            opt_a: 0.85,
            opt_b: 0.80,
            opt_c: 0.40,
          },
          pAbstain: 0.20, // If erroneously divided by 0.80, opt_a would overflow to 1.0625!
          normalizedEvidenceGrounding: 0.85, // (1 - 0.20) * 0.85 = 0.68 >= 0.50
        })
      );

      expect(res.clampedProbabilities).toEqual({
        opt_a: 0.85,
        opt_b: 0.80,
        opt_c: 0.40,
      });
      expect(res.dominanceMargin).toBeCloseTo(0.05, 10);

      // Out-of-domain raw values clamp safely into [0, 1]
      const clamped = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: {
            opt_a: 1.35,
            opt_b: -0.25,
            opt_c: Number.NaN,
          },
        })
      );
      expect(clamped.clampedProbabilities).toEqual({
        opt_a: 1,
        opt_b: 0,
        opt_c: 0,
      });
    });

    it("breaks exact probability ties deterministically by lexicographical optionKey order", () => {
      const options: NeutralDecisionOptionInput[] = [
        { optionKey: "opt_z", neutralSummary: "Option Z", technicalConstraints: ["Constraint Z"] },
        { optionKey: "opt_a", neutralSummary: "Option A", technicalConstraints: ["Constraint A"] },
        { optionKey: "opt_m", neutralSummary: "Option M", technicalConstraints: ["Constraint M"] },
      ];

      const res = triageIndependentNoul(
        createNoulInput({
          options,
          optionViabilityNoul: { opt_z: 0.80, opt_a: 0.80, opt_m: 0.20 },
          comparativeChoice: { opt_z: 0.45, opt_a: 0.45, opt_m: 0.10 },
        })
      );

      expect(res.predictionSetOut).toEqual(["opt_a", "opt_z"]);
      expect(res.runnerUpOptionKey).toBe("opt_z");
      expect(res.dominanceMargin).toBe(0);
    });
  });

  describe("REQ-CONF-02: Pass-2 Simplex Z Validation, Deterministic Midpoint APS, Day-1 Safe Default & Margin Gates", () => {
    it.each<{
      scenario: string;
      candidateOptionKeys: readonly string[];
      rawChoiceProbabilities: Readonly<Record<string, number>>;
    }>([
      {
        scenario: "empty candidateOptionKeys",
        candidateOptionKeys: [],
        rawChoiceProbabilities: { [EQUALLY_VIABLE_PREFERENCE_KEY]: 1.0 },
      },
      {
        scenario: "Z = 0",
        candidateOptionKeys: ["opt_a", "opt_b"],
        rawChoiceProbabilities: { opt_a: 0, opt_b: 0, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0 },
      },
      {
        scenario: "Z = 1e-7 (below 1e-6 floor)",
        candidateOptionKeys: ["opt_a", "opt_b"],
        rawChoiceProbabilities: { opt_a: 5e-8, opt_b: 5e-8, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0 },
      },
      {
        scenario: "NaN probability entry",
        candidateOptionKeys: ["opt_a", "opt_b"],
        rawChoiceProbabilities: { opt_a: Number.NaN, opt_b: 0.5, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.5 },
      },
      {
        scenario: "Infinity probability entry",
        candidateOptionKeys: ["opt_a", "opt_b"],
        rawChoiceProbabilities: {
          opt_a: Number.POSITIVE_INFINITY,
          opt_b: 0.2,
          [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.1,
        },
      },
      {
        scenario: "Z = 0.84 (below [0.85, 1.15])",
        candidateOptionKeys: ["opt_a", "opt_b"],
        rawChoiceProbabilities: { opt_a: 0.60, opt_b: 0.20, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.04 },
      },
      {
        scenario: "Z = 1.16 (above [0.85, 1.15])",
        candidateOptionKeys: ["opt_a", "opt_b"],
        rawChoiceProbabilities: { opt_a: 0.80, opt_b: 0.30, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.06 },
      },
    ])(
      "fails closed with SIMPLEX_NORMALIZATION_VIOLATION when $scenario",
      ({ candidateOptionKeys, rawChoiceProbabilities }) => {
        const res = triageComparativeChoice(
          createPass2Input({ candidateOptionKeys, rawChoiceProbabilities })
        );
        expect(res.status).toBe("UNRESOLVED");
        expect(res.reason).toBe("SIMPLEX_NORMALIZATION_VIOLATION");
        expect(res.provenance).toBeNull();
        expect(res.selectedOptionKey).toBeNull();
        expect(res.predictionSetChoice).toEqual([]);
      }
    );

    it("accepts Simplex Z boundary values 0.85 and 1.15 and normalizes probabilities to sum to 1.0", () => {
      const lowBoundary = triageComparativeChoice(
        createPass2Input({
          rawChoiceProbabilities: { opt_a: 0.70, opt_b: 0.10, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.05 },
        })
      );
      expect(lowBoundary.simplexSumZ).toBeCloseTo(0.85, 10);
      expect(lowBoundary.status).toBe("APPROVED_DIRECT");
      expect(
        Object.values(lowBoundary.normalizedProbabilities).reduce((a, b) => a + b, 0)
      ).toBeCloseTo(1.0, 10);

      const highBoundary = triageComparativeChoice(
        createPass2Input({
          rawChoiceProbabilities: { opt_a: 0.95, opt_b: 0.15, [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.05 },
        })
      );
      expect(highBoundary.simplexSumZ).toBeCloseTo(1.15, 10);
      expect(highBoundary.status).toBe("APPROVED_DIRECT");
    });

    it("executes deterministic uncapped Midpoint APS (u=0.5, lambda=0, natural cap 1.0) with replay invariance on exact ties", () => {
      // Natural cap 1.0 check: opt_a=0.90, opt_b=0.096, pref=0.004
      // E_APS(pref) = 0.996 + 0.5 * 0.004 = 0.998 (included under cap 1.0, would be dropped under 0.995!)
      const capTest = triageComparativeChoice(
        createPass2Input({
          rawChoiceProbabilities: {
            opt_a: 0.90,
            opt_b: 0.096,
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.004,
          },
          qHatApsCond: 0.98,
          deltaEff: 0.05, // min(1.0, 0.98 + 0.04) = 1.0
        })
      );
      expect(capTest.predictionSetChoice).toEqual([
        "opt_a",
        "opt_b",
        EQUALLY_VIABLE_PREFERENCE_KEY,
      ]);
      expect(capTest.status).toBe("UNRESOLVED");
      expect(capTest.reason).toBe("PASS2_MULTI_OPTION_SET");

      // Replay invariance on exact probability tie
      const tiedInput = createPass2Input({
        candidateOptionKeys: ["opt_b", "opt_a"],
        rawChoiceProbabilities: {
          opt_b: 0.48,
          opt_a: 0.48,
          [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.04,
        },
        qHatApsCond: 0.80,
      });
      const run1 = triageComparativeChoice(tiedInput);
      const run2 = triageComparativeChoice(tiedInput);
      expect(run1).toEqual(run2);
      expect(run1.predictionSetChoice).toEqual(["opt_a", "opt_b"]);
      expect(run1.runnerUpOptionKey).toBe("opt_b");
    });

    it("enforces Day-1 Safe Default on STRICT_05, blocks RELAXED_20 spillover, and unlocks STRICT_05 only when all criteria pass", () => {
      const strongProbs = {
        opt_a: 0.85,
        opt_b: 0.10,
        [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.05,
      };

      // Day-1 Safe Default (enablePass2StrictAutoApproval: false)
      const day1Strict = triageComparativeChoice(
        createPass2Input({
          conformalRiskTier: "STRICT_05",
          enablePass2StrictAutoApproval: false,
          rawChoiceProbabilities: strongProbs,
        })
      );
      expect(day1Strict.status).toBe("UNRESOLVED");
      expect(day1Strict.reason).toBe("STRICT_05_DAY1_SAFE_DEFAULT");
      expect(day1Strict.provenance).toBeNull();

      // RELAXED_20 spillover strictly blocked from Pass-2 auto-approval
      const relaxedSpillover = triageComparativeChoice(
        createPass2Input({
          conformalRiskTier: "RELAXED_20",
          enablePass2StrictAutoApproval: true,
          rawChoiceProbabilities: strongProbs,
        })
      );
      expect(relaxedSpillover.status).toBe("UNRESOLVED");
      expect(relaxedSpillover.reason).toBe("PASS2_TIER_NOT_AUTO_APPROVABLE");

      // Unlocked STRICT_05 with deltaEff = 0.10 requires m_comp >= 0.40
      const strictMarginUnmet = triageComparativeChoice(
        createPass2Input({
          conformalRiskTier: "STRICT_05",
          enablePass2StrictAutoApproval: true,
          deltaEff: 0.10,
          qHatApsCond: 0.50,
          rawChoiceProbabilities: {
            opt_a: 0.65,
            opt_b: 0.28, // margin = 0.37 < 0.40; E_APS(opt_b) = 0.65 + 0.14 = 0.79 > 0.58 => |C_choice| = 1
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.07,
          },
        })
      );
      expect(strictMarginUnmet.status).toBe("UNRESOLVED");
      expect(strictMarginUnmet.reason).toBe("PASS2_MARGIN_UNMET");

      // Unlocked STRICT_05 passing margin with wasEscalatedToTier2 = true -> SYSTEM1_ESCALATED_DIRECT
      const strictUnlocked = triageComparativeChoice(
        createPass2Input({
          conformalRiskTier: "STRICT_05",
          enablePass2StrictAutoApproval: true,
          wasEscalatedToTier2: true,
          deltaEff: 0.10,
          qHatApsCond: 0.50,
          rawChoiceProbabilities: {
            opt_a: 0.72,
            opt_b: 0.22, // margin = 0.50 >= 0.40
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.06,
          },
        })
      );
      expect(strictUnlocked.status).toBe("APPROVED_DIRECT");
      expect(strictUnlocked.provenance).toBe("SYSTEM1_ESCALATED_DIRECT");
      expect(strictUnlocked.selectedOptionKey).toBe("opt_a");
    });

    it("enforces EQUALLY_VIABLE_USER_PREFERENCE guard on both top rank and p_tilde(pref) >= 0.15, plus MODERATE_10 margin", () => {
      // Top-ranked preference
      const topPref = triageComparativeChoice(
        createPass2Input({
          rawChoiceProbabilities: {
            opt_a: 0.25,
            opt_b: 0.20,
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.55,
          },
        })
      );
      expect(topPref.status).toBe("UNRESOLVED");
      expect(topPref.reason).toBe("EQUALLY_VIABLE_USER_PREFERENCE");

      // Non-top preference at exact 0.15 boundary
      const boundaryPref = triageComparativeChoice(
        createPass2Input({
          rawChoiceProbabilities: {
            opt_a: 0.80,
            opt_b: 0.05,
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.15,
          },
        })
      );
      expect(boundaryPref.status).toBe("UNRESOLVED");
      expect(boundaryPref.reason).toBe("EQUALLY_VIABLE_USER_PREFERENCE");

      // MODERATE_10 with deltaEff = 0.12 requires m_comp >= 0.18 + 0.06 = 0.24
      const moderatePass = triageComparativeChoice(
        createPass2Input({
          conformalRiskTier: "MODERATE_10",
          wasEscalatedToTier2: false,
          deltaEff: 0.12,
          qHatApsCond: 0.50,
          rawChoiceProbabilities: {
            opt_a: 0.60,
            opt_b: 0.30, // margin = 0.30 >= 0.24; E_APS(opt_b) = 0.60 + 0.15 = 0.75 > 0.596 => |C_choice|=1
            [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.10, // < 0.15
          },
        })
      );
      expect(moderatePass.status).toBe("APPROVED_DIRECT");
      expect(moderatePass.provenance).toBe("SYSTEM1_PRIMARY_DIRECT");
      expect(moderatePass.selectedOptionKey).toBe("opt_a");
    });
  });

  describe("REQ-CONF-03: Risk-Tier Isolation & W_context Calculation", () => {
    it("escalates transient conformalRiskTier on low score confidence or isReopenedDecision without mutating permanent impactTier or isLoadBearingProvisional", () => {
      // Low-coupling peripheral decision (R_struct = 0.5 < 1.0 -> base RELAXED_20)
      // couplingConfidence < 0.65 escalates RELAXED_20 -> MODERATE_10 transiently
      const lowConfRelaxed = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 0.5,
          rollbackCost: 0.4,
          couplingConfidence: 0.64,
          rollbackConfidence: 0.90,
        })
      );
      expect(lowConfRelaxed.impactTier).toBe("PERIPHERAL");
      expect(lowConfRelaxed.isLoadBearingProvisional).toBe(false);
      expect(lowConfRelaxed.conformalRiskTier).toBe("MODERATE_10");

      // Mid-coupling peripheral decision (R_struct = 1.2 -> base MODERATE_10)
      // rollbackConfidence < 0.65 escalates MODERATE_10 -> STRICT_05 transiently
      const lowConfModerate = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 1.2,
          rollbackCost: 0.6,
          couplingConfidence: 0.90,
          rollbackConfidence: 0.50,
        })
      );
      expect(lowConfModerate.impactTier).toBe("PERIPHERAL");
      expect(lowConfModerate.isLoadBearingProvisional).toBe(false);
      expect(lowConfModerate.conformalRiskTier).toBe("STRICT_05");

      // Reopened peripheral decision (isReopenedDecision: true) -> transient STRICT_05, permanent PERIPHERAL
      const reopenedPeriph = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 0.4,
          rollbackCost: 0.3,
          isReopenedDecision: true,
        })
      );
      expect(reopenedPeriph.impactTier).toBe("PERIPHERAL");
      expect(reopenedPeriph.isLoadBearingProvisional).toBe(false);
      expect(reopenedPeriph.conformalRiskTier).toBe("STRICT_05");
    });

    it("incorporates wContextBaseTotal into R_struct = min(2, max(C, R, (C+R)/1.8) + 0.25 * W_ctx/100)", () => {
      // C=1.2, R=1.1 -> max(1.2, 1.1, 2.3/1.8=1.27778) = 1.27778
      // With wContextBaseTotal = 90 -> + 0.225 = 1.50278 >= 1.5 -> CORE_ARCHITECTURAL + STRICT_05
      const elevated = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 1.2,
          rollbackCost: 1.1,
          wContextBaseTotal: 90,
        })
      );
      expect(elevated.structuralRiskIndex).toBeCloseTo(2.3 / 1.8 + 0.225, 10);
      expect(elevated.impactTier).toBe("CORE_ARCHITECTURAL");
      expect(elevated.isLoadBearingProvisional).toBe(true);
      expect(elevated.conformalRiskTier).toBe("STRICT_05");

      // Capped cleanly at 2.0
      const capped = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 2.0,
          rollbackCost: 2.0,
          wContextBaseTotal: 100,
        })
      );
      expect(capped.structuralRiskIndex).toBe(2);
    });
  });

  describe("REQ-CONF-04 & SRS-05 §3.4: Epistemic Safety Gates, ScopedSemanticNogood Hard Veto & Cross-Primitive Agreement", () => {
    it("caps effectiveGrounding at 0.45 when bodyEvidenceCount === 0 and enforces joint grounding gate (1 - pAbstain) * g_eff < 0.50", () => {
      // bodyEvidenceCount === 0 caps g_eff = min(0.95, 0.45) = 0.45 < 0.50 -> triggers vacuum
      const stubOnly = triageIndependentNoul(
        createNoulInput({
          normalizedEvidenceGrounding: 0.95,
          bodyEvidenceCount: 0,
          canTriggerSearchLoop: true,
        })
      );
      expect(stubOnly.effectiveGrounding).toBe(0.45);
      expect(stubOnly.action).toBe("TRIGGER_SEARCH_LOOP");
      expect(stubOnly.status).toBe("UNRESOLVED");

      // Joint grounding gate: pAbstain = 0.20 (< 0.25) AND g_eff = 0.60 (>= 0.50),
      // yet (1 - 0.20) * 0.60 = 0.48 < 0.50 -> must trigger vacuum!
      const jointFail = triageIndependentNoul(
        createNoulInput({
          pAbstain: 0.20,
          normalizedEvidenceGrounding: 0.60,
          bodyEvidenceCount: 3,
          canTriggerSearchLoop: false,
        })
      );
      expect(jointFail.effectiveGrounding).toBe(0.60);
      expect(jointFail.action).toBe("ESCALATE_HITL_VACUUM");
      expect(jointFail.status).toBe("UNRESOLVED");
    });

    it("routes epistemic vacuum deterministically across ATMS_STALE_RESCORE regeneration, user preference skip, search loop, and HITL fallback", () => {
      const vacuumBase = { pAbstain: 0.30, normalizedEvidenceGrounding: 0.85 };

      const regen = triageIndependentNoul(
        createNoulInput({
          ...vacuumBase,
          revalidationOrigin: "ATMS_STALE_RESCORE",
          alreadyRegeneratedInTurn: false,
        })
      );
      expect(regen.action).toBe("REGENERATE_OPTION_SPACE");

      const regenExhausted = triageIndependentNoul(
        createNoulInput({
          ...vacuumBase,
          revalidationOrigin: "ATMS_STALE_RESCORE",
          alreadyRegeneratedInTurn: true,
        })
      );
      expect(regenExhausted.action).toBe("ESCALATE_HITL_VACUUM");

      const prefSkipSearch = triageIndependentNoul(
        createNoulInput({
          ...vacuumBase,
          requiresUserPreference: 0.70,
          canTriggerSearchLoop: true,
        })
      );
      expect(prefSkipSearch.action).toBe("ESCALATE_HITL_PREFERENCE");

      const triggerSearch = triageIndependentNoul(
        createNoulInput({
          ...vacuumBase,
          requiresUserPreference: 0.20,
          canTriggerSearchLoop: true,
        })
      );
      expect(triggerSearch.action).toBe("TRIGGER_SEARCH_LOOP");
    });

    it("enforces ScopedSemanticNogood hard veto on BOTH APPROVE_DIRECT and APPROVE_CONSERVATIVE (plus non-top C_out candidates and Pass 2) and lifts veto when resolved", () => {
      const provisionalLedger = {
        dec_replication: createLedgerNode("dec_replication", "active_active"),
      };
      const activeNogood = createActiveNogood();

      // 1. Blocks APPROVE_DIRECT on STRICT_05
      const vetoDirect = triageIndependentNoul(
        createNoulInput({
          activeNogoods: [activeNogood],
          provisionalLedger,
        })
      );
      expect(vetoDirect.action).toBe("ESCALATE_HITL_NOGOOD");
      expect(vetoDirect.status).toBe("UNRESOLVED");
      expect(vetoDirect.vetoedByNogoodId).toBe("ng_sqlite_multiregion");
      expect(vetoDirect.reason).toBe("ESCALATE_HITL_NOGOOD");

      // 2. Blocks APPROVE_CONSERVATIVE even under RELAXED_20 with strong margin
      const vetoConservative = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 0.3,
          rollbackCost: 0.2,
          optionViabilityNoul: { opt_a: 0.87, opt_b: 0.65, opt_c: 0.10 },
          quantilesByTier: {
            ...DEFAULT_QUANTILES,
            RELAXED_20: { qHatPlus: 0.40, qHatMinus: 0.90, tauInMin: 0.90 }, // tauOut=0.60 => C_out=[opt_a, opt_b], C_in=[]
          },
          activeNogoods: [activeNogood],
          provisionalLedger,
        })
      );
      expect(vetoConservative.conformalRiskTier).toBe("RELAXED_20");
      expect(vetoConservative.action).toBe("ESCALATE_HITL_NOGOOD");
      expect(vetoConservative.status).toBe("UNRESOLVED");
      expect(vetoConservative.vetoedByNogoodId).toBe("ng_sqlite_multiregion");

      // 3. Blocks when runner-up a_(2) inside C_out violates an active nogood
      const runnerUpNogood = createActiveNogood({
        nogoodId: "ng_runner_up",
        conflictingAssignments: [
          { decisionId: "dec_replication", optionKey: "active_active" },
          { decisionId: "dec_storage", optionKey: "opt_b" },
        ],
      });
      const vetoRunnerUp = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: { opt_a: 0.88, opt_b: 0.72, opt_c: 0.10 },
          activeNogoods: [runnerUpNogood],
          provisionalLedger,
        })
      );
      expect(vetoRunnerUp.predictionSetOut).toEqual(["opt_a", "opt_b"]);
      expect(vetoRunnerUp.action).toBe("ESCALATE_HITL_NOGOOD");
      expect(vetoRunnerUp.vetoedByNogoodId).toBe("ng_runner_up");

      // 4. Defense-in-depth Pass-2 veto blocks Pass-2 auto-approval
      const vetoPass2 = triageComparativeChoice(
        createPass2Input({
          activeNogoods: [activeNogood],
          provisionalLedger,
        })
      );
      expect(vetoPass2.status).toBe("UNRESOLVED");
      expect(vetoPass2.reason).toBe("ESCALATE_HITL_NOGOOD");
      expect(vetoPass2.vetoedByNogoodId).toBe("ng_sqlite_multiregion");

      // 5. Lifted once nogood transitions to RESOLVED_BY_BRIDGE or OVERRIDDEN_BY_HITL
      const bridgedRes = triageIndependentNoul(
        createNoulInput({
          activeNogoods: [createActiveNogood({ status: "RESOLVED_BY_BRIDGE" })],
          provisionalLedger,
        })
      );
      expect(bridgedRes.action).toBe("APPROVE_DIRECT");
      expect(bridgedRes.status).toBe("APPROVED_DIRECT");
      expect(bridgedRes.vetoedByNogoodId).toBeUndefined();
    });

    it("enforces Overconfidence Alarm, Workspace Conflict Gate, Cross-Primitive Agreement (with Gate #2 downgrade), Conservative Approval, and Empty C_out routing", () => {
      // Overconfidence alarm: p1 > 0.90 && g_eff < 0.65
      const overconf = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: { opt_a: 0.95, opt_b: 0.10, opt_c: 0.05 },
          normalizedEvidenceGrounding: 0.60,
        })
      );
      expect(overconf.action).toBe("ESCALATE_HITL_OVERCONFIDENCE");

      // Workspace conflict gate: hasConflictingWorkspaceEvidence >= 0.65
      const conflict = triageIndependentNoul(
        createNoulInput({ hasConflictingWorkspaceEvidence: 0.65 })
      );
      expect(conflict.action).toBe("ESCALATE_HITL_CONFLICT");

      // Cross-Primitive Agreement blocks APPROVE_DIRECT when Noul winner != Choice winner
      const disagreed = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: { opt_a: 0.92, opt_b: 0.15, opt_c: 0.10 },
          comparativeChoice: { opt_a: 0.30, opt_b: 0.60, opt_c: 0.10 },
          crossPrimitiveJaggednessDowngraded: false,
        })
      );
      expect(disagreed.action).toBe("ESCALATE_PASS2_COMPARATIVE");
      expect(disagreed.status).toBe("UNRESOLVED");
      expect(disagreed.requiresTier2Escalation).toBeUndefined();
      expect(disagreed.reason).toBe("PASS1_ESCALATED_TO_PASS2");

      // Gate #2 downgrade (crossPrimitiveJaggednessDowngraded: true) on disagreement escalates
      // to Pass-2 / Tier-2 instead of false Pass-1 APPROVE_DIRECT
      const downgradedDisagreed = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: { opt_a: 0.92, opt_b: 0.15, opt_c: 0.10 },
          comparativeChoice: { opt_a: 0.30, opt_b: 0.60, opt_c: 0.10 },
          crossPrimitiveJaggednessDowngraded: true,
        })
      );
      expect(downgradedDisagreed.action).toBe("ESCALATE_PASS2_COMPARATIVE");
      expect(downgradedDisagreed.status).toBe("UNRESOLVED");
      expect(downgradedDisagreed.provenance).toBeNull();
      expect(downgradedDisagreed.selectedOptionKey).toBeNull();
      expect(downgradedDisagreed.requiresTier2Escalation).toBe(true);
      expect(downgradedDisagreed.reason).toBe("CROSS_PRIMITIVE_JAGGEDNESS_ESCALATION");

      // Gate #2 downgrade (crossPrimitiveJaggednessDowngraded: true) with agreeing winners still allows APPROVE_DIRECT
      const downgradedAgreed = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: { opt_a: 0.92, opt_b: 0.15, opt_c: 0.10 },
          comparativeChoice: { opt_a: 0.85, opt_b: 0.10, opt_c: 0.05 },
          crossPrimitiveJaggednessDowngraded: true,
        })
      );
      expect(downgradedAgreed.action).toBe("APPROVE_DIRECT");
      expect(downgradedAgreed.status).toBe("APPROVED_DIRECT");
      expect(downgradedAgreed.provenance).toBe("SYSTEM1_PRIMARY_DIRECT");
      expect(downgradedAgreed.requiresTier2Escalation).toBeUndefined();

      // APPROVE_CONSERVATIVE allowed strictly for RELAXED_20 && !isReopenedDecision && 1 <= |C_out| <= 2 && m >= 0.15
      const conservative = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 0.4,
          rollbackCost: 0.3,
          optionViabilityNoul: { opt_a: 0.87, opt_b: 0.70, opt_c: 0.10 },
          quantilesByTier: {
            ...DEFAULT_QUANTILES,
            RELAXED_20: { qHatPlus: 0.35, qHatMinus: 0.90, tauInMin: 0.90 }, // tauOut=0.65 => C_out=[opt_a, opt_b], C_in=[]
          },
        })
      );
      expect(conservative.action).toBe("APPROVE_CONSERVATIVE");
      expect(conservative.status).toBe("APPROVED_CONSERVATIVE");
      expect(conservative.provenance).toBe("SYSTEM1_CONSERVATIVE");
      expect(conservative.isLoadBearingProvisional).toBe(false);
      expect(conservative.selectedOptionKey).toBe("opt_a");

      // Empty C_out with p1 >= 0.30 routes directly to HITL (bypassing Pass 2)
      const emptyOutAmbiguous = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: { opt_a: 0.50, opt_b: 0.40, opt_c: 0.30 },
          requiresUserPreference: 0.20,
        })
      );
      expect(emptyOutAmbiguous.predictionSetOut).toEqual([]);
      expect(emptyOutAmbiguous.action).toBe("ESCALATE_HITL_AMBIGUOUS");

      const emptyOutPref = triageIndependentNoul(
        createNoulInput({
          optionViabilityNoul: { opt_a: 0.50, opt_b: 0.40, opt_c: 0.30 },
          requiresUserPreference: 0.70,
        })
      );
      expect(emptyOutPref.action).toBe("ESCALATE_HITL_PREFERENCE");
    });
  });

  describe("REQ-CONF-07: Non-Destructive Guarded HITL Pruning Metadata", () => {
    it("populates primaryOptionKeys/collapsedOptionKeys when |C_out| >= 2 and candidateBadgeOptionKeys when |C_out| <= 1", () => {
      const allKeys = ["opt_a", "opt_b", "opt_c", "opt_d"];

      const pruned = computeHitlPruningMetadata(allKeys, ["opt_a", "opt_c"]);
      expect(pruned).toEqual({
        primaryOptionKeys: ["opt_a", "opt_c"],
        collapsedOptionKeys: ["opt_b", "opt_d"],
      });
      expect(pruned.candidateBadgeOptionKeys).toBeUndefined();

      const singleton = computeHitlPruningMetadata(allKeys, ["opt_a"]);
      expect(singleton).toEqual({ candidateBadgeOptionKeys: ["opt_a"] });
      expect(singleton.primaryOptionKeys).toBeUndefined();
      expect(singleton.collapsedOptionKeys).toBeUndefined();

      const empty = computeHitlPruningMetadata(allKeys, []);
      expect(empty).toEqual({ candidateBadgeOptionKeys: [] });
    });
  });

  describe("Cross-Contract Seam: CalibrationStore + ProvisionalLedgerProjection + Dual-Space Triage", () => {
    it("integrates real offline quantiles, buildProvisionalLedgerProjection (settled parent + cutoff survivor + baseTotal), same-turn nogood veto, and Day-1 Safe Default", () => {
      const quantiles = calibrationStore.getOfflineQuantiles("google/gemini-decision-1", "en");

      // Master ledger has a STALE parent that survives via cutoffSurvivingIds and a newly settled parent P_new
      const masterLedger: Record<string, DecisionGraphNode> = {
        dec_parent_cutoff: createLedgerNode("dec_parent_cutoff", "strict_serializable", {
          lifecycleStatus: "STALE",
          changeWeight: {
            total: 92,
            baseTotal: 84,
            effectiveTotal: 92,
            structural: 34,
            provenance: 22,
            topology: 16,
            surface: 6,
            grounding: 6,
            empirical: 0,
          },
        }),
      };

      const projected = buildProvisionalLedgerProjection(
        masterLedger,
        [
          {
            decisionId: "dec_replication",
            status: "APPROVED_DIRECT",
            provenance: "SYSTEM1_PRIMARY_DIRECT",
            impactTier: "CORE_ARCHITECTURAL",
            selectedOptionKey: "active_active",
            couplingLevel: 1.8,
            rollbackCost: 1.7,
            dominanceMargin: 0.70,
            evidenceGrounding: 0.92,
          },
        ],
        [],
        new Set(["dec_parent_cutoff"])
      );

      // Verify projection restored dec_parent_cutoff STALE -> IN and settled dec_replication IN
      expect(projected.dec_parent_cutoff.lifecycleStatus).toBe("IN");
      expect(projected.dec_replication.lifecycleStatus).toBe("IN");

      const wContextBaseTotal = Math.max(
        projected.dec_parent_cutoff.changeWeight?.baseTotal ?? 0,
        projected.dec_replication.changeWeight?.baseTotal ?? 0
      );
      expect(wContextBaseTotal).toBeGreaterThanOrEqual(84);

      // 1. Same-turn nogood referencing newly settled P_new (dec_replication=active_active) vetoes child opt_a
      const vetoedPass1 = triageIndependentNoul(
        createNoulInput({
          couplingLevel: 1.3,
          rollbackCost: 1.1,
          wContextBaseTotal,
          optionViabilityNoul: { opt_a: 0.91, opt_b: 0.25, opt_c: 0.10 },
          quantilesByTier: quantiles.tiers,
          crossPrimitiveJaggednessDowngraded: quantiles.crossPrimitiveJaggednessDowngraded,
          activeNogoods: [createActiveNogood()],
          provisionalLedger: projected,
        })
      );
      expect(vetoedPass1.impactTier).toBe("CORE_ARCHITECTURAL");
      expect(vetoedPass1.action).toBe("ESCALATE_HITL_NOGOOD");
      expect(vetoedPass1.vetoedByNogoodId).toBe("ng_sqlite_multiregion");

      // 2. Without nogood violation, ambiguous STRICT_05 escalates Pass 1 -> Pass 2 -> Day-1 Safe Default with non-destructive HITL pruning
      const pass1 = triageIndependentNoul(
        createNoulInput({
          options: createNeutralOptions(4),
          couplingLevel: 1.6,
          rollbackCost: 1.6,
          wContextBaseTotal,
          optionViabilityNoul: { opt_a: 0.80, opt_b: 0.74, opt_c: 0.20, opt_d: 0.15 },
          comparativeChoice: { opt_a: 0.55, opt_b: 0.40, opt_c: 0.03, opt_d: 0.02 },
          quantilesByTier: quantiles.tiers,
          crossPrimitiveJaggednessDowngraded: quantiles.crossPrimitiveJaggednessDowngraded,
          provisionalLedger: projected,
        })
      );
      expect(pass1.action).toBe("ESCALATE_PASS2_COMPARATIVE");
      expect(pass1.predictionSetOut).toEqual(["opt_a", "opt_b"]);
      expect(pass1.hitlPruningMetadata).toEqual({
        primaryOptionKeys: ["opt_a", "opt_b"],
        collapsedOptionKeys: ["opt_c", "opt_d"],
      });

      const pass2 = triageComparativeChoice({
        decisionId: pass1.decisionId,
        evaluatedByModelId: "google/gemini-decision-1",
        wasEscalatedToTier2: false,
        conformalRiskTier: pass1.conformalRiskTier,
        candidateOptionKeys: pass1.predictionSetOut,
        rawChoiceProbabilities: {
          opt_a: 0.86,
          opt_b: 0.10,
          [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.04,
        },
        qHatApsCond: quantiles.qHatApsCond,
        deltaEff: 0,
        enablePass2StrictAutoApproval: quantiles.enablePass2StrictAutoApproval,
        activeNogoods: [],
        provisionalLedger: projected,
      });
      expect(quantiles.enablePass2StrictAutoApproval).toBe(false);
      expect(pass2.status).toBe("UNRESOLVED");
      expect(pass2.reason).toBe("STRICT_05_DAY1_SAFE_DEFAULT");
    });
  });
});
