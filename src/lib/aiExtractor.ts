/**
 * Optional OpenAI-assisted intake hints — server-side only when OPENAI_API_KEY is set.
 * Never replaces deterministic extraction; merges schema-validated JSON hints only.
 */

import { z } from "zod";

import type { AuditEntry, DraftWorkOrder } from "@/lib/orderSchema";

/** Strict envelope for assistant JSON output */
export const aiAssistMergeSchema = z
  .object({
    planner_summary_addon: z.string().max(6000).optional(),
    supplementary_missing_hints: z.array(z.string().max(500)).max(12).optional(),
    supplementary_risk_flags: z.array(z.string().max(480)).max(12).optional(),
  })
  .strict();

export type AiAssistMerge = z.infer<typeof aiAssistMergeSchema>;

/**
 * Calls OpenAI (JSON-only) and converts to DraftWorkOrder partial fields planners may review.
 */
export async function extractWithAI(
  inputText: string,
): Promise<Partial<DraftWorkOrder>> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return {};

  const clipped = inputText.slice(0, 14_500);
  if (!clipped.trim()) return {};

  const model = process.env.OPENAI_EXTRACTION_MODEL ?? "gpt-4o-mini";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content:
            `Return ONLY JSON with optional keys {\"planner_summary_addon\"?: string, \"supplementary_missing_hints\"?: string[], \"supplementary_risk_flags\"?: string[]} for Miami Prestige Interiors marine upholstery intake. Summarize ambiguities. Never approve PO or ERP. Never invent SKUs. Never claim approvals.`,
        },
        { role: "user", content: clipped },
      ],
      response_format: { type: "json_object" },
      temperature: 0.15,
      max_completion_tokens: 900,
    }),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(
      `OpenAI request failed (${res.status}): ${err.slice(0, 520)}`,
    );
  }

  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const raw = payload.choices?.[0]?.message?.content?.trim();
  if (!raw) return {};

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return {};
  }

  const parsed = aiAssistMergeSchema.safeParse(json);
  if (!parsed.success) return {};

  const addon = (parsed.data.planner_summary_addon ?? "").trim();

  const out: Partial<DraftWorkOrder> = {};

  if (addon.length)
    out.human_review_summary =
      `\n\n[AI-assisted narrative — structured output validated locally; deterministic gates untouched]\n${addon}`;

  if (parsed.data.supplementary_missing_hints?.length)
    out.missing_information = parsed.data.supplementary_missing_hints.map(
      (h) => `[AI hint · review required] ${h}`,
    );

  if (parsed.data.supplementary_risk_flags?.length)
    out.potential_issues = parsed.data.supplementary_risk_flags.map(
      (h) => `[AI observation · review required] ${h}`,
    );

  return out;
}

export function aiAssistTouchesDraft(partial: Partial<DraftWorkOrder>): boolean {
  return Boolean(
    partial.human_review_summary?.trim() ||
      partial.missing_information?.length ||
      partial.potential_issues?.length,
  );
}

/**
 * Merges AI partial onto finalized deterministic draft — never relaxes ERP entry / blocker payloads.
 */
export function mergeAiAssistIntoDraft(
  base: DraftWorkOrder,
  partial: Partial<DraftWorkOrder>,
): DraftWorkOrder {
  if (!aiAssistTouchesDraft(partial)) return base;

  const auditEntry: AuditEntry = {
    at: new Date().toISOString(),
    action: "ai_extraction.used",
    detail:
      "Structured AI-assisted hints appended (optional toggle) — blocker checks remain deterministic-first; no ERP write.",
  };

  return {
    ...base,
    human_review_summary: `${base.human_review_summary}${partial.human_review_summary ?? ""}`,
    missing_information: dedupeSeq(
      base.missing_information,
      partial.missing_information ?? [],
    ),
    potential_issues: dedupeSeq(
      base.potential_issues,
      partial.potential_issues ?? [],
    ),
    ai_extraction_assist_used: true,
    audit_log: [...base.audit_log, auditEntry],
  };
}

function dedupeSeq(primary: string[], extras: string[]) {
  return [
    ...new Set(
      [...primary, ...extras].map((x) => x.trim()).filter(Boolean),
    ),
  ];
}
