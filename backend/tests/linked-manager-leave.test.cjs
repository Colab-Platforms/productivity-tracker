// An employee's additional Manager can see and answer their leave beside the main manager; the first answer wins. Real HTTP, THROWAWAY DB only.
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5012/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); const x = await r.text(); let j; try { j = JSON.parse(x); } catch { j = x; } return { s: r.status, b: j }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 500))); };
const PW = "Lla@12345678";

(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const B = (await q(`select id from platforms where slug='co-lab'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    await q(`delete from leave_days where "userId" in (select id from users where "employeeCode" like 'LLA-%')`);
    await q(`delete from leave_requests where "userId" in (select id from users where "employeeCode" like 'LLA-%')`);
    await q(`delete from notifications where "userId" in (select id from users where "employeeCode" like 'LLA-%')`);
    await q(`update audit_logs set "actorId"=null where "actorId" in (select id from users where "employeeCode" like 'LLA-%')`).catch(() => {});
    await q(`update users set "reportsToId"=null where "employeeCode" like 'LLA-%'`);
    await q(`delete from users where "employeeCode" like 'LLA-%'`);
  };
  await wipe();
  const mk = async (code, role, plat, boss = null) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Lla',$4,$5,'ACTIVE',false,true,'ACTIVE',$6,now(),now())`, [plat, code.toLowerCase() + "@x.test", hash, code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    const r = await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) });
    return { id, tok: (await r.json()).token };
  };
  try {
    const M = await mk("LLA-MGR", "MANAGER", A), X = await mk("LLA-EXTRA", "MANAGER", B), O = await mk("LLA-OTHER", "MANAGER", A);
    const APR = await mk("LLA-APR", "EMPLOYEE", A);
    const E1 = await mk("LLA-E1", "EMPLOYEE", A, M.id), E2 = await mk("LLA-E2", "EMPLOYEE", A), E3 = await mk("LLA-E3", "EMPLOYEE", A, M.id);
    const link = (u, m) => q(`insert into reporting_manager_links (id,"userId","managerId") values (gen_random_uuid(),$1,$2)`, [u.id, m.id]);
    await link(E1, X); await link(E1, APR); await link(E2, X);
    const ask = (u, day) => call("POST", "/leave/requests", u.tok, { from: day, to: day, leaveType: "CASUAL", reason: "Personal work" });
    const subs = [await ask(E1, "2027-01-05"), await ask(E2, "2027-01-06"), await ask(E3, "2027-01-07")];
    ok("three requests submitted", subs.every((r) => r.s === 200), subs);
    const row = async (u) => (await q(`select r.id, a."approverIds" a from leave_requests r left join request_approvals a on a.kind='LEAVE' and a."requestId"=r.id where r."userId"=$1`, [u.id]))[0];
    const r1 = await row(E1), r2 = await row(E2), r3 = await row(E3);
    ok("main and additional Manager are both asked, the Employee link is not", r1.a.length === 2 && r1.a[0] === M.id && r1.a.includes(X.id), r1);
    ok("with no main manager the additional Manager is asked", r2.a.length === 1 && r2.a[0] === X.id, r2);
    ok("no link: only the main manager, as before", r3.a.length === 1 && r3.a[0] === M.id, r3);
    const codes = async (u) => (await call("GET", "/leave/manager/requests", u.tok)).b.pending.map((p) => p.person.employeeCode).sort().join();
    ok("main manager's list", (await codes(M)) === "LLA-E1,LLA-E3", await codes(M));
    ok("additional manager's list", (await codes(X)) === "LLA-E1,LLA-E2", await codes(X));
    ok("both were notified", (await q(`select count(distinct "userId")::int n from notifications where type='LEAVE_REQUESTED' and "userId" in ($1,$2) and data->>'requestId'=$3`, [M.id, X.id, r1.id]))[0].n === 2);
    const decide = (u, id, d) => call("POST", `/leave/manager/requests/${id}/decide`, u.tok, { decision: d, note: "noted" });
    ok("an unrelated manager is refused", (await decide(O, r1.id, "APPROVE")).s === 404);
    ok("the additional manager approves", (await decide(X, r1.id, "APPROVE")).s === 200);
    ok("the main manager cannot answer again", (await decide(M, r1.id, "REJECT")).s === 409);
    ok("it still waits for HR", (await q(`select status::text s from leave_requests where id=$1`, [r1.id]))[0].s === "PENDING");
  } catch (e) { fail++; console.log("ERROR", e.message); }
  await wipe().catch(() => {}); await db.end();
  console.log(`
${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
