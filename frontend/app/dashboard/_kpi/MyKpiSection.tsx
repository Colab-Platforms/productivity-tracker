"use client";

import { useState } from "react";
import { KpiPerformance } from "./KpiPerformance";

// "My KPI activity" on Daily Tasks: the person's own assigned KPIs, what they completed, the deliverables, ratings and time. Loaded only when opened.
export function MyKpiSection({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <section className="rounded-2xl bg-white p-4 shadow-[var(--shadow-card)]" data-testid="my-kpi">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between gap-3 text-left">
        <span>
          <span className="block text-sm font-semibold text-slate-900">My KPI activity</span>
          <span className="block text-xs text-slate-500">{count} KPI{count === 1 ? "" : "s"} assigned to you. See what you completed, your deliverables, ratings and time.</span>
        </span>
        <span className="shrink-0 rounded-xl border border-indigo-100 px-3 py-1.5 text-xs font-medium text-slate-700">{open ? "Hide" : "Show"}</span>
      </button>
      {open && <div className="mt-4"><KpiPerformance mode="self" /></div>}
    </section>
  );
}
