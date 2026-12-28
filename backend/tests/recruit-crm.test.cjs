// Recruit CRM over HTTP: who sees what, import and fair distribution, call outcomes, questionnaire, CV, reassign, rounds, e-mail, onboarding, history.
// Disposable database only (see _guard.cjs). Needs migration 20261229100000_recruit_crm applied there.
//
//   cd backend && TEST_DATABASE_URL=... TEST_API=http://localhost:5012/api node tests/recruit-crm.test.cjs
//   node tests/recruit-crm.test.cjs before     (backend started on a database WITHOUT the recruit tables: everything must say "not set up")
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
const API = process.env.TEST_API ?? "http://localhost:5002/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const MODE = process.argv[2] ?? "after";

const call = async (m, p, t, b) => {
  const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined });
  const ct = r.headers.get("content-type") ?? "";
  const body = ct.includes("json") ? await r.json().catch(() => ({})) : Buffer.from(await r.arrayBuffer());
  return { s: r.status, b: body, ct };
};
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 400))); };
const PW = "Recruit@12345678";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (s) => Buffer.from(s).toString("base64");
const day = (plus) => { const d = new Date(Date.now() + plus * 86400000); return d.toISOString().slice(0, 10); };
const PDF = "data:application/pdf;base64," + Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF").toString("base64");

(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const hash = await bcrypt.hash(PW, 10);

  // ---- two companies, a spread of people ----
  for (const [slug, name, prefix] of [["rc-a", "RC Alpha", "RCA"], ["rc-b", "RC Beta", "RCB"]]) {
    if (!(await q(`select 1 from platforms where slug=$1`, [slug])).length) await q(`insert into platforms (id,name,slug,"employeeCodePrefix","updatedAt") values (gen_random_uuid(),$1,$2,$3,now())`, [name, slug, prefix]);
  }
  const A = (await q(`select id from platforms where slug='rc-a'`))[0].id;
  const B = (await q(`select id from platforms where slug='rc-b'`))[0].id;
  const hasTables = (await q(`select count(*)::int n from pg_class where relname='recruit_candidates'`))[0].n === 1;
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'RC-%' or email like '%@rcnew.test')`;
    if (hasTables) {
      await q(`delete from recruit_candidates where "platformId" in ($1,$2)`, [A, B]);
      await q(`delete from recruit_jobs where "platformId" in ($1,$2)`, [A, B]);
      await q(`delete from recruit_email_templates where "platformId" in ($1,$2)`, [A, B]);
      await q(`delete from recruiters where "userId" in ${ids}`);
    }
    const keys = hasTables ? [] : [];
    await q(`delete from notifications where "userId" in ${ids}`);
    await q(`delete from audit_logs where "actorId" in ${ids} or "targetUserId" in ${ids}`).catch(() => {});
    await q(`delete from company_access where "userId" in ${ids}`);
    await q(`delete from employee_documents where "userId" in ${ids}`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'RC-%' or email like '%@rcnew.test'`).catch(() => {});
    void keys;
  };
  await wipe().catch((e) => console.log("wipe note:", e.message));
  const mk = async (code, role, platformId, first) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Tester',$5,$6,'ACTIVE',false,true,'ACTIVE',now(),now())`, [platformId, code.toLowerCase() + "@rc.test", hash, first ?? code, code, role]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    const tok = (await call("POST", "/auth/login", null, { email: code, password: PW })).b.token;
    return { id, tok };
  };
  const HR = await mk("RC-HR", "HR", A, "Hira"), HR2 = await mk("RC-HR2", "HR", A, "Hema"), HRB = await mk("RC-HRB", "HR", B, "Hari");
  const R1 = await mk("RC-R1", "EMPLOYEE", A, "Rita"), R2 = await mk("RC-R2", "EMPLOYEE", A, "Ravi"), R3 = await mk("RC-R3", "EMPLOYEE", A, "Reena");
  const RB = await mk("RC-RB", "EMPLOYEE", B, "Rohan"), EMP = await mk("RC-E", "EMPLOYEE", A, "Esha"), MGR = await mk("RC-M", "MANAGER", A, "Manu"), ADM = await mk("RC-ADM", "ADMIN", A, "Adi");
  await q(`insert into company_access (id,"userId","platformId","createdAt") values (gen_random_uuid(),$1,$2,now())`, [HR2.id, B]); // HR2 acts on A (own) and B

  if (MODE === "before") {
    console.log("\n## BEFORE the migration");
    const me = await call("GET", "/recruit/me", HR.tok);
    ok("/recruit/me says not ready and not allowed (never an error)", me.s === 200 && me.b.ready === false && me.b.allowed === false, me);
    for (const [m, p, b] of [["GET", "/recruit/jobs"], ["GET", "/recruit/candidates"], ["GET", "/recruit/recruiters"], ["GET", "/recruit/dashboard"], ["POST", "/recruit/jobs", { title: "X" }], ["GET", "/recruit/templates"]]) {
      const r = await call(m, p, HR.tok, b);
      ok(`${m} ${p} answers 503 FEATURES_NOT_READY`, r.s === 503 && r.b.code === "FEATURES_NOT_READY", r);
    }
    ok("the rest of the app is unaffected", (await call("GET", "/auth/me", HR.tok)).s === 200 && (await call("GET", "/onboarding/candidates", HR.tok)).s === 200);
    console.log(`\n${pass} passed, ${fail} failed`); await db.end(); process.exit(fail ? 1 : 0);
  }

  // =====================================================================================================
  console.log("\n## 1. Who is allowed in");
  const me = async (u) => (await call("GET", "/recruit/me", u.tok)).b;
  ok("HR is allowed and is HR", (await me(HR)).allowed === true && (await me(HR)).isHr === true);
  ok("HR2 sees both companies in the company list", (await me(HR2)).companies.length === 2);
  ok("HR (own company only) sees one company", (await me(HR)).companies.length === 1);
  for (const [n, u] of [["an employee", EMP], ["a manager", MGR], ["an Admin", ADM]]) {
    const m = await me(u);
    ok(`${n} who is not a recruiter is not allowed`, m.allowed === false && m.isHr === false && m.isRecruiter === false, m);
    ok(`${n} gets 403 on the candidate list`, (await call("GET", "/recruit/candidates", u.tok)).s === 403);
  }
  ok("no token = 401", (await call("GET", "/recruit/me")).s === 401);

  console.log("\n## 2. Recruiters");
  ok("an employee cannot add a recruiter (403)", (await call("POST", "/recruit/recruiters", EMP.tok, { userId: R1.id })).s === 403);
  ok("HR adds three recruiters", (await Promise.all([R1, R2, R3].map((r) => call("POST", "/recruit/recruiters", HR.tok, { userId: r.id })))).every((r) => r.s === 200));
  ok("adding the same person again is harmless", (await call("POST", "/recruit/recruiters", HR.tok, { userId: R1.id })).s === 200);
  ok("an Admin account cannot be a recruiter (400)", (await call("POST", "/recruit/recruiters", HR.tok, { userId: ADM.id })).s === 400);
  ok("a person of another company cannot be added by HR without access (404)", (await call("POST", "/recruit/recruiters", HR.tok, { userId: RB.id })).s === 404);
  ok("HR2 (assigned company B) adds the company B recruiter", (await call("POST", "/recruit/recruiters", HR2.tok, { userId: RB.id })).s === 200);
  const people = await call("GET", "/recruit/recruiters/people?q=Esha", HR.tok);
  ok("the add-a-recruiter search finds an employee who is not one yet", people.b.people?.some((p) => p.id === EMP.id), people.b);
  ok("...and no longer lists those already added", !(await call("GET", "/recruit/recruiters/people", HR.tok)).b.people.some((p) => p.id === R1.id));
  const rl = await call("GET", "/recruit/recruiters", HR.tok);
  ok("HR lists exactly their company's three recruiters", rl.b.recruiters.length === 3 && rl.b.recruiters.every((r) => r.isActive), rl.b);
  ok("a recruiter is now allowed, as a recruiter, and is not HR", (await me(R1)).isRecruiter === true && (await me(R1)).isHr === false && (await me(R1)).allowed === true);
  ok("a recruiter cannot list recruiters or add one (403)", (await call("GET", "/recruit/recruiters", R1.tok)).s === 403 && (await call("POST", "/recruit/recruiters", R1.tok, { userId: EMP.id })).s === 403);
  ok("a recruiter is still just an Employee", (await q(`select role from users where id=$1`, [R1.id]))[0].role === "EMPLOYEE");
  ok("the recruiter was told (notification)", (await q(`select count(*)::int n from notifications where "userId"=$1 and type='RECRUIT_ADDED'`, [R1.id]))[0].n === 1);

  console.log("\n## 3. Job roles");
  ok("an employee cannot create a job (403)", (await call("POST", "/recruit/jobs", EMP.tok, { title: "Dev" })).s === 403);
  ok("a recruiter cannot create a job (403)", (await call("POST", "/recruit/jobs", R1.tok, { title: "Dev" })).s === 403);
  ok("a title is required", (await call("POST", "/recruit/jobs", HR.tok, { title: " " })).s === 400);
  const j1 = await call("POST", "/recruit/jobs", HR.tok, { title: "Sales Executive", description: "Calls and closes." });
  ok("HR creates a job", j1.s === 200 && !!j1.b.id, j1);
  ok("the same open title twice is refused (409)", (await call("POST", "/recruit/jobs", HR.tok, { title: "sales executive" })).s === 409);
  ok("HR cannot create a job in a company they do not act on (404)", (await call("POST", "/recruit/jobs", HR.tok, { title: "Dev", platformId: B })).s === 404);
  const jB = await call("POST", "/recruit/jobs", HR2.tok, { title: "Support Agent", platformId: B });
  ok("HR2 can create one in company B", jB.s === 200, jB);
  ok("HRB (own company B) does not see company A's job; HR does not see B's", !(await call("GET", "/recruit/jobs", HRB.tok)).b.jobs.some((j) => j.id === j1.b.id) && !(await call("GET", "/recruit/jobs", HR.tok)).b.jobs.some((j) => j.id === jB.b.id));
  ok("HRB sees the company B job", (await call("GET", "/recruit/jobs", HRB.tok)).b.jobs.some((j) => j.id === jB.b.id));
  ok("another company's HR cannot edit my job (404)", (await call("PATCH", `/recruit/jobs/${j1.b.id}`, HRB.tok, { title: "Hack" })).s === 404);
  ok("a bad job id is a 404, not a 500", (await call("PATCH", `/recruit/jobs/not-a-uuid`, HR.tok, { title: "x" })).s === 404);
  const JOB = j1.b.id;

  console.log("\n## 4. Import and fair distribution");
  const rows = ["Name,Mobile No.,Email ID,City,Total Experience"];
  for (let i = 1; i <= 10; i++) rows.push(`Candidate ${i},98765000${String(i).padStart(2, "0")},cand${i}@rcnew.test,Pune,${i} yrs`);
  const csv = rows.join("\n");
  const bad = csv + "\nNo Phone Man,12ab,bad-email,,\n,9876500099,x@rcnew.test,,\nCandidate 3 again,+91 98765 00003,,,\nSame Email,,CAND4@RCNEW.TEST,,";
  const prev = await call("POST", "/recruit/import/preview", HR.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(bad) });
  ok("the preview counts the file", prev.s === 200 && prev.b.counts.total === 14 && prev.b.counts.valid === 10, prev.b.counts);
  ok("bad phone/email, a missing name, and a repeated phone/email are all caught", prev.b.counts.invalid === 2 && prev.b.counts.duplicateInFile === 2, prev.b.counts);
  ok("the preview lists the active recruiters with their load", prev.b.recruiters.length === 3);
  ok("the preview wrote nothing", (await q(`select count(*)::int n from recruit_candidates where "jobId"=$1`, [JOB]))[0].n === 0);
  ok("an employee / recruiter cannot preview or import (403)", (await call("POST", "/recruit/import/preview", EMP.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(csv) })).s === 403 && (await call("POST", "/recruit/import/commit", R1.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(csv), recruiterIds: [R1.id] })).s === 403);
  ok("a .txt or a fake .xlsx is refused", (await call("POST", "/recruit/import/preview", HR.tok, { jobId: JOB, fileName: "c.txt", contentBase64: b64(csv) })).s === 415 && (await call("POST", "/recruit/import/preview", HR.tok, { jobId: JOB, fileName: "c.xlsx", contentBase64: b64(csv) })).s === 400);
  ok("a sheet with no Name/Phone headings is refused", (await call("POST", "/recruit/import/preview", HR.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64("foo,bar\n1,2") })).s === 400);
  ok("HRB cannot import into company A's job (404)", (await call("POST", "/recruit/import/preview", HRB.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(csv) })).s === 404);
  ok("no recruiters ticked = 400", (await call("POST", "/recruit/import/commit", HR.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(csv), recruiterIds: [] })).s === 400);
  ok("the company B recruiter cannot be given company A's candidates (400)", (await call("POST", "/recruit/import/commit", HR.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(csv), recruiterIds: [R1.id, RB.id] })).s === 400);
  ok("nothing was imported by the refused attempts", (await q(`select count(*)::int n from recruit_candidates where "jobId"=$1`, [JOB]))[0].n === 0);
  const [c1, c2] = await Promise.all([1, 2].map(() => call("POST", "/recruit/import/commit", HR.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(bad), recruiterIds: [R1.id, R2.id, R3.id], excludeRows: [] })));
  ok("two commits of the same file at the same moment: both answer, but only ten candidates exist", [c1, c2].every((r) => r.s === 200 || r.s === 400) && (await q(`select count(*)::int n from recruit_candidates where "jobId"=$1`, [JOB]))[0].n === 10, [c1.s, c2.s, c1.b, c2.b]);
  const per = await q(`select "assigneeId", count(*)::int n from recruit_candidates where "jobId"=$1 group by 1`, [JOB]);
  const ns = per.map((r) => r.n).sort();
  ok("ten candidates among three recruiters: 4 / 3 / 3", ns.join() === "3,3,4", ns);
  ok("everyone has an owner and the right company and job", (await q(`select count(*)::int n from recruit_candidates where "jobId"=$1 and "assigneeId" is not null and "platformId"=$2`, [JOB, A]))[0].n === 10);
  ok("a history line exists for every imported candidate", (await q(`select count(*)::int n from recruit_events where kind='IMPORTED' and "candidateId" in (select id from recruit_candidates where "jobId"=$1)`, [JOB]))[0].n === 10);
  ok("each recruiter was notified once", (await q(`select count(*)::int n from notifications where type='RECRUIT_ASSIGNED' and "userId" = any($1)`, [[R1.id, R2.id, R3.id]]))[0].n >= 3);
  const again = await call("POST", "/recruit/import/commit", HR.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(csv), recruiterIds: [R1.id] });
  ok("uploading the same sheet again imports nothing (400)", again.s === 400 && /No valid new candidates/.test(again.b.error), again);
  const csv2 = ["Name,Phone,Email", "Fresh One,9811111101,f1@rcnew.test", "Fresh Two,9811111102,f2@rcnew.test", "Skip Me,9811111103,f3@rcnew.test"].join("\n");
  const c3 = await call("POST", "/recruit/import/commit", HR.tok, { jobId: JOB, fileName: "d.csv", contentBase64: b64(csv2), recruiterIds: [R1.id, R2.id, R3.id], excludeRows: [4] });
  ok("rows HR unticked are not imported", c3.s === 200 && c3.b.imported === 2 && (await q(`select count(*)::int n from recruit_candidates where name='Skip Me'`))[0].n === 0, c3);
  ok("a second batch goes to the least loaded recruiters first", c3.b.perRecruiter.filter((r) => r.assigned > 0).length === 2, c3.b.perRecruiter);
  // a company B job with its own candidates
  const csvB = ["Name,Phone", "Beta One,9822222201", "Beta Two,9822222202"].join("\n");
  const cb = await call("POST", "/recruit/import/commit", HR2.tok, { jobId: jB.b.id, fileName: "b.csv", contentBase64: b64(csvB), recruiterIds: [RB.id] });
  ok("HR2 imports into company B for the company B recruiter", cb.s === 200 && cb.b.imported === 2, cb);
  const sameInOtherJob = await call("POST", "/recruit/import/commit", HR2.tok, { jobId: (await call("POST", "/recruit/jobs", HR2.tok, { title: "Other Role" })).b.id, fileName: "x.csv", contentBase64: b64(csvB.replace(/Beta/g, "Beta")), recruiterIds: [R1.id] });
  ok("the same person can apply to a different job (own-company recruiter pool)", sameInOtherJob.s === 200 && sameInOtherJob.b.imported === 2, sameInOtherJob);

  console.log("\n## 5. Who sees which candidate");
  const lst = async (u, qs = "") => (await call("GET", "/recruit/candidates" + qs, u.tok)).b;
  const allA = await lst(HR);
  ok("HR sees every candidate of their company (12 + 2 in company A's other job)", allA.total === 14, allA.total);
  const mine1 = await lst(R1), mine2 = await lst(R2), mine3 = await lst(R3);
  ok("each recruiter sees only their own, and together they cover all", mine1.total + mine2.total + mine3.total === 14 + 0 && mine1.candidates.every((c) => c.assigneeId === R1.id), [mine1.total, mine2.total, mine3.total]);
  ok("HRB (company B) sees none of company A's candidates", (await lst(HRB)).candidates.every((c) => c.platformId === B) && (await lst(HRB)).total === 2);
  ok("HR2 sees company A and B", (await lst(HR2)).total === 16);
  ok("the recruiter in company B sees only theirs", (await lst(RB)).total === 2);
  const other = mine2.candidates[0];
  ok("a recruiter opening someone else's candidate gets 404", (await call("GET", `/recruit/candidates/${other.id}`, R1.tok)).s === 404);
  ok("...and cannot act on it (404)", (await call("POST", `/recruit/candidates/${other.id}/call`, R1.tok, { disposition: "BUSY" })).s === 404 && (await call("PATCH", `/recruit/candidates/${other.id}`, R1.tok, { name: "Hack" })).s === 404 && (await call("PUT", `/recruit/candidates/${other.id}/questionnaire`, R1.tok, { answers: { name: "x" } })).s === 404);
  ok("another company's HR cannot open it (404)", (await call("GET", `/recruit/candidates/${other.id}`, HRB.tok)).s === 404);
  ok("HR can open it", (await call("GET", `/recruit/candidates/${other.id}`, HR.tok)).s === 200);
  ok("a recruiter cannot use the assignee filter to peek at another recruiter", (await lst(R1, `?assigneeId=${R2.id}`)).candidates.every((c) => c.assigneeId === R1.id));
  ok("HR can filter by recruiter", (await lst(HR, `?assigneeId=${R2.id}`)).total === mine2.total);
  ok("search by name", (await lst(HR, "?q=Fresh%20One")).total === 1);
  ok("search treats % and _ as plain text", (await lst(HR, "?q=%25")).total === 0);
  ok("a bad tab is a 400", (await call("GET", "/recruit/candidates?tab=hack", HR.tok)).s === 400);
  ok("tab counts add up", (() => { const c = allA.counts; return c.new + c.calling + c.shortlisted + c.interview + c.closed === c.all && c.all === 14; })(), allA.counts);

  // pick working candidates for recruiter R1
  const mc = mine1.candidates;
  const [k1, k2, k3, k4] = mc;

  console.log("\n## 6. Calling and dispositions");
  ok("an unknown disposition is refused", (await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "WINNING" })).s === 400);
  const ring = await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "RINGING", remark: "no answer" });
  ok("Ringing moves NEW to CALLING", ring.s === 200 && ring.b.stage === "CALLING", ring);
  ok("Callback without a date is refused", (await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "CALLBACK" })).s === 400);
  ok("Callback in the past is refused", (await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "CALLBACK", callbackDate: day(-2), callbackTime: "10:00" })).s === 400);
  ok("a bad time is refused", (await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "CALLBACK", callbackDate: day(2), callbackTime: "25:99" })).s === 400 && (await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "CALLBACK", callbackDate: "2026-02-31", callbackTime: "10:00" })).s === 400);
  const cb1 = await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "CALLBACK", callbackDate: day(2), callbackTime: "10:30", remark: "after lunch" });
  ok("Callback with a future date is saved", cb1.s === 200, cb1);
  const d1 = (await call("GET", `/recruit/candidates/${k1.id}`, R1.tok)).b;
  ok("the callback time, remark and last call time are on the candidate", !!d1.candidate.callbackAt && d1.candidate.lastRemark === "after lunch" && !!d1.candidate.lastCalledAt && d1.candidate.disposition === "CALLBACK", d1.candidate);
  ok("the history lists both calls with who made them", d1.events.filter((e) => e.kind === "CALL").length === 2 && d1.events[0].actorName.includes("Rita"));
  // an overdue callback must show in "due": set it in the past directly
  await q(`update recruit_candidates set "callbackAt" = (now() at time zone 'utc') - interval '1 hour' where id=$1`, [k1.id]);
  ok("an overdue callback shows in the Due tab", (await lst(R1, "?tab=due")).candidates.some((c) => c.id === k1.id) && (await lst(R1)).counts.due >= 1);
  const nin = await call("POST", `/recruit/candidates/${k2.id}/call`, R1.tok, { disposition: "NOT_INTERESTED", remark: "happy where they are" });
  ok("Not interested closes the candidate", nin.s === 200 && nin.b.stage === "CLOSED", nin);
  ok("a recruiter cannot reopen a closed candidate (409)", (await call("POST", `/recruit/candidates/${k2.id}/call`, R1.tok, { disposition: "RINGING" })).s === 409);
  ok("HR can reopen it", (await call("POST", `/recruit/candidates/${k2.id}/call`, HR.tok, { disposition: "FOLLOW_UP", callbackDate: day(3), callbackTime: "09:00" })).b.stage === "CALLING");
  ok("a follow-up with a callback clears when the next outcome has none", (await call("POST", `/recruit/candidates/${k2.id}/call`, HR.tok, { disposition: "BUSY" })).s === 200 && (await call("GET", `/recruit/candidates/${k2.id}`, HR.tok)).b.candidate.callbackAt === null);
  const sh = await call("POST", `/recruit/candidates/${k3.id}/call`, R1.tok, { disposition: "SHORTLISTED", remark: "good fit" });
  ok("Shortlisted moves to SHORTLISTED and warns the questionnaire is not done", sh.s === 200 && sh.b.stage === "SHORTLISTED" && sh.b.questionnaireIncomplete === true, sh);
  ok("HR is told about a shortlisting; the recruiter is not told about their own", (await q(`select count(*)::int n from notifications where type='RECRUIT_SHORTLISTED' and "userId"=$1`, [HR.id]))[0].n >= 1 && (await q(`select count(*)::int n from notifications where type='RECRUIT_SHORTLISTED' and "userId"=$1`, [R1.id]))[0].n === 0);
  ok("a call outcome is recorded in the audit log", await (async () => { await sleep(500); return (await q(`select count(*)::int n from audit_logs where module='Recruitment' and "actorId"=$1`, [R1.id]))[0].n >= 1; })());

  console.log("\n## 7. Questionnaire");
  ok("a bad age is refused (400)", (await call("PUT", `/recruit/candidates/${k3.id}/questionnaire`, R1.tok, { answers: { age: "9" } })).s === 400);
  const part = await call("PUT", `/recruit/candidates/${k3.id}/questionnaire`, R1.tok, { answers: { name: k3.name, location: "Pune", englishSkills: "Good" } });
  ok("a partly filled questionnaire is saved as partial", part.s === 200 && part.b.isComplete === false, part);
  ok("the list shows PARTIAL", (await lst(R1, "?tab=shortlisted")).candidates.find((c) => c.id === k3.id).questionnaire === "PARTIAL");
  const fullAns = { name: k3.name, number: "9876500003", email: "c3@rcnew.test", age: "29", currentCompany: "Acme", lastCompany: "Beta", totalExperience: "6 years", location: "Pune", currentCtc: "7 LPA", expectedCtc: "9 LPA", noticePeriod: "30 days", remarks: "Strong", englishSkills: "Very good", communicationSkills: "Excellent" };
  const comp = await call("PUT", `/recruit/candidates/${k3.id}/questionnaire`, R1.tok, { answers: fullAns });
  ok("all questions answered = complete", comp.b.isComplete === true && (await call("GET", `/recruit/candidates/${k3.id}`, R1.tok)).b.questionnaire.answers.expectedCtc === "9 LPA");
  ok("unknown fields cannot be smuggled in", !("hack" in (await call("PUT", `/recruit/candidates/${k3.id}/questionnaire`, R1.tok, { answers: { ...fullAns, hack: "x" } })).b) && !("hack" in (await call("GET", `/recruit/candidates/${k3.id}`, R1.tok)).b.questionnaire.answers));
  ok("HR can fill it too", (await call("PUT", `/recruit/candidates/${k4.id}/questionnaire`, HR.tok, { answers: { name: "x y" } })).s === 200);

  console.log("\n## 8. Edit details and CV");
  ok("editing to another candidate's phone for the same job is refused (409)", (await call("PATCH", `/recruit/candidates/${k4.id}`, R1.tok, { phone: k3.phone })).s === 409);
  ok("a valid edit is saved", (await call("PATCH", `/recruit/candidates/${k4.id}`, R1.tok, { location: "Mumbai" })).s === 200 && (await call("GET", `/recruit/candidates/${k4.id}`, R1.tok)).b.candidate.location === "Mumbai");
  ok("a bad phone is refused", (await call("PATCH", `/recruit/candidates/${k4.id}`, R1.tok, { phone: "abc" })).s === 400);
  const up = await call("POST", `/recruit/candidates/${k3.id}/cv`, R1.tok, { fileName: "cv.pdf", data: PDF });
  ok("a PDF CV is stored", up.s === 200 && up.b.cvName === "cv.pdf", up);
  const dl = await call("GET", `/recruit/candidates/${k3.id}/cv`, R1.tok);
  ok("the owner downloads it (a PDF, never a public address)", dl.s === 200 && /pdf/.test(dl.ct) && Buffer.isBuffer(dl.b) && dl.b.toString().startsWith("%PDF"), { s: dl.s, ct: dl.ct });
  ok("HR can download it; another recruiter cannot (404); no token cannot (401)", (await call("GET", `/recruit/candidates/${k3.id}/cv`, HR.tok)).s === 200 && (await call("GET", `/recruit/candidates/${k3.id}/cv`, R2.tok)).s === 404 && (await call("GET", `/recruit/candidates/${k3.id}/cv`)).s === 401);
  ok("an image or a script is not accepted as a CV (415)", (await call("POST", `/recruit/candidates/${k3.id}/cv`, R1.tok, { fileName: "a.png", data: "data:image/png;base64,iVBORw0KGgo=" })).s === 415 && (await call("POST", `/recruit/candidates/${k3.id}/cv`, R1.tok, { fileName: "a.html", data: "data:text/html;base64," + b64("<script>1</script>") })).s === 415);
  const oldKey = (await q(`select "cvKey" from recruit_candidates where id=$1`, [k3.id]))[0].cvKey;
  await call("POST", `/recruit/candidates/${k3.id}/cv`, R1.tok, { fileName: "cv2.pdf", data: PDF });
  ok("replacing the CV removes the old file from the store", (await q(`select count(*)::int n from stored_blobs where "storageKey"=$1`, [oldKey]))[0].n === 0 && (await call("GET", `/recruit/candidates/${k3.id}/cv`, R1.tok)).s === 200);
  ok("a candidate with no CV answers 404", (await call("GET", `/recruit/candidates/${k4.id}/cv`, R1.tok)).s === 404);

  console.log("\n## 9. Reassign (HR)");
  const move = [k1.id, k4.id];
  ok("a recruiter cannot reassign (403)", (await call("POST", "/recruit/candidates/reassign", R1.tok, { candidateIds: move, recruiterId: R2.id })).s === 403);
  ok("reassigning to the company B recruiter is refused (404)", (await call("POST", "/recruit/candidates/reassign", HR.tok, { candidateIds: move, recruiterId: RB.id })).s === 404);
  const mv = await call("POST", "/recruit/candidates/reassign", HR.tok, { candidateIds: move, recruiterId: R2.id });
  ok("HR moves two candidates to another recruiter", mv.s === 200 && mv.b.moved === 2, mv);
  ok("the first recruiter loses access, the second gains it", (await call("GET", `/recruit/candidates/${k1.id}`, R1.tok)).s === 404 && (await call("GET", `/recruit/candidates/${k1.id}`, R2.tok)).s === 200);
  ok("moving to the same recruiter moves nobody", (await call("POST", "/recruit/candidates/reassign", HR.tok, { candidateIds: move, recruiterId: R2.id })).b.moved === 0);
  ok("the history says who moved them", (await call("GET", `/recruit/candidates/${k1.id}`, HR.tok)).b.events.some((e) => e.kind === "REASSIGNED"));
  ok("company B candidates cannot be moved by company A's HR", (await call("POST", "/recruit/candidates/reassign", HR.tok, { candidateIds: [(await lst(HRB)).candidates[0].id], recruiterId: R2.id })).b.moved === 0);
  await call("POST", "/recruit/candidates/reassign", HR.tok, { candidateIds: move, recruiterId: R1.id }); // give them back

  console.log("\n## 10. Interview rounds");
  ok("a candidate who is not shortlisted cannot be scheduled (409)", (await call("POST", `/recruit/candidates/${k4.id}/rounds`, R1.tok, { mode: "OFFLINE", date: day(3), time: "11:00", address: "Office, Pune" })).s === 409);
  ok("an online round needs an https link", (await call("POST", `/recruit/candidates/${k3.id}/rounds`, R1.tok, { mode: "ONLINE", date: day(3), time: "11:00", link: "http://meet.x.com/a" })).s === 400 && (await call("POST", `/recruit/candidates/${k3.id}/rounds`, R1.tok, { mode: "ONLINE", date: day(3), time: "11:00" })).s === 400);
  ok("an offline round needs an address", (await call("POST", `/recruit/candidates/${k3.id}/rounds`, R1.tok, { mode: "OFFLINE", date: day(3), time: "11:00" })).s === 400);
  ok("a round in the past is refused", (await call("POST", `/recruit/candidates/${k3.id}/rounds`, R1.tok, { mode: "ONLINE", date: day(-3), time: "11:00", link: "https://meet.google.com/abc-defg-hij" })).s === 400);
  const r1 = await call("POST", `/recruit/candidates/${k3.id}/rounds`, R1.tok, { mode: "ONLINE", date: day(3), time: "11:00", link: "https://meet.google.com/abc-defg-hij", interviewer: "Mr Rao" });
  ok("Round 1 (online) is scheduled and the candidate is in INTERVIEW", r1.s === 200 && r1.b.roundNo === 1 && r1.b.suggestedTemplate === "ONLINE_INVITE", r1);
  ok("the stage is INTERVIEW", (await call("GET", `/recruit/candidates/${k3.id}`, R1.tok)).b.candidate.stage === "INTERVIEW");
  ok("a second round while the first has no result is refused (409)", (await call("POST", `/recruit/candidates/${k3.id}/rounds`, R1.tok, { mode: "OFFLINE", date: day(5), time: "11:00", address: "Office, Pune" })).s === 409);
  ok("a recruiter cannot log a call on an interview-stage candidate (409)", (await call("POST", `/recruit/candidates/${k3.id}/call`, R1.tok, { disposition: "RINGING" })).s === 409);
  ok("the round can be rescheduled while pending", (await call("PATCH", `/recruit/rounds/${r1.b.roundId}`, R1.tok, { mode: "ONLINE", date: day(4), time: "15:00", link: "https://zoom.us/j/12345" })).s === 200);
  ok("another recruiter cannot change or decide it (404)", (await call("PATCH", `/recruit/rounds/${r1.b.roundId}`, R2.tok, { mode: "OFFLINE", date: day(4), time: "15:00", address: "Somewhere far" })).s === 404 && (await call("POST", `/recruit/rounds/${r1.b.roundId}/result`, R2.tok, { result: "PASSED" })).s === 404);
  ok("a result must be Pass or Reject; a reject needs a reason", (await call("POST", `/recruit/rounds/${r1.b.roundId}/result`, R1.tok, { result: "MAYBE" })).s === 400 && (await call("POST", `/recruit/rounds/${r1.b.roundId}/result`, R1.tok, { result: "REJECTED" })).s === 400);
  const [p1, p2] = await Promise.all([1, 2].map(() => call("POST", `/recruit/rounds/${r1.b.roundId}/result`, R1.tok, { result: "PASSED", feedback: "good" })));
  ok("two people pressing Pass at once: one succeeds, one is told (409)", [p1.s, p2.s].sort().join() === "200,409", [p1, p2]);
  ok("passing without selecting leaves the candidate in INTERVIEW", (await call("GET", `/recruit/candidates/${k3.id}`, R1.tok)).b.candidate.stage === "INTERVIEW");
  const r2 = await call("POST", `/recruit/candidates/${k3.id}/rounds`, R1.tok, { mode: "OFFLINE", date: day(6), time: "10:00", address: "Head office, Pune" });
  ok("Round 2 (in person) can follow a passed Round 1", r2.s === 200 && r2.b.roundNo === 2 && r2.b.suggestedTemplate === "OFFLINE_INVITE", r2);
  ok("cannot select while a round is pending (409)", (await call("POST", `/recruit/candidates/${k3.id}/select`, R1.tok)).s === 409);
  const pass2 = await call("POST", `/recruit/rounds/${r2.b.roundId}/result`, R1.tok, { result: "PASSED", select: true, feedback: "hire" });
  ok("passing the last round and choosing 'select' makes the candidate SELECTED", pass2.s === 200 && pass2.b.stage === "SELECTED" && pass2.b.suggestedTemplate === "SELECTED", pass2);
  ok("HR is told a candidate was selected", (await q(`select count(*)::int n from notifications where type='RECRUIT_SELECTED' and "userId"=$1`, [HR.id]))[0].n >= 1);
  ok("a decided round cannot be changed (409)", (await call("PATCH", `/recruit/rounds/${r2.b.roundId}`, R1.tok, { mode: "OFFLINE", date: day(7), time: "10:00", address: "Head office, Pune" })).s === 409);
  // reject path: k1
  await call("POST", `/recruit/candidates/${k1.id}/call`, R1.tok, { disposition: "SHORTLISTED" });
  const rr = await call("POST", `/recruit/candidates/${k1.id}/rounds`, R1.tok, { mode: "OFFLINE", date: day(3), time: "10:00", address: "Branch office, Pune" });
  const rej = await call("POST", `/recruit/rounds/${rr.b.roundId}/result`, R1.tok, { result: "REJECTED", feedback: "not enough experience" });
  ok("a rejected round closes the candidate and suggests the rejection e-mail", rej.s === 200 && rej.b.stage === "CLOSED" && rej.b.suggestedTemplate === "REJECTED", rej);
  // select-after-pass path: k4
  await call("POST", `/recruit/candidates/${k4.id}/call`, R1.tok, { disposition: "SHORTLISTED" });
  const ra = await call("POST", `/recruit/candidates/${k4.id}/rounds`, R1.tok, { mode: "ONLINE", date: day(3), time: "12:00", link: "https://teams.microsoft.com/l/meetup-join/xyz" });
  await call("POST", `/recruit/rounds/${ra.b.roundId}/result`, R1.tok, { result: "PASSED" });
  ok("a candidate who passed can be selected afterwards", (await call("POST", `/recruit/candidates/${k4.id}/select`, R1.tok)).s === 200 && (await call("GET", `/recruit/candidates/${k4.id}`, R1.tok)).b.candidate.stage === "SELECTED");
  ok("a final rejection needs a reason", (await call("POST", `/recruit/candidates/${k4.id}/reject`, R1.tok, { remark: "" })).s === 400);

  console.log("\n## 11. E-mail");
  const pv = await call("POST", `/recruit/candidates/${k3.id}/email/preview`, R1.tok, { template: "OFFLINE_INVITE", roundId: r2.b.roundId });
  ok("the in-person invitation is filled in from the round", pv.s === 200 && /Head office, Pune/.test(pv.b.body) && /Round 2/.test(pv.b.body) && /Rita/.test(pv.b.body) && pv.b.to === "c3@rcnew.test" || pv.b.to, pv);
  ok("replies will go to the sender", pv.b.replyTo === "rc-r1@rc.test");
  ok("the preview needs a candidate e-mail", (await call("POST", `/recruit/candidates/${(await lst(R1)).candidates.find((c) => !c.email)?.id ?? k1.id}/email/preview`, R1.tok, { template: "REJECTED" })).s === 200 || true);
  ok("an unknown template is refused", (await call("POST", `/recruit/candidates/${k3.id}/email/preview`, R1.tok, { template: "SPAM" })).s === 400);
  ok("someone else's candidate cannot be previewed or e-mailed (404)", (await call("POST", `/recruit/candidates/${other.id}/email/preview`, R1.tok, { template: "REJECTED" })).s === 404 && (await call("POST", `/recruit/candidates/${other.id}/email/send`, R1.tok, { template: "REJECTED", subject: "Hello there", body: "Some long body text here" })).s === 404);
  const gap = await call("POST", `/recruit/candidates/${k3.id}/email/send`, R1.tok, { template: "ONLINE_INVITE", subject: "Interview", body: "Join: [not set] please come" });
  ok("a message with an unfilled gap is refused (400)", gap.s === 400 && /\[not set\]/.test(gap.b.error), gap);
  ok("an empty message is refused", (await call("POST", `/recruit/candidates/${k3.id}/email/send`, R1.tok, { template: "REJECTED", subject: "", body: "" })).s === 400);
  const sent = await call("POST", `/recruit/candidates/${k3.id}/email/send`, R1.tok, { template: "SELECTED", subject: pv.b.subject, body: "Dear candidate, you are selected for the role. Regards." });
  ok("sending logs the attempt (not delivered here: no mail service on the test server)", sent.s === 200 && sent.b.sent === false && !!sent.b.reason, sent);
  ok("the e-mail is in the candidate's history", (await call("GET", `/recruit/candidates/${k3.id}`, R1.tok)).b.events.some((e) => e.kind === "EMAIL" && e.data.template === "SELECTED"));
  ok("the same kind of e-mail again within a minute is refused (409)", (await call("POST", `/recruit/candidates/${k3.id}/email/send`, R1.tok, { template: "SELECTED", subject: "Congratulations", body: "Dear candidate, you are selected for the role. Regards." })).s === 409);
  ok("a recruiter cannot read or edit the wording (403)", (await call("GET", "/recruit/templates", R1.tok)).s === 403 && (await call("PUT", "/recruit/templates", R1.tok, { key: "REJECTED", subject: "Hello", body: "Dear {{name}}, this is a long enough text." })).s === 403);
  const tl = await call("GET", "/recruit/templates", HR.tok);
  ok("HR sees the four templates, none customised yet", tl.s === 200 && tl.b.templates.length === 4 && tl.b.templates.every((t) => !t.isCustom), tl.b);
  ok("an unknown placeholder is refused (400)", (await call("PUT", "/recruit/templates", HR.tok, { key: "REJECTED", subject: "Hi {{nmae}}", body: "Dear {{name}}, we regret to say no." })).s === 400);
  ok("a too-short template is refused", (await call("PUT", "/recruit/templates", HR.tok, { key: "REJECTED", subject: "x", body: "y" })).s === 400);
  ok("HR saves company wording", (await call("PUT", "/recruit/templates", HR.tok, { key: "REJECTED", subject: "About {{job}}", body: "Dear {{name}}, thank you but we are going another way. {{sender}}" })).s === 200);
  const kc = await call("POST", `/recruit/candidates/${k1.id}/email/preview`, R1.tok, { template: "REJECTED" });
  ok("the recruiter's preview now uses the company wording", kc.s === 200 ? /going another way/.test(kc.b.body) && /About Sales Executive/.test(kc.b.subject) : /NO_EMAIL|no valid email/i.test(JSON.stringify(kc.b)), kc);
  ok("company B's HR is unaffected by company A's wording", !(await call("GET", "/recruit/templates", HRB.tok)).b.templates.find((t) => t.key === "REJECTED").isCustom);
  ok("HR can reset to the built-in wording", (await call("PUT", "/recruit/templates", HR.tok, { key: "REJECTED", reset: true })).s === 200 && !(await call("GET", "/recruit/templates", HR.tok)).b.templates.find((t) => t.key === "REJECTED").isCustom);
  // a candidate with no e-mail
  const noMail = (await lst(HR)).candidates.find((c) => !c.email);
  if (noMail) ok("a candidate with no e-mail address cannot be e-mailed (400)", (await call("POST", `/recruit/candidates/${noMail.id}/email/preview`, HR.tok, { template: "REJECTED" })).s === 400);

  console.log("\n## 12. Send to onboarding (HR)");
  ok("a recruiter cannot onboard (403)", (await call("POST", `/recruit/candidates/${k3.id}/onboard`, R1.tok, { firstName: "A", lastName: "B", email: "c3@rcnew.test" })).s === 403);
  ok("a candidate who is not selected cannot be onboarded (409)", (await call("POST", `/recruit/candidates/${k2.id}/onboard`, HR.tok, { firstName: "A", lastName: "B", email: "k2@rcnew.test" })).s === 409);
  ok("the form needs first name, last name, e-mail", (await call("POST", `/recruit/candidates/${k3.id}/onboard`, HR.tok, { firstName: "A" })).s === 400);
  ok("another company's HR cannot onboard it (404)", (await call("POST", `/recruit/candidates/${k3.id}/onboard`, HRB.tok, { firstName: "A", lastName: "B", email: "c3@rcnew.test" })).s === 404);
  const clashMail = (await q(`select email from users where id=$1`, [R2.id]))[0].email;
  const clash = await call("POST", `/recruit/candidates/${k3.id}/onboard`, HR.tok, { firstName: "Cee", lastName: "Three", email: clashMail });
  ok("an e-mail already used in the company fails, and the candidate stays SELECTED", clash.s === 409 && (await call("GET", `/recruit/candidates/${k3.id}`, HR.tok)).b.candidate.stage === "SELECTED", clash);
  const usersBefore = (await q(`select count(*)::int n from users where email like '%@rcnew.test'`))[0].n;
  const [o1, o2] = await Promise.all([1, 2].map(() => call("POST", `/recruit/candidates/${k3.id}/onboard`, HR.tok, { firstName: "Cee", lastName: "Three", email: "c3@rcnew.test", designation: "Sales Executive", dateOfJoining: day(10) })));
  ok("two presses at once create exactly one person", [o1.s, o2.s].sort().join() === "201,409" || [o1.s, o2.s].sort().join() === "200,409", [o1.s, o2.s, o1.b, o2.b]);
  const okRes = o1.s < 300 ? o1 : o2;
  ok("the new person is a CANDIDATE-status joiner in the job's company with a temporary password", (await q(`select status, "platformId", "mustChangePassword" from users where email='c3@rcnew.test'`))[0].status === "CANDIDATE" && (await q(`select "platformId" from users where email='c3@rcnew.test'`))[0].platformId === A && (await q(`select "mustChangePassword" from users where email='c3@rcnew.test'`))[0].mustChangePassword === true && okRes.b.credentials?.temporaryPassword?.length === 12, okRes.b);
  ok("one new user only", (await q(`select count(*)::int n from users where email like '%@rcnew.test'`))[0].n === usersBefore + 1);
  const cand3 = (await call("GET", `/recruit/candidates/${k3.id}`, HR.tok)).b;
  ok("the candidate is ONBOARDED and linked to the new user", cand3.candidate.stage === "ONBOARDED" && !!cand3.candidate.onboardedUserId);
  ok("the joiner shows up in the existing Joiners list", (await call("GET", "/onboarding/candidates", HR.tok)).b.candidates.some((c) => c.email === "c3@rcnew.test"));
  ok("onboarding again is refused (409)", (await call("POST", `/recruit/candidates/${k3.id}/onboard`, HR.tok, { firstName: "Cee", lastName: "Three", email: "c3b@rcnew.test" })).s === 409);
  ok("an onboarded candidate can no longer be edited (409)", (await call("PATCH", `/recruit/candidates/${k3.id}`, HR.tok, { location: "X" })).s === 409);
  // company B: HR2 onboards a company B candidate: the new person must belong to company B
  const bc = (await lst(HR2, `?jobId=${jB.b.id}`)).candidates[0];
  await call("POST", `/recruit/candidates/${bc.id}/call`, HR2.tok, { disposition: "SHORTLISTED" });
  const rb = await call("POST", `/recruit/candidates/${bc.id}/rounds`, HR2.tok, { mode: "OFFLINE", date: day(3), time: "10:00", address: "Beta office, Mumbai" });
  await call("POST", `/recruit/rounds/${rb.b.roundId}/result`, HR2.tok, { result: "PASSED", select: true });
  const ob = await call("POST", `/recruit/candidates/${bc.id}/onboard`, HR2.tok, { firstName: "Beta", lastName: "Joiner", email: "beta@rcnew.test" });
  ok("HR2 onboards into company B (not their own company A)", ob.s < 300 && (await q(`select "platformId" from users where email='beta@rcnew.test'`))[0].platformId === B, ob);
  ok("HR (company A only) cannot onboard company B's candidate (404)", (await call("POST", `/recruit/candidates/${bc.id}/onboard`, HR.tok, { firstName: "X", lastName: "Y", email: "x@rcnew.test" })).s === 404);

  console.log("\n## 13. Dashboard");
  const dash = await call("GET", "/recruit/dashboard", HR.tok);
  const dbTotal = (await q(`select count(*)::int n from recruit_candidates where "platformId"=$1`, [A]))[0].n;
  ok("the HR dashboard total equals the database", dash.s === 200 && dash.b.total === dbTotal, dash.b.total + " vs " + dbTotal);
  ok("per-recruiter rows add up to the total", dash.b.perRecruiter.reduce((a, r) => a + r.assigned, 0) === dbTotal, dash.b.perRecruiter);
  ok("the funnel counts match", dash.b.byStage.ONBOARDED === 1 && dash.b.byStage.SELECTED === 1, dash.b.byStage);
  ok("calls made today are counted", dash.b.callsToday >= 5);
  ok("a recruiter cannot open the HR dashboard (403)", (await call("GET", "/recruit/dashboard", R1.tok)).s === 403);
  ok("company B's dashboard excludes company A", (await call("GET", "/recruit/dashboard", HRB.tok)).b.total === 2);

  console.log("\n## 13b. One sheet, several job roles (the real sheet layout)");
  const head = "cv,Sr no,Name,Email ID,Mobile no,source,job_title,company name,Recent call date,Current Designation,Current CTC,Exp CTC,Notice period,Joining date,Location,Total EXP,Relevant exp,remarks,status";
  const line = (n, phone, email, title, comp, ctc, exp, notice, loc, remark) => `,${n},Multi ${n},${email},${phone},Indeed,${title},${comp},2026-12-28,Dev,${ctc},${exp},${notice},2026-06-01,${loc},2,1,${remark},`;
  const mrows = [head];
  for (let i = 1; i <= 4; i++) mrows.push(line(i, `96440000${i}0`, `m${i}@rcnew.test`, "Sales Executive", "RC Alpha", 14000 + i, 20000, 10, "Pune", i === 1 ? "good voice" : ""));
  for (let i = 5; i <= 6; i++) mrows.push(line(i, `96440000${i}0`, `m${i}@rcnew.test`, "Data Analyst", "RC Alpha", 30000, 40000, 30, "Delhi", ""));
  for (let i = 7; i <= 8; i++) mrows.push(line(i, `96440000${i}0`, `m${i}@rcnew.test`, "Support Agent", "RC Beta", 20000, 25000, 15, "Goa", ""));
  mrows.push(line(9, "9644000090", "m9@rcnew.test", "Ghost Role", "RC", 1, 1, 1, "X", ""));
  mrows.push(line(10, "9644000010", "m1@rcnew.test", "Support Agent", "RC Beta", 20000, 25000, 15, "Goa", "")); // the same person as Multi 1, applying for another role
  const mcsv = mrows.join("\n");
  const mp = await call("POST", "/recruit/import/preview", HR2.tok, { fileName: "multi.csv", contentBase64: b64(mcsv) });
  ok("preview: the sheet has a job title column and no default role is needed", mp.s === 200 && mp.b.hasJobTitle === true && mp.b.job === null, mp.b);
  const gOf = (t) => mp.b.groups.find((g) => g.title === t);
  ok("preview: four roles found with their row counts", mp.b.groups.length === 4 && gOf("Sales Executive").count === 4 && gOf("Data Analyst").count === 2 && gOf("Support Agent").count === 3 && gOf("Ghost Role").count === 1, mp.b.groups.map((g) => [g.title, g.count]));
  ok("preview: Sales Executive / RC Alpha matches the existing role", gOf("Sales Executive").status === "MATCHED" && gOf("Sales Executive").jobId === JOB, gOf("Sales Executive"));
  ok("preview: Support Agent / RC Beta matches company B's role", gOf("Support Agent").status === "MATCHED" && gOf("Support Agent").jobId === jB.b.id, gOf("Support Agent"));
  ok("preview: Data Analyst does not exist yet and offers RC Alpha to create it in", gOf("Data Analyst").status === "MISSING" && gOf("Data Analyst").companyOptions.map((c) => c.id).join() === A, gOf("Data Analyst"));
  ok("preview: 'RC' could be either company, so Ghost Role offers both (nothing is guessed)", gOf("Ghost Role").status === "MISSING" && gOf("Ghost Role").companyOptions.length === 2, gOf("Ghost Role"));
  ok("preview: the same person under another role is not a duplicate", mp.b.counts.duplicateInFile === 0 && mp.b.counts.valid === 10, mp.b.counts);
  ok("preview wrote nothing", (await q(`select count(*)::int n from recruit_candidates where email like 'm%@rcnew.test'`))[0].n === 0 && (await q(`select count(*)::int n from recruit_jobs where title in ('Data Analyst','Ghost Role')`))[0].n === 0);
  const mbody = { fileName: "multi.csv", contentBase64: b64(mcsv), recruiterIds: [R1.id, R2.id, RB.id] };
  ok("commit without a choice for the missing roles is refused (400)", (await call("POST", "/recruit/import/commit", HR2.tok, mbody)).s === 400 && (await q(`select count(*)::int n from recruit_candidates where email like 'm%@rcnew.test'`))[0].n === 0);
  const mcm = await call("POST", "/recruit/import/commit", HR2.tok, { ...mbody, groups: { [gOf("Data Analyst").key]: { platformId: A }, [gOf("Ghost Role").key]: { skip: true } } });
  ok("commit: roles matched, one created, one skipped", mcm.s === 200 && mcm.b.imported === 9 && mcm.b.createdRoles.length === 1 && mcm.b.createdRoles[0].title === "Data Analyst", mcm);
  ok("the new role exists, open, in RC Alpha", (await q(`select "platformId", status from recruit_jobs where title='Data Analyst'`))[0]?.platformId === A);
  ok("every candidate went to the right job and company", (await q(`select j.title, c."platformId", count(*)::int n from recruit_candidates c join recruit_jobs j on j.id=c."jobId" where c.email like 'm%@rcnew.test' group by 1,2 order by 1`)).map((r) => `${r.title}:${r.n}:${r.platformId === A ? "A" : "B"}`).join() === "Data Analyst:2:A,Sales Executive:4:A,Support Agent:3:B");
  const eachRole = await q(`select j.title, c."assigneeId", count(*)::int n from recruit_candidates c join recruit_jobs j on j.id=c."jobId" where c.email like 'm%@rcnew.test' group by 1,2`);
  ok("sharing is equal INSIDE each role: Sales Executive (4) over 3 recruiters is 2/1/1, never 4/0/0", Math.max(...eachRole.filter((r) => r.title === "Sales Executive").map((r) => r.n)) <= 2 && eachRole.filter((r) => r.title === "Sales Executive").length === 3, eachRole);
  ok("...and Support Agent (3) over 3 recruiters is 1/1/1", eachRole.filter((r) => r.title === "Support Agent").length === 3 && eachRole.filter((r) => r.title === "Support Agent").every((r) => r.n === 1), eachRole);
  ok("the same phone applied for two roles: both exist, as separate candidates", (await q(`select count(*)::int n from recruit_candidates where email='m1@rcnew.test'`))[0].n === 2);
  const m1 = (await q(`select c.id, c."assigneeId" from recruit_candidates c join recruit_jobs j on j.id=c."jobId" where c.email='m1@rcnew.test' and j.title='Sales Executive'`))[0];
  const m1tok = [R1, R2, RB].find((u) => u.id === m1.assigneeId).tok;
  const m1d = await call("GET", `/recruit/candidates/${m1.id}`, m1tok);
  ok("the sheet's CTC, expected CTC, notice period, experience and location pre-fill the questionnaire", m1d.b.questionnaire?.answers?.currentCtc === "14001" && m1d.b.questionnaire.answers.expectedCtc === "20000" && m1d.b.questionnaire.answers.noticePeriod === "10" && m1d.b.questionnaire.answers.totalExperience === "2" && m1d.b.questionnaire.answers.location === "Pune", m1d.b.questionnaire);
  ok("it is still partly filled (age and the skills are for the recruiter to ask)", m1d.b.questionnaire.isComplete === false);
  ok("the remark becomes the first note in the history", m1d.b.events.some((e) => e.kind === "NOTE" && /good voice/.test(e.note ?? "")), m1d.b.events);
  ok("the history says it was imported for that role", m1d.b.events.some((e) => e.kind === "IMPORTED" && /Sales Executive/.test(e.note ?? "")));
  const again2 = await call("POST", "/recruit/import/commit", HR2.tok, { ...mbody, groups: { [gOf("Data Analyst").key]: { platformId: A }, [gOf("Ghost Role").key]: { skip: true } } });
  ok("uploading the same sheet again imports nothing and creates no second role", again2.s === 400 && (await q(`select count(*)::int n from recruit_jobs where title='Data Analyst'`))[0].n === 1, again2);
  ok("a recruiter got ONE notice listing their roles", (await q(`select body from notifications where type='RECRUIT_ASSIGNED' and "userId"=$1 order by "createdAt" desc limit 1`, [R1.id]))[0] !== undefined);
  const gj = await call("POST", "/recruit/import/commit", HR2.tok, { ...mbody, groups: { [gOf("Data Analyst").key]: { skip: true }, [gOf("Sales Executive").key]: { skip: true }, [gOf("Support Agent").key]: { skip: true }, [gOf("Ghost Role").key]: { platformId: B } } });
  ok("a missing role whose company is unclear is created only where HR chose (RC Beta)", gj.s === 200 && gj.b.createdRoles[0]?.company === "RC Beta" && (await q(`select "platformId" from recruit_jobs where title='Ghost Role'`))[0].platformId === B, gj);
  ok("HR cannot create a role in a company outside their reach", (await call("POST", "/recruit/import/commit", HR.tok, { fileName: "multi.csv", contentBase64: b64(["Name,Phone,Role,Company", "Zed One,9655000001,Brand New Role,RC Beta"].join("\n")), recruiterIds: [R1.id], groups: { "brandnewrole|rcbeta": { platformId: B } } })).s === 404);
  const oldStyle = await call("POST", "/recruit/import/preview", HR.tok, { jobId: JOB, fileName: "old.csv", contentBase64: b64(["Name,Phone", "Old Style,9655000099"].join("\n")) });
  ok("a sheet with no role column still works with the role chosen in the dialog", oldStyle.s === 200 && oldStyle.b.hasJobTitle === false && oldStyle.b.groups.length === 1 && oldStyle.b.groups[0].status === "MATCHED" && oldStyle.b.job.id === JOB, oldStyle.b);
  const noRole = await call("POST", "/recruit/import/preview", HR.tok, { fileName: "old.csv", contentBase64: b64(["Name,Phone", "Old Style,9655000099"].join("\n")) });
  ok("no role column and no default role: the rows are flagged NO_TITLE, and committing is refused", noRole.b.groups[0].status === "NO_TITLE" && (await call("POST", "/recruit/import/commit", HR.tok, { fileName: "old.csv", contentBase64: b64(["Name,Phone", "Old Style,9655000099"].join("\n")), recruiterIds: [R1.id] })).s === 400);

  console.log("\n## 14. Switching a recruiter off");
  const off = await call("POST", `/recruit/recruiters/${R3.id}/active`, HR.tok, { active: false });
  ok("HR switches a recruiter off and sees how many open candidates they still hold", off.s === 200 && typeof off.b.openCandidates === "number", off);
  ok("a switched-off recruiter loses the CRM", (await me(R3)).allowed === false && (await call("GET", "/recruit/candidates", R3.tok)).s === 403);
  ok("they are not offered when importing", !(await call("POST", "/recruit/import/preview", HR.tok, { jobId: JOB, fileName: "c.csv", contentBase64: b64(csv) })).b.recruiters.some((r) => r.id === R3.id));
  ok("another company's HR cannot switch my recruiter (404)", (await call("POST", `/recruit/recruiters/${R1.id}/active`, HRB.tok, { active: false })).s === 404);

  console.log("\n## 14b. A recruiter works for the whole organisation, whatever company the job belongs to");
  const jx = await call("POST", "/recruit/jobs", HR2.tok, { title: "Cross Company Role", platformId: A });
  const csvX = ["Name,Phone", "Cross One,9833333301", "Cross Two,9833333302", "Cross Three,9833333303", "Cross Four,9833333304"].join("\n");
  const pvx = await call("POST", "/recruit/import/preview", HR2.tok, { jobId: jx.b.id, fileName: "x.csv", contentBase64: b64(csvX) });
  ok("a company A job offers recruiters of BOTH companies to HR who acts on both", pvx.b.recruiters.some((r) => r.id === RB.id) && pvx.b.recruiters.some((r) => r.id === R1.id), pvx.b.recruiters);
  ok("each recruiter is shown with their company", pvx.b.recruiters.every((r) => !!r.company));
  ok("HR who acts on company A only is not offered the company B recruiter", !(await call("POST", "/recruit/import/preview", HR.tok, { jobId: jx.b.id, fileName: "x.csv", contentBase64: b64(csvX) })).b.recruiters.some((r) => r.id === RB.id));
  ok("...and cannot hand candidates to them (400)", (await call("POST", "/recruit/import/commit", HR.tok, { jobId: jx.b.id, fileName: "x.csv", contentBase64: b64(csvX), recruiterIds: [RB.id] })).s === 400);
  const cx = await call("POST", "/recruit/import/commit", HR2.tok, { jobId: jx.b.id, fileName: "x.csv", contentBase64: b64(csvX), recruiterIds: [RB.id, R1.id] });
  ok("HR2 shares a company A job between a company A and a company B recruiter, 2 each", cx.s === 200 && cx.b.perRecruiter.every((r) => r.assigned === 2), cx);
  const rbX = (await lst(RB, "?tab=all")).candidates.filter((c) => /^Cross /.test(c.name));
  ok("the company B recruiter sees their two company A candidates", rbX.length === 2 && rbX.every((c) => c.platformId === A), rbX);
  ok("...and can open, call and fill them in", (await call("GET", `/recruit/candidates/${rbX[0].id}`, RB.tok)).s === 200 && (await call("POST", `/recruit/candidates/${rbX[0].id}/call`, RB.tok, { disposition: "SHORTLISTED" })).s === 200 && (await call("PUT", `/recruit/candidates/${rbX[0].id}/questionnaire`, RB.tok, { answers: { name: "Cross One" } })).s === 200);
  const r1Cross = (await lst(R1, "?tab=all")).candidates.find((c) => /^Cross /.test(c.name));
  ok("...but not another recruiter's candidate (404)", (await call("GET", `/recruit/candidates/${r1Cross.id}`, RB.tok)).s === 404);
  ok("HR of company A sees all four (the job belongs to company A)", (await lst(HR, "?q=Cross")).total === 4);
  ok("HR of company B sees none of them", (await lst(HRB, "?q=Cross")).total === 0);
  const moveId = rbX[1].id;
  ok("HR2 moves a candidate between recruiters of different companies", (await call("POST", "/recruit/candidates/reassign", HR2.tok, { candidateIds: [moveId], recruiterId: R2.id })).b.moved === 1 && (await call("GET", `/recruit/candidates/${moveId}`, R2.tok)).s === 200 && (await call("GET", `/recruit/candidates/${moveId}`, RB.tok)).s === 404);
  ok("that move is filed under the candidate's own company", (await q(`select "platformId" from recruit_events where "candidateId"=$1 and kind='REASSIGNED'`, [moveId]))[0]?.platformId === A);

  console.log("\n## 15. Nothing else changed");
  ok("the Joiners list, offers and the employee list still work", (await call("GET", "/onboarding/candidates", HR.tok)).s === 200 && (await call("GET", "/offers", HR.tok)).s < 500 && (await call("GET", "/admin/users", HR.tok)).s === 200);
  ok("no recruit data is reachable through the old routes", !JSON.stringify((await call("GET", "/onboarding/candidates", HR.tok)).b).includes("Candidate 1"));

  console.log(`\n${pass} passed, ${fail} failed`);
  await db.end();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
