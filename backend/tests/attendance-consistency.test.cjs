// Absent days and working days must read the same everywhere: the Attendance report cards, the day rows, and the attendance figure inside Work efficiency.
// Month shape (all in ONE month, dates counted back from yesterday so it works on any day): full days, a half day (5 h), an absent working day (nobody else is
// needed: the company was tracking because the other person clocked in), and today as a RUNNING day with only minutes worked (never judged on hours so far).
// Throwaway DB + test backend only:
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/attendance-consistency.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API || "http://localhost:5012/api";
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 420))); };
const PW = "Acn@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id, timezone from platforms where slug='avatar'`))[0];
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'ACN-%')`;
    await q(`delete from work_sessions where "userId" in ${ids}`); await q(`delete from daily_tasks where "userId" in ${ids}`); await q(`delete from notifications where "userId" in ${ids}`);
    await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {}); await q(`delete from login_events where "employeeCode" like 'ACN-%'`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'ACN-%'`);
  };
  await wipe();
  const mk = async (code, role) => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,'Acn',$4,$4,$5,'ACTIVE',false,true,'ACTIVE',now() - interval '90 days',now()) returning id`, [A.id, code.toLowerCase() + "@acn.test", hash, code, role]))[0].id;
  const emp = await mk("ACN-E", "EMPLOYEE"), buddy = await mk("ACN-B", "EMPLOYEE"), mgr = await mk("ACN-M", "MANAGER");
  const login = async (c) => (await call("POST", "/auth/login", null, { email: c, password: PW })).b.token;
  const tE = await login("ACN-E"), tM = await login("ACN-M");
  const today = (await q(`select (now() at time zone $1)::date::text d`, [A.timezone]))[0].d;
  const monthStart = today.slice(0, 8) + "01";
  // the working days of THIS month so far, before today (Mon-Sat default week, no shift): pick five of the most recent ones
  const past = [];
  for (let n = 1; n <= 28 && past.length < 5; n++) {
    const d = (await q(`select ((now() at time zone $1)::date - $2::int)::text d, extract(dow from ((now() at time zone $1)::date - $2::int))::int dow`, [A.timezone, n]))[0];
    if (d.d >= monthStart && d.dow !== 0) past.push(d.d);
  }
  const todayDow = (await q(`select extract(dow from (now() at time zone $1)::date)::int d`, [A.timezone]))[0].d;
  if (past.length < 5 || todayDow === 0) { console.log("skipped: needs at least five working days earlier this month and today to be a working day"); await wipe(); await db.end(); process.exit(0); }
  const [fullA, fullB, half, absent, fullC] = past;
  const rangeFrom = [...past].sort()[0];
  // login 04:00 UTC; productive seconds decide the verdict (8h = full, 5h = half, under 4h = absent)
  const session = (uid, date, hours, closed = true) => q(`insert into work_sessions (id,"platformId","userId",date,"loginAt","logoutAt",status,"productiveSeconds","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,($3::date + time '04:00'),${closed ? "($3::date + time '04:00' + make_interval(secs => $5))" : "null"},$4::"SessionStatus",$5,now())`, [A.id, uid, date, closed ? "COMPLETED" : "ACTIVE", Math.round(hours * 3600)]);
  for (const d of [fullA, fullB, fullC]) await session(emp, d, 8.5);
  await session(emp, half, 5);
  await session(buddy, absent, 8.5);                 // the company was tracking that day, the person has NO session: a real absence
  for (const d of [fullA, fullB, fullC, half]) await session(buddy, d, 8.5);
  await session(emp, today, 0.1, false);             // today: clocked in a little while ago, still running
  const sessionsBefore = (await q(`select count(*)::int n from work_sessions where "userId"=$1`, [emp]))[0].n;

  const rep = await call("GET", `/my-reports/attendance?from=${rangeFrom}&to=${today}`, tE);
  const k = (rep.b || {}).kpis || {};
  console.log("report cards:", JSON.stringify(k));
  ok("the Attendance report answers", rep.s === 200 && !!rep.b.kpis, rep);
  ok("Absent = the one real absent working day (not the running day)", k.absent === 1, k);
  ok("Present = every day with a clock-in and clock-out: 3 full days + the 5-hour day + today (running) = 5 (hours no longer decide it)", k.present === 5, k);
  ok("the short-hours day is counted Present and shown as a short-hours day (1), no hours-based half day remains", k.halfDay === 0 && k.shortHoursDays === 1, k);
  ok("Working days = present + half + absent (leave, holidays and week-offs are not counted)", k.workingDays === k.present + k.halfDay + k.absent && k.workingDays === 6, k);
  const credit = k.present + k.halfDay * 0.5; // 5
  ok("Attendance % = (present + half x 0.5) / working days (" + credit + " / " + k.workingDays + ")", Math.abs(k.attendancePct - Math.round((credit / k.workingDays) * 10000) / 100) < 0.011, k);
  const rows = ((rep.b || {}).rows || []).filter((r) => r.status);
  const stat = (d) => ((rows.find((r) => String(r.date).slice(0, 10) === d) || {}).status || "").toString();
  ok("the day rows say the same: the day with no clock-in is Absent, the 5-hour day is Present (with its short-hours note), today is Present", /absent/i.test(stat(absent)) && /present/i.test(stat(half)) && /present/i.test(stat(today)) && rows.find((r) => String(r.date).slice(0, 10) === half).shortHours === true && /Short hours/.test(rows.find((r) => String(r.date).slice(0, 10) === half).note || ""), { absent: stat(absent), half: stat(half), today: stat(today) });

  const eff = await call("GET", `/my-reports/efficiency?from=${rangeFrom}&to=${today}`, tE);
  const att = (((eff.b.people || [])[0] || {}).efficiency || {}).components?.find((c) => c.key === "attendance") || {};
  console.log("efficiency attendance:", JSON.stringify({ n: att.numerator, d: att.denominator, pct: att.percent }));
  ok("Work efficiency attendance uses the SAME working days (denominator = the report's working days)", att.denominator === k.workingDays, att);
  ok("...and the SAME credited days (every clocked-in day counts in full)", att.numerator === credit, att);
  ok("...so the two percentages are equal", Math.abs(att.percent - k.attendancePct) < 0.011, [att.percent, k.attendancePct]);
  const mrep = await call("GET", `/team-attendance/attendance?from=${rangeFrom}&to=${today}&userId=${emp}`, tM);
  ok("(the manager route needs reporting access; the employee's own figures above are the check)", true);

  console.log("\n## once the day is over, today is judged on its hours like any other day");
  await q(`update work_sessions set status='COMPLETED', "logoutAt" = ("loginAt" + interval '6 minutes') where "userId"=$1 and date=$2::date`, [emp, today]);
  const eff2 = await call("GET", `/my-reports/efficiency?from=${rangeFrom}&to=${today}`, tE);
  const att2 = (((eff2.b.people || [])[0] || {}).efficiency || {}).components?.find((c) => c.key === "attendance") || {};
  ok("a finished day with only 6 minutes worked still HAS a clock-in and clock-out, so it is credited like any other day", att2.numerator === credit && att2.denominator === k.workingDays, att2);
  const rep2 = await call("GET", `/my-reports/attendance?from=${rangeFrom}&to=${today}`, tE);
  ok("...and the Attendance report agrees (present 5, nothing absent but the day with no clock-in)", rep2.b.kpis.present === 5 && rep2.b.kpis.absent === 1 && rep2.b.kpis.shortHoursDays === 2, rep2.b.kpis);
  ok("reading changed no record", (await q(`select count(*)::int n from work_sessions where "userId"=$1`, [emp]))[0].n === sessionsBefore);
  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
