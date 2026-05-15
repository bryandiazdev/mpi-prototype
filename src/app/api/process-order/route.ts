import { NextResponse } from "next/server";

import { extractWorkOrderFromSignals, type IntakeSourceMask } from "@/lib/extractors";
import { loadPartsCatalog } from "@/lib/xlsxLoader";
import type { SampleId } from "@/lib/sampleData";

export const runtime = "nodejs";

function parseIncludedFlag(value: FormDataEntryValue | null, default_: boolean): boolean {
  if (value === null) return default_;
  if (typeof value !== "string") return default_;
  const t = value.trim().toLowerCase();
  if (t === "true" || t === "1" || t === "on") return true;
  if (t === "false" || t === "0" || t === "off") return false;
  return default_;
}

export async function POST(req: Request) {
  try {
    const catalogBundle = loadPartsCatalog();
    const form = await req.formData();

    const sampleField = form.get("sampleId");
    let sampleId: SampleId | undefined;
    const sampleValue =
      typeof sampleField === "string" && sampleField.length
        ? sampleField
        : undefined;
    if (
      sampleValue === "invincible" ||
      sampleValue === "tidelines" ||
      sampleValue === "costa"
    ) {
      sampleId = sampleValue;
    }

    const rawTextCandidate = form.get("rawTextOverride");
    const pastedText =
      typeof rawTextCandidate === "string" &&
      rawTextCandidate.trim().length > 0
        ? rawTextCandidate
        : undefined;

    const compositionModeRaw = form.get("intakeComposition");
    /** When `"masked"`, sources are stitched from toggles; omit for legacy extractor behaviour */
    let intakeSources: IntakeSourceMask | undefined;

    if (typeof compositionModeRaw === "string" && compositionModeRaw.trim().toLowerCase() === "masked") {
      intakeSources = {
        includeScenarioReference: parseIncludedFlag(form.get("includeScenarioReference"), true),
        includePaste: parseIncludedFlag(form.get("includePaste"), true),
        includeUpload: parseIncludedFlag(form.get("includeUpload"), true),
      };
    }

    const aiField = form.get("aiAssistExtract");
    const aiAssistExtract =
      aiField === "true" ||
      aiField === "1" ||
      aiField === "on";

    const upload = form.get("file");
    let uploadedFile: { buffer: Buffer; name: string | null } | undefined;

    if (upload instanceof Blob && upload.size > 0) {
      uploadedFile = {
        buffer: Buffer.from(await upload.arrayBuffer()),
        name: typeof upload.name === "string" ? upload.name : "upload.bin",
      };
    }

    const extraction = await extractWorkOrderFromSignals({
      sampleId,
      pastedText,
      uploadedFile,
      partsCatalog: catalogBundle.parts,
      catalogLoadSource: catalogBundle.source,
      aiAssistExtract,
      intakeSources,
    });

    /*
      Future middleware: Virus scan blobs, watermark customer files, enqueue async OCR when needed.
    */

    return NextResponse.json({
      ok: true,
      draft_work_order: extraction.workOrder,
      raw_text: extraction.raw_text,
      catalog: {
        source: catalogBundle.source,
        workbook_path: catalogBundle.pathUsed ?? null,
        notice:
          catalogBundle.source === "fallback" ? catalogBundle.reason : undefined,
      },
      trace: {
        sample_requested: sampleId ?? null,
        upload_attached:
          uploadedFile?.name ??
          ((upload instanceof Blob && upload.size > 0) ? "opaque_blob" : null),
        pasted_text_chars: pastedText?.length ?? 0,
        intake_composition: intakeSources ?
          intakeSources
        : null,
        intake_mode:
          intakeSources ?
            "masked_sources"
          : pastedText && pastedText.trim().length > 0
            ? "paste_primary"
          : uploadedFile?.name
            ? "upload_pdf"
            : "canonical_fallback",
        ai_assist_requested: aiAssistExtract,
        ai_assist_backend_configured: Boolean(
          process.env.OPENAI_API_KEY?.trim(),
        ),
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error ?? "");
    return NextResponse.json(
      {
        ok: false,
        error: detail,
      },
      { status: 500 },
    );
  }
}
