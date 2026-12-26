"use client";

import { useCallback, useEffect, useState } from "react";
import { filterQuery, type Filters as HrFilterState } from "../../_filters/useHrFilters";
import { apiGet } from "@/lib/api";
import { clockTime, dayLabel, downloadCsv, hm } from "./format";
import { downloadReportXlsx, secondsOfDay, type Col } from "./reportXlsx";
import { describeFilters } from "./exportMeta";
import ExportButtons from "./ExportButtons";
import { useMe } from "../../layout";
import { useBackupPoll } from "@/lib/usePoll";

// Shift breakdown: how each person spent one day. Used on Reports & Analytics and on Team Attendance.
// Data: GET /team-attendance/shift-breakdown?date=YYYY-MM-DD (the manager's own people only).

type ShiftRow = {
  userId: string; name: string; employeeCode: string | null; teamName: string | null;
  hasSession: boolean; dayState: "WORKING" | "CLOCKED_OUT" | "NOT_CLOCKED_IN" | "ON_LEAVE" | "NO_RECORD";
  loginAt: string | null; logoutAt: string | null; working?: boolean; shiftSeconds: number | null;
  projects?: string[]; reportingManager?: string | null; // added for the Excel export
  teaSeconds: number | null; lunchSeconds: number | null; bioSeconds: number | null; huddleSeconds: number | null; otherSeconds: number | null;
  breakSeconds: number | null; breakBudgetSeconds: number; productiveSeconds: number | null; productiveTargetSeconds: number;
};
type Shift = { generatedAt: string; timezone: string; date: string; isToday: boolean; scope?: { orgTotal: number; filteredTotal: number }; rows: ShiftRow[] };

const th = "px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wide text-slate-500";
const STATE_TEXT: Record<string, string> = { ON_LEAVE: "On leave", NOT_CLOCKED_IN: "Not clocked in", NO_RECORD: "No record" };

export default function ShiftBreakdownCard({ filters, ready = true, onScope }: { filters?: HrFilterState; ready?: boolean; onScope?: (s: { orgTotal: number; filteredTotal: number } | null) => void }) {
  // company, project, reporting manager and name/ID search come from the shared bar on the Reports page
  const hrQuery = filters ? filterQuery(filters) : "";
  const me = useMe();
  const [date, setDate] = useState("");
  const [maxDate, setMaxDate] = useState("");
  const [shift, setShift] = useState<Shift | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (d: string) => {
    try {
      const parts = [d ? `date=${d}` : "", hrQuery].filter(Boolean).join("&");
      const data = await apiGet<Shift>(`/team-attendance/shift-breakdown${parts ? `?${parts}` : ""}`);
      setShift(data);
      onScope?.(data.scope ?? null);
      setError("");
      if (!d) {
        setDate(data.date);
        setMaxDate(data.date);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [hrQuery, onScope]);

  useEffect(() => {
    if (!ready) return;
    const first = setTimeout(() => void load(date), 0);
    return () => clearTimeout(first);
  }, [date, load, ready]);
  useBackupPoll(() => load(date), 0, false, { enabled: ready, staleMs: 60_000 }); // no timer: reload when the person comes back to it

  const tz = shift?.timezone ?? "Asia/Kolkata";

  function exportCsv() {
    if (!shift) return;
    downloadCsv(
      `shift-breakdown-${shift.date}.csv`,
      ["Employee", "Employee ID", "Date", "Login", "Logout", "Shift", "Tea", "Lunch", "Washroom (not break)", "Huddle", "Other", "Total break", "Break Time (allowed)", "Over Break Time", "Productive", "Target"],
      shift.rows.map((r) =>
        r.hasSession
          ? [r.name, r.employeeCode, shift.date, clockTime(r.loginAt, tz), r.working ? "Working" : clockTime(r.logoutAt, tz), hm(r.shiftSeconds), hm(r.teaSeconds), hm(r.lunchSeconds), hm(r.bioSeconds), hm(r.huddleSeconds), hm(r.otherSeconds), hm(r.breakSeconds), hm(r.breakBudgetSeconds), r.breakSeconds !== null && r.breakSeconds > r.breakBudgetSeconds ? hm(r.breakSeconds - r.breakBudgetSeconds) : "", hm(r.productiveSeconds), hm(r.productiveTargetSeconds)]
          : [r.name, r.employeeCode, shift.date, STATE_TEXT[r.dayState] ?? "—", "", "", "", "", "", "", "", "", "", "", "", ""]
      )
    );
  }

  // Excel: every row of the filtered day (not just what is on screen), real time and duration cells, project(s) and reporting manager.
  async function exportXlsx() {
    if (!shift) return;
    const cols: Col[] = [
      { header: "Employee ID", width: 14 }, { header: "Employee", width: 24 }, { header: "Team", width: 20 }, { header: "Project(s)", width: 28 }, { header: "Reporting manager", width: 22 },
      { header: "Date", kind: "date", width: 13 }, { header: "Day status", width: 16 },
      { header: "Login", kind: "time", width: 11 }, { header: "Logout", kind: "time", width: 11 },
      { header: "Shift duration", kind: "duration", width: 13, note: "Login to logout (or to now, while still working)." },
      { header: "Tea break", kind: "duration", width: 11 }, { header: "Lunch break", kind: "duration", width: 11 },
      { header: "Washroom", kind: "duration", width: 11, note: "Washroom time is not a break: it is not in Total break and does not use the allowance." },
      { header: "Huddle", kind: "duration", width: 11, note: "Team Huddle and approved meeting time (part of productive time, not extra)." },
      { header: "Other break", kind: "duration", width: 11, note: "Personal and other approved breaks." },
      { header: "Total break", kind: "duration", width: 12 }, { header: "Break Time (allowed)", kind: "duration", width: 14 }, { header: "Over Break Time", kind: "duration", width: 14 },
      { header: "Productive time", kind: "duration", width: 14 }, { header: "Productive target", kind: "duration", width: 14 },
    ];
    const DAY_TEXT: Record<string, string> = { WORKING: "Working", CLOCKED_OUT: "Clocked out", NOT_CLOCKED_IN: "Not clocked in", ON_LEAVE: "On leave", NO_RECORD: "No record" };
    const data = shift.rows.map((r) => {
      const head = [r.employeeCode, r.name, r.teamName, (r.projects ?? []).join(", ") || null, r.reportingManager ?? null, shift.date, DAY_TEXT[r.dayState] ?? r.dayState];
      if (!r.hasSession) return [...head, null, null, null, null, null, null, null, null, null, null, null, null, null];
      const over = r.breakSeconds !== null && r.breakSeconds > r.breakBudgetSeconds ? r.breakSeconds - r.breakBudgetSeconds : null;
      return [...head, secondsOfDay(r.loginAt, tz), r.working ? "Working" : secondsOfDay(r.logoutAt, tz), r.shiftSeconds, r.teaSeconds, r.lunchSeconds, r.bioSeconds, r.huddleSeconds, r.otherSeconds, r.breakSeconds, r.breakBudgetSeconds, over, r.productiveSeconds, r.productiveTargetSeconds];
    });
    const withSession = shift.rows.filter((r) => r.hasSession);
    await downloadReportXlsx(`shift-breakdown-${shift.date}.xlsx`, [{ name: "Shift Breakdown", cols, rows: data }], {
      report: "Shift Breakdown",
      period: dayLabel(shift.date),
      filters: await describeFilters(filters),
      exportedAt: new Date(), exportedBy: me ? `${me.firstName} ${me.lastName}`.trim() : null, timezone: tz,
      totals: [["Employees", shift.rows.length], ["Employees with a session", withSession.length], ["Employees over their Break Time", withSession.filter((r) => r.breakSeconds !== null && r.breakSeconds > r.breakBudgetSeconds).length]],
    });
  }

  return (
    <section className="rounded-2xl bg-white shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-6">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Shift breakdown</h2>
          <p className="mt-0.5 text-sm text-slate-500">How each person spent the day. Pick any past day.</p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={date}
            max={maxDate || undefined}
            onChange={(e) => {
              if (!e.target.value) return;
              setLoading(true);
              setDate(e.target.value);
            }}
            className="rounded-xl border border-indigo-100 bg-white px-3 py-2 text-sm text-slate-700"
            aria-label="Day"
          />
          <ExportButtons onCsv={exportCsv} onExcel={exportXlsx} disabled={!shift || shift.rows.length === 0} />
        </div>
      </div>

      {error && (
        <div className="mx-6 mt-4 flex items-center justify-between rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>Couldn&apos;t load the shift breakdown: {error}</span>
          <button onClick={() => void load(date)} className="rounded-lg border border-red-200 px-3 py-1 text-xs font-medium hover:bg-red-100">Retry</button>
        </div>
      )}

      <div className="mt-4 overflow-x-auto">
        {loading && !shift ? (
          <div className="space-y-2 p-6" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-10" />)}</div>
        ) : shift && shift.rows.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-slate-500">No one reports to you yet.</p>
        ) : shift ? (
          <table className="w-full min-w-[980px] text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className={th}>Employee</th>
                <th className={th}>Login</th>
                <th className={th}>Logout</th>
                <th className={`${th} text-right`}>Shift</th>
                <th className={`${th} text-right`}>Tea</th>
                <th className={`${th} text-right`}>Lunch</th>
                <th className={`${th} text-right`} title="Washroom time. Not a break: it is not in the break total and does not use the allowance.">Washroom</th>
                <th className={`${th} text-right`}>Huddle</th>
                <th className={`${th} text-right`}>Other</th>
                <th className={`${th} text-right`}>Break total</th>
                <th className={`${th} text-right`}>Productive</th>
              </tr>
            </thead>
            <tbody className={loading ? "opacity-60" : ""}>
              {shift.rows.map((r) => {
                const reached = r.productiveSeconds !== null && r.productiveSeconds >= r.productiveTargetSeconds;
                return (
                  <tr key={r.userId} className="border-t border-indigo-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{r.name}</p>
                      <p className="text-xs text-slate-400">{r.employeeCode ?? "—"}</p>
                    </td>
                    {r.hasSession ? (
                      <>
                        <td className="px-4 py-3 tabular-nums text-slate-900">{clockTime(r.loginAt, tz)}</td>
                        <td className="px-4 py-3 tabular-nums text-slate-900">{r.working ? <span className="text-emerald-600">Working</span> : clockTime(r.logoutAt, tz)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-900">{hm(r.shiftSeconds)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-600">{hm(r.teaSeconds)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-600">{hm(r.lunchSeconds)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-600">{hm(r.bioSeconds)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-600">{hm(r.huddleSeconds)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-600">{hm(r.otherSeconds)}</td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {r.breakSeconds !== null && r.breakSeconds > r.breakBudgetSeconds ? (
                            <span className="font-medium text-red-600">{hm(r.breakSeconds)}<span className="block text-[11px]">over by {hm(r.breakSeconds - r.breakBudgetSeconds)}</span></span>
                          ) : (
                            <span className="text-slate-900">{hm(r.breakSeconds)}<span className="block text-[11px] text-slate-400">of {hm(r.breakBudgetSeconds)}</span></span>
                          )}
                        </td>
                        <td className={`px-4 py-3 text-right tabular-nums font-semibold ${reached ? "text-emerald-600" : "text-amber-600"}`}>
                          {hm(r.productiveSeconds)} <span className="font-normal text-slate-400">/ {hm(r.productiveTargetSeconds)}</span>
                        </td>
                      </>
                    ) : (
                      <td colSpan={10} className="px-4 py-3 text-slate-400">{STATE_TEXT[r.dayState] ?? "—"}</td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </div>
      <p className="px-6 pb-5 pt-3 text-xs text-slate-400">
        Times are in the company timezone ({tz}). &ldquo;Other&rdquo; includes personal and other approved breaks. A dash means nothing was recorded, not zero.
      </p>
    </section>
  );
}
