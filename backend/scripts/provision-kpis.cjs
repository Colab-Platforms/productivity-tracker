// Give the six content-creation KPIs to Devashree Vora (AI-10, Avatar India). No numeric target or quantity is attached to any of them.
// Creates the KPI definitions in her company if they do not exist yet (re-using any that do) and assigns them to her. Nothing else changes: not her
// role, designation, tasks, ratings or history. Run it again and nothing is duplicated.
//
// DRY RUN BY DEFAULT: prints what it would do and writes nothing. Add --apply to write (one transaction, all or nothing).
// The database comes from KPI_DB_URL (never from .env). The live database is refused unless --allow-live is also given; do that ONLY with the owner's
// explicit approval, and only after migration 20261203100000_kpi_management has been applied there.
//
//   KPI_DB_URL=... node scripts/provision-kpis.cjs [--apply] [--allow-live]
const fs = require("node:fs"), path = require("node:path");
const B = path.join(__dirname, "..", "node_modules") + path.sep;
const { Client } = require(B + "pg");

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const APPLY = flag("--apply");

// Matched by employee ID AND name AND status, so a changed or reused ID can never give the KPIs to somebody else.
const TARGET = { code: "AI-10", first: "Devashree", last: "Vora" };
const KPIS = [
  ["Content Research", "DAILY"],
  ["Static Post & Carousel Creation", "DAILY"],
  ["Reel Creation", "AS_SCHEDULED"],
  ["Social Media Posting", "DAILY"],
  ["Story Posting", "DAILY"],
  ["Caption and Hashtag Preparation", "DAILY"],
];

const norm = (h) => (h || "").toLowerCase().replace("-pooler", "");
function liveHosts() {
  try {
    const env = fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8");
    return env.split(/\r?\n/).filter((l) => l.startsWith("DATABASE_URL=") || l.startsWith("DIRECT_URL=")).map((l) => norm(new URL(l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")).host));
  } catch { return []; }
}

(async () => {
  const url = process.env.KPI_DB_URL;
  if (!url) throw new Error("Set KPI_DB_URL (the database to change).");
  const host = new URL(url).host;
  const isLive = liveHosts().includes(norm(host));
  if (isLive && !flag("--allow-live")) throw new Error("REFUSING: KPI_DB_URL is the live database. Needs --allow-live and the owner's approval.");
  console.log(`database: ${isLive ? "LIVE" : "not live"} (${host.slice(0, 24)})  mode: ${APPLY ? "APPLY" : "DRY RUN"}\n`);

  const db = new Client({ connectionString: url }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const problems = [];

  for (const t of ["kpi_definitions", "kpi_assignments"]) if (!(await q(`select to_regclass($1) t`, [t]))[0].t) problems.push(`the table ${t} does not exist (apply migration 20261203100000_kpi_management first)`);
  const u = await q(`select u.id, u."employeeCode", u."firstName", u."lastName", u.status::text status, u."platformId", p.name company from users u join platforms p on p.id=u."platformId" where u."employeeCode" = $1`, [TARGET.code]);
  if (u.length !== 1) problems.push(`${TARGET.code}: expected exactly one account, found ${u.length}`);
  else {
    const x = u[0];
    if (x.firstName.trim().toLowerCase() !== TARGET.first.toLowerCase() || x.lastName.trim().toLowerCase() !== TARGET.last.toLowerCase()) problems.push(`${TARGET.code}: the name is "${x.firstName} ${x.lastName}", expected "${TARGET.first} ${TARGET.last}"`);
    if (x.status !== "ACTIVE") problems.push(`${TARGET.code}: the account is ${x.status}, expected ACTIVE`);
  }
  if (problems.length) { console.log("STOP, nothing written:\n  - " + problems.join("\n  - ")); await db.end(); process.exit(1); }

  const me = u[0];
  const plan = [];
  for (const [name, freq] of KPIS) {
    const def = (await q(`select id, frequency, active from kpi_definitions where "platformId"=$1 and lower(name)=lower($2)`, [me.platformId, name]))[0];
    const asg = def ? (await q(`select id, active from kpi_assignments where "kpiId"=$1 and "userId"=$2`, [def.id, me.id]))[0] : null;
    if (def && def.frequency !== freq) { console.log(`! "${name}" already exists as ${def.frequency}, expected ${freq}: left as it is`); }
    plan.push({ name, freq, def, asg });
    console.log(`${def ? "=" : "+"} KPI "${name}" (${freq}): ${def ? "exists" : "create"}; ${asg ? (asg.active ? "already assigned" : "reactivate") : "assign"} to ${me.firstName} ${me.lastName} (${me.company})`);
  }
  if (!APPLY) { console.log("\nDRY RUN: nothing was written."); await db.end(); return; }

  try {
    await db.query("begin");
    let created = 0, assigned = 0;
    for (const p of plan) {
      let kid = p.def?.id;
      if (!kid) { kid = (await db.query(`insert into kpi_definitions ("platformId", name, frequency, description) values ($1,$2,$3,$4) returning id`, [me.platformId, p.name, p.freq, "Recurring duty. No numeric target."])).rows[0].id; created++; }
      if (!p.asg) { await db.query(`insert into kpi_assignments ("kpiId","userId") values ($1,$2)`, [kid, me.id]); assigned++; }
      else if (!p.asg.active) { await db.query(`update kpi_assignments set active=true, "updatedAt"=now() where id=$1`, [p.asg.id]); assigned++; }
    }
    await db.query(
      `insert into audit_logs (id,"platformId","actorId",method,path,status,module,action,"recordType","targetUserId",summary,after,"createdAt") values (gen_random_uuid(),$1,null,'SCRIPT','/scripts/provision-kpis',200,'KPI','UPDATE','Kpi',$2::uuid,$3,$4::jsonb,now())`,
      [me.platformId, me.id, `Assigned ${KPIS.length} KPIs to ${me.firstName} ${me.lastName} (${me.employeeCode}); ${created} KPI definition(s) created`, JSON.stringify({ kpis: KPIS.map((k) => k[0]) })],
    );
    await db.query("commit");
    console.log(`\nDONE: ${created} KPI(s) created, ${assigned} assignment(s) added or reactivated.`);
  } catch (e) { await db.query("rollback").catch(() => {}); console.log("ROLLED BACK:", e.message); await db.end(); process.exit(1); }
  await db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
