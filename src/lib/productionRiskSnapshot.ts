import type { DraftLineItem, DraftWorkOrder, ErpHandoffPanel } from "@/lib/orderSchema";

export type ProductionRiskLevel = "Low" | "Moderate" | "High";

/**
 * Discrete production risk rollup for demos — aligned with blocker heuristics, not ERP truth.
 */
export function buildProductionRiskSnapshot(draft: {
  po_number: string;
  extracted_entities: DraftWorkOrder["extracted_entities"];
  shipping_notes: string;
  shipping_address: string;
  line_items: DraftLineItem[];
  erp_handoff_panel: ErpHandoffPanel;
}): {
  level: ProductionRiskLevel;
  reason_plain: string;
  factor_labels: string[];
} {
  const factors: { label: string; weight: number }[] = [];

  const poBlocked = draft.erp_handoff_panel.blockers.some(
    (b) => b.id === "po" && b.status === "active",
  );
  const shipRisk = draft.erp_handoff_panel.blockers.some(
    (b) => b.id === "ship" && (b.status === "active" || b.status === "warning"),
  );
  const revisionHard = draft.line_items.some(
    (li) => li.match_type === "revision_conflict",
  );
  const materialHard = draft.line_items.some(
    (li) => li.match_type === "material_conflict",
  );
  const catalogMiss = draft.line_items.some(
    (li) => li.match_type === "catalog_missing",
  );
  const semanticOnly =
    draft.line_items.some((li) => li.match_type === "semantic_match") ||
    draft.line_items.some((li) =>
      li.uncertainty_flags.includes("semantic_only_match"),
    );
  const historical = draft.erp_handoff_panel.blockers.some(
    (b) =>
      b.id === "hist" &&
      (b.status === "active" ||
        b.status === "warning" ||
        (b.status === "informational" && b.severity === "medium")),
  );

  if (poBlocked) factors.push({ label: "Missing or non-final PO", weight: 3 });

  const shippingBlob =
    `${draft.shipping_notes}\n${draft.shipping_address}\n${draft.extracted_entities.shipping_status_display}`;
  const marinaCue = /\b(marina|dock|mooring)\b/i.test(shippingBlob);
  const substantial =
    draft.shipping_address.trim().length > 14 &&
    /\d/.test(draft.shipping_address) &&
    /\b(st|street|rd|drive|lane|hwy|[A-Z]{2}\s?\d{5})\b/i.test(
      draft.shipping_address,
    );
  if (
    marinaCue &&
    !substantial
  )
    factors.push({ label: "Direct marina delivery without street ship-to", weight: 3 });
  else if (shipRisk) factors.push({ label: "Shipping instructions incomplete", weight: 2 });

  if (revisionHard) factors.push({ label: "Revision disagreement vs catalog release", weight: 3 });
  else if (
    draft.erp_handoff_panel.blockers.some(
      (b) => b.id === "rev" && (b.status === "active" || b.status === "warning"),
    )
  )
    factors.push({ label: "Revision language not finalized", weight: 2 });

  if (materialHard)
    factors.push({ label: "Material cue conflict vs catalog finishes", weight: 2 });
  else if (
    draft.erp_handoff_panel.blockers.some(
      (b) => b.id === "mat" && (b.status === "active" || b.status === "warning"),
    )
  )
    factors.push({ label: "Fabric / trimming ambiguity", weight: 2 });

  if (catalogMiss)
    factors.push({ label: "Demand line without safe catalog pairing", weight: 3 });
  else if (
    semanticOnly ||
    draft.erp_handoff_panel.blockers.some(
      (b) => b.id === "cat" && (b.status === "warning" || b.status === "active"),
    )
  )
    factors.push({ label: "Narrative-led catalog tie — workbook confirmation pending", weight: 2 });

  if (
    historical &&
    draft.erp_handoff_panel.blockers.some(
      (b) => b.id === "hist" && b.status !== "resolved",
    )
  )
    factors.push({
      label: "Historical traveler / prior-hull dependency",
      weight: 2,
    });

  const score = factors.reduce((s, f) => s + f.weight, 0);

  let level: ProductionRiskLevel =
    score >= 8 ? "High" : score >= 4 ? "Moderate" : "Low";

  if (revisionHard || catalogMiss || poBlocked || (marinaCue && !substantial))
    level = score >= 3 ? "High" : level;

  const uniq = [...new Set(factors.map((f) => f.label))];
  let reason_plain: string;

  switch (level) {
    case "High":
      reason_plain =
        uniq.length ?
          `${uniq.slice(0, 4).join("; ")}${uniq.length > 4 ? "; … additional items in human review checklist." : " — not ready for production release on this excerpt."}`
        : "Elevated ambiguity on this ingestion path — planners should reconcile blockers before production release.";
      break;
    case "Moderate":
      reason_plain =
        uniq.length ?
          `${uniq.slice(0, 4).join("; ")} — production can proceed only after planners close open warnings and catalog validations.`
        : "Some review signals remain open — planners should affirm travelers before shop floor executes.";
      break;
    default:
      reason_plain =
        "Residual QA applies on any draft excerpt, yet no elevated production stop rules fired for this seeded sample.";
  }

  return {
    level,
    reason_plain,
    factor_labels: uniq,
  };
}
