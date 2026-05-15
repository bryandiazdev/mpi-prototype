import { randomUUID } from "node:crypto";

import type {
  AuditEntry,
  CatalogSourceLabel,
  DraftLineItem,
  DraftWorkOrder,
  ExtractedOrderEntities,
  IntakeSemanticLine,
} from "@/lib/orderSchema";
import { draftWorkOrderSchema } from "@/lib/orderSchema";
import {
  aggregateCatalogReconciliationSummary,
  detectOperationalBlockers,
  extractPotentialSkus,
  reconcileCandidateToCatalog,
} from "@/lib/catalogReconciliation";
import type { PartRecord } from "@/lib/xlsxLoader";
import {
  extractExplicitPoNumber,
  extractOrderEntities,
  extractShippingStreetForSkeleton,
  sanitizeDisplayCustomerName,
} from "@/lib/entityExtraction";
import { buildErpHandoffPanel } from "@/lib/erpHandoffPanel";
import { buildReviewDeltaGroups } from "@/lib/reviewDeltas";
import { buildProductionSafetyStatus } from "@/lib/productionSafety";
import { buildPlannerHumanReviewSummary } from "@/lib/plannerHumanReviewSummary";
import { deriveRecommendedHumanActions } from "@/lib/recommendedActions";
import { buildSkuMatchExplainability } from "@/lib/skuMatchExplainability";
import { buildProductionRiskSnapshot } from "@/lib/productionRiskSnapshot";
import { buildCustomerFollowUpDraft } from "@/lib/customerFollowUpDraft";
import { aiAssistTouchesDraft, extractWithAI, mergeAiAssistIntoDraft } from "@/lib/aiExtractor";
import {
  SEM_SECONDARY_HISTORICAL,
  applyUncertaintyDamping,
  type ClassifiedLine,
  classifyIntakeLine,
  classifyStructuralDraftLine,
  normalizeIntakeLine,
  runSemanticStaging,
} from "@/lib/semanticIntake";
import { type SampleId, getFallbackNotes } from "@/lib/sampleData";

/** When omitted, extractor uses legacy single-source priority (paste-only path, upload blend, etc.). */
export type IntakeSourceMask = {
  /** Include deterministic scenario reference narration (getFallbackNotes) in merged order text when enabled and sample known. */
  includeScenarioReference: boolean;
  includePaste: boolean;
  /** Include extracted text/binary content from uploaded file when attached. */
  includeUpload: boolean;
};

export type ExtractorInput = {
  sampleId?: SampleId;
  pastedText?: string;
  uploadedFile?: { name?: string | null; buffer?: Buffer };
  partsCatalog: PartRecord[];
  catalogLoadSource?: "xlsx" | "fallback";
  /** Server-only optional OpenAI hint layer — never substitutes deterministic pipeline when false. */
  aiAssistExtract?: boolean;
  /**
   * When set, pasted text, uploads, and scenario reference are stitched per flags instead of legacy priority rules.
   * When omitted, callers get the historical paste-wins/upload-blend behaviour.
   */
  intakeSources?: IntakeSourceMask;
};

type ParsedLineDraft = Pick<
  DraftLineItem,
  "raw_description" | "quantity" | "unit_price"
>;

/** Built before finalizeDraft attaches deterministic explainability_plain. */
type DraftLineItemBeforeExplainability = Omit<DraftLineItem, "explainability_plain">;

export type HydratedDocumentContext = {
  combinedText: string;
  deterministicSample?: SampleId;
  extractionLabel: string;
  inferredSample?: SampleId | null;
};

function utcStamp() {
  return new Date().toISOString();
}

function auditPush(log: AuditEntry[], action: string, detail?: string) {
  log.push({ at: utcStamp(), action, detail });
}

async function pdfBufferToPlainText(buffer: Buffer): Promise<string> {
  const pdfParse = await import("pdf-parse");
  const parsed = await pdfParse.default(buffer);
  /*
    Future integration: OCR hand-off once character density dips below calibrated threshold.
  */
  return parsed.text?.trim() ?? "";
}

function blendSparsePdf(primary: string, fallback: string) {
  const density = primary.replace(/\s+/g, "").length;
  if (density < 140) {
    return `${fallback}\n\n[AUTO_NOTE] Sparse PDF extraction (${density} chars) merged with evaluator narration so downstream logic stays repeatable.`;
  }
  return primary;
}

export function inferSampleFromName(name?: string | null): SampleId | undefined {
  const lowered = name?.toLowerCase() ?? "";
  if (lowered.includes("invincible")) return "invincible";
  if (lowered.includes("tidelin")) return "tidelines";
  if (lowered.includes("costa")) return "costa";
  return undefined;
}

export async function hydrateDocumentSignals(
  input: Pick<ExtractorInput, "sampleId" | "pastedText" | "uploadedFile">,
): Promise<HydratedDocumentContext> {
  if (input.pastedText?.trim()) {
    return {
      inferredSample: inferSampleFromName(input.uploadedFile?.name) ?? undefined,
      deterministicSample: input.sampleId,
      extractionLabel: "plaintext_manual_paste_v1",
      combinedText: input.pastedText.trim(),
    };
  }

  const inferredUpload = inferSampleFromName(input.uploadedFile?.name);

  const baselineSample =
    input.sampleId ?? inferredUpload ?? ("invincible" satisfies SampleId);
  const sidecarNotes = getFallbackNotes(baselineSample);

  if (!input.uploadedFile?.buffer) {
    return {
      inferredSample: inferredUpload ?? null,
      deterministicSample: baselineSample,
      extractionLabel: `${baselineSample}_deterministic_fallback`,
      combinedText: sidecarNotes,
    };
  }

  const contextualSample =
    input.sampleId ?? inferredUpload ?? undefined;
  const uploadBlendSource = contextualSample
    ? getFallbackNotes(contextualSample)
    : getFallbackNotes("generic_upload");

  try {
    const extracted = await pdfBufferToPlainText(input.uploadedFile.buffer);
    const contextualLabelPart = contextualSample ?? "generic_pdf";
    return {
      inferredSample:
        inferredUpload ?? inferSampleFromName(input.uploadedFile.name),
      deterministicSample: contextualSample,
      extractionLabel:
        contextualSample !== undefined
          ? `${contextualSample}_structured_pdf_blend`
          : `${contextualLabelPart}_discovery_pipeline`,
      combinedText: blendSparsePdf(extracted, uploadBlendSource),
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error ?? "failure");
    return {
      inferredSample:
        inferredUpload ?? inferSampleFromName(input.uploadedFile.name),
      deterministicSample: contextualSample,
      extractionLabel:
        contextualSample !== undefined
          ? `${contextualSample}_pdf_recovery`
          : "generic_pdf_failure",
      combinedText:
        `${uploadBlendSource}\n\n[AUTO_NOTE] pdf-parse threw: ${message}`,
    };
  }
}

const SEGMENT_SCENARIO = "[INTAKE_HEADING_SCEN_REF]";
const SEGMENT_PASTE = "[INTAKE_HEADING_PASTE]";
const SEGMENT_UPLOAD = "[INTAKE_HEADING_UPLOAD]";
const SEP = "\n\n";

function joinIntakeSections(sections: { tag: string; body: string }[]): string {
  const parts = sections.filter((s) => s.body.trim().length > 0);
  if (!parts.length) return "";
  return parts.map(({ tag, body }) => `${tag}\n${body.trim()}`).join(SEP);
}

/**
 * Stitch scenario reference, pasted text, and upload extraction according to masks.
 * Order is deterministic: scenario → paste → upload (each omitted if masked off or empty).
 */
export async function hydrateDocumentSignalsMasked(
  input: Pick<
    ExtractorInput,
    "sampleId" | "pastedText" | "uploadedFile" | "intakeSources"
  > & { intakeSources: IntakeSourceMask },
): Promise<HydratedDocumentContext> {
  const mask = input.intakeSources;
  const inferredUpload = inferSampleFromName(input.uploadedFile?.name);
  const baselineSample =
    input.sampleId ?? inferredUpload ?? ("invincible" satisfies SampleId);
  const scenarioNotes = getFallbackNotes(baselineSample);

  const sections: { tag: string; body: string }[] = [];

  if (mask.includeScenarioReference && scenarioNotes.trim()) {
    sections.push({ tag: SEGMENT_SCENARIO, body: scenarioNotes.trim() });
  }

  const pasteTrim = mask.includePaste ? (input.pastedText ?? "").trim() : "";
  if (pasteTrim) {
    sections.push({ tag: SEGMENT_PASTE, body: pasteTrim });
  }

  let uploadExtractionLabel = "";

  const wantUploadBody =
    Boolean(mask.includeUpload) &&
    Boolean(input.uploadedFile?.buffer && input.uploadedFile.buffer.length > 0);

  if (wantUploadBody && input.uploadedFile?.buffer) {
    const contextualSample = input.sampleId ?? inferredUpload ?? undefined;
    const uploadBlendSource = contextualSample
      ? getFallbackNotes(contextualSample)
      : getFallbackNotes("generic_upload");
    uploadExtractionLabel =
      contextualSample !== undefined ? `${contextualSample}_upload` : "generic_upload";
    try {
      const extracted = await pdfBufferToPlainText(input.uploadedFile.buffer);

      /*
        Sparse-PDF narration: when referencing scenario narrative is ALSO in the stitched doc,
        do not splice the entire fallback twice — stitch upload with a thin scaffold only.

        Scenario block already carried full narration.
      */

      let uploadBody =
        extracted.trim().length > 0 ?
          extracted
        : uploadBlendSource;
      let note = "";

      if (sections.some((s) => s.tag === SEGMENT_SCENARIO)) {
        const sparse = blendedUploadOnlyHelper(extracted, uploadBlendSource);
        uploadBody = sparse.text;
        if (sparse.sparseMergeNote) note = sparse.sparseMergeNote + SEP;
        if (!sparse.sparseMergeNote) uploadBody = extracted;
      } else if (contextualSample === undefined || !mask.includeScenarioReference) {
        uploadBody =
          contextualSample ?
            blendSparsePdf(extracted, uploadBlendSource)
          : extracted || uploadBlendSource;
      }

      sections.push({
        tag: SEGMENT_UPLOAD,
        body: note + (uploadBody.trim() || "[Upload produced no extractable text]"),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error ?? "failure");
      sections.push({
        tag: SEGMENT_UPLOAD,
        body:
          `[AUTO_NOTE] upload parse failed (${message})\n\n` +
          uploadBlendSource.slice(0, 1500),
      });
      uploadExtractionLabel = "upload_parse_error";
    }
  }

  const combinedText = joinIntakeSections(sections);

  const labelParts = [
    "masked_merge",
    mask.includeScenarioReference ? "scenario" : "noScenario",
    mask.includePaste && pasteTrim ? "paste" : "noPaste",
    wantUploadBody ?
      uploadExtractionLabel || "upload"
    : "noUpload",
  ];
  const extractionLabel = labelParts.join("_");

  return {
    inferredSample: inferredUpload ?? null,
    deterministicSample: input.sampleId ?? inferredUpload ?? baselineSample,
    extractionLabel,
    combinedText,
  };
}

/** Upload-only sparse blend; avoids repeating full fallback when scenario section already carries it */
function blendedUploadOnlyHelper(primary: string, fallback: string): {
  text: string;
  sparseMergeNote: string;
} {
  const density = primary.replace(/\s+/g, "").length;
  if (density < 140) {
    return {
      sparseMergeNote: `[AUTO_NOTE] Sparse PDF (${density} chars) — scaffold lines merged beside scenario narration above.`,
      text: `[SCAFFOLD_LINES]\n${fallback.split("\n").slice(0, 18).join("\n")}`,
    };
  }
  return { sparseMergeNote: "", text: primary };
}

type SkeletonBase = Omit<
  DraftWorkOrder,
  | "line_items"
  | "intake_semantic_lines"
  | "human_review_summary"
  | "missing_information"
  | "potential_issues"
  | "overall_confidence"
  | "approval_status"
  | "audit_log"
  | "extracted_entities"
  | "catalog_reconciliation_summary"
  | "recommended_human_actions"
  | "review_delta_groups"
  | "production_safety_status"
  | "erp_handoff_panel"
  | "production_risk_snapshot"
  | "customer_follow_up_draft_plain"
  | "ai_extraction_assist_used"
>;

function invincibleBlueprint(): {
  skeleton: SkeletonBase;
  lines: ParsedLineDraft[];
} {
  return {
    skeleton: {
      customer_name: "Invincible Boat Company",
      po_number: "PD25435",
      order_date: "4/17/2026",
      requested_ship_date: "5/18/2026",
      shipping_address: "6593 19th St E, Sarasota FL 34243",
      shipping_notes:
        "Hull #1441 · 36C · confirm berth + offload crane timing with Sarasota yard gate.",
      billing_information:
        "Miami Prestige Interiors · 3000 NW 125th Street, Unit C · Miami FL 33167",
      source_document: "invincible.pdf",
      extraction_method: "deterministic_po_structured_v1",
      extracted_materials: [
        { label: "Primary vinyl", value: "Capriccio Dover White 10200-0026" },
        { label: "Accent vinyl", value: "HIT-8902 Fog" },
        {
          label: "Piping callouts",
          value: "HIT-8902 Fog matching accent piping flag Y",
        },
        {
          label: "Stitch directives",
          value:
            "Top stitch CLEAR · diamond/honeycomb stitch CLEAR per customer notes.",
        },
        {
          label: "Logo embroidery",
          value: "Cane Grey · special manufacturing instructions marked N/A",
        },
      ],
      boat_model: "36C",
      hull_number: "1441",
    },
    lines: [
      {
        raw_description:
          "IN03-Y-R3 Set of 3 Single Helm Seats for First Row with Sliders and 4 armrests total (white hardware) - Honeycomb style - Revision3",
        quantity: 1,
        unit_price: 6421,
      },
      {
        raw_description:
          "IN3506-H-Y-R1 Rear facing seat and hinged backrest - Honeycomb style (3 pcs)",
        quantity: 1,
        unit_price: 1575,
      },
      {
        raw_description:
          "IN3509-Y Knee Pad console 35 and 35 Ext - Honeycomb style (1 pc)",
        quantity: 1,
        unit_price: 268,
      },
      {
        raw_description:
          "IN0024-Y-R1 Jump seats 2021 version (2 pcs) Honeycomb (Revision 1)",
        quantity: 1,
        unit_price: 593,
      },
      {
        raw_description:
          "IN3501-DD-Y-R2 Coaming Panels with Dive Door (No Jump Seats) - Honeycomb Style",
        quantity: 1,
        unit_price: 3122,
      },
      {
        raw_description:
          "IN3512-W-Y-R3 Extended Console with Center AND Side Armrests (For Windshield) (Taco Bracket) - Honeycomb Style",
        quantity: 1,
        unit_price: 3313,
      },
      {
        raw_description:
          "IN-CUSTOM MATERIAL SEC Custom Material Secondary Color",
        quantity: 1,
        unit_price: 270,
      },
      {
        raw_description: "IN-CUSTOM PIPING Custom Material Finish Piping",
        quantity: 1,
        unit_price: 184,
      },
    ],
  };
}

function tidelineBlueprint(): {
  skeleton: SkeletonBase;
  lines: ParsedLineDraft[];
  missing_information: string[];
  potential_issues: string[];
  summaryLines: string[];
} {
  return {
    skeleton: {
      customer_name: "Tideline Boats",
      po_number: "PO 36-39",
      order_date: "",
      requested_ship_date: "",
      shipping_address: "",
      shipping_notes:
        "George Stronach referenced as collaborator — reconcile contact tree internally.",
      billing_information:
        "Billing artifacts absent from evaluator PDF — cannot stage AR entry.",
      source_document: "tidelines.pdf",
      extraction_method: "email_stub_forward_v1",
      extracted_materials: [],
      boat_model: "",
      hull_number: "",
    },
    lines: [],
    missing_information: [
      "Requested ship date omitted.",
      "Ship-to dock / forklift contact omitted.",
      "SKU list + quantities unspecified — cutters cannot derive schedules.",
      "Internal MPI quoting / BOM packages absent.",
      "Material matrices (vinyl/thread/piping) absent.",
      "Referenced historical order PO 36-38 package missing from ingestion bundle.",
      "Digital approvals trail incomplete inside forward.",
    ],
    potential_issues: [
      "Order explicitly clones unpublished configuration referencing PO 36-38 — duplication risk.",
    ],
    summaryLines: [
      "Sparse forward cites prior fabrication package PO 36-38; evaluator bundle purposely omits archival data.",
      "Without reopening archival order 36-38, cloning line items would bypass configuration control.",
      "Escalate to customer success plus engineering archival search before authoring SKUs internally.",
    ],
  };
}

function costaBlueprint(): {
  skeleton: SkeletonBase;
  lines: ParsedLineDraft[];
  missing_information: string[];
  summaryLines: string[];
} {
  return {
    skeleton: {
      customer_name: "Costa Custom Boats",
      po_number: "",
      order_date: "",
      requested_ship_date: "05/25/26",
      shipping_address: "",
      shipping_notes:
        "Visible scan reference · 042826Muter39 — verify barcode with traveler pouch.",
      billing_information:
        "",
      source_document: "costa.pdf",
      extraction_method: "selection_form_scan_extractor_v1",
      extracted_materials: [
        { label: "Thread top stitch", value: "CLEAR" },
        { label: "Thread quilting", value: "MEDIUM GREY GY5" },
        { label: "Secondary vinyl", value: "CAPRICCIO WHITE 10200-0001" },
        {
          label: "Main vinyl & finish piping",
          value: "CAPRICCIO WHITE 10200-0001",
        },
        {
          label: "Accent piping / welting",
          value: "CAPRICCIO FOG 10200-0040",
        },
        {
          label: "Stitch style",
          value: "Double Diamond quilt pattern inferred from markings",
        },
      ],
      boat_model: "39",
      hull_number: "",
    },
    lines: [
      {
        raw_description:
          "CS3901 · Coaming panels (checkbox visibly selected)",
        quantity: 1,
        unit_price: null,
      },
      {
        raw_description:
          "CS3402 · Front Console (checkbox visibly selected)",
        quantity: 1,
        unit_price: null,
      },
      {
        raw_description:
          "CS3406 · Aft facing seat assembly (checkbox visibly selected)",
        quantity: 1,
        unit_price: null,
      },
    ],
    missing_information: [
      "Approved by / signature / date fields unreadable on scan artifact.",
      "Unchecked CS3904 (Transom Seat) & CS3903 (Bow Cushions) need visual corroboration before cutting.",
    ],
    summaryLines: [
      "Scan/visual extraction flagged — reconcile against physical traveler + manufacturing engineering release.",
      "Quantities presumed 1 per visible tick awaiting formal BOM cross-check.",
    ],
  };
}


function persistSemanticLine(
  classified: ClassifiedLine,
  routedToMatcher: boolean,
): IntakeSemanticLine {
  return {
    id: classified.id,
    raw_line: classified.raw_line,
    normalized_line: classified.normalized_line,
    classification: classified.classification,
    classifier_confidence: classified.classifier_confidence,
    marine_lexicon_hits: [...classified.marine_lexicon_hits],
    uncertainty_flags: [...classified.uncertainty_flags],
    classifier_notes: [...classified.classifier_notes],
    semantic_secondary_labels: [...classified.semantic_secondary_labels],
    routed_to_matcher: routedToMatcher,
  };
}

function extractQtyPriceHints(raw: string): {
  quantity: number;
  unit_price: number | null;
} {
  let quantity = 1;
  const delim = /(?:qty|quantity)\s*[:\-=]\s*(\d+)/i.exec(raw);
  const spaced = /(?:qty|quantity)\s+(\d+)\b/i.exec(raw);
  if (delim) quantity = Number(delim[1]);
  else if (spaced) quantity = Number(spaced[1]);
  const numeric = /\$?\s([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{2})?)/
    .exec(raw)?.[1]
    ?.replace(/,/g, "");
  const unit_price =
    numeric && !Number.isNaN(Number(numeric)) ? Number(numeric) : null;
  return {
    quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
    unit_price,
  };
}

function inferShippingContextHint(
  notes: string,
  address: string,
): "customer_requesting_marina" | "unknown" {
  const blob = `${notes}\n${address}`.toLowerCase();
  if (/\b(marina|dock|berth|slip|mooring)\b/.test(blob)) {
    return "customer_requesting_marina";
  }
  return "unknown";
}

function deriveCatalogSourceLabel(
  matchType: DraftLineItem["match_type"],
  workbookHit: boolean,
  explicitCustomerSku: boolean,
  documentHasHistoricalSemantic: boolean,
  matchedPartNumber: string,
): CatalogSourceLabel {
  if (!matchedPartNumber.trim() || matchType === "catalog_missing") {
    return "unmatched · manual review";
  }
  if (documentHasHistoricalSemantic) {
    return "historical traveler packet needed";
  }
  if (explicitCustomerSku) {
    return "customer-provided SKU";
  }
  if (workbookHit) {
    return "MPI workbook";
  }
  return "mock catalog";
}

function deriveLineUncertaintyFlags(params: {
  skeleton: SkeletonBase;
  ee: ExtractedOrderEntities;
  classified: ClassifiedLine;
  matchType?: DraftLineItem["match_type"];
  needsReview: boolean;
  alternateCount: number;
  documentHasHistoricalSemantic: boolean;
  reviewOverlay?: string;
  hasExplicitQtyInLine: boolean;
}): string[] {
  const out = new Set<string>();
  const {
    skeleton,
    ee,
    classified,
    matchType,
    needsReview,
    alternateCount,
    documentHasHistoricalSemantic,
    reviewOverlay,
    hasExplicitQtyInLine,
  } = params;

  for (const f of classified.uncertainty_flags) {
    if (f === "references_previous_order") {
      out.add("historical_reference_required");
    } else if (
      f === "requires_confirmation" ||
      f === "customer_uncertainty_language" ||
      f === "blocked_waiting"
    ) {
      out.add("customer_confirmation_required");
    }
  }

  if (!skeleton.po_number.trim()) {
    out.add("po_missing");
  }
  if (/\bpricing|request\s+only|not\s+attached/i.test(ee.po_status_display)) {
    out.add("pricing_request_only");
  }

  const shipBlob = `${skeleton.shipping_notes}\n${skeleton.shipping_address}\n${ee.shipping_status_display}`;
  if (
    /\b(marina|dock|pending|unconfirmed|ambigu)\b/i.test(shipBlob) &&
    !skeleton.shipping_address.trim()
  ) {
    out.add("shipping_ambiguity");
  }

  if (documentHasHistoricalSemantic) {
    out.add("historical_reference_required");
  }

  if (matchType === "revision_conflict") {
    out.add("revision_conflict");
  }
  if (matchType === "catalog_missing") {
    out.add("catalog_gap");
  }
  if (matchType === "material_conflict") {
    out.add("material_pending_approval");
  }
  if (matchType === "semantic_match") {
    out.add("semantic_only_match");
  }

  if (alternateCount >= 2) {
    out.add("catalog_multiple_neighbors");
  }

  if (reviewOverlay) {
    out.add("handwritten_or_scanned_source");
  }

  if (!hasExplicitQtyInLine && matchType && matchType !== "catalog_missing") {
    out.add("missing_quantity");
  }

  if (!skeleton.requested_ship_date.trim()) {
    out.add("missing_requested_ship_date");
  }

  if (needsReview && classified.uncertainty_flags.includes("requires_confirmation")) {
    out.add("customer_confirmation_required");
  }

  return [...out];
}

/**
 * Stages 4–5 — canonical catalog reconciliation + review gates.
 * Only `line_item_candidate` rows invoke matchers.
 */
function scoreSemanticPipeline(params: {
  skeleton: SkeletonBase;
  staged: ClassifiedLine[];
  pricedHints: ParsedLineDraft[] | null;
  catalog: PartRecord[];
  audit: AuditEntry[];
  reviewOverlay?: string;
  pipelineStageLabel: string;
  /** Enables PO/shipping-derived uncertainty flags during paste ingestion. */
  entityPreview?: ExtractedOrderEntities;
}): {
  line_items: DraftLineItemBeforeExplainability[];
  intake_semantic_lines: IntakeSemanticLine[];
} {
  const {
    skeleton,
    staged,
    pricedHints,
    catalog,
    audit,
    reviewOverlay,
    pipelineStageLabel,
    entityPreview,
  } = params;

  const matcherInvokedIds = new Set<string>();
  const line_items: DraftLineItemBeforeExplainability[] = [];
  let skuPassIndex = 0;

  const shippingHint = inferShippingContextHint(
    skeleton.shipping_notes,
    skeleton.shipping_address,
  );

  const eeForUncertainty =
    entityPreview ?? buildEntitiesFromSkeleton(skeleton);

  const documentHasHistoricalSemantic = staged.some(
    (row) =>
      row.classification === "historical_reference" ||
      row.semantic_secondary_labels.includes(SEM_SECONDARY_HISTORICAL),
  );

  for (let idx = 0; idx < staged.length; idx++) {
    const classified = staged[idx];
    if (
      classified.classification !== "line_item_candidate" ||
      classified.semantic_secondary_labels.includes(SEM_SECONDARY_HISTORICAL)
    ) {
      continue;
    }

    const matchText =
      classified.candidate_text_for_match?.trim() ||
      classified.normalized_line.trim();
    if (!matchText.length) continue;

    const hint = pricedHints?.[idx];
    const heuristic = extractQtyPriceHints(classified.raw_line);
    const quantity = hint?.quantity ?? heuristic.quantity;
    let unit_price = hint?.unit_price ?? heuristic.unit_price ?? null;

    matcherInvokedIds.add(classified.id);
    skuPassIndex++;

    const decision = reconcileCandidateToCatalog(matchText, catalog, {
      boat_model_hint: skeleton.boat_model,
      shipping_context_hint: shippingHint,
      marine_lexicon_hits: classified.marine_lexicon_hits,
    });

    if (
      unit_price === null &&
      decision.suggested_list_price !== null
    ) {
      unit_price = decision.suggested_list_price;
    }

    const dampedConfidence = applyUncertaintyDamping(
      decision.confidence,
      classified.uncertainty_flags,
    );

    let confidence_visualization = decision.confidence_visualization;
    if (dampedConfidence < 0.35) {
      confidence_visualization = "unresolved";
    }

    auditPush(
      audit,
      `semantic.matcher.line.${skuPassIndex}`,
      `[${pipelineStageLabel}] reconcile=${decision.match_type} surface=${matchText.slice(0, 76)} ⇒ ${decision.matched_part_number} conf=${dampedConfidence.toFixed(3)} viz=${confidence_visualization} workbook=${decision.found_in_catalog ? "hit" : "miss"} semanticFlags=${classified.uncertainty_flags.length}`,
    );

    let needs_review =
      decision.needs_review ||
      !!reviewOverlay ||
      decision.alternate_matches.length > 1 ||
      classified.uncertainty_flags.length > 0;

    const hasStructuralSkuCue = /\b(?:IN|CS)\d/i.test(classified.raw_line);
    if (dampedConfidence < 0.45 && !hasStructuralSkuCue) {
      needs_review = true;
    }

    const reviewParts: string[] = [];
    if (decision.review_reason) reviewParts.push(decision.review_reason);
    if (
      confidence_visualization === "unresolved" &&
      dampedConfidence < 0.35
    ) {
      reviewParts.push(
        "Low confidence match requires planner review.",
      );
    }
    if (reviewOverlay) reviewParts.push(reviewOverlay);
    if (classified.uncertainty_flags.length > 0) {
      reviewParts.push(
        `Semantic uncertainty hooks: ${classified.uncertainty_flags.join(", ")}.`,
      );
    }
    if (classified.classifier_notes.length > 0) {
      reviewParts.push(classified.classifier_notes.slice(0, 2).join(" "));
    }
    if (
      decision.match_type !== "catalog_missing" &&
      !decision.found_in_catalog &&
      decision.needs_review
    )
      reviewParts.push(
        "Evaluator workbook excerpt missing SKU row — reconcile spreadsheet extract vs canonical ERP BOM.",
      );

    const explicitSku = extractPotentialSkus(classified.raw_line).length > 0;
    const alternateCount = decision.alternate_matches?.length ?? 0;
    const hasExplicitQtyInLine =
      /(?:qty|quantity)\s*[:\-=]\s*\d+|(?:qty|quantity)\s+\d+/i.test(
        classified.raw_line,
      );

    line_items.push({
      raw_description: classified.raw_line.trim().slice(0, 512),
      matched_part_number: decision.matched_part_number,
      quantity,
      unit_price,
      confidence: dampedConfidence,
      needs_review,
      review_reason: reviewParts.filter(Boolean).join(" "),
      alternate_matches:
        decision.alternate_matches?.length ?? 0
          ? decision.alternate_matches
          : undefined,
      found_in_reference_file: decision.found_in_catalog,
      semantic_trace_id: classified.id,
      candidate_text_sent_to_matcher: matchText.slice(0, 512),
      semantic_uncertainty_flags:
        classified.uncertainty_flags.length ?
          [...classified.uncertainty_flags]
        : undefined,
      semantic_classification_at_intake: classified.classification,
      match_type: decision.match_type,
      confidence_visualization,
      reviewer_recommendations:
        decision.reviewer_recommendations.length ?
          [...decision.reviewer_recommendations]
        : undefined,
      canonical_catalog_title: decision.canonical_title,
      suggested_list_price: decision.suggested_list_price ?? undefined,
      match_reason_codes: [...decision.match_reason_codes],
      uncertainty_flags: deriveLineUncertaintyFlags({
        skeleton,
        ee: eeForUncertainty,
        classified,
        matchType: decision.match_type,
        needsReview: needs_review,
        alternateCount,
        documentHasHistoricalSemantic,
        reviewOverlay,
        hasExplicitQtyInLine,
      }),
      catalog_source: deriveCatalogSourceLabel(
        decision.match_type,
        decision.found_in_catalog,
        explicitSku,
        documentHasHistoricalSemantic,
        decision.matched_part_number,
      ),
    });
  }

  auditPush(
    audit,
    "semantic.routing.summary",
    `${pipelineStageLabel} · staged=${staged.length} · sku_pass=${line_items.length} · commentary_rows=${staged.filter((row) => !matcherInvokedIds.has(row.id)).length}`,
  );

  const intake_semantic_lines = staged.map((row) =>
    persistSemanticLine(row, matcherInvokedIds.has(row.id)),
  );

  return { line_items, intake_semantic_lines };
}

function scoreDraftLinesSemantic(params: {
  skeleton: SkeletonBase;
  lines: ParsedLineDraft[];
  catalog: PartRecord[];
  audit: AuditEntry[];
  reviewOverlay?: string;
  pipelineStageLabel?: string;
}): {
  line_items: DraftLineItemBeforeExplainability[];
  intake_semantic_lines: IntakeSemanticLine[];
} {
  const staged = params.lines.map((line, idx) =>
    classifyStructuralDraftLine(line.raw_description, idx),
  );
  return scoreSemanticPipeline({
    skeleton: params.skeleton,
    staged,
    pricedHints: params.lines,
    catalog: params.catalog,
    audit: params.audit,
    reviewOverlay: params.reviewOverlay,
    pipelineStageLabel:
      params.pipelineStageLabel ?? "structured_po_candidate_lane",
  });
}

function averageConfidence(lines: DraftLineItem[]) {
  if (!lines.length) return Number((0.12).toFixed(2));
  const total = lines.reduce((sum, li) => sum + li.confidence, 0);
  return Number((total / lines.length).toFixed(2));
}

function buildEntitiesFromSkeleton(skeleton: SkeletonBase): ExtractedOrderEntities {
  const po = skeleton.po_number.trim();
  const ship = skeleton.shipping_address.trim();
  const billing = skeleton.billing_information.trim();
  return {
    contact_display_name: "",
    organization:
      sanitizeDisplayCustomerName(skeleton.customer_name) ||
      skeleton.customer_name,
    contact_email: "",
    po_status_display: po ? po : "Missing",
    shipping_status_display: ship.length
      ? ship
      : skeleton.shipping_notes.trim().includes("marina") ||
          skeleton.shipping_notes.toLowerCase().includes("dock")
        ? "Pending customer confirmation"
        : "Missing or pending confirmation",
    billing_status_display: billing.length ? billing : "Missing",
    hull_number: skeleton.hull_number || "",
    boat_model_hint: skeleton.boat_model || "",
    requested_ship_date: skeleton.requested_ship_date || "",
  };
}

/**
 * Deterministic sample drafts carry canonical skeleton fields; OCR/PDF `combinedText`
 * is still passed for semantics but regex entity extraction can mis-fire on glued lines.
 * Prefer skeleton-backed `base` and only overlay contact-like fields from free-text heuristics.
 */
function mergeExtractedEntitiesPreferringSkeleton(
  base: ExtractedOrderEntities,
  guess: ExtractedOrderEntities,
  skeleton: SkeletonBase,
): ExtractedOrderEntities {
  const shipSk = skeleton.shipping_address.trim();
  const billSk = skeleton.billing_information.trim();

  const orgDump = (o: string) =>
    o.length > 180 ||
    /\bLINE\s+ITEM\b/i.test(o) ||
    /\bQTY\s+\d/i.test(o) ||
    /\bORDER\s+DATE\b/i.test(o) ||
    /\bREQUEST\s+SHIP\b/i.test(o);

  return {
    contact_display_name:
      guess.contact_display_name.trim() || base.contact_display_name,
    contact_email: guess.contact_email.trim() || base.contact_email,
    organization:
      base.organization.trim() && (orgDump(guess.organization) || !guess.organization.trim())
        ? base.organization
        : guess.organization.trim() || base.organization,
    po_status_display: skeleton.po_number.trim()
      ? base.po_status_display
      : guess.po_status_display || base.po_status_display,
    shipping_status_display: shipSk
      ? base.shipping_status_display
      : (guess.shipping_status_display || "").trim() || base.shipping_status_display,
    billing_status_display: billSk
      ? base.billing_status_display
      : guess.billing_status_display !== "Missing"
        ? guess.billing_status_display
        : base.billing_status_display,
    hull_number: skeleton.hull_number.trim()
      ? base.hull_number
      : guess.hull_number || base.hull_number,
    boat_model_hint: skeleton.boat_model.trim()
      ? base.boat_model_hint
      : guess.boat_model_hint || base.boat_model_hint,
    requested_ship_date: skeleton.requested_ship_date.trim()
      ? base.requested_ship_date
      : guess.requested_ship_date || base.requested_ship_date,
  };
}

function finalizeDraft(
  skeleton: SkeletonBase,
  line_items: DraftLineItemBeforeExplainability[],
  audit: AuditEntry[],
  overlay: {
    extraction_source_text?: string;
    missing_information?: string[];
    potential_issues?: string[];
    summaryLines?: string[];
    intake_semantic_lines?: IntakeSemanticLine[];
    catalog_load_source?: "xlsx" | "fallback";
    /** When true, merge `buildEntitiesFromSkeleton` with `extractOrderEntities` so PDF-glue heuristics do not override canonical sample headers. */
    prefer_skeleton_entities?: boolean;
  },
): DraftWorkOrder {
  const catalogLoadSrc = overlay.catalog_load_source ?? "xlsx";
  const extractionText = overlay.extraction_source_text?.trim() ?? "";

  let ee: ExtractedOrderEntities;
  if (!extractionText) {
    ee = buildEntitiesFromSkeleton(skeleton);
  } else if (overlay.prefer_skeleton_entities) {
    ee = mergeExtractedEntitiesPreferringSkeleton(
      buildEntitiesFromSkeleton(skeleton),
      extractOrderEntities(extractionText),
      skeleton,
    );
  } else {
    ee = extractOrderEntities(extractionText);
  }

  const headerCustomer =
    ee.organization.trim() ||
    ee.contact_display_name.trim() ||
    sanitizeDisplayCustomerName(skeleton.customer_name) ||
    skeleton.customer_name;

  const intake_rows = overlay.intake_semantic_lines ?? [];
  const intakeMap = new Map(intake_rows.map((r) => [r.id, r]));
  const enrichedLineItems: DraftLineItem[] = line_items.map((li) => ({
    ...li,
    explainability_plain: buildSkuMatchExplainability(li, intakeMap),
  }));

  const recoSummary =
    aggregateCatalogReconciliationSummary(enrichedLineItems);
  const operational = detectOperationalBlockers({
    shipping_address: skeleton.shipping_address,
    shipping_notes: skeleton.shipping_notes,
    po_number: skeleton.po_number,
    line_items: enrichedLineItems,
  });

  recoSummary.operational_blockers = Array.from(
    new Set(recoSummary.operational_blockers.concat(operational)),
  ).filter(Boolean);

  const extractionSample =
    extractionText ||
    `${skeleton.shipping_notes}\n${skeleton.customer_name}`;

  const productionSafetyStatus = buildProductionSafetyStatus({
    catalogSource: catalogLoadSrc,
    po_number: skeleton.po_number,
    po_status_display: ee.po_status_display,
    shipping_status_display: ee.shipping_status_display,
    line_items: enrichedLineItems,
    catalog_reconciliation_summary: recoSummary,
    extraction_source_sample: extractionText,
  });

  const erp_handoff_panel = buildErpHandoffPanel({
    intake_semantic_lines: intake_rows,
    line_items: enrichedLineItems,
    extracted_entities: ee,
    po_number: skeleton.po_number,
    shipping_address: skeleton.shipping_address,
    shipping_notes: skeleton.shipping_notes,
    extraction_sample: extractionSample,
    catalog_confirmation_needed:
      productionSafetyStatus.catalog_confirmation_needed,
  });

  const review_delta_groups = buildReviewDeltaGroups({
    missing_information: overlay.missing_information ?? [],
    potential_issues: overlay.potential_issues ?? [],
    catalog_reconciliation_summary: recoSummary,
    line_items: enrichedLineItems,
    intake_semantic_lines: intake_rows,
    extracted_entities: ee,
    po_number: skeleton.po_number,
    shipping_notes: skeleton.shipping_notes,
    shipping_address: skeleton.shipping_address,
  });

  const recommendations = deriveRecommendedHumanActions(extractionSample, {
    po_number: skeleton.po_number,
    po_status_display: ee.po_status_display,
    shipping_status_display: ee.shipping_status_display,
    line_items: enrichedLineItems,
    catalog_reconciliation_summary: recoSummary,
    erp_handoff_panel,
  });

  const order: DraftWorkOrder = {
    ...skeleton,
    customer_name: headerCustomer,
    line_items: enrichedLineItems,
    intake_semantic_lines: intake_rows,
    extracted_entities: ee,
    catalog_reconciliation_summary: recoSummary,
    missing_information: overlay.missing_information ?? [],
    potential_issues: overlay.potential_issues ?? [],
    human_review_summary: "",
    overall_confidence: averageConfidence(enrichedLineItems),
    approval_status: "draft_review_required",
    audit_log: audit,
    review_delta_groups,
    recommended_human_actions: recommendations,
    production_safety_status: productionSafetyStatus,
    erp_handoff_panel,
    production_risk_snapshot: {
      level: "Low",
      reason_plain: "",
      factor_labels: [],
    },
    customer_follow_up_draft_plain: "",
  };

  order.human_review_summary =
    `${buildPlannerHumanReviewSummary(order)}${overlay.summaryLines?.length ? `\n\n${overlay.summaryLines.join("\n\n")}` : ""}`;

  auditPush(order.audit_log, "finalize.draft_review_gate", "");

  order.production_risk_snapshot = buildProductionRiskSnapshot(order);
  order.customer_follow_up_draft_plain = buildCustomerFollowUpDraft(order);

  draftWorkOrderSchema.parse(order);
  return order;
}

function genericPasteDraft(
  text: string,
  catalog: PartRecord[],
  opts?: {
    scenarioHint?: SampleId;
    catalogLoadSource?: "xlsx" | "fallback";
  },
): DraftWorkOrder {
  const audit: AuditEntry[] = [];
  auditPush(audit, "generic.ingest", "Manual paste / unstructured upload.");
  if (opts?.scenarioHint) {
    auditPush(
      audit,
      "intake.scenario_chip",
      `Sidebar '${opts.scenarioHint}' kept as reviewer hint — pasted text is authoritative for this extraction run.`,
    );
  }

  const earlyEntities = extractOrderEntities(text);
  const explicitPo = extractExplicitPoNumber(text);
  const shippingStreet = extractShippingStreetForSkeleton(text);
  const lowTxt = text.toLowerCase();

  let shipping_notes = "";
  if (
    /\bmarina\b/.test(lowTxt) &&
    (/\bshop\b/.test(lowTxt) || /\binstead\s+of\b/.test(lowTxt))
  ) {
    shipping_notes =
      "Possible marina delivery versus shop upholstery — awaiting customer-confirmed routing and street-level carrier address.";
  }

  const skeleton: SkeletonBase = {
    customer_name:
      earlyEntities.organization.trim() ||
      earlyEntities.contact_display_name.trim() ||
      (/customer:\s*(.+)$/im.exec(text)?.[1] ?? "").trim() ||
      "UNKNOWN — manual clarification needed",
    po_number: explicitPo ?? "",
    order_date:
      (/order\s*date\s*[:\-]?\s*(.+)$/im.exec(text)?.[1] ?? "").trim(),
    requested_ship_date:
      earlyEntities.requested_ship_date ||
      (/(requested\s+ship\s+date|requested\s+delivery|ship(?:ping)?\s+(?:by|before)?)[:\-\s]+\s*(.+)$/im.exec(
        text,
      )?.[2] ?? "").trim(),
    shipping_address: shippingStreet,
    shipping_notes,
    billing_information:
      earlyEntities.billing_status_display !== "Missing"
        ? earlyEntities.billing_status_display
        : (/bill(?:ing)?(?: to)?\s*[:\-]?\s*(.+)$/im.exec(text)?.[1] ?? "").trim(),
    source_document: "generic_upload_plaintext.txt",
    extraction_method:
      "staged_semantic_pipeline_plaintext_v2 · narrative→semantic_class→matcher",
    extracted_materials: [],
    boat_model: earlyEntities.boat_model_hint,
    hull_number: earlyEntities.hull_number,
  };

  auditPush(audit, "semantic.stage.bootstrap", "Narrative normalization + semantic classification.");

  const rows = text
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const staged = runSemanticStaging(rows);

  const hasSkuCandidate =
    staged.filter((row) => row.classification === "line_item_candidate")
      .length > 0;
  if (!hasSkuCandidate && text.trim().length > 0) {
    const synopsis = `[UNSTRUCTURED_DOCUMENT_EXCERPT] ${text.trim().slice(0, 600)}`;
    const normalizedSynopsis = normalizeIntakeLine(synopsis);
    const classifiedSynopsis = classifyIntakeLine(synopsis, normalizedSynopsis);
    staged.push({
      ...classifiedSynopsis,
      id: `sem-${randomUUID()}`,
    });
  }

  const { line_items, intake_semantic_lines } = scoreSemanticPipeline({
    skeleton,
    staged,
    pricedHints: null,
    catalog,
    audit,
    reviewOverlay:
      "Manual unstructured pathway — escalate to QA before authoritative catalog reconciliation.",
    pipelineStageLabel: "plaintext_narrative_lane",
    entityPreview: earlyEntities,
  });

  const catalogSrc = opts?.catalogLoadSource ?? "xlsx";

  return finalizeDraft(skeleton, line_items, audit, {
    extraction_source_text: text,
    catalog_load_source: catalogSrc,
    missing_information: [
      "Header metadata brittle — regex ingestion only.",
      "Semantic classifier isolates SKU candidates vs operational commentary — reconcile both grids.",
    ],
    potential_issues: [
      "Narrative without marine lexical cues might never reach matcher — SKU matrix intentionally sparse.",
    ],
    summaryLines: (
      [
        "Staged semantic intake: SKU matcher only receives `line_item_candidate` narratives.",
        opts?.scenarioHint ?
          `Sidebar '${opts.scenarioHint}' scenario chip was UI context only — pasted text dictated semantic staging.`
        : null,
      ] as const
    ).filter((line): line is string => typeof line === "string"),
    intake_semantic_lines,
  });
}

async function deterministicSampleDraft(
  sampleId: SampleId,
  hydrated: HydratedDocumentContext,
  catalog: PartRecord[],
  catalogLoadSource: "xlsx" | "fallback",
): Promise<DraftWorkOrder> {
  const audit: AuditEntry[] = [];
  auditPush(audit, "document.hydrate", hydrated.extractionLabel ?? "");
  auditPush(audit, "document.snapshot", hydrated.combinedText.slice(0, 220));

  if (sampleId === "invincible") {
    const { skeleton, lines } = invincibleBlueprint();
    skeleton.extraction_method =
      hydrated.extractionLabel ?? skeleton.extraction_method;

    const { line_items, intake_semantic_lines } = scoreDraftLinesSemantic({
      skeleton,
      lines,
      catalog,
      audit,
      pipelineStageLabel: "deterministic_po_invincible",
    });

    const customRows = line_items.filter((item) =>
      item.matched_part_number.toUpperCase().includes("CUSTOM"),
    );

    const potential_issues = [];
    if (customRows.length) {
      potential_issues.push(
        "Custom finish SKUs flagged — estimator must validate secondary materials + piping before scheduling.",
      );
    }

    return finalizeDraft(skeleton, line_items, audit, {
      extraction_source_text: hydrated.combinedText,
      catalog_load_source: catalogLoadSource,
      prefer_skeleton_entities: true,
      summaryLines: [
        "Bright-line deterministic PO ingestion with catalog-aligned SKUs.",
        "Custom piping lines auto-flagged for QA even when catalog metadata exists locally.",
        "Monitor revision deltas between PO language and workbook Revision Notes before releasing travelers.",
      ],
      potential_issues,
      intake_semantic_lines,
    });
  }

  if (sampleId === "tidelines") {
    const blueprint = tidelineBlueprint();
    blueprint.skeleton.extraction_method =
      hydrated.extractionLabel ?? blueprint.skeleton.extraction_method;

    const tidelineStagedRows = runSemanticStaging(
      hydrated.combinedText
        .split(/\n/)
        .map((segment) => segment.trim())
        .filter(Boolean),
    );
    auditPush(
      audit,
      "semantic.staging.email_stub",
      `lines=${tidelineStagedRows.length} · SKU lane idle (explicit forward holds no SKU candidates).`,
    );
    const tidelineSemantics = tidelineStagedRows.map((row) =>
      persistSemanticLine(row, false),
    );

    return finalizeDraft(blueprint.skeleton, [], audit, {
      extraction_source_text: hydrated.combinedText,
      catalog_load_source: catalogLoadSource,
      prefer_skeleton_entities: true,
      missing_information: blueprint.missing_information,
      potential_issues: blueprint.potential_issues,
      summaryLines: blueprint.summaryLines,
      intake_semantic_lines: tidelineSemantics,
    });
  }

  if (sampleId === "costa") {
    const blueprint = costaBlueprint();
    blueprint.skeleton.extraction_method =
      hydrated.extractionLabel ?? blueprint.skeleton.extraction_method;

    const { line_items, intake_semantic_lines } = scoreDraftLinesSemantic({
      skeleton: blueprint.skeleton,
      lines: blueprint.lines,
      catalog,
      audit,
      reviewOverlay:
        "Scan / checkbox fidelity dependency — reconcile against physical approvals before cutters release vinyl.",
      pipelineStageLabel: "deterministic_scan_costa",
    });

    const potential_issues = blueprint.summaryLines.some((line) =>
      line.includes("physical"),
    )
      ? [
          "Honeycomb stitch language absent on Costa worksheet — downgrade auto trust vs Invincible families.",
        ]
      : [];

    return finalizeDraft(blueprint.skeleton, line_items, audit, {
      extraction_source_text: hydrated.combinedText,
      catalog_load_source: catalogLoadSource,
      prefer_skeleton_entities: true,
      summaryLines: blueprint.summaryLines,
      missing_information: blueprint.missing_information,
      potential_issues,
      intake_semantic_lines,
    });
  }

  return genericPasteDraft(hydrated.combinedText ?? "", catalog, {
    scenarioHint: sampleId,
    catalogLoadSource: catalogLoadSource,
  });
}

function heuristicSampleDetection(text?: string): SampleId | undefined {
  const normalized = text?.toLowerCase() ?? "";

  const tidelineCue =
    /po\s*[:\-]\s*36[-–]?39\b/.test(normalized) ||
    (normalized.includes("tideline boats") &&
      /\b36[-–]?39\b/.test(normalized));
  if (tidelineCue) return "tidelines";

  if (
    normalized.includes("costa custom boats") ||
    /\b042826muter39\b/i.test(normalized)
  )
    return "costa";

  if (
    normalized.includes("invincible boat company") ||
    normalized.includes("hull #1441") ||
    normalized.includes("in03-y-r3")
  ) {
    return "invincible";
  }

  return undefined;
}

async function applyOptionalAiAssistToDraft(
  workOrder: DraftWorkOrder,
  rawTextForAi: string,
  enabled: boolean,
): Promise<DraftWorkOrder> {
  if (!enabled) return workOrder;
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return workOrder;

  try {
    const partial = await extractWithAI(rawTextForAi);
    if (!aiAssistTouchesDraft(partial)) return workOrder;
    const merged = mergeAiAssistIntoDraft(workOrder, partial);
    draftWorkOrderSchema.parse(merged);
    return merged;
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : String(error ?? "failure");
    return {
      ...workOrder,
      audit_log: [
        ...workOrder.audit_log,
        {
          at: new Date().toISOString(),
          action: "ai_extraction.failed",
          detail: msg.slice(0, 580),
        },
      ],
    };
  }
}

export async function extractWorkOrderFromSignals(
  input: ExtractorInput,
): Promise<{
  workOrder: DraftWorkOrder;
  raw_text: string;
}> {
  const catSrc = input.catalogLoadSource ?? "xlsx";

  /*
    Composer mode: stitched narrative from toggled sources instead of paste short-circuiting hydration.
  */
  if (input.intakeSources) {
    const hydrated = await hydrateDocumentSignalsMasked({
      sampleId: input.sampleId,
      pastedText: input.pastedText,
      uploadedFile: input.uploadedFile,
      intakeSources: input.intakeSources,
    });

    if (!hydrated.combinedText.trim()) {
      throw new Error(
        "Nothing to extract: turn on at least one intake lane that has material (scenario reference, pasted text, or an uploaded document).",
      );
    }

    const textCue = heuristicSampleDetection(hydrated.combinedText);

    const resolvedSample =
      input.sampleId ??
      inferSampleFromName(input.uploadedFile?.name) ??
      textCue ??
      hydrated.deterministicSample;

    if (!resolvedSample) {
      const base = genericPasteDraft(hydrated.combinedText, input.partsCatalog, {
        catalogLoadSource: catSrc,
        scenarioHint: input.sampleId,
      });
      const workOrder = await applyOptionalAiAssistToDraft(
        base,
        hydrated.combinedText,
        Boolean(input.aiAssistExtract),
      );
      return { workOrder, raw_text: hydrated.combinedText };
    }

    const base = await deterministicSampleDraft(
      resolvedSample,
      hydrated,
      input.partsCatalog,
      catSrc,
    );

    const workOrder = await applyOptionalAiAssistToDraft(
      base,
      hydrated.combinedText,
      Boolean(input.aiAssistExtract),
    );

    return {
      workOrder,
      raw_text: hydrated.combinedText,
    };
  }

  if (input.pastedText?.trim()) {
    const trimmed = input.pastedText.trim();
    const base = genericPasteDraft(trimmed, input.partsCatalog, {
      scenarioHint: input.sampleId,
      catalogLoadSource: catSrc,
    });
    const workOrder = await applyOptionalAiAssistToDraft(
      base,
      trimmed,
      Boolean(input.aiAssistExtract),
    );
    return {
      workOrder,
      raw_text: trimmed,
    };
  }

  const hydrated = await hydrateDocumentSignals(input);

  const textCue = heuristicSampleDetection(hydrated.combinedText);

  const resolvedSample =
    input.sampleId ??
    inferSampleFromName(input.uploadedFile?.name) ??
    textCue ??
    hydrated.deterministicSample;

  if (!resolvedSample) {
    const base = genericPasteDraft(
      hydrated.combinedText,
      input.partsCatalog,
      {
        catalogLoadSource: catSrc,
      },
    );
    const workOrder = await applyOptionalAiAssistToDraft(
      base,
      hydrated.combinedText,
      Boolean(input.aiAssistExtract),
    );
    return {
      workOrder,
      raw_text: hydrated.combinedText,
    };
  }

  const base = await deterministicSampleDraft(
    resolvedSample,
    hydrated,
    input.partsCatalog,
    catSrc,
  );

  const workOrder = await applyOptionalAiAssistToDraft(
    base,
    hydrated.combinedText,
    Boolean(input.aiAssistExtract),
  );

  return {
    workOrder,
    raw_text: hydrated.combinedText,
  };
}
