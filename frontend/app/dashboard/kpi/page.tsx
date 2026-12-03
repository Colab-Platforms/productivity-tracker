"use client";

import { useState } from "react";
import { useRoleGate } from "../_routing/useRoleGate";
import KpiListTab from "./_KpiList";
import { KpiPerformance } from "../_kpi/KpiPerformance";

// KPI MANAGEMENT (Manager, HR, Admin). A KPI is a recurring duty an employee carries; it has no target. People are limited to the ones the viewer
// may already manage (a manager: their own team; HR and Admin: the companies they act on). The server enforces this on every call.
export default function KpiPage() {
  const { allowed } = useRoleGate(["MANAGER", "HR", "ADMIN"]);
  const [tab, setTab] = useState<"kpis" | "performance">("kpis");
  if (!allowed) return <div className="skeleton h-10" aria-busy="true" />;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-1.5 rounded-2xl bg-white p-1.5 shadow-[var(--shadow-card)] sm:w-fit" role="tablist">
        {([["kpis", "KPIs and assignments"], ["performance", "Performance and history"]] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded-xl px-4 py-2 text-sm font-medium transition ${tab === k ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-indigo-50"}`}>{label}</button>
        ))}
      </div>
      {tab === "kpis" ? <KpiListTab /> : <KpiPerformance mode="team" />}
    </div>
  );
}
