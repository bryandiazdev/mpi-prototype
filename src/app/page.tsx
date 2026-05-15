"use client";

import type { AuditEntry, DraftLineItem, DraftWorkOrder } from "@/lib/orderSchema";
import {
  DEMO_UNSTRUCTURED_ORDER_EMAIL,
  SAMPLE_LIBRARY,
  type SampleId,
} from "@/lib/sampleData";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Download,
  Eraser,
  UploadCloud,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";

type ProcessResponseOk = {
  ok: true;
  draft_work_order: DraftWorkOrder;
  raw_text: string;
  catalog?: {
    source: "xlsx" | "fallback";
    workbook_path?: string | null;
    notice?: string;
  };
  trace?: {
    sample_requested?: string | null;
    upload_attached?: string | null;
    pasted_text_chars?: number;
    intake_mode?: string;
    intake_composition?: {
      includeScenarioReference: boolean;
      includePaste: boolean;
      includeUpload: boolean;
    } | null;
    ai_assist_requested?: boolean;
    ai_assist_backend_configured?: boolean;
  };
};

type CatalogTrace = NonNullable<ProcessResponseOk["catalog"]>;

function splitPlannerRecommendation(rec: string): { title: string | null; body: string } {
  if (rec.includes(" · ")) {
    const [head, ...rest] = rec.split(" · ");
    const body = rest.join(" · ").trim();
    const h = head.trim();
    if (/^[a-z0-9_]+$/i.test(h)) {
      const title = h.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      return { title, body };
    }
    return { title: null, body: rec };
  }
  const legacy = /^([a-z0-9_]+)\s*[-–—]\s+(.+)$/i.exec(rec);
  if (legacy) {
    return {
      title: legacy[1].replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      body: legacy[2].trim(),
    };
  }
  return { title: null, body: rec };
}

function suggestedRowAction(item: DraftLineItem): string {
  const first = item.reviewer_recommendations?.[0];
  if (!first) return item.needs_review ? "Review SKUs before ERP entry" : "—";
  const { body } = splitPlannerRecommendation(first);
  return body || first;
}

function workbookBadge(item: DraftLineItem): { label: string; className: string } {
  if (typeof item.found_in_reference_file !== "boolean") {
    return { label: "WB ?", className: "border-slate-200 bg-slate-50 text-slate-600" };
  }
  return item.found_in_reference_file
    ? { label: "WB", className: "border-emerald-200 bg-emerald-50 text-emerald-900" }
    : { label: "No row", className: "border-amber-200 bg-amber-50 text-amber-900" };
}

function classifyRowTone(item: DraftLineItem): string {
  const viz = item.confidence_visualization;
  if (viz === "authoritative") return "border-l-emerald-600";
  if (viz === "semantic") return "border-l-amber-500";
  if (viz === "unresolved") return "border-l-orange-600";
  return "border-l-slate-300";
}

function lineStableHash(item: DraftLineItem, index: number): number {
  let h = index * 1009;
  const s = `${item.matched_part_number}|${item.raw_description.slice(0, 48)}`;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) >>> 0;
  return h;
}

/** Deterministic display — varied % without touching server math */
function confidencePresentation(
  item: DraftLineItem,
  index: number,
): {
  band: string;
  percent: number;
  rowMutedClass: string;
  chipClass: string;
} {
  const h = lineStableHash(item, index);
  const basePct = Math.round(item.confidence * 100);

  if (item.needs_review || item.confidence_visualization === "unresolved") {
    const pct = Math.min(76, Math.max(38, basePct + (h % 9) - 4));
    return {
      band: "Needs review",
      percent: pct,
      rowMutedClass: "bg-amber-50/70",
      chipClass: "border-amber-300 bg-amber-100/90 text-amber-950",
    };
  }

  if (item.confidence_visualization === "authoritative" && item.confidence >= 0.88) {
    const pct = Math.max(88, Math.min(98, basePct + (h % 7) - 2));
    return {
      band: "High",
      percent: pct,
      rowMutedClass: "",
      chipClass: "border-slate-200 bg-slate-50 text-slate-800",
    };
  }

  if (item.confidence_visualization === "semantic") {
    const pct = Math.max(68, Math.min(87, basePct + (h % 11) - 5));
    return {
      band: "Medium",
      percent: pct,
      rowMutedClass: "bg-slate-50/80",
      chipClass: "border-amber-200/80 bg-amber-50/80 text-amber-950",
    };
  }

  const pct = Math.max(41, Math.min(66, basePct + (h % 13) - 6));
  return {
    band: "Low",
    percent: pct,
    rowMutedClass: "bg-orange-50/60",
    chipClass: "border-orange-200 bg-orange-50 text-orange-950",
  };
}

type OperationalAuditLine = { at: string; title: string; body: string[] };

function humanizeAuditEntry(entry: AuditEntry): OperationalAuditLine {
  const { at, action, detail = "" } = entry;
  const d = detail.trim();

  if (action === "document.hydrate") {
    const src = d.replace(/_/g, " ").replace(/\bfallback\b/i, "fallback text");
    return {
      at,
      title: "Intake source loaded",
      body: [
        src ?
          `Normalized from ${src.includes("upload") || src.includes("pdf") ? "uploaded file or PDF text" : "reference sample"}.`
        : "Document text prepared for extraction.",
      ],
    };
  }

  if (action === "document.snapshot") {
    const preview = d.split(/\n/)[0]?.slice(0, 120).trim() ?? "";
    return {
      at,
      title: "Order text captured",
      body: preview ? [`Preview: ${preview}${d.length > 120 ? "…" : ""}`] : ["Source narrative stored for this run."],
    };
  }

  if (action === "generic.ingest") {
    return { at, title: "Unstructured intake received", body: [d || "Email or paste path — headers parsed heuristically."] };
  }

  if (action === "semantic.stage.bootstrap") {
    return {
      at,
      title: "Semantic rows classified",
      body: ["Customer lines split into context notes vs SKU candidates."],
    };
  }

  const matcher = /^semantic\.matcher\.line\.(\d+)$/.exec(action);
  if (matcher && d) {
    const norm = d.replace(/=>/g, "⇒");
    const surface = /\bsurface=([\s\S]+?)\s*⇒\s*/m.exec(norm)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
    const sku = /\s*⇒\s*([^\s]+)\s+conf=/m.exec(norm)?.[1]?.trim() ?? "";
    const confM = /conf=([\d.]+)/.exec(d)?.[1];
    const reconcile = /reconcile=([a-z_]+)/i.exec(d)?.[1]?.replace(/_/g, " ") ?? "";
    const workbook = /workbook=(\w+)/i.exec(d)?.[1];
    const snippet = surface.length > 90 ? `${surface.slice(0, 87)}…` : surface;

    if (/catalog\s+missing|unresolved/i.test(reconcile) || /custom/i.test(snippet)) {
      return {
        at,
        title: "Review flag — catalog gap",
        body: [
          snippet ? `“${snippet}”` : "Custom or non-catalog line.",
          sku ? `Suggested placeholder: ${sku}` : "",
          "Validate against workbook or engineering before production.",
        ].filter(Boolean),
      };
    }

    const confNum = confM ? parseFloat(confM) : 0;
    const band =
      confNum >= 0.85 ? "High" : confNum >= 0.55 ? "Medium" : "Low";
    return {
      at,
      title: "SKU candidate matched",
      body: [
        snippet ? `“${snippet}”` : "Line item",
        sku ? `→ ${sku}` : "",
        `Confidence: ${band}${workbook === "hit" ? " · Workbook row found" : workbook === "miss" ? " · No workbook row" : ""}`,
      ].filter(Boolean),
    };
  }

  if (action === "semantic.routing.summary") {
    const staged = /staged=(\d+)/.exec(d)?.[1];
    const skuPass = /sku_pass=(\d+)/.exec(d)?.[1];
    return {
      at,
      title: "SKU matching pass complete",
      body: [
        staged && skuPass ?
          `${skuPass} of ${staged} staged lines sent through catalog reconciliation.`
        : "Catalog reconciliation finished for this intake.",
      ],
    };
  }

  if (action === "finalize.draft_review_gate") {
    return {
      at,
      title: "Draft work order JSON generated",
      body: ["Human review required before ERP handoff."],
    };
  }

  if (action.startsWith("ai_extraction.")) {
    return {
      at,
      title: "Optional AI assist",
      body: [d || "Server-side assist layer noted in audit."],
    };
  }

  return {
    at,
    title: action.replace(/\./g, " · ").replace(/_/g, " "),
    body: d ? [d.slice(0, 220) + (d.length > 220 ? "…" : "")] : [],
  };
}

function buildOperationalAuditFeed(log: AuditEntry[], maxItems: number): OperationalAuditLine[] {
  const out: OperationalAuditLine[] = [];
  for (const e of log) {
    out.push(humanizeAuditEntry(e));
  }
  return out.slice(-maxItems);
}

/** Plain-language display — Missing / Pending confirmation / Not provided */
function tidyField(raw: string, empty: "missing" | "pending" | "not_provided" = "not_provided") {
  const s = raw?.trim() ?? "";
  if (!s) {
    return empty === "missing"
      ? "Missing"
      : empty === "pending"
        ? "Pending confirmation"
        : "Not provided";
  }
  if (/missing|not provided|^—$/i.test(s)) return "Missing";
  if (/pending|unconfirmed|confirm/i.test(s) && empty !== "missing") return "Pending confirmation";
  return s;
}

export default function DashboardPage() {
  const initialSample = SAMPLE_LIBRARY[0]?.id ?? ("invincible" satisfies SampleId);
  const [selectedSampleId, setSelectedSampleId] = useState<SampleId>(initialSample);
  const [manualFileBlob, setManualFileBlob] = useState<File | null>(null);
  const [pastedRawText, setPastedRawText] = useState("");
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawTextPane, setRawTextPane] = useState("");
  const [draft, setDraft] = useState<DraftWorkOrder | null>(null);
  const [catalogTrace, setCatalogTrace] = useState<CatalogTrace | null>(null);
  const [intakeTrace, setIntakeTrace] = useState<NonNullable<ProcessResponseOk["trace"]> | null>(
    null,
  );

  const [aiAssistExtract, setAiAssistExtract] = useState(false);
  const [copyPulse, setCopyPulse] = useState(false);
  const [normalizedOpen, setNormalizedOpen] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [semanticOpen, setSemanticOpen] = useState(false);

  /** Tiny local-only mock — one action per SKU row */
  const [reviewMockTick, setReviewMockTick] = useState<Record<string, string>>({});

  const [includeScenarioReference, setIncludeScenarioReference] = useState(true);
  const [includePasteLane, setIncludePasteLane] = useState(true);
  const [includeUploadLane, setIncludeUploadLane] = useState(true);

  const manualFileName = manualFileBlob?.name ?? null;
  const hasPasteChars = pastedRawText.trim().length > 0;
  const hasFile = Boolean(manualFileBlob);

  const composerDeliversScenario = includeScenarioReference;
  const composerDeliversPaste = includePasteLane && hasPasteChars;
  const composerDeliversUpload = includeUploadLane && hasFile;
  const canRunIntake =
    composerDeliversScenario || composerDeliversPaste || composerDeliversUpload;

  const intakeResolution = useMemo(() => {
    const scenarioTitle =
      SAMPLE_LIBRARY.find((s) => s.id === selectedSampleId)?.title ?? selectedSampleId;

    const active: string[] = [];
    if (composerDeliversScenario) active.push(`Scenario reference (${scenarioTitle})`);
    if (composerDeliversPaste)
      active.push(`Pasted notes (${pastedRawText.trim().length.toLocaleString()} chars)`);
    if (composerDeliversUpload) active.push(`Upload (${manualFileName ?? "file"})`);

    const tips: string[] = [
      "Checked lanes splice in document order: scripted scenario narration → pasted customer notes → upload extraction (tagged separators in the stitched text).",
      "Unchecked lanes contribute nothing toward this run.",
    ];

    const headline =
      active.length ?
        `Stitched intake · ${active.join(" · ")}`
      : "Enable at least one lane with material before running extraction.";

    const lines =
      active.length ?
        [...tips]
      : [...tips.slice(0, 1),
          "Demo tip: scenario reference lane already carries the scripted PO/email — layer paste/upload for mixed-source trials.",
          "Each lane stays independent via its toggle.",
        ];

    return {
      headline,
      lines,
    };
  }, [
    composerDeliversPaste,
    composerDeliversScenario,
    composerDeliversUpload,
    manualFileName,
    pastedRawText,
    selectedSampleId,
  ]);

  const requestProcess = async () => {
    setProcessing(true);
    setError(null);
    try {
      if (!canRunIntake) {
        throw new Error(
          "Enable at least one lane that has actual content — scenario narration, pasted text with the paste lane checked, or an uploaded file with the upload lane checked.",
        );
      }

      const formData = new FormData();
      formData.append("sampleId", selectedSampleId);
      if (manualFileBlob) formData.append("file", manualFileBlob);

      /*
        Composer mode: stitched narrative respects toggles. Send raw textarea even empty so uploads-only runs work.
      */
      formData.append("rawTextOverride", pastedRawText);
      formData.append("intakeComposition", "masked");
      formData.append("includeScenarioReference", includeScenarioReference ? "true" : "false");
      formData.append("includePaste", includePasteLane ? "true" : "false");
      formData.append("includeUpload", includeUploadLane ? "true" : "false");
      if (aiAssistExtract) formData.append("aiAssistExtract", "on");

      const response = await fetch("/api/process-order", { method: "POST", body: formData });
      const payload = (await response.json()) as ProcessResponseOk | { ok: false; error?: string };

      if (!response.ok || !payload.ok) {
        const detail =
          "error" in payload && typeof payload.error === "string"
            ? payload.error
            : "Could not build draft.";
        throw new Error(detail);
      }

      const success = payload as ProcessResponseOk;
      setDraft(success.draft_work_order);
      setReviewMockTick({});
      setRawTextPane(success.raw_text);
      setCatalogTrace(success.catalog ?? { source: "fallback", workbook_path: null });
      setIntakeTrace(success.trace ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Processing failed.");
    } finally {
      setProcessing(false);
    }
  };

  const handleCopyDraft = async () => {
    if (!draft) return;
    await navigator.clipboard.writeText(JSON.stringify(draft, null, 2));
    setCopyPulse(true);
    setTimeout(() => setCopyPulse(false), 1200);
  };

  const handleExportDraft = () => {
    if (!draft) return;
    const slug = draft.po_number?.replace(/\s+/g, "-") || selectedSampleId;
    const blob = new Blob([JSON.stringify(draft, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mpi-draft-${slug}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    setManualFileBlob(event.target.files?.[0] ?? null);
    setError(null);
  };

  const clearIntakeSources = () => {
    setManualFileBlob(null);
    setPastedRawText("");
    setIncludeScenarioReference(true);
    setIncludePasteLane(true);
    setIncludeUploadLane(true);
    if (uploadInputRef.current) uploadInputRef.current.value = "";
    setError(null);
  };

  const humanReviewReasons = useMemo(() => {
    if (!draft) return [];
    const fromPanel = draft.erp_handoff_panel.blockers
      .filter((b) => b.status === "active" || b.status === "warning")
      .map((b) => b.label);
    if (fromPanel.length > 0) return fromPanel.slice(0, 8);
    return [
      "PO missing or informal",
      "Shipping destination needs confirmation",
      "Catalog confirmation needed",
      "Revision or material ambiguity",
      "Historical reference needs lookup",
    ];
  }, [draft]);

  const operationalAudit = useMemo(() => {
    if (!draft?.audit_log?.length) return [];
    return buildOperationalAuditFeed(draft.audit_log, 10);
  }, [draft]);

  const contextRows =
    draft?.intake_semantic_lines.filter((r) => r.classification !== "line_item_candidate") ?? [];
  const skuCandidateRows =
    draft?.intake_semantic_lines.filter((r) => r.classification === "line_item_candidate") ?? [];

  const workbookNoticeShort = catalogTrace?.notice
    ? `Sample workbook not loaded — using fallback catalog.`
    : null;

  const erpReadyPlain = draft
    ? draft.erp_handoff_panel.erp_ready === "NO"
      ? "No"
      : "Needs review before ERP entry"
    : "—";

  const productionHandoffPlain = draft
    ? draft.erp_handoff_panel.production_handoff === "BLOCKED"
      ? "Blocked"
      : draft.erp_handoff_panel.production_handoff === "PENDING HUMAN APPROVAL"
        ? "Pending human approval"
        : draft.erp_handoff_panel.production_handoff
    : "—";

  return (
    <div className="mx-auto min-h-screen max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      {/* 1 Header */}
      <header className="mb-8 space-y-3 border-b border-slate-200/90 pb-8">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
          MPI AI Order Intake Review
        </h1>
        <p className="max-w-2xl text-[15px] leading-relaxed text-slate-600">
          Draft-only intake support for messy purchase orders, forwarded emails, scanned forms, and incomplete
          customer requests. The system extracts order context, suggests SKU matches, and flags anything that needs{" "}
          human review before ERP entry.
        </p>
        <div className="flex flex-wrap gap-2 pt-2">
          {["Draft only", "Human review required", "No ERP writes"].map((label) => (
            <span
              key={label}
              className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-800"
            >
              {label}
            </span>
          ))}
        </div>
      </header>

      {workbookNoticeShort && (
        <div className="mb-8 flex gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden />
          <div>
            <p className="font-medium">{workbookNoticeShort}</p>
            {catalogTrace?.notice ? (
              <p className="mt-1 text-xs text-amber-900/90">{catalogTrace.notice}</p>
            ) : null}
          </div>
        </div>
      )}

      {/* 2 Intake workstation */}
      <section className="mb-7 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">Intake workstation</h2>
        <p className="mt-1 text-sm text-slate-600">
          Compose the order narrative by toggling which contexts feed this run. Checked lanes stitch together in sequence
          (scenario narration, then pasted customer notes, then upload extraction).
        </p>

        <div className="mt-5 rounded-lg border border-indigo-200/80 bg-indigo-50/60 px-4 py-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-900/80">
            Composer preview
          </p>
          <p className="mt-2 text-sm font-medium text-indigo-950">{intakeResolution.headline}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-indigo-950/90">
            {intakeResolution.lines.map((line, i) => (
              <li key={`${line}-${i}`}>{line}</li>
            ))}
          </ul>
        </div>

        <div className="mt-8 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex flex-wrap items-start gap-3 border-b border-slate-200/80 pb-3">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
              1
            </span>
            <label className="flex min-w-0 flex-1 cursor-pointer gap-3">
              <input
                type="checkbox"
                className="mt-0.5 size-4 rounded border-slate-400"
                checked={includeScenarioReference}
                onChange={(e) => {
                  setIncludeScenarioReference(e.target.checked);
                  setError(null);
                }}
              />
              <span className="min-w-0">
                <span className="text-sm font-semibold text-slate-900">
                  Scenario reference narration
                  {includeScenarioReference ?
                    ""
                  : <span className="font-normal text-slate-400"> · off</span>}
                </span>
                <p className="mt-1 text-xs text-slate-600">
                  Injects scripted PO/email copy for whichever storyline you highlight — anchors deterministic seeds when
                  you layer other sources.
                </p>
              </span>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap gap-2 pl-10">
            {SAMPLE_LIBRARY.map((sample) => (
              <button
                key={sample.id}
                type="button"
                onClick={() => setSelectedSampleId(sample.id)}
                className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition ${
                  selectedSampleId === sample.id
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                }`}
              >
                {sample.title}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start gap-3 border-b border-slate-200/80 pb-3">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
              2
            </span>
            <label className="flex min-w-0 flex-1 cursor-pointer gap-3">
              <input
                type="checkbox"
                className="mt-0.5 size-4 rounded border-slate-400"
                checked={includePasteLane}
                onChange={(e) => {
                  setIncludePasteLane(e.target.checked);
                  setError(null);
                }}
              />
              <span className="min-w-0">
                <span className="text-sm font-semibold text-slate-900">
                  Paste customer narrative
                  {includePasteLane ?
                    ""
                  : <span className="font-normal text-slate-400"> · skipped</span>}
                </span>
                <p className="mt-1 text-xs text-slate-600">
                  Threads raw email/forwards/thread dumps after the scripted block when checked; leave unchecked to ignore
                  the textarea for this pass.
                </p>
              </span>
            </label>
          </div>
          <label className="mt-4 block pl-10">
            <span className="sr-only">Paste email or notes</span>
            <textarea
              value={pastedRawText}
              onChange={(e) => {
                setPastedRawText(e.target.value);
                setError(null);
              }}
              rows={5}
              aria-label="Paste email or notes"
              className={`w-full resize-y rounded-lg border px-3 py-2 text-sm placeholder:text-slate-400 focus:outline-none focus:ring-1 ${
                includePasteLane
                  ? "border-slate-300 text-slate-900 focus:border-slate-900 focus:ring-slate-900"
                  : "border-dashed border-slate-200 bg-slate-50 text-slate-500 focus:border-slate-400 focus:ring-slate-300"
              }`}
              placeholder="Paste forwarded email text or line items…"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="mt-3 pl-10 text-sm font-medium text-slate-700 underline decoration-slate-300 hover:text-slate-900"
            onClick={() => {
              setPastedRawText(DEMO_UNSTRUCTURED_ORDER_EMAIL);
              setError(null);
            }}
          >
            Load sample stress email
          </button>
        </div>

        <div className="mt-5 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start gap-3 border-b border-slate-200/80 pb-3">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
              3
            </span>
            <label className="flex min-w-0 flex-1 cursor-pointer gap-3">
              <input
                type="checkbox"
                className="mt-0.5 size-4 rounded border-slate-400"
                checked={includeUploadLane}
                onChange={(e) => {
                  setIncludeUploadLane(e.target.checked);
                  setError(null);
                }}
              />
              <span className="min-w-0">
                <span className="text-sm font-semibold text-slate-900">
                  Upload supplemental document
                  {includeUploadLane ?
                    ""
                  : <span className="font-normal text-slate-400"> · skipped</span>}
                </span>
                <p className="mt-1 text-xs text-slate-600">
                  Extracts searchable text from uploads when checked — useful for layering scans behind email context.
                  Sparse PDFs get a scaffold instead of doubling the scripted scenario block twice.
                </p>
              </span>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3 pl-10">
            <input ref={uploadInputRef} type="file" accept=".pdf,.txt,.jpeg,.jpg,.png" className="hidden" onChange={handleUpload} />
            <button
              type="button"
              onClick={() => uploadInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              <UploadCloud className="h-4 w-4" aria-hidden /> Upload file
            </button>
            {manualFileName ? (
              <span className={`text-xs text-slate-600 ${includeUploadLane ? "" : "opacity-65"}`}>
                {manualFileName}
              </span>
            ) : null}
          </div>
        </div>

        <div className="mt-6 rounded-lg border border-slate-100 bg-slate-50/80 px-4 py-3">
          <label className="flex cursor-pointer gap-3">
            <input
              type="checkbox"
              className="mt-0.5 size-4 rounded border-slate-400"
              checked={aiAssistExtract}
              disabled={Boolean(intakeTrace && intakeTrace.ai_assist_backend_configured === false)}
              onChange={(e) => {
                setAiAssistExtract(e.target.checked);
                setError(null);
              }}
            />
            <div>
              <span className="text-sm font-medium text-slate-900">Use AI-assisted extraction</span>
              <p className="text-xs text-slate-600">
                Optional server-side extraction. Output is schema-checked and never auto-approved.
              </p>
              {draft?.ai_extraction_assist_used ?
                <p className="mt-2 text-xs text-violet-800">AI hints were merged into the last draft (still review-gated).</p>
              : null}
              {intakeTrace?.ai_assist_requested && intakeTrace.ai_assist_backend_configured === false ?
                <p className="mt-2 text-xs text-amber-800">
                  AI was requested but the server has no API key — run stayed deterministic.
                </p>
              : null}
            </div>
          </label>
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            disabled={processing || !canRunIntake}
            onClick={requestProcess}
            className={`rounded-lg px-6 py-2.5 text-sm font-semibold text-white ${
              processing || !canRunIntake ? "bg-slate-400" : "bg-slate-900 hover:bg-slate-800"
            }`}
          >
            {processing ? "Working…" : "Process intake"}
          </button>
          <button
            type="button"
            onClick={clearIntakeSources}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <Eraser className="h-4 w-4" aria-hidden /> Clear paste &amp; file
          </button>
        </div>
        {error ? <p className="mt-4 text-sm text-red-700">{error}</p> : null}
      </section>

      {!draft ? (
        <p className="rounded-lg border border-dashed border-slate-200 px-6 py-8 text-center text-sm text-slate-500">
          Run <strong className="font-medium text-slate-700">Process intake</strong> to see the extraction summary,
          SKU table, and draft JSON.
        </p>
      ) : (
        <>
          {/* 3 Extraction summary */}
          <section className="mb-7 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-900">Extraction summary</h2>
            <dl className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-slate-500">Customer / company</dt>
                <dd className="mt-1 text-sm text-slate-900">{tidyField(draft.extracted_entities.organization)}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Contact</dt>
                <dd className="mt-1 text-sm text-slate-900">{tidyField(draft.extracted_entities.contact_display_name)}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Email</dt>
                <dd className="mt-1 break-all text-sm text-slate-900">{tidyField(draft.extracted_entities.contact_email)}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">PO number</dt>
                <dd className="mt-1 text-sm text-slate-900">{tidyField(draft.extracted_entities.po_status_display, "missing")}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Boat model</dt>
                <dd className="mt-1 text-sm text-slate-900">
                  {tidyField(draft.extracted_entities.boat_model_hint || draft.boat_model)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Hull number</dt>
                <dd className="mt-1 font-mono text-sm text-slate-900">
                  {tidyField(draft.extracted_entities.hull_number || draft.hull_number)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Requested ship date</dt>
                <dd className="mt-1 text-sm text-slate-900">{tidyField(draft.extracted_entities.requested_ship_date || draft.requested_ship_date, "missing")}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs font-medium text-slate-500">Shipping</dt>
                <dd className="mt-1 text-sm text-slate-900">{tidyField(draft.extracted_entities.shipping_status_display, "pending")}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs font-medium text-slate-500">Billing</dt>
                <dd className="mt-1 text-sm text-slate-900">{tidyField(draft.extracted_entities.billing_status_display)}</dd>
              </div>
            </dl>
          </section>

          {/* 4 Human review needed */}
          <section className="mb-7 rounded-lg border border-amber-200/90 bg-amber-50/50 p-5">
            <h2 className="text-sm font-semibold text-amber-950">Human review needed</h2>
            <dl className="mt-4 flex flex-wrap gap-8">
              <div>
                <dt className="text-xs font-medium text-amber-900/80">ERP entry ready?</dt>
                <dd className="mt-1 text-lg font-semibold text-slate-900">{erpReadyPlain}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-amber-900/80">Production handoff</dt>
                <dd className="mt-1 text-lg font-semibold text-slate-900">{productionHandoffPlain}</dd>
              </div>
            </dl>
            <p className="mt-4 text-xs text-slate-600">{draft.erp_handoff_panel.reason_plain}</p>
            <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-slate-800">
              {humanReviewReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </section>

          {/* 5 Recommended next actions */}
          <section className="mb-7 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-900">Recommended next actions</h2>
            <ul className="mt-4 list-none space-y-2 text-sm text-slate-800">
              {draft.recommended_human_actions.slice(0, 8).map((item) => (
                <li key={item} className="flex gap-2">
                  <span className="text-slate-400">·</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>

          {/* 6 Normalized document body */}
          <section className="mb-7 rounded-lg border border-slate-200 bg-white shadow-sm">
            <button
              type="button"
              onClick={() => setNormalizedOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-6 py-4 text-left text-sm font-semibold text-slate-900"
            >
              <span className="flex items-center gap-2">
                {normalizedOpen ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
                Normalized document body
              </span>
              <span className="text-xs font-normal text-slate-500">{rawTextPane.length} characters</span>
            </button>
            {normalizedOpen ?
              <div className="border-t border-slate-100 px-6 pb-6">
                <pre className="mt-4 max-h-96 overflow-auto rounded-lg bg-slate-900 px-4 py-3 text-xs leading-relaxed text-slate-100">
                  {rawTextPane.trim() ? rawTextPane : "—"}
                </pre>
              </div>
            : null}
          </section>

          {/* 7 Semantic classification — compact; details on demand */}
          {draft.intake_semantic_lines.length > 0 ?
            <section className="mb-7 rounded-lg border border-slate-200 bg-slate-50/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Semantic classification</h2>
                  <p className="mt-0.5 text-[11px] text-slate-600">
                    {contextRows.length} context row{contextRows.length === 1 ? "" : "s"} · {skuCandidateRows.length} SKU
                    candidate{skuCandidateRows.length === 1 ? "" : "s"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSemanticOpen((v) => !v)}
                  className="text-[11px] font-medium text-slate-700 underline decoration-slate-300 hover:text-slate-900"
                >
                  {semanticOpen ? "Hide line detail" : "Show line detail"}
                </button>
              </div>
              {!semanticOpen ?
                <ul className="mt-3 flex max-h-[4.5rem] flex-wrap gap-x-4 gap-y-1 overflow-hidden text-[11px] text-slate-700">
                  {skuCandidateRows.slice(0, 4).map((row) => (
                    <li key={row.id} className="max-w-[280px] truncate" title={row.raw_line}>
                      <span className="text-slate-400">{row.routed_to_matcher ? "●" : "○"} </span>
                      {row.raw_line.slice(0, 72)}
                      {row.raw_line.length > 72 ? "…" : ""}
                    </li>
                  ))}
                  {skuCandidateRows.length > 4 ?
                    <li className="text-slate-500">+{skuCandidateRows.length - 4} more</li>
                  : null}
                </ul>
              : (
                <div className="mt-4 grid gap-4 border-t border-slate-200/80 pt-4 md:grid-cols-2">
                  <div>
                    <h3 className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Context</h3>
                    <ul className="mt-2 max-h-40 space-y-1 overflow-auto text-[11px] leading-snug text-slate-800">
                      {contextRows.length ?
                        contextRows.map((row) => (
                          <li key={row.id} className="border-b border-slate-100 pb-1">
                            <span className="text-slate-500">{row.classification.replace(/_/g, " ")} · </span>
                            {row.raw_line.slice(0, 140)}
                            {row.raw_line.length > 140 ? "…" : ""}
                          </li>
                        ))
                      : <li className="text-slate-500">None</li>}
                    </ul>
                  </div>
                  <div>
                    <h3 className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">SKU candidates</h3>
                    <ul className="mt-2 max-h-40 space-y-1 overflow-auto text-[11px] leading-snug text-slate-800">
                      {skuCandidateRows.length ?
                        skuCandidateRows.map((row) => (
                          <li key={row.id} className="border-b border-slate-100 pb-1">
                            {row.routed_to_matcher ? "Matched · " : "Skipped · "}
                            {row.raw_line.slice(0, 140)}
                            {row.raw_line.length > 140 ? "…" : ""}
                          </li>
                        ))
                      : <li className="text-slate-500">None</li>}
                    </ul>
                  </div>
                </div>
              )}
            </section>
          : null}

          {/* 8 SKU reconciliation */}
          <section className="mb-7 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-slate-900">SKU reconciliation</h2>
              <p className="mt-0.5 text-[11px] text-slate-600">
                Draft suggestions — confirm in catalog before ERP entry.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                    <th className="px-3 py-2">Customer text</th>
                    <th className="whitespace-nowrap px-2 py-2">SKU</th>
                    <th className="hidden min-w-[140px] px-2 py-2 sm:table-cell">Title</th>
                    <th className="whitespace-nowrap px-2 py-2">Confidence</th>
                    <th className="px-2 py-2">Review</th>
                    <th className="min-w-[120px] px-2 py-2">Reason</th>
                    <th className="hidden min-w-[100px] px-2 py-2 lg:table-cell">Action</th>
                  </tr>
                </thead>
                <tbody className="text-[12px] text-slate-800">
                  {draft.line_items.length ?
                    draft.line_items.map((item, index) => {
                      const wb = workbookBadge(item);
                      const mk = `${index}-${item.matched_part_number}`;
                      const pres = confidencePresentation(item, index);
                      return (
                        <tr
                          key={mk}
                          className={`border-b border-slate-100 border-l-[3px] ${classifyRowTone(item)} ${pres.rowMutedClass}`}
                        >
                          <td className="max-w-[min(260px,32vw)] px-3 py-1.5 align-top">
                            <p className="line-clamp-2 leading-snug">{item.raw_description}</p>
                            <details className="mt-1 text-[10px] text-slate-500">
                              <summary className="cursor-pointer select-none text-slate-600 hover:text-slate-900">
                                Catalog · signals
                              </summary>
                              <div className="mt-1 flex flex-wrap gap-0.5">
                                <span className={`rounded px-1 py-px ${wb.className} border text-[9px]`}>{wb.label}</span>
                                <span className="rounded border border-slate-200 bg-white px-1 py-px text-[9px] text-slate-600">
                                  {item.catalog_source}
                                </span>
                                {item.match_reason_codes.map((c) => (
                                  <span
                                    key={c}
                                    className="rounded bg-slate-100 px-1 py-px font-mono text-[9px] text-slate-700"
                                  >
                                    {c.replace(/_/g, " ")}
                                  </span>
                                ))}
                                {item.uncertainty_flags.map((c) => (
                                  <span
                                    key={c}
                                    className="rounded bg-amber-50 px-1 py-px font-mono text-[9px] text-amber-950"
                                  >
                                    {c.replace(/_/g, " ")}
                                  </span>
                                ))}
                              </div>
                              <button
                                type="button"
                                className="mt-1 text-left text-[10px] font-medium text-slate-700 underline decoration-slate-300"
                                onClick={() =>
                                  setReviewMockTick((prev) => ({
                                    ...prev,
                                    [mk]: prev[mk] ? "" : `Noted (${new Date().toLocaleTimeString()})`,
                                  }))
                                }
                              >
                                Mock: mark reviewed
                              </button>
                              {reviewMockTick[mk] ?
                                <p className="mt-0.5 text-[10px] text-emerald-800">{reviewMockTick[mk]}</p>
                              : null}
                            </details>
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 align-top font-mono text-[11px] font-semibold text-slate-900">
                            {item.matched_part_number}
                          </td>
                          <td className="hidden max-w-[180px] px-2 py-1.5 align-top leading-snug text-slate-700 sm:table-cell">
                            <span className="line-clamp-2">{item.canonical_catalog_title?.trim() || "—"}</span>
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 align-top">
                            <span
                              className={`inline-flex flex-col gap-0 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-tight ${pres.chipClass}`}
                            >
                              <span>{pres.band}</span>
                              <span className="font-normal text-slate-600">{pres.percent}%</span>
                            </span>
                          </td>
                          <td className="px-2 py-1.5 align-top text-[11px] font-medium">
                            {item.needs_review ?
                              <span className="text-amber-900">Yes</span>
                            : <span className="text-slate-600">No</span>}
                          </td>
                          <td className="max-w-[200px] px-2 py-1.5 align-top text-[11px] leading-snug text-slate-700">
                            <span className="line-clamp-3">{item.review_reason || "—"}</span>
                          </td>
                          <td className="hidden max-w-[160px] px-2 py-1.5 align-top text-[11px] leading-snug text-slate-700 lg:table-cell">
                            <span className="line-clamp-2">{suggestedRowAction(item)}</span>
                          </td>
                        </tr>
                      );
                    })
                  : (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-sm text-slate-500">
                        No SKU lines extracted for this intake.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* 9 Draft JSON */}
          <section className="mb-7 rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
              <button
                type="button"
                onClick={() => setJsonOpen((v) => !v)}
                className="flex items-center gap-2 text-sm font-semibold text-slate-900"
              >
                {jsonOpen ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
                Draft work order JSON
              </button>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCopyDraft}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                >
                  <Clipboard className="h-3.5 w-3.5" aria-hidden />
                  {copyPulse ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={handleExportDraft}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden /> Export
                </button>
              </div>
            </div>
            {jsonOpen ?
              <pre className="max-h-[min(70vh,28rem)] overflow-auto p-6 text-xs leading-relaxed text-slate-800">
                {JSON.stringify(draft, null, 2)}
              </pre>
            : null}
          </section>

          {/* 10 Potential operational value */}
          <section className="mb-7 rounded-lg border border-slate-200/90 bg-slate-50/60 p-5">
            <h2 className="text-sm font-semibold text-slate-900">Potential operational value</h2>
            <ul className="mt-3 list-none space-y-2 text-[13px] leading-snug text-slate-700">
              <li className="flex gap-2">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-slate-400" aria-hidden />
                Reduce planner time spent interpreting forwarded customer emails
              </li>
              <li className="flex gap-2">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-slate-400" aria-hidden />
                Catch missing catalog references before production handoff
              </li>
              <li className="flex gap-2">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-slate-400" aria-hidden />
                Standardize intake formatting across customer service workflows
              </li>
              <li className="flex gap-2">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-slate-400" aria-hidden />
                Create reviewable structured order drafts from unstructured requests
              </li>
            </ul>
          </section>

          {/* 11 Activity (human-readable) */}
          {operationalAudit.length > 0 ?
            <section className="mb-14 rounded-lg border border-slate-200/90 bg-white p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Activity</h2>
              <p className="mt-0.5 text-[11px] text-slate-500">Recent steps on this draft (newest last).</p>
              <ol className="mt-3 space-y-2.5 border-l border-slate-200 pl-3">
                {operationalAudit.map((evt, idx) => {
                  const when = (() => {
                    const t = Date.parse(evt.at);
                    return Number.isNaN(t) ? evt.at : new Date(t).toLocaleString();
                  })();
                  return (
                    <li key={`${evt.at}-${idx}`} className="relative text-[11px] text-slate-600">
                      <span className="absolute -left-3 top-1.5 h-1.5 w-1.5 -translate-x-px rounded-full bg-slate-300" />
                      <time className="font-mono text-[10px] text-slate-400">{when}</time>
                      <p className="font-medium text-slate-800">{evt.title}</p>
                      {evt.body.length ?
                        <ul className="mt-0.5 list-none space-y-0.5 pl-0 text-slate-600">
                          {evt.body.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                      : null}
                    </li>
                  );
                })}
              </ol>
            </section>
          : null}
        </>
      )}
    </div>
  );
}
