// ---------------------------------------------------------------------------
// ATTENDANCE CALENDAR: classify a day by the first check-in time.
// Pure rules, no database. Times are read as the wall clock in the COMPANY's timezone, to the minute (the same precision the existing late rule
// uses: 9:45:40 is "9:45"). This is a view for the calendar only; payroll/Reports keep their own late (grace) and half-day (hours) rules.
// ---------------------------------------------------------------------------

/** One place for the two limits. A per-team override would need a schema change, so these are defaults in code for now. */
// Shift 9:30, a 15 minute buffer (on time until 9:45), late until 10:15, a HALF DAY after 10:15. (2026-11-28 the half-day limit was 10:00; 2026-12-01 the owner put it back
// to 10:15 and made it count in the attendance engine, payroll included, from LATE_HALF_DAY_FROM on.)
export const ARRIVAL_RULES = { presentUntil: "09:45", lateUntil: "10:15" } as const;

/** The late clock-in half-day rule counts in the attendance engine (payroll, Attendance report, Work efficiency) from this day on. Earlier days are never re-judged by it, so past
 *  months and salary slips read as they did. (A calendar day in the company time zone, YYYY-MM-DD.) */
export const LATE_HALF_DAY_FROM = "2026-12-01";

const clock12 = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
/** "Half Day – Late clock-in after 10:15 AM" */
export const lateHalfDayLabel = (rules: { lateUntil: string } = ARRIVAL_RULES) => `Half Day – Late clock-in after ${clock12(rules.lateUntil)}`;
/** The same, with the actual clock-in: "Half Day – Late clock-in after 10:15 AM (clocked in at 10:42 AM)" */
export function lateHalfDayRemark(at: Date, timezone: string, rules: { lateUntil: string } = ARRIVAL_RULES): string {
  const m = localMinuteOfDay(at, timezone);
  return `${lateHalfDayLabel(rules)} (clocked in at ${clock12(`${Math.floor(m / 60)}:${m % 60}`)})`;
}

export type ArrivalRules = { presentUntil: string; lateUntil: string };
export type ArrivalStatus = "PRESENT" | "LATE" | "HALF_DAY";

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** Minutes since local midnight in `timezone`. */
export function localMinuteOfDay(at: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return (get("hour") % 24) * 60 + get("minute");
}

/** A first clock-in after the half-day limit (to the minute: 10:15 is still Late, 10:16 is a Half Day). */
export function isLateClockInHalfDay(at: Date, timezone: string, rules: ArrivalRules = ARRIVAL_RULES): boolean {
  return localMinuteOfDay(at, timezone) > toMinutes(rules.lateUntil);
}

/** at or before presentUntil = Present; after it and at or before lateUntil = Late; after lateUntil = Half Day. */
export function classifyArrival(at: Date, timezone: string, rules: ArrivalRules = ARRIVAL_RULES): ArrivalStatus {
  const m = localMinuteOfDay(at, timezone);
  if (m <= toMinutes(rules.presentUntil)) return "PRESENT";
  if (m <= toMinutes(rules.lateUntil)) return "LATE";
  return "HALF_DAY";
}

/** A late arrival by the owner's rule: the first check-in is after the Present limit (Late, or Half Day when later). Needs no shift: it is the same company-wide rule the calendar uses. */
export function isLateArrival(at: Date, timezone: string, rules: ArrivalRules = ARRIVAL_RULES): boolean {
  return classifyArrival(at, timezone, rules) !== "PRESENT";
}

/** Whole minutes after the Present limit (0 when on time). Shown as the late-arrival indicator. */
export function minutesAfterLimit(at: Date, timezone: string, rules: ArrivalRules = ARRIVAL_RULES): number {
  return Math.max(0, localMinuteOfDay(at, timezone) - toMinutes(rules.presentUntil));
}

export type CalendarStatus = ArrivalStatus | "ABSENT" | "LEAVE" | "HALF_DAY_LEAVE" | "HOLIDAY" | "WEEK_OFF" | "NOT_TRACKED" | "NOT_CLOCKED_IN";

/**
 * The calendar's status for one day, in this order of priority:
 *  1. Approved leave (a full day is "Leave"; half a day is "Half-day leave", shown apart)
 *  2. Company holiday
 *  3. Scheduled week-off
 *  4. A check-in: classified by the first check-in time (Present / Late / Half day)
 *  5. Absent: a finished scheduled working day on which the company was tracking and there is neither a check-in nor approved leave
 *  6. Not tracked: nobody in the company used the tracker that day
 * Leave, holiday and week-off come from the existing attendance engine (which reads approved leave, the company holiday calendar and the
 * person's shift), so they win even if the person happened to clock in; the worked time is still shown. Nobody is "Absent" while the day is
 * still in progress: today with no check-in is "Not clocked in yet". Returns null for days that show nothing (future, before joining).
 */
export function calendarStatus(input: { engineStatus: string; loginAt: Date | null; isToday: boolean; timezone: string; halfDayLeave?: boolean; rules?: ArrivalRules }): CalendarStatus | null {
  const { engineStatus, loginAt, isToday, timezone, rules } = input;
  if (engineStatus === "LEAVE" || engineStatus === "HOLIDAY" || engineStatus === "WEEK_OFF") return engineStatus;
  if (engineStatus === "FUTURE" || engineStatus === "NOT_EMPLOYED") return loginAt ? classifyArrival(loginAt, timezone, rules ?? ARRIVAL_RULES) : null;
  if (input.halfDayLeave) return "HALF_DAY_LEAVE";
  if (loginAt) return classifyArrival(loginAt, timezone, rules ?? ARRIVAL_RULES);
  switch (engineStatus) {
    case "NOT_TRACKED":
      return engineStatus;
    default: // ABSENT, or the engine's hours-based verdicts for a day with no check-in
      return isToday ? "NOT_CLOCKED_IN" : "ABSENT";
  }
}

// ---------------------------------------------------------------------------
// THE LATE STREAK: 3 late WORKING days in a row make the 3rd one a half day, and the count then starts again from zero (owner's rule, 2026-11-28).
// Only LATE days count. An on-time day, a half-day arrival or an absence BREAKS the run. Days that are not working days for this person (approved leave,
// half-day leave, holiday, week-off, "not tracked", today before a check-in) are skipped: they neither count nor break it. This is part of the arrival VIEW only
// (calendar and the attendance report's Late Remark); payroll and Reports keep their own rules.
// ---------------------------------------------------------------------------
export const LATE_STREAK = 3;
export const STREAK_LOOKBACK_DAYS = 31; // earlier days read so a run that began before the window still counts

const SKIPPED = new Set<string>(["LEAVE", "HALF_DAY_LEAVE", "HOLIDAY", "WEEK_OFF", "NOT_TRACKED", "NOT_CLOCKED_IN"]);

/** For ONE person: the dates whose LATE is turned into a half day because it is the 3rd (6th, 9th...) late working day in a row. */
export function lateStreakHalfDays(series: { date: string; code: string | null }[], length = LATE_STREAK): Set<string> {
  const out = new Set<string>();
  let run = 0;
  for (const d of [...series].sort((a, b) => a.date.localeCompare(b.date))) {
    if (d.code === null || SKIPPED.has(d.code)) continue;
    if (d.code === "LATE") {
      run++;
      if (run >= length) {
        out.add(d.date);
        run = 0;
      }
    } else run = 0;
  }
  return out;
}
