// The Overall Performance Score with a manager's own self-managed tasks (nobody can rate them). The 60/40 formula is unchanged wherever a rating can exist.
import { weightedPerformance, type WTask } from "../src/modules/tasks/tasks.weighted.js";
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const T = (id: string, o: Partial<WTask> = {}): WTask => ({ id, rating: null, status: "COMPLETED", approvalStatus: "APPROVED", ...o });

// only self-managed work, some done
const onlySelf = weightedPerformance([T("a", { selfManaged: true }), T("b", { selfManaged: true }), T("c", { selfManaged: true, status: "IN_PROGRESS" })]);
ok(onlySelf.status === "FINAL" && onlySelf.percent === 66.67, "completion alone: 2 of 3 = 66.67 Final, not Awaiting evaluation: " + JSON.stringify([onlySelf.status, onlySelf.percent]));
ok(onlySelf.ratingNotApplicable === true && onlySelf.awaitingRating === 0 && onlySelf.selfManagedTasks === 3 && onlySelf.ratingPercent === null, "rating not applicable, nothing awaiting, 3 self-managed");
ok(onlySelf.completionContribution === 66.67, "the contribution is the whole score");

// the same tasks WITHOUT the flag keep the old behaviour (awaiting evaluation): the rule only applies to self-managed work
const plain = weightedPerformance([T("a"), T("b"), T("c", { status: "IN_PROGRESS" })]);
ok(plain.status === "AWAITING_EVALUATION" && plain.percent === null && plain.awaitingRating === 2 && plain.ratingNotApplicable === false, "ordinary unrated tasks still await evaluation");

// mixed: ordinary rated + unrated + self-managed: the 60/40 formula applies over the tasks a manager can rate
const mixed = weightedPerformance([T("r1", { rating: 5 }), T("r2", { rating: 3 }), T("u"), T("s1", { selfManaged: true }), T("s2", { selfManaged: true, status: "IN_PROGRESS" })]);
ok(mixed.tasks === 5 && mixed.completed === 4, "all five are eligible, four completed");
ok(mixed.ratedTasks === 2 && mixed.awaitingRating === 1 && mixed.ratingNotApplicable === false, "only the ordinary unrated task is awaiting; the self-managed one is not");
ok(mixed.status === "PROVISIONAL" && mixed.percent === 80 * 0.6 + 80 * 0.4, "completion 80% x 0.6 + rating 80% x 0.4 = 80: " + mixed.percent);

// nothing completed, no tasks: unchanged
ok(weightedPerformance([T("x", { selfManaged: true, status: "IN_PROGRESS" })]).percent === 0 && weightedPerformance([]).status === "NO_TASKS", "nothing completed = 0 Final, no tasks = N/A");
// a rated ordinary task alongside self-managed done work
const some = weightedPerformance([T("r", { rating: 4 }), T("s", { selfManaged: true })]);
ok(some.status === "FINAL" && some.percent === 100 * 0.6 + 80 * 0.4 && some.ratedTasks === 1, "one rated 4 stars + one self task, both completed: 60 + 32 = 92: " + some.percent);
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
