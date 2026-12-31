// "Download Excel" on the Attendance Calendar: the five columns, the rows, the file name and the real .xlsx. Needs NO database.
//   cd backend && DATABASE_URL=dummy npx tsx tests/calendar-export.test.mts
import { createRequire } from "node:module";
import path from "node:path";
import { buildReportWorkbook } from "../../frontend/app/dashboard/reports/_team/reportXlsx.ts";
import { CALENDAR_EXPORT_COLUMNS, calendarExportFilename, calendarExportRows } from "../../frontend/app/dashboard/attendance-calendar/calendarXlsx.ts";
const req = createRequire(path.resolve(import.meta.dirname, "../../frontend/app/dashboard/reports/_team/reportXlsx.ts"));
const ExcelJS = req("exceljs");
let pass = 0, fail = 0;
const ok = (n: string, c: unknown, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };

const IST = "Asia/Kolkata";
const people = [
  { id: "u2", name: "Zoya Khan", company: "Avatar India", timezone: IST },
  { id: "u1", name: "Anil Rao", company: "Colab Platforms Limited", timezone: IST },
  { id: "u3", name: "=HYPERLINK(\"x\")", company: "Avatar India", timezone: IST },
];
// 2026-12-02 09:56:31 IST = 04:26:31Z ; 18:30:27 IST = 13:00:27Z
const rows = [
  { userId: "u2", date: "2026-12-03", firstCheckIn: "2026-12-03T04:02:00Z", lastCheckOut: "2026-12-03T13:00:00Z" },
  { userId: "u1", date: "2026-12-02", firstCheckIn: "2026-12-02T04:26:31Z", lastCheckOut: "2026-12-02T13:00:27Z" },
  { userId: "u1", date: "2026-12-01", firstCheckIn: "2026-12-01T04:10:00Z", lastCheckOut: null }, // not clocked out
  { userId: "u1", date: "2026-12-04", firstCheckIn: null, lastCheckOut: null }, // no clock-in: not listed
  { userId: "u2", date: "2026-12-05", firstCheckIn: "2026-12-05T16:30:00Z", lastCheckOut: "2026-12-05T21:00:00Z" }, // 22:00 IST in, 02:30 next day out
  { userId: "u9", date: "2026-12-02", firstCheckIn: "2026-12-02T04:00:00Z", lastCheckOut: null }, // not a listed person
  { userId: "u3", date: "2026-12-02", firstCheckIn: "2026-12-02T04:00:00Z", lastCheckOut: "2026-12-02T12:00:00Z" },
];
const out = calendarExportRows(people, rows);
ok("only days with a clock-in, only listed people (5 rows)", out.length === 5, out.length);
ok("ordered by name then date", out.map((r) => `${r[0]}|${r[3]}`).join(",") === "=HYPERLINK(\"x\")|2026-12-02,Anil Rao|2026-12-01,Anil Rao|2026-12-02,Zoya Khan|2026-12-03,Zoya Khan|2026-12-05", out.map((r) => `${r[0]}|${r[3]}`));
const a2 = out.find((r) => r[0] === "Anil Rao" && r[3] === "2026-12-02")!;
ok("clock-in 09:56:31 IST kept to the second", a2[1] === 9 * 3600 + 56 * 60 + 31, a2[1]);
ok("clock-out 18:30:27 IST", a2[2] === 18 * 3600 + 30 * 60 + 27, a2[2]);
ok("company on the row", a2[4] === "Colab Platforms Limited");
const a1 = out.find((r) => r[0] === "Anil Rao" && r[3] === "2026-12-01")!;
ok("missing clock-out says Not Clocked Out", a1[2] === "Not Clocked Out", a1[2]);
const z5 = out.find((r) => r[3] === "2026-12-05")!;
ok("night shift: next-day clock-out is labelled", typeof z5[2] === "string" && /\(next day\)$/.test(String(z5[2])) && String(z5[2]).startsWith("2:30 AM"), z5[2]);
ok("five columns in the right order", CALENDAR_EXPORT_COLUMNS.map((c) => c.header).join("|") === "Employee Name|Clock-In Time|Clock-Out Time|Date|Company");

ok("file name, one month", calendarExportFilename("2026-12-01", "2026-12-31") === "Attendance_Report_December_2026.xlsx", calendarExportFilename("2026-12-01", "2026-12-31"));
ok("file name, two months", calendarExportFilename("2026-11-20", "2026-12-05") === "Attendance_Report_2026-11-20_to_2026-12-05.xlsx");

const buf = await buildReportWorkbook([{ name: "Attendance", cols: CALENDAR_EXPORT_COLUMNS, rows: out }], { report: "Attendance Report", period: "2026-12-01 to 2026-12-31", filters: [], exportedAt: new Date(), exportedBy: null, timezone: IST, infoSheet: false });
const bytes = new Uint8Array(buf);
ok("a real .xlsx (PK header)", bytes[0] === 0x50 && bytes[1] === 0x4b);
const wb = new ExcelJS.Workbook();
await wb.xlsx.load(buf);
ok("exactly one worksheet", wb.worksheets.length === 1, wb.worksheets.map((w: any) => w.name));
const ws = wb.worksheets[0];
ok("header row = the five columns", [1, 2, 3, 4, 5].map((i) => ws.getRow(1).getCell(i).value).join("|") === "Employee Name|Clock-In Time|Clock-Out Time|Date|Company", ws.getRow(1).values);
ok("no sixth column", ws.columnCount === 5, ws.columnCount);
ok("5 data rows", ws.rowCount === 6, ws.rowCount);
const r3 = ws.getRow(3); // Anil Rao 2026-12-01
const tc = ws.getRow(4).getCell(2);
ok("time cell is a real time (09:56:31) shown as AM/PM", tc.value instanceof Date && tc.value.toISOString().slice(11, 19) === "09:56:31" && /AM\/PM/.test(tc.numFmt), [tc.value, tc.numFmt]);
ok("date cell is a real date", ws.getRow(4).getCell(4).value instanceof Date && ws.getRow(4).getCell(4).value.toISOString().slice(0, 10) === "2026-12-02");
ok("Not Clocked Out is text", r3.getCell(3).value === "Not Clocked Out", r3.getCell(3).value);
const t = ws.getRow(2).getCell(1).value;
ok("a name starting with = stays text, never a formula", typeof t === "string" && t.startsWith("="), t);
ok("header frozen", ws.views?.[0]?.state === "frozen" && ws.views[0].ySplit === 1, ws.views);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
