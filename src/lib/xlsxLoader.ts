import * as fs from "node:fs";
import * as path from "node:path";
import * as XLSX from "xlsx";

import { PART_CATALOG_FALLBACK } from "@/lib/partCatalogFallback";

export type PartRecord = {
  partNumber: string;
  description: string;
  factory: string;
  boatModel: string;
  style: string;
  activeItem: string;
  revisionNotes: string;
  qcChecklist: string;
};

const EXPECTED_COLUMNS = [
  "Part Number",
  "Description",
  "Factory",
  "Boat Model",
  "Style",
  "Active item",
  "Revision Notes",
  "QC_Checklist",
] as const;

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function mapHeaderToKey(normalizedHeader: string): keyof PartRecord | null {
  switch (normalizedHeader) {
    case "part number":
      return "partNumber";
    case "description":
      return "description";
    case "factory":
      return "factory";
    case "boat model":
      return "boatModel";
    case "style":
      return "style";
    case "active item":
    case "activeitem":
      return "activeItem";
    case "revision notes":
      return "revisionNotes";
    case "qc_checklist":
    case "qc checklist":
      return "qcChecklist";
    default:
      return null;
  }
}

function rowObjectFromHeaders(
  headerRow: string[],
  row: unknown[],
): Record<string, string> {
  const out: Record<string, string> = {};
  headerRow.forEach((h, i) => {
    const key = mapHeaderToKey(normalizeHeader(h));
    if (key) out[key as string] = String(row[i] ?? "").trim();
  });
  return out;
}

function parsePartsSheet(workbook: XLSX.WorkBook): PartRecord[] {
  const sheetName = workbook.SheetNames.find(
    (n) => n.trim().toLowerCase() === "mpi part numbers",
  );
  if (!sheetName) {
    throw new Error('Sheet "MPI part numbers" not found in workbook.');
  }

  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<(string | number | undefined)[]>(
    sheet,
    {
      header: 1,
      blankrows: false,
      raw: false,
    },
  );

  if (!rows.length) return [];

  const headerRowRaw = rows[0].map((c) => String(c ?? ""));
  const normalizedHeaders = headerRowRaw.map(normalizeHeader);
  const headerLooksCanonical = normalizedHeaders.every((h) =>
    EXPECTED_COLUMNS.map((c) => c.toLowerCase()).includes(h),
  );

  const headerRow =
    headerLooksCanonical && headerRowRaw.some((cell) => cell.trim().length)
      ? headerRowRaw
      : (EXPECTED_COLUMNS as unknown as string[]);

  const dataRows =
    headerLooksCanonical && headerRowRaw.some((cell) => cell.trim().length)
      ? rows.slice(1)
      : rows;

  const records: PartRecord[] = [];

  for (const row of dataRows) {
    if (!Array.isArray(row)) continue;
    const obj = rowObjectFromHeaders(headerRow as string[], row);
    const partNumber = obj.partNumber?.trim();
    if (!partNumber) continue;
    records.push({
      partNumber,
      description: obj.description ?? "",
      factory: obj.factory ?? "",
      boatModel: obj.boatModel ?? "",
      style: obj.style ?? "",
      activeItem: obj.activeItem ?? "",
      revisionNotes: obj.revisionNotes ?? "",
      qcChecklist: obj.qcChecklist ?? "",
    });
  }

  return records.filter((r) => r.partNumber.length > 0);
}

export type LoadPartsResult =
  | { ok: true; source: "xlsx"; pathUsed: string; parts: PartRecord[] }
  | {
      ok: true;
      source: "fallback";
      reason: string;
      pathUsed?: string;
      parts: PartRecord[];
    };

/**
 * Loads the MPI part catalog from `data/Sample Data (1).xlsx`.
 * Missing or unreadable files fall back to bundled rows for repeatable demos.
 */
export function loadPartsCatalog(): LoadPartsResult {
  const preferred = path.join(
    process.cwd(),
    "data",
    "Sample Data (1).xlsx",
  );

  try {
    if (!fs.existsSync(preferred)) {
      return {
        ok: true,
        source: "fallback",
        reason: `Workbook missing at ${preferred}. Place "Sample Data (1).xlsx" there for authoritative catalog matching.`,
        pathUsed: preferred,
        parts: [...PART_CATALOG_FALLBACK],
      };
    }

    const buf = fs.readFileSync(preferred);
    const workbook = XLSX.read(buf, { type: "buffer" });

    try {
      const parts = parsePartsSheet(workbook);
      if (!parts.length) {
        throw new Error("Parsed 0 catalog rows.");
      }
      const mergedMap = new Map<string, PartRecord>();
      [...PART_CATALOG_FALLBACK, ...parts].forEach((r) =>
        mergedMap.set(r.partNumber.toUpperCase(), r),
      );
      return {
        ok: true,
        source: "xlsx",
        pathUsed: preferred,
        parts: Array.from(mergedMap.values()),
      };
    } catch (innerErr) {
      const message =
        innerErr instanceof Error ? innerErr.message : String(innerErr);
      return {
        ok: true,
        source: "fallback",
        reason: `${message} — using bundled fallback rows only.`,
        pathUsed: preferred,
        parts: [...PART_CATALOG_FALLBACK],
      };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: true,
      source: "fallback",
      reason: `${message} — using bundled fallback rows.`,
      pathUsed: preferred,
      parts: [...PART_CATALOG_FALLBACK],
    };
  }
}
