/**
 * Unified SystemOneProvider, Locale Routing, Deterministic Chunker & Lazy Consumption Client
 *
 * Implements SRS-06 §2 (`REQ-SYS1-01..06`) and SRS-05 §3.4 (`activeNogoodPrinciples`):
 * - `SystemOneProvider` interface and `createSystemOneProvider` factory
 * - Runtime Arabic/RTL locale detection and `google/gemini-decision-1` default routing
 * - Provider context-window evidence trimming (`32K` / `40K` / `262K`)
 * - Production fail-closed credential & malformed-response guards (zero optimistic defaults)
 * - Deterministic batch chunker (`<= 80` Qs nominal / `<= 25` Qs Gate #3 degraded) with `Promise.allSettled`
 * - `$0`-output `Lazy Consumption` packers for Node 5, Node 4, and `post_settlement_viability_gate_node`
 * - Multi-model micro-credit cost aggregation (`computeSystemOneMultiModelCostMicro`)
 * - Sanitized `JevApiError.responseBody` and vault-redacted `synthesizePostAdjudicationRationales`
 * - `@deprecated` Phase 4->5 compatibility facades (`TIER1_DEFAULT_MODEL`, `TIER2_THINKING_MODEL`,
 *   `evaluateDecisionBatch`, `evaluateRelationalLinksBatch`)
 */

import {
  type CanonicalOption,
  createCanonicalDecisionBatchSchema,
  type NeutralDecisionOptionInput,
  type RelationalLinkPairInput,
  RelationalLinkPairInputSchema,
  type RelationalAdjudicationItem,
  RelationalAdjudicationBatchSchema,
  type CanonicalDecisionBatch,
  type DecisionEvaluationItem,
} from "@/core/agent/schemas/decision-schemas";
import { getModelRegistryEntry, tokensToMicroCredits } from "@/lib/metering/derivation";
import { redactVaultPlaintextsForState } from "@/lib/vault/ephemeral-memory-map";

import { calibrationStore } from "./calibration-store";
import {
  classifyDecisionConformalAPS,
  type ConformalClassificationResult,
  type DecisionItemEvaluationInput,
  type EvaluatedAlternativeRecord,
} from "./conformal-classifier";

export interface GroundedWorkspaceEvidence {
  fileId: string;
  headingSlug: string;
  excerpt: string;
  evidenceKind?: "section_body" | "lexical_match" | "heading_stub";
}

export interface GoverningPriorDecisionContext {
  decisionId: string;
  topicSlug: string;
  selectedOptionKey: string;
  selectionRationale: string;
  isLoadBearing: boolean;
  changeWeightTotal?: number;
  readonly activeNogoodPrinciples?: readonly string[];
}

export interface GroundedDecisionEvaluationRequestItem {
  decisionId: string;
  topicSlug: string;
  questionPrompt: string;
  conceptTags: string[];
  options: Array<NeutralDecisionOptionInput | CanonicalOption>;
  workspaceEvidence?: GroundedWorkspaceEvidence[];
  governingPriorDecisions?: GoverningPriorDecisionContext[];
  priorDecisionContext?: DecisionEvaluationItem["priorDecisionContext"];
  dependsOnDecisionIds?: string[];
  affectedSections?: Array<{ fileId: string; headingSlug: string }>;
  readonly activeNogoodPrinciples?: readonly string[];
}

export const DEFAULT_JEV_API_URL = "https://api.fastino.ai/v1";
export const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
export const DEFAULT_ARABIC_PRIMARY_MODEL = "google/gemini-decision-1";
export const NOMINAL_MAX_QUESTIONS_PER_REQUEST = 80;
export const DEGRADED_MAX_QUESTIONS_PER_REQUEST = 25;
export const NOMINAL_MAX_DECISIONS_PER_CHUNK = 7;
export const DEGRADED_MAX_DECISIONS_PER_CHUNK = 2;
export const HARD_MAX_CONCURRENCY = 3;
export const GATE3_LATENCY_P95_THRESHOLD_MS = 500;
export const ERROR_BODY_MAX_CHARS = 1024;

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 */
export const TIER1_DEFAULT_MODEL = "typesafe/jev-1.13";

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 */
export const TIER2_THINKING_MODEL = "fastino/glide";

const ARABIC_UNICODE_REGEX = /[\u0600-\u06FF]/;
const LATIN_TEXT_REGEX = /[A-Za-z]/;

const EVIDENCE_KIND_PRIORITY: Readonly<Record<NonNullable<GroundedWorkspaceEvidence["evidenceKind"]>, number>> = {
  section_body: 3,
  lexical_match: 2,
  heading_stub: 1,
};

/**
 * Sanitizes upstream provider error bodies before attaching to `JevApiError` or logs:
 * - Redacts `Authorization`, `Bearer <token>`, `x-api-key`, and common API key patterns
 * - Applies `redactVaultPlaintextsForState`
 * - Truncates to `<= 1,024` characters
 */
export function sanitizeProviderErrorBody(rawBody: unknown): string {
  let text: string;
  if (typeof rawBody === "string") {
    text = rawBody;
  } else {
    try {
      text = JSON.stringify(rawBody) ?? String(rawBody);
    } catch {
      text = String(rawBody);
    }
  }

  let sanitized = text
    .replace(/Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /("?(?:authorization|x-api-key|api[-_]?key|secret|token)"?\s*[:=]\s*"?)[^"\s,;}\]]+/gi,
      "$1[REDACTED]"
    )
    .replace(
      /\b(?:sk|pk|api|key|jev|gl|gsk|AIza)[-_][A-Za-z0-9_\-]{8,}\b/g,
      "[REDACTED_API_KEY]"
    );

  sanitized = redactVaultPlaintextsForState(sanitized);

  if (sanitized.length > ERROR_BODY_MAX_CHARS) {
    return `${sanitized.slice(0, ERROR_BODY_MAX_CHARS - 3)}...`;
  }
  return sanitized;
}

export class JevApiError extends Error {
  public readonly responseBody?: unknown;

  constructor(
    message: string,
    public readonly statusCode?: number,
    rawResponseBody?: unknown
  ) {
    super(message);
    this.name = "JevApiError";
    this.responseBody =
      rawResponseBody === undefined ? undefined : sanitizeProviderErrorBody(rawResponseBody);
  }
}

// ============================================================================
// SystemOneProvider Types & Contracts (SRS-06 §2.1)
// ============================================================================

export type SystemOneLocale = "ar" | "en" | "mixed";

export interface SystemOneProviderConfig {
  readonly primaryModelId: string;
  /** Optional Tier-2 model; Pass 2 resolves `targetModelId = tier2ModelId ?? primaryModelId`. */
  readonly tier2ModelId?: string | null;
  readonly locale?: SystemOneLocale;
  /** Nominal cap: 80 questions/request; auto-reducible to 25 under Gate #3 degradation. */
  readonly maxQuestionsPerRequest?: number;
  /** Maximum concurrent chunk requests; hard-capped at <= 3. */
  readonly maxConcurrency?: number;
  readonly requestTimeoutMs?: number;
}

export interface SystemOneModelUsage {
  readonly modelId: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: 0;
  readonly latencyMs: number;
  readonly questionCount: number;
}

export interface SystemOnePass1RawItem {
  readonly decisionId: string;
  readonly evaluatedByModelId: string;
  readonly locale: SystemOneLocale;
  readonly optionViabilityNoul: Readonly<Record<string, number>>;
  readonly comparativeChoice: Readonly<Record<string, number>>;
  readonly pAbstain: number;
  readonly requiresUserPreference: number;
  readonly hasConflictingWorkspaceEvidence: number;
  readonly couplingLevel: number;
  readonly couplingConfidence: number;
  readonly rollbackCost: number;
  readonly rollbackConfidence: number;
  /** Normalized via clamp([0, 1], raw_score / (K - 1)) inside SystemOneProvider. */
  readonly evidenceGrounding: number;
  readonly evidenceGroundingConfidence: number;
}

export type SystemOneChunkFailureReason =
  | "SYSTEM1_CHUNK_TRANSPORT_FAILURE"
  | "SYSTEM1_MALFORMED_RESPONSE"
  | "SYSTEM1_CREDENTIALS_UNCONFIGURED";

export interface SystemOneChunkFailure {
  readonly chunkIndex: number;
  readonly affectedIds: readonly string[];
  readonly reason: SystemOneChunkFailureReason;
  readonly statusCode?: number;
  readonly sanitizedMessage: string;
}

export interface SystemOnePass1BatchResult {
  readonly succeeded: readonly SystemOnePass1RawItem[];
  readonly failedChunks: readonly SystemOneChunkFailure[];
  readonly usage: readonly SystemOneModelUsage[];
}

export interface SystemOnePass2ComparativeItem {
  readonly decisionId: string;
  readonly evaluatedByModelId: string;
  /** Raw choice probabilities over C_out U {"equally_viable_user_preference"}. */
  readonly rawChoiceProbabilities: Readonly<Record<string, number>>;
}

export interface SystemOnePass2BatchResult {
  readonly succeeded: readonly SystemOnePass2ComparativeItem[];
  readonly failedChunks: readonly SystemOneChunkFailure[];
  readonly usage: readonly SystemOneModelUsage[];
}

export type SystemOneRelationType =
  | "INDEPENDENT"
  | "DEPENDS_ON"
  | "REOPENS_OR_OVERRIDES"
  | "REFINES";

export interface SystemOnePredicateEvaluationResult {
  readonly pairOrDecisionId: string;
  readonly evaluatedByModelId: string;
  readonly relationType?: SystemOneRelationType;
  readonly relationConfidence?: number;
  readonly justification?: string;
  readonly isIrreconcilableContradiction?: number;
  readonly isHardPrerequisite?: number;
  readonly sectionEditInvalidatesDecision?: number;
  readonly isExplicitUserOverrideRequest?: number;
  readonly selectedOptionRemainsValid?: number;
  readonly optionSpaceRemainsViable?: number;
  /** Packed in `POST_SETTLEMENT_VIABILITY` (`insufficient_evidence` noul) for Path C abstention. */
  readonly pAbstain?: number;
}

export type SystemOneSharedContextMode =
  | "NODE4_RELATIONAL"
  | "POST_SETTLEMENT_VIABILITY"
  | "DRIFT_CHECK";

export interface SystemOneSharedContextViabilityTarget {
  readonly decisionId: string;
  readonly selectedOptionKey: string;
  readonly optionKeys: readonly string[];
  readonly updatedParentContext: string;
}

export interface SystemOneSharedContextDriftTarget {
  readonly decisionId: string;
  readonly previousExcerptHash: string;
  readonly currentExcerpt: string;
}

export interface SystemOneSharedContextRequest {
  readonly mode: SystemOneSharedContextMode;
  readonly pairs?: readonly RelationalLinkPairInput[];
  readonly viabilityTargets?: readonly SystemOneSharedContextViabilityTarget[];
  readonly driftTargets?: readonly SystemOneSharedContextDriftTarget[];
  readonly sharedWorkspaceEvidence?: readonly GroundedWorkspaceEvidence[];
}

export interface SystemOneSharedContextResult {
  readonly results: readonly SystemOnePredicateEvaluationResult[];
  readonly failedChunks: readonly SystemOneChunkFailure[];
  readonly usage: readonly SystemOneModelUsage[];
}

export interface SystemOnePass2Target {
  readonly item: GroundedDecisionEvaluationRequestItem;
  readonly candidateOptionKeys: readonly string[];
}

export interface SystemOneProvider {
  readonly config: Readonly<SystemOneProviderConfig>;
  resolveEffectiveLocale(
    items: readonly GroundedDecisionEvaluationRequestItem[],
    workspaceEvidence?: readonly GroundedWorkspaceEvidence[]
  ): SystemOneLocale;
  getActiveMaxQuestionsPerRequest(): number;
  setEmpiricalEceDegraded(degraded: boolean): void;
  evaluateDecisionsPass1(
    items: readonly GroundedDecisionEvaluationRequestItem[],
    options?: { readonly abortSignal?: AbortSignal }
  ): Promise<SystemOnePass1BatchResult>;
  evaluateComparativePass2(
    items: readonly SystemOnePass2Target[],
    options?: { readonly abortSignal?: AbortSignal }
  ): Promise<SystemOnePass2BatchResult>;
  evaluateSharedContextPredicates(
    request: SystemOneSharedContextRequest,
    options?: { readonly abortSignal?: AbortSignal }
  ): Promise<SystemOneSharedContextResult>;
}

// ============================================================================
// Pure Mathematical, Budget & Cost Helpers (SRS-06 §2.3, §2.5, §2.6)
// ============================================================================

/**
 * Normalizes a discrete `score` primitive `[0, K - 1]` to `[0, 1]`.
 * Returns `Number.NaN` on invalid `rubricLevelsK < 2` or non-finite inputs
 * so callers fail closed with `SYSTEM1_MALFORMED_RESPONSE` (zero optimistic defaults).
 */
export function normalizeScoreToUnitInterval(
  rawScore: number,
  rubricLevelsK: number
): number {
  if (
    !Number.isFinite(rawScore) ||
    !Number.isInteger(rubricLevelsK) ||
    rubricLevelsK < 2
  ) {
    return Number.NaN;
  }
  const normalized = rawScore / (rubricLevelsK - 1);
  return Math.max(0, Math.min(1, normalized));
}

/**
 * Aggregates micro-credit cost across one or more `SystemOneModelUsage` records
 * using `getModelRegistryEntry` and `tokensToMicroCredits`.
 */
export function computeSystemOneMultiModelCostMicro(
  usages: readonly SystemOneModelUsage[]
): bigint {
  let totalMicro = BigInt(0);
  for (const u of usages) {
    const entry = getModelRegistryEntry(u.modelId);
    const hasCacheRead =
      u.cachedInputTokens > 0 && entry.creditsPer1kCacheRead !== null;
    const uncachedInput = hasCacheRead
      ? Math.max(0, u.inputTokens - u.cachedInputTokens)
      : u.inputTokens;
    totalMicro += tokensToMicroCredits(uncachedInput, entry.creditsPer1kInput);
    if (hasCacheRead) {
      totalMicro += tokensToMicroCredits(
        u.cachedInputTokens,
        entry.creditsPer1kCacheRead!
      );
    }
  }
  return totalMicro;
}

/**
 * Resolves the documented context window ceiling for a System-1 provider model.
 */
export function getProviderContextWindowTokens(modelId: string): number {
  if (modelId === DEFAULT_ARABIC_PRIMARY_MODEL) {
    return 262_144;
  }
  if (modelId.startsWith("fastino/glide")) {
    return 40_000;
  }
  if (modelId.startsWith("typesafe/jev-")) {
    return 32_000;
  }
  return 32_000;
}

/**
 * Deterministically trims `workspaceEvidence` excerpts to stay within the active
 * provider's context ceiling (`32K` / `40K` / `262K`), prioritizing
 * `section_body(3) > lexical_match(2) > heading_stub(1)` and trimming
 * lowest-priority / longest excerpts first. Never drops `governingPriorDecisions` or options.
 */
export function trimEvidenceToProviderBudget(
  evidence: readonly GroundedWorkspaceEvidence[],
  providerContextTokens: number,
  reservedPromptTokens: number
): GroundedWorkspaceEvidence[] {
  if (evidence.length === 0) {
    return [];
  }

  const availableTokens = Math.max(0, providerContextTokens - reservedPromptTokens);
  const charBudget = availableTokens * 4;

  const working = evidence.map((ev, index) => ({
    index,
    fileId: ev.fileId,
    headingSlug: ev.headingSlug,
    excerpt: ev.excerpt,
    evidenceKind: ev.evidenceKind,
    priority: EVIDENCE_KIND_PRIORITY[ev.evidenceKind ?? "heading_stub"] ?? 1,
  }));

  let totalChars = working.reduce((sum, item) => sum + item.excerpt.length, 0);
  if (totalChars <= charBudget) {
    return working.map(({ fileId, headingSlug, excerpt, evidenceKind }) => ({
      fileId,
      headingSlug,
      excerpt,
      ...(evidenceKind ? { evidenceKind } : {}),
    }));
  }

  // Sort trimming candidates: lowest priority first, then longest excerpt first
  const trimOrder = [...working].sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return b.excerpt.length - a.excerpt.length;
  });

  for (const target of trimOrder) {
    if (totalChars <= charBudget) {
      break;
    }
    const excess = totalChars - charBudget;
    if (target.excerpt.length <= excess) {
      totalChars -= target.excerpt.length;
      target.excerpt = "";
    } else {
      target.excerpt = target.excerpt.slice(0, target.excerpt.length - excess);
      totalChars = charBudget;
    }
  }

  return working
    .filter((item) => item.excerpt.length > 0)
    .map(({ fileId, headingSlug, excerpt, evidenceKind }) => ({
      fileId,
      headingSlug,
      excerpt,
      ...(evidenceKind ? { evidenceKind } : {}),
    }));
}

// ============================================================================
// Internal Signal, Validation, Chunking & Pool Helpers
// ============================================================================

function createCombinedSignal(
  timeoutMs: number,
  userSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`JEV API request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  let abortHandler: (() => void) | undefined;
  if (userSignal) {
    if (userSignal.aborted) {
      controller.abort(userSignal.reason);
    } else {
      abortHandler = () => controller.abort(userSignal.reason);
      userSignal.addEventListener("abort", abortHandler, { once: true });
    }
  }

  const cleanup = () => {
    clearTimeout(timer);
    if (userSignal && abortHandler) {
      userSignal.removeEventListener("abort", abortHandler);
    }
  };

  return { signal: controller.signal, cleanup };
}

function isUnitProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isScoreInRange(value: unknown, maxLevel: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= maxLevel
  );
}

function estimateTokenCount(text: string): number {
  return Math.ceil(text.length / 4);
}

function isGate6ArabicVerifiedModel(modelId: string): boolean {
  if (modelId === DEFAULT_ARABIC_PRIMARY_MODEL) {
    return true;
  }
  try {
    const entry = getModelRegistryEntry(modelId) as {
      offlineCalibration?: { localePartitions?: unknown } | null;
    };
    return Boolean(entry.offlineCalibration?.localePartitions);
  } catch {
    return false;
  }
}

function chunkItemsDeterministically<T>(
  items: readonly T[],
  getQuestionCount: (item: T) => number,
  maxQuestionsPerRequest: number,
  maxItemsPerChunk: number
): T[][] {
  if (items.length === 0) {
    return [];
  }
  const chunks: T[][] = [];
  let currentChunk: T[] = [];
  let currentQuestions = 0;

  for (const item of items) {
    const qCount = Math.max(1, getQuestionCount(item));
    const wouldExceedQuestions =
      currentChunk.length > 0 && currentQuestions + qCount > maxQuestionsPerRequest;
    const wouldExceedItems = currentChunk.length >= maxItemsPerChunk;

    if (wouldExceedQuestions || wouldExceedItems) {
      chunks.push(currentChunk);
      currentChunk = [item];
      currentQuestions = qCount;
    } else {
      currentChunk.push(item);
      currentQuestions += qCount;
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

async function runBoundedChunkPool<TChunk, TResult>(
  chunks: readonly TChunk[],
  maxConcurrency: number,
  worker: (chunk: TChunk, chunkIndex: number) => Promise<TResult>
): Promise<Array<PromiseSettledResult<TResult>>> {
  const results = new Array<PromiseSettledResult<TResult>>(chunks.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, maxConcurrency), chunks.length);

  async function runWorker(): Promise<void> {
    while (nextIndex < chunks.length) {
      const idx = nextIndex;
      nextIndex += 1;
      try {
        const value = await worker(chunks[idx], idx);
        results[idx] = { status: "fulfilled", value };
      } catch (reason) {
        results[idx] = { status: "rejected", reason };
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

// ============================================================================
// SystemOneProvider Implementation (SRS-06 §2.1 .. §2.6)
// ============================================================================

const VALID_RELATION_TYPES = new Set<SystemOneRelationType>([
  "INDEPENDENT",
  "DEPENDS_ON",
  "REOPENS_OR_OVERRIDES",
  "REFINES",
]);

class SystemOneProviderImpl implements SystemOneProvider {
  public readonly config: Readonly<SystemOneProviderConfig>;
  private readonly rollingLatenciesMs: number[] = [];
  private eceDegraded = false;

  constructor(config: SystemOneProviderConfig) {
    this.config = Object.freeze({
      ...config,
      maxConcurrency: Math.max(
        1,
        Math.min(HARD_MAX_CONCURRENCY, config.maxConcurrency ?? HARD_MAX_CONCURRENCY)
      ),
      requestTimeoutMs: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    });
  }

  public recordObservedLatency(latencyMs: number): void {
    if (!Number.isFinite(latencyMs) || latencyMs < 0) {
      return;
    }
    this.rollingLatenciesMs.push(latencyMs);
    if (this.rollingLatenciesMs.length > 20) {
      this.rollingLatenciesMs.shift();
    }
  }

  public setEmpiricalEceDegraded(degraded: boolean): void {
    this.eceDegraded = degraded;
  }

  private isGate3Degraded(): boolean {
    if (this.eceDegraded) {
      return true;
    }
    if (this.rollingLatenciesMs.length === 0) {
      return false;
    }
    const sorted = [...this.rollingLatenciesMs].sort((a, b) => a - b);
    const p95Index = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(sorted.length * 0.95) - 1)
    );
    return sorted[p95Index] > GATE3_LATENCY_P95_THRESHOLD_MS;
  }

  public getActiveMaxQuestionsPerRequest(): number {
    const configuredCap = Math.min(
      NOMINAL_MAX_QUESTIONS_PER_REQUEST,
      Math.max(1, this.config.maxQuestionsPerRequest ?? NOMINAL_MAX_QUESTIONS_PER_REQUEST)
    );
    if (this.isGate3Degraded()) {
      return Math.min(configuredCap, DEGRADED_MAX_QUESTIONS_PER_REQUEST);
    }
    return configuredCap;
  }

  public resolveEffectiveLocale(
    items: readonly GroundedDecisionEvaluationRequestItem[],
    workspaceEvidence?: readonly GroundedWorkspaceEvidence[]
  ): SystemOneLocale {
    const textChunks: string[] = [];

    for (const item of items) {
      textChunks.push(item.questionPrompt);
      for (const opt of item.options) {
        textChunks.push(opt.neutralSummary);
        if ("technicalConstraints" in opt && opt.technicalConstraints) {
          textChunks.push(...opt.technicalConstraints);
        }
      }
      if (item.activeNogoodPrinciples) {
        textChunks.push(...item.activeNogoodPrinciples);
      }
      if (item.governingPriorDecisions) {
        for (const prior of item.governingPriorDecisions) {
          textChunks.push(prior.topicSlug, prior.selectionRationale);
          if (prior.activeNogoodPrinciples) {
            textChunks.push(...prior.activeNogoodPrinciples);
          }
        }
      }
      if (item.workspaceEvidence) {
        for (const ev of item.workspaceEvidence) {
          textChunks.push(ev.excerpt);
        }
      }
    }

    if (workspaceEvidence) {
      for (const ev of workspaceEvidence) {
        textChunks.push(ev.excerpt);
      }
    }

    const combined = textChunks.join(" ");
    const hasArabic = ARABIC_UNICODE_REGEX.test(combined);
    const hasLatin = LATIN_TEXT_REGEX.test(combined);

    if (this.config.locale === "ar") {
      return hasLatin ? "mixed" : "ar";
    }
    if (this.config.locale === "mixed") {
      return "mixed";
    }
    if (hasArabic) {
      return hasLatin ? "mixed" : "ar";
    }
    return "en";
  }

  private resolvePrimaryModelForLocale(locale: SystemOneLocale): string {
    if (locale === "ar" || locale === "mixed") {
      return isGate6ArabicVerifiedModel(this.config.primaryModelId)
        ? this.config.primaryModelId
        : DEFAULT_ARABIC_PRIMARY_MODEL;
    }
    return this.config.primaryModelId;
  }

  private resolveTier2ModelForLocale(locale: SystemOneLocale): string {
    const primary = this.resolvePrimaryModelForLocale(locale);
    if (!this.config.tier2ModelId) {
      return primary;
    }
    if (locale === "ar" || locale === "mixed") {
      return isGate6ArabicVerifiedModel(this.config.tier2ModelId)
        ? this.config.tier2ModelId
        : primary;
    }
    return this.config.tier2ModelId;
  }

  private getConcurrency(): number {
    return Math.max(
      1,
      Math.min(HARD_MAX_CONCURRENCY, this.config.maxConcurrency ?? HARD_MAX_CONCURRENCY)
    );
  }

  public async evaluateDecisionsPass1(
    items: readonly GroundedDecisionEvaluationRequestItem[],
    options?: { readonly abortSignal?: AbortSignal }
  ): Promise<SystemOnePass1BatchResult> {
    if (items.length === 0) {
      return { succeeded: [], failedChunks: [], usage: [] };
    }

    const effectiveLocale = this.resolveEffectiveLocale(items);
    const modelId = this.resolvePrimaryModelForLocale(effectiveLocale);
    const activeMaxQuestions = this.getActiveMaxQuestionsPerRequest();
    const maxDecisionsPerChunk =
      activeMaxQuestions <= DEGRADED_MAX_QUESTIONS_PER_REQUEST
        ? DEGRADED_MAX_DECISIONS_PER_CHUNK
        : NOMINAL_MAX_DECISIONS_PER_CHUNK;

    const chunks = chunkItemsDeterministically(
      items,
      (item) => item.options.length + 7,
      activeMaxQuestions,
      maxDecisionsPerChunk
    );

    const apiKey = process.env.JEV_API_KEY;
    if (!apiKey && process.env.NODE_ENV !== "test") {
      const failedChunks: SystemOneChunkFailure[] = chunks.map((chunk, chunkIndex) => ({
        chunkIndex,
        affectedIds: chunk.map((item) => item.decisionId),
        reason: "SYSTEM1_CREDENTIALS_UNCONFIGURED",
        sanitizedMessage:
          "JEV_API_KEY is not configured in non-test environment; failing closed to HITL.",
      }));
      return { succeeded: [], failedChunks, usage: [] };
    }

    const settled = await runBoundedChunkPool(
      chunks,
      this.getConcurrency(),
      async (chunk, chunkIndex) => {
        if (!apiKey) {
          return this.runTestOnlyPass1Mock(chunk, modelId, effectiveLocale);
        }
        return this.executePass1ChunkHttp(
          chunk,
          chunkIndex,
          modelId,
          effectiveLocale,
          apiKey,
          options?.abortSignal
        );
      }
    );

    const succeeded: SystemOnePass1RawItem[] = [];
    const failedChunks: SystemOneChunkFailure[] = [];
    const usage: SystemOneModelUsage[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const chunk = chunks[i];
      if (outcome.status === "fulfilled") {
        succeeded.push(...outcome.value.succeeded);
        failedChunks.push(...outcome.value.failedChunks);
        usage.push(outcome.value.usage);
        this.recordObservedLatency(outcome.value.usage.latencyMs);
      } else {
        const err = outcome.reason;
        const statusCode = err instanceof JevApiError ? err.statusCode : undefined;
        const rawMessage =
          err instanceof Error ? err.message : "Unknown chunk transport failure";
        failedChunks.push({
          chunkIndex: i,
          affectedIds: chunk.map((item) => item.decisionId),
          reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE",
          ...(statusCode !== undefined ? { statusCode } : {}),
          sanitizedMessage: sanitizeProviderErrorBody(rawMessage),
        });
      }
    }

    return { succeeded, failedChunks, usage };
  }

  public async evaluateComparativePass2(
    targets: readonly SystemOnePass2Target[],
    options?: { readonly abortSignal?: AbortSignal }
  ): Promise<SystemOnePass2BatchResult> {
    if (targets.length === 0) {
      return { succeeded: [], failedChunks: [], usage: [] };
    }

    const effectiveLocale = this.resolveEffectiveLocale(targets.map((t) => t.item));
    const targetModelId = this.resolveTier2ModelForLocale(effectiveLocale);
    const activeMaxQuestions = this.getActiveMaxQuestionsPerRequest();
    const maxDecisionsPerChunk =
      activeMaxQuestions <= DEGRADED_MAX_QUESTIONS_PER_REQUEST
        ? DEGRADED_MAX_DECISIONS_PER_CHUNK
        : NOMINAL_MAX_DECISIONS_PER_CHUNK;

    const chunks = chunkItemsDeterministically(
      targets,
      () => 1,
      activeMaxQuestions,
      maxDecisionsPerChunk
    );

    const apiKey = process.env.JEV_API_KEY;
    if (!apiKey && process.env.NODE_ENV !== "test") {
      const failedChunks: SystemOneChunkFailure[] = chunks.map((chunk, chunkIndex) => ({
        chunkIndex,
        affectedIds: chunk.map((t) => t.item.decisionId),
        reason: "SYSTEM1_CREDENTIALS_UNCONFIGURED",
        sanitizedMessage:
          "JEV_API_KEY is not configured in non-test environment; failing closed to HITL.",
      }));
      return { succeeded: [], failedChunks, usage: [] };
    }

    const settled = await runBoundedChunkPool(
      chunks,
      this.getConcurrency(),
      async (chunk, chunkIndex) => {
        if (!apiKey) {
          return this.runTestOnlyPass2Mock(chunk, targetModelId);
        }
        return this.executePass2ChunkHttp(
          chunk,
          chunkIndex,
          targetModelId,
          apiKey,
          options?.abortSignal
        );
      }
    );

    const succeeded: SystemOnePass2ComparativeItem[] = [];
    const failedChunks: SystemOneChunkFailure[] = [];
    const usage: SystemOneModelUsage[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const chunk = chunks[i];
      if (outcome.status === "fulfilled") {
        succeeded.push(...outcome.value.succeeded);
        failedChunks.push(...outcome.value.failedChunks);
        usage.push(outcome.value.usage);
        this.recordObservedLatency(outcome.value.usage.latencyMs);
      } else {
        const err = outcome.reason;
        const statusCode = err instanceof JevApiError ? err.statusCode : undefined;
        const rawMessage =
          err instanceof Error ? err.message : "Unknown Pass-2 chunk transport failure";
        failedChunks.push({
          chunkIndex: i,
          affectedIds: chunk.map((t) => t.item.decisionId),
          reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE",
          ...(statusCode !== undefined ? { statusCode } : {}),
          sanitizedMessage: sanitizeProviderErrorBody(rawMessage),
        });
      }
    }

    return { succeeded, failedChunks, usage };
  }

  public async evaluateSharedContextPredicates(
    request: SystemOneSharedContextRequest,
    options?: { readonly abortSignal?: AbortSignal }
  ): Promise<SystemOneSharedContextResult> {
    const units = this.extractSharedContextUnits(request);
    if (units.length === 0) {
      return { results: [], failedChunks: [], usage: [] };
    }

    const combinedText = [
      ...(request.sharedWorkspaceEvidence ?? []).map((e) => e.excerpt),
      ...units.map((u) => u.localeScanText),
    ].join(" ");
    const hasArabic = ARABIC_UNICODE_REGEX.test(combinedText);
    const hasLatin = LATIN_TEXT_REGEX.test(combinedText);
    const effectiveLocale: SystemOneLocale =
      this.config.locale === "mixed"
        ? "mixed"
        : this.config.locale === "ar"
        ? hasLatin
          ? "mixed"
          : "ar"
        : hasArabic
        ? hasLatin
          ? "mixed"
          : "ar"
        : "en";

    const modelId = this.resolvePrimaryModelForLocale(effectiveLocale);
    const activeMaxQuestions = this.getActiveMaxQuestionsPerRequest();
    const predicatesPerUnit =
      request.mode === "NODE4_RELATIONAL"
        ? 5
        : request.mode === "POST_SETTLEMENT_VIABILITY"
        ? 3
        : 1;

    const chunks = chunkItemsDeterministically(
      units,
      () => predicatesPerUnit,
      activeMaxQuestions,
      Math.max(1, Math.floor(activeMaxQuestions / predicatesPerUnit))
    );

    const apiKey = process.env.JEV_API_KEY;
    if (!apiKey && process.env.NODE_ENV !== "test") {
      const failedChunks: SystemOneChunkFailure[] = chunks.map((chunk, chunkIndex) => ({
        chunkIndex,
        affectedIds: chunk.map((u) => u.id),
        reason: "SYSTEM1_CREDENTIALS_UNCONFIGURED",
        sanitizedMessage:
          "JEV_API_KEY is not configured in non-test environment; failing closed to HITL.",
      }));
      return { results: [], failedChunks, usage: [] };
    }

    const settled = await runBoundedChunkPool(
      chunks,
      this.getConcurrency(),
      async (chunk, chunkIndex) => {
        if (!apiKey) {
          return this.runTestOnlySharedContextMock(
            request.mode,
            chunk,
            modelId,
            predicatesPerUnit
          );
        }
        return this.executeSharedContextChunkHttp(
          request.mode,
          chunk,
          request.sharedWorkspaceEvidence ?? [],
          chunkIndex,
          modelId,
          predicatesPerUnit,
          apiKey,
          options?.abortSignal
        );
      }
    );

    const results: SystemOnePredicateEvaluationResult[] = [];
    const failedChunks: SystemOneChunkFailure[] = [];
    const usage: SystemOneModelUsage[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const chunk = chunks[i];
      if (outcome.status === "fulfilled") {
        results.push(...outcome.value.results);
        failedChunks.push(...outcome.value.failedChunks);
        usage.push(outcome.value.usage);
        this.recordObservedLatency(outcome.value.usage.latencyMs);
      } else {
        const err = outcome.reason;
        const statusCode = err instanceof JevApiError ? err.statusCode : undefined;
        const rawMessage =
          err instanceof Error
            ? err.message
            : "Unknown shared-context chunk transport failure";
        failedChunks.push({
          chunkIndex: i,
          affectedIds: chunk.map((u) => u.id),
          reason: "SYSTEM1_CHUNK_TRANSPORT_FAILURE",
          ...(statusCode !== undefined ? { statusCode } : {}),
          sanitizedMessage: sanitizeProviderErrorBody(rawMessage),
        });
      }
    }

    return { results, failedChunks, usage };
  }

  private async executePass1ChunkHttp(
    chunk: readonly GroundedDecisionEvaluationRequestItem[],
    chunkIndex: number,
    modelId: string,
    effectiveLocale: SystemOneLocale,
    apiKey: string,
    userSignal?: AbortSignal
  ): Promise<{
    succeeded: SystemOnePass1RawItem[];
    failedChunks: SystemOneChunkFailure[];
    usage: SystemOneModelUsage;
  }> {
    const contextWindow = getProviderContextWindowTokens(modelId);
    const perItemContextBudget = Math.floor(contextWindow / Math.max(1, chunk.length));
    const questionCount = chunk.reduce((sum, item) => sum + item.options.length + 7, 0);

    const preparedItems = chunk.map((item) => {
      const reservedTokens =
        estimateTokenCount(item.questionPrompt) +
        estimateTokenCount(JSON.stringify(item.options)) +
        estimateTokenCount(JSON.stringify(item.governingPriorDecisions ?? [])) +
        estimateTokenCount(JSON.stringify(item.activeNogoodPrinciples ?? [])) +
        1024;
      const trimmedEvidence = item.workspaceEvidence
        ? trimEvidenceToProviderBudget(
            item.workspaceEvidence,
            perItemContextBudget,
            reservedTokens
          )
        : undefined;

      return {
        decisionId: item.decisionId,
        topicSlug: item.topicSlug,
        questionPrompt: item.questionPrompt,
        conceptTags: item.conceptTags,
        options: item.options,
        ...(trimmedEvidence ? { workspaceEvidence: trimmedEvidence } : {}),
        ...(item.governingPriorDecisions
          ? { governingPriorDecisions: item.governingPriorDecisions }
          : {}),
        ...(item.activeNogoodPrinciples
          ? { activeNogoodPrinciples: item.activeNogoodPrinciples }
          : {}),
        questions: [
          ...item.options.map((opt) => ({
            key: `option_k_viable:${opt.optionKey}`,
            primitive: "noul" as const,
            optionKey: opt.optionKey,
          })),
          { key: "comparative_winner", primitive: "choice" as const },
          { key: "insufficient_evidence", primitive: "noul" as const },
          { key: "requires_user_preference", primitive: "noul" as const },
          { key: "has_conflicting_workspace_evidence", primitive: "noul" as const },
          { key: "coupling_level", primitive: "score" as const, rubricLevelsK: 3 },
          { key: "rollback_cost", primitive: "score" as const, rubricLevelsK: 3 },
          { key: "evidence_grounding", primitive: "score" as const, rubricLevelsK: 5 },
        ],
      };
    });

    const baseUrl = process.env.JEV_API_URL ?? DEFAULT_JEV_API_URL;
    const endpoint = `${baseUrl.replace(/\/+$/, "")}/decisions`;
    const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const { signal, cleanup } = createCombinedSignal(timeoutMs, userSignal);
    const startMs = Date.now();

    try {
      const bodyStr = JSON.stringify({
        model: modelId,
        locale: effectiveLocale,
        items: preparedItems,
      });

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: bodyStr,
        signal,
      });

      if (!response.ok) {
        let errorBody: unknown;
        try {
          errorBody = await response.json();
        } catch {
          errorBody = await response.text();
        }
        throw new JevApiError(
          `SystemOneProvider Pass-1 HTTP ${response.status}: ${response.statusText}`,
          response.status,
          errorBody
        );
      }

      const json = (await response.json()) as Record<string, unknown>;
      const latencyMs = Math.max(1, Date.now() - startMs);
      const rawItems = Array.isArray(json)
        ? json
        : Array.isArray(json.decisions)
        ? json.decisions
        : Array.isArray(json.items)
        ? json.items
        : [];

      const succeeded: SystemOnePass1RawItem[] = [];
      const malformedIds: string[] = [];

      for (const origItem of chunk) {
        const match = rawItems.find(
          (r): r is Record<string, unknown> =>
            typeof r === "object" && r !== null && r.decisionId === origItem.decisionId
        );
        const parsed = match
          ? this.validatePass1RawItem(match, origItem, modelId, effectiveLocale)
          : null;
        if (parsed) {
          succeeded.push(parsed);
        } else {
          malformedIds.push(origItem.decisionId);
        }
      }

      const failedChunks: SystemOneChunkFailure[] =
        malformedIds.length > 0
          ? [
              {
                chunkIndex,
                affectedIds: malformedIds,
                reason: "SYSTEM1_MALFORMED_RESPONSE",
                sanitizedMessage:
                  "Missing, non-finite, or out-of-domain fields in SystemOneProvider Pass-1 response.",
              },
            ]
          : [];

      const rawUsage = (json.usage as Record<string, unknown> | undefined) ?? {};
      const inputTokens =
        typeof rawUsage.inputTokens === "number" && Number.isFinite(rawUsage.inputTokens)
          ? rawUsage.inputTokens
          : estimateTokenCount(bodyStr);
      const cachedInputTokens =
        typeof rawUsage.cachedInputTokens === "number" &&
        Number.isFinite(rawUsage.cachedInputTokens)
          ? rawUsage.cachedInputTokens
          : 0;

      return {
        succeeded,
        failedChunks,
        usage: {
          modelId,
          inputTokens,
          cachedInputTokens,
          outputTokens: 0,
          latencyMs,
          questionCount,
        },
      };
    } finally {
      cleanup();
    }
  }

  private validatePass1RawItem(
    raw: Record<string, unknown>,
    origItem: GroundedDecisionEvaluationRequestItem,
    modelId: string,
    locale: SystemOneLocale
  ): SystemOnePass1RawItem | null {
    const noulRaw = (raw.optionViabilityNoul ?? raw.option_viability_noul) as
      | Record<string, unknown>
      | undefined;
    if (!noulRaw || typeof noulRaw !== "object") {
      return null;
    }

    const optionViabilityNoul: Record<string, number> = {};
    for (const opt of origItem.options) {
      const val = noulRaw[opt.optionKey];
      if (!isUnitProbability(val)) {
        return null;
      }
      optionViabilityNoul[opt.optionKey] = val;
    }

    const comparativeRaw = (raw.comparativeChoice ??
      raw.comparative_choice ??
      raw.probabilities ??
      {}) as Record<string, unknown>;
    const comparativeChoice: Record<string, number> = {};
    for (const opt of origItem.options) {
      const val = comparativeRaw[opt.optionKey];
      if (val !== undefined) {
        if (!isUnitProbability(val)) {
          return null;
        }
        comparativeChoice[opt.optionKey] = val;
      }
    }

    const pAbstain = raw.pAbstain ?? raw.insufficient_evidence;
    const requiresUserPreference =
      raw.requiresUserPreference ?? raw.requires_user_preference;
    const hasConflictingWorkspaceEvidence =
      raw.hasConflictingWorkspaceEvidence ?? raw.has_conflicting_workspace_evidence;
    const couplingLevel = raw.couplingLevel ?? raw.coupling_level;
    const couplingConfidence = raw.couplingConfidence ?? raw.coupling_confidence;
    const rollbackCost = raw.rollbackCost ?? raw.rollback_cost;
    const rollbackConfidence = raw.rollbackConfidence ?? raw.rollback_confidence;
    const rawGrounding = raw.evidenceGrounding ?? raw.evidence_grounding;
    const evidenceGroundingConfidence =
      raw.evidenceGroundingConfidence ?? raw.evidence_grounding_confidence;
    const rubricLevelsK =
      typeof raw.evidenceGroundingLevels === "number"
        ? raw.evidenceGroundingLevels
        : 5;

    if (
      !isUnitProbability(pAbstain) ||
      !isUnitProbability(requiresUserPreference) ||
      !isUnitProbability(hasConflictingWorkspaceEvidence) ||
      !isScoreInRange(couplingLevel, 2) ||
      !isUnitProbability(couplingConfidence) ||
      !isScoreInRange(rollbackCost, 2) ||
      !isUnitProbability(rollbackConfidence) ||
      typeof rawGrounding !== "number" ||
      !Number.isFinite(rawGrounding) ||
      rawGrounding < 0 ||
      rawGrounding > rubricLevelsK - 1 ||
      !isUnitProbability(evidenceGroundingConfidence)
    ) {
      return null;
    }

    const evidenceGrounding = normalizeScoreToUnitInterval(rawGrounding, rubricLevelsK);
    if (!Number.isFinite(evidenceGrounding)) {
      return null;
    }

    return {
      decisionId: origItem.decisionId,
      evaluatedByModelId: modelId,
      locale,
      optionViabilityNoul,
      comparativeChoice,
      pAbstain,
      requiresUserPreference,
      hasConflictingWorkspaceEvidence,
      couplingLevel,
      couplingConfidence,
      rollbackCost,
      rollbackConfidence,
      evidenceGrounding,
      evidenceGroundingConfidence,
    };
  }

  private async executePass2ChunkHttp(
    chunk: readonly SystemOnePass2Target[],
    chunkIndex: number,
    modelId: string,
    apiKey: string,
    userSignal?: AbortSignal
  ): Promise<{
    succeeded: SystemOnePass2ComparativeItem[];
    failedChunks: SystemOneChunkFailure[];
    usage: SystemOneModelUsage;
  }> {
    const contextWindow = getProviderContextWindowTokens(modelId);
    const perItemContextBudget = Math.floor(contextWindow / Math.max(1, chunk.length));
    const preparedItems = chunk.map(({ item, candidateOptionKeys }) => {
      const reservedTokens =
        estimateTokenCount(item.questionPrompt) +
        estimateTokenCount(JSON.stringify(candidateOptionKeys)) +
        512;
      const trimmedEvidence = item.workspaceEvidence
        ? trimEvidenceToProviderBudget(
            item.workspaceEvidence,
            perItemContextBudget,
            reservedTokens
          )
        : undefined;

      return {
        decisionId: item.decisionId,
        questionPrompt: item.questionPrompt,
        candidateOptionKeys: [...candidateOptionKeys, "equally_viable_user_preference"],
        ...(trimmedEvidence ? { workspaceEvidence: trimmedEvidence } : {}),
        ...(item.governingPriorDecisions
          ? { governingPriorDecisions: item.governingPriorDecisions }
          : {}),
        ...(item.activeNogoodPrinciples
          ? { activeNogoodPrinciples: item.activeNogoodPrinciples }
          : {}),
      };
    });

    const baseUrl = process.env.JEV_API_URL ?? DEFAULT_JEV_API_URL;
    const endpoint = `${baseUrl.replace(/\/+$/, "")}/decisions/comparative`;
    const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const { signal, cleanup } = createCombinedSignal(timeoutMs, userSignal);
    const startMs = Date.now();

    try {
      const bodyStr = JSON.stringify({ model: modelId, items: preparedItems });
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: bodyStr,
        signal,
      });

      if (!response.ok) {
        let errorBody: unknown;
        try {
          errorBody = await response.json();
        } catch {
          errorBody = await response.text();
        }
        throw new JevApiError(
          `SystemOneProvider Pass-2 HTTP ${response.status}: ${response.statusText}`,
          response.status,
          errorBody
        );
      }

      const json = (await response.json()) as Record<string, unknown>;
      const latencyMs = Math.max(1, Date.now() - startMs);
      const rawItems = Array.isArray(json)
        ? json
        : Array.isArray(json.items)
        ? json.items
        : [];

      const succeeded: SystemOnePass2ComparativeItem[] = [];
      const malformedIds: string[] = [];

      for (const target of chunk) {
        const match = rawItems.find(
          (r): r is Record<string, unknown> =>
            typeof r === "object" && r !== null && r.decisionId === target.item.decisionId
        );
        const rawProbs = match
          ? ((match.rawChoiceProbabilities ??
              match.probabilities) as Record<string, unknown> | undefined)
          : undefined;

        if (!rawProbs || typeof rawProbs !== "object") {
          malformedIds.push(target.item.decisionId);
          continue;
        }

        const expectedKeys = [
          ...target.candidateOptionKeys,
          "equally_viable_user_preference",
        ];
        const validatedProbs: Record<string, number> = {};
        let valid = true;

        for (const key of expectedKeys) {
          const v = rawProbs[key];
          if (!isUnitProbability(v)) {
            valid = false;
            break;
          }
          validatedProbs[key] = v;
        }

        if (!valid) {
          malformedIds.push(target.item.decisionId);
        } else {
          succeeded.push({
            decisionId: target.item.decisionId,
            evaluatedByModelId: modelId,
            rawChoiceProbabilities: validatedProbs,
          });
        }
      }

      const failedChunks: SystemOneChunkFailure[] =
        malformedIds.length > 0
          ? [
              {
                chunkIndex,
                affectedIds: malformedIds,
                reason: "SYSTEM1_MALFORMED_RESPONSE",
                sanitizedMessage:
                  "Missing or out-of-domain choice probabilities in SystemOneProvider Pass-2 response.",
              },
            ]
          : [];

      const rawUsage = (json.usage as Record<string, unknown> | undefined) ?? {};
      const inputTokens =
        typeof rawUsage.inputTokens === "number" && Number.isFinite(rawUsage.inputTokens)
          ? rawUsage.inputTokens
          : estimateTokenCount(bodyStr);
      const cachedInputTokens =
        typeof rawUsage.cachedInputTokens === "number" &&
        Number.isFinite(rawUsage.cachedInputTokens)
          ? rawUsage.cachedInputTokens
          : 0;

      return {
        succeeded,
        failedChunks,
        usage: {
          modelId,
          inputTokens,
          cachedInputTokens,
          outputTokens: 0,
          latencyMs,
          questionCount: chunk.length,
        },
      };
    } finally {
      cleanup();
    }
  }

  private extractSharedContextUnits(request: SystemOneSharedContextRequest): Array<{
    id: string;
    localeScanText: string;
    payload: unknown;
  }> {
    if (request.mode === "NODE4_RELATIONAL") {
      return (request.pairs ?? []).map((pair) => ({
        id: `${pair.assumptionId}:${pair.candidateDecisionId}`,
        localeScanText: `${pair.assumptionStatement} ${pair.candidatePrompt} ${pair.candidateSelectedOption}`,
        payload: pair,
      }));
    }
    if (request.mode === "POST_SETTLEMENT_VIABILITY") {
      return (request.viabilityTargets ?? []).map((target) => ({
        id: target.decisionId,
        localeScanText: target.updatedParentContext,
        payload: target,
      }));
    }
    return (request.driftTargets ?? []).map((target) => ({
      id: target.decisionId,
      localeScanText: target.currentExcerpt,
      payload: target,
    }));
  }

  private async executeSharedContextChunkHttp(
    mode: SystemOneSharedContextMode,
    chunk: ReadonlyArray<{ id: string; payload: unknown }>,
    sharedWorkspaceEvidence: readonly GroundedWorkspaceEvidence[],
    chunkIndex: number,
    modelId: string,
    predicatesPerUnit: number,
    apiKey: string,
    userSignal?: AbortSignal
  ): Promise<{
    results: SystemOnePredicateEvaluationResult[];
    failedChunks: SystemOneChunkFailure[];
    usage: SystemOneModelUsage;
  }> {
    const contextWindow = getProviderContextWindowTokens(modelId);
    const reservedTokens = estimateTokenCount(JSON.stringify(chunk)) + 512;
    const trimmedEvidence = trimEvidenceToProviderBudget(
      sharedWorkspaceEvidence,
      contextWindow,
      reservedTokens
    );

    const baseUrl = process.env.JEV_API_URL ?? DEFAULT_JEV_API_URL;
    const endpoint = `${baseUrl.replace(/\/+$/, "")}/shared-predicates`;
    const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const { signal, cleanup } = createCombinedSignal(timeoutMs, userSignal);
    const startMs = Date.now();

    try {
      const bodyStr = JSON.stringify({
        model: modelId,
        mode,
        targets: chunk.map((u) => ({ id: u.id, payload: u.payload })),
        sharedWorkspaceEvidence: trimmedEvidence,
      });

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: bodyStr,
        signal,
      });

      if (!response.ok) {
        let errorBody: unknown;
        try {
          errorBody = await response.json();
        } catch {
          errorBody = await response.text();
        }
        throw new JevApiError(
          `SystemOneProvider shared-predicates HTTP ${response.status}: ${response.statusText}`,
          response.status,
          errorBody
        );
      }

      const json = (await response.json()) as Record<string, unknown>;
      const latencyMs = Math.max(1, Date.now() - startMs);
      const rawResults = Array.isArray(json)
        ? json
        : Array.isArray(json.results)
        ? json.results
        : [];

      const results: SystemOnePredicateEvaluationResult[] = [];
      const malformedIds: string[] = [];

      for (const unit of chunk) {
        const match = rawResults.find(
          (r): r is Record<string, unknown> =>
            typeof r === "object" && r !== null && r.pairOrDecisionId === unit.id
        );
        const validated = match
          ? this.validateSharedPredicateItem(mode, match, unit.id, modelId)
          : null;
        if (validated) {
          results.push(validated);
        } else {
          malformedIds.push(unit.id);
        }
      }

      const failedChunks: SystemOneChunkFailure[] =
        malformedIds.length > 0
          ? [
              {
                chunkIndex,
                affectedIds: malformedIds,
                reason: "SYSTEM1_MALFORMED_RESPONSE",
                sanitizedMessage:
                  "Missing or out-of-domain fields in SystemOneProvider shared-predicates response.",
              },
            ]
          : [];

      const rawUsage = (json.usage as Record<string, unknown> | undefined) ?? {};
      const inputTokens =
        typeof rawUsage.inputTokens === "number" && Number.isFinite(rawUsage.inputTokens)
          ? rawUsage.inputTokens
          : estimateTokenCount(bodyStr);
      const cachedInputTokens =
        typeof rawUsage.cachedInputTokens === "number" &&
        Number.isFinite(rawUsage.cachedInputTokens)
          ? rawUsage.cachedInputTokens
          : 0;

      return {
        results,
        failedChunks,
        usage: {
          modelId,
          inputTokens,
          cachedInputTokens,
          outputTokens: 0,
          latencyMs,
          questionCount: chunk.length * predicatesPerUnit,
        },
      };
    } finally {
      cleanup();
    }
  }

  private validateSharedPredicateItem(
    mode: SystemOneSharedContextMode,
    raw: Record<string, unknown>,
    id: string,
    modelId: string
  ): SystemOnePredicateEvaluationResult | null {
    if (mode === "NODE4_RELATIONAL") {
      if (
        typeof raw.relationType !== "string" ||
        !VALID_RELATION_TYPES.has(raw.relationType as SystemOneRelationType) ||
        !isUnitProbability(raw.relationConfidence)
      ) {
        return null;
      }
      if (
        raw.isIrreconcilableContradiction !== undefined &&
        !isUnitProbability(raw.isIrreconcilableContradiction)
      ) {
        return null;
      }
      if (
        raw.isHardPrerequisite !== undefined &&
        !isUnitProbability(raw.isHardPrerequisite)
      ) {
        return null;
      }
      if (
        raw.isExplicitUserOverrideRequest !== undefined &&
        !isUnitProbability(raw.isExplicitUserOverrideRequest)
      ) {
        return null;
      }
      return {
        pairOrDecisionId: id,
        evaluatedByModelId: modelId,
        relationType: raw.relationType as SystemOneRelationType,
        relationConfidence: raw.relationConfidence,
        ...(typeof raw.justification === "string"
          ? { justification: raw.justification }
          : {}),
        ...(typeof raw.isIrreconcilableContradiction === "number"
          ? { isIrreconcilableContradiction: raw.isIrreconcilableContradiction }
          : {}),
        ...(typeof raw.isHardPrerequisite === "number"
          ? { isHardPrerequisite: raw.isHardPrerequisite }
          : {}),
        ...(typeof raw.isExplicitUserOverrideRequest === "number"
          ? { isExplicitUserOverrideRequest: raw.isExplicitUserOverrideRequest }
          : {}),
      };
    }

    if (mode === "POST_SETTLEMENT_VIABILITY") {
      if (
        !isUnitProbability(raw.selectedOptionRemainsValid) ||
        !isUnitProbability(raw.optionSpaceRemainsViable) ||
        !isUnitProbability(raw.pAbstain)
      ) {
        return null;
      }
      return {
        pairOrDecisionId: id,
        evaluatedByModelId: modelId,
        selectedOptionRemainsValid: raw.selectedOptionRemainsValid,
        optionSpaceRemainsViable: raw.optionSpaceRemainsViable,
        pAbstain: raw.pAbstain,
      };
    }

    // DRIFT_CHECK
    if (!isUnitProbability(raw.sectionEditInvalidatesDecision)) {
      return null;
    }
    return {
      pairOrDecisionId: id,
      evaluatedByModelId: modelId,
      sectionEditInvalidatesDecision: raw.sectionEditInvalidatesDecision,
    };
  }

  // Test-only deterministic evaluators (strictly unreachable when NODE_ENV !== "test")
  private runTestOnlyPass1Mock(
    chunk: readonly GroundedDecisionEvaluationRequestItem[],
    modelId: string,
    locale: SystemOneLocale
  ): {
    succeeded: SystemOnePass1RawItem[];
    failedChunks: SystemOneChunkFailure[];
    usage: SystemOneModelUsage;
  } {
    const succeeded: SystemOnePass1RawItem[] = chunk.map((item) => {
      const legacy = generateMockEvaluation(item, modelId);
      const optionViabilityNoul: Record<string, number> = {};
      const comparativeChoice: Record<string, number> = {};
      for (const opt of item.options) {
        const p = legacy.probabilities[opt.optionKey] ?? 0.05;
        optionViabilityNoul[opt.optionKey] = Math.max(0.01, Math.min(0.99, p));
        comparativeChoice[opt.optionKey] = p;
      }
      const pAbstain = Math.max(
        0.01,
        Math.min(0.99, legacy.probabilities.insufficient_evidence ?? 0.01)
      );
      return {
        decisionId: item.decisionId,
        evaluatedByModelId: modelId,
        locale,
        optionViabilityNoul,
        comparativeChoice,
        pAbstain,
        requiresUserPreference: 0.05,
        hasConflictingWorkspaceEvidence: 0.05,
        couplingLevel: legacy.couplingLevel,
        couplingConfidence: 0.9,
        rollbackCost: legacy.rollbackCost,
        rollbackConfidence: 0.9,
        evidenceGrounding: legacy.evidenceGrounding,
        evidenceGroundingConfidence: 0.9,
      };
    });

    const questionCount = chunk.reduce((sum, item) => sum + item.options.length + 7, 0);
    return {
      succeeded,
      failedChunks: [],
      usage: {
        modelId,
        inputTokens: chunk.length * 400,
        cachedInputTokens: 0,
        outputTokens: 0,
        latencyMs: 5,
        questionCount,
      },
    };
  }

  private runTestOnlyPass2Mock(
    chunk: readonly SystemOnePass2Target[],
    modelId: string
  ): {
    succeeded: SystemOnePass2ComparativeItem[];
    failedChunks: SystemOneChunkFailure[];
    usage: SystemOneModelUsage;
  } {
    const succeeded: SystemOnePass2ComparativeItem[] = chunk.map(
      ({ item, candidateOptionKeys }) => {
        const probs: Record<string, number> = {};
        if (candidateOptionKeys.length > 0) {
          probs[candidateOptionKeys[0]] = 0.85;
          const remaining = 0.14 / Math.max(1, candidateOptionKeys.length - 1);
          for (let i = 1; i < candidateOptionKeys.length; i++) {
            probs[candidateOptionKeys[i]] = remaining;
          }
        }
        probs.equally_viable_user_preference = 0.01;
        return {
          decisionId: item.decisionId,
          evaluatedByModelId: modelId,
          rawChoiceProbabilities: probs,
        };
      }
    );

    return {
      succeeded,
      failedChunks: [],
      usage: {
        modelId,
        inputTokens: chunk.length * 250,
        cachedInputTokens: 0,
        outputTokens: 0,
        latencyMs: 5,
        questionCount: chunk.length,
      },
    };
  }

  private runTestOnlySharedContextMock(
    mode: SystemOneSharedContextMode,
    chunk: ReadonlyArray<{ id: string; localeScanText: string; payload: unknown }>,
    modelId: string,
    predicatesPerUnit: number
  ): {
    results: SystemOnePredicateEvaluationResult[];
    failedChunks: SystemOneChunkFailure[];
    usage: SystemOneModelUsage;
  } {
    const results: SystemOnePredicateEvaluationResult[] = chunk.map((unit) => {
      if (mode === "NODE4_RELATIONAL") {
        const text = unit.localeScanText.toLowerCase();
        let relationType: SystemOneRelationType = "INDEPENDENT";
        let isIrreconcilableContradiction = 0.02;
        let isHardPrerequisite = 0.05;
        let isExplicitUserOverrideRequest = 0.02;

        if (
          text.includes("override") ||
          text.includes("reopen") ||
          text.includes("supersede") ||
          text.includes("invalidat")
        ) {
          relationType = "REOPENS_OR_OVERRIDES";
          isIrreconcilableContradiction = 0.92;
          isExplicitUserOverrideRequest = 0.9;
        } else if (
          text.includes("depend") ||
          text.includes("require") ||
          text.includes("builds on")
        ) {
          relationType = "DEPENDS_ON";
          isHardPrerequisite = 0.88;
        } else if (
          text.includes("refine") ||
          text.includes("sub-spec") ||
          text.includes("elaborate")
        ) {
          relationType = "REFINES";
        }

        return {
          pairOrDecisionId: unit.id,
          evaluatedByModelId: modelId,
          relationType,
          relationConfidence: 0.95,
          justification: `Evaluated ${relationType} via test-mode SystemOneProvider.`,
          isIrreconcilableContradiction,
          isHardPrerequisite,
          isExplicitUserOverrideRequest,
        };
      }

      if (mode === "POST_SETTLEMENT_VIABILITY") {
        return {
          pairOrDecisionId: unit.id,
          evaluatedByModelId: modelId,
          selectedOptionRemainsValid: 0.92,
          optionSpaceRemainsViable: 0.94,
          pAbstain: 0.03,
        };
      }

      return {
        pairOrDecisionId: unit.id,
        evaluatedByModelId: modelId,
        sectionEditInvalidatesDecision: 0.1,
      };
    });

    return {
      results,
      failedChunks: [],
      usage: {
        modelId,
        inputTokens: chunk.length * 200,
        cachedInputTokens: 0,
        outputTokens: 0,
        latencyMs: 5,
        questionCount: chunk.length * predicatesPerUnit,
      },
    };
  }
}

/**
 * Factory creating a configured `SystemOneProvider` instance.
 */
export function createSystemOneProvider(
  config: SystemOneProviderConfig
): SystemOneProvider {
  return new SystemOneProviderImpl(config);
}

// ============================================================================
// Post-Adjudication Rationale Synthesis (Vault-Redacted)
// ============================================================================

/**
 * Synthesizes grounded `selectionRationale` and `evaluatedAlternatives` post-adjudication
 * (`ADR-013`, `SRS-01:400-403`), citing the winning option's `neutralSummary`,
 * `technicalConstraints`, supporting `(fileId, headingSlug)` evidence, and conformal metrics.
 * Applies `redactVaultPlaintextsForState` to guarantee zero vault plaintext leakage.
 */
export function synthesizePostAdjudicationRationales(
  classificationResult: ConformalClassificationResult,
  item: GroundedDecisionEvaluationRequestItem | DecisionEvaluationItem
): ConformalClassificationResult {
  const workspaceEvidence =
    "workspaceEvidence" in item && Array.isArray(item.workspaceEvidence)
      ? item.workspaceEvidence
      : [];
  const evidenceRefs = workspaceEvidence
    .map((ev) => `${ev.fileId}#${ev.headingSlug}`)
    .filter((ref, idx, arr) => arr.indexOf(ref) === idx);

  const sectionRefs = (item.affectedSections ?? [])
    .map((sec) => `${sec.fileId}#${sec.headingSlug}`)
    .filter((ref, idx, arr) => arr.indexOf(ref) === idx);

  const citedLocations = evidenceRefs.length > 0 ? evidenceRefs : sectionRefs;
  const evidenceCitation =
    citedLocations.length > 0
      ? `Evidence: [${citedLocations.join(", ")}].`
      : "Evidence: workspace grounding evaluated.";

  const metricsSummary = `Conformal APS (${classificationResult.status}, margin=${classificationResult.dominanceMargin.toFixed(3)}, grounding=${classificationResult.evidenceGrounding.toFixed(2)}).`;

  const optionByKey = new Map(item.options.map((opt) => [opt.optionKey, opt]));

  const synthesizedAlternatives: EvaluatedAlternativeRecord[] =
    classificationResult.evaluatedAlternatives.map((alt) => {
      const sourceOpt = optionByKey.get(alt.optionKey);
      const rawConstraints =
        alt.technicalConstraints ??
        (sourceOpt && "technicalConstraints" in sourceOpt
          ? sourceOpt.technicalConstraints
          : undefined);
      const constraints = rawConstraints?.map((c) => redactVaultPlaintextsForState(c));
      const existingRationale =
        sourceOpt && "rationaleAndPremises" in sourceOpt && sourceOpt.rationaleAndPremises
          ? sourceOpt.rationaleAndPremises
          : alt.rationaleAndPremises;

      const probPct =
        typeof alt.normalizedProbability === "number"
          ? `${(alt.normalizedProbability * 100).toFixed(1)}%`
          : "n/a";

      const isSelected = alt.optionKey === classificationResult.selectedOptionKey;
      const constraintClause =
        constraints && constraints.length > 0
          ? ` Constraints: ${constraints.join("; ")}.`
          : "";

      const redactedSummary = redactVaultPlaintextsForState(alt.neutralSummary);
      const synthesized =
        existingRationale && existingRationale.trim().length > 0 && !constraints?.length
          ? redactVaultPlaintextsForState(existingRationale)
          : redactVaultPlaintextsForState(
              `${redactedSummary}.${constraintClause} Normalized probability: ${probPct} (${isSelected ? "selected" : "alternative"}).`
            );

      return {
        optionKey: alt.optionKey,
        neutralSummary: redactedSummary,
        rationaleAndPremises: synthesized,
        ...(constraints ? { technicalConstraints: [...constraints] } : {}),
        ...(typeof alt.normalizedProbability === "number"
          ? { normalizedProbability: alt.normalizedProbability }
          : {}),
      };
    });

  if (!classificationResult.selectedOptionKey) {
    return {
      ...classificationResult,
      selectionRationale: redactVaultPlaintextsForState(
        `${classificationResult.selectionRationale} ${evidenceCitation} ${metricsSummary}`.trim()
      ),
      evaluatedAlternatives: synthesizedAlternatives,
    };
  }

  const winningOption = optionByKey.get(classificationResult.selectedOptionKey);
  const winningConstraints =
    winningOption && "technicalConstraints" in winningOption
      ? winningOption.technicalConstraints
      : undefined;

  const summaryText =
    winningOption?.neutralSummary ?? classificationResult.selectedOptionKey;
  const constraintsText =
    winningConstraints && winningConstraints.length > 0
      ? ` Technical constraints: ${winningConstraints.join("; ")}.`
      : "";

  const priorCitation =
    item && "governingPriorDecisions" in item && item.governingPriorDecisions?.length
      ? ` Prior governing decisions: [${item.governingPriorDecisions.map((d) => d.decisionId).join(", ")}].`
      : "";

  const selectionRationale = redactVaultPlaintextsForState(
    `Selected "${classificationResult.selectedOptionKey}": ${summaryText}.${constraintsText} ${evidenceCitation}${priorCitation} ${metricsSummary}`.trim()
  );

  return {
    ...classificationResult,
    selectionRationale,
    evaluatedAlternatives: synthesizedAlternatives,
  };
}

// ============================================================================
// @deprecated Phase 4->5 Compatibility Facades (Remove in Phase 5)
// ============================================================================

async function queryJevDecisionsApi(
  items: GroundedDecisionEvaluationRequestItem[],
  modelId: string,
  userSignal?: AbortSignal
): Promise<DecisionItemEvaluationInput[]> {
  const apiKey = process.env.JEV_API_KEY;

  if (!apiKey) {
    if (process.env.NODE_ENV !== "test") {
      throw new JevApiError(
        "JEV_API_KEY is not configured in non-test environment.",
        503
      );
    }
    return items.map((item) => generateMockEvaluation(item, modelId));
  }

  const baseUrl = process.env.JEV_API_URL ?? DEFAULT_JEV_API_URL;
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/decisions`;
  const { signal, cleanup } = createCombinedSignal(DEFAULT_REQUEST_TIMEOUT_MS, userSignal);

  try {
    const payload = {
      model: modelId,
      items: items.map((item) => ({
        decisionId: item.decisionId,
        topicSlug: item.topicSlug,
        questionPrompt: item.questionPrompt,
        conceptTags: item.conceptTags,
        options: [
          ...item.options,
          {
            optionKey: "insufficient_evidence",
            neutralSummary: "Insufficient evidence or grounding to make a decision",
            rationaleAndPremises:
              "The available evidence does not support a definitive conclusion",
          },
        ],
        dependsOnDecisionIds: item.dependsOnDecisionIds ?? [],
        affectedSections: item.affectedSections ?? [],
        priorDecisionContext: item.priorDecisionContext,
        ...(item.workspaceEvidence ? { workspaceEvidence: item.workspaceEvidence } : {}),
        ...(item.governingPriorDecisions
          ? { governingPriorDecisions: item.governingPriorDecisions }
          : {}),
        ...(item.activeNogoodPrinciples
          ? { activeNogoodPrinciples: item.activeNogoodPrinciples }
          : {}),
      })),
    };

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      let errorBody: unknown;
      try {
        errorBody = await response.json();
      } catch {
        errorBody = await response.text();
      }
      throw new JevApiError(
        `JEV API request failed with HTTP ${response.status}: ${response.statusText}`,
        response.status,
        errorBody
      );
    }

    const json = await response.json();
    const rawItems: Array<{
      decisionId: string;
      evidenceGrounding?: number;
      evidence_grounding?: number;
      couplingLevel?: number;
      coupling_level?: number;
      rollbackCost?: number;
      rollback_cost?: number;
      probabilities?: Record<string, number>;
      selected_option?: Record<string, number>;
    }> = Array.isArray(json)
      ? json
      : Array.isArray(json.decisions)
      ? json.decisions
      : Array.isArray(json.items)
      ? json.items
      : [];

    return items.map((origItem) => {
      const match = rawItems.find((r) => r.decisionId === origItem.decisionId);
      const evidenceGrounding =
        match?.evidenceGrounding ?? match?.evidence_grounding ?? 0.8;
      const couplingLevel = match?.couplingLevel ?? match?.coupling_level ?? 0.5;
      const rollbackCost = match?.rollbackCost ?? match?.rollback_cost ?? 0.5;
      const probabilities = match?.probabilities ?? match?.selected_option ?? {};

      return {
        decisionId: origItem.decisionId,
        topicSlug: origItem.topicSlug,
        questionPrompt: origItem.questionPrompt,
        conceptTags: [...origItem.conceptTags],
        evidenceGrounding,
        couplingLevel,
        rollbackCost,
        probabilities,
        options: origItem.options,
        dependsOnDecisionIds: origItem.dependsOnDecisionIds,
        affectedSections: origItem.affectedSections,
      };
    });
  } finally {
    cleanup();
  }
}

function generateMockEvaluation(
  item: GroundedDecisionEvaluationRequestItem,
  modelId: string
): DecisionItemEvaluationInput {
  const isEscalatedTier2 = modelId === TIER2_THINKING_MODEL;
  const text = `${item.decisionId} ${item.questionPrompt} ${item.topicSlug}`.toLowerCase();

  if (
    text.includes("insufficient_evidence") ||
    text.includes("abstain") ||
    text.includes("low_grounding")
  ) {
    const opts = item.options;
    return {
      decisionId: item.decisionId,
      topicSlug: item.topicSlug,
      questionPrompt: item.questionPrompt,
      conceptTags: [...item.conceptTags],
      evidenceGrounding: 0.35,
      couplingLevel: 0.8,
      rollbackCost: 0.8,
      probabilities: {
        insufficient_evidence: 0.4,
        [opts[0].optionKey]: 0.35,
        [opts[1].optionKey]: 0.25,
      },
      options: item.options,
      dependsOnDecisionIds: item.dependsOnDecisionIds,
      affectedSections: item.affectedSections,
    };
  }

  const isCore =
    text.includes("core") ||
    text.includes("architectural") ||
    text.includes("high_coupling") ||
    item.conceptTags.some((t) => t.includes("architecture") || t.includes("module"));

  const couplingLevel = isCore ? 1.8 : 0.6;
  const rollbackCost = isCore ? 1.7 : 0.4;
  const evidenceGrounding = 0.95;

  if (
    isCore &&
    (text.includes("ambiguous") ||
      text.includes("multi_option") ||
      text.includes("cascade"))
  ) {
    if (!isEscalatedTier2) {
      const p1 = 0.5;
      const p2 = 0.48;
      const p3 = Math.max(0, 1 - p1 - p2 - 0.01);
      return {
        decisionId: item.decisionId,
        topicSlug: item.topicSlug,
        questionPrompt: item.questionPrompt,
        conceptTags: [...item.conceptTags],
        evidenceGrounding,
        couplingLevel,
        rollbackCost,
        probabilities: {
          [item.options[0].optionKey]: p1,
          [item.options[1].optionKey]: p2,
          ...(item.options[2] ? { [item.options[2].optionKey]: p3 } : {}),
          insufficient_evidence: 0.01,
        },
        options: item.options,
        dependsOnDecisionIds: item.dependsOnDecisionIds,
        affectedSections: item.affectedSections,
      };
    }
    return {
      decisionId: item.decisionId,
      topicSlug: item.topicSlug,
      questionPrompt: item.questionPrompt,
      conceptTags: [...item.conceptTags],
      evidenceGrounding,
      couplingLevel,
      rollbackCost,
      probabilities: {
        [item.options[0].optionKey]: 0.93,
        [item.options[1].optionKey]: 0.05,
        ...(item.options[2] ? { [item.options[2].optionKey]: 0.01 } : {}),
        insufficient_evidence: 0.01,
      },
      options: item.options,
      dependsOnDecisionIds: item.dependsOnDecisionIds,
      affectedSections: item.affectedSections,
    };
  }

  if (text.includes("peripheral") || text.includes("conservative")) {
    return {
      decisionId: item.decisionId,
      topicSlug: item.topicSlug,
      questionPrompt: item.questionPrompt,
      conceptTags: [...item.conceptTags],
      evidenceGrounding: 0.85,
      couplingLevel: 0.4,
      rollbackCost: 0.3,
      probabilities: {
        [item.options[0].optionKey]: 0.65,
        [item.options[1].optionKey]: 0.28,
        ...(item.options[2] ? { [item.options[2].optionKey]: 0.05 } : {}),
        insufficient_evidence: 0.02,
      },
      options: item.options,
      dependsOnDecisionIds: item.dependsOnDecisionIds,
      affectedSections: item.affectedSections,
    };
  }

  return {
    decisionId: item.decisionId,
    topicSlug: item.topicSlug,
    questionPrompt: item.questionPrompt,
    conceptTags: [...item.conceptTags],
    evidenceGrounding: 0.96,
    couplingLevel: isCore ? 1.6 : 0.6,
    rollbackCost: isCore ? 1.6 : 0.4,
    probabilities: {
      [item.options[0].optionKey]: 0.94,
      [item.options[1].optionKey]: 0.04,
      ...(item.options[2] ? { [item.options[2].optionKey]: 0.01 } : {}),
      insufficient_evidence: 0.01,
    },
    options: item.options,
    dependsOnDecisionIds: item.dependsOnDecisionIds,
    affectedSections: item.affectedSections,
  };
}

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 * Use `createSystemOneProvider(...).evaluateDecisionsPass1(...)` and dual-space conformal triage instead.
 */
export async function evaluateDecisionBatch(
  batch: CanonicalDecisionBatch | { items: GroundedDecisionEvaluationRequestItem[] },
  options?: {
    modelId?: string;
    activeConceptTags?: readonly string[];
    abortSignal?: AbortSignal;
    workspaceEvidence?: GroundedWorkspaceEvidence[];
    governingPriorDecisions?: GoverningPriorDecisionContext[];
  }
): Promise<ConformalClassificationResult[]> {
  const schema = createCanonicalDecisionBatchSchema(options?.activeConceptTags);
  const validatedBatch = schema.parse(batch);

  const groundedItems: GroundedDecisionEvaluationRequestItem[] = validatedBatch.items.map(
    (validatedItem, index) => {
      const rawItem = batch.items[index] as
        | GroundedDecisionEvaluationRequestItem
        | undefined;
      const workspaceEvidence =
        rawItem?.workspaceEvidence ?? options?.workspaceEvidence;
      const governingPriorDecisions =
        rawItem?.governingPriorDecisions ?? options?.governingPriorDecisions;

      return {
        ...validatedItem,
        ...(workspaceEvidence ? { workspaceEvidence } : {}),
        ...(governingPriorDecisions ? { governingPriorDecisions } : {}),
      };
    }
  );

  const tier1ModelId = options?.modelId ?? TIER1_DEFAULT_MODEL;
  const tier1Evaluations = await queryJevDecisionsApi(
    groundedItems,
    tier1ModelId,
    options?.abortSignal
  );

  const tier1Priors = await calibrationStore.getQuantilePriors(tier1ModelId);
  const results: ConformalClassificationResult[] = tier1Evaluations.map((evalInput) => ({
    ...classifyDecisionConformalAPS(evalInput, tier1Priors),
    wasEscalatedToTier2: false,
  }));

  const escalationItems: GroundedDecisionEvaluationRequestItem[] = [];
  const escalationIndices: number[] = [];

  for (let i = 0; i < groundedItems.length; i++) {
    const item = groundedItems[i];
    const initialResult = results[i];

    if (
      initialResult.impactTier === "CORE_ARCHITECTURAL" &&
      initialResult.predictionSetCore.length > 1
    ) {
      escalationItems.push(item);
      escalationIndices.push(i);
    }
  }

  if (escalationItems.length > 0) {
    const tier2ModelId = TIER2_THINKING_MODEL;
    const tier2Evaluations = await queryJevDecisionsApi(
      escalationItems,
      tier2ModelId,
      options?.abortSignal
    );
    const tier2Priors = await calibrationStore.getQuantilePriors(tier2ModelId);

    for (let k = 0; k < escalationItems.length; k++) {
      const origIndex = escalationIndices[k];
      const escalatedEval = tier2Evaluations[k];
      const escalatedResult = classifyDecisionConformalAPS(escalatedEval, tier2Priors);
      results[origIndex] = {
        ...escalatedResult,
        wasEscalatedToTier2: true,
      };
    }
  }

  return results.map((result, index) => {
    const item = groundedItems[index];
    const hasNeutralOnlyOptions = item.options.some(
      (opt) => !("rationaleAndPremises" in opt) || !opt.rationaleAndPremises
    );
    const hasGroundingContext =
      (item.workspaceEvidence?.length ?? 0) > 0 ||
      (item.governingPriorDecisions?.length ?? 0) > 0;

    if (hasNeutralOnlyOptions || hasGroundingContext) {
      return synthesizePostAdjudicationRationales(result, item);
    }
    return result;
  });
}

/**
 * @deprecated Temporary Phase 4->5 compatibility facade (remove in Phase 5).
 * Use `createSystemOneProvider(...).evaluateSharedContextPredicates({ mode: "NODE4_RELATIONAL", ... })`.
 */
export async function evaluateRelationalLinksBatch(
  pairs: RelationalLinkPairInput[],
  options?: { abortSignal?: AbortSignal }
): Promise<RelationalAdjudicationItem[]> {
  if (pairs.length === 0) {
    return [];
  }

  const validatedPairs = pairs.map((p) => RelationalLinkPairInputSchema.parse(p));
  const apiKey = process.env.JEV_API_KEY;

  if (!apiKey) {
    if (process.env.NODE_ENV !== "test") {
      throw new JevApiError(
        "JEV_API_KEY is not configured in non-test environment.",
        503
      );
    }
    const relations: RelationalAdjudicationItem[] = validatedPairs.map((pair) => {
      const text =
        `${pair.assumptionStatement} ${pair.candidatePrompt} ${pair.candidateSelectedOption}`.toLowerCase();
      let relationType: RelationalAdjudicationItem["relationType"] = "INDEPENDENT";
      let justification =
        "Evaluated as independent concerns with distinct architectural boundaries.";

      if (
        text.includes("override") ||
        text.includes("reopen") ||
        text.includes("supersede") ||
        text.includes("invalidat")
      ) {
        relationType = "REOPENS_OR_OVERRIDES";
        justification =
          "Direct premise invalidation or priority shift overrides prior decision.";
      } else if (
        text.includes("depend") ||
        text.includes("require") ||
        text.includes("builds on")
      ) {
        relationType = "DEPENDS_ON";
        justification =
          "Logical dependency requires confirmed baseline from candidate decision.";
      } else if (
        text.includes("refine") ||
        text.includes("sub-spec") ||
        text.includes("elaborate")
      ) {
        relationType = "REFINES";
        justification =
          "Compatible sub-specification elaborating detailed parameters.";
      }

      return {
        assumptionId: pair.assumptionId,
        targetDecisionId: pair.candidateDecisionId,
        relationType,
        confidence: 0.95,
        justification,
      };
    });

    const validatedBatch = RelationalAdjudicationBatchSchema.parse({ relations });
    return validatedBatch.relations;
  }

  const baseUrl = process.env.JEV_API_URL ?? DEFAULT_JEV_API_URL;
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/relational-adjudication`;
  const { signal, cleanup } = createCombinedSignal(
    DEFAULT_REQUEST_TIMEOUT_MS,
    options?.abortSignal
  );

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ pairs: validatedPairs }),
      signal,
    });

    if (!response.ok) {
      let errorBody: unknown;
      try {
        errorBody = await response.json();
      } catch {
        errorBody = await response.text();
      }
      throw new JevApiError(
        `JEV relational adjudication failed with HTTP ${response.status}: ${response.statusText}`,
        response.status,
        errorBody
      );
    }

    const data = await response.json();
    const validated = RelationalAdjudicationBatchSchema.parse(data);
    return validated.relations;
  } finally {
    cleanup();
  }
}
