import { prisma } from "../../lib/prisma.js";
import { leftStatuses } from "../../lib/userStatus.js";
import { narrowIds } from "../hr-filters/hrFilters.service.js";
import type { HrFilters } from "../hr-filters/hrFilters.logic.js";
import { parseIsoDay, platformToday } from "../../lib/dates.js";
import { auditNote } from "../../lib/auditContext.js";
import { accessFor, deciderIdsForCompany, groupAdminIds, scopeWhere, type Access } from "../../lib/companyAccess.js";
import { notifyUsers } from "../../lib/notify.js";
import { assertCanHoldStep, claimStep, gateForHr, rowsForManager, startStep, stepViews } from "../approvals/managerStep.js";
import { getPinnedCompany } from "../../lib/deployment.js";
import { actorOf, approverChoices, decorate, flowReady, holdReady, hrIdsFor, myProjects, recordEvent, resolveApprover, validProjectIds } from "./leaveFlow.js";
import { finalGate, isOpenStatus } from "./leaveFlow.logic.js";
import { linkedManagerIdsOf } from "../../lib/reportingLinks.js";
import { needsManualMapping } from "../admin/hierarchy.logic.js";
import { activeTasks } from "../tasks/tasks.deleted.js";

// ---------------------------------------------------------------------------
// LEAVE REQUESTS
//
// Employee asks -> HR/Admin of the SAME company approves or rejects. Exception by design: an owner (OWNER_CODES) who is HR/Admin
// handles every company's requests (a deployment pinned to one company switches that off).
// A request on its own changes nothing in reports. Only when it is approved do
// we write one leave_days row per working day, and from then on Reports and
// the live dashboard treat those days as leave (not absence).
// "Leave taken" is counted from leave_days, so days HR marked by hand count too.
// ---------------------------------------------------------------------------

export const REQUEST_TYPES = ["CASUAL", "SICK", "EARNED", "UNPAID"] as const;
const DECIDERS = ["HR", "ADMIN"];
const MAX_SPAN_DAYS = 60;
const MAX_DAYS_BACK = 30;
const DAY_MS = 86_400_000;

// "Open" = waiting or on hold. ON_HOLD is a legal value only after migration 20261121100000_leave_on_hold (Postgres refuses it even in a read filter
// before that), so it is asked for only once the migration is there. Until then every query behaves exactly as it did.
async function openIn(): Promise<("PENDING" | "ON_HOLD")[]> {
  return (await holdReady()) ? ["PENDING", "ON_HOLD"] : ["PENDING"];
}

async function who(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      platform: { select: { timezone: true } },
      shift: { select: { workingDays: true } },
      teamMemberships: {
        where: { isActive: true },
        take: 1,
        include: { team: { select: { shift: { select: { workingDays: true } } } } },
      },
    },
  });
  if (!user) throw new Error("USER_NOT_FOUND");
  const shift = user.teamMemberships[0]?.team.shift ?? user.shift;
  return {
    id: user.id,
    role: String(user.role),
    platformId: user.platformId,
    timezone: user.platform.timezone,
    workingDays: shift?.workingDays?.length ? shift.workingDays : [1, 2, 3, 4, 5, 6],
  };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const isoWeekday = (d: Date) => d.getUTCDay() || 7; // Mon=1 ... Sun=7

// The days in [from,to] the person is expected to work: their shift's working
// days, minus the company's holidays.
async function workingDates(platformId: string, workingDays: number[], from: Date, to: Date) {
  const holidays = await prisma.holiday.findMany({
    where: { platformId, date: { gte: from, lte: to }, dayType: { in: ["PUBLIC_HOLIDAY", "WEEKLY_OFF"] } }, // an OPTIONAL holiday is a normal working day (same rule as attendance and reports)
    select: { date: true },
  });
  const off = new Set(holidays.map((h) => iso(h.date)));
  const out: Date[] = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
    const d = new Date(t);
    if (workingDays.includes(isoWeekday(d)) && !off.has(iso(d))) out.push(d);
  }
  return out;
}

function parseYear(value: unknown, timezone: string) {
  if (value === undefined || value === "") return platformToday(timezone).getUTCFullYear();
  const y = Number(value);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new Error("BAD_YEAR");
  return y;
}

type Taken = Record<string, number> & { total: number };
function emptyTaken(): Taken {
  return { CASUAL: 0, SICK: 0, EARNED: 0, UNPAID: 0, PLANNED: 0, COMP_OFF: 0, OTHER: 0, total: 0 };
}

// Leave per person for a calendar year, by type. Half days count 0.5.
// month: 1-12 limits the count to that calendar month; without it the whole year is counted.
function parseMonth(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : null;
}

async function leaveDayRows(platformId: string | string[] | undefined, from: Date, to: Date, userIds?: string[]) {
  return prisma.leaveDay.findMany({
    where: {
      ...(platformId ? { platformId: Array.isArray(platformId) ? { in: platformId } : platformId } : {}),
      date: { gte: from, lte: to },
      ...(userIds ? { userId: { in: userIds } } : {}),
    },
    select: { userId: true, date: true, leaveType: true, isHalfDay: true },
  });
}

function addDay(t: Taken, r: { leaveType: unknown; isHalfDay: boolean }) {
  const n = r.isHalfDay ? 0.5 : 1;
  t[String(r.leaveType)] = (t[String(r.leaveType)] ?? 0) + n;
  t.total += n;
}

async function takenByUser(platformId: string | string[] | undefined, year: number, userIds?: string[], month: number | null = null) {
  const from = new Date(Date.UTC(year, month ? month - 1 : 0, 1));
  const to = month ? new Date(Date.UTC(year, month, 0)) : new Date(Date.UTC(year, 11, 31));
  const rows = await leaveDayRows(platformId, from, to, userIds);
  const map = new Map<string, Taken>();
  for (const r of rows) {
    const t = map.get(r.userId) ?? emptyTaken();
    addDay(t, r);
    map.set(r.userId, t);
  }
  return map;
}

// The same count worked out for each calendar month separately (index 0 = January ... 11 = December). The months add up to the year.
async function takenByMonth(platformId: string | string[] | undefined, year: number, userId: string) {
  const rows = await leaveDayRows(platformId, new Date(Date.UTC(year, 0, 1)), new Date(Date.UTC(year, 11, 31)), [userId]);
  const months = Array.from({ length: 12 }, () => emptyTaken());
  for (const r of rows) addDay(months[r.date.getUTCMonth()], r);
  return months.map((taken, i) => ({ month: i + 1, taken }));
}

const personSelect = { id: true, firstName: true, lastName: true, employeeCode: true, designation: true } as const;
const deciderSelect = { select: { firstName: true, lastName: true } } as const;

function requestView(r: {
  id: string;
  fromDate: Date;
  toDate: Date;
  leaveType: unknown;
  isHalfDay: boolean;
  isFirstHalf: boolean;
  dayCount: number;
  reason: string;
  status: unknown;
  decidedAt: Date | null;
  decisionNote: string | null;
  createdAt: Date;
  decidedBy?: { firstName: string; lastName: string } | null;
}) {
  return {
    id: r.id,
    from: iso(r.fromDate),
    to: iso(r.toDate),
    leaveType: String(r.leaveType),
    isHalfDay: r.isHalfDay,
    isFirstHalf: r.isFirstHalf,
    dayCount: r.dayCount,
    reason: r.reason,
    status: String(r.status),
    decidedAt: r.decidedAt,
    decisionNote: r.decisionNote,
    decidedBy: r.decidedBy ? `${r.decidedBy.firstName} ${r.decidedBy.lastName}`.trim() : null,
    createdAt: r.createdAt,
  };
}

// Who is told about a new request: HR/Admin of the person's company, plus owners who are HR/Admin (they decide every company's
// requests). Never the requester. A pinned deployment drops the owners from other companies.
const deciderIdsFor = (platformId: string, exceptUserId: string) => deciderIdsForCompany(platformId, exceptUserId);

type DayWriter = Pick<typeof prisma, "leaveDay">;
// One leave_days row per working day, linked to the request. Reports and the attendance engine read these rows.
async function writeLeaveDays(
  tx: DayWriter,
  r: { id: string; platformId: string; userId: string; leaveType: unknown; isHalfDay: boolean; isFirstHalf: boolean; reason: string },
  dates: Date[],
  markedById: string
) {
  for (const date of dates) {
    const data = {
      leaveType: r.leaveType as never,
      isHalfDay: r.isHalfDay,
      isFirstHalf: r.isFirstHalf,
      note: r.reason,
      markedById,
      leaveRequestId: r.id,
    };
    await tx.leaveDay.upsert({
      where: { userId_date: { userId: r.userId, date } },
      update: data,
      create: { platformId: r.platformId, userId: r.userId, date, ...data },
    });
  }
}

const dayLabel = (r: { fromDate: Date; toDate: Date }) => (iso(r.fromDate) === iso(r.toDate) ? iso(r.fromDate) : `${iso(r.fromDate)} to ${iso(r.toDate)}`);

// --- employee ----------------------------------------------------------------

export async function requestLeave(
  userId: string,
  body: { from?: string; to?: string; leaveType?: string; isHalfDay?: boolean; isFirstHalf?: boolean; reason?: string; projectIds?: unknown; approverId?: unknown }
) {
  const me = await who(userId);

  const from = parseIsoDay(body.from);
  const to = body.to ? parseIsoDay(body.to) : from;
  if (to.getTime() < from.getTime()) throw new Error("BAD_RANGE");
  if ((to.getTime() - from.getTime()) / DAY_MS + 1 > MAX_SPAN_DAYS) throw new Error("RANGE_TOO_LONG");
  const today = platformToday(me.timezone);
  if (from.getTime() < today.getTime() - MAX_DAYS_BACK * DAY_MS) throw new Error("TOO_OLD");

  const leaveType = REQUEST_TYPES.find((t) => t === body.leaveType);
  if (!leaveType) throw new Error("BAD_TYPE");

  const reason = String(body.reason ?? "").trim();
  if (reason.length < 3) throw new Error("REASON_REQUIRED");
  if (reason.length > 500) throw new Error("REASON_TOO_LONG");

  const isHalfDay = body.isHalfDay === true;
  if (isHalfDay && from.getTime() !== to.getTime()) throw new Error("HALF_DAY_ONE_DAY");

  const dates = await workingDates(me.platformId, me.workingDays, from, to);
  if (dates.length === 0) throw new Error("NO_WORKING_DAYS");

  const [clash, pending] = await Promise.all([
    prisma.leaveDay.count({ where: { userId, date: { gte: from, lte: to } } }),
    prisma.leaveRequest.count({
      where: { userId, status: { in: [...(await openIn()), "APPROVED"] }, fromDate: { lte: to }, toDate: { gte: from } },
    }),
  ]);
  if (clash > 0 || pending > 0) throw new Error("LEAVE_OVERLAP");

  // The organization's approval flow (first-level approver, projects, history) once its tables exist; before that, the previous behaviour.
  if (await flowReady()) return requestLeaveFlow(me, { from, to, leaveType, reason, isHalfDay, isFirstHalf: body.isFirstHalf !== false, dates }, body);

  const created = await prisma.leaveRequest.create({
    data: {
      platformId: me.platformId,
      userId,
      fromDate: from,
      toDate: to,
      leaveType,
      isHalfDay,
      isFirstHalf: body.isFirstHalf !== false,
      dayCount: isHalfDay ? 0.5 : dates.length,
      reason,
    },
    include: { decidedBy: deciderSelect },
  });

  // Tell the people who decide. A notification problem must never fail the request.
  try {
    const person = await prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, employeeCode: true } });
    const name = `${person?.firstName ?? ""} ${person?.lastName ?? ""}`.trim() || "An employee";
    // The manager answers first; HR is told when the manager approves. No manager (or an HR/Admin boss): straight to HR.
    const approvers = await startStep("LEAVE", created.id, { id: userId, platformId: me.platformId }).catch((e) => { console.error("[leave] manager step not created:", e); return [] as string[]; });
    const what = `${name} (${person?.employeeCode ?? "no ID"}) asked for ${isHalfDay ? "a half day" : `${created.dayCount} day(s)`} of ${leaveType.toLowerCase()} leave, ${dayLabel(created)}. Reason: ${reason}`;
    await notifyUsers({
      platformId: me.platformId,
      userIds: approvers.length ? approvers : await deciderIdsFor(me.platformId, userId),
      type: "LEAVE_REQUESTED",
      title: approvers.length ? `Leave request for your approval: ${name}` : `Leave request: ${name}`,
      body: what,
      link: "/dashboard/leave",
      data: { requestId: created.id },
    });
  } catch (e) {
    console.error("[leave] could not notify deciders:", e);
  }
  return requestView(created);
}

type NewLeave = { from: Date; to: Date; leaveType: (typeof REQUEST_TYPES)[number]; reason: string; isHalfDay: boolean; isFirstHalf: boolean; dates: Date[] };

async function requestLeaveFlow(me: { id: string; role: string; platformId: string }, v: NewLeave, body: { projectIds?: unknown; approverId?: unknown }) {
  const projectIds = await validProjectIds(me.id, body.projectIds);
  const actor = await actorOf(me.id);
  const approverId = await resolveApprover({ id: me.id, role: me.role, platformId: me.platformId }, body.approverId);
  const isAdmin = me.role === "ADMIN";
  const dayCount = v.isHalfDay ? 0.5 : v.dates.length;
  // An employee's ADDITIONAL reporting managers (Manager or Admin only) may answer too, beside the tagged approver; the first answer wins.
  const extraIds = me.role === "EMPLOYEE" ? ((await linkedManagerIdsOf([me.id])).get(me.id) ?? []) : [];
  const extras = extraIds.length ? await prisma.user.findMany({ where: { id: { in: extraIds }, status: "ACTIVE", role: { in: ["MANAGER", "ADMIN"] } }, select: { id: true } }) : [];
  const approverIds = [...new Set([...(approverId ? [approverId] : []), ...extras.map((x) => x.id)])].filter((id) => id !== me.id);

  const created = await prisma.$transaction(async (tx) => {
    const r = await tx.leaveRequest.create({
      data: {
        platformId: me.platformId,
        userId: me.id,
        fromDate: v.from,
        toDate: v.to,
        leaveType: v.leaveType,
        isHalfDay: v.isHalfDay,
        isFirstHalf: v.isFirstHalf,
        dayCount,
        reason: v.reason,
        // An Admin is an owner: their own leave needs nobody's approval and is approved on the spot.
        ...(isAdmin ? { status: "APPROVED" as const, decidedById: me.id, decidedAt: new Date(), decisionNote: "Approved automatically (Admin)" } : {}),
      },
      include: { decidedBy: deciderSelect },
    });
    if (projectIds.length) await tx.leaveRequestProject.createMany({ data: projectIds.map((teamId) => ({ platformId: me.platformId, requestId: r.id, teamId })) });
    await recordEvent(tx, { platformId: me.platformId, requestId: r.id, actor, step: "REQUEST", action: "SUBMITTED" });
    if (isAdmin) {
      await writeLeaveDays(tx, r, v.dates, me.id);
      await recordEvent(tx, { platformId: me.platformId, requestId: r.id, actor, step: "ADMIN", action: "AUTO_APPROVED", comment: "Admin leave is approved automatically" });
    } else if (approverIds.length) {
      await tx.requestApproval.create({ data: { platformId: me.platformId, kind: "LEAVE", requestId: r.id, approverIds } });
    }
    return r;
  });

  // Tell the right people. A notification problem must never fail the request.
  try {
    if (!isAdmin) {
      const what = `${actor.name} asked for ${v.isHalfDay ? "a half day" : `${created.dayCount} day(s)`} of ${v.leaveType.toLowerCase()} leave, ${dayLabel(created)}. Reason: ${v.reason}`;
      const common = { platformId: me.platformId, type: "LEAVE_REQUESTED", link: "/dashboard/leave", data: { requestId: created.id } };
      if (approverIds.length) {
        await notifyUsers({ ...common, userIds: approverIds, title: `Leave request for your approval: ${actor.name}`, body: what, dedupeKey: `leave-first:${created.id}` });
        // HR sees it at once (only an HR person's own request has no HR step)
        if (me.role !== "HR") await notifyUsers({ ...common, userIds: await hrIdsFor(me.platformId, me.id), title: `New leave request: ${actor.name}`, body: `${what} It is waiting for the first approver; HR decides after.`, dedupeKey: `leave-hr-seen:${created.id}` });
      } else {
        // nobody mapped: straight to HR/Admin as before
        await notifyUsers({ ...common, userIds: await deciderIdsFor(me.platformId, me.id), title: `Leave request: ${actor.name}`, body: what, dedupeKey: `leave-direct:${created.id}` });
      }
    }
  } catch (e) {
    console.error("[leave] could not notify:", e);
  }
  return { ...requestView(created), ...(await decorate([created])).get(created.id) };
}

/**
 * The dashboard overview, by role. Everything is counted from the same rows and the same status the Leave page shows.
 *  - HR / Admin: requests whose turn it is, requests still with their first approver, the Admin's own queue, the manager-wise distribution of
 *    people, and the people who still have no valid reporting line (to configure by hand).
 *  - Manager: requests and tasks waiting for them.
 *  - Employee: their own pending leave and the approval state of today's tasks.
 */
export async function pendingTaskApprovalsFor(userId: string): Promise<number | null> {
  try {
    const { listForApproval } = await import("../tasks/tasks.service.js"); // loaded here: tasks.service and this module already know each other
    // An Employee who may approve (a supervisor with the approve permission) sees only the tasks tagged to them, as in their Daily Tasks tab.
    const q = await listForApproval(userId, undefined, undefined, { taggedOnly: true });
    return q.proposals.length;
  } catch (e) {
    if (e instanceof Error && e.message === "NOT_ALLOWED") return null; // this role has no approval queue: no number, no tile
    console.error("[overview] could not count task approvals:", e instanceof Error ? e.message : e);
    return null;
  }
}

export async function overview(userId: string) {
  const me = await who(userId);
  const out: Record<string, unknown> = { role: me.role };
  const pendingOf = async (where: Record<string, unknown>) => {
    const rows = await prisma.leaveRequest.findMany({ where: { status: { in: await openIn() }, ...where }, select: { id: true, userId: true, status: true }, take: 1000 });
    const dec = await decorate(rows);
    return rows.map((r) => dec.get(r.id)!.stage);
  };
  if (me.role === "HR" || me.role === "ADMIN") {
    const access = await accessFor(userId);
    const stages = await pendingOf({ ...scopeWhere(access) });
    out.awaitingHr = stages.filter((x) => x === "PENDING_HR").length;
    out.onHold = stages.filter((x) => x === "ON_HOLD").length;
    out.awaitingFirstLevel = stages.filter((x) => x === "PENDING_MANAGER" || x === "PENDING_ADMIN").length;
    out.awaitingManager = stages.filter((x) => x === "PENDING_MANAGER").length;
    out.awaitingAdmin = stages.filter((x) => x === "PENDING_ADMIN").length;
    const people = await prisma.user.findMany({
      where: { ...scopeWhere(access), status: { in: ["ACTIVE", "INVITED"] } },
      select: { id: true, firstName: true, lastName: true, employeeCode: true, role: true, status: true, reportsTo: { select: { id: true, role: true, status: true } } },
    });
    const managers = people.filter((p) => String(p.role) === "MANAGER");
    out.managers = managers
      .map((m) => ({ id: m.id, name: `${m.firstName} ${m.lastName}`.trim(), employeeCode: m.employeeCode, employees: people.filter((p) => String(p.role) === "EMPLOYEE" && p.reportsTo?.id === m.id).length }))
      .sort((a, b) => b.employees - a.employees);
    const groupIds = new Set(await groupAdminIds());
    const unmapped = people.filter((p) => needsManualMapping({ role: String(p.role), status: String(p.status) }, p.reportsTo ? { role: String(p.reportsTo.role), status: String(p.reportsTo.status), groupAdmin: groupIds.has(p.reportsTo.id) } : null));
    out.unmapped = { count: unmapped.length, people: unmapped.slice(0, 25).map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), employeeCode: p.employeeCode, role: String(p.role) })) };
  }
  if (me.role === "MANAGER" || me.role === "ADMIN") {
    const rows = await rowsForManager("LEAVE", userId);
    out.awaitingMyLeaveApproval = rows.filter((r) => r.status === "PENDING").length;
  }
  if (me.role === "MANAGER") {
    const reports = await prisma.user.findMany({ where: { reportsToId: userId, status: { in: ["ACTIVE", "INVITED"] } }, select: { id: true } });
    out.teamSize = reports.length;
  }
  // Task approvals waiting for THIS person: the number of rows the Needs approval tab lists (same function, same permission rule, any task date).
  // It used to count every pending task of the person's direct reports, including tasks tagged to somebody else, so the card said 8 while the
  // list (which shows only what this person can decide) said 0.
  out.pendingTaskApprovals = await pendingTaskApprovalsFor(userId);
  if (me.role !== "ADMIN") {
    const own = await prisma.leaveRequest.findMany({ where: { userId, status: { in: await openIn() } }, select: { id: true, userId: true, status: true } });
    const dec = await decorate(own);
    out.myPendingLeave = own.map((r) => ({ id: r.id, stage: dec.get(r.id)!.stage, label: dec.get(r.id)!.stageLabel }));
    const today = platformToday(me.timezone);
    const tasks = await prisma.dailyTask.groupBy({ by: ["approvalStatus"], where: { userId, date: today, status: { not: "CANCELLED" }, ...(await activeTasks()) }, _count: { _all: true } });
    out.myTasksToday = Object.fromEntries(tasks.map((t) => [String(t.approvalStatus), t._count._all]));
  }
  return out;
}

/** "Total days": how many working days a request would cover (weekly offs and company holidays are not counted), the same count approval uses. */
export async function previewDays(userId: string, fromParam: unknown, toParam: unknown, halfParam: unknown) {
  const me = await who(userId);
  const from = parseIsoDay(fromParam);
  const to = toParam ? parseIsoDay(toParam) : from;
  if (to.getTime() < from.getTime()) throw new Error("BAD_RANGE");
  if ((to.getTime() - from.getTime()) / DAY_MS + 1 > MAX_SPAN_DAYS) throw new Error("RANGE_TOO_LONG");
  const dates = await workingDates(me.platformId, me.workingDays, from, to);
  const half = String(halfParam) === "true" && from.getTime() === to.getTime();
  return { days: half && dates.length > 0 ? 0.5 : dates.length };
}

/** What the leave form needs: who can be tagged (and who is preselected) and the person's own projects. */
export async function formOptions(userId: string) {
  const me = await who(userId);
  const [choices, projects, ready] = await Promise.all([approverChoices({ id: me.id, role: me.role, platformId: me.platformId }), myProjects(userId), flowReady()]);
  return { ready, ...choices, projects };
}

/** Who is away (approved leave) in the person's company, so absences are visible for planning. Names, dates and type only, never the reason. */
export async function awayList(userId: string, fromParam?: unknown, toParam?: unknown) {
  const me = await who(userId);
  const today = platformToday(me.timezone);
  const from = fromParam ? parseIsoDay(fromParam) : today;
  const to = toParam ? parseIsoDay(toParam) : new Date(today.getTime() + 30 * DAY_MS);
  if (to.getTime() < from.getTime() || (to.getTime() - from.getTime()) / DAY_MS > 93) throw new Error("BAD_RANGE");
  const rows = await prisma.leaveDay.findMany({
    where: { platformId: me.platformId, date: { gte: from, lte: to }, user: { status: { notIn: await leftStatuses() } } },
    orderBy: [{ date: "asc" }],
    select: { date: true, leaveType: true, isHalfDay: true, user: { select: { id: true, firstName: true, lastName: true, employeeCode: true } } },
    take: 1000,
  });
  return {
    from: iso(from),
    to: iso(to),
    away: rows.map((r) => ({ date: iso(r.date), userId: r.user.id, name: `${r.user.firstName} ${r.user.lastName}`.trim(), employeeCode: r.user.employeeCode, leaveType: String(r.leaveType), isHalfDay: r.isHalfDay })),
  };
}

export async function myLeave(userId: string, yearParam?: unknown) {
  const me = await who(userId);
  const year = parseYear(yearParam, me.timezone);
  const [requests, taken, monthly] = await Promise.all([
    prisma.leaveRequest.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { decidedBy: deciderSelect },
    }),
    takenByUser(me.platformId, year, [userId]),
    takenByMonth(me.platformId, year, userId),
  ]);
  const [steps, extra] = await Promise.all([stepViews("LEAVE", requests.map((r) => r.id)), decorate(requests)]);
  return {
    year,
    taken: taken.get(userId) ?? emptyTaken(),
    monthly,
    pending: requests.filter((r) => r.status === "PENDING" || r.status === "ON_HOLD").length,
    requests: requests.map((r) => ({ ...requestView(r), managerStep: steps.get(r.id) ?? null, ...extra.get(r.id) })),
  };
}

export async function cancelRequest(userId: string, requestId: string) {
  const r = await prisma.leaveRequest.findUnique({ where: { id: requestId } });
  if (!r || r.userId !== userId) throw new Error("NOT_FOUND");
  // The status is part of the filter: if HR decides at the same moment,
  // exactly one of the two wins.
  const res = await prisma.leaveRequest.updateMany({
    where: { id: requestId, status: { in: await openIn() } },
    data: { status: "CANCELLED" },
  });
  if (res.count === 0) throw new Error("NOT_PENDING");
  if (await flowReady()) {
    await recordEvent(prisma, { platformId: r.platformId, requestId: r.id, actor: await actorOf(userId), step: "REQUEST", action: "CANCELLED" }).catch((e) => console.error("[leave] history not written:", e));
  }
  return { ok: true };
}

// --- HR / Admin -------------------------------------------------------------

async function decider(viewerId: string) {
  const v = await who(viewerId);
  if (!DECIDERS.includes(v.role)) throw new Error("NOT_ALLOWED");
  return { ...v, access: await accessFor(viewerId) };
}

// Which companies the decider may see: their own, or all of them for an owner.
const scopeOf = (v: { access: Access }) => scopeWhere(v.access);
const takenScope = (v: { access: Access }) => (v.access.all ? undefined : v.access.ids);

export type LeaveListFilters = { hr?: HrFilters; leaveType?: unknown; stage?: unknown; from?: unknown; to?: unknown };
const STAGES = ["PENDING_MANAGER", "PENDING_ADMIN", "PENDING_HR", "ON_HOLD", "APPROVED", "REJECTED", "CANCELLED"];

export async function listRequests(viewerId: string, status?: unknown, f: LeaveListFilters = {}) {
  const v = await decider(viewerId);
  const holdOn = await holdReady();
  const wanted = (["PENDING", "ON_HOLD", "APPROVED", "REJECTED", "CANCELLED"] as const).find((s) => s === status && (holdOn || s !== "ON_HOLD"));
  // The HR filters (company, project, reporting manager, name/ID search) narrow the PEOPLE the viewer may see; leave type, date range and
  // approval stage narrow their requests. All of it only narrows what the viewer's company access already allows.
  const everyone = await prisma.user.findMany({ where: { ...scopeOf(v), status: { notIn: await leftStatuses() } }, select: { id: true } });
  const narrowed = await narrowIds(everyone.map((u) => u.id), f.hr);
  const type = (["CASUAL", "SICK", "EARNED", "UNPAID", "PLANNED", "COMP_OFF", "OTHER"] as const).find((t) => t === f.leaveType);
  const from = f.from ? parseIsoDay(f.from) : null;
  const to = f.to ? parseIsoDay(f.to) : null;
  if (from && to && to.getTime() < from.getTime()) throw new Error("BAD_RANGE");
  const stage = STAGES.find((x) => x === f.stage) ?? null;
  const filtering = narrowed.scope.filteredTotal !== narrowed.scope.orgTotal;
  // Same conditions for the list and for the clickable status counts (the counts leave the status itself out), so a chip's number is the list it opens.
  const baseWhere = {
    ...scopeOf(v),
    ...(filtering ? { userId: { in: narrowed.ids } } : {}),
    ...(type ? { leaveType: type } : {}),
    ...(from ? { toDate: { gte: from } } : {}),
    ...(to ? { fromDate: { lte: to } } : {}),
  };
  const byStatus = await prisma.leaveRequest.groupBy({ by: ["status"], where: baseWhere, _count: { _all: true } });
  const statusCounts = Object.fromEntries((["PENDING", "ON_HOLD", "APPROVED", "REJECTED", "CANCELLED"] as const).filter((s) => holdOn || s !== "ON_HOLD").map((s) => [s, byStatus.find((x) => String(x.status) === s)?._count._all ?? 0]));
  const found = await prisma.leaveRequest.findMany({
    where: {
      ...baseWhere,
      ...(wanted ? { status: wanted } : {}),
    },
    orderBy: [{ createdAt: "desc" }],
    take: 300,
    include: { user: { select: personSelect }, decidedBy: deciderSelect },
  });
  // The approval stage (Pending Manager / Admin / HR, Approved, Rejected) is worked out from the request and its first-level step, so it is applied here.
  let rows = found;
  if (stage) {
    const st = await decorate(found);
    rows = found.filter((r) => st.get(r.id)?.stage === stage);
  }
  const year = platformToday(v.timezone).getUTCFullYear();
  const taken = await takenByUser(takenScope(v), year, [...new Set(rows.map((r) => r.userId))]);
  const [steps, extra] = await Promise.all([stepViews("LEAVE", rows.map((r) => r.id)), decorate(rows)]);
  return {
    year,
    scope: narrowed.scope,
    requestCount: rows.length,
    // counts per status for the same filters (without the stage filter, which is worked out per request); total = every request matching them
    statusCounts,
    totalCount: Object.values(statusCounts).reduce((n, x) => n + x, 0),
    capped: found.length >= 300,
    requests: rows.map((r) => ({
      ...requestView(r),
      managerStep: steps.get(r.id) ?? null,
      ...extra.get(r.id),
      person: {
        id: r.user.id,
        name: `${r.user.firstName} ${r.user.lastName}`.trim(),
        employeeCode: r.user.employeeCode,
        designation: r.user.designation,
      },
      takenThisYear: taken.get(r.userId) ?? emptyTaken(),
    })),
  };
}

// The employee hears the answer in their bell. Never allowed to fail the decision.
// The employee hears that their request was paused, by whom and why.
async function tellOnHold(r: { id: string; platformId: string; userId: string; fromDate: Date; toDate: Date }, byLabel: string, reason: string | null) {
  try {
    await notifyUsers({
      platformId: r.platformId,
      userIds: [r.userId],
      type: "LEAVE_DECIDED",
      title: "Your leave request is on hold",
      body: `Your leave for ${dayLabel(r)} was put on hold by ${byLabel}. It is not approved or rejected yet.${reason ? ` Reason: ${reason}` : ""}`,
      link: "/dashboard/leave",
      data: { requestId: r.id },
    });
  } catch (e) {
    console.error("[leave] could not notify requester about the hold:", e);
  }
}

// Put an open request on hold. Not a decision: no days are written, nothing is deducted, the approval step stays open for the same person.
async function putOnHold(r: { id: string; platformId: string; userId: string; fromDate: Date; toDate: Date }, actor: { id: string; name: string; role: string }, step: "MANAGER" | "ADMIN" | "HR", reason: string, byLabel: string) {
  const done = await prisma.$transaction(async (tx) => {
    const u = await tx.leaveRequest.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status: "ON_HOLD" } });
    if (u.count === 0) return false;
    await recordEvent(tx, { platformId: r.platformId, requestId: r.id, actor, step, action: "HELD", comment: reason });
    return true;
  });
  if (!done) throw new Error("ALREADY_DECIDED");
  auditNote({ recordType: "LeaveRequest", recordId: r.id, targetUserId: r.userId, before: { status: "PENDING" }, after: { status: "ON_HOLD", by: byLabel, reason }, summary: `Put leave ${dayLabel(r)} on hold: ${reason.slice(0, 120)}` });
  await tellOnHold(r, byLabel, reason);
  return { status: "ON_HOLD" };
}

async function tellRequester(r: { id: string; platformId: string; userId: string; fromDate: Date; toDate: Date }, outcome: "APPROVED" | "REJECTED", note: string | null) {
  try {
    await notifyUsers({
      platformId: r.platformId,
      userIds: [r.userId],
      type: "LEAVE_DECIDED",
      title: outcome === "APPROVED" ? "Leave approved" : "Leave not approved",
      body: `Your leave for ${dayLabel(r)} was ${outcome === "APPROVED" ? "approved" : "not approved"}.${note ? ` HR comment: ${note}` : ""}`,
      link: "/dashboard/leave",
      data: { requestId: r.id },
    });
  } catch (e) {
    console.error("[leave] could not notify requester:", e);
  }
}

export async function decideRequest(viewerId: string, requestId: string, decision: unknown, note: unknown, skip: { skipManager?: unknown; skipReason?: unknown } = {}) {
  const v = await decider(viewerId);
  if (decision !== "APPROVE" && decision !== "REJECT" && decision !== "HOLD") throw new Error("BAD_DECISION");
  const text = String(note ?? "").trim().slice(0, 500) || null;
  if (decision === "HOLD" && (!text || text.length < 3)) throw new Error("HOLD_REASON_REQUIRED");

  const r = await prisma.leaveRequest.findFirst({ where: { id: requestId, ...scopeOf(v) } });
  if (!r) throw new Error("NOT_FOUND");
  if (r.userId === v.id) throw new Error("OWN_REQUEST");
  // A request on hold can still be approved or rejected later; it cannot be put on hold twice.
  if (decision === "HOLD" && r.status === "ON_HOLD") throw new Error("ALREADY_ON_HOLD");
  if (!isOpenStatus(r.status)) throw new Error("ALREADY_DECIDED");
  if (decision === "HOLD" && !(await holdReady())) throw new Error("FEATURES_NOT_READY");
  // The manager answers first. HR can approve only after the manager approved (or, with a written reason, without the manager);
  // a manager's rejection can never be turned into an approval.
  // With the organization flow the first-level approver (manager or Admin) must approve first, there is NO override, and only HR gives the final
  // answer (an Admin only closes a request that never had a first-level step). Before the flow's tables exist the previous rule applies.
  const flow = await flowReady();
  let skipReason: string | null = null;
  if (flow) {
    const [step, requester] = await Promise.all([
      prisma.requestApproval.findUnique({ where: { kind_requestId: { kind: "LEAVE", requestId: r.id } } }),
      prisma.user.findUnique({ where: { id: r.userId }, select: { role: true } }),
    ]);
    const g = finalGate({ requesterRole: String(requester?.role ?? "EMPLOYEE"), stepStatus: step?.status ?? null, actorRole: v.role, legacyNoStep: !step });
    if (g === "WAITING_FIRST_LEVEL") throw new Error("WAITING_FOR_MANAGER");
    if (g === "FIRST_LEVEL_REJECTED") throw new Error("MANAGER_REJECTED");
    if (g === "NOT_FINAL_STAGE") throw new Error("NOT_FINAL_STAGE");
  } else {
    skipReason = await gateForHr("LEAVE", r.id, v.id, { ...skip, decision });
  }
  const viaSkip = skipReason ? ` (decided without the manager: ${skipReason})` : "";
  const finalActor = flow ? await actorOf(v.id) : null;

  if (decision === "HOLD") return putOnHold(r, finalActor!, "HR", text!, v.role === "ADMIN" ? "Admin" : "HR");

  if (decision === "REJECT") {
    const res = await prisma.leaveRequest.updateMany({
      where: { id: r.id, status: { in: await openIn() } },
      data: { status: "REJECTED", decidedById: v.id, decidedAt: new Date(), decisionNote: text },
    });
    if (res.count === 0) throw new Error("ALREADY_DECIDED");
    if (finalActor) await recordEvent(prisma, { platformId: r.platformId, requestId: r.id, actor: finalActor, step: "HR", action: "REJECTED", comment: text }).catch((e) => console.error("[leave] history not written:", e));
    auditNote({ recordType: "LeaveRequest", recordId: r.id, targetUserId: r.userId, before: { status: "PENDING" }, after: { status: "REJECTED", decisionNote: text }, summary: `Rejected leave ${iso(r.fromDate)} to ${iso(r.toDate)}${viaSkip}` });
    await tellRequester(r, "REJECTED", text);
    return { status: "REJECTED" };
  }

  // Approve: work out the days NOW (a holiday may have been added since the
  // request), then flip the status and write the days in ONE transaction so a
  // request can never be approved without its days.
  const requester = await who(r.userId);
  const dates = await workingDates(r.platformId, requester.workingDays, r.fromDate, r.toDate);

  await prisma.$transaction(async (tx) => {
    const res = await tx.leaveRequest.updateMany({
      where: { id: r.id, status: { in: await openIn() } },
      data: {
        status: "APPROVED",
        decidedById: v.id,
        decidedAt: new Date(),
        decisionNote: text,
        dayCount: r.isHalfDay ? 0.5 : dates.length,
      },
    });
    if (res.count === 0) throw new Error("ALREADY_DECIDED");
    await writeLeaveDays(tx, r, dates, v.id);
    if (finalActor) await recordEvent(tx, { platformId: r.platformId, requestId: r.id, actor: finalActor, step: "HR", action: "APPROVED", comment: text });
  });
  auditNote({ recordType: "LeaveRequest", recordId: r.id, targetUserId: r.userId, before: { status: "PENDING" }, after: { status: "APPROVED", days: dates.length, decisionNote: text }, summary: `Approved leave ${iso(r.fromDate)} to ${iso(r.toDate)} (${dates.length} working days)${viaSkip}` });
  await tellRequester(r, "APPROVED", text);
  return { status: "APPROVED", days: dates.length };
}

// --- cancel an APPROVED leave (HR / Admin) -----------------------------------------
//
// Use when the person turns up for work on a day that was approved as leave. Removes the leave days (all of them, or only a date range
// inside the request) so the day is read from the check-in again. Required: a written reason. The attendance engine also reads APPROVED
// requests as a safety net, so the request itself is trimmed to the days that stay: days before the range keep the original request, days
// after it move to a new APPROVED request, and if no day stays the request becomes CANCELLED. Nothing else is touched (no attendance edit).
export async function revokeLeave(viewerId: string, requestId: string, body: { from?: unknown; to?: unknown; reason?: unknown }) {
  const v = await decider(viewerId);
  const reason = String(body.reason ?? "").trim();
  if (reason.length < 5) throw new Error("REVOKE_REASON_REQUIRED");
  if (reason.length > 500) throw new Error("REASON_TOO_LONG");
  const rFrom = body.from ? parseIsoDay(body.from) : null;
  const rTo = body.to ? parseIsoDay(body.to) : rFrom;
  if ((body.from && !rFrom) || (body.to && !rTo)) throw new Error("BAD_DATE");
  if (rFrom && rTo && rTo.getTime() < rFrom.getTime()) throw new Error("BAD_RANGE");

  const r = await prisma.leaveRequest.findFirst({ where: { id: requestId, ...scopeOf(v) } });
  if (!r) throw new Error("NOT_FOUND");
  if (r.userId === v.id) throw new Error("OWN_REQUEST");
  if (r.status !== "APPROVED") throw new Error("NOT_APPROVED");

  const outcome = await prisma.$transaction(async (tx) => {
    const days = await tx.leaveDay.findMany({ where: { leaveRequestId: r.id }, orderBy: { date: "asc" } });
    const lo = rFrom?.getTime() ?? -Infinity;
    const hi = rTo?.getTime() ?? Infinity;
    const gone = days.filter((d) => d.date.getTime() >= lo && d.date.getTime() <= hi);
    if (gone.length === 0) throw new Error("NO_DAYS_TO_REVOKE");
    const left = days.filter((d) => d.date.getTime() < lo);
    const right = days.filter((d) => d.date.getTime() > hi);
    const units = (ds: typeof days) => ds.reduce((n, d) => n + (d.isHalfDay ? 0.5 : 1), 0);

    await tx.leaveDay.deleteMany({ where: { id: { in: gone.map((d) => d.id) } } });

    const keep = left.length ? left : right; // the original request carries the first remaining piece
    if (keep.length === 0) {
      const res = await tx.leaveRequest.updateMany({ where: { id: r.id, status: "APPROVED" }, data: { status: "CANCELLED", dayCount: 0 } });
      if (res.count === 0) throw new Error("NOT_APPROVED");
    } else {
      const res = await tx.leaveRequest.updateMany({
        where: { id: r.id, status: "APPROVED" },
        data: { fromDate: keep[0].date, toDate: keep[keep.length - 1].date, dayCount: units(keep) },
      });
      if (res.count === 0) throw new Error("NOT_APPROVED");
    }
    let movedTo: string | null = null;
    if (left.length && right.length) {
      const copy = await tx.leaveRequest.create({
        data: {
          platformId: r.platformId, userId: r.userId, fromDate: right[0].date, toDate: right[right.length - 1].date,
          leaveType: r.leaveType, isHalfDay: r.isHalfDay, isFirstHalf: r.isFirstHalf, dayCount: units(right), reason: r.reason,
          status: "APPROVED", decidedById: r.decidedById, decidedAt: r.decidedAt, decisionNote: r.decisionNote,
        },
      });
      await tx.leaveDay.updateMany({ where: { id: { in: right.map((d) => d.id) } }, data: { leaveRequestId: copy.id } });
      movedTo = copy.id;
    }
    return { removed: gone.map((d) => iso(d.date)), kept: units(keep) + (movedTo ? units(right) : 0), closed: keep.length === 0, movedTo };
  });

  if (await flowReady()) {
    const actor = await actorOf(v.id);
    await recordEvent(prisma, { platformId: r.platformId, requestId: r.id, actor, step: "HR", action: "CANCELLED", comment: `Approved leave cancelled for ${outcome.removed.join(", ")}: ${reason}` }).catch((e) => console.error("[leave] history not written:", e));
  }
  auditNote({
    recordType: "LeaveRequest", recordId: r.id, targetUserId: r.userId,
    before: { status: "APPROVED", from: iso(r.fromDate), to: iso(r.toDate), days: r.dayCount },
    after: { removedDays: outcome.removed, daysStillOnLeave: outcome.kept, status: outcome.closed ? "CANCELLED" : "APPROVED", reason },
    summary: `Cancelled approved leave for ${outcome.removed.length === 1 ? outcome.removed[0] : `${outcome.removed[0]} to ${outcome.removed[outcome.removed.length - 1]}`}`,
  });
  try {
    await notifyUsers({
      platformId: r.platformId,
      userIds: [r.userId],
      type: "LEAVE_DECIDED",
      title: "Approved leave cancelled",
      body: `Your approved leave for ${outcome.removed.join(", ")} was cancelled by HR. Reason: ${reason}`,
      link: "/dashboard/leave",
      data: { requestId: r.id },
    });
  } catch (e) {
    console.error("[leave] could not notify requester:", e);
  }
  return { ok: true, removedDays: outcome.removed, daysStillOnLeave: outcome.kept, requestClosed: outcome.closed };
}

// --- manager step ----------------------------------------------------------------

// The first-level approver: a Manager (for an employee's leave) or an Admin (for a manager's or HR's leave). With the flow's tables missing,
// only managers, as before. Being the right ROLE is never enough: only the person tagged on the request can answer (checked in claimStep).
async function managerOnly(managerId: string) {
  const m = await who(managerId);
  const allowed = (await flowReady()) ? ["MANAGER", "ADMIN"] : ["MANAGER"];
  if (!allowed.includes(m.role)) throw new Error("NOT_ALLOWED");
  return m;
}

// Requests waiting for this manager, and the ones they answered recently.
// WHO SEES WHAT: the approval row (request_approvals.approverIds / decidedById) is the ONLY authority for the manager queue. The request's company is
// deliberately NOT compared with the manager's: a reporting line may cross companies (an Admin sets it on purpose, e.g. Faizan of Colab Esports
// manages Take Health people), and filtering on the manager's own company silently dropped those requests while the badge still counted them.
export async function managerRequests(managerId: string) {
  const m = await managerOnly(managerId);
  const rows = await rowsForManager("LEAVE", managerId);
  const ids = [...new Set(rows.map((r) => r.requestId))];
  const reqs = ids.length
    ? await prisma.leaveRequest.findMany({ where: { id: { in: ids } }, include: { user: { select: personSelect }, decidedBy: deciderSelect } })
    : [];
  const byId = new Map(reqs.map((r) => [r.id, r]));
  const year = platformToday(m.timezone).getUTCFullYear();
  // leave taken is counted per PERSON (a person may belong to another company than the manager), so no company filter here
  const taken = await takenByUser(undefined, year, [...new Set(reqs.map((r) => r.userId))]);
  const [steps, extra] = await Promise.all([stepViews("LEAVE", ids), decorate(reqs)]);
  const view = (id: string) => {
    const r = byId.get(id);
    if (!r) return null;
    return {
      ...requestView(r),
      managerStep: steps.get(id) ?? null,
      ...extra.get(id),
      person: { id: r.user.id, name: `${r.user.firstName} ${r.user.lastName}`.trim(), employeeCode: r.user.employeeCode, designation: r.user.designation },
      takenThisYear: taken.get(r.userId) ?? emptyTaken(),
    };
  };
  const pending = rows.filter((r) => r.status === "PENDING").map((r) => view(r.requestId)).filter((x) => x && isOpenStatus(x.status));
  const answered = rows.filter((r) => r.status !== "PENDING").map((r) => view(r.requestId)).filter(Boolean);
  return { year, pending, answered };
}

export async function managerDecide(managerId: string, requestId: string, decision: unknown, note: unknown) {
  const m = await managerOnly(managerId);
  if (decision !== "APPROVE" && decision !== "REJECT" && decision !== "HOLD") throw new Error("BAD_DECISION");
  const text = String(note ?? "").trim().slice(0, 500) || null;
  if (decision === "REJECT" && (!text || text.length < 3)) throw new Error("COMMENT_REQUIRED");
  if (decision === "HOLD" && (!text || text.length < 3)) throw new Error("HOLD_REASON_REQUIRED");

  const r = await prisma.leaveRequest.findFirst({ where: { id: requestId }, include: { user: { select: { firstName: true, lastName: true, employeeCode: true, role: true } } } });
  // Only a person tagged on the request may answer it (claimStep below refuses anyone else with NOT_FOUND). The tag can point across companies,
  // because a reporting line may (an Admin sets it on purpose), so the company of the request is not compared here.
  if (!r) throw new Error("NOT_FOUND");
  if (decision === "HOLD" && r.status === "ON_HOLD") {
    await assertCanHoldStep({ kind: "LEAVE", requestId: r.id, managerId, requesterId: r.userId }); // only the tagged person learns the state
    throw new Error("ALREADY_ON_HOLD");
  }
  if (!isOpenStatus(r.status)) throw new Error("ALREADY_DECIDED");
  if (decision === "HOLD") {
    if (!(await holdReady())) throw new Error("FEATURES_NOT_READY");
    await assertCanHoldStep({ kind: "LEAVE", requestId: r.id, managerId, requesterId: r.userId });
    return putOnHold(r, await actorOf(managerId), m.role === "ADMIN" ? "ADMIN" : "MANAGER", text!, m.role === "ADMIN" ? "your Admin" : "your manager");
  }
  await claimStep({ kind: "LEAVE", requestId: r.id, managerId, requesterId: r.userId, decision, note: text });

  const flow = await flowReady();
  const actor = flow ? await actorOf(managerId) : null;
  const step = m.role === "ADMIN" ? "ADMIN" : "MANAGER";
  const who1 = m.role === "ADMIN" ? "Admin" : "manager";
  const name = `${r.user.firstName} ${r.user.lastName}`.trim();
  const requesterRole = String(r.user.role);
  if (decision === "REJECT") {
    // The first-level rejection closes the request. (If the person cancelled at the same moment, there is nothing left to close.)
    await prisma.leaveRequest.updateMany({ where: { id: r.id, status: { in: await openIn() } }, data: { status: "REJECTED", decidedById: managerId, decidedAt: new Date(), decisionNote: text } });
    if (actor) await recordEvent(prisma, { platformId: r.platformId, requestId: r.id, actor, step, action: "REJECTED", comment: text }).catch((e) => console.error("[leave] history not written:", e));
    auditNote({ recordType: "LeaveRequest", recordId: r.id, targetUserId: r.userId, before: { status: "PENDING" }, after: { status: "REJECTED", by: who1, decisionNote: text }, summary: `${m.role === "ADMIN" ? "Admin" : "Manager"} rejected leave ${dayLabel(r)}` });
    await tellRequester(r, "REJECTED", text ? `${text} (your ${who1})` : null);
    return { status: "REJECTED" };
  }

  // HR's own leave is final at the tagged Admin: approving it approves the leave and writes its days (same as HR's final approval).
  if (flow && requesterRole === "HR") {
    const requester = await who(r.userId);
    const dates = await workingDates(r.platformId, requester.workingDays, r.fromDate, r.toDate);
    await prisma.$transaction(async (tx) => {
      const res = await tx.leaveRequest.updateMany({ where: { id: r.id, status: { in: await openIn() } }, data: { status: "APPROVED", decidedById: managerId, decidedAt: new Date(), decisionNote: text, dayCount: r.isHalfDay ? 0.5 : dates.length } });
      if (res.count === 0) throw new Error("ALREADY_DECIDED");
      await writeLeaveDays(tx, r, dates, managerId);
      await recordEvent(tx, { platformId: r.platformId, requestId: r.id, actor: actor!, step: "ADMIN", action: "APPROVED", comment: text });
    });
    auditNote({ recordType: "LeaveRequest", recordId: r.id, targetUserId: r.userId, before: { status: "PENDING" }, after: { status: "APPROVED", by: "tagged Admin", days: dates.length, decisionNote: text }, summary: `Admin approved HR leave ${dayLabel(r)} (${dates.length} working days)` });
    await tellRequester(r, "APPROVED", text);
    return { status: "APPROVED", days: dates.length };
  }

  // Approving a held request resumes it: it goes back to waiting (for HR), no longer on hold.
  if (r.status === "ON_HOLD") await prisma.leaveRequest.updateMany({ where: { id: r.id, status: "ON_HOLD" }, data: { status: "PENDING" } });
  if (actor) await recordEvent(prisma, { platformId: r.platformId, requestId: r.id, actor, step, action: "APPROVED", comment: text }).catch((e) => console.error("[leave] history not written:", e));
  auditNote({ recordType: "LeaveRequest", recordId: r.id, targetUserId: r.userId, before: { managerStep: "PENDING" }, after: { managerStep: "APPROVED", decisionNote: text }, summary: `${m.role === "ADMIN" ? "Admin" : "Manager"} approved leave ${dayLabel(r)}; waiting for HR` });
  try {
    await notifyUsers({
      platformId: r.platformId,
      userIds: flow ? await hrIdsFor(r.platformId, r.userId) : await deciderIdsFor(r.platformId, r.userId),
      type: "LEAVE_REQUESTED",
      title: `Leave request ready for HR: ${name}`,
      body: `${name} (${r.user.employeeCode ?? "no ID"}): ${dayLabel(r)}. Their ${who1} approved it${text ? `: ${text}` : ""}. HR decides now.`,
      link: "/dashboard/leave",
      data: { requestId: r.id },
      dedupeKey: `leave-ready-hr:${r.id}`,
    });
    await notifyUsers({
      platformId: r.platformId,
      userIds: [r.userId],
      type: "LEAVE_DECIDED",
      title: `Your ${who1} approved your leave`,
      body: `Your leave for ${dayLabel(r)} was approved by your ${who1}. It is now waiting for HR.`,
      link: "/dashboard/leave",
      data: { requestId: r.id },
      dedupeKey: `leave-first-approved:${r.id}`,
    });
  } catch (e) {
    console.error("[leave] could not notify after the first-level step:", e);
  }
  return { status: "WAITING_FOR_HR" };
}

// Everyone in the company with the leave they have taken this year.
export async function leaveSummary(viewerId: string, yearParam?: unknown, hr?: HrFilters, monthParam?: unknown) {
  const v = await decider(viewerId);
  const year = parseYear(yearParam, v.timezone);
  const month = parseMonth(monthParam); // 1-12 = that month only, none = the whole year
  const everyone = await prisma.user.findMany({ where: { ...scopeOf(v), status: { notIn: await leftStatuses() } }, select: { id: true } });
  const narrowed = await narrowIds(everyone.map((u) => u.id), hr);
  const [people, taken, pending] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: narrowed.ids } },
      select: personSelect,
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    }),
    takenByUser(takenScope(v), year, undefined, month),
    prisma.leaveRequest.groupBy({
      by: ["userId"],
      where: { ...scopeOf(v), status: { in: await openIn() } },
      _count: true,
    }),
  ]);
  const pend = new Map(pending.map((p) => [p.userId, p._count]));
  return {
    year,
    month,
    scope: narrowed.scope,
    people: people.map((p) => ({
      id: p.id,
      name: `${p.firstName} ${p.lastName}`.trim(),
      employeeCode: p.employeeCode,
      designation: p.designation,
      taken: taken.get(p.id) ?? emptyTaken(),
      pending: pend.get(p.id) ?? 0,
    })),
  };
}

// One person's leave history for a year (HR drill-down).
export async function personLeave(viewerId: string, personId: string, yearParam?: unknown) {
  const v = await decider(viewerId);
  const year = parseYear(yearParam, v.timezone);
  const yStart = new Date(Date.UTC(year, 0, 1));
  const yEnd = new Date(Date.UTC(year, 11, 31));
  const person = await prisma.user.findFirst({
    where: { id: personId, ...scopeOf(v) },
    select: { ...personSelect, platformId: true },
  });
  if (!person) throw new Error("NOT_FOUND");
  const [requests, days, taken, monthly] = await Promise.all([
    prisma.leaveRequest.findMany({
      where: { userId: personId, fromDate: { lte: yEnd }, toDate: { gte: yStart } },
      orderBy: { fromDate: "desc" },
      include: { decidedBy: deciderSelect },
    }),
    prisma.leaveDay.findMany({
      where: { userId: personId, platformId: person.platformId, date: { gte: yStart, lte: yEnd } },
      orderBy: { date: "desc" },
      select: { date: true, leaveType: true, isHalfDay: true, leaveRequestId: true },
    }),
    takenByUser(person.platformId, year, [personId]),
    takenByMonth(person.platformId, year, personId),
  ]);
  return {
    year,
    person: {
      id: person.id,
      name: `${person.firstName} ${person.lastName}`.trim(),
      employeeCode: person.employeeCode,
      designation: person.designation,
    },
    taken: taken.get(personId) ?? emptyTaken(),
    monthly,
    requests: requests.map(requestView),
    days: days.map((d) => ({
      date: iso(d.date),
      leaveType: String(d.leaveType),
      isHalfDay: d.isHalfDay,
      fromRequest: d.leaveRequestId !== null,
    })),
  };
}
