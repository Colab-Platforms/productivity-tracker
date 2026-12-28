// RECRUIT CRM: the pure rules (no database, no network), so they can be tested on their own.
//
//   - call dispositions and how each one moves a candidate between stages
//   - the call questionnaire
//   - fair (round-robin) distribution of imported candidates among recruiters
//   - reading an imported sheet: headings, phone / e-mail checks
//   - e-mail wording (placeholders, safe HTML)

// ---------------------------------------------------------------------------
// STAGES AND DISPOSITIONS
// ---------------------------------------------------------------------------
export const STAGES = ["NEW", "CALLING", "SHORTLISTED", "INTERVIEW", "SELECTED", "CLOSED", "ONBOARDED"] as const;
export type Stage = (typeof STAGES)[number];

export const DISPOSITIONS = ["RINGING", "BUSY", "CALLBACK", "FOLLOW_UP", "REJECTED", "NOT_INTERESTED", "SHORTLISTED", "CALL_REJECTED"] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export const DISPOSITION_LABEL: Record<Disposition, string> = {
  RINGING: "Ringing",
  BUSY: "Busy",
  CALLBACK: "Callback",
  FOLLOW_UP: "Follow up / JD shared",
  REJECTED: "Rejected",
  NOT_INTERESTED: "Not interested",
  SHORTLISTED: "Shortlisted",
  CALL_REJECTED: "Call rejected / Voicemail",
};

export const isDisposition = (v: unknown): v is Disposition => typeof v === "string" && (DISPOSITIONS as readonly string[]).includes(v);

/** Dispositions that need a date and time to call again. */
export const needsCallback = (d: Disposition) => d === "CALLBACK" || d === "FOLLOW_UP";

/** The stage a call outcome leads to. */
export function stageAfterCall(d: Disposition): Stage {
  if (d === "REJECTED" || d === "NOT_INTERESTED") return "CLOSED";
  if (d === "SHORTLISTED") return "SHORTLISTED";
  return "CALLING";
}

/**
 * May a call outcome be logged while the candidate is in this stage?
 * A recruiter works the calling stages; once interviews start, or the candidate is closed, selected or onboarded, only HR can change things
 * (HR may reopen a closed candidate by logging a new outcome).
 */
export function canLogCall(stage: Stage, isHr: boolean): boolean {
  if (stage === "NEW" || stage === "CALLING" || stage === "SHORTLISTED") return true;
  if (stage === "CLOSED") return isHr;
  return false;
}

// ---------------------------------------------------------------------------
// QUESTIONNAIRE (the 14 questions from the hiring sheet)
// ---------------------------------------------------------------------------
export type QuestionKind = "text" | "number" | "email" | "phone" | "longtext" | "rating";
export const QUESTIONS: { key: string; label: string; kind: QuestionKind; max: number }[] = [
  { key: "name", label: "Name", kind: "text", max: 120 },
  { key: "number", label: "Number", kind: "phone", max: 20 },
  { key: "email", label: "Email ID", kind: "email", max: 160 },
  { key: "age", label: "Age", kind: "number", max: 3 },
  { key: "currentCompany", label: "Current company", kind: "text", max: 160 },
  { key: "lastCompany", label: "Last company", kind: "text", max: 160 },
  { key: "totalExperience", label: "Total experience", kind: "text", max: 60 },
  { key: "location", label: "Location", kind: "text", max: 120 },
  { key: "currentCtc", label: "Current CTC", kind: "text", max: 60 },
  { key: "expectedCtc", label: "Expected CTC", kind: "text", max: 60 },
  { key: "noticePeriod", label: "Notice period", kind: "text", max: 60 },
  { key: "remarks", label: "Remarks", kind: "longtext", max: 1000 },
  { key: "englishSkills", label: "English skills", kind: "rating", max: 20 },
  { key: "communicationSkills", label: "Communication skills", kind: "rating", max: 20 },
];
/** Every question except Remarks must be answered for the questionnaire to count as complete. */
export const REQUIRED_QUESTIONS = QUESTIONS.filter((q) => q.key !== "remarks").map((q) => q.key);

export const SKILL_LEVELS = ["Poor", "Average", "Good", "Very good", "Excellent"] as const;

export function cleanAnswers(raw: unknown): { answers: Record<string, string>; errors: string[] } {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const answers: Record<string, string> = {};
  const errors: string[] = [];
  for (const q of QUESTIONS) {
    const v = src[q.key];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s === "") continue;
    if (s.length > q.max) {
      errors.push(`${q.label} is too long (${q.max} characters at most).`);
      continue;
    }
    if (q.kind === "email" && !EMAIL_OK.test(s)) errors.push("Email ID is not a valid address.");
    else if (q.kind === "number") {
      const n = Number(s);
      if (!/^\d{1,3}$/.test(s) || n < 14 || n > 90) errors.push("Age must be a whole number between 14 and 90.");
    } else if (q.kind === "phone" && !validPhone(s)) errors.push("Number is not a valid phone number.");
    else if (q.kind === "rating" && !(SKILL_LEVELS as readonly string[]).includes(s)) errors.push(`${q.label} must be one of: ${SKILL_LEVELS.join(", ")}.`);
    answers[q.key] = s;
  }
  return { answers, errors };
}

export const isQuestionnaireComplete = (answers: Record<string, string>) => REQUIRED_QUESTIONS.every((k) => (answers[k] ?? "").trim() !== "");

// ---------------------------------------------------------------------------
// PHONE / E-MAIL
// ---------------------------------------------------------------------------
export const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const digits = (s: string) => s.replace(/\D/g, "");
export const validPhone = (s: string) => {
  if (!/^[+(\d][\d\s\-().]*$/.test(s.trim())) return false;
  const d = digits(s);
  return d.length >= 7 && d.length <= 15;
};
/** The key used to spot the same person twice: digits only, the last 10 (so +91, 0 and spaces do not make two people). */
export const phoneKey = (s: string | null | undefined): string | null => {
  const d = digits(String(s ?? ""));
  if (d.length < 7) return null;
  return d.length > 10 ? d.slice(-10) : d;
};
export const emailKey = (s: string | null | undefined): string | null => {
  const e = String(s ?? "").trim().toLowerCase();
  return e && EMAIL_OK.test(e) ? e : null;
};

/** A pasted meeting link: https only, no login in the address, no local or raw-IP host. */
export function checkMeetingLink(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (!host.includes(".") || host === "localhost" || /^[\d.]+$/.test(host) || host.includes(":")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// DISTRIBUTION
// ---------------------------------------------------------------------------
/**
 * Hand `count` candidates to the recruiters in turn. Recruiters who already carry the fewest open candidates go first, so a second import
 * evens things out; inside one batch the counts differ by at most one. Returns one recruiter id per candidate, in order.
 */
export function distribute(count: number, recruiters: { id: string; load: number }[]): string[] {
  if (count <= 0 || recruiters.length === 0) return [];
  const order = [...recruiters].sort((a, b) => a.load - b.load || a.id.localeCompare(b.id));
  return Array.from({ length: count }, (_, i) => order[i % order.length].id);
}

// ---------------------------------------------------------------------------
// IMPORT SHEET
// ---------------------------------------------------------------------------
export const SHEET_FIELDS = ["name", "phone", "email", "location", "jobTitle", "jobCompany", "currentCompany", "experience", "currentCtc", "expectedCtc", "noticePeriod", "remarks", "cvLink"] as const;
export type SheetField = (typeof SHEET_FIELDS)[number];
export const SHEET_SYNONYMS: Record<SheetField, string[]> = {
  name: ["name", "fullname", "candidatename", "applicantname", "candidate"],
  phone: ["phone", "phonenumber", "mobile", "mobilenumber", "mobileno", "contact", "contactnumber", "contactno", "number", "phoneno"],
  email: ["email", "emailid", "emailaddress", "mail", "mailid"],
  location: ["location", "city", "currentlocation", "place"],
  currentCompany: ["currentcompany", "company", "currentemployer", "employer", "organisation", "organization"],
  experience: ["experience", "totalexperience", "exp", "yearsofexperience", "totalexp"],
  cvLink: ["cv", "cvlink", "resume", "resumelink", "cvurl", "resumeurl"],
  // The role the person applied for and the company that is hiring. "Company name" next to a job title means the hiring company, not the person's employer.
  jobTitle: ["jobtitle", "job", "jobrole", "role", "position", "appliedfor", "applyingfor", "postapplied", "jobposition"],
  jobCompany: ["companyname", "hiringcompany", "jobcompany", "companyapplied", "entity", "platform"],
  currentCtc: ["currentctc", "ctc", "currentsalary", "currentpackage"],
  expectedCtc: ["expctc", "expectedctc", "expectedsalary", "expectedpackage"],
  noticePeriod: ["noticeperiod", "notice", "noticeperioddays"],
  remarks: ["remarks", "remark", "notes", "comments", "comment"],
};
export const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Which column holds which field. A column is used once; unknown columns are ignored. */
export function mapHeaders(headers: unknown[]): Partial<Record<SheetField, number>> {
  const out: Partial<Record<SheetField, number>> = {};
  const used = new Set<number>();
  for (const f of SHEET_FIELDS) {
    const i = headers.findIndex((h, idx) => !used.has(idx) && SHEET_SYNONYMS[f].includes(norm(h)));
    if (i >= 0) {
      out[f] = i;
      used.add(i);
    }
  }
  // A plain "Company" column beside a job title is the hiring company. (Without a job title it stays the person's current company.)
  if (out.jobTitle !== undefined && out.jobCompany === undefined && out.currentCompany !== undefined && norm(headers[out.currentCompany]) === "company") {
    out.jobCompany = out.currentCompany;
    delete out.currentCompany;
  }
  return out;
}

// ---------------------------------------------------------------------------
// WHICH JOB ROLE A ROW BELONGS TO (a sheet can hold several roles)
// ---------------------------------------------------------------------------
export type PlatformRef = { id: string; name: string; slug: string };
export type JobRef = { id: string; title: string; platformId: string };
/** The companies a sheet's "company name" can mean: every company whose name or short name equals or starts with the text; only when none does, those that contain it. Empty text = every company.
 *  An exact match does NOT shut out the others: "Colab" equals the company Co-Lab but also starts "Colab Esports" and "Colab Platforms", so it stays ambiguous and HR decides. */
export function matchCompanies(text: string, platforms: PlatformRef[]): PlatformRef[] {
  const t = norm(text);
  if (!t) return platforms;
  const starts = platforms.filter((p) => norm(p.name).startsWith(t) || norm(p.slug).startsWith(t));
  if (starts.length) return starts;
  return platforms.filter((p) => norm(p.name).includes(t) || norm(p.slug).includes(t));
}
export type RoleGroupStatus = "MATCHED" | "MISSING" | "AMBIGUOUS_JOB" | "NO_TITLE";
/** Decides what a (title, company) pair means. Nothing is created or guessed: more than one possible answer is returned as such. */
export function resolveRole(title: string, companyText: string, platforms: PlatformRef[], openJobs: JobRef[]): { status: RoleGroupStatus; jobId: string | null; jobOptions: JobRef[]; companyOptions: PlatformRef[] } {
  if (!norm(title)) return { status: "NO_TITLE", jobId: null, jobOptions: [], companyOptions: [] };
  const companies = matchCompanies(companyText, platforms);
  const ids = new Set(companies.map((c) => c.id));
  const hits = openJobs.filter((j) => norm(j.title) === norm(title) && ids.has(j.platformId));
  if (hits.length === 1) return { status: "MATCHED", jobId: hits[0].id, jobOptions: [], companyOptions: [] };
  if (hits.length > 1) return { status: "AMBIGUOUS_JOB", jobId: null, jobOptions: hits, companyOptions: [] };
  return { status: "MISSING", jobId: null, jobOptions: [], companyOptions: companies.length ? companies : platforms };
}
export const groupKey = (title: string, companyText: string) => (norm(title) ? `${norm(title)}|${norm(companyText)}` : "~");

/** The heading row = the first of the first 30 rows that names a Name column and a Phone or Email column. -1 if none. */
export function findHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const m = mapHeaders(rows[i] ?? []);
    if (m.name !== undefined && (m.phone !== undefined || m.email !== undefined)) return i;
  }
  return -1;
}

export type SheetRow = {
  name: string; phone: string; email: string; location: string; currentCompany: string; experience: string; cvLink: string;
  jobTitle?: string; jobCompany?: string; currentCtc?: string; expectedCtc?: string; noticePeriod?: string; remarks?: string;
};
/** The questionnaire answers a sheet row can pre-fill. Only values that pass the questionnaire's own checks are kept; the rest are dropped, never repaired. */
export function sheetAnswers(r: SheetRow): Record<string, string> {
  const raw: Record<string, string> = { name: r.name, number: r.phone, email: r.email, location: r.location, currentCompany: r.currentCompany, totalExperience: r.experience, currentCtc: r.currentCtc ?? "", expectedCtc: r.expectedCtc ?? "", noticePeriod: r.noticePeriod ?? "", remarks: r.remarks ?? "" };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v) continue;
    const c = cleanAnswers({ [k]: v });
    if (c.errors.length === 0) Object.assign(out, c.answers);
  }
  return out;
}
/** A row carries something the questionnaire can use (money, notice, remarks): only then is a questionnaire started for the candidate. */
export const hasSheetExtras = (r: SheetRow) => !!(r.currentCtc || r.expectedCtc || r.noticePeriod || r.remarks);
export type RowProblem = { code: string; message: string };

/** Checks one imported row. Nothing is changed or guessed: a bad value is reported, never repaired. */
export function checkRow(r: SheetRow): RowProblem[] {
  const out: RowProblem[] = [];
  if (!r.name) out.push({ code: "NO_NAME", message: "Name is missing." });
  else if (r.name.length > 120) out.push({ code: "NAME_LONG", message: "Name is longer than 120 characters." });
  if (!r.phone && !r.email) out.push({ code: "NO_CONTACT", message: "Needs a phone number or an email address." });
  if (r.phone && !validPhone(r.phone)) out.push({ code: "BAD_PHONE", message: `"${r.phone}" is not a valid phone number.` });
  if (r.email && !EMAIL_OK.test(r.email)) out.push({ code: "BAD_EMAIL", message: `"${r.email}" is not a valid email address.` });
  if (r.cvLink && !checkMeetingLink(r.cvLink)) out.push({ code: "BAD_CV_LINK", message: "The CV link must be a full https:// address." });
  for (const k of ["location", "currentCompany", "experience"] as const) if (r[k].length > 160) out.push({ code: "LONG", message: `${k} is too long.` });
  return out;
}

// ---------------------------------------------------------------------------
// E-MAIL WORDING
// ---------------------------------------------------------------------------
export const TEMPLATE_KEYS = ["ONLINE_INVITE", "OFFLINE_INVITE", "REJECTED", "SELECTED"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
export const isTemplateKey = (v: unknown): v is TemplateKey => typeof v === "string" && (TEMPLATE_KEYS as readonly string[]).includes(v);

export const TEMPLATE_LABEL: Record<TemplateKey, string> = {
  ONLINE_INVITE: "Interview invitation (online)",
  OFFLINE_INVITE: "Interview invitation (in person)",
  REJECTED: "Not selected",
  SELECTED: "Selected",
};

export const PLACEHOLDERS = ["name", "job", "company", "round", "date", "time", "link", "address", "interviewer", "sender"] as const;

export const DEFAULT_TEMPLATES: Record<TemplateKey, { subject: string; body: string }> = {
  ONLINE_INVITE: {
    subject: "Interview invitation: {{job}} ({{round}}) at {{company}}",
    body: "Dear {{name}},\n\nThank you for your interest in the {{job}} position at {{company}}. We would like to invite you for {{round}}.\n\nDate: {{date}}\nTime: {{time}}\nMode: Online\nMeeting link: {{link}}\n\nPlease join a few minutes early and keep a stable internet connection. If this time does not suit you, reply to this email and we will arrange another slot.\n\nRegards,\n{{sender}}\n{{company}}",
  },
  OFFLINE_INVITE: {
    subject: "Interview invitation: {{job}} ({{round}}) at {{company}}",
    body: "Dear {{name}},\n\nThank you for your interest in the {{job}} position at {{company}}. We would like to invite you for {{round}}.\n\nDate: {{date}}\nTime: {{time}}\nMode: In person\nAddress: {{address}}\n\nPlease carry a copy of your resume and a photo ID. If this time does not suit you, reply to this email and we will arrange another slot.\n\nRegards,\n{{sender}}\n{{company}}",
  },
  REJECTED: {
    subject: "Update on your application for {{job}} at {{company}}",
    body: "Dear {{name}},\n\nThank you for the time you spent speaking with us about the {{job}} position at {{company}}. After careful consideration we have decided not to move forward with your application at this time.\n\nWe will keep your details and wish you every success in your search.\n\nRegards,\n{{sender}}\n{{company}}",
  },
  SELECTED: {
    subject: "Good news about your application for {{job}} at {{company}}",
    body: "Dear {{name}},\n\nWe are pleased to tell you that you have been selected for the {{job}} position at {{company}}. Our HR team will contact you shortly with the next steps and your offer details.\n\nCongratulations and welcome!\n\nRegards,\n{{sender}}\n{{company}}",
  },
};

export type TemplateVars = Partial<Record<(typeof PLACEHOLDERS)[number], string>>;

/** Fills {{placeholders}} in plain text. A placeholder with no value becomes "[not set]" so a gap is visible in the preview, never silently blank. */
export function fillTemplate(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (_m, key: string) => {
    const v = (vars as Record<string, string | undefined>)[key];
    return v && v.trim() ? v : "[not set]";
  });
}

/** The placeholders in a text that this system does not know (so a typo is caught before it is sent). */
export function unknownPlaceholders(text: string): string[] {
  const found = [...text.matchAll(/\{\{\s*([a-zA-Z]+)\s*\}\}/g)].map((m) => m[1]);
  return [...new Set(found.filter((k) => !(PLACEHOLDERS as readonly string[]).includes(k)))];
}

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Plain text to HTML: everything is escaped first, then blank lines become paragraphs and single line breaks become <br>. Typed text can never inject markup. */
export function bodyToHtml(body: string): string {
  const paras = body.replace(/\r\n/g, "\n").trim().split(/\n{2,}/);
  const inner = paras.map((p) => `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">${inner}</body></html>`;
}
