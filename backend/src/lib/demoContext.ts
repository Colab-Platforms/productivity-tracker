import { AsyncLocalStorage } from "node:async_hooks";

// The embedded demo (the /demo area of the live server). A request that arrives on /api/demo-app/... runs inside this context; ONLY inside it does
// `prisma` mean the DEMO database and do tokens use the DEMO secret. Live routes never enter it, so they can never reach demo data, and demo
// routes can never reach live data: the database client and the signing secret are both chosen from this one place.
const als = new AsyncLocalStorage<{ demo: true }>();

export const inDemoContext = () => als.getStore()?.demo === true;
export const runInDemo = <T>(fn: () => T): T => als.run({ demo: true }, fn);
/** Run `fn` as demo or live, depending on the flag (used by the socket layer, which learns it at sign-in). */
export const runAs = <T>(demo: boolean, fn: () => T): T => (demo ? als.run({ demo: true }, fn) : als.exit(fn));

/** The embedded demo exists only when all three settings are present AND the demo database is not the live one. */
export function embeddedDemoConfig(env: NodeJS.ProcessEnv = process.env): { ok: true; url: string } | { ok: false; problem: string } {
  const url = env.DEMO_DATABASE_URL, secret = env.DEMO_JWT_SECRET;
  if (!url && !secret) return { ok: false, problem: "not configured" };
  // DEMO_PASSWORD is optional: without it /demo opens straight into the demo; with it a sign-in form asks for it.
  if (!url || !secret) return { ok: false, problem: "DEMO_DATABASE_URL and DEMO_JWT_SECRET must both be set" };
  if (env.DEMO_MODE === "true") return { ok: false, problem: "DEMO_MODE=true is the stand-alone demo server; do not combine it with the embedded demo" };
  if (url === env.DATABASE_URL || url === env.DIRECT_URL) return { ok: false, problem: "DEMO_DATABASE_URL is the same as the live database: refusing" };
  // The demo may live INSIDE the live database, but only as its own schema reached through its own database login (a role that has no rights on the live tables).
  // Same database + same login, or a schema that is "public", is refused: that would let demo code reach live tables.
  const d = parts(url), l = parts(env.DATABASE_URL ?? "");
  if (!d) return { ok: false, problem: "DEMO_DATABASE_URL is not a valid connection address" };
  if (l && d.host === l.host && d.db === l.db) {
    if (!d.schema || d.schema.toLowerCase() === "public") return { ok: false, problem: "the demo is in the live database, so DEMO_DATABASE_URL must name its own schema (?schema=demo), never public: refusing" };
    if (d.user === l.user) return { ok: false, problem: "the demo is in the live database, so it must use its OWN database login (not the live one): refusing" };
  }
  if (secret === env.JWT_SECRET) return { ok: false, problem: "DEMO_JWT_SECRET must differ from JWT_SECRET: refusing" };
  if (secret.length < 16) return { ok: false, problem: "DEMO_JWT_SECRET is too short" };
  return { ok: true, url };
}
function parts(u: string): { host: string; db: string; user: string; schema: string | null } | null {
  try {
    const x = new URL(u);
    return { host: x.hostname.toLowerCase(), db: x.pathname.replace(/^\//, ""), user: decodeURIComponent(x.username), schema: x.searchParams.get("schema") };
  } catch { return null; }
}
/** The name the seed safety rule looks at: the schema when the demo lives inside another database, else the database name. */
export const demoName = (u: string): string => schemaOf(u) ?? (u.split("/").pop() ?? "").split("?")[0];
/** The schema named in a connection address (`?schema=demo`), if any. */
export const schemaOf = (u: string): string | null => parts(u)?.schema ?? null;
export const sessionSecret = (): string => (inDemoContext() ? (process.env.DEMO_JWT_SECRET as string) : (process.env.JWT_SECRET as string));
