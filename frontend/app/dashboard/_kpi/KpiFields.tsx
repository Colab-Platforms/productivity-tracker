"use client";

import { useState } from "react";
import { EMPTY_KPI_FORM, MAX_KPI_FILES, MAX_KPI_TOTAL_BYTES, kpiProblem, prettySize, readFileAsDataUrl, type KpiFormState, type MyKpi } from "./kpiTypes";

const input = "mt-1 w-full min-w-0 rounded-xl border border-indigo-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-indigo-500";

// The optional "KPI and work details" part of the Daily Tasks form: pick one of YOUR assigned KPIs, then say what was actually done (brand, deliverables,
// published links, supporting files). It is part of the same task, entered once. Nothing here is a target.
export function KpiFields({ kpis, value, onChange }: { kpis: MyKpi[]; value: KpiFormState; onChange: (v: KpiFormState) => void }) {
  const [fileError, setFileError] = useState("");
  if (kpis.length === 0) return null;
  const chosen = kpis.find((k) => k.kpiId === value.kpiId) ?? null;
  const set = (patch: Partial<KpiFormState>) => onChange({ ...value, ...patch });
  const problem = kpiProblem(value);

  async function addFiles(list: FileList | null) {
    setFileError("");
    if (!list || list.length === 0) return;
    const next = [...value.files];
    let total = next.reduce((s, f) => s + f.size, 0);
    for (const f of Array.from(list)) {
      if (next.length >= MAX_KPI_FILES) { setFileError(`You can attach at most ${MAX_KPI_FILES} files.`); break; }
      if (!/^(application\/pdf|image\/(jpeg|png|webp)|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/.test(f.type)) { setFileError(`${f.name}: attach a PDF, image or Word file (put video links in the links box).`); continue; }
      if (total + f.size > MAX_KPI_TOTAL_BYTES) { setFileError(`The files together may be at most ${prettySize(MAX_KPI_TOTAL_BYTES)}.`); break; }
      try {
        next.push({ fileName: f.name, data: await readFileAsDataUrl(f), size: f.size });
        total += f.size;
      } catch (e) { setFileError(e instanceof Error ? e.message : "Could not read that file."); }
    }
    set({ files: next });
  }

  return (
    <div className="space-y-3 rounded-xl border border-indigo-100 bg-[#F7F9F9] p-4" data-testid="kpi-fields">
      <label className="block text-xs text-slate-500">
        Related KPI <span className="text-slate-400">(optional)</span>
        <select value={value.kpiId} onChange={(e) => onChange(e.target.value ? { ...value, kpiId: e.target.value } : { ...EMPTY_KPI_FORM })} className={input} data-testid="kpi-select">
          <option value="">Not linked to a KPI</option>
          {kpis.map((k) => <option key={k.kpiId} value={k.kpiId}>{k.name} · {k.frequencyLabel}</option>)}
        </select>
        <span className="mt-1 block text-[11px] text-slate-400">Pick one of your assigned KPIs if this task is part of it. Recurring KPI work is not treated as a repeated task just because the wording is similar.</span>
      </label>

      {chosen && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="min-w-0 text-xs text-slate-500">
              Brand or project name <span className="text-slate-400">(optional)</span>
              <input value={value.brand} maxLength={120} onChange={(e) => set({ brand: e.target.value })} placeholder="e.g. the brand this work is for" className={input} />
            </label>
            <label className="min-w-0 text-xs text-slate-500">
              Deliverables completed <span className="text-slate-400">(optional)</span>
              <input value={value.deliverablesCount} inputMode="numeric" onChange={(e) => set({ deliverablesCount: e.target.value.replace(/[^\d]/g, "") })} placeholder="How many were actually done" className={input} />
            </label>
          </div>
          <label className="block text-xs text-slate-500">
            What was delivered <span className="text-slate-400">(optional)</span>
            <textarea value={value.deliverablesNote} maxLength={1000} rows={2} onChange={(e) => set({ deliverablesNote: e.target.value })} placeholder="e.g. 2 static posts and 1 carousel for the launch" className={`${input} resize-y break-words [overflow-wrap:anywhere]`} />
          </label>
          <label className="block text-xs text-slate-500">
            Published content links <span className="text-slate-400">(optional, one per line)</span>
            <textarea value={value.linksText} rows={2} onChange={(e) => set({ linksText: e.target.value })} placeholder="https://..." className={`${input} resize-y break-all`} />
          </label>
          <div className="text-xs text-slate-500">
            Supporting attachments <span className="text-slate-400">(optional · PDF, image or Word · up to {MAX_KPI_FILES} files, {prettySize(MAX_KPI_TOTAL_BYTES)} together)</span>
            <input type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,.doc,.docx" onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-indigo-700" data-testid="kpi-file" />
            {value.files.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-2">
                {value.files.map((f, i) => (
                  <li key={i} className="flex max-w-full items-center gap-2 rounded-lg bg-white px-2.5 py-1 text-xs text-slate-700 shadow-sm">
                    <span className="truncate">{f.fileName}</span><span className="shrink-0 text-slate-400">{prettySize(f.size)}</span>
                    <button type="button" onClick={() => set({ files: value.files.filter((_, j) => j !== i) })} className="shrink-0 text-rose-600 hover:underline" aria-label={`Remove ${f.fileName}`}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
            {fileError && <p className="mt-1 text-[11px] text-rose-600">{fileError}</p>}
          </div>
          {problem && <p className="text-[11px] text-rose-600" role="alert">{problem}</p>}
        </>
      )}
    </div>
  );
}
