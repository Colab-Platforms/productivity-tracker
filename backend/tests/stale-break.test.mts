// A break nobody ended: closed after twice the break time, but credited as ONE break time (not the whole wait), flagged autoClosed, productive time recomputed.
//   DATABASE_URL=postgresql://postgres:localtest@127.0.0.1:54329/dq_test npx tsx tests/stale-break.test.mts
import "dotenv/config";
if (!(process.env.DATABASE_URL ?? "").includes("127.0.0.1:54329")) throw new Error("refusing: not the throwaway database");
const { prisma } = await import("../src/lib/prisma.js");
const { closeStaleBreaks } = await import("../src/modules/tracker/tracker.service.js");
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x)?.slice(0, 300))); };
const A = (await prisma.platform.findUnique({ where: { slug: "avatar" } }))!;
const wipe = async () => { const ids = (await prisma.user.findMany({ where: { employeeCode: { startsWith: "SBK-" } }, select: { id: true } })).map((u) => u.id); if (ids.length) { await prisma.$executeRaw`delete from work_sessions where "userId" = any(${ids}::uuid[])`; await prisma.$executeRaw`update audit_logs set "actorId"=null where "actorId" = any(${ids}::uuid[])`.catch(() => {}); await prisma.$executeRaw`delete from users where id = any(${ids}::uuid[])`; } };
await wipe();
const u = await prisma.user.create({ data: { platformId: A.id, email: "sbk@sbk.test", passwordHash: "x", firstName: "Sbk", lastName: "E", employeeCode: "SBK-E", role: "EMPLOYEE", status: "ACTIVE", mustChangePassword: false, trackerAccessEnabled: true } as never });
const today = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
const minAgo = (m: number) => new Date(Date.now() - m * 60000);
const s = await prisma.workSession.create({ data: { platformId: A.id, userId: u.id, date: today, loginAt: minAgo(600), status: "ACTIVE" as never } });
const mk = (type: string, startMin: number, endMin: number | null, extra: Record<string, unknown> = {}) => prisma.trackerBreak.create({ data: { workSessionId: s.id, breakType: type as never, startedAt: minAgo(startMin), endedAt: endMin === null ? null : minAgo(endMin), ...(endMin !== null ? { durationSeconds: (startMin - endMin) * 60 } : {}), ...extra } });
const forgotten = await mk("LUNCH", 300, null);      // started 5 h ago, never ended
const recent = await mk("PERSONAL", 90, null);       // 90 min: still within 2x the break time, left alone
const finished = await mk("TEA", 200, 190);          // an ordinary finished break
const corrected = await mk("LUNCH", 400, 330, { correctedDurationSeconds: 1800, autoClosed: true });
const n = await closeStaleBreaks();
const f = (await prisma.trackerBreak.findUnique({ where: { id: forgotten.id } }))!;
const budget = 60; // the platform default break time (no team config for this test user)
ok("the forgotten break is closed", f.endedAt !== null && f.autoClosed === true, f);
ok("...and credited as ONE break time (60 min), not the 120-minute wait", f.durationSeconds === budget * 60 && Math.abs(f.endedAt!.getTime() - f.startedAt.getTime() - budget * 60000) < 1000, f.durationSeconds);
ok("a break still inside twice the break time is left running", (await prisma.trackerBreak.findUnique({ where: { id: recent.id } }))!.endedAt === null);
ok("a finished break is untouched", (await prisma.trackerBreak.findUnique({ where: { id: finished.id } }))!.durationSeconds === 600);
ok("an Admin-corrected break keeps its corrected time and is not touched", (await prisma.trackerBreak.findUnique({ where: { id: corrected.id } }))!.correctedDurationSeconds === 1800);
const after = (await prisma.workSession.findUnique({ where: { id: s.id } }))!;
ok("productive time was recomputed after the close", after.productiveSeconds > 0 && after.breakSeconds > 0, after);
ok("exactly one session was touched", n === 1, n);
ok("running it again changes nothing", (await closeStaleBreaks()) === 0);
await wipe();
console.log(`${pass} passed, ${fail} failed`); await prisma.$disconnect(); process.exit(fail ? 1 : 0);
