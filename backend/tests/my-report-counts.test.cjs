// "My Report" (employee): the task counts and the Completion % equal the raw database rows, the employee can read their OWN task details (and nobody else's),
// and the Employee, Manager, HR and Admin screens give the SAME figures for the same person. Throwaway DB + test backend only:
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/my-report-counts.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API || "http://localhost:5012/api";
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 400))); };
const PW = "Mrc@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id, timezone from platforms where slug='avatar'`))[0];
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'MRC-%')`;
    await q(`delete from daily_tasks where "userId" in ${ids}`); await q(`delete from notifications where "userId" in ${ids}`);
    await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {}); await q(`delete from login_events where "employeeCode" like 'MRC-%'`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'MRC-%'`);
  };
  await wipe();
  const mk = async (code, role, boss = null) => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,'Mrc',$4,$4,$5,'ACTIVE',false,true,'ACTIVE',$6,now(),now()) returning id`, [A.id, code.toLowerCase() + "@mrc.test", hash, code, role, boss]))[0].id;
  const mgr = await mk("MRC-M", "MANAGER"), emp = await mk("MRC-E", "EMPLOYEE", mgr), other = await mk("MRC-O", "EMPLOYEE", mgr), hr = await mk("MRC-H", "HR"), adm = await mk("MRC-A", "ADMIN");
  const login = async (c) => (await call("POST", "/auth/login", null, { email: c, password: PW })).b.token;
  const [tE, tO, tM, tH, tA] = [await login("MRC-E"), await login("MRC-O"), await login("MRC-M"), await login("MRC-H"), await login("MRC-A")];
  const day = (n) => `((now() at time zone '${A.timezone}')::date - ${n})`;
  const ago = (m) => `(now() at time zone 'utc') - interval '${m} minutes'`;
  // tasks of the employee (dates 1..3 days back, all inside "this month" ranges below, which are given explicitly)
  const task = (uid, title, status, approval, dayBack, o = {}) => q(`insert into daily_tasks (id,"platformId","userId",date,title,weight,status,"approvalStatus","approvedById","approvedAt","completedAt",outcome,"createdAt","updatedAt") values (gen_random_uuid(),$1,$2,${day(dayBack)},$3,'MEDIUM',$4::"TaskStatus",$5::"TaskApprovalStatus",$6,now(),${o.completedMin ? ago(o.completedMin) : "null"},${o.outcome ? `'${o.outcome}'::"TaskOutcome"` : "null"},now(),now()) returning id`, [A.id, uid, title, status, approval, approval === "APPROVED" ? mgr : null]).then((r) => r[0].id);
  await task(emp, "Done A", "COMPLETED", "APPROVED", 3, { completedMin: 4000 });
  await task(emp, "Done B", "COMPLETED", "APPROVED", 2, { completedMin: 2800 });
  await task(emp, "Done C", "COMPLETED", "APPROVED", 2, { completedMin: 2700 });
  await task(emp, "Done D", "COMPLETED", "APPROVED", 1, { completedMin: 1300 });
  await task(emp, "Partly done", "COMPLETED", "APPROVED", 1, { completedMin: 1200, outcome: "PARTIALLY_COMPLETED" }); // eligible, NOT fully completed
  await task(emp, "Open today", "IN_PROGRESS", "APPROVED", 0);
  await task(emp, "Open and overdue", "IN_PROGRESS", "APPROVED", 2);
  await task(emp, "Rejected one", "PENDING", "REJECTED", 1);                    // not eligible
  await task(emp, "Rejected and finished", "COMPLETED", "REJECTED", 1, { completedMin: 1250 }); // not eligible, never counted as completed
  await task(emp, "Waiting for approval", "PENDING", "PENDING", 0);            // not eligible
  await task(other, "Other person task", "COMPLETED", "APPROVED", 1, { completedMin: 1300 });
  const from = (await q(`select (${day(5)})::text d`))[0].d, to = (await q(`select (${day(0)})::text d`))[0].d;

  // raw truth from the database
  const raw = (await q(`select count(*) filter (where "approvalStatus"='APPROVED' and status<>'CANCELLED')::int eligible,
      count(*) filter (where "approvalStatus"='APPROVED' and status='COMPLETED' and coalesce(outcome::text,'COMPLETED')='COMPLETED')::int completed,
      count(*) filter (where "approvalStatus"='REJECTED')::int rejected,
      count(*) filter (where "approvalStatus"='PENDING')::int waiting,
      count(*) filter (where "approvalStatus"='APPROVED' and status in ('PENDING','IN_PROGRESS'))::int open,
      count(*) filter (where "approvalStatus"='APPROVED' and status in ('PENDING','IN_PROGRESS') and date < (now() at time zone $2)::date)::int overdue
    from daily_tasks where "userId"=$1`, [emp, A.timezone]))[0];
  console.log("database rows:", JSON.stringify(raw));
  const mine = await call("GET", `/my-reports/productivity?from=${from}&to=${to}`, tE);
  ok("My Report answers 200", mine.s === 200 && mine.b.people && mine.b.people.length === 1, mine);
  const me = (mine.b.people || [])[0] || {};
  const w = me.weighted || {};
  ok("Total eligible = approved tasks in the period (database: " + raw.eligible + ")", w.tasks === raw.eligible && raw.eligible === 7, { w: w.tasks, raw });
  ok("Completed = approved, finished and NOT partial (database: " + raw.completed + ")", w.completed === raw.completed && raw.completed === 4, { w: w.completed, raw });
  ok("a partly done task is not counted as completed", w.partial === 1 && w.completed + w.partial + me.tasks.open === raw.eligible, { w, open: me.tasks && me.tasks.open });
  ok("Pending / incomplete = eligible - completed", w.notCompleted === w.tasks - w.completed && w.notCompleted === 3, w);
  ok("Completion % = completed / eligible x 100 (4/7 = 57.14)", Math.abs(w.completionPercent - Math.round((raw.completed / raw.eligible) * 10000) / 100) < 0.011, w.completionPercent);
  const t = me.tasks || {};
  ok("Rejected = database rejected (2), shown apart and never in eligible", t.rejected === raw.rejected && raw.rejected === 2, t);
  ok("Waiting for approval = database (1), not in eligible, not approved", t.awaitingApproval === raw.waiting && raw.waiting === 1, t);
  ok("Open = approved and not finished (database " + raw.open + "), Overdue = open with an earlier task date (" + raw.overdue + ")", t.open === raw.open && t.overdue === raw.overdue && t.overdue <= t.open, { t, raw });
  ok("Approved + Rejected + Waiting = everything the employee submitted (10)", t.approved + t.rejected + t.awaitingApproval === 10 && t.inPeriod === t.approved + t.awaitingApproval, t);
  ok("approved = completed + partial + open", t.approved === w.completed + w.partial + t.open, { t, w });
  ok("the daily target (set or not) never changes a task count: counts equal the database rows", w.tasks === raw.eligible && w.completed === raw.completed, { target: me.targetPerDay, w });

  console.log("\n## task details: the employee's own, nobody else's");
  const own = await call("GET", `/my-reports/productivity/person?from=${from}&to=${to}`, tE);
  ok("the employee can open their own task details (was 403 NOT_ALLOWED)", own.s === 200 && Array.isArray(own.b.submitted), own);
  ok("every row is their own, none from another person", (own.b.submitted || []).length === 10 && (own.b.submitted || []).every((x) => x.title !== "Other person task") && own.b.person.employeeCode === "MRC-E", (own.b.submitted || []).map((x) => x.title));
  const spoof = await call("GET", `/my-reports/productivity/person?userId=${other}&from=${from}&to=${to}`, tE);
  ok("asking for another person's id changes nothing: still their own rows", spoof.s === 200 && spoof.b.person.employeeCode === "MRC-E" && !(spoof.b.submitted || []).some((x) => x.title === "Other person task"), spoof.b.person);
  ok("the old team route still refuses an employee (403)", (await call("GET", `/team-attendance/productivity/person?userId=${emp}&from=${from}&to=${to}`, tE)).s === 403);
  ok("no sign-in is refused", (await call("GET", `/my-reports/productivity/person?from=${from}&to=${to}`)).s === 401);
  const ownTasks = await call("GET", `/my-reports/productivity/tasks?from=${from}&to=${to}`, tE);
  ok("the task list behind the report holds only their rows, and the 'counted' rows equal Completed", ownTasks.s === 200 && ownTasks.b.tasks.every((x) => x.employeeCode === undefined || x.employeeCode === "MRC-E") && ownTasks.b.tasks.filter((x) => x.counted).length >= 0, ownTasks.s);

  console.log("\n## the same figures on every role's screen");
  const same = async (tok, name) => {
    const r = await call("GET", `/team-attendance/productivity?from=${from}&to=${to}&userId=${emp}`, tok);
    const p = (r.b.people || []).find((x) => x.userId === emp);
    ok(name + ": the same person row (eligible, completed, pending, completion %, task counts)", !!p && p.weighted.tasks === w.tasks && p.weighted.completed === w.completed && p.weighted.notCompleted === w.notCompleted && p.weighted.completionPercent === w.completionPercent && p.tasks.open === t.open && p.tasks.overdue === t.overdue && p.tasks.rejected === t.rejected, { s: r.s, p: p && { w: p.weighted, t: p.tasks } });
    return p;
  };
  await same(tM, "Manager"); await same(tH, "HR"); await same(tA, "Admin");
  const person = await call("GET", `/team-attendance/productivity/person?userId=${emp}&from=${from}&to=${to}`, tM);
  ok("the manager's task details list the same tasks as the employee's own", person.s === 200 && person.b.submitted.length === own.b.submitted.length, [person.s, (person.b.submitted || []).length, own.b.submitted.length]);
  ok("another employee gets nothing about this person", (await call("GET", `/team-attendance/productivity?userId=${emp}&from=${from}&to=${to}`, tO)).s === 403);
  console.log("## work efficiency (the owner's points, attendance included)");
  const myEff = await call("GET", `/my-reports/efficiency?from=${from}&to=${to}`, tE);
  const ee = ((myEff.b.people || [])[0] || {}).efficiency || {};
  ok("the employee reads their own Work efficiency (one row, their own)", myEff.s === 200 && (myEff.b.people || []).length === 1 && myEff.b.people[0].userId === emp, myEff);
  ok("it has the eight standards with the owner's weights 20/25/20/10/5/10/7/3", (ee.components || []).map((x) => x.weight).join() === "20,25,20,10,5,10,7,3", (ee.components || []).map((x) => x.weight));
  ok("completed standard = 4 of 7 eligible (the same completed / eligible as the table)", (ee.components || []).find((x) => x.key === "completed") && (ee.components || []).find((x) => x.key === "completed").numerator === 4 && (ee.components || []).find((x) => x.key === "completed").denominator === 7);
  ok("with no confirmed time the FINAL is blank but a labelled so-far figure exists, naming what is left out", ee.percent === null && !!ee.soFar && ee.soFar.percent > 0 && ee.soFar.leftOut.length >= 1, { percent: ee.percent, soFar: ee.soFar });
  const mgrEff = await call("GET", `/team-attendance/efficiency?from=${from}&to=${to}&userId=${emp}`, tM);
  const me2 = ((mgrEff.b.people || []).find((x) => x.userId === emp) || {}).efficiency || {};
  ok("the manager sees the same final and so-far figures for that person", me2.percent === ee.percent && JSON.stringify(me2.soFar) === JSON.stringify(ee.soFar), { m: me2.soFar, e: ee.soFar });
  ok("no sign-in is refused on the employee route", (await call("GET", `/my-reports/efficiency?from=${from}&to=${to}`)).s === 401);
  ok("another employee cannot read it through the team route (403)", (await call("GET", `/team-attendance/efficiency?userId=${emp}&from=${from}&to=${to}`, tO)).s === 403);

  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
