// Role-aware repetitive-task detection: the pure rules (no database).
//
// WHY: the general detector (repetition.logic.ts) reads only the WORDS of a title and treats "same category + same brand" as the same work. For a person
// whose job IS the same kind of work every day (a content creator posting, designing, scripting), that flags normal days: "Making content calendar for
// AI Adoption" and "Making 3 graphics for AI Adoption as per content calendar" share most of their words, though they are different pieces of work.
//
// HOW (never switched off for anyone, no names): a person is "recurring-responsibility" when
//   - their designation matches a ROLE PROFILE below (read from users.designation, never a name).
// Only their tasks that match that vocabulary are judged by the stricter rules here; every other task of theirs, and every task of everyone else, goes
// through the general detector exactly as before. The three outcomes:
//   1. RECURRING RESPONSIBILITY: the same kind of work done regularly, with completed work or different output each time. Normal. Never flagged.
//   2. REPEATED WITHOUT NEW OUTPUT: the near-identical entry again and again and never completed. Flagged for review.
//   3. GENUINE DUPLICATE: the same title AND the same details entered twice on one day. Flagged for review.
// A flag only asks a human to look. It never changes a task, rating, pay, attendance or productivity.

export type RoleProfile = { id: string; label: string; designationWords: string[]; vocabulary: string[] };

/** One entry per kind of role with recurring responsibilities. To add another role (for example a sales or support role), add one entry. */
export const ROLE_PROFILES: RoleProfile[] = [
  {
    id: "CONTENT_CREATIVE",
    label: "Content and creative",
    // matched against the words of the designation, e.g. "Social Media Manager", "Senior Graphic Designer", "Content Creator", "Video Editor"
    designationWords: ["content", "social", "graphic", "video", "creative", "designer", "copywriter", "motion", "editor", "ui/ux"],
    vocabulary: [
      "content", "post", "posts", "posting", "publish", "published", "publishing", "social", "media", "reel", "reels", "video", "videos", "edit", "editing", "graphic",
      "graphics", "design", "designs", "designing", "banner", "banners", "creative", "creatives", "caption", "captions", "hashtag", "hashtags", "script", "scripts",
      "scripting", "calendar", "schedule", "scheduling", "scheduled", "shoot", "shooting", "voiceover", "voiceovers", "story", "stories", "thumbnail", "thumbnails",
      "carousel", "carousels", "copy", "copywriting", "research", "storyboard", "animation", "motion", "template", "templates", "youtube", "instagram", "facebook",
      "linkedin", "twitter", "reel", "short", "shorts",
    ],
  },
];

const norm = (s: string | null | undefined) => String(s ?? "").toLowerCase();
const wordsOf = (s: string) => norm(s).replace(/[^a-z0-9/\s]/g, " ").split(/\s+/).filter(Boolean);

/** The profile that fits a designation, or null (no designation, or a role without recurring-work rules: the general detector applies). */
export function profileFor(designation: string | null | undefined): RoleProfile | null {
  const d = new Set(wordsOf(designation ?? ""));
  if (d.size === 0) return null;
  return ROLE_PROFILES.find((p) => p.designationWords.some((w) => d.has(w))) ?? null;
}

/** The words that mark a task as part of this person's recurring work: the role's vocabulary. */
export function vocabularyFor(profile: RoleProfile | null): Set<string> {
  return new Set<string>(profile?.vocabulary ?? []);
}

/** Is this task part of the person's recurring responsibilities (does its title use the role vocabulary)? */
export function isRoleActivity(title: string, vocab: Set<string>): boolean {
  if (vocab.size === 0) return false;
  return wordsOf(title).some((w) => vocab.has(w));
}

// --- strict comparison: the whole title counts, numbers and brand names included, nothing is merged into a "family of words" ---------------------

const STOP = new Set(["a", "an", "the", "of", "for", "to", "and", "or", "in", "on", "at", "with", "by", "from", "as", "per", "is", "are", "it", "its", "my", "our"]);
export const strictTokens = (s: string | null | undefined): string[] => [...new Set(wordsOf(String(s ?? "")).filter((w) => !STOP.has(w)))];
const jaccard = (a: string[], b: string[]) => {
  const A = new Set(a), B = new Set(b);
  if (A.size === 0 || B.size === 0) return 0;
  let i = 0;
  for (const x of A) if (B.has(x)) i++;
  return i / (A.size + B.size - i);
};
/** 0 to 1: how alike two titles are as WORK. 1 = the same words, a different number or deliverable lowers it. */
export const strictSimilarity = (a: string, b: string): number => jaccard(strictTokens(a), strictTokens(b));
export const STRICT_SAME = 0.85;
const sameDetails = (a: string | null, b: string | null) => strictTokens(a).join(" ") === strictTokens(b).join(" ");

// --- detection -------------------------------------------------------------------------------------------------------------------------------

export type RoleTask = { id: string; userId: string; teamId: string | null; date: string; title: string; description: string | null; status: string; approvalStatus: string };
export type RoleCandidate = {
  userId: string; teamId: string | null; taskIds: string[]; count: number; firstDate: string; lastDate: string; spanDays: number;
  similarity: number; sampleTitle: string; patternKey: string; completed: number; reason: string; kind: "NO_NEW_OUTPUT" | "DUPLICATE";
};

const dayNumber = (iso: string) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const comparable = (t: Pick<RoleTask, "approvalStatus" | "status">) => t.approvalStatus !== "REJECTED" && t.status !== "CANCELLED";

/**
 * Judge ONE kind of person's recurring-work tasks. `minCount` and `windowDays` are the company's own repetition settings (the same numbers the general
 * detector uses). Returns only the two review cases; ordinary recurring work returns nothing.
 */
export function detectRecurring(all: RoleTask[], s: { minCount: number; windowDays: number }): RoleCandidate[] {
  const out: RoleCandidate[] = [];
  const byKey = new Map<string, RoleTask[]>();
  for (const t of all.filter(comparable)) byKey.set(`${t.userId}|${t.teamId ?? "none"}`, [...(byKey.get(`${t.userId}|${t.teamId ?? "none"}`) ?? []), t]);
  for (const group of byKey.values()) {
    const tasks = [...group].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const parent = tasks.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const score = new Map<string, number>();
    for (let i = 0; i < tasks.length; i++) for (let j = i + 1; j < tasks.length; j++) {
      const sim = strictSimilarity(tasks[i].title, tasks[j].title);
      if (sim >= STRICT_SAME) { parent[find(i)] = find(j); score.set(`${i}|${j}`, sim); }
    }
    const clusters = new Map<number, number[]>();
    tasks.forEach((_, i) => clusters.set(find(i), [...(clusters.get(find(i)) ?? []), i]));
    for (const idx of clusters.values()) {
      if (idx.length < 2) continue;
      const members = idx.map((i) => tasks[i]);
      const sig = strictTokens(members[0].title).slice(0, 4).sort().join("+");
      const avg = (ids: Set<string>) => {
        const v: number[] = [];
        for (const [k, x] of score) { const [i, j] = k.split("|").map(Number); if (ids.has(tasks[i].id) && ids.has(tasks[j].id)) v.push(x); }
        return v.length ? Math.round((100 * v.reduce((a, b) => a + b, 0)) / v.length) : 100;
      };
      // 3. GENUINE DUPLICATE: same title AND same details, more than once on one day
      const byDay = new Map<string, RoleTask[]>();
      for (const m of members) byDay.set(m.date, [...(byDay.get(m.date) ?? []), m]);
      for (const [day, list] of byDay) {
        const dupes = list.filter((a, i) => list.some((b, j) => i !== j && sameDetails(a.description, b.description)));
        if (dupes.length >= 2) {
          const ids = new Set(dupes.map((d) => d.id));
          out.push({
            userId: dupes[0].userId, teamId: dupes[0].teamId, taskIds: dupes.map((d) => d.id), count: dupes.length, firstDate: day, lastDate: day, spanDays: 1, similarity: avg(ids),
            sampleTitle: dupes[0].title, patternKey: `${dupes[0].userId}|${dupes[0].teamId ?? "none"}|role-dup|${day}|${sig}`, completed: dupes.filter((d) => d.status === "COMPLETED").length,
            reason: `${dupes.length} entries on ${day} have the same title and the same details. They may be one piece of work entered more than once.`, kind: "DUPLICATE",
          });
        }
      }
      // 2. REPEATED WITHOUT NEW OUTPUT: the near-identical entry again and again inside the window, and not completed
      if (members.length >= s.minCount) {
        let best: RoleTask[] = [];
        for (const a of members) {
          const start = dayNumber(a.date);
          const win = members.filter((m) => dayNumber(m.date) >= start && dayNumber(m.date) <= start + s.windowDays - 1);
          if (win.length > best.length) best = win;
        }
        if (best.length >= s.minCount) {
          const done = best.filter((m) => m.status === "COMPLETED").length;
          if (done < Math.ceil(best.length / 2)) {
            const ids = new Set(best.map((m) => m.id));
            const first = best[0].date, last = best[best.length - 1].date;
            out.push({
              userId: best[0].userId, teamId: best[0].teamId, taskIds: best.map((m) => m.id), count: best.length, firstDate: first, lastDate: last, spanDays: dayNumber(last) - dayNumber(first) + 1,
              similarity: avg(ids), sampleTitle: best[0].title, patternKey: `${best[0].userId}|${best[0].teamId ?? "none"}|role-repeat|${sig}`, completed: done,
              reason: `The same entry ("${best[0].title.slice(0, 70)}") was submitted ${best.length} times over ${dayNumber(last) - dayNumber(first) + 1} day${dayNumber(last) === dayNumber(first) ? "" : "s"} and ${done === 0 ? "none of them was completed" : `only ${done} was completed`}, so there is no sign of new output. Regular recurring work with completed or different output each time is not flagged.`,
              kind: "NO_NEW_OUTPUT",
            });
          }
        }
      }
    }
  }
  return out;
}
