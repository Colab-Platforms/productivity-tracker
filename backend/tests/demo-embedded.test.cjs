// The demo area INSIDE the live server (/api/demo-app): isolation proof. Run against the "live-like" test server on 5013 (DB stand-in dq_test, demo = hrms_demo)
// and a second server WITHOUT demo settings on 5012:
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test DEMO_TEST_DB=postgresql://postgres:localtest@localhost:54329/hrms_demo \
//   DEMO_PASSWORD=Demo@Avatar2026 node tests/demo-embedded.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
const { io } = require("../../frontend/node_modules/socket.io-client");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const LIVE = process.env.TEST_API || "http://localhost:5013/api", DEMO = LIVE + "/demo-app", NODEMO = process.env.NODEMO_API || "http://localhost:5012/api";
const SOCK = LIVE.replace(/\/api$/, "");
const PW = process.env.DEMO_PASSWORD;
const OPEN = !PW; // no DEMO_PASSWORD on the server: /demo opens with no credentials (POST /demo/enter). Run the file once in each mode.
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 400))); };
const call = async (base, m, p, t, b) => { const r = await fetch(base + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, b: j }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const live = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await live.connect();
  const dem = new Client({ connectionString: process.env.DEMO_TEST_DB }); await dem.connect();
  const TABLES = ["users", "audit_logs", "notifications", "work_sessions", "tracker_breaks", "daily_tasks", "leave_requests", "login_events", "stored_blobs", "meetings", "meeting_participation", "platforms"];
  const fp = async (c) => { const o = {}; for (const t of TABLES) { try { o[t] = (await c.query(`select count(*)::int n from "${t}"`)).rows[0].n; } catch { o[t] = -1; } } return o; };
  // a real-looking LIVE user, so we can prove live logins still work and live ids are untouchable from the demo
  const A = (await live.query(`select id from platforms limit 1`)).rows[0].id;
  await live.query(`delete from users where "employeeCode"='LIVE-ISO-1'`);
  const hash = await bcrypt.hash("Live@12345678", 10);
  const liveId = (await live.query(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","createdAt","updatedAt") values (gen_random_uuid(),$1,'liveiso1@real.test',$2,'Real','Person','LIVE-ISO-1','ADMIN','ACTIVE',false,now(),now()) returning id`, [A, hash])).rows[0].id;

  console.log("\n## 1. login worlds");
  const liveTok = (await call(LIVE, "POST", "/auth/login", null, { email: "LIVE-ISO-1", password: "Live@12345678" })).b.token;
  ok("a real login still works on the live address", !!liveTok);
  const bad = await call(DEMO, "POST", "/demo/login", null, { username: "demo", password: "wrong" });
  ok("a wrong demo password is refused", bad.s === 401);
  const dl = OPEN ? await call(DEMO, "POST", "/demo/enter", null, {}) : await call(DEMO, "POST", "/demo/login", null, { username: "demo", password: PW });
  ok(OPEN ? "the open demo entry works with no credentials and lands on the Admin view" : "the universal demo login works and lands on the Admin view", dl.s === 200 && dl.b.user.role === "ADMIN" && dl.b.user.employeeCode === "DEMO-ADMIN", dl);
  if (OPEN) ok("the open entry exists only when no password is configured (login with credentials is refused)", (await call(DEMO, "POST", "/demo/login", null, { username: "demo", password: "anything" })).s === 401);
  else ok("the open entry is closed when a password is configured", (await call(DEMO, "POST", "/demo/enter", null, {})).s === 403);
  const T = { ADMIN: dl.b.token };
  for (const r of ["HR", "MANAGER", "EMPLOYEE"]) { const sw = await call(DEMO, "POST", "/demo/switch", T.ADMIN, { role: r }); ok(`switch to ${r}`, sw.s === 200 && sw.b.user.role === r); T[r] = sw.b.token; }
  ok("the real account cannot sign in through the demo login", (await call(DEMO, "POST", "/demo/login", null, { username: "LIVE-ISO-1", password: "Live@12345678" })).s === 401);
  ok("the real account cannot sign in through the demo area's normal login (it is not in the demo database)", (await call(DEMO, "POST", "/auth/login", null, { email: "LIVE-ISO-1", password: "Live@12345678" })).s === 401);

  console.log("\n## 2. tokens do not cross");
  ok("a demo token is refused on the LIVE address", (await call(LIVE, "GET", "/auth/me", T.ADMIN)).s === 401);
  ok("a live token is refused on the DEMO address", (await call(DEMO, "GET", "/auth/me", liveTok)).s === 401);
  ok("a demo token is refused on the live admin API too", (await call(LIVE, "GET", "/admin/users", T.ADMIN)).s === 401);
  ok("the live address has no demo routes (they exist only under /demo-app)", (await call(LIVE, "GET", "/demo/info")).s === 404 && (await call(LIVE, "POST", "/demo/switch", liveTok, { role: "ADMIN" })).s === 404);
  ok("a server with NO demo settings has no demo area at all", (await call(NODEMO, "GET", "/demo-app/demo/info")).s === 404);

  console.log("\n## 3. the demo shows only fictional people");
  const people = await call(DEMO, "GET", "/admin/users", T.ADMIN);
  const list = people.b?.users || people.b?.items || people.b || [];
  const codes = (Array.isArray(list) ? list : []).map((u) => u.employeeCode);
  ok("the demo people list holds only DEMO- codes, no real record", codes.length >= 10 && codes.every((c) => /^DEMO-/.test(c)) && !codes.includes("LIVE-ISO-1"), codes);
  ok("the live people list does NOT contain the demo people", !JSON.stringify((await call(LIVE, "GET", "/admin/users", liveTok)).b).includes("DEMO-"));
  const mine = await call(DEMO, "GET", "/auth/me", T.EMPLOYEE);
  ok("/auth/me in the demo is the demo employee", mine.s === 200 && JSON.stringify(mine.b).includes("DEMO-EMP"));

  console.log("\n## 4. demo actions never reach live data");
  const before = await fp(live), beforeDemo = await fp(dem);
  const ci = await call(DEMO, "POST", "/tracker/clock-in", T.EMPLOYEE, {});
  if (ci.s === 409) await call(DEMO, "POST", "/tracker/clock-in", T.EMPLOYEE, { lateRemark: "Demo: traffic on the way" });
  await call(DEMO, "POST", "/tasks", T.EMPLOYEE, { title: "Demo isolation task", progress: "IN_PROGRESS" });
  const notif = await call(DEMO, "POST", "/demo/notify", T.MANAGER);
  ok("a demo action is accepted", notif.s === 200, notif);
  await sleep(1500);
  const after = await fp(live), afterDemo = await fp(dem);
  ok("the LIVE database changed in no table (users, audit, notifications, sessions, tasks, leave, logins, files)", TABLES.every((t) => before[t] === after[t]), TABLES.filter((t) => before[t] !== after[t]).map((t) => [t, before[t], after[t]]));
  ok("the DEMO database did change", afterDemo.notifications > beforeDemo.notifications || afterDemo.audit_logs > beforeDemo.audit_logs, { beforeDemo, afterDemo });
  ok("the audit rows of demo actions are in the DEMO database", (await dem.query(`select count(*)::int n from audit_logs where path like '%/demo/notify%' or path like '%/tracker/clock-in%'`)).rows[0].n >= 1);
  ok("no audit row of a demo action is in the live database", (await live.query(`select count(*)::int n from audit_logs where path like '%/demo-app/%' or path like '%/demo/notify%'`)).rows[0].n === 0);

  console.log("\n## 5. real ids cannot be reached from the demo");
  const patch = await call(DEMO, "PATCH", `/admin/users/${liveId}`, T.ADMIN, { designation: "Hacked" });
  ok("editing a REAL person's id through the demo answers not found", patch.s === 404 || patch.s === 400, patch);
  ok("the real person was not changed", (await live.query(`select designation from users where id=$1`, [liveId])).rows[0].designation !== "Hacked");
  ok("a real id as a target in the demo finds nobody", [(await call(DEMO, "GET", `/personal-details/${liveId}`, T.ADMIN)).s, (await call(DEMO, "GET", `/photos/${liveId}`, T.ADMIN)).s].every((s) => s === 404 || s === 403 || s === 400));

  console.log("\n## 6. live-side access to demo data");
  ok("the demo people do not exist in the live database", (await live.query(`select count(*)::int n from users where "employeeCode" like 'DEMO-%'`)).rows[0].n === 0);
  const demoEmpId = (await dem.query(`select id from users where "employeeCode"='DEMO-EMP'`)).rows[0].id;
  ok("a live Admin asking for a demo person's id finds nothing (404)", (await call(LIVE, "GET", `/personal-details/${demoEmpId}`, liveTok)).s === 404);

  console.log("\n## 7. live updates are separate");
  const got = { demo: 0, live: 0 };
  const sd = io(SOCK, { auth: { token: T.EMPLOYEE }, transports: ["websocket"] }), sl = io(SOCK, { auth: { token: liveTok }, transports: ["websocket"] });
  sd.on("notifications:changed", () => got.demo++); sl.on("notifications:changed", () => got.live++);
  await sleep(1800);
  ok("a demo token opens a live-updates connection", sd.connected);
  ok("a live token still opens one", sl.connected);
  await call(DEMO, "POST", "/demo/notify", T.EMPLOYEE); await sleep(1500);
  ok("the demo person hears the demo alert, the live person hears nothing", got.demo >= 1 && got.live === 0, got);
  sd.close(); sl.close();
  const forged = io(SOCK, { auth: { token: "garbage" }, transports: ["websocket"], reconnection: false }); await sleep(1200);
  ok("a junk token is refused by live updates", !forged.connected); forged.close();

  console.log("\n## 7b. the database itself keeps the demo out of the live tables (only when the demo lives inside the live database)");
  const sameDb = new URL(process.env.TEST_DATABASE_URL).pathname === new URL(process.env.DEMO_TEST_DB).pathname;
  if (sameDb) {
    const denied = async (sql) => { try { await dem.query(sql); return false; } catch (e) { return /permission denied/i.test(e.message); } };
    ok("the demo login cannot read the LIVE users table (permission denied by the database)", await denied("select count(*) from public.users"));
    ok("nor the live audit log, tasks, sessions or leave", (await Promise.all(["public.audit_logs", "public.daily_tasks", "public.work_sessions", "public.leave_requests"].map((t) => denied(`select count(*) from ${t}`)))).every(Boolean));
    ok("nor change or delete them", (await denied(`update public.users set "firstName" = "firstName" where false`)) && (await denied("delete from public.audit_logs where false")));
    ok("its default area is the demo schema", (await dem.query("select current_schema() s")).rows[0].s === "demo");
  } else console.log("(skipped: the demo is in a separate database)");

  console.log("\n## 8. reset");
  const rs = await call(DEMO, "POST", "/demo/reset", T.EMPLOYEE);
  ok("reset works in the demo", rs.s === 200, rs);
  await sleep(500);
  const afterReset = await fp(live);
  ok("the LIVE database is still unchanged after a demo reset", TABLES.every((t) => before[t] === afterReset[t]), TABLES.filter((t) => before[t] !== afterReset[t]));
  ok("the demo task made earlier is gone after the reset", (await dem.query(`select count(*)::int n from daily_tasks where title='Demo isolation task'`)).rows[0].n === 0);
  ok("the signed-in demo token still works after the reset (same fixed demo ids)", (await call(DEMO, "GET", "/auth/me", T.EMPLOYEE)).s === 200);

  await live.query(`delete from users where id=$1`, [liveId]); await live.end(); await dem.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
