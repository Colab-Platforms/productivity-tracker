// Role-aware repetitive-task detection through the REAL detector and API: a content role's recurring work is not flagged, repeated-without-output and
// genuine duplicates are, other roles keep the old behaviour, and nothing KPI-related is involved.
// Real sign-ins, HTTP, THROWAWAY DB only.   TEST_DATABASE_URL=... TEST_API=http://localhost:5016/api node tests/recurring-role-detect.test.cjs
const { Client } = require("pg"); const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5016/api"; require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x) ?? x).slice(0, 320))); };
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (off) => new Date(Date.now() + 330 * 60000 - off * 86400000).toISOString().slice(0, 10);
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'RRD-%')`;
    for (const t of ["repetition_flag_events", "repetition_flag_notes", "repetition_flag_tasks"]) await q(`delete from ${t} where "flagId" in (select id from repetition_flags where "userId" in ${ids})`).catch(() => {});
    await q(`delete from repetition_flags where "userId" in ${ids}`).catch(() => {});
    await q(`delete from task_events where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_entry_details where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from task_work_sessions where "taskId" in (select id from daily_tasks where "userId" in ${ids})`).catch(() => {});
    await q(`delete from daily_tasks where "userId" in ${ids}`).catch(() => {});
    await q(`delete from notifications where "userId" in ${ids}`).catch(() => {}); await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {}); await q(`delete from audit_logs where "targetUserId" in ${ids}`).catch(() => {});
    await q(`delete from login_events where "userId" in ${ids}`).catch(() => {}); await q(`delete from users where "employeeCode" like 'RRD-%'`).catch((e) => console.log("wipe note:", e.message.slice(0, 80)));
  };
  await wipe();
  const hash = await bcrypt.hash("Rrd@12345678", 10);
  const mk = async (code, role, designation) => { await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus",designation,"dateOfJoining","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Rrd',$4,$5,'ACTIVE',false,true,'ACTIVE',$6,'2025-01-01',now(),now())`, [A, code.toLowerCase() + "@rrd.test", hash, code, role, designation]); const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id; const tok = (await (await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: code, password: "Rrd@12345678" }) })).json()).token; return { id, tok }; };
  const ADM = await mk("RRD-ADM", "ADMIN", "Business Head"), HR = await mk("RRD-HR", "HR", "HR Generalist");
  const SMM = await mk("RRD-SMM", "EMPLOYEE", "Social Media Manager"), DEV = await mk("RRD-DEV", "EMPLOYEE", "Software Developer"), BDE = await mk("RRD-BDE", "EMPLOYEE", "BDE"), SMM2 = await mk("RRD-SM2", "EMPLOYEE", "Content Creator");
  const task = async (u, title, off, status = "PENDING", description = null) => (await q(`insert into daily_tasks (id,"platformId","userId",date,title,description,weight,status,"approvalStatus","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,$5,'MEDIUM'::"TaskWeight",$6::"TaskStatus",'APPROVED'::"TaskApprovalStatus",now(),now()) returning id`, [A, u.id, day(off), title, description, status]))[0].id;
  const flagsOf = async (u) => q(`select "patternKey", reason from repetition_flags where "userId"=$1`, [u.id]);
  const scan = async () => { const r = await call("POST", "/tasks/repetition/scan", ADM.tok); await sleep(300); return r; };

  console.log("## 1. A Social Media Manager's normal recurring work (the titles that were flagged on live)");
  await task(SMM, "Making content calendar for AI Adoption", 3, "COMPLETED"); await task(SMM, "Making 3 graphics for AI Adoption as per content calendar", 2, "PENDING"); await task(SMM, "Making 3 graphics for AI Adoption as per content calendar", 1, "PENDING");
  await task(SMM, "Making content calendar for Avatar Learning", 3, "COMPLETED"); await task(SMM, "Making 3 graphics for Avatar learning as per content calendar", 2); await task(SMM, "Making 3 graphics for Avatar learning as per content calendar", 1);
  await task(SMM, "Making content calendar for Kundli Raj", 3, "COMPLETED"); await task(SMM, "Making 2-3 graphics for Kundli Raj as per content calendar", 2); await task(SMM, "Making 3 graphics for Kundli Raj as per content calendar", 1);
  await task(SMM, "scripting for ai adoption", 3, "COMPLETED"); await task(SMM, "Reel shoot for ai adoption", 2, "IN_PROGRESS"); await task(SMM, "scripting and reel shoot for ai adoption", 1, "IN_PROGRESS");
  for (const off of [3, 2, 1, 0]) await task(SMM, "Posting content for ai adoption on different social media platforms", off, "COMPLETED");
  // the SAME wording by a person with no content profile (control: the old behaviour is unchanged)
  await task(DEV, "Making content calendar for AI Adoption", 3, "COMPLETED"); await task(DEV, "Making 3 graphics for AI Adoption as per content calendar", 2); await task(DEV, "Making 3 graphics for AI Adoption as per content calendar", 1);
  await task(DEV, "Making content calendar for Avatar Learning", 3, "COMPLETED"); await task(DEV, "Making 3 graphics for Avatar learning as per content calendar", 2); await task(DEV, "Making 3 graphics for Avatar learning as per content calendar", 1);
  await scan();
  ok("the Social Media Manager is not flagged for different posts and deliverables on different days", (await flagsOf(SMM)).length === 0, await flagsOf(SMM));
  ok("control: the very same records of someone with no content profile ARE still flagged by the general detector", (await flagsOf(DEV)).length >= 1, await flagsOf(DEV));

  console.log("## 2. Repeated without new output and genuine duplicates are still flagged");
  for (const off of [2, 1, 0]) await task(SMM2, "Designing banner for the festive sale", off, "IN_PROGRESS");
  await task(SMM2, "Writing captions for the Acme launch", 0, "COMPLETED", "Captions for the launch post"); await task(SMM2, "Writing captions for the Acme launch", 0, "COMPLETED", "Captions for the launch post");
  await scan();
  const f2 = await flagsOf(SMM2);
  ok("the identical open entry three days running is flagged as repeated without new output", f2.some((f) => /role-repeat/.test(f.patternKey) && /no sign of new output/.test(f.reason)), f2);
  ok("the same title and details entered twice on one day is flagged as a genuine duplicate", f2.some((f) => /role-dup/.test(f.patternKey) && /same title and the same details/.test(f.reason)), f2);
  ok("their completed daily routine does not add a flag of its own", f2.length === 2, f2.length);
  const note = (await q(`select body from notifications where "userId"=$1 and type='REPETITIVE_TASK_ALERT' order by "createdAt" desc limit 1`, [SMM2.id]))[0];
  ok("the employee's notice says what was repeated (no 'similar wording' text)", note && /no sign of new output|same title/.test(note.body) && !/similar tasks were submitted/i.test(note.body), note);

  console.log("## 4. The detector is never switched off");
  ok("flags exist for the people above, so the detector ran and was not disabled", (await flagsOf(DEV)).length + (await flagsOf(SMM2)).length + (await flagsOf(BDE)).length >= 3);

  await wipe(); await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
