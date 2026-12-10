// A task entered for an EARLIER day keeps that day everywhere: work date, completion time, day views, the manager's queue and reports.
// (Bug: a finished task sent for 1 Dec got completedAt = the moment it was typed in (10 Dec), so completion-based screens put it on 10 Dec.)
// Disposable database only (see _guard.cjs):  TEST_DATABASE_URL=... TEST_API=http://localhost:5012/api node tests/late-task-dates.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5012/api";
const DB = process.env.TEST_DATABASE_URL;
require("./_guard.cjs").assertTestDb(DB);
const call = async (m, p, t, body) => {
  const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = txt; }
  return { s: r.status, b: j };
};
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 500))); };
const PW = "Tld@12345678";
const addDays = (s, n) => new Date(Date.parse(s + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const tz = (await q(`select timezone from platforms where id=$1`, [A]))[0].timezone;
  const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const PAST = addDays(TODAY, -6); // outside the default 3-day window: needs a reason
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    const ids = (await q(`select id from users where "employeeCode" like 'TLD-%'`)).map((r) => r.id);
    if (ids.length) {
      await q(`delete from task_late_details where "userId" = any($1)`, [ids]).catch(() => {});
      await q(`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" = any($1))`, [ids]).catch(() => {});
      await q(`delete from task_events where "taskId" in (select id from daily_tasks where "userId" = any($1))`, [ids]).catch(() => {});
      await q(`delete from daily_tasks where "userId" = any($1)`, [ids]);
      await q(`delete from notifications where "userId" = any($1)`, [ids]);
    }
    await q(`delete from teams where name like 'TLD %'`);
    await q(`delete from users where "employeeCode" like 'TLD-%'`).catch(() => {});
  };
  await wipe();
  const mk = async (code, first, role, reportsTo) => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","dateOfJoining","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Tld',$5,$6,'ACTIVE',false,true,'ACTIVE','2026-01-01',$7,now(),now()) returning id`, [A, code.toLowerCase() + "@tld.test", hash, first, code, role, reportsTo ?? null]))[0].id;
  const login = async (code) => (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) })).json()).token;
  const M = await mk("TLD-M", "Manager", "MANAGER");
  const E = await mk("TLD-E", "Emp", "EMPLOYEE", M);
  const P = (await q(`insert into teams (id,"platformId",name,"managerId","isActive","createdAt","updatedAt") values (gen_random_uuid(),$1,'TLD Alpha',$2,true,now(),now()) returning id`, [A, M]))[0].id;
  const tE = await login("TLD-E"), tM = await login("TLD-M");
  const row = (title, progress) => ({ key: title, title, description: "d " + title, teamId: P, taggedManagerId: M, hoursSpent: 1, weight: "MEDIUM", progress });

  // 1. a finished task for an earlier day, and a finished task for today
  const past = await call("POST", "/tasks/bulk", tE, { rows: [row("Past finished", "COMPLETED"), row("Past open", "IN_PROGRESS")], forDate: PAST, lateReason: "Forgot to enter it on the day" });
  ok("previous-day send accepted", past.s === 200 && past.b.submitted === 2, past);
  const now = await call("POST", "/tasks/bulk", tE, { rows: [row("Today finished", "COMPLETED")] });
  ok("today send accepted", now.s === 200 && now.b.submitted === 1, now);

  const r = await q(`select title, to_char(date,'YYYY-MM-DD') d, to_char("createdAt" at time zone $2,'YYYY-MM-DD') created, to_char("completedAt" at time zone $2,'YYYY-MM-DD') done, status::text from daily_tasks where "userId"=$1`, [E, tz]);
  const by = Object.fromEntries(r.map((x) => [x.title, x]));
  ok("past task keeps the selected work date", by["Past finished"].d === PAST && by["Past open"].d === PAST, by);
  ok("past task: submission time is the real time (today)", by["Past finished"].created === TODAY, by["Past finished"]);
  ok("past finished task: completion day is the work day, NOT today", by["Past finished"].done === PAST, by["Past finished"]);
  ok("past open task has no completion time", by["Past open"].done === null, by["Past open"]);
  ok("today task: work date, creation and completion are all today", by["Today finished"].d === TODAY && by["Today finished"].created === TODAY && by["Today finished"].done === TODAY, by["Today finished"]);

  // 2. employee views
  const todayList = await call("GET", "/tasks", tE);
  const todayTitles = [...(todayList.b.tasks ?? []), ...(todayList.b.awaiting ?? [])].map((t) => t.title);
  ok("employee today list shows only today's task", todayTitles.includes("Today finished") && !todayTitles.some((t) => t.startsWith("Past")), todayTitles);
  const dayView = await call("GET", `/tasks/day?date=${PAST}`, tE);
  const dayTitles = (dayView.b.tasks ?? []).map((t) => t.title).sort();
  ok("employee day view of the past date lists the past tasks (with that date)", dayTitles.join() === "Past finished,Past open" && (dayView.b.tasks ?? []).every((t) => t.date === PAST), dayView.b);
  const rangeView = await call("GET", `/tasks/range?from=${PAST}&to=${TODAY}`, tE);
  const rt = rangeView.b.tasks ?? rangeView.b.days?.flatMap((d) => d.tasks) ?? [];
  ok("employee range view keeps every task on its own date", rt.filter((t) => t.title.startsWith("Past")).every((t) => t.date === PAST) && rt.some((t) => t.title === "Today finished" && t.date === TODAY), rt.map((t) => [t.title, t.date]));

  // 3. manager queue: default range and a past range
  const qAll = await call("GET", "/tasks/review/queue", tM);
  const qTitles = (qAll.b.proposals ?? []).map((t) => t.title).sort();
  ok("manager sees all three waiting tasks with canAct", ["Past finished", "Past open", "Today finished"].every((t) => qTitles.includes(t)) && (qAll.b.proposals ?? []).every((t) => t.canAct), qAll.b);
  const pastRows = (qAll.b.proposals ?? []).filter((t) => t.title.startsWith("Past"));
  ok("manager queue rows carry the work date, the late flag and the real submission time", pastRows.length === 2 && pastRows.every((t) => t.date === PAST && t.late && String(t.late.submittedAt ?? t.createdAt ?? "").length > 0), pastRows.map((t) => [t.title, t.date, t.late]));
  const qPast = await call("GET", `/tasks/review/queue?from=${PAST}&to=${PAST}`, tM);
  // A waiting task the manager can decide is never hidden by the date filter (by design), so today's task may also be listed here.
  ok("manager date filter on the past day lists both past tasks under that date", (qPast.b.proposals ?? []).filter((t) => t.date === PAST).length === 2, (qPast.b.proposals ?? []).map((t) => [t.title, t.date]));
  const qToday = await call("GET", `/tasks/review/queue?from=${TODAY}&to=${TODAY}`, tM);
  ok("manager 'today' filter still lists today's task", (qToday.b.proposals ?? []).some((t) => t.title === "Today finished"), qToday.b);

  // 4. approval keeps the dates
  const id = (await q(`select id from daily_tasks where "userId"=$1 and title='Past finished'`, [E]))[0].id;
  const ap = await call("POST", `/tasks/review/${id}/approve`, tM, { approve: true });
  ok("tagged manager approves the backdated task", ap.s === 200, ap);
  const after = (await q(`select to_char(date,'YYYY-MM-DD') d, to_char("completedAt" at time zone $2,'YYYY-MM-DD') done, "approvalStatus"::text a from daily_tasks where id=$1`, [id, tz]))[0];
  ok("approval did not touch the work date or the completion day", after.d === PAST && after.done === PAST && after.a === "APPROVED", after);

  const stamps = (await q(`select to_char("approvedAt" at time zone $2,'YYYY-MM-DD') appr, to_char("createdAt" at time zone $2,'YYYY-MM-DD') created from daily_tasks where id=$1`, [id, tz]))[0];
  ok("approval time is the real approval day (today), the entry time is untouched, the work date is the past day", stamps.appr === TODAY && stamps.created === TODAY && after.d === PAST, stamps);

  // 4b. the one-off correction script for tasks saved BEFORE the fix (old behaviour: completedAt = entry moment)
  const { execFileSync } = require("node:child_process");
  const other = await mk("TLD-O", "Other", "EMPLOYEE", M);
  const otherTask = (await q(`insert into daily_tasks (id,"platformId","userId",date,title,status,"completedAt","approvalStatus","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,'Other person old-style','COMPLETED',now(),'PENDING',now(),now()) returning id`, [A, other, PAST]))[0].id;
  await q(`insert into task_late_details (id,"platformId","taskId","userId","lateByDays","outsideWindow","allowedDays",reason,"createdAt") values (gen_random_uuid(),$1,$2,$3,6,true,3,'x',now())`, [A, otherTask, other]).catch(() => {});
  await q(`update daily_tasks set "completedAt" = now() where id = $1`, [id]); // put the first task back to the OLD (wrong) state
  const snap = async () => JSON.stringify(await q(`select id, to_char(date,'YYYY-MM-DD') d, "createdAt", "approvedAt", "approvalStatus"::text a, status::text s from daily_tasks where "userId" = any($1) order by id`, [[E, other]]));
  const before2 = await snap();
  const run = (extra) => execFileSync("node", ["scripts/fix-backdated-completion.cjs", "--code=TLD-E", "--first=Emp", "--last=Tld", ...extra], { env: { ...process.env, FIX_DB_URL: DB }, encoding: "utf8" });
  const dry = run([]);
  ok("dry run lists the one task to correct and writes nothing", /to correct: 1/.test(dry) && (await snap()) === before2 && (await q(`select to_char("completedAt" at time zone $2,'YYYY-MM-DD') d from daily_tasks where id=$1`, [id, tz]))[0].d === TODAY, dry);
  let refused = false; try { execFileSync("node", ["scripts/fix-backdated-completion.cjs", "--code=TLD-E", "--first=Wrong", "--last=Name"], { env: { ...process.env, FIX_DB_URL: DB }, encoding: "utf8", stdio: "pipe" }); } catch { refused = true; }
  ok("a name that does not match the ID is refused", refused);
  const audBefore = (await q(`select count(*)::int n from audit_logs where path = '/scripts/fix-backdated-completion'`))[0].n;
  const applied = run(["--apply"]);
  ok("apply corrects it", /DONE: 1 task/.test(applied), applied);
  const fixed = (await q(`select to_char("completedAt" at time zone $2,'YYYY-MM-DD') d from daily_tasks where id=$1`, [id, tz]))[0].d;
  ok("the completion day is now the work day", fixed === PAST, fixed);
  const o = await q(`select to_char("completedAt" at time zone $2,'YYYY-MM-DD') d from daily_tasks where id=$1`, [otherTask, tz]);
  ok("another person's old-style task was not touched", o[0].d === TODAY, o);
  const after2 = JSON.parse(await snap()), b2 = JSON.parse(before2);
  ok("work dates, entry times, approval times, approval status and status are unchanged for everyone", JSON.stringify(after2) === JSON.stringify(b2), 0);
  ok("a second run finds nothing to do", /to correct: 0/.test(run([])));
  const aud = (await q(`select count(*)::int n from audit_logs where path = '/scripts/fix-backdated-completion'`))[0].n;
  ok("exactly one audit line was written by the apply (audit rows are permanent, so none is cleaned up)", aud === audBefore + 1, [audBefore, aud]);
  await q(`delete from task_late_details where "userId" = $1`, [other]);

  // 5. reports: completion day counts on the work day, not today
  const prodPast = await call("GET", `/team-attendance/productivity?from=${PAST}&to=${PAST}`, tM);
  const pp = (prodPast.b.people ?? prodPast.b.rows ?? []).find((p) => p.employeeCode === "TLD-E" || p.userId === E);
  const prodToday = await call("GET", `/team-attendance/productivity?from=${TODAY}&to=${TODAY}`, tM);
  const pt = (prodToday.b.people ?? prodToday.b.rows ?? []).find((p) => p.employeeCode === "TLD-E" || p.userId === E);
  ok("report for the past day counts the finished task as completed (none after the cutoff)", !!pp && pp.weighted.completed === 1 && pp.weighted.completedAfterCutoff === 0, pp && pp.weighted);
  ok("report for today does not include the past task", !pt || pt.weighted.tasks === 0, pt && pt.weighted);

  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
