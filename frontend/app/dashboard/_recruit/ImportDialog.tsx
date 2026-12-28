"use client";

import { useEffect, useMemo, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { Modal } from "../_employees/Modal";
import { Chip, btnGhost, btnPrimary, errText, fileToBase64, inputCls } from "./shared";

type Job = { id: string; title: string; status: string; company: string };
type Row = { rowNumber: number; status: string; problems: unknown[]; name: string; phone: string; email: string; groupKey: string; jobTitle: string; jobCompany: string; location?: string; experience?: string; currentCtc?: string; expectedCtc?: string; noticePeriod?: string; remarks?: string };
type Group = {
  key: string; title: string; companyText: string; count: number; status: "MATCHED" | "MISSING" | "AMBIGUOUS_JOB" | "NO_TITLE"; jobId: string | null;
  jobOptions: { id: string; title: string; company: string }[]; companyOptions: { id: string; name: string }[];
};
type Preview = {
  counts: { total: number; valid: number; invalid: number; duplicateInFile: number; alreadyInJob: number };
  hasJobTitle: boolean;
  columnsInFile?: number;
  keepsAllColumns?: boolean;
  groups: Group[];
  rows: Row[];
  recruiters: { id: string; name: string; load: number; company: string }[];
};
// What HR decides for a job role that the system could not match by itself.
type Choice = { mode: "skip" } | { mode: "create"; platformId: string } | { mode: "job"; jobId: string } | { mode: "unset" };

const STATUS_TEXT: Record<string, string> = { VALID: "Will be imported", INVALID: "Needs fixing", DUPLICATE_IN_FILE: "Repeated for this role", ALREADY_IN_JOB: "Already in this role" };
const problemText = (p: unknown[]) => p.map((x) => (typeof x === "string" ? x : (x as { message?: string }).message ?? "")).filter(Boolean).join(" ");

/** Import candidates. One file can hold several job roles: each role is matched to an existing job role (or HR chooses what to do), then the candidates of every role are shared equally among the ticked recruiters. */
export default function ImportDialog({ onClose, onDone, defaultJobId }: { onClose: () => void; onDone: (summary: string) => void; defaultJobId?: string }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobId, setJobId] = useState(defaultJobId ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [b64, setB64] = useState("");
  const [prev, setPrev] = useState<Preview | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => { apiGet<{ jobs: Job[] }>("/recruit/jobs").then((r) => setJobs(r.jobs.filter((j) => j.status === "OPEN"))).catch((e) => setErr(errText(e))); }, []);

  async function check() {
    if (!file) return;
    setBusy(true); setErr("");
    try {
      const data = await fileToBase64(file);
      setB64(data);
      const p = await apiPost<Preview>("/recruit/import/preview", { ...(jobId ? { jobId } : {}), fileName: file.name, contentBase64: data });
      setPrev(p); setPicked(new Set(p.recruiters.map((r) => r.id))); setSkip(new Set());
      const init: Record<string, Choice> = {};
      for (const g of p.groups) if (g.status !== "MATCHED") init[g.key] = g.status === "MISSING" && g.companyOptions.length === 1 ? { mode: "create", platformId: g.companyOptions[0].id } : { mode: "unset" };
      setChoices(init);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }

  const choiceOk = (c: Choice | undefined): boolean => !!c && (c.mode === "skip" || (c.mode === "create" && !!c.platformId) || (c.mode === "job" && !!c.jobId));
  const unresolved = prev ? prev.groups.filter((g) => g.status !== "MATCHED" && !choiceOk(choices[g.key])).length : 0;
  const skippedKeys = useMemo(() => new Set(Object.entries(choices).filter(([, c]) => c.mode === "skip").map(([k]) => k)), [choices]);
  const importable = prev ? prev.rows.filter((r) => r.status === "VALID" && !skip.has(r.rowNumber) && !skippedKeys.has(r.groupKey)).length : 0;

  async function commit() {
    if (!file || !prev) return;
    setBusy(true); setErr("");
    try {
      const groups: Record<string, { skip?: boolean; jobId?: string; platformId?: string }> = {};
      for (const [k, c] of Object.entries(choices)) groups[k] = c.mode === "skip" ? { skip: true } : c.mode === "create" ? { platformId: c.platformId } : c.mode === "job" ? { jobId: c.jobId } : {};
      const r = await apiPost<{ imported: number; skipped: number; perRecruiter: { name: string; assigned: number }[]; createdRoles: { title: string; company: string }[] }>("/recruit/import/commit", {
        ...(jobId ? { jobId } : {}), fileName: file.name, contentBase64: b64, recruiterIds: [...picked], excludeRows: [...skip], groups,
      });
      const made = r.createdRoles.length ? ` New role${r.createdRoles.length === 1 ? "" : "s"}: ${r.createdRoles.map((x) => x.title).join(", ")}.` : "";
      onDone(`Imported ${r.imported} candidate${r.imported === 1 ? "" : "s"} (${r.skipped} skipped).${made} ${r.perRecruiter.filter((p) => p.assigned > 0).map((p) => `${p.name}: ${p.assigned}`).join(", ")}`);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }
  const set = (k: string, c: Choice) => setChoices((s) => ({ ...s, [k]: c }));

  return (
    <Modal title="Import candidates" subtitle="Excel (.xlsx) or CSV. Nothing is saved until you press Import." onClose={onClose} width="max-w-4xl"
      footer={<>
        <button className={btnGhost} onClick={onClose}>Cancel</button>
        {!prev ? <button className={btnPrimary} disabled={busy || !file} onClick={check}>{busy ? "Checking…" : "Check file"}</button>
          : <button className={btnPrimary} disabled={busy || picked.size === 0 || importable === 0 || unresolved > 0} onClick={commit}>{busy ? "Importing…" : `Import ${importable} candidate${importable === 1 ? "" : "s"}`}</button>}
      </>}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">File</span>
            <input type="file" accept=".xlsx,.csv" className={`${inputCls} pt-2`} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPrev(null); }} />
          </label>
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Job role for rows with no job_title <span className="font-normal text-[var(--text-secondary)]">(optional)</span></span>
            <select className={inputCls} value={jobId} onChange={(e) => { setJobId(e.target.value); setPrev(null); }}>
              <option value="">None: the file names the role</option>
              {jobs.map((j) => <option key={j.id} value={j.id}>{j.title} · {j.company}</option>)}
            </select>
          </label>
        </div>
        <p className="text-xs text-[var(--text-secondary)]">Needs a Name column and a Phone or Email column. A job_title column (and company name) sends each row to its own job role. Also read: Location, Total EXP, Current CTC, Exp CTC, Notice period, remarks, CV link.</p>
        {err && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        {prev && (
          <>
            <div className="flex flex-wrap gap-2 text-sm">
              <Chip tone="bg-emerald-100 text-emerald-800">{prev.counts.valid} ready</Chip>
              {prev.counts.invalid > 0 && <Chip tone="bg-rose-100 text-rose-800">{prev.counts.invalid} need fixing</Chip>}
              {prev.counts.duplicateInFile > 0 && <Chip tone="bg-amber-100 text-amber-800">{prev.counts.duplicateInFile} repeated for the same role</Chip>}
              {prev.counts.alreadyInJob > 0 && <Chip tone="bg-amber-100 text-amber-800">{prev.counts.alreadyInJob} already in that role</Chip>}
              <span className="text-[var(--text-secondary)]">of {prev.counts.total} rows. Only the ready rows are imported.</span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]" data-testid="all-columns-note">
              {prev.keepsAllColumns ? `All ${prev.columnsInFile ?? ""} columns of the file are saved with each candidate (see "From the imported sheet" in the candidate). The table below shows the main ones.` : "Only the main columns can be saved until the database update for full sheet storage is applied."}
            </p>

            <div data-testid="role-groups" className="space-y-2">
              <p className="text-sm font-medium text-slate-700">Job roles in this file</p>
              {prev.groups.map((g) => {
                const c = choices[g.key];
                const label = g.status === "NO_TITLE" ? "Rows with no job title" : `${g.title}${g.companyText ? ` · ${g.companyText}` : ""}`;
                return (
                  <div key={g.key} data-testid="role-group" className="rounded-xl border border-[var(--border)] p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium text-slate-900">{label} <span className="font-normal text-[var(--text-secondary)]">({g.count} row{g.count === 1 ? "" : "s"})</span></p>
                      {g.status === "MATCHED" && <Chip tone="bg-emerald-100 text-emerald-800">Matched to an existing role</Chip>}
                      {g.status !== "MATCHED" && choiceOk(c) && c?.mode !== "unset" && <Chip tone="bg-sky-100 text-sky-800">Decided</Chip>}
                      {g.status !== "MATCHED" && (!choiceOk(c) || c?.mode === "unset") && <Chip tone="bg-amber-100 text-amber-800">Choose</Chip>}
                    </div>
                    {g.status === "MATCHED" && <p className="mt-1 text-xs text-[var(--text-secondary)]">{(() => { const j = jobs.find((x) => x.id === g.jobId); return j ? `Goes to ${j.title} · ${j.company}` : "Goes to the matching open role."; })()}</p>}
                    {g.status !== "MATCHED" && (
                      <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto]">
                        <select aria-label={`What to do with ${label}`} className={inputCls}
                          value={c?.mode === "create" ? `create:${c.platformId}` : c?.mode === "job" ? `job:${c.jobId}` : c?.mode === "skip" ? "skip" : ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === "skip") set(g.key, { mode: "skip" });
                            else if (v.startsWith("create:")) set(g.key, { mode: "create", platformId: v.slice(7) });
                            else if (v.startsWith("job:")) set(g.key, { mode: "job", jobId: v.slice(4) });
                            else set(g.key, { mode: "unset" });
                          }}>
                          <option value="">Choose what to do…</option>
                          {g.status === "MISSING" && g.companyOptions.map((co) => <option key={co.id} value={`create:${co.id}`}>Create the role “{g.title}” in {co.name}</option>)}
                          {g.status === "AMBIGUOUS_JOB" && g.jobOptions.map((j) => <option key={j.id} value={`job:${j.id}`}>Use {j.title} · {j.company}</option>)}
                          {(g.status === "NO_TITLE" || g.status === "MISSING") && jobs.length > 0 && <optgroup label="Use an existing role">{jobs.map((j) => <option key={j.id} value={`job:${j.id}`}>{j.title} · {j.company}</option>)}</optgroup>}
                          <option value="skip">Skip these rows</option>
                        </select>
                      </div>
                    )}
                  </div>
                );
              })}
              {unresolved > 0 && <p className="text-xs text-amber-700">{unresolved} role{unresolved === 1 ? " needs" : "s need"} a choice before you can import.</p>}
            </div>

            <div>
              <p className="mb-1 text-sm font-medium text-slate-700">Share equally among <span className="font-normal text-[var(--text-secondary)]">(inside each role)</span></p>
              <div className="flex flex-wrap gap-2">
                {prev.recruiters.map((r) => (
                  <label key={r.id} className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${picked.has(r.id) ? "border-indigo-400 bg-indigo-50 text-indigo-900" : "border-indigo-100 text-slate-600"}`}>
                    <input type="checkbox" checked={picked.has(r.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} />
                    {r.name}<span className="text-xs text-[var(--text-secondary)]">({r.load} open{new Set(prev.recruiters.map((x) => x.company)).size > 1 ? `, ${r.company}` : ""})</span>
                  </label>
                ))}
                {prev.recruiters.length === 0 && <p className="text-sm text-rose-700">No active recruiters yet. Add one under Recruiters first.</p>}
              </div>
            </div>
            <div className="max-h-72 overflow-auto rounded-xl border border-[var(--border)]">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-[var(--card)] text-xs uppercase tracking-wide text-[var(--text-secondary)]"><tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Company</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">E-mail</th><th className="px-3 py-2">Location</th><th className="px-3 py-2">Exp.</th><th className="px-3 py-2">Current CTC</th><th className="px-3 py-2">Exp. CTC</th><th className="px-3 py-2">Notice</th><th className="px-3 py-2">Remarks</th><th className="px-3 py-2">Result</th><th className="px-3 py-2">Skip</th></tr></thead>
                <tbody>
                  {prev.rows.map((r) => (
                    <tr key={r.rowNumber} className={`border-t border-[var(--border)] ${skippedKeys.has(r.groupKey) ? "opacity-50" : ""}`}>
                      <td className="px-3 py-2">{r.rowNumber}</td><td className="px-3 py-2">{r.name}</td><td className="px-3 py-2">{r.jobTitle || "–"}</td><td className="px-3 py-2">{r.jobCompany || "–"}</td><td className="px-3 py-2">{r.phone}</td><td className="px-3 py-2">{r.email}</td><td className="px-3 py-2">{r.location || "–"}</td><td className="px-3 py-2">{r.experience || "–"}</td><td className="px-3 py-2">{r.currentCtc || "–"}</td><td className="px-3 py-2">{r.expectedCtc || "–"}</td><td className="px-3 py-2">{r.noticePeriod || "–"}</td><td className="max-w-[14rem] truncate px-3 py-2" title={r.remarks}>{r.remarks || "–"}</td>
                      <td className="px-3 py-2"><span className={r.status === "VALID" ? "text-emerald-700" : "text-rose-700"}>{STATUS_TEXT[r.status] ?? r.status}</span>{r.status !== "VALID" && <span className="block text-xs text-[var(--text-secondary)]">{problemText(r.problems)}</span>}</td>
                      <td className="px-3 py-2">{r.status === "VALID" && <input type="checkbox" aria-label={`Skip row ${r.rowNumber}`} checked={skip.has(r.rowNumber)} onChange={() => setSkip((s) => { const n = new Set(s); if (n.has(r.rowNumber)) n.delete(r.rowNumber); else n.add(r.rowNumber); return n; })} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
