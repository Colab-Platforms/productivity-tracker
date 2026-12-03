"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { Modal } from "../_employees/Modal";
import type { KpiDef, KpiList } from "../_kpi/kpiApi";

const field = "mt-1 w-full min-w-0 rounded-xl border border-indigo-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-indigo-500";
const btn = "rounded-xl px-3.5 py-2 text-sm font-medium transition disabled:opacity-40";
const primary = `${btn} bg-indigo-600 text-white hover:bg-indigo-700`;
const ghost = `${btn} border border-indigo-100 bg-white text-slate-700 hover:bg-indigo-50`;

export default function KpiListTab() {
  const [data, setData] = useState<KpiList | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [edit, setEdit] = useState<KpiDef | "new" | null>(null);
  const [assignTo, setAssignTo] = useState<KpiDef | null>(null);
  const [scheduleFor, setScheduleFor] = useState<{ kpi: KpiDef; assignmentId: string; name: string } | null>(null);
  const [showInactive, setShowInactive] = useState(false);

  const load = useCallback(async () => {
    try { setData(await apiGet<KpiList>("/kpi")); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Could not load KPIs."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<KpiList | unknown>, ok?: string) {
    setError(""); setNotice("");
    try { const r = await fn(); if (r && typeof r === "object" && "kpis" in (r as object)) setData(r as KpiList); else await load(); if (ok) setNotice(ok); } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); }
  }

  const list = useMemo(() => (data?.kpis ?? []).filter((k) => showInactive || k.active), [data, showInactive]);
  if (!data) return error ? <p className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</p> : <div className="skeleton h-40 rounded-2xl" aria-busy="true" />;
  if (!data.ready) return <p className="rounded-2xl bg-white p-5 text-sm text-slate-600 shadow-[var(--shadow-card)]">KPI management is not switched on yet. Ask an administrator to finish the database update.</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-500">A KPI is a recurring duty an employee carries (for example Content Research). It has no target or number: employees link their daily tasks to it and record what they actually delivered.</p>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-500"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show deactivated</label>
          {data.canEdit && <button type="button" className={primary} onClick={() => setEdit("new")} data-testid="new-kpi">New KPI</button>}
        </div>
      </div>
      {error && <p className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{error}</p>}
      {notice && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      {list.length === 0 ? (
        <p className="rounded-2xl bg-white p-6 text-sm text-slate-500 shadow-[var(--shadow-card)]">No KPIs yet.{data.canEdit ? " Use New KPI to create the first one." : ""}</p>
      ) : (
        <ul className="grid items-start gap-4 min-[1500px]:grid-cols-2">
          {list.map((k) => (
            <li key={k.id} className={`min-w-0 rounded-2xl bg-white p-5 shadow-[var(--shadow-card)] ${k.active ? "" : "opacity-70"}`} data-testid="kpi-card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="break-words text-base font-semibold text-slate-900">{k.name}</h3>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">{k.frequencyLabel}</span>
                    {data.companies.length > 1 && <span>{k.company}</span>}
                    {!k.active && <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600">Deactivated</span>}
                  </p>
                  {k.description && <p className="mt-1.5 break-words text-sm text-slate-600">{k.description}</p>}
                </div>
                {data.canEdit && (
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {k.active && <button type="button" className={ghost} onClick={() => setAssignTo(k)}>Assign people</button>}
                    <button type="button" className={ghost} onClick={() => setEdit(k)}>Edit</button>
                    <button type="button" className={ghost} onClick={() => void act(() => apiPatch<KpiList>(`/kpi/${k.id}`, { active: !k.active }), k.active ? "KPI deactivated. History is kept." : "KPI activated.")}>{k.active ? "Deactivate" : "Activate"}</button>
                  </div>
                )}
              </div>
              <div className="mt-3 border-t border-indigo-50 pt-3">
                <p className="text-xs font-medium text-slate-500">{k.assignments.filter((a) => a.active).length} assigned{k.assignments.some((a) => !a.active) ? ` · ${k.assignments.filter((a) => !a.active).length} off` : ""}</p>
                {k.assignments.length === 0 ? <p className="mt-1 text-xs text-slate-400">Nobody carries this KPI yet.</p> : (
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {k.assignments.map((a) => (
                      <li key={a.id} className={`flex max-w-full items-center gap-2 rounded-full border px-3 py-1 text-xs ${a.active ? "border-indigo-100 bg-[#F7F9F9] text-slate-700" : "border-slate-200 bg-slate-50 text-slate-400"}`}>
                        <span className={`truncate ${a.active ? "" : "line-through"}`}>{a.name}{a.code ? ` (${a.code})` : ""}</span>
                        {data.canEdit && k.frequency === "AS_SCHEDULED" && a.active && <button type="button" className="shrink-0 font-medium text-indigo-700 hover:underline" onClick={() => setScheduleFor({ kpi: k, assignmentId: a.id, name: a.name })}>Schedule</button>}
                        {data.canEdit && <button type="button" className="shrink-0 font-medium text-slate-500 hover:text-rose-600" aria-label={`${a.active ? "Turn off" : "Turn on"} for ${a.name}`} onClick={() => void act(() => apiPost<KpiList>(`/kpi/assignments/${a.id}/active`, { active: !a.active }))}>{a.active ? "Turn off" : "Turn on"}</button>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {edit && <EditDialog data={data} kpi={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={(d, msg) => { setData(d); setNotice(msg); setEdit(null); }} />}
      {assignTo && <AssignDialog data={data} kpi={assignTo} onClose={() => setAssignTo(null)} onDone={(d, msg) => { setData(d); setNotice(msg); setAssignTo(null); }} />}
      {scheduleFor && <ScheduleDialog target={scheduleFor} onClose={() => setScheduleFor(null)} />}
    </div>
  );
}

function EditDialog({ data, kpi, onClose, onSaved }: { data: KpiList; kpi: KpiDef | null; onClose: () => void; onSaved: (d: KpiList, msg: string) => void }) {
  const [name, setName] = useState(kpi?.name ?? "");
  const [description, setDescription] = useState(kpi?.description ?? "");
  const [frequency, setFrequency] = useState(kpi?.frequency ?? "DAILY");
  const [companyId, setCompanyId] = useState(kpi?.companyId ?? data.companies[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function save() {
    setBusy(true); setErr("");
    try {
      const d = kpi
        ? await apiPatch<KpiList>(`/kpi/${kpi.id}`, { name, description, frequency })
        : await apiPost<KpiList>("/kpi", { name, description, frequency, ...(companyId ? { companyId } : {}) });
      onSaved(d, kpi ? "KPI updated." : "KPI created. Use Assign people to give it to employees.");
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not save."); } finally { setBusy(false); }
  }
  return (
    <Modal title={kpi ? "Edit KPI" : "New KPI"} subtitle="No target or quantity is attached to a KPI." onClose={onClose} width="max-w-lg"
      footer={<div className="flex justify-end gap-2"><button type="button" className={ghost} onClick={onClose}>Cancel</button><button type="button" className={primary} disabled={busy || name.trim().length < 3} onClick={() => void save()} data-testid="save-kpi">Save</button></div>}>
      <div className="space-y-3">
        <label className="block text-xs text-slate-500">Name <span className="text-rose-500">*</span><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={field} placeholder="e.g. Content Research" data-testid="kpi-name" /></label>
        <label className="block text-xs text-slate-500">How often is this duty done?
          <select value={frequency} onChange={(e) => setFrequency(e.target.value)} className={field} data-testid="kpi-frequency">
            {(data.frequencies ?? []).map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
          <span className="mt-1 block text-[11px] text-slate-400">&quot;As scheduled&quot; duties are only pending on dates you schedule for the person.</span>
        </label>
        {!kpi && data.companies.length > 1 && (
          <label className="block text-xs text-slate-500">Company
            <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={field}>{data.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </label>
        )}
        <label className="block text-xs text-slate-500">Description <span className="text-slate-400">(optional)</span><textarea value={description} maxLength={500} rows={3} onChange={(e) => setDescription(e.target.value)} className={`${field} resize-y`} /></label>
        {err && <p className="text-sm text-rose-700" role="alert">{err}</p>}
      </div>
    </Modal>
  );
}

function AssignDialog({ data, kpi, onClose, onDone }: { data: KpiList; kpi: KpiDef; onClose: () => void; onDone: (d: KpiList, msg: string) => void }) {
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const already = new Set(kpi.assignments.filter((a) => a.active).map((a) => a.userId));
  const people = useMemo(() => data.people.filter((p) => p.companyId === kpi.companyId && (`${p.name} ${p.code ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))), [data.people, kpi.companyId, search]);
  async function go() {
    setBusy(true); setErr("");
    try {
      const r = await apiPost<KpiList & { results: { result: string; reason?: string }[] }>("/kpi/assign", { kpiId: kpi.id, userIds: [...picked] });
      const n = r.results.filter((x) => x.result === "ASSIGNED" || x.result === "REACTIVATED").length;
      const skipped = r.results.filter((x) => x.result === "SKIPPED").length;
      onDone(r, `${n} ${n === 1 ? "person" : "people"} now carry "${kpi.name}".${skipped ? ` ${skipped} skipped.` : ""}`);
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not assign."); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Assign "${kpi.name}"`} subtitle={`${kpi.frequencyLabel} · ${kpi.company}`} onClose={onClose} width="max-w-lg"
      footer={<div className="flex items-center justify-between gap-2"><span className="text-xs text-slate-500">{picked.size} selected</span><div className="flex gap-2"><button type="button" className={ghost} onClick={onClose}>Cancel</button><button type="button" className={primary} disabled={busy || picked.size === 0} onClick={() => void go()} data-testid="do-assign">Assign</button></div></div>}>
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or employee ID" className={field} />
      <ul className="mt-3 max-h-72 divide-y divide-indigo-50 overflow-y-auto rounded-xl border border-indigo-100">
        {people.length === 0 && <li className="px-3 py-3 text-sm text-slate-500">No one to show. You can assign to people in your authorised scope who work in {kpi.company}.</li>}
        {people.map((p) => {
          const has = already.has(p.id);
          return (
            <li key={p.id}>
              <label className={`flex items-center gap-3 px-3 py-2 text-sm ${has ? "text-slate-400" : "cursor-pointer text-slate-800 hover:bg-indigo-50"}`}>
                <input type="checkbox" disabled={has} checked={has || picked.has(p.id)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(p.id); else n.delete(p.id); setPicked(n); }} />
                <span className="min-w-0 truncate">{p.name}{p.code ? ` (${p.code})` : ""}</span>
                {has && <span className="ml-auto shrink-0 text-xs">already has it</span>}
              </label>
            </li>
          );
        })}
      </ul>
      {err && <p className="mt-2 text-sm text-rose-700" role="alert">{err}</p>}
    </Modal>
  );
}

type Sched = { id: string; date: string; note: string | null };
function ScheduleDialog({ target, onClose }: { target: { kpi: KpiDef; assignmentId: string; name: string }; onClose: () => void }) {
  const [rows, setRows] = useState<Sched[] | null>(null);
  const [date, setDate] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    try { setRows((await apiGet<{ schedules: Sched[] }>(`/kpi/assignments/${target.assignmentId}/schedules`)).schedules); } catch (e) { setErr(e instanceof Error ? e.message : "Could not load."); }
  }, [target.assignmentId]);
  useEffect(() => { void load(); }, [load]);
  async function add() {
    setErr("");
    try { setRows((await apiPost<{ schedules: Sched[] }>(`/kpi/assignments/${target.assignmentId}/schedules`, { dates: [date] })).schedules); setDate(""); } catch (e) { setErr(e instanceof Error ? e.message : "Could not add."); }
  }
  async function remove(id: string) {
    setErr("");
    try { setRows((await apiDelete<{ schedules: Sched[] }>(`/kpi/schedules/${id}`)).schedules); } catch (e) { setErr(e instanceof Error ? e.message : "Could not remove."); }
  }
  return (
    <Modal title={`Schedule "${target.kpi.name}"`} subtitle={`For ${target.name}. A scheduled date with no completed work is pending; nothing else is.`} onClose={onClose} width="max-w-md"
      footer={<div className="flex justify-end"><button type="button" className={ghost} onClick={onClose}>Close</button></div>}>
      <div className="flex gap-2">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={field} data-testid="sched-date" />
        <button type="button" className={`${primary} mt-1 shrink-0`} disabled={!date} onClick={() => void add()} data-testid="sched-add">Add date</button>
      </div>
      {err && <p className="mt-2 text-sm text-rose-700" role="alert">{err}</p>}
      <ul className="mt-3 divide-y divide-indigo-50 rounded-xl border border-indigo-100">
        {rows === null ? <li className="px-3 py-3 text-sm text-slate-400">Loading...</li> : rows.length === 0 ? <li className="px-3 py-3 text-sm text-slate-500">No dates scheduled.</li> : rows.map((r) => (
          <li key={r.id} className="flex items-center justify-between px-3 py-2 text-sm"><span>{r.date}</span><button type="button" className="text-xs font-medium text-rose-600 hover:underline" onClick={() => void remove(r.id)}>Remove</button></li>
        ))}
      </ul>
    </Modal>
  );
}
