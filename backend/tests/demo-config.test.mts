// The embedded demo refuses unsafe settings (pure rules, no database).
import { embeddedDemoConfig } from "../src/lib/demoContext.js";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x))); };
const live = "postgresql://owner:ownerpw@ep-live.neon.tech/neondb?sslmode=require";
const base = { DATABASE_URL: live, DIRECT_URL: live, JWT_SECRET: "live-secret-0123456789abcdef", DEMO_JWT_SECRET: "demo-secret-0123456789abcdef" } as NodeJS.ProcessEnv;
const cfg = (e: Record<string, string>) => embeddedDemoConfig({ ...base, ...e });
ok("nothing set: not configured", cfg({ DEMO_JWT_SECRET: "" }).ok === false && (cfg({ DEMO_JWT_SECRET: "" }) as { problem: string }).problem === "not configured");
ok("a separate database is accepted", cfg({ DEMO_DATABASE_URL: "postgresql://u:p@ep-demo.neon.tech/hrms_demo" }).ok === true);
ok("the demo area inside the live database, with its own login and schema: accepted", cfg({ DEMO_DATABASE_URL: "postgresql://demo_app:pw@ep-live.neon.tech/neondb?schema=demo" }).ok === true);
ok("exactly the live address: refused", cfg({ DEMO_DATABASE_URL: live }).ok === false);
ok("live database, live login, own schema: refused (must use its own login)", cfg({ DEMO_DATABASE_URL: "postgresql://owner:other@ep-live.neon.tech/neondb?schema=demo" }).ok === false);
ok("live database, own login, no schema: refused", cfg({ DEMO_DATABASE_URL: "postgresql://demo_app:pw@ep-live.neon.tech/neondb" }).ok === false);
ok("live database, own login, schema public: refused", cfg({ DEMO_DATABASE_URL: "postgresql://demo_app:pw@ep-live.neon.tech/neondb?schema=public" }).ok === false);
ok("same secret as the live one: refused", cfg({ DEMO_DATABASE_URL: "postgresql://u:p@x/hrms_demo", DEMO_JWT_SECRET: base.JWT_SECRET! }).ok === false);
ok("a short secret: refused", cfg({ DEMO_DATABASE_URL: "postgresql://u:p@x/hrms_demo", DEMO_JWT_SECRET: "short" }).ok === false);
ok("only one of the two settings: refused with a reason", cfg({ DEMO_DATABASE_URL: "postgresql://u:p@x/hrms_demo", DEMO_JWT_SECRET: "" }).ok === false);
ok("the stand-alone demo flag cannot be mixed in", cfg({ DEMO_DATABASE_URL: "postgresql://u:p@x/hrms_demo", DEMO_MODE: "true" }).ok === false);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
