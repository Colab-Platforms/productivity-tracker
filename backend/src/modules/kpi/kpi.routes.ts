import { Router, type Request, type Response } from "express";
import * as svc from "./kpi.service.js";
import { guardUuidParams, isBadInput } from "../../lib/params.js";

const router = Router();
guardUuidParams(router, ["id", "fileId"]);

// Every service error code needs an entry here, otherwise it becomes a 500.
const MESSAGES: Record<string, { status: number; message: string }> = {
  NOT_FOUND: { status: 404, message: "Not found." },
  FORBIDDEN: { status: 403, message: "You do not have access to KPI management." },
  FEATURES_NOT_READY: { status: 503, message: "KPI management is not set up on this server yet. Ask an administrator to finish the database update." },
  KPI_NAME_REQUIRED: { status: 400, message: "Give the KPI a name (at least 3 characters)." },
  KPI_NAME_TOO_LONG: { status: 400, message: "The KPI name is too long (80 characters maximum)." },
  KPI_DESCRIPTION_TOO_LONG: { status: 400, message: "The description is too long (500 characters maximum)." },
  BAD_FREQUENCY: { status: 400, message: "Choose Daily, Weekly, Monthly or As scheduled." },
  KPI_EXISTS: { status: 409, message: "A KPI with that name already exists for this company." },
  KPI_INACTIVE: { status: 409, message: "That KPI is deactivated. Activate it first." },
  PICK_KPI_AND_PEOPLE: { status: 400, message: "Choose at least one KPI and at least one person." },
  NOT_AS_SCHEDULED: { status: 400, message: "Dates can only be scheduled for a KPI whose frequency is As scheduled." },
  BAD_DATE: { status: 400, message: "Enter real dates (YYYY-MM-DD), up to 31 at a time." },
  BAD_RANGE: { status: 400, message: "The start date is after the end date." },
  RANGE_TOO_LONG: { status: 400, message: "Choose a period of at most 93 days." },
  SCHEDULE_TOO_OLD: { status: 400, message: "A date can be scheduled up to 60 days back." },
};

function fail(res: Response, error: unknown) {
  if (isBadInput(error)) return res.status(400).json({ error: "One of the values sent is not valid." });
  const code = error instanceof Error ? error.message : "UNKNOWN";
  const known = MESSAGES[code];
  if (known) return res.status(known.status).json({ error: known.message, code });
  console.error("KPI error:", error);
  return res.status(500).json({ error: "Something went wrong" });
}
const run = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try { res.json(await fn(req)); } catch (e) { fail(res, e); }
};
const uid = (req: Request) => req.user!.userId;
const body = (req: Request) => (req.body ?? {}) as Record<string, unknown>;

// Fixed paths first, then the ones with an id.
router.get("/mine", run((req) => svc.myKpis(uid(req))));
router.get("/summary", run((req) => svc.summary(uid(req), { from: req.query.from, to: req.query.to, userId: req.query.userId })));
router.post("/assign", run((req) => svc.assignKpis(uid(req), body(req))));
router.get("/files/:fileId", async (req, res) => {
  try {
    const f = await svc.readFile(uid(req), String(req.params.fileId));
    res.setHeader("Content-Type", f.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `inline; filename="${f.fileName.replace(/"/g, "")}"`);
    res.send(f.buffer);
  } catch (e) { fail(res, e); }
});
router.post("/assignments/:id/active", run((req) => svc.setAssignmentActive(uid(req), String(req.params.id), body(req).active === true)));
router.get("/assignments/:id/schedules", run((req) => svc.schedulesFor(uid(req), String(req.params.id))));
router.post("/assignments/:id/schedules", run((req) => svc.addSchedule(uid(req), String(req.params.id), body(req))));
router.delete("/schedules/:id", run((req) => svc.removeSchedule(uid(req), String(req.params.id))));
router.get("/", run((req) => svc.listKpis(uid(req))));
router.post("/", run((req) => svc.createKpi(uid(req), body(req))));
router.patch("/:id", run((req) => svc.updateKpi(uid(req), String(req.params.id), body(req))));

export default router;
