// Leave taken: full day = 1, half day = 0.5, only APPROVED leave (rows in leave_days) counts.
// Compares the API (employee card, month-by-month, HR summary, HR person view) against an independent SQL sum.
// Throwaway database only (_guard.cjs). Needs a test backend: TEST_API (default http://localhost:5012/api).
const { Client } = require("pg");
const API = process.env.TEST_API ?? "http://localhost:5012/api";
const call = async (m, p, t, b) => {
  const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, b: j };
};
const login = async (e, p) => (await call("POST", "/auth/login", null, { email: e, password: p })).b.token;
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x))); };
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-9;
const YEAR = 2026;
(async () => {
  require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const U = async (e) => (await db.query("select id, \"platformId\" from users where email=$1", [e])).rows[0];
  const rahul = await U("rahul@avatarindia.com"), priya = await U("priya@avatarindia.com"), admin = await U("admin@avatarindia.com");
  const T = { R: await login("rahul@avatarindia.com", process.env.TEST_PW_EMPLOYEE), A: await login("admin@avatarindia.com", process.env.TEST_PW_ADMIN) };
  for (const u of [rahul, priya]) { await db.query('delete from leave_days where "userId"=$1', [u.id]); await db.query('delete from leave_requests where "userId"=$1', [u.id]); }

  const req = async (u, from, to, type, half, status, dayCount) =>
    (await db.query(`insert into leave_requests (id,"platformId","userId","fromDate","toDate","leaveType","isHalfDay","isFirstHalf","dayCount",reason,status,"updatedAt")
      values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,true,$7,'test reason',$8,now()) returning id`, [u.platformId, u.id, from, to, type, half, dayCount, status])).rows[0].id;
  const day = async (u, date, type, half, reqId, first = true) =>
    db.query(`insert into leave_days (id,"platformId","userId",date,"leaveType","isHalfDay","isFirstHalf","leaveRequestId","markedById") values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8)`, [u.platformId, u.id, date, type, half, first, reqId, admin.id]);

  // ---- Rahul: 1 full + 2 half (Casual, spread over two months) + a full Sick day; plus not-counted requests
  let id = await req(rahul, "2026-03-02", "2026-03-02", "CASUAL", false, "APPROVED", 1); await day(rahul, "2026-03-02", "CASUAL", false, id);                // case 1: full = 1
  id = await req(rahul, "2026-03-10", "2026-03-10", "CASUAL", true, "APPROVED", 0.5); await day(rahul, "2026-03-10", "CASUAL", true, id, true);            // case 2: half = 0.5
  id = await req(rahul, "2026-04-14", "2026-04-14", "CASUAL", true, "APPROVED", 0.5); await day(rahul, "2026-04-14", "CASUAL", true, id, false);           // second half, other month
  id = await req(rahul, "2026-05-05", "2026-05-05", "SICK", false, "APPROVED", 1); await day(rahul, "2026-05-05", "SICK", false, id);
  await req(rahul, "2026-06-01", "2026-06-03", "CASUAL", false, "PENDING", 3);        // case 6: pending
  await req(rahul, "2026-06-10", "2026-06-10", "CASUAL", false, "REJECTED", 1);       // rejected
  await req(rahul, "2026-06-15", "2026-06-16", "EARNED", false, "CANCELLED", 2);      // case 5: cancelled
  await req(rahul, "2026-07-06", "2026-07-06", "UNPAID", false, "ON_HOLD", 1).catch(() => null); // on hold (skipped if the enum lacks it)
  // approval history rows must not be counted (case 7)
  const hist = await db.query("select to_regclass('leave_approval_events') t"); 
  if (hist.rows[0].t) for (let i = 0; i < 3; i++) await db.query(`insert into leave_approval_events (id,"requestId","actorId","actorRole",action,step) values (gen_random_uuid(),$1,$2,'ADMIN','APPROVED','FINAL')`, [id, admin.id]).catch(() => null);

  // ---- Priya: two half days on different dates = 1 day, plus 1 full on another day = 2.0 (case 3 and the owner's 1 full + 2 half)
  id = await req(priya, "2026-02-03", "2026-02-03", "SICK", true, "APPROVED", 0.5); await day(priya, "2026-02-03", "SICK", true, id, true);
  id = await req(priya, "2026-02-04", "2026-02-04", "SICK", true, "APPROVED", 0.5); await day(priya, "2026-02-04", "SICK", true, id, false);
  id = await req(priya, "2026-02-05", "2026-02-05", "SICK", false, "APPROVED", 1); await day(priya, "2026-02-05", "SICK", false, id);

  const sqlYear = async (uid) => (await db.query(`select "leaveType" t, sum(case when "isHalfDay" then 0.5 else 1 end)::float s from leave_days where "userId"=$1 and date>=$2 and date<=$3 group by 1`, [uid, `${YEAR}-01-01`, `${YEAR}-12-31`])).rows;
  const sqlMonth = async (uid, m) => (await db.query(`select coalesce(sum(case when "isHalfDay" then 0.5 else 1 end),0)::float s from leave_days where "userId"=$1 and extract(month from date)=$2 and extract(year from date)=$3`, [uid, m, YEAR])).rows[0].s;
  const total = (rows) => rows.reduce((a, r) => a + r.s, 0);

  // ---- employee card
  const mine = (await call("GET", `/leave/mine?year=${YEAR}`, T.R)).b;
  const exp = await sqlYear(rahul.id);
  ok("Rahul yearly total = independent SQL", near(mine.taken.total, total(exp)), { api: mine.taken, exp });
  ok("Rahul total is 3.0 (Casual 2.0 + Sick 1.0)", near(mine.taken.total, 3), mine.taken);
  ok("Casual = 1 full + 2 half = 2.0", near(mine.taken.CASUAL, 2), mine.taken);
  ok("Sick = 1 full = 1.0", near(mine.taken.SICK, 1), mine.taken);
  ok("pending/rejected/cancelled/on-hold add nothing (Earned and Unpaid are 0)", !mine.taken.EARNED && !mine.taken.UNPAID, mine.taken);
  ok("monthly has 12 entries", Array.isArray(mine.monthly) && mine.monthly.length === 12, mine.monthly?.length);
  let allMonths = true, sum = 0;
  for (const m of mine.monthly) { const e = await sqlMonth(rahul.id, m.month); sum += m.taken.total; if (!near(m.taken.total, e)) { allMonths = false; ok("month " + m.month + " = SQL", false, { api: m.taken, e }); } }
  ok("every month equals independent SQL", allMonths);
  ok("the 12 months add up to the year", near(sum, mine.taken.total), { sum, year: mine.taken.total });
  const byM = Object.fromEntries(mine.monthly.map((m) => [m.month, m.taken.total]));
  ok("March = 1.5 (1 full + 1 half), April = 0.5, May = 1, June = 0 (pending/rejected/cancelled)", near(byM[3], 1.5) && near(byM[4], 0.5) && near(byM[5], 1) && near(byM[6], 0), byM);

  // ---- case 3 / owner example through Priya, via HR person view
  const pp = (await call("GET", `/leave/person/${priya.id}?year=${YEAR}`, T.A)).b;
  ok("Priya two half days + 1 full = 2.0 (HR person view)", near(pp.taken?.total, 2), pp.taken);
  ok("Priya February monthly = 2.0, other months 0", near(pp.monthly?.[1]?.taken.total, 2) && pp.monthly.filter((m) => m.month !== 2).every((m) => m.taken.total === 0), pp.monthly);

  // ---- HR summary, whole year and one month
  const sum1 = (await call("GET", `/leave/summary?year=${YEAR}`, T.A)).b;
  const rowOf = (s, uid) => s.people.find((p) => p.id === uid);
  ok("HR summary (year) Rahul = card", near(rowOf(sum1, rahul.id)?.taken.total, mine.taken.total), rowOf(sum1, rahul.id)?.taken);
  ok("HR summary (year) Priya = 2.0", near(rowOf(sum1, priya.id)?.taken.total, 2), rowOf(sum1, priya.id)?.taken);
  for (const m of [2, 3, 4, 5, 6]) {
    const s = (await call("GET", `/leave/summary?year=${YEAR}&month=${m}`, T.A)).b;
    ok(`HR summary month ${m}: Rahul and Priya = SQL`, s.month === m && near(rowOf(s, rahul.id)?.taken.total, await sqlMonth(rahul.id, m)) && near(rowOf(s, priya.id)?.taken.total, await sqlMonth(priya.id, m)), { r: rowOf(s, rahul.id)?.taken, p: rowOf(s, priya.id)?.taken });
  }
  const bad = (await call("GET", `/leave/summary?year=${YEAR}&month=13`, T.A)).b;
  ok("month=13 is ignored (whole year)", bad.month === null && near(rowOf(bad, rahul.id)?.taken.total, 3), bad.month);

  // ---- a real request through the API changes nothing until approved; cancelling changes nothing
  const before = (await call("GET", `/leave/mine?year=${YEAR}`, T.R)).b.taken.total;
  const d = new Date(); d.setUTCDate(d.getUTCDate() + 20); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  const dayStr = d.toISOString().slice(0, 10);
  const r1 = await call("POST", "/leave/requests", T.R, { from: dayStr, leaveType: "CASUAL", reason: "api pending test" });
  const afterReq = (await call("GET", `/leave/mine?year=${d.getUTCFullYear()}`, T.R)).b.taken.total;
  ok("API request created (pending)", r1.s === 200 || r1.s === 201, r1);
  if (d.getUTCFullYear() === YEAR) ok("a PENDING request does not change leave taken", near(afterReq, before), { before, afterReq });
  else ok("a PENDING request does not change leave taken (next year: still 0)", near(afterReq, 0), afterReq);
  const rid = r1.b?.id ?? r1.b?.request?.id;
  if (rid) { const c = await call("POST", `/leave/requests/${rid}/cancel`, T.R); ok("cancel works", c.s === 200, c);
    const afterC = (await call("GET", `/leave/mine?year=${d.getUTCFullYear()}`, T.R)).b.taken.total; ok("CANCELLED request adds nothing", near(afterC, d.getUTCFullYear() === YEAR ? before : 0), afterC); }

  // ---- no duplicate rows per user+date (unique), and the stored dayCount agrees with the rows
  const dup = (await db.query(`select count(*)::int n from (select "userId", date from leave_days group by 1,2 having count(*)>1) x`)).rows[0].n;
  ok("no duplicate leave_days per person per date", dup === 0, dup);
  const cnt = (await db.query(`select r.id from leave_requests r join leave_days d on d."leaveRequestId"=r.id where r.status='APPROVED' group by r.id, r."dayCount" having sum(case when d."isHalfDay" then 0.5 else 1 end) <> r."dayCount"`)).rowCount;
  ok("approved requests: stored dayCount = sum of their day rows", cnt === 0, cnt);

  console.log(`\n${pass} passed, ${fail} failed`);
  await db.end(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
