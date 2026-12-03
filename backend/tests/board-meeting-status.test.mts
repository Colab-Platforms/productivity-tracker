// The attendance board's "Current activity" follows REAL Team Huddle participation: joined = In meeting, invited or scheduled = unchanged, left or ended = back to the real activity,
// updated through the live signal, with the task clock paused while in the huddle and nothing else touched. Throwaway DB + test backend only.
//   DATABASE_URL=postgresql://postgres:localtest@127.0.0.1:54329/dq_test TEST_API=http://localhost:5016/api npx tsx tests/board-meeting-status.test.mts
import "dotenv/config";
import { createRequire } from "node:module";
import path from "node:path";
if (!(process.env.DATABASE_URL ?? "").includes("127.0.0.1:54329")) throw new Error("refusing: not the throwaway database");
const reqFront = createRequire(path.resolve(import.meta.dirname, "../../frontend/package.json"));
const { io } = reqFront("socket.io-client");
const { prisma } = await import("../src/lib/prisma.js");
const bcrypt = (await import("bcryptjs")).default;
const API = process.env.TEST_API || "http://localhost:5012/api", HOST = API.replace(new RegExp("\\/api$"), ""), PW = "Bms@12345678";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x)?.slice(0, 300))); };
const call = async (m: string, p: string, t?: string, b?: unknown) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); let j: any = null; try { j = await r.json(); } catch { /* none */ } return { s: r.status, b: j }; };
const sql = (s: TemplateStringsArray, ...v: unknown[]) => prisma.$queryRaw<any[]>(s, ...v);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const A = (await prisma.platform.findUnique({ where: { slug: "avatar" } }))!.id;
const hash = await bcrypt.hash(PW, 10);
const wipe = async () => {
  const ids = (await sql`select id::text from users where "employeeCode" like 'BMS-%'`).map((r) => r.id);
  if (!ids.length) return;
  const ms = (await sql`select id::text from meetings where "organizerId" = any(${ids}::uuid[])`).map((r) => r.id);
  if (ms.length) for (const t of ["meeting_participation_changes", "meeting_participation", "meeting_responses", "meeting_tracking", "meeting_attendees"]) await prisma.$executeRawUnsafe(`delete from ${t} where "meetingId" = any($1::uuid[])`, ms).catch(() => {});
  if (ms.length) await prisma.$executeRawUnsafe(`delete from meetings where id = any($1::uuid[])`, ms).catch(() => {});
  await prisma.$executeRaw`delete from task_work_sessions where "userId" = any(${ids}::uuid[])`.catch(() => {});
  await prisma.$executeRaw`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" = any(${ids}::uuid[]))`.catch(() => {});
  await prisma.$executeRaw`delete from daily_tasks where "userId" = any(${ids}::uuid[])`.catch(() => {});
  await prisma.$executeRaw`delete from notifications where "userId" = any(${ids}::uuid[])`;
  await prisma.$executeRaw`update audit_logs set "actorId"=null where "actorId" = any(${ids}::uuid[])`.catch(() => {});
  await prisma.$executeRaw`delete from login_events where "userId" = any(${ids}::uuid[])`.catch(() => {});
  await prisma.$executeRaw`delete from work_sessions where "userId" = any(${ids}::uuid[])`.catch(() => {});
  await prisma.$executeRaw`delete from users where id = any(${ids}::uuid[])`;
};
await wipe();
const mk = async (code: string, role: string, boss: string | null = null) => (await prisma.user.create({ data: { platformId: A, email: code.toLowerCase() + "@bms.test", passwordHash: hash, firstName: "Bms", lastName: code, employeeCode: code, role: role as never, status: "ACTIVE", mustChangePassword: false, trackerAccessEnabled: true, onboardingStatus: "ACTIVE" as never, reportsToId: boss } as never })).id;
const mgr = await mk("BMS-M", "MANAGER"), other = await mk("BMS-OM", "MANAGER"), hr = await mk("BMS-HR", "HR");
const e1 = await mk("BMS-E1", "EMPLOYEE", mgr), e2 = await mk("BMS-E2", "EMPLOYEE", mgr), e3 = await mk("BMS-E3", "EMPLOYEE", mgr), e4 = await mk("BMS-E4", "EMPLOYEE", mgr), e5 = await mk("BMS-E5", "EMPLOYEE", mgr);
const login = async (c: string) => (await call("POST", "/auth/login", undefined, { email: c, password: PW })).b.token as string;
const T: Record<string, string> = {}; for (const c of ["M", "OM", "HR", "E1", "E2", "E3", "E4", "E5"]) T[c] = await login("BMS-" + c);

// everyone is clocked in and working today (company day, India time), except E5 who clocked out
const day = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
for (const u of [mgr, hr, e1, e2, e3, e4]) await sql`insert into work_sessions (id,"platformId","userId",date,"loginAt",status,"productiveSeconds","breakSeconds","meetingSeconds","wasLateLogin","lateByMinutes","autoClosed","createdAt","updatedAt") values (gen_random_uuid(),${A}::uuid,${u}::uuid,${day}::date, now() - interval '3 hours','ACTIVE',0,0,0,false,0,false,now(),now())`;
await sql`insert into work_sessions (id,"platformId","userId",date,"loginAt","logoutAt",status,"productiveSeconds","breakSeconds","meetingSeconds","wasLateLogin","lateByMinutes","autoClosed","createdAt","updatedAt") values (gen_random_uuid(),${A}::uuid,${e5}::uuid,${day}::date, now() - interval '5 hours', now() - interval '1 hour','COMPLETED',0,0,0,false,0,false,now(),now())`;
// E1 has a task running (an In Progress task opens its own timer session)
const taskId = (await sql`insert into daily_tasks (id,"platformId","userId",date,title,description,weight,status,"approvalStatus","approvedById","approvedAt","createdAt","updatedAt") values (gen_random_uuid(),${A}::uuid,${e1}::uuid,${day}::date,'BMS running task','x','MEDIUM'::"TaskWeight",'IN_PROGRESS'::"TaskStatus",'APPROVED'::"TaskApprovalStatus",${mgr}::uuid,now(),now(),now()) returning id::text`)[0].id;

// a Team Huddle that started 20 minutes ago and runs another 40. Invited: E1..E4 and E5. Accepted: E1, E2, E3. E4 only invited. The manager organizes.
const mid = (await sql`insert into meetings (id,"platformId","organizerId",title,"startsAt","endsAt","updatedAt") values (gen_random_uuid(),${A}::uuid,${mgr}::uuid,'Board huddle', now() - interval '20 minutes', now() + interval '40 minutes', now()) returning id::text`)[0].id;
await sql`insert into meeting_tracking ("meetingId","platformId","lateAfterMinutes","createdById") values (${mid}::uuid,${A}::uuid,5,${mgr}::uuid)`;
for (const u of [e1, e2, e3, e4, e5]) await sql`insert into meeting_attendees (id,"meetingId","userId") values (gen_random_uuid(),${mid}::uuid,${u}::uuid)`;
for (const u of [e1, e2, e3]) await sql`insert into meeting_responses (id,"meetingId","platformId","userId",response,"updatedAt") values (gen_random_uuid(),${mid}::uuid,${A}::uuid,${u}::uuid,'ACCEPTED',now())`;

const board = async (t: string) => { const r = await call("GET", "/team-attendance/live", t); const rows: any[] = r.b?.rows ?? r.b?.people ?? []; return new Map(rows.filter((x) => /^BMS-/.test(x.employeeCode)).map((x) => [x.employeeCode.slice(4), x])); };
const st = (b: Map<string, any>, c: string) => b.get(c)?.status;

// live connections: HR and the manager watch; E3 (a colleague) and the other manager must not hear about E1
const heard: Record<string, any[]> = { HR: [], M: [], E3: [], OM: [] };
const socks = Object.keys(heard).map((c) => { const s = io(HOST, { auth: { token: T[c] }, transports: ["websocket"], reconnection: false }); s.on("tasks:changed", (p: any) => heard[c].push(p)); return s; });
await sleep(1800);

console.log("\n## before anyone joins: invited and scheduled is NOT in a meeting");
let b = await board(T.HR);
ok("everyone clocked in shows Working, although the huddle is scheduled now and E1, E2, E3 accepted", ["E1", "E2", "E3", "E4"].every((c) => st(b, c) === "WORKING") && st(b, "M") === "WORKING", [...b].map(([c, x]) => [c, x.status]));
ok("the person who clocked out shows Clocked out", st(b, "E5") === "CLOCKED_OUT", st(b, "E5"));

console.log("\n## E1 joins");
let before = heard.HR.length, beforeM = heard.M.length;
const j1 = await call("POST", `/meetings/${mid}/join`, T.E1);
ok("E1 joins (200)", j1.s === 200, j1);
await sleep(900);
b = await board(T.HR);
ok("E1 now shows In meeting (the status the board calls MEETING), with the join time as its start", st(b, "E1") === "MEETING" && !!b.get("E1")?.statusStartedAt && Math.abs(new Date(b.get("E1").statusStartedAt).getTime() - Date.now()) < 60_000, b.get("E1"));
ok("the colleagues who did NOT join keep their real activity: E2 and E3 (accepted), E4 (only invited)", ["E2", "E3", "E4"].every((c) => st(b, c) === "WORKING"), [...b].map(([c, x]) => [c, x.status]));
ok("HR and the manager were told live (a signal arrived without any refresh)", heard.HR.length > before && heard.M.length > beforeM, [heard.HR.length - before, heard.M.length - beforeM]);
ok("a colleague (E3) and the other manager heard nothing about E1", heard.E3.length === 0 && heard.OM.length === 0, [heard.E3.length, heard.OM.length]);
const taskSess = await sql`select "endReason" r, "endedAt" e from task_work_sessions where "taskId" = ${taskId}::uuid order by "startedAt"`;
ok("E1's running task clock was stopped at the join (reason HUDDLE) and meeting time is not task time", taskSess.length === 1 && taskSess[0].r === "HUDDLE" && taskSess[0].e !== null, taskSess);
ok("E1's attendance and task state were not overwritten (still clocked in, task still In Progress)", (await sql`select status::text s from work_sessions where "userId"=${e1}::uuid`)[0].s === "ACTIVE" && (await sql`select status::text s from daily_tasks where id=${taskId}::uuid`)[0].s === "IN_PROGRESS");

console.log("\n## E2 and the manager (organizer) join");
await call("POST", `/meetings/${mid}/join`, T.E2);
await call("POST", `/meetings/${mid}/join`, T.M);
await sleep(900);
b = await board(T.HR);
ok("E2 and the organizer show In meeting too; E3 and E4 still Working", st(b, "E2") === "MEETING" && st(b, "M") === "MEETING" && st(b, "E3") === "WORKING" && st(b, "E4") === "WORKING", [...b].map(([c, x]) => [c, x.status]));
const bm = await board(T.M);
ok("the manager's own board shows the same for his people", st(bm, "E1") === "MEETING" && st(bm, "E2") === "MEETING" && st(bm, "E3") === "WORKING", [...bm].map(([c, x]) => [c, x.status]));
ok("the Meeting column (time) agrees: E1 has meeting time recorded and E3 none", (b.get("E1")?.meetingSeconds ?? 0) > 0 && (b.get("E3")?.meetingSeconds ?? 0) === 0, [b.get("E1")?.meetingSeconds, b.get("E3")?.meetingSeconds]);

console.log("\n## E1 leaves: back to Working, the others stay In meeting");
before = heard.HR.length;
await call("POST", `/meetings/${mid}/leave`, T.E1);
await sleep(900);
b = await board(T.HR);
ok("E1 is back to Working; E2 and the organizer are still In meeting", st(b, "E1") === "WORKING" && st(b, "E2") === "MEETING" && st(b, "M") === "MEETING", [...b].map(([c, x]) => [c, x.status]));
ok("HR heard the leave live", heard.HR.length > before, heard.HR.length - before);
const ts2 = await sql`select "endReason" r, "endedAt" e from task_work_sessions where "taskId" = ${taskId}::uuid order by "startedAt"`;
ok("E1's task clock restarted by itself after the leave: one new open session, the earlier one kept (no double counting)", ts2.length === 2 && ts2[0].r === "HUDDLE" && ts2[1].e === null, ts2);

console.log("\n## the manager ends the huddle for everyone");
before = heard.HR.length;
const end = await call("POST", `/meetings/${mid}/end`, T.M);
ok("End Huddle for everyone (200)", end.s === 200, end);
await sleep(1200);
b = await board(T.HR);
ok("nobody shows In meeting any more: E2 and the organizer are back to Working", ["E1", "E2", "E3", "E4"].every((c) => st(b, c) === "WORKING") && st(b, "M") === "WORKING", [...b].map(([c, x]) => [c, x.status]));
ok("HR heard it live", heard.HR.length > before, heard.HR.length - before);
ok("the huddle time of E2 was recorded up to the end moment, and the board's Meeting column keeps it", (b.get("E2")?.meetingSeconds ?? 0) > 0, b.get("E2")?.meetingSeconds);

console.log("\n## a forgotten record does not make anyone In meeting forever");
await sql`insert into meeting_participation (id,"meetingId","platformId","userId","joinedAt","updatedAt") values (gen_random_uuid(),${mid}::uuid,${A}::uuid,${e4}::uuid, now() - interval '20 hours', now())`;
b = await board(T.HR);
ok("an open record older than 12 hours is not shown as In meeting", st(b, "E4") === "WORKING", st(b, "E4"));
ok("someone who is on a break keeps showing the break (not hidden by a meeting record)", await (async () => {
  const sid = (await sql`select id::text from work_sessions where "userId"=${e3}::uuid`)[0].id;
  await sql`insert into tracker_breaks (id,"workSessionId","breakType","startedAt","createdAt") values (gen_random_uuid(),${sid}::uuid,'LUNCH'::"BreakType", now() - interval '5 minutes', now())`;
  await sql`insert into meeting_participation (id,"meetingId","platformId","userId","joinedAt","updatedAt") values (gen_random_uuid(),${mid}::uuid,${A}::uuid,${e3}::uuid, now() - interval '3 minutes', now())`;
  const bb = await board(T.HR); return st(bb, "E3") === "LUNCH";
})());

for (const s of socks) s.close();
await wipe();
await prisma.$disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
