"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiGet } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { NotReady, STAGE_LABEL, dispLabel, errText, useRecruitMe } from "../_recruit/shared";

type Dash = {
  total: number; callsToday: number; byStage: Record<string, number>; dispositions: { disposition: string; n: number }[];
  perRecruiter: { id: string; name: string; isActive: boolean; assigned: number; NEW: number; CALLING: number; SHORTLISTED: number; INTERVIEW: number; SELECTED: number; due: number; callsToday: number }[];
  perJob: { id: string; title: string; total: number }[];
};
const FUNNEL = ["NEW", "CALLING", "SHORTLISTED", "INTERVIEW", "SELECTED", "ONBOARDED", "CLOSED"];

export default function RecruitHome() {
  const router = useRouter();
  const { me, ok } = useRecruitMe();
  const [d, setD] = useState<Dash | null>(null);
  const [err, setErr] = useState("");
  const [n, setN] = useState(0);
  useRealtime(["notifications:changed"], () => setN((x) => x + 1));
  useEffect(() => { if (ok && me && !me.isHr) router.replace("/dashboard/recruit/candidates"); }, [ok, me, router]);
  useEffect(() => { if (ok && me?.isHr) apiGet<Dash>("/recruit/dashboard").then(setD).catch((e) => setErr(errText(e))); }, [ok, me, n]);

  if (me && !me.ready) return <NotReady />;
  if (!ok || !me?.isHr) return null;
  const max = Math.max(1, ...FUNNEL.map((s) => d?.byStage[s] ?? 0));
  return (
    <div className="space-y-5">
      {err && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[["Candidates", d?.total], ["Calls made today", d?.callsToday], ["Shortlisted", d?.byStage.SHORTLISTED], ["Selected", d?.byStage.SELECTED]].map(([l, v]) => (
          <div key={String(l)} className="rounded-2xl bg-[var(--card)] p-5 shadow-[var(--shadow-card)]"><p className="text-xs text-[var(--text-secondary)]">{l}</p><p className="mt-1 text-2xl font-semibold text-slate-900">{v ?? "–"}</p></div>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-2xl bg-[var(--card)] p-5 shadow-[var(--shadow-card)]">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">Hiring funnel</h2>
          <ul className="space-y-2">
            {FUNNEL.map((s) => (
              <li key={s} className="flex items-center gap-3 text-sm">
                <span className="w-24 shrink-0 text-slate-600">{STAGE_LABEL[s]}</span>
                <span className="h-3 flex-1 overflow-hidden rounded-full bg-[var(--background)]"><span className="block h-full rounded-full bg-indigo-600" style={{ width: `${((d?.byStage[s] ?? 0) / max) * 100}%` }} /></span>
                <span className="w-8 text-right font-medium text-slate-900">{d?.byStage[s] ?? 0}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-2xl bg-[var(--card)] p-5 shadow-[var(--shadow-card)]">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">Call outcomes (last call per candidate)</h2>
          <ul className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            {(d?.dispositions ?? []).map((x) => <li key={x.disposition} className="flex justify-between text-sm"><span className="text-slate-600">{dispLabel(x.disposition)}</span><span className="font-medium text-slate-900">{x.n}</span></li>)}
            {d && d.dispositions.length === 0 && <li className="text-sm text-[var(--text-secondary)]">No calls recorded yet.</li>}
          </ul>
        </section>
      </div>
      <section className="overflow-x-auto rounded-2xl bg-[var(--card)] shadow-[var(--shadow-card)]">
        <h2 className="px-5 pt-5 text-sm font-semibold text-slate-900">Recruiters</h2>
        <table className="w-full text-left text-sm"><thead className="text-xs uppercase tracking-wide text-[var(--text-secondary)]"><tr><th className="px-5 py-3">Name</th><th className="px-5 py-3">Assigned</th><th className="px-5 py-3">Not called</th><th className="px-5 py-3">Calling</th><th className="px-5 py-3">Shortlisted</th><th className="px-5 py-3">Calls today</th><th className="px-5 py-3">Callbacks due</th></tr></thead>
          <tbody>{d?.perRecruiter.map((r) => <tr key={r.id} className="border-t border-[var(--border)]"><td className="px-5 py-3">{r.name}</td><td className="px-5 py-3">{r.assigned}</td><td className="px-5 py-3">{r.NEW}</td><td className="px-5 py-3">{r.CALLING}</td><td className="px-5 py-3">{r.SHORTLISTED}</td><td className="px-5 py-3">{r.callsToday}</td><td className="px-5 py-3">{r.due}</td></tr>)}
            {d && d.perRecruiter.length === 0 && <tr><td colSpan={7} className="px-5 py-6 text-center text-[var(--text-secondary)]">No recruiters yet. <Link href="/dashboard/recruit/recruiters" className="text-indigo-600 underline">Add one</Link>.</td></tr>}</tbody></table>
      </section>
    </div>
  );
}
