// KPI rules, no database. Run: npx tsx tests/kpi-logic.test.mts
import * as L from "../src/modules/kpi/kpi.logic.js";
import { detect } from "../src/modules/tasks/repetition.logic.js";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => { cond ? pass++ : fail++; console.log((cond ? "PASS " : "FAIL ") + name + (!cond && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 300) : "")); };
const throws = (fn: () => unknown, code: string) => { try { fn(); return false; } catch (e) { return e instanceof Error && e.message === code; } };

// --- fields
ok("frequency words are read", L.parseFrequency("daily") === "DAILY" && L.parseFrequency("As scheduled") === "AS_SCHEDULED" && L.parseFrequency("as-scheduled") === "AS_SCHEDULED");
ok("a bad frequency is refused", throws(() => L.parseFrequency("hourly"), "BAD_FREQUENCY"));
ok("a KPI name needs 3 characters and has a limit", throws(() => L.cleanName("ab"), "KPI_NAME_REQUIRED") && throws(() => L.cleanName("x".repeat(81)), "KPI_NAME_TOO_LONG") && L.cleanName("  Content   Research ") === "Content Research");
ok("deliverables are a whole number or blank, never negative", L.parseDeliverables("") === null && L.parseDeliverables(4) === 4 && L.parseDeliverables("0") === 0 && throws(() => L.parseDeliverables(-1), "BAD_DELIVERABLES") && throws(() => L.parseDeliverables(1.5), "BAD_DELIVERABLES"));
ok("a brand is trimmed and limited", L.cleanBrand("  Acme   Foods ") === "Acme Foods" && L.cleanBrand("") === null && throws(() => L.cleanBrand("x".repeat(121)), "BRAND_TOO_LONG"));

// --- links
ok("two spellings of one link are the same address", L.normalizeLink("https://www.Instagram.com/p/ABC/?utm_source=x#top") === L.normalizeLink("http://instagram.com/p/ABC"));
ok("different posts are different addresses", L.normalizeLink("https://instagram.com/p/AAA") !== L.normalizeLink("https://instagram.com/p/BBB"));
ok("a link that is not http(s) is refused", throws(() => L.normalizeLink("javascript:alert(1)"), "BAD_LINK") && throws(() => L.normalizeLink("ftp://a.com/x"), "BAD_LINK") && throws(() => L.normalizeLink("https://localhost/x"), "BAD_LINK"));
ok("links: duplicates inside one task collapse, a blank list is empty, more than 10 refused",
  L.parseLinks("https://a.com/x\nhttps://www.a.com/x/").length === 1 && L.parseLinks("").length === 0 &&
  throws(() => L.parseLinks(Array.from({ length: 11 }, (_, i) => `https://a.com/${i}`)), "TOO_MANY_LINKS"));

// --- the detector
const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}`;
const base = { userId: "u1", teamId: "t1", approvalStatus: "APPROVED", status: "IN_PROGRESS" };
const mk = (id: string, date: string, title: string, o: Partial<L.KpiTaskLite> = {}): L.KpiTaskLite =>
  ({ ...base, id, date, title, description: null, kpiId: "k1", brand: "Acme", linkKeys: [], fileHashes: [], ...o });

// Devashree's week: the same kind of work every day, different deliverables
const week = [1, 2, 3, 4, 5].map((n) => mk("a" + n, day(n), "Content research for the weekly calendar", { description: "Researched trending topics and competitor posts", status: "IN_PROGRESS" }));
ok("the OLD wording detector would have flagged that week (that was the complaint)", detect(week.map(({ kpiId, brand, linkKeys, fileHashes, ...t }) => t), { enabled: true, minCount: 3, windowDays: 7, similarityPct: 60 }).length > 0);
ok("KPI-linked recurring work with similar wording on different days is NOT a candidate", L.evidenceCandidates(week).length === 0);
ok("similar work for different brands the same day is NOT a candidate", L.evidenceCandidates([mk("b1", day(2), "Reel creation", { brand: "Acme" }), mk("b2", day(2), "Reel creation", { brand: "Zenith" })]).length === 0);
ok("a different published link each day is NOT a candidate", L.evidenceCandidates([mk("c1", day(1), "Story posting", { linkKeys: ["ig.com/p/1"] }), mk("c2", day(2), "Story posting", { linkKeys: ["ig.com/p/2"] })]).length === 0);

const sameLink = L.evidenceCandidates([mk("d1", day(1), "Social media posting", { linkKeys: ["ig.com/p/1"] }), mk("d2", day(3), "Social media posting", { linkKeys: ["ig.com/p/1", "ig.com/p/9"] })]);
ok("the same published link used as proof for two tasks IS a candidate", sameLink.length === 1 && sameLink[0].kind === "LINK" && sameLink[0].taskIds.length === 2 && /published link/.test(sameLink[0].reason), sameLink);
const sameFile = L.evidenceCandidates([mk("e1", day(1), "Static post", { fileHashes: ["abc"] }), mk("e2", day(4), "Carousel", { fileHashes: ["abc"] }), mk("e3", day(4), "Other", { fileHashes: ["zzz"] })]);
ok("the same attached file reused IS a candidate (only the tasks that share it)", sameFile.length === 1 && sameFile[0].kind === "FILE" && sameFile[0].taskIds.sort().join() === "e1,e2", sameFile);
const twice = L.evidenceCandidates([mk("f1", day(2), "Caption and hashtags", { description: "Prepared captions for the Acme launch" }), mk("f2", day(2), "Caption and hashtags", { description: "Prepared captions for the Acme launch" })]);
ok("the same KPI, brand, day, title and details entered twice IS a candidate", twice.length === 1 && twice[0].kind === "SAME_DAY", twice);
ok("same title the same day but different details is NOT a candidate", L.evidenceCandidates([mk("g1", day(2), "Caption and hashtags", { description: "Prepared captions for the Acme launch" }), mk("g2", day(2), "Caption and hashtags", { description: "Wrote hashtags for the monsoon sale offer" })]).length === 0);
ok("evidence of two DIFFERENT people never meets", L.evidenceCandidates([mk("h1", day(1), "Post", { linkKeys: ["x"] }), mk("h2", day(2), "Post", { linkKeys: ["x"], userId: "u2" })]).length === 0);
ok("a rejected or cancelled task is not evidence", L.evidenceCandidates([mk("i1", day(1), "Post", { linkKeys: ["x"] }), mk("i2", day(2), "Post", { linkKeys: ["x"], approvalStatus: "REJECTED" })]).length === 0);
ok("a pattern key is stable for the same evidence", sameLink[0].patternKey === L.evidenceCandidates([mk("d1", day(1), "x", { linkKeys: ["ig.com/p/1"] }), mk("d2", day(3), "y", { linkKeys: ["ig.com/p/1"] })])[0].patternKey);

// UNLINKED work is still judged by the old detector (nobody is exempted)
const plain = [1, 2, 3].map((n) => ({ id: "p" + n, userId: "u1", teamId: "t1", date: day(n), title: "Fix the login bug", description: null, status: "IN_PROGRESS", approvalStatus: "APPROVED" }));
ok("tasks that are not KPI-linked are still detected as before", detect(plain, { enabled: true, minCount: 3, windowDays: 7, similarityPct: 60 }).length === 1);

// --- the numbers
const rows: L.ActivityLite[] = [
  { date: day(1), status: "COMPLETED", partial: false, deliverables: 3, rating: 5, activeSeconds: 3600 },
  { date: day(2), status: "COMPLETED", partial: true, deliverables: 1, rating: 3, activeSeconds: 1800 },
  { date: day(3), status: "IN_PROGRESS", partial: false, deliverables: null, rating: null, activeSeconds: 600 },
  { date: day(4), status: "COMPLETED", partial: false, deliverables: 0, rating: 4, activeSeconds: 0 },
];
const c = L.countActivities(rows);
ok("completed, partial and open are separate and add up", c.completed === 2 && c.partial === 1 && c.open === 1 && c.completed + c.partial + c.open === c.activities, c);
ok("deliverables add only what was reported; zero counts as reported", c.deliverables === 4 && c.deliverablesReported === 3);
ok("the average rating uses rated tasks only (unrated is never 0)", c.ratedCount === 3 && c.averageRating === 4, c);
ok("time is the sum of tracked seconds", c.activeSeconds === 6000);
ok("nothing recorded gives zero counts and a blank rating", L.countActivities([]).activities === 0 && L.countActivities([]).averageRating === null);

// As Scheduled: pending only for scheduled dates up to today without a completed or partial task
const sched: L.ScheduleLite[] = [
  { scheduledFor: day(1), done: true, partial: false }, { scheduledFor: day(2), done: false, partial: true },
  { scheduledFor: day(3), done: false, partial: false }, { scheduledFor: day(9), done: false, partial: false },
];
ok("only a scheduled, due and unfulfilled date is pending (future dates are not)", L.pendingScheduled(sched, day(5)).join() === day(3), L.pendingScheduled(sched, day(5)));
ok("no schedule means nothing can be pending", L.pendingScheduled([], day(5)).length === 0);

ok("week key is the Monday and month key the month", L.weekKey("2026-12-03") === "2026-11-30" && L.weekKey("2026-12-06") === "2026-11-30" && L.weekKey("2026-12-07") === "2026-12-07" && L.monthKey("2026-12-03") === "2026-12");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
