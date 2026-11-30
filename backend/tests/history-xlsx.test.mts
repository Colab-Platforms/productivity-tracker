// "My history": exactly six columns (Date, Start Time, End Time, Task, Mins, Remarks); remarks only from recorded facts; real Excel cell types. Synthetic data.
import { buildHistorySheets, historyRows, historyRemark, taskSummary, productiveMins, HISTORY_COLUMNS, type HistoryDay } from "../../frontend/app/dashboard/history/historyXlsx.js";
import { buildReportWorkbook } from "../../frontend/app/dashboard/reports/_team/reportXlsx.js";
import { createRequire } from "node:module";
const ExcelJS = createRequire("C:/Users/hi/productivity-tracker/frontend/package.json")("exceljs");
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
const D = (date: string, o: Partial<HistoryDay> = {}): HistoryDay => ({ date, loginAt: null, logoutAt: null, productiveSeconds: 0, onLeave: false, taskDone: 0, taskTotal: 0, ...o });
const days: HistoryDay[] = [
  D("2026-11-05", { loginAt: "2026-11-05T04:30:00Z", logoutAt: "2026-11-05T13:00:00Z", productiveSeconds: 27050, taskDone: 6, taskTotal: 7, arrival: "LATE", arrivalMinutes: 10, lateReason: "Bus broke down" }),
  D("2026-11-03", { loginAt: "2026-11-03T04:10:00Z", logoutAt: "2026-11-03T12:40:00Z", productiveSeconds: 28000, taskDone: 2, taskTotal: 2, arrival: "ON_TIME" }),
  D("2026-11-04", { onLeave: true, leaveType: "CASUAL", arrival: "LEAVE" }),
  D("2026-11-06", { loginAt: "2026-11-06T05:00:00Z", logoutAt: null, productiveSeconds: 600, arrival: "HALF_DAY", arrivalMinutes: 45, autoClosed: true }),
  D("2026-11-07", { arrival: "ABSENT" }),
];
ok("exactly six columns in order", HISTORY_COLUMNS.join("|") === "Date|Start Time|End Time|Task|Mins|Remarks");
const rows = historyRows(days);
ok("oldest day first, input untouched", rows.map((r) => r.date).join() === "2026-11-03,2026-11-04,2026-11-05,2026-11-06,2026-11-07" && days[0].date === "2026-11-05");
ok("task summary text", taskSummary(days[1]) === "2/2 completed" && taskSummary(days[0]) === "6/7 completed" && taskSummary(days[2]) === "");
ok("mins = productive seconds in minutes, rounded; blank without a clock-in", productiveMins(days[0]) === 451 && productiveMins(days[1]) === 467 && productiveMins(days[2]) === null && productiveMins(days[3]) === 10);
ok("remark: on time", historyRemark(days[1]) === "On time");
ok("remark: late by minutes + the typed reason", historyRemark(days[0]) === "Late by 10 minutes · Reason: Bus broke down", historyRemark(days[0]));
ok("remark: approved leave with type", historyRemark(days[2]) === "Approved leave (Casual)", historyRemark(days[2]));
ok("remark: half day and auto-closed, nothing else", historyRemark(days[3]) === "Half day (late by 45 minutes) · Auto-closed attendance", historyRemark(days[3]));
ok("remark: absent", historyRemark(days[4]) === "Absent");
ok("remark: nothing claimed without arrival data", historyRemark(D("2026-11-08", { loginAt: "2026-11-08T04:00:00Z" })) === "");
ok("late with no typed reason does not invent one", historyRemark(D("x", { loginAt: "2026-11-08T04:00:00Z", arrival: "LATE", arrivalMinutes: 1 })) === "Late by 1 minute");

const { sheets, info } = buildHistorySheets({ from: "2026-11-01", to: "2026-11-07", days, timezone: "Asia/Kolkata", person: "Eve Employee", exportedAt: new Date("2026-11-30T08:00:00Z") });
const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await buildReportWorkbook(sheets, info));
ok("sheets: My History + Report info", wb.worksheets.map((w: { name: string }) => w.name).join() === "My History,Report info", wb.worksheets.map((w: { name: string }) => w.name));
const ws = wb.getWorksheet("My History");
ok("header row is the six columns, frozen", JSON.stringify(ws.getRow(1).values.slice(1)) === JSON.stringify([...HISTORY_COLUMNS]) && ws.views[0]?.state === "frozen", ws.getRow(1).values);
ok("one row per day", ws.rowCount === 6, ws.rowCount);
ok("date is a real date; start and end are real times (IST)", ws.getCell(2, 1).value instanceof Date && ws.getCell(2, 1).numFmt === "dd mmm yyyy" && ws.getCell(2, 2).value !== null && /h:mm/.test(ws.getCell(2, 2).numFmt));
const secs = (v: unknown) => (v instanceof Date ? Math.round((v.getTime() - Date.UTC(1899, 11, 30)) / 1000) : typeof v === "number" ? Math.round(v * 86400) : null);
ok("start 09:40 IST, end 18:10 IST on 3 Nov", secs(ws.getCell(2, 2).value) === 9 * 3600 + 40 * 60 && secs(ws.getCell(2, 3).value) === 18 * 3600 + 10 * 60, [ws.getCell(2, 2).value, ws.getCell(2, 3).value]);
ok("Task and Mins cells", ws.getCell(2, 4).value === "2/2 completed" && ws.getCell(2, 5).value === 467 && typeof ws.getCell(2, 5).value === "number");
ok("leave day: blank start, end, task and mins (never zero), remark carried", !ws.getCell(3, 2).value && !ws.getCell(3, 3).value && !ws.getCell(3, 4).value && !ws.getCell(3, 5).value && ws.getCell(3, 6).value === "Approved leave (Casual)");
ok("open day (no clock-out): end blank", !ws.getCell(5, 3).value && ws.getCell(5, 5).value === 10);
ok("remark text in the file", ws.getCell(4, 6).value === "Late by 10 minutes · Reason: Bus broke down");
const infoText = JSON.stringify(wb.getWorksheet("Report info").getSheetValues());
ok("info sheet: period, who, days listed", /2026-11-01 to 2026-11-07/.test(infoText) && /Eve Employee/.test(infoText) && /Days listed/.test(infoText));
const e = buildHistorySheets({ from: "2026-11-01", to: "2026-11-02", days: [], timezone: "Asia/Kolkata" });
const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.load(await buildReportWorkbook(e.sheets, e.info));
ok("empty range: valid file with just the header", wb2.getWorksheet("My History").rowCount === 1);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
