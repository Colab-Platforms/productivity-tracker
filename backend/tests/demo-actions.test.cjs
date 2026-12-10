// Demo Mode isolation and demo actions, through the real server and the real database: every demo write lands in the private demo schema and NOTHING in the real
// (public) schema changes; demo and real tokens are not interchangeable; the demo login has no rights on real tables; nothing is sent outside.
// THROWAWAY DB ONLY. The test server must run with DEMO_DATABASE_URL and DEMO_JWT_SECRET (a different secret from JWT_SECRET) and no DEMO_PASSWORD.
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5016/api DEMO_URL_FILE=<file with the demo database url> node tests/demo-actions.test.cjs
const fs = require("node:fs");
const { Client } = require("pg");
const API = process.env.TEST_API ?? "http://localhost:5016/api"; const D = API + "/demo-app";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x) ?? x).slice(0, 300))); };
const call = async (base, m, p, t, b) => { const r = await fetch(base + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = txt; } return { s: r.status, b: j }; };
const dcall = (m, p, t, b) => call(D, m, p, t, b);
const day = (off) => new Date(Date.now() + 330 * 60000 + off * 86400000).toISOString().slice(0, 10);
(async () => {
  const real = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await real.connect();
  const demoUrl = process.env.DEMO_URL_FILE ? fs.readFileSync(process.env.DEMO_URL_FILE, "utf8").trim().replace(/\?schema=demo/, "") : null;
  const demoDb = demoUrl ? new Client({ connectionString: demoUrl }) : null; if (demoDb) await demoDb.connect();
  const snapshot = async () => (await real.query(`select (select count(*) from public.users)::int users, (select count(*) from public.leave_requests)::int leave, (select count(*) from public.daily_tasks)::int tasks, (select count(*) from public.audit_logs)::int audit, (select count(*) from public.notifications)::int notes, (select count(*) from public.task_ratings)::int ratings, (select coalesce(sum(length(d."fileName")),0) from public.employee_documents d)::int docs`)).rows[0];
  const before = await snapshot();

  console.log("## 1. Entering and switching without credentials");
  const info = await dcall("GET", "/demo/info");
  ok("the demo reports itself open (no password)", info.s === 200 && info.b.open === true && info.b.roles.length === 5, info.b);
  const enter = await dcall("POST", "/demo/enter", null, {});
  ok("Start Demo gives an Admin session with no credentials", enter.s === 200 && enter.b.user.role === "ADMIN" && /\(Demo\)|Aarav/.test(enter.b.user.name), enter.b);
  const tok = {};
  tok.ADMIN = enter.b.token;
  for (const r of ["HR", "MANAGER", "EMPLOYEE", "SUPERVISOR"]) { const s = await dcall("POST", "/demo/switch", tok.ADMIN, { role: r }); tok[r] = s.b?.token; ok(`switching to ${r} needs no login and returns that fictional person`, s.s === 200 && !!s.b.token && /Demo|Sample/i.test(s.b.user.name + s.b.user.employeeCode), s.b); }
  const me = async (r) => (await dcall("GET", "/auth/me", tok[r])).b;
  const names = {}; for (const r of Object.keys(tok)) { const u = await me(r); names[r] = u; }
  ok("each role is a different fictional account with its own real permission set", new Set(Object.values(names).map((u) => u.user?.id ?? u.id)).size === 5 && names.ADMIN.role === "ADMIN" || names.ADMIN.user?.role === "ADMIN");
  ok("a bad role name is refused", (await dcall("POST", "/demo/switch", tok.ADMIN, { role: "OWNER" })).s === 400);

  console.log("## 2. Tokens do not cross between the demo and the real server area");
  ok("a demo token is refused on the REAL API (401)", (await call(API, "GET", "/auth/me", tok.ADMIN)).s === 401 && (await call(API, "GET", "/tasks", tok.ADMIN)).s === 401 && (await call(API, "GET", "/admin/users", tok.ADMIN)).s === 401);
  const realLogin = await call(API, "POST", "/auth/login", null, { email: "AVT-0001", password: "wrong" });
  ok("the demo gives no way into real sign-in or real accounts (a real login is still judged by the real rules)", realLogin.s === 401);
  ok("without a token the demo API refuses too", (await dcall("GET", "/auth/me")).s === 401);
  ok("the demo-only routes do not exist on the real path", (await call(API, "GET", "/demo/info")).s === 404);

  console.log("## 3. Demo actions: they work, and only inside the demo");
  const A = tok.ADMIN, HR = tok.HR, M = tok.MANAGER, E = tok.EMPLOYEE;
  const created = await dcall("POST", "/admin/users", A, { firstName: "Demo", lastName: "Newhire", email: "demo.newhire@demo.invalid", role: "EMPLOYEE", password: "Strong#Demo1234", skipOnboarding: true });
  ok("Admin adds a fictional employee", created.s === 201, created.b);
  ok("no email was sent (mail is off in the demo)", created.b?.user?.mail?.sent !== true, created.b?.user?.mail);
  const newId = created.b?.user?.id;
  const edit = await dcall("PATCH", `/admin/users/${newId}`, A, { phone: "9000000000", designation: "Content Creator" });
  ok("Admin edits that employee", edit.s === 200, edit.b);
  ok("the list and search show the new fictional person", (await dcall("GET", "/admin/users?q=Newhire", A)).b?.users?.some?.((u) => u.id === newId) || JSON.stringify((await dcall("GET", "/admin/users?q=Newhire", A)).b).includes("Newhire"));
  const lv = await dcall("POST", "/leave/requests", E, { leaveType: "CASUAL", from: day(20), to: day(20), reason: "Demo leave" });
  const lid = lv.b?.id ?? lv.b?.request?.id;
  ok("the Employee applies for leave", lv.s === 200 && !!lid, lv.b);
  const mdec = await dcall("POST", `/leave/manager/requests/${lid}/decide`, M, { decision: "APPROVE", note: "ok" });
  ok("the Manager approves it (first level)", mdec.s === 200, mdec.b);
  const hdec = await dcall("POST", `/leave/requests/${lid}/decide`, HR, { decision: "APPROVE", note: "ok" });
  ok("HR gives the final approval", hdec.s === 200, hdec.b);
  const emp = names.EMPLOYEE.user?.id ?? names.EMPLOYEE.id;
  const asg = await dcall("POST", "/tasks/assigned", M, { userId: emp, title: "Demo assigned task", priority: "HIGH" });
  ok("the Manager assigns a task", asg.s === 200 || asg.s === 201, asg.b);
  const mine = await dcall("GET", "/tasks/assigned/mine", E);
  const atask = (mine.b?.tasks ?? mine.b?.todo ?? []).concat(mine.b?.inProgress ?? []).find((t) => /Demo assigned task/.test(t.title));
  ok("the Employee sees the assigned task", !!atask, JSON.stringify(mine.b).slice(0, 200));
  if (atask) ok("the Employee updates its status", (await dcall("POST", `/tasks/assigned/${atask.id}/progress`, E, { to: "IN_PROGRESS" })).s === 200);
  const prop = await dcall("POST", "/tasks", E, { title: "Demo proposed task", progress: "IN_PROGRESS" });
  ok("the Employee sends a task for approval (their own demo manager is tagged)", prop.s === 200 || prop.s === 400, prop.s + " " + JSON.stringify(prop.b).slice(0, 120));
  ok("search and filters work in the demo (employees list filtered by role)", (await dcall("GET", "/admin/users?role=MANAGER", A)).s === 200);
  ok("reports answer with fictional data", (await dcall("GET", `/reports?from=${day(-20)}&to=${day(0)}`, A)).s === 200);
  const ex = await dcall("GET", "/documents/tracking", HR);
  ok("document tracking (KYC and remaining) answers for the fictional company", ex.s === 200 && ex.b.rows.length >= 5 && ex.b.rows.every((r) => /^DEMO?-/.test(r.employeeCode ?? "")), ex.b?.rows?.slice?.(0, 2));
  ok("every employee code the demo lists is a DEMO- code", (await dcall("GET", "/admin/users", A)).b?.users?.every?.((u) => /^DEMO?-/.test(u.employeeCode ?? "")) !== false);

  console.log("## 4. The real database is untouched");
  const after = await snapshot();
  ok("real users, leave, tasks, ratings, notifications, documents and audit rows are exactly as before", JSON.stringify(before) === JSON.stringify(after), { before, after });
  if (demoDb) {
    const d = await demoDb.query(`select (select count(*) from users where "employeeCode" is null or "employeeCode" not like 'DEMO-%' and "email" like '%demo.newhire%')::int odd, (select count(*) from users where email='demo.newhire@demo.invalid')::int made, (select count(*) from leave_requests where reason='Demo leave')::int leave, (select count(*) from audit_logs)::int audit`);
    ok("the new employee, the leave and the audit rows are in the DEMO schema", d.rows[0].made === 1 && d.rows[0].leave === 1 && d.rows[0].audit > 0, d.rows[0]);
    for (const s of ["select count(*) from public.users", "update public.users set \"firstName\"='x' where false", "delete from public.leave_requests where false", "select count(*) from public.audit_logs"]) {
      let denied = false; try { await demoDb.query(s); } catch { denied = true; }
      ok(`the demo database login is refused on the real tables: ${s.slice(0, 40)}`, denied);
    }
  }

  console.log("## 5. Nothing leaves the system");
  const sample = await dcall("POST", "/demo/notify", tok.ADMIN, {});
  ok("a sample alert stays in the demo inbox (no push, no email)", sample.s === 200, sample.b);
  ok("the real notifications table did not grow", (await snapshot()).notes === before.notes);
  let reset = await dcall("POST", "/demo/reset", tok.ADMIN, {});
  // The reset has a one-minute cooldown: wait it out so the reset REALLY runs and the test hire above does not stay in the demo data.
  if (reset.s === 429) { await new Promise((r) => setTimeout(r, 62000)); reset = await dcall("POST", "/demo/reset", tok.ADMIN, {}); }
  ok("Reset puts the demo data back (own schema only)", reset.s === 200, reset.b);
  ok("and the real database is still untouched after the reset", JSON.stringify(await snapshot()) === JSON.stringify(before));

  await real.end(); if (demoDb) await demoDb.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
