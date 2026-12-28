// The sender address: quotes removed, bad values refused before Resend sees them, per-mail company name on the verified domain.
// Run: DATABASE_URL=dummy npx tsx tests/mailer-from.test.mts
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, x?: unknown) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(x))); };

async function load(from: string | undefined) {
  process.env.RESEND_API_KEY = "re_test";
  for (const k of ["BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"]) process.env[k] = "";
  if (from === undefined) delete process.env.SMTP_FROM; else process.env.SMTP_FROM = from;
  return import("../src/lib/mailer.js?x=" + Math.random());
}
const sent: { from?: string; reply_to?: string }[] = [];
(globalThis as { fetch: unknown }).fetch = async (_u: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => "" }; };

const good = await load("Colab Hiring <hr@verified-hrmsdomain.in>");
ok("a good sender is valid and Resend is on", good.fromValid && good.mailMode === "resend" && good.mailDomain() === "verified-hrmsdomain.in");
await good.sendMail({ to: "a@b.co", subject: "s", html: "<p>x</p>" });
ok("default From is sent as configured", sent.at(-1)?.from === "Colab Hiring <hr@verified-hrmsdomain.in>", sent.at(-1));
await good.sendMail({ to: "a@b.co", subject: "s", html: "<p>x</p>", fromName: "Colab Platforms Limited", fromLocal: "colab-platforms-limited", replyTo: "rec@x.in" });
ok("company name and local part go out on the same verified domain", sent.at(-1)?.from === "Colab Platforms Limited <colab-platforms-limited@verified-hrmsdomain.in>" && sent.at(-1)?.reply_to === "rec@x.in", sent.at(-1));
await good.sendMail({ to: "a@b.co", subject: "s", html: "x", fromName: 'Evil" <x@evil.com>', fromLocal: "bad local@evil.com" });
ok("a name cannot smuggle another address, a bad local part falls back to the default", sent.at(-1)?.from === "Evil x@evil.com <hr@verified-hrmsdomain.in>" && !/evil\.com>/.test(sent.at(-1)?.from ?? ""), sent.at(-1));

const quoted = await load('"Avatar HRMS <hr@verified-hrmsdomain.in>"');
ok("quotes around the whole value (typed on the host) are removed", quoted.fromValid && quoted.mailDomain() === "verified-hrmsdomain.in");
const bare = await load("hr@verified-hrmsdomain.in");
ok("a bare address works", bare.fromValid && bare.mailDomain() === "verified-hrmsdomain.in");
for (const bad of ["verified-hrmsdomain.in", "Colab Hiring <verified-hrmsdomain.in>", "Colab Hiring hr@verified-hrmsdomain.in>", "hr@", "<>", "Hiring <hr@domain>"]) {
  const m = await load(bad);
  const before = sent.length;
  const r = await m.sendMail({ to: "a@b.co", subject: "s", html: "x" });
  ok(`bad SMTP_FROM "${bad}" is refused before any request is made`, !m.fromValid && m.mailDomain() === null && sent.length === before && r.sent === false, r);
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
