"use client";

import { useState } from "react";
import { API_BASE, getToken } from "@/lib/api";
import { prettySize, type KpiInfo } from "./kpiTypes";

// Read-only KPI details of a task: used on the employee's own cards and on the manager's review rows (what was delivered, the proof).
export function KpiDetails({ kpi }: { kpi?: KpiInfo | null }) {
  const [err, setErr] = useState("");
  if (!kpi) return null;

  async function open(id: string) {
    setErr("");
    try {
      const res = await fetch(`${API_BASE}/kpi/files/${id}`, { headers: { Authorization: `Bearer ${getToken() ?? ""}` } });
      if (!res.ok) throw new Error("You cannot open this file.");
      const url = URL.createObjectURL(await res.blob());
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not open the file.");
    }
  }

  const has = kpi.brand || kpi.deliverablesCount !== null || kpi.deliverablesNote || kpi.links.length || kpi.files.length;
  return (
    <div className="mt-1.5 min-w-0 text-xs text-slate-600" data-testid="kpi-details">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">KPI · {kpi.kpiName}</span>
        <span className="text-slate-400">{kpi.frequencyLabel}</span>
        {kpi.brand && <span>· Brand: {kpi.brand}</span>}
        {kpi.deliverablesCount !== null && <span>· Deliverables: {kpi.deliverablesCount}</span>}
      </div>
      {has && (kpi.deliverablesNote || kpi.links.length > 0 || kpi.files.length > 0) && (
        <div className="mt-1 space-y-0.5 rounded-lg bg-[#F7F9F9] px-2.5 py-1.5">
          {kpi.deliverablesNote && <p className="break-words [overflow-wrap:anywhere]">{kpi.deliverablesNote}</p>}
          {kpi.links.map((l) => (
            <p key={l} className="break-all"><a href={l} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">{l}</a></p>
          ))}
          {kpi.files.length > 0 && (
            <p className="flex flex-wrap gap-x-3 gap-y-0.5">
              {kpi.files.map((f) => (
                <button key={f.id} type="button" onClick={() => void open(f.id)} className="max-w-full truncate text-indigo-700 underline" title={`${f.fileName} (${prettySize(f.fileSize)})`}>{f.fileName}</button>
              ))}
            </p>
          )}
        </div>
      )}
      {err && <p className="mt-0.5 text-rose-600">{err}</p>}
    </div>
  );
}
