// "Detailed activity" of a person's day: every task run, meeting, Team Huddle and break as its OWN row, in time order. Pure rules (no database), so they are
// tested on their own. Nothing is estimated or merged: a row exists only when a start was recorded, a missing end stays missing (the row is "open"), and the
// time taken is the recorded one (break = the break's own duration after any Admin correction; huddle = join to leave; task = the timer's running time with
// break and clock-out time already taken out). Rows never replace productive-time maths: they only list what is already recorded.
import { classOfRow, breakRowSeconds } from "./activityClass.js";

export type ActivityKind = "TASK" | "MEETING" | "HUDDLE" | "BREAK";
export type ActivityItem = {
  date: string; // company-time day of the start, YYYY-MM-DD
  kind: ActivityKind;
  name: string;
  startedAt: string;
  endedAt: string | null; // null = still going / never ended (nothing is invented)
  seconds: number | null; // null for a meeting or huddle that never ended
  open: boolean;
  scheduledStart?: string | null; // a huddle: when it was scheduled to start (the employee's join time is startedAt)
  /** a fact about THIS row, never a guess: still running, not ended, corrected by an Admin (with the recorded time), an unscheduled discussion */
  remark?: string | null;
};

export type TaskInput = { taskId: string; title: string; intervals: [number, number][]; runningNow: boolean };
export type BreakInput = { id: string; breakType: string; reason: string | null; startedAt: Date; endedAt: Date | null; correctedDurationSeconds?: number | null; durationSeconds?: number | null };
export type MeetingInput = { id: string; title: string; startedAt: Date; endedAt: Date | null };
export type HuddleInput = { id: string; title: string; startsAt: Date; joinedAt: Date; leftAt: Date | null };

const BREAK_NAME: Record<string, string> = { TEA: "Tea break", LUNCH: "Lunch break", PERSONAL: "Personal break", WASHROOM: "Washroom", OTHER: "Break" };
const ORDER: Record<ActivityKind, number> = { TASK: 0, MEETING: 1, HUDDLE: 2, BREAK: 3 };

export function dayKey(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

export function breakName(b: { breakType: string; reason: string | null }): string {
  const t = String(b.breakType);
  if (t === "OTHER" && b.reason && b.reason.trim()) return b.reason.trim(); // "Discussion: <remark>" or "Away between clock-out and clock-in"
  return BREAK_NAME[t] ?? "Break";
}

export function buildActivity(input: { tasks: TaskInput[]; breaks: BreakInput[]; meetings: MeetingInput[]; huddles: HuddleInput[]; now: Date; tz: string; from: string; to: string }): ActivityItem[] {
  const now = input.now.getTime();
  const out: ActivityItem[] = [];
  const add = (it: ActivityItem) => { if (it.date >= input.from && it.date <= input.to) out.push(it); };

  for (const t of input.tasks) {
    t.intervals.forEach(([a, b], i) => {
      const last = i === t.intervals.length - 1;
      const open = t.runningNow && last && b >= now - 1000;
      add({ date: dayKey(a, input.tz), kind: "TASK", name: t.title, startedAt: new Date(a).toISOString(), endedAt: open ? null : new Date(b).toISOString(), seconds: Math.max(0, Math.floor((b - a) / 1000)), open, remark: open ? "Still running" : null });
    });
  }
  for (const b of input.breaks) {
    const secs = breakRowSeconds({ startedAt: b.startedAt, endedAt: b.endedAt, correctedDurationSeconds: b.correctedDurationSeconds ?? null }, input.now);
    // a discussion (the "Meeting / Team Huddle" menu item) is productive time, not a break: it is listed as a meeting
    const kind: ActivityKind = classOfRow({ breakType: b.breakType, reason: b.reason }) === "PRODUCTIVE" ? "MEETING" : "BREAK";
    const recordedMin = b.endedAt ? Math.floor((b.durationSeconds ?? Math.floor((b.endedAt.getTime() - b.startedAt.getTime()) / 1000)) / 60) : 0;
    const remark = !b.endedAt ? (kind === "MEETING" ? "Not ended yet" : "Break not ended yet") : b.correctedDurationSeconds != null ? `Time corrected by Admin (recorded ${recordedMin} min)` : kind === "MEETING" ? "Unscheduled discussion" : null;
    add({ date: dayKey(b.startedAt.getTime(), input.tz), kind, name: breakName(b), startedAt: b.startedAt.toISOString(), endedAt: b.endedAt ? b.endedAt.toISOString() : null, seconds: secs, open: !b.endedAt, remark });
  }
  for (const m of input.meetings) {
    const secs = m.endedAt ? Math.max(0, Math.floor((m.endedAt.getTime() - m.startedAt.getTime()) / 1000)) : null;
    add({ date: dayKey(m.startedAt.getTime(), input.tz), kind: "MEETING", name: m.title, startedAt: m.startedAt.toISOString(), endedAt: m.endedAt ? m.endedAt.toISOString() : null, seconds: secs, open: !m.endedAt, remark: m.endedAt ? null : "Not ended yet" });
  }
  for (const h of input.huddles) {
    const secs = h.leftAt ? Math.max(0, Math.floor((h.leftAt.getTime() - h.joinedAt.getTime()) / 1000)) : null;
    add({ date: dayKey(h.joinedAt.getTime(), input.tz), kind: "HUDDLE", name: h.title, startedAt: h.joinedAt.toISOString(), endedAt: h.leftAt ? h.leftAt.toISOString() : null, seconds: secs, open: !h.leftAt, scheduledStart: h.startsAt.toISOString(), remark: h.leftAt ? null : "Leave time not recorded, so no time is counted here" });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.startedAt.localeCompare(b.startedAt) || ORDER[a.kind] - ORDER[b.kind] || a.name.localeCompare(b.name));
}
