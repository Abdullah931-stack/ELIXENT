/**
 * Deterministic Local Candidate Decision Retriever (ATMS Stage 2 — Step 1)
 *
 * Implements `ELIXENT-ARCH-02` §5.1 deterministic top-K candidate retrieval over
 * `state.master_ledger` prior to relational link adjudication (`POST /v1/decisions`),
 * combining three orthogonal retrieval signals:
 *
 * 1. AST Section Proximity (`astProximityScore` in `[0, 1]`):
 *    Structural overlap across `(fileId, headingSlug)` targets (exact match = 1.0,
 *    hierarchical slug ancestor/child prefix = 0.5, disjoint = 0.0).
 *    STRICT ARCHITECTURAL INVARIANT: Sharing `fileId` and `headingSlug` is strictly
 *    a candidate retrieval signal for comparison, NEVER an automatic dependency edge —
 *    allowing multiple independent conservative sub-decisions to coexist under the
 *    same document heading without false forced linking.
 *
 * 2. Concept Tags Intersection (`conceptTagScore` in `[0, 1]`):
 *    Jaccard similarity (`|T_A ∩ T_D| / |T_A ∪ T_D|`) across project-scoped `conceptTags`
 *    with zero hardcoded tag whitelist restrictions.
 *
 * 3. BM25 Lexical Match (`lexicalBm25Score` in `[0, 1)`):
 *    Okapi BM25 similarity (`bm25 / (1 + bm25)`) between the assumption statement and
 *    each prior decision's `topicSlug`, `questionPrompt`, `selectedOptionKey`,
 *    `selectionRationale`, and `evaluatedAlternatives`.
 */

import {
  LexicalBM25SearchEngine,
  tokenizeLexicalText,
  type DocumentChunk,
} from "@/core/workspace/lexical-bm25";
import {
  isSystemReservedDecisionId,
  normalizeConceptTag,
} from "../taxonomy/predefined-tags";
import { isDecisionNodeActive, type ATMSDecisionNode } from "./dag";

// ============================================================================
// 1. Exported Constants & Contracts
// ============================================================================

export const DEFAULT_MAX_CANDIDATE_DECISIONS = 6;

export const CANDIDATE_RETRIEVAL_WEIGHTS = {
  astSectionProximity: 3.0,
  conceptTagOverlap: 2.0,
  lexicalBm25: 1.5,
  graphNeighborhood: 1.25,
  weightPriorBoost: 0.35,
} as const;

export interface CandidateRetrievalInput {
  assumptionId: string;
  statement?: string;
  assumptionStatement?: string;
  conceptTags: readonly string[];
  affectedSections?: ReadonlyArray<{ fileId: string; headingSlug: string }>;
  dependsOn?: readonly string[];
  readonly candidateDecisionIds?: readonly string[];
}

export interface CandidateRetrievalBatchOptions {
  readonly maxCandidates?: number;
  readonly includeInactive?: boolean;
  readonly breadcrumbLookup?: ReadonlyMap<string, readonly string[]>;
}

export interface ScoredCandidateDecision {
  node: ATMSDecisionNode;
  totalScore: number;
  astProximityScore: number;
  conceptTagScore: number;
  lexicalBm25Score: number;
  graphNeighborhoodScore: number;
  weightPriorBoost: number;
}

// ============================================================================
// 2. Internal Constants & Value Types
// ============================================================================

const EXACT_HEADING_PROXIMITY_SCORE = 1.0;
const NO_PROXIMITY_SCORE = 0.0;
const DIRECT_SEED_GRAPH_SCORE = 1.0;
const ONE_HOP_NEIGHBOR_GRAPH_SCORE = 0.5;
const WEIGHT_PRIOR_NORMALIZATION_CAP = 100;
const SCORE_TIE_EPSILON = 1e-12;
const DEFAULT_CHUNK_LINE_RANGE: [number, number] = [1, 1];

interface NormalizedSectionTarget {
  readonly fileId: string;
  readonly headingSlug: string;
}

interface EligibleLedgerCandidate {
  readonly chunkId: string;
  readonly node: ATMSDecisionNode;
  readonly sections: readonly NormalizedSectionTarget[];
  readonly tags: ReadonlySet<string>;
  readonly neighborIds: ReadonlySet<string>;
}

interface PreparedAssumptionSignals {
  readonly sections: readonly NormalizedSectionTarget[];
  readonly tags: ReadonlySet<string>;
  readonly seedIds: ReadonlySet<string>;
  readonly oneHopFromSeeds: ReadonlySet<string>;
  readonly bm25Scores: ReadonlyMap<string, number>;
}

// ============================================================================
// 3. Sentinel Filtering & Limit Normalization
// ============================================================================

/*
 * Boundary cases for maxCandidates:
 * - negative, zero, NaN, -Infinity, or positive float < 1 (floored to 0) -> 0
 * - +Infinity -> Number.POSITIVE_INFINITY (capped downstream to candidate count)
 * - positive finite number >= 1 -> Math.floor(maxCandidates)
 */
function normalizeMaxCandidates(maxCandidates: number): number {
  if (
    typeof maxCandidates !== "number" ||
    Number.isNaN(maxCandidates) ||
    maxCandidates <= 0
  ) {
    return 0;
  }
  if (maxCandidates === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  if (!Number.isFinite(maxCandidates)) {
    return 0;
  }
  return Math.floor(maxCandidates);
}

/**
 * Excludes system-reserved infrastructure sentinels (e.g., `__PROJECT_TAXONOMY__`)
 * and inactive (`STALE` / `OUT` / `SUPERSEDED`) nodes by default, and pre-sorts
 * ledger entries by `decisionId` so corpus statistics remain bit-identical
 * regardless of JavaScript object key insertion order.
 */
function collectEligibleLedgerNodes(
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>,
  includeInactive = false
): EligibleLedgerCandidate[] {
  const entries = Object.entries(masterLedger)
    .filter(([ledgerKey, node]) => {
      if (
        !node ||
        typeof node.decisionId !== "string" ||
        node.decisionId.trim().length === 0
      ) {
        return false;
      }
      if (
        isSystemReservedDecisionId(ledgerKey) ||
        isSystemReservedDecisionId(node.decisionId)
      ) {
        return false;
      }
      if (!includeInactive && !isDecisionNodeActive(node)) {
        return false;
      }
      return true;
    })
    .sort(([keyA, nodeA], [keyB, nodeB]) => {
      const idOrder = nodeA.decisionId.localeCompare(nodeB.decisionId);
      return idOrder !== 0 ? idOrder : keyA.localeCompare(keyB);
    });

  return entries.map(([, node], index) => {
    const neighborIds = new Set<string>();
    for (const depId of node.dependsOn ?? []) {
      if (typeof depId === "string" && depId.trim().length > 0) {
        neighborIds.add(depId.trim());
      }
    }
    for (const childId of node.dependedBy ?? []) {
      if (typeof childId === "string" && childId.trim().length > 0) {
        neighborIds.add(childId.trim());
      }
    }

    return {
      chunkId: `${index}:${node.decisionId}`,
      node,
      sections: normalizeSectionTargets(node.affectedSections),
      tags: normalizeTagSet(node.conceptTags ?? []),
      neighborIds,
    };
  });
}

// ============================================================================
// 4. Signal 1 — AST Section Proximity (HeadingNode.breadcrumb LCA Depth)
// ============================================================================

function normalizeSectionTargets(
  sections: ReadonlyArray<{ fileId: string; headingSlug: string }> | undefined
): NormalizedSectionTarget[] {
  if (!sections || sections.length === 0) {
    return [];
  }

  const normalized: NormalizedSectionTarget[] = [];
  for (const section of sections) {
    if (
      !section ||
      typeof section.fileId !== "string" ||
      typeof section.headingSlug !== "string"
    ) {
      continue;
    }
    const fileId = section.fileId.trim();
    const headingSlug = section.headingSlug.trim();
    if (fileId.length > 0 && headingSlug.length > 0) {
      normalized.push({ fileId, headingSlug });
    }
  }
  return normalized;
}

function computeBreadcrumbLcaProximity(
  breadcrumbA: readonly string[] | undefined,
  breadcrumbB: readonly string[] | undefined
): number {
  if (
    !breadcrumbA ||
    !breadcrumbB ||
    breadcrumbA.length === 0 ||
    breadcrumbB.length === 0
  ) {
    return NO_PROXIMITY_SCORE;
  }

  const minLen = Math.min(breadcrumbA.length, breadcrumbB.length);
  let lcaDepth = 0;
  for (let i = 0; i < minLen; i++) {
    const segA = typeof breadcrumbA[i] === "string" ? breadcrumbA[i].trim() : "";
    const segB = typeof breadcrumbB[i] === "string" ? breadcrumbB[i].trim() : "";
    if (segA.length === 0 || segA !== segB) {
      break;
    }
    lcaDepth += 1;
  }

  if (lcaDepth === 0) {
    return NO_PROXIMITY_SCORE;
  }

  return lcaDepth / Math.max(breadcrumbA.length, breadcrumbB.length);
}

function computeAstSectionProximityScore(
  assumptionSections: readonly NormalizedSectionTarget[],
  decisionSections: readonly NormalizedSectionTarget[],
  breadcrumbLookup?: ReadonlyMap<string, readonly string[]>
): number {
  if (assumptionSections.length === 0 || decisionSections.length === 0) {
    return NO_PROXIMITY_SCORE;
  }

  let bestScore = NO_PROXIMITY_SCORE;

  for (const targetA of assumptionSections) {
    const breadcrumbA = breadcrumbLookup?.get(
      `${targetA.fileId}#${targetA.headingSlug}`
    );

    for (const targetB of decisionSections) {
      if (targetA.fileId !== targetB.fileId) {
        continue;
      }
      if (targetA.headingSlug === targetB.headingSlug) {
        return EXACT_HEADING_PROXIMITY_SCORE;
      }
      if (breadcrumbA && breadcrumbLookup) {
        const breadcrumbB = breadcrumbLookup.get(
          `${targetB.fileId}#${targetB.headingSlug}`
        );
        const lcaScore = computeBreadcrumbLcaProximity(breadcrumbA, breadcrumbB);
        if (lcaScore > bestScore) {
          bestScore = lcaScore;
        }
      }
    }
  }

  return bestScore;
}

// ============================================================================
// 5. Signal 2 — IDF-Weighted Concept Tags Jaccard Similarity
// ============================================================================

function normalizeTagSet(tags: readonly string[]): ReadonlySet<string> {
  const normalizedTags = new Set<string>();
  for (const rawTag of tags) {
    if (typeof rawTag !== "string") {
      continue;
    }
    const tag = normalizeConceptTag(rawTag);
    if (tag.length > 0) {
      normalizedTags.add(tag);
    }
  }
  return normalizedTags;
}

function buildTagIdfLookup(
  candidates: readonly EligibleLedgerCandidate[]
): ReadonlyMap<string, number> {
  const docFreq = new Map<string, number>();
  for (const candidate of candidates) {
    for (const tag of candidate.tags) {
      docFreq.set(tag, (docFreq.get(tag) ?? 0) + 1);
    }
  }

  const totalDocs = candidates.length;
  const idfMap = new Map<string, number>();
  for (const [tag, df] of docFreq.entries()) {
    idfMap.set(tag, Math.log((totalDocs + 1) / (df + 1)) + 1);
  }
  return idfMap;
}

function getTagIdf(
  tag: string,
  tagIdfLookup: ReadonlyMap<string, number>,
  totalDocs: number
): number {
  return tagIdfLookup.get(tag) ?? Math.log(totalDocs + 1) + 1;
}

/**
 * Computes IDF-weighted Jaccard similarity over normalized `conceptTags` in `[0, 1]`,
 * weighting rare domain-specific tags higher than ubiquitous tags.
 */
function computeIdfWeightedConceptTagScore(
  assumptionTags: ReadonlySet<string>,
  decisionTags: ReadonlySet<string>,
  tagIdfLookup: ReadonlyMap<string, number>,
  totalDocs: number
): number {
  if (assumptionTags.size === 0 || decisionTags.size === 0) {
    return 0;
  }

  let intersectionWeight = 0;
  let unionWeight = 0;

  for (const tag of assumptionTags) {
    const idf = getTagIdf(tag, tagIdfLookup, totalDocs);
    unionWeight += idf;
    if (decisionTags.has(tag)) {
      intersectionWeight += idf;
    }
  }

  if (intersectionWeight === 0) {
    return 0;
  }

  for (const tag of decisionTags) {
    if (!assumptionTags.has(tag)) {
      unionWeight += getTagIdf(tag, tagIdfLookup, totalDocs);
    }
  }

  return unionWeight > 0 ? intersectionWeight / unionWeight : 0;
}

// ============================================================================
// 6. Signal 3 — Single-Pass O(N) BM25 Lexical Match
// ============================================================================

function extractAssumptionQueryText(assumption: CandidateRetrievalInput): string {
  const primaryStatement = assumption.assumptionStatement?.trim();
  if (primaryStatement && primaryStatement.length > 0) {
    return primaryStatement;
  }
  return (assumption.statement ?? "").trim();
}

function buildDecisionDocumentChunk(
  node: ATMSDecisionNode,
  chunkId: string
): DocumentChunk {
  const textSegments: string[] = [
    node.topicSlug,
    node.questionPrompt,
    node.selectedOptionKey,
    node.selectionRationale,
  ];

  for (const alternative of node.evaluatedAlternatives ?? []) {
    textSegments.push(
      alternative.optionKey,
      alternative.neutralSummary,
      alternative.rationaleAndPremises,
      ...(alternative.technicalConstraints ?? [])
    );
  }

  const content = textSegments
    .map((segment) => (typeof segment === "string" ? segment.trim() : ""))
    .filter((segment) => segment.length > 0)
    .join("\n");

  return {
    fileId: chunkId,
    fileName: node.decisionId,
    headingSlug: node.topicSlug,
    headingBreadcrumb: "",
    content,
    lineRange: DEFAULT_CHUNK_LINE_RANGE,
    tokens: tokenizeLexicalText(content),
  };
}

function buildBatchLexicalEngine(
  candidates: readonly EligibleLedgerCandidate[]
): LexicalBM25SearchEngine | null {
  if (candidates.length === 0) {
    return null;
  }
  const chunks = candidates.map((candidate) =>
    buildDecisionDocumentChunk(candidate.node, candidate.chunkId)
  );
  // Request full candidate count so items outside BM25 top-10 still retain
  // their lexical score when combined with AST proximity, tag, and graph signals.
  return new LexicalBM25SearchEngine(chunks, {
    maxResults: chunks.length,
  });
}

function queryBatchLexicalEngine(
  engine: LexicalBM25SearchEngine | null,
  queryText: string,
  candidateCount: number
): ReadonlyMap<string, number> {
  const scoresByChunkId = new Map<string, number>();
  if (!engine || candidateCount === 0 || tokenizeLexicalText(queryText).length === 0) {
    return scoresByChunkId;
  }

  const matches = engine.search(queryText, { maxResults: candidateCount });
  for (const match of matches) {
    if (match.bm25Score > 0 && Number.isFinite(match.bm25Score)) {
      scoresByChunkId.set(
        match.fileId,
        match.bm25Score / (1 + match.bm25Score)
      );
    }
  }

  return scoresByChunkId;
}

// ============================================================================
// 7. Signal 4 & 5 — 1-Hop Graph Neighborhood & Change-Weight Prior Boost
// ============================================================================

function collectSeedIds(assumption: CandidateRetrievalInput): Set<string> {
  const seedIds = new Set<string>();
  for (const rawId of assumption.candidateDecisionIds ?? []) {
    if (typeof rawId === "string" && rawId.trim().length > 0) {
      seedIds.add(rawId.trim());
    }
  }
  return seedIds;
}

function collectOneHopNeighborsFromSeeds(
  seedIds: ReadonlySet<string>,
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>
): Set<string> {
  const neighbors = new Set<string>();
  for (const seedId of seedIds) {
    const seedNode = masterLedger[seedId];
    if (!seedNode) continue;
    for (const depId of seedNode.dependsOn ?? []) {
      if (typeof depId === "string" && depId.trim().length > 0) {
        neighbors.add(depId.trim());
      }
    }
    for (const childId of seedNode.dependedBy ?? []) {
      if (typeof childId === "string" && childId.trim().length > 0) {
        neighbors.add(childId.trim());
      }
    }
  }
  return neighbors;
}

function computeGraphNeighborhoodScore(
  candidate: EligibleLedgerCandidate,
  seedIds: ReadonlySet<string>,
  oneHopFromSeeds: ReadonlySet<string>
): number {
  if (seedIds.size === 0) {
    return 0;
  }
  if (seedIds.has(candidate.node.decisionId)) {
    return DIRECT_SEED_GRAPH_SCORE;
  }
  if (oneHopFromSeeds.has(candidate.node.decisionId)) {
    return ONE_HOP_NEIGHBOR_GRAPH_SCORE;
  }
  for (const neighborId of candidate.neighborIds) {
    if (seedIds.has(neighborId)) {
      return ONE_HOP_NEIGHBOR_GRAPH_SCORE;
    }
  }
  return 0;
}

function computeWeightPriorBoost(node: ATMSDecisionNode): number {
  const rawWeight =
    node.changeWeight?.effectiveTotal ?? node.changeWeight?.total ?? 0;
  if (typeof rawWeight !== "number" || !Number.isFinite(rawWeight) || rawWeight <= 0) {
    return 0;
  }
  return Math.min(1, rawWeight / WEIGHT_PRIOR_NORMALIZATION_CAP);
}

// ============================================================================
// 8. Composite Candidate Scoring & Deterministic Tie-Breaking
// ============================================================================

function parseDecisionTimestampMs(updatedAt: Date | string | undefined): number {
  if (updatedAt instanceof Date) {
    const timestamp = updatedAt.getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  }
  if (typeof updatedAt === "string" && updatedAt.trim().length > 0) {
    const timestamp = Date.parse(updatedAt);
    return Number.isFinite(timestamp) ? timestamp : 0;
  }
  return 0;
}

/**
 * Deterministic comparator treating sub-1e-12 floating-point drift as tied,
 * breaking ties by: (1) load-bearing status, (2) valid `updatedAt` descending,
 * and (3) lexicographical `decisionId` ascending.
 */
function compareScoredCandidates(
  left: ScoredCandidateDecision,
  right: ScoredCandidateDecision
): number {
  const scoreDiff = right.totalScore - left.totalScore;
  if (Math.abs(scoreDiff) >= SCORE_TIE_EPSILON) {
    return scoreDiff;
  }

  if (left.node.isLoadBearing !== right.node.isLoadBearing) {
    return left.node.isLoadBearing ? -1 : 1;
  }

  const leftTimestamp = parseDecisionTimestampMs(left.node.updatedAt);
  const rightTimestamp = parseDecisionTimestampMs(right.node.updatedAt);
  if (rightTimestamp !== leftTimestamp) {
    return rightTimestamp - leftTimestamp;
  }

  return left.node.decisionId.localeCompare(right.node.decisionId);
}

function scoreSingleCandidate(
  candidate: EligibleLedgerCandidate,
  signals: PreparedAssumptionSignals,
  tagIdfLookup: ReadonlyMap<string, number>,
  totalDocs: number,
  breadcrumbLookup?: ReadonlyMap<string, readonly string[]>
): ScoredCandidateDecision {
  const astProximityScore = computeAstSectionProximityScore(
    signals.sections,
    candidate.sections,
    breadcrumbLookup
  );
  const conceptTagScore = computeIdfWeightedConceptTagScore(
    signals.tags,
    candidate.tags,
    tagIdfLookup,
    totalDocs
  );
  const lexicalBm25Score = signals.bm25Scores.get(candidate.chunkId) ?? 0;
  const graphNeighborhoodScore = computeGraphNeighborhoodScore(
    candidate,
    signals.seedIds,
    signals.oneHopFromSeeds
  );

  const hasRelevanceSignal =
    astProximityScore > 0 ||
    conceptTagScore > 0 ||
    lexicalBm25Score > 0 ||
    graphNeighborhoodScore > 0;
  const weightPriorBoost = hasRelevanceSignal
    ? computeWeightPriorBoost(candidate.node)
    : 0;

  const totalScore =
    CANDIDATE_RETRIEVAL_WEIGHTS.astSectionProximity * astProximityScore +
    CANDIDATE_RETRIEVAL_WEIGHTS.conceptTagOverlap * conceptTagScore +
    CANDIDATE_RETRIEVAL_WEIGHTS.lexicalBm25 * lexicalBm25Score +
    CANDIDATE_RETRIEVAL_WEIGHTS.graphNeighborhood * graphNeighborhoodScore +
    CANDIDATE_RETRIEVAL_WEIGHTS.weightPriorBoost * weightPriorBoost;

  return {
    node: candidate.node,
    totalScore,
    astProximityScore,
    conceptTagScore,
    lexicalBm25Score,
    graphNeighborhoodScore,
    weightPriorBoost,
  };
}

function scoreBatchInternal(
  assumptions: readonly CandidateRetrievalInput[],
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>,
  options?: CandidateRetrievalBatchOptions
): ReadonlyMap<string, ScoredCandidateDecision[]> {
  const results = new Map<string, ScoredCandidateDecision[]>();
  if (!assumptions || !Array.isArray(assumptions) || assumptions.length === 0) {
    return results;
  }

  for (const assumption of assumptions) {
    if (assumption && typeof assumption.assumptionId === "string") {
      results.set(assumption.assumptionId, []);
    }
  }

  if (!masterLedger || typeof masterLedger !== "object") {
    return results;
  }

  const normalizedLimit = normalizeMaxCandidates(
    options?.maxCandidates ?? DEFAULT_MAX_CANDIDATE_DECISIONS
  );
  if (normalizedLimit <= 0) {
    return results;
  }

  const eligibleCandidates = collectEligibleLedgerNodes(
    masterLedger,
    options?.includeInactive ?? false
  );
  if (eligibleCandidates.length === 0) {
    return results;
  }

  const tagIdfLookup = buildTagIdfLookup(eligibleCandidates);
  const lexicalEngine = buildBatchLexicalEngine(eligibleCandidates);
  const totalDocs = eligibleCandidates.length;

  for (const assumption of assumptions) {
    if (!assumption || typeof assumption.assumptionId !== "string") {
      continue;
    }

    const seedIds = collectSeedIds(assumption);
    const signals: PreparedAssumptionSignals = {
      sections: normalizeSectionTargets(assumption.affectedSections),
      tags: normalizeTagSet(assumption.conceptTags ?? []),
      seedIds,
      oneHopFromSeeds: collectOneHopNeighborsFromSeeds(seedIds, masterLedger),
      bm25Scores: queryBatchLexicalEngine(
        lexicalEngine,
        extractAssumptionQueryText(assumption),
        totalDocs
      ),
    };

    const scoredCandidates = eligibleCandidates
      .map((candidate) =>
        scoreSingleCandidate(
          candidate,
          signals,
          tagIdfLookup,
          totalDocs,
          options?.breadcrumbLookup
        )
      )
      .filter((scored) => scored.totalScore > 0);

    scoredCandidates.sort(compareScoredCandidates);
    const effectiveLimit = Math.min(normalizedLimit, scoredCandidates.length);
    results.set(assumption.assumptionId, scoredCandidates.slice(0, effectiveLimit));
  }

  return results;
}

/**
 * Single-pass O(N) hybrid batch candidate retrieval over `masterLedger`:
 * constructs the `LexicalBM25SearchEngine` and tag IDF table once per batch,
 * filtering to active (`IN`) decisions by default (`SRS-01` §5.4, `SRS-05` §2.2).
 */
export function retrieveCandidatePriorDecisionsBatch(
  assumptions: readonly CandidateRetrievalInput[],
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>,
  options?: CandidateRetrievalBatchOptions
): ReadonlyMap<string, ATMSDecisionNode[]> {
  const scoredByAssumption = scoreBatchInternal(assumptions, masterLedger, options);
  const nodesByAssumption = new Map<string, ATMSDecisionNode[]>();
  for (const [assumptionId, scoredList] of scoredByAssumption.entries()) {
    nodesByAssumption.set(
      assumptionId,
      scoredList.map((scored) => scored.node)
    );
  }
  return nodesByAssumption;
}

function resolveSingleOptions(
  maxCandidatesOrOptions?: number | CandidateRetrievalBatchOptions
): CandidateRetrievalBatchOptions {
  if (typeof maxCandidatesOrOptions === "number") {
    return { maxCandidates: maxCandidatesOrOptions };
  }
  return maxCandidatesOrOptions ?? {};
}

/**
 * Computes detailed multi-signal relevance scores for prior decisions in `masterLedger`
 * against a candidate assumption without mutating any input structures.
 *
 * Architectural Invariant (`ELIXENT-ARCH-02` §5.1):
 * Sharing `fileId` and `headingSlug` contributes strictly to candidate retrieval ranking
 * for downstream relational comparison and NEVER implies an automatic dependency link,
 * allowing independent conservative sub-decisions to coexist under the same heading.
 */
export function scoreCandidatePriorDecisions(
  assumption: CandidateRetrievalInput,
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>,
  maxCandidatesOrOptions:
    | number
    | CandidateRetrievalBatchOptions = DEFAULT_MAX_CANDIDATE_DECISIONS
): ScoredCandidateDecision[] {
  if (!assumption || typeof assumption.assumptionId !== "string") {
    return [];
  }
  const batchResult = scoreBatchInternal(
    [assumption],
    masterLedger,
    resolveSingleOptions(maxCandidatesOrOptions)
  );
  return batchResult.get(assumption.assumptionId) ?? [];
}

/**
 * Retrieves the top-K (`maxCandidates <= 6` by default) most relevant prior `ATMSDecisionNode`
 * candidates from `masterLedger` for relational classification (`INDEPENDENT`, `DEPENDS_ON`,
 * `REOPENS_OR_OVERRIDES`, `REFINES`) in `atms_relational_linker_node`.
 *
 * Architectural Invariant (`ELIXENT-ARCH-02` §5.1):
 * Sharing `fileId` and `headingSlug` is strictly a retrieval signal for candidate comparison,
 * NEVER an automatic dependency edge — allowing multiple independent conservative sub-decisions
 * to coexist under the same heading.
 */
export function retrieveCandidatePriorDecisions(
  assumption: CandidateRetrievalInput,
  masterLedger: Readonly<Record<string, ATMSDecisionNode>>,
  maxCandidatesOrOptions:
    | number
    | CandidateRetrievalBatchOptions = DEFAULT_MAX_CANDIDATE_DECISIONS
): ATMSDecisionNode[] {
  if (!assumption || typeof assumption.assumptionId !== "string") {
    return [];
  }
  const batchResult = retrieveCandidatePriorDecisionsBatch(
    [assumption],
    masterLedger,
    resolveSingleOptions(maxCandidatesOrOptions)
  );
  return batchResult.get(assumption.assumptionId) ?? [];
}
