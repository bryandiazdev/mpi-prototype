import { z } from "zod";

/** Matches semantic intake pipeline taxonomy in `@/lib/semanticIntake`. */
export const semanticLineClassificationEnum = z.enum([
  "line_item_candidate",
  "material_instruction",
  "shipping_note",
  "uncertainty_note",
  "revision_note",
  "historical_reference",
  "metadata",
  "ignore",
]);

export type SemanticLineClassification = z.infer<
  typeof semanticLineClassificationEnum
>;

export const intakeSemanticLineSchema = z.object({
  id: z.string(),
  raw_line: z.string(),
  normalized_line: z.string(),
  classification: semanticLineClassificationEnum,
  classifier_confidence: z.number(),
  marine_lexicon_hits: z.array(z.string()),
  uncertainty_flags: z.array(z.string()),
  classifier_notes: z.array(z.string()),
  routed_to_matcher: z.boolean(),
  /** Narrative overlays (never promoted to SKU rows alone). */
  semantic_secondary_labels: z.array(z.string()),
});

export type IntakeSemanticLine = z.infer<typeof intakeSemanticLineSchema>;

export const catalogMatchTypeSchema = z.enum([
  "authoritative_match",
  "semantic_match",
  "revision_conflict",
  "catalog_missing",
  "material_conflict",
]);

export const catalogSourceLabelSchema = z.enum([
  "MPI workbook",
  "mock catalog",
  "customer-provided SKU",
  "historical traveler packet needed",
  "unmatched · manual review",
]);

export type CatalogSourceLabel = z.infer<typeof catalogSourceLabelSchema>;

export const confidenceVisualizationSchema = z.enum([
  "authoritative",
  "semantic",
  "unresolved",
]);

export const extractedOrderEntitiesSchema = z.object({
  /** Person name from `From:` / signature cues — not the company account name. */
  contact_display_name: z.string(),
  /** Customer account / yard / builder name. */
  organization: z.string(),
  contact_email: z.string(),
  /** Human-readable PO state for reviewers (draft JSON). */
  po_status_display: z.string(),
  /** Street ship-to OR explicit pending/missing wording (never marina narrative alone). */
  shipping_status_display: z.string(),
  billing_status_display: z.string(),
  hull_number: z.string(),
  boat_model_hint: z.string(),
  requested_ship_date: z.string(),
});

export const productionSafetyStatusSchema = z.object({
  mode: z.literal("draft_only"),
  human_review_required: z.boolean(),
  erp_sync_blocked: z.boolean(),
  catalog_confirmation_needed: z.boolean(),
  indicators: z.object({
    missing_po: z.boolean(),
    shipping_ambiguity: z.boolean(),
    material_ambiguity: z.boolean(),
  }),
  workbook_catalog_loaded: z.boolean(),
});

export type ProductionSafetyStatus = z.infer<
  typeof productionSafetyStatusSchema
>;

export const blockerGateStatusSchema = z.enum([
  "resolved",
  "active",
  "warning",
  "informational",
]);

export const severitySchema = z.enum(["low", "medium", "high"]);

export const erpHandoffBlockerSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: blockerGateStatusSchema,
  severity: severitySchema,
  explanation: z.string(),
  source_cue: z.string().optional(),
});

export const erpHandoffPanelSchema = z.object({
  erp_ready: z.enum(["NO", "REVIEW REQUIRED"]),
  production_handoff: z.enum(["BLOCKED", "PENDING HUMAN APPROVAL"]),
  reason_plain: z.string(),
  blockers: z.array(erpHandoffBlockerSchema),
});

export type ErpHandoffPanel = z.infer<typeof erpHandoffPanelSchema>;

export const reviewDeltaItemSchema = z.object({
  severity: severitySchema,
  message: z.string(),
  source_cue: z.string().optional(),
});

export const reviewDeltaGroupSchema = z.object({
  id: z.enum([
    "missing_information",
    "operational_blockers",
    "sku_catalog_review",
    "material_revision",
    "historical_dependencies",
  ]),
  title: z.string(),
  deltas: z.array(reviewDeltaItemSchema),
});

export type ReviewDeltaGroup = z.infer<typeof reviewDeltaGroupSchema>;

export const catalogReconciliationSummarySchema = z.object({
  authoritative_line_matches: z.number(),
  semantic_line_matches: z.number(),
  unresolved_manufacturing_ambiguities: z.number(),
  operational_blockers: z.array(z.string()),
});

export type ExtractedOrderEntities = z.infer<typeof extractedOrderEntitiesSchema>;
export type CatalogReconciliationSummary = z.infer<
  typeof catalogReconciliationSummarySchema
>;
export type CatalogMatchType = z.infer<typeof catalogMatchTypeSchema>;

/** Line item enriched for reviewers (optional extras beyond base JSON shape). */
export const lineItemAlternateSchema = z.object({
  part_number: z.string(),
  confidence: z.number(),
  reason: z.string(),
});

export const auditEntrySchema = z.object({
  at: z.string(),
  action: z.string(),
  detail: z.string().optional(),
});

export const extractedMaterialSchema = z.object({
  label: z.string(),
  value: z.string(),
});

export const lineItemSchema = z.object({
  raw_description: z.string(),
  matched_part_number: z.string(),
  quantity: z.number(),
  unit_price: z.number().nullable(),
  confidence: z.number(),
  needs_review: z.boolean(),
  review_reason: z.string(),
  alternate_matches: z.array(lineItemAlternateSchema).optional(),
  /** Mirrors matcher signal so reviewers know if Excel catalog contained the SKU. */
  found_in_reference_file: z.boolean().optional(),
  /** Trace back to staged semantic routing row (`intake_semantic_lines`). */
  semantic_trace_id: z.string().optional(),
  candidate_text_sent_to_matcher: z.string().optional(),
  semantic_uncertainty_flags: z.array(z.string()).optional(),
  semantic_classification_at_intake: semanticLineClassificationEnum.optional(),
  match_type: catalogMatchTypeSchema.optional(),
  confidence_visualization: confidenceVisualizationSchema.optional(),
  reviewer_recommendations: z.array(z.string()).optional(),
  canonical_catalog_title: z.string().optional(),
  /** Mock ERP list price surfaced when intake omits negotiated unit price */
  suggested_list_price: z.number().nullable().optional(),
  /** Deterministic reconcile explanations for QA / auditors. */
  match_reason_codes: z.array(z.string()),
  uncertainty_flags: z.array(z.string()),
  /** Where authoritative truth was assumed for this reconciliation row. */
  catalog_source: catalogSourceLabelSchema,
  /** Deterministic narration for demos: why narration tied to SKU / workbook posture. */
  explainability_plain: z.string(),
});

export const draftWorkOrderSchema = z.object({
  customer_name: z.string(),
  po_number: z.string(),
  order_date: z.string(),
  requested_ship_date: z.string(),
  line_items: z.array(lineItemSchema),
  intake_semantic_lines: z.array(intakeSemanticLineSchema),
  extracted_entities: extractedOrderEntitiesSchema,
  catalog_reconciliation_summary: catalogReconciliationSummarySchema,
  shipping_address: z.string(),
  shipping_notes: z.string(),
  billing_information: z.string(),
  missing_information: z.array(z.string()),
  potential_issues: z.array(z.string()),
  human_review_summary: z.string(),
  source_document: z.string(),
  extraction_method: z.string(),
  overall_confidence: z.number(),
  approval_status: z.literal("draft_review_required"),
  extracted_materials: z.array(extractedMaterialSchema),
  boat_model: z.string(),
  hull_number: z.string(),
  audit_log: z.array(auditEntrySchema),
  /** Briefing-only review deltas (grouped); raw audit stays in audit_log. */
  review_delta_groups: z.array(reviewDeltaGroupSchema),
  /** Planner-facing checklist (prototype heuristic). */
  recommended_human_actions: z.array(z.string()),
  /** Manufacturing floor status strip for demos. */
  production_safety_status: productionSafetyStatusSchema,
  /** Planner-facing ERP/production gate narrative (never “fully approved”). */
  erp_handoff_panel: erpHandoffPanelSchema,
  production_risk_snapshot: z.object({
    level: z.enum(["Low", "Moderate", "High"]),
    reason_plain: z.string(),
    factor_labels: z.array(z.string()),
  }),
  /** Safe deterministic follow-up wording — planners must vet before outbound email. */
  customer_follow_up_draft_plain: z.string(),
  /** True after optional AI assist merged server-side hints (never bypasses deterministic gates). */
  ai_extraction_assist_used: z.boolean().optional(),
});

export type DraftWorkOrder = z.infer<typeof draftWorkOrderSchema>;
export type DraftLineItem = z.infer<typeof lineItemSchema>;
export type AuditEntry = z.infer<typeof auditEntrySchema>;
export type ExtractedMaterial = z.infer<typeof extractedMaterialSchema>;
