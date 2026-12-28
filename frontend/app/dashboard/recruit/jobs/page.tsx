"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { Modal } from "../../_employees/Modal";
import { Chip, NotReady, areaCls, btnGhost, btnPrimary, errText, inputCls, useRecruitMe } from "../../_recruit/shared";

type Job = { id: string; title: string; description: string | null; status: "OPEN" | "CLOSED"; company: string; platformId: string; total: number };

export default function JobsPage() {
  const { me, ok } = useRecruitMe({ hrOnly: true });
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [edit, setEdit] = useState<Partial<Job> | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => apiGet<{ jobs: Job[] }>("/recruit/jobs").then((r) => setJobs(r.jobs)).catch((e) => setErr(errText(e))), []);
  useEffect(() => { if (ok) load(); }, [ok, load]);

  async function save() {
    if (!edit) return;
    setBusy(true); setErr("");
    try {
      if (edit.id) await apiPatch(`/recruit/jobs/${edit.id}`, { title: edit.title, description: edit.description ?? "" });
      else await apiPost("/recruit/jobs", { title: edit.title, description: edit.description ?? "", platformId: edit.platformId });
      setEdit(null); await load();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }
  async function toggle(j: Job) {
    setErr("");
    try { await apiPatch(`/recruit/jobs/${j.id}`, { status: j.status === "OPEN" ? "CLOSED" : "OPEN" }); await load(); } catch (e) { setErr(errText(e)); }
  }

  if (me && !me.ready) return <NotReady />;
  if (!ok) return null;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-[var(--text-secondary)]">A job role is what you import candidates for.</p>
        <button className={btnPrimary} onClick={() => setEdit({ title: "", description: "", platformId: me?.defaultCompanyId })}>Add job role</button>
      </div>
      {err && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {jobs?.map((j) => (
          <div key={j.id} className="rounded-2xl bg-[var(--card)] p-5 shadow-[var(--shadow-card)]">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-base font-semibold text-slate-900">{j.title}</p>
                <p className="text-xs text-[var(--text-secondary)]">{j.company}</p>
              </div>
              <Chip tone={j.status === "OPEN" ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"}>{j.status === "OPEN" ? "Open" : "Closed"}</Chip>
            </div>
            {j.description && <p className="mt-2 line-clamp-3 whitespace-pre-line text-sm text-slate-600">{j.description}</p>}
            <p className="mt-3 text-sm text-slate-700">{j.total} candidate{j.total === 1 ? "" : "s"}</p>
            <div className="mt-3 flex gap-2">
              <button className={btnGhost} onClick={() => setEdit(j)}>Edit</button>
              <button className={btnGhost} onClick={() => toggle(j)}>{j.status === "OPEN" ? "Close" : "Reopen"}</button>
            </div>
          </div>
        ))}
        {jobs && jobs.length === 0 && <p className="text-sm text-[var(--text-secondary)]">No job roles yet. Add the first one.</p>}
      </div>
      {edit && (
        <Modal title={edit.id ? "Edit job role" : "Add job role"} onClose={() => setEdit(null)} width="max-w-lg"
          footer={<><button className={btnGhost} onClick={() => setEdit(null)}>Cancel</button><button className={btnPrimary} disabled={busy || (edit.title ?? "").trim().length < 2} onClick={save}>Save</button></>}>
          <div className="space-y-3">
            {!edit.id && me && me.companies.length > 1 && (
              <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Company</span>
                <select className={inputCls} value={edit.platformId} onChange={(e) => setEdit({ ...edit, platformId: e.target.value })}>{me.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              </label>
            )}
            <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Title</span><input className={inputCls} maxLength={120} value={edit.title ?? ""} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
            <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Job description (optional)</span><textarea className={areaCls} rows={5} maxLength={4000} value={edit.description ?? ""} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
            {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}
