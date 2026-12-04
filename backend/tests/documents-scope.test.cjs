// Employee Documents tracking lists every company the HR acts on (not only their own). Throwaway DB only.
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5016/api node tests/documents-scope.test.cjs
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5016/api"; require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " -> " + JSON.stringify(x).slice(0, 300))); };
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { authorization: "Bearer " + t, ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const wipe = async () => { await q(`delete from company_access where "userId" in (select id from users where "employeeCode" like 'DOC-%')`).catch(() => {}); await q(`delete from audit_logs where "actorId" in (select id from users where "employeeCode" like 'DOC-%')`).catch(() => {}); await q(`delete from login_events where "userId" in (select id from users where "employeeCode" like 'DOC-%')`).catch(() => {}); await q(`delete from users where "employeeCode" like 'DOC-%'`); await q(`delete from platforms where slug='doc-b'`).catch(() => {}); };
  await wipe();
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const B = (await q(`insert into platforms (id,name,slug,timezone,"createdAt","updatedAt") values (gen_random_uuid(),'Doc Company B','doc-b','Asia/Kolkata',now(),now()) returning id`))[0].id;
  const hash = await bcrypt.hash("Doc@12345678", 10);
  const mk = async (code, role, plat) => { await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Doc',$4,$5,'ACTIVE',false,true,'ACTIVE','2025-01-01',now(),now())`, [plat, code.toLowerCase() + "@doc.test", hash, code, role]); const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id; const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: "Doc@12345678" }) })).json()).token; return { id, tok }; };
  const HRG = await mk("DOC-HRG", "HR", A), HRN = await mk("DOC-HRN", "HR", A); const EA = await mk("DOC-EA", "EMPLOYEE", A), EB = await mk("DOC-EB", "EMPLOYEE", B);
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [HRG.id]).catch(async () => q(`insert into company_access (id,"userId","createdAt") values (gen_random_uuid(),$1,now())`, [HRG.id]));
  const codes = async (u, qs = "") => ((await call("GET", "/documents/tracking" + qs, u.tok)).b?.rows ?? []).map((r) => r.employeeCode);
  const g = await codes(HRG), n = await codes(HRN);
  ok("HR with an all-company grant sees both companies' people", g.includes("DOC-EA") && g.includes("DOC-EB"), g);
  ok("HR without a grant still sees only their own company", n.includes("DOC-EA") && !n.includes("DOC-EB"), n);
  ok("the company filter narrows it", (await codes(HRG, `?companyId=${B}`)).every((c) => c !== "DOC-EA") && (await codes(HRG, `?companyId=${B}`)).includes("DOC-EB"));
  const t = (await call("GET", "/documents/tracking", HRG.tok)).b;
  ok("rows carry the company and the answer lists companies", t.rows.find((r) => r.employeeCode === "DOC-EB")?.company === "Doc Company B" && t.companies.length >= 2, t.companies);
  ok("HR with the grant opens the other company's person", (await call("GET", `/documents/employees/${EB.id}`, HRG.tok)).s === 200);
  ok("HR without a grant cannot (404)", (await call("GET", `/documents/employees/${EB.id}`, HRN.tok)).s === 404);
  ok("an employee cannot open tracking", (await call("GET", "/documents/tracking", EA.tok)).s === 403);
  await wipe(); await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
