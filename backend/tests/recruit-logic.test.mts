// Recruit CRM pure rules: no database needed.  Run: npx tsx tests/recruit-logic.test.mts
import {
  DEFAULT_TEMPLATES, TEMPLATE_KEYS, bodyToHtml, canLogCall, checkMeetingLink, checkRow, cleanAnswers, distribute, emailKey, escapeHtml, fillTemplate, findHeaderRow,
  isQuestionnaireComplete, mapHeaders, needsCallback, phoneKey, stageAfterCall, unknownPlaceholders, validPhone, DISPOSITIONS, QUESTIONS, groupKey, hasSheetExtras, matchCompanies, resolveRole, sheetAnswers,
} from "../src/modules/recruit/recruit.logic.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x))); };

// ---- stages and dispositions ----
ok("eight dispositions, as on the notebook page", DISPOSITIONS.length === 8);
ok("rejected / not interested close the candidate", stageAfterCall("REJECTED") === "CLOSED" && stageAfterCall("NOT_INTERESTED") === "CLOSED");
ok("shortlisted moves to SHORTLISTED", stageAfterCall("SHORTLISTED") === "SHORTLISTED");
ok("ringing / busy / callback / follow up / call rejected keep calling", (["RINGING", "BUSY", "CALLBACK", "FOLLOW_UP", "CALL_REJECTED"] as const).every((d) => stageAfterCall(d) === "CALLING"));
ok("only callback and follow up need a date", DISPOSITIONS.filter(needsCallback).join() === "CALLBACK,FOLLOW_UP");
ok("a recruiter can log calls in NEW, CALLING, SHORTLISTED", (["NEW", "CALLING", "SHORTLISTED"] as const).every((s) => canLogCall(s, false)));
ok("a recruiter cannot touch a closed, interview, selected or onboarded candidate", (["CLOSED", "INTERVIEW", "SELECTED", "ONBOARDED"] as const).every((s) => !canLogCall(s, false)));
ok("HR may reopen a closed candidate, but never an interview/selected/onboarded one", canLogCall("CLOSED", true) && !canLogCall("INTERVIEW", true) && !canLogCall("SELECTED", true) && !canLogCall("ONBOARDED", true));

// ---- questionnaire ----
ok("fourteen questions", QUESTIONS.length === 14);
const full: Record<string, string> = { name: "A B", number: "9876543210", email: "a@b.co", age: "28", currentCompany: "X", lastCompany: "Y", totalExperience: "5 yrs", location: "Pune", currentCtc: "6 LPA", expectedCtc: "8 LPA", noticePeriod: "30 days", englishSkills: "Good", communicationSkills: "Very good" };
ok("complete without remarks", isQuestionnaireComplete(full));
ok("one answer missing = partial", !isQuestionnaireComplete({ ...full, location: "" }));
ok("nothing answered = partial", !isQuestionnaireComplete({}));
const c1 = cleanAnswers({ ...full, age: "12" });
ok("age below 14 is refused", c1.errors.length === 1 && /Age/.test(c1.errors[0]), c1);
ok("bad email is refused", cleanAnswers({ email: "nope" }).errors.length === 1);
ok("bad skill level is refused", cleanAnswers({ englishSkills: "Fluent" }).errors.length === 1);
ok("unknown keys are dropped", Object.keys(cleanAnswers({ hack: "x", name: "A" }).answers).join() === "name");
ok("blank answers are dropped, not stored", Object.keys(cleanAnswers({ name: "  ", location: "Pune" }).answers).join() === "location");
ok("an over-long answer is refused", cleanAnswers({ remarks: "x".repeat(1001) }).errors.length === 1);
ok("cleanAnswers survives garbage", cleanAnswers(null).errors.length === 0 && cleanAnswers([1, 2]).errors.length === 0 && cleanAnswers("x").errors.length === 0);

// ---- phone / email ----
ok("valid phones", ["9876543210", "+91 98765 43210", "(022) 2345-6789"].every(validPhone));
ok("invalid phones", ["abc", "12", "98765x43210", "1".repeat(20)].every((p) => !validPhone(p)));
ok("+91, 0 and spaces do not make two people", phoneKey("+91 98765 43210") === "9876543210" && phoneKey("9876543210") === "9876543210" && phoneKey("98765-43210") === "9876543210");
ok("too short = no key", phoneKey("123") === null && phoneKey("") === null && phoneKey(null) === null);
ok("email key is lower case and trimmed", emailKey("  A@B.CO ") === "a@b.co" && emailKey("bad") === null);

// ---- meeting link ----
ok("https link accepted", checkMeetingLink("https://meet.google.com/abc-defg-hij") !== null);
ok("http, localhost, raw IP, credentials, junk refused", ["http://meet.x.com/a", "https://localhost/a", "https://10.0.0.1/a", "https://u:p@meet.x.com/a", "not a url", "https://singleword/a", "javascript:alert(1)"].every((l) => checkMeetingLink(l) === null));

// ---- distribution ----
const d1 = distribute(10, [{ id: "a", load: 0 }, { id: "b", load: 0 }, { id: "c", load: 0 }]);
const cnt = (arr: string[]) => arr.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
const c10 = Object.values(cnt(d1));
ok("10 candidates, 3 recruiters: counts differ by at most one", Math.max(...c10) - Math.min(...c10) <= 1 && d1.length === 10, cnt(d1));
ok("9 candidates, 3 recruiters: exactly 3 each", Object.values(cnt(distribute(9, [{ id: "a", load: 0 }, { id: "b", load: 0 }, { id: "c", load: 0 }]))).every((n) => n === 3));
ok("the least loaded recruiter goes first", distribute(1, [{ id: "a", load: 5 }, { id: "b", load: 0 }])[0] === "b");
ok("2 candidates go to the 2 least loaded", distribute(2, [{ id: "a", load: 9 }, { id: "b", load: 1 }, { id: "c", load: 2 }]).sort().join() === "b,c");
ok("one recruiter gets everything", distribute(4, [{ id: "a", load: 0 }]).every((x) => x === "a"));
ok("no recruiters or no candidates gives nothing", distribute(5, []).length === 0 && distribute(0, [{ id: "a", load: 0 }]).length === 0);
ok("deterministic for the same input", JSON.stringify(distribute(7, [{ id: "b", load: 0 }, { id: "a", load: 0 }])) === JSON.stringify(distribute(7, [{ id: "a", load: 0 }, { id: "b", load: 0 }])));

// ---- sheet ----
const m = mapHeaders(["S.No", "Candidate Name", "Mobile No.", "Email ID", "City", "Total Experience", "Resume Link", "Current Company"]);
ok("headings are recognised by their usual names", m.name === 1 && m.phone === 2 && m.email === 3 && m.location === 4 && m.experience === 5 && m.cvLink === 6 && m.currentCompany === 7, m);
ok("the heading row is found below a title", findHeaderRow([["Hiring list Dec"], [], ["Name", "Phone"], ["A", "9876543210"]]) === 2);
ok("no heading row = -1", findHeaderRow([["foo", "bar"], ["1", "2"]]) === -1);
ok("a sheet with only a name column is not enough", findHeaderRow([["Name", "Notes"]]) === -1);
const row = (o: Partial<Record<string, string>>) => ({ name: "A B", phone: "9876543210", email: "", location: "", currentCompany: "", experience: "", cvLink: "", ...o });
ok("a good row has no problems", checkRow(row({})).length === 0);
ok("name missing", checkRow(row({ name: "" })).some((p) => p.code === "NO_NAME"));
ok("no phone and no email", checkRow(row({ phone: "" })).some((p) => p.code === "NO_CONTACT"));
ok("only an email is fine", checkRow(row({ phone: "", email: "a@b.co" })).length === 0);
ok("bad phone and bad email are named, not repaired", checkRow(row({ phone: "12ab", email: "x" })).map((p) => p.code).sort().join() === "BAD_EMAIL,BAD_PHONE");
ok("a non-https CV link is flagged", checkRow(row({ cvLink: "ftp://x" })).some((p) => p.code === "BAD_CV_LINK"));

// ---- e-mail wording ----
ok("all four templates exist and use only known placeholders", TEMPLATE_KEYS.every((k) => unknownPlaceholders(DEFAULT_TEMPLATES[k].subject + DEFAULT_TEMPLATES[k].body).length === 0));
ok("a placeholder is filled", fillTemplate("Hi {{name}}", { name: "Asha" }) === "Hi Asha");
ok("a missing value is visible, not blank", fillTemplate("Join {{link}}", {}) === "Join [not set]");
ok("spaces inside braces are tolerated", fillTemplate("{{ name }}", { name: "A" }) === "A");
ok("a typo'd placeholder is reported", unknownPlaceholders("Dear {{nmae}}, {{name}}").join() === "nmae");
ok("html is escaped", escapeHtml(`<script>"x"&'y'`) === "&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;");
const h = bodyToHtml('Hello <b>x</b>\n\nSecond <img src=x onerror=alert(1)>\nline');
ok("typed text can never become markup", !/<b>|<img/.test(h) && h.includes("&lt;b&gt;") && h.includes("&lt;img"), h);
ok("blank lines become paragraphs and single breaks become <br>", (h.match(/<p /g) ?? []).length === 2 && h.includes("<br>line"));
const filled = fillTemplate(DEFAULT_TEMPLATES.ONLINE_INVITE.body, { name: "Asha", job: "Dev", company: "Acme", round: "Round 1", date: "Tue", time: "10:00 AM", link: "https://meet.x.com/a", sender: "Ravi" });
ok("the online invitation is complete when every value is given", !/\[not set\]/.test(filled) && /Asha/.test(filled) && /https:\/\/meet\.x\.com\/a/.test(filled));
ok("the online invitation shows a gap when the link is missing", /\[not set\]/.test(fillTemplate(DEFAULT_TEMPLATES.ONLINE_INVITE.body, { name: "A", job: "D", company: "C", round: "R", date: "d", time: "t", sender: "s" })));

// ---- the real sheet: "recruit - ai tool.xlsx" ----
const H = ["cv ", "Sr no ", "Name", "Email ID", "Mobile no ", "source ", "job_title", "company name", "Recent call date", "Current Designation", "Current CTC", "Exp CTC", "Notice period", "Joining date", "Location", "Total EXP", "Relevant exp", "remarks", "status "];
const hm = mapHeaders(H);
ok("the real sheet: name, e-mail, phone, location, experience, cv are found", hm.name === 2 && hm.email === 3 && hm.phone === 4 && hm.location === 14 && hm.experience === 15 && hm.cvLink === 0, hm);
ok("the real sheet: job_title and company name are the ROLE and the hiring company", hm.jobTitle === 6 && hm.jobCompany === 7 && hm.currentCompany === undefined, hm);
ok("the real sheet: CTCs, notice period and remarks are found", hm.currentCtc === 10 && hm.expectedCtc === 11 && hm.noticePeriod === 12 && hm.remarks === 17, hm);
ok("the real sheet: Sr no, source, designation, relevant exp, joining date, status are not mixed up with anything", ![hm.name, hm.phone, hm.email, hm.location, hm.experience].some((i) => [1, 5, 9, 13, 16, 18].includes(i as number)), hm);
ok("the header row is found", findHeaderRow([H, []]) === 0);
const noRole = mapHeaders(["Name", "Phone", "Company"]);
ok("without a job title a plain Company column is still the person's current company", noRole.currentCompany === 2 && noRole.jobCompany === undefined, noRole);
const withRole = mapHeaders(["Name", "Phone", "Role", "Company"]);
ok("with a job title a plain Company column is the hiring company", withRole.jobCompany === 3 && withRole.currentCompany === undefined && withRole.jobTitle === 2, withRole);

const P = [{ id: "p1", name: "Colab Platforms Limited", slug: "colab-platforms-limited" }, { id: "p2", name: "Colab Esports", slug: "colab-esports" }, { id: "p3", name: "Take Health", slug: "take-health" }, { id: "p4", name: "Co-Lab", slug: "co-lab" }];
ok("an exact company name wins", matchCompanies("Take Health", P).map((p) => p.id).join() === "p3");
ok("a short name matches every company that equals or starts with it ('Colab' is not guessed, even though it equals Co-Lab)", matchCompanies("Colab", P).map((p) => p.id).sort().join() === "p1,p2,p4", matchCompanies("Colab", P));
ok("spacing and capitals do not matter", matchCompanies("  COLAB   esports ", P).map((p) => p.id).join() === "p2");
ok("no company text = every company", matchCompanies("", P).length === 4);
ok("an unknown company matches nothing", matchCompanies("Zzz Corp", P).length === 0);
const J = [{ id: "j1", title: "Full stack", platformId: "p1" }, { id: "j2", title: "Full Stack Developer", platformId: "p2" }, { id: "j3", title: "Sales Executive", platformId: "p1" }, { id: "j4", title: "Sales Executive", platformId: "p2" }];
let rr = resolveRole("Fullstack", "Colab Platforms Limited", P, J);
ok("title spacing differences still match (Fullstack = Full stack)", rr.status === "MATCHED" && rr.jobId === "j1", rr);
rr = resolveRole("Full stack", "Colab", P, J);
ok("'Colab' + a title that exists in only one of the Colab companies is a clear match", rr.status === "MATCHED" && rr.jobId === "j1", rr);
rr = resolveRole("Sales Executive", "Colab", P, J);
ok("the same title open in two companies the text could mean is AMBIGUOUS, not guessed", rr.status === "AMBIGUOUS_JOB" && rr.jobOptions.length === 2, rr);
rr = resolveRole("Sales Executive", "Colab Esports", P, J);
ok("naming the company settles it", rr.status === "MATCHED" && rr.jobId === "j4", rr);
rr = resolveRole("Data Analyst", "Take Health", P, J);
ok("a role that does not exist is MISSING and offers the company to create it in", rr.status === "MISSING" && rr.companyOptions.map((p) => p.id).join() === "p3", rr);
rr = resolveRole("Data Analyst", "Colab", P, J);
ok("a missing role with an ambiguous company offers every possible company", rr.status === "MISSING" && rr.companyOptions.length === 3, rr);
rr = resolveRole("Data Analyst", "Zzz Corp", P, J);
ok("a missing role with an unknown company offers all companies HR can reach", rr.status === "MISSING" && rr.companyOptions.length === 4, rr);
ok("a row with no title has no role", resolveRole("  ", "Colab", P, J).status === "NO_TITLE");
ok("group keys ignore spacing and capitals, and blank titles share one key", groupKey("Full Stack", "Colab") === groupKey(" full  stack ", "COLAB") && groupKey("", "x") === "~");

const sr = { name: "Vinayak", phone: "9819121547", email: "v@x.in", location: "goregaon", currentCompany: "", experience: "0", cvLink: "", currentCtc: "14000", expectedCtc: "20000", noticePeriod: "10", remarks: "" };
const sa = sheetAnswers(sr);
ok("the sheet pre-fills the questionnaire", sa.currentCtc === "14000" && sa.expectedCtc === "20000" && sa.noticePeriod === "10" && sa.totalExperience === "0" && sa.location === "goregaon" && sa.number === "9819121547" && !("age" in sa), sa);
ok("blank values are not pre-filled", !("remarks" in sa) && !("currentCompany" in sa));
ok("a value the questionnaire would refuse is dropped, not repaired", !("email" in sheetAnswers({ ...sr, email: "nope" })) && !("number" in sheetAnswers({ ...sr, phone: "12ab" })));
ok("the questionnaire is only started when the sheet has money, notice or remarks", hasSheetExtras(sr) && !hasSheetExtras({ ...sr, currentCtc: "", expectedCtc: "", noticePeriod: "" }));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
