import type { PartRecord } from "@/lib/xlsxLoader";

export type AlternateMatch = {
  part_number: string;
  confidence: number;
  reason: string;
};

export type PartMatchDecision = {
  matched_part_number: string;
  confidence: number;
  needs_review: boolean;
  review_reason: string;
  alternate_matches: AlternateMatch[];
  found_in_catalog: boolean;
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "pcs",
  "pc",
  "style",
  "revision",
  "rev",
]);

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .replace(/[^a-z0-9#]+/g, " ")
    .split(/\s+/g)
    .map((token) =>
      token.length > 1 || /\d/.test(token) ? token : "",
    )
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t));
}

function extractRevisionTokens(text: string): string[] {
  const normalized = normalizeText(text);
  const revisions: string[] = [];
  normalized.replace(/\br(\d+)\b/g, (_, n: string) => {
    revisions.push(`r${n}`);
    return "";
  });
  normalized.replace(/\brevision\s*(\d+)\b/g, (_, n: string) => {
    revisions.push(`r${n}`);
    return "";
  });
  return revisions;
}

function extractStyleCue(text: string): "honeycomb" | "diamond" | undefined {
  const n = normalizeText(text);
  if (n.includes("honeycomb")) return "honeycomb";
  if (n.includes("diamond")) return "diamond";
  return undefined;
}

function extractStyleCueFromPart(style: string): "honeycomb" | "diamond" | undefined {
  const n = normalizeText(style);
  if (n.includes("honeycomb")) return "honeycomb";
  if (n.includes("diamond")) return "diamond";
  return undefined;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const token of a) {
    if (b.has(token)) inter++;
  }
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

function substringBonus(raw: string, description: string): number {
  const r = normalizeText(raw);
  const d = normalizeText(description);
  if (d.length < 12) return 0;
  const slice = d.slice(0, 48);
  if (slice.length > 8 && r.includes(slice)) return 0.08;
  return 0;
}

function normalizePartCodes(text: string): string[] {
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

function fuzzyScore(
  rawDescription: string,
  part: PartRecord,
): { score: number; debug: Record<string, number> } {
  const rawTokens = new Set(tokenize(rawDescription));
  const partBag = [
    part.description,
    part.partNumber.replace(/-/g, " "),
    part.revisionNotes,
  ].join(" ");
  const partTokens = new Set(tokenize(partBag));

  let score = jaccard(rawTokens, partTokens);

  score += substringBonus(rawDescription, part.description);
  score = Math.min(1, score + (part.partNumber.length > 6 ? 0.03 : 0));

  const styleRaw = extractStyleCue(rawDescription);
  const stylePart = extractStyleCueFromPart(part.style);
  if (styleRaw && stylePart && styleRaw !== stylePart) score -= 0.18;

  const revRaw = new Set(extractRevisionTokens(rawDescription));
  const revPartNotes = extractRevisionTokens(part.revisionNotes);
  if (revRaw.size && revPartNotes.length) {
    const hasOverlap = [...revRaw].some((r) =>
      revPartNotes.includes(r),
    );
    if (!hasOverlap && revRaw.size) score -= 0.12;
  }

  score = Math.max(0, Math.min(1, score));

  return { score, debug: { base: score } };
}

export function lookupPartByExactCode(
  code: string,
  catalog: PartRecord[],
): PartRecord | undefined {
  const normalized = code.toUpperCase().trim();
  return catalog.find(
    (part) =>
      part.partNumber.toUpperCase() === normalized ||
      part.partNumber.toUpperCase().replace(/\s+/g, "") ===
        normalized.replace(/\s+/g, ""),
  );
}

function factoryGuessFromCustomer(customerName?: string): string | undefined {
  if (!customerName) return undefined;
  const lowered = normalizeText(customerName);
  if (lowered.includes("invincible")) return "invincible";
  if (lowered.includes("costa")) return "costa";
  if (lowered.includes("tideline")) return "tideline";
  return undefined;
}

function boostForFactory(customerName: string | undefined, part: PartRecord) {
  const guess = factoryGuessFromCustomer(customerName);
  const factory = normalizeText(part.factory);
  if (!guess || !factory) return 0;
  if (factory.includes(guess)) return 0.05;
  return -0.02;
}

function boostForBoatModel(boatModel: string | undefined, part: PartRecord) {
  if (!boatModel) return 0;
  const bmCustomer = normalizeText(boatModel);
  const bmPart = normalizeText(part.boatModel);
  if (!bmPart) return 0;
  const tokensCustomer = bmCustomer.split(/[^a-z0-9]+/).filter(Boolean);
  const overlap = tokensCustomer.some((tok) =>
    bmPart.includes(tok),
  );
  return overlap ? 0.04 : -0.01;
}

function confidenceBucketLabel(value: number) {
  if (value >= 0.9) return "exact / high";
  if (value >= 0.7) return "likely match";
  if (value >= 0.4) return "ambiguous";
  return "no reliable catalog match";
}

export function chooseBestPartMatch(
  rawDescription: string,
  catalog: PartRecord[],
  context?: { customer_name?: string; boat_model?: string },
): PartMatchDecision {
  const trimmed = rawDescription.trim();
  if (!trimmed) {
    return {
      matched_part_number: "",
      confidence: 0,
      needs_review: true,
      review_reason:
        "Line item description missing — planner must derive from source document manually.",
      alternate_matches: [],
      found_in_catalog: false,
    };
  }

  const codes = normalizePartCodes(trimmed);
  if (codes.length) {
    for (const code of codes) {
      const candidate = lookupPartByExactCode(code, catalog);
      let confidence =
        candidate && substringBonus(trimmed, candidate.description) >= 0.05
          ? 0.94
          : candidate
            ? 0.92
            : null;

      if (candidate && confidence !== null) {
        confidence += boostForFactory(context?.customer_name, candidate);
        confidence += boostForBoatModel(context?.boat_model, candidate);
        const styleRaw = extractStyleCue(trimmed);
        const stylePart = extractStyleCueFromPart(candidate.style);
        if (styleRaw && stylePart && styleRaw !== stylePart) {
          confidence -= 0.15;
        }
        confidence = Math.max(0.05, Math.min(1, confidence));

        const reasons: string[] = [];
        if (!candidate.description) {
          reasons.push(
            "Catalog row missing descriptive text — descriptions should be verified visually.",
          );
        }

        const isCustomSku =
          candidate.partNumber.toUpperCase().includes("CUSTOM");

        const revOverlapIssue = (() => {
          const revRaw = new Set(extractRevisionTokens(trimmed));
          const revPart = new Set([
            ...extractRevisionTokens(candidate.revisionNotes),
            ...extractRevisionTokens(candidate.partNumber),
          ]);
          const hasRevSignal = [...revRaw].some((tok) =>
            [...revPart].includes(tok),
          );
          const partHasDifferentRev =
            revRaw.size > 0 &&
            Boolean(candidate.revisionNotes) &&
            !hasRevSignal;
          return partHasDifferentRev;
        })();

        if (isCustomSku) {
          confidence = Math.min(confidence, 0.74);
          reasons.push(
            "Custom material SKU — validate secondary colors, piping, and pricing approvals.",
          );
        }

        if (revOverlapIssue && !isCustomSku) {
          confidence -= 0.08;
          reasons.push(
            "Revision cues on the PO may differ from revision notes catalog entry — engineer must confirm active revision.",
          );
        }

        const similarParts = catalog
          .filter(
            (p) =>
              p.partNumber.slice(0, 5).toUpperCase() ===
                candidate.partNumber.slice(0, 5).toUpperCase() &&
              p.partNumber.toUpperCase() !== candidate.partNumber.toUpperCase(),
          )
          .slice(0, 4);

        if (similarParts.length) {
          reasons.push(
            "Similar base family exists in catalog — watch for inadvertent swaps between revision variants.",
          );
        }

        const needs_review =
          isCustomSku ||
          confidence < 0.89 ||
          similarParts.length > 1 ||
          revOverlapIssue;

        const review_reason = needs_review
          ? reasons.filter(Boolean).join(" ") ||
            "Exact catalog hit still requires sanity check before fabrication."
          : "";

        const alternate_matches: AlternateMatch[] = [];

        similarParts.forEach((p) => {
          const { score } = fuzzyScore(trimmed, p);
          if (score > 0.35) {
            alternate_matches.push({
              part_number: p.partNumber,
              confidence: Number(score.toFixed(3)),
              reason: "Same family / partial token overlap versus PO text.",
            });
          }
        });

        return {
          matched_part_number: candidate.partNumber,
          confidence,
          needs_review,
          review_reason,
          alternate_matches,
          found_in_catalog: true,
        };
      }

      if (!candidate) {
        return {
          matched_part_number: code,
          confidence: Math.min(
            trimmed.toUpperCase().includes("CUSTOM") ? 0.55 : 0.68,
            0.92,
          ),
          needs_review: true,
          review_reason:
            "Customer supplied explicit sku not found in bundled reference file — importer must reconcile against authoritative ERP BOM.",
          alternate_matches: [],
          found_in_catalog: false,
        };
      }
    }
  }

  const scored = catalog.map((part) => {
    const { score } = fuzzyScore(trimmed, part);
    let adjusted = score;
    adjusted += boostForFactory(context?.customer_name, part);
    adjusted += boostForBoatModel(context?.boat_model, part);
    adjusted = Math.max(0, Math.min(1, adjusted));
    return { part, score: adjusted };
  });

  scored.sort((a, b) => b.score - a.score);
  const [first, second] = scored;

  const topScore = first?.score ?? 0;

  if (!first || topScore < 0.4) {
    return {
      matched_part_number: trimmed.split(/\s+/)[0]?.toUpperCase() ?? trimmed,
      confidence: Number(topScore.toFixed(2)),
      needs_review: true,
      review_reason:
        `${confidenceBucketLabel(topScore)} — no confident catalog linkage; manual SKU assignment required.`,
      alternate_matches: scored
        .filter((_, idx) => idx > 0 && idx <= 4)
        .map((candidate) => ({
          part_number: candidate.part.partNumber,
          confidence: Number(candidate.score.toFixed(3)),
          reason: "Potential fuzzy similarity (token overlap)",
        })),
      found_in_catalog: false,
    };
  }

  const ambiguousCluster =
    second && Math.abs(first.score - second.score) < 0.08 && first.score > 0.5;

  const confidenceRounded = Number(first.score.toFixed(2));
  const needs_review = confidenceRounded < 0.7 || !!ambiguousCluster;
  const alternate_matches =
    ambiguousCluster || confidenceRounded >= 0.4
      ? scored.slice(1, 4).map((candidate) => ({
          part_number: candidate.part.partNumber,
          confidence: Number(candidate.score.toFixed(3)),
          reason: ambiguousCluster
            ? "Alternative candidate scored within ambiguity window."
            : "Secondary candidate retained for auditing.",
        }))
      : [];

  const bucket = confidenceBucketLabel(confidenceRounded);
  let review_reason = "";

  if (ambiguousCluster) {
    review_reason =
      "Multiple catalog rows overlap — human must pick among alternates.";
  } else if (confidenceRounded < 0.7) {
    review_reason = `${bucket} fuzzy match (${Math.round(confidenceRounded * 100)}% confidence)`;
  }

  return {
    matched_part_number: first.part.partNumber,
    confidence: confidenceRounded,
    needs_review,
    review_reason,
    alternate_matches,
    found_in_catalog: true,
  };
}
