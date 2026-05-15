import type { DraftLineItem, IntakeSemanticLine } from "@/lib/orderSchema";

const CODE_VOICE: Partial<Record<string, string>> = {
  marine_lexicon_overlap:
    "Marine upholstery vocabulary overlapped canonical component language.",
  boat_model_context_match:
    "Boat/hull wording matched planner context seeded for this job.",
  price_reference_match:
    "Detected commercial pricing shorthand — reconcile dollars with executed PO separately.",
  exact_sku_detected:
    "Narrative included an authoritative MPI/Vendor-style SKU cue.",
  semantic_similarity:
    "Semantic similarity compensated when SKU tokens drifted versus catalog aliases.",
  workbook_catalog_hit: "Evaluator workbook contains this SKU anchor.",
  workbook_catalog_miss:
    "Workbook lacked a deterministic row despite catalog tie — planners still reconcile.",
  catalog_gap:
    "Catalog fingerprint did not reconcile safely without manual planner tie-out.",
};

/** Explainability consumes line fields finalized before plaintext snapshot is persisted. */
type DraftLineItemExplainInput = Omit<DraftLineItem, "explainability_plain">;

/** Compact explainability prose for demos — deterministic codes + review voice */
export function buildSkuMatchExplainability(
  line: DraftLineItemExplainInput,
  intakeById: Map<string, IntakeSemanticLine>,
): string {
  const trace = line.semantic_trace_id ?
    intakeById.get(line.semantic_trace_id)
  : undefined;

  const reasonBits: string[] = [];

  if (/\brear|facing|backrest|seat|helm|jump|console|bench/i.test(line.raw_description))
    reasonBits.push(
      "Customer text cited seating hardware such as rear-facing or hinged assemblies that map to traveler language for this SKU family.",
    );

  if (
    trace?.marine_lexicon_hits?.length ||
    line.match_reason_codes.includes("marine_lexicon_overlap")
  )
    reasonBits.push(
      `Marine component terminology matched (${(trace?.marine_lexicon_hits ?? ["catalog lexicon"]).slice(0, 3).join(", ")}).`,
    );

  if (trace?.normalized_line) {
    const cue = trace.normalized_line.replace(/\s+/g, " ").trim().slice(0, 90);
    if (cue.length > 8)
      reasonBits.push(`Alias scaffolding pulled from condensed matcher text (“${cue}…”).`);
  }

  for (const code of line.match_reason_codes) {
    const v = CODE_VOICE[code];
    if (v) reasonBits.push(v);
    else reasonBits.push(`Signal ${code.replace(/_/g, " ")} surfaced during deterministic reconcile.`);
  }

  const boat = trace?.normalized_line.includes("hull") || /\bhull\b/i.test(line.raw_description);
  if (
    boat ||
    line.match_reason_codes.includes("boat_model_context_match")
  )
    reasonBits.push("Hull or yacht-series references grounded context for interpreting trim packages.");

  if (/\brevision|\br\s*\d|bracket\b/i.test(line.raw_description))
    reasonBits.push("Revision or bracket wording was echoed from the customer excerpt.");

  if (/\bhoneycomb|diamond|quilt|welting|piping\b/i.test(line.raw_description))
    reasonBits.push("Material or quilting finish cues tethered narration to BOM-adjacent metadata.");

  if (/\b(previous|prior|last)\s+order\b|\btraveler\b/i.test(line.raw_description))
    reasonBits.push("Historical fabrication references remind planners to open legacy travelers.");

  reasonBits.push(`Catalog attribution: ${line.catalog_source}.`);

  const viz = line.confidence_visualization ?? "semantic";
  const reviewCue =
    line.needs_review ?
      viz === "authoritative"
        ? " QA still insists on workbook sign-off even when confidence reads authoritative."
        : ` Review required: ${line.review_reason}`
    : "";

  const deduped = [...new Set(reasonBits)].filter(Boolean);
  const body = `${deduped.slice(0, 6).join(" ")}${deduped.length > 6 ? " Additional reconcile codes remain listed on the row." : ""}`;
  const exampleTone = `${body.trim()}${reviewCue}`;
  return exampleTone.replace(/\s+/g, " ").trim();
}
