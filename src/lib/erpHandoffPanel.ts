/**
 * ERP entry / production handoff framing — blocker rows derived from extraction (draft-only; never APPROVED).
 */

import type {
  DraftLineItem,
  ErpHandoffPanel,
  ExtractedOrderEntities,
  IntakeSemanticLine,
} from "@/lib/orderSchema";

const MATERIAL_NEAR_VAGUE = new RegExp(
  `\\b(vinyl|piping|stitch(?:ing)?|quilt(?:ing)?|honeycomb|diamond|welting|fabric|material)\\b.*\\b(maybe|unsure|not\\s+approved|keep\\s+current|substitut|availability|for\\s+now|if\\s+available|TBD)\\b|` +
    `\\b(maybe|unsure|not\\s+approved|keep\\s+current|substitut|availability)\\b.*\\b(vinyl|piping|stitch|quilt|honeycomb|diamond)\\b`,
  "ims",
);

const REVISION_NEAR_VAGUE = new RegExp(
  "\\b(rev(?:ision|\\.)?|bracket|\\br\\d)\\b.*\\b(if\\s+available|not\\s+sure|engineering\\s+approval|current\\s+revision|revised)\\b|" +
    "\\b(if\\s+available|not\\s+sure|engineering)\\b.*\\b(rev(?:ision)?|bracket|\\br\\d)\\b",
  "ims",
);

const STRONG_HISTORICAL_RE =
  /\b(same\s+as\s+(?:the\s+)?previous\s+order|prior\s+hull|reference\s+build|reuse\s+prior\b|prior\s+order\s+[0-9#:\-])/i;

const WEAK_HISTORICAL_RE =
  /\b(previous|prior|last)\s+order\b|\b[A-Z]{2,}-\d{4}-\d+/i;

export function normalizeExtractionSample(s: string): string {
  return s.replace(/\r/g, "").trim();
}

function deferredOrPricingPoLanguage(
  poNumber: string,
  poDisplay: string,
  extractionSample: string,
): boolean {
  const blob = normalizeExtractionSample(
    `${poDisplay}\n${extractionSample}`,
  ).slice(0, 6000);
  return (
    /\b(pricing|quote\b.*\b(only|request)|estimate\s+only)\b/i.test(blob) ||
    /\bpricing\s+before\b.*\b(approval|p\.?\s*o\.?)|\bbefore\s+approval\b/i.test(blob) ||
    /\bp\.?o\.?\s*(missing|not\s+(?:provided|attached)|pending|forthcoming|TBD)/i.test(
      blob,
    ) ||
    (!poNumber.trim() &&
      /\b(no\s+p\.?o\.?|missing\s+p\.?o\.?|p\.?o\.?\s+later)\b/i.test(blob))
  );
}

function hasClearPoNumber(poNumber: string): boolean {
  const p = poNumber.trim();
  if (p.length < 3 || !/[A-Z0-9]/i.test(p)) return false;
  if (/^(?:missing|n\/a|tbd)$/i.test(p)) return false;
  return true;
}

function substantialShipAddress(address: string): boolean {
  const a = address.trim();
  if (a.length < 12 || !/\d/.test(a)) return false;
  return /\b(st|street|ave|rd|road|drive|dr|lane|ln|hwy|blvd|boulevard|[A-Z]{2}\s?\d{5})\b/i.test(
    a,
  );
}

function marinaRoutingWithoutStreet(
  shipNotes: string,
  shipAddr: string,
  shipDisplay: string,
): boolean {
  const blob = `${shipNotes}\n${shipAddr}\n${shipDisplay}`.toLowerCase();
  const marinaCue =
    /\b(marina|dock|mooring|berth|slip|ramp)\b|\b(deliver(?:y)?)\b.*\b(customer|boat)\b|\b(send|ship)\s+directly\b/.test(
      blob,
    );
  return marinaCue && !substantialShipAddress(shipAddr);
}

function materialAmbiguity(
  extractionSample: string,
  line_items: DraftLineItem[],
): boolean {
  if (line_items.some((li) => li.match_type === "material_conflict")) return true;
  for (const ln of normalizeExtractionSample(extractionSample).split(/\n/)) {
    if (MATERIAL_NEAR_VAGUE.test(ln)) return true;
  }
  return false;
}

function revisionAmbiguityFromText(extractionSample: string): boolean {
  for (const ln of normalizeExtractionSample(extractionSample).split(/\n/)) {
    if (REVISION_NEAR_VAGUE.test(ln)) return true;
  }
  return false;
}

function historicalContext(intake_semantic_lines: IntakeSemanticLine[], normText: string) {
  let primaryHistorical = false;
  let secondaryHistoricalHint = false;
  for (const row of intake_semantic_lines) {
    if (row.classification === "historical_reference") primaryHistorical = true;
    if (
      row.semantic_secondary_labels.includes("historical_reference") &&
      row.classification !== "historical_reference"
    )
      secondaryHistoricalHint = true;
  }
  const strongText = STRONG_HISTORICAL_RE.test(normText);
  const travelerPacket = /\btraveler\s+packet\b/i.test(normText);
  const weakOnly =
    WEAK_HISTORICAL_RE.test(normText) &&
    !strongText &&
    !primaryHistorical &&
    !travelerPacket;
  return {
    primaryHistorical,
    secondaryHistoricalHint,
    strongText,
    travelerPacket,
    weakOnly,
  };
}

function lineNeedsPlannerCatalogConfirmation(li: DraftLineItem): boolean {
  if (li.match_type === "catalog_missing") return true;
  if (li.uncertainty_flags.includes("semantic_only_match")) return true;
  if (li.match_type === "semantic_match") return true;
  if (li.catalog_source === "mock catalog") return true;
  if (li.found_in_reference_file === false) return true;
  return false;
}

/**
 * Builds planner-facing messages. Active blockers pause ERP entry; warnings stay open until someone clears them.
 */
export function buildErpHandoffPanel(params: {
  intake_semantic_lines: IntakeSemanticLine[];
  line_items: DraftLineItem[];
  extracted_entities: ExtractedOrderEntities;
  po_number: string;
  shipping_address: string;
  shipping_notes: string;
  extraction_sample: string;
  catalog_confirmation_needed: boolean;
}): ErpHandoffPanel {
  const {
    intake_semantic_lines,
    line_items,
    extracted_entities: ee,
    po_number,
    shipping_address,
    shipping_notes,
    extraction_sample,
    catalog_confirmation_needed,
  } = params;

  const normExtraction = normalizeExtractionSample(extraction_sample);

  const shipBlob = `${shipping_notes}\n${shipping_address}\n${ee.shipping_status_display}`;
  const poDeferred = deferredOrPricingPoLanguage(
    po_number,
    ee.po_status_display,
    extraction_sample,
  );
  const poCaptured = hasClearPoNumber(po_number);

  const shipDanger = marinaRoutingWithoutStreet(
    shipping_notes,
    shipping_address,
    ee.shipping_status_display,
  );
  const shipOk = substantialShipAddress(shipping_address);

  const matRisk = materialAmbiguity(extraction_sample, line_items);
  const revisionLineConflict = line_items.some(
    (li) => li.match_type === "revision_conflict",
  );
  const revNarrative = revisionAmbiguityFromText(extraction_sample);

  const hist = historicalContext(intake_semantic_lines, normExtraction);

  const blockers: ErpHandoffPanel["blockers"] = [];

  /* 1 Finalized PO */
  if (poCaptured && !poDeferred) {
    blockers.push({
      id: "po",
      label: "Finalized PO",
      status: "resolved",
      severity: "low",
      explanation:
        "PO number captured — match it to the executed order paperwork before ERP entry.",
      source_cue:
        `${po_number.trim()} · ${ee.po_status_display.slice(0, 100)}`.trim(),
    });
  } else if (!poCaptured || poDeferred) {
    blockers.push({
      id: "po",
      label: "Finalized PO",
      status: "active",
      severity: "high",
      explanation: !poCaptured
        ? "No issued PO captured — planners need a finalized PO reference before ERP entry."
        : "Pricing or approval wording still applies — treated as pricing-before-PO until a released PO confirms the buy.",
      source_cue:
        ee.po_status_display.trim().slice(0, 180) ||
        extraction_sample.match(/\bp\.?\s*o\.?[#:\s]*[A-Z0-9-]+/im)?.[0],
    });
  }

  /* 2 Shipping destination */
  if (shipDanger) {
    blockers.push({
      id: "ship",
      label: "Shipping destination",
      status: "active",
      severity: "high",
      explanation:
        "Marina / dock routing language without a full street carrier address — lock a definitive ship-to before releasing freight.",
      source_cue: ee.shipping_status_display.slice(0, 140),
    });
  } else if (shipOk) {
    blockers.push({
      id: "ship",
      label: "Shipping destination",
      status: "resolved",
      severity: "low",
      explanation:
        "Street-level ship-to present — planners can finalize carrier routing (still confirm berth access offline if needed).",
      source_cue: shipping_address.slice(0, 160),
    });
  } else if (
    /\b(pending|TBD|marina|dock|mooring)\b/i.test(shipBlob) &&
    !substantialShipAddress(shipping_address)
  ) {
    blockers.push({
      id: "ship",
      label: "Shipping destination",
      status: "warning",
      severity: "medium",
      explanation:
        "Shipment instructions are incomplete or narrative-heavy — clarify carrier ship-to versus dock drop.",
      source_cue: ee.shipping_status_display.slice(0, 140),
    });
  } else {
    blockers.push({
      id: "ship",
      label: "Shipping destination",
      status: "informational",
      severity: "medium",
      explanation:
        "No dependable street-level ship-to on this excerpt — confirm whether freight should anchor to inland yard gates vs marina offload.",
      source_cue: ee.shipping_status_display.slice(0, 120),
    });
  }

  /* 3 Material / stitching ambiguity */
  if (matRisk) {
    const hardConflict = line_items.some(
      (li) => li.match_type === "material_conflict",
    );
    blockers.push({
      id: "mat",
      label: "Material / stitching",
      status: hardConflict ? "active" : "warning",
      severity: hardConflict ? "high" : "medium",
      explanation: hardConflict
        ? "Narrative material callouts diverge from the catalog finish package tied to SKU rows."
        : "Hedged or substitute language appears near trims or stitching cues — planners should freeze palette before cutters release vinyl.",
      source_cue:
        normExtraction.split(/\n/).find((l) => MATERIAL_NEAR_VAGUE.test(l))?.slice(0, 140),
    });
  } else {
    blockers.push({
      id: "mat",
      label: "Material / stitching",
      status: "resolved",
      severity: "low",
      explanation:
        "No ambiguity phrases detected beside material trims on this ingestion slice — still skim traveler notes for deltas.",
    });
  }

  /* 4 Revision confirmation */
  if (revisionLineConflict || revNarrative) {
    blockers.push({
      id: "rev",
      label: "Revision confirmation",
      status: revisionLineConflict ? "active" : "warning",
      severity: revisionLineConflict ? "high" : "medium",
      explanation: revisionLineConflict
        ? "SKU rows flag a revision disagreement between narrative cues and frozen catalog revisions."
        : "Revision language is tentative (engineering brackets, supersession wording) — gain written engineering sign-off.",
      source_cue: revisionLineConflict
        ? line_items.find((li) => li.match_type === "revision_conflict")?.raw_description.slice(
            0,
            140,
          )
        : normExtraction.split(/\n/).find((l) => REVISION_NEAR_VAGUE.test(l))?.slice(0, 140),
    });
  } else {
    blockers.push({
      id: "rev",
      label: "Revision confirmation",
      status: "resolved",
      severity: "low",
      explanation:
        "No revision ambiguity surfaced on extracted lines vs catalog fingerprints for this excerpt.",
    });
  }

  /* 5 Historical reference */
  const histPrimaryRow = intake_semantic_lines.find(
    (r) => r.classification === "historical_reference",
  );
  const histCue =
    histPrimaryRow?.raw_line.trim().slice(0, 180) ??
    extraction_sample.match(STRONG_HISTORICAL_RE)?.[0]?.slice(0, 180) ??
    extraction_sample.trim().slice(0, 180);

  if (hist.primaryHistorical || hist.travelerPacket || hist.strongText) {
    blockers.push({
      id: "hist",
      label: "Historical reference",
      status: "active",
      severity: "medium",
      explanation:
        "Customer references a prior hull, order, or traveler packet — review historical travelers before posting demand.",
      source_cue: histCue,
    });
  } else if (hist.secondaryHistoricalHint) {
    blockers.push({
      id: "hist",
      label: "Historical reference",
      status: "informational",
      severity: "low",
      explanation:
        "Prior-build language appears as overlay context — not strictly required unless planners choose to replicate finishes.",
      source_cue:
        intake_semantic_lines.find((r) =>
          r.semantic_secondary_labels.includes("historical_reference"),
        )?.raw_line.slice(0, 140),
    });
  } else if (hist.weakOnly) {
    blockers.push({
      id: "hist",
      label: "Historical reference",
      status: "informational",
      severity: "low",
      explanation:
        "Casual reference to older orders surfaced — informational unless planners elevate it for matching trims.",
      source_cue: normExtraction.match(WEAK_HISTORICAL_RE)?.[0],
    });
  } else {
    blockers.push({
      id: "hist",
      label: "Historical reference",
      status: "resolved",
      severity: "low",
      explanation: "No prior-hull shorthand detected in routed intake.",
    });
  }

  /* 6 Catalog confirmation */
  const anyCatalogPlanner = line_items.some(lineNeedsPlannerCatalogConfirmation);
  const catalogMissing = line_items.some(
    (li) => li.match_type === "catalog_missing",
  );

  let catStatus: ErpHandoffPanel["blockers"][number]["status"] = "resolved";
  let catSeverity: ErpHandoffPanel["blockers"][number]["severity"] = "low";
  let catExplain =
    "Demand lines map to authoritative workbook SKUs with no extra catalog flags on this extract.";
  let catCue: string | undefined;

  if (line_items.length === 0) {
    catStatus = "informational";
    catExplain =
      "No structured SKU rows were produced — confirm whether BOM lines were withheld from pasted text.";
  } else if (catalogMissing) {
    catStatus = "active";
    catSeverity = "high";
    catExplain =
      "At least one demand line lacks a safe catalog pairing — reconcile manually before posting demand.";
    catCue = line_items
      .filter((li) => li.match_type === "catalog_missing")
      .map((li) => li.matched_part_number)
      .filter(Boolean)
      .slice(0, 3)
      .join(", ");
  } else if (catalog_confirmation_needed || anyCatalogPlanner) {
    catStatus = "warning";
    catSeverity =
      line_items.some(
        (li) =>
          li.match_type === "semantic_match" ||
          li.uncertainty_flags.includes("semantic_only_match"),
      ) ?
        "medium"
      : "low";
    const semCt = line_items.filter(
      (li) =>
        li.match_type === "semantic_match" ||
        li.uncertainty_flags.includes("semantic_only_match"),
    ).length;
    catExplain =
      semCt ?
        `${semCt} narration-led SKU pairing(s) need catalog confirmation against the MPI workbook before ERP entry.`
      : "Some rows reconcile outside strict workbook fingerprints — validate against authoritative catalog extracts.";
    catCue =
      semCt ? `${semCt} narrative-led` : catalog_confirmation_needed ? "safety-flag" : undefined;
  }

  blockers.push({
    id: "cat",
    label: "Catalog confirmation",
    status: catStatus,
    severity: catSeverity,
    explanation: catExplain,
    source_cue: catCue,
  });

  const hasBlocking = blockers.some((b) => b.status === "active");

  const allAuthoritative =
    line_items.length > 0 &&
    line_items.every(
      (li) =>
        li.match_type === "authoritative_match" &&
        li.confidence_visualization === "authoritative" &&
        !li.needs_review &&
        li.catalog_source === "MPI workbook" &&
        li.found_in_reference_file === true &&
        !li.uncertainty_flags.includes("semantic_only_match"),
    );

  let erp_ready: ErpHandoffPanel["erp_ready"];
  let production_handoff: ErpHandoffPanel["production_handoff"];
  let reason_plain: string;

  if (hasBlocking) {
    erp_ready = "NO";
    production_handoff = "BLOCKED";
    const labels = blockers.filter((b) => b.status === "active").map((b) => b.label);
    reason_plain =
      labels.length ?
        `Required order data and catalog confirmation are incomplete — review: ${labels.join(", ")}.`
      : "Required order data and catalog confirmation are incomplete.";
  } else if (blockers.some((b) => b.status === "warning")) {
    erp_ready = "REVIEW REQUIRED";
    production_handoff = "PENDING HUMAN APPROVAL";
    reason_plain =
      "No hard ERP stop rules fired, but open warnings remain — planners should close them before handing off.";
  } else if (allAuthoritative) {
    erp_ready = "REVIEW REQUIRED";
    production_handoff = "PENDING HUMAN APPROVAL";
    reason_plain =
      "Catalog ties look authoritative for this seeded sample, yet the packet stays draft intake — planners must still affirm release.";
  } else {
    erp_ready = "REVIEW REQUIRED";
    production_handoff = "PENDING HUMAN APPROVAL";
    reason_plain =
      "Continue planner validation on this excerpt before ERP entry.";
  }

  return {
    erp_ready,
    production_handoff,
    reason_plain,
    blockers,
  };
}
