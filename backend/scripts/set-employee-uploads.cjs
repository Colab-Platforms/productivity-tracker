// Let employees upload their own standard documents (Aadhaar, PAN, photograph, degree certificate, bank proof, relieving letter AND resume).
// Changes ONLY the "Uploaded by" setting of those requirements (uploadedByEmployee = true) and the old Resume help text. No document, status, file,
// person or other requirement is touched; "Employment contract" stays HR-uploaded. Run it again and nothing changes.
//
// DRY RUN BY DEFAULT: prints what would change and writes nothing. --apply writes in ONE transaction with one audit line per company.
// The database comes from REQ_DB_URL (never .env). The live database is refused unless --allow-live is also given (owner approval only).
//   REQ_DB_URL=... node scripts/set-employee-uploads.cjs [--apply] [--allow-live]
const fs = require("node:fs"), path = require("node:path");
const { Client } = require(path.join(__dirname, "..", "node_modules", "pg"));
const args = process.argv.slice(2), APPLY = args.includes("--apply");
const LABELS = ["Aadhaar card", "PAN card", "Passport photograph", "Highest degree certificate", "Cancelled cheque or bank passbook", "Relieving letter from previous employer", "Resume"];
const OLD_RESUME_HELP = /^Uploaded by HR/i;
const norm = (h) => (h || "").toLowerCase().replace("-pooler", "");
function liveHosts() { try { return fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8").split(/\r?\n/).filter((l) => /^(DATABASE_URL|DIRECT_URL)=/.test(l)).map((l) => norm(new URL(l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")).host)); } catch { return []; } }
(async () => {
  const url = process.env.REQ_DB_URL; if (!url) throw new Error("Set REQ_DB_URL (the database to change).");
  const host = new URL(url).host, live = liveHosts().includes(norm(host));
  if (live && !args.includes("--allow-live")) throw new Error("REFUSING: REQ_DB_URL is the live database. Needs --allow-live and the owner's approval.");
  console.log(`database: ${live ? "LIVE" : "not live"} (${host.slice(0, 24)})  mode: ${APPLY ? "APPLY" : "DRY RUN"}\n`);
  const db = new Client({ connectionString: url }); await db.connect();
  const rows = (await db.query(`select r.id, r.label, r."helpText", r."uploadedByEmployee" emp, r."platformId", p.name company from document_requirements r join platforms p on p.id=r."platformId" where r."isActive" and r.label = any($1) order by p.name, r."sortOrder"`, [LABELS])).rows;
  const change = rows.filter((r) => !r.emp || (r.label === "Resume" && OLD_RESUME_HELP.test(r.helpText ?? "")));
  const byCo = new Map(); for (const r of change) byCo.set(r.company, [...(byCo.get(r.company) ?? []), r]);
  for (const [co, list] of byCo) console.log(`~ ${co}: ${list.map((r) => r.label).join(", ")}`);
  console.log(`\n${change.length} requirement(s) in ${byCo.size} company(ies) would change; ${rows.length - change.length} already fine.`);
  if (!APPLY) { console.log("DRY RUN: nothing was written."); await db.end(); return; }
  try {
    await db.query("begin");
    for (const r of change) await db.query(`update document_requirements set "uploadedByEmployee"=true, "helpText"=case when label='Resume' and "helpText" ~* '^Uploaded by HR' then 'Your latest resume (PDF or Word)' else "helpText" end, "updatedAt"=now() where id=$1`, [r.id]);
    for (const [co, list] of byCo) await db.query(`insert into audit_logs (id,"platformId","actorId",method,path,status,module,action,"recordType",summary,after,"createdAt") values (gen_random_uuid(),$1,null,'SCRIPT','/scripts/set-employee-uploads',200,'Documents','UPDATE','DocumentRequirement',$2,$3::jsonb,now())`, [list[0].platformId, `Employees can now upload: ${list.map((r) => r.label).join(", ")} (${co})`, JSON.stringify({ labels: list.map((r) => r.label) })]);
    await db.query("commit"); console.log(`DONE: ${change.length} requirement(s) updated.`);
  } catch (e) { await db.query("rollback").catch(() => {}); console.log("ROLLED BACK:", e.message); process.exit(1); }
  await db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
