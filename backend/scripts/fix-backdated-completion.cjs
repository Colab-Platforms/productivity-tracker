// Correct the COMPLETION TIME of tasks that were entered late ("Add Previous Day's Tasks") for ONE named person.
//
// Why: before 2026-12-10 a finished task entered for an earlier day got completedAt = the moment it was typed in, so completion-based reports and the
// hourly view put it on the entry day. New tasks are already stored correctly; this fixes the existing ones.
//
// What it changes (and nothing else): daily_tasks.completedAt of the person's late-submitted COMPLETED tasks whose completion day (company time zone) is
// AFTER the task's work date -> work date at 12:00 UTC (the same value the application now writes). It never touches: the work date, createdAt (the real
// entry time), approvalStatus / approvedAt / approvedById, ratings, status, text, or anyone else's rows.
//
// DRY RUN BY DEFAULT (read only, prints every task). --apply writes in ONE transaction after saving a JSON backup of the affected rows and adds one audit line.
// The database comes from FIX_DB_URL (never read from .env by this script). --apply on the live database also needs --allow-live and the owner's approval.
//
//   FIX_DB_URL=... node scripts/fix-backdated-completion.cjs --code=CP-04 --first=Rhea --last=Chheda [--apply] [--allow-live]
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const B = path.join(__dirname, "..", "node_modules") + path.sep;
const { Client } = require(B + "pg");

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const argv = (n) => (args.find((a) => a.startsWith(n + "=")) || "").slice(n.length + 1);
const APPLY = flag("--apply");
const CODE = argv("--code"), FIRST = argv("--first"), LAST = argv("--last");

const norm = (h) => (h || "").toLowerCase().replace("-pooler", "");
function liveHosts() {
  try {
    const env = fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8");
    return env.split(/\r?\n/).filter((l) => l.startsWith("DATABASE_URL=") || l.startsWith("DIRECT_URL=")).map((l) => norm(new URL(l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")).host));
  } catch { return []; }
}
const ymd = (d) => d.toISOString().slice(0, 10);

(async () => {
  if (!CODE || !FIRST || !LAST) throw new Error("Give --code, --first and --last (matched together, so a reused ID can never hit somebody else).");
  const url = process.env.FIX_DB_URL;
  if (!url) throw new Error("Set FIX_DB_URL (the database to read or change).");
  const host = new URL(url).host;
  const isLive = liveHosts().includes(norm(host));
  if (isLive && APPLY && !flag("--allow-live")) throw new Error("REFUSING: FIX_DB_URL is the live database. --apply needs --allow-live and the owner's approval.");
  console.log(`database: ${isLive ? "LIVE" : "not live"} (${host.slice(0, 24)})  mode: ${APPLY ? "APPLY" : "DRY RUN (nothing is written)"}\n`);

  const db = new Client({ connectionString: url }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const who = await q(`select u.id, u."platformId", u."firstName", u."lastName", u."employeeCode", u.status::text status, p.timezone from users u join platforms p on p.id = u."platformId" where u."employeeCode" = $1`, [CODE]);
  if (who.length !== 1) throw new Error(`Expected exactly one account with ID ${CODE}, found ${who.length}.`);
  const u = who[0];
  if (u.firstName !== FIRST || u.lastName !== LAST) throw new Error(`ID ${CODE} belongs to "${u.firstName} ${u.lastName}", not "${FIRST} ${LAST}". Nothing done.`);
  console.log(`person: ${u.firstName} ${u.lastName} (${u.employeeCode}), status ${u.status}, time zone ${u.timezone}\n`);

  // Only tasks that were entered late (they have a late record), finished, and whose completion day is after the work day.
  const rows = await q(
    `select t.id, t.title, to_char(t.date,'YYYY-MM-DD') as work_day, t."createdAt", t."completedAt", t."approvedAt", t."approvalStatus"::text appr, t.status::text status,
            to_char(t."completedAt" at time zone $2, 'YYYY-MM-DD') as done_day
       from daily_tasks t join task_late_details l on l."taskId" = t.id
      where t."userId" = $1 and t.status = 'COMPLETED' and t."completedAt" is not null
      order by t.date, t."createdAt"`, [u.id, u.timezone]);
  const todo = rows.filter((r) => r.done_day > r.work_day);
  const fine = rows.length - todo.length;
  console.log(`late-entered finished tasks of this person: ${rows.length}   already correct: ${fine}   to correct: ${todo.length}\n`);
  console.log("work date   completed now (company day)   will become          entered at (kept)            approved at (kept)         title");
  for (const r of todo) {
    const [yy, mm, dd] = r.work_day.split("-").map(Number); const target = new Date(Date.UTC(yy, mm - 1, dd, 12, 0, 0));
    r.target = target;
    console.log(`${r.work_day}  ${r.done_day}                 ${target.toISOString().slice(0, 16)}Z  ${r.createdAt.toISOString().slice(0, 16)}Z  ${r.approvedAt ? r.approvedAt.toISOString().slice(0, 16) + "Z" : "(not approved)      "}  ${String(r.title).slice(0, 40)}`);
  }
  const others = await q(`select count(*)::int n from daily_tasks where "userId" <> $1 and "completedAt" is not null`, [u.id]);
  console.log(`\nother people's completed tasks (will not be touched): ${others[0].n}`);
  if (!todo.length) { console.log("Nothing to do."); await db.end(); return; }
  if (!APPLY) { console.log(`\nDRY RUN ONLY. Re-run with --apply (and, for live, --allow-live) after approval. A backup file is written first.`); await db.end(); return; }

  const dir = path.join(os.homedir(), "productivity-backups"); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `backdated-completion-${CODE}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(await q(`select * from daily_tasks where id = any($1)`, [todo.map((r) => r.id)]), null, 2), { flag: "wx" });
  console.log(`\nbackup of the affected rows: ${file}`);

  await db.query("begin");
  try {
    let n = 0;
    for (const r of todo) {
      const res = await db.query(`update daily_tasks set "completedAt" = $2 where id = $1 and "userId" = $3 and "completedAt" = $4`, [r.id, r.target, u.id, r.completedAt]);
      n += res.rowCount;
    }
    if (n !== todo.length) throw new Error(`Expected ${todo.length} updates, did ${n}.`);
    await db.query(
      `insert into audit_logs (id,"platformId","actorId",method,path,status,module,action,"recordType","recordId","targetUserId",summary,after,"createdAt") values (gen_random_uuid(),$1,null,'SCRIPT','/scripts/fix-backdated-completion',200,'Tasks','UPDATE','DailyTask',$2::text,$3::uuid,$4,$5::jsonb,now())`,
      [u.platformId, u.id, u.id, `Completion time of ${n} late-entered task(s) of ${u.firstName} ${u.lastName} (${u.employeeCode}) moved to each task's own work date; work dates, entry times and approvals unchanged`, JSON.stringify({ tasks: todo.map((r) => r.id), backup: file })],
    );
    await db.query("commit");
    console.log(`DONE: ${n} task(s) corrected.`);
  } catch (e) { await db.query("rollback").catch(() => {}); console.log("ROLLED BACK:", e.message); process.exit(1); }
  await db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
