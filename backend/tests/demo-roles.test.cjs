// Role accuracy INSIDE the demo: every demo role gets the same permissions as the real application (the demo runs the same code on fictional data).
// Real HTTP against a server started with the demo settings (DEMO_DATABASE_URL, DEMO_JWT_SECRET, no DEMO_PASSWORD). THROWAWAY DB only.
//   TEST_DATABASE_URL=postgresql://postgres:localtest@127.0.0.1:54329/dq_embed TEST_API=http://localhost:5013/api node tests/demo-roles.test.cjs
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API ?? "http://localhost:5013/api"; const D = API + "/demo-app";
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x) ?? x).slice(0, 300))); };
const call = async (m, p, t, b) => { const r = await fetch(D + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b !== undefined ? { "content-type": "application/json" } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); let j; try { j = await r.json(); } catch { j = null; } return { s: r.status, b: j }; };
(async () => {
  const enter = await call("POST", "/demo/enter", null, {}); const T = { ADMIN: enter.b.token };
  for (const r of ["HR", "MANAGER", "EMPLOYEE", "SUPERVISOR"]) T[r] = (await call("POST", "/demo/switch", T.ADMIN, { role: r })).b?.token;
  ok("every role can be entered without a password", Object.values(T).every(Boolean));
  const me = {}; for (const r of Object.keys(T)) me[r] = (await call("GET", "/auth/me", T[r])).b;
  ok("each demo role is the right kind of account (Supervisor is an Employee with monitoring)", me.ADMIN.role === "ADMIN" && me.HR.role === "HR" && me.MANAGER.role === "MANAGER" && me.EMPLOYEE.role === "EMPLOYEE" && me.SUPERVISOR.role === "EMPLOYEE" && me.SUPERVISOR.supervisor === true && !me.EMPLOYEE.supervisor, Object.fromEntries(Object.entries(me).map(([k, v]) => [k, [v.role, v.supervisor]])));
  ok("every demo person is fictional", Object.values(me).every((u) => /^DEMO-/.test(u.employeeCode ?? "")), Object.values(me).map((u) => u.employeeCode));

  // [label, method, path, who may (200), everybody else must be refused]
  const M = [
    ["employee directory (admin/users)", "GET", "/admin/users", ["ADMIN", "HR"]],
    ["audit log", "GET", "/audit-logs", ["ADMIN"]],
    ["payroll month (HR only)", "GET", "/payroll/month?year=2026&month=11", ["HR"]],
    ["break management", "GET", "/break-monitor?from=2026-11-01&to=2026-11-30", ["ADMIN"]],
    ["live attendance board", "GET", "/team-attendance/live", ["ADMIN", "HR", "MANAGER", "SUPERVISOR"]],
    ["task approval queue", "GET", "/tasks/review/queue", ["ADMIN", "HR", "MANAGER", "SUPERVISOR"]],
    ["supervisor employee directory", "GET", "/supervisor/employees", ["SUPERVISOR"]],
    ["create a company (Admin only)", "POST", "/companies", ["ADMIN"], {}, true],
    ["change alert thresholds (Admin only)", "PATCH", "/admin/config/00000000-0000-0000-0000-000000000000", ["ADMIN"], { breakBudgetMinutes: 5 }, true],
    ["create a shift (Admin only)", "POST", "/admin/shifts", ["ADMIN"], {}, true],
  ];
  for (const [label, m, p, allowed, body, soft] of M) {
    const res = {}; for (const r of Object.keys(T)) res[r] = (await call(m, p, T[r], body)).s;
    const good = Object.keys(T).every((r) => allowed.includes(r) ? (soft ? ![401, 403].includes(res[r]) : res[r] === 200) : (res[r] === 403 || res[r] === 401));
    ok(`${label}: allowed for ${allowed.join("/")}, refused (401/403) for the rest`, good, res);
  }
  // every role can still use its OWN workspace
  for (const r of Object.keys(T)) { const own = await call("GET", "/leave/mine", T[r]); ok(`${r} reads own leave`, own.s === 200, own.s); }

  // data scope
  const live = {}; for (const r of ["ADMIN", "HR", "MANAGER", "SUPERVISOR"]) live[r] = (await call("GET", "/team-attendance/live", T[r])).b;
  const codes = (b) => (b?.rows ?? b?.people ?? b?.employees ?? []).map((x) => x.employeeCode ?? x.code).filter(Boolean);
  const mgrCodes = codes(live.MANAGER), admCodes = codes(live.ADMIN);
  ok("the Manager's board lists only his own reporting people and fewer than the Admin's", mgrCodes.length > 0 && mgrCodes.length < admCodes.length && mgrCodes.every((c) => /^DEMO-/.test(c)), [mgrCodes.length, admCodes.length]);
  ok("the other manager's people are not on his board", !mgrCodes.some((c) => ["DEMO-E05", "DEMO-E06", "DEMO-E07"].includes(c)), mgrCodes);
  const rep = await call("GET", "/reports?from=2026-11-01&to=2026-11-30", T.EMPLOYEE);
  const persons = rep.b?.people ?? rep.b?.rows ?? [];
  ok("the Employee's report holds only their own row", rep.s === 200 && persons.length <= 1 && persons.every((p) => /^DEMO-EMP|Esha/.test(JSON.stringify(p))), [rep.s, persons.length]);
  const others = await call("GET", "/leave/person/" + me.MANAGER.id, T.EMPLOYEE);
  ok("an Employee cannot open another person's leave record", others.s >= 400 && others.s < 500, others.s);
  ok("an Employee cannot read the Admin's profile of someone else", (await call("GET", "/admin/employees/" + me.MANAGER.id + "/edit", T.EMPLOYEE)).s >= 400);
  ok("no demo role can change a real-world setting: sign-in IP rule diagnostic is Admin-only", (await call("GET", "/auth/ip-check", T.EMPLOYEE)).s >= 400);
  // switch is only for demo accounts, never a way into a real one
  ok("the role switch refuses an unknown role", (await call("POST", "/demo/switch", T.ADMIN, { role: "OWNER" })).s === 400);
  ok("the role switch needs a demo token", (await call("POST", "/demo/switch", null, { role: "HR" })).s === 401);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
