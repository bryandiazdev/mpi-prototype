/** ERP-friendly entity surfacing separate from SKU reconciliation. */

import type { ExtractedOrderEntities } from "@/lib/orderSchema";

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december";

function squash(s: string) {
  return s.replace(/\s+/g, " ").trim();
}

function stripQuotedEmailFragments(text: string): string {
  return text
    .replace(/<[^>]+>/g, " ")
    .replace(/\([^)]*@[^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function titleCaseWords(s: string): string {
  return s
    .split(/\s+/)
    .map((w) =>
      w.length ? `${w.charAt(0).toUpperCase()}${w.slice(1).toLowerCase()}` : w,
    )
    .join(" ");
}

function parseVerbalDate(chunk: string): string {
  const m = new RegExp(
    `\\b(${MONTHS})\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`,
    "i",
  ).exec(chunk);
  if (m) {
    return `${titleCaseWords(m[1])} ${m[2]}, ${m[3]}`;
  }
  const num = /\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\b/.exec(chunk);
  return num?.[1] ? num[1] : "";
}

function looksLikeNegPoContext(text: string): boolean {
  return /no\s+p\.?o\.?\b|p\.?o\.?\s+not\b|p\.?o\.?\s+attached\s+yet|without\s+a\s+p\.?o\.?|pricing\s+(?:request|pass|quote)\s+only|quote\s+only|not\s+a\s+formal\s+p\.?o\.?/i.test(
    text,
  );
}

/**
 * Returns a real PO token when present; rejects false positives like "PO attached".
 */
export function extractExplicitPoNumber(raw: string): string | null {
  if (looksLikeNegPoContext(raw)) return null;

  const blocked = new Set(
    [
      "ATTACHED",
      "ONLY",
      "PENDING",
      "TBD",
      "NUMBER",
      "HERE",
      "ISSUED",
      "QUOTE",
      "REQUEST",
    ].map((s) => s.toUpperCase()),
  );

  const patterns: RegExp[] = [
    /(?:^|\n|[\s,;])(?:po|p\.o\.|pd|p\.d\.)\s*[#:]?\s*([A-Z0-9][A-Z0-9\-]{2,})\b/im,
    /\b(?:po|p\.o\.)\s*[#]\s*([A-Z0-9][A-Z0-9\-]{2,})\b/i,
    /\b(?:pd|p\.d\.)\s*[#]\s*([A-Z0-9][A-Z0-9\-]{2,})\b/i,
  ];

  for (const re of patterns) {
    const m = re.exec(raw);
    const token = m?.[1]?.trim();
    if (token && !blocked.has(token.replace(/[^A-Z0-9]/gi, "").toUpperCase())) {
      if (/^attached$/i.test(token)) continue;
      return token;
    }
  }
  return null;
}

/** True when narrative discusses marina delivery vs shop without a street address. */
export function detectMarinaVersusShopAmbiguity(low: string): boolean {
  if (!/\bmarina\b/.test(low)) return false;
  return (
    /\bshop\b/.test(low) ||
    /\binstead\s+of\b/.test(low) ||
    /\bdirect(?:ly)?\s+to\b/.test(low)
  );
}

function inferPoStatusDisplay(raw: string, explicitPo: string | null): string {
  if (explicitPo) return explicitPo;
  if (
    looksLikeNegPoContext(raw) ||
    /pricing\s+(?:pass|request)\s+only|quote\s+only/i.test(raw)
  ) {
    return "Missing / pricing request only";
  }
  return "Missing";
}

function inferShippingStatusDisplay(raw: string, streetLine: string): string {
  const low = raw.toLowerCase();
  const hasStreetLike =
    /\d{3,}\s+[a-z]+\s+(?:st\b|street|ave|road|rd\b|drive|dr\b|way|blvd)/i.test(
      raw,
    ) || /\b(FL|NY|TX|CA)\s+[0-9]{5}\b/i.test(raw);

  if (detectMarinaVersusShopAmbiguity(low) || /address\s+not\s+final/i.test(low)) {
    return "Pending customer confirmation";
  }
  if (streetLine.trim()) return squash(streetLine);
  if (/(?:ship(?:ping)?)\s+to\s*[:\-]/i.test(raw) && hasStreetLike) {
    const m =
      /ship(?:ping)?(?:\s+to)?\s*[:\-]\s*([^\n]+)/im.exec(raw)?.[1] ?? "";
    return squash(m).slice(0, 140) || "Pending customer confirmation";
  }
  if (
    /\bwaiting\s+on\s+.{0,40}berth\b|\bstaging\s+dock\b|\bmarina\b/i.test(low) &&
    !hasStreetLike
  ) {
    return "Pending customer confirmation";
  }
  return streetLine.trim() ? squash(streetLine) : "Missing";
}

function inferBillingStatusDisplay(raw: string): string {
  const low = raw.toLowerCase();
  if (
    /\bbilling\s*:\s*(?:not\s+provided|tbd|n\/a|missing)/i.test(raw) ||
    /\bnot\s+provided\s+on\s+this\s+thread\b/i.test(low)
  ) {
    return "Missing";
  }
  const m =
    /(?:bill(?:ing)?\s*(?:to)?|bill\s+to\s*(?:\/|\s)*vendor|remit\s*to)\s*[:\-]\s*([^\n]+)/im.exec(
      raw,
    )?.[1];
  return m ? squash(m).slice(0, 180) : "Missing";
}

function parseFromBlock(raw: string): { name: string; email: string } {
  const line =
    /^(?:from|sender)\s*:\s*(.+)$/im.exec(raw)?.[1]?.trim() ?? "";
  if (!line) return { name: "", email: "" };

  const bracket = /^(.+?)\s*<([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})>/i.exec(
    line,
  );
  if (bracket) {
    return {
      name: squash(stripQuotedEmailFragments(bracket[1])),
      email: bracket[2].trim(),
    };
  }
  const emailOnly =
    /^([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})$/i.exec(line)?.[1] ?? "";
  if (emailOnly) return { name: "", email: emailOnly };
  return { name: squash(stripQuotedEmailFragments(line)), email: "" };
}

/** Stop greedy single-line captures (PDF text often glued into one row). */
function truncateEntityLine(s: string): string {
  const t = stripQuotedEmailFragments(s);
  const stop = /\s{2,}|\t|(?:\s·\s)|(?=\s+(?:SHIP\s+TO\s+ADDRESS|SHIP\s+TO:|BILL\s+TO|P\.?O\.?\s*#|PD\s*#|ORDER\s+DATE|REQUEST\s+SHIP|REQUESTED\s+SHIP|LINE\s+ITEM|Hull\s+note))/i;
  const m = stop.exec(t);
  const head = m?.index !== undefined ? t.slice(0, m.index) : t;
  return squash(head).slice(0, 220);
}

function parseCompanyLine(raw: string): string {
  const labeled =
    /(?:customer\s*\/\s*company|company|account)\s*[:\-]\s*([^\n]+)/im.exec(
      raw,
    )?.[1] ?? "";
  if (labeled) return truncateEntityLine(labeled);

  const shipTo =
    /(?:CUSTOMER\s*\/\s*SHIP\s*TO|SHIP\s*TO)\s*[:\-]\s*([^\n]+)/im.exec(
      raw,
    )?.[1];
  if (shipTo) return truncateEntityLine(shipTo);

  const customerBlock =
    /(?:^|\n)\s*customer\s*[:\-]\s*([^\n—\-]+)/im.exec(raw)?.[1] ?? "";
  if (customerBlock && !/@/.test(customerBlock)) {
    return truncateEntityLine(customerBlock.split(/—|,/)[0] ?? "");
  }

  return "";
}

const HULL_NOISE = new Set(
  ["PROJECT", "NOTE", "NUMBER", "BOAT", "BUILD", "ORDER"].map((s) => s.toUpperCase()),
);

function parseHull(raw: string): string {
  const explicitNum =
    /\bhull\s*#\s*(\d{3,6})\b/i.exec(raw)?.[1] ??
    /\bhull\s+note\s*:\s*[^0-9\n]{0,24}(\d{3,6})\b/i.exec(raw)?.[1];
  if (explicitNum) return explicitNum.trim();

  const patterns = [
    /\bhull(?:\s*(?:#|number|no\.?))?\s*[:\s]*([A-Z][A-Z0-9._\-]+(?:-\d+)+)/i,
    /\bhull\b[^0-9A-Z]{0,8}([A-Z]{2,}[\w.-]*-\d{2,}(?:-\d+)?)\b/i,
  ];
  for (const re of patterns) {
    const m = re.exec(raw);
    const tok = m?.[1]?.trim();
    if (tok && !HULL_NOISE.has(tok.replace(/[^A-Z]/gi, "").toUpperCase()) && tok.length <= 48)
      return tok;
  }

  const legacy = /\bhull\b[^0-9]{0,10}(\d{3,6})\b/i.exec(raw)?.[1];
  return legacy ? legacy.trim() : "";
}

function parseBoatModel(raw: string): string {
  const hullNote =
    /\bhull\s+note\b[^|\n]{0,80}?[—\-]\s*(\d{2}C\b|\d{2}\s+Open\b)/i.exec(
      raw,
    )?.[1];
  if (hullNote) return squash(hullNote);

  const label =
    /(?:boat\s+model|model)\s*[:\/#-]?\s*([^\n,]{2,48})/i.exec(raw)?.[1] ?? "";
  const open = /\b(\d{2}\s+Open)\b/i.exec(raw)?.[1];
  const seriesC = /\b(\d{2}C)\b/i.exec(raw)?.[1];
  const m = (label || open || seriesC)?.trim() ?? "";
  const cleaned = m ? squash(m.replace(/\s+/g, " ")) : "";
  /* Avoid two-digit false positives from dates like 4/17/2026 */
  if (/^\d{1,2}$/.test(cleaned)) return "";
  return cleaned;
}

function parseShipDate(raw: string): string {
  const sectionPatterns = [
    /(?:request(?:ed)?\s+ship\s+date)\s*[:\-]\s*([^\n]+)/im,
    /(?:requested\s+ship|ship(?:ping)?\s+(?:date|target|need|by|before)?|need\s+by|deliver(?:y)?\s+by)[^\n]*?:?\s*([^\n]+)/im,
  ];
  for (const re of sectionPatterns) {
    const section = re.exec(raw)?.[1] ?? "";
    if (section) {
      const d = parseVerbalDate(section.trim());
      if (d) return d;
      const slash = /\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\b/.exec(section);
      if (slash?.[1]) return slash[1];
    }
  }
  return parseVerbalDate(raw);
}

function harvestLooseEmail(raw: string): string {
  const fromAngle =
    /<([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})>/i.exec(raw)?.[1]?.trim() ?? "";
  if (fromAngle) return fromAngle;
  const loose = /\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i.exec(raw);
  const addr = loose?.[1] ?? "";
  if (
    addr &&
    /^(?:no-?reply|donotreply|purchasing|orders|noreply)/i.test(addr)
  ) {
    return "";
  }
  return addr;
}

function inferOrganization(raw: string, contactName: string): string {
  let org = parseCompanyLine(raw);
  if (org) return org;

  const domain =
    /@([a-z0-9.-]+\.[a-z]{2,})/i.exec(raw)?.[1]?.replace(/^mailto:/i, "") ?? "";
  if (domain && !org) {
    const guess = domain
      .replace(/\.(?:com|net|org|boats\.example|example)$/i, "")
      .replace(/\./g, " ");
    org = titleCaseWords(guess);
  }

  if (
    contactName &&
    org.toLowerCase() === contactName.toLowerCase().replace(/\s+/g, " ")
  ) {
    /* likely personal name in From without company line */
  }

  return squash(org);
}

export function extractShippingStreetForSkeleton(raw: string): string {
  if (detectMarinaVersusShopAmbiguity(raw.toLowerCase())) return "";
  const m =
    /ship(?:ping)?(?:\s+to)?\s*[:\-]\s*([^\n]+)/im.exec(raw)?.[1] ?? "";
  const line = squash(m);
  if (/\d{3,}\s+\w+/.test(line) && line.length < 180) return line;
  return "";
}

/**
 * Parses common PO / email scaffolding: `From:` supplies **contact**, labeled lines supply **company**.
 */
export function extractOrderEntities(fullText: string): ExtractedOrderEntities {
  const raw = squash(fullText);
  const low = raw.toLowerCase();

  const { name: fromName, email: fromEmail } = parseFromBlock(raw);
  const contact_email = fromEmail || harvestLooseEmail(raw);

  const contact_display_name = fromName;

  const organization = inferOrganization(raw, contact_display_name);

  const explicitPo = extractExplicitPoNumber(raw);
  const po_status_display = inferPoStatusDisplay(raw, explicitPo);

  const shipStreet = extractShippingStreetForSkeleton(raw);
  const shipping_status_display = inferShippingStatusDisplay(raw, shipStreet);

  const billing_status_display = inferBillingStatusDisplay(raw);

  const hull_number = parseHull(raw);
  const boat_model_hint = parseBoatModel(raw);

  let requested_ship_date = parseShipDate(raw);
  requested_ship_date = requested_ship_date.slice(0, 90);

  if (!requested_ship_date) {
    const fallback = /(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/.exec(low)?.[1] ?? "";
    requested_ship_date = fallback;
  }

  return {
    contact_display_name: squash(stripQuotedEmailFragments(contact_display_name)),
    organization: squash(stripQuotedEmailFragments(organization)),
    contact_email,
    po_status_display,
    shipping_status_display,
    billing_status_display,
    hull_number,
    boat_model_hint,
    requested_ship_date,
  };
}

export function sanitizeDisplayCustomerName(candidate: string): string {
  const s = squash(stripQuotedEmailFragments(candidate));
  if (/^from:/i.test(s) || /<[^@>]+@[^@>]+>/.test(s) || /\S+@\S+/.test(s)) {
    return "";
  }
  return s.replace(/^customer\s*[:\/-]\s*/i, "").trim();
}
