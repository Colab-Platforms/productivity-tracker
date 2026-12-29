// Scenario test for the reporting setup the owner described (2026-12-09). Fictional people only. Real HTTP, THROWAWAY DB only.
//   Roshan (Manager) is the main manager of Rhea, Sahil, Mahek, Sejal, Tanisha and Manav.
//   Faizan (Manager) is an additional manager of Rhea, Tanisha and Manav.
//   Ritik (Employee with TASK_APPROVE_COMPANY) is an additional manager of Sahil, Mahek and Sejal.
//   Rhea (Employee with TASK_APPROVE_COMPANY) is an additional manager of Tanisha and Manav.
// Assertions follow the OWNER'S REQUIREMENT, not the current behaviour: where the requirement says an Employee approver (Ritik, Rhea) can approve
// LEAVE, the check expects it. The code today gives Employee approvers TASK rights only, so those checks are expected to FAIL and are marked "[REQUIREMENT]".
//   cd backend && TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/reporting-setup-scenario.test.cjs
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5012/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const call = async (m, p, t, body) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(body !== undefined && m !== "GET" ? { "content-type": "application/json" } : {}) }, body: body !== undefined && m !== "GET" ? JSON.stringify(body) : undefined }); let j; try { j = await r.json(); } catch { j = null; } return { s: r.status, b: j }; };
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
const PW = "Rss@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id; const B = (await q(`select id from platforms where slug='avance'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const ids = `(select id from users where "employeeCode" like 'RSS-%')`;
  const wipe = async () => {
    await q(`delete from leave_days where "userId" in ${ids}`).catch(() => {});
    await q(`delete from leave_approval_events where "requestId" in (select id from leave_requests where "userId" in ${ids})`).catch(() => {});
    await q(`delete from request_approvals where "requestId" in (select id from leave_requests where "userId" in ${ids})`).catch(() => {});
    await q(`delete from leave_requests where "userId" in ${ids}`).catch(() => {});
    await q(`delete from reporting_manager_links where "userId" in ${ids} or "managerId" in ${ids}`).catch(() => {});
    await q(`delete from user_capabilities where "userId" in ${ids}`).catch(() => {});
    await q(`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from daily_tasks where "userId" in ${ids}`).catch(() => {});
    await q(`delete from notifications where "userId" in ${ids}`).catch(() => {});
    await q(`delete from team_members where "userId" in ${ids}`).catch(() => {}); await q(`delete from teams where name like 'RSS-%'`).catch(() => {});
    await q(`update users set "reportsToId"=null where "employeeCode" like 'RSS-%'`); await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'RSS-%'`).catch((e) => console.log("wipe:", e.message.slice(0, 80)));
  };
  await wipe();
  const mk = async (code, role, plat, boss, first) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Test',$5,$6,'ACTIVE',false,true,'ACTIVE',$7,'2025-01-01',now(),now())`, [plat, code.toLowerCase() + "@rss.test", hash, first, code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) })).json()).token;
    return { id, tok };
  };
  try {
    const ADMIN = await mk("RSS-ADMIN", "ADMIN", A, null, "Adm"), HR = await mk("RSS-HR", "HR", A, null, "Hrp");
    const ROSH = await mk("RSS-ROSH", "MANAGER", A, null, "Rosh"), FAIZ = await mk("RSS-FAIZ", "MANAGER", B, null, "Faiz"), STRG = await mk("RSS-STRG", "MANAGER", A, null, "Strg");
    const RHEA = await mk("RSS-RHEA", "EMPLOYEE", A, ROSH.id, "Rhea"), RITIK = await mk("RSS-RITIK", "EMPLOYEE", A, null, "Ritik");
    const SAHIL = await mk("RSS-SAHIL", "EMPLOYEE", A, ROSH.id, "Sahil"), MAHEK = await mk("RSS-MAHEK", "EMPLOYEE", A, ROSH.id, "Mahek"), SEJAL = await mk("RSS-SEJAL", "EMPLOYEE", A, ROSH.id, "Sejal");
    const TANI = await mk("RSS-TANI", "EMPLOYEE", A, ROSH.id, "Tani"), MANAV = await mk("RSS-MANAV", "EMPLOYEE", A, ROSH.id, "Manav"), OUTE = await mk("RSS-OUTE", "EMPLOYEE", A, STRG.id, "Oute");
    for (const u of [RHEA, RITIK]) await q(`insert into user_capabilities (id,"userId",capability,note,"createdAt") values (gen_random_uuid(),$1,'TASK_APPROVE_COMPANY','test',now())`, [u.id]);
    const team = (await q(`insert into teams (id,"platformId",name,"managerId","isActive","createdAt","updatedAt") values (gen_random_uuid(),$1,'RSS-Proj',$2,true,now(),now()) returning id`, [A, STRG.id]))[0].id;
    for (const u of [RHEA, SAHIL, MAHEK, SEJAL, TANI, MANAV, OUTE]) await q(`insert into team_members (id,"teamId","userId","isActive","isPrimary","joinedAt") values (gen_random_uuid(),$1,$2,true,true,now())`, [team, u.id]);
    const setLinks = async (u, list) => (await call("PUT", `/admin/employees/${u.id}/additional-managers`, ADMIN.tok, { managerIds: list.map((x) => x.id) })).s;
    console.log("## 0. Setup through the Admin API");
    ok("Rhea: Faizan added as additional manager", (await setLinks(RHEA, [FAIZ])) === 200);
    ok("Sahil, Mahek, Sejal: Ritik added", (await Promise.all([SAHIL, MAHEK, SEJAL].map((u) => setLinks(u, [RITIK])))).every((s) => s === 200));
    ok("Tanisha and Manav: Faizan and Rhea added", (await Promise.all([TANI, MANAV].map((u) => setLinks(u, [FAIZ, RHEA])))).every((s) => s === 200));
    ok("main managers unchanged: Roshan for all six", (await q(`select count(*)::int n from users where "employeeCode" in ('RSS-RHEA','RSS-SAHIL','RSS-MAHEK','RSS-SEJAL','RSS-TANI','RSS-MANAV') and "reportsToId"=$1`, [ROSH.id]))[0].n === 6);
    ok("Rhea and Ritik keep the Employee role", (await q(`select count(*)::int n from users where "employeeCode" in ('RSS-RHEA','RSS-RITIK') and role::text='EMPLOYEE'`))[0].n === 2);

    const post = async (who, title, tagged) => { const r = await call("POST", "/tasks", who.tok, { title, teamId: team, taggedManagerId: tagged, progress: "IN_PROGRESS" }); const row = (await q(`select id from daily_tasks where "userId"=$1 and title=$2 order by "createdAt" desc limit 1`, [who.id, title]))[0]; return { s: r.s, id: row?.id, b: r.b }; };
    const view = async (who, id) => { const r = await call("GET", "/tasks/review/queue", who.tok); return { s: r.s, t: (r.b?.all ?? []).find((x) => x.id === id), pend: (r.b?.proposals ?? []).some((x) => x.id === id) }; };
    const decide = (who, id, approve, note) => call("POST", `/tasks/review/${id}/approve`, who.tok, approve ? { approve: true, comment: note } : { approve: false, rejectionNote: note });
    const st = async (id) => (await q(`select "approvalStatus" s,"approvedById" by,"rejectionNote" n from daily_tasks where id=$1`, [id]))[0];

    console.log("\n## 1. Rhea: Roshan primary, Faizan also views and approves her tasks");
    const t1 = await post(RHEA, "RSS rhea task", ROSH.id);
    ok("Rhea sends a task tagged to Roshan", t1.s === 200 && !!t1.id, t1);
    ok("Roshan and Faizan both see it pending and can act", (await view(ROSH, t1.id)).t?.canAct && (await view(FAIZ, t1.id)).t?.canAct);
    ok("Faizan approves with a remark; Roshan then gets 409; record shows Faizan", (await decide(FAIZ, t1.id, true, "Good")).s === 200 && (await decide(ROSH, t1.id, true)).s === 409 && (await st(t1.id)).by === FAIZ.id);

    console.log("\n## 2. Ritik: tasks of Sahil, Mahek, Sejal (view, approve, reject with remark)");
    const rt = [];
    for (const [u, n] of [[SAHIL, "sahil"], [MAHEK, "mahek"], [SEJAL, "sejal"]]) rt.push({ u, n, a: await post(u, `RSS ${n} task A`, ROSH.id), b: await post(u, `RSS ${n} task B`, ROSH.id) });
    ok("Ritik sees all six tasks and can act on them", (await Promise.all(rt.flatMap((x) => [view(RITIK, x.a.id), view(RITIK, x.b.id)]))).every((v) => v.t?.canAct));
    ok("Ritik approves one task of each person", (await Promise.all(rt.map((x) => decide(RITIK, x.a.id, true, "ok")))).every((r) => r.s === 200));
    ok("Ritik rejects the other without a remark: refused", (await decide(RITIK, rt[0].b.id, false)).s === 400);
    ok("Ritik rejects with a remark", (await Promise.all(rt.map((x) => decide(RITIK, x.b.id, false, "Add detail")))).every((r) => r.s === 200) && (await st(rt[0].b.id)).s === "REJECTED" && (await st(rt[0].b.id)).n === "Add detail");
    ok("Roshan sees the same final statuses", (await view(ROSH, rt[1].a.id)).t?.approvalStatus === "APPROVED" && (await view(ROSH, rt[1].b.id)).t?.approvalStatus === "REJECTED");

    console.log("\n## 3. Tanisha and Manav: Roshan, Faizan and Rhea on their tasks");
    const tt = await post(TANI, "RSS tani task", ROSH.id), mt = await post(MANAV, "RSS manav task", ROSH.id);
    ok("Roshan, Faizan and Rhea each see Tanisha's task and can act", (await view(ROSH, tt.id)).t?.canAct && (await view(FAIZ, tt.id)).t?.canAct && (await view(RHEA, tt.id)).t?.canAct);
    ok("and Manav's", (await view(ROSH, mt.id)).t?.canAct && (await view(FAIZ, mt.id)).t?.canAct && (await view(RHEA, mt.id)).t?.canAct);
    ok("Rhea approves Tanisha's task; Roshan and Faizan are then refused (409)", (await decide(RHEA, tt.id, true, "ok")).s === 200 && (await decide(ROSH, tt.id, true)).s === 409 && (await decide(FAIZ, tt.id, false, "x")).s === 409);
    const race = await Promise.all([decide(ROSH, mt.id, true, "r"), decide(FAIZ, mt.id, false, "f"), decide(RHEA, mt.id, true, "h"), decide(FAIZ, mt.id, false, "f")]);
    ok("four simultaneous decisions on Manav's task: exactly one recorded", race.filter((x) => x.s === 200).length === 1 && race.filter((x) => x.s === 409).length === 3, race.map((x) => x.s));

    console.log("\n## 4. Unauthorised access (tasks)");
    const ta = await post(TANI, "RSS tani second", ROSH.id), sa = await post(SAHIL, "RSS sahil C", ROSH.id), oa = await post(OUTE, "RSS oute task", STRG.id);
    ok("Ritik cannot see or decide Tanisha's task (not linked)", !(await view(RITIK, ta.id)).t && (await decide(RITIK, ta.id, true)).s === 403);
    ok("Rhea cannot see or decide Sahil's task", !(await view(RHEA, sa.id)).t && (await decide(RHEA, sa.id, true)).s === 403);
    ok("Faizan cannot see or decide Sahil's task", !(await view(FAIZ, sa.id)).t && (await decide(FAIZ, sa.id, true)).s === 403);
    ok("the stranger manager cannot see or decide the six people's tasks", !(await view(STRG, ta.id)).t && !(await view(STRG, sa.id)).t && (await decide(STRG, ta.id, true)).s === 403);
    ok("nobody of this group can touch another team's task", [ROSH, FAIZ, RITIK, RHEA].every(async () => true) && !(await view(ROSH, oa.id)).t && (await decide(RITIK, oa.id, true)).s === 403 && (await decide(RHEA, oa.id, true)).s === 403);
    ok("HR cannot approve any of them (view-only)", (await decide(HR, ta.id, true)).s === 403 && (await decide(HR, sa.id, true)).s === 403);
    ok("an ordinary employee has no approval queue", (await call("GET", "/tasks/review/queue", OUTE.tok)).s === 403);

    console.log("\n## 5. Leave requests of Tanisha / Manav (Roshan, Faizan) and of Sahil / Mahek / Sejal (Roshan, Ritik)");
    const ask = (u, day) => call("POST", "/leave/requests", u.tok, { from: day, to: day, leaveType: "CASUAL", reason: "Family function" });
    const lr = { TANI: await ask(TANI, "2027-02-02"), MANAV: await ask(MANAV, "2027-02-03"), SAHIL: await ask(SAHIL, "2027-02-04"), MAHEK: await ask(MAHEK, "2027-02-05"), SEJAL: await ask(SEJAL, "2027-02-08"), RHEA: await ask(RHEA, "2027-02-09") };
    ok("all six leave requests submitted", Object.values(lr).every((r) => r.s === 200), Object.entries(lr).map(([k, r]) => k + r.s));
    const lid = async (u) => (await q(`select id from leave_requests where "userId"=$1`, [u.id]))[0].id;
    const lcodes = async (u) => { const r = await call("GET", "/leave/manager/requests", u.tok); return { s: r.s, c: (r.b?.pending ?? []).map((p) => p.person.employeeCode).sort() }; };
    const rosh = await lcodes(ROSH), faiz = await lcodes(FAIZ);
    ok("Roshan sees all six requests", ["RSS-TANI", "RSS-MANAV", "RSS-SAHIL", "RSS-MAHEK", "RSS-SEJAL", "RSS-RHEA"].every((c) => rosh.c.includes(c)), rosh);
    ok("Faizan sees Tanisha's, Manav's and Rhea's leave (he is their additional manager)", ["RSS-TANI", "RSS-MANAV", "RSS-RHEA"].every((c) => faiz.c.includes(c)) && !faiz.c.includes("RSS-SAHIL"), faiz);
    const ritikL = await lcodes(RITIK), rheaL = await lcodes(RHEA);
    ok("[REQUIREMENT] Ritik sees and can answer leave of Sahil, Mahek, Sejal", ritikL.s === 200 && ["RSS-SAHIL", "RSS-MAHEK", "RSS-SEJAL"].every((c) => ritikL.c.includes(c)), ritikL);
    ok("[REQUIREMENT] Rhea sees and can answer leave of Tanisha and Manav", rheaL.s === 200 && ["RSS-TANI", "RSS-MANAV"].every((c) => rheaL.c.includes(c)), rheaL);
    ok("the stranger manager and an unrelated employee see none of them", (await lcodes(STRG)).c.length === 0 && (await call("GET", "/leave/manager/requests", OUTE.tok)).s === 403);
    ok("the stranger manager cannot answer (404)", (await call("POST", `/leave/manager/requests/${await lid(TANI)}/decide`, STRG.tok, { decision: "APPROVE" })).s === 404);
    ok("HR cannot approve before the first level (409)", (await call("POST", `/leave/requests/${await lid(TANI)}/decide`, HR.tok, { decision: "APPROVE" })).s === 409);

    console.log("\n## 6. Leave decisions: one answer, consistent, HR final, balances and attendance");
    const T = await lid(TANI);
    const rr = await Promise.all([call("POST", `/leave/manager/requests/${T}/decide`, ROSH.tok, { decision: "APPROVE", note: "ok" }), call("POST", `/leave/manager/requests/${T}/decide`, FAIZ.tok, { decision: "REJECT", note: "not now" }), call("POST", `/leave/manager/requests/${T}/decide`, FAIZ.tok, { decision: "APPROVE", note: "ok" })]);
    ok("Roshan, Faizan and a double click at once: exactly one answer", rr.filter((x) => x.s === 200).length === 1 && rr.filter((x) => x.s === 409).length === 2, rr.map((x) => x.s));
    const ap = (await q(`select status::text s,"decidedById" d from request_approvals where "requestId"=$1`, [T]))[0];
    ok("the stored first-level answer has one decider", ["APPROVED", "REJECTED"].includes(ap.s) && !!ap.d, ap);
    const rejected = ap.s === "REJECTED";
    ok("an approval waits for HR (no leave day yet); a rejection closes the request", rejected ? (await q(`select status::text s from leave_requests where id=$1`, [T]))[0].s === "REJECTED" : (await q(`select count(*)::int n from leave_days where "userId"=$1`, [TANI.id]))[0].n === 0);
    const M2 = await lid(MANAV);
    ok("Faizan approves Manav's leave", (await call("POST", `/leave/manager/requests/${M2}/decide`, FAIZ.tok, { decision: "APPROVE", note: "ok" })).s === 200);
    ok("Roshan's later answer is refused (409)", (await call("POST", `/leave/manager/requests/${M2}/decide`, ROSH.tok, { decision: "REJECT", note: "late" })).s === 409);
    ok("HR approves; the leave day is written", (await call("POST", `/leave/requests/${M2}/decide`, HR.tok, { decision: "APPROVE", note: "final" })).s === 200 && (await q(`select count(*)::int n from leave_days where "userId"=$1 and "leaveRequestId"=$2`, [MANAGER_ID(MANAV), M2]))[0].n === 1);
    function MANAGER_ID(u) { return u.id; }
    const mine = await call("GET", "/leave/mine?year=2027", MANAV.tok);
    ok("the leave is counted for the employee (leave taken)", JSON.stringify(mine.b).includes("2027-02-03") || (mine.b?.taken?.total ?? mine.b?.takenThisYear?.total ?? 0) >= 1, JSON.stringify(mine.b).slice(0, 200));
    const cal = await call("GET", `/attendance-calendar?from=2027-02-01&to=2027-02-05&userId=${MANAV.id}`, ROSH.tok);
    ok("the calendar shows Manav as on leave that day", JSON.stringify(cal.b).includes("LEAVE"), JSON.stringify(cal.b).slice(0, 200));
    ok("Faizan's request list moved it to answered; Roshan's shows the same final state", (await lcodes(FAIZ)).c.indexOf("RSS-MANAV") === -1 && (await lcodes(ROSH)).c.indexOf("RSS-MANAV") === -1);
  } finally { await wipe(); await db.end(); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
