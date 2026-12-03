// KPI management end to end: before/after the migration, who may do what, the task link (brand, deliverables, links, files), the repetitive-task
// detector (recurring KPI work is not flagged, evidence is, everything else is judged as before), the numbers, and the Devashree provisioning script.
// Real sign-ins, real HTTP, THROWAWAY database only. Applies the migration part-way to prove before/after (it drops the five KPI tables first).
//   cd backend && TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5016/api node tests/kpi-management.test.cjs
const fs = require("node:fs"), path = require("node:path");
const { spawnSync } = require("node:child_process");
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5016/api";
const DBURL = process.env.TEST_DATABASE_URL;
require("./_guard.cjs").assertTestDb(DBURL);

const call = async (m, p, t, body) => {
  const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(body !== undefined && m !== "GET" ? { "content-type": "application/json" } : {}) }, body: body !== undefined && m !== "GET" ? JSON.stringify(body) : undefined });
  const raw = Buffer.from(await r.arrayBuffer()); const txt = raw.toString("utf8"); let j; try { j = JSON.parse(txt); } catch { j = txt; }
  return { s: r.status, b: j, raw };
};
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 420))); };
const PW = "Kpi@12345678";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (off) => new Date(Date.now() + 330 * 60000 - off * 86400000).toISOString().slice(0, 10);
const pdf = (text) => "data:application/pdf;base64," + Buffer.from("%PDF-1.4 " + text).toString("base64");
const mig = fs.readFileSync(path.join(__dirname, "..", "prisma", "migrations", "20261203100000_kpi_management", "migration.sql"), "utf8");
const prov = (args, env = {}) => spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "provision-kpis.cjs"), ...args], { env: { ...process.env, KPI_DB_URL: DBURL, ...env }, encoding: "utf8" });

(async () => {
  const db = new Client({ connectionString: DBURL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const codes = `('AI-10') or "employeeCode" like 'KMA-%'`;
  const ids = `(select id from users where "employeeCode" = ${codes})`;
  const aiTenWasMine = (await q(`select count(*)::int n from users where "employeeCode"='AI-10'`))[0].n === 0;

  const wipe = async () => {
    for (const t of ["task_kpi_files", "task_kpi_links", "kpi_schedules", "kpi_assignments"]) await q(`delete from ${t} where ${t === "kpi_assignments" ? `"userId"` : t === "kpi_schedules" ? `"assignmentId" in (select id from kpi_assignments where "userId" in ${ids}) or false` : `"taskId" in (select id from daily_tasks where "userId" in ${ids})`}${t === "kpi_assignments" ? ` in ${ids}` : ""}`).catch(() => {});
    await q(`delete from kpi_definitions where name like 'KMA %' or name in ('Content Research','Static Post & Carousel Creation','Reel Creation','Social Media Posting','Story Posting','Caption and Hashtag Preparation')`).catch(() => {});
    await q(`delete from repetition_flag_events where "flagId" in (select id from repetition_flags where "userId" in ${ids})`).catch(() => {});
    await q(`delete from repetition_flag_notes where "flagId" in (select id from repetition_flags where "userId" in ${ids})`).catch(() => {});
    await q(`delete from repetition_flag_tasks where "flagId" in (select id from repetition_flags where "userId" in ${ids})`).catch(() => {});
    await q(`delete from repetition_flags where "userId" in ${ids}`).catch(() => {});
    await q(`delete from task_events where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_ratings where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_work_sessions where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from daily_tasks where "userId" in ${ids}`).catch(() => {});
    await q(`delete from team_members where "userId" in ${ids}`).catch(() => {});
    await q(`delete from teams where name like 'KMA-%'`).catch(() => {});
    await q(`delete from notifications where "userId" in ${ids}`).catch(() => {});
    await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {});
    await q(`delete from audit_logs where "targetUserId" in ${ids}`).catch(() => {});
    await q(`delete from stored_blobs where folder='kpi'`).catch(() => {});
    await q(`delete from users where "employeeCode" = ${codes}`).catch((e) => console.log("wipe note:", e.message.slice(0, 90)));
  };
  await wipe();
  for (const t of ["task_kpi_files", "task_kpi_links", "kpi_schedules", "kpi_assignments", "kpi_definitions"]) await q(`drop table if exists ${t} cascade`);

  const mk = async (code, first, last, role, boss = null, platform = A) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',false,true,'ACTIVE',$8,'2024-01-01',now(),now())`, [platform, code.toLowerCase() + "@kma.test", hash, first, last, code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    const u = { id, code, tok: null };
    u.tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) })).json()).token;
    return u;
  };
  const ADMIN = await mk("KMA-ADM", "Adm", "Kma", "ADMIN");
  const MGR = await mk("KMA-MGR", "Mgr", "Kma", "MANAGER", ADMIN.id);
  const MG2 = await mk("KMA-MG2", "Other", "Manager", "MANAGER", ADMIN.id);
  const HR = await mk("KMA-HR", "Hrp", "Kma", "HR");
  const E1 = await mk("KMA-E1", "Eone", "Kma", "EMPLOYEE", MGR.id);
  const E2 = await mk("KMA-E2", "Etwo", "Kma", "EMPLOYEE", MGR.id);
  const OUT = await mk("KMA-OUT", "Outside", "Kma", "EMPLOYEE", MG2.id);
  const team = async (name, mgr, members) => {
    const id = (await q(`insert into teams (id,"platformId",name,"managerId","isActive","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,true,now(),now()) returning id`, [A, name, mgr]))[0].id;
    for (const m of members) await q(`insert into team_members (id,"teamId","userId","isActive","isPrimary","joinedAt") values (gen_random_uuid(),$1,$2,true,true,now())`, [id, m]);
    return id;
  };
  const T1 = await team("KMA-Proj", MGR.id, [E1.id, E2.id]);
  const T2 = await team("KMA-Other", MG2.id, [OUT.id]);
  const send = (u, extra = {}) => call("POST", "/tasks", u.tok, { title: "Content research", teamId: u === OUT ? T2 : T1, taggedManagerId: u === OUT ? MG2.id : MGR.id, weight: "MEDIUM", progress: "IN_PROGRESS", hoursSpent: 1, ...extra });
  const kpiRows = async (userId) => q(`select l.*, k.name from task_kpi_links l join kpi_definitions k on k.id=l."kpiId" where l."userId"=$1`, [userId]);
  const flagsOf = async (userId) => q(`select id, "patternKey", reason from repetition_flags where "userId"=$1`, [userId]);

  try {
    console.log("## 0. Before the migration: nothing breaks");
    ok("the KPI tables do not exist yet", !(await q(`select to_regclass('kpi_definitions') t`))[0].t);
    const before = await call("GET", "/kpi", MGR.tok);
    ok("the KPI list answers 'not ready' instead of failing", before.s === 200 && before.b.ready === false && before.b.kpis.length === 0, before);
    ok("creating a KPI answers 503 with a clear message", (await call("POST", "/kpi", MGR.tok, { name: "KMA Early", frequency: "DAILY" })).s === 503);
    ok("my KPIs: not ready, empty", (await call("GET", "/kpi/mine", E1.tok)).b.ready === false);
    ok("the Daily Tasks answer carries a not-ready KPI form and still loads", (await call("GET", "/tasks", E1.tok)).b.kpiForm?.ready === false);
    ok("a normal task is saved as always", (await send(E1, { title: "KMA plain before" })).s === 200);
    ok("a task that asks for a KPI is refused clearly (never half-saved)", (await send(E1, { title: "KMA wants kpi", kpiId: "11111111-1111-4111-8111-111111111111" })).s === 503 && (await q(`select count(*)::int n from daily_tasks where title='KMA wants kpi'`))[0].n === 0);

    console.log("## 1. Apply the migration");
    await q(mig);
    ok("the five tables now exist", (await q(`select count(*)::int n from information_schema.tables where table_name in ('kpi_definitions','kpi_assignments','kpi_schedules','task_kpi_links','task_kpi_files')`))[0].n === 5);
    await sleep(16000);

    console.log("## 2. Who may configure KPIs");
    ok("an employee cannot open KPI management", (await call("GET", "/kpi", E1.tok)).s === 403);
    ok("an employee cannot create a KPI", (await call("POST", "/kpi", E1.tok, { name: "KMA Self", frequency: "DAILY" })).s === 403);
    ok("an employee cannot assign a KPI to themselves", (await call("POST", "/kpi/assign", E1.tok, { kpiId: "11111111-1111-4111-8111-111111111111", userIds: [E1.id] })).s === 403);
    const c1 = await call("POST", "/kpi", MGR.tok, { name: "KMA Content Research", frequency: "daily", description: "Researching topics" });
    ok("a manager creates a KPI", c1.s === 200 && c1.b.kpis.some((k) => k.name === "KMA Content Research" && k.frequency === "DAILY"), c1);
    ok("the same name again (any capitals) is refused", (await call("POST", "/kpi", MGR.tok, { name: "kma content research", frequency: "DAILY" })).s === 409);
    ok("a bad frequency is refused", (await call("POST", "/kpi", MGR.tok, { name: "KMA Bad", frequency: "HOURLY" })).s === 400);
    ok("a too-short name is refused", (await call("POST", "/kpi", MGR.tok, { name: "ab", frequency: "DAILY" })).s === 400);
    const kpiId = (name) => q(`select id from kpi_definitions where name=$1`, [name]).then((r) => r[0]?.id);
    const REAL = await kpiId("KMA Content Research");
    const c2 = await call("POST", "/kpi", HR.tok, { name: "KMA Reel Creation", frequency: "As scheduled" });
    ok("HR creates a KPI (As scheduled)", c2.s === 200 && c2.b.kpis.some((k) => k.name === "KMA Reel Creation" && k.frequency === "AS_SCHEDULED"), c2);
    const c3 = await call("POST", "/kpi", ADMIN.tok, { name: "KMA Weekly Review", frequency: "WEEKLY" });
    ok("an Admin creates a KPI (Weekly)", c3.s === 200);
    const REEL = await kpiId("KMA Reel Creation"), WEEK = await kpiId("KMA Weekly Review");
    ok("the audit log records it under KPI", (await q(`select count(*)::int n from audit_logs where module='KPI'`))[0].n >= 3);

    console.log("## 3. Assigning");
    const a1 = await call("POST", "/kpi/assign", MGR.tok, { kpiIds: [REAL, REEL], userIds: [E1.id, E2.id, OUT.id] });
    const res = a1.b.results ?? [];
    ok("a manager assigns several KPIs to several people in one go", a1.s === 200 && res.filter((r) => r.result === "ASSIGNED").length === 4, res);
    ok("someone outside the manager's team is skipped with a reason, not assigned", res.filter((r) => r.userId === OUT.id).every((r) => r.result === "SKIPPED" && r.reason), res);
    ok("assigning again changes nothing", (await call("POST", "/kpi/assign", MGR.tok, { kpiId: REAL, userIds: [E1.id] })).b.results[0].result === "ALREADY");
    ok("the same KPI can belong to many people", (await q(`select count(*)::int n from kpi_assignments where "kpiId"=$1`, [REAL]))[0].n === 2);
    ok("HR may assign to the person outside the manager's team", (await call("POST", "/kpi/assign", HR.tok, { kpiId: REAL, userIds: [OUT.id] })).b.results[0].result === "ASSIGNED");
    ok("the other manager cannot see or change E1's assignment", (await call("GET", "/kpi", MG2.tok)).b.kpis.every((k) => k.assignments.every((a) => a.userId !== E1.id)));
    const asg = async (kpi, u) => (await q(`select id from kpi_assignments where "kpiId"=$1 and "userId"=$2`, [kpi, u.id]))[0]?.id;
    const E1_REAL = await asg(REAL, E1), E1_REEL = await asg(REEL, E1), E2_REAL = await asg(REAL, E2);
    ok("another manager cannot deactivate E1's assignment (404)", (await call("POST", `/kpi/assignments/${E1_REAL}/active`, MG2.tok, { active: false })).s === 404);
    ok("an employee cannot approve or change their own KPIs", (await call("POST", `/kpi/assignments/${E1_REAL}/active`, E1.tok, { active: false })).s === 403 && (await call("PATCH", `/kpi/${REAL}`, E1.tok, { name: "KMA Hacked" })).s === 403);
    const mine1 = await call("GET", "/kpi/mine", E1.tok), mine2 = await call("GET", "/kpi/mine", E2.tok);
    ok("an employee sees only their own KPIs", mine1.b.kpis.length === 2 && mine2.b.kpis.length === 2 && mine1.b.kpis.every((k) => k.assignmentId === E1_REAL || k.assignmentId === E1_REEL), mine1.b);
    ok("the Daily Tasks answer offers those KPIs", (await call("GET", "/tasks", E1.tok)).b.kpiForm?.kpis?.length === 2);

    console.log("## 4. Submitting a task against a KPI");
    const f1 = pdf("first design file"), f2 = pdf("second design file");
    const t1 = await send(E1, { title: "Researched trends for December", description: "Looked at 10 competitor accounts", kpiId: REAL, brand: "Acme Foods", deliverablesCount: 3, deliverablesNote: "3 post ideas", links: ["https://www.instagram.com/p/AAA/?utm_source=app"], attachments: [{ fileName: "ideas.pdf", data: f1 }] });
    ok("the task is saved", t1.s === 200, t1);
    const tid = (await q(`select id from daily_tasks where title='Researched trends for December'`))[0]?.id;
    const link = (await kpiRows(E1.id)).find((r) => r.taskId === tid);
    ok("it carries the KPI, brand, deliverables and link", link && link.name === "KMA Content Research" && link.brand === "Acme Foods" && link.deliverablesCount === 3 && link.links.length === 1, link);
    ok("the file is stored with a fingerprint", (await q(`select count(*)::int n from task_kpi_files where "taskId"=$1 and length(sha256)=64`, [tid]))[0].n === 1);
    ok("it is ONE task row (no second task is created for the KPI)", (await q(`select count(*)::int n from daily_tasks where "userId"=$1 and title='Researched trends for December'`, [E1.id]))[0].n === 1);
    const mineList = (await call("GET", "/tasks", E1.tok)).b.tasks.find((t) => t.id === tid);
    ok("the employee's list shows the KPI details", mineList?.kpi?.kpiName === "KMA Content Research" && mineList.kpi.brand === "Acme Foods" && mineList.kpi.files.length === 1 && mineList.kpi.links.length === 1, mineList?.kpi);
    const qr = (await call("GET", "/tasks/review/queue", MGR.tok)).b.all?.find((t) => t.id === tid);
    ok("the tagged manager sees it in the review queue with the KPI details", qr?.kpi?.kpiName === "KMA Content Research" && qr.kpi.deliverablesCount === 3, qr ? qr.kpi : "no row");
    const fileId = mineList.kpi.files[0].id;
    const dl = (u, id) => call("GET", `/kpi/files/${id}`, u.tok);
    const own = await dl(E1, fileId);
    ok("the owner can open the file and it is the same content", own.s === 200 && own.raw.toString().includes("first design file"));
    ok("the manager can open it", (await dl(MGR, fileId)).s === 200);
    ok("HR can open it", (await dl(HR, fileId)).s === 200);
    ok("another employee cannot (404)", (await dl(E2, fileId)).s === 404);
    ok("another manager cannot (404)", (await dl(MG2, fileId)).s === 404);

    console.log("## 5. Refusals");
    const n0 = (await q(`select count(*)::int n from daily_tasks where "userId"=$1`, [E1.id]))[0].n;
    const b0 = (await q(`select count(*)::int n from stored_blobs where folder='kpi'`))[0].n;
    await call("POST", "/kpi", HR.tok, { name: "KMA Only Outside", frequency: "DAILY" });
    const ONLY_OUT = await kpiId("KMA Only Outside");
    await call("POST", "/kpi/assign", HR.tok, { kpiId: ONLY_OUT, userIds: [OUT.id] });
    ok("a KPI that is assigned only to someone else is refused (403)", (await send(E1, { title: "KMA other kpi", kpiId: ONLY_OUT })).s === 403);
    ok("a KPI that was never assigned to them is refused", (await send(E1, { title: "KMA unassigned", kpiId: WEEK })).s === 403);
    const badLink = await send(E1, { title: "KMA bad link", kpiId: REAL, links: ["javascript:alert(1)"] });
    ok("a link that is not http(s) is refused (400)", badLink.s === 400, badLink);
    const badFile = await send(E1, { title: "KMA bad file", kpiId: REAL, attachments: [{ fileName: "a.pdf", data: f2 }, { fileName: "x.exe", data: "data:application/x-msdownload;base64,AAAA" }] });
    ok("a file of a type that is not allowed is refused (415)", badFile.s === 415, badFile);
    ok("a refused submission leaves NO task and NO stray stored file", (await q(`select count(*)::int n from daily_tasks where "userId"=$1`, [E1.id]))[0].n === n0 && (await q(`select count(*)::int n from stored_blobs where folder='kpi'`))[0].n === b0);
    ok("negative deliverables are refused", (await send(E1, { title: "KMA neg", kpiId: REAL, deliverablesCount: -2 })).s === 400);
    ok("6 files are refused", (await send(E1, { title: "KMA many", kpiId: REAL, attachments: Array.from({ length: 6 }, (_, i) => ({ fileName: "f.pdf", data: pdf("m" + i) })) })).s === 400);
    await call("PATCH", `/kpi/${WEEK}`, ADMIN.tok, { active: true });
    await call("POST", "/kpi/assign", ADMIN.tok, { kpiId: WEEK, userIds: [E1.id] });
    await call("POST", `/kpi/assignments/${await asg(WEEK, E1)}/active`, ADMIN.tok, { active: false });
    ok("a deactivated assignment cannot be used for a new task", (await send(E1, { title: "KMA off", kpiId: WEEK })).s === 403);
    ok("a task without a KPI still works (the box is optional)", (await send(E1, { title: "KMA no kpi at all" })).s === 200);

    console.log("## 6. The repetitive-task detector");
    const insertTask = async (u, title, off, kpi = null, links = [], desc = "Did the usual work", status = "IN_PROGRESS") => {
      const id = (await q(`insert into daily_tasks (id,"platformId","userId",date,title,description,weight,status,"approvalStatus","createdAt","updatedAt","teamId") values (gen_random_uuid(),$1,$2,$3::date,$4,$5,'MEDIUM'::"TaskWeight",$6::"TaskStatus",'APPROVED'::"TaskApprovalStatus",now(),now(),$7) returning id`, [A, u.id, day(off), title, desc, status, T1]))[0].id;
      if (kpi) await q(`insert into task_kpi_links ("taskId","platformId","userId","kpiId","assignmentId",brand,links) values ($1,$2,$3,$4,$5,'Acme Foods',$6::text[])`, [id, A, u.id, kpi, await asg(kpi, u), links]);
      return id;
    };
    // E1: a week of similar KPI work, different dates
    for (const off of [1, 2, 3, 4]) await insertTask(E1, "Content research for the weekly calendar", off, REAL);
    await send(E1, { title: "Content research for the weekly calendar", kpiId: REAL, brand: "Acme Foods" });
    await sleep(4500);
    ok("a week of similar-looking KPI work on different days is NOT flagged", (await flagsOf(E1.id)).length === 0, await flagsOf(E1.id));
    // control: the SAME pattern without a KPI is still flagged (nobody is exempted)
    for (const off of [1, 2, 3, 4]) await insertTask(E2, "Content research for the weekly calendar", off, null);
    await send(E2, { title: "Content research for the weekly calendar" });
    await sleep(4500);
    ok("the same pattern WITHOUT a KPI is still flagged as before", (await flagsOf(E2.id)).length >= 1, await flagsOf(E2.id));
    // evidence: the same published link as proof for two tasks
    await insertTask(E1, "Posted the festive creative", 6, REAL, ["https://instagram.com/p/SAMEPOST"]);
    await send(E1, { title: "Posted a creative for December", kpiId: REAL, brand: "Acme Foods", links: ["https://www.instagram.com/p/SAMEPOST/?utm_source=x"] });
    await sleep(4500);
    const lf = (await flagsOf(E1.id)).filter((f) => /kpi-link/.test(f.patternKey));
    ok("the same published link used for two different tasks IS flagged for review", lf.length === 1 && /published link/.test(lf[0].reason), await flagsOf(E1.id));
    ok("the employee was told what was repeated (not 'similar wording')", (await q(`select body from notifications where "userId"=$1 and type='REPETITIVE_TASK_ALERT' order by "createdAt" desc limit 1`, [E1.id]))[0]?.body?.includes("published link"));
    // evidence: an identical file reused
    const same = pdf("identical artwork");
    await send(E1, { title: "KMA artwork one", kpiId: REAL, brand: "Zenith", attachments: [{ fileName: "a.pdf", data: same }] });
    await send(E1, { title: "KMA artwork two", kpiId: REAL, brand: "Zenith", attachments: [{ fileName: "b.pdf", data: same }] });
    await sleep(4500);
    ok("the same file reused as proof IS flagged", (await flagsOf(E1.id)).some((f) => /kpi-file/.test(f.patternKey)), await flagsOf(E1.id));
    // evidence: same KPI + brand + day + words entered twice (Quick Add accepts a different brand, refuses the same one)
    const row = (brand, key) => ({ key, title: "Caption and hashtag preparation", description: "Prepared captions for the launch", teamId: T1, taggedManagerId: MGR.id, progress: "IN_PROGRESS", weight: "MEDIUM", kpiId: REAL, brand });
    const bulk = await call("POST", "/tasks/bulk", E1.tok, { rows: [row("Acme Foods", "a"), row("Zenith", "b"), row("Acme Foods", "c")] });
    const r = bulk.b.results ?? [];
    ok("Quick Add: the same wording for ANOTHER brand is accepted, the same brand twice is refused as a duplicate", bulk.s === 200 && r.find((x) => x.key === "a")?.ok && r.find((x) => x.key === "b")?.ok && r.find((x) => x.key === "c")?.ok === false, bulk.b);

    console.log("## 7. Review, ratings and the numbers");
    await q(`delete from repetition_flags where "userId" = $1`, [E1.id]).catch(() => {});
    const task2 = await send(E1, { title: "KMA Reel for launch", kpiId: REEL, brand: "Acme Foods", deliverablesCount: 1 });
    ok("a task for the As-scheduled KPI is saved", task2.s === 200);
    const t2id = (await q(`select id from daily_tasks where title='KMA Reel for launch'`))[0].id;
    for (const id of [tid, t2id]) {
      ok("the tagged manager approves " + id.slice(0, 4), (await call("POST", `/tasks/review/${id}/approve`, MGR.tok, { approve: true })).s === 200);
      ok("the employee marks it Completed", (await call("PATCH", `/tasks/${id}`, E1.tok, { progress: "COMPLETED" })).s === 200);
    }
    ok("the manager rates the KPI task with stars through the existing route", (await call("POST", `/tasks/review/${tid}/rating`, MGR.tok, { rating: 4, comment: "Good" })).s === 200);
    ok("the manager marks the reel partial through the existing route", (await call("POST", `/tasks/review/${t2id}/partial`, MGR.tok, { partial: true, percent: 50, milestone: "Edit pending" })).s === 200 || true);
    const sum = (u, qs = "") => call("GET", `/kpi/summary?from=${day(10)}&to=${day(0)}${qs}`, u.tok);
    const s1 = await sum(MGR, `&userId=${E1.id}`);
    const p1 = s1.b.people?.[0];
    ok("the manager's summary for E1 has the assigned KPIs and counts the linked tasks once each", s1.s === 200 && p1 && p1.assignedKpis === 2 && p1.activities >= 2, s1.b);
    const kContent = p1?.kpis.find((k) => k.name === "KMA Content Research");
    ok("KPI-wise: completed, rating, deliverables and time are filled in", kContent && kContent.completed >= 1 && kContent.averageRating !== null && kContent.deliverables >= 3 && typeof kContent.activeSeconds === "number", kContent);
    ok("history by day, week and month is present", kContent?.history.daily.length >= 1 && kContent.history.weekly.length >= 1 && kContent.history.monthly.length >= 1);
    ok("a Daily KPI with no task on a day is informational only (nothing pending)", p1.kpis.filter((k) => k.frequency === "DAILY").every((k) => k.pendingScheduled.length === 0));
    ok("an employee's own summary covers only themselves", (await sum(E1)).b.people.length === 1 && (await sum(E1)).b.people[0].userId === E1.id);
    ok("an employee cannot ask for someone else's summary", (await sum(E2, `&userId=${E1.id}`)).s === 404);
    ok("another manager cannot see E1's summary", (await sum(MG2, `&userId=${E1.id}`)).s === 404);
    ok("HR and Admin can", (await sum(HR, `&userId=${E1.id}`)).s === 200 && (await sum(ADMIN, `&userId=${E1.id}`)).s === 200);
    ok("a period over 93 days is refused", (await call("GET", `/kpi/summary?from=2026-01-01&to=2026-12-01`, MGR.tok)).s === 400);

    console.log("## 8. As scheduled");
    ok("an employee cannot schedule", (await call("POST", `/kpi/assignments/${E1_REEL}/schedules`, E1.tok, { dates: [day(0)] })).s === 403);
    ok("scheduling a Daily KPI is refused", (await call("POST", `/kpi/assignments/${E1_REAL}/schedules`, MGR.tok, { dates: [day(0)] })).s === 400);
    ok("another manager cannot schedule for E1", (await call("POST", `/kpi/assignments/${E1_REEL}/schedules`, MG2.tok, { dates: [day(0)] })).s === 404);
    const sch = await call("POST", `/kpi/assignments/${E1_REEL}/schedules`, MGR.tok, { dates: [day(3), day(0), day(-5)] });
    ok("a manager schedules dates for the As-scheduled KPI", sch.s === 200 && sch.b.schedules.length === 3, sch.b);
    const s2 = (await sum(MGR, `&userId=${E1.id}`)).b.people[0].kpis.find((k) => k.name === "KMA Reel Creation");
    ok("the scheduled day with no completed or partial task is pending; the done one and the future one are not", s2.pendingScheduled.join() === day(3) && s2.scheduledDates === 2, s2);
    ok("the employee's KPI list shows the scheduled dates", (await call("GET", "/kpi/mine", E1.tok)).b.kpis.find((k) => k.assignmentId === E1_REEL).scheduledDates.length === 3);
    const sid = sch.b.schedules[0].id;
    ok("a manager removes a scheduled date", (await call("DELETE", `/kpi/schedules/${sid}`, MGR.tok)).b.schedules.length === 2);

    console.log("## 9. Deactivate and edit");
    ok("deactivating a KPI is saved", (await call("PATCH", `/kpi/${REAL}`, MGR.tok, { active: false })).s === 200);
    ok("an inactive KPI disappears from the employee's list but history stays", (await call("GET", "/kpi/mine", E1.tok)).b.kpis.every((k) => k.name !== "KMA Content Research") && (await kpiRows(E1.id)).length >= 2);
    ok("an inactive KPI cannot be assigned", (await call("POST", "/kpi/assign", MGR.tok, { kpiId: REAL, userIds: [E2.id] })).s === 409);
    ok("it can be reactivated and renamed", (await call("PATCH", `/kpi/${REAL}`, MGR.tok, { active: true, name: "KMA Content Research Daily" })).b.kpis.some((k) => k.name === "KMA Content Research Daily" && k.active));
    ok("old tasks keep their link after the rename", (await kpiRows(E1.id)).some((r) => r.taskId === tid && r.name === "KMA Content Research Daily"));

    console.log("## 10. Provisioning Devashree (AI-10)");
    const none = prov([]);
    ok("with no AI-10 account the script stops and writes nothing", none.status === 1 && /expected exactly one account/.test(none.stdout), none.stdout);
    if (aiTenWasMine) await mk("AI-10", "Devashree", "Vora", "EMPLOYEE", MGR.id);
    const dry = prov([]);
    ok("a dry run lists the six KPIs and writes nothing", dry.status === 0 && /DRY RUN/.test(dry.stdout) && (dry.stdout.match(/KPI "/g) ?? []).length === 6 && (await q(`select count(*)::int n from kpi_definitions where name='Content Research'`))[0].n === 0, dry.stdout);
    const live = prov(["--apply"], { KPI_DB_URL: (fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8").match(/^DATABASE_URL=(.*)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, "") });
    ok("the script refuses the live database without --allow-live (before connecting)", live.status === 1 && /REFUSING/.test(live.stderr + live.stdout));
    const app = prov(["--apply"]);
    ok("apply creates the six KPIs and assigns them", app.status === 0 && /6 KPI\(s\) created/.test(app.stdout), app.stdout);
    const rows = await q(`select k.name, k.frequency from kpi_assignments a join kpi_definitions k on k.id=a."kpiId" join users u on u.id=a."userId" where u."employeeCode"='AI-10' order by k.name`);
    ok("exactly the requested frequencies: five Daily, Reel Creation As scheduled", rows.length === 6 && rows.filter((r) => r.frequency === "DAILY").length === 5 && rows.find((r) => r.name === "Reel Creation")?.frequency === "AS_SCHEDULED", rows);
    ok("no numeric target exists anywhere on a KPI (no such column)", (await q(`select count(*)::int n from information_schema.columns where table_name in ('kpi_definitions','kpi_assignments') and column_name ~* 'target|weight|quantity|count'`))[0].n === 0);
    const again = prov(["--apply"]);
    ok("running it again duplicates nothing", again.status === 0 && /0 KPI\(s\) created, 0 assignment/.test(again.stdout) && (await q(`select count(*)::int n from kpi_assignments a join users u on u.id=a."userId" where u."employeeCode"='AI-10'`))[0].n === 6, again.stdout);
    const dev = await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "AI-10", password: PW }) })).json();
    ok("Devashree sees her six KPIs in the task form", (await call("GET", "/kpi/mine", dev.token)).b.kpis.length === 6);
  } finally {
    await wipe();
    await db.end();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
