/**
 * Staged semantic intake: normalize → classify → extract candidates → (external) SKU match → review gates.
 * Only routing confidence is boosted by marine lexicon; SKU scores come exclusively from catalog matching.
 */

import { randomUUID } from "node:crypto";

export const MARINE_COMPONENT_LEXICON = [
  "rear facing seat",
  "hinged backrest",
  "coaming panels",
  "coaming panel",
  "extended console",
  "side armrests",
  "side armrest",
  "single helm seats",
  "helm seats",
  "helm seat",
  "knee pad console",
  "knee pad",
  "jump seats",
  "jump seat",
  "center console",
  "transom seat",
  "bow cushions",
  "bow cushion",
  "aft facing seat",
  "aft facing",
  "dive door",
  "coaming",
] as const;

const LEXICON_SORTED = [...MARINE_COMPONENT_LEXICON].sort(
  (a, b) => b.length - a.length,
);

const FILLER_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "for",
  "with",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "please",
  "pls",
  "just",
  "also",
  "like",
  "that",
  "this",
  "we",
  "you",
  "all",
]);

const UNCERTAINTY_TRIGGERS: Array<{ re: RegExp; flag: string; note: string }> =
  [
    {
      re: /\bprevious\s+order\b|\bprior\s+order\b|\blast\s+order\b|\blast\s+time\b|\bsame\s+as\s+before\b/i,
      flag: "references_previous_order",
      note: "References a prior order — verify materials against archived traveler, not narration alone.",
    },
    {
      re: /\bunsure\b|\bnot\s+fully\s+sure\b|\bnot\s+sure\b|\btbd\b|\bto\s+be\s+determined\b/i,
      flag: "customer_uncertainty_language",
      note: "Customer expressed uncertainty — confirm specs before SKU lock-in.",
    },
    {
      re: /\bmaybe\b|\bmight\b|\bcould\b|\bpossibly\b/i,
      flag: "speculative_language",
      note: "Speculative wording — hold routing until clarified.",
    },
    {
      re: /\bconfirm\b|\bneed\s+(?:you\s+to\s+)?confirm\b|\bplease\s+verify\b|\bdouble[\s-]?check\b/i,
      flag: "requires_confirmation",
      note: "Explicit confirmation requested — planner sign-off needed.",
    },
    {
      re: /\bwaiting\s+(?:on|for)\b|\bpending\b/i,
      flag: "blocked_waiting",
      note: "Outstanding dependency noted in thread.",
    },
    {
      re: /\bif\s+available\b|\bwhen\s+available\b|\bstock\s+(?:depending|permits)/i,
      flag: "availability_conditional",
      note: "Conditional on availability — may affect substitutions.",
    },
  ];

const SKU_LINE_PATTERN =
  /\b(?:IN|CS)[0-9]{2,5}[A-Z0-9-]*(?:\s+[A-Z0-9-]+)?\b/i;

const EMAIL_METADATA_LINE =
  /^(subject|from|to|sent|date|message|fwd|fw|cc|bcc)\s*[:\s]/i;

const SHIPPING_LINE =
  /\b(?:ship(?:ping)?(?:\s+to)?|marina|dock|freight|carrier|deliver(?:y)?|send\s+(?:directly\s+)?to|dropship)\b/i;

const MATERIAL_LINE =
  /\b(?:vinyl|piping|welting|thread|stitch(?:ing)?|top\s*stitch|quilt(?:ing)|material\s+finish|fabric|color\b|accent)\b|\b#\s*[a-z0-9]{3,}|10200-|hit-\d+/i;

const REVISION_LINE =
  /\b(?:revision|rev\.?\s*\d+|change\s+order|r\d\b|engineering\s+revision)\b/i;

/** Prior-build / cross-hull comparison language — must not enter SKU matching. */
export const HISTORICAL_BUILD_REFERENCE_LINE_RE =
  /\bprevious\s+reference\s+build\b|\bsimilar\s+to\s+hull\b|\bfrom\s+earlier\s+(?:this\s+year)?\b|\bearlier\s+this\s+year\b|\bsame\s+as\s+(?:the\s+)?previous\s+order\b|\bout\s+prior\b|\bout\s+prior\s+order\b|\breuse\b.*(?:\bprior\s+order\b|BCM-\d{4})/i;

const PRIOR_ORDER_NUMERIC_RE =
  /\bprior\s+order\b[\s:]*(?:\d{2}\s*[-–]\s*\d{2}|\d{2,3})\b/i;

/** Cat / sportfish hull anecdotes like “41 Cat Hull 198 from earlier…”. */
const HULL_YEAR_ANECDOTE_RE =
  /\b\d{1,3}\s+cat\s+hull\b.*\bearlier\b|\bhull\b.{0,24}\d{3}.{0,40}\bearlier\b/i;

/** Customer / ops chatter that should stay out of SKU demand. */
const OPS_BLOCKER_LINE_RE =
  /\bwaiting\s+on\s+(?:the\s+)?customer\b|\bfinal\s+po\s+(?:still\s+|not\s+)?(?:issued|received)\b|\bpending\s+customer\s+(?:sign[\s-]?off|approval)\b|\bpricing\s+(?:quote\s+)?only\b|\bquote\s+(?:requested|only)\b|\bis\s+(?:only\s+)?a\s+pricing\s+request\b|\bpricing\s+request\b.*\bonly\b/i;

const MATERIAL_PRIOR_ORDER_RE =
  /\b(previous|prior)\s+order\b|\bout\s+prior\b|\bout\s+prior\s+order\b|\bfrom\s+(?:the\s+|our\s+)?(?:last|prior|previous)\s+order\b/i;

/** Secondary taxonomy tag layered on dominant classification — never routed to SKU matcher alone. */
export const SEM_SECONDARY_HISTORICAL = "historical_reference";

export type LineSemanticClass =
  | "line_item_candidate"
  | "material_instruction"
  | "shipping_note"
  | "uncertainty_note"
  | "revision_note"
  | "historical_reference"
  | "metadata"
  | "ignore";

export type ClassifiedLine = {
  /** Stable row id for UI keys */
  id: string;
  raw_line: string;
  normalized_line: string;
  classification: LineSemanticClass;
  /** How confident we are this line BELONGS in this semantic bucket (not SKU score). */
  classifier_confidence: number;
  marine_lexicon_hits: string[];
  uncertainty_flags: string[];
  classifier_notes: string[];
  /** Planner overlays (e.g. historical_reference on material_instruction). */
  semantic_secondary_labels: string[];
  candidate_text_for_match?: string;
};

function fusedLineSignals(raw_line: string, normalized_line: string): string {
  return `${raw_line}\n${normalized_line}`;
}

function isStandaloneHistoricalReferenceLine(
  fused: string,
  skuPresent: boolean,
): boolean {
  if (skuPresent) return false;
  return (
    HISTORICAL_BUILD_REFERENCE_LINE_RE.test(fused) ||
    PRIOR_ORDER_NUMERIC_RE.test(fused) ||
    HULL_YEAR_ANECDOTE_RE.test(fused)
  );
}

function expandAbbreviations(input: string): string {
  let s = input;
  const pairs: Array<[RegExp, string]> = [
    [/\bw\/\s*/gi, "with "],
    [/\bw\/o\b/gi, "without "],
    [/\bmfr\b\.?/gi, "manufacturer "],
    [/\bapprox\b\.?/gi, "approximately "],
    [/(\d+)\s*"?\s*\bext\b/gi, "$1 extended"],
    [/\bext\b\s+console/gi, "extended console"],
    [/\bknee\s+pad\s+console/gi, "knee pad console"],
    [/\bqty\b\.?/gi, "quantity "],
    [/\bpkgs?\b\.?/gi, "pieces "],
    [/\bpcs?\b\.?/gi, "pieces "],
  ];
  for (const [re, repl] of pairs) s = s.replace(re, repl);
  return s;
}

/** Stage 1 — narrative normalization */
export function normalizeIntakeLine(line: string): string {
  let s = line.trim();
  if (!s) return "";
  s = expandAbbreviations(s);
  s = s.toLowerCase();
  /* Bullets / enumerators */
  s = s.replace(/^[\s-*•]+\d*[\).\s]+/, "").replace(/^[\s-*•]+\s*/, "");
  s = s.replace(/[^\p{L}\p{N}\s#/%-]/gu, " ");
  s = s.replace(/\s+/g, " ").trim();
  const tokens = s.split(/\s+/).filter(
    (t) => t.length > 1 && !FILLER_WORDS.has(t),
  );
  return tokens.join(" ");
}

export function extractMarineLexiconHits(normalized: string): string[] {
  const hits: string[] = [];
  const hay = ` ${normalized} `;
  for (const phrase of LEXICON_SORTED) {
    if (hay.includes(` ${phrase} `)) hits.push(phrase);
  }
  return hits;
}

function collectUncertaintySignals(
  raw: string,
  normalized: string,
): Pick<ClassifiedLine, "uncertainty_flags" | "classifier_notes"> {
  const fused = `${raw}\n${normalized}`;
  const flags: string[] = [];
  const notes: string[] = [];
  for (const { re, flag, note } of UNCERTAINTY_TRIGGERS) {
    if (re.test(fused)) {
      flags.push(flag);
      notes.push(note);
    }
  }
  return { uncertainty_flags: flags, classifier_notes: notes };
}

/** Stage 2 — semantic classification (single dominant label per line). */
export function classifyIntakeLine(
  raw_line: string,
  normalized_line: string,
): Omit<ClassifiedLine, "id"> {
  const raw = raw_line.trim();
  const norm = normalized_line.trim();
  const { uncertainty_flags, classifier_notes } = collectUncertaintySignals(
    raw_line,
    norm,
  );

  const marineHits = extractMarineLexiconHits(norm);
  const skuPresent = SKU_LINE_PATTERN.test(raw) || SKU_LINE_PATTERN.test(norm);
  const fused = fusedLineSignals(raw_line, norm);
  const semantic_secondary_labels: string[] = [];

  if (!norm || norm.length < 2) {
    return {
      raw_line,
      normalized_line: norm,
      classification: "ignore",
      classifier_confidence: 0.95,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
    };
  }

  if (
    /^(hi|hello|hey|thanks|thank you)[\s,!.]*$/i.test(raw) ||
    /^--+$/i.test(raw) ||
    /^\s*end\s+of\s+excerpt\s*$/i.test(raw)
  ) {
    return {
      raw_line,
      normalized_line: norm,
      classification: "ignore",
      classifier_confidence: 0.9,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
    };
  }

  if (EMAIL_METADATA_LINE.test(raw) || EMAIL_METADATA_LINE.test(norm)) {
    return {
      raw_line,
      normalized_line: norm,
      classification: "metadata",
      classifier_confidence: 0.92,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
    };
  }

  if (SHIPPING_LINE.test(norm) || SHIPPING_LINE.test(raw)) {
    return {
      raw_line,
      normalized_line: norm,
      classification: "shipping_note",
      classifier_confidence: 0.88,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
    };
  }

  if (OPS_BLOCKER_LINE_RE.test(fused) && raw.length < 320) {
    classifier_notes.push(
      "Operational / quoting gate language — planners only, exclude from SKU demand.",
    );
    return {
      raw_line,
      normalized_line: norm,
      classification: "uncertainty_note",
      classifier_confidence: 0.89,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
      candidate_text_for_match: norm.length > 510 ? `${norm.slice(0, 510)}…` : norm,
    };
  }

  if (REVISION_LINE.test(norm) && !marineHits.length && !skuPresent) {
    return {
      raw_line,
      normalized_line: norm,
      classification: "revision_note",
      classifier_confidence: 0.85,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
    };
  }

  /**
   * Material / finish narration — excludes lines that clearly describe a SKU component phrase.
   */

  /**
   * Material/finish narration that explicitly ties to archived orders — SKU matcher skips.
   * Example: “Use the same primary vinyl from our previous order”.
   */
  if (
    MATERIAL_LINE.test(norm) &&
    !skuPresent &&
    MATERIAL_PRIOR_ORDER_RE.test(fused)
  ) {
    classifier_notes.push(
      "Finish/material language references archived fabrication records — reconcile traveler before SKU lock.",
    );
    semantic_secondary_labels.push(SEM_SECONDARY_HISTORICAL);
    return {
      raw_line,
      normalized_line: norm,
      classification: "material_instruction",
      classifier_confidence: 0.87,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
      candidate_text_for_match: norm.length > 510 ? `${norm.slice(0, 510)}…` : norm,
    };
  }

  if (
    isStandaloneHistoricalReferenceLine(
      fused,
      skuPresent,
    )
  ) {
    classifier_notes.push(
      "Prior hull / archived order reference detected — retains planner narrative only.",
    );
    return {
      raw_line,
      normalized_line: norm,
      classification: "historical_reference",
      classifier_confidence: 0.9,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
      candidate_text_for_match: norm.length > 510 ? `${norm.slice(0, 510)}…` : norm,
    };
  }

  if (
    MATERIAL_LINE.test(norm) &&
    !skuPresent &&
    marineHits.length === 0 &&
    !/\bcustom\s+(?:material|piping)\b/i.test(norm)
  ) {
    const strongProductShape =
      /\b(?:rear|aft|jump|helm|helm|bow|transom)\b|\bpanels?\b|\bcushions?\b/.test(
        norm,
      );
    if (!(strongProductShape && /\b(primary|accent|piping)\b/i.test(norm))) {
      return {
        raw_line,
        normalized_line: norm,
        classification: "material_instruction",
        classifier_confidence: 0.86,
        marine_lexicon_hits: marineHits,
        uncertainty_flags,
        classifier_notes,
        semantic_secondary_labels,
      };
    }
  }

  /** Pure hesitation without product noun */
  if (uncertainty_flags.length && marineHits.length === 0 && !skuPresent) {
    return {
      raw_line,
      normalized_line: norm,
      classification: "uncertainty_note",
      classifier_confidence: 0.84,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
    };
  }

  /** Stage line-item ladder */
  let classification: LineSemanticClass = "ignore";
  let classifier_confidence = 0.48;

  if (skuPresent) {
    classification = "line_item_candidate";
    classifier_confidence = Math.max(classifier_confidence, 0.94);
    classifier_notes.push(
      "Explicit internal-style SKU fragment detected — treated as BOM candidate.",
    );
  }

  if (marineHits.length) {
    classification = "line_item_candidate";
    const boost =
      skuPresent ?
        Math.min(
          classifier_confidence + 0.04,
          0.99,
        )
      /* Marine lexicon candidate boost (routing only): */
      : Math.min(0.82 + marineHits.length * 0.04, 0.93);
    classifier_confidence = Math.max(classifier_confidence, boost);
    classifier_notes.push(
      `Marine component cues matched: ${marineHits.join(", ")} — SKU matching still catalog-grounded.`,
    );
  }

  const looksEnumerated =
    /^(?:\(?\s*\d+[\).\s]+)/.test(raw) ||
    /(?:quantity|qty|unit)\s*[:\-=]\s*\d+/i.test(raw);

  if (
    norm.length >= 24 &&
    (looksEnumerated || /\b(?:set|seat|panel|console|cushions?)\b/.test(norm))
  ) {
    if (classification === "ignore") {
      classification = "line_item_candidate";
      classifier_confidence = Math.max(classifier_confidence, 0.62);
    }
  }

  if (classification === "ignore") {
    return {
      raw_line,
      normalized_line: norm,
      classification: "ignore",
      classifier_confidence: 0.72,
      marine_lexicon_hits: marineHits,
      uncertainty_flags,
      classifier_notes,
      semantic_secondary_labels,
    };
  }

  /** Stage 3 — candidate extraction string for matcher */
  const candidate_text_for_match =
    skuPresent ?
      `${raw.trim().slice(0, 560)}`.replace(/\s+/g, " ")
    : norm.length > 510 ? `${norm.slice(0, 510)}…` : (
        norm || raw.trim()
      ).replace(/\s+/g, " ");

  return {
    raw_line,
    normalized_line: norm,
    classification,
    classifier_confidence,
    marine_lexicon_hits: marineHits,
    uncertainty_flags,
    classifier_notes,
    semantic_secondary_labels,
    candidate_text_for_match,
  };
}

/** Stage 1–3 for pasted / narrative rows */
export function runSemanticStaging(rawLines: string[]): ClassifiedLine[] {
  return rawLines.filter((l) => l.trim()).map((raw_line) => {
    const normalized_line = normalizeIntakeLine(raw_line);
    const core = classifyIntakeLine(raw_line, normalized_line);
    return { ...core, id: `sem-${randomUUID()}` };
  });
}

/** Scripted PO rows with explicit SKUs stay on BOM rails even if lexical classification slips. */
export function classifyStructuralDraftLine(
  raw_description: string,
  index: number,
): ClassifiedLine {
  const normalized_line = normalizeIntakeLine(raw_description);
  const base = classifyIntakeLine(raw_description, normalized_line);
  const skuHard =
    SKU_LINE_PATTERN.test(raw_description) ||
    /\bIN-CUSTOM\b/i.test(raw_description) ||
    /\bCS\d/i.test(raw_description);

  let row: Omit<ClassifiedLine, "id"> = { ...base };
  let candidate_text =
    row.candidate_text_for_match?.trim() ||
    normalized_line.trim().slice(0, 512) ||
    raw_description.trim().slice(0, 560);

  if (skuHard) {
    if (row.classification !== "line_item_candidate") {
      row = {
        ...row,
        classification: "line_item_candidate",
        classifier_confidence: Math.max(row.classifier_confidence, 0.95),
      };
      row.classifier_notes = [
        ...row.classifier_notes,
        "Structured PO SKU token overrides narrative-only classification drift.",
      ];
    }
    candidate_text = raw_description.trim().slice(0, 560);
  }

  return {
    ...row,
    candidate_text_for_match: candidate_text,
    id: `struct-${index}-${randomUUID()}`,
  };
}

/** Applies uncertainty damping to matcher confidence — never raises catalog confidence based on narration. */
export function applyUncertaintyDamping(
  catalogConfidence: number,
  uncertaintyFlags: string[],
): number {
  if (!uncertaintyFlags.length) return Number(catalogConfidence.toFixed(3));
  const penalty = Math.min(0.12 * uncertaintyFlags.length, 0.42);
  return Number(Math.max(0.04, catalogConfidence - penalty).toFixed(3));
}


