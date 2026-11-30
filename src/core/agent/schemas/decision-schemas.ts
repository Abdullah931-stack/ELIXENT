/**
 * Universal Decision & Agent State Zod Schemas
 *
 * Implements isomorphic, client-safe Zod v4 schemas and dynamic schema factories
 * governing architectural decisions, conformal prediction sets, ATMS dependency linking,
 * and human-in-the-loop clarification workflows.
 *
 * Architectural Invariants:
 * 1. Pure Isomorphic & Client-Safe: Zero imports of database, Redis, or Node-only modules.
 * 2. Closed-World Dynamic Tag Validation: Uses `createConceptTagEnum` to enforce that LLMs
 *    can only emit active, authorized concept tags from the project taxonomy.
 * 3. Zod v4 Compatibility: Built and typed against Zod v4.
 */

import { z } from "zod";
import {
  CONCEPT_TAG_FORMAT_REGEX,
  DEFAULT_CONCEPT_TAGS,
  EmptyProjectTaxonomyError,
  resolveProjectConceptTags,
} from "../taxonomy/predefined-tags";

// ---------------------------------------------------------------------------
// 1. Concept Tag Format & Mutation Schemas
// ---------------------------------------------------------------------------

export const ConceptTagFormatSchema = z
  .string()
  .regex(
    CONCEPT_TAG_FORMAT_REGEX,
    "Concept tag must start with lowercase letter and contain only lowercase letters, numbers, and underscores (2-64 chars)"
  );
export type ConceptTagFormat = z.infer<typeof ConceptTagFormatSchema>;

export const ProjectTagMutationSchema = z.object({
  addTags: z.array(ConceptTagFormatSchema).default([]),
  removeTags: z.array(ConceptTagFormatSchema).default([]),
  rationale: z.string().max(300).optional(),
});
export type ProjectTagMutation = z.infer<typeof ProjectTagMutationSchema>;

// ---------------------------------------------------------------------------
// 2. Static Structural & Component Schemas
// ---------------------------------------------------------------------------

export const SectionTargetSchema = z.object({
  fileId: z.string().min(1),
  headingSlug: z.string().min(1),
});
export type SectionTarget = z.infer<typeof SectionTargetSchema>;

export const NeutralOptionSchema = z.object({
  optionKey: z.string().regex(/^[a-z0-9_]+$/),
  neutralSummary: z.string().min(5).max(220),
  technicalConstraints: z.array(z.string().max(160)).min(1).max(4),
});
export type NeutralDecisionOptionInput = z.infer<typeof NeutralOptionSchema>;

export const CanonicalOptionSchema = z.object({
  optionKey: z.string().regex(/^[a-z0-9_]+$/),
  neutralSummary: z.string().max(220),
  rationaleAndPremises: z.string().max(400).optional(),
  technicalConstraints: z.array(z.string().max(160)).max(4).optional(),
});
export type CanonicalOption = z.infer<typeof CanonicalOptionSchema>;

export const EvaluatedAlternativeSchema = z.object({
  optionKey: z.string(),
  neutralSummary: z.string(),
  rationaleAndPremises: z.string().optional(),
  technicalConstraints: z.array(z.string()).optional(),
  normalizedProbability: z.number().min(0).max(1).optional(),
});
export type EvaluatedAlternative = z.infer<typeof EvaluatedAlternativeSchema>;

export const SearchEvidenceKindEnum = z.enum([
  "section_body",
  "lexical_match",
  "heading_stub",
]);
export type SearchEvidenceKind = z.infer<typeof SearchEvidenceKindEnum>;

export const SearchEvidenceItemSchema = z.object({
  fileId: z.string().min(1),
  headingSlug: z.string().min(1),
  breadcrumb: z.array(z.string()),
  textExcerpt: z.string(),
  vaultRef: z.string().optional(),
  ownBodyHash: z.string().optional(),
  evidenceKind: SearchEvidenceKindEnum.optional(),
});
export type SearchEvidenceItem = z.infer<typeof SearchEvidenceItemSchema>;

export const SearchReportSchema = z.object({
  evidenceItems: z.array(SearchEvidenceItemSchema),
  inspectedPaths: z.array(z.string()),
  summary: z.string(),
});
export type SearchReport = z.infer<typeof SearchReportSchema>;

export const RelationalLinkTypeEnum = z.enum([
  "INDEPENDENT",
  "DEPENDS_ON",
  "REOPENS_OR_OVERRIDES",
  "REFINES",
]);
export type RelationalLinkType = z.infer<typeof RelationalLinkTypeEnum>;

export const RelationalLinkPairInputSchema = z.object({
  assumptionId: z.string(),
  candidateDecisionId: z.string(),
  assumptionStatement: z.string(),
  candidatePrompt: z.string(),
  candidateSelectedOption: z.string(),
  candidateSelectionRationale: z.string().max(300).optional(),
  candidateEvaluatedAlternatives: z.array(EvaluatedAlternativeSchema).optional(),
  candidateAffectedSections: z.array(SectionTargetSchema).optional(),
  sharedConceptTags: z.array(z.string()).default([]),
});
export type RelationalLinkPairInput = z.infer<typeof RelationalLinkPairInputSchema>;

export const RelationalAdjudicationItemSchema = z.object({
  assumptionId: z.string(),
  targetDecisionId: z.string(),
  relationType: RelationalLinkTypeEnum,
  confidence: z.number().min(0).max(1),
  justification: z.string().max(300),
  edgeStrength: z.enum(["HARD_PREREQUISITE", "SOFT_ALIGNMENT"]).optional(),
  is_explicit_user_override_request: z.boolean().optional(),
});
export type RelationalAdjudicationItem = z.infer<typeof RelationalAdjudicationItemSchema>;

export const RelationalAdjudicationBatchSchema = z.object({
  relations: z.array(RelationalAdjudicationItemSchema),
});
export type RelationalAdjudicationBatch = z.infer<typeof RelationalAdjudicationBatchSchema>;

export const OverrideReasonEnum = z.enum([
  "MODEL_ASSESSMENT_ERROR",
  "REQUIREMENT_PIVOT",
]);
export type OverrideReason = z.infer<typeof OverrideReasonEnum>;

export const ClarificationQuestionItemSchema = z.object({
  questionId: z.string(),
  topicSlug: z.string(),
  questionPrompt: z.string(),
  options: z.array(CanonicalOptionSchema).min(2).max(4),
  contextExplanation: z.string().max(400).optional(),
  primaryOptionKeys: z.array(z.string()).min(2).max(4).optional(),
  collapsedOptionKeys: z.array(z.string()).max(2).optional(),
  candidateBadgeOptionKeys: z.array(z.string()).max(1).optional(),
  conflictingAssumptionIds: z.array(z.string()).optional(),
  isOverridePrompt: z.boolean().optional(),
});
export type ClarificationQuestionItem = z.infer<typeof ClarificationQuestionItemSchema>;

export const QuestionQueueSchema = z.object({
  questions: z.array(ClarificationQuestionItemSchema).min(1).max(12),
});
export type QuestionQueue = z.infer<typeof QuestionQueueSchema>;

export const ClarificationResponseSchema = z.object({
  answers: z.array(
    z.object({
      questionId: z.string(),
      selectedOptionKey: z.string(),
      customNotes: z.string().max(500).optional(),
      overrideReason: OverrideReasonEnum.optional().default("REQUIREMENT_PIVOT"),
    })
  ),
});
export type ClarificationResponse = z.infer<typeof ClarificationResponseSchema>;

export const NogoodParticipantSchema = z.object({
  decisionId: z.string().min(1),
  optionKey: z.string().min(1),
});
export type NogoodParticipantInput = z.infer<typeof NogoodParticipantSchema>;

export const ScopedSemanticNogoodStatusEnum = z.enum([
  "ACTIVE",
  "RESOLVED_BY_BRIDGE",
  "OVERRIDDEN_BY_HITL",
]);
export type ScopedSemanticNogoodStatus = z.infer<typeof ScopedSemanticNogoodStatusEnum>;

export const ScopedSemanticNogoodSourceEnum = z.enum([
  "USER_EXPLICIT_HITL",
  "VERIFIED_RELATIONAL_CONFLICT",
]);
export type ScopedSemanticNogoodSource = z.infer<typeof ScopedSemanticNogoodSourceEnum>;

export const ScopedSemanticNogoodSchema = z
  .object({
    nogoodId: z.string().min(1),
    conflictingAssignments: z
      .array(NogoodParticipantSchema)
      .min(2)
      .max(3)
      .refine(
        (arr) => new Set(arr.map((p) => p.decisionId)).size === arr.length,
        "conflictingAssignments must have distinct decisionIds"
      ),
    conflictPrinciple: z.string().min(1),
    conceptTags: z.array(z.string()).default([]),
    status: ScopedSemanticNogoodStatusEnum,
    resolvedByDecisionId: z.string().min(1).optional(),
    source: ScopedSemanticNogoodSourceEnum,
    confidence: z.number().min(0).max(1),
    rationale: z.string().min(1),
    createdAt: z.string().min(1),
    updatedAt: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.source === "VERIFIED_RELATIONAL_CONFLICT" && val.confidence < 0.9) {
      ctx.addIssue({
        code: "custom",
        path: ["confidence"],
        message: "VERIFIED_RELATIONAL_CONFLICT nogoods require confidence >= 0.90",
      });
    }
    if (
      val.status === "RESOLVED_BY_BRIDGE" &&
      (!val.resolvedByDecisionId || val.resolvedByDecisionId.trim().length === 0)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["resolvedByDecisionId"],
        message: "resolvedByDecisionId must be non-empty when status is RESOLVED_BY_BRIDGE",
      });
    }
  });
export type ScopedSemanticNogood = z.infer<typeof ScopedSemanticNogoodSchema>;
export type ScopedSemanticNogoodInput = z.input<typeof ScopedSemanticNogoodSchema>;

// ---------------------------------------------------------------------------
// 3. Dynamic Schema Factories
// ---------------------------------------------------------------------------

/**
 * Creates a dynamic Zod enum constrained strictly to the active concept tags.
 */
export function createConceptTagEnum(activeTags?: readonly string[]) {
  if (activeTags !== undefined) {
    const deduplicated = Array.from(new Set(activeTags));
    if (deduplicated.length === 0) {
      throw new EmptyProjectTaxonomyError();
    }
    return z.enum(deduplicated as [string, ...string[]]);
  }
  return z.enum(resolveProjectConceptTags());
}

/**
 * Creates a DecisionEvaluationItem schema bounded by the active concept tags.
 */
export function createDecisionEvaluationItemSchema(activeTags?: readonly string[]) {
  const TagEnum = createConceptTagEnum(activeTags);
  return z.object({
    decisionId: z.string(),
    topicSlug: z.string().regex(/^[a-z0-9_]+$/),
    questionPrompt: z.string(),
    conceptTags: z.array(TagEnum).min(1).max(6),
    options: z.array(CanonicalOptionSchema).min(3).max(4),
    priorDecisionContext: z
      .object({
        reopenedFromDecisionId: z.string().optional(),
        previousSelectedOptionKey: z.string().optional(),
        previousSelectionRationale: z.string().optional(),
        triggerForReevaluation: z.string().optional(),
      })
      .optional(),
    dependsOnDecisionIds: z.array(z.string()).default([]),
    affectedSections: z.array(SectionTargetSchema).default([]),
  });
}

/**
 * Creates a CanonicalDecisionBatch schema bounded by the active concept tags.
 */
export function createCanonicalDecisionBatchSchema(activeTags?: readonly string[]) {
  const itemSchema = createDecisionEvaluationItemSchema(activeTags);
  return z.object({
    items: z.array(itemSchema).min(1).max(12),
  });
}

export const AssumptionIntentTypeEnum = z.enum([
  "DIRECT_USER_INSTRUCTION",
  "INFERRED_COLLATERAL_ASSUMPTION",
]);
export type AssumptionIntentType = z.infer<typeof AssumptionIntentTypeEnum>;

/**
 * Creates an AssumptionItem schema bounded by the active concept tags.
 */
export function createAssumptionItemSchema(activeTags?: readonly string[]) {
  const TagEnum = createConceptTagEnum(activeTags);
  return z.object({
    assumptionId: z.string(),
    statement: z.string(),
    assumptionStatement: z.string().optional(),
    intentType: AssumptionIntentTypeEnum.default("INFERRED_COLLATERAL_ASSUMPTION"),
    conceptTags: z.array(TagEnum).min(1).max(6),
    affectedSections: z.array(SectionTargetSchema).default([]),
    dependsOn: z.array(z.string()).default([]),
  });
}

/**
 * Creates an AssumptionExtractionBatch schema bounded by the active concept tags.
 */
export function createAssumptionExtractionBatchSchema(activeTags?: readonly string[]) {
  const itemSchema = createAssumptionItemSchema(activeTags);
  return z.object({
    assumptions: z.array(itemSchema),
  });
}

// ---------------------------------------------------------------------------
// 4. Pre-instantiated Default Schemas
// ---------------------------------------------------------------------------

export const ConceptTagEnum = createConceptTagEnum(DEFAULT_CONCEPT_TAGS);
export type ConceptTagEnumType = z.infer<typeof ConceptTagEnum>;

export const DecisionEvaluationItemSchema =
  createDecisionEvaluationItemSchema(DEFAULT_CONCEPT_TAGS);
export type DecisionEvaluationItem = z.infer<typeof DecisionEvaluationItemSchema>;

export const CanonicalDecisionBatchSchema =
  createCanonicalDecisionBatchSchema(DEFAULT_CONCEPT_TAGS);
export type CanonicalDecisionBatch = z.infer<typeof CanonicalDecisionBatchSchema>;

export const AssumptionItemSchema =
  createAssumptionItemSchema(DEFAULT_CONCEPT_TAGS);
export type AssumptionItem = z.infer<typeof AssumptionItemSchema>;

export const AssumptionExtractionBatchSchema =
  createAssumptionExtractionBatchSchema(DEFAULT_CONCEPT_TAGS);
export type AssumptionExtractionBatch = z.infer<typeof AssumptionExtractionBatchSchema>;
