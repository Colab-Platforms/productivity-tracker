// "My history": six columns only: Date, Start Time, End Time, Task, Mins, Remarks. ONE pure function (`historyRows`) decides every cell, and the table, the CSV
// and the Excel file all read it, so they can never disagree. Nothing is invented: a value that was not recorded stays blank (a leave day has no start time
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

export function buildHistorySheets(input: { from: string; to: string; days: HistoryDay[]; timezone: string; person?: string | null; exportedAt?: Date }): { sheets: SheetSpec[]; info: InfoSpec } {
  const tz = input.timezone;
  const lines = historyRows(input.days);
  const rows: Value[][] = lines.map((l) => [l.date, secondsOfDay(l.startIso, tz), secondsOfDay(l.endIso, tz), l.task, l.mins, l.remarks]);
  const sheets: SheetSpec[] = [
    {
      name: "My History",
      cols: [
        { header: "Date", kind: "date", width: 14 },
        { header: "Start Time", kind: "time", width: 12 },
        { header: "End Time", kind: "time", width: 12 },
        { header: "Task", width: 18 },
        { header: "Mins", kind: "int", width: 9, note: "Productive time in minutes. Blank = no clock-in that day." },
        { header: "Remarks", width: 56, wrap: true },
      ],
      rows,
    },
  ];
  const info: InfoSpec = {
    report: "My history",
    period: `${input.from} to ${input.to}`,
    filters: [["Columns", "Date, Start Time, End Time, Task, Mins, Remarks"]],
    exportedAt: input.exportedAt ?? new Date(),
    exportedBy: input.person ?? null,
    timezone: tz,
    totals: [["Days listed", rows.length]],
  };
  return { sheets, info };
}
