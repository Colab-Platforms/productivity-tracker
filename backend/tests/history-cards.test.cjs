// "My History" cards audited against the raw database rows, for an Employee, a Manager (with self-managed tasks), and HR; the same figures on the Reports and
// Timesheet screens; the date range changes every card. Throwaway DB + test backend only:
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/history-cards.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API || "http://localhost:5012/api";
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 420))); };
const PW = "Hcd@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id, timezone from platforms where slug='avatar'`))[0];
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'HCD-%')`;
    await q(`delete from task_self_details where "userId" in ${ids}`).catch(() => {});
    await q(`delete from work_sessions where "userId" in ${ids}`); await q(`delete from daily_tasks where "userId" in ${ids}`); await q(`delete from notifications where "userId" in ${ids}`);
    await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {}); await q(`delete from login_events where "employeeCode" like 'HCD-%'`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'HCD-%'`);
  };
  await wipe();
  const mk = async (code, role, boss = null) => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,'Hcd',$4,$4,$5,'ACTIVE',false,true,'ACTIVE',$6,now() - interval '90 days',now()) returning id`, [A.id, code.toLowerCase() + "@hcd.test", hash, code, role, boss]))[0].id;
  const mgr = await mk("HCD-M", "MANAGER"), emp = await mk("HCD-E", "EMPLOYEE", mgr), hr = await mk("HCD-H", "HR");
  const login = async (c) => (await call("POST", "/auth/login", null, { email: c, password: PW })).b.token;
  const [tE, tM, tH] = [await login("HCD-E"), await login("HCD-M"), await login("HCD-H")];
  const today = (await q(`select (now() at time zone $1)::date::text d`, [A.timezone]))[0].d;
  const dow = (await q(`select extract(dow from (now() at time zone $1)::date)::int d`, [A.timezone]))[0].d;
  const back = async (n) => (await q(`select ((now() at time zone $1)::date - $2::int)::text d`, [A.timezone, n]))[0].d;
  const days = []; for (let n = 1; n <= 12 && days.length < 4; n++) { const d = await back(n); const w = (await q(`select extract(dow from $1::date)::int w`, [d]))[0].w; if (w !== 0) days.push(d); }
  const [d1, d2, d3, d4] = days; const oldest = days[days.length - 1];
  // logins in company time: 09:30 on time, 10:40 late (arrival rule), 09:44 on time (inside the buffer), 10:05 late. Sessions are closed with exact hours.
  const sess = (uid, date, loginHHMM, hours, flagged = false) => q(`insert into work_sessions (id,"platformId","userId",date,"loginAt","logoutAt",status,"productiveSeconds","wasLateLogin","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,(($3::date + $4::time) at time zone $6 at time zone 'utc'),(($3::date + $4::time) at time zone $6 at time zone 'utc') + make_interval(secs => $5),'COMPLETED',$5,$7,now())`, [A.id, uid, date, loginHHMM, Math.round(hours * 3600), A.timezone, flagged]);
  await sess(emp, d1, "09:30", 8.5);          // on time
  await sess(emp, d2, "10:40", 7.0);          // late by the arrival rule; the stored shift flag is false (no shift), like the real data
  await sess(emp, d3, "09:44", 8.0);          // inside the buffer: on time
  await sess(emp, d4, "10:05", 6.5);          // late by the arrival rule
  // a RUNNING session today with a stale stored figure of 0 (clocked in 3 hours ago, one 30-minute lunch break)
  const running = dow !== 0;
  if (running) {
    await q(`insert into work_sessions (id,"platformId","userId",date,"loginAt",status,"productiveSeconds","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,(now() at time zone 'utc') - interval '180 minutes','ACTIVE',0,now())`, [A.id, emp, today]);
    const sid = (await q(`select id from work_sessions where "userId"=$1 and date=$2::date`, [emp, today]))[0].id;
    await q(`insert into tracker_breaks (id,"workSessionId","breakType","startedAt","endedAt","durationSeconds") values (gen_random_uuid(),$1,'LUNCH'::"BreakType",(now() at time zone 'utc') - interval '120 minutes',(now() at time zone 'utc') - interval '90 minutes',1800)`, [sid]);
  }
  // tasks of the employee: 3 completed (rated 5,4 + one unrated), 1 open, 1 rejected
  const task = (uid, title, status, approval, date, done = null) => q(`insert into daily_tasks (id,"platformId","userId",date,title,weight,status,"approvalStatus","approvedById","approvedAt","completedAt","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,'MEDIUM',$5::"TaskStatus",$6::"TaskApprovalStatus",$7,now(),${done ? "(" + `$3::date + time '12:00'` + ")" : "null"},now(),now()) returning id`, [A.id, uid, date, title, status, approval, approval === "APPROVED" ? mgr : null]).then((r) => r[0].id);
  const e1 = await task(emp, "E done 1", "COMPLETED", "APPROVED", d1, true), e2 = await task(emp, "E done 2", "COMPLETED", "APPROVED", d2, true), e3 = await task(emp, "E done 3", "COMPLETED", "APPROVED", d3, true);
  await task(emp, "E open", "IN_PROGRESS", "APPROVED", d4); await task(emp, "E rejected", "PENDING", "REJECTED", d4);
  const rate = async (id, stars) => call("POST", `/tasks/review/${id}/rating`, tM, { rating: stars, comment: "ok" });
  // manager rates through the real route (needs the task to be tagged to him or reporting line: he is the employee's reporting manager)
  const r1 = await rate(e1, 5), r2 = await rate(e2, 4);
  // manager's OWN self-managed completed tasks (no rating can ever exist)
  const m1 = await task(mgr, "M self 1", "COMPLETED", "APPROVED", d1, true), m2 = await task(mgr, "M self 2", "COMPLETED", "APPROVED", d2, true), m3 = await task(mgr, "M self open", "IN_PROGRESS", "APPROVED", d3);
  for (const t of [m1, m2, m3]) await q(`insert into task_self_details ("taskId","platformId","userId","updatedAt") values ($1,$2,$3,now())`, [t, A.id, mgr]).catch(() => {});
  await sess(mgr, d1, "09:20", 8); await sess(mgr, d2, "09:30", 8);
  await sess(hr, d1, "10:30", 7.5);

  const runLate = running ? (await q(`select (extract(hour from (l at time zone $1))*60 + extract(minute from (l at time zone $1)))::int > 585 as late from (select "loginAt" at time zone 'utc' as l from work_sessions where "userId"=$2 and date=$3::date) t`, [A.timezone, emp, today]))[0].late : false;
  // a HALF-day leave on a day the employee clocked in (the other half was worked), and a FULL-day leave with no clock-in
  await q(`insert into leave_days (id,"platformId","userId",date,"leaveType","isHalfDay","isFirstHalf","markedById","createdAt") values (gen_random_uuid(),$1,$2,$3::date,'CASUAL',true,false,$4,now())`, [A.id, emp, d3, mgr]);
  if (running) await q(`insert into leave_days (id,"platformId","userId",date,"leaveType","isHalfDay","isFirstHalf","markedById","createdAt") values (gen_random_uuid(),$1,$2,$3::date,'CASUAL',true,true,$4,now())`, [A.id, emp, today, mgr]);
  const sessionsBefore = (await q(`select count(*)::int n from work_sessions where "userId"=$1`, [emp]))[0].n;
  const H = async (tok, from, to) => (await call("GET", `/tracker/history?from=${from}&to=${to}`, tok)).b;
  const rangeFrom = oldest;
  const h = await H(tE, rangeFrom, today); const s = h.summary || {};
  const nSess = running ? 5 : 4;

  console.log("\n## Employee cards vs the raw rows");
  ok("Days worked = the days with a clock-in record in the range (" + nSess + ")", s.daysWorked === nSess, s);
  ok("Days late = clock-ins after 09:45 by the arrival rule (10:40 and 10:05; today's login is on a half-day leave, so it is not counted late), although NO stored shift flag exists", s.daysLate === 2 && (await q(`select count(*)::int n from work_sessions where "userId"=$1 and "wasLateLogin"`, [emp]))[0].n === 0, { daysLate: s.daysLate });
  const finished = 8.5 + 7 + 8 + 6.5;
  if (running) {
    const todayRow = h.rows.find((r) => r.date === today);
    const storedRaw = (await q(`select "productiveSeconds" p from work_sessions where "userId"=$1 and date=$2::date`, [emp, today]))[0].p;
    ok("the running day is worked out live (about 2.5 h = 3 h on site minus a 30-min lunch), not the stale stored 0", storedRaw === 0 && Math.abs(todayRow.productiveSeconds - 9000) < 120, { stored: storedRaw, shown: todayRow.productiveSeconds });
  }
  ok("Total productive = the sum of every day's productive time, finished days exactly as recorded", Math.abs(s.totalProductive - (finished * 3600 + (running ? 9000 : 0))) < 120, { total: s.totalProductive, expected: finished * 3600 + (running ? 9000 : 0) });
  ok("a half-day leave on a day he clocked in still counts as a day worked, with its hours (nothing is dropped)", h.rows.some((r) => r.date === d3 && r.onLeave === false && r.halfDayLeave === true) && s.daysWorked === nSess && s.daysOnLeave === 0, { rows: h.rows.map((r) => [r.date, r.onLeave, r.halfDayLeave]), s });
  ok("Average productive = total / days worked", s.avgProductive === Math.round(s.totalProductive / s.daysWorked), s);
  const w = s.weighted || {};
  ok("Overall Performance: eligible 4 (3 done + 1 open), completed 3, rated 2, 1 awaiting evaluation", w.tasks === 4 && w.completed === 3 && w.ratedTasks === 2 && w.awaitingRating === 1, w);
  ok("...status is Provisional (some rated, one waiting), the 60/40 formula unchanged: 75% x 0.6 + 90% x 0.4 = 81", w.status === "PROVISIONAL" && Math.abs(w.percent - 81) < 0.01, w);
  ok("Average task score is the average of the daily task scores (a number, not zero-filled)", typeof s.avgTaskScore === "number", s.avgTaskScore);

  console.log("\n## Manager: own self-managed tasks are not 'awaiting evaluation'");
  const hm = await H(tM, rangeFrom, today); const sm = hm.summary || {}, wm = sm.weighted || {};
  ok("2 of 3 own tasks completed, none can be rated: the score is the completion alone (66.67), status Final, not Awaiting evaluation", wm.status === "FINAL" && Math.abs(wm.percent - 66.67) < 0.01 && wm.ratingNotApplicable === true && wm.awaitingRating === 0, wm);
  ok("self-managed count is reported", wm.selfManagedTasks === 3, wm);
  ok("the manager's days late: 09:20 and 09:30 are on time (0)", sm.daysLate === 0 && sm.daysWorked === 2, sm);

  console.log("\n## HR");
  const hh = await H(tH, rangeFrom, today);
  ok("HR: one session at 10:30 = 1 day worked, 1 late day, 7.5 h total, no tasks = N/A (not 0)", hh.summary.daysWorked === 1 && hh.summary.daysLate === 1 && Math.round(hh.summary.totalProductive / 36) / 100 === 7.5 && hh.summary.weighted.status === "NO_TASKS" && hh.summary.weighted.percent === null, hh.summary);

  console.log("\n## the date range drives every card");
  const one = await H(tE, d2, d2); const so = one.summary;
  ok("one day (the late 7 h day): 1 worked, 1 late, 7 h, 1 task completed and rated 4 stars", so.daysWorked === 1 && so.daysLate === 1 && Math.abs(so.totalProductive - 7 * 3600) < 5 && so.weighted.tasks === 1 && so.weighted.completed === 1 && so.weighted.averageRating === 4, so);
  const none = await H(tE, "2020-01-01", "2020-01-05");
  ok("a range with no records: 0 days, no score (N/A), no invented values", none.summary.daysWorked === 0 && none.summary.daysLate === 0 && none.summary.totalProductive === 0 && none.summary.weighted.percent === null && none.summary.avgTaskScore === null, none.summary);

  console.log("\n## the same figures on the other screens");
  const rep = await call("GET", `/reports?from=${rangeFrom}&to=${today}&userId=${emp}&groupBy=person`, tM);
  const rp = ((rep.b || {}).people || []).find((p) => p.userId === emp) || {};
  ok("Reports (manager's view of this person): the same days present, late days and productive time", rp.daysPresent === s.daysWorked && rp.lateDays === s.daysLate && Math.abs(rp.productiveSeconds - s.totalProductive) < 120, { rp: { d: rp.daysPresent, l: rp.lateDays, p: rp.productiveSeconds }, s });
  ok("Reports gives the same Overall Performance Score", rp.weighted && rp.weighted.percent === w.percent && rp.weighted.status === w.status, rp.weighted);
  const ts = await call("GET", `/tracker/timesheet?from=${rangeFrom}&to=${today}`, tE);
  ok("Timesheet totals: the same productive time and late days", ts.s === 200 && Math.abs(ts.b.totals.productiveSeconds - s.totalProductive) < 120 && ts.b.totals.lateDays === s.daysLate, ts.b && ts.b.totals);
  const repM = await call("GET", `/reports?from=${rangeFrom}&to=${today}&userId=${mgr}&groupBy=person`, tH);
  const rpm = ((repM.b || {}).people || []).find((p) => p.userId === mgr) || {};
  ok("Reports for the manager: the same Final / completion-only score as his own History", rpm.weighted && rpm.weighted.status === "FINAL" && rpm.weighted.percent === wm.percent && rpm.weighted.ratingNotApplicable === true, rpm.weighted);
  const ar = await call("GET", `/team-attendance/attendance?from=${rangeFrom}&to=${today}&userId=${emp}`, tM);
  ok("the Attendance report shows the same Late days as My History (arrival rule), beside an Attendance % that late arrival does not change", ar.s === 200 && ar.b.kpis.lateDays === s.daysLate && typeof ar.b.kpis.attendancePct === "number", ar.b && ar.b.kpis);
  ok("the Attendance report also says how many leave days and holidays are not counted as working days", typeof ar.b.kpis.leaveDays === "number" && typeof ar.b.kpis.holidayDays === "number", ar.b && ar.b.kpis);
  if (running) { const live = await call("GET", "/tracker/team", tM); const me = (Array.isArray(live.b) ? live.b : live.b.people || live.b.members || []).find((x) => x.userId === emp || x.id === emp); ok("Live Team: a person on a HALF-day leave who is clocked in and working is not shown as On leave", !!me && me.status !== "ON_LEAVE", me && me.status); }
  ok("reading changed no record", (await q(`select count(*)::int n from work_sessions where "userId"=$1`, [emp]))[0].n === sessionsBefore);
  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
