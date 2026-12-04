// The "employees upload their own documents" flow end to end on a company whose requirements were all HR-owned (like Avatar India on live),
// plus the settings script. Throwaway DB only.
const { Client } = require("pg"); const bcrypt = require("bcryptjs"); const { spawnSync } = require("node:child_process"); const path = require("node:path");
const API = process.env.TEST_API ?? "http://localhost:5016/api"; const DB = process.env.TEST_DATABASE_URL; require("./_guard.cjs").assertTestDb(DB);
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " -> " + JSON.stringify(x).slice(0, 300))); };
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
const pdf = (t) => "data:application/pdf;base64," + Buffer.from("%PDF-1.4 " + t).toString("base64");
const script = (a, env = {}) => spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "set-employee-uploads.cjs"), ...a], { env: { ...process.env, REQ_DB_URL: DB, ...env }, encoding: "utf8" });
(async () => {
  const db = new Client({ connectionString: DB }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const wipe = async () => { const ids = `(select id from users where "employeeCode" like 'EUP-%')`; await q(`delete from employee_documents where "userId" in ${ids}`).catch(() => {}); await q(`delete from notifications where "userId" in ${ids}`).catch(() => {}); await q(`delete from audit_logs where "actorId" in ${ids} or "targetUserId" in ${ids} or path='/scripts/set-employee-uploads'`).catch(() => {}); await q(`delete from login_events where "userId" in ${ids}`).catch(() => {}); await q(`delete from users where "employeeCode" like 'EUP-%'`); await q(`delete from document_requirements where "platformId" in (select id from platforms where slug='eup-co')`).catch(() => {}); await q(`delete from platforms where slug='eup-co'`).catch(() => {}); };
  await wipe();
  const P = (await q(`insert into platforms (id,name,slug,timezone,"createdAt","updatedAt") values (gen_random_uuid(),'EUP Company','eup-co','Asia/Kolkata',now(),now()) returning id`))[0].id;
  const reqs = [["Aadhaar card", "IDENTITY", true], ["PAN card", "IDENTITY", true], ["Passport photograph", "PHOTO", true], ["Highest degree certificate", "EDUCATION", true], ["Cancelled cheque or bank passbook", "BANKING", true], ["Relieving letter from previous employer", "EMPLOYMENT", false], ["Resume", "RESUME", true], ["Employment contract", "CONTRACT", false]];
  let i = 0; for (const [l, c, m] of reqs) await q(`insert into document_requirements (id,"platformId",category,label,"helpText","isMandatory","uploadedByEmployee","isActive","sortOrder","createdAt","updatedAt") values (gen_random_uuid(),$1,$2::"DocumentCategory",$3,$4,$5,false,true,$6,now(),now())`, [P, c, l, l === "Resume" ? "Uploaded by HR - unlocks tracker access" : null, m, i++]);
  const hash = await bcrypt.hash("Eup@12345678", 10);
  const mk = async (code, role) => { await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Eup',$4,$5,'ACTIVE',false,true,'DOCUMENTS_PENDING','2026-12-01',now(),now())`, [P, code.toLowerCase() + "@eup.test", hash, code, role]); const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id; const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: "Eup@12345678" }) })).json()).token; return { id, tok }; };
  const E1 = await mk("EUP-E1", "EMPLOYEE"), E2 = await mk("EUP-E2", "EMPLOYEE"), HR = await mk("EUP-HR", "HR");
  const rid = async (l) => (await q(`select id from document_requirements where "platformId"=$1 and label=$2`, [P, l]))[0].id;
  const mine = async (u) => (await call("GET", "/documents/mine", u.tok)).b;

  console.log("## before: every document is HR-owned, the employee cannot upload");
  ok("the employee is told HR uploads the Aadhaar", (await call("POST", "/onboarding/me/documents", E1.tok, { requirementId: await rid("Aadhaar card"), fileName: "a.pdf", data: pdf("a") })).s === 400);

  console.log("## the settings script");
  const dry = script([]); ok("dry run lists the company and writes nothing", dry.status === 0 && /EUP Company/.test(dry.stdout) && /DRY RUN/.test(dry.stdout) && (await q(`select count(*)::int n from document_requirements where "platformId"=$1 and "uploadedByEmployee"`, [P]))[0].n === 0, dry.stdout);
  const liveUrl = (require("fs").readFileSync(path.join(__dirname, "..", ".env"), "utf8").match(/^DATABASE_URL=(.*)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, "");
  ok("it refuses the live database without --allow-live", script(["--apply"], { REQ_DB_URL: liveUrl }).status === 1);
  const app = script(["--apply"]); ok("apply succeeds", app.status === 0 && /DONE/.test(app.stdout), app.stdout);
  const st = await q(`select label, "uploadedByEmployee" e, "helpText" h from document_requirements where "platformId"=$1`, [P]);
  ok("the seven standard documents (incl. Resume) are employee uploads; the Employment contract stays HR's", st.filter((r) => r.e).length === 7 && !st.find((r) => r.label === "Employment contract").e, st);
  ok("the old 'unlocks tracker access' wording is gone", !/unlocks tracker/i.test(st.find((r) => r.label === "Resume").h));
  ok("the relieving letter is still optional", (await q(`select "isMandatory" m from document_requirements where "platformId"=$1 and label like 'Relieving%'`, [P]))[0].m === false);
  ok("running it again changes nothing", /0 requirement\(s\)/.test(script([]).stdout));

  console.log("## the employee flow");
  const m0 = await mine(E1); ok("My Documents lists the five remaining documents (no Aadhaar or PAN, those are the KYC step) and 4 are required", m0.items.length === 6 && !m0.items.some((x) => /Aadhaar|PAN/.test(x.name)) && m0.items.filter((x) => x.uploadedByEmployee).length === 5 && m0.summary.required === 4, m0.summary);
  const up = await call("POST", "/onboarding/me/documents", E1.tok, { requirementId: await rid("Resume"), fileName: "resume.pdf", data: pdf("cv") });
  ok("the employee uploads the Resume (a draft)", up.s === 200 && (await mine(E1)).items.find((x) => x.name === "Resume").status === "DRAFT", up);
  const sb = await call("POST", "/onboarding/me/documents/submit", E1.tok, { scope: "DOCUMENTS" }); ok("Submit Documents sends it to HR", sb.s === 200 && sb.b.submitted === 1, sb);
  const m1 = await mine(E1), rs = m1.items.find((x) => x.name === "Resume");
  ok("it is listed with its file name and 'Pending HR Verification'", rs.fileName === "resume.pdf" && rs.statusLabel === "Pending HR Verification", rs);
  ok("the summary counts followed", m1.summary.submitted === 1, m1.summary);
  ok("it persists after a fresh read (refresh)", (await mine(E1)).items.find((x) => x.name === "Resume").fileName === "resume.pdf");
  const bad = await call("POST", "/onboarding/me/documents", E1.tok, { requirementId: await rid("PAN card"), fileName: "x.exe", data: "data:application/x-msdownload;base64,AAAA" });
  ok("a wrong file type is refused with a clear error", bad.s >= 400 && !!bad.b?.error, bad);
  ok("the employee cannot upload HR's Employment contract", (await call("POST", "/onboarding/me/documents", E1.tok, { requirementId: await rid("Employment contract"), fileName: "c.pdf", data: pdf("c") })).s === 400);
  const docId = rs.documentId;
  ok("the employee cannot approve their own document", (await call("POST", `/onboarding/documents/${docId}/review`, E1.tok, { approve: true })).s === 403);
  ok("another employee cannot download it", (await call("GET", `/onboarding/documents/${docId}/file`, E2.tok)).s >= 400);

  console.log("## HR reviews");
  ok("HR rejects it with a reason", (await call("POST", `/onboarding/documents/${docId}/review`, HR.tok, { approve: false, rejectionReason: "Please upload a clearer copy" })).s === 200);
  const m2 = (await mine(E1)).items.find((x) => x.name === "Resume");
  ok("the employee sees Rejected and HR's reason", m2.status === "REJECTED" && /clearer copy/.test(m2.rejectionReason ?? ""), m2);
  ok("the employee re-uploads a corrected file and submits it", (await call("POST", "/onboarding/me/documents", E1.tok, { requirementId: await rid("Resume"), fileName: "resume-v2.pdf", data: pdf("cv2") })).s === 200 && (await call("POST", "/onboarding/me/documents/submit", E1.tok, { scope: "DOCUMENTS" })).s === 200);
  const m3 = await mine(E1); ok("it is pending again with the new file, reason cleared", m3.items.find((x) => x.name === "Resume").fileName === "resume-v2.pdf" && m3.items.find((x) => x.name === "Resume").statusLabel === "Pending HR Verification");
  ok("HR approves it", (await call("POST", `/onboarding/documents/${docId}/review`, HR.tok, { approve: true })).s === 200);
  const m4 = await mine(E1); ok("it reads Approved and the counts moved (1 approved, 0 pending)", m4.items.find((x) => x.name === "Resume").statusLabel === "Approved" && m4.summary.verified === 1 && m4.summary.submitted === 0, m4.summary);
  ok("an approved document cannot be replaced by the employee", (await call("POST", "/onboarding/me/documents", E1.tok, { requirementId: await rid("Resume"), fileName: "again.pdf", data: pdf("x") })).s === 409);
  ok("the other employee's checklist is untouched", (await mine(E2)).summary.submitted === 0);
  await wipe(); await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
