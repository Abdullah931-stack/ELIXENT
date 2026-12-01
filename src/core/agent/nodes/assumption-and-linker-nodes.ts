/**
 * Assumption Extraction, ATMS Relational Linker & Anti-Domino Gate (Nodes 3 & 4)
 *
 * Implements Stage 2 canonical nodes for the Elixent Native Graph Engine (`ADR-009` & `SRS-01`):
 * 1. `assumptionExtractorNode` / `rawAssumptionExtractorNode`: Extracts architectural assumptions
 *    with `intentType` (`DIRECT_USER_INSTRUCTION` | `INFERRED_COLLATERAL_ASSUMPTION`) and 3-4
 *    neutral options (`NeutralOptionSchema`), merging tool-discovered decisions with
 *    `retrieveCandidatePriorDecisions`.
 * 2. `conflictAndWeightGateNode`: Adjudicates relational links via `linkAssumptionsToPriorDecisions`,
 *    enforces `evaluateAntiDominoGate`, executes `resolveATMSCascadeBFS`, and computes
 *    `computeMinimalSectionInvalidationMap`.
 */

import { z } from "zod";
import type {
  ATMSDecisionNode,
  DecisionEdgeStrength,
  DecisionGraphNode,
  DirectedDecisionEdge,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import { retrieveCandidatePriorDecisions } from "@/core/agent/atms/candidate-retriever";
import {
  buildProvisionalLedgerProjection,
  computeMinimalSectionInvalidationMap,
  evaluateAntiDominoGate,
  resolveATMSCascadeBFS,
  routeRelationalLinkConfidence,
  selectCycleScopedNogoods,
  upsertScopedSemanticNogood,
  type LinkedAssumptionInput,
} from "@/core/agent/atms/invalidation";
import { linkAssumptionsToPriorDecisionsWithUsage } from "@/core/agent/atms/relational-linker";
import type {
  AgentGraphNodeFn,
  AgentRuntimeContext,
  NodeExecutionResult,
  NodeTokenUsage,
} from "@/core/agent/engine/runner";
import {
  reduceInvalidationMap,
  type ClarifyingQuestionBatch,
  type SearchReport,
} from "@/core/agent/reducers";
import {
  createAssumptionItemSchema,
  NeutralOptionSchema,
  type AssumptionIntentType,
  type NeutralDecisionOptionInput,
  type SectionTarget,
} from "@/core/agent/schemas/decision-schemas";
import type { AgentGraphState, AssumptionItem } from "@/core/agent/state";
import { resolveProjectConceptTags } from "@/core/agent/taxonomy/predefined-tags";
import { executeStructuredGeneration } from "@/lib/ai/client";
import { getApiKeys } from "@/lib/ai/key-rotation";
import {
  DEFAULT_ARABIC_PRIMARY_MODEL,
  type GoverningPriorDecisionContext,
} from "@/lib/jev/client";
import { withMeteredNodeGate } from "@/lib/metering/node-gate";
import {
  redactVaultPlaintextsForState,
  resolveVaultRefJustInTime,
} from "@/lib/vault/ephemeral-memory-map";

/**
 * Extended assumption shape carrying retrieved candidate prior decision IDs
 * and neutral pre-scoring options (`NeutralOptionSchema`).
 */
export interface AnalyzedAssumptionItem extends AssumptionItem {
  readonly candidateDecisionIds?: readonly string[];
  readonly neutralOptions?: readonly NeutralDecisionOptionInput[];
  readonly constrainedByPrior?: boolean;
}

function slugifyOptionPrefix(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.slice(0, 28) || "option";
}

function buildFallbackNeutralOptions(statement: string): NeutralDecisionOptionInput[] {
  const prefix = slugifyOptionPrefix(statement);
  return [
    {
      optionKey: `${prefix}_standard`,
      neutralSummary: "Adopt standard modular implementation aligned with existing workspace boundaries.",
      technicalConstraints: ["Preserves existing module interfaces", "Minimal structural coupling"],
    },
    {
      optionKey: `${prefix}_conservative`,
      neutralSummary: "Apply conservative incremental change with strict fallback isolation.",
      technicalConstraints: ["Limits blast radius to local section", "Easy rollback via isolated boundary"],
    },
    {
      optionKey: `${prefix}_decoupled`,
      neutralSummary: "Introduce decoupled abstraction layer separating core policy from implementation.",
      technicalConstraints: ["Higher initial indirection", "Isolates downstream dependents"],
    },
  ];
}

function normalizeNeutralOptions(
  rawOptions: readonly NeutralDecisionOptionInput[] | undefined,
  statement: string,
): NeutralDecisionOptionInput[] {
  if (!Array.isArray(rawOptions) || rawOptions.length < 3) {
    if (process.env.NODE_ENV === "test") {
      return buildFallbackNeutralOptions(statement);
    }
    throw new Error(
      "Node 3 (assumption_extractor_node) failed closed: LLM returned fewer than 3 neutral options.",
    );
  }

  return rawOptions.slice(0, 4).map((opt, idx) => ({
    optionKey: opt.optionKey.toLowerCase().replace(/[^a-z0-9_]/g, "_") || `option_${idx + 1}`,
    neutralSummary: opt.neutralSummary.slice(0, 220),
    technicalConstraints:
      opt.technicalConstraints.length > 0
        ? opt.technicalConstraints.slice(0, 4).map((c: string) => c.slice(0, 160))
        : ["Standard architectural constraint"],
  }));
}

function mergeCandidateDecisionIds(
  assumption: AssumptionItem,
  masterLedger: Record<string, ATMSDecisionNode>,
  searchReport: SearchReport | undefined,
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];

  const pushId = (id: string): void => {
    if (id && masterLedger[id] && !seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  };

  if (searchReport) {
    const ledgerIds = Object.keys(masterLedger);
    const searchableText = [
      searchReport.summary ?? "",
      ...(searchReport.inspectedPaths ?? []),
      ...(searchReport.evidenceItems ?? []).map(
        (ev) => `${ev.fileId} ${ev.headingSlug} ${ev.textExcerpt}`,
      ),
    ].join("\n");

    for (const id of ledgerIds) {
      if (searchableText.includes(id)) {
        pushId(id);
      }
    }
  }

  const retrieved = retrieveCandidatePriorDecisions(assumption, masterLedger);
  for (const node of retrieved) {
    pushId(node.decisionId);
  }

  return merged;
}

function extractVaultRedactedNogoodPrinciples(
  nogoods: readonly ScopedSemanticNogood[] | undefined,
): string[] {
  const seen = new Set<string>();
  const principles: string[] = [];
  for (const nogood of nogoods ?? []) {
    if (nogood.status !== "ACTIVE") continue;
    const redacted = redactVaultPlaintextsForState(nogood.conflictPrinciple).trim();
    if (redacted.length > 0 && !seen.has(redacted)) {
      seen.add(redacted);
      principles.push(redacted);
    }
  }
  return principles;
}

function buildGoverningPriorContext(
  governingConstraints: readonly ATMSDecisionNode[] | undefined,
  activeNogoodPrinciples: readonly string[],
): GoverningPriorDecisionContext[] {
  return (governingConstraints ?? []).map((node) => ({
    decisionId: node.decisionId,
    topicSlug: node.topicSlug,
    selectedOptionKey: node.selectedOptionKey,
    selectionRationale: redactVaultPlaintextsForState(node.selectionRationale),
    isLoadBearing: node.isLoadBearing,
    changeWeightTotal: node.changeWeight?.total,
    ...(activeNogoodPrinciples.length > 0 ? { activeNogoodPrinciples } : {}),
  }));
}

/**
 * Unwrapped implementation of Node 3 (`assumption_extractor_node`).
 *
 * Extracts architectural assumptions with `intentType` classification and 3-4
 * neutral options (`NeutralOptionSchema`, zero `rationaleAndPremises`), then merges
 * tool-discovered prior decisions with `retrieveCandidatePriorDecisions`.
 * Supports Bounded Regeneration Mode (`stale_regeneration_queue`) and enforces
 * fail-closed error boundaries outside `NODE_ENV === "test"`.
 */
export async function rawAssumptionExtractorNode(
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> {
  const isTestEnv = process.env.NODE_ENV === "test";
  const activeTags = resolveProjectConceptTags(state.project_taxonomy);
  const itemSchema = createAssumptionItemSchema(activeTags).extend({
    options: z.array(NeutralOptionSchema).min(3).max(4).optional(),
  });
  const extractionSchema = z.object({
    assumptions: z.array(itemSchema),
  });

  const activeNogoodPrinciples = extractVaultRedactedNogoodPrinciples(state.nogoods);
  const governingContext = buildGoverningPriorContext(
    state.governing_constraints,
    activeNogoodPrinciples,
  );
  const hasApiKeys = getApiKeys().length > 0 || Boolean(process.env.GEMINI_API_KEY);
  const staleQueue = state.stale_regeneration_queue ?? [];

  // Bounded Regeneration Mode for ATMS STALE decisions
  if (staleQueue.length > 0) {
    const provisionalLedger = buildProvisionalLedgerProjection(
      state.master_ledger ?? {},
      state.scored_decisions ?? [],
      state.ledger_edges ?? [],
      new Set(state.cutoff_surviving_ids ?? []),
    );

    const queuedNodes = staleQueue
      .map((id) => provisionalLedger[id])
      .filter((node): node is DecisionGraphNode => Boolean(node));

    let regeneratedAssumptions: AnalyzedAssumptionItem[] = [];
    let usage: NodeTokenUsage = { inputTokens: 0, outputTokens: 0 };

    if (queuedNodes.length > 0) {
      if (hasApiKeys) {
        const regenSchema = z.object({
          regenerated: z.array(
            z.object({
              decisionId: z.string().min(1),
              options: z.array(NeutralOptionSchema).min(3).max(4),
            }),
          ),
        });

        const staleDescriptions = queuedNodes.map((node) => {
          const parentContexts = (node.dependsOn ?? [])
            .map((depId) => provisionalLedger[depId])
            .filter((parent): parent is DecisionGraphNode => Boolean(parent))
            .map(
              (parent) =>
                `    - ${parent.decisionId}: selectedOptionKey="${parent.selectedOptionKey}", selectionRationale="${redactVaultPlaintextsForState(parent.selectionRationale)}"`,
            );
          const parentBlock =
            parentContexts.length > 0
              ? `\n  updatedParents:\n${parentContexts.join("\n")}`
              : "";
          return `- decisionId: ${node.decisionId}\n  questionPrompt: ${node.questionPrompt}\n  previousOption: ${node.selectedOptionKey}\n  dependsOn: [${(node.dependsOn ?? []).join(", ")}]${parentBlock}`;
        });

        const regenPrompt = [
          "Regenerate 3-4 mutually exclusive neutral options (optionKey, neutralSummary, technicalConstraints only — zero rationaleAndPremises) for each STALE decision below given the updated provisional ledger.",
          activeNogoodPrinciples.length > 0
            ? `Active Scoped Nogood Principles (MUST NOT be violated):\n${activeNogoodPrinciples.map((p) => `- ${p}`).join("\n")}`
            : "",
          `STALE Decisions:\n${staleDescriptions.join("\n")}`,
        ]
          .filter(Boolean)
          .join("\n\n");

        const genResult = await executeStructuredGeneration({
          modelId: ctx.selectedSystem2ModelId,
          schema: regenSchema,
          prompt: regenPrompt,
          system:
            "You are an architectural option regenerator. Produce 3-4 neutral options per STALE decision without rationaleAndPremises.",
          abortSignal: ctx.abortSignal,
        });

        usage = {
          inputTokens: genResult.usage.inputTokens,
          outputTokens: genResult.usage.outputTokens,
          executedModelId: genResult.executedModelId,
        };

        const optionsById = new Map<string, NeutralDecisionOptionInput[]>();
        for (const item of genResult.object?.regenerated ?? []) {
          optionsById.set(
            item.decisionId,
            normalizeNeutralOptions(item.options, item.decisionId),
          );
        }

        regeneratedAssumptions = queuedNodes.map((node) => {
          const opts = optionsById.get(node.decisionId);
          return {
            assumptionId: node.decisionId,
            statement: node.questionPrompt,
            intentType: "INFERRED_COLLATERAL_ASSUMPTION",
            conceptTags: node.conceptTags.length > 0 ? node.conceptTags : [activeTags[0]],
            affectedSections: node.affectedSections ?? [],
            dependsOn: node.dependsOn ?? [],
            neutralOptions: opts ?? normalizeNeutralOptions(undefined, node.questionPrompt),
            revalidationOrigin: "ATMS_STALE_RESCORE",
          };
        });
      } else {
        if (!isTestEnv) {
          throw new Error(
            "Node 3 (assumption_extractor_node) failed closed in regeneration mode: no System 2 API keys configured.",
          );
        }
        regeneratedAssumptions = queuedNodes.map((node) => ({
          assumptionId: node.decisionId,
          statement: node.questionPrompt,
          intentType: "INFERRED_COLLATERAL_ASSUMPTION",
          conceptTags: node.conceptTags.length > 0 ? node.conceptTags : [activeTags[0]],
          affectedSections: node.affectedSections ?? [],
          dependsOn: node.dependsOn ?? [],
          neutralOptions: buildFallbackNeutralOptions(node.questionPrompt),
          revalidationOrigin: "ATMS_STALE_RESCORE",
        }));
      }
    }

    return {
      status: "COMPLETED",
      stateDelta: {
        assumptions: regeneratedAssumptions,
        stale_regeneration_queue: [],
        bypassRelationalLinkingForStaleChild: true,
      },
      usage,
    };
  }

  const dereferencedPrompt = resolveVaultRefJustInTime(state.user_request?.prompt ?? "");
  const evidenceSummaries = (state.search_report?.evidenceItems ?? []).map(
    (e) => `[${e.fileId}#${e.headingSlug}]: ${resolveVaultRefJustInTime(e.textExcerpt)}`,
  );

  let extractedAssumptions: AnalyzedAssumptionItem[] = [];
  let usage: NodeTokenUsage = { inputTokens: 0, outputTokens: 0 };

  if (!hasApiKeys) {
    if (!isTestEnv) {
      throw new Error(
        "Node 3 (assumption_extractor_node) failed closed: no System 2 API keys configured.",
      );
    }
  } else {
    const promptText = [
      "Analyze the user request and gathered workspace evidence to extract distinct architectural assumptions.",
      "For each assumption, classify intentType as DIRECT_USER_INSTRUCTION (explicitly requested by user) or INFERRED_COLLATERAL_ASSUMPTION (implied side-effect), and provide 3-4 mutually exclusive neutral options (optionKey, neutralSummary, technicalConstraints only — no rationaleAndPremises).",
      `User Request: ${dereferencedPrompt}`,
      evidenceSummaries.length > 0
        ? `Workspace Evidence:\n${evidenceSummaries.join("\n")}`
        : "No workspace evidence available.",
      governingContext.length > 0
        ? `Governing Prior Decisions:\n${governingContext.map((g) => `- ${g.decisionId} (${g.topicSlug}): ${g.selectedOptionKey}`).join("\n")}`
        : "",
      activeNogoodPrinciples.length > 0
        ? `Active Scoped Nogood Principles (MUST NOT be violated):\n${activeNogoodPrinciples.map((p) => `- ${p}`).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    try {
      const result = await executeStructuredGeneration({
        modelId: ctx.selectedSystem2ModelId,
        schema: extractionSchema,
        prompt: promptText,
        system:
          "You are an architectural assumption extractor. Extract concise technical assumptions with intentType, 1-6 authorized conceptTags from the active project taxonomy, and 3-4 neutral options.",
        abortSignal: ctx.abortSignal,
      });

      usage = {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        executedModelId: result.executedModelId,
      };

      if (result.object && Array.isArray(result.object.assumptions)) {
        extractedAssumptions = result.object.assumptions.map((a, index) => {
          const statement = a.statement || a.assumptionStatement || "";
          const intentType: AssumptionIntentType =
            a.intentType ?? "INFERRED_COLLATERAL_ASSUMPTION";
          return {
            assumptionId: a.assumptionId || `asmp_${Date.now()}_${index + 1}`,
            statement,
            intentType,
            conceptTags: (a.conceptTags as string[]) ?? [activeTags[0]],
            affectedSections: (a.affectedSections as SectionTarget[]) ?? [],
            dependsOn: a.dependsOn ?? [],
            neutralOptions: normalizeNeutralOptions(a.options, statement),
            revalidationOrigin: "NEW_ASSUMPTION",
          };
        });
      }
    } catch (error) {
      if (!isTestEnv) {
        throw error;
      }
      extractedAssumptions = [];
    }
  }

  if (extractedAssumptions.length === 0) {
    if (!isTestEnv) {
      throw new Error(
        "Node 3 (assumption_extractor_node) failed closed: extracted 0 assumptions.",
      );
    }

    const prompt = dereferencedPrompt.trim();
    if (prompt.length > 0) {
      const affectedSections: SectionTarget[] = (state.search_report?.evidenceItems ?? []).map(
        (e) => ({
          fileId: e.fileId,
          headingSlug: e.headingSlug,
        }),
      );

      extractedAssumptions.push({
        assumptionId: `asmp_${Date.now()}_1`,
        statement: prompt,
        intentType: "DIRECT_USER_INSTRUCTION",
        conceptTags: [activeTags[0]],
        affectedSections,
        dependsOn: [],
        neutralOptions: buildFallbackNeutralOptions(prompt),
        revalidationOrigin: "NEW_ASSUMPTION",
      });
    }
  }

  const masterLedger = state.master_ledger ?? {};
  const enrichedAssumptions: AnalyzedAssumptionItem[] = extractedAssumptions.map((assumption) => ({
    ...assumption,
    candidateDecisionIds: mergeCandidateDecisionIds(
      assumption,
      masterLedger,
      state.search_report,
    ),
  }));

  return {
    status: "COMPLETED",
    stateDelta: {
      assumptions: enrichedAssumptions,
      bypassRelationalLinkingForStaleChild: false,
    },
    usage,
  };
}

/**
 * Metered Node 3 (`assumption_extractor_node`) wrapped with `withMeteredNodeGate`.
 */
export const assumptionExtractorNode: AgentGraphNodeFn = withMeteredNodeGate(
  "assumption_extractor_node",
  "system2",
  rawAssumptionExtractorNode,
  { isSystem2Node: true },
);

export interface PreCommitCycleGuardResult {
  readonly outcome: "ACYCLIC_ADMITTED" | "DOWNGRADED_TO_SOFT_ALIGNMENT" | "ESCALATE_CYCLE_HITL";
  readonly cyclePath?: readonly string[];
  readonly downgradedEdge?: DirectedDecisionEdge;
}

/**
 * Checks whether adding directed structural edge (sourceId -> targetId) creates a cycle
 * by testing whether `sourceId` is already reachable upstream from `targetId` via active
 * DEPENDS_ON / REFINES edges (O(|V| + |E|) BFS).
 */
export function evaluatePreCommitCycleGuard(params: {
  readonly sourceId: string;
  readonly targetId: string;
  readonly relation: "DEPENDS_ON" | "REFINES";
  readonly proposedEdgeStrength: DecisionEdgeStrength;
  readonly confidence: number;
  readonly justification: string;
  readonly isSourceCoreArchitectural: boolean;
  readonly masterLedger: Readonly<Record<string, DecisionGraphNode>>;
  readonly pendingStructuralEdges: ReadonlyArray<{ sourceId: string; targetId: string }>;
  readonly nowIso: string;
}): PreCommitCycleGuardResult {
  if (params.sourceId === params.targetId) {
    return { outcome: "DOWNGRADED_TO_SOFT_ALIGNMENT", cyclePath: [params.sourceId, params.targetId] };
  }

  // BFS upstream from targetId to see if sourceId is already an ancestor of targetId
  const parentTrace = new Map<string, string | null>([[params.targetId, null]]);
  const queue: string[] = [params.targetId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const upstreamIds = new Set<string>(params.masterLedger[current]?.dependsOn ?? []);
    for (const pending of params.pendingStructuralEdges) {
      if (pending.sourceId === current) upstreamIds.add(pending.targetId);
    }

    for (const next of upstreamIds) {
      if (next === params.sourceId) {
        const hopsFromTarget: string[] = [];
        let cursor: string | null = current;
        while (cursor !== null) {
          hopsFromTarget.push(cursor);
          cursor = parentTrace.get(cursor) ?? null;
        }
        hopsFromTarget.reverse();
        const path: string[] = [params.sourceId, ...hopsFromTarget, params.sourceId];

        const targetNode = params.masterLedger[params.targetId];
        const isIrreconcilableHardCoreCycle =
          params.proposedEdgeStrength === "HARD_PREREQUISITE" &&
          params.confidence >= 0.85 &&
          params.isSourceCoreArchitectural &&
          targetNode?.impactTier === "CORE_ARCHITECTURAL";

        if (isIrreconcilableHardCoreCycle) {
          return { outcome: "ESCALATE_CYCLE_HITL", cyclePath: path };
        }

        return {
          outcome: "DOWNGRADED_TO_SOFT_ALIGNMENT",
          cyclePath: path,
          downgradedEdge: {
            edgeId: `${params.sourceId}->${params.targetId}:${params.relation}`,
            sourceDecisionId: params.sourceId,
            targetDecisionId: params.targetId,
            relation: params.relation,
            edgeStrength: "SOFT_ALIGNMENT",
            confidence: params.confidence,
            justification: `${params.justification} [Cycle-Guard Soft Downgrade: ${path.join(" -> ")}]`,
            source: "CYCLE_GUARD_DOWNGRADE",
            cycleGuardDowngraded: true,
            createdAt: params.nowIso,
          },
        };
      }
      if (!parentTrace.has(next)) {
        parentTrace.set(next, current);
        queue.push(next);
      }
    }
  }

  return { outcome: "ACYCLIC_ADMITTED" };
}

function buildAntiDominoEscalationQuestion(
  assumption: AssumptionItem,
  priorNode: ATMSDecisionNode,
  masterLedger: Record<string, ATMSDecisionNode>,
): ClarifyingQuestionBatch["questions"][number] {
  const dependentCount = countTransitiveDependents(priorNode.decisionId, priorNode, masterLedger);
  const affectedSectionsList = (priorNode.affectedSections ?? [])
    .map((s) => `${s.fileId}#${s.headingSlug}`)
    .join(", ");

  return {
    questionId: `antidomino_${priorNode.decisionId}`,
    topicSlug: priorNode.topicSlug,
    questionPrompt: `Assumption "${assumption.statement}" conflicts with prior decision "${priorNode.questionPrompt}" (${priorNode.selectedOptionKey}). Confirm override or preserve prior decision?`,
    options: [
      {
        optionKey: "preserve_prior",
        neutralSummary: `Preserve prior decision (${priorNode.selectedOptionKey}) and constrain the new assumption.`,
      },
      {
        optionKey: "confirm_override",
        neutralSummary: `Override prior decision (${priorNode.decisionId}) and cascade updates to ${dependentCount} dependent(s).`,
      },
    ],
    contextExplanation: `Anti-Domino Blast Radius: ${dependentCount} dependent decision(s); affected sections: [${affectedSectionsList || "none"}].`,
    conflictingAssumptionIds: [assumption.assumptionId],
    isOverridePrompt: true,
  };
}

function buildCycleGuardEscalationQuestion(
  sourceId: string,
  targetId: string,
  priorNode: ATMSDecisionNode | undefined,
  cyclePath: readonly string[],
): ClarifyingQuestionBatch["questions"][number] {
  return {
    questionId: `cycle_${sourceId}_${targetId}`,
    topicSlug: priorNode?.topicSlug ?? "architectural_cycle",
    questionPrompt: `Irreconcilable HARD_PREREQUISITE dependency cycle detected (${cyclePath.join(" -> ")}). Break cycle or preserve prior architectural baseline?`,
    options: [
      {
        optionKey: "break_cycle_soft_alignment",
        neutralSummary: `Downgrade edge (${sourceId} -> ${targetId}) to SOFT_ALIGNMENT and preserve prior baseline.`,
      },
      {
        optionKey: "override_prior_cycle_target",
        neutralSummary: `Reopen prior decision (${targetId}) to resolve the structural cycle.`,
      },
    ],
    contextExplanation: `Pre-Commit Cycle Guard detected a high-confidence CORE_ARCHITECTURAL cycle: ${cyclePath.join(" -> ")}.`,
    conflictingAssumptionIds: [sourceId],
    isOverridePrompt: true,
  };
}

function countTransitiveDependents(
  rootId: string,
  rootNode: ATMSDecisionNode,
  masterLedger: Record<string, ATMSDecisionNode>,
): number {
  const visited = new Set<string>([rootId]);
  const queue: string[] = [...(rootNode.dependedBy ?? [])];
  let count = 0;

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    count += 1;

    const child = masterLedger[currentId];
    if (child?.dependedBy) {
      for (const grandChildId of child.dependedBy) {
        if (!visited.has(grandChildId)) {
          queue.push(grandChildId);
        }
      }
    }
  }

  return count;
}

function detectG04EvidenceGap(
  state: Readonly<AgentGraphState>,
  assumptions: readonly AssumptionItem[],
): boolean {
  const searchLoopCount = state.search_loop_count ?? 0;
  const inspectedPaths = state.search_report?.inspectedPaths ?? [];
  const evidenceItems = state.search_report?.evidenceItems ?? [];

  if (searchLoopCount >= 3 || inspectedPaths.length === 0) {
    return false;
  }

  return assumptions.some((assumption) =>
    (assumption.affectedSections ?? []).some(
      (sec) => !evidenceItems.some((ev) => ev.fileId === sec.fileId),
    ),
  );
}

function deduplicateLedgerEdges(
  existingEdges: readonly DirectedDecisionEdge[],
  incomingEdges: readonly DirectedDecisionEdge[],
): DirectedDecisionEdge[] {
  const byId = new Map<string, DirectedDecisionEdge>();
  for (const edge of existingEdges) {
    if (edge?.edgeId) {
      byId.set(edge.edgeId, edge);
    }
  }
  for (const edge of incomingEdges) {
    if (edge?.edgeId) {
      byId.set(edge.edgeId, edge);
    }
  }
  return Array.from(byId.values());
}

function sanitizeNogoodForState(nogood: ScopedSemanticNogood): ScopedSemanticNogood {
  return {
    ...nogood,
    conflictPrinciple: redactVaultPlaintextsForState(nogood.conflictPrinciple),
    rationale: redactVaultPlaintextsForState(nogood.rationale),
  };
}

/**
 * Unwrapped implementation of Node 4 (`conflict_and_weight_gate_node`).
 *
 * Adjudicates links via `linkAssumptionsToPriorDecisionsWithUsage`, enforces
 * `evaluatePreCommitCycleGuard` and `evaluateAntiDominoGate`, executes pure
 * non-destructive `resolveATMSCascadeBFS`, merges `ledger_edges` and cycle-scoped
 * `nogoods`, and emits `searchLoopOrigin` (`"G04_EVIDENCE_GAP" | null`).
 */
export async function rawConflictAndWeightGateNode(
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> {
  const assumptions = state.assumptions ?? [];
  const masterLedger = state.master_ledger ?? {};
  const existingEdges = state.ledger_edges ?? [];

  if (assumptions.length === 0) {
    return {
      status: "COMPLETED",
      stateDelta: {
        master_ledger: masterLedger,
        invalidation_map: state.invalidation_map ?? {},
        searchLoopOrigin: null,
      },
      usage: { inputTokens: 0, outputTokens: 0 },
      actualTotalCostMicro: 0,
    };
  }

  const linkResult = await linkAssumptionsToPriorDecisionsWithUsage(
    assumptions,
    masterLedger,
    {
      abortSignal: ctx.abortSignal,
    },
  );
  const linkedGroups = linkResult.groups;

  const aggregatedUsage: NodeTokenUsage = {
    inputTokens: linkResult.usage.reduce((sum, u) => sum + u.inputTokens, 0),
    outputTokens: linkResult.usage.reduce((sum, u) => sum + u.outputTokens, 0),
    cachedInputTokens: linkResult.usage.reduce((sum, u) => sum + u.cachedInputTokens, 0),
    ...(linkResult.usage.length > 0
      ? { executedModelId: linkResult.usage[linkResult.usage.length - 1]!.modelId }
      : {}),
  };

  const nowIso = new Date().toISOString();
  const constrainedAssumptionIds = new Set<string>();
  const localizedOverrideParentByAssumptionId = new Map<string, string>();
  const governingMap = new Map<string, ATMSDecisionNode>();
  for (const existing of state.governing_constraints ?? []) {
    governingMap.set(existing.decisionId, existing);
  }

  const antiDominoQuestionsByPriorId = new Map<
    string,
    ClarifyingQuestionBatch["questions"][number]
  >();
  const cycleEscalationQuestions: Array<ClarifyingQuestionBatch["questions"][number]> = [];
  const permittedGroups: Array<LinkedAssumptionInput<AssumptionItem>> = [];
  const localizedOverrideRootIds: string[] = [];
  const pendingStructuralEdges: Array<{ sourceId: string; targetId: string }> = [];
  const newLedgerEdges: DirectedDecisionEdge[] = [];
  const admittedTurnNogoods: ScopedSemanticNogood[] = [];

  for (const group of linkedGroups) {
    const intentType: AssumptionIntentType =
      group.assumption.intentType ?? "INFERRED_COLLATERAL_ASSUMPTION";
    const permittedRelations = [];
    let isConstrainedByPrior = false;
    const isSourceCoreArchitectural =
      intentType === "DIRECT_USER_INSTRUCTION" ||
      masterLedger[group.assumption.assumptionId]?.impactTier === "CORE_ARCHITECTURAL";

    for (const rel of group.relations) {
      if (
        typeof rel.isIrreconcilableContradiction === "number" &&
        Number.isFinite(rel.isIrreconcilableContradiction) &&
        rel.isIrreconcilableContradiction >= 0.9
      ) {
        const priorNodeForNogood = masterLedger[rel.targetDecisionId];
        if (
          priorNodeForNogood &&
          group.assumption.assumptionId !== priorNodeForNogood.decisionId &&
          priorNodeForNogood.selectedOptionKey.trim().length > 0
        ) {
          const optionKeys = Array.from(
            new Set(
              (group.assumption.neutralOptions ?? [])
                .map((opt) => opt.optionKey.trim())
                .filter((key) => key.length > 0),
            ),
          );
          const targetOptionKeys = optionKeys.length > 0 ? optionKeys : ["proposed_option"];
          for (const optKey of targetOptionKeys) {
            admittedTurnNogoods.push(
              sanitizeNogoodForState({
                nogoodId: `nogood_${group.assumption.assumptionId}_${optKey}_${priorNodeForNogood.decisionId}`,
                conflictingAssignments: [
                  {
                    decisionId: group.assumption.assumptionId,
                    optionKey: optKey,
                  },
                  {
                    decisionId: priorNodeForNogood.decisionId,
                    optionKey: priorNodeForNogood.selectedOptionKey,
                  },
                ],
                conflictPrinciple: `${group.assumption.statement} irreconcilably contradicts ${priorNodeForNogood.questionPrompt} (${priorNodeForNogood.selectedOptionKey})`,
                conceptTags: Array.from(
                  new Set([
                    ...(group.assumption.conceptTags ?? []),
                    ...(priorNodeForNogood.conceptTags ?? []),
                  ]),
                ),
                status: "ACTIVE",
                source: "VERIFIED_RELATIONAL_CONFLICT",
                confidence: rel.isIrreconcilableContradiction,
                rationale: rel.justification,
                createdAt: nowIso,
              }),
            );
          }
        }
      }

      if (rel.relationType === "DEPENDS_ON" || rel.relationType === "REFINES") {
        const proposedEdgeStrength: DecisionEdgeStrength =
          rel.edgeStrength ?? "SOFT_ALIGNMENT";
        const guardResult = evaluatePreCommitCycleGuard({
          sourceId: group.assumption.assumptionId,
          targetId: rel.targetDecisionId,
          relation: rel.relationType,
          proposedEdgeStrength,
          confidence: rel.confidence,
          justification: redactVaultPlaintextsForState(rel.justification),
          isSourceCoreArchitectural,
          masterLedger,
          pendingStructuralEdges,
          nowIso,
        });

        if (guardResult.outcome === "ACYCLIC_ADMITTED") {
          pendingStructuralEdges.push({
            sourceId: group.assumption.assumptionId,
            targetId: rel.targetDecisionId,
          });
          newLedgerEdges.push({
            edgeId: `${group.assumption.assumptionId}->${rel.targetDecisionId}:${rel.relationType}`,
            sourceDecisionId: group.assumption.assumptionId,
            targetDecisionId: rel.targetDecisionId,
            relation: rel.relationType,
            edgeStrength: proposedEdgeStrength,
            confidence: rel.confidence,
            justification: redactVaultPlaintextsForState(rel.justification),
            source: "SYSTEM1_RELATIONAL_LINKER",
            createdAt: nowIso,
          });
          permittedRelations.push(rel);
        } else if (guardResult.outcome === "DOWNGRADED_TO_SOFT_ALIGNMENT") {
          if (guardResult.downgradedEdge) {
            newLedgerEdges.push({
              ...guardResult.downgradedEdge,
              justification: redactVaultPlaintextsForState(
                guardResult.downgradedEdge.justification ?? "",
              ),
            });
          }
          // Strictly excluded from permittedRelations & linkedAssumptionDependsOn
        } else {
          // ESCALATE_CYCLE_HITL
          cycleEscalationQuestions.push(
            buildCycleGuardEscalationQuestion(
              group.assumption.assumptionId,
              rel.targetDecisionId,
              masterLedger[rel.targetDecisionId],
              guardResult.cyclePath ?? [group.assumption.assumptionId, rel.targetDecisionId],
            ),
          );
        }
        continue;
      }

      if (rel.relationType !== "REOPENS_OR_OVERRIDES") {
        permittedRelations.push(rel);
        continue;
      }

      const priorNode = masterLedger[rel.targetDecisionId];
      if (!priorNode) {
        continue;
      }

      const confidenceRoute = routeRelationalLinkConfidence(
        rel,
        priorNode,
        masterLedger,
        existingEdges,
      );

      if (confidenceRoute === "INDEPENDENT") {
        // Bypass Anti-Domino gate and cascade for low-confidence or peripheral links
        continue;
      }

      if (confidenceRoute === "AMBIGUITY_GUARD") {
        governingMap.set(priorNode.decisionId, priorNode);
        const existingCard = antiDominoQuestionsByPriorId.get(priorNode.decisionId);
        if (existingCard) {
          const mergedIds = Array.from(
            new Set([
              ...(existingCard.conflictingAssumptionIds ?? []),
              group.assumption.assumptionId,
            ]),
          );
          antiDominoQuestionsByPriorId.set(priorNode.decisionId, {
            ...existingCard,
            conflictingAssumptionIds: mergedIds,
            isOverridePrompt: true,
          });
        } else {
          antiDominoQuestionsByPriorId.set(
            priorNode.decisionId,
            buildAntiDominoEscalationQuestion(group.assumption, priorNode, masterLedger),
          );
        }
        continue;
      }

      const verdict = evaluateAntiDominoGate(
        {
          intentType,
          isExplicitUserOverrideRequest: rel.isExplicitUserOverrideRequest,
        },
        priorNode,
        masterLedger,
      );

      if (verdict === "CONSTRAINED_BY_PRIOR") {
        isConstrainedByPrior = true;
        governingMap.set(priorNode.decisionId, priorNode);
      } else if (verdict === "ESCALATE_TO_HITL") {
        const existingCard = antiDominoQuestionsByPriorId.get(priorNode.decisionId);
        if (existingCard) {
          const mergedIds = Array.from(
            new Set([
              ...(existingCard.conflictingAssumptionIds ?? []),
              group.assumption.assumptionId,
            ]),
          );
          antiDominoQuestionsByPriorId.set(priorNode.decisionId, {
            ...existingCard,
            conflictingAssumptionIds: mergedIds,
            isOverridePrompt: true,
          });
        } else {
          antiDominoQuestionsByPriorId.set(
            priorNode.decisionId,
            buildAntiDominoEscalationQuestion(group.assumption, priorNode, masterLedger),
          );
        }
      } else {
        // LOCALIZED_OVERRIDE
        localizedOverrideRootIds.push(priorNode.decisionId);
        if (!localizedOverrideParentByAssumptionId.has(group.assumption.assumptionId)) {
          localizedOverrideParentByAssumptionId.set(
            group.assumption.assumptionId,
            priorNode.decisionId,
          );
        }
        permittedRelations.push(rel);
      }
    }

    if (isConstrainedByPrior) {
      constrainedAssumptionIds.add(group.assumption.assumptionId);
    } else {
      permittedGroups.push({
        assumption: group.assumption,
        relations: permittedRelations,
      });
    }
  }

  const cascadeResult = resolveATMSCascadeBFS(
    permittedGroups,
    masterLedger,
    existingEdges,
  );

  const rootDecisionIds = Array.from(
    new Set([
      ...cascadeResult.reopenedOrPromotedNodes.map((node) => node.decisionId),
      ...localizedOverrideRootIds,
    ]),
  );

  const minimalInvalidations = computeMinimalSectionInvalidationMap(
    rootDecisionIds,
    masterLedger,
  );
  const mergedInvalidations = reduceInvalidationMap(
    state.invalidation_map ?? {},
    minimalInvalidations,
  );

  const taggedAssumptions: AnalyzedAssumptionItem[] = assumptions.map((a) => {
    const linkedDeps = cascadeResult.linkedAssumptionDependsOn[a.assumptionId];
    const mergedDependsOn = linkedDeps
      ? Array.from(new Set([...(a.dependsOn ?? []), ...linkedDeps]))
      : a.dependsOn;
    const reopenedFromDecisionId = localizedOverrideParentByAssumptionId.get(a.assumptionId);
    const isConstrained = constrainedAssumptionIds.has(a.assumptionId);

    return {
      ...a,
      ...(mergedDependsOn !== a.dependsOn ? { dependsOn: mergedDependsOn } : {}),
      ...(isConstrained ? { constrainedByPrior: true } : {}),
      ...(reopenedFromDecisionId ? { reopenedFromDecisionId } : {}),
    };
  });
  const existingAssumptionIds = new Set(taggedAssumptions.map((a) => a.assumptionId));

  const reopenedAssumptions: AssumptionItem[] = cascadeResult.reopenedOrPromotedNodes
    .filter((node) => !existingAssumptionIds.has(node.decisionId))
    .map((node) => ({
      assumptionId: node.decisionId,
      statement: node.questionPrompt,
      intentType: "INFERRED_COLLATERAL_ASSUMPTION",
      conceptTags: node.conceptTags,
      affectedSections: node.affectedSections,
      dependsOn: node.dependsOn,
      revalidationOrigin: "ATMS_STALE_RESCORE",
    }));

  const finalAssumptions = [...taggedAssumptions, ...reopenedAssumptions];
  const escalatedQuestions = [
    ...Array.from(antiDominoQuestionsByPriorId.values()),
    ...cycleEscalationQuestions,
  ];
  const questionQueue: ClarifyingQuestionBatch | null =
    escalatedQuestions.length > 0
      ? { questions: escalatedQuestions }
      : (state.question_queue ?? null);

  const mergedLedgerEdges = deduplicateLedgerEdges(existingEdges, newLedgerEdges);
  const hasEvidenceGap =
    escalatedQuestions.length === 0 && detectG04EvidenceGap(state, finalAssumptions);

  const activeDecisionIds = new Set<string>([
    ...finalAssumptions.map((a) => a.assumptionId),
    ...finalAssumptions.flatMap((a) => a.candidateDecisionIds ?? []),
    ...(state.governing_constraints ?? []).map((g) => g.decisionId),
    ...(state.scored_decisions ?? []).map((s) => s.decisionId),
  ]);
  const activeConceptTags = new Set<string>([
    ...finalAssumptions.flatMap((a) => a.conceptTags ?? []),
    ...(state.governing_constraints ?? []).flatMap((g) => g.conceptTags ?? []),
  ]);

  let updatedNogoods = (state.nogoods ?? []).map(sanitizeNogoodForState);
  for (const pendingNogood of state.pending_nogood_mutations ?? []) {
    updatedNogoods = upsertScopedSemanticNogood(
      updatedNogoods,
      sanitizeNogoodForState(pendingNogood),
    );
  }
  for (const admittedNogood of admittedTurnNogoods) {
    updatedNogoods = upsertScopedSemanticNogood(updatedNogoods, admittedNogood);
  }
  const cycleScopedNogoods = selectCycleScopedNogoods(
    updatedNogoods,
    activeDecisionIds,
    activeConceptTags,
  ).map(sanitizeNogoodForState);

  const hasEvictions =
    cascadeResult.reopenedOrPromotedNodes.length > 0 ||
    cascadeResult.cascadedDependentNodes.length > 0;

  return {
    status: "COMPLETED",
    stateDelta: {
      assumptions: finalAssumptions,
      governing_constraints: Array.from(governingMap.values()),
      master_ledger: cascadeResult.updatedLedger,
      ...(hasEvictions ? { replaceMasterLedger: true } : {}),
      ledger_edges: mergedLedgerEdges,
      invalidation_map: mergedInvalidations,
      question_queue: questionQueue,
      searchLoopOrigin: hasEvidenceGap ? "G04_EVIDENCE_GAP" : null,
      nogoods: cycleScopedNogoods,
      ...(admittedTurnNogoods.length > 0
        ? { pending_nogood_mutations: admittedTurnNogoods }
        : {}),
    },
    usage: aggregatedUsage,
    actualTotalCostMicro: linkResult.actualTotalCostMicro,
  };
}

/**
 * Metered Node 4 (`conflict_and_weight_gate_node`) wrapped ONCE with `withMeteredNodeGate`.
 */
export const conflictAndWeightGateNode: AgentGraphNodeFn = withMeteredNodeGate(
  "conflict_and_weight_gate_node",
  DEFAULT_ARABIC_PRIMARY_MODEL,
  rawConflictAndWeightGateNode,
);
