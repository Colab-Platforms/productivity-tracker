"use client";

// The Work efficiency figure of one person, with the calculation behind it: each standard, its weight (the points the owner set), the real numbers, the formula and
// the points earned. Display only: every figure comes from the backend (GET /team-attendance/efficiency or /my-reports/efficiency).
import { Modal } from "../../_employees/Modal";

export type EffComponent = { key: string; label: string; weight: number; state: "SCORED" | "NOT_APPLICABLE" | "MISSING_EVIDENCE"; percent: number | null; earned: number | null; numerator: number | null; denominator: number | null; formula: string; note: string };
export type EffSummary = {
  percent: number | null; status: string; attendanceRate: number | null; missing: string[]; components: EffComponent[];
  soFar: { percent: number; earned: number; outOf: number; leftOut: string[] } | null;
};

const STATE_TEXT: Record<EffComponent["state"], string> = { SCORED: "Scored", NOT_APPLICABLE: "Not applicable", MISSING_EVIDENCE: "Missing evidence" };
const th = "px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";

/** The number shown in the table cell: the final percentage, or the points counted so far (clearly labelled), or nothing. */
export function efficiencyCell(e: EffSummary | undefined): { text: string; sub: string; tone: "final" | "sofar" | "none" } {
  if (!e) return { text: "—", sub: "", tone: "none" };
  if (e.percent != null) return { text: `${e.percent}%`, sub: e.status === "FINAL" ? "final" : e.status === "PROVISIONAL" ? "provisional" : "", tone: "final" };
  if (e.soFar) return { text: `${e.soFar.percent}%`, sub: "so far", tone: "sofar" };
  return { text: "—", sub: "", tone: "none" };
}

export default function EfficiencyBreakdown({ name, period, eff, onClose }: { name: string; period: string; eff: EffSummary; onClose: () => void }) {
  const shown = efficiencyCell(eff);
  return (
    <Modal title={`${name} · Work efficiency`} subtitle={period} onClose={onClose} width="max-w-4xl">
      <div className="space-y-4" data-testid="eff-breakdown">
        <p className="text-2xl font-semibold text-slate-900">
          {shown.text}
          {shown.sub && <span className="ml-2 align-middle text-xs font-medium text-slate-500">{shown.sub}</span>}
        </p>
        {eff.percent == null && eff.soFar && (
          <p className="rounded-xl bg-sky-50 px-4 py-3 text-xs text-sky-900" data-testid="eff-sofar-note">
            No final percentage yet. {eff.soFar.earned} of {eff.soFar.outOf} points are counted so far, using only the standards that have evidence
            {eff.soFar.leftOut.length ? ` (left out until evidence exists: ${eff.soFar.leftOut.join(", ")})` : ""}. Nothing is guessed for the left-out standards.
          </p>
        )}
        {eff.missing.length > 0 && <ul className="list-disc rounded-xl bg-amber-50 px-6 py-3 text-xs text-amber-900">{eff.missing.map((m) => <li key={m}>{m}</li>)}</ul>}
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr><th className={th}>Standard</th><th className={`${th} text-right`}>Weight</th><th className={th}>Actual data</th><th className={th}>Calculation</th><th className={`${th} text-right`}>Result</th><th className={`${th} text-right`}>Points</th></tr></thead>
            <tbody className="divide-y divide-indigo-50">
              {eff.components.map((c) => (
                <tr key={c.key} data-testid={`eff-comp-${c.key}`} className="align-top">
                  <td className="px-3 py-2 font-medium text-slate-900">{c.label}<span className="block text-xs font-normal text-slate-400">{STATE_TEXT[c.state]}</span></td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.weight}%</td>
                  <td className="max-w-xs px-3 py-2 text-xs text-slate-600">{c.note}</td>
                  <td className="max-w-xs px-3 py-2 text-xs text-slate-500">{c.formula}{c.numerator != null && c.denominator != null ? ` = ${c.numerator} / ${c.denominator}` : ""}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.percent != null ? `${c.percent}%` : "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.earned != null ? `${c.earned} / ${c.weight}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500">Points earned / weights of the standards that apply x 100. A standard with nothing to measure is Not applicable and its weight is shared by the rest. Attendance counts present days fully and half days as 0.5, over the scheduled working days (leave, holidays and week-offs are not scheduled).</p>
      </div>
    </Modal>
  );
}
