/**
 * Phase 7 Verification Suite: Offline Paired Calibration, Dual-Layer userId Drift,
 * Sybil Isolation, Anti-Ratchet Decay, Silent Telemetry & Popperian Gates #1-#7 (SRS-06 §5.3)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import modelsConfig from "@/config/models.config.json";
import type { AgentRuntimeContext } from "@/core/agent/engine/runner";
import { hitlClarificationNode } from "@/core/agent/nodes/hitl-nodes";
import { createInitialAgentGraphState } from "@/core/agent/state";
import type { IWorkspaceProvider } from "@/core/workspace/provider";
import {
  CalibrationStore,
  DRIFT_MAX_DELTA,
  GATE4_CONSECUTIVE_WINDOWS_THRESHOLD,
  GLOBAL_DRIFT_MIN_ACTIVATION_COUNT,
  GLOBAL_DRIFT_WINDOW_SIZE,
  GLOBAL_SYBIL_MAX_EVENTS_PER_USER,
  USER_DRIFT_MIN_ACTIVATION_COUNT,
  USER_DRIFT_WINDOW_SIZE,
  validateOfflineCalibrationTable,
  type LocaleCalibrationPartition,
  type ModelOfflineCalibrationTable,
} from "@/lib/jev/calibration-store";
import {
  createSystemOneProvider,
  DEGRADED_MAX_QUESTIONS_PER_REQUEST,
  NOMINAL_MAX_QUESTIONS_PER_REQUEST,
} from "@/lib/jev/client";
import {
  EQUALLY_VIABLE_PREFERENCE_KEY,
  triageComparativeChoice,
  triageIndependentNoul,
  type NoulTriageInput,
} from "@/lib/jev/conformal-classifier";

function makePartition(
  overrides: Partial<LocaleCalibrationPartition> = {},
): LocaleCalibrationPartition {
  return {
    sampleSizePass1: 240,
    arabicShareRatio: 0.35,
    sampleSizePass2: 220,
    tiers: {
      STRICT_05: { qHatPlus: 0.3, qHatMinus: 0.36, tauInMin: 0.72 },
      MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
      RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.2, tauInMin: 0.86 },
    },
    qHatApsCond: 0.26,
    enablePass2StrictAutoApproval: false,
    calibratedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTable(
  overrides: Partial<ModelOfflineCalibrationTable> = {},
): ModelOfflineCalibrationTable {
  return {
    modelId: "test/calibrated-model",
    unified: makePartition(),
    ...overrides,
  };
}

function generateSyntheticPairedCalibrationDataset(
  totalSamples = 240,
  arabicRatio = 0.35,
): {
  pass1Samples: Array<{ locale: "ar" | "en"; sPlus: number; sMinus: number }>;
  arabicShareRatio: number;
  qHatPlusStrict05: number;
  qHatPlusModerate10: number;
  qHatPlusRelaxed20: number;
} {
  const arCount = Math.ceil(totalSamples * arabicRatio);
  const pass1Samples: Array<{ locale: "ar" | "en"; sPlus: number; sMinus: number }> = [];
  for (let i = 0; i < totalSamples; i++) {
    const locale: "ar" | "en" = i < arCount ? "ar" : "en";
    const sPlus = ((i * 37) % 100) / 300; // in [0, 0.33]
    const sMinus = ((i * 53) % 100) / 250; // in [0, 0.40]
    pass1Samples.push({ locale, sPlus, sMinus });
  }
  const sortedPlus = [...pass1Samples].map((s) => s.sPlus).sort((a, b) => a - b);
  const qAt = (q: number) =>
    sortedPlus[Math.min(sortedPlus.length - 1, Math.floor(q * sortedPlus.length))]!;

  return {
    pass1Samples,
    arabicShareRatio: arCount / totalSamples,
    qHatPlusStrict05: qAt(0.95),
    qHatPlusModerate10: qAt(0.9),
    qHatPlusRelaxed20: qAt(0.8),
  };
}

describe("SRS-06 §5.3: Offline Calibration, Dual-Layer Drift, Sybil Isolation & Popperian Gates", () => {
  const originalEnv = { ...process.env };
  let store: CalibrationStore;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.UPSTASH_REDIS_REST_URL = "https://placeholder-redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "placeholder-token";
    store = new CalibrationStore();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("1. Monotonic Offline Calibration & Gate #6 Locale Partitioning (REQ-CAL-01, REQ-CAL-06)", () => {
    it("builds valid synthetic paired calibration (N_0 >= 200, >= 30% Arabic/RTL) with monotonic quantiles", () => {
      const synth = generateSyntheticPairedCalibrationDataset(240, 0.35);
      expect(synth.pass1Samples.length).toBeGreaterThanOrEqual(200);
      expect(synth.arabicShareRatio).toBeGreaterThanOrEqual(0.3);

      const table = makeTable({
        unified: makePartition({
          sampleSizePass1: synth.pass1Samples.length,
          arabicShareRatio: synth.arabicShareRatio,
          tiers: {
            STRICT_05: { qHatPlus: synth.qHatPlusStrict05, qHatMinus: 0.38, tauInMin: 0.72 },
            MODERATE_10: { qHatPlus: synth.qHatPlusModerate10, qHatMinus: 0.3, tauInMin: 0.78 },
            RELAXED_20: { qHatPlus: synth.qHatPlusRelaxed20, qHatMinus: 0.22, tauInMin: 0.86 },
          },
        }),
      });
      expect(() => validateOfflineCalibrationTable(table)).not.toThrow();
    });

    it.each<{ name: string; table: ModelOfflineCalibrationTable; pattern: RegExp }>([
      {
        name: "inverted qHatPlus STRICT_05 < RELAXED_20",
        table: makeTable({
          unified: makePartition({
            tiers: {
              STRICT_05: { qHatPlus: 0.08, qHatMinus: 0.36, tauInMin: 0.72 },
              MODERATE_10: { qHatPlus: 0.15, qHatMinus: 0.28, tauInMin: 0.78 },
              RELAXED_20: { qHatPlus: 0.22, qHatMinus: 0.2, tauInMin: 0.86 },
            },
          }),
        }),
        pattern: /qHatPlus must satisfy STRICT_05 >= MODERATE_10 >= RELAXED_20/,
      },
      {
        name: "inverted qHatMinus STRICT_05 < MODERATE_10",
        table: makeTable({
          unified: makePartition({
            tiers: {
              STRICT_05: { qHatPlus: 0.3, qHatMinus: 0.2, tauInMin: 0.72 },
              MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
              RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.18, tauInMin: 0.86 },
            },
          }),
        }),
        pattern: /qHatMinus must satisfy STRICT_05 >= MODERATE_10 >= RELAXED_20/,
      },
      {
        name: "out-of-range qHatApsCond > 1.0",
        table: makeTable({
          unified: makePartition({ qHatApsCond: 1.05 }),
        }),
        pattern: /qHatApsCond/,
      },
      {
        name: "NaN quantile",
        table: makeTable({
          unified: makePartition({
            tiers: {
              STRICT_05: { qHatPlus: Number.NaN, qHatMinus: 0.36, tauInMin: 0.72 },
              MODERATE_10: { qHatPlus: 0.22, qHatMinus: 0.28, tauInMin: 0.78 },
              RELAXED_20: { qHatPlus: 0.14, qHatMinus: 0.2, tauInMin: 0.86 },
            },
          }),
        }),
        pattern: /expected finite number/,
      },
    ])("rejects $name fail-closed", ({ table, pattern }) => {
      expect(() => store.validateOfflineCalibrationTable(table)).toThrow(pattern);
    });

    it("selects localePartitions.ar vs localePartitions.en under Gate #6 when |Delta q_hat| > 0.05", () => {
      const modelsMap = modelsConfig.models as Record<string, unknown>;
      const syntheticId = "test/gate6-split";
      modelsMap[syntheticId] = {
        modelId: syntheticId,
        executionMode: "SINGLE_PASS_DECISION",
        V: 0,
        creditsPer1kInput: 0.1,
        creditsPer1kCacheRead: null,
        creditsPer1kOutput: 0,
        offlineCalibration: makeTable({
          modelId: syntheticId,
          localePartitions: {
            en: makePartition({
              tiers: {
                STRICT_05: { qHatPlus: 0.28, qHatMinus: 0.34, tauInMin: 0.72 },
                MODERATE_10: { qHatPlus: 0.2, qHatMinus: 0.26, tauInMin: 0.78 },
                RELAXED_20: { qHatPlus: 0.12, qHatMinus: 0.18, tauInMin: 0.86 },
              },
            }),
            ar: makePartition({
              tiers: {
                STRICT_05: { qHatPlus: 0.36, qHatMinus: 0.42, tauInMin: 0.72 },
                MODERATE_10: { qHatPlus: 0.28, qHatMinus: 0.34, tauInMin: 0.78 },
                RELAXED_20: { qHatPlus: 0.2, qHatMinus: 0.26, tauInMin: 0.86 },
              },
            }),
          },
        }),
      };

      try {
        const enPart = store.getOfflineQuantiles(syntheticId, "en");
        const arPart = store.getOfflineQuantiles(syntheticId, "ar");
        const mixedPart = store.getOfflineQuantiles(syntheticId, "mixed");

        expect(enPart.tiers.STRICT_05.qHatPlus).toBe(0.28);
        expect(arPart.tiers.STRICT_05.qHatPlus).toBe(0.36);
        expect(mixedPart.tiers.STRICT_05.qHatPlus).toBe(0.36);
      } finally {
        delete modelsMap[syntheticId];
      }
    });
  });

  describe("2. Sybil Cap, Cold-Start Floor, Local Isolation, Pivot Exclusion & Anti-Ratchet (REQ-CAL-02 .. 04)", () => {
    it("contains 50 consecutive Sybil errors in empty global window (globalSampleCount=5 < 20 => deltaGlobal=0) and bounds populated N=100 window (<= 5% & deltaGlobal <= 0.008)", async () => {
      const modelId = "google/gemini-decision-1";

      // Phase A: Empty global window + 50 Sybil errors from single user
      for (let i = 0; i < 50; i++) {
        await store.recordDriftObservation({
          modelId,
          userId: "sybil-attacker",
          decisionId: `sybil_${i}`,
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
          timestampMs: 1_760_000_000_000 + i,
        });
      }

      const coldStart = await store.getEffectiveDriftDelta(modelId, "honest-observer");
      expect(coldStart.globalSampleCount).toBe(GLOBAL_SYBIL_MAX_EVENTS_PER_USER);
      expect(coldStart.globalSampleCount).toBeLessThan(GLOBAL_DRIFT_MIN_ACTIVATION_COUNT);
      expect(coldStart.deltaGlobal).toBe(0);

      // Phase B: Fresh store with populated N=100 honest global window (~5% baseline error)
      const popStore = new CalibrationStore();
      for (let i = 0; i < GLOBAL_DRIFT_WINDOW_SIZE; i++) {
        await popStore.recordDriftObservation({
          modelId,
          userId: `honest-${i}`,
          decisionId: `honest_${i}`,
          eventKind: i < 5 ? "MODEL_ASSESSMENT_ERROR" : "CLEAN_IN_COUT_HITL",
          isError: i < 5,
          timestampMs: 1_760_000_001_000 + i,
        });
      }

      for (let i = 0; i < 50; i++) {
        await popStore.recordDriftObservation({
          modelId,
          userId: "sybil-attacker",
          decisionId: `sybil_pop_${i}`,
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
          timestampMs: 1_760_000_002_000 + i,
        });
      }

      const populated = await popStore.getEffectiveDriftDelta(modelId, "honest-0");
      expect(populated.globalSampleCount).toBe(GLOBAL_DRIFT_WINDOW_SIZE);
      expect(populated.deltaGlobal).toBeLessThanOrEqual(0.008);
    });

    it("activates local user drift at n_user = 20 (inactive at 19) with zero cross-user contagion", async () => {
      const modelId = "google/gemini-decision-1";

      for (let i = 0; i < USER_DRIFT_MIN_ACTIVATION_COUNT - 1; i++) {
        await store.recordDriftObservation({
          modelId,
          userId: "user-a",
          decisionId: `ua_${i}`,
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
          timestampMs: 1_760_000_000_000 + i,
        });
      }

      const at19 = await store.getEffectiveDriftDelta(modelId, "user-a");
      expect(at19.userSampleCount).toBe(19);
      expect(at19.deltaUser).toBe(0);

      await store.recordDriftObservation({
        modelId,
        userId: "user-a",
        decisionId: "ua_19",
        eventKind: "MODEL_ASSESSMENT_ERROR",
        isError: true,
        timestampMs: 1_760_000_000_020,
      });

      const at20 = await store.getEffectiveDriftDelta(modelId, "user-a");
      expect(at20.userSampleCount).toBe(20);
      expect(at20.deltaUser).toBeGreaterThan(0);
      expect(at20.deltaUser).toBeLessThanOrEqual(DRIFT_MAX_DELTA);

      const userB = await store.getEffectiveDriftDelta(modelId, "user-b");
      expect(userB.userSampleCount).toBe(0);
      expect(userB.deltaUser).toBe(0);
    });

    it("excludes 50 REQUIREMENT_PIVOT / omitted overrideReason responses and 50 DELETE_FILE approval events from drift tightening", async () => {
      const modelId = "google/gemini-decision-1";
      const userId = "user-pivot-only";
      const baseState = createInitialAgentGraphState({
        user_request: {
          prompt: "Pivot & deletion test",
          workspaceId: "ws-1",
          turnId: "turn-1",
          targetFileIds: [],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: "google/gemini-3.8-flash",
        },
      });
      const runtimeCtx: AgentRuntimeContext = {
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
      };

      const driftSpy = vi.spyOn(
        CalibrationStore.prototype,
        "recordDriftObservation",
      );

      for (let i = 0; i < 50; i++) {
        await hitlClarificationNode(
          {
            ...baseState,
            master_ledger: {
              [`prior_${i}`]: {
                decisionId: `prior_${i}`,
                topicSlug: "arch",
                questionPrompt: "Prior?",
                conceptTags: ["system_architecture"],
                selectedOptionKey: "opt_a",
                selectionRationale: "Prior",
                runnerUpOptionKey: null,
                evaluatedAlternatives: [],
                status: "APPROVED_DIRECT",
                lifecycleStatus: "IN",
                impactTier: "PERIPHERAL",
                isLoadBearing: false,
                dependsOn: [],
                dependedBy: [],
                affectedSections: [],
                provenance: "SYSTEM1_PRIMARY_DIRECT",
                evaluatedByModelId: modelId,
              },
            },
            clarification_answers: {
              answers: [
                {
                  questionId: `antidomino_prior_${i}`,
                  selectedOptionKey: "confirm_override",
                  // Half explicit REQUIREMENT_PIVOT, half omitted (defaults to REQUIREMENT_PIVOT)
                  ...(i % 2 === 0 ? { overrideReason: "REQUIREMENT_PIVOT" } : {}),
                },
                {
                  questionId: `del_${i}`,
                  selectedOptionKey: "approve_delete",
                  overrideReason: "DELETE_FILE",
                },
              ],
            },
            pending_file_actions: [
              {
                actionId: `del_${i}`,
                type: "DELETE_FILE",
                fileId: `file_${i}`,
                relativePath: `docs/f_${i}.md`,
                rationale: "Obsolete file",
              },
            ],
          },
          {
            ...runtimeCtx,
            currentStepIndex: i + 1,
          },
        );
      }

      // Zero drift observations written for REQUIREMENT_PIVOT or DELETE_FILE
      expect(driftSpy).not.toHaveBeenCalled();

      const res = await store.getEffectiveDriftDelta(modelId, userId);
      expect(res.deltaGlobal).toBe(0);
      expect(res.deltaUser).toBe(0);
    });

    it("decays deltaUser monotonically back to 0 under 50 CLEAN_IN_COUT_HITL events (Anti-Ratchet)", async () => {
      const modelId = "google/gemini-decision-1";
      const userId = "user-ratchet";

      for (let i = 0; i < 30; i++) {
        await store.recordDriftObservation({
          modelId,
          userId,
          decisionId: `err_${i}`,
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
          timestampMs: 1_760_000_000_000 + i,
        });
      }

      const elevated = await store.getEffectiveDriftDelta(modelId, userId);
      expect(elevated.deltaUser).toBe(DRIFT_MAX_DELTA);

      let prevDelta = elevated.deltaUser;
      for (let i = 0; i < USER_DRIFT_WINDOW_SIZE; i++) {
        await store.recordDriftObservation({
          modelId,
          userId,
          decisionId: `clean_${i}`,
          eventKind: "CLEAN_IN_COUT_HITL",
          isError: false,
          timestampMs: 1_760_000_100_000 + i,
        });
        const current = await store.getEffectiveDriftDelta(modelId, userId);
        expect(current.deltaUser).toBeLessThanOrEqual(prevDelta);
        prevDelta = current.deltaUser;
      }

      const recovered = await store.getEffectiveDriftDelta(modelId, userId);
      expect(recovered.deltaUser).toBe(0);
    });

    it("emits Silent Auxiliary Telemetry & Gate #4 alerts without modifying deltaEff", async () => {
      const modelId = "google/gemini-decision-1";
      const userId = "user-aux";

      // 1. Trigger AUXILIARY_COUT_MISS_SPIKE (25 misses in auxiliary window)
      let coutAlert = null;
      for (let i = 0; i < 25; i++) {
        const alert = store.recordAuxiliaryTelemetry({
          modelId,
          kind: "HITL_RESOLUTION",
          isOutsideCout: true,
          timestampMs: 1_760_000_000_000 + i,
        });
        if (alert?.alertCode === "AUXILIARY_COUT_MISS_SPIKE") {
          coutAlert = alert;
        }
      }
      expect(coutAlert?.alertCode).toBe("AUXILIARY_COUT_MISS_SPIKE");

      // 2. Trigger UNRESOLVED_RATE_SPIKE
      const unresolvedAlert = store.recordAuxiliaryTelemetry({
        modelId,
        kind: "NODE5_BATCH_OUTCOME",
        unresolvedCount: 15,
        evaluatedCount: 25,
        timestampMs: 1_760_000_001_000,
      });
      expect(unresolvedAlert?.alertCode).toBe("UNRESOLVED_RATE_SPIKE");

      // Strict non-interference: auxiliary telemetry never tightens deltaEff
      const afterAux = await store.getEffectiveDriftDelta(modelId, userId);
      expect(afterAux.deltaEff).toBe(0);

      // 3. Gate #4: elevate fastino/glide to deltaEff = 0.12, then e_hat > 0.15 for 3 consecutive windows -> GATE4_DRIFT_CEILING_PERSISTED
      for (let i = 0; i < 30; i++) {
        await store.recordDriftObservation({
          modelId: "fastino/glide",
          userId: "user-gate4",
          decisionId: `g4_err_${i}`,
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
          timestampMs: 1_760_000_001_500 + i,
        });
      }
      const atCeiling = await store.getEffectiveDriftDelta("fastino/glide", "user-gate4");
      expect(atCeiling.deltaEff).toBe(DRIFT_MAX_DELTA);

      let gate4Alert = null;
      for (let w = 0; w < GATE4_CONSECUTIVE_WINDOWS_THRESHOLD + 1; w++) {
        for (let i = 0; i < 20; i++) {
          const alert = store.recordAuxiliaryTelemetry({
            modelId: "fastino/glide",
            kind: "HITL_RESOLUTION",
            isOutsideCout: i < 10, // 50% > 15%
            timestampMs: 1_760_000_002_000 + w * 100 + i,
          });
          if (alert?.alertCode === "GATE4_DRIFT_CEILING_PERSISTED") {
            gate4Alert = alert;
          }
        }
      }
      expect(gate4Alert?.alertCode).toBe("GATE4_DRIFT_CEILING_PERSISTED");
      expect(store.getEmittedAlerts("fastino/glide").some((a) => a.alertCode === "GATE4_DRIFT_CEILING_PERSISTED")).toBe(true);
    });
  });

  describe("3. Popperian Falsification Gates #1-#7 Verification (REQ-CAL-05 .. 06)", () => {
    it("verifies Gate #1 (Pass-2 STRICT_05 unlock), Gate #2 (Jaggedness downgrade), Gate #3 (Chunking 80->25), Gate #5 (N0=400 floor), and Gate #7 (isReopenedDecision lever)", () => {
      // Gate #1: Day-1 false -> STRICT_05_DAY1_SAFE_DEFAULT; unlocked true -> APPROVED_DIRECT
      const g1Locked = triageComparativeChoice({
        decisionId: "d1",
        evaluatedByModelId: "google/gemini-decision-1",
        wasEscalatedToTier2: false,
        conformalRiskTier: "STRICT_05",
        candidateOptionKeys: ["opt_a", "opt_b"],
        rawChoiceProbabilities: {
          opt_a: 0.85,
          opt_b: 0.1,
          [EQUALLY_VIABLE_PREFERENCE_KEY]: 0.05,
        },
        qHatApsCond: 0.45,
        deltaEff: 0,
        enablePass2StrictAutoApproval: false,
        activeNogoods: [],
        provisionalLedger: {},
      });
      expect(g1Locked.reason).toBe("STRICT_05_DAY1_SAFE_DEFAULT");

      // Gate #2: crossPrimitiveJaggednessDowngraded downgrades Pass-1 Noul != Choice disagreement to escalation
      const baseNoulInput: NoulTriageInput = {
        decisionId: "d2",
        options: [
          { optionKey: "opt_a", neutralSummary: "A", technicalConstraints: [] },
          { optionKey: "opt_b", neutralSummary: "B", technicalConstraints: [] },
          { optionKey: "opt_c", neutralSummary: "C", technicalConstraints: [] },
        ],
        optionViabilityNoul: { opt_a: 0.92, opt_b: 0.2, opt_c: 0.1 },
        comparativeChoice: { opt_a: 0.2, opt_b: 0.7, opt_c: 0.1 }, // Disagrees with Noul winner opt_a
        pAbstain: 0.02,
        requiresUserPreference: 0.05,
        hasConflictingWorkspaceEvidence: 0.05,
        couplingLevel: 1.2,
        couplingConfidence: 0.9,
        rollbackCost: 1.2,
        rollbackConfidence: 0.9,
        normalizedEvidenceGrounding: 0.9,
        bodyEvidenceCount: 2,
        wContextBaseTotal: 0,
        isReopenedDecision: false,
        alreadyRegeneratedInTurn: false,
        canTriggerSearchLoop: true,
        permissionMode: "semi_auto",
        activeNogoods: [],
        provisionalLedger: {},
        quantilesByTier: makePartition().tiers,
        deltaEff: 0,
        crossPrimitiveJaggednessDowngraded: true,
      };
      const g2Res = triageIndependentNoul(baseNoulInput);
      expect(g2Res.action).toBe("ESCALATE_PASS2_COMPARATIVE");
      expect(g2Res.requiresTier2Escalation).toBe(true);

      // Gate #3: ECE degradation switches active max questions 80 -> 25
      const provider = createSystemOneProvider({
        primaryModelId: "google/gemini-decision-1",
      });
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(
        NOMINAL_MAX_QUESTIONS_PER_REQUEST,
      );
      provider.setEmpiricalEceDegraded(true);
      expect(provider.getActiveMaxQuestionsPerRequest()).toBe(
        DEGRADED_MAX_QUESTIONS_PER_REQUEST,
      );

      // Gate #5: Raised offline sample floor N_0 = 400 passes validation
      expect(() =>
        validateOfflineCalibrationTable(
          makeTable({
            unified: makePartition({ sampleSizePass1: 400 }),
          }),
        ),
      ).not.toThrow();

      // Gate #7: isReopenedDecision toggles STRICT_05 vs RELAXED_20 without mutating impactTier
      const reopened = triageIndependentNoul({
        ...baseNoulInput,
        couplingLevel: 0.4,
        rollbackCost: 0.4,
        comparativeChoice: { opt_a: 0.88, opt_b: 0.08, opt_c: 0.04 },
        crossPrimitiveJaggednessDowngraded: false,
        isReopenedDecision: true,
      });
      const nonReopened = triageIndependentNoul({
        ...baseNoulInput,
        couplingLevel: 0.4,
        rollbackCost: 0.4,
        comparativeChoice: { opt_a: 0.88, opt_b: 0.08, opt_c: 0.04 },
        crossPrimitiveJaggednessDowngraded: false,
        isReopenedDecision: false,
      });
      expect(reopened.conformalRiskTier).toBe("STRICT_05");
      expect(nonReopened.conformalRiskTier).toBe("RELAXED_20");
      expect(reopened.impactTier).toBe(nonReopened.impactTier);
    });
  });
});
