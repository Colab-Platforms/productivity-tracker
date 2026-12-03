"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api";
import { isoDaysAgo } from "@/lib/time";
import { hm, type Counts, type KpiSummary, type KpiSummaryKpi, type KpiSummaryPerson } from "./kpiApi";

// KPI activity and history. Plain counts and sums of what was actually recorded: no target, no percentage, no penalty. A Daily KPI with no task on a
// day is simply "no activity recorded"; only an As-scheduled KPI can be pending, and only on a date a manager scheduled.

type Preset = "7" | "30" | "month" | "custom";
const monthStart = (today: string) => today.slice(0, 8) + "01";
const field = "rounded-xl border border-indigo-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500";

export function KpiPerformance({ mode }: { mode: "team" | "self" }) {
  const [preset, setPreset] = useState<Preset>("30");
  const [from, setFrom] = useState(isoDaysAgo(29));
  const [to, setTo] = useState(isoDaysAgo(0));
  const [data, setData] = useState<KpiSummary | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async (f: string, t: string) => {
    try { setData(await apiGet<KpiSummary>(`/kpi/summary?from=${f}&to=${t}`)); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Could not load KPI activity."); }
  }, []);
  useEffect(() => { void load(from, to); }, [from, to, load]);

  function choose(p: Preset) {
    setPreset(p);
    const today = data?.today ?? isoDaysAgo(0);
    if (p === "7") { setFrom(isoDaysAgo(6)); setTo(today); }
    if (p === "30") { setFrom(isoDaysAgo(29)); setTo(today); }
    if (p === "month") { setFrom(monthStart(today)); setTo(today); }
  }

  if (error) return <p className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{error}</p>;
  const people = data?.people ?? [];

  return (
    <div className="space-y-4" data-testid="kpi-performance">
      <div className="flex flex-wrap items-center gap-2">
        {([["7", "Last 7 days"], ["30", "Last 30 days"], ["month", "This month"], ["custom", "Custom"]] as [Preset, string][]).map(([k, label]) => (
          <button key={k} type="button" onClick={() => choose(k)} className={`rounded-xl px-3.5 py-2 text-sm font-medium transition ${preset === k ? "bg-indigo-600 text-white" : "border border-indigo-100 bg-white text-slate-700 hover:bg-indigo-50"}`}>{label}</button>
        ))}
        {preset === "custom" && (
          <>
            <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className={field} aria-label="From" />
            <span className="text-sm text-slate-400">to</span>
            <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className={field} aria-label="To" />
          </>
        )}
        <span className="text-xs text-slate-400">Up to 93 days</span>
      </div>

      {!data ? <div className="skeleton h-40 rounded-2xl" aria-busy="true" /> : !data.ready ? (
        <p className="rounded-2xl bg-white p-5 text-sm text-slate-600 shadow-[var(--shadow-card)]">KPI management is not switched on yet.</p>
      ) : (
        <>
          {data.totals && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7" data-testid="kpi-totals">
              <Tile label="Assigned KPIs" value={String(data.totals.assignedKpis)} />
              <Tile label="Completed activities" value={String(data.totals.completed)} />
              <Tile label="Partially completed" value={String(data.totals.partial)} />
              <Tile label="Pending / open" value={String(data.totals.open)} sub={data.totals.pendingScheduled ? `${data.totals.pendingScheduled} scheduled date${data.totals.pendingScheduled === 1 ? "" : "s"} pending` : undefined} />
              <Tile label="Deliverables submitted" value={String(data.totals.deliverables)} sub={data.totals.deliverablesReported < data.totals.activities ? `${data.totals.deliverablesReported} of ${data.totals.activities} reported` : undefined} />
              <Tile label="Manager rating" value={data.totals.averageRating === null ? "Not rated" : `${data.totals.averageRating} / 5`} sub={data.totals.ratedCount ? `${data.totals.ratedCount} rated` : undefined} />
              <Tile label="Actual time spent" value={hm(data.totals.activeSeconds)} />
            </div>
          )}
          {people.length === 0 ? (
            <p className="rounded-2xl bg-white p-6 text-sm text-slate-500 shadow-[var(--shadow-card)]">{mode === "self" ? "You have no KPIs assigned yet." : "No KPI activity or assignments in your scope for this period."}</p>
          ) : mode === "self" ? (
            <PersonDetail person={people[0]} />
          ) : (
            <div className="overflow-x-auto rounded-2xl bg-white shadow-[var(--shadow-card)]">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500"><tr className="border-b border-indigo-50">
                  {["Employee", "KPIs", "Completed", "Partial", "Open", "Deliverables", "Avg rating", "Time spent", "Scheduled pending"].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}
                </tr></thead>
                <tbody>
                  {people.map((p) => (
                    <PersonRows key={p.userId} p={p} open={open === p.userId} onToggle={() => setOpen(open === p.userId ? null : p.userId)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0 rounded-2xl bg-white p-3.5 shadow-[var(--shadow-card)]">
      <p className="text-[11px] font-medium leading-snug text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">{value}</p>
      {sub && <p className="mt-0.5 text-[11px] leading-snug text-slate-400">{sub}</p>}
    </div>
  );
}

const rating = (c: Counts) => (c.averageRating === null ? <span className="text-slate-400">Not rated</span> : `${c.averageRating} / 5`);

function PersonRows({ p, open, onToggle }: { p: KpiSummaryPerson; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="border-b border-indigo-50 hover:bg-[#F7F9F9]">
        <td className="px-4 py-3">
          <button type="button" onClick={onToggle} aria-expanded={open} className="text-left font-medium text-slate-900 hover:underline">{p.name}{p.code ? <span className="ml-1 font-normal text-slate-400">({p.code})</span> : null}</button>
        </td>
        <td className="px-4 py-3 tabular-nums">{p.assignedKpis}</td>
        <td className="px-4 py-3 tabular-nums">{p.completed}</td>
        <td className="px-4 py-3 tabular-nums">{p.partial}</td>
        <td className="px-4 py-3 tabular-nums">{p.open}</td>
        <td className="px-4 py-3 tabular-nums">{p.deliverables}</td>
        <td className="px-4 py-3">{rating(p)}</td>
        <td className="px-4 py-3 tabular-nums">{hm(p.activeSeconds)}</td>
        <td className="px-4 py-3 tabular-nums">{p.pendingScheduledCount || "-"}</td>
      </tr>
      {open && <tr className="border-b border-indigo-50 bg-[#F7F9F9]"><td colSpan={9} className="px-4 py-4"><PersonDetail person={p} /></td></tr>}
    </>
  );
}

function PersonDetail({ person }: { person: KpiSummaryPerson }) {
  const [grain, setGrain] = useState<"daily" | "weekly" | "monthly">("daily");
  const [focus, setFocus] = useState<string | null>(null);
  const k = person.kpis.find((x) => x.assignmentId === focus) ?? null;
  return (
    <div className="space-y-3" data-testid="kpi-person">
      {person.kpis.length === 0 ? <p className="text-sm text-slate-500">No KPIs assigned.</p> : (
        <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          {person.kpis.map((x) => <KpiCardRow key={x.assignmentId} k={x} selected={focus === x.assignmentId} onPick={() => setFocus(focus === x.assignmentId ? null : x.assignmentId)} />)}
        </div>
      )}
      {k && (
        <div className="rounded-2xl bg-white p-4 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900">{k.name}: completion history</h4>
            <div className="flex gap-1.5">{(["daily", "weekly", "monthly"] as const).map((g) => <button key={g} type="button" onClick={() => setGrain(g)} className={`rounded-lg px-3 py-1 text-xs font-medium ${grain === g ? "bg-indigo-600 text-white" : "border border-indigo-100 text-slate-600 hover:bg-indigo-50"}`}>{g === "daily" ? "Daily" : g === "weekly" ? "Weekly" : "Monthly"}</button>)}</div>
          </div>
          {k.history[grain].length === 0 ? <p className="mt-2 text-sm text-slate-500">No activity recorded in this period.</p> : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500"><tr>{[grain === "weekly" ? "Week starting" : grain === "monthly" ? "Month" : "Date", "Completed", "Partial", "Open", "Deliverables", "Rating", "Time"].map((h) => <th key={h} className="py-1.5 pr-4 font-medium">{h}</th>)}</tr></thead>
                <tbody>
                  {k.history[grain].map((r) => (
                    <tr key={r.key} className="border-t border-indigo-50"><td className="py-1.5 pr-4">{r.key}</td><td className="pr-4 tabular-nums">{r.completed}</td><td className="pr-4 tabular-nums">{r.partial}</td><td className="pr-4 tabular-nums">{r.open}</td><td className="pr-4 tabular-nums">{r.deliverables}</td><td className="pr-4">{rating(r)}</td><td className="tabular-nums">{hm(r.activeSeconds)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function KpiCardRow({ k, selected, onPick }: { k: KpiSummaryKpi; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={selected} className={`min-w-0 rounded-2xl bg-white p-4 text-left shadow-[var(--shadow-card)] transition hover:shadow-[var(--shadow-lift)] ${selected ? "ring-2 ring-indigo-500" : "ring-1 ring-transparent"} ${k.active ? "" : "opacity-60"}`}>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 break-words text-sm font-semibold text-slate-900">{k.name}</p>
        <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">{k.frequencyLabel}</span>
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-xs">
        <Stat label="Completed" value={String(k.completed)} /><Stat label="Partial" value={String(k.partial)} /><Stat label="Open" value={String(k.open)} />
        <Stat label="Deliverables" value={String(k.deliverables)} /><Stat label="Rating" value={k.averageRating === null ? "Not rated" : `${k.averageRating}/5`} /><Stat label="Time" value={hm(k.activeSeconds)} />
      </dl>
      <p className="mt-2 text-[11px] leading-snug text-slate-500">
        {k.activities === 0 ? "No activity recorded in this period." : `${k.daysWithActivity} day${k.daysWithActivity === 1 ? "" : "s"} with activity${k.lastActivityDate ? ` · last ${k.lastActivityDate}` : ""}`}
        {k.frequency === "AS_SCHEDULED" && <span className="block text-amber-700">{k.pendingScheduled.length ? `Pending scheduled: ${k.pendingScheduled.join(", ")}` : k.scheduledDates ? "No scheduled date is pending." : "Nothing scheduled in this period."}</span>}
      </p>
    </button>
  );
}
const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="min-w-0"><dt className="text-slate-400">{label}</dt><dd className="font-semibold tabular-nums text-slate-900">{value}</dd></div>
);
