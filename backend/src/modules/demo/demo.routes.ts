import { Router } from "express";
import { prisma } from "../../lib/prisma.js";
import { signSession } from "../../lib/session.js";
import { requireAuth } from "../../middlewares/auth.js";
import { DEMO_CODE, DEMO_ROLES, demoCredentialsOk, demoUserId, type DemoRole } from "../../lib/demo.js";
import { seedDemo } from "./demoSeed.js";
import { demoName, inDemoContext } from "../../lib/demoContext.js";
import { notifyUsers } from "../../lib/notify.js";

// Mounted ONLY when DEMO_MODE=true (server.ts), on a server whose database has the demo marker. Nothing here exists on a normal server.
//   GET  /api/demo/info     public: tells the sign-in page this is the demo (never a secret)
//   POST /api/demo/login    the ONE universal demo username + password (from this server's own environment) -> the Admin view
//   GET  /api/demo/roles    the four views and the current one
//   POST /api/demo/switch   instant switch to another of the four fixed demo accounts (no password: a demo sign-in is already required)
//   POST /api/demo/notify   a sample alert for the signed-in demo person (pop-up + bell), own database only
//   POST /api/demo/reset    put the fictional data back to its starting state (own database only, rate limited)
const router = Router();

const fails = new Map<string, { n: number; at: number }>();
const tooMany = (ip: string) => { const f = fails.get(ip); return !!f && f.n >= 10 && Date.now() - f.at < 15 * 60_000; };

const LABEL: Record<DemoRole, string> = { ADMIN: "Admin", HR: "HR", MANAGER: "Manager", EMPLOYEE: "Employee", SUPERVISOR: "Supervisor" };

async function tokenFor(role: DemoRole) {
  const id = demoUserId(role);
  const u = await prisma.user.findUnique({ where: { id }, select: { id: true, platformId: true, role: true, firstName: true, lastName: true, employeeCode: true } });
  if (!u || u.employeeCode !== DEMO_CODE[role]) throw new Error("DEMO_ACCOUNT_MISSING");
  return { token: signSession({ userId: u.id, platformId: u.platformId, role: String(u.role) }), user: { id: u.id, role: String(u.role), name: `${u.firstName} ${u.lastName}`.trim(), employeeCode: u.employeeCode } };
}
const isDemoUser = (id: string) => DEMO_ROLES.some((r) => demoUserId(r) === id);

router.get("/info", (_req, res) => {
  res.json({ demo: true, open: !process.env.DEMO_PASSWORD, label: "DEMO MODE", usernameHint: process.env.DEMO_USERNAME ?? "demo", roles: DEMO_ROLES.map((r) => ({ role: r, label: LABEL[r] })) });
});

// Open entry: used when no DEMO_PASSWORD is set, so /demo needs no sign-in. Still fictional data in the separate demo database only; limited per address.
const entries = new Map<string, { n: number; at: number }>();
router.post("/enter", async (req, res) => {
  if (process.env.DEMO_PASSWORD) return res.status(403).json({ error: "The demo needs its password." });
  const ip = String(req.ip ?? "?"), e = entries.get(ip);
  if (e && Date.now() - e.at < 10 * 60_000 && e.n >= 60) return res.status(429).json({ error: "Too many demo openings. Try again in a few minutes." });
  entries.set(ip, !e || Date.now() - e.at >= 10 * 60_000 ? { n: 1, at: Date.now() } : { n: e.n + 1, at: e.at });
  try { return res.json(await tokenFor("ADMIN")); } catch { return res.status(503).json({ error: "The demo data is not ready. Ask the owner to run the demo seed." }); }
});

router.post("/login", async (req, res) => {
  const ip = String(req.ip ?? "?");
  if (tooMany(ip)) return res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
  if (!demoCredentialsOk(req.body?.username ?? req.body?.email, req.body?.password)) {
    const f = fails.get(ip) ?? { n: 0, at: 0 };
    fails.set(ip, { n: f.n + 1, at: Date.now() });
    return res.status(401).json({ error: "Email or password is incorrect" });
  }
  fails.delete(ip);
  try { return res.json(await tokenFor("ADMIN")); } catch { return res.status(503).json({ error: "The demo data is not ready. Ask the owner to run the demo seed." }); }
});

router.get("/roles", requireAuth, async (req, res) => {
  if (!isDemoUser(req.user!.userId)) return res.status(403).json({ error: "Not a demo account." });
  const current = DEMO_ROLES.find((r) => demoUserId(r) === req.user!.userId)!;
  res.json({ current, roles: DEMO_ROLES.map((r) => ({ role: r, label: LABEL[r] })) });
});

router.post("/switch", requireAuth, async (req, res) => {
  if (!isDemoUser(req.user!.userId)) return res.status(403).json({ error: "Not a demo account." });
  const role = String(req.body?.role ?? "").toUpperCase() as DemoRole;
  if (!DEMO_ROLES.includes(role)) return res.status(400).json({ error: "Pick Admin, HR, Manager, Employee or Supervisor." });
  try { res.json(await tokenFor(role)); } catch { res.status(503).json({ error: "The demo data is not ready." }); }
});

// A sample alert for the signed-in demo person, so a tester can SEE the pop-up and the bell without waiting for a real event. It is written to the demo database only
// (this route does not exist on a normal server) and goes through the same inbox and live channel the real alerts use.
const SAMPLES: Record<DemoRole, { type: string; title: string; body: string; link: string }[]> = {
  EMPLOYEE: [
    { type: "TASK_PROPOSAL_APPROVED", title: "Task approved", body: "Your manager approved a task you sent (demo alert).", link: "/dashboard/tasks" },
    { type: "LEAVE_DECIDED", title: "Your leave request was approved", body: "Approved by your manager and HR (demo alert).", link: "/dashboard/leave" },
    { type: "BREAK_LIMIT_EXCEEDED", title: "Break time exceeded", body: "Your break time has exceeded the permitted limit. Please end your break and resume work. (demo alert, this one plays the alarm sound)", link: "/dashboard/today" },
  ],
  MANAGER: [
    { type: "TASK_PROPOSED", title: "Needs approval", body: "A team member sent a task for approval (demo alert).", link: "/dashboard/tasks?tab=submitted" },
    { type: "LEAVE_REQUESTED", title: "Leave request", body: "A team member asked for leave (demo alert).", link: "/dashboard/leave" },
  ],
  HR: [
    { type: "DOCUMENT_SUBMITTED", title: "Document submitted", body: "An employee uploaded a document to verify (demo alert).", link: "/dashboard/documents" },
    { type: "LEAVE_REQUESTED", title: "Leave awaiting HR", body: "A leave request was approved by the manager and needs HR (demo alert).", link: "/dashboard/leave" },
  ],
  ADMIN: [
    { type: "DEPT_QUERY_ADMIN_REVIEW", title: "Query needs final approval", body: "A department request is waiting for your final approval (demo alert).", link: "/dashboard/queries?tab=dept" },
  ],
  SUPERVISOR: [
    { type: "TASK_PROPOSAL_APPROVED", title: "Task approved", body: "Your manager approved a task you sent (demo alert).", link: "/dashboard/tasks" },
    { type: "LEAVE_DECIDED", title: "Your leave request was approved", body: "Approved by your manager and HR (demo alert).", link: "/dashboard/leave" },
  ],
};
const sampleNo: Record<string, number> = {}; // per person, so every tester starts with the first sample
router.post("/notify", requireAuth, async (req, res) => {
  if (!isDemoUser(req.user!.userId)) return res.status(403).json({ error: "Not a demo account." });
  const role = DEMO_ROLES.find((r) => demoUserId(r) === req.user!.userId)!;
  const list = SAMPLES[role];
  const n = (sampleNo[role] = (sampleNo[role] ?? -1) + 1);
  const pick = list[n % list.length];
  const u = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { platformId: true } });
  if (!u) return res.status(404).json({ error: "Not found." });
  await notifyUsers({ platformId: u.platformId, userIds: [req.user!.userId], ...pick, data: { demo: true }, dedupeKey: `demo-sample:${role}:${Date.now()}:${n}` });
  res.json({ ok: true, title: pick.title });
});

let lastReset = 0;
router.post("/reset", requireAuth, async (req, res) => {
  if (!isDemoUser(req.user!.userId)) return res.status(403).json({ error: "Not a demo account." });
  if (Date.now() - lastReset < 60_000) return res.status(429).json({ error: "The demo was reset a moment ago. Try again in a minute." });
  lastReset = Date.now();
  try {
    const url = (inDemoContext() ? process.env.DEMO_DATABASE_URL : process.env.DATABASE_URL) ?? "";
    const r = await seedDemo(demoName(url));
    res.json({ ok: true, ...r });
  } catch (e) {
    console.error("[demo] reset failed:", e);
    res.status(500).json({ error: "Could not reset the demo data." });
  }
});

export default router;
