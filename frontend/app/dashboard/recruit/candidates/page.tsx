"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import CandidateDrawer from "../../_recruit/CandidateDrawer";
import ImportDialog from "../../_recruit/ImportDialog";
import { Chip, NotReady, STAGE_LABEL, STAGE_TONE, btnPrimary, dispLabel, dispTone, errText, inputCls, useRecruitMe, when } from "../../_recruit/shared";

type Row = { id: string; name: string; phone: string | null; jobTitle: string; assigneeName: string; disposition: string | null; stage: string; callbackAt: string | null; questionnaire: "NONE" | "PARTIAL" | "COMPLETE"; company: string };
type List = { candidates: Row[]; total: number; page: number; pageSize: number; counts: Record<string, number> };
const TABS: [string, string][] = [["due", "Due today"], ["new", "New"], ["calling", "Calling"], ["shortlisted", "Shortlisted"], ["interview", "Interview"], ["closed", "Closed"], ["all", "All"]];

export default function CandidatesPage() {
  const { me, ok } = useRecruitMe();
  const [tab, setTab] = useState("new");
  const [q, setQ] = useState(""); const [jobId, setJobId] = useState(""); const [assigneeId, setAssigneeId] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<List | null>(null);
  const [jobs, setJobs] = useState<{ id: string; title: string }[]>([]);
  const [recs, setRecs] = useState<{ id: string; name: string }[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [imp, setImp] = useState(false);
  const [msg, setMsg] = useState(""); const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  useRealtime(["notifications:changed"], () => setTick((n) => n + 1));

  useEffect(() => {
    if (!ok) return;
    apiGet<{ jobs: { id: string; title: string }[] }>("/recruit/jobs").then((r) => setJobs(r.jobs)).catch(() => {});
    if (me?.isHr) apiGet<{ recruiters: { id: string; name: string; isActive: boolean }[] }>("/recruit/recruiters").then((r) => setRecs(r.recruiters.filter((x) => x.isActive))).catch(() => {});
  }, [ok, me?.isHr]);

  const load = useCallback(() => {
    const p = new URLSearchParams({ tab, page: String(page) });
    if (q.trim()) p.set("q", q.trim()); if (jobId) p.set("jobId", jobId); if (assigneeId) p.set("assigneeId", assigneeId);
    return apiGet<List>(`/recruit/candidates?${p}`).then((r) => { setData(r); setErr(""); }).catch((e) => setErr(errText(e)));
  }, [tab, page, q, jobId, assigneeId]);
  useEffect(() => { if (!ok) return; const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [ok, load, q, tick]);
  useEffect(() => { setPage(1); }, [tab, q, jobId, assigneeId]);

  if (me && !me.ready) return <NotReady />;
  if (!ok) return null;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${inputCls} max-w-xs`} placeholder="Search name, phone, e-mail" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className={`${inputCls} w-48`} aria-label="Job role" value={jobId} onChange={(e) => setJobId(e.target.value)}><option value="">All job roles</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</select>
        {me?.isHr && <select className={`${inputCls} w-48`} aria-label="Recruiter" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}><option value="">All recruiters</option>{recs.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
        {me?.isHr && <button className={`${btnPrimary} ml-auto`} onClick={() => setImp(true)}>Import candidates</button>}
      </div>
      <div role="tablist" className="flex flex-wrap gap-2">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded-full px-4 py-1.5 text-sm font-medium ${tab === k ? "bg-indigo-600 text-white" : "bg-[var(--card)] text-slate-700 shadow-[var(--shadow-card)]"}`}>
            {l}{data ? <span className="ml-1.5 opacity-80">{data.counts[k] ?? 0}</span> : null}
          </button>
        ))}
      </div>
      {msg && <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{msg}</p>}
      {err && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}

      <div className="hidden overflow-x-auto rounded-2xl bg-[var(--card)] shadow-[var(--shadow-card)] md:block">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-[var(--text-secondary)]"><tr><th className="px-4 py-3">Candidate</th><th className="px-4 py-3">Job role</th>{me?.isHr && <th className="px-4 py-3">Recruiter</th>}<th className="px-4 py-3">Last call</th><th className="px-4 py-3">Stage</th><th className="px-4 py-3">Questionnaire</th><th className="px-4 py-3">Call back</th></tr></thead>
          <tbody>
            {data?.candidates.map((r) => (
              <tr key={r.id} tabIndex={0} onClick={() => setOpen(r.id)} onKeyDown={(e) => { if (e.key === "Enter") setOpen(r.id); }} className="cursor-pointer border-t border-[var(--border)] hover:bg-[var(--nav-hover)]">
                <td className="px-4 py-3"><p className="font-medium text-slate-900">{r.name}</p><p className="text-xs text-[var(--text-secondary)]">{r.phone}</p></td>
                <td className="px-4 py-3">{r.jobTitle}</td>
                {me?.isHr && <td className="px-4 py-3">{r.assigneeName}</td>}
                <td className="px-4 py-3"><Chip tone={dispTone(r.disposition)}>{dispLabel(r.disposition)}</Chip></td>
                <td className="px-4 py-3"><Chip tone={STAGE_TONE[r.stage] ?? ""}>{STAGE_LABEL[r.stage] ?? r.stage}</Chip></td>
                <td className="px-4 py-3 text-slate-600">{r.questionnaire === "COMPLETE" ? "Complete" : r.questionnaire === "PARTIAL" ? "Partly" : "–"}</td>
                <td className="px-4 py-3 text-slate-600">{when(r.callbackAt) || "–"}</td>
              </tr>
            ))}
            {data && data.candidates.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-[var(--text-secondary)]">No candidates here.</td></tr>}
          </tbody>
        </table>
      </div>
      <ul className="space-y-3 md:hidden">
        {data?.candidates.map((r) => (
          <li key={r.id}><button onClick={() => setOpen(r.id)} className="block w-full rounded-2xl bg-[var(--card)] p-4 text-left shadow-[var(--shadow-card)]">
            <div className="flex items-start justify-between gap-2"><p className="font-medium text-slate-900">{r.name}</p><Chip tone={STAGE_TONE[r.stage] ?? ""}>{STAGE_LABEL[r.stage] ?? r.stage}</Chip></div>
            <p className="text-xs text-[var(--text-secondary)]">{r.phone} · {r.jobTitle}</p>
            <div className="mt-2 flex flex-wrap gap-1.5"><Chip tone={dispTone(r.disposition)}>{dispLabel(r.disposition)}</Chip>{r.callbackAt && <Chip tone="bg-amber-100 text-amber-800">Call back {when(r.callbackAt)}</Chip>}</div>
          </button></li>
        ))}
        {data && data.candidates.length === 0 && <li className="py-8 text-center text-sm text-[var(--text-secondary)]">No candidates here.</li>}
      </ul>
      {pages > 1 && <div className="flex items-center justify-center gap-3 text-sm"><button className="rounded-lg px-3 py-1.5 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {pages}</span><button className="rounded-lg px-3 py-1.5 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}

      {open && <CandidateDrawer id={open} isHr={!!me?.isHr} recruiters={recs} onClose={() => setOpen(null)} onChanged={() => setTick((n) => n + 1)} />}
      {imp && <ImportDialog defaultJobId={jobId || undefined} onClose={() => setImp(false)} onDone={(m) => { setImp(false); setMsg(m); setTab("new"); setTick((n) => n + 1); }} />}
    </div>
  );
}
