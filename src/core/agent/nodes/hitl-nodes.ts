/**
 * Stage 6 Human-in-the-Loop (HITL) Clarification Node (Node 6: `hitl_clarification_node`)
 *
 * Implements the native Elixent Graph Engine HITL interrupt & resumption protocol:
 * - Entry without `state.clarification_answers` (or with unapproved `DELETE_FILE` actions
 *   in `safe`/`semi_auto` modes): builds `ClarifyingQuestionBatch` and returns
 *   `{ status: "INTERRUPTED", interruptReason, stateDelta, interruptPayload }`.
 * - Resumption with `state.clarification_answers`: validates via `ClarificationResponseSchema`,
 *   stamps `status: "APPROVED_DIRECT"` and `provenance: "USER_EXPLICIT_HITL"`, records
 *   empirical conformal nonconformity feedback `1 - p_tilde(a_user)` into `calibrationStore`
 *   (BUG-02 fix), and updates `pending_file_actions`.
 */

import type {
  AgentGraphNodeFn,
  AgentInterruptReason,
  AgentRuntimeContext,
  NodeExecutionResult,
} from "@/core/agent/engine/runner";
import type {
  AgentConversationMessage,
  AgentGraphState,
  AgentGraphStateDelta,
  AssumptionItem,
  ClarifyingQuestionBatch,
  PendingFileLifecycleAction,
  ScoredDecisionCandidate,
} from "@/core/agent/state";
import type {
  ATMSDecisionNode,
  DirectedDecisionEdge,
  ScopedSemanticNogood,
} from "@/core/agent/atms/dag";
import {
  computeMinimalSectionInvalidationMap,
  resolveATMSCascadeBFS,
  upsertScopedSemanticNogood,
  type LinkedAssumptionInput,
} from "@/core/agent/atms/invalidation";
import type { SectionTarget } from "@/core/agent/schemas/decision-schemas";
import { ClarificationResponseSchema } from "@/core/agent/schemas/decision-schemas";
import { calibrationStore } from "@/lib/jev/calibration-store";
import { DEFAULT_ARABIC_PRIMARY_MODEL } from "@/lib/jev/client";
import { computeHitlPruningMetadata } from "@/lib/jev/conformal-classifier";
import { redactVaultPlaintextsForState } from "@/lib/vault/ephemeral-memory-map";

type QuestionItem = ClarifyingQuestionBatch["questions"][number];

const APPROVAL_OPTION_KEYS = new Set([
  "approve",
  "approve_delete",
  "approved",
  "confirm",
  "yes",
]);

const REJECTION_OPTION_KEYS = new Set([
  "reject",
  "reject_delete",
  "rejected",
  "cancel",
  "deny",
  "defer",
  "no",
]);

function buildDefaultOptions(): QuestionItem["options"] {
  return [
    {
      optionKey: "approve_conservative",
      neutralSummary: "Adopt conservative, decoupled design",
      rationaleAndPremises:
        "Minimizes coupling and allows seamless rollback without invasive downstream changes.",
    },
    {
      optionKey: "adopt_direct_solution",
      neutralSummary: "Adopt direct, high-performance integrated design",
      rationaleAndPremises:
        "Optimizes runtime performance and unified integration across dependent modules.",
    },
    {
      optionKey: "defer_implementation",
      neutralSummary: "Defer decision and retain current baseline",
      rationaleAndPremises:
        "Avoids premature architectural commitments until further workspace evidence is gathered.",
    },
  ];
}

function extractOptionsForCandidate(
  candidate: ScoredDecisionCandidate | undefined,
): QuestionItem["options"] {
  if (
    Array.isArray(candidate?.evaluatedAlternatives) &&
    candidate.evaluatedAlternatives.length >= 2
  ) {
    return candidate.evaluatedAlternatives.map((alt) => ({
      optionKey: String(alt.optionKey),
      neutralSummary: String(alt.neutralSummary),
      rationaleAndPremises: String(alt.rationaleAndPremises ?? ""),
    }));
  }

  if (Array.isArray(candidate?.options) && candidate.options.length >= 2) {
    return candidate.options.map((opt) => ({
      optionKey: String(opt.optionKey),
      neutralSummary: String(opt.neutralSummary),
      rationaleAndPremises: String(opt.rationaleAndPremises ?? ""),
    }));
  }

  return buildDefaultOptions();
}

const MAX_QUESTION_QUEUE_ITEMS = 12;

function redactQuestionItem(item: QuestionItem): QuestionItem {
  return {
    ...item,
    questionPrompt: redactVaultPlaintextsForState(item.questionPrompt),
    options: item.options.map((opt) => ({
      ...opt,
      neutralSummary: redactVaultPlaintextsForState(opt.neutralSummary),
      ...(opt.rationaleAndPremises !== undefined
        ? {
            rationaleAndPremises: redactVaultPlaintextsForState(
              opt.rationaleAndPremises,
            ),
          }
        : {}),
    })),
    ...(item.contextExplanation !== undefined
      ? {
          contextExplanation: redactVaultPlaintextsForState(
            item.contextExplanation,
          ),
        }
      : {}),
  };
}

function applyNonDestructivePruningMetadata(
  item: QuestionItem,
  candidate: ScoredDecisionCandidate | undefined,
): QuestionItem {
  const hasExistingPruning =
    Array.isArray(item.primaryOptionKeys) ||
    Array.isArray(item.collapsedOptionKeys) ||
    Array.isArray(item.candidateBadgeOptionKeys);

  if (hasExistingPruning || !Array.isArray(candidate?.predictionSetOut)) {
    return item;
  }

  const allOptionKeys = item.options.map((opt) => opt.optionKey);
  const pruning = computeHitlPruningMetadata(
    allOptionKeys,
    candidate.predictionSetOut,
  );

  return {
    ...item,
    ...(pruning.primaryOptionKeys && pruning.primaryOptionKeys.length >= 2
      ? {
          primaryOptionKeys: pruning.primaryOptionKeys.slice(0, 4),
          collapsedOptionKeys: (pruning.collapsedOptionKeys ?? []).slice(0, 2),
        }
      : {}),
    ...(pruning.candidateBadgeOptionKeys
      ? {
          candidateBadgeOptionKeys: pruning.candidateBadgeOptionKeys.slice(0, 1),
        }
      : {}),
  };
}

function buildQuestionQueue(
  state: Readonly<AgentGraphState>,
  unapprovedDeletions: readonly PendingFileLifecycleAction[],
): ClarifyingQuestionBatch {
  const candidateMap = new Map<string, ScoredDecisionCandidate>();
  for (const cand of state.scored_decisions ?? []) {
    if (typeof cand?.decisionId === "string") {
      candidateMap.set(cand.decisionId, cand);
    }
  }

  const questions: QuestionItem[] = [];
  const seenQuestionIds = new Set<string>();

  const pushUniqueQuestion = (item: QuestionItem): boolean => {
    if (
      questions.length >= MAX_QUESTION_QUEUE_ITEMS ||
      seenQuestionIds.has(item.questionId)
    ) {
      return false;
    }
    seenQuestionIds.add(item.questionId);
    questions.push(redactQuestionItem(item));
    return true;
  };

  for (const existing of state.question_queue?.questions ?? []) {
    const candidate = candidateMap.get(existing.questionId);
    const withPruning = applyNonDestructivePruningMetadata(existing, candidate);
    const isOverride =
      existing.isOverridePrompt ??
      (existing.questionId.startsWith("antidomino_") ||
        Boolean(candidate?.reopenedFromDecisionId));
    pushUniqueQuestion({
      ...withPruning,
      isOverridePrompt: isOverride,
    });
  }

  for (const item of state.unresolved_ledger ?? []) {
    if (questions.length >= MAX_QUESTION_QUEUE_ITEMS) {
      break;
    }
    const candidate = candidateMap.get(item.decisionId);
    const isOverride =
      Boolean(candidate?.reopenedFromDecisionId) ||
      item.reason.toUpperCase().includes("ANTI_DOMINO") ||
      item.reason.toUpperCase().includes("OVERRIDE");

    const baseQuestion: QuestionItem = {
      questionId: item.decisionId,
      topicSlug: item.topicSlug,
      questionPrompt: item.questionPrompt,
      options: extractOptionsForCandidate(candidate),
      contextExplanation: item.reason
        ? `Resolution escalated to user: ${item.reason}`
        : "Awaiting architectural preference from user to proceed.",
      isOverridePrompt: isOverride,
    };

    pushUniqueQuestion(
      applyNonDestructivePruningMetadata(baseQuestion, candidate),
    );
  }

  for (const action of unapprovedDeletions) {
    if (questions.length >= MAX_QUESTION_QUEUE_ITEMS) {
      break;
    }
    pushUniqueQuestion({
      questionId: action.actionId,
      topicSlug: "file-deletion-approval",
      questionPrompt: `Approve soft-deletion of "${action.relativePath}"?`,
      options: [
        {
          optionKey: "approve_delete",
          neutralSummary: `Approve deletion of ${action.relativePath}`,
          rationaleAndPremises: action.rationale,
        },
        {
          optionKey: "reject_delete",
          neutralSummary: `Keep ${action.relativePath} and skip deletion`,
          rationaleAndPremises:
            "Preserves the existing workspace file without soft-deletion.",
        },
      ],
      contextExplanation: action.rationale,
      isOverridePrompt: false,
    });
  }

  return { questions };
}

function determineInterruptReason(
  state: Readonly<AgentGraphState>,
  unapprovedDeletions: readonly PendingFileLifecycleAction[],
): AgentInterruptReason {
  const isAntiDomino =
    Boolean(state.question_queue?.questions.length) ||
    (state.unresolved_ledger ?? []).some((item) =>
      item.reason.toUpperCase().includes("ANTI_DOMINO"),
    );

  if (isAntiDomino && state.question_queue && state.question_queue.questions.length > 0) {
    return "ANTI_DOMINO_CONFIRMATION_REQUIRED";
  }

  if (unapprovedDeletions.length > 0 && (state.unresolved_ledger ?? []).length === 0) {
    return "FILE_DELETION_APPROVAL_REQUIRED";
  }

  return "HITL_CLARIFICATION_REQUIRED";
}

function extractExplicitOverrideReasons(
  raw: unknown,
): Map<string, string | undefined> {
  const map = new Map<string, string | undefined>();
  const rawList = Array.isArray(raw)
    ? raw
    : raw &&
        typeof raw === "object" &&
        Array.isArray((raw as { answers?: unknown }).answers)
      ? (raw as { answers: unknown[] }).answers
      : [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.questionId !== "string") {
      continue;
    }
    const explicitReason =
      typeof rec.overrideReason === "string" &&
      rec.overrideReason.trim().length > 0
        ? rec.overrideReason.trim()
        : undefined;
    map.set(rec.questionId, explicitReason);
  }
  return map;
}

function parseClarificationAnswers(raw: unknown) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const direct = ClarificationResponseSchema.safeParse(raw);
  if (direct.success) {
    return direct.data.answers;
  }

  if (Array.isArray(raw)) {
    const wrapped = ClarificationResponseSchema.safeParse({ answers: raw });
    if (wrapped.success) {
      return wrapped.data.answers;
    }
  }

  return null;
}

/**
 * Canonical Node 6 (`hitl_clarification_node`).
 *
 * Suspends graph execution with a typed `INTERRUPTED` result when clarification,
 * Anti-Domino confirmation, or file-deletion approval is required, and applies
 * validated user answers with conformal feedback calibration on resumption.
 */
export const hitlClarificationNode: AgentGraphNodeFn = async (
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> => {
  const requiresDeletionGate =
    ctx.permissionMode === "safe" || ctx.permissionMode === "semi_auto";
  const unapprovedDeletions = requiresDeletionGate
    ? (state.pending_file_actions ?? []).filter(
        (action) => action.type === "DELETE_FILE" && action.approved === undefined,
      )
    : [];

  const parsedAnswers = parseClarificationAnswers(state.clarification_answers);
  const explicitOverrideReasonByQuestionId = extractExplicitOverrideReasons(
    state.clarification_answers,
  );

  // Entry path: no validated user answers present yet -> suspend execution
  if (!parsedAnswers || parsedAnswers.length === 0) {
    const questionQueue = buildQuestionQueue(state, unapprovedDeletions);
    const interruptReason = determineInterruptReason(state, unapprovedDeletions);

    return {
      status: "INTERRUPTED",
      interruptReason,
      stateDelta: {
        question_queue: questionQueue,
      },
      interruptPayload: {
        questionQueue,
        pendingFileActions: state.pending_file_actions,
      },
    };
  }

  // Resumption path: apply answers, stamp provenance, and record purified drift telemetry
  const answerById = new Map(
    parsedAnswers.map((ans) => [ans.questionId, ans]),
  );
  const queueById = new Map(
    (state.question_queue?.questions ?? []).map((q) => [q.questionId, q]),
  );
  const deleteActionIds = new Set(
    (state.pending_file_actions ?? [])
      .filter((action) => action.type === "DELETE_FILE")
      .flatMap((action) =>
        action.fileId
          ? [action.actionId, `delete:${action.fileId}`]
          : [action.actionId],
      ),
  );

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let workingNogoods: ScopedSemanticNogood[] = [...(state.nogoods ?? [])];
  const pendingNogoodMutations: ScopedSemanticNogood[] = [];
  let nogoodsChanged = false;

  const stageNogoodResolution = (
    nogood: ScopedSemanticNogood,
    status: "RESOLVED_BY_BRIDGE" | "OVERRIDDEN_BY_HITL",
    resolvedByDecisionId?: string,
  ): void => {
    const sanitized: ScopedSemanticNogood = {
      ...nogood,
      conflictPrinciple: redactVaultPlaintextsForState(nogood.conflictPrinciple),
      conceptTags: nogood.conceptTags.map((tag) =>
        redactVaultPlaintextsForState(tag),
      ),
      rationale: redactVaultPlaintextsForState(nogood.rationale),
      status,
      ...(status === "RESOLVED_BY_BRIDGE" && resolvedByDecisionId
        ? { resolvedByDecisionId }
        : {}),
      updatedAt: nowIso,
    };
    workingNogoods = upsertScopedSemanticNogood(workingNogoods, sanitized);
    pendingNogoodMutations.push(sanitized);
    nogoodsChanged = true;
  };

  const updatedScoredDecisions: ScoredDecisionCandidate[] = [];
  for (const decision of state.scored_decisions ?? []) {
    const decisionId =
      typeof decision.decisionId === "string" ? decision.decisionId : "";
    const answer = answerById.get(decisionId);

    if (!answer) {
      updatedScoredDecisions.push(decision);
      continue;
    }

    const queueItem = queueById.get(decisionId);
    const isDeleteAction =
      deleteActionIds.has(decisionId) ||
      queueItem?.topicSlug === "file-deletion-approval";

    if (!isDeleteAction) {
      const modelId =
        typeof decision.evaluatedByModelId === "string" &&
        decision.evaluatedByModelId.trim().length > 0
          ? decision.evaluatedByModelId.trim()
          : DEFAULT_ARABIC_PRIMARY_MODEL;

      const coutKeys =
        Array.isArray(decision.predictionSetOut) &&
        decision.predictionSetOut.length > 0
          ? decision.predictionSetOut
          : Array.isArray(queueItem?.primaryOptionKeys) &&
              queueItem.primaryOptionKeys.length > 0
            ? queueItem.primaryOptionKeys
            : Array.isArray(queueItem?.candidateBadgeOptionKeys) &&
                queueItem.candidateBadgeOptionKeys.length > 0
              ? queueItem.candidateBadgeOptionKeys
              : null;
      const isCollapsedPick =
        Array.isArray(queueItem?.collapsedOptionKeys) &&
        queueItem.collapsedOptionKeys.includes(answer.selectedOptionKey);
      const isOutsideCout =
        isCollapsedPick ||
        (coutKeys !== null &&
          coutKeys.length > 0 &&
          !coutKeys.includes(answer.selectedOptionKey));

      calibrationStore.recordAuxiliaryTelemetry({
        modelId,
        kind: "HITL_RESOLUTION",
        isOutsideCout,
        timestampMs: nowMs,
      });

      const explicitOverrideReason =
        explicitOverrideReasonByQuestionId.get(decisionId);

      if (isOutsideCout) {
        await calibrationStore.recordDriftObservation({
          modelId,
          userId: ctx.userId,
          decisionId,
          eventKind: "COUT_COVERAGE_MISS",
          isError: true,
          timestampMs: nowMs,
        });
      } else if (answer.overrideReason === "MODEL_ASSESSMENT_ERROR") {
        await calibrationStore.recordDriftObservation({
          modelId,
          userId: ctx.userId,
          decisionId,
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
          timestampMs: nowMs,
        });
      } else if (
        explicitOverrideReason !== "REQUIREMENT_PIVOT" &&
        explicitOverrideReason !== "DELETE_FILE"
      ) {
        await calibrationStore.recordDriftObservation({
          modelId,
          userId: ctx.userId,
          decisionId,
          eventKind: "CLEAN_IN_COUT_HITL",
          isError: false,
          timestampMs: nowMs,
        });
      }
    }

    const vetoedByNogoodId = (
      decision as ScoredDecisionCandidate & { vetoedByNogoodId?: string }
    ).vetoedByNogoodId;
    const matchingActiveNogoods = workingNogoods.filter(
      (ng) =>
        ng.status === "ACTIVE" &&
        (ng.nogoodId === vetoedByNogoodId ||
          ng.conflictingAssignments.some(
            (p) =>
              p.decisionId === decisionId &&
              p.optionKey === answer.selectedOptionKey,
          )),
    );
    const isBridgeResolution =
      Boolean(vetoedByNogoodId) &&
      /\b(bridge|adapter|facade|cqrs)\b/i.test(
        `${answer.selectedOptionKey} ${answer.customNotes ?? ""}`,
      );

    for (const ng of matchingActiveNogoods) {
      const selectedConflictingOption = ng.conflictingAssignments.some(
        (p) =>
          p.decisionId === decisionId &&
          p.optionKey === answer.selectedOptionKey,
      );
      if (isBridgeResolution && !selectedConflictingOption) {
        stageNogoodResolution(ng, "RESOLVED_BY_BRIDGE", decisionId);
      } else if (selectedConflictingOption || ng.nogoodId === vetoedByNogoodId) {
        stageNogoodResolution(
          ng,
          isBridgeResolution ? "RESOLVED_BY_BRIDGE" : "OVERRIDDEN_BY_HITL",
          isBridgeResolution ? decisionId : undefined,
        );
      }
    }

    const baseRationale =
      typeof decision.selectionRationale === "string"
        ? decision.selectionRationale
        : "";
    const updatedRationale = redactVaultPlaintextsForState(
      answer.customNotes
        ? baseRationale
          ? `${baseRationale} (User note: ${answer.customNotes})`
          : answer.customNotes
        : baseRationale || "Explicitly selected by user during HITL clarification.",
    );

    updatedScoredDecisions.push({
      ...decision,
      status: "APPROVED_DIRECT",
      provenance: "USER_EXPLICIT_HITL",
      selectedOptionKey: answer.selectedOptionKey,
      selectionRationale: updatedRationale,
    });
  }

  // Handle Anti-Domino ESCALATE_TO_HITL resumptions (`antidomino_<priorId>`)
  let updatedMasterLedger: Record<string, ATMSDecisionNode> = {
    ...(state.master_ledger ?? {}),
  };
  let masterLedgerChanged = false;

  // Handle Wave-4 load-bearing pre-commit HITL resumptions (questionId matching STALE master_ledger node)
  const scoredDecisionIds = new Set(
    (state.scored_decisions ?? [])
      .map((d) => (typeof d.decisionId === "string" ? d.decisionId : ""))
      .filter(Boolean),
  );
  let updatedDeferredStaleIds = [...(state.deferredStaleDecisionIds ?? [])];
  let deferredStaleIdsChanged = false;

  for (const answer of parsedAnswers) {
    if (
      scoredDecisionIds.has(answer.questionId) ||
      answer.questionId.startsWith("antidomino_") ||
      answer.questionId.startsWith("cycle_") ||
      deleteActionIds.has(answer.questionId)
    ) {
      continue;
    }

    const ledgerNode = updatedMasterLedger[answer.questionId];
    if (!ledgerNode) {
      continue;
    }

    if (answer.selectedOptionKey === "defer_and_reassess") {
      if (!updatedDeferredStaleIds.includes(ledgerNode.decisionId)) {
        updatedDeferredStaleIds.push(ledgerNode.decisionId);
        deferredStaleIdsChanged = true;
      }
      continue;
    }

    const wave4Rationale = redactVaultPlaintextsForState(
      answer.customNotes
        ? `Wave-4 pre-commit HITL resolution (User note: ${answer.customNotes})`
        : "Explicitly selected by user during Wave-4 pre-commit HITL clarification.",
    );

    const maybeEvaluatedAlts = (
      ledgerNode as ATMSDecisionNode & {
        evaluatedAlternatives?: ScoredDecisionCandidate["evaluatedAlternatives"];
      }
    ).evaluatedAlternatives;

    updatedScoredDecisions.push({
      decisionId: ledgerNode.decisionId,
      topicSlug: ledgerNode.topicSlug,
      questionPrompt: ledgerNode.questionPrompt,
      conceptTags: ledgerNode.conceptTags,
      status: "APPROVED_DIRECT",
      provenance: "USER_EXPLICIT_HITL",
      selectedOptionKey: answer.selectedOptionKey,
      selectionRationale: wave4Rationale,
      impactTier: ledgerNode.impactTier,
      isLoadBearing: ledgerNode.isLoadBearing,
      affectedSections: ledgerNode.affectedSections,
      dependsOnDecisionIds: ledgerNode.dependsOn,
      ...(Array.isArray(maybeEvaluatedAlts)
        ? { evaluatedAlternatives: maybeEvaluatedAlts }
        : {}),
    });

    if (updatedDeferredStaleIds.includes(ledgerNode.decisionId)) {
      updatedDeferredStaleIds = updatedDeferredStaleIds.filter(
        (id) => id !== ledgerNode.decisionId,
      );
      deferredStaleIdsChanged = true;
    }
  }
  const updatedInvalidationMap: Record<string, SectionTarget[]> = {
    ...(state.invalidation_map ?? {}),
  };
  let invalidationMapChanged = false;
  const updatedGoverningConstraints: ATMSDecisionNode[] = [
    ...(state.governing_constraints ?? []),
  ];
  let governingConstraintsChanged = false;
  const updatedAssumptions: Array<
    Omit<AssumptionItem, "constrainedByPrior" | "reopenedFromDecisionId"> & {
      candidateDecisionIds?: readonly string[];
      constrainedByPrior?: boolean;
      reopenedFromDecisionId?: string;
    }
  > = (state.assumptions ?? []).map((a) => ({ ...a }));
  let assumptionsChanged = false;

  for (const answer of parsedAnswers) {
    if (!answer.questionId.startsWith("antidomino_")) {
      continue;
    }
    const priorId = answer.questionId.slice("antidomino_".length);
    if (!priorId) {
      continue;
    }

    const queueItem = queueById.get(answer.questionId);
    const conflictingIds = new Set(queueItem?.conflictingAssumptionIds ?? []);

    const matchingAssumptions = updatedAssumptions.filter((a) => {
      const candidateIds = a.candidateDecisionIds;
      return (
        conflictingIds.has(a.assumptionId) ||
        (Array.isArray(candidateIds) && candidateIds.includes(priorId)) ||
        a.dependsOn?.includes(priorId)
      );
    });

    if (answer.selectedOptionKey === "confirm_override") {
      for (const assumption of matchingAssumptions) {
        assumption.reopenedFromDecisionId = priorId;
        assumptionsChanged = true;
      }

      if (answer.overrideReason === "MODEL_ASSESSMENT_ERROR") {
        const priorModelId =
          updatedMasterLedger[priorId]?.evaluatedByModelId?.trim() ||
          DEFAULT_ARABIC_PRIMARY_MODEL;
        await calibrationStore.recordDriftObservation({
          modelId: priorModelId,
          userId: ctx.userId,
          decisionId: priorId,
          eventKind: "MODEL_ASSESSMENT_ERROR",
          isError: true,
          timestampMs: nowMs,
        });
      }

      const activeNogoodsForPrior = workingNogoods.filter(
        (ng) =>
          ng.status === "ACTIVE" &&
          ng.conflictingAssignments.some((p) => p.decisionId === priorId),
      );
      for (const ng of activeNogoodsForPrior) {
        stageNogoodResolution(ng, "OVERRIDDEN_BY_HITL");
      }

      const overrideInputs: LinkedAssumptionInput[] =
        matchingAssumptions.length > 0
          ? matchingAssumptions.map((a) => ({
              assumption: {
                assumptionId: a.assumptionId,
                statement: redactVaultPlaintextsForState(a.statement),
                conceptTags: [...a.conceptTags],
                affectedSections: [...a.affectedSections],
                dependsOn: [...a.dependsOn],
              },
              relations: [
                {
                  targetDecisionId: priorId,
                  relationType: "REOPENS_OR_OVERRIDES",
                },
              ],
            }))
          : [
              {
                assumption: {
                  assumptionId: `override_${priorId}`,
                  statement: redactVaultPlaintextsForState(
                    `User confirmed override of ${priorId}`,
                  ),
                  conceptTags: [],
                  affectedSections: [],
                  dependsOn: [],
                },
                relations: [
                  {
                    targetDecisionId: priorId,
                    relationType: "REOPENS_OR_OVERRIDES",
                  },
                ],
              },
            ];

      const overrideInvalidation = computeMinimalSectionInvalidationMap(
        [priorId],
        updatedMasterLedger,
      );
      for (const [decId, sections] of Object.entries(overrideInvalidation)) {
        updatedInvalidationMap[decId] = sections;
        invalidationMapChanged = true;
      }

      const cascade = resolveATMSCascadeBFS(
        overrideInputs,
        updatedMasterLedger,
        state.ledger_edges ?? [],
      );
      updatedMasterLedger = cascade.updatedLedger;
      masterLedgerChanged = true;
    } else if (answer.selectedOptionKey === "preserve_prior") {
      const priorNode = updatedMasterLedger[priorId];
      if (priorNode) {
        const updatedPriorNode: ATMSDecisionNode = {
          ...priorNode,
          confirmationCount: (priorNode.confirmationCount ?? 0) + 1,
        };
        updatedMasterLedger[priorId] = updatedPriorNode;
        masterLedgerChanged = true;

        const existingIdx = updatedGoverningConstraints.findIndex(
          (n) => n.decisionId === priorId,
        );
        if (existingIdx === -1) {
          updatedGoverningConstraints.push(updatedPriorNode);
          governingConstraintsChanged = true;
        } else {
          updatedGoverningConstraints[existingIdx] = updatedPriorNode;
          governingConstraintsChanged = true;
        }
      }

      for (const assumption of matchingAssumptions) {
        assumption.constrainedByPrior = true;
        assumptionsChanged = true;
      }
    }
  }

  // Handle Pre-Commit Cycle-Guard HITL resumptions (`cycle_<sourceId>_<targetId>`)
  const updatedLedgerEdges: DirectedDecisionEdge[] = [
    ...(state.ledger_edges ?? []),
  ];
  let ledgerEdgesChanged = false;

  for (const answer of parsedAnswers) {
    if (!answer.questionId.startsWith("cycle_")) {
      continue;
    }
    const queueItem = queueById.get(answer.questionId);
    const sourceId = queueItem?.conflictingAssumptionIds?.[0];
    if (!sourceId) {
      continue;
    }
    const prefix = `cycle_${sourceId}_`;
    const targetId = answer.questionId.startsWith(prefix)
      ? answer.questionId.slice(prefix.length)
      : "";
    if (!targetId) {
      continue;
    }

    if (answer.selectedOptionKey === "break_cycle_soft_alignment") {
      const edgeId = `${sourceId}->${targetId}:DEPENDS_ON`;
      if (!updatedLedgerEdges.some((edge) => edge.edgeId === edgeId)) {
        updatedLedgerEdges.push({
          edgeId,
          sourceDecisionId: sourceId,
          targetDecisionId: targetId,
          relation: "DEPENDS_ON",
          edgeStrength: "SOFT_ALIGNMENT",
          source: "CYCLE_GUARD_DOWNGRADE",
          cycleGuardDowngraded: true,
          confidence: 1,
          justification: redactVaultPlaintextsForState(
            answer.customNotes
              ? `User broke cycle via soft alignment: ${answer.customNotes}`
              : "User broke pre-commit cycle guard via soft alignment.",
          ),
          createdAt: nowIso,
        });
        ledgerEdgesChanged = true;
      }
    } else if (answer.selectedOptionKey === "override_prior_cycle_target") {
      const matchingCycleAssumptions = updatedAssumptions.filter(
        (a) =>
          a.assumptionId === sourceId ||
          (Array.isArray(a.candidateDecisionIds) &&
            a.candidateDecisionIds.includes(targetId)) ||
          a.dependsOn?.includes(targetId),
      );
      for (const assumption of matchingCycleAssumptions) {
        assumption.reopenedFromDecisionId = targetId;
        assumptionsChanged = true;
      }

      const overrideInputs: LinkedAssumptionInput[] =
        matchingCycleAssumptions.length > 0
          ? matchingCycleAssumptions.map((a) => ({
              assumption: {
                assumptionId: a.assumptionId,
                statement: redactVaultPlaintextsForState(a.statement),
                conceptTags: [...a.conceptTags],
                affectedSections: [...a.affectedSections],
                dependsOn: [...a.dependsOn],
              },
              relations: [
                {
                  targetDecisionId: targetId,
                  relationType: "REOPENS_OR_OVERRIDES",
                },
              ],
            }))
          : [
              {
                assumption: {
                  assumptionId: sourceId,
                  statement: redactVaultPlaintextsForState(
                    `User confirmed cycle override of ${targetId}`,
                  ),
                  conceptTags: [],
                  affectedSections: [],
                  dependsOn: [],
                },
                relations: [
                  {
                    targetDecisionId: targetId,
                    relationType: "REOPENS_OR_OVERRIDES",
                  },
                ],
              },
            ];

      const overrideInvalidation = computeMinimalSectionInvalidationMap(
        [targetId],
        updatedMasterLedger,
      );
      for (const [decId, sections] of Object.entries(overrideInvalidation)) {
        updatedInvalidationMap[decId] = sections;
        invalidationMapChanged = true;
      }

      const cascade = resolveATMSCascadeBFS(
        overrideInputs,
        updatedMasterLedger,
        updatedLedgerEdges,
      );
      updatedMasterLedger = cascade.updatedLedger;
      masterLedgerChanged = true;
    }
  }

  const updatedPendingFileActions: PendingFileLifecycleAction[] = (
    state.pending_file_actions ?? []
  ).map((action) => {
    const answer =
      answerById.get(action.actionId) ??
      (action.fileId ? answerById.get(`delete:${action.fileId}`) : undefined);
    if (!answer) {
      return action;
    }

    const keyLower = answer.selectedOptionKey.trim().toLowerCase();
    if (APPROVAL_OPTION_KEYS.has(keyLower)) {
      return { ...action, approved: true };
    }
    if (REJECTION_OPTION_KEYS.has(keyLower)) {
      return { ...action, approved: false };
    }
    return action;
  });

  const resumeMessage: AgentConversationMessage = {
    id: `hitl-resume-${ctx.turnId}-${Date.now()}`,
    role: "system",
    content: `User clarification submitted for ${parsedAnswers.length} item(s).`,
    createdAt: new Date().toISOString(),
  };

  const stateDelta: AgentGraphStateDelta = {
    scored_decisions: updatedScoredDecisions,
    unresolved_ledger: [],
    pending_file_actions: updatedPendingFileActions,
    question_queue: null,
    clarification_answers: null,
    messages: [resumeMessage],
    ...(masterLedgerChanged
      ? { master_ledger: updatedMasterLedger, replaceMasterLedger: true }
      : {}),
    ...(invalidationMapChanged ? { invalidation_map: updatedInvalidationMap } : {}),
    ...(governingConstraintsChanged
      ? { governing_constraints: updatedGoverningConstraints }
      : {}),
    ...(assumptionsChanged ? { assumptions: updatedAssumptions } : {}),
    ...(nogoodsChanged
      ? {
          nogoods: workingNogoods,
          pending_nogood_mutations: pendingNogoodMutations,
        }
      : {}),
    ...(deferredStaleIdsChanged
      ? { deferredStaleDecisionIds: updatedDeferredStaleIds }
      : {}),
    ...(ledgerEdgesChanged ? { ledger_edges: updatedLedgerEdges } : {}),
  };

  return {
    status: "COMPLETED",
    stateDelta,
  };
};
