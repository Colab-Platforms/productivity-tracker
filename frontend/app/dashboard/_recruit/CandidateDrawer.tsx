"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { API_BASE, apiGet, apiPatch, apiPost, apiPut, getToken } from "@/lib/api";
import { Modal } from "../_employees/Modal";
import { Chip, DISPOSITIONS, STAGE_LABEL, STAGE_TONE, areaCls, btnDanger, btnGhost, btnPrimary, dispLabel, dispTone, errText, fileToDataUrl, inputCls, when } from "./shared";

type Cand = {
  id: string; name: string; phone: string | null; email: string | null; location: string | null; currentCompany: string | null; experience: string | null; cvLink: string | null; hasCv: boolean; cvName: string | null;
  jobTitle: string; company: string; assigneeName: string; disposition: string | null; stage: string; callbackAt: string | null; lastRemark: string | null;
};
type Round = { id: string; roundNo: number; mode: string; scheduledAt: string; link: string | null; address: string | null; interviewer: string | null; result: string; feedback: string | null };
type Ev = { id: string; kind: string; note: string | null; createdAt: string; actorName: string };
type Question = { key: string; label: string; kind: string; max: number };
type Detail = {
  sheet?: Record<string, string> | null; candidate: Cand; questionnaire: { answers: Record<string, string>; isComplete: boolean } | null; rounds: Round[]; events: Ev[]; questions: Question[];
  can: { logCall: boolean; scheduleRound: boolean; select: boolean; reject: boolean; onboard: boolean; reassign: boolean; edit: boolean };
};
const SKILLS = ["Poor", "Average", "Good", "Very good", "Excellent"];
const section = "rounded-xl border border-[var(--border)] p-4";
const h = "mb-2 text-sm font-semibold text-slate-900";

export default function CandidateDrawer({ id, isHr, recruiters, onClose, onChanged }: { id: string; isHr: boolean; recruiters: { id: string; name: string }[]; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [dlg, setDlg] = useState<null | "round" | "email" | "onboard" | "reject" | "decide">(null);
  const [mailKey, setMailKey] = useState("");
  const [mailRound, setMailRound] = useState<string | undefined>();
  const [decideRound, setDecideRound] = useState<Round | null>(null);

  const load = useCallback(() => apiGet<Detail>(`/recruit/candidates/${id}`).then(setD).catch((e) => setErr(errText(e))), [id]);
  useEffect(() => { setD(null); setErr(""); setNote(""); load(); }, [load]);
  const changed = () => { onChanged(); return load(); };
  const wrap = async (fn: () => Promise<unknown>, ok?: string) => { setErr(""); setNote(""); try { await fn(); if (ok) setNote(ok); await changed(); } catch (e) { setErr(errText(e)); } };

  // ----- call outcome -----
  const [disp, setDisp] = useState(""); const [remark, setRemark] = useState(""); const [cbDate, setCbDate] = useState(""); const [cbTime, setCbTime] = useState("10:00");
  const needsDate = disp === "CALLBACK" || disp === "FOLLOW_UP";
  async function saveCall() {
    await wrap(async () => {
      const r = await apiPost<{ stage: string; questionnaireIncomplete?: boolean }>(`/recruit/candidates/${id}/call`, { disposition: disp, remark, ...(needsDate ? { callbackDate: cbDate, callbackTime: cbTime } : {}) });
      setDisp(""); setRemark(""); setCbDate("");
      if (r.questionnaireIncomplete) setNote("Saved. The questionnaire is not complete yet; fill it in below.");
      else setNote("Call saved.");
    });
  }

  // ----- questionnaire -----
  const [ans, setAns] = useState<Record<string, string>>({});
  useEffect(() => { if (d) setAns(d.questionnaire?.answers ?? {}); }, [d?.questionnaire, d?.candidate.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- CV -----
  const cvInput = useRef<HTMLInputElement>(null);
  async function uploadCv(f: File) {
    await wrap(async () => { await apiPost(`/recruit/candidates/${id}/cv`, { fileName: f.name, data: await fileToDataUrl(f) }); }, "CV saved.");
  }
  async function openCv() {
    setErr("");
    try {
      const r = await fetch(`${API_BASE}/recruit/candidates/${id}/cv`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!r.ok) throw new Error("The CV could not be opened.");
      const url = URL.createObjectURL(await r.blob());
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { setErr(errText(e)); }
  }

  const c = d?.candidate;
  const lastRound = d?.rounds[d.rounds.length - 1];
  const panel = (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Candidate">
      <div className="absolute inset-0 bg-slate-900/30" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-xl flex-col bg-[var(--card)] shadow-[var(--shadow-lift)]" data-testid="candidate-drawer">
        <header className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-slate-900">{c?.name ?? "Loading…"}</h2>
            {c && <p className="truncate text-xs text-[var(--text-secondary)]">{c.jobTitle} · {c.company} · with {c.assigneeName || "nobody"}</p>}
            {c && <div className="mt-1.5 flex flex-wrap gap-1.5"><Chip tone={STAGE_TONE[c.stage] ?? ""}>{STAGE_LABEL[c.stage] ?? c.stage}</Chip><Chip tone={dispTone(c.disposition)}>{dispLabel(c.disposition)}</Chip>{c.callbackAt && <Chip tone="bg-amber-100 text-amber-800">Call back {when(c.callbackAt)}</Chip>}</div>}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-slate-500 hover:bg-[var(--nav-hover)]">✕</button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {err && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
          {note && <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{note}</p>}
          {d && c && (
            <>
              <section className={section}>
                <h3 className={h}>Details</h3>
                <DetailsForm c={c} canEdit={d.can.edit} onSave={(patch) => wrap(() => apiPatch(`/recruit/candidates/${id}`, patch), "Details saved.")} />
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3 text-sm">
                  <span className="font-medium text-slate-700">CV:</span>
                  {c.hasCv ? <button className="text-indigo-600 underline" onClick={openCv}>{c.cvName ?? "Open CV"}</button> : c.cvLink ? <a className="text-indigo-600 underline" href={c.cvLink} target="_blank" rel="noopener noreferrer">Open link</a> : <span className="text-[var(--text-secondary)]">none</span>}
                  {d.can.edit && <><button className="ml-auto text-indigo-600 underline" onClick={() => cvInput.current?.click()}>{c.hasCv ? "Replace" : "Upload"} (PDF or Word)</button><input ref={cvInput} type="file" hidden accept=".pdf,.doc,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadCv(f); e.target.value = ""; }} /></>}
                </div>
              </section>

              {d.sheet && Object.keys(d.sheet).length > 0 && (
                <section className={section} data-testid="sheet-data">
                  <h3 className={h}>From the imported sheet</h3>
                  <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                    {Object.entries(d.sheet).map(([k, v]) => (
                      <div key={k} className="min-w-0"><dt className="text-xs text-[var(--text-secondary)]">{k}</dt><dd className="break-words text-sm text-slate-900">{v}</dd></div>
                    ))}
                  </dl>
                </section>
              )}

              {d.can.logCall && (
                <section className={section}>
                  <h3 className={h}>After the call</h3>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Call outcome">
                    {DISPOSITIONS.map((x) => <button key={x.key} onClick={() => setDisp(x.key)} aria-pressed={disp === x.key} className={`rounded-full border px-3 py-1.5 text-[13px] ${disp === x.key ? "border-indigo-600 bg-indigo-600 text-white" : "border-indigo-100 text-slate-700 hover:bg-[var(--nav-hover)]"}`}>{x.label}</button>)}
                  </div>
                  {disp && (
                    <div className="mt-3 space-y-2">
                      {needsDate && <div className="flex gap-2"><input type="date" aria-label="Callback date" className={inputCls} value={cbDate} onChange={(e) => setCbDate(e.target.value)} /><input type="time" aria-label="Callback time" className={`${inputCls} w-32`} value={cbTime} onChange={(e) => setCbTime(e.target.value)} /></div>}
                      <textarea className={areaCls} rows={2} maxLength={500} placeholder="Remark (what was said)" value={remark} onChange={(e) => setRemark(e.target.value)} />
                      <button className={btnPrimary} disabled={needsDate && !cbDate} onClick={saveCall}>Save call</button>
                    </div>
                  )}
                  {c.lastRemark && <p className="mt-2 text-xs text-[var(--text-secondary)]">Last remark: {c.lastRemark}</p>}
                </section>
              )}

              <section className={section}>
                <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-900">Questionnaire</h3><Chip tone={d.questionnaire?.isComplete ? "bg-emerald-100 text-emerald-800" : d.questionnaire ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"}>{d.questionnaire?.isComplete ? "Complete" : d.questionnaire ? "Partly filled" : "Not started"}</Chip></div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {d.questions.map((q) => (
                    <label key={q.key} className={`block text-sm ${q.kind === "longtext" ? "sm:col-span-2" : ""}`}>
                      <span className="mb-1 block text-slate-700">{q.label}</span>
                      {q.kind === "rating" ? (
                        <select className={inputCls} disabled={!d.can.edit} value={ans[q.key] ?? ""} onChange={(e) => setAns({ ...ans, [q.key]: e.target.value })}><option value="">Select</option>{SKILLS.map((s) => <option key={s}>{s}</option>)}</select>
                      ) : q.kind === "longtext" ? (
                        <textarea className={areaCls} rows={2} maxLength={q.max} disabled={!d.can.edit} value={ans[q.key] ?? ""} onChange={(e) => setAns({ ...ans, [q.key]: e.target.value })} />
                      ) : (
                        <input className={inputCls} maxLength={q.max} disabled={!d.can.edit} inputMode={q.kind === "number" ? "numeric" : undefined} value={ans[q.key] ?? ""} onChange={(e) => setAns({ ...ans, [q.key]: e.target.value })} />
                      )}
                    </label>
                  ))}
                </div>
                {d.can.edit && <button className={`${btnPrimary} mt-3`} onClick={() => wrap(() => apiPut(`/recruit/candidates/${id}/questionnaire`, { answers: ans }), "Questionnaire saved.")}>Save answers</button>}
              </section>

              <section className={section}>
                <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-900">Interview rounds</h3>{d.can.scheduleRound && <button className={btnPrimary} onClick={() => setDlg("round")}>Schedule round {(lastRound?.roundNo ?? 0) + 1}</button>}</div>
                {d.rounds.length === 0 && <p className="text-sm text-[var(--text-secondary)]">No interview yet.</p>}
                <ol className="space-y-3">
                  {d.rounds.map((r) => (
                    <li key={r.id} className="rounded-lg bg-[var(--background)] p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium text-slate-900">Round {r.roundNo} · {r.mode === "ONLINE" ? "Online" : "In person"}</p><Chip tone={r.result === "PASSED" ? "bg-emerald-100 text-emerald-800" : r.result === "REJECTED" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"}>{r.result === "PASSED" ? "Passed" : r.result === "REJECTED" ? "Rejected" : "Waiting for result"}</Chip></div>
                      <p className="text-slate-600">{when(r.scheduledAt)}{r.interviewer ? ` · with ${r.interviewer}` : ""}</p>
                      <p className="break-all text-slate-600">{r.mode === "ONLINE" ? r.link : r.address}</p>
                      {r.feedback && <p className="mt-1 text-slate-700">“{r.feedback}”</p>}
                      <div className="mt-2 flex flex-wrap gap-2">
                        {r.result === "PENDING" && d.can.edit && <button className={btnGhost} onClick={() => { setDecideRound(r); setDlg("decide"); }}>Record result</button>}
                        <button className={btnGhost} onClick={() => { setMailKey(r.mode === "ONLINE" ? "ONLINE_INVITE" : "OFFLINE_INVITE"); setMailRound(r.id); setDlg("email"); }}>E-mail invitation</button>
                      </div>
                    </li>
                  ))}
                </ol>
                <div className="mt-3 flex flex-wrap gap-2">
                  {d.can.select && <button className={btnPrimary} onClick={() => wrap(() => apiPost(`/recruit/candidates/${id}/select`), "Candidate selected.")}>Select candidate</button>}
                  {c.stage === "SELECTED" && <button className={btnGhost} onClick={() => { setMailKey("SELECTED"); setMailRound(undefined); setDlg("email"); }}>E-mail: selected</button>}
                  {d.can.reject && <button className={btnDanger} onClick={() => setDlg("reject")}>Reject candidate</button>}
                  {c.stage === "CLOSED" && <button className={btnGhost} onClick={() => { setMailKey("REJECTED"); setMailRound(undefined); setDlg("email"); }}>E-mail: rejected</button>}
                  {d.can.onboard && <button className={btnPrimary} onClick={() => setDlg("onboard")}>Send to onboarding</button>}
                </div>
              </section>

              {d.can.reassign && isHr && (
                <section className={section}>
                  <h3 className={h}>Move to another recruiter</h3>
                  <select aria-label="Recruiter" className={inputCls} defaultValue="" onChange={(e) => { if (e.target.value) wrap(() => apiPost("/recruit/candidates/reassign", { candidateIds: [id], recruiterId: e.target.value }), "Moved."); e.target.value = ""; }}>
                    <option value="">Choose a recruiter…</option>{recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </section>
              )}

              <section className={section}>
                <h3 className={h}>History</h3>
                <ul className="space-y-2 text-sm">{d.events.map((e) => <li key={e.id}><span className="text-slate-900">{e.note ?? e.kind}</span><span className="block text-xs text-[var(--text-secondary)]">{e.actorName || "System"} · {when(e.createdAt)}</span></li>)}</ul>
              </section>
            </>
          )}
        </div>
      </aside>
      {dlg === "round" && <RoundDialog candidateId={id} next={(lastRound?.roundNo ?? 0) + 1} onClose={() => setDlg(null)} onSaved={(key, roundId) => { setDlg(null); changed(); setMailKey(key); setMailRound(roundId); setDlg("email"); }} />}
      {dlg === "decide" && decideRound && <DecideDialog round={decideRound} onClose={() => setDlg(null)} onDone={(key) => { setDlg(null); changed(); if (key) { setMailKey(key); setMailRound(undefined); setDlg("email"); } }} />}
      {dlg === "email" && <EmailDialog candidateId={id} template={mailKey} roundId={mailRound} onClose={() => setDlg(null)} onSent={(m) => { setDlg(null); setNote(m); changed(); }} />}
      {dlg === "reject" && <RejectDialog candidateId={id} onClose={() => setDlg(null)} onDone={() => { setDlg(null); changed(); setMailKey("REJECTED"); setMailRound(undefined); setDlg("email"); }} />}
      {dlg === "onboard" && c && <OnboardDialog c={c} candidateId={id} onClose={() => setDlg(null)} onDone={(m) => { setDlg(null); setNote(m); changed(); }} />}
    </div>
  );
  return typeof document === "undefined" ? null : createPortal(panel, document.body);
}

function DetailsForm({ c, canEdit, onSave }: { c: Cand; canEdit: boolean; onSave: (p: Record<string, string>) => void }) {
  const [f, setF] = useState({ name: c.name, phone: c.phone ?? "", email: c.email ?? "", location: c.location ?? "", currentCompany: c.currentCompany ?? "", experience: c.experience ?? "" });
  useEffect(() => { setF({ name: c.name, phone: c.phone ?? "", email: c.email ?? "", location: c.location ?? "", currentCompany: c.currentCompany ?? "", experience: c.experience ?? "" }); }, [c]);
  const fields: [keyof typeof f, string][] = [["name", "Name"], ["phone", "Phone"], ["email", "E-mail"], ["location", "Location"], ["currentCompany", "Current company"], ["experience", "Experience"]];
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map(([k, l]) => <label key={k} className="block text-sm"><span className="mb-1 block text-slate-700">{l}</span><input className={inputCls} disabled={!canEdit} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}
      </div>
      {canEdit && <button className={`${btnGhost} mt-3`} onClick={() => onSave(f)}>Save details</button>}
    </div>
  );
}

function RoundDialog({ candidateId, next, onClose, onSaved }: { candidateId: string; next: number; onClose: () => void; onSaved: (templateKey: string, roundId: string) => void }) {
  const [f, setF] = useState({ mode: "ONLINE", date: "", time: "11:00", link: "", address: "", interviewer: "" });
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setErr("");
    try { const r = await apiPost<{ roundId: string; suggestedTemplate: string }>(`/recruit/candidates/${candidateId}/rounds`, f); onSaved(r.suggestedTemplate, r.roundId); } catch (e) { setErr(errText(e)); setBusy(false); }
  }
  return (
    <Modal title={`Schedule round ${next}`} subtitle="You can e-mail the invitation straight after saving." onClose={onClose} width="max-w-lg" footer={<><button className={btnGhost} onClick={onClose}>Cancel</button><button className={btnPrimary} disabled={busy || !f.date} onClick={save}>Save round</button></>}>
      <div className="space-y-3">
        <div className="flex gap-2" role="group" aria-label="Interview type">{[["ONLINE", "Online"], ["OFFLINE", "In person"]].map(([k, l]) => <button key={k} aria-pressed={f.mode === k} onClick={() => setF({ ...f, mode: k })} className={`rounded-full border px-4 py-1.5 text-sm ${f.mode === k ? "border-indigo-600 bg-indigo-600 text-white" : "border-indigo-100 text-slate-700"}`}>{l}</button>)}</div>
        <div className="flex gap-2"><input type="date" aria-label="Date" className={inputCls} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /><input type="time" aria-label="Time" className={`${inputCls} w-32`} value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></div>
        {f.mode === "ONLINE" ? <input className={inputCls} placeholder="Meeting link (https://…)" value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} /> : <textarea className={areaCls} rows={2} placeholder="Address" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />}
        <input className={inputCls} placeholder="Interviewer name (optional)" value={f.interviewer} onChange={(e) => setF({ ...f, interviewer: e.target.value })} />
        {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
      </div>
    </Modal>
  );
}

function DecideDialog({ round, onClose, onDone }: { round: Round; onClose: () => void; onDone: (templateKey?: string) => void }) {
  const [result, setResult] = useState<"PASSED" | "REJECTED">("PASSED"); const [feedback, setFeedback] = useState(""); const [select, setSelect] = useState(false);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setErr("");
    try { const r = await apiPost<{ suggestedTemplate?: string }>(`/recruit/rounds/${round.id}/result`, { result, feedback, select: result === "PASSED" && select }); onDone(r.suggestedTemplate === "REJECTED" || r.suggestedTemplate === "SELECTED" ? r.suggestedTemplate : undefined); } catch (e) { setErr(errText(e)); setBusy(false); }
  }
  return (
    <Modal title={`Round ${round.roundNo}: result`} onClose={onClose} width="max-w-md" footer={<><button className={btnGhost} onClick={onClose}>Cancel</button><button className={btnPrimary} disabled={busy || (result === "REJECTED" && feedback.trim().length < 3)} onClick={save}>Save result</button></>}>
      <div className="space-y-3">
        <div className="flex gap-2">{([["PASSED", "Passed"], ["REJECTED", "Rejected"]] as const).map(([k, l]) => <button key={k} aria-pressed={result === k} onClick={() => setResult(k)} className={`rounded-full border px-4 py-1.5 text-sm ${result === k ? "border-indigo-600 bg-indigo-600 text-white" : "border-indigo-100 text-slate-700"}`}>{l}</button>)}</div>
        <textarea className={areaCls} rows={3} maxLength={1000} placeholder={result === "REJECTED" ? "Reason (required)" : "Feedback (optional)"} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
        {result === "PASSED" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={select} onChange={(e) => setSelect(e.target.checked)} /> This was the last round: select the candidate</label>}
        {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
      </div>
    </Modal>
  );
}

function RejectDialog({ candidateId, onClose, onDone }: { candidateId: string; onClose: () => void; onDone: () => void }) {
  const [remark, setRemark] = useState(""); const [err, setErr] = useState("");
  async function go() { try { await apiPost(`/recruit/candidates/${candidateId}/reject`, { remark }); onDone(); } catch (e) { setErr(errText(e)); } }
  return (
    <Modal title="Reject this candidate?" subtitle="The candidate moves to Closed. You can e-mail them next." onClose={onClose} width="max-w-md" footer={<><button className={btnGhost} onClick={onClose}>Cancel</button><button className={btnDanger} disabled={remark.trim().length < 3} onClick={go}>Reject</button></>}>
      <textarea className={areaCls} rows={3} maxLength={1000} placeholder="Reason (required)" value={remark} onChange={(e) => setRemark(e.target.value)} />
      {err && <p role="alert" className="mt-2 text-sm text-rose-700">{err}</p>}
    </Modal>
  );
}

function EmailDialog({ candidateId, template, roundId, onClose, onSent }: { candidateId: string; template: string; roundId?: string; onClose: () => void; onSent: (m: string) => void }) {
  const [p, setP] = useState<{ to: string; replyTo: string; senders: { id: string; name: string; address: string }[] } | null>(null); const [subject, setSubject] = useState(""); const [body, setBody] = useState("");
  const [senderId, setSenderId] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { apiPost<{ to: string; replyTo: string; subject: string; body: string; senders: { id: string; name: string; address: string }[]; defaultSenderId: string | null }>(`/recruit/candidates/${candidateId}/email/preview`, { template, roundId }).then((r) => { setP(r); setSubject(r.subject); setBody(r.body); setSenderId(r.defaultSenderId ?? ""); }).catch((e) => setErr(errText(e))); }, [candidateId, template, roundId]);
  async function send() {
    setBusy(true); setErr("");
    try { const r = await apiPost<{ sent: boolean; reason: string | null }>(`/recruit/candidates/${candidateId}/email/send`, { template, roundId, subject, body, ...(senderId ? { senderId } : {}) }); onSent(r.sent ? `E-mail sent to ${p?.to}.` : `E-mail was NOT delivered (${r.reason ?? "no reason given"}). It is logged in the history.`); } catch (e) { setErr(errText(e)); setBusy(false); }
  }
  return (
    <Modal title="E-mail the candidate" subtitle="Check and edit the message. Nothing is sent until you press Send." onClose={onClose} width="max-w-2xl" footer={<><button className={btnGhost} onClick={onClose}>Not now</button><button className={btnPrimary} disabled={busy || !p} onClick={send}>{busy ? "Sending…" : "Send"}</button></>}>
      <div className="space-y-3">
        {p && p.senders.length > 0 && (
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Send as (business)</span>
            <select className={inputCls} value={senderId} onChange={(e) => setSenderId(e.target.value)} data-testid="mail-sender">
              {p.senders.map((x) => <option key={x.id} value={x.id}>{x.name} &lt;{x.address}&gt;</option>)}
            </select>
          </label>
        )}
        {p && <p className="text-sm text-slate-600">To <b>{p.to}</b> · replies go to <b>{p.replyTo ?? "the sender address"}</b></p>}
        <input className={inputCls} aria-label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
        <textarea className={`${areaCls} font-mono text-[13px]`} aria-label="Message" rows={12} value={body} onChange={(e) => setBody(e.target.value)} />
        {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
      </div>
    </Modal>
  );
}

function OnboardDialog({ c, candidateId, onClose, onDone }: { c: Cand; candidateId: string; onClose: () => void; onDone: (m: string) => void }) {
  const [first, ...rest] = c.name.trim().split(/\s+/);
  const [f, setF] = useState({ firstName: first ?? "", lastName: rest.join(" "), email: c.email ?? "", designation: c.jobTitle, dateOfJoining: "" });
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true); setErr("");
    try { await apiPost(`/recruit/candidates/${candidateId}/onboard`, { ...f, dateOfJoining: f.dateOfJoining || undefined }); onDone("Sent to onboarding. They now appear under Joiners and got a welcome e-mail if mail is set up."); } catch (e) { setErr(errText(e)); setBusy(false); }
  }
  const row = (k: keyof typeof f, l: string, type = "text") => <label className="block text-sm"><span className="mb-1 block text-slate-700">{l}</span><input type={type} className={inputCls} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (
    <Modal title="Send to onboarding" subtitle="Creates the new joiner in the HRMS with a temporary password." onClose={onClose} width="max-w-lg" footer={<><button className={btnGhost} onClick={onClose}>Cancel</button><button className={btnPrimary} disabled={busy || !f.firstName.trim() || !f.lastName.trim() || !f.email.trim()} onClick={go}>Create joiner</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">{row("firstName", "First name")}{row("lastName", "Last name")}<div className="sm:col-span-2">{row("email", "Work e-mail", "email")}</div>{row("designation", "Designation")}{row("dateOfJoining", "Joining date", "date")}</div>
      {err && <p role="alert" className="mt-3 text-sm text-rose-700">{err}</p>}
    </Modal>
  );
}
