// MY DETAILED ACTIVITY (read-only, own data only): the person's tasks (from the automatic task timer), meetings, Team Huddles and breaks for a date range, each
// as its own row in time order. Nothing is written or recalculated; it reads the existing attendance, break, task-timer, meeting and huddle records.
import { prisma } from "../../lib/prisma.js";
import { parseIsoDay } from "../../lib/dates.js";
import { getContext } from "./tracker.service.js";
import { huddlesBetween } from "../meetings/participation.service.js";
import { deletionsReady } from "../tasks/tasks.deleted.js";
import { taskIntervalsFor, timerReady, timersFor } from "../tasks/tasks.timer.js";
import { buildActivity, type HuddleInput } from "./activityLog.logic.js";

const MAX_DAYS = 93;
const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function getActivityLog(userId: string, fromStr: string, toStr: string) {
  const ctx = await getContext(userId);
  const from = parseIsoDay(fromStr);
  const to = parseIsoDay(toStr);
  if (to.getTime() < from.getTime()) throw new Error("BAD_RANGE");
  if ((to.getTime() - from.getTime()) / DAY_MS + 1 > MAX_DAYS) throw new Error("RANGE_TOO_LONG");
  const now = new Date();

  const sessions = await prisma.workSession.findMany({
    where: { userId, date: { gte: new Date(from.getTime() - DAY_MS), lte: new Date(to.getTime() + DAY_MS) } },
    include: {
      breaks: { orderBy: { startedAt: "asc" } },
      // a meeting that never ran (an unanswered or declined invite) was never work
      meetings: { where: { approvalStatus: "APPROVED", startedAt: { not: null } }, orderBy: { startedAt: "asc" } },
    },
  });

  // Team Huddles: the person's own recorded join and leave, read straight from the participation records (not through a work session, so a huddle is
  // never missed because of when the session started or ended). The day filter in the rules keeps only the requested days.
  const huddles: HuddleInput[] = (await huddlesBetween(userId, new Date(from.getTime() - DAY_MS), new Date(to.getTime() + 2 * DAY_MS))).map((h) => ({ id: h.id, title: h.title, startsAt: h.startsAt, joinedAt: h.joinedAt, leftAt: h.leftAt }));

  // Tasks: every task that has a timer session near the range, with the stretches it was really running (break and clock-out time already out).
  let tasks: { taskId: string; title: string; intervals: [number, number][]; runningNow: boolean; assigned: boolean }[] = [];
  if (await timerReady()) {
    const ids = (await prisma.$queryRaw<{ id: string }[]>`select distinct "taskId"::text as id from task_work_sessions where "userId" = ${userId}::uuid and "startedAt" >= ${new Date(from.getTime() - 2 * DAY_MS)} and "startedAt" < ${new Date(to.getTime() + 2 * DAY_MS)}`).map((r) => r.id);
    if (ids.length > 0) {
      const rows = await prisma.dailyTask.findMany({
        where: { id: { in: ids }, userId, carryCount: { gte: 0 }, ...((await deletionsReady()) ? { deletion: { is: null } } : {}) },
        select: { id: true, userId: true, title: true, status: true, completedAt: true, assignedById: true },
      });
      const [intervals, timers] = await Promise.all([taskIntervalsFor(rows, now), timersFor(rows, now)]);
      tasks = rows.map((r) => ({ taskId: r.id, title: r.title, intervals: intervals.get(r.id) ?? [], runningNow: timers.get(r.id)?.running ?? false, assigned: r.assignedById !== null }));
    }
  }

  // Tasks worked on (In Progress or Completed) that have NO timer record at all: older tasks and tasks finished without ever being In Progress. They are listed
  // once by name (no start, no time taken: nothing is invented). A task that has a timer record is never listed twice.
  let untimedTasks: { taskId: string; title: string; date: string; status: string; completedAt: Date | null; assigned: boolean }[] = [];
  {
    const candidates = await prisma.dailyTask.findMany({
      where: {
        userId, carryCount: { gte: 0 }, status: { in: ["IN_PROGRESS", "COMPLETED"] }, approvalStatus: { not: "REJECTED" },
        ...((await deletionsReady()) ? { deletion: { is: null } } : {}),
        OR: [{ date: { gte: from, lte: to } }, { completedAt: { gte: new Date(from.getTime() - DAY_MS), lt: new Date(to.getTime() + 2 * DAY_MS) } }],
      },
      select: { id: true, title: true, date: true, status: true, completedAt: true, assignedById: true },
    });
    if (candidates.length > 0) {
      const timedIds = (await timerReady())
        ? new Set((await prisma.$queryRaw<{ id: string }[]>`select distinct "taskId"::text as id from task_work_sessions where "taskId" = any(${candidates.map((c) => c.id)}::uuid[])`).map((r) => r.id))
        : new Set<string>();
      untimedTasks = candidates.filter((c) => !timedIds.has(c.id)).map((c) => ({ taskId: c.id, title: c.title, date: iso(c.date), status: String(c.status), completedAt: c.completedAt, assigned: c.assignedById !== null }));
    }
  }

  const items = buildActivity({
    tasks,
    untimedTasks,
    breaks: sessions.flatMap((s) => s.breaks.map((b) => ({ id: b.id, breakType: String(b.breakType), reason: b.reason, startedAt: b.startedAt, endedAt: b.endedAt, correctedDurationSeconds: b.correctedDurationSeconds, durationSeconds: b.durationSeconds }))),
    meetings: sessions.flatMap((s) => s.meetings.filter((m) => m.startedAt).map((m) => ({ id: m.id, title: m.title?.trim() || "Meeting", startedAt: m.startedAt as Date, endedAt: m.endedAt }))),
    huddles,
    now, tz: ctx.timezone, from: iso(from), to: iso(to),
  });
  return { range: { from: iso(from), to: iso(to) }, timezone: ctx.timezone, serverNow: now.toISOString(), items };
}
