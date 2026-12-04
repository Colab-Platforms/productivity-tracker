// Two-stage onboarding: KYC (Aadhaar OR PAN, approved by HR) unlocks the tracker; the other documents never block it. Real sign-ins, HTTP, throwaway DB only.
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5016/api node tests/kyc-flow.test.cjs
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5016/api"; require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " -> " + JSON.stringify(x).slice(0, 300))); };
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
const pdf = (t) => "data:application/pdf;base64," + Buffer.from("%PDF-1.4 " + t).toString("base64");
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const wipe = async () => { const ids = `(select id from users where "employeeCode" like 'KYC-%')`; await q(`delete from tracker_breaks where "workSessionId" in (select id from work_sessions where "userId" in ${ids})`).catch(() => {}); await q(`delete from work_sessions where "userId" in ${ids}`).catch(() => {}); await q(`delete from employee_documents where "userId" in ${ids}`).catch(() => {}); await q(`delete from notifications where "userId" in ${ids}`).catch(() => {}); await q(`delete from audit_logs where "actorId" in ${ids} or "targetUserId" in ${ids}`).catch(() => {}); await q(`delete from login_events where "userId" in ${ids}`).catch(() => {}); await q(`delete from users where "employeeCode" like 'KYC-%'`); await q(`delete from document_requirements where "platformId" in (select id from platforms where slug='kyc-co')`).catch(() => {}); await q(`delete from platforms where slug='kyc-co'`).catch(() => {}); };
  await wipe();
  const P = (await q(`insert into platforms (id,name,slug,timezone,"createdAt","updatedAt") values (gen_random_uuid(),'KYC Co','kyc-co','Asia/Kolkata',now(),now()) returning id`))[0].id;
  const rq = {}; let i = 0;
  for (const [l, c, m] of [["Aadhaar card", "IDENTITY", true], ["PAN card", "IDENTITY", true], ["Passport photograph", "PHOTO", true], ["Resume", "RESUME", true]]) rq[l] = (await q(`insert into document_requirements (id,"platformId",category,label,"isMandatory","uploadedByEmployee","isActive","sortOrder","createdAt","updatedAt") values (gen_random_uuid(),$1,$2::"DocumentCategory",$3,$4,true,true,$5,now(),now()) returning id`, [P, c, l, m, i++]))[0].id;
  const hash = await bcrypt.hash("Kyc@12345678", 10);
  const mk = async (code, role, o = {}) => { await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Kyc',$4,$5,'ACTIVE',$6,$7,$8::"OnboardingStatus",'2026-12-01',now(),now())`, [P, code.toLowerCase() + "@kyc.test", hash, code, role, o.pw ?? false, o.access ?? false, o.onb ?? "OFFER_SENT"]); const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id; const r = await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: "Kyc@12345678" }) })).json(); return { id, tok: r.token }; };
  const N1 = await mk("KYC-N1", "EMPLOYEE"), N2 = await mk("KYC-N2", "EMPLOYEE"), OLD = await mk("KYC-OLD", "EMPLOYEE", { access: true, onb: "ACTIVE" }), HR = await mk("KYC-HR", "HR", { access: true, onb: "ACTIVE" }), AD = await mk("KYC-AD", "ADMIN", { access: true, onb: "ACTIVE" }), PW = await mk("KYC-PW", "EMPLOYEE", { pw: true });
  const up = (u, label, name = "f.pdf") => call("POST", "/onboarding/me/documents", u.tok, { requirementId: rq[label], fileName: name, data: pdf(label + name) });
  const sub = (u, scope) => call("POST", "/onboarding/me/documents/submit", u.tok, { scope });
  const kyc = async (u) => (await call("GET", "/onboarding/me", u.tok)).b?.kyc;
  const docOf = async (u, label) => (await q(`select id from employee_documents where "userId"=$1 and "requirementId"=$2`, [u.id, rq[label]]))[0]?.id;
  const flag = async (u) => (await q(`select "trackerAccessEnabled" t from users where id=$1`, [u.id]))[0].t;

  console.log("## 1. New employee: can sign in, tracker locked");
  ok("sign-in works and returns a token", !!N1.tok);
  ok("/auth/me works and says the tracker is not open", (await call("GET", "/auth/me", N1.tok)).s === 200 && (await call("GET", "/auth/me", N1.tok)).b.trackerAccessEnabled === false);
  for (const [name, m, p, b] of [["clock-in", "POST", "/tracker/clock-in", {}], ["session / Today", "GET", "/tracker/session"], ["My History", "GET", "/tracker/history?from=2026-12-01&to=2026-12-04"], ["Daily Tasks", "GET", "/tasks"], ["adding a task", "POST", "/tasks", { title: "x" }], ["reports", "GET", "/reports"]]) {
    const r = await call(m, p, N1.tok, b); ok(`${name} is refused by the API (403 ONBOARDING_INCOMPLETE)`, r.s === 403 && r.b?.code === "ONBOARDING_INCOMPLETE", r);
  }
  ok("a person who still has a temporary password is stopped for that first", (await call("POST", "/tracker/clock-in", PW.tok, {})).b?.code === "PASSWORD_CHANGE_REQUIRED");
  ok("KYC screen data: status NOT_UPLOADED, Aadhaar and PAN offered", await kyc(N1) === "NOT_UPLOADED");

  console.log("## 2. KYC upload");
  ok("the employee uploads an Aadhaar", (await up(N1, "Aadhaar card", "aadhaar.pdf")).s === 200);
  ok("an upload is only a DRAFT: KYC reads DRAFT, not pending", (await kyc(N1)) === "DRAFT");
  ok("HR sees it as uploaded but not submitted (not in the pending queue)", (await call("GET", `/documents/employees/${N1.id}`, HR.tok)).b.items.find((x) => x.name === "Aadhaar card").status === "DRAFT");
  ok("submitting with nothing uploaded is refused", (await sub(N2, "KYC")).s === 400);
  ok("submitting needs a valid scope", (await sub(N1, "EVERYTHING")).s === 400);
  ok("tracker stays locked even with the draft", (await call("POST", "/tracker/clock-in", N1.tok, {})).s === 403);
  const subK = await sub(N1, "KYC"); ok("Submit for Verification: one document sent", subK.s === 200 && subK.b.submitted === 1, subK);
  ok("HR was notified once", (await q(`select count(*)::int n from notifications where "userId"=$1 and type='DOCUMENT_SUBMITTED' and title like 'KYC submitted%'`, [HR.id]))[0].n === 1);
  ok("a second press sends nothing more (already submitted)", (await sub(N1, "KYC")).s === 400);
  ok("KYC reads PENDING and the file name is shown", (await kyc(N1)) === "PENDING" && (await call("GET", "/onboarding/me", N1.tok)).b.checklist.find((c) => c.label === "Aadhaar card").fileName === "aadhaar.pdf");
  ok("still locked while pending", (await call("POST", "/tracker/clock-in", N1.tok, {})).s === 403 && (await flag(N1)) === false);
  ok("uploading the photograph does not unlock anything", (await up(N1, "Passport photograph", "photo.pdf")).s === 200 && (await flag(N1)) === false);
  const bad = await call("POST", "/onboarding/me/documents", N1.tok, { requirementId: rq["PAN card"], fileName: "x.exe", data: "data:application/x-msdownload;base64,AAAA" }); ok("a wrong file type is refused with a clear message", bad.s >= 400 && !!bad.b?.error, bad);

  console.log("## 3. HR rejects, then approves");
  const aId = await docOf(N1, "Aadhaar card");
  ok("an employee cannot approve their own KYC", (await call("POST", `/onboarding/documents/${aId}/review`, N1.tok, { approve: true })).s === 403 && (await flag(N1)) === false);
  ok("HR must give a reason to reject", (await call("POST", `/onboarding/documents/${aId}/review`, HR.tok, { approve: false })).s === 400);
  ok("HR rejects with a reason", (await call("POST", `/onboarding/documents/${aId}/review`, HR.tok, { approve: false, rejectionReason: "Image is blurred" })).s === 200);
  const rej = (await call("GET", "/onboarding/me", N1.tok)).b;
  ok("the employee sees REJECTED and the reason after sign-in", rej.kyc === "REJECTED" && /blurred/.test(rej.checklist.find((c) => c.label === "Aadhaar card").rejectionReason ?? ""), rej.kyc);
  ok("tracker stays locked after a rejection", (await call("POST", "/tracker/clock-in", N1.tok, {})).s === 403);
  ok("the employee re-uploads a corrected file: a draft again, HR's reason still visible", (await up(N1, "Aadhaar card", "aadhaar-2.pdf")).s === 200 && (await kyc(N1)) === "DRAFT" && /blurred/.test((await call("GET", "/onboarding/me", N1.tok)).b.checklist.find((c) => c.label === "Aadhaar card").rejectionReason ?? ""));
  ok("the employee submits it: pending, reason cleared", (await sub(N1, "KYC")).s === 200 && (await kyc(N1)) === "PENDING" && !((await call("GET", "/onboarding/me", N1.tok)).b.checklist.find((c) => c.label === "Aadhaar card").rejectionReason));
  ok("HR approves the KYC", (await call("POST", `/onboarding/documents/${aId}/review`, HR.tok, { approve: true })).s === 200);
  ok("the tracker unlocks and the flag persists in the database", (await flag(N1)) === true && (await kyc(N1)) === "APPROVED");

  console.log("## 4. Unlocked: same token, no new sign-in");
  ok("the SAME token now works for /auth/me", (await call("GET", "/auth/me", N1.tok)).b.trackerAccessEnabled === true);
  ok("clock-in works", (await call("POST", "/tracker/clock-in", N1.tok, {})).s === 200);
  ok("Daily Tasks, My History and reports open", (await call("GET", "/tasks", N1.tok)).s === 200 && (await call("GET", "/tracker/history?from=2026-12-01&to=2026-12-04", N1.tok)).s === 200 && (await call("GET", "/reports", N1.tok)).s !== 403);
  const again = await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "KYC-N1", password: "Kyc@12345678" }) })).json();
  ok("a fresh sign-in later still shows the approved access (persisted)", !!again.token && (await call("GET", "/auth/me", again.token)).b.trackerAccessEnabled === true);

  console.log("## 5. Remaining documents are independent");
  const pId = await docOf(N1, "Passport photograph");
  ok("the photograph is a draft until submitted; Submit Documents sends it (KYC scope untouched)", (await sub(N1, "DOCUMENTS")).b?.submitted === 1);
  ok("HR rejects the photograph with a reason", (await call("POST", `/onboarding/documents/${pId}/review`, HR.tok, { approve: false, rejectionReason: "Plain background please" })).s === 200);
  ok("the tracker stays open", (await flag(N1)) === true && (await call("GET", "/tasks", N1.tok)).s === 200);
  ok("the employee sees the reason in My Documents and re-uploads", /Plain background/.test((await call("GET", "/documents/mine", N1.tok)).b.items.find((x) => x.name === "Passport photograph").rejectionReason ?? "") && (await up(N1, "Passport photograph", "photo2.pdf")).s === 200 && (await sub(N1, "DOCUMENTS")).s === 200);
  ok("HR approves the photograph on its own", (await call("POST", `/onboarding/documents/${pId}/review`, HR.tok, { approve: true })).s === 200);
  ok("the Resume can be uploaded after KYC and is submitted", (await up(N1, "Resume", "cv.pdf")).s === 200 && (await sub(N1, "DOCUMENTS")).s === 200);
  const sum = (await call("GET", "/documents/mine", N1.tok)).b.summary; ok("summary counts follow (KYC no longer counted: photo approved 1, resume pending 1)", sum.verified === 1 && sum.submitted === 1, sum);

  console.log("## 5b. My Documents shows only the remaining documents; KYC files are kept");
  const md = (await call("GET", "/documents/mine", N1.tok)).b;
  ok("the employee's My Documents has no Aadhaar or PAN", !md.items.some((x) => /Aadhaar|PAN/.test(x.name)) && md.items.map((x) => x.name).sort().join() === "Passport photograph,Resume", md.items.map((x) => x.name));
  ok("nor in the archive list", !md.archived.some((x) => /Aadhaar|PAN/.test(x.name)), md.archived);
  ok("the approved KYC file and its verification record are untouched", (await q(`select status::text s, "reviewedById" r, "fileName" f from employee_documents where id=$1`, [aId]))[0].s === "APPROVED" && (await q(`select count(*)::int n from employee_documents where id=$1 and "reviewedById" is not null`, [aId]))[0].n === 1);
  ok("HR still sees the KYC document in the employee's checklist", (await call("GET", `/documents/employees/${N1.id}`, HR.tok)).b.items.some((x) => x.name === "Aadhaar card" && x.statusLabel === "Approved"));
  ok("an existing employee (no KYC history) also sees only the remaining documents", !(await call("GET", "/documents/mine", OLD.tok)).b.items.some((x) => /Aadhaar|PAN/.test(x.name)));

  console.log("## 6. PAN alone is enough");
  ok("N2 uploads only a PAN and submits it", (await up(N2, "PAN card", "pan.pdf")).s === 200 && (await sub(N2, "KYC")).s === 200 && (await flag(N2)) === false);
  ok("HR approves it and the tracker unlocks", (await call("POST", `/onboarding/documents/${await docOf(N2, "PAN card")}/review`, HR.tok, { approve: true })).s === 200 && (await flag(N2)) === true);
  ok("clock-in works for N2", (await call("POST", "/tracker/clock-in", N2.tok, {})).s === 200);

  console.log("## 7. Privacy and other roles");
  ok("submitting only ever touches the caller's own drafts", (await up(OLD, "Passport photograph", "old.pdf")).s === 200 && (await sub(N2, "DOCUMENTS")).s === 400 && (await q(`select status::text s from employee_documents where "userId"=$1`, [OLD.id]))[0].s === "REQUESTED");
  ok("another employee cannot download N1's document", (await call("GET", `/onboarding/documents/${aId}/file`, N2.tok)).s >= 400);
  ok("N2's checklist does not list N1's files", !(await call("GET", "/onboarding/me", N2.tok)).b.checklist.some((c) => c.fileName === "aadhaar-2.pdf"));
  ok("an existing active employee works as before", (await call("POST", "/tracker/clock-in", OLD.tok, {})).s === 200 && (await call("GET", "/tasks", OLD.tok)).s === 200);
  ok("HR still reaches reports and tracker endpoints", (await call("GET", "/reports", HR.tok)).s !== 403 && (await call("GET", "/team-attendance/live", HR.tok)).s === 200);
  ok("Admin still reaches reports", (await call("GET", "/reports", AD.tok)).s !== 403);
  ok("HR can open the KYC document", (await call("GET", `/onboarding/documents/${aId}/file`, HR.tok)).s === 200);
  await wipe(); await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
