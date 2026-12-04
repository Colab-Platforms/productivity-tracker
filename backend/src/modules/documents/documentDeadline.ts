import { prisma } from "../../lib/prisma.js";
import { ownerAdminIds } from "../../lib/owner.js";
import { notifyUsers } from "../../lib/notify.js";
import { deciderIdsForCompany } from "../../lib/companyAccess.js";
import { platformToday } from "../../lib/dates.js";
import { notWarningLetter } from "../warning-letters/warnings.logic.js";
import { isApplicable, scopeMap, typesOf } from "../onboarding/onboarding.service.js";
import * as L from "./documentDeadline.logic.js";

// The 15-day joining-document deadline (database side). Nothing is stored: the deadline is the joining date + 15 days, what is missing is read from
// the document rows, and every alert is de-duplicated by its notification key, so running the check every 15 minutes sends each alert once.
const iso = (d: Date) => d.toISOString().slice(0, 10);
const MAX_PEOPLE_PER_RUN = 30; // circuit breaker: a mistaken query must never alert a whole company

/** For each person, how many of the documents they must upload themselves are still not uploaded (not submitted, not approved). */
export async function missingCounts(users: { id: string; platformId: string; trackerAccessEnabled?: boolean }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (users.length === 0) return out;
  const companyIds = [...new Set(users.map((u) => u.platformId))];
  const [reqs, docs, types, scopes] = await Promise.all([
    prisma.documentRequirement.findMany({ where: { platformId: { in: companyIds }, isActive: true, isMandatory: true, uploadedByEmployee: true }, select: { id: true, platformId: true, category: true } }),
    prisma.employeeDocument.findMany({ where: { userId: { in: users.map((u) => u.id) }, ...notWarningLetter }, select: { userId: true, requirementId: true, status: true, category: true } }),
    typesOf(users.map((u) => u.id)),
    scopeMap(companyIds),
  ]);
  const have = new Map<string, Set<string>>();
  for (const d of docs) if (["SUBMITTED", "APPROVED"].includes(String(d.status)) && d.requirementId) have.set(d.userId, (have.get(d.userId) ?? new Set()).add(d.requirementId));
  const kycDone = new Set(docs.filter((d) => String(d.category) === "IDENTITY" && ["SUBMITTED", "APPROVED"].includes(String(d.status))).map((d) => d.userId));
  for (const u of users) {
    // Still locked: the only thing owed is the KYC document (Aadhaar OR PAN, one is enough). The rest comes after HR approves it.
    if (u.trackerAccessEnabled === false) { out.set(u.id, kycDone.has(u.id) ? 0 : 1); continue; }
    const mine = reqs.filter((r) => r.platformId === u.platformId && isApplicable(scopes.get(r.id), types.get(u.id)));
    // Aadhaar and PAN are one requirement together (either satisfies it).
    const identity = mine.filter((r) => String(r.category) === "IDENTITY"), others = mine.filter((r) => String(r.category) !== "IDENTITY");
    const identityMissing = identity.length > 0 && !identity.some((r) => have.get(u.id)?.has(r.id)) ? 1 : 0;
    out.set(u.id, identityMissing + others.filter((r) => !have.get(u.id)?.has(r.id)).length);
  }
  return out;
}

/** The person's own deadline banner (null when it does not apply or nothing is missing). */
export async function deadlineFor(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, platformId: true, trackerAccessEnabled: true, dateOfJoining: true, platform: { select: { timezone: true } } } });
  if (!u || !u.dateOfJoining) return null;
  const today = iso(platformToday(u.platform.timezone));
  const joinedOn = iso(u.dateOfJoining);
  if (!L.applies(joinedOn, today)) return null;
  const missing = (await missingCounts([u])).get(u.id) ?? 0;
  if (missing === 0) return null;
  const deadline = L.deadlineOf(joinedOn), left = L.daysLeft(today, deadline);
  return { days: L.DEADLINE_DAYS, joinedOn, deadline, daysLeft: left, overdue: left < 0, missing };
}

/** The periodic check: alert the employee (and, once overdue, their reporting manager and HR/Admin). Returns how many people were looked at. */
export async function runDocumentDeadlineAlerts(): Promise<number> {
  const owners = await ownerAdminIds();
  const platforms = await prisma.platform.findMany({ where: { isActive: true }, select: { id: true, timezone: true } });
  let handled = 0;
  for (const p of platforms) {
    const today = iso(platformToday(p.timezone));
    const oldest = new Date(Date.parse(today + "T00:00:00Z") - L.WINDOW_DAYS * 86400000);
    const people = await prisma.user.findMany({
      where: { platformId: p.id, status: { in: ["ACTIVE", "INVITED"] as never }, role: { not: "ADMIN" as never }, dateOfJoining: { gte: oldest }, ...(owners.length ? { id: { notIn: owners } } : {}) },
      select: { id: true, firstName: true, lastName: true, employeeCode: true, platformId: true, reportsToId: true, dateOfJoining: true, trackerAccessEnabled: true },
    });
    if (people.length === 0) continue;
    const missing = await missingCounts(people);
    const due = people.filter((u) => (missing.get(u.id) ?? 0) > 0 && L.stageFor(L.daysLeft(today, L.deadlineOf(iso(u.dateOfJoining!)))) !== null);
    if (due.length > MAX_PEOPLE_PER_RUN) { console.warn(`[doc-deadline] REFUSING: ${due.length} people qualified at once in one company (cap ${MAX_PEOPLE_PER_RUN}). Nothing was sent.`); continue; }
    for (const u of due) {
      const deadline = L.deadlineOf(iso(u.dateOfJoining!)), left = L.daysLeft(today, deadline), stage = L.stageFor(left)!, n = missing.get(u.id)!;
      const m = L.message(left, n, deadline);
      await notifyUsers({ platformId: u.platformId, userIds: [u.id], type: "DOCUMENT_DEADLINE", title: m.title, body: m.body, link: u.trackerAccessEnabled ? "/dashboard/profile?tab=My Documents" : "/onboarding", dedupeKey: `docdeadline:${u.id}:${stage.key}`, data: { daysLeft: left, missing: n } });
      if (stage.staff) {
        const staff = new Set<string>(await deciderIdsForCompany(u.platformId, u.id));
        if (u.reportsToId) { const b = await prisma.user.findFirst({ where: { id: u.reportsToId, status: "ACTIVE" as never, role: { in: ["MANAGER", "ADMIN", "HR"] as never } }, select: { id: true } }); if (b) staff.add(b.id); }
        staff.delete(u.id);
        await notifyUsers({ platformId: u.platformId, userIds: [...staff], type: "DOCUMENT_DEADLINE_STAFF", title: "Joining documents overdue", body: `${u.firstName} ${u.lastName}${u.employeeCode ? ` (${u.employeeCode})` : ""} has not uploaded ${n} joining document${n === 1 ? "" : "s"}; the ${L.DEADLINE_DAYS}-day deadline (${deadline}) has passed.`, link: "/dashboard/documents", dedupeKey: `docdeadline-staff:${u.id}:${stage.key}`, data: { userId: u.id, missing: n } });
      }
      handled++;
    }
  }
  return handled;
}
