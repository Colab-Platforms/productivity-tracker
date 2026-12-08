// An additional (linked) reporting manager can see and decide the employee's tasks, like the main manager; nobody else can; one decision only.
// Real sign-ins over HTTP, disposable DB only.   cd backend && TEST_DATABASE_URL=... TEST_API=http://localhost:5012/api node tests/linked-manager-approval.test.cjs
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const fs = require("node:fs"), path = require("node:path");
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5012/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const call = async (m, p, t, body) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(body !== undefined && m !== "GET" ? { "content-type": "application/json" } : {}) }, body: body !== undefined && m !== "GET" ? JSON.stringify(body) : undefined }); let j; try { j = await r.json(); } catch { j = null; } return { s: r.status, b: j }; };
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 400))); };
const PW = "Lma@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id; const B = (await q(`select id from platforms where slug='avance'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const ids = `(select id from users where "employeeCode" like 'LMA-%')`;
  const wipe = async () => { await q(`delete from reporting_manager_links where "userId" in ${ids} or "managerId" in ${ids}`).catch(() => {}); await q(`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" in ${ids})`); await q(`delete from daily_tasks where "userId" in ${ids}`); await q(`delete from notifications where "userId" in ${ids}`); await q(`delete from team_members where "userId" in ${ids}`); await q(`delete from teams where name like 'LMA-%'`); await q(`delete from users where "employeeCode" like 'LMA-%'`); };
  await wipe();
  await q(fs.readFileSync(path.join(__dirname, "..", "prisma", "migrations", "20261112100000_reporting_manager_links", "migration.sql"), "utf8")).catch(() => {}); // table may already exist
  const mk = async (code, role, platformId, boss, first) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Test',$5,$6,'ACTIVE',false,true,'ACTIVE',$7,'2025-01-01',now(),now())`, [platformId, code.toLowerCase() + "@lma.test", hash, first, code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) })).json()).token;
    return { id, tok };
  };
  const ADMIN = await mk("LMA-ADMIN", "ADMIN", A, null, "Adm");
  const ROSH = await mk("LMA-ROSH", "MANAGER", A, null, "Roshlike");     // main reporting manager
  const FAIZ = await mk("LMA-FAIZ", "MANAGER", B, null, "Faizlike");     // additional manager, another company
  const STRG = await mk("LMA-STRG", "MANAGER", A, null, "Stranger");     // unrelated manager
  const RHEA = await mk("LMA-RHEA", "EMPLOYEE", A, ROSH.id, "Rhealike"); // the employee
  const DUMY = await mk("LMA-DUMY", "EMPLOYEE", B, FAIZ.id, "Dummy");     // makes Faizan a valid tag (he is someone's reporting manager)
  const OTHR = await mk("LMA-OTHR", "EMPLOYEE", A, ROSH.id, "Otherlike"); // another employee of Roshan, NOT linked to Faizan
  const team = (await q(`insert into teams (id,"platformId",name,"managerId","isActive","createdAt","updatedAt") values (gen_random_uuid(),$1,'LMA-Proj',$2,true,now(),now()) returning id`, [A, STRG.id]))[0].id;
  for (const u of [RHEA, OTHR]) await q(`insert into team_members (id,"teamId","userId","isActive","isPrimary","joinedAt") values (gen_random_uuid(),$1,$2,true,true,now())`, [team, u.id]).catch(async () => {});
  const post = async (who, title, tagged) => { const r = await call("POST", "/tasks", who.tok, { title, teamId: team, taggedManagerId: tagged, progress: "IN_PROGRESS", hoursSpent: 1 }); const row = (await q(`select id from daily_tasks where "userId"=$1 and title=$2 order by "createdAt" desc limit 1`, [who.id, title]))[0]; return { s: r.s, b: { id: row?.id } }; };
  const inQueue = async (who, id) => { const r = await call("GET", "/tasks/review/queue", who.tok); const t = (r.b?.all ?? []).find((x) => x.id === id); return { t, proposal: (r.b?.proposals ?? []).some((x) => x.id === id) }; };
  const status = async (id) => (await q(`select "approvalStatus","approvedById","rejectionNote" from daily_tasks where id=$1`, [id]))[0];
  try {
    console.log("## 1. Before Faizan is linked");
    const t1 = await post(RHEA, "LMA task one", ROSH.id); const id1 = t1.b?.id ?? t1.b?.task?.id;
    ok("Rhea sends a task tagged to Roshan", t1.s === 200 && !!id1, t1);
    ok("Roshan sees it and can decide it", (await inQueue(ROSH, id1)).t?.canAct === true);
    ok("Faizan (not linked yet) does not see it and cannot approve it", !(await inQueue(FAIZ, id1)).t && (await call("POST", `/tasks/review/${id1}/approve`, FAIZ.tok, { approve: true })).s === 403);

    console.log("## 2. Faizan is linked (the existing Admin screen's API)");
    const put = await call("PUT", `/admin/employees/${RHEA.id}/additional-managers`, ADMIN.tok, { managerIds: [FAIZ.id] });
    ok("Admin adds Faizan as additional manager", put.s === 200, put);
    const r = (await q(`select "reportsToId" from users where id=$1`, [RHEA.id]))[0];
    ok("Rhea's primary reporting manager is unchanged (Roshan)", r.reportsToId === ROSH.id);
    const t2 = await post(RHEA, "LMA task two", ROSH.id); const id2 = t2.b?.id ?? t2.b?.task?.id;
    const f2 = await inQueue(FAIZ, id2), r2 = await inQueue(ROSH, id2);
    ok("a task tagged to Roshan is in BOTH pending lists", f2.proposal && r2.proposal, { f2: f2.proposal, r2: r2.proposal });
    ok("both can act on it, status and progress are visible to both", f2.t?.canAct && r2.t?.canAct && f2.t?.progress === "IN_PROGRESS" && r2.t?.progress === "IN_PROGRESS", [f2.t?.canAct, f2.t?.progress]);
    ok("the pending-approval count on both dashboards includes it", (await call("GET", "/leave/overview", FAIZ.tok)).b?.pendingTaskApprovals >= 1 && (await call("GET", "/leave/overview", ROSH.tok)).b?.pendingTaskApprovals >= 1);
    const nf = await q(`select count(*)::int n from notifications where "userId" in ($1,$2) and type='TASK_PROPOSED' and data::text like $3`, [ROSH.id, FAIZ.id, "%" + id2 + "%"]);
    ok("both managers were notified of the new task", nf[0].n === 2, nf[0]);
    ok("the stranger manager sees nothing and cannot decide", !(await inQueue(STRG, id2)).t && (await call("POST", `/tasks/review/${id2}/approve`, STRG.tok, { approve: true })).s === 403);

    console.log("## 3. Faizan approves with a remark; Roshan's later click changes nothing");
    const ap = await call("POST", `/tasks/review/${id2}/approve`, FAIZ.tok, { approve: true, comment: "Looks good" });
    ok("Faizan approves (200)", ap.s === 200, ap);
    const s2 = await status(id2);
    ok("it is APPROVED, decided by Faizan", s2.approvalStatus === "APPROVED" && s2.approvedById === FAIZ.id, s2);
    ok("his remark is stored", (await q(`select "approvalNote" from task_entry_details where "taskId"=$1`, [id2]))[0]?.approvalNote === "Looks good");
    const again = await call("POST", `/tasks/review/${id2}/approve`, ROSH.tok, { approve: true });
    ok("Roshan's second decision is refused (already answered) and the record is unchanged", again.s === 409 && (await status(id2)).approvedById === FAIZ.id, again);
    const rev = await call("POST", `/tasks/review/${id2}/approve`, ROSH.tok, { approve: false, rejectionNote: "no" });
    ok("a rejection after an approval is refused too", rev.s === 409 && (await status(id2)).approvalStatus === "APPROVED", rev);
    ok("it no longer sits in either pending list", !(await inQueue(FAIZ, id2)).proposal && !(await inQueue(ROSH, id2)).proposal);

    console.log("## 4. Rejection needs a remark; simultaneous decisions record one");
    const t3 = await post(RHEA, "LMA task three", ROSH.id); const id3 = t3.b?.id ?? t3.b?.task?.id;
    ok("rejecting without a remark is refused", (await call("POST", `/tasks/review/${id3}/approve`, FAIZ.tok, { approve: false })).s === 400);
    const res = await Promise.all([call("POST", `/tasks/review/${id3}/approve`, FAIZ.tok, { approve: false, rejectionNote: "Not enough detail" }), call("POST", `/tasks/review/${id3}/approve`, ROSH.tok, { approve: true }), call("POST", `/tasks/review/${id3}/approve`, FAIZ.tok, { approve: false, rejectionNote: "Not enough detail" })]);
    const won = res.filter((x) => x.s === 200).length, lost = res.filter((x) => x.s === 409).length;
    ok("two managers and a double click at once: exactly one decision recorded", won === 1 && lost === 2, res.map((x) => x.s));
    const s3 = await status(id3);
    ok("the stored decision is consistent (one decider, matching status and note)", (s3.approvalStatus === "REJECTED" && s3.approvedById === FAIZ.id && s3.rejectionNote === "Not enough detail") || (s3.approvalStatus === "APPROVED" && s3.approvedById === ROSH.id), s3);
    const emp = await q(`select count(*)::int n from notifications where "userId"=$1 and type in ('TASK_PROPOSAL_APPROVED','TASK_PROPOSAL_RETURNED') and data::text like $2`, [RHEA.id, "%" + id3 + "%"]);
    ok("Rhea is told once", emp[0].n === 1, emp[0]);

    console.log("## 5. Other employees and tags are unaffected");
    const t4 = await post(OTHR, "LMA other task", ROSH.id); const id4 = t4.b?.id ?? t4.b?.task?.id;
    ok("another employee of Roshan (not linked to Faizan): Faizan cannot see or decide it", !(await inQueue(FAIZ, id4)).t && (await call("POST", `/tasks/review/${id4}/approve`, FAIZ.tok, { approve: true })).s === 403);
    ok("Roshan still decides it", (await call("POST", `/tasks/review/${id4}/approve`, ROSH.tok, { approve: true })).s === 200);
    const t5 = await post(RHEA, "LMA task five", STRG.id); const id5 = t5.b?.id ?? t5.b?.task?.id;
    ok("a task Rhea tags to a third manager can still be decided by Roshan and Faizan (and by that manager)", t5.s === 200 && (await inQueue(ROSH, id5)).proposal && (await inQueue(FAIZ, id5)).proposal && (await inQueue(STRG, id5)).proposal);
    const t7 = await post(RHEA, "LMA task seven", FAIZ.id); const id7 = t7.b?.id;
    ok("a task Rhea tags to Faizan is decidable by Roshan too (the main manager is the other half of the pair)", !!id7 && (await inQueue(ROSH, id7)).t?.canAct === true && (await inQueue(FAIZ, id7)).t?.canAct === true);
    const rd = await call("POST", `/tasks/review/${id7}/approve`, ROSH.tok, { approve: true });
    ok("Roshan approves it; Faizan then gets already-answered", rd.s === 200 && (await call("POST", `/tasks/review/${id7}/approve`, FAIZ.tok, { approve: true })).s === 409 && (await status(id7)).approvedById === ROSH.id);
    ok("Rhea cannot approve her own task", (await call("POST", `/tasks/review/${id5}/approve`, RHEA.tok, { approve: true })).s === 403);

    console.log("## 6. Removing the link removes the right");
    await call("PUT", `/admin/employees/${RHEA.id}/additional-managers`, ADMIN.tok, { managerIds: [] });
    const t6 = await post(RHEA, "LMA task six", ROSH.id); const id6 = t6.b?.id ?? t6.b?.task?.id;
    ok("after removal Faizan no longer sees or decides her tasks", !(await inQueue(FAIZ, id6)).t && (await call("POST", `/tasks/review/${id6}/approve`, FAIZ.tok, { approve: true })).s === 403);
  } finally { await wipe(); await db.end(); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
