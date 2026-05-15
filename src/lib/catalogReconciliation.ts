/**
 * Canonical catalog reconciliation vs narrative candidates (ERP-safe simulation).
 */

import type { MarineCatalogEntry } from "@/data/mockCatalog";
import { MOCK_MARINE_CATALOG } from "@/data/mockCatalog";
import type { AlternateMatch, PartMatchDecision } from "@/lib/partMatcher";
import type { PartRecord } from "@/lib/xlsxLoader";

export type CatalogMatchType =
  | "authoritative_match"
  | "semantic_match"
  | "revision_conflict"
  | "catalog_missing"
  | "material_conflict";

export type ConfidenceVisualization =
  | "authoritative"
  | "semantic"
  | "unresolved";

export type ReviewerRecommendationKind =
  | "confirm_revision"
  | "request_finalized_po"
  | "verify_shipping_destination"
  | "verify_material_substitution";

const REC_LABEL: Record<
  ReviewerRecommendationKind,
  string
> = {
  confirm_revision:
    "Confirm active engineering revision versus traveler before releasing cut files.",
  request_finalized_po:
    "Request finalized PO PDF with authoritative SKU revision block from customer.",
  verify_shipping_destination:
    "Verify shipping destination plus marina gate constraints with logistics.",
  verify_material_substitution:
    "Verify material substitution ladder (vinyl / quilting) before BOM commit.",
};

export type CatalogReconcileDecision = PartMatchDecision & {
  match_type: CatalogMatchType;
  confidence_visualization: ConfidenceVisualization;
  reviewer_recommendations: string[];
  canonical_title?: string;
  catalog_entry_revision?: string;
  suggested_list_price: number | null;
  match_reason_codes: string[];
};

function squash(s: string) {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

function tokenBag(text: string): Set<string> {
  return new Set(
    squash(text)
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const tok of a) if (b.has(tok)) inter++;
  const uni = a.size + b.size - inter;
  return uni ? inter / uni : 0;
}

/** Shared regex surface with legacy matcher for SKU harvesting. */
export function extractPotentialSkus(text: string): string[] {
  const upper = text.toUpperCase();
  const regex =
    /\b((?:IN|CS)[0-9]{2,5}(?:-[A-Z0-9]+)+|(?:IN|CS)[0-9]{3,6}[A-Z0-9-]*|(IN-CUSTOM\s+[A-Z0-9]+(?:\s+[A-Z0-9]+)*))\b/gi;
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = regex.exec(upper))) {
    found.add(m[1].replace(/\s+/g, " ").trim());
  }
  return Array.from(found);
}

export function canonicalSkuLookup(
  sku: string,
): MarineCatalogEntry | undefined {
  const key = sku.replace(/\s+/g, "").toUpperCase();
  return MOCK_MARINE_CATALOG.find(
    (row) => row.sku.replace(/\s+/g, "").toUpperCase() === key,
  );
}

function normalizeCatalogRevision(label: string): string {
  const m =
    /\bR\s*(\d+)\b/i.exec(label) ??
    /\bREV(?:ISION)?\.?\s*(\d+)/i.exec(label);
  return m?.[1] ? `R${m[1]}` : "";
}

function extractNarrativeRevisions(fullNarrLower: string): Set<string> {
  const revisions = new Set<string>();
  const add = (n: string) => revisions.add(`R${n}`);
  fullNarrLower.replace(/\br(\d+)\b/g, (_, num: string) => {
    add(num);
    return "";
  });
  fullNarrLower.replace(/\brevision\s*(\d+)\b/g, (_, num: string) => {
    add(num);
    return "";
  });
  fullNarrLower.replace(/\brev\s*(\d+)\b/g, (_, num: string) => {
    add(num);
    return "";
  });
  return revisions;
}

type MaterialCue = "honeycomb" | "double_diamond" | "diamond";

function narrativeMaterialCue(narrLow: string): MaterialCue[] {
  const cues: MaterialCue[] = [];
  if (/\bdouble\s+diamond\b/.test(narrLow)) cues.push("double_diamond");
  if (/\bdiamond\b/.test(narrLow) && !/\bdouble\s+diamond\b/.test(narrLow))
    cues.push("diamond");
  if (/\bhoneycomb\b/.test(narrLow)) cues.push("honeycomb");
  return cues;
}

function materialsCompatible(
  cues: MaterialCue[],
  catalogMats: string[],
  narrLow: string,
): boolean {
  if (!cues.length || !catalogMats.length) return true;
  const catJoined = squash(catalogMats.join(" "));
  /* Honeycomb fabrication vs quilting finish language */
  if (cues.includes("honeycomb")) {
    if (/\bdouble\s+diamond\b/.test(catJoined)) return false;
    if (!/\bhoneycomb\b/.test(catJoined) && /\bdiamond\b/.test(catJoined)) {
      return false;
    }
  }
  if (cues.includes("double_diamond")) {
    if (
      /\bhoneycomb\b/.test(catJoined) &&
      !/\bdouble\s+diamond\b/.test(catJoined)
    ) {
      return false;
    }
  }
  if (
    cues.includes("diamond") &&
    !cues.includes("double_diamond") &&
    /\bhoneycomb\b/.test(catJoined) &&
    !/\bdiamond\b/.test(catJoined)
  ) {
    return false;
  }
  if (
    cues.includes("double_diamond") &&
    /\bhoneycomb\b/.test(catJoined) &&
    !/\bdouble\s+diamond\b/.test(catJoined)
  ) {
    return false;
  }
  if (
    /\bdouble\s+diamond\b/.test(narrLow) &&
    /\bhoneycomb\b/.test(catJoined) &&
    !/\bdouble\s+diamond\b/.test(catJoined)
  ) {
    return false;
  }
  return true;
}

function semanticAliasScore(
  narrativeNorm: string,
  entry: MarineCatalogEntry,
): number {
  const hay = ` ${narrativeNorm} `;
  let score = 0;
  for (const alias of entry.aliases) {
    if (hay.includes(` ${alias} `)) {
      score = Math.max(score, 0.78);
    }
  }
  const bagN = tokenBag(narrativeNorm);
  const bagEntry = tokenBag(
    [entry.title, entry.sku, ...entry.aliases].join(" "),
  );
  score = Math.max(score, jaccard(bagN, bagEntry) * 0.95);
  return Math.min(1, score);
}

function pushRec(
  set: Set<ReviewerRecommendationKind>,
  kind: ReviewerRecommendationKind,
) {
  set.add(kind);
}

function recStrings(kinds: Set<ReviewerRecommendationKind>): string[] {
  return [...kinds].map((k) => `${k} · ${REC_LABEL[k]}`);
}

function spreadsheetHasSku(
  sku: string,
  sheet: PartRecord[],
): boolean {
  const up = sku.toUpperCase();
  return sheet.some(
    (row) =>
      row.partNumber.toUpperCase().replace(/\s+/g, "") ===
      up.replace(/\s+/g, ""),
  );
}

function visualizationFrom(
  type: CatalogMatchType,
  needs_review: boolean,
): ConfidenceVisualization {
  if (
    type === "revision_conflict" ||
    type === "material_conflict" ||
    type === "catalog_missing"
  ) {
    return "unresolved";
  }
  if (type === "authoritative_match" && !needs_review) {
    return "authoritative";
  }
  if (type === "semantic_match" && !needs_review) {
    return "semantic";
  }
  if (type === "semantic_match") {
    return "semantic";
  }
  /* authoritative + manufacturing gates */
  return needs_review ? "semantic" : "authoritative";
}

export function reconcileCandidateToCatalog(
  rawCandidate: string,
  spreadsheetCatalog: PartRecord[],
  opts?: {
    boat_model_hint?: string;
    shipping_context_hint?: "customer_requesting_marina" | "unknown";
    marine_lexicon_hits?: string[];
  },
): CatalogReconcileDecision {
  const trimmed = rawCandidate.trim();
  const marineLex = opts?.marine_lexicon_hits ?? [];
  const boatHintSlice = opts?.boat_model_hint ?? "";

  const empty: CatalogReconcileDecision = {
    matched_part_number: "",
    confidence: 0,
    needs_review: true,
    review_reason:
      "Line item surface empty — manufacturing cannot derive traveler scope.",
    alternate_matches: [],
    found_in_catalog: false,
    match_type: "catalog_missing",
    confidence_visualization: "unresolved",
    reviewer_recommendations: recStrings(
      new Set(["request_finalized_po"]),
    ),
    suggested_list_price: null,
    match_reason_codes: uniqReasonCodes(["catalog_gap"]),
  };

  if (!trimmed) return empty;

  const narrLow = squash(trimmed);
  const narrRevs = extractNarrativeRevisions(narrLow);
  const matCues = narrativeMaterialCue(narrLow);
  const recs = new Set<ReviewerRecommendationKind>();

  const skuTokens = extractPotentialSkus(trimmed);

  const sharedContextCodes: string[] = [];
  pushMarineLexiconReason(marineLex, sharedContextCodes);
  pushBoatModelContext(narrLow, boatHintSlice, sharedContextCodes);
  pushPriceReferenceReason(trimmed, sharedContextCodes);

  /* --- Branch: explicit SKU token --- */
  if (skuTokens.length) {
    for (const skuCode of skuTokens) {
      const marine = canonicalSkuLookup(skuCode);
      const inSpreadsheet = spreadsheetHasSku(skuCode, spreadsheetCatalog);

      if (!marine) {
        pushRec(recs, "request_finalized_po");
        return {
          matched_part_number: skuCode,
          confidence: 0.38,
          needs_review: true,
          review_reason:
            "Customer cited SKU absent from canonical mock marine catalog — ERP reconciliation required before job creation.",
          alternate_matches: topSemanticAlternates(narrLow, 4).map((row) => ({
            part_number: row.sku,
            confidence: Number(
              semanticAliasScore(narrLow, row).toFixed(3),
            ),
            reason: "Semantic alias overlap vs narrative (no authoritative hit).",
          })),
          found_in_catalog: inSpreadsheet,
          match_type: "catalog_missing",
          confidence_visualization: "unresolved",
          reviewer_recommendations: recStrings(recs),
          suggested_list_price: null,
          match_reason_codes: uniqReasonCodes([
            ...sharedContextCodes,
            "exact_sku_detected",
            "semantic_similarity",
            ...(inSpreadsheet ? (["workbook_catalog_hit"] as const) : []),
          ]),
        };
      }

      const catRev = normalizeCatalogRevision(marine.revision);
      let revisionConflict = false;
      if (catRev && narrRevs.size > 0) {
        const catNum = catRev.replace(/^R/i, "");
        const narrNums = [...narrRevs].map((r) => r.replace(/^R/i, ""));
        if (!narrNums.includes(catNum)) {
          revisionConflict = true;
        }
      }

      if (!marine.revision_active || marine.lifecycle === "obsolete") {
        pushRec(recs, "confirm_revision");
        pushRec(recs, "request_finalized_po");
        return {
          matched_part_number: marine.sku,
          confidence: 0.42,
          needs_review: true,
          review_reason: `Catalog row ${marine.sku} is flagged ${marine.lifecycle} / inactive revision — travelers cannot auto-release.`,
          alternate_matches: [],
          found_in_catalog: inSpreadsheet,
          match_type: "revision_conflict",
          confidence_visualization: "unresolved",
          reviewer_recommendations: recStrings(recs),
          canonical_title: marine.title,
          catalog_entry_revision: marine.revision,
          suggested_list_price: marine.pricing,
          match_reason_codes: uniqReasonCodes([
            ...sharedContextCodes,
            "exact_sku_detected",
            "mock_catalog_hit",
            "revision_token_match",
            ...(inSpreadsheet ? (["workbook_catalog_hit"] as const) : []),
          ]),
        };
      }

      const matOk = materialsCompatible(matCues, marine.materials, narrLow);
      if (!matOk) {
        pushRec(recs, "verify_material_substitution");
        return {
          matched_part_number: marine.sku,
          confidence: 0.51,
          needs_review: true,
          review_reason: `Material narrative (${matCues.join(", ") || "unspecified"}) diverges from catalog stipulation ${marine.materials.join(" / ") || "n/a"}.`,
          alternate_matches: [],
          found_in_catalog: inSpreadsheet,
          match_type: "material_conflict",
          confidence_visualization: "unresolved",
          reviewer_recommendations: recStrings(recs),
          canonical_title: marine.title,
          catalog_entry_revision: marine.revision,
          suggested_list_price: marine.pricing,
          match_reason_codes: uniqReasonCodes([
            ...sharedContextCodes,
            "exact_sku_detected",
            "mock_catalog_hit",
            "material_package_overlap",
            ...(inSpreadsheet ? (["workbook_catalog_hit"] as const) : []),
          ]),
        };
      }

      if (revisionConflict) {
        pushRec(recs, "confirm_revision");
        return {
          matched_part_number: marine.sku,
          confidence: 0.58,
          needs_review: true,
          review_reason:
            "Revision tokens in narrative disagree with catalog-active revision for this SKU — engineering must bless.",
          alternate_matches: [],
          found_in_catalog: inSpreadsheet,
          match_type: "revision_conflict",
          confidence_visualization: "unresolved",
          reviewer_recommendations: recStrings(recs),
          canonical_title: marine.title,
          catalog_entry_revision: marine.revision,
          suggested_list_price: marine.pricing,
          match_reason_codes: uniqReasonCodes([
            ...sharedContextCodes,
            "exact_sku_detected",
            "mock_catalog_hit",
            "revision_token_match",
            ...(inSpreadsheet ? (["workbook_catalog_hit"] as const) : []),
          ]),
        };
      }

      const isCustom = marine.sku.toUpperCase().includes("CUSTOM");
      const baseConf = isCustom ? 0.78 : 0.94;
      const workbookDriftMiss = !inSpreadsheet;
      const productionSignoff = marine.production_notes
        .toLowerCase()
        .includes("sign-off");
      const needs_review =
        isCustom ||
        workbookDriftMiss ||
        productionSignoff;

      if (opts?.shipping_context_hint === "customer_requesting_marina") {
        pushRec(recs, "verify_shipping_destination");
      }

      const reviewFragments: string[] = [];
      if (workbookDriftMiss) {
        reviewFragments.push(
          "Evaluator workbook row missing versus canonical SKU — refresh ERP BOM extract before syncing demand.",
        );
      }
      if (isCustom) {
        reviewFragments.push(
          "Custom fabrication SKU — secondary materials + pricing gate.",
        );
      } else if (productionSignoff) {
        reviewFragments.push(
          "Production notes mandate explicit manufacturing sign-off before release.",
        );
      } else if (needs_review) {
        reviewFragments.push(
          "Authoritative catalog tie-out still flagged for QA — verify traveler packet / production packet.",
        );
      }

      const explicitSkuCodes: string[] = [
        "exact_sku_detected",
        "mock_catalog_hit",
        ...(inSpreadsheet ? (["workbook_catalog_hit"] as const) : []),
        ...(narrRevs.size ? (["revision_token_match"] as const) : []),
        ...(matCues.length ? (["material_package_overlap"] as const) : []),
      ];

      return {
        matched_part_number: marine.sku,
        confidence: baseConf,
        needs_review,
        review_reason: needs_review ? reviewFragments.join(" ") : "",
        alternate_matches: familyAlternates(marine, narrLow),
        found_in_catalog: inSpreadsheet,
        match_type: "authoritative_match",
        confidence_visualization: visualizationFrom(
          "authoritative_match",
          needs_review,
        ),
        reviewer_recommendations: recStrings(recs),
        canonical_title: marine.title,
        catalog_entry_revision: marine.revision,
        suggested_list_price: marine.pricing,
        match_reason_codes: uniqReasonCodes([
          ...sharedContextCodes,
          ...explicitSkuCodes,
        ]),
      };
    }
  }

  /* --- Semantic alias reconciliation --- */
  const ranked = [...MOCK_MARINE_CATALOG]
    .map((row) => ({
      row,
      score: semanticAliasScore(narrLow, row),
    }))
    .filter((r) => r.score > 0.35)
    .sort((a, b) => b.score - a.score);

  const [best, second] = ranked;
  if (!best || best.score < 0.52) {
    pushRec(recs, "request_finalized_po");
    return {
      matched_part_number: trimmed.split(/\s+/)[0]?.toUpperCase() ?? "UNRESOLVED",
      confidence: Number((best?.score ?? 0.12).toFixed(2)),
      needs_review: true,
      review_reason:
        "No authoritative SKU token and insufficient alias overlap for manufacturing-safe tie-out.",
      alternate_matches: ranked.slice(0, 3).map((r) => ({
        part_number: r.row.sku,
        confidence: Number(r.score.toFixed(3)),
        reason: "Semantic similarity vs alias + title bundle",
      })),
      found_in_catalog: false,
      match_type: "catalog_missing",
      confidence_visualization: "unresolved",
      reviewer_recommendations: recStrings(recs),
      suggested_list_price: null,
      match_reason_codes: uniqReasonCodes([
        ...sharedContextCodes,
        "semantic_similarity",
        "catalog_gap",
        ...(best?.score ? (["alias_match"] as const) : []),
      ]),
    };
  }

  const ambiguous =
    second && Math.abs(best.score - second.score) < 0.07;

  if (!materialsCompatible(matCues, best.row.materials, narrLow)) {
    pushRec(recs, "verify_material_substitution");
    const inSheetMat = spreadsheetHasSku(best.row.sku, spreadsheetCatalog);
    return {
      matched_part_number: best.row.sku,
      confidence: Number((best.score * 0.82).toFixed(2)),
      needs_review: true,
      review_reason:
        "Semantic alias suggests SKU but finishing materials conflict with catalog record.",
      alternate_matches: ranked.slice(1, 4).map((r) => ({
        part_number: r.row.sku,
        confidence: Number(r.score.toFixed(3)),
        reason: "Alternate semantic neighbor",
      })),
      found_in_catalog: inSheetMat,
      match_type: "material_conflict",
      confidence_visualization: "unresolved",
      reviewer_recommendations: recStrings(recs),
      canonical_title: best.row.title,
      catalog_entry_revision: best.row.revision,
      suggested_list_price: best.row.pricing,
      match_reason_codes: uniqReasonCodes([
        ...sharedContextCodes,
        "semantic_similarity",
        "alias_match",
        "mock_catalog_hit",
        "material_package_overlap",
        ...(matCues.length ? (["material_package_overlap"] as const) : []),
        ...(inSheetMat ? (["workbook_catalog_hit"] as const) : []),
      ]),
    };
  }

  pushRec(recs, "confirm_revision");
  const needs_review = ambiguous || best.score < 0.72;
  const inSheetSem = spreadsheetHasSku(best.row.sku, spreadsheetCatalog);

  return {
    matched_part_number: best.row.sku,
    confidence: Number(Math.min(0.88, best.score).toFixed(2)),
    needs_review,
    review_reason: ambiguous
      ? "Multiple catalog neighbors within semantic deadband — planner must disambiguate."
      : "Needs catalog confirmation — reconcile SKU against traveler packet / production packet before releasing.",
    alternate_matches: ranked.slice(1, 4).map((r) => ({
      part_number: r.row.sku,
      confidence: Number(r.score.toFixed(3)),
      reason: "Semantic neighbor retained for ERP audit",
    })),
    found_in_catalog: inSheetSem,
    match_type: "semantic_match",
    confidence_visualization: visualizationFrom(
      "semantic_match",
      needs_review,
    ),
    reviewer_recommendations: recStrings(recs),
    canonical_title: best.row.title,
    catalog_entry_revision: best.row.revision,
    suggested_list_price: best.row.pricing,
    match_reason_codes: uniqReasonCodes([
      ...sharedContextCodes,
      "semantic_similarity",
      "alias_match",
      "mock_catalog_hit",
      ...(inSheetSem ? (["workbook_catalog_hit"] as const) : []),
    ]),
  };
}

function topSemanticAlternates(
  narrLow: string,
  take: number,
): MarineCatalogEntry[] {
  return [...MOCK_MARINE_CATALOG]
    .map((row) => ({
      row,
      score: semanticAliasScore(narrLow, row),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, take)
    .map((r) => r.row);
}

function familyAlternates(
  marine: MarineCatalogEntry,
  narrLow: string,
): AlternateMatch[] {
  const prefix = marine.sku.slice(0, 5).toUpperCase();
  return MOCK_MARINE_CATALOG.filter(
    (row) =>
      row.sku.toUpperCase().startsWith(prefix) &&
      row.sku !== marine.sku,
  )
    .slice(0, 3)
    .map((row) => ({
      part_number: row.sku,
      confidence: Number(
        semanticAliasScore(narrLow, row).toFixed(3),
      ),
      reason: "Same manufacturing family / revision-adjacent SKU",
    }));
}

function dedupeStrings(messages: string[]) {
  return [...new Set(messages.map((t) => t.trim()).filter(Boolean))];
}

function uniqReasonCodes(codes: string[]): string[] {
  return dedupeStrings(codes);
}

function pushBoatModelContext(
  narrLow: string,
  boatHint: string,
  codes: string[],
) {
  const hint = boatHint.trim().toLowerCase();
  if (!hint || hint.length < 3) return;
  const token = hint.split(/\s+/)[0];
  if (token && narrLow.includes(token)) {
    codes.push("boat_model_context_match");
  }
}

function pushMarineLexiconReason(
  marineLexiconHits: string[],
  codes: string[],
) {
  if (marineLexiconHits.length) codes.push("marine_lexicon_overlap");
}

function pushPriceReferenceReason(candidate: string, codes: string[]) {
  if (/\$\s*\d|unit\s*(?:price)?\s*[:$]?\s*\d/i.test(candidate)) {
    codes.push("price_reference_match");
  }
}

/**
 * Operational gates outside pure SKU reconciliation (marina shipments, ghost POs).
 */
export function detectOperationalBlockers(order: {
  shipping_address: string;
  shipping_notes: string;
  po_number: string;
  line_items: Array<{ match_type?: CatalogMatchType }>;
}): string[] {
  const blocks: string[] = [];
  const addr = `${order.shipping_address}`.trim();
  const notes = `${order.shipping_notes}`.trim();
  const marinaCue = /\b(marina|dock|berth|slip|mooring)\b/i.test(
    `${notes} ${addr}`,
  );

  if (marinaCue && addr.length < 14) {
    blocks.push(
      "Marina or dock-forwarding language surfaced without validated carrier street destination — outbound tender blocked.",
    );
  }

  if (!`${order.po_number}`.trim() && order.line_items.length > 0) {
    blocks.push(
      "PO unresolved while SKU demand populated — ERP cannot peg demand against contract waterfall.",
    );
  }

  const conflictLines = order.line_items.filter(
    (li) =>
      li.match_type === "revision_conflict" ||
      li.match_type === "material_conflict" ||
      li.match_type === "catalog_missing",
  );
  if (conflictLines.length) {
    blocks.push(
      `${conflictLines.length} manufacturing line(s) paused on SKU, revision, or fabrication mismatch — review traveler packets before ERP entry.`,
    );
  }

  return dedupeStrings(blocks);
}

export function aggregateCatalogReconciliationSummary(
  lines: Array<{
    match_type?: CatalogMatchType;
    confidence_visualization?: ConfidenceVisualization;
    needs_review?: boolean;
  }>,
): {
  authoritative_line_matches: number;
  semantic_line_matches: number;
  unresolved_manufacturing_ambiguities: number;
  operational_blockers: string[];
} {
  let authoritative = 0;
  let semantic = 0;
  let unresolved = 0;
  for (const li of lines) {
    const mt = li.match_type;
    if (!mt) continue;

    if (mt === "authoritative_match") authoritative++;
    else if (mt === "semantic_match") semantic++;

    const manufacturingAmbiguity =
      li.confidence_visualization === "unresolved" ||
      mt === "catalog_missing" ||
      mt === "revision_conflict" ||
      mt === "material_conflict" ||
      (mt === "semantic_match" && Boolean(li.needs_review));

    if (manufacturingAmbiguity) unresolved++;
  }

  return {
    authoritative_line_matches: authoritative,
    semantic_line_matches: semantic,
    unresolved_manufacturing_ambiguities: unresolved,
    operational_blockers: [],
  };
}
