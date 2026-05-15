/**
 * Planner / customer-service voice for human_review_summary (prototype).
 */

import type { DraftWorkOrder } from "@/lib/orderSchema";

function intakeSourcePhrase(draft: DraftWorkOrder): string {
  const m = draft.extraction_method.toLowerCase();
  if (m.includes("plaintext") || m.includes("paste")) {
    return "pasted customer text";
  }
  if (m.includes("invincible") || m.includes("structured")) {
    return "a structured purchase order sample";
  }
  if (m.includes("scan") || m.includes("checkbox")) {
    return "a scan-heavy upholstery worksheet";
  }
  if (m.includes("email")) {
    return "an email-style forward";
  }
  return "the loaded order artifact";
}

export function buildPlannerHumanReviewSummary(draft: DraftWorkOrder): string {
  const candidateRows = draft.intake_semantic_lines.filter(
    (r) => r.classification === "line_item_candidate",
  );
  const routed = candidateRows.filter((r) => r.routed_to_matcher).length;
  const skuRows = draft.line_items.length;
  const historicalRows = draft.intake_semantic_lines.filter(
    (r) =>
      r.classification === "historical_reference" ||
      r.semantic_secondary_labels.includes("historical_reference"),
  ).length;

  const parts: string[] = [];

  parts.push(
    `This draft was created from ${intakeSourcePhrase(draft)}. ${candidateRows.length} narrative row(s) were classified as SKU candidates${routed !== candidateRows.length ? ` (${routed} routed to the matcher)` : ""}, producing ${skuRows} reconciled line item${skuRows === 1 ? "" : "s"}.`,
  );

  if (skuRows === 0) {
    parts.push(
      "No manufacturing lines cleared the catalog reconciliation gate — the SKU matrix is intentionally empty until planners attach an authoritative BOM or PO.",
    );
  } else if (
    draft.line_items.every((li) => li.needs_review || li.confidence < 0.9)
  ) {
    parts.push(
      "None of the matched rows should be released directly to ERP without planner sign-off — confidence and review gates remain engaged.",
    );
  } else {
    parts.push(
      "Even where catalog ties look strong, this prototype keeps approval on “draft review required” so nothing auto-syncs to ERP.",
    );
  }

  const riskBits: string[] = [];
  if (historicalRows > 0) {
    riskBits.push(
      `references ${historicalRows} prior-build or archived-order narrative segment(s)`,
    );
  }
  if (
    /\bpricing|request\s+only|missing\b/i.test(
      draft.extracted_entities.po_status_display,
    ) ||
    !draft.po_number.trim()
  ) {
    riskBits.push("lacks a finalized purchase order signal");
  }
  if (
    /\b(pending|marina|unconfirmed|ambigu)\b/i.test(
      `${draft.extracted_entities.shipping_status_display} ${draft.shipping_notes}`,
    )
  ) {
    riskBits.push("carries shipping uncertainty");
  }
  if (
    draft.line_items.some(
      (li) =>
        li.match_type === "revision_conflict" ||
        li.uncertainty_flags?.includes("revision_conflict"),
    )
  ) {
    riskBits.push("includes revision signals that need engineering or planner confirmation");
  }
  if (
    draft.line_items.some(
      (li) =>
        li.match_type === "material_conflict" ||
        li.uncertainty_flags?.includes("material_pending_approval"),
    )
  ) {
    riskBits.push("includes finish or material language pending customer/planner approval");
  }
  if (
    draft.catalog_reconciliation_summary.semantic_line_matches > 0 ||
    draft.production_safety_status.catalog_confirmation_needed
  ) {
    riskBits.push("still needs catalog confirmation on at least one semantic tie");
  }

  if (riskBits.length) {
    parts.push(
      `The request ${riskBits.join(", ")}, so keep travelers in draft until those items are closed.`,
    );
  } else if (skuRows > 0) {
    parts.push(
      "Residual intake risk is low in this narrow excerpt, but human approval remains mandatory before production release.",
    );
  }

  return parts.join(" ");
}
