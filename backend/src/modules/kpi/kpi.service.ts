import { createHash } from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import { accessFor } from "../../lib/companyAccess.js";
import { canAccess } from "../../lib/companyAccess.logic.js";
import { auditNote } from "../../lib/auditContext.js";
import { parseIsoDay, platformToday } from "../../lib/dates.js";
import { saveUpload, deleteStored, readStored, type StoredFile } from "../../lib/storage.js";
import { isSupervisor } from "../../lib/supervisor.js";
import { manageableUserIds, userContext } from "../tasks/tasks.service.js";
import { visibleUserIds } from "../tracker/tracker.service.js";
import { activeTasks } from "../tasks/tasks.deleted.js";
import { starsFor } from "../tasks/tasks.rating.js";
import { timersFor } from "../tasks/tasks.timer.js";
import * as L from "./kpi.logic.js";

// ---------------------------------------------------------------------------
// KPI MANAGEMENT (database side). A KPI is a named recurring duty with NO number attached. Before migration 20261203100000_kpi_management the tables do
// not exist: kpiReady() is false, every read returns nothing, the task form shows no KPI box and the repetitive-task detector is unchanged.
// A linked task is an ordinary daily task (same approval, rating, timer and reports) plus a row in task_kpi_links, so nothing is counted twice.
// ---------------------------------------------------------------------------

const isMissingTable = (e: unknown) => {
  const code = (e as { code?: unknown })?.code;
  const msg = e instanceof Error ? e.message : "";
  return code === "P2021" || ((/kpi_|task_kpi/.test(msg)) && /does not exist|relation/.test(msg));
};
let readyValue = false;
let readyCheckedAt = 0;
let readyChecking: Promise<boolean> | null = null;
export async function kpiReady(): Promise<boolean> {
  if (readyValue) return true;
  if (readyChecking) return readyChecking;
  if (Date.now() - readyCheckedAt < 15_000) return false;
  readyCheckedAt = Date.now();
  readyChecking = (async () => {
    try {
      await prisma.$queryRaw`select 1 from kpi_definitions limit 1`;
      await prisma.$queryRaw`select 1 from kpi_assignments limit 1`;
      await prisma.$queryRaw`select 1 from kpi_schedules limit 1`;
      await prisma.$queryRaw`select 1 from task_kpi_links limit 1`;
      await prisma.$queryRaw`select 1 from task_kpi_files limit 1`;
      readyValue = true;
    } catch (e) {
      if (!isMissingTable(e)) throw e;
      readyValue = false;
    }
    return readyValue;
  })().finally(() => { readyChecking = null; });
  return readyChecking;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const uuidOk = (v: unknown) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

type Viewer = { id: string; role: string; platformId: string; supervisor: boolean };
async function viewerOf(id: string): Promise<Viewer> {
  const u = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, platformId: true } });
  if (!u) throw new Error("NOT_FOUND");
  return { id: u.id, role: String(u.role), platformId: u.platformId, supervisor: String(u.role) === "EMPLOYEE" && (await isSupervisor(id)) };
}
const canConfigure = (v: Viewer) => v.role === "MANAGER" || v.role === "HR" || v.role === "ADMIN";

/** The people this viewer may give KPIs to: exactly the people whose tasks they may review (managers: their team, HR/Admin: the companies they act on). */
async function managedIds(v: Viewer): Promise<Set<string>> {
  if (!canConfigure(v)) throw new Error("FORBIDDEN");
  return new Set(await manageableUserIds({ id: v.id, role: v.role, platformId: v.platformId }));
}
/** The companies whose KPI definitions this viewer may see/create: null = all. */
async function companiesInScope(v: Viewer, managed: Set<string>): Promise<Set<string> | null> {
  const a = await accessFor(v.id);
  if (a.all) return null;
  const set = new Set<string>([v.platformId, ...a.ids]);
  if (managed.size) {
    const rows = await prisma.user.findMany({ where: { id: { in: [...managed] } }, select: { platformId: true }, distinct: ["platformId"] });
    for (const r of rows) set.add(r.platformId);
  }
  return set;
}
const inScope = (scope: Set<string> | null, platformId: string) => scope === null || scope.has(platformId);

// ---------------------------------------------------------------------------
// Definitions + assignments (managers, HR, Admin)

type DefRow = { id: string; platformId: string; name: string; description: string | null; frequency: string; active: boolean; createdAt: Date };
type AssignRow = { id: string; kpiId: string; userId: string; active: boolean; firstName: string; lastName: string; employeeCode: string | null };

export async function listKpis(viewerId: string) {
  const v = await viewerOf(viewerId);
  if (!canConfigure(v) && !v.supervisor) throw new Error("FORBIDDEN");
  const ready = await kpiReady();
  const companies = await prisma.platform.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
  if (!ready) return { ready, canEdit: canConfigure(v), kpis: [], companies: [], people: [] };
  const managed = canConfigure(v) ? await managedIds(v) : new Set(await visibleUserIds({ id: v.id, role: v.role, platformId: v.platformId }));
  const scope = canConfigure(v) ? await companiesInScope(v, managed) : null;
  const defs = await prisma.$queryRaw<DefRow[]>`select id, "platformId", name, description, frequency, active, "createdAt" from kpi_definitions order by lower(name)`;
  const visibleDefs = defs.filter((d) => inScope(scope, d.platformId));
  const assigns = visibleDefs.length
    ? await prisma.$queryRaw<AssignRow[]>`select a.id, a."kpiId", a."userId", a.active, u."firstName", u."lastName", u."employeeCode"
        from kpi_assignments a join users u on u.id = a."userId" where a."kpiId" = any(${visibleDefs.map((d) => d.id)}::uuid[]) and a."userId" = any(${[...managed]}::uuid[])`
    : [];
  const byKpi = new Map<string, AssignRow[]>();
  for (const a of assigns) byKpi.set(a.kpiId, [...(byKpi.get(a.kpiId) ?? []), a]);
  const companyName = new Map(companies.map((c) => [c.id, c.name]));
  const people = canConfigure(v) && managed.size
    ? (await prisma.user.findMany({ where: { id: { in: [...managed] }, status: "ACTIVE" as never }, select: { id: true, firstName: true, lastName: true, employeeCode: true, platformId: true }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }] }))
        .map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), code: p.employeeCode, companyId: p.platformId, company: companyName.get(p.platformId) ?? "" }))
    : [];
  return {
    ready, canEdit: canConfigure(v), frequencies: L.FREQUENCIES.map((f) => ({ value: f, label: L.FREQUENCY_LABEL[f] })),
    companies: companies.filter((c) => inScope(scope, c.id)),
    people,
    kpis: visibleDefs.map((d) => ({
      id: d.id, companyId: d.platformId, company: companyName.get(d.platformId) ?? "", name: d.name, description: d.description, frequency: d.frequency,
      frequencyLabel: L.FREQUENCY_LABEL[d.frequency as L.Frequency] ?? d.frequency, active: d.active,
      assignments: (byKpi.get(d.id) ?? []).map((a) => ({ id: a.id, userId: a.userId, name: `${a.firstName} ${a.lastName}`.trim(), code: a.employeeCode, active: a.active })),
    })),
  };
}

export async function createKpi(viewerId: string, body: Record<string, unknown>) {
  if (!(await kpiReady())) throw new Error("FEATURES_NOT_READY");
  const v = await viewerOf(viewerId);
  const managed = await managedIds(v);
  const scope = await companiesInScope(v, managed);
  const platformId = typeof body.companyId === "string" && body.companyId ? body.companyId : v.platformId;
  if (!uuidOk(platformId) || !inScope(scope, platformId)) throw new Error("NOT_FOUND");
  const name = L.cleanName(body.name);
  const description = L.cleanDescription(body.description);
  const frequency = L.parseFrequency(body.frequency);
  const dup = await prisma.$queryRaw<{ id: string }[]>`select id from kpi_definitions where "platformId" = ${platformId}::uuid and lower(name) = lower(${name})`;
  if (dup.length) throw new Error("KPI_EXISTS");
  const rows = await prisma.$queryRaw<{ id: string }[]>`insert into kpi_definitions ("platformId", name, description, frequency, "createdById") values (${platformId}::uuid, ${name}, ${description}, ${frequency}, ${v.id}::uuid) returning id`;
  auditNote({ summary: `Created KPI "${name}" (${L.FREQUENCY_LABEL[frequency]})`, recordType: "Kpi", recordId: rows[0].id });
  return listKpis(viewerId);
}

export async function updateKpi(viewerId: string, kpiId: string, body: Record<string, unknown>) {
  if (!(await kpiReady())) throw new Error("FEATURES_NOT_READY");
  const v = await viewerOf(viewerId);
  const managed = await managedIds(v);
  const scope = await companiesInScope(v, managed);
  const cur = (await prisma.$queryRaw<DefRow[]>`select id, "platformId", name, description, frequency, active, "createdAt" from kpi_definitions where id = ${kpiId}::uuid`)[0];
  if (!cur || !inScope(scope, cur.platformId)) throw new Error("NOT_FOUND");
  const name = body.name !== undefined ? L.cleanName(body.name) : cur.name;
  const description = body.description !== undefined ? L.cleanDescription(body.description) : cur.description;
  const frequency = body.frequency !== undefined ? L.parseFrequency(body.frequency) : (cur.frequency as L.Frequency);
  const active = body.active !== undefined ? body.active === true : cur.active;
  if (name.toLowerCase() !== cur.name.toLowerCase()) {
    const dup = await prisma.$queryRaw<{ id: string }[]>`select id from kpi_definitions where "platformId" = ${cur.platformId}::uuid and lower(name) = lower(${name}) and id <> ${kpiId}::uuid`;
    if (dup.length) throw new Error("KPI_EXISTS");
  }
  await prisma.$executeRaw`update kpi_definitions set name = ${name}, description = ${description}, frequency = ${frequency}, active = ${active}, "updatedAt" = now() where id = ${kpiId}::uuid`;
  auditNote({ summary: `Updated KPI "${cur.name}"${active !== cur.active ? (active ? " (activated)" : " (deactivated)") : ""}`, recordType: "Kpi", recordId: kpiId, before: { name: cur.name, frequency: cur.frequency, active: cur.active }, after: { name, frequency, active } });
  return listKpis(viewerId);
}

/** Give one or more KPIs to one or more people. Each person is checked on their own; the answer says what happened for each. */
export async function assignKpis(viewerId: string, body: Record<string, unknown>) {
  if (!(await kpiReady())) throw new Error("FEATURES_NOT_READY");
  const v = await viewerOf(viewerId);
  const managed = await managedIds(v);
  const scope = await companiesInScope(v, managed);
  const kpiIds = [...new Set((Array.isArray(body.kpiIds) ? body.kpiIds : body.kpiId ? [body.kpiId] : []).map(String))];
  const userIds = [...new Set((Array.isArray(body.userIds) ? body.userIds : body.userId ? [body.userId] : []).map(String))];
  if (kpiIds.length === 0 || userIds.length === 0) throw new Error("PICK_KPI_AND_PEOPLE");
  if (kpiIds.length > 20 || userIds.length > 100 || ![...kpiIds, ...userIds].every(uuidOk)) throw new Error("PICK_KPI_AND_PEOPLE");
  const defs = await prisma.$queryRaw<DefRow[]>`select id, "platformId", name, description, frequency, active, "createdAt" from kpi_definitions where id = any(${kpiIds}::uuid[])`;
  if (defs.length !== kpiIds.length || defs.some((d) => !inScope(scope, d.platformId))) throw new Error("NOT_FOUND");
  if (defs.some((d) => !d.active)) throw new Error("KPI_INACTIVE");
  const people = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, platformId: true, status: true, firstName: true, lastName: true } });
  const byId = new Map(people.map((p) => [p.id, p]));
  const results: { userId: string; kpiId: string; result: "ASSIGNED" | "REACTIVATED" | "ALREADY" | "SKIPPED"; reason?: string }[] = [];
  for (const uid of userIds) {
    const p = byId.get(uid);
    for (const d of defs) {
      if (!p || !managed.has(uid)) { results.push({ userId: uid, kpiId: d.id, result: "SKIPPED", reason: "This person is not in your authorised scope." }); continue; }
      if (String(p.status) !== "ACTIVE") { results.push({ userId: uid, kpiId: d.id, result: "SKIPPED", reason: "This person is not active." }); continue; }
      if (p.platformId !== d.platformId) { results.push({ userId: uid, kpiId: d.id, result: "SKIPPED", reason: "This KPI belongs to another company." }); continue; }
      const ex = (await prisma.$queryRaw<{ id: string; active: boolean }[]>`select id, active from kpi_assignments where "kpiId" = ${d.id}::uuid and "userId" = ${uid}::uuid`)[0];
      if (ex?.active) { results.push({ userId: uid, kpiId: d.id, result: "ALREADY" }); continue; }
      if (ex) { await prisma.$executeRaw`update kpi_assignments set active = true, "updatedAt" = now() where id = ${ex.id}::uuid`; results.push({ userId: uid, kpiId: d.id, result: "REACTIVATED" }); continue; }
      await prisma.$executeRaw`insert into kpi_assignments ("kpiId", "userId", "createdById") values (${d.id}::uuid, ${uid}::uuid, ${v.id}::uuid) on conflict do nothing`;
      results.push({ userId: uid, kpiId: d.id, result: "ASSIGNED" });
    }
  }
  const done = results.filter((r) => r.result === "ASSIGNED" || r.result === "REACTIVATED").length;
  auditNote({ summary: `Assigned KPI${defs.length === 1 ? ` "${defs[0].name}"` : "s"} to ${userIds.length} ${userIds.length === 1 ? "person" : "people"} (${done} new)`, recordType: "Kpi", recordId: defs[0].id });
  return { results, ...(await listKpis(viewerId)) };
}

export async function setAssignmentActive(viewerId: string, assignmentId: string, active: boolean) {
  if (!(await kpiReady())) throw new Error("FEATURES_NOT_READY");
  const v = await viewerOf(viewerId);
  const managed = await managedIds(v);
  const a = (await prisma.$queryRaw<{ id: string; userId: string; kpiId: string; name: string }[]>`select a.id, a."userId", a."kpiId", k.name from kpi_assignments a join kpi_definitions k on k.id = a."kpiId" where a.id = ${assignmentId}::uuid`)[0];
  if (!a || !managed.has(a.userId)) throw new Error("NOT_FOUND");
  await prisma.$executeRaw`update kpi_assignments set active = ${active}, "updatedAt" = now() where id = ${assignmentId}::uuid`;
  auditNote({ summary: `${active ? "Activated" : "Deactivated"} KPI "${a.name}" for an employee`, recordType: "Kpi", recordId: a.kpiId, targetUserId: a.userId });
  return listKpis(viewerId);
}

// ---------------------------------------------------------------------------
// Scheduled dates (AS_SCHEDULED only)

export async function addSchedule(viewerId: string, assignmentId: string, body: Record<string, unknown>) {
  if (!(await kpiReady())) throw new Error("FEATURES_NOT_READY");
  const v = await viewerOf(viewerId);
  const managed = await managedIds(v);
  const a = (await prisma.$queryRaw<{ id: string; userId: string; frequency: string; active: boolean; name: string }[]>`select a.id, a."userId", k.frequency, a.active, k.name from kpi_assignments a join kpi_definitions k on k.id = a."kpiId" where a.id = ${assignmentId}::uuid`)[0];
  if (!a || !managed.has(a.userId)) throw new Error("NOT_FOUND");
  if (a.frequency !== "AS_SCHEDULED") throw new Error("NOT_AS_SCHEDULED");
  const dates = [...new Set((Array.isArray(body.dates) ? body.dates : body.date ? [body.date] : []).map((d) => iso(parseIsoDay(d))))];
  if (dates.length === 0 || dates.length > 31) throw new Error("BAD_DATE");
  const ctx = await userContext(a.userId);
  const today = iso(platformToday(ctx.timezone));
  const oldest = new Date(Date.parse(today + "T00:00:00Z") - 60 * 86400000).toISOString().slice(0, 10);
  if (dates.some((d) => d < oldest)) throw new Error("SCHEDULE_TOO_OLD");
  const note = String(body.note ?? "").trim().slice(0, 200) || null;
  for (const d of dates) await prisma.$executeRaw`insert into kpi_schedules ("assignmentId", "scheduledFor", note, "createdById") values (${assignmentId}::uuid, ${d}::date, ${note}, ${v.id}::uuid) on conflict do nothing`;
  auditNote({ summary: `Scheduled KPI "${a.name}" on ${dates.join(", ")}`, recordType: "Kpi", targetUserId: a.userId });
  return { schedules: await schedulesOf(assignmentId) };
}
export async function removeSchedule(viewerId: string, scheduleId: string) {
  if (!(await kpiReady())) throw new Error("FEATURES_NOT_READY");
  const v = await viewerOf(viewerId);
  const managed = await managedIds(v);
  const s = (await prisma.$queryRaw<{ id: string; assignmentId: string; userId: string; d: Date }[]>`select s.id, s."assignmentId", a."userId", s."scheduledFor" as d from kpi_schedules s join kpi_assignments a on a.id = s."assignmentId" where s.id = ${scheduleId}::uuid`)[0];
  if (!s || !managed.has(s.userId)) throw new Error("NOT_FOUND");
  await prisma.$executeRaw`delete from kpi_schedules where id = ${scheduleId}::uuid`;
  auditNote({ summary: `Removed a scheduled KPI date (${iso(s.d)})`, recordType: "Kpi", targetUserId: s.userId });
  return { schedules: await schedulesOf(s.assignmentId) };
}
async function schedulesOf(assignmentId: string) {
  const rows = await prisma.$queryRaw<{ id: string; d: Date; note: string | null }[]>`select id, "scheduledFor" as d, note from kpi_schedules where "assignmentId" = ${assignmentId}::uuid order by "scheduledFor"`;
  return rows.map((r) => ({ id: r.id, date: iso(r.d), note: r.note }));
}
export async function schedulesFor(viewerId: string, assignmentId: string) {
  const v = await viewerOf(viewerId);
  const managed = canConfigure(v) ? await managedIds(v) : new Set<string>();
  const a = (await prisma.$queryRaw<{ userId: string }[]>`select "userId" from kpi_assignments where id = ${assignmentId}::uuid`)[0];
  if (!a || !(managed.has(a.userId) || a.userId === v.id)) throw new Error("NOT_FOUND");
  return { schedules: await schedulesOf(assignmentId) };
}

// ---------------------------------------------------------------------------
// The employee's own KPIs (what the task form offers)

export type MyKpi = { assignmentId: string; kpiId: string; name: string; description: string | null; frequency: string; frequencyLabel: string; scheduledDates: string[] };
export async function myKpis(userId: string): Promise<{ ready: boolean; kpis: MyKpi[] }> {
  if (!(await kpiReady())) return { ready: false, kpis: [] };
  const rows = await prisma.$queryRaw<{ aid: string; kid: string; name: string; description: string | null; frequency: string }[]>`
    select a.id as aid, k.id as kid, k.name, k.description, k.frequency from kpi_assignments a join kpi_definitions k on k.id = a."kpiId"
    where a."userId" = ${userId}::uuid and a.active and k.active order by lower(k.name)`;
  const sched = rows.length
    ? await prisma.$queryRaw<{ aid: string; d: Date }[]>`select "assignmentId" as aid, "scheduledFor" as d from kpi_schedules where "assignmentId" = any(${rows.map((r) => r.aid)}::uuid[]) order by "scheduledFor"`
    : [];
  const by = new Map<string, string[]>();
  for (const s of sched) by.set(s.aid, [...(by.get(s.aid) ?? []), iso(s.d)]);
  return { ready: true, kpis: rows.map((r) => ({ assignmentId: r.aid, kpiId: r.kid, name: r.name, description: r.description, frequency: r.frequency, frequencyLabel: L.FREQUENCY_LABEL[r.frequency as L.Frequency] ?? r.frequency, scheduledDates: by.get(r.aid) ?? [] })) };
}

// ---------------------------------------------------------------------------
// Linking a task to a KPI (called by the task form). prepare = validate + store the files, BEFORE the task exists; write = inside the task's transaction.

export type PreparedKpi = { kpiId: string; assignmentId: string; brand: string | null; deliverablesCount: number | null; deliverablesNote: string | null; links: string[]; files: (StoredFile & { sha256: string })[] };

export function hasKpiInput(body: Record<string, unknown>): boolean {
  return !!(body.kpiId || body.kpi);
}

export async function prepareKpiForTask(userId: string, platformId: string, body: Record<string, unknown>): Promise<PreparedKpi | null> {
  const kpiId = String(body.kpiId ?? (body.kpi as { id?: unknown } | undefined)?.id ?? "");
  if (!kpiId) return null;
  if (!uuidOk(kpiId)) throw new Error("KPI_NOT_ASSIGNED");
  if (!(await kpiReady())) throw new Error("FEATURES_NOT_READY");
  // The person may link only to a KPI that is assigned to THEM and active, never someone else's, never an inactive one.
  const a = (await prisma.$queryRaw<{ id: string }[]>`select a.id from kpi_assignments a join kpi_definitions k on k.id = a."kpiId" where a."userId" = ${userId}::uuid and a."kpiId" = ${kpiId}::uuid and a.active and k.active`)[0];
  if (!a) throw new Error("KPI_NOT_ASSIGNED");
  const brand = L.cleanBrand(body.brand);
  const deliverablesCount = L.parseDeliverables(body.deliverablesCount);
  const deliverablesNote = L.cleanDeliverablesNote(body.deliverablesNote);
  const links = L.parseLinks(body.links);
  const rawFiles = Array.isArray(body.attachments) ? body.attachments : [];
  if (rawFiles.length > L.MAX_FILES) throw new Error("TOO_MANY_FILES");
  const files: (StoredFile & { sha256: string })[] = [];
  try {
    for (const f of rawFiles) {
      const item = f as { fileName?: unknown; data?: unknown; mimeType?: unknown };
      const data = String(item.data ?? "");
      const b64 = /^data:[^;]+;base64,(.*)$/s.exec(data)?.[1] ?? data;
      const buf = Buffer.from(b64, "base64");
      const stored = await saveUpload({ platformId, folder: "kpi", originalName: String(item.fileName ?? "file"), data, mimeType: item.mimeType ? String(item.mimeType) : undefined });
      files.push({ ...stored, sha256: createHash("sha256").update(buf).digest("hex") });
    }
  } catch (e) {
    await discardPrepared({ files } as PreparedKpi); // nothing is left behind when one file is refused
    throw e;
  }
  return { kpiId, assignmentId: a.id, brand, deliverablesCount, deliverablesNote, links, files };
}

export async function discardPrepared(p: Pick<PreparedKpi, "files">) {
  for (const f of p.files) await deleteStored(f.storageKey);
}

type Tx = { $executeRaw: typeof prisma.$executeRaw };
export async function writeKpiForTask(tx: Tx, taskId: string, userId: string, platformId: string, p: PreparedKpi) {
  await tx.$executeRaw`insert into task_kpi_links ("taskId", "platformId", "userId", "kpiId", "assignmentId", brand, "deliverablesCount", "deliverablesNote", links)
    values (${taskId}::uuid, ${platformId}::uuid, ${userId}::uuid, ${p.kpiId}::uuid, ${p.assignmentId}::uuid, ${p.brand}, ${p.deliverablesCount}, ${p.deliverablesNote}, ${p.links}::text[])`;
  for (const f of p.files) {
    await tx.$executeRaw`insert into task_kpi_files ("taskId", "platformId", "storageKey", "fileName", "mimeType", "fileSize", sha256)
      values (${taskId}::uuid, ${platformId}::uuid, ${f.storageKey}, ${f.fileName}, ${f.mimeType}, ${f.fileSize}, ${f.sha256})`;
  }
}

export type KpiInfo = {
  kpiId: string; kpiName: string; frequency: string; frequencyLabel: string; brand: string | null; deliverablesCount: number | null; deliverablesNote: string | null;
  links: string[]; files: { id: string; fileName: string; mimeType: string; fileSize: number }[];
};
/** The KPI details of these tasks (a task not in the map is not KPI-linked). One batched read. */
export async function kpiInfoFor(taskIds: string[]): Promise<Map<string, KpiInfo>> {
  const out = new Map<string, KpiInfo>();
  if (taskIds.length === 0 || !(await kpiReady())) return out;
  const [rows, files] = await Promise.all([
    prisma.$queryRaw<{ taskId: string; kpiId: string; name: string; frequency: string; brand: string | null; dc: number | null; dn: string | null; links: string[] }[]>`
      select l."taskId", l."kpiId", k.name, k.frequency, l.brand, l."deliverablesCount" as dc, l."deliverablesNote" as dn, l.links from task_kpi_links l join kpi_definitions k on k.id = l."kpiId" where l."taskId" = any(${taskIds}::uuid[])`,
    prisma.$queryRaw<{ id: string; taskId: string; fileName: string; mimeType: string; fileSize: number }[]>`select id, "taskId", "fileName", "mimeType", "fileSize" from task_kpi_files where "taskId" = any(${taskIds}::uuid[]) order by "createdAt"`,
  ]);
  const fby = new Map<string, KpiInfo["files"]>();
  for (const f of files) fby.set(f.taskId, [...(fby.get(f.taskId) ?? []), { id: f.id, fileName: f.fileName, mimeType: f.mimeType, fileSize: f.fileSize }]);
  for (const r of rows) out.set(r.taskId, { kpiId: r.kpiId, kpiName: r.name, frequency: r.frequency, frequencyLabel: L.FREQUENCY_LABEL[r.frequency as L.Frequency] ?? r.frequency, brand: r.brand, deliverablesCount: r.dc, deliverablesNote: r.dn, links: r.links ?? [], files: fby.get(r.taskId) ?? [] });
  return out;
}

/** Evidence of the KPI-linked tasks (for the repetitive-task detector). */
export async function evidenceFor(taskIds: string[]): Promise<Map<string, { kpiId: string; brand: string | null; linkKeys: string[]; fileHashes: string[] }>> {
  const out = new Map<string, { kpiId: string; brand: string | null; linkKeys: string[]; fileHashes: string[] }>();
  if (taskIds.length === 0 || !(await kpiReady())) return out;
  const [rows, files] = await Promise.all([
    prisma.$queryRaw<{ taskId: string; kpiId: string; brand: string | null; links: string[] }[]>`select "taskId", "kpiId", brand, links from task_kpi_links where "taskId" = any(${taskIds}::uuid[])`,
    prisma.$queryRaw<{ taskId: string; sha256: string }[]>`select "taskId", sha256 from task_kpi_files where "taskId" = any(${taskIds}::uuid[])`,
  ]);
  const hashes = new Map<string, string[]>();
  for (const f of files) hashes.set(f.taskId, [...(hashes.get(f.taskId) ?? []), f.sha256]);
  for (const r of rows) {
    const keys: string[] = [];
    for (const l of r.links ?? []) { try { keys.push(L.normalizeLink(l)); } catch { /* a stored link that no longer parses is simply not evidence */ } }
    out.set(r.taskId, { kpiId: r.kpiId, brand: r.brand, linkKeys: keys, fileHashes: hashes.get(r.taskId) ?? [] });
  }
  return out;
}

/** A supporting file, only to the owner or someone who may see that person's tasks. */
export async function readFile(viewerId: string, fileId: string) {
  if (!(await kpiReady())) throw new Error("NOT_FOUND");
  const f = (await prisma.$queryRaw<{ storageKey: string; fileName: string; mimeType: string; userId: string }[]>`select f."storageKey", f."fileName", f."mimeType", t."userId" from task_kpi_files f join daily_tasks t on t.id = f."taskId" where f.id = ${fileId}::uuid`)[0];
  if (!f) throw new Error("NOT_FOUND");
  if (f.userId !== viewerId) {
    // Only people who may review that person's tasks (managers: their team, HR/Admin: the companies they act on) or monitor them (supervisors).
    // A plain employee gets nothing: visibleUserIds would hand them their whole company, which is not a reason to open a colleague's proof.
    const v = await viewerOf(viewerId);
    const ids = canConfigure(v) ? await managedIds(v) : v.supervisor ? new Set(await visibleUserIds({ id: v.id, role: v.role, platformId: v.platformId })) : new Set<string>();
    if (!ids.has(f.userId)) throw new Error("NOT_FOUND");
  }
  return { buffer: await readStored(f.storageKey), fileName: f.fileName, mimeType: f.mimeType };
}

// ---------------------------------------------------------------------------
// Dashboards and history

type Row = { id: string; status: string; outcome: unknown; date: Date };
export async function summary(viewerId: string, q: { from?: unknown; to?: unknown; userId?: unknown }) {
  const v = await viewerOf(viewerId);
  const ctx = await userContext(viewerId);
  const today = iso(platformToday(ctx.timezone));
  const to = q.to ? iso(parseIsoDay(q.to)) : today;
  const from = q.from ? iso(parseIsoDay(q.from)) : new Date(Date.parse(to + "T00:00:00Z") - 29 * 86400000).toISOString().slice(0, 10);
  if (from > to) throw new Error("BAD_RANGE");
  if (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z") > 93 * 86400000) throw new Error("RANGE_TOO_LONG");
  if (!(await kpiReady())) return { ready: false, from, to, today, people: [] as never[], totals: null };

  // Whose figures: an employee sees only themselves; managers, HR, Admin and supervisors see the people they may already see.
  let ids: string[];
  if (v.role === "EMPLOYEE" && !v.supervisor) ids = [v.id];
  else {
    const allowed = new Set(await visibleUserIds({ id: v.id, role: v.role, platformId: v.platformId }));
    allowed.add(v.id);
    ids = q.userId ? (allowed.has(String(q.userId)) ? [String(q.userId)] : []) : [...allowed];
    if (q.userId && ids.length === 0) throw new Error("NOT_FOUND");
  }
  if (ids.length === 0) return { ready: true, from, to, today, people: [], totals: null };
  if (v.role === "EMPLOYEE" && !v.supervisor && q.userId && String(q.userId) !== v.id) throw new Error("NOT_FOUND");

  const [assigns, linkRows] = await Promise.all([
    prisma.$queryRaw<{ aid: string; userId: string; kid: string; name: string; frequency: string; active: boolean }[]>`select a.id as aid, a."userId", k.id as kid, k.name, k.frequency, (a.active and k.active) as active from kpi_assignments a join kpi_definitions k on k.id = a."kpiId" where a."userId" = any(${ids}::uuid[])`,
    prisma.$queryRaw<{ taskId: string; userId: string; kpiId: string; dc: number | null }[]>`select l."taskId", l."userId", l."kpiId", l."deliverablesCount" as dc from task_kpi_links l join daily_tasks t on t.id = l."taskId" where l."userId" = any(${ids}::uuid[]) and t.date between ${from}::date and ${to}::date`,
  ]);
  const taskRows = linkRows.length
    ? await prisma.dailyTask.findMany({
        where: { id: { in: linkRows.map((l) => l.taskId) }, status: { not: "CANCELLED" as never }, approvalStatus: { not: "REJECTED" as never }, ...(await activeTasks()) },
        select: { id: true, userId: true, status: true, outcome: true, date: true, completedAt: true },
      })
    : [];
  const tById = new Map<string, Row>(taskRows.map((t) => [t.id, { id: t.id, status: String(t.status), outcome: t.outcome, date: t.date }]));
  const [stars, timers] = await Promise.all([starsFor(taskRows.map((t) => ({ id: t.id, outcome: t.outcome }))), timersFor(taskRows.map((t) => ({ id: t.id, userId: t.userId, status: t.status, completedAt: t.completedAt })))]);
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, employeeCode: true } })).map((u) => [u.id, u]));
  const sched = assigns.length
    ? await prisma.$queryRaw<{ aid: string; d: Date }[]>`select "assignmentId" as aid, "scheduledFor" as d from kpi_schedules where "assignmentId" = any(${assigns.map((a) => a.aid)}::uuid[]) and "scheduledFor" between ${from}::date and ${to}::date`
    : [];

  type Act = L.ActivityLite & { kpiId: string };
  const acts: (Act & { userId: string })[] = [];
  for (const l of linkRows) {
    const t = tById.get(l.taskId);
    if (!t) continue; // rejected, cancelled or deleted: not an activity
    acts.push({ userId: l.userId, kpiId: l.kpiId, date: iso(t.date), status: t.status, partial: t.status === "COMPLETED" && String(t.outcome ?? "") === "PARTIALLY_COMPLETED", deliverables: l.dc, rating: stars.get(l.taskId) ?? null, activeSeconds: timers.get(l.taskId)?.activeSeconds ?? 0 });
  }

  const people = ids.map((uid) => {
    const u = names.get(uid);
    const mine = assigns.filter((a) => a.userId === uid);
    const myActs = acts.filter((a) => a.userId === uid);
    const perKpi = mine.map((a) => {
      const list = myActs.filter((x) => x.kpiId === a.kid);
      const dates = sched.filter((s) => s.aid === a.aid).map((s) => iso(s.d));
      const scheduled: L.ScheduleLite[] = dates.map((d) => ({ scheduledFor: d, done: list.some((x) => x.date === d && x.status === "COMPLETED" && !x.partial), partial: list.some((x) => x.date === d && x.partial) }));
      const days = new Map<string, L.ActivityLite[]>(), weeks = new Map<string, L.ActivityLite[]>(), months = new Map<string, L.ActivityLite[]>();
      for (const x of list) {
        days.set(x.date, [...(days.get(x.date) ?? []), x]);
        weeks.set(L.weekKey(x.date), [...(weeks.get(L.weekKey(x.date)) ?? []), x]);
        months.set(L.monthKey(x.date), [...(months.get(L.monthKey(x.date)) ?? []), x]);
      }
      const hist = (m: Map<string, L.ActivityLite[]>) => [...m.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([key, rows]) => ({ key, ...L.countActivities(rows) }));
      return {
        assignmentId: a.aid, kpiId: a.kid, name: a.name, frequency: a.frequency, frequencyLabel: L.FREQUENCY_LABEL[a.frequency as L.Frequency] ?? a.frequency, active: a.active,
        ...L.countActivities(list),
        // Informational only: days with at least one linked task. A Daily KPI with no task on a day is "no activity recorded", never a penalty.
        daysWithActivity: days.size, lastActivityDate: list.length ? list.map((x) => x.date).sort().at(-1)! : null,
        // Only an AS_SCHEDULED KPI can be pending, and only for dates a manager scheduled.
        scheduledDates: a.frequency === "AS_SCHEDULED" ? scheduled.length : 0,
        pendingScheduled: a.frequency === "AS_SCHEDULED" ? L.pendingScheduled(scheduled, today) : [],
        history: { daily: hist(days), weekly: hist(weeks), monthly: hist(months) },
      };
    });
    const total = L.countActivities(myActs);
    return {
      userId: uid, name: u ? `${u.firstName} ${u.lastName}`.trim() : "", code: u?.employeeCode ?? null,
      assignedKpis: mine.filter((a) => a.active).length, ...total,
      pendingScheduledCount: perKpi.reduce((s, k) => s + k.pendingScheduled.length, 0),
      kpis: perKpi,
    };
  }).filter((p) => p.kpis.length > 0 || p.activities > 0);

  const all = acts;
  return { ready: true, from, to, today, people, totals: { people: people.length, assignedKpis: people.reduce((s, p) => s + p.assignedKpis, 0), ...L.countActivities(all), pendingScheduled: people.reduce((s, p) => s + p.pendingScheduledCount, 0) } };
}
