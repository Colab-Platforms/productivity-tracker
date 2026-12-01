import "dotenv/config";
import { PrismaClient } from "../generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { embeddedDemoConfig, inDemoContext, schemaOf } from "./demoContext.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is not set. Check backend/.env");
}

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient; demoPrisma?: PrismaClient };

// (A connection address that names a schema, like the demo seed script's, passes it to Prisma and keeps it out of the address itself.)
const mainSchema = schemaOf(connectionString) ?? undefined;
const mainUrl = (() => { try { const u = new URL(connectionString); u.searchParams.delete("schema"); return u.toString(); } catch { return connectionString; } })();
const adapter = new PrismaPg({ connectionString: mainUrl }, mainSchema ? { schema: mainSchema } : undefined);

const livePrisma = globalForPrisma.prisma ?? new PrismaClient({ adapter });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = livePrisma;
}

// The embedded demo's own client, made only on first use and only when the three demo settings are valid (and the address is not the live one).
let demoClient: PrismaClient | null = globalForPrisma.demoPrisma ?? null;
export function demoPrismaClient(): PrismaClient {
  if (demoClient) return demoClient;
  const cfg = embeddedDemoConfig();
  if (!cfg.ok) throw new Error("DEMO_NOT_CONFIGURED");
  // A demo that lives inside the live database names its schema in the address; Prisma's own queries use it, and the demo's database login has that schema as its
  // default search path, so raw SQL lands there too. (That login has no rights on the live tables.)
  const schema = schemaOf(cfg.url) ?? undefined;
  const clean = (() => { try { const u = new URL(cfg.url); u.searchParams.delete("schema"); return u.toString(); } catch { return cfg.url; } })();
  demoClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: clean }, schema ? { schema } : undefined) });
  if (process.env.NODE_ENV !== "production") globalForPrisma.demoPrisma = demoClient;
  return demoClient;
}

/** The real client. Used only by code that must never be redirected (none today besides the proxy below). */
export const livePrismaClient = livePrisma;

// `prisma` is the one handle every module imports. Inside a demo request it IS the demo database; everywhere else it is the live one.
// Chosen per call (not once at import), so the same module serves both without any module knowing.
export const prisma: PrismaClient = new Proxy(livePrisma, {
  get(target, prop, receiver) {
    const t = inDemoContext() ? demoPrismaClient() : target;
    const v = Reflect.get(t, prop, t === target ? receiver : t);
    return typeof v === "function" ? v.bind(t) : v;
  },
});
