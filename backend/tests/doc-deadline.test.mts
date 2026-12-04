// 15-day joining-document deadline: the rules, then the real alert job and the employee banner on the throwaway database.
//   DATABASE_URL=postgresql://postgres:localtest@127.0.0.1:54329/dq_test DIRECT_URL=$DATABASE_URL npx tsx tests/doc-deadline.test.mts
import pg from "pg"; import bcrypt from "bcryptjs";
if (!/127\.0\.0\.1:54329|localhost:54329/.test(process.env.DATABASE_URL ?? "")) throw new Error("refusing: not the throwaway DB");
const L = await import("../src/modules/documents/documentDeadline.logic.js");
const { runDocumentDeadlineAlerts, deadlineFor } = await import("../src/modules/documents/documentDeadline.js");
let pass = 0, fail = 0; const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " -> " + JSON.stringify(x).slice(0, 300))); };

// rules
ok("the deadline is joining date + 15 days", L.deadlineOf("2026-12-01") === "2026-12-16");
ok("days left counts down and goes negative", L.daysLeft("2026-12-11", "2026-12-16") === 5 && L.daysLeft("2026-12-16", "2026-12-16") === 0 && L.daysLeft("2026-12-18", "2026-12-16") === -2);
ok("no alert while more than 5 days remain", L.stageFor(6) === null && L.stageFor(10) === null);
ok("alerts at 5 days, 1 day, due today", L.stageFor(5)?.key === "due-5" && L.stageFor(3)?.key === "due-5" && L.stageFor(1)?.key === "due-1" && L.stageFor(0)?.key === "due-0");
ok("overdue: staff are told the first week only, the employee again every 7 days", L.stageFor(-1)?.staff === true && L.stageFor(-7)?.key === "overdue-w0" && L.stageFor(-8)?.key === "overdue-w1" && L.stageFor(-8)?.staff === false);
ok("only recent joiners are chased (older imported staff never)", L.applies("2026-11-20", "2026-12-04") && !L.applies("2025-03-01", "2026-12-04") && !L.applies(null, "2026-12-04"));

// database
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); const q = async (s: string, p?: unknown[]) => (await db.query(s, p)).rows;
const wipe = async () => { const ids = `(select id from users where "employeeCode" like 'DDL-%')`; await q(`delete from employee_documents where "userId" in ${ids}`); await q(`delete from notifications where "userId" in ${ids} or data->>'userId' in (select id::text from users where "employeeCode" like 'DDL-%')`); await q(`delete from users where "employeeCode" like 'DDL-%'`); await q(`delete from document_requirements where "platformId" in (select id from platforms where slug='ddl-co')`); await q(`delete from platforms where slug='ddl-co'`); };
await wipe();
const P = (await q(`insert into platforms (id,name,slug,timezone,"createdAt","updatedAt") values (gen_random_uuid(),'DDL Co','ddl-co','Asia/Kolkata',now(),now()) returning id`))[0].id;
for (const [i, [l, c]] of ([["Passport photograph", "PHOTO"], ["Resume", "RESUME"]] as [string, string][]).entries()) await q(`insert into document_requirements (id,"platformId",category,label,"isMandatory","uploadedByEmployee","isActive","sortOrder","createdAt","updatedAt") values (gen_random_uuid(),$1,$4::"DocumentCategory",$2,true,true,true,$3,now(),now())`, [P, l, i, c]);
const hash = await bcrypt.hash("x", 4);
const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const ago = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86400000).toISOString().slice(0, 10);
const mk = async (code: string, role: string, joined: string, boss: string | null = null) => { await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Ddl',$4,$5,'ACTIVE',false,true,'DOCUMENTS_PENDING',$6,$7::date,now(),now())`, [P, code.toLowerCase() + "@ddl.test", hash, code, role, boss, joined]); return (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id as string; };
const HR = await mk("DDL-HR", "HR", ago(900)); const MG = await mk("DDL-MG", "MANAGER", ago(900));
const people = { far: await mk("DDL-FAR", "EMPLOYEE", ago(3), MG), d5: await mk("DDL-D5", "EMPLOYEE", ago(10), MG), d1: await mk("DDL-D1", "EMPLOYEE", ago(14), MG), d0: await mk("DDL-D0", "EMPLOYEE", ago(15), MG), over: await mk("DDL-OV", "EMPLOYEE", ago(18), MG), done: await mk("DDL-DN", "EMPLOYEE", ago(18), MG), old: await mk("DDL-OLD", "EMPLOYEE", ago(400), MG) };
for (const r of await q(`select id from document_requirements where "platformId"=$1`, [P])) await q(`insert into employee_documents (id,"platformId","userId","requirementId",category,status,"fileName","uploadedAt","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,'PHOTO'::"DocumentCategory",'SUBMITTED'::"DocumentStatus",'a.pdf',now(),now(),now())`, [P, people.done, r.id]);
const notes = async (id: string, type = "DOCUMENT_DEADLINE") => (await q(`select title, body from notifications where "userId"=$1 and type=$2`, [id, type]));
const n1 = await runDocumentDeadlineAlerts();
ok("the job looked at the four people who owe documents inside their window", n1 >= 4, n1);
ok("joined 3 days ago: nothing yet", (await notes(people.far)).length === 0);
ok("10 days in (5 left): one alert", (await notes(people.d5)).length === 1 && /5 days left/.test((await notes(people.d5))[0].body));
ok("14 days in (1 left): one alert", (await notes(people.d1)).length === 1 && /1 day left/.test((await notes(people.d1))[0].body));
ok("15 days in: due today", (await notes(people.d0)).length === 1 && /due today/i.test((await notes(people.d0))[0].title));
ok("18 days in: overdue alert to the employee", (await notes(people.over)).length === 1 && /overdue/i.test((await notes(people.over))[0].title));
ok("a person who uploaded everything gets nothing", (await notes(people.done)).length === 0);
ok("an old, long-standing employee gets nothing", (await notes(people.old)).length === 0);
ok("overdue: the reporting manager and HR are told once", (await notes(MG, "DOCUMENT_DEADLINE_STAFF")).length === 1 && (await notes(HR, "DOCUMENT_DEADLINE_STAFF")).length === 1);
ok("staff are told only about the overdue person, not the ones still within time", !(await notes(MG, "DOCUMENT_DEADLINE_STAFF"))[0].body.includes("DDL-D5"));
await runDocumentDeadlineAlerts(); await runDocumentDeadlineAlerts();
ok("running the job again sends nothing twice", (await notes(people.d5)).length === 1 && (await notes(people.over)).length === 1 && (await notes(MG, "DOCUMENT_DEADLINE_STAFF")).length === 1);
const b = await deadlineFor(people.d5); ok("the employee banner: 5 days left, 2 missing (photo and resume; Aadhaar/PAN are KYC, not counted)", b?.daysLeft === 5 && b.missing === 2 && !b.overdue, b);
const bo = await deadlineFor(people.over); ok("the overdue banner says overdue", bo?.overdue === true && bo.daysLeft === -3, bo);
ok("no banner for someone with everything uploaded or an old employee", (await deadlineFor(people.done)) === null && (await deadlineFor(people.old)) === null);
await q(`insert into employee_documents (id,"platformId","userId","requirementId",category,status,"fileName","uploadedAt","createdAt","updatedAt") select gen_random_uuid(),$1,$2,id,'PHOTO'::"DocumentCategory",'SUBMITTED'::"DocumentStatus",'b.pdf',now(),now(),now() from document_requirements where "platformId"=$1`, [P, people.d5]);
ok("after uploading, the banner disappears", (await deadlineFor(people.d5)) === null);
await wipe(); await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
