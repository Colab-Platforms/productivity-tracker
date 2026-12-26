// Quiet hours rule (no database): when the server's timers leave the database alone.
//   npx tsx tests/quiet-hours.test.mts
import { isQuiet } from "../src/lib/quietHours.js";
import { breakGeneration, breakMayBeOpen, markBreakOpen, markNoBreaks } from "../src/modules/tracker/breakFlag.js";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; if (!c) console.log("FAIL", n); };
const ist = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 19, h, m) - 330 * 60_000);

ok("22:59 is working time", !isQuiet(ist(22, 59), "23-7"));
ok("23:00 is quiet", isQuiet(ist(23), "23-7"));
ok("midnight is quiet", isQuiet(ist(0), "23-7"));
ok("06:59 is quiet", isQuiet(ist(6, 59), "23-7"));
ok("07:00 is working time", !isQuiet(ist(7), "23-7"));
ok("off switches it off", !isQuiet(ist(2), "off"));
ok("a window inside one day", isQuiet(ist(13), "12-14") && !isQuiet(ist(14), "12-14"));
ok("a bad value falls back to the default", isQuiet(ist(2), "nonsense") && !isQuiet(ist(12), "nonsense"));

ok("unknown after a restart: look", breakMayBeOpen());
markNoBreaks(breakGeneration());
ok("nobody on a break: skip", !breakMayBeOpen());
markBreakOpen();
ok("a break started: look again", breakMayBeOpen());
const seen = breakGeneration();
markBreakOpen();
markNoBreaks(seen);
ok("a break started during the check is not lost", breakMayBeOpen());

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
