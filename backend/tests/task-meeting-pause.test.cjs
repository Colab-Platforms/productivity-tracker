// Task clocks pause when the owner joins a Team Huddle and start again by themselves when the meeting ends for the person.
// Throwaway database + a test backend running the new code only:
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5013/api node tests/task-meeting-pause.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API ?? "http://localhost:5013/api";
const call = async (m, p, t, b) => {
  const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined });
  const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = txt; }
  return { s: r.status, b: j };
};
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 300))); };
const PW = "Pau@12345678", sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const AV = (await q(`select id from platforms where slug='avatar'`))[0].id;
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'PAU-%')`;
    await q(`delete from meetings where "organizerId" in ${ids}`);
    await q(`delete from daily_tasks where "userId" in ${ids}`);
    await q(`delete from work_sessions where "userId" in ${ids}`);
    await q(`delete from notifications where "userId" in ${ids}`);
    await q(`delete from users where "employeeCode" like 'PAU-%'`);
  };
  await wipe();
  const mk = async (code, role, boss = null) => {
    await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","reportsToId","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,$4,'Pau',$5,$6,'ACTIVE',false,true,'ACTIVE',$7,now(),now())`, [AV, code.toLowerCase() + "@pau.test", hash, code.replace("PAU-", "T"), code, role, boss]);
    const id = (await q(`select id from users where "employeeCode"=$1`, [code]))[0].id;
    return { id, tok: (await call("POST", "/auth/login", null, { email: code, password: PW })).b.token };
  };
  const M = await mk("PAU-M", "MANAGER"), A = await mk("PAU-A", "EMPLOYEE", M.id), B = await mk("PAU-B", "EMPLOYEE", M.id), C = await mk("PAU-C", "EMPLOYEE", M.id);
  const today = (await call("GET", "/tracker/timesheet", M.tok)).b.today;
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  for (const u of [A, B, C]) await q(`insert into work_sessions (id,"platformId","userId",date,"loginAt","logoutAt",status,"productiveSeconds","breakSeconds","meetingSeconds","wasLateLogin","lateByMinutes","autoClosed","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,null,'ACTIVE',0,0,0,false,0,false,now(),now())`, [AV, u.id, today, ago(180)]);
  const task = async (u, title, status) => (await q(`insert into daily_tasks (id,"platformId","userId",date,title,status,"approvalStatus","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,$5::"TaskStatus",'APPROVED',now(),now()) returning id`, [AV, u.id, today, title, status]))[0].id;
  const T1 = await task(A, "Running one", "IN_PROGRESS"), T2 = await task(A, "Running two", "IN_PROGRESS"), T3 = await task(A, "To do", "PENDING"), T4 = await task(A, "Done", "COMPLETED"), T5 = await task(A, "Blocked", "IN_PROGRESS");
  await q(`insert into task_entry_details (id,"platformId","taskId",blocked,"blockedNote","updatedAt") values (gen_random_uuid(),$1,$2,true,$3,now())`, [AV, T5, "waiting"]);
  const TB = await task(B, "B running", "IN_PROGRESS"), TC = await task(C, "C running", "IN_PROGRESS");
  // the running tasks have been running for 40 minutes
  await q(`update task_work_sessions set "startedAt" = (now() at time zone 'utc') - interval '40 minutes' where "endedAt" is null`);
  await q(`update task_work_sessions set "startedAt" = (now() at time zone 'utc') - interval '40 minutes', "endedAt" = (now() at time zone 'utc') - interval '35 minutes' where "taskId" = $1`, [T5]).catch(() => {});
  const sessions = (id) => q(`select "startedAt","endedAt","endReason" from task_work_sessions where "taskId"=$1 order by "startedAt"`, [id]);
  const openCount = async (u) => (await q(`select count(*)::int n from task_work_sessions where "userId"=$1 and "endedAt" is null`, [u.id]))[0].n;
  const timerOf = async (u, id) => { const r = await call("GET", "/tasks", u.tok); const list = [...(r.b.tasks || []), ...(r.b.inProgress || [])]; return list.find((t) => t.id === id)?.timer; };
  const before = { T1: await sessions(T1), T3: await sessions(T3), T4: await sessions(T4), T5: await sessions(T5) };

  console.log("\n## 1. a huddle starts and A joins while two tasks are running");
  const mid = (await call("POST", "/meetings", M.tok, { title: "Stand-up", date: today, startTime: "23:00", endTime: "23:30", attendeeIds: [A.id, B.id, C.id] })).b.id;
  await q(`update meetings set "startsAt" = now() - interval '10 minutes', "endsAt" = now() + interval '50 minutes' where id=$1`, [mid]);
  ok("before joining: two running tasks, the To do / Done / Blocked ones have no open session", (await openCount(A)) === 2);
  const acc = await call("POST", `/meetings/${mid}/respond`, A.tok, { response: "ACCEPTED" });
  ok("accepting the live huddle joins it", acc.s === 200 && acc.b.joinedAt, acc);
  const joined = (await q(`select "joinedAt" from meeting_participation where "meetingId"=$1 and "userId"=$2`, [mid, A.id]))[0].joinedAt;
  const s1 = await sessions(T1), s2 = await sessions(T2);
  ok("both running tasks were paused at the join time, with the reason HUDDLE", [s1, s2].every((s) => s.length === 1 && s[0].endReason === "HUDDLE" && Math.abs(new Date(s[0].endedAt + "Z").getTime() - new Date(joined + "Z").getTime()) < 1500), { s1, s2, joined });
  ok("no open session is left for A", (await openCount(A)) === 0);
  ok("the To do, Done and Blocked tasks were not touched (same sessions as before)", JSON.stringify(await sessions(T3)) === JSON.stringify(before.T3) && JSON.stringify(await sessions(T4)) === JSON.stringify(before.T4) && JSON.stringify(await sessions(T5)) === JSON.stringify(before.T5));
  ok("a colleague's running task (C) was not touched, nor B's", (await openCount(C)) === 1 && (await openCount(B)) === 1);
  const t1 = await timerOf(A, T1);
  ok("the timer says Paused for the Team Huddle, not running, with the time kept (about 40 min)", t1 && t1.running === false && t1.pausedReason === "HUDDLE" && t1.pausedSince && t1.activeSeconds > 2300 && t1.activeSeconds < 2600, t1);
  ok("the Blocked and To do tasks are NOT shown as paused for a meeting", (await timerOf(A, T5))?.pausedReason !== "HUDDLE" && (await timerOf(A, T3))?.pausedReason !== "HUDDLE");

  console.log("\n## 2. repeats and a second meeting change nothing");
  const again = await call("POST", `/meetings/${mid}/respond`, A.tok, { response: "ACCEPTED" });
  ok("joining twice is refused", again.s >= 400, again);
  const mid2 = (await call("POST", "/meetings", M.tok, { title: "Second huddle", date: today, startTime: "23:00", endTime: "23:30", attendeeIds: [A.id] })).b.id;
  await q(`update meetings set "startsAt" = now() - interval '5 minutes', "endsAt" = now() + interval '40 minutes' where id=$1`, [mid2]);
  const second = await call("POST", `/meetings/${mid2}/respond`, A.tok, { response: "ACCEPTED" });
  ok("joining a second huddle while in the first is accepted and adds no pause rows", second.s === 200 && (await sessions(T1)).length === 1 && (await sessions(T2)).length === 1 && (await openCount(A)) === 0, second);

  console.log("\n## 3. the tasks start again by themselves when the meeting ends for the person, and not before");
  const early = await call("POST", `/tasks/${T1}/resume`, A.tok, {});
  ok("resuming by hand while still inside a huddle is refused", early.s === 409, early);
  ok("nothing was started by the refused attempt", (await openCount(A)) === 0);
  await call("POST", `/meetings/${mid}/leave`, A.tok, {});
  await sleep(300);
  ok("leaving ONE huddle while still in the other does not restart anything", (await openCount(A)) === 0);
  await call("POST", `/meetings/${mid2}/leave`, A.tok, {});
  await sleep(400);
  ok("after leaving BOTH huddles both tasks run again by themselves (one open session each)", (await openCount(A)) === 2, await openCount(A));
  ok("both participations were recorded with a duration", (await q(`select count(*)::int n from meeting_participation where "userId"=$1 and "leftAt" is not null and "durationSeconds" is not null`, [A.id]))[0].n === 2);
  const s1b = await sessions(T1);
  ok("exactly ONE new open session per task; the earlier session is kept (time not reset)", s1b.length === 2 && s1b[0].endReason === "HUDDLE" && s1b[1].endedAt === null && (await sessions(T2)).length === 2, s1b);
  const t1c = await timerOf(A, T1);
  ok("task one runs again, its earlier 40 minutes are still counted and the meeting time is not added", t1c.running === true && t1c.pausedReason === null && t1c.activeSeconds > 2300 && t1c.activeSeconds < 2700, t1c);
  const r1b = await call("POST", `/tasks/${T1}/resume`, A.tok, {});
  ok("pressing Resume now does not make a second session", r1b.s === 200 && r1b.b.alreadyRunning === true && (await sessions(T1)).length === 2);
  ok("the To do, Done and Blocked tasks were never started by the meeting ending", JSON.stringify(await sessions(T3)) === JSON.stringify(before.T3) && JSON.stringify(await sessions(T4)) === JSON.stringify(before.T4) && JSON.stringify(await sessions(T5)) === JSON.stringify(before.T5));
  ok("resuming a To do task is refused", (await call("POST", `/tasks/${T3}/resume`, A.tok, {})).s === 409);
  ok("resuming a Blocked task is refused", (await call("POST", `/tasks/${T5}/resume`, A.tok, {})).s === 409);
  ok("resuming someone else's task answers not found", (await call("POST", `/tasks/${TB}/resume`, A.tok, {})).s === 404);

  console.log("\n## 4. the manager ends the huddle for everyone");
  const mid3 = (await call("POST", "/meetings", M.tok, { title: "Third huddle", date: today, startTime: "23:00", endTime: "23:30", attendeeIds: [B.id, C.id] })).b.id;
  await q(`update meetings set "startsAt" = now() - interval '5 minutes', "endsAt" = now() + interval '40 minutes' where id=$1`, [mid3]);
  await call("POST", `/meetings/${mid3}/respond`, B.tok, { response: "ACCEPTED" });
  ok("B's running task paused when B joined", (await sessions(TB))[0].endReason === "HUDDLE" && (await openCount(B)) === 0);
  ok("C (invited, never joined) still has the task running", (await openCount(C)) === 1);
  const end = await call("POST", `/meetings/${mid3}/end`, M.tok, {});
  ok("the manager ends it for everyone", end.s === 200, end);
  ok("B's participation was closed by the manager", (await q(`select "endedBy" from meeting_participation where "meetingId"=$1 and "userId"=$2`, [mid3, B.id]))[0].endedBy === "MANAGER");
  ok("B's task runs again after the manager ended the huddle (new session, earlier one kept)", (await openCount(B)) === 1 && (await sessions(TB)).length === 2 && (await timerOf(B, TB))?.running === true);
  ok("C (never joined) was not changed: still one open session", (await openCount(C)) === 1 && (await sessions(TC)).length === 1);

  console.log("\n## 5. My History and the numbers stay separate");
  const log = await call("GET", `/tracker/activity-log?from=${today}&to=${today}`, A.tok);
  const rows = log.b.items || [];
  const ms = (x) => new Date(x).getTime();
  const huddles = rows.filter((r) => r.kind === "HUDDLE" && r.startedAt && r.endedAt), taskRows = rows.filter((r) => r.kind === "TASK" && r.startedAt && r.endedAt);
  ok("the log lists both huddles and the paused task stretches as separate rows", huddles.length === 2 && taskRows.length >= 2, { huddles: huddles.length, taskRows: taskRows.length, kinds: rows.map((r) => r.kind) });
  const overlap = taskRows.some((t) => huddles.some((h) => ms(t.startedAt) < ms(h.endedAt) && ms(t.endedAt) > ms(h.startedAt)));
  ok("no task stretch overlaps a huddle row (meeting time is not task time)", !overlap);
  const clean = await call("GET", "/tasks", A.tok);
  ok("completing a task that a meeting paused works and it simply stays closed", (await q(`update daily_tasks set status='COMPLETED' where id=$1 returning id`, [T2])).length === 1 && (await openCount(A)) === 1);

  await wipe(); await db.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
