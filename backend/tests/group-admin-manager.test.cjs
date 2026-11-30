// An Admin with company-wide access can be the reporting manager of people in ANY company; a regular Admin or Manager keeps today's rules.
// Real HTTP against the throwaway backend (5012) and DB. Synthetic people in their own throwaway companies.
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/group-admin-manager.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs");
const API = process.env.TEST_API || "http://localhost:5012/api";
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, b: j }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 500))); };
const PW = "Gam@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const wipe = async () => {
    const cos = `(select id from platforms where slug in ('gam-a','gam-b','gam-c'))`;
    await q(`delete from company_access where "userId" in (select id from users where "platformId" in ${cos})`).catch(() => {});
    await q(`delete from teams where "platformId" in ${cos}`).catch(() => {});
    await q(`update audit_logs set "actorId"=null where "actorId" in (select id from users where "platformId" in ${cos})`).catch(() => {});
    await q(`delete from login_events where "employeeCode" like 'GAM-%'`).catch(() => {});
    await q(`update users set "reportsToId"=null where "platformId" in ${cos}`).catch(() => {});
    await q(`delete from users where "platformId" in ${cos}`).catch((e) => console.log("wipe:", e.message.slice(0, 80)));
    await q(`delete from platforms where slug in ('gam-a','gam-b','gam-c')`).catch(() => {});
  };
  await wipe();
  const co = async (slug, name) => (await q(`insert into platforms (id,name,slug,"employeeCodePrefix","updatedAt") values (gen_random_uuid(),$1,$2,$3,now()) returning id`, [name, slug, slug.slice(-1).toUpperCase() + "AM"]))[0].id;
  const A = await co("gam-a", "Gam Esports"), B = await co("gam-b", "Gam Platforms"), C = await co("gam-c", "Gam Wellness");
  const hash = await bcrypt.hash(PW, 10);
  const mk = async (plat, code, first, last, role, boss = null) => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',false,$8,now(),now()) returning id`, [plat, code.toLowerCase() + "@gam.test", hash, first, last, code, role, boss]))[0].id;
  const G = await mk(B, "GAM-G", "Jayesh", "Ahire", "ADMIN");           // company-wide Admin, sits in Gam Platforms
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [G]);
  const AD = await mk(A, "GAM-AD", "Ada", "Admin", "ADMIN");             // second company-wide Admin (does the editing)
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [AD]);
  const N = await mk(B, "GAM-N", "Neil", "Plain", "ADMIN");              // a REGULAR Admin (no company-wide access), other company
  const M = await mk(A, "GAM-M", "Mona", "Boss", "MANAGER");
  const M2 = await mk(C, "GAM-M2", "Mike", "Other", "MANAGER");
  const HR = await mk(A, "GAM-HR", "Hana", "Hr", "HR");
  const E1 = await mk(A, "GAM-E1", "Eve", "One", "EMPLOYEE", M);         // Colab-Esports-like company
  const E2 = await mk(C, "GAM-E2", "Eli", "Two", "EMPLOYEE", M2);
  await q(`insert into teams (id,"platformId",name,"isActive","createdAt","updatedAt") values (gen_random_uuid(),$1,'GAM-TeamC',true,now(),now())`, [C]);
  const tok = async (c) => (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: c, password: PW }) })).json()).token;
  const T = { AD: await tok("GAM-AD"), HR: await tok("GAM-HR"), M: await tok("GAM-M") };

  console.log("## 1. the Edit Employee dropdown");
  const dd = (await call("GET", `/admin/employees/dropdowns?companyId=${A}`, T.AD)).b;
  const names = (dd.managers || []).map((m) => m.employeeCode);
  ok("Jayesh (company-wide Admin of another company) IS selectable for a person in Gam Esports", names.includes("GAM-G"), names);
  ok("...flagged as a company-wide Admin, with his company shown", (dd.managers || []).find((m) => m.employeeCode === "GAM-G")?.groupAdmin === true && (dd.managers || []).find((m) => m.employeeCode === "GAM-G")?.company === "Gam Platforms");
  ok("the company's own Manager and Admin are still there", names.includes("GAM-M") && names.includes("GAM-AD"));
  ok("a REGULAR Admin of another company is NOT offered", !names.includes("GAM-N"), names);
  ok("a Manager of another company is NOT offered", !names.includes("GAM-M2"), names);

  console.log("\n## 2. Edit Employee: assign Jayesh to an employee in Gam Esports and in Gam Wellness");
  const eqa = await call("PATCH", `/admin/users/${E1}`, T.AD, { reportsToId: G });
  ok("assign Jayesh to the Gam Esports employee: saved", eqa.s === 200, eqa);
  ok("stored correctly", (await q(`select "reportsToId" r from users where id=$1`, [E1]))[0].r === G);
  const eqc = await call("PATCH", `/admin/users/${E2}`, T.AD, { reportsToId: G });
  ok("assign Jayesh to the Gam Wellness employee: saved", eqc.s === 200, eqc);
  const lb = (await call("GET", "/admin/users", T.AD)).b; const list = Array.isArray(lb) ? lb : lb.users;
  const row = list.find((x) => x.employeeCode === "GAM-E1");
  ok("the people list shows his name for E1", row?.reportsTo?.name === "Jayesh Ahire", row?.reportsTo);
  ok("and flags Jayesh as a company-wide Admin", list.find((x) => x.employeeCode === "GAM-G")?.groupAdmin === true && list.find((x) => x.employeeCode === "GAM-N")?.groupAdmin === false);
  const prof = await call("GET", `/admin/employees/${E1}/edit`, T.AD);
  ok("the Edit drawer model carries the manager", JSON.stringify(prof.b).includes(G), Object.keys(prof.b || {}));
  const mine = await (async () => { const t = await tok("GAM-E1"); return (await call("GET", "/auth/me/profile", t)).b; })();
  ok("the employee's own profile shows Jayesh Ahire as the reporting manager", mine.reportsTo?.name === "Jayesh Ahire", mine.reportsTo);

  console.log("\n## 3. the other rules did not move");
  const reg = await call("PATCH", `/admin/users/${E1}`, T.AD, { reportsToId: N });
  ok("a REGULAR Admin is still refused as an employee's boss (Employee -> Manager)", reg.s === 400, reg);
  const mg = await call("PATCH", `/admin/users/${E1}`, T.AD, { reportsToId: M2 });
  ok("a Manager (even of another company, as before) is accepted", mg.s === 200, mg);
  await call("PATCH", `/admin/users/${E1}`, T.AD, { reportsToId: G });
  const hrTry = await call("PATCH", `/admin/users/${E1}`, T.HR, { reportsToId: M });
  ok("HR still cannot change a reporting line", hrTry.s === 403 || hrTry.s === 400, hrTry);
  ok("a Manager cannot change one either", [403, 404].includes((await call("PATCH", `/admin/users/${E1}`, T.M, { reportsToId: M })).s));
  await call("PATCH", `/admin/users/${E1}`, T.AD, { reportsToId: M });
  await q(`delete from company_access where "userId"=$1`, [G]);
  const lost = await call("PATCH", `/admin/users/${E1}`, T.AD, { reportsToId: G });
  ok("remove Jayesh's company-wide access and he is a plain Admin again: refused", lost.s === 400, lost);
  ok("and gone from the dropdown", !((await call("GET", `/admin/employees/dropdowns?companyId=${A}`, T.AD)).b.managers || []).some((m) => m.employeeCode === "GAM-G"));
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [G]);

  console.log("\n## 4. a new account can be created under Jayesh");
  const mkAcc = await call("POST", "/admin/users", T.AD, { platformId: C, firstName: "New", lastName: "Joiner", email: "new.joiner@gam.test", role: "EMPLOYEE", reportsToId: G, employeeCode: "GAM-NJ", password: "Joiner@12345" });
  ok("create an employee in Gam Wellness reporting to Jayesh", mkAcc.s === 200 || mkAcc.s === 201, mkAcc);
  ok("the account stored the manager", (await q(`select "reportsToId" r from users where "employeeCode"='GAM-NJ'`))[0]?.r === G);

  console.log("\n## 5. Update Employees: the manager column");
  const mapping = { employeeId: 0, reportsToName: 1, gender: 2 };
  const upd = async (cells, token = T.AD) => (await call("POST", "/admin/employees/update/preview", token, { rows: [{ rowNumber: 2, cells }], mapping, options: {} })).b.rows[0];
  await q(`update users set "reportsToId"=$1 where id=$2`, [M2, E2]);
  let r = await upd(["GAM-E2", "Jayesh Ahire", "Male"]);
  ok("full name finds the company-wide Admin and proposes him", r.issues.length === 0 && r.changes.some((c) => c.field === "reportsTo" && /Jayesh Ahire/.test(c.proposed)), r);
  r = await upd(["GAM-E2", "jayesh sir", "Male"]);
  ok('"jayesh sir" is read as Jayesh Ahire', r.issues.length === 0 && r.notes.some((n) => /read as Jayesh Ahire/.test(n)), r);
  r = (await call("POST", "/admin/employees/update/preview", T.AD, { rows: [{ rowNumber: 2, cells: ["GAM-E2", "GAM-G", "Male"] }], mapping: { employeeId: 0, reportsToId: 1, gender: 2 }, options: {} })).b.rows[0];
  ok("his employee ID works as well", r.issues.length === 0 && r.changes.some((c) => c.field === "reportsTo" && /Jayesh Ahire/.test(c.proposed)), r);
  r = await upd(["GAM-E2", "Chris sir", "Male"]);
  ok('"Chris sir" is NOT guessed: not found, and the message names the company-wide Admins', r.status === "INVALID" && r.issues.some((i) => i.code === "MANAGER_NOT_FOUND" && /Chris sir/.test(i.message) && /Jayesh Ahire/.test(i.message)), r.issues);
  ok("nobody was changed by a preview", (await q(`select "reportsToId" r from users where id=$1`, [E2]))[0].r === M2);
  r = await upd(["GAM-E1", "jayesh sir", "Male"], T.HR);
  ok("HR: the manager part is skipped with a note (Admin only), nothing is applied", !r.changes.some((c) => c.field === "reportsTo") && r.notes.some((n) => /Reporting manager was NOT changed/.test(n)), r);
  const cm = await call("POST", "/admin/employees/update/commit", T.AD, { rows: [{ rowNumber: 2, cells: ["GAM-E2", "jayesh sir", "Male"] }], mapping, options: {}, confirm: true, overwrite: { "2": ["reportsTo"] } });
  ok("commit as Admin applies it", cm.s === 200, cm);
  ok("saved: E2 now reports to Jayesh", (await q(`select "reportsToId" r from users where id=$1`, [E2]))[0].r === G);
  ok("the other company's Manager Mike is untouched", (await q(`select role::text r from users where id=$1`, [M2]))[0].r === "MANAGER");

  console.log("\n## 6. Employee Import (new people)");
  const imp = async (nameT, idT = "") => (await call("POST", "/admin/employees/preview", T.AD, {
    rows: [{ rowNumber: 2, cells: ["Gam Wellness", "Brand New", "GAM-BN", "brand.new@gam.test", "Associate", "GAM-TeamC", "Employee", nameT, idT] }],
    mapping: { company: 0, fullName: 1, employeeId: 2, email: 3, designation: 4, team: 5, role: 6, reportsToName: 7, reportsToId: 8 },
    options: {},
  })).b;
  let ip = await imp("Jayesh Ahire");
  let ir = ip.rows?.[0];
  ok("import: manager Jayesh Ahire (another company) resolves", ir && !ir.issues.some((i) => /MANAGER/.test(i.code)), ir && ir.issues);
  ip = await imp("jayesh sir"); ir = ip.rows?.[0];
  ok('import: "jayesh sir" resolves with a note', ir && !ir.issues.some((i) => /MANAGER/.test(i.code)) && (ir.notes || []).some((n) => /company-wide/.test(n)), ir && [ir.issues, ir.notes]);
  ip = await imp("", "GAM-G"); ir = ip.rows?.[0];
  ok("import: his employee ID resolves", ir && !ir.issues.some((i) => /MANAGER/.test(i.code)), ir && ir.issues);
  ip = await imp("Chris sir"); ir = ip.rows?.[0];
  ok("import: Chris sir is not found and the message lists the company-wide Admins", ir && ir.issues.some((i) => i.code === "MANAGER_NOT_FOUND" && /Jayesh Ahire/.test(i.message)), ir && ir.issues);
  ip = await imp("Neil Plain"); ir = ip.rows?.[0];
  ok("import: a regular Admin of another company is still not eligible", ir && ir.issues.some((i) => i.code === "MANAGER_NOT_FOUND"), ir && ir.issues);

  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
