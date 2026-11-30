// Work efficiency "so far": the SAME points counted only over the standards that have evidence. The final percentage stays blank when evidence is missing.
import { efficiencyIndex, type EfficiencyTask } from "../src/modules/tasks/efficiency.logic.js";
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const cutoff = Date.parse("2026-11-30T18:29:59Z"), cutoffDay = "2026-11-30";
const T = (id: string, o: Partial<EfficiencyTask> = {}): EfficiencyTask => ({ id, title: id, date: "2026-11-10", status: "COMPLETED", outcome: null, completedAt: Date.parse("2026-11-10T10:00:00Z"), blocked: false, blockedNote: null, rating: 4, qualityReverts: 0, requirementReverts: 0, unclassifiedReverts: 0, partialPercent: null, actualSeconds: null, expectedSeconds: null, ...o });

// a shape like the real case: nearly everything completed, ratings below 5, some absence, NO confirmed time on any task
const tasks = [...Array.from({ length: 20 }, (_, i) => T("c" + i, { rating: i % 5 === 0 ? 3 : 5 })), T("late", { status: "IN_PROGRESS", completedAt: null, rating: null })];
const e = efficiencyIndex({ tasks, deletions: [], attendance: { scheduledDays: 23, creditDays: 19 }, cutoff, cutoffDay });
ok(e.percent === null && e.status === "INCOMPLETE_EVIDENCE", "the FINAL stays blank while a standard has no evidence");
ok(e.soFar !== null, "a so-far figure exists");
const sc = e.components.filter((c) => c.state === "SCORED");
const expected = Math.round((sc.reduce((n, c) => n + (c.earned ?? 0), 0) / sc.reduce((n, c) => n + c.weight, 0)) * 10000) / 100;
ok(e.soFar!.percent === expected, "so far = points earned / weights of the scored standards x 100 (" + e.soFar!.percent + " vs " + expected + ")");
ok(e.soFar!.outOf === sc.reduce((n, c) => n + c.weight, 0) && e.soFar!.outOf === 75 - 0 || e.soFar!.outOf < 100, "the out-of points exclude the missing standard");
ok(e.soFar!.leftOut.length === 1 && /completion time/i.test(e.soFar!.leftOut[0]), "the left-out standard is named: " + e.soFar!.leftOut.join());
ok(e.soFar!.percent < 100 && e.soFar!.percent < 95, "ratings below 5, an unfinished task and absence all pull it below 95: " + e.soFar!.percent);
const att = e.components.find((c) => c.key === "attendance")!;
ok(att.percent === 82.61 && att.numerator === 19 && att.denominator === 23, "attendance = 19 credited of 23 scheduled days = 82.61%");

// with evidence for everything the final exists and so-far equals it
const full = efficiencyIndex({ tasks: Array.from({ length: 6 }, (_, i) => T("f" + i, { actualSeconds: 3600, expectedSeconds: 3600 })), deletions: [], attendance: { scheduledDays: 20, creditDays: 20 }, cutoff, cutoffDay });
ok(full.percent !== null && full.soFar !== null && full.soFar.percent === full.percent && full.soFar.leftOut.length === 0, "when the final exists, so-far equals it and nothing is left out");
// nothing to judge
const none = efficiencyIndex({ tasks: [], deletions: [], attendance: { scheduledDays: 20, creditDays: 20 }, cutoff, cutoffDay });
ok(none.soFar === null && none.percent === null, "no eligible tasks: no figure at all");
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
