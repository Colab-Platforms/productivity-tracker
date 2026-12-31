import { dayOf, secondsOfDay, type Col, type Value } from "../reports/_team/reportXlsx";

// "Download Excel" on the Attendance Calendar: five columns only (Employee Name, Clock-In Time, Clock-Out Time, Date, Company).
// It is built from the SAME answer the page already shows (GET /attendance-calendar with the chosen dates and filters), so the file holds exactly
// the people and days on screen, and nothing is recalculated. One row per person per day on which the person clocked in.
// The stamps are the recorded ones, shown in the company timezone; a day with no clock-out says "Not Clocked Out" (never a made-up time).

export type ExportPerson = { id: string; name: string; company: string; timezone: string };
export type ExportRow = { userId: string; date: string; firstCheckIn: string | null; lastCheckOut: string | null };

export const CALENDAR_EXPORT_COLUMNS: Col[] = [
  { header: "Employee Name", width: 28 },
  { header: "Clock-In Time", kind: "time", width: 16 },
  { header: "Clock-Out Time", kind: "time", width: 22 },
  { header: "Date", kind: "date", width: 14 },
  { header: "Company", width: 28 },
];

const NOT_CLOCKED_OUT = "Not Clocked Out";

/** The rows of the file, ordered by employee name, then date. */
export function calendarExportRows(people: ExportPerson[], rows: ExportRow[]): Value[][] {
  const byId = new Map(people.map((p) => [p.id, p]));
  const out: { name: string; date: string; cells: Value[] }[] = [];
  for (const r of rows) {
    const p = byId.get(r.userId);
    if (!p || !r.firstCheckIn) continue; // no clock-in that day = no attendance timing to export
    let clockOut: Value = NOT_CLOCKED_OUT;
    if (r.lastCheckOut) {
      const t = secondsOfDay(r.lastCheckOut, p.timezone);
      // a night shift can clock out on the next calendar day: say so rather than show a time that looks earlier than the clock-in
      const sameDay = dayOf(r.lastCheckOut, p.timezone) === r.date;
      clockOut = sameDay || t === null ? t : `${formatTime(t)} (next day)`;
    }
    out.push({ name: p.name, date: r.date, cells: [p.name, secondsOfDay(r.firstCheckIn, p.timezone), clockOut, r.date, p.company] });
  }
  out.sort((a, b) => a.name.localeCompare(b.name) || a.date.localeCompare(b.date));
  return out.map((o) => o.cells);
}

function formatTime(seconds: number): string {
  const h24 = Math.floor(seconds / 3600) % 24;
  const m = Math.floor((seconds % 3600) / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${h24 < 12 ? "AM" : "PM"}`;
}

/** Attendance_Report_December_2026.xlsx for one month, otherwise Attendance_Report_<from>_to_<to>.xlsx. */
export function calendarExportFilename(from: string, to: string): string {
  const monthOf = (s: string) => s.slice(0, 7);
  if (monthOf(from) === monthOf(to)) {
    const name = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${from}T00:00:00Z`)).replace(" ", "_");
    return `Attendance_Report_${name}.xlsx`;
  }
  return `Attendance_Report_${from}_to_${to}.xlsx`;
}
