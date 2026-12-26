"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { filterQuery, type Filters as HrFilterState } from "../../_filters/useHrFilters";
import { apiGet } from "@/lib/api";
import { clockTime, dayLabel, dayShort, downloadCsv, hmFromHours, hmFromMinutes } from "./format";
import { PRESETS, rangeFor, type Preset } from "./ranges";
import { downloadReportXlsx, secondsOfDay, type Col } from "./reportXlsx";
import { describeFilters } from "./exportMeta";
import ExportButtons from "./ExportButtons";
import { useMe } from "../../layout";
import { ARRIVAL_CHIP, ARRIVAL_LABEL, lateDetail, lateRemarkText } from "./lateRemark";
import { useBackupPoll } from "@/lib/usePoll";

// Attendance report: one row per person per day for a date range.
// Data: GET /team-attendance/attendance. Finished days use the same attendance engine as salary and Reports, so the
// figures agree with those screens. Today is shown honestly: people still working are Present, and people who have
// not clocked in yet are "Absent (not clocked in yet)": eligible with no clock-in, so counted as absent; a later clock-in turns them Present.

type Row = {
  userId: string; name: string; employeeCode: string | null; teamName: string | null; date: string;
  shiftName: string | null; shiftStart: string | null; shiftEnd: string | null;
  loginAt: string | null; logoutAt: string | null; workedHours: number | null; productiveHours: number | null; breakHours: number | null; breakRecordedHours?: number | null; breakCorrected?: boolean; washroomHours?: number | null; breakBudgetSeconds: number;
  stillWorking: boolean; autoClosed: boolean; note: string | null;
  status: string; statusLabel: string; leaveType: string | null; absentOnLeave?: boolean; leaveHalfDay?: string | null; holidayName: string | null;
  lateMinutes: number | null; earlyDepartureMinutes: number | null; tasksCompleted: number;
  tasksPlanned: number | null; tasksApproved: number | null; // null = no tasks that day (exported blank)
  // Late Remark: the first check-in against the 09:45 / 10:15 arrival rule, the late duration, and the reason the person gave
  projects: string[]; reportingManager: string | null; huddleHours: number | null; // added for the Excel export
  earlyLogoutDay?: boolean; earlyLogoutLabel?: string | null; // 2nd/4th Saturday early-logout policy
  arrival?: string; arrivalMinutes?: number | null; arrivalLimit?: string; lateReason?: string | null; correctedBy?: string | null;
};
type Report = {
  generatedAt: string; timezone: string; today: string; from: string; to: string;
  options: { people: { id: string; name: string; code: string | null }[]; teams: { id: string; name: string }[]; shifts: string[] };
  kpis: { employees: number; present: number; halfDay: number; absent: number; notYet: number; workingDays: number; shortHoursDays?: number; lateDays?: number; leaveDays?: number; absentOnApprovedLeave?: number; holidayDays?: number; attendancePct: number | null; totalWorkedHours: number; avgWorkedHours: number | null };
  rows: Row[];
  scope?: { orgTotal: number; filteredTotal: number };
};
type Filters = { userId: string; teamId: string; shift: string; status: string; arrival: string };
const NO_FILTERS: Filters = { userId: "", teamId: "", shift: "", status: "", arrival: "" };
// The Late Remark filter: server values and their labels.
const ARRIVAL_FILTERS: [string, string][] = [["LATE_OR_HALF", "Late and Half Day"], ["LATE", "Late"], ["HALF_DAY", "Half Day"], ["ON_TIME", "On time"], ["ABSENT", "Absent"]];

const STATUSES: [string, string][] = [["PRESENT", "Present"], ["HALF_DAY", "Half day"], ["ABSENT", "Absent"], ["NOT_CLOCKED_IN", "Not clocked in yet"], ["LEAVE", "Leave"], ["HOLIDAY", "Holiday"], ["WEEK_OFF", "Week-off"], ["NOT_TRACKED", "Not tracked"]];
const STATUS_STYLE: Record<string, string> = {
  PRESENT: "bg-emerald-50 text-emerald-700", HALF_DAY: "bg-amber-50 text-amber-700", ABSENT: "bg-rose-50 text-rose-600",
  NOT_CLOCKED_IN: "bg-amber-50 text-amber-700", LEAVE: "bg-sky-50 text-sky-700", HOLIDAY: "bg-violet-50 text-violet-700",
  WEEK_OFF: "bg-slate-100 text-slate-600", NOT_TRACKED: "bg-slate-100 text-slate-500",
};

type Cell = string | number | null;
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
const select = "w-full rounded-xl border border-indigo-100 bg-white px-3 py-2.5 text-sm text-slate-700";
const th = "px-4 py-3 text-left text-xs font-medium text-slate-500 whitespace-nowrap";

// What an approved leave means for this row, in plain words. Empty when there is no leave record. The status itself follows the report's rule (no clock-in on a
// working day = absent, even with an approved leave); the leave is shown here so HR can see the absence is covered.
function approvedLeaveText(r: Row): string {
  if (!r.leaveType && !r.absentOnLeave) return "";
  const kind = r.leaveType ? `${r.leaveType.charAt(0)}${r.leaveType.slice(1).toLowerCase()} leave` : "Leave";
  const half = r.leaveHalfDay ? ` (${r.leaveHalfDay})` : "";
  if (r.absentOnLeave) return `${kind}${half} approved: no clock-in, counted absent`;
  if (r.status === "LEAVE") return `${kind}${half} approved (not a working day)`;
  return `${kind}${half} approved: clocked in, counted ${r.status === "PRESENT" ? "present" : "as shown"}`;
}

// One line of plain words for the Remarks column, built only from what was actually recorded.
function remarks(r: Row): string {
  const out: string[] = [];
  if (r.stillWorking) out.push("Still working");
  if (r.autoClosed) out.push("Auto clocked out");
  if (r.status === "LEAVE") out.push(r.leaveType ? `${r.leaveType.toLowerCase()} leave` : "On leave");
  else if (r.absentOnLeave) out.push(approvedLeaveText(r));
  if (r.status === "HOLIDAY" && r.holidayName) out.push(r.holidayName);
  // 2nd/4th Saturday: the scheduled early-logout day (a shorter working day, not a week-off). The day's note already says it when hours were short.
  if (r.earlyLogoutDay && r.earlyLogoutLabel && !(r.note ?? "").includes(r.earlyLogoutLabel)) out.push(r.earlyLogoutLabel);
  if (r.note && !r.stillWorking && r.status !== "LEAVE" && r.status !== "HOLIDAY") out.push(r.note);
  if (r.lateMinutes && r.lateMinutes > 0) out.push(`Late ${hmFromMinutes(r.lateMinutes)}`);
  if (r.earlyDepartureMinutes && r.earlyDepartureMinutes > 0) out.push(`Left ${hmFromMinutes(r.earlyDepartureMinutes)} early`);
  if (r.tasksCompleted > 0) out.push(`${r.tasksCompleted} task${r.tasksCompleted === 1 ? "" : "s"} done`);
  return out.join(" · ");
}

const Icon = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

function Kpi({ tone, icon, label, value, sub }: { tone: "blue" | "green" | "red" | "purple"; icon: ReactNode; label: string; value: string; sub: string }) {
  const t = {
    blue: "border-indigo-100 bg-indigo-50/70 text-indigo-600", green: "border-emerald-100 bg-emerald-50/70 text-emerald-600",
    red: "border-rose-100 bg-rose-50/70 text-rose-500", purple: "border-violet-100 bg-violet-50/70 text-violet-600",
  }[tone];
  return (
    <div className={`rounded-xl border p-4 ${t.split(" ").slice(0, 2).join(" ")}`}>
      <div className="flex items-center gap-2 text-sm text-slate-600">
        <span className={`flex h-8 w-8 items-center justify-center rounded-full bg-white/80 ${t.split(" ")[2]}`}>{icon}</span>
        {label}
      </div>
      <p className="mt-3 text-3xl font-semibold tabular-nums text-slate-900">{value}</p>
      <p className="mt-1 text-sm text-slate-500">{sub}</p>
    </div>
  );
}

// `self` = an employee's own report: same table, KPIs and downloads, read from /my-reports (locked to the signed-in person), opening on This month, without the people/shift/status filters.
export default function AttendanceReport({ filters, ready = true, onScope, self = false }: { filters?: HrFilterState; ready?: boolean; onScope?: (s: { orgTotal: number; filteredTotal: number } | null) => void; self?: boolean }) {
  // Company, project, reporting manager and name/ID search come from the shared bar on the Reports page; the server builds the KPIs, the table and
  // therefore both downloads from that one list.
  const hrQuery = filters ? filterQuery(filters) : "";
  const [preset, setPreset] = useState<Preset>(self ? "thismonth" : "today");
  const [single, setSingle] = useState("");
  const [custom, setCustom] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [draft, setDraft] = useState<Filters>(NO_FILTERS); // what the dropdowns show
  const [applied, setApplied] = useState<Filters>(NO_FILTERS); // what the report is using (changes on "Apply Filters")
  const me = useMe();

  const [today, setToday] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // The company's "today" comes from the first answer; until then ask for the server default (today).
  const range = useMemo(() => {
    if (preset === "single") return single ? { from: single, to: single } : null;
    if (preset === "custom") return custom.from && custom.to ? custom : null;
    return today ? rangeFor(preset, today) : { from: "", to: "" };
  }, [preset, single, custom, today]);

  const load = useCallback(async () => {
    if (!range) return;
    const qs = new URLSearchParams();
    if (range.from) qs.set("from", range.from);
    if (range.to) qs.set("to", range.to);
    if (applied.userId) qs.set("userId", applied.userId);
    if (applied.shift) qs.set("shift", applied.shift);
    if (applied.status) qs.set("status", applied.status);
    if (applied.arrival) qs.set("arrival", applied.arrival);
    try {
      const data = await apiGet<Report>(`${self ? "/my-reports" : "/team-attendance"}/attendance?${qs.toString()}${hrQuery ? `&${hrQuery}` : ""}`);
      onScope?.(data.scope ?? null);
      setReport(data);
      setToday(data.today);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [range, applied, hrQuery, onScope, self]);

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, ready]);

  // A day that includes today has people still working: keep it fresh while the page stays open.
  const includesToday = !!report && report.to >= report.today;
  useBackupPoll(load, 0, false, { enabled: includesToday, staleMs: 60_000 }); // a report: no timer, reload when the person comes back to it

  const rows = report?.rows ?? [];
  const k = report?.kpis;
  const tz = report?.timezone ?? "Asia/Kolkata";
  const singleDay = !!report && report.from === report.to;
  const unit = singleDay ? "employees" : "days";
  const hasShifts = rows.some((r) => r.shiftName);
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied);

  function pick(p: Preset) {
    setLoading(true);
    setPreset(p);
  }
  function reset() {
    setLoading(true);
    setPreset("today");
    setSingle("");
    setCustom({ from: "", to: "" });
    setDraft(NO_FILTERS);
    setApplied(NO_FILTERS);
  }

  // One table for both downloads, so the CSV and the Excel file always agree. The task columns run Planned,
  // Approved, Pending, then "Tasks completed", then Remarks; Pending Tasks = planned - completed (a live formula in the Excel file).
  const EXPORT_HEADER = ["Employee ID", "Employee", "Team", "Date", "Shift", "Check-in", "Check-out", "Working", "Productive", "Break", "Washroom", "Over Break Time", "Status", "Approved leave", "Late arrival", "Early departure", "Late Remark", "Total Tasks Planned Today", "Tasks Approved Today", "Pending Tasks", "Tasks completed", "Remarks"];
  function exportRows(): Cell[][] {
    return rows.map((r) => [
      r.employeeCode, r.name, r.teamName, r.date, r.shiftName ? `${r.shiftName}${r.shiftStart && r.shiftEnd ? ` (${r.shiftStart}-${r.shiftEnd})` : ""}` : "Not assigned",
      clockTime(r.loginAt, tz), r.stillWorking ? "Working" : clockTime(r.logoutAt, tz), hmFromHours(r.workedHours), hmFromHours(r.productiveHours), hmFromHours(r.breakHours), hmFromHours(r.washroomHours ?? null),
      r.breakHours !== null && r.breakHours * 3600 > r.breakBudgetSeconds ? hmFromHours(r.breakHours - r.breakBudgetSeconds / 3600) : "",
      r.statusLabel, approvedLeaveText(r), hmFromMinutes(r.lateMinutes), hmFromMinutes(r.earlyDepartureMinutes), lateRemarkText(r, tz),
      r.tasksPlanned, r.tasksApproved, r.tasksPlanned === null ? null : r.tasksPlanned - r.tasksCompleted, r.tasksCompleted, remarks(r),
    ]);
  }
  // "Show your working": one row per eligible person and date with the clock-in record, the status and why it was or was not counted (same filters as the report).
  async function exportDiagnostic() {
    if (!report) return;
    const qs = new URLSearchParams({ from: report.from, to: report.to });
    if (applied.userId) qs.set("userId", applied.userId);
    const d = await apiGet<{ employees: Record<string, unknown>[]; notInReport: Record<string, unknown>[] }>(`/team-attendance/attendance/diagnostic?${qs.toString()}${hrQuery ? `&${hrQuery}` : ""}`);
    const header = ["Employee ID", "Name", "Joining date", "Date", "Clock-in", "Has clock-in", "Status", "Counted in totals", "Reason"];
    const rows = d.employees.map((e) => [e.employeeCode, e.name, e.joiningDate ?? "", e.date, e.clockIn ? clockTime(String(e.clockIn), tz) : "", e.hasClockIn ? "Yes" : "No", e.statusLabel, e.countedInTotals ? "Yes" : "No", e.reason ?? ""]);
    const left = d.notInReport.map((e) => [e.employeeCode, e.name, e.joiningDate ?? "", "", "", "", String(e.status), "No", e.reason ?? ""]);
    downloadCsv(`attendance-diagnostic-${report.from}_to_${report.to}.csv`, header, [...rows, ...left]);
  }
  function exportCsv() {
    if (!report) return;
    downloadCsv(`attendance-${report.from}_to_${report.to}.csv`, EXPORT_HEADER, exportRows());
  }
  // Excel: the SAME rows as the screen and the CSV (every row of the filtered report, not just what is scrolled into view), with real date,
  // time and duration cells, the project(s) and reporting manager, and the Team Huddle time. Pending Tasks stays a live formula.
  async function exportXlsx() {
    if (!report) return;
    const secs = (h: number | null | undefined) => (h === null || h === undefined ? null : Math.round(h * 3600));
    const planNote = "Tasks planned for that person that day: approved, or waiting for approval. Cancelled and rejected tasks are not counted. Blank = no tasks.";
    const cols: Col[] = [
      { header: "Employee ID", width: 14 }, { header: "Employee", width: 24 }, { header: "Team", width: 20 }, { header: "Project(s)", width: 28 }, { header: "Reporting manager", width: 22 },
      { header: "Date", kind: "date", width: 13 }, { header: "Shift", width: 24, wrap: true },
      { header: "Check-in", kind: "time", width: 11 }, { header: "Check-out", kind: "time", width: 11 },
      { header: "Working", kind: "duration", width: 11 }, { header: "Productive", kind: "duration", width: 11 }, { header: "Break", kind: "duration", width: 10 }, { header: "Washroom", kind: "duration", width: 11 },
      { header: "Over Break Time", kind: "duration", width: 14 }, { header: "Team Huddle", kind: "duration", width: 12, note: "Time actually declared in a Team Huddle that day (join to leave). It is part of productive time, not extra." },
      { header: "Status", width: 18 }, { header: "Approved leave", width: 34, wrap: true, note: "Shown apart from the status: an approved leave does not hide a person from this report. No clock-in on a working day is Absent even with an approved leave; the leave stays recorded in Leave Management." }, { header: "Late arrival", kind: "duration", width: 12 }, { header: "Early departure", kind: "duration", width: 14 }, { header: "Late Remark", width: 46, wrap: true },
      { header: "Total Tasks Planned Today", kind: "int", width: 15, accent: true, note: planNote },
      { header: "Tasks Approved Today", kind: "int", width: 15, accent: true, note: "Tasks a team lead or manager approved for that day. Blank = no tasks." },
      {
        header: "Pending Tasks", kind: "int", width: 12, accent: true, note: "Formula: Total Tasks Planned Today - Tasks completed. Blank when nothing was planned.",
        formula: ({ row, letter, value }) => {
          const planned = value("Total Tasks Planned Today");
          const done = Number(value("Tasks completed") ?? 0);
          return { formula: `IF(${letter("Total Tasks Planned Today")}${row}="","",${letter("Total Tasks Planned Today")}${row}-${letter("Tasks completed")}${row})`, result: planned === null || planned === "" ? "" : Number(planned) - done };
        },
      },
      { header: "Tasks completed", kind: "int", width: 12 }, { header: "Remarks", width: 44, wrap: true },
    ];
    const data = rows.map((r) => [
      r.employeeCode, r.name, r.teamName, r.projects.join(", ") || null, r.reportingManager,
      r.date, r.shiftName ? `${r.shiftName}${r.shiftStart && r.shiftEnd ? ` (${r.shiftStart}-${r.shiftEnd})` : ""}` : "Not assigned",
      secondsOfDay(r.loginAt, tz), r.stillWorking ? "Working" : secondsOfDay(r.logoutAt, tz),
      secs(r.workedHours), secs(r.productiveHours), secs(r.breakHours), secs(r.washroomHours ?? null),
      r.breakHours !== null && r.breakHours * 3600 > r.breakBudgetSeconds ? Math.round(r.breakHours * 3600 - r.breakBudgetSeconds) : null,
      secs(r.huddleHours),
      r.statusLabel, approvedLeaveText(r) || null, r.lateMinutes && r.lateMinutes > 0 ? r.lateMinutes * 60 : null, r.earlyDepartureMinutes && r.earlyDepartureMinutes > 0 ? r.earlyDepartureMinutes * 60 : null, lateRemarkText(r, tz),
      r.tasksPlanned, r.tasksApproved, null, r.tasksCompleted, remarks(r),
    ]);
    const kp = report.kpis;
    await downloadReportXlsx(`attendance-${report.from}_to_${report.to}.xlsx`, [{ name: "Attendance", cols, rows: data }], {
      report: "Attendance Report",
      period: report.from === report.to ? dayLabel(report.from) : `${dayLabel(report.from)} to ${dayLabel(report.to)}`,
      filters: [
        ...(await describeFilters(filters)),
        ["Employee", applied.userId ? report.options.people.find((p) => p.id === applied.userId)?.name ?? "1 selected" : "All"],
        ["Team", applied.teamId ? report.options.teams.find((t) => t.id === applied.teamId)?.name ?? "1 selected" : "All"],
        ["Shift", applied.shift || "All"], ["Status", applied.status ? STATUSES.find(([v]) => v === applied.status)?.[1] ?? applied.status : "All"],
        ["Late remark", applied.arrival ? ARRIVAL_FILTERS.find(([v]) => v === applied.arrival)?.[1] ?? applied.arrival : "All"],
      ],
      exportedAt: new Date(), exportedBy: me ? `${me.firstName} ${me.lastName}`.trim() : null, timezone: tz,
      totals: [["Employees", kp.employees], ["Present days", kp.present], ["Half days", kp.halfDay], ["Absent days", kp.absent], ["Absent days covered by an approved leave (included above)", kp.absentOnApprovedLeave ?? 0], ["Attendance %", kp.attendancePct === null ? "n/a" : kp.attendancePct], ["Late days (first clock-in after 09:45)", kp.lateDays ?? 0], ["Total worked hours", kp.totalWorkedHours]],
    });
  }

  return (
    <section className="rounded-2xl bg-white shadow-[var(--shadow-card)]">
      <header className="border-b border-indigo-50 px-6 py-4">
        <h2 className="text-base font-semibold text-slate-900">Attendance Report</h2>
        <p className="mt-0.5 text-sm text-slate-500">Present and absent days from real clock-ins. Present = clocked in and working that day; absent = no clock-in on a working day.</p>
      </header>

      <div className="space-y-5 px-6 py-5">
        {/* date presets */}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Date range">
          {PRESETS.map(([v, l]) => (
            <button
              key={v}
              onClick={() => pick(v)}
              aria-pressed={preset === v}
              className={`rounded-full border px-3.5 py-1.5 text-sm transition ${preset === v ? "border-indigo-600 bg-indigo-600 text-white" : "border-indigo-100 bg-white text-slate-700 hover:bg-slate-50"}`}
            >
              {titleCase(l)}
            </button>
          ))}
        </div>

        {preset === "single" && (
          <input type="date" value={single} max={today || undefined} onChange={(e) => { setLoading(true); setSingle(e.target.value); }} className="rounded-xl border border-indigo-100 bg-white px-3 py-2 text-sm text-slate-700" aria-label="Date" />
        )}
        {preset === "custom" && (
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" value={custom.from} max={today || undefined} onChange={(e) => { setLoading(true); setCustom((c) => ({ ...c, from: e.target.value })); }} className="rounded-xl border border-indigo-100 bg-white px-3 py-2 text-sm text-slate-700" aria-label="From" />
            <span className="text-sm text-slate-400">to</span>
            <input type="date" value={custom.to} max={today || undefined} onChange={(e) => { setLoading(true); setCustom((c) => ({ ...c, to: e.target.value })); }} className="rounded-xl border border-indigo-100 bg-white px-3 py-2 text-sm text-slate-700" aria-label="To" />
          </div>
        )}

        {/* filters */}
        <div className="flex flex-wrap items-end gap-3">
          {!self && <>
          <label className="block w-52 text-xs text-slate-500">
            Employee
            <select value={draft.userId} onChange={(e) => setDraft({ ...draft, userId: e.target.value })} className={`${select} mt-1`}>
              <option value="">All Employees</option>
              {report?.options.people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.code ? ` (${p.code})` : ""}</option>)}
            </select>
          </label>
          {report && report.options.shifts.length > 0 && (
            <label className="block w-44 text-xs text-slate-500">
              Shift
              <select value={draft.shift} onChange={(e) => setDraft({ ...draft, shift: e.target.value })} className={`${select} mt-1`}>
                <option value="">All Shifts</option>
                {report.options.shifts.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
          )}
          <label className="block w-48 text-xs text-slate-500">
            Status
            <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })} className={`${select} mt-1`}>
              <option value="">All</option>
              {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className="block w-52 text-xs text-slate-500" title="Check-in up to 09:45 is on time, up to 10:15 is Late, after 10:15 is a Half Day">
            Late remark
            <select value={draft.arrival} onChange={(e) => setDraft({ ...draft, arrival: e.target.value })} className={`${select} mt-1`}>
              <option value="">All</option>
              {ARRIVAL_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <button
            onClick={() => { setLoading(true); setApplied(draft); }}
            disabled={!dirty}
            className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Apply Filters
          </button>
          <button onClick={reset} className="rounded-xl border border-indigo-100 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">Reset</button>
          </>}

          <div className="ml-auto">
            <ExportButtons onCsv={exportCsv} onExcel={exportXlsx} disabled={!report || rows.length === 0} />
            {!self && <button type="button" onClick={() => void exportDiagnostic().catch(() => undefined)} disabled={!report} data-testid="att-diagnostic" title="One row per person and date: the clock-in record, the status and why it was or was not counted" className="rounded-xl border border-indigo-100 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">Diagnostic CSV</button>}
          </div>
        </div>

        {error && (
          <div className="flex items-center justify-between rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
            <span>Couldn&apos;t load the attendance report: {error}</span>
            <button onClick={() => void load()} className="rounded-lg border border-red-200 px-3 py-1 text-xs font-medium hover:bg-red-100">Retry</button>
          </div>
        )}

        {/* KPI cards */}
        <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 ${loading ? "opacity-60" : ""}`}>
          <Kpi tone="blue" label="Employees" value={k ? String(k.employees) : "—"} sub={report ? `${singleDay ? report.from : `${dayLabel(report.from)} – ${dayLabel(report.to)}`}${singleDay && (k?.holidayDays ?? 0) > 0 ? " · holiday (not counted below)" : ""}` : " "}
            icon={<Icon><circle cx="9" cy="8" r="3" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M17 11a3 3 0 100-6M21 20c0-2.5-1.5-4.6-3.7-5.5" /></Icon>} />
          <Kpi tone="green" label="Present" value={k ? String(k.present) : "—"} sub={k && k.halfDay > 0 ? `${unit} · plus ${k.halfDay} half ${k.halfDay === 1 ? "day" : "days"}` : unit}
            icon={<Icon><circle cx="9" cy="8" r="3" /><path d="M3 20c0-3.3 2.7-6 6-6M16 17l2 2 4-4" /></Icon>} />
          <Kpi tone="red" label="Absent" value={k ? String(k.absent) : "—"} sub={k ? [unit, k.notYet > 0 ? `${k.notYet} not clocked in yet` : k.workingDays > 0 ? "no clock-in on a working day" : "", (k.absentOnApprovedLeave ?? 0) > 0 ? `${k.absentOnApprovedLeave} with an approved leave` : ""].filter(Boolean).join(" · ") : unit}
            icon={<Icon><circle cx="9" cy="8" r="3" /><path d="M3 20c0-3.3 2.7-6 6-6M16 14l5 5M21 14l-5 5" /></Icon>} />
          <Kpi tone="purple" label="Attendance %" value={k?.attendancePct == null ? "—" : `${k.attendancePct}%`}
            sub={k ? (k.workingDays > 0 ? `${Math.round((k.present + k.halfDay * 0.5) * 100) / 100} of ${k.workingDays} working ${unit} ${k.halfDay > 0 ? "(a half-day leave counts 0.5)" : "(present = clock-in and clock-out)"}${k.lateDays !== undefined ? ` · ${k.lateDays} late ${k.lateDays === 1 ? "day" : "days"}` : ""}` : "no working days counted yet") : " "}
            icon={<Icon><path d="M19 5L5 19" /><circle cx="7" cy="7" r="2" /><circle cx="17" cy="17" r="2" /></Icon>} />
        </div>

        {k && (
          <p className="text-sm text-slate-600">
            <b className="font-semibold text-slate-900">{k.halfDay}</b> half day · <b className="font-semibold text-slate-900" title="Days with a clock-in and clock-out but under the full-day hours. They are counted as Present here; payroll still follows the hours rule.">{k.shortHoursDays ?? 0}</b> short-hours {(k.shortHoursDays ?? 0) === 1 ? "day" : "days"} (counted present) · <b className="font-semibold text-slate-900" title="First clock-in after 09:45. Late arrival does not change Attendance %: only the hours worked decide a half day.">{k.lateDays ?? 0}</b> late {(k.lateDays ?? 0) === 1 ? "day" : "days"} · <b className="font-semibold text-slate-900">{k.notYet}</b> of the absent have not clocked in yet today{(k.absentOnApprovedLeave ?? 0) > 0 ? <> · <span title="An approved leave does not hide anyone from this report: no clock-in on a working day is Absent. The leave stays recorded in Leave Management and is shown in the Approved leave column."><b className="font-semibold text-slate-900">{k.absentOnApprovedLeave}</b> of the absent {k.absentOnApprovedLeave === 1 ? "has" : "have"} an approved leave (kept in Leave Management)</span></> : null}{(k.holidayDays ?? 0) > 0 || (k.leaveDays ?? 0) > 0 ? <> · <span title="Holidays and weekly offs are not working days, so they are left out of Present, Absent, Working days and Attendance %">not counted as working days: {k.leaveDays ? `${k.leaveDays} leave on a day off` : ""}{k.leaveDays && k.holidayDays ? ", " : ""}{k.holidayDays ? `${k.holidayDays} holiday` : ""}</span></> : null} · total{" "}
            <b className="font-semibold text-slate-900">{hmFromHours(k.totalWorkedHours)}</b> worked · average{" "}
            <b className="font-semibold text-slate-900">{hmFromHours(k.avgWorkedHours)}</b> per day worked
          </p>
        )}

        <p className="text-xs leading-relaxed text-slate-500">
          For finished days: present = a full day worked, half day = under the full-day hours, absent = no clock-in (or too few hours) on a working day; holidays and week-offs are not counted. Attendance % = (present + half days × 0.5) ÷ everyone expected to work. Today shows people still working as
          Present, and anyone who has not clocked in yet as &ldquo;Absent (not clocked in yet)&rdquo;: they count as absent until they clock in. An approved leave does not hide anyone from this report: a person with no clock-in on a working day is absent even if they have an approved leave. The leave stays recorded in Leave Management and is shown beside them in the Approved leave column. Holidays and weekly offs are not working days, so nobody is absent on them. Days before a person joined or before attendance tracking began are left out.
        </p>

        {/* table */}
        <div className="overflow-hidden rounded-xl border border-indigo-100">
          <div className="overflow-x-auto">
            {loading && !report ? (
              <div className="space-y-2 p-6" aria-busy="true">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="skeleton h-10" />)}</div>
            ) : report && rows.length === 0 ? (
              <p className="px-6 py-12 text-center text-sm text-slate-500">No attendance rows match these filters.</p>
            ) : report ? (
              <table className={`w-full min-w-[980px] text-sm ${loading ? "opacity-60" : ""}`}>
                <thead className="bg-slate-50">
                  <tr>
                    <th className={th}>Employee ID</th>
                    <th className={th}>Employee</th>
                    <th className={th}>Date</th>
                    {hasShifts && <th className={th}>Shift</th>}
                    <th className={th}>Check-In</th>
                    <th className={th}>Check-Out</th>
                    <th className={`${th} text-right`}>Working</th>
                    <th className={`${th} text-right`}>Productive</th>
                    <th className={`${th} text-right`}>Break</th>
                    <th className={`${th} text-right`} title="Washroom time is tracked on its own. It is not break time and does not use the break allowance.">Washroom</th>
                    <th className={th} title="First check-in against the 09:45 / 10:15 arrival rule">Late remark</th>
                    <th className={th}>Status</th>
                    <th className={th}>Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const over = r.breakHours !== null && r.breakHours * 3600 > r.breakBudgetSeconds + 30;
                    const remark = remarks(r);
                    return (
                      <tr key={`${r.userId}|${r.date}`} className="border-t border-indigo-50">
                        <td className="px-4 py-3 text-slate-600">{r.employeeCode ?? "—"}</td>
                        <td className="px-4 py-3 font-medium text-slate-900">{r.name}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-slate-700">{dayShort(r.date)}</td>
                        {hasShifts && <td className="px-4 py-3 whitespace-nowrap text-slate-600">{r.shiftName ? `${r.shiftName}${r.shiftStart && r.shiftEnd ? ` (${r.shiftStart}–${r.shiftEnd})` : ""}` : "Not assigned"}</td>}
                        <td className="px-4 py-3 tabular-nums text-slate-900">{clockTime(r.loginAt, tz)}</td>
                        <td className="px-4 py-3 tabular-nums text-slate-900">{r.stillWorking ? <span className="text-emerald-600">Working</span> : clockTime(r.logoutAt, tz)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-900">{hmFromHours(r.workedHours)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-900">{hmFromHours(r.productiveHours)}</td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {over ? (
                            <span className="font-medium text-red-600">{hmFromHours(r.breakHours)}<span className="block text-[11px]">over by {hmFromHours((r.breakHours ?? 0) - r.breakBudgetSeconds / 3600)}</span></span>
                          ) : (
                            <span className="text-slate-600">{hmFromHours(r.breakHours)}</span>
                          )}
                          {r.breakCorrected && (
                            <span className="block text-[11px] font-normal text-amber-700" title="An Admin corrected this break. The recorded value is kept and can be restored.">
                              Corrected · recorded {hmFromHours(r.breakRecordedHours ?? null)}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-600">{r.washroomHours ? hmFromHours(r.washroomHours) : <span className="text-slate-300">—</span>}</td>
                        <td className="min-w-48 px-4 py-3">
                          {r.arrival ? (
                            <>
                              <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${ARRIVAL_CHIP[r.arrival] ?? "bg-slate-100 text-slate-600"}`}>{ARRIVAL_LABEL[r.arrival] ?? r.arrival}</span>
                              {lateDetail(r, tz) && <p className={`mt-1 text-xs ${r.lateReason ? "text-slate-600" : "text-slate-400"}`}>{lateDetail(r, tz)}</p>}
                              {r.correctedBy && r.loginAt && <p className="mt-0.5 text-xs text-slate-400">Corrected by {r.correctedBy}</p>}
                            </>
                          ) : "—"}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[r.status] ?? "bg-slate-100 text-slate-600"}`}>{r.statusLabel}</span>
                        </td>
                        <td className="px-4 py-3 text-slate-500">{remark || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : null}
          </div>
        </div>
        <p className="text-xs text-slate-400">
          {report ? `${rows.length} row${rows.length === 1 ? "" : "s"} · times in ${tz}${includesToday ? " · refreshes every minute" : ""}. ` : ""}A dash means nothing was recorded, not zero.
        </p>
      </div>
    </section>
  );
}
