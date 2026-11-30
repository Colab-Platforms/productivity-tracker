// A sheet may name the reporting manager by ONE word of the real name: his record keeps "Md" as the first name and "Faizan Qureshi" as the last, so "Faizan" and
// "Faizan sir" must find him. Accepted only when exactly one active Manager or Admin fits; nobody is guessed. Throwaway DB + test backend only:
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/manager-name-word.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API || "http://localhost:5012/api";
const post = async (p, t, b) => { const r = await fetch(API + p, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + t }, body: JSON.stringify(b) }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, b: j }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 420))); };
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id;
  let B = (await q(`select id from platforms where slug='mnw-co'`))[0]?.id;
  if (!B) B = (await q(`insert into platforms (id,name,slug,"updatedAt") values (gen_random_uuid(),'Mnw Co','mnw-co',now()) returning id`))[0].id;
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'MNW-%')`;
    await q(`delete from company_access where "userId" in ${ids}`).catch(() => {}); await q(`delete from employee_personal_details where "userId" in ${ids}`).catch(() => {});
    await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {}); await q(`delete from login_events where "employeeCode" like 'MNW-%'`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'MNW-%'`);
  };
  await wipe();
  const hash = await bcrypt.hash("Mnw@12345678", 10);
  const mk = async (plat, code, first, last, role, boss = null, status = "ACTIVE") => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8::"UserStatus",false,$9,now(),now()) returning id`, [plat, code.toLowerCase() + "@mnw.test", hash, first, last, code, role, status, boss]))[0].id;
  const adm = await mk(A, "MNW-AD", "Ada", "Admin", "ADMIN");
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [adm]);
  const faizan = await mk(A, "MNW-M1", "Md", "Faizan Qureshi", "MANAGER");          // exactly how the real record is stored
  await mk(A, "MNW-E0", "Faizan", "Khan", "EMPLOYEE");                              // an ordinary EMPLOYEE with the same word: never a boss
  await mk(B, "MNW-X1", "Chandra", "Rao", "MANAGER");                                // a manager of another company
  await mk(A, "MNW-S1", "Sam", "Suspended", "MANAGER", null, "SUSPENDED");          // inactive: ignored
  await mk(A, "MNW-E1", "Eve", "One", "EMPLOYEE");
  const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "MNW-AD", password: "Mnw@12345678" }) })).json()).token;
  const mapping = { employeeId: 0, reportsToName: 1 };
  const run = async (name) => (await post("/admin/employees/update/preview", tok, { rows: [{ rowNumber: 2, cells: ["MNW-E1", name] }], mapping, options: {} })).b.rows[0];
  const target = (r) => (r.changes || []).find((c) => c.field === "reportsTo" || c.field === "reportsToId");

  for (const written of ["Faizan", "Faizan sir", "faizan  SIR", "Md Faizan Qureshi", "Faizan Qureshi", "Qureshi sir", "Mr. Faizan"]) {
    const r = await run(written);
    ok(`"${written}" finds Md Faizan Qureshi (CE-style record)`, r.issues.length === 0 && !!target(r) && JSON.stringify(target(r)).includes("Faizan"), r);
  }
  const noted = await run("Faizan");
  ok("the preview says how he was read, so a person can check it", noted.notes.some((n) => /read as Md Faizan Qureshi \(MNW-M1/.test(n)), noted.notes);
  const chris = await run("Chris sir");
  ok("\"Chris sir\" is still NOT found (nobody is invented)", chris.issues.some((i) => i.code === "MANAGER_NOT_FOUND"), chris);
  const khan = await run("Khan");
  ok("an ordinary employee with the word is never taken as a boss", khan.issues.some((i) => i.code === "MANAGER_NOT_FOUND") && !target(khan), khan);
  const sus = await run("Suspended");
  ok("a suspended manager is ignored", sus.issues.some((i) => i.code === "MANAGER_NOT_FOUND"), sus);
  // a second active manager with the same word: refused as ambiguous, never guessed
  const second = await mk(A, "MNW-M2", "Faizan", "Ali", "MANAGER"); // in the SAME company: now two fit
  const amb = await run("Faizan");
  ok("two active managers called Faizan: ambiguous, asks for the full name or ID", amb.issues.some((i) => i.code === "MANAGER_AMBIGUOUS" && /MNW-M1/.test(i.message) && /MNW-M2/.test(i.message)), amb);
  const full = await run("Md Faizan Qureshi");
  ok("the full name still works when the single word is ambiguous", full.issues.length === 0 && !!target(full), full);
  ok("the manager ID works too", (await post("/admin/employees/update/preview", tok, { rows: [{ rowNumber: 2, cells: ["MNW-E1", "", "MNW-M1"] }], mapping: { employeeId: 0, reportsToId: 2 }, options: {} })).b.rows[0].issues.length === 0);
  // commit applies it (Admin) and the line is saved
  await q(`update users set status='SUSPENDED' where id=$1`, [second]);
  const commit = await post("/admin/employees/update/commit", tok, { rows: [{ rowNumber: 2, cells: ["MNW-E1", "Faizan sir"] }], mapping, options: {}, confirm: true });
  const saved = (await q(`select "reportsToId" from users where "employeeCode"='MNW-E1'`))[0].reportsToId;
  ok("committing \"Faizan sir\" saves Md Faizan Qureshi as the reporting manager", commit.s === 200 && saved === faizan, { s: commit.s, b: commit.b });
  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
