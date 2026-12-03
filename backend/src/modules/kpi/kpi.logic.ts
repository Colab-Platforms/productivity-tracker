// KPI management: the pure rules (no database).
//
// A KPI is a named recurring duty ("Content Research", daily). It carries NO number: no target, no weight, no penalty.
// A daily task may be linked to one KPI the person carries; the link adds work details (brand, deliverables, links, files).
import { words } from "../tasks/repetition.logic.js";

export const FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "AS_SCHEDULED"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const FREQUENCY_LABEL: Record<Frequency, string> = { DAILY: "Daily", WEEKLY: "Weekly", MONTHLY: "Monthly", AS_SCHEDULED: "As scheduled" };

export const MAX_LINKS = 10;
export const MAX_FILES = 5;
export const MAX_DELIVERABLES = 10000;

export function cleanName(v: unknown): string {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (s.length < 3) throw new Error("KPI_NAME_REQUIRED");
  if (s.length > 80) throw new Error("KPI_NAME_TOO_LONG");
  return s;
}
export function cleanDescription(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (s.length > 500) throw new Error("KPI_DESCRIPTION_TOO_LONG");
  return s;
}
export function parseFrequency(v: unknown): Frequency {
  const s = String(v ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  if ((FREQUENCIES as readonly string[]).includes(s)) return s as Frequency;
  throw new Error("BAD_FREQUENCY");
}

export function cleanBrand(v: unknown): string | null {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s.length > 120) throw new Error("BRAND_TOO_LONG");
  return s;
}
export function cleanDeliverablesNote(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (s.length > 1000) throw new Error("DELIVERABLES_NOTE_TOO_LONG");
  return s;
}
/** A whole number of deliverables, or null when the person did not say. Never a target: only what was actually done. */
export function parseDeliverables(v: unknown): number | null {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > MAX_DELIVERABLES) throw new Error("BAD_DELIVERABLES");
  return n;
}

/** The address of a link in a form that two spellings of the same page share: lower-case host, no tracking parameters, no #fragment, no trailing slash. */
export function normalizeLink(raw: string): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new Error("BAD_LINK"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("BAD_LINK");
  if (u.username || u.password) throw new Error("BAD_LINK");
  if (!u.hostname.includes(".")) throw new Error("BAD_LINK");
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|igshid|gclid|si$|ref$)/i.test(k)) u.searchParams.delete(k);
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  const query = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
  return `${host}${path}${query ? "?" + query : ""}`.toLowerCase();
}
/** The links the person typed (kept as typed, trimmed) after validation; duplicates inside one task are kept once. */
export function parseLinks(v: unknown): string[] {
  if (v === undefined || v === null || v === "") return [];
  const list = Array.isArray(v) ? v : String(v).split(/\s*[\n,]\s*/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const s = String(item ?? "").trim();
    if (!s) continue;
    if (s.length > 500) throw new Error("BAD_LINK");
    const key = normalizeLink(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  if (out.length > MAX_LINKS) throw new Error("TOO_MANY_LINKS");
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Repetition: what is suspicious about KPI-linked work. Similar WORDING is never suspicious here (a content creator does the same kind of work
// every day); only evidence is.

export type KpiTaskLite = {
  id: string; userId: string; teamId: string | null; date: string; // YYYY-MM-DD
  title: string; description: string | null; status: string; approvalStatus: string;
  kpiId: string; brand: string | null; linkKeys: string[]; fileHashes: string[];
};
export type EvidenceCandidate = {
  userId: string; teamId: string | null; taskIds: string[]; count: number; firstDate: string; lastDate: string; spanDays: number;
  similarity: number; sampleTitle: string; patternKey: string; completed: number; reason: string; kind: "LINK" | "FILE" | "SAME_DAY";
};

const dayNumber = (iso: string) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const norm = (s: string | null | undefined) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const sameWords = (a: string | null, b: string | null) => {
  const wa = words(a).join(" "), wb = words(b).join(" ");
  return wa.length > 0 && wa === wb;
};

/**
 * Evidence-based repetition among ONE person's KPI-linked tasks:
 *  1. the same published link used by two or more different tasks;
 *  2. the same supporting file (identical content) used by two or more different tasks;
 *  3. the same KPI, brand and day with the same title AND the same details, entered twice (a duplicate submission of the same work).
 * Different dates, brands or deliverables with similar words are NOT flagged. Returns one candidate per piece of evidence.
 */
export function evidenceCandidates(all: KpiTaskLite[]): EvidenceCandidate[] {
  const out: EvidenceCandidate[] = [];
  const tasks = all.filter((t) => t.approvalStatus !== "REJECTED" && t.status !== "CANCELLED");
  const byUser = new Map<string, KpiTaskLite[]>();
  for (const t of tasks) byUser.set(t.userId, [...(byUser.get(t.userId) ?? []), t]);

  const build = (group: KpiTaskLite[], kind: EvidenceCandidate["kind"], key: string, reason: string): EvidenceCandidate => {
    const sorted = [...group].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const first = sorted[0].date, last = sorted[sorted.length - 1].date;
    return {
      userId: sorted[0].userId, teamId: sorted[0].teamId, taskIds: sorted.map((t) => t.id), count: sorted.length, firstDate: first, lastDate: last,
      spanDays: dayNumber(last) - dayNumber(first) + 1, similarity: 100, sampleTitle: sorted[0].title,
      patternKey: `${sorted[0].userId}|kpi-${kind.toLowerCase()}|${key}`, completed: sorted.filter((t) => t.status === "COMPLETED").length, reason, kind,
    };
  };

  for (const list of byUser.values()) {
    // 1 + 2: shared evidence
    for (const [kind, pick, noun] of [["LINK", (t: KpiTaskLite) => t.linkKeys, "published link"], ["FILE", (t: KpiTaskLite) => t.fileHashes, "supporting file"]] as const) {
      const byKey = new Map<string, KpiTaskLite[]>();
      for (const t of list) for (const k of new Set(pick(t))) byKey.set(k, [...(byKey.get(k) ?? []), t]);
      for (const [key, group] of byKey) {
        const ids = new Set(group.map((t) => t.id));
        if (ids.size < 2) continue;
        out.push(build(group, kind, key.slice(0, 60), `The same ${noun} was submitted as proof for ${ids.size} different tasks (${[...new Set(group.map((t) => t.date))].sort().join(", ")}). Check that each task is separate work.`));
      }
    }
    // 3: the same work entered twice on one day
    const byDay = new Map<string, KpiTaskLite[]>();
    for (const t of list) { const k = `${t.date}|${t.kpiId}|${norm(t.brand)}`; byDay.set(k, [...(byDay.get(k) ?? []), t]); }
    for (const [key, group] of byDay) {
      if (group.length < 2) continue;
      const dupIdx = new Set<number>();
      for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
        if (sameWords(group[i].title, group[j].title) && sameWords(group[i].description, group[j].description) && group[i].title.trim() !== "") { dupIdx.add(i); dupIdx.add(j); }
      }
      if (dupIdx.size < 2) continue;
      const dupes = [...dupIdx].map((i) => group[i]);
      out.push(build(dupes, "SAME_DAY", key, `${dupes.length} tasks for the same KPI${group[0].brand ? ` and brand (${group[0].brand})` : ""} on ${group[0].date} have the same title and details. They may be one piece of work entered more than once.`));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Summary figures

export type ActivityLite = { date: string; status: string; partial: boolean; deliverables: number | null; rating: number | null; activeSeconds: number };
export type ScheduleLite = { scheduledFor: string; done: boolean; partial: boolean };

/** Completed / partial / open counts of linked tasks. A partial task is not "completed" and not "open": it is its own figure. */
export function countActivities(rows: ActivityLite[]) {
  const completed = rows.filter((r) => r.status === "COMPLETED" && !r.partial).length;
  const partial = rows.filter((r) => r.partial).length;
  const open = rows.length - completed - partial;
  const rated = rows.filter((r) => r.rating !== null);
  return {
    activities: rows.length, completed, partial, open,
    deliverables: rows.reduce((s, r) => s + (r.deliverables ?? 0), 0),
    deliverablesReported: rows.filter((r) => r.deliverables !== null).length,
    ratedCount: rated.length,
    averageRating: rated.length ? Math.round((rated.reduce((s, r) => s + (r.rating as number), 0) / rated.length) * 100) / 100 : null,
    activeSeconds: rows.reduce((s, r) => s + r.activeSeconds, 0),
  };
}

/** AS_SCHEDULED pending: only dates a manager explicitly scheduled, that are today or earlier, with no completed (or partial) linked task that day. */
export function pendingScheduled(dates: ScheduleLite[], today: string): string[] {
  return dates.filter((d) => d.scheduledFor <= today && !d.done && !d.partial).map((d) => d.scheduledFor).sort();
}

/** Monday of the week of an ISO day, and the first of its month. */
export function weekKey(iso: string): string {
  const d = new Date(iso + "T00:00:00Z");
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
export const monthKey = (iso: string) => iso.slice(0, 7);
