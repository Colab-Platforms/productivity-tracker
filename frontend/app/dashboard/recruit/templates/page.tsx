"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPut } from "@/lib/api";
import { Chip, NotReady, areaCls, btnGhost, btnPrimary, errText, inputCls, useRecruitMe } from "../../_recruit/shared";

type Tpl = { key: string; label: string; subject: string; body: string; isCustom: boolean; defaults: { subject: string; body: string } };
const PLACEHOLDERS = ["name", "job", "company", "round", "date", "time", "link", "address", "interviewer", "sender"];

export default function TemplatesPage() {
  const { me, ok } = useRecruitMe({ hrOnly: true });
  const [company, setCompany] = useState("");
  const [list, setList] = useState<Tpl[] | null>(null);
  const [sel, setSel] = useState("ONLINE_INVITE");
  const [draft, setDraft] = useState<{ subject: string; body: string }>({ subject: "", body: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => apiGet<{ platformId: string; templates: Tpl[] }>(`/recruit/templates${company ? `?companyId=${company}` : ""}`).then((r) => { setList(r.templates); setCompany((c) => c || r.platformId); }).catch((e) => setMsg({ ok: false, text: errText(e) })), [company]);
  useEffect(() => { if (ok) load(); }, [ok, load]);
  const cur = list?.find((t) => t.key === sel);
  useEffect(() => { if (cur) setDraft({ subject: cur.subject, body: cur.body }); }, [cur?.key, cur?.subject, cur?.body]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(reset = false) {
    setMsg(null);
    try {
      await apiPut("/recruit/templates", reset ? { key: sel, reset: true, platformId: company } : { key: sel, platformId: company, ...draft });
      setMsg({ ok: true, text: reset ? "Back to the standard wording." : "Saved." }); await load();
    } catch (e) { setMsg({ ok: false, text: errText(e) }); }
  }

  if (me && !me.ready) return <NotReady />;
  if (!ok) return null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-[var(--text-secondary)]">These are the starting texts. The recruiter or HR can still change a message before sending it.</p>
        {me && me.companies.length > 1 && (
          <select aria-label="Company" className={`${inputCls} ml-auto w-56`} value={company} onChange={(e) => setCompany(e.target.value)}>{me.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        )}
      </div>
      <div role="tablist" className="flex flex-wrap gap-2">
        {list?.map((t) => (
          <button key={t.key} role="tab" aria-selected={sel === t.key} onClick={() => setSel(t.key)} className={`rounded-full px-4 py-1.5 text-sm font-medium ${sel === t.key ? "bg-indigo-600 text-white" : "bg-[var(--card)] text-slate-700 shadow-[var(--shadow-card)]"}`}>{t.label}</button>
        ))}
      </div>
      {cur && (
        <div className="space-y-3 rounded-2xl bg-[var(--card)] p-5 shadow-[var(--shadow-card)]">
          <div className="flex items-center gap-2"><p className="text-base font-semibold text-slate-900">{cur.label}</p><Chip tone={cur.isCustom ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-700"}>{cur.isCustom ? "Company wording" : "Standard wording"}</Chip></div>
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Subject</span><input className={inputCls} maxLength={200} value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></label>
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Message</span><textarea className={`${areaCls} font-mono text-[13px]`} rows={12} maxLength={4000} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></label>
          <p className="text-xs text-[var(--text-secondary)]">Placeholders filled in automatically: {PLACEHOLDERS.map((p) => `{{${p}}}`).join("  ")}</p>
          {msg && <p role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-rose-700"}`}>{msg.text}</p>}
          <div className="flex gap-2"><button className={btnPrimary} onClick={() => save(false)}>Save</button>{cur.isCustom && <button className={btnGhost} onClick={() => save(true)}>Use standard wording</button>}</div>
        </div>
      )}
    </div>
  );
}
