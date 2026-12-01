/**
 * Node 2: Dual-Domain Search & Discovery (`search_discovery_node`)
 *
 * Native Graph Engine Stage 1 node (`ADR-009`, `ADR-012`, `SRS-01` §2.3 & §4.2).
 *
 * Responsibilities:
 * 1. Exposes the 8-Tool Dual Toolset:
 *    - 4 Workspace Document Tools (`listWorkspaceTree`, `listHeadingsTree`,
 *      `searchLexicalWithASTBreadcrumb`, `readSectionByHeading`) backed by `ctx.workspaceProvider`.
 *    - 4 Decision Ledger Graph Tools (`searchDecisionLedger`, `getDecisionNodeDetails`,
 *      `traverseDecisionDependencies`, `getSectionGoverningDecisions`) backed by `createDecisionGraphTools`.
 * 2. Executes `executeToolAgentGeneration` bounded by `maxSteps = 6` (`ctx.selectedSystem2ModelId`).
 * 3. Deterministically synthesizes `search_report` (`SearchReport`) from `result.steps`
 *    by pairing each `toolCallId` with its exact `(args.fileId, args.headingSlug)` (`BUG-07` fix).
 */

import { tool, type StepResult, type ToolSet } from "ai";
import { z } from "zod";
import type {
  AgentGraphNodeFn,
  AgentRuntimeContext,
  NodeExecutionResult,
  NodeTokenUsage,
} from "@/core/agent/engine/runner";
import type {
  AgentGraphState,
  AgentGraphStateDelta,
  PendingHashRefresh,
  SearchReport,
  SearchReportEvidence,
} from "@/core/agent/state";
import {
  cloneATMSDecisionNode,
  getSectionGoverningDecisions,
  normalizeProviderLedgerToV2,
  type ATMSDecisionNode,
  type DecisionLedgerDocument,
} from "@/core/agent/atms/dag";
import type { SearchEvidenceKind } from "@/core/agent/schemas/decision-schemas";
import { createDecisionGraphTools } from "@/core/agent/tools/decision-graph-tools";
import type {
  HeadingNode,
  LexicalMatchResult,
  SectionReadResult,
} from "@/core/workspace/provider";
import { executeToolAgentGeneration } from "@/lib/ai/client";
import { getApiKeys } from "@/lib/ai/key-rotation";
import {
  computeSystemOneMultiModelCostMicro,
  createSystemOneProvider,
  DEFAULT_ARABIC_PRIMARY_MODEL,
  JevApiError,
  type GroundedWorkspaceEvidence,
  type SystemOneSharedContextDriftTarget,
} from "@/lib/jev/client";
import {
  getModelRegistryEntry,
  tokensToMicroCredits,
} from "@/lib/metering/derivation";
import { withMeteredNodeGate } from "@/lib/metering/node-gate";
import {
  isVaultRef,
  redactVaultPlaintextsForState,
  resolveVaultRefJustInTime,
  storeEphemeralVaultSection,
} from "@/lib/vault/ephemeral-memory-map";

/** Maximum exploration steps permitted for the search discovery agent. */
export const SEARCH_AGENT_STEP_CEILING = 6;

/** Maximum plaintext excerpt characters retained per search evidence item. */
export const MAX_SEARCH_EXCERPT_CHARS = 2400;

/** Probability threshold above which `DRIFT_CHECK` confirms semantic drift (`IN -> STALE`). */
const SEMANTIC_DRIFT_THRESHOLD = 0.5;

const EVIDENCE_KIND_PRIORITY: Readonly<Record<SearchEvidenceKind, number>> = {
  section_body: 3,
  lexical_match: 2,
  heading_stub: 1,
};

/**
 * Builds the 4 workspace document inspection tools bound to `ctx.workspaceProvider`.
 */
function createWorkspaceDocumentTools(ctx: AgentRuntimeContext) {
  return {
    listWorkspaceTree: tool({
      description:
        "List all non-deleted, non-AI-excluded files and folders in the active workspace.",
      inputSchema: z.object({}),
      execute: async () => {
        return ctx.workspaceProvider.listWorkspaceTree();
      },
    }),

    listHeadingsTree: tool({
      description:
        "List the complete markdown heading hierarchy tree for target workspace files (or all files if omitted).",
      inputSchema: z.object({
        fileIds: z
          .array(z.string())
          .optional()
          .describe("Optional workspace file IDs to inspect"),
      }),
      execute: async ({ fileIds }) => {
        return ctx.workspaceProvider.listHeadingsTree(fileIds);
      },
    }),

    searchLexicalWithASTBreadcrumb: tool({
      description:
        "Search workspace files using path-coupled BM25 lexical search with AST breadcrumbs.",
      inputSchema: z.object({
        fileIds: z
          .array(z.string())
          .optional()
          .describe("Optional target file IDs"),
        query: z.string().min(1).describe("Search keywords"),
        maxResults: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Maximum match count"),
      }),
      execute: async ({ fileIds, query, maxResults }) => {
        return ctx.workspaceProvider.searchLexicalWithASTBreadcrumb({
          fileIds,
          query,
          maxResults,
        });
      },
    }),

    readSectionByHeading: tool({
      description:
        "Read body content of a specific document section by file ID and heading slug.",
      inputSchema: z.object({
        fileId: z.string().min(1).describe("Target file ID"),
        headingSlug: z.string().min(1).describe("Target heading slug"),
      }),
      execute: async ({ fileId, headingSlug }) => {
        const section = await ctx.workspaceProvider.readSectionByHeading(
          fileId,
          headingSlug,
        );
        return sanitizeSectionVaultPointer(fileId, headingSlug, section);
      },
    }),
  };
}

/**
 * Ensures any decrypted vault section returned by `workspaceProvider` is stored
 * in the active ephemeral vault scope and replaced with an opaque `vault_ref://` pointer.
 */
function sanitizeSectionVaultPointer(
  fileId: string,
  headingSlug: string,
  section: SectionReadResult,
): SectionReadResult {
  if (section.isVaultRef && !isVaultRef(section.contentOrVaultRef)) {
    const vaultPointer = storeEphemeralVaultSection(
      fileId,
      headingSlug,
      section.contentOrVaultRef,
    );
    return {
      ...section,
      contentOrVaultRef: vaultPointer,
      isVaultRef: true,
    };
  }
  return section;
}

/**
 * Builds a vault-safe `SearchReportEvidence` entry from a `SectionReadResult`.
 */
function buildSectionEvidenceItem(
  fileId: string,
  headingSlug: string,
  section: Partial<SectionReadResult>,
): SearchReportEvidence {
  const rawContent =
    typeof section.contentOrVaultRef === "string"
      ? section.contentOrVaultRef
      : "";
  const breadcrumbStr =
    typeof section.breadcrumb === "string" && section.breadcrumb.length > 0
      ? section.breadcrumb
      : headingSlug;

  let vaultRef: string | undefined;
  let textExcerpt: string;

  if (isVaultRef(rawContent)) {
    vaultRef = rawContent;
    textExcerpt = rawContent;
  } else if (section.isVaultRef) {
    try {
      const pointer = storeEphemeralVaultSection(fileId, headingSlug, rawContent);
      vaultRef = pointer;
      textExcerpt = pointer;
    } catch {
      textExcerpt = redactVaultPlaintextsForState(
        rawContent.slice(0, MAX_SEARCH_EXCERPT_CHARS),
      );
    }
  } else {
    textExcerpt = redactVaultPlaintextsForState(
      rawContent.slice(0, MAX_SEARCH_EXCERPT_CHARS),
    );
  }

  return {
    fileId,
    headingSlug,
    breadcrumb: breadcrumbStr.split(" > "),
    textExcerpt,
    vaultRef,
    ownBodyHash:
      typeof section.ownBodyHash === "string" && section.ownBodyHash.length > 0
        ? section.ownBodyHash
        : undefined,
    evidenceKind: "section_body",
  };
}

/**
 * Builds a vault-safe `SearchReportEvidence` entry from a `HeadingNode` stub.
 */
function buildHeadingStubEvidenceItem(
  fileId: string,
  heading: HeadingNode,
): SearchReportEvidence {
  return {
    fileId,
    headingSlug: heading.headingSlug,
    breadcrumb:
      typeof heading.breadcrumb === "string" && heading.breadcrumb.length > 0
        ? heading.breadcrumb.split(" > ")
        : [heading.headingSlug],
    textExcerpt: redactVaultPlaintextsForState(
      `[Heading Level ${heading.level}] ${heading.title}`.slice(
        0,
        MAX_SEARCH_EXCERPT_CHARS,
      ),
    ),
    ownBodyHash:
      typeof heading.ownBodyHash === "string" && heading.ownBodyHash.length > 0
        ? heading.ownBodyHash
        : undefined,
    evidenceKind: "heading_stub",
  };
}

/**
 * Builds a vault-safe `SearchReportEvidence` entry from a `LexicalMatchResult`.
 */
function buildLexicalEvidenceItem(
  match: LexicalMatchResult,
): SearchReportEvidence {
  const rawExcerpt = match.matchedExcerpt ?? "";
  const excerptIsVaultRef = isVaultRef(rawExcerpt);

  return {
    fileId: match.fileId,
    headingSlug: match.headingSlug,
    breadcrumb:
      typeof match.headingBreadcrumb === "string" &&
      match.headingBreadcrumb.length > 0
        ? match.headingBreadcrumb.split(" > ")
        : [match.headingSlug],
    textExcerpt: excerptIsVaultRef
      ? rawExcerpt
      : redactVaultPlaintextsForState(rawExcerpt.slice(0, MAX_SEARCH_EXCERPT_CHARS)),
    vaultRef: excerptIsVaultRef ? rawExcerpt : undefined,
    evidenceKind: "lexical_match",
  };
}

interface RawToolCallRecord {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
}

/**
 * Deterministically synthesizes `SearchReport` from `executeToolAgentGeneration` `steps`
 * by pairing each `toolResult.toolCallId` with its exact `toolCall` arguments (`BUG-07` fix).
 */
function synthesizeSearchReportFromSteps(
  steps: readonly StepResult<ToolSet>[],
  agentSummaryText: string,
  initialInspectionPaths: readonly string[],
): SearchReport {
  const evidenceItems: SearchReportEvidence[] = [];
  const inspectedPathSet = new Set<string>(initialInspectionPaths);

  for (const step of steps) {
    const callById = new Map<string, RawToolCallRecord>();

    for (const rawCall of step.toolCalls ?? []) {
      const callRecord = rawCall as unknown as {
        toolCallId?: string;
        id?: string;
        toolName?: string;
        name?: string;
        input?: Record<string, unknown>;
        args?: Record<string, unknown>;
      };
      const toolCallId = callRecord.toolCallId ?? callRecord.id ?? "";
      const toolName = callRecord.toolName ?? callRecord.name ?? "";
      const args = callRecord.input ?? callRecord.args ?? {};
      if (toolCallId) {
        callById.set(toolCallId, { toolCallId, toolName, args });
      }
    }

    for (const rawResult of step.toolResults ?? []) {
      const resRecord = rawResult as unknown as {
        toolCallId?: string;
        toolName?: string;
        output?: unknown;
        result?: unknown;
      };
      const toolCallId = resRecord.toolCallId ?? "";
      const matchedCall = toolCallId ? callById.get(toolCallId) : undefined;
      const toolName = resRecord.toolName ?? matchedCall?.toolName ?? "";
      const args = matchedCall?.args ?? {};
      const output = resRecord.output ?? resRecord.result;

      if (!output || typeof output !== "object") continue;

      if (toolName === "readSectionByHeading") {
        const section = output as Partial<SectionReadResult>;
        const fileId =
          typeof section.fileId === "string" && section.fileId.length > 0
            ? section.fileId
            : String(args.fileId ?? "");
        const headingSlug =
          typeof section.headingSlug === "string" && section.headingSlug.length > 0
            ? section.headingSlug
            : String(args.headingSlug ?? "");

        if (!fileId || !headingSlug) continue;

        inspectedPathSet.add(`${fileId}#${headingSlug}`);
        evidenceItems.push(
          buildSectionEvidenceItem(fileId, headingSlug, section),
        );
      } else if (toolName === "listHeadingsTree" && !Array.isArray(output)) {
        const tree = output as Record<string, HeadingNode[]>;
        for (const [fileId, headings] of Object.entries(tree)) {
          if (!Array.isArray(headings)) continue;
          for (const h of headings) {
            if (!h?.headingSlug) continue;
            inspectedPathSet.add(`${fileId}#${h.headingSlug}`);
            evidenceItems.push(buildHeadingStubEvidenceItem(fileId, h));
          }
        }
      } else if (
        toolName === "searchLexicalWithASTBreadcrumb" &&
        Array.isArray(output)
      ) {
        const matches = output as LexicalMatchResult[];
        for (const m of matches) {
          if (!m?.fileId || !m?.headingSlug) continue;
          inspectedPathSet.add(`${m.fileId}#${m.headingSlug}`);
          evidenceItems.push(buildLexicalEvidenceItem(m));
        }
      }
    }
  }

  const inspectedPaths = Array.from(inspectedPathSet);
  const sanitizedSummary = redactVaultPlaintextsForState(
    agentSummaryText.trim(),
  );
  const summary =
    sanitizedSummary.length > 0
      ? sanitizedSummary
      : evidenceItems.length > 0
        ? `Synthesized ${evidenceItems.length} evidence items across ${inspectedPaths.length} workspace paths.`
        : "Workspace and decision-ledger discovery completed with no section evidence extracted.";

  return {
    evidenceItems,
    inspectedPaths,
    summary,
  };
}

/**
 * Deterministic offline/hermetic fallback discovery strictly for `NODE_ENV === "test"`
 * when no API key is configured.
 */
async function runDeterministicFallbackDiscovery(
  dereferencedPrompt: string,
  targetFileIds: readonly string[],
  initialInspectionPaths: readonly string[],
  ctx: AgentRuntimeContext,
): Promise<SearchReport> {
  const evidenceItems: SearchReportEvidence[] = [];
  const inspectedPathSet = new Set<string>(initialInspectionPaths);

  if (targetFileIds.length > 0) {
    const tree = await ctx.workspaceProvider.listHeadingsTree([...targetFileIds]);
    for (const [fileId, headings] of Object.entries(tree)) {
      for (const h of headings) {
        inspectedPathSet.add(`${fileId}#${h.headingSlug}`);
        evidenceItems.push(buildHeadingStubEvidenceItem(fileId, h));
      }
    }

    if (dereferencedPrompt.trim().length > 0) {
      const matches =
        await ctx.workspaceProvider.searchLexicalWithASTBreadcrumb({
          fileIds: [...targetFileIds],
          query: dereferencedPrompt,
          maxResults: 5,
        });
      for (const m of matches) {
        inspectedPathSet.add(`${m.fileId}#${m.headingSlug}`);
        evidenceItems.push(buildLexicalEvidenceItem(m));
      }
    }
  }

  const inspectedPaths = Array.from(inspectedPathSet);
  return {
    evidenceItems,
    inspectedPaths,
    summary:
      evidenceItems.length > 0
        ? `Deterministic discovery extracted ${evidenceItems.length} evidence items across ${inspectedPaths.length} paths.`
        : "Deterministic workspace discovery completed with no section evidence extracted.",
  };
}

/**
 * Constructs a `v2.1.0` `DecisionLedgerDocument` from the current graph state.
 */
function buildCurrentLedgerDocument(
  state: Readonly<AgentGraphState>,
  workspaceId: string,
): DecisionLedgerDocument {
  return normalizeProviderLedgerToV2(
    {
      schemaVersion: "2.1.0",
      workspaceId,
      updatedAt: new Date().toISOString(),
      taxonomy: state.project_taxonomy,
      nodes: state.master_ledger,
      edges: state.ledger_edges,
      nogoods: state.nogoods,
    },
    workspaceId,
  );
}

/**
 * Computes LLM micro-credit cost matching `withMeteredNodeGate` settlement math.
 */
function computeLlmCostMicro(
  usage: NodeTokenUsage,
  fallbackModelId: string,
): bigint {
  if (usage.inputTokens === 0 && usage.outputTokens === 0) {
    return BigInt(0);
  }
  const modelId = usage.executedModelId ?? fallbackModelId;
  const entry = getModelRegistryEntry(modelId);
  const rawCached = Math.max(0, usage.cachedInputTokens ?? 0);
  const effectiveCached =
    entry.creditsPer1kCacheRead !== null
      ? Math.min(rawCached, usage.inputTokens)
      : 0;
  const uncachedInput = Math.max(0, usage.inputTokens - effectiveCached);

  const inMicro = tokensToMicroCredits(uncachedInput, entry.creditsPer1kInput);
  const cacheReadMicro =
    entry.creditsPer1kCacheRead !== null && effectiveCached > 0
      ? tokensToMicroCredits(effectiveCached, entry.creditsPer1kCacheRead)
      : BigInt(0);
  const outMicro = tokensToMicroCredits(usage.outputTokens, entry.creditsPer1kOutput);
  return inMicro + cacheReadMicro + outMicro;
}

interface DriftCandidate {
  readonly decisionNode: ATMSDecisionNode;
  readonly fileId: string;
  readonly headingSlug: string;
  readonly previousOwnBodyHash: string;
  readonly updatedOwnBodyHash: string;
}

interface LazyDriftGuardOutcome {
  readonly searchReport: SearchReport;
  readonly staleDecisionUpdates: Record<string, ATMSDecisionNode>;
  readonly driftedDecisionIds: string[];
  readonly pendingHashRefreshes: PendingHashRefresh[];
  readonly sys1InputTokens: number;
  readonly sys1CachedTokens: number;
  readonly sys1CostMicro: bigint;
  readonly driftCheckRan: boolean;
}

/**
 * Indexes the highest-fidelity evidence item per `(fileId, headingSlug)`.
 */
function indexEvidenceBySection(
  evidenceItems: readonly SearchReportEvidence[],
): Map<string, SearchReportEvidence> {
  const bySection = new Map<string, SearchReportEvidence>();
  for (const item of evidenceItems) {
    const key = `${item.fileId}#${item.headingSlug}`;
    const existing = bySection.get(key);
    if (!existing) {
      bySection.set(key, item);
      continue;
    }
    const existingRank = existing.evidenceKind
      ? EVIDENCE_KIND_PRIORITY[existing.evidenceKind]
      : 0;
    const incomingRank = item.evidenceKind
      ? EVIDENCE_KIND_PRIORITY[item.evidenceKind]
      : 0;
    const winner = incomingRank >= existingRank ? item : existing;
    const loser = winner === item ? existing : item;
    const mergedHash = winner.ownBodyHash ?? loser.ownBodyHash;
    bySection.set(
      key,
      mergedHash && winner.ownBodyHash !== mergedHash
        ? { ...winner, ownBodyHash: mergedHash }
        : winner,
    );
  }
  return bySection;
}

/**
 * Resolves a section's plaintext excerpt (up to `MAX_SEARCH_EXCERPT_CHARS`) in-memory
 * for `DRIFT_CHECK`, without ever storing decrypted vault plaintext into `stateDelta`.
 */
function resolveEvidencePlaintextForDriftCheck(
  item: SearchReportEvidence,
): string {
  const source = item.vaultRef ?? item.textExcerpt;
  return resolveVaultRefJustInTime(source, {
    maxChars: MAX_SEARCH_EXCERPT_CHARS,
  }).slice(0, MAX_SEARCH_EXCERPT_CHARS);
}

/**
 * Post-`Node 2` O(N) Lazy Semantic Drift Guard (`SRS-05` §4.2, §4.4-4.5):
 * checks active `IN` governing decisions for inspected sections, lazily hydrates
 * mismatched `"heading_stub"` entries, invokes selective metered `SystemOneProvider`
 * (`DRIFT_CHECK`), stages cosmetic hash refreshes in `pendingHashRefreshes`,
 * and transitions confirmed drifted decisions `IN -> STALE`.
 */
async function evaluateLazySemanticDriftGuard(
  searchReport: SearchReport,
  ledgerDoc: DecisionLedgerDocument,
  ctx: AgentRuntimeContext,
): Promise<LazyDriftGuardOutcome> {
  const sectionEvidenceMap = indexEvidenceBySection(searchReport.evidenceItems);
  const candidates: DriftCandidate[] = [];
  const seenCandidateKeys = new Set<string>();

  for (const [sectionKey, evidence] of sectionEvidenceMap.entries()) {
    if (!evidence.ownBodyHash) continue;

    const { directNodes } = getSectionGoverningDecisions(ledgerDoc, {
      fileId: evidence.fileId,
      headingSlug: evidence.headingSlug,
      includeInactive: false,
    });

    for (const govNode of directNodes) {
      if ((govNode.lifecycleStatus ?? "IN") !== "IN") continue;
      const anchoredTarget = (govNode.affectedSections ?? []).find(
        (sec) =>
          sec.fileId === evidence.fileId &&
          sec.headingSlug === evidence.headingSlug,
      );
      if (!anchoredTarget?.ownBodyHash) continue;
      if (anchoredTarget.ownBodyHash === evidence.ownBodyHash) continue;

      const candidateKey = `${govNode.decisionId}::${sectionKey}`;
      if (seenCandidateKeys.has(candidateKey)) continue;
      seenCandidateKeys.add(candidateKey);

      candidates.push({
        decisionNode: govNode,
        fileId: evidence.fileId,
        headingSlug: evidence.headingSlug,
        previousOwnBodyHash: anchoredTarget.ownBodyHash,
        updatedOwnBodyHash: evidence.ownBodyHash,
      });
    }
  }

  if (candidates.length === 0) {
    return {
      searchReport,
      staleDecisionUpdates: {},
      driftedDecisionIds: [],
      pendingHashRefreshes: [],
      sys1InputTokens: 0,
      sys1CachedTokens: 0,
      sys1CostMicro: BigInt(0),
      driftCheckRan: false,
    };
  }

  // Lazily hydrate any mismatched section that only has a heading_stub / non-body item
  const upgradedEvidenceItems = [...searchReport.evidenceItems];
  const hydratedKeys = new Set<string>();
  const sharedWorkspaceEvidence: GroundedWorkspaceEvidence[] = [];
  const addedSharedEvidenceKeys = new Set<string>();

  for (const candidate of candidates) {
    const sectionKey = `${candidate.fileId}#${candidate.headingSlug}`;
    let evidence = sectionEvidenceMap.get(sectionKey);

    if (
      evidence &&
      evidence.evidenceKind !== "section_body" &&
      !hydratedKeys.has(sectionKey)
    ) {
      hydratedKeys.add(sectionKey);
      const rawSection = await ctx.workspaceProvider.readSectionByHeading(
        candidate.fileId,
        candidate.headingSlug,
      );
      const sanitizedSection = sanitizeSectionVaultPointer(
        candidate.fileId,
        candidate.headingSlug,
        rawSection,
      );
      const bodyEvidence = buildSectionEvidenceItem(
        candidate.fileId,
        candidate.headingSlug,
        sanitizedSection,
      );
      sectionEvidenceMap.set(sectionKey, bodyEvidence);
      upgradedEvidenceItems.push(bodyEvidence);
      evidence = bodyEvidence;
    }

    if (evidence && !addedSharedEvidenceKeys.has(sectionKey)) {
      addedSharedEvidenceKeys.add(sectionKey);
      sharedWorkspaceEvidence.push({
        fileId: evidence.fileId,
        headingSlug: evidence.headingSlug,
        excerpt: resolveEvidencePlaintextForDriftCheck(evidence),
        evidenceKind: evidence.evidenceKind,
      });
    }
  }

  const driftTargets: SystemOneSharedContextDriftTarget[] = candidates.map(
    (c) => {
      const evidence = sectionEvidenceMap.get(`${c.fileId}#${c.headingSlug}`);
      return {
        decisionId: c.decisionNode.decisionId,
        previousExcerptHash: c.previousOwnBodyHash,
        currentExcerpt: evidence
          ? resolveEvidencePlaintextForDriftCheck(evidence)
          : "",
      };
    },
  );

  const systemOne = createSystemOneProvider({
    primaryModelId: DEFAULT_ARABIC_PRIMARY_MODEL,
  });

  const driftResult = await systemOne.evaluateSharedContextPredicates(
    {
      mode: "DRIFT_CHECK",
      driftTargets,
      sharedWorkspaceEvidence,
    },
    { abortSignal: ctx.abortSignal },
  );

  if (driftResult.failedChunks.length > 0) {
    const firstFailure = driftResult.failedChunks[0];
    throw new JevApiError(
      `DRIFT_CHECK failed (${firstFailure.reason}): ${firstFailure.sanitizedMessage}`,
      firstFailure.statusCode,
    );
  }

  const resultByDecisionId = new Map(
    driftResult.results.map((r) => [r.pairOrDecisionId, r]),
  );

  const staleDecisionUpdates: Record<string, ATMSDecisionNode> = {};
  const driftedDecisionIds: string[] = [];
  const driftedIdSet = new Set<string>();
  const pendingHashRefreshes: PendingHashRefresh[] = [];

  for (const candidate of candidates) {
    const decisionId = candidate.decisionNode.decisionId;
    const evalResult = resultByDecisionId.get(decisionId);
    const invalidationProb = evalResult?.sectionEditInvalidatesDecision;

    if (typeof invalidationProb !== "number" || !Number.isFinite(invalidationProb)) {
      throw new JevApiError(
        `DRIFT_CHECK returned missing sectionEditInvalidatesDecision for ${decisionId}`,
      );
    }

    if (invalidationProb >= SEMANTIC_DRIFT_THRESHOLD) {
      if (!driftedIdSet.has(decisionId)) {
        driftedIdSet.add(decisionId);
        driftedDecisionIds.push(decisionId);
        const cloned = cloneATMSDecisionNode(candidate.decisionNode);
        staleDecisionUpdates[decisionId] = {
          ...cloned,
          lifecycleStatus: "STALE",
          semanticDrift: true,
        };
      }
    } else {
      pendingHashRefreshes.push({
        decisionId,
        fileId: candidate.fileId,
        headingSlug: candidate.headingSlug,
        previousOwnBodyHash: candidate.previousOwnBodyHash,
        updatedOwnBodyHash: candidate.updatedOwnBodyHash,
      });
    }
  }

  const sys1InputTokens = driftResult.usage.reduce(
    (sum, u) => sum + u.inputTokens,
    0,
  );
  const sys1CachedTokens = driftResult.usage.reduce(
    (sum, u) => sum + u.cachedInputTokens,
    0,
  );
  const sys1CostMicro = computeSystemOneMultiModelCostMicro(driftResult.usage);

  return {
    searchReport:
      upgradedEvidenceItems.length !== searchReport.evidenceItems.length
        ? { ...searchReport, evidenceItems: upgradedEvidenceItems }
        : searchReport,
    staleDecisionUpdates,
    driftedDecisionIds,
    pendingHashRefreshes,
    sys1InputTokens,
    sys1CachedTokens,
    sys1CostMicro,
    driftCheckRan: true,
  };
}

/**
 * Returns true when `Gate G-02` routes a drifted turn to `Node 3`
 * (all non-read intents, including drifted `FAST_LOCAL_EDIT`).
 */
function routesToNode3AfterSearch(
  classifiedIntent: AgentGraphState["classified_intent"],
): boolean {
  return (
    classifiedIntent !== "WORKSPACE_READ_SEARCH" &&
    classifiedIntent !== "DECISION_LEDGER_QUERY"
  );
}

/**
 * Unwrapped implementation of `searchDiscoveryNode` (Node 2: `search_discovery_node`).
 */
export const rawSearchDiscoveryNode: AgentGraphNodeFn = async (
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> => {
  const targetFileIds = state.user_request?.targetFileIds ?? [];
  const dereferencedPrompt = resolveVaultRefJustInTime(
    state.user_request?.prompt ?? "",
  );
  const initialPaths = state.local_inspection_state ?? [];

  const hasApiKeys =
    getApiKeys().length > 0 || Boolean(process.env.GEMINI_API_KEY);
  const isTestEnv = process.env.NODE_ENV === "test";

  let searchReport: SearchReport;
  let llmUsage: NodeTokenUsage = { inputTokens: 0, outputTokens: 0 };

  if (hasApiKeys) {
    const workspaceTools = createWorkspaceDocumentTools(ctx);
    const decisionGraphTools = createDecisionGraphTools(() =>
      buildCurrentLedgerDocument(state, ctx.workspaceId),
    );

    const tools: ToolSet = {
      ...workspaceTools,
      ...decisionGraphTools,
    };

    const result = await executeToolAgentGeneration({
      modelId: ctx.selectedSystem2ModelId,
      tools,
      maxSteps: SEARCH_AGENT_STEP_CEILING,
      abortSignal: ctx.abortSignal,
      system: [
        "You are the Elixent Dual-Domain Search & Discovery Agent.",
        "Inspect workspace documents and the ATMS Decision Ledger to gather exact architectural evidence.",
        "Prefer targeted heading-tree inspection and section reads over blind full-workspace scans.",
        "When finished, summarize the key findings concisely.",
      ].join("\n"),
      prompt: [
        `Classified Intent: ${state.classified_intent ?? "WORKSPACE_READ_SEARCH"}`,
        `User Request: ${dereferencedPrompt}`,
        `Target File IDs: ${targetFileIds.length > 0 ? targetFileIds.join(", ") : "none"}`,
        `Known Inspection Paths: ${initialPaths.length > 0 ? initialPaths.join(", ") : "none"}`,
      ].join("\n"),
    });

    llmUsage = {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      executedModelId: result.executedModelId,
    };

    searchReport = synthesizeSearchReportFromSteps(
      result.steps,
      result.text,
      initialPaths,
    );
  } else if (isTestEnv) {
    searchReport = await runDeterministicFallbackDiscovery(
      dereferencedPrompt,
      targetFileIds,
      initialPaths,
      ctx,
    );
  } else {
    throw new Error(
      "Search discovery requires configured LLM API credentials outside test mode.",
    );
  }

  const ledgerDoc = buildCurrentLedgerDocument(state, ctx.workspaceId);
  const driftOutcome = await evaluateLazySemanticDriftGuard(
    searchReport,
    ledgerDoc,
    ctx,
  );

  const stateDelta: AgentGraphStateDelta = {
    search_report: driftOutcome.searchReport,
    local_inspection_state: [...driftOutcome.searchReport.inspectedPaths],
    search_loop_count: 1,
    ...(Object.keys(driftOutcome.staleDecisionUpdates).length > 0
      ? { master_ledger: driftOutcome.staleDecisionUpdates }
      : {}),
    ...(driftOutcome.pendingHashRefreshes.length > 0
      ? { pendingHashRefreshes: driftOutcome.pendingHashRefreshes }
      : {}),
    ...(driftOutcome.driftedDecisionIds.length > 0 &&
    routesToNode3AfterSearch(state.classified_intent)
      ? { stale_regeneration_queue: driftOutcome.driftedDecisionIds }
      : {}),
  };

  if (driftOutcome.driftCheckRan) {
    let llmCostMicro = BigInt(0);
    try {
      llmCostMicro = computeLlmCostMicro(llmUsage, ctx.selectedSystem2ModelId);
    } catch {
      llmCostMicro = BigInt(0);
    }
    const combinedUsage: NodeTokenUsage = {
      inputTokens: llmUsage.inputTokens + driftOutcome.sys1InputTokens,
      outputTokens: llmUsage.outputTokens,
      ...(driftOutcome.sys1CachedTokens > 0
        ? { cachedInputTokens: driftOutcome.sys1CachedTokens }
        : {}),
      ...(llmUsage.executedModelId
        ? { executedModelId: llmUsage.executedModelId }
        : {}),
    };
    return {
      status: "COMPLETED",
      stateDelta,
      usage: combinedUsage,
      actualTotalCostMicro: llmCostMicro + driftOutcome.sys1CostMicro,
    };
  }

  return {
    status: "COMPLETED",
    stateDelta,
    usage: llmUsage,
  };
};

/**
 * Metered Node 2 (`search_discovery_node`) wrapped with `withMeteredNodeGate`.
 */
export const searchDiscoveryNode: AgentGraphNodeFn = withMeteredNodeGate(
  "search_discovery_node",
  "system2",
  rawSearchDiscoveryNode,
  { isSystem2Node: true },
);
