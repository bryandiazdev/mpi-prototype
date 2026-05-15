export type SampleId = "invincible" | "tidelines" | "costa";

export type SampleDescriptor = {
  id: SampleId;
  /** Short dashboard label shown in sidebar */
  title: string;
  /** Supporting copy for auditors */
  description: string;
  /** Matches file under `/data/*.pdf` from project brief */
  fileName: string;
};

export const SAMPLE_LIBRARY: SampleDescriptor[] = [
  {
    id: "invincible",
    title: "Invincible purchase order",
    description: "Structured PDF-style PO with embedded skus.",
    fileName: "invincible.pdf",
  },
  {
    id: "tidelines",
    title: "Tideline forwarded email",
    description: "Sparse email excerpt referencing historic order 36-38.",
    fileName: "tidelines.pdf",
  },
  {
    id: "costa",
    title: "Costa upholstery form",
    description: "Scanned selection sheet with handwritten cues.",
    fileName: "costa.pdf",
  },
];

/** Unstructured email-style fixture for staged semantic demos (loads from UI). */
export const DEMO_UNSTRUCTURED_ORDER_EMAIL = `
From: Mark Delaney <mark@bluecurrentmarine.com>
Subject: Interior trim pricing request — BCM-39-118 / 39 Open

Hi MPI team,

Customer / Company: Blue Current Marine

Hull: BCM-39-118
Boat model: 39 Open

This is a pricing request only — no PO attached yet.

Requested ship date if we proceed: June 18, 2026

Items we’re considering:
- Rear facing seat with hinged backrest — compare honeycomb vs double diamond quilting for customer sign-off before cut
- Standard coaming panel layout (see prior BCM series photos)
- Jump seats — Rev C brackets called out internally; traveler notes still cite Rev B — need availability confirmation before we freeze BOM

Fab reference: reuse materials palette from prior order BCM-2024-014 only after your team confirms supersession notes.

Shipping intent: delivery may route directly to the customer’s marina instead of our upholstery shop — no carrier street destination yet.

Billing information is not included on this email thread yet.

Thanks,
Mark Delaney
`.trim();

const INVINCIBLE_FALLBACK_TEXT = `
INVOICE / PURCHASE ORDER — INTERNAL REVIEW MOCK
CUSTOMER / SHIP TO: INVINCIBLE BOAT COMPANY
SHIP TO ADDRESS: 6593 19TH ST E, SARASOTA FL 34243
ATTN: RECEIVING · BOAT HULL PROJECT 1441
BILL TO / VENDOR: MIAMI PRESTIGE INTERIORS · 3000 NW 125TH STREET UNIT C · MIAMI FL 33167
PO #: PD25435    ORDER DATE: 4/17/2026     REQUEST SHIP DATE: 5/18/2026
Hull note: Hull #1441 — 36C

LINE ITEM DETAIL
01  IN03-Y-R3  Set of 3 Single Helm Seats for First Row with Sliders and 4 armrests total (white hardware) -
    Honeycomb style - Revision3  QTY 1  UNIT 6421
02  IN3506-H-Y-R1 Rear facing seat and hinged backrest - Honeycomb style (3 pcs)  QTY 1  UNIT 1575
03  IN3509-Y Knee Pad console 35 and 35 Ext - Honeycomb style (1 pc)  QTY 1  UNIT 268
04  IN0024-Y-R1 Jump seats 2021 version (2 pcs) Honeycomb (Revision 1)  QTY 1  UNIT 593
05  IN3501-DD-Y-R2 Coaming Panels with Dive Door (No Jump Seats) - Honeycomb Style  QTY 1  UNIT 3122
06  IN3512-W-Y-R3 Extended Console with Center AND Side Armrests (For Windshield) (Taco Bracket)
    - Honeycomb Style  QTY 1  UNIT 3313
07  IN-CUSTOM MATERIAL SEC  Custom Material Secondary Color  QTY 1  UNIT 270
08  IN-CUSTOM PIPING  Custom Material Finish Piping  QTY 1  UNIT 184

NOTES ON MATERIAL SPEC
PRIMARY: Capriccio Dover White 10200-0026
ACCENT: HIT-8902 Fog · Piping: HIT-8902 Fog
ACCENT PIPING FLAG: YES
TOP STITCH: CLEAR · DIAMOND/HONEYCOMB STITCH: CLEAR
LOGO COLOR: CANE GREY · SPECIAL INST: N/A
`.trim();

const TIDELINE_FALLBACK_TEXT = `
Subject: New Order - PO 36-39
From: Tideline Boats Purchasing <purchasing@tidelineboats.example>
Cc: George Stronach / Production

NEW ORDER DETAIL
PO 36-39 — Customer: Tideline Boats — Contact George Stronach

Message:
"We need to placed new order and we'll go with the exact same order on everything that you sent for 36-38."

Forwarded thread trimmed for prototype — no BOM, sketches, upholstery matrix, quantities, dollar amounts,
material callouts, or ship-to block were included inside this excerpt.
Expected action: quoting team must reopen historical PO/work order package 36-38 before cloning line items.

--- End excerpt ---
`.trim();

const COSTA_FALLBACK_TEXT = `
COSTA CUSTOM BOATS — UPHOLSTERY SELECTION FORM (SCAN WORKING FILE)
VISIBLE REF / BATCH: 042826Muter39
BOAT LENGTH / SERIES NOTES: MODEL 39
REQUESTED FINAL DELIVERY: 05/25/26

COMPONENT CHECK LIST (DIGITIZED OBSERVATIONS FROM SCAN)
✓ CS3901  Coaming panels
✓ CS3402  Front console
✓ CS3406  Aft facing
 unchecked items observed (do not manufacture without new approval):
   CS3904 Transom seat · CS3903 Bow cushions

STYLE / STITCH NOTES
PRIMARY QUILT PATTERN OBSERVED ON FORM: DOUBLE DIAMOND STITCH

MATERIAL NOTES (AS READ FROM FORM)
 THREAD TOP STITCH · CLEAR
 THREAD QUILTING / MEDIUM GREY GY5
 SECONDARY VINYL · CAPRICCIO WHITE 10200-0001
 MAIN VINYL & FINISH PIPING · CAPRICCIO WHITE 10200-0001
 ACCENT/WELT PIPING · CAPRICCIO FOG 10200-0040

APPROVED BY / SIGNATURE / DATE FIELD: NOT LEGIBLE ON PROVIDED SCAN
REMINDER: Checkbox states derived from OCR-style heuristics for demo reliability only.
`.trim();

const GENERIC_UPLOAD_FALLBACK = `
AUTOMATED PDF NOTE
Portable document contained limited selectable text layers.
Prototype surfaces this placeholder narration so auditors still see ingestion guardrails during hiring demos.

Action for operators:
- Attach vendor PO source + supporting CAD packages.
- Route scan-heavy PDF assets through planned OCR lane before SKU matching resumes.
`.trim();

/** Deterministic narration used when OCR/PDF text extraction degrades mid-demo. */
export function getFallbackNotes(sampleId: SampleId | "generic_upload"): string {
  switch (sampleId) {
    case "invincible":
      return INVINCIBLE_FALLBACK_TEXT;
    case "tidelines":
      return TIDELINE_FALLBACK_TEXT;
    case "costa":
      return COSTA_FALLBACK_TEXT;
    case "generic_upload":
      return GENERIC_UPLOAD_FALLBACK;
    default:
      return GENERIC_UPLOAD_FALLBACK;
  }
}

export function resolveSample(sampleId?: string | null) {
  if (!sampleId) return undefined;
  return SAMPLE_LIBRARY.find((sample) => sample.id === sampleId);
}
