"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { Modal } from "../../_employees/Modal";
import { Chip, NotReady, btnGhost, btnPrimary, errText, inputCls, useRecruitMe } from "../../_recruit/shared";

type Rec = { id: string; name: string; employeeCode: string | null; email: string; designation: string | null; isActive: boolean; company: string; assigned: number; open: number };
type Person = { id: string; name: string; employeeCode: string | null; designation: string | null; company: string };

export default function RecruitersPage() {
  const { me, ok } = useRecruitMe({ hrOnly: true });
  const [rows, setRows] = useState<Rec[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [err, setErr] = useState("");

  const load = useCallback(() => apiGet<{ recruiters: Rec[] }>("/recruit/recruiters").then((r) => setRows(r.recruiters)).catch((e) => setErr(errText(e))), []);
  useEffect(() => { if (ok) load(); }, [ok, load]);
  useEffect(() => {
    if (!adding) return;
    const t = setTimeout(() => apiGet<{ people: Person[] }>(`/recruit/recruiters/people?q=${encodeURIComponent(q)}`).then((r) => setPeople(r.people)).catch(() => setPeople([])), 250);
    return () => clearTimeout(t);
  }, [adding, q]);

  async function add(p: Person) {
    setErr("");
    try { await apiPost("/recruit/recruiters", { userId: p.id }); setPeople((l) => l.filter((x) => x.id !== p.id)); await load(); } catch (e) { setErr(errText(e)); }
  }
  async function setActive(r: Rec, active: boolean) {
    setErr("");
    try {
      if (!active && r.open > 0 && !window.confirm(`${r.name} still holds ${r.open} open candidate${r.open === 1 ? "" : "s"}. Switch off anyway? You can move them to someone else from Candidates.`)) return;
      await apiPost(`/recruit/recruiters/${r.id}/active`, { active }); await load();
    } catch (e) { setErr(errText(e)); }
  }

  if (me && !me.ready) return <NotReady />;
  if (!ok) return null;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-[var(--text-secondary)]">A recruiter is an ordinary employee who can also work the candidates HR gives them.</p>
        <button className={btnPrimary} onClick={() => { setAdding(true); setQ(""); }}>Add recruiter</button>
      </div>
      {err && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
      <div className="overflow-x-auto rounded-2xl bg-[var(--card)] shadow-[var(--shadow-card)]">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-[var(--text-secondary)]"><tr><th className="px-4 py-3">Recruiter</th><th className="px-4 py-3">Company</th><th className="px-4 py-3">Assigned</th><th className="px-4 py-3">Still open</th><th className="px-4 py-3">Status</th><th className="px-4 py-3" /></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id} className="border-t border-[var(--border)]">
                <td className="px-4 py-3"><p className="font-medium text-slate-900">{r.name}</p><p className="text-xs text-[var(--text-secondary)]">{r.employeeCode} · {r.designation ?? "No designation"}</p></td>
                <td className="px-4 py-3">{r.company}</td>
                <td className="px-4 py-3">{r.assigned}</td>
                <td className="px-4 py-3">{r.open}</td>
                <td className="px-4 py-3"><Chip tone={r.isActive ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"}>{r.isActive ? "Active" : "Switched off"}</Chip></td>
                <td className="px-4 py-3 text-right"><button className={btnGhost} onClick={() => setActive(r, !r.isActive)}>{r.isActive ? "Switch off" : "Switch on"}</button></td>
              </tr>
            ))}
            {rows && rows.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-[var(--text-secondary)]">No recruiters yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {adding && (
        <Modal title="Add recruiter" subtitle="Search an active employee or manager" onClose={() => setAdding(false)} width="max-w-lg" footer={<button className={btnGhost} onClick={() => setAdding(false)}>Done</button>}>
          <input autoFocus className={inputCls} placeholder="Name or employee ID" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="mt-3 max-h-72 divide-y divide-[var(--border)] overflow-y-auto">
            {people.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0"><p className="truncate text-sm font-medium text-slate-900">{p.name}</p><p className="truncate text-xs text-[var(--text-secondary)]">{p.employeeCode} · {p.company}</p></div>
                <button className={btnPrimary} onClick={() => add(p)}>Add</button>
              </li>
            ))}
            {people.length === 0 && <li className="py-6 text-center text-sm text-[var(--text-secondary)]">No one to add.</li>}
          </ul>
        </Modal>
      )}
    </div>
  );
}
