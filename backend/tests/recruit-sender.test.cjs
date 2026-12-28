// Choosing the business a candidate e-mail goes out under. Needs the test backend started WITH SMTP_FROM="Hiring <hr@verified-hrmsdomain.in>" and RESEND_API_KEY=re_fake
// (the send itself then fails at Resend, which is fine: the logged event records which sender was used), and the data left by recruit-crm.test.cjs.
//   TEST_DATABASE_URL=... TEST_API=http://localhost:5012/api node tests/recruit-sender.test.cjs
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const { Client } = require("pg");
const API = process.env.TEST_API ?? "http://localhost:5002/api";
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const login = async (c) => (await call("POST", "/auth/login", null, { email: c, password: "Recruit@12345678" })).b.token;
  const HR = await login("RC-HR"), R1 = await login("RC-R1");
  const cand = (await call("GET", "/recruit/candidates?tab=all&q=Candidate%201", HR)).b.candidates.find((c) => c.email);
  ok("a candidate with an e-mail exists", !!cand);
  const pv = await call("POST", `/recruit/candidates/${cand.id}/email/preview`, HR, { template: "REJECTED" });
  ok("the preview lists the companies as senders on the verified domain", pv.s === 200 && pv.b.senders.length >= 2 && pv.b.senders.every((s) => s.address.endsWith("@verified-hrmsdomain.in")), pv.b.senders);
  const own = pv.b.senders.find((s) => s.name === "RC Alpha");
  ok("the default sender is the candidate's own company", pv.b.defaultSenderId === own?.id && own.address === "rc-a@verified-hrmsdomain.in", pv.b);
  const beta = pv.b.senders.find((s) => s.name === "RC Beta");
  const body = { template: "REJECTED", subject: "About your application", body: "Dear candidate, thank you for your time with us. Regards." };
  ok("an unknown sender is refused (400)", (await call("POST", `/recruit/candidates/${cand.id}/email/send`, HR, { ...body, senderId: "11111111-1111-1111-1111-111111111111" })).s === 400);
  ok("free text as a sender is refused (400)", (await call("POST", `/recruit/candidates/${cand.id}/email/send`, HR, { ...body, senderId: "x@evil.com" })).s === 400);
  const s1 = await call("POST", `/recruit/candidates/${cand.id}/email/send`, HR, { ...body, senderId: beta.id });
  ok("sending under another company is accepted and logged with that sender", s1.s === 200 && (await db.query(`select data->>'from' f from recruit_events where "candidateId"=$1 and kind='EMAIL' order by "createdAt" desc limit 1`, [cand.id])).rows[0].f === "rc-b@verified-hrmsdomain.in", s1);
  const mine = (await call("GET", "/recruit/candidates?tab=all", R1)).b.candidates.find((c) => c.email);
  const pr = await call("POST", `/recruit/candidates/${mine.id}/email/preview`, R1, { template: "REJECTED" });
  ok("a recruiter gets the same sender choice", pr.s === 200 && pr.b.senders.length >= 2, pr);
  await db.end(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
