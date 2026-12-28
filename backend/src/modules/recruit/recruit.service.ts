// RECRUIT CRM: the database side. Raw SQL on the new recruit_* tables (migration 20261229100000_recruit_crm); nothing else is touched.
//
// Who may do what (decided HERE on every call, from the database, never from the screen):
//   HR         every candidate, job, recruiter and template of the companies they act on (company access rule), and the only ones who may
//              manage recruiters and jobs, import, reassign, edit wording and send a selected candidate to onboarding.
//   Recruiter  an ordinary active employee flagged by HR. Sees and works ONLY the candidates assigned to them. Anything else answers NOT_FOUND.
//   Everyone else (managers, other employees, Admin): nothing.
// Before the migration every function answers FEATURES_NOT_READY (the app is otherwise unchanged).

import crypto from "node:crypto";
import readXlsxFile from "read-excel-file/node";
import { prisma } from "../../lib/prisma.js";
import { accessFor, assertCompany, deciderIdsForCompany, type Access } from "../../lib/companyAccess.js";
import { notifyUsers } from "../../lib/notify.js";
import { auditNote } from "../../lib/auditContext.js";
import { saveUpload, readStored, deleteStored, contentTypeFor } from "../../lib/storage.js";
import { sendMail, mailDomain } from "../../lib/mailer.js";
import { zonedToUtc } from "../../lib/dates.js";
import { parseCsv, cellToPlain, isBlank, type Cell } from "../admin/employeeImport.service.js";
import { createHire } from "../onboarding/onboarding.service.js";
import { sendWelcome } from "../onboarding/onboarding.mail.js";
import {
  DEFAULT_TEMPLATES, DISPOSITIONS, STAGES, TEMPLATE_KEYS, TEMPLATE_LABEL, QUESTIONS, bodyToHtml, canLogCall, checkMeetingLink, checkRow, cleanAnswers, distribute,
  emailKey, EMAIL_OK, fillTemplate, findHeaderRow, isDisposition, isQuestionnaireComplete, isTemplateKey, mapHeaders, needsCallback, phoneKey, stageAfterCall,
  unknownPlaceholders, validPhone, groupKey, hasSheetExtras, resolveRole, sheetAnswers, norm, type SheetRow, type Stage, type TemplateKey, type TemplateVars,
} from "./recruit.logic.js";

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 3000;
const MAX_CV_BYTES = 5 * 1024 * 1024;
const CV_TYPES = new Set(["application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);
const OPEN_STAGES = ["NEW", "CALLING", "SHORTLISTED", "INTERVIEW"];

type Row = Record<string, unknown>;
const q = <T = Row>(sql: string, ...params: unknown[]) => prisma.$queryRawUnsafe<T[]>(sql, ...params);
const x = (sql: string, ...params: unknown[]) => prisma.$executeRawUnsafe(sql, ...params);
const ISO = (c: string) => `to_char(${c}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const NOW_UTC = `(now() at time zone 'utc')`;
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const clip = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

// ---------------------------------------------------------------------------
// READY CHECK (the migration may not be applied yet)
// ---------------------------------------------------------------------------
let ready: boolean | null = null;
let checkedAt = 0;
let checking: Promise<boolean> | null = null;
export async function recruitReady(): Promise<boolean> {
  if (ready === true) return true;
  if (checking) return checking; // share a check already running, never tell a second caller "not ready" while the first is in flight
  if (ready === false && Date.now() - checkedAt < 15_000) return false;
  checking = (async () => {
    try {
      const r = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int n from pg_class where relname = 'recruit_candidates' and relkind = 'r' and relnamespace = current_schema()::regnamespace`;
      ready = (r[0]?.n ?? 0) === 1;
    } catch {
      ready = false;
    }
    checkedAt = Date.now();
    return ready;
  })().finally(() => { checking = null; });
  return checking;
}
async function needReady() {
  if (!(await recruitReady())) throw new Error("FEATURES_NOT_READY");
}

// ---------------------------------------------------------------------------
// WHO IS ASKING
// ---------------------------------------------------------------------------
export type Ctx = { id: string; role: string; platformId: string; name: string; email: string; isHr: boolean; isRecruiter: boolean; access: Access };

async function ctxOf(userId: string): Promise<Ctx> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, status: true, platformId: true, firstName: true, lastName: true, email: true } });
  if (!u || String(u.status) !== "ACTIVE") throw new Error("FORBIDDEN");
  const role = String(u.role);
  const isHr = role === "HR";
  let isRecruiter = false;
  if (!isHr && role !== "ADMIN" && (await recruitReady())) {
    const r = await q<{ n: number }>(`select count(*)::int n from recruiters where "userId" = $1::uuid and "isActive" = true`, userId);
    isRecruiter = (r[0]?.n ?? 0) > 0;
  }
  const access: Access = isHr ? await accessFor(userId) : { all: false, ids: [u.platformId] };
  return { id: u.id, role, platformId: u.platformId, name: `${u.firstName} ${u.lastName}`.trim(), email: u.email, isHr, isRecruiter, access };
}
async function staff(userId: string): Promise<Ctx> {
  await needReady();
  const c = await ctxOf(userId);
  if (!c.isHr && !c.isRecruiter) throw new Error("FORBIDDEN");
  return c;
}
async function hr(userId: string): Promise<Ctx> {
  await needReady();
  const c = await ctxOf(userId);
  if (!c.isHr) throw new Error("FORBIDDEN");
  return c;
}

/** The first thing every screen asks: may this person use the CRM, and as what? Never throws for "no". */
export async function me(userId: string) {
  const ok = await recruitReady();
  const c = await ctxOf(userId).catch(() => null);
  if (!c) return { ready: ok, allowed: false, isHr: false, isRecruiter: false, companies: [] as { id: string; name: string }[] };
  let companies: { id: string; name: string }[] = [];
  if (c.isHr) {
    companies = await prisma.platform.findMany({ where: { isActive: true, ...(c.access.all ? {} : { id: { in: c.access.ids } }) }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  }
  return { ready: ok, allowed: ok && (c.isHr || c.isRecruiter), isHr: c.isHr, isRecruiter: c.isRecruiter, companies, defaultCompanyId: c.platformId };
}

/** The "sheetData" column (migration 20261230100000) may not exist yet: until it does, nothing reads or writes it and everything else works as before. */
let sheetCol: boolean | null = null;
let sheetColAt = 0;
async function sheetDataReady(): Promise<boolean> {
  if (sheetCol === true) return true;
  if (sheetCol === false && Date.now() - sheetColAt < 15_000) return false;
  try {
    const r = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int n from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relname = 'recruit_candidates' and a.attname = 'sheetData' and not a.attisdropped and c.relnamespace = current_schema()::regnamespace`;
    sheetCol = (r[0]?.n ?? 0) === 1;
  } catch { sheetCol = false; }
  sheetColAt = Date.now();
  return sheetCol;
}

// ---------------------------------------------------------------------------
// RECRUITERS (HR)
// ---------------------------------------------------------------------------
const scopeIds = (c: Ctx) => (c.access.all ? null : c.access.ids);

export async function listRecruiters(userId: string) {
  const c = await hr(userId);
  const ids = scopeIds(c);
  const rows = await q(
    `select r."userId" as id, trim(u."firstName" || ' ' || u."lastName") as name, u."employeeCode", u.email, u.designation, r."isActive", p.name as company, r."platformId",
            count(c.id)::int as assigned,
            count(c.id) filter (where c.stage in ('NEW','CALLING','SHORTLISTED','INTERVIEW'))::int as open
     from recruiters r join users u on u.id = r."userId" join platforms p on p.id = r."platformId"
     left join recruit_candidates c on c."assigneeId" = r."userId"
     where ($1::uuid[] is null or r."platformId" = any($1::uuid[]))
     group by r."userId", u."firstName", u."lastName", u."employeeCode", u.email, u.designation, r."isActive", p.name, r."platformId"
     order by r."isActive" desc, name asc`,
    ids,
  );
  return { recruiters: rows };
}

/** Employees HR could flag as recruiters: active, Employee or Manager role, in a company HR acts on, not already a recruiter. */
export async function recruiterCandidates(userId: string, search: string) {
  const c = await hr(userId);
  const ids = scopeIds(c);
  const s = clip(search, 60);
  const rows = await q(
    `select u.id, trim(u."firstName" || ' ' || u."lastName") as name, u."employeeCode", u.designation, p.name as company
     from users u join platforms p on p.id = u."platformId"
     where u.status = 'ACTIVE' and u.role in ('EMPLOYEE','MANAGER') and ($1::uuid[] is null or u."platformId" = any($1::uuid[]))
       and not exists (select 1 from recruiters r where r."userId" = u.id)
       and ($2 = '' or (u."firstName" || ' ' || u."lastName") ilike $3 or u."employeeCode" ilike $3)
     order by name asc limit 30`,
    ids, s, like(s),
  );
  return { people: rows };
}

export async function addRecruiter(userId: string, personId: string) {
  const c = await hr(userId);
  const u = await prisma.user.findUnique({ where: { id: personId }, select: { id: true, platformId: true, status: true, role: true, firstName: true, lastName: true } });
  if (!u) throw new Error("NOT_FOUND");
  assertCompany(c.access, u.platformId);
  if (String(u.status) !== "ACTIVE") throw new Error("NOT_ACTIVE");
  if (!["EMPLOYEE", "MANAGER"].includes(String(u.role))) throw new Error("BAD_RECRUITER_ROLE");
  await x(`insert into recruiters ("userId","platformId","isActive","createdById") values ($1::uuid,$2::uuid,true,$3::uuid)
           on conflict ("userId") do update set "isActive" = true`, u.id, u.platformId, c.id);
  auditNote({ module: "Recruitment", action: "PERMISSION", summary: `Made ${u.firstName} ${u.lastName} a recruiter`, targetUserId: u.id, recordType: "User", recordId: u.id });
  await notifyUsers({ platformId: u.platformId, userIds: [u.id], type: "RECRUIT_ADDED", title: "You are now a recruiter", body: "HR added you to the Recruit CRM. Candidates assigned to you appear there.", link: "/dashboard/recruit/candidates", dedupeKey: `recruit:added:${u.id}:${Date.now() >> 12}` });
  return { ok: true };
}

export async function setRecruiterActive(userId: string, personId: string, active: boolean) {
  const c = await hr(userId);
  const r = await q<{ platformId: string }>(`select "platformId" from recruiters where "userId" = $1::uuid`, personId);
  if (!r[0]) throw new Error("NOT_FOUND");
  assertCompany(c.access, r[0].platformId);
  await x(`update recruiters set "isActive" = $2 where "userId" = $1::uuid`, personId, active);
  const open = await q<{ n: number }>(`select count(*)::int n from recruit_candidates where "assigneeId" = $1::uuid and stage in ('NEW','CALLING','SHORTLISTED','INTERVIEW')`, personId);
  auditNote({ module: "Recruitment", action: "PERMISSION", summary: active ? "Re-activated a recruiter" : "Switched a recruiter off", targetUserId: personId, recordType: "User", recordId: personId });
  return { ok: true, openCandidates: open[0]?.n ?? 0 };
}

// ---------------------------------------------------------------------------
// JOB ROLES
// ---------------------------------------------------------------------------
export async function listJobs(userId: string) {
  const c = await staff(userId);
  const stageCounts = STAGES.map((s) => `count(c.id) filter (where c.stage = '${s}')::int as "${s}"`).join(", ");
  const rows = await q(
    `select j.id, j.title, j.description, j.status, j."platformId", p.name as company, ${ISO(`j."createdAt"`)} as "createdAt", count(c.id)::int as total, ${stageCounts}
     from recruit_jobs j join platforms p on p.id = j."platformId"
     left join recruit_candidates c on c."jobId" = j.id ${c.isHr ? "" : `and c."assigneeId" = $2::uuid`}
     where ($1::uuid[] is null or j."platformId" = any($1::uuid[]))
       ${c.isHr ? "" : `and exists (select 1 from recruit_candidates m where m."jobId" = j.id and m."assigneeId" = $2::uuid)`}
     group by j.id, p.name order by j.status asc, j."createdAt" desc`,
    ...(c.isHr ? [scopeIds(c)] : [[c.platformId], c.id]),
  );
  return { jobs: rows };
}

export async function createJob(userId: string, b: Row) {
  const c = await hr(userId);
  const title = clip(b.title, 120);
  if (title.length < 2) throw new Error("TITLE_REQUIRED");
  const description = clip(b.description, 4000) || null;
  const platformId = String(b.platformId ?? c.platformId);
  assertCompany(c.access, platformId);
  const dup = await q<{ n: number }>(`select count(*)::int n from recruit_jobs where "platformId" = $1::uuid and lower(title) = lower($2) and status = 'OPEN'`, platformId, title);
  if ((dup[0]?.n ?? 0) > 0) throw new Error("JOB_EXISTS");
  const r = await q<{ id: string }>(`insert into recruit_jobs ("platformId", title, description, "createdById") values ($1::uuid,$2,$3,$4::uuid) returning id`, platformId, title, description, c.id);
  auditNote({ module: "Recruitment", action: "CREATE", summary: `Created the job role "${title}"`, recordType: "RecruitJob", recordId: r[0].id });
  return { id: r[0].id };
}

export async function updateJob(userId: string, jobId: string, b: Row) {
  const c = await hr(userId);
  const j = await q<{ platformId: string; title: string }>(`select "platformId", title from recruit_jobs where id = $1::uuid`, jobId);
  if (!j[0]) throw new Error("NOT_FOUND");
  assertCompany(c.access, j[0].platformId);
  const sets: string[] = [];
  const params: unknown[] = [jobId];
  if (b.title !== undefined) {
    const t = clip(b.title, 120);
    if (t.length < 2) throw new Error("TITLE_REQUIRED");
    params.push(t); sets.push(`title = $${params.length}`);
  }
  if (b.description !== undefined) { params.push(clip(b.description, 4000) || null); sets.push(`description = $${params.length}`); }
  if (b.status !== undefined) {
    if (b.status !== "OPEN" && b.status !== "CLOSED") throw new Error("BAD_STATUS");
    params.push(b.status); sets.push(`status = $${params.length}`);
  }
  if (!sets.length) throw new Error("NOTHING_TO_SAVE");
  await x(`update recruit_jobs set ${sets.join(", ")}, "updatedAt" = ${NOW_UTC} where id = $1::uuid`, ...params);
  auditNote({ module: "Recruitment", action: "UPDATE", summary: `Changed the job role "${j[0].title}"`, recordType: "RecruitJob", recordId: jobId });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// IMPORT (preview, then commit)
// ---------------------------------------------------------------------------
type Parsed = { rows: { rowNumber: number; r: SheetRow; all: Record<string, string> }[]; mapped: string[]; sheet: string; columns: number };

async function parseSheet(fileName: string, contentBase64: string): Promise<Parsed> {
  const buf = Buffer.from(String(contentBase64 ?? ""), "base64");
  if (buf.length === 0) throw new Error("EMPTY_FILE");
  if (buf.length > MAX_IMPORT_BYTES) throw new Error("FILE_TOO_LARGE");
  const name = String(fileName ?? "").toLowerCase();
  let sheets: { sheet: string; data: Cell[][] }[];
  if (name.endsWith(".xlsx")) {
    if (!(buf[0] === 0x50 && buf[1] === 0x4b)) throw new Error("NOT_XLSX");
    try {
      const raw = (await readXlsxFile(buf, { trim: false } as never)) as unknown as { sheet: string; data: unknown[][] }[];
      sheets = raw.map((s) => ({ sheet: s.sheet, data: s.data.map((r) => r.map(cellToPlain)) }));
    } catch {
      throw new Error("UNREADABLE_FILE");
    }
  } else if (name.endsWith(".csv")) {
    sheets = [{ sheet: "CSV", data: parseCsv(buf.toString("utf8")) }];
  } else throw new Error("UNSUPPORTED_FILE");

  const chosen = sheets.find((s) => findHeaderRow(s.data) >= 0);
  if (!chosen) throw new Error("NO_HEADER_ROW");
  const hi = findHeaderRow(chosen.data);
  const map = mapHeaders(chosen.data[hi] ?? []);
  const get = (cells: Cell[], i: number | undefined) => {
    if (i === undefined) return "";
    const v = cells[i];
    // a phone typed as a number loses nothing here: whole numbers are written without exponent or decimals
    return v === null || v === undefined ? "" : typeof v === "number" ? String(v) : String(v).trim();
  };
  // Every column of the sheet, under its own heading, so nothing in the file is lost (a repeated heading gets " (2)", a blank heading is skipped).
  const labels: (string | null)[] = [];
  const seenLabel = new Map<string, number>();
  (chosen.data[hi] ?? []).slice(0, 60).forEach((h) => {
    const t = String(h ?? "").trim().slice(0, 80);
    if (!t) { labels.push(null); return; }
    const n = (seenLabel.get(t.toLowerCase()) ?? 0) + 1;
    seenLabel.set(t.toLowerCase(), n);
    labels.push(n === 1 ? t : `${t} (${n})`);
  });
  const rows: Parsed["rows"] = [];
  chosen.data.slice(hi + 1).forEach((cells, i) => {
    if (cells.every((cell) => isBlank(cell as Cell))) return;
    const all: Record<string, string> = {};
    labels.forEach((label, ci) => { if (label && !isBlank(cells[ci] as Cell)) all[label] = clip(get(cells, ci), 1000); });
    rows.push({
      rowNumber: hi + 2 + i,
      all,
      r: {
        name: clip(get(cells, map.name), 200), phone: clip(get(cells, map.phone), 40), email: clip(get(cells, map.email), 200), location: clip(get(cells, map.location), 200),
        currentCompany: clip(get(cells, map.currentCompany), 200), experience: clip(get(cells, map.experience), 200), cvLink: clip(get(cells, map.cvLink), 500),
        jobTitle: clip(get(cells, map.jobTitle), 160), jobCompany: clip(get(cells, map.jobCompany), 160),
        currentCtc: clip(get(cells, map.currentCtc), 100), expectedCtc: clip(get(cells, map.expectedCtc), 100), noticePeriod: clip(get(cells, map.noticePeriod), 100), remarks: clip(get(cells, map.remarks), 1000),
      },
    });
  });
  if (rows.length === 0) throw new Error("NO_ROWS");
  if (rows.length > MAX_IMPORT_ROWS) throw new Error("TOO_MANY_ROWS");
  return { rows, mapped: Object.keys(map), sheet: chosen.sheet, columns: labels.filter(Boolean).length };
}

// ---- which job role each row belongs to ----
type OpenJob = { id: string; title: string; platformId: string; company: string };
type RoleGroup = {
  key: string; title: string; companyText: string; count: number;
  status: "MATCHED" | "MISSING" | "AMBIGUOUS_JOB" | "NO_TITLE"; jobId: string | null;
  jobOptions: { id: string; title: string; company: string }[]; companyOptions: { id: string; name: string }[];
};

/** Reads the companies and open job roles HR can reach, and works out what every (title, company) pair in the file means. Nothing is created here. */
async function resolveGroups(c: Ctx, parsed: Parsed, defaultJob: OpenJob | null) {
  const ids = scopeIds(c);
  const platforms = await q<{ id: string; name: string; slug: string }>(`select id, name, slug from platforms where "isActive" = true and ($1::uuid[] is null or id = any($1::uuid[])) order by name asc`, ids);
  const jobs = await q<OpenJob>(
    `select j.id, j.title, j."platformId", p.name as company from recruit_jobs j join platforms p on p.id = j."platformId" where j.status = 'OPEN' and ($1::uuid[] is null or j."platformId" = any($1::uuid[]))`, ids,
  );
  const byKey = new Map<string, RoleGroup>();
  const rowKey = new Map<number, string>();
  for (const { rowNumber, r } of parsed.rows) {
    const hasTitle = !!norm(r.jobTitle ?? "");
    const key = hasTitle ? groupKey(r.jobTitle ?? "", r.jobCompany ?? "") : defaultJob ? "~default" : "~";
    rowKey.set(rowNumber, key);
    let g = byKey.get(key);
    if (!g) {
      let res: ReturnType<typeof resolveRole>;
      if (!hasTitle && defaultJob) res = { status: "MATCHED", jobId: defaultJob.id, jobOptions: [], companyOptions: [] };
      else res = resolveRole(r.jobTitle ?? "", r.jobCompany ?? "", platforms, jobs.map((j) => ({ id: j.id, title: j.title, platformId: j.platformId })));
      const nameOf = (pid: string) => platforms.find((p) => p.id === pid)?.name ?? "";
      g = {
        key, title: hasTitle ? (r.jobTitle ?? "") : defaultJob?.title ?? "", companyText: hasTitle ? (r.jobCompany ?? "") : "", count: 0,
        status: res.status, jobId: res.jobId,
        jobOptions: res.jobOptions.map((j) => ({ id: j.id, title: j.title, company: nameOf(j.platformId) })),
        companyOptions: res.companyOptions.map((p) => ({ id: p.id, name: p.name })),
      };
      byKey.set(key, g);
    }
    g.count++;
  }
  return { groups: [...byKey.values()], rowKey, platforms, jobs };
}

type Checked = { rowNumber: number; r: SheetRow; all: Record<string, string>; status: "VALID" | "INVALID" | "DUPLICATE_IN_FILE" | "ALREADY_IN_JOB"; problems: string[]; key: string; jobId: string | null };

/** Row checks. The same person may apply to different roles, so "already there" and "repeated" are judged inside one job role (or one role group while the role does not exist yet). */
async function checkImport(parsed: Parsed, rowKey: Map<number, string>, jobOfKey: Map<string, string | null>): Promise<Checked[]> {
  const jobIds = [...new Set([...jobOfKey.values()].filter(Boolean))] as string[];
  const pk = parsed.rows.map((x0) => phoneKey(x0.r.phone)).filter(Boolean) as string[];
  const ek = parsed.rows.map((x0) => emailKey(x0.r.email)).filter(Boolean) as string[];
  const existing = jobIds.length
    ? await q<{ jobId: string; phoneKey: string | null; emailKey: string | null }>(
        `select "jobId", "phoneKey", "emailKey" from recruit_candidates where "jobId" = any($1::uuid[]) and ("phoneKey" = any($2::text[]) or "emailKey" = any($3::text[]))`, jobIds, pk, ek)
    : [];
  const havePhone = new Set(existing.filter((e) => e.phoneKey).map((e) => `${e.jobId}|${e.phoneKey}`));
  const haveEmail = new Set(existing.filter((e) => e.emailKey).map((e) => `${e.jobId}|${e.emailKey}`));
  const seenPhone = new Set<string>();
  const seenEmail = new Set<string>();
  return parsed.rows.map(({ rowNumber, r, all }) => {
    const key = rowKey.get(rowNumber) ?? "~";
    const jobId = jobOfKey.get(key) ?? null;
    const problems = checkRow(r).map((p) => p.message);
    if (problems.length) return { rowNumber, r, all, status: "INVALID" as const, problems, key, jobId };
    const p = phoneKey(r.phone);
    const e = emailKey(r.email);
    if (jobId && ((p && havePhone.has(`${jobId}|${p}`)) || (e && haveEmail.has(`${jobId}|${e}`)))) return { rowNumber, r, all, status: "ALREADY_IN_JOB" as const, problems: ["Already a candidate for this job (same phone or email)."], key, jobId };
    if ((p && seenPhone.has(`${key}|${p}`)) || (e && seenEmail.has(`${key}|${e}`))) return { rowNumber, r, all, status: "DUPLICATE_IN_FILE" as const, problems: ["The same phone or email appears earlier in this file for the same role."], key, jobId };
    if (p) seenPhone.add(`${key}|${p}`);
    if (e) seenEmail.add(`${key}|${e}`);
    return { rowNumber, r, all, status: "VALID" as const, problems: [], key, jobId };
  });
}

async function jobFor(c: Ctx, jobId: string) {
  const j = await q<{ id: string; title: string; platformId: string; status: string }>(`select id, title, "platformId", status from recruit_jobs where id = $1::uuid`, jobId);
  if (!j[0]) throw new Error("NOT_FOUND");
  assertCompany(c.access, j[0].platformId);
  return j[0];
}

/** Active recruiters HR may hand candidates to: every company HR acts on. A recruiter works for the whole organisation, whatever company the job belongs to. */
async function recruiterLoads(access: Access) {
  return q<{ id: string; name: string; load: number; platformId: string; company: string }>(
    `select r."userId" as id, trim(u."firstName" || ' ' || u."lastName") as name, r."platformId", p.name as company,
            (select count(*)::int from recruit_candidates c where c."assigneeId" = r."userId" and c.stage in ('NEW','CALLING','SHORTLISTED','INTERVIEW')) as load
     from recruiters r join users u on u.id = r."userId" join platforms p on p.id = r."platformId"
     where ($1::uuid[] is null or r."platformId" = any($1::uuid[])) and r."isActive" = true and u.status = 'ACTIVE' order by name asc`,
    access.all ? null : access.ids,
  );
}

/** The optional default role (for rows with no job title). It must be open and in a company HR acts on. */
async function defaultJobOf(c: Ctx, jobId: unknown): Promise<OpenJob | null> {
  if (jobId === undefined || jobId === null || jobId === "") return null;
  const j = await jobFor(c, String(jobId));
  if (j.status !== "OPEN") throw new Error("JOB_CLOSED");
  const p = await prisma.platform.findUnique({ where: { id: j.platformId }, select: { name: true } });
  return { id: j.id, title: j.title, platformId: j.platformId, company: p?.name ?? "" };
}

export async function importPreview(userId: string, b: Row) {
  const c = await hr(userId);
  const def = await defaultJobOf(c, b.jobId);
  const parsed = await parseSheet(String(b.fileName ?? ""), String(b.contentBase64 ?? ""));
  const { groups, rowKey } = await resolveGroups(c, parsed, def);
  const jobOfKey = new Map(groups.map((g) => [g.key, g.jobId] as const));
  const checked = await checkImport(parsed, rowKey, jobOfKey);
  const count = (s: Checked["status"]) => checked.filter((r) => r.status === s).length;
  return {
    job: def ? { id: def.id, title: def.title } : null,
    columnsFound: parsed.mapped,
    hasJobTitle: parsed.mapped.includes("jobTitle"),
    columnsInFile: parsed.columns,
    keepsAllColumns: await sheetDataReady(),
    groups,
    counts: { total: checked.length, valid: count("VALID"), invalid: count("INVALID"), duplicateInFile: count("DUPLICATE_IN_FILE"), alreadyInJob: count("ALREADY_IN_JOB") },
    // the first 500 rows are shown; the counts above cover the whole file
    rows: checked.slice(0, 500).map((r) => ({ rowNumber: r.rowNumber, status: r.status, problems: r.problems, name: r.r.name, phone: r.r.phone, email: r.r.email, location: r.r.location, groupKey: r.key, jobTitle: r.r.jobTitle ?? "", jobCompany: r.r.jobCompany ?? "", experience: r.r.experience, currentCtc: r.r.currentCtc ?? "", expectedCtc: r.r.expectedCtc ?? "", noticePeriod: r.r.noticePeriod ?? "", remarks: r.r.remarks ?? "" })),
    recruiters: await recruiterLoads(c.access),
  };
}

export async function importCommit(userId: string, b: Row) {
  const c = await hr(userId);
  const def = await defaultJobOf(c, b.jobId);
  const wanted = Array.isArray(b.recruiterIds) ? [...new Set(b.recruiterIds.map(String))] : [];
  if (wanted.length === 0) throw new Error("NO_RECRUITERS");
  const pool = (await recruiterLoads(c.access)).filter((r) => wanted.includes(r.id));
  if (pool.length !== wanted.length) throw new Error("BAD_RECRUITERS"); // an id that is not an active recruiter HR can reach
  const exclude = new Set(Array.isArray(b.excludeRows) ? b.excludeRows.map(Number) : []);
  const choices = (b.groups && typeof b.groups === "object" ? b.groups : {}) as Record<string, { skip?: boolean; jobId?: string; platformId?: string }>;

  const parsed = await parseSheet(String(b.fileName ?? ""), String(b.contentBase64 ?? ""));
  const { groups, rowKey, platforms } = await resolveGroups(c, parsed, def);

  // Decide, for every role in the file, where its rows go. Nothing is guessed: a role that is not matched needs an explicit choice from HR.
  type Target = { skip: true } | { jobId: string } | { create: { platformId: string; title: string } };
  const target = new Map<string, Target>();
  for (const g of groups) {
    const ch = choices[g.key] ?? {};
    if (ch.skip === true) { target.set(g.key, { skip: true }); continue; }
    if (ch.jobId) {
      const j = await jobFor(c, String(ch.jobId));
      if (j.status !== "OPEN") throw new Error("JOB_CLOSED");
      target.set(g.key, { jobId: j.id });
    } else if (g.status === "MATCHED" && g.jobId) target.set(g.key, { jobId: g.jobId });
    else if (g.status === "MISSING" && ch.platformId) {
      assertCompany(c.access, String(ch.platformId));
      if (!platforms.some((p) => p.id === String(ch.platformId))) throw new Error("BAD_ROLE_CHOICE");
      target.set(g.key, { create: { platformId: String(ch.platformId), title: clip(g.title, 120) } });
    } else throw new Error("NEED_ROLE_CHOICE");
  }
  const jobOfKey = new Map<string, string | null>([...target].map(([k, t]) => [k, "jobId" in t ? t.jobId : null] as const));
  const checked = (await checkImport(parsed, rowKey, jobOfKey)).filter((r) => r.status === "VALID" && !exclude.has(r.rowNumber) && !("skip" in (target.get(r.key) ?? {})));
  if (checked.length === 0) throw new Error("NOTHING_TO_IMPORT");

  // Equal sharing WITHIN each role: roles are shared one after another, each recruiter's running total counting what they already got from earlier roles.
  const loads = new Map(pool.map((r) => [r.id, r.load]));
  const ownerOf = new Map<number, string>();
  for (const g of groups) {
    const rows = checked.filter((r) => r.key === g.key);
    if (rows.length === 0) continue;
    const owners = distribute(rows.length, pool.map((r) => ({ id: r.id, load: loads.get(r.id) ?? 0 })));
    rows.forEach((r, i) => ownerOf.set(r.rowNumber, owners[i]));
    for (const o of owners) loads.set(o, (loads.get(o) ?? 0) + 1);
  }

  const storeSheet = await sheetDataReady();
  const importId = crypto.randomUUID();
  const inserted: { id: string; assigneeId: string; jobId: string; jobTitle: string; company: string; row: Checked }[] = [];
  const createdRoles: { title: string; company: string }[] = [];
  await prisma.$transaction(async (tx) => {
    // resolve (and create, when HR chose that) every job role first
    const jobInfo = new Map<string, { id: string; platformId: string; title: string; company: string }>();
    for (const [key, t] of target) {
      if ("skip" in t) continue;
      if ("jobId" in t) {
        const r = await tx.$queryRawUnsafe<{ id: string; platformId: string; title: string; company: string }[]>(`select j.id, j."platformId", j.title, p.name as company from recruit_jobs j join platforms p on p.id = j."platformId" where j.id = $1::uuid`, t.jobId);
        jobInfo.set(key, r[0]);
      } else {
        // an open role with that title in that company may have been made a moment ago: use it instead of making a twin
        const have = await tx.$queryRawUnsafe<{ id: string; platformId: string; title: string; company: string }[]>(
          `select j.id, j."platformId", j.title, p.name as company from recruit_jobs j join platforms p on p.id = j."platformId" where j."platformId" = $1::uuid and j.status = 'OPEN' and lower(regexp_replace(j.title, '[^a-zA-Z0-9]', '', 'g')) = lower(regexp_replace($2, '[^a-zA-Z0-9]', '', 'g')) limit 1`,
          t.create.platformId, t.create.title);
        if (have[0]) { jobInfo.set(key, have[0]); continue; }
        const made = await tx.$queryRawUnsafe<{ id: string }[]>(`insert into recruit_jobs ("platformId", title, "createdById") values ($1::uuid,$2,$3::uuid) returning id`, t.create.platformId, t.create.title, c.id);
        const company = platforms.find((p) => p.id === t.create.platformId)?.name ?? "";
        jobInfo.set(key, { id: made[0].id, platformId: t.create.platformId, title: t.create.title, company });
        createdRoles.push({ title: t.create.title, company });
      }
    }
    for (const key of jobInfo.keys()) {
      const job = jobInfo.get(key)!;
      const mine = checked.filter((r) => r.key === key);
      for (let i = 0; i < mine.length; i += 200) {
        const part = mine.slice(i, i + 200);
        const ids: string[] = part.map(() => crypto.randomUUID());
        const rows = await tx.$queryRawUnsafe<{ id: string; assigneeId: string }[]>(
          `insert into recruit_candidates (id,"platformId","jobId","assigneeId",name,phone,"phoneKey",email,"emailKey",location,"currentCompany",experience,"cvLink","importId")
           select t.id, $1::uuid, $2::uuid, t.a, t.n, nullif(t.p,''), t.pk, nullif(t.e,''), t.ek, nullif(t.l,''), nullif(t.cc,''), nullif(t.ex,''), nullif(t.cv,''), $3::uuid
           from unnest($4::uuid[], $5::uuid[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[]) as t(id,a,n,p,pk,e,ek,l,cc,ex,cv)
           on conflict do nothing returning id, "assigneeId"`,
          job.platformId, job.id, importId, ids,
          part.map((r) => ownerOf.get(r.rowNumber)!),
          part.map((r) => r.r.name), part.map((r) => r.r.phone), part.map((r) => phoneKey(r.r.phone)), part.map((r) => r.r.email), part.map((r) => emailKey(r.r.email)),
          part.map((r) => r.r.location), part.map((r) => r.r.currentCompany), part.map((r) => r.r.experience), part.map((r) => r.r.cvLink),
        );
        for (const row of rows) {
          const k = ids.indexOf(row.id);
          inserted.push({ id: row.id, assigneeId: row.assigneeId, jobId: job.id, jobTitle: job.title, company: job.company, row: part[k] });
        }
      }
      const mineIns = inserted.filter((i) => i.jobId === job.id);
      if (mineIns.length && storeSheet) {
        // every column of the sheet row, exactly as written, kept on the candidate
        const withData = mineIns.filter((i) => Object.keys(i.row.all).length > 0);
        if (withData.length) {
          await tx.$executeRawUnsafe(
            `update recruit_candidates c set "sheetData" = t.d::jsonb from unnest($1::uuid[], $2::text[]) as t(id, d) where c.id = t.id`,
            withData.map((i) => i.id), withData.map((i) => JSON.stringify(i.row.all)),
          );
        }
      }
      if (mineIns.length) {
        await tx.$executeRawUnsafe(
          `insert into recruit_events ("candidateId","platformId","actorId",kind,note,data)
           select t.id, $1::uuid, $2::uuid, 'IMPORTED', $3, jsonb_build_object('assigneeId', t.a, 'importId', $4::text) from unnest($5::uuid[], $6::uuid[]) as t(id, a)`,
          job.platformId, c.id, `Imported for ${job.title}`, importId, mineIns.map((r) => r.id), mineIns.map((r) => r.assigneeId),
        );
        // what the sheet already knows (money, notice period, remarks) starts the questionnaire, so the recruiter does not ask twice
        const withExtras = mineIns.filter((i) => hasSheetExtras(i.row.r));
        if (withExtras.length) {
          const answers = withExtras.map((i) => sheetAnswers(i.row.r));
          await tx.$executeRawUnsafe(
            `insert into recruit_questionnaires ("candidateId", answers, "isComplete", "updatedById") select t.id, t.a::jsonb, t.done, $1::uuid from unnest($2::uuid[], $3::text[], $4::boolean[]) as t(id, a, done) on conflict do nothing`,
            c.id, withExtras.map((i) => i.id), answers.map((a) => JSON.stringify(a)), answers.map((a) => isQuestionnaireComplete(a)),
          );
        }
        const withRemark = mineIns.filter((i) => (i.row.r.remarks ?? "").trim());
        if (withRemark.length) {
          await tx.$executeRawUnsafe(
            `insert into recruit_events ("candidateId","platformId","actorId",kind,note) select t.id, $1::uuid, $2::uuid, 'NOTE', t.n from unnest($3::uuid[], $4::text[]) as t(id, n)`,
            job.platformId, c.id, withRemark.map((i) => i.id), withRemark.map((i) => `Remark in the sheet: ${(i.row.r.remarks ?? "").trim().slice(0, 500)}`),
          );
        }
      }
    }
  });

  const per = new Map<string, number>();
  for (const r of inserted) per.set(r.assigneeId, (per.get(r.assigneeId) ?? 0) + 1);
  for (const [rid, n] of per) {
    const roles = [...new Set(inserted.filter((i) => i.assigneeId === rid).map((i) => i.jobTitle))];
    await notifyUsers({ platformId: pool.find((p) => p.id === rid)?.platformId ?? c.platformId, userIds: [rid], type: "RECRUIT_ASSIGNED", title: `${n} new candidate${n === 1 ? "" : "s"} assigned to you`, body: `Job role${roles.length === 1 ? "" : "s"}: ${roles.join(", ")}`.slice(0, 300), link: "/dashboard/recruit/candidates", dedupeKey: `recruit:import:${importId}:${rid}` });
  }
  const perRole = new Map<string, { title: string; company: string; imported: number }>();
  for (const i of inserted) { const k = i.jobId; const e = perRole.get(k) ?? { title: i.jobTitle, company: i.company, imported: 0 }; e.imported++; perRole.set(k, e); }
  auditNote({ module: "Recruitment", action: "CREATE", summary: `Imported ${inserted.length} candidates for ${perRole.size} job role(s)${createdRoles.length ? `; created role(s): ${createdRoles.map((r) => r.title).join(", ")}` : ""}`, recordType: "RecruitJob", after: { importId, imported: inserted.length, skipped: parsed.rows.length - inserted.length, roles: [...perRole.values()] } });
  return {
    imported: inserted.length,
    skipped: parsed.rows.length - inserted.length,
    perRecruiter: pool.map((r) => ({ id: r.id, name: r.name, assigned: per.get(r.id) ?? 0 })),
    perRole: [...perRole.values()],
    createdRoles,
  };
}

// ---------------------------------------------------------------------------
// CANDIDATES
// ---------------------------------------------------------------------------
const CAND_SELECT = `
  c.id, c."platformId", c."jobId", j.title as "jobTitle", p.name as company, c."assigneeId", trim(coalesce(a."firstName",'') || ' ' || coalesce(a."lastName",'')) as "assigneeName",
  c.name, c.phone, c.email, c.location, c."currentCompany", c.experience, c."cvLink", (c."cvKey" is not null) as "hasCv", c."cvName",
  c.disposition, c.stage, ${ISO(`c."callbackAt"`)} as "callbackAt", c."lastRemark", ${ISO(`c."lastCalledAt"`)} as "lastCalledAt", c."onboardedUserId",
  ${ISO(`c."createdAt"`)} as "createdAt", ${ISO(`c."updatedAt"`)} as "updatedAt",
  case when qn."candidateId" is null then 'NONE' when qn."isComplete" then 'COMPLETE' else 'PARTIAL' end as questionnaire`;
const CAND_FROM = `
  from recruit_candidates c join recruit_jobs j on j.id = c."jobId" join platforms p on p.id = c."platformId"
  left join users a on a.id = c."assigneeId" left join recruit_questionnaires qn on qn."candidateId" = c.id`;

/** The WHERE part that limits a query to what this person may see. HR: their companies. Recruiter: their own candidates. */
function scopeSql(c: Ctx, params: unknown[]): string {
  if (c.isHr) {
    if (c.access.all) return "true";
    params.push(c.access.ids);
    return `c."platformId" = any($${params.length}::uuid[])`;
  }
  params.push(c.id);
  return `c."assigneeId" = $${params.length}::uuid`;
}

async function loadOne(c: Ctx, id: string): Promise<Row> {
  const params: unknown[] = [id];
  const sc = scopeSql(c, params);
  const rows = await q(`select ${CAND_SELECT} ${CAND_FROM} where c.id = $1::uuid and ${sc}`, ...params);
  if (!rows[0]) throw new Error("NOT_FOUND"); // not yours / not in your companies: not even confirmed to exist
  return rows[0];
}

const TABS: Record<string, string[]> = {
  new: ["NEW"],
  calling: ["CALLING"],
  shortlisted: ["SHORTLISTED"],
  interview: ["INTERVIEW", "SELECTED"],
  closed: ["CLOSED", "ONBOARDED"],
};
const DUE_SQL = `c."callbackAt" is not null and c."callbackAt" <= ${NOW_UTC} and c.stage in ('NEW','CALLING')`;

export async function listCandidates(userId: string, f: Row) {
  const c = await staff(userId);
  const params: unknown[] = [];
  const base: string[] = [scopeSql(c, params)];
  const add = (sql: string, v: unknown) => { params.push(v); base.push(sql.replace("?", `$${params.length}`)); };
  if (f.jobId) add(`c."jobId" = ?::uuid`, String(f.jobId));
  if (f.assigneeId && c.isHr) add(`c."assigneeId" = ?::uuid`, String(f.assigneeId));
  if (f.disposition) {
    if (!isDisposition(f.disposition)) throw new Error("BAD_FILTER");
    add(`c.disposition = ?`, f.disposition);
  }
  const s = clip(f.q, 80);
  if (s) {
    params.push(like(s));
    const n = params.length;
    base.push(`(c.name ilike $${n} or c.phone ilike $${n} or c.email ilike $${n})`);
  }
  const baseWhere = base.join(" and ");

  const countsRows = await q<{ stage: string; n: number; due: number }>(
    `select c.stage, count(*)::int n, count(*) filter (where ${DUE_SQL})::int due ${CAND_FROM} where ${baseWhere} group by c.stage`, ...params,
  );
  const counts: Record<string, number> = { all: 0, due: 0 };
  for (const [tab, stages] of Object.entries(TABS)) counts[tab] = countsRows.filter((r) => stages.includes(r.stage)).reduce((a, r) => a + r.n, 0);
  for (const r of countsRows) { counts.all += r.n; counts.due += r.due; }

  const where = [baseWhere];
  const tab = String(f.tab ?? "");
  if (tab === "due") where.push(DUE_SQL);
  else if (TABS[tab]) where.push(`c.stage in (${TABS[tab].map((t) => `'${t}'`).join(",")})`);
  else if (tab && tab !== "all") throw new Error("BAD_FILTER");
  const page = Math.max(1, Math.floor(Number(f.page) || 1));
  const size = 50;
  const total = await q<{ n: number }>(`select count(*)::int n ${CAND_FROM} where ${where.join(" and ")}`, ...params);
  const rows = await q(
    `select ${CAND_SELECT} ${CAND_FROM} where ${where.join(" and ")}
     order by (case when ${DUE_SQL} then 0 else 1 end), c."callbackAt" asc nulls last, c."updatedAt" desc limit ${size} offset ${(page - 1) * size}`,
    ...params,
  );
  return { candidates: rows, total: total[0]?.n ?? 0, page, pageSize: size, counts };
}

export async function candidateDetail(userId: string, id: string) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  const [qn, rounds, events] = await Promise.all([
    q(`select answers, "isComplete", ${ISO(`"updatedAt"`)} as "updatedAt" from recruit_questionnaires where "candidateId" = $1::uuid`, id),
    q(`select id, "roundNo", mode, ${ISO(`"scheduledAt"`)} as "scheduledAt", link, address, interviewer, result, feedback, ${ISO(`"decidedAt"`)} as "decidedAt" from recruit_rounds where "candidateId" = $1::uuid order by "roundNo" asc`, id),
    q(`select e.id, e.kind, e.note, e.data, ${ISO(`e."createdAt"`)} as "createdAt", trim(coalesce(u."firstName",'') || ' ' || coalesce(u."lastName",'')) as "actorName"
       from recruit_events e left join users u on u.id = e."actorId" where e."candidateId" = $1::uuid order by e."createdAt" desc limit 100`, id),
  ]);
  // every column of the sheet the candidate came from (only once the column exists; a candidate added by hand has none)
  let sheet: Record<string, string> | null = null;
  if (await sheetDataReady()) {
    const sd = await q<{ d: Record<string, string> | null }>(`select "sheetData" as d from recruit_candidates where id = $1::uuid`, id);
    sheet = sd[0]?.d ?? null;
  }
  const stage = String(cand.stage);
  const pending = (rounds as Row[]).some((r) => r.result === "PENDING");
  const lastPassed = (rounds as Row[]).length > 0 && (rounds as Row[])[(rounds as Row[]).length - 1].result === "PASSED";
  return {
    candidate: cand,
    sheet,
    questionnaire: qn[0] ? { answers: qn[0].answers, isComplete: qn[0].isComplete, updatedAt: qn[0].updatedAt } : null,
    rounds,
    events,
    can: {
      logCall: canLogCall(stage as Stage, c.isHr),
      scheduleRound: (stage === "SHORTLISTED" || stage === "INTERVIEW") && !pending,
      select: stage === "INTERVIEW" && lastPassed && !pending,
      reject: ["SHORTLISTED", "INTERVIEW", "SELECTED"].includes(stage),
      onboard: c.isHr && stage === "SELECTED",
      reassign: c.isHr && stage !== "ONBOARDED",
      edit: stage !== "ONBOARDED",
    },
    questions: QUESTIONS,
  };
}

async function addEvent(tx: { $executeRawUnsafe: typeof prisma.$executeRawUnsafe }, candidateId: string, platformId: string, actorId: string, kind: string, note: string | null, data: unknown = null) {
  await tx.$executeRawUnsafe(`insert into recruit_events ("candidateId","platformId","actorId",kind,note,data) values ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb)`, candidateId, platformId, actorId, kind, note, data === null ? null : JSON.stringify(data));
}

async function tzOf(platformId: string) {
  const p = await prisma.platform.findUnique({ where: { id: platformId }, select: { timezone: true } });
  return p?.timezone ?? "Asia/Kolkata";
}

/** "2026-12-30" + "10:30" typed in the company's time zone, as a UTC instant. */
async function whenOf(platformId: string, date: unknown, time: unknown): Promise<Date> {
  const d = String(date ?? ""), t = String(time ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new Error("BAD_DATETIME");
  const [y, m, day] = d.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, day));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== day) throw new Error("BAD_DATETIME");
  return zonedToUtc(d, t, await tzOf(platformId));
}

// ---- call outcome ----
export async function logCall(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  const d = b.disposition;
  if (!isDisposition(d)) throw new Error("BAD_DISPOSITION");
  const remark = clip(b.remark, 500) || null;
  let callbackAt: Date | null = null;
  if (needsCallback(d)) {
    callbackAt = await whenOf(String(cand.platformId), b.callbackDate, b.callbackTime);
    if (callbackAt.getTime() < Date.now() - 60_000) throw new Error("CALLBACK_IN_PAST");
  }
  const next = stageAfterCall(d);
  const eventId = crypto.randomUUID();
  await prisma.$transaction(async (tx) => {
    const cur = await tx.$queryRawUnsafe<{ stage: string }[]>(`select stage from recruit_candidates where id = $1::uuid for update`, id);
    if (!cur[0]) throw new Error("NOT_FOUND");
    if (!canLogCall(cur[0].stage as Stage, c.isHr)) throw new Error("STAGE_LOCKED");
    await tx.$executeRawUnsafe(
      `update recruit_candidates set disposition = $2, stage = $3, "callbackAt" = ($4::timestamptz at time zone 'utc'), "lastRemark" = $5, "lastCalledAt" = ${NOW_UTC}, "updatedAt" = ${NOW_UTC} where id = $1::uuid`,
      id, d, next, callbackAt ? callbackAt.toISOString() : null, remark,
    );
    await tx.$executeRawUnsafe(
      `insert into recruit_events (id,"candidateId","platformId","actorId",kind,note,data) values ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'CALL',$5,$6::jsonb)`,
      eventId, id, cand.platformId, c.id, remark, JSON.stringify({ disposition: d, callbackAt: callbackAt?.toISOString() ?? null, from: cand.stage, to: next }),
    );
  });
  if (d === "SHORTLISTED") {
    const hrIds = await deciderIdsForCompany(String(cand.platformId));
    const only = hrIds.length ? (await prisma.user.findMany({ where: { id: { in: hrIds }, role: "HR" }, select: { id: true } })).map((u) => u.id) : [];
    await notifyUsers({ platformId: String(cand.platformId), userIds: only.filter((i) => i !== c.id), type: "RECRUIT_SHORTLISTED", title: `Shortlisted: ${cand.name}`, body: `${c.name} shortlisted a candidate for ${cand.jobTitle}.`, link: "/dashboard/recruit/candidates", dedupeKey: `recruit:short:${eventId}` });
  }
  auditNote({ module: "Recruitment", action: "UPDATE", summary: `Logged a call outcome: ${d}`, recordType: "RecruitCandidate", recordId: id });
  return { ok: true, stage: next, questionnaireIncomplete: d === "SHORTLISTED" && cand.questionnaire !== "COMPLETE" };
}

// ---- questionnaire ----
export async function saveQuestionnaire(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  if (cand.stage === "ONBOARDED") throw new Error("STAGE_LOCKED");
  const { answers, errors } = cleanAnswers(b.answers);
  if (errors.length) throw Object.assign(new Error("INVALID_ANSWERS"), { details: errors });
  const complete = isQuestionnaireComplete(answers);
  const prev = await q<{ isComplete: boolean }>(`select "isComplete" from recruit_questionnaires where "candidateId" = $1::uuid`, id);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `insert into recruit_questionnaires ("candidateId", answers, "isComplete", "updatedById") values ($1::uuid, $2::jsonb, $3, $4::uuid)
       on conflict ("candidateId") do update set answers = excluded.answers, "isComplete" = excluded."isComplete", "updatedById" = excluded."updatedById", "updatedAt" = ${NOW_UTC}`,
      id, JSON.stringify(answers), complete, c.id,
    );
    await tx.$executeRawUnsafe(`update recruit_candidates set "updatedAt" = ${NOW_UTC} where id = $1::uuid`, id);
    if (!prev[0] || prev[0].isComplete !== complete) await addEvent(tx, id, String(cand.platformId), c.id, "QUESTIONNAIRE", complete ? "Questionnaire completed" : "Questionnaire saved (partly filled)");
  });
  return { ok: true, isComplete: complete };
}

// ---- basic details ----
export async function updateCandidate(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  if (cand.stage === "ONBOARDED") throw new Error("STAGE_LOCKED");
  const sets: string[] = [];
  const params: unknown[] = [id];
  const set = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
  if (b.name !== undefined) {
    const n = clip(b.name, 120);
    if (n.length < 2) throw new Error("NAME_REQUIRED");
    set("name", n);
  }
  const phone = b.phone !== undefined ? clip(b.phone, 40) : undefined;
  const email = b.email !== undefined ? clip(b.email, 200) : undefined;
  if (phone !== undefined) {
    if (phone && (!validPhone(phone) || !phoneKey(phone))) throw new Error("BAD_PHONE");
    set("phone", phone || null); set(`"phoneKey"`, phoneKey(phone));
  }
  if (email !== undefined) {
    if (email && !EMAIL_OK.test(email)) throw new Error("BAD_EMAIL");
    set("email", email || null); set(`"emailKey"`, emailKey(email));
  }
  for (const [k, col] of [["location", "location"], ["currentCompany", `"currentCompany"`], ["experience", "experience"]] as const) if (b[k] !== undefined) set(col, clip(b[k], 160) || null);
  if (!sets.length) throw new Error("NOTHING_TO_SAVE");
  try {
    await x(`update recruit_candidates set ${sets.join(", ")}, "updatedAt" = ${NOW_UTC} where id = $1::uuid`, ...params);
  } catch (e) {
    if (/duplicate key|unique constraint/i.test(String((e as Error)?.message))) throw new Error("DUPLICATE_CANDIDATE");
    throw e;
  }
  return { ok: true };
}

// ---- CV ----
export async function setCv(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  if (cand.stage === "ONBOARDED") throw new Error("STAGE_LOCKED");
  const data = String(b.data ?? "");
  const mimeType = String(b.mimeType ?? /^data:([^;]+);/.exec(data)?.[1] ?? "").toLowerCase();
  if (!CV_TYPES.has(mimeType)) throw new Error("CV_BAD_TYPE");
  const approx = Math.floor((data.length - (data.indexOf(",") + 1)) * 0.75);
  if (approx > MAX_CV_BYTES + 1024) throw new Error("CV_TOO_LARGE");
  const stored = await saveUpload({ platformId: String(cand.platformId), folder: "recruit-cv", originalName: String(b.fileName ?? "cv"), data, mimeType });
  if (stored.fileSize > MAX_CV_BYTES) { await deleteStored(stored.storageKey); throw new Error("CV_TOO_LARGE"); }
  const old = await q<{ cvKey: string | null }>(`select "cvKey" from recruit_candidates where id = $1::uuid`, id);
  await x(`update recruit_candidates set "cvKey" = $2, "cvName" = $3, "updatedAt" = ${NOW_UTC} where id = $1::uuid`, id, stored.storageKey, stored.fileName);
  if (old[0]?.cvKey) await deleteStored(old[0].cvKey);
  await x(`insert into recruit_events ("candidateId","platformId","actorId",kind,note) values ($1::uuid,$2::uuid,$3::uuid,'CV',$4)`, id, cand.platformId, c.id, `CV uploaded: ${stored.fileName}`);
  return { ok: true, cvName: stored.fileName };
}

export async function getCv(userId: string, id: string) {
  const c = await staff(userId);
  await loadOne(c, id);
  const r = await q<{ cvKey: string | null; cvName: string | null }>(`select "cvKey", "cvName" from recruit_candidates where id = $1::uuid`, id);
  if (!r[0]?.cvKey) throw new Error("NOT_FOUND");
  return { buffer: await readStored(r[0].cvKey), mimeType: contentTypeFor(r[0].cvKey), fileName: r[0].cvName ?? "cv" };
}

// ---- reassign (HR) ----
export async function reassign(userId: string, b: Row) {
  const c = await hr(userId);
  const ids = Array.isArray(b.candidateIds) ? [...new Set(b.candidateIds.map(String))].slice(0, 500) : [];
  if (ids.length === 0) throw new Error("NOTHING_TO_SAVE");
  const to = String(b.recruiterId ?? "");
  const rec = await q<{ platformId: string; name: string }>(
    `select r."platformId", trim(u."firstName" || ' ' || u."lastName") as name from recruiters r join users u on u.id = r."userId" where r."userId" = $1::uuid and r."isActive" = true and u.status = 'ACTIVE'`, to,
  );
  if (!rec[0]) throw new Error("BAD_RECRUITERS");
  assertCompany(c.access, rec[0].platformId);
  const moved = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRawUnsafe<{ id: string; platformId: string; was: string | null }[]>(
      `update recruit_candidates n set "assigneeId" = $1::uuid, "updatedAt" = ${NOW_UTC}
       from recruit_candidates o where n.id = o.id and n.id = any($2::uuid[]) and ($3::uuid[] is null or n."platformId" = any($3::uuid[])) and n.stage <> 'ONBOARDED' and (n."assigneeId" is distinct from $1::uuid)
       returning n.id, n."platformId", o."assigneeId" as was`,
      to, ids, c.access.all ? null : c.access.ids,
    );
    if (rows.length) {
      await tx.$executeRawUnsafe(
        `insert into recruit_events ("candidateId","platformId","actorId",kind,note,data) select t.id, t.pid, $2::uuid, 'REASSIGNED', $3, jsonb_build_object('from', t.was, 'to', $4::text) from unnest($5::uuid[], $6::uuid[], $1::uuid[]) as t(id, was, pid)`,
        rows.map((r) => r.platformId), c.id, `Reassigned to ${rec[0].name}`, to, rows.map((r) => r.id), rows.map((r) => r.was),
      );
    }
    return rows.length;
  });
  if (moved > 0) await notifyUsers({ platformId: rec[0].platformId, userIds: [to], type: "RECRUIT_ASSIGNED", title: `${moved} candidate${moved === 1 ? "" : "s"} assigned to you`, body: "HR reassigned candidates to you.", link: "/dashboard/recruit/candidates", dedupeKey: `recruit:reassign:${crypto.randomUUID()}` });
  auditNote({ module: "Recruitment", action: "UPDATE", summary: `Reassigned ${moved} candidate(s) to ${rec[0].name}`, recordType: "Recruiter", recordId: to });
  return { moved };
}

// ---------------------------------------------------------------------------
// INTERVIEW ROUNDS
// ---------------------------------------------------------------------------
function roundFields(b: Row) {
  const mode = b.mode;
  if (mode !== "ONLINE" && mode !== "OFFLINE") throw new Error("BAD_MODE");
  let link: string | null = null, address: string | null = null;
  if (mode === "ONLINE") {
    link = checkMeetingLink(String(b.link ?? ""));
    if (!link) throw new Error("BAD_LINK");
  } else {
    address = clip(b.address, 300);
    if (address.length < 5) throw new Error("ADDRESS_REQUIRED");
  }
  return { mode: mode as "ONLINE" | "OFFLINE", link, address, interviewer: clip(b.interviewer, 120) || null };
}

export async function scheduleRound(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  const f = roundFields(b);
  const at = await whenOf(String(cand.platformId), b.date, b.time);
  if (at.getTime() < Date.now() - 5 * 60_000) throw new Error("ROUND_IN_PAST");
  const out = await prisma.$transaction(async (tx) => {
    const cur = await tx.$queryRawUnsafe<{ stage: string }[]>(`select stage from recruit_candidates where id = $1::uuid for update`, id);
    if (!cur[0]) throw new Error("NOT_FOUND");
    if (cur[0].stage !== "SHORTLISTED" && cur[0].stage !== "INTERVIEW") throw new Error("NOT_SHORTLISTED");
    const rounds = await tx.$queryRawUnsafe<{ result: string; roundNo: number }[]>(`select result, "roundNo" from recruit_rounds where "candidateId" = $1::uuid order by "roundNo" desc`, id);
    if (rounds.some((r) => r.result === "PENDING")) throw new Error("ROUND_PENDING");
    const no = (rounds[0]?.roundNo ?? 0) + 1;
    const r = await tx.$queryRawUnsafe<{ id: string }[]>(
      `insert into recruit_rounds ("candidateId","roundNo",mode,"scheduledAt",link,address,interviewer,"createdById") values ($1::uuid,$2,$3,($4::timestamptz at time zone 'utc'),$5,$6,$7,$8::uuid) returning id`,
      id, no, f.mode, at.toISOString(), f.link, f.address, f.interviewer, c.id,
    );
    await tx.$executeRawUnsafe(`update recruit_candidates set stage = 'INTERVIEW', "updatedAt" = ${NOW_UTC} where id = $1::uuid`, id);
    await addEvent(tx, id, String(cand.platformId), c.id, "ROUND_SCHEDULED", `Round ${no} scheduled (${f.mode === "ONLINE" ? "online" : "in person"})`, { roundId: r[0].id, roundNo: no, at: at.toISOString() });
    return { roundId: r[0].id, roundNo: no };
  });
  auditNote({ module: "Recruitment", action: "CREATE", summary: `Scheduled interview round ${out.roundNo}`, recordType: "RecruitCandidate", recordId: id });
  return { ...out, suggestedTemplate: (f.mode === "ONLINE" ? "ONLINE_INVITE" : "OFFLINE_INVITE") as TemplateKey };
}

async function roundScope(c: Ctx, roundId: string) {
  const r = await q<{ candidateId: string; result: string; roundNo: number }>(`select "candidateId", result, "roundNo" from recruit_rounds where id = $1::uuid`, roundId);
  if (!r[0]) throw new Error("NOT_FOUND");
  const cand = await loadOne(c, r[0].candidateId);
  return { round: r[0], cand };
}

export async function updateRound(userId: string, roundId: string, b: Row) {
  const c = await staff(userId);
  const { round, cand } = await roundScope(c, roundId);
  if (round.result !== "PENDING") throw new Error("ROUND_DECIDED");
  const f = roundFields(b);
  const at = await whenOf(String(cand.platformId), b.date, b.time);
  if (at.getTime() < Date.now() - 5 * 60_000) throw new Error("ROUND_IN_PAST");
  const n = await x(
    `update recruit_rounds set mode = $2, "scheduledAt" = ($3::timestamptz at time zone 'utc'), link = $4, address = $5, interviewer = $6 where id = $1::uuid and result = 'PENDING'`,
    roundId, f.mode, at.toISOString(), f.link, f.address, f.interviewer,
  );
  if (!n) throw new Error("ROUND_DECIDED");
  await x(`insert into recruit_events ("candidateId","platformId","actorId",kind,note,data) values ($1::uuid,$2::uuid,$3::uuid,'ROUND_CHANGED',$4,$5::jsonb)`, cand.id, cand.platformId, c.id, `Round ${round.roundNo} changed`, JSON.stringify({ roundId, at: at.toISOString() }));
  return { ok: true, suggestedTemplate: (f.mode === "ONLINE" ? "ONLINE_INVITE" : "OFFLINE_INVITE") as TemplateKey };
}

export async function decideRound(userId: string, roundId: string, b: Row) {
  const c = await staff(userId);
  const { round, cand } = await roundScope(c, roundId);
  const result = b.result;
  if (result !== "PASSED" && result !== "REJECTED") throw new Error("BAD_RESULT");
  const feedback = clip(b.feedback, 1000) || null;
  if (result === "REJECTED" && (feedback ?? "").length < 3) throw new Error("FEEDBACK_REQUIRED");
  const select = result === "PASSED" && b.select === true;
  const newStage: Stage | null = result === "REJECTED" ? "CLOSED" : select ? "SELECTED" : null;
  await prisma.$transaction(async (tx) => {
    const n = await tx.$executeRawUnsafe(`update recruit_rounds set result = $2, feedback = $3, "decidedAt" = ${NOW_UTC} where id = $1::uuid and result = 'PENDING'`, roundId, result, feedback);
    if (!n) throw new Error("ROUND_DECIDED"); // two people pressing at once: the second is told, only one decision is kept
    if (newStage) await tx.$executeRawUnsafe(`update recruit_candidates set stage = $2, "lastRemark" = coalesce($3, "lastRemark"), "updatedAt" = ${NOW_UTC} where id = $1::uuid`, cand.id, newStage, feedback);
    else await tx.$executeRawUnsafe(`update recruit_candidates set "updatedAt" = ${NOW_UTC} where id = $1::uuid`, cand.id);
    await addEvent(tx, String(cand.id), String(cand.platformId), c.id, "ROUND_RESULT", `Round ${round.roundNo}: ${result === "PASSED" ? "passed" : "rejected"}${feedback ? `. ${feedback}` : ""}`, { roundId, result, select });
  });
  if (select) await notifySelected(cand, c);
  auditNote({ module: "Recruitment", action: result === "PASSED" ? "APPROVE" : "REJECT", summary: `Round ${round.roundNo} ${result === "PASSED" ? "passed" : "rejected"}`, recordType: "RecruitCandidate", recordId: String(cand.id) });
  return { ok: true, stage: newStage ?? "INTERVIEW", suggestedTemplate: (result === "REJECTED" ? "REJECTED" : select ? "SELECTED" : null) as TemplateKey | null };
}

async function notifySelected(cand: Row, c: Ctx) {
  const ids = await deciderIdsForCompany(String(cand.platformId));
  const hrIds = ids.length ? (await prisma.user.findMany({ where: { id: { in: ids }, role: "HR" }, select: { id: true } })).map((u) => u.id) : [];
  await notifyUsers({ platformId: String(cand.platformId), userIds: hrIds.filter((i) => i !== c.id), type: "RECRUIT_SELECTED", title: `Selected: ${cand.name}`, body: `${cand.name} was selected for ${cand.jobTitle}. Send them to onboarding.`, link: "/dashboard/recruit/candidates", dedupeKey: `recruit:selected:${cand.id}` });
}

/** After a passed round, the candidate is chosen (instead of another round). */
export async function selectCandidate(userId: string, id: string) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  const n = await prisma.$transaction(async (tx) => {
    const last = await tx.$queryRawUnsafe<{ result: string }[]>(`select result from recruit_rounds where "candidateId" = $1::uuid order by "roundNo" desc limit 1`, id);
    if (cand.stage !== "INTERVIEW" || last[0]?.result !== "PASSED") throw new Error("NOT_READY_TO_SELECT");
    const k = await tx.$executeRawUnsafe(`update recruit_candidates set stage = 'SELECTED', "updatedAt" = ${NOW_UTC} where id = $1::uuid and stage = 'INTERVIEW'`, id);
    if (k) await addEvent(tx, id, String(cand.platformId), c.id, "SELECTED", "Selected");
    return k;
  });
  if (!n) throw new Error("NOT_READY_TO_SELECT");
  await notifySelected(cand, c);
  auditNote({ module: "Recruitment", action: "APPROVE", summary: "Selected a candidate", recordType: "RecruitCandidate", recordId: id });
  return { ok: true, suggestedTemplate: "SELECTED" as TemplateKey };
}

/** A final "no" after the call stage (shortlisted, in interviews, or selected but not yet onboarded). */
export async function rejectCandidate(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  const remark = clip(b.remark, 500);
  if (remark.length < 3) throw new Error("FEEDBACK_REQUIRED");
  const n = await x(`update recruit_candidates set stage = 'CLOSED', "lastRemark" = $2, "updatedAt" = ${NOW_UTC} where id = $1::uuid and stage in ('SHORTLISTED','INTERVIEW','SELECTED')`, id, remark);
  if (!n) throw new Error("STAGE_LOCKED");
  await x(`insert into recruit_events ("candidateId","platformId","actorId",kind,note) values ($1::uuid,$2::uuid,$3::uuid,'REJECTED',$4)`, id, cand.platformId, c.id, remark);
  auditNote({ module: "Recruitment", action: "REJECT", summary: "Rejected a candidate", recordType: "RecruitCandidate", recordId: id });
  return { ok: true, suggestedTemplate: "REJECTED" as TemplateKey };
}

// ---------------------------------------------------------------------------
// E-MAIL
// ---------------------------------------------------------------------------
async function effectiveTemplate(platformId: string, key: TemplateKey) {
  const r = await q<{ subject: string; body: string }>(`select subject, body from recruit_email_templates where "platformId" = $1::uuid and key = $2`, platformId, key);
  return r[0] ? { ...r[0], isCustom: true } : { ...DEFAULT_TEMPLATES[key], isCustom: false };
}

export async function listTemplates(userId: string, companyId?: string) {
  const c = await hr(userId);
  const platformId = companyId || c.platformId;
  assertCompany(c.access, platformId);
  const out = [];
  for (const key of TEMPLATE_KEYS) out.push({ key, label: TEMPLATE_LABEL[key], ...(await effectiveTemplate(platformId, key)), defaults: DEFAULT_TEMPLATES[key] });
  return { platformId, templates: out };
}

export async function saveTemplate(userId: string, b: Row) {
  const c = await hr(userId);
  const platformId = String(b.platformId ?? c.platformId);
  assertCompany(c.access, platformId);
  if (!isTemplateKey(b.key)) throw new Error("BAD_TEMPLATE");
  if (b.reset === true) {
    await x(`delete from recruit_email_templates where "platformId" = $1::uuid and key = $2`, platformId, b.key);
    return { ok: true };
  }
  const subject = clip(b.subject, 200), body = String(b.body ?? "").trim();
  if (subject.length < 3 || body.length < 10) throw new Error("TEMPLATE_TOO_SHORT");
  if (body.length > 4000) throw new Error("TEMPLATE_TOO_LONG");
  const unknown = unknownPlaceholders(`${subject}\n${body}`);
  if (unknown.length) throw Object.assign(new Error("UNKNOWN_PLACEHOLDER"), { details: unknown });
  await x(
    `insert into recruit_email_templates ("platformId", key, subject, body, "updatedById") values ($1::uuid,$2,$3,$4,$5::uuid)
     on conflict ("platformId", key) do update set subject = excluded.subject, body = excluded.body, "updatedById" = excluded."updatedById", "updatedAt" = ${NOW_UTC}`,
    platformId, b.key, subject, body, c.id,
  );
  auditNote({ module: "Recruitment", action: "UPDATE", summary: `Edited the "${TEMPLATE_LABEL[b.key]}" e-mail wording` });
  return { ok: true };
}

async function varsFor(c: Ctx, cand: Row, roundId?: string): Promise<{ vars: TemplateVars; roundId: string | null }> {
  const platformId = String(cand.platformId);
  const tz = await tzOf(platformId);
  const vars: TemplateVars = { name: String(cand.name), job: String(cand.jobTitle), company: String(cand.company), sender: c.name };
  const rounds = await q<{ id: string; roundNo: number; mode: string; at: string; link: string | null; address: string | null; interviewer: string | null }>(
    `select id, "roundNo", mode, ${ISO(`"scheduledAt"`)} as at, link, address, interviewer from recruit_rounds where "candidateId" = $1::uuid
     order by (case when id = $2::uuid then 0 when result = 'PENDING' then 1 else 2 end), "roundNo" desc limit 1`,
    cand.id, roundId ?? "00000000-0000-0000-0000-000000000000",
  );
  const r = rounds[0];
  if (!r) return { vars, roundId: null };
  const when = new Date(r.at);
  vars.round = `Round ${r.roundNo}`;
  vars.date = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(when);
  vars.time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(when).toUpperCase();
  if (r.link) vars.link = r.link;
  if (r.address) vars.address = r.address;
  if (r.interviewer) vars.interviewer = r.interviewer;
  return { vars, roundId: r.id };
}

/** The business names a mail can be sent under: every active company, on the one verified mail domain. The reader sees "Company <company@domain>". */
async function senderOptions() {
  const dom = mailDomain();
  if (!dom) return [] as { id: string; name: string; local: string; address: string }[];
  const ps = await prisma.platform.findMany({ where: { isActive: true }, select: { id: true, name: true, slug: true }, orderBy: { name: "asc" } });
  return ps.map((p) => ({ id: p.id, name: p.name, local: p.slug, address: `${p.slug}@${dom}` }));
}

export async function emailPreview(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  if (!isTemplateKey(b.template)) throw new Error("BAD_TEMPLATE");
  const to = String(cand.email ?? "");
  if (!to || !EMAIL_OK.test(to)) throw new Error("NO_EMAIL");
  const t = await effectiveTemplate(String(cand.platformId), b.template);
  const { vars, roundId } = await varsFor(c, cand, b.roundId ? String(b.roundId) : undefined);
  if ((b.template === "ONLINE_INVITE" || b.template === "OFFLINE_INVITE") && !roundId) throw new Error("NO_ROUND");
  const replyTo = EMAIL_OK.test(c.email) && !c.email.endsWith(".local") ? c.email : null;
  const senders = await senderOptions();
  const defaultSenderId = senders.find((s) => s.id === String(cand.platformId))?.id ?? senders[0]?.id ?? null;
  return { to, replyTo, template: b.template, roundId, subject: fillTemplate(t.subject, vars), body: fillTemplate(t.body, vars), senders: senders.map(({ id, name, address }) => ({ id, name, address })), defaultSenderId };
}

export async function emailSend(userId: string, id: string, b: Row) {
  const c = await staff(userId);
  const cand = await loadOne(c, id);
  if (!isTemplateKey(b.template)) throw new Error("BAD_TEMPLATE");
  const to = String(cand.email ?? "");
  if (!to || !EMAIL_OK.test(to)) throw new Error("NO_EMAIL");
  const subject = clip(b.subject, 200), body = String(b.body ?? "").trim();
  if (subject.length < 3 || body.length < 10) throw new Error("TEMPLATE_TOO_SHORT");
  if (body.length > 4000) throw new Error("TEMPLATE_TOO_LONG");
  if (/\[not set\]/.test(subject + body)) throw new Error("UNFILLED_PLACEHOLDER"); // a gap the sender must fill in first
  // the same kind of mail to the same person twice within a minute is a double click, not an intention
  const recent = await q<{ n: number }>(`select count(*)::int n from recruit_events where "candidateId" = $1::uuid and kind = 'EMAIL' and data->>'template' = $2 and "createdAt" > ${NOW_UTC} - interval '60 seconds'`, id, b.template);
  if ((recent[0]?.n ?? 0) > 0) throw new Error("RECENTLY_SENT");
  const replyTo = EMAIL_OK.test(c.email) && !c.email.endsWith(".local") ? c.email : undefined;
  // the business the mail goes out under (chosen in the preview); it must be one of the listed companies, never free text
  const senders = await senderOptions();
  let sender: (typeof senders)[number] | undefined;
  if (b.senderId !== undefined && b.senderId !== null && b.senderId !== "") {
    sender = senders.find((s) => s.id === String(b.senderId));
    if (!sender) throw new Error("BAD_SENDER");
  } else sender = senders.find((s) => s.id === String(cand.platformId));
  const result = await sendMail({ to, subject, html: bodyToHtml(body), text: body, replyTo, ...(sender ? { fromName: sender.name, fromLocal: sender.local } : {}) });
  await x(
    `insert into recruit_events ("candidateId","platformId","actorId",kind,note,data) values ($1::uuid,$2::uuid,$3::uuid,'EMAIL',$4,$5::jsonb)`,
    id, cand.platformId, c.id, subject, JSON.stringify({ template: b.template, to, sent: result.sent, reason: result.reason ?? null, from: sender?.address ?? null }),
  );
  auditNote({ module: "Recruitment", action: "SUBMIT", summary: `Sent a candidate e-mail (${TEMPLATE_LABEL[b.template]})`, recordType: "RecruitCandidate", recordId: id });
  return { sent: result.sent, reason: result.reason ?? null, to };
}

// ---------------------------------------------------------------------------
// ONBOARDING HANDOFF (HR)
// ---------------------------------------------------------------------------
const PW_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const tempPassword = () => Array.from({ length: 12 }, () => PW_CHARS[crypto.randomInt(PW_CHARS.length)]).join("");

export async function onboard(userId: string, id: string, b: Row) {
  const c = await hr(userId);
  const cand = await loadOne(c, id);
  const firstName = clip(b.firstName, 60), lastName = clip(b.lastName, 60), email = clip(b.email, 200).toLowerCase();
  if (!firstName || !lastName || !email) throw new Error("MISSING_FIELDS");
  if (!EMAIL_OK.test(email)) throw new Error("BAD_EMAIL");
  // claim first: a second press at the same moment finds the candidate already ONBOARDED and is refused
  const claimed = await x(`update recruit_candidates set stage = 'ONBOARDED', "updatedAt" = ${NOW_UTC} where id = $1::uuid and stage = 'SELECTED' and "onboardedUserId" is null`, id);
  if (!claimed) throw new Error(cand.stage === "ONBOARDED" ? "ALREADY_ONBOARDED" : "NOT_SELECTED");
  const password = tempPassword();
  try {
    const created = await createHire(c.id, {
      firstName, lastName, email, phone: clip(cand.phone, 40) || undefined, designation: clip(b.designation, 120) || String(cand.jobTitle),
      dateOfJoining: b.dateOfJoining ? String(b.dateOfJoining) : undefined, temporaryPassword: password, platformId: String(cand.platformId),
    });
    const mail = await sendWelcome(created.user.id, password);
    await x(`update recruit_candidates set "onboardedUserId" = $2::uuid, "updatedAt" = ${NOW_UTC} where id = $1::uuid`, id, created.user.id);
    await x(`insert into recruit_events ("candidateId","platformId","actorId",kind,note,data) values ($1::uuid,$2::uuid,$3::uuid,'ONBOARDED',$4,$5::jsonb)`, id, cand.platformId, c.id, "Sent to onboarding", JSON.stringify({ userId: created.user.id }));
    auditNote({ module: "Recruitment", action: "CREATE", summary: `Sent ${cand.name} to onboarding`, recordType: "RecruitCandidate", recordId: id, targetUserId: created.user.id });
    return { ...created, mail };
  } catch (e) {
    // the person was not created: give the candidate back to the "selected" list so HR can fix the form and try again
    await x(`update recruit_candidates set stage = 'SELECTED' where id = $1::uuid and stage = 'ONBOARDED' and "onboardedUserId" is null`, id);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// DASHBOARD (HR)
// ---------------------------------------------------------------------------
export async function dashboard(userId: string) {
  const c = await hr(userId);
  const ids = scopeIds(c);
  const [stages, dispositions, perRecruiter, perJob, callsToday] = await Promise.all([
    q<{ stage: string; n: number }>(`select stage, count(*)::int n from recruit_candidates where ($1::uuid[] is null or "platformId" = any($1::uuid[])) group by stage`, ids),
    q<{ disposition: string; n: number }>(`select disposition, count(*)::int n from recruit_candidates where disposition is not null and ($1::uuid[] is null or "platformId" = any($1::uuid[])) group by disposition`, ids),
    q(
      `select r."userId" as id, trim(u."firstName" || ' ' || u."lastName") as name, r."isActive",
              count(c.id)::int as assigned,
              ${STAGES.map((s) => `count(c.id) filter (where c.stage = '${s}')::int as "${s}"`).join(", ")},
              count(c.id) filter (where ${DUE_SQL})::int as due,
              (select count(*)::int from recruit_events e where e."actorId" = r."userId" and e.kind = 'CALL' and e."createdAt" >= date_trunc('day', ${NOW_UTC})) as "callsToday"
       from recruiters r join users u on u.id = r."userId" left join recruit_candidates c on c."assigneeId" = r."userId"
       where ($1::uuid[] is null or r."platformId" = any($1::uuid[])) group by r."userId", u."firstName", u."lastName", r."isActive" order by name`, ids),
    q(`select j.id, j.title, j.status, p.name as company, count(c.id)::int as total, ${STAGES.map((s) => `count(c.id) filter (where c.stage = '${s}')::int as "${s}"`).join(", ")}
       from recruit_jobs j join platforms p on p.id = j."platformId" left join recruit_candidates c on c."jobId" = j.id
       where ($1::uuid[] is null or j."platformId" = any($1::uuid[])) group by j.id, p.name order by j.status asc, total desc limit 50`, ids),
    q<{ n: number }>(`select count(*)::int n from recruit_events where kind = 'CALL' and "createdAt" >= date_trunc('day', ${NOW_UTC}) and ($1::uuid[] is null or "platformId" = any($1::uuid[]))`, ids),
  ]);
  const byStage: Record<string, number> = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const r of stages) byStage[r.stage] = r.n;
  return { total: Object.values(byStage).reduce((a, b) => a + b, 0), byStage, dispositions, perRecruiter, perJob, callsToday: callsToday[0]?.n ?? 0, allDispositions: DISPOSITIONS };
}
