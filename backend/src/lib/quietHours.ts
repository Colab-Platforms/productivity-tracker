// Quiet hours: nobody works at night, so the server's own timers leave the database alone and it can sleep (serverless Postgres bills for awake time).
// QUIET_HOURS="23-7" (start hour - end hour, India time) is the default; "off" switches it off. Only timers look at this: requests are never refused.

const DEFAULT = "23-7";

export function isQuiet(now: Date = new Date(), spec: string = process.env.QUIET_HOURS || DEFAULT): boolean {
  if (spec.trim().toLowerCase() === "off") return false;
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(spec) ?? /^(\d+)-(\d+)$/.exec(DEFAULT)!;
  const from = Number(m[1]) % 24;
  const to = Number(m[2]) % 24;
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(now));
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}
