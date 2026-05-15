## MPI AI Order Intake Review

**One-day prototype:** turn messy inbound orders (emails, forwards, pasted text, uploads) into a **draft work order JSON** so a planner can finish the job safely. Nothing writes to ERP. Human review stays required end-to-end.

---

### What this is for

Messy intake → normalized text → **semantic classification** (what is a real line item vs. notes) → **SKU suggestions** tied to MPI sample workbook + deterministic fallback catalog → **confidence signals** → **explicit review blockers** → downloadable **draft JSON** and a short audit trail.

Optional **`OPENAI_API_KEY`** enables **AI-assisted extraction** server-side only. It merges hints into an already-deterministic pipeline; schemas still validate output, and drafts stay **never auto-approved**.

---

### What works locally

| Area | Behavior |
| --- | --- |
| Next.js dashboard | Paste, upload (e.g. PDF), pick a demo scenario, run **Process intake** |
| `/api/process-order` | Loads workbook when present (`data/Sample Data (1).xlsx`), otherwise fallback catalog |
| SKU matching | Reconciliation bands (strong match vs. **needs catalog confirmation** vs. unresolved) |
| Review gate | `draft_review_required`, ERP entry / production handoff blockers, recommended actions |
| Optional AI | Checkbox + server merge when key is set; see audit for what ran |

---

### What is mocked or incomplete

| Area | Notes |
| --- | --- |
| Email inbox | No live mailbox — paste or upload only |
| OCR / handwriting | Not production OCR; scans may be thin text |
| Database | No persistence except your browser + downloaded JSON |
| ERP | **No reads or writes** to real ERP (workbook file + local catalog only) |
| Roles / approvals | No login; “human review” is a policy flag, not RBAC |

---

### How to run

```bash
cd ~/Desktop/mpi-ai-order-intake-review
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Optional: regenerate frozen sample JSON under `outputs/` after changing extractors:

```bash
npm run export-samples
```

---

### Why AI is optional

Deterministic extraction should work for demos and hiring reviews without any vendor API. When AI is on, it only **suggests** structured fragments; the server still **schema-checks** and keeps **review blockers**. If the key is missing, the UI stays honest and the run stays deterministic.

---

### Why human review is required

Shop orders are binding: PO numbers, ship-to, materials, and revisions have to match what the customer signed. The tool **surfaces uncertainty**; it does not certify truth. Planners confirm SKUs, shipping, and paperwork before **ERP entry**.

---

### Production next steps (practical)

1. **Better OCR** for scan-heavy PDFs and photos of forms.  
2. **Inbox connector** (read-only first) with clear retention rules.  
3. **Persist drafts** in a database with status and assignee.  
4. **Authoritative catalog / ERP read-only** lookup before any writeback.  
5. **Role-based approval** (intake vs. production vs. finance).  
6. **Feedback loop** from corrected orders into aliases and review hints.  
7. **ERP writeback** only after controls, audit, and sign-off are proven—later, not first.

---

### Security note for evaluators

Treat uploads as customer data. This build does not implement enterprise retention, SSO, or AV scanning—call those out in any real deployment.
# mpi-prototype
