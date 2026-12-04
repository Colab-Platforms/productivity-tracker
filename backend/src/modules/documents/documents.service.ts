import { isLetterRow, notWarningLetter } from "../warning-letters/warnings.logic.js";
import { inactiveStatuses } from "../../lib/userStatus.js";
import { prisma } from "../../lib/prisma.js";
import { isOwnerAdmin, ownerAdminIds } from "../../lib/owner.js";
import { auditNote } from "../../lib/auditContext.js";
import { isApplicable, scopeMap, typesOf } from "../onboarding/onboarding.service.js";
import { accessFor, scopeWhere } from "../../lib/companyAccess.js";
import { deadlineFor } from "./documentDeadline.js";

// ---------------------------------------------------------------------------
// DOCUMENTS: the employee's own checklist, and HR's tracking of who has what.
//
// The requirement list itself is configured by HR/Admin (see onboarding.service
// upsertRequirement), and the upload and review actions are the existing ones.
// This module only READS and assembles them, plus sets an employee's employment type.
//
//  - A requirement applies to everyone unless HR limited it to employment types.
//  - A person with no employment type set sees every requirement (as before types existed).
//  - Deactivating a requirement never deletes anyone's file: their documents stay and are
//    listed under "no longer required".
// ---------------------------------------------------------------------------

export const EMPLOYMENT_TYPES = ["PERMANENT", "PROBATION", "CONTRACT", "INTERN"] as const;
const STAFF = ["HR", "ADMIN"];

export const STATUS_LABEL = { NOT_SUBMITTED: "Not Uploaded", DRAFT: "Uploaded: not submitted", SUBMITTED: "Pending HR Verification", VERIFIED: "Approved", REJECTED: "Rejected" } as const;
type Status = keyof typeof STATUS_LABEL;

// The existing workflow has REQUESTED/SUBMITTED/APPROVED/REJECTED; people see the four plain words.
export function statusOf(doc: { status: unknown; storageKey?: string | null; fileName?: string | null } | null | undefined): Status {
  if (!doc) return "NOT_SUBMITTED";
  // Uploaded by the employee but not yet submitted to HR: a draft (REQUESTED with a file).
  if (String(doc.status) === "REQUESTED" && (doc.fileName || doc.storageKey)) return "DRAFT";
  switch (String(doc.status)) {
    case "SUBMITTED": return "SUBMITTED";
    case "APPROVED": return "VERIFIED";
    case "REJECTED": return "REJECTED";
    default: return "NOT_SUBMITTED";
  }
}

async function who(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, platformId: true, firstName: true, lastName: true, employeeCode: true, designation: true, status: true } });
  if (!u) throw new Error("USER_NOT_FOUND");
  return { ...u, role: String(u.role) };
}
async function staff(userId: string) {
  const v = await who(userId);
  if (!STAFF.includes(v.role)) throw new Error("NOT_ALLOWED");
  return v;
}

const name = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();

type Doc = {
  id: string; requirementId: string | null; status: unknown; fileName: string | null; uploadedAt: Date | null;
  reviewedAt: Date | null; rejectionReason: string | null; reviewedBy?: { firstName: string; lastName: string } | null; category: unknown;
};

function checklist(
  requirements: { id: string; label: string; helpText: string | null; category: unknown; isMandatory: boolean; uploadedByEmployee: boolean; isActive: boolean; sortOrder: number }[],
  docs: Doc[],
  scopeBy: Map<string, string[]>,
  type: string | null
) {
  const byReq = new Map(docs.filter((d) => d.requirementId).map((d) => [d.requirementId as string, d]));
  const applicable = requirements.filter((r) => r.isActive && isApplicable(scopeBy.get(r.id), type));
  const items = applicable.map((r) => {
    const d = byReq.get(r.id);
    const status = statusOf(d);
    return {
      requirementId: r.id,
      name: r.label,
      description: r.helpText,
      category: String(r.category),
      isMandatory: r.isMandatory,
      uploadedByEmployee: r.uploadedByEmployee,
      status,
      statusLabel: STATUS_LABEL[status],
      documentId: d?.id ?? null,
      fileName: d?.fileName ?? null,
      uploadedAt: d?.uploadedAt ?? null,
      reviewedAt: d?.reviewedAt ?? null,
      reviewedBy: d?.reviewedBy ? name(d.reviewedBy) : null,
      rejectionReason: d?.rejectionReason ?? null,
    };
  });
  // Files that exist but whose requirement was deactivated, or no longer applies: kept, never deleted.
  const shown = new Set(applicable.map((r) => r.id));
  const reqById = new Map(requirements.map((r) => [r.id, r]));
  const archived = docs
    .filter((d) => d.requirementId && !shown.has(d.requirementId) && (d.fileName || String(d.status) !== "REQUESTED"))
    .map((d) => {
      const r = reqById.get(d.requirementId as string);
      const status = statusOf(d);
      return { documentId: d.id, name: r?.label ?? "Document", fileName: d.fileName, uploadedAt: d.uploadedAt, status, statusLabel: STATUS_LABEL[status], reason: r && !r.isActive ? "No longer required" : "Does not apply to this employment type" };
    });
  const required = items.filter((i) => i.isMandatory && i.uploadedByEmployee);
  const count = (s: Status, list = items) => list.filter((i) => i.status === s).length;
  return {
    items,
    archived,
    summary: {
      required: required.length,
      verified: count("VERIFIED", required),
      submitted: count("SUBMITTED", items),
      draft: count("DRAFT", items),
      rejected: count("REJECTED", items),
      missing: required.filter((i) => i.status === "NOT_SUBMITTED").length,
    },
  };
}

// --- the employee's own view -------------------------------------------------------------------

export async function listMine(userId: string) {
  const me = await who(userId);
  // Company owners (Admin with the all-companies grant) owe no personal documents: an empty checklist, flagged, never "missing".
  if (await isOwnerAdmin(userId)) {
    return { exempt: true, employmentType: null, items: [], archived: [], summary: { required: 0, verified: 0, submitted: 0, rejected: 0, missing: 0 } };
  }
  const [requirements, docs, types, scopeBy] = await Promise.all([
    prisma.documentRequirement.findMany({ where: { platformId: me.platformId }, orderBy: [{ sortOrder: "asc" }, { label: "asc" }] }),
    prisma.employeeDocument.findMany({ where: { userId, ...notWarningLetter }, include: { reviewedBy: { select: { firstName: true, lastName: true } } } }),
    typesOf([userId]),
    scopeMap(me.platformId),
  ]);
  const type = types.get(userId) ?? null;
  // The 15-day joining-document deadline banner (null when it does not apply).
  const deadline = await deadlineFor(userId).catch(() => null);
  // Aadhaar and PAN belong to the one-time KYC step (the onboarding screen), not to My Documents. They are only hidden from this list: the files and
  // their verification records stay exactly as they are, and HR still sees them in Employee Documents.
  const notKyc = (c: unknown) => String(c) !== "IDENTITY";
  return { employmentType: type, deadline, ...checklist(requirements.filter((r) => notKyc(r.category)), (docs as unknown as Doc[]).filter((d) => notKyc(d.category)), scopeBy, type) };
}

// --- HR / Admin --------------------------------------------------------------------------------

/** Every upload, re-upload, verification and rejection of ONE document, oldest first, read from the immutable audit log. Names, dates, statuses
 *  and reasons only (never a file reference). HR / Admin of the person's company (or an owner). */
export async function documentHistory(viewerId: string, documentId: string) {
  const v = await staff(viewerId);
  const doc = await prisma.employeeDocument.findUnique({ where: { id: documentId }, select: { id: true, platformId: true, userId: true, rejectionReason: true, uploadedAt: true, reviewedAt: true } });
  if (!doc || isLetterRow(doc.rejectionReason)) throw new Error("NOT_FOUND");
  if (doc.platformId !== v.platformId && !(await ownerAdminIds()).includes(viewerId)) throw new Error("NOT_FOUND");
  const rows = await prisma.auditLog.findMany({
    where: { recordType: "EmployeeDocument", recordId: documentId },
    orderBy: { createdAt: "asc" },
    take: 100,
    select: { createdAt: true, summary: true, before: true, after: true, actor: { select: { firstName: true, lastName: true } } },
  });
  const pick = (j: unknown) => {
    const o = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
    return { status: (o.status as string) ?? null, fileName: (o.fileName as string) ?? null, rejectionReason: (o.rejectionReason as string) ?? null };
  };
  return {
    documentId,
    events: rows.map((r) => ({ at: r.createdAt, by: r.actor ? name(r.actor) : "System", summary: r.summary ?? "", before: pick(r.before), after: pick(r.after) })),
  };
}

export async function tracking(
  viewerId: string,
  f: { q?: unknown; status?: unknown; employmentType?: unknown; teamId?: unknown; companyId?: unknown; kyc?: unknown; remaining?: unknown }
) {
  const v = await staff(viewerId);
  const q = String(f.q ?? "").trim().slice(0, 80);
  const wantStatus = (["missing", "pending", "rejected", "complete"] as const).find((s) => s === f.status);
  const wantType = String(f.employmentType ?? "");
  if (wantType && wantType !== "UNSPECIFIED" && !EMPLOYMENT_TYPES.includes(wantType as never)) throw new Error("BAD_EMPLOYMENT_TYPE");
  const teamId = f.teamId ? String(f.teamId) : "";
  const STAGES = ["APPROVED", "PENDING", "REJECTED", "NOT_SUBMITTED"];
  const wantKyc = String(f.kyc ?? ""), wantRemaining = String(f.remaining ?? "");
  if ((wantKyc && !STAGES.includes(wantKyc)) || (wantRemaining && !STAGES.includes(wantRemaining))) throw new Error("BAD_STAGE");

  const owners = await ownerAdminIds(); // owners are not part of the employee document compliance list or its counts
  // Every company this HR/Admin acts on (own company, assigned companies, or all for top management), not only their own.
  const access = await accessFor(viewerId);
  const companyId = f.companyId ? String(f.companyId) : "";
  const users = await prisma.user.findMany({
    where: {
      ...scopeWhere(access),
      ...(companyId ? { platformId: companyId } : {}),
      status: { notIn: await inactiveStatuses() },
      ...(owners.length ? { id: { notIn: owners } } : {}),
      ...(q ? { OR: [{ firstName: { contains: q, mode: "insensitive" as const } }, { lastName: { contains: q, mode: "insensitive" as const } }, { employeeCode: { contains: q, mode: "insensitive" as const } }] } : {}),
      ...(teamId ? { teamMemberships: { some: { teamId, isActive: true } } } : {}),
    },
    select: { id: true, platformId: true, firstName: true, lastName: true, employeeCode: true, designation: true, status: true, trackerAccessEnabled: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    take: 5000, // everyone: this is a safety ceiling, not a page size
  });
  const ids = users.map((u) => u.id);
  const companyIds = [...new Set(users.map((u) => u.platformId))];
  const [reqAll, docs, types, scopeBy, teams, companiesAll] = await Promise.all([
    companyIds.length ? prisma.documentRequirement.findMany({ where: { platformId: { in: companyIds } } }) : Promise.resolve([]),
    ids.length ? prisma.employeeDocument.findMany({ where: { userId: { in: ids }, ...notWarningLetter }, include: { reviewedBy: { select: { firstName: true, lastName: true } } } }) : Promise.resolve([]),
    typesOf(ids),
    companyIds.length ? scopeMap(companyIds) : Promise.resolve(new Map<string, string[]>()),
    prisma.team.findMany({ where: { ...scopeWhere(access), ...(companyId ? { platformId: companyId } : {}), isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.platform.findMany({ where: access.all ? {} : { id: { in: [v.platformId, ...access.ids] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const reqByCompany = new Map<string, typeof reqAll>();
  for (const r of reqAll) reqByCompany.set(r.platformId, [...(reqByCompany.get(r.platformId) ?? []), r]);
  const companyName = new Map(companiesAll.map((c) => [c.id, c.name]));
  const docsBy = new Map<string, Doc[]>();
  for (const d of docs) docsBy.set(d.userId, [...(docsBy.get(d.userId) ?? []), d as unknown as Doc]);

  let rows = users.map((u) => {
    const type = types.get(u.id) ?? null;
    // Each person is judged against THEIR OWN company's list of required documents.
    const c = checklist(reqByCompany.get(u.platformId) ?? [], docsBy.get(u.id) ?? [], scopeBy, type);
    // KYC (Aadhaar or PAN, one is enough) and the remaining documents, as two separate stages.
    const idItems = c.items.filter((i) => i.category === "IDENTITY");
    const kyc = idItems.some((i) => i.status === "VERIFIED") ? "APPROVED" : idItems.some((i) => i.status === "SUBMITTED") ? "PENDING" : idItems.some((i) => i.status === "REJECTED") ? "REJECTED" : "NOT_SUBMITTED";
    const rest = c.items.filter((i) => i.category !== "IDENTITY" && i.uploadedByEmployee), restReq = rest.filter((i) => i.isMandatory);
    const remaining = restReq.length > 0 && restReq.every((i) => i.status === "VERIFIED") ? "APPROVED" : rest.some((i) => i.status === "REJECTED") ? "REJECTED" : rest.some((i) => i.status === "SUBMITTED") ? "PENDING" : "NOT_SUBMITTED";
    return {
      kyc,
      // an established employee (tracker already open, no KYC on file) was never asked for KYC: shown as such, not as missing
      kycRequired: !(u.trackerAccessEnabled && !idItems.some((i) => i.status !== "NOT_SUBMITTED")),
      remaining,
      id: u.id,
      company: companyName.get(u.platformId) ?? null,
      companyId: u.platformId,
      name: name(u),
      employeeCode: u.employeeCode,
      designation: u.designation,
      employmentType: type,
      ...c.summary,
      complete: c.summary.missing === 0 && c.summary.submitted === 0 && c.summary.rejected === 0 && c.summary.draft === 0,
    };
  });
  if (wantType) rows = rows.filter((r) => (wantType === "UNSPECIFIED" ? !r.employmentType : r.employmentType === wantType));
  const totals = {
    people: rows.length,
    withMissing: rows.filter((r) => r.missing > 0).length,
    withPending: rows.filter((r) => r.submitted > 0).length,
    withRejected: rows.filter((r) => r.rejected > 0).length,
    complete: rows.filter((r) => r.complete).length,
  };
  const stageCount = (key: "kyc" | "remaining", v: string) => rows.filter((r) => r[key] === v).length;
  const stages = { kyc: { approved: stageCount("kyc", "APPROVED"), pending: stageCount("kyc", "PENDING"), rejected: stageCount("kyc", "REJECTED"), notSubmitted: stageCount("kyc", "NOT_SUBMITTED") }, remaining: { approved: stageCount("remaining", "APPROVED"), pending: stageCount("remaining", "PENDING"), rejected: stageCount("remaining", "REJECTED"), notSubmitted: stageCount("remaining", "NOT_SUBMITTED") } };
  if (wantKyc) rows = rows.filter((r) => r.kyc === wantKyc);
  if (wantRemaining) rows = rows.filter((r) => r.remaining === wantRemaining);
  if (wantStatus === "missing") rows = rows.filter((r) => r.missing > 0);
  if (wantStatus === "pending") rows = rows.filter((r) => r.submitted > 0);
  if (wantStatus === "rejected") rows = rows.filter((r) => r.rejected > 0);
  if (wantStatus === "complete") rows = rows.filter((r) => r.complete);
  return { totals: { ...totals, ...stages }, teams, companies: companiesAll, rows };
}

export async function employeeChecklist(viewerId: string, userId: string) {
  const v = await staff(viewerId);
  const u = await prisma.user.findFirst({ where: { id: userId, ...scopeWhere(await accessFor(viewerId)) }, select: { id: true, platformId: true, firstName: true, lastName: true, employeeCode: true, designation: true, status: true } });
  if (!u) throw new Error("NOT_FOUND");
  const [requirements, docs, types, scopeBy] = await Promise.all([
    prisma.documentRequirement.findMany({ where: { platformId: u.platformId }, orderBy: [{ sortOrder: "asc" }, { label: "asc" }] }),
    prisma.employeeDocument.findMany({ where: { userId, ...notWarningLetter }, include: { reviewedBy: { select: { firstName: true, lastName: true } } } }),
    typesOf([userId]),
    scopeMap(u.platformId),
  ]);
  const type = types.get(userId) ?? null;
  return { employee: { id: u.id, name: name(u), employeeCode: u.employeeCode, designation: u.designation }, employmentType: type, ...checklist(requirements, docs as unknown as Doc[], scopeBy, type) };
}

export async function setEmploymentType(viewerId: string, userId: string, value: unknown) {
  const v = await staff(viewerId);
  const target = await prisma.user.findFirst({ where: { id: userId, ...scopeWhere(await accessFor(viewerId)) }, select: { id: true, firstName: true, lastName: true } });
  if (!target) throw new Error("NOT_FOUND");
  const next = value === null || value === "" || value === undefined ? null : EMPLOYMENT_TYPES.find((t) => t === value);
  if (value !== null && value !== "" && value !== undefined && !next) throw new Error("BAD_EMPLOYMENT_TYPE");
  const before = (await typesOf([userId])).get(userId) ?? null;

  try {
    if (next) await prisma.employeeProfile.upsert({ where: { userId }, update: { employmentType: next }, create: { userId, employmentType: next } });
    else await prisma.employeeProfile.deleteMany({ where: { userId } });
  } catch (e) {
    // The new tables are not there yet (database update not applied).
    if ((e as { code?: string }).code === "P2021" || /does not exist/i.test(String((e as Error).message))) throw new Error("FEATURE_UNAVAILABLE");
    throw e;
  }
  auditNote({ module: "Employees", action: "UPDATE", recordType: "User", recordId: userId, targetUserId: userId, before: { employmentType: before }, after: { employmentType: next }, summary: `Set employment type for ${name(target)}: ${before ?? "unspecified"} → ${next ?? "unspecified"}` });
  return { employmentType: next };
}
