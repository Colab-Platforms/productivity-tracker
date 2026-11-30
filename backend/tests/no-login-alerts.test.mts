// "Needs attention": a person with a real clock-in must never be listed under No login, and nobody under both No login and Late login.
// Runs the REAL alert job (generateAlerts) and the REAL alert list (listTeamAlerts) against the throwaway DB + test backend (5012):
//   DATABASE_URL=postgresql://postgres:localtest@127.0.0.1:54329/dq_test TEST_API=http://localhost:5012/api npx tsx tests/no-login-alerts.test.mts
import "dotenv/config";
if (!(process.env.DATABASE_URL ?? "").includes("127.0.0.1:54329")) throw new Error("refusing: not the throwaway database");
const { prisma } = await import("../src/lib/prisma.js");
const bcrypt = (await import("bcryptjs")).default;
const { generateAlerts } = await import("../src/modules/tracker/tracker.scheduler.js");
const { listTeamAlerts } = await import("../src/modules/tracker/tracker.service.js");
const API = process.env.TEST_API || "http://localhost:5012/api";
const PW = "Nla@12345678";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x)?.slice(0, 300))); };
const call = async (m: string, p: string, t?: string, b?: unknown) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
const sql = (s: TemplateStringsArray, ...v: unknown[]) => prisma.$queryRaw<any[]>(s, ...v);

const A = await prisma.platform.findUnique({ where: { slug: "avatar" } });
const B = await prisma.platform.findUnique({ where: { slug: "avance" } });
if (!A || !B) throw new Error("test companies missing");
const localMin = (tz: string) => { const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()); return Number(p[0].value) * 60 + Number(p[2].value); };
if (localMin(A.timezone) < 70 || localMin(B.timezone) < 70) { console.log("skipped: the 00:00 shift needs the company clock to be past 01:10"); process.exit(0); }

const wipe = async () => {
  const ids = (await sql`select id::text from users where "employeeCode" like 'NLA-%'`).map((r) => r.id);
  const teams = (await sql`select id::text from teams where name like 'NLA %'`).map((r) => r.id);
  if (ids.length) {
    await prisma.$executeRaw`delete from notifications where "userId" = any(${ids}::uuid[])`;
    await prisma.$executeRaw`delete from alerts where "userId" = any(${ids}::uuid[])`;
    await prisma.$executeRaw`delete from late_remarks where "userId" = any(${ids}::uuid[])`.catch(() => {});
    await prisma.$executeRaw`delete from work_sessions where "userId" = any(${ids}::uuid[])`;
    await prisma.$executeRaw`delete from team_members where "userId" = any(${ids}::uuid[])`;
  }
  if (teams.length) await prisma.$executeRaw`delete from teams where id = any(${teams}::uuid[])`;
  await prisma.$executeRaw`delete from shifts where name like 'NLA %'`;
  if (ids.length) {
    await prisma.$executeRaw`update audit_logs set "actorId"=null where "actorId" = any(${ids}::uuid[])`.catch(() => {});
    await prisma.$executeRaw`delete from login_events where "userId" = any(${ids}::uuid[])`.catch(() => {});
    await prisma.$executeRaw`delete from users where id = any(${ids}::uuid[])`;
  }
};
await wipe();
const hash = await bcrypt.hash(PW, 10);
const shift = (platformId: string, name: string, start: string) => prisma.shift.create({ data: { platformId, name, startTime: start, endTime: "23:59", workingDays: [1, 2, 3, 4, 5, 6, 7] } });
const sEarlyA = await shift(A.id, "NLA early A", "00:00"), sLateA = await shift(A.id, "NLA later A", "23:59"), sEarlyB = await shift(B.id, "NLA early B", "00:00");
const mk = (code: string, role: string, platformId: string, shiftId: string | null) =>
  prisma.user.create({ data: { platformId, email: code.toLowerCase() + "@nla.test", passwordHash: hash, firstName: "Nla", lastName: code, employeeCode: code, role: role as never, status: "ACTIVE", mustChangePassword: false, trackerAccessEnabled: true, shiftId } as never });
const mgr = await mk("NLA-MGR", "MANAGER", A.id, null);
const onTime = await mk("NLA-ONTIME", "EMPLOYEE", A.id, sLateA.id);   // shift starts 23:59 today: clocking in now is on time
const late = await mk("NLA-LATE", "EMPLOYEE", A.id, sEarlyA.id);     // shift started 00:00: clocking in now is late
const absent = await mk("NLA-ABSENT", "EMPLOYEE", A.id, sEarlyA.id);
const later = await mk("NLA-LATER", "EMPLOYEE", A.id, sEarlyA.id);   // clocks in AFTER the No login alert exists
const crossB = await mk("NLA-CROSSB", "EMPLOYEE", B.id, sEarlyB.id);  // belongs to company B, member of a project of company A
const ghost = await mk("NLA-GHOST", "EMPLOYEE", A.id, sEarlyA.id);   // only an inactive membership: never expected to clock in
const sim1 = await mk("NLA-SIM1", "EMPLOYEE", A.id, sLateA.id), sim2 = await mk("NLA-SIM2", "EMPLOYEE", A.id, sLateA.id);
const proj = await prisma.team.create({ data: { platformId: A.id, name: "NLA project", managerId: mgr.id, isActive: true } });
const proj2 = await prisma.team.create({ data: { platformId: A.id, name: "NLA second project", managerId: mgr.id, isActive: true } });
for (const u of [onTime, late, absent, later, crossB, sim1, sim2]) await prisma.teamMember.create({ data: { teamId: proj.id, userId: u.id } });
await prisma.teamMember.create({ data: { teamId: proj2.id, userId: onTime.id } });   // duplicate membership
await prisma.teamMember.create({ data: { teamId: proj2.id, userId: absent.id } });   // duplicate membership
await prisma.teamMember.create({ data: { teamId: proj.id, userId: ghost.id, isActive: false } });
const tokens: Record<string, string> = {};
for (const u of [onTime, late, later, crossB, sim1, sim2]) tokens[u.employeeCode] = (await call("POST", "/auth/login", undefined, { email: u.employeeCode, password: PW })).b.token;
const clockIn = (code: string, remark = "Traffic") => call("POST", "/tracker/clock-in", tokens[code], { lateRemark: remark });
const mine = new Set([onTime, late, absent, later, crossB, ghost, sim1, sim2].map((u) => u.id));
const alertsOf = async (type: string) => (await prisma.alert.findMany({ where: { userId: { in: [...mine] }, alertType: type as never } })).map((a) => a.userId);
const listed = async () => (await listTeamAlerts(mgr.id)).filter((a) => mine.has(a.userId));
const names = (rows: { userId: string; alertType: string }[], type: string) => rows.filter((r) => r.alertType === type).map((r) => r.userId).sort();
const sessionsBefore = Number((await sql`select count(*)::int n from work_sessions where "userId" = any(${[...mine]}::uuid[])`)[0].n);

console.log("\n## clock-ins, then the alert job");
ok("on-time person clocks in", (await clockIn("NLA-ONTIME")).s === 200);
ok("late person clocks in with a reason", (await clockIn("NLA-LATE")).s === 200);
ok("a person of ANOTHER company (project member here) clocks in under their own company", (await clockIn("NLA-CROSSB")).s === 200);
await generateAlerts();
const noLogin1 = await alertsOf("NO_LOGIN"), lateLogin1 = await alertsOf("LATE_LOGIN");
ok("job: the absent person and the person who has not clocked in yet get No login", noLogin1.includes(absent.id) && noLogin1.includes(later.id), noLogin1);
ok("job: the on-time person has no No login", !noLogin1.includes(onTime.id));
ok("job: the late person has Late login and NO No login", lateLogin1.includes(late.id) && !noLogin1.includes(late.id));
ok("job: the other-company person who clocked in has NO No login (the reported bug) and does have Late login", !noLogin1.includes(crossB.id) && lateLogin1.includes(crossB.id), { noLogin1, lateLogin1 });
ok("job: a person with only an inactive membership is never expected to clock in", !noLogin1.includes(ghost.id));
ok("job: duplicate memberships still give exactly one No login", noLogin1.filter((i) => i === absent.id).length === 1);

console.log("\n## what the manager sees");
let rows = await listed();
ok("Needs attention: No login is exactly the two people who have not clocked in", JSON.stringify(names(rows, "NO_LOGIN")) === JSON.stringify([absent.id, later.id].sort()), names(rows, "NO_LOGIN"));
ok("Needs attention: Late login is the two who clocked in late", JSON.stringify(names(rows, "LATE_LOGIN")) === JSON.stringify([late.id, crossB.id].sort()), names(rows, "LATE_LOGIN"));
ok("nobody is under both", names(rows, "NO_LOGIN").every((i) => !names(rows, "LATE_LOGIN").includes(i)));

console.log("\n## clocks in after being listed as No login");
ok("LATER clocks in", (await clockIn("NLA-LATER")).s === 200);
ok("the stored No login alert is removed at once", !(await alertsOf("NO_LOGIN")).includes(later.id));
rows = await listed();
ok("the list no longer has them under No login", !names(rows, "NO_LOGIN").includes(later.id) && JSON.stringify(names(rows, "NO_LOGIN")) === JSON.stringify([absent.id]), names(rows, "NO_LOGIN"));
await generateAlerts();
rows = await listed();
ok("after the next job run they are under Late login only", names(rows, "LATE_LOGIN").includes(later.id) && !names(rows, "NO_LOGIN").includes(later.id));

console.log("\n## stale or conflicting rows are never shown");
const today = (await prisma.workSession.findFirst({ where: { userId: onTime.id } }))!.date;
await prisma.alert.create({ data: { platformId: A.id, userId: onTime.id, date: today, alertType: "NO_LOGIN" as never, severity: "CRITICAL" as never, message: "Not clocked in — stale row" } });
rows = await listed();
ok("a stale No login row for someone who HAS a session is hidden when listed", !names(rows, "NO_LOGIN").includes(onTime.id), names(rows, "NO_LOGIN"));
await generateAlerts();
ok("...and the job removes it", !(await alertsOf("NO_LOGIN")).includes(onTime.id));
ok("two refreshes give the same answer", JSON.stringify(await listed()) === JSON.stringify(await listed()));

console.log("\n## several people clock in at the same moment");
await prisma.alert.createMany({ data: [sim1, sim2].map((u) => ({ platformId: A.id, userId: u.id, date: today, alertType: "NO_LOGIN" as never, severity: "CRITICAL" as never, message: "Not clocked in" })) });
rows = await listed();
ok("both are listed as No login first", names(rows, "NO_LOGIN").includes(sim1.id) && names(rows, "NO_LOGIN").includes(sim2.id));
await Promise.all([clockIn("NLA-SIM1"), clockIn("NLA-SIM2")]);
rows = await listed();
ok("after the simultaneous clock-ins neither is under No login", !names(rows, "NO_LOGIN").includes(sim1.id) && !names(rows, "NO_LOGIN").includes(sim2.id) && JSON.stringify(names(rows, "NO_LOGIN")) === JSON.stringify([absent.id]), names(rows, "NO_LOGIN"));

console.log("\n## nothing else changed");
const sessionsAfter = Number((await sql`select count(*)::int n from work_sessions where "userId" = any(${[...mine]}::uuid[])`)[0].n);
ok("only real clock-ins created sessions (6 people, none for the absent person)", sessionsAfter - sessionsBefore === 6 && !(await prisma.workSession.findFirst({ where: { userId: absent.id } })), { sessionsBefore, sessionsAfter });
await wipe();
console.log(`\n${pass} passed, ${fail} failed`);
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
