"use client";

import { pctText, sampleText, type Weighted } from "../_weighted/Weighted";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPatch } from "@/lib/api";
import { useMe } from "../layout";
import { formatTime, getPlatformTimezone, isoDaysAgo } from "@/lib/time";
import { Modal } from "../_employees/Modal";
import { Stars } from "../_ratings/Stars";
import { useRoleGate } from "../_routing/useRoleGate";
import { HISTORY_COLUMNS, KIND_LABEL, TRACKER_COLUMNS, buildHistorySheets, durationText, historyRows, trackerName, trackerRows, type ActivityItem, type HistoryDay } from "./historyXlsx";

const DAY_MS = 86_400_000;
const spanDays = (from: string, to: string) => Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY_MS) + 1;
const KIND_CHIP: Record<ActivityItem["kind"] | "ATTENDANCE", string> = {
  ATTENDANCE: "bg-emerald-50 text-emerald-700", TASK: "bg-indigo-50 text-indigo-700", MEETING: "bg-sky-50 text-sky-700", HUDDLE: "bg-violet-50 text-violet-700", BREAK: "bg-amber-50 text-amber-700",
};
/** The activity timeline for any range: the server answers up to 93 days at a time, so longer ranges are read in pieces. */
async function loadActivity(from: string, to: string): Promise<ActivityItem[]> {
  const out: ActivityItem[] = [];
  let cursor = new Date(`${from}T00:00:00Z`).getTime();
  const last = new Date(`${to}T00:00:00Z`).getTime();
  while (cursor <= last) {
    const end = Math.min(cursor + 92 * DAY_MS, last);
    const part = await apiGet<{ items: ActivityItem[] }>(`/tracker/activity-log?from=${new Date(cursor).toISOString().slice(0, 10)}&to=${new Date(end).toISOString().slice(0, 10)}`);
    out.push(...part.items);
    cursor = end + DAY_MS;
  }
  return out;
}

type DayTask = {
  id: string; title: string; description: string | null; weight: string; status: string; approvalStatus: string; rating: number | null; ratingComment: string | null;
  completionNote: string | null; reviewNote: string | null; rejectionNote: string | null; project: string | null; assigned: boolean; completedAt?: string | null;
};
type DayData = { date: string; score: { percent: number | null; earned?: number; total?: number } & Record<string, unknown>; tasks: DayTask[] };

// Calendar day of a timestamp in the company timezone (YYYY-MM-DD).
function dayOf(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: getPlatformTimezone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}
// Finished on a later day than the task's own day.
function markedLate(t: DayTask, taskDay: string): boolean {
  return t.status === "COMPLETED" && !!t.completedAt && dayOf(t.completedAt) > taskDay;
}
// Approved, not finished, not graded. The server also enforces the 30-day limit.
function canMarkDone(t: DayTask): boolean {
  return t.approvalStatus === "APPROVED" && (t.status === "PENDING" || t.status === "IN_PROGRESS") && t.rating == null;
}

const WEIGHT_LABEL:Record<string, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", CRITICAL: "Urgent" };

// What happened to this task, in plain words.
function taskState(t: DayTask): { label: string; tone: string } {
  if (t.approvalStatus === "REJECTED") return { label: "Not approved", tone: "bg-red-50 text-red-700" };
  if (t.approvalStatus === "PENDING") return { label: "Waiting for approval", tone: "bg-amber-50 text-amber-700" };
  if (t.status === "COMPLETED") {
    if (t.rating != null) return { label: `Rated ${t.rating}/5`, tone: t.rating >= 4 ? "bg-emerald-50 text-emerald-700" : t.rating === 3 ? "bg-sky-50 text-sky-700" : "bg-red-50 text-red-700" };
    return { label: "Done, waiting for rating", tone: "bg-amber-50 text-amber-700" };
  }
  if (t.status === "CANCELLED") return { label: "Cancelled", tone: "bg-slate-100 text-slate-600" };
  return { label: t.status === "IN_PROGRESS" ? "In progress" : "To do", tone: "bg-indigo-50 text-indigo-700" };
}

// The tasks the person had on one earlier day (their own only).
function DayTasksModal({ date, onClose }: { date: string; onClose: () => void }) {
  const [res, setRes] = useState<{ date: string; data?: DayData; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    apiGet<DayData>(`/tasks/day?date=${date}`)
      .then((data) => live && setRes({ date, data }))
      .catch((e: Error) => live && setRes({ date, error: e.message }));
    return () => { live = false; };
  }, [date]);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");

  // Forgot to tick it on the day: mark it done now. The server stamps the real time; the manager sees it as done (flagged late).
  async function markDone(id: string) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await apiPatch(`/tasks/${id}`, { status: "COMPLETED", ...(note.trim() ? { completionNote: note.trim() } : {}) });
      setConfirmId(null);
      setNote("");
      const data = await apiGet<DayData>(`/tasks/day?date=${date}`);
      setRes({ date, data });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not mark the task done");
    } finally {
      setBusy(false);
    }
  }

  const current = res && res.date === date ? res : null;
  const title = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return (
    <Modal title={`Tasks on ${title}`} subtitle={current?.data ? `${current.data.tasks.length} task${current.data.tasks.length === 1 ? "" : "s"}${current.data.score.percent !== null ? ` · score ${current.data.score.percent}%` : ""}` : undefined} onClose={onClose} width="max-w-2xl">
      {!current && <div className="skeleton h-32" aria-busy="true" />}
      {current?.error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{current.error}</p>}
      {current?.data && current.data.tasks.length === 0 && <p className="rounded-xl bg-slate-50 px-4 py-10 text-center text-sm text-slate-500">No tasks were recorded on this day.</p>}
      <ul className="space-y-3">
        {current?.data?.tasks.map((t) => {
          const s = taskState(t);
          return (
            <li key={t.id} className="rounded-2xl border border-indigo-100 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="font-medium text-slate-900">{t.title}</p>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${s.tone}`}>{s.label}</span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {WEIGHT_LABEL[t.weight] ?? t.weight} priority{t.project ? ` · ${t.project}` : ""}{t.assigned ? " · assigned by your manager" : ""}
              </p>
              {t.description && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">{t.description}</p>}
              {t.completionNote && <p className="mt-2 text-sm text-slate-600"><span className="font-medium text-slate-700">Your note: </span>{t.completionNote}</p>}
              {t.rating != null && <p className="mt-1"><Stars value={t.rating} size={14} /></p>}
              {(t.ratingComment || t.reviewNote || t.rejectionNote) && <p className="mt-1 text-sm text-slate-600"><span className="font-medium text-slate-700">Manager&apos;s comment: </span>{t.ratingComment || t.reviewNote || t.rejectionNote}</p>}
              {markedLate(t, date) && <p className="mt-2"><span className="rounded-full bg-violet-50 px-2.5 py-0.5 text-xs font-medium text-violet-700">Ticked later, on {dayOf(t.completedAt!)} · your manager decides</span></p>}
              {canMarkDone(t) && (
                confirmId === t.id ? (
                  <div className="mt-3 space-y-2">
                    <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} placeholder="Note for your manager, e.g. finished on the day, forgot to tick" className="w-full rounded-xl border border-indigo-100 px-3 py-2 text-sm text-slate-900" />
                    {actionError && <p className="text-sm text-red-700">{actionError}</p>}
                    <div className="flex gap-2">
                      <button onClick={() => markDone(t.id)} disabled={busy} className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? "Saving…" : "Confirm done"}</button>
                      <button onClick={() => { setConfirmId(null); setNote(""); setActionError(""); }} disabled={busy} className="rounded-xl border border-indigo-100 px-4 py-2 text-sm text-slate-700 hover:bg-indigo-50/60">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button onClick={() => { setConfirmId(t.id); setNote(""); setActionError(""); }} className="mt-3 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700">Mark as done</button>
                )
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

type Row = {
  date: string;
  loginAt: string | null;
  logoutAt: string | null;
  status: string;
  productiveSeconds: number;
  breakSeconds: number; // Tea / Lunch / Personal / Other (Washroom is separate). After any Admin correction.
  breakRecordedSeconds?: number; // the same breaks as the timer recorded them, before any correction
  breakCorrected?: boolean;
  washroomSeconds?: number;
  meetingSeconds: number;
  breakCount: number;
  washroomCount?: number;
  meetingCount: number;
  wasLateLogin: boolean;
  lateByMinutes: number;
  lateRemark?: string | null;
  arrival?: string;
  arrivalMinutes?: number | null;
  huddleSeconds?: number;
  autoClosed: boolean;
  onLeave: boolean;
  leaveType: string | null;
  taskTotal: number;
  taskDone: number;
  taskPercent: number | null;
  weighted?: Weighted;
  avgRating: number | null; // average of the manager's star ratings on that day's finished tasks
  ratedCount: number;
};

type Data = {
  from: string;
  to: string;
  target: number;
  breakBudget: number;
  rows: Row[];
  summary: {
    daysWorked: number;
    daysOnLeave: number;
    daysLate: number;
    totalProductive: number;
    avgProductive: number;
    totalBreak: number;
    totalWashroom?: number;
    totalMeeting: number;
    avgTaskScore: number | null;
    weighted?: Weighted;
  };
};

function hm(total: number) {
  const s = Math.max(0, Math.floor(total));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function HistoryScreen() {
  const me = useMe();
  const [data, setData] = useState<Data | null>(null);
  const [from, setFrom] = useState(isoDaysAgo(29));
  const [to, setTo] = useState(isoDaysAgo(0));
  const [error, setError] = useState("");
  const [openDay, setOpenDay] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiGet<Data>(`/tracker/history?from=${from}&to=${to}`));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load history");
    }
  }, [from, to]);

  useEffect(() => {
    load();
  }, [load]);

  // Two views of the same record: the attendance table (one row a day) and the detailed activity timeline (every task, meeting, Team Huddle and break).
  const [view, setView] = useState<"attendance" | "activity">("attendance");
  const [activity, setActivity] = useState<{ key: string; items: ActivityItem[] } | null>(null);
  const [activityError, setActivityError] = useState("");
  const rangeKey = `${from}|${to}`;
  useEffect(() => {
    if (view !== "activity") return;
    let live = true;
    loadActivity(from, to)
      .then((items) => { if (live) { setActivity({ key: rangeKey, items }); setActivityError(""); } })
      .catch((e: Error) => { if (live) setActivityError(e.message || "Could not load the detailed activity"); });
    return () => { live = false; };
  }, [view, from, to, rangeKey]);
  const activityItems = activity && activity.key === rangeKey ? activity.items : null;

  // CSV is built in the browser from data already on screen — no extra
  // endpoint, and what you export is exactly what you can see.
  // Excel: every task of the person, date by date, plus the day-by-day summary. The tasks come from the same call the Daily Tasks date view uses (own tasks
  // only), in pieces of 90 days because that call is limited to about three months at a time.
  const [excelBusy, setExcelBusy] = useState(false);
  const [excelError, setExcelError] = useState("");
  const toDay = (r: Row): HistoryDay => ({
    date: r.date, loginAt: r.loginAt, logoutAt: r.logoutAt, productiveSeconds: r.productiveSeconds, onLeave: r.onLeave, leaveType: r.leaveType, autoClosed: r.autoClosed,
    taskDone: r.taskDone, taskTotal: r.taskTotal, arrival: r.arrival, arrivalMinutes: r.arrivalMinutes, lateReason: r.lateRemark,
  });
  // the daily tracker rows: the attendance days (already loaded) and the activities, in one list (the screen, the CSV and the Excel file all use it)
  const trackerList = useMemo(() => (activityItems && data ? trackerRows(activityItems, data.rows.map(toDay), getPlatformTimezone()) : null), [activityItems, data]); // eslint-disable-line react-hooks/exhaustive-deps
  async function exportExcel() {
    if (!data || excelBusy) return;
    setExcelBusy(true);
    setExcelError("");
    try {
      const tz = getPlatformTimezone();
      // the detailed sheet always holds the same range as the attendance sheet (read now, so the file never depends on which view is open)
      const items = activityItems ?? (await loadActivity(data.from, data.to));
      const { sheets, info } = buildHistorySheets({ from: data.from, to: data.to, days: data.rows.map(toDay), timezone: tz, person: me ? `${me.firstName} ${me.lastName}`.trim() : null, activity: items });
      const { downloadReportXlsx } = await import("../reports/_team/reportXlsx");
      await downloadReportXlsx(`my-history-${data.from}-to-${data.to}.xlsx`, sheets, info);
    } catch (e) {
      setExcelError((e as Error).message || "Could not create the Excel file.");
    } finally {
      setExcelBusy(false);
    }
  }

  function exportCsv() {
    if (!data) return;

    const asLine = (cells: (string | number)[]) => cells.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",");
    const headers = view === "activity" ? [...TRACKER_COLUMNS] : [...HISTORY_COLUMNS];
    const lines =
      view === "activity"
        ? (trackerList ?? []).map((r) => asLine([r.showDate ? r.date : "", r.startedAt ? formatTime(r.startedAt) : "", r.endedAt ? formatTime(r.endedAt) : "", trackerName(r), durationText(r.seconds), r.remark]))
        : historyRows(data.rows.map(toDay)).map((l) => asLine([l.date, l.startIso ? formatTime(l.startIso) : "", l.endIso ? formatTime(l.endIso) : "", l.task, l.mins ?? "", l.remarks]));

    const csv = [headers.join(","), ...lines].join("\n");
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8;" })
    );

    const a = document.createElement("a");
    a.href = url;
    a.download = `my-history${view === "activity" ? "-activity" : ""}-${data.from}-to-${data.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-slate-400">Your record</p>
          <h1 className="text-2xl font-semibold text-slate-900 mt-0.5">
            My history
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="rounded-xl border border-indigo-200 px-3 py-2 text-sm text-slate-900"
          />
          <span className="text-slate-400 text-sm">to</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="rounded-xl border border-indigo-200 px-3 py-2 text-sm text-slate-900"
          />
          <button
            onClick={exportCsv}
            disabled={view === "activity" ? !activityItems || activityItems.length === 0 : !data || data.rows.length === 0}
            className="rounded-xl border border-indigo-200 text-slate-700 text-sm font-medium px-4 py-2 hover:bg-indigo-50/60 disabled:opacity-40"
          >
            Export CSV
          </button>
          <button
            onClick={() => void exportExcel()}
            disabled={!data || excelBusy}
            aria-busy={excelBusy}
            data-testid="history-excel"
            className="rounded-xl bg-indigo-600 text-white text-sm font-medium px-4 py-2 hover:bg-indigo-700 disabled:opacity-50"
          >
            {excelBusy ? "Preparing…" : "Download Excel"}
          </button>
          {excelError && <span role="alert" className="text-xs text-rose-600">{excelError}</span>}
        </div>
      </header>

      {error && (
        <div className="mb-4 rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      <div role="tablist" aria-label="History view" className="mb-5 inline-flex rounded-xl bg-white p-1 shadow-[var(--shadow-card)]">
        {([["attendance", "Attendance history"], ["activity", "Daily tracker"]] as const).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={view === key}
            data-testid={`history-tab-${key}`}
            onClick={() => setView(key)}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium ${view === key ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-indigo-50/60"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "activity" && (
        <div data-testid="activity-panel">
          {activityError && <div className="mb-4 rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-700">{activityError}</div>}
          <p className="mb-3 text-xs text-slate-500">Your day, in time order: attendance, then every task, break, meeting and Team Huddle as its own row. Times are the recorded ones. A task shows the time its timer really ran (break and clock-out time taken out), so a task can overlap a meeting or huddle; the rows are not added together. This is exactly what the Excel file contains.</p>
          <div className="rounded-2xl bg-white shadow-[var(--shadow-card)] overflow-x-auto">
            <table className="w-full text-sm min-w-[760px]">
              <thead>
                <tr className="border-b border-indigo-50 bg-slate-50/60">
                  {TRACKER_COLUMNS.map((h) => (
                    <th key={h} className={`px-4 py-3 font-medium text-slate-500 ${h === "Time Taken" ? "text-right" : "text-left"}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-indigo-50">
                {trackerList && trackerList.map((r, i) => {
                  const hhmm = { hour: "2-digit", minute: "2-digit" } as const;
                  return (
                    <tr key={`${r.date}-${r.startedAt}-${i}`} data-kind={r.kind} className={`hover:bg-indigo-50/60 ${r.showDate && i > 0 ? "border-t-2 border-indigo-100" : ""}`}>
                      <td className="px-4 py-2.5 whitespace-nowrap tabular-nums font-medium text-slate-900">
                        {r.showDate ? new Date(`${r.date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }) : ""}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-slate-600">{r.startedAt ? formatTime(r.startedAt, hhmm) : <span className="text-slate-300">—</span>}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-slate-600">{r.endedAt ? formatTime(r.endedAt, hhmm) : r.startedAt ? <span className="text-xs text-slate-400">{r.open ? "in progress" : "—"}</span> : <span className="text-slate-300">—</span>}</td>
                      <td className="px-4 py-2.5 text-slate-800 [overflow-wrap:anywhere]">
                        <span className={`mr-2 rounded-full px-2 py-0.5 text-[11px] font-medium ${KIND_CHIP[r.kind]}`}>{KIND_LABEL[r.kind]}</span>
                        {r.title}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums font-medium text-slate-900">{r.seconds === null ? <span className="font-normal text-slate-300">—</span> : durationText(r.seconds)}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 [overflow-wrap:anywhere]">{r.remark || <span className="text-slate-300">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!trackerList && !activityError && <div className="skeleton m-4 h-24" aria-busy="true" />}
            {trackerList && trackerList.length === 0 && <p className="px-6 py-10 text-center text-sm text-slate-400">No attendance, tasks, meetings, Team Huddles or breaks were recorded in this range.</p>}
          </div>
        </div>
      )}

      {view === "attendance" && data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
            {[
              ["Days worked", String(data.summary.daysWorked)],
              ["Avg productive", hm(data.summary.avgProductive)],
              ["Total productive", hm(data.summary.totalProductive)],
              ["Days late", String(data.summary.daysLate)],
              [
                "Avg task score",
                data.summary.avgTaskScore === null
                  ? "—"
                  : `${data.summary.avgTaskScore}%`,
              ],
              ["Overall Performance Score", `${pctText(data.summary.weighted)} ${sampleText(data.summary.weighted)}`.trim()],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-2xl bg-white shadow-[var(--shadow-card)] px-4 py-3"
              >
                <p className="text-xs text-slate-500">{label}</p>
                <p className="text-2xl font-semibold text-slate-900 mt-1 tabular-nums">
                  {value}
                </p>
              </div>
            ))}
          </div>

          <div className="rounded-2xl bg-white shadow-[var(--shadow-card)] overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="border-b border-indigo-50 bg-slate-50/60">
                  {HISTORY_COLUMNS.map((h) => (
                    <th key={h} className={`px-4 py-3 font-medium text-slate-500 ${h === "Mins" ? "text-right" : "text-left"}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-indigo-50">
                {historyRows(data.rows.map(toDay)).map((l) => {
                  const hhmm = { hour: "2-digit", minute: "2-digit" } as const;
                  const dayLabelText = new Date(`${l.date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
                  return (
                    <tr key={l.date} className="hover:bg-indigo-50/60">
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-900">{dayLabelText}</td>
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-600">{l.startIso ? formatTime(l.startIso, hhmm) : "—"}</td>
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-600">{l.endIso ? formatTime(l.endIso, hhmm) : "—"}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {l.task ? (
                          <button onClick={() => setOpenDay(l.date)} title="See the tasks for this day" className="text-left font-medium text-indigo-700 underline-offset-2 hover:underline">{l.task}</button>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium text-slate-900">{l.mins ?? <span className="font-normal text-slate-300">—</span>}</td>
                      <td className="px-4 py-3 text-slate-600 [overflow-wrap:anywhere]">{l.remarks || <span className="text-slate-300">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {data.rows.length === 0 && (
              <p className="px-6 py-10 text-center text-sm text-slate-400">
                No days recorded in this range.
              </p>
            )}
          </div>
        </>
      )}
      {openDay && <DayTasksModal date={openDay} onClose={() => setOpenDay(null)} />}
    </div>
  );
}

// My History is for people who clock in. Admin accounts are not tracked (no attendance is recorded for them) and the menu entry was removed for Admin,
// so an Admin who opens this old address is sent to their own home. Employee, Manager and HR (and the Productivity Supervisor) are unchanged.
export default function HistoryPage() {
  const { allowed } = useRoleGate(["EMPLOYEE", "MANAGER", "HR"]);
  return allowed ? <HistoryScreen /> : null;
}
