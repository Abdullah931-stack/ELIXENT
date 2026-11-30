/**
 * Dual-Space Conformal Classifier (Pass-1 Independent Noul + Pass-2 Comparative Choice)
 *
 * Implements SRS-06 §3 (REQ-CONF-01..07) and SRS-05 §3.4 (REQ-NOGOOD-05):
 * - Pass-1 `triageIndependentNoul`: independent `[0, 1]^M` marginal clamping (no `1 - p_abstain`
 *   division), double-capped thresholds `0.30 <= tau_out <= tau_in <= 0.98`, risk-tier isolation,
 *   epistemic safety gates, `ScopedSemanticNogood` hard veto, and cross-primitive agreement.
 * - Pass-2 `triageComparativeChoice`: strict Simplex `Z` validation, deterministic Midpoint APS
 *   (`u = 0.5, lambda = 0`, cap `1.0`), `Day-1 Safe Default` (`STRICT_05`), `RELAXED_20` block,
 *   and defense-in-depth `ScopedSemanticNogood` hard veto.
 * - Non-destructive guarded HITL pruning metadata (`computeHitlPruningMetadata`).
 * - Preserves v1 `@deprecated` compatibility facades (`classifyDecisionConformalAPS`) and
 *   `EvaluatedAlternativeRecord` until Phase 5 removal.
 */

import type {
  DecisionGraphNode,
  DecisionProvenance,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import { findViolatedActiveNogood } from "@/core/agent/atms/invalidation";
import type { AgentPermissionMode } from "@/core/agent/reducers";
import type { NeutralDecisionOptionInput } from "@/core/agent/schemas/decision-schemas";
import {
  type ConformalRiskTier,
  DRIFT_MAX_DELTA,
  type OfflineTierQuantileEntry,
} from "./calibration-store";

export type { DecisionProvenance, ConformalRiskTier, OfflineTierQuantileEntry };

// ============================================================================
// 1. Constants & Bounds (REQ-CONF-01..04)
// ============================================================================

export const TAU_FLOOR = 0.30;
export const TAU_ABSTAIN = 0.25;
export const MIN_EVIDENCE_GROUNDING = 0.50;
export const TAU_UPPER_CAP = 0.98;

export const PERMISSION_MODE_OFFSETS: Readonly<Record<AgentPermissionMode, number>> = {
  safe: 0.02,
  semi_auto: 0.0,
  full_auto: -0.02,
};

export const EQUALLY_VIABLE_PREFERENCE_KEY = "equally_viable_user_preference" as const;

const BODY_GROUNDING_CAP = 0.45;
const OVERCONFIDENCE_PROB_THRESHOLD = 0.90;
const OVERCONFIDENCE_GROUNDING_THRESHOLD = 0.65;
const PREFERENCE_ESCALATION_THRESHOLD = 0.65;
const CONFLICT_ESCALATION_THRESHOLD = 0.65;
const SCORE_CONFIDENCE_ESCALATION_THRESHOLD = 0.65;
const PASS1_DIRECT_MARGIN = 0.20;
const PASS1_CONSERVATIVE_MARGIN = 0.15;
const PASS2_PREF_MAX_PROB = 0.15;
const PASS2_STRICT_BASE_MARGIN = 0.30;
const PASS2_MODERATE_BASE_MARGIN = 0.18;
const SIMPLEX_Z_MIN_EPS = 1e-6;
const SIMPLEX_Z_TOLERANCE = 0.15;

// ============================================================================
// 2. Dual-Space Types & Interfaces (SRS-06 §3.1 - §3.2, REQ-CONF-07)
// ============================================================================

export type TriageAction =
  | "APPROVE_DIRECT"
  | "APPROVE_CONSERVATIVE"
  | "ESCALATE_PASS2_COMPARATIVE"
  | "TRIGGER_SEARCH_LOOP"
  | "REGENERATE_OPTION_SPACE"
  | "ESCALATE_HITL_VACUUM"
  | "ESCALATE_HITL_NOGOOD"
  | "ESCALATE_HITL_CONFLICT"
  | "ESCALATE_HITL_OVERCONFIDENCE"
  | "ESCALATE_HITL_PREFERENCE"
  | "ESCALATE_HITL_AMBIGUOUS";

export type Pass1QuantileConfig = OfflineTierQuantileEntry;

export interface HitlPruningMetadata {
  readonly primaryOptionKeys?: readonly string[];
  readonly collapsedOptionKeys?: readonly string[];
  readonly candidateBadgeOptionKeys?: readonly string[];
}

export interface NoulTriageInput {
  readonly decisionId: string;
  readonly options: readonly NeutralDecisionOptionInput[];
  readonly optionViabilityNoul: Readonly<Record<string, number>>;
  readonly comparativeChoice?: Readonly<Record<string, number>>;
  readonly pAbstain: number;
  readonly requiresUserPreference: number;
  readonly hasConflictingWorkspaceEvidence: number;
  readonly couplingLevel: number;
  readonly couplingConfidence: number;
  readonly rollbackCost: number;
  readonly rollbackConfidence: number;
  readonly normalizedEvidenceGrounding: number;
  readonly bodyEvidenceCount: number;
  readonly wContextBaseTotal: number;
  readonly isReopenedDecision: boolean;
  readonly revalidationOrigin?: "ATMS_STALE_RESCORE" | "NEW_ASSUMPTION";
  readonly alreadyRegeneratedInTurn: boolean;
  readonly canTriggerSearchLoop: boolean;
  readonly permissionMode: AgentPermissionMode;
  readonly activeNogoods: readonly ScopedSemanticNogood[];
  readonly provisionalLedger: Readonly<Record<string, DecisionGraphNode>>;
  readonly quantilesByTier: Readonly<Record<ConformalRiskTier, Pass1QuantileConfig>>;
  readonly deltaEff: number;
  readonly crossPrimitiveJaggednessDowngraded?: boolean;
}

export interface NoulTriageResult {
  readonly decisionId: string;
  readonly action: TriageAction;
  readonly status: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE" | "UNRESOLVED";
  readonly provenance: DecisionProvenance | null;
  readonly impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL";
  readonly isLoadBearingProvisional: boolean;
  readonly conformalRiskTier: ConformalRiskTier;
  readonly structuralRiskIndex: number;
  readonly effectiveGrounding: number;
  readonly tauOut: number;
  readonly tauIn: number;
  readonly predictionSetOut: readonly string[];
  readonly predictionSetIn: readonly string[];
  readonly selectedOptionKey: string | null;
  readonly runnerUpOptionKey: string | null;
  readonly dominanceMargin: number;
  readonly clampedProbabilities: Readonly<Record<string, number>>;
  readonly hitlPruningMetadata: HitlPruningMetadata;
  readonly requiresTier2Escalation?: boolean;
  readonly vetoedByNogoodId?: string;
  readonly reason?: string;
}

export interface ComparativeChoiceTriageInput {
  readonly decisionId: string;
  readonly evaluatedByModelId: string;
  readonly wasEscalatedToTier2: boolean;
  readonly conformalRiskTier: ConformalRiskTier;
  readonly candidateOptionKeys: readonly string[];
  readonly rawChoiceProbabilities: Readonly<Record<string, number>>;
  readonly qHatApsCond: number;
  readonly deltaEff: number;
  readonly enablePass2StrictAutoApproval: boolean;
  readonly activeNogoods: readonly ScopedSemanticNogood[];
  readonly provisionalLedger: Readonly<Record<string, DecisionGraphNode>>;
}

export type ComparativeChoiceUnresolvedReason =
  | "SIMPLEX_NORMALIZATION_VIOLATION"
  | "ESCALATE_HITL_NOGOOD"
  | "STRICT_05_DAY1_SAFE_DEFAULT"
  | "PASS2_TIER_NOT_AUTO_APPROVABLE"
  | "EQUALLY_VIABLE_USER_PREFERENCE"
  | "PASS2_MULTI_OPTION_SET"
  | "PASS2_MARGIN_UNMET";

export interface ComparativeChoiceTriageResult {
  readonly decisionId: string;
  readonly status: "APPROVED_DIRECT" | "UNRESOLVED";
  readonly provenance: "SYSTEM1_PRIMARY_DIRECT" | "SYSTEM1_ESCALATED_DIRECT" | null;
  readonly selectedOptionKey: string | null;
  readonly runnerUpOptionKey: string | null;
  readonly comparativeMargin: number;
  readonly simplexSumZ: number;
  readonly predictionSetChoice: readonly string[];
  readonly normalizedProbabilities: Readonly<Record<string, number>>;
  readonly vetoedByNogoodId?: string;
  readonly reason?: ComparativeChoiceUnresolvedReason;
}

// ============================================================================
// 3. Pure Helpers (Risk-Tier Isolation, Tie-Breaking, Pruning Metadata)
// ============================================================================

function clampUnit(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function clampDeltaEff(deltaEff: number): number {
  if (!Number.isFinite(deltaEff)) return 0;
  return Math.max(0, Math.min(DRIFT_MAX_DELTA, deltaEff));
}

function compareScoredDescending(
  a: { readonly key: string; readonly prob: number },
  b: { readonly key: string; readonly prob: number }
): number {
  if (b.prob !== a.prob) return b.prob - a.prob;
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}

function escalateTierOnce(tier: ConformalRiskTier): ConformalRiskTier {
  if (tier === "RELAXED_20") return "MODERATE_10";
  return "STRICT_05";
}

function computeRiskIsolation(input: NoulTriageInput): {
  readonly structuralRiskIndex: number;
  readonly impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL";
  readonly isLoadBearingProvisional: boolean;
  readonly conformalRiskTier: ConformalRiskTier;
} {
  const c = Number.isFinite(input.couplingLevel) ? Math.max(0, input.couplingLevel) : 0;
  const r = Number.isFinite(input.rollbackCost) ? Math.max(0, input.rollbackCost) : 0;
  const wCtx = Number.isFinite(input.wContextBaseTotal) ? Math.max(0, input.wContextBaseTotal) : 0;

  const structuralRiskIndex = Math.min(
    2,
    Math.max(c, r, (c + r) / 1.8) + 0.25 * (wCtx / 100)
  );
  const impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL" =
    structuralRiskIndex >= 1.5 ? "CORE_ARCHITECTURAL" : "PERIPHERAL";
  const isLoadBearingProvisional = impactTier === "CORE_ARCHITECTURAL";

  let conformalRiskTier: ConformalRiskTier;
  if (structuralRiskIndex >= 1.5 || input.isReopenedDecision) {
    conformalRiskTier = "STRICT_05";
  } else if (structuralRiskIndex >= 1.0) {
    conformalRiskTier = "MODERATE_10";
  } else {
    conformalRiskTier = "RELAXED_20";
  }

  // Transient uncertainty escalation (+1 tier) never mutates permanent impactTier or isLoadBearingProvisional.
  const cConf = Number.isFinite(input.couplingConfidence) ? input.couplingConfidence : 0;
  const rConf = Number.isFinite(input.rollbackConfidence) ? input.rollbackConfidence : 0;
  if (cConf < SCORE_CONFIDENCE_ESCALATION_THRESHOLD || rConf < SCORE_CONFIDENCE_ESCALATION_THRESHOLD) {
    conformalRiskTier = escalateTierOnce(conformalRiskTier);
  }

  return {
    structuralRiskIndex,
    impactTier,
    isLoadBearingProvisional,
    conformalRiskTier,
  };
}

function hasCrossPrimitiveAgreement(
  input: NoulTriageInput,
  noulWinnerKey: string | undefined
): boolean {
  if (!noulWinnerKey || !input.comparativeChoice || input.options.length === 0) {
    return false;
  }

  const choiceCandidates = input.options.map((opt) => {
    const raw = input.comparativeChoice?.[opt.optionKey];
    return {
      key: opt.optionKey,
      prob: raw !== undefined && Number.isFinite(raw) ? Math.max(0, raw) : 0,
    };
  });
  choiceCandidates.sort(compareScoredDescending);
  const choiceWinner = choiceCandidates[0];
  return choiceWinner !== undefined && choiceWinner.prob > 0 && choiceWinner.key === noulWinnerKey;
}

/**
 * Computes non-destructive guarded HITL pruning metadata (REQ-CONF-07, SRS-06 §3.6).
 * Preserves full option visibility when `|C_out| <= 1` and collapses outside-C_out options
 * behind a disclosure control when `|C_out| >= 2`.
 */
export function computeHitlPruningMetadata(
  allOptionKeys: readonly string[],
  predictionSetOut: readonly string[]
): HitlPruningMetadata {
  if (predictionSetOut.length >= 2) {
    const outSet = new Set(predictionSetOut);
    return {
      primaryOptionKeys: [...predictionSetOut],
      collapsedOptionKeys: allOptionKeys.filter((k) => !outSet.has(k)),
    };
  }
  return {
    candidateBadgeOptionKeys: [...predictionSetOut],
  };
}

// ============================================================================
// 4. Pass-1 Independent Noul Triage (REQ-CONF-01, REQ-CONF-03..06)
// ============================================================================

export function triageIndependentNoul(input: NoulTriageInput): NoulTriageResult {
  const {
    structuralRiskIndex,
    impactTier,
    isLoadBearingProvisional,
    conformalRiskTier,
  } = computeRiskIsolation(input);

  // Clamp independent noul marginals into [0, 1] without dividing by (1 - pAbstain).
  const clampedProbabilities: Record<string, number> = {};
  const scoredOptions = input.options.map((opt) => {
    const prob = clampUnit(input.optionViabilityNoul[opt.optionKey] ?? 0, 0);
    clampedProbabilities[opt.optionKey] = prob;
    return { key: opt.optionKey, prob };
  });
  scoredOptions.sort(compareScoredDescending);

  const a1 = scoredOptions[0];
  const a2 = scoredOptions.length > 1 ? scoredOptions[1] : undefined;
  const p1 = a1?.prob ?? 0;
  const p2 = a2?.prob ?? 0;
  const dominanceMargin = Math.max(0, p1 - p2);
  const runnerUpOptionKey = a2 ? a2.key : null;

  // Double-capped thresholds: 0.30 <= tauOut <= tauIn <= 0.98
  const qCfg = input.quantilesByTier[conformalRiskTier];
  const clampedDeltaEff = clampDeltaEff(input.deltaEff);
  const deltaMode = PERMISSION_MODE_OFFSETS[input.permissionMode];

  const tauOutBase = Math.max(TAU_FLOOR, 1 - qCfg.qHatPlus);
  const tauInBase = Math.max(tauOutBase, qCfg.qHatMinus, qCfg.tauInMin);
  const tauOut = Math.min(TAU_UPPER_CAP, Math.max(TAU_FLOOR, tauOutBase - clampedDeltaEff));
  const tauIn = Math.min(TAU_UPPER_CAP, Math.max(tauOut, tauInBase + clampedDeltaEff + deltaMode));

  const predictionSetOut = scoredOptions.filter((o) => o.prob >= tauOut).map((o) => o.key);
  const predictionSetIn = scoredOptions.filter((o) => o.prob > tauIn).map((o) => o.key);

  const allOptionKeys = input.options.map((opt) => opt.optionKey);
  const hitlPruningMetadata = computeHitlPruningMetadata(allOptionKeys, predictionSetOut);

  // Gate 1: Body-level evidence grounding cap
  const gNorm = clampUnit(input.normalizedEvidenceGrounding, 0);
  const effectiveGrounding =
    input.bodyEvidenceCount === 0 ? Math.min(gNorm, BODY_GROUNDING_CAP) : gNorm;

  const baseResult = {
    decisionId: input.decisionId,
    impactTier,
    isLoadBearingProvisional,
    conformalRiskTier,
    structuralRiskIndex,
    effectiveGrounding,
    tauOut,
    tauIn,
    predictionSetOut,
    predictionSetIn,
    runnerUpOptionKey,
    dominanceMargin,
    clampedProbabilities,
    hitlPruningMetadata,
  } as const;

  // Gate 2: Vacuum / Joint Grounding Gate
  const pAbstain = clampUnit(input.pAbstain, 1);
  const jointGrounding = (1 - pAbstain) * effectiveGrounding;
  if (
    p1 < TAU_FLOOR ||
    pAbstain >= TAU_ABSTAIN ||
    effectiveGrounding < MIN_EVIDENCE_GROUNDING ||
    jointGrounding < MIN_EVIDENCE_GROUNDING
  ) {
    if (input.revalidationOrigin === "ATMS_STALE_RESCORE") {
      if (!input.alreadyRegeneratedInTurn) {
        return {
          ...baseResult,
          action: "REGENERATE_OPTION_SPACE",
          status: "UNRESOLVED",
          provenance: null,
          selectedOptionKey: null,
          reason: "ATMS_STALE_VACUUM_REGENERATE",
        };
      }
      return {
        ...baseResult,
        action: "ESCALATE_HITL_VACUUM",
        status: "UNRESOLVED",
        provenance: null,
        selectedOptionKey: null,
        reason: "ATMS_STALE_VACUUM_EXHAUSTED",
      };
    }

    if (input.requiresUserPreference >= PREFERENCE_ESCALATION_THRESHOLD) {
      return {
        ...baseResult,
        action: "ESCALATE_HITL_PREFERENCE",
        status: "UNRESOLVED",
        provenance: null,
        selectedOptionKey: null,
        reason: "REQUIRES_USER_PREFERENCE",
      };
    }

    if (input.canTriggerSearchLoop) {
      return {
        ...baseResult,
        action: "TRIGGER_SEARCH_LOOP",
        status: "UNRESOLVED",
        provenance: null,
        selectedOptionKey: null,
        reason: "EPISTEMIC_VACUUM_SEARCH",
      };
    }

    return {
      ...baseResult,
      action: "ESCALATE_HITL_VACUUM",
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "EPISTEMIC_VACUUM_HITL",
    };
  }

  // Gate 3: ScopedSemanticNogood Hard Veto (a_(1) and every a_k in C_out in descending order)
  const nogoodCheckOrder = a1
    ? [a1.key, ...predictionSetOut.filter((k) => k !== a1.key)]
    : [...predictionSetOut];
  for (const candidateKey of nogoodCheckOrder) {
    const violated = findViolatedActiveNogood(
      input.decisionId,
      candidateKey,
      input.activeNogoods,
      input.provisionalLedger
    );
    if (violated) {
      return {
        ...baseResult,
        action: "ESCALATE_HITL_NOGOOD",
        status: "UNRESOLVED",
        provenance: null,
        selectedOptionKey: null,
        vetoedByNogoodId: violated.nogoodId,
        reason: "ESCALATE_HITL_NOGOOD",
      };
    }
  }

  // Gate 4: Overconfidence Alarm & Workspace Conflict Gate
  if (p1 > OVERCONFIDENCE_PROB_THRESHOLD && effectiveGrounding < OVERCONFIDENCE_GROUNDING_THRESHOLD) {
    return {
      ...baseResult,
      action: "ESCALATE_HITL_OVERCONFIDENCE",
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "OVERCONFIDENCE_ALARM",
    };
  }

  if (input.hasConflictingWorkspaceEvidence >= CONFLICT_ESCALATION_THRESHOLD) {
    return {
      ...baseResult,
      action: "ESCALATE_HITL_CONFLICT",
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "CONFLICTING_WORKSPACE_EVIDENCE",
    };
  }

  const crossPrimitiveAgreed = hasCrossPrimitiveAgreement(input, a1?.key);

  // Approval Rule 1: APPROVE_DIRECT
  if (
    a1 !== undefined &&
    predictionSetIn.length === 1 &&
    predictionSetOut.length === 1 &&
    dominanceMargin >= PASS1_DIRECT_MARGIN &&
    crossPrimitiveAgreed
  ) {
    return {
      ...baseResult,
      action: "APPROVE_DIRECT",
      status: "APPROVED_DIRECT",
      provenance: "SYSTEM1_PRIMARY_DIRECT",
      selectedOptionKey: a1.key,
    };
  }

  // Approval Rule 2: APPROVE_CONSERVATIVE (RELAXED_20 && !isReopenedDecision only)
  if (
    a1 !== undefined &&
    conformalRiskTier === "RELAXED_20" &&
    !input.isReopenedDecision &&
    predictionSetOut.length >= 1 &&
    predictionSetOut.length <= 2 &&
    dominanceMargin >= PASS1_CONSERVATIVE_MARGIN
  ) {
    return {
      ...baseResult,
      action: "APPROVE_CONSERVATIVE",
      status: "APPROVED_CONSERVATIVE",
      provenance: "SYSTEM1_CONSERVATIVE",
      isLoadBearingProvisional: false,
      selectedOptionKey: a1.key,
    };
  }

  // Escalation Rule 3: Pass-2 Comparative Choice when |C_out| >= 1
  if (predictionSetOut.length >= 1) {
    const jaggedEscalation = input.crossPrimitiveJaggednessDowngraded === true && !crossPrimitiveAgreed;
    return {
      ...baseResult,
      action: "ESCALATE_PASS2_COMPARATIVE",
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      ...(jaggedEscalation ? { requiresTier2Escalation: true } : {}),
      reason: jaggedEscalation
        ? "CROSS_PRIMITIVE_JAGGEDNESS_ESCALATION"
        : "PASS1_ESCALATED_TO_PASS2",
    };
  }

  // Escalation Rule 4: Direct HITL when |C_out| === 0 (and p_1 >= 0.30)
  if (input.requiresUserPreference >= PREFERENCE_ESCALATION_THRESHOLD) {
    return {
      ...baseResult,
      action: "ESCALATE_HITL_PREFERENCE",
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "REQUIRES_USER_PREFERENCE",
    };
  }

  return {
    ...baseResult,
    action: "ESCALATE_HITL_AMBIGUOUS",
    status: "UNRESOLVED",
    provenance: null,
    selectedOptionKey: null,
    reason: "EMPTY_PREDICTION_SET_OUT",
  };
}

// ============================================================================
// 5. Pass-2 Comparative Choice Triage (REQ-CONF-02, REQ-NOGOOD-05)
// ============================================================================

export function triageComparativeChoice(
  input: ComparativeChoiceTriageInput
): ComparativeChoiceTriageResult {
  const universeKeys: string[] = [];
  const seen = new Set<string>();
  for (const key of input.candidateOptionKeys) {
    if (!seen.has(key)) {
      seen.add(key);
      universeKeys.push(key);
    }
  }
  if (!seen.has(EQUALLY_VIABLE_PREFERENCE_KEY)) {
    universeKeys.push(EQUALLY_VIABLE_PREFERENCE_KEY);
  }

  // Strict Simplex Z Check (Fail-Closed)
  let hasMalformed = false;
  let simplexSumZ = 0;
  const nonNegRaw: Record<string, number> = {};
  for (const key of universeKeys) {
    const raw = input.rawChoiceProbabilities[key];
    if (raw !== undefined && !Number.isFinite(raw)) {
      hasMalformed = true;
      break;
    }
    const clampedNonNeg = raw !== undefined ? Math.max(0, raw) : 0;
    nonNegRaw[key] = clampedNonNeg;
    simplexSumZ += clampedNonNeg;
  }

  if (
    input.candidateOptionKeys.length === 0 ||
    hasMalformed ||
    !Number.isFinite(simplexSumZ) ||
    simplexSumZ <= SIMPLEX_Z_MIN_EPS ||
    Math.abs(simplexSumZ - 1) > SIMPLEX_Z_TOLERANCE + 1e-12
  ) {
    return {
      decisionId: input.decisionId,
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      runnerUpOptionKey: null,
      comparativeMargin: 0,
      simplexSumZ: Number.isFinite(simplexSumZ) ? simplexSumZ : Number.NaN,
      predictionSetChoice: [],
      normalizedProbabilities: {},
      reason: "SIMPLEX_NORMALIZATION_VIOLATION",
    };
  }

  const normalizedProbabilities: Record<string, number> = {};
  const sorted = universeKeys.map((key) => {
    const prob = (nonNegRaw[key] ?? 0) / simplexSumZ;
    normalizedProbabilities[key] = prob;
    return { key, prob };
  });
  sorted.sort(compareScoredDescending);

  const a1 = sorted[0];
  const a2 = sorted.length > 1 ? sorted[1] : undefined;
  const comparativeMargin = Math.max(0, (a1?.prob ?? 0) - (a2?.prob ?? 0));
  const runnerUpOptionKey = a2 ? a2.key : null;

  // Deterministic Midpoint APS (u = 0.5, lambda = 0, natural cap 1.0)
  const clampedDeltaEff = clampDeltaEff(input.deltaEff);
  const qHatApsCond = Number.isFinite(input.qHatApsCond) ? Math.max(0, input.qHatApsCond) : 0;
  const apsThreshold = Math.min(1.0, qHatApsCond + 0.8 * clampedDeltaEff);

  const predictionSetChoice: string[] = [];
  let prefixSum = 0;
  for (let r = 0; r < sorted.length; r += 1) {
    const item = sorted[r];
    const eAps = prefixSum + 0.5 * item.prob;
    if (r === 0 || eAps <= apsThreshold) {
      predictionSetChoice.push(item.key);
    }
    prefixSum += item.prob;
  }

  const basePass2Result = {
    decisionId: input.decisionId,
    runnerUpOptionKey,
    comparativeMargin,
    simplexSumZ,
    predictionSetChoice,
    normalizedProbabilities,
  } as const;

  // Guard 1: EQUALLY_VIABLE_USER_PREFERENCE top rank
  if (!a1 || a1.key === EQUALLY_VIABLE_PREFERENCE_KEY) {
    return {
      ...basePass2Result,
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "EQUALLY_VIABLE_USER_PREFERENCE",
    };
  }

  // Guard 2: Defense-in-depth ScopedSemanticNogood hard veto
  const violated = findViolatedActiveNogood(
    input.decisionId,
    a1.key,
    input.activeNogoods,
    input.provisionalLedger
  );
  if (violated) {
    return {
      ...basePass2Result,
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      vetoedByNogoodId: violated.nogoodId,
      reason: "ESCALATE_HITL_NOGOOD",
    };
  }

  // Guard 3: Day-1 Safe Default for STRICT_05
  if (input.conformalRiskTier === "STRICT_05" && !input.enablePass2StrictAutoApproval) {
    return {
      ...basePass2Result,
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "STRICT_05_DAY1_SAFE_DEFAULT",
    };
  }

  // Guard 4: Block RELAXED_20 Pass-2 auto-approval
  if (input.conformalRiskTier === "RELAXED_20") {
    return {
      ...basePass2Result,
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "PASS2_TIER_NOT_AUTO_APPROVABLE",
    };
  }

  // Auto-approval criteria
  const pPref = normalizedProbabilities[EQUALLY_VIABLE_PREFERENCE_KEY] ?? 0;
  if (pPref >= PASS2_PREF_MAX_PROB) {
    return {
      ...basePass2Result,
      status: "UNRESOLVED",
      provenance: null,
      selectedOptionKey: null,
      reason: "EQUALLY_VIABLE_USER_PREFERENCE",
    };
  }

  const requiredMargin =
    input.conformalRiskTier === "STRICT_05"
      ? PASS2_STRICT_BASE_MARGIN + clampedDeltaEff
      : PASS2_MODERATE_BASE_MARGIN + 0.5 * clampedDeltaEff;

  if (predictionSetChoice.length === 1 && comparativeMargin >= requiredMargin) {
    return {
      ...basePass2Result,
      status: "APPROVED_DIRECT",
      provenance: input.wasEscalatedToTier2
        ? "SYSTEM1_ESCALATED_DIRECT"
        : "SYSTEM1_PRIMARY_DIRECT",
      selectedOptionKey: a1.key,
    };
  }

  return {
    ...basePass2Result,
    status: "UNRESOLVED",
    provenance: null,
    selectedOptionKey: null,
    reason: predictionSetChoice.length > 1 ? "PASS2_MULTI_OPTION_SET" : "PASS2_MARGIN_UNMET",
  };
}

// ============================================================================
// 6. Legacy v1 Continuity & @deprecated Compatibility Facades (Remove Phase 5)
// ============================================================================

export interface EvaluatedAlternativeRecord {
  optionKey: string;
  neutralSummary: string;
  rationaleAndPremises: string;
  technicalConstraints?: string[];
  normalizedProbability?: number;
}

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 */
export interface DecisionItemEvaluationInput {
  decisionId: string;
  topicSlug: string;
  questionPrompt: string;
  conceptTags: string[];
  evidenceGrounding: number; // [0, 1]
  couplingLevel: number; // [0, 2]
  rollbackCost: number; // [0, 2]
  probabilities: Record<string, number>; // optionKey -> probability, including "insufficient_evidence"
  options: Array<{
    optionKey: string;
    neutralSummary: string;
    rationaleAndPremises?: string;
    technicalConstraints?: string[];
  }>;
  dependsOnDecisionIds?: string[];
  affectedSections?: Array<{ fileId: string; headingSlug: string }>;
}

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 */
export interface ConformalClassificationResult {
  decisionId: string;
  topicSlug: string;
  questionPrompt: string;
  conceptTags: string[];
  status: "APPROVED_DIRECT" | "APPROVED_CONSERVATIVE" | "UNRESOLVED";
  impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL";
  isLoadBearing: boolean;
  selectedOptionKey: string | null;
  selectionRationale: string;
  runnerUpOptionKey: string | null;
  evaluatedAlternatives: EvaluatedAlternativeRecord[];
  predictionSetCore: string[];
  predictionSetPeriph: string[];
  dominanceMargin: number;
  evidenceGrounding: number;
  reason?: string;
  readonly wasEscalatedToTier2?: boolean;
}

const EPSILON = 1e-9;
const ABSTENTION_KEY = "insufficient_evidence";
const DIRECT_APPROVAL_MARGIN = 0.25;
const CONSERVATIVE_APPROVAL_MARGIN = 0.15;

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 * Classifies a decision item deterministically using Conformal Adaptive Prediction Sets (APS).
 */
export function classifyDecisionConformalAPS(
  input: DecisionItemEvaluationInput,
  priors: { qHatCore05: number; qHatPeriph20: number }
): ConformalClassificationResult {
  // Step 2 (Structural Impact Index) evaluated early to tag all outcome paths
  const isCore = input.couplingLevel >= 1.5 || input.rollbackCost >= 1.5;
  const impactTier: "CORE_ARCHITECTURAL" | "PERIPHERAL" = isCore
    ? "CORE_ARCHITECTURAL"
    : "PERIPHERAL";
  const isLoadBearing = impactTier === "CORE_ARCHITECTURAL";

  // Step 1: Abstention Gate & Normalization
  const pAbstain = input.probabilities[ABSTENTION_KEY] ?? 0;
  const denom = 1 - pAbstain;

  if (pAbstain >= TAU_ABSTAIN || input.evidenceGrounding < MIN_EVIDENCE_GROUNDING || denom <= 1e-6) {
    const evaluatedAlternatives: EvaluatedAlternativeRecord[] = input.options.map((opt) => ({
      optionKey: opt.optionKey,
      neutralSummary: opt.neutralSummary,
      rationaleAndPremises:
        opt.rationaleAndPremises ?? (opt.technicalConstraints?.join("; ") || ""),
      ...(opt.technicalConstraints ? { technicalConstraints: [...opt.technicalConstraints] } : {}),
      normalizedProbability: denom > 1e-6 ? (input.probabilities[opt.optionKey] ?? 0) / denom : 0,
    }));

    return {
      decisionId: input.decisionId,
      topicSlug: input.topicSlug,
      questionPrompt: input.questionPrompt,
      conceptTags: [...input.conceptTags],
      status: "UNRESOLVED",
      impactTier,
      isLoadBearing,
      selectedOptionKey: null,
      selectionRationale:
        "Decision unresolved: abstention gate triggered due to insufficient evidence or low evidence grounding.",
      runnerUpOptionKey: null,
      evaluatedAlternatives,
      predictionSetCore: [],
      predictionSetPeriph: [],
      dominanceMargin: 0,
      evidenceGrounding: input.evidenceGrounding,
      reason: "INSUFFICIENT_EVIDENCE_OR_GROUNDING",
    };
  }

  // Normalize valid option probabilities: \tilde{p}(a_k) = p(a_k) / (1 - p_abstain)
  const scoredOptions = input.options.map((opt) => {
    const rawP = input.probabilities[opt.optionKey] ?? 0;
    const normProb = rawP / denom;
    const nonconformityScore = 1 - normProb;
    const rationale =
      opt.rationaleAndPremises ?? (opt.technicalConstraints?.join("; ") || "");
    return {
      optionKey: opt.optionKey,
      neutralSummary: opt.neutralSummary,
      rationaleAndPremises: rationale,
      ...(opt.technicalConstraints ? { technicalConstraints: [...opt.technicalConstraints] } : {}),
      normProb,
      nonconformityScore,
    };
  });

  // Step 3: Top-2 Probability Dominance Margin
  const sortedOptions = [...scoredOptions].sort((a, b) => b.normProb - a.normProb);
  const a1 = sortedOptions[0];
  const a2 = sortedOptions.length > 1 ? sortedOptions[1] : undefined;
  const p1 = a1 ? a1.normProb : 0;
  const p2 = a2 ? a2.normProb : 0;
  const dominanceMargin = Math.max(0, p1 - p2);

  // Step 4: Conformal Prediction Set
  const predictionSetCore = sortedOptions
    .filter((opt) => opt.nonconformityScore <= priors.qHatCore05 + EPSILON)
    .map((opt) => opt.optionKey);

  const predictionSetPeriph = sortedOptions
    .filter((opt) => opt.nonconformityScore <= priors.qHatPeriph20 + EPSILON)
    .map((opt) => opt.optionKey);

  // Evaluated alternatives preserving original option ordering
  const evaluatedAlternatives: EvaluatedAlternativeRecord[] = input.options.map((opt) => {
    const scored = scoredOptions.find((s) => s.optionKey === opt.optionKey);
    return {
      optionKey: opt.optionKey,
      neutralSummary: opt.neutralSummary,
      rationaleAndPremises:
        scored?.rationaleAndPremises ??
        opt.rationaleAndPremises ??
        (opt.technicalConstraints?.join("; ") || ""),
      ...(opt.technicalConstraints ? { technicalConstraints: [...opt.technicalConstraints] } : {}),
      normalizedProbability: scored?.normProb ?? 0,
    };
  });

  const runnerUpKey = a2 ? a2.optionKey : null;

  // Step 5: Deterministic Classification Rules
  // Rule 1: Direct Full Approval (APPROVED_DIRECT)
  if (predictionSetCore.length === 1 && dominanceMargin >= DIRECT_APPROVAL_MARGIN) {
    return {
      decisionId: input.decisionId,
      topicSlug: input.topicSlug,
      questionPrompt: input.questionPrompt,
      conceptTags: [...input.conceptTags],
      status: "APPROVED_DIRECT",
      impactTier,
      isLoadBearing: true,
      selectedOptionKey: a1.optionKey,
      selectionRationale: a1.rationaleAndPremises || a1.neutralSummary,
      runnerUpOptionKey: runnerUpKey,
      evaluatedAlternatives,
      predictionSetCore,
      predictionSetPeriph,
      dominanceMargin,
      evidenceGrounding: input.evidenceGrounding,
    };
  }

  // Rule 2: Conditional Conservative Approval (APPROVED_CONSERVATIVE)
  // STRICT INVARIANT: Prohibited if impactTier == "CORE_ARCHITECTURAL"!
  if (
    impactTier === "PERIPHERAL" &&
    predictionSetPeriph.length >= 1 &&
    predictionSetPeriph.length <= 2 &&
    dominanceMargin >= CONSERVATIVE_APPROVAL_MARGIN
  ) {
    return {
      decisionId: input.decisionId,
      topicSlug: input.topicSlug,
      questionPrompt: input.questionPrompt,
      conceptTags: [...input.conceptTags],
      status: "APPROVED_CONSERVATIVE",
      impactTier: "PERIPHERAL",
      isLoadBearing: false,
      selectedOptionKey: a1.optionKey,
      selectionRationale: a1.rationaleAndPremises || a1.neutralSummary,
      runnerUpOptionKey: runnerUpKey,
      evaluatedAlternatives,
      predictionSetCore,
      predictionSetPeriph,
      dominanceMargin,
      evidenceGrounding: input.evidenceGrounding,
    };
  }

  // Rule 3: Escalation / Ambiguity (UNRESOLVED)
  let unresolvedReason = "CONFORMAL_THRESHOLD_UNMET";
  let explanation = "Decision unresolved: conformal prediction set criteria or dominance margin threshold not satisfied for automated approval.";

  if (impactTier === "CORE_ARCHITECTURAL" && predictionSetCore.length > 1) {
    unresolvedReason = "MULTI_OPTION_CORE_PREDICTION_SET";
    explanation = `Core architectural decision requires single prediction set member (|C_core| = 1), but got |C_core| = ${predictionSetCore.length}.`;
  } else if (dominanceMargin < CONSERVATIVE_APPROVAL_MARGIN) {
    unresolvedReason = "INSUFFICIENT_DOMINANCE_MARGIN";
    explanation = `Dominance margin (${dominanceMargin.toFixed(3)}) fell below minimal significance threshold.`;
  }

  return {
    decisionId: input.decisionId,
    topicSlug: input.topicSlug,
    questionPrompt: input.questionPrompt,
    conceptTags: [...input.conceptTags],
    status: "UNRESOLVED",
    impactTier,
    isLoadBearing,
    selectedOptionKey: null,
    selectionRationale: explanation,
    runnerUpOptionKey: runnerUpKey,
    evaluatedAlternatives,
    predictionSetCore,
    predictionSetPeriph,
    dominanceMargin,
    evidenceGrounding: input.evidenceGrounding,
    reason: unresolvedReason,
  };
}
