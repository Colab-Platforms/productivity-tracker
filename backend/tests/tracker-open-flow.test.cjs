// New flow: documents do not lock the tracker. A joiner who has set their own password can clock in at once; HR uploads their documents meanwhile.
// Throwaway DB only. TEST_DATABASE_URL=... TEST_API=http://localhost:5016/api node tests/tracker-open-flow.test.cjs
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5016/api"; require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " -> " + JSON.stringify(x).slice(0, 300))); };
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const wipe = async () => { const ids = `(select id from users where "employeeCode" like 'TOF-%')`; for (const t of ["tracker_breaks"]) await q(`delete from ${t} where "workSessionId" in (select id from work_sessions where "userId" in ${ids})`).catch(() => {}); await q(`delete from work_sessions where "userId" in ${ids}`).catch(() => {}); await q(`delete from employee_documents where "userId" in ${ids}`).catch(() => {}); await q(`delete from notifications where "userId" in ${ids}`).catch(() => {}); await q(`delete from audit_logs where "actorId" in ${ids} or "targetUserId" in ${ids}`).catch(() => {}); await q(`delete from login_events where "userId" in ${ids}`).catch(() => {}); await q(`delete from users where "employeeCode" like 'TOF-%'`); };
  await wipe();
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id; const hash = await bcrypt.hash("Tof@12345678", 10);
  const mk = async (code, role, o = {}) => { await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Tof',$4,$5,'ACTIVE',$6,$7,$8::"OnboardingStatus",'2026-12-01',now(),now())`, [A, code.toLowerCase() + "@tof.test", hash, code, role, o.pw ?? false, o.access ?? false, o.onb ?? "OFFER_SENT"]); const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id; const r = await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: "Tof@12345678" }) })).json(); return { id, tok: r.token }; };
  const NEW = await mk("TOF-NEW", "EMPLOYEE", { onb: "DOCUMENTS_SUBMITTED" }); const PW = await mk("TOF-PW", "EMPLOYEE", { pw: true });
  const OFF = await mk("TOF-OFF", "EMPLOYEE", { onb: "ACTIVE", access: false }); const ON = await mk("TOF-ON", "EMPLOYEE", { onb: "ACTIVE", access: true });
  const HR = await mk("TOF-HR", "HR", { onb: "ACTIVE", access: true });
  const me = (await call("GET", "/auth/me", NEW.tok)).b; const mine = me.user ?? me;
  ok("a joiner whose documents are not approved is reported as having tracker access", mine.trackerAccessEnabled === true, mine);
  ok("the joiner can clock in straight after signing in", (await call("POST", "/tracker/clock-in", NEW.tok, {})).s === 200);
  ok("and the session exists", (await q(`select count(*)::int n from work_sessions where "userId"=$1`, [NEW.id]))[0].n === 1);
  const pw = await call("POST", "/tracker/clock-in", PW.tok, {});
  ok("a joiner who has NOT yet set their own password is still stopped for that (not for documents)", pw.s === 403 && pw.b.code === "PASSWORD_CHANGE_REQUIRED", pw);
  const off = await call("POST", "/tracker/clock-in", OFF.tok, {});
  ok("an ACTIVE person whose Tracker access HR switched off is still locked", off.s === 403 && off.b.code === "ONBOARDING_INCOMPLETE", off);
  ok("an ACTIVE person with access on can clock in", (await call("POST", "/tracker/clock-in", ON.tok, {})).s === 200);
  const reqs = await q(`select id from document_requirements where "platformId"=$1 and "uploadedByEmployee" and "isActive" limit 1`, [A]);
  if (reqs.length) {
    const up = await call("POST", `/onboarding/candidates/${NEW.id}/documents`, HR.tok, { requirementId: reqs[0].id, fileName: "id.pdf", data: "data:application/pdf;base64," + Buffer.from("%PDF-1.4 x").toString("base64") });
    ok("HR uploads the joiner's own document; it is approved at once", up.s === 200 && (await q(`select status::text s from employee_documents where "userId"=$1`, [NEW.id]))[0]?.s === "APPROVED", up);
  }
  await wipe(); await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
