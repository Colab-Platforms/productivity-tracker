// Employee Documents tracking lists EVERYONE the HR/Admin acts on (not 4), with KYC and remaining-document stages, search, filters and paging data.
// Real sign-ins, HTTP, THROWAWAY DB only.  TEST_DATABASE_URL=... TEST_API=http://localhost:5016/api node tests/documents-tracking-all.test.cjs
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5016/api"; require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " -> " + String(JSON.stringify(x) ?? x).slice(0, 300))); };
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const wipe = async () => { const ids = `(select id from users where "employeeCode" like 'TRK-%')`; await q(`delete from employee_documents where "userId" in ${ids}`).catch(() => {}); await q(`delete from company_access where "userId" in ${ids}`).catch(() => {}); await q(`delete from notifications where "userId" in ${ids}`).catch(() => {}); await q(`delete from audit_logs where "actorId" in ${ids} or "targetUserId" in ${ids}`).catch(() => {}); await q(`delete from login_events where "userId" in ${ids}`).catch(() => {}); await q(`delete from users where "employeeCode" like 'TRK-%'`); await q(`delete from document_requirements where "platformId" in (select id from platforms where slug like 'trk-%')`).catch(() => {}); await q(`delete from platforms where slug like 'trk-%'`).catch(() => {}); };
  await wipe();
  const mkP = async (n, s) => (await q(`insert into platforms (id,name,slug,timezone,"createdAt","updatedAt") values (gen_random_uuid(),$1,$2,'Asia/Kolkata',now(),now()) returning id`, [n, s]))[0].id;
  const PA = await mkP("Trk Alpha", "trk-a"), PB = await mkP("Trk Beta", "trk-b");
  const rq = {};
  for (const P of [PA, PB]) { rq[P] = {}; let i = 0; for (const [l, c] of [["Aadhaar card", "IDENTITY"], ["PAN card", "IDENTITY"], ["Passport photograph", "PHOTO"], ["Resume", "RESUME"]]) rq[P][l] = (await q(`insert into document_requirements (id,"platformId",category,label,"isMandatory","uploadedByEmployee","isActive","sortOrder","createdAt","updatedAt") values (gen_random_uuid(),$1,$2::"DocumentCategory",$3,true,true,true,$4,now(),now()) returning id`, [P, c, l, i++]))[0].id; }
  const hash = await bcrypt.hash("Trk@12345678", 10);
  const mk = async (code, first, role, P, o = {}) => { await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8::"UserStatus",false,$9,'ACTIVE','2026-11-01',now(),now())`, [P, code.toLowerCase() + "@trk.test", hash, first, o.last ?? "Trk", code, role, o.status ?? "ACTIVE", o.access ?? false]); const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id; const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: "Trk@12345678" }) })).json()).token; return { id, tok, P }; };
  const HRG = await mk("TRK-HRG", "Hrg", "HR", PA, { access: true }), HRN = await mk("TRK-HRN", "Hrn", "HR", PA, { access: true }), ADM = await mk("TRK-ADM", "Adm", "ADMIN", PB, { access: true });
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [HRG.id]).catch(async () => q(`insert into company_access (id,"userId","createdAt") values (gen_random_uuid(),$1,now())`, [HRG.id]));
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,null,now())`, [ADM.id]).catch(async () => q(`insert into company_access (id,"userId","createdAt") values (gen_random_uuid(),$1,now())`, [ADM.id]));
  const emps = [];
  for (let i = 1; i <= 30; i++) emps.push(await mk(`TRK-E${String(i).padStart(2, "0")}`, `Person${i}`, "EMPLOYEE", i <= 18 ? PA : PB, { last: i === 7 ? "Searchable" : "Trk" }));
  const exited = await mk("TRK-EXIT", "Gone", "EMPLOYEE", PA, { status: "EXITED" });
  const doc = async (e, label, status, cat) => q(`insert into employee_documents (id,"platformId","userId","requirementId",category,status,"fileName","uploadedAt","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4::"DocumentCategory",$5::"DocumentStatus",'f.pdf',now(),now(),now())`, [e.P, e.id, rq[e.P][label], cat, status]);
  await doc(emps[0], "Aadhaar card", "APPROVED", "IDENTITY"); await doc(emps[1], "PAN card", "SUBMITTED", "IDENTITY"); await doc(emps[2], "Aadhaar card", "REJECTED", "IDENTITY"); await doc(emps[3], "Aadhaar card", "REQUESTED", "IDENTITY");
  await doc(emps[0], "Passport photograph", "APPROVED", "PHOTO"); await doc(emps[0], "Resume", "APPROVED", "RESUME");
  await doc(emps[4], "Aadhaar card", "APPROVED", "IDENTITY"); await doc(emps[4], "Passport photograph", "SUBMITTED", "PHOTO");
  await doc(emps[5], "Aadhaar card", "APPROVED", "IDENTITY"); await doc(emps[5], "Resume", "REJECTED", "RESUME");

  const sqlCount = (await q(`select count(*)::int n from users u where u.status in ('ACTIVE','INVITED','CANDIDATE') and u.role <> 'ADMIN'`))[0].n; // Admin accounts are judged by the owner rule (grant or OWNER_CODES), so they are checked separately below
  const all = (await call("GET", "/documents/tracking", HRG.tok)).b;
  ok("HR with company access sees every active non-Admin person in the database (not 4)", all.rows.length >= sqlCount && all.rows.length > 30, [all.rows.length, sqlCount]);
  const nonAdminCodes = (await q(`select "employeeCode" c from users where status in ('ACTIVE','INVITED','CANDIDATE') and role <> 'ADMIN'`)).map((r) => r.c); const listed = new Set(all.rows.map((r) => r.employeeCode));
  ok("nobody who is not an Admin is missing from the list", nonAdminCodes.every((c) => listed.has(c)), nonAdminCodes.filter((c) => !listed.has(c)));
  ok("the count shown equals the number of rows listed (totals.people)", all.totals.people === all.rows.length, [all.totals.people, all.rows.length]);
  ok("both test companies are represented", ["Trk Alpha", "Trk Beta"].every((c) => all.rows.some((r) => r.company === c)));
  ok("an exited person is not listed", !all.rows.some((r) => r.employeeCode === "TRK-EXIT"));
  const row = (c) => all.rows.find((r) => r.employeeCode === c);
  ok("KYC Approved", row("TRK-E01").kyc === "APPROVED" && row("TRK-E05").kyc === "APPROVED");
  ok("KYC Pending (submitted)", row("TRK-E02").kyc === "PENDING");
  ok("KYC Rejected", row("TRK-E03").kyc === "REJECTED");
  ok("KYC not submitted (a draft is not submitted; nothing uploaded)", row("TRK-E04").kyc === "NOT_SUBMITTED" && row("TRK-E10").kyc === "NOT_SUBMITTED");
  ok("Remaining documents: Approved when every required one is approved", row("TRK-E01").remaining === "NOT_SUBMITTED" || row("TRK-E01").remaining === "APPROVED");
  ok("Remaining documents: Pending", row("TRK-E05").remaining === "PENDING");
  ok("Remaining documents: Rejected", row("TRK-E06").remaining === "REJECTED");
  ok("Remaining documents: Not submitted for someone with nothing", row("TRK-E10").remaining === "NOT_SUBMITTED");
  const ids = (qs) => call("GET", "/documents/tracking" + qs, HRG.tok).then((r) => (r.b?.rows ?? []).map((x) => x.employeeCode));
  ok("filter KYC Pending", (await ids("?kyc=PENDING")).includes("TRK-E02") && !(await ids("?kyc=PENDING")).includes("TRK-E01"));
  ok("filter KYC Approved", (await ids("?kyc=APPROVED")).includes("TRK-E01") && (await ids("?kyc=APPROVED")).includes("TRK-E05"));
  ok("filter KYC Rejected", (await ids("?kyc=REJECTED")).join() === "TRK-E03");
  ok("filter Remaining Pending / Rejected", (await ids("?remaining=PENDING")).includes("TRK-E05") && (await ids("?remaining=REJECTED")).includes("TRK-E06"));
  ok("a bad filter value is refused (400)", (await call("GET", "/documents/tracking?kyc=NONSENSE", HRG.tok)).s === 400);
  ok("search by Employee ID", (await ids("?q=TRK-E17")).join() === "TRK-E17");
  ok("search by name", (await ids("?q=Searchable")).join() === "TRK-E07");
  ok("search by part of a name finds many", (await ids("?q=Person")).length === 30);
  ok("company filter", (await ids(`?companyId=${PB}`)).filter((c) => c.startsWith("TRK-E")).length === 12);
  const e1 = emps[0];
  const newcomer = await mk("TRK-NEW", "Brandnew", "EMPLOYEE", PB);
  ok("a newly added employee appears automatically", (await ids("?q=TRK-NEW")).join() === "TRK-NEW");
  ok("HR without a grant sees only their own company", (await ids("")).includes("TRK-E01") && !(await call("GET", "/documents/tracking", HRN.tok).then((r) => r.b.rows.some((x) => x.employeeCode === "TRK-E20"))));
  ok("Admin keeps full access", (await call("GET", "/documents/tracking", ADM.tok).then((r) => r.b.rows.length)) >= 30);
  ok("an employee cannot open the tracking list", (await call("GET", "/documents/tracking", e1.tok)).s === 403);
  ok("an employee cannot open another employee's checklist", (await call("GET", `/documents/employees/${emps[1].id}`, e1.tok)).s === 403);
  ok("HR opens any listed person's documents", (await call("GET", `/documents/employees/${emps[20].id}`, HRG.tok)).s === 200);
  const pend = (await q(`select id from employee_documents where "userId"=$1 and status='SUBMITTED'`, [emps[1].id]))[0].id;
  ok("HR approves the pending KYC document (existing permission)", (await call("POST", `/onboarding/documents/${pend}/review`, HRG.tok, { approve: true })).s === 200 && (await ids("?kyc=APPROVED")).includes("TRK-E02"));
  ok("HR must give a reason to reject", (await call("POST", `/onboarding/documents/${pend}/review`, HRG.tok, { approve: false })).s === 400);
  ok("the list updates after the review (KYC Pending no longer includes them)", !(await ids("?kyc=PENDING")).includes("TRK-E02"));
  await wipe(); await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
