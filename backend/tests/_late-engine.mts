// Helper for late-clockin-half-day.test.cjs: prints the attendance ENGINE's day (the one payroll reads) for the given people and day. Throwaway database only.
if (!(process.env.DATABASE_URL ?? "").includes("54329")) throw new Error("refusing: not the throwaway database");
const { getMonthAttendanceBulk } = await import("../src/modules/attendance/attendance.service.js");
const [day, ...ids] = process.argv.slice(2);
const res = await getMonthAttendanceBulk(ids, Number(day.slice(0, 4)), Number(day.slice(5, 7)));
console.log("RESULT " + JSON.stringify(res.map((r) => ({ userId: r.userId, day: r.days.find((d) => d.date === day) }))));
process.exit(0);
