"use client";

// A permanent, unmistakable DEMO MODE strip with the instant role switcher. Rendered only when the server says it is the demo (lib/demo.ts); on a normal server
// this component renders nothing, so production screens are untouched.
import { useEffect, useRef, useState } from "react";
import { exitDemo, getDemoInfo, resetDemo, sendDemoAlert, switchDemoRole, type DemoInfo } from "@/lib/demo";


export default function DemoBar({ role }: { role?: string }) {
  
  const [info, setInfo] = useState<DemoInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => { void getDemoInfo().then(setInfo); }, []);
  // Leave room under the page for the bar (it wraps to two rows on a phone) so it never hides the last lines of content.
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const apply = () => { document.body.style.paddingBottom = `${el.offsetHeight + 16}px`; };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => { ro.disconnect(); document.body.style.paddingBottom = ""; };
  }, [info]);
  if (!info) return null;
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(""); try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); setBusy(false); } };
  const current = info.roles.find((r) => r.role === role)?.label ?? "";
  return (
    <div ref={barRef} data-testid="demo-bar" role="region" aria-label="Demo controls" className="fixed inset-x-2 bottom-2 z-[60] mx-auto flex max-w-fit flex-wrap items-center justify-center gap-2 rounded-2xl border border-amber-300 bg-amber-50/95 px-3 py-2 text-xs text-amber-950 shadow-lg backdrop-blur">
      <span data-testid="demo-label" className="rounded-md bg-amber-500 px-2 py-0.5 font-bold tracking-wide text-white">DEMO MODE</span>
      <span data-testid="demo-banner-text" className="font-medium">Fictional data. Changes do not affect the live HRMS.</span>
      {current && <span data-testid="demo-current" className="rounded-md bg-amber-200 px-2 py-0.5 font-semibold">Viewing as: {current}</span>}
      <span className="font-medium">Switch to:</span>
      {info.roles.map((r) => (
        <button key={r.role} type="button" disabled={busy || role === r.role} aria-pressed={role === r.role} onClick={() => run(() => switchDemoRole(r.role))} data-testid={`demo-role-${r.role}`}
          className={`rounded-lg px-2.5 py-1 font-medium ${role === r.role ? "bg-amber-600 text-white" : "bg-white text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100"} disabled:opacity-70`}>{r.label}</button>
      ))}
      <button type="button" disabled={busy} onClick={() => run(async () => { await sendDemoAlert(); setBusy(false); })} data-testid="demo-alert" title="Shows a sample pop-up and adds it to the bell, so you can see how alerts look" className="rounded-lg bg-white px-2.5 py-1 font-medium text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100 disabled:opacity-70">Send sample alert</button>
      {confirmReset ? (
        <span data-testid="demo-reset-confirm" role="alertdialog" aria-label="Confirm reset" className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-2 py-1 ring-1 ring-rose-300">
          <span className="font-medium text-rose-800">Reset all demo data to its starting state? Your changes will be removed.</span>
          <button type="button" disabled={busy} onClick={() => void run(resetDemo)} data-testid="demo-reset-yes" className="rounded-md bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-70">Yes, reset</button>
          <button type="button" disabled={busy} onClick={() => setConfirmReset(false)} data-testid="demo-reset-no" className="rounded-md bg-white px-2.5 py-1 font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">Cancel</button>
        </span>
      ) : (
        <button type="button" disabled={busy} onClick={() => setConfirmReset(true)} data-testid="demo-reset" className="rounded-lg bg-white px-2.5 py-1 font-medium text-rose-700 ring-1 ring-rose-300 hover:bg-rose-50 disabled:opacity-70">Reset demo data</button>
      )}
      <button type="button" onClick={exitDemo} data-testid="demo-exit" className="rounded-lg bg-white px-2.5 py-1 font-medium text-slate-700 ring-1 ring-amber-300 hover:bg-amber-100">Demo home</button>
      {err && <span role="alert" className="text-rose-700">{err}</span>}
    </div>
  );
}
