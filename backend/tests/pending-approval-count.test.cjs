// The dashboard's "Task approvals waiting for you" must equal the Needs approval list, whatever the task dates and whatever the page's date filter.
// Real sign-ins, real HTTP, THROWAWAY database only (start the test backend with the new code first).
//   cd backend && TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5016/api node tests/pending-approval-count.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5016/api";
const DBURL = process.env.TEST_DATABASE_URL;
require("./_guard.cjs").assertTestDb(DBURL);
const call = async (m, p, t, body) => {
  const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(body !== undefined && m !== "GET" ? { "content-type": "application/json" } : {}) }, body: body !== undefined && m !== "GET" ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = txt; }
  return { s: r.status, b: j };
};
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 400))); };
const PW = "Pen@12345678";
const day = (off) => new Date(Date.now() + 330 * 60000 - off * 86400000).toISOString().slice(0, 10);

(async () => {
  const db = new Client({ connectionString: DBURL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const ids = `(select id from users where "employeeCode" like 'PAC-%')`;
  const wipe = async () => {
    await q(`delete from task_deletions where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_events where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_work_sessions where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from daily_tasks where "userId" in ${ids}`).catch(() => {});
    await q(`delete from user_capabilities where "userId" in ${ids}`).catch(() => {});
    await q(`delete from productivity_supervisors where "userId" in ${ids}`).catch(() => {});
    await q(`delete from notifications where "userId" in ${ids}`).catch(() => {});
    await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {});
    await q(`delete from audit_logs where "targetUserId" in ${ids}`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'PAC-%'`).catch((e) => console.log("wipe note:", e.message.slice(0, 90)));
  };
  await wipe();
  const mk = async (code, role, boss = null) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Pac',$5,$6,'ACTIVE',false,true,'ACTIVE',$7,'2024-01-01',now(),now())`, [A, code.toLowerCase() + "@pac.test", hash, code, code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: PW }) })).json()).token;
    return { id, code, tok };
  };
  const ADM = await mk("PAC-ADM", "ADMIN");
  const M = await mk("PAC-M", "MANAGER", ADM.id), M2 = await mk("PAC-M2", "MANAGER", ADM.id);
  const HRP = await mk("PAC-HR", "HR");
  const E1 = await mk("PAC-E1", "EMPLOYEE", M.id), E2 = await mk("PAC-E2", "EMPLOYEE", M.id), E3 = await mk("PAC-E3", "EMPLOYEE", M2.id);
  const SUP = await mk("PAC-SUP", "EMPLOYEE", M.id);
  await q(`insert into productivity_supervisors (id,"userId",note,"createdAt") values (gen_random_uuid(),$1,'t',now())`, [SUP.id]);
  for (const c of ["TASK_APPROVE_COMPANY"]) await q(`insert into user_capabilities (id,"userId",capability,note,"createdAt") values (gen_random_uuid(),$1,$2,'t',now())`, [SUP.id, c]);
  const task = async (u, title, off, tag, o = {}) => {
    const id = (await q(`insert into daily_tasks (id,"platformId","userId",date,title,description,weight,status,"approvalStatus","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,'x','MEDIUM'::"TaskWeight",$5::"TaskStatus",$6::"TaskApprovalStatus",now(),now()) returning id`, [A, u.id, day(off), title, o.status ?? "IN_PROGRESS", o.approval ?? "PENDING"]))[0].id;
    if (tag) await q(`insert into task_entry_details (id,"platformId","taskId","hoursSpent","taggedManagerId",blocked) values (gen_random_uuid(),$1,$2,1,$3,false)`, [A, id, tag.id]);
    return id;
  };
  const count = async (u) => (await call("GET", "/leave/overview", u.tok)).b.pendingTaskApprovals;
  const queue = async (u, qs = "") => (await call("GET", "/tasks/review/queue" + qs, u.tok)).b;
  const today = day(0);

  // Manager M: real pending tasks of different ages + every kind that must NOT count
  const mine = [await task(E1, "PAC today", 0, M), await task(E1, "PAC five days ago", 5, M), await task(E1, "PAC forty days ago", 40, M), await task(E2, "PAC untagged old-style", 2, null)];
  await task(E1, "PAC tagged to the other manager", 1, M2);          // E1 reports to M, but M2 decides it
  await task(E1, "PAC tagged to the other manager (old)", 9, M2);
  await task(E1, "PAC approved", 1, M, { approval: "APPROVED" });
  await task(E1, "PAC rejected", 1, M, { approval: "REJECTED" });
  await task(E1, "PAC cancelled", 1, M, { status: "CANCELLED" });
  const delId = await task(E2, "PAC deleted", 1, M);
  await task(E3, "PAC other team", 1, M2);
  const del = await call("POST", `/tasks/review/${delId}/delete`, M.tok, { reasonCode: "DUPLICATE" });
  console.log("   (delete answered " + del.s + ")");

  console.log("## 1. The manager: card = list, whatever the dates");
  const c1 = await count(M);
  const qAll = await queue(M);
  const qToday = await queue(M, `?from=${today}&to=${today}`);
  ok("the card counts 4: today, 5 days ago, 40 days ago and the untagged old-style one", c1 === 4, c1);
  ok("the Needs approval list (no date range) has the same 4", qAll.proposals.length === 4 && mine.every((id) => qAll.proposals.some((t) => t.id === id)), qAll.proposals.map((t) => t.title));
  ok("with the page on TODAY the same 4 are still there (the date filter does not hide pending tasks)", qToday.proposals.length === 4, qToday.proposals.map((t) => t.title));
  ok("with a range that excludes them (last week only) they are still listed as pending", (await queue(M, `?from=${day(3)}&to=${day(1)}`)).proposals.length === 4);
  ok("tasks tagged to the OTHER manager are not counted or listed for this one (the old card counted them)", !qAll.proposals.some((t) => /other manager/.test(t.title)) && c1 === qAll.proposals.length);
  ok("approved, rejected, cancelled and deleted tasks are not pending", !qAll.proposals.some((t) => /approved|rejected|cancelled|deleted/.test(t.title)));
  ok("the other manager's own queue and card agree (2 tagged to him + his team's)", (await count(M2)) === (await queue(M2)).proposals.length && (await count(M2)) === 3, await count(M2));

  console.log("## 2. The count follows every change at once");
  ok("approving one drops the card and the list to 3", (await call("POST", `/tasks/review/${mine[1]}/approve`, M.tok, { approve: true })).s === 200 && (await count(M)) === 3 && (await queue(M)).proposals.length === 3);
  ok("rejecting one drops them to 2", (await call("POST", `/tasks/review/${mine[2]}/approve`, M.tok, { approve: false, rejectionNote: "Please redo it" })).s === 200 && (await count(M)) === 2 && (await queue(M)).proposals.length === 2);
  ok("a new pending task raises them to 3", (await task(E1, "PAC new one", 0, M)) && (await count(M)) === 3 && (await queue(M)).proposals.length === 3);
  const cancel = await q(`update daily_tasks set status='CANCELLED' where title='PAC new one' returning id`);
  ok("withdrawing (cancelling) it takes it away again", cancel.length === 1 && (await count(M)) === 2);

  console.log("## 3. Other roles");
  const tAdm = await task(E1, "PAC tagged to the admin", 4, ADM); await task(E2, "PAC tagged to the admin 2", 0, ADM);
  ok("an Admin's card counts only tasks tagged to that Admin, and equals their list", (await count(ADM)) === 2 && (await queue(ADM)).proposals.length === 2, await count(ADM));
  const tHr = await task(E3, "PAC tagged to HR", 3, HRP);
  ok("HR's card counts only tasks tagged to HR, and equals their list", (await count(HRP)) === 1 && (await queue(HRP)).proposals.length === 1, [await count(HRP), tHr]);
  const tSup = await task(E2, "PAC tagged to the approver employee", 6, SUP);
  ok("an Employee approver's card counts only tasks tagged to them (any date), and equals their tab", (await count(SUP)) === 1 && (await call("GET", "/tasks/review/queue?taggedOnly=1", SUP.tok)).b.proposals.length === 1, [await count(SUP), tSup]);
  ok("an ordinary employee has no approval card at all (null, not 0)", (await count(E1)) === null);
  ok("a manager with nothing pending reads 0 and an empty list", await (async () => { const none = await mk("PAC-M3", "MANAGER", ADM.id); return (await count(none)) === 0 && (await queue(none)).proposals.length === 0; })());
  ok("Admin's card did not change when the manager's tasks changed (each person counts their own)", (await count(ADM)) === 2);
  void tAdm;

  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
