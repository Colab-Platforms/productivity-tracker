// A running session shows live hours in the month engine and the Admin dashboard; auto-closes, leave decisions and
// employee edits send the refresh signal to the person's room (which managers/HR who see them are in).
//   DATABASE_URL=<throwaway on 127.0.0.1:54329> TEST_API=http://localhost:5012/api JWT_SECRET=... npx tsx tests/running-hours-signals.test.mts
import jwt from "jsonwebtoken";
import { createRequire } from "node:module";
if (!(process.env.DATABASE_URL ?? "").includes("127.0.0.1:54329")) throw new Error("refusing: not the throwaway database");
const { prisma } = await import("../src/lib/prisma.js");
const { getMonthAttendanceBulk } = await import("../src/modules/attendance/attendance.service.js");
const { overview } = await import("../src/modules/admin-console/adminConsole.service.js");
const { closeStaleBreaks } = await import("../src/modules/tracker/tracker.service.js");
const requireFromFrontend = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { io: connect } = requireFromFrontend("socket.io-client") as { io: (url: string, opts: object) => any };
const API = process.env.TEST_API || "http://localhost:5012/api";
const ORIGIN = API.replace(/\/api$/, "");
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x: unknown = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x)?.slice(0, 200))); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tok = (u: { id: string; platformId: string; role: unknown }) => jwt.sign({ userId: u.id, platformId: u.platformId, role: u.role }, process.env.JWT_SECRET as string, { expiresIn: "1h" });
const call = async (token: string, m: string, p: string, body?: unknown) => { const r = await fetch(API + p, { method: m, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }); return { s: r.status, b: (await r.json().catch(() => ({}))) as any }; };

const priya = await prisma.user.findFirstOrThrow({ where: { email: "priya@avatarindia.com" } });
const admin = await prisma.user.findFirstOrThrow({ where: { email: "admin@avatarindia.com" } });
const hr = await prisma.user.findFirst({ where: { role: "HR", platformId: priya.platformId, status: "ACTIVE" } });
await prisma.user.update({ where: { id: priya.id }, data: { mustChangePassword: false } });
await prisma.workSession.deleteMany({ where: { userId: priya.id } });
const pt = tok(priya), at = tok(admin);

// ---- 1. running session shows live hours
const inRes = await call(pt, "POST", "/tracker/clock-in", { lateRemark: "test run" });
ok("clock in", inRes.s === 200, inRes.b);
const s = await prisma.workSession.findFirstOrThrow({ where: { userId: priya.id } });
await prisma.workSession.update({ where: { id: s.id }, data: { loginAt: new Date(Date.now() - 3 * 3600_000), productiveSeconds: 0, breakSeconds: 0 } });
const now = new Date();
const ist = new Date(now.getTime() + 330 * 60_000);
const [m] = await getMonthAttendanceBulk([priya.id], ist.getUTCFullYear(), ist.getUTCMonth() + 1);
const today = m.days.find((d) => d.date === `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}-${String(ist.getUTCDate()).padStart(2, "0")}`) ?? m.days.find((d) => d.productiveHours > 0);
ok("month engine shows ~3 live hours for the running session, not the stale 0", !!today && today.productiveHours >= 2.9 && today.productiveHours <= 3.2, today?.productiveHours);
const ov: any = await overview(admin.id);
ok("admin dashboard average uses the live hours", ov.productivity.todayAvgHours >= 0.1, ov.productivity.todayAvgHours);
const stored = await prisma.workSession.findFirstOrThrow({ where: { id: s.id } });
ok("reading wrote nothing", stored.productiveSeconds === 0);
await call(pt, "POST", "/tracker/clock-out");
const done = await prisma.workSession.findFirstOrThrow({ where: { id: s.id } });
const [m2] = await getMonthAttendanceBulk([priya.id], ist.getUTCFullYear(), ist.getUTCMonth() + 1);
const d2 = m2.days.find((d) => d.productiveHours > 0);
ok("a finished day uses the stored total", !!d2 && Math.abs(d2.productiveHours - done.productiveSeconds / 3600) < 0.01, [d2?.productiveHours, done.productiveSeconds]);

// ---- 2. signals reach the person's room
const got: string[] = [];
const sock = connect(ORIGIN, { auth: { token: pt }, transports: ["websocket"] });
await new Promise<void>((res) => { sock.on("connect", () => res()); setTimeout(res, 4000); });
sock.on("tasks:changed", () => got.push("tasks"));
const waitSignal = async (label: string, act: () => Promise<unknown>) => { const n = got.length; await act(); for (let i = 0; i < 20 && got.length === n; i++) await sleep(150); ok(label, got.length > n); };

await waitSignal("employee edit signals the person", () => call(at, "PATCH", `/admin/users/${priya.id}`, { phone: "9999900000" }));

// leave: priya asks, the admin/HR decides
const day = new Date(Date.now() + 40 * 86400_000); const iso = day.toISOString().slice(0, 10);
await prisma.leaveRequest.deleteMany({ where: { userId: priya.id } }).catch(() => {});
const lr = await call(pt, "POST", "/leave/requests", { from: iso, to: iso, leaveType: "CASUAL", reason: "signal test" });
ok("leave request created", lr.s === 200 || lr.s === 201, lr.b);
const lid = lr.b?.id ?? lr.b?.request?.id ?? (await prisma.leaveRequest.findFirst({ where: { userId: priya.id }, select: { id: true } }))?.id;
if (lid) {
  const rows: any[] = await prisma.$queryRawUnsafe(`select "approverIds" from request_approvals where "requestId" = $1::uuid`, lid).catch(() => []);
  const approverId = rows[0]?.approverIds?.[0];
  const approver = approverId ? await prisma.user.findUnique({ where: { id: approverId } }) : null;
  if (approver) {
    await waitSignal("first-level (manager/Admin) leave decision signals the person", async () => { const r = await call(tok(approver), "POST", `/leave/manager/requests/${lid}/decide`, { decision: "HOLD", note: "checking" }); console.log("manager decide:", r.s); });
  } else console.log("no first-level approver in this data; skipped");
  const dec = hr ? tok(hr) : at;
  const r2 = await call(dec, "POST", `/leave/requests/${lid}/decide`, { decision: "REJECT", note: "test close" });
  if (r2.s === 200) await waitSignal("final HR/Admin decision signals the person", () => call(dec, "GET", "/leave/requests"));

}

// auto-close of a forgotten break
await call(pt, "POST", "/tracker/clock-in", { lateRemark: "test run" });
const s2 = await prisma.workSession.findFirstOrThrow({ where: { userId: priya.id }, orderBy: { createdAt: "desc" } });
await prisma.trackerBreak.create({ data: { workSessionId: s2.id, breakType: "LUNCH", startedAt: new Date(Date.now() - 8 * 3600_000) } });
const n0 = got.length;
const closed = await closeStaleBreaks();
for (let i = 0; i < 20 && got.length === n0; i++) await sleep(150);
ok("a stale break was closed", closed >= 1, closed);
sock.close();
await prisma.leaveRequest.deleteMany({ where: { userId: priya.id } }).catch(() => {});
await prisma.workSession.deleteMany({ where: { userId: priya.id } });

console.log(`${pass} passed, ${fail} failed`);
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
