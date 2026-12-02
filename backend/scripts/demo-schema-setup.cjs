// Creates the demo's private area INSIDE an existing database: a schema called "demo" and a database login "demo_app" that can only work in that schema.
//
//   dry run (default, changes nothing):  ADMIN_DB_URL=<the owner connection string> node scripts/demo-schema-setup.cjs
//   do it:                               ADMIN_DB_URL=<...> node scripts/demo-schema-setup.cjs --apply
//
// Why a separate login: the demo's raw SQL then lands in the demo schema by the DATABASE's own rule (the login's default search path), and the login has NO rights on the
// live tables, so even a bug in the application could not read or change live data. The login's password is made here (random) and printed ONCE with the exact
// DEMO_DATABASE_URL to give the server; nothing is written to any file. Reads ONLY ADMIN_DB_URL (never .env). Refuses if the login or schema already exists.
// After this: run the migrations as the demo login, then the demo seed (the commands are printed).
const { Client } = require("pg");
const { randomBytes } = require("node:crypto");
const url = process.env.ADMIN_DB_URL;
const apply = process.argv.includes("--apply");
if (!url) { console.error("Set ADMIN_DB_URL to the owner connection string of the database that should carry the demo schema."); process.exit(1); }
const SCHEMA = "demo", ROLE = "demo_app";
(async () => {
  const u = new URL(url);
  const c = new Client({ connectionString: url, ssl: /sslmode=require|neon\.tech/.test(url) ? { rejectUnauthorized: false } : undefined });
  await c.connect();
  const db = (await c.query("select current_database() d, current_user u")).rows[0];
  const roleExists = (await c.query("select 1 from pg_roles where rolname = $1", [ROLE])).rowCount > 0;
  const schemaExists = (await c.query("select 1 from information_schema.schemata where schema_name = $1", [SCHEMA])).rowCount > 0;
  console.log(`Database "${db.d}" as "${db.u}" on ${u.hostname}`);
  console.log(`  login "${ROLE}": ${roleExists ? "ALREADY EXISTS" : "will be created"}`);
  console.log(`  schema "${SCHEMA}": ${schemaExists ? "ALREADY EXISTS" : "will be created"}`);
  if (roleExists || schemaExists) { console.error("REFUSED: it already exists. Nothing was changed."); await c.end(); process.exit(1); }
  const password = randomBytes(18).toString("base64url");
  const steps = [
    `create role ${ROLE} login password '<random>'`,
    `create schema ${SCHEMA}`,
    `grant usage, create on schema ${SCHEMA} to ${ROLE}`,
    `alter role ${ROLE} set search_path = ${SCHEMA}`,
    `revoke all on schema public from ${ROLE}`,
  ];
  console.log("\nSteps:\n  " + steps.join("\n  "));
  if (!apply) { console.log("\nDry run: nothing was changed. Add --apply to do it."); await c.end(); return; }
  await c.query("begin");
  try {
    await c.query(`create role ${ROLE} login password '${password}'`);
    await c.query(`create schema ${SCHEMA}`);
    await c.query(`grant usage, create on schema ${SCHEMA} to ${ROLE}`);
    await c.query(`alter role ${ROLE} set search_path = ${SCHEMA}`);
    await c.query(`revoke all on schema public from ${ROLE}`).catch(() => {});
    await c.query("commit");
  } catch (e) { await c.query("rollback"); console.error("Failed, rolled back:", e.message); await c.end(); process.exit(1); }
  const check = (await c.query("select has_table_privilege($1, 'public.users', 'SELECT') as can_read_live", [ROLE])).rows[0];
  console.log(`\nDone. The demo login can read the live users table: ${check.can_read_live} (must be false).`);
  const demoUrl = new URL(url);
  demoUrl.username = ROLE; demoUrl.password = password; demoUrl.search = ""; demoUrl.searchParams.set("schema", SCHEMA);
  if (/sslmode/.test(url)) demoUrl.searchParams.set("sslmode", new URL(url).searchParams.get("sslmode"));
  console.log("\nDEMO_DATABASE_URL (shown once, keep it secret):\n" + demoUrl.toString());
  console.log("\nNext, from backend/ (use the URL above):\n  DIRECT_URL=<it> DATABASE_URL=<it> npx prisma migrate deploy\n  DEMO_DATABASE_URL=<it> npx tsx scripts/demo-seed.ts\nThen on the host set DEMO_DATABASE_URL=<it> and DEMO_JWT_SECRET=<a new long random value>, and redeploy.");
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
