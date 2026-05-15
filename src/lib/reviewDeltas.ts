/**
 * Structured open-review deltas for planner briefing — not a substitute for audit_log.
 */

import type {
  DraftLineItem,
  IntakeSemanticLine,
  ReviewDeltaGroup,
  ExtractedOrderEntities,
  CatalogReconciliationSummary,
} from "@/lib/orderSchema";

export type Severity = "low" | "medium" | "high";

type BuildParams = {
  missing_information: string[];
  potential_issues: string[];
  catalog_reconciliation_summary: CatalogReconciliationSummary;
  line_items: DraftLineItem[];
  intake_semantic_lines: IntakeSemanticLine[];
  extracted_entities: ExtractedOrderEntities;
  po_number: string;
  shipping_notes: string;
  shipping_address: string;
};

const MATERIAL_LINE_RE =
  /\b(vinyl|piping|stitch(?:ing)?|quilt(?:ing)?|honeycomb|diamond|welting|fabric|material\s+finish|piping)\b/i;

export function buildReviewDeltaGroups(params: BuildParams): ReviewDeltaGroup[] {
  const groups: ReviewDeltaGroup[] = [];
  const { extracted_entities: ee } = params;

  /** A · Missing information */
  const missing: ReviewDeltaGroup["deltas"][number][] = [];

  const poMissing =
    !params.po_number.trim() ||
    /\bpricing|request\s+only|missing|not\s+attached\b/i.test(ee.po_status_display);
  if (poMissing) {
    missing.push({
      severity: "high",
      message:
        params.po_number.trim() ?
          `PO wording still references pricing-before-approval (${ee.po_status_display.slice(0, 120)})`
        : "Missing finalized PO: customer messaging indicates pricing before approval.",
      source_cue: ee.po_status_display.slice(0, 140) || "po_number empty",
    });
  }

  for (const gap of params.missing_information.slice(0, 8)) {
    const trimmed = gap.trim();
    if (!trimmed || missing.some((m) => m.message.includes(trimmed.slice(0, 48)))) continue;
    missing.push({
      severity: trimmed.toLowerCase().includes("scan") ? "medium" : "low",
      message: trimmed.endsWith(".") ? trimmed.slice(0, 180) : `${trimmed.slice(0, 180)}.`,
    });
  }

  if (missing.length)
    groups.push({
      id: "missing_information",
      title: "A. Missing information",
      deltas: missing,
    });

  /** B · Operational blockers */
  const ops: ReviewDeltaGroup["deltas"] = [];

  const shipCue = `${params.shipping_notes}\n${params.shipping_address}\n${ee.shipping_status_display}`;
  const directMarinaCue =
    /\b(marina|dock|mooring|berth|direct(?:ly)?\s+to)\b/i.test(shipCue) &&
    !(params.shipping_address.trim().length > 14 && /\d/.test(params.shipping_address));
  if (directMarinaCue) {
    ops.push({
      severity: "high",
      message:
        "Shipping unresolved: marina or dock delivery surfaced without a full carrier street ship-to.",
      source_cue: ee.shipping_status_display.slice(0, 120),
    });
  }

  for (const blocker of params.catalog_reconciliation_summary.operational_blockers.slice(0,
    10,
  )) {
    const humane = blocker
      .replace(/adjudicate ERP travelers/gi, "review traveler packet")
      .replace(/ERP sync/gi, "ERP entry")
      .replace(/SKU \/ revision \/ fabrication mismatch/gi, "SKU revision or fabrication mismatch");
    ops.push({
      severity: humane.toLowerCase().includes("marina") ? "high" : "medium",
      message:
        humane.endsWith(".") ? humane.slice(0, 220) : `${humane.slice(0, 220)}.`,
    });
  }

  for (const risk of params.potential_issues.slice(0, 8)) {
    const r = risk.trim();
    if (!r) continue;
    ops.push({
      severity: /custom|fabrication|scan/i.test(r) ? "medium" : "low",
      message: r.endsWith(".") ? r.slice(0, 200) : `${r.slice(0, 200)}.`,
    });
  }

  if (ops.length)
    groups.push({
      id: "operational_blockers",
      title: "B. Operational blockers",
      deltas: ops,
    });

  /** C · SKU / Catalog */
  const sku: ReviewDeltaGroup["deltas"] = [];

  const semCount = params.line_items.filter(
    (li) => li.match_type === "semantic_match",
  ).length;
  const missCount = params.line_items.filter(
    (li) => li.match_type === "catalog_missing",
  ).length;
  const workbookDrift = params.line_items.filter(
    (li) => typeof li.found_in_reference_file === "boolean" && !li.found_in_reference_file,
  ).length;

  if (semCount > 0) {
    sku.push({
      severity: "medium",
      message: `Catalog confirmation needed: ${semCount} line item${semCount === 1 ? "" : "s"} matched on narrative similarity — validate against MPI workbook or authoritative catalog.`,
    });
  }
  if (missCount > 0) {
    sku.push({
      severity: "high",
      message: `No confident catalog match found for ${missCount} line item${missCount === 1 ? "" : "s"} — planner must reconcile before demand posts.`,
    });
  }
  if (workbookDrift > 0 && semCount + missCount > 0) {
    sku.push({
      severity: "medium",
      message: `${workbookDrift} SKU row(s) omit an evaluator workbook hit — tie out against the latest spreadsheet extract.`,
    });
  }

  for (const li of params.line_items.filter((li) => li.needs_review && li.raw_description.trim())) {
    if (sku.length >= 14) break;
    let msg = `${li.matched_part_number || "SKU"}`.trim();
    const rawShort = li.raw_description.replace(/\s+/g, " ").trim().slice(0, 90);
    if (li.match_type === "revision_conflict" || li.uncertainty_flags.includes("revision_conflict")) {
      msg = `Revision follow-up (${msg}): low confidence tie — planner review`;
    } else if (li.needs_review && li.match_type !== "semantic_match") {
      msg = `${msg}: ${li.review_reason.replace(/\bdamped\b.*?floor/gi, "Low confidence tie").replace(/\s+/g, " ").trim().slice(0, 120)}`;
    } else continue;

    sku.push({
      severity: li.match_type === "catalog_missing" ? "high" : "medium",
      message: msg.endsWith(".") ? msg.slice(0, 200) : `${msg.slice(0, 200)}.`,
      source_cue: rawShort ? `“${rawShort}”` : undefined,
    });
  }

  if (sku.length)
    groups.push({
      id: "sku_catalog_review",
      title: "C. SKU / catalog review",
      deltas: sku,
    });

  /** D · Material & revision */
  const mr: ReviewDeltaGroup["deltas"] = [];

  const vagueMat = /\b(maybe|unsure|not\s+approved|keep\s+current|substitut|availability|if\s+available)\b/i;
  params.intake_semantic_lines.forEach((row) => {
    const blob = `${row.raw_line}\n${row.normalized_line}`;
    if (
      MATERIAL_LINE_RE.test(blob) &&
      vagueMat.test(blob) &&
      mr.length < 6
    ) {
      mr.push({
        severity: "medium",
        message:
          `Material ambiguity: narrative hedges (${row.raw_line.trim().slice(0, 100)}…) — confirm stitching / fabric before cutters release.`,
      });
    }
    if (
      row.classification === "revision_note" &&
      vagueMat.test(blob) &&
      mr.length < 10
    ) {
      mr.push({
        severity: "medium",
        message: `Revision follow-up (${row.raw_line.trim().slice(0, 100)}…) — awaiting engineering bracket or release.`,
      });
    }
  });

  params.line_items.forEach((li) => {
    if (li.match_type === "material_conflict" && mr.length < 14) {
      mr.push({
        severity: "high",
        message: `Material conflict on ${li.matched_part_number} — narration disagrees with catalog finish package.`,
        source_cue: li.raw_description.slice(0, 90),
      });
    }
    if (
      li.match_type === "revision_conflict" &&
      !mr.some((m) => m.message.includes(li.matched_part_number)) &&
      mr.length < 14
    ) {
      mr.push({
        severity: "high",
        message: `Revision conflict on ${li.matched_part_number} — reconcile narrative revision tokens with active SKU release.`,
        source_cue: li.raw_description.slice(0, 90),
      });
    }
  });

  if (mr.length)
    groups.push({
      id: "material_revision",
      title: "D. Material & revision concerns",
      deltas: mr,
    });

  /** E · Historical */
  const hist: ReviewDeltaGroup["deltas"] = [];

  const strongHistorical =
    /\b(same\s+as\s+(?:the\s+)?previous\s+order|prior\s+hull|reference\s+build|traveler\s+packet|reuse\s+prior\b)/i.test(
      params.intake_semantic_lines.map((r) => r.raw_line).join("\n"),
    );

  params.intake_semantic_lines.forEach((row) => {
    if (
      row.classification === "historical_reference" ||
      row.semantic_secondary_labels.includes("historical_reference")
    ) {
      hist.push({
        severity: row.semantic_secondary_labels.includes("historical_reference")
          ? "medium"
          : "medium",
        message: `Historical dependency: excerpt references archived fabrication — (${row.raw_line.trim().slice(0, 120)}…); prior traveler packet should be consulted.`,
      });
    }
  });

  if (strongHistorical && !hist.length) {
    hist.push({
      severity: "medium",
      message:
        "Historical dependency: narration references legacy hull or order shorthand — planners should hydrate context from archival travelers.",
    });
  }

  if (hist.length)
    groups.push({
      id: "historical_dependencies",
      title: "E. Historical dependencies",
      deltas: hist.slice(0, 10),
    });

  /** Drop empty deltas — already filtered above */
  if (!groups.length) {
    groups.push({
      id: "missing_information",
      title: "A. Missing information",
      deltas: [
        {
          severity: "low",
          message:
            "No automated briefing gaps surfaced in this excerpt — formal QA acknowledgement is still mandatory before release.",
        },
      ],
    });
  }

  return groups.map((g) => ({
    ...g,
    deltas: g.deltas.map((d) => ({
      ...d,
      message: d.message.replace(/\bdamped\b.*?floor/gi, "Low confidence match requires planner review."),
    })),
  }));
}
