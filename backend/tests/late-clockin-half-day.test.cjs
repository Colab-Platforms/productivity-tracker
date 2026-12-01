// A first clock-in AFTER 10:15 AM (company time, to the minute) is a Half Day, in the attendance engine (payroll), the Attendance report, the Calendar and My History.
// 10:14 and exactly 10:15 keep the existing rules (10:15 is still "Late"), 10:16 and 11:00 are Half Day, and days before the rule's start date are never re-judged.
// Throwaway database + a test backend running the new code:
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5013/api node tests/late-clockin-half-day.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API ?? "http://localhost:5013/api";
const call = async (m, p, t, b) => {
  const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined });
  const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = txt; }
  return { s: r.status, b: j };
};
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
const PW = "Lch@12345678";

(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const AV = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'LCH-%')`;
    await q(`delete from work_sessions where "userId" in ${ids}`);
    await q(`delete from users where "employeeCode" like 'LCH-%'`);
  };
  await wipe();
  const mk = async (code, role, boss = null) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Lch',$5,$6,'ACTIVE',false,true,'ACTIVE',$7,'2026-01-01',now(),now())`, [AV, code.toLowerCase() + "@lch.test", hash, code.replace("LCH-", "T"), code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    return { id, tok: (await call("POST", "/auth/login", null, { email: code, password: PW })).b.token };
  };
  const M = await mk("LCH-M", "MANAGER");
  const today = (await call("GET", "/tracker/timesheet", M.tok)).b.today;
  const cases = [["LCH-A", "10:14", "PRESENT", "LATE"], ["LCH-B", "10:15", "PRESENT", "LATE"], ["LCH-C", "10:16", "HALF_DAY", "HALF_DAY"], ["LCH-D", "11:00", "HALF_DAY", "HALF_DAY"], ["LCH-E", "09:40", "PRESENT", "ON_TIME"]];
  const who = {};
  for (const [code, hhmm] of cases) {
    who[code] = await mk(code, "EMPLOYEE", M.id);
    // clock-in at hh:mm IST (UTC = IST - 5:30), a full 8h+ of productive work, clocked out: the hours alone would make every one of them a full day
    const [h, m] = hhmm.split(":").map(Number);
    const login = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10), h, m, 40) - 330 * 60_000); // 40 seconds into the minute on purpose
    const logout = new Date(login.getTime() + 9 * 3600_000);
    await q(`insert into work_sessions (id,"platformId","userId",date,"loginAt","logoutAt",status,"productiveSeconds","breakSeconds","meetingSeconds","wasLateLogin","lateByMinutes","autoClosed","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,$5,'COMPLETED',30600,3600,0,false,0,false,now(),now())`, [AV, who[code].id, today, login.toISOString(), logout.toISOString()]);
  }
  // one OLDER day (before the rule's start date): clock-in 11:00, full hours. It must read exactly as before.
  const old = "2026-11-20";
  const oldLogin = new Date(Date.UTC(2026, 10, 20, 11, 0, 0) - 330 * 60_000);
  await q(`insert into work_sessions (id,"platformId","userId",date,"loginAt","logoutAt",status,"productiveSeconds","breakSeconds","meetingSeconds","wasLateLogin","lateByMinutes","autoClosed","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,$5,'COMPLETED',30600,3600,0,false,0,false,now(),now())`, [AV, who["LCH-E"].id, old, oldLogin.toISOString(), new Date(oldLogin.getTime() + 9 * 3600_000).toISOString()]);
  const before = (await q(`select "loginAt","logoutAt","productiveSeconds" from work_sessions where "userId"=$1 order by date`, [who["LCH-E"].id]));

  console.log("\n## 1. the Attendance report (manager view) for today");
  const rep = await call("GET", `/team-attendance/attendance?from=${today}&to=${today}`, M.tok);
  const row = (code) => rep.b.rows.find((r) => r.employeeCode === code && r.date === today);
  ok("the report answers", rep.s === 200, rep.s);
  for (const [code, hhmm, engine, arrival] of cases) {
    const r = row(code);
    ok(`clock-in ${hhmm}: status ${engine === "HALF_DAY" ? "Half day" : "Present"}, arrival ${arrival}`, r && r.status === engine && r.arrival === arrival, r && { status: r.status, arrival: r.arrival, lateHalfDay: r.lateHalfDay });
  }
  ok("10:15:40 is still 10:15 (to the minute), so it is Late and NOT a half day", row("LCH-B").status === "PRESENT" && row("LCH-B").arrival === "LATE");
  ok("10:16 and 11:00 are flagged as a late-clock-in half day (the hours did not decide it)", row("LCH-C").lateHalfDay === true && row("LCH-D").lateHalfDay === true && row("LCH-A").lateHalfDay === false);
  ok("the half-day rows carry the remark text", /Half Day – Late clock-in after 10:15 AM/.test(row("LCH-D").note ?? ""), row("LCH-D").note);
  ok("the actual clock-in time is kept exactly (11:00:40 IST)", (() => { const t = new Date(row("LCH-D").loginAt); return t.getUTCHours() === 5 && t.getUTCMinutes() === 30 && t.getUTCSeconds() === 40; })(), row("LCH-D").loginAt);
  ok("the person is not clocked out by the rule (the stored session is untouched)", (await q(`select "logoutAt" from work_sessions where "userId"=$1 and date=$2::date`, [who["LCH-D"].id, today]))[0].logoutAt !== null);
  const half = rep.b.rows.filter((r) => r.status === "HALF_DAY").length;
  ok("the report's Half day count includes the two late clock-ins", rep.b.kpis.halfDay >= 2 && half >= 2, rep.b.kpis);

  console.log("\n## 2. the filter and the Late Remark");
  const f = await call("GET", `/team-attendance/attendance?from=${today}&to=${today}&status=HALF_DAY`, M.tok);
  ok("filtering on Half day finds the two late clock-ins", ["LCH-C", "LCH-D"].every((c) => f.b.rows.some((r) => r.employeeCode === c)) && !f.b.rows.some((r) => r.employeeCode === "LCH-A"), f.b.rows.map((r) => r.employeeCode));

  console.log("\n## 3. the Calendar and the employee's own views");
  const cal = await call("GET", `/attendance-calendar?from=${today}&to=${today}`, M.tok);
  const crow = (code) => cal.b.rows?.find((r) => r.employeeCode === code && r.date === today) ?? cal.b.rows?.find((r) => r.userId === who[code].id && r.date === today);
  ok("calendar: 10:14 and 10:15 are Late, 10:16 and 11:00 are Half day", crow("LCH-A")?.status === "LATE" && crow("LCH-B")?.status === "LATE" && crow("LCH-C")?.status === "HALF_DAY" && crow("LCH-D")?.status === "HALF_DAY", ["LCH-A", "LCH-B", "LCH-C", "LCH-D"].map((c) => crow(c)?.status));
  ok("calendar remark spells it out", /Half Day – Late clock-in after 10:15 AM/.test(crow("LCH-D")?.remarks ?? crow("LCH-D")?.remark ?? ""), crow("LCH-D"));
  const hist = await call("GET", `/tracker/history?from=${today}&to=${today}`, who["LCH-D"].tok);
  ok("My History row for the 11:00 clock-in: arrival Half day", hist.s === 200 && hist.b.rows?.[0]?.arrival === "HALF_DAY", hist.b.rows?.[0]);
  const histB = await call("GET", `/tracker/history?from=${today}&to=${today}`, who["LCH-B"].tok);
  ok("My History row for the 10:15 clock-in: still Late", histB.b.rows?.[0]?.arrival === "LATE", histB.b.rows?.[0]);

  console.log("\n## 4. the attendance engine (payroll reads this)");
  const { execFileSync } = require("node:child_process");
  const engine = (day, users) => {
    const out = execFileSync("npx", ["tsx", "tests/_late-engine.mts", day, ...users.map((u) => u.id)], { cwd: require("node:path").join(__dirname, ".."), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, DIRECT_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: "x".repeat(20) }, shell: true, encoding: "utf8" });
    return JSON.parse(out.split("RESULT ")[1]);
  };
  const eng = engine(today, ["LCH-A", "LCH-B", "LCH-C", "LCH-D", "LCH-E"].map((c) => who[c]));
  const ed = (c) => eng.find((e) => e.userId === who[c].id).day;
  ok("engine, 10:14 clock-in: PRESENT, pays in full", ed("LCH-A").status === "PRESENT" && ed("LCH-A").payableFraction === 1 && ed("LCH-A").lateHalfDay === false, ed("LCH-A"));
  ok("engine, exactly 10:15 (10:15:40): PRESENT, pays in full (the boundary is \"after 10:15\")", ed("LCH-B").status === "PRESENT" && ed("LCH-B").payableFraction === 1, ed("LCH-B"));
  ok("engine, 10:16: HALF_DAY, pays half, flagged, remark written, whatever the 8h+ worked", ed("LCH-C").status === "HALF_DAY" && ed("LCH-C").payableFraction === 0.5 && ed("LCH-C").lossFraction === 0.5 && ed("LCH-C").lateHalfDay === true && ed("LCH-C").note === "Half Day – Late clock-in after 10:15 AM (clocked in at 10:16 AM)", ed("LCH-C").note);
  ok("engine, 11:00: HALF_DAY with the real clock-in in the remark", ed("LCH-D").status === "HALF_DAY" && /clocked in at 11:00 AM/.test(ed("LCH-D").note), ed("LCH-D"));
  ok("engine, 09:40: PRESENT", ed("LCH-E").status === "PRESENT");
  ok("the engine keeps the exact clock-in time", ed("LCH-D").loginAt === new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10), 11, 0, 40) - 330 * 60_000).toISOString(), ed("LCH-D").loginAt);
  const engOld = engine("2026-11-20", [who["LCH-E"]]);
  ok("engine, an OLDER day (20 Nov) with an 11:00 clock-in: unchanged, still PRESENT (the rule starts 1 Dec)", engOld[0].day.status === "PRESENT" && engOld[0].day.lateHalfDay === false, engOld[0].day);



  console.log("\n## 5. history before the start date is not re-judged");
  const oldRep = await call("GET", `/team-attendance/attendance?from=${old}&to=${old}`, M.tok);
  const orow = oldRep.b.rows.find((r) => r.employeeCode === "LCH-E" && r.date === old);
  ok("an older day with a clock-in at 11:00 and full hours is still Present in the report (lateHalfDay false)", orow && orow.status === "PRESENT" && orow.lateHalfDay === false, orow && { status: orow.status, lateHalfDay: orow.lateHalfDay });
  const after = (await q(`select "loginAt","logoutAt","productiveSeconds" from work_sessions where "userId"=$1 order by date`, [who["LCH-E"].id]));
  ok("no stored session was changed by any of the reads above", JSON.stringify(before) === JSON.stringify(after));

  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
