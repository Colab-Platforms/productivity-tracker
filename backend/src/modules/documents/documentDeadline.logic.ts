// The joining-document deadline: a new employee uploads their documents within DEADLINE_DAYS of the joining date. Pure rules, no database.
export const DEADLINE_DAYS = 15;
// Only recent joiners are chased. Imported older employees (who never had document rows) are never alerted by this.
export const WINDOW_DAYS = 60;

const dayNumber = (iso: string) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const isoOf = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);

export const deadlineOf = (joinedOn: string): string => isoOf(dayNumber(joinedOn) + DEADLINE_DAYS);
/** Whole days left to the deadline (0 = due today, negative = overdue by that many days). */
export const daysLeft = (today: string, deadline: string): number => dayNumber(deadline) - dayNumber(today);
/** Is this person's joining date recent enough for the deadline to apply? */
export const applies = (joinedOn: string | null | undefined, today: string): boolean =>
  !!joinedOn && dayNumber(today) - dayNumber(joinedOn) <= WINDOW_DAYS;

export type Stage = { key: string; kind: "DUE" | "OVERDUE"; staff: boolean };
/**
 * Which alert is due now. The latest step reached wins, so a missed day (server down) is never skipped over, and each step is sent once:
 * 5 days left, 1 day left, due today, then overdue (staff are told the first time, the employee again every 7 days).
 */
export function stageFor(left: number): Stage | null {
  if (left < 0) {
    const week = Math.floor((-left - 1) / 7);
    return { key: `overdue-w${week}`, kind: "OVERDUE", staff: week === 0 };
  }
  if (left === 0) return { key: "due-0", kind: "DUE", staff: false };
  if (left <= 1) return { key: "due-1", kind: "DUE", staff: false };
  if (left <= 5) return { key: "due-5", kind: "DUE", staff: false };
  return null;
}

export function message(left: number, missing: number, deadline: string): { title: string; body: string } {
  const docs = `${missing} joining document${missing === 1 ? "" : "s"}`;
  if (left < 0) return { title: "Joining documents overdue", body: `You were asked to upload ${docs} by ${deadline}, ${-left} day${-left === 1 ? "" : "s"} ago. Please upload them now in My Profile > My Documents.` };
  if (left === 0) return { title: "Joining documents due today", body: `${docs} must be uploaded today (${deadline}). Open My Profile > My Documents.` };
  return { title: "Joining documents due soon", body: `${docs} still to upload. ${left} day${left === 1 ? "" : "s"} left (by ${deadline}). Open My Profile > My Documents.` };
}
