import "dotenv/config";
import { policyFromEnv, trustedProxyCheck } from "./lib/ipPolicy.js";
import { checkSecret } from "./lib/session.js";
import { assertDemoDatabase, isDemo, hasDemoMarker } from "./lib/demo.js";
import { demoName, embeddedDemoConfig, runInDemo } from "./lib/demoContext.js";
import demoRoutes from "./modules/demo/demo.routes.js";
import express, { Router } from "express";
import cors from "cors";
import { createServer } from "node:http";
import { prisma } from "./lib/prisma.js";
import authRoutes from "./modules/auth/auth.routes.js";
import trackerRoutes from "./modules/tracker/tracker.routes.js";
import taskRoutes from "./modules/tasks/tasks.routes.js";
import reportRoutes from "./modules/reports/reports.routes.js";
import adminRoutes from "./modules/admin/admin.routes.js";
import ticketRoutes from "./modules/tickets/tickets.routes.js";
import queryRoutes from "./modules/queries/queries.routes.js";
import managementTalkRoutes from "./modules/management-talk/management.routes.js";
import photoRoutes from "./modules/photos/photos.routes.js";
import onboardingRoutes from "./modules/onboarding/onboarding.routes.js";
import payrollRoutes from "./modules/payroll/payroll.routes.js";
import holidayRoutes from "./modules/holidays/holidays.routes.js";
import holidayCalendarRoutes from "./modules/holidays/holidayCalendar.routes.js";
import offerRoutes from "./modules/offers/offers.routes.js";
import projectRoutes from "./modules/projects/projects.routes.js";
import leaveRoutes from "./modules/leave/leave.routes.js";
import policyRoutes from "./modules/policies/policies.routes.js";
import warningLetterRoutes from "./modules/warning-letters/warnings.routes.js";
import correctionRoutes from "./modules/attendance-corrections/corrections.routes.js";
import breakCorrectionRoutes from "./modules/tracker/breakCorrection.routes.js";
import notificationRoutes from "./modules/notifications/notifications.routes.js";
import preferenceRoutes from "./modules/preferences/preferences.routes.js";
import auditRoutes from "./modules/audit/audit.routes.js";
import documentRoutes from "./modules/documents/documents.routes.js";
import meetingRoutes from "./modules/meetings/meetings.routes.js";
import chatRoutes from "./modules/chat/chat.routes.js";
import companyRoutes from "./modules/companies/companies.routes.js";
import teamAttendanceRoutes from "./modules/team-attendance/teamAttendance.routes.js";
import myReportsRoutes from "./modules/team-attendance/myReports.routes.js";
import attendanceCalendarRoutes from "./modules/team-attendance/attendanceCalendar.routes.js";
import adminConsoleRoutes from "./modules/admin-console/adminConsole.routes.js";
import hrFiltersRoutes from "./modules/hr-filters/hrFilters.routes.js";
import crmReportsRoutes from "./modules/crm-reports/crmReports.routes.js";
import supervisorRoutes from "./modules/supervisor/supervisor.routes.js";
import loginActivityRoutes from "./modules/login-activity/loginActivity.routes.js";
import breakMonitorRoutes from "./modules/break-monitor/breakMonitor.routes.js";
import personalDetailsRoutes from "./modules/personal/personal.routes.js";
import recruitRoutes from "./modules/recruit/recruit.routes.js";
import { startLoginActivityPurge } from "./modules/login-activity/loginEvents.js";
import { typingAudience } from "./modules/chat/chat.service.js";
import { startRealtime } from "./lib/realtime.js";
import { manageableUserIds } from "./modules/tasks/tasks.service.js";
import { requireAuth } from "./middlewares/auth.js";
import { requireTrackerAccess } from "./middlewares/trackerGate.js";
import { startTrackerScheduler } from "./modules/tracker/tracker.scheduler.js";
import { startOnboardingScheduler } from "./modules/onboarding/onboarding.scheduler.js";
import { textFields } from "./middlewares/textFields.js";
import { isQuiet } from "./lib/quietHours.js";
import { audit } from "./middlewares/audit.js";

const app = express();
const api = Router(); // every normal /api/... route; mounted twice below (live, and inside the demo context)
const PORT = Number(process.env.PORT ?? 5001);

// The caller's real address: X-Forwarded-For is followed ONLY through trusted proxies (private-network load balancers, plus TRUSTED_PROXIES).
// The old hop count (TRUST_PROXY_HOPS, default 1) let a client that reached the app directly pick its own address with a header; it is no longer used.
// The same rule is used for the live connection (lib/realtime.ts), so a sign-in, a request and the socket all see one address.
app.set("trust proxy", trustedProxyCheck());
if (process.env.TRUST_PROXY_HOPS) console.warn("[network policy] TRUST_PROXY_HOPS is no longer used: proxies are trusted by address (private network or TRUSTED_PROXIES).");
{
  const p = policyFromEnv();
  console.log(`[network policy] sign-in IP restriction: ${p.mode.toUpperCase()}${p.mode === "off" ? " (nothing is checked: set LOGIN_IP_MODE=enforce and LOGIN_ALLOWED_IPS to restrict)" : `, ${p.rules.length} allowed address(es)`}`);
  if (p.problem) console.error(`[network policy] ${p.problem}`);
}
{
  // Sessions are signed with JWT_SECRET. If it is missing nobody can sign in or stay signed in, so stop loudly instead of failing request by request.
  // Changing it later signs EVERYONE out (every token was made with the old one), so it must be the same on every server instance.
  const s = checkSecret();
  if (!s.ok) {
    console.error("[auth] JWT_SECRET is not set. Set the same value on every backend instance. Not starting.");
    process.exit(1);
  }
  if (s.warning) console.warn(`[auth] ${s.warning}`);
  console.log(`[auth] sign-in tokens last ${process.env.JWT_EXPIRES_IN ?? "1d"}; a session can be refreshed while valid, for at most ${process.env.JWT_MAX_SESSION_DAYS ?? 30} days from sign-in`);
}

const allowedOrigins = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
  // Live addresses come from CORS_ORIGIN, comma-separated, so putting the
  // app on a new domain is a setting change rather than a code change and a
  // redeploy. Localhost stays listed so local work keeps running against
  // whichever backend you point it at.
  ...String(process.env.CORS_ORIGIN ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
];
app.use(cors({ origin: allowedOrigins, credentials: true }));
// Embedded demo gate. It must sit BEFORE the body parser and the audit log so that everything after it, including the audit row written when a response
// finishes, runs inside the demo context and lands in the demo database. Without valid demo settings the whole area simply does not exist (404).
let markerOkAt = 0;
app.use("/api/demo-app", (req, res, next) => {
  if (!embeddedDemoConfig().ok) return res.status(404).json({ error: "Route not found" });
  runInDemo(() => {
    if (Date.now() - markerOkAt < 60_000) return next();
    hasDemoMarker().then((ok) => {
      if (!ok) return res.status(503).json({ error: "The demo database is not ready (no demo marker). Run the demo seed." });
      markerOkAt = Date.now();
      next();
    }).catch(() => res.status(503).json({ error: "The demo database is not reachable." }));
  });
});
// Documents arrive as base64 inside the JSON body, so the default 100kb
// limit is far too small. 20mb covers a 10mb file plus base64's overhead.
app.use(express.json({ limit: "20mb" }));
app.use(textFields);
app.use(audit);

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "tracker-backend",
    time: new Date().toISOString(),
  });
});

app.get("/api/db-health", async (_req, res) => {
  try {
    const count = await prisma.platform.count();
    res.json({ database: "connected", platforms: count });
  } catch (error) {
    res.status(500).json({
      database: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// DEMO MODE only (a separate server + database): the universal demo login, role switcher and reset. Not mounted anywhere else.
if (isDemo) app.use("/api/demo", demoRoutes);
api.use("/auth", authRoutes);

// The gate runs before any tracker route. Someone mid-onboarding can sign
// in and see their checklist, but cannot record a minute of work.
api.use("/tracker", requireAuth, requireTrackerAccess, trackerRoutes);
api.use("/tasks", requireAuth, requireTrackerAccess, taskRoutes);
api.use("/reports", requireAuth, requireTrackerAccess, reportRoutes);
api.use("/admin", adminRoutes);
api.use("/tickets", ticketRoutes);
api.use("/queries", queryRoutes);
api.use("/management-talk", managementTalkRoutes);
api.use("/photos", photoRoutes);
api.use("/onboarding", onboardingRoutes);
api.use("/payroll", payrollRoutes);
api.use("/holidays", holidayRoutes);
api.use("/holiday-calendar", holidayCalendarRoutes);
api.use("/offers", offerRoutes);
api.use("/projects", projectRoutes);
api.use("/leave", leaveRoutes);
api.use("/policies", policyRoutes);
api.use("/warning-letters", warningLetterRoutes);
api.use("/attendance-corrections", correctionRoutes);
api.use("/break-corrections", breakCorrectionRoutes);
api.use("/notifications", notificationRoutes);
api.use("/preferences", preferenceRoutes);
api.use("/audit-logs", auditRoutes);
api.use("/documents", documentRoutes);
api.use("/meetings", meetingRoutes);
api.use("/chat", chatRoutes);
api.use("/companies", companyRoutes);
api.use("/team-attendance", teamAttendanceRoutes);
api.use("/my-reports", myReportsRoutes);
api.use("/attendance-calendar", attendanceCalendarRoutes);
api.use("/admin-console", adminConsoleRoutes);
api.use("/hr-filters", hrFiltersRoutes);
api.use("/crm-reports", crmReportsRoutes);
api.use("/supervisor", supervisorRoutes);
api.use("/login-activity", loginActivityRoutes);
api.use("/break-monitor", breakMonitorRoutes);
api.use("/personal-details", personalDetailsRoutes);
api.use("/recruit", recruitRoutes);

// The demo area of this server (/api/demo-app/...): the SAME routes, but every request there runs inside the demo context (see lib/demoContext.ts),
// where the database is the separate demo database and tokens use the separate demo secret. Live addresses never enter that context.
const demoApi = Router();
demoApi.use("/demo", demoRoutes);
demoApi.use(api);
app.use("/api/demo-app", demoApi);
app.use("/api", api);
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// Express and Socket.IO share one HTTP server (and one port). Real-time is an extra: if it fails to start the
// REST API still runs, and every page falls back to ordinary polling.
const httpServer = createServer(app);
try {
  startRealtime(httpServer, {
    origins: allowedOrigins,
    typingAudience,
    // The people whose task events a user may receive: the same rule the Team Tasks queue already uses.
    personsFor: async (u) => (u.role === "EMPLOYEE" ? [] : manageableUserIds({ id: u.userId, role: u.role, platformId: u.platformId })),
  });
} catch (e) {
  console.error("[realtime] not started:", e instanceof Error ? e.message : e);
}

// In demo mode the server only starts on a database that carries the demo marker (see lib/demo.ts); otherwise it exits before listening or running any job.
await assertDemoDatabase();
if (isDemo) {
  // keep the fictional "today" fresh (see refreshIfStale); the database name is only used by the seed's own safety rule
  const dbName = (process.env.DATABASE_URL ?? "").split("/").pop()?.split("?")[0] ?? "";
  const { refreshIfStale } = await import("./modules/demo/demoSeed.js");
  await refreshIfStale(dbName).catch((e) => console.error("[demo] refresh failed:", e instanceof Error ? e.message : e));
  setInterval(() => void refreshIfStale(dbName).catch((e) => console.error("[demo] refresh failed:", e instanceof Error ? e.message : e)), 30 * 60_000);
}

{
  const cfg = embeddedDemoConfig();
  if (cfg.ok) {
    console.log("[demo] embedded demo area is ON at /api/demo-app (own database, own secret, own password).");
    const dbName = demoName(cfg.url);
    const tick = () => isQuiet() ? Promise.resolve() : runInDemo(async () => { if (!(await hasDemoMarker())) return; const { refreshIfStale } = await import("./modules/demo/demoSeed.js"); await refreshIfStale(dbName); }).catch((e) => console.error("[demo] refresh failed:", e instanceof Error ? e.message : e));
    void tick(); setInterval(() => void tick(), 30 * 60_000).unref();
  } else if (cfg.problem !== "not configured") console.error("[demo] embedded demo is OFF: " + cfg.problem);
}

httpServer.listen(PORT, () => {
  console.log(`Tracker backend listening on http://localhost:${PORT}`);
  startTrackerScheduler();
  startLoginActivityPurge();
  startOnboardingScheduler();
});