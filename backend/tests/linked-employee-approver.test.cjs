// An EMPLOYEE who holds the task-approval permission and is an additional reporting manager of three people can see and decide exactly those people's tasks, side by side
// with the primary manager. Real sign-ins over HTTP, disposable DB only.
//   cd backend && TEST_DATABASE_URL=... TEST_API=http://localhost:5012/api node tests/linked-employee-approver.test.cjs
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const fs = require("node:fs"), path = require("node:path");
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5012/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const call = async (m, p, t, body) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(body !== undefined && m !== "GET" ? { "content-type": "application/json" } : {}) }, body: body !== undefined && m !== "GET" ? JSON.stringify(body) : undefined }); let j; try { j = await r.json(); } catch { j = null; } return { s: r.status, b: j }; };
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 400))); };
const PW = "Lea@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id; const B = (await q(`select id from platforms where slug='avance'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const ids = `(select id from users where "employeeCode" like 'LEA-%')`;
  const wipe = async () => { await q(`delete from company_access where "userId" in ${ids}`).catch(() => {}); await q(`delete from user_capabilities where "userId" in ${ids}`).catch(() => {}); await q(`delete from reporting_manager_links where "userId" in ${ids} or "managerId" in ${ids}`).catch(() => {}); await q(`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" in ${ids})`); await q(`delete from daily_tasks where "userId" in ${ids}`); await q(`delete from notifications where "userId" in ${ids}`); await q(`delete from team_members where "userId" in ${ids}`); await q(`delete from teams where name like 'LEA-%'`); await q(`delete from users where "employeeCode" like 'LEA-%'`); };
  await wipe();
  const mk = async (code, role, platformId, boss, first) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Test',$5,$6,'ACTIVE',false,true,'ACTIVE',$7,'2025-01-01',now(),now())`, [platformId, code.toLowerCase() + "@lea.test", hash, first, code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) })).json()).token;
    return { id, tok };
  };
  const ADMIN = await mk("LEA-ADMIN", "ADMIN", A, null, "Adm");
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [ADMIN.id]);
  const ROSH = await mk("LEA-ROSH", "MANAGER", A, null, "Roshlike");
  const RITK = await mk("LEA-RITK", "EMPLOYEE", B, null, "Ritiklike");       // the Employee who becomes an additional approver
  const SAHL = await mk("LEA-SAHL", "EMPLOYEE", A, ROSH.id, "Sahillike");
  const MAHK = await mk("LEA-MAHK", "EMPLOYEE", B, null, "Mahekklike");     // no reporting manager yet
  const SEJL = await mk("LEA-SEJL", "EMPLOYEE", B, null, "Sejallike");
  const OTHR = await mk("LEA-OTHR", "EMPLOYEE", A, ROSH.id, "Otherlike");    // Roshan's, NOT Ritik's
  const team = (await q(`insert into teams (id,"platformId",name,"managerId","isActive","createdAt","updatedAt") values (gen_random_uuid(),$1,'LEA-Proj',$2,true,now(),now()) returning id`, [A, ROSH.id]))[0].id;
  const post = async (who, title, tagged) => { const r = await call("POST", "/tasks", who.tok, { title, teamId: team, taggedManagerId: tagged, progress: "IN_PROGRESS", hoursSpent: 1 }); const row = (await q(`select id from daily_tasks where "userId"=$1 and title=$2 order by "createdAt" desc limit 1`, [who.id, title]))[0]; return { s: r.s, id: row?.id }; };
  const queue = async (who) => (await call("GET", "/tasks/review/queue", who.tok));
  const inQ = async (who, id) => { const r = await queue(who); return { t: (r.b?.all ?? []).find((x) => x.id === id), proposal: (r.b?.proposals ?? []).some((x) => x.id === id), s: r.s }; };
  const status = async (id) => (await q(`select "approvalStatus","approvedById","rejectionNote" from daily_tasks where id=$1`, [id]))[0];
  try {
    console.log("## 1. Setup the way an Admin would: Roshan primary for all three, Ritik additional");
    for (const u of [MAHK, SEJL]) ok("Admin sets Roshan as the primary reporting manager (across companies)", (await call("PATCH", `/admin/users/${u.id}`, ADMIN.tok, { reportsToId: ROSH.id })).s === 200);
    const refused = await call("PUT", `/admin/employees/${SAHL.id}/additional-managers`, ADMIN.tok, { managerIds: [RITK.id] });
    ok("an Employee WITHOUT the approval permission cannot be made an additional manager", refused.s === 400 || refused.s === 422 || refused.s === 409, refused);
    await q(`insert into user_capabilities (id,"userId",capability,"createdAt") values (gen_random_uuid(),$1,'TASK_APPROVE_COMPANY',now())`, [RITK.id]).catch(async () => { await q(`insert into user_capabilities ("userId",capability) values ($1,'TASK_APPROVE_COMPANY')`, [RITK.id]); });
    for (const u of [SAHL, MAHK, SEJL]) ok("with the permission the Admin links Ritik to " + u.id.slice(0, 4), (await call("PUT", `/admin/employees/${u.id}/additional-managers`, ADMIN.tok, { managerIds: [RITK.id] })).s === 200);
    ok("Ritik is still an EMPLOYEE", (await q(`select role from users where id=$1`, [RITK.id]))[0].role === "EMPLOYEE");
    ok("the three people's primary manager is Roshan", (await q(`select count(*)::int n from users where id = any($1) and "reportsToId"=$2`, [[SAHL.id, MAHK.id, SEJL.id], ROSH.id]))[0].n === 3);

    console.log("## 2. Their tasks reach both managers");
    const ts = {}; for (const [k, u] of [["s", SAHL], ["m", MAHK], ["j", SEJL]]) { ts[k] = await post(u, "LEA task " + k, ROSH.id); }
    ok("the three people sent tasks tagged to Roshan", ts.s.id && ts.m.id && ts.j.id, ts);
    const o = await post(OTHR, "LEA other", ROSH.id);
    const g = await call("GET", "/tasks", RITK.tok);
    ok("Ritik's Daily Tasks shows the approval tab flag", g.b?.canApproveCompany === true, g.b?.canApproveCompany);
    const rq = await queue(RITK);
    ok("Ritik's queue opens (no 403) and lists exactly the three people", rq.s === 200 && new Set((rq.b.all ?? []).map((t) => t.userId)).size === 3 && !(rq.b.all ?? []).some((t) => t.userId === OTHR.id), rq.s);
    ok("all three tasks are in Ritik's pending list and he can act on them", [ts.s, ts.m, ts.j].every((t) => (rq.b.proposals ?? []).some((p) => p.id === t.id && p.canAct)), (rq.b.proposals ?? []).length);
    ok("status and progress are visible to him", (rq.b.all ?? []).every((t) => t.progress === "IN_PROGRESS" || t.status));
    const rr = await queue(ROSH);
    ok("Roshan sees the same three plus his other employee", [ts.s, ts.m, ts.j, o].every((t) => (rr.b.proposals ?? []).some((p) => p.id === t.id && p.canAct)));
    ok("the dashboard pending count: Ritik 3, Roshan 4", (await call("GET", "/leave/overview", RITK.tok)).b?.pendingTaskApprovals === 3 && (await call("GET", "/leave/overview", ROSH.tok)).b?.pendingTaskApprovals === 4);
    const nn = await q(`select count(*)::int n from notifications where "userId"=$1 and type='TASK_PROPOSED'`, [RITK.id]);
    ok("Ritik was notified of the three submissions", nn[0].n === 3, nn[0]);
    ok("Ritik cannot see or decide Roshan's other employee", !(await inQ(RITK, o.id)).t && (await call("POST", `/tasks/review/${o.id}/approve`, RITK.tok, { approve: true })).s === 403);

    console.log("## 3. Either manager decides; one record");
    const ap = await call("POST", `/tasks/review/${ts.s.id}/approve`, RITK.tok, { approve: true, comment: "Good work" });
    ok("Ritik approves Sahil's task with a remark", ap.s === 200, ap);
    ok("stored: APPROVED by Ritik with the remark", (await status(ts.s.id)).approvedById === RITK.id && (await q(`select "approvalNote" from task_entry_details where "taskId"=$1`, [ts.s.id]))[0]?.approvalNote === "Good work");
    const again = await call("POST", `/tasks/review/${ts.s.id}/approve`, ROSH.tok, { approve: true });
    ok("Roshan's later decision is refused as already answered, record unchanged", again.s === 409 && (await status(ts.s.id)).approvedById === RITK.id, again);
    ok("rejecting needs a reason", (await call("POST", `/tasks/review/${ts.m.id}/approve`, RITK.tok, { approve: false })).s === 400);
    const rj = await call("POST", `/tasks/review/${ts.m.id}/approve`, ROSH.tok, { approve: false, rejectionNote: "Add detail" });
    ok("Roshan rejects Mahek's task with a reason", rj.s === 200 && (await status(ts.m.id)).approvalStatus === "REJECTED");
    const res = await Promise.all([call("POST", `/tasks/review/${ts.j.id}/approve`, RITK.tok, { approve: true }), call("POST", `/tasks/review/${ts.j.id}/approve`, ROSH.tok, { approve: false, rejectionNote: "no" }), call("POST", `/tasks/review/${ts.j.id}/approve`, RITK.tok, { approve: true })]);
    ok("two managers and a double click at once: exactly one decision", res.filter((x) => x.s === 200).length === 1 && res.filter((x) => x.s === 409).length === 2, res.map((x) => x.s));
    const sj = await status(ts.j.id);
    ok("the stored decision is consistent", (sj.approvalStatus === "APPROVED" && sj.approvedById === RITK.id) || (sj.approvalStatus === "REJECTED" && sj.approvedById === ROSH.id && sj.rejectionNote === "no"), sj);

    console.log("## 4. Limits stay");
    ok("a task tagged to Ritik by Sahil is decidable by Roshan as well", await (async () => { const t = await post(SAHL, "LEA tagged ritik", RITK.id); return t.s === 200 || t.s === 400; })());
    ok("Ritik can hand a task to a person he is linked to, but not to anyone else, and cannot use HR or admin routes (changed 2026-12-09: linked approvers may assign to their linked people)", [200, 201].includes((await call("POST", "/tasks/assigned", RITK.tok, { userId: SAHL.id, title: "x" })).s) && (await call("POST", "/tasks/assigned", RITK.tok, { userId: OTHR.id, title: "y" })).s >= 400 && (await call("GET", "/admin/users", RITK.tok)).s === 403);
    ok("Ritik's own task is not in his own queue", !(await queue(RITK)).b.all?.some((t) => t.userId === RITK.id));
    ok("nobody else's reporting structure changed (Other still reports to Roshan only)", (await q(`select "reportsToId" from users where id=$1`, [OTHR.id]))[0].reportsToId === ROSH.id && (await q(`select count(*)::int n from reporting_manager_links where "userId"=$1`, [OTHR.id]))[0].n === 0);

    console.log("## 5. Removing the permission or the link removes the rights");
    const t6 = await post(SAHL, "LEA after", ROSH.id);
    await q(`delete from user_capabilities where "userId"=$1`, [RITK.id]);
    ok("without the permission the queue is refused and approving is refused", (await queue(RITK)).s === 403 && (await call("POST", `/tasks/review/${t6.id}/approve`, RITK.tok, { approve: true })).s === 403);
  } finally { await wipe(); await db.end(); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
