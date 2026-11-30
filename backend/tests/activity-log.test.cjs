// "My history > Detailed activity": every task run, meeting, Team Huddle and break as its own row, in time order, from the existing records only.
// Real HTTP against the throwaway DB + test backend (5012); records are inserted with exact times so every duration can be checked by hand.
//   TEST_DATABASE_URL=postgresql://postgres:localtest@localhost:54329/dq_test TEST_API=http://localhost:5012/api node tests/activity-log.test.cjs
const { Client } = require("pg");
const bcrypt = require("bcryptjs");
require("./_guard.cjs").assertTestDb(process.env.TEST_DATABASE_URL);
const API = process.env.TEST_API || "http://localhost:5012/api";
const call = async (m, p, t, b) => { const r = await fetch(API + p, { method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + String(JSON.stringify(x)).slice(0, 360))); };
const PW = "Alg@12345678";
(async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect();
  const q = async (s, p) => (await db.query(s, p)).rows;
  const A = (await q(`select id, timezone from platforms where slug='avatar'`))[0];
  const localMin = (() => { const p = new Intl.DateTimeFormat("en-GB", { timeZone: A.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()); return Number(p[0].value) * 60 + Number(p[2].value); })();
  if (localMin < 420) { console.log("skipped: the test day needs the company clock to be past 07:00"); process.exit(0); }
  const hash = await bcrypt.hash(PW, 10);
  const wipe = async () => {
    const ids = `(select id from users where "employeeCode" like 'ALG-%')`;
    await q(`delete from meeting_participation where "userId" in ${ids}`).catch(() => {});
    await q(`delete from meeting_tracking where "meetingId" in (select id from meetings where title like 'ALG %')`).catch(() => {});
    await q(`delete from meetings where title like 'ALG %'`).catch(() => {});
    await q(`delete from daily_tasks where "userId" in ${ids}`).catch(() => {});
    await q(`delete from notifications where "userId" in ${ids}`).catch(() => {});
    await q(`update audit_logs set "actorId"=null where "actorId" in ${ids}`).catch(() => {});
    await q(`delete from login_events where "employeeCode" like 'ALG-%'`).catch(() => {});
    await q(`delete from users where "employeeCode" like 'ALG-%'`).catch((e) => console.log("cleanup:", e.message.slice(0, 80)));
  };
  await wipe();
  const mk = async (code, role) => (await q(`insert into users (id,"platformId",email,"passwordHash","firstName","lastName","employeeCode",role,status,"mustChangePassword","trackerAccessEnabled","onboardingStatus","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,'Alg',$4,$4,$5,'ACTIVE',false,true,'ACTIVE',now(),now()) returning id`, [A.id, code.toLowerCase() + "@alg.test", hash, code, role]))[0].id;
  const emp = await mk("ALG-E", "EMPLOYEE"), other = await mk("ALG-O", "EMPLOYEE");
  const login = async (c) => (await call("POST", "/auth/login", null, { email: c, password: PW })).b.token;
  const tE = await login("ALG-E"), tO = await login("ALG-O");
  const today = (await q(`select (now() at time zone $1)::date::text d`, [A.timezone]))[0].d;
  // minutes before "now" as a SQL expression
  const ago = (m) => `(now() at time zone 'utc') - interval '${m} minutes'`;

  // two people clocked in 380 minutes ago (the other person is only there to prove nothing leaks)
  for (const [id, tok] of [[emp, tE], [other, tO]]) { await call("POST", "/tracker/clock-in", tok, {}); await q(`update work_sessions set "loginAt" = ${ago(380)} where "userId"=$1`, [id]); }
  const sess = (await q(`select id from work_sessions where "userId"=$1`, [emp]))[0].id;
  const sessO = (await q(`select id from work_sessions where "userId"=$1`, [other]))[0].id;
  const brk = (s, type, start, end, reason = null, corrected = null) => q(`insert into tracker_breaks (id,"workSessionId","breakType","startedAt","endedAt","durationSeconds",reason,"correctedDurationSeconds") values (gen_random_uuid(),$1,$2::"BreakType",${ago(start)},${end === null ? "null" : ago(end)},${end === null ? "null" : (start - end) * 60},$3,$4)`, [s, type, reason, corrected]);
  await brk(sess, "LUNCH", 300, 270);                       // 30 min
  await brk(sess, "TEA", 100, 90);                          // 10 min (retired choice, old row)
  await brk(sess, "WASHROOM", 60, 55);                      // 5 min, not a break but listed
  await brk(sess, "PERSONAL", 40, 30, null, 300);           // recorded 10 min, corrected to 5 min
  await brk(sess, "OTHER", 150, 140, "Discussion: sync with Ravi"); // a discussion: listed as a meeting, not a break
  await brk(sessO, "LUNCH", 200, 170);                      // another person's break
  const meet = (s, title, status, start, end) => q(`insert into tracker_meetings (id,"workSessionId","meetingType",title,"attendeeIds","approvalStatus","startedAt","endedAt","durationSeconds") values (gen_random_uuid(),$1,'TEAM',$2,'{}',$3::"MeetingApprovalStatus",${start === null ? "null" : ago(start)},${end === null ? "null" : ago(end)},${end === null ? "null" : (start - end) * 60})`, [s, title, status]);
  await meet(sess, "Client call", "APPROVED", 120, 105);
  await meet(sess, "Never approved", "PENDING", 90, 80);
  await meet(sess, "Rejected one", "REJECTED", 70, 65);
  const huddle = async (title, startsMin, joinMin, leaveMin) => {
    const id = (await q(`insert into meetings (id,"platformId","organizerId",title,"startsAt","endsAt","updatedAt") values (gen_random_uuid(),$1,$2,$3,${ago(startsMin)},${ago(startsMin - 30)},now()) returning id`, [A.id, other, title]))[0].id;
    await q(`insert into meeting_tracking ("meetingId","platformId") values ($1,$2)`, [id, A.id]);
    await q(`insert into meeting_participation (id,"meetingId","platformId","userId","joinedAt","leftAt","durationSeconds","updatedAt") values (gen_random_uuid(),$1,$2,$3,${ago(joinMin)},${leaveMin === null ? "null" : ago(leaveMin)},${leaveMin === null ? "null" : (joinMin - leaveMin) * 60},now())`, [id, A.id, emp]);
  };
  await huddle("ALG Morning huddle", 350, 345, 330);        // joined 5 min after the start, 15 min in it
  await huddle("ALG Late huddle", 35, 30, null);            // joined and never ended: no end time, no invented duration
  // task A: sessions 370-250 and 200-now (open); every other row of the person's tasks must be left alone
  const mkTask = async (title, status, uid = emp) => (await q(`insert into daily_tasks (id,"platformId","userId",date,title,weight,status,"approvalStatus","approvedById","approvedAt","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,'MEDIUM',$5,'APPROVED',$2,now(),now(),now()) returning id`, [A.id, uid, today, title, status]))[0].id;
  const T = await mkTask("Write the report", "IN_PROGRESS");
  const TO = await mkTask("Other person's task", "IN_PROGRESS", other);
  const NS = await mkTask("Never started", "PENDING");
  await q(`delete from task_work_sessions where "taskId" = any($1::uuid[])`, [[T, TO]]);
  await q(`insert into task_work_sessions (id,"taskId","userId","platformId","startedAt","endedAt") values (gen_random_uuid(),$1,$2,$3,${ago(370)},${ago(250)}), (gen_random_uuid(),$1,$2,$3,${ago(200)},null)`, [T, emp, A.id]);
  await q(`insert into task_work_sessions (id,"taskId","userId","platformId","startedAt","endedAt") values (gen_random_uuid(),$1,$2,$3,${ago(300)},null)`, [TO, other, A.id]);

  // tasks with NO timer record: one finished earlier (no session ever), one still open (no session), a To Do (never worked on), a rejected one, and a manager-assigned one
  const mkTaskX = async (title, status, approval = "APPROVED", assignedBy = null, completedMinAgo = null) => (await q(`insert into daily_tasks (id,"platformId","userId",date,title,weight,status,"approvalStatus","approvedById","approvedAt","completedAt","assignedById","createdAt","updatedAt") values (gen_random_uuid(),$1,$2,$3::date,$4,'MEDIUM',$5,$6::"TaskApprovalStatus",$2,now(),${completedMinAgo === null ? "null" : ago(completedMinAgo)},$7,now(),now()) returning id`, [A.id, emp, today, title, status, approval, assignedBy]))[0].id;
  const U1 = await mkTaskX("Finished without a timer", "COMPLETED", "APPROVED", null, 200);
  const U2 = await mkTaskX("Open without a timer", "IN_PROGRESS");
  const U3 = await mkTaskX("Not started To Do", "PENDING");
  const U4 = await mkTaskX("Rejected completed", "COMPLETED", "REJECTED", null, 190);
  const U5 = await mkTaskX("Assigned finished no timer", "COMPLETED", "APPROVED", other, 180);
  await q(`delete from task_work_sessions where "taskId" = any($1::uuid[])`, [[U1, U2, U3, U4, U5]]);
  // the SAME break stored twice (identical rows): must show once
  await q(`insert into tracker_breaks (id,"workSessionId","breakType","startedAt","endedAt","durationSeconds",reason,"correctedDurationSeconds") select gen_random_uuid(),"workSessionId","breakType","startedAt","endedAt","durationSeconds",reason,"correctedDurationSeconds" from tracker_breaks where "workSessionId"=$1 and "breakType"='LUNCH' limit 1`, [sess]);
  // a huddle joined yesterday and only ended today (the person pressed End the next day): real stamps, but not a real participation
  const yh = await q(`insert into meetings (id,"platformId","organizerId",title,"startsAt","endsAt","updatedAt") values (gen_random_uuid(),$1,$2,'ALG Overnight huddle',${ago(25 * 60)},${ago(25 * 60 - 30)},now()) returning id`, [A.id, other]);
  await q(`insert into meeting_tracking ("meetingId","platformId") values ($1,$2)`, [yh[0].id, A.id]);
  await q(`insert into meeting_participation (id,"meetingId","platformId","userId","joinedAt","leftAt","durationSeconds","updatedAt") values (gen_random_uuid(),$1,$2,$3,${ago(25 * 60 - 5)},${ago(5 * 60)},${20 * 3600},now())`, [yh[0].id, A.id, emp]);
  const yesterday = (await q(`select ((now() at time zone $1)::date - 1)::text d`, [A.timezone]))[0].d;

  const counts = async () => (await q(`select (select count(*) from work_sessions where "userId"=$1)::int ws, (select count(*) from tracker_breaks where "workSessionId"=$2)::int br, (select count(*) from task_work_sessions where "userId"=$1)::int tw, (select count(*) from meeting_participation where "userId"=$1)::int mp, (select "productiveSeconds" from work_sessions where "userId"=$1) ps`, [emp, sess]))[0];
  const before = await counts();
  const r = await call("GET", `/tracker/activity-log?from=${today}&to=${today}`, tE);
  ok("the call answers 200 with the person's own rows", r.s === 200 && Array.isArray(r.b.items), r);
  const items = r.b.items || [];
  const of = (k) => items.filter((i) => i.kind === k);
  const mins = (i) => i.seconds === null ? null : Math.round(i.seconds / 60);
  console.log(items.map((i) => `${i.kind} ${i.name} ${i.startedAt?.slice(11, 16)}-${i.endedAt?.slice(11, 16) ?? "…"} ${i.seconds}`).join("\n"));

  console.log("\n## tasks come from the timer, with break time taken out");
  const tasks_all = of("TASK");
  const tasks = tasks_all.filter((t) => t.name === "Write the report");
  ok("only this person's started task is listed (not the other person's, not the never-started one)", tasks.every((t) => t.name === "Write the report") && !items.some((i) => i.name === "Other person's task" || i.name === "Never started"), tasks.map((t) => t.name));
  ok("the task is split where breaks paused it: 6 stretches", tasks.length === 6, tasks.length);
  const segMins = tasks.map(mins);
  ok("stretch lengths are the real ones: 70, 20, 100, 30, 15 and 35 minutes (the corrected 5-minute break lets the task resume 5 minutes in)", JSON.stringify(segMins) === JSON.stringify([70, 20, 100, 30, 15, 35]), segMins);
  ok("the running stretch has no end time and is open", tasks[tasks.length - 1].open === true && tasks[tasks.length - 1].endedAt === null, tasks[tasks.length - 1]);
  const timerSecs = (await call("GET", "/tasks", tE)).b;
  const flat = JSON.stringify(timerSecs);
  const active = Number((/"title":"Write the report".*?"activeSeconds":(\d+)/.exec(flat) || [])[1]);
  const total = tasks.reduce((n, t) => n + (t.seconds || 0), 0);
  ok("the rows add up to the task's own tracked time (excluding paused time)", Math.abs(total - active) <= 6, { total, active });

  console.log("\n## breaks, one row each");
  const breaks = of("BREAK");
  ok("four breaks, each its own row (lunch, tea, washroom, personal)", breaks.length === 4, breaks.map((b) => b.name));
  ok("names are readable", breaks.some((b) => b.name === "Lunch break") && breaks.some((b) => b.name === "Washroom") && breaks.some((b) => b.name === "Tea break") && breaks.some((b) => b.name === "Personal break"), breaks.map((b) => b.name));
  ok("break times are the recorded ones (30, 10, 5 minutes)", mins(breaks.find((b) => b.name === "Lunch break")) === 30 && mins(breaks.find((b) => b.name === "Tea break")) === 10 && mins(breaks.find((b) => b.name === "Washroom")) === 5);
  const personal = breaks.find((b) => b.name === "Personal break");
  ok("an Admin-corrected break shows the corrected time (5 min) with its recorded start and end", mins(personal) === 5 && Math.round((new Date(personal.endedAt) - new Date(personal.startedAt)) / 60000) === 10, personal);

  console.log("\n## meetings and huddles");
  const meetings = of("MEETING");
  ok("an approved live meeting is listed with its start, end and 15 minutes", meetings.some((m) => m.name === "Client call" && mins(m) === 15));
  ok("a pending or rejected meeting never ran, so it is not listed", !items.some((i) => i.name === "Never approved" || i.name === "Rejected one"));
  ok("a discussion is listed as a meeting (it is productive time), not as a break", meetings.some((m) => m.name === "Discussion: sync with Ravi" && mins(m) === 10) && !breaks.some((b) => /Discussion/.test(b.name)));
  const huddles = of("HUDDLE");
  const morning = huddles.find((h) => h.name === "ALG Morning huddle"), lateH = huddles.find((h) => h.name === "ALG Late huddle");
  ok("a huddle row is the person's own join to leave (15 min), with the scheduled start kept", !!morning && mins(morning) === 15 && !!morning.scheduledStart && Math.round((new Date(morning.startedAt) - new Date(morning.scheduledStart)) / 60000) === 5, morning);
  ok("a huddle never ended has no end time and no invented duration", !!lateH && lateH.endedAt === null && lateH.seconds === null && lateH.open === true, lateH);

  console.log("\n## remarks are facts about the row");
  ok("a running task says Still running", tasks[tasks.length - 1].remark === "Still running", tasks[tasks.length - 1].remark);
  ok("a finished task stretch has no remark", tasks.slice(0, -1).every((t) => !t.remark));
  ok("a corrected break says it was corrected and what was recorded", personal.remark === "Time corrected by Admin (recorded 10 min)", personal.remark);
  ok("a discussion is marked as unscheduled", meetings.find((m) => /Discussion/.test(m.name)).remark === "Unscheduled discussion");
  ok("a huddle never ended says no time is counted", /not recorded/.test(lateH.remark || ""), lateH.remark);
  ok("a normal break and an ended huddle have no remark", !breaks.find((b) => b.name === "Lunch break").remark && !morning.remark);

  console.log("\n## tasks with no timer record are still listed by name; nothing else is invented");
  const untimed = tasks_all.filter((t) => t.startedAt === null);
  ok("a finished task with no timer appears once, by name, with no start and no time taken", untimed.filter((t) => t.name === "Finished without a timer").length === 1 && untimed.find((t) => t.name === "Finished without a timer").seconds === null, untimed);
  ok("its end time is when it was marked completed (a recorded stamp) and its remark says it was not timed", (() => { const u = untimed.find((t) => t.name === "Finished without a timer"); return !!u.endedAt && Math.abs(new Date(u.endedAt) - Date.now() + 200 * 60000) < 90000 && /No timer record/.test(u.remark); })(), untimed);
  ok("an open task with no timer is listed with no end and says Not completed", (() => { const u = untimed.find((t) => t.name === "Open without a timer"); return !!u && u.endedAt === null && /Not completed/.test(u.remark); })());
  ok("a manager-assigned task is listed and says so", /Assigned by your manager/.test((untimed.find((t) => t.name === "Assigned finished no timer") || {}).remark || ""));
  ok("a To Do task (never worked on) and a rejected task are NOT listed", !items.some((i) => i.name === "Not started To Do" || i.name === "Rejected completed"));
  ok("a task that HAS timer stretches is never also listed as untimed", !untimed.some((t) => t.name === "Write the report"));
  ok("no Attendance row exists at all, and no row uses the clock-in as its start", !items.some((i) => i.kind === "ATTENDANCE" || /Attendance/.test(i.name)) && !items.some((i) => i.startedAt && Math.abs(new Date(i.startedAt) - (Date.now() - 380 * 60000)) < 5000));
  ok("the same break stored twice shows once", items.filter((i) => i.name === "Lunch break").length === 1);

  console.log("\n## a huddle left open overnight is flagged, not exported with a misleading time");
  const two = (await call("GET", `/tracker/activity-log?from=${yesterday}&to=${today}`, tE)).b.items || [];
  const night = two.find((i) => i.name === "ALG Overnight huddle");
  ok("the overnight huddle is listed on the day it was joined, with its join time", !!night && night.date === yesterday && !!night.startedAt, night);
  ok("it has NO end time and NO time taken", !!night && night.endedAt === null && night.seconds === null, night);
  ok("it is flagged with the real join and leave stamps in the message", !!night && /different day|12 hours/.test(night.check || "") && /Joined .* leave was recorded/.test(night.check || ""), night && night.check);
  ok("a normal huddle in the same answer is not flagged", two.filter((i) => i.name === "ALG Morning huddle").every((i) => !i.check && i.seconds === 900));
  ok("rows across the two days stay in date then time order", two.every((it, i) => i === 0 || two[i - 1].date < it.date || (two[i - 1].date === it.date && two[i - 1].sortAt <= it.sortAt)));
  ok("a day with no meeting and no huddle has no such rows (yesterday has only the flagged huddle)", two.filter((i) => i.date === yesterday).every((i) => i.name === "ALG Overnight huddle"), two.filter((i) => i.date === yesterday).map((i) => i.name));

  console.log("\n## order, rows and totals");
  ok("rows are in chronological order (by actual start)", items.every((it, i) => i === 0 || items[i - 1].sortAt <= it.sortAt), items.map((i) => i.sortAt));
  ok("every row carries its day (company time) for the screen to show the date once", items.every((i) => i.date === today));
  ok("nothing was merged: 6 timed task stretches + 4 untimed task rows + 4 breaks + 2 meetings + 1 huddle = 17 today", items.length === 17, items.length);
  const after = await counts();
  ok("reading wrote nothing and did not touch productive time", JSON.stringify(before) === JSON.stringify(after), { before, after });
  ok("another person sees none of it (only their own task and break)", await (async () => { const o = (await call("GET", `/tracker/activity-log?from=${today}&to=${today}`, tO)).b.items || []; return o.length > 0 && o.every((i) => ["Other person's task", "Lunch break"].includes(i.name)); })());

  console.log("\n## input rules");
  ok("no sign-in is refused", (await call("GET", `/tracker/activity-log?from=${today}&to=${today}`)).s === 401);
  ok("a bad date is refused", (await call("GET", `/tracker/activity-log?from=nope&to=${today}`, tE)).s === 400);
  ok("end before start is refused", (await call("GET", `/tracker/activity-log?from=${today}&to=2020-01-01`, tE)).s === 400);
  ok("more than 93 days is refused", (await call("GET", `/tracker/activity-log?from=2026-01-01&to=2026-11-30`, tE)).s === 400);
  ok("a day with nothing recorded gives an empty list, not an error", await (async () => { const x = await call("GET", `/tracker/activity-log?from=2020-03-03&to=2020-03-03`, tE); return x.s === 200 && x.b.items.length === 0; })());
  ok("the stored task statuses are unchanged by reading", (await q(`select status from daily_tasks where id=$1`, [T]))[0].status === "IN_PROGRESS" && (await q(`select status from daily_tasks where id=$1`, [NS]))[0].status === "PENDING");
  await wipe();
  console.log(`\n${pass} passed, ${fail} failed`);
  await db.end();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
