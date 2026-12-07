// Role-aware repetitive-task rules, no database. Run: npx tsx tests/recurring-role.test.mts
import { readFileSync } from "node:fs";
import * as R from "../src/modules/tasks/recurringRole.logic.js";
import { detect, DEFAULT_SETTINGS } from "../src/modules/tasks/repetition.logic.js";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => { cond ? pass++ : fail++; console.log((cond ? "PASS " : "FAIL ") + name + (!cond && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 300) : "")); };
const S = { minCount: 3, windowDays: 7 };
const GEN = { ...DEFAULT_SETTINGS, similarityPct: 70 };
let n = 0;
const T = (date: string, title: string, status = "PENDING", o: Partial<R.RoleTask> = {}): R.RoleTask => ({ id: "t" + ++n, userId: "u1", teamId: "p1", date, title, description: null, status, approvalStatus: "APPROVED", ...o });

// --- roles come from the designation, never a name
for (const d of ["Social Media Manager", "Content Creator", "Graphic Designer", "Senior Graphic Designer", "Video Editor", "UI/UX Designer", "Motion Graphics", "Jr. Creative Producer", "Creative Head"])
  ok(`designation "${d}" has the content and creative profile`, R.profileFor(d)?.id === "CONTENT_CREATIVE", d);
for (const d of ["Software Developer", "Accountant", "HR Generalist", "Telecaller", "BDE", "Project Manager", null, ""])
  ok(`designation "${d}" has no recurring-work profile (the general detector applies)`, R.profileFor(d as string | null) === null, d);
ok("the profile table is data: one entry per role, adding a role is adding an entry", Array.isArray(R.ROLE_PROFILES) && R.ROLE_PROFILES.every((p) => p.id && p.designationWords.length && p.vocabulary.length));
ok("no person's name is written into the rules", !/devashree|vora/i.test(readFileSync(new URL("../src/modules/tasks/recurringRole.logic.ts", import.meta.url), "utf8") + readFileSync(new URL("../src/modules/tasks/repetition.detect.ts", import.meta.url), "utf8")));

// --- vocabulary: the role's words
const cv = R.vocabularyFor(R.profileFor("Social Media Manager"));
ok("a person with no profile has an empty vocabulary, so nothing of theirs is treated as recurring", R.vocabularyFor(null).size === 0 && !R.isRoleActivity("Posting content", new Set()));
for (const t of ["Making content calendar for AI Adoption", "Shooting reel for ai adoption", "Posting content with relevant hashtags and captions", "Writing scripts for Kundli Raj", "Creating 3-4 graphics", "Content research for the week"]) ok(`"${t}" is part of a content creator's recurring work`, R.isRoleActivity(t, cv), t);
for (const t of ["testing for mybhagya", "setting up the X Account", "sitting with komal and rhea to understand meta account settings", "making report on marketplace"]) ok(`"${t}" is NOT treated as recurring work (it goes through the general detector)`, !R.isRoleActivity(t, cv), t);

// --- strict similarity: different deliverables are different work
const a = "Making content calendar for AI Adoption", b = "Making 3 graphics for AI Adoption as per content calendar";
ok("a content calendar and the graphics made from it are NOT the same work", R.strictSimilarity(a, b) < R.STRICT_SAME, R.strictSimilarity(a, b));
ok("the same graphics for another brand are NOT the same work", R.strictSimilarity("Making 3 graphics for Kundli Raj as per content calendar", "Making 3 graphics for AI Adoption as per content calendar") < R.STRICT_SAME);
ok("scripting plus reel shoot is not the same work as reel shoot", R.strictSimilarity("Reel shoot for ai adoption", "scripting and reel shoot for ai adoption") < R.STRICT_SAME);
ok("the identical entry is the same work", R.strictSimilarity(b, b) === 1);
ok("a different number of graphics lowers the match", R.strictSimilarity("Making 3 graphics for Kundli Raj", "Making 6 graphics for Kundli Raj") < 1);

// --- Devashree-style records (the titles of the flags that were raised on live): normal recurring work
const week = [
  T("2026-12-01", "Making content calendar for AI Adoption", "COMPLETED"), T("2026-12-02", "Making 3 graphics for AI Adoption as per content calendar"), T("2026-12-03", "Making 3 graphics for AI Adoption as per content calendar", "PENDING"),
  T("2026-12-01", "Making content calendar for Avatar Learning", "COMPLETED"), T("2026-12-02", "Making 3 graphics for Avatar learning as per content calendar"), T("2026-12-03", "Making 3 graphics for Avatar learning as per content calendar"),
  T("2026-12-01", "Making content calendar for Kundli Raj", "COMPLETED"), T("2026-12-01", "Making content calendar for Mybhagya", "COMPLETED"), T("2026-12-02", "Making 2-3 graphics for Kundli Raj as per content calendar"),
  T("2026-12-03", "Making 3 graphics for Kundli Raj as per content calendar"), T("2026-12-03", "Making 6 graphics for MyBhagya as per content calendar"),
  T("2026-11-19", "scripting for ai adoption", "COMPLETED"), T("2026-11-20", "Reel shoot for ai adoption", "IN_PROGRESS"), T("2026-11-21", "scripting and reel shoot for ai adoption", "IN_PROGRESS"),
];
const plainFlags = detect(week.map((t) => ({ ...t })), { ...GEN, minCount: 3, windowDays: 7 });
ok("the GENERAL detector does flag that week (that was the complaint)", plainFlags.length >= 1, plainFlags.length);
ok("the role-aware rules do NOT flag the same week", detectRecurring0(week).length === 0, detectRecurring0(week));
function detectRecurring0(x: R.RoleTask[]) { return R.detectRecurring(x, S); }

// --- different posts on different days with the same wording, completed each day
const daily = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"].map((d) => T(d, "Posting content for ai adoption on different social media platforms", "COMPLETED"));
ok("the same daily routine completed every day is a recurring responsibility, not flagged", R.detectRecurring(daily, S).length === 0);

// --- repeated without new output
const stuck = ["2026-12-01", "2026-12-02", "2026-12-03"].map((d) => T(d, "Making 3 graphics for AI Adoption as per content calendar", "IN_PROGRESS"));
const sf = R.detectRecurring(stuck, S);
ok("the identical entry three days running, never completed: flagged for review as repeated without new output", sf.length === 1 && sf[0].kind === "NO_NEW_OUTPUT" && sf[0].count === 3 && /no sign of new output/.test(sf[0].reason), sf);
ok("two days is not enough to flag", R.detectRecurring(stuck.slice(0, 2), S).length === 0);
ok("if most of them were completed it is a routine, not flagged", R.detectRecurring(stuck.map((t, i) => ({ ...t, status: i < 2 ? "COMPLETED" : "IN_PROGRESS" })), S).length === 0);
ok("identical wording for DIFFERENT brands is different work", R.detectRecurring([T("2026-12-01", "Making 3 graphics for Kundli Raj as per content calendar"), T("2026-12-02", "Making 3 graphics for AI Adoption as per content calendar"), T("2026-12-03", "Making 3 graphics for Avatar Learning as per content calendar")], S).length === 0);
ok("a window wider than the company setting is not stretched (entries 10 days apart)", R.detectRecurring([T("2026-12-01", "Reel shoot for ai adoption"), T("2026-12-08", "Reel shoot for ai adoption"), T("2026-12-15", "Reel shoot for ai adoption")], S).length === 0);

// --- genuine duplicates
const dup = R.detectRecurring([T("2026-12-02", "Designing banner for launch", "COMPLETED", { description: "Banner for the launch post" }), T("2026-12-02", "Designing banner for launch", "COMPLETED", { description: "Banner for the launch post" })], S);
ok("the same title and the same details twice on one day is a genuine duplicate (flagged even though both are completed)", dup.length === 1 && dup[0].kind === "DUPLICATE" && dup[0].count === 2, dup);
ok("the same title the same day with DIFFERENT details is two pieces of work", R.detectRecurring([T("2026-12-02", "Designing banner for launch", "COMPLETED", { description: "Facebook banner" }), T("2026-12-02", "Designing banner for launch", "COMPLETED", { description: "Youtube thumbnail art" })], S).length === 0);

// --- other roles keep the general behaviour
const dev = ["2026-12-01", "2026-12-02", "2026-12-03"].map((d) => T(d, "Fix the login bug", "IN_PROGRESS"));
ok("a developer repeating an open task three days running is still flagged by the general detector", detect(dev.map((t) => ({ ...t })), GEN).length === 1);
ok("and a developer has no recurring-work profile or vocabulary, so the role rules never see their tasks", R.profileFor("Software Developer") === null && !R.isRoleActivity("Fix the login bug", R.vocabularyFor(R.profileFor("Software Developer"), [])));
ok("tasks of one person never meet another person's", R.detectRecurring([...stuck, ...stuck.map((t) => ({ ...t, id: t.id + "x", userId: "u2" })).slice(0, 2)], S).every((c) => c.userId === "u1"));
ok("rejected and cancelled entries are not counted", R.detectRecurring(stuck.map((t, i) => (i === 0 ? { ...t, approvalStatus: "REJECTED" } : t)), S).length === 0);


console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
