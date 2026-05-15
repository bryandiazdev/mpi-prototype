import type {
  CatalogReconciliationSummary,
  DraftLineItem,
  ProductionSafetyStatus,
} from "@/lib/orderSchema";

export function buildProductionSafetyStatus(params: {
  catalogSource: "xlsx" | "fallback";
  po_number: string;
  po_status_display: string;
  shipping_status_display: string;
  line_items: DraftLineItem[];
  catalog_reconciliation_summary: CatalogReconciliationSummary;
  extraction_source_sample: string;
}): ProductionSafetyStatus {
  const low = params.extraction_source_sample.toLowerCase();

  const missingPo =
    !params.po_number?.trim() ||
    params.po_status_display.toLowerCase().includes("missing");

  const shippingAmbiguity =
    params.shipping_status_display.toLowerCase().includes("pending") ||
    params.shipping_status_display.toLowerCase().includes("marina") ||
    (/\bmarina\b/.test(low) && /\bshop\b/.test(low));

  const materialAmbiguity =
    params.line_items.some((li) => li.match_type === "material_conflict") ||
    (/\bhoneycomb\b/.test(low) && /\bdouble\s+diamond\b/.test(low));

  const catalogConfirmationNeeded =
    params.line_items.some(
      (li) =>
        li.match_type === "semantic_match" ||
        li.match_type === "catalog_missing" ||
        li.match_type === "revision_conflict" ||
        li.confidence_visualization === "semantic" ||
        li.confidence_visualization === "unresolved",
    ) ||
    params.catalog_reconciliation_summary.unresolved_manufacturing_ambiguities > 0;

  const erpBlocked =
    missingPo ||
    shippingAmbiguity ||
    materialAmbiguity ||
    catalogConfirmationNeeded ||
    params.catalog_reconciliation_summary.operational_blockers.length > 0;

  return {
    mode: "draft_only",
    human_review_required: true,
    erp_sync_blocked: erpBlocked,
    catalog_confirmation_needed: catalogConfirmationNeeded,
    indicators: {
      missing_po: missingPo,
      shipping_ambiguity: shippingAmbiguity,
      material_ambiguity: materialAmbiguity,
    },
    workbook_catalog_loaded: params.catalogSource === "xlsx",
  };
}
