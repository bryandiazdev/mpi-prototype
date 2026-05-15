/**
 * Canonical mock marine BOM / ERP-facing catalog — drives authoritative reconciliation vs intake narratives.
 * Production would hydrate this shape from authoritative QAD/ERP adapters.
 */

export type MarineLifecycle = "active" | "engineering_hold" | "obsolete";

export type MarineCatalogEntry = {
  sku: string;
  title: string;
  category: string;
  boat_models: string[];
  materials: string[];
  revision: string;
  aliases: string[];
  pricing: number | null;
  dimensions: string;
  production_notes: string;
  /** Simulates inactive engineering revision gates */
  revision_active: boolean;
  lifecycle: MarineLifecycle;
};

export const MOCK_MARINE_CATALOG: MarineCatalogEntry[] = [
  {
    sku: "IN03-Y-R3",
    title: "Single Helm Seats First Row Slider Package",
    category: "Seating",
    boat_models: ["36C", "36 Open"],
    materials: ["Honeycomb"],
    revision: "R3",
    aliases: [
      "helm seats",
      "single helm",
      "first row seats",
      "slider helm",
    ],
    pricing: 6421,
    dimensions: 'Set of 3 · includes 4 armrest assemblies',
    production_notes:
      'White hardware default · verify Taco bracket BOM when windshield package changes.',
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN3506-H-Y-R1",
    title: "Rear Facing Seat Hinged Backrest",
    category: "Seating",
    boat_models: ["36C", "39 Open"],
    materials: ["Honeycomb"],
    revision: "R1",
    aliases: ["rear facing seat", "hinged backrest", "rear seat"],
    pricing: 1575,
    dimensions: "3-piece assembly footprint per traveler pouch",
    production_notes:
      "Hinge torque traveler step required before quilt release.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN3509-Y",
    title: "Knee Pad Console 35 / 35 Ext",
    category: "Console trim",
    boat_models: ["35", "36"],
    materials: ["Honeycomb"],
    revision: "",
    aliases: ["knee pad console", "knee pad", "console knee pad"],
    pricing: 268,
    dimensions: "Single cockpit pad · pair with extended console SKU when ordered together",
    production_notes:
      'Watch for supersession note when migrating to 39 console deck.',
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN0024-Y-R1",
    title: "Jump Seats Honeycomb Revision 1",
    category: "Seating",
    boat_models: ["36", "36C"],
    materials: ["Honeycomb"],
    revision: "R1",
    aliases: ["jump seats", "jump seat", "aft jump"],
    pricing: 593,
    dimensions: "2 pcs per line · 2021+ geometry",
    production_notes:
      "Do not intermix with legacy 2019 hinge pack — flagged as catalog drift elsewhere.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN3501-DD-Y-R2",
    title: "Coaming Panels Dive Door Honeycomb",
    category: "Coaming",
    boat_models: ["36", "39"],
    materials: ["Honeycomb"],
    revision: "R2",
    aliases: ["coaming panels", "coaming panel", "dive door coaming"],
    pricing: 3122,
    dimensions: 'No integrated jump-seat cutouts unless PO references jump bundle',
    production_notes:
      "Adjacent revision R3 queued for tooling — escalate if traveler calls for R3 only.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN3512-W-Y-R3",
    title: "Extended Console Center + Side Armrests Windshield Taco",
    category: "Console",
    boat_models: ["36", "39 Open"],
    materials: ["Honeycomb"],
    revision: "R3",
    aliases: ["extended console", "side armrests", "center armrest"],
    pricing: 3313,
    dimensions: 'Windshield taco bracket orientation clocked ±2° QA grid',
    production_notes:
      "Manufacturing verifies bracket clocking before weld release.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN-CUSTOM MATERIAL SEC",
    title: "Custom Secondary Material SKU",
    category: "Custom materials",
    boat_models: ["Any"],
    materials: [],
    revision: "",
    aliases: ["custom material secondary", "secondary color"],
    pricing: 270,
    dimensions: "Not dimensionally controlled — reliant on estimator packet",
    production_notes:
      "Requires fabrication planning sign-off · treat as perpetual human gate.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN-CUSTOM PIPING",
    title: "Custom Finish Piping",
    category: "Custom materials",
    boat_models: ["Any"],
    materials: [],
    revision: "",
    aliases: ["custom piping", "finish piping", "piping"],
    pricing: 184,
    dimensions: "Per rolling welting BOM",
    production_notes:
      "Substitutions only after quoting lead approves swatch deltas.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "CS3901",
    title: "Coaming Panels Checkbox Assembly",
    category: "Coaming",
    boat_models: ["39"],
    materials: ["Double Diamond"],
    revision: "",
    aliases: ["coaming panels", "cs3901"],
    pricing: null,
    dimensions: "Scan-derived quantities default to qty 1 until formal ERP sync",
    production_notes:
      "Scan artifacts must align with unchecked CS3903/3904 disclaimers.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "CS3402",
    title: "Front Console Upholstery Shell",
    category: "Console",
    boat_models: ["39"],
    materials: ["Double Diamond"],
    revision: "",
    aliases: ["front console", "cs3402"],
    pricing: null,
    dimensions: "Console shell stack-up per Costa traveler",
    production_notes:
      "Material conflict if honeycomb wording appears against Double Diamond SKU.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "CS3406",
    title: "Aft Facing Seat Assembly",
    category: "Seating",
    boat_models: ["39"],
    materials: ["Double Diamond"],
    revision: "",
    aliases: ["aft facing", "aft seat", "cs3406"],
    pricing: null,
    dimensions: "Requires companion CS3904 if transom lounge spec’d",
    production_notes:
      "Checkbox ambiguity raises operational blocker until planner confirms.",
    revision_active: true,
    lifecycle: "active",
  },
  {
    sku: "IN3506-H-Y-R0",
    title: "Rear Facing Seat Hinged Backrest (Superseded R0)",
    category: "Seating",
    boat_models: ["36"],
    materials: ["Honeycomb"],
    revision: "R0",
    aliases: ["rear facing seat r0 legacy"],
    pricing: null,
    dimensions: 'Legacy hull block only · no new travelers',
    production_notes:
      "Simulates unavailable revision lineage — surfaced when PO cites outdated rev.",
    revision_active: false,
    lifecycle: "obsolete",
  },
];

/** Fast lookup by SKU (normalized). */
export function catalogBySku(): Map<string, MarineCatalogEntry> {
  const m = new Map<string, MarineCatalogEntry>();
  for (const row of MOCK_MARINE_CATALOG) {
    m.set(row.sku.replace(/\s+/g, "").toUpperCase(), row);
  }
  return m;
}
