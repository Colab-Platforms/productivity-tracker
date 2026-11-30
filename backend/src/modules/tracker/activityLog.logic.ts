// "My History" daily tracker: every task, break, meeting and Team Huddle as its OWN row, in time order. Pure rules (no database), tested on their own.
// Nothing is estimated or merged. A row exists only for something that really happened:
//   TASK    a stretch the automatic timer really ran (break and clock-out time already taken out). A task that has NO timer record at all (older tasks, tasks
//           finished without ever being In Progress) still appears ONCE by name, with no start and no time taken, and says so; its end is the time it was marked
//           completed, a recorded timestamp.
//   BREAK   a break row, its own start and end; the duration is the break's own (after any Admin correction).
//   MEETING an approved live meeting that started, or an unscheduled discussion.
//   HUDDLE  the person's own join to leave. Never the scheduled times.
// A record that cannot be trusted is FLAGGED instead of exported with a misleading duration: it ended before it started, or a meeting or huddle was left on a
// different day (or after more than 12 hours): the real timestamps are kept in the message, no end time and no duration are shown.
import { classOfRow, breakRowSeconds } from "./activityClass.js";

export type ActivityKind = "TASK" | "MEETING" | "HUDDLE" | "BREAK";
export type ActivityItem = {
  date: string; // company-time day the row belongs to, YYYY-MM-DD
  kind: ActivityKind;
  name: string;
  startedAt: string | null; // null only for a task that has no timer record
  endedAt: string | null; // null = still going, never ended, or flagged
  sortAt: string; // what the row is ordered by (its start; for an untimed task its completion or its day)
  seconds: number | null; // null for anything that never ended, was flagged, or was never timed
  open: boolean;
  scheduledStart?: string | null; // a huddle: when it was scheduled to start (the join time is startedAt)
  /** a fact about THIS row, never a guess */
  remark?: string | null;
  /** set when the record cannot be trusted: the row carries no end time and no duration, and the message says exactly why */
  check?: string | null;
};

export type TaskInput = { taskId: string; title: string; intervals: [number, number][]; runningNow: boolean; assigned?: boolean };
export type UntimedTaskInput = { taskId: string; title: string; date: string; status: string; completedAt: Date | null; assigned?: boolean };
export type BreakInput = { id: string; breakType: string; reason: string | null; startedAt: Date; endedAt: Date | null; correctedDurationSeconds?: number | null; durationSeconds?: number | null };
export type MeetingInput = { id: string; title: string; startedAt: Date; endedAt: Date | null };
export type HuddleInput = { id: string; title: string; startsAt: Date; joinedAt: Date; leftAt: Date | null };

const BREAK_NAME: Record<string, string> = { TEA: "Tea break", LUNCH: "Lunch break", PERSONAL: "Personal break", WASHROOM: "Washroom", OTHER: "Break" };
const ORDER: Record<ActivityKind, number> = { TASK: 0, MEETING: 1, HUDDLE: 2, BREAK: 3 };
const TWELVE_HOURS = 12 * 3600_000;

export function dayKey(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
const stamp = (ms: number, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(ms)).replace(/\b(am|pm)\b/i, (m) => m.toLowerCase());

export function breakName(b: { breakType: string; reason: string | null }): string {
  const t = String(b.breakType);
  if (t === "OTHER" && b.reason && b.reason.trim()) return b.reason.trim(); // "Discussion: <remark>" or "Away between clock-out and clock-in"
  return BREAK_NAME[t] ?? "Break";
}

/** Why a start and end cannot both be right, or null. Only real timestamps are quoted; nothing is repaired. */
export function checkRange(kind: ActivityKind, startMs: number, endMs: number, tz: string): string | null {
  if (endMs < startMs) return `It ended (${stamp(endMs, tz)}) before it started (${stamp(startMs, tz)}).`;
  if ((kind === "HUDDLE" || kind === "MEETING") && (dayKey(endMs, tz) !== dayKey(startMs, tz) || endMs - startMs > TWELVE_HOURS)) {
    return `Joined ${stamp(startMs, tz)} but the leave was recorded ${stamp(endMs, tz)}, on a different day or after more than 12 hours. This looks like it was never ended on the day.`;
  }
  return null;
}

export function buildActivity(input: { tasks: TaskInput[]; untimedTasks?: UntimedTaskInput[]; breaks: BreakInput[]; meetings: MeetingInput[]; huddles: HuddleInput[]; now: Date; tz: string; from: string; to: string }): ActivityItem[] {
  const now = input.now.getTime();
  const out: ActivityItem[] = [];
  const seen = new Set<string>(); // never the same record twice (same row, or an identical start, end and name)
  const add = (it: ActivityItem, id?: string) => {
    if (it.date < input.from || it.date > input.to) return;
    const sig = `${it.kind}|${it.name}|${it.startedAt}|${it.endedAt}|${it.check ?? ""}`;
    if ((id && seen.has(`id:${id}`)) || seen.has(sig)) return;
    if (id) seen.add(`id:${id}`);
    seen.add(sig);
    out.push(it);
  };
  /** the start / end / seconds of a row that really started, after the trust check; also notes a task or break that ran past midnight */
  const timed = (kind: ActivityKind, startMs: number, endMs: number | null, secondsIfEnded: number | null) => {
    if (endMs === null) return { endedAt: null as string | null, seconds: secondsIfEnded, check: null as string | null, note: null as string | null };
    const check = checkRange(kind, startMs, endMs, input.tz);
    if (check) return { endedAt: null, seconds: null, check, note: null };
    const next = (kind === "TASK" || kind === "BREAK") && dayKey(endMs, input.tz) !== dayKey(startMs, input.tz) ? `Ended on ${stamp(endMs, input.tz)}` : null;
    return { endedAt: new Date(endMs).toISOString(), seconds: secondsIfEnded, check: null, note: next };
  };

  for (const t of input.tasks) {
    t.intervals.forEach(([a, b], i) => {
      const last = i === t.intervals.length - 1;
      const open = t.runningNow && last && b >= now - 1000;
      const r = open ? { endedAt: null, seconds: Math.max(0, Math.floor((b - a) / 1000)), check: null, note: null } : timed("TASK", a, b, Math.max(0, Math.floor((b - a) / 1000)));
      const remark = [open ? "Still running" : "", t.assigned ? "Assigned by your manager" : "", r.note ?? ""].filter(Boolean).join(" · ");
      add({ date: dayKey(a, input.tz), kind: "TASK", name: t.title, startedAt: new Date(a).toISOString(), endedAt: r.endedAt, sortAt: new Date(a).toISOString(), seconds: r.seconds, open, remark: remark || null, check: r.check });
    });
  }
  for (const u of input.untimedTasks ?? []) {
    const done = u.status === "COMPLETED" && u.completedAt ? u.completedAt.getTime() : null;
    const date = done !== null ? dayKey(done, input.tz) : u.date;
    const remark = ["No timer record for this task, so no start time or time taken", done !== null ? "End time is when it was marked completed" : u.status === "IN_PROGRESS" ? "Not completed" : "", u.assigned ? "Assigned by your manager" : ""].filter(Boolean).join(" · ");
    add({ date, kind: "TASK", name: u.title, startedAt: null, endedAt: done !== null ? new Date(done).toISOString() : null, sortAt: done !== null ? new Date(done).toISOString() : `${u.date}T23:59:59.999Z`, seconds: null, open: false, remark }, `untimed:${u.taskId}`);
  }
  for (const b of input.breaks) {
    const startMs = b.startedAt.getTime();
    const secs = breakRowSeconds({ startedAt: b.startedAt, endedAt: b.endedAt, correctedDurationSeconds: b.correctedDurationSeconds ?? null }, input.now);
    // a discussion (the "Meeting / Team Huddle" menu item) is productive time, not a break: it is listed as a meeting
    const kind: ActivityKind = classOfRow({ breakType: b.breakType, reason: b.reason }) === "PRODUCTIVE" ? "MEETING" : "BREAK";
    const r = timed(kind, startMs, b.endedAt ? b.endedAt.getTime() : null, secs);
    const recordedMin = b.endedAt ? Math.floor((b.durationSeconds ?? Math.floor((b.endedAt.getTime() - startMs) / 1000)) / 60) : 0;
    const remark = [!b.endedAt ? (kind === "MEETING" ? "Not ended yet" : "Break not ended yet") : b.correctedDurationSeconds != null ? `Time corrected by Admin (recorded ${recordedMin} min)` : kind === "MEETING" ? "Unscheduled discussion" : "", r.note ?? ""].filter(Boolean).join(" · ");
    add({ date: dayKey(startMs, input.tz), kind, name: breakName(b), startedAt: b.startedAt.toISOString(), endedAt: r.endedAt, sortAt: b.startedAt.toISOString(), seconds: r.seconds, open: !b.endedAt, remark: remark || null, check: r.check }, `break:${b.id}`);
  }
  for (const m of input.meetings) {
    const startMs = m.startedAt.getTime();
    const r = timed("MEETING", startMs, m.endedAt ? m.endedAt.getTime() : null, m.endedAt ? Math.max(0, Math.floor((m.endedAt.getTime() - startMs) / 1000)) : null);
    add({ date: dayKey(startMs, input.tz), kind: "MEETING", name: m.title, startedAt: m.startedAt.toISOString(), endedAt: r.endedAt, sortAt: m.startedAt.toISOString(), seconds: r.seconds, open: !m.endedAt, remark: m.endedAt ? null : "Not ended yet", check: r.check }, `meeting:${m.id}`);
  }
  for (const h of input.huddles) {
    const startMs = h.joinedAt.getTime();
    const r = timed("HUDDLE", startMs, h.leftAt ? h.leftAt.getTime() : null, h.leftAt ? Math.max(0, Math.floor((h.leftAt.getTime() - startMs) / 1000)) : null);
    add({ date: dayKey(startMs, input.tz), kind: "HUDDLE", name: h.title, startedAt: h.joinedAt.toISOString(), endedAt: r.endedAt, sortAt: h.joinedAt.toISOString(), seconds: r.seconds, open: !h.leftAt, scheduledStart: h.startsAt.toISOString(), remark: h.leftAt ? null : "Leave time not recorded, so no time is counted here", check: r.check }, `huddle:${h.id}`);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.sortAt.localeCompare(b.sortAt) || ORDER[a.kind] - ORDER[b.kind] || a.name.localeCompare(b.name));
}
