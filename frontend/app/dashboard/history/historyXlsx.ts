// "My history". Two pure sets of rules: `historyRows` (the six-column ATTENDANCE table: Date, Start Time, End Time, Task, Mins, Remarks) and `trackerRows` (the DAILY
// TRACKER below, also six columns; it is the one worksheet of the Excel export). The table and the CSV of each read the same function, so they can never disagree. Nothing is invented: a value that was not recorded stays blank (a leave day has no start time
// and no minutes, never a made-up zero), and a remark is only built from facts the server already sent (arrival class, leave, auto-close, the reason the
// person typed). Break, washroom, Team Huddle and the scores are NOT here; they stay in Reports and the detailed screens.
import { secondsOfDay, type InfoSpec, type SheetSpec, type Value } from "../reports/_team/reportXlsx";

export type HistoryDay = {
  date: string;
  loginAt: string | null;
  logoutAt: string | null;
  productiveSeconds: number;
  onLeave: boolean;
  leaveType?: string | null;
  autoClosed?: boolean;
  taskDone: number;
  taskTotal: number;
  arrival?: string | null;
  arrivalMinutes?: number | null;
  lateReason?: string | null;
};

export const HISTORY_COLUMNS = ["Date", "Start Time", "End Time", "Task", "Mins", "Remarks"] as const;

const titleCase = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "2/2 completed", "6/7 completed"; blank when the person had no tasks that day. */
export function taskSummary(d: Pick<HistoryDay, "taskDone" | "taskTotal">): string {
  return d.taskTotal > 0 ? `${d.taskDone}/${d.taskTotal} completed` : "";
}

/** Productive time in whole minutes (rounded); blank when there was no clock-in. */
export function productiveMins(d: Pick<HistoryDay, "loginAt" | "productiveSeconds">): number | null {
  return d.loginAt ? Math.round(Math.max(0, d.productiveSeconds) / 60) : null;
}

/** The remark of one day, from recorded facts only. Parts are joined with " · ". */
export function historyRemark(d: HistoryDay): string {
  const parts: string[] = [];
  const late = d.arrivalMinutes && d.arrivalMinutes > 0 ? d.arrivalMinutes : 0;
  if (d.onLeave) parts.push(d.leaveType ? `Approved leave (${titleCase(d.leaveType)})` : "Approved leave");
  switch (d.arrival) {
    case "ON_TIME": if (d.loginAt) parts.push("On time"); break;
    case "LATE": if (d.loginAt) parts.push(late ? `Late by ${plural(late, "minute")}` : "Late"); break;
    case "HALF_DAY": if (d.loginAt) parts.push(late ? `Half day (late by ${plural(late, "minute")})` : "Half day"); break;
    case "ABSENT": parts.push("Absent"); break;
    case "HALF_DAY_LEAVE": parts.push("Half-day leave"); break;
    case "HOLIDAY": parts.push("Holiday"); break;
    case "WEEK_OFF": parts.push("Week-off"); break;
    default: break; // leave / not tracked / not in yet: nothing is claimed
  }
  if ((d.arrival === "LATE" || d.arrival === "HALF_DAY") && d.lateReason && d.lateReason.trim()) parts.push(`Reason: ${d.lateReason.trim()}`);
  if (d.autoClosed) parts.push("Auto-closed attendance");
  return parts.join(" · ");
}

export type HistoryLine = { date: string; startIso: string | null; endIso: string | null; task: string; mins: number | null; remarks: string };

/** The six values of every day, oldest first. Never changes the input. */
export function historyRows(days: HistoryDay[]): HistoryLine[] {
  return [...days]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({ date: d.date, startIso: d.loginAt, endIso: d.logoutAt, task: taskSummary(d), mins: productiveMins(d), remarks: historyRemark(d) }));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// DAILY TRACKER: ONE chronological table (the screen, the CSV and the single "My History" Excel sheet all read it). Six columns:
//   Date | Start Time | End Time | Task Name / Activity | Time Taken | Remarks
// Rows: each day's ATTENDANCE row (the real clock-in and clock-out, with the arrival / leave remark), then every task stretch, break, meeting and Team Huddle
// as its own row in time order. The server (GET /tracker/activity-log) lists the activities from the existing records; nothing here is estimated, added up or
// merged. The date shows on the first row of each day only. A missing end or duration stays blank. The kind is written in front of the name.
export type ActivityItem = {
  date: string;
  kind: "TASK" | "MEETING" | "HUDDLE" | "BREAK";
  name: string;
  startedAt: string;
  endedAt: string | null;
  seconds: number | null;
  open: boolean;
  scheduledStart?: string | null;
  remark?: string | null;
};
export const TRACKER_COLUMNS = ["Date", "Start Time", "End Time", "Task Name / Activity", "Time Taken", "Remarks"] as const;
export const KIND_LABEL: Record<ActivityItem["kind"] | "ATTENDANCE", string> = { TASK: "Task", MEETING: "Meeting", HUDDLE: "Team Huddle", BREAK: "Break", ATTENDANCE: "Attendance" };

const clock = (iso: string, tz: string) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));

/** "1h 05m", "35m 10s", "45s". Blank when there is no recorded duration. */
export function durationText(seconds: number | null): string {
  if (seconds === null) return "";
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(r).padStart(2, "0")}s`;
  return `${r}s`;
}

export type TrackerRow = {
  date: string;
  showDate: boolean;
  kind: ActivityItem["kind"] | "ATTENDANCE";
  /** the readable name, without the kind (the kind is shown beside it) */
  title: string;
  startedAt: string | null;
  endedAt: string | null;
  seconds: number | null;
  open: boolean;
  remark: string;
};

/** "Team Huddle: Morning huddle" — the kind is always written so the row stays clear in a CSV, a filter or a printout. */
export const trackerName = (r: Pick<TrackerRow, "kind" | "title">) => (r.kind === "ATTENDANCE" ? r.title : `${KIND_LABEL[r.kind]}: ${r.title}`);

/**
 * The tracker rows, oldest day first. For each day: the attendance row (only when the person clocked in or was on approved leave, never a placeholder), then
 * the activities in time order. Days that have neither attendance nor activity produce nothing.
 */
export function trackerRows(items: ActivityItem[], days: HistoryDay[], tz: string): TrackerRow[] {
  const dates = new Set<string>([...items.map((i) => i.date), ...days.filter((d) => d.loginAt || d.onLeave).map((d) => d.date)]);
  const out: TrackerRow[] = [];
  for (const date of [...dates].sort()) {
    const day = days.find((d) => d.date === date);
    const acts = items.filter((i) => i.date === date).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const rows: Omit<TrackerRow, "showDate">[] = [];
    if (day && (day.loginAt || day.onLeave)) {
      const facts = [historyRemark(day), day.loginAt ? `Productive time ${durationText(Math.max(0, day.productiveSeconds))}` : ""].filter(Boolean);
      rows.push({ date, kind: "ATTENDANCE", title: day.onLeave && !day.loginAt ? "Leave" : "Attendance", startedAt: day.loginAt, endedAt: day.logoutAt, seconds: null, open: !!day.loginAt && !day.logoutAt, remark: facts.join(" · ") });
    }
    for (const a of acts) {
      const sched = a.kind === "HUDDLE" && a.scheduledStart ? `Scheduled start ${clock(a.scheduledStart, tz)}` : "";
      rows.push({ date, kind: a.kind, title: a.name, startedAt: a.startedAt, endedAt: a.endedAt, seconds: a.seconds, open: a.open, remark: [sched, a.remark ?? ""].filter(Boolean).join(" · ") });
    }
    rows.forEach((r, i) => out.push({ ...r, showDate: i === 0 }));
  }
  return out;
}

/** The ONE worksheet of the export, named "My History". Real Excel types: a date cell, time cells, a duration with seconds, text. */
export function buildTrackerSheet(rows: TrackerRow[], tz: string): SheetSpec {
  const cells: Value[][] = rows.map((r) => [r.showDate ? r.date : null, r.startedAt ? secondsOfDay(r.startedAt, tz) : null, r.endedAt ? secondsOfDay(r.endedAt, tz) : null, trackerName(r), r.seconds, r.remark]);
  return {
    name: "My History",
    cols: [
      { header: "Date", kind: "date", width: 14 },
      { header: "Start Time", kind: "time", width: 12 },
      { header: "End Time", kind: "time", width: 12, note: "Blank = still going, or never ended (nothing is invented)." },
      { header: "Task Name / Activity", width: 52, wrap: true },
      { header: "Time Taken", kind: "duration_s", width: 13, note: "Recorded time: a task = its timer (break and clock-out time taken out); a meeting or huddle = your own join to leave; a break = its own duration. Blank on the attendance row." },
      { header: "Remarks", width: 56, wrap: true },
    ],
    rows: cells,
  };
}

/** The export: ONE worksheet, no extra "Report info" sheet. */
export function buildHistorySheets(input: { from: string; to: string; days: HistoryDay[]; activity: ActivityItem[]; timezone: string; person?: string | null; exportedAt?: Date }): { sheets: SheetSpec[]; info: InfoSpec } {
  const sheets: SheetSpec[] = [buildTrackerSheet(trackerRows(input.activity, input.days, input.timezone), input.timezone)];
  const info: InfoSpec = { report: "My History", period: `${input.from} to ${input.to}`, filters: [], exportedAt: input.exportedAt ?? new Date(), exportedBy: input.person ?? null, timezone: input.timezone, infoSheet: false };
  return { sheets, info };
}
