import { Router, type Request, type Response } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as svc from "./recruit.service.js";
import { guardUuidParams, isBadInput } from "../../lib/params.js";

const router = Router();
guardUuidParams(router, ["id"]);
router.use(requireAuth);

// Every service error code needs an entry here, otherwise it becomes a 500.
const MESSAGES: Record<string, { status: number; message: string }> = {
  FORBIDDEN: { status: 403, message: "The Recruit CRM is only for HR and the recruiters HR has added." },
  NOT_FOUND: { status: 404, message: "Not found, or not yours to open." },
  FEATURES_NOT_READY: { status: 503, message: "The Recruit CRM is not set up on this server yet. Ask an administrator to finish the database update." },
  NOT_ACTIVE: { status: 400, message: "Only an active employee can be a recruiter." },
  BAD_RECRUITER_ROLE: { status: 400, message: "Only an Employee or a Manager account can be a recruiter." },
  TITLE_REQUIRED: { status: 400, message: "Enter a job title (at least 2 characters)." },
  JOB_EXISTS: { status: 409, message: "There is already an open job role with that title in this company." },
  BAD_STATUS: { status: 400, message: "A job role is either Open or Closed." },
  NOTHING_TO_SAVE: { status: 400, message: "There is nothing to save." },
  JOB_CLOSED: { status: 409, message: "That job role is closed. Open it again to import candidates." },
  EMPTY_FILE: { status: 400, message: "That file is empty." },
  FILE_TOO_LARGE: { status: 413, message: "That file is too large (5 MB at most)." },
  NOT_XLSX: { status: 400, message: "That is not a real .xlsx file." },
  UNREADABLE_FILE: { status: 400, message: "The file could not be read. Save it again as .xlsx or .csv." },
  UNSUPPORTED_FILE: { status: 415, message: "Upload an .xlsx or .csv file." },
  NO_HEADER_ROW: { status: 400, message: "No heading row found. The sheet needs a Name column and a Phone or Email column." },
  NO_ROWS: { status: 400, message: "The sheet has no candidates under the heading row." },
  TOO_MANY_ROWS: { status: 400, message: "Too many rows (3,000 at most per file). Split the file." },
  NO_RECRUITERS: { status: 400, message: "Tick at least one recruiter to share the candidates among." },
  BAD_RECRUITERS: { status: 400, message: "One of the chosen people is not an active recruiter of this company." },
  NOTHING_TO_IMPORT: { status: 400, message: "No valid new candidates are left to import." },
  BAD_FILTER: { status: 400, message: "That filter value is not valid." },
  BAD_DISPOSITION: { status: 400, message: "Choose a call outcome from the list." },
  BAD_DATETIME: { status: 400, message: "Enter a real date and a time (HH:MM)." },
  CALLBACK_IN_PAST: { status: 400, message: "The callback time must be in the future." },
  STAGE_LOCKED: { status: 409, message: "This candidate has moved on, so that can no longer be changed here." },
  INVALID_ANSWERS: { status: 400, message: "Some answers are not valid." },
  NAME_REQUIRED: { status: 400, message: "Name must be at least 2 characters." },
  BAD_PHONE: { status: 400, message: "That is not a valid phone number." },
  BAD_EMAIL: { status: 400, message: "That is not a valid email address." },
  DUPLICATE_CANDIDATE: { status: 409, message: "Another candidate for the same job already has that phone number or email." },
  CV_BAD_TYPE: { status: 415, message: "A CV must be a PDF or a Word file." },
  CV_TOO_LARGE: { status: 413, message: "That CV is too large (5 MB at most)." },
  UNSUPPORTED_FILE_TYPE: { status: 415, message: "A CV must be a PDF or a Word file." },
  BAD_MODE: { status: 400, message: "Choose online or in person." },
  BAD_LINK: { status: 400, message: "An online interview needs a full https:// meeting link." },
  ADDRESS_REQUIRED: { status: 400, message: "An in-person interview needs an address." },
  ROUND_IN_PAST: { status: 400, message: "The interview time must not be in the past." },
  NOT_SHORTLISTED: { status: 409, message: "Only a shortlisted candidate can be scheduled for an interview." },
  ROUND_PENDING: { status: 409, message: "The current round has no result yet. Record it before scheduling the next one." },
  ROUND_DECIDED: { status: 409, message: "That round already has a result." },
  BAD_RESULT: { status: 400, message: "Choose Pass or Reject." },
  FEEDBACK_REQUIRED: { status: 400, message: "Write a short reason (at least 3 characters)." },
  NOT_READY_TO_SELECT: { status: 409, message: "A candidate can be selected only after passing an interview round." },
  NEED_ROLE_CHOICE: { status: 400, message: "Choose what to do with every job role in the file: use an existing role, create it, or skip those rows." },
  BAD_ROLE_CHOICE: { status: 400, message: "That job role choice is not valid for your companies." },
  BAD_SENDER: { status: 400, message: "Choose one of the listed companies as the sender." },
  BAD_TEMPLATE: { status: 400, message: "Unknown e-mail type." },
  NO_EMAIL: { status: 400, message: "This candidate has no valid email address. Add one first." },
  NO_ROUND: { status: 400, message: "Schedule an interview round first." },
  TEMPLATE_TOO_SHORT: { status: 400, message: "The subject and message are too short." },
  TEMPLATE_TOO_LONG: { status: 400, message: "The message is too long (4,000 characters at most)." },
  UNKNOWN_PLACEHOLDER: { status: 400, message: "The text uses a placeholder this system does not know." },
  UNFILLED_PLACEHOLDER: { status: 400, message: "The text still contains [not set]. Fill those gaps before sending." },
  RECENTLY_SENT: { status: 409, message: "That e-mail was just sent to this candidate. Wait a minute before sending it again." },
  MISSING_FIELDS: { status: 400, message: "First name, last name and email are required." },
  ALREADY_ONBOARDED: { status: 409, message: "This candidate was already sent to onboarding." },
  NOT_SELECTED: { status: 409, message: "Only a selected candidate can be sent to onboarding." },
  EMAIL_TAKEN: { status: 409, message: "Someone in that company already uses that email." },
  WEAK_PASSWORD: { status: 400, message: "Could not set a temporary password." },
  TEAM_NOT_FOUND: { status: 404, message: "That team does not exist in this company." },
  BAD_DATE: { status: 400, message: "Dates must be real days (YYYY-MM-DD)." },
};

function fail(res: Response, error: unknown) {
  if (isBadInput(error)) return res.status(400).json({ error: "One of the values sent is not valid." });
  const code = error instanceof Error ? error.message : "UNKNOWN";
  const known = MESSAGES[code];
  if (known) {
    const details = (error as { details?: string[] }).details;
    const message = details?.length ? `${known.message} ${details.join(" ")}` : known.message;
    return res.status(known.status).json({ error: message, code, ...(details ? { details } : {}) });
  }
  console.error("Recruit error:", error);
  return res.status(500).json({ error: "Something went wrong" });
}
const run = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    fail(res, e);
  }
};
const uid = (req: Request) => req.user!.userId;
const id = (req: Request) => String(req.params.id);
const body = (req: Request) => (req.body ?? {}) as Record<string, unknown>;

router.get("/me", run((req) => svc.me(uid(req))));
router.get("/dashboard", run((req) => svc.dashboard(uid(req))));

router.get("/recruiters", run((req) => svc.listRecruiters(uid(req))));
router.get("/recruiters/people", run((req) => svc.recruiterCandidates(uid(req), String(req.query.q ?? ""))));
router.post("/recruiters", run((req) => svc.addRecruiter(uid(req), String(body(req).userId ?? ""))));
router.post("/recruiters/:id/active", run((req) => svc.setRecruiterActive(uid(req), id(req), body(req).active !== false)));

router.get("/jobs", run((req) => svc.listJobs(uid(req))));
router.post("/jobs", run((req) => svc.createJob(uid(req), body(req))));
router.patch("/jobs/:id", run((req) => svc.updateJob(uid(req), id(req), body(req))));

router.post("/import/preview", run((req) => svc.importPreview(uid(req), body(req))));
router.post("/import/commit", run((req) => svc.importCommit(uid(req), body(req))));

router.get("/candidates", run((req) => svc.listCandidates(uid(req), req.query as Record<string, unknown>)));
router.post("/candidates/reassign", run((req) => svc.reassign(uid(req), body(req))));
router.get("/candidates/:id", run((req) => svc.candidateDetail(uid(req), id(req))));
router.patch("/candidates/:id", run((req) => svc.updateCandidate(uid(req), id(req), body(req))));
router.post("/candidates/:id/call", run((req) => svc.logCall(uid(req), id(req), body(req))));
router.put("/candidates/:id/questionnaire", run((req) => svc.saveQuestionnaire(uid(req), id(req), body(req))));
router.post("/candidates/:id/cv", run((req) => svc.setCv(uid(req), id(req), body(req))));
router.get("/candidates/:id/cv", async (req, res) => {
  try {
    const f = await svc.getCv(uid(req), id(req));
    res.setHeader("Content-Type", f.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `inline; filename="${f.fileName.replace(/[^\w.\- ]/g, "_")}"`);
    res.send(f.buffer);
  } catch (e) {
    fail(res, e);
  }
});
router.post("/candidates/:id/rounds", run((req) => svc.scheduleRound(uid(req), id(req), body(req))));
router.post("/candidates/:id/select", run((req) => svc.selectCandidate(uid(req), id(req))));
router.post("/candidates/:id/reject", run((req) => svc.rejectCandidate(uid(req), id(req), body(req))));
router.post("/candidates/:id/email/preview", run((req) => svc.emailPreview(uid(req), id(req), body(req))));
router.post("/candidates/:id/email/send", run((req) => svc.emailSend(uid(req), id(req), body(req))));
router.post("/candidates/:id/onboard", run((req) => svc.onboard(uid(req), id(req), body(req))));

router.patch("/rounds/:id", run((req) => svc.updateRound(uid(req), id(req), body(req))));
router.post("/rounds/:id/result", run((req) => svc.decideRound(uid(req), id(req), body(req))));

router.get("/templates", run((req) => svc.listTemplates(uid(req), req.query.companyId ? String(req.query.companyId) : undefined)));
router.put("/templates", run((req) => svc.saveTemplate(uid(req), body(req))));

export default router;
