// Every column of an imported sheet is kept on the candidate (migration 20261230100000_recruit_sheet_data).
//   node tests/recruit-sheetdata.test.cjs before   (database WITHOUT the column: import still works, nothing is kept, nothing breaks)
//   node tests/recruit-sheetdata.test.cjs after    (database WITH the column)
// Needs the users made by recruit-crm.test.cjs (RC-HR, RC-R1...). Disposable database only.
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const { Client } = require("pg");
const API = process.env.TEST_API ?? "http://localhost:5002/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const MODE = process.argv[2] ?? "after";
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 400))); };
const b64 = (s) => Buffer.from(s).toString("base64");
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const login = async (c) => (await call("POST", "/auth/login", null, { email: c, password: "Recruit@12345678" })).b.token;
  const HR = await login("RC-HR"), R1 = (await db.query(`select id from users where "employeeCode"='RC-R1'`)).rows[0].id;
  const job = (await call("GET", "/recruit/jobs", HR)).b.jobs.find((j) => j.title === "Sales Executive");
  const tag = Date.now() % 1000000;
  const head = "cv ,Sr no ,Name,Email ID,Mobile no ,source ,job_title,company name,Recent call date,Current Designation,Current CTC,Exp CTC,Notice period,Joining date,Location,Total EXP,Relevant exp,remarks,status ,Extra Thing,Extra Thing";
  const csv = [head, `,7,Sheet ${tag},sd${tag}@rcnew.test,9${String(tag).padStart(6, "0")}11,Indeed,Sales Executive,RC Alpha,2026-12-28,Team Lead,14000,20000,10,2026-06-01,Pune,3,2,good voice,Hot,first,second`, `,8,Sheet ${tag}b,sd${tag}b@rcnew.test,9${String(tag).padStart(6, "0")}22,Referral,Sales Executive,RC Alpha,,,,,,,,,,,,,`].join("\n");
  const pv = await call("POST", "/recruit/import/preview", HR, { fileName: "s.csv", contentBase64: b64(csv) });
  ok("preview counts the columns of the file", pv.s === 200 && pv.b.columnsInFile === 21, pv.b.columnsInFile);
  ok(`preview says whether every column will be kept (${MODE})`, pv.b.keepsAllColumns === (MODE === "after"), pv.b.keepsAllColumns);
  const cm = await call("POST", "/recruit/import/commit", HR, { fileName: "s.csv", contentBase64: b64(csv), recruiterIds: [R1] });
  ok("the import works in both states", cm.s === 200 && cm.b.imported === 2, cm);
  const cand = (await db.query(`select id from recruit_candidates where email=$1`, [`sd${tag}@rcnew.test`])).rows[0];
  const d = await call("GET", `/recruit/candidates/${cand.id}`, HR);
  ok("the candidate opens normally", d.s === 200);
  if (MODE === "before") {
    ok("no sheet data is returned or stored before the column exists", d.b.sheet === null, d.b.sheet);
    ok("the questionnaire pre-fill still works", d.b.questionnaire?.answers?.currentCtc === "14000");
  } else {
    const s = d.b.sheet ?? {};
    ok("every non-empty column is kept under its own heading", s["source"] === "Indeed" && s["Current Designation"] === "Team Lead" && s["Relevant exp"] === "2" && s["status"] === "Hot" && s["Sr no"] === "7" && s["Recent call date"] === "2026-12-28" && s["Joining date"] === "2026-06-01" && s["remarks"] === "good voice" && s["job_title"] === "Sales Executive" && s["company name"] === "RC Alpha" && s["Current CTC"] === "14000", s);
    ok("a repeated heading is kept, not overwritten", s["Extra Thing"] === "first" && s["Extra Thing (2)"] === "second", s);
    ok("empty cells are not stored", !("cv" in s), s);
    ok("19 + 2 columns minus the empty cv = 20 entries", Object.keys(s).length === 20, Object.keys(s).length);
    const d2 = await call("GET", `/recruit/candidates/${(await db.query(`select id from recruit_candidates where email=$1`, [`sd${tag}b@rcnew.test`])).rows[0].id}`, HR);
    ok("a row with few values keeps only those", d2.b.sheet && d2.b.sheet["source"] === "Referral" && Object.keys(d2.b.sheet).length < 10, d2.b.sheet);
    const R1tok = await login("RC-R1");
    ok("the assigned recruiter sees it; it is part of their candidate", (await call("GET", `/recruit/candidates/${cand.id}`, R1tok)).b.sheet?.source === "Indeed");
    ok("another recruiter does not get the candidate at all (404)", (await call("GET", `/recruit/candidates/${cand.id}`, await login("RC-R2"))).s === 404);
    ok("candidates added before the column (or by hand) show none", (await call("GET", `/recruit/candidates/${(await db.query(`select id from recruit_candidates where "sheetData" is null limit 1`)).rows[0]?.id}`, HR)).b.sheet === null);
  }
  await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
