// "My history": (1) the six-column ATTENDANCE table rules, (2) the DAILY TRACKER (tasks, breaks, meetings, Team Huddles in one chronological list) and its Excel
// export: ONE worksheet named "My History", six columns, real Excel cell types. Synthetic data only.
import { buildHistorySheets, trackerRows, trackerName, durationText, historyRows, historyRemark, taskSummary, productiveMins, HISTORY_COLUMNS, TRACKER_COLUMNS, type HistoryDay, type ActivityItem } from "../../frontend/app/dashboard/history/historyXlsx.js";
import { buildReportWorkbook } from "../../frontend/app/dashboard/reports/_team/reportXlsx.js";
import { createRequire } from "node:module";
const ExcelJS = createRequire("C:/Users/hi/productivity-tracker/frontend/package.json")("exceljs");
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
const D = (date: string, o: Partial<HistoryDay> = {}): HistoryDay => ({ date, loginAt: null, logoutAt: null, productiveSeconds: 0, onLeave: false, taskDone: 0, taskTotal: 0, ...o });
const TZ = "Asia/Kolkata";

// ---- 1. the attendance table rules (unchanged)
const days: HistoryDay[] = [
  D("2026-11-05", { loginAt: "2026-11-05T04:30:00Z", logoutAt: "2026-11-05T13:00:00Z", productiveSeconds: 27050, taskDone: 6, taskTotal: 7, arrival: "LATE", arrivalMinutes: 10, lateReason: "Bus broke down" }),
  D("2026-11-03", { loginAt: "2026-11-03T04:10:00Z", logoutAt: "2026-11-03T12:40:00Z", productiveSeconds: 28000, taskDone: 2, taskTotal: 2, arrival: "ON_TIME" }),
  D("2026-11-04", { onLeave: true, leaveType: "CASUAL", arrival: "LEAVE" }),
  D("2026-11-06", { loginAt: "2026-11-06T05:00:00Z", logoutAt: null, productiveSeconds: 600, arrival: "HALF_DAY", arrivalMinutes: 45, autoClosed: true }),
  D("2026-11-07", { arrival: "ABSENT" }),
];
ok("attendance columns in order", HISTORY_COLUMNS.join("|") === "Date|Start Time|End Time|Task|Mins|Remarks");
const rows = historyRows(days);
ok("attendance rows: oldest first, input untouched", rows.map((r) => r.date).join() === "2026-11-03,2026-11-04,2026-11-05,2026-11-06,2026-11-07" && days[0].date === "2026-11-05");
ok("task summary text", taskSummary(days[1]) === "2/2 completed" && taskSummary(days[0]) === "6/7 completed" && taskSummary(days[2]) === "");
ok("mins rounded; blank without a clock-in", productiveMins(days[0]) === 451 && productiveMins(days[1]) === 467 && productiveMins(days[2]) === null && productiveMins(days[3]) === 10);
ok("remarks: on time / late with reason / leave / half day + auto-closed / absent", historyRemark(days[1]) === "On time" && historyRemark(days[0]) === "Late by 10 minutes · Reason: Bus broke down" && historyRemark(days[2]) === "Approved leave (Casual)" && historyRemark(days[3]) === "Half day (late by 45 minutes) · Auto-closed attendance" && historyRemark(days[4]) === "Absent");
ok("remark: nothing claimed without arrival data; no invented reason", historyRemark(D("x", { loginAt: "2026-11-08T04:00:00Z" })) === "" && historyRemark(D("x", { loginAt: "2026-11-08T04:00:00Z", arrival: "LATE", arrivalMinutes: 1 })) === "Late by 1 minute");

// ---- 2. the daily tracker
const A = (date: string, kind: ActivityItem["kind"], name: string, s: string, e: string | null, seconds: number | null, extra: Partial<ActivityItem> = {}): ActivityItem => ({ date, kind, name, startedAt: s, endedAt: e, seconds, open: e === null, ...extra });
const acts: ActivityItem[] = [
  A("2026-11-03", "TASK", "Write the report", "2026-11-03T04:45:00Z", "2026-11-03T06:00:00Z", 4500),
  A("2026-11-03", "BREAK", "Lunch break", "2026-11-03T07:30:00Z", "2026-11-03T08:00:00Z", 1800),
  A("2026-11-03", "HUDDLE", "Morning huddle", "2026-11-03T04:15:00Z", "2026-11-03T04:30:00Z", 900, { scheduledStart: "2026-11-03T04:00:00Z" }),
  A("2026-11-03", "MEETING", "Client call", "2026-11-03T06:30:00Z", "2026-11-03T06:45:00Z", 900),
  A("2026-11-03", "BREAK", "Tea break", "2026-11-03T09:00:00Z", "2026-11-03T09:10:00Z", 300, { remark: "Time corrected by Admin (recorded 10 min)" }),
  A("2026-11-05", "TASK", "=SUM(1,1) task", "2026-11-05T05:00:00Z", null, 125, { remark: "Still running" }),
  A("2026-11-05", "HUDDLE", "Never ended", "2026-11-05T09:00:00Z", null, null, { scheduledStart: "2026-11-05T08:30:00Z", remark: "Leave time not recorded, so no time is counted here" }),
  A("2026-11-08", "TASK", "Task on a day with no attendance", "2026-11-08T05:00:00Z", "2026-11-08T05:20:00Z", 1200),
];
const T = trackerRows(acts, days, TZ);
const of = (date: string) => T.filter((r) => r.date === date);
ok("the daily tracker columns in order", TRACKER_COLUMNS.join("|") === "Date|Start Time|End Time|Task Name / Activity|Time Taken|Remarks");
ok("each day starts with its attendance row, then activities in time order", of("2026-11-03").map((r) => trackerName(r)).join("|") === "Attendance|Team Huddle: Morning huddle|Task: Write the report|Meeting: Client call|Break: Lunch break|Break: Tea break", of("2026-11-03").map((r) => trackerName(r)));
ok("the date shows on the first row of each day only", T.filter((r) => r.showDate).map((r) => r.date).join() === "2026-11-03,2026-11-04,2026-11-05,2026-11-06,2026-11-08" && T.filter((r) => !r.showDate).every((r) => T.some((x) => x.showDate && x.date === r.date)));
ok("days are oldest first", T.map((r) => r.date).every((d, i, a) => i === 0 || a[i - 1] <= d));
ok("an approved-leave day gets ONE row (Leave) with no times; a day with nothing recorded gets no row", of("2026-11-04").length === 1 && of("2026-11-04")[0].title === "Leave" && of("2026-11-04")[0].startedAt === null && of("2026-11-07").length === 0);
ok("a day with activity but no attendance has just its activity rows (no made-up attendance row)", of("2026-11-08").length === 1 && of("2026-11-08")[0].kind === "TASK");
ok("attendance row: real clock-in and clock-out; no Time Taken; remark = arrival + productive time", (() => { const r = of("2026-11-03")[0]; return r.kind === "ATTENDANCE" && r.startedAt === "2026-11-03T04:10:00Z" && r.endedAt === "2026-11-03T12:40:00Z" && r.seconds === null && r.remark === "On time · Productive time 7h 46m"; })(), of("2026-11-03")[0]);
ok("a huddle's remark shows its scheduled start; a corrected break says so", of("2026-11-03").find((r) => r.title === "Morning huddle")!.remark === "Scheduled start 9:30 am" && of("2026-11-03").find((r) => r.title === "Tea break")!.remark === "Time corrected by Admin (recorded 10 min)");
ok("no meeting or huddle row exists on days without one", !of("2026-11-08").some((r) => r.kind === "MEETING" || r.kind === "HUDDLE") && !of("2026-11-04").some((r) => r.kind === "MEETING" || r.kind === "HUDDLE"));
ok("rows are never merged: 8 activities + 4 attendance/leave rows = 12", T.length === 12, T.length);
ok("durations read well", durationText(4500) === "1h 15m" && durationText(125) === "2m 05s" && durationText(45) === "45s" && durationText(null) === "" && durationText(0) === "0s");

// ---- 3. the Excel file: ONE worksheet, named My History
const { sheets, info } = buildHistorySheets({ from: "2026-11-01", to: "2026-11-08", days, activity: acts, timezone: TZ, person: "Eve Employee", exportedAt: new Date("2026-11-30T08:00:00Z") });
const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await buildReportWorkbook(sheets, info));
ok("the workbook has exactly ONE worksheet, named My History", wb.worksheets.length === 1 && wb.worksheets[0].name === "My History", wb.worksheets.map((w: { name: string }) => w.name));
const ws = wb.getWorksheet("My History");
ok("six columns in the required order, header frozen", JSON.stringify(ws.getRow(1).values.slice(1)) === JSON.stringify([...TRACKER_COLUMNS]) && ws.views[0]?.state === "frozen", ws.getRow(1).values);
ok("one row per tracker row (12) plus the header", ws.rowCount === 13, ws.rowCount);
const secs = (v: unknown) => (v instanceof Date ? Math.round((v.getTime() - Date.UTC(1899, 11, 30)) / 1000) : typeof v === "number" ? Math.round(v * 86400) : null);
const idx = (title: string) => { for (let r = 2; r <= ws.rowCount; r++) if (String(ws.getCell(r, 4).value).endsWith(title)) return r; return -1; };
ok("date is a real date cell on the first row of a day and blank on the next rows", ws.getCell(2, 1).value instanceof Date && ws.getCell(2, 1).numFmt === "dd mmm yyyy" && !ws.getCell(3, 1).value && !ws.getCell(4, 1).value, [ws.getCell(2, 1).value, ws.getCell(3, 1).value]);
ok("the attendance row: clock-in 09:40 and clock-out 18:10 IST as real times, no time taken, remark text", secs(ws.getCell(2, 2).value) === 9 * 3600 + 40 * 60 && secs(ws.getCell(2, 3).value) === 18 * 3600 + 10 * 60 && !ws.getCell(2, 5).value && /^On time/.test(String(ws.getCell(2, 6).value)), [ws.getCell(2, 2).value, ws.getCell(2, 3).value]);
ok("the huddle row: 9:45 to 10:00 IST and 15 minutes as a duration cell with seconds", (() => { const r = idx("Morning huddle"); return secs(ws.getCell(r, 2).value) === 9 * 3600 + 45 * 60 && secs(ws.getCell(r, 3).value) === 10 * 3600 && secs(ws.getCell(r, 5).value) === 900 && /\[h\]:mm:ss/.test(ws.getCell(r, 5).numFmt); })());
ok("an unfinished huddle: no end time, no time taken, remark says why", (() => { const r = idx("Never ended"); return r > 0 && !ws.getCell(r, 3).value && !ws.getCell(r, 5).value && /not recorded/.test(String(ws.getCell(r, 6).value)); })());
ok("a running task: no end time, its time so far, remark Still running", (() => { const r = idx("=SUM(1,1) task"); return r > 0 && !ws.getCell(r, 3).value && secs(ws.getCell(r, 5).value) === 125 && ws.getCell(r, 6).value === "Still running"; })());
ok("text that looks like a formula stays text", (() => { const r = idx("=SUM(1,1) task"); return typeof ws.getCell(r, 4).value === "string" && ws.getCell(r, 4).value === "Task: =SUM(1,1) task"; })());
ok("names carry the kind", [["Task: Write the report", "Write the report"], ["Break: Lunch break", "Lunch break"], ["Meeting: Client call", "Client call"], ["Team Huddle: Morning huddle", "Morning huddle"]].every(([full, short]) => String(ws.getCell(idx(short), 4).value) === full));
ok("the corrected break shows the corrected 5 minutes with its remark", (() => { const r = idx("Tea break"); return secs(ws.getCell(r, 5).value) === 300 && /corrected by Admin/.test(String(ws.getCell(r, 6).value)); })());
const empty = buildHistorySheets({ from: "2026-11-01", to: "2026-11-02", days: [], activity: [], timezone: TZ });
const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.load(await buildReportWorkbook(empty.sheets, empty.info));
ok("an empty range: still ONE worksheet with just the header", wb2.worksheets.length === 1 && wb2.getWorksheet("My History").rowCount === 1);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
