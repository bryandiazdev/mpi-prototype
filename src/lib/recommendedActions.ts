import type {
  CatalogReconciliationSummary,
  ErpHandoffPanel,
} from "@/lib/orderSchema";
import type { DraftLineItem } from "@/lib/orderSchema";

type DraftSignals = {
  po_number: string;
  po_status_display: string;
  shipping_status_display: string;
  billing_status_display?: string;
  line_items: DraftLineItem[];
  catalog_reconciliation_summary: CatalogReconciliationSummary;
  erp_handoff_panel: ErpHandoffPanel;
};

function blockerRow(panel: ErpHandoffPanel, id: string) {
  return panel.blockers.find((b) => b.id === id);
}

function needsAttention(row: ReturnType<typeof blockerRow>) {
  if (!row) return false;
  return row.status === "active" || row.status === "warning";
}

/**
 * Planner checklist derived from ERP entry blockers (prototype heuristics).
 */
export function deriveRecommendedHumanActions(
  extractionSourceText: string,
  signals: DraftSignals,
): string[] {
  const low = extractionSourceText.toLowerCase();
  const panel = signals.erp_handoff_panel;
  const out: string[] = [];

  const po = blockerRow(panel, "po");
  if (needsAttention(po)) {
    out.push("Request finalized PO before ERP entry.");
  }

  const ship = blockerRow(panel, "ship");
  if (needsAttention(ship)) {
    out.push("Confirm shipping destination.");
  }

  const hist = blockerRow(panel, "hist");
  if (
    hist &&
    (hist.status === "active" || hist.status === "warning")
  ) {
    out.push("Pull historical traveler packet for referenced hull or order.");
  }

  const cat = blockerRow(panel, "cat");
  if (needsAttention(cat)) {
    out.push(
      "Validate narrative-led SKU pairings against the MPI workbook or authoritative catalog.",
    );
  }

  const mat = blockerRow(panel, "mat");
  const rev = blockerRow(panel, "rev");
  if (needsAttention(mat)) {
    out.push(
      "Confirm material, piping, and stitching decisions before production release.",
    );
  }
  if (needsAttention(rev)) {
    out.push(
      "Confirm engineering-dependent revisions or bracket availability before cutting travelers.",
    );
  }

  if (
    /\bhoneycomb\b/.test(low) &&
    /\bdouble\s+diamond\b/.test(low) &&
    !out.some((s) => s.includes("stitching"))
  ) {
    out.push("Confirm stitching pattern (honeycomb vs double diamond) with the customer.");
  }

  if (
    signals.line_items.some((li) => li.match_type === "catalog_missing") &&
    !out.some((s) => s.includes("Validate narrative"))
  ) {
    out.push(
      "Reconcile unmatched demand lines manually — no safe catalog anchor was returned.",
    );
  }

  if (out.length === 0) {
    out.push(
      "Spot-check extracted lines against the source email and signed paperwork before ERP entry.",
    );
  }

  return [...new Set(out)];
}
