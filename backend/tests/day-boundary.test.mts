import { platformToday, localDayOf } from "../src/lib/dates.js";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : (fail++, console.log("FAIL", n)); };
const RealDate = Date;
function at(iso: string) {
  // @ts-ignore
  globalThis.Date = class extends RealDate { constructor(...a: any[]) { if (a.length === 0) super(iso); else super(...(a as [any])); } static now() { return new RealDate(iso).getTime(); } };
}
const day = (iso: string, tz = "Asia/Kolkata") => { at(iso); try { return platformToday(tz).toISOString().slice(0, 10); } finally { globalThis.Date = RealDate; } };
// IST = UTC+5:30. Midnight IST = 18:30Z.
ok("23:59 IST Dec 21 is Dec 21", day("2026-12-21T18:29:59Z") === "2026-12-21");
ok("00:00 IST Dec 22 is Dec 22", day("2026-12-21T18:30:00Z") === "2026-12-22");
ok("00:01 IST Dec 22 is Dec 22", day("2026-12-21T18:31:00Z") === "2026-12-22");
ok("04:31 IST (UTC still Dec 21) is Dec 22", day("2026-12-21T23:01:49Z") === "2026-12-22");
ok("10:00 IST Dec 22 is Dec 22", day("2026-12-22T04:30:00Z") === "2026-12-22");
ok("23:59 IST Dec 22 is Dec 22", day("2026-12-22T18:29:59Z") === "2026-12-22");
ok("localDayOf matches", localDayOf(new Date("2026-12-21T19:00:00Z"), "Asia/Kolkata") === "2026-12-22");
ok("overnight: login 22:00 IST Dec 21 stays Dec 21", localDayOf(new Date("2026-12-21T16:30:00Z"), "Asia/Kolkata") === "2026-12-21");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
