/**
 * Offline Paired Calibration Governance, Dual-Layer userId Drift Monitor,
 * and Silent Auxiliary Telemetry Store (SRS-06 §4, ADR-022).
 *
 * Implements:
 * - Fail-closed startup validation of offline paired calibration tables (`REQ-CAL-01`)
 * - Gate #6 locale partition lookup (`en` / `ar` / `mixed` -> `unified` fallback)
 * - Dual-layer `userId`-bound purified drift monitor (`REQ-CAL-02..03`):
 *   - Global layer (`N = 100`, `n >= 20`, Sybil cap `<= 5` events per `userId`)
 *   - Local user layer (`N = 50`, `n >= 20`, zero cross-user contagion)
 *   - `Anti-Ratchet` monotonic decay via `CLEAN_IN_COUT_HITL` (`isError: false`)
 * - Silent auxiliary telemetry & Gate #4 (`REQ-CAL-04..06`) with zero auto-tightening
 * - Temporary Phase 4->5 `@deprecated` compatibility facades (remove in Phase 5)
 */

import modelsConfig from "@/config/models.config.json";
import { REDIS_KEYS } from "@/lib/metering/constants";
import type {
  LocaleCalibrationPartition,
  ModelOfflineCalibrationTable,
  ModelRegistryEntry,
} from "@/lib/metering/derivation";
import { isRedisConfigured, redis } from "@/lib/redis";

export type {
  OfflineTierQuantileEntry,
  LocaleCalibrationPartition,
  ModelOfflineCalibrationTable,
} from "@/lib/metering/derivation";

export type SystemOneLocale = "ar" | "en" | "mixed";
export type ConformalRiskTier = "STRICT_05" | "MODERATE_10" | "RELAXED_20";

export const DRIFT_MAX_DELTA = 0.12;
export const GLOBAL_DRIFT_WINDOW_SIZE = 100;
export const GLOBAL_DRIFT_MIN_ACTIVATION_COUNT = 20;
export const GLOBAL_SYBIL_MAX_EVENTS_PER_USER = 5;
export const USER_DRIFT_WINDOW_SIZE = 50;
export const USER_DRIFT_MIN_ACTIVATION_COUNT = 20;
export const NOMINAL_TARGET_ERROR_RATE = 0.05;
export const DRIFT_LCB_Z_SCORE = 1.28;
export const DRIFT_TIGHTENING_GAIN = 0.5;

export const AUXILIARY_TELEMETRY_WINDOW_SIZE = 50;
export const AUXILIARY_TELEMETRY_MIN_SAMPLES = 20;
export const AUXILIARY_COUT_MISS_THRESHOLD = 0.15;
export const AUXILIARY_UNRESOLVED_RATE_THRESHOLD = 0.35;
export const GATE4_ERROR_RATE_THRESHOLD = 0.15;
export const GATE4_CONSECUTIVE_WINDOWS_THRESHOLD = 2;

export interface EffectiveDriftDeltaResult {
  readonly deltaGlobal: number;
  readonly deltaUser: number;
  readonly deltaEff: number;
  readonly globalSampleCount: number;
  readonly userSampleCount: number;
}

export interface PurifiedDriftObservation {
  readonly modelId: string;
  readonly userId: string;
  readonly decisionId: string;
  readonly eventKind:
    | "COUT_COVERAGE_MISS"
    | "MODEL_ASSESSMENT_ERROR"
    | "CLEAN_IN_COUT_HITL";
  readonly isError: boolean;
  readonly timestampMs: number;
}

export interface AuxiliaryTelemetryEvent {
  readonly modelId: string;
  readonly kind: "HITL_RESOLUTION" | "NODE5_BATCH_OUTCOME";
  readonly isOutsideCout?: boolean;
  readonly unresolvedCount?: number;
  readonly evaluatedCount?: number;
  readonly timestampMs: number;
}

export interface ModelRecalibrationAlert {
  readonly alertCode:
    | "AUXILIARY_COUT_MISS_SPIKE"
    | "UNRESOLVED_RATE_SPIKE"
    | "GATE4_DRIFT_CEILING_PERSISTED";
  readonly modelId: string;
  readonly observedRate: number;
  readonly threshold: number;
  readonly windowSize: number;
  readonly consecutiveWindows?: number;
  readonly emittedAt: string;
}

export interface ICalibrationStoreV2 {
  validateOfflineCalibrationTable(table: ModelOfflineCalibrationTable): void;
  getOfflineQuantiles(
    modelId: string,
    locale: SystemOneLocale
  ): LocaleCalibrationPartition & {
    readonly crossPrimitiveJaggednessDowngraded: boolean;
  };
  recordDriftObservation(event: PurifiedDriftObservation): Promise<void>;
  getEffectiveDriftDelta(
    modelId: string,
    userId: string
  ): Promise<EffectiveDriftDeltaResult>;
  recordAuxiliaryTelemetry(
    event: AuxiliaryTelemetryEvent
  ): ModelRecalibrationAlert | null;
}

interface DriftWindowEntry {
  readonly userId: string;
  readonly isError: boolean;
  readonly timestampMs: number;
}

interface AuxiliaryTelemetryState {
  hitlOutcomes: boolean[];
  /** Disjoint Gate #4 window buffer; cleared each time a full window completes. */
  gate4EpochOutcomes: boolean[];
  batchOutcomes: Array<{ readonly unresolvedCount: number; readonly evaluatedCount: number }>;
  gate4ConsecutiveWindows: number;
}

function assertFiniteNumber(value: unknown, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid offline calibration value for '${label}': expected finite number.`);
  }
}

function validatePartition(
  modelId: string,
  partitionName: string,
  partition: LocaleCalibrationPartition
): void {
  const { tiers, qHatApsCond } = partition;
  const tierNames: readonly ConformalRiskTier[] = [
    "STRICT_05",
    "MODERATE_10",
    "RELAXED_20",
  ];

  for (const tierName of tierNames) {
    const entry = tiers[tierName];
    if (!entry) {
      throw new Error(
        `Offline calibration table for '${modelId}' (${partitionName}) is missing tier '${tierName}'.`
      );
    }
    assertFiniteNumber(entry.qHatPlus, `${modelId}.${partitionName}.${tierName}.qHatPlus`);
    assertFiniteNumber(entry.qHatMinus, `${modelId}.${partitionName}.${tierName}.qHatMinus`);
    assertFiniteNumber(entry.tauInMin, `${modelId}.${partitionName}.${tierName}.tauInMin`);
  }

  if (
    tiers.STRICT_05.qHatPlus < tiers.MODERATE_10.qHatPlus ||
    tiers.MODERATE_10.qHatPlus < tiers.RELAXED_20.qHatPlus
  ) {
    throw new Error(
      `Offline calibration monotonicity violation for '${modelId}' (${partitionName}): ` +
        `qHatPlus must satisfy STRICT_05 >= MODERATE_10 >= RELAXED_20.`
    );
  }

  if (
    tiers.STRICT_05.qHatMinus < tiers.MODERATE_10.qHatMinus ||
    tiers.MODERATE_10.qHatMinus < tiers.RELAXED_20.qHatMinus
  ) {
    throw new Error(
      `Offline calibration monotonicity violation for '${modelId}' (${partitionName}): ` +
        `qHatMinus must satisfy STRICT_05 >= MODERATE_10 >= RELAXED_20.`
    );
  }

  assertFiniteNumber(qHatApsCond, `${modelId}.${partitionName}.qHatApsCond`);
  if (qHatApsCond < 0 || qHatApsCond > 1.0) {
    throw new Error(
      `Offline calibration bounds violation for '${modelId}' (${partitionName}): ` +
        `qHatApsCond (${qHatApsCond}) must be within [0, 1.0].`
    );
  }
}

/**
 * Validates an offline paired calibration table fail-closed against monotonic
 * quantile ordering and bounded conditional APS quantile invariants (REQ-CAL-01).
 */
export function validateOfflineCalibrationTable(
  table: ModelOfflineCalibrationTable
): void {
  if (!table || typeof table.modelId !== "string" || !table.unified) {
    throw new Error("Invalid offline calibration table: missing modelId or unified partition.");
  }

  validatePartition(table.modelId, "unified", table.unified);

  if (table.localePartitions) {
    validatePartition(table.modelId, "localePartitions.en", table.localePartitions.en);
    validatePartition(table.modelId, "localePartitions.ar", table.localePartitions.ar);
  }
}

/**
 * Computes single-layer drift tightening delta using one-sided 90% LCB (`z = 1.28`)
 * over a bounded sliding window (REQ-CAL-03).
 */
export function computeLayerDelta(
  entries: ReadonlyArray<{ readonly isError: boolean }>,
  minActivationCount: number
): {
  readonly delta: number;
  readonly errorRate: number;
  readonly lowerConfidenceBound: number;
  readonly sampleCount: number;
} {
  const sampleCount = entries.length;
  if (sampleCount < minActivationCount) {
    return { delta: 0, errorRate: 0, lowerConfidenceBound: 0, sampleCount };
  }
  const errors = entries.reduce((acc, e) => acc + (e.isError ? 1 : 0), 0);
  const errorRate = errors / sampleCount;
  const se = Math.sqrt((errorRate * (1 - errorRate)) / sampleCount);
  const lowerConfidenceBound = Math.max(0, errorRate - DRIFT_LCB_Z_SCORE * se);
  const excess = Math.max(0, lowerConfidenceBound - NOMINAL_TARGET_ERROR_RATE);
  const delta = Math.min(DRIFT_MAX_DELTA, excess * DRIFT_TIGHTENING_GAIN);
  return { delta, errorRate, lowerConfidenceBound, sampleCount };
}

/**
 * Combines global and per-user drift deltas into bounded effective tightening (REQ-CAL-03).
 */
export function computeEffectiveDelta(
  deltaGlobal: number,
  deltaUser: number
): number {
  return Math.min(DRIFT_MAX_DELTA, Math.max(0, deltaGlobal, deltaUser));
}

function parseDriftEntries(raw: unknown): DriftWindowEntry[] | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed)) {
    return null;
  }
  const valid: DriftWindowEntry[] = [];
  for (const item of parsed) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as DriftWindowEntry).userId === "string" &&
      typeof (item as DriftWindowEntry).isError === "boolean" &&
      typeof (item as DriftWindowEntry).timestampMs === "number"
    ) {
      valid.push({
        userId: (item as DriftWindowEntry).userId,
        isError: (item as DriftWindowEntry).isError,
        timestampMs: (item as DriftWindowEntry).timestampMs,
      });
    }
  }
  return valid;
}

// Fail-closed startup validation of all registered offline calibration tables.
const registryModels = (
  modelsConfig as unknown as { models?: Record<string, ModelRegistryEntry> }
).models;
if (registryModels) {
  for (const entry of Object.values(registryModels)) {
    if (entry?.offlineCalibration) {
      validateOfflineCalibrationTable(entry.offlineCalibration);
    }
  }
}

// ============================================================================
// Temporary Phase 4->5 @deprecated Compatibility Facades (remove in Phase 5)
// ============================================================================

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 * Superseded by `ModelOfflineCalibrationTable`.
 */
export interface CalibrationPriors {
  qHatCore05: number;
  qHatPeriph20: number;
}

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 */
export const CALIBRATION_WINDOW_CAPACITY = 200;

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 */
export const MIN_EMPIRICAL_WINDOW_SIZE = 20;

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 */
export const DEFAULT_FALLBACK_PRIORS: CalibrationPriors = {
  qHatCore05: 0.22,
  qHatPeriph20: 0.42,
};

const LEGACY_STATIC_PRIORS: Readonly<Record<string, CalibrationPriors>> = {
  "openai/gpt-6-luna-decisions": { qHatCore05: 0.22, qHatPeriph20: 0.42 },
  "microsoft/decision-1": { qHatCore05: 0.22, qHatPeriph20: 0.42 },
  "typesafe/jev-1.13": { qHatCore05: 0.08, qHatPeriph20: 0.22 },
  "fastino/glide": { qHatCore05: 0.09, qHatPeriph20: 0.24 },
};

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 * Retrieves legacy static bootstrap priors.
 */
export function getStaticPriors(modelId: string): CalibrationPriors {
  const models = modelsConfig.models as Record<
    string,
    { calibrationPriors?: CalibrationPriors | null } | undefined
  >;
  const modelEntry = models[modelId];

  if (modelEntry?.calibrationPriors) {
    return {
      qHatCore05: modelEntry.calibrationPriors.qHatCore05,
      qHatPeriph20: modelEntry.calibrationPriors.qHatPeriph20,
    };
  }

  const legacy = LEGACY_STATIC_PRIORS[modelId];
  if (legacy) {
    return { ...legacy };
  }

  return { ...DEFAULT_FALLBACK_PRIORS };
}

/**
 * CalibrationStore manages offline paired calibration validation, Gate #6 locale lookup,
 * dual-layer `userId`-bound drift monitoring, and silent auxiliary telemetry.
 */
export class CalibrationStore implements ICalibrationStoreV2 {
  private inMemoryWindows: Map<string, number[]> = new Map();
  private globalDriftWindows: Map<string, DriftWindowEntry[]> = new Map();
  private userDriftWindows: Map<string, DriftWindowEntry[]> = new Map();
  private auxiliaryTelemetry: Map<string, AuxiliaryTelemetryState> = new Map();
  private emittedAlerts: Map<string, ModelRecalibrationAlert[]> = new Map();
  private capacity: number;
  private minWindowSize: number;

  constructor(
    capacity = CALIBRATION_WINDOW_CAPACITY,
    minWindowSize = MIN_EMPIRICAL_WINDOW_SIZE
  ) {
    this.capacity = capacity;
    this.minWindowSize = minWindowSize;
  }

  private getRedisKey(modelId: string): string {
    return `calibration:window:${modelId}`;
  }

  private getUserDriftMapKey(modelId: string, userId: string): string {
    return `${modelId}\u0000${userId}`;
  }

  validateOfflineCalibrationTable(table: ModelOfflineCalibrationTable): void {
    validateOfflineCalibrationTable(table);
  }

  /**
   * Gate #6 locale partition lookup (`ar`/`mixed` -> `localePartitions.ar`,
   * `en` -> `localePartitions.en`, else `unified`).
   */
  getOfflineQuantiles(
    modelId: string,
    locale: SystemOneLocale
  ): LocaleCalibrationPartition & {
    readonly crossPrimitiveJaggednessDowngraded: boolean;
  } {
    const models = (
      modelsConfig as unknown as { models?: Record<string, ModelRegistryEntry> }
    ).models;
    const entry = models?.[modelId];
    const table = entry?.offlineCalibration;
    if (!table) {
      throw new Error(
        `Offline calibration table not found for model '${modelId}'.`
      );
    }

    validateOfflineCalibrationTable(table);

    let partition: LocaleCalibrationPartition = table.unified;
    if (table.localePartitions) {
      if (locale === "ar" || locale === "mixed") {
        partition = table.localePartitions.ar;
      } else if (locale === "en") {
        partition = table.localePartitions.en;
      }
    }

    return {
      ...partition,
      crossPrimitiveJaggednessDowngraded: Boolean(
        table.crossPrimitiveJaggednessDowngraded
      ),
    };
  }

  private async getOrHydrateGlobalWindow(
    modelId: string
  ): Promise<DriftWindowEntry[]> {
    let globalWindow = this.globalDriftWindows.get(modelId);
    if (!globalWindow) {
      globalWindow = [];
      if (isRedisConfigured()) {
        try {
          const remoteGlobal = await redis.get<unknown>(
            REDIS_KEYS.calibrationDriftGlobal(modelId)
          );
          const parsed = parseDriftEntries(remoteGlobal);
          if (parsed && parsed.length > 0) {
            globalWindow = parsed.slice(-GLOBAL_DRIFT_WINDOW_SIZE);
          }
        } catch {
          // Fallback to empty in-memory window on Redis read failure
        }
      }
      this.globalDriftWindows.set(modelId, globalWindow);
    }
    return globalWindow;
  }

  private async getOrHydrateUserWindow(
    modelId: string,
    userId: string
  ): Promise<DriftWindowEntry[]> {
    const userKey = this.getUserDriftMapKey(modelId, userId);
    let userWindow = this.userDriftWindows.get(userKey);
    if (!userWindow) {
      userWindow = [];
      if (isRedisConfigured()) {
        try {
          const remoteUser = await redis.get<unknown>(
            REDIS_KEYS.calibrationDriftUser(modelId, userId)
          );
          const parsed = parseDriftEntries(remoteUser);
          if (parsed && parsed.length > 0) {
            userWindow = parsed.slice(-USER_DRIFT_WINDOW_SIZE);
          }
        } catch {
          // Fallback to empty in-memory window on Redis read failure
        }
      }
      this.userDriftWindows.set(userKey, userWindow);
    }
    return userWindow;
  }

  /**
   * Records a purified HITL drift observation into both the Global (N=100, Sybil cap<=5/user)
   * and Local User (N=50) sliding windows with non-blocking Redis persistence.
   */
  async recordDriftObservation(event: PurifiedDriftObservation): Promise<void> {
    if (
      !event.modelId ||
      !event.userId ||
      typeof event.isError !== "boolean" ||
      !Number.isFinite(event.timestampMs)
    ) {
      return;
    }

    const entry: DriftWindowEntry = {
      userId: event.userId,
      isError: event.isError,
      timestampMs: event.timestampMs,
    };

    // 1. Global layer with cold-start Redis hydration and Sybil cap <= 5 events per userId
    const globalWindow = await this.getOrHydrateGlobalWindow(event.modelId);

    let userCount = 0;
    let oldestUserIdx = -1;
    for (let i = 0; i < globalWindow.length; i++) {
      if (globalWindow[i].userId === event.userId) {
        if (oldestUserIdx === -1) {
          oldestUserIdx = i;
        }
        userCount++;
      }
    }

    if (userCount >= GLOBAL_SYBIL_MAX_EVENTS_PER_USER && oldestUserIdx !== -1) {
      globalWindow.splice(oldestUserIdx, 1);
    }

    globalWindow.push(entry);
    if (globalWindow.length > GLOBAL_DRIFT_WINDOW_SIZE) {
      globalWindow.splice(0, globalWindow.length - GLOBAL_DRIFT_WINDOW_SIZE);
    }

    // 2. Local user layer (cold-start Redis hydration, strictly isolated per modelId + userId)
    const userWindow = await this.getOrHydrateUserWindow(
      event.modelId,
      event.userId
    );
    userWindow.push(entry);
    if (userWindow.length > USER_DRIFT_WINDOW_SIZE) {
      userWindow.splice(0, userWindow.length - USER_DRIFT_WINDOW_SIZE);
    }

    // 3. Non-blocking Redis persistence
    if (isRedisConfigured()) {
      try {
        await Promise.all([
          redis.set(
            REDIS_KEYS.calibrationDriftGlobal(event.modelId),
            JSON.stringify(globalWindow)
          ),
          redis.set(
            REDIS_KEYS.calibrationDriftUser(event.modelId, event.userId),
            JSON.stringify(userWindow)
          ),
        ]);
      } catch {
        // Non-blocking fallback: preserve in-memory windows on Redis failure
      }
    }
  }

  /**
   * Computes bounded effective drift tightening `deltaEff = min(0.12, max(0, deltaGlobal, deltaUser))`.
   */
  async getEffectiveDriftDelta(
    modelId: string,
    userId: string
  ): Promise<EffectiveDriftDeltaResult> {
    const [globalWindow, userWindow] = await Promise.all([
      this.getOrHydrateGlobalWindow(modelId),
      this.getOrHydrateUserWindow(modelId, userId),
    ]);

    const globalResult = computeLayerDelta(
      globalWindow,
      GLOBAL_DRIFT_MIN_ACTIVATION_COUNT
    );
    const userResult = computeLayerDelta(
      userWindow,
      USER_DRIFT_MIN_ACTIVATION_COUNT
    );
    const deltaEff = computeEffectiveDelta(
      globalResult.delta,
      userResult.delta
    );

    return {
      deltaGlobal: globalResult.delta,
      deltaUser: userResult.delta,
      deltaEff,
      globalSampleCount: globalResult.sampleCount,
      userSampleCount: userResult.sampleCount,
    };
  }

  private isModelAtDriftCeiling(modelId: string): boolean {
    if (isRedisConfigured() && !this.globalDriftWindows.has(modelId)) {
      // Trigger non-blocking background hydration while preserving synchronous ICalibrationStoreV2 contract
      void this.getOrHydrateGlobalWindow(modelId);
    }
    const globalWindow = this.globalDriftWindows.get(modelId) ?? [];
    const globalDelta = computeLayerDelta(
      globalWindow,
      GLOBAL_DRIFT_MIN_ACTIVATION_COUNT
    ).delta;
    if (globalDelta >= DRIFT_MAX_DELTA - 1e-9) {
      return true;
    }

    const prefix = `${modelId}\u0000`;
    for (const [key, entries] of this.userDriftWindows.entries()) {
      if (key.startsWith(prefix)) {
        const userDelta = computeLayerDelta(
          entries,
          USER_DRIFT_MIN_ACTIVATION_COUNT
        ).delta;
        if (userDelta >= DRIFT_MAX_DELTA - 1e-9) {
          return true;
        }
      }
    }

    return false;
  }

  private pushAlert(alert: ModelRecalibrationAlert): ModelRecalibrationAlert {
    let alerts = this.emittedAlerts.get(alert.modelId);
    if (!alerts) {
      alerts = [];
      this.emittedAlerts.set(alert.modelId, alerts);
    }
    alerts.push(alert);
    return alert;
  }

  /**
   * Records silent auxiliary telemetry (`HITL_RESOLUTION` or `NODE5_BATCH_OUTCOME`)
   * and evaluates Gate #4 persistence with strict zero auto-tightening interference.
   */
  recordAuxiliaryTelemetry(
    event: AuxiliaryTelemetryEvent
  ): ModelRecalibrationAlert | null {
    if (!event.modelId || !Number.isFinite(event.timestampMs)) {
      return null;
    }

    let state = this.auxiliaryTelemetry.get(event.modelId);
    if (!state) {
      state = {
        hitlOutcomes: [],
        gate4EpochOutcomes: [],
        batchOutcomes: [],
        gate4ConsecutiveWindows: 0,
      };
      this.auxiliaryTelemetry.set(event.modelId, state);
    }

    const emittedAt = new Date(event.timestampMs).toISOString();

    if (event.kind === "HITL_RESOLUTION") {
      state.hitlOutcomes.push(Boolean(event.isOutsideCout));
      state.gate4EpochOutcomes.push(Boolean(event.isOutsideCout));
      if (state.hitlOutcomes.length > AUXILIARY_TELEMETRY_WINDOW_SIZE) {
        state.hitlOutcomes.splice(
          0,
          state.hitlOutcomes.length - AUXILIARY_TELEMETRY_WINDOW_SIZE
        );
      }

      if (state.hitlOutcomes.length < AUXILIARY_TELEMETRY_MIN_SAMPLES) {
        return null;
      }

      const outsideCount = state.hitlOutcomes.reduce(
        (acc, outside) => acc + (outside ? 1 : 0),
        0
      );
      const observedRate = outsideCount / state.hitlOutcomes.length;

      // Gate #4 evaluates disjoint completed windows of AUXILIARY_TELEMETRY_MIN_SAMPLES events.
      if (state.gate4EpochOutcomes.length >= AUXILIARY_TELEMETRY_MIN_SAMPLES) {
        const epochErrors = state.gate4EpochOutcomes.reduce(
          (acc, outside) => acc + (outside ? 1 : 0),
          0
        );
        const epochRate = epochErrors / state.gate4EpochOutcomes.length;
        const epochSize = state.gate4EpochOutcomes.length;
        state.gate4EpochOutcomes = [];

        if (
          this.isModelAtDriftCeiling(event.modelId) &&
          epochRate > GATE4_ERROR_RATE_THRESHOLD
        ) {
          state.gate4ConsecutiveWindows += 1;
          if (
            state.gate4ConsecutiveWindows > GATE4_CONSECUTIVE_WINDOWS_THRESHOLD
          ) {
            return this.pushAlert({
              alertCode: "GATE4_DRIFT_CEILING_PERSISTED",
              modelId: event.modelId,
              observedRate: epochRate,
              threshold: GATE4_ERROR_RATE_THRESHOLD,
              windowSize: epochSize,
              consecutiveWindows: state.gate4ConsecutiveWindows,
              emittedAt,
            });
          }
        } else {
          state.gate4ConsecutiveWindows = 0;
        }
      }

      if (observedRate > AUXILIARY_COUT_MISS_THRESHOLD) {
        return this.pushAlert({
          alertCode: "AUXILIARY_COUT_MISS_SPIKE",
          modelId: event.modelId,
          observedRate,
          threshold: AUXILIARY_COUT_MISS_THRESHOLD,
          windowSize: state.hitlOutcomes.length,
          emittedAt,
        });
      }

      return null;
    }

    if (event.kind === "NODE5_BATCH_OUTCOME") {
      const evaluatedCount = Math.max(0, event.evaluatedCount ?? 0);
      const unresolvedCount = Math.max(
        0,
        Math.min(evaluatedCount, event.unresolvedCount ?? 0)
      );
      if (evaluatedCount === 0) {
        return null;
      }

      state.batchOutcomes.push({ unresolvedCount, evaluatedCount });
      if (state.batchOutcomes.length > AUXILIARY_TELEMETRY_WINDOW_SIZE) {
        state.batchOutcomes.splice(
          0,
          state.batchOutcomes.length - AUXILIARY_TELEMETRY_WINDOW_SIZE
        );
      }

      const totals = state.batchOutcomes.reduce(
        (acc, b) => ({
          unresolved: acc.unresolved + b.unresolvedCount,
          evaluated: acc.evaluated + b.evaluatedCount,
        }),
        { unresolved: 0, evaluated: 0 }
      );
      if (totals.evaluated < AUXILIARY_TELEMETRY_MIN_SAMPLES) {
        return null;
      }
      const observedRate = totals.unresolved / totals.evaluated;

      if (observedRate > AUXILIARY_UNRESOLVED_RATE_THRESHOLD) {
        return this.pushAlert({
          alertCode: "UNRESOLVED_RATE_SPIKE",
          modelId: event.modelId,
          observedRate,
          threshold: AUXILIARY_UNRESOLVED_RATE_THRESHOLD,
          windowSize: state.batchOutcomes.length,
          emittedAt,
        });
      }
    }

    return null;
  }

  /**
   * Returns recorded recalibration alerts for observability and testing.
   */
  getEmittedAlerts(modelId?: string): readonly ModelRecalibrationAlert[] {
    if (modelId) {
      return [...(this.emittedAlerts.get(modelId) ?? [])];
    }
    return Array.from(this.emittedAlerts.values()).flat();
  }

  /**
   * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
   * Records a user-feedback nonconformity score into the legacy sliding window.
   */
  async recordFeedbackScore(
    modelId: string,
    nonconformityScore: number
  ): Promise<void> {
    if (
      typeof nonconformityScore !== "number" ||
      Number.isNaN(nonconformityScore)
    ) {
      return;
    }

    const clampedScore = Math.max(0, Math.min(1, nonconformityScore));

    let window = this.inMemoryWindows.get(modelId);
    if (!window) {
      window = [];
      this.inMemoryWindows.set(modelId, window);
    }
    window.push(clampedScore);
    if (window.length > this.capacity) {
      window.splice(0, window.length - this.capacity);
    }

    if (isRedisConfigured()) {
      try {
        const key = this.getRedisKey(modelId);
        await redis.rpush(key, clampedScore);
        await redis.ltrim(key, -this.capacity, -1);
      } catch {
        // Non-blocking fallback
      }
    }
  }

  /**
   * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
   * Retrieves legacy conformal quantile priors (`qHatCore05`, `qHatPeriph20`).
   */
  async getQuantilePriors(modelId: string): Promise<CalibrationPriors> {
    let window = this.inMemoryWindows.get(modelId);

    if (
      (!window || window.length < this.minWindowSize) &&
      isRedisConfigured()
    ) {
      try {
        const key = this.getRedisKey(modelId);
        const remoteScores = await redis.lrange<number | string>(key, 0, -1);
        if (
          remoteScores &&
          Array.isArray(remoteScores) &&
          remoteScores.length > 0
        ) {
          const parsed = remoteScores
            .map((s) => (typeof s === "number" ? s : parseFloat(s)))
            .filter((n) => typeof n === "number" && !Number.isNaN(n));
          if (parsed.length > 0) {
            window = parsed.slice(-this.capacity);
            this.inMemoryWindows.set(modelId, window);
          }
        }
      } catch {
        // Fallback to in-memory window
      }
    }

    const n = window ? window.length : 0;
    if (n >= this.minWindowSize && window) {
      const sorted = [...window].sort((a, b) => a - b);

      const kCore = Math.max(1, Math.min(n, Math.ceil((n + 1) * 0.95)));
      const qHatCore05 = sorted[kCore - 1];

      const kPeriph = Math.max(1, Math.min(n, Math.ceil((n + 1) * 0.80)));
      const qHatPeriph20 = sorted[kPeriph - 1];

      return {
        qHatCore05,
        qHatPeriph20,
      };
    }

    return getStaticPriors(modelId);
  }

  /**
   * Resets legacy sliding windows as well as v2 drift and telemetry windows
   * for a specific model or all models (Continuity Guard).
   */
  resetWindow(modelId?: string): void {
    if (modelId) {
      this.inMemoryWindows.delete(modelId);
      this.globalDriftWindows.delete(modelId);
      this.auxiliaryTelemetry.delete(modelId);
      this.emittedAlerts.delete(modelId);

      const prefix = `${modelId}\u0000`;
      for (const key of Array.from(this.userDriftWindows.keys())) {
        if (key.startsWith(prefix)) {
          this.userDriftWindows.delete(key);
        }
      }

      if (isRedisConfigured()) {
        redis.del(this.getRedisKey(modelId)).catch(() => {});
        redis
          .del(REDIS_KEYS.calibrationDriftGlobal(modelId))
          .catch(() => {});
      }
    } else {
      this.inMemoryWindows.clear();
      this.globalDriftWindows.clear();
      this.userDriftWindows.clear();
      this.auxiliaryTelemetry.clear();
      this.emittedAlerts.clear();
    }
  }

  /**
   * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
   */
  getWindowSize(modelId: string): number {
    return this.inMemoryWindows.get(modelId)?.length ?? 0;
  }
}

export const calibrationStore = new CalibrationStore();
export default calibrationStore;
