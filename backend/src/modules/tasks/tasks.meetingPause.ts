// A task's clock stops when its owner joins a Team Huddle or an approved live meeting, and it does NOT start again by itself afterwards: the person resumes it.
//
// No new table and no new status. The timer already works from `task_work_sessions` (one open session = the task is running). Joining a meeting CLOSES the person's open
// sessions at the exact join time and records WHY in the session's own `endReason` ("HUDDLE" or "MEETING"). That is the whole pause:
//   * only tasks that were really running have an open session, so a task that was already paused (To Do, Blocked), completed or never started is not touched;
//   * a second join finds nothing open, so it is a no-op (no duplicate pause);
//   * earlier sessions are kept, so the time already tracked is never reset;
//   * Resume opens ONE new session through the same database function the status trigger uses (`task_timer_open`), which refuses a second open session.
// Meeting time itself is stored by the meeting records (participation), never as task time, because the task clock is stopped while the person is in it.
import { prisma } from "../../lib/prisma.js";
import { emitTaskChange } from "../../lib/realtime.js";
import { timerReady } from "./tasks.timer.js";

export type PauseReason = "MEETING" | "HUDDLE";
export const PAUSE_REASONS: PauseReason[] = ["MEETING", "HUDDLE"];

/** Stop every task clock of this person that is running right now, at the instant they joined. Never throws (joining must not fail because of a timer). */
export async function pauseRunningTasks(userId: string, at: Date, reason: PauseReason): Promise<string[]> {
  try {
    if (!(await timerReady())) return [];
    const iso = at.toISOString();
    const rows = await prisma.$queryRaw<{ taskId: string }[]>`
      update task_work_sessions
         set "endedAt" = greatest((${iso}::timestamptz at time zone 'utc'), "startedAt"), "endReason" = ${reason}
       where "userId" = ${userId}::uuid and "endedAt" is null
       returning "taskId"`;
    for (const r of rows) emitTaskChange({ taskId: r.taskId, ownerId: userId, action: "status" });
    return rows.map((r) => r.taskId);
  } catch (e) {
    console.error("[tasks] could not pause the running tasks for a meeting:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** Is this person inside a Team Huddle or a running approved live meeting right now? (a task must not be resumed while they are) */
export async function inMeetingNow(userId: string): Promise<boolean> {
  try {
    const huddle = await prisma.meetingParticipation.count({ where: { userId, leftAt: null } });
    if (huddle > 0) return true;
  } catch { /* the huddle tables may not exist */ }
  try {
    const live = await prisma.trackerMeeting.count({ where: { approvalStatus: "APPROVED", startedAt: { not: null }, endedAt: null, workSession: { userId } } });
    return live > 0;
  } catch { return false; }
}

/** The person resumes a task that a meeting paused. Only the owner; only a task that really is paused for a meeting; never while still in a meeting. */
export async function resumeTask(userId: string, taskId: string) {
  if (!(await timerReady())) throw new Error("FEATURES_NOT_READY");
  const t = await prisma.dailyTask.findFirst({ where: { id: taskId, userId }, select: { id: true, platformId: true, status: true } });
  if (!t) throw new Error("NOT_FOUND");
  if (String(t.status) !== "IN_PROGRESS") throw new Error("NOT_PAUSED");
  const sess = await prisma.$queryRaw<{ endedAt: Date | null; endReason: string | null }[]>`select "endedAt", "endReason" from task_work_sessions where "taskId" = ${taskId}::uuid order by "startedAt" desc limit 1`;
  const last = sess[0];
  if (last && last.endedAt === null) return { ok: true, alreadyRunning: true }; // double click / second tab: already running
  if (!last || !PAUSE_REASONS.includes(last.endReason as PauseReason)) throw new Error("NOT_PAUSED");
  const blocked = await prisma.$queryRaw<{ blocked: boolean | null }[]>`select "blocked" from task_entry_details where "taskId" = ${taskId}::uuid`;
  if (blocked[0]?.blocked) throw new Error("NOT_PAUSED"); // a blocked task stays paused until it is unblocked
  if (await inMeetingNow(userId)) throw new Error("STILL_IN_MEETING");
  await prisma.$executeRaw`select task_timer_open(${taskId}::uuid, ${userId}::uuid, ${t.platformId}::uuid)`;
  emitTaskChange({ taskId, ownerId: userId, action: "status" });
  return { ok: true, alreadyRunning: false };
}
