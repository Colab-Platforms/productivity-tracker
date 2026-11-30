// "My History" daily tracker: tasks, breaks, meetings and Team Huddles as their own rows, NO attendance row, flagged rows for untrustworthy records, and the Excel
// export: ONE worksheet named "My History", six columns, real Excel cell types. Also the server rules (buildActivity). Synthetic data only.
import { buildHistorySheets, trackerRows, trackerName, durationText, TRACKER_COLUMNS, type ActivityItem } from "../../frontend/app/dashboard/history/historyXlsx.js";
import { buildActivity, checkRange, dayKey } from "../src/modules/tracker/activityLog.logic.js";
import { buildReportWorkbook } from "../../frontend/app/dashboard/reports/_team/reportXlsx.js";
import { createRequire } from "node:module";
const ExcelJS = createRequire("C:/Users/hi/productivity-tracker/frontend/package.json")("exceljs");
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
const TZ = "Asia/Kolkata";
const d = (iso: string) => new Date(iso);

// ---- 1. the server rules
const items = buildActivity({
  now: d("2026-11-03T12:00:00Z"), tz: TZ, from: "2026-11-02", to: "2026-11-04",
  tasks: [{ taskId: "t1", title: "Write the report", intervals: [[d("2026-11-03T04:45:00Z").getTime(), d("2026-11-03T05:30:00Z").getTime()], [d("2026-11-03T06:00:00Z").getTime(), d("2026-11-03T07:00:00Z").getTime()]], runningNow: false }],
  untimedTasks: [
    { taskId: "u1", title: "Finished with no timer", date: "2026-11-03", status: "COMPLETED", completedAt: d("2026-11-03T10:00:00Z") },
    { taskId: "u2", title: "Still open, no timer", date: "2026-11-03", status: "IN_PROGRESS", completedAt: null, assigned: true },
  ],
  breaks: [
    { id: "b1", breakType: "LUNCH", reason: null, startedAt: d("2026-11-03T05:30:00Z"), endedAt: d("2026-11-03T06:00:00Z") },
    { id: "b1dup", breakType: "LUNCH", reason: null, startedAt: d("2026-11-03T05:30:00Z"), endedAt: d("2026-11-03T06:00:00Z") }, // an exact duplicate record
    { id: "b2", breakType: "TEA", reason: null, startedAt: d("2026-11-03T08:00:00Z"), endedAt: d("2026-11-03T08:10:00Z"), correctedDurationSeconds: 300, durationSeconds: 600 },
  ],
  meetings: [{ id: "m1", title: "Client call", startedAt: d("2026-11-03T07:30:00Z"), endedAt: d("2026-11-03T07:45:00Z") }],
  huddles: [
    { id: "h1", title: "Morning huddle", startsAt: d("2026-11-03T04:00:00Z"), joinedAt: d("2026-11-03T04:15:00Z"), leftAt: d("2026-11-03T04:30:00Z") },
    // the real case: joined 5:57 pm, the leave was only pressed the NEXT day at 1:30 pm (19h 33m) - real stamps, but not a real participation
    { id: "h2", title: "Evening huddle", startsAt: d("2026-11-02T12:00:00Z"), joinedAt: d("2026-11-02T12:27:00Z"), leftAt: d("2026-11-03T08:00:00Z") },
    { id: "h3", title: "Backwards huddle", startsAt: d("2026-11-03T09:00:00Z"), joinedAt: d("2026-11-03T09:00:00Z"), leftAt: d("2026-11-03T08:00:00Z") },
  ],
});
const by = (n: string) => items.find((i) => i.name === n)!;
ok("no attendance row exists, ever", !items.some((i) => (i.kind as string) === "ATTENDANCE" || /attendance/i.test(i.name)));
ok("the duplicate break record shows once", items.filter((i) => i.name === "Lunch break").length === 1);
ok("both stretches of the timed task are listed, each with its own times and duration", items.filter((i) => i.name === "Write the report").map((i) => i.seconds).join() === "2700,3600");
ok("an untimed task appears by name with no start and no time taken; its end is the completed time", by("Finished with no timer").startedAt === null && by("Finished with no timer").seconds === null && by("Finished with no timer").endedAt === "2026-11-03T10:00:00.000Z" && /No timer record/.test(by("Finished with no timer").remark ?? ""));
ok("an untimed open task: no end, says not completed and assigned", by("Still open, no timer").endedAt === null && /Not completed/.test(by("Still open, no timer").remark ?? "") && /Assigned/.test(by("Still open, no timer").remark ?? ""));
ok("a corrected break shows the corrected time and says so", by("Tea break").seconds === 300 && /corrected by Admin \(recorded 10 min\)/.test(by("Tea break").remark ?? ""));
ok("a normal huddle: its own join to leave, 15 minutes, not flagged", by("Morning huddle").seconds === 900 && !by("Morning huddle").check);
ok("the overnight huddle is FLAGGED: no end, no time, the real stamps in the message", (() => { const h = by("Evening huddle"); return h.check !== null && h.check !== undefined && h.endedAt === null && h.seconds === null && /Joined 2 Nov 2026/.test(h.check) && /3 Nov 2026/.test(h.check); })(), by("Evening huddle"));
ok("a huddle that ended before it started is flagged, not given a negative or invented duration", by("Backwards huddle").check !== null && by("Backwards huddle").seconds === null && by("Backwards huddle").endedAt === null, by("Backwards huddle"));
ok("rows are ordered by date, then by actual start", items.every((it, i) => i === 0 || items[i - 1].date < it.date || (items[i - 1].date === it.date && items[i - 1].sortAt <= it.sortAt)), items.map((i) => [i.date, i.sortAt.slice(11, 16)]));
ok("each row belongs to its own company-time day (the overnight huddle to the day it was joined)", by("Evening huddle").date === "2026-11-02" && by("Morning huddle").date === "2026-11-03");
ok("range rules: a leave after midnight is flagged for a huddle but a night task past midnight is only noted", checkRange("HUDDLE", d("2026-11-03T17:00:00Z").getTime(), d("2026-11-03T20:00:00Z").getTime(), TZ) !== null && checkRange("TASK", d("2026-11-03T17:00:00Z").getTime(), d("2026-11-03T20:00:00Z").getTime(), TZ) === null && dayKey(d("2026-11-03T20:00:00Z").getTime(), TZ) === "2026-11-04");
ok("a day with no meeting and no huddle simply has no such rows (nothing invented)", !items.some((i) => i.date === "2026-11-04"));
const nm = buildActivity({ now: d("2026-11-03T12:00:00Z"), tz: TZ, from: "2026-11-03", to: "2026-11-03", tasks: [], breaks: [], meetings: [], huddles: [] });
ok("nothing recorded gives no rows at all", nm.length === 0);

// ---- 2. the page / file rules (what the screen, the CSV and the Excel file all use)
const act: ActivityItem[] = items as ActivityItem[];
const T = trackerRows(act, TZ);
ok("the six columns in order", TRACKER_COLUMNS.join("|") === "Date|Start Time|End Time|Task Name / Activity|Time Taken|Remarks");
ok("the date shows on the first row of each day only", T.filter((r) => r.showDate).map((r) => r.date).join() === "2026-11-02,2026-11-03");
ok("the kind is written in front of the name", trackerName(T.find((r) => r.title === "Client call")!) === "Meeting: Client call" && trackerName(T.find((r) => r.title === "Lunch break")!) === "Break: Lunch break");
ok("a flagged row shows CHECK NEEDED in Remarks, with no end and no time taken", (() => { const r = T.find((x) => x.title === "Evening huddle")!; return r.flagged && r.endedAt === null && r.seconds === null && /^CHECK NEEDED: Joined 2 Nov 2026/.test(r.remark) && /No time is counted here/.test(r.remark); })(), T.find((x) => x.title === "Evening huddle"));
ok("a huddle's remark shows its scheduled start", /Scheduled start 9:30 am/.test(T.find((r) => r.title === "Morning huddle")!.remark));
ok("durations read well", durationText(4500) === "1h 15m" && durationText(125) === "2m 05s" && durationText(45) === "45s" && durationText(null) === "" && durationText(0) === "0s");

// ---- 3. the Excel file: ONE worksheet, named My History
const { sheets, info } = buildHistorySheets({ from: "2026-11-02", to: "2026-11-04", activity: act, timezone: TZ, person: "Eve Employee", exportedAt: new Date("2026-11-30T08:00:00Z") });
const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await buildReportWorkbook(sheets, info));
ok("exactly ONE worksheet, named My History", wb.worksheets.length === 1 && wb.worksheets[0].name === "My History", wb.worksheets.map((w: { name: string }) => w.name));
const ws = wb.getWorksheet("My History");
ok("six columns in the required order, header frozen", JSON.stringify(ws.getRow(1).values.slice(1)) === JSON.stringify([...TRACKER_COLUMNS]) && ws.views[0]?.state === "frozen", ws.getRow(1).values);
ok("one row per activity plus the header", ws.rowCount === T.length + 1, [ws.rowCount, T.length]);
const secs = (v: unknown) => (v instanceof Date ? Math.round((v.getTime() - Date.UTC(1899, 11, 30)) / 1000) : typeof v === "number" ? Math.round(v * 86400) : null);
const idx = (name: string) => { for (let r = 2; r <= ws.rowCount; r++) if (String(ws.getCell(r, 4).value).endsWith(name)) return r; return -1; };
ok("the date is a real date cell on the first row of a day (2 Nov and 3 Nov), blank on the later rows of 3 Nov", ws.getCell(2, 1).value instanceof Date && ws.getCell(3, 1).value instanceof Date && !ws.getCell(4, 1).value && !ws.getCell(5, 1).value);
ok("the task row: real start and end times and a duration cell with seconds", (() => { const r = idx("Write the report"); return secs(ws.getCell(r, 2).value) === 10 * 3600 + 15 * 60 && secs(ws.getCell(r, 3).value) === 11 * 3600 && secs(ws.getCell(r, 5).value) === 2700 && /\[h\]:mm:ss/.test(ws.getCell(r, 5).numFmt); })());
ok("an untimed task: name present, start and time taken blank, end = completion", (() => { const r = idx("Finished with no timer"); return r > 0 && !ws.getCell(r, 2).value && !ws.getCell(r, 5).value && secs(ws.getCell(r, 3).value) === 15 * 3600 + 30 * 60; })());
ok("the overnight huddle in the file: start present, END BLANK, TIME TAKEN BLANK, remark explains", (() => { const r = idx("Evening huddle"); return r > 0 && !!ws.getCell(r, 2).value && !ws.getCell(r, 3).value && !ws.getCell(r, 5).value && /CHECK NEEDED/.test(String(ws.getCell(r, 6).value)); })());
ok("no cell anywhere holds a negative or 19:33 style misleading duration", (() => { for (let r = 2; r <= ws.rowCount; r++) { const v = secs(ws.getCell(r, 5).value); if (v !== null && (v < 0 || v > 12 * 3600)) return false; } return true; })());
ok("no row is called Attendance", (() => { for (let r = 2; r <= ws.rowCount; r++) if (/attendance/i.test(String(ws.getCell(r, 4).value))) return false; return true; })());
const empty = buildHistorySheets({ from: "2026-11-01", to: "2026-11-02", activity: [], timezone: TZ });
const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.load(await buildReportWorkbook(empty.sheets, empty.info));
ok("an empty range: still ONE worksheet with just the header", wb2.worksheets.length === 1 && wb2.getWorksheet("My History").rowCount === 1);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
