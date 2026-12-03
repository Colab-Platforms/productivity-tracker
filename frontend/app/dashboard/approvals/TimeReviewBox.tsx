"use client";

// The manager's view of how long the employee actually worked on a submitted task, next to the reasonable time the manager confirmed.
// Actual time is READ-ONLY and comes from the same automatic task timer the employee sees and the Work Efficiency Index uses (backend tasks.timer.ts);
// nothing here can change it. The reasonable time is the manager's own assessment (set in the rating box) and is always entered after the work, so it is
// labelled a post-completion estimate, never a pre-approved target.
import { durationShort, useLiveSeconds, type TaskTimerData } from "../_timer/TaskTimer";
import { useMe } from "../layout";

export type TimeReviewData = { expectedSeconds: number; reviewedAt: string; afterCompletion: boolean };

const stamp = (iso: string | null | undefined, tz: string) => (iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: tz }).format(new Date(iso)) : "—");
const minutesOf = (s: number) => Math.round(s / 60);

export function TimeReviewBox({ timer, timeReview }: { timer?: TaskTimerData | null; timeReview?: TimeReviewData | null }) {
  const me = useMe();
  const tz = me?.platform?.timezone ?? "Asia/Kolkata";
  const live = useLiveSeconds(timer);
  const tracked = !!timer?.tracked;
  const actualMin = tracked ? minutesOf(live) : null;
  const expectedMin = timeReview ? minutesOf(timeReview.expectedSeconds) : null;
  const diff = actualMin != null && expectedMin != null ? actualMin - expectedMin : null;
  return (
    // Four fields on one aligned grid (two columns on a narrow card, four from a wide one), always the same order: Started, Submitted, Actual, Reasonable.
    <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs" data-testid="time-review">
      <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 xl:grid-cols-4">
        <div className="min-w-0">
          <p className="text-slate-400">Started</p>
          <p className="font-medium text-slate-700">{tracked ? stamp(timer?.firstStartedAt, tz) : "—"}</p>
          {timer?.running ? <p className="text-emerald-600">running now</p> : null}
          {timer?.pausedReason ? <p className="text-amber-700">paused ({timer.pausedReason === "BREAK" ? "break" : timer.pausedReason === "HUDDLE" ? "Team Huddle" : timer.pausedReason === "MEETING" ? "meeting" : "clock-out"})</p> : null}
        </div>
        <div className="min-w-0">
          <p className="text-slate-400">Submitted</p>
          <p className="font-medium text-slate-700">{tracked ? stamp(timer?.lastSubmittedAt, tz) : "—"}</p>
        </div>
        <div className="min-w-0">
          <p className="text-slate-400">Actual time taken (tracked, read-only)</p>
          <p className="text-sm font-semibold text-slate-900" data-testid="actual-time">{tracked ? durationShort(live) : "Not Tracked"}</p>
        </div>
        <div className="min-w-0">
          <p className="text-slate-400">Reasonable time for this work (your estimate)</p>
          <p className="text-sm font-semibold text-slate-900" data-testid="reasonable-time">{expectedMin != null ? durationShort(timeReview!.expectedSeconds) : "Not set"}</p>
          {timeReview && <p className="text-[11px] text-slate-400" data-testid="estimate-label">Set after completion{timeReview.reviewedAt ? ` · ${stamp(timeReview.reviewedAt, tz)}` : ""}</p>}
        </div>
      </div>
      {diff != null && (
        <p className="mt-2 border-t border-slate-200/70 pt-1.5 text-slate-600" data-testid="time-diff">
          Actual {actualMin} min · Reasonable {expectedMin} min · Difference <span className={diff > 0 ? "font-medium text-amber-700" : "font-medium text-emerald-700"}>{diff > 0 ? "+" : ""}{diff} min</span>
        </p>
      )}
    </div>
  );
}
