// Reading the timer must not write, and the sidebar badge must count the same items as the full Query Desk list.
//   DATABASE_URL=<throwaway on 127.0.0.1:54329> TEST_API=http://localhost:5012/api JWT_SECRET=... npx tsx tests/session-read.test.mts
import jwt from "jsonwebtoken";
if (!(process.env.DATABASE_URL ?? "").includes("127.0.0.1:54329")) throw new Error("refusing: not the throwaway database");
const { prisma } = await import("../src/lib/prisma.js");
const queries = await import("../src/modules/queries/queries.service.js");
const API = process.env.TEST_API || "http://localhost:5012/api";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x: unknown = "") => { c ? pass++ : fail++; if (!c) console.log("FAIL", n, x); };

const u = await prisma.user.findFirstOrThrow({ where: { email: "priya@avatarindia.com" } });
await prisma.user.update({ where: { id: u.id }, data: { mustChangePassword: false } });
await prisma.workSession.deleteMany({ where: { userId: u.id } });
const token = jwt.sign({ userId: u.id, platformId: u.platformId, role: u.role }, process.env.JWT_SECRET as string, { expiresIn: "1h" });
const call = async (m: string, p: string) => { const r = await fetch(API + p, { method: m, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: m === "POST" ? JSON.stringify({ lateRemark: "test run" }) : undefined }); return { s: r.status, b: (await r.json().catch(() => ({}))) as any }; };

const inRes = await call("POST", "/tracker/clock-in");
ok("clock in", inRes.s === 200, JSON.stringify(inRes.b));
const before = await prisma.workSession.findFirstOrThrow({ where: { userId: u.id } });
const a = await call("GET", "/tracker/session");
await new Promise((r) => setTimeout(r, 2200));
const b = await call("GET", "/tracker/session");
const after = await prisma.workSession.findFirstOrThrow({ where: { userId: u.id } });
ok("reading the session writes nothing", after.updatedAt.getTime() === before.updatedAt.getTime() && after.productiveSeconds === before.productiveSeconds);
ok("the figure still moves with time", b.b.session.productiveSeconds - a.b.session.productiveSeconds >= 2, [a.b.session?.productiveSeconds, b.b.session?.productiveSeconds]);
ok("the answer keeps its fields", ["breakSeconds", "meetingSeconds", "washroomSeconds", "discussionSeconds", "breaks", "meetings"].every((k) => k in b.b.session));
const out = await call("POST", "/tracker/clock-out");
const stored = await prisma.workSession.findFirstOrThrow({ where: { userId: u.id } });
ok("clock-out stores the total", out.s === 200 && stored.productiveSeconds >= 2);

const people = await prisma.user.findMany({ where: { status: "ACTIVE" }, select: { id: true, role: true } });
for (const p of people) {
  const full = await queries.listQueries(p.id, {});
  const badge = await queries.listQueries(p.id, {}, { openOnly: true });
  ok(`badge = full list for ${p.role}`, badge.summary.needsYou === full.summary.needsYou, [badge.summary.needsYou, full.summary.needsYou]);
}

console.log(`${pass} passed, ${fail} failed`);
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
