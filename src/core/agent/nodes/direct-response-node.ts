/**
 * Node 9: Direct Conversational & Query Response (`direct_response_node`)
 *
 * Native Graph Engine terminal streaming node (`ADR-009`, `SRS-01` §2.3).
 *
 * Invoked when `classified_intent` is `CHAT_ONLY`, `WORKSPACE_READ_SEARCH`,
 * `DECISION_LEDGER_QUERY`, or when `G-06` finds no pending Markdown mutations.
 *
 * Responsibilities:
 * 1. Builds grounded context from `state.search_report.evidenceItems` (resolving
 *    `vault_ref://` pointers just-in-time in RAM), `state.master_ledger`, and `state.messages`.
 * 2. Streams the response via `executeStreamingGeneration` (`ctx.selectedSystem2ModelId`),
 *    emitting incremental SSE `update` events via `ctx.emitSseEvent(...)`.
 * 3. Appends the finalized assistant `AgentConversationMessage` to `stateDelta.messages`.
 */

import type {
  AgentGraphNodeFn,
  AgentRuntimeContext,
  NodeExecutionResult,
  NodeTokenUsage,
} from "@/core/agent/engine/runner";
import type {
  AgentConversationMessage,
  AgentGraphState,
} from "@/core/agent/state";
import { isDecisionNodeActive } from "@/core/agent/atms/dag";
import { executeStreamingGeneration } from "@/lib/ai/client";
import { getApiKeys } from "@/lib/ai/key-rotation";
import { withMeteredNodeGate } from "@/lib/metering/node-gate";
import {
  redactVaultPlaintextsForState,
  resolveVaultRefJustInTime,
} from "@/lib/vault/ephemeral-memory-map";

/**
 * Resolves `vault_ref://` pointers safely in RAM without throwing if an offline
 * fallback test lacks an active ephemeral vault scope.
 */
function safeResolveVaultText(text: string): string {
  if (!text) return "";
  try {
    return resolveVaultRefJustInTime(text);
  } catch {
    return text;
  }
}

/**
 * Extracts text delta from a `fullStream` part, throwing fail-closed on `part.type === "error"`.
 */
function extractFullStreamPartText(part: unknown): string {
  if (typeof part === "string") {
    return part;
  }
  if (!part || typeof part !== "object") {
    return "";
  }

  const typed = part as {
    type?: unknown;
    error?: unknown;
    text?: unknown;
    textDelta?: unknown;
    delta?: unknown;
  };

  if (typed.type === "error") {
    throw typed.error instanceof Error
      ? typed.error
      : new Error(
          typeof typed.error === "string"
            ? typed.error
            : "Streaming generation failed.",
        );
  }

  if (typed.type === "text-delta" || typed.type === undefined) {
    if (typeof typed.textDelta === "string") return typed.textDelta;
    if (typeof typed.text === "string") return typed.text;
    if (typeof typed.delta === "string") return typed.delta;
  }

  return "";
}

/**
 * Formats `state.deferredStaleDecisionIds` with `topicSlug` and affected
 * `(fileId, headingSlug)` targets from `state.master_ledger` (falling back to `id`).
 */
function formatDeferredStaleAdvisoryEntries(state: Readonly<AgentGraphState>): string[] {
  const deferredIds = state.deferredStaleDecisionIds ?? [];
  const ledger = state.master_ledger ?? {};
  const entries: string[] = [];
  for (const id of deferredIds) {
    const node = ledger[id];
    if (node && node.lifecycleStatus !== "STALE") {
      continue;
    }
    if (!node) {
      entries.push(id);
      continue;
    }
    const targets = (node.affectedSections ?? [])
      .map((s) => `${s.fileId}#${s.headingSlug}`)
      .filter((t) => t.length > 1);
    const targetSuffix = targets.length > 0 ? ` [${targets.join(", ")}]` : "";
    entries.push(`${id} (${node.topicSlug})${targetSuffix}`);
  }
  return entries;
}

/**
 * Formats grounded workspace evidence, active (`IN`) ATMS decision ledger state,
 * `CONSTRAINED_BY_PRIOR` explanations, non-blocking deferred stale advisories, and recent
 * conversation history into the LLM prompt for `direct_response_node`.
 */
function buildGroundedPrompt(state: Readonly<AgentGraphState>): string {
  const userPrompt = safeResolveVaultText(state.user_request?.prompt ?? "");

  const evidenceBlocks = (state.search_report?.evidenceItems ?? [])
    .slice(0, 15)
    .map((item, idx) => {
      const resolvedExcerpt = safeResolveVaultText(
        item.vaultRef ?? item.textExcerpt,
      );
      const breadcrumb = item.breadcrumb.join(" > ");
      return `[Evidence ${idx + 1}] ${item.fileId}#${item.headingSlug} (${breadcrumb})\n${resolvedExcerpt}`;
    });

  const activeLedgerNodes = Object.values(state.master_ledger ?? {}).filter((node) =>
    isDecisionNodeActive(node),
  );
  const ledgerEntries = activeLedgerNodes
    .slice(0, 20)
    .map(
      (node) =>
        `- ${node.decisionId} [${node.impactTier}/${node.status}]: ${node.topicSlug} -> ${node.selectedOptionKey} (${safeResolveVaultText(node.selectionRationale)})`,
    );

  const constrainedAssumptions = (state.assumptions ?? []).filter(
    (a) => a.constrainedByPrior === true,
  );
  const activeGoverningConstraints = (state.governing_constraints ?? []).filter((node) =>
    isDecisionNodeActive(node),
  );
  const constrainedBlocks: string[] = [];
  for (const assumption of constrainedAssumptions.slice(0, 10)) {
    const deps =
      assumption.dependsOn.length > 0
        ? ` (governed by: ${assumption.dependsOn.join(", ")})`
        : "";
    constrainedBlocks.push(
      `- [CONSTRAINED_BY_PRIOR] ${assumption.assumptionId}: ${safeResolveVaultText(assumption.statement)}${deps}`,
    );
  }
  for (const constraint of activeGoverningConstraints.slice(0, 10)) {
    constrainedBlocks.push(
      `- [GOVERNING_CONSTRAINT] ${constraint.decisionId} (${constraint.topicSlug}): ${constraint.selectedOptionKey} (${safeResolveVaultText(constraint.selectionRationale)})`,
    );
  }

  const deferredEntries = formatDeferredStaleAdvisoryEntries(state);
  const recentMessages = (state.messages ?? [])
    .slice(-8)
    .map((m) => `${m.role.toUpperCase()}: ${safeResolveVaultText(m.content)}`);

  const sections: string[] = [
    `Classified Intent: ${state.classified_intent ?? "CHAT_ONLY"}`,
    `User Prompt: ${userPrompt}`,
    "",
    recentMessages.length > 0
      ? `Recent Conversation:\n${recentMessages.join("\n")}`
      : "Recent Conversation: none",
    "",
    evidenceBlocks.length > 0
      ? `Workspace Evidence:\n${evidenceBlocks.join("\n\n")}`
      : "Workspace Evidence: none",
    "",
    ledgerEntries.length > 0
      ? `ATMS Decision Ledger (${activeLedgerNodes.length} active IN):\n${ledgerEntries.join("\n")}`
      : "ATMS Decision Ledger: empty",
  ];

  if (constrainedBlocks.length > 0) {
    sections.push("", `Constrained By Prior Decisions:\n${constrainedBlocks.join("\n")}`);
  }

  if (deferredEntries.length > 0) {
    sections.push(
      "",
      `Non-Blocking Advisory (Deferred Stale Decisions): The following decisions exceeded revalidation wave depth and remain deferred for follow-up review: ${deferredEntries.join("; ")}`,
    );
  }

  return sections.join("\n");
}

/**
 * Builds a deterministic fallback response when API keys are absent in `NODE_ENV === "test"`.
 */
function buildOfflineFallbackResponse(state: Readonly<AgentGraphState>): string {
  const evidenceCount = state.search_report?.evidenceItems?.length ?? 0;
  const ledgerCount = Object.values(state.master_ledger ?? {}).filter((node) =>
    isDecisionNodeActive(node),
  ).length;
  const summary = state.search_report?.summary?.trim();
  const deferredEntries = formatDeferredStaleAdvisoryEntries(state);
  const advisory =
    deferredEntries.length > 0
      ? ` Deferred stale decisions advisory: ${deferredEntries.join("; ")}.`
      : "";

  if (summary && evidenceCount > 0) {
    return `${summary} (Active ATMS decisions: ${ledgerCount}.)${advisory}`;
  }

  if (ledgerCount > 0) {
    return `Reviewed ${ledgerCount} active architectural decision(s) in the ATMS Decision Ledger.${advisory}`;
  }

  return `Ready to assist with your workspace documentation and architectural decisions.${advisory}`;
}

/**
 * Unwrapped implementation of `directResponseNode` (Node 9: `direct_response_node`).
 */
export const rawDirectResponseNode: AgentGraphNodeFn = async (
  state: Readonly<AgentGraphState>,
  ctx: AgentRuntimeContext,
): Promise<NodeExecutionResult> => {
  const assistantMessageId = `assistant_${ctx.turnId || Date.now()}`;
  const createdAt = new Date().toISOString();
  const hasApiKeys =
    getApiKeys().length > 0 || Boolean(process.env.GEMINI_API_KEY);
  const isTestEnv = process.env.NODE_ENV === "test";

  if (!hasApiKeys && !isTestEnv) {
    throw new Error("No AI API keys configured for direct response generation.");
  }

  let finalContent = "";
  let emittedChunk = false;
  let usage: NodeTokenUsage = { inputTokens: 0, outputTokens: 0 };

  if (hasApiKeys) {
    const prompt = buildGroundedPrompt(state);
    const streamResult = await executeStreamingGeneration({
      modelId: ctx.selectedSystem2ModelId,
      abortSignal: ctx.abortSignal,
      system: [
        "You are Elixent, an expert engineering documentation and architecture assistant.",
        "Answer the user's question accurately using only the provided workspace evidence and active (IN) ATMS Decision Ledger.",
        "Cite exact file IDs, heading slugs, and decision IDs when referencing workspace facts.",
        "Be concise, direct, and technically precise.",
      ].join("\n"),
      prompt,
    });

    const emitChunk = (chunk: string): void => {
      if (!chunk) return;
      emittedChunk = true;
      finalContent += chunk;

      const streamingMessage: AgentConversationMessage = {
        id: assistantMessageId,
        role: "assistant",
        content: redactVaultPlaintextsForState(finalContent),
        createdAt,
      };

      ctx.emitSseEvent({
        type: "update",
        nodeId: "direct_response_node",
        stepIndex: (ctx as { currentStepIndex?: number }).currentStepIndex ?? 0,
        stateDelta: {
          messages: [streamingMessage],
        },
      });
    };

    if (streamResult.fullStream) {
      for await (const part of streamResult.fullStream) {
        emitChunk(extractFullStreamPartText(part));
      }
    } else if (streamResult.textStream) {
      for await (const chunk of streamResult.textStream) {
        emitChunk(chunk);
      }
    }

    const resolvedUsage = streamResult.usage ? await streamResult.usage : undefined;
    usage = {
      inputTokens: resolvedUsage?.inputTokens ?? 0,
      outputTokens: resolvedUsage?.outputTokens ?? 0,
      ...(typeof resolvedUsage?.cachedInputTokens === "number"
        ? { cachedInputTokens: resolvedUsage.cachedInputTokens }
        : {}),
      ...(typeof resolvedUsage?.reasoningTokens === "number"
        ? { reasoningTokens: resolvedUsage.reasoningTokens }
        : {}),
      ...(streamResult.executedModelId
        ? { executedModelId: streamResult.executedModelId }
        : {}),
    };

    if (!finalContent.trim()) {
      if (isTestEnv) {
        finalContent = buildOfflineFallbackResponse(state);
      } else {
        throw new Error("Direct response stream completed without text output.");
      }
    }
  } else {
    finalContent = buildOfflineFallbackResponse(state);
  }

  const finalMessage: AgentConversationMessage = {
    id: assistantMessageId,
    role: "assistant",
    content: redactVaultPlaintextsForState(finalContent),
    createdAt,
  };

  if (!emittedChunk) {
    ctx.emitSseEvent({
      type: "update",
      nodeId: "direct_response_node",
      stepIndex: (ctx as { currentStepIndex?: number }).currentStepIndex ?? 0,
      stateDelta: {
        messages: [finalMessage],
      },
    });
  }

  return {
    status: "COMPLETED",
    stateDelta: {
      messages: [finalMessage],
    },
    usage,
  };
};

/**
 * Metered Node 9 (`direct_response_node`) wrapped with `withMeteredNodeGate`.
 */
export const directResponseNode: AgentGraphNodeFn = withMeteredNodeGate(
  "direct_response_node",
  "system2",
  rawDirectResponseNode,
  { isSystem2Node: true },
);
