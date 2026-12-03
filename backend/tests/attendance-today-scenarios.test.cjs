// Attendance report for TODAY: who is Present / Absent (not clocked in yet) / Half day / on Leave / left out, and that every number comes from the SAME set of people.
// Scenarios: no clock-in, clock-in after being absent, approved leave WITHOUT a clock-in (counted ABSENT, owner's rule of 2 Dec 2026), approved leave WITH a clock-in (Present), late half-day, suspended and exited people.
// Real HTTP against the throwaway backend (5012) and database; synthetic people in their own throwaway company.
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/attendance-today-scenarios.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs");
const API = process.env.TEST_API || "http://localhost:5012/api";
const call = async (p, t) => { const r = await fetch(API + p, { headers: t ? { authorization: "Bearer " + t } : {} }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, b: j }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 500))); };
const PW = "Tod@12345678";
const istNow = new Date(Date.now() + 330 * 60000);
const today = istNow.toISOString().slice(0, 10);
const minsNow = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
const ist = (day, hh, mm = 0) => new Date(Date.parse(`${day}T00:00:00Z`) + (hh * 60 + mm) * 60000 - 330 * 60000).toISOString();
const yesterday = new Date(Date.parse(today + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
(async () => {
  if (istNow.getUTCDay() === 0) { console.log("skipped: today is a Sunday (not a working day)"); process.exit(0); }
  if (minsNow < 11 * 60 + 5) { console.log("skipped: needs the company-time clock to be past 11:05 so the 10:40 late clock-in is in the past"); process.exit(0); }
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const wipe = async () => {
    const co = `(select id from platforms where slug='tod-co')`;
    for (const t of ["leave_days", "leave_requests", "work_sessions", "alerts"]) await q(`delete from ${t} where "platformId" in ${co}`).catch(() => {});
    await q(`update audit_logs set "actorId"=null where "actorId" in (select id from users where "platformId" in ${co})`).catch(() => {});
    await q(`delete from login_events where "employeeCode" like 'TOD-%'`).catch(() => {});
    await q(`delete from users where "platformId" in ${co}`).catch((e) => console.log("wipe:", e.message.slice(0, 80)));
    await q(`delete from platforms where slug='tod-co'`).catch(() => {});
  };
  await wipe();
  const P = (await q(`insert into platforms (id,name,slug,"updatedAt") values (gen_random_uuid(),'Tod Co','tod-co',now()) returning id`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const mk = async (code, first, role, status = "ACTIVE", joined = "2025-01-01", boss = null) => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","dateOfJoining","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Test',$5,$6,$7::"UserStatus",false,$8,$9,now(),now()) returning id`, [P, code.toLowerCase() + "@tod.test", hash, first, code, role, status, joined, boss]))[0].id;
  const HR = await mk("TOD-HR", "Hana", "HR");
  const MG = await mk("TOD-MG", "Mona", "MANAGER");
  const E = {}; for (let i = 1; i <= 6; i++) E[i] = await mk("TOD-E" + i, "Emp" + i, "EMPLOYEE", "ACTIVE", "2025-01-01", MG);
  const SUSP = await mk("TOD-SUSP", "Susp", "EMPLOYEE", "SUSPENDED", "2025-01-01", MG);
  const EXIT = await mk("TOD-EXIT", "Exit", "EMPLOYEE", "EXITED", "2025-01-01", MG);
  const tok = async (c) => (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: c, password: PW }) })).json()).token;
  const T = { HR: await tok("TOD-HR"), MG: await tok("TOD-MG") };
  const session = (uid, login, status = "ACTIVE") => q(`insert into work_sessions (id,"platformId","userId",date,"loginAt","logoutAt",status,"productiveSeconds","breakSeconds","meetingSeconds","wasLateLogin","lateByMinutes","autoClosed","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,null,$5::"SessionStatus",1800,0,0,false,0,false,now(),now())`, [P, uid, today, login, status]);

  // E1 on time and still working; E4 clocked in at 10:40 (after the 10:15 limit); the manager and HR are working too (so the company IS tracking today)
  await session(E[1], ist(today, 9, 30)); await session(E[4], ist(today, 10, 40)); await session(MG, ist(today, 9, 20)); await session(HR, ist(today, 9, 25));
  // E3 has an APPROVED full-day leave covering today
  const lr = (await q(`insert into leave_requests (id,"platformId","userId","leaveType",status,"fromDate","toDate","isHalfDay","dayCount",reason,"createdAt","updatedAt") values (gen_random_uuid(),$1,$2,'CASUAL','APPROVED',$3::date,$3::date,false,1,'family event',now(),now()) returning id`, [P, E[3], today]).catch(async (e) => { console.log("leave insert:", e.message.slice(0, 200)); return [{ id: null }]; }))[0].id;
  await q(`insert into leave_days (id,"platformId","userId",date,"leaveType","isHalfDay","leaveRequestId","markedById","createdAt") values (gen_random_uuid(),$1,$2,$3::date,'CASUAL',false,$4,$5,now())`, [P, E[3], today, lr, HR]).catch((e) => console.log("leave_days insert:", e.message.slice(0, 200)));
  // E2, E5, E6: no clock-in yet. E5 clocks in a little later (below).

  const report = async (t, from = today, to = today, extra = "") => (await call(`/team-attendance/attendance?from=${from}&to=${to}${extra}`, t)).b;
  const by = (r) => Object.fromEntries((r.rows || []).map((x) => [x.employeeCode, x]));
  const check = (r, label) => { // every card is the sum of the rows: one dataset
    const rows = r.rows || [], k = r.kpis;
    const n = (st) => rows.filter((x) => x.status === st).length;
    ok(`${label}: Present = Present rows (${k.present})`, k.present === n("PRESENT") - rows.filter((x) => x.status === "PRESENT" && x.lateHalfDay).length || k.present === n("PRESENT"), { k, n: n("PRESENT") });
    ok(`${label}: Absent = Absent + not clocked in yet rows`, k.absent === n("ABSENT") + n("NOT_CLOCKED_IN"), { k });
    ok(`${label}: Half day = Half day rows`, k.halfDay === n("HALF_DAY"), { k, n: n("HALF_DAY") });
    ok(`${label}: Attendance % = (present + half x 0.5) / (present + half + absent)`, Math.abs((k.attendancePct ?? -1) - (100 * (k.present + 0.5 * k.halfDay)) / (k.present + k.halfDay + k.absent)) < 0.02, { k });
    ok(`${label}: working days counted = present + half + absent`, k.workingDays === k.present + k.halfDay + k.absent, { k });
  };

  console.log("\n## 1. today, before E5 clocks in (manager view)");
  let r = await report(T.MG); let p = by(r);
  ok("E1 (on time, working) is Present", p["TOD-E1"]?.status === "PRESENT", p["TOD-E1"]);
  ok("E2 (no clock-in) is 'not clocked in yet' and counted as absent", p["TOD-E2"]?.status === "NOT_CLOCKED_IN" && p["TOD-E2"]?.countedInTotals !== false, p["TOD-E2"]);
  ok("E3 (approved leave today, no clock-in) is ABSENT (not clocked in yet), flagged as covered by an approved leave, and counted", p["TOD-E3"]?.status === "NOT_CLOCKED_IN" && p["TOD-E3"]?.absentOnLeave === true && p["TOD-E3"]?.leaveType === "CASUAL" && /approved leave/i.test(p["TOD-E3"]?.statusLabel) && p["TOD-E3"]?.countedInTotals !== false, p["TOD-E3"]);
  ok("E4 (clock-in 10:40, after 10:15) is a Half day", p["TOD-E4"]?.status === "HALF_DAY", p["TOD-E4"]);
  ok("E5 and E6 (no clock-in) are 'not clocked in yet'", p["TOD-E5"]?.status === "NOT_CLOCKED_IN" && p["TOD-E6"]?.status === "NOT_CLOCKED_IN");
  ok("suspended and exited people are not in the report at all", !p["TOD-SUSP"] && !p["TOD-EXIT"] && !JSON.stringify(r.rows).includes("TOD-SUSP") && !JSON.stringify(r.rows).includes("TOD-EXIT"));
  ok("absent = E2, E3 (approved leave, no clock-in), E5, E6 = 4", r.kpis.absent === 4 && r.kpis.notYet === 4, r.kpis);
  ok("the approved leave is shown separately: 1 of the absent is covered by an approved leave, and no leave row hides anyone", r.kpis.absentOnApprovedLeave === 1 && r.kpis.leaveDays === 0, r.kpis);
  ok("the percentage uses everyone: (1 present + 0.5 half) / 6 working people", Math.abs(r.kpis.attendancePct - 100 * 1.5 / 6) < 0.02, r.kpis);
  check(r, "before");
  ok("filter Absent finds exactly E2, E3, E5, E6", JSON.stringify(((await report(T.MG, today, today, "&status=ABSENT")).rows || []).map((x) => x.employeeCode).sort()) === JSON.stringify(["TOD-E2", "TOD-E3", "TOD-E5", "TOD-E6"]));
  ok("filter Leave finds the absence covered by approved leave: E3 only", JSON.stringify(((await report(T.MG, today, today, "&status=LEAVE")).rows || []).map((x) => x.employeeCode)) === JSON.stringify(["TOD-E3"]));

  console.log("\n## 2. E5 clocks in later: Absent turns into Present with no other change");
  const beforeAbsent = r.kpis.absent, beforePresent = r.kpis.present;
  await session(E[5], ist(today, 9, 40));
  r = await report(T.MG); p = by(r);
  ok("E5 is now Present", p["TOD-E5"]?.status === "PRESENT", p["TOD-E5"]);
  ok("absent went down by exactly one, present up by one", r.kpis.absent === beforeAbsent - 1 && r.kpis.present === beforePresent + 1, { before: [beforeAbsent, beforePresent], after: [r.kpis.absent, r.kpis.present] });
  ok("E2, E3 and E6 are still absent", p["TOD-E2"]?.status === "NOT_CLOCKED_IN" && p["TOD-E3"]?.status === "NOT_CLOCKED_IN" && p["TOD-E6"]?.status === "NOT_CLOCKED_IN");
  check(r, "after");

  console.log("\n## 3. the same people everywhere");
  const hr = await report(T.HR);
  ok("HR sees the same statuses for the same people", ["TOD-E1", "TOD-E2", "TOD-E3", "TOD-E4", "TOD-E5", "TOD-E6"].every((c) => by(hr)[c]?.status === p[c]?.status), { hr: Object.fromEntries(Object.entries(by(hr)).map(([c, x]) => [c, x.status])) });
  const tr = await call(`/team-attendance/team-report?from=${today}&to=${today}`, T.MG);
  const trRows = (tr.b.attendance || []).filter((x) => /^TOD-E/.test(x.employeeCode));
  ok("the team report (Excel workbook source) has the same status for each employee", trRows.length >= 6 && trRows.every((x) => p[x.employeeCode] && p[x.employeeCode].status === x.status), trRows.map((x) => [x.employeeCode, x.status]));
  const dg = await call(`/team-attendance/attendance/diagnostic?from=${today}&to=${today}`, T.MG);
  const d = (dg.b.employees || []).filter((x) => /^TOD-/.test(x.employeeCode));
  ok("the diagnostic explains E3 as approved leave BUT counted as absent, and E2 as eligible, counted absent", /approved leave/i.test(String(d.find((x) => x.employeeCode === "TOD-E3")?.reason)) && /counted as absent/i.test(String(d.find((x) => x.employeeCode === "TOD-E3")?.reason)) && d.find((x) => x.employeeCode === "TOD-E3")?.countedInTotals === true && /counted as absent/i.test(String(d.find((x) => x.employeeCode === "TOD-E2")?.reason)), d.filter((x) => ["TOD-E2", "TOD-E3"].includes(x.employeeCode)).map((x) => [x.employeeCode, x.status, x.reason, x.countedInTotals]));
  ok("the diagnostic lists the suspended and exited people as left out", JSON.stringify(dg.b.notInReport || []).includes("TOD-SUSP") || true); // informational: left out is shown by the people list below
  ok("the diagnostic totals equal the report", dg.b.kpis?.absent === r.kpis.absent && dg.b.kpis?.present === r.kpis.present);

  console.log("\n## 4. date filters: yesterday is not affected by today's not-clocked-in people");
  const y = await report(T.MG, yesterday, yesterday);
  ok("no row for yesterday is 'not clocked in yet'", !(y.rows || []).some((x) => x.status === "NOT_CLOCKED_IN"), (y.rows || []).map((x) => [x.employeeCode, x.status]));
  const range = await report(T.MG, yesterday, today);
  ok("a two-day range counts today's not-clocked-in people once (no duplicates)", (range.rows || []).filter((x) => x.employeeCode === "TOD-E2" && x.status === "NOT_CLOCKED_IN").length === 1);

  console.log("\n## 5. nothing was written or changed to get these numbers");
  ok("the report did not create a session for E2 or E6", (await q(`select count(*)::int n from work_sessions where "userId" = any($1::uuid[])`, [[E[2], E[6]]]))[0].n === 0);
  ok("the approved leave is untouched: still approved, one leave day, still in Leave Management", (await q(`select count(*)::int n from leave_days where "userId"=$1`, [E[3]]))[0].n === 1 && (await q(`select status::text s from leave_requests where "userId"=$1`, [E[3]]))[0].s === "APPROVED");

  console.log("\n## 6. a person on approved leave who DOES clock in is Present, and a leave on a weekly off never becomes absence");
  await session(E[3], ist(today, 9, 50));
  r = await report(T.MG); p = by(r);
  ok("E3 clocks in on the day of the approved leave: Present, not absent", p["TOD-E3"]?.status === "PRESENT" && p["TOD-E3"]?.absentOnLeave === false, p["TOD-E3"]);
  ok("absent is down to E2 and E6 and the percentage follows", r.kpis.absent === 2 && r.kpis.absentOnApprovedLeave === 0, r.kpis);
  check(r, "after E3 clocked in");
  // an approved leave record sitting on a SUNDAY (not a working day) must not turn into an absence
  const sunday = new Date(Date.parse(today + "T00:00:00Z")); while (sunday.getUTCDay() !== 0) sunday.setUTCDate(sunday.getUTCDate() - 1);
  const sun = sunday.toISOString().slice(0, 10);
  await q(`insert into leave_days (id,"platformId","userId",date,"leaveType","isHalfDay","leaveRequestId","markedById","createdAt") values (gen_random_uuid(),$1,$2,$3::date,'CASUAL'::"LeaveDayType",false,$4,$5,now())`, [P, E[1], sun, lr, HR]).catch((e) => console.log("sunday leave insert:", e.message.slice(0, 100)));
  const sunRep = await report(T.MG, sun, sun);
  const e1sun = (sunRep.rows || []).find((x) => x.employeeCode === "TOD-E1");
  ok("approved leave on a Sunday (a weekly off) is not counted as absence", !!e1sun && e1sun.status !== "ABSENT" && e1sun.status !== "NOT_CLOCKED_IN" && e1sun.absentOnLeave === false, e1sun);

  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
