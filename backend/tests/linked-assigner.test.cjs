// An Employee approver (TASK_APPROVE_COMPANY) who is an ADDITIONAL manager of named people can hand tasks to exactly those people. Fictional data, THROWAWAY DB only.
//   cd backend && TEST_DATABASE_URL=postgresql://postgres:localtest@127.0.0.1:54329/dq_test TEST_API=http://localhost:5012/api node tests/linked-assigner.test.cjs
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5012/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const call = async (m, p, t, body) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(body !== undefined && m !== "GET" ? { "content-type": "application/json" } : {}) }, body: body !== undefined && m !== "GET" ? JSON.stringify(body) : undefined }); let j; try { j = await r.json(); } catch { j = null; } return { s: r.status, b: j }; };
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
const PW = "Lia@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id, B = (await q(`select id from platforms where slug='avance'`))[0].id;
  const hash = await bcrypt.hash(PW, 10); const ids = `(select id from users where "employeeCode" like 'LIA-%')`;
  const wipe = async () => {
    await q(`delete from task_events where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from daily_tasks where "userId" in ${ids}`).catch(() => {}); await q(`delete from reporting_manager_links where "userId" in ${ids} or "managerId" in ${ids}`).catch(() => {});
    await q(`delete from user_capabilities where "userId" in ${ids}`).catch(() => {}); await q(`delete from notifications where "userId" in ${ids}`).catch(() => {});
    await q(`update users set "reportsToId"=null where "employeeCode" like 'LIA-%'`); await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'LIA-%'`).catch((e) => console.log("wipe:", e.message.slice(0, 80)));
  };
  await wipe();
  const mk = async (code, role, plat, boss, first) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Test',$5,$6,'ACTIVE',false,true,'ACTIVE',$7,'2025-01-01',now(),now())`, [plat, code.toLowerCase() + "@lia.test", hash, first, code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    return { id, tok: (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) })).json()).token };
  };
  try {
    const ROSH = await mk("LIA-ROSH", "MANAGER", A, null, "Rosh"), ADM = await mk("LIA-ADM", "ADMIN", A, null, "Adm");
    const RHEA = await mk("LIA-RHEA", "EMPLOYEE", A, ROSH.id, "Rhea"), TANI = await mk("LIA-TANI", "EMPLOYEE", B, ROSH.id, "Tani"), MANAV = await mk("LIA-MANAV", "EMPLOYEE", B, ROSH.id, "Manav");
    const OTHER = await mk("LIA-OTHER", "EMPLOYEE", B, ROSH.id, "Other"), PLAIN = await mk("LIA-PLAIN", "EMPLOYEE", A, ROSH.id, "Plain");
    const cap = (u) => q(`insert into user_capabilities (id,"userId",capability,note,"createdAt") values (gen_random_uuid(),$1,'TASK_APPROVE_COMPANY','test',now())`, [u.id]);
    const link = (u, m) => q(`insert into reporting_manager_links (id,"userId","managerId") values (gen_random_uuid(),$1,$2)`, [u.id, m.id]);
    await cap(RHEA); await link(TANI, RHEA); await link(MANAV, RHEA);
    await cap(PLAIN); // holds the approve permission but is linked to nobody
    const flag = async (u) => (await call("GET", "/tasks", u.tok)).b?.canAssignCompany;

    console.log("## who gets the tab");
    ok("Rhea (approver linked to Tanisha and Manav) gets Assign Tasks", (await flag(RHEA)) === true);
    ok("an approver linked to nobody does not", (await flag(PLAIN)) !== true);
    ok("an ordinary employee does not", (await flag(OTHER)) !== true);

    console.log("\n## the list is exactly her linked people");
    const ppl = await call("GET", "/tasks/assigned/people", RHEA.tok);
    const names = (ppl.b?.people ?? []).map((p) => p.code).sort();
    ok("Tanisha and Manav only (another company's people included, nobody else)", JSON.stringify(names) === JSON.stringify(["LIA-MANAV", "LIA-TANI"]) && ppl.b.total === 2, ppl.b);
    ok("an approver linked to nobody is refused the list", (await call("GET", "/tasks/assigned/people", PLAIN.tok)).s === 403);
    ok("an ordinary employee is refused", (await call("GET", "/tasks/assigned/people", OTHER.tok)).s === 403);

    console.log("\n## assigning");
    const a1 = await call("POST", "/tasks/assigned", RHEA.tok, { userId: TANI.id, title: "LIA prepare the onboarding checklist", description: "Use the shared template", priority: "MEDIUM" });
    ok("Rhea assigns a task to Tanisha", a1.s === 200 || a1.s === 201, a1);
    const row = (await q(`select id,"assignedById","approvalStatus"::text a,status::text s from daily_tasks where "userId"=$1 and title like 'LIA prepare%'`, [TANI.id]))[0];
    ok("it is an assigned task owned by Tanisha, assigned by Rhea, no approval needed", row && row.assignedById === RHEA.id && row.a === "APPROVED" && row.s === "PENDING", row);
    const mine = await call("GET", "/tasks/assigned/mine", TANI.tok); ok("Tanisha sees it under Assigned by manager", mine.b?.tasks?.some((t) => t.title.startsWith("LIA prepare")), mine); ok("and was notified", (await q(`select count(*)::int n from notifications where "userId"=$1 and type like '%ASSIGN%'`, [TANI.id]))[0].n >= 1);
    ok("Rhea sees it under Assigned by me", (await call("GET", "/tasks/assigned/by-me", RHEA.tok)).b?.tasks?.some((t) => t.title.startsWith("LIA prepare")));
    ok("Manav can be assigned too", [200, 201].includes((await call("POST", "/tasks/assigned", RHEA.tok, { userId: MANAV.id, title: "LIA second task" })).s));
    const rno = await call("POST", "/tasks/assigned", RHEA.tok, { userId: OTHER.id, title: "LIA no" }); ok("Rhea cannot assign to someone she is not linked to", rno.s >= 400 && rno.s < 500, rno) ; ok("and nothing was created for them", (await q(`select count(*)::int n from daily_tasks where "userId"=$1 and title='LIA no'`, [OTHER.id]))[0].n === 0);
    const bad = await Promise.all([RHEA, ROSH, ADM].map((u) => call("POST", "/tasks/assigned", RHEA.tok, { userId: u.id, title: "LIA bad" }))); ok("nor to herself, a manager or an Admin", bad.every((r) => r.s >= 400), bad.map((r) => r.s));
    ok("an approver linked to nobody cannot assign", (await call("POST", "/tasks/assigned", PLAIN.tok, { userId: TANI.id, title: "LIA nope" })).s === 403);
    ok("the interns' own manager Roshan still assigns as before", [200, 201].includes((await call("POST", "/tasks/assigned", ROSH.tok, { userId: TANI.id, title: "LIA from roshan" })).s));
    ok("Rhea cannot confirm finished work (that stays a manager's call)", (await call("POST", `/tasks/assigned/${row.id}/confirm`, RHEA.tok, {})).s === 403);
    ok("Rhea cannot see Roshan's assigned task in her own list", !(await call("GET", "/tasks/assigned/by-me", RHEA.tok)).b?.tasks?.some((t) => t.title === "LIA from roshan"));

    console.log("\n## removing the link or the permission removes the tab");
    await q(`delete from reporting_manager_links where "managerId"=$1`, [RHEA.id]);
    ok("with no linked people the tab and the list are gone", (await flag(RHEA)) !== true && (await call("GET", "/tasks/assigned/people", RHEA.tok)).s === 403);
    await link(TANI, RHEA); await q(`delete from user_capabilities where "userId"=$1`, [RHEA.id]);
    ok("without the permission the tab is gone too", (await flag(RHEA)) !== true && (await call("POST", "/tasks/assigned", RHEA.tok, { userId: TANI.id, title: "LIA late" })).s === 403);
  } finally { await wipe(); await db.end(); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
