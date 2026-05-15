import type { DraftWorkOrder } from "@/lib/orderSchema";

/** Deterministic, safe customer follow-up copy — planner must approve before sending. */
export function buildCustomerFollowUpDraft(draft: DraftWorkOrder): string {
  const materialBlob = draft.extracted_materials
    .map((m) => `${m.label} ${m.value}`)
    .join(" ");
  const asks: string[] = [];

  const poBad = draft.erp_handoff_panel.blockers.some(
    (b) => b.id === "po" && b.status === "active",
  );
  if (poBad)
    asks.push(
      "the finalized PO number (and PDF if available) aligned to purchasing approval",
    );

  const shipBad = draft.erp_handoff_panel.blockers.some(
    (b) => b.id === "ship" && (b.status === "active" || b.status === "warning"),
  );
  if (shipBad)
    asks.push(
      "a definitive street carrier address if freight should route marina-side versus inland fabrication",
    );

  const lcBlob =
    `${materialBlob}\n${draft.line_items.map((l) => l.raw_description).join("\n")}`
      .toLowerCase();

  const hasHoneycomb = /\bhoneycomb\b/.test(lcBlob);
  const hasDoubleDiamond =
    /\bdouble\s+diamond\b/.test(lcBlob) || /\bmulti[\s-]*diamond\b/.test(lcBlob);
  if (hasHoneycomb && hasDoubleDiamond)
    asks.push(
      "which quilting pattern planners should freeze (honeycomb vs double-diamond) on the affected assemblies",
    );
  else if (hasHoneycomb && draft.line_items.some((l) => /diamond\b/i.test(l.raw_description)))
    asks.push(
      "confirmation that quilting should stay honeycomb where diamond finishes were also mentioned elsewhere",
    );

  if (
    draft.line_items.some(
      (li) =>
        li.match_type === "semantic_match" ||
        li.uncertainty_flags.includes("semantic_only_match"),
    )
  )
    asks.push(
      "written SKU alignment wherever narrative descriptions intentionally substitute catalog numbers",
    );

  if (
    draft.line_items.some((li) => li.match_type === "revision_conflict") ||
    draft.erp_handoff_panel.blockers.some(
      (b) => b.id === "rev" && (b.status === "active" || b.status === "warning"),
    )
  )
    asks.push(
      "engineering-signed revision / bracket applicability for flagged seating/console lines",
    );

  if (
    draft.erp_handoff_panel.blockers.some((b) => b.id === "hist" && b.status === "active")
  )
    asks.push(
      "which archival traveler packets we should hydrate for prior hull references",
    );

  if (
    draft.line_items.some((li) => li.match_type === "material_conflict")
  )
    asks.push(
      "which vinyl / piping / accent package constitutes the contractual traveler truth",
    );

  const intro =
    "Thanks for sending this order information over.";
  let body: string;
  if (asks.length === 0) {
    body = `${intro} Our planners still owe a deterministic QA reconciliation on workbook demand before releasing travelers — we'll reach back if substantive gaps surface.`;
    return `${body.trim()}\n\n— Draft follow-up • human review required before send`;
  }

  const enumerated =
    asks.length === 1 ?
      `\nCould you confirm ${asks[0]}?`
    : `\nBefore we circulate formal travelers, could you confirm:\n• ${asks.join("\n• ")}`;

  body = `${intro}${enumerated}\nOnce we lock those specifics, we can finalize catalog validation and fabrication packets.`;

  return `${body.trim()}\n\n— Draft customer follow-up • human review required before send`;
}
